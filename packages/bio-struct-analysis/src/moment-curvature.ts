/**
 * **弯矩-曲率（M-φ）与 PM 相关曲线**——纤维截面层次的静力分析（v8 P3-A）。
 *
 * 这一层只做**截面级**分析：给定截面、材料本构与轴力，算弯矩与曲率的关系，
 * 以及不同轴力水平下的受弯承载力点。**不进整体求解器**（`solver.ts` /
 * femrs 一行不改），也**不做任何规范验算/承载力判定**——输出是"曲线与点"，
 * 由用户或将来的组合结构设计插件去解读。
 *
 * ## 三条基本假定（教科书口径，写下来以便对拍）
 *
 * 1. **平截面假定**：应变沿截面高度线性分布
 *
 *    ```
 *    ε(y) = ε0 + φ·y
 *    ```
 *
 *    `y` 是截面高度方向（米，"上"为正），`φ` 是曲率（1/m，正 = 上侧受拉、
 *    下侧受压），`ε0` 是参考点（截面参考点，即 part 坐标原点）处的应变。
 * 2. **纤维应力只由本构决定**：`σ = f(ε)`，不考虑剪切、粘结滑移、收缩徐变。
 * 3. **平衡**：每个曲率下求 `ε0` 使
 *
 *    ```
 *    N = Σ σ(ε0 + φ·y_i)·A_i      （轴力，kN，拉为正）
 *    M = Σ σ(ε0 + φ·y_i)·A_i·(y_i − ȳ)  （弯矩，kN·m，绕宽度轴）
 *    ```
 *
 *    其中 `ȳ` 是纤维面积形心。**M 是对形心取矩**：这样纯弯（N=0）时 `ε0`
 *    自动落在"形心处应变为 0"，弹性段的 `M/φ` 精确等于 `E·I`。
 *
 * ## 符号约定
 *
 * | 量 | 正方向 | 说明 |
 * |---|---|---|
 * | `ε` | 拉 | 与 `constitutive.ts` 一致 |
 * | `N` | 拉 | 输入/输出统一；柱轴压 = 负值，界面显示会标注"拉正压负" |
 * | `φ` / `M` | 上侧受拉 | `ε(y)=ε0+φy` 与 `M=ΣσA(y−ȳ)` 同号：φ>0 时上侧受拉、M>0 |
 *
 * 用户若习惯"下侧受拉为正"，把曲线整体取负即可——数值上没有区别。
 *
 * ## 求解方法
 *
 * 每个 `φ` 解一个一元方程 `F(ε0)=ΣσA−N=0`：
 *
 *  - 用**割线/弹性估计**给初值（第一步 `ε0=N/(ΣE·A)`，后续步用上一步解，
 *    即"延续"）；
 *  - 以初值为中心、按 `|F|/ΣE·A` 起步**倍增区间**找变号区间；倍增到 0.5
 *    应变仍找不到时退化为 `[−0.5, 0.5]` 的 400 点粗扫（软化本构的 F 可能不单调，
 *    粗扫保证能找到最近初值的那个根），再二分；
 *  - 二分到 `|F| ≤ tolerance·max(|N|, 1e-3 kN)`（缺省 `tolerance=1e-6`）。
 *
 * 收敛失败、应变超出材料极限、轴力在 φ=0 就无法平衡——全部**显式抛错**，
 * 不静默截断、不把失败的点当 0。
 *
 * ## 屈服点 / 极限点的口径（必须说明，否则数字没法比较）
 *
 * - **屈服点 `yieldMoment`**：**最外侧几何纤维的应变首次达到材料屈服应变**
 *   （钢材 `fy/E`；混凝土没有屈服点，不参与）。对双轴对称钢截面、N=0，
 *   这个口径给出**弹性**屈服弯矩 `M_y = W_e·fy`（不是塑性 `W_pl·fy`）。
 *   曲率按二分细化到 `1e-12` 相对精度，所以可以拿来和解析 `W_e·fy` 对拍。
 * - **极限点 `ultimateCurvature`**：最外侧几何纤维的应变首次达到材料的**极限
 *   应变**（混凝土 `ecu`、钢材参数 `epsU` 缺省 5%）。到达后**停止扫描**，
 *   把极限曲率二分细化，并追加一个 `state='ultimate'` 的端点。
 *   没有材料提供极限应变（纯弹性截面）时，`ultimateCurvature` 省略。
 * - **峰值 `peakMoment`**：扫描范围内 `|M|` 最大点的**带符号**弯矩。
 *   对软化截面（混凝土）它在极限点之前/附近；对硬化钢材它可能就在扫描末端，
 *   所以**不要把它当"承载力"**——那是规范插件的事。
 *
 * ## PM 相关曲线
 *
 * `pmInteraction` 对每个方向角、每个轴力水平各跑一次 M-φ 扫描，取峰值点。
 * 轴力水平缺省取"均匀应变下的可行轴力范围"的若干比例（含 **N=0 纯弯**、
 * 若干受压水平与两个受拉水平）：
 *
 * ```
 * 压力上界 C：在材料极限应变内、均匀应变 ε0 能达到的最大压力（绝对值）
 * 拉力上界 T：同口径的最大拉力
 * 缺省水平 = [0, −0.2C, −0.4C, −0.6C, −0.8C, +0.3T, +0.6T]
 * ```
 *
 * `C/T` 是**本构参数下的可行范围**，不是规范承载力；调用方可以给
 * `axialForces` 覆盖。水平超出可行范围会显式报错（φ=0 就无解）。
 *
 * `angles` 是**弯曲轴绕截面法线的转角**（从 `y` 轴量起）：`0` = 绕宽度轴
 * （默认），`π/2` = 绕高度轴。实现上把每根纤维的力臂换成
 * `lever = y·cosθ + z·sinθ`，输出仍是单轴弯矩（绕该转角方向的宽度轴）。
 */

