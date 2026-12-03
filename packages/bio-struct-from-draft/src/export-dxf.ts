/**
 * 结构专业：**模型 → DXF 导出计划**（P6.4，与 P6.1 的 DXF 导入对称）。
 *
 * ```
 * 结构模型（文档层 SI）── 导出规则（本文件，纯函数）──▶ 扁平图元 + 图层 + 统计
 *                                                     └─▶ draft-rs `write_dxf` 写字节
 * ```
 *
 * ## 为什么先产出"导出计划"而不是直接写字节
 *
 * 与导入同理（ADR-0031 D5）：对话框要告诉用户"会写出多少图元、多少图层、哪些
 * 构件写不了"，这些数字必须来自**真正交给 writer 的那份数据**。写字节是
 * `draft-rs` 的事，本文件不依赖 WASM，`node --test` 直接验证映射规则。
 *
 * ## 范围（P6.4，严格）
 *
 * 只写 draft-rs writer 支持的 5 种图元（`line` / `polyline` / `point`，以及
 * writer 支持但这里不用的 `circle` / `arc` / `text`）：
 *
 * | 模型实体 | DXF 表达 | 说明 |
 * |---|---|---|
 * | 框架 `frame` | `line`（1 条） | `member.joints` 两个 joint 的 x,y |
 * | 面 `surface` | 闭合 `polyline` | 3 / 4 个 joint 按顺序闭合（重复首点） |
 * | 体块 `solid` | 线框 `line` | hex8 12 条棱、tet4 6 条棱（顺序 = joints 顺序） |
 * | 连接 `link`（v7 是 `members[kind:'link']`） | `line` | 两个 joint；单独 `LINK` 图层 |
 * | 支座 `support` | `point` | 锚在 `support.joint` 上 |
 * | 结点 `joint` | `point` | 可选；按三维坐标去重后写出 |
 *
 * **v7 的几何唯一来源是 `document.joints`**：构件只存有序的 joint id
 * （`member.joints`），支座锚 `support.joint`。本文件不再读
 * `member.points / corners / vertices` 或 `support.target`——那是 v6 的字段，
 * 只有打开旧文档时的一次性迁移还认得（ADR-0056 D2/D3）。
 *
 * **明确不写**（ADR-0037 §不可表达项）：3DFACE / 面网格 / 体块面、图层样式
 * （颜色 / 线型）、DWG。无法表达的项进入 `skipped` 或 `notes`，**不静默丢**。
 *
 * ## Z：能保留的保留，不能保留的如实说
 *
 * `bio-draft` 的二维契约（`points`）保持不变，但 draft-rs 的产物已经支持
 * 可选字段 `points3d` / `elevation`：
 *
 *  - `line` / `point`：同时写二维 `points` 与三维 `points3d`，**保留真实 Z**；
 *  - `polyline`（面）：二维顶点 + 重复首点闭合；四角同 Z 时写 OCS `elevation`，
 *    翘曲 / 斜面只写二维投影并记 note；
 *  - 每个图层的 Z 另外收集到 `layerInfo[].elevationM`（米）随报告返回，
 *    同一图层多个 Z 时为 `null`。
 *
 * 用户若把文件重新导入 BiO，导入层按 `points3d` 读**真实 Z**（P6.2 起，
 * `entityLineSegments3d`）；只有二维图元（没有 `points3d`）才回落到
 * "z = 图层规则的 `zOffset`"。对任何支持三维的 CAD，`points3d` 里的标高也是真的。
 *
 * ## 确定性
 *
 * - 构件按文档顺序、支座 / joint 按各自数组顺序处理；
 * - 图层名排序后输出，统计的键也排序；
 * - 无随机数、无 `Set`/`Map` 迭代顺序参与决策。
 *
 * 同输入两次调用 `JSON.stringify` 逐位相同（单测钉住）。
 */

