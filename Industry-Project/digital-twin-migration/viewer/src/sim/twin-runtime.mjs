import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { registerPackage } from '../../../runtime/engine/src/core/parts/partRegistry.ts';
import { SCENE_VERSION, toSimRate } from '../../../runtime/engine/src/core/types/index.ts';
import { sceneSettings } from '../../../runtime/engine/src/core/scene/scenePlcs.ts';
import { SimWorld } from '../../../runtime/engine/src/sim/world.ts';
import { MAX_SCANS_PER_STEP } from '../../../runtime/engine/src/sim/plcHost.ts';
import { LocalPlcLink } from '../../../runtime/engine/src/plc/link/plcLink.ts';
import { wiredBindings } from '../../../runtime/engine/src/plc/wiring.ts';
import { controllerRuns, runnableSource } from '../../../runtime/engine/src/plc/controller.ts';
import { controllerTag, partsForController, tagsForController } from '../../../runtime/engine/src/core/io/controllerTag.ts';
import { TaskScheduler } from '../../../runtime/engine/src/plc/scanEngine.ts';
import { SimController } from '../../../runtime/engine/src/plc/simController.ts';
import initJolt from 'jolt-physics';

const here = dirname(fileURLToPath(import.meta.url));
const migration = resolve(here, '../../..');
const EPS = 1e-9;

