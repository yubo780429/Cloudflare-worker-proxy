/**
 * URL authority（`host[:port]`）的归一化与重映射。
 *
 * 存在的理由：Location 改写与 Origin/Referer 改写本质上是**同一个操作的两个方向**
 * （入口域名 ⇄ 上游域名）。此前两处各自实现，导致「只比较 hostname、丢失端口」
 * 的缺陷需要修两遍。收敛到本模块后，端口语义只有一份实现。
 *
 * 归一化规则（与 WHATWG URL 一致）：
 *   https + 空端口 → `example.com`      （443 被 URL 规范化丢弃）
 *   http  + 空端口 → `example.com`      （80 被 URL 规范化丢弃）
 *   http  + 9090   → `10.0.0.2:9090`
 *   IPv6           → `[::1]:9090`
 */

/**
 * 把上游配置块还原为 URL origin 字符串（含端口，IPv6 补方括号）。
 *
 * @param {import("../types.js").Upstream} upstream
 * @returns {string}
 */
export function upstreamOrigin({ protocol, host, port }) {
  const authorityHost =
    host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `${protocol}//${authorityHost}${port ? `:${port}` : ""}`;
}

/**
 * 上游身份键：`host[:port]`，默认端口已由 URL 规范化丢弃。
 *
 * 用途：作为 `Set` 的成员做 O(1) 匹配，同时避免「同 IP 多端口」被误判为同一服务。
 *
 * @param {import("../types.js").Upstream} upstream
 * @returns {string}
 */
export function originKey(upstream) {
  return new URL(upstreamOrigin(upstream)).host;
}

/**
 * 把 URL 的 authority 重映射到目标上游（原地修改并返回）。
 *
 * 只改 protocol / hostname / port 三项，路径、查询串、哈希与用户信息全部保留。
 *
 * @param {URL} url
 * @param {{ protocol: string, host: string, port: string }} target
 * @returns {URL}
 */
export function remapAuthority(url, { protocol, host, port }) {
  url.protocol = protocol;
  url.hostname = host;
  url.port = port;
  return url;
}
