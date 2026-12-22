// Driver parity BASELINE — turntable-conveyor (P2 pilot 3, the complex one).
// Run: node tools/driver-parity/run-turntable-conveyor.mjs   (from the migration root)
// Semantics: handoff/DRIVE_SEMANTICS.md §2.3; source examples/parts/turntable-conveyor/behavior.ts step() L285-345.
// Shared runner loads the REAL 引擎 runtime + drives the VERBATIM source; this file = scenario + cross-check model.
// The model is a faithful re-derivation of the carry phase machine + trapezoidal ramp; it VALIDATES the record
// (real runtime output), it never drives it. Any mismatch is investigated, never forced.

import { runDevice } from './parity-runner.mjs'

const FPM_MS = 0.00508
const D2R = Math.PI / 180
const RAMP_S = 0.5
const SAFE_STOP_S = 0.3
const wrap180 = (a) => { let r = a % 360; if (r > 180) r -= 360; else if (r <= -180) r += 360; return r }

const readNumber = (tags, name) => { const v = tags[name]; return typeof v === 'number' ? v : v === true ? 1 : 0 }
const readTag = (tags, name) => { const v = tags[name]; return typeof v === 'number' ? v !== 0 : (v ?? false) }

function makeModel(params, { dt }) {
  let angle = 0 // deg, wrapped (-180,180]
  let seeded = false
  let carry = 0 // 0 idle . 1 arming . 2 carrying . 3 arrived
  let rate = 0 // deg/s
  return function expect(input) {
    const tags = input.tags ?? {}
    const driven = input.driven ?? {}
    const f = input.forward ?? [1, 0, 0]
    const pos = input.position ?? [0, 0, 0]
    const outTags = {}
    const enabled = !(driven[params.enableTag] !== undefined) || readTag(tags, params.enableTag) === true
    const bound = params.angleTag
    let target
    if (bound) {
      if (!seeded) outTags[bound] = params.deckAngleDeg // first-scan seed-write (writeNumber)
      target = seeded ? readNumber(tags, bound) : params.deckAngleDeg
    } else {
      target = params.deckAngleDeg
    }
    seeded = true
    const topRate = params.rotationSpeedDeg
    const accel = topRate / RAMP_S
    const d = wrap180(target - angle)
    const pending = Math.abs(d) > 1e-6
    if (carry === 3) { carry = 0; rate = 0 }
    else if (carry === 0 && pending && enabled) carry = 1
    else if (carry === 1) carry = 2
    if (carry === 2) {
      const remaining = Math.abs(d)
      const brakeIn = (rate * rate) / (2 * accel)
      if (!enabled) rate = Math.max(0, rate - (topRate / SAFE_STOP_S) * dt)
      else rate = remaining <= brakeIn ? Math.max(0, rate - accel * dt) : Math.min(topRate, rate + accel * dt)
      const stepNow = rate * dt
      if (remaining <= stepNow || remaining <= 1e-6) { angle = wrap180(angle + d); carry = 3; rate = 0 }
      else angle = wrap180(angle + Math.sign(d) * stepNow)
    }
    const settled = !pending || carry === 3
    const grips = { deck: carry !== 0 }
    const joints = { rotate: angle * D2R }
    const fpm = params.fpmUnits === true
    const setpointTag = fpm ? params.speedFpmTag : params.speedTag
    const speed = (setpointTag ? readNumber(tags, setpointTag) : fpm ? params.speedFpm : params.speed) * (fpm ? FPM_MS : 1)
    const values = { speed, deckAngleDeg: target, rollerSpeed: settled ? speed : 0 }
    if (fpm) values.speedFpm = Math.round(speed / FPM_MS)
    let surfaceVelocity, arc
    if (settled) {
      const c = Math.cos(angle * D2R), s = Math.sin(angle * D2R)
      surfaceVelocity = [(f[0] * c + f[2] * s) * speed, 0, (f[2] * c - f[0] * s) * speed]
      arc = null // setArcSurfaceVelocity not called -> JSON drops it
    } else {
      surfaceVelocity = [0, 0, 0] // lane linear velocity held at 0 while slewing
      arc = { cx: pos[0], cz: pos[2], omega: Math.sign(d) * rate * D2R }
    }
    if (params.doneTag) outTags[params.doneTag] = settled
    return { surfaceVelocity, arc, joints, grips, values, tags: outTags, lamps: {} }
  }
}

