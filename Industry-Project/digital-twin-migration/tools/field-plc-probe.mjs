// 现场 PLC 只读探针 —— 带去产线边敲一条命令，就能把地址表逐条探明并留下可复核的证据。
// 三道安全阀：
//  1. 默认只读。整趟只发 Modbus FC1/2/3/4 与 OPC UA read，一个写请求都不发。
//  2. 读→写→读要两道锁同时给：--roundtrip 开意图，--write-ids 点名到具体绑定。写回同值也是对运行中设备的一次写。
//  3. 地址表默认只读不写。回写的 verified 只在 --roundtrip --apply 时落盘，且先把原件存成 .bak。
// 地址表为空即如实报 blocked-external-input：不猜地址、不编 reachable、不把回环当现场。
//
// 用法：
//   node tools/field-plc-probe.mjs [--config data/field-addresses.json] [--repeat 3] [--gap 60] [--timeout 3000]
//                                  [--only id1,id2] [--roundtrip --write-ids id1,id2|all] [--apply]
//                                  [--out evidence/….json] [--json] [--help]
// 退出码：0 全部读通；1 有读不通的绑定；2 用法/地址表非法（拒绝连现场）；3 没有绑定可探（现场地址未提供）。
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const { validateBinding, endpointHost } = await import('../viewer/src/protocol/types.ts');
const { ModbusTcpClient, parseAddress, registerCount, decodeRegisters } = await import('../viewer/src/protocol/modbus.ts');
const { OpcUaClient } = await import('../viewer/src/protocol/opcua.ts');
const { ProtocolGateway } = await import('../viewer/src/protocol/gateway.ts');

