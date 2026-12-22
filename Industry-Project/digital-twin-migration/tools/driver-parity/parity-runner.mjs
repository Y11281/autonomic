// Shared driver-parity runner (P2). Loads the REAL 引擎 behavior runtime and drives a VERBATIM original
// part source through a documented input sequence, recording every tick's output as a parity BASELINE.
//
// Fidelity: no hand-replicated ctx. The host runtime src/sim/embeddedBehavior.ts is loaded through vite
// SSR — the same headless mechanism 引擎's scripts/check-part.mjs uses. The unlocked SSR host compiles
// part code with the plain Function constructor (partScript.ts), so no SES lockdown / no jolt is needed.
// A device module supplies only (a) the input scenario and (b) an independent cross-check model that
// re-derives the documented formulas; the model VALIDATES the record, it never drives it.
//
// Write isolation: 引擎 is read-only; vite cacheDir is redirected into this migration folder. The only
// file written is evidence/driver-parity-<device>.json under migration. Confirm with handoff/verify_base.py
// before/after (the 4 known Claude-Code drift files are the only expected FAIL; no NEW change).

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const migration = resolve(here, '../..') // digital-twin-migration
const 引擎 = resolve(migration, '..') // Industry-Project (引擎 root, READ-ONLY)

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

// Generic deep comparator: walks `expected` (the model's prediction) against `actual` (real runtime output).
// numbers -> abs tolerance; booleans -> exact; arrays -> elementwise (length must match); objects -> per key,
// and the channel objects (joints/values/tags/grips/lamps) must have NO extra actual keys (catches spurious
// output the model did not predict). null expected -> actual must be null/undefined (JSON drops undefined).
function makeComparator(tol) {
  const failures = []
  let checks = 0
  let maxDelta = 0
  const CHANNELS = new Set(['joints', 'values', 'tags', 'grips', 'lamps'])
  function cmp(actual, expected, where, channelKey = false) {
    if (expected === null || expected === undefined) {
      checks++
      if (actual !== null && actual !== undefined) failures.push({ where, kind: 'expected-absent', got: actual })
      return
    }
    if (Array.isArray(expected)) {
      checks++
      if (!Array.isArray(actual) || actual.length !== expected.length) { failures.push({ where, kind: 'array-shape', got: actual, expected }); return }
      for (let i = 0; i < expected.length; i++) cmp(actual[i], expected[i], `${where}[${i}]`)
      return
    }
    if (typeof expected === 'object') {
      if (typeof actual !== 'object' || actual === null) { checks++; failures.push({ where, kind: 'object-shape', got: actual, expected }); return }
      if (channelKey) {
        checks++
        const ak = Object.keys(actual).sort().join(',')
        const ek = Object.keys(expected).sort().join(',')
        if (ak !== ek) failures.push({ where, kind: 'channel-keys', gotKeys: ak, expectedKeys: ek })
      }
      for (const k of Object.keys(expected)) cmp(actual[k], expected[k], `${where}.${k}`)
      return
    }
    if (typeof expected === 'boolean') {
      checks++
      if (actual !== expected) failures.push({ where, kind: 'bool', got: actual, expected })
      return
    }
    if (typeof expected === 'number') {
      checks++
      const a = typeof actual === 'number' ? actual : NaN
      const d = Math.abs(a - expected)
      if (Number.isFinite(d)) maxDelta = Math.max(maxDelta, d)
      if (!(d <= tol)) failures.push({ where, kind: 'number', got: actual, expected, absDelta: d })
      return
    }
    checks++
    if (actual !== expected) failures.push({ where, kind: 'value', got: actual, expected })
  }
  return {
    // compare a whole tick output; `expected` may include any of:
    // surfaceVelocity:[3], arc:{cx,cz,omega}|null, joints:{}, values:{}, tags:{}, grips:{}, lamps:{}
    tick(actual, expected, where) {
      const before = failures.length
      const dBefore = maxDelta
      for (const k of Object.keys(expected)) cmp(actual[k], expected[k], `${where}.${k}`, CHANNELS.has(k))
      return { match: failures.length === before, maxAbsDelta: maxDelta - dBefore }
    },
    stats() { return { checks, failures: failures.length, maxDelta } },
    failures,
  }
}

/**
 * Run one device baseline.
 * cfg = {
 *   device, sourceRel, semanticsSpec, simHz=60, constants:{}, tol=1e-9,
 *   phases:[{ id, title, covers:[...], params:{}, ticks:[{ input:{used?,tags?,driven?,forward?,position?}, note }] }],
 *   makeModel(resolvedParams, env:{ dt, constants }) -> (input) => expectedOutput
 * }
 */
