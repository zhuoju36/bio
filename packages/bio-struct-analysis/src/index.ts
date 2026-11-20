/**
 * `@zhuoju36/bio-struct-analysis` —— 结构域分析模型 IR 契约。
 *
 * 这是**结构域的契约包**，不是平台核心：
 * 平台核心（`@zhuoju36/bio-core`）不认识结点、单元、约束是什么，
 * 那是结构专业的事（[ADR-0001](../../../docs/adr/0001-federated-discipline-models.md)）。
 *
 * 用途：
 *
 *  - **模型插件**产出 `AnalysisModel`，交给求解器；
 *  - **求解器插件**把支持的单元类型登记进 `ElementTypeRegistry`，
 *    消费 `AnalysisModel`；
 *  - 两侧都用 `validateAnalysisModel` 在求解前拦下不自洽的模型。
 *
 * ⚠️ 本包**只**含求解语义。梁、墙、柱、洞口、轴网、层**不得**出现在这里——
 * 那些属于工程模型（L2），通过派生规则映射过来
 * （[ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)）。
 */
export * from './model.ts'
export * from './element-types.ts'
export * from './validate.ts'
export * from './solver.ts'
export * from './document.ts'
export * from './specialization.ts'
export * from './metrics.ts'
export * from './validate-document.ts'
