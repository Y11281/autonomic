import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createFidelityEnvironment, dressGlassByName, dressMetals, enableShadows } from '../render/fidelity';
import {
  loadDriveContract, jointAxisLabel, jointRangeLabel, jointLabel, paramEntries,
  type DriveContract, type DriveDevice, type DriveInstance, type DriveJoint,
} from '../drive-contract.js';
import { createSimDashboard, resolveJointNode } from '../sim-dashboard.js';
import { createDashboard } from '../dashboard.js';
import { createLiveJoints, type LiveJoints, type LiveManifestLike } from '../live.js';
import { createStatusMarkers, STATE_LABEL } from '../status-markers.js';
import { createCargoFlow } from '../cargo.js';
import { isDynamicCargoPackage } from '../dynamic-cargo.js';
import { bootstrapSource, pillKind } from '../sim/source-bootstrap.js';
import { createPosePlayer } from '../sim/pose-player.js';
import type { TwinSource } from '../sim/twin-source.js';
import { normalizeCatalog, type CatalogPackage } from '../sim/rig-fk.js';
import { createRigAppliers, type RigAppliers } from '../rig-appliers.js';
import { createSensorBeams, type SensorBeams } from '../beams.js';

type V3 = [number, number, number];
interface CatalogModel {
  key: string; label: string; packageId: string; kind: 'catalog' | 'variants'; sourceId: string;
  status: 'exported' | 'no-geometry'; file?: string; meshes: number; triangles: number; bytes: number;
  bounds?: { min: V3; max: V3 }; joints?: { name: string; link: string; type: string; axis: V3; min: number; max: number }[];
}
interface Instance {
  id: string; name: string; type: string; parent?: string; packageId: string;
  position: V3; rotation: V3; rotationOrder: 'YXZ'; modelKey?: string; hidden?: boolean; params?: unknown;
}
interface Manifest {
  units: 'metre'; upAxis: 'Y'; sourceObjects: number;
  camera: { position: V3; quaternion: [number, number, number, number]; fov: number; near: number; far: number; target: V3 };
  models: CatalogModel[]; instances: Instance[]; factory: { file: string }; failures: unknown[]; differences: unknown[];
}
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const message = element('message');
function showMessage(text: string, error = false) {
  message.textContent = text;
  message.hidden = false;
  message.classList.toggle('error', error);
}
export function reportError(error: unknown) {
  console.error(error);
  showMessage(`加载失败：${error instanceof Error ? error.message : String(error)}` + String.fromCharCode(10) + "请确认真实迁移资产已完成，并重新运行 npm run build。", true);
}
function localAsset(file: string): string {
  if (!file.startsWith('models/') || file.includes('\\') || file.split('/').includes('..') || /[?#]/.test(file)) {
    throw new Error(`不允许的模型路径：${file}`);
  }
  return new URL(file, document.baseURI).href;
}
// 原件（catalog.json / poses.json）只从本地 source/ 读取；同样禁止远程与路径穿越。
// catalog 是权威 FK 的唯一 rest 来源（link 根 / offset / quat / offsetParams），缺它设备无法按原项目姿态驱动。
function localSource(file: string): string {
  if (!file.startsWith('source/') || file.includes('\\') || file.split('/').includes('..') || /[?#]/.test(file)) {
    throw new Error(`不允许的原件路径：${file}`);
  }
  return new URL(file, document.baseURI).href;
}

export async function mountOverview() {
  const viewport = element('viewport');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.setAttribute('aria-label', '真实迁移工厂三维视图');
  renderer.domElement.tabIndex = 0;
  viewport.prepend(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  const fidelity = createFidelityEnvironment(scene, renderer);
  let lastShadowTick = -1;
  const markShadow = (tick: number | undefined) => {
    if (typeof tick !== 'number' || tick === lastShadowTick) return;
    lastShadowTick = tick;
    fidelity.refreshKeyShadow();
  };

  let manifest: Manifest | null = null;
  let model: THREE.Group | null = null;
  let currentKey = 'factory';
  let selected: THREE.Object3D | null = null;
  let selectedId = '';
  let selectedInstanceId: number | undefined;
  let mode: 'instances' | 'models' | 'drive' = 'instances';
  let requestId = 0;
  let pendingFrame = 0;
  let meshCount = 0;
  let instancedCount = 0;
  let drawCalls = 0;
  let triangles = 0;
  let gpuMemory = 0;
  let frameTime = 0;
  let loadedBytes = 0;
  let catalogPackages: ReturnType<typeof normalizeCatalog> = [];
  let loadTime = 0;
  let loading = false;
  const roots = new Map<string, THREE.Object3D>();
  const instances = new Map<string, Instance>();
  const catalog = new Map<string, CatalogModel>();
  const buildings: { node: THREE.Object3D; visible: boolean }[] = [];
  let drive: DriveContract | null = null;
  // 数据源只接受独立忠实运行时；连接失败时保留静态场景并显示重连状态。
  let source: TwinSource | null = null;
  let simDashboard: Awaited<ReturnType<typeof createSimDashboard>> | null = null;
  let selectedDriveKey = '';
  const driveByKey = new Map<string, DriveDevice>();
  const driveByPackage = new Map<string, DriveDevice>();
  // 数据大屏与实时驱动（常 → 三维节点）依赖：都在 initialize 内创建，模型装好后才 bind。
  let dashboard: ReturnType<typeof createDashboard> | null = null;
  let live: LiveJoints | null = null;
  // 设备热点（无渲染对象）：状态圆点已删除，只保留浮层锚点与包围盒命中。
  let markers: ReturnType<typeof createStatusMarkers> | null = null;
  // 热点浮层（名称 + 当前状态）；hoveredMarker 必须先于 render() 声明，否则首帧会踩到暂时死区。
  let hotspotTip: HTMLElement | null = null;
  let hoveredMarker: string | null = null;
  // 数据舱展开并把焦点交给告警面板，由底部/顶栏的告警徽标触发（折叠实现所在的作用域里赋值）。
  let revealAlarms: (() => void) | null = null;
  // 货物流动：把 surface.speed 变成看得见的箱体位移（非 WMS 跟踪）。
  let cargo: ReturnType<typeof createCargoFlow> | null = null;
  let rig: RigAppliers | null = null;
  // 传感器激光束可见线（权威 beam 通道）：与 rig/live 同源，零件摆位与关节一动它就跟着重写。
  let beams: SensorBeams | null = null;
  // 多层分类筛选：来自大屏的分类 chip，作用在左侧资源列表上。
  let filter: { kind: 'family' | 'zone' | 'state'; id: string; label: string } | null = null;
  let lastFrameAt = 0;
  // 权威 FK 的 catalog 包表（source/catalog.json）：rest 位姿与 link 树的唯一来源。

  const highlight = new THREE.Box3Helper(new THREE.Box3(), 0x77e5ff);
  highlight.visible = false;
  const highlightMaterial = highlight.material as THREE.LineBasicMaterial;
  highlightMaterial.depthTest = false;
  highlightMaterial.transparent = true;
  highlightMaterial.opacity = 0.9;
  highlight.renderOrder = 1000;
  scene.add(highlight);

  function diagnostics() {
    // 数字直接取 three 的渲染统计，不再用本地累加器：累加器一旦漏调用就会长期显示 0，验收时看不出真假。
    drawCalls = renderer.info.render.calls;
    // GPU 资源数（几何 + 贴图）：数字突然上涨通常意味着 dispose 泄漏。
    gpuMemory = renderer.info.memory.geometries + renderer.info.memory.textures;
    triangles = renderer.info.render.triangles;
    element('diagnostics').textContent = `${meshCount.toLocaleString()} 网格 · ${instancedCount.toLocaleString()} GPU 实例 · ${drawCalls.toLocaleString()} 绘制 · ${triangles.toLocaleString()} 三角形 · ${gpuMemory.toLocaleString()} 资源 · ${frameTime.toFixed(1)}ms`;
  }
  function render() {
    if (pendingFrame) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = 0;
      // 浮层挂在设备包围盒顶面：相机平移/缩放时投影会变，只按 pointermove 定位会让标签和设备分家。
      updateHotspotTip();
      // 帧时间量的是这一次 render 的真实耗时；两次渲染之间的间隔取决于用户操作，不能当帧时间。
      const startedAt = performance.now();
      renderer.render(scene, camera);
      frameTime = performance.now() - startedAt;
      diagnostics();
    });
  }
  controls.addEventListener('change', render);
  const resize = new ResizeObserver(() => {
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(viewport);
  renderer.domElement.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    showMessage('WebGL 上下文已丢失。请刷新页面；大型场景可关闭其他 GPU 应用后重试。', true);
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    message.hidden = true;
    render();
  });

  function visibleBounds(root: THREE.Object3D) {
    root.updateWorldMatrix(true, true);
    const box = new THREE.Box3();
    root.traverseVisible(node => {
      if (!(node instanceof THREE.Mesh)) return;
      if (node instanceof THREE.InstancedMesh) {
        node.computeBoundingBox();
        if (node.boundingBox) box.union(node.boundingBox.clone().applyMatrix4(node.matrixWorld));
      } else {
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
        if (node.geometry.boundingBox) box.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
      }
    });
    return box;
  }
  function frame(box: THREE.Box3) {
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.1);
    const vertical = THREE.MathUtils.degToRad(camera.fov / 2);
    const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
    const distance = radius / Math.sin(Math.min(vertical, horizontal)) * 1.15;
    camera.position.copy(center).addScaledVector(new THREE.Vector3(1, 0.85, 1).normalize(), distance);
    camera.near = Math.max(0.01, distance / 10000);
    camera.far = Math.max(2000, distance + radius * 6);
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    controls.update();
    render();
  }
  function baseline() {
    if (!manifest) return;
    const saved = manifest.camera;
    camera.fov = saved.fov;
    camera.near = saved.near;
    camera.far = saved.far;
    camera.position.fromArray(saved.position);
    controls.target.fromArray(saved.target);
    controls.update();
    // OrbitControls derives orientation from target; preserve the exported orientation exactly.
    camera.position.fromArray(saved.position);
    camera.quaternion.fromArray(saved.quaternion);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    render();
  }
  function selectionBox(object: THREE.Object3D, instanceId?: number) {
    if (object instanceof THREE.InstancedMesh && instanceId !== undefined) {
      object.updateWorldMatrix(true, false);
      const matrix = new THREE.Matrix4();
      object.getMatrixAt(instanceId, matrix);
      if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
      return object.geometry.boundingBox!.clone().applyMatrix4(matrix.premultiply(object.matrixWorld));
    }
    return visibleBounds(object);
  }
  function details(rows: [string, unknown][]) {
    const panel = element('selection');
    const title = document.createElement('h2');
    title.textContent = '选择详情';
    const dl = document.createElement('dl');
    for (const [label, value] of rows) {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
      dl.append(dt, dd);
    }
    panel.replaceChildren(title, dl);
  }
  function isVisible(object: THREE.Object3D) {
    let cursor: THREE.Object3D | null = object;
    while (cursor) { if (!cursor.visible) return false; cursor = cursor.parent; }
    return true;
  }
  // 场景实例 → 契约设备：先用 manifest 的 modelKey 直连，再退回包编号匹配（实例没有设备 id）。
  function driveForInstance(source: Instance | undefined): DriveDevice | undefined {
    if (!source) return undefined;
    const byModel = driveByKey.get(source.modelKey || '');
    if (byModel) return byModel;
    return driveByPackage.get(source.packageId || '');
  }

  // 选中对象时附带契约里的关节摘要（只读；数值逐字来自 contracts）。
  function contractRows(source: Instance | undefined): [string, unknown][] {
    const device = driveForInstance(source);
    if (!device) return [];
    const [primary, ...rest] = device.joints;
    const rows: [string, unknown][] = [['所属设备', device.key]];
    if (primary) rows.push(['主关节', jointLabel(primary)]);
    if (rest.length) rows.push(['关节节点', rest.map((joint: DriveJoint) => joint.name).join(', ')]);
    if (rest.length) rows.push(['关节轴向', rest.map((joint: DriveJoint) => jointAxisLabel(joint.axis)).join(', ')]);
    if (rest.length) rows.push(['关节范围', rest.map((joint: DriveJoint) => jointRangeLabel(joint)).join(', ')]);
    return rows;
  }

  function select(object: THREE.Object3D | null, id = '', instanceId?: number) {
    element('selection').classList.remove('drive-detail');
    selected = object;
    selectedId = id;
    selectedInstanceId = instanceId;
    highlight.visible = false;
    if (object && isVisible(object)) {
      highlight.box.copy(selectionBox(object, instanceId));
      highlight.visible = !highlight.box.isEmpty();
    }
    element<HTMLButtonElement>('focus').disabled = !highlight.visible;
    const source = instances.get(id);
    const entry = currentKey === 'factory' ? catalog.get(source?.modelKey || '') : catalog.get(currentKey);
    details([
      ['名称', source?.name || entry?.label || object?.name || '未选择'],
      ['对象 ID', source?.id || id], ['类型', source?.type || entry?.kind],
      ['组合编号', source?.packageId || entry?.packageId], ['模型键', source?.modelKey || entry?.key],
      ['父对象', source?.parent], ['源对象', entry?.sourceId],
      ['状态', source?.hidden ? '源数据隐藏' : object ? (isVisible(object) ? '已显示' : '当前隐藏') : source ? '无可选几何 / 未导出' : entry?.status],
      ['三角面', entry?.triangles?.toLocaleString()], ['关节数', entry?.joints?.length],
      ['实例序号', instanceId],
      ...contractRows(source),
    ]);
    element('resource-list').querySelectorAll<HTMLButtonElement>('button').forEach(button => {
      button.classList.toggle('active', button.dataset.key === (mode === 'models' ? currentKey : selectedId));
    });
    // 详情抽屉：选中即浮出，不选中就让产线占满。
    document.getElementById('app')?.classList.toggle('selection-open', Boolean(object));
    render();
  }

  function applyBuildingVisibility() {
    const hide = element<HTMLInputElement>('hide-building').checked;
    for (const building of buildings) building.node.visible = hide ? false : building.visible;
    if (selected) select(selected, selectedId, selectedInstanceId);
    render();
  }
  element('hide-building').addEventListener('change', applyBuildingVisibility);
  // 状态圆点已按用户裁决整体删除：#show-markers 复选框随之下线，热点浮层改锚设备包围盒顶面。
  element('show-cargo').addEventListener('change', event => {
    cargo?.setVisible((event.target as HTMLInputElement).checked);
  });
  element('focus').addEventListener('click', () => { if (highlight.visible) frame(highlight.box); });

  // 多层分类筛选的键集合：实例 id 与设备键各一份，供两个列表模式复用。
  // 分类结构来自帧里的 catalog（与服务端同一份聚合），前端不自己造分类。
  function filterKeys(): { instanceIds: Set<string>; deviceKeys: Set<string>; label: string } | null {
    if (!filter || !dashboard) return null;
    const lastFrame = dashboard.getLastFrame();
    if (!lastFrame || !lastFrame.catalog) return null;
    const groups = filter.kind === 'family' ? lastFrame.catalog.families : filter.kind === 'zone' ? lastFrame.catalog.zones : lastFrame.catalog.states;
    const group = groups.find((item: any) => item.id === filter!.id);
    if (!group) return null;
    const instanceIds = new Set<string>();
    const deviceKeys = new Set<string>();
    for (const device of group.devices) {
      if (device.instanceId) instanceIds.add(device.instanceId);
      if (device.deviceKey) deviceKeys.add(device.deviceKey);
    }
    return { instanceIds, deviceKeys, label: group.label };
  }

  // 当前筛选的可视态：chip 在右下方大屏里，左侧列表必须自己显示"为什么只剩 4 条"。
  function renderFilterBanner() {
    const banner = element('filter-banner');
    if (!filter) {
      banner.hidden = true;
      banner.replaceChildren();
      return;
    }
    const label = filter.kind === 'family' ? '设备族' : filter.kind === 'zone' ? '工艺区' : '运行状态';
    const text = document.createElement('span');
    text.textContent = `${label}：${filter.label}`;
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'text-button';
    clear.textContent = '清除';
    clear.addEventListener('click', () => {
      filter = null;
      dashboard?.clearFilter();
      updateList();
    });
    banner.hidden = false;
    banner.replaceChildren(text, clear);
  }
  function updateList() {
    if (!manifest) return;
    renderFilterBanner();
    element('instances-tab').setAttribute('aria-selected', String(mode === 'instances'));
    element('models-tab').setAttribute('aria-selected', String(mode === 'models'));
    element('drive-tab').setAttribute('aria-selected', String(mode === 'drive'));
    const query = element<HTMLInputElement>('search').value.trim().toLowerCase();
    const pass = filterKeys();
    if (mode === 'drive') {
      const driveCount = updateDriveList(query, pass ? pass.deviceKeys : null);
      element('resource-count').textContent = `${driveCount} / ${drive ? driveDevicesInScene().length : 0}`;
      element('list-hint').textContent = '驱动契约来自真实 manifest；关节控制仅执行本地几何仿真，不连接 PLC、不写真实设备。';
      return;
    }
    const list = element('resource-list');
    const fragment = document.createDocumentFragment();
    let count = 0;
    const add = (title: string, subtitle: string, id: string, unavailable: boolean, action: () => void, focus?: () => void) => {
      const button = document.createElement('button');
      button.className = `resource${unavailable ? ' unavailable' : ''}`;
      button.dataset.key = id;
      button.classList.toggle('active', id === (mode === 'models' ? currentKey : selectedId));
      const strong = document.createElement('strong');
      strong.textContent = title;
      const small = document.createElement('small');
      small.textContent = subtitle;
      button.append(strong, small);
      button.addEventListener('click', action);
      if (focus) button.addEventListener('dblclick', focus);
      fragment.append(button);
      count++;
    };
    if (mode === 'instances') {
      for (const item of manifest.instances) {
        if (pass && !pass.instanceIds.has(item.id)) continue;
        if (!`${item.name} ${item.id} ${item.type} ${item.packageId}`.toLowerCase().includes(query)) continue;
        add(item.name || item.id, `${item.type} · ${item.packageId || '无包编号'}${item.hidden ? ' · 源隐藏' : ''}`, item.id, !roots.has(item.id), () => {
          if (currentKey !== 'factory') {
            void loadModel('factory').then(() => { if (currentKey === 'factory') select(roots.get(item.id) || null, item.id); }).catch(reportError);
          } else select(roots.get(item.id) || null, item.id);
        }, () => { if (currentKey === 'factory' && highlight.visible) frame(highlight.box); });
      }
    } else {
      for (const item of manifest.models) {
        if (!`${item.label} ${item.key} ${item.packageId} ${item.kind} ${item.sourceId}`.toLowerCase().includes(query)) continue;
        add(item.label || item.key, `${item.kind} · ${item.packageId || '无包编号'} · ${item.status === 'exported' ? `${item.triangles.toLocaleString()} 三角面` : '无几何'}`, item.key, item.status !== 'exported', () => {
          if (item.status !== 'exported') {
            details([['名称', item.label], ['包编号', item.packageId], ['模型键', item.key], ['状态', '源数据无几何，不提供替代模型']]);
            return;
          }
          void loadModel(item.key).catch(reportError);
        });
      }
    }
    if (!count) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = '没有匹配的资源。';
      fragment.append(empty);
    }
    list.replaceChildren(fragment);
    element('resource-count').textContent = `${count} / ${mode === 'instances' ? manifest.instances.length : manifest.models.length}`;
    const filterNote = pass ? `筛选：${pass.label}。` : '';
    element('list-hint').textContent = (mode === 'instances' ? '点击选择对象，双击定位。源隐藏状态保留。' : '点击加载独立设备；无几何条目不伪造模型。') + filterNote;
  }
  // ---------- 驱动契约（P1）：只读展示，不驱动几何 ----------
  function driveDevicesInScene(): DriveDevice[] {
    if (!drive) return [];
    return drive.devices.filter(device => device.inScene.instanceCount > 0);
  }
  // 兼容实例与模型两种列表条目：两者都有 modelKey / packageId 可选字段。
  function findDriveDevice(item: Instance | CatalogModel): DriveDevice | undefined {
    if (!item) return undefined;
    const byModel = driveByKey.get((item as Instance).modelKey || '');
    if (byModel) return byModel;
    return driveByPackage.get(item.packageId || '');
  }
  function driveHeaderRows(device: DriveDevice, instance?: DriveInstance): [string, unknown][] {
    const rows: [string, unknown][] = [
      ['设备键', device.key],
      ['包编号', device.packageId],
      ['类别', device.kind],
      ['几何文件', device.file],
      ['三角面', device.triangles.toLocaleString()],
      ['关节数', device.joints.length],
      ['场景实例', device.inScene.instanceCount],
    ];
    if (instance) {
      rows.push(['实例', `${instance.name} · ${instance.id}`]);
      rows.push(['实例位置', instance.position.map(value => value.toFixed(4)).join(', ')]);
    }
    return rows;
  }
  function driveBoundsRows(device: DriveDevice): [string, unknown][] {
    return [
      ['包围盒 min', device.bounds.min.map(value => value.toFixed(4)).join(', ')],
      ['包围盒 max', device.bounds.max.map(value => value.toFixed(4)).join(', ')],
    ];
  }
  function fillDefinitionList(rows: [string, unknown][]): HTMLDListElement {
    const dl = document.createElement('dl');
    for (const [label, value] of rows) {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
      dl.append(dt, dd);
    }
    return dl;
  }
  function sectionHeading(text: string, top = 14): HTMLHeadingElement {
    const heading = document.createElement('h2');
    heading.textContent = text;
    heading.style.marginTop = `${top}px`;
    return heading;
  }
  // 关节置顶展示：P1 的验收点就是"UI 能列出设备关节与限位"，不靠滚动才能看到。
  function renderDriveDetail(device: DriveDevice, instance?: DriveInstance) {
    const panel = element('selection');
    panel.classList.add('drive-detail');
    const container = document.createElement('div');
    container.append(sectionHeading('驱动详情', 0), fillDefinitionList(driveHeaderRows(device, instance)));
    container.append(sectionHeading(`关节：${device.joints.length}`));
    if (device.joints.length) {
      const jointList = document.createElement('ul');
      jointList.className = 'joint-list';
      for (const joint of device.joints) {
        const li = document.createElement('li');
        const strong = document.createElement('strong');
        strong.textContent = `${joint.name} → ${joint.link}`;
        const small = document.createElement('small');
        // cosmetic = 源项目里由路径拟合算出的形状关节（如 flex-conveyor h0..h15），只定格几何。
        li.append(strong, small);
        jointList.append(li);
      }
      container.append(jointList);
    } else {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = '该设备在契约中没有关节。';
      container.append(note);
    }
    container.append(fillDefinitionList(driveBoundsRows(device)));
    const cosmeticCount = device.joints.filter(joint => joint.cosmetic).length;
    if (cosmeticCount) {
      const note = document.createElement('p');
      note.className = 'notice';
      note.textContent = `本设备 ${cosmeticCount} 个关节为形状关节（源项目按路径拟合得出，标记 cosmetic）：可手动调整以查看几何，但不代表独立动画自由度，自动演示不会驱动它们。`;
      container.append(note);
    }
    if (instance && simDashboard) {
      container.append(simDashboard.jointControls(device, instance, roots.get(instance.id) || null));
    }
    const params = instance ? paramEntries(instance.params) : [];
    if (params.length) {
      container.append(sectionHeading('实例参数（PLC 标签来源）'), fillDefinitionList(params));
    }
    panel.replaceChildren(container);
  }
  function updateDriveList(query: string, allow: Set<string> | null = null): number {
    const list = element('resource-list');
    const fragment = document.createDocumentFragment();
    let count = 0;
    let activeButton: HTMLButtonElement | null = null;
    if (!drive) {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = '驱动契约未加载。';
      fragment.append(note);
      list.replaceChildren(fragment);
      return 0;
    }
    for (const device of driveDevicesInScene()) {
      const instance = device.inScene.instances[0];
      if (allow && !allow.has(device.key)) continue;
      const haystack = `${device.key} ${device.packageId} ${device.kind} ${instance?.id || ''} ${instance?.name || ''}`;
      if (!haystack.toLowerCase().includes(query)) continue;
      const button = document.createElement('button');
      button.className = 'resource';
      button.dataset.key = device.key;
      button.classList.toggle('active', device.key === selectedDriveKey);
      const strong = document.createElement('strong');
      strong.textContent = instance?.name || device.packageId;
      const small = document.createElement('small');
      small.textContent = `${device.packageId} · ${instance?.id || '无实例'} · ${device.joints.length} 关节 · ${device.triangles.toLocaleString()} 三角面`;
      button.append(strong, small);
      button.addEventListener('click', () => {
        selectedDriveKey = device.key;
        renderDriveDetail(device, instance);
        if (currentKey !== 'factory') {
          void loadModel('factory').catch(reportError);
        } else {
          const source = instance ? instances.get(instance.id) : undefined;
          const node = instance ? roots.get(instance.id) || null : null;
          selected = node;
          selectedId = instance?.id || '';
          selectedInstanceId = undefined;
          highlight.visible = false;
          if (node && source && isVisible(node)) {
            highlight.box.copy(visibleBounds(node));
            highlight.visible = !highlight.box.isEmpty();
          }
          element<HTMLButtonElement>('focus').disabled = !highlight.visible;
          render();
        }
        updateList();
      });
      button.addEventListener('dblclick', () => {
        if (highlight.visible) frame(highlight.box);
      });
      if (device.key === selectedDriveKey) activeButton = button;
      fragment.append(button);
      count++;
    }
    if (!count) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = '没有匹配的驱动设备。';
      fragment.append(empty);
    }
    list.replaceChildren(fragment);
    // 列表整体重建后再滚动，否则新按钮尚未入文档，scrollIntoView 不生效。
    activeButton?.scrollIntoView({ block: 'nearest' });
    return count;
  }
  function setMode(value: typeof mode) { mode = value; updateList(); }
  // 键盘可达：页签用左右/Home/End 切换（WAI-ARIA tablist 常规），列表用上下键移动、Enter 触发、Esc 清筛选。
  const tabIds = ['instances-tab', 'models-tab', 'drive-tab'];
  tabIds.forEach((id, index) => {
    element(id).addEventListener('click', () => setMode(id === 'instances-tab' ? 'instances' : id === 'models-tab' ? 'models' : 'drive'));
    element(id).addEventListener('keydown', event => {
      const key = (event as KeyboardEvent).key;
      const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
      let next = -1;
      if (step) next = (index + step + tabIds.length) % tabIds.length;
      else if (key === 'Home') next = 0;
      else if (key === 'End') next = tabIds.length - 1;
      if (next < 0) return;
      event.preventDefault();
      const target = element<HTMLButtonElement>(tabIds[next]);
      target.focus();
      target.click();
    });
  });
  element('catalog').addEventListener('click', () => setMode('models'));
  // 大屏模式：值班挂墙场景把三维与数据舱铺满，收起左右栏（隐藏而非销毁，退出即恢复）。
  const screenModeButton = element('screen-mode');
  const toggleScreenMode = (on?: boolean) => {
    const next = on ?? !document.getElementById('app')!.classList.contains('screen-mode');
    document.getElementById('app')!.classList.toggle('screen-mode', next);
    screenModeButton.setAttribute('aria-pressed', String(next));
    setTimeout(render, 0);
  };
  screenModeButton.addEventListener('click', () => toggleScreenMode());
  window.addEventListener('keydown', event => {
    const target = event.target as HTMLElement | null;
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (!typing && (event.key === 'f' || event.key === 'F')) { event.preventDefault(); toggleScreenMode(); }
  });
  // 底部数据舱：可折叠 + 可拖拽调高，把更多空间让给三维（用户直觉"三维占比太小"的正面回应）。
  // 高度与折叠态存 localStorage 跨会话稳定；#viewport 上的 ResizeObserver 已随尺寸变化自动重绘，无需手动 resize。
  {
    const appEl = document.getElementById('app')!;
    const analyticsEl = element('analytics');
    const split = element('analytics-split');
    const collapseBtn = element('analytics-collapse');
    const collapseLabel = element('analytics-collapse-label');
    const sheetToggle = document.getElementById('sheet-toggle') as HTMLButtonElement | null;
    const sheetLabel = document.getElementById('sheet-toggle-label');
    const KEY_H = 'dt.overview.analyticsH';
    const KEY_C = 'dt.overview.analyticsCollapsed';
    const MIN_H = 48;
    const footerH = () => document.querySelector('#app footer')?.clientHeight ?? 28;
    const currentHeight = () => { const px = parseFloat(appEl.style.getPropertyValue('--analytics-h')); return Number.isFinite(px) ? px : analyticsEl.getBoundingClientRect().height; };
    const applyHeight = (px: number) => { const rect = appEl.getBoundingClientRect(); const max = Math.max(MIN_H, rect.height - footerH() - 120); appEl.style.setProperty('--analytics-h', Math.round(Math.min(max, Math.max(MIN_H, px))) + 'px'); };
    const persistHeight = () => { try { localStorage.setItem(KEY_H, String(Math.round(currentHeight()))); } catch { /* 隐私模式忽略 */ } };
    try { const v = Number(localStorage.getItem(KEY_H)); if (Number.isFinite(v) && v >= MIN_H) applyHeight(v); } catch { /* 忽略 */ }
    const setCollapsed = (on: boolean, persist = true) => {
      appEl.classList.toggle('analytics-collapsed', on);
      if (collapseLabel) collapseLabel.textContent = on ? '展开数据舱' : '收起数据舱';
      if (sheetLabel) sheetLabel.textContent = on ? '展开数据舱' : '收起数据舱';
      sheetToggle?.setAttribute('aria-expanded', String(!on));
      split?.setAttribute('aria-expanded', String(!on));
      try { if (persist) localStorage.setItem(KEY_C, on ? '1' : '0'); } catch { /* 隐私模式忽略 */ }
      setTimeout(render, 0);
    };
    // 告警徽标的落点：先展开数据舱，再等这一帧排完滚动定位——收起态下面板不在布局里，滚动无处可去。
    revealAlarms = () => {
      setCollapsed(false);
      const smooth = !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
      requestAnimationFrame(() => {
        const list = document.getElementById('sim-alarms');
        if (!list) return;
        list.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
        list.tabIndex = -1;
        list.focus({ preventScroll: true });
      });
    };
    // 流水线优先：没有历史偏好时以收起态启动，首屏让给三维产线（用户明确要求）。
    let collapsedPref: string | null = null;
    try { collapsedPref = localStorage.getItem(KEY_C); } catch { /* 忽略 */ }
    setCollapsed(collapsedPref === null ? true : collapsedPref === '1', false);
    sheetToggle?.addEventListener('click', () => setCollapsed(!appEl.classList.contains('analytics-collapsed')));
    collapseBtn?.addEventListener('click', () => setCollapsed(!appEl.classList.contains('analytics-collapsed')));
    split?.addEventListener('pointerdown', event => {
      if (collapseBtn && (event.target === collapseBtn || collapseBtn.contains(event.target as Node))) return;
      event.preventDefault();
      if (appEl.classList.contains('analytics-collapsed')) setCollapsed(false);
      split.setPointerCapture(event.pointerId);
      split.classList.add('dragging');
      const rect = appEl.getBoundingClientRect();
      const move = (e: PointerEvent) => applyHeight(rect.bottom - footerH() - e.clientY);
      move(event);
      const up = () => {
        split.classList.remove('dragging');
        split.removeEventListener('pointermove', move);
        split.removeEventListener('pointerup', up);
        split.removeEventListener('pointercancel', up);
        persistHeight();
        setTimeout(render, 0);
      };
      split.addEventListener('pointermove', move);
      split.addEventListener('pointerup', up);
      split.addEventListener('pointercancel', up);
    });
    split?.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); setCollapsed(!appEl.classList.contains('analytics-collapsed')); return; }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      if (appEl.classList.contains('analytics-collapsed')) { setCollapsed(false); return; }
      applyHeight(currentHeight() + (event.key === 'ArrowUp' ? -24 : 24));
      persistHeight();
      setTimeout(render, 0);
    });
    window.addEventListener('keydown', event => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (!typing && (event.key === 'c' || event.key === 'C')) { event.preventDefault(); setCollapsed(!appEl.classList.contains('analytics-collapsed')); }
    });
  }
  // 左侧场景资源面板：浮层化后可整体收起，把产线宽度让给三维（默认展开）。
  {
    const appEl = document.getElementById('app')!;
    const panelBtn = document.getElementById('panel-toggle') as HTMLButtonElement | null;
    const setPanel = (on: boolean) => {
      appEl.classList.toggle('panel-hidden', !on);
      panelBtn?.setAttribute('aria-pressed', String(on));
      setTimeout(render, 0);
    };
    panelBtn?.addEventListener('click', () => setPanel(appEl.classList.contains('panel-hidden')));
    window.addEventListener('keydown', event => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (!typing && (event.key === 'b' || event.key === 'B')) { event.preventDefault(); setPanel(appEl.classList.contains('panel-hidden')); }
    });
    document.getElementById('selection-close')?.addEventListener('click', () => appEl.classList.remove('selection-open'));
  }
  element('resource-list').addEventListener('keydown', event => {
    const key = (event as KeyboardEvent).key;
    if (key === 'Escape' && filter) {
      event.preventDefault();
      filter = null;
      dashboard?.clearFilter();
      updateList();
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return;
    const items = Array.from(element('resource-list').querySelectorAll<HTMLButtonElement>('button.resource'));
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next = 0;
    if (key === 'End') next = items.length - 1;
    else if (key === 'Home') next = 0;
    else if (key === 'ArrowDown') next = current < 0 ? 0 : Math.min(items.length - 1, current + 1);
    else next = current < 0 ? items.length - 1 : Math.max(0, current - 1);
    event.preventDefault();
    items[next].focus();
  });
  element('search').addEventListener('input', updateList);

  function dispose(root: THREE.Object3D) {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      geometries.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        materials.add(material);
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
      }
      if (node instanceof THREE.InstancedMesh) node.dispose();
    });
    geometries.forEach(item => item.dispose());
    materials.forEach(item => item.dispose());
    textures.forEach(item => item.dispose());
  }
  // This loader includes EXT_mesh_gpu_instancing. Migrated GLBs are uncompressed;
  // no Draco/KTX decoder, original application module, or remote service is used.
  const loader = new GLTFLoader();
  async function loadModel(value: string | CatalogModel = 'factory') {
    if (!manifest) throw new Error('manifest 尚未加载');
    const modelKey = typeof value === 'string' ? value : value.key;
    const entry = modelKey === 'factory' ? undefined : catalog.get(modelKey);
    if (modelKey !== 'factory' && (!entry || entry.status !== 'exported' || !entry.file)) throw new Error(`模型不可用：${modelKey}`);
    const file = modelKey === 'factory' ? manifest.factory.file : entry!.file!;
    const url = localAsset(file);
    const token = ++requestId;
    simDashboard?.stopAll();
    const started = performance.now();
    loading = true;
    controls.enabled = false;
    showMessage(`正在加载${entry?.label || '完整工厂'}\n${file}`);
    let bytes = 0;
    try {
      const gltf = await loader.loadAsync(url, event => {
        if (token !== requestId) return;
        bytes = event.loaded;
        const progress = event.total ? `${(event.loaded / event.total * 100).toFixed(0)}%` : `${(event.loaded / 1048576).toFixed(1)} MB`;
        showMessage(`正在加载${entry?.label || '完整工厂'} · ${progress}\n解析大型几何可能需要一些时间。`);
      });
      if (token !== requestId) { dispose(gltf.scene); return; }
      if (model) { scene.remove(model); dispose(model); }
      model = gltf.scene;
      enableShadows(model);
      dressMetals(model);
      dressGlassByName(model);
      currentKey = modelKey;
      roots.clear();
      buildings.length = 0;
      meshCount = 0;
      instancedCount = 0;
      model.traverse(node => {
        if (modelKey !== 'factory') {
          if (node instanceof THREE.Mesh) {
            meshCount++;
            if (node instanceof THREE.InstancedMesh) instancedCount += node.count;
          }
          return;
        }
        const partId = node.userData.partId === undefined ? undefined : String(node.userData.partId);
        const id = partId ?? node.name;
        const source = instances.get(id);
        if (!source) return;
        if (partId !== undefined) node.userData.dtInstanceId = id;
        if (isDynamicCargoPackage(source.packageId)) {
          node.userData.dynamicCargo = true;
          node.visible = false;
        } else if (source.hidden) {
          node.visible = false;
        }
        if (node instanceof THREE.Mesh && isVisible(node)) {
          meshCount++;
          if (node instanceof THREE.InstancedMesh) instancedCount += node.count;
        }
        // Exported transforms are authoritative: never apply manifest transforms a second time.
        if (!roots.has(id) || node.userData.partId !== undefined) roots.set(id, node);
        if (!isDynamicCargoPackage(source.packageId) && source.type.toLowerCase() === 'building') buildings.push({ node, visible: node.visible });
      });
      scene.add(model);
      loadedBytes = bytes || entry?.bytes || 0;
      loadTime = (performance.now() - started) / 1000;
      element('view-label').textContent = modelKey === 'factory' ? '完整工厂 / 真实迁移场景' : `单设备 / ${entry!.label}`;
      element<HTMLInputElement>('hide-building').disabled = modelKey !== 'factory' || buildings.length === 0;
      element('hide-building').title = `${buildings.length} 个建筑根节点`;
      element<HTMLInputElement>('show-cargo').disabled = modelKey !== 'factory' || !cargo?.summary().tracks;
      selected = null;
      applyBuildingVisibility();
      // 关节实时驱动：必须在节点仍是导出原始位姿时采集静止位，且只在完整工厂下绑定。
      // 离开完整工厂（看单个设备模型）时解除绑定，否则会去写已被 dispose 的节点。
      if (live) {
        if (modelKey === 'factory') {
          const bound = live.bind();
          if (bound.missing) console.warn('[dt-live] 未解析的关节节点', bound.missing);
          // 束的绑定与 live 同步：只在完整工厂下绑，切走就断，避免写已 dispose 的节点。
          const beamBound = beams?.bind();
          if (beamBound?.beams) console.info('[dt-beams] 绑定传感器束', beamBound);
        } else {
          live.clear();
          beams?.bind(); // 单设备视图：roots 变了，重新按现节点绑定（无声明即 0 条）
        }
      }
      // 热点锚点必须在节点装好、位姿仍是导出原始值的那一刻量包围盒。
      if (markers) {
        dropHotspot();
        if (modelKey === 'factory') {
          const bound = markers.bind(drive, roots);
          if (bound.missing) console.warn('[dt-status] 未定位的设备实例', bound.missing);
        } else {
          markers.clear();
        }
      }
      if (cargo) {
        if (modelKey === 'factory') {
          const bound = cargo.bind(drive, roots);
          if (bound.skipped.length) console.info('[dt-cargo] 跳过', bound.skipped);
        } else {
          cargo.clear();
        }
      }
      if (modelKey === 'factory') { select(null); baseline(); }
      else { frame(visibleBounds(model)); select(model); }
      updateList();
      message.hidden = true;
      render();
    } catch (error) {
      if (token === requestId) reportError(error);
      throw error;
    } finally {
      if (token === requestId) { loading = false; controls.enabled = true; }
    }
  }
  async function resetView() {
    if (currentKey !== 'factory' || !model) await loadModel('factory');
    else baseline();
  }
  async function overview() {
    if (currentKey !== 'factory' || !model) await loadModel('factory');
    if (model) frame(visibleBounds(model));
  }
  element('overview').addEventListener('click', () => { void overview().catch(reportError); });
  element('reset').addEventListener('click', () => { void resetView().catch(reportError); });
  const raycaster = new THREE.Raycaster();
  let pointerDown: { x: number; y: number; time: number } | null = null;
  renderer.domElement.addEventListener('pointerdown', event => {
    if (event.button === 0) pointerDown = { x: event.clientX, y: event.clientY, time: performance.now() };
  });
  renderer.domElement.addEventListener('pointercancel', () => { pointerDown = null; });
  renderer.domElement.addEventListener('pointerup', event => {
    const down = pointerDown;
    pointerDown = null;
    if (!down || event.button !== 0 || loading || !model || performance.now() - down.time > 600 || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1), camera);
    // 设备热区覆盖包围盒，先问热点：否则"瞄准设备顶部空隙按下"会因为射线先打到别的 mesh 而选错对象。
    const hotspot = hotspotUnderRay();
    if (hotspot && roots.has(hotspot)) { select(roots.get(hotspot)!, hotspot); return; }
    const candidates: THREE.Object3D[] = [];
    model.traverseVisible(node => { if (node instanceof THREE.Mesh) candidates.push(node); });
    const hit = raycaster.intersectObjects(candidates, false)[0];
    if (!hit) { select(null); return; }
    if (currentKey !== 'factory') { select(hit.object, '', hit.instanceId); return; }
    let cursor: THREE.Object3D | null = hit.object;
    while (cursor && cursor !== model) {
      const id = String(cursor.userData.partId ?? cursor.name);
      if (instances.has(id)) { select(cursor, id, cursor === hit.object ? hit.instanceId : undefined); return; }
      cursor = cursor.parent;
    }
    select(hit.object, '', hit.instanceId);
  });

  // ── 三维设备热点：悬停读得懂、点得中 ─────────────────────
  // 状态圆点已按用户裁决删除；热点改为"设备包围盒"这一真实绑定：
  // 悬停命中与浮层锚点都来自 bind 时量好的包围盒，转相机不会和真实设备分家。
  hotspotTip = element('hotspot-tip');
  const tipName = document.createElement('b');
  const tipState = document.createElement('span');
  tipState.className = 'st';
  hotspotTip.append(tipName, tipState);
  const hotspotPoint = new THREE.Vector3();

  /** 用调用方刚摆好的射线去问设备热区集合：命中谁的包围盒，就等于选中谁。 */
  function hotspotUnderRay(): string | null {
    if (!model || currentKey !== 'factory') return null;
    return markers?.intersect(raycaster)?.instanceId ?? null;
  }

  function setHotspot(instanceId: string | null) {
    if (hoveredMarker === instanceId) return;
    hoveredMarker = instanceId;
    hotspotTip?.setAttribute('aria-hidden', instanceId ? 'false' : 'true');
    if (hotspotTip) hotspotTip.dataset.show = instanceId ? 'true' : 'false';
    renderer.domElement.style.cursor = instanceId ? 'pointer' : '';
    updateHotspotTip();
  }

  function updateHotspotTip() {
    if (!hotspotTip || !hoveredMarker || !markers) return;
    const anchor = markers.anchorOf(hoveredMarker);
    const rect = renderer.domElement.getBoundingClientRect();
    if (!anchor || !rect.width || !rect.height) return;
    hotspotPoint.copy(anchor).project(camera);
    // 相机绕到场景背面时，投影仍会给出一个"在屏幕内"的点；z>1 才说明它在相机后方。
    if (hotspotPoint.z > 1) { setHotspot(null); return; }
    const state = markers.stateOf(hoveredMarker);
    const name = instances.get(hoveredMarker)?.name || hoveredMarker;
    if (tipName.textContent !== name) tipName.textContent = name;
    const stateText = state ? STATE_LABEL[state] : '';
    if (tipState.textContent !== stateText) tipState.textContent = stateText;
    const className = 'hotspot-tip' + (state ? ' ' + state : '');
    if (hotspotTip.className !== className) hotspotTip.className = className;
    const x = (hotspotPoint.x * 0.5 + 0.5) * rect.width;
    const y = (-hotspotPoint.y * 0.5 + 0.5) * rect.height;
    // 浮层随设备走，贴边时不能被 #viewport 的 overflow:hidden 切掉：横向夹在可视区内，
    // 纵向离顶太近就翻到状态点下方。文本先写、尺寸后量，量到的才是这一帧的真实宽度。
    const halfWidth = hotspotTip.offsetWidth / 2;
    const clampedX = Math.min(rect.width - halfWidth - 4, Math.max(halfWidth + 4, x));
    const flip = y < 46;
    // 只写 transform：浮层每帧跟着状态点走，改 left/top 会逐帧触发重排。
    hotspotTip.style.transform =
      `translate3d(${clampedX.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,${flip ? '60%' : '-190%'})`;
  }

  let hoverPending = false;
  let hoverAt = { x: 0, y: 0 };
  renderer.domElement.addEventListener('pointermove', event => {
    hoverAt = { x: event.clientX, y: event.clientY };
    // 一次 rAF 只测一遍：pointermove 可以每毫秒来好几次，射线却只需要跟到手。
    if (hoverPending || loading) return;
    hoverPending = true;
    requestAnimationFrame(() => {
      hoverPending = false;
      // 按住左键转视角期间不判定热点：相机在动，命中的是下一秒的另一个设备。
      if (pointerDown) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      raycaster.setFromCamera(new THREE.Vector2((hoverAt.x - rect.left) / rect.width * 2 - 1, -(hoverAt.y - rect.top) / rect.height * 2 + 1), camera);
      setHotspot(hotspotUnderRay());
    });
  });
  renderer.domElement.addEventListener('pointerleave', () => setHotspot(null));
  // 换模型/换视图时状态点会被重绑（bind 里 clear），浮层必须一起收掉。
  function dropHotspot() { setHotspot(null); }

  // 取证接口：只读查询 + 通过真实 UI 路径触发仿真（不绕过 LocalJointSimulator.apply）。
  // 由 evidence 采集脚本调用，输出节点世界矩阵、静止位姿、轴向诊断与限位断言所需的原始数值。
  function jointProbe(instanceId: string, link: string) {
    const root = roots.get(instanceId) || null;
    if (!root) return { error: `实例 ${instanceId} 未在场景中注册` };
    root.updateWorldMatrix(true, true);
    const resolution = resolveJointNode(root, link);
    const node = resolution.node;
    if (!node) return { error: `实例 ${instanceId} 内未找到节点 ${link}` };
    node.updateWorldMatrix(true, false);
    const world = new THREE.Vector3();
    node.getWorldPosition(world);
    const worldQuat = new THREE.Quaternion();
    node.getWorldQuaternion(worldQuat);
    const instanceWorldPosition = new THREE.Vector3();
    root.getWorldPosition(instanceWorldPosition);
    // 姿态断言所需的派生量：revolute 关节的节点原点在旋转轴上，世界位置不变，
    // 必须用世界四元数与子节点世界位置证明"确实转了"。子节点位移还用于判定轴向解释是否正确。
    const childWorld = node.children.map(child => {
    // 必须用世界四元数与子节点世界位置证明"确实转了"。子节点位移还用于判定轴向解释是否正确。
      const point = new THREE.Vector3();
      child.getWorldPosition(point);
      return { name: child.name, worldPosition: [point.x, point.y, point.z].map(round6) };
    });
    return {
      instanceId,
      link,
      linkResolution: { method: resolution.method, matched: resolution.matched, path: resolution.path, candidates: resolution.candidates },
      childWorldPositions: childWorld,
      localPosition: [node.position.x, node.position.y, node.position.z].map(round6),
      localQuaternion: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w].map(round6),
      worldPosition: [world.x, world.y, world.z].map(round6),
      worldQuaternion: [worldQuat.x, worldQuat.y, worldQuat.z, worldQuat.w].map(round6),
      instanceWorldPosition: [instanceWorldPosition.x, instanceWorldPosition.y, instanceWorldPosition.z].map(round6),
      instanceQuaternion: [root.quaternion.x, root.quaternion.y, root.quaternion.z, root.quaternion.w].map(round6),
      parentName: node.parent?.name ?? null,
      children: node.children.length,
    };
    function round6(value: number) { return Number(value.toFixed(6)); }
  }
  // 临时诊断：确认 restPose 的缓存键到底写成了什么。
  (window as any).__dtRestCacheKeys = () => Array.from((simDashboard?.simulator as any)?.restCacheDebug?.entries?.() ?? []).map(([k, v]: any) => [k, v]);
  (window as any).__dtPosesProbe = (iid: string) => { const p: any = simDashboard?.simulator?.posesDocument; return { hasDoc: !!p, count: p ? Object.keys(p.poses || {}).length : 0, sample: p ? Object.keys(p.poses || {}).slice(0, 5) : [], hit: p ? (p.poses || {})[iid] ?? null : null }; };
  function jointAxisProbe(instanceId: string, link: string) {
    const device = driveForInstance(instances.get(instanceId));
    const joint = device?.joints.find(item => item.link === link);
    if (!device || !joint || !simDashboard) return { error: '契约中没有该关节或仿真模块未加载' };
    const root = roots.get(instanceId) || null;
    const resolution = resolveJointNode(root, link);
    const node = resolution.node;
    if (!root || !node) return { error: `实例 ${instanceId} 或节点 ${link} 缺失` };
    root.updateWorldMatrix(true, true);
    return {
      deviceKey: device.key,
      joint,
      linkResolution: { method: resolution.method, matched: resolution.matched, path: resolution.path, candidates: resolution.candidates },
      axisSpace: simDashboard.simulator.axisSpaceFor(device, joint, node, root),
      axisDebug: simDashboard.simulator.axisDebugOf(device, joint),
      axisCheck: simDashboard.simulator.axisCheckOf(device, joint),
      restSource: simDashboard.simulator.restSourceOf(device, joint, instanceId),
      restOrigin: simDashboard.simulator.restOriginOf(device, joint),
      lastRest: simDashboard.simulator.lastRest,
      lastApplied: simDashboard.simulator.lastAppliedOf(device, joint),
      writeBack: simDashboard.simulator.writeBackOf(device, joint),
      restCache: simDashboard.simulator.restCacheDebug.get(`${device.key}/${joint.name}`) ?? null,
      posesHasLink: simDashboard.simulator.posesDocument?.poses?.[instanceId]?.links?.[link] ?? null,
      diagnosis: simDashboard.simulator.diagnosisOf(device, joint, node, root),
      documentedRest: simDashboard.simulator.hasDocumentedRest(device, joint, instanceId, simDashboard.simulator.posesDocument),
      value: simDashboard.simulator.valueOf(device, joint),
    };
  }
  (window as any).__dtRawProbe = (iid: string, link: string) => {
    const device = driveForInstance(instances.get(iid));
    const joint = device?.joints.find((item) => item.link === link);
    const root = roots.get(iid) || null;
    if (!device || !joint || !root) return { error: 'missing' };
    const res = resolveJointNode(root, link);
    const n: any = res.node;
    const sim: any = simDashboard?.simulator;
    const rest = sim ? sim.restPose?.call?.(sim, { device, instance: instances.get(iid)!, joint, root }, sim.posesDocument) : null;
    return { node: n ? { pos: n.position.toArray(), quat: n.quaternion.toArray() } : null, rest: rest ? { pos: rest.position, quat: rest.quaternion } : null, match: res.matched, path: res.path };
  };
  async function simCommand(instanceId: string, link: string, action: 'set' | 'reset' | 'demo' | 'stop', value?: number) {
    const device = driveForInstance(instances.get(instanceId));
    const joint = device?.joints.find(item => item.link === link);
    if (!device || !joint || !simDashboard) return { error: '契约中没有该关节或仿真模块未加载' };
    const instance = device.inScene.instances.find(item => item.id === instanceId) ?? device.inScene.instances[0];
    // 优先点击真实 UI 控件，确保验收走的是用户实际路径。
    const row = [...simDashboard.jointControls(device, instance, roots.get(instanceId) || null).querySelectorAll('li')].find(
      item => item.querySelector('strong')?.textContent?.startsWith(`${joint.name} → ${joint.link}`),
    );
    if (action === 'demo' || action === 'reset' || action === 'stop') {
      const button = row?.querySelectorAll('button')[action === 'demo' ? 0 : 1];
      if (action === 'stop') { simDashboard.stopAll(); return { stopped: true, value: simDashboard.simulator.valueOf(device, joint) }; }
      if (!button) return { error: '未找到关节控制按钮' };
      button.click();
      return { clicked: button.textContent, value: simDashboard.simulator.valueOf(device, joint) };
    }
    const numeric = row?.querySelector<HTMLInputElement>('input[type=number]');
    if (!numeric) return { error: '未找到数值输入框' };
    numeric.value = String(value ?? 0);
    numeric.dispatchEvent(new Event('change', { bubbles: true }));
    return { value: simDashboard.simulator.valueOf(device, joint), requested: value };
  }
  const twin = { scene, camera, renderer, controls, get model() { return model; }, get manifest() { return manifest; }, get drive() { return drive; }, get sim() { return simDashboard; }, loadModel, resetView, overview, render, jointProbe, jointAxisProbe, simCommand,
    get rootIds() { return Array.from(roots.keys()).slice(0, 40); },
    // 大屏与实时驱动的只读句柄：取证脚本可核对"帧里的关节值/节点上的实际姿态"是否一致。
    get dashboard() { return dashboard; },
    get live() { return live; },
    get markers() { return markers; },
    get cargo() { return cargo; },
    get source() { return source ? source.kind : null; },
    get rig() { return rig; },
    get beams() { return beams; },
    get frameAge() { return lastFrameAt ? Date.now() - lastFrameAt : null; } };
  (window as unknown as { twin: typeof twin }).twin = twin;
  const response = await fetch(new URL('data/manifest.json', document.baseURI));
  if (!response.ok) throw new Error(`manifest.json HTTP ${response.status}`);
  const data = await response.json() as Manifest;
  if (data.units !== 'metre' || data.upAxis !== 'Y' || !Array.isArray(data.models) || !Array.isArray(data.instances) || !data.factory?.file) throw new Error('manifest 不符合 metre / Y 迁移 schema');
  const saved = data.camera;
  const vector = (value: unknown, length: number) => Array.isArray(value) && value.length === length && value.every(item => typeof item === 'number' && Number.isFinite(item));
  if (!saved || !vector(saved.position, 3) || !vector(saved.quaternion, 4) || !vector(saved.target, 3) || !(saved.fov > 0 && saved.fov < 180 && saved.near > 0 && saved.far > saved.near)) throw new Error('manifest 缺少有效原相机参数');
  manifest = data;
  const requestedMode = new URLSearchParams(location.search).get('mode');
  if (requestedMode === 'drive' || requestedMode === 'models' || requestedMode === 'instances') mode = requestedMode;
  data.instances.forEach(item => instances.set(String(item.id), item));
  const audit = `源对象 ${data.sourceObjects} · 导出失败 ${data.failures?.length || 0} · 迁移差异 ${data.differences?.length || 0}`;
  element('audit').textContent = audit;
  element('audit').title = JSON.stringify({ failures: data.failures, differences: data.differences }, null, 2);
  // catalog 先读：它是 live 绑定 FK 的前提，缺它就只能停在"节点不动"的旧行为。
  try {
    const catalogRes = await fetch(localSource('source/catalog.json'));
    catalogPackages = normalizeCatalog(await catalogRes.json());
  } catch (error) {
    catalogPackages = [];
    showMessage(`零件包 catalog 读取失败：${error instanceof Error ? error.message : String(error)}`, true);
  }
  // 驱动契约：契约里的关节/实例位姿是后续控件与实时层的唯一依据。
  try {
    drive = await loadDriveContract(document.baseURI);
    driveByKey.clear();
    driveByPackage.clear();
    for (const device of drive.devices) {
      driveByKey.set(device.key, device);
      if (!driveByPackage.has(device.packageId)) driveByPackage.set(device.packageId, device);
    }
    const inScene = drive.devices.filter(device => device.inScene.instanceCount > 0).length;
    element('audit').textContent = `${audit} · 驱动契约 ${drive.deviceCount} 设备（场景在用 ${inScene}）`;
    simDashboard = await createSimDashboard({ drive, manifest, baseURI: document.baseURI, onRender: render, announce: showMessage });
  } catch (error) {
    drive = null;
    showMessage(`驱动契约读取失败：${error instanceof Error ? error.message : String(error)}`, true);
  }
  // ---------- 数据大屏接线：帧 → 面板 + 帧 → 三维节点 ----------
  // 一帧只做一次：面板数字、趋势、告警、关节姿态全部来自同一个 buildFrame 结果，
  // 因此不会出现"KPI 已经变化、模型却还停在原位"的错位。
  let lastRawSimTime: number | null = null;
  let lastCycleId: number | null = null;
  let lastPoseAt = 0;
  let lastPoseSimTime: number | null = null;
  function onFrame(frame: any) {
    if (!frame || frame.schema !== 'digital-twin/sim-frame@1') return;
    lastFrameAt = Date.now();
    const raw = frame.raw;
    const simTime = Number(raw?.simTime);
    const delta = raw && lastRawSimTime !== null && lastCycleId === frame.cycleId
      ? Math.max(0, simTime - lastRawSimTime)
      : 0;
    if (raw && Number.isFinite(simTime)) lastRawSimTime = simTime;
    lastCycleId = frame.cycleId ?? null;
    dashboard?.render(frame);
    // 位姿通道活着时，整机摆位只由插值路径写；4 Hz 帧的旧 basePoses 再写一遍会把 AGV 每秒拉回 4 次。
    const poseStale = Date.now() - lastPoseAt > 500;
    if (poseStale) {
      live?.apply(frame);
      // 束与 live 同源：关节/摆位从哪条通道落画，束的原点就必须从同一条通道取，否则束会比硬件更旧。
      beams?.update(frame);
      cargo?.update(frame, delta);
      markShadow(frame.tick);
    }
    markers?.apply(frame);
    if (raw) rig?.apply(raw, delta, { basePoses: poseStale });
    if (raw && poseStale) rig?.advance(delta);
  }
  markers = createStatusMarkers({ onRender: render });
  cargo = createCargoFlow({ scene, onRender: render });
  // 引擎 传感器束外观（sensorBeamOverlay + rigBeams 的移植件）：一条实例化 draw 画全场，束的原点走 live 同一套权威 FK。
  beams = createSensorBeams({
    scene,
    getRoots: () => roots,
    getCatalog: () => catalogPackages,
    instances: Array.from(instances.values()) as { id: string; packageId?: string | null; params?: Record<string, unknown> }[],
    onRender: render,
  });
  // 引擎 钩子语义等价驱动层：首帧时按 GLB 节点树惰性建靶（见 rig-appliers.ts 头注）。
  rig = createRigAppliers({
    getRoots: () => roots,
    instances: Array.from(instances.values()) as { id: string; packageId?: string | null; params?: Record<string, unknown> }[],
    baseURI: document.baseURI,
    onRender: render,
  });
  live = createLiveJoints({
    getDrive: () => drive,
    getRoots: () => roots,
    // 权威 FK 的 rest 来源（source/catalog.json 的 link.offset/quat/rotation）。缺它 bind() 直接返回 0 绑定，
    // 整棵 link 树永不驱动（机械臂冻结在导出位）——必须把已加载的 catalogPackages 接进来。
    getCatalog: () => catalogPackages,
    // 权威 FK：rest 只用 source/catalog.json 的 link.offset/quat，绝不用 source/poses.json
    //（那是 rest∘waypoint0 的运行位，当 rest 会让首个 waypoint 被应用两次）。
    getManifest: () => (manifest as unknown as LiveManifestLike | null),
    // 手动优先：控件正在拖这个关节（非零值或演示中）时实时层让位，回静止位后自动交还。
    isManual: (deviceKey: string, jointName: string) => {
      const device = driveByKey.get(deviceKey);
      const joint = device?.joints.find(item => item.name === jointName);
      if (!device || !joint) return false;
      return simDashboard?.simulator.isManual(device, joint) ?? false;
    },
    onRender: render,
  });
  dashboard = createDashboard({
    command: async body => {
      if (!source) return { ok: false, message: '数据源未就绪' };
      try {
        return await source.command(body);
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    onFilter: next => {
      filter = next;
      updateList();
    },
    onRevealAlarms: () => revealAlarms?.(),
    onPick: instanceId => {
      if (currentKey !== 'factory') return;
      const node = roots.get(instanceId);
      if (!node) return;
      select(node, instanceId);
      if (highlight.visible) frame(highlight.box);
    },
    // 面板已自行更新文案；这里只把数据源写进审计行，便于交付验收时一眼确认走的是哪条链路。
    onSource: info => {
      element('audit').textContent = info.detail;
    },
  });

  const boot = await bootstrapSource(document.baseURI);
  source = boot.source;
  dashboard.setSource({ kind: boot.kind, detail: boot.detail });

  updateList();
  await loadModel('factory');
  source.subscribe(onFrame);
  // 权威位姿包 ~30 Hz 且每包步长 2~3 tick 抖动；播放器只在两个权威状态之间取呈现时刻，60 Hz 匀速落画。
  // 暂停/手动步进/断流时它原样转发权威包，所以同钟判据与四视图矩阵不受影响（见 sim/pose-player.ts）。
  const posePlayer = createPosePlayer({
    apply: (pose) => {
      lastPoseAt = Date.now();
      const poseSim = Number(pose.simTime);
      const dSim = Number.isFinite(poseSim) && lastPoseSimTime !== null ? Math.max(0, poseSim - lastPoseSimTime) : 0;
      if (Number.isFinite(poseSim)) lastPoseSimTime = poseSim;
      live?.apply(pose);
      // 传感器束的原点跟着关节走：位姿通道是 60 Hz 的那一条，束不接进来就仍是 4 Hz 的旧瞄准。
      beams?.update(pose);
      // 叉车/转台等整机摆位走 rig（basePoses 的唯一写入方）；不接进位姿通道就仍是 4 Hz 瞬移。
      rig?.applyPoses(pose.raw);
      // 输送面/辊筒/链条按仿真秒增量连续推进（暂停时 simTime 不再前进，自动冻结）。
      if (dSim > 0) rig?.advance(Math.min(dSim, 0.2));
      cargo?.update(pose, 0);
      markShadow(pose.tick);
    },
  });
  (window as any).__dtPosePlayer = () => posePlayer.stats();
  source.subscribePose?.(pose => {
    // 断流恢复：播放器缓冲里可能还是几百毫秒前的旧包，直接 push 会把货物/AGV 拉回旧位置（残影）。
    if (Date.now() - lastPoseAt > 500) posePlayer.reset();
    posePlayer.push(pose);
  });
  source.subscribeStatus(status => {
    const live = status.state === 'live';
    dashboard.setSource({ kind: pillKind(boot.authRequired, status.state), detail: status.detail });
    if (!live) showMessage(`数据质量 ${status.state}：${status.detail}。旧帧不会冒充实时，也不会启用替代仿真。`, true);
    else message.hidden = true;
  });
  try {
    source.start();
  } catch (error) {
    showMessage(`数据源启动失败：${error instanceof Error ? error.message : String(error)}`, true);
  }
}

// 由 src/main.ts 路由器在 ?view=overview（默认）时调用 mountOverview()；本模块不再自启动。
