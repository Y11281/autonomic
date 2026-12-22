// 操作审计面板（设备管控视图第三个页签）——把运行时的只追加台账摊到值班员眼前。
//
// 这里只读不写：谁、什么角色、从哪台机器、动了哪条命令、成还是拒，全部由服务端在回包之后记账，
// 前端一条都不补、不美化、不折叠。台账读不到也要如实说读不到，宁可空着也不拿「一切正常」顶替。
//
// 条目里含人填的字段（值班员署名、标签名、实例 id），所以一律走 textContent：
// 拼 innerHTML 等于让一个署名变成一段能在别人浏览器里跑的代码。
export interface AuditEntry {
  at: number;
  clock: number | null;
  method: string;
  path: string;
  actor: { label: string; role: string | null; ip: string };
  kinds?: string[];
  requestId?: string | null;
  status: number;
  ok: boolean;
  code: string | null;
  summary?: string;
}

interface AuditDoc {
  schema: string;
  enabled: boolean;
  file: string | null;
  writeErrors: number;
  unreadable: number;
  count: number;
  entries: AuditEntry[];
  message?: string;
}

const ROLE_TEXT: Record<string, string> = { viewer: '只读观察', operator: '设备操作', engineer: '工程配置' };
const POLL_MS = 5000;
const SKELETON_ROWS = 6;

