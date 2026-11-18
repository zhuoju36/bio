/**
 * `@building-one/host` —— Cordis 适配层与宿主装配。
 *
 * 本包是平台与 Cordis 之间**唯一**的耦合点：
 *
 *  - `createHost()` 组装运行时与平台门面服务；
 *  - `ctx.buildingOne` 暴露平台契约；
 *  - 平台事件表被合并进 Cordis 的事件系统。
 *
 * 插件**不应**直接依赖本包，而应依赖 `@building-one/sdk`——
 * 见 [ADR-0002](../../docs/adr/0002-cordis-adapter-layer.md)。
 */
export * from './events.ts'
export * from './host.ts'
export * from './manifest.ts'
export * from './services.ts'
