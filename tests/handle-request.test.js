/**
 * 编排层集成测试：经 `worker.fetch` 覆盖 `handle-request.js` 的全部 6 个返回分支。
 *
 * 此前只有 421（白名单）与 502（选路失败）两条路径被测到，
 * 101 直通、504 超时、健康检查 200、正常 200 四条完全无覆盖——
 * 而 101 恰恰是「必须原样返回，否则丢失 WebSocket 对象」的关键语义。
 *
 * 运行：node --test tests/handle-request.test.js
 */
import test from "node:test";
import assert from "node:assert/strict";

import worker from "../worker.js";
import { loadConfig } from "../src/config/load-config.js";
import { handleRequest } from "../src/app/handle-request.js";

/** 静默 console，返回捕获到的行，便于断言日志内容。 */
function withMutedConsole(fn) {
  const originalWarn = console.warn;
  const originalError = console.error;
  const lines = [];
  console.warn = (...a) => lines.push(a.join(" "));
  console.error = (...a) => lines.push(a.join(" "));
  try {
    const value = fn();
    return { value, lines };
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
  }
}

async function withMutedConsoleAsync(fn) {
  const originalWarn = console.warn;
  const originalError = console.error;
  const lines = [];
  console.warn = (...a) => lines.push(a.join(" "));
  console.error = (...a) => lines.push(a.join(" "));
  try {
    const value = await fn();
    return { value, lines };
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
  }
}

const baseEnv = {
  PROXY_ALLOWED_HOSTS: "app.example.com",
  PROXY_UPSTREAM_HOSTS: "10.0.0.2",
  PROXY_UPSTREAM_PORTS: "9090",
  PROXY_PUBLIC_HOSTS: "app.example.com",
  PROXY_UPSTREAM_PROTOCOL: "http",
};

const config = loadConfig(baseEnv);

test("分支 1/6：非白名单 Host 返回 421", async () => {
  const res = await worker.fetch(
    new Request("https://evil.example.com/x"),
    baseEnv,
    {},
  );
  assert.equal(res.status, 421);
  assert.equal(res.headers.get("x-proxy-error"), "host-not-allowed");
});

test("分支 2/6：GET /__proxy_health 返回 200 且不转发上游", async () => {
  let fetchCalls = 0;
  const res = await handleRequest(
    new Request("https://app.example.com/__proxy_health"),
    config,
    { fetchImpl: async () => { fetchCalls += 1; return new Response("should-not-happen"); } },
  );
  assert.equal(res.status, 200);
  assert.equal(fetchCalls, 0, "健康检查不得触达上游");
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(body.publicHost, "app.example.com");
});

test("分支 3/6：正常 200 经完整链路返回", async () => {
  const fetchImpl = async (_req, init) => {
    assert.equal(init.redirect, "manual", "必须禁止自动跟随重定向");
    return new Response("upstream-body", {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  };
  const res = await handleRequest(
    new Request("https://app.example.com/api?q=1"),
    config,
    { fetchImpl },
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "upstream-body");
  assert.equal(res.headers.get("content-type"), "text/plain");
});

test("分支 4/6：TTFB 超时返回 504 + upstream-timeout", async () => {
  const fetchImpl = (_req, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => {
      const e = new Error("aborted");
      e.name = "AbortError";
      reject(e);
    });
  });
  const shortTimeoutConfig = { ...config, upstreamTimeoutMs: 10 };

  const { value: res } = await withMutedConsoleAsync(() =>
    handleRequest(
      new Request("https://app.example.com/api"),
      shortTimeoutConfig,
      { fetchImpl },
    ));

  assert.equal(res.status, 504);
  assert.equal(res.headers.get("x-proxy-error"), "upstream-timeout");
});

test("分支 5/6：101 升级响应原样直通（保住 WebSocket 对象）", async () => {
  /**
   * Node 的 Response 构造器拒绝 101（合法范围 200-599），
   * 因此用最小对象模拟 workerd 的 101 响应。
   * 这正是本分支存在的意义：任何「重新构造」都会丢失 webSocket 属性。
   */
  const stub101 = { status: 101, headers: new Headers(), body: null };
  const fetchImpl = async () => stub101;

  const res = await handleRequest(
    new Request("https://app.example.com/ws"),
    config,
    { fetchImpl },
  );
  assert.strictEqual(res, stub101, "101 必须返回上游原对象，不得重建");
});

test("分支 6/6：无可用上游时由入口兜底为 502", async () => {
  const env = {
    ...baseEnv,
    PROXY_PUBLIC_HOSTS: "other.example.com",
  };
  const { value: res } = await withMutedConsoleAsync(() =>
    worker.fetch(new Request("https://app.example.com/x"), env, {}));
  assert.equal(res.status, 502);
  assert.equal(res.headers.get("x-proxy-error"), "upstream-request-failed");
});

test("配置错误：并行列表长度错位 fail-closed 为 500 + config-invalid", async () => {
  const env = {
    PROXY_ALLOWED_HOSTS: "app.example.com",
    PROXY_UPSTREAM_HOSTS: "a.example.com,b.example.com",
    PROXY_UPSTREAM_PORTS: "9090",
  };
  const { value: res, lines } = await withMutedConsoleAsync(() =>
    worker.fetch(new Request("https://app.example.com/x?token=[redacted]"), env, {}));

  assert.equal(res.status, 500);
  assert.equal(res.headers.get("x-proxy-error"), "config-invalid", "配置错误必须与上游 502 区分");

  const log = lines.map((line) => { try { return JSON.parse(line); } catch { return null; } }).find(Boolean);
  assert.equal(log.event, "config_invalid");
  assert.equal(log.field, "PROXY_UPSTREAM_PORTS");
  assert.equal(log.url, "https://app.example.com/x", "查询串不得进日志");
});

test("健康检查可通过 PROXY_HEALTH_CHECK=false 关闭", async () => {
  const env = { ...baseEnv, PROXY_HEALTH_CHECK: "false" };
  const fetchImpl = async () => new Response("upstream", { status: 200 });
  const res = await handleRequest(
    new Request("https://app.example.com/__proxy_health"),
    loadConfig(env),
    { fetchImpl },
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "upstream", "关闭后健康检查路径应被代理到上游");
});

test("入口把 loadConfig 放在 try 内：配置错误不会变成未捕获异常", async () => {
  const { value: res } = await withMutedConsoleAsync(() =>
    worker.fetch(
      new Request("https://app.example.com/x"),
      { PROXY_ALLOWED_HOSTS: "app.example.com", PROXY_UPSTREAM_HOSTS: "a,b", PROXY_UPSTREAM_PORTS: "1,2,3" },
      {},
    ));
  assert.equal(res.status, 500);
  assert.equal(res.headers.get("x-proxy-error"), "config-invalid");
});
