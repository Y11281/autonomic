// 数字孪生模拟驱动引擎 —— 原 引擎 工程 examples/parts/<pkg>/behavior.ts 的独立复刻。
// schema: digital-twin/sim-state@1
//
// 这份引擎是"接口"与"页面"共用的同一份判定：server（serve.mjs 的 /api/*）与浏览器跑同一固定步长，
// 因此接口读到的数值就是页面看到的位姿，不存在两套状态。
//
// 复刻纪律（与原项目行为脚本逐条对齐）：
//   1. 关节只通过 ctx.joint(name, value) 写；prismatic = 沿 joint.axis 的米数，revolute = 弧度。
//   2. ctx.tagDriven(tag) 为真（PLC 程序写过该 tag）时，设备必须用 tag 值覆盖手动 latch —— auto 覆盖手动，
//      bumpless transfer；程序脱离后保持最后状态，不自行回零。
//   3. 设备状态机相位（phase）如实上报，供大屏显示"运行状态"，不得只用 UI 数字冒充。
//   4. 双关：真实 PLC / 协议地址 / 在线遥测一律不在这里伪造，writer='plc' 只表示"本地模拟程序写过"。
//
// 本文件不 import 任何模块：serve.mjs 可直接以 .ts 导入（Node 类型剥离），vite 可直接打包。

export type Vec3 = [number, number, number];
export type TagWriter = 'plc' | 'manual' | 'device' | 'none';
export type TagValue = boolean | number;
export type LampValue = boolean | number;
export type Phase = string;

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;
export const TAU = Math.PI * 2;
/** 英尺/分钟 → 米/秒 */
export const FPM_MS = 0.00508;
/** 固定步长：原项目 sim 的物理步，行为脚本按它积分。 */
export const FIXED_DT = 1 / 60;

export function clamp(v: number, lo: number, hi: number) {
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  return Math.min(b, Math.max(a, v));
}
export function wrapPi(a: number) {
  const t = ((a + Math.PI) % TAU + TAU) % TAU;
  return t - Math.PI;
}
export function wrap180(a: number) {
  const t = ((a + 180) % 360 + 360) % 360;
  return t - 180;
}
/** 从 a 转到 b 需要的带符号最短转角（与原项目 `angDiff = atan2(sin(b-a), cos(b-a))` 同号）。 */
export function angDiff(a: number, b: number) {
  return wrapPi(b - a);
}
export function approach(cur: number, target: number, maxStep: number) {
  const step = Math.max(0, Math.abs(maxStep));
  const d = target - cur;
  if (Math.abs(d) <= step) return target;
  return cur + Math.sign(d) * step;
}
export function round6(v: number) {
  return Math.round(v * 1e6) / 1e6;
}
export function num(v: unknown, fallback: number) {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : NaN;
  return Number.isFinite(n) ? n : fallback;
}
export function bool(v: unknown, fallback: boolean) {
  return typeof v === 'boolean' ? v : fallback;
}
export function str(v: unknown, fallback = '') {
  return typeof v === 'string' ? v : fallback;
}
export function rows(v: unknown): unknown[][] {
  return Array.isArray(v) ? (v as unknown[][]).filter((r) => Array.isArray(r)) : [];
}
export function numbers(v: unknown): number[] {
  return Array.isArray(v) ? (v as unknown[]).map((x) => num(x, 0)) : [];
}
/** 最短角路径：落到离 from 最近的那个等价角（mod 360°）。 */
export function shortestPath(from: number, to: number) {
  let diff = ((to - from + 180) % 360) - 180;
  if (diff < -180) diff += 360;
  return from + diff;
}

export interface TagRecord {
  value: TagValue;
  writer: TagWriter;
  writes: number;
  changedAt: number;
  lastBy: string;
}

/** 所有设备共享的 tag 内存区。tag 名是现场地址占位符，本层不绑定任何协议。 */
export class TagBus {
  private map = new Map<string, TagRecord>();
  clock = 0;

  /** 当前 tag 数量（面板 KPI 与接口共用，避免为了计数而复制整张表）。 */
  get size() {
    return this.map.size;
  }
  has(tag: string) {
    return !!tag && this.map.has(tag);
  }
  record(tag: string) {
    return this.map.get(tag) ?? null;
  }
  read(tag: string): TagValue {
    return this.map.get(tag)?.value ?? false;
  }
  readBool(tag: string) {
    const v = this.read(tag);
    return typeof v === 'boolean' ? v : v !== 0;
  }
  readNumber(tag: string) {
    const v = this.read(tag);
    return typeof v === 'number' ? v : v === true ? 1 : 0;
  }
  /** 只有 PLC 程序写过的 tag 才算"程序驱动"。设备反馈与 API 手写都不算。 */
  driven(tag: string) {
    return !!tag && this.map.get(tag)?.writer === 'plc';
  }
  write(tag: string, value: TagValue, writer: TagWriter, by: string) {
    if (!tag) return;
    const prev = this.map.get(tag);
    if (!prev) {
      this.map.set(tag, { value, writer, writes: 1, changedAt: this.clock, lastBy: by });
      return;
    }
    prev.value = value;
    prev.writer = writer;
    prev.writes += 1;
    prev.changedAt = this.clock;
    prev.lastBy = by;
  }
  entries() {
    const out: { tag: string; value: TagValue; writer: TagWriter; writes: number; changedAt: number; lastBy: string }[] = [];
    for (const tag of [...this.map.keys()].sort()) {
      const r = this.map.get(tag)!;
      out.push({ tag, value: r.value, writer: r.writer, writes: r.writes, changedAt: round6(r.changedAt), lastBy: r.lastBy });
    }
    return out;
  }
  snapshot() {
    const out: Record<string, TagValue> = {};
    for (const tag of [...this.map.keys()].sort()) out[tag] = this.map.get(tag)!.value;
    return out;
  }
  reset() {
    this.map.clear();
  }
}

export interface SurfaceState {
  mode: 'linear' | 'arc' | 'stopped';
  speed: number;
  velocity: Vec3;
  arc?: { center: { x: number; z: number }; omega: number };
  /** 逐段速度（flex 的分区），仅供接口展示。 */
  segments?: number[];
}

