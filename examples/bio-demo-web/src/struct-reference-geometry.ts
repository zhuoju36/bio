/**
 * **结构参照几何**：把一份 DXF / DWG 解析结果转成「全局 XY 平面上的淡色线框」。
 *
 * 参照是结构项目里的**只读显示层**（不是模型对象）：不写 `ProjectDocument`、
 * 不参与派生 / 求解 / `inputHash` / 导出。本模块只回答"这份图纸在当前
 * 单位 / 原点 / 旋转下，各图层应画哪些线段"，不碰任何结构文档。
 *
 * ## 复用轴线导入的解析口径
 *
 * - 解析器探测与 `$INSUNITS` → 米：`struct-axes-import.ts` 的
 *   `resolveAxesDrawingParser` / `unitScaleFromInsunits`；
 * - 单个图元的字段校验、单位 / 原点 / 旋转换算：`convertAxesDrawingEntity`
 *   （同一份实现，不复制 line / circle / arc / polyline / ellipse / spline）；
 * - 解析失败与顶层图元上限：`parseAxesDrawing`。
 *
 * ## 图元口径（首版）
 *
 * 支持 line / polyline / polyline3d / circle / arc / ellipse / spline，以及块
 * INSERT（递归展开块内的上述几何）。文字 / 填充 / 标注 / 点 / 三维面 / 视口
 * 一律跳过并进入 `warnings` / `skipped`（**不静默丢**）。
 *
 * 块展开是**本模块的本地纯适配**：`bio-plugin-cad/client/blocks.js` 是浏览器
 * 纯模块，结构服务端不能 import 它（没有跨端共享包、也不应把 CAD 插件装进
 * 结构 profile）。适配只做参照显示真正需要的 2D 仿射变换；不支持块内
 * ellipse / spline（跳过并告警），也不把 DXF 的 layer 0 继承语义猜进图层。
 * 块属性（ATTRIB）是文字，按文字跳过并告警。
 *
 * ## 平面与渲染偏移
 *
 * 所有几何被压到"全局 XY 平面"：x/y 按单位 / 原点 / 旋转换算，z 统一取
 * 变换的 `origin[2]`（默认 0）。视口另加极小的 z 偏移避免与 z=0 的网格
 * z-fighting（见客户端 `references-overlay.js`）。
 */

import { sampleCurveShape } from '@building-in-one/bio-geo'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'

import {
  convertAxesDrawingEntity,
  type AxesImportTransform,
  type CurveConversion,
} from './struct-axes-import.ts'

/** 单个参照最多返回的渲染线段数；超出明确报错，不静默截断。 */
export const MAX_REFERENCE_SEGMENTS = 1_000_000

/** 圆 / 弧 / 椭圆 / 样条每条曲线的采样段数（与轴线采样同量级）。 */
export const REFERENCE_CURVE_SAMPLES = 64

/** 默认参照淡色（与结构构件蓝区分；客户端按 sRGB→线性转换后写入顶点色）。 */
export const DEFAULT_REFERENCE_COLOR = '#8fb8d8'

/** 块嵌套最大深度（防止自引用 / 超深块把服务端卡死）。 */
export const MAX_REFERENCE_BLOCK_DEPTH = 8

/** 参照的显示变换（单位 / 原点 / 绕世界 Z 轴旋转弧度）。 */
export interface ReferenceTransform {
  readonly unitScale: number
  readonly origin: readonly [number, number, number]
  readonly rotation: number
}

