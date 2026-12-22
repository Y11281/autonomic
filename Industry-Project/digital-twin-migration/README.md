# 智能仓储数字孪生系统

独立部署的工业数字孪生项目，包含整座工厂三维场景、内置 PLC/设备行为/Jolt 物理仿真、统一后端接口和四个协同视图。不依赖外部工业编辑器框架、在线服务或 CDN，不以第三方框架为产品品牌。

> 当前定位：**工业级忠实仿真初版**。它不是现场 PLC 已联网的生产控制系统，不替代安全 PLC、人员现场监护或功能安全评估。资产权利声明见 `THIRD_PARTY_NOTICES.md`。

## 已交付能力

- **总览驾驶舱 / 第一人称巡检 / 设备管控 SCADA / 数据大屏**：共享同一世界、统一帧契约、时钟和数据质量，可弹出独立窗口。
- **独立运行时**：直接读取迁移 scene、PLC、设备行为与 Jolt，不加载外部编辑器、开发服务器 SSR 或预录轨迹。
- **真实资产**：353 个场景实例、180 条模型记录、177 个可解析 GLB；8 链转运设备已精修，7 链设备保持原几何并单独复核。
- **完整工艺驱动**：关节、整机位姿、传感器、灯、链条/滚筒效果、货物和缠膜均来自同一仿真帧；暂停时不会按墙钟继续前进。
- **无重复货物渲染**：静态展示树不再绘制 authored 动态货物副本，1053 件初始货物只由实时物理帧驱动；巡检碰撞树同步排除静态副本。
- **工业数据可信度**：周期号、数据质量、单位、命令审计、单写者控制权、断线/stale 提示和自动恢复；正式模式不启用替代假驱动。
- **交互与可访问性**：设备定位、筛选、协议页、暂停/继续/单步/复位、键盘操作、命令接受/拒绝反馈。
- **协议适配基础**：Modbus TCP / OPC UA 与 loopback 验证；真实现场地址表仍为空且 `verified=false`。

## 快速启动

环境：Node.js ≥ 22.6（`serve.mjs` 直接 import `.ts`，依赖 Node 内置类型剥离；20.x 会在启动时失败，`viewer/package.json` 的 `engines` 已声明）；Windows / Linux / macOS 均可。正式验收与交付必须全量构建，不能使用 `--code-only`。

```bash
# 仅第一次需要安装依赖
cd viewer
npm install
cd ..

# 启动（二选一，脚本会自动检测 Node 与端口）
start.bat            # Windows
./start.sh           # Linux / macOS
```

也可以直接起服务：

```bash
cd viewer
node serve.mjs --port 4174
```

打开：

- 总览：<http://127.0.0.1:4174/?view=overview>
- 巡检：<http://127.0.0.1:4174/?view=walk>
- 管控：<http://127.0.0.1:4174/?view=control>
- 大屏：<http://127.0.0.1:4174/?view=datawall>

验收或低负载手动操作可使用 `node serve.mjs --no-auto`，从暂停首帧开始。默认服务监听回环地址；未配置鉴权/TLS 前，不得把 `--host 0.0.0.0` 当作安全生产部署。

`viewer/dist` 由 `serve.mjs` 托管，页面必须与统一后端连接。无后端时只显示断线与重连状态，不启用另一套本地假仿真；不能用 `file://` 代替 HTTP。

### 环境变量（全部可选）

