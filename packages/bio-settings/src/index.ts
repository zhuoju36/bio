/**
 * `@building-in-one/bio-settings` —— 设置服务。
 *
 * 设置页从插件声明的 `Config` schema 派生（ADR-0013），
 * 三层合并：`schema default → profile 基线 → 用户层`。
 *
 * 写入**只改用户层**：设置页拿到的可能是（将来的）脱敏不完整视图，
 * 整节覆盖会静默吃掉看不到的字段。
 *
 * 本包不依赖 cordis / loader——来源与生效方式都由宿主注入，
 * 换运行时不用改这里。
 */
export * from './json.ts'
export * from './types.ts'
export { createFileStore } from './file-store.ts'
export { createMemoryStore, createSettingsService, mergeLayers, toJson } from './service.ts'
export type { CreateSettingsOptions } from './service.ts'
