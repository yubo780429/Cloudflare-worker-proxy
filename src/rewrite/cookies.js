/**
 * Set-Cookie 处理：逐条复制 / strip / rewrite Domain。
 *
 * 三条路径收敛为一个函数 + 一个 mode 参数：
 *   keep    → 原样逐条复制（PROXY_REWRITE_COOKIES=false）
 *   strip   → 移除 Domain 属性，成为 Host-only Cookie（默认，更安全）
 *   rewrite → 把 Domain 改写为对外域名（多子域共享登录态）
 *
 * 此前 keep 与另外两种分属两个函数，调用方用 if/else 分流，
 * 导致「新增一种模式要改两处」。
 *
 * 多条 Set-Cookie 必须保持为多个独立响应头，绝不能逗号合并
 * （Expires 属性本身含逗号，合并会破坏 Cookie）。
 */

/**
 * 读取所有 Set-Cookie 响应头。
 *
 * 三级回退覆盖三种运行时：
 *   - workerd（Workers）：`Headers.getAll` 是官方 API
 *   - Node / undici：`Headers.getSetCookie` 是标准 API
 *   - 极旧运行时：`get` 只能拿到合并后的单值
 *
 * 回退路径**不按逗号拆分**——Cookie 的 Expires 属性本身含逗号。
 *
 * @param {Headers} headers
 * @returns {string[]}
 */
export function getSetCookieValues(headers) {
  /** @type {Headers & { getAll?: (name: string) => string[] }} */
  const compatHeaders = headers;

  if (typeof compatHeaders.getAll === "function") {
    return compatHeaders.getAll("Set-Cookie");
  }

  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }

  const value = headers.get("Set-Cookie");

  return value ? [value] : [];
}

/**
 * 移除或改写单条 Cookie 的 Domain 属性。
 *
 * 正则只匹配 `;` 之后、`Domain=` 开头的片段——Cookie 名称不允许
 * 包含 `;` 与 `=`，因此属性区内的 `Domain` 一定是属性名。
 *
 * @param {string} cookie
 * @param {"strip" | "rewrite"} mode
 * @param {string} publicHost
 * @returns {string}
 */
function rewriteCookieDomain(cookie, mode, publicHost) {
  const replacement = mode === "rewrite" ? `; Domain=${publicHost}` : "";
  return cookie.replace(/;\s*Domain\s*=\s*[^;]*/gi, replacement);
}

/**
 * 按模式处理全部 Set-Cookie 响应头。
 *
 * 先 `delete` 再逐条 `append`：`copyResponseHeaders` 已跳过 Set-Cookie，
 * 这里的 delete 是幂等的防御——即使未来有人改变复制顺序，结果也正确。
 *
 * @param {object} params
 * @param {Headers} params.targetHeaders 返回给客户端的响应头（原地修改）
 * @param {Headers} params.sourceHeaders 上游响应头
 * @param {string} params.publicHost 对外域名
 * @param {"keep" | "strip" | "rewrite"} params.mode
 * @returns {void}
 */
export function applySetCookiePolicy({ targetHeaders, sourceHeaders, publicHost, mode }) {
  targetHeaders.delete("set-cookie");

  for (const cookie of getSetCookieValues(sourceHeaders)) {
    targetHeaders.append(
      "Set-Cookie",
      mode === "keep" ? cookie : rewriteCookieDomain(cookie, mode, publicHost),
    );
  }
}