import type { ConstitutiveModel } from './constitutive.ts'
import { constitutiveFromMaterial } from './constitutive.ts'
import type { FiberDiscretization, FrameSection, StructMaterial } from './document.ts'
import type { FiberSection, MaterialTable } from './fiber-section.ts'
import { fiberSection } from './fiber-section.ts'

/* ═════════════════════════════ 类型 ═════════════════════════════ */

/** M-φ 曲线上一个点的状态（按"最严重"的那个分类）。 */
export type MomentCurvatureState = 'elastic' | 'cracked' | 'yielding' | 'ultimate'

/** M-φ 曲线上的一个点。 */
export interface MomentCurvaturePoint {
  /** 曲率（1/m）。 */
  readonly curvature: number
  /** 弯矩（kN·m，绕宽度轴，对纤维面积形心取矩）。 */
  readonly moment: number
  /** 参考点处的应变（`ε0`，拉正压负）。 */
  readonly eps0: number
  readonly state: MomentCurvatureState
  /**
   * 中性轴位置（力臂坐标，`ε=0` 处；`φ=0` 时无定义、省略）。
   * 转角为 0 时它就是 `y`（米）。
   */
  readonly neutralAxis?: number
  /** 该步轴力残差（kN，`ΣσA−N` 的绝对值），收敛质量证据。 */
  readonly residual?: number
}

/** 参与分析的一种材料的模型摘要（报告/界面/回溯用）。 */
export interface MaterialModelSummary {
  readonly materialId: string
  readonly name: string
  readonly kind: string
  readonly params: Readonly<Record<string, number>>
}

/** M-φ 结果的截面摘要（纤维离散的积分量）。 */
export interface SectionGeometrySummary {
  readonly area: number
  readonly centroidY: number
  readonly centroidZ: number
  readonly Iu: number
  readonly Iv: number
  readonly fiberCount: number
  readonly yMin: number
  readonly yMax: number
}

/** `momentCurvature` 的输入。 */
export interface MomentCurvatureInput {
  readonly section: FrameSection
  readonly materials: MaterialTable
  /** 轴力（kN，**拉正压负**）；缺省 0 = 纯弯。 */
  readonly axialForce?: number
  /** 扫描最大曲率（1/m）；缺省按材料极限应变与最远纤维自动估。 */
  readonly curvatureMax?: number
  /**
   * 曲率点数（含 φ=0，整数 ≥ 2）；缺省 40。
   * 曲率按 `φ_max·(i/(steps−1))²` 分布（近零加密，见 `curvatureAt`）。
   */
  readonly steps?: number
  /** 轴力平衡的相对容差；缺省 1e-6。 */
  readonly tolerance?: number
  /** 弯曲轴绕法线的转角（rad，从 y 轴量起）；缺省 0。 */
  readonly directionAngle?: number
  /** 纤维密度覆盖（各 part 的 `part.fiber` 优先）。 */
  readonly fiber?: FiberDiscretization
}

/** `momentCurvature` 的输出。 */
export interface MomentCurvatureResult {
  readonly points: readonly MomentCurvaturePoint[]
  /** 首次屈服弯矩（kN·m）；没有材料提供屈服应变 / 未屈服时省略。 */
  readonly yieldMoment?: number
  /** 首次屈服曲率（1/m）。 */
  readonly yieldCurvature?: number
  /** 极限弯矩（kN·m，极限曲率处的弯矩）；无极限应变时省略。 */
  readonly ultimateMoment?: number
  /** 极限曲率（1/m）。 */
  readonly ultimateCurvature?: number
  /** 扫描范围内峰值弯矩（带符号，kN·m）。 */
  readonly peakMoment: number
  readonly peakCurvature: number
  /** 输入轴力（kN，拉正压负）。 */
  readonly axialForce: number
  readonly directionAngle: number
  /** 弹性（未开裂/未屈服）弯曲刚度 `EI = ΣE·A·(lever−lever形心)²`（kN·m²）。 */
  readonly elasticStiffness: number
  readonly section: SectionGeometrySummary
  readonly materialModels: readonly MaterialModelSummary[]
}

/** `pmInteraction` 的输入。 */
export interface PmInteractionInput {
  readonly section: FrameSection
  readonly materials: MaterialTable
  /** 每个轴力水平的 M-φ 扫描点数；缺省 30。 */
  readonly curvatureSteps?: number
  /** 弯曲轴转角列表（rad）；缺省 `[0]`。 */
  readonly angles?: readonly number[]
  /** 轴力水平（kN，拉正压负）；缺省按可行轴力范围自动取。 */
  readonly axialForces?: readonly number[]
  /** 轴力平衡相对容差；缺省 1e-6。 */
  readonly tolerance?: number
  /** 曲率扫描上限（1/m）；缺省每个方向自动估。 */
  readonly curvatureMax?: number
  readonly fiber?: FiberDiscretization
}

/** PM 相关曲线上的一个点。 */
export interface PmPoint {
  /** 轴力（kN，拉正压负）。 */
  readonly axialForce: number
  /** 该轴力水平下 M-φ 扫描的峰值弯矩（kN·m，带符号）。 */
  readonly moment: number
  /** 峰值对应的曲率（1/m）。 */
  readonly curvature: number
  readonly angle: number
  readonly state: MomentCurvatureState
}

/** `pmInteraction` 的输出。 */
export interface PmInteractionResult {
  readonly points: readonly PmPoint[]
  readonly angles: readonly number[]
  readonly axialForceLevels: readonly number[]
  /** 均匀应变、材料极限内可达到的最大压力（正数，kN）；不是规范承载力。 */
  readonly compressionCapacity: number
  /** 同口径的最大拉力（正数，kN）。 */
  readonly tensionCapacity: number
  readonly section: SectionGeometrySummary
  readonly materialModels: readonly MaterialModelSummary[]
}

