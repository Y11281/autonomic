// 渲染帧率 A/B：定位软件光栅下 overview 的每帧成本来源（rig 位姿写 / 阴影 / 绘制量）。
// 用法：node tools/render-fps-ab.mjs  （单次、约 30 s，用完即关）
import { spawn } from 'node:child_process';

const port = Number(process.env.FPS_CDP_PORT || 9483);
const profile = `${process.env.LOCALAPPDATA?.replace(/\\/g, '/') || '/tmp'}/cdp-fps-ab`;
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--window-size=480,300', 'about:blank',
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
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    const r = await evaluate('Boolean(window.twin && window.twin.model && window.twin.dashboard?.getLastFrame?.()?.raw)');
    if (r.result?.value) break;
    if (i === 119) throw new Error('model timeout');
  }
  const meter = `(async (seconds) => {
    const t = window.twin;
    const f0 = t.renderer.info.render.frame, ms0 = performance.now();
    let raf = 0;
    await new Promise(done => { const step = () => { raf++; if (performance.now() - ms0 < seconds * 1000) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); });
    const dt = (performance.now() - ms0) / 1000;
    const i = t.renderer.info;
    return { renderFps: +((t.renderer.info.render.frame - f0) / dt).toFixed(2), rafFps: +(raf / dt).toFixed(2),
      calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures,
      shadows: t.renderer.shadowMap.enabled, shadowAuto: t.renderer.shadowMap.autoUpdate, simTime: t.dashboard.getLastFrame()?.raw?.simTime ?? null };
  })`;
  const run = async label => {
    const r = await evaluate(`(${meter})(2.5)`);
    console.log(label, JSON.stringify(r.result?.value ?? r));
    return r.result?.value;
  };
  await run('settle-1s   '); await sleep(1000);
  const a = await run('as-shipped ');
  await evaluate('window.twin.rig.setEnabled(false); "ok"');
  const b = await run('rig-off    ');
  await evaluate('window.twin.rig.setEnabled(true); "ok"');
  const c = await run('rig-on     ');
  // 关掉阴影再看一次：软件光栅下阴影通道常是主要成本。
  await evaluate('(() => { window.twin.renderer.shadowMap.autoUpdate = false; window.twin.render(); return "ok"; })()');
  const d = await run('no-shadow  ');
  console.log(JSON.stringify({ asShipped: a, rigOff: b, rigOn: c, noShadow: d }, null, 2));
  await writeFileSafe({ asShipped: a, rigOff: b, rigOn: c, noShadow: d });
} finally {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  await sleep(500);
  try { chrome.kill(); } catch {}
}

async function writeFileSafe(value) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile('evidence/render-fps-ab.json', JSON.stringify({ generatedAt: new Date().toISOString(), ...value }, null, 2) + '\n');
}
