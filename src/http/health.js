/**
 * Worker 自身的健康检查响应。
 *
 * 默认响应只包含状态与时间戳；上游列表属于部署拓扑信息，
 * 仅在诊断模式开启时附带。
 *
 * 注意：本响应**不经过** `handle-request.js` 的代理链路，
 * 因此在 `handle-request.js` 里单独判断——但必须位于入口白名单
 * 检查之后，否则会成为未授权信息泄露面。
 */

/**
 * @param {object} params
 * @param {string} params.publicHost
 * @param {import("../types.js").Upstream[]} params.upstreams
 * @param {boolean} params.addDiagnosticHeaders
 * @returns {Response}
 */
export function createHealthResponse({ publicHost, upstreams, addDiagnosticHeaders }) {
  /** @type {{ status: string, service: string, publicHost: string, timestamp: string, upstreams?: import("../types.js").Upstream[] }} */
  const payload = {
    status: "ok",
    service: "cloudflare-worker-reverse-proxy",
    publicHost,
    timestamp: new Date().toISOString(),
  };

  if (addDiagnosticHeaders) {
    payload.upstreams = upstreams;
  }

  return Response.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
