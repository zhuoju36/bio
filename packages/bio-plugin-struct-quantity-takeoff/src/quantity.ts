/**
 * 工程量统计的**只读派生服务**（ADR-0105）。
 *
 * 体积、质量与未统计项由本插件内置的材料派生统一计算（原 ADR-0086 的能力已并入）；
 * 本模块新增按单个组筛选、按构件聚合以及内/外表面积与重量：
 *
 * - 杆件外表面积 = 截面外轮廓周长 × 构件长度；封闭空心截面（圆管 / 方管 / 箱形）
 *   另有内表面积 = 内轮廓周长 × 构件长度；实心与开口截面内表面积为 0；
 * - 杆件/索的表面积为侧表面积，不含端面（端盖）；相邻构件之间的接触面不扣除；
 * - 面构件按有厚度板体：外表面积 = 2 × 平面面积 + 厚度 × 平面轮廓周长，内表面积 = 0；
 * - 体块按外表面全部三角形面积之和（tet4 四个三角面；hex8 六个四边形各按三角化）；
 * - 组合截面（多 part）的外/内轮廓是并集边界，不能由各 part 周长直接相加得到，
 *   本版把表面积标为不可用并进入结构化 skipped，体积/重量/质量仍照常统计。
 *
 * 本模块不写文档、不要求求解、不依赖求解锁；所有长度/面积为文档 SI 单位。
 * 对畸形文档不抛异常，几何或引用问题一律转成结构化 skipped / issue。
 */