import type {
  DocumentMemberV7,
  Joint,
  Point3,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import { nodeKey } from '@building-in-one/bio-struct-analysis'

/* ───────────────────────────── 选项 ───────────────────────────── */

/** 导出坐标单位：米（模型单位）或毫米（×1000）。 */
export type DxfExportUnit = 'm' | 'mm'

/** 图层划分方式。 */
export type DxfExportLayerMode = 'kind' | 'section' | 'group'

/** 导出范围：整份模型 / 当前选中构件。 */
export type DxfExportScope = 'all' | 'selection'

/** 默认小数位数：米制下 1e-6 m（微米），足以吸收浮点尾差。 */
export const DEFAULT_DXF_EXPORT_PRECISION = 6

/** 精度上限：再高的位数已超出工程意义，也更容易让 DXF 文本膨胀。 */
export const MAX_DXF_EXPORT_PRECISION = 9

/** 导出选项；服务端已做类型校验，本模块仍对未知值做可预期回落。 */
export interface DxfExportOptions {
  /** 导出范围，默认 `all`。 */
  readonly scope?: DxfExportScope
  /** `scope: 'selection'` 时要导出的构件 id。 */
  readonly memberIds?: readonly number[]
  /**
   * 坐标单位，缺省 `m`。给了 `m` / `mm` 以外的值**直接抛错**（P322）：
   * 单位悄悄回落会让 1000 倍的坐标错误落进文件，比失败更难排查。
   */
  readonly units?: DxfExportUnit
  /** 图层划分，默认 `kind`。 */
  readonly layerMode?: DxfExportLayerMode
  /** 是否包含连接（默认 true）。 */
  readonly includeLinks?: boolean
  /** 是否包含支座（默认 false）。 */
  readonly includeSupports?: boolean
  /** 是否包含结点（默认 false）。 */
  readonly includeNodes?: boolean
  /** 小数位数（0…9，默认 6）。 */
  readonly precision?: number
}

/* ───────────────────────────── 结果契约 ───────────────────────────── */

/** 写出的 DXF 图元种类（draft-rs writer 支持的子集）。 */
export type DxfExportEntityKind = 'line' | 'polyline' | 'point'

/** 图元来源的模型实体种类（统计与排查用）。 */
export type DxfExportSourceKind = 'frame' | 'surface' | 'solid' | 'link' | 'support' | 'node'

/**
 * 一个待写出的 DXF 图元。
 *
 * `points` 是**已换算、已按精度取整**的扁平二维坐标：
 * line `[x0,y0,x1,y1]`、polyline `[x0,y0,…]`（闭合时重复首点）、point `[x,y]`。
 *
 * `source` / `sourceId` 只用于统计与溯源，`draft-rs` 的 writer 会忽略未知字段。
 */
export interface DxfExportEntity {
  readonly kind: DxfExportEntityKind
  readonly layer: string
  /** 扁平二维坐标（DXF 既有契约；line 竖直时投影为零长度）。 */
  readonly points: readonly number[]
  /**
   * 扁平三维坐标 `[x0,y0,z0,…]`（draft-rs 产物支持时给出）。
   *
   * `line` / `point` 靠它保留真实 Z；**这是把三维模型导成二维 DXF 时唯一不丢
   * 标高的方式**（2D `points` 只是投影）。产物不支持时会缺省，此时按图层
   * `elevationM` 报告。
   */
  readonly points3d?: readonly number[]
  /**
   * `polyline` 的 OCS 标高（导出单位）。
   *
   * 面的四个角点共面且同 Z 时给出真实标高；混合 Z（翘曲面）时不给，由 notes
   * 说明——二维多段线只有一个 elevation，写平均或首点都是编。
   */
  readonly elevation?: number
  readonly source: DxfExportSourceKind
  /** 源实体 id；结点没有文档 id，固定 0。 */
  readonly sourceId: number
}

/** 跳过原因码（报告按 code + kind 聚合）。 */
export type DxfExportSkipCode =
  | 'member-kind-unsupported'
  | 'frame-joints-invalid'
  | 'surface-joints-unsupported'
  | 'solid-joints-unsupported'
  | 'link-joints-invalid'
  | 'support-joint-missing'
  | 'joint-invalid'
  | 'solid-face-not-exported'

/** 一类被跳过 / 未写出的内容。 */
export interface DxfExportSkipped {
  readonly code: DxfExportSkipCode
  /** 源实体种类（`frame` / `surface` / `solid` / `link` / `support` / `node`）。 */
  readonly kind: string
  /**
   * 受影响项数。
   *
   * 通常一个实体算 1；`solid-face-not-exported` 按**面数**计（hex8 6 / tet4 4），
   * 因为线框已经写出、真正没写的是面。
   */
  readonly count: number
  /** 受影响的实体 id（升序去重；结点 / 无法识别 id 时为 0）。 */
  readonly ids: readonly number[]
  /** 可操作的中文原因。 */
  readonly reason: string
}

/** 一个 DXF 图层的来源信息。 */
export interface DxfExportLayerInfo {
  readonly name: string
  /** 该图层上的图元数。 */
  readonly entities: number
  /**
   * 该图层的标高（米）；同一图层出现多个 Z 时为 `null`。
   *
   * 这是**元数据**，不写进 DXF（draft-rs writer 是二维的）。重新导入时用它
   * 填图层规则的 `z` 就能恢复标高。
   */
  readonly elevationM: number | null
}

/** 二维包围盒（导出单位）。 */
export interface DxfExportBBox {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/** 汇总统计。 */
export interface DxfExportStats {
  /** 写出的 DXF 图元总数。 */
  readonly entities: number
  /** DXF 图元种类 → 个数（键排序）。 */
  readonly byKind: Readonly<Record<string, number>>
  /** 模型实体种类 → 导出的实体数（体块算 1 个，不按棱数算）。 */
  readonly bySource: Readonly<Record<string, number>>
  /** 图层 → 图元数（键排序）。 */
  readonly byLayer: Readonly<Record<string, number>>
  /** 导出的构件数（框架 + 面 + 体块）。 */
  readonly members: number
  /** 被跳过 / 未写出的项数（含体块面）。 */
  readonly skipped: number
}

/** 导出计划（可直接交给 `toDraftWriteJson` 写字节）。 */
export interface DxfExportResult {
  readonly format: 'dxf'
  /** DXF 图层名（排序、去重；直接可交给 writer）。 */
  readonly layers: readonly string[]
  /** 图层的来源信息（标高 / 图元数），按图层名排序。 */
  readonly layerInfo: readonly DxfExportLayerInfo[]
  readonly entities: readonly DxfExportEntity[]
  readonly bbox: DxfExportBBox | null
  readonly skipped: readonly DxfExportSkipped[]
  /** 无法用 `skipped` 表达的整体说明（二维 Z、多标高、3 角点面等）。 */
  readonly notes: readonly string[]
  readonly stats: DxfExportStats
}

/* ───────────────────────────── 常量 ───────────────────────────── */

/** 图层名（kind / section / group 模式共用；LINK/SUPPORT/NODE 不随模式变化）。 */
const LAYER_FRAME = 'FRAME'
const LAYER_SURFACE = 'SURFACE'
const LAYER_SOLID = 'SOLID'
const LAYER_LINK = 'LINK'
const LAYER_SUPPORT = 'SUPPORT'
const LAYER_NODE = 'NODE'
const LAYER_UNGROUPED = 'UNGROUPED'

/** 没有截面的构件用这个后缀（`section` 模式），比编一个 `-0` 更直白。 */
const SECTION_UNSET = 'UNSET'

/**
 * hex8 的 12 条棱（顶点顺序 = 内核结点顺序：底面 1-2-3-4、顶面 5-6-7-8）。
 *
 * 只写棱、不写面：draft-rs writer 没有 3DFACE / 网格，体块的"面"进 `skipped`
 * （`solid-face-not-exported`），不会假装写了一个实心体。
 */
const HEX8_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
]

/** tet4 的 6 条棱（基面 1-2-3 + 顶点 4）。 */
const TET4_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 0],
  [0, 3],
  [1, 3],
  [2, 3],
]

