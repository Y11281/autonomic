# 全链路最终审查（设备模拟 → 设备数据 → 协议解析 → 三维建模 → 前端 → 后端）

审查日期：2026-12-10
审查对象：`Industry-Project/digital-twin-migration`
审查基线：`viewer/dist` 构建戳 `2026-12-10T01:31:27.993Z`

---

## 0. 结论

**一条环已经闭合，且每一跳都有可执行断言。**

- 驱动权威是 vendored 确定性运行时（迁移 scene + 编译后 ST 程序 + 设备 behavior + Jolt 物理），60 Hz 固定步长。
- 43 个 PLC 标签与 12 台设备的状态镜像（共 100 条绑定 / 112 个寄存器）走 **真实 Modbus TCP**：仿真出站 → 编码 → 独立进程从站 → 读回 → 解码 → 驱动镜像 → 三维。
- 上位机控制字（Start/Stop/Guard/Reset/Auto）**不再直接改内存**：先编码写进从站寄存器，仿真在下一个解码周期读到它才动。断线则冻结，不补间、不回退设计参数。
- 三维前端无 glTF 自带动画片段、无 GSAP/anime、无 `Math.random` 参与仿真；断线不启用任何替代仿真（`source-bootstrap.ts:28`，`local-source.ts` 已删除）。

这仍然是**仿真**，不是现场 PLC 遥测。本文第 6 节把"不能说的事"逐条列清。

---

## 1. 六环判定表

| 环节 | 判定 | 依据 | 边界 |
|---|---|---|---|
| 设备模拟 | 真实 | `runtime/engine` 确定性引擎 + 60Hz 累积器（`viewer/serve.mjs` 步进循环）；输入来自 PLC 程序与从站解码值 | 仿真，非现场 |
| 设备数据 | 真实 | `TagBus`（`engine.ts:87-146`）+ `DeviceRuntime`；`applyFrame` 只搬运不发明 | 内存总线 |
| 协议解析 | 真实（回环） | `modbus.ts` 编解码；`gateway.ts` 块读/publishTags/startLoop；`field-sim.mjs` 独立从站；100 条绑定全部读→写→读验证 | 对端是本机仿真从站，**不是现场 PLC** |
| 三维建模 | 真实 | GLB 由 `source/scene.json` 脚本导出（`tools/batch-export.mjs`）；节点名 `pt_<n>` 与遥测实例 id 一致；23 台设备 / 86 个关节 link / 353 个实例全部命中（`evidence/model-bindings.json`） | 资产来自迁移，非现场重建 |
| 前端 | 真实驱动 | `pose-player.ts` 快照插值不外推；`live.ts` 权威 FK；`cargo.ts` 读原始 BoxFrame；`beams.ts` 读 `beamHits` | 4Hz 聚合帧 / ~30Hz 位姿 |
| 后端 | 真实 | SSE 帧与位姿通道；命令/租约/审计/状态留存 | 鉴权与 TLS 仅在环回与自签范围验证 |

---

## 2. 协议环（本次审查的核心改动）

```
UI 按钮 ──POST /api/command──▶ ctl.* / PLC 标签
                                  │ encode（scale/offset → raw，32 位按 wordOrder）
                                  ▼
                         ModbusTcpClient ──MBAP 帧──▶ 127.0.0.1:1502
                                                          │ 独立进程 viewer/field-sim.mjs
                                                          │ 112 个保持寄存器镜像
                         ModbusTcpClient ◀──响应帧───────┘
                                  │ decode（float32 / uint16 / int32）
                                  ▼
                    fieldMirror（解码后工程值）
                                  │ 与 engineState 比对：|decoded − sim| ≤ 1e-3
                                  ▼
        scene-world.applyFieldReadback → 输送面速度 / PLC 输入 overlay / 分歧告警
                                  │
                                  ▼
                   snapshot + sim-frame + sim-pose ──SSE──▶ Three.js
```

已实现的关键行为：

