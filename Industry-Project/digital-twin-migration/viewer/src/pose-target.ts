import * as THREE from 'three';

/** 承载作者世界位姿的节点 = 引擎「视觉根对象」的等价物（basePoses 的写入目标、beam link 位姿的空间基准）。
 *  工厂 GLB：具名根 identity + 单一 unnamed wrapper 子节点持烘焙矩阵 → wrapper。
 *  其它结构（根自身非 identity，如单设备视图/池实例）→ 根自身即承载节点。
 *  不缓存：模型切换会重建 roots，缓存会指向已 dispose 的节点；每帧仅移动件/传感束调用，开销可忽略。 */
export function poseTarget(root: THREE.Object3D): THREE.Object3D {
  const q = root.quaternion;
  const identity = root.position.lengthSq() < 1e-12
    && Math.abs(q.x) < 1e-9 && Math.abs(q.y) < 1e-9 && Math.abs(q.z) < 1e-9 && Math.abs(Math.abs(q.w) - 1) < 1e-9
    && root.scale.x === 1 && root.scale.y === 1 && root.scale.z === 1;
  if (identity && root.children.length === 1 && root.children[0].userData?.partId === undefined) return root.children[0];
  return root;
}
