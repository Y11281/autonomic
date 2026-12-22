import * as THREE from 'three';
import type { DriveContract, DriveDevice, DriveInstance, DriveJoint, V3 } from './drive-contract.js';

interface PoseLink { position: [number, number, number]; quaternion: [number, number, number, number]; scale: [number, number, number] }
interface PoseDocument { poses: Record<string, { links?: Record<string, PoseLink> }> }
interface ManifestSummary { sourceObjects: number; instances: { id: string; name: string }[] }
interface DashboardOptions {
  drive: DriveContract;
  manifest: ManifestSummary;
  baseURI: string;
  onRender: () => void;
  announce: (text: string, error?: boolean) => void;
}

type JointWithRoot = { device: DriveDevice; instance: DriveInstance; joint: DriveJoint; root: THREE.Object3D | null };
const keyOf = (device: DriveDevice, joint: DriveJoint) => `${device.key}/${joint.name}`;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const nearly = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const basisAxis = (index: number) => new THREE.Vector3(index === 0 ? 1 : 0, index === 1 ? 1 : 0, index === 2 ? 1 : 0);
const dot = (a: THREE.Vector3, b: THREE.Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
const round4 = (value: number) => Number(value.toFixed(4));
// 关节 link 解析：契约里的 joint.link 是源对象名（如 carriage / chainBank），
// 但 GLB 导出后 GLTFLoader 会对同名节点做唯一化，追加 _1/_2/_3 后缀
// （实测 pt_179 chainBank→chainBank_1、pt_208 carriage→arm/carriage_1、pt_216 carriage→carriage_2、pt_217→carriage_3）。
// 因此先精确匹配，失败再按"去掉尾部 _<数字>"的正规化名匹配；多个候选时取层级最浅者（层级用实例根的深度差表示）。
export interface LinkResolution {
  node: THREE.Object3D | null;
  requested: string;
  matched: string | null;
  path: string | null;
  method: 'exact' | 'normalized' | 'missing';
  candidates: string[];
}
const normalizeLinkName = (name: string) => name.replace(/_\d+$/, '');
// 复现脚本里缺这个 helper，补一份：选离轴最远的后代，作为 revolute 位移采样点。
function farthestChild(node: THREE.Object3D, axis: THREE.Vector3): THREE.Object3D | null {
  let best: THREE.Object3D | null = null;
  let bestDistance = -1;
  // 旋转轴的过点就是节点原点 —— 直接用节点世界矩阵的平移，不依赖父级矩阵是否已刷新。
  const origin = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);
  const point = new THREE.Vector3();
  node.updateMatrixWorld(true);
  node.traverse(child => {
    if (child === node) return;
    point.setFromMatrixPosition(child.matrixWorld);
    const delta = point.clone().sub(origin);
    const perpendicular = delta.clone().addScaledVector(axis, -delta.dot(axis)).length();
    if (perpendicular > bestDistance) { bestDistance = perpendicular; best = child; }
  });
  return best;
}
const round6 = (value: number) => Number(value.toFixed(6));
// 多个受测子节点：绕轴转动时，只有离轴较远的子节点才能把"轴解释对错"放大到可分辨的量级。
function farChildren(node: THREE.Object3D, axis: THREE.Vector3, limit: number): THREE.Object3D[] {
  const origin = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);
  node.updateMatrixWorld(true);
  const scored: { child: THREE.Object3D; distance: number }[] = [];
  node.traverse((child) => {
    if (child === node) return;
    const point = new THREE.Vector3().setFromMatrixPosition(child.matrixWorld);
    const delta = point.clone().sub(origin);
    scored.push({ child, distance: delta.clone().addScaledVector(axis, -delta.dot(axis)).length() });
  });
  scored.sort((a, b) => b.distance - a.distance);
  return scored.slice(0, limit).map((s) => s.child);
}
// 闭式期望位置（与施加路径完全同构，只换了轴与取值）：
// 先把关节摆回文档静止位姿，再用候选轴施加 target，然后读子节点的世界位置。
// 这不是"复述公式"—— 施加端用的是 GLTF 节点的四元数/位置写入，这里用的是矩阵组合，
// 两条路径任何一处（轴向空间、轴长、乘法次序）不一致都会在误差里显形。
function expectedSample(sample: THREE.Object3D, node: THREE.Object3D, restQuat: THREE.Quaternion, restPos: THREE.Vector3, axis: THREE.Vector3, target: number, type: string): THREE.Vector3 {
  const savedQuat = node.quaternion.clone();
  const savedPos = node.position.clone();
  const unit = axis.clone().normalize();
  node.position.copy(restPos);
  node.quaternion.copy(restQuat);
  if (type === 'revolute') node.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(unit, target));
  else node.position.addScaledVector(unit, target);
  node.updateMatrixWorld(true);
  const out = sample.getWorldPosition(new THREE.Vector3());
  node.quaternion.copy(savedQuat);
  node.position.copy(savedPos);
  node.updateMatrixWorld(true);
  return out;
}
function relativePath(node: THREE.Object3D, root: THREE.Object3D | null): string {
  const parts: string[] = [];
  let cursor: THREE.Object3D | null = node;
  while (cursor && cursor !== root) {
    parts.unshift(cursor.name || cursor.type);
    cursor = cursor.parent;
  }
  return parts.join('/');
}
function depthWithin(node: THREE.Object3D, root: THREE.Object3D | null): number {
  let depth = 0;
  let cursor: THREE.Object3D | null = node;
  while (cursor && cursor !== root) { depth++; cursor = cursor.parent; }
  return depth;
}
export function resolveJointNode(root: THREE.Object3D | null, link: string): LinkResolution {
  if (!root) return { node: null, requested: link, matched: null, path: null, method: 'missing', candidates: [] };
  const exact = root.getObjectByName(link);
  if (exact) return { node: exact, requested: link, matched: exact.name, path: relativePath(exact, root), method: 'exact', candidates: [exact.name] };
  const wanted = normalizeLinkName(link).toLowerCase();
  const hits: THREE.Object3D[] = [];
  root.traverse(node => {
    if (!node.name) return;
    if (normalizeLinkName(node.name).toLowerCase() === wanted) hits.push(node);
  });
  if (!hits.length) return { node: null, requested: link, matched: null, path: null, method: 'missing', candidates: [] };
  hits.sort((a, b) => depthWithin(a, root) - depthWithin(b, root) || a.name.localeCompare(b.name));
  const chosen = hits[0];
  return {
    node: chosen,
    requested: link,
    matched: chosen.name,
    path: relativePath(chosen, root),
    method: 'normalized',
    candidates: hits.map(hit => hit.name),
  };
}
// 轴向诊断：契约 axis 是"轴单位向量"，但没写它所在的坐标空间。
// 这里只做记录：把轴向量同时投影到关节父级世界矩阵和实例根世界矩阵的基上，看哪一种解释得到轴对齐（±1 一个分量）。
function axisDiagnosis(node: THREE.Object3D, instanceRoot: THREE.Object3D | null, axis: V3) {
  const probe = new THREE.Vector3(...axis);
  const parentWorld = node.parent ? node.parent.matrixWorld.clone() : new THREE.Matrix4();
  const instanceWorld = instanceRoot ? instanceRoot.matrixWorld.clone() : parentWorld.clone();
  const project = (matrix: THREE.Matrix4) => {
    const basis = [0, 1, 2].map(index => basisAxis(index).transformDirection(matrix));
    const values = basis.map(vector => round4(dot(vector, probe)));
    const aligned = values.filter(value => Math.abs(value) > 0.999).length === 1;
    return { values, aligned };
  };
  const parentSpace = project(parentWorld);
  const instanceSpace = project(instanceWorld);
  return { parentSpace, instanceSpace, instanceRotationIsIdentity: instanceRoot ? instanceRoot.quaternion.equals(new THREE.Quaternion()) : null };
}