1. **块读**：一次 FC3 取回全部 112 个寄存器（`gateway.readBlock`），一帧的驱动值对应同一个往返，避免逐条读的抖动。
2. **驱动只认解码值**：环确认期内 `applyFrame` 的输送面速度取 `state.<id>.speed` 的镜像值；镜像里没有该设备就如实标停止（`scene-world.ts`）。
3. **分歧检测**：仿真真值（`engineState`）与线上值（`fieldMirror`）逐标签比对，不一致必告警 `PROTOCOL_DIVERGENCE`，并写进快照 `protocol.mismatches`。
4. **断链冻结**：超过 2 s 没有成功回灌 → `loopConfirmed=false` → `quality.state='degraded'`、`reason=PROTOCOL_LOOP_STALE`、`driveSource=frozen`、告警 `PROTOCOL_LOOP_STALE`；画面保留最后一次确认值。
5. **控制走线**：`POST /api/command {kind:'tag', tag:'Start'}` 返回 `QUEUED_TO_FIELD`，先写进从站寄存器；PLC 输入由解码回灌注入，内置时间线在外部输入模式下不再消费（`twin-runtime.mjs` 的 `externalInputs` 开关）。
6. **演示也走线**：`--demo-script` 把原 90 s 控制字按时序写进从站，而不是直接注内存。

`viewer/field-sim.mjs` 的可信性来自它的**无逻辑**：它只存 16 位字、读回同一批字，不含任何设备行为，因此不可能伪造设备动作，只能证明字节真的过了一次 TCP。

---

## 3. 物体级驱动表（抽查 12 类）

| 物体 | 驱动字段 | 是否真连 | 备注 |
|---|---|---|---|
| 六轴码垛臂 | `raw.joints[partId].j1..j6` → FK | 是 | `live.ts:95-121,213-234` |
| 托盘机叉/升降 | `raw.joints.lift/forkW/forkE` | 是 | `engine.ts:632-634` |
| 链条提升 | `raw.joints.lift` | 是 | `engine.ts:288` |
| 安全门/挡停/分流 | `raw.joints.swing/raise/ext3` | 是 | `engine.ts:346,369` |
| 转台 | `raw.joints.rotate` | 是 | `engine.ts:423` |
| AGV 整机 | `raw.basePoses[partId].pos/yaw` | 是 | `rig-appliers.ts:441-471` |
| AGV 轮 | `raw.joints.wheelLF/LR/RF/RR` | 是 | `engine.ts:923` |
| 输送辊 | `raw.values[partId].speed` → UV 偏移 | 是（环启用时改用解码镜像） | **已删除 `params.speed` 兜底** |
| 塔灯/信标/真空 | `raw.lamps[partId][name]` | 是 | `rig-appliers.ts:493-504` |
| 真空吸盘压扁 | `raw.lamps.vacuumLamp` + 指数平滑 | 是 | `rig-appliers.ts:538-549` |
| 传感/光幕 | `raw.beamHits` + FK | 是 | `beams.ts:253-321` |
| 货物/托盘/裹膜 | `raw.count/positions/quats/halfExtents/colors/kinds` | 是 | `cargo.ts:157-248` |

---

## 4. 本次修掉的问题（含证据）

