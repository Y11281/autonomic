// 实时驱动：用 引擎 权威正向运动学（FK）把整棵 link 树摆到帧里的关节值上。
//
// 为什么是"整棵树"而不是"关节那一个节点"：
//   原项目渲染层（runtime/engine/src/render/parts/sdk/rigPlacement.ts 的 placeLinks）每帧调用
//     rigWorldPosesInto(poseBuf, geo, joints, subPoses, 1, params, inclineRad)
//   然后把每个 link 的世界位姿换算成 parent⁻¹ × world 写回节点。整条链（含 aim 液压杆两遍法）
//   都由 rigPose.ts 负责，不在渲染侧重算。
//
// v13 早先的实现只写"关节所在的那一个节点"，并且把 source/poses.json（= rest ∘ waypoint0 的运行位）
// 当成静止位再乘一次轴角 —— 于是 waypoint0 被应用两次（机械臂"大错特错"），其余 link 一律不动
// （设备"几乎没运用起来"）。本文件改为：
//   · rest 唯一来源 = catalog 包 geometry.links[i].offset/quat/rotation（经 resolvePartParams 解析实例参数）；
//   · 关节值唯一来源 = 帧里的原始 BoxFrame.joints[partId]（缺省关节按 0，与 rigPose 的 values[name] ?? 0 一致）；
//   · 写回 = 每个 link 相对"最近的、在 GLB 里真实存在节点的 catalog 祖先"的局部变换。
//
// 为什么需要"锚祖先"：GLB 导出把 frame/box/cylinder 这类程序化 link 溶解掉了（实测 12 台 flattened 误差 0），
// 所以某些 link 在三维树里的直接父节点是更上一层的 link。用 parent⁻¹ × world 时以那个真实父节点为基准即可，
// 因为世界位姿本身已经复合了被溶解掉的中间变换。

import * as THREE from 'three';
import type { DriveContract, DriveJoint } from './drive-contract.js';
import {
  createPartRig,
  localAgainst,
  nearestAnchoredAncestor,
  type CatalogPackage,
  type PartRig,
} from './sim/rig-fk.js';

type V3 = [number, number, number];

/** manifest 里本层用到的字段（实例参数 + 模型参数）。 */
export interface LiveManifestLike {
  instances?: { id?: string; modelKey?: string; params?: Record<string, unknown> }[];
  models?: { key?: string; params?: Record<string, unknown> }[];
}

export interface LiveJointOptions {
  /** 驱动契约；用取值函数而不是快照，避免初始化顺序导致的陈旧引用。 */
  getDrive: () => DriveContract | null;
  /** 实例根节点：实例 id → 三维节点。 */
  getRoots: () => Map<string, THREE.Object3D>;
  /**
   * 文档静止位（source/poses.json）。仅为兼容旧调用方保留：新链路不再把它当 rest
   * （它是 rest∘waypoint0 的运行位，用它会让首个 waypoint 被应用两次）。
   */
  getPoses?: () => { poses: Record<string, { links?: Record<string, { position: V3; quaternion: [number, number, number, number]; scale?: V3 }> }> } | null;
  /** catalog 零件包表（source/catalog.json）：rest 位姿、link 树、子面片参数都在这里。 */
  getCatalog?: () => CatalogPackage[] | null;
  /** manifest：实例参数与模型参数（FK 的 offsetParams / sizeParams 默认值来源）。 */
  getManifest?: () => LiveManifestLike | null;
  /** 手动所有权判定：返回 true 表示该关节此刻由手动控件占用（该 link 让位，其余 link 照常联动）。 */
  isManual?: (deviceKey: string, jointName: string) => boolean;
  /** 有节点被改写后触发一次重绘（帧内批量，只触发一次）。 */
  onRender: () => void;
}

