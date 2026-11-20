import {
  ElementTypeRegistry,
  checkTypeSupport,
  hashAnalysisModel,
  validateAnalysisModel,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisElement,
  AnalysisModel,
  CaseResult,
  Provenance,
  SolveOptions,
  SolveResult,
  StructSolverService,
} from '@zhuoju36/bio-struct-analysis'

import { dot, projectPrincipalMoments, rectanglePrincipalMoments } from '@zhuoju36/bio-struct-model'
import type { PrincipalMoments, Vector3 } from '@zhuoju36/bio-struct-model'

import type { FemrsModel, FemrsModule } from './module.ts'

/** 适配层选项。 */
export interface FemrsSolverOptions {
  /** 加载 femrs WASM 模块。模块形态随构建目标而异，故由调用方注入。 */
  readonly load: () => FemrsModule | Promise<FemrsModule>
  /** 派生规则指纹，写进溯源信息。 */
  readonly derivationFingerprint?: string
  /** 引用的规范版本。 */
  readonly standards?: readonly string[]
  /**
   * 重力加速度（m/s²），默认 9.80665。
   *
   * IR 的 `LoadCase.gravity` 是**自重系数**（1.0 = 按材料容重施加），
   * 适配层把它乘以本值再传给内核的 `solveStaticWithGravity`（内核要的是加速度，
   * 不是系数）。材料缺 `density` 时内核仍按 0 算——那条由派生层显式拒绝。
   */
  readonly gravity?: number
  /** 求解器代码哈希（随版本变化）。 */
  readonly codeHash?: string
}

/** femrs 支持的单元类型。 */
export const FEMRS_SUPPORTED_TYPES = ['frame3d'] as const

/** 默认重力加速度（m/s²）；`LoadCase.gravity` 是系数，必须乘上它才是内核要的量。 */
const DEFAULT_GRAVITY_ACCELERATION = 9.80665

/**
 * femrs 求解器适配。
 *
 * 它做三件事：
 *  1. **校验**：单元类型支持性 + 模型自洽性，不通过就**显式失败**；
 *  2. **换算**：分析模型 IR → femrs 的调用序列，
 *     包括把截面的主惯性矩**投影**到 femrs 的局部轴上；
 *  3. **求解**：逐工况求解，线性静力下按叠加原理得到组合结果。
 */
export class FemrsSolver implements StructSolverService {
  readonly solverId = 'femrs'
  readonly supportedTypes: readonly string[] = FEMRS_SUPPORTED_TYPES

  readonly #types = new ElementTypeRegistry()
  readonly #options: FemrsSolverOptions
  #module: FemrsModule | undefined
  #version = 'unknown'

  /** 求解器版本，加载模块后才有确定值。 */
  get solverVersion(): string {
    return this.#version
  }