| # | 问题 | 位置 | 处理 |
|---|---|---|---|
| 1 | 输送速度缺上报时回退设计速度，画面"自己转" | `rig-appliers.ts:485-490` | 删除兜底，缺值记入 `unreported`，UI 可标"未上报" |
| 2 | 从站 FC3/FC1 响应体多一个填充字节，读回 float 变成 `6.19e34` | `field-sim.mjs` 响应构造 | 修 `Buffer.alloc(1+n)` 布局；`verify-protocol-loop` 抓出 |
| 3 | `phase/phaseLabel` 由"本步有没有动"合成 | `scene-world.ts:353-356` | 优先取 `reports.phase`，新增 `phaseSource: reported/derived` |
| 4 | `handledUnits` 恒为 0（`zones` 从不填充） | `analytics.ts:125` | 取不到就输出 `null` + `handledUnitsAvailable:false` |
| 5 | 默认自动循环播放 90 s 演示 | `serve.mjs` | 改为默认暂停，`--auto` 显式开启 |
| 6 | 协议层是侧枝：无对端、无回灌、默认关闭 | 整体 | 见第 2 节，协议环入线 |
| 7 | 控制命令绕过协议直接改内存 | `serve.mjs executeCommand` | 环启用时写 `ctl.*` 寄存器 |
| 8 | 浏览器侧假仿真器仍在仓库 | `local-source.ts` | 已删除（唯一引用是它自己） |
| 9 | `--static` 指向不存在的 `serve-public.mjs` | `START_VIEWER.cmd` / `start-viewer.sh` | 移除分支并给出明确提示 |
| 10 | 文档写 Node ≥20，但 `serve.mjs` 直接 import `.ts` | `viewer/package.json` | 加 `engines >=22.6`，启动脚本加版本门 |
| 11 | 三维绑定只是"约定"，无断言 | 新增 | `tools/verify-model-bindings.mjs`（5/5 通过） |

---

## 5. 可复跑的门

```bash
# 1) 类型
cd viewer && npm run check

# 2) 构建（改 src 后必须重建，否则浏览器跑旧代码）
npm run build

# 3) 三维建模 ↔ 设备数据 绑定
cd .. && node tools/verify-model-bindings.mjs        # 5/5

# 4) 协议环闭环（自己拉起从站、改寄存器、杀从站）
node tools/verify-protocol-loop.mjs                  # 13/13

# 5) 默认启动必须是暂停
node viewer/serve.mjs --port 4210 --no-audit --no-state
#   /api/health: running=false, driveSource=decoded-readback
#   /api/state:  clock 不前进

# 6) 演示（显式开启，走线）
node viewer/serve.mjs --auto --demo-script --port 4174

# 7) 接口契约
node tools/verify-industrial-api.mjs
```

最近一次结果：`npm run check` 无输出（通过）；`verify-model-bindings` 5/5；`verify-protocol-loop` 13/13；
`verify-industrial-api` 44/44（含 `input.invalid-tag` 必须被拒，环启用后仍返回 `INVALID_TAG` 而不是假的"已下发"）。
证据：`evidence/protocol-loop.json`、`evidence/model-bindings.json`。

---

## 6. 不可主张清单（交付话术红线）

1. **不是现场遥测**。协议环对端是本机仿真从站（`peer=loopback-sim`），证明的是"编码/传输/解码/驱动链路真实"，**不证明现场寄存器的语义正确**。
2. **`fieldVerified` 恒 false**。没有任何一帧可以声称"现场已验证"；`verified` 只能由读→写→读置位，且回环端点强制标 `loopback-sim`。
3. **演示不是连续生产**。默认暂停；`--auto` 是确定性回放的循环重演，必须在画面上标"回放 · 第 N 轮"。
4. **数值口径**：`handledUnits` 在忠实驱动下不可用（`null`），不是"吞吐为零"。
5. **`docs/design/warehouse-threejs/index.html` 是设计示意页**（正弦堆垛机、按时间索引的 AGV、CDN three 0.169），**不是产品，禁止用于演示截图或验收**。
6. **鉴权/TLS 只在环回与自签范围验证过**；现场 CA、账号体系、网络分段未验证。

---

## 7. 未验证面

- 真实 PLC / OPC UA 服务器的地址语义与写权限（`data/field-addresses.json` 仍不存在，`field-plc-probe` 会以 `exit 3 blockedBy:field-addresses-missing` 结束）。
- S7 / MQTT / Modbus RTU（未实现，也不宣称）。
- 7 车道变体、链条输送的后续工位、全部关节类型的现场验收。
- 长时间（小时级）稳定性与内存曲线。
- 多客户端并发控制下的协议环时延。

以上每一条都应作为"下一步验证项"，而不是"已完成能力"对外表述。
