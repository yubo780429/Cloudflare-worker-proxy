/**
 * 本地 Worker 运行时：把 `worker.js` 的默认导出挂到 Node HTTP 服务器上。
 *
 * 存在的理由：`wrangler dev` 需要联网拉取 wrangler，离线环境无法执行
 * 任何端到端验证。本文件用 Node 24 自带的 fetch / Request / Response
 * 直接执行 Worker 入口，覆盖除 WebSocket 101 之外的全部 HTTP 语义。
 *
 * 与 workerd 的差异（已知且刻意）：
 *   - 101 升级无法透传（Node http.Server 没有 webSocket 对象）
 *   - `Headers.getAll` 不存在，走 `getSetCookie` 分支
 *   - 无 `cf-connecting-ip` 等 Cloudflare 注入头
 *
 * 用法：
 *   node proxy-verify/run-local.js
 *   PROXY_PORT=8787 PROXY_UPSTREAM_PORTS=9301 node proxy-verify/run-local.js
 */
import { createServer } from "node:http";
import { Readable } from "node:stream";
import worker from "../worker.js";

const PORT = Number(process.env.PROXY_PORT || 18787);

/**
 * 把 process.env 里的 PROXY_* 透传给 Worker。
 * 未设置的项由 `config/defaults.js` 兜底。
 */
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key.startsWith("PROXY_")),
);

const server = createServer(async (req, res) => {
  const authority = req.headers.host || `127.0.0.1:${PORT}`;
  const url = new URL(req.url || "/", `http://${authority}`);

  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }

  /** @type {RequestInit & { duplex?: "half" }} */
  const init = { method: req.method || "GET", headers };
  if (init.method !== "GET" && init.method !== "HEAD") {
    init.body = /** @type {any} */ (Readable.toWeb(req));
    init.duplex = "half";
  }

  try {
    const response = await worker.fetch(new Request(url, init), env, {
      waitUntil() {},
      passThroughOnException() {},
    });

    /** @type {Record<string, string | string[]>} */
    const responseHeaders = {};
    for (const [name, value] of response.headers) {
      if (name.toLowerCase() === "set-cookie") continue;
      responseHeaders[name] = value;
    }
    const cookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];
    if (cookies.length > 0) {
      responseHeaders["set-cookie"] = cookies;
    }

    res.writeHead(response.status, response.statusText, responseHeaders);

    if (response.body) {
      Readable.fromWeb(/** @type {any} */ (response.body)).pipe(res);
    } else {
      res.end();
    }
  } catch (error) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end(String(error instanceof Error ? error.stack : error));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[proxy] http://127.0.0.1:${PORT}`);
  console.log(`[proxy] env=${JSON.stringify(env)}`);
});
