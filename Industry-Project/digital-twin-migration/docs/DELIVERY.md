# 工业级忠实仿真初版 — 交付与验收说明

> 更新：2026-11-23。交付目录：仓库根（`digital-twin-migration/`）。
> 状态：**已覆盖并完成交付物复验**。文件清单与哈希见根目录 `PACKAGE_VERIFICATION.json`。

## 1. 交付定位

本交付是**独立部署、忠实仿真、四视图协同、接口统一、证据可复核的工业数字孪生初版**。不依赖外部工业编辑器框架、在线服务或 CDN，不以第三方框架为产品品牌。

它不是现场 PLC 已联网的生产控制系统，不替代安全 PLC、人员现场监护或功能安全评估。WMS、OEE、预测性维护、多产线和照片级渲染属于后续方案，见 `NEXT_STAGE_OPTIMIZATION.md`。

## 2. 交付内容

- 真实工厂 GLB、353 个实例、布局 manifest、关节与驱动契约。
- 独立运行时：scene + compiled PLC + 设备行为 + Jolt 物理。
- 总览、巡检、管控、大屏四视图及统一 API/SSE。
- pt_151 八链精修、pt_179 七链原几何；货物、托盘、缠膜与八槽效果驱动。
- 断线/stale、单写者控制权、命令审计、键盘交互与故障恢复。
- 构建、资产、API、交互、parity、故障和交付复验工具及证据。
- `PACKAGE_VERIFICATION.json`：文件哈希、依赖版本、构建信息、证据入口与未验证项。

## 3. 已通过的开发验收

| 项目 | 结果 | 证据 |
|---|---|---|
| 时间线 | 22/22；首帧 1053、后续 211、终态 1264 | `evidence/drive-timeline-verification.json` |
| 独立构建 | 9/9；生产无开发 SSR、外部编辑器或 CDN | `evidence/independent-build-verification.json` |
| 独立差分（现有证据） | 90 s / 106,935,530 checks / 0 failures / 0 delta | `evidence/parity-independent-runtime.json` |
| 全设备位置 | 11 里程碑 × 97 链节；缺失 0；最大 0.0001 m | `evidence/matched-playwright-2.json`、`evidence/matched-playwright-110.json`、`evidence/matched-playwright-summary.json` |
| 全设备朝向 | 3 里程碑 × 97 链节；最大约 5.96e-8 rad | `evidence/matched-playwright-25.json`、`evidence/matched-playwright-58.json`、`evidence/matched-playwright-110.json` |
| 八槽效果 | 209,656 checks / 0 failures；maxAbsDelta 1e-5 | `evidence/parity-rig-appliers.json` |
| 货物与缠膜 | 1053 个实例、55 个首步缠膜矩阵通过 | `evidence/industrial-browser-acceptance.json` |
| GLB 结构 | 177/177 可读、0 错误；12 个 unlit 项均有依据 | `evidence/model-audit-industrial.json`、`evidence/unlit-material-review.json` |
| 无损去重 | 节点/网格/访问器载荷/材质内容一致 | `evidence/factory-dedup-verification.json` |
| 真实 GPU | 1920×1080：中位约 238 FPS、1% low 约 80 FPS，约 659 绘制调用 | `evidence/industrial-browser-acceptance.json` |
| 统一 API | 44/44 | `evidence/industrial-api-acceptance.json` |
| 真实交互 | 21/21 | `evidence/industrial-interaction-acceptance.json` |
| 故障恢复 | 13/13；纹理警告 0 | `evidence/fault-recovery-acceptance.json` |
| 交付物哈希 | 2,448 个文件；不匹配 0、缺失 0、额外 0 | `evidence/delivery-hash-verification-v13-pre.json` |
| 权威树 | 相对基线有 114 处已记录的项目侧变更（详见 `evidence/release-integrity-check.json`） | `evidence/release-integrity-check.json` |

## 4. 启动

```bash
cd viewer
npm ci
npm run check
node build.mjs
node serve.mjs
```

打开 `http://127.0.0.1:4174/?view=overview|walk|control|datawall`。低负载手动验收使用 `node serve.mjs --no-auto`。

