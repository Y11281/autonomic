export type FrameSource = 'api' | 'local';
export type ConnectionState = 'connecting' | 'live' | 'degraded' | 'stale' | 'offline';

export interface TwinCommand {
  kind: string;
  [key: string]: unknown;
}

export interface TwinSourceHealth {
  ok: boolean;
  kind: FrameSource;
  detail: string;
  deviceCount?: number;
  schema?: string;
  /** 401 与「服务挂了」是两件事：前者要登录，后者要查进程。混成一条文案，值班员就会走错处置流程。 */
  authRequired?: boolean;
}

export interface TwinConnection {
  state: ConnectionState;
  detail: string;
  lastFrameAt: number;
  clientId: string;
}

export interface TwinControlState {
  clientId: string;
  claimedAt: number;
  lastSeenAt: number;
  /** 租约时长与剩余时间由服务端给出：前端自己算时钟不可信。 */
  leaseMs?: number;
  expiresInMs?: number;
}

export interface TwinLeaseResult {
  ok: boolean;
  code: string;
  message: string;
  control: TwinControlState | null;
}

export interface TwinCommandResult {
  ok: boolean;
  message: string;
  requestId?: string;
  code?: string;
  control?: TwinControlState | null;
}

export interface TwinAlarmActionBody {
  id: string;
  owner: string;
  note?: string;
}

export interface TwinAlarmActionResult {
  ok: boolean;
  code: string;
  message: string;
}

export interface TwinSource {
  readonly kind: FrameSource;
  /** 本机控制身份：判断当前租约持有者是不是自己要用它。 */
  readonly clientId: string;
  subscribe(handler: (frame: any) => void): () => void;
  /** 位姿通道（~30 Hz，additive）；旧服务端无此通道时调用方回退聚合帧。 */
  subscribePose?(handler: (frame: any) => void): () => void;
  subscribeStatus(handler: (status: TwinConnection) => void): () => void;
  command(body: TwinCommand): Promise<TwinCommandResult>;
  /** 租约动作：heartbeat 只续期不申请，takeover 必须带原因，release 交还——都不走 command 的自动 claim。 */
  lease(action: 'heartbeat' | 'takeover' | 'release', body?: { reason?: string }): Promise<TwinLeaseResult>;
  /** 告警确认/撤销：与 command 分开，值班员动作不需要占用设备控制权租约。 */
  ack(kind: 'ack' | 'unack', body: TwinAlarmActionBody): Promise<TwinAlarmActionResult>;
  start(): void;
  stop(): void;
}

async function postJson(url: string, body: unknown, keepalive = false): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
    keepalive,
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('接口返回不是 JSON（HTTP ' + res.status + '）');
  }
}

export async function probeApi(baseURI: string, timeoutMs = 2500): Promise<TwinSourceHealth> {
  const url = new URL('api/health', baseURI).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    // 401 单独成一条分支：它意味着「服务活着、门上了锁」，处置是登录；
    // 而 HTTP 5xx / 不可达意味着「进程没了」，处置是查服务。文案混在一起，夜班就会走错流程。
    if (res.status === 401) return { ok: false, kind: 'api', detail: '接口需要登录（HTTP 401）', authRequired: true };
    if (!res.ok) return { ok: false, kind: 'api', detail: 'HTTP ' + res.status };
    const data = await res.json();
    if (data.schema !== 'digital-twin/sim-api@2') return { ok: false, kind: 'api', detail: '接口版本不匹配：' + String(data.schema) };
    if (data.dataSource !== 'independent-scene-runtime@1') return { ok: false, kind: 'api', detail: '运行时来源不受支持：' + String(data.dataSource) };
    if (!(Number(data.deviceCount) > 0)) return { ok: false, kind: 'api', detail: '后端没有可驱动设备' };
    return { ok: true, kind: 'api', detail: '接口 ' + String(data.schema), deviceCount: Number(data.deviceCount), schema: String(data.schema) };
  } catch (error) {
    return { ok: false, kind: 'api', detail: (error as Error).message || '接口不可达' };
  } finally {
    clearTimeout(timer);
  }
}

