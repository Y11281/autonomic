// rig-appliers —— 引擎 钩子语义等价驱动层（替代 drive-effects.ts 的简化拷贝）。
// 唯一语义权威：source/Industry-Project/src/render/viewport/viewFrameRouting.ts L76-194 的八个槽位
// （basePoses/joints/subPoses/copySpeeds/lamps/displays/conveyorSpeeds/values）+ raw.beamHits。
// joints/subPoses 已由 live.ts 的权威 FK 承担，本文件不重复实现。
//
// 逐条移植的原件（只读对照）：
//   src/render/parts/sdk/rigLamps.ts      paintLamp（on: color=emissive=onColor, ei=1, opacity authored；
//                                         off: color=offColor, emissive 黑, ei=0, opaque）
//   src/render/parts/lampBank.ts          LampBank.paint + lampBankMaterial 的 onBeforeCompile _patch_
//                                         （instanceColor=albedo, lampGlow vec4=emissive+alpha）
//   src/render/parts/sdk/bankSpin.ts      advanceBankSpins: angle=(angle+v/radius*dt)%2π, uniform=-sign*angle
//   src/render/parts/sdk/rigProcedural.ts channelSpeed（liveValues[key] ?? procResolved[key] ?? 0）、
//                                         procScrolls: offset.x=(offset.x - v*tilesPerMeter*dt)%1、
//                                         procSquashes: k=1-exp(-dt/0.05), snap 1e-3,
//                                         applyProcSquash: scale.y=1-frac*cur, position.y=anchorY*frac*cur
//   src/render/parts/sdk/rig.ts L875-889  colorParam 灯重着色（off 与 on 同取参数 hex 的 sRGB→linear）
//
// 颜色/半径/tiles 常量逐字抄自 vendored 原件（runtime/engine/examples/parts/<pkg>/part.js|behavior.ts|rig.json），
// 每条注明来源。网格定位规则来自导出 GLB 节点树实测（tools/inspect-glb.mjs + evidence/before-*.json 探针）：
// 导出丢失材质名与 lampGlow 属性，但保留 linkName 节点、instanceColor(COLOR_0)、顶点数与材质色。
//
// 已核实的"本场景无靶"槽位（与 引擎 一致，不是缺陷）：
//   conveyorSpeeds → applyConveyorSpeed 只喂 finish:'roller' 的 MESH link（rollerSpinTick）与 belt 拷贝；
//                    全场景包 rig.json 无此类 link、无 belt-conveyor 实例（实测 0）。辊道/链的运动走 values。
//   displays       → textFrom 标签网格；导出 GLB 不含标签（copyTree 排除），全场景 rig.json 无 textFrom link。
//   copySpeeds     → 帧中不存在该通道（无 posable conveying array）。
// beamHits 在 引擎 只存 view.lastBeamHits 供 probeBeam，无视觉钩子；按任务委托驱动传感面外观（指示灯/扫描面亮度），
// 编码规则见 BEAM_* 常量注释，属委托扩展而非 引擎 钩子移植。
//
// 近似声明（唯一一处）：引擎 辊道自转 = 物体空间三平面金属纹理绕本地 Z 旋转（uSpin，triScale 3.0 瓦/米，
// common.ts rollerMaterial）。导出 GLB 的辊道无纹理（metalMaterial 从不设 .map）。这里补挂真实
// RollerMetal.webp（viewer/dist/textures 原件），按 tube 实测周长/轴长换算 repeat=3 瓦/米，以 UV 的 u 向
// 偏移等价表达绕轴晶粒旋转：offset.x = (uniform/2π)*repeat.x（瓦单位）。angle 不模 2π 以免回绕跳变。
// 晶粒每转滑移 repeat.x%1 瓦、stub 与 tube 共用 repeat，属已记录近似。

import * as THREE from 'three';
import { poseTarget } from './pose-target.js';

const TAU = Math.PI * 2;
const SQUASH_TAU = 0.05; // rigLamps.ts L8
const LAMP_OFF = srgbHex(0x2a2d31); // rig.ts LAMP_OFF_COLOR
const CHAIN_TILES_PER_M = 16; // chain-transfer/part.js LINKS_PER_M
const ROLLER_R = 0.024; // roller-conveyor/part.js R
const TURNTABLE_R = 0.04; // turntable-conveyor/part.js HEAVY.radius
const SPIN_SIGN = -1; // rollerBed.js spin.axis=[0,0,-1] → bankSpinSign=-1

