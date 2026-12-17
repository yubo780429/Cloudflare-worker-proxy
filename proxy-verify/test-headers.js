/**
 * 断言：上游实际收到的请求头集合。
 *
 * 这是全工程最容易静默回归的一条链路——`new Request` 的三参写法曾让
 * 头改写整体失效而不报错。因此断言「上游收到了什么」，而不是
 * 「Worker 构造了什么」。
 *
 * 用法：node proxy-verify/test-headers.js
 */
import assert from "node:assert/strict";
import { startUpstream, startProxy, stopAll } from "./lib.js";

const UPSTREAM_PORT = 9301;
const PROXY_PORT = 18787;

const upstream = await startUpstream(UPSTREAM_PORT);
const proxy = await startProxy(PROXY_PORT, {
  PROXY_ALLOWED_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_PORTS: String(UPSTREAM_PORT),
  PROXY_UPSTREAM_PROTOCOL: "http",
});

try {
  const res = await fetch(`http://127.0.0.1:${PROXY_PORT}/__echo_headers`, {
    headers: {
      "x-forwarded-for": "6.6.6.6",
      "x-forwarded-host": "evil.example.com",
      "x-forwarded-server": "evil.example.com",
      "x-original-host": "evil.example.com",
      "forwarded": "for=9.9.9.9",
      "x-real-ip": "6.6.6.6",
      "authorization": "Bearer t",
      "cookie": "s=1",
    },
  });

  assert.equal(res.status, 200);
  const echo = await res.json();
  const received = echo.headers;

  assert.equal(received["x-forwarded-host"], "127.0.0.1", "可信 XFH 必须被重建");
  assert.equal(received["x-forwarded-proto"], "http", "XFP 必须为入口协议");
  assert.equal(received["forwarded"], undefined, "伪造 Forwarded 必须被清除");
  assert.equal(received["x-real-ip"], undefined, "伪造 X-Real-IP 必须被清除");
  assert.equal(received["x-original-host"], undefined, "伪造 X-Original-Host 必须被清除");
  assert.equal(received["x-forwarded-server"], undefined, "伪造 X-Forwarded-Server 必须被清除");
  assert.equal(received["x-forwarded-for"], undefined, "无 cf-connecting-ip 时必须删除 XFF");
  assert.equal(received["authorization"], "Bearer t", "认证头必须透传");
  assert.equal(received["cookie"], "s=1", "Cookie 必须透传");

  console.log("PASS  test-headers");
} finally {
  stopAll(proxy, upstream);
}
