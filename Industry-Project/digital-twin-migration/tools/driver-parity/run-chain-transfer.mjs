// Driver parity BASELINE — chain-transfer (P2 pilot 1).
// Run: node tools/driver-parity/run-chain-transfer.mjs   (from the migration root)
// Semantics: handoff/DRIVE_SEMANTICS.md §2.1; source examples/parts/chain-transfer/behavior.ts step() L194-222.
// The shared runner loads the REAL 引擎 runtime and drives the VERBATIM source; this file supplies only the
// documented input scenario + an independent cross-check model (validates the record, never drives it).

import { runDevice } from './parity-runner.mjs'

const FPM_MS = 0.00508
const RAISE = 0.095

// Independent re-derivation of the documented formulas (behavior.ts step + host ctx primitives captured
// verbatim from embeddedBehavior.ts: approach L459, readTag L670, readNumber L680, tagDriven L676).
const approach = (current, target, maxDelta) => {
  if (!Number.isFinite(current) || !Number.isFinite(target) || !Number.isFinite(maxDelta)) return current
  const s = Math.abs(maxDelta)
  const d = target - current
  if (d > s) return current + s
  if (d < -s) return current - s
  return target
}
const readNumber = (tags, name) => { const v = tags[name]; return typeof v === 'number' ? v : v === true ? 1 : 0 }
const readTag = (tags, name) => { const v = tags[name]; return typeof v === 'number' ? v !== 0 : (v ?? false) }

function makeModel(params, { dt }) {
  let raised = false
  let lastRaised // undefined, like the source
  let lift = null
  return function expect(input) {
    const tags = input.tags ?? {}
    const driven = input.driven ?? {}
    const used = input.used === true
    const f = input.forward ?? [1, 0, 0]
    if (params.raised !== lastRaised) { raised = params.raised; lastRaised = params.raised }
    if (used) raised = !raised
    if (driven[params.popupTag] !== undefined) raised = readTag(tags, params.popupTag)
    const fpm = params.fpmUnits === true
    const setpointTag = fpm ? params.speedFpmTag : params.speedTag
    const speed = (setpointTag ? readNumber(tags, setpointTag) : fpm ? params.speedFpm : params.speed) * (fpm ? FPM_MS : 1)
    if (lift === null) lift = raised ? RAISE : 0
    lift = approach(lift, raised ? RAISE : 0, (RAISE / Math.max(params.raiseTime, 0.01)) * dt)
    const sv = raised ? [f[2] * speed, 0, -f[0] * speed] : [f[0] * speed, 0, f[2] * speed]
    const values = { raised, speed }
    if (fpm) values.speedFpm = Math.round(speed / FPM_MS)
    return { surfaceVelocity: sv, joints: { lift }, values, tags: {}, grips: {}, lamps: {} }
  }
}