  constructor(options: FemrsSolverOptions) {
    this.#options = options
    this.#types.register({
      id: 'frame3d',
      nodeCount: 2,
      loadComponents: 6,
      // 内核只有 udlY / udlZ 两个横向入口；qx 与 mx/my/mz 未接通。
      // 这是**声明方**的能力声明，校验器只做机械判断（见 ElementTypeSpec）。
      supportedLoadComponents: [1, 2],
      // ⚠️ 这里**故意不声明 `b`/`h`**：截面特性有两条互斥来源（显式
      // `A/Iu/Iv/J` 或矩形尺寸 `b/h`），而 `requiredProps` 是**扁平字符串数组**，
      // 只能表达"这些键都必须有"，表达不了"二选一"。把它扩成组合语义要为
      // 一个适配层的实现细节修改 `ElementTypeSpec` 契约（还要牵动 IR 校验器），
      // 而"二选一 + 两条都不成立就失败"本来就是这个适配层对属性的解释权
      // （`#sectionProperties`）。所以契约只声明**两条路径都一定需要**的键：
      // 材料模量 E（算刚度）与截面主轴方向 bDir/hDir（定局部轴方向，
      // 与特性来源无关）。缺 b/h 且缺 A/Iu/Iv/J 的情形由适配层显式拒绝。
      requiredProps: ['E', 'bDir', 'hDir'],
      description: '空间刚架单元（2 节点，每节点 6 自由度）',
    })
  }

  async solve(model: AnalysisModel, options: SolveOptions = {}): Promise<SolveResult> {
    // ── 0. 先算输入哈希 ──────────────────────────────────────
    // 放在加载内核之前：IR 里若混入 Map/Date/类实例等无法规范化的东西，
    // 这里立刻失败，而不是算完一遍、拼 provenance 时才发现。
    // 同时避免大模型白算一遍——哈希只算一次，随后直接复用。
    const inputHash = hashAnalysisModel(model)

    const module = await this.#load()
    this.#version = module.version()

    // ── 1. 校验：单元类型支持性 ────────────────────────────────
    const support = checkTypeSupport(model, this.#types)
    if (!support.ok) {
      throw new Error(
        `femrs 不支持这些单元类型: ${support.missing.join(', ')}。` +
          `femrs 当前只提供 ${FEMRS_SUPPORTED_TYPES.join(', ')}。`,
      )
    }

    // ── 2. 校验：模型自洽性 ──────────────────────────────────
    const validation = validateAnalysisModel(model, this.#types)
    if (!validation.ok) {
      const detail = validation.issues.map((i) => `${i.code}: ${i.message}`).join('; ')
      throw new Error(`分析模型不自洽，拒绝求解：${detail}`)
    }

    // ── 2b. 求解器能力：弹簧支座 ─────────────────────────────
    // femrs 只有 `fixNode`（把自由度固定住），没有弹簧单元/刚度入口。
    // 非零 springs 会被静默忽略，结果与"没有弹簧"完全一样——必须显式失败。
    this.#assertNoSpringRestraints(model)

    const caseNames = this.#caseNames(model, options)
    // null 原型：工况名来自文档字符串，`__proto__` 这类键用普通对象赋值会改原型，
    // 让工况从 `Object.keys` / 组合查找里静默消失。结果对象只当字典用，不需要原型。
    const cases: Record<string, CaseResult> = Object.create(null) as Record<string, CaseResult>

    // ── 3. 逐工况求解 ────────────────────────────────────────
    for (const name of caseNames) {
      const loadCase = model.loadCases?.find((c) => c.name === name)
      if (!loadCase) continue
      cases[name] = this.#solveCase(module, model, loadCase)
    }

    // ── 4. 组合：线性叠加 ────────────────────────────────────
    for (const combination of model.combinations ?? []) {
      const combined = this.#superpose(cases, combination.factors)
      if (combined) cases[combination.name] = combined
    }

    const provenance: Provenance = {
      solverId: this.solverId,
      solverVersion: this.solverVersion,
      kernelVersion: this.solverVersion,
      inputHash,
      elementTypes: support.required,
      timestamp: new Date().toISOString(),
      ...(this.#options.derivationFingerprint !== undefined
        ? { derivationFingerprint: this.#options.derivationFingerprint }
        : {}),
      ...(this.#options.standards !== undefined ? { standards: this.#options.standards } : {}),
      ...(this.#options.codeHash !== undefined ? { codeHash: this.#options.codeHash } : {}),
    }

    return { cases, provenance }
  }

  /** 本次要解的工况名。 */
  #caseNames(model: AnalysisModel, options: SolveOptions): readonly string[] {
    const all = (model.loadCases ?? []).map((c) => c.name)
    if (options.caseName !== undefined) {
      if (!all.includes(options.caseName)) {
        throw new Error(`模型中没有工况 ${options.caseName}`)
      }
      return [options.caseName]
    }
    return all
  }

  /** 求解单个工况。 */
  #solveCase(
    module: FemrsModule,
    model: AnalysisModel,
    loadCase: NonNullable<AnalysisModel['loadCases']>[number],
  ): CaseResult {
    const femrsModel = new module.FemModel(model.dofs)
    // 均布荷载只能随单元一次性传入（见 #buildGeometry 的说明），
    // 因此建几何时必须知道本工况的单元荷载。
    this.#buildGeometry(femrsModel, model, loadCase)
    this.#applyRestraints(femrsModel, model)
    this.#applyLoads(femrsModel, loadCase)

    const gravityFactor = loadCase.gravity ?? 0
    // IR 的 gravity 是**系数**（1.0 = 按容重施加）；内核要的是重力加速度。
    // 不乘 g 会让 gravity: 1.0 只施加 1 m/s² 的自重（偏小约 9.8 倍）且不报错。
    const gravityAcceleration = gravityFactor * (this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION)
    const result =
      gravityFactor !== 0
        ? femrsModel.solveStaticWithGravity(gravityAcceleration)
        : femrsModel.solveStatic()

    return {
      displacements: result.displacements,
      reactions: result.reactions,
      mass: result.mass,
    } as CaseResult
  }

  /**
   * 建模：结点与单元。
   *
   * ⚠️ **单元均布荷载只能在这一步传入**：femrs 的 `addFrame3D` 是唯一接收
   * `udlY/udlZ` 的入口（`femrs/crates/fem-wasm/src/lib.rs:280-320`），
   * 单元加入模型后没有第二处可以补加。因此每个单元仍然**只调用一次**
   * `addFrame3D`，把 udl 与释放作为这一次调用的参数带上。
   */
  #buildGeometry(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: NonNullable<AnalysisModel['loadCases']>[number],
  ): void {
    const coords = new Map<number, Vector3>()
    for (const node of model.nodes) {
      const c: Vector3 = [node.coords[0], node.coords[1], node.coords[2]]
      coords.set(node.id, c)
      femrsModel.addNode(node.id, c[0], c[1], c[2])
    }

    const udls = elementUdlByElement(loadCase)

    for (const element of model.elements) {
      if (element.type === 'frame3d') {
        const [n1, n2] = element.nodes as [number, number]
        const p1 = coords.get(n1)
        const p2 = coords.get(n2)
        if (!p1 || !p2) {
          throw new Error(`单元 ${element.id} 的结点坐标缺失`)
        }
        const properties = this.#sectionProperties(element, p1, p2)
        const { hinge1, hinge2 } = releaseFlags(element)
        const udl = udls.get(element.id)
        const density = this.#density(element)
        femrsModel.addFrame3D(
          element.id,
          n1,
          n2,
          properties.E,
          properties.A,
          properties.Iy,
          properties.Iz,
          properties.J,
          hinge1,
          hinge2,
          udl?.udlY,
          udl?.udlZ,
          density,
        )
        continue
      }
      throw new Error(`femrs 适配层不支持单元类型 ${element.type}（单元 ${element.id}）`)
    }
  }

  /**
   * 把单元的截面属性换算成 femrs 需要的 (E, A, Iy, Iz, J)。
   *
   * ⭐ **关键一步**：femrs 的 `iy`/`iz` 是相对它自己的**局部轴**的，
   * 而截面数据给出的是**主惯性矩**（相对截面自身的 u、v 主轴）。
   * 两者之间必须做投影，方向搞反会给出"看起来正常、实际完全错误"的结果。
   *
   * 截面特性的**来源二选一**，由 {@link sectionMoments} 判定，绝不混用：
   * 显式 `A/Iu/Iv/J` 优先且**完全忽略** `b/h`；只有四个特性键一个都没有时
   * 才退回矩形尺寸。`E` 与 `bDir`/`hDir` 在任何路径下都必需。
   */
  #sectionProperties(
    element: AnalysisElement,
    p1: Vector3,
    p2: Vector3,
  ): { E: number; A: number; Iy: number; Iz: number; J: number } {
    const props = element.props ?? {}
    const E = props['E']
    const bDir = props['bDir']
    const hDir = props['hDir']

    if (!isPositive(E)) {
      // 键的**存在性**已由 IR 校验的 requiredProps 保证；能走到这里通常是值非法
      // （字符串、0、NaN、Infinity）。这些值会让刚度矩阵退化或整片变成 NaN，
      // 而内核不会报错——只能是适配层显式拒绝。
      throw new Error(
        `单元 ${element.id} 的弹性模量 E=${describeValue(E)} 非法：必须是正的有限数（Pa）；` +
          '零/非有限值会让刚度矩阵退化或变成 NaN。' +
          `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
      )
    }
    if (!isVector3(bDir) || !isVector3(hDir)) {
      throw new Error(
        `单元 ${element.id} 缺少截面方向 bDir / hDir。` +
          `femrs 的 iy/iz 相对其局部轴，必须由派生规则给出截面主轴方向。`,
      )
    }

    const moments = sectionMoments(element, props)
    const { ey, ez } = femrsLocalAxes(p1, p2)

    return {
      E,
      A: moments.A,
      Iy: projectPrincipalMoments(moments, { u: bDir, v: hDir }, ey),
      Iz: projectPrincipalMoments(moments, { u: bDir, v: hDir }, ez),
      J: moments.J,
    }
  }

  /**
   * 单元的质量密度（kg/m³），用于自重。
   *
   * 缺省返回 `undefined`，让内核保持"密度 0 → 没有自重"；**不会**在这里猜一个
   * 密度——缺密度 + gravity ≠ 0 的组合已由派生层显式拒绝。这里只校验给出值合法。
   */
  #density(element: AnalysisElement): number | undefined {
    const density = element.props?.['density']
    if (density === undefined) return undefined
    if (typeof density !== 'number' || !Number.isFinite(density) || density <= 0) {
      throw new Error(
        `单元 ${element.id} 的 density=${String(density)} 非法：质量密度必须是正数（kg/m³）；` +
          '非正/非有限值会让自重变成 0、反向或 NaN。',
      )
    }
    return density
  }

  /**
   * 弹簧支座的明确拒绝。
   *
   * femrs 没有弹簧单元，`#applyRestraints` 只能固定自由度；非零 `springs`
   * 在这里被丢掉的话，"有弹簧 vs 无弹簧"会得到逐元素完全相同的结果——
   * 静默错误里最危险的一类。全零 `springs` 不构成约束，按无弹簧处理。
   */
  #assertNoSpringRestraints(model: AnalysisModel): void {
    for (const restraint of model.restraints ?? []) {
      const springs = restraint.springs
      if (springs === undefined) continue
      if (!Array.isArray(springs)) {
        throw new Error(
          `结点 ${restraint.node} 的弹簧刚度不是数组（实际 ${String(springs)}）；` +
            'IR 的 Restraint.springs 应是每个自由度一个刚度值。',
        )
      }
      const active = springs
        .map((value, dof) => (value === 0 ? undefined : `dof ${dof}=${value}`))
        .filter((entry): entry is string => entry !== undefined)
      if (active.length === 0) continue
      throw new Error(
        `结点 ${restraint.node} 的弹簧支座刚度非零（${active.join('、')}），` +
          '但 femrs 适配层尚未支持弹簧支座（内核只有 fixNode，没有弹簧单元/刚度入口）。' +
          '静默忽略会让结果与"没有弹簧"完全一样。请改用固定/铰接支座，或换支持弹簧的求解器。',
      )
    }
  }

  /** 施加约束。 */
  #applyRestraints(femrsModel: FemrsModel, model: AnalysisModel): void {
    for (const restraint of model.restraints ?? []) {
      const comps: number[] = []
      for (let dof = 0; dof < model.dofs; dof++) {
        if ((restraint.fixed >> dof) & 1) comps.push(dof)
      }
      if (comps.length > 0) femrsModel.fixNode(restraint.node, comps)
    }
  }

  /**
   * 施加结点集中荷载。
   *
   * 单元均布荷载不在这里——它必须随单元在 {@link FemrsSolver.#buildGeometry}
   * 的那一次 `addFrame3D` 调用里传入。
   */
  #applyLoads(
    femrsModel: FemrsModel,
    loadCase: NonNullable<AnalysisModel['loadCases']>[number],
  ): void {
    for (const force of loadCase.forces ?? []) {
      femrsModel.addLoad(force.node, force.dof, force.value)
    }
  }

  /** 线性叠加：由各工况结果按系数合成组合结果。 */
  #superpose(
    cases: Readonly<Record<string, CaseResult>>,
    factors: Readonly<Record<string, number>>,
  ): CaseResult | undefined {
    const entries = Object.entries(factors)
    if (entries.length === 0) return undefined

    let displacements: Float64Array | undefined
    let reactions: Float64Array | undefined
    let mass: Float64Array | undefined

    for (const [caseName, factor] of entries) {
      const source = cases[caseName]
      if (!source) {
        throw new Error(`组合引用了未求解的工况 ${caseName}`)
      }
      displacements = accumulate(displacements, source.displacements, factor)
      reactions = accumulate(reactions, source.reactions, factor)
      mass = accumulate(mass, source.mass, factor)
    }

    const result: CaseResult = {}
    if (displacements) Object.assign(result, { displacements })
    if (reactions) Object.assign(result, { reactions })
    if (mass) Object.assign(result, { mass })
    return result
  }

  async #load(): Promise<FemrsModule> {
    this.#module ??= await this.#options.load()
    return this.#module
  }
}

