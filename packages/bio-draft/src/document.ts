import { DRAFT_ENTITY_KINDS, STANDARD_DIM_STYLE, STANDARD_TEXT_STYLE } from './types.ts'
import type {
  DraftAttribute,
  DraftBackend,
  DraftBBox,
  DraftBlock,
  DraftDimStyle,
  DraftDimensionType,
  DraftDocument,
  DraftEntity,
  DraftGroup,
  DraftLayerColor,
  DraftLayout,
  DraftLoop,
  DraftQuery,
  DraftSaveInput,
  DraftService,
  DraftStyleWarning,
  DraftTextStyle,
  DraftXref,
} from './types.ts'

/** 后端返回的原始 JSON 形状（本契约的一部分，Rust 侧按此输出）。 */
interface RawDrawing {
  readonly format: 'dxf' | 'dwg'
  readonly layers: readonly string[]
  /** P325：图层颜色（后端给 `{name, aci?, rgb}`）。 */
  readonly layerColors?: readonly RawLayerColor[]
  readonly entities: readonly RawEntity[]
  readonly bbox: readonly [number, number, number, number] | null
  readonly skipped: number
  readonly insunits?: number
  readonly blocks?: readonly RawBlock[]
  readonly layouts?: readonly RawLayout[]
  readonly xrefs?: readonly RawXref[]
  readonly groups?: readonly RawGroup[]
  /** 标注样式表（draft-rs 读出的 DIMSTYLE 扁平列表）。 */
  readonly dimStyles?: readonly RawDimStyle[]
  /** 文字样式表（STYLE）。 */
  readonly textStyles?: readonly RawTextStyle[]
  /** 当前标注样式名（`$DIMSTYLE`）。 */
  readonly dimStyleCurrent?: string
  /** 当前文字样式名（`$TEXTSTYLE`）。 */
  readonly textStyleCurrent?: string
}

/** 后端返回的标注样式（字段可能缺失/类型不对，解析时降级）。 */
interface RawDimStyle {
  readonly name?: unknown
  readonly textHeight?: unknown
  readonly arrowSize?: unknown
  readonly extensionOffset?: unknown
  readonly extensionExtend?: unknown
  readonly dimLineGap?: unknown
  readonly precision?: unknown
  readonly scale?: unknown
  readonly textStyle?: unknown
  readonly color?: unknown
}

/** 后端返回的文字样式。 */
interface RawTextStyle {
  readonly name?: unknown
  readonly fontFamily?: unknown
  readonly bigFont?: unknown
  readonly height?: unknown
  readonly widthFactor?: unknown
  readonly oblique?: unknown
}

/** 后端返回的图层颜色（P325）。 */
interface RawLayerColor {
  readonly name?: unknown
  readonly aci?: unknown
  /** `#rrggbb`（后端总是给；索引色已按 ACAD 标准色表换算） */
  readonly rgb?: unknown
}

interface RawEntity {
  readonly kind: string
  readonly raw_type: string
  readonly layer: string
  readonly points?: readonly number[]
  readonly text?: string
  readonly points3d?: readonly number[]
  readonly loops?: readonly (readonly (readonly number[])[])[]
  readonly closed?: boolean
  readonly elevation?: number
  readonly bulges?: readonly number[]
  readonly normal?: readonly number[]
  readonly arcApprox?: boolean
  /** P317：所属布局（仅图纸空间图元） */
  readonly layout?: string
  readonly blockName?: string
  readonly scale?: readonly number[]
  readonly rotation?: number
  readonly attributes?: readonly { readonly tag?: unknown; readonly value?: unknown }[]
  readonly dimType?: string
  readonly textPoint?: readonly number[]
  readonly measurement?: number
  readonly style?: string
  /** 文字高度（图纸单位；`text` / `mtext`） */
  readonly textHeight?: number
  /** 文字宽高比（`text`；`mtext` 上是由样式派生的只读值） */
  readonly widthFactor?: number
  /** 文字倾斜角（弧度；`text`） */
  readonly oblique?: number
  readonly attachment?: number
  readonly textRotation?: number
  readonly width?: number
  readonly height?: number
  readonly viewCenter?: readonly number[]
  readonly viewHeight?: number
  readonly viewportId?: number
  readonly locked?: boolean
  /** `text` 的水平对齐（DXF 组码 72，0–5） */
  readonly halign?: number
  /** `text` 的垂直对齐（DXF 组码 73，0–3） */
  readonly valign?: number
  /** `text` 的对齐点（DXF 组码 11/21/31，WCS） */
  readonly alignmentPoint?: readonly number[]
  /** `mtext` 的行距因子（DXF 组码 44） */
  readonly lineSpacing?: number
  /** `mtext` 的绘制方向（DXF 组码 72，1/3/5） */
  readonly direction?: number
  // ── 椭圆 / 样条（P326；后端 JSON 用 snake_case） ──────────────
  /** `ellipse` 中心 `[x,y,z]`（WCS） */
  readonly center?: readonly number[]
  /** `ellipse` 长轴端点相对中心的向量（WCS） */
  readonly major_axis?: readonly number[]
  /** `ellipse` 短轴 / 长轴比 */
  readonly ratio?: number
  /** `ellipse` 起始参数角（弧度） */
  readonly start_param?: number
  /** `ellipse` 终止参数角（弧度） */
  readonly end_param?: number
  /** `ellipse` / `spline` 的挤出方向 */
  readonly extrusion?: readonly number[]
  /** `spline` 次数 */
  readonly degree?: number
  /** `spline` 控制点（扁平 `[x,y,z,…]`） */
  readonly control_points?: readonly number[]
  /** `spline` 节点向量 */
  readonly knots?: readonly number[]
  /** `spline` 权值 */
  readonly weights?: readonly number[]
  /** `spline` 拟合点（扁平 `[x,y,z,…]`） */
  readonly fit_points?: readonly number[]
  /** `spline` 是否周期 */
  readonly periodic?: boolean
  /** `spline` 是否平面 */
  readonly planar?: boolean
}

/** 后端返回的块定义。 */
interface RawBlock {
  readonly name?: unknown
  readonly basePoint?: readonly number[]
  readonly description?: unknown
  readonly anonymous?: unknown
  readonly entities?: readonly unknown[]
}

/** 后端返回的布局。 */
interface RawLayout {
  readonly name?: unknown
  readonly tabOrder?: unknown
  readonly paperWidth?: unknown
  readonly paperHeight?: unknown
  readonly flags?: unknown
  readonly plotRotation?: unknown
}

