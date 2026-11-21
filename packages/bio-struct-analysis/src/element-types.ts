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
  /**
   * 局部均布荷载的分量个数（`frame3d` 为 6：3 力 + 3 力矩；`shell4` 为 3：
   * 局部 `[qx, qy, qz]`，单位 N/m²，见 {@link SHELL4_LOAD_COMPONENTS}）。
   */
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
 * femrs 的 `shell4` 局部均布荷载分量（N/m²）。
 *
 * 顺序与 `ElementLoad.components` 一致，分量个数即 `loadComponents`：
 *
 * ```text
 * 下标：   0     1     2
 * 名称：  qx    qy    qz
 * 单位： N/m²  N/m²  N/m²
 * ```
 *
 * 局部轴由内核 `Shell4::local_frame` 定：`e1` 沿 1-2 边、`e3` 为法向
 * （`n = normalize((p3−p1)×(p4−p2))`，节点 1→2→3→4 右手定则）、`e2 = e3×e1`。
 * 因此**下标 2 不是"梁的横向 qz"，而是壳的法向压力**；下标 0/1 是壳面内的牵引
 * （膜荷载），femrs 内核没有对应入口。
 *
 * 为什么复用 `ElementLoad.components` 而不是给 IR 加一个 `pressure` 字段：
 * `components` 的语义本来就是"该单元局部坐标下的均布荷载分量"，壳的局部 z 就是
 * 法向——契约已经能完整表达这件事。为一个求解器的标量属性扩 IR 结构，会逼所有
 * 单元类型都解释一个对自己无意义的 `pressure`（见 `derive.ts` 的面荷载分支）。
 */
export const SHELL4_LOAD_COMPONENTS = ['qx', 'qy', 'qz'] as const

/**
 * `shell4` 法向压力在 `ElementLoad.components` 中的下标（局部 z = 壳法向）。
 *
 * 派生层把面荷载折算到这个分量，适配层取它传给 `addShell4` 的 `pressure` 参数。
 * 两处共用同一个常量：否则"派生写 2、适配层读 3"这类漂移不会报错，只会静默丢荷载。
 */
export const SHELL4_PRESSURE_COMPONENT = 2

/**
 * femrs 的 `shell4`（4 结点平壳）能力声明。
 *
 * ## 签名反推
 *
 * 内核入口是 `addShell4(id, nodes[4], e, nu, thickness, density, pressure?)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到 `Shell4::new(id, nodes, e, nu, thickness)`
 * 与 `.with_density(density)` / `.with_pressure(q)`）。因此：
 *  - `nodeCount = 4`：四边形壳，结点按 1→2→3→4 沿周边顺序排列；
 *  - `requiredProps = ['E', 'nu', 'thickness']`：板弯曲刚度
 *    `D = E·t³/(12(1−ν²))` 与剪切模量 `G = E/(2(1+ν))` 都要求这三项必填
 *    （内核 `Shell4::new` 没有缺省 ν，与 `addFrame3D` 不同）；
 *  - `density` **故意不进 `requiredProps`**：它只影响自重，缺省时适配层给内核传 0
 *    （= 不产生自重）；"自重工况 + 材料缺 density"由派生层显式拒绝（见 `derive.ts`
 *    的 `assertSelfWeightMaterials`），不在类型声明里重复裁决。
 *
 * ## 面荷载：局部法向压力（下标 2）
 *
 * 内核自 femrs `1c7916e`（`Shell4::pressure` + wasm 尾部 `pressure` 参数）起支持
 * **沿单元法向的标量压力** `q`（N/m²，正 `q` 沿 +n）。一致节点力由内核 2×2 Gauss
 * 积分 `∫ N_i·q·n dA` 算出；矩形/平行四边形退化为 `q·A/4`。
 *
 * 所以 `loadComponents = SHELL4_LOAD_COMPONENTS.length = 3`（局部 `[qx,qy,qz]`），
 * 但只声明 `supportedLoadComponents = [2]`：只有局部 z（法向）有内核入口，
 * qx/qy 是面内牵引，需要膜荷载（未支持）。把 [0,1] 也声明进来会让面内荷载
 * "看起来接进来了"，实际内核根本不吃。
 *
 * 全局方向由**调用方投影**（内核只收标量）：`q = p_vec·n`。派生层对 `global-Z`
 * 用该壳四角点算 `n_z` 后取 `q = p_z·n_z`，对 `local-z` 直接取 `q = p`
 * （见 `derive.ts` 的 `appendSurfaceLoad`）。
 */
export const SHELL4_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'shell4',
  nodeCount: 4,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  supportedLoadComponents: [SHELL4_PRESSURE_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description: '4 结点平壳（膜 Q4 + MITC4 板弯曲，每结点 6 自由度；面荷载 = 局部法向压力 qz）',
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