/** 按图层合并后的线段：`positions` 是 `[x1,y1,z1,x2,y2,z2,…]` 扁平数组。 */
export interface ReferenceLayerGeometry {
  readonly name: string
  readonly positions: readonly number[]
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
  readonly segmentCount: number
  readonly skipped: ReferenceGeometrySkipped
  readonly warnings: readonly string[]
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

/* ─────────────────────────── 2D 仿射（块展开） ─────────────────────────── */

/** 2D 仿射矩阵：`[a b; c d] · [x,y] + [tx,ty]`。 */
interface Affine {
  readonly a: number
  readonly b: number
  readonly c: number
  readonly d: number
  readonly tx: number
  readonly ty: number
}

const IDENTITY_AFFINE: Affine = Object.freeze({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 })

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function isFinitePair(x: unknown, y: unknown): boolean {
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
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
 * 与 `bio-plugin-cad/client/blocks.js` 的显示口径一致：块定义内部图元坐标
 * 相对插入基点，不再减块基点。非等比缩放由调用方按等效半径近似。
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

/** 非等比缩放下的等效半径（与 CAD 侧 blocks.js 同一近似）。 */
function affineRadiusScale(frame: Affine): number {
  const x = Math.hypot(frame.a, frame.c)
  const y = Math.hypot(frame.b, frame.d)
  return (x + y) / 2
}

/** 变换后局部 X 轴的方向角（圆 / 弧的起始角随插入旋转）。 */
function affineRotation(frame: Affine): number {
  return Math.atan2(frame.c, frame.a)
}

/* ─────────────────────────── 跳过统计 / 告警 ─────────────────────────── */

const SUPPORTED_GEOMETRY_KINDS = new Set([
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
  'block-curve-unsupported': '块内椭圆 / 样条暂不支持展开',
  'polyline-bulge-unsupported': '多段线含非零 bulge（圆弧段），参照首版不伪造折线',
  'ocs-unsupported': '图元法向不是 +Z（倾斜平面），参照首版只支持 XY 平面',
  'spline-fit-only-unsupported': '样条只有拟合点、没有控制点，不猜控制网',
  'curve-invalid': '几何数据不合法，无法转换',
  'ellipse-spline-unsupported': 'ELLIPSE / SPLINE 被当前解析器归为 other（旧版 DRAFT 内核）',
  'kind-not-importable': '不是可显示的几何类型',
})

const KIND_WARNINGS: Readonly<Record<string, string>> = Object.freeze({
  text: '文字图元（text）',
  mtext: '多行文字图元（mtext）',
  hatch: '填充图元（hatch）',
  dimension: '标注图元（dimension）',
  point: '点图元（point）',
  face3d: '三维面图元（face3d）',
  viewport: '视口图元（viewport）',
  other: '契约外 / 其它图元（other）',
})

function sortedRecord(source: ReadonlyMap<string, number>): Record<string, number> {
  const result: Record<string, number> = {}
  for (const key of [...source.keys()].sort()) result[key] = source.get(key) ?? 0
  return result
}

/* ─────────────────────────── 主入口 ─────────────────────────── */

/**
 * 图纸 → 按图层合并的线段几何。
 *
 * @param document 解析后的图纸（`DraftDocument`）
 * @param transform 单位 / 原点 / 旋转（原点 z 即参照平面的标高）
 * @throws {ReferenceGeometryError} 线段总数超过 {@link MAX_REFERENCE_SEGMENTS}
 */
export function buildReferenceGeometry(
  document: DraftDocument,
  transform: ReferenceTransform,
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
  // 几何统一压到 XY 平面：先用 z=0 的原点换算，采样后再把 z 统一成 origin z。
  const flatTransform: AxesImportTransform = {
    unitScale,
    origin: [origin[0], origin[1], 0],
    rotation: transform.rotation,
  }

  const blockByName = new Map<string, (typeof document.blocks)[number]>()
  for (const block of document.blocks) blockByName.set(block.name, block)

  const layers = new Map<string, number[]>()
  const skippedByKind = new Map<string, number>()
  const skippedByReason = new Map<string, number>()
  let skippedTotal = 0
  let segmentCount = 0

  const bump = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1)
  }

  const noteSkipped = (kind: string, reason?: string): void => {
    skippedTotal += 1
    bump(skippedByKind, kind)
    if (reason !== undefined) bump(skippedByReason, reason)
  }

  const pushPolyline = (layerName: string, points: readonly (readonly number[])[]): void => {
    for (let index = 0; index + 1 < points.length; index += 1) {
      const from = points[index]!
      const to = points[index + 1]!
      const dx = to[0]! - from[0]!
      const dy = to[1]! - from[1]!
      const dz = to[2]! - from[2]!
      if (dx === 0 && dy === 0 && dz === 0) continue
      if (segmentCount >= MAX_REFERENCE_SEGMENTS) {
        throw new ReferenceGeometryError(
          'reference-geometry-too-large',
          `参照几何超过上限 ${MAX_REFERENCE_SEGMENTS} 条线段；请拆分图纸或关闭部分参照。`,
        )
      }
      let positions = layers.get(layerName)
      if (positions === undefined) {
        positions = []
        layers.set(layerName, positions)
      }
      positions.push(from[0]!, from[1]!, from[2]!, to[0]!, to[1]!, to[2]!)
      segmentCount += 1
    }
  }