import type {
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import {
  computeMaterialTakeoff,
} from './material-core.ts'
import type {
  MaterialTakeoffAnalysisPort,
  MaterialTakeoffDetailRow,
  MaterialTakeoffFacets,
  MaterialTakeoffResult,
  MaterialTakeoffSkipped,
} from './material-core.ts'

/* ────────────────────────────── 对外类型 ────────────────────────────── */

/** 工程量明细的构件种类（link 是连接刚度抽象，不计入）。 */
export const QUANTITY_TAKEOFF_MEMBER_KINDS = ['frame', 'surface', 'solid', 'cable'] as const
export type QuantityTakeoffMemberKind = (typeof QUANTITY_TAKEOFF_MEMBER_KINDS)[number]

export const QUANTITY_TAKEOFF_DETAIL_LIMIT_DEFAULT = 200
export const QUANTITY_TAKEOFF_DETAIL_LIMIT_MAX = 5000

/** 工程量过滤条件：只支持按单个组筛选；不传 = 全部构件。 */
export interface QuantityTakeoffFilters {
  readonly groupId?: number
}

export interface QuantityTakeoffIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 构件级工程量明细（每个构件一行）。 */
export interface QuantityTakeoffMemberRow {
  readonly memberId: number
  readonly memberName: string
  readonly memberKind: QuantityTakeoffMemberKind
  readonly sectionId: string
  readonly sectionIds: readonly string[]
  readonly sectionName: string
  readonly materialIds: readonly string[]
  readonly materialNames: readonly string[]
  readonly groupIds: readonly number[]
  readonly groupNames: readonly string[]
  /** 杆件 / 索的长度（m）；面 / 体块为 null。 */
  readonly length: number | null
  /** 外表面积（m²）；不可用时为 null（原因见 skipped）。 */
  readonly outerSurfaceArea: number | null
  /** 内表面积（m²）；实心 / 开口截面为 0，不可用时为 null。 */
  readonly innerSurfaceArea: number | null
  readonly surfaceAreaAvailable: boolean
  readonly volume: number
  /** 重量（kN）；重度缺失 / 非法时为 null。 */
  readonly weight: number | null
  /** 质量（t）；重度缺失 / 非法时为 null。 */
  readonly mass: number | null
  readonly massAvailable: boolean
}

export interface QuantityTakeoffSummaryRow {
  /** null 仅用于“全部”视图里的“未分组”行。 */
  readonly groupId: number | null
  readonly groupName: string
  readonly memberCount: number
  readonly outerSurfaceArea: number
  readonly innerSurfaceArea: number
  readonly surfaceAreaAvailable: boolean
  readonly volume: number
  readonly weight: number | null
  readonly mass: number | null
  readonly massAvailable: boolean
}

export interface QuantityTakeoffTotals {
  readonly memberCount: number
  readonly outerSurfaceArea: number
  readonly innerSurfaceArea: number
  readonly surfaceAreaAvailable: boolean
  readonly volume: number
  readonly weight: number | null
  readonly mass: number | null
  readonly massAvailable: boolean
}

export interface QuantityTakeoffFacets {
  readonly groups: MaterialTakeoffFacets['groups']
}

export interface QuantityTakeoffMeta {
  readonly documentGuid: string
  readonly documentName: string
  readonly revision: number | null
  readonly documentHash: string
  readonly generatedAt: string
  readonly units: {
    readonly length: 'm'
    readonly area: 'm2'
    readonly volume: 'm3'
    readonly weight: 'kN'
    readonly mass: 't'
    readonly density: 'kN/m3'
    readonly weightFormula: string
    readonly massFormula: string
  }
  readonly filters: QuantityTakeoffFilters
  readonly scope: {
    readonly included: readonly string[]
    readonly excluded: readonly string[]
    readonly notes: readonly string[]
  }
  readonly counts: {
    readonly summaryRows: number
    readonly detailRows: number
    readonly skipped: number
    readonly members: number
    readonly surfaceUnavailableMembers: number
  }
}

export interface QuantityTakeoffResult {
  /** 按组汇总：选中单个组时只有该组一行；未选组时为各组 + 未分组行。 */
  readonly summary: readonly QuantityTakeoffSummaryRow[]
  /** 当前过滤范围的合计（选中组时即该组合计；未选组时全部构件合计）。 */
  readonly totals: QuantityTakeoffTotals
  readonly details: readonly QuantityTakeoffMemberRow[]
  readonly skipped: readonly MaterialTakeoffSkipped[]
  readonly meta: QuantityTakeoffMeta
  readonly facets: QuantityTakeoffFacets
}

export interface QuantityTakeoffOptions {
  readonly filters?: QuantityTakeoffFilters
  readonly revision?: number | null
  readonly generatedAt?: string
}

export type QuantityTakeoffOutcome =
  | { readonly ok: true; readonly result: QuantityTakeoffResult }
  | { readonly ok: false; readonly issues: readonly QuantityTakeoffIssue[] }

export type QuantityTakeoffRequestOutcome =
  | { readonly ok: true; readonly result: QuantityTakeoffResult }
  | { readonly ok: false; readonly status: number; readonly issues: readonly QuantityTakeoffIssue[] }

/* ────────────────────────────── 小工具 ────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isPoint3(value: unknown): value is readonly [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function describe(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? String(value) : text
  } catch {
    return '<无法显示的值>'
  }
}

function sortUniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText)
}

/* ────────────────────────────── 截面周长 ────────────────────────────── */

interface PerimeterPair {
  readonly outer: number
  readonly inner: number
}

type PerimeterResult =
  | { readonly ok: true; readonly value: PerimeterPair }
  | { readonly ok: false; readonly reason: string }

function perimeterFailure(reason: string): PerimeterResult {
  return { ok: false, reason }
}

/**
 * 单 part 截面的外/内轮廓周长（m）。
 *
 * 这些公式与 `bio-struct-analysis` 的截面轮廓定义同口径（名义尺寸、忽略圆角），
 * 但只用于工程量表面积，不改写截面刚度公式；参数非法时返回可读原因。
 */
export function sectionPartPerimeters(rawPart: unknown): PerimeterResult {
  if (!isRecord(rawPart)) return perimeterFailure('截面 part 不是对象')
  const shape = rawPart['shape']
  const positive = (key: string): number | undefined => {
    const value = rawPart[key]
    return isPositiveFinite(value) ? value : undefined
  }
  switch (shape) {
    case 'rect': {
      const width = positive('width')
      const height = positive('height')
      if (width === undefined || height === undefined) {
        return perimeterFailure('矩形截面宽 / 高缺失或非正')
      }
      return { ok: true, value: { outer: 2 * (width + height), inner: 0 } }
    }
    case 'circle': {
      const diameter = positive('diameter')
      if (diameter === undefined) return perimeterFailure('圆形截面直径缺失或非正')
      return { ok: true, value: { outer: Math.PI * diameter, inner: 0 } }
    }
    case 'circle-tube': {
      const outer = positive('outer')
      const thickness = positive('thickness')
      if (outer === undefined || thickness === undefined) {
        return perimeterFailure('圆管外径 / 壁厚缺失或非正')
      }
      const innerDiameter = outer - 2 * thickness
      if (!(innerDiameter > 0)) return perimeterFailure('圆管内径 outer − 2·thickness 必须大于 0')
      return {
        ok: true,
        value: { outer: Math.PI * outer, inner: Math.PI * innerDiameter },
      }
    }
    case 'rect-tube':
    case 'box': {
      const widthKey = shape === 'box' ? 'width' : 'outer'
      const heightKey = shape === 'box' ? 'height' : 'height'
      const thicknessKey = shape === 'box' ? 'wallThickness' : 'thickness'
      const width = positive(widthKey)
      const rawHeight = rawPart[heightKey]
      // rect-tube 的 height 可省略，缺省 = outer；box 的 height 必填。
      const height =
        shape === 'rect-tube' && rawHeight === undefined
          ? positive('outer')
          : isPositiveFinite(rawHeight)
            ? rawHeight
            : undefined
      const thickness = positive(thicknessKey)
      if (width === undefined || height === undefined || thickness === undefined) {
        return perimeterFailure('空心矩形截面的外宽 / 外高 / 壁厚缺失或非正')
      }
      const innerWidth = width - 2 * thickness
      const innerHeight = height - 2 * thickness
      if (!(innerWidth > 0 && innerHeight > 0)) {
        return perimeterFailure('空心矩形截面的内净尺寸必须大于 0')
      }
      return {
        ok: true,
        value: {
          outer: 2 * (width + height),
          inner: 2 * (innerWidth + innerHeight),
        },
      }
    }
    case 'I': {
      const height = positive('height')
      const topWidth = positive('flangeWidth')
      const topThickness = positive('flangeThickness')
      const webThickness = positive('webThickness')
      const bottomWidth = positive('bottomFlangeWidth')
      const bottomThickness = positive('bottomFlangeThickness')
      if (
        height === undefined ||
        topWidth === undefined ||
        topThickness === undefined ||
        webThickness === undefined ||
        bottomWidth === undefined ||
        bottomThickness === undefined
      ) {
        return perimeterFailure('工字形截面的尺寸缺失或非正')
      }
      if (
        !(height - topThickness - bottomThickness > 0) ||
        topWidth < webThickness ||
        bottomWidth < webThickness
      ) {
        return perimeterFailure('工字形截面的腹板净高 / 翼缘宽非法')
      }
      return {
        ok: true,
        // 外轮廓：上下翼缘各两条水平边 + 四个端面 + 腹板两侧，翼缘厚项相消。
        value: { outer: 2 * (topWidth + bottomWidth + height - webThickness), inner: 0 },
      }
    }
    case 'tee': {
      const height = positive('height')
      const flangeWidth = positive('flangeWidth')
      const flangeThickness = positive('flangeThickness')
      const webThickness = positive('webThickness')
      if (
        height === undefined ||
        flangeWidth === undefined ||
        flangeThickness === undefined ||
        webThickness === undefined
      ) {
        return perimeterFailure('T 形截面的尺寸缺失或非正')
      }
      if (!(height - flangeThickness > 0) || flangeWidth < webThickness) {
        return perimeterFailure('T 形截面的腹板净高 / 翼缘宽非法')
      }
      return { ok: true, value: { outer: 2 * (flangeWidth + height), inner: 0 } }
    }
    case 'channel': {
      const height = positive('height')
      const flangeWidth = positive('flangeWidth')
      const flangeThickness = positive('flangeThickness')
      const webThickness = positive('webThickness')
      if (
        height === undefined ||
        flangeWidth === undefined ||
        flangeThickness === undefined ||
        webThickness === undefined
      ) {
        return perimeterFailure('槽钢截面的尺寸缺失或非正')
      }
      if (!(height - 2 * flangeThickness > 0) || flangeWidth < webThickness) {
        return perimeterFailure('槽钢截面的腹板净高 / 翼缘宽非法')
      }
      return {
        ok: true,
        value: {
          outer: 2 * (height + 2 * flangeWidth - webThickness),
          inner: 0,
        },
      }
    }
    case 'angle': {
      const legA = positive('legA')
      const legB = positive('legB')
      const thickness = positive('thickness')
      if (legA === undefined || legB === undefined || thickness === undefined) {
        return perimeterFailure('角钢截面的肢长 / 肢厚缺失或非正')
      }
      if (thickness > legA || thickness > legB) {
        return perimeterFailure('角钢肢厚不能大于肢长')
      }
      // 六条外边的肢厚项两两相消：两肢外伸长度 + 两肢内侧净长。
      return { ok: true, value: { outer: 2 * (legA + legB), inner: 0 } }
    }
    case 'zed': {
      const height = positive('height')
      const flangeWidth = positive('flangeWidth')
      const flangeThickness = positive('flangeThickness')
      const webThickness = positive('webThickness')
      if (
        height === undefined ||
        flangeWidth === undefined ||
        flangeThickness === undefined ||
        webThickness === undefined
      ) {
        return perimeterFailure('Z 形截面的尺寸缺失或非正')
      }
      if (!(height - 2 * flangeThickness > 0) || flangeWidth < webThickness) {
        return perimeterFailure('Z 形截面的腹板净高 / 翼缘宽非法')
      }
      return {
        ok: true,
        value: {
          outer: 2 * height + 4 * flangeWidth - 2 * webThickness,
          inner: 0,
        },
      }
    }
    case 'rebar-layer': {
      const diameter = positive('barDiameter')
      const count = rawPart['barCount']
      if (diameter === undefined || !isPositiveInteger(count)) {
        return perimeterFailure('钢筋层截面的直径 / 根数缺失或非正')
      }
      return { ok: true, value: { outer: count * Math.PI * diameter, inner: 0 } }
    }
    case 'general':
      return perimeterFailure('general 等效截面没有真实材料轮廓，不能计算表面积')
    default:
      return perimeterFailure(`未知截面 part 形状 ${describe(shape)}`)
  }
}

/* ────────────────────────────── 文档几何索引 ────────────────────────────── */

interface GeometryIndex {
  readonly jointById: ReadonlyMap<number, readonly [number, number, number]>
  readonly frameSections: ReadonlyMap<string, unknown>
  readonly surfaceSections: ReadonlyMap<string, unknown>
  readonly solidSections: ReadonlyMap<string, unknown>
  readonly cableSections: ReadonlyMap<string, unknown>
  readonly rawMemberById: ReadonlyMap<number, Record<string, unknown>>
}

function indexSections(list: unknown): Map<string, unknown> {
  const map = new Map<string, unknown>()
  for (const raw of asArray(list)) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    if (typeof id === 'string' && id !== '' && !map.has(id)) map.set(id, raw)
  }
  return map
}

