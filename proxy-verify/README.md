# proxy-verify —— 协议验证脚手架

零依赖（只用 Node 内置模块），用于复现 `verify-report.md` 的全部结论。

## 目录

| 文件 | 作用 |
|---|---|
| `upstream-server.js` | 测试上游：HTTP / DoH / gRPC / gRPC-Web / SSE / WebSocket 回显 |
| `run-local.js` | 把 `worker.js` 挂到 Node HTTP 服务器上（离线替代 `wrangler dev`） |
| `lib.js` | 子进程管理 + 端口就绪等待 |
| `run-all.js` | 顺序执行全部 HTTP 侧用例并汇总 |
| `test-headers.js` | 伪造转发头是否被清除、可信头是否重建 |
| `test-cookies.js` | 多条 Set-Cookie 逐条透传 + Domain strip |
| `test-timeout.js` | TTFB 超时返回 504，窗口内请求正常 |
| `test-sse.js` | SSE 逐条到达、无缓冲、不被 TTFB 超时中断 |
| `test-doh.js` | DoH POST / GET 二进制无损 |
| `test-grpc.js` | gRPC 三形态（trailers-only ✅ / gRPC-Web ✅ / 原生 trailers 按预期丢失） |
| `test-ports.js` | 非标端口 + 按对外域名分流 + 诊断头 + 421 |
| `test-ws.js` | WebSocket 握手与回显（**需 wrangler**） |
| `ws-longevity.js` | 长连接静默 33s 后仍可收发（**需 wrangler**） |
| `tls-probe-443.js` | 抓取 Worker 发出的 TLS ClientHello，验证默认端口规则 |

## 一键跑（离线，无需 wrangler）

```bash
node proxy-verify/run-all.js
```

每个用例自带上游与 Worker 进程，跑完即杀，互不干扰。

## 单独跑

```bash
node proxy-verify/test-headers.js
node proxy-verify/test-doh.js
```

## WebSocket 用例（需要 workerd）

`run-local.js` 用 Node 的 `http.Server` 承载 Worker，无法透传 101 升级
（workerd 的 101 响应携带 `webSocket` 对象，Node 没有对应能力）。
WS 用例请对着真实运行时跑：

```bash
# 终端 1
node proxy-verify/upstream-server.js

# 终端 2
npx wrangler@4 dev worker.js --ip 127.0.0.1 --port 18787 \
  --var PROXY_ALLOWED_HOSTS:127.0.0.1 \
  --var PROXY_UPSTREAM_HOSTS:127.0.0.1 \
  --var PROXY_UPSTREAM_PORTS:9301 \
  --var PROXY_UPSTREAM_PROTOCOL:http

# 终端 3
node proxy-verify/test-ws.js
node proxy-verify/ws-longevity.js
```

## 与 workerd 的已知差异

`run-local.js` 不是 workerd 的替代品，只是离线验证 HTTP 语义的手段：

- **101 升级无法透传** —— 见上；
- **`Headers.getAll` 不存在** —— 走 `getSetCookie` 分支（`src/rewrite/cookies.js` 的三级回退正是为此）；
- **无 `cf-connecting-ip` 等 Cloudflare 注入头** —— `x-forwarded-for` 的断言因此是「应为空」。

任何涉及 Cloudflare 边缘行为的结论（Alt-Svc 删除、边缘端口、TLS 回源），
仍以 `wrangler dev` / 真实部署为准。
