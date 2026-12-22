// 视图 2：第一人称巡检漫游 —— 自主设计的沉浸式走厂（非 引擎 编辑器 UI）。
// 加载真实迁移工厂 GLB，用自主 FPS 控制器（src/pilot.ts）以真人视角行走；
// 碰撞/地面/台阶对真实几何做射线检测（空间网格宽相加速）；设备动作由忠实驱动帧实时驱动（复用 live/cargo）。
// 连续渲染（漫游需要每帧物理 + 画面），E 就近查看设备，Esc 退出指针锁定回到入口门。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createFidelityEnvironment, dressGlassByName, dressMetals, enableShadows } from '../render/fidelity';
import { loadDriveContract, type DriveContract } from '../drive-contract.js';
import { createLiveJoints, type LiveManifestLike } from '../live.js';
import { createCargoFlow } from '../cargo.js';
import { isDynamicCargoPackage } from '../dynamic-cargo.js';
import { createRigAppliers } from '../rig-appliers.js';
import { createSensorBeams } from '../beams.js';
import { bootstrapSource, pillKind } from '../sim/source-bootstrap.js';
import { createPilot, type Pilot, type PilotHit } from '../pilot.js';
import { normalizeCatalog, type CatalogPackage } from '../sim/rig-fk.js';
import { createPosePlayer } from '../sim/pose-player.js';
import type { Shell } from '../ui/shell.js';

interface Instance { id: string; name: string; type: string; packageId: string; modelKey?: string; hidden?: boolean; }
interface Manifest { units: string; upAxis: string; camera: { position: [number, number, number]; target: [number, number, number] }; models: any[]; instances: Instance[]; factory: { file: string }; }

const HUD = `
<div class="wh-cross"><i></i></div>
<div class="wh-panel wh-status"><h3>巡检状态</h3>
  <div class="wh-row"><span>位置 (m)</span><b id="wh-pos">—</b></div>
  <div class="wh-row"><span>速度</span><b id="wh-speed">0.0 m/s</b></div>
  <div class="wh-row"><span>姿态</span><b id="wh-ground">—</b></div>
  <div class="wh-row"><span>转向</span><b id="wh-look">待进入</b></div>
  <div class="wh-row"><span>仿真时钟</span><b id="wh-clock">0 s</b></div>
  <div class="wh-row"><span>渲染</span><b id="wh-fps">— fps</b></div>
</div>
<div class="wh-panel wh-compass"><div class="wh-dial" id="wh-dial">0°</div><small id="wh-dir">北 N</small></div>
<div class="wh-panel wh-help"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> 移动 · <kbd>Shift</kbd> 跑 · <kbd>Space</kbd> 跳 · 鼠标转向 · <kbd>E</kbd> 查看设备 · <kbd>Esc</kbd> 退出</div>
<div class="wh-panel wh-interact" id="wh-interact" hidden><strong id="wh-interact-name">设备</strong><small>按 <kbd>E</kbd> 查看详情</small></div>
<div class="wh-panel wh-device" id="wh-device" hidden><h3 id="wh-dev-name">设备</h3><div id="wh-dev-body"></div><button type="button" id="wh-dev-close">关闭</button></div>
`;

const CELL = 4;
const DOWN = new THREE.Vector3(0, -1, 0);

