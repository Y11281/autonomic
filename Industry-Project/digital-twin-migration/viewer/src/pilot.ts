// 第一人称巡检控制器 —— 自主设计（引擎 Pilot 仅作 FPS 力学工程参考，非 UI 复刻）。
// 真人尺度：眼高 1.6 m、胶囊半径 0.3 m、步行 3.5 m/s（Shift 跑 6 m/s）、重力 16、可上 0.35 m 台阶。
// 碰撞/地面/台阶全部对真实迁移几何做射线检测（由 walk 视图提供带宽相的 raycast），不发明碰撞体。
// 指针锁定鼠标转向；WASD 移动；Space 跳；E 就近查看设备；Esc 退出锁定。
import * as THREE from 'three';

export interface PilotHit {
  distance: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  object: THREE.Object3D;
}

export interface PilotOptions {
  camera: THREE.PerspectiveCamera;
  dom: HTMLElement;
  /** 宽相射线：返回最近命中（世界坐标法线）。由 walk 视图用真实网格 + 空间网格实现。 */
  raycast: (origin: THREE.Vector3, dir: THREE.Vector3, far: number) => PilotHit | null;
  onLockChange?: (locked: boolean) => void;
  onInteract?: () => void;
}

const EYE_HEIGHT = 1.6;
const RADIUS = 0.3;
const WALK_SPEED = 3.5;
const RUN_SPEED = 6.0;
const GRAVITY = 16;
const JUMP_SPEED = 5.2;
const STEP_HEIGHT = 0.35;
const STEP_MIN_RISE = 0.05;
const SKIN = 0.04;
const SENSITIVITY = 0.0022;
const PITCH_LIMIT = (89 * Math.PI) / 180;
const WALL_SAMPLES = [0.12, 0.4, 0.9, 1.4];
const GROUND_R = RADIUS * 0.7;
const DOWN = new THREE.Vector3(0, -1, 0);