function buildGeometryIndex(doc: ProjectDocumentV8): GeometryIndex {
  const jointById = new Map<number, readonly [number, number, number]>()
  for (const raw of asArray(doc.joints)) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    const coords = raw['coords']
    if (isPositiveInteger(id) && isPoint3(coords) && !jointById.has(id)) {
      jointById.set(id, [coords[0], coords[1], coords[2]])
    }
  }
  const rawMemberById = new Map<number, Record<string, unknown>>()
  for (const raw of asArray(doc.members)) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    if (isPositiveInteger(id) && !rawMemberById.has(id)) rawMemberById.set(id, raw)
  }
  return {
    jointById,
    frameSections: indexSections(doc.frameSections),
    surfaceSections: indexSections(doc.surfaceSections),
    solidSections: indexSections(doc.solidSections),
    cableSections: indexSections(doc.cableSections),
    rawMemberById,
  }
}

function jointCoordsOf(
  index: GeometryIndex,
  rawJoints: unknown,
  allowedCounts: readonly number[],
): readonly (readonly [number, number, number])[] | undefined {
  if (!Array.isArray(rawJoints) || !allowedCounts.includes(rawJoints.length)) return undefined
  const coords: (readonly [number, number, number])[] = []
  for (const id of rawJoints) {
    if (!isPositiveInteger(id)) return undefined
    const point = index.jointById.get(id)
    if (point === undefined) return undefined
    coords.push(point)
  }
  return coords
}

function distance(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2])
}

function triangleArea(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
): number {
  const abx = b[0] - a[0]
  const aby = b[1] - a[1]
  const abz = b[2] - a[2]
  const acx = c[0] - a[0]
  const acy = c[1] - a[1]
  const acz = c[2] - a[2]
  const cx = aby * acz - abz * acy
  const cy = abz * acx - abx * acz
  const cz = abx * acy - aby * acx
  return Math.hypot(cx, cy, cz) / 2
}

function quadArea(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
  d: readonly [number, number, number],
): number {
  // 体块面按 1-2-3 + 1-3-4 三角化；与求积的同一四边形顶点顺序一致。
  return triangleArea(a, b, c) + triangleArea(a, c, d)
}

function solidSurfaceArea(
  vertices: readonly (readonly [number, number, number])[],
): number | undefined {
  if (vertices.length === 4) {
    const [a, b, c, d] = vertices
    if (a === undefined || b === undefined || c === undefined || d === undefined) return undefined
    return (
      triangleArea(a, b, c) +
      triangleArea(a, d, b) +
      triangleArea(b, d, c) +
      triangleArea(c, d, a)
    )
  }
  if (vertices.length === 8) {
    const faces: readonly (readonly [number, number, number, number])[] = [
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ]
    let area = 0
    for (const [i, j, k, l] of faces) {
      const a = vertices[i]
      const b = vertices[j]
      const c = vertices[k]
      const d = vertices[l]
      if (a === undefined || b === undefined || c === undefined || d === undefined) return undefined
      area += quadArea(a, b, c, d)
    }
    return area
  }
  return undefined
}

type MemberSurfaceResult =
  | { readonly ok: true; readonly outer: number; readonly inner: number }
  | { readonly ok: false; readonly reason: string }

function finiteArea(outer: number, inner: number): MemberSurfaceResult | undefined {
  if (
    Number.isFinite(outer) &&
    outer >= 0 &&
    Number.isFinite(inner) &&
    inner >= 0
  ) {
    return { ok: true, outer, inner }
  }
  return undefined
}

function singlePartSection(
  sectionRaw: unknown,
  label: string,
): { readonly ok: true; readonly part: unknown } | { readonly ok: false; readonly reason: string } {
  if (!isRecord(sectionRaw)) {
    return { ok: false, reason: `${label}的截面定义缺失或不是对象` }
  }
  const parts = sectionRaw['parts']
  if (!Array.isArray(parts) || parts.length === 0) {
    return { ok: false, reason: `${label}的截面没有 parts` }
  }
  if (parts.length !== 1 || sectionRaw['kind'] === 'composite') {
    return {
      ok: false,
      reason: `${label}是组合截面（多 part）：外/内轮廓并集边界不能由各 part 周长相加得到`,
    }
  }
  return { ok: true, part: parts[0] }
}

function positiveField(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key]
  return isPositiveFinite(value) ? value : undefined
}

function rectFrustumLateralArea(
  b1: number,
  h1: number,
  b2: number,
  h2: number,
  span: number,
): number {
  return (
    (b1 + b2) * Math.hypot(span, (h2 - h1) / 2) +
    (h1 + h2) * Math.hypot(span, (b2 - b1) / 2)
  )
}

/**
 * 线性变截面单段（轴向长度 `span`）的精确侧表面积（考虑圆台 / 棱台斜长因子 √(1 + slope²)）。
 *
 * 覆盖所有线性变截面支持的单 part 形状（circle / circle-tube / rect / rect-tube / box / I）；
 * 若遇到其它未知或异形组合则退回两端周长平均 × 段长。
 */
