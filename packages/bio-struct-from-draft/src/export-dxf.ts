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
 * | 框架 `frame` | `line`（1 条） | 两端点 x,y |
 * | 面 `surface` | 闭合 `polyline` | 3 / 4 角点按顺序闭合（重复首点） |
 * | 体块 `solid` | 线框 `line` | hex8 12 条棱、tet4 6 条棱 |
 * | 连接 `link` | `line` | 单独 `LINK` 图层 |
 * | 支座 `support` | `point` | 锚在构件端点上（与派生结点同坐标） |
 * | 结点 `node` | `point` | 可选；派生结点去重后写出 |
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
 * 用户若把文件重新导入 BiO（P6.1），Z 仍由**图层规则的 `z`** 给出——导入层
 * 暂不消费 `points3d`；但对任何支持三维的 CAD，`points3d` 里的标高是真的。
 * 这条边界写进 ADR-0037，而不是靠"看起来有 Z"糊过去。
 *
 * ## 确定性
 *
 * - 构件按文档顺序、连接 / 支座 / 结点按各自数组顺序处理；
 * - 图层名排序后输出，统计的键也排序；
 * - 无随机数、无 `Set`/`Map` 迭代顺序参与决策。
 *
 * 同输入两次调用 `JSON.stringify` 逐位相同（单测钉住）。
 */

