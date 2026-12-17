/**
 * 断言：非标准端口 + 按对外域名分流。
 *
 * 两个上游实例（9301 / 9302）各回显自己的端口；请求通过不同的
 * Host 头进入同一个 Worker，必须命中不同端口。
 *
 * 同时验证：诊断头暴露的 upstream 与真实命中一致（双重确认），
 * 以及非白名单 Host 返回 421。
 *
 * 用法：node proxy-verify/test-ports.js
 */
import assert from "node:assert/strict";
import http from "node:http";
import { startUpstream, startProxy, stopAll } from "./lib.js";

const APP_PORT = 9301;
const NAS_PORT = 9302;
const PROXY_PORT = 18787;

/**
 * 用原生 http.request 发送自定义 Host 头（fetch 禁止覆盖 Host）。
 *
 * @param {string} host 对外域名
 * @param {string} path
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, body: string }>}
 */
function requestWithHost(host, path) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: PROXY_PORT, path, headers: { host } },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const appUpstream = await startUpstream(APP_PORT);
const nasUpstream = await startUpstream(NAS_PORT);
const proxy = await startProxy(PROXY_PORT, {
  PROXY_ALLOWED_HOSTS: "app.test,nas.test",
  PROXY_UPSTREAM_HOSTS: "127.0.0.1,127.0.0.1",
  PROXY_UPSTREAM_PORTS: `${APP_PORT},${NAS_PORT}`,
  PROXY_PUBLIC_HOSTS: "app.test,nas.test",
  PROXY_UPSTREAM_PROTOCOL: "http",
  PROXY_DIAGNOSTIC_HEADERS: "true",
});

try {
  const app = await requestWithHost("app.test", "/__port");
  assert.equal(app.status, 200);
  assert.equal(app.body, String(APP_PORT), `app.test 应路由到 ${APP_PORT}`);
  assert.equal(app.headers["x-reverse-proxy-upstream"], `127.0.0.1:${APP_PORT}`);

  const nas = await requestWithHost("nas.test", "/__port");
  assert.equal(nas.status, 200);
  assert.equal(nas.body, String(NAS_PORT), `nas.test 应路由到 ${NAS_PORT}`);
  assert.equal(nas.headers["x-reverse-proxy-upstream"], `127.0.0.1:${NAS_PORT}`);

  const denied = await requestWithHost("evil.test", "/__port");
  assert.equal(denied.status, 421, "非白名单 Host 必须 421");
  assert.equal(denied.headers["x-proxy-error"], "host-not-allowed");

  console.log(`PASS  test-ports  (app.test→${APP_PORT} / nas.test→${NAS_PORT} / evil.test→421)`);
} finally {
  stopAll(proxy, appUpstream, nasUpstream);
}
