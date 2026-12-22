// 视图 3：设备管控 SCADA 台 —— 自主设计的工业管控界面（非 引擎 编辑器 UI）。
// 设备矩阵（左）· 设备详情/关节监视/忠实指令（中）· 告警 + 全局 PLC 标签（右）· 全局控制条（顶）。
// 数据全部来自聚合帧 + 真实驱动契约：关节只读监视（忠实驱动由 引擎 PLC 程序 + behavior 决定，
// 不支持手动关节覆盖），手动动作只走真实运行时钩子 use / tag overlay / pause / resume / step / reset。
import { bootstrapSource, pillKind } from '../sim/source-bootstrap.js';
import { loadDriveContract, jointAxisLabel, jointRangeLabel, paramEntries, type DriveContract, type DriveDevice, type DriveInstance } from '../drive-contract.js';
import type { Shell } from '../ui/shell.js';
import type { TwinSource, TwinCommand } from '../sim/twin-source.js';
import { createProtocolPanel } from './protocol-panel.js';
import { createAuditPanel } from './audit-panel.js';
import { resetAndStartLine, startLine, stopLine } from './line-control.js';

const SKELETON = `
<div class="ctl-top">
  <h2>设备管控 · SCADA</h2>
  <div class="ctl-cmd" id="ctl-global">
    <button type="button" data-cmd="line-start">启动线体</button>
    <button type="button" data-cmd="line-stop" class="danger">停止线体</button>
    <button type="button" data-cmd="pause">暂停</button>
    <button type="button" data-cmd="resume">继续</button>
    <button type="button" data-cmd="step">单步 0.5s</button>
    <button type="button" data-cmd="auto-on">自动开</button>
    <button type="button" data-cmd="auto-off">自动关</button>
    <button type="button" data-cmd="reset" class="danger">复位</button>
  </div>
  <div class="ctl-kpis">
    <div class="ctl-kpi"><b id="ctl-k-devices">—</b><span>设备</span></div>
    <div class="ctl-kpi run"><b id="ctl-k-busy">0</b><span>活动</span></div>
    <div class="ctl-kpi"><b id="ctl-k-util">0</b><span>当帧活动%</span></div>
    <div class="ctl-kpi"><b id="ctl-k-tags">0</b><span>标签</span></div>
    <div class="ctl-kpi warn"><b id="ctl-k-alarm">0</b><span>告警</span></div>
    <div class="ctl-kpi"><b id="ctl-k-clock">0</b><span>仿真s</span></div>
  </div>
</div>
<div class="ctl-lease">
  <span class="ctl-lease-state" id="ctl-lease-state">控制权：读取中</span>
  <input id="ctl-lease-reason" type="text" maxlength="120" placeholder="接管原因（必填）" autocomplete="off" spellcheck="false" hidden>
  <button type="button" id="ctl-lease-takeover" hidden>接管</button>
  <button type="button" id="ctl-lease-release" hidden>释放</button>
</div>
<div class="ctl-body">
  <div class="ctl-col">
    <div class="ctl-col-head"><h3>设备矩阵</h3><small id="ctl-fleet-count">—</small></div>
    <label class="ctl-search"><span>⌕</span><input id="ctl-search" type="search" placeholder="搜索设备 / 包编号 / 实例" autocomplete="off"></label>
    <div class="ctl-fleet" id="ctl-fleet"></div>
  </div>
  <div class="ctl-col">
    <div class="ctl-col-head"><h3 id="ctl-detail-title">设备详情</h3><small id="ctl-detail-sub">未选择</small></div>
    <div class="ctl-tabs">
      <button type="button" id="ctl-tab-detail" class="on">设备详情</button>
      <button type="button" id="ctl-tab-proto">协议绑定 / 现场地址表</button>
      <button type="button" id="ctl-tab-audit">操作审计</button>
    </div>
    <div class="ctl-detail" id="ctl-detail"><div class="ctl-detail-empty">从左侧设备矩阵选择一台设备<br>查看关节监视、灯、上报值、实例参数与忠实指令</div></div>
    <div class="ctl-detail" id="ctl-proto" hidden></div>
    <div class="ctl-detail ctl-ops" id="ctl-ops" hidden></div>
  </div>
  <div class="ctl-col">
    <div class="ctl-col-head"><h3>告警</h3><small id="ctl-alarm-count">0</small></div>
    <div class="ctl-alarm-duty">
      <label for="ctl-alarm-owner">值班员</label>
      <input id="ctl-alarm-owner" type="text" maxlength="64" placeholder="确认需署名" autocomplete="off" spellcheck="false">
      <button type="button" id="ctl-alarm-audit-toggle" class="text-button" aria-expanded="false">审计</button>
    </div>
    <div class="ctl-side ctl-alarm-side" id="ctl-alarms"></div>
    <div class="ctl-side ctl-audit-side" id="ctl-alarm-audit" hidden></div>
    <div class="ctl-col-head" style="border-top:1px solid var(--cc-line)"><h3>PLC 标签（全局）</h3><small id="ctl-tag-count">0</small></div>
    <div class="ctl-side" id="ctl-tags"></div>
  </div>
</div>
`;

