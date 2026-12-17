/**
 * 日志脱敏。
 *
 * 独立成模块的原因：`redactUrl` 是横切关注点，被入口（worker.js）、
 * 上游 fetch（proxy/fetch-upstream.js）与 Location 改写（rewrite/location.js）
 * 三处共用。此前它寄居在 `http/errors.js`，导致 proxy 层为了让日志脱敏
 * 而横向依赖 HTTP 出口层——依赖图上多出一条不该存在的边。
 */

/**
 * URL 脱敏：仅保留 origin + 路径，剔除查询串与哈希。
 *
 * 查询串可能携带 token、OAuth code、会话 ID 等凭证，
 * 不应明文写入 Workers Logs / Logpush。
 *
 * 对无法解析的输入返回固定占位符而不是原值——
 * 解析失败恰恰是最需要脱敏的场景（例如 `Location: http://[`）。
 *
 * @param {string} url
 * @returns {string}
 */
export function redactUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "<unparseable-url>";
  }
}