/** 一个单元在本工况下的局部横向均布荷载（N/m）。 */
interface ElementUdl {
  udlY: number
  udlZ: number
}

/**
 * 把本工况的单元荷载按单元汇总成 femrs 的 `udlY` / `udlZ`。
 *
 * IR 的 `ElementLoad.components` 对 frame3d 是
 * `[qx, qy, qz, mx, my, mz]`（**局部**坐标，力 N/m、力矩 N·m/m），
 * 而 `addFrame3D` 只有 `udlY` / `udlZ` 两个**横向均布力**入口
 * （`femrs/crates/fem-wasm/src/lib.rs:294-296`；等效节点荷载的实现见
 * `femrs/crates/fem-core/src/element/frame3d.rs:297-314`，正号沿局部轴正向）。
 *
 * `qy` / `qz` 是本适配层在注册单元类型时声明的支持范围
 * （`supportedLoadComponents: [1, 2]`，见构造函数）；其余分量由校验器
 * 机械拒绝，不会走到这里。
 *
 * 同一单元在本工况出现多条荷载时按分量线性叠加求和（IR 契约规定的合并规则）：
 * femrs 每个单元只有一对 udl，而线性静力下分布荷载可叠加——
 * 这与"每个单元只调一次 addFrame3D"是同一件事。
 */
