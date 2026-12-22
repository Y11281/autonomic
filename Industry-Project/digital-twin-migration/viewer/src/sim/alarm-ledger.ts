// 告警状态机 —— 把「此刻有哪些异常条件」与「值班员对它做了什么」分开记。
//
// analytics.buildAlarms() 是从世界状态逐帧派生的纯函数：条件在就有，条件没了就消失。
// 工业交付还需要另一半：谁在什么时候确认的、条件消失后这条记录去了哪里。
// 本层只记工作状态：不改世界、不发明告警，条目 id 全部来自派生结果，
// 因此任何一条都能回溯到世界状态里的某个字段——审计不能记前端自己造的东西。

export type AlarmState = 'active' | 'acked' | 'cleared';

/** buildAlarms() 产出的单条告警（这里只声明用到的字段，避免与 analytics 形成循环依赖）。 */
export interface AlarmRecord {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  scope: string;
  device: string;
  name: string;
  code: string;
  text: string;
  at: number;
}

export interface AlarmEntry {
  id: string;
  alarm: AlarmRecord;
  /** 首次出现：世界时间与墙钟时间都记，审计要能对上仿真时钟。 */
  firstSeen: { at: number; clock: number };
  lastSeen: { at: number; clock: number };
  state: AlarmState;
  /** 同一 id 条件反复出现的次数（清除后再来即重新武装，不抹历史）。 */
  occurrences: number;
  ack: { owner: string; at: number; clock: number; note: string; restored?: boolean } | null;
  cleared: { at: number; clock: number } | null;
}

export interface AlarmAction {
  at: number;
  clock: number;
  id: string;
  code: string;
  action: 'raise' | 'rearm' | 'ack' | 'unack' | 'clear' | 'reject';
  owner: string;
  note: string;
}

export interface AlarmLedgerDoc {
  schema: 'digital-twin/sim-alarms@1';
  clock: number;
  counts: { critical: number; warning: number; info: number; unacked: number; acked: number; cleared: number };
  alarms: (AlarmRecord & { state: AlarmState; occurrences: number; firstSeen: AlarmEntry['firstSeen']; lastSeen: AlarmEntry['lastSeen']; ack: AlarmEntry['ack'] })[];
  history: AlarmEntry[];
  audit: AlarmAction[];
}

export type LedgerResult = { ok: boolean; code: string; message: string; entry?: AlarmEntry };

/** 重启前落盘的确认：只带恢复所需的四个字段，其余一律从当前派生结果取。 */
export interface PendingAck {
  id: string;
  owner: string;
  at: number;
  clock: number;
  note: string;
}

export interface RestoreStats {
  /** 这次重启一共读回几条待定确认。 */
  pending: number;
  /** 已接回几条（条件在恢复窗口内重新出现）。 */
  applied: number;
  /** 没接回几条：窗口关了条件还没回来，或这条已被人重新确认过。 */
  dropped: number;
  /** 还在等多久：窗口关掉且全部有归属后为 0。 */
  stillWaiting: number;
  /** 认领窗口是否已关（关窗后再出现的同 id 告警一律算新事件）。 */
  closed: boolean;
  /** 最后一次认领发生在墙钟何时（0 = 还没跑过第一次派生）。 */
  at: number;
}

const ORDER = { critical: 0, warning: 1, info: 2 } as const;

/**
 * @param options.present  在场告警（active+acked）的展示上限，沿用 buildAlarms 的 120。
 * @param options.history  已清除记录保留条数（FIFO 淘汰，只淘汰已清除项，绝不动在场项）。
 * @param options.audit    审计动作保留条数。
 * @param options.restoreWindowMs  重启认领窗口：条件回到现前的等待上限。
 */
