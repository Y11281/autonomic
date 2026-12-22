// 证据采集：用本机 Chrome（无头 + SwiftShader）通过 CDP 打开本地查看器并截图。
// 不启动任何 引擎 服务、不触碰用户浏览器标签页；只访问 127.0.0.1:4174 这个本地静态服务。
import { spawn } from 'node:child_process';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.CDP_PORT || 9333);
const target = process.argv[2] || 'http://127.0.0.1:4174/';
const outFile = process.argv[3] || 'shot.png';
const waitMs = Number(process.argv[4] || 90000);
const action = process.argv[5] || '';

const userDataDir = path.resolve('.cdp-profile');
await mkdir(userDataDir, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${userDataDir}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--window-size=1600,1000', '--hide-scrollbars',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url) {
  const res = await fetch(url);
  return res.json();
}

let wsUrl = null;
for (let i = 0; i < 60; i++) {
  try {
    const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
    const page = list.find((t) => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
  } catch { /* chrome 还在启动 */ }
  await sleep(500);
}
if (!wsUrl) { console.error('CHROME_NOT_READY'); chrome.kill(); process.exit(2); }

const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

let nextId = 1;
const pending = new Map();
const consoleLines = [];
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    const text = (msg.params.args || []).map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type)).join(' ');
    consoleLines.push(`[${msg.params.type}] ${text}`);
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    consoleLines.push(`[exception] ${d.text} ${d.exception?.description || ''}`);
  }
};

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: target });

const started = Date.now();
let state = null;
let stableFrames = 0;
let lastDiag = '';
while (Date.now() - started < waitMs) {
  await sleep(1000);
  const res = await send('Runtime.evaluate', {
    expression: `(() => {
      const diag = document.getElementById('diagnostics');
      const msg = document.getElementById('message');
      const audit = document.getElementById('audit');
      const count = document.getElementById('resource-count');
      const list = document.getElementById('resource-list');
      const twin = window.twin;
      let visibleMeshes = 0;
      if (twin?.model) twin.model.traverseVisible(n => { if (n.isMesh) visibleMeshes++; });
      return JSON.stringify({
        diag: diag ? diag.textContent : null,
        message: msg && !msg.hidden ? msg.textContent : null,
        messageIsError: !!(msg && msg.classList.contains('error')),
        audit: audit ? audit.textContent : null,
        count: count ? count.textContent : null,
        items: list ? list.children.length : 0,
        firstItems: list ? Array.from(list.querySelectorAll('button')).slice(0,3).map(b => b.textContent) : [],
        drive: twin?.drive ? { devices: twin.drive.devices.length, inScene: twin.drive.devices.filter(d => d.inScene.instanceCount>0).length } : null,
        visibleMeshes,
        hasModel: !!twin?.model
      });
    })()`,
    returnByValue: true,
  });
  try { state = JSON.parse(res.result.value); } catch { state = null; }
  if (state) {
    const key = `${state.diag}|${state.visibleMeshes}|${state.items}`;
    if (key === lastDiag && state.hasModel && state.visibleMeshes > 0 && !state.message) stableFrames++; else stableFrames = 0;
    lastDiag = key;
    if (stableFrames >= 2) break;
  }
}

let actionResult = null;
if (action) {
  const expression = action.startsWith('@') ? await readFile(action.slice(1), 'utf8') : action;
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  actionResult = res.result.value ?? res.result.description ?? null;
  await sleep(2500);
  const after = await send('Runtime.evaluate', {
    expression: "JSON.stringify({ selection: document.getElementById('selection')?.innerText || null })",
    returnByValue: true,
  });
  console.log('ACTION_RESULT ' + JSON.stringify({ actionResult, after: JSON.parse(after.result.value) }));
}

const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
await writeFile(outFile, Buffer.from(shot.data, 'base64'));

console.log(JSON.stringify({ target, outFile, elapsedMs: Date.now() - started, state, consoleLines: consoleLines.slice(-40) }, null, 2));

ws.close();
chrome.kill();
process.exit(0);