生产页面必须与统一后端连接，断线时显示 stale/offline 并重连，不启动替代仿真。默认只监听 `127.0.0.1`；绑到非环回地址且没配 `--auth` 时服务直接拒绝启动（确实要在局域裸跑要显式加 `--allow-unauthenticated-lan`，日志会留警告）。

现场起步用这几个开关，默认值都按「值班要能追责」来定：

| 开关 | 默认 | 作用 |
| --- | --- | --- |
| `--auth <令牌表>` | 关 | viewer / operator / engineer 三级角色 + HttpOnly 会话 Cookie；非环回绑定必须开 |
| `--tls-cert` / `--tls-key` | 关 | 成对提供才起 https；自签证书浏览器必报不受信任 |
| `--lease-ttl <秒>` | 120 | 控制权租约时长，超时后任何人可 claim |
| `--audit <文件>` | `logs/audit/operations.jsonl` | 操作账本（只追加、按 8 MB 滚动保留 12 份）；`--no-audit` 只给自动化门用 |
| `--state <文件>` | `logs/state/runtime.json` | 运行状态留存：控制权租约 + 条件仍未消失的告警确认，重启后接手 |
| `--restore-window <秒>` | 30 | 重启后认领上一班确认的窗口，过点再出现的同 id 告警算新事件 |

`--state` 这份不是配置也不是台账：台账只追加、会滚动，是给人查的历史；这一份覆盖写、只留最新，是给运行时自己重启后接着用的当下状态。里面只有 clientId 与值班员署名，令牌与端点口令一律不进。读回来时若文件损坏，原件挪到 `runtime.json.corrupt-<时间戳>` 留证后按无状态启动，接口与三维照常见效。

## 5. v13 交付物复验结果

交付物自身已完成以下验证，未以 v12 的结果替代：

1. 交付物哈希复验：2,448 个文件，缺失/不匹配/额外文件均为 0；`npm ci` 安装 174 个依赖，漏洞 0。
2. 类型检查与全量 `node build.mjs` 通过，最新交付构建戳 `2026-11-23T02:43:00.829Z`（浏览器验收记录）。
3. 90 秒独立运行时全通道差分：**106,935,530 checks / 0 failures / maxAbsDelta=0**。
4. API **44/44**、真实交互 **21/21**、故障恢复 **13/13**；浏览器验收（货物矩阵/缠膜/四视图/租约 UI）**22/22**。
5. 重复渲染修复：243 个 authored 动态货物副本已从静态展示树排除，实时货物仍完整；巡检动态碰撞体为 0，近景与轨迹复验通过。
6. 交付物真实 GPU：1920×1080 **中位约 238 FPS、1% low 约 80 FPS**，约 659 绘制调用，控制台错误与纹理警告均为 0。
7. 复验报告：`evidence/cargo-dedup-runtime-parity-90.json`、`evidence/parity-independent-runtime.json`、`evidence/cargo-region-verification.json`、`evidence/industrial-browser-acceptance.json`、`evidence/industrial-api-acceptance.json`、`evidence/industrial-interaction-acceptance.json`、`evidence/fault-recovery-acceptance.json`、`evidence/delivery-hash-verification-v13-pre.json`。

## 6. 未验证项与权利边界

- **现场 PLC**：真实地址、端点和读→写→读验证未提供，`verified=false`；loopback 不是现场联网。
- **生产网络安全**：角色鉴权（viewer / operator / engineer）、会话 Cookie、Origin 与限流门、自签 TLS、只追加操作账本、崩溃后的控制权与告警确认留存均已在环回内实现并按门验证；未验证的是现场 CA 签发的证书、现场账号体系（当前是本地令牌表）、账本集中转发（syslog/SIEM）与现场网络分段。这些没做之前，不能宣称可直接暴露生产网络。
- **性能外推**：当前 FPS 仅对应报告中的 NVIDIA、1920×1080、构建和短采样，其他硬件需重新测量。
- **资产权利**：以 `THIRD_PARTY_NOTICES.md` 中权利人关于版权/授权及允许去除署名的声明为准；第三方开源运行库许可仍保留。

## 7. 后续方案

全链路审查见 `FINAL_AUDIT.md`。`NEXT_STAGE_OPTIMIZATION.md` 包含其余设备精修、静态批处理/LOD、真实报警闭环、现场只读接入、WMS/MES、异常检测和生产运维路线。后续内容不计入初版已完成能力。
