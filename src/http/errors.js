/**
 * 统一错误出口：错误响应构造。
 *
 * 日志脱敏（`redactUrl`）已下沉到 `observability/redact.js`——
 * 它被三处共用，寄居在这里会让 proxy 层横向依赖 HTTP 出口层。
 *
 * 错误码是运维契约：`X-Proxy-Error` 头与响应体保持一致，
 * 排障时按错误码定位比按状态码更精确（421/500/502/504 都可能
 * 由多个原因触发）。
 *
 *   421 host-not-allowed       入口 Host 不在白名单
 *   500 config-invalid         配置本身不合法（fail-closed）
 *   502 upstream-request-failed 上游不可达 / 选路失败 / 未预期异常
 *   504 upstream-timeout       等待上游响应头超时
 */

/**
 * 创建统一格式的错误响应。
 *
 * @param {number} status HTTP 状态码
 * @param {string} message 对外显示的信息
 * @param {string} errorCode 内部错误代码（机器可读）
 * @returns {Response}
 */
export function createErrorResponse(
  status,
  message,
  errorCode,
) {
  return new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Proxy-Error": errorCode,
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
