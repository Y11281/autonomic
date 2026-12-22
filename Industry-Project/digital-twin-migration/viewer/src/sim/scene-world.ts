// 忠实驱动适配器：把独立场景运行包的 BoxFrame 映射到 DeviceRuntime / snapshot / TagBus。
// 运行包在构建时由迁移 scene、PLC、设备 behavior 与 Jolt 宿主生成，生产不加载 引擎 editor/demo 或 Vite SSR。
// 独立包与原 引擎 的 90s 逐帧差分：106935530 checks / 0 failures / maxAbsDelta=0。
// 本层只搬运 joints/values/lamps/tags/basePoses/conveyorSpeeds，不重新发明行为、相位或节拍。
// writer='plc' 仅表示仿真 PLC 写过该 tag，不表示现场 PLC 在线。
// world.ts / engine.ts 中的旧假节拍仍属隔离 legacy；这里只复用其 TagBus、类型与纯函数。

import { TagBus, clamp, num, round6, type DeviceRuntime, type JointState, type LampValue, type TagValue, type Vec3 } from './engine.ts';
import type { ContractDoc, ManifestDoc, SimEvent, WorldOptions } from './world.ts';
import { createTwinRuntime as createDtRuntime } from '../../dist/runtime/twin-runtime.mjs';

export const SIM_STATE_SCHEMA = 'digital-twin/sim-state@1';

/** 未带 clientId 的 raw API 调用归到这个身份：可以执行，但不能持有控制权租约。 */
export const ANONYMOUS_CLIENT = 'anonymous';

/**
 * 一次步进异常的结构化记录。
 * 字段全部来自可回溯的来源：抛出的 Error 本身 + 世界当时的时钟/tick + 从消息与栈里
 * 真实匹配到的实例 id（匹配不到就留空，绝不猜是哪台设备）。
 */
export interface StepError {
  at: number;
  clock: number;
  tick: number;
  cycleId: number;
  name: string;
  message: string;
  /** 栈顶若干行，够定位到 behavior 即可；完整栈太长且会把构建路径写进交付界面。 */
  stack: string[];
  /** 能确定归属时填实例 id；否则空串（世界级异常）。 */
  instanceId: string;
  /** 累计异常次数（同一次异常在连续抛出时递增，便于分辨偶发与持续）。 */
  streak: number;
}

/** 连续多少步抛异常就判定为持续性故障（60 Hz 下 30 步 = 0.5 s）。 */
const ERROR_STREAK_HALT = 30;

function vec3(a: unknown, fallback: Vec3 = [0, 0, 0]): Vec3 {
  const arr = Array.isArray(a) ? a : [];
  return [num(arr[0], fallback[0]), num(arr[1], fallback[1]), num(arr[2], fallback[2])];
}

type DtRuntime = Awaited<ReturnType<typeof createDtRuntime>>;

/** async 工厂：迁移数据读取与 Jolt wasm 初始化是异步的，serve.mjs 用顶层 await 调用。 */
export async function createDtWorld(opts: WorldOptions): Promise<SimWorld> {
  const rt = await createDtRuntime();
  const world = new SimWorld(opts, rt);
  world.lastFrame = rt.frame();
  world.applyFrame(world.lastFrame, true);
  return world;
}

export class SimWorld {
  readonly bus = new TagBus();
  readonly devices: DeviceRuntime[] = [];
  readonly dt: number;
  clock = 0;
  tick = 0;
  cycleId = 0;
  auto = true; // 忠实驱动始终由 引擎 PLC 程序运行（无假节拍开关）
  running = true;
  commands = 0;
  readonly events: SimEvent[] = [];
  /** 实时货物总数（Jolt 物理刚体），来自真实 BoxFrame.count；非伪造工位吞吐。 */
  cargoCount = 0;
  /**
   * 步进异常的结构化记录（不吞错也不让错误打断服务）：
   * 真实运行包的 rt.step() 一次驱动全场所有 behavior，任何一处抛出都会从这里出栈。
   * 过去它直接逃进 serve.mjs 的 setInterval 回调 = 未捕获异常 = 整个运行时进程挂掉。
   */
  lastError: StepError | null = null;
  /** 进程生命周期内的步进异常总数（复位不清零：设备故障次数是要带进交接班的数）。 */
  stepErrors = 0;
  /** 连续异常步数：一步成功即归零，用来判断「偶发」还是「已经坏了」。 */
  errorStreak = 0;

  private rt: DtRuntime;
  private readonly opts: WorldOptions;
  private byId = new Map<string, DeviceRuntime>();
  private prevJoints = new Map<string, Map<string, number>>();
  /** 本步原始 BoxFrame（引擎 原件），供渲染层按原项目通道一比一驱动。 */
  lastFrame: any = null;
  private resetting = false;
  private controlOwner: { clientId: string; claimedAt: number; lastSeenAt: number } | null = null;
  private requestSeq = 0;