/** 一个 link 的写回目标：三维节点 + 它在 FK 世界里相对哪个祖先算局部变换。 */
interface LinkTarget {
  node: THREE.Object3D;
  /** catalog link 索引；-1 表示根（直接用世界位姿）。 */
  anchor: number;
  /** 上次写入的局部位姿（pos xyz + quat xyzw）；null = 还没写过。 */
  last: Float64Array | null;
}

interface PartBinding {
  instanceId: string;
  deviceKey: string;
  rig: PartRig;
  /** 与 rig.links 同长；null = 该 link 在 GLB 里没有节点（程序化 link，已溶解）。 */
  targets: (LinkTarget | null)[];
  /** link 索引 → 关节名（手动占用时跳过该 link）。 */
  jointOfLink: Map<number, string>;
  jointNames: string[];
}

const nearly = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** part 根之下所有带 userData.linkName 的节点（GLTFLoader 把 node.extras 原样放进 userData）。 */
function linkNodesOf(root: THREE.Object3D): Map<string, THREE.Object3D> {
  const map = new Map<string, THREE.Object3D>();
  root.traverse((node) => {
    const name = node.userData?.linkName;
    if (typeof name === 'string' && name && !map.has(name)) map.set(name, node);
  });
  return map;
}

/**
 * 从一帧里取每个 part 的关节值与 subPoses。
 * 优先用原始 BoxFrame（serve.mjs 附在 frame.raw，字段名与 引擎 一致）；
 * 没有 raw 时退回聚合帧的 state.devices[].joints（保真度略低：缺 subPoses，但关节仍按权威 FK 走）。
 */
function collectFeeds(frame: any): Map<string, { values: Record<string, number>; subPoses: unknown }> | null {
  const raw = frame?.raw;
  if (raw && raw.joints && typeof raw.joints === 'object') {
    const out = new Map<string, { values: Record<string, number>; subPoses: unknown }>();
    const subs = (raw.subPoses ?? {}) as Record<string, unknown>;
    for (const [partId, values] of Object.entries(raw.joints as Record<string, Record<string, number>>)) {
      out.set(partId, { values: values ?? {}, subPoses: subs[partId] });
    }
    return out;
  }
  const devices = frame?.state?.devices;
  if (!Array.isArray(devices)) return null;
  const out = new Map<string, { values: Record<string, number>; subPoses: unknown }>();
  for (const device of devices) {
    if (!device?.instanceId) continue;
    const values: Record<string, number> = {};
    for (const joint of device.joints ?? []) {
      // 只收真实上报过的关节：未上报（reported:false）的占位 0 不是"关节就在 0 位"，
      // 混进命令集会把静态场景的机械臂按 FK(rest∘0) 拉直（复现用户报的姿势缺陷）。
      if (joint?.reported !== true) continue;
      const value = Number(joint?.value);
      if (Number.isFinite(value)) values[joint.name] = value;
    }
    out.set(String(device.instanceId), { values, subPoses: undefined });
  }
  return out;
}

