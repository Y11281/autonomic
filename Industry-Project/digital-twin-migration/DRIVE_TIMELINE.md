# 完整驱动流程时间线（权威复核修订版）

> 修订：2026-11-19。本文已替代上一版观察稿，不再保留“待用户纠正”的猜测项。
> 所有时间均为**仿真秒（sim-s）**；首帧为 `1/60 ≈ 0.016667s`，60 Hz。约数只用于描述节拍，精确状态以证据事件为准。
> 本项目为纯独立数字孪生；下文“参考基线”指只读权威语义来源，不承载任何第三方框架署名。

## 0. 审核依据与结论

本次同时核对参考基线静态权威、参考基线自身 headless 验收、完整货物轨迹和浏览器同钟画面：

- 驱动程序与路由：参考基线 `src/editor/demo/demoScenes.ts`、`demoReference.ts`、`demoAcceptance.ts`。
- 设备行为：参考基线 `examples/parts/<pkg>/behavior.ts`；帧路由：`src/render/viewport/viewFrameRouting.ts`。
- 参考基线 90s 验收：**12/12 PASS**；ladder↔ST **5399 扫描、153 个共享变量、0 mismatch**，见 `evidence/gate1-whole-cell.log`。
- 1400s 完整故事：**83999 扫描、acceptance PASS、2425 相位事件、120956 设备事件**，见 `evidence/reference-story-timeline.json` 与 `evidence/gate1-story.log`。
- 稳定 `frame.ids` 逐货统计：`evidence/reference-story-timeline.json → cargo.entities`；提炼结果：`evidence/reference-story-analysis.json`。
- 浏览器同钟画面：`evidence/reference-observe-round4/observe-round4.json`、`evidence/gate1-observe-round4-corrected.log`，控制台无异常。
- 观察用 v12 参考副本与只读 source 的 1384 个 src/examples 文件逐一哈希相同；仅 v12 多出一个未被共享文件引用的 `src/render/drive-effects.ts`，见 `evidence/gate1-copy-equivalence.json`。

### 上一版必须纠正的结论

1. **首帧是 1053 件，不是 1054 件**；后续首见 **211 箱，不是 210 箱**；终态 1264 件。
2. 首帧货物为 **964 箱 + 89 托**。并非所有初始货物都永不动：38 件有明显工艺运动。
3. 货架静态库存为 **810 箱 + 55 托**，不是 793 箱；另有 134 个拖车静态箱和 16 个静态空托回托堆。
4. **5 箱/层 × 3 层 = 15 箱/完成托**，不是约 17 箱；**两排（row）组成一层**，不是“两层 row”。
5. `palletFull=true` 是程序初值；`PalletReady` 首帧为 false、约 1.12s 才为 true，二者不能混写。
6. `x>12.5` 只表示进入本文的“货架分析区”，不是完成上架。实际上架节点看叉车 `Truck.Step=30`。
7. 最后新箱在 1050.267s 首见，最后设备通道变化在 1059.067s；不是 1050s 后立即全部静止。
8. 里程碑必须按当时 PLC 状态命名：36s 才是缠膜中，80s 是升叉，94s 是降叉；42/58/92s 的旧文字标签并不准确。

## 1. 设备清单与职能

主线：箱从西侧拖车/柔性线进入 → 转向与排 row → 两排形成一层 → 机器人整层码垛 → 满托出料缠膜 → 转盘转向 → lane → 上架叉车入架。空托由供给叉车补到分发机，再逐张送至码垛站。

| 实例 | 包 | 职能与权威驱动 |
|---|---|---|
| pt_3 | box-spawner | 箱源；`LoadFlex` 允许时按 30/min 的标称间隔生成，实际受 `FlexFull` 联锁 |
| pt_2 | flex-conveyor | 拖车卸料柔性线；`FlexRun`、`SpawnRun`、分区零压积放与 `FlexFull` |
| pt_1 | roller-conveyor | 主进料；`Infeed=1.0m/s` |
| pt_145 | diverter | 转向犁；`Turn` 决定本排是否转向，不是出料转盘 |
| pt_150 | blade-stop | 挡停并对齐一排箱；`RowForm` |
| pt_151 | chain-transfer | 8 链排转移；`Shift` 顶升、`ShiftSpeed` 横移；实际 `raiseTime=0.15s` |
| pt_160 | six-axis-robot | 整层 5 箱一次真空拾取/放置；`ArmCmd/ArmExec/ArmIdle`，三个 Place 任务 |
| pt_162 | roller-conveyor | 码垛站辊道；`DeckRun` |
| pt_179 | chain-transfer | 7 链空托横向转入码垛站；`PalletLift/PalletXfer` |
| pt_206 | pallet-dispenser | 容量 10；逐张分发空托；`PalletDispense/DispBusy/PalletReady/MagLevel` |
| pt_205 | roller-conveyor | 空托进料；`PalletInfeed/PalletXfer=0.6m/s` |
| pt_207 | roller-conveyor | 满托出料；`PalletOut=0.4m/s` |
| pt_208 | stretch-wrapper | 旋转缠绕并将托盘与箱体 join 成单元载荷；`WrapStart/WrapDone/WrapInPos` |
| pt_209 | turntable-conveyor | 满托转向；`TurnCmd/TurnRun/TurnDone`，场景旋转速度 60°/s |
| pt_210 | roller-conveyor | lane 缓存与叉取位；`Lane=0.4m/s`，由下游光电形成 `LaneFull` |
| pt_216 | agv | **上架叉车**：满托 lane→货架→home，12 趟后 Done |
| pt_217 | agv | **供给叉车**：两堆各 8 张空托→dispenser magazine，2 趟后 Done |

