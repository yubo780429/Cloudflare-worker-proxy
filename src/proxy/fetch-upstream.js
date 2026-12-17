/**
 * 上游 fetch 与 TTFB（首字节）超时控制。
 *
 * 超时只约束「等待上游响应头」，拿到响应头即 clearTimeout，
 * 绝不延伸到响应体读取阶段，因此不会中断 SSE / 大文件 / 长连接。
 *
 * 为保持底层模块「只返回结果、不决定流程」的约定，超时以
 * `{ timedOut: true }` 返回，由 handle-request.js 决定 504 响应；
 * 日志字段、状态码、错误码与原实现完全一致。
 *
 * `fetchImpl` 是注入点：生产环境走 `globalThis.fetch`，
 * 测试用桩函数替换，避免 monkey-patch 全局对象。
 */
import { redactUrl } from "../observability/redact.js";

/**
 * @typedef {{ response: Response, timedOut: false } | { response: null, timedOut: true }} FetchUpstreamResult
 */

/**
 * @param {object} params
 * @param {Request} params.upstreamRequest 发往上游的请求
 * @param {URL} params.upstreamUrl 上游 URL（仅用于日志）
 * @param {number} params.timeoutMs TTFB 超时（毫秒）
 * @param {typeof globalThis.fetch} [params.fetchImpl] fetch 实现（测试注入）
 * @returns {Promise<FetchUpstreamResult>}
 */
export async function fetchUpstream({
  upstreamRequest,
  upstreamUrl,
  timeoutMs,
  fetchImpl = globalThis.fetch,
}) {
  /**
   * 创建超时控制器。
   *
   * 只约束"等待上游响应头"的时间；响应体开始返回后即解除，
   * 不会中断流式传输（SSE / 大文件下载 / WebSocket 均不受影响）。
   */
  const abortController = new AbortController();

  const timeoutId = setTimeout(() => {
    abortController.abort("上游请求超时");
  }, timeoutMs);

  try {
    /**
     * 使用 manual 模式禁止自动跟随重定向。
     *
     * 这样 Worker 才能取得上游的 Location 响应头，并将其中的
     * 上游域名改写回对外域名。
     */
    const upstreamResponse = await fetchImpl(upstreamRequest, {
      redirect: "manual",
      signal: abortController.signal,
    });

    return { response: upstreamResponse, timedOut: false };
  } catch (error) {
    /**
     * 两种判定都保留：
     *   - 标准运行时抛 `AbortError`；
     *   - 部分运行时 abort 原因非标准（如工作线程），退化为看 signal 状态。
     */
    const isAbort =
      (error instanceof Error && error.name === "AbortError") ||
      abortController.signal.aborted;

    if (isAbort) {
      console.error(
        JSON.stringify({
          event: "upstream_timeout",
          upstreamUrl: redactUrl(upstreamUrl.toString()),
          timeoutMs,
        }),
      );

      return { response: null, timedOut: true };
    }

    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}
