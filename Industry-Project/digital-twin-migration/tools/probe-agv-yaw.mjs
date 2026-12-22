import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

const port = Number(process.env.AGV_CDP_PORT || 9474);
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${process.env.AGV_CDP_PROFILE || '.cdp-agv-yaw'}`,
  '--no-first-run', '--disable-extensions', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--window-size=1024,640', 'about:blank',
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
  await send('Page.navigate', { url: 'http://127.0.0.1:4174/' });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    await sleep(1000);
    const result = await evaluate('Boolean(window.twin && window.twin.model)');
    if (result.result?.value) { ready = true; break; }
  }
  if (!ready) throw new Error('model timeout');
  const result = await evaluate(`(() => { const out = []; window.twin.model.traverse(n => {
    if (!['pt_216','pt_217'].includes(n.userData?.partId)) return;
    const describe = node => { node.updateWorldMatrix(true, false); return { position: node.position.toArray(), quaternion: node.quaternion.toArray(), rotation: [node.rotation.x,node.rotation.y,node.rotation.z], matrixAutoUpdate: node.matrixAutoUpdate, matrixWorldAutoUpdate: node.matrixWorldAutoUpdate, matrix: node.matrix.elements.slice(), matrixWorld: node.matrixWorld.elements.slice() }; };
    const links = [];
    n.traverse(node => { if (['beacon','wheelLF','wheelLR','wheelRF','wheelRR','carriage','gripper'].includes(node.userData?.linkName)) links.push({ name: node.userData.linkName, ...describe(node) }); });
    out.push({ partId: n.userData.partId, root: describe(n), child: n.children[0] ? describe(n.children[0]) : null, links });
  }); return { parts: out, live: window.twin.live.describe(), rig: window.twin.rig.probe(), enabled: window.twin.rig.enabled, source: window.twin.source, raw: window.twin.dashboard.getLastFrame()?.raw ?? null }; })()`);
  await writeFile('evidence/agv-yaw.json', JSON.stringify(result.result?.value, null, 2) + '\n');
  console.log(JSON.stringify(result.result?.value, null, 2));
} finally {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
}
