// P3 协议网关：地址表持久化 + 适配器池 + 轮询遥测 + 真实往返校验 + 受控写通。
// 红线：
//  · 三维驱动权威始终是 vendored 引擎 忠实运行时；本网关只做现场遥测/写通，不替换驱动。
//  · verified 仅由 test() 的真实读写往返置位；save() 剥离客户端传入的 verified。
//  · 往返对手不看调用方自报：端点在本机回环一律记 loopback-sim。
//  · 写通默认关闭；开启后也只写 direction 含 write 的绑定，且逐条日志。
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { EMPTY_CONFIG, validateBinding, isLoopbackEndpoint, type ProtocolConfig, type FieldBinding, type BindingStatus } from './types.ts';
import { ModbusTcpClient, parseAddress, registerCount, decodeRegisters, encodeRegisters } from './modbus.ts';
import { OpcUaClient } from './opcua.ts';

interface Client { read(b: FieldBinding): Promise<number | boolean>; write(b: FieldBinding, v: number | boolean): Promise<void>; close(): void }

function modbusClient(endpoint: string): Client {
  const client = new ModbusTcpClient(endpoint);
  return {
    async read(b) {
      const area = parseAddress(b.address);
      if (area.kind === 'coil' || area.kind === 'discrete') return (await client.readBits(area, 1))[0];
      const buf = await client.readRegisters(area, registerCount(b.dataType));
      return decodeRegisters(buf, b.dataType, b.wordOrder ?? 'be');
    },
    async write(b, v) {
      const area = parseAddress(b.address);
      if (area.kind === 'coil') return client.writeCoil(area.start, Boolean(v));
      if (area.kind !== 'holding') throw new Error('只读区域不可写: ' + b.address);
      return client.writeRegisters(area.start, encodeRegisters(Number(v), b.dataType, b.wordOrder ?? 'be'));
    },
    close() { client.close(); },
  };
}

function opcuaClient(endpoint: string): Client {
  const client = new OpcUaClient(endpoint);
  return {
    read: (b) => client.read(b.address, b.dataType),
    write: (b, v) => client.write(b.address, b.dataType, v),
    close() { void client.close(); },
  };
}

/** 闭环统计：让"这次数据是不是真的过了线"可被断言，而不是靠口头声明。 */
export interface LoopStats {
  enabled: boolean;
  peer: string;
  bindings: number;
  cycleMs: number;
  cycles: number;
  lastRttMs: number | null;
  lastCycleAt: string | null;
  tagsRead: number;
  tagsWritten: number;
  writes: number;
  errors: number;
  lastError: string | null;
  degradedReason: string | null;
  /** 最近一次块读的原始寄存器值，供面板比对"编码前的值 / 线上的值"。 */
  lastRaw: Record<string, number | boolean>;
}

export interface ReadbackMeta {
  rttMs: number;
  cycleId: number;
  raw: Record<string, number | boolean>;
  at: string;
  /**
   * 本次块读**发起前**已成功写出的期望值快照，供回灌一致性校验。
   * 出站发布与环读是两个并行定时器：若拿读完成时的最新写出值比对，寄存器在读期间被写过，
   * 读回（旧值）就会"天然差一帧"，周期性报出假的不一致告警。
   */
  expected?: Record<string, number | boolean>;
}

export class ProtocolGateway {
  config: ProtocolConfig = structuredClone(EMPTY_CONFIG);
  status = new Map<string, BindingStatus>();
  log: { at: string; id: string; kind: string; message: string }[] = [];
  private clients = new Map<string, Client>();
  private timer: NodeJS.Timeout | null = null;
  private writeTimer: NodeJS.Timeout | null = null;
  private tagSource: (() => Record<string, number | boolean>) | null = null;

