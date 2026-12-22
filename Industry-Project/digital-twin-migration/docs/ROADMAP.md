# 后续开发与验收路线

> **历史资料提示（2026-11-19）：** 本文是旧阶段路线，不是当前任务清单。当前评价与接管顺序见 `docs/FINAL_AUDIT.md`，后续优化见 `docs/NEXT_STAGE_OPTIMIZATION.md`。不得据本文执行旧任务或重做已验收驱动。

## P1 — 完成全部模拟关节与设备行为（优先）

- 对 prismatic/revolute 全类型做数值断言；当前仅完整验收 `pt_151` prismatic。
- 验证 diverter `partEnd` Z 0→1.5、turntable `deck` Y ±π、AGV/机器人多关节。
- 将原项目 `raised/speed/raiseTime`、手动/自动所有权和联锁迁移为独立行为层。
- 对照用户视频采集真实数值日志和极限位截图，不以 UI 数字变化代替节点/货物行为。

完成判据：每类关节均有到限位证据、rest 恢复和至少一段真实联动视频对比。

## P2 — 继续 chain-transfer 后续精修 pass

当前 blockout 已完成并解锁 `structural-pass`。

1. 展开端盖双壁、三角加强板、分离六角孔法兰，替换 blockout 简化体。
2. 完成 form/material/lighting/interaction/optimization；保留六面 bounds 和隐藏 deck。
3. 将重复 lane 合并或实例化，降低 draw calls；保持 `chainBank` 等命名节点。
4. 对 7-lane variant 复用参数化工厂，分别验证 7/8 lane。

完成判据：所有状态门通过、结构覆盖/动作就绪完成、两种 variant 的 bounds 与关节均验证。

## P3 — 正式 variant GLB 落地

- 仅在后续 pass 和用户确认后生成/替换正式 variant。
- 替换前保存 hash、原文件和回滚信息；替换后验证摆放、关节和场景一致性。

## P4 — 协议与模拟 PLC

- 现场确认协议、地址、数据类型、缩放和更新率；禁止猜测。
- 从 `protocol-binding.template.json` 生成实际绑定，但仅当真实读写往返成功后才设 `verified:true`。
- 模拟 PLC 必须复现命令所有权、状态转换、报警、断线和恢复，不伪造在线状态。

## P5 — 后端与前端深度联动

- 定义设备/标签/任务/报警 API、WebSocket 或轮询语义、时间戳和 stale 规则。
- 将当前 `LocalJointSimulator` 抽象为数据源接口，增加真实远程实现；保留本地仿真模式。
- 接入任务流、真实报警、货物/托盘联动与权限控制。

## P6 — 其他设备精修和最终系统验收

- diverter/turntable，再传感器/安全件和 12 个 unlit 材质复核项。
- 完成性能、浏览器兼容、视觉回归、真实协议、故障恢复、许可证和部署文档验收。

**不要同时展开多个重建任务。每个阶段先定义证据和完成判据，再开始修改。**
