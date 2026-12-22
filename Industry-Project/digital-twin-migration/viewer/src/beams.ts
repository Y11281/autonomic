// beams.ts —— 传感器激光束可见线（把原项目的传感束外观移植到孪生渲染层）。
//
// 唯一语义权威（逐条对照只读原件）：
//   src/render/parts/sensor.ts L22-27            BEAM_GREEN 0x00ff00 / BEAM_RED 0xff3322 / BEAM_RADIUS 0.006
//                                                / beamGeo = CylinderGeometry(1,1,1,8).rotateX(π/2)（沿本地 +Z）
//   src/render/sensorBeamOverlay.ts              场景级 InstancedMesh bank：MeshBasicMaterial
//                                                {color:0xffffff, transparent, opacity:0.85, toneMapped:false, depthWrite:false}
//                                                + depthTest 保持 true（L18-20：真实护栏金属仍应遮住束）；
//                                                实例自带世界位姿（bank 恒等 + matrixAutoUpdate=false）；
//                                                count=0 必须 visible=false（空 bank 不占一次 draw）；instanceColor 建 bank 时
//                                                就按容量分配，否则着色器编译时无逐实例色路径、束全画成白（L112-115）；
//                                                renderOrder 10、frustumCulled false、castShadow/receiveShadow false、raycast 空操作。
//   src/render/parts/sdk/rigBeams.ts L27-74      每束 axis 缺省 [0,0,1]；aim 每个 probe 都重写（束不继承零件矩阵，
//                                                零件一动就要重算）；未命中画到 range 全长，命中画到 min(distance, range)；
//                                                tint:'hit' 用被检货物色，否则命中红；色调只在真变化时改（稳态束不该每帧标脏）。
//   src/render/parts/sdk/rig.ts L844-851         rangeParam / showParam 读 resolvePartParams 的**参数**值（不是帧里 values）：
//                                                paramRange 仅当有限正数才生效；shown = 未声明 showParam || 参数 !== false。
//   src/render/viewport/view.ts L1977-1984       运行时 probeBeam **只查 frame.beamHits[partId][linkName]**（sim 的 castBeam
//                                                结果，与 ctx.sense 同一次查询），`!h || !h.hit || h.distance > maxDist`
//                                                一律算未命中 —— 画面因此永远不会与 PLC 读到的标签打架。
//
// 原点与朝向：beam link 在 catalog 里全是 shape.kind='frame'（GLB 导出会溶解掉，三维树里没有可借用的节点），
// 所以必须走 rig-fk.ts 的权威 FK（rigWorldPosesInto 原件，本文件不重写公式）取该 link 的零件空间位姿，
// 再乘零件空间节点的世界矩阵。零件空间节点与 basePoses 的写入目标同一条规则（poseTarget）。
//
// 本场景实况（作者参数，不是我们的取舍）：13 个 dt.diffuse-sensor + 3 个 dt.light-curtain（各 4 束）
// showBeam=true → 25 条应可见；dt.barcode-scanner / dt.stretch-wrapper / dt.flex-conveyor 的
// showBeam=false → 按权威一条都不画。

import * as THREE from 'three';
import { createPartRig, normalizeCatalog, type CatalogPackage, type PartRig } from './sim/rig-fk.js';
import { poseTarget } from './pose-target.js';

const BEAM_GREEN = new THREE.Color(0x00ff00); // sensor.ts L22
const BEAM_RED = new THREE.Color(0xff3322); // sensor.ts L23
const BEAM_RADIUS = 0.006; // sensor.ts L24
const _z = new THREE.Vector3(0, 0, 1); // beamGeo 沿 +Z

// 每帧复用的临时量（与原件同：单线程渲染回路，跨帧不留值）
const _linkMat = new THREE.Matrix4();
const _worldMat = new THREE.Matrix4();
const _unit = new THREE.Vector3(1, 1, 1);
const _origin = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scaleOut = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _aimQ = new THREE.Quaternion();
const _hitColor = new THREE.Color();

/** catalog geometry.links[i].beam（partPackage.ts L464 的形态）。 */
type BeamSpec = { range: number; rangeParam?: string; showParam?: string; axis?: number[]; tint?: string };

export interface BeamVisual {
  instanceId: string;
  /** beam link 名，同时是 frame.beamHits[partId] 的键（sim 侧按 link 名回传）。 */
  name: string;
  packageId: string;
  spec: BeamSpec;
  rig: PartRig;
  linkIndex: number;
  axis: THREE.Vector3;
  range: number;
  /** rangeParam 解析出的长度（有限正数）；null = 用声明 range。 */
  paramRange: number | null;
  shown: boolean;
  tintHit: boolean;
  /** 零件空间节点：link 位姿再乘它的世界矩阵才落到场景。 */
  space: THREE.Object3D;
  // ── 逐束现值（SensorBeam 的等价物）──
  show: boolean;
  visible: boolean;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  length: number;
  color: THREE.Color;
}

