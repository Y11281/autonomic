import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.TWIN_CDP_PORT || 9467);
const PROFILE = process.env.TWIN_CDP_PROFILE || '.cdp-twin-matched-v2';
const outDir = path.resolve('evidence/matched-clock');
await mkdir(outDir, { recursive: true });
await mkdir(path.resolve(PROFILE), { recursive: true });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const post = async body => {
  const response = await fetch(BASE + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return response.json();
};
const health = async () => {
  try { return await (await fetch(BASE + '/api/health')).json(); } catch { return null; }
};
const 引擎 = JSON.parse(await readFile('evidence/reference-observe-round4/observe-round4.json', 'utf8'));
const byLabel = Object.fromEntries(dt.dumps.map(dump => [dump.target, dump]));
const requested = process.env.MATCH_TARGETS?.split(',').map(Number) ?? [2, 12, 21, 25, 30, 36, 58, 80, 92, 94, 110, 660];
const TARGETS = requested.filter(target => byLabel[target]);
if (!TARGETS.length) throw new Error('没有可用的 引擎 同钟参考');
console.log('TARGETS', TARGETS);

console.log('RESET', JSON.stringify(await post({ kind: 'reset' })));
await post({ kind: 'pause' });
for (let i = 0; i < 60; i++) {
  await sleep(250);
  const current = await health();
  if (current && current.clock < 0.5) break;
}
console.log('HEALTH after reset', (await health())?.clock);

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.resolve(PROFILE)}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--window-size=1024,640', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });
let ws;
const logs = [];
const results = [];
const failures = [];
try {
  let wsUrl = null;
  for (let i = 0; i < 80; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = pages.find(item => item.type === 'page' && item.url.startsWith('about:blank'));
      if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch {}
    await sleep(500);
  }
  if (!wsUrl) throw new Error('NO_CHROME');
  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      message.error ? item.reject(new Error(JSON.stringify(message.error))) : item.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.exceptionThrown') logs.push('[exc] ' + (message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text));
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) return { __error: (result.exceptionDetails.exception?.description || result.exceptionDetails.text).slice(0, 400) };
    return result.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 640, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: BASE + '/' });
  const startedAt = Date.now();
  let ready = false;
  while (Date.now() - startedAt < 240000) {
    await sleep(2000);
    const state = await ev(`(() => { const t = window.twin; if (!t || !t.model) return 'boot'; let meshes = 0; t.model.traverseVisible(n => { if (n.isMesh) meshes++; }); return meshes > 100 ? 'ready' : 'wait:' + meshes; })()`);
    if (state === 'ready') { ready = true; console.log('TWIN SETTLED', Date.now() - startedAt); break; }
  }
  if (!ready) throw new Error('twin 模型加载超时');
  const DUMP = await readFile('tools/actions/dump-render-twin.js', 'utf8');
  const shot = async name => {
    const screenshot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
    const bytes = Buffer.from(screenshot.data, 'base64');
    await writeFile(path.join(outDir, name + '.jpg'), bytes);
  };
  const cam = async (position, target) => {
    await ev(`(() => { const v = window.twin; v.camera.position.set(${position[0]},${position[1]},${position[2]}); v.controls.target.set(${target[0]},${target[1]},${target[2]}); v.controls.update(); v.render(); return 'ok'; })()`);
    await sleep(400);
  };
  const batch = async commands => {
    const response = await fetch(BASE + '/api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commands }) });
    return response.json();
  };
  async function stepTo(target) {
    const current = (await health()).clock;
    let left = target - current;
    const commands = [{ kind: 'resume' }];
    while (left > 1e-6) {
      const chunk = Math.min(60, left);
      commands.push({ kind: 'step', seconds: chunk });
      left -= chunk;
    }
    commands.push({ kind: 'pause' });
    const result = await batch(commands);
    const reached = (await health()).clock;
    console.log('stepTo', target, 'from', current, 'reached', reached, 'batchOk', result.ok);
    if (!result.ok || Math.abs(reached - target) > 0.02) throw new Error(`无法到达同钟目标 ${target}: ${reached}`);
    let lastSim = null;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      lastSim = await ev(`(() => { const t = window.twin; const f = t.dashboard && t.dashboard.getLastFrame ? t.dashboard.getLastFrame() : null; return f && f.raw ? +f.raw.simTime.toFixed(3) : null; })()`);
      if (lastSim != null && Math.abs(lastSim - target) < 0.02) return lastSim;
    }
    throw new Error(`渲染帧未到达同钟目标 ${target}，最后=${lastSim}`);
  }
  const dist = (a, b) => a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : null;

  for (const target of TARGETS) {
    const reference = byLabel[target];
    const matchedTarget = reference.state?.sim ?? target;
    const reached = await stepTo(matchedTarget);
    await sleep(300);
    const twin = await ev(DUMP);
    if (twin?.__error) throw new Error(twin.__error);
    const expectedLinks = Object.fromEntries((reference.deviceLinks || []).filter(([, , , renderable]) => renderable !== false).map(([id, name, position]) => [`${id}:${name}`, position]));
    const actualLinks = Object.fromEntries((twin.links || []).map(([id, name, position]) => [`${id}:${name}`, position]));
    const keys = [...new Set([...Object.keys(expectedLinks), ...Object.keys(actualLinks)])].sort();
    const linkCmp = keys.map(key => ({ key, 引擎: expectedLinks[key] ?? null, twin: actualLinks[key] ?? null, d: dist(expectedLinks[key], actualLinks[key]) }));
    const missingLinks = linkCmp.filter(item => !item.引擎 || !item.twin);
    const linkMax = Math.max(0, ...linkCmp.map(item => item.d ?? 0));
    const dtRobot = Object.fromEntries((reference.robotLinks || []).map(([name, position]) => [name, position]));
    const robotCmp = (twin.robot || []).map(([name, position]) => ({ link: name, 引擎: dtRobot[name] ?? null, twin: position, d: dist(dtRobot[name], position) }));
    const robotMax = Math.max(0, ...robotCmp.map(item => item.d ?? 0));
    const agvCmp = {};
    for (const id of ['pt_216', 'pt_217']) {
      const expected = reference.state?.['agv' + id.slice(3)];
      const actual = twin.agv?.[id];
      agvCmp[id] = { 引擎: expected, twinChild: actual?.child, twinRoot: actual?.root, d: dist(expected, actual?.child) };
    }
    const agvMax = Math.max(0, ...Object.values(agvCmp).map(item => item.d ?? 0));
    const ok = missingLinks.length === 0 && linkMax <= 0.0002 && agvMax <= 0.001 && logs.length === 0;
    const row = {
      target,
      matchedTarget,
      reached,
      ok,
      deviceLinkCount: linkCmp.length,
      missingLinks,
      deviceMaxDelta: Number(linkMax.toFixed(6)),
      linkCmp,
      robotLinkCount: robotCmp.length,
      robotMaxDelta: Number(robotMax.toFixed(6)),
      robotCmp,
      agvCmp,
      agvMaxDelta: Number(agvMax.toFixed(6)),
      twinCargoInfeedCount: twin.cargoInfeedRenderedCount,
      twinCargoSample: twin.cargoInfeedRendered,
      twinCount: twin.count,
      liveVerify: twin.liveVerify ? { total: twin.liveVerify.total, consistent: twin.liveVerify.consistent, inconsistent: twin.liveVerify.inconsistent.slice(0, 5) } : null,
    };
    if (!ok) failures.push(row);
    results.push(row);
    console.log('MATCH', JSON.stringify({ target, matchedTarget, deviceLinks: row.deviceLinkCount, missing: missingLinks.length, deviceMaxDelta: row.deviceMaxDelta, robotMaxDelta: row.robotMaxDelta, agvMaxDelta: row.agvMaxDelta, ok }));
    await writeFile(path.join(outDir, 'twin-' + target + '.json'), JSON.stringify(twin, null, 2));
    if (target === TARGETS[TARGETS.length - 1]) {
      await cam([14, 9, 12], [4, 0.8, -2]);
      await shot('twin-' + target + '-wide');
    }
  }
} finally {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
}
const report = {
  schema: 'digital-twin/matched-clock-acceptance@1',
  generatedAt: new Date().toISOString(),
  targets: TARGETS,
  ok: failures.length === 0 && logs.length === 0,
  failureCount: failures.length + logs.length,
  results,
  logs,
};
await writeFile(path.join(outDir, 'compare.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ok: report.ok, failures: report.failureCount, targets: TARGETS.length }, null, 2));
process.exitCode = report.ok ? 0 : 1;
