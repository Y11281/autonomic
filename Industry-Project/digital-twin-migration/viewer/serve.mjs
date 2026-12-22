// 独立迁移查看器 + 本地模拟驱动服务。
//
// 静态：viewer/dist（真实迁移资产：models / data / contracts / source）
// 接口：/api/*（schema digital-twin/sim-api@2）
//   GET  /api/health      进程与仿真概况（版本、步长、设备数、是否自动演示、SSE 连接数）
//   GET  /api/state       完整快照：设备相位/关节/tag/输送面/工位计数 + KPI
//   GET  /api/devices     设备清单（轻量，含设备族与工艺区）
//   GET  /api/catalog     多层分类目录（设备族 / 工艺区 / 运行状态）
//   GET  /api/metrics     聚合指标（利用率、活动关节、限位、吞吐估算、相位分布）
//   GET  /api/trends      指标环形缓冲（?window=240），趋势图用
//   GET  /api/alarms      告警账本：在场条件（故障/抱闸/限位/运行时步进异常）+ 确认状态 + 历史 + 审计
//   GET  /api/tags        tag 表（值、谁写的、写次数、时间戳）
//   GET  /api/events      最近事件（?limit=）
//   GET  /api/audit       操作账本最近若干条（?limit=，最多 2000）：谁、什么角色、从哪台机器、动了什么、成没成
//   GET  /api/session     问清三件事：服务端有没有上锁 / 这把浏览器有没有会话 / 是什么角色
//   POST /api/session     令牌换 HttpOnly 会话 Cookie（EventSource 带不了请求头，只能靠 Cookie 认人）
//   DELETE /api/session   交班收工：服务端作废该会话 + 清 Cookie
//   POST /api/protocol/config|test|write   现场地址表与连通性（config 回显脱敏，改表要 engineer）
//   GET  /api/scene       场景统计（实例分类、模型、三角形、字节）
//   GET  /api/frame       聚合帧（state + catalog + metrics + alarms + speeds + trends + scene）
//   GET  /api/speeds      输送速度：实测 surface.speed 与设定 params.speed 分开给出
//   GET  /api/stream      服务器推送（SSE，4 Hz，event: frame）
//   POST /api/command     单条命令 { kind, clientId?, ... }；kind 另含 claim / release / heartbeat / takeover
//   POST /api/batch       批量命令 { commands: [...], on_error? }；默认遇错即停，回 executed / skipped / failed
//   POST /api/tag         { tag, value, writer }
//   POST /api/alarms/ack    { id, owner, note } 确认告警（owner 必填：匿名确认等于没有审计）
//   POST /api/alarms/unack  { id, owner, note } 撤销确认（交接班重新打开）
//
// 默认只监听本机回环。鉴权（--auth 令牌表 + viewer/operator/engineer 角色）与会话 Cookie 已落地，
// TLS（--tls-cert/--tls-key）走自签证书；两者都只在环回与自签范围内验过，现场 CA、现场账号体系、
// 现场网络分段属于未验证面，不能拿离线绿灯当交付证据。非环回绑定且没开 --auth 时直接拒绝启动。
// 运行状态（控制权租约 + 条件仍未消失的告警确认）落 logs/state/runtime.json，重启后按同一个 --lease-ttl 判过期再接手。
// 忠实驱动：dist/runtime/twin-runtime.mjs 直接消费迁移 scene、PLC、behavior 与 Jolt，生产不加载
//   引擎 editor/demo、完整 引擎 工程或 Vite SSR。1400s 独立差分 1841432979 checks / 0 failures / maxAbsDelta=0。
//   接口与页面读同一份状态；聚合口径集中在 viewer/src/sim/analytics.ts。旧假节拍仍隔离为 legacy，不进入生产。
//   无真实硬件 PLC / 协议地址 / 在线遥测：writer='plc' 仅表示仿真 PLC 程序写过该 tag。