  /** 把一条已转换曲线采样成线段；`originZ` 强制压到参照平面。 */
  const addCurve = (layerName: string, curve: CurveConversion & { readonly ok: true }): void => {
    const sampled = sampleCurveShape(curve.curve, REFERENCE_CURVE_SAMPLES)
    if (sampled.length < 2) {
      noteSkipped('curve', 'curve-invalid')
      return
    }
    const points = sampled.map((point) => [point[0], point[1], elevation] as const)
    pushPolyline(layerName, points)
  }

  /** 已转换的图元（支持 kind 才调用）；失败计数并记原因。 */
  const addEntity = (entity: DraftEntity): void => {
    if (SUPPORTED_GEOMETRY_KINDS.has(entity.kind)) {
      const converted = convertAxesDrawingEntity(entity, flatTransform)
      if (!converted.ok) {
        noteSkipped(entity.kind, converted.code)
        return
      }
      addCurve(entity.layer, converted)
      return
    }
    const rawType = String(entity.rawType || '').toUpperCase()
    if (entity.kind === 'other' && (rawType === 'ELLIPSE' || rawType === 'SPLINE')) {
      noteSkipped('other', 'ellipse-spline-unsupported')
      return
    }
    noteSkipped(entity.kind)
  }

  /** 块内图元的坐标变换（只支持简单二维图元；文字等交给调用方跳过）。 */
  const transformedEntity = (entity: DraftEntity, frame: Affine): DraftEntity | null => {
    const p = Array.isArray(entity.points) ? entity.points : []
    switch (entity.kind) {
      case 'line': {
        if (p.length < 4 || !isFinitePair(p[0], p[1]) || !isFinitePair(p[2], p[3])) return null
        const a = applyAffine(frame, p[0]!, p[1]!)
        const b = applyAffine(frame, p[2]!, p[3]!)
        return {
          kind: 'line',
          rawType: entity.rawType,
          layer: entity.layer,
          points: [a[0], a[1], b[0], b[1]],
        }
      }
      case 'polyline': {
        if (p.length < 4 || p.length % 2 !== 0) return null
        const points: number[] = []
        for (let index = 0; index + 1 < p.length; index += 2) {
          if (!isFinitePair(p[index], p[index + 1])) return null
          const mapped = applyAffine(frame, p[index]!, p[index + 1]!)
          points.push(mapped[0], mapped[1])
        }
        return {
          kind: 'polyline',
          rawType: entity.rawType,
          layer: entity.layer,
          points,
          ...(entity.closed === true ? { closed: true } : {}),
          ...(entity.bulges === undefined ? {} : { bulges: entity.bulges }),
        }
      }
      case 'polyline3d': {
        const points3d = Array.isArray(entity.points3d) ? entity.points3d : []
        if (points3d.length < 6 || points3d.length % 3 !== 0) return null
        const points: number[] = []
        for (let index = 0; index + 2 < points3d.length; index += 3) {
          const x = points3d[index]
          const y = points3d[index + 1]
          if (!isFinitePair(x, y)) return null
          const mapped = applyAffine(frame, x!, y!)
          points.push(mapped[0], mapped[1])
        }
        return {
          kind: 'polyline',
          rawType: entity.rawType,
          layer: entity.layer,
          points,
          ...(entity.closed === true ? { closed: true } : {}),
        }
      }
      case 'circle': {
        if (p.length < 3 || !isFinitePair(p[0], p[1]) || typeof p[2] !== 'number' || !(p[2] > 0)) {
          return null
        }
        const center = applyAffine(frame, p[0]!, p[1]!)
        const radius = p[2] * affineRadiusScale(frame)
        if (!(radius > 0)) return null
        return {
          kind: 'circle',
          rawType: entity.rawType,
          layer: entity.layer,
          points: [center[0], center[1], radius],
          ...(entity.normal === undefined ? {} : { normal: entity.normal }),
        }
      }
      case 'arc': {
        if (
          p.length < 5 ||
          !isFinitePair(p[0], p[1]) ||
          typeof p[2] !== 'number' ||
          !(p[2] > 0) ||
          typeof p[3] !== 'number' ||
          !Number.isFinite(p[3]) ||
          typeof p[4] !== 'number' ||
          !Number.isFinite(p[4])
        ) {
          return null
        }
        const center = applyAffine(frame, p[0]!, p[1]!)
        const radius = p[2] * affineRadiusScale(frame)
        if (!(radius > 0)) return null
        const rotation = affineRotation(frame)
        return {
          kind: 'arc',
          rawType: entity.rawType,
          layer: entity.layer,
          points: [center[0], center[1], radius, p[3] + rotation, p[4] + rotation],
          ...(entity.normal === undefined ? {} : { normal: entity.normal }),
        }
      }
      default:
        return null
    }
  }