const F = [1, 0, 0]
const hold = (n, note) => Array.from({ length: n }, () => ({ input: { forward: F }, note }))
const phases = [
  {
    id: 'A',
    title: 'metric default, authored raised=false: first-scan seed + Use toggle + raiseTime slew (through<->divert)',
    covers: ['first-scan seed', 'manual Use toggle', 'raiseTime slew up & down', 'divert vs through surface velocity', 'metric speed', 'report values'],
    params: {},
    ticks: [
      { input: { forward: F }, note: 't0 first scan: lift seeds 0 (raised false), through sv {2,0,0}' },
      { input: { forward: F, used: true }, note: 'Use press -> raised true; lift begins slew up; divert sv {0,0,-2}' },
      ...hold(10, 'hold raised true; lift slews up to RAISE then holds'),
      { input: { forward: F, used: true }, note: 'Use press -> raised false; lift slews down; through sv {2,0,0}' },
      ...hold(10, 'hold raised false; lift slews down to 0 then holds'),
    ],
  },
  {
    id: 'B',
    title: 'authored raised=true: first-scan seed at RAISE (no spurious slew), divert immediately',
    covers: ['first-scan seed at authored raised state', 'divert surface velocity'],
    params: { raised: true },
    ticks: [
      { input: { forward: F }, note: 't0: lift seeds RAISE=0.095 (not 0); divert sv {0,0,-2}' },
      { input: { forward: F }, note: 'hold: lift stays 0.095' },
      { input: { forward: F }, note: 'hold: lift stays 0.095' },
    ],
  },
  {
    id: 'C',
    title: 'popupTag ownership handoff (auto gate) + bumpless transfer + program-detach hold + hand Use after detach',
    covers: ['tagDriven true/false', 'auto overwrites hand', 'hand press refused while owned (undone same tick)', 'program-detach hold last commanded', 'hand Use works after detach'],
    params: { popupTag: 'Popup', raised: false },
    ticks: [
      { input: { forward: F, tags: { Popup: false }, driven: {} }, note: 'not owned -> manual raised false; through' },
      { input: { forward: F, tags: { Popup: true }, driven: { Popup: true } }, note: 'program owns + commands true -> raised true; divert; slew up' },
      { input: { forward: F, tags: { Popup: true }, driven: { Popup: true }, used: true }, note: 'hand press while owned -> auto wins, raised stays true (press undone same tick)' },
      { input: { forward: F, tags: { Popup: false }, driven: { Popup: true } }, note: 'program commands false -> raised false; through; slew down' },
      { input: { forward: F, tags: { Popup: true }, driven: {} }, note: 'program DETACHED (value true but not owned) -> holds last commanded false; through' },
      { input: { forward: F, tags: { Popup: true }, driven: {}, used: true }, note: 'hand Use after detach -> raised flips false->true; divert' },
      { input: { forward: F, tags: { Popup: false }, driven: {} }, note: 'not owned, no Use -> holds raised true; divert' },
    ],
  },
  {
    id: 'D',
    title: 'FPM speedTag BOUND but undriven reads 0 (stop), then commanded FPM (positive & negative)',
    covers: ['BOUND undriven speedTag reads 0 -> stop', 'commanded FPM speed', 'negative speed', 'FPM unit conversion + reportSpeed'],
    params: { fpmUnits: true, speedFpmTag: 'SpdFpm', speedFpm: 394 },
    ticks: [
      { input: { forward: F, tags: {}, driven: {} }, note: 'SpdFpm BOUND, absent -> readNumber 0 -> speed 0; sv {0,0,0}; report speedFpm 0' },
      { input: { forward: F, tags: { SpdFpm: 394 } }, note: 'commanded 394 FPM -> speed 394*FPM_MS; report speedFpm 394' },
      { input: { forward: F, tags: { SpdFpm: -100 } }, note: 'commanded -100 FPM -> negative speed; through sv {-0.508,0,0}' },
      { input: { forward: F, tags: {} }, note: 'tag dropped again -> reads 0 -> stop' },
    ],
  },
  {
    id: 'E',
    title: 'metric speedTag BOUND but undriven reads 0 (stop), then commanded m/s',
    covers: ['metric BOUND undriven speedTag reads 0', 'commanded metric speed'],
    params: { fpmUnits: false, speedTag: 'SpdMs', speed: 2 },
    ticks: [
      { input: { forward: F, tags: {}, driven: {} }, note: 'SpdMs BOUND, absent -> 0 -> speed 0; sv {0,0,0}' },
      { input: { forward: F, tags: { SpdMs: 1.5 } }, note: 'commanded 1.5 m/s -> through sv {1.5,0,0}' },
    ],
  },
  {
    id: 'F',
    title: 'non-default forward: divert surface velocity derived from ctx.forward (world frame)',
    covers: ['surface velocity direction from forward', 'divert = forward rotated +90 deg about +Y'],
    params: { raised: true, fpmUnits: false, speed: 2 },
    ticks: [
      { input: { forward: [0, 0, -1] }, note: 'raised, forward -Z -> divert {x:f.z*2=-2, z:-f.x*2=0} = {-2,0,0}' },
      { input: { forward: [0, 0, 1] }, note: 'raised, forward +Z -> divert {x:1*2=2, z:0} = {2,0,0}' },
      { input: { forward: [-1, 0, 0] }, note: 'raised, forward -X -> divert {x:0, z:-(-1)*2=2} = {0,0,2}' },
    ],
  },
  {
    id: 'G',
    title: 'through direction with non-default forward (raised=false)',
    covers: ['through surface velocity from forward'],
    params: { raised: false, fpmUnits: false, speed: 2 },
    ticks: [
      { input: { forward: [0, 0, -1] }, note: 'through forward -Z -> {x:f.x*2=0, z:f.z*2=-2} = {0,0,-2}' },
      { input: { forward: [-1, 0, 0] }, note: 'through forward -X -> {x:-2, z:0} = {-2,0,0}' },
    ],
  },
]

const res = await runDevice({
  device: 'chain-transfer',
  sourceRel: 'examples/parts/chain-transfer/behavior.ts',
  semanticsSpec: 'handoff/DRIVE_SEMANTICS.md §2.1 + §3',
  constants: { FPM_MS, RAISE },
  phases,
  makeModel,
})
process.exit(res.passed ? 0 : 1)