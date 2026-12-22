# 设计说明书（规范性 · 架构师兼三维建模师）

> 版本：`design-spec@3`（2026-11-19）。本文是**规范（normative）**：schema、坐标/单位、命名、FK 规则、
> GLB 导出与替换清单、帧路由、验收阈值、API/安全默认。与 `docs/DESIGN_PROPOSAL.md`（方案）配套。
> 关键词：必须 / 不得 / 应 / 可。所有阈值均为**项目自定门**，不宣称来自 ISO/IEC/ISA/WCAG/OPC 强制标准。
> 本项目为纯独立数字孪生；下文"参考基线"指只读权威语义来源，不承载任何第三方框架署名。

---

## 1. 坐标、单位与变换

- 单位 **metre**，上轴 **Y**（manifest `units:"metre"`、`upAxis:"Y"`，build 校验）。右手系。
- 角度：关节 revolute 为 **rad**；AGV/实例 yaw 为 rad；UI 显示可转 deg 但数据层保持 rad。
- `factory.glb` **已烘焙实例变换**：加载后**不得**再乘 manifest 实例变换（双重变换=错位）。
  单设备 GLB（models/<key>.glb）未烘焙：摆放**必须**用 manifest 实例 position/rotation。
- 实例变换（position/rotation/yaw）是摆放唯一权威；**换 variant 不得改实例变换**。
- 时间：仿真秒 sim-s，dt=1/60（60 Hz）；帧带 clock/tick/generatedAt；显示与比对一律用 sim-s，不用墙钟。

## 2. 数据 schema（版本化，不得静默改形）

| 文件 | schema/关键字段 | 用途 |
|---|---|---|
| `data/manifest.json` | units/upAxis/models[]/instances[]/factory.file/sourceObjects/failures/differences/camera | 布局+实例参数+模型记录 |
| `contracts/device-drive-contract.json` | `digital-twin/device-drive-contract@1`；deviceCount；devices[].key/packageId/joints[].{name,link,type,axis,min,max}/inScene.instances[] | 关节语义+在场景实例 |
| `contracts/plc-tag-inventory.json` | 43 标签契约清单（运行时 206 标签的子集口径） | 标签契约 |
| `source/catalog.json` | packages[].id；geometry.links[].{name,offset,quat,rotation,offsetParams} | **FK rest 唯一来源** |
| `source/poses.json` | rest∘waypoint0 运行位 | **仅兼容旧调用；不得当 rest** |
| 帧（SSE//api/frame） | `digital-twin/sim-frame@1`；raw=BoxFrame（joints/subPoses/basePoses/conveyorSpeeds/lamps/displays/values/copySpeeds/count/beamHits/simTime） | 驱动+渲染 |
| 快照（/api/state） | `digital-twin/sim-state@1`；devices[]/tags[]/kpis/events | 大屏/对账 |

- 关节 type 仅 `prismatic`（m）/ `revolute`（rad）；axis 为单位向量；min/max 为限位（min==max 表示不限）。
- 每帧必须带 schema/clock/tick/source/generatedAt/quality/单位；错误响应带一致错误码+可读原因；批量不得静默截断。

## 3. 命名与 ID 约定

- 实例 ID = partId（`pt_<n>`），全链路（manifest/contract/frame/三维 userData.partId）一致。
- 被驱动 link 节点必须带 `userData.linkName`（= catalog link.name = contract joint.link），
  如 `chainBank / partEnd / deck / basePivot / upperArm / forearm / wristRot / wristPitch / tool / carriage / piston / wheelLF…`。
- deviceKey = 契约 key（哈希串）；packageId = 设备包标识；catalog id 与 packageId 同形（如 `six-axis-robot`）。
  （内部包标识前缀为工程遗留命名，不承载任何第三方署名；如需清除可另立改名重构任务。）
- 货物 InstancedMesh 组名 `dt-cargo`；实例矩阵为渲染真相（探针读 instanceMatrix，不读帧摘要）。

## 4. 权威 FK 规则（live.ts + rig-fk.ts）

1. rest 唯一来源 = catalog `geometry.links[i].offset/quat/rotation`（经 resolvePartParams 解析实例/模型参数）。
2. 关节值唯一来源 = 帧 `raw.joints[partId]`（缺省按 0，与参考基线 `values[name] ?? 0` 一致）；subPoses 用 `raw.subPoses[partId]`。
3. 写回 = 每个 link 相对"最近真实锚祖先"的局部变换：`local = parentAnchor⁻¹ × world`（程序化 link 溶解后父节点上移）。
4. **整棵 link 树**每帧摆位（含液压杆 aim 两遍法），不是只写关节那一个节点。
5. `bind()` 前提：drive 非空 + **catalog 非空**（`getCatalog` 必须接线）+ root 存在 + linkNodes>0；
   任一缺失 → 0 绑定 → 渲染冻结。**回归测试必须断言 bind().bound>0 且 verify() 全 consistent。**
6. 手动所有权：控件占用某关节时仅跳过该 link，其余照常联动；回零自动交还。
7. 一致性自检 `verify()`：同 FK 重算期望局部位姿 vs 节点真实局部位姿；positionError<1e-6 且 quatError<1e-6 才 consistent。