export async function mountWalk(shell: Shell) {
  const stage = document.getElementById('walk-stage');
  const hud = document.getElementById('walk-hud');
  const gate = document.getElementById('walk-gate');
  const enterBtn = document.getElementById('walk-enter') as HTMLButtonElement | null;
  if (enterBtn) enterBtn.disabled = true; // 资产/控制器就绪前禁止死点击
  if (!stage || !hud || !gate) throw new Error('缺少漫游视图节点');
  hud.innerHTML = HUD;
  const get = (id: string) => document.getElementById(id);
  const setText = (id: string, text: string) => { const n = get(id); if (n) n.textContent = text; };

  // ── 三维场景 ──────────────────────────────────────────────────────────────
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 2000);
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  stage.append(renderer.domElement);
  const fidelity = createFidelityEnvironment(scene, renderer);
  let lastShadowTick = -1;
  const markShadow = (tick: number | undefined) => {
    if (typeof tick !== 'number' || tick === lastShadowTick) return;
    lastShadowTick = tick;
    fidelity.refreshKeyShadow();
  };

  const resize = new ResizeObserver(() => {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  });
  resize.observe(stage);

  // ── 资产 ──────────────────────────────────────────────────────────────────
  const manifestRes = await fetch(new URL('data/manifest.json', document.baseURI));
  if (!manifestRes.ok) throw new Error(`manifest.json HTTP ${manifestRes.status}`);
  const manifest = await manifestRes.json() as Manifest;
  if (manifest.units !== 'metre' || manifest.upAxis !== 'Y') throw new Error('manifest 不符合 metre / Y 迁移 schema');
  const instances = new Map<string, Instance>();
  for (const item of manifest.instances) instances.set(String(item.id), item);
  let drive: DriveContract | null = null;
  try { drive = await loadDriveContract(document.baseURI); } catch (error) { console.warn('[dt-walk] 驱动契约读取失败', error); }
  // 权威 FK 的 rest 来源：source/catalog.json（缺它行走视图不会驱动设备，只会显示静止模型）。
  let catalogPackages: CatalogPackage[] = [];
  try {
    const catalogRes = await fetch(new URL('source/catalog.json', document.baseURI));
    if (catalogRes.ok) catalogPackages = normalizeCatalog(await catalogRes.json());
  } catch (error) { console.warn('[dt-walk] 零件包 catalog 读取失败', error); }

  const roots = new Map<string, THREE.Object3D>();
  let model: THREE.Group | null = null;
  const loader = new GLTFLoader();
  const url = new URL(manifest.factory.file, document.baseURI).href;
  const gltf = await loader.loadAsync(url);
  model = gltf.scene;
  enableShadows(model);
  dressMetals(model);
  dressGlassByName(model);
  model.traverse(node => {
    const partId = node.userData.partId === undefined ? undefined : String(node.userData.partId);
    const id = partId ?? node.name;
    const source = instances.get(id);
    if (!source) return;
    if (partId !== undefined) {
      node.userData.dtInstanceId = id;
      if (!roots.has(id)) roots.set(id, node);
    }
    if (isDynamicCargoPackage(source.packageId)) {
      node.userData.dynamicCargo = true;
      node.visible = false;
    } else if (source.hidden) {
      node.visible = false;
    }
    if (!(node instanceof THREE.Mesh)) return;
    if (!roots.has(id)) roots.set(id, node);
  });
  scene.add(model);

  // ── 碰撞宽相：真实网格世界 AABB → 均匀空间网格 ──────────────────────────────
  const grid = new Map<string, THREE.Object3D[]>();
  const boxes = new Map<THREE.Object3D, THREE.Box3>();
  model.updateWorldMatrix(true, true);
  model.traverseVisible(node => {
    if (!(node instanceof THREE.Mesh) || !node.visible) return;
    let box: THREE.Box3 | null = null;
    if (node instanceof THREE.InstancedMesh) {
      node.computeBoundingBox();
      if (node.boundingBox) box = node.boundingBox.clone().applyMatrix4(node.matrixWorld);
    } else {
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
      if (node.geometry.boundingBox) box = node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld);
    }
    if (!box || box.isEmpty()) return;
    boxes.set(node, box);
    const x0 = Math.floor(box.min.x / CELL), x1 = Math.floor(box.max.x / CELL);
    const z0 = Math.floor(box.min.z / CELL), z1 = Math.floor(box.max.z / CELL);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const k = x + ',' + z;
      let arr = grid.get(k);
      if (!arr) { arr = []; grid.set(k, arr); }
      arr.push(node);
    }
  });
  const raycaster = new THREE.Raycaster();
  raycaster.near = 0;
  const candidateSet = new Set<THREE.Object3D>();
  function candidates(origin: THREE.Vector3, direction: THREE.Vector3, far: number): THREE.Object3D[] {
    candidateSet.clear();
    const ex = origin.x + direction.x * far, ez = origin.z + direction.z * far;
    const x0 = Math.floor(Math.min(origin.x, ex) / CELL) - 1, x1 = Math.floor(Math.max(origin.x, ex) / CELL) + 1;
    const z0 = Math.floor(Math.min(origin.z, ez) / CELL) - 1, z1 = Math.floor(Math.max(origin.z, ez) / CELL) + 1;
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const arr = grid.get(x + ',' + z);
      if (arr) for (const node of arr) candidateSet.add(node);
    }
    return [...candidateSet];
  }
  const normalMatrix = new THREE.Matrix3();
  const instanceMatrix = new THREE.Matrix4();
  function raycast(origin: THREE.Vector3, direction: THREE.Vector3, far: number): PilotHit | null {
    raycaster.set(origin, direction);
    raycaster.far = far;
    const hits = raycaster.intersectObjects(candidates(origin, direction, far), false);
    const hit = hits[0];
    if (!hit) return null;
    const normal = hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0);
    const object = hit.object;
    if (object instanceof THREE.InstancedMesh && hit.instanceId !== undefined && hit.instanceId !== null) {
      object.getMatrixAt(hit.instanceId, instanceMatrix);
      instanceMatrix.premultiply(object.matrixWorld);
      normal.applyMatrix3(normalMatrix.getNormalMatrix(instanceMatrix));
    } else {
      normal.applyMatrix3(normalMatrix.getNormalMatrix(object.matrixWorld));
    }
    normal.normalize();
    return { distance: hit.distance, point: hit.point.clone(), normal, object };
  }

  // ── 出生点：站在导出相机目标后方 6 m 的开阔处，面向单元格 ────────────────────
  const target = new THREE.Vector3(...manifest.camera.target);
  const camPos = new THREE.Vector3(...manifest.camera.position);
  const back = camPos.clone().sub(target); back.y = 0;
  if (back.lengthSq() < 0.01) back.set(0, 0, 1);
  back.normalize();
  // 出生点：沿导出相机反方向退到开阔地面。从低处（2.5 m）向下探地、只接受近地面
  // （≤0.4 m）命中，避免把出生点放到货架/设备顶面；逐步后退直到找到可站立地面。
  let spawn = new THREE.Vector3(target.x, 0, target.z);
  for (const dist of [6, 8, 10, 12, 14, 16, 18]) {
    const px = target.x + back.x * dist;
    const pz = target.z + back.z * dist;
    const floorHit = raycast(new THREE.Vector3(px, 2.5, pz), DOWN, 3);
    if (floorHit && floorHit.point.y <= 0.4) { spawn = new THREE.Vector3(px, floorHit.point.y, pz); break; }
    if (dist === 18) spawn = new THREE.Vector3(px, 0, pz);
  }
  const look = target.clone().sub(spawn);
  const initialYaw = Math.atan2(-look.x, -look.z);

  // ── 数据层：忠实驱动帧 → 关节 + 货物流动 ────────────────────────────────────
  let latestFrame: any = null;
  let latestPose: any = null;
  let lastPoseAt = 0;
  let lastPoseSimTime: number | null = null;
  const live = createLiveJoints({
    getDrive: () => drive,
    getRoots: () => roots,
    getCatalog: () => catalogPackages,
    getManifest: () => manifest as unknown as LiveManifestLike,
    isManual: () => false,
    onRender: () => {},
  });
  live.bind();
  const cargo = createCargoFlow({ scene, onRender: () => {} });
  cargo.bind(drive, roots);
  const rig = createRigAppliers({
    getRoots: () => roots,
    instances: Array.from(instances.values()) as { id: string; packageId?: string | null; params?: Record<string, unknown> }[],
    baseURI: document.baseURI,
    onRender: () => {},
  });
  // 传感器激光束：巡检视角里"激光口在发光"必须看得见实际那一段光（权威 beam 通道，见 beams.ts）。
  const beams = createSensorBeams({
    scene,
    getRoots: () => roots,
    getCatalog: () => catalogPackages,
    instances: Array.from(instances.values()) as { id: string; packageId?: string | null; params?: Record<string, unknown> }[],
    onRender: () => {},
  });
  beams.bind();
  let lastRawSimTime: number | null = null;
  let lastCycleId: number | null = null;
  (window as unknown as { walkTwin: unknown }).walkTwin = {
    get model() { return model; },
    get roots() { return roots; },
    get cargo() { return cargo; },
    get collisionBoxes() { return boxes; },
    get beams() { return beams; },
  };

  // ── 控制器 ────────────────────────────────────────────────────────────────
  const pilot: Pilot = createPilot({
    camera,
    dom: renderer.domElement,
    raycast,
    onLockChange: locked => {
      gate.hidden = locked;
      hud.setAttribute('aria-hidden', String(!locked));
      setText('wh-look', locked ? (pilot.lookMode === 'drag' ? '拖拽转向' : '指针锁定') : '待进入');
      if (!locked) { const card = get('wh-device'); if (card) card.hidden = true; }
    },
    onInteract: () => interact(),
  });
  pilot.place(spawn, initialYaw);

  enterBtn?.addEventListener('click', () => pilot.enter(spawn, initialYaw));
  if (enterBtn) enterBtn.disabled = false;
  // 锁定后点击画面也可重新进入（Esc 退出后）。
  renderer.domElement.addEventListener('click', () => { if (!pilot.locked && gate.hidden === false) pilot.enter(spawn, initialYaw); });

  // ── 就近查看设备 ──────────────────────────────────────────────────────────
  const viewDir = new THREE.Vector3();
  function instanceIdOf(object: THREE.Object3D): string | null {
    let cursor: THREE.Object3D | null = object;
    while (cursor) {
      if (cursor.userData.dtInstanceId) return String(cursor.userData.dtInstanceId);
      if (cursor.userData.partId !== undefined) return String(cursor.userData.partId);
      if (instances.has(cursor.name)) return cursor.name;
      cursor = cursor.parent;
    }
    return null;
  }
  function aimedDevice(): { id: string; name: string } | null {
    camera.getWorldDirection(viewDir);
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
    raycaster.far = 4.5;
    const hits = raycaster.intersectObjects(candidates(camera.position, viewDir, 4.5), false);
    for (const hit of hits) {
      const id = instanceIdOf(hit.object);
      if (id) return { id, name: instances.get(id)?.name || id };
    }
    return null;
  }
  function interact() {
    const aimed = aimedDevice();
    const card = get('wh-device');
    if (!card) return;
    if (!aimed) { card.hidden = true; return; }
    const state = latestFrame?.state?.devices?.find((d: any) => d.instanceId === aimed.id);
    setText('wh-dev-name', aimed.name);
    const body = get('wh-dev-body');
    if (body) {
      body.replaceChildren();
      const rows: [string, string][] = [['实例', aimed.id]];
      if (state) {
        rows.push(['相位', state.phaseLabel + (state.busy ? ' · 运行' : ' · 待机')]);
        rows.push(['关节', `${state.joints.length} 个`]);
        for (const joint of state.joints.slice(0, 6)) rows.push([joint.name, Number(joint.value).toFixed(3)]);
        if (state.surface) rows.push(['输送面', `${state.surface.mode} · ${Number(state.surface.speed).toFixed(2)} m/s`]);
      } else rows.push(['状态', '等待忠实驱动帧…']);
      for (const [label, value] of rows) {
        const row = document.createElement('div');
        row.className = 'wh-row';
        const span = document.createElement('span'); span.textContent = label;
        const b = document.createElement('b'); b.textContent = value;
        row.append(span, b);
        body.append(row);
      }
    }
    card.hidden = false;
  }
  get('wh-dev-close')?.addEventListener('click', () => { const card = get('wh-device'); if (card) card.hidden = true; });

  // ── 数据源 ────────────────────────────────────────────────────────────────
  const boot = await bootstrapSource(document.baseURI);
  shell.setSource({ kind: boot.kind, detail: boot.detail });
  boot.source.subscribe(frame => {
    if (!frame || frame.schema !== 'digital-twin/sim-frame@1') return;
    latestFrame = frame;
    // 位姿通道活着时，整机摆位只由插值路径写；4 Hz 帧的旧 basePoses 再写一遍会把 AGV 每秒拉回 4 次。
    const poseStale = Date.now() - lastPoseAt > 500;
    if (poseStale) {
      live.apply(frame);
      beams.update(frame);
      markShadow(frame.tick);
    }
    const simTime = Number(frame.raw?.simTime);
    const delta = lastRawSimTime !== null && lastCycleId === frame.cycleId ? Math.max(0, simTime - lastRawSimTime) : 0;
    if (frame.raw && Number.isFinite(simTime)) lastRawSimTime = simTime;
    lastCycleId = frame.cycleId ?? null;
    if (frame.raw) rig.apply(frame.raw, delta, { basePoses: poseStale });
    if (frame.raw && poseStale) rig.advance(delta);
  });
  // 同 overview：在两个权威位姿包之间按仿真钟取呈现时刻，60 Hz 落画（sim/pose-player.ts）。
  const posePlayer = createPosePlayer({
    apply: (pose) => {
      lastPoseAt = Date.now();
      const poseSim = Number(pose.simTime);
      const dSim = Number.isFinite(poseSim) && lastPoseSimTime !== null ? Math.max(0, poseSim - lastPoseSimTime) : 0;
      if (Number.isFinite(poseSim)) lastPoseSimTime = poseSim;
      latestPose = pose;
      live.apply(pose);
      rig.applyPoses(pose.raw);
      // 输送面/辊筒/链条按仿真秒增量连续推进（暂停时 simTime 不再前进，自动冻结）。
      if (dSim > 0) rig.advance(Math.min(dSim, 0.2));
      beams.update(pose);
      markShadow(pose.tick);
    },
  });
  boot.source.subscribePose?.(pose => {
    // 断流恢复：丢弃缓冲里的旧包，避免把货物拉回旧位置（残影）。
    if (Date.now() - lastPoseAt > 500) posePlayer.reset();
    posePlayer.push(pose);
  });
  boot.source.subscribeStatus(status => {
    shell.setSource({ kind: pillKind(boot.authRequired, status.state), detail: status.detail });
    const node = get('wh-clock');
    if (node) node.textContent = status.state === 'live' ? `${Number(latestFrame?.clock ?? 0).toFixed(1)} s` : `${status.state} · 旧帧`;
  });
  boot.source.start();

  // ── 连续渲染循环 ──────────────────────────────────────────────────────────
  let last = performance.now();
  let fpsAccum = 0, fpsFrames = 0, fps = 0;
  let hudLast = 0, promptLast = 0;
  const DIRS = ['北 N', '东北 NE', '东 E', '东南 SE', '南 S', '西南 SW', '西 W', '西北 NW'];
  function loop(now: number) {
    requestAnimationFrame(loop);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (pilot.locked) pilot.update(dt);
    const cargoFrame = latestPose && Date.now() - lastPoseAt < 500 ? latestPose : latestFrame;
    if (cargoFrame) cargo.update(cargoFrame, dt);
    renderer.render(scene, camera);

    fpsAccum += dt; fpsFrames++;
    if (fpsAccum >= 0.5) { fps = Math.round(fpsFrames / fpsAccum); fpsAccum = 0; fpsFrames = 0; }
    if (now - hudLast > 120) {
      hudLast = now;
      const p = pilot.position;
      setText('wh-pos', `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`);
      setText('wh-speed', `${pilot.speed.toFixed(1)} m/s`);
      setText('wh-ground', pilot.locked ? (pilot.onGround ? '接地' : '腾空') : '待进入');
      setText('wh-clock', `${Number(latestFrame?.clock ?? 0).toFixed(1)} s`);
      setText('wh-fps', `${fps} fps`);
      const heading = ((-pilot.yaw * 180 / Math.PI) % 360 + 360) % 360;
      setText('wh-dial', `${Math.round(heading)}°`);
      setText('wh-dir', DIRS[Math.round(heading / 45) % 8]);
    }
    if (pilot.locked && now - promptLast > 160) {
      promptLast = now;
      const aimed = aimedDevice();
      const prompt = get('wh-interact');
      if (prompt) {
        if (aimed) { setText('wh-interact-name', aimed.name); prompt.hidden = false; }
        else prompt.hidden = true;
      }
    }
  }
  requestAnimationFrame(loop);
}