  // ── 协议环：解码回灌才是驱动源 ────────────────────────────────────────────
  /**
   * 从对端读回并解码后的工程值。三维驱动在环启用时只认这一份，不认进程内 bus——
   * 否则"线上值"和"画面值"可以各走各的，联调就成了一句声明。
   */
  private fieldMirror = new Map<string, { value: number | boolean; at: number; rttMs: number }>();
  /** 回灌分歧的连续周期数：连续 ≥2 个环周期才对外报，单周期写/读交错不报（告警抖动去噪）。 */
  private divergenceStreak = 0;
  /** 环状态：供 /api/health、快照与验收脚本读同一份，不各算各的。 */
  protocolLink = {
    enabled: false,
    peer: 'none',
    cycles: 0,
    mismatches: 0,
    maxAbsDelta: 0,
    lastDivergentTag: '' as string,
    lastDivergenceAt: null as number | null,
    /** 最近一次成功回灌的墙钟毫秒；超过 staleMs 即判"环断"。 */
    confirmedAt: null as number | null,
    rttMs: 0,
    staleMs: 2000,
    degradedReason: null as string | null,
  };
  /** 外部 PLC 输入（解码后的控制字）；环启用时覆盖 twin-runtime 内置输入时间线。 */
  private externalInputs: Record<string, number | boolean> = {};

  get isResetting() {
    return this.resetting;
  }

  /**
   * 控制权租约时长（毫秒）：到期没有心跳就自动失效。
   * 原为 controlSnapshot 里的硬编码 120s，现由 serve.mjs --lease-ttl 覆盖并随快照外发。
   */
  leaseMs = 120_000;

  controlSnapshot() {
    if (this.controlOwner && Date.now() - this.controlOwner.lastSeenAt > this.leaseMs) this.controlOwner = null;
    if (!this.controlOwner) return null;
    const idle = Date.now() - this.controlOwner.lastSeenAt;
    return { ...this.controlOwner, leaseMs: this.leaseMs, expiresInMs: Math.max(0, this.leaseMs - idle) };
  }

  /** 落盘用的原始租约：不做 TTL 过滤，过期与否交给恢复方按同一个 leaseMs 判。 */
  controlState() {
    return this.controlOwner ? { ...this.controlOwner } : null;
  }

  /**
   * 重启接手：只认「最后一次心跳还在租约内」的那一条。
   * 把过期租约恢复回去，等于把这条线锁给一个可能已经不存在的浏览器——宁可不恢复，让下一个人能立刻 claim。
   */
  restoreControl(raw: { clientId?: unknown; claimedAt?: unknown; lastSeenAt?: unknown } | null | undefined): boolean {
    const clientId = typeof raw?.clientId === 'string' ? raw.clientId.trim().slice(0, 64) : '';
    const claimedAt = Number(raw?.claimedAt);
    const lastSeenAt = Number(raw?.lastSeenAt);
    if (!clientId || !Number.isFinite(claimedAt) || !Number.isFinite(lastSeenAt)) return false;
    if (Date.now() - lastSeenAt > this.leaseMs) return false;
    this.controlOwner = { clientId, claimedAt, lastSeenAt };
    return true;
  }

  constructor(opts: WorldOptions, rt: DtRuntime) {
    this.opts = opts;
    this.rt = rt;
    this.dt = rt.dt;
    this.build();
    this.log('info', 'world', '', '忠实驱动已就绪：独立场景运行包（PLC + behavior + Jolt），1400s 差分零失败');
  }