import http from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import { readFile, rename, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import zlib from 'node:zlib';

import { createDtWorld } from './src/sim/scene-world.ts';
import { createAlarmLedger } from './src/sim/alarm-ledger.ts';
import {
  TrendBuffer,
  buildAlarms,
  buildCatalog,
  buildFrame,
  buildMetrics,
  buildScene,
  buildSpeeds,
} from './src/sim/analytics.ts';
import { packRawFrame } from './src/sim/raw-frame.ts';
import { SessionStore, allows, isLoopback, loadAuth, matchToken, originDenied, redact, requiredRole } from './src/server/security.ts';
import { createAuditJournal } from './src/server/audit-journal.ts';
import { RUNTIME_STATE_SCHEMA, createRuntimeState, loadRuntimeState } from './src/server/runtime-state.ts';

const root = fileURLToPath(new URL('./dist/', import.meta.url));
const projectRoot = fileURLToPath(new URL('..', import.meta.url));

// 环境变量别名：DT_* 为交付版推荐命名（见 README/.env.example），TWIN_*/PORT/HOST 保留兼容。
const envOf = (...names) => {
  for (const name of names) {
    const value = process.env[name];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
};
const dataDir = path.resolve(projectRoot, envOf('DT_DATA_DIR') ?? 'data');
const logDir = path.resolve(projectRoot, envOf('DT_LOG_DIR') ?? 'logs');

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const port = Number(argValue('--port', envOf('DT_PORT', 'PORT') ?? 4174));
const host = String(argValue('--host', envOf('DT_HOST', 'HOST') ?? '127.0.0.1'));
// 默认暂停：打开页面不该看到一个自己在演的循环。--auto 才启动演示，并在 HUD 上标「回放 · 第 N 轮」。
const autoDemo = args.includes('--auto');
// ── 协议环（默认开）─────────────────────────────────────────────────────────
// 仿真标签 → 编码 → TCP → 独立从站 → 读回 → 解码 → 驱动三维。--no-loop 只留侧枝，用于对照排查。
const loopEnabled = !args.includes('--no-loop');
const loopHz = Math.max(1, Math.min(50, Number(argValue('--loop-hz', '20')) || 20));
const fieldSimEnabled = !args.includes('--no-field-sim');
const fieldSimHost = String(argValue('--field-sim-host', '127.0.0.1'));
const fieldSimPort = Number(argValue('--field-sim-port', '1502')) || 1502;
// 演示脚本：把原来写死的 90s 输入时间线写进从站寄存器，让"演示"也走线，而不是绕过协议直接注内存。
const demoScript = args.includes('--demo-script');
// --no-publish 只给诊断/验收用：停掉出站发布，让对端寄存器保持被外部改动的值，
// 才能证明"画面跟的是线上值，不是引擎真值"。生产不允许默认关闭（那样环就成了单向）。
const publishEnabled = !args.includes('--no-publish');

// ── P3 现场协议网关（地址表 + Modbus TCP / OPC UA 适配 + 受控写通） ────────────
// 地址表路径用环境变量覆盖（不给命令行开关：命令行会进 ps 与 shell 历史，含凭据的路径本身就算敏感）。
// 现场应把它指到应用目录之外的受控文件；离线安全门也靠这个变量指向临时文件，绝不在工程里留一条编造的地址。
const { ProtocolGateway } = await import('./src/protocol/gateway.ts');
const fieldAddressFile = path.resolve(String(
  envOf('DT_FIELD_ADDRESSES', 'TWIN_FIELD_ADDRESSES')
  ?? path.join(dataDir, fieldSimEnabled ? 'field-addresses.loopback.json' : 'field-addresses.json'),
));
const gateway = new ProtocolGateway(fieldAddressFile);
await gateway.load();

// ── 现场仿真从站（独立进程）────────────────────────────────────────────────
// 独立进程而不是同进程 net.Server：不留"共享内存绕过 socket"的质疑空间。
// serve.mjs 负责拉起/监督/收尸；--no-field-sim 时接入真实设备，地址表也用非回环文件。
let fieldSim = null;
let fieldSimReady = false;
function startFieldSim() {
  if (!fieldSimEnabled || fieldSim) return;
  const script = path.join(projectRoot, 'viewer', 'field-sim.mjs');
  fieldSim = spawn(process.execPath, [
    script,
    '--host', fieldSimHost,
    '--port', String(fieldSimPort),
    '--size', '160',
    '--stats', path.join(logDir, 'field-sim', 'stats.json'),
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  fieldSim.stdout?.on('data', (chunk) => {
    const text = String(chunk);
    if (text.includes('ready')) fieldSimReady = true;
    if (text.trim()) console.log('[field-sim] ' + text.trim());
  });
  fieldSim.stderr?.on('data', (chunk) => console.error('[field-sim] ' + String(chunk).trim()));
  fieldSim.on('exit', (code, signal) => {
    fieldSimReady = false;
    fieldSim = null;
    console.error(`[field-sim] 从站退出 code=${code} signal=${signal}（协议环将降级，画面冻结不补间）`);
  });
}
function stopFieldSim() {
  if (!fieldSim) return;
  try { fieldSim.kill('SIGTERM'); } catch { /* 已退出 */ }
  fieldSim = null;
  fieldSimReady = false;
}
startFieldSim();

// 控制权租约时长（秒）：超过这个间隔没有心跳或命令，持有者视为掉线，租约自动失效。
const leaseMs = Math.round(Math.min(3600, Math.max(5, Number(argValue('--lease-ttl', process.env.LEASE_TTL ?? 120)))) * 1000);
// ── W6 安全基线开关（默认全关，保持本地开发门不变）────────────────────────────
const authFile = argValue('--auth', envOf('DT_AUTH_FILE', 'TWIN_AUTH') ?? null);
const tlsCert = argValue('--tls-cert', envOf('DT_TLS_CERT', 'TWIN_TLS_CERT') ?? null);
const tlsKey = argValue('--tls-key', envOf('DT_TLS_KEY', 'TWIN_TLS_KEY') ?? null);
const allowUnauthenticatedLan = args.includes('--allow-unauthenticated-lan');

// ── W6b 操作审计账本 ─────────────────────────────────────────────────────────
// 默认开：账本关掉等于「出了事没人说得清」，这种默认值不该靠交付文档提醒。
// 落在 logs/ 而不是 data/，免得把值班台账当资产打进交付包；锚在工程根而不是进程 CWD，
// 否则从不同目录起服会写出两本互不相干的账。--no-audit 与 TWIN_AUDIT 指向临时文件，只给自动化门用。
const defaultAuditFile = path.join(logDir, 'audit', 'operations.jsonl');
const rawAuditFile = argValue('--audit', envOf('DT_AUDIT_FILE', 'TWIN_AUDIT') ?? defaultAuditFile);
const auditFile = args.includes('--no-audit') || typeof rawAuditFile !== 'string' || !rawAuditFile.trim()
  ? null
  : path.resolve(rawAuditFile);
const auditMaxMb = Math.max(1, Number(argValue('--audit-max-mb', '8')) || 8);
const auditKeep = Math.max(1, Number(argValue('--audit-keep', '12')) || 12);
const journal = createAuditJournal(auditFile, { maxBytes: auditMaxMb * 1024 * 1024, keep: auditKeep });

// ── W6b 运行状态留存 ───────────────────────────────────────────────────────
// 和账本同乡不同物：账本只追加、会滚动，是给值班员查的历史；这一份是覆盖写的当下状态，
// 给运行时自己重启后接手用。同样落 logs/ 不进步骤交付包，同样锚在工程根，
// 否则换个目录起服就把上一班的确认丢了还不知道。--no-state / TWIN_STATE 只给自动化门隔离用。
const defaultStateFile = path.join(logDir, 'state', 'runtime.json');
const rawStateFile = argValue('--state', envOf('DT_STATE_FILE', 'TWIN_STATE') ?? defaultStateFile);
const stateFile = args.includes('--no-state') || typeof rawStateFile !== 'string' || !rawStateFile.trim()
  ? null
  : path.resolve(rawStateFile);

// ── W6 鉴权引导 ─────────────────────────────────────────────────────────────
// --auth 一开就是硬门槛。绑到非环回地址却没有鉴权时直接拒绝启动：
// 未鉴权的 /api/command 与 /api/protocol/write 就是「局域网里任何人都能驱动这条线」，
// 这条默认值不能靠文档提醒，得写在代码里；确实要在局域裸跑的，显式加 --allow-unauthenticated-lan 并在日志里留警告。
let auth = null;
if (authFile) auth = await loadAuth(path.resolve(authFile));
if (!auth && !isLoopback(host) && !allowUnauthenticatedLan) {
  console.error(`拒绝启动：--host ${host} 不是环回地址且未开 --auth。`);
  console.error('要么给 --auth <令牌表>，要么确实要在局域网裸跑再显式加 --allow-unauthenticated-lan。');
  process.exit(2);
}
const sessions = new SessionStore();
const SESSION_COOKIE = 'twin_session';

const API_SCHEMA = 'digital-twin/sim-api@2';

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};
const compressible = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map']);

// ── 仿真世界 ────────────────────────────────────────────────────────────────
async function loadJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

let world;
let contract = null;
let manifest = null;
const startedAt = Date.now();
try {
  contract = await loadJson(path.join(projectRoot, 'contracts', 'device-drive-contract.json'));
  manifest = await loadJson(path.join(dataDir, 'manifest.json'));
  world = await createDtWorld({ contract, manifest, auto: autoDemo });
  // 默认暂停；--demo-script 需要推进仿真，才算运行。
  world.running = autoDemo || demoScript;
  world.leaseMs = leaseMs;
  console.log('[sim] 忠实驱动已加载 ' + world.devices.length + ' 个可驱动实例（独立场景运行包，无 Vite SSR/editor），运行=' + (autoDemo ? 'on' : 'off') + ' · 租约 ' + Math.round(leaseMs / 1000) + 's');
} catch (error) {
  console.error('[sim] 忠实运行时加载失败：' + error.message);
  world = null;
}

// 协议网关：遥测轮询 + 受控写通。环启用时，这条线才是三维的驱动源。
// 出站只读仿真真值（world.exportStateTags），绝不读回写后的镜像，否则一致性校验成了自证。
gateway.setTagSource(() => {
  if (!world) return {};
  return world.exportStateTags();
});

if (loopEnabled && world) {
  // 对端身份按端点判定，不看 --field-sim 开关：即便从站是外部进程（验收脚本自己拉起），
  // 端点落在环回就必须标 loopback-sim。
  const peer = gateway.peerKind();
  world.setProtocolLoop(true, peer, 2000);
  gateway.startLoop({
    hz: loopHz,
    onReadback: (values, meta) => {
      // 解码值 → 驱动镜像 → 校验。这一跳就是"三维驱动来自真实数据"的实现点。
      world.applyFieldReadback(values, meta);
    },
  });
  // 出站：每个环周期把引擎真值编码写进对端寄存器（值不变不重发）。
  // --no-publish 只给诊断/验收：停掉出站后，对端寄存器保持外部改动的值，
  // 才能断言"画面跟的是线上值"而不是被出站立刻覆盖。
  let publishBusy = false;
  let lastPublishError = null;
  const publishTimer = publishEnabled ? setInterval(async () => {
    if (publishBusy || !world) return;
    publishBusy = true;
    try {
      const tags = world.exportStateTags();
      // 控制字由 UI/演示脚本负责写，这里只出状态镜像，避免自己覆盖自己的命令。
      const stateOnly = {};
      for (const [tag, value] of Object.entries(tags)) if (tag.startsWith('state.')) stateOnly[tag] = value;
      const r = await gateway.publishTags(stateOnly);
      if (!r.ok && r.error !== lastPublishError) {
        lastPublishError = r.error;
        console.error('[protocol] 出站失败：' + r.error);
      }
      if (r.ok) lastPublishError = null;
    } finally {
      publishBusy = false;
    }
  }, Math.max(20, Math.round(1000 / loopHz))) : null;
  publishTimer?.unref?.();
  gateway.loopStats.peer = fieldSimEnabled ? 'loopback-sim' : 'field';
  console.log(`[protocol] 协议环=开 · ${gateway.config.bindings.length} 条绑定 · 端点 ${fieldSimEnabled ? `${fieldSimHost}:${fieldSimPort}` : '现场'} · ${loopHz} Hz · 驱动源=解码回灌`);
} else {
  gateway.start();
  console.log('[protocol] 协议环=' + (loopEnabled ? '缺少运行时，未启用' : '关（--no-loop）') + ' · 地址表 ' + gateway.config.bindings.length + ' 条绑定 · writeThrough=' + gateway.config.writeThrough);
}
console.log('[protocol] 地址表文件 ' + fieldAddressFile + (gateway.config.bindings.length === 0 ? '（不存在或为空：协议环没有可交换的绑定）' : ''));

// 演示脚本走线：原来 twin-runtime 直接把 runtime.json 的时间线注进 overlay，
// 现在 --demo-script 改为按仿真时钟把同样的控制字写进从站寄存器，
// 由协议环解码后再喂给 PLC——演示看的是同一段故事，但每一个转折都真的过了一次 TCP。
if (demoScript && world) {
  const scriptTagMap = { Start: 'ctl.start', Stop: 'ctl.stop', Guard: 'ctl.guard', Reset: 'ctl.reset' };
  const timeline = [];
  try {
    const runtimeDoc = await loadJson(path.join(projectRoot, 'source', 'plc', 'runtime.json'));
    for (const item of runtimeDoc.inputs ?? []) {
      const tag = scriptTagMap[item.tag];
      if (tag) timeline.push({ at: Number(item.at) || 0, tag, value: item.value });
    }
  } catch (error) {
    console.error('[demo] runtime.json 读取失败，演示脚本不启动：' + error.message);
  }
  timeline.sort((a, b) => a.at - b.at);
  let cursor = 0;
  const demoTimer = setInterval(() => {
    if (!world) return;
    while (cursor < timeline.length && timeline[cursor].at <= world.clock) {
      const step = timeline[cursor++];
      void gateway.writeTag(step.tag, step.value).then((r) => {
        if (!r.ok) console.error('[demo] 脚本写入失败：' + r.message);
      });
    }
    if (cursor >= timeline.length) clearInterval(demoTimer);
  }, 20);
  demoTimer.unref?.();
  console.log(`[demo] 演示脚本 ${timeline.length} 条控制字将按时序写入从站（仿真时钟）`);
}

// 服务器按真实时间推进固定步长（1/60 s），页面与接口读同一份状态。
// 演示循环：引擎 demo 是有限故事（供盘车补盘 → 码垛 → 入库车上架），演完后全单元自然停歇
//   （引擎 浏览器实测：故事结束后 AGV 停驻、输送面速度 0、货物静止）。孪生是常开展示墙，
//   检测到"本轮已演够且持续全静默"后调用 world.resetAll() 忠实复位重演——重建的是同一个
//   vendored 运行时（同一 compiled PLC 程序 + ladderSpec overlay 队列），每轮与 引擎 新演示
//   逐事件一致；不发明任何新行为、不改任何节拍。--no-auto 时不启用循环。
const QUIET_SIM_S = 30; // 全静默持续这么多仿真秒才判定"故事演完"
const MIN_CYCLE_SIM_S = 90; // 本轮至少演够这么久（引擎 demoAcceptance DURATION=90），避免开场静默误判
let demoCycles = 0;
let quietFrom = null; // 静默起始的仿真 clock；null = 当前有活动
let prevSig = null;
let loopCheckAcc = 0;
// 活动签名：直接采样原始 BoxFrame（权威通道），不依赖 contract 设备表——AGV/纯输送面不在
// 设备表里，d.busy 会漏。任一非零输送速度 / 货物数或位置采样变化 / 整机位姿变化 / 忙设备数
// 变化都算活动；签名连续 60 次检查（30 仿真秒）不变才判静默。
function activitySig() {
  const f = world.lastFrame;
  if (!f) return 'noframe';
  const parts = [];
  const sp = f.conveyorSpeeds ?? {};
  let nz = 0;
  for (const k in sp) if (Math.abs(sp[k]) > 1e-6) nz++;
  parts.push(nz, f.count ?? 0);
  const pos = f.positions;
  if (pos) for (let i = 0; i < Math.min(24, pos.length); i++) parts.push(Math.round(pos[i] * 1e4));
  const bp = f.basePoses ?? {};
  for (const k of Object.keys(bp).sort()) parts.push(k, bp[k].pos.map((v) => Math.round(v * 1e4)).join(','), Math.round(bp[k].yaw * 1e4));
  parts.push(world.devices.filter((d) => d.busy).length);
  return parts.join('|');
}
let lastTick = process.hrtime.bigint();
let accumulator = 0;
setInterval(() => {
  if (!world || !world.running) return;
  const now = process.hrtime.bigint();
  const elapsed = Number(now - lastTick) / 1e9;
  lastTick = now;
  accumulator += Math.min(elapsed, 0.25);
  let steps = 0;
  while (accumulator >= world.dt && steps < 240) {
    world.stepOnce();
    accumulator -= world.dt;
    steps += 1;
    // 每个仿真步都尝试发包（内部按 tick 前进 ≥2 门控）：单次回调 catch-up 跑多步时，
    // 不能在循环外只发一包 3~4 tick 的位姿——那正是 AGV 逐包 33/50/67mm 台阶的来源。
    broadcastPose();
  }
  if (!autoDemo || steps === 0) return;
  loopCheckAcc += elapsed;
  if (loopCheckAcc < 0.5) return;
  loopCheckAcc = 0;
  const sig = activitySig();
  if (sig !== prevSig) quietFrom = null;
  else if (quietFrom === null) quietFrom = world.clock;
  prevSig = sig;
  if (quietFrom !== null && world.clock >= MIN_CYCLE_SIM_S && world.clock - quietFrom >= QUIET_SIM_S) {
    demoCycles += 1;
    console.log('[sim] 演示循环 #' + demoCycles + '：clock=' + world.clock.toFixed(1) + 's 全静默 ' + QUIET_SIM_S + 's，忠实复位重演同一 引擎 演示');
    quietFrom = null;
    prevSig = null;
    world.resetAll();
  }
}, 16);

// 趋势环形缓冲，与浏览器端共用同一个实现。
const trends = new TrendBuffer(240);
setInterval(() => {
  if (world) trends.sample(world);
}, trends.sampleMs);

// 告警状态机：派生条件（buildAlarms）逐帧并进账本，确认/撤销/清除历史在此留存。
// 工作状态（在场条件与谁确认过）不落仿真世界，由下面这份 runtime-state 跨进程带走。
// 认领窗口：开机后这么多秒之内条件复现就接回上一班的确认（限位/故障要跑几秒才回来），
// 过点不再认——那时同 id 再出现是新一次事件，接旧确认等于把真告警伪装成已处理。
const restoreWindowMs = Math.round(Math.min(600, Math.max(0, Number(argValue('--restore-window', process.env.TWIN_RESTORE_WINDOW ?? 30)) || 0)) * 1000);
const alarmLedger = createAlarmLedger({ restoreWindowMs });

// ── 重启接手 ────────────────────────────────────────────────────────────────
// 读回来只排队（restoreAcks），不在这里改告警：确认必须认领到「条件仍然存在」的那条上，
// 而条件在不在要等第一次 buildAlarms 派生才知道（sync 里第一批认领）。
const stateRestore = await loadRuntimeState(stateFile);
// 读回来的文件坏了就先留证据再让位：直接覆盖等于把「什么时候坏的、坏成什么样」抹掉。
let stateCorruptFile = null;
if (stateRestore.error && stateFile) {
  const stamped = `${stateFile}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await rename(stateFile, stamped).then(() => { stateCorruptFile = stamped; }).catch(error => {
    stateCorruptFile = null;
    console.error('[state] 坏文件挪不走，将被下一次落盘覆盖：' + error.message);
  });
}
const queuedAcks = stateRestore.doc ? alarmLedger.restoreAcks(stateRestore.doc.acks) : 0;
const restoredLease = world && stateRestore.doc ? world.restoreControl(stateRestore.doc.control) : false;
const runtimeState = createRuntimeState(stateFile, {
  read: () => ({
    schema: RUNTIME_STATE_SCHEMA,
    savedAt: Date.now(),
    leaseMs: world ? world.leaseMs : leaseMs,
    control: world ? world.controlState() : null,
    acks: alarmLedger.openAcks(),
  }),
});
// 租约与确认只能由写动作改动，而所有写动作都过 auditResponse 这一道漏斗：挂在这儿就不会漏路由。
// 条件自己消失（清除）不经过 HTTP，所以再加一条 10 s 排程兜住——内容没变时 writeNow 会直接跳过。
runtimeState.schedule();
setInterval(() => runtimeState.schedule(), 10_000);

// ── HTTP 工具 ───────────────────────────────────────────────────────────────
function json(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
    ...extraHeaders,
  });
  res.end(text);
  auditResponse(res, status, body);
}

/**
 * 落账排在回包之后：审计是事后材料，不该挡在控制面响应前面（写盘慢甚至满盘都不该让「按停止键没反应」）。
 * 账上只有「谁、动了什么、成了还是被拒」，请求体本身不进账。
 */
function auditResponse(res, status, body) {
  const ctx = res.dtAudit;
  if (!ctx) return;
  res.dtAudit = null; // 一个请求只落一条
  const payload = body && typeof body === 'object' ? body : {};
  // 只读的 2xx 不进账：账本记的是「动作与被拒的尝试」，不是每次界面刷新。
  // 30 Hz 位姿轮询要是也落账，值班台账两天就被自己的心跳埋了。
  if (status < 400 && (ctx.method === 'GET' || ctx.method === 'HEAD' || ctx.method === 'OPTIONS')) return;
  ctx.at = Date.now();
  ctx.clock = world ? Number(world.clock.toFixed(3)) : null;
  ctx.status = status;
  ctx.ok = payload.ok === true;
  // 批量整批的失败原因在 failed.code 里（响应体本身没有顶层 code，不改它的形状）：
  // 台账上只写 HTTP_409，值班员还得回来翻接口才知道是哪条命令撞的墙。
  const reason = typeof payload.code === 'string' ? payload.code : typeof payload.failed?.code === 'string' ? payload.failed.code : null;
  ctx.code = reason ?? (status < 400 ? 'OK' : `HTTP_${status}`);
  ctx.requestId = typeof payload.requestId === 'string' ? payload.requestId : null;
  if (Array.isArray(ctx.kinds) && ctx.kinds.length > 200) ctx.kinds = [...ctx.kinds.slice(0, 200), `+${ctx.kinds.length - 200} 条未列`];
  // 调用方给的摘要 + 运行时回的话并排留着：前者说动了谁，后者说成了还是被谁挡了。
  const spoken = typeof payload.message === 'string' && payload.message ? payload.message.slice(0, 160) : '';
  if (!ctx.summary) ctx.summary = spoken;
  else if (spoken && !ctx.summary.includes(spoken)) ctx.summary = `${ctx.summary} · ${spoken}`.slice(0, 220);
  journal.record(ctx);
  // 能动到租约或确认的入口全在这一道上（只读 2xx 上面已经 return 了），所以在这儿排一次盘就不会漏。
  runtimeState.schedule();
}

/**
 * 一行摘要：只挑调用方自己写进命令里的标识字段，绝不回显整份请求体。
 * 现场工程师会把 user:pass 填进协议端点，那类路由一律走显式摘要，不共用这个取值器。
 */
const AUDIT_FIELDS = ['kind', 'type', 'id', 'target', 'deviceId', 'joint', 'owner', 'tag', 'instance'];
function auditDigest(body) {
  const bits = [];
  for (const key of AUDIT_FIELDS) {
    const raw = body?.[key];
    if (typeof raw === 'string' || typeof raw === 'number') bits.push(`${key}=${String(raw).slice(0, 48)}`);
  }
  return bits.join(' ');
}

function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

const clientIp = req => String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
const bearerOf = req => String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim() || null;
/** 令牌只在这一跳出现；换回的 Cookie 由 SessionStore 自己签名，serve 侧拿不到密钥。 */
function sessionCookieValue(store, session, secure) {
  return `${SESSION_COOKIE}=${store.cookieValue(session)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor((session.expiresAt - session.issuedAt) / 1000)}${secure ? '; Secure' : ''}`;
}
/** 角色判定看命令 kind：批量里只要有一条 engineer 级命令，整批就要 engineer（不能靠拆包降级）。 */
function commandKinds(pathname, body) {
  if (pathname === '/api/command') return [String(body?.kind ?? '')];
  return Array.isArray(body?.commands) ? body.commands.map(command => String(command?.kind ?? '')) : [];
}

// 鉴权要在进路由前就看到命令 kind，而请求体流只能读一次：把解析结果缓存到 req 上，
// 门里门外拿到的都是同一份 Promise（校验失败时也不会出现「门读了一遍、处理器又读一遍」的错位）。
const bodyCache = new WeakMap();
function readBody(req) {
  let parsed = bodyCache.get(req);
  if (!parsed) {
    parsed = (async () => {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1_000_000) throw httpError(413, 'PAYLOAD_TOO_LARGE', '请求体超过 1 MB 限制');
        chunks.push(chunk);
      }
      if (!chunks.length) return {};
      try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        throw httpError(400, 'INVALID_JSON', '请求体不是合法 JSON');
      }
    })();
    bodyCache.set(req, parsed);
  }
  return parsed;
}

// SSE 推送聚合帧：面板、趋势、告警与三维姿态来自同一帧，页面不会出现「KPI 已动、模型没动」的错位。
const sseClients = new Set();
let sseBroadcasts = 0;
function currentFrame(window = 120) {
  return buildFrame(world, { manifest, startedAt, trends, source: 'api', window, alarmLedger });
}
function syncAlarms() {
  return alarmLedger.sync(buildAlarms(world).alarms, Number(world.clock.toFixed(3)));
}
/** 确认/撤销：动作写进账本审计，同时落一条事件，交接班只看一处。 */
function alarmAction(kind, body) {
  const clock = Number(world.clock.toFixed(3));
  const id = String(body?.id ?? '');
  const actor = { owner: body?.owner, note: body?.note };
  const result = kind === 'ack' ? alarmLedger.ack(id, actor, clock) : alarmLedger.unack(id, actor, clock);
  const owner = String(actor.owner ?? '').trim().slice(0, 64) || '匿名';
  const name = alarmLedger.get(id)?.alarm.name ?? id;
  world.note(result.ok ? 'action' : 'warn', '告警', id, `${kind === 'ack' ? '确认' : '撤销确认'} ${result.ok ? '完成' : '被拒'}：${name} · ${owner} · ${result.message}`);
  return { ...result, alarms: syncAlarms() };
}
/** 拒绝码分两类：请求本身不合法走 400，与控制权/复位状态冲突走 409。 */
const CONFLICT_CODES = new Set(['CONTROL_BUSY', 'RESET_IN_PROGRESS', 'LEASE_NONE']);
/** 上位机用的控制字 → 地址表里的 ctl.* 标签。写错名字会被网关拒绝，不会静默吞掉。 */
const CONTROL_TAGS = { Start: 'ctl.start', Stop: 'ctl.stop', Guard: 'ctl.guard', Reset: 'ctl.reset', Auto: 'ctl.auto' };
function executeCommand(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'INVALID_COMMAND', message: '命令必须是 JSON 对象', requestId: null };
  // 不再替调用方编一个 clientId 然后 claim→执行→release：那会把控制权历史写成「每次 curl 都接管又放手」。
  // 缺 clientId 由适配层归到 anonymous——可执行，但不能持有租约（鉴权与角色属 W6）。
  const kind = String(body.kind ?? '');
  const loopOn = loopEnabled && world && world.protocolLink?.enabled;
  // 控制走线：环启用时，写标签不是直接改内存，而是编码写进从站寄存器，
  // 仿真要等下一个解码周期从寄存器读到它才动。这样"点了按钮机器就动"才有字节作为前提。
  if (loopOn && kind === 'tag') {
    const rawTag = String(body.tag ?? '');
    const tag = CONTROL_TAGS[rawTag] ?? rawTag;
    const value = body.value;
    const requestId = `request-${Date.now().toString(36)}`;
    // 地址表里没有这条可写绑定就当场拒绝：不能让一个拼错的标签返回"已下发"，
    // 那种"看起来提交成功、实际什么都没发生"的反馈比报错更危险。
    const writable = gateway.config.bindings.some((b) => b.tag === tag && b.direction !== 'read');
    if (!writable) {
      return { ok: false, code: 'INVALID_TAG', message: `地址表里没有可写绑定：${rawTag}${rawTag === tag ? '' : ' → ' + tag}`, requestId };
    }
    const pending = gateway.writeTag(tag, typeof value === 'boolean' ? value : Number(value));
    void pending.then((r) => {
      if (!r.ok) console.error('[protocol] 控制字写入失败：' + r.message);
      world.note(r.ok ? 'action' : 'warn', '协议环', '', `上位机写 ${tag}=${value} → ${r.ok ? '已落到从站，等待解码' : '失败：' + r.message}`);
    });
    broadcastPose();
    return { ok: true, code: 'QUEUED_TO_FIELD', queuedTag: tag, message: `已下发 ${tag}（经协议环 → 从站寄存器，下一个解码周期生效）`, requestId };
  }
  const result = world.command(body);
  // 暂停态的 step / reset 直接推进 world（步进循环此时不跑），命令落地的这一 tick 也要出包。
  broadcastPose();
  return result;
}
setInterval(() => {
  if (!world) return;
  const payload = currentFrame(120);
  const line = 'event: frame\ndata: ' + JSON.stringify(payload) + '\n\n';
  sseBroadcasts += 1;
  for (const client of sseClients) {
    try {
      client.write(line);
    } catch {
      sseClients.delete(client);
    }
  }
}, 250);

// 位姿通道（~30 Hz，additive）：只送驱动三维所需的最小权威子集；4 Hz 聚合帧内容逐字不变。
// 关节/子位姿/基位姿全精度（FK verify 与同钟判据依赖它们）；货物位置/四元数/静态场与聚合帧
// 同用 packRawFrame 量化口径（四视图 1e-5 矩阵容差对照聚合帧）；静态场与裹膜/传感命中按内容变化附带。
// 各签名按客户端跟踪：新连接的客户端首帧必带静态场，否则其货物缓存永远缺半尺寸/裹膜。
//
// 推送时机改由仿真步进循环内部驱动（不再用独立 setInterval(30)）。Windows 时钟中断粒度
// 15.625 ms 会把两个定时器都舍入到 2 tick=31.25 ms 的同一栅格上互相拍频：步进侧每次触发跑
// 1~2 步，采样侧就在步与步之间随机落点，实测位姿包的 tick 前进量直方图 {1:51, 2:167, 3:70, 4:1}
// 外加 2 个重复包，恒定 1.0 m/s 直行的叉车（pt_216）逐包位移因此变成 17/33/50/67 mm 的无规律
// 阶梯——这就是"叉车卡帧"。门控后每包固定携带 POSE_TICK_STEP 个仿真步。
const POSE_TICK_STEP = 2;
const poseClientSig = new Map();
let poseTickSent = -1;
let poseCycleSent = -1;
function broadcastPose() {
  if (!world || !sseClients.size) return;
  const f = world.lastFrame;
  if (!f) return;
  const tick = world.tick;
  // 复位把 tick 归零、忠实重演会换 cycleId：两者都算新起点，立即放行，否则门控永不满足。
  // 暂停（手动步进）时不做频率门控：步进一次就送一包，页面不必等 4 Hz 聚合帧。
  const fresh = poseTickSent < 0 || tick < poseTickSent || world.cycleId !== poseCycleSent;
  if (!fresh && !(world.running ? tick - poseTickSent >= POSE_TICK_STEP : tick !== poseTickSent)) return;
  poseTickSent = tick;
  poseCycleSent = world.cycleId;
  // 货物字段复用 packRawFrame 的渲染传输量化口径（位置/半尺寸 1e-3、四元数 1e-4），
  // 与 4 Hz 聚合帧逐字同口径；四视图门以 1e-5 矩阵容差对照聚合帧，口径不一致即超差。
  const packed = packRawFrame(f);
  const raw = { joints: f.joints, subPoses: f.subPoses, basePoses: f.basePoses, count: f.count };
  if (packed?.positions) raw.positions = packed.positions;
  if (packed?.quats) raw.quats = packed.quats;
  // 三段签名，各自独立门控：
  //   static —— 只含结构（货物数 + 稳定 ID），变了才附带半尺寸/颜色/类型表；
  //   dress  —— 裹膜盒与放卷薄片：缠绕机 upTo 让膜箱顶面随拖架连续爬升，逐 tick 变，按内容门控；
  //   beam   —— 传感命中与距离：货物进出波束即变，按内容门控。
  // 早先 dressings 被算进静态签名且只哈希条数，所以实时下膜面永远停在首次收到的那条高度，
  // 只有货物增删才跳一次——现场看到的"绑带一帧一帧贴上去"就是这个漏项。
  const staticSig = `${f.count ?? 0}|${(f.ids ?? []).join(',')}`;
  const dressJson = JSON.stringify(packed.dressings ?? []);
  const beamJson = JSON.stringify(packed.beamHits ?? {});
  const base = { schema: 'digital-twin/sim-pose@1', source: 'api', tick, simTime: world.clock, cycleId: world.cycleId };
  // 一次广播内至多 8 种组合，实际通常 1~2 种：按客户端需要惰性组装并复用同一段字符串。
  const lines = new Map();
  const lineFor = (wantStatic, wantDress, wantBeam) => {
    const key = `${wantStatic ? 1 : 0}${wantDress ? 1 : 0}${wantBeam ? 1 : 0}`;
    let line = lines.get(key);
    if (line !== undefined) return line;
    const out = { ...raw };
    if (wantDress) out.dressings = packed.dressings ?? [];
    if (wantBeam) out.beamHits = packed.beamHits ?? {};
    // 静态场取 packRawFrame 产物：真数组 / {uniform} 颜色压缩，与聚合帧同口径。
    if (wantStatic) Object.assign(out, { staticSig, halfExtents: packed.halfExtents, colors: packed.colors, kinds: packed.kinds, ids: packed.ids });
    line = 'event: pose\ndata: ' + JSON.stringify({ ...base, raw: out }) + '\n\n';
    lines.set(key, line);
    return line;
  };
  for (const client of sseClients) {
    let seen = poseClientSig.get(client);
    if (!seen) {
      seen = { static: null, dress: null, beam: null };
      poseClientSig.set(client, seen);
    }
    const wantStatic = seen.static !== staticSig;
    // 静态包一定带全量，收到后三段签名同时视为已确认。
    const wantDress = wantStatic || seen.dress !== dressJson;
    const wantBeam = wantStatic || seen.beam !== beamJson;
    try {
      client.write(lineFor(wantStatic, wantDress, wantBeam));
    } catch {
      sseClients.delete(client);
      poseClientSig.delete(client);
      continue;
    }
    seen.static = staticSig;
    seen.dress = dressJson;
    seen.beam = beamJson;
  }
}

// 静态资源：文本类做 gzip 并缓存压缩结果（GLB 直接流式返回，不压缩）。
const gzipCache = new Map();
async function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\//, ''));
  } catch {
    throw httpError(400, 'INVALID_PATH', '路径编码无效');
  }
  const file = path.join(root, rel);
  const relative = path.relative(root, file);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('越界路径');
    return;
  }
  let info;
  try {
    info = await stat(file);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('文件不存在，请确认已完成真实资产构建。');
    return;
  }
  if (!info.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('不是文件');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const type = mime[ext] ?? 'application/octet-stream';
  const accept = String(req.headers['accept-encoding'] || '');
  const canGzip = compressible.has(ext) && info.size > 1024 && /\bgzip\b/.test(accept);
  if (canGzip) {
    const key = file + ':' + info.mtimeMs + ':' + info.size;
    let packed = gzipCache.get(key);
    if (!packed) {
      packed = zlib.gzipSync(await readFile(file), { level: 6 });
      gzipCache.set(key, packed);
      if (gzipCache.size > 64) gzipCache.delete(gzipCache.keys().next().value);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': 'gzip', 'Content-Length': packed.length, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
    if (req.method === 'HEAD') res.end();
    else res.end(packed);
    return;
  }
  const data = await readFile(file);
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') res.end();
  else res.end(data);
}

const handler = async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const pathname = url.pathname;
  const secure = Boolean(tlsCert);

  try {
    if (pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') {
        // 不发通配来源：白名单命中才回显该 Origin。缺 Access-Control-Allow-Origin 时浏览器本来就拦住了跨站读写，
        // 这里补的是「明确允许谁」，不是把门开得更大。
        const headers = { 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', Vary: 'Origin' };
        if (auth?.allowOrigins.includes(String(req.headers.origin ?? ''))) headers['Access-Control-Allow-Origin'] = String(req.headers.origin);
        res.writeHead(204, headers);
        res.end();
        return;
      }
      // 每条 /api 请求先领一张待写账：被门挡下的请求同样要留痕（查事故先查「谁试过但没成」）。
      // 身份要等闸门认完人才填得上，所以这里只放 IP 与匿名占位，成功后再就地升级。
      res.dtAudit = {
        method: String(req.method ?? 'GET'),
        path: pathname,
        actor: { label: 'anonymous', role: null, ip: clientIp(req) },
        status: 0,
        ok: false,
        code: null,
        summary: '',
      };
      // 会话握手：/api/stream 是 EventSource，带不了自定义头，只能靠 Cookie 认人，所以这一步省不掉。
      if (pathname === '/api/session') {
        if (req.method === 'GET') {
          // 顶栏要一次问清三件事：服务端有没有上锁、这把浏览器有没有会话、是什么角色。
          // 否则只能靠探针失败反推，会把「锁上了」和「服务挂了」说成同一句话。
          const session = sessions.resolve(req.headers.cookie, SESSION_COOKIE);
          json(res, 200, {
            ok: true,
            auth: Boolean(auth),
            signedIn: Boolean(session),
            role: session?.role ?? null,
            label: session?.label ?? null,
            expiresAt: session?.expiresAt ?? null,
          });
          return;
        }
        if (req.method === 'DELETE') {
          // 交班收工要能立刻放手：只清浏览器 Cookie 不算数，服务端这一条会话必须同时作废，
          // 否则换一台机器拿到同一份 Cookie 备份就还能写。放在鉴权门之前处理，好让过期会话也能自行清理干净。
          const session = sessions.resolve(req.headers.cookie, SESSION_COOKIE);
          if (session) sessions.revoke(session.id);
          res.dtAudit.actor = { label: session?.label ?? 'anonymous', role: session?.role ?? null, ip: clientIp(req) };
          res.dtAudit.summary = session ? `收工：撤销 ${session.label} 的服务端会话` : '收工：本浏览器没有可用会话（可能已过期），仅清 Cookie';
          json(res, 200, { ok: true, revoked: Boolean(session) }, {
            'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`,
          });
          return;
        }
        if (req.method !== 'POST') {
          json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '/api/session 接受 POST（握手）与 DELETE（收工）' });
          return;
        }
        if (!auth) {
          res.dtAudit.summary = '握手被拒：服务端未启用 --auth';
          json(res, 400, { ok: false, code: 'AUTH_DISABLED', message: '服务端未启用 --auth，无需握手' });
          return;
        }
        const record = matchToken(auth, bearerOf(req) ?? undefined);
        if (!record) {
          // 摘要里绝不出现令牌本身（连前缀都不给）：账本是给人翻的。
          res.dtAudit.summary = '登录失败：令牌无效或缺失';
          json(res, 401, { ok: false, code: 'AUTH_REQUIRED', message: '令牌无效或缺失' });
          return;
        }
        const session = sessions.issue(record, clientIp(req), auth.sessionTtlMs);
        res.dtAudit.actor = { label: session.label, role: session.role, ip: session.ip };
        res.dtAudit.summary = `登录成功 · ${session.role}`;
        json(res, 200, { ok: true, role: session.role, label: session.label, expiresAt: session.expiresAt }, {
          'Set-Cookie': sessionCookieValue(sessions, session, secure),
        });
        return;
      }
      // 三道门，顺序不能换：先认人，再判跨站，最后按路径/命令 kind 要角色。
      // 认不出人与令牌错误回同一个码，免得被人拿状态码枚举有效令牌。
      let actor = { role: null, label: 'anonymous', ip: clientIp(req) };
      if (auth) {
        const bearer = bearerOf(req);
        const session = sessions.resolve(req.headers.cookie, SESSION_COOKIE)
          ?? (bearer ? (() => {
            const record = matchToken(auth, bearer);
            return record ? sessions.issue(record, actor.ip, auth.sessionTtlMs) : null;
          })() : null);
        if (!session) {
          res.dtAudit.summary = '被拒：缺少有效会话或令牌';
          json(res, 401, { ok: false, code: 'AUTH_REQUIRED', message: '需要有效令牌：POST /api/session 换会话，或直接带 Authorization: Bearer <token>' });
          return;
        }
        actor = { role: session.role, label: session.label, ip: actor.ip, sessionId: session.id };
        res.dtAudit.actor = { label: actor.label, role: actor.role, ip: actor.ip };
        const facts = { method: req.method ?? 'GET', pathname, origin: req.headers.origin, secFetchSite: req.headers['sec-fetch-site'], host: req.headers.host };
        if (originDenied(facts, auth)) {
          res.dtAudit.summary = '被拒：跨站写请求';
          json(res, 403, { ok: false, code: 'ORIGIN_DENIED', message: '跨站写请求被拒绝' });
          return;
        }
        const kinds = req.method === 'POST' && (pathname === '/api/command' || pathname === '/api/batch') ? commandKinds(pathname, await readBody(req)) : [];
        if (kinds.length) res.dtAudit.kinds = kinds;
        const need = requiredRole(facts.method === 'HEAD' ? { ...facts, method: 'GET' } : { ...facts, kinds });
        if (need && !allows(actor.role, need)) {
          res.dtAudit.summary = `被拒：需要 ${need} 角色`;
          json(res, 403, { ok: false, code: 'ROLE_DENIED', message: `${pathname} 需要 ${need} 角色，当前 ${actor.role}`, required: need });
          return;
        }
      }
      req.twinActor = actor;
      if (!world) {
        json(res, 503, { ok: false, message: '仿真世界未加载' });
        return;
      }
      if (pathname === '/api/health') {
        json(res, 200, {
          ok: true,
          schema: API_SCHEMA,
          uptimeS: Math.round((Date.now() - startedAt) / 1000),
          clock: Number(world.clock.toFixed(3)),
          tick: world.tick,
          cycleId: world.cycleId,
          dt: world.dt,
          deviceCount: world.devices.length,
          auto: world.auto,
          running: world.running,
          resetting: world.isResetting,
          control: world.controlSnapshot(),
          leaseTtlMs: leaseMs,
          demoCycles,
          demoLoop: autoDemo ? { quietSimS: QUIET_SIM_S, minCycleSimS: MIN_CYCLE_SIM_S } : null,
          commands: world.commands,
          stepErrors: world.stepErrors ?? 0,
          errorStreak: world.errorStreak ?? 0,
          alarmCounts: syncAlarms().counts,
          sseClients: sseClients.size,
          sseBroadcasts,
          trendSamples: trends.size,
          dataSource: 'independent-scene-runtime@1',
          protocolBindings: gateway.config.bindings.length,
          protocolWriteThrough: gateway.config.writeThrough,
          // 驱动源（三选一）：engine-direct=环关；decoded-readback=环在且新鲜；frozen=环开但对端失联。
          driveSource: world.protocolLink?.enabled
            ? (world.loopConfirmed() ? 'decoded-readback' : 'frozen')
            : 'engine-direct',
          protocolLoop: gateway.loopSnapshot(),
          fieldSim: { enabled: fieldSimEnabled, ready: fieldSimReady, endpoint: `${fieldSimHost}:${fieldSimPort}` },
          demoScript,
          // 重启留存的实际生效情况写在健康里：值班员查「这一班是不是接的上」不该去猜命令行。
          runtimeState: {
            enabled: runtimeState.enabled,
            file: runtimeState.file,
            writeErrors: runtimeState.writeErrors,
            lastSavedAt: runtimeState.lastSavedAt,
            restoredFrom: stateRestore.doc ? { savedAt: stateRestore.doc.savedAt, leaseMs: stateRestore.doc.leaseMs } : null,
            restoreError: stateRestore.error,
            /** 坏文件挪去哪儿了（null = 没挪走或本来就没坏）。 */
            corruptFile: stateCorruptFile,
            acksQueued: queuedAcks,
            ackRestoreWindowMs: restoreWindowMs,
            leaseRestored: restoredLease,
            // 认领结果要等第一次派生才有（上面 alarmCounts 已经派生过）：排队几条、接回几条、丢了几条。
            restoreStats: alarmLedger.restoreStats,
          },
          host,
          note: '忠实驱动：独立场景运行包（迁移 scene + compiled PLC + behavior + Jolt），生产无 Vite SSR/editor；1400s 独立差分 1841432979 checks / 0 failures / maxAbsDelta=0。现场地址未提供前绑定表为空、verified=false。',
        });
        return;
      }
      if (pathname === '/api/state') {
        json(res, 200, world.snapshot());
        return;
      }
      if (pathname === '/api/devices') {
        const catalog = buildCatalog(world);
        const families = new Map(catalog.families.map((f) => [f.id, f.label]));
        const zones = new Map(catalog.zones.map((z) => [z.id, z.label]));
        json(res, 200, {
          schema: 'digital-twin/sim-devices@1',
          devices: world.devices.map((d) => {
            const item = catalog.states.flatMap((s) => s.devices).find((x) => x.instanceId === d.instanceId);
            return {
              id: d.instanceId,
              name: d.name,
              kind: d.kind,
              packageId: d.packageId,
              phase: d.phase,
              phaseLabel: d.phaseLabel,
              busy: d.busy,
              family: item?.family ?? 'other',
              familyLabel: families.get(item?.family ?? 'other') ?? '其他设备',
              zone: item?.zone ?? 'shop',
              zoneLabel: zones.get(item?.zone ?? 'shop') ?? '车间通用',
              state: item?.state ?? (d.busy ? 'busy' : 'idle'),
            };
          }),
        });
        return;
      }
      if (pathname === '/api/frame') {
        const size = Math.max(10, Math.min(trends.limit, Number(url.searchParams.get('window') ?? 120)));
        json(res, 200, currentFrame(size));
        return;
      }
      if (pathname === '/api/speeds') {
        json(res, 200, buildSpeeds(world));
        return;
      }
      if (pathname === '/api/catalog') {
        json(res, 200, buildCatalog(world));
        return;
      }
      if (pathname === '/api/metrics') {
        json(res, 200, buildMetrics(world, startedAt));
        return;
      }
      if (pathname === '/api/trends') {
        const size = Math.max(10, Math.min(trends.limit, Number(url.searchParams.get('window') ?? trends.limit)));
        json(res, 200, trends.window(size));
        return;
      }
      if (pathname === '/api/alarms') {
        json(res, 200, syncAlarms());
        return;
      }
      if (pathname === '/api/scene') {
        json(res, 200, buildScene(manifest));
        return;
      }
      if (pathname === '/api/tags') {
        json(res, 200, { schema: 'digital-twin/sim-tags@1', clock: Number(world.clock.toFixed(3)), tags: world.bus.entries() });
        return;
      }
      if (pathname === '/api/events') {
        const limit = Math.max(1, Math.min(240, Number(url.searchParams.get('limit') ?? 24)));
        json(res, 200, { schema: 'digital-twin/sim-events@1', events: world.events.slice(0, limit) });
        return;
      }
      if (pathname === '/api/audit' && req.method === 'GET') {
        // 只回最近若干条：台账是给人翻的，整本倒进浏览器会把值班墙卡住。
        const limit = Math.max(1, Math.min(2000, Number(url.searchParams.get('limit') ?? 200) || 200));
        const tailed = await journal.tail(limit);
        json(res, 200, {
          schema: 'digital-twin/sim-audit@1',
          enabled: journal.enabled,
          file: tailed.file,
          // 裁痕侧账不参与滚动：活账本裁过谁，两轮滚动之后只剩这一份说得出。
          pruneFile: journal.pruneFile,
          requested: limit,
          writeErrors: journal.writeErrors,
          unreadable: tailed.unreadable,
          count: tailed.records.length,
          entries: tailed.records,
          ...(journal.enabled ? {} : { message: '审计未启用（--no-audit 或 TWIN_AUDIT 为空）：本轮操作不留痕' }),
        });
        return;
      }
      if (pathname === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 1500\n\n');
        res.write('event: hello\ndata: ' + JSON.stringify({ schema: API_SCHEMA, frameSchema: 'digital-twin/sim-frame@1', deviceCount: world.devices.length, auto: world.auto }) + '\n\n');
        res.write('event: frame\ndata: ' + JSON.stringify(currentFrame(120)) + '\n\n');
        sseClients.add(res);
        const keepAlive = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(keepAlive);
          }
        }, 15000);
        req.on('close', () => {
          clearInterval(keepAlive);
          sseClients.delete(res);
          poseClientSig.delete(res);
        });
        return;
      }
      if (pathname === '/api/command' && req.method === 'POST') {
        const body = await readBody(req);
        const result = executeCommand(body);
        res.dtAudit.kinds = commandKinds(pathname, body);
        res.dtAudit.summary = auditDigest(body) || `command ${result.code}`;
        json(res, result.ok ? 200 : CONFLICT_CODES.has(result.code) ? 409 : 400, { ...result, state: world.snapshot() });
        return;
      }
      if (pathname === '/api/batch' && req.method === 'POST') {
        const body = await readBody(req);
        const commands = Array.isArray(body?.commands) ? body.commands : [];
        res.dtAudit.kinds = commandKinds(pathname, body);
        if (!commands.length) {
          res.dtAudit.summary = '批量 0 条';
          json(res, 400, { ok: false, code: 'EMPTY_BATCH', message: 'commands 为空' });
          return;
        }
        if (commands.length > 64) {
          res.dtAudit.summary = `批量 ${commands.length} 条：超上限整批未执行`;
          json(res, 400, { ok: false, code: 'BATCH_TOO_LARGE', message: `批量最多 64 条，收到 ${commands.length} 条；未执行任何命令` });
          return;
        }
        // 事务口径：默认遇错即停。现场批量下发要能回答「执行到了第几条、后面几条没跑」，
        // 而不是把坏命令和它后面的好命令一起跑完再统一 409——那等于悄悄改了工艺状态。
        // 没有回滚：命令直接落在忠实运行时上，做不到把 Jolt 世界倒回上一条之前，所以只如实报告已执行范围。
        const stopOnError = body?.on_error !== 'continue';
        const results = [];
        let failed = null;
        for (let index = 0; index < commands.length; index++) {
          let one;
          try {
            one = executeCommand(commands[index]);
          } catch (error) {
            one = { ok: false, code: 'COMMAND_EXCEPTION', message: error instanceof Error ? error.message : String(error) };
          }
          results.push({ index, ...one });
          if (!one.ok) {
            failed = { index, code: one.code ?? 'COMMAND_REJECTED', message: one.message };
            if (stopOnError) break;
          }
        }
        const skipped = stopOnError ? commands.length - results.length : 0;
        const ok = !failed && skipped === 0;
        res.dtAudit.summary = `批量 ${commands.length} 条 · ${stopOnError ? '遇错即停' : '继续执行'} · 成功 ${results.filter((r) => r.ok).length} 跳过 ${skipped}` + (failed ? ` · 止于第 ${failed.index} 条 ${failed.code}` : '');
        json(res, ok ? 200 : 409, {
          ok,
          mode: stopOnError ? 'stop-on-error' : 'continue',
          executed: results.filter((r) => r.ok).length,
          skipped,
          failed,
          results,
          state: world.snapshot(),
        });
        return;
      }
      if (pathname === '/api/tag' && req.method === 'POST') {
        const body = await readBody(req);
        const result = executeCommand({ kind: 'tag', ...body });
        res.dtAudit.kinds = ['tag'];
        res.dtAudit.summary = `写标签 ${String(body?.tag ?? '').slice(0, 48)} → ${String(body?.value ?? '').slice(0, 48)} · 署名 ${String(body?.writer ?? '未署名').slice(0, 24)}`;
        json(res, result.ok ? 200 : result.code === 'CONTROL_BUSY' ? 409 : 400, { ...result, tags: world.bus.entries() });
        return;
      }
      // ── 告警确认（值班员动作，必须署名） ────────────────────────────────────
      if ((pathname === '/api/alarms/ack' || pathname === '/api/alarms/unack') && req.method === 'POST') {
        const body = await readBody(req);
        const kind = pathname.endsWith('/ack') ? 'ack' : 'unack';
        const result = alarmAction(kind, body);
        res.dtAudit.summary = `${kind === 'ack' ? '确认' : '撤销确认'}告警 id=${String(body?.id ?? '').slice(0, 48)} 值班=${String(body?.owner ?? '匿名').slice(0, 48)}`;
        const status = result.ok ? 200 : result.code === 'OWNER_REQUIRED' || result.code === 'ALARM_NOT_FOUND' ? 400 : 409;
        json(res, status, result);
        return;
      }
      // ── P3 现场协议绑定 ────────────────────────────────────────────────────
      if (pathname === '/api/protocol/config' && req.method === 'GET') {
        // 现场工程师习惯把 user:pass 写进端点串，这个接口过去谁都能 GET：回显一律脱敏。
        json(res, 200, redact(gateway.config));
        return;
      }
      if (pathname === '/api/protocol/config' && req.method === 'POST') {
        const body = await readBody(req);
        // 摘要不带请求体：端点串里可能写着 user:pass，那正是回显要脱敏的同一个面。
        res.dtAudit.summary = `保存协议绑定（${Array.isArray(body?.bindings) ? body.bindings.length : '整份'} 条地址绑定，端点口令不入账）`;
        // 脱敏值不能存回去：表格里看到 *** 直接提交，会把真端点覆盖成星号。宁可报错让人重填。
        if (JSON.stringify(body ?? null).includes('***')) {
          json(res, 400, { ok: false, code: 'MASKED_VALUE', message: '提交内容里含回显遮罩 ***：请把真实的端点/地址重新填入后再保存' });
          return;
        }
        const result = await gateway.save(body);
        json(res, result.ok ? 200 : 400, result.config ? { ...result, config: redact(result.config) } : result);
        return;
      }
      if (pathname === '/api/protocol/status') {
        json(res, 200, redact(gateway.snapshot()));
        return;
      }
      // 协议环观测：这一跳把"驱动值到底是不是过线来的"变成可断言的数据。
      if (pathname === '/api/protocol/loop') {
        const link = world ? world.protocolSnapshot() : null;
        json(res, 200, {
          ok: true,
          ...gateway.loopSnapshot(),
          fieldSim: { enabled: fieldSimEnabled, ready: fieldSimReady, endpoint: `${fieldSimHost}:${fieldSimPort}` },
          driveSource: link?.enabled ? (link.confirmed ? 'decoded-readback' : 'frozen') : 'engine-direct',
          world: link,
          lastRaw: gateway.loopStats.lastRaw,
        });
        return;
      }
      if (pathname === '/api/protocol/test' && req.method === 'POST') {
        const body = await readBody(req);
        const by = body.verifiedBy === 'loopback-sim' ? 'loopback-sim' : 'field';
        res.dtAudit.summary = `连通测试 ${String(body.id ?? '').slice(0, 48)} · ${by}`;
        const result = await gateway.test(String(body.id ?? ''), by);
        json(res, result.ok ? 200 : 502, result);
        return;
      }
      if (pathname === '/api/protocol/write' && req.method === 'POST') {
        const body = await readBody(req);
        res.dtAudit.summary = `现场写点 ${String(body.id ?? '').slice(0, 48)} ← ${String(body.value ?? '').slice(0, 48)}`;
        const result = await gateway.writeOnce(String(body.id ?? ''), body.value);
        json(res, result.ok ? 200 : 400, result);
        return;
      }
      json(res, 404, { ok: false, code: 'NOT_FOUND', message: '未知接口 ' + pathname });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('只提供 GET / HEAD');
      return;
    }
    await serveStatic(req, res, pathname);
  } catch (error) {
    json(res, Number(error.status) || 500, { ok: false, code: error.code || 'INTERNAL_ERROR', message: error.message });
  }
};