/* ═══════════════════════ 工具与校验 ═══════════════════════ */

function describeValue(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : String(value)
  if (typeof value === 'string') return `'${value}'`
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (Array.isArray(value)) return `数组(${value.length})`
  if (typeof value === 'object') return '对象'
  return String(value)
}

function requireFiniteNumber(label: string, name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} 的 ${name}=${describeValue(value)} 非法：必须是有限数。`)
  }
  return value
}

function requirePositive(label: string, name: string, value: unknown): number {
  const parsed = requireFiniteNumber(label, name, value)
  if (!(parsed > 0)) {
    throw new Error(`${label} 的 ${name}=${describeValue(value)} 非法：必须是正数。`)
  }
  return parsed
}

function requireSteps(value: unknown, fallback: number): number {
  const steps = value === undefined ? fallback : value
  if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 2) {
    throw new Error(
      `曲率步数 steps=${describeValue(steps)} 非法：必须是 ≥ 2 的整数` +
        '（含 φ=0 与最大曲率两个端点）。',
    )
  }
  return steps
}

/** 材料模型按 materialId 缓存（同一材料只构造一次）。 */
interface PreparedSection {
  readonly fiber: FiberSection
  readonly models: ReadonlyMap<string, ConstitutiveModel>
  readonly summaries: readonly MaterialModelSummary[]
  readonly materialNames: ReadonlyMap<string, string>
}

/**
 * 建纤维 + 每种材料一个本构模型。
 *
 * 本构种类/参数来自材料对象（`material.constitutive` + `design` + `elastic`），
 * 见 `constitutive.ts` 的 `constitutiveFromMaterial`。界面要临时改参数时，
 * 克隆材料对象再传进来，不在这里开第二套参数通道。
 */
function prepareSection(input: {
  readonly section: FrameSection
  readonly materials: MaterialTable
  readonly fiber?: FiberDiscretization
}): PreparedSection {
  const fiber = fiberSection({
    section: input.section,
    materials: input.materials,
    ...(input.fiber === undefined ? {} : { fiber: input.fiber }),
  })
  const models = new Map<string, ConstitutiveModel>()
  const summaries: MaterialModelSummary[] = []
  const materialNames = new Map<string, string>()
  const materialTable =
    input.materials instanceof Map
      ? input.materials
      : (input.materials as Readonly<Record<string, StructMaterial>>)
  const entries: [string, StructMaterial][] =
    materialTable instanceof Map
      ? [...materialTable.entries()]
      : Object.entries(materialTable)
  for (const [id, material] of entries) {
    if (material === null || typeof material !== 'object') {
      throw new Error(`材料 ${describeValue(id)} 不是对象：${describeValue(material)}。`)
    }
    materialNames.set(id, material.name)
    if (!fiber.materialAreas.has(id)) continue
    const model = constitutiveFromMaterial(material)
    models.set(id, model)
    summaries.push({
      materialId: id,
      name: material.name,
      kind: model.kind,
      params: model.params,
    })
  }
  // 纤维引用到的每种材料都必须有模型（fiberSection 已经保证材料存在；这里防御性检查）。
  for (const id of fiber.materialAreas.keys()) {
    if (!models.has(id)) {
      throw new Error(`材料 ${describeValue(id)} 没有本构模型：截面分析无法求应力。`)
    }
  }
  return { fiber, models, summaries, materialNames }
}

/** 一个方向角下的力臂数据。 */
interface LeverData {
  readonly angle: number
  readonly fibers: readonly {
    readonly area: number
    readonly lever: number
    readonly model: ConstitutiveModel
  }[]
  readonly edges: readonly {
    readonly lever: number
    readonly model: ConstitutiveModel
    readonly materialId: string
    readonly side: 'min' | 'max'
  }[]
  /** 纤维的力臂形心（面积加权）。 */
  readonly centroid: number
  /** `ΣE·A`（弹性割线刚度，kN/应变）。 */
  readonly stiffness: number
  /** 弹性弯曲刚度 `ΣE·A·(lever−centroid)²`（kN·m²）。 */
  readonly elasticStiffness: number
  /** 最远纤维/边缘到形心的距离（m，> 0）。 */
  readonly extent: number
}

function leverDataOf(prepared: PreparedSection, angle: number): LeverData {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const leverOf = (y: number, z: number): number => y * cos + z * sin
  const fibers = prepared.fiber.fibers.map((fiber) => {
    const model = prepared.models.get(fiber.materialId)
    if (model === undefined) {
      throw new Error(`纤维引用的材料 ${describeValue(fiber.materialId)} 没有本构模型。`)
    }
    return { area: fiber.area, lever: leverOf(fiber.y, fiber.z), model }
  })
  let area = 0
  let moment = 0
  let stiffness = 0
  for (const fiber of fibers) {
    area += fiber.area
    moment += fiber.area * fiber.lever
    stiffness += fiber.model.E * fiber.area
  }
  if (!(area > 0)) throw new Error('截面纤维面积合计为 0，无法分析。')
  const centroid = moment / area
  let elasticStiffness = 0
  let extent = 0
  for (const fiber of fibers) {
    const arm = fiber.lever - centroid
    elasticStiffness += fiber.model.E * fiber.area * arm * arm
    extent = Math.max(extent, Math.abs(arm))
  }
  const edges = prepared.fiber.edges.map((edge) => {
    const model = prepared.models.get(edge.materialId)
    if (model === undefined) {
      throw new Error(`边缘引用的材料 ${describeValue(edge.materialId)} 没有本构模型。`)
    }
    const lever = leverOf(edge.y, 0)
    extent = Math.max(extent, Math.abs(lever - centroid))
    return { lever, model, materialId: edge.materialId, side: edge.side }
  })
  if (!(extent > 0)) {
    throw new Error('截面最远纤维距离为 0：截面退化，无法做弯矩-曲率分析。')
  }
  return { angle, fibers, edges, centroid, stiffness, elasticStiffness, extent }
}

/* ═══════════════════════ 平衡求解 ═══════════════════════ */

/** 轴向残差 `F(ε0) = ΣσA − N`（kN）。 */
function residualAt(data: LeverData, phi: number, eps0: number, axialForce: number): number {
  let force = 0
  for (const fiber of data.fibers) {
    force += fiber.model.stress(eps0 + phi * fiber.lever) * fiber.area
  }
  return force - axialForce
}

/** 在给定 ε0 下积分弯矩（kN·m，对力臂形心取矩）。 */
function momentAt(data: LeverData, phi: number, eps0: number): number {
  let moment = 0
  for (const fiber of data.fibers) {
    const stress = fiber.model.stress(eps0 + phi * fiber.lever)
    moment += stress * fiber.area * (fiber.lever - data.centroid)
  }
  return moment
}

/** 一次平衡求解的结果。 */
interface Equilibrium {
  readonly eps0: number
  readonly residual: number
}

/** 搜索区间的应变上限（±50%，远超任何工程应变；用于粗扫兜底）。 */
const SCAN_LIMIT_STRAIN = 0.5

/** 粗扫点数（只在倍增区间找不到变号时用）。 */
const SCAN_POINTS = 400

/**
 * 求 `ε0` 使 `ΣσA = N`。
 *
 * @throws 找不到变号区间 / 区间两端都被非有限值污染时抛错（消息带 N、φ）。
 */
function solveEpsilon0(
  data: LeverData,
  phi: number,
  axialForce: number,
  guess: number,
  tolerance: number,
): Equilibrium {
  const target = tolerance * Math.max(Math.abs(axialForce), 1e-3)
  const f = (value: number): number => residualAt(data, phi, value, axialForce)
  const start = Number.isFinite(guess) ? guess : 0
  const fStart = f(start)
  if (Number.isFinite(fStart) && Math.abs(fStart) <= target) {
    return { eps0: start, residual: Math.abs(fStart) }
  }
  if (!Number.isFinite(fStart)) {
    throw new Error(
      `轴力平衡迭代失败：φ=${describeValue(phi)}、ε0=${describeValue(start)} 处应力非有限；` +
        '请检查本构参数（强度/应变）是否合理。',
    )
  }

  /** 在 [a, b] 上二分（要求 f(a)·f(b) ≤ 0）。 */
  const bisect = (a: number, b: number): Equilibrium => {
    let lo = a
    let hi = b
    let fLo = f(lo)
    let fHi = f(hi)
    if (!Number.isFinite(fLo) || !Number.isFinite(fHi)) {
      throw new Error(`轴力平衡迭代失败：区间端点应力非有限（φ=${describeValue(phi)}）。`)
    }
    if (fLo === 0) return { eps0: lo, residual: 0 }
    if (fHi === 0) return { eps0: hi, residual: 0 }
    if (fLo > 0 === fHi > 0) {
      throw new Error(
        `轴力平衡迭代失败：区间 [${describeValue(lo)}, ${describeValue(hi)}] 两端轴力同号` +
          `（φ=${describeValue(phi)}，N=${describeValue(axialForce)}）。`,
      )
    }
    for (let iteration = 0; iteration < 200; iteration++) {
      const mid = (lo + hi) / 2
      const fMid = f(mid)
      if (!Number.isFinite(fMid)) {
        throw new Error(`轴力平衡迭代失败：ε0=${describeValue(mid)} 处应力非有限。`)
      }
      if (Math.abs(fMid) <= target || hi - lo <= 1e-15) {
        return { eps0: mid, residual: Math.abs(fMid) }
      }
      if (fMid > 0 === fLo > 0) {
        lo = mid
        fLo = fMid
      } else {
        hi = mid
        fHi = fMid
      }
    }
    return { eps0: (lo + hi) / 2, residual: Math.abs(f((lo + hi) / 2)) }
  }

  // ① 倍增区间：从弹性/延续初值出发，围绕它向两侧扩展。
  const characteristic = Math.max(Math.abs(fStart) / Math.max(data.stiffness, 1e-12), 1e-9)
  let step = characteristic
  for (let attempt = 0; attempt < 80; attempt++) {
    const left = start - step
    const right = start + step
    const fLeft = f(left)
    const fRight = f(right)
    if (Number.isFinite(fLeft) && Math.abs(fLeft) <= target) {
      return { eps0: left, residual: Math.abs(fLeft) }
    }
    if (Number.isFinite(fRight) && Math.abs(fRight) <= target) {
      return { eps0: right, residual: Math.abs(fRight) }
    }
    if (Number.isFinite(fLeft) && fLeft > 0 !== fStart > 0) return bisect(left, start)
    if (Number.isFinite(fRight) && fRight > 0 !== fStart > 0) return bisect(start, right)
    step *= 2
    if (step > SCAN_LIMIT_STRAIN) break
  }

  // ② 兜底：软化本构的 F(ε0) 可能不单调，倍增区间会跳过夹在中间的变号。
  //    在 [−0.5, 0.5] 粗扫，取**离初值最近**的变号区间。
  let best: { a: number; b: number; distance: number } | undefined
  let previous = -SCAN_LIMIT_STRAIN
  let fPrevious = f(previous)
  for (let index = 1; index <= SCAN_POINTS; index++) {
    const current = -SCAN_LIMIT_STRAIN + (2 * SCAN_LIMIT_STRAIN * index) / SCAN_POINTS
    const fCurrent = f(current)
    if (
      Number.isFinite(fPrevious) &&
      Number.isFinite(fCurrent) &&
      fPrevious > 0 !== fCurrent > 0
    ) {
      const distance = Math.abs((previous + current) / 2 - start)
      if (best === undefined || distance < best.distance) {
        best = { a: previous, b: current, distance }
      }
    }
    previous = current
    fPrevious = fCurrent
  }
  if (best !== undefined) return bisect(best.a, best.b)

  throw new Error(
    `轴力平衡迭代未收敛：φ=${describeValue(phi)}、N=${describeValue(axialForce)} kN、` +
      `ε0 初值=${describeValue(start)}；已在 [−0.5, 0.5] 内找不到 ΣσA=N 的应变分布。` +
      '请检查轴力是否超出截面在本构参数下的可行范围。',
  )
}

/* ═══════════════════════ 状态判定 ═══════════════════════ */

/** 一条边缘的应变与判定结果。 */
interface EdgeCheck {
  readonly lever: number
  readonly strain: number
  readonly model: ConstitutiveModel
  readonly materialId: string
  readonly side: 'min' | 'max'
}

/** 超出材料极限的信息。 */
interface LimitViolation {
  readonly materialId: string
  readonly strain: number
  readonly limit: number
  readonly kind: 'compression' | 'tension'
  readonly side: 'min' | 'max'
}

function edgeChecks(data: LeverData, phi: number, eps0: number): EdgeCheck[] {
  return data.edges.map((edge) => ({
    lever: edge.lever,
    strain: eps0 + phi * edge.lever,
    model: edge.model,
    materialId: edge.materialId,
    side: edge.side,
  }))
}

/** 找第一个超出材料极限的边缘（没有返回 `undefined`）。 */
function limitViolation(checks: readonly EdgeCheck[]): LimitViolation | undefined {
  for (const check of checks) {
    const strain = check.strain
    if (strain < 0) {
      const limit = check.model.compressiveUltimateStrain
      if (limit !== undefined && -strain > limit * (1 + 1e-12)) {
        return {
          materialId: check.materialId,
          strain,
          limit,
          kind: 'compression',
          side: check.side,
        }
      }
    } else if (strain > 0) {
      const limit = check.model.tensileUltimateStrain
      if (limit !== undefined && strain > limit * (1 + 1e-12)) {
        return {
          materialId: check.materialId,
          strain,
          limit,
          kind: 'tension',
          side: check.side,
        }
      }
    }
  }
  return undefined
}

/**
 * 边缘是否进入非线性（钢材 `yieldStrain`；混凝土受压达到峰值
 * `peakCompressionStrain`）——这是**状态标签**用的口径。
 */
function hasYielded(checks: readonly EdgeCheck[]): boolean {
  for (const check of checks) {
    const yieldStrain = check.model.yieldStrain
    if (yieldStrain !== undefined && Math.abs(check.strain) >= yieldStrain) return true
    const peak = check.model.peakCompressionStrain
    if (peak !== undefined && check.strain < 0 && -check.strain >= peak) return true
  }
  return false
}

/**
 * 钢材是否已屈服——**`yieldMoment` 专用**口径。
 *
 * 与 {@link hasYielded} 的区别：混凝土受压峰值不参与。`yieldMoment` 的数
 * 字口径是"最外缘钢材首次达到 `fy/E`"，这样双轴对称钢截面 N=0 时能与解析
 * `W_e·fy` 逐位对拍。
 */
function hasSteelYielded(checks: readonly EdgeCheck[]): boolean {
  for (const check of checks) {
    const yieldStrain = check.model.yieldStrain
    if (yieldStrain !== undefined && Math.abs(check.strain) >= yieldStrain) return true
  }
  return false
}

/** 边缘是否已开裂（混凝土受拉超过开裂应变）。 */
function hasCracked(checks: readonly EdgeCheck[]): boolean {
  for (const check of checks) {
    const crack = check.model.tensileCrackStrain
    if (crack !== undefined && check.strain > crack) return true
  }
  return false
}

function classify(
  checks: readonly EdgeCheck[],
  options: { readonly ultimate?: boolean } = {},
): MomentCurvatureState {
  if (options.ultimate === true) return 'ultimate'
  if (hasYielded(checks)) return 'yielding'
  if (hasCracked(checks)) return 'cracked'
  return 'elastic'
}

/* ═══════════════════════ 扫描 ═══════════════════════ */

/**
 * 缺省曲率上限：按**最大**硬极限应变与最远纤维估，留 2 倍余量。
 *
 * 为什么取最大而不是最小：混凝土 `ecu`（0.0035）与钢材 `epsU`（0.05）差一个
 * 数量级，配筋截面真正到达极限曲率时，受压区高度远小于全截面高度，实际
 * 极限曲率可能比 `ecu/h` 大数倍。取最小值会让扫描在到达极限之前就结束
 * （RC 截面实测：`2·ecu/h` 只到极限的一半左右）。
 */
function autoCurvatureMax(prepared: PreparedSection, data: LeverData): number {
  let strainRef = 0
  for (const model of prepared.models.values()) {
    if (model.compressiveUltimateStrain !== undefined) {
      strainRef = Math.max(strainRef, model.compressiveUltimateStrain)
    }
    if (model.tensileUltimateStrain !== undefined) {
      strainRef = Math.max(strainRef, model.tensileUltimateStrain)
    }
  }
  // 纯弹性截面没有极限应变：用一个**只决定扫描范围**的参考应变（不表示材料极限）。
  if (!(strainRef > 0)) strainRef = 0.002
  return (2 * strainRef) / data.extent
}

/**
 * 第 `index` 个曲率点：`φ_i = φ_max·(i/(steps−1))²`。
 *
 * **近零二次加密**而不是等距：开裂曲率（混凝土 `ft/Ec/h`，约 4e-4 1/m）与
 * 极限曲率（约 1e-1 1/m）差两个数量级，等距 20 点会把开裂峰值整段跳过
 * （实测峰值从 ~53 kN·m 掉到 ~10 kN·m）。二次分布让近零段的分辨率提高
 * `steps²` 倍，同时保持"点数固定"。报告里的 `curvature` 就是这些值，
 * 画图时不要假设等距。
 */
function curvatureAt(index: number, steps: number, curvatureMax: number): number {
  const fraction = index / (steps - 1)
  return curvatureMax * fraction * fraction
}

interface SweepOptions {
  readonly axialForce: number
  readonly tolerance: number
  readonly steps: number
  readonly curvatureMax?: number
  readonly allowYieldDetection: boolean
}

interface SweepResult {
  readonly points: MomentCurvaturePoint[]
  readonly yieldMoment?: number
  readonly yieldCurvature?: number
  readonly ultimateMoment?: number
  readonly ultimateCurvature?: number
  readonly peakMoment: number
  readonly peakCurvature: number
}

/** 一次 M-φ 扫描（内部入口；`momentCurvature` 与 `pmInteraction` 共用）。 */
function sweep(
  prepared: PreparedSection,
  data: LeverData,
  options: SweepOptions,
): SweepResult {
  const axialForce = options.axialForce
  const tolerance = options.tolerance
  const steps = options.steps
  const curvatureMax =
    options.curvatureMax === undefined
      ? autoCurvatureMax(prepared, data)
      : requirePositive('momentCurvature', 'curvatureMax', options.curvatureMax)

  const points: MomentCurvaturePoint[] = []
  /** 每一步的曲率 / ε0 / 钢材是否屈服（`yieldMoment` 二分用）。 */
  const records: { curvature: number; eps0: number; steelYielded: boolean }[] = []
  let guess = axialForce / Math.max(data.stiffness, 1e-12)
  let previous: MomentCurvaturePoint | undefined
  let ultimateMoment: number | undefined
  let ultimateCurvature: number | undefined

  const pointAt = (
    phi: number,
    equilibrium: Equilibrium,
    state: MomentCurvatureState,
  ): MomentCurvaturePoint => {
    const moment = momentAt(data, phi, equilibrium.eps0)
    return {
      curvature: phi,
      moment,
      eps0: equilibrium.eps0,
      state,
      ...(phi === 0 ? {} : { neutralAxis: -equilibrium.eps0 / phi }),
      residual: equilibrium.residual,
    }
  }

  for (let index = 0; index < steps; index++) {
    const phi = curvatureAt(index, steps, curvatureMax)
    let equilibrium: Equilibrium
    try {
      equilibrium = solveEpsilon0(data, phi, axialForce, guess, tolerance)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(
        `M-φ 扫描在 φ=${describeValue(phi)}（第 ${index + 1}/${steps} 步）失败：${message}`,
      )
    }
    guess = equilibrium.eps0
    const checks = edgeChecks(data, phi, equilibrium.eps0)
    const violation = limitViolation(checks)

    if (violation !== undefined && index === 0) {
      throw new Error(
        `轴力 N=${describeValue(axialForce)} kN 下 φ=0 已超出材料极限：` +
          `材料 ${describeValue(violation.materialId)} 的` +
          `${violation.kind === 'compression' ? '压' : '拉'}应变 ` +
          `${describeValue(violation.strain)} 超过极限 ${describeValue(violation.limit)}；` +
          '请降低轴力或检查本构参数。',
      )
    }
    if (violation !== undefined && previous !== undefined) {
      // 二分细化极限曲率：谓词"最外缘超限"在 [previous.curvature, phi] 上取真。
      let low = previous.curvature
      let high = phi
      for (let iteration = 0; iteration < 60; iteration++) {
        const mid = (low + high) / 2
        const midGuess = previous.eps0
        const midEquilibrium = solveEpsilon0(data, mid, axialForce, midGuess, tolerance)
        const exceeded = limitViolation(edgeChecks(data, mid, midEquilibrium.eps0)) !== undefined
        if (exceeded) high = mid
        else low = mid
      }
      const refined = solveEpsilon0(data, low, axialForce, previous.eps0, tolerance)
      const refinedChecks = edgeChecks(data, low, refined.eps0)
      const refinedState = classify(refinedChecks, { ultimate: true })
      const ultimatePoint = pointAt(low, refined, refinedState)
      if (low > previous.curvature) {
        points.push(ultimatePoint)
        records.push({
          curvature: low,
          eps0: refined.eps0,
          steelYielded: hasSteelYielded(refinedChecks),
        })
        ultimateMoment = ultimatePoint.moment
        ultimateCurvature = low
      } else {
        // 极限曲率与前一步重合（极限恰好落在已扫描点上）：把该点标为 ultimate，
        // 不追加重复曲率的点（重复点在曲线上是零长度段，画图/表格都会困惑）。
        const last = points[points.length - 1]
        if (last !== undefined) {
          points[points.length - 1] = { ...last, state: 'ultimate' }
        }
        ultimateMoment = previous.moment
        ultimateCurvature = previous.curvature
      }
      break
    }
    const point = pointAt(phi, equilibrium, classify(checks))
    points.push(point)
    records.push({ curvature: phi, eps0: equilibrium.eps0, steelYielded: hasSteelYielded(checks) })
    previous = point
  }

  // 屈服点：第一个"最外缘钢材达到 fy/E"的曲率，再二分细化到 1e-12 相对精度。
  let yieldMoment: number | undefined
  let yieldCurvature: number | undefined
  if (options.allowYieldDetection) {
    const yieldIndex = records.findIndex((record) => record.steelYielded)
    if (yieldIndex === 0) {
      const first = points[0]
      if (first !== undefined) {
        yieldMoment = first.moment
        yieldCurvature = 0
      }
    } else if (yieldIndex > 0) {
      const before = records[yieldIndex - 1]
      const after = records[yieldIndex]
      if (before !== undefined && after !== undefined) {
        let low = before.curvature
        let high = after.curvature
        let lowEps0 = before.eps0
        for (let iteration = 0; iteration < 60; iteration++) {
          const mid = (low + high) / 2
          const equilibrium = solveEpsilon0(data, mid, axialForce, lowEps0, tolerance)
          if (hasSteelYielded(edgeChecks(data, mid, equilibrium.eps0))) high = mid
          else {
            low = mid
            lowEps0 = equilibrium.eps0
          }
        }
        const refined = solveEpsilon0(data, low, axialForce, lowEps0, tolerance)
        yieldMoment = momentAt(data, low, refined.eps0)
        yieldCurvature = low
      }
    }
  }

  // 峰值（扫描范围内 |M| 最大点；带符号返回）。
  let peakMoment = 0
  let peakCurvature = 0
  let peakMagnitude = -1
  for (const point of points) {
    const magnitude = Math.abs(point.moment)
    if (magnitude > peakMagnitude) {
      peakMagnitude = magnitude
      peakMoment = point.moment
      peakCurvature = point.curvature
    }
  }

  return {
    points,
    ...(yieldMoment === undefined ? {} : { yieldMoment }),
    ...(yieldCurvature === undefined ? {} : { yieldCurvature }),
    ...(ultimateMoment === undefined ? {} : { ultimateMoment }),
    ...(ultimateCurvature === undefined ? {} : { ultimateCurvature }),
    peakMoment,
    peakCurvature,
  }
}

/* ═══════════════════════ 对外入口 ═══════════════════════ */

function geometrySummary(fiber: FiberSection): SectionGeometrySummary {
  return {
    area: fiber.area,
    centroidY: fiber.centroidY,
    centroidZ: fiber.centroidZ,
    Iu: fiber.Iu,
    Iv: fiber.Iv,
    fiberCount: fiber.fibers.length,
    yMin: fiber.yMin,
    yMax: fiber.yMax,
  }
}

/**
 * 弯矩-曲率曲线。
 *
 * @throws 纤维离散失败、本构参数非法、轴力超可行范围、平衡迭代不收敛时抛错
 *   （消息指出 φ / N / 材料）。
 */
export function momentCurvature(input: MomentCurvatureInput): MomentCurvatureResult {
  if (input === null || typeof input !== 'object') {
    throw new Error(`momentCurvature 需要输入对象，实际 ${describeValue(input)}。`)
  }
  const axialForce = requireFiniteNumber(
    'momentCurvature',
    'axialForce',
    input.axialForce ?? 0,
  )
  const tolerance = requirePositive('momentCurvature', 'tolerance', input.tolerance ?? 1e-6)
  const steps = requireSteps(input.steps, 40)
  const angle = requireFiniteNumber(
    'momentCurvature',
    'directionAngle',
    input.directionAngle ?? 0,
  )
  const prepared = prepareSection({
    section: input.section,
    materials: input.materials,
    ...(input.fiber === undefined ? {} : { fiber: input.fiber }),
  })
  const data = leverDataOf(prepared, angle)
  const curvatureMax =
    input.curvatureMax === undefined
      ? undefined
      : requirePositive('momentCurvature', 'curvatureMax', input.curvatureMax)
  const result = sweep(prepared, data, {
    axialForce,
    tolerance,
    steps,
    ...(curvatureMax === undefined ? {} : { curvatureMax }),
    allowYieldDetection: true,
  })
  return {
    ...result,
    axialForce,
    directionAngle: angle,
    elasticStiffness: data.elasticStiffness,
    section: geometrySummary(prepared.fiber),
    materialModels: prepared.summaries,
  }
}

/**
 * 均匀应变（φ=0）下的可行轴力范围。
 *
 * 从 `ε0=0` 向压、拉两侧扫描，**只在所有材料都未超出极限应变时**取极值：
 * 这样得到的 `C/T` 是"本构参数下能到达的轴力范围"，PM 的缺省水平一定可行。
 * 它不是规范承载力（没有分项系数、没有构造要求）。
 */
function uniformAxialRange(
  prepared: PreparedSection,
  data: LeverData,
): { readonly compression: number; readonly tension: number } {
  const evaluate = (eps0: number): number | undefined => {
    const checks = edgeChecks(data, 0, eps0)
    if (limitViolation(checks) !== undefined) return undefined
    let force = 0
    for (const fiber of data.fibers) {
      force += fiber.model.stress(eps0 + 0 * fiber.lever) * fiber.area
    }
    return force
  }
  // 扫描范围要覆盖**所有**材料的极限应变：步长按最小极限取（保证端部不漏），
  // 范围按最大极限取（保证钢/混组合截面也能扫到钢材的 epsU）。
  let minLimit = Number.POSITIVE_INFINITY
  let maxLimit = 0
  for (const model of prepared.models.values()) {
    for (const limit of [model.compressiveUltimateStrain, model.tensileUltimateStrain]) {
      if (limit === undefined) continue
      minLimit = Math.min(minLimit, limit)
      maxLimit = Math.max(maxLimit, limit)
    }
  }
  if (!Number.isFinite(minLimit) || maxLimit <= 0) {
    minLimit = 0.002
    maxLimit = 0.002
  }
  const step = minLimit / 200
  const scan = Math.min(4000, Math.max(200, Math.ceil((maxLimit * 1.2) / step)))
  let compression = 0 // 压力最大（负得最多）
  let tension = 0
  for (const direction of [-1, 1] as const) {
    for (let index = 1; index <= scan; index++) {
      const eps0 = direction * step * index
      const force = evaluate(eps0)
      if (force === undefined) break
      if (direction < 0) compression = Math.max(compression, -force)
      else tension = Math.max(tension, force)
    }
  }
  return { compression: Math.max(0, compression), tension: Math.max(0, tension) }
}

/**
 * PM 相关曲线（本构参数下、各轴力水平的受弯承载力点）。
 *
 * 每个 `(角度, N)` 跑一次 M-φ 扫描，取**扫描范围内 |M| 最大点**作为该水平
 * 的弯矩。轴力水平的缺省取法见文件头；`axialForces` 可覆盖。
 *
 * @throws 任一材料没有强度参数（elastic 本构）、轴力水平不可行、扫描不收敛时抛错。
 */
export function pmInteraction(input: PmInteractionInput): PmInteractionResult {
  if (input === null || typeof input !== 'object') {
    throw new Error(`pmInteraction 需要输入对象，实际 ${describeValue(input)}。`)
  }
  const tolerance = requirePositive('pmInteraction', 'tolerance', input.tolerance ?? 1e-6)
  const steps = requireSteps(input.curvatureSteps, 30)
  const prepared = prepareSection({
    section: input.section,
    materials: input.materials,
    ...(input.fiber === undefined ? {} : { fiber: input.fiber }),
  })
  // PM 需要每种材料有强度上界；elastic 没有 → 显式拒绝（不拿弹性外推当承载力）。
  const missingStrength: string[] = []
  for (const summary of prepared.summaries) {
    const model = prepared.models.get(summary.materialId)
    if (
      model === undefined ||
      model.compressiveStrength === undefined ||
      model.tensileStrength === undefined
    ) {
      missingStrength.push(`${summary.name}（${summary.materialId}，${summary.kind}）`)
    }
  }
  if (missingStrength.length > 0) {
    throw new Error(
      `PM 相关曲线需要每种材料都有强度参数，以下材料没有：${missingStrength.join('、')}；` +
        'elastic 本构没有极限强度，请改用 steel-plastic / concrete-confined。',
    )
  }
  const angles =
    input.angles === undefined
      ? [0]
      : input.angles.map((angle) =>
          requireFiniteNumber('pmInteraction', 'angles[]', angle),
        )
  if (angles.length === 0) {
    throw new Error('pmInteraction 的 angles 不能是空数组：至少要有一个弯曲方向。')
  }

  const firstAngle = angles[0]
  const data = leverDataOf(prepared, firstAngle ?? 0)
  const range = uniformAxialRange(prepared, data)
  if (!(range.compression > 0) && !(range.tension > 0)) {
    throw new Error(
      'PM 相关曲线失败：本构参数下均匀应变能到达的轴力范围为零（截面无法承受任何轴力）。',
    )
  }
  const levels =
    input.axialForces === undefined
      ? defaultAxialLevels(range)
      : input.axialForces.map((force) =>
          requireFiniteNumber('pmInteraction', 'axialForces[]', force),
        )
  if (levels.length === 0) {
    throw new Error('pmInteraction 的 axialForces 不能是空数组。')
  }
  const curvatureMax =
    input.curvatureMax === undefined
      ? undefined
      : requirePositive('pmInteraction', 'curvatureMax', input.curvatureMax)

  const points: PmPoint[] = []
  for (const angle of angles) {
    const angleData = angle === firstAngle ? data : leverDataOf(prepared, angle)
    for (const axialForce of levels) {
      let result: SweepResult
      try {
        result = sweep(prepared, angleData, {
          axialForce,
          tolerance,
          steps,
          ...(curvatureMax === undefined ? {} : { curvatureMax }),
          allowYieldDetection: false,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(
          `PM 相关曲线在角度 ${describeValue(angle)}、轴力 ${describeValue(axialForce)} kN 处失败：` +
            message,
        )
      }
      // 取峰值点的弯矩/曲率/状态。
      let peak: MomentCurvaturePoint | undefined
      let magnitude = -1
      for (const point of result.points) {
        if (Math.abs(point.moment) > magnitude) {
          magnitude = Math.abs(point.moment)
          peak = point
        }
      }
      if (peak === undefined) {
        throw new Error(
          `PM 相关曲线在轴力 ${describeValue(axialForce)} kN 处没有得到任何曲率点。`,
        )
      }
      points.push({
        axialForce,
        moment: peak.moment,
        curvature: peak.curvature,
        angle,
        state: peak.state,
      })
    }
  }

  return {
    points,
    angles,
    axialForceLevels: levels,
    compressionCapacity: range.compression,
    tensionCapacity: range.tension,
    section: geometrySummary(prepared.fiber),
    materialModels: prepared.summaries,
  }
}

/** 缺省轴力水平：N=0 纯弯 + 4 个受压水平 + 2 个受拉水平（拉正压负）。 */
function defaultAxialLevels(
  range: { readonly compression: number; readonly tension: number },
): readonly number[] {
  const levels: number[] = [0]
  for (const fraction of [0.2, 0.4, 0.6, 0.8]) {
    if (range.compression > 0) levels.push(-fraction * range.compression)
  }
  for (const fraction of [0.3, 0.6]) {
    if (range.tension > 0) levels.push(fraction * range.tension)
  }
  return levels
}

/** 便捷入口：只算 PM 曲线的最大/最小轴力水平（界面显示"轴压/轴拉上界"用）。 */
export function axialRange(
  section: FrameSection,
  materials: MaterialTable,
  options: { readonly directionAngle?: number; readonly fiber?: FiberDiscretization } = {},
): { readonly compression: number; readonly tension: number } {
  const prepared = prepareSection({
    section,
    materials,
    ...(options.fiber === undefined ? {} : { fiber: options.fiber }),
  })
  const angle = options.directionAngle ?? 0
  const data = leverDataOf(prepared, angle)
  return uniformAxialRange(prepared, data)
}
