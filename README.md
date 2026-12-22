# 智能仓储数字孪生系统 · 仓镜 WareTwin

工业数字孪生项目仓库：真实工厂三维场景 + 设备驱动契约 + 本地模拟驱动引擎 + 四个协同视图 + HTTP/SSE 统一接口 + 对外展示物料 + 图纸资料归档。

> 这是**本地模拟驱动**的忠实仿真初版，不是现场 PLC 已联网的生产控制系统，不替代安全 PLC、人员现场监护或功能安全评估。资产权利声明见 `Industry-Project/digital-twin-migration/THIRD_PARTY_NOTICES.md`。

## 仓库结构

```text
/
├── Industry-Project/digital-twin-migration/   # 主项目：独立部署的数字孪生系统
│   ├── viewer/                # 前端源码 + 预构建 dist + serve.mjs（唯一服务入口）
│   ├── runtime/               # 仿真引擎（场景/PLC/零件行为/Jolt 宿主）
│   ├── models/                # 真实 GLB 资产
│   ├── data/ contracts/ source/  # manifest、契约、PLC/scene/位姿数据
│   ├── tools/                 # 构建、验收、文档一致性检查脚本
│   ├── evidence/              # 可复核验收证据（JSON 报告与截图）
│   ├── docs/                  # 交付、验收、设计与展示文案文档
│   ├── showcase/              # 展示站 HTML、两段视频、PPT
│   ├── website/               # 展示站源工程（React/Vite）
│   ├── ppt_decks/ drawings/   # 演示稿与设备图纸
│   └── README.md              # 项目说明（环境变量、验收命令、边界）
├── showcase/                  # 展示视频与图纸展示截图（仓库根归档）
├── drawings/                  # 图纸资料归档（码垛机 / 厂房 CAD / 设备图纸）
├── START_VIEWER.cmd           # Windows 启动脚本
├── start-viewer.sh            # Linux / macOS / Git Bash 启动脚本
├── DEPLOY.md                  # 部署说明（运行模式、局域网、Nginx 反代、验收）
├── PACKAGE_VERIFICATION.json  # 交付包文件清单与 SHA-256
└── README.md
```

## 快速启动

环境要求：**Node.js ≥ 22.6**（`serve.mjs` 直接 import `.ts`，依赖 Node 内置类型剥离；`viewer/package.json` 的 `engines` 已声明）。Windows / Linux / macOS 均可。

```bash
# 首次运行安装依赖（jolt-physics 来自 runtime/vendor 本地包，无需外网）
cd Industry-Project/digital-twin-migration/viewer
npm install
cd ../../..

# 启动（自动检测 Node 与端口）
./start-viewer.sh          # Linux / macOS / Git Bash
START_VIEWER.cmd           # Windows
```

也可以直接启动服务：

```bash
node Industry-Project/digital-twin-migration/viewer/serve.mjs --port 4174
```

打开 <http://127.0.0.1:4174/>，四个视图：

| 视图 | 地址 | 说明 |
|---|---|---|
| 总览 | <http://127.0.0.1:4174/?view=overview> | 总览驾驶舱 |
| 巡检 | <http://127.0.0.1:4174/?view=walk> | 第一人称巡检 |
| 管控 | <http://127.0.0.1:4174/?view=control> | 设备管控 SCADA |
| 大屏 | <http://127.0.0.1:4174/?view=datawall> | 数据大屏 |

默认监听 `127.0.0.1:4174` 且默认暂停；`--auto` 启动即演，`--no-auto` 从暂停首帧开始。局域网 / 容器部署（须 `--auth`）、Nginx 反代与运行模式详见 `DEPLOY.md`。

## 展示物料（主分支已包含）

两段展示视频与两个展示网站均已在 `main` 分支，根目录 `showcase/` 与项目 `Industry-Project/digital-twin-migration/showcase/` 各存一份（内容一致）：