function elementUdlByElement(
  loadCase: NonNullable<AnalysisModel['loadCases']>[number],
): ReadonlyMap<number, ElementUdl> {
  const byElement = new Map<number, ElementUdl>()
  for (const load of loadCase.elementLoads ?? []) {
    const udlY = load.components[1] ?? 0
    const udlZ = load.components[2] ?? 0
    // 两个分量都是 0 时传 undefined，让内核保持"该单元没有分布荷载"。
    if (udlY === 0 && udlZ === 0) continue
    const existing = byElement.get(load.element)
    if (existing) {
      existing.udlY += udlY
      existing.udlZ += udlZ
    } else {
      byElement.set(load.element, { udlY, udlZ })
    }
  }
  return byElement
}

/**
 * IR 端部释放 → femrs 的 `hinge1` / `hinge2`。
 *
 * 内核事实（以只读源码为依据）：
 *  - `addFrame3D` 只接受 `hinge1` / `hinge2` 两个布尔量，分别映射到
 *    `Releases3D::hinge()` 或 `Releases3D::fixed()`
 *    （`femrs/crates/fem-wasm/src/lib.rs:298-310`）；
 *  - `Releases3D::hinge()` **只**释放 `bend_y` 与 `bend_z`，即局部 `ry` 与 `rz`
 *    （`femrs/crates/fem-core/src/element/frame3d.rs:41-49`），轴力与扭转（`rx`）仍然传递；
 *  - 因此 `['ry','rz']` 之外的任何组合（仅 ry、仅 rz、含 rx）**无法表达**，
 *    必须显式失败——否则会给出"看起来铰接了、实际仍传递弯矩"的结果。
 */
