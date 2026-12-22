// 协议绑定 / 现场地址表面板（设备管控视图内嵌页签）。
// 红线：地址只能由工程师填写真实现场地址；verified 仅由服务端真实往返置位，UI 不可自证。
// 写通默认关闭；开启仅影响现场写，不改变三维驱动权威（引擎 忠实运行时）。
interface Binding {
  id: string; tag: string; protocol: string; endpoint: string; address: string; dataType: string;
  wordOrder?: string; scale?: number; offset?: number; direction: string; pollMs?: number;
  verified: boolean; verifiedAt?: string; verifiedBy?: string; note?: string;
  status?: { ok: boolean; lastRaw?: number | boolean; lastValue?: number | boolean; error?: string; latencyMs?: number; updatedAt?: string };
}
interface Status { schema: string; writeThrough: boolean; bindings: Binding[]; log: { at: string; id: string; kind: string; message: string }[] }

const DT = ['bool', 'int16', 'uint16', 'int32', 'uint32', 'float32'];

export function createProtocolPanel(host: HTMLElement, flash: (text: string, bad?: boolean) => void) {
  let visible = false;
  let timer: number | null = null;
  let status: Status | null = null;

  host.innerHTML = `
  <div class="proto-wrap">
    <div class="proto-bar">
      <label class="proto-wt"><input type="checkbox" id="proto-wt"> 写通（仿真标签 → 现场，默认关）</label>
      <button type="button" id="proto-save-wt">保存写通开关</button>
      <button type="button" id="proto-refresh">刷新</button>
      <small id="proto-meta">—</small>
    </div>
    <div id="proto-loop" style="margin:8px 0;padding:6px 8px;border:1px solid rgba(255,255,255,.14);border-radius:6px;font:12px/1.6 ui-monospace,monospace">环状态：—</div>
    <div class="proto-scroll">
      <table class="proto-table">
        <thead><tr><th>id</th><th>标签</th><th>协议</th><th>端点</th><th>地址</th><th>类型</th><th>方向</th><th>校验</th><th>最新值</th><th>操作</th></tr></thead>
        <tbody id="proto-rows"></tbody>
      </table>
      <div class="ctl-empty" id="proto-empty" hidden>地址表为空。现场地址未提供前保持为空；禁止猜测地址。<br>用下方表单登记真实地址后，点「往返」做真实读写校验。</div>
      <h4>登记 / 修改绑定</h4>
      <form class="proto-form" id="proto-form">
        <input name="id" placeholder="id（slug）" required pattern="[a-z0-9][a-z0-9-]{0,63}">
        <input name="tag" placeholder="PLC 标签（如 Shift）" required>
        <select name="protocol"><option value="modbus-tcp">modbus-tcp</option><option value="opcua">opcua</option></select>
        <input name="endpoint" placeholder="host:port 或 opc.tcp://…" required>
        <input name="address" placeholder="hr:0 / coil:0 / ns=2;s=Tag" required>
        <select name="dataType">${DT.map((d) => `<option>${d}</option>`).join('')}</select>
        <select name="direction"><option value="read">read</option><option value="write">write</option><option value="rw" selected>rw</option></select>
        <input name="scale" type="number" step="any" value="1" title="工程值 = raw*scale+offset">
        <input name="offset" type="number" step="any" value="0">
        <input name="pollMs" type="number" min="200" max="60000" value="1000" title="轮询周期 ms">
        <button type="submit">保存绑定</button>
      </form>
      <h4>网关事件</h4>
      <div class="proto-log" id="proto-log"></div>
    </div>
  </div>`;

  const get = <T extends HTMLElement>(id: string) => host.querySelector('#' + id) as T;
  const rows = get<HTMLTableSectionElement>('proto-rows');
  const empty = get('proto-empty');
  const meta = get('proto-meta');
  const log = get('proto-log');
  const wt = get<HTMLInputElement>('proto-wt');

  async function api(path: string, body?: unknown) {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    return r.json();
  }

  function badge(b: Binding) {
    if (b.verified) return `<span class="badge ok" title="${b.verifiedBy ?? ''} ${b.verifiedAt ?? ''}">已校验·${b.verifiedBy === 'loopback-sim' ? '回环' : '现场'}</span>`;
    // 只读点做不了写回校验，读通也只证明地址与解码：给中性状态，别让人误以为坏了或误以为已校验。
    if (b.direction === 'read' && b.status?.ok) return '<span class="badge no" title="只读地址没有写路径可校验：读通只证明地址存在与解码正常，verified 不置位">只读·连通</span>';
    return '<span class="badge no">未校验</span>';
  }

  function render() {
    if (!status) return;
    wt.checked = status.writeThrough;
    meta.textContent = `${status.bindings.length} 条绑定 · 写通=${status.writeThrough ? '开' : '关'}`;
    empty.hidden = status.bindings.length > 0;
    rows.innerHTML = status.bindings.map((b) => {
      const st = b.status;
      const val = st?.ok ? String(st.lastValue ?? st.lastRaw ?? '—') : (st?.error ? '错误' : '—');
      return `<tr data-id="${b.id}">
        <td><b>${b.id}</b></td><td>${b.tag}</td><td>${b.protocol}</td><td class="mono">${b.endpoint}</td>
        <td class="mono">${b.address}</td><td>${b.dataType}</td><td>${b.direction}</td><td>${badge(b)}</td>
        <td title="${st?.error ?? ''}">${val}${st?.latencyMs != null ? ` <small>${st.latencyMs}ms</small>` : ''}</td>
        <td class="proto-ops">
          <button type="button" data-act="test" data-by="field">往返</button>
          <button type="button" data-act="test" data-by="loopback-sim" title="对手为回环模拟器时选此项">回环</button>
          <input type="number" step="any" placeholder="值" data-role="wv">
          <button type="button" data-act="write">写</button>
          <button type="button" data-act="del" class="danger">删</button>
        </td></tr>`;
    }).join('');
    log.innerHTML = status.log.slice(0, 14).map((e) => `<div><small>${e.at.slice(11, 19)}</small> <b>${e.id}</b> ${e.kind}: ${e.message}</div>`).join('') || '<div class="ctl-empty">暂无事件</div>';
  }

  function renderLoop(loop: any) {
    const hostEl = get('proto-loop');
    if (!loop) { hostEl.textContent = '环状态：接口不可达'; return; }
    const src = loop.driveSource === 'decoded-readback' ? '解码回灌（在环）'
      : loop.driveSource === 'frozen' ? '冻结（环断，不用本地值补间）'
      : '引擎直连（环未启用）';
    const world = loop.world ?? {};
    const pieces = [
      `驱动源 ${src}`,
      `对端 ${loop.peer ?? '—'}`,
      `绑定 ${loop.bindings ?? 0}`,
      `周期 ${loop.cycleMs ?? 0}ms / RTT ${loop.lastRttMs ?? '—'}ms`,
      `已解码 ${loop.tagsRead ?? 0} 标签`,
      `确认 ${world.confirmedTags ?? 0}`,
      `分歧 ${world.mismatches ?? 0}${world.lastDivergentTag ? '（' + world.lastDivergentTag + '）' : ''}`,
    ];
    hostEl.textContent = '环状态：' + pieces.join(' · ');
    hostEl.style.color = loop.driveSource === 'frozen' || (world.mismatches ?? 0) > 0 ? '#ffb0a4' : '';
  }

  async function refresh() {
    status = await api('/api/protocol/status');
    render();
    try { renderLoop(await api('/api/protocol/loop')); } catch { renderLoop(null); }
  }

  rows.addEventListener('click', async (event) => {
    const btn = (event.target as HTMLElement).closest('button');
    if (!btn) return;
    const tr = btn.closest('tr')!;
    const id = tr.dataset.id!;
    const act = btn.dataset.act;
    if (act === 'del') {
      const cfg = await api('/api/protocol/config');
      const next = { ...cfg, bindings: cfg.bindings.filter((b: Binding) => b.id !== id) };
      const r = await api('/api/protocol/config', next);
      flash(r.ok ? `已删除 ${id}` : r.message, !r.ok);
      await refresh();
      return;
    }
    if (act === 'test') {
      btn.disabled = true;
      const r = await api('/api/protocol/test', { id, verifiedBy: btn.dataset.by });
      flash(r.ok ? `${id} 往返成功 ${r.latencyMs ?? ''}ms` : `${id} 往返失败: ${r.message}`, !r.ok);
      btn.disabled = false;
      await refresh();
      return;
    }
    if (act === 'write') {
      const input = tr.querySelector('[data-role=wv]') as HTMLInputElement;
      const raw = input.value.trim();
      if (!raw) { flash('请先填写要写入的值', true); return; }
      const value = raw === 'true' ? true : raw === 'false' ? false : Number(raw);
      const r = await api('/api/protocol/write', { id, value });
      flash(r.ok ? `${id} 已写 ${raw}` : `${id} 写失败: ${r.message}`, !r.ok);
      await refresh();
    }
  });

  get<HTMLFormElement>('proto-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const f = new FormData(form);
    const binding = {
      id: String(f.get('id')), tag: String(f.get('tag')), protocol: String(f.get('protocol')),
      endpoint: String(f.get('endpoint')), address: String(f.get('address')), dataType: String(f.get('dataType')),
      direction: String(f.get('direction')), scale: Number(f.get('scale')) || 1, offset: Number(f.get('offset')) || 0,
      pollMs: Number(f.get('pollMs')) || 1000, verified: false,
    };
    const cfg = await api('/api/protocol/config');
    const others = cfg.bindings.filter((b: Binding) => b.id !== binding.id);
    const r = await api('/api/protocol/config', { ...cfg, bindings: [...others, binding] });
    flash(r.ok ? `已保存 ${binding.id}（未校验，需真实往返）` : r.message, !r.ok);
    if (r.ok) form.reset();
    await refresh();
  });

  get('proto-save-wt').addEventListener('click', async () => {
    const cfg = await api('/api/protocol/config');
    const r = await api('/api/protocol/config', { ...cfg, writeThrough: wt.checked });
    flash(r.ok ? `写通=${wt.checked ? '开' : '关'}` : r.message, !r.ok);
    await refresh();
  });
  get('proto-refresh').addEventListener('click', () => { void refresh(); });

  return {
    setVisible(v: boolean) {
      visible = v;
      host.hidden = !v;
      if (v && timer == null) { void refresh(); timer = window.setInterval(() => { if (visible) void refresh(); }, 2000); }
      if (!v && timer != null) { clearInterval(timer); timer = null; }
    },
    dispose() { if (timer != null) clearInterval(timer); },
  };
}