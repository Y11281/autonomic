# 项目设计方案（架构师兼三维建模师视角）

> 版本：`design-proposal@3`（2026-11-19）。读者：本项目**架构师兼三维建模师**。
> 本文回答"系统怎么搭、驱动怎么来、设备怎么配合、模型怎么建与怎么换"。
> 规范性细节（schema/命名/导出/验收阈值）见 `docs/DESIGN_SPEC.md`；任务分解见 `docs/DEVELOPMENT_TASKS.md`；
> 驱动故事时间线见 `DRIVE_TIMELINE.md`；任务总览与状态见 `docs/DELIVERY.md`、`docs/DEVELOPMENT_TASKS.md`。
> 冲突时以"本轮实测证据"为准（`evidence/`），并回改源文档。
> 本项目为**纯独立数字孪生**，不依赖任何外部工业编辑器框架/服务/CDN；资产权利见 `THIRD_PARTY_NOTICES.md`。

---

## 1. 设计目标与不可妥协的原则

1. **独立性**：交付物只依赖迁移出的 GLB / manifest / 契约 / 自研运行时；不重新引入任何外部编辑器、运行时、SSR 或 CDN。
2. **语义忠实**：设备"怎么动、灯怎么亮、传感器怎么读"的唯一权威是**参考基线**的
   零件行为模块 + 编译 PLC 程序（ST/ladder）+ Jolt 物理。
   验收唯一门是**同输入 parity / 同钟世界位姿一致**，不是"它在动"。
3. **几何 / 布局 / 语义三分离**：保证每台设备换模型后仍可驱动（见 §4）。
4. **真实数据优先**：禁止 demo/占位/假数据；未验证项（现场地址、真实 GPU 性能）如实标注。
5. **分阶段、单线程推进**：每阶段先定证据与完成判据再动手；一次只推进一项重建。

## 2. 总体架构

```
┌─ 参考基线（只读权威） ─────────────────────────────────────────────┐
│  零件行为模块 / 编译 PLC / 参考 ST 程序 / 参考路由表                  │
└──────────────┬───────────────────────────────────────────────────┘
               │ 内置（编译产物 + Jolt wasm + IEC 解释器）
               ▼
   runtime/  +  viewer/src/sim/ 内置运行时工厂模块   ← 忠实运行时（PLC+行为+Jolt）
               │  BoxFrame（八槽 + raw.beamHits + count）
               ▼
   viewer/src/sim/ 世界适配器模块   ← 适配器：BoxFrame → DeviceRuntime/snapshot/TagBus（只搬运不发明）
               │  /api/frame · /api/stream(SSE 250ms) · /api/command · /api/batch
               ▼
   viewer/serve.mjs（Node 后端：静态 dist + API + 16ms 固定步长 dt=1/60）
               │  frame.raw（含 joints/subPoses/basePoses/conveyorSpeeds/lamps/…）
               ▼
   前端四视图（overview/walk/control/datawall，共享 appbar，可弹窗）
     ├─ live.ts + sim/rig-fk.ts      ← joints/subPoses 权威 FK（整棵 link 树）
     ├─ rig-appliers.ts              ← 其余槽钩子语义等价（lamps/banks/spins/scrolls/beams/squashes/basePoses）
     ├─ cargo.ts                     ← 货物（忠实移植参考货物流实现；存货按设计不动）
     └─ protocol/（gateway+Modbus+OPC UA+面板）← 现场接入缝（地址表空、verified=false）
```

要点：
- **驱动源现为内置忠实 SIM 运行时**，非现场 PLC；206 个运行时标签为仿真值，UI 区分 SIM/在线。
- **帧路由八槽**（权威帧路由表）：basePoses / joints / subPoses / copySpeeds / lamps / displays /
  conveyorSpeeds / values + raw.beamHits。joints/subPoses 归权威 FK；其余归 rig-appliers；不重实现关节语义。
- **确定性步进**：`/api/batch [resume, …step(≤60s/段), pause]` 单请求同步执行（Node 单线程），
  自动循环无法插入 → 同钟比对可复现。`advance()/stepOnce()` 受 `running` 门控，暂停态单 step 为空操作（设计如此）。

## 3. 驱动原理与设备职能（架构必须尊重的语义）

驱动 = 参考基线的 compiled Palletizer PLC 程序（ST）+ 每零件行为 + Jolt，逐步互锁运行。
**不存在全局假节拍**；一切相位由信号握手推进。完整故事与时间窗见 `DRIVE_TIMELINE.md`，此处给架构结论：

- **主线（箱→托→货架）**：西箱源 SpawnRun → 进料 Infeed=1.0 → BoxAtEye → rowSent → RowPacked(1s) →
  shifting → Raised(0.2s) → ShiftSpeed=1.0 → ShiftPulse(2s) → rowsPushed；两 row=一层 → layerDone →
  机器人 Main.Step 0→10(拾)→20(放)→0（3 层=1 托，循环≈25.1s）→ palletFull → OutStep 100→…→140
  （缠膜→转盘 -90°→lane，≈80s）→ LaneFull → 上架叉车 Truck.Step（12 趟，每趟≈53s 运动、间隔≈81s）。