/** hex8 / tet4 的面数：只用于 `solid-face-not-exported` 的计数。 */
const HEX8_FACES = 6
const TET4_FACES = 4

/* ───────────────────────────── 小工具 ───────────────────────────── */

/** 有限数的三维点；不是 3 个有限数 → `undefined`（畸形输入不抛异常）。 */
function finitePoint(value: unknown): Point3 | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [x, y, z] = value
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y) ||
    typeof z !== 'number' ||
    !Number.isFinite(z)
  ) {
    return undefined
  }
  return [x, y, z]
}

/** 正整数 id；畸形值 → `undefined`（报告里统一写 0）。 */
function positiveId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** 数值按精度取整；`-0` 归一成 `0`（避免 JSON 里出现 `-0`）。 */
function roundTo(value: number, precision: number): number {
  const rounded = Number(value.toFixed(precision))
  return Object.is(rounded, -0) ? 0 : rounded
}

/** 米 → 导出单位并取整。 */
function coordinate(value: number, scale: number, precision: number): number {
  return roundTo(value * scale, precision)
}

/** 三维点列 → 扁平 `[x,y,z,…]`（导出单位、按精度取整）。 */
function linearPoints3d(
  points: readonly Point3[],
  scale: number,
  precision: number,
): number[] {
  const flat: number[] = []
  for (const point of points) {
    flat.push(
      coordinate(point[0], scale, precision),
      coordinate(point[1], scale, precision),
      coordinate(point[2], scale, precision),
    )
  }
  return flat
}

/** 标高记录到 1e-9 m（只用于"是不是同一个标高"的判断）。 */
function elevationKey(value: number): number {
  return Math.round(value * 1e9) / 1e9
}

/** 字符串排序（不依赖 locale，保证跨机器逐位一致）。 */
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/** `Map<string, number>` → 按键排序的普通对象。 */
function sortedCounts(counts: ReadonlyMap<string, number>): Record<string, number> {
  const record: Record<string, number> = {}
  for (const [key, value] of [...counts.entries()].sort(([left], [right]) => compareText(left, right))) {
    record[key] = value
  }
  return record
}

/* ───────────────────────────── 主函数 ───────────────────────────── */

/**
 * 单位选项（P322）：缺省 `m`；`m` / `mm` 原样；其它值（含 JS 调用方传进来的
 * `"cm"`、`""`、`null`）抛错，不做隐式回落。`DxfExportUnit` 在类型层已经限定，
 * 这里防的是未经类型检查的 JSON/脚本调用。
 */
function normalizeUnits(value: unknown): DxfExportUnit {
  if (value === undefined) return 'm'
  if (value === 'm' || value === 'mm') return value
  throw new Error(
    `units 只支持 "m" / "mm"（缺省 "m"）；收到 ${JSON.stringify(value)}。` +
      '不静默按 m 处理：单位错误会造成 1000 倍坐标偏差。',
  )
}

/** 归一化后的选项（除 units 外，未知枚举回落默认值，不抛异常）。 */
interface NormalizedOptions {
  readonly scope: DxfExportScope
  readonly memberIds: ReadonlySet<number> | null
  readonly units: DxfExportUnit
  readonly scale: number
  readonly layerMode: DxfExportLayerMode
  readonly includeLinks: boolean
  readonly includeSupports: boolean
  readonly includeNodes: boolean
  readonly precision: number
}

function normalizeOptions(options: DxfExportOptions | undefined): NormalizedOptions {
  const source = options !== null && typeof options === 'object' ? options : {}
  const units = normalizeUnits(source.units)
  const layerMode: DxfExportLayerMode =
    source.layerMode === 'section' || source.layerMode === 'group' ? source.layerMode : 'kind'
  const scope: DxfExportScope = source.scope === 'selection' ? 'selection' : 'all'
  const rawPrecision = source.precision
  const precision =
    typeof rawPrecision === 'number' &&
    Number.isInteger(rawPrecision) &&
    rawPrecision >= 0 &&
    rawPrecision <= MAX_DXF_EXPORT_PRECISION
      ? rawPrecision
      : DEFAULT_DXF_EXPORT_PRECISION
  const ids = new Set<number>()
  if (Array.isArray(source.memberIds)) {
    for (const id of source.memberIds) {
      const value = positiveId(id)
      if (value !== undefined) ids.add(value)
    }
  }
  return {
    scope,
    memberIds: scope === 'selection' ? ids : null,
    units,
    scale: units === 'mm' ? 1000 : 1,
    layerMode,
    includeLinks: source.includeLinks !== false,
    includeSupports: source.includeSupports === true,
    includeNodes: source.includeNodes === true,
    precision,
  }
}

/** 累加器的内部形状（对外只暴露不可变结果）。 */
interface Accumulator {
  readonly entities: DxfExportEntity[]
  readonly layerCounts: Map<string, number>
  readonly layerElevations: Map<string, Set<number>>
  readonly byKind: Map<string, number>
  readonly bySource: Map<string, number>
  readonly skipBuckets: Map<string, { code: DxfExportSkipCode; kind: string; count: number; ids: Set<number>; reason: string }>
  readonly notes: string[]
  membersExported: number
  mixedElevationLayers: Set<string>
  multiGroupMembers: number[]
  unsetSectionMembers: number[]
  threeCornerSurfaces: number[]
  nonPlanarSurfaces: number[]
  skippedCount: number
}

