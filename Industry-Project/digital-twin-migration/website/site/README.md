# 智能仓储数字孪生系统 · 展示网站

以 VibeFather「工业制造公司网站」Build Kit 的布局、颜色、字体和动效为基础，替换为**独立仿真数字孪生初版**的项目内容。负责人：Super Code Y。页面为一页式静态展示：三维工厂、能力、设备表、工艺步骤交互、场景、四视图、项目登记和下一阶段。**不是现场 PLC 在线系统。**

## 运行

使用受管 Node（项目根下也可从任意目录指定前缀）：

```bash
npm ci
npm run build
npm run dev -- --host 127.0.0.1
```

`npm run build` 执行 TypeScript 检查并在 `dist/` 生成可静态部署文件。Vite `base: './'`，不需要后端；`npm run preview -- --host 127.0.0.1` 预览生产构建。

## 离线单文件

双击 `warehouse-digital-twin-offline.html` 即可在现代浏览器以 `file://` 打开，**不必启动本地服务器**。该文件内嵌了构建产物的 JS、CSS、自托管字体、六张图和 favicon；如要重新生成，先运行 `npm run build`，再在工作区以受管 Python 执行 `scripts/build_offline.py <一个不存在的新HTML路径>`（脚本拒绝覆盖现有文件）。已使用受管 Chromium 直接对 `file://` 验证首屏、图片、工艺交互、示例附件、本地表单与390px手机端。

请勿通过浏览器隐私模式或受限预览器推断本地存储可跨次保留。`file://` 的 `localStorage` 行为随浏览器而异；当浏览器拒绝存储时，表单仍能在当前页面内演示，但关闭后记录可能消失。文件不会连接项目后端或现场 PLC。

## 内容边界

- `src/content.ts` 集中管理所有公开文字、图片路径与项目数据；`src/sections/` 实现布局与交互。
- 工艺推演只切换经项目文档核对的步骤与信号，**不计算生产节拍、效率或报价**。
- 项目资料登记与“附件”只是浏览器本地演示；没有真实上传、邮件、API 调用或项目联系人电话。请勿录入敏感图纸或真实个人资料。
- 城市、电话、项目年限未提供，网站不使用 CNC 模板中的虚构默认信息。下一阶段现场只读接入、WMS/MES 等未完成事项明确标为待验证。
- 项目事实来自上级项目 `README.md`、`DRIVE_TIMELINE.md`、`docs/DELIVERY.md`、`docs/NEXT_STAGE_OPTIMIZATION.md`；图片来源详见 `ASSETS.md`。

## 模板授权

附带 VibeFather Build Kit 的 `LICENSE.md` 标注 **CC BY-NC 4.0**。本项目站点为非商业演示时保留页脚署名；如作为企业商业宣传、客户交付或营收网站发布，须先取得 VibeFather Pro 商业使用授权。不要把这个演示站直接上线为商业官网。

## 工厂三维模型单文件（`waretwin-showsite.html`）

`waretwin-showsite.html` 是独立于上面的 React/Vite 站的单文件展示页，展示区为**真实工厂三维模型的静态视图**：
不做动画、不使用自制三维几何，视图由 viewer 的真实 `factory.glb` 离线渲染而来，三个机位（整厂 / 机器人单元 / 缠膜出料区）可切换。

```bash
node website/scripts/bake_factory_views.mjs  # 启动 viewer，用真实 factory.glb 渲染 3 个机位 → factory-views.json（WebP）
node website/scripts/build_showsite.mjs      # 注入视图与切换逻辑 → site/waretwin-showsite.html（并同步 showcase/web 副本）
```

- 视图来源：`viewer` 加载的真实场景模型 `factory.glb`（353 个场景对象、1726 个 mesh、1518 个材质），
  渲染时隐藏 viewer 的 UI 覆盖层，只截 WebGL canvas；几何、贴图与坐标均来自同一份 manifest 场景。
- 烘焙脚本会自行启动/关闭 viewer，截图缓存在 `website/scripts/.cache/factory-shots/`，可删。
- 原始页面备份在 `website/scripts/_waretwin-showsite.src.html`；`build_showsite.mjs` 以它为源重建（幂等），
  会移除内联 three.js 与旧 GLB/3D 重放段，并把“货车装货/运输”“滚动叙事”文案改为静态模型视图口径。
- 旧的 `bake_show3d.mjs` / `show3d-runtime.js` 与等轴测示意产物不再参与构建，仅作留档。
