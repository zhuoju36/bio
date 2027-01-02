/**
 * `@building-in-one/bio-host` —— Cordis 适配层与宿主装配。
 *
 * 本包是平台与 Cordis 之间**唯一**的耦合点：
 *
 *  - `createHost()` 组装运行时与平台门面服务；
 *  - `ctx.bio` 暴露平台契约；
 *  - 平台事件表被合并进 Cordis 的事件系统。
 *
 * 插件**不应**直接依赖本包，而应依赖 `@building-in-one/bio-sdk`——
 * 见 [ADR-0002](../../docs/adr/0002-cordis-adapter-layer.md)。
 */
export * from './events.ts'
export * from './host.ts'
export * from './ifc-profiles.ts'
export * from './ids-validator.ts'
export * from './loader-adapter.ts'
export * from './manifest.ts'
export * from './services.ts'
export * from './settings-bridge.ts'
export * from './user-plugins.ts'
export * from './user-bundles.ts'

export type {
  IfcProfile,
  IfcProfileValidator,
  ValidationReport,
} from '@building-in-one/bio-core'
