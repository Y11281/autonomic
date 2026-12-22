import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const context = await chromium.launchPersistentContext(path.resolve('.cdp-industrial-browser'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1366, height: 768 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const logs = [];
const checks = [];
const views = {};
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) failures.push({ name, detail });
};
const post = async body => (await fetch(`${base}/api/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
const batch = async commands => (await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commands }) })).json();
await mkdir('evidence/industrial-browser', { recursive: true });

function watch(page, name) {
  page.on('pageerror', error => logs.push({ view: name, type: 'pageerror', text: error.message }));
  page.on('console', message => { if (message.type() === 'error') logs.push({ view: name, type: 'console', text: message.text() }); });
  page.on('requestfailed', request => logs.push({ view: name, type: 'requestfailed', text: `${request.url()} ${request.failure()?.errorText}` }));
}

async function open(name) {
  const page = context.pages()[0] ?? await context.newPage();
  watch(page, name);
  page.setDefaultTimeout(180000);
  await page.goto(`${base}/?view=${name}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  return page;
}

let performanceReport = null;
try {
  await post({ kind: 'reset' });
  for (let i = 0; i < 100; i++) {
    const health = await (await fetch(`${base}/api/health`)).json();
    if (!health.resetting) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await post({ kind: 'pause' });
  const page = await open('overview');
  await page.waitForFunction(() => {
    const twin = window.twin;
    if (!twin?.model || !twin.dashboard?.getLastFrame?.()?.raw) return false;
    let meshes = 0;
    twin.model.traverseVisible(node => { if (node.isMesh) meshes++; });
    return meshes > 100 && twin.live?.describe?.().length > 0;
  });
  await batch([{ kind: 'resume' }, { kind: 'step', seconds: 1 / 60 }, { kind: 'pause' }]);
  // 位姿通道（~32 Hz）比 4 Hz 聚合帧新：矩阵对照必须等聚合帧追平暂停 tick，否则期望值取自旧帧。
  // 用整数 tick 对齐：health.clock 三位小数与 raw.simTime 四位小数永不相等，不能作判据。
  const pausedTick = (await (await fetch(`${base}/api/health`)).json()).tick;
  await page.waitForFunction(tick => window.twin.dashboard?.getLastFrame?.()?.tick === tick, pausedTick);
  await page.waitForFunction(() => (window.twin.cargo?.summary()?.films ?? 0) > 0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const overview = await page.evaluate(() => {
    const twin = window.twin;
    const raw = twin.dashboard.getLastFrame().raw;
    const group = twin.scene.getObjectByName('dt-cargo');
    const meshes = {};
    group.traverse(node => { if (node.isInstancedMesh) meshes[node.name] = node; });
    let cargoCount = 0;
    let maxMatrixDelta = 0;
    let invalidNumbers = 0;
    let checkedCargo = 0;
    let checkedDressings = 0;
    const kinds = { boxes: 0, pallets: 0, other: 0 };
    for (let i = 0; i < raw.count; i++) {
      const kind = raw.kinds[i];
      const mesh = kind === 0 ? meshes['dt-cargo-box'] : kind === 1 ? meshes['dt-cargo-pallet'] : null;
      const slot = kind === 0 ? kinds.boxes++ : kind === 1 ? kinds.pallets++ : kinds.other++;
      if (!mesh) { invalidNumbers++; continue; }
      const matrix = mesh.matrix.clone();
      mesh.getMatrixAt(slot, matrix);
      const p = i * 3, q = i * 4;
      const position = mesh.position.clone().set(...raw.positions.slice(p, p + 3));
      const quaternion = mesh.quaternion.clone().set(...raw.quats.slice(q, q + 4));
      const scale = kind === 0 ? mesh.scale.clone().set(...raw.halfExtents.slice(p, p + 3).map(value => value * 2)) : mesh.scale.clone().set(1, 1, 1);
      const expected = mesh.matrix.clone().compose(position, quaternion, scale);
      for (let axis = 0; axis < 16; axis++) {
        const delta = Math.abs(matrix.elements[axis] - expected.elements[axis]);
        if (!Number.isFinite(delta)) invalidNumbers++;
        else maxMatrixDelta = Math.max(maxMatrixDelta, delta);
      }
      for (const value of matrix.elements) if (!Number.isFinite(value)) invalidNumbers++;
      const colorOffset = slot * 3;
      for (let axis = 0; axis < 3; axis++) if (!Number.isFinite(mesh.instanceColor.array[colorOffset + axis])) invalidNumbers++;
      checkedCargo++;
      cargoCount++;
    }
    const rows = new Map(raw.ids.map((id, index) => [id, index]));
    const film = meshes['dt-cargo-film'];
    let maxFilmDelta = 0;
    for (let i = 0; i < raw.dressings.length; i++) {
      const dressing = raw.dressings[i];
      const row = rows.get(dressing.anchor);
      if (row === undefined) { invalidNumbers++; continue; }
      const p = row * 3, q = row * 4;
      const anchor = film.matrix.clone().compose(film.position.clone().set(...raw.positions.slice(p, p + 3)), film.quaternion.clone().set(...raw.quats.slice(q, q + 4)), film.scale.clone().set(1, 1, 1));
      const center = dressing.min.map((value, axis) => (value + dressing.max[axis]) / 2);
      const size = dressing.min.map((value, axis) => Math.max(0.0001, dressing.max[axis] - value));
      const local = film.matrix.clone().compose(film.position.clone().set(...center), film.quaternion.clone().identity(), film.scale.clone().set(...size));
      const expected = anchor.multiply(local);
      const actual = film.matrix.clone();
      film.getMatrixAt(i, actual);
      for (let axis = 0; axis < 16; axis++) maxFilmDelta = Math.max(maxFilmDelta, Math.abs(actual.elements[axis] - expected.elements[axis]));
      checkedDressings++;
    }
    let refinedRoot = null;
    let originalSevenLaneRoot = null;
    let dynamicCargoRoots = 0;
    let visibleDynamicCargoRoots = 0;
    twin.model.traverse(node => {
      if (node.userData.partId === 'pt_151') refinedRoot = node;
      if (node.userData.partId === 'pt_179') originalSevenLaneRoot = node;
      if (node.userData.dynamicCargo) {
        dynamicCargoRoots++;
        if (node.visible) visibleDynamicCargoRoots++;
      }
    });
    const countMeshes = root => { let count = 0; root?.traverse(node => { if (node.isMesh) count++; }); return count; };
    const hasLink = (root, name) => { let found = false; root?.traverse(node => { if (node.userData.linkName === name) found = true; }); return found; };
    const gl = twin.renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      build: document.querySelector('meta[name="dt-build"]')?.content,
      source: twin.source,
      cargoCount,
      rawCount: raw.count,
      checkedCargo,
      checkedDressings,
      filmCount: film?.count ?? 0,
      maxMatrixDelta,
      maxFilmDelta,
      invalidNumbers,
      cargoSummary: twin.cargo.summary(),
      dynamicCargoRoots,
      visibleDynamicCargoRoots,
      refined: { meshes: countMeshes(refinedRoot), chainBank: hasLink(refinedRoot, 'chainBank'), deck: hasLink(refinedRoot, 'deck') || Boolean(refinedRoot?.getObjectByName('deck')) },
      sevenLane: { meshes: countMeshes(originalSevenLaneRoot), chainBank: hasLink(originalSevenLaneRoot, 'chainBank') },
      gpu: debug ? { vendor: gl.getParameter(debug.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) } : null,
      render: { calls: twin.renderer.info.render.calls, triangles: twin.renderer.info.render.triangles },
    };
  });
  views.overview = overview;
  check('overview.independent-source', overview.source === 'api', overview.source);
  // 货物条数不是常量：复位那一帧是 1053，spawner 边跑边加（实测 tick 3600 已到 1076）。
  // 所以这里断言的是同帧自洽——权威帧里的每一台车都在场景里被逐字比过矩阵，一条不多一条不少；
  // 1053 这个 tick-0 常量只属于 API 门的 reset.clean-first-frame（那里测的确实是第 0 帧）。
  check('overview.cargo-matrices', overview.checkedCargo === overview.rawCount && overview.rawCount > 1000
    && overview.invalidNumbers === 0 && overview.maxMatrixDelta <= 0.00001, overview);
  check('overview.no-duplicate-static-cargo', overview.dynamicCargoRoots === 243 && overview.visibleDynamicCargoRoots === 0
    && overview.cargoSummary.carts === overview.rawCount, { dynamicCargoRoots: overview.dynamicCargoRoots, visibleDynamicCargoRoots: overview.visibleDynamicCargoRoots, liveCargo: overview.cargoSummary.carts, rawCount: overview.rawCount });
  check('overview.dressing-matrices', overview.checkedDressings > 0 && overview.filmCount === overview.checkedDressings && overview.maxFilmDelta <= 0.00001, { checked: overview.checkedDressings, count: overview.filmCount, delta: overview.maxFilmDelta });
  check('overview.chain-refinement', overview.refined.meshes >= 100 && overview.refined.chainBank && overview.refined.deck && overview.sevenLane.chainBank, { refined: overview.refined, sevenLane: overview.sevenLane });
  // 运行态标签只能来自 running：state.auto 在忠实运行时里恒真（它是"驱动来自 PLC、无假节拍开关"的能力声明，不是模式），
  // 早先拿它当模式显示，运行中的服务于是永远写着「自动演示中」——交接班看这一行会被误导。
  await post({ kind: 'resume' });
  await page.waitForFunction(() => document.querySelector('#sim-state')?.textContent === 'PLC 驱动运行中', null, { timeout: 20000 });
  const runningLabel = await page.evaluate(() => document.querySelector('#sim-state')?.textContent);
  const runningHealth = (await (await fetch(`${base}/api/health`)).json()).running;
  check('overview.running-label', runningLabel === 'PLC 驱动运行中' && runningHealth === true, { label: runningLabel, healthRunning: runningHealth });
  await post({ kind: 'pause' });
  await page.waitForFunction(() => document.querySelector('#sim-state')?.textContent === '已暂停', null, { timeout: 20000 });
  const pausedLabel = await page.evaluate(() => document.querySelector('#sim-state')?.textContent);
  check('overview.paused-label', pausedLabel === '已暂停', pausedLabel);
  await page.screenshot({ path: 'evidence/industrial-browser/overview.png', fullPage: true });

  const hardware = overview.gpu && !/swiftshader|llvmpipe|software/i.test(overview.gpu.renderer);
  if (hardware && process.env.SKIP_PERF !== 'true') {
    await page.setViewportSize({ width: 1920, height: 1080 });
    // 采样数从 60 提到 610（去掉 10 帧预热）：门槛一个字没改，但 40 个样本算「1% low」取的就是最差那一帧，
    // 一次 GC 或系统抖动就能把这条判红——同一构建今天实测在 34 / 40 / 20 之间跳。要报 outlier 就必须采够样本，
    // 顺手把 p95 与最差帧一起落盘，让下一位看得出这是长尾还是一次抖动，而不是只看到一个比值。
    const perfSamples = Number(process.env.PERF_SAMPLES || 610);
    performanceReport = await page.evaluate(async ({ target }) => {
      const intervals = [];
      let previous = performance.now();
      const memoryBefore = performance.memory?.usedJSHeapSize ?? null;
      await new Promise(resolve => {
        const frame = now => {
          intervals.push(now - previous);
          previous = now;
          window.twin.render();
          if (intervals.length >= target) resolve();
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      const stable = intervals.slice(10).sort((a, b) => a - b);
      const percentile = p => stable[Math.min(stable.length - 1, Math.floor(stable.length * p))];
      return {
        samples: stable.length,
        medianFps: 1000 / percentile(0.5),
        onePercentLowFps: 1000 / percentile(0.99),
        medianFrameMs: percentile(0.5),
        p95FrameMs: percentile(0.95),
        p99FrameMs: percentile(0.99),
        worstFrameMs: stable[stable.length - 1],
        outliersOver50ms: stable.filter(ms => ms > 50).length,
        memoryBefore,
        memoryAfter: performance.memory?.usedJSHeapSize ?? null,
        render: { calls: window.twin.renderer.info.render.calls, triangles: window.twin.renderer.info.render.triangles },
      };
    }, { target: perfSamples });
    performanceReport.gpu = overview.gpu;
    performanceReport.viewport = { width: 1920, height: 1080 };
    performanceReport.build = overview.build;
    check('performance.median', performanceReport.medianFps >= 30, performanceReport);
    check('performance.one-percent-low', performanceReport.onePercentLowFps >= 20, performanceReport);
  } else {
    performanceReport = { status: 'not-verified-hardware', gpu: overview.gpu };
  }
  await page.close();

  for (const name of ['control', 'datawall', 'walk']) {
    const current = await open(name);
    if (name === 'walk') {
      await current.waitForFunction(() => {
        const button = document.querySelector('#walk-enter');
        return button && !button.disabled && document.querySelector('canvas') && document.querySelector('#source-link')?.textContent?.includes('已连接');
      });
    } else {
      await current.waitForFunction(() => document.querySelector('#source-link')?.textContent?.includes('已连接'));
      await current.waitForTimeout(600);
    }
    const state = await current.evaluate(() => {
      const out = {
        build: document.querySelector('meta[name="dt-build"]')?.content,
        source: document.querySelector('#source-link')?.textContent,
        mode: document.querySelector('#source-mode')?.textContent,
        canvas: Boolean(document.querySelector('canvas')),
        bodyText: document.body.innerText.slice(0, 1000),
      };
      if (window.walkTwin) {
        let dynamicRoots = 0, visibleDynamicRoots = 0, dynamicCollisionBoxes = 0;
        window.walkTwin.model.traverse(node => {
          if (!node.userData.dynamicCargo) return;
          dynamicRoots++;
          if (node.visible) visibleDynamicRoots++;
        });
        for (const node of window.walkTwin.collisionBoxes.keys()) {
          let cursor = node;
          while (cursor) {
            if (cursor.userData.dynamicCargo) { dynamicCollisionBoxes++; break; }
            cursor = cursor.parent;
          }
        }
        Object.assign(out, { dynamicRoots, visibleDynamicRoots, dynamicCollisionBoxes, liveCargo: window.walkTwin.cargo.summary().carts });
      }
      return out;
    });
    views[name] = state;
    check(`${name}.live-contract`, state.source?.includes('已连接') && !state.mode?.includes('页面内仿真'), state);
    check(`${name}.build-match`, state.build === overview.build, { actual: state.build, expected: overview.build });
    // 243 是巡检视图里的动态货根池（与货物条数不是一回事），条数本身只要求与权威同源且非零：
    // 权威计数会随 spawner 推进而增长（实测 1053→1076），tick-0 常量只属于 API 门的 reset.clean-first-frame。
    if (name === 'walk') check('walk.no-duplicate-cargo-or-colliders', state.dynamicRoots === 243 && state.visibleDynamicRoots === 0 && state.dynamicCollisionBoxes === 0 && state.liveCargo > 1000, state);
    await current.screenshot({ path: `evidence/industrial-browser/${name}.png`, fullPage: true });
    await current.close();
  }

  // ── W4 控制权租约条：面板只反映服务端下发的租约，接管原因必须是硬门槛 ──────────
  // 交接班看的就是这一行：显示成"空闲"而实际有人持权，比不显示更糟，所以逐状态截图留证。
  const leaseApi = await (await fetch(`${base}/api/health`)).json();
  const readBar = page => page.evaluate(() => ({
    text: document.querySelector('#ctl-lease-state')?.textContent ?? '',
    cls: document.querySelector('#ctl-lease-state')?.className ?? '',
    reason: document.querySelector('#ctl-lease-reason')?.hidden !== true,
    takeover: document.querySelector('#ctl-lease-takeover')?.hidden !== true,
    release: document.querySelector('#ctl-lease-release')?.hidden !== true,
    flash: document.querySelector('#ctl-detail-sub')?.textContent ?? '',
  }));
  const leasePage = await open('control');
  await leasePage.waitForFunction(() => document.querySelector('#source-link')?.textContent?.includes('已连接'));
  await leasePage.waitForFunction(() => document.querySelector('#ctl-lease-state')?.textContent?.includes('控制权：') === true);
  const idleBar = await readBar(leasePage);
  check('lease.ui-idle', leaseApi.control === null && idleBar.text.includes('空闲')
    && idleBar.text.includes(`${Math.round(leaseApi.leaseTtlMs / 1000)}s`) && !idleBar.reason && !idleBar.takeover && !idleBar.release, { health: leaseApi.control, ttl: leaseApi.leaseTtlMs, bar: idleBar });
  const remoteClaim = await post({ kind: 'claim', clientId: 'gate-remote' });
  await leasePage.waitForFunction(() => document.querySelector('#ctl-lease-state')?.textContent?.includes('gate-remote') === true);
  const otherBar = await readBar(leasePage);
  check('lease.ui-remote-holder', remoteClaim.ok === true && otherBar.text.includes('gate-remote')
    && otherBar.text.includes('剩余') && otherBar.cls.includes('other') && otherBar.reason && otherBar.takeover && !otherBar.release, otherBar);
  await leasePage.click('#ctl-lease-takeover');
  await leasePage.waitForTimeout(500);
  const deniedBar = await readBar(leasePage);
  check('lease.ui-reason-required', deniedBar.flash.includes('接管必须写明原因') && deniedBar.text.includes('gate-remote'), deniedBar);
  await leasePage.fill('#ctl-lease-reason', '交接班：现场工程师接管');
  await leasePage.click('#ctl-lease-takeover');
  await leasePage.waitForFunction(() => document.querySelector('#ctl-lease-state')?.className?.includes('mine') === true);
  const mineBar = await readBar(leasePage);
  check('lease.ui-takeover-mine', mineBar.text.includes('本机') && mineBar.text.includes('心跳自动续期')
    && !mineBar.reason && !mineBar.takeover && mineBar.release, mineBar);
  await leasePage.screenshot({ path: 'evidence/industrial-browser/control-lease.png' });
  await leasePage.click('#ctl-lease-release');
  await leasePage.waitForFunction(() => document.querySelector('#ctl-lease-state')?.textContent?.includes('空闲') === true);
  const afterRelease = await (await fetch(`${base}/api/health`)).json();
  check('lease.ui-release-returns-control', afterRelease.control === null, afterRelease.control);
  await leasePage.close();
} finally {
  await context.close();
}
check('browser.no-errors', logs.length === 0, logs);
const report = { schema: 'digital-twin/industrial-browser-acceptance@1', generatedAt: new Date().toISOString(), ok: failures.length === 0, checks, failures, views, performance: performanceReport, logs };
await writeFile('evidence/industrial-browser-acceptance.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, failures, performance: performanceReport, logs }, null, 2));
process.exitCode = failures.length ? 1 : 0;
