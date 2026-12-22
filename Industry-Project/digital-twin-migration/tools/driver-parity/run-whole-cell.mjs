// Whole-cell authoritative reference capture (P2). The "original effect" ground truth that the user
// requires v13 to FULLY match before any scene work (handoff/THREE_ROUNDS_HANDOFF.md §6, DRIVE_SEMANTICS.md §3/§6).
//
// ZERO INVENTION. This mirrors 引擎's OWN headless demo acceptance:
//   src/editor/demo/demoScenesSim.test.ts  -> createPlcDemoScene() + demoProject() + runProjectTest()
//   src/editor/demo/demoAcceptance.ts      -> ladderSpec() (feed -> transport -> row -> layer -> putaway -> floor -> guarding)
//   src/editor/demo/demoReference.ts       -> DEMO_REFERENCE_PROGRAM / ST_REFERENCE_CONTROLLER (the all-ST twin)
// The scene, the shipped Palletizer ladder program, the controller (MainTask @ 10 ms), the wiring, the tag
// output ownership, the PlcHost interleave and the Jolt physics are ALL 引擎's own code, loaded through vite
// SSR (the same mechanism as scripts/test-project.mjs). The only authored things here are a PASSIVE recording
// shim and the evidence layout. Nothing in 引擎 is modified; no rebuild; no browser run-state.
//
// What it records (the combined Layer A kinematics + Layer B signal source + Layer C cargo verdict):
//   - deviceMotion: every step's per-device joints / tags / values / lamps / basePoses / conveyorSpeeds
//     (BoxFrame, core/frame.ts L534-562), event-sourced (stored only on change, reconstructable per step).
//   - signalTimeline: the shipped program's watch table per scan (the REAL upstream signal source that
//     drives Shift / ShiftSpeed / TurnCmd / ArmCmd / ... — not a beat clock), event-sourced per variable.
//   - crossCheck: the shipped ladder vs 引擎's all-ST twin, scan for scan, every shared variable
//     (引擎's own differential assertion in demoScenesSim.test.ts, reused: mismatches must be 0).
//   - acceptance: 引擎's ladder verdict + per-check detail + flow-fact summary (product actually moves).
//   - cargoCount: live cargo count over time (the per-box physics trajectory is available via the runner's
//     --cargo path; full per-box parity needs the SAME Jolt binary and is a separate, later gate).
//
// Write isolation: 引擎 read-only; vite cacheDir redirected into this migration folder (the same .vite-cache
// the per-device baselines use). Only evidence/driver-parity-whole-cell.json is written under migration.
// Confirm with handoff/verify_base.py before/after (the 4 known drift files are the only expected FAIL).

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { paths } from './parity-runner.mjs'

const { 引擎, migration, here } = paths
const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const round6 = (x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x)

// Event-sourced recorder: keep a channel's value only when it changes (JSON identity). Complete + compact.
function changeRecorder() {
  const last = new Map()
  const events = []
  return {
    record(t, key, value) {
      const v = value ?? null
      const ser = JSON.stringify(v)
      if (last.get(key) === ser) return
      last.set(key, ser)
      events.push({ t: round6(t), key, value: v })
    },
    events,
  }
}

const log = (...a) => console.log('[whole-cell]', ...a)

