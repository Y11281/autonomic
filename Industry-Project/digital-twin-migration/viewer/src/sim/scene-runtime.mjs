// 忠实 live-runner —— 把 引擎 自己的 headless 验收循环（projectTestRunner.runProjectTest）转写成可逐步驱动
// 的实时运行时，供 serve.mjs 的固定步长循环调用。零发明：构造与互锁循环逐行抄自 引擎 原件，仅去掉测试专用
// 且在本场景下恒为惰性的部件（faults/jams/probes/evaluator/trace/lockstep —— ladderSpec 无 faults，lockstep
// 只是被动对照，不改轨迹）。每一步的轨迹由 tools/driver-port/parity-live.mjs 对照整单元权威参考逐事件核验。
//
// 原件权威（只读，逐行对照）：
//   src/editor/project/projectTestRunner.ts  L189-353  构造 + 互锁循环
//   src/editor/demo/demoAcceptance.ts        L50-140   demoProject / ladderSpec（Stop/Guard/Start overlay）
//   src/editor/demo/demoScenes.ts                      createPlcDemoScene / DEMO_PROGRAM / DEMO_CONTROLLER
//
// 运行方式：vite SSR（与 引擎 scripts/test-project.mjs、smoke.mjs、整单元参考采集同一机制），SSR root 指向
// vendored runtime/引擎。Jolt 用的是 vendored 原二进制（vendor/jolt-physics-1.1.0-引擎.9.tgz）。
//
// 本文件只在 Node 端运行（serve.mjs / parity harness）；浏览器静态降级路径不经过这里。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)); // viewer/src/sim
const migration = resolve(here, '../../..'); // digital-twin-migration
const runtime = join(migration, 'runtime', 'engine'); // 内置运行时源码根（vite SSR root）
const viewer = resolve(here, '../..'); // viewer（提供 vite）

const EPS = 1e-9; // projectTestRunner.ts L42

// flattenTags —— 逐行抄自 projectTestRunner.ts L45-54：把每个 part 的 tag 表合并成一张平表。
function flattenTags(tags) {
  const out = {};
  if (!tags) return out;
  for (const perPart of Object.values(tags)) {
    for (const [k, v] of Object.entries(perPart)) {
      if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    }
  }
  return out;
}

/**
 * 创建忠实实时运行时。async：vite SSR + Jolt wasm 初始化都是异步的。
 * opts = { inputs?, duration?, onFrame?, cacheDir? }
 *   inputs   覆盖 overlay  schedule（默认用 ladderSpec(scene).inputs，即 Stop/Guard/Start）
 *   onFrame  每步回调（被动记录，不改轨迹）
 * 返回 { hz, dt, stepCount, step(), frame(), watch(), usePart(), setOverlayTag(), dispose(), meta }
 */