/** 后端返回的外部参照。 */
interface RawXref {
  readonly name?: unknown
  readonly path?: unknown
  readonly insertPoint?: readonly number[]
  readonly scale?: readonly number[]
  readonly rotation?: unknown
  readonly overlay?: unknown
  readonly unloaded?: unknown
}

/** 后端返回的编组。 */
interface RawGroup {
  readonly name?: unknown
  readonly description?: unknown
  readonly unselectable?: unknown
  readonly entities?: readonly unknown[]
}

/* ───────────────────────────── 畸形输入降级 ───────────────────────────── */

/*
 * 后端 JSON 有一半来自**外部文件**（手改 / 截断 / 别的版本产出的 DXF）。
 * 契约里的 `DraftEntity` 字段必须能在畸形数据上**降级**而不是抛 TypeError：
 * 打开一张坏图纸要能看到"哪部分没读出来"，而不是整个界面崩掉
 * （AGENTS §3 对"检查/校验类函数不抛异常"的同一立场）。
 *
 * 降级口径：**丢字段不丢图元**（图元本身还有图层 / 种类可用于报告），
 * 唯一的例外是 `kind` 不认识——那种图元只能是 `other`，几何一律不认。
 */

/** 已知种类集合（运行时判定；`kind` 来自文件，不受类型约束）。 */
const KNOWN_KINDS: ReadonlySet<string> = new Set(DRAFT_ENTITY_KINDS)

function asKind(value: unknown): DraftEntity['kind'] {
  return typeof value === 'string' && KNOWN_KINDS.has(value)
    ? (value as DraftEntity['kind'])
    : 'other'
}

/** 只保留有限数值；非数组 / 含 NaN / Infinity → `undefined`（整段丢掉）。 */
function finiteNumbers(value: unknown): readonly number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const numbers: number[] = []
  for (const entry of value) {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) return undefined
    numbers.push(entry)
  }
  return numbers
}

/**
 * 扁平三维点序列：有限数、长度是 3 的倍数、至少一个点。
 *
 * 长度不是 3 的倍数说明文件 / 版本对不上——整段丢掉，而不是让下游按
 * "最后一对半"读出错误的 z（与 `points3d` 的降级口径一致）。
 */
function finitePointList(value: unknown): readonly number[] | undefined {
  const numbers = finiteNumbers(value)
  if (numbers === undefined || numbers.length < 3 || numbers.length % 3 !== 0) return undefined
  return numbers
}