/** aim：与 SensorBeam.aim 同判据 —— 位置/朝向/长度任一变化才算脏，且把中点与 +Z→dir 四元数存下来。 */
function aim(bv: BeamVisual, origin: THREE.Vector3, dir: THREE.Vector3, length: number): boolean {
  _aimQ.setFromUnitVectors(_z, dir);
  _mid.copy(dir).multiplyScalar(length / 2).add(origin);
  if (bv.length === length && bv.position.equals(_mid) && bv.quaternion.equals(_aimQ)) return false;
  bv.position.copy(_mid);
  bv.quaternion.copy(_aimQ);
  bv.length = length;
  return true;
}

/** 与 sensorBeamOverlay.ts drawnInScene 同：自身与全部祖先都 visible 且最终挂在 Scene 上才算在画。 */
function drawnInScene(node: THREE.Object3D): boolean {
  let cursor: THREE.Object3D | null = node;
  for (;;) {
    if (!cursor.visible) return false;
    if (cursor.parent === null) return (cursor as Partial<THREE.Scene>).isScene === true;
    cursor = cursor.parent;
  }
}

export function createSensorBeams(options: {
  scene: THREE.Scene;
  getRoots: () => Map<string, THREE.Object3D>;
  getCatalog: () => unknown;
  instances: { id: string; packageId?: string | null; params?: Record<string, unknown> }[];
  onRender: () => void;
}) {
  const visuals: BeamVisual[] = [];
  const gaps: string[] = [];
  const counts = { parts: 0, beams: 0, shown: 0, hiddenByParam: 0 };
  let enabled = true;
  let hitPartsLastFrame = 0;
  let aimWrites = 0;
  let tintFlips = 0;
  /** 上一包的命中表（位姿包按内容变化补送，不带即沿用）与它所属周期。 */
  let lastHits: Record<string, Record<string, any>> | undefined;
  let lastCycleId: unknown = null;

  // ── bank：一条实例化 draw 画完整场所有束 ──────────────────────────────────
  const geometry = new THREE.CylinderGeometry(1, 1, 1, 8);
  geometry.rotateX(Math.PI / 2); // beamGeo：沿本地 +Z、半径 1、高 1、中心在原点
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.85,
    toneMapped: false,
    depthWrite: false,
  });
  let mesh: THREE.InstancedMesh | null = null;

  function mint(capacity: number): THREE.InstancedMesh {
    const bank = new THREE.InstancedMesh(geometry, material, capacity);
    bank.count = 0;
    bank.visible = false; // 空 bank 不变量
    bank.castShadow = false;
    bank.receiveShadow = false;
    bank.raycast = () => {}; // 纯叠层，永不作为拾取/碰撞目标
    bank.renderOrder = 10; // depthWrite:false 的束必须排在它前面那些实体之后
    bank.matrixAutoUpdate = false; // 恒等；实例矩阵自带世界位姿
    bank.frustumCulled = false; // 逐帧重写，视锥裁剪只会让束忽隐忽现
    bank.name = 'dt-sensor-beams';
    bank.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    bank.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
    bank.instanceColor.setUsage(THREE.DynamicDrawUsage);
    return bank;
  }

  function ensureCapacity(needed: number): void {
    if (mesh && needed <= mesh.instanceMatrix.count) return;
    let cap = mesh ? mesh.instanceMatrix.count : 8;
    while (cap < needed) cap *= 2;
    if (mesh) {
      options.scene.remove(mesh);
      mesh.dispose();
    }
    mesh = mint(cap);
    options.scene.add(mesh);
  }

  /** 重写实例缓冲：只在有束移动/换色/显隐的帧调用（原件 flush 的同一节制）。 */
  function flush(): void {
    let n = 0;
    for (const bv of visuals) if (bv.visible) n++;
    if (n > 0) ensureCapacity(n);
    if (!mesh) return;
    let i = 0;
    for (const bv of visuals) {
      if (!bv.visible) continue;
      _scaleOut.set(BEAM_RADIUS, BEAM_RADIUS, Math.max(bv.length, 1e-4));
      mesh.setMatrixAt(i, _linkMat.compose(bv.position, bv.quaternion, _scaleOut));
      mesh.setColorAt(i, bv.color);
      i++;
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.visible = n > 0;
  }

  /** 绑定：只认 catalog 里真有 beam 声明的 link；没有声明就一条不画（不发明）。 */
  function bind() {
    visuals.length = 0;
    gaps.length = 0;
    lastHits = undefined;
    lastCycleId = null;
    aimWrites = 0;
    tintFlips = 0;
    counts.parts = counts.beams = counts.shown = counts.hiddenByParam = 0;
    const catalog = normalizeCatalog(options.getCatalog());
    if (!catalog.length) {
      gaps.push('beam: catalog 未加载，无 beam 声明可绑');
      return { parts: 0, beams: 0, shown: 0, hiddenByParam: 0 };
    }
    const byId = new Map<string, CatalogPackage>();
    for (const pkg of catalog) byId.set(pkg.id, pkg);
    const roots = options.getRoots();
    for (const instance of options.instances) {
      const packageId = instance.packageId || '';
      const pkg = byId.get(packageId);
      if (!pkg) continue;
      const links = pkg.geometry?.links ?? [];
      const declared: { name: string; index: number; spec: BeamSpec }[] = [];
      links.forEach((link, index) => {
        const spec = (link as { beam?: BeamSpec }).beam;
        if (spec && typeof spec.range === 'number') declared.push({ name: link.name, index, spec });
      });
      if (!declared.length) continue;
      const root = roots.get(instance.id);
      if (!root) {
        gaps.push(`beam: ${instance.id}（${packageId}）声明 ${declared.length} 束但场景无节点`);
        continue;
      }
      const rig = createPartRig(pkg, instance.params);
      if (!rig) {
        gaps.push(`beam: ${instance.id} catalog 缺 geometry.links，求不出 beam 原点`);
        continue;
      }
      const space = poseTarget(root);
      counts.parts++;
      for (const row of declared) {
        const params = rig.params as Record<string, unknown>;
        const v = row.spec.rangeParam !== undefined ? params[row.spec.rangeParam] : undefined;
        const shown = row.spec.showParam === undefined || params[row.spec.showParam] !== false;
        if (shown) counts.shown++;
        else counts.hiddenByParam++;
        visuals.push({
          instanceId: instance.id,
          name: row.name,
          packageId,
          spec: row.spec,
          rig,
          linkIndex: row.index,
          axis: new THREE.Vector3(row.spec.axis?.[0] ?? 0, row.spec.axis?.[1] ?? 0, row.spec.axis?.[2] ?? 1).normalize(),
          range: row.spec.range,
          paramRange: typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null,
          shown,
          tintHit: row.spec.tint === 'hit',
          space,
          show: false,
          visible: false,
          position: new THREE.Vector3(),
          quaternion: new THREE.Quaternion(),
          length: 0,
          color: new THREE.Color().copy(BEAM_GREEN),
        });
        counts.beams++;
      }
    }
    flush();
    return { ...counts };
  }

  /** 一帧：权威 FK → beam link 世界位姿 → 查 beamHits → 写束的瞄准/色调/显隐。 */
  function update(frame: any): boolean {
    if (!enabled || !visuals.length) return false;
    const raw = frame?.raw ?? frame;
    const joints = (raw?.joints ?? {}) as Record<string, Record<string, number>>;
    const subPoses = (raw?.subPoses ?? {}) as Record<string, unknown>;
    const hits = (raw?.beamHits ?? frame?.state?.beamHits) as Record<string, Record<string, any>> | undefined;
    // 位姿包只在内容有变化时带 beamHits（W1a 的补送规则）：不带 = 与上一包相同，绝不能当成"谁都没照到"，
    // 否则全场束会在多数包里闪回满量程绿。换周期（复位/重演）时缓存作废，回到"无命中"的权威初值。
    const cycleId = frame?.cycleId;
    if (cycleId !== undefined && cycleId !== lastCycleId) {
      lastCycleId = cycleId;
      if (hits === undefined) lastHits = undefined;
    }
    const effective = hits ?? (cycleId === lastCycleId ? lastHits : undefined);
    if (hits) lastHits = hits;
    if (effective) hitPartsLastFrame = Object.keys(effective).length;
    const flatOf = new Map<PartRig, Float64Array>();
    let changed = false;

    for (const bv of visuals) {
      const wantShow = bv.shown && drawnInScene(bv.space);
      if (!wantShow) {
        if (bv.show) { bv.show = false; changed = true; }
        continue;
      }
      let flat = flatOf.get(bv.rig);
      if (!flat) {
        flat = bv.rig.world(joints[bv.instanceId] ?? {}, subPoses[bv.instanceId] as never);
        flatOf.set(bv.rig, flat);
      }
      const o = bv.linkIndex * 7;
      _origin.set(flat[o], flat[o + 1], flat[o + 2]);
      _quat.set(flat[o + 3], flat[o + 4], flat[o + 5], flat[o + 6]);
      bv.space.updateWorldMatrix(true, false); // 局部刚被写过（关节/摆位），世界矩阵必须现算
      _worldMat.multiplyMatrices(bv.space.matrixWorld, _linkMat.compose(_origin, _quat, _unit));
      _worldMat.decompose(_origin, _quat, _scaleOut); // 与 getWorldPosition/Quaternion 同口径
      _dir.copy(bv.axis).applyQuaternion(_quat).normalize();

      const range = bv.paramRange ?? bv.range;
      const h = effective?.[bv.instanceId]?.[bv.name];
      // view.ts L1980：非命中 / distance 超过 maxDist 一律当没照到 —— 束画满量程
      const hit = !!h && h.hit === true
        && typeof h.distance === 'number' && Number.isFinite(h.distance) && h.distance <= range;
      const dist = hit ? Math.min(h.distance, range) : range;
      if (aim(bv, _origin, _dir, dist)) { changed = true; aimWrites++; }
      if (hit) {
        const c = Array.isArray(h.color) ? h.color : null;
        const want = bv.tintHit && c ? _hitColor.setRGB(c[0] ?? 1, c[1] ?? 1, c[2] ?? 1, THREE.SRGBColorSpace) : BEAM_RED;
        if (!bv.color.equals(want)) { bv.color.copy(want); changed = true; tintFlips++; }
      } else if (!bv.color.equals(BEAM_GREEN)) {
        bv.color.copy(BEAM_GREEN);
        changed = true;
        tintFlips++;
      }
      if (!bv.show) changed = true;
      bv.show = true;
    }

    // 显隐每帧与零件可见性取与（syncSensorBeams 的等价物）：束不是零件的后代，藏零件不会自动藏束。
    for (const bv of visuals) {
      const visible = bv.show && drawnInScene(bv.space);
      if (visible !== bv.visible) { bv.visible = visible; changed = true; }
    }
    if (changed) {
      flush();
      options.onRender();
    }
    return changed;
  }

  return {
    bind,
    update,
    setEnabled(on: boolean) {
      if (enabled === on) return;
      enabled = on;
      for (const bv of visuals) bv.visible = on && bv.show && drawnInScene(bv.space);
      flush();
      options.onRender();
    },
    get enabled() { return enabled; },
    get gaps() { return gaps; },
    get counts() { return counts; },
    /** 与 sensorBeamDebug() 同：逐束回当前世界瞄准，供探针核对。 */
    debug() {
      const rows = visuals.map((bv) => {
        _dir.copy(_z).applyQuaternion(bv.quaternion);
        const start = _origin.copy(bv.position).addScaledVector(_dir, -bv.length / 2);
        const end = _mid.copy(bv.position).addScaledVector(_dir, bv.length / 2);
        return {
          instanceId: bv.instanceId,
          link: bv.name,
          packageId: bv.packageId,
          visible: bv.visible,
          shown: bv.shown,
          usedRangeM: bv.paramRange ?? bv.range,
          declaredRangeM: bv.range,
          axis: [bv.axis.x, bv.axis.y, bv.axis.z].map((x) => +x.toFixed(4)),
          lengthM: +bv.length.toFixed(4),
          origin: [start.x, start.y, start.z].map((x) => +x.toFixed(4)),
          end: [end.x, end.y, end.z].map((x) => +x.toFixed(4)),
          color: [bv.color.r, bv.color.g, bv.color.b].map((x) => +x.toFixed(4)),
        };
      });
      const visible = rows.filter((r) => r.visible).length;
      return {
        enabled,
        bank: mesh
          ? {
            instances: mesh.count,
            visible: mesh.visible,
            capacity: mesh.instanceMatrix.count,
            depthTest: material.depthTest,
            depthWrite: material.depthWrite,
            transparent: material.transparent,
            opacity: material.opacity,
            toneMapped: material.toneMapped,
            renderOrder: mesh.renderOrder,
            radiusM: BEAM_RADIUS,
          }
          : null,
        parts: counts.parts,
        beams: counts.beams,
        visibleBeams: visible,
        greenBeams: rows.filter((r) => r.visible && r.color[1] > 0.9 && r.color[0] < 0.01).length,
        redBeams: rows.filter((r) => r.visible && r.color[0] > 0.9).length,
        shownByParam: counts.shown,
        hiddenByParam: counts.hiddenByParam,
        hitPartsLastFrame,
        aimWrites,
        tintFlips,
        gaps,
        beamRows: rows,
      };
    },
    dispose() {
      visuals.length = 0;
      if (mesh) {
        options.scene.remove(mesh);
        mesh.dispose();
        mesh = null;
      }
      geometry.dispose();
      material.dispose();
    },
  };
}

export type SensorBeams = ReturnType<typeof createSensorBeams>;
