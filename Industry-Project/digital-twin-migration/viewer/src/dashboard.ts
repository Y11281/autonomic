// 数据大屏接线 —— 只做渲染，不做判定。
//
// 输入永远是 buildFrame() 产出的聚合帧（服务端 /api/stream 或页面内本地仿真，同一份 schema），
// 因此"接口模式"和"纯静态模式"看到的是同一套数字。任何指标都必须能追溯到帧里的某个字段，
// 面板里不允许出现前端自己算出来的、无法回溯的"好看数字"。

export type FrameHandler = (frame: any) => void;

// 启停/复位与管控台共用同一套走线时序：控制字穿协议环，复位后自动重放启动时序。
import { resetAndStartLine, startLine, stopLine } from './views/line-control.js';

/** 数据源胶囊的三档口径与外壳共用一个类型定义，免得两处文案各说各话。 */
type SourceKind = import('./sim/source-bootstrap.js').SourcePill;

export interface DashboardOptions {
  /** 向仿真世界发命令（暂停/继续/单步/自动/复位）。 */
  command: (body: { kind: string; [key: string]: unknown }) => Promise<{ ok: boolean; message: string }>;
  /** 多层分类筛选变化；null 表示清除。 */
  onFilter: (filter: { kind: 'family' | 'zone' | 'state'; id: string; label: string } | null) => void;
  /** 点击分类里的设备。 */
  onPick: (instanceId: string) => void;
  /** 点击常驻告警徽标：展开数据舱并把焦点交给告警面板。 */
  onRevealAlarms: () => void;
  /** 顶部数据源标注。 */
  onSource: (info: { kind: SourceKind; detail: string }) => void;
}

function el<T extends HTMLElement>(id: string) {
  return document.getElementById(id) as T | null;
}

function setText(node: HTMLElement | null, text: string) {
  if (node) node.textContent = text;
}

function activateOnKeyboard(node: HTMLElement, action: () => void) {
  node.tabIndex = 0;
  node.setAttribute('role', 'button');
  node.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    action();
  });
}

