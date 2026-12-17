/**
 * 配置错误。
 *
 * 与「非法值回落默认值」的降级策略互斥：**能安全降级的走告警 + 回落，
 * 不能安全降级的必须抛错**。
 *
 * 判定标准是「降级后是否可能把请求路由到错误的服务」——
 * 并行列表长度错位属于这一类：少一项意味着该位置端口回落默认，
 * 多一项意味着多余项被静默丢弃，两者都会让面板流量打到存储端口，
 * 且只留下一条容易被忽略的 warning。因此这里选择 fail-closed。
 *
 * 入口（worker.js）捕获本类型并返回 500 `config-invalid`，
 * 与「上游不可达」的 502 区分开，便于排障时快速定位是配置还是网络。
 */
export class ConfigError extends Error {
  /**
   * @param {string} field 出错的配置项名（环境变量名）
   * @param {string} reason 人类可读的原因
   */
  constructor(field, reason) {
    super(`${field}: ${reason}`);
    this.name = "ConfigError";
    this.field = field;
  }
}
