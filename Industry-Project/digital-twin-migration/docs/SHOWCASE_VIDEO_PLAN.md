# 智能仓储数字孪生系统 · 展示视频制作路径方案

> 本文件分两部分：第一至四章由创意定「拍什么、为什么这么拍」；技术制片在同一文件后续章节补「怎么拍、什么管线、几个里程碑、风险在哪」。

## 一、目标与成片规格

### 1.1 给谁看、要达成什么

**主用途推荐：面向工业客户与评审方的发布／验收片**，投放在评审会开场、销售邮件与官网首屏。

理由：项目本身定位为可复核的演示与验收系统，服务工业客户、评审方以及值班、巡检、设备诊断场景（README.md:3、README.md:9；docs/UI_DESIGN.md:9-12）；此前两版成片也都是发布片形态（evidence/promo/README.md:1-33）。这类观众不看功能清单，只看三件事：像不像真的、能不能复核、敢不敢交付。

看完要推动的三个动作：记住「智能仓储数字孪生系统」这个名字；相信画面来自真实仿真而非预录；清楚知道边界，并愿意约一次演示。

### 1.2 成片规格

| 项 | 推荐值 | 理由 |
|---|---|---|
| 主用途 | 发布／验收片，会议开场、邮件与官网嵌入 | 与项目定位及既有两版成片一致 |
| 时长 | 90 s（±2 s），13 镜 | 展开段跟一件货走完进料到上架要 46 s 画面、证明段要 25 s；比上一版 75 s 多出的 15 s 全部给证明，不注水 |
| 画幅 | 1920×1080，16:9，方形像素 | 两版成片均为 1920×1080（ffprobe 本轮实测）；viewer 性能验收视口也是 1920×1080，全片按 1080p 原生渲染，不做 4K 超分 |
| 帧率 | 30 fps | 仿真按 1/60 s 固定步推进（viewer/src/sim/scene-world.ts:215-220），30 fps 每帧恰好 2 步 |
| 语言 | 简体中文旁白 + 中文硬字幕，另出无字幕 clean 版 | 目标观众是中文工业客户；clean 版留给英文字幕与二次剪辑 |
| 配音 | 有旁白，建议真人录音 | 本机只有离线 SAPI 机械音，没有自然中文 TTS，SAPI 仅作内部粗剪 |
| 编码 | H.264 High、yuv420p，CRF 16–18（约 8 Mbps），AAC-LC 192 kbps / 48 kHz | 上一版 60 s 成片实测总码率 531 kbps（本次 ffprobe：bit_rate=531068），UI 小字会糊 |
| 响度 | −16 LUFS integrated，真峰值 ≤ −1.5 dBTP | Web 与会议室通用；loudnorm 本机已实测可用 |
| 字幕 | 硬字幕，安全区 5%，字高 ≥ 54 px（画面 1/20），单行 ≤ 18 字 | 保证手机竖屏可读；上一版 11 px 级 UI 字不可读 |
| 交付版本 | 主片 90 s；派生 45 s 前导版与 15 s 竖屏版（按需） | 同一素材库裁剪，不重复拍摄 |

### 1.3 换成别的用途要变什么

| 用途 | 要变的东西 |
|---|---|
| 展会循环播放 | 去旁白、改纯字幕驱动（现场嘈杂）；压到 45–60 s 且首尾可环接；第 1 秒就出动作，不放主标 |
| 管理层汇报 | 证据段提到前 20 s；旅程压到 20 s；加一页「边界与下一步」；总长 60 s |
| 技术评审／验收 | 13 镜保留，但每镜加证据文件角标；允许分章到 3 min，不删术语 |
| 社媒竖屏 | 9:16 重新构图、主体居中、字号加大，15–30 s；分镜需重排并逐帧重拍 |

## 二、核心信息与叙事线

### 2.1 观众看完要记住的三件事

1. **一个世界，四种用法。** 总览驾驶舱、第一人称巡检、设备管控、数据大屏共享同一后端世界与统一帧契约，不是四个各跑各的应用（README.md:9；docs/UI_DESIGN.md:9-12）。
2. **一件货真的走完全程。** 首帧 1053 件（964 箱 + 89 托）到终态 1264 件，期间 13 次完成出料（共请求 14 次，最后一次停在等待）、39 次整层拾取、12 趟上架、2 趟空托补给，全部由内置 PLC 节拍驱动（README.md:71；evidence/drive-timeline-verification.json）。
3. **数字可以复核。** 90 仿真秒 106,935,530 次校验 0 失败，全故事 1,841,432,979 次；断线只标 stale，不造假数据（evidence/parity-independent-runtime.json；evidence/independent-build-verification.json；evidence/fault-recovery-acceptance.json）。

### 2.2 四段结构与时长

| 段落 | 时长 | 目的 | 期望观众产生的判断 |
|---|---|---|---|
| 开场 | 0–14 s（14 s） | 用一个真实动作抓人，再把镜头拉出到整厂规模 | 「真实仿真驱动，不是人工摆拍」 |
| 展开 | 14–60 s（46 s） | 跟着一件货走完进料、排层、码垛、缠膜、转盘、上架 | 「流程是通的，节拍来自 PLC」 |
| 证明 | 60–85 s（25 s） | 四视图、第一人称、证据数字、断线诚实 | 「可看、可查、可交付」 |
| 收尾 | 85–90 s（5 s） | 落品牌与边界 | 「记住名字，也知道边界」 |

### 2.3 旁白与字幕口径

- 旁白全片 13 句，每镜至多 1 句；每句不超过 20 字，按 4.5 字/秒配时，单句时长必须 ≤ 镜头时长 − 0.3 s。
- 校验次数与货物件数只上屏、不进旁白；旁白只念动作、时长与结论（角度、高度这类物理量可以念）。
- 变速镜头的角标必须同时写出仿真窗口与倍率（S04 0.5×、S05 0.5×、S06 2×、S08 四段 1:1），否则一律按 1:1 拍。
- 术语降级：`Shift`、`WrapDone`、`TurnCmd`、`Step30` 只进小号等宽角标，不进主标、不进旁白。
- 主标只讲人能一口说完的事：「一件货，走完一座工厂」「一个世界，四种用法」。
- 仿真秒只作角标出现，且只挂在对应工艺镜头上，不做全片时间码。

**红线（任何版本都不得出现）：**

- 不说现场 PLC 已联网、是实时生产系统（README.md:138-139；docs/INDUSTRIAL_ACCEPTANCE.md:10-11）。
- 不说替代安全 PLC、人员监护或经功能安全评估（README.md:5；docs/INDUSTRIAL_ACCEPTANCE.md:12）。
- 不说已具备 WMS、OEE、预测性维护、多产线、照片级渲染（README.md:140；docs/DELIVERY.md:10）。
- 不引用 ISO／IEC／ISA／WCAG／OPC 认证或标准符合（docs/INDUSTRIAL_ACCEPTANCE.md:3、:30）。
- 不把 1053／1264 件说成吞吐或 OEE（docs/INDUSTRIAL_ACCEPTANCE.md:56）。
- 不用「88.6 s 上货架」替代 Step 30 放托完成（DRIVE_TIMELINE.md:165、:171）。
- 不把 1400 s 后的复位重演说成工艺本体行为（DRIVE_TIMELINE.md:146）。
- 不写「中位 120 FPS／1% low 60 FPS」：README.md:90 引用的日志不在仓库（本次 `ls` 已确认缺失）；可用的是 evidence/industrial-browser-acceptance.json 的 238／80，且仅对应 RTX 5060 笔记本、1920×1080 与 build 2026-11-23T02:43。

## 三、分镜脚本

拍摄前提：

