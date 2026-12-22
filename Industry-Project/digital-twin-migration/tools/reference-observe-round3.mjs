// 引擎 观察 v2：修正 v1 探针（clock 是对象、AGV 按 entry id 取），补世界坐标/货物运动/特写/8x 终态验证。
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9463;
const URL_TARGET = process.env.DT_URL || 'http://localhost:5199/app/index.html?scene=demo';
const outDir = path.resolve('evidence/dt-observe-end');
await mkdir(path.resolve('.cdp-dt-round3'), { recursive: true });
await mkdir(outDir, { recursive: true });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.resolve('.cdp-dt-round3')}`,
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
};
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) return { __error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 300) }; return r.result?.value; };
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_TARGET });
const t0 = Date.now();
while (Date.now() - t0 < 240000) {
  await sleep(2000);
  const st = await ev(`(() => { const h = window.__dt; if (!h || !h.view) return 'boot'; let busy = null; try { busy = h.assetsBusy ? h.assetsBusy() : null; } catch {}
    return (h.view.entries && h.view.entries.size > 200 && busy === false) ? 'ready' : 'wait:' + (h.view.entries ? h.view.entries.size : 0) + ':' + busy; })()`);
  if (st === 'ready') { console.log('SETTLED', Date.now() - t0); break; }
}
const STATE = `(() => { const s = window.__dt.sim; const w = s.frameWire; const c = s.clock || {};
  const pos = w && w.positions ? Array.from(w.positions.slice(0, 30)).map(n => +n.toFixed(3)) : null;
  return { sim: +(c.base ? c.base.sim : (c.smoothed || 0)).toFixed(2), running: s.running, count: w ? w.count : null,
    head: pos, basePoses: w && w.basePoses ? Object.entries(w.basePoses).map(([k, b]) => [k, b.pos.map(n => +n.toFixed(3)), +b.yaw.toFixed(3)]) : null,
    speeds: w && w.conveyorSpeeds ? w.conveyorSpeeds : null, values: w ? w.values : null }; })()`;
const AGV = `(() => { const v = window.__dt.view; const out = [];
  for (const id of ['pt_216', 'pt_217']) { const en = v.entries.get(id); const o = en && en.visual && en.visual.object; if (!o) { out.push({ id, missing: true }); continue; }
    o.updateWorldMatrix(true, false); const e = o.matrixWorld.elements;
    const chain = []; let c = o.parent; while (c) { chain.push({ name: c.name || c.type, pos: [c.position.x, c.position.y, c.position.z].map(n => +n.toFixed(4)) }); c = c.parent; }
    out.push({ id, local: [o.position.x, o.position.y, o.position.z].map(n => +n.toFixed(4)), rotY: +o.rotation.y.toFixed(4), world: [e[12], e[13], e[14]].map(n => +n.toFixed(4)), chain });
  } return out; })()`;
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 }); const b = Buffer.from(s.data, 'base64'); await writeFile(path.join(outDir, name + '.jpg'), b); console.log('shot', name, b.length); };

console.log('CLICK', await ev(`(() => { const s = window.__dt.sim; if (s.running) return 'already running';
  const b = document.querySelector('button[aria-label="Start Simulation"]'); if (!b) return 'no play btn'; b.click(); return 'clicked'; })()`));
await sleep(3000);
console.log('FRESH_STATE', JSON.stringify(await ev(STATE)));
console.log('FRESH_AGV', JSON.stringify(await ev(AGV)));
await shot('v2-fresh-wide');
// 特写：supply truck + dispenser 区域（引擎 世界坐标 ground truth 机位）
console.log('CAM', await ev(`(() => { const v = window.__dt.view; v.camera.position.set(3.6, 3.0, -0.6); v.controls.target.set(-0.67, 0.9, -4.2); v.controls.update(); return 'ok'; })()`));
await sleep(1200); await shot('v2-fresh-supply');
for (let i = 0; i < 6; i++) { await sleep(2000); console.log('run', i, JSON.stringify(await ev(STATE))); }
await shot('v2-run-supply');
console.log('RUN_AGV', JSON.stringify(await ev(AGV)));
// 8x 快进（正确 API：setTimeScale 会通知 worker；直接改 requestedScale 无效，v2 已证）。
// 终态判定：两车回到作者_home 位姿并连续保持 = 有限故事演完自然停歇。
console.log('SCALE', await ev(`(() => { const s = window.__dt.sim; s.setTimeScale(8); return { scale: s.requestedScale }; })()`));
const HOME = { pt_216: [24.514, -11.568, 3.1416], pt_217: [-0.672, -5.652, -1.5708] };
const t1 = Date.now();
let homeStreak = 0; let midShot = false; let lastSim = 0; let prevPose = null; let stillStreak = 0;
while (Date.now() - t1 < 420000) {
  await sleep(8000);
  const st = await ev(STATE); const agv = await ev(AGV);
  if (!st || st.__error || !Array.isArray(agv)) { console.log('probe err', JSON.stringify(st), JSON.stringify(agv)); continue; }
  const sim = st.sim;
  const atHome = agv.every(a => { const h = HOME[a.id]; return h && Math.abs(a.local[0]-h[0])<0.02 && Math.abs(a.local[2]-h[1])<0.02 && Math.abs(Math.abs(a.rotY)-Math.abs(h[2]))<0.02; });
  console.log('ff', sim, 'home', atHome, 'still', stillStreak, JSON.stringify(agv.map(a => [a.id, a.local, a.rotY])));
  if (!midShot && sim > 300 && !atHome) { midShot = true;
    await ev(`(() => { const v = window.__dt.view; v.camera.position.set(30, 6, -3); v.controls.target.set(20, 1, -10); v.controls.update(); return 'ok'; })()`);
    await sleep(1000); await shot('v3-mid-rack');
    await ev(`(() => { const v = window.__dt.view; v.camera.position.set(3.6, 3.0, -0.6); v.controls.target.set(-0.67, 0.9, -4.2); v.controls.update(); return 'ok'; })()`);
  }
  const poseKey = JSON.stringify(agv.map(a => a.local.concat(a.rotY)));
  stillStreak = poseKey === prevPose ? stillStreak + 1 : 0;
  prevPose = poseKey;
  const parked = atHome || stillStreak >= 4; // 连续 4 次探针(≈256 仿真秒)位姿不变 = 停驻
  homeStreak = parked && sim > 300 ? homeStreak + 1 : 0;
  lastSim = sim;
  if (homeStreak >= 3) break;
}
console.log('END_STATE', JSON.stringify(await ev(STATE)));
console.log('END_AGV', JSON.stringify(await ev(AGV)));
await ev(`(() => { const v = window.__dt.view; v.camera.position.set(3.6, 3.0, -0.6); v.controls.target.set(-0.67, 0.9, -4.2); v.controls.update(); return 'ok'; })()`);
await sleep(1000); await shot('v3-end-supply');
await ev(`(() => { const v = window.__dt.view; v.camera.position.set(30, 6, -3); v.controls.target.set(24.5, 1, -11.6); v.controls.update(); return 'ok'; })()`);
await sleep(1000); await shot('v3-end-rack');
console.log('CAM2', await ev(`(() => { const v = window.__dt.view; v.camera.position.set(14, 9, 12); v.controls.target.set(4, 0.8, -2); v.controls.update(); return 'ok'; })()`));
await sleep(1200); await shot('v3-end-wide');
await writeFile(path.join(outDir, 'observe-v3.json'), JSON.stringify({ url: URL_TARGET, ms: Date.now() - t0, logs }, null, 2), 'utf8');
console.log('LOGS', JSON.stringify(logs.slice(0, 10)));
try { ws.close(); } catch {} try { chrome.kill(); } catch {} process.exit(0);