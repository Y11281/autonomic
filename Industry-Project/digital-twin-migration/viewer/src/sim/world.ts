// ⚠️ LEGACY —— 上一版（DeepSeek）伪造驱动，已被忠实驱动取代，serve.mjs 不再 import 本文件。
//   忠实驱动 = scene-world.ts（适配器）+ scene-runtime.mjs（vendored 引擎 真实运行时：compiled Palletizer PLC
//   程序 + 每零件 behavior.ts + Jolt 物理），已对整单元权威参考逐事件 parity（133358 checks / 0 failures）。
//   本文件保留仅为：(1) 浏览器纯静态降级路径 local-source.ts 仍用它（明确标注"非忠实驱动"）；
//   (2) scene-world.ts 复用其 Contract/Manifest/WorldOptions/SimEvent 类型与构造元数据。
//   下面的 program() 节拍（autoTimer/beat%N）与 engine.ts behaviorFor 都是伪造语义，绝非原 引擎 效果，
//   不得当作真实驱动验收依据。路线纪律：完全达到原有效果才继续场景补充/优化；不要自作聪明乱改。
//
// 数字孪生模拟世界 —— 固定步长积分 + tag 总线 + 设备状态机，供 HTTP 接口与页面共用。
// 这一层不 import three、不 import DOM：Node（serve.mjs）直接以 .ts 导入即可运行，
// 浏览器只消费 /api/state 的快照并把关节值写进 GLB 节点。
//
// 与原项目的关系（一比一复刻的边界说明）：
//   · 行为语义（相位、限速、tag 所有权、bumpless transfer）复刻自 examples/parts/<pkg>/behavior.ts；
//   · 本层没有物理引擎，也不驱动货物刚体：货物/托盘只是工位计数（zone）与循环计数，
//     面板上必须标"本地仿真"，不得当作真实现场吞吐。
//   · writer='plc' 仅表示"由本地模拟程序写过该 tag"，不代表存在真实 PLC 或已接通协议地址。

import {
  TagBus,
  behaviorFor,
  clamp,
  num,
  round6,
  str,
  FIXED_DT,
  phaseLabel,
  type Behavior,
  type DeviceRuntime,
  type JointState,
  type LampValue,
  type StepContext,
  type TagValue,
  type Vec3,
} from './engine.ts';

export const SIM_STATE_SCHEMA = 'digital-twin/sim-state@1';

export interface ContractJoint {
  name: string;
  link: string;
  type: string;
  axis: number[];
  min: number;
  max: number;
  cosmetic?: boolean;
}
export interface ContractInstance {
  id: string;
  name: string;
  modelKey: string;
  position: number[];
  rotation: number[];
  rotationOrder?: string;
  params?: Record<string, unknown>;
}
export interface ContractDevice {
  key: string;
  packageId: string;
  kind: string;
  file: string;
  joints: ContractJoint[];
  inScene: { instanceCount: number; instances: ContractInstance[] };
}
export interface ContractDoc {
  schema: string;
  deviceCount: number;
  devices: ContractDevice[];
}
export interface ManifestInstance {
  id: string;
  name: string;
  modelKey?: string;
  packageId?: string;
  position?: number[];
  rotation?: number[];
  params?: Record<string, unknown>;
}
export interface ManifestDoc {
  instances: ManifestInstance[];
}

export interface SimEvent {
  at: number;
  clock: number;
  /** error = 运行时抛出的结构化异常（步进/复位），比 warn 更严重且必须留在事件流里。 */
  level: 'info' | 'action' | 'warn' | 'error';
  device: string;
  instanceId: string;
  text: string;
}

export interface DemoMove {
  instanceId: string;
  joint: string;
  from: number;
  to: number;
  t: number;
  dur: number;
}

export interface WorldOptions {
  contract: ContractDoc;
  manifest: ManifestDoc;
  /** 是否在构造后立即启动自动演示程序。 */
  auto?: boolean;
  /** 固定步长；默认 1/60 s。 */
  dt?: number;
}

function vec3(a: unknown, fallback: Vec3 = [0, 0, 0]): Vec3 {
  const arr = Array.isArray(a) ? a : [];
  return [num(arr[0], fallback[0]), num(arr[1], fallback[1]), num(arr[2], fallback[2])];
}

