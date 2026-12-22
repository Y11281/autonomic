// 货物层：直接渲染忠实驱动帧里的真实货物实例（不是自己造的箱子）。
//
// 数据来源：原始 BoxFrame（引擎 每步产出的 frame），字段与 runtime/engine/src/core/frame.ts 一致：
//   count / ids(n) / positions(3n) / quats(4n) / halfExtents(3n) / colors(3n) / kinds(n) / caps(n) / partIds(n)
//   dressings：缠绕膜与放卷薄片（anchor 是稳定货物 ID，min/max 是锚点局部坐标）
// 语义对齐原项目 runtime/engine/src/render/viewport/boxes.ts 的 SimBoxes.apply：
//   · kind 0 = 箱体（CARGO_KIND_BOX），kind 1 = 托盘（CARGO_KIND_PALLET）；
//   · 圆角箱按 halfExtents 缩放；托盘/tote 使用原几何尺寸，不再画成长方体；
//   · 颜色走 instanceColor（原项目 tmpColor.setRGB(r,g,b,SRGBColorSpace)）；
//   · 每帧整批重建 count 与 instanceMatrix，不保留上一帧残留实例。
//
// 与旧实现的区别：旧版本按"输送面速度"自己生造箱体并沿直线循环跑，既不是真实货物数量也不是真实位置，
// 会把"这条线在动"错误地呈现为"有货在走"。现在只画帧里真的有的货物；没有帧就没有货。

import * as THREE from 'three';
import type { DriveContract } from './drive-contract.js';
import { createCargoGeometry, createFilmGeometry, createPalletGeometry, createToteGeometry, createWebGeometry } from './cargo-geometry.js';
import { readComponent } from './sim/raw-frame.js';

export const CARGO_NOTE = '货物来自忠实驱动帧（原始 BoxFrame 的 positions/quats/halfExtents/kinds），与 引擎 同一套实例数据。';

/** 原项目 CARGO_KIND_* 常量（runtime/engine/src/core/frame.ts:19-23）。 */
const KIND_PALLET = 1;
const KIND_TOTE = 2;
const KIND_PART = 3;

const INITIAL_CAPACITY = 2048;

export interface CargoOptions {
  scene: THREE.Scene;
  onRender: () => void;
}

interface Batch {
  mesh: THREE.InstancedMesh;
  count: number;
  /** 上一帧写过的颜色，避免无色变化时反复上传。 */
  colorDirty: boolean;
}

function makeBatch(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number, name: string, shadows = false): Batch {
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.castShadow = shadows;
  mesh.receiveShadow = shadows;
  return { mesh, count: 0, colorDirty: false };
}

function ensureCapacity(batch: Batch, needed: number) {
  if (needed <= batch.mesh.instanceMatrix.count) return;
  let capacity = batch.mesh.instanceMatrix.count || INITIAL_CAPACITY;
  while (capacity < needed) capacity *= 2;
  const grown = new THREE.InstancedMesh(batch.mesh.geometry, batch.mesh.material, capacity);
  grown.name = batch.mesh.name;
  grown.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  grown.frustumCulled = false;
  grown.count = 0;
  grown.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
  grown.instanceColor.setUsage(THREE.DynamicDrawUsage);
  grown.castShadow = batch.mesh.castShadow;
  grown.receiveShadow = batch.mesh.receiveShadow;
  grown.renderOrder = batch.mesh.renderOrder;
  const parent = batch.mesh.parent;
  batch.mesh.removeFromParent();
  parent?.add(grown);
  batch.mesh.dispose();
  batch.mesh = grown;
}