interface FleetEntry { button: HTMLButtonElement; led: HTMLElement; phase: HTMLElement; name: string; probe: string; }
interface JointRef { value: HTMLOutputElement; bar: HTMLElement; fill: HTMLElement; min: number; max: number; }
interface DetailRefs {
  instanceId: string;
  badges: HTMLElement;
  joints: Map<string, JointRef>;
  surface: HTMLElement;
  lampsBody: HTMLElement;
  reportsBody: HTMLElement;
  usedCount: HTMLElement;
}

export async function mountControl(shell: Shell) {
  const root = document.getElementById('control-root');
  if (!root) throw new Error('缺少 #control-root');
  root.innerHTML = SKELETON;
  const get = (id: string) => document.getElementById(id)!;
  const setText = (id: string, text: string) => { const n = document.getElementById(id); if (n) n.textContent = text; };

  let source: TwinSource | null = null;
  let drive: DriveContract | null = null;
  const contractByInstance = new Map<string, { device: DriveDevice; instance: DriveInstance }>();
  let selectedId = '';
  let detail: DetailRefs | null = null;
  const useCounts = new Map<string, number>();
  let fleetSig: string | null = null;
  const fleet = new Map<string, FleetEntry>();
  // 空列表的签名就是空串：用 null 起头，否则首帧被当成「没变化」跳过，空态面板永远是空白。
  let lastAlarmSig: string | null = null, lastTagSig: string | null = null, lastLampSig: string | null = null, lastReportSig: string | null = null;
  let feedbackTimer = 0;

  // 契约：实例参数 / 形状关节标记 / 包围盒（帧里没有这些静态元数据）。
  try {
    drive = await loadDriveContract(document.baseURI);
    for (const device of drive.devices) {
      for (const instance of device.inScene.instances) contractByInstance.set(instance.id, { device, instance });
    }
  } catch (error) {
    console.warn('[dt-control] 驱动契约读取失败（参数/包围盒将不可用）', error);
  }

  async function command(body: TwinCommand, note?: string) {
    if (!source) return;
    try {
      const result = await source.command(body);
      flash(result.ok ? (note || result.message) : `指令被拒绝：${result.message}`, !result.ok);
    } catch (error) {
      flash(`指令失败：${error instanceof Error ? error.message : String(error)}`, true);
    }
  }
  function flash(text: string, bad = false) {
    const sub = get('ctl-detail-sub');
    sub.textContent = text;
    sub.style.color = bad ? '#ffb0a4' : '#7fe9bd';
    window.clearTimeout(feedbackTimer);
    feedbackTimer = window.setTimeout(() => { sub.style.color = ''; sub.textContent = selectedId ? (contractByInstance.get(selectedId)?.instance.name || selectedId) : '未选择'; }, 2600);
  }

  // 协议绑定 / 现场地址表 + 操作审计：中栏三个页签共用一套互斥显隐。
  const protoPanel = createProtocolPanel(get('ctl-proto'), flash);
  const auditPanel = createAuditPanel(get('ctl-ops'));
  const tabDetail = get('ctl-tab-detail');
  const tabProto = get('ctl-tab-proto');
  const tabAudit = get('ctl-tab-audit');
  type TabId = 'detail' | 'proto' | 'audit';
  const TAB_TITLE: Record<TabId, string> = { detail: '设备详情', proto: '协议绑定 / 现场地址表', audit: '操作审计' };
  function setTab(tab: TabId) {
    tabDetail.classList.toggle('on', tab === 'detail');
    tabProto.classList.toggle('on', tab === 'proto');
    tabAudit.classList.toggle('on', tab === 'audit');
    get('ctl-detail').hidden = tab !== 'detail';
    get('ctl-ops').hidden = tab !== 'audit';
    get('ctl-detail-title').textContent = TAB_TITLE[tab];
    protoPanel.setVisible(tab === 'proto');
    auditPanel.setVisible(tab === 'audit');
  }
  tabDetail.addEventListener('click', () => setTab('detail'));
  tabProto.addEventListener('click', () => setTab('proto'));
  tabAudit.addEventListener('click', () => setTab('audit'));

  // 全局控制条
  get('ctl-global').addEventListener('click', async event => {
    const target = (event.target as HTMLElement).closest('button') as HTMLButtonElement | null;
    const cmd = target?.dataset.cmd;
    if (!cmd) return;
    // 启停/复位是走线动作：控制字要穿协议环，且是多步时序（Stop/Guard 置位 → Start 脉冲），
    // 必须等结果再反馈，不能 fire-and-forget。复位后也要重放启动时序，否则重建的运行时不带运行锁存。
    if (cmd === 'line-start' || cmd === 'line-stop' || cmd === 'reset') {
      if (!source) { flash('仿真连接未就绪，无法下发控制字', true); return; }
      const send = (body: TwinCommand) => source!.command(body);
      target.setAttribute('disabled', 'true');
      try {
        const result = cmd === 'line-start' ? await startLine(send)
          : cmd === 'line-stop' ? await stopLine(send)
            : await resetAndStartLine(send);
        flash(result.message, !result.ok);
      } catch (error) {
        flash(`控制字下发失败：${error instanceof Error ? error.message : String(error)}`, true);
      } finally {
        target.removeAttribute('disabled');
      }
      return;
    }
    if (cmd === 'auto-on') void command({ kind: 'auto', on: true });
    else if (cmd === 'auto-off') void command({ kind: 'auto', on: false });
    else if (cmd === 'step') void command({ kind: 'step', seconds: 0.5 });
    else void command({ kind: cmd });
  });

  // ── 设备矩阵 ──────────────────────────────────────────────────────────────
  function buildFleet(frame: any) {
    const host = get('ctl-fleet');
    host.replaceChildren();
    fleet.clear();
    const families: any[] = frame.catalog.families;
    for (const family of families) {
      if (!family.devices.length) continue;
      const head = document.createElement('div');
      head.className = 'ctl-group';
      head.textContent = `${family.label} · ${family.devices.length}`;
      host.append(head);
      for (const item of family.devices) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ctl-dev';
        button.dataset.instanceId = item.instanceId;
        const led = document.createElement('span');
        led.className = 'ctl-led idle';
        const txt = document.createElement('span');
        txt.className = 'ctl-dev-txt';
        const strong = document.createElement('strong');
        strong.textContent = item.name;
        const small = document.createElement('small');
        small.textContent = `${item.packageId} · ${item.instanceId}`;
        txt.append(strong, small);
        const phase = document.createElement('span');
        phase.className = 'ctl-dev-phase';
        phase.textContent = item.phaseLabel;
        button.append(led, txt, phase);
        button.addEventListener('click', () => selectDevice(item.instanceId, frame));
        host.append(button);
        fleet.set(item.instanceId, { button, led, phase, name: item.name, probe: `${item.name} ${item.packageId} ${item.instanceId} ${item.deviceKey}`.toLowerCase() });
      }
    }
    applySearch();
  }
  function updateFleet(frame: any) {
    const byId = new Map<string, any>();
    for (const state of frame.catalog.states) for (const d of state.devices) byId.set(d.instanceId, d);
    for (const [id, entry] of fleet) {
      const item = byId.get(id);
      if (!item) continue;
      entry.led.className = 'ctl-led ' + item.state;
      entry.phase.textContent = item.phaseLabel;
      entry.button.classList.toggle('active', id === selectedId);
    }
  }
  function applySearch() {
    const query = (get('ctl-search') as HTMLInputElement).value.trim().toLowerCase();
    let shown = 0;
    for (const entry of fleet.values()) {
      const match = !query || entry.probe.includes(query);
      entry.button.style.display = match ? '' : 'none';
      if (match) shown++;
    }
    // 隐藏空族标题
    const host = get('ctl-fleet');
    let groupVisible = false;
    for (const child of Array.from(host.children)) {
      if (child.classList.contains('ctl-group')) {
        (child as HTMLElement).style.display = groupVisible ? '' : 'none';
        groupVisible = false;
      } else if ((child as HTMLElement).style.display !== 'none') groupVisible = true;
    }
    setText('ctl-fleet-count', `${shown} / ${fleet.size}`);
  }
  get('ctl-search').addEventListener('input', applySearch);

  // ── 设备详情 ──────────────────────────────────────────────────────────────
  function selectDevice(instanceId: string, frame: any) {
    selectedId = instanceId;
    lastLampSig = null; lastReportSig = null;
    const state = frame.state.devices.find((d: any) => d.instanceId === instanceId);
    const contract = contractByInstance.get(instanceId);
    const host = get('ctl-detail');
    host.replaceChildren();
    get('ctl-detail-title').textContent = state?.name || contract?.instance.name || instanceId;
    get('ctl-detail-sub').textContent = instanceId;

    const refs: DetailRefs = { instanceId, badges: document.createElement('div'), joints: new Map(), surface: document.createElement('div'), lampsBody: document.createElement('tbody'), reportsBody: document.createElement('tbody'), usedCount: document.createElement('span') };
    detail = refs;

    // 头部徽章
    const dhead = document.createElement('div');
    dhead.className = 'ctl-dhead';
    const left = document.createElement('div');
    const h2 = document.createElement('h2');
    h2.textContent = state?.name || instanceId;
    refs.badges.className = 'ctl-tags-row';
    left.append(h2, refs.badges);
    dhead.append(left);
    host.append(dhead);

    // 关节监视（只读）
    const jointSection = document.createElement('div');
    jointSection.className = 'ctl-section';
    const jh = document.createElement('h4');
    jh.append(document.createTextNode('关节监视 '));
    const jsmall = document.createElement('small');
    jsmall.textContent = '只读 · 忠实驱动由 PLC 程序决定';
    jh.append(jsmall);
    jointSection.append(jh);
    const joints: any[] = state?.joints || [];
    for (const joint of joints) {
      const row = document.createElement('div');
      row.className = 'ctl-joint';
      const head = document.createElement('div');
      head.className = 'ctl-joint-head';
      const strong = document.createElement('strong');
      strong.textContent = `${joint.name} → ${joint.link}`;
      const value = document.createElement('output');
      value.textContent = '0';
      head.append(strong, value);
      const bar = document.createElement('div');
      bar.className = 'ctl-jbar';
      const fill = document.createElement('i');
      bar.append(fill);
      const meta = document.createElement('div');
      meta.className = 'ctl-joint-meta';
      const cosmetic = contract?.device.joints.find(j => j.name === joint.name)?.cosmetic;
      meta.textContent = `${joint.type} · 轴 ${jointAxisLabel(joint.axis)} · 限位 ${jointRangeLabel(joint)}${cosmetic ? ' · 形状关节' : ''}`;
      row.append(head, bar, meta);
      jointSection.append(row);
      refs.joints.set(joint.name, { value, bar, fill, min: joint.min, max: joint.max });
    }
    if (!joints.length) {
      const empty = document.createElement('div');
      empty.className = 'ctl-empty';
      empty.textContent = '该设备在契约中没有关节。';
      jointSection.append(empty);
    }
    host.append(jointSection);

    // 忠实指令
    const cmdSection = document.createElement('div');
    cmdSection.className = 'ctl-section';
    const ch = document.createElement('h4');
    ch.textContent = '忠实指令';
    cmdSection.append(ch);
    const cmds = document.createElement('div');
    cmds.className = 'ctl-cmds';
    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.textContent = '手动动作（Use）';
    useBtn.addEventListener('click', async () => {
      if (!source) return;
      try {
        const result = await source.command({ kind: 'use', instanceId });
        if (result.ok) {
          useCounts.set(instanceId, (useCounts.get(instanceId) ?? 0) + 1);
          if (detail?.instanceId === instanceId) refs.usedCount.textContent = String(useCounts.get(instanceId));
          flash(`已下发 Use → ${instanceId}（真实 usePart）`);
        } else flash(`指令被拒绝：${result.message}`, true);
      } catch (error) {
        flash(`指令失败：${error instanceof Error ? error.message : String(error)}`, true);
      }
    });
    cmds.append(useBtn);
    cmdSection.append(cmds);
    const used = document.createElement('div');
    used.className = 'ctl-note';
    used.append(document.createTextNode('本管控台已下发 Use：'));
    refs.usedCount.textContent = String(useCounts.get(instanceId) ?? 0);
    used.append(refs.usedCount, document.createTextNode(' 次。Use 触发真实运行时 usePart；关节轨迹仍由 PLC 程序 + behavior 决定。'));
    cmdSection.append(used);

    // 标签覆盖写入
    const tagWrite = document.createElement('div');
    tagWrite.className = 'ctl-tagwrite';
    const tagInput = document.createElement('input');
    tagInput.className = 'tag-name';
    tagInput.placeholder = '标签名（如 conv_run）';
    const valInput = document.createElement('input');
    valInput.className = 'tag-val';
    valInput.placeholder = '值';
    const typeSel = document.createElement('select');
    for (const t of ['number', 'boolean']) { const o = document.createElement('option'); o.value = t; o.textContent = t; typeSel.append(o); }
    const writeBtn = document.createElement('button');
    writeBtn.type = 'button';
    writeBtn.textContent = '写入 overlay';
    writeBtn.addEventListener('click', () => {
      const tag = tagInput.value.trim();
      if (!tag) { flash('请填写标签名', true); return; }
      const raw = valInput.value.trim();
      let value: number | boolean;
      if (typeSel.value === 'boolean') value = raw === 'true' || raw === '1';
      else { value = Number(raw); if (!Number.isFinite(value)) { flash('数值无效', true); return; } }
      void command({ kind: 'tag', tag, value, writer: 'manual' }, `已写入 ${tag} = ${String(value)}（真实 overlay → PLC）`);
    });
    tagWrite.append(tagInput, valInput, typeSel, writeBtn);
    cmdSection.append(tagWrite);
    const tagNote = document.createElement('div');
    tagNote.className = 'ctl-note';
    tagNote.textContent = '标签覆盖与 引擎 测试输入同一机制（持久 overlay，PLC 下一步读到）。禁止猜测现场协议地址：此处仅写仿真世界标签，真实协议绑定需现场地址表且尚未验证。';
    cmdSection.append(tagNote);
    host.append(cmdSection);

    // 输送面
    const surfSection = document.createElement('div');
    surfSection.className = 'ctl-section';
    const sh = document.createElement('h4');
    sh.textContent = '输送面';
    refs.surface.className = 'ctl-empty';
    surfSection.append(sh, refs.surface);
    host.append(surfSection);

    // 灯
    host.append(tableSection('指示灯', refs.lampsBody, ['灯', '值']));
    // 上报值
    host.append(tableSection('上报 / 显示值', refs.reportsBody, ['键', '值']));

    // 实例参数（契约）
    if (contract) {
      const params = paramEntries(contract.instance.params);
      if (params.length) {
        const body = document.createElement('tbody');
        for (const [k, v] of params) {
          const tr = document.createElement('tr');
          const td1 = document.createElement('td'); td1.textContent = k;
          const td2 = document.createElement('td'); td2.textContent = v;
          tr.append(td1, td2); body.append(tr);
        }
        host.append(tableSection('实例参数（PLC 标签来源）', body, ['参数', '值']));
      }
      const boundsBody = document.createElement('tbody');
      for (const [label, vec] of [['包围盒 min', contract.device.bounds.min], ['包围盒 max', contract.device.bounds.max]] as [string, number[]][]) {
        const tr = document.createElement('tr');
        const td1 = document.createElement('td'); td1.textContent = label;
        const td2 = document.createElement('td'); td2.textContent = vec.map(v => v.toFixed(4)).join(', ');
        tr.append(td1, td2); boundsBody.append(tr);
      }
      host.append(tableSection(`几何 · ${contract.device.triangles.toLocaleString()} 三角形`, boundsBody, ['项', '值']));
    }

    updateDetail(frame);
    updateFleet(frame);
  }
  function tableSection(title: string, body: HTMLElement, heads: string[]): HTMLElement {
    const section = document.createElement('div');
    section.className = 'ctl-section';
    const h = document.createElement('h4');
    h.textContent = title;
    const table = document.createElement('table');
    table.className = 'ctl-table';
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    for (const head of heads) { const th = document.createElement('th'); th.textContent = head; tr.append(th); }
    thead.append(tr);
    table.append(thead, body);
    section.append(h, table);
    return section;
  }
  function updateDetail(frame: any) {
    if (!detail) return;
    const state = frame.state.devices.find((d: any) => d.instanceId === detail!.instanceId);
    if (!state) return;
    const contract = contractByInstance.get(detail.instanceId);
    // 徽章
    const family = frame.catalog.families.find((f: any) => f.devices.some((d: any) => d.instanceId === detail!.instanceId));
    const zone = frame.catalog.zones.find((z: any) => z.devices.some((d: any) => d.instanceId === detail!.instanceId));
    const catalogItem = frame.catalog.states.flatMap((s: any) => s.devices).find((d: any) => d.instanceId === detail!.instanceId);
    const badges: [string, string][] = [];
    if (family) badges.push([family.label, '']);
    if (zone) badges.push([zone.label, '']);
    if (catalogItem) badges.push([catalogItem.phaseLabel, catalogItem.state]);
    badges.push([`${state.joints.length} 关节`, '']);
    detail.badges.replaceChildren(...badges.map(([label, cls]) => {
      const b = document.createElement('span');
      b.className = 'ctl-badge' + (cls ? ' ' + cls : '');
      b.textContent = label;
      return b;
    }));
    // 关节
    for (const joint of state.joints) {
      const ref = detail.joints.get(joint.name);
      if (!ref) continue;
      // 未上报 = 运行时还没步进过这个设备（如刚起服/刚复位），此时的 0 是占位不是读数。
      ref.value.textContent = joint.reported === false ? '未上报' : Number(joint.value).toFixed(3);
      ref.value.classList.toggle('limit', joint.atLimit === true);
      const span = ref.max - ref.min;
      const pct = joint.reported === false ? 0 : span > 0 ? Math.max(0, Math.min(1, (joint.value - ref.min) / span)) : (joint.value !== 0 ? 1 : 0);
      ref.fill.style.transform = `scaleX(${pct.toFixed(4)})`;
      ref.bar.classList.toggle('limit', joint.atLimit === true);
    }
    // 输送面
    const surf = state.surface || { mode: 'stopped', speed: 0 };
    detail.surface.textContent = `模式 ${surf.mode} · 速度 ${Number(surf.speed).toFixed(3)} m/s${contract?.instance.params?.speed !== undefined ? ` · 设定 ${contract.instance.params.speed}` : ''}`;
    // 灯
    const lampSig = JSON.stringify(state.lamps || {});
    if (lampSig !== lastLampSig) {
      lastLampSig = lampSig;
      const entries = Object.entries(state.lamps || {});
      detail.lampsBody.replaceChildren(...(entries.length ? entries.map(([k, v]) => kvRow(k, String(v))) : [emptyRow('无指示灯')]));
    }
    // 上报值
    const reportSig = JSON.stringify(state.reports || {});
    if (reportSig !== lastReportSig) {
      lastReportSig = reportSig;
      const entries = Object.entries(state.reports || {});
      detail.reportsBody.replaceChildren(...(entries.length ? entries.map(([k, v]) => kvRow(k, String(v))) : [emptyRow('无上报值')]));
    }
  }
  function kvRow(k: string, v: string): HTMLTableRowElement {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td'); td1.textContent = k;
    const td2 = document.createElement('td'); td2.textContent = v;
    tr.append(td1, td2);
    return tr;
  }
  function emptyRow(text: string): HTMLTableRowElement {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 2;
    td.textContent = text;
    td.style.color = '#6f8aa5';
    tr.append(td);
    return tr;
  }

  // ── 右栏：告警（含确认）+ 全局标签 ─────────────────────────────────────────
  const OWNER_KEY = 'dt.alarmOwner';
  const ownerInput = get('ctl-alarm-owner') as HTMLInputElement;
  const auditHost = get('ctl-alarm-audit');
  const auditToggle = get('ctl-alarm-audit-toggle') as HTMLButtonElement;
  try { ownerInput.value = localStorage.getItem(OWNER_KEY) ?? ''; } catch { /* 隐私模式忽略 */ }
  ownerInput.addEventListener('change', () => {
    try { localStorage.setItem(OWNER_KEY, ownerInput.value.trim().slice(0, 64)); } catch { /* 忽略 */ }
  });
  let lastAuditSig: string | null = null;
  let lastAlarmDoc: any = null;
  const AUDIT_LABEL: Record<string, string> = { raise: '新增', rearm: '重武装', ack: '确认', unack: '撤销', clear: '消失', reject: '拒绝' };

  function renderAudit(doc: any) {
    const audit: any[] = doc.audit || [];
    auditToggle.textContent = `审计 ${audit.length}`;
    if (auditHost.hidden) return;
    const sig = audit.map(item => `${item.action}:${item.id}:${item.at}`).join('|');
    if (sig === lastAuditSig) return;
    lastAuditSig = sig;
    if (!audit.length) { auditHost.innerHTML = '<div class="ctl-empty">尚无告警动作。</div>'; return; }
    auditHost.replaceChildren(...audit.map(item => {
      const row = document.createElement('div');
      row.className = 'ctl-audit-row';
      const action = document.createElement('b');
      action.dataset.action = item.action;
      action.textContent = AUDIT_LABEL[item.action] ?? item.action;
      const text = document.createElement('span');
      text.textContent = `${item.owner ? item.owner + ' · ' : ''}${item.code} · ${item.note}`;
      row.append(action, text);
      return row;
    }));
  }

  async function ackAlarm(alarm: any, kind: 'ack' | 'unack', button: HTMLButtonElement) {
    const owner = ownerInput.value.trim();
    if (!owner) {
      flash('确认必须署名：先在告警栏上方填写值班员。', true);
      ownerInput.focus();
      return;
    }
    if (!source) { flash('数据源未就绪，未发送确认。', true); return; }
    const label = button.textContent;
    button.disabled = true;
    button.textContent = '提交中';
    try {
      const result = await source.ack(kind, { id: alarm.id, owner });
      flash(result.message, !result.ok);
    } catch (error) {
      flash(`确认失败：${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  // ── 控制权租约：谁在开设备、还剩多久、交接班怎么接 ────────────────────────
  const leaseReason = get('ctl-lease-reason') as HTMLInputElement;
  const leaseTakeover = get('ctl-lease-takeover') as HTMLButtonElement;
  const leaseRelease = get('ctl-lease-release') as HTMLButtonElement;

  async function leaseAction(action: 'takeover' | 'release') {
    if (!source) { flash('数据源未就绪，未发送租约请求。', true); return; }
    const reason = leaseReason.value.trim();
    if (action === 'takeover' && !reason) { flash('接管必须写明原因：交接班要知道是谁接的手。', true); leaseReason.focus(); return; }
    leaseTakeover.disabled = true;
    leaseRelease.disabled = true;
    try {
      const result = await source.lease(action, { reason });
      flash(result.message, !result.ok);
      if (result.ok) leaseReason.value = '';
    } catch (error) {
      flash(`租约操作失败：${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      leaseTakeover.disabled = false;
      leaseRelease.disabled = false;
    }
  }
  leaseTakeover?.addEventListener('click', () => void leaseAction('takeover'));
  leaseRelease?.addEventListener('click', () => void leaseAction('release'));

  function renderLease(frame: any) {
    const control = frame.state?.control ?? null;
    const ttl = Number(frame.state?.leaseTtlMs ?? 0);
    const mine = Boolean(control && source && control.clientId === source.clientId);
    const other = Boolean(control) && !mine;
    if (!control) setText('ctl-lease-state', ttl ? `控制权：空闲 · 租约 ${Math.round(ttl / 1000)}s` : '控制权：空闲');
    else {
      const remain = Math.max(0, Math.round(Number(control.expiresInMs ?? 0) / 1000));
      setText('ctl-lease-state', `${mine ? '控制权：本机' : `控制权：${control.clientId}`} · 剩余 ${remain}s${mine ? ' · 心跳自动续期' : ''}`);
    }
    // 剩余时间只认服务端随帧下发的值，本地不做倒计时插值：帧断了这里就停在最后一次读数，不编出一个还在走的钟。
    get('ctl-lease-state').className = 'ctl-lease-state' + (mine ? ' mine' : other ? ' other' : '');
    leaseReason.hidden = !other;
    leaseTakeover.hidden = !other;
    leaseRelease.hidden = !mine;
  }

  function renderAlarms(frame: any) {
    const alarms: any[] = frame.alarms.alarms || [];
    const counts = frame.alarms.counts;
    lastAlarmDoc = frame.alarms;
    setText('ctl-alarm-count', `${counts.critical + counts.warning + counts.info}${counts.unacked !== undefined ? `（未确认 ${counts.unacked}）` : ''}`);
    if (frame.alarms.audit || frame.alarms.history) renderAudit(frame.alarms);
    // 状态与确认人进签名：条件文本没变但被确认过，按钮必须立刻换成撤销。
    const sig = alarms.map(a => `${a.id}:${a.text}:${a.state ?? ''}:${a.ack?.owner ?? ''}`).join('|');
    if (sig === lastAlarmSig) return;
    lastAlarmSig = sig;
    const host = get('ctl-alarms');
    if (!alarms.length) { host.innerHTML = '<div class="ctl-empty">无告警：未收到真实故障、保持或指令截断信号。</div>'; return; }
    host.replaceChildren(...alarms.slice(0, 60).map(a => {
      const row = document.createElement('div');
      row.className = 'ctl-alarm ' + a.severity + (a.state === 'acked' ? ' acked' : '');
      const tag = document.createElement('b');
      tag.textContent = a.severity === 'critical' ? '故障' : a.severity === 'warning' ? '抱闸' : '限位';
      const span = document.createElement('span');
      span.textContent = `${a.name} · ${a.text}`;
      row.append(tag, span);
      if (a.state) {
        const acked = a.state === 'acked';
        const meta = document.createElement('small');
        meta.textContent = acked ? `已确认${a.ack?.restored ? '（上一班）' : ''} ${a.ack?.owner ?? ''}` : a.occurrences > 1 ? `未确认 · 第 ${a.occurrences} 次` : '未确认';
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = acked ? '撤销' : '确认';
        button.addEventListener('click', event => {
          event.stopPropagation();
          void ackAlarm(a, acked ? 'unack' : 'ack', button);
        });
        row.append(meta, button);
      }
      row.addEventListener('click', () => { if (fleet.has(a.device)) selectDevice(a.device, frame); });
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (fleet.has(a.device)) selectDevice(a.device, frame);
      });
      return row;
    }));
  }
  auditToggle.addEventListener('click', () => {
    const open = auditHost.hasAttribute('hidden');
    if (open) auditHost.removeAttribute('hidden');
    else auditHost.setAttribute('hidden', '');
    auditToggle.setAttribute('aria-expanded', String(open));
    if (open && lastAlarmDoc) renderAudit(lastAlarmDoc);
  });
  function renderTags(frame: any) {
    const tags: any[] = frame.state.tags || [];
    setText('ctl-tag-count', String(tags.length));
    const sig = tags.map(t => `${t.tag}=${t.value}:${t.writer}`).join('|');
    if (sig === lastTagSig) return;
    lastTagSig = sig;
    const host = get('ctl-tags');
    if (!tags.length) { host.innerHTML = '<div class="ctl-empty">暂无标签。</div>'; return; }
    const table = document.createElement('table');
    table.className = 'ctl-table';
    const thead = document.createElement('thead');
    thead.innerHTML = '<tr><th>标签</th><th>值</th><th>写入方</th></tr>';
    const body = document.createElement('tbody');
    for (const t of tags) {
      const tr = document.createElement('tr');
      const td1 = document.createElement('td'); td1.textContent = t.tag;
      const td2 = document.createElement('td'); td2.textContent = String(t.value);
      const td3 = document.createElement('td'); td3.textContent = t.writer; td3.className = 'writer-' + t.writer;
      tr.append(td1, td2, td3);
      body.append(tr);
    }
    table.append(thead, body);
    host.replaceChildren(table);
  }

  // ── 帧渲染 ────────────────────────────────────────────────────────────────
  let lastRender = -Infinity;
  function render(frame: any) {
    if (!frame || frame.schema !== 'digital-twin/sim-frame@1') return;
    const now = performance.now();
    if (now - lastRender < 120) return; // ~8 Hz，管控台够顺滑且不高频重排
    lastRender = now;
    const m = frame.metrics;
    setText('ctl-k-devices', String(m.deviceCount));
    setText('ctl-k-busy', String(m.busyDevices));
    setText('ctl-k-util', String(m.activeDevicePct));
    setText('ctl-k-tags', String(m.tagCount));
    setText('ctl-k-alarm', String(frame.alarms.counts.critical + frame.alarms.counts.warning + frame.alarms.counts.info));
    setText('ctl-k-clock', Number(frame.clock).toFixed(1));

    const sig = frame.catalog.families.flatMap((f: any) => f.devices.map((d: any) => d.instanceId)).sort().join(',');
    if (sig !== fleetSig) { fleetSig = sig; buildFleet(frame); }
    updateFleet(frame);
    if (detail) updateDetail(frame);
    renderLease(frame);
    renderAlarms(frame);
    renderTags(frame);
  }

  const boot = await bootstrapSource(document.baseURI);
  shell.setSource({ kind: boot.kind, detail: boot.detail });
  source = boot.source;
  source.subscribe(render);
  source.subscribeStatus(status => {
    shell.setSource({ kind: pillKind(boot.authRequired, status.state), detail: status.detail });
    get('ctl-global').dataset.quality = status.state;
    get('ctl-global').title = status.detail;
  });
  source.start();
}