辅助安全与检测：pt_192 安全门、pt_193/196/199 光栅、pt_143 条码扫描器、13 个 diffuse-sensor、pt_159 塔灯及急停/按钮。安全链由 `EStop/EStopDock/EStopGate/EStopSupply/EStopOutfeed`、`Guard` 和三路 `MutingSeq.Clear` 共同决定 `running/safe`。

## 2. 首帧初始态（t=0.016667s）

### 2.1 按稳定 ID 和轨迹分类

“工艺运动”采用首见位置最大位移 `>0.05m` 的审计口径；1cm 统计另保留在 `cargo.summary`，其中拖车箱 id=120 仅有约 1.007cm 沉降，不算工艺搬运。

| 类别 | 数量 | 1400s 内行为 |
|---|---:|---|
| 柔性线排队箱 id=1..5 | 5 箱 | 全部进入码垛/出料流程；不是静止 backlog |
| 拖车箱 id=6..139 | 134 箱 | 无工艺位移，属于静态布景 |
| 初始满托 id=140 + 15 箱 id=141..155 | 1 托 + 15 箱 | 首托立即出料、缠膜并由首趟上架叉车入架 |
| 供给库存两堆 id=156..171 | 16 托 | 两趟供给叉车分别运走，每堆 8 托 |
| dispenser 初始托盘 id=1053 | 1 托 | 进入空托供给流程 |
| 货架库存 | **810 箱 + 55 托** | 54 个静态满托单元，无工艺位移 |
| 回托堆 id=172..187 | 16 托 | 两堆静态空托，不属于供给叉车两趟路线 |
| **合计** | **964 箱 + 89 托 = 1053 件** | 38 件工艺运动；其余 944 箱 + 71 托无工艺运动 |

首帧后共首见 211 个新箱、0 个新托盘；所有托盘都来自初始 89 托。最终 `1053 + 211 = 1264`，不能用终态减错误的初始数来推新生量。

### 2.2 控制与设备状态

- `Main.palletFull=true`、`OutStep=100`：初始满托等待出料，因此首轮 OutStep 立即推进。
- `PalletReady` 首帧为 false，约 1.12s 才为 true；这是 dispenser bay 光电状态，不等同 `palletFull`。
- 两辆叉车停 home：pt_216 `(24.51396,0,-11.56802,180°)`；pt_217 `(-0.67198,0,-5.65198,-90°)`。
- 机器人处于 Home 关节位；后续 `ArmCmd=1` 是整层 Pick，`2/3/4` 分别放置第 1/2/3 层。
- `Stop=true`、`Guard=true` 为初始 overlay，`Start` 在 0.5s 按下、1.0s 释放。`MainTask=10ms`，100ms 只是无任务表程序的 fallback，不能写错扫描周期。

## 3. 完整工艺时间线

### 3.1 初始满托先出料（0.02→58.82s）

`OutStep` 首循环：

| 时刻 sim-s | 状态与动作 |
|---:|---|
| 0.02 / 0.03 | 100→105→106；允许出料并等待 `WrapInPos` |
| 6.93 | `WrapStart=true`，进入 107；出料暂停，开始缠膜 |
| 6.93→38.08 | 底部 1.5 圈→检测爬升→顶部 1.5 圈→下降→归位；18rpm、60% overlap |
| 38.08 | `WrapDone`；`ctx.join` 将托盘与箱体组成单元载荷，恢复出料 |
| 47.63 / 48.83 | 到 `TurnEye` 后先静置 1.2s，再令 `TurnCmd=-90` |
| 50.83 | 转盘到位，进入 laneRun |
| 56.82 | `LaneFull`，停 lane、`TurnCmd=0`，上架叉车请求启动 |
| 58.82 | 转盘回零完成，`OutStep=0` |