export async function createDtRuntime(opts = {}) {
  const viteEntry = pathToFileURL(join(viewer, 'node_modules/vite/dist/node/index.js')).href;
  const { createServer } = await import(viteEntry);
  const vite = await createServer({
    configFile: false,
    root: runtime,
    logLevel: 'error',
    resolve: { alias: { 'jolt-physics': join(viewer, 'node_modules/jolt-physics/dist/jolt-physics.wasm-compat.js') } },
    cacheDir: opts.cacheDir ?? join(here, '.vite-cache'),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
  });

  // 所有模块都是 引擎 原件，经 vite SSR 加载（与 smoke/参考采集同一机制）。
  const { registerPackage } = await vite.ssrLoadModule('/src/core/parts/partRegistry.ts');
  const { SCENE_VERSION, toSimRate } = await vite.ssrLoadModule('/src/core/types/index.ts');
  const { sceneSettings } = await vite.ssrLoadModule('/src/core/scene/scenePlcs.ts');
  const { SimWorld } = await vite.ssrLoadModule('/src/sim/world.ts');
  const { MAX_SCANS_PER_STEP } = await vite.ssrLoadModule('/src/sim/plcHost.ts');
  const { DEFAULT_SCAN_MS } = await vite.ssrLoadModule('/src/editor/program/stProgram.ts');
  const { LocalPlcLink } = await vite.ssrLoadModule('/src/plc/link/plcLink.ts');
  const { wiredBindings } = await vite.ssrLoadModule('/src/plc/wiring.ts');
  const { controllerRuns, runnableSource } = await vite.ssrLoadModule('/src/plc/controller.ts');
  const { controllerTag, partsForController, tagsForController } = await vite.ssrLoadModule('/src/core/io/controllerTag.ts');
  const { TaskScheduler } = await vite.ssrLoadModule('/src/plc/scanEngine.ts');
  const { SimController } = await vite.ssrLoadModule('/src/plc/simController.ts');
  const demoScenes = await vite.ssrLoadModule('/src/editor/demo/demoScenes.ts');
  const demoAcceptance = await vite.ssrLoadModule('/src/editor/demo/demoAcceptance.ts');
  const initJolt = (await vite.ssrLoadModule('jolt-physics')).default;

  const Jolt = await initJolt();
  const scene0 = demoScenes.createPlcDemoScene();
  const project = demoAcceptance.demoProject(scene0); // packages=[] / scene / DEMO_PROGRAM / DEMO_CONTROLLER / simHz
  const spec = demoAcceptance.ladderSpec(scene0); // duration=90 / scanMs=100 / inputs=Stop,Guard,Start

  // ── prepareScene（抄自 projectTestRunner.ts L58-74）──────────────────────────
  for (const pkg of project.packages ?? []) registerPackage(pkg, true);
  for (const pkg of project.scene.packages ?? []) registerPackage(pkg, false);
  const scene = { version: SCENE_VERSION, parts: project.scene.parts, ...sceneSettings(project.scene) };
  const stProgram = project.stProgram ?? '';
  const controller = project.controller;
  const stScanMs = project.stScanMs; // undefined（demo 未存）
  const hz = toSimRate(project.simHz);

  // ── 构造（抄自 projectTestRunner.ts L195-265）────────────────────────────────
  const world = new SimWorld(Jolt, scene, { hz });
  const defaultMs = spec.scanMs ?? stScanMs ?? DEFAULT_SCAN_MS;
  const plcs = scene.plcs ?? [];
  const runs = stProgram !== ''
    ? controllerRuns(stProgram, controller, defaultMs, {
        defaultName: plcs[0]?.name,
        simulated: plcs.slice(1).filter((c) => c.runsOn === 'app' && c.connect).map((c) => c.name),
      })
    : [];
  const mainRun = runs.find((r) => r.controller === null);
  const declared = mainRun ? new LocalPlcLink(runnableSource(mainRun.source, mainRun.table), undefined) : null;
  const plc = declared ? declared.withBindings(wiredBindings(scene.parts, declared)) : null;
  const others = runs.flatMap((r) => {
    if (r.controller === null) return [];
    const name = r.controller;
    const own = new LocalPlcLink(runnableSource(r.source, r.table), undefined);
    const link = own.withBindings(wiredBindings(partsForController(scene.parts, name), own));
    const ctl = new SimController(link);
    return [{ name, link, ctl, scheduler: new TaskScheduler(ctl, { periodSec: defaultMs / 1000, maxCatchUp: MAX_SCANS_PER_STEP }), out: {} }];
  });
  const named = (tags, name) => Object.fromEntries(Object.entries(tags).map(([k, v]) => [controllerTag(name, k), v]));
  // 输出所有权（ctx.tagDriven 读的就是它）—— 抄自 L238，缺它 chain-transfer 不动。
  if (plc || others.length > 0) {
    world.setBehaviorDrivenTags([...(plc?.outputs ?? []), ...others.flatMap((o) => o.link.outputs.map((t) => controllerTag(o.name, t)))]);
  }
  const dt = 1 / hz;
  const scanPeriod = defaultMs / 1000;
  const ctl = plc ? new SimController(plc) : null;
  const scheduler = ctl ? new TaskScheduler(ctl, { periodSec: scanPeriod, maxCatchUp: MAX_SCANS_PER_STEP }) : null;

  // overlay schedule：默认 ladderSpec.inputs（Stop/Guard/Start），可被 opts.inputs 覆盖。
  const queue = [...(opts.inputs ?? spec.inputs ?? [])].sort((a, b) => a.at - b.at);
  const overlay = {};

  let i = 0;
  let lastFrame = world.frame();
  let worldTags = flattenTags(lastFrame.tags);
  let plcOut = {};
  let scanned = false;
  let disposed = false;

  // ── 单步互锁（抄自 projectTestRunner.ts L273-343 的循环体，去掉惰性测试部件）──
  function step() {
    if (disposed) throw new Error('scene-runtime disposed');
    const time = i / hz;
    while (queue.length > 0 && queue[0].at <= time + EPS) {
      const inp = queue.shift();
      overlay[inp.tag] = inp.value;
    }
    // faults/jams 在本场景恒为惰性（ladderSpec 无 faults）：faultToPlc=faultToPart={}。
    // PLC 扫描（part→PLC 输入 = 上一帧 tags + overlay）；输出在扫描间保持。第一步零件尚未发布，不扫。
    scanned = false;
    if (ctl && scheduler && world.stepCount > 0) {
      const inputs = { ...worldTags, ...overlay };
      ctl.setExternalInputs(inputs);
      scanned = scheduler.advance(dt).scans > 0;
      if (scanned) plcOut = { ...ctl.processImage.outputs };
      for (const o of others) {
        o.ctl.setExternalInputs(tagsForController(inputs, o.name));
        if (o.scheduler.advance(dt).scans > 0) o.out = named(o.ctl.processImage.outputs, o.name);
      }
    }
    // PLC 输出 + overlay 驱动零件，再推进物理一步。
    world.setBehaviorInputTags({ ...plcOut, ...Object.assign({}, ...others.map((o) => o.out)), ...overlay });
    world.step();
    const frame = world.frame();
    lastFrame = frame;
    worldTags = flattenTags(frame.tags);
    i += 1;
    opts.onFrame?.(frame);
    return frame;
  }

  return {
    hz,
    dt,
    get stepCount() {
      return world.stepCount;
    },
    get index() {
      return i;
    },
    get scanned() {
      return scanned;
    },
    step,
    frame: () => lastFrame,
    watch: () => (plc ? plc.watch : {}),
    tagView: () => (plc ? plc.tagView : {}),
    usePart: (partId) => world.usePart(partId),
    setOverlayTag: (tag, value) => {
      if (tag) overlay[tag] = value;
    },
    cargoContacts: () => world.cargoContacts(),
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      try {
        world.dispose();
      } finally {
        await vite.close();
      }
    },
    meta: {
      runtimeRoot: runtime,
      parts: scene.parts.length,
      devicesWithPackage: scene.parts.filter((p) => p.type === 'part' && p.packageId).length,
      hz,
      dt,
      defaultMs,
      scanPeriod,
      controllerTasks: controller?.tasks?.map((t) => ({ name: t.name, intervalMs: t.intervalMs })) ?? [],
      drivenTags: plc?.outputs?.length ?? 0,
      otherControllers: others.map((o) => o.name),
      inputs: opts.inputs ?? spec.inputs ?? [],
      duration: spec.duration,
    },
  };
}