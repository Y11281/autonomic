// 完整驱动故事时间线录制（权威 = 引擎 自己的 headless demo 机制，vite SSR 只读加载）。
// 与 run-whole-cell 同源，但 duration 拉到整段故事（~1400s），并额外记录：
//   · 货物个体旅程：spawn 时刻/位置、上入库车甲板时刻、入货架时刻；代表性箱/托盘每 0.5s 轨迹采样。
//   · PLC 状态机相位：Main.Step / Main.OutStep / Main.Truck.Step 及握手变量的跳变（lockstep _watch）。
//   · 设备通道跳变：关节（12 台契约设备）/ 输送速度（全部）/ 整机位姿 / tag。
// 只写 evidence/reference-story-timeline.json；参考基线只读。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { 引擎, migration, here } = paths;
const round6 = (x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x);
const DURATION = Number(process.env.STORY_SECONDS || 1400);

function changeRecorder() {
  const last = new Map();
  const events = [];
  return {
    record(t, key, value) {
      const ser = JSON.stringify(value ?? null);
      if (last.get(key) === ser) return;
      last.set(key, ser);
      events.push({ t: round6(t), key, value: value ?? null });
    },
    events,
  };
}
const log = (...a) => console.log('[story]', ...a);

async function main() {
  const viteEntry = pathToFileURL(join(引擎, 'node_modules/vite/dist/node/index.js')).href;
  const { createServer } = await import(viteEntry);
  const vite = await createServer({
    configFile: false, root: 引擎, logLevel: 'error',
    cacheDir: join(here, '.vite-cache'),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom', optimizeDeps: { noDiscovery: true },
  });
  const device = changeRecorder();
  const phase = changeRecorder();
  const cargoEv = changeRecorder();
  const spawns = [];
  const zoneEvents = [];
  const zoneSeen = new Set();
  const traj = new Map(); // id -> [{t,x,y,z}]
  const tracked = new Set();
  const entities = new Map();
  const initialIds = new Set();
  let firstFrameT = null;
  let lastFrameT = null;
  let firstBox = null, firstPallet = null, firstHauled = null;
  let lastSample = -1;
  let scans = 0;

  function observeEntity(id, kind, t, x, y, z) {
    let entity = entities.get(id);
    if (!entity) {
      entity = { id, kind, firstT: round6(t), firstPos: [x, y, z], firstMoveT: null, maxDisplacement: 0, lastT: round6(t), lastPos: [x, y, z], rackT: null, deckT: {} };
      entities.set(id, entity);
    }
    const displacement = Math.hypot(x - entity.firstPos[0], y - entity.firstPos[1], z - entity.firstPos[2]);
    if (displacement > 0.01 && entity.firstMoveT === null) entity.firstMoveT = round6(t);
    entity.maxDisplacement = Math.max(entity.maxDisplacement, displacement);
    entity.lastT = round6(t);
    entity.lastPos = [x, y, z];
    return entity;
  }
  try {
    const demoScenes = await vite.ssrLoadModule('/src/editor/demo/demoScenes.ts');
    const demoAcceptance = await vite.ssrLoadModule('/src/editor/demo/demoAcceptance.ts');
    const demoReference = await vite.ssrLoadModule('/src/editor/demo/demoReference.ts');
    const { runProjectTest } = await vite.ssrLoadModule('/src/editor/project/projectTestRunner.ts');
    const initJolt = (await vite.ssrLoadModule('jolt-physics')).default;
    const scene = demoScenes.createPlcDemoScene();
    const project = demoAcceptance.demoProject(scene);
    const spec = demoAcceptance.ladderSpec(scene);
    spec.duration = DURATION;
    const devices = scene.parts.filter((p) => p.type === 'part' && p.packageId).map((p) => ({ id: p.id, packageId: p.packageId, position: p.position, rotationY: p.rotationY }));
    log(`scene ${scene.parts.length} parts; hz=${project.simHz}; duration=${DURATION}s`);
    const Jolt = await initJolt();
    const JOINT_IDS = new Set(['pt_2', 'pt_145', 'pt_150', 'pt_151', 'pt_160', 'pt_179', 'pt_192', 'pt_206', 'pt_208', 'pt_209', 'pt_216', 'pt_217']);
    const t0 = Date.now();
    const result = runProjectTest(Jolt, project, spec, {
      onFrame: (frame) => {
        const t = frame.simTime;
        const initialFrame = firstFrameT === null;
        if (initialFrame) firstFrameT = t;
        lastFrameT = t;
        const bp = frame.basePoses || {};
        for (const ch of ['basePoses', 'conveyorSpeeds', 'tags']) {
          const map = frame[ch];
          if (!map) continue;
          for (const [pid, inner] of Object.entries(map)) device.record(t, `${pid}:${ch}`, inner);
        }
        if (frame.joints) for (const [pid, inner] of Object.entries(frame.joints)) if (JOINT_IDS.has(pid)) device.record(t, `${pid}:joints`, inner);
        if (frame.subPoses) for (const [pid, inner] of Object.entries(frame.subPoses)) if (JOINT_IDS.has(pid)) device.record(t, `${pid}:subPoses`, inner);
        // 货物个体旅程
        const n = frame.count || 0;
        const ids = frame.ids, pos = frame.positions, kinds = frame.kinds;
        if (ids && pos) {
          for (let i = 0; i < n; i++) {
            const id = ids[i];
            const kind = kinds ? kinds[i] : 0;
            const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
            if (initialFrame) initialIds.add(id);
            const entity = observeEntity(id, kind, t, x, y, z);
            if (!traj.has(id)) {
              traj.set(id, []);
              spawns.push({ id, t: round6(t), kind, pos: [round6(x), round6(y), round6(z)] });
              if (firstBox === null && kind === 0) { firstBox = id; tracked.add(id); }
              if (firstPallet === null && kind === 1) { firstPallet = id; tracked.add(id); }
            }
            if (x > 12.5 && y > 0.4) {
              entity.rackT ??= round6(t);
              const k = `rack:${id}`;
              if (!zoneSeen.has(k)) { zoneSeen.add(k); zoneEvents.push({ t: round6(t), zone: 'rack', id, pos: [round6(x), round6(y), round6(z)] }); }
            }
            for (const tid of ['pt_216', 'pt_217']) {
              const b = bp[tid];
              if (!b) continue;
              const dx = x - b.pos[0], dz = z - b.pos[2];
              if (y > 0.25 && dx * dx + dz * dz < 1.6) {
                entity.deckT[tid] ??= round6(t);
                const k = `deck:${tid}:${id}`;
                if (!zoneSeen.has(k)) { zoneSeen.add(k); zoneEvents.push({ t: round6(t), zone: `deck:${tid}`, id, pos: [round6(x), round6(y), round6(z)] }); }
                if (tid === 'pt_216' && firstHauled === null && kind === 1) { firstHauled = id; tracked.add(id); }
              }
            }
          }
          if (t - lastSample >= 0.5) {
            lastSample = t;
            for (let i = 0; i < n; i++) {
              const id = ids[i];
              if (!tracked.has(id)) continue;
              traj.get(id).push({ t: round6(t), p: [round6(pos[i * 3]), round6(pos[i * 3 + 1]), round6(pos[i * 3 + 2])] });
            }
          }
        }
        cargoEv.record(t, 'count', n);
      },
      lockstep: {
        stProgram: demoReference.DEMO_REFERENCE_PROGRAM,
        controller: demoReference.ST_REFERENCE_CONTROLLER,
        compare: (time, shipped) => {
          scans++;
          for (const [k, v] of Object.entries(shipped)) {
            if (/Step$|Ready$|Done$|Muted$|Clear$|Guard$|Start$|Stop$|Count$/.test(k)) phase.record(time, k, v);
          }
        },
      },
    });
    log(`run finished ${((Date.now() - t0) / 1000).toFixed(1)}s wall; acceptance ok=${result.ok}; scans=${scans}`);
    const entityList = [...entities.values()].map((entity) => ({
      ...entity,
      firstPos: entity.firstPos.map(round6),
      lastPos: entity.lastPos.map(round6),
      maxDisplacement: round6(entity.maxDisplacement),
      presentAtEnd: entity.lastT === round6(lastFrameT),
    }));
    const initialEntities = entityList.filter((entity) => initialIds.has(entity.id));
    const laterEntities = entityList.filter((entity) => !initialIds.has(entity.id));
    const cargoSummary = {
      movementThresholdM: 0.01,
      firstFrameT: round6(firstFrameT),
      finalFrameT: round6(lastFrameT),
      initial: initialEntities.length,
      initialMoved: initialEntities.filter((entity) => entity.firstMoveT !== null).length,
      initialStatic: initialEntities.filter((entity) => entity.firstMoveT === null).length,
      initialPresentAtEnd: initialEntities.filter((entity) => entity.presentAtEnd).length,
      laterFirstSeen: laterEntities.length,
      laterBoxes: laterEntities.filter((entity) => entity.kind === 0).length,
      laterPallets: laterEntities.filter((entity) => entity.kind === 1).length,
    };
    const evidence = {
      kind: 'reference-story-timeline',
      generatedAt: new Date().toISOString(),
      method: '引擎 own headless demo (createPlcDemoScene+demoProject+ladderSpec+runProjectTest, vendored Jolt, vite SSR read-only); duration extended to full story; passive recording only.',
      sim: { hz: project.simHz, duration: DURATION },
      devices,
      acceptance: { ok: result.ok, checks: result.checks.map((c) => ({ ok: c.ok, detail: c.detail })) },
      phaseEvents: phase.events,
      deviceEvents: device.events,
      cargo: {
        summary: cargoSummary,
        initialIds: [...initialIds],
        entities: entityList,
        spawns,
        zoneEvents,
        countEvents: cargoEv.events,
        tracked: [...tracked],
        trajectories: Object.fromEntries([...traj.entries()].filter(([id]) => tracked.has(id))),
      },
    };
    mkdirSync(join(migration, 'evidence'), { recursive: true });
    const out = join(migration, 'evidence', 'reference-story-timeline.json');
    writeFileSync(out, JSON.stringify(evidence));
    log(`wrote ${out} (${(Buffer.byteLength(JSON.stringify(evidence)) / 1e6).toFixed(2)} MB); spawns=${spawns.length} phaseEvents=${phase.events.length} deviceEvents=${device.events.length}`);
    log(`firstBox=${firstBox} firstPallet=${firstPallet} firstHauled=${firstHauled}`);
  } finally {
    await vite.close();
  }
}
main().catch((e) => { console.error('[story] ERROR:', e && e.stack ? e.stack : e); process.exit(1); });