export function createAlarmLedger(options: { present?: number; history?: number; audit?: number; restoreWindowMs?: number } = {}) {
  const presentLimit = options.present ?? 120;
  const historyLimit = options.history ?? 60;
  const auditLimit = options.audit ?? 40;
  const windowMs = Math.max(0, options.restoreWindowMs ?? 30_000);
  const entries = new Map<string, AlarmEntry>();
  const audit: AlarmAction[] = [];
  const pendingAcks = new Map<string, PendingAck>();
  let restored: RestoreStats | null = null;
  let windowEndsAt = 0;
  let appliedCount = 0;
  let droppedCount = 0;
  let windowClosed = false;

  function stats(when: { at: number }) {
    restored = {
      pending: appliedCount + droppedCount + pendingAcks.size,
      applied: appliedCount,
      dropped: droppedCount,
      stillWaiting: windowClosed ? 0 : pendingAcks.size,
      closed: windowClosed,
      at: when.at,
    };
  }

  /**
   * 重启认领：条件还在现就把确认接回来——同一班没处理完的事，不该因为进程重启变成没人管过。
   * 只在窗口内认。设备的限位/故障要跑几秒才复现，所以不能只认「开机第一帧」；
   * 但窗口一关就不再认：那时同 id 再出现是新一次事件，拿上一班的确认去顶等于把真告警伪装成已确认。
   */
  function applyPendingAcks(when: { at: number; clock: number }) {
    if (!pendingAcks.size) return;
    if (when.at > windowEndsAt) {
      droppedCount += pendingAcks.size;
      pendingAcks.clear();
      windowClosed = true;
      stats(when);
      return;
    }
    for (const [id, pending] of [...pendingAcks]) {
      const entry = entries.get(id);
      if (!entry || entry.state === 'cleared') continue;
      pendingAcks.delete(id);
      if (entry.state !== 'active' || entry.ack) {
        // 这一班已经有人动过它了，上一班的确认不再有意义。
        droppedCount += 1;
        continue;
      }
      entry.state = 'acked';
      entry.ack = { owner: pending.owner, at: pending.at, clock: pending.clock, note: pending.note, restored: true };
      pushAction({
        ...when, id, code: entry.alarm.code, action: 'ack', owner: pending.owner,
        note: `重启前已由 ${pending.owner} 确认（条件仍在现）· 恢复于仿真 ${when.clock.toFixed(1)} s`,
      });
      appliedCount += 1;
    }
    if (!pendingAcks.size) windowClosed = true;
    stats(when);
  }

  /**
   * 落盘用：此刻「已确认且条件未消失」的确认。已清除的不留——它下次出现算新事件。
   * 还没被第一次派生认领的待定确认也要原样带走：sync 只在有人读告警时才跑，
   * 启动后没人看过一次界面就落一次盘的话，只认 entries 会把整班确认写没。
   */
  function openAcks(): PendingAck[] {
    const open = new Map<string, PendingAck>([...pendingAcks.values()].map((ack) => [ack.id, ack]));
    for (const entry of entries.values()) {
      if (entry.state !== 'acked' || !entry.ack) continue;
      open.set(entry.id, { id: entry.id, owner: entry.ack.owner, at: entry.ack.at, clock: entry.ack.clock, note: entry.ack.note });
    }
    return [...open.values()];
  }

  /** 重启前读回的状态：形状不对的条目逐条丢掉，不整体放弃（一份坏条目不该拖垮整班确认）。 */
  function restoreAcks(list: unknown): number {
    if (!Array.isArray(list)) return 0;
    for (const item of list) {
      const raw = item as Partial<PendingAck> | null;
      const id = typeof raw?.id === 'string' ? raw.id.trim().slice(0, 120) : '';
      const owner = typeof raw?.owner === 'string' ? raw.owner.trim().slice(0, 64) : '';
      const at = Number(raw?.at);
      if (!id || !owner || !Number.isFinite(at)) continue;
      const clock = Number(raw?.clock);
      pendingAcks.set(id, {
        id, owner, at,
        clock: Number.isFinite(clock) ? clock : 0,
        note: typeof raw?.note === 'string' ? raw.note.slice(0, 200) : '',
      });
    }
    windowEndsAt = Date.now() + windowMs;
    stats({ at: 0 });
    return pendingAcks.size;
  }


  function pushAction(action: AlarmAction) {
    audit.push(action);
    if (audit.length > auditLimit * 4) audit.splice(0, audit.length - auditLimit * 4);
  }

  function stamp(clock: number) {
    return { at: Date.now(), clock };
  }

  /**
   * 每帧调用：把派生结果并入状态机。
   * 新出现的进 active；已在场的更新文案与 lastSeen（限位值一直在变）；
   * 消失的进 cleared 并留在 history；消失后又出现的重新武装为 active 并累加 occurrences。
   */
  function sync(list: AlarmRecord[], clock: number): AlarmLedgerDoc {
    const seen = new Set<string>();
    const when = stamp(clock);
    for (const alarm of list) {
      seen.add(alarm.id);
      const existing = entries.get(alarm.id);
      if (!existing) {
        entries.set(alarm.id, {
          id: alarm.id, alarm, firstSeen: when, lastSeen: when,
          state: 'active', occurrences: 1, ack: null, cleared: null,
        });
        pushAction({ ...when, id: alarm.id, code: alarm.code, action: 'raise', owner: '', note: alarm.text });
        continue;
      }
      existing.alarm = alarm;
      existing.lastSeen = when;
      if (existing.state === 'cleared') {
        existing.state = 'active';
        existing.occurrences += 1;
        existing.ack = null;
        existing.cleared = null;
        pushAction({ ...when, id: alarm.id, code: alarm.code, action: 'rearm', owner: '', note: `第 ${existing.occurrences} 次出现：${alarm.text}` });
      }
    }
    if (pendingAcks.size) applyPendingAcks(when);
    for (const entry of entries.values()) {
      if (seen.has(entry.id) || entry.state === 'cleared') continue;
      entry.state = 'cleared';
      entry.cleared = when;
      pushAction({ ...when, id: entry.id, code: entry.alarm.code, action: 'clear', owner: '', note: `条件消失（${entry.alarm.name}）` });
    }
    prune();
    return snapshot(clock);
  }

  /** 只淘汰已清除的历史，且按清除时间从旧到新；在场告警永远不因为容量被丢掉。 */
  function prune() {
    const cleared = [...entries.values()].filter((entry) => entry.state === 'cleared');
    if (cleared.length <= historyLimit) return;
    cleared.sort((a, b) => (a.cleared?.at ?? 0) - (b.cleared?.at ?? 0));
    for (const entry of cleared.slice(0, cleared.length - historyLimit)) entries.delete(entry.id);
  }

  /** 确认必须署名：匿名确认等于没有审计。 */
  function ack(id: string, actor: { owner?: unknown; note?: unknown }, clock: number): LedgerResult {
    const entry = entries.get(String(id ?? ''));
    const when = stamp(clock);
    if (!entry) {
      pushAction({ ...when, id: String(id ?? ''), code: 'UNKNOWN', action: 'reject', owner: String(actor.owner ?? ''), note: '告警不在账上（可能已被历史淘汰）' });
      return { ok: false, code: 'ALARM_NOT_FOUND', message: `未找到告警 ${id}` };
    }
    if (entry.state === 'cleared') {
      pushAction({ ...when, id: entry.id, code: entry.alarm.code, action: 'reject', owner: String(actor.owner ?? ''), note: '条件已消失，无需确认' });
      return { ok: false, code: 'ALARM_CLEARED', message: `${entry.alarm.name} 的条件已消失（清除于仿真 ${entry.cleared?.clock.toFixed(1)} s），请到历史记录里查` };
    }
    const owner = String(actor.owner ?? '').trim().slice(0, 64);
    if (!owner) return { ok: false, code: 'OWNER_REQUIRED', message: '确认必须署名：owner 不能为空' };
    if (entry.state === 'acked') {
      return { ok: false, code: 'ALARM_ALREADY_ACKED', message: `该告警已由 ${entry.ack?.owner} 在仿真 ${entry.ack?.clock.toFixed(1)} s 确认` };
    }
    const note = String(actor.note ?? '').trim().slice(0, 200);
    entry.state = 'acked';
    entry.ack = { owner, at: when.at, clock, note };
    pushAction({ ...when, id: entry.id, code: entry.alarm.code, action: 'ack', owner, note: note || entry.alarm.text });
    return { ok: true, code: 'OK', message: `已确认（${owner}）：${entry.alarm.name}`, entry };
  }

  /** 撤销确认：交接班时把上一班确认过的重新打开，同样要署名。 */
  function unack(id: string, actor: { owner?: unknown; note?: unknown }, clock: number): LedgerResult {
    const entry = entries.get(String(id ?? ''));
    const when = stamp(clock);
    if (!entry) return { ok: false, code: 'ALARM_NOT_FOUND', message: `未找到告警 ${id}` };
    if (entry.state !== 'acked') return { ok: false, code: 'ALARM_NOT_ACKED', message: '该告警当前不是已确认状态' };
    const owner = String(actor.owner ?? '').trim().slice(0, 64);
    if (!owner) return { ok: false, code: 'OWNER_REQUIRED', message: '撤销确认必须署名：owner 不能为空' };
    const previous = entry.ack?.owner ?? '';
    entry.state = 'active';
    entry.ack = null;
    pushAction({ ...when, id: entry.id, code: entry.alarm.code, action: 'unack', owner, note: `撤销 ${previous} 的确认` });
    return { ok: true, code: 'OK', message: `已撤销确认（${owner}，原确认人 ${previous}）：${entry.alarm.name}`, entry };
  }

  function snapshot(clock: number): AlarmLedgerDoc {
    const present = [...entries.values()].filter((entry) => entry.state !== 'cleared');
    const cleared = [...entries.values()].filter((entry) => entry.state === 'cleared')
      .sort((a, b) => (b.cleared?.at ?? 0) - (a.cleared?.at ?? 0));
    present.sort((a, b) => ORDER[a.alarm.severity] - ORDER[b.alarm.severity] || b.lastSeen.clock - a.lastSeen.clock);
    const count = (severity: string) => present.filter((entry) => entry.alarm.severity === severity).length;
    return {
      schema: 'digital-twin/sim-alarms@1',
      clock,
      counts: {
        // critical/warning/info 仍然只数「在场条件」，与旧口径逐字可比；新增三档描述工作状态。
        critical: count('critical'),
        warning: count('warning'),
        info: count('info'),
        unacked: present.filter((entry) => entry.state === 'active').length,
        acked: present.filter((entry) => entry.state === 'acked').length,
        cleared: cleared.length,
      },
      alarms: present.slice(0, presentLimit).map((entry) => ({
        ...entry.alarm,
        state: entry.state,
        occurrences: entry.occurrences,
        firstSeen: entry.firstSeen,
        lastSeen: entry.lastSeen,
        ack: entry.ack,
      })),
      history: cleared,
      audit: audit.slice(-auditLimit).reverse(),
    };
  }

  return {
    sync,
    ack,
    unack,
    snapshot,
    /** 重启留存：读回待定确认、取走此刻仍有效的确认清单。 */
    restoreAcks,
    openAcks,
    /** 自检/探针用：当前在册条目数（含已清除历史）。 */
    get size() { return entries.size; },
    get(id: string) { return entries.get(id) ?? null; },
    /** 第一次派生之后的恢复结果（挂了几条、认领几条、丢了几条）；没跑过就是 null。 */
    get restoreStats() { return restored; },
  };
}

export type AlarmLedger = ReturnType<typeof createAlarmLedger>;
