// 原始帧通道：把 引擎 每步产出的 BoxFrame（TypedArray 密集结构）压成可 JSON 传输的精简副本。
//
// 为什么要单独一层：
//   · BoxFrame 的 positions/quats/halfExtents/colors 是 Float32Array，直接 JSON.stringify 会变成
//     {"0":…,"1":…} 的对象，体积暴涨且无法当数组用；
//   · 位置/尺寸按毫米量化、四元数按 1e-4 量化；运行时 oracle 仍保留全精度，量化仅用于渲染传输；
//   · 大屏/驱动层真正需要的是"这一帧所有设备与货物的位姿"，不是 引擎 内部的 marks/probCasts 等调试字段。
//
// 因此这里按原项目的渲染消费面裁剪：boxes（count/positions/quats/halfExtents/colors/kinds/caps/partIds）、
// joints、subPoses、lamps、values、displays、conveyorSpeeds、basePoses、dressings、beamHits。
// 字段名与 runtime/engine/src/core/frame.ts 完全一致，渲染层可以直接按原项目口径读取。

export const RAW_FRAME_SCHEMA = 'digital-twin/dt-raw-frame@1';

/** 固定小数位：位置/半extent 3 位（毫米级），四元数 4 位，颜色 3 位。 */
const P = 3;
const Q = 4;
const C = 3;

function round(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = digits === 3 ? 1000 : digits === 4 ? 10000 : 100;
  return Math.round(value * factor) / factor;
}

function flat(source: ArrayLike<number> | undefined | null, length: number, digits: number): number[] | null {
  if (!source) return null;
  const out = new Array<number>(length);
  for (let i = 0; i < length; i++) out[i] = round(Number(source[i]) || 0, digits);
  return out;
}

function nums(source: ArrayLike<number> | undefined | null, length: number): number[] | null {
  if (!source) return null;
  const out = new Array<number>(length);
  for (let i = 0; i < length; i++) out[i] = Number(source[i]) || 0;
  return out;
}

/** 全部相等时返回该值，否则返回完整数组 —— 用一次比较换掉上千个重复数字。 */
function uniformOrArray(source: ArrayLike<number> | undefined | null, length: number, digits: number): { uniform: number } | number[] | null {
  if (!source || length <= 0) return null;
  const first = round(Number(source[0]) || 0, digits);
  for (let i = 1; i < length; i++) {
    if (round(Number(source[i]) || 0, digits) !== first) return flat(source, length, digits);
  }
  return { uniform: first };
}

function copyRecord<T>(source: Record<string, T> | undefined | null): Record<string, T> | null {
  if (!source || typeof source !== 'object') return null;
  const keys = Object.keys(source);
  if (!keys.length) return null;
  const out: Record<string, T> = {};
  for (const key of keys) out[key] = source[key];
  return out;
}

/**
 * BoxFrame → 精简可传输副本。没有帧（浏览器静态降级路径走 legacy 世界）时返回 null，
 * 渲染层据此不做任何位姿改写，而不是拿假数据糊一层。
 */
export function packRawFrame(frame: any): Record<string, unknown> | null {
  if (!frame || typeof frame !== 'object') return null;
  const count = Math.max(0, Math.min(65536, Number(frame.count) || 0));
  const n3 = count * 3;
  const n4 = count * 4;

  const partIds = Array.isArray(frame.partIds) ? frame.partIds.slice(0, count) : [];
  const vector3 = (value: unknown): number[] => Array.isArray(value)
    ? value.slice(0, 3).map((component: unknown) => round(Number(component) || 0, P))
    : [0, 0, 0];
  const dressings = Array.isArray(frame.dressings)
    ? frame.dressings.map((item: any) => ({
        anchor: Number(item?.anchor) || 0,
        id: String(item?.id ?? ''),
        min: vector3(item?.min),
        max: vector3(item?.max),
        color: Array.isArray(item?.color) ? item.color.slice(0, 3).map((v: any) => round(Number(v) || 0, C)) : [1, 1, 1],
        opacity: round(Number(item?.opacity) || 0, C),
        ...(item?.web ? {
          web: {
            from: [Number(item.web.from?.[0]) || 0, Number(item.web.from?.[1]) || 0],
            to: [Number(item.web.to?.[0]) || 0, Number(item.web.to?.[1]) || 0],
            y0: round(Number(item.web.y0) || 0, P),
            y1: round(Number(item.web.y1) || 0, P),
          },
        } : {}),
      }))
    : [];

  return {
    schema: RAW_FRAME_SCHEMA,
    simTime: round(Number(frame.simTime) || 0, 4),
    count,
    ids: frame.ids ? Array.from(frame.ids as ArrayLike<number>).slice(0, count) : [],
    positions: flat(frame.positions, n3, P),
    quats: flat(frame.quats, n4, Q),
    halfExtents: flat(frame.halfExtents, n3, P),
    // 全部颜色或 caps 相同时使用 {uniform}；消费端必须通过 readComponent 读取。
    colors: uniformOrArray(frame.colors, n3, C),
    kinds: flat(frame.kinds, count, 0),
    caps: uniformOrArray(frame.caps, count, 0),
    partIds,
    shapeRefs: frame.shapeRefs && typeof frame.shapeRefs === 'object' ? frame.shapeRefs : null,
    joints: copyRecord(frame.joints),
    subPoses: copyRecord(frame.subPoses),
    lamps: copyRecord(frame.lamps),
    values: copyRecord(frame.values),
    displays: copyRecord(frame.displays),
    conveyorSpeeds: copyRecord(frame.conveyorSpeeds),
    basePoses: copyRecord(frame.basePoses),
    beamHits: copyRecord(frame.beamHits),
    dressings,
  };
}

/** 读取数组字段的便捷函数：既接受展开数组，也接受 {uniform} 压缩形式。 */
export function readComponent(field: unknown, index: number, fallback = 0): number {
  if (Array.isArray(field)) {
    const value = Number(field[index]);
    return Number.isFinite(value) ? value : fallback;
  }
  if (field && typeof field === 'object' && 'uniform' in (field as Record<string, unknown>)) {
    const value = Number((field as { uniform: unknown }).uniform);
    return Number.isFinite(value) ? value : fallback;
  }
  return fallback;
}
