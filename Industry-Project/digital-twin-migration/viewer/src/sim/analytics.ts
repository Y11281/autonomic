// 聚合分析层 —— 分类目录、KPI 指标、告警、场景统计、趋势缓冲。
//
// 这一层被两处同时使用，保证"服务端接口"和"纯静态部署时的浏览器内仿真"给出同一份数值：
//   · viewer/serve.mjs          —— Node 直接 import 本文件，用于 /api/catalog|metrics|alarms|scene|trends
//   · viewer/src/sim/local-source.ts —— 无后端时在页面内构建同一世界并复用同一套聚合
// 只读 DeviceRuntime，不改任何设备状态，因此不会影响仿真结果。

import { num, type DeviceRuntime } from './engine.ts';
import type { SimWorld } from './world.ts';
import { packRawFrame } from './raw-frame.ts';
import type { AlarmLedger } from './alarm-ledger.ts';

export interface FamilyRule {
  id: string;
  label: string;
  match: RegExp;
  tone: string;
}

// 设备族按包编号/名称匹配：这些字符串来自真实契约（packageId 与实例名），不是猜测的行业术语。
export const FAMILY_RULES: FamilyRule[] = [
  { id: 'sorting', label: '分拣与转向', match: /diverter|blade-stop|pusher|sorter|plow|stop/i, tone: 'cyan' },
  { id: 'palletizing', label: '码垛与包装', match: /six-axis|robot|stretch|wrapper|pallet-dispenser|palletizer/i, tone: 'violet' },
  { id: 'conveying', label: '输送与转运', match: /conveyor|chain-transfer|turntable|flex|roller|belt/i, tone: 'blue' },
  { id: 'handling', label: '搬运与车辆', match: /agv|truck|lift|forklift/i, tone: 'green' },
  { id: 'safety', label: '安全与门禁', match: /safety|gate|guard|light-curtain/i, tone: 'amber' },
];

export const ZONE_RULES: { id: string; label: string; match: RegExp }[] = [
  { id: 'inbound', label: '入库区', match: /trailer|infeed|supply/i },
  { id: 'production', label: '生产区', match: /layer|row stop|cell|palletizer|wrapper|dispenser|turntable|flex/i },
  { id: 'outbound', label: '出库区', match: /outfeed|rack|shipping/i },
];

export function familyOf(device: DeviceRuntime) {
  const probe = device.packageId + ' ' + device.name;
  const hit = FAMILY_RULES.find((rule) => rule.match.test(probe));
  return hit ? { id: hit.id, label: hit.label, tone: hit.tone } : { id: 'other', label: '其他设备', tone: 'slate' };
}

export function zoneOf(device: DeviceRuntime) {
  const probe = device.packageId + ' ' + device.name;
  const hit = ZONE_RULES.find((rule) => rule.match.test(probe));
  return hit ? { id: hit.id, label: hit.label } : { id: 'shop', label: '车间通用' };
}

export function stateOf(device: DeviceRuntime): 'fault' | 'limit' | 'busy' | 'idle' {
  if (device.phase === 'fault') return 'fault';
  if (device.joints.some((joint) => joint.atLimit === true)) return 'limit';
  return device.busy ? 'busy' : 'idle';
}

export interface CatalogItem {
  instanceId: string;
  deviceKey: string;
  name: string;
  packageId: string;
  kind: string;
  phase: string;
  phaseLabel: string;
  busy: boolean;
  fault: boolean;
  atLimit: boolean;
  joints: number;
  family: string;
  zone: string;
  state: string;
}