function linearTaperSegmentArea(
  lowerPart: unknown,
  upperPart: unknown,
  lowerPerimeter: PerimeterPair,
  upperPerimeter: PerimeterPair,
  span: number,
): PerimeterPair {
  if (isRecord(lowerPart) && isRecord(upperPart) && lowerPart['shape'] === upperPart['shape']) {
    const shape = lowerPart['shape']
    switch (shape) {
      case 'circle': {
        const d1 = positiveField(lowerPart, 'diameter')
        const d2 = positiveField(upperPart, 'diameter')
        if (d1 !== undefined && d2 !== undefined) {
          const slant = Math.hypot(span, (d2 - d1) / 2)
          return { outer: Math.PI * 0.5 * (d1 + d2) * slant, inner: 0 }
        }
        break
      }
      case 'circle-tube': {
        const d1 = positiveField(lowerPart, 'outer')
        const t1 = positiveField(lowerPart, 'thickness')
        const d2 = positiveField(upperPart, 'outer')
        const t2 = positiveField(upperPart, 'thickness')
        if (d1 !== undefined && t1 !== undefined && d2 !== undefined && t2 !== undefined) {
          const id1 = d1 - 2 * t1
          const id2 = d2 - 2 * t2
          if (id1 > 0 && id2 > 0) {
            const outerSlant = Math.hypot(span, (d2 - d1) / 2)
            const innerSlant = Math.hypot(span, (id2 - id1) / 2)
            return {
              outer: Math.PI * 0.5 * (d1 + d2) * outerSlant,
              inner: Math.PI * 0.5 * (id1 + id2) * innerSlant,
            }
          }
        }
        break
      }
      case 'rect': {
        const b1 = positiveField(lowerPart, 'width')
        const h1 = positiveField(lowerPart, 'height')
        const b2 = positiveField(upperPart, 'width')
        const h2 = positiveField(upperPart, 'height')
        if (b1 !== undefined && h1 !== undefined && b2 !== undefined && h2 !== undefined) {
          return { outer: rectFrustumLateralArea(b1, h1, b2, h2, span), inner: 0 }
        }
        break
      }
      case 'rect-tube':
      case 'box': {
        const isBox = shape === 'box'
        const widthKey = isBox ? 'width' : 'outer'
        const thicknessKey = isBox ? 'wallThickness' : 'thickness'
        const b1 = positiveField(lowerPart, widthKey)
        const b2 = positiveField(upperPart, widthKey)
        const t1 = positiveField(lowerPart, thicknessKey)
        const t2 = positiveField(upperPart, thicknessKey)
        const h1 =
          !isBox && lowerPart['height'] === undefined ? b1 : positiveField(lowerPart, 'height')
        const h2 =
          !isBox && upperPart['height'] === undefined ? b2 : positiveField(upperPart, 'height')
        if (
          b1 !== undefined &&
          h1 !== undefined &&
          t1 !== undefined &&
          b2 !== undefined &&
          h2 !== undefined &&
          t2 !== undefined
        ) {
          const ib1 = b1 - 2 * t1
          const ih1 = h1 - 2 * t1
          const ib2 = b2 - 2 * t2
          const ih2 = h2 - 2 * t2
          if (ib1 > 0 && ih1 > 0 && ib2 > 0 && ih2 > 0) {
            return {
              outer: rectFrustumLateralArea(b1, h1, b2, h2, span),
              inner: rectFrustumLateralArea(ib1, ih1, ib2, ih2, span),
            }
          }
        }
        break
      }
      case 'I': {
        const h1 = positiveField(lowerPart, 'height')
        const bt1 = positiveField(lowerPart, 'flangeWidth')
        const tt1 = positiveField(lowerPart, 'flangeThickness')
        const tw1 = positiveField(lowerPart, 'webThickness')
        const bb1 = positiveField(lowerPart, 'bottomFlangeWidth')
        const tb1 = positiveField(lowerPart, 'bottomFlangeThickness')
        const h2 = positiveField(upperPart, 'height')
        const bt2 = positiveField(upperPart, 'flangeWidth')
        const tt2 = positiveField(upperPart, 'flangeThickness')
        const tw2 = positiveField(upperPart, 'webThickness')
        const bb2 = positiveField(upperPart, 'bottomFlangeWidth')
        const tb2 = positiveField(upperPart, 'bottomFlangeThickness')
        if (
          h1 !== undefined &&
          bt1 !== undefined &&
          tt1 !== undefined &&
          tw1 !== undefined &&
          bb1 !== undefined &&
          tb1 !== undefined &&
          h2 !== undefined &&
          bt2 !== undefined &&
          tt2 !== undefined &&
          tw2 !== undefined &&
          bb2 !== undefined &&
          tb2 !== undefined
        ) {
          const hw1 = h1 - tt1 - tb1
          const hw2 = h2 - tt2 - tb2
          if (hw1 > 0 && hw2 > 0 && bt1 >= tw1 && bb1 >= tw1 && bt2 >= tw2 && bb2 >= tw2) {
            const outerFlangeSlant = Math.hypot(span, (h2 - h1) / 2)
            const topEdgeSlant = Math.hypot(span, (bt2 - bt1) / 2)
            const bottomEdgeSlant = Math.hypot(span, (bb2 - bb1) / 2)
            const topInnerSlant = Math.hypot(span, h2 / 2 - tt2 - (h1 / 2 - tt1))
            const bottomInnerSlant = Math.hypot(span, h2 / 2 - tb2 - (h1 / 2 - tb1))
            const webSlant = Math.hypot(span, (tw2 - tw1) / 2)
            const outer =
              0.5 * (bt1 + bt2 + bb1 + bb2) * outerFlangeSlant +
              (tt1 + tt2) * topEdgeSlant +
              (tb1 + tb2) * bottomEdgeSlant +
              0.5 * (bt1 - tw1 + (bt2 - tw2)) * topInnerSlant +
              0.5 * (bb1 - tw1 + (bb2 - tw2)) * bottomInnerSlant +
              (hw1 + hw2) * webSlant
            return { outer, inner: 0 }
          }
        }
        break
      }
      default:
        break
    }
  }
  return {
    outer: 0.5 * (lowerPerimeter.outer + upperPerimeter.outer) * span,
    inner: 0.5 * (lowerPerimeter.inner + upperPerimeter.inner) * span,
  }
}

