# 开发任务内容文档（WBS · 架构师兼三维建模师 + 开发）

> 版本：`dev-tasks@3`（2026-11-19）。本文把项目拆成**可执行、可验收**的任务，标注负责角色、输入、产出、
> 完成判据、依赖与状态。与 `docs/DELIVERY.md`（交付总览）、`docs/ROADMAP.md`（P1–P6）对齐；
> 编号 A/B/C/D/E 为本文 WBS 分组，括号内映射总览 T# / 路线 P#。
> 状态：✅ 已验收｜🔶 部分｜⬜ 未开始｜⛔ 外部阻塞。角色：AR=架构师兼建模师，DV=开发，QA=验收。
> **全局前置门 G0：驱动复刻/节拍类改动必须先纳入用户对 `DRIVE_TIMELINE.md` 的纠正；未纠正前不做。**
> 本项目为纯独立数字孪生；"参考基线"指只读权威语义来源，不承载任何第三方框架署名。

---

## A. 架构 / 运行时 / 驱动（AR 主导，DV 实现）

| ID | 任务 | 输入 | 产出 | 完成判据 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| A1 | 忠实运行时内置 + 适配器 (T4) | 参考基线 PLC/行为/Jolt | runtime/ + 内置运行时工厂 + 世界适配器 | whole-cell/live 133358/0/0；adapter 45008/0/4.9e-7 | — | ✅ |
| A2 | 权威 FK 层 + getCatalog 接线回归 (T5) | catalog/contract/manifest | live.ts + rig-fk.ts + overview 接线 | 同钟 robotMaxΔ=0；verify 150/150；**新增回归断言 bind().bound>0** | A1 | ✅（回归测试待补→A6） |
| A3 | 八槽钩子等价层 rig-appliers (T6) | 参考基线零件钩子 + GLB 节点树 | rig-appliers.ts | parity 209656/0/1e-5；7 路 BEFORE/AFTER | A1 | ✅ |
| A4 | 货物忠实移植 (T7) | 参考货物流实现 | cargo.ts | count=真实 BoxFrame.count(1264)；存货不动 | A1 | ✅ |
| A5 | 确定性步进/命令 API | 世界适配器 running 门 | /api/batch 同步步进法 | 同钟可复现到达 T；暂停态 step 空操作被文档化 | A1 | ✅ |
| A6 | **FK 绑定回归测试（防冻结复发）** | A2 事故 | tools/ 回归脚本 + CI 门 | 断言 bind().bound>0、verify 全 consistent、getCatalog 已接线；失败即红 | A2 | ⬜ 新增 |
| A7 | **同钟比对扩到全设备 link 级** | matched-clock harness | 扩里程碑/探针 + compare 全设备 | 缠膜/转盘/链转移/分发机/转向犁/挡板/安全件 link Δ 报告；容差注明时序 | A2,A5 | 🔶 新增（现仅 robot+AGV 展开，其余含在 150/150） |
| A8 | **货物逐箱轨迹级比对** | reference-story-timeline 轨迹 | 轨迹比对脚本+证据 | 新生箱 ID 轨迹与参考基线同钟一致；存货静止确认 | A4 | ⬜ 新增（现以实例数/位置变化为证） |
| A9 | 全关节类型数值验收 (T14/P1) | contract 全关节 | 逐类到限位/rest/联动证据 | 每类关节到限位+rest 恢复+真实联动对比 | A2 | 🔶（pt_151 已验收） |

## B. 三维建模 / 精修 / 资产（AR 主导）

| ID | 任务 | 输入 | 产出 | 完成判据 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| B1 | 静态迁移+结构审核 (T1/T2) | 参考基线场景 | models/ + manifest | 177/177 可读 0 错；353 实例；三角面与 manifest 一致 | — | ✅ |
| B2 | chain-transfer blockout (T11/P2) | 权威 variant + 参考图 | refine/chain-transfer blockout | IoU 0.9853/scaleDelta 0.0083；strict 0/0；自交 0；六面 bounds 一致 | B1 | ✅ |
| B3 | chain-transfer 后续 pass + 正式 GLB (T12/P2/P3) | blockout + 状态门 | 8 pass + variant 替换 + factory graft | 状态门全过；结构/材质/动作就绪；7/8 lane 分别验收；hash+回滚 | B2 | 🔶（v13 已试点；**v12 止于 blockout**，交付合并对齐） |
| B4 | 其余设备精修 (T13/P6) | pt_179 7-lane、diverter/turntable、传感器/安全件 | 各 variant + 验收 | 状态门全过 + 两 variant bounds/关节验证 | B3 | ⬜ |
| B5 | 12 个 unlit 材质 PBR 复核 (T13/P6) | 材质清单 | PBR 修正 + 视觉对照 | 无 unlit 误用；视觉回归过 | B4 | ⬜ |
| B6 | 性能优化：lane 合并/实例化 (T16) | draw call 基线 | 优化后 GLB/实例化 | 优化前后 parity+视觉同过；命名节点保留；draw calls 下降 | B3 | ⬜ |