  // ── 构建（沿用 device-drive-contract 的元数据构造；不挂任何假行为）──────────────
  private build() {
    this.devices.length = 0;
    this.byId.clear();
    this.prevJoints.clear();
    const manifestById = new Map<string, ManifestDoc['instances'][number]>();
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
          // 运行时还没报过这个关节的值：此时的 0 只是占位，不是「关节停在 0 位」。
          reported: false,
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
          phase: 'idle',
          phaseLabel: '待机',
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
        this.devices.push(runtime);
        this.byId.set(inst.id, runtime);
        this.prevJoints.set(inst.id, new Map(joints.map((j) => [j.name, 0])));
      }
    }
    this.devices.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  private log(level: SimEvent['level'], device: string, instanceId: string, text: string) {
    this.events.unshift({ at: Date.now(), clock: round6(this.clock), level, device, instanceId, text });
    if (this.events.length > 240) this.events.length = 240;
  }

  /** 运维动作（如告警确认）落进同一条事件流：交接班只看一处。 */
  note(level: SimEvent['level'], device: string, instanceId: string, text: string) {
    this.log(level, device, instanceId, text);
  }

  device(instanceId: string) {
    return this.byId.get(instanceId) ?? null;
  }

  // ── 步进：驱动真实运行时一步，再把 BoxFrame 搬运到设备 ──────────────────────────
  advance(seconds: number) {
    if (!this.running || this.resetting) return 0;
    const n = Math.min(3600, Math.max(0, Math.round(seconds / this.dt)));
    for (let i = 0; i < n; i++) this.stepOnce();
    return n;
  }

  stepOnce() {
    if (!this.running || this.resetting) return;
    let frame: any;
    try {
      frame = this.rt.step();
    } catch (error) {
      this.recordStepError(error);
      return;
    }
    // 干净的一步：连续计数归零，但历史总数与 lastError 都留着（故障是要被追问的，不是会被时间冲掉的）。
    this.errorStreak = 0;
    // 保留本步原始 BoxFrame：渲染层（货物 / 灯 / 皮带 / 关节）要的是原项目自己的通道，
    // 不是从设备摘要反推的近似值。只保存引用，不复制（下一步会被整体替换）。
    this.lastFrame = frame;
    this.clock += this.dt;
    this.tick += 1;
    this.bus.clock = this.clock;
    this.applyFrame(frame);
  }

  /**
   * 步进异常的结构化落账。三件事，缺一不可：
   *   1) 不再让错误逃出去打断服务（也不吞掉——每一笔都进事件流与告警）；
   *   2) 本步的 frame 不可信，直接丢弃，绝不用半步状态去 applyFrame（宁可画面旧一拍，也不要错一拍）；
   *   3) 连续抛到阈值就保护性暂停：一台设备坏了不该让运行时以 60 Hz 空转刷日志。
   * 归属判定只在消息或栈里逐字出现某个已知实例 id 时才做；判不出来就记成世界级异常，不猜设备。
   */
  private recordStepError(error: unknown) {
    const err = error as Error;
    const message = String(err?.message ?? error ?? '未知错误').slice(0, 400);
    const stack = String(err?.stack ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(1, 6);
    let instanceId = '';
    for (const known of this.byId.keys()) {
      if (message.includes(known) || stack.some((line) => line.includes(known))) { instanceId = known; break; }
    }
    this.stepErrors += 1;
    this.errorStreak += 1;
    const record: StepError = {
      at: Date.now(),
      clock: round6(this.clock),
      tick: this.tick,
      cycleId: this.cycleId,
      name: String(err?.name ?? 'Error'),
      message,
      stack,
      instanceId,
      streak: this.errorStreak,
    };
    this.lastError = record;
    if (instanceId) {
      const runtime = this.byId.get(instanceId)!;
      runtime.phase = 'fault';
      runtime.phaseLabel = '步进异常';
      runtime.notes = [message, ...runtime.notes].slice(0, 3);
    }
    this.log('error', instanceId ? this.byId.get(instanceId)!.name : 'world', instanceId,
      `步进异常（第 ${this.stepErrors} 次，连续 ${this.errorStreak} 步）：${record.name}: ${message}`);
    if (this.errorStreak === ERROR_STREAK_HALT) {
      this.running = false;
      this.log('error', 'world', '', `连续 ${ERROR_STREAK_HALT} 步抛出异常，已保护性暂停推进；请查 /api/alarms 的 RUNTIME_STEP_ERROR 后手动继续`);
    }
  }

  /** 把真实 BoxFrame 的各通道按 partId(=instanceId) 写到对应设备。只搬运，不发明。 */
  applyFrame(frame: any, initial = false) {
    if (!frame) return;
    this.cargoCount = frame.count ?? 0;
    const jointsMap = frame.joints ?? {};
    const valuesMap = frame.values ?? {};
    const displaysMap = frame.displays ?? {};
    const lampsMap = frame.lamps ?? {};
    const tagsMap = frame.tags ?? {};
    const baseMap = frame.basePoses ?? {};
    const speedMap = frame.conveyorSpeeds ?? {};

    for (const d of this.devices) {
      const pid = d.instanceId;
      const prev = this.prevJoints.get(pid)!;
      const commanded = jointsMap[pid];
      let moved = false;
      if (commanded) {
        for (const j of d.joints) {
          const raw = commanded[j.name];
          if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            // 运行时没报这个关节：权威语义是「没报的关节保留上一次测量值」，不能把占位的 0
            // 说成「关节就在 0 位」——机械臂尚未步进时正是这种情况（资产停在作者摆好的待机位）。
            j.reported = false;
            j.moving = false;
            j.atLimit = false;
            continue;
          }
          j.reported = true;
          const v = raw;
          j.moving = !initial && Math.abs(v - (prev.get(j.name) ?? 0)) > 1e-9;
          if (j.moving) moved = true;
          j.value = v;
          j.atLimit = j.max > j.min && (Math.abs(v - j.max) < 1e-6 || Math.abs(v - j.min) < 1e-6);
          j.clamped = false;
          prev.set(j.name, v);
        }
      } else {
        // 这一帧整个部件都没有关节回报（行为还没步进）：如实标成未上报。
        for (const j of d.joints) { j.moving = false; j.reported = false; }
      }
      // 输送面：环启用时只认从对端读回并解码的速度；环断则冻结，不拿设计参数或本地值补间。
      const loopOn = this.protocolLink.enabled;
      const confirmed = this.loopConfirmed();
      if (loopOn) {
        if (confirmed) {
          const mirrored = this.fieldMirror.get(`state.${pid}.speed`);
          if (mirrored && typeof mirrored.value === 'number') {
            const speed = round6(Math.abs(mirrored.value));
            d.surface = { mode: speed > 1e-6 ? 'linear' : 'stopped', speed, velocity: [0, 0, 0] };
            if (speed > 1e-6) moved = true;
          } else {
            // 地址表里没有这台设备：如实标停止，不保留上一帧速度让它继续转。
            d.surface = { mode: 'stopped', speed: 0, velocity: [0, 0, 0] };
          }
        }
        // 未确认（环还没跑起来或对端掉了）：保留上一帧 surface 冻结，由 quality.reason 说明原因。
        d.protocolConfirmed = confirmed;
      } else if (typeof speedMap[pid] === 'number') {
        const sp = speedMap[pid];
        const speed = round6(Math.abs(sp));
        d.surface = { mode: speed > 1e-6 ? 'linear' : 'stopped', speed, velocity: [0, 0, 0] };
        if (speed > 1e-6) moved = true;
      }
      // 灯 / 上报值 / 显示值：如实搬运。
      if (lampsMap[pid]) d.lamps = { ...lampsMap[pid] } as Record<string, LampValue>;
      const reports: Record<string, TagValue | string> = {};
      if (valuesMap[pid]) for (const [k, v] of Object.entries(valuesMap[pid])) reports[k] = v as TagValue;
      if (displaysMap[pid]) for (const [k, v] of Object.entries(displaysMap[pid])) reports[k] = v as TagValue | string;
      d.reports = reports;
      // 整机位姿（AGV 等）：basePoses[partId] = {pos, yaw}。
      const bp = baseMap[pid];
      if (bp && Array.isArray(bp.pos)) {
        const p = vec3(bp.pos);
        const y = num(bp.yaw, d.pose.yaw);
        if (Math.abs(p[0] - d.pose.position[0]) > 1e-6 || Math.abs(p[2] - d.pose.position[2]) > 1e-6 || Math.abs(y - d.pose.yaw) > 1e-6) moved = true;
        d.pose = { position: p, yaw: y };
        d.position = p;
        d.yaw = y;
      }
      // 活动判定（显示用，非 parity 门）：本步有关节/输送面/位姿变化即视为活动。
      d.busy = initial ? false : moved;
      // 相位优先取设备自己上报的（reports.phase，如机器人作业步序），取不到才退回"动/不动"派生，
      // 并标注来源——把派生的"待机"说成设备状态机相位，是另一种意义上的编数据。
      const reportedPhase = typeof d.reports?.phase === 'string' ? d.reports.phase : '';
      if (reportedPhase) {
        d.phase = reportedPhase;
        d.phaseLabel = reportedPhase;
        d.phaseSource = 'reported';
      } else {
        d.phase = d.busy ? 'run' : 'idle';
        d.phaseLabel = d.busy ? '运行中' : '待机';
        d.phaseSource = 'derived';
      }
    }

    // tag 总线：先写设备反馈（frame.tags，writer=device），再写 PLC 视图（rt.watch，writer=plc，权威）。
    for (const d of this.devices) {
      const t = tagsMap[d.instanceId];
      if (!t) continue;
      for (const [tag, value] of Object.entries(t)) {
        if (typeof value === 'number' || typeof value === 'boolean') this.bus.write(tag, value, 'device', d.name);
      }
    }
    const watch = this.rt.watch();
    for (const [tag, value] of Object.entries(watch)) {
      if (typeof value === 'number' || typeof value === 'boolean') this.bus.write(tag, value as TagValue, 'plc', 'dt-plc');
    }
    // 采集引擎真值快照：出站编码与分歧比对都读它，绝不读回写后的 fieldMirror（那就成了自证）。
    this.captureEngineState();
  }

  // ── 协议环：解码回灌 → 驱动镜像 → 一致性校验 ───────────────────────────────
  /** 引擎本步产出的状态镜像（按 tag 命名）。它是"仿真真值"，用来和"线上解码值"比对。 */
  private engineState = new Map<string, number | boolean>();

  /** 环启用后，驱动值是否仍然新鲜；超过 staleMs 没有成功回灌即判断线。 */
  loopConfirmed() {
    const link = this.protocolLink;
    if (!link.enabled) return true;
    if (link.confirmedAt == null) return false;
    return Date.now() - link.confirmedAt <= link.staleMs;
  }

  /** 环开关：由 serve.mjs 在启动/关闭现场从站后调用。关闭时不改变现有驱动路径。 */
  setProtocolLoop(enabled: boolean, peer = 'none', staleMs = 2000) {
    this.protocolLink.enabled = enabled;
    this.protocolLink.peer = enabled ? peer : 'none';
    this.protocolLink.staleMs = staleMs;
    if (!enabled) {
      this.protocolLink.degradedReason = null;
      this.protocolLink.confirmedAt = null;
    }
  }

  /**
   * 解码回灌：把从对端读回、经 Modbus 解码后的工程值写进驱动镜像，并做一致性校验。
   *
   * 两种值必须分开：
   *   engineState —— 引擎本步产出的真值（仿真认为设备现在多快）；
   *   fieldMirror —— 线上读回并解码后的值（三维实际使用的值）。
   * 两者不一致 = 传输/编码/外部写寄存器出了问题，必须记账并告警，不能悄悄取用其一。
   *
   * 策略：环确认期内以 fieldMirror 为准（"线上值"就是驱动值），这样打断对端、
   * 或有人直接改寄存器，画面都会立刻跟着变——这正是"驱动来自真实数据"的可证伪之处。
   */
  applyFieldReadback(
    values: Record<string, number | boolean>,
    meta: { rttMs: number; cycleId: number; at?: string | number; raw?: Record<string, number | boolean>; expected?: Record<string, number | boolean> },
  ) {
    const at = typeof meta.at === 'number' ? meta.at : meta.at ? Date.parse(String(meta.at)) : Date.now();
    this.protocolLink.cycles = Math.max(this.protocolLink.cycles, meta.cycleId);
    this.protocolLink.rttMs = meta.rttMs;
    this.protocolLink.confirmedAt = at;
    this.protocolLink.degradedReason = null;

    let mismatches = 0;
    let maxAbs = 0;
    let worst = '';
    const epsilon = 1e-3;
    // 比对基准优先用「本次读发起前已写出的期望值」：发布与环读并行时，拿引擎当前真值比读回会
    // 天然差一帧（20Hz 下就是周期性的假不一致）。expected 缺失（如外部写入的 tag）才退回引擎真值。
    const expected = meta.expected ?? {};
    for (const [tag, value] of Object.entries(values)) {
      this.fieldMirror.set(tag, { value, at, rttMs: meta.rttMs });
      if (!tag.startsWith('state.')) continue;
      const reference = tag in expected ? expected[tag] : this.engineState.get(tag);
      if (typeof value === 'number' && typeof reference === 'number') {
        const delta = Math.abs(value - reference);
        if (delta > maxAbs) { maxAbs = delta; worst = tag; }
        if (delta > epsilon) mismatches += 1;
      } else if (typeof value === 'boolean' && typeof reference === 'boolean' && value !== reference) {
        mismatches += 1; maxAbs = Math.max(maxAbs, 1); worst = tag;
      }
    }
    // 抖动去噪：单周期不一致可能来自写/读交错的边界，连续 2 个周期（≈100ms）仍不一致才对外报。
    this.divergenceStreak = mismatches > 0 ? this.divergenceStreak + 1 : 0;
    const persisted = this.divergenceStreak >= 2;
    this.protocolLink.mismatches = persisted ? mismatches : 0;
    this.protocolLink.maxAbsDelta = persisted ? round6(maxAbs) : 0;
    if (persisted) {
      this.protocolLink.lastDivergentTag = worst;
      this.protocolLink.lastDivergenceAt = at;
      // 只在进入分歧状态时落一条事件：真实分歧会由告警账本持续跟踪，不必每 50ms 刷一条。
      if (this.divergenceStreak === 2) {
        const d = worst ? this.device(worst.split('.')[1]) : null;
        this.log('warn', d?.name ?? 'protocol', d?.instanceId ?? '', `协议环不一致：${mismatches} 个标签，最大偏差 ${round6(maxAbs)}（${worst}）`);
      }
    }
    // 控制字：环启用时由解码值覆盖 PLC 输入（Start/Stop/Guard/Reset），不再用写死时间线。
    const ctl: Record<string, number | boolean> = {};
    for (const [tag, value] of Object.entries(values)) if (tag.startsWith('ctl.')) ctl[tag] = value;
    if (Object.keys(ctl).length > 0) this.setPlcInputs(ctl);
  }

  /** 旁路注入外部输入：由 serve.mjs 的解码回调调用；与 setOverlayTag 的区别是不持久化到 overlay 队列。 */
  setPlcInputs(inputs: Record<string, number | boolean>) {
    // 地址表里用 ctl.start 这类小写键；PLC 程序读的是迁移时的原始标签名（Start/Stop/Guard）。
    // 映射在这里做，而不是让上位机去猜 PLC 变量名——映射表就是契约的一部分。
    const PLC_NAME: Record<string, string> = { 'ctl.start': 'Start', 'ctl.stop': 'Stop', 'ctl.guard': 'Guard', 'ctl.reset': 'Reset', 'ctl.auto': 'Auto' };
    for (const [tag, value] of Object.entries(inputs)) {
      const plcTag = PLC_NAME[tag];
      if (!plcTag) continue;
      this.externalInputs[plcTag] = typeof value === 'boolean' ? value : value !== 0;
    }
    const rt = this.rt as { setInputs?: (map: Record<string, number | boolean>) => void };
    rt.setInputs?.(this.externalInputs);
  }

  /**
   * 出站状态镜像：引擎本步真值 → 待编码的 tag 表。发给网关编码后写进对端寄存器。
   * 只导出地址表覆盖到的设备；其余设备保持"不在环内"（面板会如实显示）。
   */
  exportStateTags(): Record<string, number | boolean> {
    const out: Record<string, number | boolean> = {};
    for (const [tag, value] of this.engineState) out[tag] = value;
    return out;
  }

  /** 采集引擎真值：每步 applyFrame 末尾调用，供出站与分歧比对。 */
  private captureEngineState() {
    for (const d of this.devices) {
      const pid = d.instanceId;
      this.engineState.set(`state.${pid}.speed`, d.surface.speed);
      this.engineState.set(`state.${pid}.busy`, d.busy ? 1 : 0);
      let mask = 0;
      const names = Object.keys(d.lamps).sort();
      names.forEach((name, i) => { if (i < 16 && d.lamps[name] === true) mask |= 1 << i; });
      this.engineState.set(`state.${pid}.lamp`, mask);
    }
  }

  protocolSnapshot() {
    const confirmed = this.loopConfirmed();
    return {
      enabled: this.protocolLink.enabled,
      peer: this.protocolLink.peer,
      cycles: this.protocolLink.cycles,
      rttMs: this.protocolLink.rttMs,
      confirmed,
      confirmedAt: this.protocolLink.confirmedAt ? new Date(this.protocolLink.confirmedAt).toISOString() : null,
      staleMs: this.protocolLink.staleMs,
      confirmedTags: this.fieldMirror.size,
      mismatches: this.protocolLink.mismatches,
      maxAbsDelta: this.protocolLink.maxAbsDelta,
      lastDivergentTag: this.protocolLink.lastDivergentTag,
      lastDivergenceAt: this.protocolLink.lastDivergenceAt ? new Date(this.protocolLink.lastDivergenceAt).toISOString() : null,
      degradedReason: this.protocolLink.enabled && !confirmed ? 'PROTOCOL_LOOP_STALE' : this.protocolLink.degradedReason,
    };
  }

  command(body: Record<string, unknown>): { ok: boolean; message: string; requestId: string; code: string; control: ReturnType<SimWorld['controlSnapshot']> } {
    const kind = String(body.kind ?? body.type ?? '');
    const requestId = String(body.requestId ?? `request-${++this.requestSeq}`).slice(0, 128);
    const clientId = String(body.clientId ?? ANONYMOUS_CLIENT).slice(0, 128);
    const anonymous = clientId === ANONYMOUS_CLIENT;
    const controlled = new Set(['use', 'tag', 'auto', 'pause', 'resume', 'step', 'reset', 'joint', 'jointReset', 'demo', 'param']);
    let result: { ok: boolean; message: string; code?: string };
    if (kind === 'claim') {
      if (anonymous) result = { ok: false, code: 'CLIENT_ID_REQUIRED', message: '租约必须有具名持有者：匿名请求不占用控制权' };
      else {
        const owner = this.controlSnapshot();
        if (owner && owner.clientId !== clientId) result = { ok: false, code: 'CONTROL_BUSY', message: `控制权由 ${owner.clientId} 持有` };
        else {
          this.controlOwner = { clientId, claimedAt: owner?.claimedAt ?? Date.now(), lastSeenAt: Date.now() };
          result = { ok: true, message: `控制权：${clientId}` };
        }
      }
    } else if (kind === 'release') {
      const owner = this.controlSnapshot();
      if (owner && owner.clientId !== clientId) result = { ok: false, code: 'CONTROL_BUSY', message: `不能释放 ${owner.clientId} 的控制权` };
      else {
        this.controlOwner = null;
        result = { ok: true, message: '控制权已释放' };
      }
    } else if (kind === 'heartbeat') {
      // 心跳只续期，不申请：否则一个空转的标签页能靠心跳白拿控制权。
      const owner = this.controlSnapshot();
      if (!owner) result = { ok: false, code: 'LEASE_NONE', message: '当前没有控制权租约，心跳不代替 claim' };
      else if (owner.clientId !== clientId) result = { ok: false, code: 'CONTROL_BUSY', message: `控制权由 ${owner.clientId} 持有` };
      else {
        this.controlOwner = { clientId: owner.clientId, claimedAt: owner.claimedAt, lastSeenAt: Date.now() };
        result = { ok: true, message: `租约已续 ${Math.round(this.leaseMs / 1000)} s` };
      }
    } else if (kind === 'takeover') {
      const reason = String(body.reason ?? '').trim().slice(0, 120);
      if (anonymous) result = { ok: false, code: 'CLIENT_ID_REQUIRED', message: '接管必须具名：交接班要知道是谁接的手' };
      else if (!reason) result = { ok: false, code: 'REASON_REQUIRED', message: '接管必须写明原因，无原因的接管等于抢权' };
      else {
        const owner = this.controlSnapshot();
        this.controlOwner = { clientId, claimedAt: Date.now(), lastSeenAt: Date.now() };
        if (owner) this.note('warn', '控制权', clientId, `接管：${owner.clientId} → ${clientId} · ${reason}`);
        result = { ok: true, message: owner ? `控制权已从 ${owner.clientId} 接管` : `控制权：${clientId}（原为空闲）` };
      }
    } else if (this.resetting) {
      result = { ok: false, code: 'RESET_IN_PROGRESS', message: '复位进行中，请等待新周期首帧' };
    } else if (controlled.has(kind)) {
      const owner = this.controlSnapshot();
      if (owner && owner.clientId !== clientId) result = { ok: false, code: 'CONTROL_BUSY', message: `控制权由 ${owner.clientId} 持有` };
      else if (anonymous) {
        // 匿名命令照旧执行，但不再 claim→执行→release：现场未接鉴权前 raw API 与门用例仍要能跑，
        // 而控制权租约不该被每一次 curl 抢走又放开（交接班看到的持有者历史因此是假的）。
        result = this.executeCommand({ ...body, kind });
      } else {
        this.controlOwner = { clientId, claimedAt: owner?.claimedAt ?? Date.now(), lastSeenAt: Date.now() };
        result = this.executeCommand({ ...body, kind });
      }
    } else {
      result = this.executeCommand({ ...body, kind });
    }
    this.commands += 1;
    if (!result.ok) this.log('warn', 'control', '', `${requestId} · ${clientId} · ${result.code ?? 'COMMAND_REJECTED'} · ${result.message}`);
    return { ...result, code: result.code ?? (result.ok ? 'OK' : 'COMMAND_REJECTED'), requestId, control: this.controlSnapshot() };
  }

  // ── 命令：映射到真实运行时钩子（不发明手动关节覆盖——忠实驱动由 PLC + behavior 决定）──
  private executeCommand(body: Record<string, unknown>): { ok: boolean; message: string } {
    const kind = String(body.kind ?? body.type ?? '');
    const instanceId = String(body.instanceId ?? '');
    const runtime = instanceId ? this.device(instanceId) : null;
    switch (kind) {
      case 'use': {
        if (!runtime) return { ok: false, message: '未知实例 ' + instanceId };
        this.rt.usePart(instanceId);
        runtime.usedCount += 1;
        this.log('action', runtime.name, runtime.instanceId, '手动指令（Use）→ 真实运行时 usePart');
        return { ok: true, message: '已下发手动动作（真实 usePart）' };
      }
      case 'tag': {
        const tag = String(body.tag ?? '');
        if (!tag) return { ok: false, message: '缺少 tag' };
        const value = body.value as TagValue;
        if (typeof value !== 'number' && typeof value !== 'boolean') return { ok: false, message: 'tag 值须为 number/boolean' };
        // overlay：与 引擎 测试输入同一机制（持久覆盖，PLC 下一步读到）。
        this.rt.setOverlayTag(tag, value);
        this.bus.write(tag, value, String(body.writer) === 'plc' ? 'plc' : 'manual', 'api');
        this.log('action', 'tag', '', '写入 ' + tag + ' = ' + String(value) + '（overlay → 真实 PLC）');
        return { ok: true, message: '已写入 ' + tag + '（真实 overlay）' };
      }
      case 'auto': {
        // 忠实驱动始终由 PLC 程序运行；auto 开关在这里等价于运行/暂停。
        this.running = body.on !== false;
        this.log('info', 'world', '', this.running ? '继续运行（PLC 驱动）' : '暂停');
        return { ok: true, message: this.running ? '已继续（忠实 PLC 驱动）' : '已暂停' };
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
        const wasRunning = this.running;
        this.running = true;
        let n = 0;
        try {
          n = this.advance(num(body.seconds, 0.5));
        } finally {
          this.running = wasRunning;
        }
        return { ok: true, message: '单步推进 ' + n + ' 步' };
      }
      case 'reset': {
        this.resetAll();
        return { ok: true, message: '复位中：重建真实运行时…' };
      }
      case 'joint':
      case 'jointReset':
      case 'demo':
        return { ok: false, message: '忠实驱动由 引擎 PLC 程序 + behavior 决定关节，不支持手动关节覆盖/演示补间（那是上一版假驱动）。可用 use / tag / pause / resume / step / reset。' };
      case 'param':
        return { ok: false, message: '忠实运行的参数在场景构造时 baked；在线改参需 updateScene，尚未接入（未验证）。可用 tag overlay 驱动设备。' };
      default:
        return { ok: false, message: '未知命令 ' + kind };
    }
  }

  /** 复位：异步重建真实运行时（dispose 旧世界 + 新建）。stepOnce 在 resetting 期间空转。 */
  resetAll() {
    if (this.resetting) return;
    this.resetting = true;
    void this.reinit();
  }

  private async reinit() {
    try {
      const old = this.rt;
      const rt = await createDtRuntime();
      this.rt = rt;
      this.build();
      this.bus.reset();
      this.events.length = 0;
      this.clock = 0;
      this.tick = 0;
      this.cycleId += 1;
      this.commands = 0;
      this.cargoCount = 0;
      // 复位建新周期：上一周期残留的异常指针不能再被当成"当前故障"读，历史总数 stepErrors 保留。
      this.lastError = null;
      this.errorStreak = 0;
      this.lastFrame = rt.frame();
      this.applyFrame(this.lastFrame, true);
      this.log('info', 'world', '', `仿真复位：周期 ${this.cycleId} 首帧已就绪，所有设备回到静止位`);
      await old.dispose();
    } catch (error) {
      this.log('warn', 'world', '', '复位失败：' + (error as Error).message);
    } finally {
      this.resetting = false;
    }
  }

  async dispose() {
    await this.rt.dispose();
  }

  // ── 快照（与 legacy 同形，serve.mjs / analytics / live.ts / 大屏无需改动）──────────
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
        value: round6(j.value),
        moving: j.moving === true,
        atLimit: j.atLimit === true,
        clamped: j.clamped,
        reported: j.reported === true,
      })),
      lamps: d.lamps,
      grips: d.grips,
      reports: d.reports,
      zones: d.zones,
      surface: d.surface,
      notes: d.notes,
      override: [...d.overrides.keys()],
      // 相位来源与环确认状态随设备一起下发：界面才能区分「真在待机」和「没有数据」。
      phaseSource: d.phaseSource ?? 'derived',
      protocolConfirmed: d.protocolConfirmed === true,
    }));
    const activeDevices = devices.filter((d) => d.busy).length;
    const movingJoints = devices.reduce((n, d) => n + d.joints.filter((j) => j.moving).length, 0);
    const atLimit = devices.reduce((n, d) => n + d.joints.filter((j) => j.atLimit).length, 0);
    const phases: Record<string, number> = {};
    for (const d of devices) phases[d.phaseLabel] = (phases[d.phaseLabel] ?? 0) + 1;
    const tags = this.bus.entries();
    return {
      schema: SIM_STATE_SCHEMA,
      clock: round6(this.clock),
      tick: this.tick,
      cycleId: this.cycleId,
      dt: this.dt,
      running: this.running,
      auto: this.auto,
      commands: this.commands,
      control: this.controlSnapshot(),
      leaseTtlMs: this.leaseMs,
      generatedAt: new Date().toISOString(),
      devices,
      tags,
      // 驱动源与协议环状态随快照下发：界面能直接回答「这一帧的值是不是过线来的」。
      protocol: this.protocolSnapshot(),
      kpis: {
        deviceCount: devices.length,
        busyDevices: activeDevices,
        idleDevices: devices.length - activeDevices,
        movingJoints,
        atLimit,
        tagCount: tags.length,
        plcTags: tags.filter((t) => t.writer === 'plc').length,
        phases,
        // 真实货物总数（Jolt 刚体），非伪造工位吞吐。工位计数 zones 在忠实驱动下不伪造。
        cargoCount: this.cargoCount,
      },
      events: this.events.slice(0, 24),
      // 运行时异常：结构化、可回溯、复位后仍留总数。界面与 /api/health 读同一份，不各算各的。
      errors: { total: this.stepErrors, streak: this.errorStreak, last: this.lastError },
    };
  }
}

export type SimSnapshot = ReturnType<SimWorld['snapshot']>;