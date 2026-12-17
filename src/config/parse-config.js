/**
 * 配置项的解析与校验（纯函数，不持有状态）。
 *
 * 契约（不可改变）：
 *   - 能安全降级的非法值 → 调用注入的 `warn(field, value, reason)` + 回落默认值；
 *   - 不能安全降级的非法值 → 抛 `ConfigError`（fail-closed）。
 *
 * 判定标准见 `errors.js`：降级后**可能把请求路由到错误服务**的，必须抛错。
 * 并行列表长度错位属于这一类，其余（布尔、协议、端口、Cookie 模式）均可安全回落。
 *
 * 本模块不读取环境变量、不写日志——所有告警通过回调发出，
 * 因此可以脱离 `console` 做单元测试。
 */
import { ConfigError } from "./errors.js";

/**
 * 解析布尔值。只接受 "true" / "false"（不区分大小写），
 * 其他非空值告警并按默认值处理——避免 "treu"、"1"、"yes"
 * 这类笔误被静默解释为 false。
 *
 * @param {unknown} value
 * @param {boolean} fallback
 * @param {string} field
 * @param {import("../types.js").ConfigWarn} warn
 * @returns {boolean}
 */
export function parseBool(value, fallback, field, warn) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  warn(field, value, `无法识别的布尔值，已按默认值 ${fallback} 处理（只接受 true/false）`);
  return fallback;
}

/**
 * 解析逗号分隔的域名列表，统一转小写。
 *
 * 值为空时返回 `fallback` 的**拷贝**（若 fallback 是数组），
 * 避免调用方与 `CONFIG_DEFAULTS` 共享同一个数组引用。
 *
 * @param {unknown} value
 * @param {string[] | null} fallback
 * @returns {string[] | null}
 */
export function parseList(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return Array.isArray(fallback) ? [...fallback] : fallback;
  }
  return String(value)
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * 解析正整数，非法值告警并回落到默认值。
 *
 * 只接受整数：`30000.5` 这种笔误若被 `setTimeout` 静默接受，
 * 排查时会得到「超时时间似乎生效了但差一点」的错觉。
 *
 * @param {unknown} value
 * @param {number} fallback
 * @param {string} field
 * @param {import("../types.js").ConfigWarn} warn
 * @returns {number}
 */
export function parsePositiveInt(value, fallback, field, warn) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    warn(field, value, `必须是正整数，已按默认值 ${fallback} 处理`);
    return fallback;
  }
  return parsed;
}

/**
 * 规范化协议写法，保证带冒号（URL.protocol 需要）。
 * 只接受 http / https，其他值告警并回落默认。
 *
 * @param {unknown} value
 * @param {string} fallback
 * @param {import("../types.js").ConfigWarn} warn
 * @returns {string}
 */
export function normalizeProtocol(value, fallback, warn) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const proto = String(value).toLowerCase().trim();
  if (proto !== "http" && proto !== "https" &&
      proto !== "http:" && proto !== "https:") {
    warn("PROXY_UPSTREAM_PROTOCOL", value, "只支持 http/https，已按默认值处理");
    return fallback;
  }
  return proto.endsWith(":") ? proto : `${proto}:`;
}

/**
 * 校验端口：必须是 1-65535 的整数；非法值告警并视为未设置
 * （回落协议默认端口）。
 *
 * @param {unknown} value
 * @param {import("../types.js").ConfigWarn} warn
 * @returns {string}
 */
export function normalizePort(value, warn) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return "";
  }
  const raw = String(value).trim();
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    warn("PROXY_UPSTREAM_PORTS", raw, "端口必须是 1-65535 的整数，已按协议默认端口处理");
    return "";
  }
  return String(num);
}

/**
 * 解析 Cookie Domain 处理模式，非法值告警并回落 strip。
 *
 * @param {string} raw 已 trim + 小写的原始值
 * @param {import("../types.js").ConfigWarn} warn
 * @returns {"strip" | "rewrite"}
 */
export function parseCookieDomainMode(raw, warn) {
  if (raw === "rewrite") return "rewrite";
  if (raw === "" || raw === "strip") return "strip";
  warn("PROXY_COOKIE_DOMAIN_MODE", raw, "只支持 strip/rewrite，已按 strip 处理");
  return "strip";
}

/**
 * 按逗号拆分但保留空项，用于与上游列表按索引对齐的并行变量：
 * 空项表示「该位置不设置此属性」。
 *
 * 注意：端口也会被小写化——纯数字端口无影响，但保证与 publicHosts
 * 共用一条解析路径，避免两套语义。
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function parseParallel(value) {
  if (value === undefined || value === null || value === "") {
    return [];
  }
  return String(value)
    .split(",")
    .map((item) => item.trim().toLowerCase());
}

/**
 * 校验三组并行上游配置的长度对齐。
 *
 * **长度错位是致命错误**：按索引对齐后可能把请求路由到错误的服务，
 * 且无法通过降级修复（降级本身就是错误路由）。因此抛 ConfigError。
 *
 * @param {{ hosts: string[], ports: string[], publicHosts: string[] }} lists
 * @returns {void}
 * @throws {ConfigError}
 */
export function assertUpstreamListsAligned({ hosts, ports, publicHosts }) {
  if (ports.length > 0 && ports.length !== hosts.length) {
    throw new ConfigError(
      "PROXY_UPSTREAM_PORTS",
      `与 PROXY_UPSTREAM_HOSTS 的 ${hosts.length} 项数量不一致（当前 ${ports.length} 项），按序号对齐会路由错位`,
    );
  }
  if (publicHosts.length > 0 && publicHosts.length !== hosts.length) {
    throw new ConfigError(
      "PROXY_PUBLIC_HOSTS",
      `与 PROXY_UPSTREAM_HOSTS 的 ${hosts.length} 项数量不一致（当前 ${publicHosts.length} 项），按序号对齐会路由错位`,
    );
  }
}

/**
 * 校验路由域名是否落在入口白名单内。
 *
 * **非致命**：该路由永远不可达（入口已 421），但不会影响其他路由，
 * 因此只告警不抛错。
 *
 * @param {{ publicHosts: string[], allowedHosts: string[], warn: import("../types.js").ConfigWarn }} params
 * @returns {void}
 */
export function warnUnreachableRoutes({ publicHosts, allowedHosts, warn }) {
  for (const ph of publicHosts) {
    if (ph && !allowedHosts.includes(ph)) {
      warn(
        "PROXY_PUBLIC_HOSTS",
        ph,
        "该域名不在 PROXY_ALLOWED_HOSTS 白名单内，对应路由永远不可达（入口已 421）",
      );
    }
  }
}
