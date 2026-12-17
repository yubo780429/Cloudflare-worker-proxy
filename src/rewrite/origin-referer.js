/**
 * 请求侧 Origin / Referer 改写。
 *
 * 只有请求头中的主机名等于公开代理域名时才进行改写。
 * 第三方来源保持不变。
 *
 * 匹配用 hostname（不含端口）：浏览器发出的 Origin 会带上页面的
 * 非标准端口（如 `https://app.example.com:8443`），而入口侧只关心
 * 「是不是同一个对外域名」。改写目标使用上游完整的 host:port。
 */
import { remapAuthority } from "../url/authority.js";

/**
 * 改写请求中的 Origin 或 Referer。
 *
 * @param {Headers} headers
 * @param {string} headerName
 * @param {string} publicHost 对外域名（小写，不含端口）
 * @param {import("../types.js").Upstream} upstream 选中的上游配置块
 * @returns {void}
 */
export function rewriteRequestHeaderUrl(headers, headerName, publicHost, upstream) {
  const value = headers.get(headerName);

  // 部分浏览器把无来源请求写成字面量 "null"，不是合法 URL，直接跳过。
  if (!value || value === "null") {
    return;
  }

  try {
    const headerUrl = new URL(value);

    if (headerUrl.hostname.toLowerCase() === publicHost) {
      remapAuthority(headerUrl, upstream);

      headers.set(headerName, headerUrl.toString());
    }
  } catch {
    /**
     * 如果请求头不是有效 URL，则保留原始值。
     *
     * 这是**有意静默**：客户端可以发送任意 Origin 值，
     * 为每个非法值写一条日志等于给攻击者一个日志放大面。
     */
  }
}

/**
 * 按开关对 Origin / Referer 两个头执行改写。
 *
 * @param {{ headers: Headers, publicHost: string, upstream: import("../types.js").Upstream, enabled: boolean }} params
 * @returns {void}
 */
export function applyOriginRefererRewrite({ headers, publicHost, upstream, enabled }) {
  if (!enabled) {
    return;
  }

  rewriteRequestHeaderUrl(headers, "origin", publicHost, upstream);
  rewriteRequestHeaderUrl(headers, "referer", publicHost, upstream);
}
