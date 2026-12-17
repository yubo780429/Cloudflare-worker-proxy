/**
 * 改写上游返回的 Location 响应头。
 *
 * 例如：
 * https://upstream.example.com/login
 * 改写为：
 * https://example.com/login
 *
 * 指向其他第三方域名的跳转不会被修改。
 *
 * 端口语义（本次重构修正）：
 *   匹配键从 hostname 升级为 authority（host:port，默认端口已规范化）。
 *   此前只比较 hostname，导致同一 IP 上 9090（面板）与 20252（存储）
 *   两个服务互相串台——存储服务的重定向会被改写到面板的对外域名。
 *
 *   相对跳转的解析基底也补上了端口，否则 `Location: /login`
 *   会解析到错误的上游 origin。
 */
import { remapAuthority, upstreamOrigin } from "../url/authority.js";
import { redactUrl } from "../observability/redact.js";

/**
 * @param {object} params
 * @param {Headers} params.headers 响应头（原地修改）
 * @param {URL} params.incomingUrl 客户端请求的原始 URL
 * @param {string} params.publicHost 对外域名（小写，不含端口）
 * @param {import("../types.js").Upstream} params.upstream 本次选中的上游配置块
 * @param {Set<string>} params.upstreamOrigins 上游身份集合（`host[:port]`）
 * @returns {void}
 */
export function rewriteLocationHeader({
  headers,
  incomingUrl,
  publicHost,
  upstream,
  upstreamOrigins,
}) {
  const location = headers.get("location");

  if (!location) {
    return;
  }

  /** @type {URL} */
  let redirectUrl;

  try {
    /**
     * 第二个参数用于处理相对跳转地址。
     *
     * 例如上游返回：
     * Location: /login
     */
    redirectUrl = new URL(location, upstreamOrigin(upstream));
  } catch (error) {
    /**
     * 如果 Location 不是有效 URL，则保留上游原始值。
     *
     * 日志必须脱敏：Location 的查询串可能携带 OAuth code /
     * 一次性 token，与入口日志采用同一策略。
     */
    console.warn(
      JSON.stringify({
        event: "location_header_parse_failed",
        location: redactUrl(location),
        error: String(error),
      }),
    );
    return;
  }

  /**
   * 只有跳转目标属于已配置的上游时才进行改写。
   *
   * OAuth、支付平台等外部跳转保持原样。
   */
  if (!upstreamOrigins.has(redirectUrl.host.toLowerCase())) {
    return;
  }

  remapAuthority(redirectUrl, {
    protocol: incomingUrl.protocol,
    host: publicHost,
    port: incomingUrl.port,
  });

  headers.set("location", redirectUrl.toString());
}
