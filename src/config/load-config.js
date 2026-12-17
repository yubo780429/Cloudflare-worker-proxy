/**
 * 从环境变量加载配置，未设置的环境变量回落到默认值。
 *
 * 职责边界：
 *   - 本模块是**唯一**持有模块级状态的配置代码（告警去重集合）；
 *   - 解析与校验全部下沉到 `parse-config.js` 的纯函数；
 *   - 默认值全部来自 `defaults.js`，本模块不内联任何默认值。
 *
 * 返回的 `Config` 是**不可变快照**：每次调用都新建数组/对象，
 * 不会与 `CONFIG_DEFAULTS` 共享引用。
 */
import { CONFIG_DEFAULTS } from "./defaults.js";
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
} from "./parse-config.js";
import { originKey } from "../url/authority.js";

/**
 * 已告警过的配置项集合（模块级）。
 *
 * `loadConfig` 在每个请求上都会执行，若不抑制重复，
 * 同一条配置告警会按请求量刷屏 Workers Logs。
 * 同一 `field:value` 每个 isolate 只告警一次（冷启动后首个请求）。
 *
 * 上限 256 条：恶意构造的随机值不应让 isolate 内存无界增长。
 */
const warnedConfigKeys = new Set();
const MAX_WARNED_KEYS = 256;

/**
 * 构造上游配置块列表。
 *
 * 三组并行变量按索引一一对应：
 *
 *   PROXY_UPSTREAM_HOSTS = 10.0.0.2,10.0.0.2
 *   PROXY_UPSTREAM_PORTS = 9090,20252
 *   PROXY_PUBLIC_HOSTS   = app.example.com,nas.example.com
 *
 * 留空规则（不填 = 保持 Cloudflare 默认代理行为）：
 *   PORTS 某项为空        → 协议默认端口（443 / 80）
 *   PUBLIC_HOSTS 某项为空 → 通配，任何对外域名都可路由到该上游
 *   PROXY_UPSTREAM_PROTOCOL 不设置 → 全局 https
 *   全部不设置            → 使用代码内默认配置
 *
 * @param {Record<string, unknown>} env
 * @param {string[]} allowedHosts
 * @param {import("../types.js").ConfigWarn} warn
 * @returns {import("../types.js").Upstream[]}
 * @throws {import("./errors.js").ConfigError} 并行列表长度错位时
 */
function parseUpstreams(env, allowedHosts, warn) {
  const hosts = parseList(env.PROXY_UPSTREAM_HOSTS, null);

  if (!hosts || hosts.length === 0) {
    // 返回拷贝：默认数组绝不能被调用方原地修改。
    return CONFIG_DEFAULTS.upstreams.map((entry) => ({ ...entry }));
  }

  const protocol = normalizeProtocol(
    env.PROXY_UPSTREAM_PROTOCOL,
    CONFIG_DEFAULTS.upstreams[0]?.protocol ?? "https:",
    warn,
  );

  /**
   * 端口并行列表；兼容更早版本的单端口变量 PROXY_UPSTREAM_PORT
   * （设置后对列表中所有上游生效，优先级低于 PORTS）。
   */
  let ports = parseParallel(env.PROXY_UPSTREAM_PORTS);
  if (
    ports.length === 0 &&
    env.PROXY_UPSTREAM_PORT !== undefined &&
    env.PROXY_UPSTREAM_PORT !== null &&
    env.PROXY_UPSTREAM_PORT !== ""
  ) {
    const singlePort = String(env.PROXY_UPSTREAM_PORT).trim();
    ports = hosts.map(() => singlePort);
  }

  const publicHosts = parseParallel(env.PROXY_PUBLIC_HOSTS);

  // 致命：长度错位 → fail-closed（见 config/errors.js 的判定标准）
  assertUpstreamListsAligned({ hosts, ports, publicHosts });
  // 非致命：路由域名不可达 → 只告警
  warnUnreachableRoutes({ publicHosts, allowedHosts, warn });

  return hosts.map((host, index) => ({
    host,
    port: normalizePort(ports[index], warn),
    protocol,
    publicHost: publicHosts[index] || "",
  }));
}

/**
 * @param {Record<string, unknown> | undefined} env Worker 环境变量
 * @returns {import("../types.js").Config}
 */
export function loadConfig(env) {
  const e = env || {};

  /**
   * 配置告警：结构化输出，便于在 Workers Logs / Logpush 中检索。
   * 所有「值非法但已回落默认」的情况都会在这里留下痕迹，
   * 不再静默吞掉。
   *
   * @type {import("../types.js").ConfigWarn}
   */
  const warn = (field, value, reason) => {
    const key = `${field}:${String(value)}`;
    if (warnedConfigKeys.has(key) || warnedConfigKeys.size >= MAX_WARNED_KEYS) {
      return;
    }
    warnedConfigKeys.add(key);
    console.warn(
      JSON.stringify({
        event: "config_warning",
        field,
        value: String(value),
        reason,
      }),
    );
  };

  const allowedHosts = /** @type {string[]} */ (
    parseList(e.PROXY_ALLOWED_HOSTS, CONFIG_DEFAULTS.allowedHosts)
  );
  const cookieDomainMode = parseCookieDomainMode(
    String(e.PROXY_COOKIE_DOMAIN_MODE || "").trim().toLowerCase(),
    warn,
  );
  const upstreams = parseUpstreams(e, allowedHosts, warn);

  return {
    allowedHosts,
    upstreams,
    /**
     * 上游身份集合（由配置块派生，`host[:port]` 已归一化）。
     *
     * 供 Location 改写做 O(1) 匹配。用 authority 而不是 hostname，
     * 是为了避免「同 IP 多端口」被误判为同一服务——
     * 面板 9090 的重定向不该被改写到存储 20252 的对外域名。
     */
    upstreamOrigins: new Set(upstreams.map(originKey)),
    rewriteLocation: parseBool(e.PROXY_REWRITE_LOCATION, CONFIG_DEFAULTS.rewriteLocation, "PROXY_REWRITE_LOCATION", warn),
    rewriteCookies: parseBool(e.PROXY_REWRITE_COOKIES, CONFIG_DEFAULTS.rewriteCookies, "PROXY_REWRITE_COOKIES", warn),
    cookieDomainMode,
    rewriteRequestOrigin: parseBool(e.PROXY_REWRITE_ORIGIN, CONFIG_DEFAULTS.rewriteRequestOrigin, "PROXY_REWRITE_ORIGIN", warn),
    addDiagnosticHeaders: parseBool(e.PROXY_DIAGNOSTIC_HEADERS, CONFIG_DEFAULTS.addDiagnosticHeaders, "PROXY_DIAGNOSTIC_HEADERS", warn),
    upstreamTimeoutMs: parsePositiveInt(e.PROXY_TIMEOUT_MS, CONFIG_DEFAULTS.upstreamTimeoutMs, "PROXY_TIMEOUT_MS", warn),
    enableHealthCheck: parseBool(e.PROXY_HEALTH_CHECK, CONFIG_DEFAULTS.enableHealthCheck, "PROXY_HEALTH_CHECK", warn),
  };
}
