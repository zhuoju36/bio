/**
 * `@building-in-one/bio-site-context` —— 场地上下文（SiteContext）的纯契约库。
 *
 * 从 `bio-plugin-site` 下沉（ADR-0108 M0）：校验、序列化、真北 / 地形 / 遮挡
 * 数据与文档级读写不依赖 DOM、three 或建筑方案界面。建筑场地插件与光伏
 * 基础包共用这一份实现，`site.context.v1` 的外部契约不变。
 */
export * from './site-context.js'
