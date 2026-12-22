/**
 * drive-effects.ts — 渲染层消费 4 条驱动通道：
 *   1. basePoses   → 零件根节点摆位（AGV 整机平移/旋转）
 *   2. conveyorSpeeds → 滚筒/皮带 UV 滚动
 *   3. lamps        → GLB 材质 emissive / offColor
 *   4. beamHits     → 光幕可视化（线段）
 *
 * 数据来源：frame.raw（由 packRawFrame 填充）
 */

import * as THREE from "three";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface RawBasePose {
  pos: [number, number, number];
  yaw: number;
}

export interface RawBeamHit {
  x: number;
  y: number;
  z: number;
}

export interface RawFrame {
  basePoses?: Record<string, RawBasePose>;
  conveyorSpeeds?: Record<string, number>;
  lamps?: Record<string, Record<string, number>>;
  beamHits?: Record<string, RawBeamHit[]>;
}

export interface DriveEffectsOptions {
  /** instanceId → root Object3D (零件根节点) */
  getRoots: () => Map<string, THREE.Object3D>;
  /** 从 drive 取 lamps 定义（name/emissive/offColor） */
  getLampDefs: (deviceKey: string) => { name?: string; param?: string; emissive?: number[]; offColor?: number[] }[];
  /** surface 材质的 UV 滚动速度映射（partId → 速度 m/s） */
  getSurfaceMaterials: (partId: string) => THREE.MeshStandardMaterial[];
  /** scene（用于 beam 线段） */
  scene: THREE.Scene;
  onRender: () => void;
}

// ─── Module state ────────────────────────────────────────────────────────────

// basePoses cache: instanceId → last written position/yaw (skip if unchanged)
const _basePoseCache = new Map<string, [number, number, number, number]>();

// UV scroll accumulators: material map id → accumulated offset
const _uvOffsetCache = new Map<THREE.Texture, number>();

// Lamp emissive cache: meshName+param → last intensity
const _lampCache = new Map<string, number>();

// Beam line cache: beamKey → THREE.LineSegments
const _beamCache = new Map<string, THREE.LineSegments>();

// ─── 1. basePoses → 零件根节点摆位 ──────────────────────────────────────────

export function applyBasePoses(frame: { raw?: RawFrame }, getRoots: () => Map<string, THREE.Object3D>): boolean {
  const raw = frame?.raw;
  if (!raw?.basePoses) return false;
  const roots = getRoots();
  let touched = 0;

  for (const [instanceId, pose] of Object.entries(raw.basePoses)) {
    const root = roots.get(instanceId);
    if (!root) continue;

    const cacheKey = instanceId;
    const cached = _basePoseCache.get(cacheKey);
    const [px, py, pz, yaw] = [pose.pos[0], pose.pos[1], pose.pos[2], pose.yaw];
    if (cached &&
        Math.abs(cached[0] - px) < 1e-9 &&
        Math.abs(cached[1] - py) < 1e-9 &&
        Math.abs(cached[2] - pz) < 1e-9 &&
        Math.abs(cached[3] - yaw) < 1e-9
    ) continue;

    root.position.set(px, py, pz);
    root.rotation.y = yaw; // 只设置 Y 轴旋转，保留 X/Z 轴
    root.updateMatrix();
    _basePoseCache.set(cacheKey, [px, py, pz, yaw]);
    touched++;
  }

  return touched > 0;
}

// ─── 2. conveyorSpeeds → 滚筒/皮带 UV 滚动 ─────────────────────────────────

export function applySurfaceUV(
  frame: { raw?: RawFrame },
  delta: number,
  getSurfaceMaterials: (partId: string) => THREE.MeshStandardMaterial[]
): boolean {
  const raw = frame?.raw;
  if (!raw?.conveyorSpeeds) return false;
  let touched = 0;

  for (const [partId, speed] of Object.entries(raw.conveyorSpeeds)) {
    if (Math.abs(speed) < 1e-9) continue; // stopped
    const materials = getSurfaceMaterials(partId);
    for (const mat of materials) {
      const map = mat.map;
      if (!map) continue;
      map.wrapS = THREE.RepeatWrapping;
      map.wrapT = THREE.RepeatWrapping;
      // speed is m/s; typical texture repeats per meter is ~1.0
      // offset accumulates so it's continuous across frames
      const current = _uvOffsetCache.get(map) ?? 0;
      const next = current + speed * delta; // meters per frame
      map.offset.x = next;
      _uvOffsetCache.set(map, next);
      touched++;
    }
  }

  return touched > 0;
}

// ─── 3. lamps → GLB 材质 emissive ───────────────────────────────────────────

