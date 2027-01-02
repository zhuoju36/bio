/**
 * `@building-in-one/bio-struct-analysis` —— 结构域契约包（**文档层 + 分析层**）。
 *
 * 这是**结构域的契约包**，不是平台核心：
 * 平台核心（`@building-in-one/bio-core`）不认识结点、单元、约束是什么，
 * 那是结构专业的事（[ADR-0001](../../../docs/adr/0001-federated-discipline-models.md)）。
 *
 * 包名带 `analysis`，但按 [ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md)
 * 它承载**两层契约**：
 *
 * | 层 | 内容 | 谁产出 / 谁消费 |
 * |---|---|---|
 * | 文档层 | `ProjectDocument`：构件、截面、材料、支座、工况、组合、分组 | 模型插件产出；界面与校验器消费 |
 * | 分析层 | `AnalysisModel`：结点、单元、约束、荷载 | 派生产出；求解器消费 |
 *
 * 两层的边界见 [ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)：
 * **梁、墙、柱、洞口、层不得出现在分析层**，它们通过派生规则映射成单元。
 *
 * 三条核心机制：
 *
 *  - 模型与求解器都通过 `validate*` 在计算前拦下不自洽的输入（返回问题清单，不抛异常）；
 *  - 求解器把支持的单元类型登记进 `ElementTypeRegistry`，`StructSolverRegistry.pick()`
 *    按"能不能算"机器可判定地选一个，选不出就显式失败（不按登记顺序碰运气）；
 *  - 特化（多高层/桥梁/塔架…）通过 `StructSpecializationRegistry` 注册分组种类与指标，
 *    核心不定义任何具体组织轴（ADR-0017 §三、ADR-0033）。
 *
 * 另加一条**与特化正交**的机制：规范验算（`checks.ts`）。规范插件登记 `CheckSpec`，
 * 只按**指标 id** 声明需求，不 import 特化插件；核心不含任何条文
 * （[ADR-0018](../../../docs/adr/0018-norm-checks-as-plugins.md)）。
 *
 * 材料/截面库（`libraries.ts`）是另一类**数据插件**：库只提供条目，
 * "从库导入"由编排层执行、导入即快照
 * （[ADR-0019](../../../docs/adr/0019-material-and-section-libraries.md)）。
 */
export * from './model.ts'
export * from './releases.ts'
export * from './geometry.ts'
export * from './surface-quality.ts'
export * from './element-types.ts'
export * from './validate.ts'
export * from './solver.ts'
export * from './element-forces.ts'
export * from './element-span-loads.ts'
export * from './stress.ts'
export * from './solvers.ts'
export * from './document.ts'
// v9 → v10 文档迁移（ADR-0099 / ADR-0100）：所有打开入口的唯一迁移实现。
export { upgradeV9ToV10, migrateDocumentToCurrent } from './upgrade-v10.ts'
// SAP 式导荷网格导梁（U2F）纯文档转换规划（ADR-0098 §四.1）。
export * from './u2f-convert.ts'
export * from './combination-response-spectrum-rule.ts'
export * from './axis.ts'
export { documentV8FromCoordinates } from './construct-document-v8.ts'
export type {
  CoordinateMemberV8,
  DocumentV8CoordinateSource,
  V8ConstructionReport,
  V8ConstructionResult,
} from './construct-document-v8.ts'
export * from './case-graph.ts'
export * from './section-shapes.ts'
export * from './constitutive.ts'
export * from './fiber-section.ts'
export * from './moment-curvature.ts'
export * from './specialization.ts'
export * from './metrics.ts'
export * from './checks.ts'
export * from './combinations.ts'
export * from './result-combination.ts'
export * from './combination-availability.ts'
export * from './libraries.ts'
export * from './time-functions.ts'
export * from './mass-sources.ts'
export * from './joint-mass.ts'
export * from './response-spectra.ts'
export * from './validate-document.ts'
