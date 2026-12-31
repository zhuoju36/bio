/**
 * 截面**纤维离散**：把 v8 `FrameSection.parts` 拆成一组带位置的纤维
 * `{area, y, z, materialId, role}`，供 `moment-curvature.ts` 做积分。
 *
 * ## 坐标与单位（改这里必须同步改 `section-shapes.ts` 的坐标约定）
 *
 * - **`y` 是截面高度方向**（v 轴 / h 方向），`z` 是宽度方向（u 轴 / b 方向）；
 *   弯曲绕宽度轴发生，应变沿 `y` 线性（`moment-curvature.ts` 的约定）。
 * - `part.offset` 的文档口径是 `[Δb, Δh]`（宽、高），所以落到纤维坐标是
 *   **`z += offset[0]`、`y += offset[1]`**——顺序与文档相反，这里必须写清楚。
 * - 单位：长度 m、面积 m²、应力 kPa。于是 `应力 × 面积 = kN`、
 *   `kN × m = kN·m`，截面分析全程不做单位换算。
 *
 * ## 离散方法：**保矩带（moment-preserving band）**
 *
 * 每个 part 先按几何拆成若干**水平带**（矩形带，或圆/圆环的弧形带），
 * 再沿高度把每条带切成若干子带。对每条子带，用**精确**的一阶/二阶矩
 * （`A、∫y dA、∫y² dA、∫z² dA`）反推 4 根纤维的位置与面积：
 *
 * ```
 * yc = ∫y dA / A,  zc = ∫z dA / A
 * dy = √( (∫y² dA − A·yc²) / A )      （带内自身的 y 向回转半径）
 * dz = √( (∫z² dA − A·zc²) / A )      （带内自身的 z 向回转半径）
 * 纤维：(yc ± dy, zc ± dz)，每根面积 A/4
 * ```
 *
 * 这组纤维对 `A、∫y dA、∫y² dA、∫z² dA` 是**恒等**的（2×2 张量积的
 * 两点 Gauss 积分），所以：
 *
 *  - **纤维积出的 A / Iu / Iv 与 `section-shapes` 的解析值同量级于机器精度**
 *    （矩形带本来就是精确矩形；圆/环带用解析扇形/圆缺公式，见
 *    {@link arcBandMoments}），不是"加密才收敛"的近似；
 *  - 沿高度切子带只影响**非线性应力**（屈服后）的积分分辨率与"最远纤维"
 *    的采样密度，不影响弹性刚度；
 *  - 纤维位置在子带内部（`±dy ≈ ±0.29·h_sub`），因此**极限应变判定不能只看
 *    纤维**：`FiberSection.edges` 单独给出每个 part 的真实上下边缘
 *    （面积 0，只做应变判定、不参与求和）。
 *
 * ## 厚度/宽度方向为什么也放 2 个 Gauss 点
 *
 * 单轴弯曲下应变只随 `y` 变，`z` 位置对结果没有影响；但（1）报告里的 `Iv`
 * 要与解析值对上，（2）以后做双向弯曲要直接复用这份纤维。每条子带在 `z`
 * 向等分成 `nZ` 个格子、每格再放 2 个 Gauss 点，`Iv` 因此**精确**，同时
 * 保留 `2·nZ` 个 z 采样位置。
 *
 * ## 默认密度与收敛
 *
 * 默认每个 part 沿高度 40 层、`z` 向 2 格 ⇒ `40 × 2 × 4 = 320` 根纤维（落在
 * 任务要求的 200–400 内）。`part.fiber = {nY, nZ}` 可逐 part 覆盖。实测：
 * 把 `nY` 从 20 加到 80，矩形/工字形截面的峰值弯矩变化 < 0.05%（见
 * `fiber-section.test.ts` 与 `moment-curvature.test.ts` 的收敛用例）。
 *
 * ## 为什么没有"按矩形近似"
 *
 * 不认识的形状 / 畸形的 part / 找不到材料，一律**显式抛错**。按矩形等效会
 * 让刚度、屈服弯矩和极限曲率同时错而界面不报错——那比算不出来更糟。
 *
 * ## 钢筋按点纤维处理
 *
 * `rebar-layer` 每根钢筋一根纤维，**不记钢筋自身惯性矩** `πd⁴/64`：对 25 mm
 * 钢筋、0.22 m 保护层距离，自身惯性矩只占截面 `Iu` 的约 `7e-8`（相对量），
 * 而"一根钢筋拆成 4 根点纤维"会让钢筋位置出现 0.29d 的系统偏移——后者比前者
 * 大五个量级。需要精确到钢筋自身惯性的场合（如纯钢筋束的扭转），请用
 * `section-props.ts` 的解析口径，不要用本模块的纤维。
 */

import type {
  FiberDiscretization,
  FrameSection,
  SectionPart,
  SectionRole,
  StructMaterial,
} from './document.ts'

/** 每个 part 沿高度的缺省纤维层数（成对 Gauss 点 ⇒ 2·nY 个应变水平）。 */
export const DEFAULT_FIBER_LAYERS = 40

/** 每个子带沿宽度的缺省格子数（每格 2 个 Gauss 点）。 */
export const DEFAULT_FIBER_COLUMNS = 2

/** 材料表：`Map` 或按 id 索引的普通对象（文档导出/浏览器桥接常用后者）。 */
export type MaterialTable =
  | ReadonlyMap<string, StructMaterial>
  | Readonly<Record<string, StructMaterial>>