function createAccumulator(): Accumulator {
  return {
    entities: [],
    layerCounts: new Map(),
    layerElevations: new Map(),
    byKind: new Map(),
    bySource: new Map(),
    skipBuckets: new Map(),
    notes: [],
    membersExported: 0,
    mixedElevationLayers: new Set(),
    multiGroupMembers: [],
    unsetSectionMembers: [],
    threeCornerSurfaces: [],
    nonPlanarSurfaces: [],
    skippedCount: 0,
  }
}

/** 计一次跳过；相同 code + kind + reason 聚合成一行（ids 升序稍后统一排序）。 */
function addSkip(
  state: Accumulator,
  code: DxfExportSkipCode,
  kind: string,
  id: number,
  reason: string,
  count = 1,
): void {
  const key = `${code}\u0000${kind}\u0000${reason}`
  const existing = state.skipBuckets.get(key)
  if (existing === undefined) {
    state.skipBuckets.set(key, { code, kind, count, ids: new Set([id]), reason })
  } else {
    existing.count += count
    existing.ids.add(id)
  }
  state.skippedCount += count
}

/** 写出一个图元并累计统计 / 图层标高。 */
function emit(
  state: Accumulator,
  entity: DxfExportEntity,
  elevations: readonly number[],
): void {
  state.entities.push(entity)
  state.layerCounts.set(entity.layer, (state.layerCounts.get(entity.layer) ?? 0) + 1)
  state.byKind.set(entity.kind, (state.byKind.get(entity.kind) ?? 0) + 1)
  let heights = state.layerElevations.get(entity.layer)
  if (heights === undefined) {
    heights = new Set()
    state.layerElevations.set(entity.layer, heights)
  }
  for (const height of elevations) {
    if (Number.isFinite(height)) heights.add(elevationKey(height))
  }
}

/** 一个构件导出的图层名（同时记录"多组取第一个"的构件）。 */
function memberLayer(
  state: Accumulator,
  member: DocumentMemberV7,
  options: NormalizedOptions,
): string {
  // 连接在 v7 里是 `members[kind:'link']`，但 DXF 侧仍固定写 LINK 图层：
  // 图层名是导出契约（重新导入按图层映射），不随 kind / section / group 模式漂移。
  if (member.kind === 'link') return LAYER_LINK
  if (options.layerMode === 'section') {
    const sectionId = positiveId(member.sectionId)
    if (member.kind === 'frame') {
      return sectionId === undefined ? `${LAYER_FRAME}-${SECTION_UNSET}` : `${LAYER_FRAME}-${sectionId}`
    }
    if (member.kind === 'surface') {
      return sectionId === undefined
        ? `${LAYER_SURFACE}-${SECTION_UNSET}`
        : `${LAYER_SURFACE}-${sectionId}`
    }
    // 体块在 section 模式没有单独的截面图层约定：保持 SOLID，避免编一套
    // 任务书没有要求的命名。
    return LAYER_SOLID
  }
  if (options.layerMode === 'group') {
    const groupIds = Array.isArray(member.groupIds)
      ? member.groupIds.filter((id): id is number => positiveId(id) !== undefined)
      : []
    if (groupIds.length > 1) {
      // 多组只取第一个（升序），并如实报告——静默取"某一个"会让用户无法预期。
      const first = [...groupIds].sort((left, right) => left - right)[0]!
      const id = positiveId(member.id)
      if (id !== undefined) state.multiGroupMembers.push(id)
      return `GROUP-${first}`
    }
    const only = groupIds[0]
    return only === undefined ? LAYER_UNGROUPED : `GROUP-${only}`
  }
  return member.kind === 'frame'
    ? LAYER_FRAME
    : member.kind === 'surface'
      ? LAYER_SURFACE
      : LAYER_SOLID
}

/* ───────────────────────────── 几何解析（v7 joints） ───────────────────────────── */

/** joint id → 坐标（文档 joints 表；只收合法条目，见主函数）。 */
type JointLookup = ReadonlyMap<number, Point3>

type MemberJoints =
  | { readonly ok: true; readonly points: readonly Point3[] }
  | { readonly ok: false; readonly reason: string }

/**
 * 构件的 `joints` 引用 → 坐标数组（按引用顺序）。
 *
 * v7 的构件只存 joint id；任何一处引用不可解析（非正整数 / joint 不存在 /
 * `coords` 不是有限三维点）就整项失败——半写一个构件等于伪造几何。
 * 返回原因而不是抛异常：这份导出计划要把"哪些构件写不了、为什么"报给用户。
 */
function resolveMemberJoints(member: DocumentMemberV7, jointsById: JointLookup): MemberJoints {
  const id = positiveId(member.id) ?? 0
  const raw: unknown = member.joints
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      reason: `构件 #${id} 没有可用的 joints 引用（实际 ${describeValue(raw)}）`,
    }
  }
  const points: Point3[] = []
  const invalid: string[] = []
  for (const value of raw) {
    const jointId = positiveId(value)
    if (jointId === undefined) {
      invalid.push(`非正整数 ${describeValue(value)}`)
      continue
    }
    const point = finitePoint(jointsById.get(jointId))
    if (point === undefined) {
      invalid.push(`joint #${jointId} 不存在或坐标非法`)
      continue
    }
    points.push(point)
  }
  if (invalid.length > 0) {
    const shown = invalid.slice(0, 4).join('、')
    const rest = invalid.length > 4 ? ` 等 ${invalid.length} 处` : ''
    return {
      ok: false,
      reason: `构件 #${id} 的 joints 引用无法解析：${shown}${rest}`,
    }
  }
  return { ok: true, points }
}