**注意**：36s 是缠膜进行中；42s 已离开缠膜步骤。缠膜 enable 中断时会制动并保持相位，恢复后继续，而不是重新播放动画。

### 3.2 供给叉车第①趟（7.03→20.55s）

`Supply.Step`：0→5/6→12/14/16→20→22→24/25→30→32→40→0。

- 7.03 请求，7.07 起有整机位姿运动；10.77 进入 Step20，约 600ms 升叉。
- 17.07 进入 Step30，约 600ms 降叉，把 8 张空托装入 magazine。
- 19.63 到 Step40，20.55 回 0；21s 时已停驻。
- 路线仅在 `x=DISPENSER_X` 南北线上：home→转向点→地面堆→magazine→home。

### 3.3 排 row、组层与机器人整层码垛（典型约 25.1s/层）

1. `BoxAtEye` 上升沿使 `rowSent++` 与 `Cases++`；本排 `rowTarget` 为 3（转向）或 2（直行）。
2. `RowReady AND rowSent≥rowTarget AND NOT shifting AND NOT picking` 持续 1s，`RowPacked.Q` 触发 `rowDone`。
3. `shifting` 建立后：PLC 的 `Raised` 等待 0.2s；链转移自身按 `raiseTime=0.15s` 顶升 0.095m。随后 `ShiftSpeed=1.0`，`ShiftPulse=2s`，完成后 `rowsPushed++`。
4. **两排组成一层**：一排 2 个直箱 + 一排 3 个转向箱，共 5 箱。`rowsPushed≥2 AND LayerReady` 形成 `layerDone`。
5. 机器人 Main.Step：0 等 `layerDone AND NOT palletFull` → 10 整层 Pick → 20 按 `placeIdx+2` Place → 0。
6. 首次：23.98 开始 Pick、25.23 开始 Place、27.47 回 0。`picking=true` 时 `Infeed/RowForm=0`，不是全局假节拍。
7. **3 层 × 5 箱 = 15 箱/完成托**。最后一层放完且 `OutStep=0` 时才置 `palletFull` 并请求下一次出料。

1400s 内共 39 次层拾取，形成 13 个新满托。约 25.1s 是常见层周期，不是覆盖所有等待和阻塞的固定周期。

### 3.4 空托分发与补给

- `PalletDispense` 的上升沿触发一次真实机械循环：落堆→叉退出→提升一层→叉进入→剩余托堆抬起；`DispBusy` 保持到最底托可离开。
- 本场景 `autoFeed=false`、`autoRefill=false`，不会凭空补托；补给来自叉车运来的真实托盘。
- `MagLevel=0 AND NOT PalletReady` 持续 1s 才触发 `MagEmpty.Q` 和 Supply 请求。
- 第②趟：653.67 开始，658.85 升叉，666.55 降叉，669.12 到 Step40，670.03 回 0；此后 Supply Done。
- 两趟共输入 16 张空托，另有 16 张回托堆静止空托，不能混为同一批库存。

### 3.5 上架叉车 12 趟（56.82→1000.32s）

`Truck.Step`：0 等 `LaneFull AND NOT laneRun` → 5/6 获得许可 → 12/14/16 进拾取位 → 20 升叉 → 22 穿巷道 → 24/25 进 bay → 30 降叉放托 → 32 退出 → 40 回 home → 0。

- 首趟：56.82 请求；79.37 进入 Step20，80.03 完成约 600ms 升叉；93.88 进入 Step30，94.53 完成约 600ms 降叉；109.58 才回 0。
- 实际运动段约 56.85→109.57s。80s 是升叉观察点，94s 是降叉观察点；58s 和 92s 只是途中状态。
- 12 趟运动段起点依次为：56.85、137.88、218.85、299.83、380.80、461.77、542.75、623.73、704.70、785.68、866.65、947.63。
- 第 12 趟在 1000.32s 回 0；`Truck.Done` 已于 993.77s 置位，叉车最终停 home，填完 12 个储位。

### 3.6 后续满托出料与有限终态

- 13 次新满托对应 `OutStep=100` 的时刻：77.47、152.77、227.95、308.32、389.18、470.22、551.17、632.20、713.18、794.13、875.02、956.07、1037.02。
- 加上初始满托，出料状态共请求 14 次；最后请求停在 `OutStep=100` 等待，不能把它当成已完成出料。
- 1050.267s 最后一个新箱首见；1058.90s 仍有 `layerDone=true`，说明已有层在等待，而不是箱源停止就代表流程立即结束。
- 1059.067s 是最后设备通道变化；之后到 1400s 无设备事件。终态 1264 件，Truck Done、Supply Done，剩余满托受 `LaneFull`/储位完成限制留在流程中。
- 独立 viewer 的“静默后复位重演”是展示层显式功能，不是参考基线原演示自身行为，验收时必须分别记录 cycleId。