/** 时间戳格式化：只显示时:分:秒，避免大屏上出现整条 ISO 字符串。 */
function hhmmss(at: number) {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

/** 极简折线：趋势图用 SVG path，不引第三方图表库，静态构建零依赖。 */
function sparkline(values: number[], width: number, height: number, color: string) {
  if (values.length < 2) return '<svg viewBox="0 0 ' + width + ' ' + height + '"></svg>';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const step = width / (values.length - 1);
  const points = values.map((value, index) => {
    const x = (index * step).toFixed(2);
    const y = (height - ((value - min) / span) * (height - 2) - 1).toFixed(2);
    return x + ',' + y;
  });
  return (
    '<svg viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="none" aria-hidden="true">' +
    '<polyline fill="none" stroke="' + color + '" stroke-width="1.4" stroke-linejoin="round" points="' + points.join(' ') + '" />' +
    '</svg>'
  );
}

export function createDashboard(options: DashboardOptions) {
  const kpiObjects = el('kpi-objects');
  const kpiDrive = el('kpi-drive');
  const kpiTags = el('kpi-tags');
  const kpiActive = el('kpi-active');
  const kpiCommands = el('kpi-commands');
  const kpiLimits = el('kpi-limits');
  const simState = el('sim-state');
  const speedBars = el('speed-bars');
  const speedTable = el('speed-table');
  const speedToggle = el('speed-table-toggle');
  const statusIdleBar = el('status-idle-bar');
  const statusMovingBar = el('status-moving-bar');
  const statusLimitBar = el('status-limit-bar');
  const statusIdle = el('status-idle');
  const statusMoving = el('status-moving');
  const statusLimit = el('status-limit');
  const events = el('sim-events');
  const trendCharts = el('trend-charts');
  const trendWindow = el('trend-window');
  const alarmList = el('sim-alarms');
  const alarmCount = el('alarm-count');
  const alarmChip = el('alarm-chip');
  const alarmChipCount = el('alarm-chip-count');
  const alarmAudit = el('alarm-audit');
  const alarmAuditToggle = el<HTMLButtonElement>('alarm-audit-toggle');
  const hierarchy = el('hierarchy');
  const simRunState = el('sim-run-state');
  const consoleNote = el('console-note');
  const sourceMode = el('source-mode');
  const sourceLink = el('source-link');

  let lastFrame: any = null;
  let activeFilter: { kind: 'family' | 'zone' | 'state'; id: string; label: string } | null = null;
  let lastSpeedSignature = '';
  // 初值必须是 null：无告警时 signature 为空串，若初值也是空串，
  // 空态文案会永远被"签名没变"挡掉，面板里就是一片空白。
  let lastAlarmSignature: string | null = null;
  let lastHierarchyClock = -1;
  let commandNotice: { text: string; bad: boolean; until: number } | null = null;

  // ── KPI ───────────────────────────────────────────────────────────────────
  function renderKpis(frame: any) {
    const metrics = frame.metrics;
    const state = frame.state;
    setText(kpiObjects, String(frame.scene ? frame.scene.instanceCount : state.kpis.deviceCount));
    setText(kpiDrive, String(metrics.deviceCount));
    setText(kpiTags, String(metrics.tagCount));
    setText(kpiActive, String(metrics.movingJoints));
    setText(kpiCommands, String(metrics.commands));
    setText(kpiLimits, String(metrics.atLimit));
    // state.auto 在忠实运行时里是能力声明（恒为 true：驱动始终来自 PLC 程序），不是运行态；
    // 拿它当模式显示会把 --no-auto 起步暂停的服务也标成"自动演示中"，所以标签只看 running。
    setText(simState, state.running ? 'PLC 驱动运行中' : '已暂停');
    setText(simRunState, '仿真 ' + Number(frame.clock).toFixed(1) + ' s');
    const notice = commandNotice && commandNotice.until > Date.now() ? commandNotice : null;
    // 驱动源写进同一行：值班员一眼能看出「画面是过线来的」还是「协议环断了在冻结」。
    const protocol = state.protocol;
    const drive = !protocol || !protocol.enabled
      ? ''
      : protocol.confirmed
        ? ` · 协议环 ${protocol.rttMs}ms/${protocol.confirmedTags} 标签`
        : ' · 协议环断开（驱动冻结）';
    setText(
      consoleNote,
      // 本帧变化关节数与右侧「活动关节」卡是同一个数，注释里不再重复，否则 268px 的控制条放不下整句。
      notice?.text ?? ('当帧活动设备 ' + metrics.activeDevicePct + '% · 运行输送面 ' + metrics.runningSurfaces + ' · 关节 ' + metrics.jointCount + drive),
    );
    if (consoleNote) {
      consoleNote.style.color = notice?.bad ? '#ffb0a4' : notice ? '#7fe9bd' : '';
      consoleNote.dataset.result = notice ? (notice.bad ? 'rejected' : 'accepted') : '';
    }
  }

  // ── 输送速度 ──────────────────────────────────────────────────────────────
  function renderSpeeds(frame: any) {
    const items: any[] = frame.speeds ? frame.speeds.items : [];
    const signature = items.map((item) => item.instanceId + ':' + item.speed + ':' + item.setting + ':' + item.mode).join('|');
    if (signature === lastSpeedSignature) return;
    lastSpeedSignature = signature;
    const maxSetting = Math.max(0.001, ...items.map((item) => Math.max(item.setting, item.speed)));
    if (speedBars) {
      speedBars.replaceChildren(
        ...items.map((item) => {
          const row = document.createElement('div');
          row.className = 'speed-row';
          row.dataset.instanceId = item.instanceId;
          const name = document.createElement('span');
          name.textContent = item.name;
          name.title = item.familyLabel + ' · ' + item.kind;
          const track = document.createElement('div');
          track.className = 'speed-track';
          const bar = document.createElement('i');
          // 条形长度按"实测速度"画；设定值只在数值列展示，避免把设计值当运行值。
          // 缩放用 transform 表达，动画不触发布局。
          bar.style.transform = `scaleX(${Math.max(0, item.speed / maxSetting).toFixed(4)})`;
          bar.style.background = item.running ? '#3ed598' : '#3987e5';
          track.append(bar);
          const out = document.createElement('output');
          out.textContent = item.speed.toFixed(2) + ' / ' + item.setting.toFixed(2);
          row.append(name, track, out);
          row.addEventListener('click', () => options.onPick(item.instanceId));
          activateOnKeyboard(row, () => options.onPick(item.instanceId));
          return row;
        }),
      );
    }
    if (speedTable) {
      const table = document.createElement('table');
      const head = document.createElement('thead');
      head.innerHTML = '<tr><th>设备</th><th>设备族</th><th>实测</th><th>设定</th><th>状态</th></tr>';
      const body = document.createElement('tbody');
      for (const item of items) {
        const tr = document.createElement('tr');
        for (const text of [item.name, item.familyLabel, item.speed.toFixed(3), item.setting.toFixed(3), item.running ? '运行' : item.mode]) {
          const td = document.createElement('td');
          td.textContent = String(text);
          tr.append(td);
        }
        body.append(tr);
      }
      table.append(head, body);
      speedTable.replaceChildren(table);
    }
  }

  // ── 设备状态分布 ──────────────────────────────────────────────────────────
  function renderStatus(frame: any) {
    const devices: any[] = frame.catalog.states.flatMap((state: any) => state.devices);
    const total = devices.length || 1;
    const moving = devices.filter((item) => item.state === 'busy' && item.joints > 0).length;
    const limit = devices.filter((item) => item.atLimit).length;
    const idle = Math.max(0, devices.length - moving - limit);
    if (statusIdleBar) statusIdleBar.style.width = ((idle / total) * 100).toFixed(1) + '%';
    if (statusMovingBar) statusMovingBar.style.width = ((moving / total) * 100).toFixed(1) + '%';
    if (statusLimitBar) statusLimitBar.style.width = ((limit / total) * 100).toFixed(1) + '%';
    setText(statusIdle, '● 待机 ' + idle);
    setText(statusMoving, '● 运行中 ' + moving);
    setText(statusLimit, '● 限位 ' + limit);
  }

  // ── 事件 ──────────────────────────────────────────────────────────────────
  function renderEvents(frame: any) {
    if (!events) return;
    const list: any[] = frame.state.events || [];
    events.replaceChildren(
      ...list.slice(0, 24).map((event) => {
        const li = document.createElement('li');
        const time = document.createElement('time');
        time.textContent = hhmmss(event.at);
        const span = document.createElement('span');
        span.textContent = event.text;
        li.append(time, span);
        // 步进异常会以 error 级进同一条事件流：红色的那行是运行时抛出来的，不是操作员写坏的标签。
        if (event.level === 'warn') li.style.color = 'var(--cc-amber)';
        else if (event.level === 'error') li.style.color = 'var(--cc-red)';
        return li;
      }),
    );
  }

  // ── 趋势 ──────────────────────────────────────────────────────────────────
  function renderTrends(frame: any) {
    if (!trendCharts) return;
    const series = frame.trends.series;
    const count = series.at.length;
    setText(trendWindow, count + ' 点');
    if (count < 2) {
      trendCharts.innerHTML = '<p class="muted">正在积累趋势样本…</p>';
      return;
    }
    const cards = [
      { label: '活动设备', values: series.busy, color: '#55d6e8' },
      { label: '活动关节', values: series.moving, color: '#3ed598' },
      { label: '限位关节', values: series.limit, color: '#f2b84b' },
      { label: '工位计数', values: series.load, color: '#3987e5' },
    ];
    trendCharts.innerHTML = cards
      .map((card) => {
        const last = card.values[card.values.length - 1] ?? 0;
        return (
          '<div class="trend-card">' +
          '<div class="trend-head"><span>' + card.label + '</span><b>' + last + '</b></div>' +
          sparkline(card.values, 120, 30, card.color) +
          '</div>'
        );
      })
      .join('');
  }

  /**
   * 常驻 annunciator：数据舱收起时告警面板不在屏幕上，但"现在有几条、最坏到哪级"必须一直看得见。
   * 只报计数与等级，明细一律留在面板里——同一个数字不在两处各算一遍。
   * 数字用「未确认」而不是「全部在场」：值班员要看的是还剩多少要处理，已确认的不该继续催他。
   */
  function renderAlarmChip(counts: { critical: number; warning: number; info: number; unacked?: number; acked?: number }) {
    if (!alarmChip || !alarmChipCount) return;
    const present = counts.critical + counts.warning + counts.info;
    const unacked = counts.unacked ?? present;
    setText(alarmChipCount, String(unacked));
    alarmChip.classList.toggle('critical', counts.critical > 0);
    alarmChip.classList.toggle('warning', counts.critical === 0 && counts.warning > 0);
    const detail = present
      ? `故障 ${counts.critical} · 抱闸 ${counts.warning} · 限位 ${counts.info}（未确认 ${unacked}${counts.acked ? ` · 已确认 ${counts.acked}` : ''}）`
      : '当前无故障、抱闸或限位告警';
    alarmChip.title = (present ? detail + '。展开数据舱并定位到告警面板' : detail);
    alarmChip.setAttribute('aria-label', `告警未确认 ${unacked} 条（${detail}），点击展开告警面板`);
  }

  /** 工作状态一句话：确认过的要看得见是谁在什么时候确认的，没确认的要催。 */
  function alarmStateLabel(alarm: any) {
    if (alarm.state === 'acked') {
      const at = alarm.ack?.at ? hhmmss(alarm.ack.at) : '';
      // 「上一班」必须标出来：接手的确认是进程重启前挂上的，不说清就等于让值班员以为这一班已经看过。
      return `已确认${alarm.ack?.restored ? '（上一班）' : ''} ${alarm.ack?.owner ?? ''}${at ? ' · ' + at : ''}`;
    }
    return alarm.occurrences > 1 ? `未确认 · 第 ${alarm.occurrences} 次出现` : '未确认';
  }

  const AUDIT_LABEL: Record<string, string> = { raise: '新增', rearm: '重武装', ack: '确认', unack: '撤销', clear: '消失', reject: '拒绝' };

  function renderAudit(doc: any) {
    if (!alarmAudit || !alarmAuditToggle) return;
    const audit: any[] = doc.audit || [];
    setText(alarmAuditToggle, `审计 ${audit.length}`);
    if (alarmAudit.hidden) return;
    const signature = audit.map(item => `${item.action}:${item.id}:${item.at}`).join('|');
    if (alarmAudit.dataset.signature === signature) return;
    alarmAudit.dataset.signature = signature;
    if (!audit.length) {
      const li = document.createElement('li');
      li.className = 'alarm-empty';
      li.textContent = '尚无告警动作：确认、撤销与条件消失都会记在这里。';
      alarmAudit.replaceChildren(li);
      return;
    }
    alarmAudit.replaceChildren(
      ...audit.map(item => {
        const li = document.createElement('li');
        const time = document.createElement('time');
        time.textContent = hhmmss(item.at);
        const action = document.createElement('b');
        action.textContent = AUDIT_LABEL[item.action] ?? item.action;
        action.dataset.action = item.action;
        const who = document.createElement('span');
        who.textContent = `${item.owner ? item.owner + ' · ' : ''}${item.code} · ${item.note}`;
        li.append(time, action, who);
        return li;
      }),
    );
  }

  // ── 告警 ──────────────────────────────────────────────────────────────────
  function renderAlarms(frame: any) {
    if (!alarmList) return;
    const alarms: any[] = frame.alarms.alarms || [];
    const counts = frame.alarms.counts;
    setText(alarmCount, String(counts.critical + counts.warning + counts.info));
    renderAlarmChip(counts);
    renderAudit(frame.alarms);
    // 状态与确认人也进签名：条件文本没变但被人确认过，面板必须立刻改口。
    const signature = alarms.map(item => `${item.id}:${item.text}:${item.state ?? ''}:${item.ack?.owner ?? ''}:${item.occurrences ?? 1}`).join('|');
    if (signature === lastAlarmSignature) return;
    lastAlarmSignature = signature;
    if (!alarms.length) {
      const li = document.createElement('li');
      li.className = 'alarm-empty';
      li.textContent = '无告警：未收到真实故障、保持或指令截断信号。';
      alarmList.replaceChildren(li);
      return;
    }
    alarmList.replaceChildren(
      ...alarms.slice(0, 12).map(alarm => {
        const li = document.createElement('li');
        li.className = 'alarm alarm-' + alarm.severity + (alarm.state === 'acked' ? ' alarm-acked' : '');
        const tag = document.createElement('b');
        tag.textContent = alarm.severity === 'critical' ? '故障' : alarm.severity === 'warning' ? '抱闸' : '限位';
        const text = document.createElement('span');
        text.textContent = alarm.name + ' · ' + alarm.text;
        const state = document.createElement('small');
        state.className = 'alarm-state';
        state.textContent = alarmStateLabel(alarm);
        li.append(tag, text, state);
        li.addEventListener('click', () => options.onPick(alarm.device));
        activateOnKeyboard(li, () => options.onPick(alarm.device));
        return li;
      }),
    );
  }

  // ── 多层分类 ──────────────────────────────────────────────────────────────
  function renderHierarchy(frame: any) {
    if (!hierarchy) return;
    // 分类结构只在设备数/分类数变化时重建，避免每帧重排导致点击抖动。
    const signature = frame.catalog.families.map((f: any) => f.id + f.devices.length).join(',') +
      '|' + frame.catalog.zones.map((z: any) => z.id + z.devices.length).join(',') +
      '|' + frame.catalog.states.map((s: any) => s.id + s.devices.length).join(',');
    if ((hierarchy as any).dataset.signature === signature && lastHierarchyClock >= 0) return;
    (hierarchy as any).dataset.signature = signature;
    lastHierarchyClock = frame.clock;

    const groups: { title: string; kind: 'family' | 'zone' | 'state'; items: any[] }[] = [
      { title: '按设备族', kind: 'family', items: frame.catalog.families },
      { title: '按工艺区', kind: 'zone', items: frame.catalog.zones },
      { title: '按运行状态', kind: 'state', items: frame.catalog.states },
    ];
    const wrap = document.createElement('div');
    wrap.className = 'hierarchy-groups';
    for (const group of groups) {
      const block = document.createElement('div');
      block.className = 'hierarchy-group';
      const head = document.createElement('h3');
      head.textContent = group.title;
      block.append(head);
      const chips = document.createElement('div');
      chips.className = 'hierarchy-chips';
      for (const item of group.items) {
        if (!item.devices || !item.devices.length) continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip';
        const on = activeFilter && activeFilter.kind === group.kind && activeFilter.id === item.id;
        if (on) chip.classList.add('active');
        chip.textContent = item.label + ' · ' + item.devices.length;
        chip.addEventListener('click', () => {
          const same = activeFilter && activeFilter.kind === group.kind && activeFilter.id === item.id;
          activeFilter = same ? null : { kind: group.kind, id: item.id, label: item.label };
          options.onFilter(activeFilter);
          if (lastFrame) renderHierarchy(lastFrame);
        });
        chips.append(chip);
      }
      block.append(chips);
      wrap.append(block);
    }
    hierarchy.replaceChildren(wrap);
  }

  // ── 控制条 ────────────────────────────────────────────────────────────────
  const actions = el('sim-actions');
  if (actions) {
    actions.addEventListener('click', async (event) => {
      const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
      const action = target?.dataset.action;
      if (!target || !action) return;
      target.setAttribute('disabled', 'true');
      try {
        // 启停/复位是多步时序（Stop/Guard 置位 → Start 脉冲；复位后重放），必须等结果再反馈。
        const result = action === 'line-start' ? await startLine(options.command)
          : action === 'line-stop' ? await stopLine(options.command)
            : action === 'reset' ? await resetAndStartLine(options.command)
              : action === 'auto-on' ? await options.command({ kind: 'auto', on: true })
                : action === 'auto-off' ? await options.command({ kind: 'auto', on: false })
                  : await options.command({ kind: action });
        commandNotice = { text: result.ok ? result.message : `指令被拒绝：${result.message}`, bad: !result.ok, until: Date.now() + 4000 };
      } catch (error) {
        commandNotice = { text: `指令失败：${error instanceof Error ? error.message : String(error)}`, bad: true, until: Date.now() + 4000 };
      } finally {
        target.removeAttribute('disabled');
        if (lastFrame) renderKpis(lastFrame);
      }
    });
  }
  const filterClear = el('filter-clear');
  if (filterClear) {
    filterClear.addEventListener('click', () => {
      activeFilter = null;
      options.onFilter(null);
      if (lastFrame) renderHierarchy(lastFrame);
    });
  }
  alarmChip?.addEventListener('click', () => options.onRevealAlarms());
  alarmAuditToggle?.addEventListener('click', () => {
    if (!alarmAudit || !alarmAuditToggle) return;
    const open = alarmAudit.hasAttribute('hidden');
    if (open) alarmAudit.removeAttribute('hidden');
    else alarmAudit.setAttribute('hidden', '');
    alarmAuditToggle.setAttribute('aria-expanded', String(open));
    if (open && lastFrame) renderAudit(lastFrame.alarms);
  });
  if (speedToggle && speedTable) {
    speedToggle.addEventListener('click', () => {
      const hidden = speedTable.hasAttribute('hidden');
      if (hidden) speedTable.removeAttribute('hidden');
      else speedTable.setAttribute('hidden', '');
      speedToggle.textContent = hidden ? '隐藏数据表' : '数据表';
      lastSpeedSignature = '';
      if (lastFrame) renderSpeeds(lastFrame);
    });
  }

  function render(frame: any) {
    if (!frame || frame.schema !== 'digital-twin/sim-frame@1') return;
    lastFrame = frame;
    renderKpis(frame);
    renderSpeeds(frame);
    renderStatus(frame);
    renderEvents(frame);
    renderTrends(frame);
    renderAlarms(frame);
    renderHierarchy(frame);
  }

  return {
    render,
    setSource(info: { kind: SourceKind; detail: string }) {
      if (sourceMode) {
        sourceMode.textContent = info.kind === 'api'
          ? '接口驱动（独立忠实运行时）'
          : info.kind === 'locked'
            ? '运行时已上锁（等待登录，不启用替代仿真）'
            : '数据断线或陈旧（不启用替代仿真）';
        sourceMode.classList.toggle('sim', true);
      }
      if (sourceLink) {
        sourceLink.textContent = info.kind === 'api' ? '接口：已连接' : info.kind === 'locked' ? '接口：需要登录' : '接口：断线/陈旧';
        sourceLink.classList.toggle('offline', info.kind === 'offline');
        sourceLink.classList.toggle('locked', info.kind === 'locked');
        sourceLink.title = info.detail;
      }
      options.onSource(info);
    },
    getFilter: () => activeFilter,
    /** 外部（左侧筛选条 / 键盘）清除筛选，保持 chip 与列表同步。 */
    clearFilter() {
      activeFilter = null;
      if (lastFrame) renderHierarchy(lastFrame);
      options.onFilter(null);
    },
    getLastFrame: () => lastFrame,
  };
}

export type Dashboard = ReturnType<typeof createDashboard>;
