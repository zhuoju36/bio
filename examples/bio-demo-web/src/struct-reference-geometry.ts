/**
 * **结构参照几何**：把一份 DXF / DWG 解析结果转成「全局 XY 平面上的淡色线框」。
 *
 * 参照是结构项目里的**只读显示层**（不是模型对象）：不写 `ProjectDocument`、
 * 不参与派生 / 求解 / `inputHash` / 导出。本模块只回答"这份图纸在当前
 * 单位 / 原点 / 旋转 / 图层过滤下，各图层应画哪些线段与文字"，不碰任何结构
 * 文档。
 *
 * ## 复用轴线导入与二维 CAD 纯逻辑
 *
 * - 解析器探测与 `$INSUNITS` → 米：`struct-axes-import.ts`；
 * - 单个图元的字段校验（line / circle / arc / polyline / ellipse / spline）：
 *   `convertAxesDrawingEntity`（同一份实现，不复制曲线字段校验）；
 * - 文字 / MTEXT 排版与 DIMENSION 显示几何：直接复用
 *   `@building-in-one/bio-plugin-cad/client/text-layout.js` 与 `dimensions.js`
 *   的纯函数（它们不依赖 DOM / three）。服务端与 CAD 共用同一套字高、对齐、
 *   换行、标注样式口径；
 * - 块 INSERT 展开是本模块的本地纯适配：CAD 的 `blocks.js` 只有简单的
 *   line/polyline/circle/arc/text/mtext，非等比缩放下圆/弧用平均半径、没有
 *   ellipse/spline/dimension/hatch/layer 0 继承，嵌套变换也不完整。这里用
 *   「先在局部采样、再做仿射」的方式给出正确结果（见下）。
 *
 * ## 变换 / 块语义
 *
 * 曲线的单位 / 原点 / 旋转与块插入的嵌套缩放 / 旋转 / 镜像合成成同一个
 * 2D 仿射：先在图纸局部坐标用 `sampleCurveShape` 采样，再把采样点整体映射
 * 到世界 XY。这样：
 *  - 非等比缩放下的圆 / 弧自然变成椭圆（不再用平均半径近似）；
 *  - 椭圆 / 样条在任意仿射下保持正确（NURBS 对仿射封闭）；
 *  - 镜像（负比例）下的弧线方向也由采样点决定，不靠角度近似。
 * 文字按最终仿射的轴向/法向缩放各自缩放（字高与宽高比），旋转角由局部
 * 基线方向映射得到；非等比缩放下的文字有轻微近似（CSV 里如实标注）。
 *
 * 块内 `layer === '0'` 的图元继承 INSERT 的图层；块属性（ATTRIB）按文字
 * 显示；块内 ellipse / spline / dimension / hatch 与顶层走同一套处理。
 *
 * ## 图元口径
 *
 * 支持 line / polyline / polyline3d / circle / arc / ellipse / spline、块 INSERT
 * （递归展开）、text / mtext、dimension（线框 + 数字文字）、hatch 边界线框。
 * 点 / 三维面 / 视口 / 契约外 other 跳过并进入 `warnings` / `skipped`（不静默）。
 * 文字与标注是**显示数据**：只读、不参与拾取 / 捕捉之外的结构计算，绝不写回
 * 文档。嵌套 xref 不在本模块范围（`document.xrefs` 不展开）。
 *
 * ## 平面与渲染偏移
 *
 * 所有几何压到全局 XY 平面：z 统一取变换的 `origin[2]`（默认 0）。视口另加
 * 极小的 z 偏移避免与 z=0 网格 z-fighting（见客户端 `references-overlay.js`）。
 */

import { sampleCurveShape } from '@building-in-one/bio-geo'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'
import { dimensionPieces } from '@building-in-one/bio-plugin-cad/client/dimensions.js'
import {
  layoutPointToWorld,
  textEntityLayout,
} from '@building-in-one/bio-plugin-cad/client/text-layout.js'

import {
  convertAxesDrawingEntity,
  type AxesImportTransform,
} from './struct-axes-import.ts'

/** 单个参照最多返回的渲染线段数；超出明确报错，不静默截断。 */
export const MAX_REFERENCE_SEGMENTS = 1_000_000

/** 单个参照最多返回的文字项数（防止极端图纸把响应/显存撑爆）。 */
export const MAX_REFERENCE_TEXTS = 100_000

/** 圆 / 弧 / 椭圆 / 样条每条曲线的采样段数（与轴线采样同量级）。 */
export const REFERENCE_CURVE_SAMPLES = 64

