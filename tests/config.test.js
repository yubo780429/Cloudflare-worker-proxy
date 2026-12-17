/**
 * 配置层单元测试：默认值、并行变量对齐、非法值回落、告警文本与去重、
 * fail-closed 长度校验、默认值引用隔离。
 *
 * 运行：node --test tests/config.test.js
 */
import test from "node:test";
import assert from "node:assert/strict";

import { CONFIG_DEFAULTS } from "../src/config/defaults.js";
import { loadConfig } from "../src/config/load-config.js";
import { ConfigError } from "../src/config/errors.js";
import {
  parseBool,
  parseList,
  parsePositiveInt,
  normalizeProtocol,
  normalizePort,
  parseCookieDomainMode,
  parseParallel,
  assertUpstreamListsAligned,
  warnUnreachableRoutes,
} from "../src/config/parse-config.js";

function captureConsole(method, fn) {
  const original = console[method];
  const lines = [];
  console[method] = (...args) => lines.push(args.join(" "));
  try {
    return { value: fn(), lines };
  } finally {
    console[method] = original;
  }
}

function parseWarn(line) {
  try { return JSON.parse(line); } catch { return null; }
}

test("loadConfig({}) 回落到完整默认配置", () => {
  const c = loadConfig({});
  assert.deepEqual(c.allowedHosts, ["example.com"]);
  assert.deepEqual(c.upstreams, CONFIG_DEFAULTS.upstreams);
  assert.deepEqual([...c.upstreamOrigins], ["upstream.example.com"]);
  assert.equal(c.rewriteLocation, true);
  assert.equal(c.rewriteCookies, true);
  assert.equal(c.cookieDomainMode, "strip");
  assert.equal(c.rewriteRequestOrigin, true);
  assert.equal(c.addDiagnosticHeaders, false);
  assert.equal(c.upstreamTimeoutMs, 30000);
  assert.equal(c.enableHealthCheck, true);
});

test("三组并行变量按索引一一对应，含非标端口与 http 协议", () => {
  const c = loadConfig({
    PROXY_ALLOWED_HOSTS: "app.example.com,nas.example.com",
    PROXY_UPSTREAM_HOSTS: "10.0.0.2,10.0.0.2",
    PROXY_UPSTREAM_PORTS: "9090,20252",
    PROXY_PUBLIC_HOSTS: "app.example.com,nas.example.com",
    PROXY_UPSTREAM_PROTOCOL: "HTTP",
  });
  assert.deepEqual(c.upstreams, [
    { host: "10.0.0.2", port: "9090", protocol: "http:", publicHost: "app.example.com" },
    { host: "10.0.0.2", port: "20252", protocol: "http:", publicHost: "nas.example.com" },
  ]);
  assert.deepEqual(
    [...c.upstreamOrigins].sort(),
    ["10.0.0.2:20252", "10.0.0.2:9090"],
    "同 IP 不同端口必须被视为不同上游身份",
  );
  assert.deepEqual(c.allowedHosts, ["app.example.com", "nas.example.com"]);
});

test("端口留空项回落协议默认端口，PUBLIC_HOSTS 留空项回落通配", () => {
  const c = loadConfig({
    PROXY_UPSTREAM_HOSTS: "a.example.com,b.example.com",
    PROXY_UPSTREAM_PORTS: "9090,",
    PROXY_PUBLIC_HOSTS: "app.example.com,",
  });
  assert.equal(c.upstreams[0].port, "9090");
  assert.equal(c.upstreams[1].port, "");
  assert.equal(c.upstreams[0].publicHost, "app.example.com");
  assert.equal(c.upstreams[1].publicHost, "");
  assert.equal(c.upstreams[0].protocol, "https:");
  assert.deepEqual([...c.upstreamOrigins].sort(), ["a.example.com:9090", "b.example.com"]);
});

test("旧版单端口变量 PROXY_UPSTREAM_PORT 对所有上游生效", () => {
  const c = loadConfig({
    PROXY_UPSTREAM_HOSTS: "a.example.com,b.example.com",
    PROXY_UPSTREAM_PORT: "9301",
  });
  assert.deepEqual(c.upstreams.map((u) => u.port), ["9301", "9301"]);
});

