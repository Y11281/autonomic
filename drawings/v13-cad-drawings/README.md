# v13 关键设备 GLB → CAD 图纸（A2 外形总装图）

从 `v13/Industry-Project/digital-twin-migration/models/catalog` 抽取 5 台关键设备的 GLB 模型，生成 A2 图幅的外形总装图（第一角三视图 + 轴测图 + A—A 断面图 + 总体尺寸 + 标题栏/明细栏/技术说明）。

## 图纸清单

| # | 设备 | 图号 | 外形尺寸 X×Y×Z (mm) | 比例 | 三角面 | 断面 A—A | 文件 |
|---|---|---|---|---|---|---|---|
| 1 | 六轴工业机器人（Six-Axis Robot） | WT-EQ-RBT-001 | 1686 × 795 × 2608 | 1:15 | 58,438 | Y=0.0 mm | `pdf/six-axis-robot.pdf` · `sheets/six-axis-robot.svg` · `sheets/six-axis-robot.dxf` |
| 2 | 龙门搬运机器人（Gantry） | WT-EQ-GAN-001 | 4400 × 2400 × 1970 | 1:20 | 15,024 | X=0.0 mm | `pdf/gantry.pdf` · `sheets/gantry.svg` · `sheets/gantry.dxf` |
| 3 | 智能叉车AGV（AGV） | WT-EQ-AGV-001 | 2758 × 1259 × 2796 | 1:20 | 54,342 | X=0.0 mm | `pdf/agv.pdf` · `sheets/agv.svg` · `sheets/agv.dxf` |
| 4 | 缠绕包装机（Stretch-Wrapper） | WT-EQ-SWP-001 | 2496 × 838 × 3180 | 1:20 | 3,104 | X=918.5 mm | `pdf/stretch-wrapper.pdf` · `sheets/stretch-wrapper.svg` · `sheets/stretch-wrapper.dxf` |
| 5 | 皮带输送机（Belt-Conveyor） | WT-EQ-BCV-001 | 4170 × 1634 × 2147 | 1:20 | 1,396 | X=-1918.2 mm | `pdf/belt-conveyor.pdf` · `sheets/belt-conveyor.svg` · `sheets/belt-conveyor.dxf` |

## 打开方式

- **快速查看**：打开 `index.html`（卡片式总览）或 `pdf/<slug>.pdf`；合集 `v13_key_equipment_A2_drawings.pdf`。
- **CAD 编辑**：用 AutoCAD / 中望 CAD / LibreCAD 打开 `sheets/<slug>.dxf`（R12 ASCII，GBK，图面单位 mm，A2 594×420）。图层：VISIBLE（可见轮廓）、HIDDEN（隐藏线，虚线）、CENTER（中心线）、CUTPLANE（剖切线）、DIM（尺寸）、HATCH（剖面线）、SECTION（断面轮廓）、ISO（轴测）、FRAME（图框）、TEXT/TITLE（文字）。
- **矢量编辑**：`sheets/<slug>.svg` 可在 Illustrator / Inkscape / 浏览器中打开。

## 生成方法（可复现）

```bash
cd reports/v13-cad-drawings
blender -b --python scripts/build_sheet.py -- models/dt-six-axis-robot-6ac94195d79d05163d52.glb sheets six-axis-robot "六轴工业机器人" "Six-Axis Robot" "WT-EQ-RBT-001" "2026-12-17"
python scripts/make_deliverables.py
```

- 几何：Blender 4.5 无界面导入 GLB → 0.1 mm 顶点焊接 → 边界/折痕（>35°）/轮廓边提取 → 正交 Z-buffer（约 2100 px）HLR → 隐藏线筛选。
- 断面：三角面与 X=常数平面求交（六轴机器人用 Y=0 平面）→ 45° 扫描线奇偶裁剪剖面线；自动选择切长较大且贯穿高度的剖切位置。
- 出图：同一图元数据驱动 SVG 与 DXF R12（GBK）；RDP 0.06 mm 简化；Chrome 输出 A2 PDF 与 PNG 预览。

## 重要限制

本批图纸是由展示级 GLB 网格自动生成的**外形/总装参考图**，**不是加工图**：尺寸来自模型包围盒/几何量测，未做实物复核；不含公差、GD&T、材料、表面处理、焊接符号等制造信息；部分源模型部件名为通用命名（Mesh_0…），明细栏以模型信息代替；隐藏线为网格级 HLR，薄壁/重叠面处可能有冗余线。下料、加工、采购前请以源 CAD 或实测数据复核，并由工程师签审。

## 源文件

- `models/dt-six-axis-robot-6ac94195d79d05163d52.glb`
- `models/dt-gantry-5f89618745f303c29d58.glb`
- `models/dt-agv-0963e5134965df4a8055.glb`
- `models/dt-stretch-wrapper-9fd2879107abe9c5e5a1.glb`
- `models/dt-belt-conveyor-b66f4932af8fb41c2dbc.glb`