function s2l(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function srgbHex(hex: number): [number, number, number] {
  return [s2l(((hex >> 16) & 255) / 255), s2l(((hex >> 8) & 255) / 255), s2l((hex & 255) / 255)];
}
function srgbCode(code: string): [number, number, number] {
  const h = code.replace('#', '');
  const lin = (i: number) => +s2l(parseInt(h.slice(i, i + 2), 16) / 255).toFixed(4);
  return [lin(0), lin(2), lin(4)];
}

// ---- 灯常量（来源逐条注明）─────────────────────────────────────────────────
const LAMP_DEFS: Record<string, Record<string, { on: number[]; off: number[]; opacity?: number }>> = {
  // diffuse-sensor/part.js L19 ORANGE + L70 led link（offColor 缺省 → LAMP_OFF_COLOR）
  'dt.diffuse-sensor': { led: { on: [1, 0.35, 0], off: LAMP_OFF } },
  // agv/part.js L28-29 BEACON / BEACON_OFF
  'dt.agv': { beacon: { on: [1.0, 0.55, 0.0], off: [0.25, 0.12, 0.02] } },
  // stretch-wrapper/rig.json beacon link lamps
  'dt.stretch-wrapper': { beacon: { on: [1, 0.42, 0], off: [0.08, 0.035, 0.002] } },
  // six-axis-robot/behavior.ts L275 vacuumLamp
  'dt.six-axis-robot': { vacuumLamp: { on: [0.15, 0.85, 0.2], off: [0.03, 0.06, 0.03] } },
  // diverter/behavior.ts L240-241 emissive；off = rig.json materials lampRed/lampGreen color
  'dt.diverter': {
    red: { on: [0.74902, 0.05098, 0.05098], off: [0.29182, 0.11443, 0.11192] },
    green: { on: [0, 1, 0.28235], off: [0.15295, 0.31398, 0.14995] },
  },
  // barcode-scanner/behavior.ts L117,119；off = rig.json lens color 0.18（rigProcedural L273 off=材质色）
  'dt.barcode-scanner': {
    scan: { on: [1, 0.05, 0.03], off: [0.18, 0.18, 0.18] },
    read: { on: [0.1, 1, 0.2], off: [0.18, 0.18, 0.18] },
  },
  // light-curtain/behavior.ts L57-59；off = lens 0.18
  'dt.light-curtain': {
    ossd: { on: [0.1, 1, 0.2], off: [0.18, 0.18, 0.18] },
    stop: { on: [1, 0.06, 0.03], off: [0.18, 0.18, 0.18] },
    muting: { on: [1, 0.45, 0.02], off: [0.18, 0.18, 0.18] },
  },
  // pallet-dispenser/rig.json ready/low link lamps（part.js L224-225 GREEN/AMBER/offColor srgb）
  'dt.pallet-dispenser': {
    ready: { on: [0.0137, 0.4508, 0.0423], off: [0.0048, 0.0423, 0.0086] },
    low: { on: [0.8879, 0.3613, 0.0048], off: [0.0685, 0.0319, 0.0024] },
  },
};
// stack-light/rig.json seg1..8（part.js PALETTE/offLens/LIT_OPACITY 编译结果），bank 槽序=link 声明序
const STACK_SLOTS = ['seg1', 'seg2', 'seg3', 'seg4', 'seg5', 'seg6', 'seg7', 'seg8'].map((name, i) => {
  const pal = [srgbHex(0x2a9d3a), srgbHex(0xf2bd0f), srgbHex(0xd62828), srgbHex(0x2864d6), srgbHex(0xe8e8e8)][i % 5];
  const dark = srgbHex(0x222428);
  const off = pal.map((c, k) => +(dark[k] + (c - dark[k]) * 0.14).toFixed(4));
  return { name, on: pal, off, opacity: +(235 / 255).toFixed(4) };
});
const DISPENSER_SLOTS = [
  { name: 'ready', on: LAMP_DEFS['dt.pallet-dispenser'].ready.on, off: LAMP_DEFS['dt.pallet-dispenser'].ready.off },
  { name: 'low', on: LAMP_DEFS['dt.pallet-dispenser'].low.on, off: LAMP_DEFS['dt.pallet-dispenser'].low.off },
];

// ---- beamHits 委托编码（引擎 无此视觉钩子；任务委托"驱动传感面外观"）──────────
// 漫反射传感窗口：命中 → 检测 LED 同色低强度自发光；光幕窗口：任一光束被遮 → 停止灯红低强度；
// flex 每段光电眼 e_i ↔ beamHits.e_i：命中 → 眼色琥珀低强度。未命中 → 黑（保持原 albedo）。
const BEAM_DIFFUSE = [1, 0.35, 0].map((c) => c * 0.4);
const BEAM_CURTAIN = [1, 0.06, 0.03].map((c) => c * 0.3);
const BEAM_EYE = [0.888, 0.473, 0.002].map((c) => c * 0.5); // flex-conveyor/part.js eye #f2b705 linear

type LampTarget = { name: string; mat: THREE.MeshStandardMaterial; on: THREE.Color; off: THREE.Color; opacity?: number; lit: boolean | null };
type BankTarget = { mesh: THREE.InstancedMesh; glow: THREE.InstancedBufferAttribute; slots: { name: string; on: THREE.Color; off: THREE.Color; opacity?: number }[]; lit: (boolean | null)[] };
type SpinTarget = { mesh: THREE.InstancedMesh; mat: THREE.MeshStandardMaterial; radius: number; key: string; angle: number; v?: number };
type ScrollTarget = { mat: THREE.MeshStandardMaterial; key: string; tiles: number; v?: number };
type BeamTarget = { name: string; mat: THREE.MeshStandardMaterial; color: number[]; lane?: string };
type SquashTarget = { mesh: THREE.Object3D; baseY: number; baseScaleY: number; anchorY: number; frac: number; signal: string; cur: number };
type PartRig = {
  lamps: LampTarget[]; banks: BankTarget[]; spins: SpinTarget[]; scrolls: ScrollTarget[]; beams: BeamTarget[]; squashes: SquashTarget[];
  basePos: [number, number, number] | null; baseYaw: number | null;
};

export interface RigAppliers {
  apply(raw: any, dt: number, mode?: { basePoses?: boolean }): boolean;
  /**
   * 输送面视觉连续推进（辊筒角度 / 链条 UV）：用最近一次上报的线速度按仿真秒推进，
   * 由前端渲染循环每帧调用。速度值仍只认帧里上报值；simTime 不前进（暂停）即自动冻结。
   * 拆出来是因为 4 Hz 聚合帧里推进一次 dt≈0.25s，视觉上就是每秒跳 4 下的输送面。
   */
  advance(dt: number): boolean;
  /** 位姿通道专用：只写插值后的整机摆位（basePoses）。位姿包不带 lamps/values/beamHits，
   *  走完整 step 会把灯、压扁、束命中按空值复位，与 4 Hz 聚合帧互相打架。 */
  applyPoses(raw: any): boolean;
  /** parity 专用：绕过 enabled 门的手动步进（SSE 自动路由仍受 setEnabled 控制）。 */
  step(raw: any, dt: number): boolean;
  probe(): any;
  setEnabled(on: boolean): void;
  readonly enabled: boolean;
  readonly gaps: string[];
  readonly counts: Record<string, number>;
  /** 本帧缺上报的驱动通道（partId → key 集合）：面板据此区分「未上报」与「已停止」。 */
  readonly unreported: Map<string, Set<string>>;
  unreportedList(): { partId: string; keys: string[] }[];
}

export function createRigAppliers(opts: {
  getRoots: () => Map<string, THREE.Object3D>;
  instances: { id: string; packageId?: string | null; params?: Record<string, any> }[];
  baseURI: string;
  onRender: () => void;
}): RigAppliers {
  const rigs = new Map<string, PartRig>();
  const gaps: string[] = [];
  const counts: Record<string, number> = { lamps: 0, banks: 0, spins: 0, scrolls: 0, beams: 0, squashes: 0, basePoses: 0 };
  /** 本帧没有上报的驱动通道（partId → key 集合）。UI 用它标「未上报」，不拿 0 冒充停转。 */
  const unreported = new Map<string, Set<string>>();
  let initialized = false;
  let enabled = true;
  let rollerTex: THREE.Texture | null = null;
  const rollerTexClones: THREE.Texture[] = [];
  const paramsOf = new Map(opts.instances.map((i) => [i.id, i.params ?? {}]));
  const pkgOf = new Map(opts.instances.map((i) => [i.id, i.packageId ?? '']));

  const vcount = (m: THREE.Mesh) => m.geometry.attributes.position?.count ?? 0;
  const meshesOf = (root: THREE.Object3D) => {
    const out: THREE.Mesh[] = [];
    root.traverse((n) => { if ((n as THREE.Mesh).isMesh) out.push(n as THREE.Mesh); });
    return out;
  };
  const linkMeshes = (root: THREE.Object3D, link: string) => {
    const out: THREE.Mesh[] = [];
    root.traverse((n) => {
      if (n.userData?.linkName !== link) return;
      n.traverse((c) => { if ((c as THREE.Mesh).isMesh) out.push(c as THREE.Mesh); });
    });
    return out;
  };
  const near = (a: number[] | undefined, b: number[], tol = 0.02) => !!a && a.length >= 3 && Math.abs(a[0] - b[0]) < tol && Math.abs(a[1] - b[1]) < tol && Math.abs(a[2] - b[2]) < tol;
  const colorArr = (m: THREE.MeshStandardMaterial) => m.color.toArray();

  function ownMaterial(m: THREE.Mesh): THREE.MeshStandardMaterial {
    // GLTFLoader 会跨网格复用材质对象；灯/辊道/传感面必须各自独立才能逐部件着色。
    const src = m.material as THREE.MeshStandardMaterial;
    const clone = src.clone();
    m.material = clone;
    return clone;
  }

  function addMeshLamp(part: PartRig, mesh: THREE.Mesh, name: string, def: { on: number[]; off: number[]; opacity?: number }) {
    const mat = ownMaterial(mesh);
    part.lamps.push({ name, mat, on: new THREE.Color(...(def.on as [number, number, number])), off: new THREE.Color(...(def.off as [number, number, number])), opacity: def.opacity, lit: null });
    counts.lamps++;
  }

  function addBank(part: PartRig, mesh: THREE.InstancedMesh, slots: { name: string; on: number[]; off: number[]; opacity?: number }[]) {
    // 几何可能被 ring 等非灯 bank 共享：lampGlow 是逐 bank 属性，必须克隆（lampBank.ts 构造函数同规则）。
    mesh.geometry = mesh.geometry.clone();
    const glow = new THREE.InstancedBufferAttribute(new Float32Array(slots.length * 4), 4);
    glow.setUsage(THREE.DynamicDrawUsage);
    mesh.geometry.setAttribute('lampGlow', glow);
    if (!mesh.instanceColor) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(slots.length * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    const mat = ownMaterial(mesh);
    mat.color.set(0xffffff);
    mat.emissive.set(0x000000);
    mat.metalness = 0.1;
    mat.roughness = 0.5;
    mat.transparent = true;
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 lampGlow;\nvarying vec4 vLampGlow;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvLampGlow = lampGlow;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec4 vLampGlow;')
        .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.a *= vLampGlow.a;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance = vLampGlow.rgb;');
    };
    mat.customProgramCacheKey = () => 'twin-lampBank';
    mat.needsUpdate = true;
    part.banks.push({
      mesh, glow,
      slots: slots.map((s) => ({ name: s.name, on: new THREE.Color(...(s.on as [number, number, number])), off: new THREE.Color(...(s.off as [number, number, number])), opacity: s.opacity })),
      lit: slots.map(() => null),
    });
    counts.banks++;
  }

  function addSpin(part: PartRig, root: THREE.Object3D, radius: number, key: string) {
    const tubes = linkMeshes(root, 'roller').filter((m) => (m as THREE.InstancedMesh).isInstancedMesh && vcount(m) === 576);
    const stubs = linkMeshes(root, 'roller').filter((m) => (m as THREE.InstancedMesh).isInstancedMesh && vcount(m) === 64);
    if (!tubes.length) { gaps.push(`spin: ${root.userData.partId} 未找到 roller tube bank`); return; }
    if (!rollerTex) {
      // 图片尚未到达时逐设备纹理保持未上传状态；onLoad 回填 image 后再标记上传。
      // baseURI 是 document.baseURI（含 ?view= 查询串），必须用 URL 解析而非字符串拼接。
      rollerTex = new THREE.TextureLoader().load(
        new URL('textures/RollerMetal.webp', opts.baseURI).href,
        (src) => {
          for (const c of rollerTexClones) { c.image = src.image; c.needsUpdate = true; }
        },
        undefined,
        () => { gaps.push('spin: RollerMetal.webp 加载失败，辊道自转无晶粒纹理'); },
      );
      rollerTex.wrapS = rollerTex.wrapT = THREE.RepeatWrapping;
      rollerTex.colorSpace = THREE.SRGBColorSpace;
      rollerTex.needsUpdate = false;
    }
    // tube 与 stub 在 引擎 共用同一 rollerMaterial（同一 uSpin）→ 这里共用一个克隆材质。
    // 但纹理 offset 必须逐部件独立（引擎 每部件独立 uSpin uniform）：独立 Texture 共享 image、独立 offset。
    const tex = new THREE.Texture(rollerTex.image);
    tex.colorSpace = rollerTex.colorSpace;
    tex.wrapS = rollerTex.wrapS;
    tex.wrapT = rollerTex.wrapT;
    tex.anisotropy = rollerTex.anisotropy;
    rollerTexClones.push(tex);
    if (rollerTex.image) tex.needsUpdate = true;
    // 引擎 rollerMaterial 为 triScale 3.0 的三平面晶粒（common.ts rollerMaterial）：3 瓦/米。
    // UV 近似下按 tube 实测尺寸换算 repeat：u 绕周向、v 沿轴向（lathe/cylinder UV 约定）。
    const bb = tubes[0].geometry.boundingBox ?? (tubes[0].geometry.computeBoundingBox(), tubes[0].geometry.boundingBox!);
    const diameter = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);
    const length = bb.max.y - bb.min.y;
    tex.repeat.set(3 * Math.PI * diameter, 3 * length);
    const mat = ownMaterial(tubes[0]);
    mat.map = tex;
    mat.needsUpdate = true;
    for (const t of tubes) t.material = mat;
    for (const s of stubs) s.material = mat;
    for (const m of [...tubes, ...stubs]) part.spins.push({ mesh: m as THREE.InstancedMesh, mat, radius, key, angle: 0 });
    counts.spins++;
  }

  function init() {
    initialized = true;
    const roots = opts.getRoots();
    for (const [partId, root] of roots) {
      const pkg = pkgOf.get(partId) ?? '';
      const params = paramsOf.get(partId) ?? {};
      const part: PartRig = { lamps: [], banks: [], spins: [], scrolls: [], beams: [], squashes: [], basePos: null, baseYaw: null };
      const all = meshesOf(root);
      const inst = all.filter((m) => (m as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
      switch (pkg) {
        case 'dt.diffuse-sensor': {
          const led = linkMeshes(root, 'led')[0];
          if (led) addMeshLamp(part, led, 'led', LAMP_DEFS[pkg].led); else gaps.push(`lamp: ${partId} led 网格缺失`);
          const lens = all.find((m) => vcount(m) === 224 && near(colorArr(m.material as THREE.MeshStandardMaterial), [0.002, 0.001, 0.001], 0.004));
          if (lens) { part.beams.push({ name: 'lens', mat: ownMaterial(lens), color: BEAM_DIFFUSE }); counts.beams++; }
          else gaps.push(`beam: ${partId} 传感窗口网格缺失`);
          break;
        }
        case 'dt.push-button': {
          if (params.emergencyStop === true) {
            // part.js L211/L239：E-stop 蘑菇头（lathe 颈+头合并 v720，材质 cap）带 lamps:[{name:'cap',emissive:RED_LIT}]，
            // 无 colorParam（"E-stop head is red whatever Button color says"）；off = cap 材质色 lin([0.7,0.08,0.06])。
            // cap link 下另一网格 v366 是白色拧出箭头（material:'light'，L236），不是灯。
            const cap = linkMeshes(root, 'cap').find((m) => vcount(m) === 720 && near(colorArr(m.material as THREE.MeshStandardMaterial), [0.448, 0.0072, 0.0049], 0.01));
            if (cap) addMeshLamp(part, cap, 'cap', { on: [1, 0.15, 0.12], off: [0.448, 0.0072, 0.0049] });
            else gaps.push(`lamp: ${partId} E-stop 蘑菇头网格缺失`);
          } else {
            const cap = linkMeshes(root, 'cap').find((m) => vcount(m) === 80);
            // rig.ts L875-889：colorParam 同时重着 off 与 on（sRGB hex → linear）
            const hex = typeof params.buttonColor === 'string' ? params.buttonColor : '#b3140f';
            const c = srgbCode(hex);
            if (cap) addMeshLamp(part, cap, 'cap', { on: c, off: c }); else gaps.push(`lamp: ${partId} cap 网格缺失`);
          }
          break;
        }
        case 'dt.agv':
        case 'dt.stretch-wrapper': {
          const b = linkMeshes(root, 'beacon')[0];
          if (b) addMeshLamp(part, b, 'beacon', LAMP_DEFS[pkg].beacon); else gaps.push(`lamp: ${partId} beacon 网格缺失`);
          break;
        }
        case 'dt.six-axis-robot': {
          const led = linkMeshes(root, 'eoat').find((m) => vcount(m) === 224 && near(colorArr(m.material as THREE.MeshStandardMaterial), [0.03, 0.06, 0.03]));
          if (led) addMeshLamp(part, led, 'vacuumLamp', LAMP_DEFS[pkg].vacuumLamp); else gaps.push(`lamp: ${partId} vacuumLamp 网格缺失`);
          // behavior.ts L304 cups squash{amount:0.15, lamp:'vacuumLamp'}：整 bank 沿 Y 压、底点锚定
          const cups = inst.find((m) => near(colorArr(m.material as THREE.MeshStandardMaterial), [0.024, 0.104, 0.4]));
          if (cups) {
            cups.geometry.computeBoundingBox();
            const anchorY = cups.geometry.boundingBox?.min.y ?? 0;
            part.squashes.push({ mesh: cups, baseY: cups.position.y, baseScaleY: cups.scale.y, anchorY, frac: 0.15, signal: 'vacuumLamp', cur: 0 });
            counts.squashes++;
          } else gaps.push(`squash: ${partId} cups bank 缺失`);
          break;
        }
        case 'dt.diverter': {
          const knobs = all.filter((m) => !(m as THREE.InstancedMesh).isInstancedMesh && vcount(m) === 112);
          if (knobs.length >= 2) {
            addMeshLamp(part, knobs[0], 'red', LAMP_DEFS[pkg].red);
            addMeshLamp(part, knobs[1], 'green', LAMP_DEFS[pkg].green);
          } else gaps.push(`lamp: ${partId} red/green 网格不足(${knobs.length})`);
          break;
        }
        case 'dt.barcode-scanner': {
          const scan = all.find((m) => vcount(m) === 24);
          const read = all.find((m) => vcount(m) === 112);
          if (scan) addMeshLamp(part, scan, 'scan', LAMP_DEFS[pkg].scan); else gaps.push(`lamp: ${partId} scan 缺失`);
          if (read) addMeshLamp(part, read, 'read', LAMP_DEFS[pkg].read); else gaps.push(`lamp: ${partId} read 缺失`);
          break;
        }
        case 'dt.light-curtain': {
          const boxes = all.filter((m) => vcount(m) === 24);
          const mut = all.find((m) => vcount(m) === 112);
          if (boxes.length >= 2) {
            addMeshLamp(part, boxes[0], 'ossd', LAMP_DEFS[pkg].ossd);
            addMeshLamp(part, boxes[1], 'stop', LAMP_DEFS[pkg].stop);
          } else gaps.push(`lamp: ${partId} ossd/stop 网格不足`);
          if (mut) addMeshLamp(part, mut, 'muting', LAMP_DEFS[pkg].muting); else gaps.push(`lamp: ${partId} muting 缺失`);
          const win = all.find((m) => near(colorArr(m.material as THREE.MeshStandardMaterial), [0.012, 0.01, 0.01], 0.004));
          if (win) { part.beams.push({ name: 'windows', mat: ownMaterial(win), color: BEAM_CURTAIN }); counts.beams++; }
          break;
        }
        case 'dt.stack-light': {
          const bank = inst.find((m) => vcount(m) === 100 && m.count === 8 && !!m.instanceColor);
          if (bank) addBank(part, bank, STACK_SLOTS); else gaps.push(`bank: ${partId} 8 槽灯 bank 缺失`);
          break;
        }
        case 'dt.pallet-dispenser': {
          const bank = inst.find((m) => vcount(m) === 100 && m.count === 2 && !!m.instanceColor);
          if (bank) addBank(part, bank, DISPENSER_SLOTS); else gaps.push(`bank: ${partId} 2 槽灯 bank 缺失`);
          break;
        }
        case 'dt.roller-conveyor':
          addSpin(part, root, ROLLER_R, 'speed'); // rig.json conveyor.speedParam='speed'
          break;
        case 'dt.turntable-conveyor':
          addSpin(part, root, TURNTABLE_R, 'rollerSpeed'); // part.js L486 rollerBed speed:'rollerSpeed'
          break;
        case 'dt.chain-transfer': {
          const chain = linkMeshes(root, 'chainBank').find((m) => !!(m.material as THREE.MeshStandardMaterial).map);
          if (chain) {
            const mat = ownMaterial(chain);
            part.scrolls.push({ mat, key: 'speed', tiles: CHAIN_TILES_PER_M });
            counts.scrolls++;
          } else gaps.push(`scroll: ${partId} chain 纹理网格缺失`);
          break;
        }
        case 'dt.flex-conveyor': {
          // part.js L355：光电眼网格（housing+reflector 合并 v192，材质 eye #f2b705）挂 link 's'+i；
          // e_i 是空帧（beam 原点），L395 zone i 感知 'e'+i → 眼_i ↔ beamHits.e_i。
          // 引擎 中 flex 辊道无 spin/scroll 通道（静止），不发明运动。
          for (let i = 0; i < 16; i++) {
            const seg: THREE.Object3D[] = [];
            root.traverse((n) => { if (n.userData?.linkName === 's' + i) seg.push(n); });
            let eye: THREE.Mesh | undefined;
            for (const s of seg) {
              for (const c of s.children) {
                const m = c as THREE.Mesh;
                if (m.isMesh && vcount(m) === 192 && near(colorArr(m.material as THREE.MeshStandardMaterial), [0.8879, 0.4735, 0.0015], 0.01)) { eye = m; break; }
              }
              if (eye) break;
            }
            if (eye) { part.beams.push({ name: 'e' + i, mat: ownMaterial(eye), color: BEAM_EYE, lane: 'e' + i }); counts.beams++; }
            else gaps.push(`beam: ${partId} e${i} 光电眼网格缺失`);
          }
          break;
        }
        default:
          break;
      }
      if (part.lamps.length || part.banks.length || part.spins.length || part.scrolls.length || part.beams.length || part.squashes.length) rigs.set(partId, part);
    }
    // 无靶槽位如实登记（全场景实测：finish:'roller' mesh link 0、belt link 0、textFrom 0、belt-conveyor 实例 0）
    gaps.push('conveyorSpeeds: 本场景无 finish:roller mesh link / belt 拷贝（与 引擎 同，运动走 values）');
    gaps.push('displays: 导出 GLB 不含 textFrom 标签网格（全场景 rig.json 无 textFrom link）');
    gaps.push('copySpeeds: 帧无该通道（无 posable conveying array）');
    gaps.push('beamHits: barcode-scanner / stretch-wrapper 的指示已由 lamps 通道承担，无独立传感面靶（冗余不重复驱动）');
  }

  // paintLamp 移植（rigLamps.ts）：状态不变不写材质。
  function paintLamp(t: LampTarget, on: boolean) {
    if (t.lit === on) return;
    t.lit = on;
    if (on) {
      t.mat.color.copy(t.on);
      t.mat.emissive.copy(t.on);
      t.mat.emissiveIntensity = 1;
      if (t.opacity !== undefined) { t.mat.transparent = true; t.mat.opacity = t.opacity; }
    } else {
      t.mat.color.copy(t.off);
      t.mat.emissive.setHex(0x000000);
      t.mat.emissiveIntensity = 0;
      if (t.opacity !== undefined) { t.mat.transparent = false; t.mat.opacity = 1; }
    }
    t.mat.needsUpdate = true;
  }

  // LampBank.paint 移植（lampBank.ts）：instanceColor=albedo，lampGlow=emissive+alpha。
  function paintBank(b: BankTarget, i: number, on: boolean) {
    if (b.lit[i] === on) return;
    b.lit[i] = on;
    const s = b.slots[i];
    const c = on ? s.on : s.off;
    b.mesh.setColorAt(i, c);
    const g = on ? s.on : BLACK;
    const a = b.glow.array as Float32Array;
    a[i * 4] = g.r; a[i * 4 + 1] = g.g; a[i * 4 + 2] = g.b;
    a[i * 4 + 3] = on ? (s.opacity ?? 1) : 1;
    b.glow.needsUpdate = true;
    if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
  }
  const BLACK = new THREE.Color(0, 0, 0);

  function apply(raw: any, dt: number, mode: { basePoses?: boolean } = {}): boolean {
    if (!enabled) return false;
    return step(raw, dt, mode);
  }

  /** basePoses（viewFrameRouting.ts L86-106）：变化门控的 position+yaw，门控比较"承载位姿节点"的当前值。
   *  引擎 写的是零件视觉根对象——在 引擎 场景里根对象自身就承载作者世界位姿（local==world）。
   *  迁移 GLB 的导出结构不同：具名根（extras.partId）是 identity，烘焙世界矩阵在其单一 unnamed
   *  wrapper 子节点上。位姿必须写到 wrapper；写具名根会叠成 W∘W 双重变换（叉车错位根因）。 */
  function writeBasePose(partId: string, part: PartRig, bp: any): boolean {
    if (!bp || !Array.isArray(bp.pos)) return false;
    const root = opts.getRoots().get(partId);
    if (!root) return false;
    const target = poseTarget(root);
    const yaw = typeof bp.yaw === 'number' ? bp.yaw : 0;
    const moved = target.position.x !== bp.pos[0] || target.position.y !== bp.pos[1]
      || target.position.z !== bp.pos[2] || target.rotation.y !== yaw;
    if (moved) {
      target.position.set(bp.pos[0], bp.pos[1], bp.pos[2]);
      target.rotation.set(0, yaw, 0);
      target.updateMatrix();
      counts.basePoses++;
    }
    part.basePos = [bp.pos[0], bp.pos[1], bp.pos[2]];
    part.baseYaw = yaw;
    return moved;
  }

  function applyPoses(raw: any): boolean {
    if (!enabled || !initialized) return false;
    const basePoses = raw?.basePoses;
    if (!basePoses) return false;
    let changed = false;
    for (const partId of Object.keys(basePoses)) {
      const part = rigs.get(partId);
      if (part && writeBasePose(partId, part, basePoses[partId])) changed = true;
    }
    if (changed) opts.onRender();
    return changed;
  }

  function step(raw: any, dt: number, mode: { basePoses?: boolean } = {}): boolean {
    if (!initialized) {
      if (opts.getRoots().size === 0) return false;
      init();
    }
    if (!raw || dt < 0) return false;
    let changed = false;
    const values = raw.values ?? {};
    const lamps = raw.lamps ?? {};
    const beams = raw.beamHits ?? {};
    const basePoses = raw.basePoses ?? {};
    // 通道速度只认实时上报值。缺值就是缺值：回退到 params[key]（设计速度）会让一台
    // 根本没上报转速的输送机按设计值空转——画面在动，线上却没有数据，这正是要杜绝的伪驱动。
    // 缺值记进 unreported，UI 可以如实标「未上报」，而不是拿 0 冒充「已停止」。
    const speedOf = (partId: string, key: string) => {
      const live = values[partId]?.[key];
      if (typeof live === 'number') { unreported.get(partId)?.delete(key); return live; }
      let set = unreported.get(partId);
      if (!set) { set = new Set(); unreported.set(partId, set); }
      set.add(key);
      return 0;
    };
    const anyHit = (lanes: any) => !!lanes && Object.values(lanes).some((b: any) => b && b.hit === true);

    for (const [partId, part] of rigs) {
      const lampState = lamps[partId] ?? {};
      for (const t of part.lamps) {
        const on = lampState[t.name] === true;
        if (t.lit !== on) { paintLamp(t, on); changed = true; }
      }
      for (const b of part.banks) {
        for (let i = 0; i < b.slots.length; i++) {
          const on = lampState[b.slots[i].name] === true;
          if (b.lit[i] !== on) { paintBank(b, i, on); changed = true; }
        }
      }
      // 辊筒/链条只记录本帧上报的线速度，角度推进交给 advance()：
      // 4 Hz 聚合帧里一次跳 dt≈0.25s 的"4 跳/秒"就是输送面不连续的老来源。
      for (const s of part.spins) {
        s.v = speedOf(partId, s.key);
      }
      for (const sc of part.scrolls) {
        sc.v = speedOf(partId, sc.key);
      }
      const hitLanes = beams[partId];
      for (const bt of part.beams) {
        const hit = bt.lane ? hitLanes?.[bt.lane]?.hit === true : anyHit(hitLanes);
        const e = bt.mat.emissive;
        const want = hit ? bt.color : [0, 0, 0];
        if (Math.abs(e.r - want[0]) > 1e-6 || Math.abs(e.g - want[1]) > 1e-6 || Math.abs(e.b - want[2]) > 1e-6) {
          e.setRGB(want[0], want[1], want[2]);
          bt.mat.emissiveIntensity = 1;
          changed = true;
        }
      }
      // procSquashes（rigProcedural.ts L165-172 + applyProcSquash L35-38）
      for (const sq of part.squashes) {
        const target = lampState[sq.signal] === true ? 1 : 0;
        if (sq.cur !== target) {
          const k = dt === 0 ? 1 : 1 - Math.exp(-dt / SQUASH_TAU);
          sq.cur += (target - sq.cur) * k;
          if (Math.abs(target - sq.cur) < 1e-3) sq.cur = target;
          sq.mesh.scale.y = sq.baseScaleY * (1 - sq.frac * sq.cur);
          sq.mesh.position.y = sq.baseY + sq.anchorY * sq.frac * sq.cur;
          changed = true;
        }
      }
      // basePoses：整机摆位，见 writeBasePose。位姿通道活跃时由 applyPoses 独占写，
      // 这里跳过（4 Hz 帧的旧位姿反而会把 30 Hz 插值位置拉回去，AGV 每秒跳 4 下）。
      if (mode.basePoses !== false && writeBasePose(partId, part, basePoses[partId])) changed = true;
    }
    if (changed) opts.onRender();
    return changed;
  }

  function advance(dt: number): boolean {
    if (!enabled || !initialized || !(dt > 0)) return false;
    let changed = false;
    for (const part of rigs.values()) {
      for (const s of part.spins) {
        const v = s.v ?? 0;
        if (v === 0 || s.radius <= 0) continue;
        // angle 不模 2π：repeat.x 非整数时模角会在回绕处造成 offset 跳变（每转一次可见 pop）。
        s.angle = s.angle + (v / s.radius) * dt;
        const uniform = -SPIN_SIGN * s.angle;
        // 转一圈晶粒移过周长米 = repeat.x 瓦（offset 在 three 中处于瓦单位）。
        s.mat.map!.offset.x = ((uniform / TAU) * s.mat.map!.repeat.x) % 1;
        changed = true;
      }
      for (const sc of part.scrolls) {
        const v = sc.v ?? 0;
        if (v === 0) continue;
        const map = sc.mat.map!;
        map.offset.x = (map.offset.x - v * sc.tiles * dt) % 1;
        changed = true;
      }
    }
    if (changed) opts.onRender();
    return changed;
  }

  function probe() {
    if (!initialized) return { initialized: false, gaps };
    const parts: Record<string, any> = {};
    for (const [partId, part] of rigs) {
      const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
      parts[partId] = {
        lamps: part.lamps.map((t) => ({ name: t.name, on: t.lit === true, color: t.mat.color.toArray().map(r5), emissive: t.mat.emissive.toArray().map(r5), ei: t.mat.emissiveIntensity, opacity: r5(t.mat.opacity) })),
        banks: part.banks.map((b) => ({
          slots: b.slots.map((s, i) => ({
            name: s.name, on: b.lit[i] === true,
            color: Array.from(b.mesh.instanceColor!.array.slice(i * 3, i * 3 + 3)).map(r5),
            glow: Array.from(b.glow.array.slice(i * 4, i * 4 + 4)).map(r5),
          })),
        })),
        // angle 用 1e-7：offset=angle/2π*repeat 会把角度舍入放大 repeat/2π 倍（辊道 repeat≈17.7 → 2.8 倍），
        // 1e-5 的角度舍入经放大后足以顶到 parity 容差 2e-5；offset 本身仍 1e-5。
        spins: part.spins.filter((s, i, arr) => arr.findIndex((x) => x.mat === s.mat) === i).map((s) => ({ key: s.key, radius: s.radius, repeat: s.mat.map?.repeat.x ?? 1, angle: Math.round(s.angle * 1e7) / 1e7, offset: r5(s.mat.map?.offset.x ?? 0) })),
        scrolls: part.scrolls.map((s) => ({ key: s.key, tiles: s.tiles, offset: r5(s.mat.map?.offset.x ?? 0) })),
        beams: part.beams.map((b) => ({ name: b.name, emissive: b.mat.emissive.toArray().map(r5) })),
        squashes: part.squashes.map((s) => ({ signal: s.signal, cur: r5(s.cur), scaleY: r5(s.mesh.scale.y), posY: r5(s.mesh.position.y), anchorY: r5(s.anchorY), baseY: r5(s.baseY), baseScaleY: r5(s.baseScaleY), frac: s.frac })),
        basePose: part.basePos ? { pos: part.basePos, yaw: part.baseYaw } : null,
      };
    }
    return { initialized: true, gaps, counts, parts };
  }

  return {
    apply,
    applyPoses,
    advance,
    step,
    probe,
    setEnabled(on: boolean) { enabled = on; },
    get enabled() { return enabled; },
    gaps,
    counts,
    /** 当前帧缺上报的通道：面板据此把「没数据」和「停转」分开显示。 */
    unreported,
    unreportedList() {
      const out: { partId: string; keys: string[] }[] = [];
      for (const [partId, keys] of unreported) if (keys.size > 0) out.push({ partId, keys: [...keys].sort() });
      return out.sort((a, b) => a.partId.localeCompare(b.partId));
    },
  };
}