export function applyLamps(
  frame: { raw?: RawFrame },
  getRoots: () => Map<string, THREE.Object3D>,
  getLampDefs: (deviceKey: string) => { name?: string; param?: string; emissive?: number[]; offColor?: number[] }[],
  deviceKeyToInstanceIds: Map<string, string[]>
): boolean {
  const raw = frame?.raw;
  if (!raw?.lamps) return false;
  const roots = getRoots();
  let touched = 0;

  for (const [partId, lampValues] of Object.entries(raw.lamps)) {
    // lampValues: { paramName: intensity(0-1) }
    const instanceIds = deviceKeyToInstanceIds.get(partId) ?? [partId];
    for (const iid of instanceIds) {
      const root = roots.get(iid);
      if (!root) continue;
      const lampDefs = getLampDefs(partId);

      for (const def of lampDefs) {
        const paramName = def.param ?? def.name;
        if (!paramName) continue;
        const intensity = lampValues[paramName];
        if (intensity === undefined) continue;

        // Find meshes under root matching def.name
        root.traverse((node) => {
          if (!node.name || node.name !== def.name) return;
          const mesh = node as THREE.Mesh;
          const mat = mesh.material as THREE.MeshStandardMaterial;
          if (!mat || !mat.emissive) return;

          const cacheKey = iid + "/" + def.name + "/" + paramName;
          const lastIntensity = _lampCache.get(cacheKey);
          if (lastIntensity !== undefined && Math.abs(lastIntensity - intensity) < 1e-6) return;

          // Interpolate between offColor and emissive based on intensity
          const emissiveColor = def.emissive ?? [1, 1, 0.2];
          const offColor = def.offColor ?? [0.1, 0.1, 0.1];
          const t = Math.max(0, Math.min(1, intensity));
          mat.emissive.setRGB(
            offColor[0] + (emissiveColor[0] - offColor[0]) * t,
            offColor[1] + (emissiveColor[1] - offColor[1]) * t,
            offColor[2] + (emissiveColor[2] - offColor[2]) * t
          );
          mat.emissiveIntensity = 1.0;
          _lampCache.set(cacheKey, intensity);
          touched++;
        });
      }
    }
  }

  return touched > 0;
}

// ─── 4. beamHits → 光幕可视化 ───────────────────────────────────────────────

export function applyBeamHits(
  frame: { raw?: RawFrame },
  scene: THREE.Scene,
  partIdToBeamName: Map<string, string>
): boolean {
  const raw = frame?.raw;
  if (!raw?.beamHits) return false;
  let touched = 0;

  for (const [partId, hits] of Object.entries(raw.beamHits)) {
    const beamName = partIdToBeamName.get(partId) ?? partId;
    let line = _beamCache.get(beamName);

    if (hits.length === 0) {
      // No hits — hide beam
      if (line) {
        line.visible = false;
        touched++;
      }
      continue;
    }

    if (!line) {
      const geometry = new THREE.BufferGeometry();
      const material = new THREE.LineBasicMaterial({
        color: 0xff3333,
        transparent: true,
        opacity: 0.7,
        linewidth: 2,
      });
      line = new THREE.LineSegments(geometry, material);
      line.name = "beam_" + beamName;
      scene.add(line);
      _beamCache.set(beamName, line);
    }

    // Update line geometry: connect consecutive hits
    const positions: number[] = [];
    for (let i = 0; i < hits.length; i++) {
      positions.push(hits[i].x, hits[i].y, hits[i].z);
    }
    // If we have pairs, make segments; if odd count, still connect sequentially
    const geometry = line.geometry as THREE.BufferGeometry;
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
    line.visible = true;
    touched++;
  }

  return touched > 0;
}

// ─── Utility: build deviceKey → instanceIds map from drive ──────────────────

export function buildDeviceInstanceMap(
  drive: { devices: { key: string; inScene?: { instances?: { id?: string }[] } }[] }
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const device of drive.devices) {
    const ids = (device.inScene?.instances ?? [])
      .map((inst) => inst.id)
      .filter((id): id is string => !!id);
    if (ids.length) map.set(device.key, ids);
  }
  return map;
}

// ─── Utility: collect all surface materials for a partId ────────────────────

export function collectSurfaceMaterials(
  root: THREE.Object3D,
  partId: string
): THREE.MeshStandardMaterial[] {
  const mats: THREE.MeshStandardMaterial[] = [];
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (mat && mat.map) mats.push(mat);
  });
  return mats;
}

// ─── Cleanup ─────────────────────────────────────────────────────────────────

export function disposeDriveEffects(scene: THREE.Scene): void {
  for (const line of _beamCache.values()) {
    scene.remove(line);
    line.geometry.dispose();
    (line.material as THREE.Material).dispose();
  }
  _beamCache.clear();
  _basePoseCache.clear();
  _uvOffsetCache.clear();
  _lampCache.clear();
}
