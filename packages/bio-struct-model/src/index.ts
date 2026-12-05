/**
 * `@building-in-one/bio-struct-model` —— 结构专业模型（L2）。
 *
 * 持有**工程模型**（构件）并派生**分析模型 IR**。
 * 两者是两个层次，永不合并（[ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)）。
 *
 * 纵向依赖图与撤销栈用核心的通用机制
 * （[ADR-0006](../../../docs/adr/0006-vertical-recompute-horizontal-reconciliation.md)）：
 * 机制归核心，"什么依赖什么""命令是什么"归本包。
 */
export * from './model.ts'
export { normalizeDocumentV8 } from './document-build.ts'
export * from './entity-ids.ts'
export * from './section.ts'
export * from './section-props.ts'
export * from './derive.ts'
export * from './surface-quality.ts'
export * from './store.ts'
export * from './generate-frame.ts'
