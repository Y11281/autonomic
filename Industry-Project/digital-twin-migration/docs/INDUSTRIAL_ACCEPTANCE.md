# 工业级初版验收基线

> 版本：`faithful-simulation-industrial-initial@1`。本文件定义项目验收方法，不代表 ISO、IEC、ISA、WCAG 或 OPC 认证。
> 机器可读门定义见 `contracts/industrial-acceptance.json`；来源访问记录见 `evidence/industrial-research.json`。

## 1. 交付定位与不可混淆的边界

本次交付是**独立部署、忠实仿真、四视图协同、接口统一、证据可复核的工业数字孪生初版**。

- 仿真 PLC、设备 behavior 与 Jolt 物理可以驱动完整 参考演示，但不是现场 PLC 在线遥测。
- Modbus/OPC UA loopback 只证明适配器实验路径，不证明现场协议、地址、网络安全或生产可用性。
- 系统不替代安全 PLC、人员现场监护或功能安全评估。
- 私有交付不等于全部资产已获公开再分发授权；未知许可证必须保留醒目声明。
- 后续 WMS、智能分析、预测性维护、多产线和照片级渲染不属于本次已完成能力。

## 2. 调研结论如何落地

### 工业数字孪生案例

- [NVIDIA Digital Twins](https://www.nvidia.com/en-us/omniverse/solutions/digital-twins/) 将数字孪生连接到多维数据、实时更新、物理行为、仿真验证与运营流程，并列出 Amazon Robotics 仓储仿真和 KION 多机器人验证案例。本项目据此把“同钟行为与货物轨迹正确”置于视觉美观之前，不引用厂商效率数字作为本项目收益。
- [Siemens Digital Twin](https://www.sw.siemens.com/en-US/digital-twin/) 的可访问 Hymer 案例同时包含虚拟验证、配置管理、作业指导、渲染和数据分析。本项目因此要求构建戳、资产哈希、部署/操作文档与视觉证据一起交付。
- [AWS IoT TwinMaker](https://docs.aws.amazon.com/iot-twinmaker/latest/guide/what-is-twinmaker.html) 强调设备/空间/过程模型、上下文数据连接、实体属性、三维标签和最终用户工作流，并明确警告不能替代危险系统的人工安全监测。本项目据此统一实体 ID、报警到三维定位及数据来源标识，同时保留非安全控制边界。

### 工业安全、报警与协议

- [ISA/IEC 62443 系列概览](https://www.isa.org/standards-and-publications/isa-standards/isa-iec-62443-series-of-standards) 将工业控制安全描述为覆盖资产所有者、产品供应商、集成商和服务商的全生命周期共同责任。初版默认回环、同源、命令审计和输入校验；未实现 RBAC/TLS 前不得把 `--host 0.0.0.0` 当作安全生产部署。
- [ISA18 委员会范围](https://www.isa.org/standards-and-publications/isa-standards/isa-standards-committees/isa18) 覆盖报警术语、设计、运行、维护与修改。初版要求真实来源的 active/acknowledged/cleared 与审计，不把正常到位或静止存货伪造成故障。未读取完整 ISA-18.2 条文，不声明标准符合性。
- [OPC UA 安全目标](https://reference.opcfoundation.org/Core/Part2/v105/docs/4.2) 包含认证、授权、机密性、完整性、不可否认性、可审计性与可用性；[OPC UA 冗余](https://reference.opcfoundation.org/Core/Part4/v105/docs/6.6) 区分健康/降级及不同故障切换方式。初版只要求真实的数据质量与断线状态，不宣称已实现 OPC UA 冗余。

ISO 23247、ISO/IEC 25010、WCAG 2.2 和 Modbus 官方页面本次访问返回 403，详细记录已保留。其名称只作为后续核验入口；本项目具体数值门是项目自定，不宣称来自这些标准的强制阈值。

## 3. 放行判据

### 3.1 权威与语义忠实

- 参考基线 自身 headless acceptance 全过；shipped ladder 与 ST 参考扫描对照无差异。
- 时间线所有数字均可追溯到源代码或同钟记录：5 箱/层、3 层/托、15 箱/完成托；两排组成一层；供给/上架叉车职责、12 个储位、两次补托均有证据。
- 生产运行时不依赖 参考基线 editor/demo、完整 参考工程、Vite SSR、外部 参考基线 服务或 CDN，不使用预录轨迹或全局假节拍。
- whole-cell/live parity：`0 failures / maxAbsDelta=0`。38 个设备包及 `_shared` 共享模块均逐包审计并留下同输入证据。
- 1400 sim-s 内 PLC 扫描、八槽帧、设备事件、稳定货物 ID 轨迹无缺失、额外或顺序错误。
- 机器人、AGV、缠膜、转盘、链转移、分发机、转向犁、挡板与安全件做同钟世界位姿比对。任何容差必须来自可证明的探针量化，不能用来隐藏时序差。

### 3.2 资产与性能

- 177/177 GLB 可读，353 实例布局、单位、上轴、关节链接和变换无回归。
- 所有改动模型有独立状态门、六面 bounds、多角度、结构/材质/动作证据；7/8 链变体不能共享同一份验收结论。
- 优化前后 parity 与视觉对照同时通过；持续纹理警告和控制台错误均为 0。
- 在记录硬件、GPU、浏览器和 build stamp 的验收机上，1920×1080 总览稳定操作段 `median ≥30 FPS`、`1% low ≥20 FPS`，无持续内存增长。
- SwiftShader 结果只用于功能验证；没有真实 GPU 证据时，性能状态只能是 `not-verified`。

### 3.3 API 与数据可信度

- 每帧有版本化 schema、clock/tick、cycleId、source、generatedAt、quality 与单位；控制、总览、巡检、大屏和协议页使用同一客户端契约。
- 同一 tick 的 KPI、设备、报警和三维状态可互相对账；错误响应包含一致的错误码与可读原因，批量请求不能静默截断。
- 正式模式无 legacy 假降级。连接状态至少区分 connecting/live/degraded/stale/offline；旧数据必须标 stale，不得继续冒充实时。
- `BoxFrame.count` 只表示场内物理货物数，不是吞吐；非零角度只表示非零位，不是运动；当帧活动占比不是 OEE；正常到位不自动成为故障。
- 仿真命令有 requestId、所有权、确认、结果与审计；多窗口查看同步，控制写入不能相互争抢。

### 3.4 交互与可访问性

- 总览、巡检、管控、大屏的主要任务均有真实端到端验证，不以静态截图替代交互。
- 报警可定位设备与三维对象；暂停、单步、复位、断线恢复、空态、非法输入都有真实可见反馈。
- 主要操作支持键盘、清晰焦点、ARIA 标签和状态播报；颜色不是唯一状态表达；支持 reduced-motion。
- 验收分辨率：1920×1080、1600×1000、1366×768，以及 1250/900/650px 三档响应式边界。
- 自动浏览器 console error=0；所有截图与数值探针对应同一 `dt-build`。

### 3.5 可靠性、安全与恢复

- 覆盖 Start/Stop、EStop、Guard、三路光栅 muting、暂停/单步、复位、自然静默、显式演示循环、SSE 断线重连、服务重启和复位竞态。
- 默认回环与同源，不允许任意 CORS；测试非法 JSON、超大 body、路径穿越、非法标签和未授权写通。
- 长时运行与多窗口测试记录内存、SSE 客户端数、句柄和错误；无持续内存增长或未清理连接。
- 真实 PLC 地址为空且 `verified=false`；任何 loopback 页面必须标“模拟器”。

### 3.6 交付完整性

- `npm run check`、全量 `node build.mjs`、全部 parity、接口/交互/故障/性能门通过。
- `PACKAGE_VERIFICATION.json` 记录文件 SHA256、依赖与版本、构建信息、证据入口和未验证项。
- v13 交付后重新执行干净启动、资产校验、关键 parity、四视图 smoke 和哈希比对；不在交付目录临时补丁。
- source 权威树哈希与 `evidence/release-integrity-baseline.json` 完全一致。

## 4. 外部项与最终表述

以下项目不是本次自动门可伪造通过的内部任务：

| 项目 | 状态口径 |
|---|---|
| 真实现场 PLC 地址与读→写→读 | 未提供前 `blocked-external-input` |
| 现场网络、OPC UA 安全与冗余 | 未做现场验证，不由 loopback 推断 |
| 资产权利 | 权利人已声明拥有版权或充分授权且允许去除署名，见 `THIRD_PARTY_NOTICES.md`；第三方运行库许可仍保留 |
| 真实 GPU 性能 | 已在 NVIDIA RTX 5060 Laptop、1920×1080 实测：中位约 120 FPS、1% low 约 60 FPS；其他硬件另行验证 |
| WMS/OEE/预测性维护/多产线 | 后续方案，不在本次能力清单 |

最终只能按实际证据表述为“工业级忠实仿真初版交付”。未验证项必须和启动方式、验收数字同时呈现。
