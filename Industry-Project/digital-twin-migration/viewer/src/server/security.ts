// W6 安全基线（离线部分）：角色鉴权、会话握手、跨站约束、配置回显脱敏。
//
// 边界先说死：本文件的一切「通过」都只到 loopback + 自签证书为止，不代表现场网络、
// 现场账号体系或现场 PLC 已被验证；那是 blocked-external-input，不能拿离线绿灯冒充。
//
// 为什么用会话 Cookie 而不是每个请求带 Bearer：/api/stream 是 EventSource，
// 而 EventSource 不能自定义请求头。把令牌塞进查询串会落进访问日志与浏览器历史，
// 等于换一个地方泄。所以令牌只在 /api/session 握手时用一次，之后走 HttpOnly + SameSite=Strict
// 的会话 Cookie，浏览器对同源 fetch 与 EventSource 都会自动带上。
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export type Role = 'viewer' | 'operator' | 'engineer';

const RANK: Record<Role, number> = { viewer: 0, operator: 1, engineer: 2 };
export const ROLES = Object.keys(RANK) as Role[];

/** 命令 kind → 最低角色。takeover 是抢别人的持有权，只有工程师能做。 */
const KIND_ROLE: Record<string, Role> = {
  pause: 'operator', resume: 'operator', step: 'operator', reset: 'operator', speed: 'operator',
  claim: 'operator', release: 'operator', heartbeat: 'operator',
  takeover: 'engineer',
};
/** 读接口一律 viewer；写接口按路径给最低角色（不在表里的写路径按 engineer 处理）。 */
const WRITE_ROLE: Record<string, Role> = {
  '/api/command': 'operator',
  '/api/batch': 'operator',
  '/api/tag': 'operator',
  '/api/alarms/ack': 'operator',
  '/api/alarms/unack': 'operator',
  '/api/protocol/status': 'viewer',
  // 地址表决定「哪个仿真标签往哪台 PLC 的哪个地址写」，改它就是改现场的接线——只有工程师能动。
  '/api/protocol/config': 'engineer',
  '/api/protocol/test': 'engineer',
  '/api/protocol/write': 'engineer',
};

export interface TokenRecord { role: Role; label: string }
export interface AuthConfig {
  tokens: Map<string, TokenRecord>;
  sessionTtlMs: number;
  allowOrigins: string[];
}
export interface Session { id: string; role: Role; label: string; expiresAt: number; issuedAt: number; ip: string }

const sha256hex = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * 读令牌表。文件里只允许出现 sha256 或 `env:VAR` 引用——明文令牌不入库、不进包。
 * 一个都不给就报错：开了 --auth 却没有可用令牌，等于把服务锁死还装作有鉴权。
 */
export async function loadAuth(file: string, env: NodeJS.ProcessEnv = process.env): Promise<AuthConfig> {
  const doc = JSON.parse(await readFile(file, 'utf8')) as {
    tokens?: { label?: string; role?: string; tokenSha256?: string; tokenRef?: string }[];
    sessionTtlSec?: number;
    allowOrigins?: string[];
  };
  const tokens = new Map<string, TokenRecord>();
  for (const entry of doc.tokens ?? []) {
    const role = entry.role as Role;
    if (!ROLES.includes(role)) throw new Error(`--auth 令牌 ${entry.label ?? '?'} 的角色 ${entry.role} 不在 ${ROLES.join('/')}`);
    let hex = entry.tokenSha256 ?? null;
    if (!hex && entry.tokenRef) {
      if (!entry.tokenRef.startsWith('env:')) throw new Error(`tokenRef 只支持 env:VAR 形式，收到 ${entry.tokenRef}`);
      const secret = env[entry.tokenRef.slice(4)];
      if (!secret) throw new Error(`tokenRef ${entry.tokenRef} 指向的环境变量未设置`);
      hex = sha256hex(secret);
    }
    if (!hex || !/^[0-9a-f]{64}$/.test(hex)) throw new Error(`--auth 令牌 ${entry.label ?? '?'} 缺 tokenSha256/tokenRef`);
    tokens.set(hex.toLowerCase(), { role, label: entry.label ?? 'unnamed' });
  }
  if (!tokens.size) throw new Error('--auth 文件里没有任何可用令牌');
  return { tokens, sessionTtlMs: (doc.sessionTtlSec ?? 43200) * 1000, allowOrigins: doc.allowOrigins ?? [] };
}

export class SessionStore {
  private readonly secret = randomBytes(32);
  private readonly sessions = new Map<string, Session>();

  issue(record: TokenRecord, ip: string, ttlMs: number): Session {
    const session: Session = { id: randomBytes(16).toString('hex'), ...record, issuedAt: Date.now(), expiresAt: Date.now() + ttlMs, ip };
    this.sessions.set(session.id, session);
    return session;
  }