async function main() {
  const viteEntry = pathToFileURL(join(引擎, 'node_modules/vite/dist/node/index.js')).href
  const { createServer } = await import(viteEntry)
  const vite = await createServer({
    configFile: false, root: 引擎, logLevel: 'error',
    cacheDir: join(here, '.vite-cache'),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom', optimizeDeps: { noDiscovery: true },
  })

  const signal = changeRecorder()   // shipped program watch table, per variable
  const device = changeRecorder()   // per-device per-channel BoxFrame state
  const cargo = changeRecorder()    // live cargo count
  let scans = 0
  let shared = null
  const mismatches = []
  const seen = { arm: new Set(), out: new Set(), truck: new Set() }
  let lastFrame = null
  let project, spec, scene, result, DEMO_PROGRAM, DEMO_CONTROLLER, DEMO_SCAN_MS, joltDep

  try {
    log('loading 引擎 demo + runner via vite SSR (read-only)...')
    const demoScenes = await vite.ssrLoadModule('/src/editor/demo/demoScenes.ts')
    const demoAcceptance = await vite.ssrLoadModule('/src/editor/demo/demoAcceptance.ts')
    const demoReference = await vite.ssrLoadModule('/src/editor/demo/demoReference.ts')
    const { runProjectTest } = await vite.ssrLoadModule('/src/editor/project/projectTestRunner.ts')
    const { summarizeFlowFacts } = await vite.ssrLoadModule('/src/core/flow/flowFacts.ts')
    const initJolt = (await vite.ssrLoadModule('jolt-physics')).default
    ;({ DEMO_PROGRAM, DEMO_CONTROLLER } = demoScenes)
    const { createPlcDemoScene } = demoScenes
    const { demoProject, ladderSpec, DEMO_SCAN_MS: scanMs } = demoAcceptance
    DEMO_SCAN_MS = scanMs
    const { DEMO_REFERENCE_PROGRAM, ST_REFERENCE_CONTROLLER } = demoReference

    scene = createPlcDemoScene()
    project = demoProject(scene)            // DEFAULT_SIM_HZ; controller table runs MainTask @ 10 ms
    spec = ladderSpec(scene)                // 引擎's own 90 s acceptance ladder
    log(`scene built: ${scene.parts.length} parts; simHz=${project.simHz}; spec duration=${spec.duration}s; controller MainTask interval=${DEMO_CONTROLLER?.tasks?.[0]?.intervalMs}ms`)

    // device inventory (resolve by packageId, never by a hardcoded id)
    const devices = scene.parts
      .filter((p) => p.type === 'part' && p.packageId)
      .map((p) => ({ id: p.id, packageId: p.packageId, position: p.position, rotationY: p.rotationY }))
    const chainTransfers = devices.filter((d) => /chain-transfer/.test(d.packageId)).map((d) => d.id)
    log(`devices with a PLC package: ${devices.length}; chain-transfer ids: ${chainTransfers.join(', ') || '(none)'}`)

    log('initializing Jolt (the real vendored binary)...')
    const Jolt = await initJolt()
    const pkgJson = JSON.parse(readFileSync(join(引擎, 'package.json'), 'utf8'))
    joltDep = pkgJson.dependencies['jolt-physics']

    log(`running the cell headless for ${spec.duration}s with passive recording + ladder<->ST lockstep cross-check...`)
    const t0 = Date.now()
    result = runProjectTest(Jolt, project, spec, {
      onFrame: (frame) => {
        lastFrame = frame
        const t = frame.simTime
        cargo.record(t, 'count', frame.count)
        for (const ch of ['joints', 'tags', 'values', 'lamps', 'basePoses', 'conveyorSpeeds', 'copySpeeds', 'subPoses']) {
          const map = frame[ch]
          if (!map) continue
          for (const [partId, inner] of Object.entries(map)) device.record(t, `${partId}:${ch}`, inner)
        }
      },
      lockstep: {
        stProgram: DEMO_REFERENCE_PROGRAM,
        controller: ST_REFERENCE_CONTROLLER,
        compare: (time, shipped, st) => {
          scans++
          shared ??= Object.keys(shipped).filter((k) => k in st)
          for (const k of shared) {
            if (shipped[k] !== st[k] && mismatches.length < 20) mismatches.push({ t: round6(time), var: k, shipped: shipped[k], st: st[k] })
          }
          for (const [k, v] of Object.entries(shipped)) signal.record(time, k, v)
          if ('Main.Step' in shipped) seen.arm.add(shipped['Main.Step'])
          if ('Main.OutStep' in shipped) seen.out.add(shipped['Main.OutStep'])
          if ('Main.Truck.Step' in shipped) seen.truck.add(shipped['Main.Truck.Step'])
        },
      },
    })
    log(`run finished in ${((Date.now() - t0) / 1000).toFixed(1)}s wall; acceptance ok=${result.ok}; scans=${scans}; shared vars=${shared?.length ?? 0}; mismatches=${mismatches.length}`)

    // fidelity check: the migration's captured program text vs the demo's shipped program (must be the same machine)
    const capturedPath = join(migration, 'source/plc/stProgram.st')
    const captured = existsSync(capturedPath) ? readFileSync(capturedPath, 'utf8') : null
    const programMatch = captured === null ? 'no-capture' : captured === project.stProgram ? 'identical' : 'DIFFERS'
    log(`captured source/plc/stProgram.st vs demo DEMO_PROGRAM: ${programMatch}`)

    // bounded, inspectable highlight: the chain-transfer cycle (its lift joint + the Shift signal chain)
    const shiftVarRe = /(^|\.)(Shift|ShiftSpeed|shifting|rowDone|RowReady|rowSent|rowsPushed|Raised|ShiftPulse|RowPacked)$/
    const highlight = {
      chainTransferIds: chainTransfers,
      liftEvents: device.events.filter((e) => chainTransfers.some((id) => e.key === `${id}:joints`)).slice(0, 160),
      shiftSignalEvents: signal.events.filter((e) => shiftVarRe.test(e.key)).slice(0, 240),
    }

    const kindsTally = {}
    if (lastFrame?.kinds) for (const k of lastFrame.kinds) kindsTally[k] = (kindsTally[k] ?? 0) + 1

    const authorityFiles = [
      'src/editor/demo/demoScenes.ts',
      'src/editor/demo/demoAcceptance.ts',
      'src/editor/demo/demoReference.ts',
      'src/editor/project/projectTestRunner.ts',
      'src/sim/plcHost.ts',
      'src/core/frame.ts',
    ]
    const vendorTgz = join(引擎, 'vendor/jolt-physics-1.1.0-引擎.9.tgz')
    const evidence = {
      kind: 'driver-parity-whole-cell-reference',
      purpose: 'Authoritative whole-cell "original effect" ground truth (Layer A kinematics + Layer B signal source + Layer C cargo verdict). v13 must reproduce this before any scene supplementation/optimization. Acceptance target for the faithful port (handoff/THREE_ROUNDS_HANDOFF.md §6).',
      generatedAt: new Date().toISOString(),
      method: "引擎's OWN headless demo acceptance, reused verbatim: createPlcDemoScene() + demoProject() + ladderSpec() + runProjectTest() with the real vendored Jolt, via vite ssrLoadModule (same mechanism as scripts/test-project.mjs and demoScenesSim.test.ts). Shipped Palletizer ladder cross-checked scan-for-scan against 引擎's all-ST twin (demoReference). Only a passive recording shim is authored; no 引擎 source modified, no rebuild, no browser run-state, no invented semantics.",
      authority: {
        files: authorityFiles.map((rel) => ({ path: rel, sha256: sha256(join(引擎, rel)) })),
        shippedProgram: { name: 'DEMO_PROGRAM (Palletizer ladder + PalletTruck ST + MutingSeq)', sha256: createHash('sha256').update(project.stProgram).digest('hex'), chars: project.stProgram.length },
        capturedProgram: { path: 'source/plc/stProgram.st', sha256: captured ? createHash('sha256').update(captured).digest('hex') : null, chars: captured?.length ?? null, matchesShipped: programMatch },
        controller: DEMO_CONTROLLER,
        jolt: { dependency: joltDep, vendorTgzSha256: existsSync(vendorTgz) ? sha256(vendorTgz) : null, note: 'Full per-box cargo physics parity requires this SAME binary in v13.' },
      },
      sim: { hz: project.simHz, dt: 1 / project.simHz, scanMsFallback: DEMO_SCAN_MS, controllerScanMs: DEMO_CONTROLLER?.tasks?.[0]?.intervalMs ?? null, durationSec: spec.duration },
      writeIsolation: { dtRoot: 引擎, migrationRoot: migration, viteCacheDir: join(here, '.vite-cache'), note: '引擎 read-only; only this evidence JSON written under migration. Confirm handoff/verify_base.py before/after.' },
      devices,
      acceptance: {
        ok: result.ok,
        checks: result.checks.map((c) => ({ ok: c.ok, detail: c.detail, ...(c.warning ? { warning: c.warning } : {}), ...(c.failedAt !== undefined ? { failedAt: c.failedAt } : {}) })),
        flowFacts: { count: result.facts.length, overflow: result.factsOverflow, summary: summarizeFlowFacts(result.facts, result.factsOverflow) },
      },
      crossCheck: {
        description: 'Shipped Palletizer ladder vs all-ST twin, every shared variable, per scan (引擎 differential assertion).',
        scans, sharedVars: shared?.length ?? 0, mismatches,
        passed: mismatches.length === 0,
        statesSeen: { arm: [...seen.arm].sort((a, b) => a - b), out: [...seen.out].sort((a, b) => a - b), truck: [...seen.truck].sort((a, b) => a - b) },
      },
      cargoCount: { events: cargo.events, finalKindsTally: kindsTally },
      signalTimeline: { description: 'Shipped program watch table, per-variable change events (the real upstream signal source).', eventCount: signal.events.length, events: signal.events },
      deviceMotion: { description: 'Per-device BoxFrame channels (joints/tags/values/lamps/basePoses/conveyorSpeeds/copySpeeds/subPoses), change events per step.', eventCount: device.events.length, events: device.events },
      highlight,
    }

    const outDir = join(migration, 'evidence')
    mkdirSync(outDir, { recursive: true })
    const outPath = join(outDir, 'driver-parity-whole-cell.json')
    writeFileSync(outPath, JSON.stringify(evidence))
    const bytes = Buffer.byteLength(JSON.stringify(evidence))
    log(`wrote ${outPath} (${(bytes / 1e6).toFixed(2)} MB)`)
    log(`acceptance: ${result.ok ? 'PASS' : 'FAIL'} (${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks)`)
    for (const c of result.checks) log(`  ${c.ok ? 'OK ' : 'BAD'} ${c.detail}`)
    log(`cross-check ladder<->ST: ${mismatches.length === 0 ? 'PASS (scan-exact)' : 'FAIL'}; scans=${scans}, shared=${shared?.length ?? 0}`)
    log(`signal events=${signal.events.length}, device events=${device.events.length}, cargo-count events=${cargo.events.length}`)
    log(`RESULT: ${result.ok && mismatches.length === 0 ? 'PASS - authoritative whole-cell reference recorded' : 'INVESTIGATE (do NOT force)'}`)
  } finally {
    await vite.close()
  }
}

main().catch((e) => { console.error('[whole-cell] ERROR:', e && e.stack ? e.stack : e); process.exit(1) })