- 全部三维镜头在 overview 视图拍：只有它把相机暴露给脚本（`window.twin.camera`／`controls.target`／`render()`，viewer/src/views/overview.ts:1093-1104）；巡检、管控、大屏的相机没有脚本入口（viewer/src/views/walk.ts:233-239）。S03、S12 改用数据大屏的纯 2D 值班墙，默认不加载三维，不需要相机（viewer/src/views/datawall.ts:4）。
- 每个镜头用 `pause` + `step(0.5 s)`（或按 1/60 s 整数倍批量推进）把世界定到目标仿真秒再截图，不用墙钟等待（viewer/src/sim/scene-world.ts:215-220、:467-475）。
- 顶栏墙钟会暴露抓图时刻，除 S12 保留右侧数据源胶囊外一律遮掉；调试勾选态与弹出窗口同样不入画。用 B 收场景面板、C 收数据舱、F 进大屏模式压掉多余 UI（viewer/src/views/overview.ts:619-623、:699-703、:715-719）。
- 路线代号：**A** 逐帧渲染（定仿真秒 + 定机位 + 截图合帧）；**B** 实时录屏（系统浏览器走真 GPU 实录）；**C** 图形包装页（排版页截图后合成）。

| 镜号 | 时间码 | 画面（视图 · 机位 · 主体 · 运动） | 屏幕文字／字幕 | 旁白 | 数据点 | 工艺节拍 | 路线 |
|---|---|---|---|---|---|---|---|
| S01 | 00:00–00:06（6 s） | overview；码垛站 pt_162 侧前方约 2 m、离地 1.2 m 仰拍；机器人首次整层真空吸盘夹起一层 5 箱，横移下放；镜头随臂上升并后拉 1.5 m | 主标「一件货，走完一座工厂」；角标「整层拾取 · 5 箱/层」 | 一件货，从进厂到上架。 | 5 箱/层（3 层成托 15 箱） | 23.98–25.23 s（首次 Pick→Place） | A（1:1） |
| S02 | 00:06–00:14（8 s） | overview；从臂侧 3 m 拉高拉远到全厂高空，打开「货物流动」；机械臂、输送线、货架、两台叉车依次入画 | 「353 个场景实例 · 177 个可解析模型」；右下小字「整厂无损去重 239.7 MB → 69.3 MB」 | 一座厂，全部由真实迁移资产构成。 | 353／180／177；239.7→69.3 | 0.5–8.5 s（首帧起） | A |
| S03 | 00:14–00:20（6 s） | datawall 2D；停在首帧，2 倍裁切「实时货物 · 当前场内货物总数」KPI（viewer/src/views/datawall.ts:60-61），数字 1053 落定后轻微推近，全程不加载三维 | 「首帧 1053 件（964 箱 + 89 托）」 | 货还没动，先数一遍。 | 1053／964／89 | 0.02 s（首帧） | A（2D 截图 + 后期放大） |
| S04 | 00:20–00:28（8 s） | overview；机位贴输送面 1.5 m 高、沿柔性线侧向平移跟随箱流；两箱直行、三箱转向，链转移把两排压成一层；0.5× 慢放覆盖 20.0–24.0 s | 「2 直箱 + 3 转向箱 = 5 箱/层」；角标「SIM 20.0 → 24.0 · 0.5×」 | 两箱直行，三箱转向，五箱一层。 | 5 箱/层 | 20.0–24.0 s（含 23.98 s layerDone） | A（0.5× 慢放） |
| S05 | 00:28–00:36（8 s） | overview；码垛站 3 m 外低机位、仰角约 20°；取第三次完整循环（Pick→横移→Place→回 0），0.5× 慢放覆盖 74.0–78.0 s；镜头跟横移 1.2 m 后定住 | 「整层拾取，不逐箱搬运」；角标「SIM 74.00 → 78.00 · 0.5×」（动作 74.23–77.47） | 整层拾取，不逐箱搬运；整个故事，三十九次。 | 39 次整层拾取；5 箱/层 | 74.23–77.47 s（Pick 74.23／Place 75.48／回 0 77.47） | A（0.5× 慢放） |
| S06 | 00:36–00:43（7 s） | overview；缠膜机 pt_208 特写，机位 1.8 m 高绕柱 30° 弧线；只拍膜架升降主段（12.55 s 起升），按 2× 速率播放 | 等宽角标「缠膜 6.93 → 20.93 s · 2× 速 · 18 rpm / 60% overlap」 | 膜架升降，一托货裹成一件单元载荷。 | 6.933→20.933 s（14.000 s；全程至 38.08 s） | 6.933–20.933 s | A（2× 变速） |
| S07 | 00:43–00:50（7 s） | overview；俯拍 45° 冲着转盘 pt_209，载荷随盘转 90°；1:1 覆盖 48.83–55.83 s，含转向到位后 lane 起步；镜头不切 | 「转盘 −90°」；角标「SIM 48.83 → 55.83 · 1:1」 | 转盘转向九十度，进缓存线，等叉取许可。 | −90°（到位 50.83 s） | 48.83–55.83 s（TurnCmd 48.83／到位 50.83） | A（1:1） |
| S08 | 00:50–01:00（10 s） | overview；货架巷道纵深机位，上架叉车 pt_216 首趟；四个 1:1 节拍段硬切：叉取（Step 14/16）、进 bay 升叉、降叉放托、退出回 home | 主标「12 趟上架 · 12 个储位」；角标「SIM 74.50 / 80.03 / 94.53 / 109.58 · 以 Step 30 放托为完成」 | 上架叉车十二趟，十二个储位。放托完成，才算上架。 | 12／12／93.88→94.53 s | 74.50→77.00 叉取（Step 14/16 在 75.47／76.32）／80.03 升叉／94.53 放托／109.58 退出 | A（四段 1:1 硬切） |
| S09 | 01:00–01:08（8 s） | 四次全幅快切：overview 全景、walk 通道、control 设备矩阵、datawall 场景主导各 1.5 s；最后 2 s 四宫格标版，每格带视图名 | 「一个世界 · 四种用法 · 同一帧契约」 | 同一个世界，四种用法。 | 4 视图 | 四路取同一暂停世界（见表下注） | A×4 + 拼屏 |
| S10 | 01:08–01:14（6 s） | walk；先点「点击进入巡检」门卡进入，1.6 m 眼高沿通道直行约 8 m，转身对准码垛机器人按 E 弹出设备卡 | 「1.6 m 人眼高度 · 真实几何碰撞 · E 查看设备」 | 换成人眼，一米六，走进车间。 | 1.6 m | 实时（暂停取景后恢复播放） | B |
| S11 | 01:14–01:20（6 s） | 包装页：深底、三条等宽数字依次 count-up 落位，背景衬一张低透明度 overview 定格 | 「106,935,530 次校验 · 0 失败」「209,656 次效果层校验 · 0 失败」「1,841,432,979 次 · 全故事」 | 九十个仿真秒，零失败；整个故事，零失败。 | 106,935,530／209,656／1,841,432,979 | —（证据，不绑单一时刻） | C |
| S12 | 01:20–01:25（5 s） | datawall 2D 值班墙全幅；保留顶栏右侧数据源胶囊（本镜唯一例外），后期遮掉墙钟与页签；取「仿真时钟 s」「当前场内货物总数」两处 KPI；停服前 60.0／62.0 两帧、停服后 62.0 一帧，三格时间条并置 | 「断线只标 stale · 时钟停在 62.0 · 不启动替代仿真」 | 断线，只标过期。不补一帧假数据。 | offlineClock 0／frozenClock 0；60.0→62.0→62.0 | 停服前最后帧 62.00 s | A（三帧截图）+ C（时间条排版） |
| S13 | 01:25–01:30（5 s） | 落版页：黑底，主标居中，下一行边界说明；背景隐约一张全厂线框 | 「智能仓储数字孪生系统」「工业级忠实仿真初版 · 仿真驱动演示，现场 PLC 未接入。」 | 智能仓储数字孪生系统。能被复核的仿真。 | — | — | C |