function releaseFlags(element: AnalysisElement): { hinge1: boolean; hinge2: boolean } {
  return {
    hinge1: endIsHinge(element, 'i'),
    hinge2: endIsHinge(element, 'j'),
  }
}

/** 单个端部是否等价于 femrs 的球铰。 */
function endIsHinge(element: AnalysisElement, end: 'i' | 'j'): boolean {
  const released = element.releases?.[end]
  if (released === undefined || released.length === 0) return false
  const unique = new Set(released)
  if (unique.size === 2 && unique.has('ry') && unique.has('rz')) return true
  throw new Error(
    `单元 ${element.id} 的 ${end} 端释放 [${released.join(', ')}] 无法用 femrs 表达：` +
      `femrs 的 hinge 只提供「同时释放 ry 与 rz」的球铰（Releases3D::hinge），` +
      `轴力与扭转 rx 仍传递，也没有只释放 ry 或只释放 rz 的开关。` +
      `请把该端改成 ['ry', 'rz']（铰接处需要拆分结点），或去掉该端释放；` +
      `单轴/扭转铰需要内核新增参数，不能在这里悄悄丢掉。`,
  )
}

/** 数组按系数累加。 */
function accumulate(
  target: Float64Array | undefined,
  source: Float64Array | undefined,
  factor: number,
): Float64Array | undefined {
  if (!source) return target
  if (!target) return source.map((v) => v * factor)
  const result = new Float64Array(target.length)
  for (let i = 0; i < target.length; i++) {
    result[i] = target[i]! + source[i]! * factor
  }
  return result
}

