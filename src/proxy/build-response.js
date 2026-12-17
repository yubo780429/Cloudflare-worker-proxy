/**
 * 构造返回给客户端的响应。
 *
 * 调用顺序固定（不可交换）：
 *   复制普通头 → Location 改写 → Set-Cookie 处理 → 头部清理 → 诊断/缓存策略
 *
 * 响应体始终是 `upstreamResponse.body` 原对象，不重建、不缓冲。
 *
 * 配置以 `policy` 切片传入，而不是整个 `Config`——
 * 这样本模块只依赖 4 个具名布尔/枚举，新增配置项不会波及这里。
 */
import {
  copyResponseHeaders,
  sanitizeResponseHeaders,
  applyResponseHeaderPolicy,
} from "../headers/response-headers.js";
import { rewriteLocationHeader } from "../rewrite/location.js";
import { applySetCookiePolicy } from "../rewrite/cookies.js";

/**
 * @param {object} params
 * @param {Response} params.upstreamResponse 上游响应
 * @param {URL} params.incomingUrl 客户端原始 URL
 * @param {string} params.publicHost 对外域名（小写）
 * @param {import("../types.js").Upstream} params.upstream 选中的上游配置块
 * @param {Set<string>} params.upstreamOrigins 上游身份集合（`host[:port]`）
 * @param {string} params.method 客户端请求方法（决定 Content-Length 策略）
 * @param {import("../types.js").ResponsePolicy} params.policy 响应侧配置切片
 * @returns {Response}
 */
export function buildClientResponse({
  upstreamResponse,
  incomingUrl,
  publicHost,
  upstream,
  upstreamOrigins,
  method,
  policy,
}) {
  /**
   * 复制上游响应头。
   *
   * Set-Cookie 需要单独处理，不能与其他响应头使用相同逻辑复制。
   */
  const headers = copyResponseHeaders(
    upstreamResponse.headers,
  );

  /**
   * 将上游重定向地址中的上游域名改写为公开域名。
   */
  if (policy.rewriteLocation) {
    rewriteLocationHeader({
      headers,
      incomingUrl,
      publicHost,
      upstream,
      upstreamOrigins,
    });
  }

  /**
   * 复制并处理所有 Set-Cookie 响应头。
   *
   * 关闭改写等价于 `mode: "keep"`——统一走同一函数，
   * 避免「关闭」成为一条独立且容易遗漏的代码路径。
   */
  applySetCookiePolicy({
    targetHeaders: headers,
    sourceHeaders: upstreamResponse.headers,
    publicHost,
    mode: policy.rewriteCookies ? policy.cookieDomainMode : "keep",
  });

  sanitizeResponseHeaders(headers, {
    method,
    status: upstreamResponse.status,
  });

  applyResponseHeaderPolicy({
    headers,
    upstream,
    addDiagnosticHeaders: policy.addDiagnosticHeaders,
    status: upstreamResponse.status,
  });

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers,
  });
}
