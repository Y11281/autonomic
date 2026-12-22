# 三维模型结构审核 — 2026-11-13

## 范围与方法

- 工作区：`Industry-Project/digital-twin-migration`
- 输入：真实 `data/manifest.json` 及其引用的全部 GLB；未使用 demo 或占位模型。
- 工具：`tools/audit_glb_structure.py`，逐文件检查 GLB 2.0 文件头、声明长度、JSON/BIN chunk、accessor/bufferView 边界、外部资源、扩展、网格节点及 manifest 关节链接节点。
- 三角面采用两种口径：基础网格定义，以及按 mesh-node 复用和 `EXT_mesh_gpu_instancing` 展开后的渲染数量。后者与 manifest 对照。
- 详细逐文件结果：`evidence/model-audit-2026-11-13.json`。

## 已验证事实

1. manifest 共 180 个模型：177 个 `exported`、3 个 `no-geometry`；41 个 catalog、139 个 variant。
2. **177/177 个 exported GLB 均可读取和解析，0 个结构错误。** 未发现文件缺失、GLB 长度错误、accessor/bufferView 越界或缺失的 manifest 关节链接节点。
3. 177 个文件总计 377,214,328 B；基础网格共 1,514,180 三角面，实例展开后共 **2,594,322** 三角面，与 manifest 逐项及总数一致。
4. 32 个 GLB 使用并要求 `EXT_mesh_gpu_instancing`；3 个使用 `EXT_texture_webp`。未发现 GLB 外部 buffer/image URI 依赖。
5. 12 个 GLB 使用 `KHR_materials_unlit`：1 个 building、3 个 rack、8 个 push-button（含 catalog）。这些是后续真实感/PBR 复核项，不是文件损坏；本轮不修改这些设备。
6. 两个 chain-transfer 在用 variant 的 manifest 关节、实例参数、边界与实际 GLB 探针一致：
   - `b4c1dc61719ed6af3025`：8 lanes，8,800 tris，SHA-256 `c3c5c23f2865ccf55d3c855fb17dd4d908ff1f7f0b7f3fa3629a734865e09295`。
   - `ccd2096db64b2040c0dd`：7 lanes，7,700 tris，SHA-256 `2c30235009376d8e2460441a20a1890f4a5809c3a0dc57f0f0a030b1bd12a1b9`。
   - 探针：`refine/chain-transfer/reference-glb-probe.json`、`reference-glb-probe-ccd.json`。
7. 两个实际 GLB 均含 `chainBank`，但无 `deck` 节点。原项目 `参考零件目录/chain-transfer/rig.json` 与 `part.js` 证实 `deck` 是 `hidden:true` 的运动/输送承载面，不是可见踏板；可见链条几何挂在 `chainBank` 下。后续重建须保留隐藏 deck 的父子关系、`[0,-0.03,0]` 偏移和 0–0.095 m 顶升语义，不得虚构可见铝板替代。
8. 当前 chain-transfer blockout 的视觉失败真实存在：`silhouetteIoU=0.5252`、`scaleDelta=0.2485`，权威 GLB 是 8 条圆顶立式 lane，而当前重建是平板和四腿。应进行宏观规格修正，而不是先做贴图美化。
9. 原项目工业图纸和 `data/industrial-references.json` 均存在。图纸提供机构/结构标准；variant GLB 提供紧凑尺寸与形状基线；原项目 `part.js` 提供真实 lane 剖面、端盖、脚座、链轮、链条循环及驱动参数。
10. 环境实测：Python 3.14.7、Node 24.19.0、npm 11.17.0、img2threejs forge、Tabbit 均存在。img2threejs 状态门已运行：`active / tier1-diagnostics / blockout`，额度 `0/3、0/6`，无硬停止。

## 限制与未验证项

- 本报告是全部 GLB 的结构审核，不等于逐设备、逐视角的工业外观验收；仅对 chain-transfer 试点完成了现有图像证据复核。
- 原始资产许可证仍未核实；本审核不构成授权结论。
- 视频仅抽取 8 个时点画面用于场景识别，尚未验证连续运动时序、速度、联锁或 PLC 往返。
- AutoCAD、FreeCAD、Blender 的安装路径尚未定位，因此本次没有声称已使用这些工具。
- 基线指纹脚本此前仅报告 `viewer/build.mjs` 与 `viewer/dist/index.html` 变更；本次未触碰、回滚或更新这两个文件及基线指纹。

## 唯一后续项

继续现有 **chain-transfer blockout 宏观修正**：使用真实 lane 剖面和 8-lane 重复结构，保留精确 bounds、`chainBank`、隐藏 `deck` 和 `lift` 语义。先完成规格审查、比较图和 `refine-spec` 记录，再生成、渲染及跑门；不扩展到其他设备，不直接覆盖正式 variant GLB。