/** 默认参照淡色（与客户端默认色同值）。 */
export const DEFAULT_REFERENCE_COLOR = '#8fb8d8'

/** 块嵌套最大深度（防止自引用 / 超深块把服务端卡死）。 */
export const MAX_REFERENCE_BLOCK_DEPTH = 8

/**
 * 没有 DXF 图层颜色时的稳定默认色板。
 *
 * 用**图层名的稳定哈希**选色：同一图层名在每次解析、每台机器上都得到同一种
 * 颜色；颜色偏淡，避免压在结构模型上抢视觉。DXF `layerColors` 存在时以文件
 * 颜色为准（见 {@link buildReferenceGeometry}）。
 */
export const REFERENCE_LAYER_PALETTE: readonly string[] = Object.freeze([
  '#8fb8d8',
  '#d8a48f',
  '#9ccf9c',
  '#c7b3e0',
  '#e0c58f',
  '#8fd3cf',
  '#d99fb8',
  '#a8b8d8',
  '#b8d8a0',
  '#d8c0a0',
  '#a0c8d8',
  '#c8a8c8',
])

/** 参照的显示变换（单位 / 原点 / 绕世界 Z 轴旋转弧度）。 */
export interface ReferenceTransform {
  readonly unitScale: number
  readonly origin: readonly [number, number, number]
  readonly rotation: number
}

/** 一个图层的颜色信息（可用图层清单 / 扫描预览）。 */
export interface ReferenceLayerInfo {
  readonly name: string
  readonly color: string
}

/** 按图层合并后的线段：`positions` 是 `[x1,y1,z1,x2,y2,z2,…]` 扁平数组。 */
export interface ReferenceLayerGeometry {
  readonly name: string
  /** 最终显示色（DXF 图层色 / 稳定默认色 / 自定义覆盖）。 */
  readonly color: string
  readonly positions: readonly number[]
  readonly segmentCount: number
  readonly textCount: number
  /** 顶层图元里属于该图层的数量（块内展开图元另计在 segment/text 上）。 */
  readonly entityCount: number
}

/** 一条文字/标注文字（每行一条；坐标为世界米，anchor 在左基线/左上）。 */
export interface ReferenceTextItem {
  readonly layer: string
  readonly color: string
  readonly text: string
  readonly position: readonly [number, number, number]
  /** 字高（米）。 */
  readonly height: number
  /** 绕世界 Z 轴旋转（弧度，逆时针）。 */
  readonly rotation: number
  /** 宽高比（含块的非等比缩放）；未提供时按 1。 */
  readonly widthFactor?: number
  /** `alphabetic` = 左基线；`top` = 左上（MTEXT 行）。 */
  readonly baseline: 'alphabetic' | 'top'
  readonly source: 'text' | 'mtext' | 'attribute' | 'dimension'
}

/** 跳过的图元统计。 */
export interface ReferenceGeometrySkipped {
  readonly total: number
  readonly byKind: Readonly<Record<string, number>>
  readonly byReason: Readonly<Record<string, number>>
}

/** 一份图纸的参照显示几何。 */
export interface ReferenceGeometryResult {
  readonly layers: readonly ReferenceLayerGeometry[]
  readonly texts: readonly ReferenceTextItem[]
  readonly segmentCount: number
  readonly textCount: number
  /** 图纸里全部可用图层（不受 `options.layers` 过滤；供后续图层开关使用）。 */
  readonly availableLayers: readonly ReferenceLayerInfo[]
  readonly skipped: ReferenceGeometrySkipped
  readonly warnings: readonly string[]
}

/** 几何生成参数：图层过滤 / 颜色覆盖。 */
export interface ReferenceGeometryOptions {
  /** 仅输出这些图层（缺省 = 全部）；空数组 = 没有图层。 */
  readonly layers?: readonly string[] | undefined
  /** `layer` = 按图层色（DXF / 稳定默认）；`custom` = 全部用 `customColor`。 */
  readonly colorMode?: 'layer' | 'custom' | undefined
  readonly customColor?: string | undefined
}

/** 几何生成失败（例如线段数超限）；HTTP 层按 code 映射成明确错误。 */
export class ReferenceGeometryError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ReferenceGeometryError'
    this.code = code
  }
}

/* ─────────────────────────── 2D 仿射 ─────────────────────────── */

interface Affine {
  readonly a: number
  readonly b: number
  readonly c: number
  readonly d: number
  readonly tx: number
  readonly ty: number
}