function frameSurface(
  index: GeometryIndex,
  rawMember: Record<string, unknown>,
  detail: MaterialTakeoffDetailRow,
): MemberSurfaceResult {
  const rawTaper = rawMember['taper']
  const length = detail.length
  if (length === null || !isPositiveFinite(length)) {
    return { ok: false, reason: '构件长度不可用，无法计算侧表面积' }
  }
  if (rawTaper !== undefined) {
    if (!isRecord(rawTaper)) return { ok: false, reason: '变截面 taper 不是对象，无法计算表面积' }
    const taperKind = rawTaper['kind']
    if (taperKind !== 'linear' && taperKind !== 'stepped') {
      return { ok: false, reason: `变截面 taper.kind=${describe(taperKind)} 不支持表面积积分` }
    }
    const rawStations = rawTaper['stations']
    if (!Array.isArray(rawStations) || rawStations.length < 2) {
      return { ok: false, reason: '变截面桩号不足 2 个，无法计算表面积' }
    }
    interface Station {
      readonly at: number
      readonly part: unknown
      readonly perimeter: PerimeterPair
    }
    const stations: Station[] = []
    let previousAt: number | undefined
    for (const rawStation of rawStations) {
      if (!isRecord(rawStation)) return { ok: false, reason: '变截面桩号不是对象' }
      const at = rawStation['at']
      const sectionId = rawStation['sectionId']
      if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > 1) {
        return { ok: false, reason: '变截面桩号 at 非法' }
      }
      if (previousAt !== undefined && !(at > previousAt)) {
        return { ok: false, reason: '变截面桩号必须严格升序' }
      }
      previousAt = at
      if (typeof sectionId !== 'string' || sectionId === '') {
        return { ok: false, reason: '变截面桩号缺少 sectionId' }
      }
      const section = index.frameSections.get(sectionId)
      const single = singlePartSection(section, '变截面桩号')
      if (!single.ok) return { ok: false, reason: single.reason }
      const perimeter = sectionPartPerimeters(single.part)
      if (!perimeter.ok) return { ok: false, reason: perimeter.reason }
      stations.push({ at, part: single.part, perimeter: perimeter.value })
    }
    const firstStation = stations[0]
    const lastStation = stations[stations.length - 1]
    if (
      firstStation === undefined ||
      lastStation === undefined ||
      firstStation.at !== 0 ||
      lastStation.at !== 1
    ) {
      return { ok: false, reason: '变截面桩号必须首 at=0、末 at=1，表面积不靠外推猜' }
    }
    let outer = 0
    let inner = 0
    for (let stationIndex = 0; stationIndex + 1 < stations.length; stationIndex += 1) {
      const lower = stations[stationIndex]
      const upper = stations[stationIndex + 1]
      if (lower === undefined || upper === undefined) continue
      const span = length * (upper.at - lower.at)
      if (taperKind === 'stepped') {
        outer += lower.perimeter.outer * span
        inner += lower.perimeter.inner * span
      } else {
        const segment = linearTaperSegmentArea(
          lower.part,
          upper.part,
          lower.perimeter,
          upper.perimeter,
          span,
        )
        outer += segment.outer
        inner += segment.inner
      }
    }
    return finiteArea(outer, inner) ?? { ok: false, reason: '变截面表面积积分结果不是有限非负数' }
  }

  const section = index.frameSections.get(detail.sectionId)
  const single = singlePartSection(section, '构件截面')
  if (!single.ok) return { ok: false, reason: single.reason }
  const perimeter = sectionPartPerimeters(single.part)
  if (!perimeter.ok) return { ok: false, reason: perimeter.reason }
  return (
    finiteArea(perimeter.value.outer * length, perimeter.value.inner * length) ?? {
      ok: false,
      reason: '杆件表面积结果不是有限非负数',
    }
  )
}

function surfaceMemberSurface(
  index: GeometryIndex,
  rawMember: Record<string, unknown>,
  detail: MaterialTakeoffDetailRow,
): MemberSurfaceResult {
  const sectionRaw = index.surfaceSections.get(detail.sectionId)
  if (!isRecord(sectionRaw)) return { ok: false, reason: '面截面定义缺失，无法计算板体外表面积' }
  const thickness = sectionRaw['thickness']
  if (!isPositiveFinite(thickness)) {
    return { ok: false, reason: '面截面的 thickness 非法，无法计算板体外表面' }
  }
  const planArea = detail.area
  if (planArea === null || !isPositiveFinite(planArea)) {
    return { ok: false, reason: '面构件平面面积不可用，无法计算外表面积' }
  }
  const corners = jointCoordsOf(index, rawMember['joints'], [3, 4])
  if (corners === undefined) {
    return { ok: false, reason: '面构件的角点 joints 缺失 / 非法，无法计算轮廓周长' }
  }
  let perimeter = 0
  for (let index = 0; index < corners.length; index += 1) {
    const current = corners[index]
    const next = corners[(index + 1) % corners.length]
    if (current === undefined || next === undefined) continue
    perimeter += distance(current, next)
  }
  return (
    finiteArea(2 * planArea + thickness * perimeter, 0) ?? {
      ok: false,
      reason: '面构件外表面积不是有限非负数',
    }
  )
}

function solidMemberSurface(
  index: GeometryIndex,
  rawMember: Record<string, unknown>,
): MemberSurfaceResult {
  const vertices = jointCoordsOf(index, rawMember['joints'], [4, 8])
  if (vertices === undefined) {
    return { ok: false, reason: '体块顶点 joints 缺失 / 非法，无法计算外表面积' }
  }
  const area = solidSurfaceArea(vertices)
  if (area === undefined) return { ok: false, reason: '体块外表面积无法由顶点拓扑计算' }
  return finiteArea(area, 0) ?? { ok: false, reason: '体块外表面积不是有限非负数' }
}

function cableMemberSurface(detail: MaterialTakeoffDetailRow): MemberSurfaceResult {
  const area = detail.area
  const length = detail.length
  if (area === null || !isPositiveFinite(area) || length === null || !isPositiveFinite(length)) {
    return { ok: false, reason: '索截面面积 / 长度不可用，无法计算外表面积' }
  }
  // 索截面只有面积：按圆形截面反推直径，周长 = 2·√(π·A)。
  const outer = 2 * Math.sqrt(Math.PI * area) * length
  return finiteArea(outer, 0) ?? { ok: false, reason: '索外表面积不是有限非负数' }
}

/* ────────────────────────────── 构件聚合 ────────────────────────────── */