function flattenTags(tags) {
  const out = {};
  if (!tags) return out;
  for (const perPart of Object.values(tags)) {
    for (const [key, value] of Object.entries(perPart)) {
      if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    }
  }
  return out;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

export async function createTwinRuntime(opts = {}) {
  const [sceneSource, controllerSource, runtimeInput, stProgram] = await Promise.all([
    readJson(join(migration, 'source/scene.json')),
    readJson(join(migration, 'source/plc/controller.json')),
    readJson(join(migration, 'source/plc/runtime.json')),
    readFile(join(migration, 'source/plc/stProgram.st'), 'utf8'),
  ]);
  const project = {
    scene: sceneSource,
    stProgram,
    controller: controllerSource.controller,
    simHz: runtimeInput.simHz,
    stScanMs: controllerSource.stScanMs,
  };
  const spec = {
    duration: runtimeInput.durationSec,
    scanMs: runtimeInput.scanMsFallback,
    inputs: runtimeInput.inputs,
  };

  for (const pkg of project.scene.packages ?? []) registerPackage(pkg, false);
  const scene = { version: SCENE_VERSION, parts: project.scene.parts, ...sceneSettings(project.scene) };
  const controller = project.controller;
  const hz = toSimRate(project.simHz);
  const Jolt = await initJolt();
  const world = new SimWorld(Jolt, scene, { hz });
  const defaultMs = spec.scanMs ?? project.stScanMs ?? 100;
  const plcs = scene.plcs ?? [];
  const runs = controllerRuns(stProgram, controller, defaultMs, {
    defaultName: plcs[0]?.name,
    simulated: plcs.slice(1).filter(c => c.runsOn === 'app' && c.connect).map(c => c.name),
  });
  const mainRun = runs.find(run => run.controller === null);
  const declared = mainRun ? new LocalPlcLink(runnableSource(mainRun.source, mainRun.table), undefined) : null;
  const plc = declared ? declared.withBindings(wiredBindings(scene.parts, declared)) : null;
  const others = runs.flatMap(run => {
    if (run.controller === null) return [];
    const name = run.controller;
    const own = new LocalPlcLink(runnableSource(run.source, run.table), undefined);
    const link = own.withBindings(wiredBindings(partsForController(scene.parts, name), own));
    const ctl = new SimController(link);
    return [{ name, link, ctl, scheduler: new TaskScheduler(ctl, { periodSec: defaultMs / 1000, maxCatchUp: MAX_SCANS_PER_STEP }), out: {} }];
  });
  const named = (tags, name) => Object.fromEntries(Object.entries(tags).map(([key, value]) => [controllerTag(name, key), value]));
  if (plc || others.length > 0) {
    world.setBehaviorDrivenTags([...(plc?.outputs ?? []), ...others.flatMap(o => o.link.outputs.map(tag => controllerTag(o.name, tag)))]);
  }

  const dt = 1 / hz;
  const scanPeriod = defaultMs / 1000;
  const ctl = plc ? new SimController(plc) : null;
  const scheduler = ctl ? new TaskScheduler(ctl, { periodSec: scanPeriod, maxCatchUp: MAX_SCANS_PER_STEP }) : null;
  const queue = [...(opts.inputs ?? spec.inputs ?? [])].sort((a, b) => a.at - b.at);
  const overlay = {};
  // 外部输入模式：协议环启用后，PLC 输入只能来自解码后的控制字，不能再由内置时间线偷偷注入。
  // 这正是"控制走线"的开关——关掉它，写死的 90s 故事会绕过寄存器直接动设备。
  let externalInputs = opts.externalInputs === true;
  let i = 0;
  let lastFrame = world.frame();
  let worldTags = flattenTags(lastFrame.tags);
  let plcOut = {};
  let scanned = false;
  let disposed = false;

  function step() {
    if (disposed) throw new Error('twin runtime disposed');
    const time = i / hz;
    // 外部输入模式下不再消费内置时间线：输入只认 setInputs 灌进来的解码控制字。
    while (!externalInputs && queue.length > 0 && queue[0].at <= time + EPS) {
      const input = queue.shift();
      overlay[input.tag] = input.value;
    }
    scanned = false;
    if (ctl && scheduler && world.stepCount > 0) {
      const inputs = { ...worldTags, ...overlay };
      ctl.setExternalInputs(inputs);
      scanned = scheduler.advance(dt).scans > 0;
      if (scanned) plcOut = { ...ctl.processImage.outputs };
      for (const other of others) {
        other.ctl.setExternalInputs(tagsForController(inputs, other.name));
        if (other.scheduler.advance(dt).scans > 0) other.out = named(other.ctl.processImage.outputs, other.name);
      }
    }
    world.setBehaviorInputTags({ ...plcOut, ...Object.assign({}, ...others.map(other => other.out)), ...overlay });
    world.step();
    const frame = world.frame();
    lastFrame = frame;
    worldTags = flattenTags(frame.tags);
    i += 1;
    opts.onFrame?.(frame);
    return frame;
  }

  const sourceSceneHash = createHash('sha256').update(JSON.stringify(sceneSource)).digest('hex');
  const sourceProgramHash = createHash('sha256').update(stProgram).digest('hex');
  return {
    hz,
    dt,
    get stepCount() { return world.stepCount; },
    get index() { return i; },
    get scanned() { return scanned; },
    step,
    frame: () => lastFrame,
    watch: () => plc?.watch ?? {},
    tagView: () => plc?.tagView ?? {},
    usePart: partId => world.usePart(partId),
    setOverlayTag: (tag, value) => { if (tag) overlay[tag] = value; },
    /** 协议环注入：map 直接成为 PLC 输入，并永久关闭内置时间线的自动注入。 */
    setInputs: (map) => {
      externalInputs = true;
      if (map) for (const [key, value] of Object.entries(map)) if (key) overlay[key] = value;
    },
    /** 显式开关：复位后需要重新喂时间线时用 true；接现场/环时用 false。 */
    setExternalInputs: (on) => { externalInputs = on === true; },
    /** 诊断：内置时间线还剩多少条未消费（环启用时应保持不变，否则说明还在偷偷注入）。 */
    pendingInputs: () => queue.length,
    cargoContacts: () => world.cargoContacts(),
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      world.dispose();
    },
    meta: {
      runtimeKind: 'independent-scene-runtime@1',
      viteSsr: false,
      editorDemoDependencies: 0,
      sourceSceneHash,
      sourceProgramHash,
      parts: scene.parts.length,
      packages: project.scene.packages?.length ?? 0,
      devicesWithPackage: scene.parts.filter(part => part.type === 'part' && part.packageId).length,
      hz,
      dt,
      defaultMs,
      scanPeriod,
      controllerTasks: controller?.tasks?.map(task => ({ name: task.name, intervalMs: task.intervalMs })) ?? [],
      drivenTags: plc?.outputs?.length ?? 0,
      otherControllers: others.map(other => other.name),
      inputs: opts.inputs ?? spec.inputs ?? [],
      duration: spec.duration,
    },
  };
}