/** 导出每个构件（frame / surface / solid）的几何。 */
function exportMember(
  state: Accumulator,
  member: DocumentMemberV7,
  jointsById: JointLookup,
  options: NormalizedOptions,
): boolean {
  const id = positiveId(member.id) ?? 0
  const rawKind: unknown = (member as { readonly kind?: unknown }).kind
  if (rawKind !== 'frame' && rawKind !== 'surface' && rawKind !== 'solid') {
    addSkip(
      state,
      'member-kind-unsupported',
      String(rawKind),
      id,
      `构件 #${id} 的种类不是 frame / surface / solid / link（实际 ${describeValue(rawKind)}），` +
        'DXF 导出只认识这四类构件。',
    )
    return false
  }
  const layer = memberLayer(state, member, options)
  const scale = options.scale
  const precision = options.precision

  if (rawKind === 'frame') {
    const resolved = resolveMemberJoints(member, jointsById)
    if (!resolved.ok) {
      addSkip(
        state,
        'frame-joints-invalid',
        'frame',
        id,
        `${resolved.reason}；框架需要 2 个 joint 才能写成一条线，请修正构件拓扑后重新导出。`,
      )
      return false
    }
    if (resolved.points.length !== 2) {
      addSkip(
        state,
        'frame-joints-invalid',
        'frame',
        id,
        `框架 #${id} 的 joints 不是恰好 2 个（实际 ${resolved.points.length} 个），` +
          '无法写成一条线；v7 的框架必须引用 2 个 joint。',
      )
      return false
    }
    const [start, end] = resolved.points
    emit(
      state,
      {
        kind: 'line',
        layer,
        points: [
          coordinate(start![0], scale, precision),
          coordinate(start![1], scale, precision),
          coordinate(end![0], scale, precision),
          coordinate(end![1], scale, precision),
        ],
        points3d: linearPoints3d([start!, end!], scale, precision),
        source: 'frame',
        sourceId: id,
      },
      [start![2], end![2]],
    )
    return true
  }

  if (rawKind === 'surface') {
    // v7 的 surface 允许 3 / 4 个 joint（顺序 = 原 corners 顺序，不新增绕向规则）。
    // 3 角点按 3 点闭合导出，并记一条 note 说明与四角面的差别。
    const resolved = resolveMemberJoints(member, jointsById)
    if (!resolved.ok) {
      addSkip(
        state,
        'surface-joints-unsupported',
        'surface',
        id,
        `${resolved.reason}；面需要 3 / 4 个可解析的 joint 角点，请修正构件拓扑后重新导出。`,
      )
      return false
    }
    const corners = resolved.points
    if (corners.length !== 3 && corners.length !== 4) {
      addSkip(
        state,
        'surface-joints-unsupported',
        'surface',
        id,
        `面 #${id} 的 joints 不是 3 或 4 个（实际 ${corners.length} 个）；` +
          'DXF 导出只把 3 / 4 角点写成闭合多段线，其它形状请先拆成合法面。',
      )
      return false
    }
    if (corners.length === 3) state.threeCornerSurfaces.push(id)
    const flat: number[] = []
    for (const corner of corners) {
      flat.push(coordinate(corner[0], scale, precision), coordinate(corner[1], scale, precision))
    }
    // 闭合多段线：DXF 的 `closed` 标志不在 bio-draft 契约里（ADR-0031 §偏差），
    // 因此用"重复首顶点"这一 DXF 惯例表达闭合。
    flat.push(flat[0]!, flat[1]!)
    // 四个角点同 Z（水平面）时把标高写进 OCS `elevation`；翘曲 / 斜面只写
    // 二维投影并记 note——二维多段线只有一个 elevation，不猜。
    const elevations = corners.map((corner) => elevationKey(corner[2]))
    const uniform = elevations.every((value) => value === elevations[0])
    emit(
      state,
      {
        kind: 'polyline',
        layer,
        points: flat,
        ...(uniform ? { elevation: coordinate(corners[0]![2], scale, precision) } : {}),
        source: 'surface',
        sourceId: id,
      },
      corners.map((corner) => corner[2]),
    )
    if (!uniform) state.nonPlanarSurfaces.push(id)
    return true
  }

  // solid：joints 顺序即内核结点顺序（tet4 4 / hex8 8）。
  const resolved = resolveMemberJoints(member, jointsById)
  if (!resolved.ok) {
    addSkip(
      state,
      'solid-joints-unsupported',
      'solid',
      id,
      `${resolved.reason}；体块需要 4（tet4）/ 8（hex8）个可解析的 joint 顶点。`,
    )
    return false
  }
  const vertices = resolved.points
  if (vertices.length !== 4 && vertices.length !== 8) {
    addSkip(
      state,
      'solid-joints-unsupported',
      'solid',
      id,
      `体块 #${id} 的 joints 不是 4（tet4）或 8（hex8）个（实际 ${vertices.length} 个）；` +
        'DXF 导出只写这两类实体的线框（6 顶点楔形暂不导出）。',
    )
    return false
  }
  const edges = vertices.length === 8 ? HEX8_EDGES : TET4_EDGES
  for (const [fromIndex, toIndex] of edges) {
    const from = vertices[fromIndex]!
    const to = vertices[toIndex]!
    emit(
      state,
      {
        kind: 'line',
        layer,
        points: [
          coordinate(from[0], scale, precision),
          coordinate(from[1], scale, precision),
          coordinate(to[0], scale, precision),
          coordinate(to[1], scale, precision),
        ],
        points3d: linearPoints3d([from, to], scale, precision),
        source: 'solid',
        sourceId: id,
      },
      [from[2], to[2]],
    )
  }
  // 体块的面/网格不在 draft-rs writer 能力内：按"没写出的面"计数，避免
  // 用户以为导出了实心体。线框本身已导出，所以这是补充报告而非整项跳过。
  addSkip(
    state,
    'solid-face-not-exported',
    'solid',
    id,
    `体块 #${id} 按线框导出：draft-rs writer 只支持 line/polyline/arc/circle/point/text，` +
      '体块的面 / 网格没有 DXF 表达（3DFACE 也不在 writer 能力内）。',
    vertices.length === 8 ? HEX8_FACES : TET4_FACES,
  )
  return true
}

