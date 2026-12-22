// 本轮 引擎 原项目驱动观察（只读观察，不改 引擎 任何文件）。
// 模式沿用上一轮 tools/_dt_observe*.mjs：自有 headless Chrome + CDP，SwiftShader。
// 产出：evidence/dt-observe-round/run-*.jpg + observe.json（设备职能/驱动效果/叉车世界坐标 ground truth）。
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9461;
const URL_TARGET = process.env.DT_URL || 'http://localhost:5199/app/index.html?scene=demo';
const outDir = path.resolve('evidence/dt-observe-round');
await mkdir(path.resolve('.cdp-dt-round'), { recursive: true });
await mkdir(outDir, { recursive: true });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.resolve('.cdp-dt-round')}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--window-size=1600,1000', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let wsUrl = null;
for (let i = 0; i < 80; i++) { try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); const p = l.find(t => t.type === 'page' && t.url.startsWith('about:blank')); if (p?.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; } } catch {} await sleep(500); }
if (!wsUrl) { console.error('NO_CHROME'); try { chrome.kill(); } catch {} process.exit(2); }
const ws = new WebSocket(wsUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let nextId = 1; const pending = new Map(); const logs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Runtime.exceptionThrown') logs.push('[exc] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push('[console.error] ' + m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 300));
};
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || r.exceptionDetails.text }; return r.result?.value; };
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_TARGET });
const t0 = Date.now();
let settled = false;
while (Date.now() - t0 < 300000) {
  await sleep(2000);
  const st = await ev(`(() => { const h = window.__dt; if (!h || !h.view) return JSON.stringify({ stage: 'boot' });
    let busy = null; try { busy = h.assetsBusy ? h.assetsBusy() : null; } catch {}
    return JSON.stringify({ stage: 'view', busy, entries: h.view.entries ? h.view.entries.size : null, simRunning: h.sim ? h.sim.running : null }); })()`);
  if (typeof st === 'string') {
    const o = JSON.parse(st);
    if (o.stage === 'view' && o.entries > 200 && (o.busy === false || o.busy === 0)) { settled = true; console.log('SETTLED', Date.now() - t0, st); break; }
    if ((Date.now() - t0) % 20000 < 2100) console.log('wait', Date.now() - t0, st);
  } else if ((Date.now() - t0) % 20000 < 2100) console.log('wait', Date.now() - t0, JSON.stringify(st));
}
if (!settled) console.log('WARN not fully settled; continuing with what is loaded');

console.log('STRUCT', JSON.stringify(await ev(`(() => { const v = window.__dt.view; const s = window.__dt.sim;
  const e = Array.from(v.entries.entries()).slice(0, 3).map(([k, x]) => ({ id: k, name: x.visual?.object?.name, ud: Object.keys(x.visual?.object?.userData || {}).slice(0, 20) }));
  return { viewKeys: Object.keys(v).slice(0, 40), simKeys: Object.keys(s).slice(0, 40), entries: v.entries.size, sample: e }; })()`)));

// 叉车 ground truth：引擎 里 AGV 的 local position + 父链变换 + 世界坐标
const agvProbe = `(() => { const v = window.__dt.view; const out = [];
  for (const [id, en] of v.entries) { const o = en.visual?.object; if (!o) continue;
    const pkg = o.userData?.packageId || o.userData?.part?.packageId || '';
    const nm = o.name || '';
    if (!/agv/i.test(String(pkg)) && !/truck/i.test(nm)) continue;
    o.updateWorldMatrix(true, false); const e = o.matrixWorld.elements;
    const chain = []; let c = o; while (c) { chain.push({ name: c.name || c.type, pos: [c.position.x, c.position.y, c.position.z].map(n => +n.toFixed(4)) }); c = c.parent; }
    out.push({ id, name: nm, pkg: String(pkg), local: [o.position.x, o.position.y, o.position.z].map(n => +n.toFixed(4)), rotY: +o.rotation.y.toFixed(4), world: [e[12], e[13], e[14]].map(n => +n.toFixed(4)), chain });
  } return out; })()`;
console.log('AGV_BEFORE', JSON.stringify(await ev(agvProbe)));

console.log('SIMSTATE', JSON.stringify(await ev(`(() => { const s = window.__dt.sim; return { running: s.running, clock: s.clock, framed: s.framed, runHz: s.runHz }; })()`)));
console.log('CLICK', await ev(`(() => { const s = window.__dt.sim; if (s.running) return 'already running';
  const b = document.querySelector('button[aria-label="Start Simulation"]') || Array.from(document.querySelectorAll('button')).find(x => /Start Simulation|启动仿真/i.test(x.getAttribute('aria-label') || x.title || x.textContent || ''));
  if (!b) return 'no play btn'; b.click(); return 'clicked'; })()`));
await sleep(2000);
console.log('AFTER_PLAY', JSON.stringify(await ev(`(() => { const s = window.__dt.sim; return { running: s.running, clock: s.clock, framed: s.framed }; })()`)));

const files = [];
for (let i = 0; i < 14; i++) {
  await sleep(1500);
  const st = await ev(`(() => { const s = window.__dt.sim; const w = s.frameWire; return JSON.stringify({ clock: +s.clock.toFixed(2), count: w ? w.count : null, basePoses: w && w.basePoses ? Object.entries(w.basePoses).map(([k, b]) => [k, b.pos.map(n => +n.toFixed(3)), +b.yaw.toFixed(3)]) : null, lamps: w ? Object.keys(w.lamps || {}).length : null, values: w ? Object.keys(w.values || {}).length : null }); })()`);
  const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
  const b = Buffer.from(shot.data, 'base64');
  const f = path.join(outDir, `run-${String(i).padStart(2, '0')}.jpg`);
  await writeFile(f, b);
  files.push({ i, f: path.relative(process.cwd(), f), bytes: b.length, state: typeof st === 'string' ? JSON.parse(st) : st });
  console.log('run', i, typeof st === 'string' ? st : JSON.stringify(st), b.length);
}
console.log('AGV_AFTER', JSON.stringify(await ev(agvProbe)));
// 输送面运动 ground truth：roller/chain 部件的 userData 钩子存在性 + 一个滚筒 link 的世界矩阵随时间变化
console.log('RIG_HOOKS', JSON.stringify(await ev(`(() => { const v = window.__dt.view; const out = [];
  for (const [id, en] of v.entries) { const o = en.visual?.object; if (!o) continue; const ud = o.userData || {};
    const hooks = ['applyJoints', 'applySubPoses', 'applyLamps', 'applyConveyorSpeed', 'applyValues', 'applyDisplays', 'applyCopySpeeds'].filter(k => typeof ud[k] === 'function');
    if (hooks.length) out.push({ id, name: o.name, hooks });
    if (out.length > 40) break; }
  return out; })()`)));
await writeFile(path.join(outDir, 'observe.json'), JSON.stringify({ url: URL_TARGET, settled, ms: Date.now() - t0, files, logs }, null, 2), 'utf8');
console.log('LOGS', JSON.stringify(logs.slice(0, 20)));
try { ws.close(); } catch {} try { chrome.kill(); } catch {} process.exit(0);