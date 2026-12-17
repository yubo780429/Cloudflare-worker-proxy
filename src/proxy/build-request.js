/**
 * 构造由 Worker 发往上游的请求。
 *
 * 响应体保持 `request.body` 原样传递，不读取、不缓存、不重建。
 *
 * 头部策略与 Origin / Referer 改写分别下沉到 headers / rewrite 层，
 * 本模块只负责「组装 RequestInit」这一个动作。
 */
import { createForwardHeaders } from "../headers/request-headers.js";
import { applyOriginRefererRewrite } from "../rewrite/origin-referer.js";

/**
 * @param {object} params
 * @param {Request} params.request 客户端原始请求
 * @param {URL} params.incomingUrl 客户端原始 URL
 * @param {URL} params.upstreamUrl 改写后的上游 URL
 * @param {string} params.publicHost 对外域名（小写）
 * @param {import("../types.js").Upstream} params.upstream 选中的上游配置块
 * @param {boolean} params.rewriteRequestOrigin 是否改写 Origin / Referer
 * @returns {Request}
 */
export function buildUpstreamRequest({
  request,
  incomingUrl,
  upstreamUrl,
  publicHost,
  upstream,
  rewriteRequestOrigin,
}) {
  const headers = createForwardHeaders({ request, incomingUrl, publicHost });

  applyOriginRefererRewrite({
    headers,
    publicHost,
    upstream,
    enabled: rewriteRequestOrigin,
  });

  /**
   * 根据新的上游 URL 和原始 Request 构造转发请求。
   *
   * 注意（历史修复，勿回退）：Request 构造器只接受 (input, init) 两个参数。
   * 曾写成 `new Request(url, request, { headers })`——第三个参数被静默忽略，
   * 导致上面的头删除/重建/改写全部不生效，伪造的 X-Forwarded-* 原样到达上游。
   *
   * `duplex: "half"` 是流式请求体的必备项：
   *   - workerd 忽略该字段（无害）；
   *   - Node / undici 在 body 是 ReadableStream 时**强制要求**，
   *     缺失会抛 `RequestInit: duplex option is required when sending a body`。
   *     此前测试只覆盖 GET（body 为 null），因此这个跨运行时差异一直没暴露。
   *
   * @type {RequestInit & { duplex: "half" }}
   */
  const init = {
    method: request.method,
    headers,
    body: request.body,
    redirect: "manual",
    duplex: "half",
  };

  return new Request(upstreamUrl.toString(), init);
}
