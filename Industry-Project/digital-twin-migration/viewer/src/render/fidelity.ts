import * as THREE from 'three';

// 渲染保真：按原项目口径移植光 rig / 色调映射 / 冻结阴影 / 金属环境。
// 口径来源（只读权威）：src/render/env.ts、src/render/metalEnvironment.ts、src/render/viewport/view.ts。
// 本查看器仅 WebGL 路径，故不含源项目的 WebGPU bundle / 墙光贴图分支。

export const SCENE_SKY = { sky: 0xc4cfdc, ground: 0x9a948a, intensity: 1.15 } as const;
export const SCENE_BACKGROUND = '#9fb1c4';
const KEY_BASE = 2.1;
const FILL_BASE = 1.0;
const GROUND_SIZE = 60;
const SHADOW_MAP_SIZE = 2048;
const MIN_METALNESS = 0.6;

const W = 256;
const H = 128;
const FIXTURE_ELEVATIONS = [42, 68];
const FIXTURE_AZIMUTHS = 8;
const FIXTURE_GAIN = 2.5;
const FIXTURE_RADIUS_DEG = 5;
const SKY_SCALE = 0.95;

let texture: THREE.DataTexture | null = null;
const dressed = new Set<THREE.MeshStandardMaterial>();
const glass = new Set<THREE.MeshStandardMaterial>();

function skyTexture(): THREE.DataTexture {
  if (texture) return texture;
  const sky = new THREE.Color(SCENE_SKY.sky).multiplyScalar(SKY_SCALE);
  const ground = new THREE.Color(SCENE_SKY.ground);
  const patchSky = new THREE.Color(SCENE_SKY.sky);
  const data = new Float32Array(W * H * 4);
  const fixtures: { x: number; y: number; z: number }[] = [];
  for (const elev of FIXTURE_ELEVATIONS) {
    for (let k = 0; k < FIXTURE_AZIMUTHS; k++) {
      const az = ((k + 0.5) / FIXTURE_AZIMUTHS) * Math.PI * 2;
      const e = (elev * Math.PI) / 180;
      fixtures.push({ x: Math.cos(e) * Math.cos(az), y: Math.sin(e), z: Math.cos(e) * Math.sin(az) });
    }
  }
  const cosR = Math.cos((FIXTURE_RADIUS_DEG * Math.PI) / 180);
  for (let row = 0; row < H; row++) {
    const lat = ((row + 0.5) / H - 0.5) * Math.PI;
    const y = Math.sin(lat);
    const skyMix = Math.min(1, Math.max(0, 0.5 + y / 0.06));
    for (let col = 0; col < W; col++) {
      const lon = ((col + 0.5) / W) * Math.PI * 2;
      const dx = Math.cos(lat) * Math.cos(lon);
      const dz = Math.cos(lat) * Math.sin(lon);
      let r = ground.r + (sky.r - ground.r) * skyMix;
      let g = ground.g + (sky.g - ground.g) * skyMix;
      let b = ground.b + (sky.b - ground.b) * skyMix;
      for (const f of fixtures) {
        const c = dx * f.x + y * f.y + dz * f.z;
        if (c <= cosR) continue;
        const t = (c - cosR) / (1 - cosR);
        const w = FIXTURE_GAIN * t * t;
        r += patchSky.r * w;
        g += patchSky.g * w;
        b += patchSky.b * w;
      }
      const i = (row * W + col) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 1;
    }
  }
  texture = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.FloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function intensityFor(metalness: number): number {
  const ramp = Math.min(1, Math.max(0, (metalness - 0.5) / 0.5));
  return (SCENE_SKY.intensity / Math.PI) * ramp;
}

export function dressMetals(root: THREE.Object3D): void {
  root.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats: THREE.Material[] = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      const m = mat as THREE.MeshStandardMaterial;
      if (typeof m?.metalness !== 'number') continue;
      const ours = m.userData.metalEnv === true;
      if (m.metalness >= MIN_METALNESS) {
        if (m.envMap && !ours) continue;
        if (!ours) {
          m.envMap = skyTexture();
          m.userData.metalEnv = true;
          m.needsUpdate = true;
          if (!dressed.has(m)) {
            dressed.add(m);
            m.addEventListener('dispose', () => dressed.delete(m));
          }
        }
        m.envMapIntensity = intensityFor(m.metalness);
      } else if (ours) {
        m.envMap = null;
        delete m.userData.metalEnv;
        m.needsUpdate = true;
        dressed.delete(m);
      }
    }
  });
}

const GLASS_NAMES = new Set(['Door_Glass', 'Window_Glass']);

export function dressGlass(m: THREE.MeshStandardMaterial): void {
  if (glass.has(m)) return;
  m.envMap = skyTexture();
  m.envMapIntensity = SCENE_SKY.intensity / Math.PI;
  m.needsUpdate = true;
  glass.add(m);
  m.addEventListener('dispose', () => glass.delete(m));
}

export function dressGlassByName(root: THREE.Object3D): void {
  root.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats: THREE.Material[] = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (GLASS_NAMES.has(mat.name)) dressGlass(mat as THREE.MeshStandardMaterial);
    }
  });
}

// 源 gltf.ts clonePartModel：所有 GLB 网格投影 + 接收阴影。
export function enableShadows(root: THREE.Object3D): void {
  root.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  });
}

export interface FidelityEnvironment {
  refreshKeyShadow(): void;
}

export function createFidelityEnvironment(scene: THREE.Scene, renderer: THREE.WebGLRenderer): FidelityEnvironment {
  scene.background = new THREE.Color(SCENE_BACKGROUND);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.2;

  const hemi = new THREE.HemisphereLight(SCENE_SKY.sky, SCENE_SKY.ground, SCENE_SKY.intensity);
  const key = new THREE.DirectionalLight(0xfff3e0, KEY_BASE);
  key.position.set(-8.1, 16.4, 8.1);
  key.castShadow = true;
  key.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
  const half = GROUND_SIZE / 2 + 2;
  const cam = key.shadow.camera;
  cam.left = -half;
  cam.right = half;
  cam.top = half;
  cam.bottom = -half;
  cam.near = 0.5;
  cam.far = 90;
  cam.updateProjectionMatrix();
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 4;
  // 冻结阴影：只在可能有投影体移动的帧重算（位姿 tick 变化时由视图标记），暂停态不烧 GPU。
  key.shadow.autoUpdate = false;
  key.shadow.needsUpdate = true;

  const fill = new THREE.DirectionalLight(0xdde6f2, FILL_BASE);
  fill.position.set(10, 14, -10);
  scene.add(hemi, key, key.target, fill, fill.target);

  return {
    refreshKeyShadow(): void {
      key.shadow.needsUpdate = true;
    },
  };
}