/** 一根纤维：位置（截面参考点为原点，米）+ 面积（m²）+ 材料。 */
export interface Fiber {
  /** 面积（m²）。 */
  readonly area: number
  /** 高度方向坐标（m）。 */
  readonly y: number
  /** 宽度方向坐标（m）。 */
  readonly z: number
  readonly materialId: string
  readonly role: SectionRole
  /** 所属 part（追溯用；不参与积分）。 */
  readonly partId: string
}

/**
 * part 的**真实边缘**（面积 0，只用于应变判定）。
 *
 * 纤维位于子带内部的 Gauss 点，最外侧纤维距几何边缘约 `0.29·h_sub`；材料
 * 极限应变（混凝土 `ecu`、钢材 `epsU`）必须按真实边缘判定，否则极限曲率会
 * 系统性偏大。`z` 不参与单轴应变，给 0。
 */
export interface FiberEdge {
  readonly y: number
  readonly materialId: string
  readonly role: SectionRole
  readonly partId: string
  /** `min` = 该 part 的最低边缘，`max` = 最高边缘。 */
  readonly side: 'min' | 'max'
}

/** 一个 part 的离散结果（调试/报告用）。 */
export interface FiberPartSummary {
  readonly partId: string
  readonly shape: string
  readonly materialId: string
  readonly role: SectionRole
  /** 纤维根数。 */
  readonly fibers: number
  /** 解析面积（m²，与纤维和值一致）。 */
  readonly area: number
  /** 该 part 在截面坐标下的 y 包络（含 offset，米）。 */
  readonly yMin: number
  readonly yMax: number
  readonly zMin: number
  readonly zMax: number
}

/** 纤维截面的汇总（积分量全部是**绕自身形心**的截面二次矩）。 */
export interface FiberSection {
  readonly fibers: readonly Fiber[]
  readonly edges: readonly FiberEdge[]
  readonly parts: readonly FiberPartSummary[]
  /** 总面积（m²）。 */
  readonly area: number
  /** 面积形心（m，截面参考点为原点）。 */
  readonly centroidY: number
  readonly centroidZ: number
  /** 绕形心第 2 轴 v（高度方向）的惯性矩 `∫(z−cz)² dA`（m⁴，SAP `I22`）。 */
  readonly Iv: number
  /** 绕形心第 3 轴 w（宽度方向）的惯性矩 `∫(y−cy)² dA`（m⁴，SAP `I33`）。 */
  readonly Iw: number
  /** 形心惯性积 `∫(y−cy)(z−cz) dA`（m⁴；轴对齐的 part 分解下为 0）。 */
  readonly Ivw: number
  /** y 包络（m，截面坐标）。 */
  readonly yMin: number
  readonly yMax: number
  readonly zMin: number
  readonly zMax: number
  /** 每种材料的面积合计（m²；PM 曲线的轴压上界估算用）。 */
  readonly materialAreas: ReadonlyMap<string, number>
}

/** `fiberSection` 的输入。 */
export interface FiberSectionInput {
  readonly section: FrameSection
  readonly materials: MaterialTable
  /** 全局缺省覆盖（各 part 的 `part.fiber` 优先）。 */
  readonly fiber?: FiberDiscretization
}

/* ─────────────────────────── 通用校验 ─────────────────────────── */

function describeValue(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : String(value)
  if (typeof value === 'string') return `'${value}'`
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (Array.isArray(value)) return `数组(${value.length})`
  if (typeof value === 'object') return '对象'
  return String(value)
}

/** 正有限数（尺寸/材料参数）。 */
function requirePositive(label: string, name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} 的 ${name}=${describeValue(value)} 非法：必须是有限正数（米）。`)
  }
  return value
}

/** 有限数（坐标 / 偏移）。 */
function requireFinite(label: string, name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} 的 ${name}=${describeValue(value)} 非法：必须是有限数（米）。`)
  }
  return value
}

