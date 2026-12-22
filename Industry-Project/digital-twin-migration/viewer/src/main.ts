// 视图路由器 —— 工业控制中心入口。
// 读 ?view=（默认 overview），挂载共享外壳 + 当前视图；其余视图保持 hidden。
// 每个视图独立成页（页签导航 / 窗口弹出都走 ?view=），整页只挂载一个视图：
//   · overview / walk 需要三维（加载真实迁移工厂 GLB + 忠实驱动帧）；
//   · control / datawall 是纯二维遥测台，不加载三维，省 GPU/内存，可多窗同开。
// 数据层（sim/ · live · dashboard · markers · cargo · drive-contract）全部复用，驱动效果不变。
import { createShell, parseView, type ViewId } from './ui/shell.js';

const view: ViewId = parseView(location.search);
const shell = createShell(view);

// 只显示当前视图，其余隐藏（DOM 静态存在，切换即整页导航重新挂载）。
for (const section of Array.from(document.querySelectorAll<HTMLElement>('.view'))) {
  section.hidden = section.dataset.view !== view;
}

function fatal(error: unknown) {
  console.error('[dt-router] 视图挂载失败', error);
  const text = error instanceof Error ? error.message : String(error);
  const host = document.querySelector<HTMLElement>(`.view[data-view="${view}"]`);
  if (!host) return;
  const box = document.createElement('div');
  box.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;padding:40px;text-align:center;color:#ffcfbb;font-size:12px;line-height:1.6;background:#0a1422';
  box.textContent = `视图「${view}」加载失败：${text}\n请确认真实迁移资产已完成，并重新运行 npm run build。`;
  host.append(box);
}

async function mount() {
  switch (view) {
    case 'overview': {
      const { mountOverview } = await import('./views/overview.js');
      await mountOverview();
      break;
    }
    case 'walk': {
      const { mountWalk } = await import('./views/walk.js');
      await mountWalk(shell);
      break;
    }
    case 'control': {
      const { mountControl } = await import('./views/control.js');
      await mountControl(shell);
      break;
    }
    case 'datawall': {
      const { mountDatawall } = await import('./views/datawall.js');
      await mountDatawall(shell);
      break;
    }
  }
}

void mount().catch(fatal);