export function createLiveJoints(options: LiveJointOptions) {
  const bindings: PartBinding[] = [];
  let missing = 0;
  let linkCount = 0;

  /**
   * 在模型刚装好时调用（此时节点仍是导出位姿，但本实现不读节点位姿，因此重复调用安全）。
   * 返回绑定的 link 数与未能建立的设备数。
   */
  function bind() {
    bindings.length = 0;
    linkCount = 0;
    missing = 0;
    const drive = options.getDrive();
    if (!drive) return { bound: 0, missing: 0, devices: 0 };
    const catalog = options.getCatalog?.() ?? null;
    if (!catalog || catalog.length === 0) return { bound: 0, missing: 0, devices: 0 };
    const byId = new Map<string, CatalogPackage>();
    for (const pkg of catalog) byId.set(pkg.id, pkg);
    const manifest = options.getManifest?.() ?? null;
    const instById = new Map<string, { id?: string; modelKey?: string; params?: Record<string, unknown> }>();
    for (const item of manifest?.instances ?? []) if (item?.id) instById.set(String(item.id), item);
    const modelByKey = new Map<string, { params?: Record<string, unknown> }>();
    for (const item of manifest?.models ?? []) if (item?.key) modelByKey.set(String(item.key), item);
    const roots = options.getRoots();

    for (const device of drive.devices) {
      const instances = device.inScene?.instances ?? [];
      if (!instances.length) continue;
      const pkg = byId.get(device.packageId);
      if (!pkg) { missing++; continue; }
      for (const instance of instances) {
        const root = roots.get(instance.id);
        if (!root) { missing++; continue; }
        const inst = instById.get(instance.id);
        const modelParams = inst?.modelKey ? modelByKey.get(String(inst.modelKey))?.params : undefined;
        // 参数来源与 rigBuild 同口径：模型参数打底，实例参数覆盖，再由 resolvePartParams 填包默认值。
        const overrides: Record<string, unknown> = {
          ...(modelParams ?? {}),
          ...(instance.params ?? {}),
          ...(inst?.params ?? {}),
        };
        const rig = createPartRig(pkg, overrides);
        if (!rig) { missing++; continue; }
        const nodes = linkNodesOf(root);
        if (nodes.size === 0) { missing++; continue; }
        const hasNode = (name: string) => nodes.has(name);
        const targets: (LinkTarget | null)[] = rig.links.map((link, i) => {
          const node = nodes.get(link.name);
          if (!node) return null;
          return { node, anchor: nearestAnchoredAncestor(rig, i, hasNode), last: null };
        });
        const jointOfLink = new Map<number, string>();
        const jointNames: string[] = [];
        for (const joint of device.joints as DriveJoint[]) {
          jointNames.push(joint.name);
          const index = rig.index.get(joint.link);
          if (index !== undefined) jointOfLink.set(index, joint.name);
        }
        const bound = targets.filter(Boolean).length;
        if (bound === 0) { missing++; continue; }
        linkCount += bound;
        bindings.push({ instanceId: instance.id, deviceKey: device.key, rig, targets, jointOfLink, jointNames });
      }
    }
    return { bound: linkCount, missing, devices: bindings.length };
  }

  /** 应用一帧：每个被驱动的 part 走一遍权威 FK，把整棵树摆到该帧的关节值上。 */
  function apply(frame: any) {
    if (!bindings.length) return;
    const feeds = collectFeeds(frame);
    if (!feeds) return;
    let touched = 0;
    for (const binding of bindings) {
      const feed = feeds.get(binding.instanceId);
      if (!feed) continue;
      // 运行时还没给这个设备报过任何关节值（行为尚未步进，例如刚起服或刚复位）：
      // 此时不要按「全 0 关节」去摆它。GLB 里六个 link 自带作者摆好的待机位（rest∘waypoint0，
      // 与 params.pose 同一套角度），权威 init 也正是把它作为停止画面上的姿态；
      // 按 0 摆会把机械臂拉直指向天花板，所有静态场景都会站错。
      const commanded = Object.keys(feed.values).length > 0 || Boolean(feed.subPoses);
      if (!commanded) continue;
      // 手动占用：只跳过被拖的那几个 link，其余 link 继续按帧联动（与手动控件共存）。
      let skip: Set<number> | null = null;
      if (options.isManual && binding.jointOfLink.size) {
        for (const [index, jointName] of binding.jointOfLink) {
          if (options.isManual(binding.deviceKey, jointName)) (skip ??= new Set()).add(index);
        }
      }
      const flat = binding.rig.world(feed.values, feed.subPoses as never);
      const { targets } = binding;
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        if (!target) continue;
        if (skip && skip.has(i)) continue;
        const local = localAgainst(flat, i, target.anchor);
        const last = target.last;
        if (
          last &&
          nearly(local.px, last[0]) && nearly(local.py, last[1]) && nearly(local.pz, last[2]) &&
          nearly(local.qx, last[3]) && nearly(local.qy, last[4]) && nearly(local.qz, last[5]) && nearly(local.qw, last[6])
        ) continue;
        target.node.position.set(local.px, local.py, local.pz);
        target.node.quaternion.set(local.qx, local.qy, local.qz, local.qw);
        target.node.updateMatrix();
        let buf = target.last;
        if (!buf) { buf = new Float64Array(7); target.last = buf; }
        buf[0] = local.px; buf[1] = local.py; buf[2] = local.pz;
        buf[3] = local.qx; buf[4] = local.qy; buf[5] = local.qz; buf[6] = local.qw;
        touched++;
      }
    }
    if (touched) options.onRender();
  }

  /**
   * 一致性自检：用同一套权威 FK 重算每个 link 的期望局部位姿，与节点此刻的真实局部位姿比对。
   * 这是"帧里的关节值是否真的落到了三维节点上"的唯一判据 —— 只比数字变化会把静止关节误判成失败，
   * 只比节点位移又会漏掉写错 link 或写错坐标系的情形。
   */
  function verify(frame?: any) {
    const feeds = frame ? collectFeeds(frame) : null;
    const rows: any[] = [];
    const undriven: { instanceId: string; reason: string }[] = [];
    for (const binding of bindings) {
      const feed = feeds?.get(binding.instanceId);
      const values = feed?.values ?? {};
      // 还没被命令的设备保持资产自带的待机位（见 apply 里的同一条判据）：
      // 拿 FK(rest∘全 0) 去比，只会把「尚未驱动」误报成「驱动错了」。
      if (feeds && (!feed || (Object.keys(values).length === 0 && !feed.subPoses))) {
        undriven.push({ instanceId: binding.instanceId, reason: feed ? '无关节回报' : '无帧数据' });
        continue;
      }
      const flat = binding.rig.world(values, feed?.subPoses as never);
      for (let i = 0; i < binding.targets.length; i++) {
        const target = binding.targets[i];
        if (!target) continue;
        const local = localAgainst(flat, i, target.anchor);
        const node = target.node;
        const positionError = Math.hypot(node.position.x - local.px, node.position.y - local.py, node.position.z - local.pz);
        const dot = Math.abs(
          node.quaternion.x * local.qx + node.quaternion.y * local.qy +
          node.quaternion.z * local.qz + node.quaternion.w * local.qw,
        );
        const quaternionErrorRad = 2 * Math.acos(Math.min(1, dot));
        rows.push({
          instanceId: binding.instanceId,
          deviceKey: binding.deviceKey,
          link: binding.rig.links[i].name,
          anchor: target.anchor < 0 ? null : binding.rig.links[target.anchor].name,
          positionError: Number(positionError.toFixed(9)),
          quaternionErrorRad: Number(quaternionErrorRad.toFixed(9)),
          consistent: positionError < 1e-6 && quaternionErrorRad < 1e-6,
        });
      }
    }
    return {
      total: rows.length,
      consistent: rows.filter((row) => row.consistent).length,
      inconsistent: rows.filter((row) => !row.consistent),
      rows,
      undriven,
    };
  }

  /** 卸载全部绑定：切换模型（离开完整工厂）时必须调用，否则会写已 dispose 的节点。 */
  function clear() {
    bindings.length = 0;
    linkCount = 0;
    missing = 0;
  }

  return {
    bind,
    apply,
    clear,
    verify,
    get size() {
      return linkCount;
    },
    get missing() {
      return missing;
    },
    /** 供诊断面板：当前绑定的设备与 link 数。 */
    describe() {
      return bindings.map((binding) => ({
        instanceId: binding.instanceId,
        deviceKey: binding.deviceKey,
        packageId: binding.rig.packageId,
        links: binding.targets.length,
        bound: binding.targets.filter(Boolean).length,
        anchors: binding.targets.filter((t): t is LinkTarget => Boolean(t) && (t as LinkTarget).anchor >= 0).length,
      }));
    },
  };
}

export type LiveJoints = ReturnType<typeof createLiveJoints>;
