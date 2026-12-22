// 视图 4：数据大屏值班墙 —— 自主设计的全屏遥测墙（非 引擎 编辑器 UI）。
// 纯帧驱动：所有数字都来自 buildFrame() 聚合帧（与总览/管控同一份 schema、同一个后端忠实世界），
// 面板里不出现前端自造的、无法回溯到帧字段的"好看数字"。默认不加载三维（省 GPU，可多窗同开挂墙）；
// 可选"场景主导"变体（约 2/3 画面三维 + 右侧遥测栏）复用与 overview/walk 相同的共享渲染模块，按需惰性建场、切换即销毁。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createFidelityEnvironment, dressGlassByName, dressMetals, enableShadows } from '../render/fidelity';
import { loadDriveContract, type DriveContract } from '../drive-contract.js';
import { createLiveJoints, type LiveManifestLike } from '../live.js';
import { createCargoFlow } from '../cargo.js';
import { isDynamicCargoPackage } from '../dynamic-cargo.js';
import { createRigAppliers } from '../rig-appliers.js';
import { createSensorBeams } from '../beams.js';
import { normalizeCatalog, type CatalogPackage } from '../sim/rig-fk.js';
import { bootstrapSource, pillKind } from '../sim/source-bootstrap.js';
import { createPosePlayer } from '../sim/pose-player.js';
import type { TwinSource } from '../sim/twin-source.js';
import type { Shell } from '../ui/shell.js';