export function buildCatalog(world: SimWorld) {
  const families = new Map<string, { id: string; label: string; tone: string; devices: CatalogItem[] }>();
  const zones = new Map<string, { id: string; label: string; devices: CatalogItem[] }>();
  const states = {
    busy: { id: 'busy', label: '运行中', devices: [] as CatalogItem[] },
    idle: { id: 'idle', label: '待机', devices: [] as CatalogItem[] },
    limit: { id: 'limit', label: '限位', devices: [] as CatalogItem[] },
    fault: { id: 'fault', label: '异常', devices: [] as CatalogItem[] },
  };
  for (const device of world.devices) {
    const family = familyOf(device);
    const zone = zoneOf(device);
    const state = stateOf(device);
    const item: CatalogItem = {
      instanceId: device.instanceId,
      deviceKey: device.deviceKey,
      name: device.name,
      packageId: device.packageId,
      kind: device.kind,
      phase: device.phase,
      phaseLabel: device.phaseLabel,
      busy: device.busy,
      fault: device.phase === 'fault',
      atLimit: device.joints.some((joint) => joint.atLimit === true),
      joints: device.joints.length,
      family: family.id,
      zone: zone.id,
      state,
    };
    if (!families.has(family.id)) families.set(family.id, { id: family.id, label: family.label, tone: family.tone, devices: [] });
    families.get(family.id)!.devices.push(item);
    if (!zones.has(zone.id)) zones.set(zone.id, { id: zone.id, label: zone.label, devices: [] });
    zones.get(zone.id)!.devices.push(item);
    states[state].devices.push(item);
  }
  const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, 'zh-Hans-CN');
  return {
    schema: 'digital-twin/sim-catalog@1',
    clock: Number(world.clock.toFixed(3)),
    total: world.devices.length,
    families: [...families.values()].sort(byLabel),
    zones: [...zones.values()].sort(byLabel),
    states: Object.values(states),
  };
}

export type CatalogDoc = ReturnType<typeof buildCatalog>;

export function buildMetrics(world: SimWorld, startedAt: number) {
  const devices = world.devices;
  const busy = devices.filter((device) => device.busy).length;
  const faults = devices.filter((device) => device.phase === 'fault').length;
  const moving = devices.reduce((n, device) => n + device.joints.filter((joint) => joint.moving === true).length, 0);
  const atLimit = devices.reduce((n, device) => n + device.joints.filter((joint) => joint.atLimit === true).length, 0);
  const joints = devices.reduce((n, device) => n + device.joints.length, 0);
  // 工位计数：忠实驱动下 zones 从不填充，求和恒为 0。恒零指标看起来像"吞吐为零"，
  // 实际是"没采集"，所以取不到就输出 null 并标 available=false，由界面显示"不可用"。
  const zonesKnown = devices.some((device) => Object.keys(device.zones || {}).length > 0);
  const handled = devices.reduce((n, device) => n + Object.values(device.zones || {}).reduce((a, b) => a + (Number(b) || 0), 0), 0);
  const surfaces = devices.reduce((n, device) => n + (device.surface && device.surface.mode !== 'stopped' && device.surface.speed > 0 ? 1 : 0), 0);
  const uptime = Math.max(1, (Date.now() - startedAt) / 1000);
  const phases: Record<string, number> = {};
  for (const device of devices) phases[device.phaseLabel] = (phases[device.phaseLabel] || 0) + 1;
  return {
    schema: 'digital-twin/sim-metrics@1',
    clock: Number(world.clock.toFixed(3)),
    tick: world.tick,
    uptimeS: Math.round(uptime),
    deviceCount: devices.length,
    busyDevices: busy,
    idleDevices: devices.length - busy,
    faults,
    activeDevicePct: devices.length ? Number(((busy / devices.length) * 100).toFixed(1)) : 0,
    movingJoints: moving,
    jointCount: joints,
    atLimit,
    runningSurfaces: surfaces,
    handledUnits: zonesKnown ? handled : null,
    handledUnitsAvailable: zonesKnown,
    tagCount: world.bus.size,
    commands: world.commands,
    auto: world.auto,
    running: world.running,
    phases,
  };
}

export type MetricsDoc = ReturnType<typeof buildMetrics>;