/** 三维点：恰好 3 个有限数。 */
function isFiniteTriple(value: unknown): value is readonly [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/**
 * HATCH 边界环：逐环校验，**坏环单丢**（其余环仍然可用）。
 *
 * 一个环少于 3 点就不可能是一条闭合边界，直接丢掉（保留它只会让下游
 * 三角化时报一条难以定位的错）。
 */
function sanitizeLoops(value: unknown): readonly DraftLoop[] | undefined {
  if (!Array.isArray(value)) return undefined
  const loops: DraftLoop[] = []
  for (const rawLoop of value) {
    if (!Array.isArray(rawLoop) || rawLoop.length < 3) continue
    const points: (readonly [number, number, number])[] = []
    let ok = true
    for (const point of rawLoop) {
      if (!isFiniteTriple(point)) {
        ok = false
        break
      }
      points.push(point)
    }
    if (!ok) continue
    loops.push(points)
  }
  return loops.length === 0 ? undefined : loops
}

/** 可选的新字段：数值 / 布尔 / 三元的逐项降级（`exactOptionalPropertyTypes` 下用条件展开写入）。 */
function optionalFields(raw: RawEntity): Partial<DraftEntity> {
  // `points3d` 是三维点序列：长度不是 3 的倍数说明文件 / 版本对不上，
  // 整段丢掉而不是让下游按"最后一对半"读出错误的 z。
  const rawPoints3d = finiteNumbers(raw.points3d)
  const points3d =
    rawPoints3d !== undefined && rawPoints3d.length % 3 === 0 ? rawPoints3d : undefined
  const closed = typeof raw.closed === 'boolean' ? raw.closed : undefined
  const elevation =
    typeof raw.elevation === 'number' && Number.isFinite(raw.elevation)
      ? raw.elevation
      : undefined
  const bulges = finiteNumbers(raw.bulges)
  const normal = isFiniteTriple(raw.normal) ? raw.normal : undefined
  const loops = sanitizeLoops(raw.loops)
  const layout = typeof raw.layout === 'string' && raw.layout !== '' ? raw.layout : undefined
  const blockName =
    typeof raw.blockName === 'string' && raw.blockName !== '' ? raw.blockName : undefined
  const scale = isFiniteTuple(raw.scale, 3) ? (raw.scale as readonly [number, number, number]) : undefined
  const rotation = finiteNumber(raw.rotation)
  const attributes = sanitizeAttributes(raw.attributes)
  const dimType = asDimensionType(raw.dimType)
  const textPoint = isFiniteTriple(raw.textPoint) ? raw.textPoint : undefined
  const measurement = finiteNumber(raw.measurement)
  const style = typeof raw.style === 'string' && raw.style !== '' ? raw.style : undefined
  const textHeight =
    typeof raw.textHeight === 'number' && Number.isFinite(raw.textHeight) && raw.textHeight > 0
      ? raw.textHeight
      : undefined
  const widthFactor =
    typeof raw.widthFactor === 'number' && Number.isFinite(raw.widthFactor) && raw.widthFactor > 0
      ? raw.widthFactor
      : undefined
  const oblique =
    typeof raw.oblique === 'number' && Number.isFinite(raw.oblique) ? raw.oblique : undefined
  const attachment = integerInRange(raw.attachment, 1, 9)
  const textRotation = finiteNumber(raw.textRotation)
  const width = finiteNumber(raw.width)
  const height = finiteNumber(raw.height)
  const viewCenter = isFiniteTuple(raw.viewCenter, 2)
    ? (raw.viewCenter as readonly [number, number])
    : undefined
  const viewHeight = finiteNumber(raw.viewHeight)
  const viewportId = integerInRange(raw.viewportId, 2, 32767)
  const locked = raw.locked === true ? true : undefined
  // 文字排版：对齐码是 0 起的小整数，坏值丢字段而不是丢图元（缺省即左/基线）。
  const halign = integerInRange(raw.halign, 0, 5)
  const valign = integerInRange(raw.valign, 0, 3)
  const alignmentPoint = isFiniteTriple(raw.alignmentPoint) ? raw.alignmentPoint : undefined
  const lineSpacing =
    typeof raw.lineSpacing === 'number' &&
    Number.isFinite(raw.lineSpacing) &&
    raw.lineSpacing > 0
      ? raw.lineSpacing
      : undefined
  // DXF 的 MTEXT 方向只有 1 / 3 / 5（2、4 是 TEXT 时代的旧码，不收）。
  const direction =
    raw.direction === 1 || raw.direction === 3 || raw.direction === 5
      ? raw.direction
      : undefined
  // P326：椭圆 / 样条。字段名从后端 snake_case 转成契约 camelCase；畸形值
  // 丢字段不丢图元（缺字段的曲线由消费方按自己的校验跳过）。
  const center = isFiniteTriple(raw.center) ? raw.center : undefined
  const majorAxis = isFiniteTriple(raw.major_axis) ? raw.major_axis : undefined
  // ratio 只在 (0, 1] 内有意义；超出范围的坏值丢字段（消费方会按缺字段跳过）。
  const rawRatio = finiteNumber(raw.ratio)
  const ratio =
    rawRatio !== undefined && rawRatio > 0 && rawRatio <= 1 ? rawRatio : undefined
  const startParam = finiteNumber(raw.start_param)
  const endParam = finiteNumber(raw.end_param)
  const extrusion = isFiniteTriple(raw.extrusion) ? raw.extrusion : undefined
  const degree = integerInRange(raw.degree, 1, 25)
  const controlPoints = finitePointList(raw.control_points)
  const rawKnots = finiteNumbers(raw.knots)
  // DXF 节点向量允许重复（非降序）；下降 / 少于 2 个都是坏数据。
  const knots =
    rawKnots !== undefined &&
    rawKnots.length >= 2 &&
    rawKnots.every((value, index) => index === 0 || value >= (rawKnots[index - 1] as number))
      ? rawKnots
      : undefined
  const rawWeights = finiteNumbers(raw.weights)
  const weights =
    rawWeights !== undefined && rawWeights.length > 0 && rawWeights.every((weight) => weight > 0)
      ? rawWeights
      : undefined
  const fitPoints = finitePointList(raw.fit_points)
  const periodic = typeof raw.periodic === 'boolean' ? raw.periodic : undefined
  const planar = typeof raw.planar === 'boolean' ? raw.planar : undefined
  return {
    ...(points3d === undefined || points3d.length === 0 ? {} : { points3d }),
    ...(closed === undefined ? {} : { closed }),
    ...(elevation === undefined ? {} : { elevation }),
    ...(bulges === undefined || bulges.length === 0 ? {} : { bulges }),
    ...(normal === undefined ? {} : { normal }),
    ...(loops === undefined ? {} : { loops }),
    ...(raw.arcApprox === true ? { arcApprox: true as const } : {}),
    ...(center === undefined ? {} : { center }),
    ...(majorAxis === undefined ? {} : { majorAxis }),
    ...(ratio === undefined ? {} : { ratio }),
    ...(startParam === undefined ? {} : { startParam }),
    ...(endParam === undefined ? {} : { endParam }),
    ...(extrusion === undefined ? {} : { extrusion }),
    ...(degree === undefined ? {} : { degree }),
    ...(controlPoints === undefined ? {} : { controlPoints }),
    ...(knots === undefined ? {} : { knots }),
    ...(weights === undefined ? {} : { weights }),
    ...(fitPoints === undefined ? {} : { fitPoints }),
    ...(periodic === undefined ? {} : { periodic }),
    ...(planar === undefined ? {} : { planar }),
    ...(layout === undefined ? {} : { layout }),
    ...(blockName === undefined ? {} : { blockName }),
    ...(scale === undefined ? {} : { scale }),
    ...(rotation === undefined ? {} : { rotation }),
    ...(attributes === undefined ? {} : { attributes }),
    ...(dimType === undefined ? {} : { dimType }),
    ...(textPoint === undefined ? {} : { textPoint }),
    ...(measurement === undefined ? {} : { measurement }),
    ...(style === undefined ? {} : { style }),
    ...(textHeight === undefined ? {} : { textHeight }),
    ...(widthFactor === undefined ? {} : { widthFactor }),
    ...(oblique === undefined ? {} : { oblique }),
    ...(attachment === undefined ? {} : { attachment }),
    ...(textRotation === undefined ? {} : { textRotation }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(viewCenter === undefined ? {} : { viewCenter }),
    ...(viewHeight === undefined ? {} : { viewHeight }),
    ...(viewportId === undefined ? {} : { viewportId }),
    ...(locked === undefined ? {} : { locked }),
    ...(halign === undefined ? {} : { halign }),
    ...(valign === undefined ? {} : { valign }),
    ...(alignmentPoint === undefined ? {} : { alignmentPoint }),
    ...(lineSpacing === undefined ? {} : { lineSpacing }),
    ...(direction === undefined ? {} : { direction }),
  }
}

/** 有限数；非数字 / NaN / Infinity → `undefined`。 */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 整数且落在 [min, max]。 */
function integerInRange(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined
  return value >= min && value <= max ? value : undefined
}

/** 恰好 `length` 个有限数的元组。 */
function isFiniteTuple(value: unknown, length: number): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** 块属性：逐条降级，坏的丢掉（不丢整个 INSERT）。 */
function sanitizeAttributes(value: unknown): readonly DraftAttribute[] | undefined {
  if (!Array.isArray(value)) return undefined
  const attributes: DraftAttribute[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const tag = (entry as { tag?: unknown }).tag
    const text = (entry as { value?: unknown }).value
    if (typeof tag !== 'string' || typeof text !== 'string') continue
    attributes.push({ tag, value: text })
  }
  return attributes.length === 0 ? undefined : attributes
}

/** DIMENSION 子类型白名单（其余归 other 的阶段由后端负责）。 */
function asDimensionType(value: unknown): DraftDimensionType | undefined {
  return value === 'linear' || value === 'aligned' ? value : undefined
}

/** 后端实体 → 契约实体（畸形字段降级，不抛）。 */
function toEntity(raw: RawEntity): DraftEntity {
  const kind = asKind(raw.kind)
  if (kind === 'other') {
    // 不认识的 kind 不认它的任何几何：坐标留着只会让"未知图元"看起来有形状。
    return { kind, rawType: rawTypeOf(raw), layer: layerOf(raw), points: [] }
  }
  const points = finiteNumbers(raw.points) ?? []
  return {
    kind,
    rawType: rawTypeOf(raw),
    layer: layerOf(raw),
    points,
    ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
    ...optionalFields(raw),
  }
}

function rawTypeOf(raw: RawEntity): string {
  // 后端字段名是 snake_case（`raw_type`），契约里是 `rawType`：这里做的正是
  // 那一次改名，畸形值退成 `UNKNOWN` 而不是让整个图元消失。
  return typeof raw.raw_type === 'string' && raw.raw_type !== '' ? raw.raw_type : 'UNKNOWN'
}

function layerOf(raw: RawEntity): string {
  return typeof raw.layer === 'string' ? raw.layer : '0'
}

/** 把后端的 `[minX,minY,maxX,maxY]` 转成契约的包围盒。 */
function toBBox(raw: RawDrawing['bbox']): DraftBBox | null {
  if (!raw) return null
  const [minX, minY, maxX, maxY] = raw
  return { minX, minY, maxX, maxY }
}

/** 把一个二维坐标对收进包围盒累积器。 */
interface Extent {
  minX: number
  minY: number
  maxX: number
  maxY: number
  seen: boolean
}

function emptyExtent(): Extent {
  return {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
    seen: false,
  }
}

function include(extent: Extent, x: number, y: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  extent.minX = Math.min(extent.minX, x)
  extent.minY = Math.min(extent.minY, y)
  extent.maxX = Math.max(extent.maxX, x)
  extent.maxY = Math.max(extent.maxY, y)
  extent.seen = true
}

/**
 * 图元的二维包围盒。
 *
 * 旧六种 kind 仍只按 `points` 计算（**含 arc / circle 的既有口径**：只取圆心，
 * 半径不参与，改动它会让旧图纸的包围盒与 P6.1 不一致）；
 * P6.2 新增的三种 kind 没有 `points`，退到 `points3d` / `loops` 的 xy。
 * P326 的 `ellipse` / `spline` 也没有 `points`：椭圆按"中心 ± 长轴长"给出
 * **保守**包围盒（不做弦离散，包围盒只用于粗筛），样条取控制多边形的 xy。
 */
function entityBBox(entity: DraftEntity): DraftBBox | null {
  const extent = emptyExtent()
  const points = entity.points
  if (points.length >= 2) {
    // circle / arc 的 points 前两个是圆心，半径在前三个之后，不参与包围盒
    const pairCount = entity.kind === 'circle' || entity.kind === 'arc'
      ? 1
      : Math.floor(points.length / 2)
    for (let i = 0; i < pairCount; i++) {
      include(extent, points[i * 2]!, points[i * 2 + 1]!)
    }
  }
  if (!extent.seen) {
    // 新 kind：三维顶点 / HATCH 边界环的 xy。
    const points3d = entity.points3d ?? []
    for (let i = 0; i + 2 < points3d.length; i += 3) {
      include(extent, points3d[i]!, points3d[i + 1]!)
    }
    for (const loop of entity.loops ?? []) {
      for (const point of loop) include(extent, point[0], point[1])
    }
    if (entity.kind === 'spline') {
      const controlPoints = entity.controlPoints ?? []
      for (let i = 0; i + 2 < controlPoints.length; i += 3) {
        include(extent, controlPoints[i]!, controlPoints[i + 1]!)
      }
    }
    if (entity.kind === 'ellipse' && entity.center !== undefined) {
      const center = entity.center
      const majorAxis = entity.majorAxis
      const majorLength = majorAxis === undefined
        ? 0
        : Math.hypot(majorAxis[0], majorAxis[1], majorAxis[2])
      const ratio = entity.ratio
      const reach = majorLength + majorLength * (ratio === undefined ? 1 : ratio)
      if (Number.isFinite(reach)) {
        include(extent, center[0] - reach, center[1] - reach)
        include(extent, center[0] + reach, center[1] + reach)
      }
    }
  }
  if (!extent.seen) return null
  return { minX: extent.minX, minY: extent.minY, maxX: extent.maxX, maxY: extent.maxY }
}

function intersects(a: DraftBBox, b: DraftBBox): boolean {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY)
}

/** 块定义：坏块单丢，块内图元逐条降级。 */
function toBlocks(value: unknown): readonly DraftBlock[] {
  if (!Array.isArray(value)) return []
  const blocks: DraftBlock[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = entry as RawBlock
    if (typeof raw.name !== 'string' || raw.name === '') continue
    const basePoint = isFiniteTuple(raw.basePoint, 3)
      ? (raw.basePoint as readonly [number, number, number])
      : ([0, 0, 0] as const)
    const rawEntities: readonly unknown[] = Array.isArray(raw.entities) ? raw.entities : []
    const entities = rawEntities
      .filter((item): item is RawEntity => item !== null && typeof item === 'object')
      .map(toEntity)
    blocks.push({
      name: raw.name,
      basePoint,
      ...(typeof raw.description === 'string' && raw.description !== ''
        ? { description: raw.description }
        : {}),
      ...(raw.anonymous === true ? { anonymous: true } : {}),
      entities,
    })
  }
  return blocks
}

/** 布局：坏项单丢；纸张尺寸缺失时如实给 0（不猜）。 */
function toLayouts(value: unknown): readonly DraftLayout[] {
  if (!Array.isArray(value)) return []
  const layouts: DraftLayout[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = entry as RawLayout
    if (typeof raw.name !== 'string' || raw.name === '') continue
    layouts.push({
      name: raw.name,
      tabOrder: typeof raw.tabOrder === 'number' && Number.isFinite(raw.tabOrder) ? raw.tabOrder : 0,
      paperWidth: finiteNumber(raw.paperWidth) ?? 0,
      paperHeight: finiteNumber(raw.paperHeight) ?? 0,
      ...(finiteNumber(raw.flags) === undefined ? {} : { flags: raw.flags as number }),
      ...(finiteNumber(raw.plotRotation) === undefined
        ? {}
        : { plotRotation: raw.plotRotation as number }),
    })
  }
  return layouts
}

/** `#rrggbb`（大小写都收，统一成小写）。 */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/**
 * 有限数值或回退值。
 *
 * 样式参数坏掉（NaN / 字符串 / 缺失）时**单字段回退**，不丢整个样式：
 * 打开一张手改坏的图纸时，样式还在、只是某项回到缺省，比整张样式表消失好。
 */
function numberOr(value: unknown, fallback: number, { positive = false } = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  if (positive && value <= 0) return fallback
  return value
}

/** 文字样式/标注样式名：去空白、非空才算。 */
function styleName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/**
 * 标注样式表（DIMSTYLE）：逐条降级 + 保证内置 `Standard`。
 *
 * 表名在 DXF 里不区分大小写：重复名只保留第一条（后面的不会让界面出现两个
 * 同名样式）。`Standard` 缺失时补在**最前面**——它必须始终可作为回退目标。
 */
export function toDimStyles(value: unknown): readonly DraftDimStyle[] {
  if (!Array.isArray(value)) return [STANDARD_DIM_STYLE]
  const styles: DraftDimStyle[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = entry as RawDimStyle
    const name = styleName(raw.name)
    if (name === null || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    const color =
      typeof raw.color === 'string' && HEX_COLOR.test(raw.color)
        ? raw.color.toLowerCase()
        : undefined
    const precision = numberOr(raw.precision, STANDARD_DIM_STYLE.precision)
    styles.push({
      name,
      textHeight: Math.max(0, numberOr(raw.textHeight, STANDARD_DIM_STYLE.textHeight)),
      arrowSize: Math.max(0, numberOr(raw.arrowSize, STANDARD_DIM_STYLE.arrowSize)),
      extensionOffset: Math.max(
        0,
        numberOr(raw.extensionOffset, STANDARD_DIM_STYLE.extensionOffset),
      ),
      extensionExtend: Math.max(
        0,
        numberOr(raw.extensionExtend, STANDARD_DIM_STYLE.extensionExtend),
      ),
      dimLineGap: Math.max(0, numberOr(raw.dimLineGap, STANDARD_DIM_STYLE.dimLineGap)),
      // 契约声明的精度是 0–6：文件里的 8/负数一律夹住（DIMDEC 允许更大，
      // 但界面只暴露 0–6，读入时就收在契约范围内）。
      precision: Math.min(6, Math.max(0, Math.round(precision))),
      scale: numberOr(raw.scale, STANDARD_DIM_STYLE.scale, { positive: true }),
      textStyle: styleName(raw.textStyle) ?? STANDARD_DIM_STYLE.textStyle,
      ...(color === undefined ? {} : { color }),
    })
  }
  if (!styles.some((style) => style.name.toLowerCase() === 'standard')) {
    styles.unshift(STANDARD_DIM_STYLE)
  }
  return styles
}

/** 文字样式表（STYLE）：逐条降级 + 保证内置 `Standard`。 */
export function toTextStyles(value: unknown): readonly DraftTextStyle[] {
  if (!Array.isArray(value)) return [STANDARD_TEXT_STYLE]
  const styles: DraftTextStyle[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = entry as RawTextStyle
    const name = styleName(raw.name)
    if (name === null || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    const bigFont = styleName(raw.bigFont)
    styles.push({
      name,
      fontFamily: styleName(raw.fontFamily) ?? STANDARD_TEXT_STYLE.fontFamily,
      ...(bigFont === null ? {} : { bigFont }),
      height: Math.max(0, numberOr(raw.height, 0)),
      widthFactor: numberOr(raw.widthFactor, 1, { positive: true }),
      oblique: numberOr(raw.oblique, 0),
    })
  }
  if (!styles.some((style) => style.name.toLowerCase() === 'standard')) {
    styles.unshift(STANDARD_TEXT_STYLE)
  }
  return styles
}

/**
 * 当前样式名：声明值在表里（不区分大小写）就用表里的原名，否则 `Standard`。
 *
 * 用表里的原大小写而不是 header 的写法：界面/保存都以表为准，避免
 * `standard` / `Standard` 两个"看起来不同"的当前样式名。
 */
export function resolveCurrentStyle(
  declared: unknown,
  styles: readonly { readonly name: string }[],
): string {
  const name = styleName(declared)
  if (name !== null) {
    const match = styles.find((style) => style.name.toLowerCase() === name.toLowerCase())
    if (match !== undefined) return match.name
  }
  return (
    styles.find((style) => style.name.toLowerCase() === 'standard')?.name ?? 'Standard'
  )
}

/**
 * 图层颜色（P325）：坏条目单丢，图层本身不受影响。
 *
 * 降级口径与其它后端字段一致——**颜色坏了丢颜色，不丢图层**：图纸还是能打开，
 * 该层回落到默认色板。`aci` 非法时只丢 `aci`，`rgb` 仍然可用。
 */
function toLayerColors(value: unknown): readonly DraftLayerColor[] {
  if (!Array.isArray(value)) return []
  const colors: DraftLayerColor[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = entry as RawLayerColor
    if (typeof raw.name !== 'string' || raw.name === '') continue
    if (typeof raw.rgb !== 'string' || !HEX_COLOR.test(raw.rgb)) continue
    if (seen.has(raw.name)) continue
    seen.add(raw.name)
    const aci =
      typeof raw.aci === 'number' && Number.isInteger(raw.aci) && raw.aci >= 1 && raw.aci <= 255
        ? raw.aci
        : undefined
    colors.push({
      name: raw.name,
      rgb: raw.rgb.toLowerCase(),
      ...(aci === undefined ? {} : { aci }),
    })
  }
  return colors
}

/** 外部参照：名字/路径是硬字段，缺一个就丢该项。 */
function toXrefs(value: unknown): readonly DraftXref[] {
  if (!Array.isArray(value)) return []
  const xrefs: DraftXref[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = entry as RawXref
    if (typeof raw.name !== 'string' || raw.name === '') continue
    const path = typeof raw.path === 'string' ? raw.path : ''
    xrefs.push({
      name: raw.name,
      path,
      ...(isFiniteTuple(raw.insertPoint, 3)
        ? { insertPoint: raw.insertPoint as readonly [number, number, number] }
        : {}),
      ...(isFiniteTuple(raw.scale, 3)
        ? { scale: raw.scale as readonly [number, number, number] }
        : {}),
      ...(finiteNumber(raw.rotation) === undefined ? {} : { rotation: raw.rotation as number }),
      ...(raw.overlay === true ? { overlay: true } : {}),
      ...(raw.unloaded === true ? { unloaded: true } : {}),
    })
  }
  return xrefs
}

/** 编组：成员下标越界就丢该成员（保组不保坏成员）。 */
function toGroups(value: unknown, entityCount: number): readonly DraftGroup[] {
  if (!Array.isArray(value)) return []
  const groups: DraftGroup[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = entry as RawGroup
    if (typeof raw.name !== 'string' || raw.name === '') continue
    const members: number[] = []
    if (Array.isArray(raw.entities)) {
      for (const member of raw.entities) {
        if (typeof member !== 'number' || !Number.isInteger(member)) continue
        if (member < 0 || member >= entityCount) continue
        if (!members.includes(member)) members.push(member)
      }
    }
    groups.push({
      name: raw.name,
      ...(typeof raw.description === 'string' && raw.description !== ''
        ? { description: raw.description }
        : {}),
      ...(raw.unselectable === true ? { unselectable: true } : {}),
      entities: members,
    })
  }
  return groups
}

/**
 * 把后端的扁平 JSON 包成只读文档，并实现查询过滤。
 *
 * 过滤放在 TS 侧而不是后端：查询语义（尤其包围盒粗筛）属于契约，
 * 换后端时行为必须一致。
 */
export function createDocumentFromJson(json: string): DraftDocument {
  return createDocumentFromRaw(JSON.parse(json))
}

/**
 * 用**已经解析过**的后端扁平 JSON 结构建文档。
 *
 * 与 {@link createDocumentFromJson} 是同一套降级规则，只是省掉一次
 * `JSON.parse`：原生 sidecar 是逐行解析 NDJSON 的，若最后再把整份结构
 * `JSON.stringify` 回字符串交给 `JSON.parse`，356 万图元时白白多占一份
 * 几百 MB 的字符串。
 *
 * `raw` 按不可信输入处理（字段可能缺失 / 类型不对），坏图元逐条降级。
 */
export function createDocumentFromRaw(rawInput: unknown): DraftDocument {
  const raw = (rawInput ?? {}) as RawDrawing
  // 图元数组里可能混着 `null` / 标量（手改或截断的 JSON）：整条丢弃，
  // 其余照常解析——一个坏图元不该让整张图纸打不开。
  const rawEntities: readonly unknown[] = Array.isArray(raw?.entities) ? raw.entities : []
  const entities: DraftEntity[] = rawEntities
    .filter((entry): entry is RawEntity => entry !== null && typeof entry === 'object')
    .map(toEntity)
  const boxes = entities.map(entityBBox)

  // `insunits`：0（无单位）与缺失同义——"无单位"必须由用户显式选，不能猜。
  const rawUnits: unknown = raw?.insunits
  const insunits =
    typeof rawUnits === 'number' && Number.isInteger(rawUnits) && rawUnits > 0
      ? rawUnits
      : undefined

  const dimStyles = toDimStyles(raw?.dimStyles)
  const textStyles = toTextStyles(raw?.textStyles)

  return {
    format: raw?.format === 'dwg' ? 'dwg' : 'dxf',
    layers: Array.isArray(raw?.layers) ? raw.layers.filter((name) => typeof name === 'string') : [],
    layerColors: toLayerColors(raw?.layerColors),
    bbox: toBBox(raw?.bbox ?? null),
    skipped: typeof raw?.skipped === 'number' && Number.isFinite(raw.skipped) ? raw.skipped : 0,
    ...(insunits === undefined ? {} : { insunits }),
    blocks: toBlocks(raw?.blocks),
    layouts: toLayouts(raw?.layouts),
    xrefs: toXrefs(raw?.xrefs),
    groups: toGroups(raw?.groups, entities.length),
    dimStyles,
    textStyles,
    dimStyleCurrent: resolveCurrentStyle(raw?.dimStyleCurrent, dimStyles),
    textStyleCurrent: resolveCurrentStyle(raw?.textStyleCurrent, textStyles),
    entities(query?: DraftQuery) {
      if (!query) return entities
      const layerSet = query.layers ? new Set(query.layers) : null
      const kindSet = query.kinds ? new Set(query.kinds) : null
      const box = query.bbox ?? null

      return entities.filter((entity, index) => {
        if (layerSet && !layerSet.has(entity.layer)) return false
        if (kindSet && !kindSet.has(entity.kind)) return false
        if (box) {
          const own = boxes[index]
          // 没有坐标的图元（other）在限定范围时排除——无法判断是否落内
          if (!own || !intersects(own, box)) return false
        }
        return true
      })
    },
  }
}

/** 图元 → 后端 JSON（可选字段原样转出）。 */
function entityToJson(entity: DraftEntity): Record<string, unknown> {
  return {
    kind: entity.kind,
    layer: entity.layer,
    points: entity.points,
    ...(entity.text !== undefined ? { text: entity.text } : {}),
    // P6.2 的可选字段原样转出：draft-io 的 write_dxf 消费它们，
    // 丢掉会让"读出 HATCH → 存回"变成一张只剩填充名的图纸。
    ...(entity.points3d === undefined ? {} : { points3d: entity.points3d }),
    ...(entity.loops === undefined ? {} : { loops: entity.loops }),
    ...(entity.closed === undefined ? {} : { closed: entity.closed }),
    ...(entity.elevation === undefined ? {} : { elevation: entity.elevation }),
    ...(entity.bulges === undefined ? {} : { bulges: entity.bulges }),
    ...(entity.normal === undefined ? {} : { normal: entity.normal }),
    ...(entity.arcApprox === undefined ? {} : { arcApprox: entity.arcApprox }),
    // P317：块 / 布局 / 标注 / 视口
    ...(entity.layout === undefined ? {} : { layout: entity.layout }),
    ...(entity.blockName === undefined ? {} : { blockName: entity.blockName }),
    ...(entity.scale === undefined ? {} : { scale: entity.scale }),
    ...(entity.rotation === undefined ? {} : { rotation: entity.rotation }),
    ...(entity.attributes === undefined ? {} : { attributes: entity.attributes }),
    ...(entity.dimType === undefined ? {} : { dimType: entity.dimType }),
    ...(entity.textPoint === undefined ? {} : { textPoint: entity.textPoint }),
    ...(entity.measurement === undefined ? {} : { measurement: entity.measurement }),
    ...(entity.style === undefined ? {} : { style: entity.style }),
    ...(entity.textHeight === undefined ? {} : { textHeight: entity.textHeight }),
    ...(entity.widthFactor === undefined ? {} : { widthFactor: entity.widthFactor }),
    ...(entity.oblique === undefined ? {} : { oblique: entity.oblique }),
    ...(entity.attachment === undefined ? {} : { attachment: entity.attachment }),
    ...(entity.textRotation === undefined ? {} : { textRotation: entity.textRotation }),
    ...(entity.width === undefined ? {} : { width: entity.width }),
    ...(entity.height === undefined ? {} : { height: entity.height }),
    ...(entity.viewCenter === undefined ? {} : { viewCenter: entity.viewCenter }),
    ...(entity.viewHeight === undefined ? {} : { viewHeight: entity.viewHeight }),
    ...(entity.viewportId === undefined ? {} : { viewportId: entity.viewportId }),
    ...(entity.locked === undefined ? {} : { locked: entity.locked }),
    // 文字排版（TEXT 对齐 / MTEXT 行距与方向）：不转出等于"打开→存回"把
    // 对齐方式、行距、多行文本丢掉。
    ...(entity.halign === undefined ? {} : { halign: entity.halign }),
    ...(entity.valign === undefined ? {} : { valign: entity.valign }),
    ...(entity.alignmentPoint === undefined ? {} : { alignmentPoint: entity.alignmentPoint }),
    ...(entity.lineSpacing === undefined ? {} : { lineSpacing: entity.lineSpacing }),
    ...(entity.direction === undefined ? {} : { direction: entity.direction }),
    // P326：椭圆 / 样条。后端 JSON 用 snake_case，契约对象用 camelCase——
    // 这里做的正是那一次改名（与读取侧 `optionalFields` 互逆）。
    ...(entity.center === undefined ? {} : { center: entity.center }),
    ...(entity.majorAxis === undefined ? {} : { major_axis: entity.majorAxis }),
    ...(entity.ratio === undefined ? {} : { ratio: entity.ratio }),
    ...(entity.startParam === undefined ? {} : { start_param: entity.startParam }),
    ...(entity.endParam === undefined ? {} : { end_param: entity.endParam }),
    ...(entity.extrusion === undefined ? {} : { extrusion: entity.extrusion }),
    ...(entity.degree === undefined ? {} : { degree: entity.degree }),
    ...(entity.controlPoints === undefined ? {} : { control_points: entity.controlPoints }),
    ...(entity.knots === undefined ? {} : { knots: entity.knots }),
    ...(entity.weights === undefined ? {} : { weights: entity.weights }),
    ...(entity.fitPoints === undefined ? {} : { fit_points: entity.fitPoints }),
    ...(entity.periodic === undefined ? {} : { periodic: entity.periodic }),
    ...(entity.planar === undefined ? {} : { planar: entity.planar }),
  }
}

/** 块定义 → 后端 JSON。 */
function blockToJson(block: DraftBlock): Record<string, unknown> {
  return {
    name: block.name,
    basePoint: block.basePoint,
    ...(block.description === undefined ? {} : { description: block.description }),
    ...(block.anonymous === undefined ? {} : { anonymous: block.anonymous }),
    entities: block.entities.map(entityToJson),
  }
}

/**
 * 规整后的保存输入：样式表/当前样式一定存在（不会再是 undefined）。
 *
 * 服务端路由据此把 `dimStyleCurrent` 等直接交给 `save`，并通过
 * `exactOptionalPropertyTypes` 的检查。
 */
export interface DraftNormalizedSaveInput extends DraftSaveInput {
  readonly dimStyles: readonly DraftDimStyle[]
  readonly textStyles: readonly DraftTextStyle[]
  readonly dimStyleCurrent: string
  readonly textStyleCurrent: string
}

/** 保存前规整样式引用的结果：规整后的输入 + 需要展示的 warning。 */
export interface DraftNormalizedSave {
  readonly input: DraftNormalizedSaveInput
  readonly warnings: readonly DraftStyleWarning[]
}

/**
 * 保存前校验样式引用：悬空的 `style` 名回退 `Standard` 并产出可读 warning。
 *
 * 为什么不在后端抛错：用户只是把一个标注/文字的样式名留在了被删除的样式上，
 * 这不该让整张图存不出去。回退是**有记录的**（warning 里带原样式名与位置），
 * 界面据此提示"某某图元的样式 X 已回退 Standard"，而不是悄悄改掉。
 *
 * 样式表本身也在这里规整（补 `Standard`、夹参数），所以保存一定写出合法表。
 */
export function normalizeStyleReferences(input: DraftSaveInput): DraftNormalizedSave {
  const textStyles = toTextStyles(input.textStyles)
  const textStyleNames = new Set(textStyles.map((style) => style.name.toLowerCase()))
  const warnings: DraftStyleWarning[] = []
  // 标注样式引用的文字样式（DIMTXSTY）也要在表里：悬空时回退 Standard 并记录。
  const dimStyles = toDimStyles(input.dimStyles).map((style) => {
    if (style.textStyle.toLowerCase() === 'standard') return style
    if (textStyleNames.has(style.textStyle.toLowerCase())) return style
    warnings.push({
      kind: 'dimension-style',
      style: style.textStyle,
      fallback: 'Standard',
      where: `标注样式「${style.name}」`,
      message:
        `标注样式「${style.name}」的文字样式「${style.textStyle}」不存在：` +
        '已回退为 Standard 保存。若要保留该字体，请先创建同名文字样式。',
    })
    return { ...style, textStyle: 'Standard' }
  })
  const dimNames = new Set(dimStyles.map((style) => style.name.toLowerCase()))
  const textNames = new Set(textStyles.map((style) => style.name.toLowerCase()))

  const fix = (entity: DraftEntity, where: string): DraftEntity => {
    // 文字（单行 TEXT 与多行 MTEXT）都引用文字样式表；标注引用标注样式表。
    if (entity.kind !== 'dimension' && entity.kind !== 'text' && entity.kind !== 'mtext') {
      return entity
    }
    const declared =
      typeof entity.style === 'string' && entity.style.trim() !== ''
        ? entity.style.trim()
        : undefined
    if (declared === undefined) return entity
    const exists =
      entity.kind === 'dimension'
        ? dimNames.has(declared.toLowerCase())
        : textNames.has(declared.toLowerCase())
    if (exists) return entity
    const label =
      entity.kind === 'dimension' ? '标注' : entity.kind === 'mtext' ? '多行文字' : '文字'
    warnings.push({
      kind: entity.kind,
      style: declared,
      fallback: 'Standard',
      where,
      message:
        `${where}的${label}样式「${declared}」不存在：` +
        '已回退为 Standard 保存。若要保留该样式，请先创建同名样式。',
    })
    return { ...entity, style: 'Standard' }
  }

  const entities = input.entities.map((entity, index) => fix(entity, `第 ${index} 个图元`))
  const blocks =
    input.blocks === undefined
      ? undefined
      : input.blocks.map((block) => ({
          ...block,
          entities: block.entities.map((entity, index) =>
            fix(entity, `块「${block.name}」第 ${index} 个图元`),
          ),
        }))

  return {
    input: {
      ...input,
      entities,
      ...(blocks === undefined ? {} : { blocks }),
      dimStyles,
      textStyles,
      dimStyleCurrent: resolveCurrentStyle(input.dimStyleCurrent, dimStyles),
      textStyleCurrent: resolveCurrentStyle(input.textStyleCurrent, textStyles),
    },
    warnings,
  }
}

/**
 * 用给定后端创建图纸服务。
 *
 * 契约与后端之间只有 `read(bytes, format) → JSON` 一个接触面，
 * 因此换后端（acadrust / ODA / 自研）不需要改这里，也不需要改插件。
 */
export function createDraftService(backend: DraftBackend): DraftService {
  return {
    backend: backend.name,
    version: backend.version,
    async open(bytes, format = 'auto') {
      if (bytes.length === 0) throw new Error('空文件：没有可解析的内容')
      const json = backend.read(bytes, format)
      return createDocumentFromJson(json)
    },
    async save(input, format = 'dxf') {
      if (format !== 'dxf') throw new Error(`暂不支持写出 ${format}：v0 只保证 DXF`)
      if (input.entities.length === 0) throw new Error('没有可写出的图元')
      // $INSUNITS 是 DXF 头部变量；只接受规范里的 0..20，未知值不静默写出。
      if (
        input.insunits !== undefined &&
        (!Number.isInteger(input.insunits) || input.insunits < 0 || input.insunits > 20)
      ) {
        throw new Error(
          `insunits 必须是 0..20 的整数（DXF INSUNITS 代码），收到 ${String(input.insunits)}`,
        )
      }
      // 悬空样式引用在这里**回退 Standard**（并交给调用方 warning），而不是
      // 让后端抛错把整个保存搞失败：用户只画了一个标错样式的标注，不该丢整张图。
      const normalized = normalizeStyleReferences(input)
      const json = JSON.stringify({
        layers: normalized.input.layers,
        ...(normalized.input.layerColors === undefined
          ? {}
          : { layerColors: normalized.input.layerColors }),
        // 阶段 2：图纸单位随保存写回 DXF 头部（0 = 无单位也显式写出）。
        ...(normalized.input.insunits === undefined
          ? {}
          : { insunits: normalized.input.insunits }),
        entities: normalized.input.entities.map(entityToJson),
        ...(normalized.input.blocks === undefined
          ? {}
          : { blocks: normalized.input.blocks.map(blockToJson) }),
        ...(normalized.input.layouts === undefined ? {} : { layouts: normalized.input.layouts }),
        ...(normalized.input.xrefs === undefined ? {} : { xrefs: normalized.input.xrefs }),
        ...(normalized.input.groups === undefined ? {} : { groups: normalized.input.groups }),
        dimStyles: normalized.input.dimStyles ?? [STANDARD_DIM_STYLE],
        textStyles: normalized.input.textStyles ?? [STANDARD_TEXT_STYLE],
        dimStyleCurrent: normalized.input.dimStyleCurrent ?? 'Standard',
        textStyleCurrent: normalized.input.textStyleCurrent ?? 'Standard',
      })
      return backend.write(json, 'dxf')
    },
  }
}

/**
 * 内存后端：不做任何解析，直接返回预置的图纸。
 *
 * 用于两条场景：
 *  1. 单元测试——验证契约与查询语义，不依赖 WASM；
 *  2. UI 联调——在没有真实图纸时也能跑通视口与图层面板。
 */
export function createMemoryBackend(drawing: {
  format?: 'dxf' | 'dwg'
  layers?: readonly string[]
  layerColors?: readonly DraftLayerColor[]
  entities: readonly DraftEntity[]
  insunits?: number
  blocks?: readonly DraftBlock[]
  layouts?: readonly DraftLayout[]
  xrefs?: readonly DraftXref[]
  groups?: readonly DraftGroup[]
  dimStyles?: readonly DraftDimStyle[]
  textStyles?: readonly DraftTextStyle[]
  dimStyleCurrent?: string
  textStyleCurrent?: string
}): DraftBackend {
  const entities: RawEntity[] = drawing.entities.map((entity) => {
    // `entityToJson` 的返回是给后端的宽 Record；这里补回读取侧的形状。
    const raw = entityToJson(entity) as unknown as RawEntity
    return { ...raw, raw_type: entity.rawType }
  })

  const payload: RawDrawing = {
    format: drawing.format ?? 'dxf',
    layers: drawing.layers ?? [...new Set(entities.map((e) => e.layer))],
    ...(drawing.layerColors === undefined ? {} : { layerColors: drawing.layerColors }),
    entities,
    // `RawEntity` 的 loops 是后端宽类型（内层是 number[]），computeBBox 只读
    // 前两个分量；形状在运行时校验，这里用收窄断言而不是复制一份类型。
    bbox: computeBBox(entities as unknown as Parameters<typeof computeBBox>[0]),
    skipped: entities.filter((e) => e.kind === 'other').length,
    ...(drawing.insunits === undefined ? {} : { insunits: drawing.insunits }),
    ...(drawing.blocks === undefined ? {} : { blocks: drawing.blocks.map(blockToJson) }),
    ...(drawing.layouts === undefined ? {} : { layouts: drawing.layouts }),
    ...(drawing.xrefs === undefined ? {} : { xrefs: drawing.xrefs }),
    ...(drawing.groups === undefined ? {} : { groups: drawing.groups }),
    dimStyles: toDimStyles(drawing.dimStyles),
    textStyles: toTextStyles(drawing.textStyles),
    dimStyleCurrent: resolveCurrentStyle(drawing.dimStyleCurrent, toDimStyles(drawing.dimStyles)),
    textStyleCurrent: resolveCurrentStyle(drawing.textStyleCurrent, toTextStyles(drawing.textStyles)),
  }
  const json = JSON.stringify(payload)

  return {
    name: 'memory',
    version: '0.0.0',
    read() {
      return json
    },
    write() {
      // 内存后端不做真实格式转换：只服务契约测试与 UI 联调
      throw new Error('内存后端不支持写出，请注入真实后端（如 draft-io）')
    },
  }
}

function computeBBox(
  entities: readonly {
    points?: readonly number[]
    points3d?: readonly number[]
    loops?: readonly DraftLoop[]
    control_points?: readonly number[]
    center?: readonly number[]
    major_axis?: readonly number[]
    ratio?: number
  }[],
): [number, number, number, number] | null {
  const extent = emptyExtent()
  for (const entity of entities) {
    const points = entity.points ?? []
    for (let i = 0; i + 1 < points.length; i += 2) {
      include(extent, points[i]!, points[i + 1]!)
    }
    const points3d = entity.points3d ?? []
    for (let i = 0; i + 2 < points3d.length; i += 3) {
      include(extent, points3d[i]!, points3d[i + 1]!)
    }
    for (const loop of entity.loops ?? []) {
      for (const point of loop) include(extent, point[0], point[1])
    }
    // P326：样条取控制多边形；椭圆按"中心 ± 长轴长"保守外扩。
    const controlPoints = entity.control_points ?? []
    for (let i = 0; i + 2 < controlPoints.length; i += 3) {
      include(extent, controlPoints[i]!, controlPoints[i + 1]!)
    }
    const center = entity.center
    const majorAxis = entity.major_axis
    if (center !== undefined && center.length === 3 && majorAxis !== undefined && majorAxis.length === 3) {
      const majorLength = Math.hypot(majorAxis[0]!, majorAxis[1]!, majorAxis[2]!)
      const reach = majorLength + majorLength * (entity.ratio ?? 1)
      include(extent, center[0]! - reach, center[1]! - reach)
      include(extent, center[0]! + reach, center[1]! + reach)
    }
  }
  if (!extent.seen) return null
  return [extent.minX, extent.minY, extent.maxX, extent.maxY]
}