- S09 若四路无法同刻定帧（巡检相机不可脚本设定），拼屏只标「同一后端世界 · 同一帧契约」，不标同一 simTime；能同刻则加「同一世界 · 同刻」角标，不写仿真秒（遵守 2.3 的角标规则）。
- S10 必须先点 #walk-enter 进入（viewer/index.html:153），否则画面只有门卡——上一版 15–27 s 的 12 s 死黑即由此而来；指针锁定失败时 700 ms 后自动降级为按住左键拖拽转向（viewer/src/pilot.ts:219，本轮未实跑）。
- S12 是唯一保留顶栏右侧数据源胶囊的镜头：采集时只遮 `#appbar-clock` 与页签区，不隐藏整条顶栏（viewer/index.html:23-41、:40），否则胶囊拍不到；「时钟冻结」的可见载体用数据墙「仿真时钟 s」（viewer/src/views/datawall.ts:56），不用墙钟。停服前拍 60.0→62.0 两帧证明时钟在走，停服后拍 62.0 一帧证明停住；停服与重连流程按 M0 实测。
- S02 的 353／180／177 已核实：data/manifest.json 为 instances 353、models 180；evidence/model-audit-industrial.json 的 models 数组 177 条、totals `status:exported` 177。屏幕只写 353 与 177，180 条模型记录留在出处表。
- S05 只取第三次主循环（74.23 Pick／75.48 Place／77.47 回 0）做一条 0.5× 慢放，不再把三次 Place 硬切进 8 s；窗口 74.0–78.0 s（动作 74.233–77.467），前后各留 0.23 s／0.53 s 空镜。
- S08 首趟运动段共约 52.7 仿真秒（56.85→109.57，DRIVE_TIMELINE.md:136），压进 10 s 需 5.3×；5.3× 意味着每输出帧跨约 10.5 个仿真步（0.18 s），2.5 s 的节拍在 30 fps 下只剩 75 个采样点，动作读不出来（位姿包约 30 Hz、加门控后每包固定前进 2 步，serve.mjs:450；加门控前「每包 1–4 步」的抖动是故障记录，已废弃，见 :445-449 与第六章）；因此改为四个 1:1 节拍段：74.50–77.00（叉取，Step 14/16 在 75.47／76.32）、77.53–80.03（升叉完成，Step 22）、92.03–94.53（降叉放托完成，Step 32）、107.08–109.58（退出回 home，Step 0），各 2.5 s，段间硬切或 0.2 s 叠化，全程不做变速。四段都不含 56.85 的出 home 横移，片中不宣称拍到了 lane 起步。
- S06 只拍 6.933–20.933 s（tick 416–1256，840 步）并以 2× 播放（14.000 仿真秒 → 7 s，正好 2.00×），不再覆盖到 38.08 s；2× 下每输出帧 4 个仿真步（0.067 s），比 1:1 的 2 步翻倍，是否露跳变需在 M0 抽 3–5 帧目检；不过关则退到 1.5× 并把窗口缩到 6.933–17.433 s（630 步，3 步/帧，仍 210 帧），本镜时长仍为 7 s。

### 3.1 片中数字与出处

| 数字 | 出处 |
|---|---|
| 353 实例／180 模型记录／177 可解析 GLB | data/manifest.json（instances 353、models 180，本轮 JSON 解析）；evidence/model-audit-industrial.json（models 177、totals status:exported 177） |
| 1053 件 = 964 箱 + 89 托；新生 211；终态 1264 | README.md:71；evidence/drive-timeline-verification.json（initial-count 1053、initial-kinds 964+89、later-count 211、final-count 1264） |
| 5 箱/层 × 3 层 = 15 箱/托 | README.md:72；drive-timeline-verification.json（layer-arithmetic 5 × 3 = 15） |
| 13 次完成出料（请求 14 次，最后 1 次停在 OutStep=100 等待）／39 次整层拾取／12 趟上架／2 趟空托 | evidence/drive-timeline-verification.json；DRIVE_TIMELINE.md:131-143 |
| 23.98 s 首次 Pick；6.933→38.08 s 缠膜（片中 6.933→20.933 s，2×）；48.83 s TurnCmd／50.83 s 到位 | DRIVE_TIMELINE.md:93-97、:118 |
| 三次主循环 Pick→Place→回 0：23.98→25.23→27.47、49.10→50.35→52.47、74.23→75.48→77.47 | evidence/reference-story-timeline.json（Main.Step 10/20/0 事件，本轮已筛查） |
| 首趟运动段 56.85→109.57 s（约 52.7 s）；79.37／80.03 s 升叉；93.88／94.53 s 放托；109.58 s 回 0；1000.32 s 第 12 趟回 0；12 个储位 | DRIVE_TIMELINE.md:135-138 |
| 18 rpm／60% overlap | DRIVE_TIMELINE.md:93 |
| 1.6 m 眼高 | viewer/src/pilot.ts:2、:23 |
| 106,935,530 checks／0 失败／maxAbsDelta 0／90 s | evidence/parity-independent-runtime.json |
| 1,841,432,979 checks 全故事 | evidence/independent-build-verification.json（full-story-parity 1841432979 checks） |
| 209,656 checks／0 失败 | evidence/parity-rig-appliers.json（after.checks 209656、failures 0） |
| 97 可视链节／缺失 0／最大差 0.0001 m（「11 里程碑」与 matched-industrial.log 不在仓库，未确认，不上屏） | README.md:83；evidence/matched-playwright-summary.json（deviceLinkCount 97、deviceMaxDelta 0.0000999…） |
| 243 静态副本不可见／1053 实时货物 | evidence/cargo-region-verification.json；README.md:89 |
| 239.7 MB → 69.3 MB | README.md:88；evidence/factory-dedup-verification.json（239694336 → 69341240 bytes） |
| offlineClock 0／frozenClock 0 | evidence/fault-recovery-acceptance.json |
| 238 FPS 中位／80 FPS 1% low（仅本报告机器与构建） | evidence/industrial-browser-acceptance.json |

## 四、待拍板事项

| # | 事项 | 选项 | 推荐 | 影响 |
|---|---|---|---|---|
| 1 | 主用途与时长 | 90 s 发布片／60 s 精简／45 s 循环／15 s 竖屏 | 90 s 主片，派生 45 s | 决定分镜数量与重拍范围；90 s 方案可裁出其余版本 |
| 2 | 旁白 | 真人录音／本机 SAPI 合成／无旁白 | 真人录音 | 本机只有机械音 SAPI，直接上片会拉低质感；无旁白则要求字幕承担全部信息 |
| 3 | 配乐与音效 | 项目组提供已授权素材／外购版权库／沿用现有工程 bgm.mp3／仅旁白加拟音 | 项目组提供已授权素材 | 现存 bgm.mp3 无授权记录，不能入片；无授权则全片只能旁白加拟音或静音 |
| 4 | 品牌与片名 | 只用「智能仓储数字孪生系统」／加副名「仓镜 WareTwin」 | 只用项目名 | 决定片头、落版与全部字幕；上一版发布片标题用了副名，但 docs 正文未使用，需发布方统一口径 |
| 5 | 拍摄授权 | 允许启动 viewer 并临时停服一次／只拍静态不启服务 | 允许启动并停服一次 | 服务启动会写 logs/audit/operations.jsonl 与 logs/state/runtime.json；不许启动则 S10、S12 拍不了，只能退回静帧拼片 |
| 6 | 性能口径 | 上屏 238 FPS（限定 RTX 5060／1920×1080）／只讲「流畅」不写 FPS | 不写 FPS | 性能结论不可外推到其他硬件与视图；写上屏幕会给评审留下追问点 |

---

以下第五至九章由技术制片补齐「怎么拍、什么管线、几个里程碑、风险在哪」。所有做法只写本轮读过 viewer 源码确认存在的机制；未实跑的链路（如启动服务）在 M0 验证。

## 五、制作路线比较与推荐