  /** 签名比对用 timingSafeEqual；过期即删，不靠前端自觉。 */
  resolve(cookieHeader: string | undefined, name: string): Session | null {
    const raw = (cookieHeader ?? '').split(';').map(p => p.trim()).find(p => p.startsWith(name + '='))?.slice(name.length + 1);
    if (!raw) return null;
    const [id, mac] = raw.split('.');
    if (!id || !mac || !/^[0-9a-f]{32}$/.test(id) || !/^[0-9a-f]{64}$/.test(mac)) return null;
    if (!this.equal(mac, this.sign(id))) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.expiresAt < Date.now()) {
      this.sessions.delete(id);
      return null;
    }
    return session;
  }

  revoke(id: string) {
    this.sessions.delete(id);
  }

  /** 会话值的签名算法留在Store内部：serve 侧只需要拿字符串，拿不到密钥。 */
  cookieValue(session: Session): string {
    return `${session.id}.${this.sign(session.id)}`;
  }

  count() {
    return this.sessions.size;
  }

  private sign(id: string) {
    return createHmac('sha256', this.secret).update(id).digest('hex');
  }

  private equal(a: string, b: string) {
    const left = Buffer.from(a, 'hex');
    const right = Buffer.from(b, 'hex');
    return left.length === right.length && timingSafeEqual(left, right);
  }
}

/** 令牌只在握手这一步比对；比对不过与「没有令牌」回同一个码，避免把有效令牌枚举出来。 */
export function matchToken(config: AuthConfig, bearer: string | undefined): TokenRecord | null {
  if (!bearer) return null;
  const presented = Buffer.from(sha256hex(bearer), 'hex');
  for (const [hex, record] of config.tokens) {
    if (timingSafeEqual(presented, Buffer.from(hex, 'hex'))) return record;
  }
  return null;
}

/** 角色高低只在这里比：serve 侧不重复实现一套排序，避免两边漂移。 */
export function allows(role: Role | null | undefined, need: Role): boolean {
  return Boolean(role) && RANK[role as Role] >= RANK[need];
}

export interface RequestFacts {
  method: string;
  pathname: string;
  origin?: string;
  secFetchSite?: string;
  host?: string;
  kinds?: string[];
}

/** 有些 GET 本身就是一张厂内地图（PLC 地址表/端点），值守角色不需要看到，最少给到 operator。 */
const SENSITIVE_READ: Record<string, Role> = {
  '/api/protocol/config': 'operator',
  '/api/protocol/status': 'operator',
  // 操作账本里是「谁、从哪台机器、动了哪台设备」：一张人因地图，只读观察者不该摊开看。
  '/api/audit': 'operator',
};

export function requiredRole(facts: RequestFacts): Role | null {
  if (facts.pathname === '/api/session') return null;
  if (facts.method === 'GET' || facts.method === 'HEAD') return SENSITIVE_READ[facts.pathname] ?? 'viewer';
  if (facts.method !== 'POST') return null;
  if (facts.pathname === '/api/command' || facts.pathname === '/api/batch') {
    const kinds = (facts.kinds ?? []).filter(Boolean);
    const worst = kinds.reduce<Role>((acc, kind) => {
      const need = KIND_ROLE[kind] ?? 'engineer';
      return RANK[need] > RANK[acc] ? need : acc;
    }, 'operator');
    return worst;
  }
  return WRITE_ROLE[facts.pathname] ?? 'engineer';
}

/** 跨站一律拒；同源不带 Origin 也允许（curl/服务端对拍属于这一类，靠令牌而不是浏览器身份自证）。 */
export function originDenied(facts: RequestFacts, config: AuthConfig): boolean {
  if (facts.method === 'GET' || facts.method === 'HEAD') return false;
  if (facts.secFetchSite === 'cross-site') return true;
  if (!facts.origin) return false;
  if (config.allowOrigins.includes(facts.origin)) return false;
  try {
    return new URL(facts.origin).host !== facts.host;
  } catch {
    return true;
  }
}

const SECRET_KEY = /(pass|secret|token|credential|apikey|api_key|privatekey|private_key)/i;

/**
 * 配置回显脱敏：现场工程师把 opc.tcp://user:pass@host 填进端点字段是常态，
 * 而 /api/protocol/config 谁都能 GET 时，这就是明文泄漏面。字符串里的 user:pass@ 也一并遮。
 */
export function redact<T>(value: T): T {
  if (typeof value === 'string') return (value.replace(/(:\/\/[^/@\s]+?)@/g, '://***@')) as unknown as T;
  if (Array.isArray(value)) return value.map(item => redact(item)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY.test(key) ? (item === null || item === '' ? item : '***') : redact(item);
    }
    return out as unknown as T;
  }
  return value;
}

export const isLoopback = (host: string) => host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