- **空托侧**：MagLevel=0 → MagEmpty → Supply.Request → 供给叉车 Supply.Step（两趟各 8 张）→
  PalletDispense → PalletInfeed/Xfer=0.6 → 码垛站 PalletReady。
- **设备职能分工（建模/绑定时的 partId 语义）**：
  pt_3 箱源；pt_2 进料柔性带；pt_145 转向犁；pt_150 挡板；pt_151 链转移①(row→层)；pt_160 六轴机器人；
  pt_162 码垛站辊道；pt_179 链转移②；pt_206 托盘分发机；pt_205 托盘进料辊道；pt_207 出料辊道；
  pt_208 缠膜机；pt_209 转盘；pt_210 lane 辊道；**pt_216 上架叉车（满托→货架）**；**pt_217 供给叉车（空托→dispenser）**。
  辅助：pt_192 安全门、pt_193/196/199 光栅、pt_143 条码、光电族、pt_159 塔灯。
- **货物真相**：t=0 静止存货 1054（货架 793+backlog 173+其他 88）**按设计永不动**；新生 210 箱；终态 1264。
  `BoxFrame.count` 是场内物理货物数，**不是吞吐**。架构与大屏不得把存货静止误报为故障或把 count 当 OEE。
- **有限故事**：~1050s 活跃后静默；twin 演示循环在静默 30s 后忠实复位重演。

## 4. 三维建模策略（几何/布局/语义分离）

- **几何**：`models/*.glb`（177 可读）。`factory.glb` 已烘焙实例变换 → **不得再叠 manifest 变换**（双重变换=错位）。
- **布局**：`data/manifest.json`（353 实例、180 模型记录、单位 metre、上轴 Y、实例参数、rest 参考）。
  实例变换是摆放唯一权威；换 variant 不改实例变换。
- **语义**：`contracts/device-drive-contract.json`（关节 name/link/type/axis/min/max）、
  `source/catalog.json`（**FK rest 唯一来源**：link.offset/quat/rotation + offsetParams）。
  `source/poses.json` 是 rest∘waypoint0 的**运行位**，**绝不当 rest**（否则首 waypoint 应用两次）。
- **可驱动性保留**：每个被驱动 link 必须在 GLB 里保留**命名节点**（`userData.linkName`，如 chainBank/partEnd/deck/
  basePivot/upperArm/…），保持 joint name/type/axis/min/max 与**精确局部 origin/bounds**。
  程序化 link（frame/box/cylinder）可被导出溶解，FK 用"最近真实锚祖先"parent⁻¹×world 写回（见 SPEC）。
- **精修路线**：改**场景在用的 variant**，不改 catalog 模板；img2threejs 状态门先行、服从 hard stop；
  blockout→structural→form/material/lighting/interaction/optimization；替换前 hash+回滚（backups/），
  替换后验证摆放/关节/六面 bounds/场景一致。7-lane 与 8-lane 变体**分别验收**，不共享结论。
- **性能**：重复 lane 合并/实例化降 draw calls；保持命名节点；优化前后 parity+视觉对照同过。

## 5. 前端与协议架构

- 四视图共享同一客户端契约（同 tick 的 KPI/设备/报警/三维可互相对账）；`?view=` 路由 + 可弹出独立窗口。
- 数据源抽象：本地忠实 SIM 为默认；预留真实远程实现接口（ROADMAP P5），保留本地仿真模式。
- 协议层 gateway + Modbus TCP + OPC UA 适配器 + 面板；`data/field-addresses.json` 空、`writeThrough=false`。
  **loopback 仅证明适配器路径，不证明现场**；`verified:true` 仅在真实读→写→读往返成功后。
- 可选定位接入（SLAM/RTK）：只走 `basePoses` 缝（pos+yaw），需 surveyed 原点/旋转标定 + IMU/里程计融合 + 插值；
  **不得替代仿真权威、不得发明地址**（未标定直接灌入=错位类 bug）。

## 6. 关键风险与对策

| 风险 | 对策 |
|---|---|
| 渲染冻结/错位（曾发生：getCatalog 漏接致 FK 0 绑定） | 接线回归测试 + 同钟 link 级比对 + FK verify() 自检纳入验收 |
| 双重变换（factory 烘焙 + manifest 叠加） | SPEC 明令禁止；换 variant 只重指子树 |
| 假驱动复活（legacy behaviorFor/节拍） | legacy 隔离、serve 不 import；parity 门复跑 |
| 把存货静止/闭窗全静止误报故障 | 语义口径写入 SPEC 与大屏文案 |
| 现场地址猜测 | 地址表空+verified=false 硬默认；往返成功才置真 |
| 性能虚报（SwiftShader） | 无真实 GPU 证据一律 not-verified |

## 7. 阶段划分（与 ROADMAP 对齐）

P1 全关节数值验收 → P2 chain-transfer 后续 pass → P3 正式 variant 落地 → P4 协议/模拟 PLC →
P5 后端深度联动 → P6 其余精修+最终验收+v13 合并。**驱动复刻的下一步以用户纠正 `DRIVE_TIMELINE.md` 为前置。**