test("PROXY_UPSTREAM_PORTS 优先于旧版单端口变量", () => {
  const c = loadConfig({
    PROXY_UPSTREAM_HOSTS: "a.example.com,b.example.com",
    PROXY_UPSTREAM_PORTS: "9090,20252",
    PROXY_UPSTREAM_PORT: "9301",
  });
  assert.deepEqual(c.upstreams.map((u) => u.port), ["9090", "20252"]);
});

test("布尔开关只接受 true/false，大小写不敏感", () => {
  const c = loadConfig({
    PROXY_REWRITE_LOCATION: "FALSE",
    PROXY_REWRITE_COOKIES: "false",
    PROXY_REWRITE_ORIGIN: "FaLsE",
    PROXY_DIAGNOSTIC_HEADERS: "TRUE",
    PROXY_HEALTH_CHECK: "false",
  });
  assert.equal(c.rewriteLocation, false);
  assert.equal(c.rewriteCookies, false);
  assert.equal(c.rewriteRequestOrigin, false);
  assert.equal(c.addDiagnosticHeaders, true);
  assert.equal(c.enableHealthCheck, false);
});

test("parseBool 非法值告警并回落默认值", () => {
  const { value, lines } = captureConsole("warn", () =>
    parseBool("yes", true, "PROXY_REWRITE_LOCATION", (field, v, reason) =>
      console.warn(JSON.stringify({ event: "config_warning", field, value: String(v), reason }))));
  assert.equal(value, true);
  const log = parseWarn(lines[0]);
  assert.equal(log.field, "PROXY_REWRITE_LOCATION");
  assert.equal(log.value, "yes");
  assert.match(log.reason, /只接受 true\/false/);
});

test("normalizeProtocol 接受四种写法，非法值告警并回落", () => {
  const warn = () => {};
  assert.equal(normalizeProtocol("http", "https:", warn), "http:");
  assert.equal(normalizeProtocol("HTTPS", "https:", warn), "https:");
  assert.equal(normalizeProtocol("http:", "https:", warn), "http:");
  assert.equal(normalizeProtocol("", "https:", warn), "https:");

  const { value, lines } = captureConsole("warn", () =>
    normalizeProtocol("ftp", "https:", (field, v, reason) =>
      console.warn(JSON.stringify({ event: "config_warning", field, value: String(v), reason }))));
  assert.equal(value, "https:");
  assert.equal(parseWarn(lines[0]).field, "PROXY_UPSTREAM_PROTOCOL");
});

test("normalizePort 覆盖空值、边界、非法值，告警文本不变", () => {
  const warn = () => {};
  assert.equal(normalizePort("", warn), "");
  assert.equal(normalizePort(undefined, warn), "");
  assert.equal(normalizePort("1", warn), "1");
  assert.equal(normalizePort("65535", warn), "65535");

  const collect = (v) => captureConsole("warn", () =>
    normalizePort(v, (field, x, reason) =>
      console.warn(JSON.stringify({ event: "config_warning", field, value: String(x), reason }))));
  for (const bad of ["0", "65536", "-1", "80.5", "abc"]) {
    const r = collect(bad);
    assert.equal(r.value, "", `非法端口 ${bad} 应回落空串`);
    assert.equal(parseWarn(r.lines[0]).field, "PROXY_UPSTREAM_PORTS");
    assert.match(parseWarn(r.lines[0]).reason, /端口必须是 1-65535 的整数/);
  }
});

test("parseList / parseParallel / parsePositiveInt 的边界语义", () => {
  const warn = () => {};
  assert.deepEqual(parseList(" A.EXAMPLE.COM , b.example.com ,, ", ["fallback"]), ["a.example.com", "b.example.com"]);
  assert.deepEqual(parseList("", ["fallback"]), ["fallback"]);
  assert.deepEqual(parseParallel("9090,,20252"), ["9090", "", "20252"]);
  assert.deepEqual(parseParallel(undefined), []);
  assert.equal(parsePositiveInt("1500", 30000, "PROXY_TIMEOUT_MS", warn), 1500);
});