| 路线 | 画面质量 | 工作量 | 主要风险 | 重做成本 | 前置条件 |
|---|---|---|---|---|---|
| **A 程序化逐帧渲染**（viewer 定仿真秒＋定机位＋截图合帧） | 运动与节奏可复现；质感上限＝真 GPU 单帧渲染 | 采集脚本 1.5–2 天（S01/S05 的随臂、跟随机位另加 0.5 天调曲线）；90 s 片＝2,700 输出帧，需实拍 viewer 截图 1,628 张（三维 1,624＋datawall 2D 4 张）、包装页 181 帧、S10 实录 180 帧，共 1,989 张采集帧，其余靠定格／推近延展 | 单帧耗时未测（M0）；确定性不靠 4 Hz 聚合帧，必须用位姿包＋「页面实际落画的关节值 == 权威包」断言，否则会截到插值中间态（第六章）；PNG 占盘待 M0 实测 | 极低（改脚本重跑） | 启动 viewer（写 logs/，见拍板事项 5） |
| **B 实时录屏**（系统 Chrome 走真 GPU） | 真实运行质感最佳，天然含交互 | 运镜脚本 0.5 天＋剪辑 0.5 天 | 掉帧、UI 误入画；Chrome 是否拿到 GPU **未确认**（M0 打开 chrome://gpu 记录 WebGL renderer） | 中（以重录为主） | 巡检视图可进入并保持实时；录制前关掉占用 GPU 的程序 |
| **C 图形包装页**（自写 1920×1080 HTML＋截图） | 2D 排版上限高，无三维 | 0.5–1 天 | 离线字体回退；版式须按 1080p 重排 | 低（改页重渲） | Chrome 或 Playwright |
| **D 展示站滚动叙事抽帧**（website/site/waretwin-showsite.html） | 相机路径 camAt() 与滚动时钟现成（:5288；REDUCED 见 :4824、smooth 直达目标见 :5528）；但场景是内嵌简化模型，不是完整工厂资产 | 0.5–1 天（把 viewer/_shot2.mjs 改成逐帧脚本） | 滚动进度 0–1 不等于 viewer simTime；与主片其余镜不是同一份资产 | 低 | 无需 viewer 服务，纯本地 HTML |
| **E OpenMotion 工程包装** | 版式动效上限最高（已有 75 s 成片） | 改版 ≤1 天 | MCP 未接入 ZCode（本会话无 openmotion_\* 工具，勘察）；Hyperframes lint 曾 EXPORT_LINT_FAILED；AI 配音/配乐需付费 Key | 低 | 用户把 stdio MCP（node …\run-mcp.mjs，env MOTION_DATA_DIR）接入 ZCode 并重载会话、同意启动 Studio；不满足则完全不可用 |
| **混合（A＋C 为主，B 只补 S10）** | 三维真实感＋包装完整 | 4–4.5 天 | 环节多，时基/帧率需统一到 30 fps；A 的逐帧确定性要逐帧断言 | 中（产品更新只重渲三维镜） | A∪B∪C 前置条件 |

**推荐：混合路线——A 为骨架（S01–S09、S12 逐帧），C 做包装（S03 放大层、S11、S13），B 只用于 S10 巡检；D 作为 A 的单帧耗时退路，E 零依赖。**

理由（均来自本轮读过的源码）：

1. 13 镜里 7 镜整镜在 overview 三维（S01、S02、S04–S08），S09 另含 overview 一格；而只有 overview 把相机暴露给脚本：`window.twin.camera/controls/render/jointProbe`（viewer/src/views/overview.ts:1093-1104）。确定性逐帧**不能**建立在 4 Hz 聚合帧上：聚合帧每 250 ms 一包（viewer/serve.mjs:426-438），`getLastFrame().tick` 只在聚合帧到达时刷新（viewer/src/dashboard.ts:451、:487），最多落后 15 个仿真步（250 ms × 60 Hz；8 步对应的是播放器 133 ms 的插值滞后上限，pose-player.ts:224）；而三维节点由 posePlayer 按墙钟在两个权威包之间插值（viewer/src/sim/pose-player.ts:18、:191-207，lagS 上限 133 ms），大跳转时更是从旧 tick 插到目标 tick。所以第六章的可采判据是「页面上实际应用的关节值 == 权威位姿包」，不是 tick 相等、也不是等两个 rAF；tools/twin-matched-playwright.mjs:36-47 的现成套路只能用于粗定，0.02 s 容差在逐帧下会命中上一帧（1 步＝0.0167 s）。
2. 机位获取零猜测：先在资源列表选中设备，再点 #focus（index.html:75；只有选中可见对象后才启用，overview.ts:285-290），frame() 按设备包围盒摆机（overview.ts:199-213）；读出 `twin.camera.position`／`controls.target` 微调后写死进镜头脚本；运动镜逐帧插值后调 `twin.render()`。
3. 包装只有 3 镜，自写静态 HTML＋逐帧 DOM 注入截图即可，不依赖 html-ppt：其渲染脚本 hardcode 了 macOS Chrome 路径（`/Applications/Google Chrome.app/…`，scripts/render.sh:14），Windows 上不能直接用。
4. E 的前置条件当前不满足，且它以「静帧＋GSAP 推近」为主体的思路正是上一版复盘的核心短板。**完全不依赖 E 的退路**：包装全部自写 HTML＋ffmpeg（xfade/zoompan/xstack/drawtext/ass 本轮已实测在列，见 5.1），配音走真人录音（内部粗剪用 SAPI，本轮实测可合成中文）、配乐用拍板事项 3 的授权素材或纯拟音——链路上没有任何一步需要 OpenMotion；若用户日后接入 MCP，也只有 S11/S13 值得换成 E，其余镜不变。

5.1 本轮实测（命令与结果）：

- `ffmpeg -hide_banner -filters`：ssim、xfade、xstack、zoompan、subtitles、ass、drawtext、tpad、minterpolate、mpdecimate、loudnorm 均在列；其中 ssim 为 `VV->V`（两路视频对比），可用于成片与源 PNG 的质量对照。
- 320×180 临时素材烧中文 ASS：`subtitles='C\:/Users/32765/AppData/Local/Temp/dt-check/t.ass':fontsdir='C\:/Windows/Fonts'` 成功（无报错）；去掉转义写成 `subtitles=C:/Users/32765/AppData/Local/Temp/dt-check/t.ass` 报 `Unable to parse "original_size" option value … Invalid argument`。Windows 盘符冒号必须转义。
- `loudnorm=I=-16:TP=-1.5:LRA=11:print_format=summary` 跑通：对一段 SAPI wav 单遍动态归一，输入 −22.8 LUFS／−4.7 dBTP，输出 −17.2 LUFS／−1.5 dBTP、Normalization Type: Dynamic——单遍到不了 −16，M4 要用两遍法（先测 measured_*，再线性归一）。
- PowerShell `System.Speech` 中文：音色 Microsoft Huihui Desktop（zh-CN），输出 pcm_s16le 22050 Hz 单声道；本轮合成「一件货，从进厂到上架。」写出 148,822 字节／3.374 s。字节数随朗读文本变化，不能当验收常数（上一版记录的 145,072 字节无法复现：工作区现有 wav 里没有这个尺寸，`.box-agent-scratch/video-plan/tts_zh_test.wav` 是 160,498 字节／3.638 s）。
- 字体 `C:\Windows\Fonts\msyhbd.ttc`（16,883,552 字节）、`C:\Windows\Fonts\Deng.ttf`（16,324,168 字节）均存在（`ls -la` 实测）。
- 上一版发布片 `ffmpeg -i … -vf 'mpdecimate=hi=768:lo=320:frac=0.33' -fps_mode vfr -f null -`：2,250 帧保留 1,037 帧（本轮复跑一致）；`ffmpeg -h filter=mpdecimate` 确认默认值就是 hi=768、lo=320、frac=0.33。
- 码率对照：`evidence/promo/digital-twin-promo.mp4` 为 60.000 s、总码率 531,068 bps，且只有一条 h264 视频流（无音轨）。把上一版 75 s 发布片前 5 s 以 `-crf 17 -preset slow` 重编码，得 1,613,640 bps／1,008,525 字节——CRF 只保证质量档位，不保证码率下限。
- `evidence/reference-story-timeline.json` 的 Main.Step 事件（本轮解析）：23.983→25.233→27.467、49.100→50.350→52.467、74.233→75.483→77.467；三个完整循环各 3.483／3.367／3.233 s。

