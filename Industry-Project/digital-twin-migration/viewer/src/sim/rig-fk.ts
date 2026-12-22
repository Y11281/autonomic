// 引擎 权威正向运动学（FK）桥 —— 直接复用 vendored 运行时里的原件，不在迁移侧重写公式。
//
// 为什么这样做：
//   原项目渲染层写节点走的是 runtime/engine/src/render/parts/sdk/rigPlacement.ts 的 placeLinks()：
//     rigWorldPosesInto(poseBuf, geo, joints, subPoses, 1, params, inclineRad) → 逐 link 写 parent⁻¹ × world。
//   v13 早先的 live.ts 只写"关节所在那一个节点"，且把 source/poses.json（= rest∘waypoint0 的运行位）
//   当成静止位再乘一次轴角 —— 那正是"机械臂大错特错、设备几乎不动"的根因。
//   本文件提供同一套数学所需的全部原料：catalog 包几何 + 实例参数解析 + 位姿缓冲 + 写回所需的局部位姿。
//
// 依赖面（已实测）：
//   rigPose.ts 只 import ../math / ../parts/partScript（类型），零 three / 零 DOM；
//   partScript.ts 只 import ../determinism、../loopGuard、./partSandbox —— 都是纯词法工具，零 Node 依赖。
//   两者都能被 vite 正常打包（探针实测 9 modules / 11.85 kB）。

import { rigWorldPosesInto, rigPoseBuffer } from '../../../runtime/engine/src/core/rig/rigPose.ts';
import { resolvePartParams } from '../../../runtime/engine/src/core/parts/partScript.ts';

/** source/catalog.json 的一项（只列本文件用到的字段）。 */
export interface CatalogPackage {
  id: string;
  name?: string;
  params?: Record<string, unknown>;
  geometry?: {
    kind?: string;
    links?: CatalogLink[];
    joints?: { name: string; link: string; axis: number[] }[];
    bounds?: unknown;
    posable?: boolean;
  };
  conveyor?: Record<string, unknown>;
  behavior?: string;
}

export interface CatalogLink {
  name: string;
  parent?: string;
  offset?: number[];
  quat?: number[];
  rotation?: number[];
  aim?: { target: string; up?: number[] };
  lamps?: { emissive?: number[]; offColor?: number[]; name?: string; param?: string }[];
  shape?: { kind?: string; hidden?: boolean; conveys?: boolean };
  /** 权威传感器光束声明（partPackage.ts L464）：range 声明长度，rangeParam / showParam 指向实例参数，
   *  axis 缺省本地 +Z，tint:'hit' 表示被遮时用货物色而非红色。见 rigBeams.ts / rig.json。 */
  beam?: { range: number; rangeParam?: string; showParam?: string; axis?: number[]; tint?: string };
}

export interface PartRig {
  packageId: string;
  geo: CatalogPackage['geometry'] & { links: CatalogLink[] };
  params: Record<string, unknown>;
  links: CatalogLink[];
  /** link 名 → 声明序索引 */
  index: Map<string, number>;
  /** 每个 link 的父索引；根为 -1（与 rigPlacement 的 poseParent 同口径） */
  parentIdx: Int32Array;
  buf: Float64Array;
  /** 跑一遍权威 FK，返回扁平世界位姿（每 link 7 元：pos xyz + quat xyzw）。 */
  world: (values: Record<string, number>, subPoses?: Record<string, unknown>) => Float64Array;
}

/** 由 catalog 包 + 实例参数建立一个可反复求值的 rig。缺几何时返回 null（该设备跳过，不发明）。 */
export function createPartRig(pkg: CatalogPackage, overrides: Record<string, unknown> | undefined): PartRig | null {
  const geo = pkg?.geometry;
  const links = geo?.links;
  if (!Array.isArray(links) || links.length === 0) return null;
  // 实例参数必须按包 schema 解析出默认值：rigBuild 用的是 resolvePartParams 之后的结果，
  // 直接用裸 overrides 会让 offsetParams / sizeParams 缺默认值而算错整条链。
  const params = resolvePartParams(pkg.params as never, (overrides ?? {}) as never) as unknown as Record<string, unknown>;
  const index = new Map<string, number>();
  links.forEach((link, i) => { if (!index.has(link.name)) index.set(link.name, i); });
  const parentIdx = new Int32Array(links.length);
  links.forEach((link, i) => {
    const parent = link.parent;
    parentIdx[i] = parent ? (index.get(parent) ?? -1) : -1;
  });
  const buf = rigPoseBuffer(geo as never) as Float64Array;
  return {
    packageId: pkg.id,
    geo: geo as PartRig['geo'],
    params,
    links,
    index,
    parentIdx,
    buf,
    world(values, subPoses) {
      // scale 传 1：缩放由 GLB 里真实存在的实例节点承担（pt_160 的实例节点自带 1.7），
      // 与 rigPlacement.placeLinks() 完全一致（它同样传 1）。
      return rigWorldPosesInto(buf, geo as never, (values ?? {}) as never, subPoses as never, 1, params as never, 0) as Float64Array;
    },
  };
}