  // ── 协议环（P0：出站标签 → 字节 → 对端 → 读回 → 解码 → 驱动三维）────────────────
  private loopTimer: NodeJS.Timeout | null = null;
  private loopBusy = false;
  private blockClients = new Map<string, ModbusTcpClient>();
  /** 上次成功写出的每个 tag 的原始值：只在值变化时重发，避免每周期把 100 条绑定全写一遍。 */
  private lastPublished = new Map<string, number | boolean>();
  loopStats: LoopStats = {
    enabled: false,
    peer: 'loopback-sim',
    bindings: 0,
    cycleMs: 50,
    cycles: 0,
    lastRttMs: null,
    lastCycleAt: null,
    tagsRead: 0,
    tagsWritten: 0,
    writes: 0,
    errors: 0,
    lastError: null,
    degradedReason: null,
    lastRaw: {},
  };

  private file: string;

  constructor(file: string) { this.file = file; }

  async load() {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8'));
      if (raw && raw.schema === EMPTY_CONFIG.schema && Array.isArray(raw.bindings)) this.config = raw;
    } catch { /* 首次运行：空地址表 */ }
    for (const b of this.config.bindings) this.status.set(b.id, { id: b.id, ok: false, verified: b.verified, verifiedBy: b.verifiedBy });
  }

  async save(next: any): Promise<{ ok: boolean; message?: string; config?: ProtocolConfig }> {
    if (!next || next.schema !== EMPTY_CONFIG.schema || !Array.isArray(next.bindings)) return { ok: false, message: 'schema 必须为 digital-twin/field-addresses@1' };
    if (next.bindings.length > 256) return { ok: false, message: '绑定数上限 256' };
    const seen = new Set<string>();
    const bindings: FieldBinding[] = [];
    for (const raw of next.bindings) {
      const err = validateBinding(raw);
      if (err) return { ok: false, message: `${raw?.id ?? '?'}: ${err}` };
      if (seen.has(raw.id)) return { ok: false, message: '重复 id: ' + raw.id };
      seen.add(raw.id);
      const old = this.config.bindings.find((b) => b.id === raw.id);
      const unchanged = old && old.endpoint === raw.endpoint && old.address === raw.address && old.protocol === raw.protocol && old.dataType === raw.dataType;
      bindings.push({
        id: raw.id, tag: String(raw.tag), protocol: raw.protocol, endpoint: String(raw.endpoint), address: String(raw.address),
        dataType: raw.dataType, wordOrder: raw.wordOrder === 'le' ? 'le' : 'be',
        scale: Number.isFinite(raw.scale) ? raw.scale : 1, offset: Number.isFinite(raw.offset) ? raw.offset : 0,
        direction: raw.direction, pollMs: Math.max(200, Math.min(60000, Number(raw.pollMs) || 1000)),
        // 客户端不得自证 verified：地址/协议变更即失效，仅 test() 可重新置位
        verified: unchanged ? Boolean(old!.verified) : false,
        verifiedAt: unchanged ? old!.verifiedAt : undefined,
        verifiedBy: unchanged ? old!.verifiedBy : undefined,
        note: raw.note ? String(raw.note).slice(0, 200) : undefined,
      });
    }
    this.config = { schema: EMPTY_CONFIG.schema, writeThrough: Boolean(next.writeThrough), bindings, updatedAt: new Date().toISOString() };
    for (const id of [...this.clients.keys()]) if (!seen.has(id)) { this.clients.get(id)!.close(); this.clients.delete(id); }
    for (const b of bindings) if (!this.status.has(b.id)) this.status.set(b.id, { id: b.id, ok: false, verified: b.verified, verifiedBy: b.verifiedBy });
    for (const id of [...this.status.keys()]) if (!seen.has(id)) this.status.delete(id);
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(this.config, null, 2));
    this.note('config', 'save', `${bindings.length} 条绑定，writeThrough=${this.config.writeThrough}`);
    return { ok: true, config: this.config };
  }

  private client(b: FieldBinding): Client {
    const key = b.protocol + '|' + b.endpoint;
    let c = this.clients.get(key);
    if (!c) { c = b.protocol === 'modbus-tcp' ? modbusClient(b.endpoint) : opcuaClient(b.endpoint); this.clients.set(key, c); }
    return c;
  }

  private engineering(b: FieldBinding, raw: number | boolean): number | boolean {
    if (typeof raw === 'boolean') return raw;
    return raw * (b.scale ?? 1) + (b.offset ?? 0);
  }

  private note(id: string, kind: string, message: string) {
    this.log.unshift({ at: new Date().toISOString(), id, kind, message });
    if (this.log.length > 240) this.log.length = 240;
  }

  /** 真实往返：读 → （可写则）写回同值 → 再读比对。verified 只在写回读一致后置位。 */
  async test(id: string, verifiedBy: 'loopback-sim' | 'field' = 'field'): Promise<{ ok: boolean; message: string; status?: BindingStatus; latencyMs?: number }> {
    const b = this.config.bindings.find((x) => x.id === id);
    if (!b) return { ok: false, message: '未知绑定 ' + id };
    // 调用方声称的对手不作数：端点落在本机回环，往返对面只可能是模拟器，标 field 就是造假。
    const by = isLoopbackEndpoint(b.endpoint) ? 'loopback-sim' : verifiedBy;
    const t0 = Date.now();
    try {
      const client = this.client(b);
      const raw = await client.read(b);
      let roundTrip = 'read';
      if (b.direction !== 'read') {
        await client.write(b, raw);
        const again = await client.read(b);
        if (again !== raw) throw new Error(`写回读不一致: ${raw} → ${again}`);
        roundTrip = 'read-write-read';
      }
      const latencyMs = Date.now() - t0;
      const st: BindingStatus = { id, ok: true, lastRaw: raw, lastValue: this.engineering(b, raw), latencyMs, updatedAt: new Date().toISOString(), verified: b.verified, verifiedBy: b.verifiedBy };
      // 口径：verified:true 只允许出现在真实读→写→读之后。只读点没有写路径可验，读通只证明地址存在且解码正常。
      if (roundTrip === 'read-write-read') {
        b.verified = true; b.verifiedAt = new Date().toISOString(); b.verifiedBy = by;
        st.verified = true; st.verifiedBy = by;
        await writeFile(this.file, JSON.stringify(this.config, null, 2));
      }
      this.status.set(id, st);
      const message = roundTrip === 'read-write-read'
        ? `read-write-read 往返成功${by === 'loopback-sim' ? '（回环模拟器，不算现场证据）' : ''}`
        : '只读点：读通且解码正常，写路径无从校验 · verified 不置位';
      this.note(id, 'test', `${roundTrip} 成功 ${latencyMs}ms（${by}）${roundTrip === 'read' ? ' · 只读点不置 verified' : ''}`);
      return { ok: true, message, status: st, latencyMs };
    } catch (error: any) {
      const st: BindingStatus = { id, ok: false, error: String(error?.message ?? error), updatedAt: new Date().toISOString(), verified: b.verified, verifiedBy: b.verifiedBy };
      this.status.set(id, st);
      this.note(id, 'test', '失败: ' + st.error);
      return { ok: false, message: st.error ?? '未知错误', status: st };
    }
  }

  async writeOnce(id: string, value: number | boolean): Promise<{ ok: boolean; message: string }> {
    const b = this.config.bindings.find((x) => x.id === id);
    if (!b) return { ok: false, message: '未知绑定 ' + id };
    if (b.direction === 'read') return { ok: false, message: '该绑定为只读' };
    try {
      const raw = typeof value === 'boolean' ? value : (value - (b.offset ?? 0)) / (b.scale ?? 1);
      await this.client(b).write(b, raw);
      this.note(id, 'write', `手动写 ${value}`);
      return { ok: true, message: '已写入 ' + value };
    } catch (error: any) {
      this.note(id, 'write', '失败: ' + String(error?.message ?? error));
      return { ok: false, message: String(error?.message ?? error) };
    }
  }

  setTagSource(fn: () => Record<string, number | boolean>) { this.tagSource = fn; }

  /**
   * 块读：一次 FC3 取回整段连续保持寄存器，再按每条绑定的类型/字序解码。
   *
   * 为什么必须块读而不是 43 次单读：读回值要用来驱动三维，就必须每周期都拿到全部标签；
   * 逐条读在一帧里会引入几十个往返的抖动。块读让"这一帧的驱动值"对应同一个 TCP 往返，
   * 时序上才说得清。绑定不连续/含非 holding/跨端点时返回 ok:false，由调用方回退到逐条轮询。
   */
  async readBlock(): Promise<{ ok: boolean; values: Record<string, number | boolean>; raw: Record<string, number | boolean>; rttMs: number; error?: string }> {
    const t0 = Date.now();
    const empty = { ok: false, values: {} as Record<string, number | boolean>, raw: {} as Record<string, number | boolean>, rttMs: 0 };
    const modbus = this.config.bindings.filter((b) => b.protocol === 'modbus-tcp');
    if (modbus.length === 0) return { ...empty, error: '地址表为空（未配置绑定）' };
    const endpoints = new Set(modbus.map((b) => b.endpoint));
    if (endpoints.size !== 1) return { ...empty, error: '块读要求单端点，当前 ' + endpoints.size + ' 个' };

    const spans: { b: FieldBinding; start: number; n: number }[] = [];
    let low = Number.POSITIVE_INFINITY;
    let high = 0;
    for (const b of modbus) {
      let area;
      try { area = parseAddress(b.address); } catch (error: any) { return { ...empty, error: String(error?.message ?? error) }; }
      if (area.kind !== 'holding') return { ...empty, error: '块读只支持保持寄存器，' + b.id + ' 是 ' + area.kind };
      const n = registerCount(b.dataType);
      spans.push({ b, start: area.start, n });
      low = Math.min(low, area.start);
      high = Math.max(high, area.start + n);
    }
    const count = high - low;
    if (count > 125) return { ...empty, error: `块长 ${count} 超过 FC3 单帧上限 125，请压缩布局` };

    const endpoint = [...endpoints][0];
    let client = this.blockClients.get(endpoint);
    if (!client) { client = new ModbusTcpClient(endpoint); this.blockClients.set(endpoint, client); }

    try {
      const buf = await client.readRegisters({ kind: 'holding', start: low }, count);
      const values: Record<string, number | boolean> = {};
      const raw: Record<string, number | boolean> = {};
      for (const { b, start, n } of spans) {
        const slice = buf.subarray((start - low) * 2, (start - low + n) * 2);
        if (slice.length !== n * 2) continue;
        const r = decodeRegisters(slice, b.dataType, b.wordOrder ?? 'be');
        raw[b.tag] = r;
        values[b.tag] = this.engineering(b, r);
      }
      return { ok: true, values, raw, rttMs: Date.now() - t0 };
    } catch (error: any) {
      return { ...empty, rttMs: Date.now() - t0, error: String(error?.message ?? error) };
    }
  }

  /**
   * 出站发布：把仿真标签编码后写进对端寄存器。只写 direction 含 write 的绑定，
   * 且只在值变化时重发（否则 20Hz 会把同一批字反复刷一遍）。
   * 返回值里 written 是本次真正发出的 tag 数——验收脚本用它断言"命令确实落到了线上"。
   */
  async publishTags(tags: Record<string, number | boolean>): Promise<{ ok: boolean; written: string[]; error?: string }> {
    const targets = this.config.bindings.filter((b) => b.direction !== 'read' && b.tag in tags);
    if (targets.length === 0) return { ok: true, written: [] };
    const clientKey = targets[0].protocol + '|' + targets[0].endpoint;
    if (targets.some((b) => b.protocol + '|' + b.endpoint !== clientKey)) return { ok: false, written: [], error: '发布要求单端点' };

    const pending: { start: number; data: Buffer; tags: string[] }[] = [];
    for (const b of targets) {
      const value = tags[b.tag];
      const prev = this.lastPublished.get(b.tag);
      if (prev !== undefined && prev === value) continue;
      const area = parseAddress(b.address);
      if (area.kind !== 'holding') continue;
      const raw = typeof value === 'boolean' ? (value ? 1 : 0) : (Number(value) - (b.offset ?? 0)) / (b.scale ?? 1);
      pending.push({ start: area.start, data: encodeRegisters(raw, b.dataType, b.wordOrder ?? 'be'), tags: [b.tag] });
    }
    if (pending.length === 0) return { ok: true, written: [] };

    // 连续地址合并成一次 FC16，减少往返；地址乱序时按 start 排序后分段。
    pending.sort((a, b) => a.start - b.start);
    const merged: { start: number; data: Buffer }[] = [];
    for (const item of pending) {
      const last = merged[merged.length - 1];
      if (last && last.start + last.data.length / 2 === item.start) {
        last.data = Buffer.concat([last.data, item.data]);
      } else {
        merged.push({ start: item.start, data: item.data });
      }
    }

    try {
      const client = this.blockClients.get(targets[0].endpoint) ?? new ModbusTcpClient(targets[0].endpoint);
      this.blockClients.set(targets[0].endpoint, client);
      for (const seg of merged) await client.writeRegisters(seg.start, seg.data);
      for (const item of pending) for (const tag of item.tags) this.lastPublished.set(tag, tags[tag]);
      this.loopStats.writes += 1;
      this.loopStats.tagsWritten = pending.length;
      return { ok: true, written: pending.map((p) => p.tags[0]) };
    } catch (error: any) {
      return { ok: false, written: [], error: String(error?.message ?? error) };
    }
  }

  /** 命令写单点：UI 动作 → 一条绑定 → 一次 FC6/FC16。写失败必须让调用方知道，不能装作提交了。 */
  async writeTag(tag: string, value: number | boolean): Promise<{ ok: boolean; message: string }> {
    const b = this.config.bindings.find((x) => x.tag === tag && x.direction !== 'read');
    if (!b) return { ok: false, message: '没有可写的绑定：' + tag };
    const r = await this.publishTags({ ...Object.fromEntries(this.lastPublished), [tag]: value });
    return r.ok ? { ok: true, message: `已写出 ${tag}=${value}` } : { ok: false, message: r.error ?? '写失败' };
  }

  /**
   * 启动协议环：固定周期 块读 → 解码 → 回调（回灌仿真）。
   * 环一旦启用，就不再跑 500ms 的 poll()：两个轮询器会在同一端点上打架，
   * 也会让"这一帧的驱动值"无法对应到某一次确定的往返。
   */
  startLoop(opts: { hz?: number; onReadback?: (values: Record<string, number | boolean>, meta: ReadbackMeta) => void } = {}) {
    if (this.loopTimer) return;
    const hz = Math.max(1, Math.min(100, opts.hz ?? 20));
    const period = Math.max(10, Math.round(1000 / hz));
    this.loopStats.enabled = true;
    this.loopStats.cycleMs = period;
    this.loopStats.bindings = this.config.bindings.length;
    this.loopTimer = setInterval(() => { void this.tickLoop(opts.onReadback); }, period);
  }

  stopLoop() {
    if (this.loopTimer) clearInterval(this.loopTimer);
    this.loopTimer = null;
    this.loopStats.enabled = false;
  }

  private async tickLoop(onReadback?: (values: Record<string, number | boolean>, meta: ReadbackMeta) => void) {
    if (this.loopBusy) return;
    this.loopBusy = true;
    try {
      // 期望值必须在**读发起前**快照：发布定时器与环读并行，读期间若有写出落到寄存器，
      // 读回仍是旧值——拿读完成后的最新写出值比对就是自造假告警。
      const expected = Object.fromEntries(this.lastPublished);
      const r = await this.readBlock();
      if (!r.ok) {
        this.loopStats.errors += 1;
        this.loopStats.lastError = r.error ?? '块读失败';
        this.loopStats.degradedReason = 'readback-failed';
        for (const b of this.config.bindings) {
          const st = this.status.get(b.id);
          if (st) this.status.set(b.id, { ...st, ok: false, error: r.error, updatedAt: new Date().toISOString() });
        }
        return;
      }
      const at = new Date().toISOString();
      this.loopStats.cycles += 1;
      this.loopStats.lastRttMs = r.rttMs;
      this.loopStats.lastCycleAt = at;
      this.loopStats.tagsRead = Object.keys(r.values).length;
      this.loopStats.lastRaw = r.raw;
      this.loopStats.degradedReason = null;
      this.loopStats.lastError = null;
      for (const b of this.config.bindings) {
        if (!(b.tag in r.values)) continue;
        this.status.set(b.id, {
          id: b.id, ok: true, lastRaw: r.raw[b.tag] as number | boolean, lastValue: r.values[b.tag],
          latencyMs: r.rttMs, updatedAt: at, verified: b.verified, verifiedBy: b.verifiedBy,
        });
      }
      onReadback?.(r.values, { rttMs: r.rttMs, cycleId: this.loopStats.cycles, raw: r.raw, at, expected });
    } catch (error: any) {
      this.loopStats.errors += 1;
      this.loopStats.lastError = String(error?.message ?? error);
      this.loopStats.degradedReason = 'loop-exception';
    } finally {
      this.loopBusy = false;
    }
  }

  loopSnapshot() {
    return {
      schema: 'digital-twin/protocol-loop@1',
      ...this.loopStats,
      bindings: this.config.bindings.length,
      writeThrough: this.config.writeThrough,
      peer: this.processPeer(),
      verifiedBindings: this.config.bindings.filter((b) => b.verified).length,
      loopbackBindings: this.config.bindings.filter((b) => isLoopbackEndpoint(b.endpoint)).length,
    };
  }

  /** 对端身份：按端点判定，不看调用方自报。全部在环回 → 只可能是本机仿真从站。 */
  peerKind(): 'none' | 'loopback-sim' | 'field' | 'mixed' {
    if (this.config.bindings.length === 0) return 'none';
    const loopback = this.config.bindings.filter((b) => isLoopbackEndpoint(b.endpoint)).length;
    if (loopback === this.config.bindings.length) return 'loopback-sim';
    return loopback === 0 ? 'field' : 'mixed';
  }

  private processPeer(): string { return this.peerKind(); }

  start() {
    if (this.timer || this.loopTimer) return;
    this.timer = setInterval(() => { void this.poll(); }, 500);
    this.writeTimer = setInterval(() => { void this.writeThrough(); }, 1000);
  }

  private async poll() {
    const now = Date.now();
    for (const b of this.config.bindings) {
      const st = this.status.get(b.id);
      const due = !st?.updatedAt || now - Date.parse(st.updatedAt) >= (b.pollMs ?? 1000);
      if (!due) continue;
      try {
        const raw = await this.client(b).read(b);
        this.status.set(b.id, { id: b.id, ok: true, lastRaw: raw, lastValue: this.engineering(b, raw), updatedAt: new Date().toISOString(), verified: b.verified, verifiedBy: b.verifiedBy });
      } catch (error: any) {
        this.status.set(b.id, { id: b.id, ok: false, error: String(error?.message ?? error), updatedAt: new Date().toISOString(), verified: b.verified, verifiedBy: b.verifiedBy });
      }
    }
  }

  /** 写通：仿真标签 → 现场。默认关闭；不反向影响三维驱动。 */
  private async writeThrough() {
    if (!this.config.writeThrough || !this.tagSource) return;
    const tags = this.tagSource();
    for (const b of this.config.bindings) {
      if (b.direction === 'read' || !(b.tag in tags)) continue;
      const value = tags[b.tag];
      try {
        const raw = typeof value === 'boolean' ? value : (Number(value) - (b.offset ?? 0)) / (b.scale ?? 1);
        await this.client(b).write(b, raw);
      } catch (error: any) {
        this.note(b.id, 'writeThrough', '失败: ' + String(error?.message ?? error));
      }
    }
  }

  snapshot() {
    return {
      schema: 'digital-twin/protocol-status@1',
      writeThrough: this.config.writeThrough,
      updatedAt: this.config.updatedAt ?? null,
      bindings: this.config.bindings.map((b) => ({ ...b, status: this.status.get(b.id) ?? { id: b.id, ok: false, verified: b.verified } })),
      log: this.log.slice(0, 40),
    };
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.writeTimer) clearInterval(this.writeTimer);
    this.timer = this.writeTimer = null;
    for (const [, c] of this.clients) c.close();
    this.clients.clear();
  }
}