function memberRowOf(
  index: GeometryIndex,
  rawMember: Record<string, unknown>,
  details: readonly MaterialTakeoffDetailRow[],
): { readonly row: QuantityTakeoffMemberRow; readonly surfaceIssue?: MaterialTakeoffSkipped } {
  const first = details[0]
  // 调用方只把至少有一条明细的构件传进来；这里的兜底只防止未来误用。
  if (first === undefined) {
    throw new Error('memberRowOf requires at least one detail row')
  }
  let volume = 0
  let massAvailable = true
  let mass = 0
  let weight = 0
  const materialIds: string[] = []
  const materialNames: string[] = []
  for (const detail of details) {
    volume += detail.volume
    if (detail.massAvailable && detail.mass !== null && detail.density !== null) {
      mass += detail.mass
      weight += detail.volume * detail.density
    } else {
      massAvailable = false
    }
    if (!materialIds.includes(detail.materialId)) {
      materialIds.push(detail.materialId)
      materialNames.push(detail.materialName)
    }
  }
  const lengthValues = details
    .map((detail) => detail.length)
    .filter((value): value is number => value !== null)
  const length =
    first.memberKind === 'frame' || first.memberKind === 'cable'
      ? lengthValues[0] ?? null
      : null

  let surface: MemberSurfaceResult
  switch (first.memberKind) {
    case 'frame':
      surface = frameSurface(index, rawMember, first)
      break
    case 'surface':
      surface = surfaceMemberSurface(index, rawMember, first)
      break
    case 'solid':
      surface = solidMemberSurface(index, rawMember)
      break
    case 'cable':
      surface = cableMemberSurface(first)
      break
  }

  const row: QuantityTakeoffMemberRow = {
    memberId: first.memberId,
    memberName: first.memberName,
    memberKind: first.memberKind,
    sectionId: first.sectionId,
    sectionIds: sortUniqueStrings(details.flatMap((detail) => detail.sectionIds)),
    sectionName: first.sectionName,
    materialIds: sortUniqueStrings(materialIds),
    materialNames,
    groupIds: first.groupIds,
    groupNames: first.groupNames,
    length,
    outerSurfaceArea: surface.ok ? surface.outer : null,
    innerSurfaceArea: surface.ok ? surface.inner : null,
    surfaceAreaAvailable: surface.ok,
    volume,
    weight: massAvailable ? weight : null,
    mass: massAvailable ? mass : null,
    massAvailable,
  }
  if (surface.ok) return { row }
  const issue: MaterialTakeoffSkipped = {
    code: 'quantity-surface-unavailable',
    message:
      `构件 ${first.memberId}（${first.memberKind}）的表面积未统计：${surface.reason}。` +
      '体积、重量与质量仍按同一份材料派生结果计入；如需表面积，请把组合截面拆成单一真实轮廓，' +
      '或改用可计算轮廓的截面。',
    severity: 'warning',
    partial: true,
    memberId: first.memberId,
    memberName: first.memberName,
    memberKind: first.memberKind,
    sectionId: first.sectionId,
    groupIds: first.groupIds,
  }
  return { row, surfaceIssue: issue }
}

/* ────────────────────────────── 过滤与汇总 ────────────────────────────── */

function issue(code: string, message: string, field: string): QuantityTakeoffIssue {
  return { code, message, field }
}

/** 校验并规范化工程量过滤条件；未知组 / 非法类型返回可操作 issue。 */
export function validateQuantityTakeoffFilters(
  doc: ProjectDocumentV8,
  input: unknown,
): { readonly ok: true; readonly filters: QuantityTakeoffFilters } | { readonly ok: false; readonly issues: readonly QuantityTakeoffIssue[] } {
  if (input === undefined || input === null) return { ok: true, filters: {} }
  if (!isRecord(input)) {
    return {
      ok: false,
      issues: [
        issue(
          'quantity-takeoff-filter-invalid',
          `过滤条件必须是对象（实际 ${describe(input)}）；可用字段：groupId。`,
          'filters',
        ),
      ],
    }
  }
  const rawGroupId = input['groupId']
  if (rawGroupId === undefined || rawGroupId === null || rawGroupId === '') {
    return { ok: true, filters: {} }
  }
  if (!isPositiveInteger(rawGroupId)) {
    return {
      ok: false,
      issues: [
        issue(
          'quantity-takeoff-filter-invalid',
          `groupId 必须是正整数（实际 ${describe(rawGroupId)}）；请传当前文档 groups 中的组 id。`,
          'groupId',
        ),
      ],
    }
  }
  const available: number[] = []
  for (const raw of asArray(doc.groups)) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    if (isPositiveInteger(id) && !available.includes(id)) available.push(id)
  }
  available.sort((left, right) => left - right)
  if (!available.includes(rawGroupId)) {
    return {
      ok: false,
      issues: [
        issue(
          'quantity-takeoff-filter-invalid',
          `groupId=${String(rawGroupId)} 不存在于当前文档的 groups 中` +
            (available.length === 0
              ? '（当前没有任何编组）。'
              : `；可用组 id：${available.slice(0, 20).join(', ')}${available.length > 20 ? ' …' : ''}。`),
          'groupId',
        ),
      ],
    }
  }
  return { ok: true, filters: { groupId: rawGroupId } }
}

function rowsMatchingGroup(
  rows: readonly QuantityTakeoffMemberRow[],
  groupId: number,
): QuantityTakeoffMemberRow[] {
  return rows.filter((row) => row.groupIds.includes(groupId))
}

function summarizeRows(rows: readonly QuantityTakeoffMemberRow[]): Omit<QuantityTakeoffSummaryRow, 'groupId' | 'groupName'> {
  let outerSurfaceArea = 0
  let innerSurfaceArea = 0
  let volume = 0
  let weight = 0
  let mass = 0
  let surfaceAreaAvailable = true
  let massAvailable = true
  for (const row of rows) {
    volume += row.volume
    if (row.outerSurfaceArea === null || row.innerSurfaceArea === null) {
      surfaceAreaAvailable = false
    } else {
      outerSurfaceArea += row.outerSurfaceArea
      innerSurfaceArea += row.innerSurfaceArea
    }
    if (row.massAvailable && row.mass !== null && row.weight !== null) {
      mass += row.mass
      weight += row.weight
    } else {
      massAvailable = false
    }
  }
  return {
    memberCount: rows.length,
    outerSurfaceArea,
    innerSurfaceArea,
    surfaceAreaAvailable,
    volume,
    weight: massAvailable ? weight : null,
    mass: massAvailable ? mass : null,
    massAvailable,
  }
}

/** CSV / 工具元数据使用的过滤条件说明。 */
export function describeQuantityTakeoffFilters(filters: QuantityTakeoffFilters): string {
  return filters.groupId === undefined ? '无（全部构件）' : `组=${filters.groupId}`
}

function totalsOf(rows: readonly QuantityTakeoffMemberRow[]): QuantityTakeoffTotals {
  return summarizeRows(rows)
}

