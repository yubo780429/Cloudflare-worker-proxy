/**
 * Cloudflare Worker 反向代理 —— ES Module 入口。
 *
 * 本文件只做三件事：加载配置、调用应用层编排、兜底顶层异常。
 *
 * 具体职责见 src/：
 *   app/          请求生命周期编排
 *   config/       默认配置 / 解析 / 校验 / 配置错误
 *   routing/      上游选择
 *   proxy/        请求构造 / 上游 fetch + TTFB / 响应构造
 *   headers/      请求头与响应头策略
 *   rewrite/      Location / Set-Cookie / Origin-Referer 改写
 *   url/          authority 归一化与重映射（Location 与 Origin 共用）
 *   http/         统一错误响应与健康检查
 *   observability/日志脱敏
 *
 * 功能说明、配置表与验证结论见 README.md。
 * wrangler.toml 的 main 仍指向本文件，无需改动部署配置。
 */
import { loadConfig } from "./src/config/load-config.js";
import { ConfigError } from "./src/config/errors.js";
import { handleRequest } from "./src/app/handle-request.js";
import { createErrorResponse } from "./src/http/errors.js";
import { redactUrl } from "./src/observability/redact.js";

export default {
  /**
   * Cloudflare Worker 的请求入口。
   *
   * `loadConfig` 必须在 try 内部：配置错误是 fail-closed 的
   * 主动抛错（见 config/errors.js），若在 try 外抛出会变成
   * 未捕获异常（1101 错误页），丢失可检索的错误码。
   *
   * @param {Request} request 客户端传入的请求
   * @param {Record<string, unknown>} env Worker 环境变量和绑定
   * @param {import("./src/types.js").ExecutionContext} ctx Worker 执行上下文
   * @returns {Promise<Response>}
   */
  async fetch(request, env, ctx) {
    try {
      const config = loadConfig(env);

      return await handleRequest(request, config);
    } catch (error) {
      /**
       * 配置错误与运行期错误分开：配置错误是「部署配置本身不合法」，
       * 上游错误是「网络/上游不可达」，排障路径完全不同。
       */
      if (error instanceof ConfigError) {
        console.error(
          JSON.stringify({
            event: "config_invalid",
            method: request.method,
            url: redactUrl(request.url),
            field: error.field,
            error: String(error.message),
          }),
        );

        return createErrorResponse(
          500,
          "Internal Server Error",
          "config-invalid",
        );
      }

      /**
       * 结构化日志，便于在 Workers Logs / Logpush 中检索。
       * URL 只记录 origin + 路径，查询串一律剔除——
       * 查询串可能携带 token（如 ?token=[redacted] 的 ?dns=...），
       * 明文进日志属于凭证泄露。
       */
      console.error(
        JSON.stringify({
          event: "proxy_unhandled_error",
          method: request.method,
          url: redactUrl(request.url),
          error: String(error && error instanceof Error && error.stack ? error.stack : error),
        }),
      );

      return createErrorResponse(
        502,
        "Bad Gateway",
        "upstream-request-failed",
      );
    }
  },
};