| 物料 | 位置 | 说明 |
|---|---|---|
| 展示视频 1 | `showcase/videos/digital-twin-showcase-90s-voiced.mp4` | 90 秒配音版，约 59.6 MB |
| 展示视频 2 | `showcase/videos/waretwin-release-film.mp4` | 发布片，约 16.4 MB |
| 展示网站 1 | `Industry-Project/digital-twin-migration/showcase/web/waretwin-showsite.html` | 单文件展示站，全内联，约 4.2 MB |
| 展示网站 2 | `Industry-Project/digital-twin-migration/showcase/web/warehouse-digital-twin-offline.html` | 单文件离线查看器，内嵌 three.js 场景，约 2.2 MB |
| PPT（主稿） | `Industry-Project/digital-twin-migration/showcase/ppt/waretwin-team-story.pptx` | 团队交付纪实：六位负责人贡献 + 项目成分，14 页、206 个动画，约 2.8 MB |
| PPT（PDF 备用） | `Industry-Project/digital-twin-migration/showcase/ppt/waretwin-team-story.pdf` | 同稿静态版，便于无动画环境放映，约 10.2 MB |
| 图纸截图 | `showcase/drawings/` | 叉车、机械臂、安全出口门、仓库墙体四张三维模型图 |

两个 HTML 与两段视频均为自包含静态文件，克隆后双击即可离线打开/播放，不依赖 CDN 或网络服务；物料规格与 SHA-256 见 `showcase/README.md` 与 `Industry-Project/digital-twin-migration/showcase/README.md`。展示站源工程位于 `Industry-Project/digital-twin-migration/website/`。

## 图纸资料

`drawings/` 归档导入的 CAD / STEP / 效果图资料，分为 `drawings/2--41：码垛机/`、`drawings/R388-大中小型厂房/`、`drawings/v13-cad-drawings/` 与 `drawings/Industry-Project/`；导入规则、排除的超大文件清单与统计见 `drawings/README.md`。该目录只是资料归档，不参与原项目构建与部署。

## 文档索引

| 文档 | 内容 |
|---|---|
| `DEPLOY.md` | 部署方式、运行模式、局域网与 Nginx 配置、验收命令、运行边界 |
| `Industry-Project/digital-twin-migration/README.md` | 项目能力、快速启动、环境变量、工艺时间线、验收结果、项目结构 |
| `Industry-Project/digital-twin-migration/docs/DELIVERY.md` | 交付与验收说明、复验结果、未验证项 |
| `Industry-Project/digital-twin-migration/docs/FINAL_AUDIT.md` | 全链路审查结论 |
| `Industry-Project/digital-twin-migration/docs/INDUSTRIAL_ACCEPTANCE.md` | 工业验收标准 |
| `Industry-Project/digital-twin-migration/docs/NEXT_STAGE_OPTIMIZATION.md` | 后续优化路线 |
| `Industry-Project/digital-twin-migration/DRIVE_TIMELINE.md` | 工艺驱动时间线 |
| `Industry-Project/digital-twin-migration/THIRD_PARTY_NOTICES.md` | 第三方资产与权利声明 |
| `showcase/README.md` | 展示物料清单与校验 |
| `drawings/README.md` | 图纸资料来源与统计 |

## 验证与一致性检查

```bash
# 文档与代码一致性（Node 版本、路径、端口、端点、基线数字）
node Industry-Project/digital-twin-migration/tools/verify-docs.mjs

# 服务健康检查（需先启动服务）
curl -s http://127.0.0.1:4174/api/health
curl -I http://127.0.0.1:4174/
```

更多模型绑定、协议环、接口契约验证脚本见 `DEPLOY.md` 与项目 README 的「验证命令」一节。交付包文件清单与 SHA-256 见根目录 `PACKAGE_VERIFICATION.json`（schema `digital-twin/package-verification@3`）。

## 判断边界（不可自动化）

- 这是**本地模拟驱动**，不是现场 PLC 遥测；界面不得表述为在线控制。真实现场地址、读写往返与网络未验证（`verified=false`）。
- 未配置鉴权与 TLS 前，不得把服务直接暴露到生产网络；默认只监听回环地址。
- 原始资产的公开再分发权以 `Industry-Project/digital-twin-migration/THIRD_PARTY_NOTICES.md` 为准；第三方开源运行库保留其自身许可。
- 性能数字仅对应验收报告中的硬件（NVIDIA RTX 5060 Laptop、1920×1080）与构建版本，不据此外推。