const SKELETON = `
<div class="dw-head">
  <div><h1>智能仓储数字孪生 · 值班墙</h1><div class="dw-sub">INDUSTRIAL DIGITAL TWIN · OPERATIONS WALL</div></div>
  <div class="dw-head-kpis">
    <div class="dw-hk accent"><b id="dw-h-devices">—</b><span>可驱动设备</span></div>
    <div class="dw-hk run"><b id="dw-h-util">—</b><span>当帧活动 %</span></div>
    <div class="dw-hk"><b id="dw-h-tags">—</b><span>PLC 标签</span></div>
    <div class="dw-hk warn"><b id="dw-h-alarm">—</b><span>告警总数</span></div>
  </div>
  <div class="dw-head-actions">
    <button id="dw-scene-toggle" type="button" aria-pressed="false" title="切换场景主导布局：约三分之二画面给三维忠实驱动，遥测收进右侧栏（默认纯 2D 挂墙不加载三维，省 GPU）">场景主导</button>
  </div>
  <div class="dw-clock" id="dw-clock">--:--:--</div>
</div>
<div id="dw-scene" class="dw-scene" hidden>
  <div class="dw-scene-tools">
    <span id="dw-scene-label">智能仓储 · 场景主导</span>
    <button id="dw-scene-overview" type="button" title="框选整个工厂">全景</button>
    <button id="dw-scene-reset" type="button" title="回到导出原始视角">原视角</button>
  </div>
  <div class="dw-scene-hint">左键旋转 · 右键平移 · 滚轮缩放 · 忠实驱动实时</div>
</div>
<div class="dw-grid">
  <section class="dw-panel dw-kpis" aria-label="关键指标">
    <div class="dw-kpi accent"><span>真实场景对象</span><b id="dw-k-objects">—</b><small>manifest 实例</small></div>
    <div class="dw-kpi run"><span>活动关节</span><b id="dw-k-moving">0</b><small>本步在动</small></div>
    <div class="dw-kpi"><span>活动设备</span><b id="dw-k-busy">0</b><small>运行中</small></div>
    <div class="dw-kpi warn"><span>限位关节</span><b id="dw-k-limit">0</b><small>触及限位</small></div>
    <div class="dw-kpi"><span>运行输送面</span><b id="dw-k-surfaces">0</b><small>速度 &gt; 0</small></div>
    <div class="dw-kpi"><span>已执行指令</span><b id="dw-k-commands">0</b><small>命令计数</small></div>
  </section>
  <section class="dw-panel dw-speed"><h3>输送速度 <small>实测 m/s · 条按实测画</small></h3><div class="dw-scroll" id="dw-speed"></div></section>
  <section class="dw-panel dw-status"><h3>设备运行状态 <small>忠实驱动</small></h3>
    <div class="dw-dist" id="dw-dist"><i style="background:#3d8bf0"></i><i style="background:#37d69a"></i><i style="background:#f2b84b"></i></div>
    <div class="dw-legend"><span><i style="background:#3d8bf0"></i>待机 <b id="dw-s-idle">0</b></span><span><i style="background:#37d69a"></i>运行中 <b id="dw-s-moving">0</b></span><span><i style="background:#f2b84b"></i>限位 <b id="dw-s-limit">0</b></span></div>
    <div class="dw-bignum"><div><b id="dw-s-joints">0</b><span>关节总数</span></div><div><b id="dw-s-devices">0</b><span>设备总数</span></div><div><b id="dw-s-clock">0</b><span>仿真时钟 s</span></div></div>
  </section>
  <section class="dw-panel dw-trend"><h3>运行趋势 <small id="dw-trend-window">—</small></h3><div class="dw-trend-grid" id="dw-trend"></div></section>
  <section class="dw-panel dw-hier"><h3>多层分类 <small>设备族 / 工艺区 / 状态</small></h3><div class="dw-scroll dw-chips" id="dw-hier"></div></section>
  <section class="dw-panel dw-cargo"><h3>实时货物 <small>Jolt 物理刚体</small></h3>
    <div class="dw-cargo-big"><b id="dw-cargo">0</b><span>当前场内货物总数<br>来自真实 BoxFrame.count</span></div>
    <div class="dw-chip-group"><h4>设备相位分布</h4><div class="dw-chip-row" id="dw-phases"></div></div>
    <div class="dw-empty">货物为 独立场景运行时里的真实物理刚体计数，非伪造工位吞吐；工位累计在忠实驱动下不伪造。</div>
  </section>
  <section class="dw-panel dw-alarm"><h3>告警 <small id="dw-alarm-count">0</small></h3><div class="dw-scroll" id="dw-alarm"></div></section>
  <section class="dw-panel dw-events"><h3>仿真事件 <span class="dw-dot"></span></h3><div class="dw-scroll" id="dw-events"></div></section>
  <section class="dw-panel dw-scene"><h3>场景资产 <small>真实迁移</small></h3><div class="dw-scroll" id="dw-scene"></div></section>
</div>
<div class="dw-foot" id="dw-foot">数据源边界：几何真实 · 驱动忠实（独立场景运行时，整单元 parity 通过）· 真实协议绑定与在线遥测尚未验证</div>
`;

