import { createDisposable } from '@zhuoju36/bio-core'
import type { Disposable } from '@zhuoju36/bio-core'

import type { AnalysisModel } from './model.ts'

/**
 * 单元类型描述。
 *
 * 由**求解器插件**登记：它声明"我能处理这种离散化单元"。
 */
export interface ElementTypeSpec {
  /** 类型标识，如 `frame3d`、`shell4`。 */
  readonly id: string
  /** 单元连接的结点个数。 */
  readonly nodeCount: number
  /** 局部均布荷载的分量个数（frame3d 为 6：3 力 + 3 力矩）。 */
  readonly loadComponents: number
  /**
   * 该类型**实际支持**的均布荷载分量下标——**必须显式声明**。
   *
   * 由声明方（求解器插件）给出，例如 femrs 的 `frame3d` 为 `[1, 2]`
   * （局部 y/z 两个横向分量）；空数组表示不支持任何分量。
   * 校验器只做机械判断：非零且不在表内的分量一律显式失败，绝不被静默忽略。
   *
   * 下标必须落在 `[0, loadComponents)` 内，否则校验报告
   * `element-load-component-declaration-invalid`。
   *
   * > **不设"缺省=全部支持"**：那等于给未声明的类型留一个静默放行的洞
   * > （任何非零分量都会被接受），与 AGENTS §7「不静默降级」冲突。
   */
  readonly supportedLoadComponents: readonly number[]
  /** 该类型必须具备的属性键；缺失则模型校验失败。 */
  readonly requiredProps?: readonly string[]
  readonly description?: string
}

/**
 * femrs 的 `shell4`（4 结点平壳）能力声明。
 *
 * ## 签名反推
 *
 * 内核入口是 `addShell4(id, nodes[4], e, nu, thickness, density)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到 `Shell4::new(id, nodes, e, nu, thickness)`
 * 与 `.with_density(density)`）。因此：
 *  - `nodeCount = 4`：四边形壳，结点按 1→2→3→4 沿周边顺序排列；
 *  - `requiredProps = ['E', 'nu', 'thickness']`：板弯曲刚度
 *    `D = E·t³/(12(1−ν²))` 与剪切模量 `G = E/(2(1+ν))` 都要求这三项必填
 *    （内核 `Shell4::new` 没有缺省 ν，与 `addFrame3D` 不同）；
 *  - `density` **故意不进 `requiredProps`**：它只影响自重，缺省时适配层给内核传 0
 *    （= 不产生自重）；"自重工况 + 材料缺 density"由派生层显式拒绝（见 `derive.ts`
 *    的 `assertSelfWeightMaterials`），不在类型声明里重复裁决。
 *
 * ## 为什么 `loadComponents` 是 0
 *
 * 内核**没有**壳单元的面荷载入口：`addShell4` 签名里没有 `q`，
 * `Shell4` 没有实现 `Element::equivalent_nodal_loads`（trait 缺省返回零向量），
 * wasm 侧只有结点集中力 `addLoad`。所以 shell4 没有可声明的"局部均布荷载分量"——
 * 声明成任何数字都会制造"面荷载已经接通"的假象。`loadComponents: 0` 配空支持表，
 * 让任何长度不对的 `ElementLoad` 在 IR 校验里被机械拒绝；派生层则更早地用
 * `surface-load-unsupported` 说明内核缺口（见 `derive.ts`）。
 */
export const SHELL4_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'shell4',
  nodeCount: 4,
  loadComponents: 0,
  supportedLoadComponents: [],
  requiredProps: ['E', 'nu', 'thickness'],
  description: '4 结点平壳（膜 Q4 + MITC4 板弯曲，每结点 6 自由度；内核无面荷载入口）',
}

/**
 * 单元类型注册表。
 *
 * **模型声明"我需要什么"，求解器声明"我支持什么"**，
 * 两者一比就知道这个模型能不能用那个求解器算。
 *
 * 求解器插件把支持的类型登记进来；
 * 模型（或调用方）用 {@link checkTypeSupport} 做匹配。
 */
export class ElementTypeRegistry {
  readonly #types = new Map<string, ElementTypeSpec>()

  /**
   * 登记一个单元类型。
   *
   * @throws 当同一 id 重复登记时抛出——两个不同的定义用同一个 id，
   *         求解时会被其中之一静默接管，结果不可预期。
   */
  register(spec: ElementTypeSpec): Disposable {
    if (this.#types.has(spec.id)) {
      throw new Error(`单元类型已登记: ${spec.id}`)
    }
    this.#types.set(spec.id, spec)
    return createDisposable(() => {
      this.#types.delete(spec.id)
    })
  }

  get(id: string): ElementTypeSpec | undefined {
    return this.#types.get(id)
  }

  has(id: string): boolean {
    return this.#types.has(id)
  }

  list(): readonly ElementTypeSpec[] {
    return [...this.#types.values()]
  }
}

/** 模型用到的单元类型（去重，保持首次出现顺序）。 */
export function collectRequiredTypes(model: AnalysisModel): readonly string[] {
  const seen = new Set<string>()
  for (const element of model.elements) {
    if (!seen.has(element.type)) seen.add(element.type)
  }
  return [...seen]
}

/** 单元类型支持性检查结果。 */
export interface TypeSupportReport {
  /** 模型所需的类型是否全部被支持。 */
  readonly ok: boolean
  /** 模型用到的全部单元类型。 */
  readonly required: readonly string[]
  /** 求解器不支持的类型。 */
  readonly missing: readonly string[]
}

/**
 * 检查求解器是否支持模型用到的全部单元类型。
 *
 * 这是"换求解器"这件事的**机器可判定**前提：
 * 换 femrs → YJK → 自研时，先跑这个检查，
 * 而不是建完模才发现算不了。
 *
 * 不匹配时**显式失败**，不做降级——悄悄按别的单元类型算出来的结果
 * 是静默错误，比报错危险得多。
 */
export function checkTypeSupport(
  model: AnalysisModel,
  supported: ElementTypeRegistry,
): TypeSupportReport {
  const required = collectRequiredTypes(model)
  const missing = required.filter((type) => !supported.has(type))
  return { ok: missing.length === 0, required, missing }
}