/**
 * 步进异常的结构形状（由忠实驱动适配器 scene-world.ts 产生）。
 * 聚合层只声明自己要用到的字段：两套世界实现（隔离 legacy 与适配器）都能传进来，
 * 隔离 legacy 没有这些字段时告警自然不产出，不需要为此加假数据。
 */
export interface StepErrorInfo {
  at: number;
  clock: number;
  tick: number;
  cycleId: number;
  name: string;
  message: string;
  stack: string[];
  instanceId: string;
  streak: number;
}

export type AlarmSource = SimWorld & {
  lastError?: StepErrorInfo | null;
  stepErrors?: number;
  errorStreak?: number;
};

export function buildAlarms(world: AlarmSource) {
  const list: { id: string; severity: 'critical' | 'warning' | 'info'; scope: string; device: string; name: string; code: string; text: string; at: number }[] = [];
  const clock = Number(world.clock.toFixed(3));
  for (const device of world.devices) {
    if (device.phase === 'fault') {
      list.push({ id: device.instanceId + ':fault', severity: 'critical', scope: 'device', device: device.instanceId, name: device.name, code: 'DEVICE_FAULT', text: '步进异常：' + (device.notes.slice(-1)[0] || '行为抛出错误'), at: clock });
    }
    if (device.hold) {
      list.push({ id: device.instanceId + ':hold', severity: 'warning', scope: 'device', device: device.instanceId, name: device.name, code: 'DEVICE_HOLD', text: device.hold, at: clock });
    }
    for (const joint of device.joints) {
      if (joint.clamped) {
        list.push({ id: device.instanceId + ':' + joint.name + ':clamped', severity: 'warning', scope: 'joint', device: device.instanceId, name: device.name, code: 'JOINT_CLAMPED', text: joint.name + ' 指令超出限位并被截断 [' + joint.min + ', ' + joint.max + ']，当前 ' + joint.value.toFixed(3), at: clock });
      }
    }
  }
  // 世界级步进异常：真实运行包抛出并被适配器结构化落账的那一条。
  // id 固定，状态机才能把它当同一件事跟踪（连续抛异常不该刷出 120 条新告警）。
  const stepError = world.lastError;
  if (stepError) {
    list.push({
      id: 'world:stepError',
      severity: 'critical',
      scope: stepError.instanceId ? 'device' : 'world',
      device: stepError.instanceId,
      name: stepError.instanceId
        ? (world.devices.find((item) => item.instanceId === stepError.instanceId)?.name ?? stepError.instanceId)
        : '忠实驱动运行时',
      code: 'RUNTIME_STEP_ERROR',
      text: `${stepError.name}: ${stepError.message}（tick ${stepError.tick} · 仿真 ${stepError.clock.toFixed(2)} s · 连续 ${stepError.streak} 步 · 累计 ${world.stepErrors ?? 0} 次）`,
      at: clock,
    });
  }
  // 协议环：驱动值是否真的来自解码回灌。这两条告警是"画面动了但数据没走线"的可检测形式。
  const link = (world as { protocolLink?: { enabled: boolean; mismatches: number; maxAbsDelta: number; lastDivergentTag: string; lastDiversionAt?: number; confirmedAt: number | null } }).protocolLink;
  if (link?.enabled) {
    if (link.mismatches > 0) {
      list.push({
        id: 'protocol:divergence',
        severity: 'critical',
        scope: 'protocol',
        device: link.lastDivergentTag.split('.')[1] ?? '',
        name: '协议环',
        code: 'PROTOCOL_DIVERGENCE',
        text: `仿真真值与解码回灌不一致：${link.mismatches} 个标签，最大偏差 ${link.maxAbsDelta}（${link.lastDivergentTag}）`,
        at: clock,
      });
    }
    const confirmed = (world as { loopConfirmed?: () => boolean }).loopConfirmed?.() !== false;
    if (!confirmed) {
      list.push({
        id: 'protocol:stale',
        severity: 'critical',
        scope: 'protocol',
        device: '',
        name: '协议环',
        code: 'PROTOCOL_LOOP_STALE',
        text: '协议环已启用但超过 2 s 没有成功回灌：三维驱动冻结在最后一次确认值，不用本地值补间',
        at: clock,
      });
    }
  }
  const order = { critical: 0, warning: 1, info: 2 } as const;
  list.sort((a, b) => order[a.severity] - order[b.severity]);
  return {
    schema: 'digital-twin/sim-alarms@1',
    clock,
    counts: {
      critical: list.filter((item) => item.severity === 'critical').length,
      warning: list.filter((item) => item.severity === 'warning').length,
      info: list.filter((item) => item.severity === 'info').length,
    },
    alarms: list.slice(0, 120),
  };
}