export function createAuditPanel(host: HTMLElement) {
  let visible = false;
  let timer: number | null = null;
  let doc: AuditDoc | null = null;
  let deniedOnly = false;
  let loadError = '';
  let loadedOnce = false;
  let sig = '';

  host.innerHTML = `
    <div class="ops-bar">
      <label class="ops-filter"><input type="checkbox" id="ops-denied-only"> 只看被拒与被探的</label>
      <button type="button" id="ops-refresh">刷新</button>
      <small id="ops-meta">读取中</small>
    </div>
    <div class="ops-notice" id="ops-notice" hidden></div>
    <div class="ops-scroll" id="ops-list" role="log" aria-live="polite" aria-relevant="additions"></div>
    <p class="ops-foot">台账只追加、按大小滚动：滚动前的旧账在同级文件里，超出保留份数才会被裁，且裁过会在侧账上留一行。界面只展示最近这一段。</p>
  `;

  const meta = host.querySelector('#ops-meta') as HTMLElement;
  const notice = host.querySelector('#ops-notice') as HTMLElement;
  const list = host.querySelector('#ops-list') as HTMLElement;
  const toggle = host.querySelector('#ops-denied-only') as HTMLInputElement;
  (host.querySelector('#ops-refresh') as HTMLButtonElement).addEventListener('click', () => void load(true));
  toggle.addEventListener('change', () => { deniedOnly = toggle.checked; render(true); });

  function skeleton() {
    list.replaceChildren(...Array.from({ length: SKELETON_ROWS }, () => {
      const row = document.createElement('div');
      row.className = 'ops-row is-skeleton';
      const head = document.createElement('div');
      head.className = 'ops-head';
      const line = document.createElement('div');
      line.className = 'ops-sum';
      for (const width of [64, 84, 120, 160]) {
        const chip = document.createElement('span');
        chip.className = 'ops-chip';
        chip.style.width = width + 'px';
        head.append(chip);
      }
      line.style.width = '70%';
      row.append(head, line);
      return row;
    }));
  }

  async function load(manual = false) {
    if (manual && !loadedOnce) skeleton();
    try {
      const res = await fetch('/api/audit?limit=200', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      if (res.status === 401) { doc = null; loadError = '需要登录：这台运行时上了锁，未登录的会话读不到台账。'; }
      else if (res.status === 403) { doc = null; loadError = '当前角色读不了台账：操作账本记的是人，最少要设备操作角色。'; }
      else if (!res.ok || !body) { doc = null; loadError = `运行时回答 ${res.status}，台账读不到。`; }
      else { doc = body as AuditDoc; loadError = ''; }
    } catch (error) {
      doc = null;
      loadError = `连不上运行时：${error instanceof Error ? error.message : String(error)}`;
    }
    loadedOnce = true;
    render();
  }

  /** 一行台账：第一行是「谁干了什么」，第二行是运行时自己的那句原话。 */
  function row(entry: AuditEntry) {
    const rowEl = document.createElement('div');
    rowEl.className = 'ops-row';
    rowEl.dataset.ok = String(entry.ok);

    const head = document.createElement('div');
    head.className = 'ops-head';

    const time = document.createElement('time');
    const d = new Date(entry.at);
    const pad = (n: number) => String(n).padStart(2, '0');
    time.dateTime = new Date(entry.at).toISOString();
    time.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    time.title = new Date(entry.at).toLocaleString();

    const role = document.createElement('span');
    role.className = 'ops-role';
    role.dataset.role = entry.actor.role ?? 'none';
    role.textContent = entry.actor.role ? (ROLE_TEXT[entry.actor.role] ?? entry.actor.role) : '未认人';

    const who = document.createElement('b');
    who.textContent = entry.actor.label || '未署名';
    who.title = entry.actor.ip ? `来源 ${entry.actor.ip}` : '没有来源地址（本机以外）';

    const where = document.createElement('span');
    where.className = 'ops-path';
    where.textContent = `${entry.method} ${entry.path}`;

    const res = document.createElement('span');
    res.className = 'ops-res';
    res.dataset.ok = String(entry.ok);
    res.textContent = `${entry.status} ${entry.code ?? ''}`.trim();

    head.append(time, role, who, where, res);

    const sum = document.createElement('div');
    sum.className = 'ops-sum';
    const parts: string[] = [];
    if (entry.summary) parts.push(entry.summary);
    if (entry.requestId) parts.push(`请求 ${entry.requestId}`);
    if (entry.clock != null) parts.push(`仿真 ${entry.clock}s`);
    sum.textContent = parts.join(' · ');
    sum.title = sum.textContent;

    rowEl.append(head, sum);
    if (entry.kinds?.length) {
      const kinds = document.createElement('div');
      kinds.className = 'ops-kinds';
      for (const kind of entry.kinds) {
        const chip = document.createElement('span');
        chip.className = 'ops-chip kind';
        chip.textContent = kind;
        kinds.append(chip);
      }
      rowEl.append(kinds);
    }
    return rowEl;
  }

  function render(force = false) {
    if (!visible && !force) return;
    const entries = doc?.entries ?? [];
    const shown = deniedOnly ? entries.filter(entry => !entry.ok) : entries;
    // 每 5 秒刷一次，但内容没变就别重排 DOM：重排会把人正指着那一行的滚动位置甩掉。
    const nextSig = [loadError, String(doc?.enabled), String(doc?.writeErrors), String(doc?.unreadable), String(deniedOnly),
      shown.map(e => `${e.at}:${e.status}:${e.path}:${e.summary ?? ''}`).join('|')].join('#');
    if (!force && nextSig === sig) return;
    sig = nextSig;

    if (!loadedOnce) { skeleton(); return; }
    if (loadError) {
      meta.textContent = '读不到';
      notice.hidden = false;
      notice.dataset.kind = 'bad';
      notice.textContent = loadError;
      list.replaceChildren();
      const empty = document.createElement('div');
      empty.className = 'ctl-empty';
      empty.textContent = '这一屏没有可核对的台账。刷新重试，或换一个有权限的身份登录。';
      list.append(empty);
      return;
    }
    notice.hidden = true;
    notice.textContent = '';
    const warnings: string[] = [];
    if (doc && !doc.enabled) warnings.push('这一轮运行没开台账（启动时带了 --no-audit）：下面的写操作都不作数，真实操作没有留痕。');
    if (doc && doc.writeErrors > 0) warnings.push(`有 ${doc.writeErrors} 条没能写进盘（磁盘满或权限？）：这段时间的操作可能无据可查。`);
    if (doc && doc.unreadable > 0) warnings.push(`有 ${doc.unreadable} 行读不动：台账可能被外部动过，请核对磁盘上的原始文件。`);
    if (warnings.length) {
      notice.hidden = false;
      notice.dataset.kind = 'warn';
      notice.textContent = warnings.join(' ');
    }
    meta.textContent = doc ? `${shown.length} 条${deniedOnly ? '（已过滤）' : ''} · 上限 200 条` : '—';
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'ctl-empty';
      if (doc && !doc.enabled) empty.textContent = '这一轮运行没开台账，界面只能看到此刻以内的动作。';
      else if (deniedOnly) empty.textContent = '没有被人拒过的动作：这段时间每条请求都被接受了，或者根本没人来过。';
      else empty.textContent = '还没有写操作。这台运行时启动至今没人下发过指令，也没有人被挡在门外。';
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...shown.map(row));
  }

  function startTimer() {
    if (timer != null) return;
    timer = window.setInterval(() => {
      // 页签藏在别人窗口背后时不刷：台账不需要 0.2 秒的实时性，笔记本的电池需要。
      if (document.hidden) return;
      void load();
    }, POLL_MS);
  }
  function stopTimer() {
    if (timer == null) return;
    window.clearInterval(timer);
    timer = null;
  }

  return {
    setVisible(next: boolean) {
      if (next === visible) return;
      visible = next;
      if (!next) { stopTimer(); return; }
      render(true);
      void load();
      startTimer();
    },
  };
}
