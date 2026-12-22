// 第一人称控制器（src/pilot.ts）确定性力学核验。
// 浏览器指针锁定在 Tabbit preserve-foreground 自动化下不可用（WrongDocumentError），
// 故在 Node 中以最小 DOM stub + 解析几何 raycast 直接驱动真实 createPilot，验证：
// 移动 / 墙体碰撞不穿透 / 台阶抬升 / 超高障碍不爬 / 跳跃 / 重力落地 / 鼠标转向与俯仰限位 /
// E 交互 / 解锁清键。raycast 为解析 AABB + 地面平面（世界坐标法线），与 walk 视图的
// 真实网格宽相 raycast 同签名（origin, dir, far) -> {distance, point, normal, object}。
// 运行：node tests/pilot-controller.test.mjs   （退出码 0 = 全部通过）
import * as THREE from 'three';

// ── 最小 DOM stub ───────────────────────────────────────────────────────────
function target() {
  const store = new Map();
  return {
    addEventListener(type, fn) { if (!store.has(type)) store.set(type, []); store.get(type).push(fn); },
    removeEventListener(type, fn) { store.set(type, (store.get(type) || []).filter((f) => f !== fn)); },
    dispatch(type, event) { for (const fn of store.get(type) || []) fn(event); },
  };
}
const doc = target();
const win = target();
const dom = target();
globalThis.document = Object.assign(doc, {
  pointerLockElement: null,
  exitPointerLock() { this.pointerLockElement = null; doc.dispatch('pointerlockchange', {}); },
});
globalThis.window = win;
dom.requestPointerLock = () => { globalThis.document.pointerLockElement = dom; doc.dispatch('pointerlockchange', {}); };

const { createPilot } = await import('../src/pilot.ts');

// ── 解析几何 raycast：AABB  slab + 地面平面 y=0 ──────────────────────────────
function makeRaycast(solids) {
  return (origin, dir, far) => {
    let best = null;
    const consider = (t, normal) => {
      if (t < 0 || t > far) return;
      if (!best || t < best.distance) {
        best = { distance: t, point: new THREE.Vector3(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t), normal, object: {} };
      }
    };
    if (dir.y < -1e-9) consider((0 - origin.y) / dir.y, new THREE.Vector3(0, 1, 0));
    for (const box of solids) {
      let tmin = -Infinity, tmax = Infinity, axis = -1, sign = 0;
      let miss = false;
      for (let a = 0; a < 3; a++) {
        const o = origin.getComponent(a), d = dir.getComponent(a);
        const lo = box.min[a], hi = box.max[a];
        if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) { miss = true; break; } continue; }
        let t1 = (lo - o) / d, t2 = (hi - o) / d, s = -Math.sign(d);
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = Math.sign(d); }
        if (t1 > tmin) { tmin = t1; axis = a; sign = s; }
        tmax = Math.min(tmax, t2);
        if (tmin > tmax) { miss = true; break; }
      }
      if (miss || axis < 0 || tmin < 0 || tmin > tmax) continue;
      const n = new THREE.Vector3(); n.setComponent(axis, sign);
      consider(tmin, n);
    }
    return best;
  };
}

// ── 断言收集 ────────────────────────────────────────────────────────────────
const results = [];
function check(name, cond, detail) { results.push({ name, pass: !!cond, detail }); }
function pilot(solids, spawn = [0, 0, 0], yaw = 0) {
  const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 2000);
  const events = { interact: 0, lock: [] };
  const p = createPilot({
    camera, dom, raycast: makeRaycast(solids),
    onLockChange: (l) => events.lock.push(l),
    onInteract: () => { events.interact++; },
  });
  p.enter(new THREE.Vector3(...spawn), yaw);
  return { p, camera, events };
}
const key = (code, down = true) => doc.dispatch(down ? 'keydown' : 'keyup', { code, preventDefault() {} });
const run = (p, steps, dt = 1 / 60) => { for (let i = 0; i < steps; i++) p.update(dt); };

