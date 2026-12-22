// 会话握手 —— 把「令牌」换成「浏览器持有的 HttpOnly Cookie」。
//
// 为什么不能省这一步：/api/stream 是 EventSource，发不出 Authorization 头，服务端只能靠 Cookie 认人。
// 因此登录必须是真正的 POST /api/session，让 Set-Cookie 落到浏览器；此后所有窗口/标签的帧流都带得上身份。
// 令牌本身不留痕：不写 localStorage、不进 URL（URL 会进历史与访问日志），只在一次请求的内存里存在。

export type Role = 'viewer' | 'operator' | 'engineer';

export interface AuthSession {
  role: Role;
  label: string;
  expiresAt: number;
}

export interface AuthResult {
  ok: boolean;
  code: string;
  message: string;
  session: AuthSession | null;
}

/** 顶栏显示用：角色名说清「能做什么」，而不是只报一个英文档位。 */
export const ROLE_LABEL: Record<Role, string> = {
  viewer: '只读观察',
  operator: '设备操作',
  engineer: '工程配置',
};

async function call(method: 'POST' | 'DELETE', token?: string): Promise<AuthResult> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token.trim()}`;
  let res: Response;
  try {
    res = await fetch('api/session', { method, headers, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000) });
  } catch (error) {
    return { ok: false, code: 'NETWORK', message: `握手请求没到服务端（${error instanceof Error ? error.message : String(error)}）`, session: null };
  }
  const data = await res.json().catch(() => ({} as Record<string, unknown>));
  const role = String(data.role ?? '') as Role;
  if (res.ok && method === 'POST' && ROLE_LABEL[role]) {
    return {
      ok: true,
      code: String(data.code ?? 'OK'),
      message: `${String(data.label ?? '已登录')} · ${ROLE_LABEL[role]}`,
      session: { role, label: String(data.label ?? ''), expiresAt: Number(data.expiresAt ?? 0) },
    };
  }
  if (res.ok) return { ok: true, code: String(data.code ?? 'OK'), message: method === 'DELETE' ? '会话已收回' : '已握手', session: null };
  return { ok: false, code: String(data.code ?? `HTTP_${res.status}`), message: String(data.message ?? `接口返回 HTTP ${res.status}`), session: null };
}

export function signIn(token: string): Promise<AuthResult> {
  if (!token.trim()) return Promise.resolve({ ok: false, code: 'TOKEN_REQUIRED', message: '令牌不能为空', session: null });
  return call('POST', token);
}

export function signOut(): Promise<AuthResult> {
  return call('DELETE');
}

export interface SessionProbe {
  auth: boolean;
  signedIn: boolean;
  role: Role | null;
  label: string | null;
}

/**
 * 问一次「服务端有没有上锁 + 这把浏览器是什么身份」。
 * 返回 null 表示问不到（服务没起或断网），此时顶栏不该提示登录：登录控件缺席比缺席误导更诚实，
 * 连不上这件事由数据源状态胶囊去说。
 */
export async function probeSession(): Promise<SessionProbe | null> {
  try {
    const res = await fetch('api/session', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    const role = ROLE_LABEL[String(data.role ?? '') as Role] ? (String(data.role) as Role) : null;
    return { auth: data.auth === true, signedIn: data.signedIn === true, role, label: data.label == null ? null : String(data.label) };
  } catch {
    return null;
  }
}