test("parsePositiveInt 对 0 / 负数 / 小数 / 非数字告警并回落", () => {
  for (const bad of ["0", "-5", "80.5", "abc"]) {
    const { value, lines } = captureConsole("warn", () =>
      parsePositiveInt(bad, 30000, "PROXY_TIMEOUT_MS", (field, v, reason) =>
        console.warn(JSON.stringify({ event: "config_warning", field, value: String(v), reason }))));
    assert.equal(value, 30000, `非法超时 ${bad} 应回落默认值`);
    assert.equal(parseWarn(lines[0]).field, "PROXY_TIMEOUT_MS");
    assert.match(parseWarn(lines[0]).reason, /必须是正整数/);
  }
  assert.equal(parsePositiveInt(undefined, 30000, "PROXY_TIMEOUT_MS", () => {}), 30000);
});

test("parseCookieDomainMode 三种取值与非法回落", () => {
  const warn = () => {};
  assert.equal(parseCookieDomainMode("strip", warn), "strip");
  assert.equal(parseCookieDomainMode("", warn), "strip");
  assert.equal(parseCookieDomainMode("rewrite", warn), "rewrite");
  const { value, lines } = captureConsole("warn", () =>
    parseCookieDomainMode("bogus", (field, v, reason) =>
      console.warn(JSON.stringify({ event: "config_warning", field, value: String(v), reason }))));
  assert.equal(value, "strip");
  assert.equal(parseWarn(lines[0]).field, "PROXY_COOKIE_DOMAIN_MODE");
});

test("并行列表长度错位抛 ConfigError（fail-closed），路由域名越界只告警", () => {
  assert.throws(
    () => assertUpstreamListsAligned({
      hosts: ["a.example.com", "b.example.com"],
      ports: ["9090"],
      publicHosts: ["app.example.com", "nas.example.com"],
    }),
    (error) => error instanceof ConfigError && /PROXY_UPSTREAM_PORTS/.test(error.message) && /数量不一致/.test(error.message),
  );

  assert.throws(
    () => assertUpstreamListsAligned({
      hosts: ["a.example.com"],
      ports: [],
      publicHosts: ["app.example.com", "extra.example.com"],
    }),
    (error) => error instanceof ConfigError && /PROXY_PUBLIC_HOSTS/.test(error.message),
  );

  const { lines } = captureConsole("warn", () => {
    warnUnreachableRoutes({
      publicHosts: ["app.example.com", "nas.example.com"],
      allowedHosts: ["app.example.com"],
      warn: (field, value, reason) =>
        console.warn(JSON.stringify({ event: "config_warning", field, value: String(value), reason })),
    });
  });
  const logs = lines.map(parseWarn);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].value, "nas.example.com");
  assert.match(logs[0].reason, /永远不可达/);
});

test("loadConfig 对长度错位 fail-closed（抛 ConfigError 而不是静默错路由）", () => {
  assert.throws(
    () => loadConfig({
      PROXY_UPSTREAM_HOSTS: "a.example.com,b.example.com",
      PROXY_UPSTREAM_PORTS: "9090",
    }),
    ConfigError,
  );
});

test("loadConfig 返回的数组/对象不与 CONFIG_DEFAULTS 共享引用", () => {
  const first = loadConfig({});
  first.allowedHosts.push("mutated.example.com");
  first.upstreams[0].host = "mutated.example.com";

  const second = loadConfig({});
  assert.deepEqual(second.allowedHosts, ["example.com"], "默认白名单不得被原地修改污染");
  assert.equal(second.upstreams[0].host, "upstream.example.com", "默认上游不得被原地修改污染");
});

test("loadConfig 的同一 field+value 告警只输出一次（isolate 级去重）", () => {
  const env = {
    PROXY_UPSTREAM_HOSTS: "dedup.example.com",
    PROXY_UPSTREAM_PORTS: "99999",
  };
  const { lines } = captureConsole("warn", () => {
    loadConfig(env);
    loadConfig(env);
    loadConfig(env);
  });
  const portWarnings = lines.map(parseWarn).filter((l) => l && l.field === "PROXY_UPSTREAM_PORTS");
  assert.equal(portWarnings.length, 1);
});
