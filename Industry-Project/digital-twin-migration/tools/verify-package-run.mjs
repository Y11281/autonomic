// W5 run 包独立启动证明：把部署包当成别人拿到手的唯一东西来跑——不借编辑地的 node_modules、models/、evidence/ 与编辑用 tools/，
// 只在解压目录里 `node viewer/serve.mjs`，推进行仿真，再用一台 scratch headless Chrome 真渲染并核数字。
// 为什么必须实测而不是只看目录清单：成员是按 serve.mjs 与 twin-runtime.mjs 的读取路径推出来的，推出来不等于跑得起来。
// 首轮实测就抓到过一次「清单齐、起服只回『仿真世界未加载』」——服务端另外直读 source/scene.json 与 source/plc/，
// 少一份就是死服务，只有真起服、真推 tick、真渲染才算数。
// 用法：node tools/verify-package-run.mjs [--dir <run包目录>] [--port 4177]
import { spawn, spawnSync } from 'node:child_process';
import { readdir, readFile, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const arg = (name, fallback) => {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const dir = path.resolve(arg('dir', path.join(root, '..', '_package-rehearsal', 'digital-twin-run')));
const port = Number(arg('port', 4177));
const base = `http://127.0.0.1:${port}`;
const checks = [];
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) failures.push({ name, detail });
};
const exists = p => stat(p).then(s => s, () => null);

let packageManifest = null;
try {
  packageManifest = JSON.parse(await readFile(path.join(dir, 'PACKAGE_MANIFEST.json'), 'utf8'));
} catch (error) {
  console.error(`读不到 run 包清单（先跑 node tools/build-packages.mjs --out … --only run --clean）：${error.message}`);
  process.exit(1);
}

check('package.is-run-package', packageManifest.package === 'digital-twin-run' && packageManifest.fileCount > 200, { fileCount: packageManifest.fileCount, bytes: packageManifest.totalBytes });
check('package.no-node-modules', (await exists(path.join(dir, 'viewer/node_modules'))) === null, '存在 node_modules 说明独立性不成立');
const present = [];
for (const name of ['models', 'evidence', 'runtime', 'refine', 'handoff']) {
  if (await exists(path.join(dir, name))) present.push(name);
}
const shippedContracts = await readdir(path.join(dir, 'contracts')).catch(() => []);
// tools/ 允许存在，但只允许那支现场探针：部署机上没有编辑地，接 PLC 时手边只有这一棵树。
const shippedTools = await readdir(path.join(dir, 'tools')).catch(() => []);
check('package.no-authoring-tree', present.length === 0 && shippedTools.length === 1 && shippedTools[0] === 'field-plc-probe.mjs'
  && shippedContracts.length === 1 && shippedContracts[0] === 'device-drive-contract.json', { present, shippedTools, shippedContracts });
const probeRun = spawnSync(process.execPath, ['tools/field-plc-probe.mjs', '--config', path.join(dir, 'data', 'no-such-addresses.json'), '--out', path.join(dir, 'logs', 'probe-selfcheck.json'), '--repeat', '1'], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
let probeEvidence = null;
try { probeEvidence = JSON.parse(await readFile(path.join(dir, 'logs', 'probe-selfcheck.json'), 'utf8')); } catch { /* 断言会报出来 */ }
check('package.field-probe-runs-standalone', probeRun.status === 3 && probeEvidence?.blockedBy === 'field-addresses-missing' && !/node_modules/.test(probeRun.stderr ?? ''), { status: probeRun.status, blockedBy: probeEvidence?.blockedBy, stderr: (probeRun.stderr ?? '').slice(0, 200) });
// source/ 允许存在，但只能有服务端启动要读的那几份，不能把 53 MiB 资产树整份拖进部署包。
const sourceTree = [];
async function collect(current, prefix) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    if (entry.isDirectory()) await collect(path.join(current, entry.name), `${prefix}${entry.name}/`);
    else sourceTree.push(prefix + entry.name);
  }
}
if (await exists(path.join(dir, 'source'))) await collect(path.join(dir, 'source'), '');
check('package.source-members-minimal', sourceTree.includes('scene.json') && sourceTree.every(f => f === 'scene.json' || f.startsWith('plc/')), sourceTree);
check('package.absent-optional-recorded', packageManifest.run?.absentOptional?.includes('data/field-addresses.json') === true, packageManifest.run?.absentOptional);

