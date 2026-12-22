// 设备热点锚点与命中（原"状态标记"模块，2026-11-23 按用户裁决重构）：
// 用户明确要求删除场景中的状态小圆点——三维里不再渲染任何精灵标记。
// 本模块保留两件仍然需要的事：
//   1) 每台设备包围盒顶面中心的锚点：悬停浮层挂在它下面，不依赖已删除的圆点；
//   2) 设备包围盒的射线命中：悬停出浮层、点击优先选中该设备（与原圆点同语义，命中区域即原圆点活动区）。
// 状态判定逻辑不变：只读帧数据，不参与几何、不改变换、不写 GLB。
// 注：不再有 visible / layout / tick / setHover——没有可渲染对象，就没有脉冲与悬停放大。

import * as THREE from 'three';
import type { DriveContract } from './drive-contract.js';

export type DeviceState = 'idle' | 'busy' | 'limit' | 'fault';

/** 状态的中文读法：提示浮层共用，避免同一个状态在两个地方叫不同名字。 */
export const STATE_LABEL: Record<DeviceState, string> = {
  idle: '待机',
  busy: '运行中',
  limit: '限位',
  fault: '故障',
};

/** 与 analytics.stateOf 同一套优先级；这里重写是为了让三维层不依赖服务端聚合模块。 */
export function stateOfDevice(device: any): DeviceState {
  if (!device) return 'idle';
  if (device.phase === 'fault') return 'fault';
  if (Array.isArray(device.joints) && device.joints.some((joint: any) => joint && joint.atLimit === true)) return 'limit';
  return device.busy ? 'busy' : 'idle';
}

interface Hotspot {
  instanceId: string;
  /** 设备包围盒顶面中心的世界坐标；bind 时按导出原始位姿量定。 */
  anchor: THREE.Vector3;
  /** bind 时量好的包围盒；命中判定用它，比逐 mesh 射线便宜一个量级（CPU 约束）。 */
  box: THREE.Box3;
  root: THREE.Object3D | null;
  state: DeviceState | null;
}

export interface StatusMarkerOptions {
  onRender: () => void;
}

export function createStatusMarkers(options: StatusMarkerOptions) {
  const hotspots: Hotspot[] = [];
  let clock = 0;

  /** 在模型刚装好时调用：此时才能量到真实的包围盒。 */
  function bind(drive: DriveContract | null, roots: Map<string, THREE.Object3D>) {
    hotspots.length = 0;
    if (!drive) return { markers: 0, missing: 0 };
    let missing = 0;
    for (const device of drive.devices) {
      if (device.inScene.instanceCount <= 0) continue;
      const instance = device.inScene.instances[0];
      const root = roots.get(instance?.id || '');
      if (!root) { missing++; continue; }
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) { missing++; continue; }
      const center = box.getCenter(new THREE.Vector3());
      hotspots.push({
        instanceId: instance.id,
        anchor: new THREE.Vector3(center.x, box.max.y, center.z),
        box,
        root,
        state: null,
      });
    }
    return { markers: hotspots.length, missing };
  }

  /** 浮层文案跟着帧数据走：设备在停留期间改了状态，标签也要改，不能停在悬停那一刻。 */
  function apply(frame: any) {
    if (!hotspots.length) return;
    const byInstance = new Map<string, any>();
    for (const device of frame?.state?.devices || []) byInstance.set(device.instanceId, device);
    let changed = 0;
    if (byInstance.size) {
      for (const hotspot of hotspots) {
        const next = stateOfDevice(byInstance.get(hotspot.instanceId));
        if (next !== hotspot.state) { hotspot.state = next; changed++; }
      }
    }
    if (changed) options.onRender();
  }

  /** 动画时钟占位：热区没有自主动效，仅为保持渲染循环签名一致。 */
  function tick(deltaSeconds: number) { clock += deltaSeconds; }

  /**
   * 三维热点命中：射线与各设备包围盒求交，取最近者。
   * 只与这一组盒子求交，不参与模型遍历，因此不会改变既有"点设备本体选中"的判定路径。
   */
  function intersect(raycaster: THREE.Raycaster): { instanceId: string; state: DeviceState | null } | null {
    let best: { instanceId: string; state: DeviceState | null; distance: number } | null = null;
    const point = new THREE.Vector3();
    for (const hotspot of hotspots) {
      if (!hotspot.root || !visibleInScene(hotspot.root)) continue;
      if (!raycaster.ray.intersectBox(hotspot.box, point)) continue;
      const distance = point.distanceTo(raycaster.ray.origin);
      if (!best || distance < best.distance) {
        best = { instanceId: hotspot.instanceId, state: hotspot.state, distance };
      }
    }
    return best ? { instanceId: best.instanceId, state: best.state } : null;
  }

  /** 提示浮层要贴在设备顶面：交出锚点世界坐标（投影由调用方做）。 */
  function anchorOf(instanceId: string): THREE.Vector3 | null {
    return hotspots.find((hotspot) => hotspot.instanceId === instanceId)?.anchor ?? null;
  }

  /** 浮层状态着色：设备在悬停期间改了状态，浮层跟着换色。 */
  function stateOf(instanceId: string): DeviceState | null {
    return hotspots.find((hotspot) => hotspot.instanceId === instanceId)?.state ?? null;
  }

  function clear() {
    hotspots.length = 0;
  }

  return {
    bind,
    apply,
    tick,
    clear,
    intersect,
    anchorOf,
    stateOf,
    get size() { return hotspots.length; },
    /** 供自检面板：当前热区数与状态分布。 */
    summary() {
      const counts: Record<string, number> = { idle: 0, busy: 0, limit: 0, fault: 0 };
      for (const hotspot of hotspots) if (hotspot.state) counts[hotspot.state]++;
      return { total: hotspots.length, counts };
    },
  };
}

function visibleInScene(node: THREE.Object3D): boolean {
  let cursor: THREE.Object3D | null = node;
  while (cursor) { if (!cursor.visible) return false; cursor = cursor.parent; }
  return true;
}

export type StatusMarkers = ReturnType<typeof createStatusMarkers>;