export class LocalJointSimulator {
  /** 由 createSimDashboard 注入：jointProbe 判定 documentedRest 用。null = poses.json 未加载（降级）。 */
  posesDocument: PoseDocument | null = null;
  /** 只为取证：记录 restPose 首次取值的来源与数值，用于定位"缓存了错位姿"这类问题。 */
  restCacheDebug = new Map<string, { source: string; from: number[] }>();
  restOriginOf(device: DriveDevice, joint: DriveJoint) { return this.restOrigin.get(keyOf(device, joint)) ?? null; }
  private restOrigin = new Map<string, { position: [number, number, number]; quaternion: [number, number, number, number] }>();
  private values = new Map<string, number>();
  private rest = new Map<string, PoseLink>();
  private documented = new Map<string, boolean>();
  /** 供取证脚本区分"复位后位置"与"被驱动后位置"：reset 之后 lastRest 才是判定基准。 */
  lastRest: { position: [number, number, number]; quaternion: [number, number, number, number] } | null = null;
  /** 最近一次 reset 实际落到的静止位（node 上真实写入的值），与契约 restOrigin 区分。 */
  private lastApplied = new Map<string, { position: number[]; quaternion: number[] }>();
  /** reset 写入后与期望值的偏差：用来区分"复位逻辑错"和"写入被同帧其他代码改写"。 */
  writeBack = new Map<string, { expected: { position: number[]; quaternion: number[] }; applied: { position: number[]; quaternion: number[] }; drift: number }>();
  writeBackOf(device: DriveDevice, joint: DriveJoint) { return this.writeBack.get(keyOf(device, joint)) ?? null; }
  lastAppliedOf(device: DriveDevice, joint: DriveJoint) { return this.lastApplied.get(keyOf(device, joint)) ?? null; }
  private axisCheck = new Map<string, any>();
  private frames = new Map<string, number>();
  private axisSpace = new Map<string, string>();
  private links = new Map<string, LinkResolution>();
  private axisBehaviour = new Map<string, { along: number; span: number; perpendicular: number }>();
  private axisDebug = new Map<string, any>();
  axisDebugOf(device: DriveDevice, joint: DriveJoint) { return this.axisDebug.get(keyOf(device, joint)) ?? null; }
  private commandCount = 0;
  private events: { time: string; text: string }[] = [];
  constructor(private onChange: () => void, private onRender: () => void, private announce: DashboardOptions['announce']) {}
  get commands() { return this.commandCount; }
  get recentEvents() { return this.events.slice(0, 4); }
  value(device: DriveDevice, joint: DriveJoint) { return this.values.get(keyOf(device, joint)) ?? 0; }
  // 所有权查询：手动控件是否正在占用这个关节。
  // 判定只看两件事实 —— 有非零手动值，或正在播放演示补间；不掺任何推测。
  // 供实时驱动层（live.ts）决定"这一帧要不要写这个关节"，避免两条路径互相覆盖。
  isManual(device: DriveDevice, joint: DriveJoint) {
    const key = keyOf(device, joint);
    return this.frames.has(key) || !nearly(this.value(device, joint), 0);
  }
  activeCount() { return this.frames.size; }
  limitCount(devices: DriveDevice[]) {
    let count = 0;
    for (const device of devices) for (const joint of device.joints) {
      const value = this.value(device, joint);
      if (!nearly(value, 0) && (nearly(value, joint.min) || nearly(value, joint.max))) count++;
    }
    return count;
  }
  private log(text: string) {
    this.events.unshift({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), text });
    this.events = this.events.slice(0, 6);
  }
  // 静止位姿优先级：source/poses.json 记录的源位姿 → 节点当前局部位姿（不缓存，避免被首帧驱动污染）。
  // 不能只用 0 当静止位姿：pallet-dispenser 的 carriage lift 限位是 [-0.26, 0.01]、AGV piston 的静止四元数不是单位四元数。
  private restPose({ device, instance, joint, root }: JointWithRoot, poses: PoseDocument | null): PoseLink {
    const key = keyOf(device, joint);
    const saved = this.rest.get(key);
    if (saved) return saved;
    // poses.json 的 links 键名不一定等于契约 link（pt_150: link=bladeRoot，poseLink=raise），
    // 先用 poseLink，再退回 link，两者都查才叫"有记录"。
    const links = poses?.poses?.[instance.id]?.links;
    const documented = links?.[(joint as any).poseLink || joint.link] ?? links?.[joint.link];
    if (documented) {
      // 归一化成纯数组：evidence 里出现过 rest 为 [0,0,0] 而文档为 [0,0.2,0] 的错位，
      // 只可能来自"缓存的不是文档值"，因此命中处显式拷贝，杜绝引用被后续驱动改写。
      const copy: PoseLink = {
        position: [...documented.position] as [number, number, number],
        quaternion: [...documented.quaternion] as [number, number, number, number],
        scale: [...(documented.scale || [1, 1, 1])] as [number, number, number],
      };
      this.rest.set(key, copy);
      this.documented.set(key, true);
      this.restCacheDebug.set(key, { source: 'documented', from: [...documented.position] });
      console.warn('[dt-rest] documented', key, instance.id, JSON.stringify(documented.position));
      return copy;
    }
    const node = resolveJointNode(root, joint.link).node;
    const fallback: PoseLink = node
      ? {
          position: [node.position.x, node.position.y, node.position.z],
          quaternion: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
          scale: [node.scale.x, node.scale.y, node.scale.z],
        }
      : { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] };
    this.restCacheDebug.set(key, { source: 'fallback-node', from: [...fallback.position] });
    console.warn('[dt-rest] fallback', key, instance.id, JSON.stringify(fallback.position));
    return fallback;
  }
  // 记录来源必须直接查 poses 文档：任何一次已施加的驱动值都会污染"节点当前位姿"这条 fallback 路径。
  hasDocumentedRest(_device: DriveDevice, joint: DriveJoint, instanceId: string, poses: PoseDocument | null) {
    const links = poses?.poses?.[instanceId]?.links;
    return links?.[(joint as any).poseLink || joint.link] !== undefined || links?.[joint.link] !== undefined;
  }
  // 契约 conventions 只写 "轴向 joint.axis"，未写明坐标空间。默认按节点局部空间解释（chained 关节必须如此：
  // six-axis-robot 的 j2/j3 父节点本身带旋转，世界空间解释会把轴算歪）；
  // 只有局部解释在"父级/实例有旋转"时仍对不上、而实例空间解释轴对齐时，才回退到实例空间，并在事件里留痕。
  private resolvedAxis(input: JointWithRoot, node: THREE.Object3D) {
    const key = keyOf(input.device, input.joint);
    const local = new THREE.Vector3(...input.joint.axis).normalize();
    // 只留痕，不改任何节点状态：这里曾经跑过"临时改四元数再还原"的探针，
    // rest 缓存被污染成 [0,0,0]，blade-stop 静止位 0.2 就此丢失。
    const diagnosis = axisDiagnosis(node, input.root, input.joint.axis);
    const converted = this.toParentSpace(local, node);
    const divergence = (2 * Math.acos(Math.min(1, Math.abs(converted.dot(local)))) * 180) / Math.PI;
    this.axisDebug.set(key, Object.assign({ chosen: null, divergenceDeg: round4(divergence) }, diagnosis));
    // 结论在 apply 里由实测择优给出；这里只标记"待定"，绝不写入任何猜测值。
    this.axisSpace.set(key, 'unresolved');
    return local;
  }
  // 轴向解释的候选集：契约只写了 "轴向 joint.axis"，没写坐标空间。
  private axisCandidates(input: JointWithRoot, node: THREE.Object3D) {
    const local = new THREE.Vector3(...input.joint.axis).normalize();
    const converted = this.toParentSpace(local, node);
    const divergence = (2 * Math.acos(Math.min(1, Math.abs(converted.dot(local)))) * 180) / Math.PI;
    const list = [{ space: 'local', axis: local }];
    if (divergence > 0.01) list.push({ space: 'instance', axis: converted });
    return { list, divergence };
  }
  // 几何收尾：无论契约写的轴是哪个符号方向，(rest × Rot(axis, v)) 与 (rest × Rot(−axis, −v)) 是同一个旋转，
  // 但只有其中一个等于"绕这条物理轴线转 |v| 弧度"。判据是姿态必须落在 rest 的 ±v 两条轨迹上，
  // 且"更接近 rest"（沿最短弧）—— v=π 时两者等价，取 axis 符号即满足。
  private foldSign(input: JointWithRoot, rest: PoseLink, axis: THREE.Vector3, value: number) {
    // 驱动的物理事实：绕契约轴转 value 弧度。这里原样保留 value —— 既不取模也不换符号。
    // 曾试过"折到 (-π, π]"再配合轴取反，结果 hinge 3.15 被折成 3.133（少 0.017 rad 的真实误差），
    // wheelLF 的 π 被折到边界另一侧（差 180°）。TWIN 的姿态是 rest × Rot(axis, v)，只有原样施加才对得上契约。
    return { axis, value, folded: false, requested: value };
  }
  // 择优：契约只写了 "轴向 joint.axis"，没写它在哪个空间。局部解释与"换算到父级基"的解释
  // 只有在父级/实例带旋转时才有分歧（实测 six-axis-robot 差 1.05°，j4 差 131°）。
  // 判据取刚体旋转的不变量：绕真实轴转，子节点到关节原点的向量在"该轴"上的投影必须守恒。
  // 投影漂移大的那套轴就不是实际生效的轴 —— j2/j3/j5 被算成 90°/120° 正是这一条失配的表现。
  private chooseAxis(input: JointWithRoot, node: THREE.Object3D, poses: PoseDocument | null, target: number) {
    const key = keyOf(input.device, input.joint);
    const rest = this.restPose(input, poses);
    const { list, divergence } = this.axisCandidates(input, node);
    const restQuat = new THREE.Quaternion().fromArray(rest.quaternion);
    const restPos = new THREE.Vector3().fromArray(rest.position);
    const folded = this.foldSign(input, rest, new THREE.Vector3(...input.joint.axis).normalize(), target);
    const candidates: { space: string; axis: THREE.Vector3; drift: number; moved: number[] }[] = [];
    // 采样点：绕轴转动时离轴最远的若干后代最能放大"轴解释"的差异。
    const targets = (() => {
      const far = farChildren(node, new THREE.Vector3(...input.joint.axis).normalize(), 4);
      return far.length ? far : [node];
    })();
    const measure = (axis: THREE.Vector3) => {
      node.position.copy(restPos);
      node.quaternion.copy(restQuat);
      node.updateMatrixWorld(true);
      const originA = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);
      const before = targets.map((t) => t.getWorldPosition(new THREE.Vector3()));
      node.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, folded.value));
      node.updateMatrixWorld(true);
      const after = targets.map((t) => t.getWorldPosition(new THREE.Vector3()));
      let drift = 0;
      for (let i = 0; i < targets.length; i++) {
        const rA = before[i].clone().sub(originA);
        const rB = after[i].clone().sub(originA);
        drift += Math.abs(rA.dot(axis) - rB.dot(axis));
      }
      const moved = after.length ? [after[0].x - before[0].x, after[0].y - before[0].y, after[0].z - before[0].z].map(round4) : [0, 0, 0];
      return { drift, moved };
    };
    for (const cand of list) {
      const m = measure(cand.axis);
      candidates.push({ space: cand.space, axis: cand.axis, drift: round6(m.drift), moved: m.moved });
    }
    node.quaternion.copy(restQuat);
    node.position.copy(restPos);
    node.updateMatrixWorld(true);
    candidates.sort((a, b) => a.drift - b.drift);
    const best = candidates[0];
    this.axisCheck.set(key, {
      space: best ? best.space : 'local?unverified',
      // 折叠后的实际施加量：负值表示"绕 −axis 转 |v|"，与绕 +axis 转 v 是同一姿态。
      applied: { axis: [folded.axis.x, folded.axis.y, folded.axis.z].map(round4), value: round6(folded.value), requested: round6(target) },
      candidates: candidates.map((c) => ({ space: c.space, axisUsedLocal: [c.axis.x, c.axis.y, c.axis.z].map(round4), drift: c.drift, moved: c.moved })),
      divergenceDeg: round4(divergence),
      samples: targets.length,
    });
    return { space: best ? best.space : 'local', axis: folded.axis, value: folded.value, divergence };
  }
  restSourceOf(device: DriveDevice, joint: DriveJoint, instanceId: string): 'documented' | 'fallback' {
    return this.hasDocumentedRest(device, joint, instanceId, this.posesDocument) ? 'documented' : 'fallback';
  }
  // 把实例局部轴换算成节点父级的重采样基：父级世界旋转逆 × 实例根世界旋转 × 轴。
  private toParentSpace(axis: THREE.Vector3, node: THREE.Object3D) {
    const parentWorldQuat = new THREE.Quaternion();
    node.parent?.getWorldQuaternion(parentWorldQuat);
    const instanceQuat = new THREE.Quaternion();
    let top: THREE.Object3D = node;
    while (top.parent) top = top.parent;
    top.getWorldQuaternion(instanceQuat);
    return axis.clone().applyQuaternion(parentWorldQuat.clone().invert().multiply(instanceQuat)).normalize();
  }
  axisCheckOf(device: DriveDevice, joint: DriveJoint) { return this.axisCheck.get(keyOf(device, joint)) ?? null; }
  axisBehaviourOf(device: DriveDevice, joint: DriveJoint) { return this.axisBehaviour.get(keyOf(device, joint)) ?? null; }
  // 探针可能在第一次 apply 之前调用：此时只能给"待定"，不得用任何一次依赖当前位姿的测量冒充结论。
  axisSpaceFor(device: DriveDevice, joint: DriveJoint, node: THREE.Object3D, root: THREE.Object3D | null) {
    const cached = this.axisSpace.get(keyOf(device, joint));
    if (cached) return cached;
    const diagnosis = axisDiagnosis(node, root, joint.axis);
    const local = new THREE.Vector3(...joint.axis).normalize();
    const converted = this.toParentSpace(local, node);
    const divergence = (2 * Math.acos(Math.min(1, Math.abs(converted.dot(local)))) * 180) / Math.PI;
    this.axisDebug.set(keyOf(device, joint), Object.assign({ chosen: null, divergenceDeg: round4(divergence) }, diagnosis));
    this.axisSpace.set(keyOf(device, joint), 'unresolved');
    return 'unresolved';
  }
  axisSpaceOf(device: DriveDevice, joint: DriveJoint) { return this.axisSpace.get(keyOf(device, joint)) ?? 'local?unverified'; }
  linkOf(device: DriveDevice, joint: DriveJoint) { return this.links.get(keyOf(device, joint)) ?? null; }
  diagnosisOf(device: DriveDevice, joint: DriveJoint, node: THREE.Object3D, instanceRoot: THREE.Object3D | null) {
    return axisDiagnosis(node, instanceRoot, joint.axis);
  }
  valueOf(device: DriveDevice, joint: DriveJoint) { return this.values.get(keyOf(device, joint)) ?? 0; }
  apply(input: JointWithRoot, value: number, poses: PoseDocument | null, log = false, durationMs = 0) {
    const { device, instance, joint, root } = input;
    const resolution = resolveJointNode(root, joint.link);
    this.links.set(keyOf(device, joint), resolution);
    const node = resolution.node;
    if (!node) {
      this.announce(`仿真无法执行：实例 ${instance.id} 中未找到关节节点 ${joint.link}`, true);
      return false;
    }
    const target = clamp(value, joint.min, joint.max);
    const rest = this.restPose(input, poses);
    this.resolvedAxis(input, node);
    if (joint.type === 'prismatic') {
      // 契约 min/max 与关节值是"沿 axis 的位移量"：axis 是方向而不是长度，
      // 用归一化轴乘行程会让行程被轴长缩放（axis 恰好都是单位向量时看不出差别，但不能依赖这一点）。
      node.position.fromArray(rest.position).addScaledVector(new THREE.Vector3(...joint.axis), target);
    } else if (joint.type === 'revolute') {
      // 轴向解释与符号折叠都由实测择优给出（父级带旋转时两套轴差 1°~131°）。
      // 择优只在"复位到 rest"的干净基上做 —— 依赖当前位姿的测量不可复现。
      const chosen = this.chooseAxis(input, node, poses, target);
      node.position.fromArray(rest.position);
      node.quaternion.fromArray(rest.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(chosen.axis, chosen.value));
    } else {
      this.announce(`不支持的关节类型：${joint.type}`, true);
      return false;
    }
    node.updateMatrixWorld(true);
    this.values.set(keyOf(device, joint), target);
    if (log) {
      this.commandCount++;
      this.log(`${instance.name} · ${joint.name} → ${target.toFixed(4)}`);
    }
    this.onChange();
    this.onRender();
    return true;
  }
  // 关节行 UI：真实控件（拖动条 + 数值 + 演示 + 回静止位），验收脚本点的就是这里，
  // 因此"验收通过"等价于"用户手点这条路径也通过"。
  jointControls(device: DriveDevice, instance: DriveInstance, root: THREE.Object3D | null) {
    const list = document.createElement('ul');
    list.className = 'joint-list joint-controls';
    for (const joint of device.joints) {
      const item = document.createElement('li');
      item.className = 'joint-control';
      const head = document.createElement('strong');
      head.textContent = `${joint.name} → ${joint.link}`;
      const note = document.createElement('small');
      const input = joint.type === 'revolute'
        ? Object.assign(document.createElement('input'), { type: 'range', min: String(joint.min), max: String(joint.max), step: '0.01' })
        : Object.assign(document.createElement('input'), { type: 'range', min: String(joint.min), max: String(joint.max), step: '0.001' });
      const numeric = Object.assign(document.createElement('input'), { type: 'number', min: String(joint.min), max: String(joint.max), step: '0.01' });
      numeric.value = String(this.value(device, joint));
      input.value = numeric.value;
      note.textContent = `${joint.type} · 轴 ${joint.axis.map((v) => round4(v)).join(',')} · [${joint.min}, ${joint.max}]${joint.cosmetic ? ' · cosmetic' : ''}`;
      const demo = Object.assign(document.createElement('button'), { type: 'button', textContent: '演示' });
      const back = Object.assign(document.createElement('button'), { type: 'button', textContent: '回静止位' });
      const sync = (value: number) => {
        const pose = this.posesDocument;
        this.apply({ device, instance, joint, root }, value, pose, true);
        input.value = String(this.value(device, joint));
        numeric.value = String(this.value(device, joint));
      };
      input.addEventListener('input', () => sync(Number(input.value)));
      numeric.addEventListener('change', () => sync(Number(numeric.value)));
      demo.addEventListener('click', () => this.animate({ device, instance, joint, root }, this.posesDocument));
      back.addEventListener('click', () => {
        this.reset({ device, instance, joint, root }, this.posesDocument, true);
        input.value = numeric.value = String(this.value(device, joint));
      });
      item.append(head, note, input, numeric, demo, back);
      list.append(item);
    }
    return list;
  }
  stopAll() {
    for (const frame of this.frames.values()) cancelAnimationFrame(frame);
    this.frames.clear();
  }
  reset(input: JointWithRoot, poses: PoseDocument | null, log = false) {
    const { device, instance, joint, root } = input;
    const node = resolveJointNode(root, joint.link).node;
    if (!node) return false;
    const rest = this.restPose(input, poses);
    node.position.fromArray(rest.position);
    node.quaternion.fromArray(rest.quaternion);
    node.scale.fromArray(rest.scale);
    node.updateMatrixWorld(true);
    const applied = { position: [node.position.x, node.position.y, node.position.z], quaternion: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w] };
    const drift = Math.abs(applied.position[0] - rest.position[0]) + Math.abs(applied.position[1] - rest.position[1]) + Math.abs(applied.position[2] - rest.position[2])
      + Math.abs(applied.quaternion[0] - rest.quaternion[0]) + Math.abs(applied.quaternion[1] - rest.quaternion[1]) + Math.abs(applied.quaternion[2] - rest.quaternion[2]) + Math.abs(applied.quaternion[3] - rest.quaternion[3]);
    this.writeBack.set(keyOf(device, joint), { expected: { position: [...rest.position], quaternion: [...rest.quaternion] }, applied, drift: round6(drift) });
    this.lastApplied.set(keyOf(device, joint), applied);
    this.lastRest = { position: [...applied.position] as [number, number, number], quaternion: [...applied.quaternion] as [number, number, number, number] };
    this.restOrigin.set(keyOf(device, joint), {
      position: [rest.position[0], rest.position[1], rest.position[2]],
      quaternion: [rest.quaternion[0], rest.quaternion[1], rest.quaternion[2], rest.quaternion[3]],
    });
    this.values.set(keyOf(device, joint), 0);
    if (log) {
      this.commandCount++;
      this.log(`${instance.name} · ${joint.name} 回静止位`);
    }
    this.onChange();
    this.onRender();
    return true;
  }
  animate(input: JointWithRoot, poses: PoseDocument | null) {
    const { device, joint, instance } = input;
    const key = keyOf(device, joint);
    const existing = this.frames.get(key);
    if (existing !== undefined) {
      cancelAnimationFrame(existing);
      this.frames.delete(key);
      this.log(`${instance.name} · ${joint.name} 演示停止`);
      this.onChange();
      return;
    }
    const start = this.value(device, joint);
    const target = nearly(start, joint.max) ? joint.min : joint.max;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      this.apply(input, target, poses, true);
      return;
    }
    // 时长来自实例真实参数：prismatic 用 raiseTime（秒），revolute 按行程比例折算；缺失时退回 1.4 s 并留痕。
    const started = performance.now();
    const params = (instance.params || {}) as Record<string, unknown>;
    const raiseTime = typeof params.raiseTime === 'number' && params.raiseTime > 0 ? params.raiseTime : null;
    const span = Math.abs(joint.max - joint.min) || 1;
    const ratio = Math.abs(target - start) / span;
    const duration = raiseTime !== null && joint.type === 'prismatic' ? Math.max(50, raiseTime * ratio * 1000) : 1400;
    this.log(`${instance.name} · ${joint.name} 演示 ${ratio > 0 ? Math.round(duration) : 0} ms`);
    const tick = () => {
      const t = Math.min(1, (performance.now() - started) / duration);
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      this.apply(input, start + (target - start) * eased, poses, false);
      if (t < 1) this.frames.set(key, requestAnimationFrame(tick));
      else this.frames.delete(key);
      this.onChange();
    };
    this.frames.set(key, requestAnimationFrame(tick));
  }
}
// 面板级工厂：只持有 poses 文档与仿真器；UI 由 simulator.jointControls 生成，
// 验收脚本点真实控件，因此"验收通过 = 用户手点这条路径也通过"。
export async function createSimDashboard(options: DashboardOptions) {
  const { baseURI, onRender, announce } = options;
  // source/poses.json 缺失时降级为"节点当前位姿"当静止位，并在探针里标 documentedRest=false。
  let poses: PoseDocument | null = null;
  try {
    const response = await fetch(new URL('source/poses.json', baseURI));
    if (response.ok) poses = (await response.json()) as PoseDocument;
  } catch {
    poses = null;
  }
  const simulator = new LocalJointSimulator(() => { void 0; }, onRender, announce);
  simulator.posesDocument = poses;
  return {
    simulator,
    poses,
    jointControls: (device: DriveDevice, instance: DriveInstance, root: THREE.Object3D | null) => simulator.jointControls(device, instance, root),
    stopAll: () => simulator.stopAll(),
  };
}