function summaryRowsOf(
  allRows: readonly QuantityTakeoffMemberRow[],
  selectedRows: readonly QuantityTakeoffMemberRow[],
  filters: QuantityTakeoffFilters,
  groups: MaterialTakeoffFacets['groups'],
): QuantityTakeoffSummaryRow[] {
  if (filters.groupId !== undefined) {
    return [
      {
        groupId: filters.groupId,
        groupName: groups.find((group) => group.id === filters.groupId)?.name ?? `#${filters.groupId}`,
        ...summarizeRows(selectedRows),
      },
    ]
  }
  const summary: QuantityTakeoffSummaryRow[] = []
  const knownGroupIds = new Set(groups.map((group) => group.id))
  for (const group of groups) {
    summary.push({
      groupId: group.id,
      groupName: group.name,
      ...summarizeRows(rowsMatchingGroup(allRows, group.id)),
    })
  }
  const ungrouped = allRows.filter((row) => !row.groupIds.some((id) => knownGroupIds.has(id)))
  if (ungrouped.length > 0) {
    summary.push({
      groupId: null,
      groupName: '未分组',
      ...summarizeRows(ungrouped),
    })
  }
  return summary
}

const SCOPE_INCLUDED: readonly string[] = [
  '计入当前文档的 frame / surface / solid / cable 构件；link 是连接刚度抽象，不计入。',
  'frame 与 cable 的外/内表面积为侧表面积（周长 × 长度），不含端面（端盖）；相邻构件的接触面不扣除。',
  'frame 外表面积 = 截面外轮廓周长 × 实际长度；封闭空心截面（circle-tube / rect-tube / box）另有内表面积 = 内轮廓周长 × 实际长度；实心与开口截面内表面积为 0。',
  '变截面按桩号区间计算侧表面积：linear 按圆台 / 棱台各侧面斜长（含斜率因子 √(1+slope²)）精确计算，stepped 取区间下侧桩号周长 × 段长；interiorJoints / segments / taperSegments 不重复计数。',
  'surface 构件按有厚度板体：外表面积 = 2 × 平面面积 + thickness × 平面轮廓周长，内表面积 = 0。',
  'solid 构件外表面积 = 全部外表面三角形面积之和（tet4 四个三角面，hex8 六个四边形按 1-2-3 + 1-3-4 三角化），内表面积 = 0；cable 按圆形截面由面积反推周长 × 长度，内表面积 = 0。',
  '体积、质量与未统计项由本插件内置的材料派生统一计算（原 ADR-0086 能力已并入）；重量(kN) = 体积(m³) × elastic.density(kN/m³)，质量(t) = 重量(kN) ÷ 9.80665，重度缺失 / 非法时体积保留、重量与质量不可用。',
  '组过滤只按当前选中的单个组（成员由构件 groupIds 去重）；不解析 attributes.storey，不依赖多高层扩展包。',
]

const SCOPE_EXCLUDED: readonly string[] = [
  '组合截面（多 part）的外/内表面积（并集轮廓无法由各 part 周长相加得到），以 quantity-surface-unavailable 显式标记；若全部 part 有效，体积、重量、质量按各材料 part 计入；若任意 part 失败或不受支持（如 general 等效截面、缺材料或非法几何），整根构件不计入工程量明细与汇总并进入 skipped，避免静默低估。',
  'link 构件、连接件 / 节点板、螺栓 / 焊缝、完整钢筋配料、模板、脚手架、防火 / 防腐、施工损耗与造价。',
  '建筑方案体块、IFC / BIM 或建筑装饰材料，以及未建模的钢筋 / 连接件 / 模板。',
  '求解结果、规范验算结果或配筋结果反推的数量；本统计不写回项目文档、不新增 schema 或 undo 记录。',
]

const SCOPE_NOTES: readonly string[] = [
  '工程量由当前模型只读派生，修改模型后需重新统计；同一构件属于多个组时不会在单组结果内重复计数。',
  '未选组时 summary 的每组行可以重叠，不能跨组直接相加；totals 是当前过滤范围（全部或选中组）内各构件去重后的合计。',
  '表面积不可用、缺截面 / 材料 / 重度、非法几何都进入 skipped；不可用不是 0。CSV / AI 导出与界面共用同一份结果。',
  '质量换算固定使用标准重力加速度 9.80665 m/s²；重量是物理重度对应的 kN，不是荷载组合工况下的设计值。',
]

/**
 * 由已完成的材料派生结果构造工程量结果；把组过滤与表面积补充集中在一处，
 * 避免 HTTP、AI 工具与导出各自再算一遍。
 */