function sparkline(values: number[], color: string): string {
  const width = 200, height = 34;
  if (!values || values.length < 2) return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"></svg>`;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const step = width / (values.length - 1);
  const points = values.map((v, i) => `${(i * step).toFixed(1)},${(height - ((v - min) / span) * (height - 3) - 1.5).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><polyline fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" points="${points}"/></svg>`;
}

const pad = (n: number) => String(n).padStart(2, '0');
function hhmmss(at: number) {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export async function mountDatawall(shell: Shell) {
  const root = document.getElementById('datawall-root');
  if (!root) throw new Error('缺少 #datawall-root');
  const wall = root;
  root.innerHTML = SKELETON;
  const get = (id: string) => document.getElementById(id);
  const setText = (id: string, text: string) => { const n = get(id); if (n) n.textContent = text; };

  // 墙钟独立于帧，1 s 走一次。
  const tickClock = () => { const d = new Date(); setText('dw-clock', `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`); };
  tickClock();
  window.setInterval(tickClock, 1000);

  // 空列表签名为空串，初值必须区分「还没画过」和「画过且为空」，否则空态永远不落地。
  let lastSpeedSig: string | null = null, lastAlarmSig: string | null = null, lastEventSig: string | null = null, lastHierSig: string | null = null, lastSceneSig: string | null = null, lastPhaseSig: string | null = null;
  let lastRender = -Infinity;

  function render(frame: any) {
    if (!frame || frame.schema !== 'digital-twin/sim-frame@1') return;
    const now = performance.now();
    if (now - lastRender < 240) return; // 值班墙 4 Hz 足够顺滑，避免高频重排
    lastRender = now;
    const m = frame.metrics, st = frame.state, scene = frame.scene;

    // 头部 + KPI（每帧更新，纯文本，开销可忽略）
    setText('dw-h-devices', String(m.deviceCount));
    setText('dw-h-util', String(m.activeDevicePct));
    setText('dw-h-tags', String(m.tagCount));
    const alarmTotal = frame.alarms.counts.critical + frame.alarms.counts.warning + frame.alarms.counts.info;
    setText('dw-h-alarm', String(alarmTotal));
    setText('dw-k-objects', String(scene ? scene.instanceCount : st.kpis.deviceCount));
    setText('dw-k-moving', String(m.movingJoints));
    setText('dw-k-busy', String(m.busyDevices));
    setText('dw-k-limit', String(m.atLimit));
    setText('dw-k-surfaces', String(m.runningSurfaces));
    setText('dw-k-commands', String(m.commands));
    setText('dw-cargo', String(st.kpis.cargoCount ?? 0));
    setText('dw-s-joints', String(m.jointCount));
    setText('dw-s-devices', String(m.deviceCount));
    setText('dw-s-clock', Number(frame.clock).toFixed(1));

    // 状态分布
    const devices: any[] = frame.catalog.states.flatMap((s: any) => s.devices);
    const total = devices.length || 1;
    const moving = devices.filter(d => d.state === 'busy' && d.joints > 0).length;
    const limit = devices.filter(d => d.atLimit).length;
    const idle = Math.max(0, devices.length - moving - limit);
    const dist = get('dw-dist');
    if (dist) {
      const bars = dist.children;
      (bars[0] as HTMLElement).style.width = ((idle / total) * 100).toFixed(1) + '%';
      (bars[1] as HTMLElement).style.width = ((moving / total) * 100).toFixed(1) + '%';
      (bars[2] as HTMLElement).style.width = ((limit / total) * 100).toFixed(1) + '%';
    }
    setText('dw-s-idle', String(idle));
    setText('dw-s-moving', String(moving));
    setText('dw-s-limit', String(limit));

    // 相位分布（真实 phaseLabel 计数）
    const phaseSig = JSON.stringify(m.phases);
    if (phaseSig !== lastPhaseSig) {
      lastPhaseSig = phaseSig;
      const host = get('dw-phases');
      if (host) {
        host.replaceChildren(...Object.entries(m.phases || {}).map(([label, count]) => {
          const chip = document.createElement('span');
          chip.className = 'dw-chip';
          chip.append(document.createTextNode(label));
          const b = document.createElement('b');
          b.textContent = String(count);
          chip.append(b);
          return chip;
        }));
      }
    }

    // 输送速度
    const items: any[] = frame.speeds ? frame.speeds.items : [];
    const speedSig = items.map(i => `${i.instanceId}:${i.speed}:${i.setting}:${i.mode}`).join('|');
    if (speedSig !== lastSpeedSig) {
      lastSpeedSig = speedSig;
      const host = get('dw-speed');
      if (host) {
        const maxSetting = Math.max(0.001, ...items.map(i => Math.max(i.setting, i.speed)));
        if (!items.length) host.innerHTML = '<div class="dw-empty">无输送面设备。</div>';
        else host.replaceChildren(...items.map(i => {
          const row = document.createElement('div');
          row.className = 'dw-speed-row';
          const name = document.createElement('span');
          name.textContent = i.name;
          name.title = `${i.familyLabel} · ${i.kind}`;
          const track = document.createElement('div');
          track.className = 'dw-track';
          const bar = document.createElement('i');
          bar.style.transform = `scaleX(${Math.max(0.01, i.speed / maxSetting).toFixed(4)})`;
          if (i.running) bar.className = 'run';
          track.append(bar);
          const out = document.createElement('output');
          out.textContent = `${i.speed.toFixed(2)} / ${i.setting.toFixed(2)}`;
          row.append(name, track, out);
          return row;
        }));
      }
    }

    // 趋势
    const series = frame.trends.series;
    setText('dw-trend-window', `${series.at.length} 点 · 500 ms`);
    const trendHost = get('dw-trend');
    if (trendHost) {
      const cards = [
        { label: '活动设备', values: series.busy, color: '#4fd6e8' },
        { label: '活动关节', values: series.moving, color: '#37d69a' },
        { label: '限位关节', values: series.limit, color: '#f2b84b' },
        { label: 'PLC 标签', values: series.tags, color: '#3d8bf0' },
      ];
      trendHost.innerHTML = cards.map(c => {
        const last = c.values[c.values.length - 1] ?? 0;
        return `<div class="dw-tcard"><div class="dw-th"><span>${c.label}</span><b>${last}</b></div>${sparkline(c.values, c.color)}</div>`;
      }).join('');
    }

    // 多层分类
    const hierSig = frame.catalog.families.map((f: any) => f.id + f.devices.length).join(',') + '|' +
      frame.catalog.zones.map((z: any) => z.id + z.devices.length).join(',') + '|' +
      frame.catalog.states.map((s: any) => s.id + s.devices.length).join(',');
    if (hierSig !== lastHierSig) {
      lastHierSig = hierSig;
      const host = get('dw-hier');
      if (host) {
        const groups = [
          { title: '按设备族', items: frame.catalog.families },
          { title: '按工艺区', items: frame.catalog.zones },
          { title: '按运行状态', items: frame.catalog.states },
        ];
        host.replaceChildren(...groups.map(g => {
          const block = document.createElement('div');
          block.className = 'dw-chip-group';
          const h = document.createElement('h4');
          h.textContent = g.title;
          const row = document.createElement('div');
          row.className = 'dw-chip-row';
          for (const item of g.items) {
            if (!item.devices || !item.devices.length) continue;
            const chip = document.createElement('span');
            chip.className = 'dw-chip';
            chip.append(document.createTextNode(item.label));
            const b = document.createElement('b');
            b.textContent = String(item.devices.length);
            chip.append(b);
            row.append(chip);
          }
          block.append(h, row);
          return block;
        }));
      }
    }

    // 告警
    const unacked = frame.alarms.counts.unacked;
    setText('dw-alarm-count', unacked === undefined ? String(alarmTotal) : `${alarmTotal}（未确认 ${unacked}）`);
    const alarms: any[] = frame.alarms.alarms || [];
    const alarmSig = alarms.map(a => `${a.id}:${a.text}:${a.state ?? ''}`).join('|');
    if (alarmSig !== lastAlarmSig) {
      lastAlarmSig = alarmSig;
      const host = get('dw-alarm');
      if (host) {
        if (!alarms.length) host.innerHTML = '<div class="dw-empty">无告警：未收到真实故障、保持或指令截断信号。</div>';
        else host.replaceChildren(...alarms.slice(0, 40).map(a => {
          const row = document.createElement('div');
          row.className = 'dw-alarm-item ' + a.severity + (a.state === 'acked' ? ' acked' : '');
          const tag = document.createElement('b');
          tag.textContent = a.severity === 'critical' ? '故障' : a.severity === 'warning' ? '抱闸' : '限位';
          const span = document.createElement('span');
          span.textContent = `${a.name} · ${a.text}`;
          row.append(tag, span);
          // 值班墙要看得见欠着的确认：条件一直在但已被签认，与没人管是两回事。
          if (a.state) {
            const state = document.createElement('small');
            state.textContent = a.state === 'acked' ? `已确认${a.ack?.restored ? '（上一班）' : ''} ${a.ack?.owner ?? ''}` : '未确认';
            row.append(state);
          }
          return row;
        }));
      }
    }

    // 事件
    const events: any[] = st.events || [];
    const eventSig = events.map(e => e.at + ':' + e.text).join('|');
    if (eventSig !== lastEventSig) {
      lastEventSig = eventSig;
      const host = get('dw-events');
      if (host) {
        if (!events.length) host.innerHTML = '<div class="dw-empty">暂无事件。</div>';
        else host.replaceChildren(...events.slice(0, 40).map(e => {
          const row = document.createElement('div');
          row.className = 'dw-event';
          const time = document.createElement('time');
          time.textContent = hhmmss(e.at);
          const span = document.createElement('span');
          span.textContent = e.text;
          row.append(time, span);
          return row;
        }));
      }
    }

    // 场景资产
    const sceneSig = scene ? JSON.stringify(scene) : 'null';
    if (sceneSig !== lastSceneSig) {
      lastSceneSig = sceneSig;
      const host = get('dw-scene');
      if (host) {
        if (!scene) host.innerHTML = '<div class="dw-empty">场景统计不可用。</div>';
        else {
          const cells: [string, string][] = [
            ['场景实例', String(scene.instanceCount)],
            ['源对象', String(scene.sourceObjects)],
            ['模型总数', String(scene.modelCount)],
            ['已导出', String(scene.exportedModels)],
            ['三角形', Number(scene.triangles).toLocaleString()],
            ['资产体积', (scene.bytes / 1048576).toFixed(1) + ' MB'],
            ['迁移差异', String(scene.differences)],
            ['单位 / 上轴', `${scene.units} / ${scene.upAxis}`],
          ];
          const grid = document.createElement('div');
          grid.className = 'dw-scene-grid';
          grid.replaceChildren(...cells.map(([label, value]) => {
            const cell = document.createElement('div');
            cell.className = 'dw-scene-cell';
            const b = document.createElement('b');
            b.textContent = value;
            const span = document.createElement('span');
            span.textContent = label;
            cell.append(b, span);
            return cell;
          }));
          host.replaceChildren(grid);
        }
      }
    }
  }

  // ── 场景主导变体（惰性建场 / 切换即销毁）────────────────────────────────────
  // 复用与 overview/walk 完全相同的共享渲染模块（fidelity / live / cargo / rig-appliers），
  // 不复制渲染口径、不改后端；默认纯 2D 路径与此完全独立，切换只增减这个 WebGL 实例。
  let sharedSource: TwinSource | null = null;
  type DwInstance = { id: string; name: string; type: string; packageId: string; modelKey?: string; hidden?: boolean };
  type DwManifest = { units: string; upAxis: string; camera: { position: [number, number, number]; target: [number, number, number] }; instances: DwInstance[]; factory: { file: string } };

  function disposeObject(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    scene.traverse(node => {
      const mesh = node as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = (mesh as any).material;
      if (Array.isArray(mat)) for (const m of mat) m?.dispose?.();
      else mat?.dispose?.();
    });
    renderer.dispose();
    renderer.forceContextLoss?.();
  }

  async function buildScene(host: HTMLElement): Promise<{ dispose(): void }> {
    const manifestRes = await fetch(new URL('data/manifest.json', document.baseURI));
    if (!manifestRes.ok) throw new Error(`manifest.json HTTP ${manifestRes.status}`);
    const manifest = await manifestRes.json() as DwManifest;
    if (manifest.units !== 'metre' || manifest.upAxis !== 'Y') throw new Error('manifest 不符合 metre / Y 迁移 schema');
    const instances = new Map<string, DwInstance>();
    for (const item of manifest.instances) instances.set(String(item.id), item);
    let drive: DriveContract | null = null;
    try { drive = await loadDriveContract(document.baseURI); } catch (error) { console.warn('[dt-datawall] 驱动契约读取失败', error); }
    let catalogPackages: CatalogPackage[] = [];
    try {
      const catalogRes = await fetch(new URL('source/catalog.json', document.baseURI));
      if (catalogRes.ok) catalogPackages = normalizeCatalog(await catalogRes.json());
    } catch (error) { console.warn('[dt-datawall] 零件包 catalog 读取失败', error); }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.setAttribute('aria-label', '数据大屏场景主导三维视图');
    host.prepend(renderer.domElement);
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

    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(new URL(manifest.factory.file, document.baseURI).href);
    const model = gltf.scene;
    enableShadows(model);
    dressMetals(model);
    dressGlassByName(model);
    const roots = new Map<string, THREE.Object3D>();
    model.traverse(node => {
      const partId = node.userData.partId === undefined ? undefined : String(node.userData.partId);
      const id = partId ?? node.name;
      const source = instances.get(id);
      if (!source) return;
      if (partId !== undefined) { node.userData.dtInstanceId = id; if (!roots.has(id)) roots.set(id, node); }
      if (isDynamicCargoPackage(source.packageId)) { node.userData.dynamicCargo = true; node.visible = false; }
      else if (source.hidden) node.visible = false;
      if (node instanceof THREE.Mesh && !roots.has(id)) roots.set(id, node);
    });
    scene.add(model);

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
    // 传感器激光束：数据大屏的车间视口同样要看得见权威光束（beams.ts）。
    const beams = createSensorBeams({
      scene,
      getRoots: () => roots,
      getCatalog: () => catalogPackages,
      instances: Array.from(instances.values()) as { id: string; packageId?: string | null; params?: Record<string, unknown> }[],
      onRender: () => {},
    });
    beams.bind();

    // 相机：原视角用导出基线，全景按可见包围盒适配。
    function baseline() {
      const saved = manifest.camera;
      camera.position.fromArray(saved.position);
      controls.target.fromArray(saved.target);
      camera.updateProjectionMatrix();
      controls.update();
    }
    function frameAll() {
      model!.updateWorldMatrix(true, true);
      const box = new THREE.Box3();
      model!.traverseVisible(node => {
        if (!(node instanceof THREE.Mesh)) return;
        if (node instanceof THREE.InstancedMesh) {
          node.computeBoundingBox();
          if (node.boundingBox) box.union(node.boundingBox.clone().applyMatrix4(node.matrixWorld));
        } else {
          if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
          if (node.geometry.boundingBox) box.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
        }
      });
      if (box.isEmpty()) { baseline(); return; }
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
    }

    const resize = new ResizeObserver(() => {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    resize.observe(host);

    let latestFrame: any = null, latestPose: any = null, lastPoseAt = 0;
    let lastPoseSimTime: number | null = null;
    let lastRawSimTime: number | null = null, lastCycleId: number | null = null;
    const offFrame = sharedSource?.subscribe(frame => {
      if (!frame || frame.schema !== 'digital-twin/sim-frame@1') return;
      latestFrame = frame;
      // 位姿通道活着时，整机摆位只由插值路径写；4 Hz 帧的旧 basePoses 与 30 Hz 插值抢同一节点。
      const poseStale = Date.now() - lastPoseAt > 500;
      if (poseStale) { live.apply(frame); beams.update(frame); markShadow(frame.tick); }
      const simTime = Number(frame.raw?.simTime);
      const delta = lastRawSimTime !== null && lastCycleId === frame.cycleId ? Math.max(0, simTime - lastRawSimTime) : 0;
      if (frame.raw && Number.isFinite(simTime)) lastRawSimTime = simTime;
      lastCycleId = frame.cycleId ?? null;
      if (frame.raw) rig.apply(frame.raw, delta, { basePoses: poseStale });
      if (frame.raw && poseStale) rig.advance(delta);
    });
    // 场景主导变体同样走位姿播放器：两个权威包之间按仿真钟取呈现时刻（sim/pose-player.ts）。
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
    const offPose = sharedSource?.subscribePose?.(pose => {
      // 断流恢复：丢弃缓冲里的旧包，避免把货物拉回旧位置（残影）。
      if (Date.now() - lastPoseAt > 500) posePlayer.reset();
      posePlayer.push(pose);
    });

    let raf = 0, last = performance.now();
    function loop(now: number) {
      raf = requestAnimationFrame(loop);
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      controls.update();
      const frame = latestPose && Date.now() - lastPoseAt < 500 ? latestPose : latestFrame;
      if (frame) cargo.update(frame, dt);
      renderer.render(scene, camera);
    }
    // 初始用导出基线视角（与 overview 一致，落在车间内部而非建筑外壳全景）；"全景"按钮再适配整体包围盒。
    baseline();
    raf = requestAnimationFrame(loop);

    const overviewBtn = get('dw-scene-overview');
    const resetBtn = get('dw-scene-reset');
    overviewBtn?.addEventListener('click', frameAll);
    resetBtn?.addEventListener('click', baseline);

    return {
      dispose() {
        cancelAnimationFrame(raf);
        posePlayer.dispose();
        offFrame?.(); offPose?.();
        resize.disconnect();
        overviewBtn?.removeEventListener('click', frameAll);
        resetBtn?.removeEventListener('click', baseline);
        controls.dispose();
        scene.remove(model);
        disposeObject(scene, renderer);
        renderer.domElement.remove();
      },
    };
  }

  let sceneCtl: { dispose(): void } | null = null;
  let sceneBuilding = false;
  async function setSceneLed(on: boolean) {
    const host = get('dw-scene');
    const btn = get('dw-scene-toggle');
    if (!host || !btn) return;
    if (on) {
      if (sceneCtl || sceneBuilding) return;
      sceneBuilding = true;
      btn.setAttribute('aria-pressed', 'true');
      btn.textContent = '返回纯 2D 墙';
      host.hidden = false;
      wall.classList.add('dw-scene-led');
      try { sceneCtl = await buildScene(host); }
      catch (error) {
        host.hidden = true; wall.classList.remove('dw-scene-led');
        btn.setAttribute('aria-pressed', 'false'); btn.textContent = '场景主导';
        const lbl = get('dw-scene-label');
        if (lbl) lbl.textContent = '三维场景加载失败：' + (error instanceof Error ? error.message : String(error));
      } finally { sceneBuilding = false; }
    } else {
      sceneCtl?.dispose(); sceneCtl = null;
      host.hidden = true; wall.classList.remove('dw-scene-led');
      btn.setAttribute('aria-pressed', 'false'); btn.textContent = '场景主导';
    }
  }
  get('dw-scene-toggle')?.addEventListener('click', () => {
    const btn = get('dw-scene-toggle');
    setSceneLed(btn?.getAttribute('aria-pressed') !== 'true');
  });

  const boot = await bootstrapSource(document.baseURI);
  sharedSource = boot.source;
  shell.setSource({ kind: boot.kind, detail: boot.detail });
  const foot = get('dw-foot');
  if (foot) foot.textContent = `数据源：独立忠实运行时 · ${boot.detail}`;
  boot.source.subscribe(render);
  boot.source.subscribeStatus(status => {
    shell.setSource({ kind: pillKind(boot.authRequired, status.state), detail: status.detail });
    if (foot) {
      foot.textContent = `数据质量 ${status.state} · ${status.detail} · 现场 PLC 未接入，旧帧不冒充实时`;
      foot.dataset.quality = status.state;
    }
  });
  boot.source.start();
}