// T1 开阔地面前进：1 s ≈ 3.5 m，接地，眼高 1.6
{
  const { p, camera } = pilot([]);
  key('KeyW'); run(p, 60); key('KeyW', false);
  check('T1 前进速度≈3.5m/s', Math.abs(p.position.z + 3.5) < 0.2, `z=${p.position.z.toFixed(3)}`);
  check('T1 接地', p.onGround === true, `onGround=${p.onGround}`);
  check('T1 脚贴地 y≈0', Math.abs(p.position.y) < 1e-6, `y=${p.position.y}`);
  check('T1 眼高 1.6', Math.abs(camera.position.y - 1.6) < 1e-6, `camY=${camera.position.y}`);
  p.dispose();
}
// T2 墙体碰撞：不穿透且停住
{
  const wall = { min: [-10, 0, -5.3], max: [10, 3, -5] };
  const { p } = pilot([wall]);
  key('KeyW'); run(p, 240);
  const zEnd = p.position.z; run(p, 60); const zPlateau = p.position.z;
  key('KeyW', false);
  check('T2 未穿透墙 (z>-5)', zEnd > -5, `z=${zEnd.toFixed(3)}`);
  check('T2 已接近墙 (z<-4)', zEnd < -4, `z=${zEnd.toFixed(3)}`);
  check('T2 碰撞后停住', Math.abs(zPlateau - zEnd) < 1e-6, `plateau=${zPlateau.toFixed(3)}`);
  p.dispose();
}
// T3 台阶 0.3 m：抬升站上，走后落回地面
{
  const step = { min: [-10, 0, -4], max: [10, 0.3, -2] };
  const { p } = pilot([step]);
  key('KeyW'); run(p, 60);
  const yOn = p.position.y, zOn = p.position.z, groundOn = p.onGround;
  run(p, 120); key('KeyW', false);
  check('T3 台阶抬升 y≈0.3', Math.abs(yOn - 0.3) < 0.02, `yOn=${yOn.toFixed(3)} zOn=${zOn.toFixed(3)}`);
  check('T3 台阶上接地', groundOn === true, `onGround=${groundOn}`);
  check('T3 走过台阶落回 y≈0', Math.abs(p.position.y) < 1e-6, `yEnd=${p.position.y.toFixed(3)} zEnd=${p.position.z.toFixed(3)}`);
  p.dispose();
}
// T4 超高障碍 0.6 m：不爬升、被挡停
{
  const tall = { min: [-10, 0, -4], max: [10, 0.6, -2] };
  const { p } = pilot([tall]);
  key('KeyW'); run(p, 180);
  const zEnd = p.position.z; run(p, 60); const zPlateau = p.position.z;
  key('KeyW', false);
  check('T4 不爬超高障碍 y≈0', Math.abs(p.position.y) < 0.05, `y=${p.position.y.toFixed(3)}`);
  check('T4 被挡在障碍前 (z>-2)', zEnd > -2, `z=${zEnd.toFixed(3)}`);
  check('T4 挡停', Math.abs(zPlateau - zEnd) < 1e-6, `plateau=${zPlateau.toFixed(3)}`);
  p.dispose();
}
// T5 跳跃：离地后落回
{
  const { p } = pilot([]);
  run(p, 2);
  key('Space'); key('Space', false);
  let maxY = 0; for (let i = 0; i < 120; i++) { p.update(1 / 60); maxY = Math.max(maxY, p.position.y); }
  check('T5 跳起 maxY>0.5', maxY > 0.5, `maxY=${maxY.toFixed(3)}`);
  check('T5 落回接地 y≈0', p.onGround && Math.abs(p.position.y) < 1e-6, `y=${p.position.y}`);
  p.dispose();
}
// T6 高处spawn重力落地
{
  const { p } = pilot([], [0, 3, 0]);
  run(p, 120);
  check('T6 落地 y≈0', Math.abs(p.position.y) < 1e-6 && p.onGround, `y=${p.position.y.toFixed(3)}`);
  p.dispose();
}
// T7 鼠标转向 + 俯仰限位
{
  const { p, camera } = pilot([]);
  dom.dispatch('mousemove', { movementX: 100, movementY: 0 });
  p.pose();
  check('T7 yaw 随 movementX', Math.abs(p.yaw + 0.22) < 1e-6, `yaw=${p.yaw.toFixed(4)}`);
  check('T7 yaw 应用到相机', Math.abs(camera.rotation.y + 0.22) < 1e-6, `camYaw=${camera.rotation.y.toFixed(4)}`);
  dom.dispatch('mousemove', { movementX: 0, movementY: -100000 });
  p.pose();
  const limit = (89 * Math.PI) / 180;
  check('T7 俯仰限位钳到 +89°', Math.abs(camera.rotation.x - limit) < 1e-6, `pitch=${camera.rotation.x.toFixed(4)}`);
  dom.dispatch('mousemove', { movementX: 0, movementY: 100000 });
  p.pose();
  check('T7 俯仰限位钳到 -89°', Math.abs(camera.rotation.x + limit) < 1e-6, `pitch=${camera.rotation.x.toFixed(4)}`);
  p.dispose();
}
// T8 E 交互回调
{
  const { p, events } = pilot([]);
  key('KeyE'); key('KeyE', false);
  check('T8 E 触发 interact', events.interact === 1, `interact=${events.interact}`);
  p.dispose();
}
// T9 解锁清键：不再移动
{
  const { p } = pilot([]);
  key('KeyW'); run(p, 30);
  globalThis.document.pointerLockElement = null; doc.dispatch('pointerlockchange', {});
  const z0 = p.position.z; run(p, 30);
  check('T9 解锁后 locked=false', p.locked === false, `locked=${p.locked}`);
  check('T9 解锁后停移', Math.abs(p.position.z - z0) < 1e-9, `dz=${(p.position.z - z0).toFixed(6)}`);
  p.dispose();
}

const failed = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  ${r.detail}`);
console.log(`\npilot-controller: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);