  const expandInsert = (
    insert: DraftEntity,
    outer: Affine,
    depth: number,
    activeBlocks: ReadonlySet<string>,
  ): void => {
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
    const attributes = Array.isArray(insert.attributes) ? insert.attributes : []
    for (const attribute of attributes) {
      // 属性是文字；首版不渲染文字，但必须计数（不能静默丢）。
      if (attribute === null || typeof attribute !== 'object') continue
      noteSkipped('text', 'block-attributes')
    }
    const frame = composeAffine(outer, insertAffine(insert))
    const nextActive = new Set(activeBlocks)
    nextActive.add(blockName)
    for (const entity of block.entities) {
      if (entity.kind === 'insert') {
        expandInsert(entity, frame, depth + 1, nextActive)
        continue
      }
      if (entity.kind === 'ellipse' || entity.kind === 'spline') {
        noteSkipped(entity.kind, 'block-curve-unsupported')
        continue
      }
      if (!SUPPORTED_GEOMETRY_KINDS.has(entity.kind)) {
        const rawType = String(entity.rawType || '').toUpperCase()
        if (entity.kind === 'other' && (rawType === 'ELLIPSE' || rawType === 'SPLINE')) {
          noteSkipped('other', 'ellipse-spline-unsupported')
        } else {
          noteSkipped(entity.kind)
        }
        continue
      }
      const transformed = transformedEntity(entity, frame)
      if (transformed === null) {
        noteSkipped(entity.kind, 'curve-invalid')
        continue
      }
      addEntity(transformed)
    }
  }

  for (const entity of document.entities()) {
    if (entity.kind === 'insert') {
      expandInsert(entity, IDENTITY_AFFINE, 0, new Set())
      continue
    }
    addEntity(entity)
  }

  const layerOrder = new Map<string, number>()
  document.layers.forEach((name, index) => {
    if (!layerOrder.has(name)) layerOrder.set(name, index)
  })
  const layerNames = [...layers.keys()].sort((left, right) => {
    const leftOrder = layerOrder.get(left)
    const rightOrder = layerOrder.get(right)
    if (leftOrder !== undefined && rightOrder !== undefined) return leftOrder - rightOrder
    if (leftOrder !== undefined) return -1
    if (rightOrder !== undefined) return 1
    return left.localeCompare(right)
  })
  const layerResults: ReferenceLayerGeometry[] = layerNames.map((name) => ({
    name,
    positions: layers.get(name) ?? [],
  }))

  /* ── warnings：每类跳过原因都明说，不静默空白 ── */
  const warnings: string[] = []
  if (document.skipped > 0) {
    warnings.push(
      `解析器报告 ${document.skipped} 个图元无法处理；这些图元不会出现在参照几何里。`,
    )
  }
  for (const [kind, message] of Object.entries(KIND_WARNINGS)) {
    const count = skippedByKind.get(kind) ?? 0
    if (count > 0) warnings.push(`跳过 ${count} 个${message}：参照首版不渲染这类图元。`)
  }
  for (const [reason, message] of Object.entries(REASON_MESSAGES)) {
    const count = skippedByReason.get(reason) ?? 0
    if (count > 0) warnings.push(`跳过 ${count} 个图元（${reason}）：${message}。`)
  }
  if (segmentCount === 0) {
    warnings.push(
      '没有可显示的线框几何：参照首版只显示 line / polyline / circle / arc / ellipse / spline 与块内这些图元。',
    )
  }

  return {
    layers: layerResults,
    segmentCount,
    skipped: {
      total: skippedTotal,
      byKind: sortedRecord(skippedByKind),
      byReason: sortedRecord(skippedByReason),
    },
    warnings,
  }
}