import type { DocumentMember, Point3, ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { memberAnchorPoints, nodeKey } from '@building-in-one/bio-struct-analysis'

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
  | 'frame-points-invalid'
  | 'surface-corners-unsupported'
  | 'solid-vertices-unsupported'
  | 'link-positions-invalid'
  | 'support-anchor-missing'
  | 'node-invalid'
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

/** 点数组；任何一项不是有限三维点 → `undefined`（整项几何作废，不半写）。 */
function finitePoints(value: unknown): readonly Point3[] | undefined {
  if (!Array.isArray(value)) return undefined
  const points: Point3[] = []
  for (const item of value) {
    const point = finitePoint(item)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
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
  readonly selectedNodeKeys: Set<string>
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
    selectedNodeKeys: new Set(),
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
  member: DocumentMember,
  options: NormalizedOptions,
): string {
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

/** 导出每个构件的几何。 */
function exportMember(
  state: Accumulator,
  member: DocumentMember,
  options: NormalizedOptions,
): boolean {
  const id = positiveId(member.id) ?? 0
  const layer = memberLayer(state, member, options)
  const scale = options.scale
  const precision = options.precision

  if (member.kind === 'frame') {
    const points = finitePoints(member.points)
    if (points === undefined || points.length !== 2) {
      addSkip(
        state,
        'frame-points-invalid',
        'frame',
        id,
        `框架 #${id} 的控制点不是恰好 2 个有限三维点（实际 ${describePointCount(member.points)}），` +
          '无法写成一条线；请修正构件几何后重新导出。',
      )
      return false
    }
    const [start, end] = points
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
    registerNodeKeys(state, points)
    return true
  }

  if (member.kind === 'surface') {
    // 文档契约当前是 4 角点元组；运行时仍可能收到 P6.2 的 3 角点（或坏数据）。
    // 3 角点按任务书"先按 3 点闭合"处理，并记一条限制说明。
    const corners = finitePoints(member.corners)
    if (corners === undefined || (corners.length !== 3 && corners.length !== 4)) {
      addSkip(
        state,
        'surface-corners-unsupported',
        'surface',
        id,
        `面 #${id} 的角点不是 3 或 4 个有限三维点（实际 ${describePointCount(member.corners)}）；` +
          'P6.4 只把 3 / 4 角点写成闭合多段线，其它形状请先拆成合法面。',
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
    registerNodeKeys(state, corners)
    return true
  }

  if (member.kind === 'solid') {
    const vertices = finitePoints(member.vertices)
    if (vertices === undefined || (vertices.length !== 4 && vertices.length !== 8)) {
      addSkip(
        state,
        'solid-vertices-unsupported',
        'solid',
        id,
        `体块 #${id} 的顶点不是 4（tet4）或 8（hex8）个有限三维点（实际 ${describePointCount(member.vertices)}）；` +
          'P6.4 只导出这两类实体的线框。',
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
    registerNodeKeys(state, vertices)
    return true
  }

  addSkip(
    state,
    'member-kind-unsupported',
    String((member as { kind?: unknown }).kind),
    id,
    `构件 #${id} 的种类不是 frame / surface / solid（实际 ${describeValue((member as { kind?: unknown }).kind)}），` +
      'P6.4 只导出这三类构件。',
  )
  return false
}

/** 把几何点加入"选中范围"的结点集合（供选择范围的连接归属判断）。 */
function registerNodeKeys(state: Accumulator, points: readonly Point3[]): void {
  for (const point of points) {
    try {
      state.selectedNodeKeys.add(nodeKey(point))
    } catch {
      // nodeKey 只在容差非法时抛；默认容差不会走到这里。畸形点已在上游挡掉。
    }
  }
}

/** 几何个数的人类可读描述（报告用；不抛异常）。 */
function describePointCount(value: unknown): string {
  return Array.isArray(value) ? String(value.length) : `非数组（${describeValue(value)}）`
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

/** 导出连接（可选；选择范围只保留两端都在所选构件结点上的连接）。 */
function exportLink(
  state: Accumulator,
  link: { readonly id?: unknown; readonly positions?: unknown },
  options: NormalizedOptions,
): boolean {
  const id = positiveId(link.id) ?? 0
  const points = finitePoints(link.positions)
  if (points === undefined || points.length !== 2) {
    if (options.scope === 'selection') return false
    addSkip(
      state,
      'link-positions-invalid',
      'link',
      id,
      `连接 #${id} 的端点不是恰好 2 个有限三维点（实际 ${describePointCount(link.positions)}），无法写成线。`,
    )
    return false
  }
  if (options.scope === 'selection') {
    const [from, to] = points
    let owns = false
    try {
      owns =
        state.selectedNodeKeys.has(nodeKey(from!)) && state.selectedNodeKeys.has(nodeKey(to!))
    } catch {
      owns = false
    }
    if (!owns) return false
  }
  const [from, to] = points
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
  registerNodeKeys(state, points)
  return true
}

/** 支座锚点（与派生结点同一坐标）；解析不了 → `undefined`。 */
function supportAnchorPoint(
  member: DocumentMember,
  end: 'i' | 'j',
): Point3 | undefined {
  const anchors = memberAnchorPoints(member)
  if (anchors === undefined || anchors.length === 0) return undefined
  const point = end === 'i' ? anchors[0] : anchors[anchors.length - 1]
  return point === undefined ? undefined : finitePoint(point)
}

/** 导出支座（可选）。 */
function exportSupport(
  state: Accumulator,
  support: { readonly id?: unknown; readonly target?: unknown },
  membersById: ReadonlyMap<number, DocumentMember>,
  options: NormalizedOptions,
): boolean {
  const id = positiveId(support.id) ?? 0
  const target = support.target
  if (target === null || typeof target !== 'object' || Array.isArray(target)) {
    if (options.scope !== 'selection') {
      addSkip(
        state,
        'support-anchor-missing',
        'support',
        id,
        `支座 #${id} 没有可解析的 target（实际 ${describeValue(target)}），无法定位到结点。`,
      )
    }
    return false
  }
  const record = target as { readonly kind?: unknown; readonly member?: unknown; readonly end?: unknown }
  if (record.kind !== 'member-end') {
    if (options.scope !== 'selection') {
      addSkip(
        state,
        'support-anchor-missing',
        'support',
        id,
        `支座 #${id} 的 target.kind=${describeValue(record.kind)}，P6.4 只认识 member-end。`,
      )
    }
    return false
  }
  const memberId = positiveId(record.member)
  const member = memberId === undefined ? undefined : membersById.get(memberId)
  if (member === undefined) {
    // 选择范围下"支座锚在未选中的构件上"是正常的省略，不算跳过。
    if (options.scope === 'selection') return false
    addSkip(
      state,
      'support-anchor-missing',
      'support',
      id,
      `支座 #${id} 指向的构件 #${describeValue(record.member)} 不存在或没有导出，锚点无法定位。`,
    )
    return false
  }
  if (record.end !== 'i' && record.end !== 'j') {
    addSkip(
      state,
      'support-anchor-missing',
      'support',
      id,
      `支座 #${id} 的 target.end=${describeValue(record.end)} 不是 i / j，锚点无法定位。`,
    )
    return false
  }
  const anchor = supportAnchorPoint(member, record.end)
  if (anchor === undefined) {
    addSkip(
      state,
      'support-anchor-missing',
      'support',
      id,
      `支座 #${id} 锚在构件 #${memberId} 的 ${record.end} 端，但该构件没有可用的端点坐标。`,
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
  document: ProjectDocument,
  options?: DxfExportOptions,
): DxfExportResult {
  const normalized = normalizeOptions(options)
  const state = createAccumulator()

  const source = document !== null && typeof document === 'object' ? document : undefined
  const membersRaw = source !== undefined && Array.isArray(source.members) ? source.members : []
  const linksRaw = source !== undefined && Array.isArray(source.links) ? source.links : []
  const supportsRaw = source !== undefined && Array.isArray(source.supports) ? source.supports : []
  const isolatedRaw =
    source !== undefined && Array.isArray(source.isolatedNodes) ? source.isolatedNodes : []

  const selected = normalized.memberIds
  const members = selected === null ? membersRaw : membersRaw.filter((member) => {
    const id = positiveId(member.id)
    return id !== undefined && selected.has(id)
  })

  const membersById = new Map<number, DocumentMember>()
  for (const member of members) {
    const id = positiveId(member.id)
    if (id !== undefined) membersById.set(id, member)
  }

  // 先登记所选构件的结点：选择判断连接是否属于当前选择时要用。
  if (selected !== null) {
    for (const member of members) {
      const points = memberPoints(member)
      if (points !== undefined) registerNodeKeys(state, points)
    }
  }

  for (const member of members) {
    if (exportMember(state, member, normalized)) {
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

  const linkNodePoints: Point3[] = []

  if (normalized.includeLinks) {
    for (const link of linksRaw) {
      if (exportLink(state, link, normalized)) {
        state.bySource.set('link', (state.bySource.get('link') ?? 0) + 1)
        const points = finitePoints((link as { positions?: unknown }).positions)
        if (points !== undefined) linkNodePoints.push(...points)
      }
    }
  }

  if (normalized.includeSupports) {
    for (const support of supportsRaw) {
      if (exportSupport(state, support, membersById, normalized)) {
        state.bySource.set('support', (state.bySource.get('support') ?? 0) + 1)
      }
    }
  }

  if (normalized.includeNodes) {
    const nodePoints: Point3[] = []
    for (const member of members) {
      const points = memberPoints(member)
      if (points !== undefined) nodePoints.push(...points)
    }
    nodePoints.push(...linkNodePoints)
    // 选择范围只导出所选构件的结点：孤立结点不属于任何构件，按"未选中"处理。
    if (selected === null) {
      for (const raw of isolatedRaw) {
        const point = finitePoint(raw)
        if (point === undefined) {
          addSkip(
            state,
            'node-invalid',
            'node',
            0,
            `孤立结点 ${describeValue(raw)} 不是有限三维点，已跳过。`,
          )
          continue
        }
        nodePoints.push(point)
      }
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
      '重新导入 BiO（P6.1）时 Z 仍按图层规则的 z 给出，导入层暂不消费 points3d。',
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
        '是 3 角点：按 3 点闭合多段线导出（P6.2 的 3 角点面尚未进入文档契约）。',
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
      `导出范围为当前选中：${members.length} 根构件；连接仅在两端的构件结点都属于所选构件时才导出。`,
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

/** 构件 → 用于结点去重 / 连接归属判断的几何点（按种类）。 */
function memberPoints(member: DocumentMember): readonly Point3[] | undefined {
  if (member.kind === 'frame') return finitePoints(member.points)
  if (member.kind === 'surface') return finitePoints(member.corners)
  if (member.kind === 'solid') return finitePoints(member.vertices)
  return undefined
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