export function createPilot(options: PilotOptions) {
  const { camera, dom, raycast } = options;
  const feet = new THREE.Vector3();
  let velocityY = 0;
  let yaw = 0;
  let pitch = 0;
  let locked = false;
  /** 指针锁定被拒绝/不可用时的降级：按住左键拖拽转向，物理与按键不变。 */
  let fallback = false;
  let dragging = false;
  let onGround = false;
  let currentSpeed = 0;
  const keys = new Set<string>();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const wish = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3();

  const isWall = (normal: THREE.Vector3) => Math.abs(normal.y) < 0.7;

  function blocked(horizontal: THREE.Vector3, amount: number, height: number): boolean {
    if (amount <= 0) return false;
    dir.copy(horizontal).normalize();
    origin.set(feet.x, feet.y + height, feet.z);
    const hit = raycast(origin, dir, RADIUS + amount + SKIN);
    return !!hit && hit.distance < RADIUS + amount + SKIN && isWall(hit.normal);
  }

  /** 台阶：脚前被挡，但抬到 STEP_HEIGHT 后通行，且前方有可站立的升高地面 → 返回抬升量。 */
  function stepRise(horizontal: THREE.Vector3, amount: number): number {
    dir.copy(horizontal).normalize();
    origin.set(feet.x, feet.y + STEP_HEIGHT + 0.1, feet.z);
    const ahead = raycast(origin, dir, RADIUS + amount + SKIN);
    if (ahead && ahead.distance < RADIUS + amount + SKIN && isWall(ahead.normal)) return 0;
    const probeX = feet.x + dir.x * (RADIUS + amount + 0.05);
    const probeZ = feet.z + dir.z * (RADIUS + amount + 0.05);
    origin.set(probeX, feet.y + STEP_HEIGHT + 0.2, probeZ);
    const ground = raycast(origin, DOWN, STEP_HEIGHT + 0.4);
    if (!ground) return 0;
    const rise = ground.point.y - feet.y;
    return rise >= STEP_MIN_RISE && rise <= STEP_HEIGHT ? rise : 0;
  }

  function moveAxis(axis: 'x' | 'z', amount: number) {
    if (Math.abs(amount) < 1e-7) return;
    dir.set(axis === 'x' ? Math.sign(amount) : 0, 0, axis === 'z' ? Math.sign(amount) : 0);
    const dist = Math.abs(amount);
    let wall = false;
    for (const h of WALL_SAMPLES) {
      if (blocked(dir, dist, h)) { wall = true; break; }
    }
    if (!wall) { feet[axis] += amount; return; }
    const rise = stepRise(dir, dist);
    if (rise > 0) { feet.y += rise; feet[axis] += amount; velocityY = Math.max(velocityY, 0); }
  }

  function probeGround(): number | null {
    const reach = 1.0 + Math.max(0.6, Math.abs(velocityY) * 0.05 + 0.6);
    let best = -Infinity;
    for (let i = 0; i < 9; i++) {
      const angle = (i / 8) * Math.PI * 2;
      const ox = i === 8 ? 0 : Math.cos(angle) * GROUND_R;
      const oz = i === 8 ? 0 : Math.sin(angle) * GROUND_R;
      origin.set(feet.x + ox, feet.y + 1.0, feet.z + oz);
      const hit = raycast(origin, DOWN, reach);
      if (hit && hit.point.y > best) best = hit.point.y;
    }
    return best === -Infinity ? null : best;
  }

  function applyCamera() {
    camera.position.set(feet.x, feet.y + EYE_HEIGHT, feet.z);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(pitch, yaw, 0);
  }

  function update(dt: number) {
    const step = Math.min(dt, 0.05);
    forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    wish.set(0, 0, 0);
    if (keys.has('KeyW') || keys.has('ArrowUp')) wish.add(forward);
    if (keys.has('KeyS') || keys.has('ArrowDown')) wish.sub(forward);
    if (keys.has('KeyD') || keys.has('ArrowRight')) wish.add(right);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) wish.sub(right);
    const running = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const speed = running ? RUN_SPEED : WALK_SPEED;
    const beforeX = feet.x, beforeZ = feet.z;
    if (wish.lengthSq() > 0) {
      wish.normalize().multiplyScalar(speed * step);
      moveAxis('x', wish.x);
      moveAxis('z', wish.z);
    }
    currentSpeed = Math.hypot(feet.x - beforeX, feet.z - beforeZ) / step;

    velocityY = Math.max(velocityY - GRAVITY * step, -30);
    feet.y += velocityY * step;
    const floor = probeGround();
    if (floor !== null && feet.y <= floor + 0.002 && velocityY <= 0) {
      feet.y = floor;
      velocityY = 0;
      onGround = true;
    } else {
      onGround = false;
    }
    applyCamera();
  }

  // ── 输入 / 指针锁定（拒绝时降级为拖拽转向） ────────────────────────────────
  function onMouseMove(event: MouseEvent) {
    if (!locked) return;
    const pointer = document.pointerLockElement === dom;
    if (!pointer && !(fallback && dragging)) return;
    yaw -= event.movementX * SENSITIVITY;
    pitch -= event.movementY * SENSITIVITY;
    pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch));
    if (yaw > Math.PI) yaw -= Math.PI * 2;
    if (yaw < -Math.PI) yaw += Math.PI * 2;
  }
  function onMouseDown(event: MouseEvent) {
    if (fallback && locked && event.button === 0) { dragging = true; event.preventDefault(); }
  }
  function onMouseUp() { dragging = false; }
  function onKeyDown(event: KeyboardEvent) {
    if (!locked) return;
    if (event.code === 'Escape' && fallback) { exit(); return; }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code)) event.preventDefault();
    if (event.code === 'KeyE') { options.onInteract?.(); return; }
    if (event.code === 'Space' && onGround) { velocityY = JUMP_SPEED; onGround = false; }
    keys.add(event.code);
  }
  function onKeyUp(event: KeyboardEvent) { keys.delete(event.code); }
  function setLocked(value: boolean) {
    locked = value;
    if (!locked) { keys.clear(); dragging = false; }
    options.onLockChange?.(locked);
  }
  function onLockChange() {
    const pointer = document.pointerLockElement === dom;
    if (pointer) fallback = false;
    setLocked(pointer || fallback);
  }
  function onLockError() { enableFallback(); }
  function enableFallback() {
    if (document.pointerLockElement === dom) return;
    fallback = true;
    setLocked(true);
  }
  function exit() {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    else if (fallback) { fallback = false; setLocked(false); }
  }
  function onBlur() { keys.clear(); dragging = false; }

  dom.addEventListener('mousemove', onMouseMove);
  dom.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mouseup', onMouseUp);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);
  document.addEventListener('pointerlockchange', onLockChange);
  document.addEventListener('pointerlockerror', onLockError);
  window.addEventListener('blur', onBlur);

  return {
    /** 只摆位不请求锁定：门后静态预览与 HUD 用真实出生点，而非世界原点。 */
    place(spawn: THREE.Vector3, initialYaw = 0) {
      feet.copy(spawn);
      velocityY = 0;
      yaw = initialYaw;
      pitch = 0;
      applyCamera();
    },
    enter(spawn: THREE.Vector3, initialYaw = 0) {
      this.place(spawn, initialYaw);
      fallback = false;
      let request: Promise<void> | undefined;
      try { request = dom.requestPointerLock() as unknown as Promise<void> | undefined; }
      catch { enableFallback(); return; }
      if (request && typeof request.catch === 'function') request.catch(() => enableFallback());
      // 无 promise 的旧实现 / 静默拒绝：短暂看门狗后降级，保证门不会卡死。
      window.setTimeout(() => { if (!locked && document.pointerLockElement !== dom) enableFallback(); }, 700);
    },
    exit,
    update,
    /** 未锁定也调用：只摆放相机（让门后能看到工厂静止画面），不做物理。 */
    pose() { applyCamera(); },
    dispose() {
      exit();
      dom.removeEventListener('mousemove', onMouseMove);
      dom.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('pointerlockchange', onLockChange);
      document.removeEventListener('pointerlockerror', onLockError);
      window.removeEventListener('blur', onBlur);
    },
    get locked() { return locked; },
    /** 当前转向方式：pointer=指针锁定鼠标；drag=降级拖拽转向。 */
    get lookMode(): 'pointer' | 'drag' { return fallback ? 'drag' : 'pointer'; },
    get position() { return feet; },
    get yaw() { return yaw; },
    get speed() { return currentSpeed; },
    get onGround() { return onGround; },
    get eyeHeight() { return EYE_HEIGHT; },
  };
}

export type Pilot = ReturnType<typeof createPilot>;