/** 正整数（离散层数）。 */
function requirePositiveInteger(label: string, name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} 的 ${name}=${describeValue(value)} 非法：必须是正整数。`)
  }
  return value
}

/** 材料表统一成 `Map`（重复 id 显式报错，不静默后者覆盖前者）。 */
export function normalizeMaterialTable(materials: MaterialTable): Map<string, StructMaterial> {
  const map = new Map<string, StructMaterial>()
  if (materials instanceof Map) {
    for (const [id, material] of materials) map.set(id, material)
    return map
  }
  if (materials === null || typeof materials !== 'object') {
    throw new Error(
      `材料表必须是 Map 或按 id 索引的对象，实际 ${describeValue(materials)}；` +
        '截面分析需要按 part.materialId 查材料。',
    )
  }
  for (const [id, material] of Object.entries(materials)) {
    map.set(id, material)
  }
  return map
}

/* ─────────────────────── 带分解（几何） ─────────────────────── */

/** 矩形带（米，截面局部坐标，未平移到 part 形心）。 */
interface RectBand {
  readonly kind: 'rect'
  readonly y0: number
  readonly y1: number
  readonly z0: number
  readonly z1: number
}

/**
 * 弧形带：`z` 向关于 0 对称的圆 / 圆环的水平切片（米）。
 *
 * 切片 `y ∈ [y0,y1]`，外半径 `radius`、内半径 `innerRadius`（实心圆为 0）。
 */
interface ArcBand {
  readonly kind: 'arc'
  readonly y0: number
  readonly y1: number
  readonly radius: number
  readonly innerRadius: number
}

type Band = RectBand | ArcBand

/** 一条带（或子带）的精确积分量（关于截面局部原点，未平移）。 */
interface BandMoments {
  readonly area: number
  readonly momentY: number
  readonly momentY2: number
  readonly momentZ: number
  readonly momentZ2: number
}

/** 矩形带的精确积分量。 */
function rectBandMoments(band: RectBand): BandMoments {
  const height = band.y1 - band.y0
  const width = band.z1 - band.z0
  const area = width * height
  const yc = (band.y0 + band.y1) / 2
  const zc = (band.z0 + band.z1) / 2
  return {
    area,
    momentY: area * yc,
    momentY2: area * (yc * yc + (height * height) / 12),
    momentZ: area * zc,
    momentZ2: area * (zc * zc + (width * width) / 12),
  }
}

/** 把 `y` 夹到 `[−r, r]` 内（`asin` 的定义域）。 */
function clampRadius(y: number, r: number): number {
  if (y <= -r) return -r
  if (y >= r) return r
  return y
}

/** `∫ 2√(r²−y²) dy` 的原函数（圆缺面积）。 */
function circleAreaPrimitive(r: number, y: number): number {
  const clamped = clampRadius(y, r)
  return clamped * Math.sqrt(Math.max(0, r * r - clamped * clamped)) + r * r * Math.asin(clamped / r)
}

/** `∫ y·2√(r²−y²) dy` 的原函数（圆缺一阶矩）。 */
function circleFirstMomentPrimitive(r: number, y: number): number {
  const clamped = clampRadius(y, r)
  const rest = Math.max(0, r * r - clamped * clamped)
  return (-2 / 3) * Math.pow(rest, 1.5)
}

/** `∫ y²·2√(r²−y²) dy` 的原函数（圆缺二阶矩）。 */
function circleSecondMomentPrimitive(r: number, y: number): number {
  const clamped = clampRadius(y, r)
  const theta = Math.asin(clamped / r)
  // 推导：y = r·sinθ ⇒ 被积函数 = r⁴/4·(θ − sin4θ/4)。
  return (r ** 4 / 4) * (theta - Math.sin(4 * theta) / 4)
}

/** `∫ (r²−y²)^{3/2} dy` 的原函数（圆缺对 z 的二次矩）。 */
function circleZSecondMomentPrimitive(r: number, y: number): number {
  const clamped = clampRadius(y, r)
  const rest = Math.max(0, r * r - clamped * clamped)
  const theta = Math.asin(clamped / r)
  return (
    (clamped / 8) * (5 * r * r - 2 * clamped * clamped) * Math.sqrt(rest) +
    (3 * r ** 4 / 8) * theta
  )
}

/**
 * 弧形带（圆 / 圆环水平切片）的精确积分量。
 *
 * 外圆减去内圆；内圆只在 `|y| ≤ innerRadius` 存在，越界部分自动被夹掉：
 *
 * ```
 * A   = ∫ 2√(r²−y²) dy
 * ∫y  = ∫ y·2√(r²−y²) dy
 * ∫y² = ∫ y²·2√(r²−y²) dy
 * ∫z² = ∫ (2√(r²−y²))³/12 dy = (2/3)∫(r²−y²)^{3/2} dy
 * ```
 *
 * 公差：这些原函数都是闭式，数值上只有浮点舍入误差（相对 <1e-14）。
 */
function arcBandMoments(band: ArcBand): BandMoments {
  const outer = band.radius
  const inner = band.innerRadius
  const y0 = clampRadius(band.y0, outer)
  const y1 = clampRadius(band.y1, outer)
  if (!(y1 > y0)) {
    return { area: 0, momentY: 0, momentY2: 0, momentZ: 0, momentZ2: 0 }
  }
  const outerArea = circleAreaPrimitive(outer, y1) - circleAreaPrimitive(outer, y0)
  const outerY = circleFirstMomentPrimitive(outer, y1) - circleFirstMomentPrimitive(outer, y0)
  const outerY2 =
    circleSecondMomentPrimitive(outer, y1) - circleSecondMomentPrimitive(outer, y0)
  const outerZ2 =
    (2 / 3) * (circleZSecondMomentPrimitive(outer, y1) - circleZSecondMomentPrimitive(outer, y0))

  let innerArea = 0
  let innerY = 0
  let innerY2 = 0
  let innerZ2 = 0
  if (inner > 0) {
    const iy0 = Math.max(y0, -inner)
    const iy1 = Math.min(y1, inner)
    if (iy1 > iy0) {
      innerArea = circleAreaPrimitive(inner, iy1) - circleAreaPrimitive(inner, iy0)
      innerY = circleFirstMomentPrimitive(inner, iy1) - circleFirstMomentPrimitive(inner, iy0)
      innerY2 =
        circleSecondMomentPrimitive(inner, iy1) - circleSecondMomentPrimitive(inner, iy0)
      innerZ2 =
        (2 / 3) *
        (circleZSecondMomentPrimitive(inner, iy1) - circleZSecondMomentPrimitive(inner, iy0))
    }
  }
  return {
    area: outerArea - innerArea,
    momentY: outerY - innerY,
    momentY2: outerY2 - innerY2,
    momentZ: 0,
    momentZ2: outerZ2 - innerZ2,
  }
}

function bandMoments(band: Band): BandMoments {
  return band.kind === 'rect' ? rectBandMoments(band) : arcBandMoments(band)
}

/** 带的一个 y 端点（用于边缘与几何包络）。 */
function bandYRange(band: Band): readonly [number, number] {
  return [band.y0, band.y1]
}

/* ─────────────────────── part → 带 ─────────────────────── */

/** part 的几何分解结果（截面局部坐标，尚未平移到 part 形心）。 */
interface PartBands {
  readonly bands: readonly Band[]
  /** part 自身形心（原始几何坐标，米）：`y` 高度、`z` 宽度。 */
  readonly centroid: { readonly y: number; readonly z: number }
  /** 原始几何 y / z 包络。 */
  readonly yMin: number
  readonly yMax: number
  readonly zMin: number
  readonly zMax: number
}

function partLabel(part: SectionPart): string {
  return `part ${part.id}（${part.shape}）`
}

function requireOffset(part: SectionPart): readonly [number, number] {
  const offset = part.offset
  if (offset === undefined) return [0, 0]
  const label = partLabel(part)
  if (!Array.isArray(offset) || offset.length !== 2) {
    throw new Error(
      `${label} 的 offset=${describeValue(offset)} 非法：必须是 2 个有限数 [Δb, Δh]（米）。`,
    )
  }
  return [requireFinite(label, 'offset[0]', offset[0]), requireFinite(label, 'offset[1]', offset[1])]
}

/**
 * 把一个 part 拆成水平带，并给出 part 自身形心与包络。
 *
 * 每个形状的拆法与 `section-shapes.ts` 的**塑性截面模量矩形分解**一致
 * （同一套名义尺寸、同一套坐标方向），所以纤维积分能与解析公式逐位对上：
 *
 * | shape | 拆法 | 原始形心 y（自底边） |
 * |---|---|---|
 * | `rect` / `box` / `rect-tube` | 1 或 4 条矩形 | `h/2` |
 * | `I` | 上下翼缘（各自宽 / 厚）+ 腹板 | 等翼缘 `h/2`；不等翼缘按面积一次矩 |
 * | `tee` | 翼缘 + 腹板 | `[bf·tf·(h−tf/2) + hw·tw·(hw/2)] / A` |
 * | `channel` | 上下翼缘 + 腹板（腹板在 z=0 侧） | `h/2` |
 * | `angle` | 水平肢 + 竖肢（外角在原点） | `[a·t·(a/2) + (b−t)·t·(t/2)] / A` |
 * | `zed` | 三块矩形（点对称，几何中心即形心） | `0` |
 * | `circle` / `circle-tube` | 1 条弧形带 | `0`（几何关于 0 对称） |
 *
 * `rebar-layer` 不走带分解：每根钢筋一根纤维（面积 πd²/4）。
 */
function partBands(part: SectionPart): PartBands | undefined {
  const label = partLabel(part)
  switch (part.shape) {
    case 'rect': {
      const width = requirePositive(label, 'width', part.width)
      const height = requirePositive(label, 'height', part.height)
      return {
        bands: [{ kind: 'rect', y0: 0, y1: height, z0: -width / 2, z1: width / 2 }],
        centroid: { y: height / 2, z: 0 },
        yMin: 0,
        yMax: height,
        zMin: -width / 2,
        zMax: width / 2,
      }
    }
    case 'circle': {
      const diameter = requirePositive(label, 'diameter', part.diameter)
      const radius = diameter / 2
      return {
        bands: [{ kind: 'arc', y0: -radius, y1: radius, radius, innerRadius: 0 }],
        centroid: { y: 0, z: 0 },
        yMin: -radius,
        yMax: radius,
        zMin: -radius,
        zMax: radius,
      }
    }
    case 'circle-tube': {
      const outer = requirePositive(label, 'outer', part.outer)
      const thickness = requirePositive(label, 'thickness', part.thickness)
      const radius = outer / 2
      const innerRadius = radius - thickness
      if (innerRadius < 0) {
        throw new Error(
          `${label} 的壁厚 ${thickness} m 超过外半径 ${radius} m：内径为负，不是圆管。`,
        )
      }
      return {
        bands: [{ kind: 'arc', y0: -radius, y1: radius, radius, innerRadius }],
        centroid: { y: 0, z: 0 },
        yMin: -radius,
        yMax: radius,
        zMin: -radius,
        zMax: radius,
      }
    }
    case 'rect-tube': {
      const width = requirePositive(label, 'outer', part.outer)
      const height = requirePositive(label, 'height', part.height ?? part.outer)
      const thickness = requirePositive(label, 'thickness', part.thickness)
      return rectTubeBands(label, width, height, thickness)
    }
    case 'box': {
      const width = requirePositive(label, 'width', part.width)
      const height = requirePositive(label, 'height', part.height)
      const thickness = requirePositive(label, 'wallThickness', part.wallThickness)
      return rectTubeBands(label, width, height, thickness)
    }
    case 'I': {
      const height = requirePositive(label, 'height', part.height)
      const flangeWidth = requirePositive(label, 'flangeWidth', part.flangeWidth)
      const webThickness = requirePositive(label, 'webThickness', part.webThickness)
      const flangeThickness = requirePositive(label, 'flangeThickness', part.flangeThickness)
      const bottomFlangeWidth = requirePositive(
        label,
        'bottomFlangeWidth',
        part.bottomFlangeWidth,
      )
      const bottomFlangeThickness = requirePositive(
        label,
        'bottomFlangeThickness',
        part.bottomFlangeThickness,
      )
      const webHeight = height - flangeThickness - bottomFlangeThickness
      if (webHeight <= 0) {
        throw new Error(
          `${label} 的腹板净高 h − tf − tfb = ${webHeight.toFixed(6)} m ≤ 0：上下翼缘厚之和超过截面高。`,
        )
      }
      const topFlangeArea = flangeWidth * flangeThickness
      const bottomFlangeArea = bottomFlangeWidth * bottomFlangeThickness
      const webArea = webThickness * webHeight
      const area = topFlangeArea + bottomFlangeArea + webArea
      // 上下翼缘完全相同（v9 的等翼缘 I）时沿用精确的 h/2，保证与旧实现逐位一致；
      // 不等翼缘按各板件面积一次矩求真实形心。
      const symmetric =
        flangeWidth === bottomFlangeWidth && flangeThickness === bottomFlangeThickness
      const centroidY = symmetric
        ? height / 2
        : (bottomFlangeArea * (bottomFlangeThickness / 2) +
            webArea * (bottomFlangeThickness + webHeight / 2) +
            topFlangeArea * (height - flangeThickness / 2)) /
          area
      const halfWidth = Math.max(flangeWidth, bottomFlangeWidth) / 2
      return {
        bands: [
          {
            kind: 'rect',
            y0: 0,
            y1: bottomFlangeThickness,
            z0: -bottomFlangeWidth / 2,
            z1: bottomFlangeWidth / 2,
          },
          {
            kind: 'rect',
            y0: height - flangeThickness,
            y1: height,
            z0: -flangeWidth / 2,
            z1: flangeWidth / 2,
          },
          {
            kind: 'rect',
            y0: bottomFlangeThickness,
            y1: height - flangeThickness,
            z0: -webThickness / 2,
            z1: webThickness / 2,
          },
        ],
        centroid: { y: centroidY, z: 0 },
        yMin: 0,
        yMax: height,
        zMin: -halfWidth,
        zMax: halfWidth,
      }
    }
    case 'tee': {
      const height = requirePositive(label, 'height', part.height)
      const flangeWidth = requirePositive(label, 'flangeWidth', part.flangeWidth)
      const webThickness = requirePositive(label, 'webThickness', part.webThickness)
      const flangeThickness = requirePositive(label, 'flangeThickness', part.flangeThickness)
      const webHeight = height - flangeThickness
      if (webHeight <= 0) {
        throw new Error(
          `${label} 的腹板净高 h − tf = ${webHeight.toFixed(6)} m ≤ 0：翼缘厚超过截面高。`,
        )
      }
      const flangeArea = flangeWidth * flangeThickness
      const webArea = webHeight * webThickness
      const area = flangeArea + webArea
      const centroidY =
        (flangeArea * (height - flangeThickness / 2) + webArea * (webHeight / 2)) / area
      return {
        bands: [
          {
            kind: 'rect',
            y0: webHeight,
            y1: height,
            z0: -flangeWidth / 2,
            z1: flangeWidth / 2,
          },
          {
            kind: 'rect',
            y0: 0,
            y1: webHeight,
            z0: -webThickness / 2,
            z1: webThickness / 2,
          },
        ],
        centroid: { y: centroidY, z: 0 },
        yMin: 0,
        yMax: height,
        zMin: -flangeWidth / 2,
        zMax: flangeWidth / 2,
      }
    }
    case 'channel': {
      const height = requirePositive(label, 'height', part.height)
      const flangeWidth = requirePositive(label, 'flangeWidth', part.flangeWidth)
      const webThickness = requirePositive(label, 'webThickness', part.webThickness)
      const flangeThickness = requirePositive(label, 'flangeThickness', part.flangeThickness)
      const webHeight = height - 2 * flangeThickness
      if (webHeight <= 0) {
        throw new Error(
          `${label} 的腹板净高 h − 2·tf = ${webHeight.toFixed(6)} m ≤ 0：翼缘厚超过截面高。`,
        )
      }
      if (flangeWidth < webThickness) {
        throw new Error(
          `${label} 的翼缘宽 b=${flangeWidth} m 小于腹板厚 tw=${webThickness} m：翼缘伸不出腹板。`,
        )
      }
      const webArea = webHeight * webThickness
      const flangeArea = flangeWidth * flangeThickness
      const area = webArea + 2 * flangeArea
      const centroidZ = (webArea * (webThickness / 2) + 2 * flangeArea * (flangeWidth / 2)) / area
      return {
        bands: [
          { kind: 'rect', y0: 0, y1: flangeThickness, z0: 0, z1: flangeWidth },
          {
            kind: 'rect',
            y0: height - flangeThickness,
            y1: height,
            z0: 0,
            z1: flangeWidth,
          },
          {
            kind: 'rect',
            y0: flangeThickness,
            y1: height - flangeThickness,
            z0: 0,
            z1: webThickness,
          },
        ],
        centroid: { y: height / 2, z: centroidZ },
        yMin: 0,
        yMax: height,
        zMin: 0,
        zMax: flangeWidth,
      }
    }
    case 'angle': {
      const legA = requirePositive(label, 'legA', part.legA)
      const legB = requirePositive(label, 'legB', part.legB)
      const thickness = requirePositive(label, 'thickness', part.thickness)
      if (legA < thickness || legB < thickness) {
        throw new Error(
          `${label} 的肢长 a=${legA}、b=${legB} 必须不小于肢厚 t=${thickness}。`,
        )
      }
      const area = thickness * (legA + legB - thickness)
      const centroidZ =
        (legA * thickness * (thickness / 2) + (legB - thickness) * thickness * ((legB + thickness) / 2)) /
        area
      const centroidY =
        (legA * thickness * (legA / 2) + (legB - thickness) * thickness * (thickness / 2)) / area
      return {
        bands: [
          // 水平肢（y∈[0,t]）与竖肢（y∈[t,a]）**不重叠**：外角重叠区归水平肢。
          { kind: 'rect', y0: 0, y1: thickness, z0: 0, z1: legB },
          { kind: 'rect', y0: thickness, y1: legA, z0: 0, z1: thickness },
        ],
        centroid: { y: centroidY, z: centroidZ },
        yMin: 0,
        yMax: legA,
        zMin: 0,
        zMax: legB,
      }
    }
    case 'zed': {
      const height = requirePositive(label, 'height', part.height)
      const flangeWidth = requirePositive(label, 'flangeWidth', part.flangeWidth)
      const webThickness = requirePositive(label, 'webThickness', part.webThickness)
      const flangeThickness = requirePositive(label, 'flangeThickness', part.flangeThickness)
      const webHeight = height - 2 * flangeThickness
      if (webHeight <= 0) {
        throw new Error(
          `${label} 的腹板净高 h − 2·tf = ${webHeight.toFixed(6)} m ≤ 0：翼缘厚超过截面高。`,
        )
      }
      if (flangeWidth < webThickness) {
        throw new Error(
          `${label} 的翼缘宽 b=${flangeWidth} m 小于腹板厚 tw=${webThickness} m：翼缘伸不出腹板。`,
        )
      }
      const halfHeight = height / 2
      const halfWeb = webHeight / 2
      return {
        bands: [
          // 腹板居中、上翼缘向 +z、下翼缘向 −z（与 section-shapes 的 zed 一致）。
          {
            kind: 'rect',
            y0: -halfWeb,
            y1: halfWeb,
            z0: -webThickness / 2,
            z1: webThickness / 2,
          },
          {
            kind: 'rect',
            y0: halfWeb,
            y1: halfHeight,
            z0: -webThickness / 2,
            z1: flangeWidth - webThickness / 2,
          },
          {
            kind: 'rect',
            y0: -halfHeight,
            y1: -halfWeb,
            z0: webThickness / 2 - flangeWidth,
            z1: webThickness / 2,
          },
        ],
        centroid: { y: 0, z: 0 },
        yMin: -halfHeight,
        yMax: halfHeight,
        zMin: webThickness / 2 - flangeWidth,
        zMax: flangeWidth - webThickness / 2,
      }
    }
    case 'rebar-layer':
      return undefined
    default: {
      const shape = (part as { readonly shape?: unknown }).shape
      throw new Error(
        `截面的 part 形状 ${describeValue(shape)} 没有纤维离散（可用：rect / circle / ` +
          `circle-tube / rect-tube / box / I / tee / channel / angle / zed / rebar-layer）；` +
          '本模块按显式失败处理，不按矩形近似。',
      )
    }
  }
}

/** 方管 / 箱形的 4 条矩形带（上/下翼缘 + 左右腹板，互不重叠）。 */
function rectTubeBands(
  label: string,
  width: number,
  height: number,
  thickness: number,
): PartBands {
  const innerWidth = width - 2 * thickness
  const innerHeight = height - 2 * thickness
  if (innerWidth <= 0 || innerHeight <= 0) {
    throw new Error(
      `${label} 的内净尺寸 b−2t=${innerWidth.toFixed(6)}、h−2t=${innerHeight.toFixed(6)} m ` +
        '必须 > 0（壁厚过大）。',
    )
  }
  return {
    bands: [
      { kind: 'rect', y0: height - thickness, y1: height, z0: -width / 2, z1: width / 2 },
      { kind: 'rect', y0: 0, y1: thickness, z0: -width / 2, z1: width / 2 },
      {
        kind: 'rect',
        y0: thickness,
        y1: height - thickness,
        z0: -width / 2,
        z1: -width / 2 + thickness,
      },
      {
        kind: 'rect',
        y0: thickness,
        y1: height - thickness,
        z0: width / 2 - thickness,
        z1: width / 2,
      },
    ],
    centroid: { y: height / 2, z: 0 },
    yMin: 0,
    yMax: height,
    zMin: -width / 2,
    zMax: width / 2,
  }
}

/* ─────────────────────── 子带与纤维 ─────────────────────── */

/** 离散密度（已按 part 解析出 nY / nZ）。 */
interface Density {
  readonly layers: number
  readonly columns: number
}

function densityOf(part: SectionPart, fallback: FiberDiscretization | undefined): Density {
  const own = part.fiber
  const layers = requirePositiveInteger(
    `${partLabel(part)} 的 fiber.nY`,
    'nY',
    own?.nY ?? fallback?.nY ?? DEFAULT_FIBER_LAYERS,
  )
  const columns = requirePositiveInteger(
    `${partLabel(part)} 的 fiber.nZ`,
    'nZ',
    own?.nZ ?? fallback?.nZ ?? DEFAULT_FIBER_COLUMNS,
  )
  return { layers, columns }
}

/** 按高度比例把总层数分给各条带（每条至少 1 层）。 */
function allocateLayers(bands: readonly Band[], layers: number): readonly number[] {
  const heights = bands.map((band) => {
    const [y0, y1] = bandYRange(band)
    return y1 - y0
  })
  const total = heights.reduce((sum, height) => sum + height, 0)
  if (!(total > 0)) {
    throw new Error('纤维离散失败：part 的几何高度合计为 0，无法分层。')
  }
  const raw = heights.map((height) => (layers * height) / total)
  const allocated = raw.map((value) => Math.max(1, Math.round(value)))
  return allocated
}

/** 把一条带沿高度切成长度相等的子带。 */
function splitBand(band: Band, count: number): Band[] {
  const [y0, y1] = bandYRange(band)
  const result: Band[] = []
  for (let index = 0; index < count; index++) {
    const a = y0 + ((y1 - y0) * index) / count
    const b = y0 + ((y1 - y0) * (index + 1)) / count
    if (band.kind === 'rect') {
      result.push({ kind: 'rect', y0: a, y1: b, z0: band.z0, z1: band.z1 })
    } else {
      result.push({
        kind: 'arc',
        y0: a,
        y1: b,
        radius: band.radius,
        innerRadius: band.innerRadius,
      })
    }
  }
  return result
}

/** 一条子带的保矩纤维（4·columns 根，见文件头推导）。 */
function bandFibers(
  moments: BandMoments,
  columns: number,
  materialId: string,
  role: SectionRole,
  partId: string,
): Fiber[] {
  const { area } = moments
  if (!(area > 0)) {
    throw new Error(
      `纤维离散失败：part ${partId} 出现面积为 ${describeValue(area)} 的子带；` +
        '请检查尺寸是否为正、子带是否退化。',
    )
  }
  const centroidY = moments.momentY / area
  const centroidZ = moments.momentZ / area
  const ownY2 = Math.max(0, moments.momentY2 - area * centroidY * centroidY)
  const ownZ2 = Math.max(0, moments.momentZ2 - area * centroidZ * centroidZ)
  const dy = Math.sqrt(ownY2 / area)
  const effectiveWidth = Math.sqrt((12 * ownZ2) / area)
  const cellWidth = effectiveWidth / columns
  const dz = cellWidth / (2 * Math.sqrt(3))
  const fiberArea = area / (4 * columns)
  const fibers: Fiber[] = []
  for (let cell = 0; cell < columns; cell++) {
    const cellCenter = centroidZ - effectiveWidth / 2 + cellWidth * (cell + 0.5)
    for (const zSign of [-1, 1]) {
      for (const ySign of [-1, 1]) {
        fibers.push({
          area: fiberArea,
          y: centroidY + ySign * dy,
          z: cellCenter + zSign * dz,
          materialId,
          role,
          partId,
        })
      }
    }
  }
  return fibers
}

/* ─────────────────────────── 入口 ─────────────────────────── */

/**
 * 把 v8 截面离散成纤维。
 *
 * @throws 截面没有 part、part 形状未知、尺寸非正、`part.materialId` 在材料表里
 *   找不到、`fiber.nY/nZ` 非正整数时**显式抛错**（不按矩形近似、不静默跳过）。
 */
export function fiberSection(input: FiberSectionInput): FiberSection {
  const { section } = input
  if (section === null || typeof section !== 'object') {
    throw new Error(`fiberSection 需要 FrameSection，实际 ${describeValue(section)}。`)
  }
  if (!Array.isArray(section.parts) || section.parts.length === 0) {
    throw new Error(
      `截面 ${describeValue(section.id)}（${describeValue(section.name)}）没有任何 part：` +
        '纤维离散需要至少一个 part。',
    )
  }
  const materials = normalizeMaterialTable(input.materials)
  const fibers: Fiber[] = []
  const edges: FiberEdge[] = []
  const summaries: FiberPartSummary[] = []
  const materialAreas = new Map<string, number>()

  for (const part of section.parts) {
    if (part === null || typeof part !== 'object') {
      throw new Error(`截面 ${describeValue(section.id)} 的 part 不是对象：${describeValue(part)}。`)
    }
    const materialId = part.materialId
    const material = typeof materialId === 'string' ? materials.get(materialId) : undefined
    if (material === undefined) {
      throw new Error(
        `截面 ${describeValue(section.name)} 的 part ${describeValue(part.id)} 引用的材料 ` +
          `${describeValue(materialId)} 不在材料表里：纤维离散无法确定本构。`,
      )
    }
    if (typeof part.role !== 'string' || part.role === '') {
      throw new Error(`截面 part ${describeValue(part.id)} 的 role 非法：${describeValue(part.role)}。`)
    }
    const role = part.role
    const [offsetZ, offsetY] = requireOffset(part)
    const density = densityOf(part, input.fiber)

    if (part.shape === 'rebar-layer') {
      const barDiameter = requirePositive(`${partLabel(part)}`, 'barDiameter', part.barDiameter)
      const barCount = requirePositiveInteger(`${partLabel(part)}`, 'barCount', part.barCount)
      const positions = part.positions
      if (!Array.isArray(positions) || positions.length !== barCount) {
        throw new Error(
          `${partLabel(part)} 的 positions 必须有 ${barCount} 个（与 barCount 一致），` +
            `实际 ${Array.isArray(positions) ? positions.length : describeValue(positions)}。`,
        )
      }
      const barArea = (Math.PI * barDiameter ** 2) / 4
      let sumY = 0
      let sumZ = 0
      for (const [index, position] of positions.entries()) {
        if (!Array.isArray(position) || position.length !== 2) {
          throw new Error(
            `${partLabel(part)} 的 positions[${index}]=${describeValue(position)} 非法：需要 [z, y]。`,
          )
        }
        sumZ += requireFinite(`${partLabel(part)}`, `positions[${index}][0]`, position[0])
        sumY += requireFinite(`${partLabel(part)}`, `positions[${index}][1]`, position[1])
      }
      const centerY = sumY / barCount
      const centerZ = sumZ / barCount
      let yMin = Number.POSITIVE_INFINITY
      let yMax = Number.NEGATIVE_INFINITY
      let zMin = Number.POSITIVE_INFINITY
      let zMax = Number.NEGATIVE_INFINITY
      for (const [index, position] of positions.entries()) {
        const rawZ = requireFinite(`${partLabel(part)}`, `positions[${index}][0]`, position[0])
        const rawY = requireFinite(`${partLabel(part)}`, `positions[${index}][1]`, position[1])
        const y = rawY - centerY + offsetY
        const z = rawZ - centerZ + offsetZ
        fibers.push({ area: barArea, y, z, materialId, role, partId: part.id })
        yMin = Math.min(yMin, y)
        yMax = Math.max(yMax, y)
        zMin = Math.min(zMin, z)
        zMax = Math.max(zMax, z)
      }
      edges.push(
        { y: yMin, materialId, role, partId: part.id, side: 'min' },
        { y: yMax, materialId, role, partId: part.id, side: 'max' },
      )
      summaries.push({
        partId: part.id,
        shape: part.shape,
        materialId,
        role,
        fibers: barCount,
        area: barArea * barCount,
        yMin,
        yMax,
        zMin,
        zMax,
      })
      materialAreas.set(materialId, (materialAreas.get(materialId) ?? 0) + barArea * barCount)
      continue
    }

    const bands = partBands(part)
    if (bands === undefined) {
      throw new Error(
        `${partLabel(part)} 没有纤维离散：本模块只支持 rect / circle / circle-tube / ` +
          'rect-tube / box / I / tee / channel / angle / zed / rebar-layer；' +
          '不按矩形近似。',
      )
    }
    const layerCounts = allocateLayers(bands.bands, density.layers)
    const subBands: Band[] = []
    for (const [index, band] of bands.bands.entries()) {
      const count = layerCounts[index] ?? 1
      subBands.push(...splitBand(band, count))
    }
    // 平移到 part 形心：原始形心 → 0，再叠加 part.offset（[Δb, Δh]）。
    const shiftY = offsetY - bands.centroid.y
    const shiftZ = offsetZ - bands.centroid.z
    let partArea = 0
    let partYMin = Number.POSITIVE_INFINITY
    let partYMax = Number.NEGATIVE_INFINITY
    let partZMin = Number.POSITIVE_INFINITY
    let partZMax = Number.NEGATIVE_INFINITY
    let fiberCount = 0
    for (const band of subBands) {
      const moments = bandMoments(band)
      const subFibers = bandFibers(moments, density.columns, materialId, role, part.id)
      for (const fiber of subFibers) {
        fibers.push({
          area: fiber.area,
          y: fiber.y + shiftY,
          z: fiber.z + shiftZ,
          materialId,
          role,
          partId: part.id,
        })
      }
      partArea += moments.area
      fiberCount += subFibers.length
    }
    partYMin = bands.yMin + shiftY
    partYMax = bands.yMax + shiftY
    partZMin = bands.zMin + shiftZ
    partZMax = bands.zMax + shiftZ
    edges.push(
      { y: partYMin, materialId, role, partId: part.id, side: 'min' },
      { y: partYMax, materialId, role, partId: part.id, side: 'max' },
    )
    summaries.push({
      partId: part.id,
      shape: part.shape,
      materialId,
      role,
      fibers: fiberCount,
      area: partArea,
      yMin: partYMin,
      yMax: partYMax,
      zMin: partZMin,
      zMax: partZMax,
    })
    materialAreas.set(materialId, (materialAreas.get(materialId) ?? 0) + partArea)
  }

  /* ── 汇总积分量 ── */
  let area = 0
  let momentY = 0
  let momentZ = 0
  let yMin = Number.POSITIVE_INFINITY
  let yMax = Number.NEGATIVE_INFINITY
  let zMin = Number.POSITIVE_INFINITY
  let zMax = Number.NEGATIVE_INFINITY
  for (const fiber of fibers) {
    area += fiber.area
    momentY += fiber.area * fiber.y
    momentZ += fiber.area * fiber.z
    yMin = Math.min(yMin, fiber.y)
    yMax = Math.max(yMax, fiber.y)
    zMin = Math.min(zMin, fiber.z)
    zMax = Math.max(zMax, fiber.z)
  }
  if (!(area > 0)) {
    throw new Error('纤维离散失败：纤维面积合计为 0；请检查截面尺寸。')
  }
  const centroidY = momentY / area
  const centroidZ = momentZ / area
  let Iw = 0
  let Iv = 0
  let Ivw = 0
  for (const fiber of fibers) {
    const dy = fiber.y - centroidY
    const dz = fiber.z - centroidZ
    Iw += fiber.area * dy * dy
    Iv += fiber.area * dz * dz
    Ivw += fiber.area * dy * dz
  }
  // 边缘包络用 part 的真实几何（不是纤维采样点）——极限应变判定要按它。
  for (const summary of summaries) {
    yMin = Math.min(yMin, summary.yMin)
    yMax = Math.max(yMax, summary.yMax)
    zMin = Math.min(zMin, summary.zMin)
    zMax = Math.max(zMax, summary.zMax)
  }

  return {
    fibers,
    edges,
    parts: summaries,
    area,
    centroidY,
    centroidZ,
    Iv,
    Iw,
    Ivw,
    yMin,
    yMax,
    zMin,
    zMax,
    materialAreas,
  }
}

/** `fiberSection` 的别名：调用点读起来更像"算截面"。 */
export const discretizeSection = fiberSection