所有路径均相对仓库根解析，克隆到任意机器无需改代码。完整模板见 `.env.example`。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DT_PORT` | `4174` | HTTP 端口 |
| `DT_HOST` | `127.0.0.1` | 监听地址（局域网需 `0.0.0.0` + 鉴权 + TLS） |
| `DT_DATA_DIR` | `./data` | 数据目录 |
| `DT_LOG_DIR` | `./logs` | 日志与状态目录 |
| `DT_STATE_FILE` | `./logs/state/runtime.json` | 运行状态文件（运行时自动生成，可缺省） |
| `DT_AUDIT_FILE` | `./logs/audit/operations.jsonl` | 操作账本 |
| `DT_FIELD_ADDRESSES` | `./data/field-addresses.json` | 现场地址表（可缺省） |
| `DT_AUTH_FILE` | 空 | 可选鉴权；空 = 环回免鉴权 |
| `DT_TLS_CERT` / `DT_TLS_KEY` | 空 | 可选 TLS 证书 |

> 若依赖尚未安装，启动脚本会提示执行 `cd viewer && npm install`；`npm install` 会自动读取 `viewer/package.json` 中指向 `runtime/vendor/` 的本地依赖包，无需额外配置。

## 工艺时间线

- 首帧 **1053 件**：964 箱 + 89 托；后续新生 **211 箱**，终态 **1264 件**。
- 每托 **5 箱/层 × 3 层 = 15 箱**，两排组成一层；供给叉车与上架叉车分工不同。
- 货架静态库存为 **810 箱 + 55 托**；38 个初始实体有工艺运动，不能把所有初始货物都视为永久静止。
- 最后新箱约 1050.267 s，最后设备事件约 1059.067 s。自然故事结束后可按显式演示循环忠实复位重演。
- 完整依据：`DRIVE_TIMELINE.md`。

## 主要验收结果

| 验收 | 实测结果 | 证据 |
|---|---|---|
| 独立构建与运行时来源 | 9/9；无开发 SSR、外部编辑器或 CDN 生产依赖 | `evidence/independent-build-verification.json` |
| 独立运行时差分（现有证据） | 90 s / 106,935,530 checks / 0 failures / maxAbsDelta=0 | `evidence/parity-independent-runtime.json` |
| 历史长跑记录（证据缺失） | 曾记录 1400 s / 1,841,432,979 checks；当前仓库没有对应的 1400 s 产物，引用前必须先重跑 | `evidence/independent-build-verification.json`（仅 detail 字符串） |
| 全设备同钟位置 | 11 个里程碑（2–110 s），每个 97 个可视链节、缺失 0、最大差 0.0001 m | `evidence/matched-playwright-2.json`、`evidence/matched-playwright-110.json`、`evidence/matched-playwright-summary.json` |
| 全设备同钟朝向 | 25/58/110 s 各 97 个链节，最大角度差约 5.96e-8 rad | `evidence/matched-playwright-25.json`、`evidence/matched-playwright-58.json`、`evidence/matched-playwright-110.json` |
| 八槽效果层 | 209,656 checks / 0 failures / maxAbsDelta 1e-5 | `evidence/parity-rig-appliers.json` |
| 货物与缠膜 | 1053 件实例矩阵、55 条首步缠膜矩阵通过；无无效颜色数值 | `evidence/industrial-browser-acceptance.json` |
| 模型结构 | 177/177 可读、0 结构错误；12 个 unlit 项均已解释 | `evidence/model-audit-industrial.json`、`evidence/unlit-material-review.json` |
| 整厂无损去重 | 239.7 MB → 69.3 MB；图片 1109→51、纹理 1110→51；节点/网格/字节载荷一致 | `evidence/factory-dedup-verification.json` |
| 重复货物修复 | 243 个静态副本不可见、实时货物 1053 件、巡检动态碰撞体 0；90 秒差分 106,935,530/0/0 | `evidence/cargo-region-verification.json`、`evidence/cargo-dedup-runtime-parity-90.json` |
| 真实 GPU | 交付物 NVIDIA RTX 5060 Laptop，1920×1080：中位约 238 FPS、1% low 约 80 FPS，约 659 绘制调用 | `evidence/industrial-browser-acceptance.json` |
| 统一 API | 44/44 | `evidence/industrial-api-acceptance.json` |
| 真实交互 | 21/21；键盘、单步、复位、四视图同步 | `evidence/industrial-interaction-acceptance.json` |
| 故障恢复 | 13/13；真实停服、重连、复位竞态与非法输入 | `evidence/fault-recovery-acceptance.json` |
| 交付物哈希复验 | 2,448 个文件；不匹配 0、缺失 0、额外 0 | `evidence/delivery-hash-verification-v13-pre.json` |

验收值对应报告中的 `dt-build`、硬件和场景，不据此推断其他设备或现场环境也具有相同性能。

## 项目结构

```text
digital-twin-migration/
├── contracts/          # 驱动、标签、工业验收和现场绑定契约
├── data/               # manifest 与空现场地址表
├── models/             # 真实 GLB；factory.glb 已烘焙实例变换
├── runtime/
│   ├── engine/         # 仿真引擎源码（场景/PLC/零件行为/Jolt 宿主）
│   └── vendor/         # 第三方依赖包（Jolt 物理，MIT）
├── source/             # catalog、PLC、scene 与位姿数据（数据权威）
├── viewer/
│   ├── src/            # 四视图、统一数据源、渲染和协议适配
│   ├── dist/           # 全量构建产物（可直接部署）
│   ├── build.mjs       # 正式资产校验与构建
│   └── serve.mjs       # 静态托管、统一 API、SSE 和仿真服务
├── tools/              # parity、资产、API、交互、故障与交付验证
├── evidence/           # 可复核验收证据
├── docs/               # 验收、交付、设计与展示文案文档
├── showcase/           # 展示站 HTML、两段展示视频、PPT
├── website/            # 展示站源工程（React/Vite）与离线构建脚本
├── ppt_decks/          # 演示稿源文件
├── drawings/           # 设备三视图与图纸
├── start.bat / start.sh  # 跨平台启动脚本
├── .env.example        # 环境变量模板
└── README.md
```

## 验证命令

```bash
node tools/verify-independent-build.mjs
node tools/verify-drive-timeline.mjs
node tools/parity-rig-appliers.mjs --skip-record
node tools/verify-industrial-api.mjs
node tools/verify-industrial-browser.mjs
node tools/verify-industrial-interactions.mjs
node tools/verify-fault-recovery.mjs
python tools/audit_glb_structure.py . evidence/model-audit-industrial.json
```

浏览器测试一次只运行一套 scratch Chrome，结束后自动关闭；请先启动 `viewer/serve.mjs --no-auto`。故障测试使用自己的 4180 服务并自动停止，不操作其他服务或用户浏览器。

## 边界与后续

- 真实现场 PLC 地址、现场网络与读→写→读验证尚未提供，不能由 loopback 推断。
- 全部资产公开再分发权以 `THIRD_PARTY_NOTICES.md` 中的权利人声明为准；第三方开源运行库仍保留其自身许可。
- WMS、OEE、预测性维护、多产线和照片级渲染不属于本次已完成能力，后续方案见 `docs/NEXT_STAGE_OPTIMIZATION.md`。
- **全链路审查**：`docs/FINAL_AUDIT.md`。
- 最终交付与交付物复验记录见 `docs/DELIVERY.md` 与根目录 `PACKAGE_VERIFICATION.json`。