const IDENTITY_IMPORT_TRANSFORM: AxesImportTransform = {
  unitScale: 1,
  origin: [0, 0, 0],
  rotation: 0,
}

/** CAD 纯模块的运行时形状（JS 模块缺 .d.ts；只用到的字段在本地收窄）。 */
interface CadTextLayoutLine {
  readonly text?: unknown
  readonly x?: unknown
  readonly y?: unknown
  readonly baseline?: unknown
}
interface CadTextLayout {
  readonly size?: unknown
  readonly rotation?: unknown
  readonly widthFactor?: unknown
  readonly lines?: readonly CadTextLayoutLine[]
}
interface CadDimensionPiece {
  readonly kind?: unknown
  readonly points?: readonly unknown[]
  readonly text?: unknown
  readonly textHeight?: unknown
  readonly widthFactor?: unknown
}
type CadTextEntityLayout = (entity: unknown, styles?: unknown) => CadTextLayout | null
type CadLayoutPointToWorld = (
  layout: CadTextLayout,
  x: number,
  y: number,
) => readonly unknown[]
type CadDimensionPieces = (
  entity: unknown,
  styles?: unknown,
) => readonly CadDimensionPiece[]

const cadTextEntityLayout = textEntityLayout as unknown as CadTextEntityLayout
const cadLayoutPointToWorld = layoutPointToWorld as unknown as CadLayoutPointToWorld
const cadDimensionPieces = dimensionPieces as unknown as CadDimensionPieces

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function isFinitePair(x: unknown, y: unknown): boolean {
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
}

function isValidColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/u.test(value)
}

function applyAffine(frame: Affine, x: number, y: number): readonly [number, number] {
  return [frame.a * x + frame.b * y + frame.tx, frame.c * x + frame.d * y + frame.ty]
}

/** `outer ∘ inner`：先应用 inner，再应用 outer。 */
function composeAffine(outer: Affine, inner: Affine): Affine {
  return {
    a: outer.a * inner.a + outer.b * inner.c,
    b: outer.a * inner.b + outer.b * inner.d,
    c: outer.c * inner.a + outer.d * inner.c,
    d: outer.c * inner.b + outer.d * inner.d,
    tx: outer.a * inner.tx + outer.b * inner.ty + outer.tx,
    ty: outer.c * inner.tx + outer.d * inner.ty + outer.ty,
  }
}

/**
 * INSERT 的局部变换：`p' = insertPoint + R(rotation) · S(scale) · p`。
 *
 * 与二维 CAD 的显示口径一致：块定义内部图元坐标相对插入基点，不再减块
 * 基点。与 M0 的差异：圆 / 弧 / 椭圆 / 样条不再在本函数里近似半径或角度，
 * 而是在局部采样后统一做仿射（见文件头）。
 */
function insertAffine(entity: DraftEntity): Affine {
  const points = Array.isArray(entity.points) ? entity.points : []
  const ox = finiteNumber(points[0], 0)
  const oy = finiteNumber(points[1], 0)
  const scale = Array.isArray(entity.scale) ? entity.scale : []
  const sx = finiteNumber(scale[0], 1)
  const sy = finiteNumber(scale[1], 1)
  const rotation = finiteNumber(entity.rotation, 0)
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  return {
    a: cos * sx,
    b: -sin * sy,
    c: sin * sx,
    d: cos * sy,
    tx: ox,
    ty: oy,
  }
}

/** 仿射 X 轴长度（水平缩放）。 */
function frameScaleX(frame: Affine): number {
  return Math.hypot(frame.a, frame.c)
}

/** 仿射 Y 轴长度（垂直缩放）。 */
function frameScaleY(frame: Affine): number {
  return Math.hypot(frame.b, frame.d)
}

/** 局部方向角 `localAngle` 经过仿射后的世界角。 */
function frameAngle(frame: Affine, localAngle: number): number {
  const cos = Math.cos(localAngle)
  const sin = Math.sin(localAngle)
  return Math.atan2(frame.c * cos + frame.d * sin, frame.a * cos + frame.b * sin)
}

function normalizeLayerName(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : '0'
}

/** 图层名 → 稳定默认色（FNV-1a 风格哈希，跨机器一致）。 */
function stableLayerColor(name: string): string {
  let hash = 2166136261
  for (const char of name) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16777619)
  }
  const index = Math.abs(hash) % REFERENCE_LAYER_PALETTE.length
  return REFERENCE_LAYER_PALETTE[index]!
}

