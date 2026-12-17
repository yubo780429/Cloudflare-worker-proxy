/**
 * 返回给客户端的响应头策略。
 *
 * 三个函数按固定顺序由 `build-response.js` 组装：
 *   copyResponseHeaders → sanitizeResponseHeaders → applyResponseHeaderPolicy
 *
 * 顺序不可交换：清理必须在诊断头写入之前（否则诊断头会被删），
 * 缓存策略必须在状态码已知之后。
 */

/**
 * 逐跳（hop-by-hop）响应头黑名单。
 *
 * 这些响应头只属于单条 TCP 连接，不属于端到端内容，
 * 不应转发给客户端。
 */
export const HOP_BY_HOP_RESPONSE_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

/**
 * 复制普通响应头，但跳过 Set-Cookie。
 *
 * 多个 Set-Cookie 必须保持为多个独立响应头，不能使用逗号合并，
 * 因此由 `rewrite/cookies.js` 单独处理。
 *
 * @param {Headers} sourceHeaders
 * @returns {Headers}
 */
export function copyResponseHeaders(sourceHeaders) {
  const targetHeaders = new Headers();

  for (const [name, value] of sourceHeaders.entries()) {
    if (name.toLowerCase() !== "set-cookie") {
      targetHeaders.append(name, value);
    }
  }

  return targetHeaders;
}

/**
 * 该响应是否允许保留 Content-Length。
 *
 * RFC 9110 §8.6：
 *   - HEAD：响应没有正文，Content-Length 是客户端唯一能拿到的体积信息；
 *   - 304：Content-Length 表示「若返回 200 时的代表体长度」，允许保留；
 *   - 204 与其余状态码：必须删除（由流式响应自行决定分块）。
 *
 * 此前无条件删除，导致 `curl -I` 拿不到资源体积。
 *
 * @param {string} method
 * @param {number} status
 * @returns {boolean}
 */
function mayCarryContentLength(method, status) {
  if (status === 304) {
    return true;
  }
  return method === "HEAD";
}

/**
 * 清理不应透传给客户端的上游响应头。
 *
 * @param {Headers} headers 原地修改
 * @param {{ method: string, status: number }} context
 * @returns {void}
 */
export function sanitizeResponseHeaders(headers, { method, status }) {
  /**
   * 删除部分上游平台诊断信息。
   *
   * 这些响应头不是反向代理正常运行所必需的。
   */
  headers.delete("x-vercel-id");
  headers.delete("x-vercel-cache");

  /**
   * 删除上游返回的 Alt-Svc 响应头。（重要）
   *
   * Alt-Svc 中的主机名属于上游。如果原样透传，浏览器会按该头
   * 尝试直连上游建立 HTTP/3 连接，造成上游域名泄露，极端情况
   * 下（上游不校验 Host）会静默绕过本代理。
   */
  headers.delete("alt-svc");

  /**
   * 删除逐跳（hop-by-hop）响应头。
   *
   * 这些头只属于单条连接，不属于端到端内容。虽然 Workers 运行时
   * 通常会自行剥离它们，但不应依赖该隐式行为。
   *
   * 注意：WebSocket 的 101 响应不会走到这里（提前直通返回），
   * 因此这里的删除不影响 Upgrade 头的握手语义。
   */
  for (const name of HOP_BY_HOP_RESPONSE_HEADERS) {
    headers.delete(name);
  }

  /**
   * 删除可能已经失效的 Content-Length。
   *
   * Worker 返回流式响应时会自行处理响应长度。如果以后增加正文
   * 替换功能，保留旧 Content-Length 可能造成响应截断。
   *
   * 注意：206 响应的 Content-Range 会保留，断点续传不受影响。
   */
  if (!mayCarryContentLength(method, status)) {
    headers.delete("content-length");
  }
}

/**
 * 诊断头开关与错误响应缓存策略。
 *
 * @param {object} params
 * @param {Headers} params.headers 原地修改
 * @param {import("../types.js").Upstream} params.upstream
 * @param {boolean} params.addDiagnosticHeaders
 * @param {number} params.status
 * @returns {void}
 */
export function applyResponseHeaderPolicy({ headers, upstream, addDiagnosticHeaders, status }) {
  /**
   * 可选的诊断响应头。
   *
   * 默认关闭。开启后会暴露上游域名，仅排查问题时使用。
   */
  if (addDiagnosticHeaders) {
    headers.set(
      "X-Reverse-Proxy",
      "cloudflare-worker",
    );

    headers.set(
      "X-Reverse-Proxy-Upstream",
      upstream.host + (upstream.port ? `:${upstream.port}` : ""),
    );
  }

  /**
   * 错误响应和动态请求不进行浏览器缓存。
   *
   * 正常静态资源是否缓存，继续遵循上游返回的 Cache-Control。
   */
  if (status >= 400) {
    headers.set("Cache-Control", "no-store");
  }
}
