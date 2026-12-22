// 逐渲染帧位移探针：证明叉车在屏幕上的推进是否均匀（卡帧的直接观感来自逐帧位移的锯齿）。
// 判据：同一段直行里 dist/dt 的变异系数应接近 0；未做插值时会看到 33/50 mm 交替。
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

const port = Number(process.env.SMOOTH_CDP_PORT || 9481);
const seconds = Number(process.env.SMOOTH_SECONDS || 4);
// Chrome 155 下 `--headless=new` 会挂起（不起调试端口），此处用 `--headless`；user-data-dir 必须绝对路径。
const profile = process.env.SMOOTH_CDP_PROFILE || `${process.env.LOCALAPPDATA?.replace(/\\/g, '/') || '/tmp'}/cdp-smooth-abs`;
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--window-size=' + (process.env.SMOOTH_WINDOW || '1024,640'), 'about:blank',
], { stdio: 'ignore' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws;
try {
  let page;
  for (let i = 0; i < 80; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = pages.find(item => item.type === 'page' && item.url.startsWith('about:blank'));
      if (page) break;
    } catch {}
    await sleep(500);
  }
  if (!page) throw new Error('NO_CHROME');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const item = pending.get(message.id);
    pending.delete(message.id);
    message.error ? item.reject(message.error) : item.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const next = ++id;
    pending.set(next, { resolve, reject });
    ws.send(JSON.stringify({ id: next, method, params }));
  });
  const evaluate = expression => send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  await send('Page.navigate', { url: 'http://127.0.0.1:4174/?view=overview' });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    const result = await evaluate(`(() => { const t = window.twin; if (!t?.model || !t.dashboard?.getLastFrame?.()?.raw) return false;
      let hits = 0; t.model.traverse(n => { if (['pt_216','pt_217'].includes(n.userData?.partId)) hits++; });
      return hits === 2 && t.dashboard.getLastFrame().raw.simTime > 1; })()`);
    if (result.result?.value) { ready = true; break; }
  }
  if (!ready) throw new Error('model timeout');

  // 预热门：首帧解码期 rAF 会被资源加载饿死（见过 4 s 只出 5 帧），且叉车可能正停在待命相位。
  // 要求"本页真的在连续出帧"且"被观测量确实在动"，否则整段计量无效。
  const warm = `(async () => { const t = window.twin; let node = null;
    t.model.traverse(n => { if (n.userData?.partId === 'pt_216' && n.children[0]) node = n.children[0]; });
    if (!node) return { ok: false, why: 'no-node' };
    const r0 = t.renderer.info.render.frame; const x0 = node.getWorldPosition(new (node.position.constructor)());
    await new Promise(r => setTimeout(r, 1500));
    const r1 = t.renderer.info.render.frame; const x1 = node.getWorldPosition(new (node.position.constructor)());
    return { rendersPerSec: +((r1 - r0) / 1.5).toFixed(1), movedM: +x1.distanceTo(x0).toFixed(3) }; })()`;
  let warmState = null;
  for (let i = 0; i < 40; i++) {
    warmState = (await evaluate(warm)).result?.value;
    if (warmState && warmState.rendersPerSec >= 20 && warmState.movedM >= 0.05) break;
    await sleep(1500);
  }
  console.log('warmup', JSON.stringify(warmState));

  const expression = `(async () => {
  const t = window.twin;
  // partId 命中的节点是恒等包装（位置 0,0,0），真正被 basePoses 改写的是它的第一个子节点。
  const roots = {};
  t.model.traverse(n => { if (['pt_216','pt_217'].includes(n.userData?.partId) && n.children[0]) roots[n.userData.partId] = n.children[0]; });
  const keys = Object.keys(roots);
  const per = {}; for (const k of keys) per[k] = [];
  const statsBefore = window.__dtPosePlayer ? window.__dtPosePlayer() : null;
  const basePoseWritesBefore = t.rig?.counts?.basePoses ?? null;
  // 页内自建第二条 SSE：把"服务端到包节拍"与"本页渲染节拍"分开计量，避免用渲染饥饿解释到达率。
  let arrivedPose = 0, arrivedFrame = 0;
  const es = new EventSource('/api/stream');
  let poseFirst = null, poseLast = null;
  es.addEventListener('pose', event => {
    arrivedPose++;
    try {
      const v = JSON.parse(event.data)?.raw?.basePoses?.pt_216?.pos ?? null;
      if (v && !poseFirst) poseFirst = v;
      if (v) poseLast = v;
    } catch {}
  });
  es.addEventListener('frame', () => arrivedFrame++);
  const wall0 = performance.now();
  await new Promise(resolve => {
    const step = () => {
      const now = performance.now();
      const rf = t.renderer.info.render.frame;
      for (const k of keys) {
        const n = roots[k];
        n.updateWorldMatrix(true, false);
        const e = n.matrixWorld.elements;
        per[k].push([now, rf, e[12], e[13], e[14]]);
      }
      if (now - wall0 < ${seconds * 1000}) requestAnimationFrame(step); else resolve();
    };
    requestAnimationFrame(step);
  });
  const statsAfter = window.__dtPosePlayer ? window.__dtPosePlayer() : null;
  const basePoseWritesAfter = t.rig?.counts?.basePoses ?? null;
  es.close();
  const windowSec = (performance.now() - wall0) / 1000;
  const summarize = samples => {
    const kept = [];
    for (const s of samples) {
      const prev = kept[kept.length - 1];
      if (prev && prev[1] === s[1]) kept[kept.length - 1] = s; else kept.push(s);
    }
    const speeds = [], steps = [];
    for (let i = 1; i < kept.length; i++) {
      const dt = (kept[i][0] - kept[i - 1][0]) / 1000;
      if (!(dt > 0)) continue;
      const dx = kept[i][2] - kept[i - 1][2], dy = kept[i][3] - kept[i - 1][3], dz = kept[i][4] - kept[i - 1][4];
      const d = Math.hypot(dx, dy, dz);
      steps.push(d * 1000);
      speeds.push(d / dt);
    }
    const sorted = [...speeds].sort((a, b) => a - b);
    const mean = speeds.reduce((s, v) => s + v, 0) / (speeds.length || 1);
    const variance = speeds.reduce((s, v) => s + (v - mean) ** 2, 0) / (speeds.length || 1);
    const hist = {};
    for (const mm of steps) hist[String(Math.round(mm))] = (hist[String(Math.round(mm))] ?? 0) + 1;
    const total = steps.reduce((s, v) => s + v, 0) / 1000;
    return {
      rafFrames: samples.length, renderedFrames: kept.length, stepSamples: steps.length,
      meanSpeedMps: +mean.toFixed(4), cv: +(Math.sqrt(variance) / (mean || 1)).toFixed(4),
      p10: +(sorted[Math.floor(sorted.length * 0.1)] ?? 0).toFixed(4),
      p90: +(sorted[Math.floor(sorted.length * 0.9)] ?? 0).toFixed(4),
      min: +(sorted[0] ?? 0).toFixed(4), max: +(sorted[sorted.length - 1] ?? 0).toFixed(4),
      meanStepMm: +(total * 1000 / (steps.length || 1)).toFixed(2),
      histogramMm: hist, distanceM: +total.toFixed(3),
    };
  };
  const out = { generatedAt: new Date().toISOString(), seconds: ${seconds}, source: t.source,
    arrived: { poseHz: +(arrivedPose / windowSec).toFixed(1), frameHz: +(arrivedFrame / windowSec).toFixed(1) },
    basePoseWrites: basePoseWritesBefore !== null && basePoseWritesAfter !== null ? basePoseWritesAfter - basePoseWritesBefore : null };
  for (const k of keys) out[k] = summarize(per[k]);
  out.posePlayer = { before: statsBefore, after: statsAfter };
  out.simTime = t.dashboard.getLastFrame()?.raw?.simTime ?? null;
  // 接线自检：位姿包里有没有 basePoses、rig 上有没有 applyPoses、手工写一次能否落到承载位姿的节点。
  let manual = null;
  try { manual = t.rig?.applyPoses?.({ basePoses: { pt_216: { pos: [917.25, 0, 917.5], yaw: 0 } } }) ?? 'NO-FN'; } catch (e) { manual = 'THREW ' + e.message; }
  out.diag = {
    hasApplyPoses: typeof t.rig?.applyPoses === 'function',
    rigEnabled: t.rig?.enabled ?? null,
    posePacketFirst: poseFirst, posePacketLast: poseLast,
    nodePosAfterManual: roots.pt_216 ? roots.pt_216.position.toArray().map(v => +v.toFixed(3)) : null,
    aggregatePose: t.dashboard.getLastFrame()?.raw?.basePoses?.pt_216 ?? null,
    manual,
  };
  return out; })()`;
  const result = await evaluate(expression);
  const value = result.result?.value;
  if (!value) throw new Error(JSON.stringify(result));
  value.warmup = warmState;
  await writeFile('evidence/motion-smoothness-agv.json', JSON.stringify(value, null, 2) + '\n');
  console.log(JSON.stringify(value, null, 2));
} finally {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  await sleep(500);
  try { chrome.kill(); } catch {}
}