function sortedRecord(source: ReadonlyMap<string, number>): Record<string, number> {
  const result: Record<string, number> = {}
  for (const key of [...source.keys()].sort()) result[key] = source.get(key) ?? 0
  return result
}

/* ─────────────────────────── 跳过统计 / 告警 ─────────────────────────── */

const CURVE_KINDS = new Set([
  'line',
  'polyline',
  'polyline3d',
  'circle',
  'arc',
  'ellipse',
  'spline',
])

const REASON_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  'block-missing': '块 INSERT 引用的块定义不存在',
  'block-cycle': '块嵌套出现循环引用',
  'block-depth': `块嵌套超过 ${MAX_REFERENCE_BLOCK_DEPTH} 层`,
  'polyline-bulge-unsupported': '多段线含非零 bulge（圆弧段），参照第一版不伪造折线',
  'ocs-unsupported': '图元法向不是 +Z（倾斜平面），参照第一版只支持 XY 平面',
  'spline-fit-only-unsupported': '样条只有拟合点、没有控制点，不猜控制网',
  'curve-invalid': '几何数据不合法，无法转换',
  'text-invalid': '文字排版失败（字段不合法）',
  'dimension-invalid': '标注几何退化（缺少定义点或样式）',
  'hatch-invalid': '填充边界为空或无法读取',
  'ellipse-spline-unsupported': 'ELLIPSE / SPLINE 被当前解析器归为 other（旧版 DRAFT 内核）',
  'kind-not-importable': '不是可显示的几何类型',
})

const KIND_WARNINGS: Readonly<Record<string, string>> = Object.freeze({
  point: '点图元（point）',
  face3d: '三维面图元（face3d）',
  viewport: '视口图元（viewport）',
  other: '契约外 / 其它图元（other）',
})

/* ─────────────────────────── 主入口 ─────────────────────────── */

/**
 * 图纸 → 按图层合并的线段 + 文字几何。
 *
 * @param document 解析后的图纸（`DraftDocument`）
 * @param transform 单位 / 原点 / 旋转（原点 z 即参照平面的标高）
 * @param options 图层过滤 / 颜色覆盖
 * @throws {ReferenceGeometryError} 线段或文字数超过上限
 */
