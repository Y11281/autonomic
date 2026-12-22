// 引擎 观察 round4（精确计时版）：自行打开原项目驱动，用 sim.stepBy({until}) 暂停态精确推进到每个仿真时钟里程碑，
// 逐设备截图观察驱动效果/原理/意图/职能。只读访问 5199（v12 副本，已证与 source 逐字节一致）；无头 Chrome+SwiftShader。
// 里程碑取自权威整场录制相位（evidence/reference-story-analysis.json）；语义见 demoReference.ts。不触碰用户标签页。
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.DT_CDP_PORT || 9464);
const PROFILE = process.env.DT_CDP_PROFILE || '.cdp-dt-round4';
const URL_TARGET = process.env.DT_URL || 'http://localhost:5199/app/index.html?scene=demo';
const outDir = path.resolve('evidence/reference-observe-round4');
await mkdir(path.resolve(PROFILE), { recursive: true });
await mkdir(outDir, { recursive: true });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.resolve(PROFILE)}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--window-size=1024,640', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let wsUrl = null;
for (let i = 0; i < 80; i++) { try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); const p = l.find(t => t.type === 'page' && t.url.startsWith('about:blank')); if (p?.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; } } catch {} await sleep(500); }
if (!wsUrl) { console.error('NO_CHROME'); try { chrome.kill(); } catch {} process.exit(2); }
const ws = new WebSocket(wsUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let nextId = 1; const pending = new Map(); const logs = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Runtime.exceptionThrown') logs.push('[exc] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)); };
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) return { __error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 400) }; return r.result?.value; };
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 640, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_TARGET });
const t0 = Date.now();
while (Date.now() - t0 < 240000) { await sleep(2000);
  const st = await ev(`(() => { const h = window.__dt; if (!h || !h.view) return 'boot'; let busy = null; try { busy = h.assetsBusy ? h.assetsBusy() : null; } catch {}
    return (h.view.entries && h.view.entries.size > 200 && busy === false) ? 'ready' : 'wait'; })()`);
  if (st === 'ready') { console.log('SETTLED', Date.now() - t0); break; } }

// 复位到 sim≈0：demo 载入会自动跑，先 Stop（拆世界+复位 rig），再 Start+setPaused 原子下发（worker 建好世界即暂停）。
console.log('STOP', await ev(`(() => { const b = document.querySelector('button[aria-label="Stop Simulation"]'); if (b) { b.click(); return 'stopped'; } return 'no stop btn'; })()`));
await sleep(1000);
console.log('START+PAUSE', await ev(`(() => { const s = window.__dt.sim; const b = document.querySelector('button[aria-label="Start Simulation"]'); if (b) b.click(); s.setPaused(true); return { running: s.running }; })()`));
let workerReady = false;
for (let i = 0; i < 120; i++) {
  const status = await ev(`(() => ({ paused: window.__dt.store.getState().paused, jolt: Boolean(window.__dt.sim.joltInfo), frame: window.__dt.view.lastFrameSimTime }))()`);
  if (status?.paused && status.jolt && typeof status.frame === 'number') { workerReady = true; console.log('WORKER_READY', status); break; }
  await sleep(1000);
}
if (!workerReady) throw new Error('引擎 worker 未在 120s 内进入 paused + ready');
// start 会重新订阅 onFrame，故钩子在 start 之后重装。
console.log('HOOK', await ev(`(() => { const s = window.__dt.sim; window.__acc = { simTime: 0 }; window.__prev = s.onFrame;
  window.__accOnly = (f) => { const a = window.__acc; for (const k in f) { if (f[k] !== undefined) a[k] = f[k]; } a.simTime = f.simTime; };
  window.__full = (f) => { window.__accOnly(f); if (window.__prev) window.__prev(f); };
  s.onFrame = window.__accOnly; return { installed: true, sim: +(window.__acc.simTime||0).toFixed(2), running: s.running }; })()`));
await sleep(300);

// 状态探针：仿真时钟 + watch 相位 + 两车渲染世界位姿 + 输送机速度 + 机器人关节 + 货物计数。
const STATE = `(() => { const s = window.__dt.sim; const a = window.__acc || {}; const w = s.plcState && s.plcState.watch ? s.plcState.watch : {};
  const v = window.__dt.view; const vget = (id) => { const en = v.entries.get(id); const o = en && en.visual && en.visual.object; if (!o) return null; o.updateWorldMatrix(true,false); const e=o.matrixWorld.elements; return [e[12],e[13],e[14]].map(n=>+n.toFixed(3)); };
  const ph = {}; for (const k in w) { if (/Step$|Ready$|Done$|Muted$|Clear$|palletFull|layerDone|rowDone|shifting/.test(k)) ph[k] = w[k]; }
  return { sim: +(a.simTime||0).toFixed(3), count: a.count, phase: ph,
    agv216: vget('pt_216'), agv217: vget('pt_217'),
    speeds: a.conveyorSpeeds ? Object.entries(a.conveyorSpeeds).filter(([k,x])=>Math.abs(x)>1e-6).map(([k,x])=>[k,+x.toFixed(2)]) : null,
    robotJoints: a.joints ? a.joints.pt_160 : null, basePoses: a.basePoses || null }; })()`;