/**
 * 世界位姿 → 每 link 的局部位姿（parent⁻¹ × world），逐行照抄 rigPlacement.placeLinks()。
 * 位置用父四元数共轭旋转差值，四元数用 qConjugate × q。
 */
export function localsFromWorld(rig: PartRig, flat: Float64Array) {
  const n = rig.links.length;
  const pos = new Float64Array(n * 3);
  const quat = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 7;
    const pi = rig.parentIdx[i];
    if (pi < 0) {
      pos[i * 3] = flat[o]; pos[i * 3 + 1] = flat[o + 1]; pos[i * 3 + 2] = flat[o + 2];
      quat[i * 4] = flat[o + 3]; quat[i * 4 + 1] = flat[o + 4]; quat[i * 4 + 2] = flat[o + 5]; quat[i * 4 + 3] = flat[o + 6];
      continue;
    }
    const po = pi * 7;
    const cx = -flat[po + 3], cy = -flat[po + 4], cz = -flat[po + 5], cw = flat[po + 6];
    const dx = flat[o] - flat[po], dy = flat[o + 1] - flat[po + 1], dz = flat[o + 2] - flat[po + 2];
    const tx = 2 * (cy * dz - cz * dy), ty = 2 * (cz * dx - cx * dz), tz = 2 * (cx * dy - cy * dx);
    pos[i * 3] = dx + cw * tx + (cy * tz - cz * ty);
    pos[i * 3 + 1] = dy + cw * ty + (cz * tx - cx * tz);
    pos[i * 3 + 2] = dz + cw * tz + (cx * ty - cy * tx);
    const qx = flat[o + 3], qy = flat[o + 4], qz = flat[o + 5], qw = flat[o + 6];
    quat[i * 4] = cw * qx + cx * qw + cy * qz - cz * qy;
    quat[i * 4 + 1] = cw * qy + cy * qw + cz * qx - cx * qz;
    quat[i * 4 + 2] = cw * qz + cz * qw + cx * qy - cy * qx;
    quat[i * 4 + 3] = cw * qw - cx * qx - cy * qy - cz * qz;
  }
  return { pos, quat };
}

/** catalog 包表：数组或 {packages:[...]} 两种形态都接受，其余一律视为空表。 */
export function normalizeCatalog(raw: unknown): CatalogPackage[] {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray((raw as { packages?: unknown[] }).packages) ? (raw as { packages: unknown[] }).packages : []);
  return list.filter((item): item is CatalogPackage => Boolean(item && typeof (item as CatalogPackage).id === 'string'));
}
/**
 * 单个 link 相对某个"锚祖先"的局部位姿（parent⁻¹ × world，锚 -1 时直接取世界位姿）。
 *
 * 为什么需要锚而不是直接用 catalog 的 parent：
 *   GLB 导出把 frame/box/cylinder 这类程序化 link 溶解掉了（实测 12 台 flattened 误差 0），
 *   所以某些 link 在三维树里的直接父节点是"最近的、在 GLB 里仍然存在的 catalog 祖先"。
 *   写回时必须相对这个真实父节点算局部变换，否则会被折叠掉的中间变换再乘一次。
 */
export function localAgainst(flat: Float64Array, i: number, anchor: number) {
  const o = i * 7;
  if (anchor < 0) {
    return {
      px: flat[o], py: flat[o + 1], pz: flat[o + 2],
      qx: flat[o + 3], qy: flat[o + 4], qz: flat[o + 5], qw: flat[o + 6],
    };
  }
  const po = anchor * 7;
  const cx = -flat[po + 3], cy = -flat[po + 4], cz = -flat[po + 5], cw = flat[po + 6];
  const dx = flat[o] - flat[po], dy = flat[o + 1] - flat[po + 1], dz = flat[o + 2] - flat[po + 2];
  const tx = 2 * (cy * dz - cz * dy), ty = 2 * (cz * dx - cx * dz), tz = 2 * (cx * dy - cy * dx);
  const qx = flat[o + 3], qy = flat[o + 4], qz = flat[o + 5], qw = flat[o + 6];
  return {
    px: dx + cw * tx + (cy * tz - cz * ty),
    py: dy + cw * ty + (cz * tx - cx * tz),
    pz: dz + cw * tz + (cx * ty - cy * tx),
    qx: cw * qx + cx * qw + cy * qz - cz * qy,
    qy: cw * qy + cy * qw + cz * qx - cx * qz,
    qz: cw * qz + cz * qw + cx * qy - cy * qx,
    qw: cw * qw - cx * qx - cy * qy - cz * qz,
  };
}

/** 最近的、在 GLB 里真实存在节点的 catalog 祖先索引（不存在则为 -1）。 */
export function nearestAnchoredAncestor(rig: PartRig, i: number, hasNode: (linkName: string) => boolean): number {
  let cur = rig.parentIdx[i];
  let guard = 0;
  while (cur >= 0 && guard++ < 64) {
    if (hasNode(rig.links[cur].name)) return cur;
    cur = rig.parentIdx[cur];
  }
  return -1;
}