## C. 前端 / 大屏 / 交互（DV 主导，AR 评审）

| ID | 任务 | 输入 | 产出 | 完成判据 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| C1 | 四视图 + 共享 appbar/弹窗 (T8) | 帧契约 | overview/walk/control/datawall | 实机 console 0；同 tick 对账 | A1 | ✅ |
| C2 | 大屏 KPI/标签/速度/事件 (T8) | snapshot/tags | datawall | 206 标签；count≠吞吐等口径正确 | C1 | ✅ |
| C3 | 交互/可访问性/响应式 | SPEC §7 | 键盘/ARIA/reduced-motion/三档响应式 | 主任务端到端；分辨率门过 | C1 | 🔶 |
| C4 | 数据源抽象 + 真实远程接口 (T15/P5) | LocalJointSimulator | 数据源接口 + 远程实现 | API/stale 规则；保留本地仿真 | C1,A1 | ⬜ |

## D. 协议 / 后端 / 现场（DV 主导，⛔ 外部输入）

| ID | 任务 | 输入 | 产出 | 完成判据 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| D1 | 协议基础设施 (T9/P4) | Modbus/OPC UA 规范 | gateway+适配器+面板 | loopback 7/7 + 4/4 写往返；标"模拟器" | A1 | ✅ 基础设施 |
| D2 | 真实现场 PLC 接入 (T10/P4) | **现场地址表（外部）** | field-addresses 绑定 | 真实读→写→读往返成功才 verified:true | D1+外部 | ⛔ |
| D3 | 生产后端 (T15/P5) | API 定义 | 持久化/鉴权/所有权/WS/报警确认 | 安全默认（回环/同源/RBAC/TLS 前不 0.0.0.0） | C4 | ⬜ 可选 |
| D4 | 可选 SLAM/RTK 定位适配 | 现场标定+定位源 | basePoses 缝适配器 | surveyed 原点/旋转+融合+插值；不替代仿真权威 | D2 | ⬜ 可选 |

## E. 验收 / 交付 / 文档（QA + AR）

| ID | 任务 | 输入 | 产出 | 完成判据 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| E1 | 工业验收基线执行 | INDUSTRIAL_ACCEPTANCE | 证据集 | §3 各门过；未验证项如实 | 全部 | 🔶 持续 |
| E2 | 真实 GPU 性能验收 | 验收机 | 性能报告 | median≥30/1%low≥20；无内存增长；否则 not-verified | B6,C1 | ⬜ |
| E3 | 交付合并 v13 (T17) | v12 本轮 + v13 试点 | 覆盖交付 + PACKAGE_VERIFICATION | 干净启动+哈希+parity+四视图 smoke | B3,E1,E2 | ✅ |
| E4 | 文档账本/交接 (T18) | 本轮成果 | README/DESIGN_*/DEV_TASKS/HANDOFF | 文档与实测一致；冲突回改 | 持续 | ✅ 持续 |

---

## 执行顺序与纪律

1. **G0**：先等/纳入用户纠正 `DRIVE_TIMELINE.md`；据此修订时间线后才做驱动节拍类改动。
2. 优先补**防复发/扩验收**：A6（FK 绑定回归）→ A7（全设备同钟）→ A8（货物轨迹）→ A9（全关节）。
3. 建模单线程：B3 收尾（v12 对齐 v13 试点）→ B4 → B5 → B6；一次只推进一项重建，状态门先行。
4. 现场类 D2/D4 保持 ⛔/⬜ 直到外部输入到达；不得猜地址、不得把 loopback 当现场。
5. 每个任务完成必须附 evidence 路径+数字；未生效路径报"未生效+卡在哪"；不宣布整体完成。
6. 交付 E3 仅在用户明确最终交付时执行；本轮不覆盖 v13。