export class SimWorld {
  readonly bus = new TagBus();
  readonly devices: DeviceRuntime[] = [];
  readonly dt: number;
  clock = 0;
  tick = 0;
  auto = false;
  running = true;
  commands = 0;
  readonly events: SimEvent[] = [];
  private demos: DemoMove[] = [];
  private autoTimer = 0;
  private autoSeq = 0;
  private feedTimer = 0;
  private byId = new Map<string, DeviceRuntime>();
  private behaviors = new Map<string, Behavior>();
  private programs = new Map<string, string>();

  private readonly opts: WorldOptions;

  constructor(opts: WorldOptions) {
    this.opts = opts;
    this.dt = opts.dt ?? FIXED_DT;
    this.auto = opts.auto === true;
    this.build();
    if (this.auto) this.log('info', 'world', '', '自动演示程序已启动（本地模拟 PLC 写 tag）');
  }

  // ── 构建 ───────────────────────────────────────────────────────────────────
  private build() {
    const manifestById = new Map<string, ManifestInstance>();
    for (const item of this.opts.manifest.instances ?? []) manifestById.set(item.id, item);
    for (const device of this.opts.contract.devices ?? []) {
      for (const inst of device.inScene?.instances ?? []) {
        const m = manifestById.get(inst.id);
        const params: Record<string, unknown> = { ...(inst.params ?? {}), ...(m?.params ?? {}) };
        const pos = vec3(inst.position, vec3(m?.position));
        const rot = vec3(inst.rotation, vec3(m?.rotation));
        const yaw = rot[1];
        const kind = device.packageId.replace(/^引擎\./, '');
        const joints: JointState[] = (device.joints ?? []).map((j) => ({
          name: j.name,
          link: j.link,
          type: j.type,
          axis: vec3(j.axis, [0, 1, 0]),
          min: num(j.min, 0),
          max: num(j.max, 1),
          value: 0,
          clamped: false,
        }));
        const runtime: DeviceRuntime = {
          instanceId: inst.id,
          deviceKey: device.key,
          packageId: device.packageId,
          modelKey: inst.modelKey ?? m?.modelKey ?? '',
          name: inst.name || m?.name || inst.id,
          kind,
          params,
          position: [pos[0], pos[1], pos[2]],
          yaw,
          length: num(params.length, num(params.laneLength, 1.5)),
          joints,
          state: {},
          phase: 'init',
          phaseLabel: '初始化',
          busy: false,
          lamps: {},
          grips: {},
          reports: {},
          surface: { mode: 'stopped', speed: 0, velocity: [0, 0, 0] },
          loads: [],
          pose: { position: [pos[0], pos[1], pos[2]], yaw },
          basePose: { position: [pos[0], pos[1], pos[2]], yaw },
          usePulse: false,
          usedCount: 0,
          edges: new Map(),
          notes: [],
          hold: '',
          zones: {},
          overrides: new Map(),
        };
        const behavior = behaviorFor(kind);
        runtime.state = behavior.init(params);
        this.behaviors.set(inst.id, behavior);
        this.devices.push(runtime);
        this.byId.set(inst.id, runtime);
        this.programs.set(inst.id, '' );
      }
    }
    this.devices.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  // ── 事件 ───────────────────────────────────────────────────────────────────
  private log(level: SimEvent['level'], device: string, instanceId: string, text: string) {
    this.events.unshift({ at: Date.now(), clock: round6(this.clock), level, device, instanceId, text });
    if (this.events.length > 240) this.events.length = 240;
  }

  device(instanceId: string) {
    return this.byId.get(instanceId) ?? null;
  }

  /** 运维动作（如告警确认）落进同一条事件流：交接班只看一处。 */
  note(level: SimEvent['level'], device: string, instanceId: string, text: string) {
    this.log(level, device, instanceId, text);
  }

  // ── 步进 ───────────────────────────────────────────────────────────────────
  /** 推进固定步长若干次；返回真正推进的步数。 */
  advance(seconds: number) {
    if (!this.running) return 0;
    const n = Math.min(3600, Math.max(0, Math.round(seconds / this.dt)));
    for (let i = 0; i < n; i++) this.stepOnce();
    return n;
  }

  stepOnce() {
    const dt = this.dt;
    this.clock += dt;
    this.tick += 1;
    this.bus.clock = this.clock;
    if (this.auto) this.program(dt);
    for (const runtime of this.devices) this.stepDevice(runtime, dt);
    this.tickDemos(dt);
    this.jointsFromOverrides();
  }

  private stepDevice(runtime: DeviceRuntime, dt: number) {
    const behavior = this.behaviors.get(runtime.instanceId);
    if (!behavior) return;
    const ctx = this.context(runtime, dt);
    try {
      behavior.step(ctx);
    } catch (error) {
      runtime.notes = [(error as Error).message, ...runtime.notes].slice(0, 3);
      runtime.phase = 'fault';
      runtime.phaseLabel = '步进异常';
    }
    if (runtime.usePulse) runtime.usePulse = false;
  }

  private context(runtime: DeviceRuntime, dt: number): StepContext {
    const bus = this.bus;
    const world = this;
    const forward: Vec3 = [Math.cos(runtime.pose.yaw), 0, -Math.sin(runtime.pose.yaw)];
    return {
      runtime,
      bus,
      dt,
      clock: this.clock,
      params: runtime.params,
      position: runtime.pose.position,
      forward,
      joint(name, value) {
        const joint = runtime.joints.find((j) => j.name === name);
        if (!joint) return;
        if (runtime.overrides.has(name)) {
          joint.value = runtime.overrides.get(name) as number;
          joint.clamped = false;
          return;
        }
        const next = clamp(value, joint.min, joint.max);
        joint.clamped = Math.abs(next - value) > 1e-9;
        joint.value = round6(next);
      },
      setJoint(name, value) {
        this.joint(name, value);
      },
      report(field, value) {
        runtime.reports[field] = typeof value === 'number' ? round6(value) : value;
      },
      readTag(tag) {
        return bus.read(tag);
      },
      readBool(tag) {
        return bus.readBool(tag);
      },
      readNumber(tag) {
        return bus.readNumber(tag);
      },
      tagDriven(tag) {
        return bus.driven(tag);
      },
      rising(tag) {
        if (!tag) return false;
        const now = bus.readBool(tag);
        const prev = runtime.edges.get(tag) ?? false;
        runtime.edges.set(tag, now);
        return now && !prev;
      },
      falling(tag) {
        if (!tag) return false;
        const now = bus.readBool(tag);
        const prev = runtime.edges.get(tag) ?? false;
        runtime.edges.set(tag, now);
        return !now && prev;
      },
      writeTag(tag, value) {
        if (!tag) return;
        const prev = bus.read(tag);
        bus.write(tag, value, 'device', runtime.name);
        if (prev !== value) world.log('action', runtime.name, runtime.instanceId, '反馈 ' + tag + ' = ' + String(value));
      },
      writeNumber(tag, value) {
        this.writeTag(tag, round6(value));
      },
      approach(cur, target, maxStep) {
        const step = Math.max(0, Math.abs(maxStep));
        const d = target - cur;
        if (Math.abs(d) <= step) return target;
        return cur + Math.sign(d) * step;
      },
      used() {
        if (!runtime.usePulse) return false;
        runtime.usedCount += 1;
        world.log('action', runtime.name, runtime.instanceId, '手动指令（Use）');
        return true;
      },
      lamp(name, value) {
        runtime.lamps[name] = value;
      },
      grip(name, value) {
        runtime.grips[name] = value;
      },
      zone(name) {
        return num(runtime.zones[name], 0);
      },
      setZone(name, count) {
        runtime.zones[name] = Math.max(0, Math.round(count));
      },
      sense(name) {
        const loaded = num(runtime.zones.station, 0) > 0;
        if (name === 'eye') return { hit: loaded };
        if (name === 'inPos') return { hit: loaded };
        return { hit: false };
      },
      surfaceLinear(v) {
        const speed = Math.hypot(v[0], v[2]);
        runtime.surface = { mode: speed > 1e-6 ? 'linear' : 'stopped', speed: round6(speed), velocity: [round6(v[0]), 0, round6(v[2])] };
      },
      surfaceArc(center, omega) {
        runtime.surface = { mode: 'arc', speed: round6(Math.abs(omega)), velocity: [0, 0, 0], arc: { center, omega: round6(omega) } };
      },
      surfaceStop() {
        runtime.surface = { mode: 'stopped', speed: 0, velocity: [0, 0, 0] };
      },
      setSurfaceSpeed(v) {
        if (Array.isArray(v)) {
          const total = v.reduce((a, b) => a + Math.abs(b), 0) / Math.max(1, v.length);
          runtime.surface = { mode: total > 1e-6 ? 'linear' : 'stopped', speed: round6(total), velocity: [0, 0, 0], segments: v.map((x) => round6(x)) };
        } else {
          this.surfaceLinear([forward[0] * v, 0, forward[2] * v]);
        }
      },
      drive(fwd, turn) {
        runtime.pose.yaw += turn * dt;
        runtime.pose.position[0] += fwd * Math.cos(runtime.pose.yaw) * dt;
        runtime.pose.position[2] -= fwd * Math.sin(runtime.pose.yaw) * dt;
        runtime.position = runtime.pose.position;
        runtime.yaw = runtime.pose.yaw;
      },
      setPhase(phase, label) {
        if (runtime.phase !== phase) {
          runtime.phase = phase;
          world.log('info', runtime.name, runtime.instanceId, '相位 → ' + (label ?? phase));
        }
        runtime.phaseLabel = label ?? phaseLabel(runtime.kind, phase);
      },
      setBusy(busy) {
        runtime.busy = busy;
      },
      note(text) {
        world.log('action', runtime.name, runtime.instanceId, text);
        runtime.notes = [text, ...runtime.notes].slice(0, 4);
      },
    };
  }

  // ── 自动演示程序（本地模拟 PLC 写 tag）──────────────────────────────────────
  // ⚠️ LEGACY 伪造节拍：autoTimer 每 1 s 取 beat，按 beat%N 写 SpawnRun/LoadFlex/ArmCmd… 全是 invented
  //   演示信号，不是 引擎 的 compiled Palletizer PLC 程序。忠实驱动（scene-world.ts）不调用本方法。
  private program(dt: number) {
    this.autoTimer += dt;
    this.feedTimer += dt;
    if (this.feedTimer >= 6) {
      this.feedTimer = 0;
      this.feedAutoLoad();
    }
    if (this.autoTimer < 1) return;
    this.autoTimer = 0;
    this.autoSeq += 1;
    const beat = this.autoSeq;
    const write = (tag: string, value: TagValue, by: string) => {
      if (!tag) return;
      this.bus.write(tag, value, 'plc', by);
    };
    // 单拍脉冲不另设 helper：`write(tag, beat % N === k)` 本身就形成一拍高、下一拍落，
    // 任何基于 setTimeout 的"稍后拉低"都会让仿真在快进/单步时失去确定性。

    // 主输送线：tag 一旦由程序写就归自动所有，设备按程序值动作。
    write('ShiftSpeed', 1, 'demo');
    write('PalletXfer', 0.6, 'demo');
    write('TurnRun', 0.4, 'demo');
    write('FlexRun', true, 'demo');
    write('SpawnRun', beat % 9 !== 0, 'demo');
    write('LoadFlex', beat % 7 !== 0, 'demo');
    write('CycleEnable', beat % 23 !== 0, 'demo');
    write('ArmEnable', beat % 19 !== 0, 'demo');
    write('Shift', Math.floor(beat / 8) % 2 === 1, 'demo');
    write('PalletLift', Math.floor(beat / 11) % 2 === 1, 'demo');
    write('Turn', Math.floor(beat / 9) % 2 === 1, 'demo');
    write('Guard', Math.floor(beat / 13) % 2 === 1, 'demo');
    write('TurnCmd', [0, 90, 180, -90][Math.floor(beat / 12) % 4], 'demo');
    const rack = this.device('pt_216');
    if (rack) {
      const wp = Math.floor(beat / 6) % 58;
      write('RackCmd', wp, 'demo');
      write('RackExec', beat % 6 === 1, 'demo');
      write('RackFork', Math.floor(beat / 30) % 2 === 1, 'demo');
    }
    const supply = this.device('pt_217');
    if (supply) {
      write('SupplyCmd', Math.floor(beat / 7) % 19, 'demo');
      write('SupplyExec', beat % 7 === 2, 'demo');
      write('SupplyFork', Math.floor(beat / 26) % 2 === 1, 'demo');
    }
    // Row stop 没有 tag（原始工程里是手动挡板），自动程序按节拍改它的 active 参数：
    // 这是参数层的所有权切换，行为每一步都会读 params.active，因此挡板会真的起落。
    const stop = this.device('pt_150');
    if (stop) stop.params.active = beat % 12 < 6;
    write('ArmCmd', Math.floor(beat / 14) % 4 + 1, 'demo');
    write('ArmExec', beat % 14 === 3, 'demo');
    write('WrapStart', beat % 17 === 5, 'demo');
    write('PalletDispense', beat % 21 === 7, 'demo');
    write('WrapInPos', num(this.device('pt_208')?.zones.station, 0) > 0, 'demo');
  }

  /** 只为缠绕工位送料：每 6 s 若空工位且设备空闲，放一个托盘（本地仿真的上料节拍）。 */
  private feedAutoLoad() {
    const wrapper = this.device('pt_208');
    if (wrapper && num(wrapper.zones.station, 0) === 0 && wrapper.phase === 'idle') {
      wrapper.zones.station = 1;
      this.log('info', wrapper.name, wrapper.instanceId, '工位进料（本地仿真）');
    }
    const wrapper2 = this.device('pt_208');
    if (wrapper2 && num(wrapper2.zones.station, 0) > 0 && wrapper2.phase === 'idle' && wrapper2.state.wrappedHere === true) {
      wrapper2.zones.station = 0;
      wrapper2.state.wrappedHere = false;
      this.log('action', wrapper2.name, wrapper2.instanceId, '缠绕完成下料（本地仿真）');
    }
  }

  // ── 演示补间 ───────────────────────────────────────────────────────────────
  private tickDemos(dt: number) {
    if (!this.demos.length) return;
    const keep: DemoMove[] = [];
    for (const move of this.demos) {
      move.t += dt;
      const u = Math.min(1, move.t / Math.max(1e-3, move.dur));
      const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      const value = move.from + (move.to - move.from) * e;
      const runtime = this.device(move.instanceId);
      const joint = runtime?.joints.find((j) => j.name === move.joint);
      if (runtime && joint) {
        runtime.overrides.set(move.joint, clamp(value, joint.min, joint.max));
        joint.value = clamp(value, joint.min, joint.max);
      }
      if (u < 1) keep.push(move);
      else if (runtime) {
        runtime.overrides.delete(move.joint);
        this.log('action', runtime.name, runtime.instanceId, '演示结束，恢复行为驱动');
      }
    }
    this.demos = keep;
  }

  private jointsFromOverrides() {
    for (const runtime of this.devices) {
      if (!runtime.overrides.size) continue;
      for (const [name, value] of runtime.overrides) {
        const joint = runtime.joints.find((j) => j.name === name);
        if (joint) joint.value = round6(value);
      }
    }
  }

  // ── 命令 ───────────────────────────────────────────────────────────────────
  command(body: Record<string, unknown>): { ok: boolean; message: string } {
    const kind = str(body.kind, str(body.type));
    this.commands += 1;
    const instanceId = str(body.instanceId);
    const runtime = instanceId ? this.device(instanceId) : null;
    switch (kind) {
      case 'joint': {
        if (!runtime) return { ok: false, message: '未知实例 ' + instanceId };
        const joint = runtime.joints.find((j) => j.name === str(body.joint));
        if (!joint) return { ok: false, message: '该设备无关节 ' + str(body.joint) };
        const value = clamp(num(body.value, joint.value), joint.min, joint.max);
        runtime.overrides.set(joint.name, value);
        joint.value = round6(value);
        this.log('action', runtime.name, runtime.instanceId, '手动设置 ' + joint.name + ' = ' + round6(value));
        return { ok: true, message: '已设置 ' + joint.name };
      }
      case 'jointReset': {
        if (!runtime) return { ok: false, message: '未知实例 ' + instanceId };
        const name = str(body.joint);
        if (name) runtime.overrides.delete(name);
        else runtime.overrides.clear();
        this.demos = this.demos.filter((d) => !(d.instanceId === runtime.instanceId && (!name || d.joint === name)));
        this.log('action', runtime.name, runtime.instanceId, '清除手动覆盖，恢复行为驱动');
        return { ok: true, message: '已恢复' };
      }
      case 'use': {
        if (!runtime) return { ok: false, message: '未知实例 ' + instanceId };
        runtime.usePulse = true;
        return { ok: true, message: '已下发手动动作' };
      }
      case 'demo': {
        if (!runtime) return { ok: false, message: '未知实例 ' + instanceId };
        const joint = runtime.joints.find((j) => j.name === str(body.joint));
        if (!joint) return { ok: false, message: '该设备无关节 ' + str(body.joint) };
        const span = joint.max - joint.min;
        const target = Math.abs(joint.value - joint.max) < Math.abs(joint.value - joint.min) ? joint.max : joint.min;
        const from = joint.value;
        this.demos.push({ instanceId: runtime.instanceId, joint: joint.name, from, to: target, t: 0, dur: Math.max(0.24, Math.min(2.4, Math.abs(target - from) / Math.max(1e-3, span) * 1.2)) });
        this.log('action', runtime.name, runtime.instanceId, '演示 ' + joint.name + '：' + round6(from) + ' → ' + round6(target));
        return { ok: true, message: '演示中' };
      }
      case 'param': {
        if (!runtime) return { ok: false, message: '未知实例 ' + instanceId };
        const key = str(body.key);
        if (!key) return { ok: false, message: '缺少参数名' };
        runtime.params[key] = body.value as never;
        this.log('action', runtime.name, runtime.instanceId, '参数 ' + key + ' = ' + JSON.stringify(body.value));
        return { ok: true, message: '参数已更新' };
      }
      case 'tag': {
        const tag = str(body.tag);
        if (!tag) return { ok: false, message: '缺少 tag' };
        const writer = str(body.writer, 'manual');
        const value = body.value as TagValue;
        this.bus.write(tag, value, writer === 'plc' ? 'plc' : 'manual', writer === 'plc' ? 'api-plc' : 'api');
        this.log('action', 'tag', '', '写入 ' + tag + ' = ' + String(value) + '（' + writer + '）');
        return { ok: true, message: '已写入 ' + tag };
      }
      case 'auto': {
        this.auto = body.on === true;
        this.log('info', 'world', '', this.auto ? '自动演示程序启动' : '自动演示程序停止');
        return { ok: true, message: this.auto ? '自动演示已启动' : '自动演示已停止' };
      }
      case 'pause':
        this.running = false;
        this.log('info', 'world', '', '仿真暂停');
        return { ok: true, message: '已暂停' };
      case 'resume':
        this.running = true;
        this.log('info', 'world', '', '仿真继续');
        return { ok: true, message: '已继续' };
      case 'step': {
        const n = this.advance(num(body.seconds, 0.5));
        return { ok: true, message: '推进 ' + n + ' 步' };
      }
      case 'reset': {
        this.resetAll();
        return { ok: true, message: '已复位' };
      }
      default:
        return { ok: false, message: '未知命令 ' + kind };
    }
  }

  resetAll() {
    this.bus.reset();
    this.demos = [];
    this.events.length = 0;
    this.clock = 0;
    this.tick = 0;
    this.commands = 0;
    this.devices.length = 0;
    this.byId.clear();
    this.behaviors.clear();
    this.autoTimer = 0;
    this.autoSeq = 0;
    this.feedTimer = 0;
    this.build();
    this.log('info', 'world', '', '仿真复位：所有设备回到静止位');
  }

  // ── 快照 ───────────────────────────────────────────────────────────────────
  snapshot() {
    const devices = this.devices.map((d) => ({
      instanceId: d.instanceId,
      deviceKey: d.deviceKey,
      packageId: d.packageId,
      modelKey: d.modelKey,
      name: d.name,
      kind: d.kind,
      phase: d.phase,
      phaseLabel: d.phaseLabel,
      busy: d.busy,
      position: d.pose.position.map((v) => round6(v)),
      yaw: round6(d.pose.yaw),
      joints: d.joints.map((j) => ({
        name: j.name,
        link: j.link,
        type: j.type,
        axis: j.axis,
        min: j.min,
        max: j.max,
        value: j.value,
        clamped: j.clamped,
      })),
      lamps: d.lamps,
      grips: d.grips,
      reports: d.reports,
      zones: d.zones,
      surface: d.surface,
      notes: d.notes,
      override: [...d.overrides.keys()],
    }));
    const activeDevices = devices.filter((d) => d.busy).length;
    const movingJoints = devices.reduce((n, d) => n + d.joints.filter((j) => Math.abs(j.value) > 1e-6).length, 0);
    const atLimit = devices.reduce((n, d) => n + d.joints.filter((j) => j.clamped || (j.max > j.min && (Math.abs(j.value - j.max) < 1e-6 || Math.abs(j.value - j.min) < 1e-6))).length, 0);
    const phases: Record<string, number> = {};
    for (const d of devices) phases[d.phaseLabel] = (phases[d.phaseLabel] ?? 0) + 1;
    const tags = this.bus.entries();
    return {
      schema: SIM_STATE_SCHEMA,
      clock: round6(this.clock),
      tick: this.tick,
      dt: this.dt,
      running: this.running,
      auto: this.auto,
      commands: this.commands,
      generatedAt: new Date().toISOString(),
      devices,
      tags,
      kpis: {
        deviceCount: devices.length,
        busyDevices: activeDevices,
        idleDevices: devices.length - activeDevices,
        movingJoints,
        atLimit,
        tagCount: tags.length,
        plcTags: tags.filter((t) => t.writer === 'plc').length,
        phases,
      },
      events: this.events.slice(0, 24),
    };
  }
}

export type SimSnapshot = ReturnType<SimWorld['snapshot']>;
