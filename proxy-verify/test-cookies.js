/**
 * 断言：多条 Set-Cookie 逐条透传 + Domain 处理。
 *
 * 核心陷阱：Expires 属性本身含逗号，任何「按逗号合并」的实现
 * 都会把一条 Cookie 拆成两条。
 *
 * 用法：node proxy-verify/test-cookies.js
 */
import assert from "node:assert/strict";
import { startUpstream, startProxy, stopAll } from "./lib.js";

const UPSTREAM_PORT = 9301;
const PROXY_PORT = 18787;

async function cookiesThrough(proxyPort) {
  const res = await fetch(`http://127.0.0.1:${proxyPort}/__setcookie_multi`);
  assert.equal(res.status, 200);
  return res.headers.getSetCookie();
}

const upstream = await startUpstream(UPSTREAM_PORT);
const proxy = await startProxy(PROXY_PORT, {
  PROXY_ALLOWED_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_PORTS: String(UPSTREAM_PORT),
  PROXY_UPSTREAM_PROTOCOL: "http",
  PROXY_COOKIE_DOMAIN_MODE: "strip",
});

try {
  const cookies = await cookiesThrough(PROXY_PORT);

  assert.equal(cookies.length, 3, "三条 Set-Cookie 必须逐条保留，不得合并");
  assert.ok(!cookies[0].includes("Domain="), "strip 模式必须移除 Domain");
  assert.ok(cookies[0].includes("HttpOnly"), "其余属性必须保留");
  assert.ok(
    cookies[1].includes("Expires=Wed, 11 Nov 2027 00:00:00 GMT"),
    "Expires 中的逗号必须原样保留",
  );
  assert.ok(!cookies[2].includes("Domain="), "前导点 Domain 同样必须移除");

  console.log("PASS  test-cookies");
} finally {
  stopAll(proxy, upstream);
}