export type AlarmsDoc = ReturnType<typeof buildAlarms>;

// 场景统计来自真实 manifest（实例/模型/三角形），与仿真无关。
export function buildScene(manifest: any) {
  if (!manifest) return null;
  const byType: Record<string, number> = {};
  for (const instance of manifest.instances || []) byType[instance.type] = (byType[instance.type] || 0) + 1;
  const models: any[] = manifest.models || [];
  const exported = models.filter((model) => model.status === 'exported');
  return {
    schema: 'digital-twin/scene-summary@1',
    units: manifest.units,
    upAxis: manifest.upAxis,
    sourceObjects: manifest.sourceObjects,
    instanceCount: (manifest.instances || []).length,
    modelCount: models.length,
    exportedModels: exported.length,
    failedModels: models.length - exported.length,
    instancesByType: byType,
    triangles: exported.reduce((n, model) => n + (model.triangles || 0), 0),
    bytes: exported.reduce((n, model) => n + (model.bytes || 0), 0),
    differences: (manifest.differences || []).length,
  };
}

// 输送速度设定：surface.speed 是行为层当前写入的速度，setting 是实例参数里的设计速度，
// 两者分别代表"正在发生"和"设备能力"，面板必须分开呈现，不能把设定值当成实测。
export function buildSpeeds(world: SimWorld) {
  // 只统计真正有输送面的设备：机器人 speed=120 是"度/秒"、门是"角度/秒"，
  // 混进 m/s 的条形图会把设计参数当输送速度，属于错误数字，宁可不显示。
  const conveyors = world.devices.filter((device) => {
    const params: any = device.params || {};
    if (params.speed === undefined) return false;
    return Boolean(params.points || params.laneLength || params.speedTag);
  });
  const items = conveyors.map((device) => {
    const family = familyOf(device);
    return {
      instanceId: device.instanceId,
      name: device.name,
      family: family.id,
      familyLabel: family.label,
      kind: device.kind,
      mode: device.surface ? device.surface.mode : 'stopped',
      speed: Number((device.surface ? device.surface.speed : 0).toFixed(3)),
      setting: Number(num(device.params ? device.params.speed : 0, 0).toFixed(3)),
      running: !!device.surface && device.surface.mode !== 'stopped' && device.surface.speed > 0,
    };
  });
  items.sort((a, b) => b.setting - a.setting || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  return { schema: 'digital-twin/sim-speeds@1', clock: Number(world.clock.toFixed(3)), items };
}

export type SpeedsDoc = ReturnType<typeof buildSpeeds>;

// 聚合帧：一次请求 / 一次采样拿齐大屏需要的全部只读视图。
// 服务端 /api/frame 与浏览器内降级路径都调用同一个函数，避免两套数字打架。
export function buildFrame(
  world: SimWorld,
  opts: {
    manifest: unknown;
    startedAt: number;
    trends: TrendBuffer;
    source: 'api' | 'local';
    window?: number;
    /** 是否附原始 BoxFrame 通道（关节/货物/灯/皮带）。默认 true；关掉可减小载荷。 */
    raw?: boolean;
    /**
     * 告警状态机。传了就送进它并输出带确认状态/历史/审计的账本；
     * 没传则退回纯派生列表（旧调用点与差分工具仍拿到逐字相同的 alarms）。
     */
    alarmLedger?: AlarmLedger;
  },
) {
  const derived = buildAlarms(world);
  const alarms = opts.alarmLedger
    ? opts.alarmLedger.sync(derived.alarms as Parameters<AlarmLedger['sync']>[0], Number(world.clock.toFixed(3)))
    : derived;
  const raw = opts.raw === false ? null : packRawFrame((world as { lastFrame?: unknown }).lastFrame);
  const resetting = (world as unknown as { isResetting?: boolean }).isResetting === true;
  // 环启用但对端失联：这一帧的数值仍是最后一次确认值，必须标 degraded + stale，
  // 让页面显示「冻结」，而不是让读者以为是新数据。
  const loopStale = (world as unknown as { loopConfirmed?: () => boolean }).loopConfirmed?.() !== true
    && (world as unknown as { protocolLink?: { enabled: boolean } }).protocolLink?.enabled === true;
  const degraded = resetting || loopStale;
  const reason = resetting ? 'RESET_IN_PROGRESS' : loopStale ? 'PROTOCOL_LOOP_STALE' : null;
  return {
    schema: 'digital-twin/sim-frame@1',
    source: opts.source,
    dataSource: 'independent-scene-runtime@1',
    clock: Number(world.clock.toFixed(3)),
    tick: world.tick,
    cycleId: (world as unknown as { cycleId?: number }).cycleId ?? 0,
    generatedAt: new Date().toISOString(),
    quality: { state: degraded ? 'degraded' : 'live', stale: degraded, reason, fieldVerified: false },
    units: { clock: 's', position: 'm', angle: 'rad', linearSpeed: 'm/s', angularSpeed: 'rad/s' },
    state: world.snapshot(),
    catalog: buildCatalog(world),
    metrics: buildMetrics(world, opts.startedAt),
    alarms,
    speeds: buildSpeeds(world),
    trends: opts.trends.window(opts.window ?? 60),
    scene: buildScene(opts.manifest),
    // 原始帧通道：渲染层按 引擎 口径一比一驱动（见 viewer/src/sim/raw-frame.ts）。
    raw,
  };
}

export type FrameDoc = ReturnType<typeof buildFrame>;

// 趋势环形缓冲：500 ms 采样，保留 240 点（约 2 分钟）。
export class TrendBuffer {
  readonly limit: number;
  readonly sampleMs = 500;
  private series = { at: [] as number[], busy: [] as number[], moving: [] as number[], limit: [] as number[], tags: [] as number[], load: [] as number[] };

  constructor(limit = 240) {
    this.limit = limit;
  }

  /** 已采样点数（/api/health 汇报用）。 */
  get size() {
    return this.series.at.length;
  }

  sample(world: SimWorld) {
    const push = (arr: number[], value: number) => {
      arr.push(value);
      if (arr.length > this.limit) arr.shift();
    };
    const devices = world.devices;
    const load = devices.reduce((n, device) => n + Object.values(device.zones || {}).reduce((a, b) => a + (Number(b) || 0), 0), 0);
    push(this.series.at, Date.now());
    push(this.series.busy, devices.filter((device) => device.busy).length);
    push(this.series.moving, devices.reduce((n, device) => n + device.joints.filter((joint) => joint.moving === true).length, 0));
    push(this.series.limit, devices.reduce((n, device) => n + device.joints.filter((joint) => joint.atLimit === true).length, 0));
    push(this.series.tags, world.bus.size);
    push(this.series.load, load);
  }

  window(size: number) {
    const take = (arr: number[]) => arr.slice(-size);
    return {
      schema: 'digital-twin/sim-trends@1',
      sampleMs: this.sampleMs,
      series: {
        at: take(this.series.at),
        busy: take(this.series.busy),
        moving: take(this.series.moving),
        limit: take(this.series.limit),
        tags: take(this.series.tags),
        load: take(this.series.load),
      },
    };
  }
}