const F = [1, 0, 0]
const rep = (n, input, note) => Array.from({ length: n }, () => ({ input, note }))
const phases = [
  {
    id: 'A',
    title: 'manual 0->30 deg: carry 0->1->2->3->0, trapezoidal ramp (accel/brake/land snap), settled sv + rollerSpeed + doneTag + grip release',
    covers: ['carry phase machine', 'trapezoidal ramp accel=topRate/RAMP_S', 'brakeIn=rate^2/2a', 'landing snap', 'settled surface velocity along rotated forward', 'rollerSpeed=settled?speed:0', 'doneTag handshake', 'grips.deck=carry!==0', 'grip release one tick after landing'],
    params: { deckAngleDeg: 30, doneTag: 'Done', speed: 1, fpmUnits: false },
    ticks: [
      { input: { forward: F }, note: 't0: target 30, d 30 pending, carry 0->1 (arming, still), grips.deck true, rotate 0, arc omega 0, Done false' },
      ...rep(139, { forward: F }, 'slew: carry 2 ramp up/cruise/brake, land snap to 30 (carry 3), next tick carry 0 release; settled sv {cos30,0,-sin30}'),
    ],
  },
  {
    id: 'B',
    title: 'shortest-path wrap: 0 -> -10 deg (negative direction), wrap180 + sign(d) arc omega',
    covers: ['wrap180 shortest path', 'negative slew direction', 'arc omega sign'],
    params: { deckAngleDeg: -10, doneTag: 'Done', speed: 1, fpmUnits: false },
    ticks: rep(70, { forward: F }, 'slew negative to -10, land, settle; sv {cos(-10),0,-sin(-10)}'),
  },
  {
    id: 'C',
    title: 'angleTag first-scan seed-write (authored 15) + target precedence (PLC owns tag after seed)',
    covers: ['first-scan seed-write angleTag=authored', 'target=deckAngleDeg on first scan', 'target=readNumber(angleTag) after seed', 'seed not hardcoded 0'],
    params: { angleTag: 'Ang', deckAngleDeg: 15, doneTag: 'Done', speed: 1, fpmUnits: false },
    ticks: [
      { input: { forward: F, tags: {} }, note: 't0: seed-write Ang=15 (authored), target 15; tags{Ang:15,Done:false}; begins move' },
      ...rep(99, { forward: F, tags: { Ang: 15 } }, 'PLC holds Ang=15 -> target readNumber=15; slew to 15, settle; tags{Done:true} (no more seed)'),
    ],
  },
  {
    id: 'D',
    title: 'enableTag dropped mid-turn (driven): brake at topRate/SAFE_STOP_S, hold grip, finish on re-enable',
    covers: ['enable safety stop', 'brake rate topRate/SAFE_STOP_S', 'hold grip while disabled', 'resume + finish on re-enable', 'onlyWhenDriven owned'],
    params: { enableTag: 'En', deckAngleDeg: 30, doneTag: 'Done', speed: 1, fpmUnits: false },
    ticks: [
      ...rep(20, { forward: F, tags: { En: true }, driven: { En: true } }, 'enabled: normal ramp toward 30'),
      ...rep(20, { forward: F, tags: { En: false }, driven: { En: true } }, 'enable DROPPED: brake hard, hold position + grip, Done false'),
      ...rep(120, { forward: F, tags: { En: true }, driven: { En: true } }, 're-enabled: finish turn to 30, settle, Done true'),
    ],
  },
  {
    id: 'E',
    title: 'enableTag typed but NOT driven (onlyWhenDriven): always enabled, move completes despite En=false',
    covers: ['onlyWhenDriven: merely-typed tag does not hold', 'enabled=!tagDriven||readTag'],
    params: { enableTag: 'En', deckAngleDeg: 20, doneTag: 'Done', speed: 1, fpmUnits: false },
    ticks: rep(100, { forward: F, tags: { En: false }, driven: {} }, 'En typed false but not driven -> enabled true; slew to 20, settle'),
  },
  {
    id: 'F',
    title: 'settled + FPM speedTag BOUND undriven reads 0, then commanded FPM (positive & negative)',
    covers: ['BOUND undriven speedTag reads 0', 'FPM conversion', 'settled sv + rollerSpeed follow speed', 'negative speed'],
    params: { fpmUnits: true, speedFpmTag: 'Spd', deckAngleDeg: 0, doneTag: 'Done' },
    ticks: [
      { input: { forward: F, tags: {} }, note: 't0 settled angle 0; Spd absent -> speed 0; sv {0,0,0}; rollerSpeed 0; speedFpm 0; Done true' },
      { input: { forward: F, tags: { Spd: 197 } }, note: '197 FPM -> speed 1.00076; sv {1.00076,0,0}; rollerSpeed 1.00076; speedFpm 197' },
      { input: { forward: F, tags: { Spd: -50 } }, note: '-50 FPM -> speed -0.254; sv {-0.254,0,0}' },
    ],
  },
  {
    id: 'G',
    title: 'settled surface velocity with non-default forward (deckAngleDeg=0)',
    covers: ['settled sv direction from ctx.forward'],
    params: { deckAngleDeg: 0, speed: 1, fpmUnits: false, doneTag: 'Done' },
    ticks: [
      { input: { forward: [0, 0, -1] }, note: 'settled angle 0, forward -Z -> sv {0,0,-1}' },
      { input: { forward: [-1, 0, 0] }, note: 'settled angle 0, forward -X -> sv {-1,0,0}' },
    ],
  },
]

const res = await runDevice({
  device: 'turntable-conveyor',
  sourceRel: 'examples/parts/turntable-conveyor/behavior.ts',
  semanticsSpec: 'handoff/DRIVE_SEMANTICS.md §2.3 + §3',
  constants: { FPM_MS, D2R, RAMP_S, SAFE_STOP_S },
  phases,
  makeModel,
})
process.exit(res.passed ? 0 : 1)