## 4. 单趟旅程与节拍的正确口径

### 4.1 初始箱 id=1（不是新生箱）

- 首帧 t=0.0167 已在柔性线 `(-2.779,1.2,0.039)`，因此应称“首见”，不能称“spawn”。
- 5.55s 到拾取区；137.08s 随托进入东侧出料分析区。
- 168.883s 进入 `x>12.5` 的货架分析区；所属第二趟叉车直到 **174.87s 才进入 Step30 放托**。

### 4.2 首个真正新生箱 id=1054

- 0.0333s 在箱源 `(-18.7635,1.247275,0.039)` 首见。
- 168.983s 进入货架分析区；同样按第二趟 Step30 的 **174.87s** 作为放托节点。

### 4.3 初始满托托盘 id=140

- 首帧在码垛站；55.07s 到出料分析区；88.20s 进入货架分析区。
- 首趟叉车 **93.88s 进入 Step30 放托**，94.53s 完成降叉并准备退出。
- 因此“88.6s 上货架”只能描述旧的区域采样，不能作为实际放托完成时间。

### 4.4 稳态与等待

- 箱源标称 30/min，即许可连续为 true 时约 2s/箱；`LoadFlex = safe AND NOT FlexFull` 会形成联锁间隔。全故事 211 箱/约 1050s 的平均约 5s/箱，不能替代设备设定值。
- 机器人整层而不是逐箱拾取；15 箱/满托。出料常见约 80s，叉车上架间隔约 81s，但 LaneFull 与出料占用会引入额外等待。
- 货物旅程必须分别记录：首见、到工位、进入分析区、Step30 放托。单一“上货架耗时”会混淆空间观察和实际工艺完成。

## 5. 信号与设备配合追溯

```text
LoadFlex → 箱源生成 → Flex 分区积放/SpawnRun → Infeed/BoxAtEye
  → rowSent/rowTarget → RowPacked → shifting → Shift + ShiftSpeed
  → rowsPushed=2 + LayerReady → layerDone
  → ArmCmd/ArmExec/ArmIdle（整层 Pick + 三层 Place）
  → palletFull → OutStep → PalletOut
  → WrapStart/WrapDone + join → TurnCmd/TurnDone → Lane/LaneFull
  → Truck.Request → RackCmd/RackExec/RackFork → Step30 放托 → 12 趟 Done

空托侧：MagLevel=0 AND NOT PalletReady → MagEmpty
  → Supply.Request → SupplyCmd/SupplyExec/SupplyFork（两堆各 8 托）
  → PalletDispense/DispBusy → PalletInfeed/PalletXfer/PalletLift → PalletReady

安全：五路 EStop + Guard + Case/Feed/Out Muting.Clear
  → running/safe → ArmEnable/CycleEnable/各输送 Enable
```

| 阶段 | 必须同时核对的证据 |
|---|---|
| 排 row | PLC rowSent/rowTarget/RowPacked、pt_145/150 状态、实际箱 ID 位置 |
| 组层 | rowsPushed/LayerReady/layerDone、pt_151 lift、两排共 5 箱 |
| 码垛 | Main.Step、ArmCmd/ArmIdle、21 个机器人 link、整层真空抓取 |
| 缠膜 | OutStep=107、WrapStart/WrapDone、arm/lift、dressings 与 join 后单元载荷 |
| 转向 | TurnSettle、TurnCmd/TurnDone、pt_209 rotate、载荷随盘转动 |
| 上架 | LaneFull、Truck.Step/RackFork、AGV basePoses、Step30 与货物入架轨迹 |
| 补给 | MagLevel/MagEmpty、Supply.Step/SupplyFork、pt_206 carriage/forks 与真实托 ID |
| 安全 | 五路急停、Guard、三路 Clear/Muted、设备 enable 中断和恢复后相位保持 |

## 6. 审核后仍需在迁移验收中证明的事项

时间线本身已经由上述证据关闭；以下不是待猜测的语义，而是实现验收门：

- 独立生产运行时不能依赖完整参考基线 editor/demo 或 SSR，且仍需实时执行 PLC + 行为 + Jolt。
- 38 个设备包及 `_shared` 共享模块、完整 1400s 八槽帧、逐货轨迹、所有活动设备 link 的同输入 parity。
- 初始静态库存与 38 件工艺运动初始货物在 twin 中按相同 ID、相同轨迹出现，不能只核对总数。
- 货架分析区与 Step30 放托都要有探针，不能用区域到达替代上架完成。
- 参考基线有限终态与 viewer 显式循环复位必须分开验收。
- 真实 PLC 地址与现场遥测不属于这份时间线，未提供前仍不得声称已验证；资产权利见 `THIRD_PARTY_NOTICES.md`。