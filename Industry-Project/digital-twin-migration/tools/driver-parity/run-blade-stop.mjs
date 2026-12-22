// Driver parity BASELINE — blade-stop (P2 pilot 2).
// Run: node tools/driver-parity/run-blade-stop.mjs   (from the migration root)
// Semantics: handoff/DRIVE_SEMANTICS.md §2.2; source examples/parts/blade-stop/behavior.ts step() L157-173.
// Shared runner loads the REAL 引擎 runtime + drives the VERBATIM source; this file = scenario + cross-check model.

import { runDevice } from './parity-runner.mjs'

const HOUSING_TOP = -0.12
const RAISE_SECONDS = 0.15

const approach = (current, target, maxDelta) => {
  if (!Number.isFinite(current) || !Number.isFinite(target) || !Number.isFinite(maxDelta)) return current
  const s = Math.abs(maxDelta)
  const d = target - current
  if (d > s) return current + s
  if (d < -s) return current - s
  return target
}
const readTag = (tags, name) => { const v = tags[name]; return typeof v === 'number' ? v !== 0 : (v ?? false) }

function makeModel(params, { dt }) {
  let raised = null // 0 lowered .. 1 raised; seeded from active on first step
  let active = false
  let lastActive // undefined
  const restTop = params.airPressureHeight + HOUSING_TOP
  const stroke = params.raiseHeight - restTop // blade top lands exactly at raiseHeight
  return function expect(input) {
    const tags = input.tags ?? {}
    const driven = input.driven ?? {}
    const used = input.used === true
    if (params.active !== lastActive) { active = params.active; lastActive = params.active }
    if (used) active = !active
    if (driven[params.tag] !== undefined) active = readTag(tags, params.tag)
    const want = active ? 1 : 0
    if (raised === null) raised = want
    raised = approach(raised, want, dt / RAISE_SECONDS)
    // blade-stop is a STOP, not a conveyor: it never calls setSurfaceVelocity -> sv stays [0,0,0]
    return { surfaceVelocity: [0, 0, 0], joints: { raise: stroke * raised }, values: { active }, tags: {}, grips: {}, lamps: {} }
  }
}

const F = [1, 0, 0]
const hold = (n, note) => Array.from({ length: n }, () => ({ input: { forward: F }, note }))
const phases = [
  {
    id: 'A',
    title: 'default active=false: first-scan seed at 0 + Use toggle + slew up/down (dt/RAISE_SECONDS)',
    covers: ['first-scan seed', 'manual Use toggle', 'raise slew up & down', 'joints.raise=(raiseHeight-restTop)*raised', 'no surface velocity (a stop)'],
    params: {},
    ticks: [
      { input: { forward: F }, note: 't0: raised seeds 0 (active false); joints.raise 0; active false' },
      { input: { forward: F, used: true }, note: 'Use -> active true; raised slews up by dt/0.15=0.11111; raise=0.09*0.11111=0.01' },
      ...hold(10, 'hold active true; raised slews to 1; raise -> 0.09'),
      { input: { forward: F, used: true }, note: 'Use -> active false; raised slews down; raise falls' },
      ...hold(10, 'hold active false; raised slews to 0; raise -> 0'),
    ],
  },
  {
    id: 'B',
    title: 'authored active=true: first-scan seed at full raise (no spurious slew from 0)',
    covers: ['first-scan seed at authored active state'],
    params: { active: true },
    ticks: [
      { input: { forward: F }, note: 't0: raised seeds 1 -> joints.raise=0.09 immediately (default stroke 0.04-(-0.05))' },
      { input: { forward: F }, note: 'hold: raise stays 0.09' },
    ],
  },
  {
    id: 'C',
    title: 'tag ownership handoff (auto gate) + bumpless + program-detach hold + hand Use after detach',
    covers: ['tagDriven true/false', 'auto overwrites hand', 'hand press refused while owned', 'program-detach hold', 'hand Use after detach'],
    params: { tag: 'Raise', active: false },
    ticks: [
      { input: { forward: F, tags: { Raise: false }, driven: {} }, note: 'not owned -> manual active false; raise 0' },
      { input: { forward: F, tags: { Raise: true }, driven: { Raise: true } }, note: 'owned + true -> active true; slew up' },
      { input: { forward: F, tags: { Raise: true }, driven: { Raise: true }, used: true }, note: 'hand press while owned -> auto wins, active stays true' },
      { input: { forward: F, tags: { Raise: false }, driven: { Raise: true } }, note: 'program commands false -> active false; slew down' },
      { input: { forward: F, tags: { Raise: true }, driven: {} }, note: 'DETACHED (value true, not owned) -> holds last commanded false' },
      { input: { forward: F, tags: { Raise: true }, driven: {}, used: true }, note: 'hand Use after detach -> active flips false->true' },
      { input: { forward: F, tags: { Raise: false }, driven: {} }, note: 'not owned, no Use -> holds active true' },
    ],
  },
  {
    id: 'D',
    title: 'non-default raiseHeight=0.06: stroke scales (raiseHeight-restTop), seeded full on first scan',
    covers: ['raiseHeight scales stroke', 'restTop=airPressureHeight+HOUSING_TOP'],
    params: { active: true, raiseHeight: 0.06 },
    ticks: [
      { input: { forward: F }, note: 't0: stroke=0.06-(-0.05)=0.11; raised seeds 1 -> raise 0.11' },
      { input: { forward: F }, note: 'hold: raise 0.11' },
    ],
  },
  {
    id: 'E',
    title: 'non-default airPressureHeight=0.10: shifts REST (restTop=-0.02), stroke=0.06 at default raiseHeight',
    covers: ['airPressureHeight shifts rest position not stroke concept', 'restTop recompute'],
    params: { active: true, airPressureHeight: 0.1 },
    ticks: [
      { input: { forward: F }, note: 't0: restTop=0.10-0.12=-0.02; stroke=0.04-(-0.02)=0.06; raise 0.06' },
      { input: { forward: F }, note: 'hold: raise 0.06' },
    ],
  },
]

const res = await runDevice({
  device: 'blade-stop',
  sourceRel: 'examples/parts/blade-stop/behavior.ts',
  semanticsSpec: 'handoff/DRIVE_SEMANTICS.md §2.2 + §3',
  constants: { HOUSING_TOP, RAISE_SECONDS },
  phases,
  makeModel,
})
process.exit(res.passed ? 0 : 1)