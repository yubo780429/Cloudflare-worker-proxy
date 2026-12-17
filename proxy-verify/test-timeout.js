/**
 * 断言：TTFB 超时语义。
 *
 * 只约束「等待上游响应头」：超时返回 504；
 * 窗口内的请求正常返回 200，不受影响。
 *
 * 用法：node proxy-verify/test-timeout.js
 */
import assert from "node:assert/strict";
import { startUpstream, startProxy, stopAll } from "./lib.js";

const UPSTREAM_PORT = 9301;
const PROXY_PORT = 18788;
const TIMEOUT_MS = 1500;

const upstream = await startUpstream(UPSTREAM_PORT);
const proxy = await startProxy(PROXY_PORT, {
  PROXY_ALLOWED_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_HOSTS: "127.0.0.1",
  PROXY_UPSTREAM_PORTS: String(UPSTREAM_PORT),
  PROXY_UPSTREAM_PROTOCOL: "http",
  PROXY_TIMEOUT_MS: String(TIMEOUT_MS),
});

try {
  const started = Date.now();
  const slow = await fetch(`http://127.0.0.1:${PROXY_PORT}/__slow?ms=5000`);
  const elapsed = Date.now() - started;

  assert.equal(slow.status, 504, "超时必须返回 504");
  assert.equal(slow.headers.get("x-proxy-error"), "upstream-timeout");
  assert.ok(elapsed < 4000, `超时应在 ${TIMEOUT_MS}ms 附近生效，实际 ${elapsed}ms`);

  const fast = await fetch(`http://127.0.0.1:${PROXY_PORT}/__slow?ms=100`);
  assert.equal(fast.status, 200, "超时窗口内的请求必须正常返回");
  assert.equal(await fast.text(), "slow-100");

  console.log(`PASS  test-timeout  (504 @ ${elapsed}ms, 200 @ 窗口内)`);
} finally {
  stopAll(proxy, upstream);
}
