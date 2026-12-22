# v13 部署说明（第二次工业级交付）

## 1. 部署内容

```text
Industry-Project/digital-twin-migration/viewer/dist     预构建前端（HTML/CSS/JS + GLB + manifest + 契约 + rest poses）
Industry-Project/digital-twin-migration/viewer/serve.mjs        静态托管 + /api/* + SSE（唯一入口）
Industry-Project/digital-twin-migration/viewer/field-sim.mjs    协议环从站（由 serve.mjs 自动拉起，也可单独运行）
```

运行**不需要** OIP、Python、npm install、数据库或外部 CDN；只需要 Node.js ≥ 22.6（`serve.mjs` 直接 import `.ts`，依赖 Node 内置类型剥离；20.x 会在启动时失败）。
必须使用 HTTP/HTTPS，不支持 `file://`（ES module + fetch + GLB 加载均要求 HTTP）。

## 2. Windows 本地启动

```bat
START_VIEWER.cmd                 :: 完整模式：静态 + /api/* + SSE + 协议环
START_VIEWER.cmd --port 8080     :: 换端口
START_VIEWER.cmd --auto          :: 启动即演（默认暂停，需要显式开启）
```

默认地址 <http://127.0.0.1:4174/>（`?mode=drive` 直接进驱动关节页签）。

## 3. Linux / macOS / Git Bash

```bash
chmod +x start-viewer.sh
./start-viewer.sh                  # 完整模式
./start-viewer.sh --port 8080
./start-viewer.sh --auto           # 启动即演
# 等价于 cd Industry-Project/digital-twin-migration/viewer && node serve.mjs
```

## 4. 运行模式

只有一种运行模式：`serve.mjs` 同时托管静态资源与 `/api/*`，并驱动协议环。

| 能力 | 入口 | 数据来源 | 说明 |
|---|---|---|---|
| 完整 | `serve.mjs` | `/api/*`（确定性仿真 + 协议环解码回灌，SSE 250 ms 推帧、位姿 ~30 Hz） | 推荐；多标签页看到同一世界 |

纯静态模式（旧文档里的纯静态入口与页面内回落）**已移除**：它曾指向一个不存在的入口，
且会绕过协议环、在页面里跑另一套假仿真。前端启动时探测 `<base>/api/health`，失败只显示断线与重连，
**不会回落到页面内仿真**（`viewer/src/sim/source-bootstrap.ts`）。

默认启动是**暂停**：打开页面看到的是静止首帧。需要连续演示时显式加 `--auto`（确定性回放循环，
界面会标「回放 · 第 N 轮」），加 `--demo-script` 则把演示控制字按时序写进协议从站。

## 5. 局域网 / 容器

```bash
node Industry-Project/digital-twin-migration/viewer/serve.mjs --host 0.0.0.0 --port 4174 --auth <令牌表>
```

也可用 `HOST` / `PORT` 环境变量。其他设备访问 `http://<服务器IP>:4174/`。

**非环回绑定必须配 `--auth`**：默认会直接拒绝启动（`serve.mjs` 的安全门），因为未鉴权的
`/api/command` 与 `/api/protocol/write` 等于"同一网段任何人都能驱动这条线"。
确实要在局域裸跑，才显式加 `--allow-unauthenticated-lan`，并自行承担 HTTPS、反向代理与防火墙。

## 6. Nginx 反代（保留 /api/* 与 SSE）

必须把 `/api/` 转发到 Node 进程，否则大屏只能跑页面内仿真。

```nginx
server {
    listen 8080;
    server_name _;
    root /absolute/path/v13/Industry-Project/digital-twin-migration/viewer/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    # 接口与 SSE 必须转发，且关闭缓冲
    location /api/ {
        proxy_pass http://127.0.0.1:4174;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }

    location ~* \.glb$ {
        add_header Content-Type model/gltf-binary;
        add_header X-Content-Type-Options nosniff;
    }
}
```

IIS：把 `dist` 加为站点，`.glb` → `model/gltf-binary`、`.json` → `application/json`；`/api/*` 用 ARR 反向代理，
并关闭响应缓冲以保 SSE。

## 7. 修改源码后的重建

```bash
cd Industry-Project/digital-twin-migration/viewer
npm install
npm run check     # tsc --noEmit
npm run build     # 校验真实资产 → 打包 dist（复制 models/ manifest 契约 poses）
```

构建会校验 `data/manifest.json`（units=metre / upAxis=Y / models+instances 数组）与
`contracts/device-drive-contract.json`（schema 与 deviceCount），并逐个 stat 每个 `models/*` 非空；
资产缺失直接失败，不会静默产出半成品。不要删除 `models/`、`data/manifest.json`、`contracts/`、`source/poses.json`。

## 8. 验收

```bash
curl -I  http://127.0.0.1:4174/                                        # 200 text/html
curl -s  http://127.0.0.1:4174/api/health                              # sim-api@2, deviceCount 12, dataSource local-simulation
curl -s  http://127.0.0.1:4174/api/frame   | head -c 400               # sim-frame@1
curl -s  http://127.0.0.1:4174/api/devices | head -c 400                # sim-devices@1
curl -s  http://127.0.0.1:4174/api/metrics                             # sim-metrics@1
curl -I  http://127.0.0.1:4174/data/manifest.json                      # 200
curl -I  http://127.0.0.1:4174/contracts/device-drive-contract.json    # 200
curl -I  http://127.0.0.1:4174/source/poses.json                       # 200
curl -s  -X POST http://127.0.0.1:4174/api/command -H "content-type: application/json" ^
     -d "{\"kind\":\"joint\",\"instanceId\":\"pt_151\",\"joint\":\"lift\",\"value\":0.095}"
```

浏览器侧：右上角徽标应为「接口驱动（本地仿真）」；KPI 显示 353 / 12 / 33；状态标记 12 个；
进「驱动关节」页签选 `Layer former`，把 `lift` 拉到 `0.095` 应看到真实 `chainBank` 节点抬升，回零复原。
完整机器可读核验见 `PACKAGE_VERIFICATION.json`（schema `digital-twin/package-verification@3`，含 dist 全量 SHA-256：197 个文件、约 667.65 MB）。

复跑核验（以下脚本均存在；旧文档里列出的历史核验脚本已不存在）：

```bash
cd Industry-Project/digital-twin-migration
node tools/verify-model-bindings.mjs   # 三维建模 ↔ 设备数据 绑定（5/5）
node tools/verify-protocol-loop.mjs    # 协议环闭环：控制落字节、驱动读线、断链冻结（13/13）
node tools/verify-industrial-api.mjs   # 接口契约 / 租约 / 告警账本（需服务运行）
node tools/gen-field-addresses.mjs     # 重新生成回环地址表（100 条绑定 / 112 寄存器）
```

## 9. 运行边界

- 无真实 PLC / OPC UA / Modbus 连接；`contracts/protocol-binding.template.json` 仍是 `null + verified:false`。
- 后端是本地模拟服务：无持久化、无鉴权、无多客户端所有权仲裁、无历史库。
- 仿真动作不写回任何真实设备；`/api/command` 只作用于进程内世界，重启即归零。
- `pt_2` 的 `h0..h15` 是形状关节（`cosmetic:true`），只定格几何，不是动画自由度。
- chain-transfer 仅完成 blockout；structural / form / material / lighting / interaction / optimization 与 7-lane variant 未做。
- 原始资产授权状态仍需发布前复核，见 `THIRD_PARTY_NOTICES.md`。