export function buildReferenceGeometry(
  document: DraftDocument,
  transform: ReferenceTransform,
  options: ReferenceGeometryOptions = {},
): ReferenceGeometryResult {
  const unitScale = transform.unitScale
  if (!Number.isFinite(unitScale) || !(unitScale > 0)) {
    throw new ReferenceGeometryError(
      'reference-transform-invalid',
      `参照的 unitScale 必须是 > 0 的有限数（实际 ${String(unitScale)}）。`,
    )
  }
  const origin = transform.origin
  if (
    !Array.isArray(origin) ||
    origin.length !== 3 ||
    !origin.every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    throw new ReferenceGeometryError(
      'reference-transform-invalid',
      '参照的 origin 必须是 3 个有限数 [x,y,z]。',
    )
  }
  if (!Number.isFinite(transform.rotation)) {
    throw new ReferenceGeometryError(
      'reference-transform-invalid',
      '参照的 rotation 必须是有限数（弧度）。',
    )
  }

  const elevation = origin[2]
  const cos = Math.cos(transform.rotation)
  const sin = Math.sin(transform.rotation)
  /** 图纸局部坐标（经块变换后的图纸单位）→ 世界米。 */
  const globalFrame: Affine = {
    a: cos * unitScale,
    b: -sin * unitScale,
    c: sin * unitScale,
    d: cos * unitScale,
    tx: origin[0],
    ty: origin[1],
  }

  /* ── 可用图层 / 颜色 ── */
  const layerColorMap = new Map<string, string>()
  for (const layerColor of document.layerColors) {
    if (isValidColor(layerColor.rgb)) layerColorMap.set(layerColor.name, layerColor.rgb)
  }
  const availableSet = new Set<string>()
  const addAvailable = (rawName: unknown): void => {
    availableSet.add(normalizeLayerName(rawName))
  }
  const topEntities = document.entities()
  for (const entity of topEntities) addAvailable(entity.layer)
  for (const block of document.blocks) {
    for (const entity of block.entities) {
      // 块内 layer 0 是继承语义（跟随 INSERT 的图层），不是可选图层。
      if (normalizeLayerName(entity.layer) === '0') continue
      addAvailable(entity.layer)
    }
  }
  // 图层顺序沿用图纸 LAYER 表的顺序；不在表里的图层按字典序补在后面。
  const availableNames: string[] = []
  const availableSeen = new Set<string>()
  for (const layer of document.layers) {
    const name = normalizeLayerName(layer)
    if (!availableSet.has(name) || availableSeen.has(name)) continue
    availableSeen.add(name)
    availableNames.push(name)
  }
  for (const name of [...availableSet].sort()) {
    if (availableSeen.has(name)) continue
    availableSeen.add(name)
    availableNames.push(name)
  }
  const availableLayers: ReferenceLayerInfo[] = availableNames.map((name) => ({
    name,
    color: layerColorMap.get(name) ?? stableLayerColor(name),
  }))

  const colorMode = options.colorMode === 'custom' ? 'custom' : 'layer'
  const customColor = isValidColor(options.customColor)
    ? options.customColor
    : DEFAULT_REFERENCE_COLOR
  const colorForLayer = (name: string): string =>
    colorMode === 'custom' ? customColor : (layerColorMap.get(name) ?? stableLayerColor(name))

  const requestedLayers =
    options.layers === undefined ? null : new Set(options.layers.map(normalizeLayerName))
  const selectedLayer = (name: string): boolean =>
    requestedLayers === null || requestedLayers.has(name)

  const topLevelCounts = new Map<string, number>()
  for (const entity of topEntities) {
    const name = normalizeLayerName(entity.layer)
    topLevelCounts.set(name, (topLevelCounts.get(name) ?? 0) + 1)
  }

  /* ── 统计 / 告警累加器 ── */
  interface LayerAccumulator {
    readonly positions: number[]
    readonly texts: ReferenceTextItem[]
    segmentCount: number
    textCount: number
  }
  const layerAccs = new Map<string, LayerAccumulator>()
  const accumulatorFor = (layerName: string): LayerAccumulator => {
    let acc = layerAccs.get(layerName)
    if (acc === undefined) {
      acc = { positions: [], texts: [], segmentCount: 0, textCount: 0 }
      layerAccs.set(layerName, acc)
    }
    return acc
  }
  const texts: ReferenceTextItem[] = []
  const skippedByKind = new Map<string, number>()
  const skippedByReason = new Map<string, number>()
  let skippedTotal = 0
  let segmentCount = 0
  let textCount = 0
  let hatchCount = 0

  const bump = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1)
  }
  const noteSkipped = (kind: string, reason?: string): void => {
    skippedTotal += 1
    bump(skippedByKind, kind)
    if (reason !== undefined) bump(skippedByReason, reason)
  }

  const pushSegment = (
    layerName: string,
    from: readonly [number, number],
    to: readonly [number, number],
  ): void => {
    if (!selectedLayer(layerName)) return
    const dx = to[0] - from[0]
    const dy = to[1] - from[1]
    if (dx === 0 && dy === 0) return
    if (segmentCount >= MAX_REFERENCE_SEGMENTS) {
      throw new ReferenceGeometryError(
        'reference-geometry-too-large',
        `参照几何超过上限 ${MAX_REFERENCE_SEGMENTS} 条线段；请拆分图纸或关闭部分参照。`,
      )
    }
    const acc = accumulatorFor(layerName)
    acc.positions.push(from[0], from[1], elevation, to[0], to[1], elevation)
    acc.segmentCount += 1
    segmentCount += 1
  }

  const pushText = (item: ReferenceTextItem): void => {
    if (!selectedLayer(item.layer)) return
    if (item.text === '') return
    if (textCount >= MAX_REFERENCE_TEXTS) {
      throw new ReferenceGeometryError(
        'reference-geometry-too-large',
        `参照文字超过上限 ${MAX_REFERENCE_TEXTS} 条；请拆分图纸或关闭部分参照。`,
      )
    }
    const acc = accumulatorFor(item.layer)
    acc.texts.push(item)
    acc.textCount += 1
    texts.push(item)
    textCount += 1
  }

  /* ── 曲线 / 填充 / 文字 / 标注 ── */

  const addCurve = (
    entity: DraftEntity,
    frame: Affine,
    layerName: string,
  ): void => {
    const conversion = convertAxesDrawingEntity(entity, IDENTITY_IMPORT_TRANSFORM)
    if (!conversion.ok) {
      noteSkipped(entity.kind, conversion.code)
      return
    }
    const sampled = sampleCurveShape(conversion.curve, REFERENCE_CURVE_SAMPLES)
    if (sampled.length < 2) {
      noteSkipped(entity.kind, 'curve-invalid')
      return
    }
    const points: [number, number][] = []
    for (const point of sampled) {
      if (!isFinitePair(point[0], point[1])) continue
      points.push(applyAffine(frame, point[0], point[1]) as [number, number])
    }
    if (points.length < 2) {
      noteSkipped(entity.kind, 'curve-invalid')
      return
    }
    for (let index = 0; index + 1 < points.length; index += 1) {
      pushSegment(layerName, points[index]!, points[index + 1]!)
    }
  }

  const addHatch = (
    entity: DraftEntity,
    frame: Affine,
    layerName: string,
  ): void => {
    hatchCount += 1
    const loops = Array.isArray(entity.loops) ? entity.loops : []
    if (loops.length === 0) {
      noteSkipped('hatch', 'hatch-invalid')
      return
    }
    let added = false
    for (const loop of loops) {
      if (!Array.isArray(loop) || loop.length < 2) continue
      const points: [number, number][] = []
      for (const point of loop) {
        if (!Array.isArray(point) || !isFinitePair(point[0], point[1])) continue
        points.push(applyAffine(frame, point[0], point[1]) as [number, number])
      }
      if (points.length < 2) continue
      for (let index = 0; index + 1 < points.length; index += 1) {
        pushSegment(layerName, points[index]!, points[index + 1]!)
        added = true
      }
      const first = points[0]!
      const last = points[points.length - 1]!
      if (points.length > 2 && (first[0] !== last[0] || first[1] !== last[1])) {
        pushSegment(layerName, last, first)
        added = true
      }
    }
    if (!added) noteSkipped('hatch', 'hatch-invalid')
  }

  const addTextLines = (
    entity: DraftEntity,
    frame: Affine,
    layerName: string,
    source: ReferenceTextItem['source'],
  ): void => {
    const documentTextStyles = document.textStyles
    let layout
    try {
      layout = cadTextEntityLayout(entity, documentTextStyles)
    } catch {
      noteSkipped(entity.kind === 'mtext' ? 'mtext' : 'text', 'text-invalid')
      return
    }
    if (
      layout === null ||
      typeof layout !== 'object' ||
      !Array.isArray(layout.lines) ||
      layout.lines.length === 0
    ) {
      noteSkipped(entity.kind === 'mtext' ? 'mtext' : 'text', 'text-invalid')
      return
    }
    const scaleX = frameScaleX(frame)
    const scaleY = frameScaleY(frame)
    if (!(scaleY > 0)) {
      noteSkipped(entity.kind === 'mtext' ? 'mtext' : 'text', 'text-invalid')
      return
    }
    const layoutSize = finiteNumber(layout.size, 0)
    const height = layoutSize * scaleY
    if (!(height > 0)) {
      noteSkipped(entity.kind === 'mtext' ? 'mtext' : 'text', 'text-invalid')
      return
    }
    const layoutRotation = finiteNumber(layout.rotation, 0)
    const rotation = frameAngle(frame, layoutRotation)
    const widthFactor =
      typeof layout.widthFactor === 'number' &&
      Number.isFinite(layout.widthFactor) &&
      layout.widthFactor > 0
        ? layout.widthFactor * (scaleX / scaleY)
        : 1
    for (const line of layout.lines) {
      const text = typeof line.text === 'string' ? line.text : ''
      if (text === '') continue
      const lineX = typeof line.x === 'number' ? line.x : 0
      const lineY = typeof line.y === 'number' ? line.y : 0
      const local = cadLayoutPointToWorld(layout, lineX, lineY)
      if (!Array.isArray(local) || !isFinitePair(local[0], local[1])) continue
      const world = applyAffine(frame, local[0], local[1])
      pushText({
        layer: layerName,
        color: colorForLayer(layerName),
        text,
        position: [world[0], world[1], elevation],
        height,
        rotation,
        ...(Number.isFinite(widthFactor) && widthFactor > 0
          ? { widthFactor }
          : {}),
        baseline: line.baseline === 'top' ? 'top' : 'alphabetic',
        source,
      })
    }
  }

  const addDimension = (
    entity: DraftEntity,
    frame: Affine,
    layerName: string,
  ): void => {
    let pieces
    try {
      pieces = cadDimensionPieces(entity, {
        dimStyles: document.dimStyles,
        textStyles: document.textStyles,
      })
    } catch {
      noteSkipped('dimension', 'dimension-invalid')
      return
    }
    if (!Array.isArray(pieces) || pieces.length === 0) {
      noteSkipped('dimension', 'dimension-invalid')
      return
    }
    const scaleX = frameScaleX(frame)
    const scaleY = frameScaleY(frame)
    const rotation = frameAngle(frame, 0)
    for (const piece of pieces) {
      const points = Array.isArray(piece?.points) ? piece.points : []
      if (piece?.kind === 'line') {
        if (points.length < 4 || !isFinitePair(points[0], points[1]) || !isFinitePair(points[2], points[3])) {
          continue
        }
        pushSegment(
          layerName,
          applyAffine(frame, points[0], points[1]) as [number, number],
          applyAffine(frame, points[2], points[3]) as [number, number],
        )
        continue
      }
      if (piece?.kind === 'text') {
        if (points.length < 2 || !isFinitePair(points[0], points[1])) continue
        const text = typeof piece.text === 'string' ? piece.text : ''
        if (text === '') continue
        const world = applyAffine(frame, points[0], points[1])
        const pieceHeight = finiteNumber(piece.textHeight, 0)
        const height = (pieceHeight > 0 ? pieceHeight : 2.5) * scaleY
        if (!(height > 0)) continue
        const baseWidthFactor = finiteNumber(piece.widthFactor, 1)
        const widthFactor =
          baseWidthFactor > 0 && scaleY > 0 ? baseWidthFactor * (scaleX / scaleY) : 1
        pushText({
          layer: layerName,
          color: colorForLayer(layerName),
          text,
          position: [world[0], world[1], elevation],
          height,
          rotation,
          ...(Number.isFinite(widthFactor) && widthFactor > 0
            ? { widthFactor }
            : {}),
          baseline: 'alphabetic',
          source: 'dimension',
        })
      }
    }
  }

  const addAttributeTexts = (
    insert: DraftEntity,
    insertFrame: Affine,
    layerName: string,
  ): void => {
    const attributes = Array.isArray(insert.attributes) ? insert.attributes : []
    let row = 0
    for (const attribute of attributes) {
      if (attribute === null || typeof attribute !== 'object') continue
      const tag = typeof attribute.tag === 'string' ? attribute.tag : ''
      const value = typeof attribute.value === 'string' ? attribute.value : ''
      if (tag === '' && value === '') continue
      const text = tag === '' ? value : `${tag}=${value}`
      const local = [0, -10 * (row + 1)] as const
      const world = applyAffine(insertFrame, local[0], local[1])
      const scaleX = frameScaleX(insertFrame)
      const scaleY = frameScaleY(insertFrame)
      const height = 10 * scaleY
      if (!(height > 0)) {
        row += 1
        continue
      }
      const widthFactor = scaleY > 0 ? scaleX / scaleY : 1
      pushText({
        layer: layerName,
        color: colorForLayer(layerName),
        text,
        position: [world[0], world[1], elevation],
        height,
        rotation: frameAngle(insertFrame, 0),
        ...(Number.isFinite(widthFactor) && widthFactor > 0 ? { widthFactor } : {}),
        baseline: 'alphabetic',
        source: 'attribute',
      })
      row += 1
    }
  }

  const addEntity = (entity: DraftEntity, frame: Affine, layerName: string): void => {
    if (CURVE_KINDS.has(entity.kind)) {
      addCurve(entity, frame, layerName)
      return
    }
    switch (entity.kind) {
      case 'text':
      case 'mtext':
        addTextLines(entity, frame, layerName, entity.kind === 'mtext' ? 'mtext' : 'text')
        return
      case 'dimension':
        addDimension(entity, frame, layerName)
        return
      case 'hatch':
        addHatch(entity, frame, layerName)
        return
      case 'point':
        noteSkipped('point')
        return
      case 'face3d':
        noteSkipped('face3d')
        return
      case 'viewport':
        noteSkipped('viewport')
        return
      default: {
        const rawType = String(entity.rawType || '').toUpperCase()
        if (entity.kind === 'other' && (rawType === 'ELLIPSE' || rawType === 'SPLINE')) {
          noteSkipped('other', 'ellipse-spline-unsupported')
        } else {
          noteSkipped(entity.kind)
        }
      }
    }
  }

  /* ── 块 INSERT 展开 ── */
  const blockByName = new Map<string, (typeof document.blocks)[number]>()
  for (const block of document.blocks) blockByName.set(block.name, block)

  const expandInsert = (
    insert: DraftEntity,
    parentFrame: Affine,
    depth: number,
    activeBlocks: ReadonlySet<string>,
    inheritedLayer: string | undefined,
  ): void => {
    const rawInsertLayer = normalizeLayerName(insert.layer)
    const insertLayer =
      rawInsertLayer === '0' && inheritedLayer !== undefined ? inheritedLayer : rawInsertLayer
    if (!selectedLayer(insertLayer)) return
    const blockName = typeof insert.blockName === 'string' ? insert.blockName : ''
    const block = blockByName.get(blockName)
    if (block === undefined) {
      noteSkipped('insert', 'block-missing')
      return
    }
    if (depth >= MAX_REFERENCE_BLOCK_DEPTH) {
      noteSkipped('insert', 'block-depth')
      return
    }
    if (activeBlocks.has(blockName)) {
      noteSkipped('insert', 'block-cycle')
      return
    }
    const insertFrame = composeAffine(parentFrame, insertAffine(insert))
    addAttributeTexts(insert, insertFrame, insertLayer)
    const nextActive = new Set(activeBlocks)
    nextActive.add(blockName)
    for (const child of block.entities) {
      if (child.kind === 'insert') {
        expandInsert(child, insertFrame, depth + 1, nextActive, insertLayer)
        continue
      }
      const rawChildLayer = normalizeLayerName(child.layer)
      const childLayer = rawChildLayer === '0' ? insertLayer : rawChildLayer
      if (!selectedLayer(childLayer)) continue
      addEntity(child, insertFrame, childLayer)
    }
  }

  for (const entity of topEntities) {
    if (entity.kind === 'insert') {
      const topLayer = normalizeLayerName(entity.layer)
      if (!selectedLayer(topLayer)) continue
      expandInsert(entity, globalFrame, 0, new Set(), undefined)
      continue
    }
    const layerName = normalizeLayerName(entity.layer)
    if (!selectedLayer(layerName)) continue
    addEntity(entity, globalFrame, layerName)
  }

  /* ── 结果组装 ── */
  const layers: ReferenceLayerGeometry[] = []
  for (const name of availableNames) {
    if (!selectedLayer(name)) continue
    const acc = layerAccs.get(name)
    layers.push({
      name,
      color: colorForLayer(name),
      positions: acc?.positions ?? [],
      segmentCount: acc?.segmentCount ?? 0,
      textCount: acc?.textCount ?? 0,
      entityCount: topLevelCounts.get(name) ?? 0,
    })
  }

  const warnings: string[] = []
  if (document.skipped > 0) {
    warnings.push(
      `解析器报告 ${document.skipped} 个图元无法处理；这些图元不会出现在参照几何里。`,
    )
  }
  if (hatchCount > 0) {
    warnings.push(`有 ${hatchCount} 个 HATCH 图元：参照只显示边界线框（不含填充）。`)
  }
  for (const [kind, message] of Object.entries(KIND_WARNINGS)) {
    const count = skippedByKind.get(kind) ?? 0
    if (count > 0) warnings.push(`跳过 ${count} 个${message}：参照暂不显示这类图元。`)
  }
  for (const [reason, message] of Object.entries(REASON_MESSAGES)) {
    const count = skippedByReason.get(reason) ?? 0
    if (count > 0) warnings.push(`跳过 ${count} 个图元（${reason}）：${message}。`)
  }
  if (requestedLayers !== null) {
    const unknown = [...requestedLayers].filter((name) => !availableSeen.has(name))
    if (unknown.length > 0) {
      warnings.push(
        `选中的图层在图纸里不存在：${unknown.slice(0, 6).join('、')}${unknown.length > 6 ? '…' : ''}。`,
      )
    }
  }
  if (segmentCount === 0 && textCount === 0) {
    warnings.push(
      '没有可显示的线框几何：参照支持 line / polyline / circle / arc / ellipse / spline / hatch 边界 / text / mtext / dimension 与块插入。',
    )
  }

  return {
    layers,
    texts,
    segmentCount,
    textCount,
    availableLayers,
    skipped: {
      total: skippedTotal,
      byKind: sortedRecord(skippedByKind),
      byReason: sortedRecord(skippedByReason),
    },
    warnings,
  }
}

/** 图层统计（扫描预览用）：从完整几何结果里抽取每层计数，不携带 positions。 */
export interface ReferenceLayerStat {
  readonly name: string
  readonly color: string
  readonly entityCount: number
  readonly segmentCount: number
  readonly textCount: number
}

/** 把几何结果折成扫描预览需要的图层统计。 */
export function referenceLayerStatsOf(
  geometry: ReferenceGeometryResult,
): readonly ReferenceLayerStat[] {
  return geometry.layers.map((layer) => ({
    name: layer.name,
    color: layer.color,
    entityCount: layer.entityCount,
    segmentCount: layer.segmentCount,
    textCount: layer.textCount,
  }))
}
