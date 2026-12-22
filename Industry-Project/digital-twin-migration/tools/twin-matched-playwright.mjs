import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { 引擎 } = paths;
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const requested = process.env.MATCH_TARGETS?.split(',').map(Number) ?? [2];
const reference = JSON.parse(await readFile('evidence/reference-observe-round4/observe-round4.json', 'utf8'));
const manifest = JSON.parse(await readFile('data/manifest.json', 'utf8'));
const catalog = JSON.parse(await readFile('source/catalog.json', 'utf8'));
const packageByInstance = new Map(manifest.instances.map(instance => [instance.id, instance.packageId]));
const packageById = new Map(catalog.map(pkg => [pkg.id, pkg]));
const hiddenLink = (id, name) => packageById.get(packageByInstance.get(id))?.geometry?.links?.find(link => link.name === name)?.hidden === true;
const byTarget = new Map(reference.dumps.map(dump => [dump.target, dump]));
const targets = requested.filter(target => byTarget.has(target));
const dumpExpression = await readFile('tools/actions/dump-render-twin.js', 'utf8');
const results = [];
const context = await chromium.launchPersistentContext(path.resolve(process.env.TWIN_CDP_PROFILE || '.cdp-twin-playwright'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1024, height: 640 },
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-extensions'],
});
const page = context.pages()[0] ?? await context.newPage();
page.setDefaultTimeout(300000);
const logs = [];
page.on('pageerror', error => logs.push(error.message));
page.on('console', message => { if (message.type() === 'error') logs.push(message.text()); });
const post = async body => (await fetch(`${base}/api/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
const batch = async commands => (await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commands }) })).json();
const health = async () => (await fetch(`${base}/api/health`)).json();
const dist = (a, b) => a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : null;

async function stepTo(target) {
  const current = (await health()).clock;
  const commands = [{ kind: 'resume' }];
  for (let left = target - current; left > 1e-6; left -= 60) commands.push({ kind: 'step', seconds: Math.min(60, left) });
  commands.push({ kind: 'pause' });
  const result = await batch(commands);
  if (!result.ok) throw new Error(`batch step failed: ${result.message}`);
  await page.waitForFunction(target => {
    const frame = window.twin?.dashboard?.getLastFrame?.();
    return frame?.raw && Math.abs(frame.raw.simTime - target) < 0.02;
  }, target, { timeout: 60000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

try {
  await post({ kind: 'reset' });
  await post({ kind: 'pause' });
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 240000 });
  await page.waitForFunction(() => {
    const twin = window.twin;
    if (!twin?.model) return false;
    let meshes = 0;
    twin.model.traverseVisible(node => { if (node.isMesh) meshes++; });
    return meshes > 100 && twin.live?.describe?.().length > 0;
  }, null, { timeout: 240000 });
  for (const target of targets) {
    const ref = byTarget.get(target);
    const matchedTarget = ref.state?.sim ?? target;
    await stepTo(matchedTarget);
    const twin = await page.evaluate(dumpExpression => {
      const fn = new Function('return ' + dumpExpression);
      return fn();
    }, dumpExpression);
    twin.rigProbe = await page.evaluate(() => window.twin.rig.probe());
    const visualReference = (ref.deviceLinks || []).filter(([id, name, , renderable]) => renderable !== false && !hiddenLink(id, name));
    const nonVisualReference = (ref.deviceLinks || []).filter(([id, name, , renderable]) => renderable !== false && hiddenLink(id, name));
    const angle = (a, b) => {
      if (!a || !b) return null;
      const an = Math.hypot(...a), bn = Math.hypot(...b);
      if (!an || !bn) return null;
      const dot = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) / (an * bn);
      return 2 * Math.acos(Math.min(1, Math.abs(dot)));
    };
    const expected = Object.fromEntries(visualReference.map(([id, name, position]) => [`${id}:${name}`, position]));
    const actual = Object.fromEntries((twin.links || []).map(([id, name, position]) => [`${id}:${name}`, position]));
    const expectedQuat = Object.fromEntries(visualReference.map(([id, name, , , meta]) => [`${id}:${name}`, meta?.quaternion ?? null]));
    const actualQuat = Object.fromEntries((twin.links || []).map(([id, name, , quaternion]) => [`${id}:${name}`, quaternion ?? null]));
    const keys = Object.keys(expected).sort();
    const linkCmp = keys.map(key => ({ key, 引擎: expected[key] ?? null, twin: actual[key] ?? null, d: dist(expected[key], actual[key]), dtQuaternion: expectedQuat[key], twinQuaternion: actualQuat[key], angle: angle(expectedQuat[key], actualQuat[key]) }));
    const missingLinks = linkCmp.filter(item => !item.twin);
    const unpairedTwinLinks = Object.keys(actual).filter(key => !expected[key]).sort();
    const deviceMaxDelta = Math.max(0, ...linkCmp.map(item => item.d ?? 0));
    const orientationCompared = linkCmp.filter(item => item.angle !== null).length;
    const deviceMaxAngleDelta = Math.max(0, ...linkCmp.map(item => item.angle ?? 0));
    const agvCmp = {};
    for (const id of ['pt_216', 'pt_217']) {
      const o = ref.state?.['agv' + id.slice(3)];
      const a = twin.agv?.[id];
      agvCmp[id] = { 引擎: o, twin: a, d: dist(o, a?.child) };
    }
    const agvMaxDelta = Math.max(0, ...Object.values(agvCmp).map(item => item.d ?? 0));
    const row = { target, matchedTarget, deviceLinkCount: linkCmp.length, missingLinks, nonVisualReferenceCount: nonVisualReference.length, unpairedTwinLinks, deviceMaxDelta, orientationCompared, deviceMaxAngleDelta, linkCmp, agvCmp, agvMaxDelta, rigProbe: twin.rigProbe, liveVerify: twin.liveVerify ? { total: twin.liveVerify.total, consistent: twin.liveVerify.consistent, inconsistent: twin.liveVerify.inconsistent.slice(0, 5) } : null, twinAgv: twin.agv };
    results.push(row);
    await writeFile(`evidence/matched-playwright-${target}.json`, JSON.stringify(row, null, 2) + '\n');
    console.log('PLAYWRIGHT_MATCH', JSON.stringify({ target, missing: missingLinks.length, deviceMaxDelta, deviceMaxAngleDelta, orientationCompared, agvMaxDelta }));
  }
} finally {
  await context.close();
}
const ok = results.every(row => row.missingLinks.length === 0 && row.deviceMaxDelta <= 0.0002 && row.deviceMaxAngleDelta <= 0.0002 && row.agvMaxDelta <= 0.001) && logs.length === 0;
await writeFile('evidence/matched-playwright-summary.json', JSON.stringify({ ok, results, logs }, null, 2) + '\n');
console.log('PLAYWRIGHT_MATCH_SUMMARY', ok);
process.exitCode = ok ? 0 : 1;
