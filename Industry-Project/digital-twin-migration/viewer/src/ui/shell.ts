// 共享应用外壳 —— 顶栏视图页签 / 窗口弹出菜单 / 登录会话 / 时钟 / 数据源镜像。
// 自主设计的工业控制中心外壳（非 引擎 编辑器 UI）。四个视图各自独立成页：
//   · 页签切换 = 导航到 ?view=X（整页只挂载当前视图，避免多个 WebGL 上下文相互抢资源）；
//   · 窗口菜单 = window.open('?view=X') 弹出独立浏览器窗口，可多窗同开；
//   · 所有窗口/标签连同一个后端忠实世界（serve.mjs），命令写同一世界、帧广播给所有订阅者 → 天然同步。
// 外壳只负责导航、身份镜像与状态镜像，不参与任何仿真判定。

import { probeSession, ROLE_LABEL, signIn, signOut, type Role } from './auth-session.js';
import type { SourcePill } from '../sim/source-bootstrap.js';

export type ViewId = 'overview' | 'walk' | 'control' | 'datawall';

export interface ViewMeta {
  id: ViewId;
  label: string;
  icon: string;
  desc: string;
  popout: { width: number; height: number };
}

export const VIEWS: ViewMeta[] = [
  { id: 'overview', label: '总览驾驶舱', icon: '◫', desc: '三维场景 · 资源导航 · 设备详情 · 遥测', popout: { width: 1600, height: 950 } },
  { id: 'walk', label: '第一人称巡检', icon: '⌖', desc: '真人视角走厂 · 碰撞 · 就近查看设备', popout: { width: 1440, height: 900 } },
  { id: 'control', label: '设备管控', icon: '⚙', desc: 'SCADA 设备矩阵 · 关节/标签 · 忠实指令', popout: { width: 1500, height: 940 } },
  { id: 'datawall', label: '数据大屏', icon: '▦', desc: '值班墙 · KPI · 趋势 · 告警 · 分类', popout: { width: 1920, height: 1080 } },
];

export const VIEW_IDS = VIEWS.map(view => view.id) as ViewId[];

export function parseView(search: string): ViewId {
  const raw = new URLSearchParams(search).get('view');
  return (VIEW_IDS as string[]).includes(raw ?? '') ? (raw as ViewId) : 'overview';
}

function el<T extends HTMLElement>(id: string) {
  return document.getElementById(id) as T | null;
}

function viewURL(view: ViewId, keepMode: boolean): URL {
  const url = new URL(location.href);
  url.searchParams.set('view', view);
  if (!keepMode || view !== 'overview') url.searchParams.delete('mode');
  return url;
}

export interface Shell {
  readonly view: ViewId;
  /** 视图数据源确认后镜像到顶栏（与 dashboard.setSource 同一文案/同一元素）。 */
  setSource(info: { kind: SourcePill; detail: string }): void;
}