/** 判断值是否为三维向量。 */
function isVector3(value: unknown): value is Vector3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v))
  )
}

/** 有限正数守卫：刚度/几何量非正或非有限都会让结果失去意义。 */
function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * 显式截面特性键（A 用 m²，Iu/Iv/J 用 m⁴）。
 *
 * 只要 props 里出现**其中任何一个**，就认定走"显式特性"路径——
 * 不按"哪些键有效"来选路径，正是为了不把用户明确给出的特性悄悄换成 `b/h`。
 */
const EXPLICIT_SECTION_PROPERTY_KEYS = ['A', 'Iu', 'Iv', 'J'] as const

/**
 * 错误消息里安全地呈现未知值。
 *
 * `String()` 对 `Object.create(null)` 这类无原型对象会抛 TypeError；
 * 诊断消息本身不该再制造异常（IR 可能来自外部文档，值不一定是数字）。
 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON。
  }
  return `<${typeof value}>`
}

/**
 * 从单元 props 解析**主惯性矩**（相对截面自身 u、v 主轴）。
 *
 * 判定顺序固定，两条来源互斥：
 *  1. `A/Iu/Iv/J` 出现任一 → 四项必须**全部**是正的有限数，用它们并把 `J` 原样带上；
 *     **完全不看 `b/h`**（同时给出也不许覆盖）。
 *  2. 四项一个都没有 → 退回矩形 `b/h`（现状行为）；`b`/`h` 必须是正的有限数。
 *  3. 两条都不成立 → 显式失败，消息列出两类键名与实际拿到的键。
 *
 * ⚠️ 第 1 步"出现即认领"是刻意的：若 `A=0` 时退回 `b/h`，用户明确给出的特性
 * 会被静默替换成按尺寸算的另一套截面——比报错危险得多（派生层 `sectionProps`
 * 同时给出 properties 时不再输出 b/h，就是为了在同一处堵住这种混用）。
 *
 * 这里只决定"特性从哪来"；把 Iu/Iv 投影到求解器局部轴仍由调用方
 * 用 `projectPrincipalMoments` 完成，两条路径共用同一套几何。
 */