// TLS：--tls-cert/--tls-key 成对给才起 https。自签证书只用于离线自测与内网起步，
// 浏览器一定会报不受信任——那是预期的，不代表现场 TLS 已完成验证（现场要用受信任 CA 签发的证书）。
if (Boolean(tlsCert) !== Boolean(tlsKey)) {
  console.error('--tls-cert 与 --tls-key 必须成对提供');
  process.exit(2);
}
const server = tlsCert && tlsKey
  ? https.createServer({ cert: await readFile(path.resolve(tlsCert)), key: await readFile(path.resolve(tlsKey)) }, handler)
  : http.createServer(handler);

try {
  await stat(path.join(root, 'index.html'));
} catch {
  console.error('未找到 viewer/dist/index.html：请先执行 npm run build（或仅代码验证 npm run build:code）。');
  process.exit(1);
}

server.listen(port, host, () => {
  const scheme = tlsCert ? 'https' : 'http';
  console.log(`独立迁移查看器：${scheme}://${host}:${port} （静态 viewer/dist + 本地模拟驱动接口 /api/*）`);
  // 鉴权与 TLS 的实际生效状态每次起服都打出来：交付现场看一眼日志就知道这台是裸跑还是上了锁，
  // 不用去猜命令行里到底传了什么。
  console.log('[security] 鉴权=' + (auth ? `开（--auth ${authFile}，${auth.tokens.size} 个令牌角色 viewer/operator/engineer）` : '关（匿名可执行 /api/command，仅适用于环回开发）')
    + ' · TLS=' + (tlsCert ? `开（${tlsCert}；自签证书浏览器会报不受信任，现场换受信任 CA）` : '关')
    + ' · 绑定=' + host + (isLoopback(host) ? '（环回）' : '（非环回）'));
  if (!auth && !isLoopback(host)) console.log('[security] 警告：非环回绑定 + 未鉴权（--allow-unauthenticated-lan）。同一网段任何人都能改这条线的运行状态。');
  console.log('[audit] 操作账本=' + (journal.enabled ? `${auditFile}（只追加；滚动上限 ${auditMaxMb} MB，保留 ${auditKeep} 份；读接口 GET /api/audit）` : '关闭（--no-audit：本轮写操作不留痕，只可用于自动化门）'));
  // 接手情况每次起服都要看一眼：上一班确认过什么、这条线现在归谁，不该靠回忆命令行。
  // 读回报错时不许说成「没有状态文件」：那会把一份写坏的账说成从没存在过。
  const saved = stateRestore.doc;
  const handoff = stateRestore.error
    ? `读回失败（${stateRestore.error}）${stateCorruptFile ? ` · 原件留在 ${stateCorruptFile}` : ''}`
    : !saved
      ? runtimeState.enabled ? '无状态文件（本机首次起服）' : '未启用'
      : `确认排队 ${queuedAcks} 条 · 租约${restoredLease ? '已接手' : '未接手（已过 TTL 或本来没有）'} · 落盘于 ${new Date(saved.savedAt).toISOString()}`;
  console.log('[state] 运行状态=' + (runtimeState.enabled
    ? `${stateFile}（租约 + 未清除的告警确认；覆盖写、只留最新；确认认领窗口 ${Math.round(restoreWindowMs / 1000)} s）`
    : '关闭（--no-state：重启后控制权与确认全部归零）') + ' · 重启接手=' + handoff);
  console.log('[api] /api/health /api/state /api/frame /api/devices /api/catalog /api/metrics /api/trends /api/alarms /api/alarms/ack /api/alarms/unack /api/speeds /api/scene /api/tags /api/events /api/audit /api/stream /api/command /api/batch /api/session /api/protocol/*');
});

// 收线前把排队的账落盘：Ctrl+C 时最后没写完的往往正是「谁把线停下来的」那一条。
// 但磁盘卡死不能变成「按停止键没反应」，所以再给 1.5 s 兜底，到点直接走。
// 状态文件与账本同一条链上等：最后确认/最后交接没写进去，下一班起来看到的就是过时的一条线归谁。
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    // 先收从站：从站留着会让下一次起服撞端口，也会让"环断"这件事看起来像是服务自己挂的。
    stopFieldSim();
    const deadline = setTimeout(() => process.exit(0), 1500);
    void Promise.allSettled([journal.flush(), runtimeState.flush()]).finally(() => {
      clearTimeout(deadline);
      process.exit(0);
    });
  });
}
process.on('exit', () => stopFieldSim());