export function createShell(view: ViewId): Shell {
  // 页签：标记当前视图，点击导航。
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view-tab]'));
  for (const tab of tabs) {
    const id = tab.dataset.viewTab as ViewId;
    tab.setAttribute('aria-selected', String(id === view));
    tab.addEventListener('click', () => {
      if (id === view) return;
      location.assign(viewURL(id, true).toString());
    });
  }

  // 顶栏下拉（窗口菜单 / 登录面板）共用一套开合：同一时刻只开一个，点面板内部不收起，Escape 收起。
  const dropdowns: Array<{ close(): void; owns(target: Node): boolean }> = [];
  function registerDropdown(btn: HTMLButtonElement | null, panel: HTMLElement | null) {
    if (!btn || !panel) return null;
    const close = () => {
      if (panel.hidden) return;
      panel.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    };
    btn.addEventListener('click', event => {
      event.stopPropagation();
      const opening = panel.hidden;
      for (const other of dropdowns) other.close();
      if (!opening) return;
      panel.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
    });
    dropdowns.push({ close, owns: target => panel.contains(target) });
    return { close };
  }
  document.addEventListener('click', event => {
    const target = event.target as Node;
    for (const dd of dropdowns) if (!dd.owns(target)) dd.close();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') for (const dd of dropdowns) dd.close();
  });

  // 窗口菜单：动态生成四个视图条目（名称 + 说明 + 弹出按钮）。
  const menu = el<HTMLDivElement>('window-menu');
  const menuDd = registerDropdown(el<HTMLButtonElement>('window-menu-btn'), menu);
  if (menu) {
    const head = document.createElement('div');
    head.className = 'ab-menu-head';
    head.textContent = '弹出独立窗口 · 共享同一忠实后端，实时同步';
    menu.append(head);
    for (const meta of VIEWS) {
      const item = document.createElement('div');
      item.className = 'ab-menu-item';
      item.setAttribute('role', 'menuitem');
      const text = document.createElement('div');
      const name = document.createElement('span');
      name.textContent = `${meta.icon} ${meta.label}`;
      const desc = document.createElement('small');
      desc.textContent = meta.desc;
      text.append(name, desc);
      const pop = document.createElement('button');
      pop.type = 'button';
      pop.textContent = '弹出窗口';
      pop.addEventListener('click', event => {
        event.stopPropagation();
        const { width, height } = meta.popout;
        window.open(viewURL(meta.id, false).toString(), `dt-${meta.id}`, `width=${width},height=${height},menubar=no,toolbar=no,location=no,status=no`);
        menuDd?.close();
      });
      item.append(text, pop);
      item.addEventListener('click', () => {
        if (meta.id !== view) location.assign(viewURL(meta.id, true).toString());
        else menuDd?.close();
      });
      menu.append(item);
    }
  }

  // 登录会话：只有服务端上了锁（--auth）才现形。
  // 没上锁却挂一个「登录」按钮，等于暗示值班员此刻的数据来路不明 —— 连不上这件事归数据源胶囊说，不归这里说。
  const authBox = el<HTMLElement>('auth-box');
  const authBtn = el<HTMLButtonElement>('auth-toggle');
  const authPanel = el<HTMLElement>('auth-panel');
  const authForm = el<HTMLFormElement>('auth-panel');
  const authInput = el<HTMLInputElement>('auth-token');
  const authSubmit = el<HTMLButtonElement>('auth-submit');
  const authHint = el<HTMLElement>('auth-hint');
  const authError = el<HTMLElement>('auth-error');
  const authRole = el<HTMLElement>('auth-role');
  const authOut = el<HTMLButtonElement>('auth-signout');
  registerDropdown(authBtn, authPanel);
  const HINT_TEXT = authHint?.textContent ?? '';
  // 静止文案只在 HTML 里写一次：失败后把按钮改成另一个词，等于偷偷改了控件的名字。
  const SUBMIT_TEXT = authSubmit?.textContent ?? '';

  const setBusy = (busy: boolean) => {
    if (!authSubmit) return;
    authSubmit.disabled = busy;
    authSubmit.setAttribute('aria-busy', String(busy));
    authSubmit.textContent = busy ? '握手中' : SUBMIT_TEXT;
  };
  const showError = (text: string) => {
    if (!authError) return;
    authError.textContent = text;
    authError.hidden = false;
  };
  const clearError = () => {
    if (!authError) return;
    // 连文案一起清掉：只藏起旧错误，下一次提交时读屏会把上一条又念一遍，探针也会以为它已经换了原因。
    authError.textContent = '';
    authError.hidden = true;
  };
  const paintSigned = (info: { role: Role; label: string }) => {
    if (authBox) authBox.hidden = false;
    if (authBtn) authBtn.hidden = true;
    if (authPanel) authPanel.hidden = true;
    if (authHint) authHint.textContent = HINT_TEXT;
    clearError();
    if (authRole) {
      authRole.hidden = false;
      authRole.textContent = `${info.label || '已登录'} · ${ROLE_LABEL[info.role] ?? info.role}`;
      authRole.title = '本窗口的每一次写操作都以这个身份记账。交班时点「收工」把会话交回去。';
    }
    if (authOut) {
      authOut.hidden = false;
      authOut.disabled = false;
      authOut.textContent = '收工';
    }
  };
  const paintLocked = () => {
    if (authBox) authBox.hidden = false;
    if (authRole) authRole.hidden = true;
    if (authOut) authOut.hidden = true;
    if (authBtn) authBtn.hidden = false;
  };

  void probeSession().then(info => {
    if (!info || !info.auth) return;
    if (info.signedIn && info.role) paintSigned({ role: info.role, label: info.label ?? '' });
    else paintLocked();
  });

  authInput?.addEventListener('input', clearError);
  authForm?.addEventListener('submit', event => {
    event.preventDefault();
    const token = authInput?.value ?? '';
    if (!token.trim()) {
      showError('令牌不能为空。');
      authInput?.focus();
      return;
    }
    setBusy(true);
    void signIn(token).then(result => {
      setBusy(false);
      if (!result.ok || !result.session) {
        showError(result.message || '握手没有被接受，请核对令牌。');
        authInput?.select();
        return;
      }
      // 握手成功就整页重载：位姿流、设备矩阵、告警账本都要带着新 Cookie 重新起一遍。
      // 逐模块热接身份会出现「半新半旧」的画面，那种状态在验收时最难解释。
      if (authHint) authHint.textContent = `已握手 · ${ROLE_LABEL[result.session.role] ?? result.session.role}，正在载入数据`;
      window.setTimeout(() => location.reload(), 400);
    });
  });
  authOut?.addEventListener('click', () => {
    if (!authOut) return;
    authOut.disabled = true;
    authOut.textContent = '收回中';
    void signOut().then(result => {
      if (!result.ok) {
        authOut.disabled = false;
        authOut.textContent = '收工';
        showError(result.message || '会话没能收回。');
        return;
      }
      location.reload();
    });
  });

  // 顶栏时钟：本地时间 HH:MM:SS（值班墙看墙钟，仿真时钟在各视图内单独显示）。
  const clock = el('appbar-clock');
  const pad = (n: number) => String(n).padStart(2, '0');
  const tickClock = () => {
    if (!clock) return;
    const d = new Date();
    clock.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  tickClock();
  window.setInterval(tickClock, 1000);

  return {
    view,
    setSource(info) {
      const mode = el('source-mode');
      const link = el('source-link');
      if (mode) {
        mode.textContent = info.kind === 'api'
          ? '接口驱动（独立忠实运行时）'
          : info.kind === 'locked'
            ? '运行时已上锁（等待登录，不启用替代仿真）'
            : '数据断线或陈旧（不启用替代仿真）';
        mode.classList.toggle('sim', true);
      }
      if (link) {
        link.textContent = info.kind === 'api' ? '接口：已连接' : info.kind === 'locked' ? '接口：需要登录' : '接口：未连接';
        link.classList.toggle('offline', info.kind === 'offline');
        link.classList.toggle('locked', info.kind === 'locked');
        link.title = info.detail;
      }
    },
  };
}