export async function runDevice(cfg) {
  const simHz = cfg.simHz ?? 60
  const dt = 1 / simHz
  const tol = cfg.tol ?? 1e-9
  const viteEntry = pathToFileURL(join(引擎, 'node_modules/vite/dist/node/index.js')).href
  const { createServer } = await import(viteEntry)
  const vite = await createServer({
    configFile: false, root: 引擎, logLevel: 'error',
    cacheDir: join(here, '.vite-cache'),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom', optimizeDeps: { noDiscovery: true },
  })
  const sourcePath = join(引擎, cfg.sourceRel)
  const runtimePath = join(引擎, 'src/sim/embeddedBehavior.ts')
  const source = readFileSync(sourcePath, 'utf8')
  const sourceSha256 = sha256(sourcePath)
  const runtimeSha256 = sha256(runtimePath)

  const comparator = makeComparator(tol)
  const recordedPhases = []
  let tickCount = 0
  let runtime, resolvePartParams
  try {
    runtime = await vite.ssrLoadModule('/src/sim/embeddedBehavior.ts')
    ;({ resolvePartParams } = await vite.ssrLoadModule('/src/core/parts/partScript.ts'))
    const { create, step, destroy, error, meta } = runtime
    for (const ph of cfg.phases) {
      const handle = create(source, JSON.stringify(ph.params))
      if (!(handle > 0)) throw new Error(`create() failed for phase ${ph.id}: ${error()}`)
      const schema = JSON.parse(meta(handle))
      const resolved = resolvePartParams(schema, ph.params)
      const model = cfg.makeModel(resolved, { dt, constants: cfg.constants ?? {} })
      const ticks = []
      let simTime = 0
      for (let i = 0; i < ph.ticks.length; i++) {
        const { input, note } = ph.ticks[i]
        const fullInput = {
          simTime, position: input.position ?? [0, 0, 0], forward: input.forward ?? [1, 0, 0],
          tags: input.tags ?? {}, driven: input.driven ?? {}, used: input.used === true,
        }
        const out = JSON.parse(step(handle, JSON.stringify(fullInput), dt))
        const expected = model(fullInput)
        const r = comparator.tick(out, expected, `${ph.id}/t${i}`)
        ticks.push({ i, note, input: fullInput, output: out, expected, maxAbsDelta: r.maxAbsDelta, match: r.match })
        tickCount++
        simTime += dt
      }
      recordedPhases.push({ id: ph.id, title: ph.title, covers: ph.covers, paramsOverrides: ph.params, resolvedParams: resolved, ticks })
      destroy(handle)
    }
  } finally {
    await vite.close()
  }

  const stats = comparator.stats()
  const evidence = {
    device: cfg.device,
    kind: 'driver-parity-baseline',
    purpose: 'Reference half of the same-input trajectory parity gate (handoff/DRIVE_SEMANTICS.md §3). A transplant passes only if it reproduces these per-tick outputs to <=1e-6 (bools exact).',
    generatedAt: new Date().toISOString(),
    method: 'REAL 引擎 runtime (src/sim/embeddedBehavior.ts) via vite ssrLoadModule (same headless mechanism as scripts/check-part.mjs), driving the VERBATIM original part source. No hand-replicated ctx; no 引擎 source modified; no rebuild; no browser run-state.',
    authority: {
      deviceSource: { path: cfg.sourceRel, sha256: sourceSha256, bytes: Buffer.byteLength(source) },
      hostRuntime: { path: 'src/sim/embeddedBehavior.ts', sha256: runtimeSha256 },
      semanticsSpec: cfg.semanticsSpec ?? 'handoff/DRIVE_SEMANTICS.md',
    },
    sim: { hz: simHz, dt, constants: cfg.constants ?? {} },
    tolerance: { baselineSelfCheck: tol, parityGate: 1e-6, bools: 'exact' },
    writeIsolation: { dtRoot: 引擎, migrationRoot: migration, viteCacheDir: join(here, '.vite-cache'), note: '引擎 read-only; only this evidence JSON is written under migration.' },
    scenario: { phaseCount: recordedPhases.length, tickCount },
    phases: recordedPhases,
    summary: { checks: stats.checks, maxAbsDelta: stats.maxDelta, failures: stats.failures, passed: stats.failures === 0, failures: comparator.failures },
  }
  const outDir = join(migration, 'evidence')
  mkdirSync(outDir, { recursive: true })
  const outPath = join(outDir, `driver-parity-${cfg.device}.json`)
  writeFileSync(outPath, JSON.stringify(evidence, null, 2))

  console.log(`[driver-parity] device=${cfg.device} phases=${recordedPhases.length} ticks=${tickCount}`)
  console.log(`[driver-parity] source sha256=${sourceSha256}`)
  console.log(`[driver-parity] runtime sha256=${runtimeSha256}`)
  console.log(`[driver-parity] cross-checks=${stats.checks} maxAbsDelta=${stats.maxDelta} failures=${stats.failures}`)
  if (stats.failures) {
    console.log('[driver-parity] FAILURES (real runtime vs documented model):')
    for (const f of comparator.failures.slice(0, 40)) console.log('  ' + JSON.stringify(f))
  }
  console.log(`[driver-parity] wrote ${outPath}`)
  console.log(`[driver-parity] RESULT: ${stats.failures === 0 ? 'PASS - baseline recorded, real runtime matches documented semantics' : 'FAIL - investigate mismatches above (do NOT force)'}`)
  return { passed: stats.failures === 0, outPath, stats }
}

export const paths = { 引擎, migration, here }