export interface JointState {
  name: string;
  link: string;
  type: string;
  axis: Vec3;
  min: number;
  max: number;
  value: number;
  clamped: boolean;
  moving?: boolean;
  atLimit?: boolean;
  /** 运行时是否真的把这个关节的值报上来过。未上报时 value 只是占位 0，不是「关节在 0 位」。 */
  reported?: boolean;
}

export interface LoadState {
  id: number;
  /** 沿设备 forward 的归一化位置 0..1 */
  s: number;
  speed: number;
}

export interface DeviceRuntime {
  instanceId: string;
  deviceKey: string;
  packageId: string;
  modelKey: string;
  name: string;
  kind: string;
  params: Record<string, unknown>;
  position: Vec3;
  yaw: number;
  length: number;
  joints: JointState[];
  state: Record<string, unknown>;
  phase: Phase;
  phaseLabel: string;
  busy: boolean;
  lamps: Record<string, LampValue>;
  /** 工位/区域计数（原项目 ctx.zone）：station / bay / seat / zone0 … */
  zones: Record<string, number>;
  /** 手动关节覆盖（调试用），优先级高于行为写入，直到清除或重置。 */
  overrides: Map<string, number>;
  grips: Record<string, boolean>;
  /** 上报字段：数值/布尔/字符串（相位、作业名）。 */
  reports: Record<string, TagValue | string>;
  surface: SurfaceState;
  loads: LoadState[];
  /** 整机位姿（AGV 等）：世界坐标 + 偏航；静态设备等于初始摆位。 */
  pose: { position: Vec3; yaw: number };
  basePose: { position: Vec3; yaw: number };
  usePulse: boolean;
  usedCount: number;
  edges: Map<string, boolean>;
  notes: string[];
  /** 设备级急停/使能拦截说明（enableTag 掉电时置位）。 */
  hold: string;
  /** 相位来源：设备自己上报的（reported），还是适配器按"本步有无位移"派生的（derived）。 */
  phaseSource?: 'reported' | 'derived';
  /** 该设备本帧的输送/状态值是否来自协议环解码确认（环启用时才有意义）。 */
  protocolConfirmed?: boolean;
}

export interface Sense {
  hit: boolean;
}

export interface StepContext {
  runtime: DeviceRuntime;
  bus: TagBus;
  dt: number;
  clock: number;
  params: Record<string, unknown>;
  position: Vec3;
  forward: Vec3;
  /** 关节写入：prismatic 米 / revolute 弧度。超界由引擎夹紧并记 clamped。 */
  joint(name: string, value: number): void;
  setJoint(name: string, value: number): void;
  /** 上报字段：数值/布尔，或字符串型状态（相位、作业名）。world.context 按数值分支取 round6。 */
  report(field: string, value: TagValue | string): void;
  readTag(tag: string): TagValue;
  readBool(tag: string): boolean;
  readNumber(tag: string): number;
  tagDriven(tag: string): boolean;
  rising(tag: string): boolean;
  falling(tag: string): boolean;
  writeTag(tag: string, value: TagValue): void;
  writeNumber(tag: string, value: number): void;
  approach(cur: number, target: number, maxStep: number): number;
  used(): boolean;
  lamp(name: string, value: LampValue): void;
  grip(name: string, value: boolean): void;
  zone(name: string): number;
  setZone(name: string, count: number): void;
  sense(name: string): Sense;
  surfaceLinear(v: Vec3): void;
  surfaceArc(center: { x: number; z: number }, omega: number): void;
  surfaceStop(): void;
  setSurfaceSpeed(v: number | number[]): void;
  /** AGV 等整机运动：fwd 米/秒，turn 弧度/秒。 */
  drive(fwd: number, turn: number): void;
  setPhase(phase: string, label?: string): void;
  setBusy(busy: boolean): void;
  note(text: string): void;
}

export interface Behavior {
  kind: string;
  init(params: Record<string, unknown>): Record<string, unknown>;
  step(ctx: StepContext): void;
  /** 该设备"一个件通过"的典型秒数（货物循环模型用）。 */
  transit?(params: Record<string, unknown>): number;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. chain-transfer（pt_151 Layer former / pt_179 Pallet transfer）
//    抬起后输送面转向 −Z（链条侧向输出）；未抬起沿 forward。lift 0..0.095，raiseTime 限速。
// ─────────────────────────────────────────────────────────────────────────────
const CT_RAISE = 0.095;

export const chainTransfer: Behavior = {
  kind: 'chain-transfer',
  init: (p) => ({
    raised: bool(p.raised, false),
    lift: bool(p.raised, false) ? CT_RAISE : 0,
  }),
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as { raised: boolean; lift: number };
    const raiseTime = Math.max(0.01, num(p.raiseTime, 0.15));
    if (typeof p.raised === 'boolean' && p.raised !== st.raised) st.raised = p.raised;
    if (ctx.used()) st.raised = !st.raised;
    const popupTag = str(p.popupTag);
    if (ctx.tagDriven(popupTag)) st.raised = ctx.readBool(popupTag);
    st.lift = ctx.approach(st.lift, st.raised ? CT_RAISE : 0, (CT_RAISE / raiseTime) * ctx.dt);
    ctx.joint('lift', st.lift);
    ctx.report('raised', st.raised);
    const fpm = p.fpmUnits === true;
    const setpointTag = fpm ? str(p.speedFpmTag) : str(p.speedTag);
    const raw = setpointTag ? ctx.readNumber(setpointTag) : fpm ? num(p.speedFpm, 394) : num(p.speed, 1);
    const speed = setpointTag ? raw * (fpm ? FPM_MS : 1) : raw;
    ctx.report('speed', Number(speed.toFixed(4)));
    const f = ctx.forward;
    if (st.raised) ctx.surfaceLinear([f[2] * speed, 0, -f[0] * speed]);
    else ctx.surfaceLinear([f[0] * speed, 0, f[2] * speed]);
    ctx.setPhase(st.raised ? 'diverting' : 'through', st.raised ? '侧向输出' : '直行');
    ctx.setBusy(Math.abs(st.lift - (st.raised ? CT_RAISE : 0)) > 1e-4);
  },
  transit: (p) => Math.max(0.6, num(p.laneLength, 1.35) / Math.max(0.05, Math.abs(num(p.speed, 1)))),
};