function buildQuantityResult(
  doc: ProjectDocumentV8,
  material: MaterialTakeoffResult,
  filters: QuantityTakeoffFilters,
  generatedAt: string,
): QuantityTakeoffResult {
  const index = buildGeometryIndex(doc)
  const detailsByMember = new Map<number, MaterialTakeoffDetailRow[]>()
  for (const detail of material.details) {
    const list = detailsByMember.get(detail.memberId) ?? []
    list.push(detail)
    detailsByMember.set(detail.memberId, list)
  }
  const failedSkipsByMember = new Map<number, MaterialTakeoffSkipped[]>()
  for (const item of material.skipped) {
    if (!item.partial && item.memberId !== undefined) {
      const list = failedSkipsByMember.get(item.memberId) ?? []
      list.push(item)
      failedSkipsByMember.set(item.memberId, list)
    }
  }
  const allRows: QuantityTakeoffMemberRow[] = []
  // 若组合构件存在任意非 partial 失败 part，整根构件不会计入 allRows；
  // 去掉该构件的 partial:true 警告（如缺重度提示"体积已计入"），避免与整根排除矛盾。
  const allSkipped: MaterialTakeoffSkipped[] = material.skipped.filter(
    (item) => !(item.partial && item.memberId !== undefined && failedSkipsByMember.has(item.memberId)),
  )
  for (const [memberId, details] of [...detailsByMember.entries()].sort(([left], [right]) => left - right)) {
    const failedParts = failedSkipsByMember.get(memberId)
    if (failedParts !== undefined && failedParts.length > 0) {
      const first = details[0]
      if (first !== undefined) {
        const failedSummary = failedParts
          .map((item) => (item.partId === undefined ? item.code : `${item.partId}:${item.code}`))
          .join('、')
        allSkipped.push({
          code: 'member-composite-incomplete',
          message:
            `构件 ${first.memberId}（${first.memberKind}）的组合截面存在未统计的 part（${failedSummary}），` +
            '为避免按残缺 part 静默低估构件体积与重量，整根构件未计入工程量明细与汇总。' +
            '请修正失败的截面 part 或拆分为可完整统计的截面。',
          severity: 'error',
          partial: false,
          memberId: first.memberId,
          memberName: first.memberName,
          memberKind: first.memberKind,
          sectionId: first.sectionId,
          groupIds: first.groupIds,
        })
      }
      continue
    }
    const rawMember = index.rawMemberById.get(memberId)
    if (rawMember === undefined) {
      // 明细有而成员索引没有：文档在两次读取间被并发改动，显式报告而不是猜几何。
      allSkipped.push({
        code: 'quantity-member-changed',
        message: `构件 ${memberId} 的明细存在但当前文档找不到该构件定义（可能在统计期间被修改）；请刷新重查。`,
        severity: 'error',
        partial: false,
        memberId,
      })
      continue
    }
    const built = memberRowOf(index, rawMember, details)
    allRows.push(built.row)
    if (built.surfaceIssue !== undefined) allSkipped.push(built.surfaceIssue)
  }
  const selectedRows = filters.groupId === undefined ? allRows : rowsMatchingGroup(allRows, filters.groupId)
  const selectedSkipped =
    filters.groupId === undefined
      ? allSkipped
      : allSkipped.filter((item) => (item.groupIds ?? []).includes(filters.groupId as number))
  const sortedDetails = [...selectedRows].sort(
    (left, right) =>
      left.memberId - right.memberId ||
      compareText(left.memberKind, right.memberKind) ||
      compareText(left.sectionId, right.sectionId),
  )
  const sortedSkipped = [...selectedSkipped].sort(
    (left, right) =>
      (left.memberId ?? Number.POSITIVE_INFINITY) - (right.memberId ?? Number.POSITIVE_INFINITY) ||
      compareText(left.code, right.code) ||
      compareText(left.message, right.message),
  )
  const summary = summaryRowsOf(allRows, selectedRows, filters, material.facets.groups)
  const totals = totalsOf(sortedDetails)
  const surfaceUnavailableMembers = sortedDetails.filter((row) => !row.surfaceAreaAvailable).length
  const rawGuid = (doc as unknown as Record<string, unknown>)['guid']
  const rawName = (doc as unknown as Record<string, unknown>)['name']
  const meta: QuantityTakeoffMeta = {
    documentGuid: typeof rawGuid === 'string' ? rawGuid : material.meta.documentGuid,
    documentName: typeof rawName === 'string' ? rawName : material.meta.documentName,
    revision: material.meta.revision,
    documentHash: material.meta.documentHash,
    generatedAt: material.meta.generatedAt || generatedAt,
    units: {
      length: 'm',
      area: 'm2',
      volume: 'm3',
      weight: 'kN',
      mass: 't',
      density: 'kN/m3',
      weightFormula: 'weight(kN) = volume(m³) × density(kN/m³)',
      massFormula: 'mass(t) = weight(kN) ÷ 9.80665',
    },
    filters,
    scope: { included: SCOPE_INCLUDED, excluded: SCOPE_EXCLUDED, notes: SCOPE_NOTES },
    counts: {
      summaryRows: summary.length,
      detailRows: sortedDetails.length,
      skipped: sortedSkipped.length,
      members: sortedDetails.length,
      surfaceUnavailableMembers,
    },
  }
  return {
    summary,
    totals,
    details: sortedDetails,
    skipped: sortedSkipped,
    meta,
    facets: { groups: material.facets.groups },
  }
}

/**
 * 纯派生 + 过滤入口（不依赖分析服务）。未传组过滤时返回全模型；
 * 无效组 / 非法过滤条件返回 `{ ok:false, issues }`，不抛异常。
 */
export function computeQuantityTakeoff(
  doc: ProjectDocumentV8,
  options: QuantityTakeoffOptions = {},
): QuantityTakeoffOutcome {
  const validated = validateQuantityTakeoffFilters(doc, options.filters)
  if (!validated.ok) return { ok: false, issues: validated.issues }
  const generatedAt =
    typeof options.generatedAt === 'string' && options.generatedAt !== ''
      ? options.generatedAt
      : new Date().toISOString()
  const outcome = computeMaterialTakeoff(doc, {
    ...(options.revision === undefined ? {} : { revision: options.revision }),
    generatedAt,
  })
  if (!outcome.ok) return { ok: false, issues: outcome.issues }
  return {
    ok: true,
    result: buildQuantityResult(doc, outcome.result, validated.filters, generatedAt),
  }
}

/**
 * 从编排服务读取当前文档并计算（HTTP / AI 共用）。不要求求解、不检查锁、不写文档。
 *
 * 只调用一次 `analysis.document()` 并把同一份文档快照贯通材料派生、过滤校验与
 * 表面积计算，避免两次读取之间文档变更导致的 TOCTOU 分裂快照。
 */
export function readQuantityTakeoff(
  analysis: MaterialTakeoffAnalysisPort | undefined,
  filters: QuantityTakeoffFilters | undefined,
  options: { readonly generatedAt?: string } = {},
): QuantityTakeoffRequestOutcome {
  if (analysis === undefined || typeof analysis.document !== 'function') {
    return {
      ok: false,
      status: 503,
      issues: [
        issue(
          'capability-missing',
          '当前配置没有结构工作台（bio-plugin-struct-workbench），无法读取当前项目文档来做工程量统计；' +
            '请先切到 struct 配置并打开一个结构项目。',
          'document',
        ),
      ],
    }
  }
  let doc: ProjectDocumentV8
  try {
    doc = analysis.document()
  } catch (error) {
    return {
      ok: false,
      status: 400,
      issues: [
        issue(
          'quantity-takeoff-no-document',
          `当前没有打开的结构项目文档：${messageOf(error)}请先打开或新建一个结构项目（工程量统计不要求先求解）。`,
          'document',
        ),
      ],
    }
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return {
      ok: false,
      status: 400,
      issues: [
        issue(
          'quantity-takeoff-no-document',
          '当前没有可读取的结构项目文档（document() 返回空值）；请先打开或新建一个结构项目。',
          'document',
        ),
      ],
    }
  }
  let revision: number | null = null
  try {
    const resolved = typeof analysis.revision === 'function' ? analysis.revision() : undefined
    if (typeof resolved === 'number' && Number.isFinite(resolved)) revision = resolved
  } catch {
    revision = null
  }
  const generatedAt = options.generatedAt ?? new Date().toISOString()
  const outcome = computeQuantityTakeoff(doc, {
    ...(filters === undefined ? {} : { filters }),
    revision,
    generatedAt,
  })
  if (!outcome.ok) return { ok: false, status: 400, issues: outcome.issues }
  return { ok: true, result: outcome.result }
}

/** 类型窄化便利：工具 / HTTP 可直接判断文档是否可用（不抛异常）。 */
export function quantityTakeoffDocumentOf(
  analysis: MaterialTakeoffAnalysisPort | undefined,
): ProjectDocumentV8 | undefined {
  if (analysis === undefined || typeof analysis.document !== 'function') return undefined
  try {
    const doc = analysis.document()
    return doc !== null && typeof doc === 'object' && !Array.isArray(doc)
      ? (doc as ProjectDocumentV8)
      : undefined
  } catch {
    return undefined
  }
}