## 5. 帧路由八槽 → 渲染层归属

| 槽 | 归属 | 说明 |
|---|---|---|
| joints / subPoses | live.ts 权威 FK | 不得在 rig-appliers 重实现 |
| basePoses | rig-appliers（整机位姿） | AGV/叉车 pos+yaw |
| lamps | rig-appliers（paintLamp/lampBank/lampGlow） | 灯/塔灯/ beacon |
| conveyorSpeeds | rig-appliers（channelSpeed/bankSpin/procScrolls） | 皮带/辊道速度视觉 |
| displays / values | rig-appliers / 大屏 | 显示值/上报值 |
| copySpeeds | 本场景**无靶**（忠实 no-op，登记 gap） | 无 belt 拷贝 |
| raw.beamHits | probe overlay / 传感面自发光（委托扩展） | 参考基线无视觉钩子 |

- 零视觉靶槽（conveyorSpeeds/displays/copySpeeds 部分）为**与参考基线一致的忠实 no-op**，不得发明运动。
- flex 辊道在参考基线本就静止，不得加运动。

## 6. GLB 导出 / 精修 / 替换清单（建模师必须逐条过）

导出/精修前：
- [ ] 跑 img2threejs 状态门 `forge/next.py --state .img2threejs/state.json`，服从 hard stop；不适用门 `skipped --reason`。
- [ ] 只改**场景在用 variant**，不改 catalog 模板。
- [ ] 保留全部被驱动 link 命名节点 + joint name/type/axis/min/max + 精确局部 origin/六面 bounds。
- [ ] 隐藏节点（如 chain-transfer 的 `deck`）保持隐藏语义；顶升层级（chainBank）保持。

替换前：
- [ ] 记录原文件 SHA256 + 回滚信息到 `backups/`。
- [ ] 新 variant 通过：strict 规格 0/0、Tier-1 IoU/scaleDelta、多角度/四方位非退化、自交 0、六面 bounds 与权威一致。
- [ ] 7-lane / 8-lane **分别**出验收结论。

替换后：
- [ ] 摆放（实例变换不变）、关节驱动、场景一致性复验；factory graft 仅重指目标子树（如 chainBank），不整厂重烘焙。
- [ ] 复跑 parity + 视觉对照；console error=0、持续纹理警告=0。
- [ ] 优化（合并/实例化重复 lane）前后 parity 同过；保持命名节点。

## 7. 验收阈值（项目自定门）

- 语义：whole-cell / live parity `0 failures / maxAbsDelta=0`；rig-appliers `209656/0/1e-5`；adapter `45008/0/4.9e-7`。
- 渲染同钟：机器人/AGV/缠膜/转盘/链转移/分发机/转向犁/挡板/安全件 link 世界位姿比对；
  机器人 link Δ≈0；AGV 亚步时序容差 ≤~2cm 且**必须注明时序来源**，不得用容差隐藏时序差。
- FK 自检：verify() 全 consistent（当前 150/150）。
- 资产：177/177 GLB 可读；353 实例布局/单位/上轴/关节/变换无回归；展开三角面与 manifest 一致。
- 性能：真实 GPU 验收机 1920×1080 总览稳定段 median≥30 FPS、1% low≥20 FPS、无持续内存增长；
  **SwiftShader 只作功能验证；无真实 GPU 证据 → not-verified**。
- 交互：四视图主任务端到端；console error=0；截图/探针同 `dt-build`；分辨率 1920×1080/1600×1000/1366×768 + 响应式三档。
- 数据可信：count≠吞吐；非零角≠运动；活动占比≠OEE；正常到位≠故障；存货静止≠故障；旧数据标 stale。

## 8. API / 命令 / 安全默认

- 命令 kind：use / tag / auto / pause / resume / step / reset；**忠实驱动不支持手动关节覆盖/演示补间**（那是 legacy 假驱动）。
- `/api/batch` 同步执行（≤64 条）；同钟步进标准手法 `[resume, …step, pause]`。
- SSE 250ms 广播（暂停帧也广播）；连接状态 connecting/live/degraded/stale/offline。
- 默认回环+同源；不允许任意 CORS；未实现 RBAC/TLS 前不得 `--host 0.0.0.0` 当安全生产部署。
- 现场地址空 + `verified=false` + `writeThrough=false` 硬默认；loopback 页面必须标"模拟器"。
- 命令带 requestId/所有权/确认/结果/审计；多窗口同步、控制写入不争抢。

## 9. 版本 / 构建 / 交付完整性

- 构建只走 `node build.mjs`（全量拷贝 models/manifest/contracts/catalog/poses/textures + 写 `dt-build` 戳）；
  `--code-only` 仅代码验证、**不是交付包**。
- 交付 `PACKAGE_VERIFICATION.json`：文件 SHA256、依赖版本、构建信息、证据入口、未验证项。
- v13 交付后干净启动+资产校验+关键 parity+四视图 smoke+哈希比对；不在交付目录临时补丁。
- source 权威树哈希与 `evidence/release-integrity-baseline.json` 一致；v12 无 git，基线用指纹，预期 FAIL 于已知有意变更，不得伪造 PASS。