const argv = process.argv.slice(2);
const has = (name) => argv.includes(name);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback; };
const int = (v, fallback) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : fallback);
const asText = (v) => String(v ?? '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const USAGE = `现场 PLC 只读探针（默认零写入）
  --config <文件>     地址表，默认 \${TWIN_FIELD_ADDRESSES:-data/field-addresses.json}
  --only <id,id>      只探这些绑定（默认全部）
  --repeat <1-20>     每条读几次，用于看抖动与是否卡死在同一个值（默认 3）
  --gap <ms>          两次请求之间的间隔，别把现场网关问爆（默认 60）
  --timeout <ms>      单次请求超时（默认 3000）
  --roundtrip         允许读→写回同值→再读；必须同时用 --write-ids 点名
  --write-ids <list>  允许写入的绑定 id，逗号分隔；全放要显式写 all
  --apply             把往返得到的 verified 回写地址表（先存 .bak），否则地址表一个字节都不动
  --out <文件>        证据 JSON 路径
  --json              只打印证据 JSON，不打进度
退出码：0 全部读通 / 1 有读不通 / 2 用法或地址表非法（拒绝连现场）/ 3 现场地址未提供`;

const configPath = path.resolve(asText(opt('--config', process.env.TWIN_FIELD_ADDRESSES ?? path.join(root, 'data', 'field-addresses.json'))));
const repeat = Math.min(20, Math.max(1, int(opt('--repeat', 3), 3)));
const gapMs = Math.min(5000, Math.max(0, int(opt('--gap', 60), 60)));
const timeoutMs = Math.min(60_000, Math.max(200, int(opt('--timeout', 3000), 3000)));
const roundtrip = has('--roundtrip');
const apply = has('--apply');
const writeIdsRaw = asText(opt('--write-ids', ''));
const onlyRaw = asText(opt('--only', ''));
const jsonOnly = has('--json');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outPath = path.resolve(asText(opt('--out', path.join(root, 'evidence', `field-plc-probe-${stamp}.json`))));

const say = (...args) => { if (!jsonOnly) console.log(...args); };

// 端点串里可能写着 user:pass（现场工程师习惯这么存），证据要外发到交付包里：一律遮罩。
// 适配器抛出的错误串经常把整个 URL 回显出来（node-opcua 就这么干），所以入证据前同样要过一遍。
function safeEndpoint(endpoint) {
  return asText(endpoint).replace(/\/\/([^/@]+@)/, '//***@');
}

function scrub(text) {
  return asText(text)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1***@')
    .replace(/(^|[\s(])[\w.+-]+:[\w.+-]+@(?=\d|\[|[a-z])/gi, '$1***@')
    .slice(0, 300);
}

function hostClass(endpoint) {
  const host = endpointHost(endpoint);
  if (host === 'localhost' || host === '::1' || host.startsWith('127.')) return 'loopback';
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return host.includes(':') ? 'ipv6-literal' : 'dns-name';
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10) return 'private-rfc1918';
  if (a === 172 && b >= 16 && b <= 31) return 'private-rfc1918';
  if (a === 192 && b === 168) return 'private-rfc1918';
  if (a === 169 && b === 254) return 'link-local';
  return 'public-or-routed';
}

function engineering(b, raw) {
  if (typeof raw === 'boolean') return raw;
  return Number(raw) * (b.scale ?? 1) + (b.offset ?? 0);
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

const evidence = {
  schema: 'digital-twin/field-plc-probe@1',
  generatedAt: new Date().toISOString(),
  tool: 'tools/field-plc-probe.mjs',
  node: process.version,
  mode: roundtrip ? 'roundtrip' : 'read-only',
  config: { file: configPath, exists: false, sha256: null, bindings: 0, writeThrough: null },
  plan: { repeat, gapMs, timeoutMs, only: onlyRaw || 'all', writeIds: writeIdsRaw || null, apply, endpoints: [] },
  bindings: [],
  totals: { bindings: 0, reachable: 0, partial: 0, unreachable: 0, readErrors: 0, writeVerified: 0, writeRefused: 0, writeNotAttempted: 0 },
  blockedBy: null,
  warnings: [],
  exitCode: null,
  note: [
    '读通只证明：该地址在网络上应答、且按 dataType/wordOrder 解得出数。不证明这个寄存器在工艺上就是那个含义（仍需与操作工一起看一次真实变化）。',
    '写回同值也是对现场的一次写：计数器、线圈、使能位可能因此可见地动一下。跑之前先与工艺确认该点可写。',
    '端点落在本机回环时，往返对手是模拟器，verifiedBy 记 loopback-sim 而不是 field：这条证据只证明适配器路径通，不构成现场接入依据。',
  ].join(' '),
};

function exitCodeOf(ev) {
  if (ev.blockedBy === 'field-addresses-missing' || ev.blockedBy === 'field-addresses-empty') return 3;
  if (ev.aborted) return 2;
  // 点名要验的点没验过，和读不通一样是「本轮没有全部通过」：不能报 0 让现场以为可以收尾。
  return ev.totals.readErrors > 0 || ev.totals.unreachable > 0 || ev.totals.writeRefused > 0 ? 1 : 0;
}

async function finish() {
  evidence.exitCode = exitCodeOf(evidence);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  if (jsonOnly) console.log(JSON.stringify(evidence, null, 2));
  else {
    console.log('');
    console.log(`[probe] 证据已写入 ${path.relative(root, outPath)}`);
    console.log(`[probe] 绑定 ${evidence.totals.bindings} · 读通 ${evidence.totals.reachable} · 部分 ${evidence.totals.partial} · 不通 ${evidence.totals.unreachable} · 写校验 ${evidence.totals.writeVerified}`);
    for (const w of evidence.warnings) console.log('[warn] ' + w);
    if (evidence.blockedBy) console.log('[blocked] ' + evidence.blockedBy);
  }
  process.exit(evidence.exitCode);
}

function failUsage(message) {
  evidence.aborted = 'usage-or-config-invalid';
  console.error('[probe] 拒绝连接现场：' + message);
  console.error(USAGE);
  return finish();
}

async function run() {
  if (has('--help') || has('-h')) {
    console.log(USAGE);
    process.exit(0);
  }

  // ── 1. 地址表：读、校验，非法就停在这里，一个请求都不发 ─────────────────────
  let text;
  try {
    text = await readFile(configPath, 'utf8');
    evidence.config.exists = true;
  } catch (error) {
    const code = error?.code;
    evidence.blockedBy = code === 'ENOENT' ? 'field-addresses-missing' : 'config-unreadable';
    evidence.warnings.push(code === 'ENOENT'
      ? `地址表不存在：${configPath}。现场地址尚未提供属正常状态；按 contracts/protocol-binding.template.json 登记真实地址后再跑本探针。`
      : `地址表读不到（${code ?? error}）：${configPath}`);
    say(`[probe] 地址表 ${configPath} → ${evidence.blockedBy}`);
    return finish();
  }
  evidence.config.sha256 = createHash('sha256').update(text).digest('hex').slice(0, 16);

  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    evidence.aborted = 'config-not-json';
    console.error('[probe] 地址表不是合法 JSON，拒绝连接现场：' + error.message);
    return finish();
  }
  if (config?.schema !== 'digital-twin/field-addresses@1' || !Array.isArray(config.bindings)) {
    evidence.aborted = 'config-schema-mismatch';
    console.error('[probe] 地址表 schema 必须是 digital-twin/field-addresses@1 且含 bindings 数组，拒绝连接现场');
    return finish();
  }
  evidence.config.bindings = config.bindings.length;
  evidence.config.writeThrough = Boolean(config.writeThrough);
  if (config.writeThrough) evidence.warnings.push('地址表 writeThrough=true：服务运行时会持续向现场写值。本探针不依赖该开关，但要提醒现场确认它是否该开。');

  const problems = [];
  const seen = new Set();
  for (const b of config.bindings) {
    const err = validateBinding(b);
    if (err) problems.push(`${b?.id ?? '?'}: ${err}`);
    if (seen.has(b?.id)) problems.push(`${b?.id}: 重复 id`);
    seen.add(b?.id);
  }
  if (problems.length) {
    evidence.aborted = 'config-invalid';
    evidence.problems = problems;
    console.error(`[probe] 地址表有 ${problems.length} 处非法，拒绝连接现场：`);
    for (const p of problems) console.error('  · ' + p);
    return finish();
  }
  // 旧口径下只读点凭一次读就能置 verified；现口径要求读→写→读。这类既成标记要现场重核，不能被探针悄悄背书。
  const legacy = config.bindings.filter((b) => b.verified && b.direction === 'read').map((b) => b.id);
  if (legacy.length) {
    evidence.notEndorsed = legacy;
    evidence.warnings.push(`这些只读点表上写着 verified=true（${legacy.join(', ')}）：只读地址没有写路径可验，本轮不予确认，请现场重核后清除标记。`);
  }

  let targets = config.bindings;
  if (onlyRaw) {
    const wanted = onlyRaw.split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = wanted.filter((id) => !seen.has(id));
    if (unknown.length) return failUsage(`--only 里有不存在的绑定：${unknown.join(', ')}`);
    targets = targets.filter((b) => wanted.includes(b.id));
  }

  if (!targets.length) {
    evidence.blockedBy = 'field-addresses-empty';
    evidence.warnings.push('地址表里没有任何绑定：现场地址未提供。这一步没有可探的对象，探针不做任何猜测性连接。');
    say('[probe] 地址表为空 · 现场地址未提供（blocked-external-input）· 未发起任何连接');
    return finish();
  }

  // ── 2. 写权限：两道锁不齐就退化为只读 ───────────────────────────────────────
  const writable = targets.filter((b) => b.direction !== 'read');
  const writeAllowed = new Set();
  if (roundtrip) {
    if (!writeIdsRaw) {
      evidence.aborted = 'roundtrip-without-write-ids';
      console.error('[probe] --roundtrip 必须同时给 --write-ids（点名到绑定，全放要显式写 all）。本轮一个写请求都不发。');
      return finish();
    }
    for (const id of writeIdsRaw === 'all' ? writable.map((b) => b.id) : writeIdsRaw.split(',').map((s) => s.trim()).filter(Boolean)) writeAllowed.add(id);
    const unknown = [...writeAllowed].filter((id) => !seen.has(id));
    if (unknown.length) return failUsage(`--write-ids 里有不存在的绑定：${unknown.join(', ')}`);
    const notWritable = [...writeAllowed].filter((id) => !writable.some((b) => b.id === id));
    if (notWritable.length) evidence.warnings.push(`--write-ids 里的只读点已忽略（只读地址无写路径）：${notWritable.join(', ')}`);
  } else if (writable.length) {
    say(`[probe] 只读模式：${writable.length} 条可写绑定本轮不写。要读→写→读请加 --roundtrip --write-ids <id,…>`);
  }
  if (apply && !roundtrip) evidence.warnings.push('--apply 需要配合 --roundtrip：本轮没有往返结果可回写，地址表保持不变。');

  const endpoints = [...new Set(targets.map((b) => safeEndpoint(b.endpoint)))];
  evidence.plan.endpoints = endpoints.map((e) => ({ endpoint: e, hostClass: hostClass(e) }));
  for (const ep of evidence.plan.endpoints) {
    if (ep.hostClass === 'loopback') evidence.warnings.push(`端点 ${ep.endpoint} 在本机回环：往返成功也只证明适配器路径，不算现场证据（verifiedBy 会被记成 loopback-sim）。`);
  }

  say(`[probe] 地址表 ${path.relative(root, configPath)}（sha256 ${evidence.config.sha256}）· 绑定 ${targets.length} 条`);
  say(`[probe] 端点 ${endpoints.join(', ')} · 模式 ${evidence.mode}${writeAllowed.size ? ` · 允许写 ${[...writeAllowed].join(',')}` : ' · 零写入'}`);
  say(`[probe] 每条读 ${repeat} 次，间隔 ${gapMs}ms，超时 ${timeoutMs}ms`);
  say('');

  // ── 3. 只读趟：客户端按端点复用，串行问不并发，别把现场网关问爆 ────────────────
  const clients = new Map();
  function clientFor(b) {
    const key = b.protocol + '|' + b.endpoint;
    const cached = clients.get(key);
    if (cached) return cached;
    const created = b.protocol === 'modbus-tcp'
      ? (() => {
          const mb = new ModbusTcpClient(b.endpoint, 1, timeoutMs);
          return {
            async read(binding) {
              const area = parseAddress(binding.address);
              if (area.kind === 'coil' || area.kind === 'discrete') return (await mb.readBits(area, 1))[0];
              const buf = await mb.readRegisters(area, registerCount(binding.dataType));
              return decodeRegisters(buf, binding.dataType, binding.wordOrder === 'le' ? 'le' : 'be');
            },
            close() { mb.close(); },
          };
        })()
      : (() => {
          const ua = new OpcUaClient(b.endpoint);
          return { read: (binding) => ua.read(binding.address, binding.dataType), close() { void ua.close(); } };
        })();
    clients.set(key, created);
    return created;
  }

  try {
    for (const b of targets) {
      const row = {
        id: b.id, tag: b.tag, protocol: b.protocol, endpoint: safeEndpoint(b.endpoint), address: b.address,
        dataType: b.dataType, wordOrder: b.wordOrder === 'le' ? 'le' : 'be', scale: b.scale ?? 1, offset: b.offset ?? 0,
        direction: b.direction, verifiedBefore: Boolean(b.verified), verifiedByBefore: b.verifiedBy ?? null,
        reads: [], summary: null, roundtrip: null, verifiedAfter: Boolean(b.verified), verdict: 'not-probed',
      };
      evidence.bindings.push(row);
      const latencies = [];
      const values = [];
      let errors = 0;
      let lastError = null;
      for (let i = 0; i < repeat; i++) {
        const t0 = Date.now();
        try {
          const raw = await clientFor(b).read(b);
          const latencyMs = Date.now() - t0;
          const value = engineering(b, raw);
          latencies.push(latencyMs);
          values.push(value);
          row.reads.push({ ok: true, raw, value, latencyMs });
        } catch (error) {
          errors += 1;
          lastError = scrub(error?.message ?? error);
          row.reads.push({ ok: false, error: lastError, latencyMs: Date.now() - t0 });
        }
        if (gapMs && i < repeat - 1) await sleep(gapMs);
      }
      row.summary = {
        ok: values.length,
        errors,
        minMs: latencies.length ? Math.min(...latencies) : null,
        maxMs: latencies.length ? Math.max(...latencies) : null,
        medianMs: median(latencies),
        lastValue: values.length ? values[values.length - 1] : null,
        distinctValues: new Set(values.map((v) => String(v))).size,
        changing: new Set(values.map((v) => String(v))).size > 1,
        lastError,
      };
      row.verdict = errors === 0 ? 'reachable' : values.length ? 'partial' : 'unreachable';
      if (row.verdict === 'reachable') evidence.totals.reachable += 1;
      else if (row.verdict === 'partial') evidence.totals.partial += 1;
      else evidence.totals.unreachable += 1;
      evidence.totals.readErrors += errors;
      say(`  ${row.verdict === 'reachable' ? 'OK  ' : row.verdict === 'partial' ? 'PART' : 'FAIL'} ${b.id.padEnd(18)} ${b.address.padEnd(16)} ${b.dataType.padEnd(8)} → ${row.summary.lastValue ?? '—'}  ${row.summary.medianMs ?? '—'}ms${row.summary.changing ? '  (在变)' : ''}${lastError ? '  ' + lastError : ''}`);
    }
  } finally {
    for (const [, c] of clients) c.close();
    clients.clear();
  }
  evidence.totals.bindings = evidence.bindings.length;

  // ── 4. 往返趟：走运行时同一个网关；回写落临时副本，除非 --apply ─────────────────
  if (roundtrip && writeAllowed.size) {
    const scratch = path.join(os.tmpdir(), `twin-field-probe-${process.pid}.json`);
    const gateway = new ProtocolGateway(scratch);
    gateway.config = structuredClone(config);
    for (const b of gateway.config.bindings) gateway.status.set(b.id, { id: b.id, ok: false, verified: b.verified, verifiedBy: b.verifiedBy });
    try {
      say('');
      for (const row of evidence.bindings) {
        if (row.direction === 'read' || !writeAllowed.has(row.id)) {
          row.roundtrip = { attempted: false, reason: row.direction === 'read' ? '只读点无写路径' : '未被 --write-ids 点名' };
          evidence.totals.writeNotAttempted += 1;
          continue;
        }
        const result = await gateway.test(row.id, 'field');
        row.roundtrip = { attempted: true, ok: result.ok, message: scrub(result.message), latencyMs: result.latencyMs ?? null, verifiedBy: result.status?.verifiedBy ?? null };
        row.verifiedAfter = Boolean(result.status?.verified);
        if (result.ok && result.status?.verified) {
          evidence.totals.writeVerified += 1;
          say(`  RWR ${row.id.padEnd(18)} ${result.message}`);
        } else {
          evidence.totals.writeRefused += 1;
          say(`  RWR ${row.id.padEnd(18)} 未取得写校验：${result.message}`);
        }
      }
      if (apply) {
        await writeFile(`${configPath}.bak-${stamp}`, text, 'utf8');
        await writeFile(configPath, `${JSON.stringify(gateway.config, null, 2)}\n`, 'utf8');
        evidence.applied = { file: configPath, backup: `${configPath}.bak-${stamp}`, writeVerified: evidence.totals.writeVerified };
        say(`[probe] 已回写 ${configPath}（原件存于 .bak-${stamp}）· 服务进程要重启或在面板重新保存才会读到新表`);
      }
    } finally {
      gateway.stop();
      await rm(scratch, { force: true }).catch(() => {});
    }
  }

  // ── 5. 缺口如实登记 ─────────────────────────────────────────────────────────
  const gaps = evidence.bindings.filter((r) => !r.verifiedAfter)
    .map((r) => `${r.id}(${r.verdict}${r.roundtrip?.attempted ? (r.roundtrip.ok ? ' · 写校验过' : ' · 写校验失败') : ' · 未做往返'})`);
  for (const id of legacy) gaps.push(`${id}(表上写着 verified=true · 只读点无写路径可验 · 本探针不予背书)`);
  if (gaps.length) evidence.gaps = gaps;
  if (evidence.mode === 'read-only') evidence.warnings.push('本轮只读：没有任何绑定因本次运行取得读→写→读证据，地址表里的 verified 一律保持原值。');
  await finish();
}

await run();