/** 运行时未知值 → 短文本（JSON 不可表示时退回类型名）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json.length > 40 ? `${json.slice(0, 37)}…` : json
  } catch {
    // 循环引用 / BigInt。
  }
  return `<${typeof value}>`
}

/** 选择范围的"连接归属"：两端 joint 都在所选构件引用集合里。 */
function linkOwnedBySelection(refs: unknown, selectedJointIds: ReadonlySet<number>): boolean {
  if (!Array.isArray(refs) || refs.length !== 2) return false
  return refs.every((value) => {
    const jointId = positiveId(value)
    return jointId !== undefined && selectedJointIds.has(jointId)
  })
}

/** 导出连接（v7 的 `members[kind:'link']`；可选）。 */
function exportLink(
  state: Accumulator,
  member: DocumentMemberV7,
  jointsById: JointLookup,
  selectedJointIds: ReadonlySet<number> | null,
  options: NormalizedOptions,
): boolean {
  const id = positiveId(member.id) ?? 0
  // 选择范围下"连接锚在未选中的 joint 上"是正常省略，不报 skipped。
  if (selectedJointIds !== null && !linkOwnedBySelection(member.joints, selectedJointIds)) {
    return false
  }
  const resolved = resolveMemberJoints(member, jointsById)
  if (!resolved.ok) {
    if (options.scope === 'selection') return false
    addSkip(
      state,
      'link-joints-invalid',
      'link',
      id,
      `${resolved.reason}；连接需要 2 个可解析的 joint 才能写成线。`,
    )
    return false
  }
  if (resolved.points.length !== 2) {
    if (options.scope === 'selection') return false
    addSkip(
      state,
      'link-joints-invalid',
      'link',
      id,
      `连接 #${id} 的 joints 不是恰好 2 个（实际 ${resolved.points.length} 个），无法写成线。`,
    )
    return false
  }
  const [from, to] = resolved.points
  emit(
    state,
    {
      kind: 'line',
      layer: LAYER_LINK,
      points: [
        coordinate(from![0], options.scale, options.precision),
        coordinate(from![1], options.scale, options.precision),
        coordinate(to![0], options.scale, options.precision),
        coordinate(to![1], options.scale, options.precision),
      ],
      points3d: linearPoints3d([from!, to!], options.scale, options.precision),
      source: 'link',
      sourceId: id,
    },
    [from![2], to![2]],
  )
  return true
}

/** 导出支座（可选）：锚点直接读 `support.joint`（v7，不再有 `target`）。 */
function exportSupport(
  state: Accumulator,
  support: { readonly id?: unknown; readonly joint?: unknown },
  jointsById: JointLookup,
  selectedJointIds: ReadonlySet<number> | null,
  options: NormalizedOptions,
): boolean {
  const id = positiveId(support.id) ?? 0
  const jointId = positiveId(support.joint)
  // 选择范围下"支座锚在未选中的 joint 上"是正常省略，不报 skipped。
  if (selectedJointIds !== null && (jointId === undefined || !selectedJointIds.has(jointId))) {
    return false
  }
  if (jointId === undefined) {
    addSkip(
      state,
      'support-joint-missing',
      'support',
      id,
      `支座 #${id} 的 joint=${describeValue(support.joint)} 不是正整数；` +
        'v7 的支座必须锚在一个 joint 上。',
    )
    return false
  }
  const anchor = finitePoint(jointsById.get(jointId))
  if (anchor === undefined) {
    addSkip(
      state,
      'support-joint-missing',
      'support',
      id,
      `支座 #${id} 锚定的 joint #${jointId} 不存在或坐标非法，锚点无法定位。`,
    )
    return false
  }
  emit(
    state,
    {
      kind: 'point',
      layer: LAYER_SUPPORT,
      points: [
        coordinate(anchor[0], options.scale, options.precision),
        coordinate(anchor[1], options.scale, options.precision),
      ],
      points3d: linearPoints3d([anchor], options.scale, options.precision),
      source: 'support',
      sourceId: id,
    },
    [anchor[2]],
  )
  return true
}

