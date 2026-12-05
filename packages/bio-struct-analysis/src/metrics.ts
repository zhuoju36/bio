/**
 * 指标提供者契约 —— 跨插件依赖用「指标 id」，不用代码依赖。
 *
 * 层间位移角只有多高层特化算得出，而规范验算插件需要它。若规范插件直接 import
 * 特化插件，插件数会变成 N×M；把依赖声明成**数据**（指标 id）之后是 N+M
 * （[ADR-0018](../../../docs/adr/0018-norm-checks-as-plugins.md) §四）。
 *
 * 编排层在跑验算前做一次机器可判定的匹配：
 *  - 提供者存在 → 正常验算；
 *  - 提供者缺失 → 该项验算标记为**跳过**并写明缺哪个指标，**不静默通过**。
 * 把"没算"显示成"通过"是这类软件最危险的一类错误。
 */

import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable } from '@building-in-one/bio-core'

import type { ProjectDocumentV8 } from './document.ts'
import type { AnalysisModel } from './model.ts'
import type { SolveResult } from './solver.ts'

/**
 * 指标归属的实体。
 *
 * **只表达"算的是什么"，不表达"在什么条件下算的"。** 只有分组与构件：
 * IR 的结点 id 是派生产物、随几何变化，不能作为工程层可引用的身份
 * （ADR-0017 §七 的同一理由）。层间位移角挂分组，跨中挠度挂构件；
 * 塔顶位移这类用"塔顶分组"表达。
 *
 * 工况**不在这里**：工况是观测条件，不是实体身份。若把 `caseName` 塞进
 * target，"3 层在风载下"与"3 层在地震下"就会变成两个不同的楼层 target——
 * 同一层被拆成两个实体，界面上按分组聚合、按 target 去重全都会错位。
 * 工况维度在 {@link MetricValue.caseName} 上。
 */
export interface MetricTarget {
  readonly kind: 'group' | 'member'
  readonly id: number
}

/**
 * 一个**有值**的指标。
 *
 * 用可辨识联合（`kind: 'value'`）而不是 `value?: number`，原因见 {@link MetricResult}。
 */
export interface MetricValue {
  readonly kind: 'value'
  readonly target: MetricTarget
  /**
   * 观测工况名；与 {@link SolveResult.cases} 的**键**同名同义（workbench 的
   * `AnalysisRun.caseName` 也用同一套名字）。
   *
   * 按 ADR-0017 的中立项，结果里将来要同时带 `caseId` 与 `caseName` 快照；
   * 当前 IR 仍按 name 索引，所以凡生成多条的地方一律用 `result.cases` 的键，
   * 不自己造名字。
   *
   * **与工况无关的指标不填这个字段**（如楼层构件数），不是填空串：
   * "没有工况维度"与"工况名恰好是空串"是两件事。
   *
   * 一致性要求：`caseName` 必须原样取自 `result.cases` 的键，不得翻译、改名或
   * 只保留第一个。否则验算插件按工况名 join 时会对不上，而它拿不到求解器原文。
   */
  readonly caseName?: string
  readonly value: number
}

/**
 * 一个**算不出来**的指标。
 *
 * 必须显式给出，**不许省略**：`readonly MetricResult[]` 里少一条与"这个指标不适用"
 * 在数据上无法区分，而规范验算会把"缺一条"当成"该层不存在"——这正好是
 * ADR-0018 §四说的"把没算显示成通过"那类最危险的静默错误。
 * 省略只在调用方明确知道自己在筛的时候才允许；契约层一律标 `skipped`。
 */
export interface MetricSkip {
  readonly kind: 'skipped'
  readonly target: MetricTarget
  /** 观测工况名；语义与一致性要求同 {@link MetricValue.caseName}。 */
  readonly caseName?: string
  /** 为什么算不出来，给用户看的可操作说明（如"该层顶部没有结点"）。 */
  readonly reason: string
}

/**
 * 一条指标结果的两种形态。
 *
 * **可辨识联合，不是 `value?: number; skipped?: string`。** 后者允许"两个都有"
 * 与"两个都没有"两种非法状态，而本仓从 `Load` 到 `SupportTarget` 一路都是
 * 可辨识联合，不在这里破例。
 *
 * 名字刻意区分：`MetricValue` 只是"有值的那一种"，类型名不要退化成
 * "结果数组的元素"——否则将来给 skip 加字段时，所有写 `MetricValue[]`
 * 的调用方都要跟着改。
 */