function sectionMoments(
  element: AnalysisElement,
  props: Readonly<Record<string, unknown>>,
): PrincipalMoments {
  const claimedExplicit = EXPLICIT_SECTION_PROPERTY_KEYS.some((key) => key in props)
  if (claimedExplicit) {
    const invalid = EXPLICIT_SECTION_PROPERTY_KEYS.filter((key) => !isPositive(props[key]))
    if (invalid.length > 0) {
      const actual = EXPLICIT_SECTION_PROPERTY_KEYS.map(
        (key) => `${key}=${describeValue(props[key])}`,
      ).join('、')
      throw new Error(
        `单元 ${element.id} 的截面特性 A/Iu/Iv/J 不合法：` +
          `${invalid.join(' / ')} 缺失或不是正的有限数（A 用 m²，Iu/Iv/J 用 m⁴；实际 ${actual}）。` +
          '给出截面特性时四项必须齐全且 > 0——不会退回 b/h，' +
          '否则用户明确给出的特性会被悄悄换成按尺寸算的另一套截面。',
      )
    }
    // 类型守卫已确认四个键都是 number；断言只为把 unknown 收窄到 PrincipalMoments。
    return {
      A: props['A'] as number,
      Iu: props['Iu'] as number,
      Iv: props['Iv'] as number,
      J: props['J'] as number,
    }
  }

  const b = props['b']
  const h = props['h']
  if (!isPositive(b) || !isPositive(h)) {
    throw new Error(
      `单元 ${element.id} 无法确定截面特性：要么给截面特性 properties.A/Iu/Iv/J` +
        `（A 用 m²，Iu/Iv/J 用 m⁴，均须为正的有限数），` +
        `要么给矩形截面尺寸 b/h（米，均须为正的有限数）；` +
        `实际 props 键：[${Object.keys(props).sort().join(', ')}]` +
        `（b=${describeValue(b)}、h=${describeValue(h)}）。` +
        '两条都不成立就拼不出刚度矩阵，适配层不猜截面。',
    )
  }

  return rectanglePrincipalMoments({ b, h })
}

/**
 * femrs `frame3d` 的局部轴约定。
 *
 * 复刻 `fem-core/src/element/frame3d.rs` 的 `transform`：
 *
 * ```
 * ex = (p2 - p1) / |p2 - p1|              局部 x = 杆轴
 * ey = 杆轴在全局 XY 面内的垂线             局部 y
 *      （杆轴垂直于 XY 面时退化为全局 x）
 * ez = ex × ey                            局部 z
 * ```
 *
 * ⚠️ 竖杆与水平杆的局部 y 取法不同——这正是惯性矩必须**投影**而不能直接给的原因。
 * 单元均布荷载的 `udlY` / `udlZ` 也沿这组局部轴（正号即 ex/ey/ez 的正向），
 * 与等效节点荷载 `local_equivalent_load` 使用同一组轴。
 */
export function femrsLocalAxes(
  p1: Vector3,
  p2: Vector3,
): { ex: Vector3; ey: Vector3; ez: Vector3 } {
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const dz = p2[2] - p1[2]
  const length = Math.hypot(dx, dy, dz)
  if (length <= 0) {
    throw new Error('杆件长度为零，无法确定局部轴')
  }
  const ex: Vector3 = [dx / length, dy / length, dz / length]

  const h = Math.hypot(dx, dy)
  const ey: Vector3 = h > 1e-12 ? [-dy / h, dx / h, 0] : [1, 0, 0]

  const ez: Vector3 = [
    ex[1] * ey[2] - ex[2] * ey[1],
    ex[2] * ey[0] - ex[0] * ey[2],
    ex[0] * ey[1] - ex[1] * ey[0],
  ]

  return { ex, ey, ez }
}

/** 两个向量的点积（便于外部核对）。 */
export { dot }