const server = spawn(process.execPath, ['viewer/serve.mjs', '--no-auto', '--port', String(port)], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
let serverLog = '';
server.stdout.on('data', chunk => { serverLog += chunk; });
server.stderr.on('data', chunk => { serverLog += chunk; });
const command = async (body) => (await fetch(`${base}/api/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json().catch(error => ({ error: error.message }));
const batch = async (commands) => (await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commands }) })).json().catch(error => ({ error: error.message }));
const health = async () => (await fetch(`${base}/api/health`).then(r => r.json()).catch(() => null));

let context = null;
try {
  let ready = null;
  for (let i = 0; i < 120 && !ready; i++) {
    if (server.exitCode !== null) throw new Error(`服务进程提前退出 code=${server.exitCode}\n${serverLog.slice(-1500)}`);
    await new Promise(resolve => setTimeout(resolve, 500));
    const h = await health();
    if (h?.ok) ready = h;
  }
  check('boot.world-loaded', ready?.ok === true && ready?.dataSource === 'independent-scene-runtime@1' && ready?.deviceCount > 0,
    { health: ready ?? 'timeout', log: serverLog.slice(-500) });

  const index = await fetch(`${base}/`).then(async r => ({ status: r.status, html: await r.text() }));
  const stamp = index.html.match(/<meta name="dt-build" content="([^"]+)"/)?.[1] ?? null;
  check('boot.index-build-stamp', index.status === 200 && stamp === packageManifest.buildStamp, { status: index.status, served: stamp, manifest: packageManifest.buildStamp });
  for (const file of ['/data/manifest.json', '/source/catalog.json', '/contracts/device-drive-contract.json', '/runtime/twin-runtime.mjs']) {
    const res = await fetch(`${base}${file}`);
    const bytes = Number(res.headers.get('content-length') ?? 0);
    check(`asset${file}`, res.status === 200 && bytes > 0, { status: res.status, bytes });
    await res.body?.cancel();
  }
  const factory = await fetch(`${base}/models/factory.glb`, { headers: { Range: 'bytes=0-1023' } });
  const head = Buffer.from(await factory.arrayBuffer());
  check('asset/models/factory.glb', (factory.status === 200 || factory.status === 206) && head.subarray(0, 4).toString() === 'glTF', { status: factory.status, magic: head.subarray(0, 4).toString() });

  const reset = await command({ kind: 'reset' });
  for (let i = 0; i < 100; i++) { const h = await health(); if (h && !h.resetting) break; await new Promise(resolve => setTimeout(resolve, 100)); }
  const advanced = await batch([{ kind: 'resume' }, { kind: 'step', seconds: 2 }, { kind: 'pause' }]);
  const afterStep = await health();
  check('sim.advances-on-run-package', reset?.ok === true && advanced?.ok === true && afterStep?.tick > 100 && afterStep?.running === false,
    { reset, advanced: { ok: advanced?.ok, executed: advanced?.executed }, tick: afterStep?.tick, clock: afterStep?.clock, running: afterStep?.running });
  const frame = await (await fetch(`${base}/api/frame`)).json();
  check('api.frame-driven', frame?.schema === 'digital-twin/sim-frame@1' && frame?.raw?.count > 1000 && frame?.tick > 100, { schema: frame?.schema, tick: frame?.tick, count: frame?.raw?.count });

  const { chromium } = await import(pathToFileURL(path.resolve(root, 'viewer/node_modules/playwright/index.mjs')).href);
  const profile = path.resolve(root, '.cdp-package-run');
  await rm(profile, { recursive: true, force: true });
  context = await chromium.launchPersistentContext(profile, {
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    viewport: { width: 1366, height: 768 },
    args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
  });
  const logs = [];
  const page = context.pages()[0] ?? await context.newPage();
  page.on('pageerror', error => logs.push(`pageerror ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') logs.push(`console ${message.text()}`); });
  page.on('requestfailed', request => logs.push(`requestfailed ${request.url()} ${request.failure()?.errorText}`));
  page.setDefaultTimeout(180000);
  await mkdir(path.resolve(root, 'evidence/package-run'), { recursive: true });
  await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => {
    const twin = window.twin;
    if (!twin?.model || !twin.dashboard?.getLastFrame?.()?.raw) return false;
    let meshes = 0;
    twin.model.traverseVisible(node => { if (node.isMesh) meshes++; });
    return meshes > 100 && twin.live?.describe?.().length > 0;
  });
  const rendered = await page.evaluate(() => {
    const twin = window.twin;
    const frame = twin.dashboard.getLastFrame();
    const raw = frame.raw;
    const group = twin.scene.getObjectByName('dt-cargo');
    let instancedMeshes = 0;
    group?.traverse(node => { if (node.isInstancedMesh) instancedMeshes++; });
    return {
      source: twin.source,
      meshes: (() => { let n = 0; twin.model.traverseVisible(node => { if (node.isMesh) n++; }); return n; })(),
      tick: frame.tick,
      rawCount: raw.count,
      carts: twin.cargo.summary().carts,
      instancedCargoMeshes: instancedMeshes,
      joints: twin.live.describe().length,
      build: document.querySelector('meta[name="dt-build"]')?.content,
    };
  });
  check('render.scene-from-run-package', rendered.source === 'api' && rendered.meshes > 100 && rendered.joints > 0
    && rendered.rawCount > 1000 && rendered.carts === rendered.rawCount && rendered.instancedCargoMeshes >= 2, rendered);
  check('render.build-stamp-matches-package', rendered.build === packageManifest.buildStamp, { page: rendered.build, package: packageManifest.buildStamp });
  await page.screenshot({ path: path.resolve(root, 'evidence/package-run/overview.png') });

  const walk = await context.newPage();
  walk.on('pageerror', error => logs.push(`walk pageerror ${error.message}`));
  await walk.goto(`${base}/?view=walk`, { waitUntil: 'domcontentloaded' });
  let walkReady = true;
  await walk.waitForFunction(() => {
    const button = document.querySelector('#walk-enter');
    return Boolean(button) && !button.disabled && Boolean(document.querySelector('canvas')) && document.querySelector('#source-link')?.textContent?.includes('已连接');
  }, null, { timeout: 180000 }).catch(() => { walkReady = false; });
  const walkState = walkReady ? await walk.evaluate(() => {
    let dynamic = 0;
    window.walkTwin?.model.traverse(node => { if (node.userData.dynamicCargo) dynamic++; });
    return { dynamic, collisionEntries: window.walkTwin?.collisionBoxes?.size ?? 0, beams: Boolean(window.walkTwin?.beams) };
  }) : null;
  check('render.walk-ready', walkReady && (walkState?.collisionEntries ?? 0) > 100 && walkState?.beams === true, { walkReady, walkState });
  await walk.screenshot({ path: path.resolve(root, 'evidence/package-run/walk-ready.png') });
  check('render.no-browser-errors', logs.length === 0, logs);
} catch (error) {
  check('harness.completed', false, { message: error.message, log: serverLog.slice(-800) });
} finally {
  await context?.close().catch(() => null);
  await rm(path.resolve(root, '.cdp-package-run'), { recursive: true, force: true }).catch(() => null);
  server.kill();
  await new Promise(resolve => server.once('exit', resolve));
}

const report = {
  schema: 'digital-twin/package-run-boot@1',
  generatedAt: new Date().toISOString(),
  ok: failures.length === 0,
  dir,
  port,
  packageBytes: packageManifest.totalBytes,
  packageFiles: packageManifest.fileCount,
  buildStamp: packageManifest.buildStamp,
  checks,
  failures,
};
await mkdir(path.resolve(root, 'evidence'), { recursive: true });
await writeFile(path.resolve(root, 'evidence/package-run-boot.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, failures }, null, 2));
process.exitCode = failures.length ? 1 : 0;