改用备选路线的触发条件：

- M0 实测单帧均值 >3.0 s（1,628 张截图预计 >1.35 h，且每调一次机位都要整段重跑）→ S01–S08 改 D 路线：展示站 REDUCED 下 smooth 直取目标、无收敛等待（waretwin-showsite.html:4824、:5528），相机路径 camAt 在 :5288；viewer 只保 S09/S12。
- S10 录制掉帧或 GPU 问题无解 → 走第六章的两级退路（真实输入＋逐帧 screenshot 重定时；再不行退 walk 静帧＋zoompan）。**不写 `pilot.place()`**：pilot 是 walk.ts:242 的局部 const，不在 `window.walkTwin`（walk.ts:233-239 只暴露 model/roots/cargo/collisionBoxes/beams），外部脚本调不到。
- 需要更强动效且用户已接入 OpenMotion MCP → 仅 S11/S13 换 E，三维镜不动。

## 六、逐镜制作方法

全章共用约定（做法均经源码确认；标「未确认」的项在 M0/M2 实测）：

- 服务：`node viewer/serve.mjs`（与 start.bat:49 同口径），默认只绑 127.0.0.1:4174（serve.mjs:88-89）；启动会写 logs/audit/operations.jsonl 与 logs/state/runtime.json（serve.mjs:103、:116），属拍板事项 5。
- 采集器 tools/showcase/capture.mjs：Playwright `launchPersistentContext`＋系统 Chrome（executablePath 照抄 tools/twin-matched-playwright.mjs:21）＋SwiftShader 参数（同文件 :24），viewport 1920×1080、deviceScaleFactor 1。
- 时基与步长：一步＝`world.dt`＝1/60 s（viewer/src/sim/scene-world.ts:59、:129）；`advance` 按 `round(seconds/dt)` 取整、单次上限 3,600 步＝60 s（:217）。`step` 命令临时把 `running` 置真、推完恢复原态（:475-484），且在同一个请求的同步调用里跑完，墙钟步进循环不会插进来。**任何超过 60 s 的跳转必须拆成多条 step**（/api/batch 每批 ≤64 条，serve.mjs:846-870）。**定帧只用 step，不用 resume**：服务端步进循环在 `!running` 时直接 return 且不更新 `lastTick`（serve.mjs:222-224），暂停一段后再 `resume` 会把整段暂停时长一次性补进 accumulator（单次夹持 0.25 s，约 15 步；240 步只是 while 循环的硬上限＝4 s，在 0.25 s 夹持下到不了；serve.mjs:227-233）；`step` 在同一个同步调用里置真又复位，不会触发这个补偿。
- 复位关闸（每个镜头都做）：`reset` 是异步重建（scene-world.ts:501-533），`resetting` 期间 `advance`／`stepOnce` 直接返回 0（:215-216、:223）——不复位完成就发 `step`，整批会被静默吞掉、世界停在 tick 0。必须依次确认：`GET /api/health` 的 `resetting` 为 false（serve.mjs:699）、`tick`／`clock` 归 0（scene-world.ts:516-518）、再收到一个 `quality.state === 'live'` 的聚合帧（analytics.ts:303-318）。等待上限 60 s，超时按失败上报，不静默继续。
- 逐帧等待（**取代「等 dashboard tick＋两个 rAF」**，这是本章的核心修订）：
  1. 发一条 `step`，参数按秒给（`seconds = 步数 / 60`，scene-world.ts:480），步数＝目标 tick − 当前 tick，一帧一次（2／1／4 步，见窗口表）；步数为 0 时 tick 不变、不会发新包，采集端会等到超时，所以起点至少差 1 步；
  2. 采集脚本自建 SSE 连接订阅 `/api/stream`（serve.mjs:823-846），等 `event: pose` 且 `tick === 目标`；位姿包带 `tick`／`simTime`／`cycleId`（:480），暂停态只在 tick 变化时才发包（:462）——所以「一条 step 一包」是可控的；SSE 首连只发 `hello` 与首帧（:831-832），第一条 pose 要等下一次 tick 变化，起跳前先推进 1 步再开始正式计数；
  3. 等页面把这一包原样落画：采集脚本在页面里注入探针，包住 `twin.live.apply`（overview.ts:1241-1244 的位姿处理器第一站，getter 在 :1097），记录每次实际应用的 pose。等墙钟 ≥ max(3×lagS, 100 ms)（lagS 上限 133 ms＝minInterval×8，pose-player.ts:224；可用 `__dtPosePlayer().lagMs` 读，overview.ts:1253；停止阈值在 pose-player.ts:205）。此时播放钟已 clamp 到 nextTime、插值循环停止，u＝1 时应用的就是 next 本身（pose-player.ts:191-198）；
  4. 断言：探针记录的 `raw.joints` 与第 2 步收到的包逐值相等。不等＝该帧失败，重试一次；仍不等则停线排查，绝不静默写图；
  5. `twin.render()` → 等一个 rAF → 截图。
  上述探针与断言**本轮未实跑**（未启动 viewer），M0 首日验证：先在同一 tick 上「不等待直接截」与「按上述等待后截」各一张，比较 `jointProbe('pt_160','tool')` 的世界位置；两张不同即证明插值滞后确实会污染截图。探针只改内存对象，不改仓库源码。
- 定机位：资源列表选中设备 → #focus（index.html:75；只有选中可见对象后启用，overview.ts:285-290）→ frame() 按包围盒摆机（overview.ts:199-213）→ 读 `twin.camera.position`／`controls.target` 微调后写死；运动镜每帧插值后 `twin.render()`。
- 随机位：`twin.jointProbe(instanceId, link)` 返回 `worldPosition`／`worldQuaternion`／`instanceWorldPosition`／`instanceQuaternion`（overview.ts:991-1028）。码垛机器人 pt_160 的工具节点 link＝`tool`（结构化关节在 contracts/device-drive-contract.json 的 dt.six-axis-robot 六组 link：j1 basePivot…j6 tool；source/catalog.json 只有 behavior 源文本，没有结构化 joints）；随臂机位每帧取 `jointProbe('pt_160','tool')`。
- **AGV 跟随机位不再读 `state.devices`**：聚合帧 4 Hz、`state` 来自 `world.snapshot()`（serve.mjs:426-438；scene-world.ts:540-552），按它跟随会滞后 250 ms 并抖动。改读位姿包的 `basePoses[pt_216]`（30 Hz、每包带该 tick 的 pos/yaw，serve.mjs:468；插值口径 pose-player.ts:99-104）。dt.agv 在驱动契约里 joints 为空（包里还有 behavior/assets/materials，但没有关节），`jointProbe` 需要能解析的 link，对它不适用。
- 压 UI：F 大屏（overview.ts:622）、C 收数据舱（:702，默认已收起）、B 收左栏（:718）；勾「货物流动」#show-cargo（index.html:74，默认已勾）。**顶栏 #appbar（index.html:15、墙钟 :41）在大屏模式下不隐藏**（screen-mode 只 `display:none` `aside` 与 `#selection`，style.css:55），采集脚本 `page.evaluate` 直接置 `#appbar.style.display='none'`（只改内存 DOM）；同样处理常驻的 `#hud-strip`（KPI 卡与暂停/继续/复位按钮）与页脚（index.html:117-141），否则数字与按钮会随镜头变化。S12 是唯一例外：只遮 `#appbar-clock` 与页签区，保留 `#source-mode`（index.html:40）。
- 帧率/分辨率：全部 1920×1080、30 fps；一帧推进的仿真步数必须是整数：1:1＝2 步/帧；0.5×＝1 步/帧（下限，再慢只能重复帧）；1.5×＝3 步/帧；2×＝4 步/帧。4 步/帧＝每输出帧跨 0.067 s 仿真，是 S06 的抽样口径，露不露跳由 M0 目检。

采集窗口与推进量（时刻已对 reference-story-timeline.json 的 phaseEvents 核对：Main.Step 在 23.983／49.100／74.233，Main.Truck.Step=22 在 80.033、=32 在 94.533、=0 在 109.583，Main.OutStep=0 在 58.817，pt_151 lift 22.000→24.150）：