/** 导出结点（可选；派生结点按三维坐标去重）。 */
function exportNodes(
  state: Accumulator,
  nodePoints: readonly Point3[],
  options: NormalizedOptions,
): number {
  const seen = new Set<string>()
  let exported = 0
  for (const point of nodePoints) {
    let key: string
    try {
      key = nodeKey(point)
    } catch {
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    emit(
      state,
      {
        kind: 'point',
        layer: LAYER_NODE,
        points: [
          coordinate(point[0], options.scale, options.precision),
          coordinate(point[1], options.scale, options.precision),
        ],
        points3d: linearPoints3d([point], options.scale, options.precision),
        source: 'node',
        sourceId: 0,
      },
      [point[2]],
    )
    exported += 1
  }
  return exported
}

/**
 * 结构模型 → 导出计划（纯函数；畸形文档只报问题，不抛异常）。
 *
 * 唯一的例外是**选项**：`units` 给了未知值会抛错（P322），这是调用方 bug，
 * 不能当成"文档里某个构件写不了"来静默降级。
 */
export function documentToDraftJson(
  document: ProjectDocumentV7,
  options?: DxfExportOptions,
): DxfExportResult {
  const normalized = normalizeOptions(options)
  const state = createAccumulator()

  // 运行时不可信：null / 非对象 / 缺数组都按空模型处理（畸形输入不抛异常）。
  const source: unknown = document
  const record =
    source !== null && typeof source === 'object' && !Array.isArray(source)
      ? (source as Record<string, unknown>)
      : undefined
  const jointsRaw = record !== undefined && Array.isArray(record['joints']) ? record['joints'] : []
  const membersRaw: readonly DocumentMemberV7[] =
    record !== undefined && Array.isArray(record['members'])
      ? (record['members'] as readonly DocumentMemberV7[])
      : []
  const supportsRaw: readonly { readonly id?: unknown; readonly joint?: unknown }[] =
    record !== undefined && Array.isArray(record['supports'])
      ? (record['supports'] as readonly { readonly id?: unknown; readonly joint?: unknown }[])
      : []

  // ── joints 表：唯一几何来源；非法条目报 skipped，不静默丢 ──────────
  const jointsById = new Map<number, Point3>()
  const orderedJoints: Joint[] = []
  for (const raw of jointsRaw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      addSkip(
        state,
        'joint-invalid',
        'joint',
        0,
        `joints 表里有非对象条目 ${describeValue(raw)}，已跳过。`,
      )
      continue
    }
    const entry = raw as { readonly id?: unknown; readonly coords?: unknown }
    const id = positiveId(entry.id)
    if (id === undefined) {
      addSkip(
        state,
        'joint-invalid',
        'joint',
        0,
        `joints 表里有 id=${describeValue(entry.id)} 不是正整数，已跳过。`,
      )
      continue
    }
    if (jointsById.has(id)) {
      addSkip(
        state,
        'joint-invalid',
        'joint',
        id,
        `joint id #${id} 在 joints 表里重复；只保留第一条，其余忽略。`,
      )
      continue
    }
    const coords = finitePoint(entry.coords)
    if (coords === undefined) {
      addSkip(
        state,
        'joint-invalid',
        'joint',
        id,
        `joint #${id} 的 coords=${describeValue(entry.coords)} 不是有限三维点，已跳过。`,
      )
      continue
    }
    jointsById.set(id, coords)
    orderedJoints.push({ id, coords })
  }

  // ── 选择范围：构件 id → 构件 + 其引用的 joint 集合 ──────────────────
  const selected = normalized.memberIds
  const isSelectedMember = (member: DocumentMemberV7): boolean => {
    if (selected === null) return true
    const id = positiveId(member.id)
    return id !== undefined && selected.has(id)
  }
  // v7 把连接并入 members；导出顺序沿用 v6 的"先构件、后连接"（实体顺序稳定）。
  // 非选择范围下所有连接都参与；选择范围下连接按"两端 joint 都在所选集合里"归属。
  const geometryMembers = membersRaw.filter(
    (member) => member.kind !== 'link' && isSelectedMember(member),
  )
  const linkMembers = membersRaw.filter((member) => member.kind === 'link')

  // 选择范围的 joint 集合：
  //  - 所选几何构件的全部 joint（连接按"两端都在集合里"归属）；
  //  - 显式选中的连接，其两端 joint 也纳入（v7 里连接是普通构件，能被选中）。
  const selectedJointIds = new Set<number>()
  if (selected !== null) {
    const register = (member: DocumentMemberV7): void => {
      const refs: unknown = member.joints
      if (!Array.isArray(refs)) return
      for (const value of refs) {
        const id = positiveId(value)
        if (id !== undefined) selectedJointIds.add(id)
      }
    }
    for (const member of geometryMembers) register(member)
    for (const member of linkMembers) {
      if (isSelectedMember(member)) register(member)
    }
  }
  const selectionSet: ReadonlySet<number> | null = selected === null ? null : selectedJointIds

  // ── 构件：frame / surface / solid 各写几何；link 是独立图层的一条线 ──
  for (const member of geometryMembers) {
    if (exportMember(state, member, jointsById, normalized)) {
      state.membersExported += 1
      state.bySource.set(
        String(member.kind),
        (state.bySource.get(String(member.kind)) ?? 0) + 1,
      )
      const id = positiveId(member.id)
      if (normalized.layerMode === 'section' && id !== undefined && member.kind !== 'solid') {
        if (positiveId(member.sectionId) === undefined) state.unsetSectionMembers.push(id)
      }
    }
  }

  if (normalized.includeLinks) {
    for (const member of linkMembers) {
      if (exportLink(state, member, jointsById, selectionSet, normalized)) {
        state.bySource.set('link', (state.bySource.get('link') ?? 0) + 1)
      }
    }
  }

  if (normalized.includeSupports) {
    for (const support of supportsRaw) {
      if (exportSupport(state, support, jointsById, selectionSet, normalized)) {
        state.bySource.set('support', (state.bySource.get('support') ?? 0) + 1)
      }
    }
  }

  if (normalized.includeNodes) {
    // v7 的结点就是 document.joints：不再"从构件控制点推坐标 + 补 isolatedNodes"。
    // 选择范围只导所选构件引用到的 joint；未引用的 joint 视为"未选中"。
    const nodePoints: Point3[] = []
    for (const joint of orderedJoints) {
      if (selectionSet === null || selectionSet.has(joint.id)) nodePoints.push(joint.coords)
    }
    const exportedNodes = exportNodes(state, nodePoints, normalized)
    if (exportedNodes > 0) state.bySource.set('node', exportedNodes)
  }

  /* ── 图层与统计 ── */
  const layers = [...state.layerCounts.keys()].sort(compareText)
  const layerInfo: DxfExportLayerInfo[] = layers.map((name) => {
    const heights = [...(state.layerElevations.get(name) ?? new Set<number>())].sort(
      (left, right) => left - right,
    )
    const elevationM = heights.length === 1 ? heights[0]! : null
    if (heights.length > 1) state.mixedElevationLayers.add(name)
    return { name, entities: state.layerCounts.get(name) ?? 0, elevationM }
  })

  const bbox = computeBBox(state.entities)

  /* ── notes（整体限制；逐项原因在 skipped） ── */
  state.notes.push(
    '图元同时写二维 points 与（draft-rs 产物支持时）三维 points3d：框架 / 连接 / 体块棱' +
      '保留真实 Z；面写闭合多段线，角点同 Z 时用 OCS elevation。' +
      '重新导入 BiO 时按 points3d 读真实 Z；没有 points3d 的二维图元才回落到图层规则 zOffset。',
  )
  if (normalized.units === 'mm') {
    state.notes.push('坐标与标高单位为毫米：源模型（米）按 ×1000 换算，并按 precision 取整。')
  }
  if (state.mixedElevationLayers.size > 0) {
    const names = [...state.mixedElevationLayers].sort(compareText)
    state.notes.push(
      `图层 ${names.map((name) => `「${name}」`).join('、')} 含多个标高，二维 DXF 无法区分；` +
        '这些图层的 elevationM 记为 null。若要保持标高，请改用能分出楼层的图层模式或分批导出。',
    )
  }
  if (state.threeCornerSurfaces.length > 0) {
    state.notes.push(
      `面 ${[...state.threeCornerSurfaces].sort((left, right) => left - right).map((id) => `#${id}`).join('、')} ` +
        '是 3 角点：按 3 点闭合多段线导出（v7 的 surface 允许 3 / 4 个 joint）。',
    )
  }
  if (state.nonPlanarSurfaces.length > 0) {
    const ids = [...new Set(state.nonPlanarSurfaces)].sort((left, right) => left - right)
    state.notes.push(
      `面 ${ids.map((id) => `#${id}`).join('、')} 的角点 Z 不一致（翘曲 / 斜面）：` +
        '闭合多段线只写二维投影，OCS elevation 不写（写首点或平均值都是猜）。',
    )
  }
  if (state.multiGroupMembers.length > 0) {
    const ids = [...new Set(state.multiGroupMembers)].sort((left, right) => left - right)
    state.notes.push(
      `构件 ${ids.map((id) => `#${id}`).join('、')} 属于多个编组；按升序第一个编组的图层导出，` +
        '其余编组关系不写进 DXF（图层名只承载一个编组 id）。',
    )
  }
  if (state.unsetSectionMembers.length > 0) {
    const ids = [...new Set(state.unsetSectionMembers)].sort((left, right) => left - right)
    state.notes.push(
      `构件 ${ids.map((id) => `#${id}`).join('、')} 没有截面；按 section 图层模式时落入 ` +
        `${LAYER_FRAME}-${SECTION_UNSET} / ${LAYER_SURFACE}-${SECTION_UNSET}。`,
    )
  }
  if (selected !== null) {
    state.notes.push(
      `导出范围为当前选中：${geometryMembers.length} 根构件；连接仅在两端的 joint 都属于所选构件时才导出。`,
    )
  }

  const skipped = [...state.skipBuckets.values()]
    .map((bucket) => ({
      code: bucket.code,
      kind: bucket.kind,
      count: bucket.count,
      ids: [...bucket.ids].sort((left, right) => left - right),
      reason: bucket.reason,
    }))
    .sort((left, right) => {
      const byCode = compareText(left.code, right.code)
      if (byCode !== 0) return byCode
      const byKind = compareText(left.kind, right.kind)
      if (byKind !== 0) return byKind
      return compareText(left.reason, right.reason)
    })

  return {
    format: 'dxf',
    layers,
    layerInfo,
    entities: state.entities,
    bbox,
    skipped,
    notes: state.notes,
    stats: {
      entities: state.entities.length,
      byKind: sortedCounts(state.byKind),
      bySource: sortedCounts(state.bySource),
      byLayer: sortedCounts(state.layerCounts),
      members: state.membersExported,
      skipped: state.skippedCount,
    },
  }
}

/** 全部图元的二维包围盒（导出单位）；没有图元 → `null`。 */
function computeBBox(entities: readonly DxfExportEntity[]): DxfExportBBox | null {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const entity of entities) {
    for (let index = 0; index + 1 < entity.points.length; index += 2) {
      const x = entity.points[index]!
      const y = entity.points[index + 1]!
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  if (!Number.isFinite(minX)) return null
  return { minX, minY, maxX, maxY }
}

/**
 * 导出计划 → `draft-rs` `write_dxf` 的输入 JSON。
 *
 * 只保留 writer 认识的 `layers` / `entities[{kind,layer,points}]`：统计、来源、
 * 图层标高是给界面与验收看的，不塞进写盘的字节路径（将来 writer 若加
 * `deny_unknown_fields` 也不会因我们多给的字段失败）。
 */
export function toDraftWriteJson(result: DxfExportResult): string {
  return JSON.stringify({
    layers: result.layers,
    entities: result.entities.map((entity) => ({
      kind: entity.kind,
      layer: entity.layer,
      points: entity.points,
      ...(entity.points3d === undefined ? {} : { points3d: entity.points3d }),
      ...(entity.elevation === undefined ? {} : { elevation: entity.elevation }),
    })),
  })
}
