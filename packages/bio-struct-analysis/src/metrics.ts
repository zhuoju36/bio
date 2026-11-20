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

import { createDisposable } from '@zhuoju36/bio-core'
import type { Disposable } from '@zhuoju36/bio-core'

import type { ProjectDocument } from './document.ts'
import type { SolveResult } from './solver.ts'

/**
 * 指标归属的实体。
 *
 * 只有分组与构件：IR 的结点 id 是派生产物、随几何变化，
 * 不能作为工程层可引用的身份（ADR-0017 §七 的同一理由）。
 * 层间位移角挂分组，跨中挠度挂构件；塔顶位移这类用"塔顶分组"表达。
 */
export type MetricTarget =
  | { readonly kind: 'group'; readonly id: number }
  | { readonly kind: 'member'; readonly id: number }

/** 一条指标值。 */
export interface MetricValue {
  readonly target: MetricTarget
  readonly value: number
}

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
   */
  compute(doc: ProjectDocument, result: SolveResult): readonly MetricValue[]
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