// ─────────────────────────────────────────────────────────────────────────────
// 2. diverter（pt_145 Turning plow）
// ─────────────────────────────────────────────────────────────────────────────
export const diverter: Behavior = {
  kind: 'diverter',
  init: (p) => ({ diverted: bool(p.diverted, false), progress: bool(p.diverted, false) ? 1 : 0 }),
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as { diverted: boolean; progress: number };
    if (typeof p.diverted === 'boolean' && p.diverted !== st.diverted) st.diverted = p.diverted;
    if (ctx.used()) st.diverted = !st.diverted;
    const tag = str(p.tag);
    if (ctx.tagDriven(tag)) st.diverted = ctx.readBool(tag);
    st.progress = ctx.approach(st.progress, st.diverted ? 1 : 0, ctx.dt / Math.max(0.01, num(p.divertTime, 0.25)));
    ctx.joint('ext3', num(p.divertDistance, 0.75) * st.progress);
    const home = st.progress <= 1e-4;
    ctx.lamp('green', home);
    ctx.lamp('red', !home);
    ctx.report('diverted', st.diverted);
    ctx.setPhase(home ? 'home' : st.diverted ? 'diverting' : 'returning', home ? '直通位' : st.diverted ? '分流中' : '回位中');
    ctx.setBusy(Math.abs(st.progress - (st.diverted ? 1 : 0)) > 1e-4);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 3. blade-stop（pt_150 Row stop）
// ─────────────────────────────────────────────────────────────────────────────
const BS_RAISE_SECONDS = 0.15;
const BS_HOUSING_TOP = -0.12;

export const bladeStop: Behavior = {
  kind: 'blade-stop',
  init: (p) => ({ active: bool(p.active, false), raised: bool(p.active, false) ? 1 : 0 }),
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as { active: boolean; raised: number };
    if (typeof p.active === 'boolean' && p.active !== st.active) st.active = p.active;
    if (ctx.used()) st.active = !st.active;
    const tag = str(p.tag);
    if (ctx.tagDriven(tag)) st.active = ctx.readBool(tag);
    st.raised = ctx.approach(st.raised, st.active ? 1 : 0, ctx.dt / BS_RAISE_SECONDS);
    const restTop = num(p.airPressureHeight, 0.07) + BS_HOUSING_TOP;
    ctx.joint('raise', (num(p.raiseHeight, 0.04) - restTop) * st.raised);
    ctx.report('active', st.active);
    ctx.setPhase(st.raised >= 0.999 ? 'raised' : st.raised <= 1e-3 ? 'lowered' : 'moving', st.raised >= 0.999 ? '阻挡位' : st.raised <= 1e-3 ? '放行位' : '动作中');
    ctx.setBusy(st.raised > 1e-3 && st.raised < 0.999);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 4. safety-gate（pt_192 Cell gate）
// ─────────────────────────────────────────────────────────────────────────────
export const safetyGate: Behavior = {
  kind: 'safety-gate',
  init: (p) => ({ flip: false, angle: bool(p.open, false) ? num(p.openAngle, -110) * D2R : 0 }),
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as { flip: boolean; angle: number };
    if (ctx.used()) st.flip = !st.flip;
    const tag = str(p.tag);
    const normallyClosed = bool(p.normallyClosed, true);
    const watched = !!tag && ctx.tagDriven(tag);
    const open = watched ? ctx.readBool(tag) !== normallyClosed : bool(p.open, false) !== st.flip;
    const target = open ? num(p.openAngle, -110) * D2R : 0;
    st.angle = ctx.approach(st.angle, target, num(p.openSpeed, 180) * D2R * ctx.dt);
    ctx.joint('swing', st.angle);
    ctx.report('open', open);
    if (tag) ctx.writeTag(tag, open !== normallyClosed);
    ctx.setPhase(open ? 'open' : 'closed', open ? '已开启' : '已关闭');
    ctx.setBusy(Math.abs(st.angle - target) > 1e-4);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 5. turntable-conveyor（pt_209 Outfeed turntable）
// ─────────────────────────────────────────────────────────────────────────────
const TT_RAMP_S = 0.5;
const TT_SAFE_STOP_S = 0.3;

export const turntable: Behavior = {
  kind: 'turntable-conveyor',
  init: (p) => ({ angle: wrap180(num(p.deckAngleDeg, 0)), seeded: false, carry: 0, rate: 0 }),
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as { angle: number; seeded: boolean; carry: number; rate: number };
    const enableTag = str(p.enableTag);
    const angleTag = str(p.angleTag);
    const doneTag = str(p.doneTag);
    const enabled = !ctx.tagDriven(enableTag) || ctx.readBool(enableTag) === true;
    if (angleTag && !st.seeded && ctx.tagDriven(angleTag)) {
      ctx.writeNumber(angleTag, num(p.deckAngleDeg, 0));
      st.seeded = true;
    }
    const target = angleTag && ctx.tagDriven(angleTag) ? ctx.readNumber(angleTag) : num(p.deckAngleDeg, 0);
    const topRate = Math.max(1, num(p.rotationSpeedDeg, 20));
    const accel = topRate / TT_RAMP_S;
    const d = wrap180(target - st.angle);
    const pending = Math.abs(d) > 1e-6;
    if (st.carry === 3) {
      if (st.rate === 0) st.carry = 0;
    } else if (st.carry === 0 && pending && enabled) st.carry = 1;
    else if (st.carry === 1) st.carry = 2;
    if (st.carry === 2) {
      const remaining = Math.abs(d);
      const brakeIn = (st.rate * st.rate) / (2 * accel);
      if (!enabled) st.rate = Math.max(0, st.rate - (topRate / TT_SAFE_STOP_S) * ctx.dt);
      else if (remaining <= brakeIn) st.rate = Math.max(0, st.rate - accel * ctx.dt);
      else st.rate = Math.min(topRate, st.rate + accel * ctx.dt);
      const stepNow = st.rate * ctx.dt;
      if (remaining <= stepNow || remaining <= 1e-6) {
        st.angle = wrap180(st.angle + d);
        st.carry = 3;
        st.rate = 0;
      } else {
        st.angle = wrap180(st.angle + Math.sign(d) * stepNow);
      }
    }
    const settled = !pending || st.carry === 3;
    ctx.grip('deck', st.carry !== 0);
    ctx.joint('rotate', st.angle * D2R);
    const speed = num(p.speed, 1);
    const f = ctx.forward;
    if (settled) {
      const c = Math.cos(st.angle * D2R);
      const s = Math.sin(st.angle * D2R);
      ctx.surfaceLinear([(f[0] * c + f[2] * s) * speed, 0, (f[2] * c - f[0] * s) * speed]);
    } else {
      ctx.surfaceArc({ x: ctx.position[0], z: ctx.position[2] }, Math.sign(d) * st.rate * D2R);
    }
    ctx.report('speed', settled ? speed : 0);
    ctx.report('deckAngleDeg', Number(st.angle.toFixed(3)));
    ctx.report('rollerSpeed', settled ? speed : 0);
    if (doneTag) ctx.writeTag(doneTag, settled);
    ctx.setPhase(settled ? 'settled' : 'rotating', settled ? '定位完成' : '旋转中');
    ctx.setBusy(!settled);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 6. stretch-wrapper（pt_208 Stretch wrapper）
// ─────────────────────────────────────────────────────────────────────────────
const SW_WEB = 0.5;
const SW_RAMP = 1.2;
const SW_SAFE_STOP = 0.4;
const SW_AUTO_SETTLE = 1.0;
const SW_MAX_LIFT = 1.5;

export const stretchWrapper: Behavior = {
  kind: 'stretch-wrapper',
  init: () => ({
    phase: 'idle', pending: false, angle: 0, omega: 0, lift: 0,
    turnLeft: 0, turned: 0, clearFor: 0, settle: 0, wrappedHere: false, blink: 0,
  }),
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as Record<string, any>;
    const startTag = str(p.startTag);
    const enableTag = str(p.enableTag);
    const busyTag = str(p.busyTag);
    const doneTag = str(p.doneTag);
    const inPosTag = str(p.inPositionTag);
    const enabled = !ctx.tagDriven(enableTag) || ctx.readBool(enableTag) === true;
    const loaded = ctx.zone('station') > 0;
    st.settle = loaded && st.phase === 'idle' ? st.settle + ctx.dt : 0;

    if (ctx.tagDriven(startTag)) {
      if (ctx.rising(startTag)) st.pending = true;
    } else if (ctx.used()) {
      st.pending = true;
    } else if (p.autoWrap === true && st.settle >= SW_AUTO_SETTLE && loaded) {
      st.pending = true;
    }
    if (st.phase === 'idle' && st.pending) {
      st.pending = false;
      if (loaded && enabled) {
        st.phase = 'base';
        st.turnLeft = num(p.baseTurns, 1.5) * TAU;
        st.turned = 0;
        st.clearFor = 0;
      }
    }
    const rpm = Math.max(1, num(p.rpm, 18));
    const wMax = (rpm * TAU) / 60;
    const accel = wMax / SW_RAMP;
    const up = Math.max(0.01, num(p.liftSpeed, 0.15));
    let omega = num(st.omega, 0);
    if (!enabled) omega = Math.max(0, omega - (wMax / SW_SAFE_STOP) * ctx.dt);
    const wrapping = st.phase === 'base' || st.phase === 'climb' || st.phase === 'top';
    if (st.phase === 'park') {
      const rem = (((TAU - num(st.angle, 0)) % TAU) + TAU) % TAU;
      const stopping = (omega * omega) / (2 * accel);
      omega = rem <= stopping + 1e-6 ? Math.sqrt(Math.max(0, 2 * accel * rem)) : Math.min(wMax, omega + accel * ctx.dt);
      st.omega = omega;
      const stepNow = omega * ctx.dt;
      if (rem < 1e-3 || stepNow >= rem) {
        st.angle = 0;
        st.omega = 0;
        st.phase = 'idle';
        st.wrappedHere = true;
        st.turnLeft = 0;
        st.lift = 0;
        ctx.note('缠绕完成：工位已下料');
      } else {
        st.angle = num(st.angle, 0) + stepNow;
      }
    } else if (wrapping && enabled) {
      const step = Math.min(wMax, omega + accel * ctx.dt);
      st.omega = step;
      st.angle = num(st.angle, 0) + step * ctx.dt;
      st.turnLeft = num(st.turnLeft, 0) - step * ctx.dt;
      st.turned = num(st.turned, 0) + step * ctx.dt;
      if (st.phase === 'base') {
        st.lift = ctx.approach(num(st.lift, 0), 0, 2 * up * ctx.dt);
        if (num(st.turnLeft, 0) <= 0 && num(st.lift, 0) === 0) { st.phase = 'climb'; st.clearFor = 0; }
      } else if (st.phase === 'climb') {
        if (ctx.sense('eye').hit) st.lift = Math.min(SW_MAX_LIFT, num(st.lift, 0) + ((step * ctx.dt) / TAU) * SW_WEB * (1 - clamp(num(p.overlap, 60) / 100, 0, 0.95)));
        st.clearFor = num(st.clearFor, 0) + step * ctx.dt;
        if (st.clearFor >= TAU / 2 || num(st.lift, 0) >= SW_MAX_LIFT) { st.phase = 'top'; st.turnLeft = num(p.topTurns, 1.5) * TAU; }
      } else if (num(st.turnLeft, 0) <= 0) {
        st.phase = 'descend';
      }
    } else if (st.phase === 'descend' && enabled) {
      st.lift = ctx.approach(num(st.lift, 0), 0, up * ctx.dt);
      if (num(st.lift, 0) === 0) st.phase = 'park';
    }
    ctx.joint('arm', num(st.angle, 0));
    ctx.joint('lift', num(st.lift, 0));
    const busy = st.pending === true || st.phase !== 'idle';
    st.blink = (num(st.blink, 0) + ctx.dt) % 1;
    ctx.lamp('beacon', busy && st.blink < 0.5);
    ctx.report('phase', st.phase as string);
    ctx.report('turns', Number((num(st.turned, 0) / TAU).toFixed(2)));
    ctx.report('lift', Number(num(st.lift, 0).toFixed(3)));
    if (busyTag) ctx.writeTag(busyTag, busy);
    if (doneTag) ctx.writeTag(doneTag, st.phase === 'idle' && st.wrappedHere === true && loaded);
    if (inPosTag) ctx.writeTag(inPosTag, loaded);
    ctx.setPhase(st.phase as string, phaseLabel('stretch-wrapper', st.phase as string));
    ctx.setBusy(busy);
    if (!enabled) ctx.note('使能断开：循环保持原位');
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 7. pallet-dispenser（pt_206 Pallet dispenser）
// ─────────────────────────────────────────────────────────────────────────────
const PD_PITCH = 0.135;
const PD_HOLD = 0.25;
const PD_STROKE = 0.23;
const PD_SET_GAP = 0.012;
const PD_CLEAR = 0.01;
const PD_DWELL = 0.15;
const PD_AUTO_WAIT = 1.5;

export const palletDispenser: Behavior = {
  kind: 'pallet-dispenser',
  init: (p) => {
    const cap = Math.max(1, Math.min(10, Math.round(num(p.capacity, 10))));
    const stock = Math.max(0, Math.min(cap, Math.round(num(p.stock, 0))));
    return {
      phase: stock > 0 ? 'idle' : 'idle',
      pending: false,
      lift: stock > 0 ? PD_HOLD : 0,
      fork: stock > 0 ? 0 : PD_STROKE,
      bottom: cap - stock,
      dispensed: 0,
      wait: 0,
      setAt: 0,
      bayClearFor: 0,
      blink: 0,
    };
  },
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as Record<string, any>;
    const cap = Math.max(1, Math.min(10, Math.round(num(p.capacity, 10))));
    const enableTag = str(p.enableTag);
    const dispenseTag = str(p.dispenseTag);
    const busyTag = str(p.busyTag);
    const bayTag = str(p.bayTag);
    const levelTag = str(p.levelTag);
    const countTag = str(p.countTag);
    const enabled = !ctx.tagDriven(enableTag) || ctx.readBool(enableTag) === true;
    const driven = ctx.tagDriven(dispenseTag);
    const bayClear = ctx.zone('bay') === 0;
    const left = Math.max(0, cap - st.bottom);

    if (driven) {
      if (ctx.rising(dispenseTag)) st.pending = true;
    } else {
      if (ctx.used()) st.pending = true;
      st.bayClearFor = bayClear && st.phase === 'idle' ? st.bayClearFor + ctx.dt : 0;
      if (p.autoFeed === true && st.bayClearFor >= PD_AUTO_WAIT && left > 0) st.pending = true;
    }
    if (!enabled) st.pending = false;

    const v = enabled ? Math.max(0.01, num(p.liftSpeed, 0.15)) * ctx.dt : 0;
    const fv = enabled ? (PD_STROKE / Math.max(0.05, num(p.forkTime, 0.6))) * ctx.dt : 0;

    if (!enabled) {
      // 安全停止：循环保留位置，堆垛仍被夹持。
    } else if (st.wait > 0) {
      st.wait -= ctx.dt;
    } else if (st.phase === 'idle') {
      if (st.pending && cap - st.bottom > 0 && bayClear) { st.pending = false; st.phase = 'lower'; }
    } else if (st.phase === 'lower') {
      st.lift = ctx.approach(st.lift, PD_SET_GAP, v);
      if (st.lift === PD_SET_GAP) {
        st.setAt = st.lift;
        st.bottom += 1;
        st.dispensed += 1;
        st.phase = 'release';
        st.wait = PD_DWELL;
        ctx.note('第 ' + st.dispensed + ' 个托盘落到输送面');
      }
    } else if (st.phase === 'release') {
      st.fork = ctx.approach(st.fork, PD_STROKE, fv);
      if (st.fork === PD_STROKE) { st.phase = 'index'; st.wait = PD_DWELL; }
    } else if (st.phase === 'index') {
      st.lift = ctx.approach(st.lift, st.setAt + PD_PITCH + PD_CLEAR, v);
      if (st.lift === st.setAt + PD_PITCH + PD_CLEAR) { st.phase = 'engage'; st.wait = PD_DWELL; }
    } else if (st.phase === 'engage') {
      st.fork = ctx.approach(st.fork, 0, fv);
      if (st.fork === 0) { st.phase = 'separate'; st.wait = PD_DWELL; }
    } else if (st.phase === 'separate') {
      st.lift = ctx.approach(st.lift, PD_HOLD, v);
      if (st.lift === PD_HOLD) st.phase = 'idle';
    }

    ctx.joint('lift', st.lift - PD_HOLD);
    ctx.joint('forkW', st.fork);
    ctx.joint('forkE', st.fork);

    const nowLeft = Math.max(0, cap - st.bottom);
    const busy = st.pending === true || st.phase !== 'idle';
    st.blink = (st.blink + ctx.dt) % 1;
    ctx.lamp('ready', !busy && nowLeft > 0);
    ctx.lamp('low', nowLeft === 0 ? st.blink < 0.5 : nowLeft <= 2);
    ctx.setZone('held', nowLeft);
    if (busyTag) ctx.writeTag(busyTag, busy);
    if (bayTag) ctx.writeTag(bayTag, !bayClear);
    if (countTag) ctx.writeNumber(countTag, st.dispensed);
    if (levelTag) ctx.writeNumber(levelTag, nowLeft);
    ctx.report('left', nowLeft);
    ctx.report('dispensed', st.dispensed);
    ctx.setPhase(st.phase, phaseLabel('pallet-dispenser', st.phase));
    ctx.setBusy(busy);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 8. six-axis-robot（pt_160 Palletizer）
// ─────────────────────────────────────────────────────────────────────────────
const RX_MOVE = 1;
const RX_VACUUM = 2;
const RX_WAIT = 3;
const RX_WAIT_FOR = 4;
const RX_SET_OUT = 5;
const RX_MIN_MOVE_SEC = 0.1;
const RX_JOINTS = [
  { min: -180, max: 180 },
  { min: -135, max: 135 },
  { min: -160, max: 160 },
  { min: -180, max: 180 },
  { min: -120, max: 120 },
  { min: -360, max: 360 },
];

interface RxSegment {
  from: number[];
  span: number[];
  len: number;
  prog: number;
  vel: number;
}
function rxSegment(from: number[]): RxSegment {
  return { from: from.slice(), span: [0, 0, 0, 0, 0, 0], len: 0, prog: 0, vel: 0 };
}
function rxAdvance(s: RxSegment, vMax: number, accel: number, dt: number) {
  const h = (accel * dt) / 2;
  const vStop = Math.sqrt(h * h + 2 * accel * Math.max(s.len - s.prog, 0)) - h;
  s.vel = approach(s.vel, Math.min(vMax, vStop), accel * dt);
  s.prog += s.vel * dt;
  if (s.prog >= s.len) { s.prog = s.len; s.vel = 0; }
}
const rxFraction = (s: RxSegment) => (s.len > 1e-6 ? s.prog / s.len : 1);

export const sixAxisRobot: Behavior = {
  kind: 'six-axis-robot',
  init: (p) => {
    const pose = rows(p.pose)[0];
    const idle = pose && pose.length === 6 ? numbers(pose) : [0, -45, 90, 25, 75, 0];
    return {
      cur: idle, seg: rxSegment(idle), tails: [], moving: false, job: -1,
      steps: [], pc: 0, started: false, waitLeft: 0, busySec: 0,
      gripClosed: false, outputs: [false, false, false, false], target: 0,
    };
  },
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as Record<string, any>;
    const waypoints = rows(p.waypoints);
    const poses = waypoints.length ? waypoints.map(numbers) : [[0, -45, 90, 25, 75, 0], [0, -15, 55, 0, 80, 0], [110, -15, 55, 0, 80, 0]];
    const jobRows = rows(p.jobs);
    const jobNames = str(p.jobNames);
    const jobCount = jobRows.reduce((n, r) => Math.max(n, num(r[0], 0) + 1), jobNames ? jobNames.split('\n').length : 0);
    const enableTag = str(p.enableTag);
    const execTag = str(p.executeTag);
    const cmdTag = str(p.commandTag);
    const doneTag = str(p.doneTag);
    const enabled = !ctx.tagDriven(enableTag) || ctx.readBool(enableTag);
    const dt = ctx.dt;
    const speed = enabled ? num(p.speed, 120) : 0;
    const accel = Math.max(1, num(p.accel, 720));
    const blendDeg = num(p.blendDeg, 12);
    const blendRows = rows(p.blendWaypoints).map((r) => num(r[0], -1));

    const startMove = (tgt: number[]) => {
      if (st.seg.prog < st.seg.len) st.tails.push(st.seg);
      const start = st.seg.from.map((f: number, i: number) => f + st.seg.span[i]);
      const seg = rxSegment(start);
      for (let i = 0; i < 6; i++) {
        const wrapped = shortestPath(start[i], tgt[i] ?? start[i]);
        const goal = wrapped >= RX_JOINTS[i].min && wrapped <= RX_JOINTS[i].max
          ? wrapped
          : clamp(tgt[i] ?? start[i], RX_JOINTS[i].min, RX_JOINTS[i].max);
        seg.span[i] = goal - start[i];
        seg.len = Math.max(seg.len, Math.abs(seg.span[i]));
      }
      st.seg = seg;
    };
    const moveOver = (via: boolean) => {
      const remain = st.seg.len - st.seg.prog;
      return via ? remain <= Math.min(blendDeg, st.seg.len / 3) : remain <= 0 && st.tails.length === 0;
    };
    const runJob = () => {
      for (let guard = 0; guard < 64 && st.pc < st.steps.length; guard++) {
        const step = st.steps[st.pc];
        const op = num(step.values[1], 0);
        if (op === RX_MOVE) {
          if (!st.started) {
            const pose = poses[num(step.values[2], -1)];
            if (!pose) { st.pc = st.steps.length; return; }
            startMove(pose);
            st.started = true;
          }
          const via = num(step.values[3], 0) === 1 || blendRows.includes(num(step.values[2], -1));
          if (!moveOver(via)) return;
          st.pc++;
          st.started = false;
        } else if (op === RX_VACUUM) {
          st.gripClosed = num(step.values[2], 0) === 1;
          st.pc++;
        } else if (op === RX_WAIT) {
          if (!st.started) { st.started = true; st.waitLeft = num(step.values[2], 0.5); }
          if (!enabled) return;
          st.waitLeft -= dt;
          if (st.waitLeft > 0) return;
          st.pc++;
          st.started = false;
        } else if (op === RX_WAIT_FOR) {
          const tag = str(p['in' + (num(step.values[2], 0) + 1) + 'Tag']);
          const want = num(step.values[3], 0) === 1;
          if (!tag) { st.pc++; continue; }
          if (ctx.readBool(tag) !== want) return;
          st.pc++;
        } else if (op === RX_SET_OUT) {
          st.outputs[num(step.values[2], 0)] = num(step.values[3], 0) === 1;
          st.pc++;
        } else {
          st.pc++;
        }
      }
    };

    if (ctx.rising(execTag) && !st.moving) {
      const cmd = Math.round(ctx.readNumber(cmdTag));
      if (jobCount > 0 && cmd >= 1 && cmd <= jobCount) {
        st.job = cmd - 1;
        st.steps = jobRows.filter((r) => num(r[0], -1) === st.job).map((r, i) => ({ row: i, values: r }));
        st.pc = 0;
        st.started = false;
        st.moving = true;
        st.busySec = 0;
      } else if (jobCount === 0 && cmd >= 0 && cmd < poses.length) {
        st.target = cmd;
        startMove(poses[cmd]);
        st.moving = true;
        st.busySec = 0;
      }
    }
    if (jobCount === 0) st.gripClosed = ctx.readBool(str(p.gripperTag));
    if (st.job >= 0 && enabled) runJob();

    let tailVel = 0;
    for (const t of st.tails as RxSegment[]) { rxAdvance(t, speed, accel, dt); tailVel += t.vel; }
    rxAdvance(st.seg as RxSegment, Math.max(speed - tailVel, 0), accel, dt);
    const u = rxFraction(st.seg as RxSegment);
    const cur: number[] = st.seg.from.map((f: number, i: number) => f + st.seg.span[i] * u);
    for (const t of st.tails as RxSegment[]) {
      const tu = rxFraction(t);
      for (let i = 0; i < 6; i++) cur[i] += t.span[i] * (tu - 1);
    }
    st.tails = (st.tails as RxSegment[]).filter((t) => t.prog < t.len);

    if (st.moving) st.busySec += dt;
    if (enabled && st.job >= 0) st.waitLeft -= dt;
    const over = st.job >= 0 ? st.pc >= st.steps.length : moveOver(blendRows.includes(st.target));
    if (st.moving && over && st.busySec >= RX_MIN_MOVE_SEC) {
      st.moving = false;
      st.job = -1;
    }

    for (let i = 0; i < 6; i++) ctx.joint('j' + (i + 1), cur[i] * D2R);
    ctx.grip('gripper', !!st.gripClosed);
    ctx.lamp('vacuumLamp', !!st.gripClosed);
    if (doneTag) ctx.writeTag(doneTag, !st.moving);
    for (let i = 0; i < 4; i++) {
      const tag = str(p['out' + (i + 1) + 'Tag']);
      if (tag) ctx.writeTag(tag, st.outputs[i] === true);
    }
    const jobName = st.job >= 0 ? jobNames.split('\n')[st.job] || 'Job ' + (st.job + 1) : '';
    ctx.report('jobs', st.job >= 0 && st.pc < st.steps.length ? num(st.steps[st.pc].row, -1) : -1);
    ctx.report('job', jobName);
    ctx.setPhase(!enabled ? 'held' : st.moving ? 'running' : 'idle', !enabled ? '使能断开' : st.moving ? '执行中 ' + jobName : '待命');
    ctx.setBusy(!!st.moving);
    ctx.surfaceStop();
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 9. agv（pt_216 Rack truck / pt_217 Supply truck）
// ─────────────────────────────────────────────────────────────────────────────
const AGV_ANG_TOL = 0.25 * D2R;
const AGV_POS_TOL = 0.06;
const AGV_WHEEL_RADIUS = 0.125;
const AGV_PISTON_RATIO = 0.5;
const AGV_MIN_BUSY_S = 0.5;
const AGV_DEFAULT_WP = [[0, 0, 0, 0], [4, 0, 0, 1], [4, 4, 90, 1], [0, 4, 180, 0]];

export const agv: Behavior = {
  kind: 'agv',
  init: (p) => ({
    wpIdx: 0, phase: 'idle', moving: false, ackLeft: 0,
    liftAt: 0, liftTgt: 0, held: false, wheelAngle: 0,
    fwdCmd: 0, turnCmd: 0, yaw: num(p.yaw, 0),
  }),
  step(ctx) {
    const p = ctx.params;
    const st = ctx.runtime.state as Record<string, any>;
    const wp = rows(p.waypoints).length ? rows(p.waypoints).map(numbers) : AGV_DEFAULT_WP;
    const commandTag = str(p.commandTag);
    const executeTag = str(p.executeTag);
    const doneTag = str(p.doneTag);
    const forkTag = str(p.forkTag);
    const maxLift = num(p.maxLiftHeight, 3.5);
    const turnRate = num(p.turnSpeed, 90) * D2R;
    const driveSpeed = Math.max(0, num(p.driveSpeed, 1));
    const liftSpeed = Math.max(0, num(p.liftSpeed, 1.2));
    const reverseRange = num(p.reverseRange, 3.5);
    const dt = ctx.dt;

    const liftOf = (row: number[] | undefined) => clamp(num(row?.[3], 0), 0, maxLift);
    const forkHeld = ctx.readBool(forkTag);
    const pos = ctx.runtime.pose.position;
    const yaw = ctx.runtime.pose.yaw;
    const fwd: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];

    if (ctx.rising(executeTag) && !st.moving && st.ackLeft <= 0) {
      const cmd = Math.round(ctx.readNumber(commandTag));
      if (cmd >= 0 && cmd < wp.length) {
        st.wpIdx = cmd;
        st.phase = 'turn1';
        st.moving = true;
        st.ackLeft = AGV_MIN_BUSY_S;
      }
    }
    const target = wp[st.wpIdx] ?? AGV_DEFAULT_WP[0];
    const tgtYaw = num(target[2], 0) * D2R;
    const dx = num(target[0], 0) - pos[0];
    const dz = num(target[1], 0) - pos[2];
    const dist = Math.hypot(dx, dz);
    const tgtTravelYaw = Math.atan2(-dz, dx);
    const dot = dx * fwd[0] + dz * fwd[2];
    const reversing = reverseRange > 0 && dist <= reverseRange && dot < 0 && Math.abs(angDiff(yaw, tgtTravelYaw)) <= 20 * D2R;

    st.liftTgt = liftOf(target);
    st.liftAt = ctx.approach(st.liftAt, st.liftTgt, liftSpeed * dt);
    ctx.joint('lift', st.liftAt);
    ctx.joint('piston', st.liftAt * AGV_PISTON_RATIO);
    if (Math.abs(st.liftAt - liftOf(wp[st.wpIdx] ?? target)) < 1e-3) st.held = forkHeld;

    let fwdCmd = 0;
    let turnCmd = 0;
    if (st.moving) {
      if (st.phase === 'turn1') {
        const diff = angDiff(yaw, reversing ? tgtTravelYaw + Math.PI : tgtTravelYaw);
        if (Math.abs(diff) <= AGV_ANG_TOL) st.phase = 'drive';
        else turnCmd = clamp(diff / dt, -turnRate, turnRate);
      } else if (st.phase === 'drive') {
        const diff = angDiff(yaw, reversing ? tgtTravelYaw + Math.PI : tgtTravelYaw);
        if (Math.abs(diff) > AGV_ANG_TOL) turnCmd = clamp(diff / dt, -turnRate, turnRate);
        else if (dist > AGV_POS_TOL) fwdCmd = (reversing ? -1 : 1) * Math.min(driveSpeed, dist / dt);
        else st.phase = 'act';
      } else if (st.phase === 'act') {
        const diff = angDiff(yaw, tgtYaw);
        turnCmd = Math.abs(diff) > AGV_ANG_TOL ? clamp(diff / dt, -turnRate, turnRate) : 0;
      }
      if (st.phase === 'act' && Math.abs(angDiff(yaw, tgtYaw)) <= AGV_ANG_TOL && Math.abs(st.liftAt - liftOf(target)) < 1e-3) {
        st.moving = false;
        st.phase = 'idle';
      }
    } else {
      const diff = angDiff(yaw, tgtYaw);
      if (Math.abs(diff) > AGV_ANG_TOL) turnCmd = clamp(diff / dt, -turnRate, turnRate);
    }
    st.fwdCmd = fwdCmd;
    st.turnCmd = turnCmd;
    ctx.drive(fwdCmd, turnCmd);
    st.wheelAngle = wrapPi(st.wheelAngle + (fwdCmd * dt) / AGV_WHEEL_RADIUS);
    for (const w of ['wheelLF', 'wheelLR', 'wheelRF', 'wheelRR']) ctx.joint(w, st.wheelAngle);
    ctx.lamp('beacon', !!st.moving);
    if (st.ackLeft > 0) st.ackLeft = ctx.readBool(executeTag) ? st.ackLeft - dt : 0;
    if (doneTag) ctx.writeTag(doneTag, !st.moving && st.ackLeft <= 0);
    ctx.report('wpIdx', st.wpIdx);
    ctx.report('held', !!st.held);
    ctx.report('distance', Number(dist.toFixed(3)));
    ctx.setPhase(st.moving ? st.phase : 'idle', st.moving ? (st.phase === 'drive' ? '行驶中' : st.phase === 'act' ? '动作中' : '转向中') : '待命');
    ctx.setBusy(!!st.moving);
    ctx.surfaceStop();
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 10. flex-conveyor（pt_2 Trailer flex）
// ─────────────────────────────────────────────────────────────────────────────
export const flexConveyor: Behavior = {
  kind: 'flex-conveyor',
  init: () => ({ running: true }),
  step(ctx) {
    const p = ctx.params;
    const fpm = p.fpmUnits === true;
    const setpointTag = fpm ? str(p.speedFpmTag) : str(p.speedTag);
    const setpointMs = (setpointTag ? ctx.readNumber(setpointTag) : fpm ? num(p.speedFpm, 197) : num(p.speed, 1)) * (fpm ? FPM_MS : 1);
    const runTag = str(p.runTag);
    const running = !ctx.tagDriven(runTag) || ctx.readBool(runTag);
    const commanded = running ? setpointMs : 0;
    const releaseTag = str(p.releaseTag);
    const released = !ctx.tagDriven(releaseTag) || ctx.readBool(releaseTag);
    ctx.report('speed', Number(commanded.toFixed(4)));
    const sections = 16;
    const speeds: number[] = [];
    const full = ctx.zone('zone0') > 0 && !released;
    for (let i = 0; i < sections; i++) speeds.push(full && i >= sections - 2 ? 0 : commanded);
    ctx.setSurfaceSpeed(speeds);
    const fullTag = str(p.fullTag);
    if (fullTag) ctx.writeTag(fullTag, ctx.zone('zone0') > 0);
    ctx.setPhase(running ? 'running' : 'stopped', running ? '运行中' : '已停止');
    ctx.setBusy(false);
  },
  transit: (p) => Math.max(1, num(p.length, 16.73) / Math.max(0.05, Math.abs(num(p.speed, 1)))),
};

// ─────────────────────────────────────────────────────────────────────────────
// 通用输送设备 / 静态设备
// ─────────────────────────────────────────────────────────────────────────────
export const genericConveyor: Behavior = {
  kind: 'conveyor',
  init: () => ({}),
  step(ctx) {
    const p = ctx.params;
    const fpm = p.fpmUnits === true;
    const setpointTag = fpm ? str(p.speedFpmTag) : str(p.speedTag);
    const setpointMs = (setpointTag ? ctx.readNumber(setpointTag) : fpm ? num(p.speedFpm, 197) : num(p.speed, 1)) * (fpm ? FPM_MS : 1);
    const runTag = str(p.runTag);
    const running = !ctx.tagDriven(runTag) || ctx.readBool(runTag);
    const v = running ? setpointMs : 0;
    const f = ctx.forward;
    ctx.surfaceLinear([f[0] * v, 0, f[2] * v]);
    ctx.report('speed', Number(v.toFixed(4)));
    ctx.setPhase(running ? 'running' : 'stopped', running ? '运行中' : '已停止');
    ctx.setBusy(false);
  },
};

export const staticDevice: Behavior = {
  kind: 'static',
  init: () => ({}),
  step(ctx) {
    ctx.setPhase('static', '静态');
    ctx.setBusy(false);
  },
};

const PHASE_LABELS: Record<string, Record<string, string>> = {
  'stretch-wrapper': { idle: '待命', base: '底部缠绕', climb: '螺旋上升', top: '顶部缠绕', descend: '下降', park: '收尾' },
  'pallet-dispenser': { idle: '待命', lower: '下降放料', release: '退叉', index: '提升一格', engage: '进叉', separate: '抬离' },
  'chain-transfer': { through: '直行', diverting: '侧向输出' },
  'turntable-conveyor': { settled: '定位完成', rotating: '旋转中' },
};

export function phaseLabel(kind: string, phase: string) {
  return PHASE_LABELS[kind]?.[phase] ?? phase;
}

const BEHAVIORS: Record<string, Behavior> = {
  'chain-transfer': chainTransfer,
  diverter,
  'blade-stop': bladeStop,
  'safety-gate': safetyGate,
  'turntable-conveyor': turntable,
  'stretch-wrapper': stretchWrapper,
  'pallet-dispenser': palletDispenser,
  'six-axis-robot': sixAxisRobot,
  agv,
  'flex-conveyor': flexConveyor,
  'roller-conveyor': genericConveyor,
  'belt-conveyor': genericConveyor,
  'curved-conveyor': genericConveyor,
  'spur-conveyor': genericConveyor,
  'spur-roller-conveyor': genericConveyor,
};

// ⚠️ LEGACY 伪造行为 —— BEHAVIORS / behaviorFor 是上一版（DeepSeek）按设备种类硬编码的假行为，
//   不是 引擎 examples/parts/<pkg>/behavior.ts 的真实语义。忠实驱动（scene-world.ts + scene-runtime.mjs）
//   不挂任何 behaviorFor，关节/灯/输送面全部来自 vendored 引擎 真实运行时的 BoxFrame。
//   本函数仅供 legacy world.ts（浏览器纯静态降级 local-source.ts）使用。
//   注意：本文件的 TagBus / 类型 / clamp / num / round6 等纯函数是结构基础设施，被忠实适配器正当复用。
export function behaviorFor(kind: string): Behavior {
  return BEHAVIORS[kind] ?? staticDevice;
}