| 镜 | 采集窗口（仿真秒／tick） | 输出帧 | 步/帧 | 等效倍率 | 截图数 |
|---|---|---|---|---|---|
| S01 | 23.983→29.983（1439→1799） | 180 | 2 | 1:1 | 180 |
| S02 | 0.500→8.500（30→510） | 240 | 2 | 1:1 | 240 |
| S03 | tick 0（clock 0.000）定格 | 180（延展） | — | — | 1 |
| S04 | 20.000→24.000（1200→1440） | 240 | 1 | 0.5× | 240 |
| S05 | 74.000→78.000（4440→4680） | 240 | 1 | 0.5× | 240 |
| S06 | 6.933→20.933（416→1256） | 210 | 4 | 2.0× | 210 |
| S07 | 48.833→55.833（2930→3350） | 210 | 2 | 1:1 | 210 |
| S08 | 74.500→77.000（4470→4620）／77.533→80.033（4652→4802）／92.033→94.533（5522→5672）／107.083→109.583（6425→6575） | 300 | 2 | 1:1（四段） | 300 |
| S09 | 同一暂停 tick 3600（60.00 s）×4 视图 | 240 | — | — | 4 |
| S10 | 实时 6 s | 180（录） | — | 1:1 | 180 |
| S11 | `?p=0…1` 180 帧 | 180 | — | — | 180（包装） |
| S12 | tick 3600、3720、停服后 | 150 | — | — | 3 |
| S13 | 落版 | 150 | — | — | 1 |

合计输出 2,700 帧（90 s × 30 fps）：采集帧 1,989 张＝viewer 截图 1,628（三维 1,624＋datawall 4）＋包装页 181＋S10 实录 180；其余 711 帧靠定格、zoompan 推近与 grid 停留补足。S05（74.0 s＝4,440 步）与 S12（62.0 s＝3,720 步）超过单次 3,600 步上限，起跳必须拆两条 step（如 S05 先 60 s 再 14 s；S12 先 60 s 再 2 s）。

| 镜 | 视图与到达 | 机位与运动 | 仿真时钟与推进 | 界面状态 | 采集 |
|---|---|---|---|---|---|
| S01 | `/?view=overview`；资源列表选 pt_160 → #focus | pt_162 站辊道侧前约 2 m、离地 1.2 m；每帧 `jointProbe('pt_160','tool')` 取工具点，相机按 3 个关键帧（仰视→随臂上升→后拉 1.5 m）跟随机位 | 复位→1439，每帧 +2 步（1:1） | 隐藏 #appbar；B、C 压面板；勾货物流动 | A；M0 先 3–5 关键帧手调曲线 |
| S02 | 同 S01 | 由 S01 末机位插值到全厂高空（position/target 双插值，8 s 内 3 关键帧） | 复位→0.5 s 起 1:1（240 帧） | 同 S01 | A |
| S03 | `/?view=datawall`，**不点** #dw-scene-toggle（默认纯 2D、不加载三维，datawall.ts:31） | 无相机；原版面 | 复位后定格 tick 0（clock 0.000，首帧 1053 件） | 2D 值班墙；S12 同款页签与胶囊处理 | A 单帧；后期 zoompan 把「实时货物 · 当前场内货物总数」KPI（datawall.ts:60-61，值来自 BoxFrame.count）2 倍裁切放大 |
| S04 | 同 S01 | 贴输送面 1.5 m、沿柔性线侧向平移；窗口内链转移 22.000 抬升→22.133 到位→24.000 起回落（pt_151 joints 实测），镜头收在 24.000 | 复位→1200→1440，1 步/帧（0.5×） | 同 S01 | A |
| S05 | 同 S01 | 码垛站 3 m 外低机位、仰角约 20°；取第三次主循环 74.233 Pick／75.483 Place／77.467 回 0，单段不切；镜头跟横移 1.2 m 后定住 | 复位→74.000（跳 4,440 步，拆 60 s＋14 s）→78.000，1 步/帧（0.5×） | 同 S01；角标「SIM 74.00 → 78.00 · 0.5×」（动作 74.23–77.47） | A；不再把三次 Place 硬切进 8 s（每段需 3.2–3.5 s，2.5 s 必在 Place 中途切断） |
| S06 | 同 S01 | pt_208 特写，1.8 m 高绕柱 30° 弧线；窗口内：12.55 s 起升，20.93 s 到 0.503 m（21.00 s 才到 0.508 m）；arm 全程 18 rpm 旋转 | 复位→416→1256，4 步/帧（2×） | 同 S01；角标注明 2× | A；M0 抽 3–5 帧目检，露跳则退 1.5×（6.933→17.433＝630 步，3 步/帧，仍 210 帧） |
| S07 | 同 S01 | 俯拍 45° 对 pt_209，固定；48.833 起转、50.833 到位，58.817 回零在窗口外不拍 | 复位→2930→3350，2 步/帧（1:1） | 同 S01；角标「SIM 48.83 → 55.83 · 1:1」 | A |
| S08 | 同 S01 | 货架巷道纵深；每段独立机位；段内跟随时读位姿包 `basePoses['pt_216']` 的 pos/yaw（不是 4 Hz 的 state.devices） | 复位→4470 起跳，逐段跳转；四段各 150 步＝75 帧 | 同 S01；四段角标 SIM 74.50／80.03／94.53／109.58 | A；段间硬切（叠化要补时长，见第七章）；第 3 段含放托完成 93.88→94.53 |
| S09 | 依次访问 overview、`/?view=walk`（点 #walk-enter，index.html:153、walk.ts:256）、`/?view=control`、`/?view=datawall` 并点 #dw-scene-toggle（datawall.ts:31；惰性建场、切走即销毁） | 各路默认机位；overview 用 `twin.overview()` | 先 step 到 tick 3600 并暂停，四路截同一状态 | 每路压 UI；datawall 三维就绪后等 5 帧 | A 截图×4 → ffmpeg xstack 2×2 拼屏；1.5 s×4＋2 s 四宫格由定格与推近延展 |
| S10 | `/?view=walk`，点 #walk-enter | 1.6 m 眼高（pilot.ts:23）；相机不可脚本设定（walkTwin 只读，walk.ts:233-239），转向靠鼠标；步行 3.5 m/s（pilot.ts:25），8 m 需按住 W 约 2.3 s，其余时间转身与 E | 实时播放（暂停只用于取景） | HUD 保留 | B：recordVideo 或 gdigrab（M2 定）；键盘仅在锁定/降级态生效（pilot.ts:162-163）；无头锁定失败 700 ms 后降级（:219），降级后 locked=true，WASD/E 照常（:183-187） |
| S11 | C 包装页 evidence/showcase/pages/s11.html | 静态排版＋低透明度 overview 定格垫底 | 页面 `?p=0..1` 逐帧注入 count-up 数字 | — | C：180 帧 DOM 注入截图→合帧 |
| S12 | `/?view=datawall` 2D 值班墙 | 无相机；固定版面 | 停服前 tick 3600（60.000）与 3720（62.000）各一帧；停服后直接截第三帧 | 只遮 `#appbar-clock` 与页签区，保留 `#source-mode`（index.html:40）；「时钟冻结」的载体是 datawall「仿真时钟 s」（datawall.ts:56，:126 显示 `toFixed(1)`），不是墙钟 | A 三帧定格，后期时间条排版＋交叉淡化 |
| S13 | C 包装页 evidence/showcase/pages/s13.html | 静态落版 | — | — | C：单帧＋淡入淡出 |