export function createApiSource(baseURI: string): TwinSource {
  const streamUrl = new URL('api/stream', baseURI).toString();
  const frameUrl = new URL('api/frame?window=120', baseURI).toString();
  const commandUrl = new URL('api/command', baseURI).toString();
  const handlers = new Set<(frame: any) => void>();
  const poseHandlers = new Set<(frame: any) => void>();
  let cargoStatic: Record<string, unknown> | null = null;
  let cargoStaticSig = '';
  // 裹膜（dressings）与传感命中（beamHits）会逐 tick 变化：缠绕机的膜箱顶面随拖架连续爬升、
  // 货物经过时传感距离连续改写。它们不是静态场，服务端只在内容变化时随位姿包补送，未带字段时沿用缓存。
  let poseDressings: unknown[] = [];
  let poseBeamHits: Record<string, unknown> = {};
  const statusHandlers = new Set<(status: TwinConnection) => void>();
  const clientId = `browser-${crypto.randomUUID()}`;
  let source: EventSource | null = null;
  let poll: number | null = null;
  let watchdog: number | null = null;
  let stopped = true;
  let lastFrameAt = 0;
  let status: TwinConnection = { state: 'connecting', detail: '等待连接忠实运行时', lastFrameAt: 0, clientId };
  // 租约状态只认服务端随帧下发的值：浏览器时钟不可信，剩余时间也必须由服务端算。
  let lastControl: TwinControlState | null = null;
  let leaseBeat: number | null = null;

  const setStatus = (state: ConnectionState, detail: string) => {
    if (status.state === state && status.detail === detail) return;
    status = { state, detail, lastFrameAt, clientId };
    for (const handler of statusHandlers) handler(status);
  };

  const emit = (frame: any) => {
    if (!frame || frame.schema !== 'digital-twin/sim-frame@1' || frame.source !== 'api') {
      setStatus('degraded', '收到不符合统一契约的帧，已拒绝');
      return;
    }
    lastFrameAt = Date.now();
    lastControl = (frame.state?.control as TwinControlState | null) ?? null;
    for (const handler of handlers) {
      try {
        handler(frame);
      } catch (error) {
        console.warn('[twin] 帧处理失败', error);
      }
    }
    const stale = frame.quality?.stale === true || frame.quality?.state === 'degraded';
    setStatus(stale ? 'degraded' : 'live', stale ? `运行时降级：${frame.quality?.reason ?? '未知原因'}` : `实时帧 · 周期 ${frame.cycleId ?? 0} · tick ${frame.tick}`);
  };

  const stopPolling = () => {
    if (poll !== null) clearInterval(poll);
    poll = null;
  };

  const startPolling = () => {
    if (poll !== null || stopped) return;
    const pull = async () => {
      try {
        const res = await fetch(frameUrl, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
        // 401 不是「不可达」：连接好得很，是会话没了。写成不可达，值班员会去重启一个正在服务的进程。
        if (res.status === 401) throw new Error('HTTP 401：会话未登录或已过期');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        emit(await res.json());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus('offline', message.includes('401') ? `未授权：${message}，重新登录即可恢复；保留旧帧并标记陈旧` : `轮询不可达：${message}；保留旧帧并标记陈旧`);
      }
    };
    void pull();
    poll = setInterval(pull, 1000) as unknown as number;
  };

  const openStream = () => {
    if (stopped) return;
    try {
      source = new EventSource(streamUrl);
    } catch {
      setStatus('degraded', 'SSE 不可用，使用轮询恢复');
      startPolling();
      return;
    }
    source.addEventListener('frame', event => {
      try {
        emit(JSON.parse((event as MessageEvent).data));
      } catch (error) {
        setStatus('degraded', `SSE 帧解析失败：${error instanceof Error ? error.message : String(error)}`);
      }
    });
    source.addEventListener('pose', event => {
      try {
        const pose = JSON.parse((event as MessageEvent).data);
        if (!pose || pose.schema !== 'digital-twin/sim-pose@1' || pose.source !== 'api') return;
        const raw = pose.raw ?? {};
        if (typeof raw.staticSig === 'string' && raw.staticSig !== cargoStaticSig) {
          cargoStaticSig = raw.staticSig;
          cargoStatic = {
            halfExtents: raw.halfExtents,
            colors: raw.colors,
            kinds: raw.kinds,
            ids: raw.ids,
          };
        }
        if (Array.isArray(raw.dressings)) poseDressings = raw.dressings;
        if (raw.beamHits && typeof raw.beamHits === 'object') poseBeamHits = raw.beamHits;
        const merged = {
          ...pose,
          raw: {
            ...(cargoStatic ?? {}),
            dressings: poseDressings,
            beamHits: poseBeamHits,
            joints: raw.joints,
            subPoses: raw.subPoses,
            basePoses: raw.basePoses,
            positions: raw.positions,
            quats: raw.quats,
            count: raw.count,
          },
        };
        for (const handler of poseHandlers) {
          try {
            handler(merged);
          } catch (error) {
            console.warn('[twin] 位姿帧处理失败', error);
          }
        }
      } catch {
        // 位姿帧解析失败不影响 4 Hz 聚合帧链路；视图会自动回退聚合帧驱动。
      }
    });
    source.addEventListener('open', () => {
      if (!lastFrameAt) setStatus('connecting', 'SSE 已连接，等待首帧');
      stopPolling();
    });
    source.addEventListener('error', () => {
      setStatus('degraded', 'SSE 断开，浏览器重连并使用轮询');
      if (Date.now() - lastFrameAt > 1500) startPolling();
    });
  };

  const api: TwinSource = {
    kind: 'api',
    clientId,
    subscribe(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    subscribePose(handler) {
      poseHandlers.add(handler);
      return () => poseHandlers.delete(handler);
    },
    subscribeStatus(handler) {
      statusHandlers.add(handler);
      handler(status);
      return () => statusHandlers.delete(handler);
    },
    async command(body) {
      const requestId = crypto.randomUUID();
      // 租约类动作（claim/release/heartbeat/takeover）不自动 claim：否则一次心跳就能白拿控制权。
      if (!['claim', 'release', 'heartbeat', 'takeover'].includes(String(body.kind))) {
        const claim = await postJson(commandUrl, { kind: 'claim', clientId, requestId: crypto.randomUUID() });
        if (!claim.ok) return { ok: false, message: String(claim.message ?? '控制权被占用'), code: claim.code, requestId: claim.requestId, control: claim.control };
      }
      const data = await postJson(commandUrl, { ...body, clientId, requestId });
      return { ok: Boolean(data.ok), message: String(data.message ?? ''), code: data.code, requestId: data.requestId ?? requestId, control: data.control };
    },
    async lease(action, body = {}) {
      const payload: Record<string, unknown> = { kind: action, clientId, requestId: crypto.randomUUID() };
      if (action === 'takeover') payload.reason = body.reason ?? '';
      try {
        const data = await postJson(commandUrl, payload);
        lastControl = (data.control as TwinControlState | null) ?? lastControl;
        return {
          ok: Boolean(data.ok),
          code: String(data.code ?? (data.ok ? 'OK' : 'LEASE_FAILED')),
          message: String(data.message ?? ''),
          control: (data.control as TwinControlState | null) ?? null,
        };
      } catch (error) {
        return { ok: false, code: 'REQUEST_FAILED', message: error instanceof Error ? error.message : String(error), control: lastControl };
      }
    },
    async ack(kind, body) {
      try {
        const url = new URL(kind === 'ack' ? 'api/alarms/ack' : 'api/alarms/unack', baseURI).toString();
        const data = await postJson(url, body);
        return { ok: Boolean(data.ok), code: String(data.code ?? (data.ok ? 'OK' : 'ACK_FAILED')), message: String(data.message ?? '') };
      } catch (error) {
        return { ok: false, code: 'REQUEST_FAILED', message: error instanceof Error ? error.message : String(error) };
      }
    },
    start() {
      if (!stopped) return;
      stopped = false;
      setStatus('connecting', '正在连接忠实运行时');
      openStream();
      watchdog = setInterval(() => {
        if (stopped) return;
        const age = lastFrameAt ? Date.now() - lastFrameAt : null;
        if (age !== null && age > 3000) {
          setStatus('stale', `最后实时帧距今 ${(age / 1000).toFixed(1)} s；旧数据仅供参考`);
          startPolling();
        } else if (age === null && status.state !== 'connecting') {
          setStatus('connecting', '等待首帧；不启用替代仿真');
        }
      }, 1000) as unknown as number;
      // 持有者自己续期：过半就发一次心跳，标签页被挂起时最多丢一次续期，租约到期自动放手。
      leaseBeat = setInterval(() => {
        if (stopped || !lastControl || lastControl.clientId !== clientId) return;
        const ttl = lastControl.leaseMs ?? 120_000;
        if ((lastControl.expiresInMs ?? ttl) > ttl * 0.5) return;
        void api.lease('heartbeat').catch(() => undefined);
      }, 5000) as unknown as number;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      stopPolling();
      if (watchdog !== null) clearInterval(watchdog);
      watchdog = null;
      if (leaseBeat !== null) clearInterval(leaseBeat);
      leaseBeat = null;
      source?.close();
      source = null;
      void postJson(commandUrl, { kind: 'release', clientId, requestId: crypto.randomUUID() }, true).catch(() => undefined);
      setStatus('offline', '数据源已停止');
    },
  };
  window.addEventListener('pagehide', () => api.stop(), { once: true });
  return api;
}
