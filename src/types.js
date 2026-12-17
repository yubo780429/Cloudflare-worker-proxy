/**
 * 共享 JSDoc 类型定义。
 *
 * 本文件在运行时是一个空模块（`export {}`），只供 `tsc --noEmit` 读取。
 * 所有类型通过 `import("./types.js").Xxx` 被其他模块引用，因此不需要打包器做任何处理。
 *
 * 之所以集中定义而不是各模块内联：`Config` 的形状被 7 个模块消费，
 * 内联会让「新增一个配置项需要改几处」变成隐形问题。
 */

/**
 * 上游配置块。
 *
 * `port` 为空字符串表示使用协议默认端口（https→443 / http→80），
 * 不表示「无端口」——`URL` 会把空端口规范化为默认端口。
 *
 * @typedef {object} Upstream
 * @property {string} host       上游主机名或 IP（IPv6 不带方括号，由 authority 层补）
 * @property {string} port       上游端口；空串 = 协议默认端口
 * @property {string} protocol   `"https:"` 或 `"http:"`（带冒号，符合 URL.protocol）
 * @property {string} publicHost 该配置块服务的对外域名；空串 = 通配
 */

/**
 * `loadConfig` 的产物：一次请求生命周期内只读的配置快照。
 *
 * @typedef {object} Config
 * @property {string[]} allowedHosts       对外域名白名单（小写）
 * @property {Upstream[]} upstreams        上游配置块列表
 * @property {Set<string>} upstreamOrigins 上游身份集合（`host[:port]`，默认端口已规范化）
 * @property {boolean} rewriteLocation     是否改写 Location
 * @property {boolean} rewriteCookies      是否处理 Set-Cookie 的 Domain
 * @property {"strip" | "rewrite"} cookieDomainMode Set-Cookie Domain 处理模式
 * @property {boolean} rewriteRequestOrigin 是否改写 Origin / Referer
 * @property {boolean} addDiagnosticHeaders 是否附加诊断响应头
 * @property {number} upstreamTimeoutMs    等待上游响应头的超时（毫秒）
 * @property {boolean} enableHealthCheck   是否启用 /__proxy_health
 */

/**
 * 配置告警回调。由 `loadConfig` 注入，纯函数模块只调用不实现。
 *
 * @typedef {(field: string, value: unknown, reason: string) => void} ConfigWarn
 */

/**
 * Workers 的 `ExecutionContext` 最小子集。
 *
 * 该类型由 workerd 注入，不在 `lib.dom` 中，因此本地声明。
 * 只声明本工程实际可能用到的成员——需要时再补，避免与官方定义漂移。
 *
 * @typedef {object} ExecutionContext
 * @property {(promise: Promise<unknown>) => void} waitUntil
 * @property {() => void} passThroughOnException
 */

/**
 * 响应侧策略切片：只包含 `buildClientResponse` 及其下游需要的字段，
 * 避免整个 `Config` 在各层之间传递。
 *
 * @typedef {object} ResponsePolicy
 * @property {boolean} rewriteLocation
 * @property {boolean} rewriteCookies
 * @property {"strip" | "rewrite"} cookieDomainMode
 * @property {boolean} addDiagnosticHeaders
 */

export {};