- S12 的状态依据：数据源状态机 ConnectionState＝'connecting'/'live'/'degraded'/'stale'/'offline'（viewer/src/sim/twin-source.ts:2）；轮询不可达置 offline 且「保留旧帧并标记陈旧」（:181-186），实时帧 3 s 无更新置 stale（:311-318），因此停服画面冻结在最后状态、徽标转离线——正是分镜要的「不补一帧假数据」。
- **S12 不能「重连后从同一时刻继续」**：服务重启会重建 world，`clock`／`tick` 归 0、`cycleId` +1（scene-world.ts:508-533，:516-518）。停服后要证明的是「冻结在 62.0」，所以第三帧在**服务停机期间**直接截（页面仍保留旧帧）；若重启后需要再把画面摆回 62.0 复拍，唯一路径是复位→等关闸→step 60 s（3,600 步）→step 2 s（120 步），不是「接着拍」。
- 弧线/跟随/随臂机位（S01/S05/S06）先在 M0 用 3–5 个关键帧手调曲线，确认观感再全量渲染；S01/S05 的随机位需要读关节世界矩阵，比固定/平移机位多约 0.5 天调试（已计入第五章 A 路线工作量）。
- S09 若四路不能证明同一 tick（巡检相机不可脚本设定，但世界保持暂停、四路都应停在 3600），按分镜表脚注降级为「同一后端世界 · 同一帧契约」，不加 SIM 角标。
- **S08/S06 的变速理由按门控后的行为重述**：位姿包现为约 30 Hz（evidence/cadence-probe-agv.json 实测 29.2 Hz、after-gate 27.5 Hz），加门控后每包前进 2 或 3 个 tick（`{2:268,3:61}`，evidence/cadence-probe-agv-after-gate.json）；serve.mjs:445-449 注释里的「每包 1~4 步、17/33/50/67 mm 抖动」是**加门控前**的故障记录，已由 `POSE_TICK_STEP = 2`（:450）修掉，不能再当变速依据。S08 改四段 1:1 的理由是**抽样**：5.3× 意味着每输出帧跨约 10.5 个仿真步（0.18 s），2.5 s 的节拍在 30 fps 下只剩 75 个采样点，动作读不出来；S06 的 2× 每帧 4 步（0.067 s），是否可读由 M0 目检决定。
- 采集顺序：每镜独立「复位→关闸→起跳→逐帧」，镜头之间不累积误差；复位后 tick 0 起跳，同一 tick 是否逐值可复现由 M0 用两次复位在 tick 1439／4440 比对关节值验证（**未确认**；不一致则改为一次长跑到尾）。

## 七、制作管线

目录与命名（全部新增，不改既有文件；serve.mjs 写 logs/ 属拍板事项 5）：

```
tools/showcase/capture.mjs                            A 路线逐帧采集主脚本
tools/showcase/record-walk.mjs                        S10 实录脚本
tools/showcase/assemble.mjs                           拼接＋字幕＋混音＋导出
evidence/showcase/pages/s11.html、s13.html            包装页（1920×1080）
evidence/showcase/frames/s01/f0001.png …              帧序列（按镜号分目录）
evidence/showcase/clips/s01.mp4 …                     镜头片段（未烧字幕）
evidence/showcase/audio/vo.wav、bgm.wav、sfx.wav      声音素材
evidence/showcase/subs.ass                            字幕
evidence/showcase/digital-twin-showcase-90s.mp4       主片
evidence/showcase/digital-twin-showcase-90s-clean.mp4 无字幕版
```

1. **采集**：capture.mjs 逐镜「复位→关闸→step 到窗口起点→逐帧 step→位姿断言→截图」，产出 PNG 序列；采集帧共 1,989 张（viewer 1,628、包装 181、S10 180），输出 2,700 帧。1080p PNG 单帧尺寸**未确认**，M0 实测后按「单镜最大帧数（S08 300 帧）× 单帧尺寸」核算峰值，每镜转完片段即删帧目录。
2. **片段**：`ffmpeg -framerate 30 -i evidence/showcase/frames/s01/f%04d.png -c:v libx264 -crf 16 -preset slow -pix_fmt yuv420p evidence/showcase/clips/s01.mp4`；定格镜用 tpad/zoompan 补运动（滤镜本轮实测在列）。**倍率（S04、S05 的 0.5×，S06 的 2×）在采集阶段用整数步完成**，片段本身就是 30 fps 实帧，不用 ffmpeg 重定时；minterpolate 只在 M0 发现跳变且无法扩窗口时作最后手段，须另行验收（会改变运动质感）。
3. **字幕与转场**：ASS 硬字幕，滤镜串 `subtitles=evidence/showcase/subs.ass:fontsdir='C\:/Windows/Fonts'`——Windows 路径冒号必须转义（本轮 320×180 素材实测：转义成功，未转义报 `Unable to parse "original_size" … Invalid argument`）；主字幕 msyhbd.ttc、等宽角标 Deng.ttf（本轮 `ls` 实测存在）。**镜间默认硬切**（concat 拼接）：13 段分镜时长相加正好 90 s，xfade 每叠一次就吃掉一段重叠时长（12 处 0.2 s＝−2.4 s），会同时打破 M1 的逐段 ±0.1 s 和 M5 的 90±2 s。确需叠化时，前 12 段每段尾部多采 overlap 时长（各 +0.2 s），并在 M1 逐段 ffprobe 复核总长；S08 段内若用 0.2 s 叠化，3 处共需 +0.6 s 素材，否则该镜只剩 9.4 s——本方案默认 S08 段内也硬切。S09 四宫格 xstack（layout 0_0|w0_0|0_h0|w0_h0）；S03/S11 推近用 zoompan。
4. **声音**：旁白首选真人录音（拍板事项 2），粗剪对位用 PowerShell System.Speech（本轮实测：Huihui Desktop、pcm_s16le 22050 Hz 单声道，一句 14 字 148,822 字节／3.374 s；字节数随文本变化，不作验收常数）。BGM 只用拍板事项 3 选定的授权素材——工程内 bgm.mp3 无授权记录，不入片；音效拟音或授权库。响度用**两遍法** `loudnorm`：先 `print_format=summary` 测输入（本轮单遍动态归一从 −22.8 只到 −17.2 LUFS），再把 `measured_I/measured_TP/measured_LRA/measured_thresh` 回填做线性归一，验收 −16±0.5 LUFS、真峰值 ≤ −1.5 dBTP。
5. **合成**：assemble.mjs 按 1.2 规格把 13 段硬切串联（默认）→ amix 混旁白/BGM/音效 → 烧 ASS → 两遍 loudnorm → 导出，一条链跑完避免多次代际损失。
6. **导出**：`-c:v libx264 -crf 17 -preset slow -pix_fmt yuv420p -movflags +faststart -c:a aac -b:a 192k -ar 48000`。**CRF 不保证码率**：本轮把上一版 75 s 发布片前 5 s 以 CRF 17 重编码得 1,613,640 bps，而 60 s 的 promo 只有 531,068 bps（且无音轨）——码率由内容与 CRF 共同决定，1.2 里的「约 8 Mbps」只是估计，不作为验收值。若交付平台硬性要求 ≥6 Mbps，只能改 CBR（`-b:v 6M -minrate 6M -maxrate 6M -bufsize 12M -x264-params nal-hrd=cbr`），代价是静态段注水；**该 CBR 组合本轮未实跑，未确认**，需先出一段 10 s 样片验证封装与兼容性。clean 版同素材跳过烧字幕；45 s 派生版从主片裁剪不重拍。h264_nvenc 在列但本轮未实跑，只可作中间产物提速的备选，交付成片仍以 libx264 为准。
7. **复核**：见第八章 M5 的四项检查（ffprobe 断言、blackdetect、mpdecimate、抽帧）。

## 八、里程碑与验收标准

