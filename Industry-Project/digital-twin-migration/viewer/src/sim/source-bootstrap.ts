import { createApiSource, probeApi, type TwinSource } from './twin-source.js';

export type SourcePill = 'api' | 'offline' | 'locked';

export interface BootstrappedSource {
  source: TwinSource;
  /** 首帧之前顶栏胶囊该怎么写：锁上着的时候不许写成「服务挂了」。 */
  kind: SourcePill;
  detail: string;
  /** 探到过 401：此后每一次断流都优先解释成「该登录了」，因为 EventSource 的 error 事件本身分不清这两种情况。 */
  authRequired: boolean;
}

/**
 * 帧状态 → 顶栏文案。
 * 会话中途过期时 SSE 只会报连不上，而「刚才还能读、现在 401」的真相只有探测过的调用方知道，
 * 所以这里拿 authRequired 兜一下：探到过锁，就把降级说成需要登录，而不是把值班员支去看进程。
 */
export function pillKind(authRequired: boolean, state: string): SourcePill {
  if (state === 'live') return 'api';
  return authRequired ? 'locked' : 'offline';
}

export async function bootstrapSource(baseURI: string): Promise<BootstrappedSource> {
  const health = await probeApi(baseURI);
  const authRequired = health.authRequired === true;
  return {
    source: createApiSource(baseURI),
    kind: health.ok ? 'api' : authRequired ? 'locked' : 'offline',
    authRequired,
    detail: health.ok
      ? `${health.detail} · 设备 ${health.deviceCount}`
      : authRequired
        ? `运行时已启用访问控制，当前会话未登录（${health.detail}）；登录后按角色取数，未登录期间不显示任何设备状态。`
        : `接口暂不可达（${health.detail}），将自动重连；不会启用替代仿真。`,
  };
}