export function createCargoFlow(options: CargoOptions) {
  const group = new THREE.Group();
  group.name = 'dt-cargo';
  options.scene.add(group);

  const texLoader = new THREE.TextureLoader();
  const tex = (name: string, srgb: boolean) => {
    const t = texLoader.load(new URL('textures/' + name, document.baseURI).href);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.flipY = false;
    t.anisotropy = 8;
    t.needsUpdate = false;
    return t;
  };
  const boxMaterial = new THREE.MeshStandardMaterial({
    map: tex('BoxCardboard.webp', true),
    normalMap: tex('BoxCardboardNormal.webp', false),
    normalScale: new THREE.Vector2(1, -1),
    roughnessMap: tex('BoxCardboardRoughness.webp', false),
    color: 0xffffff, roughness: 1, metalness: 0,
  });
  const palletMaterial = new THREE.MeshStandardMaterial({
    map: tex('PalletWood.webp', true),
    normalMap: tex('PalletWoodNormal.webp', false),
    normalScale: new THREE.Vector2(1, -1),
    roughnessMap: tex('PalletWoodRoughness.webp', false),
    color: 0xffffff, roughness: 1, metalness: 0,
  });
  const toteMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0 });
  const filmMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.18, metalness: 0,
    transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide,
  });
  const webMaterial = filmMaterial.clone();
  webMaterial.roughness = 0.06;
  webMaterial.opacity = 0.62;
  webMaterial.emissive.setHex(0x161b1e);

  // 不透明货物参与阴影（源 gltf.ts 全部 mesh cast+receive）；半透明裹膜/网面保持无阴影。
  const boxes = makeBatch(createCargoGeometry(), boxMaterial, INITIAL_CAPACITY, 'dt-cargo-box', true);
  const pallets = makeBatch(createPalletGeometry(), palletMaterial, 256, 'dt-cargo-pallet', true);
  const totes = makeBatch(createToteGeometry(), toteMaterial, 256, 'dt-cargo-tote', true);
  const film = makeBatch(createFilmGeometry(), filmMaterial, 256, 'dt-cargo-film');
  const web = makeBatch(createWebGeometry(), webMaterial, 256, 'dt-cargo-web');
  film.mesh.renderOrder = 6;
  web.mesh.renderOrder = 6;
  for (const batch of [boxes, pallets, totes, film, web]) group.add(batch.mesh);

  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const anchorMatrix = new THREE.Matrix4();
  const localMatrix = new THREE.Matrix4();
  const color = new THREE.Color();

  let enabled = true;
  let appliedFrame: unknown = null;
  let instances = 0;
  let groups = 0;

  /**
   * 绑定设备（保留旧签名）：新实现不按设备造货，只记下参与驱动的实例数用于 summary。
   * 货物位置由帧自己给出，因此这里不做任何几何测量。
   */
  function bind(drive: DriveContract | null, roots: Map<string, THREE.Object3D>) {
    clear();
    if (!drive) return { tracks: 0, skipped: [] as string[] };
    const skipped: string[] = [];
    let devices = 0;
    for (const device of drive.devices) {
      const instance = device.inScene?.instances?.[0];
      if (!instance) continue;
      if (!roots.get(instance.id)) { skipped.push(instance.id + ' 无节点'); continue; }
      devices++;
    }
    groups = devices;
    group.visible = enabled;
    return { tracks: devices, skipped };
  }

  /** 把原始 BoxFrame 的货物实例写进 InstancedMesh。 */
  function update(frame: any, _deltaSeconds?: number) {
    const raw = frame?.raw;
    if (!raw || raw === appliedFrame || !raw.positions || !raw.halfExtents) return;
    appliedFrame = raw;
    const count = Math.max(0, Number(raw.count) || 0);
    const dressings = Array.isArray(raw.dressings) ? raw.dressings : [];
    ensureCapacity(boxes, count);
    ensureCapacity(pallets, count);
    ensureCapacity(totes, count);
    ensureCapacity(film, Math.max(8, dressings.length + 8));
    ensureCapacity(web, Math.max(8, dressings.length * 3 + 3));
    boxes.count = 0; pallets.count = 0; totes.count = 0; film.count = 0; web.count = 0;
    boxes.colorDirty = false; pallets.colorDirty = false; totes.colorDirty = false; film.colorDirty = false; web.colorDirty = false;

    const positions = raw.positions as ArrayLike<number>;
    const quats = raw.quats as ArrayLike<number>;
    const half = raw.halfExtents as ArrayLike<number>;
    const colors = raw.colors;
    const kinds = raw.kinds as ArrayLike<number> | undefined;

    for (let i = 0; i < count; i++) {
      const p = i * 3;
      const q = i * 4;
      const kind = kinds ? kinds[i] : 0;
      const batch = kind === KIND_PALLET ? pallets : kind === KIND_TOTE ? totes : kind === KIND_PART ? totes : boxes;
      const slot = batch.count;
      pos.set(positions[p], positions[p + 1], positions[p + 2]);
      quat.set(quats[q], quats[q + 1], quats[q + 2], quats[q + 3]);
      if (batch === boxes) scale.set(half[p] * 2, half[p + 1] * 2, half[p + 2] * 2);
      else scale.set(1, 1, 1);
      matrix.compose(pos, quat, scale);
      batch.mesh.setMatrixAt(slot, matrix);
      color.setRGB(readComponent(colors, p, 1), readComponent(colors, p + 1, 1), readComponent(colors, p + 2, 1), THREE.SRGBColorSpace);
      batch.mesh.setColorAt(slot, color);
      batch.colorDirty = true;
      batch.count = slot + 1;
    }

    const rowOf = new Map<number, number>();
    const ids = Array.isArray(raw.ids) ? raw.ids : [];
    for (let i = 0; i < Math.min(count, ids.length); i++) rowOf.set(Number(ids[i]), i);
    for (const dressing of dressings) {
      const anchor = rowOf.get(Number(dressing?.anchor));
      if (anchor === undefined) continue;
      const p = anchor * 3;
      const q = anchor * 4;
      const min = dressing.min as number[];
      const max = dressing.max as number[];
      pos.set(positions[p], positions[p + 1], positions[p + 2]);
      quat.set(quats[q], quats[q + 1], quats[q + 2], quats[q + 3]);
      anchorMatrix.compose(pos, quat, scale.set(1, 1, 1));
      pos.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
      scale.set(Math.max(0.0001, max[0] - min[0]), Math.max(0.0001, max[1] - min[1]), Math.max(0.0001, max[2] - min[2]));
      localMatrix.compose(pos, quat.identity(), scale);
      matrix.multiplyMatrices(anchorMatrix, localMatrix);
      const slot = film.count;
      film.mesh.setMatrixAt(slot, matrix);
      const rgb = Array.isArray(dressing.color) ? dressing.color : [1, 1, 1];
      film.mesh.setColorAt(slot, color.setRGB(rgb[0], rgb[1], rgb[2]));
      film.colorDirty = true;
      film.count = slot + 1;

      const sheet = dressing.web;
      if (!sheet) continue;
      const dx = sheet.to[0] - sheet.from[0];
      const dz = sheet.to[1] - sheet.from[1];
      const length = Math.max(0.0001, Math.hypot(dx, dz));
      const height = Math.max(0.0001, sheet.y1 - sheet.y0);
      const edge = Math.min(0.025, height);
      quat.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.atan2(-dz, dx));
      for (const [y, h] of [[sheet.y0, height], [sheet.y0, edge], [sheet.y1 - edge, edge]]) {
        pos.set(sheet.from[0], y, sheet.from[1]);
        matrix.compose(pos, quat, scale.set(length, h, 1));
        const webSlot = web.count;
        web.mesh.setMatrixAt(webSlot, matrix);
        web.mesh.setColorAt(webSlot, color);
        web.colorDirty = true;
        web.count = webSlot + 1;
      }
    }

    for (const batch of [boxes, pallets, totes, film, web]) {
      batch.mesh.count = batch.count;
      batch.mesh.instanceMatrix.needsUpdate = true;
      if (batch.colorDirty && batch.mesh.instanceColor) batch.mesh.instanceColor.needsUpdate = true;
      batch.mesh.boundingSphere = null;
      batch.mesh.visible = enabled && batch.count > 0;
    }
    instances = boxes.count + pallets.count + totes.count;
    groups = new Set((raw.partIds ?? []).slice(0, count)).size;
    options.onRender();
  }

  function clear() {
    for (const batch of [boxes, pallets, totes, film, web]) {
      batch.count = 0;
      batch.mesh.count = 0;
      batch.mesh.instanceMatrix.needsUpdate = true;
    }
    appliedFrame = null;
    instances = 0;
    groups = 0;
  }

  function setVisible(value: boolean) {
    enabled = value;
    group.visible = value;
    for (const batch of [boxes, pallets, totes, film, web]) batch.mesh.visible = value && batch.count > 0;
    options.onRender();
  }

  return {
    bind, update, clear, setVisible,
    get visible() { return enabled; },
    get size() { return instances; },
    summary() {
      return {
        tracks: groups,
        carts: instances,
        pallets: pallets.count,
        films: film.count,
        webs: web.count / 3,
        moving: 0,
        note: CARGO_NOTE,
      };
    },
  };
}

export type CargoFlow = ReturnType<typeof createCargoFlow>;