export type MetricResult = MetricValue | MetricSkip

/**
 * 一个指标提供者。
 *
 * 由特化插件登记：它声明"我能算这个体系指标"。
 * 规范插件只声明"我需要这个 id"，不 import 具体特化。
 */
export interface MetricSpec {
  /** 指标标识，点分层（如 `storey.drift-ratio`），跨插件全局唯一。 */
  readonly id: string
  /** 界面与计算书里显示的名字，如 `层间位移角`。 */
  readonly label: string
  /**
   * 计算指标值。
   *
   * `result` 与某一次求解绑定（其 provenance 带 `inputHash`），
   * 因此指标值天然继承"结果过期即失效"的语义。
   * 实现必须是**只读**的：不得改文档、不得改结果。
   *
   * **`model` 是必需的，不是便利参数。** `result.cases[c].displacements` 是
   * **按自由度下标排列的扁平数组**（长度 = 结点数 × `model.dofs`，结点顺序即
   * `model.nodes` 的顺序），它本身既没有结点坐标、也没有楼层信息。要回答
   * "3 层的层间位移角是多少"，只能拿同时期的 IR：用 `model.nodes[].coords`
   * 把下标映射回结点、再用文档里的楼层属性归层。少了 `model`，
   * 层间位移角这类指标在**契约层面就无法实现**，只能由指标实现偷偷去重新派生
   * 一份 IR——那会让指标值与 `result` 绑定的 `inputHash` 不是同一份输入，
   * 过期判定随之失效。
   *
   * `model` 必须与 `result` 对应同一次求解的输入（调用方负责）；实现不得修改它。
   */
  compute(
    doc: ProjectDocumentV8,
    model: AnalysisModel,
    result: SolveResult,
  ): readonly MetricResult[]
}

/**
 * 指标注册表。
 *
 * 与 `ElementTypeRegistry` 同构：提供者登记能力，需求方拿 id 做匹配。
 * 缺提供者时**不抛错、不静默通过**，由调用方按 `checkMetricAvailability`
 * 的结果标 `skipped` 并说明缺什么。
 */
export class MetricRegistry {
  readonly #specs = new Map<string, MetricSpec>()

  /**
   * 登记一个指标提供者。
   *
   * @throws 当同一 id 已被登记时抛出：两个实现用同一个 id，
   *         验算会拿到哪一个取决于加载顺序，结论将不可复现。
   */
  register(spec: MetricSpec): Disposable {
    if (this.#specs.has(spec.id)) {
      throw new Error(`指标已登记: ${spec.id}`)
    }
    this.#specs.set(spec.id, spec)
    return createDisposable(() => {
      this.#specs.delete(spec.id)
    })
  }

  get(id: string): MetricSpec | undefined {
    return this.#specs.get(id)
  }

  has(id: string): boolean {
    return this.#specs.has(id)
  }

  list(): readonly MetricSpec[] {
    return [...this.#specs.values()]
  }
}

/** 指标需求与提供者的匹配结果。 */
export interface MetricAvailability {
  /** 需求是否全部有提供者。 */
  readonly ok: boolean
  /** 去重后的需求 id（保持首次出现顺序）。 */
  readonly required: readonly string[]
  /** 找不到提供者的需求 id。 */
  readonly missing: readonly string[]
}

/**
 * 检查一组指标需求是否都有提供者。
 *
 * 这是"这条验算能不能算"的机器可判定前提：`missing` 里的每个 id
 * 都应变成一条 `skipped` + `missing-metric` 的验算结论，
 * 而不是被当作通过或直接抛异常。
 *
 * 需求列表先去重：同一验算重复声明同一个指标是数据笔误，
 * 不该在缺失清单里出现两遍。
 */
export function checkMetricAvailability(
  requiredMetrics: readonly string[],
  metrics: MetricRegistry,
): MetricAvailability {
  const required: string[] = []
  const missing: string[] = []
  const seen = new Set<string>()
  for (const id of requiredMetrics) {
    if (seen.has(id)) continue
    seen.add(id)
    required.push(id)
    if (!metrics.has(id)) missing.push(id)
  }
  return { ok: missing.length === 0, required, missing }
}