| 步 | 产出 | 工作量 | 怎样算完成（可执行检查） |
|---|---|---|---|
| **M0 技术验证** | 启动 viewer，实拍 S01 的 6 s（180 帧）走通 A 全链（复位关闸＋跳转＋位姿断言＋截图→合帧→烧 1 条中文字幕→mp4）；另拍 S01/S05 的 3–5 个随臂/跟随关键帧；记录单帧均值耗时、单帧 PNG 尺寸与 WebGL renderer；做两次复位的同 tick 比对 | 1 天 | `ffprobe` 输出 1920×1080/30 fps/6.00 s；180 帧的「应用关节值 == 权威位姿包」断言 0 失败；复位关闸实测等待 ≤60 s；连续两帧 `jointProbe('pt_160','tool')` 的位移与 2 步×速度相符；两次复位在 tick 1439 的关节值逐值一致；单帧均值 ≤1.0 s（180 帧 ≤3 min）→ 通过；1.0–3.0 s/帧 → 条件通过，1,628 张截图预计 27–81 min，安排过夜或专机；>3.0 s/帧（>1.35 h）→ 启用退路 1 |
| **M1 三维镜采集** | capture.mjs 跑完 S01–S09、S12，产出 10 组帧与片段（S03、S12 是 datawall 截图，S09 含四个视图，其余为 overview 三维；按第六章窗口表） | 1.5 天 | 逐段 ffprobe 时长与分镜 ±0.1 s；每镜 ffprobe 帧数与窗口表一致（S01 180、S02 240、S03 1、S04 240、S05 240、S06 210、S07 210、S08 300、S09 4、S12 3）；每镜抽 10 帧复跑「应用关节值 == 权威包」断言，失败 0；S04 抽相邻两帧核 pt_151 lift 与箱位姿确有前进（0.5× 不允许重复帧）；S06 抽 3–5 帧目检 4 步/帧是否露跳；磁盘峰值按 M0 实测单帧尺寸复核；顶栏无时钟入镜（抽帧专查） |
| **M2 巡检与拼屏** | S10 实录 6 s 片段；S09 四格拼屏 | 0.5 天 | 抽帧确认无门卡遮罩、无指针/弹窗入镜；拼屏为 960×540×4 对齐 1920×1080；S09 四格帧号证明同一暂停 tick（若四路取不到同刻，改脚注口径） |
| **M3 包装页** | s11/s13 页与 180 帧序列；S03 放大层 | 0.5 天 | 页面截图恰为 1920×1080；S11 三个数字与 3.1 出处表逐项一致；S03 放大层只含 datawall 的货物总数，不与 overview 的 353／12／206 同框 |
| **M4 剪辑与声音** | subs.ass、vo.wav、授权 bgm/sfx、粗剪版 | 1 天 | 字幕字高 ≥54 px、单行 ≤18 字（抽帧量测）；两遍 loudnorm 后 `ffmpeg -af loudnorm=print_format=summary -f null -` 实测 integrated −16±0.5 LUFS、真峰值 ≤ −1.5 dBTP |
| **M5 合成验收** | 主片＋clean 版＋验收记录 | 0.5 天 | ffprobe 全项符合 1.2 规格（分辨率 1920×1080、30 fps、时长 90±2 s、音频 48 kHz/192 kbps；成片再复测 integrated −16±0.5 LUFS、真峰值 ≤ −1.5 dBTP）——**不设码率下限**，只记录实际码率留档（本轮实测：上一版 75 s 发布片前 5 s 以 CRF 17 重编码得 1,613,640 bps；60 s 的 evidence/promo/digital-twin-promo.mp4 为 531,068 bps 且无音轨）；`blackdetect` 无 >0.5 s 黑段（上版 12 s 死黑教训）；`mpdecimate` 近重复帧 <30%（基准：上一版 75 s/2,250 帧保留 1,037 帧＝近重复约 54%，本轮复跑 1,037）；角标：S04 0.5×、S05 0.5×、S06 2×，S07／S08 为 1:1 不标倍率，S08 四段 SIM 时刻与 3.1 出处表一致；13 段时长相加＝90 s（用 xfade 时按第七章补时长后仍须 90±2 s）；对照 2.3 红线逐条过；字幕/顶栏抽帧复核 |

M0 不通过的退路（按序启用）：

1. 单帧 >3.0 s（1,628 张截图 >1.35 h）→ S01–S08 改 D 路线（展示站逐帧：REDUCED 下 smooth 直达目标，waretwin-showsite.html:4824、:5528；相机路径 camAt 在 :5288；880vh 滚动容器在 :97），viewer 只保 S09/S12。
2. 真 GPU 拿不到但单帧可接受 → 维持 A（SwiftShader 只是慢，画面无损），M1 排过夜跑。
3. S10 录制不可用 → 退路 A：用真实输入（点 #walk-enter＋WASD）驱动，同时每 ~33 ms 调 `page.screenshot()` 逐帧抓，记录 `performance.now()` 时间戳，后期按时间戳重定时到 30 fps（帧间隔受 PNG 编码影响不等距，这一步可执行、不依赖 GPU 视频编码，但**未实跑**）；退路 B：walk 静帧 2–3 张＋zoompan 慢推，需分镜同意（旁白说「走进车间」）。不使用 `pilot.place()`（pilot 不在 window 上，walk.ts:233-242）。
4. 声音层缺失 → 先交无 BGM 的旁白版，BGM 到位后替换重导（画面链不受影响）。

## 九、风险与对策

- **技术**：单帧耗时是最大不确定项（README.md:90 的性能记录与 evidence/render-performance-probe.json 的 1.99 FPS 无法互相印证，且日志缺失）→ M0 先实测再排期；无头/软件渲染慢 → 采集走系统 Chrome，M0 用 chrome://gpu 记录 WebGL renderer（本机有 RTX 5060 Laptop，`nvidia-smi` 已确认，但 Chrome 是否用它**未确认**）；**时基风险**：4 Hz 聚合帧、30 Hz 位姿包与最多 133 ms 的插值滞后叠在一起，若按聚合 tick 截图会截到中间态 → 第六章的「位姿包 tick＋应用关节值断言」是唯一判据，M0/M1 都要跑断言；**复位异步**：reset 期间 step 会被静默吞掉 → 每镜先等 `/api/health` 的 resetting=false 与 quality=live；**重启归零**：S12 停服重连后 clock/tick 归 0，不能接着拍；PNG 占盘 → 逐镜转片段即删帧；ffmpeg 滤镜串里 Windows 路径冒号要转义（本轮实测）；OpenMotion MCP 未接入 → 本方案零依赖，不构成阻塞。
- **内容真实性**：UI 顶栏墙钟入镜会暴露多时刻截图（上版 11:12→11:17 教训）→ 采集脚本隐藏 #appbar＋M5 抽帧专查；S12 例外，只遮墙钟、留 `#source-mode`（index.html:40），「时钟冻结」用 datawall 的「仿真时钟 s」（datawall.ts:56）而不是墙钟；上屏数字只取 3.1 出处表——节拍数（23.98／6.93→38.08／48.83／74.50／94.53／109.58）已对 DRIVE_TIMELINE.md:93-100、:131-138 核实；**S03 不得把 overview HUD 的 353／12 与 1053 同框**（206 是运行时总线标签数、无法静态核实，不上屏；概况 KPI 见 index.html:120-122、dashboard.ts:114-116；1053 只在 datawall 的「当前场内货物总数」，datawall.ts:60-61）；**变速镜头必须标倍率**：S04 0.5×、S05 0.5×、S06 2×（7 s 内走 14 仿真秒），S07 与 S08 是 1:1、不标倍率也不写「一趟 53 s」压缩；S08 只写四段 SIM 时刻；2.3 红线逐条进 M5 检查单。
- **版权与授权**：bgm.mp3 无授权记录不使用；外部参考片截屏（.box-agent-scratch/vid/ref_\*）不入片；硬字幕把字体烧进像素、不分发字体文件，用 Windows 自带的 msyhbd.ttc/Deng.ttf（本轮 `ls` 确认存在）；若用 AI 配乐/配音需自备付费 Key 并经用户同意额度。
- **时间**：S12 的停服一次安排在 M1 末尾集中做（拍板事项 5），避免二次打断；逐帧渲染安排过夜跑；旁白录音延期不阻塞画面链（SAPI 粗剪对位、成片前替换）；派生 45 s/15 s 版不进首版排期，主片验收后裁剪。S12 重连复拍要预留「复位＋60 s 重放」的时间，不能按「接着拍」估。