const LINK_IDS = ['pt_160','pt_145','pt_150','pt_151','pt_179','pt_192','pt_206','pt_208','pt_209','pt_216','pt_217','pt_2'];
const linkProbe = (id) => `(() => { const en = window.__dt.view.entries.get('${id}'); const o = en && en.visual && en.visual.object; const out = [];
  if (o) o.traverse(n => { if (n.userData && n.userData.linkName) { let renderable = false; n.traverse(c => { if (c.isMesh || c.isInstancedMesh) renderable = true; }); n.updateWorldMatrix(true,false); const e=n.matrixWorld.elements; out.push(['${id}', n.userData.linkName, [e[12],e[13],e[14]].map(x=>+x.toFixed(4)), renderable]); } });
  return out; })()`;
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 }); const b = Buffer.from(s.data, 'base64'); await writeFile(path.join(outDir, name + '.jpg'), b); console.log('shot', name, b.length); };
const cam = async (p, t) => { await ev(`(() => { const v = window.__dt.view; v.camera.position.set(${p[0]},${p[1]},${p[2]}); v.controls.target.set(${t[0]},${t[1]},${t[2]}); v.controls.update(); return 'ok'; })()`); await sleep(400); };
const stepTo = async (T) => {
  // 确保暂停 + 快进只累积不渲染。
  await ev(`(() => { const s = window.__dt.sim; s.setPaused(true); s.onFrame = window.__accOnly; return 'acc'; })()`);
  const r = await ev(`(async () => { const s = window.__dt.sim; const d = await s.stepBy({ until: ${T} }); return { sim: +(window.__acc.simTime||0).toFixed(3), done: d ? true : false }; })()`);
  // 到里程碑：恢复 full 并单步一帧，让视图把节点摆到该时钟并渲染，供截图/探针。
  await ev(`(() => { const s = window.__dt.sim; s.onFrame = window.__full; s.step(); return 'render'; })()`);
  await sleep(600);
  return r;
};

// 里程碑：[仿真时钟, 标签, 相机位, 相机目标, 观察意图]
const M = [
  [2, '01-initial', [14,9,12], [4,0.8,-2], '初始布局：供给叉车停驻西侧 dispenser 旁、机器人 idle、货架已有库存、进料排队的箱'],
  [12, '02-supply-carry', [3.6,3.2,-0.4], [-0.67,1.0,-4.0], '供给叉车 pt_217 叉取空托堆送往 dispenser（Supply.Step≈20 升叉搬运）'],
  [21, '03-supply-parked', [3.6,3.2,-0.4], [-0.67,1.0,-3.0], '供给叉车把托堆装入 dispenser magazine 后停驻（Supply.Step 40→0）'],
  [25, '04-robot-pick', [8.5,4,2.5], [4.5,1.2,-1.2], '机器人 pt_160 首次拾放：从进料 row 拾箱放到托盘（Main.Step 10→20）'],
  [30, '05-row-forming', [3.7,4.5,5.5], [3.7,1.0,0.04], '进料 row 形成：diverter pt_145 / blade-stop pt_150 / chain-transfer pt_151 排齐箱 row'],
  [36, '06-wrap-active', [8,4,-2.5], [3.7,1.2,-6.5], '首托缠膜进行中（OutStep=107；WrapStart=true，WrapDone 尚未到来）'],
  [58, '07a-rack-approach', [12,5,-3], [6,1,-8.75], '上架叉车接到 LaneFull 后向拾取位运动（Truck.Step=6，并非升叉完成点）'],
  [80, '07b-rack-lift', [12,5,-3], [6,1,-8.75], '上架叉车在 lane 末端取满托并升叉（Truck.Step=20，Lift≈600ms）'],
  [92, '08a-rack-bay-approach', [22,6,-3], [16,2,-11], '上架叉车携满托进入货架 bay（Truck.Step=24，尚未降叉）'],
  [94, '08b-rack-deposit', [22,6,-3], [16,2,-11], '上架叉车在货架 bay 降叉放托（Truck.Step=30，Drop≈600ms）'],
  [110, '09-rack-home', [30,6,-3], [22,1,-11.5], '上架叉车返回 home（Truck.Step 40→0）；第二托出料'],
  [660, '11-supply-2nd', [3.6,3.2,-0.4], [-0.67,1.0,-4.0], '供给叉车第二次补料（magazine 空，Supply.Step 再启）'],
];
const dumps = [];
for (const [target, label, cp, ct, intent] of M) {
  const adv = await stepTo(target);
  await sleep(400);
  const st = await ev(STATE);
  const links = [];
  for (const id of LINK_IDS) {
    console.log('LINK_PROBE_BEGIN', target, id);
    const partLinks = await ev(linkProbe(id));
    if (partLinks?.__error) throw new Error(partLinks.__error);
    links.push(...partLinks);
    console.log('LINK_PROBE_END', target, id, partLinks.length);
  }
  const robot = links.filter(([id, name, p]) => id === 'pt_160').map(([id, name, p]) => [name, p]);
  console.log('\n=== MILESTONE', label, 'target', target, 'adv', JSON.stringify(adv), '===', intent);
  console.log('STATE', JSON.stringify(st));
  dumps.push({ label, target, intent, advance: adv, state: st, robotLinks: robot, deviceLinks: links });
  await cam(cp, ct); await shot(label + '-close');
}
await writeFile(path.join(outDir, 'observe-round4.json'), JSON.stringify({ url: URL_TARGET, ms: Date.now() - t0, dumps, logs }, null, 2), 'utf8');
console.log('\nLOGS', JSON.stringify(logs.slice(0, 10)));
try { ws.close(); } catch {} try { chrome.kill(); } catch {} process.exit(0);