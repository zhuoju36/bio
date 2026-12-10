/**
 * sidecar NDJSON → `ArchDocument`。
 *
 * 映射规则刻意与 `packages/bio-3dm/src/import.ts`（wasm 路径）保持同一套语义：
 *
 *  1. **单位**：ArchDocument 只支持米。sidecar 给的是文件单位，这里乘
 *     `metersPerUnit` 并写 warning；无法识别单位时按米处理并告警。
 *  2. **图层**：GUID 树 → `ly-N` + `parentId`；名称按 ArchDocument 约束清洗
 *     （非空、≤64、大小写不敏感唯一）；`header.layers` 的下标就是对象
 *     `layerIndex` 的取值。
 *  3. **对象 id**：一律用 `bio-geo` 的计数器重新编号（`pt-1`/`cv-1`/`msh-1`…），
 *     不沿用 3dm GUID——GUID 只用于排障。
 *  4. **不支持的几何不静默消失**：Brep 在原生库侧没有三角化，按类型聚合成
 *     一条 warning（10 万+ 个 Brep 逐条告警只会淹没响应）。
 *  5. **Extrusion 落成 extrude-surface**：sidecar 逐行输出外层轮廓（与曲线行
 *     同构）+ 拉伸向量 + 封盖标志；这里先建轮廓曲线对象，再建
 *     `extrude-surface`。轮廓不闭合整条跳过；封盖/内层洞没有文档语义，
 *     曲面照建并聚合告警。
 *
 * 与 wasm 路径的**已知差异**（报告里如实写）：
 *  - 原生 `rhino3dm` 没有 `Mesh.CreateFromBrep`，Brep 一律跳过；
 *  - NurbsCurve 只识别“精确圆 / 精确弧 / degree-1 折线 / 其余控制点样条”，
 *    没有 wasm 的 `conic.ts` 有理二次椭圆检测，椭圆会退化成控制点样条；
 *    Extrusion 的 PolyCurve 轮廓也先转 NURBS 再按同一口径分类；
 *  - 3dm 块（InstanceDefinition/InstanceReference）不支持，整块跳过并聚合告警。
 */

import { stat as statFile } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'

import { brepBounds, brepFromThreeDmRecord } from '@building-in-one/bio-geom'

import {
  ARCH_DOCUMENT_VERSION,
  arcCurveShape,
  ellipseCurveShape,
  encodeMesh,
  hasGeoErrors,
  lineCurveShape,
  nextGeoObjectId,
  planeBasis,
  polylineCurveShape,
  splineToNurbs,
  validateArchDocument,
  withCounterBumped,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoCounters,
  GeoCurveShape,
  GeoGroupDef,
  GeoLayerId,
  GeoNurbsCurveShape,
  GeoBrepDef,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectMeta,
  GeoStyle,
  GeoUserDataEntry,
  LayerDef,
  Vec3,
} from '@building-in-one/bio-geo'

import {
  defaultSidecarPath,
  probeNative3dm,
  resolveNative3dmBinary,
  runNative3dmSidecar,
  runSidecar,
} from './sidecar.ts'
import {
  closeBrepImportConfig,
  convertBrepRecords,
  DEFAULT_MAX_BREPS,
  resolveBrepImportConfig,
} from './brep.ts'
import type { BrepImportConfig, BrepRecord } from './brep.ts'
import {
  BIO_3DM_NATIVE_PROTOCOL_VERSION,
  Bio3dmNativeError,
  DEFAULT_SIDECAR_TIMEOUT_MS,
} from './types.ts'
import type {
  Import3dmFromPathOptions,
  Import3dmNativeResult,
  Import3dmNativeStats,
  Native3dmBackend,
  Native3dmBlockDefinitionRecord,
  Native3dmDoneStats,
  Native3dmGroupRecord,
  Native3dmLayerRecord,
  Native3dmUserDataRecord,
} from './types.ts'

/** 文档容差（米）：与 `emptyArchDocument` 的默认值一致。 */
const DEFAULT_TOLERANCE = 1e-6

/** ArchDocument 图层名上限（见 bio-geo 校验器）。 */
const LAYER_NAME_MAX_LENGTH = 64

/** 空 GUID：3dm 用全零 GUID 表示“没有父图层”。 */
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000'

/** 进度回调的粒度：对象记录数达到这个倍数时报告一次。 */
const PROGRESS_INTERVAL = 500

interface LayerInput {
  readonly index: number
  readonly guid: string
  readonly name: string
  readonly fullPath: string
  readonly parentGuid: string
  readonly color?: string
  readonly visible: boolean
  readonly locked: boolean
  readonly userStrings?: Readonly<Record<string, string>>
}

interface ImportedLayers {
  readonly layers: LayerDef[]
  readonly byIndex: readonly GeoLayerId[]
  readonly idByGuid: ReadonlyMap<string, GeoLayerId>
  readonly defaultLayerId: GeoLayerId
}

interface ParsedHeader {
  readonly units: string
  readonly metersPerUnit: number | null
  readonly objectCount: number
  readonly layers: readonly Native3dmLayerRecord[]
  /** R5：文档级用户字符串（sidecar header.userStrings）。 */
  readonly userStrings: Readonly<Record<string, string>>
  /** R5：文档级不透明用户数据（当前 C++ sidecar 不产出，保留解析位）。 */
  readonly userData: readonly Native3dmUserDataRecord[]
}

/** 顶层块实例记录延后到块定义导入之后处理（定义可能排在对象后面）。 */
interface PendingInstance {
  readonly record: Record<string, unknown>
  readonly description: string
}

interface MapContext {
  readonly warnings: string[]
  readonly metersPerUnit: number
  readonly tolerance: number
  readonly layers: ImportedLayers
  counters: GeoCounters
  readonly objects: GeoObjectDef[]
  /** 没有出现在图层表里的对象数（聚合告警，避免 10 万条重复 warning）。 */
  missingLayerObjects: number
  /** sidecar 里出现的未知 kind 计数（正常路径下只有 Brep 在 done 里）。 */
  readonly skippedObserved: Map<string, number>
  /** 控制点近似成样条的曲线数（聚合告警）。 */
  splineApproximations: number
  /** 轮廓不闭合、整条跳过的 Extrusion 数（聚合告警）。 */
  openExtrusions: number
  /** 带封盖的 Extrusion 数；文档 extrude-surface 不表达封盖。 */
  cappedExtrusions: number
  /** 有内层轮廓（洞）的 Extrusion 数；只导入了外层轮廓。 */
  holeExtrusions: number
  /** Brep 导入模式（M1-B2）：中性拓扑 / OCCT 回退 / 关闭。 */
  readonly brepMode: 'neutral' | 'occt' | 'off'
  /** `--breps` 输出的 Brep 记录；OCCT 转换在流结束后统一做（异步）。 */
  readonly brepRecords: BrepRecord[]
  /** 收到的 Brep 记录里缺 `faces`/非数组的条数（聚合告警）。 */
  malformedBreps: number
  /** 中性拓扑成功落成文档 `brep` 对象的数量。 */
  brepTopologyCount: number
  /** 只有 faces、没有 `topology` 的旧 Brep 行数（neutral 模式跳过）。 */
  brepFacesOnly: number
  /** 中性拓扑转换失败（索引越界/NURBS 结构坏）的数量。 */
  brepTopologyFails: number
  /** 成功转换的中性 Brep 行 JSON 累计字节数（输出体积报告）。 */
  brepJsonBytes: number
  /** R5：按流顺序收集的块定义（定义内几何在流结束后统一导入）。 */
  readonly blockRecords: Native3dmBlockDefinitionRecord[]
  /** R5：按流顺序收集的组（成员要等对象 id 全部映射完）。 */
  readonly groupRecords: Native3dmGroupRecord[]
  /** R5：块定义 guid → 文档块定义 id（所有定义先分配 id，再导入几何）。 */
  readonly definitionIdByGuid: Map<string, GeoObjectId>
  /** R5：导入失败的块定义 id；引用它们的实例/外层定义要一起跳过。 */
  readonly failedDefinitionIds: Set<GeoObjectId>
  /** R5：成功导入的块定义（文档 `objects` 的前半段）。 */
  readonly definitions: GeoBlockDefinitionDef[]
  /** R5：顶层对象的 3dm guid → 文档对象 id（组映射用）。 */
  readonly objectIdByGuid: Map<string, GeoObjectId>
  /** R5：顶层块实例延后导入（定义映射在流结束后才完整）。 */
  readonly pendingInstances: PendingInstance[]
  /** R5：导入的组（成员映射完成后）。 */
  readonly groups: GeoGroupDef[]
  /** R5：当前上下文是否顶层；块定义内部对象不参与组/guid 映射。 */
  readonly topLevel: boolean
  /** R5 统计。 */
  blocksImported: number
  blockInstancesImported: number
  groupsImported: number
  userStringsImported: number
  userDataOpaque: number
}

/**
 * 中性模式的 Brep 上限：缺省 200，`0` = 全量。
 *
 * 与 OCCT 回退的 `resolveBrepImportConfig` 不同（那里 0 = 关闭），因为中性
 * 拓扑的代价只是 JSON 解析，全量读取是可接受的验收/导入模式。
 */
function resolveNeutralMaxBreps(value: number | undefined): number {
  const explicit = value
  if (explicit !== undefined) {
    return Number.isInteger(explicit) && explicit >= 0 ? explicit : DEFAULT_MAX_BREPS
  }
  const raw = process.env['BIO_3DM_MAX_BREPS']
  if (raw === undefined || raw.trim() === '') return DEFAULT_MAX_BREPS
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_MAX_BREPS
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function protocolError(message: string): Bio3dmNativeError {
  return new Bio3dmNativeError('bio-3dm-native-protocol', message)
}

/** 有限数字；`Number.isFinite` 会同时挡掉 NaN/Infinity 与字符串。 */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 读取 `[x, y, z]`；长度/数值不对返回 undefined（不静默补 0）。 */
function readTriple(value: unknown): Vec3 | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const x = finiteNumber(value[0])
  const y = finiteNumber(value[1])
  const z = finiteNumber(value[2])
  if (x === undefined || y === undefined || z === undefined) return undefined
  return [x, y, z]
}

/** 读取点序列；任何一项非法就整条拒绝（几何不接受“部分正确”）。 */
function readTriples(value: unknown): Vec3[] | undefined {
  if (!Array.isArray(value)) return undefined
  const points: Vec3[] = []
  for (const item of value) {
    const point = readTriple(item)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

/** 乘单位系数；坐标不是有限数时返回 undefined。 */
function scaledPoint(context: MapContext, value: unknown): Vec3 | undefined {
  const point = readTriple(value)
  if (point === undefined) return undefined
  const factor = context.metersPerUnit
  return [point[0] * factor, point[1] * factor, point[2] * factor]
}

function scaledPoints(context: MapContext, value: unknown): Vec3[] | undefined {
  const points = readTriples(value)
  if (points === undefined) return undefined
  const factor = context.metersPerUnit
  return points.map((point): Vec3 => [point[0] * factor, point[1] * factor, point[2] * factor])
}

function normalizeVec(value: Vec3): Vec3 | undefined {
  const length = Math.hypot(value[0], value[1], value[2])
  if (!Number.isFinite(length) || length <= 0) return undefined
  return [value[0] / length, value[1] / length, value[2] / length]
}

/** 两点是否在容差内重合（与 wasm 路径同口径）。 */
function samePoint(a: Vec3, b: Vec3, tolerance: number): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tolerance
}

function hexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : undefined
}

/** 与 `bio-3dm` 的 `sanitizeLayerName` 同口径（bio-3dm 未导出该函数，故复制）。 */
function sanitizeLayerName(
  rawName: string,
  index: number,
  used: Set<string>,
  warnings: string[],
): string {
  let name = rawName.replace(/\p{Cc}/gu, ' ').trim()
  if (name.length === 0) {
    name = `图层 ${index + 1}`
    warnings.push(`图层 ${index + 1} 名称为空，已改用「${name}」`)
  }
  if (name.length > LAYER_NAME_MAX_LENGTH) {
    name = name.slice(0, LAYER_NAME_MAX_LENGTH)
    warnings.push(`图层 ${index + 1} 名称超过 ${LAYER_NAME_MAX_LENGTH} 字符，已截断为「${name}」`)
  }
  let candidate = name
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    const tail = ` (${suffix})`
    candidate = `${name.slice(0, LAYER_NAME_MAX_LENGTH - tail.length)}${tail}`
    suffix += 1
  }
  if (candidate !== rawName) {
    warnings.push(`图层 ${index + 1} 名称「${rawName}」已改为「${candidate}」（不能为空/重复/超长）`)
  }
  used.add(candidate.toLowerCase())
  return candidate
}

/** 取 fullPath 的父路径；Rhino 用 `::`，少数导出器用 `/`。 */
function parentPathOf(fullPath: string): string | undefined {
  const separator = fullPath.includes('::') ? '::' : fullPath.includes('/') ? '/' : undefined
  if (separator === undefined) return undefined
  const cut = fullPath.lastIndexOf(separator)
  if (cut <= 0) return undefined
  return fullPath.slice(0, cut)
}

function readLayerInputs(records: readonly Native3dmLayerRecord[]): LayerInput[] {
  return records.map((record, index) => {
    const name = typeof record.name === 'string' ? record.name : ''
    const fullPath = typeof record.fullPath === 'string' ? record.fullPath : name
    const guid = typeof record.id === 'string' ? record.id : ''
    const rawParent = typeof record.parentId === 'string' ? record.parentId : ''
    const color = hexColor(record.color)
    const userStrings = readUserStrings(record.userStrings)
    return {
      index,
      guid,
      name,
      fullPath,
      parentGuid: rawParent,
      ...(color !== undefined ? { color } : {}),
      visible: record.visible !== false,
      locked: record.locked === true,
      ...(userStrings !== undefined ? { userStrings } : {}),
    }
  })
}

/** R5：用户字符串；只保留字符串值（3dm 用户字符串只有字符串）。 */
function readUserStrings(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) return undefined
  const strings: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (key === '' || typeof entry !== 'string') continue
    strings[key] = entry
  }
  return Object.keys(strings).length === 0 ? undefined : strings
}

/**
 * R5：不透明用户数据。
 *
 * 只有带 `dataBase64` 的未知类能真正往返；只有类信息、没有字节的条目计数后
 * 丢弃（sidecar 已在 warnings 里说明原因），绝不补一段假字节。
 */
function readUserData(
  value: unknown,
  context: Pick<MapContext, 'warnings' | 'userDataOpaque'>,
): readonly GeoUserDataEntry[] | undefined {
  if (!Array.isArray(value)) return undefined
  const entries: GeoUserDataEntry[] = []
  let withoutBytes = 0
  for (const item of value) {
    if (!isRecord(item)) continue
    const pluginId = item['pluginId']
    if (typeof pluginId !== 'string' || pluginId === '') continue
    const dataBase64 = item['dataBase64']
    if (typeof dataBase64 !== 'string' || dataBase64 === '') {
      withoutBytes += 1
      continue
    }
    const entry: {
      pluginId: string
      classId?: string
      className?: string
      dataBase64?: string
      archiveVersion?: number
    } = { pluginId, dataBase64 }
    if (typeof item['classId'] === 'string') entry.classId = item['classId']
    if (typeof item['className'] === 'string') entry.className = item['className']
    const archiveVersion = finiteNumber(item['archiveVersion'])
    if (archiveVersion !== undefined && Number.isInteger(archiveVersion)) {
      entry.archiveVersion = archiveVersion
    }
    entries.push(entry)
    context.userDataOpaque += 1
  }
  if (withoutBytes > 0) {
    context.warnings.push(
      `${withoutBytes} 条已知类用户数据没有安全的原始字节，已跳过（不伪造）`,
    )
  }
  return entries.length === 0 ? undefined : entries
}

/** 对象级元数据：userStrings + 可往返的 userData；空对象返回 undefined。 */
function readObjectMeta(
  record: Record<string, unknown>,
  context: Pick<MapContext, 'warnings' | 'userDataOpaque' | 'userStringsImported'>,
): GeoObjectMeta | undefined {
  const userStrings = readUserStrings(record['userStrings'])
  const userData = readUserData(record['userData'], context)
  if (userStrings === undefined && userData === undefined) return undefined
  const meta: {
    userStrings?: Readonly<Record<string, string>>
    userData?: readonly GeoUserDataEntry[]
  } = {}
  if (userStrings !== undefined) {
    meta.userStrings = userStrings
    context.userStringsImported += Object.keys(userStrings).length
  }
  if (userData !== undefined) meta.userData = userData
  return meta
}

/** 图层表 → ArchDocument 图层；没有图层表时给默认层，保证文档合法。 */
function importLayers(
  records: readonly Native3dmLayerRecord[],
  warnings: string[],
): ImportedLayers {
  if (records.length === 0) {
    const layer: LayerDef = {
      id: 'ly-1',
      name: '默认图层',
      visible: true,
      locked: false,
      order: 0,
    }
    return {
      layers: [layer],
      byIndex: [],
      idByGuid: new Map(),
      defaultLayerId: layer.id,
    }
  }

  const inputs = readLayerInputs(records)
  const usedNames = new Set<string>()
  const idByGuid = new Map<string, GeoLayerId>()
  for (const input of inputs) {
    if (input.guid !== '' && input.guid !== EMPTY_GUID && !idByGuid.has(input.guid)) {
      idByGuid.set(input.guid, `ly-${input.index + 1}`)
    }
  }

  const layers: LayerDef[] = []
  const byIndex: GeoLayerId[] = []
  for (const input of inputs) {
    const id: GeoLayerId = `ly-${input.index + 1}`
    const name = sanitizeLayerName(input.name, input.index, usedNames, warnings)
    let parentId: GeoLayerId | undefined
    if (input.parentGuid !== '' && input.parentGuid !== EMPTY_GUID) {
      parentId = idByGuid.get(input.parentGuid)
      if (parentId === undefined) {
        warnings.push(`图层「${name}」的父图层（${input.parentGuid}）不在图层表中，已作为根图层`)
      }
    }
    if (parentId === undefined) {
      const parentPath = parentPathOf(input.fullPath)
      if (parentPath !== undefined) {
        const parent = inputs.find((candidate) => candidate.fullPath === parentPath)
        if (parent !== undefined) parentId = `ly-${parent.index + 1}`
      }
    }
    layers.push({
      id,
      name,
      ...(input.color !== undefined ? { color: input.color } : {}),
      visible: input.visible,
      locked: input.locked,
      order: input.index,
      ...(parentId !== undefined ? { parentId } : {}),
      ...(input.userStrings !== undefined ? { userStrings: input.userStrings } : {}),
    })
    byIndex.push(id)
  }
  return {
    layers,
    byIndex,
    idByGuid,
    defaultLayerId: layers[0]?.id ?? 'ly-1',
  }
}

/** 分配 curve/mesh 等对象的 id 并推进计数器（与 wasm 路径同一份实现）。 */
function nextObjectId(context: MapContext, kind: GeoObjectDef['kind']): GeoObjectId {
  const id = nextGeoObjectId(kind, context.counters)
  context.counters = withCounterBumped(context.counters, kind)
  return id
}

function layerFor(context: MapContext, record: Record<string, unknown>): GeoLayerId {
  const index = finiteNumber(record['layerIndex'])
  if (index !== undefined && Number.isInteger(index) && index >= 0) {
    const layerId = context.layers.byIndex[index]
    if (layerId !== undefined) return layerId
  }
  const guid = record['layerId']
  if (typeof guid === 'string') {
    const layerId = context.layers.idByGuid.get(guid)
    if (layerId !== undefined) return layerId
  }
  // 不逐对象告警：坏文件可能让每个对象都缺图层；结束时聚合一条。
  context.missingLayerObjects += 1
  return context.layers.defaultLayerId
}

/** 对象级样式：只带 ArchDocument 认识的字段，字段全空时返回 undefined。 */
function readStyle(record: Record<string, unknown>): GeoStyle | undefined {
  const style: GeoStyle = {}
  const name = record['name']
  if (typeof name === 'string' && name.trim().length > 0) style.name = name.trim()
  const color = hexColor(record['color'])
  if (color !== undefined) style.color = color
  if (record['visible'] === false) style.visible = false
  if (record['locked'] === true) style.locked = true
  return Object.keys(style).length === 0 ? undefined : style
}

/** 连续重复点合并（折线闭合判定/退化段都依赖它）。 */
function dedupeConsecutive(points: readonly Vec3[], tolerance: number): Vec3[] {
  const result: Vec3[] = []
  for (const point of points) {
    const previous = result[result.length - 1]
    if (previous !== undefined && samePoint(previous, point, tolerance)) continue
    result.push(point)
  }
  return result
}

/** 去掉任意位置重复的坐标（保留首次出现）；极点/拟合点不允许重复。 */
function dedupeAll(
  points: readonly Vec3[],
  tolerance: number,
): { points: Vec3[]; removed: number } {
  const result: Vec3[] = []
  let removed = 0
  for (const point of points) {
    if (result.some((candidate) => samePoint(candidate, point, tolerance))) {
      removed += 1
      continue
    }
    result.push(point)
  }
  return { points: result, removed }
}

/**
 * 一条曲线几何 → 文档 `nurbs-curve` 对象（曲线统一 Stage 2）。
 *
 * sidecar 路径与 wasm 路径同口径：初等参数降级为派生提示，几何真值统一是
 * 有理 B 样条；旧 kind 不再写入文档。
 */
function pushNurbsCurve(
  context: MapContext,
  shape: GeoNurbsCurveShape | undefined,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): GeoObjectId | undefined {
  if (shape === undefined) {
    context.warnings.push(`${description} 的曲线参数退化（半径/法向/点数非法），已跳过`)
    return undefined
  }
  const id = nextObjectId(context, 'nurbs-curve')
  const base = {
    ...shape,
    kind: 'nurbs-curve' as const,
    id,
    layerId,
  }
  context.objects.push(style === undefined ? base : { ...base, style })
  return id
}

/**
 * 读 sidecar 曲线行的源参数域（R7：`sourceDomain`，旧行为 `domain`）。
 *
 * 只接受有限递增区间；非法值按“没有域信息”处理（不猜、不伪造）。
 */
function readSourceDomain(record: Record<string, unknown>): readonly [number, number] | undefined {
  for (const key of ['sourceDomain', 'domain']) {
    const raw = record[key]
    if (!Array.isArray(raw) || raw.length !== 2) continue
    const [from, to] = raw
    if (
      typeof from !== 'number' ||
      typeof to !== 'number' ||
      !Number.isFinite(from) ||
      !Number.isFinite(to) ||
      !(to > from)
    ) {
      continue
    }
    return [from, to]
  }
  return undefined
}

function sameDomain(first: readonly [number, number], second: readonly [number, number]): boolean {
  const scale = Math.max(
    1,
    Math.abs(first[0]),
    Math.abs(first[1]),
    Math.abs(second[0]),
    Math.abs(second[1]),
  )
  return (
    Math.abs(first[0] - second[0]) <= 1e-9 * scale &&
    Math.abs(first[1] - second[1]) <= 1e-9 * scale
  )
}

/**
 * 源参数域与类型自然域不同时才写 `parameterization`：相同就不落键，旧文档
 * 与普通 3dm 导入的字节保持不变（R7 加法字段的“缺省 = 自然域”语义）。
 */
function withSourceDomain<T extends GeoCurveShape>(
  shape: T,
  domain: readonly [number, number] | undefined,
  natural: readonly [number, number],
): T {
  if (domain === undefined || sameDomain(domain, natural)) return shape
  return { ...shape, parameterization: { domain } }
}

/** 类型化曲线 → 文档对象（v6 口径；sidecar 已给 line/polyline/arc/circle）。 */
function pushTypedCurve(
  context: MapContext,
  shape: GeoCurveShape | undefined,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): GeoObjectId | undefined {
  if (shape === undefined) {
    context.warnings.push(`${description} 的曲线参数退化（半径/法向/点数非法），已跳过`)
    return undefined
  }
  const id = nextObjectId(context, shape.kind)
  const base = { ...shape, id, layerId }
  context.objects.push(style === undefined ? base : { ...base, style })
  return id
}

/** 折线 → 一次 NURBS（连续重复点合并、首尾重合改成 closed，与 wasm 路径同口径）。 */
function pushPolyline(
  context: MapContext,
  coordinates: readonly Vec3[],
  closed: boolean,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
  sourceDomain?: readonly [number, number],
): GeoObjectId | undefined {
  const cleaned = dedupeConsecutive(coordinates, context.tolerance)
  let isClosed = closed
  const first = cleaned[0]
  const last = cleaned[cleaned.length - 1]
  if (first !== undefined && last !== undefined && cleaned.length >= 2) {
    if (samePoint(first, last, context.tolerance)) {
      cleaned.pop()
      isClosed = true
    }
  }
  if (isClosed && cleaned.length < 3) isClosed = false
  if (cleaned.length < 2) {
    context.warnings.push(`${description} 的有效点不足 2 个，已跳过`)
    return undefined
  }
  // 3dm PolylineCurve 的自然域是 [0, 段数]（闭合时多一段）；源域与它相同就
  // 不落 parameterization（普通导入的文档不增加键）。
  const segments = cleaned.length - 1 + (isClosed ? 1 : 0)
  const shape = polylineCurveShape(cleaned, isClosed)
  return pushTypedCurve(
    context,
    shape === undefined
      ? undefined
      : withSourceDomain(shape, sourceDomain, [0, segments]),
    layerId,
    style,
    description,
  )
}

/** 圆 → 周期有理二次 NURBS。 */
function pushCircle(
  context: MapContext,
  center: Vec3,
  normal: Vec3,
  radius: number,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): GeoObjectId | undefined {
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) {
    context.warnings.push('圆的法向为零向量，已跳过该圆')
    return undefined
  }
  if (!(radius > context.tolerance)) {
    context.warnings.push(`圆的半径 ${radius} 不大于文档容差，已跳过该圆`)
    return undefined
  }
  return pushTypedCurve(
    context,
    arcCurveShape(center, unitNormal, radius, 0, Math.PI * 2),
    layerId,
    style,
    description,
  )
}

/**
 * 三点弧（NDJSON 给 start/through/end）→ 精确有理二次 NURBS。
 *
 * sidecar 协议不传圆心/法向/扫角，这里用外心 + 叉积法向反解（与 bio-geo
 * `arcGeometry` 同口径）：起止角相对 `planeBasis(normal)` 计算，保证与 wasm
 * 路径导入的 `arc` 提示同一套角度约定。三点重合/共线返回 undefined。
 */
function arcShapeFromPoints(
  context: MapContext,
  start: Vec3,
  through: Vec3,
  end: Vec3,
): GeoCurveShape | undefined {
  if (
    samePoint(start, through, context.tolerance) ||
    samePoint(through, end, context.tolerance) ||
    samePoint(start, end, context.tolerance)
  ) {
    return undefined
  }
  const ab: Vec3 = [through[0] - start[0], through[1] - start[1], through[2] - start[2]]
  const ac: Vec3 = [end[0] - start[0], end[1] - start[1], end[2] - start[2]]
  const rawNormal: Vec3 = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ]
  const normalLength = Math.hypot(rawNormal[0], rawNormal[1], rawNormal[2])
  if (!(normalLength > context.tolerance)) return undefined
  const abLengthSq = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2]
  const acLengthSq = ac[0] * ac[0] + ac[1] * ac[1] + ac[2] * ac[2]
  // 外心：解 d·ab = |ab|²/2、d·ac = |ac|²/2（d = center − start）。
  const denominator = 2 * normalLength * normalLength
  const left: Vec3 = [
    rawNormal[1] * ab[2] - rawNormal[2] * ab[1],
    rawNormal[2] * ab[0] - rawNormal[0] * ab[2],
    rawNormal[0] * ab[1] - rawNormal[1] * ab[0],
  ]
  const right: Vec3 = [
    ac[1] * rawNormal[2] - ac[2] * rawNormal[1],
    ac[2] * rawNormal[0] - ac[0] * rawNormal[2],
    ac[0] * rawNormal[1] - ac[1] * rawNormal[0],
  ]
  const offset: Vec3 = [
    (left[0] * acLengthSq + right[0] * abLengthSq) / denominator,
    (left[1] * acLengthSq + right[1] * abLengthSq) / denominator,
    (left[2] * acLengthSq + right[2] * abLengthSq) / denominator,
  ]
  const center: Vec3 = [start[0] + offset[0], start[1] + offset[1], start[2] + offset[2]]
  const radius = Math.hypot(offset[0], offset[1], offset[2])
  if (!(radius > context.tolerance)) return undefined
  const normal: Vec3 = [
    rawNormal[0] / normalLength,
    rawNormal[1] / normalLength,
    rawNormal[2] / normalLength,
  ]
  const basis = planeBasis(normal)
  const startVector: Vec3 = [start[0] - center[0], start[1] - center[1], start[2] - center[2]]
  const endVector: Vec3 = [end[0] - center[0], end[1] - center[1], end[2] - center[2]]
  const rawStart = Math.atan2(
    startVector[0] * basis.v[0] + startVector[1] * basis.v[1] + startVector[2] * basis.v[2],
    startVector[0] * basis.u[0] + startVector[1] * basis.u[1] + startVector[2] * basis.u[2],
  )
  const rawEnd = Math.atan2(
    endVector[0] * basis.v[0] + endVector[1] * basis.v[1] + endVector[2] * basis.v[2],
    endVector[0] * basis.u[0] + endVector[1] * basis.u[1] + endVector[2] * basis.u[2],
  )
  // 文档 arc 约定 end > start；atan2 的 [-π,π] 归一后按逆时针扫角重算 end。
  const normalize = (angle: number): number => {
    const wrapped = angle % (Math.PI * 2)
    return wrapped < 0 ? wrapped + Math.PI * 2 : wrapped
  }
  const startAngle = normalize(rawStart)
  const sweep = ((rawEnd - rawStart) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)
  const endAngle = startAngle + (sweep === 0 ? Math.PI * 2 : sweep)
  return arcCurveShape(center, normal, radius, startAngle, endAngle)
}

/** 三点弧 → 文档曲线；三点退化时告警跳过。 */
function pushArc(
  context: MapContext,
  start: Vec3,
  through: Vec3,
  end: Vec3,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): GeoObjectId | undefined {
  const shape = arcShapeFromPoints(context, start, through, end)
  if (shape === undefined) {
    context.warnings.push(`${description} 的弧三点重合/共线，已跳过`)
    return undefined
  }
  return pushTypedCurve(context, shape, layerId, style, description)
}

/** 极点两两重合判定（文档校验禁止重复极点；样条重建可能因浮点退化产生）。 */
function hasDuplicateControlPoints(
  shape: GeoNurbsCurveShape,
  tolerance: number,
): boolean {
  const points = shape.controlPoints
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    if (current === undefined) continue
    for (let other = index + 1; other < points.length; other += 1) {
      const candidate = points[other]
      if (candidate === undefined) continue
      if (samePoint(current, candidate, tolerance)) return true
    }
  }
  return false
}

/**
 * NDJSON `spline` 记录 → 向心 Catmull-Rom NURBS。
 *
 * sidecar 只传 NURBS 的**控制点**（协议没有节点/权），所以这里按任务约定把它们
 * 当作拟合点重建样条；这不是原 NURBS 的精确形状，`splineApproximations` 统一
 * 聚合成 warning。真正精确的 NURBS 需要 sidecar 协议扩展（Stage 2 遗留）。
 */
function pushSpline(
  context: MapContext,
  coordinates: readonly Vec3[],
  closed: boolean,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): GeoObjectId | undefined {
  const deduped = dedupeAll(coordinates, context.tolerance)
  if (deduped.removed > 0) {
    context.warnings.push(
      `${description} 有 ${deduped.removed} 个重复控制点，已去重（NURBS 极点不允许重复）`,
    )
  }
  const cleaned = dedupeConsecutive(deduped.points, context.tolerance)
  let isClosed = closed
  const first = cleaned[0]
  const last = cleaned[cleaned.length - 1]
  if (first !== undefined && last !== undefined && cleaned.length >= 2) {
    if (samePoint(first, last, context.tolerance)) {
      cleaned.pop()
      isClosed = true
    }
  }
  if (isClosed && cleaned.length < 3) isClosed = false
  if (cleaned.length < 2) {
    context.warnings.push(`${description} 的有效控制点不足 2 个，已跳过`)
    return undefined
  }
  const shape = splineToNurbs(cleaned, isClosed)
  if (shape === undefined) {
    context.warnings.push(`${description} 的样条控制点重建失败，已跳过`)
    return undefined
  }
  // Catmull-Rom 在三段近似共线/急转时可能算出重合极点；文档校验拒绝重复
  // 极点，整份文档会因此不合格。这里显式跳过这一条并告警，不让单条曲线
  // 拖垮 113k 对象的大文件导入。
  if (hasDuplicateControlPoints(shape, context.tolerance)) {
    context.warnings.push(`${description} 的样条控制点重建出现重合极点，已跳过`)
    return undefined
  }
  return pushNurbsCurve(context, shape, layerId, style, description)
}

/**
 * 网格：sidecar 已经三角化（四边形按 (a,b,c)+(a,c,d) 拆好），这里只做
 * 越界索引过滤与长度校验。法线数量对不上时**忽略法线**（与 wasm 路径一致：
 * 法线是可选优化，不影响几何）。
 */
function importMesh(
  context: MapContext,
  record: Record<string, unknown>,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): void {
  const rawPositions = record['positions']
  const rawIndices = record['indices']
  if (!Array.isArray(rawPositions) || rawPositions.length < 9 || rawPositions.length % 3 !== 0) {
    context.warnings.push(`${description} 的网格顶点不是有效的 x,y,z 序列，已跳过`)
    return
  }
  if (!Array.isArray(rawIndices) || rawIndices.length === 0 || rawIndices.length % 3 !== 0) {
    context.warnings.push(`${description} 的网格索引不是有效的三角形序列，已跳过`)
    return
  }
  const vertexCount = rawPositions.length / 3
  const positions = new Float32Array(rawPositions.length)
  const factor = context.metersPerUnit
  for (let index = 0; index < rawPositions.length; index += 1) {
    const value = finiteNumber(rawPositions[index])
    if (value === undefined) {
      context.warnings.push(`${description} 的网格顶点不是有限数，已跳过`)
      return
    }
    positions[index] = value * factor
  }

  const indices: number[] = []
  let skippedFaces = 0
  for (let index = 0; index < rawIndices.length; index += 3) {
    const a = rawIndices[index]
    const b = rawIndices[index + 1]
    const c = rawIndices[index + 2]
    const valid = (value: unknown): value is number =>
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 0 &&
      value < vertexCount
    if (!valid(a) || !valid(b) || !valid(c)) {
      skippedFaces += 1
      continue
    }
    indices.push(a, b, c)
  }
  if (indices.length === 0) {
    context.warnings.push(`${description} 的面全部无效，已跳过`)
    return
  }
  if (skippedFaces > 0) {
    context.warnings.push(`${description} 有 ${skippedFaces} 个三角形引用了越界顶点，已跳过这些面`)
  }

  const rawNormals = record['normals']
  let normals: Float32Array | undefined
  if (Array.isArray(rawNormals) && rawNormals.length > 0) {
    if (rawNormals.length !== rawPositions.length) {
      context.warnings.push(`${description} 的法线数量与顶点不一致，已忽略法线`)
    } else {
      const candidate = new Float32Array(rawNormals.length)
      let valid = true
      for (let index = 0; index < rawNormals.length; index += 1) {
        const value = finiteNumber(rawNormals[index])
        if (value === undefined) {
          valid = false
          break
        }
        candidate[index] = value
      }
      if (valid) normals = candidate
      else context.warnings.push(`${description} 的法线不是有限数，已忽略法线`)
    }
  }

  const encoded = encodeMesh(positions, Uint32Array.from(indices), normals)
  const id = nextObjectId(context, 'mesh')
  context.objects.push(
    style === undefined
      ? { kind: 'mesh', id, layerId, ...encoded }
      : { kind: 'mesh', id, layerId, ...encoded, style },
  )
}

function recordSkip(context: MapContext, kind: string): void {
  context.skippedObserved.set(kind, (context.skippedObserved.get(kind) ?? 0) + 1)
}

/**
 * 曲线行（`kind` + 几何字段）→ `nurbs-curve`，返回新对象 id。
 *
 * 抽出来的原因：Extrusion 的 `profile` 与普通曲线行同构。普通 object 行与
 * extrusion 内嵌 profile 走**同一份**分类/校验逻辑，两个后端与 wasm 路径的
 * 曲线口径不会漂移。
 *
 * 失败（字段非法/类型不支持）返回 undefined 并写 warning，调用方决定是否继续
 * 创建引用它的曲面。
 */
function mapCurveRecord(
  context: MapContext,
  record: Record<string, unknown>,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): GeoObjectId | undefined {
  const kind = record['kind']
  switch (kind) {
    case 'line': {
      const start = scaledPoint(context, record['start'])
      const end = scaledPoint(context, record['end'])
      if (start === undefined || end === undefined) {
        context.warnings.push(`${description} 的直线端点不是有限数，已跳过`)
        return undefined
      }
      if (samePoint(start, end, context.tolerance)) {
        context.warnings.push(`${description} 的直线两端点重合，已跳过`)
        return undefined
      }
      const shape = lineCurveShape(start, end)
      return pushTypedCurve(
        context,
        shape === undefined
          ? undefined
          : withSourceDomain(shape, readSourceDomain(record), [0, 1]),
        layerId,
        style,
        description,
      )
    }
    case 'polyline': {
      const coordinates = scaledPoints(context, record['points'])
      if (coordinates === undefined) {
        context.warnings.push(`${description} 的折线顶点不是有限数，已跳过`)
        return undefined
      }
      return pushPolyline(
        context,
        coordinates,
        record['closed'] === true,
        layerId,
        style,
        description,
        readSourceDomain(record),
      )
    }
    case 'arc': {
      const start = scaledPoint(context, record['start'])
      const through = scaledPoint(context, record['through'])
      const end = scaledPoint(context, record['end'])
      if (start === undefined || through === undefined || end === undefined) {
        context.warnings.push(`${description} 的弧参数不是有限数，已跳过`)
        return undefined
      }
      return pushArc(context, start, through, end, layerId, style, description)
    }
    case 'circle': {
      const center = scaledPoint(context, record['center'])
      const normal = readTriple(record['normal'])
      const radius = finiteNumber(record['radius'])
      if (center === undefined || normal === undefined || radius === undefined) {
        context.warnings.push(`${description} 的圆参数不是有限数，已跳过`)
        return undefined
      }
      const metersRadius = radius * context.metersPerUnit
      return pushCircle(context, center, normal, metersRadius, layerId, style, description)
    }
    case 'ellipse': {
      // R3：sidecar 直接输出椭圆（center/normal/xAxis/长短轴/角度）。`xAxis` 是
      // 长轴方向，无歧义；`rotation` 只作为旧 sidecar 的兼容输入（相对
      // planeBasis(normal) 的转角）。
      const center = scaledPoint(context, record['center'])
      const normal = readTriple(record['normal'])
      const majorRadius = finiteNumber(record['majorRadius'])
      const minorRadius = finiteNumber(record['minorRadius'])
      const explicitAxis = readTriple(record['xAxis'])
      const rotation = finiteNumber(record['rotation']) ?? 0
      const startAngle = finiteNumber(record['startAngle']) ?? 0
      const endAngle = finiteNumber(record['endAngle']) ?? Math.PI * 2
      if (
        center === undefined || normal === undefined ||
        majorRadius === undefined || minorRadius === undefined
      ) {
        context.warnings.push(`${description} 的椭圆参数不是有限数，已跳过`)
        return undefined
      }
      let xAxis: Vec3
      if (explicitAxis !== undefined) {
        const length = Math.hypot(explicitAxis[0], explicitAxis[1], explicitAxis[2])
        if (!(length > 0)) {
          context.warnings.push(`${description} 的椭圆 xAxis 是零向量，已跳过`)
          return undefined
        }
        xAxis = [explicitAxis[0] / length, explicitAxis[1] / length, explicitAxis[2] / length]
      } else {
        const basis = planeBasis(normal)
        xAxis = [
          basis.u[0] * Math.cos(rotation) + basis.v[0] * Math.sin(rotation),
          basis.u[1] * Math.cos(rotation) + basis.v[1] * Math.sin(rotation),
          basis.u[2] * Math.cos(rotation) + basis.v[2] * Math.sin(rotation),
        ]
      }
      const shape = ellipseCurveShape(
        center,
        normal,
        xAxis,
        majorRadius * context.metersPerUnit,
        minorRadius * context.metersPerUnit,
        startAngle,
        endAngle,
      )
      return pushTypedCurve(context, shape, layerId, style, description)
    }
    case 'spline': {
      const coordinates = scaledPoints(context, record['points'])
      if (coordinates === undefined) {
        context.warnings.push(`${description} 的控制点不是有限数，已跳过`)
        return undefined
      }
      const id = pushSpline(
        context,
        coordinates,
        record['closed'] === true,
        layerId,
        style,
        description,
      )
      // 只有真的落成 spline 才计入“近似”告警：被跳过的曲线另有 warning。
      if (id !== undefined) context.splineApproximations += 1
      return id
    }
    default:
      context.warnings.push(`${description} 的曲线类型 ${String(kind)} 暂不支持，已跳过`)
      return undefined
  }
}

/**
 * 轮廓行是否闭合：circle 天然闭合；polyline/spline 看 sidecar 的 `closed`
 * 标志（sidecar 直接透传 Rhino 的 `IsClosed`）；line/arc 不是闭合轮廓。
 */
function profileIsClosed(profile: Record<string, unknown>): boolean {
  const kind = profile['kind']
  if (kind === 'circle' || kind === 'ellipse') return true
  if (kind === 'polyline' || kind === 'spline') return profile['closed'] === true
  return false
}

/**
 * sidecar 的 `extrusion` 行 → 轮廓曲线对象 + `extrude-surface`。
 *
 * 文档的 `extrude-surface` 只有“闭合轮廓 + 向量”两个几何输入：
 *  - 轮廓不闭合 → 整个 Extrusion 跳过（不先建一条孤立曲线再丢掉），聚合计入
 *    `openExtrusions`；
 *  - 轮廓闭合 → 先建 profile 曲线（与普通曲线同一套映射），再建曲面；
 *  - 封盖与内层洞没有文档语义 → 曲面照建，但分别计入 `cappedExtrusions`
 *    （“封盖未导入”）与 `holeExtrusions`（只导外层），结束时聚合告警。
 *
 * 向量与坐标一样来自 sidecar 的**文件单位**，这里乘 `metersPerUnit`。
 */
function mapExtrusion(
  context: MapContext,
  record: Record<string, unknown>,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): void {
  const profile = record['profile']
  if (!isRecord(profile) || typeof profile['kind'] !== 'string') {
    context.warnings.push(`${description} 的 extrusion 记录缺少 profile，已跳过`)
    return
  }
  if (!profileIsClosed(profile)) {
    context.openExtrusions += 1
    return
  }
  const vector = scaledPoint(context, record['vector'])
  if (vector === undefined || Math.hypot(vector[0], vector[1], vector[2]) <= context.tolerance) {
    context.warnings.push(`${description} 的拉伸向量为零或不是有限数，已跳过`)
    return
  }
  const profileId = mapCurveRecord(
    context,
    profile,
    layerId,
    undefined,
    `${description} 的轮廓曲线`,
  )
  if (profileId === undefined) return

  const id = nextObjectId(context, 'extrude-surface')
  const base = {
    kind: 'extrude-surface' as const,
    id,
    layerId,
    profile: profileId,
    vector,
  }
  context.objects.push(style === undefined ? base : { ...base, style })
  if (record['cappedTop'] === true || record['cappedBottom'] === true) {
    context.cappedExtrusions += 1
  }
  const profileCount = finiteNumber(record['profileCount'])
  if (profileCount !== undefined && profileCount > 1) context.holeExtrusions += 1
}

/**
 * OCCT 重建结果 → 文档 `polysurface`（P362）。
 *
 * 几何已在 OCCT sidecar 里按 `unitScale` 缩放到米，这里只做编码/组装：
 * - `brep = {codec, dataBase64}`（文档精确快照；native sidecar 落 OCCT BREP 文本，
 *   所以 codec 是 `occt-brep@1`，由 `NativeBrepImportResult.codec` 给出）；
 * - `topology.faces[i].triangleCount` 与 mesh 三角形前缀和自洽（客户端已校验）；
 * - `topology.edges` 的折线是米制世界坐标，`faceIndices` 指向 faces 下标。
 *
 * 超 8 MB 的 B-Rep 在转换层已跳过（文档硬上限），这里不重复判断。
 */
function pushPolySurface(
  context: MapContext,
  record: Record<string, unknown>,
  result: import('@building-in-one/bio-occt-native').NativeBrepImportResult,
): GeoObjectId {
  const id = nextObjectId(context, 'polysurface')
  const mesh = encodeMesh(result.mesh.positions, result.mesh.indices, result.mesh.normals)
  const edges = result.topology.edges.map((edge) => {
    const points: Vec3[] = []
    for (let index = 0; index + 2 < edge.points.length; index += 3) {
      points.push([
        edge.points[index] ?? 0,
        edge.points[index + 1] ?? 0,
        edge.points[index + 2] ?? 0,
      ])
    }
    return { points, faceIndices: Array.from(edge.faceIndices) }
  })
  const object: GeoObjectDef = {
    kind: 'polysurface',
    id,
    layerId: layerFor(context, record),
    sources: [],
    brep: {
      codec: result.codec,
      dataBase64: Buffer.from(result.bytes).toString('base64'),
    },
    topology: {
      solid: result.solid,
      faces: result.topology.faces.map((face) => ({
        area: face.area,
        triangleCount: face.triangleCount,
      })),
      edges,
    },
    mesh,
    area: result.area,
    bounds: result.bounds,
    valid: result.valid,
  }
  const style = readStyle(record)
  context.objects.push(style === undefined ? object : { ...object, style })
  return id
}

/**
 * 一条 object 记录 → 文档对象。
 *
 * 数据形状错误按**单个对象**处理（warning + 跳过），只有 sidecar 协议本身
 * 坏掉（不是 JSON 对象 / 未知记录类型）才抛错。
 */
function mapObjectCore(context: MapContext, record: Record<string, unknown>): void {
  const kindValue = record['kind']
  if (typeof kindValue !== 'string' || kindValue === '') {
    throw protocolError('object 记录缺少 kind')
  }
  const kind = kindValue
  const indexValue = finiteNumber(record['index'])
  const description = `第 ${
    indexValue !== undefined && Number.isInteger(indexValue) && indexValue > 0
      ? indexValue
      : context.objects.length + 1
  } 个对象`
  const layerId = layerFor(context, record)
  const style = readStyle(record)

  switch (kind) {
    case 'point': {
      const position = scaledPoint(context, record['point'])
      if (position === undefined) {
        context.warnings.push(`${description} 的点坐标不是有限数，已跳过`)
        return
      }
      const id = nextObjectId(context, 'point')
      context.objects.push(
        style === undefined
          ? { kind: 'point', id, layerId, point: position }
          : { kind: 'point', id, layerId, point: position, style },
      )
      return
    }
    case 'mesh': {
      importMesh(context, record, layerId, style, description)
      return
    }
    case 'extrusion': {
      mapExtrusion(context, record, layerId, style, description)
      return
    }
    case 'line':
    case 'polyline':
    case 'arc':
    case 'circle':
    case 'ellipse':
    case 'spline': {
      mapCurveRecord(context, record, layerId, style, description)
      return
    }
    case 'brep': {
      // M1-B2：默认把 `--breps-topology` 的完整拓扑直接落成文档 `brep` 对象，
      // 不调用 OCCT。只有显式 `brepFallback='occt'` 才走旧 P362 收集路径。
      if (context.brepMode === 'neutral') {
        const topology = record['topology']
        const hasTopology = topology !== undefined && topology !== null
        if (!hasTopology) {
          const faces = record['faces']
          if (!Array.isArray(faces) || faces.length === 0) {
            context.malformedBreps += 1
            return
          }
        }
        const converted = brepFromThreeDmRecord(record)
        if (!converted.ok) {
          context.brepTopologyFails += 1
          if (context.warnings.length < 20) {
            const first = converted.issues[0]
            context.warnings.push(
              `${description} 的 Brep 拓扑无法转换成中性结构：` +
                `${first === undefined ? '未知错误' : `${first.code} at ${first.path}: ${first.message}`}`,
            )
          }
          return
        }
        const bounds = brepBounds(converted.brep)
        if (bounds === undefined) {
          context.brepTopologyFails += 1
          context.warnings.push(`${description} 的 Brep 没有任何可定位顶点/控制点，已跳过`)
          return
        }
        const id = nextObjectId(context, 'brep')
        const object: GeoBrepDef = {
          kind: 'brep',
          id,
          layerId,
          brep: converted.brep,
          bounds,
          topologyComplete: converted.topologyComplete,
        }
        context.objects.push(style === undefined ? object : { ...object, style })
        if (converted.topologyComplete) {
          context.brepTopologyCount += 1
          // 近似输出体积：只量真正落进文档的 topology 表（不含 faces 副本）。
          context.brepJsonBytes += Buffer.byteLength(JSON.stringify(topology), 'utf8')
        } else {
          // 旧 sidecar（没有 --breps-topology）：faces-only 仍按中性 Brep 导入，
          // 只是 edges/vertices/shells 为空、topologyComplete=false。不丢几何、
          // 也不偷偷回退 OCCT。
          context.brepFacesOnly += 1
        }
        for (const warning of converted.warnings) {
          if (context.warnings.length < 20) context.warnings.push(`${description}：${warning}`)
        }
        return
      }
      if (context.brepMode === 'occt') {
        const faces = record['faces']
        if (!Array.isArray(faces) || faces.length === 0) {
          context.malformedBreps += 1
          return
        }
        context.brepRecords.push({
          record,
          index:
            indexValue !== undefined && Number.isInteger(indexValue) && indexValue > 0
              ? indexValue
              : context.brepRecords.length + 1,
          faceCount: faces.length,
        })
        return
      }
      // 关闭：sidecar 正常不会输出 Brep 行（没传 --breps），防御性跳过。
      recordSkip(context, kind)
      return
    }
    default:
      // 未知 kind：统计后跳过，不让一条坏记录中断整份文件。
      recordSkip(context, kind)
  }
}

/** 相似变换分解容差：相对量，避免大坐标/大缩放下的浮点噪声误判。 */
const XFORM_EPSILON = 1e-6

function normalizeAngle(value: number): number {
  const twoPi = Math.PI * 2
  let angle = value % twoPi
  if (angle > Math.PI) angle -= twoPi
  if (angle <= -Math.PI) angle += twoPi
  return angle
}

/**
 * 3dm 4×4（行优先）→ 文档 `{insert, rotation?, scale?}`。
 *
 * 与 `bio-3dm` wasm 路径同一口径：文档只能表达“绕世界 Z 旋转 + 三轴缩放 +
 * 平移”，剪切/绕 X/Y 轴旋转/镜像一律返回 undefined（调用方告警跳过），
 * 不在这里做近似。
 */
function decomposeInstanceTransform(
  matrix: readonly number[],
  metersPerUnit: number,
): { insert: Vec3; rotation?: number; scale?: Vec3 } | undefined {
  if (matrix.length !== 16) return undefined
  if (!matrix.every((value) => typeof value === 'number' && Number.isFinite(value))) {
    return undefined
  }
  const m00 = matrix[0] as number
  const m01 = matrix[1] as number
  const m02 = matrix[2] as number
  const m03 = matrix[3] as number
  const m10 = matrix[4] as number
  const m11 = matrix[5] as number
  const m12 = matrix[6] as number
  const m13 = matrix[7] as number
  const m20 = matrix[8] as number
  const m21 = matrix[9] as number
  const m22 = matrix[10] as number
  const m23 = matrix[11] as number
  const m30 = matrix[12] as number
  const m31 = matrix[13] as number
  const m32 = matrix[14] as number
  const m33 = matrix[15] as number
  const maxEntry = Math.max(...matrix.map((value) => Math.abs(value)))
  const tolerance = Math.max(1, maxEntry) * XFORM_EPSILON
  const nearZero = (value: number): boolean => Math.abs(value) <= tolerance
  if (!nearZero(m30) || !nearZero(m31) || !nearZero(m32) || Math.abs(m33 - 1) > tolerance) {
    return undefined
  }
  if (!nearZero(m02) || !nearZero(m12) || !nearZero(m20) || !nearZero(m21)) {
    return undefined
  }
  const sx = Math.hypot(m00, m10)
  const sy = Math.hypot(m01, m11)
  const sz = m22
  if (!(sx > XFORM_EPSILON) || !(sy > XFORM_EPSILON) || !(sz > XFORM_EPSILON)) {
    return undefined
  }
  const rotationFromX = Math.atan2(m10, m00)
  const rotationFromY = Math.atan2(-m01, m11)
  if (Math.abs(normalizeAngle(rotationFromX - rotationFromY)) > XFORM_EPSILON) {
    return undefined
  }
  const cos = Math.cos(rotationFromX)
  const sin = Math.sin(rotationFromX)
  const expected = [sx * cos, -sy * sin, 0, sx * sin, sy * cos, 0, 0, 0, sz] as const
  const actual = [m00, m01, m02, m10, m11, m12, m20, m21, m22] as const
  for (let index = 0; index < expected.length; index += 1) {
    if (Math.abs((expected[index] ?? 0) - (actual[index] ?? 0)) > tolerance) return undefined
  }
  const result: { insert: Vec3; rotation?: number; scale?: Vec3 } = {
    insert: [m03 * metersPerUnit, m13 * metersPerUnit, m23 * metersPerUnit],
  }
  const rotation = normalizeAngle(rotationFromX)
  if (Math.abs(rotation) > 1e-12) result.rotation = rotation
  if (Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9 || Math.abs(sz - 1) > 1e-9) {
    result.scale = [sx, sy, sz]
  }
  return result
}

/**
 * 一条 instance-reference 记录 → block-instance（顶层或块定义内部）。
 *
 * 目标定义没导入成功时告警跳过，绝不留下悬空 definitionId。
 */
function mapInstanceReference(
  context: MapContext,
  record: Record<string, unknown>,
  description: string,
): void {
  const guid = typeof record['definitionId'] === 'string' ? record['definitionId'] : ''
  if (guid === '') {
    context.warnings.push(`${description} 的 instance-reference 缺少 definitionId，已跳过`)
    return
  }
  const definitionId = context.definitionIdByGuid.get(guid)
  if (definitionId === undefined || context.failedDefinitionIds.has(definitionId)) {
    context.warnings.push(
      `${description} 引用的块定义 ${guid} 没有成功导入（或含不可导入几何），已跳过该实例`,
    )
    return
  }
  const order = record['transformOrder']
  if (order !== undefined && order !== 'row-major') {
    context.warnings.push(
      `${description} 的变换矩阵口径是 ${String(order)}，本包只支持 row-major，已跳过`,
    )
    return
  }
  const rawTransform = record['transform']
  if (!Array.isArray(rawTransform)) {
    context.warnings.push(`${description} 的 instance-reference 缺少 16 元变换矩阵，已跳过`)
    return
  }
  const transform = decomposeInstanceTransform(
    rawTransform.filter((value): value is number => typeof value === 'number'),
    context.metersPerUnit,
  )
  if (transform === undefined) {
    context.warnings.push(
      `${description} 的变换不是“平移 + 绕 Z 旋转 + 三轴缩放”（可能是剪切/绕任意轴旋转/镜像），` +
        'BiO 文档无法精确表达，已跳过该实例',
    )
    return
  }
  const id = nextObjectId(context, 'block-instance')
  const base: GeoBlockInstanceDef = {
    kind: 'block-instance',
    id,
    layerId: layerFor(context, record),
    definitionId,
    insert: transform.insert,
  }
  if (transform.rotation !== undefined) base.rotation = transform.rotation
  if (transform.scale !== undefined) base.scale = transform.scale
  const style = readStyle(record)
  const object = style === undefined ? base : { ...base, style }
  const meta = readObjectMeta(record, context)
  context.objects.push(meta === undefined ? object : { ...object, ...meta })
  const guidId = record['id']
  if (context.topLevel && typeof guidId === 'string' && guidId !== '') {
    context.objectIdByGuid.set(guidId, id)
  }
  context.blockInstancesImported += 1
}

/**
 * 一条 object 记录 → 文档对象；在外面统一挂用户字符串/用户数据。
 *
 * 不在每个 push 点重复 `readObjectMeta`：对象构造分支有十几条（点/曲线/网格/
 * 拉伸/...），靠一层包装才能保证“新 kind 不会忘记带元数据”。
 */
function mapObject(context: MapContext, record: Record<string, unknown>): void {
  const kind = record['kind']
  const indexValue = finiteNumber(record['index'])
  const description = `第 ${
    indexValue !== undefined && Number.isInteger(indexValue) && indexValue > 0
      ? indexValue
      : context.objects.length + 1
  } 个对象`
  if (kind === 'instance-reference') {
    if (context.topLevel) {
      // 顶层实例延后到块定义映射完整后（sidecar 正常先发块定义，但 Python/
      // 手工流不保证顺序；延后处理对两种顺序都正确）。
      context.pendingInstances.push({ record, description })
      return
    }
    mapInstanceReference(context, record, description)
    return
  }
  const before = context.objects.length
  mapObjectCore(context, record)
  if (context.objects.length <= before) return
  const meta = readObjectMeta(record, context)
  if (meta !== undefined) {
    const last = context.objects.length - 1
    const object = context.objects[last]
    if (object !== undefined) context.objects[last] = { ...object, ...meta }
  }
  if (context.topLevel) {
    const id = record['id']
    const last = context.objects[context.objects.length - 1]
    if (typeof id === 'string' && id !== '' && last !== undefined) {
      context.objectIdByGuid.set(id, last.id)
    }
  }
}

/** 块/组名称清洗：1..64、无控制字符、不区分大小写唯一（与 bio-geo 校验同口径）。 */
function sanitizeLibraryName(
  rawName: string,
  index: number,
  used: Set<string>,
  label: string,
  warnings: string[],
): string {
  let name = rawName.replace(/\p{Cc}/gu, ' ').trim()
  if (name.length === 0) {
    name = `${label} ${index + 1}`
    warnings.push(`${label} ${index + 1} 名称为空，已改用「${name}」`)
  }
  if (name.length > 64) {
    name = name.slice(0, 64)
    warnings.push(`${label} ${index + 1} 名称超过 64 字符，已截断为「${name}」`)
  }
  let candidate = name
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    const tail = ` (${suffix})`
    candidate = `${name.slice(0, 64 - tail.length)}${tail}`
    suffix += 1
  }
  if (candidate !== rawName) {
    warnings.push(`${label} ${index + 1} 名称「${rawName}」已改为「${candidate}」（不能为空/重复/超长）`)
  }
  used.add(candidate.toLowerCase())
  return candidate
}

/**
 * 块定义导入（流结束后统一做）。
 *
 * 两遍：先给**所有**定义分配 `blk-N`（嵌套实例可能引用后面的定义），再逐个
 * 导入定义内几何。失败定义与引用失败定义的外层定义一起剔除，绝不留下悬空的
 * `definitionId`——这与 wasm 路径的 `importBlocks` 同一口径。
 */
function importBlocks(context: MapContext): void {
  interface Entry {
    readonly record: Native3dmBlockDefinitionRecord
    readonly guid: string
    readonly definitionId: GeoObjectId
  }
  const entries: Entry[] = []
  const seenGuids = new Set<string>()
  for (const record of context.blockRecords) {
    const guid = typeof record.id === 'string' ? record.id : ''
    if (guid === '') {
      context.warnings.push('一个 3dm 块定义没有 guid，已跳过')
      continue
    }
    if (seenGuids.has(guid)) continue
    seenGuids.add(guid)
    const definitionId = nextObjectId(context, 'block-definition')
    context.definitionIdByGuid.set(guid, definitionId)
    entries.push({ record, guid, definitionId })
  }

  const usedNames = new Set<string>()
  const imported: { entry: Entry; definition: GeoBlockDefinitionDef }[] = []
  for (const entry of entries) {
    const child: MapContext = {
      warnings: context.warnings,
      metersPerUnit: context.metersPerUnit,
      tolerance: context.tolerance,
      layers: context.layers,
      counters: {
        point: 0,
        curve: 0,
        surface: 0,
        mesh: 0,
        annotation: 0,
        block: 0,
        layer: context.counters.layer,
      },
      objects: [],
      missingLayerObjects: 0,
      skippedObserved: new Map(),
      splineApproximations: 0,
      openExtrusions: 0,
      cappedExtrusions: 0,
      holeExtrusions: 0,
      brepMode: context.brepMode,
      brepRecords: [],
      malformedBreps: 0,
      brepTopologyCount: 0,
      brepFacesOnly: 0,
      brepTopologyFails: 0,
      brepJsonBytes: 0,
      blockRecords: context.blockRecords,
      groupRecords: context.groupRecords,
      definitionIdByGuid: context.definitionIdByGuid,
      failedDefinitionIds: context.failedDefinitionIds,
      definitions: context.definitions,
      objectIdByGuid: context.objectIdByGuid,
      pendingInstances: context.pendingInstances,
      groups: context.groups,
      topLevel: false,
      blocksImported: 0,
      blockInstancesImported: 0,
      groupsImported: 0,
      userStringsImported: 0,
      userDataOpaque: 0,
    }
    const rawName = typeof entry.record.name === 'string' ? entry.record.name : ''
    const description =
      typeof entry.record.description === 'string' && entry.record.description !== ''
        ? entry.record.description
        : undefined
    const name = sanitizeLibraryName(
      rawName,
      imported.length,
      usedNames,
      '块定义',
      context.warnings,
    )
    const objects = Array.isArray(entry.record.objects) ? entry.record.objects : []
    for (const raw of objects) {
      if (!isRecord(raw)) {
        context.warnings.push(`块定义「${name}」里有非对象记录，已跳过`)
        continue
      }
      mapObject(child, raw)
    }
    // 计数/统计从子上下文并回父上下文（child 的用户字符串/用户数据是本定义内的）。
    context.userStringsImported += child.userStringsImported
    context.userDataOpaque += child.userDataOpaque
    if (child.objects.length === 0) {
      context.failedDefinitionIds.add(entry.definitionId)
      context.warnings.push(
        `块定义「${name}」（${entry.guid}）没有可导入的局部几何，已跳过；引用它的实例也不会导入`,
      )
      continue
    }
    const firstLayer = child.objects[0]?.layerId
    const definition: GeoBlockDefinitionDef = {
      kind: 'block-definition',
      id: entry.definitionId,
      layerId: firstLayer ?? context.layers.defaultLayerId,
      name,
      objects: child.objects,
    }
    if (description !== undefined) definition.description = description
    const definitionUserStrings = readUserStrings(entry.record.userStrings)
    if (definitionUserStrings !== undefined) {
      definition.userStrings = definitionUserStrings
      context.userStringsImported += Object.keys(definitionUserStrings).length
    }
    imported.push({ entry, definition })
  }

  // 传播失败：外层定义里有引用失败定义的嵌套实例 → 外层也失败（迭代到稳定）。
  let changed = true
  while (changed) {
    changed = false
    for (const item of imported) {
      if (context.failedDefinitionIds.has(item.definition.id)) continue
      let bad = false
      for (const inner of item.definition.objects) {
        if (inner.kind !== 'block-instance') continue
        if (context.failedDefinitionIds.has(inner.definitionId)) bad = true
      }
      if (bad) {
        context.failedDefinitionIds.add(item.definition.id)
        context.warnings.push(
          `块定义「${item.definition.name}」引用了未成功导入的嵌套定义，已跳过该外层定义`,
        )
        changed = true
      }
    }
  }
  for (const item of imported) {
    if (context.failedDefinitionIds.has(item.definition.id)) continue
    context.definitions.push(item.definition)
  }
  context.blocksImported = context.definitions.length
}

/** 组导入：成员按 3dm 对象 guid 映射；映射不到的成员逐条丢弃并聚合告警。 */
function importGroups(context: MapContext): void {
  const usedNames = new Set<string>()
  let dropped = 0
  for (let index = 0; index < context.groupRecords.length; index += 1) {
    const record = context.groupRecords[index]
    if (record === undefined) continue
    const rawName = typeof record.name === 'string' ? record.name : ''
    const name = sanitizeLibraryName(rawName, index, usedNames, '组', context.warnings)
    const objectIds: GeoObjectId[] = []
    const seen = new Set<GeoObjectId>()
    const memberIds = Array.isArray(record.memberIds) ? record.memberIds : []
    for (const memberId of memberIds) {
      if (typeof memberId !== 'string' || memberId === '') continue
      const objectId = context.objectIdByGuid.get(memberId)
      if (objectId === undefined) {
        dropped += 1
        continue
      }
      if (seen.has(objectId)) continue
      seen.add(objectId)
      objectIds.push(objectId)
    }
    context.groups.push({ id: `grp-${index + 1}`, name, objectIds })
  }
  if (dropped > 0) {
    context.warnings.push(
      `组里有 ${dropped} 个成员在 3dm 对象表中没有成功导入（不支持的类型或已跳过），已从组中移除`,
    )
  }
  context.groupsImported = context.groups.length
}

function createContext(header: ParsedHeader, brepMode: 'neutral' | 'occt' | 'off'): MapContext {

  const warnings: string[] = []
  const metersPerUnit = header.metersPerUnit
  if (metersPerUnit === null || !(metersPerUnit > 0)) {
    warnings.push('无法识别 3dm 模型单位，按米处理（坐标未换算）')
  } else if (metersPerUnit !== 1) {
    warnings.push(
      `3dm 模型单位为 ${header.units}，已把坐标换算为米（ArchDocument 只支持 m）`,
    )
  }
  const layers = importLayers(header.layers, warnings)
  return {
    warnings,
    metersPerUnit: metersPerUnit !== null && metersPerUnit > 0 ? metersPerUnit : 1,
    tolerance: DEFAULT_TOLERANCE,
    layers,
    counters: {
      point: 0,
      curve: 0,
      surface: 0,
      mesh: 0,
      annotation: 0,
      block: 0,
      layer: layers.layers.length,
    },
    objects: [],
    missingLayerObjects: 0,
    skippedObserved: new Map(),
    splineApproximations: 0,
    openExtrusions: 0,
    cappedExtrusions: 0,
    holeExtrusions: 0,
    brepMode,
    brepRecords: [],
    malformedBreps: 0,
    brepTopologyCount: 0,
    brepFacesOnly: 0,
    brepTopologyFails: 0,
    brepJsonBytes: 0,
    blockRecords: [],
    groupRecords: [],
    definitionIdByGuid: new Map(),
    failedDefinitionIds: new Set(),
    definitions: [],
    objectIdByGuid: new Map(),
    pendingInstances: [],
    groups: [],
    topLevel: true,
    blocksImported: 0,
    blockInstancesImported: 0,
    groupsImported: 0,
    userStringsImported: 0,
    userDataOpaque: 0,
  }
}

function parseHeader(value: Record<string, unknown>): ParsedHeader {
  const protocol = finiteNumber(value['protocol'])
  if (protocol !== undefined && protocol > BIO_3DM_NATIVE_PROTOCOL_VERSION) {
    throw protocolError(
      `sidecar 协议版本 ${protocol} 高于本包支持的 ${BIO_3DM_NATIVE_PROTOCOL_VERSION}；请升级 @building-in-one/bio-3dm-native`,
    )
  }
  const units = typeof value['units'] === 'string' && value['units'] !== '' ? value['units'] : 'unknown'
  const rawMetersPerUnit = value['metersPerUnit']
  const metersPerUnit =
    typeof rawMetersPerUnit === 'number' && Number.isFinite(rawMetersPerUnit) && rawMetersPerUnit > 0
      ? rawMetersPerUnit
      : null
  const rawObjectCount = finiteNumber(value['objectCount'])
  const objectCount =
    rawObjectCount !== undefined && Number.isInteger(rawObjectCount) && rawObjectCount >= 0
      ? rawObjectCount
      : 0
  const rawLayers = value['layers']
  const layers: Native3dmLayerRecord[] = []
  if (Array.isArray(rawLayers)) {
    for (const item of rawLayers) {
      if (!isRecord(item)) continue
      const layerUserStrings = readUserStrings(item['userStrings'])
      layers.push({
        ...(typeof item['id'] === 'string' ? { id: item['id'] } : {}),
        ...(typeof item['name'] === 'string' ? { name: item['name'] } : {}),
        ...(typeof item['fullPath'] === 'string' ? { fullPath: item['fullPath'] } : {}),
        ...(typeof item['parentId'] === 'string' ? { parentId: item['parentId'] } : {}),
        ...(typeof item['color'] === 'string' ? { color: item['color'] } : {}),
        ...(typeof item['visible'] === 'boolean' ? { visible: item['visible'] } : {}),
        ...(typeof item['locked'] === 'boolean' ? { locked: item['locked'] } : {}),
        ...(layerUserStrings !== undefined ? { userStrings: layerUserStrings } : {}),
      })
    }
  }
  return {
    units,
    metersPerUnit,
    objectCount,
    layers,
    userStrings: readUserStrings(value['userStrings']) ?? {},
    userData: Array.isArray(value['userData'])
      ? value['userData'].filter((item): item is Native3dmUserDataRecord => isRecord(item) && typeof item['pluginId'] === 'string')
      : [],
  }
}

function parseDoneStats(value: Record<string, unknown>): Native3dmDoneStats {
  const skippedByKind: Record<string, number> = {}
  const rawSkipped = value['skippedByKind']
  if (isRecord(rawSkipped)) {
    for (const [kind, count] of Object.entries(rawSkipped)) {
      const number = finiteNumber(count)
      if (number !== undefined && Number.isInteger(number) && number > 0) {
        skippedByKind[kind] = number
      }
    }
  }
  const readFinite = (key: string): number | undefined => {
    const number = finiteNumber(value[key])
    return number !== undefined && number >= 0 ? number : undefined
  }
  const elapsedMs = readFinite('elapsedMs')
  const failedObjects = readFinite('failedObjects')
  const layerCount = readFinite('layerCount')
  const maxRssBytes = readFinite('maxRssBytes')
  const importedObjects = readFinite('importedObjects')
  const objectCount = readFinite('objectCount')
  // P362：--breps 的转换计数（旧 sidecar 没有，按 undefined 处理）。
  const brepsEmitted = readFinite('brepsEmitted')
  const brepsFaces = readFinite('brepsFaces')
  const brepsLimited = readFinite('brepsLimited')
  const brepsFailed = readFinite('brepsFailed')
  const blockDefinitions = readFinite('blockDefinitions')
  const blockInstances = readFinite('blockInstances')
  const groups = readFinite('groups')
  const userStrings = readFinite('userStrings')
  const userDataOpaque = readFinite('userDataOpaque')
  const userDataUnsupported = readFinite('userDataUnsupported')
  const blockDefinitionsFailed = readFinite('blockDefinitionsFailed')
  return {
    ...(objectCount !== undefined ? { objectCount } : {}),
    ...(importedObjects !== undefined ? { importedObjects } : {}),
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    ...(Object.keys(skippedByKind).length > 0 ? { skippedByKind } : {}),
    ...(failedObjects !== undefined ? { failedObjects } : {}),
    ...(layerCount !== undefined ? { layerCount } : {}),
    ...(typeof value['unitSystem'] === 'string' ? { unitSystem: value['unitSystem'] } : {}),
    ...(maxRssBytes !== undefined ? { maxRssBytes } : {}),
    ...(brepsEmitted !== undefined ? { brepsEmitted } : {}),
    ...(brepsFaces !== undefined ? { brepsFaces } : {}),
    ...(brepsLimited !== undefined ? { brepsLimited } : {}),
    ...(brepsFailed !== undefined ? { brepsFailed } : {}),
    ...(blockDefinitions !== undefined ? { blockDefinitions } : {}),
    ...(blockInstances !== undefined ? { blockInstances } : {}),
    ...(groups !== undefined ? { groups } : {}),
    ...(userStrings !== undefined ? { userStrings } : {}),
    ...(userDataOpaque !== undefined ? { userDataOpaque } : {}),
    ...(userDataUnsupported !== undefined ? { userDataUnsupported } : {}),
    ...(blockDefinitionsFailed !== undefined ? { blockDefinitionsFailed } : {}),
  }
}

/** 合并 sidecar 汇总与解析器观察到的跳过计数；取 max 防止同一种被算两遍。 */
function mergeSkipped(
  observed: ReadonlyMap<string, number>,
  summarized: Readonly<Record<string, number>> | undefined,
): Record<string, number> {
  const merged: Record<string, number> = {}
  for (const [kind, count] of observed) merged[kind] = count
  if (summarized !== undefined) {
    for (const [kind, count] of Object.entries(summarized)) {
      merged[kind] = Math.max(merged[kind] ?? 0, count)
    }
  }
  return merged
}

/** 把聚合后的跳过计数翻译成可读 warning。 */
function pushSkippedWarnings(
  warnings: string[],
  skipped: Readonly<Record<string, number>>,
  blocksImported: number,
): void {
  const blockKinds = new Set(['InstanceReference', 'InstanceDefinitionObject'])
  let blockCount = 0
  for (const kind of Object.keys(skipped).sort()) {
    const count = skipped[kind] ?? 0
    if (!(count > 0)) continue
    if (kind === 'Brep') {
      // Brep 的告警在 import3dmFromPath 里按"OCCT 是否可用/预算"单独写，
      // 避免把"已转换 N 个、其余超预算"说成"能力不支持"。
      continue
    } else if (kind === 'Extrusion') {
      // 新 sidecar 会逐行输出 extrusion（Node 侧落成 extrude-surface）；这里
      // 只兜住旧 sidecar 或轮廓/向量确实读不出的对象，不再说“没有三角化”。
      warnings.push(
        `3dm 中有 ${count} 个 Extrusion（挤出曲面）对象：sidecar 无法读出可用的轮廓/拉伸向量，已跳过`,
      )
    } else if (blockKinds.has(kind)) {
      blockCount += count
    } else {
      warnings.push(`3dm 中有 ${count} 个 ${kind} 对象暂不支持导入，已跳过`)
    }
  }
  if (blockCount > 0 && blocksImported === 0) {
    // 块定义已导入时这些内部对象本来就不该进顶层 objects；只有“没导入到任何
    // 定义”时才说明确实丢了块（旧 sidecar、--no-blocks 或全定义失败）。
    warnings.push(
      `3dm 中有 ${blockCount} 个块定义/块实例内部对象没有被导入：` +
        '本次没有可用的块定义输出（旧 sidecar、关闭了 --blocks，或定义内没有可导入几何）',
    )
  }
}

/**
 * 按文件路径导入 3dm。
 *
 * 流程：校验路径 → 定位解释器（显式 > 环境变量 > 开发 venv > PATH）→
 * spawn sidecar → 逐行解析并映射 → 校验文档。任何一步失败都不返回半成品文档。
 */
export async function import3dmFromPath(
  path: string,
  options: Import3dmFromPathOptions = {},
): Promise<Import3dmNativeResult> {
  const started = Date.now()
  if (typeof path !== 'string' || path.trim() === '') {
    throw new Bio3dmNativeError('bio-3dm-native-invalid-path', '3dm 路径不能为空')
  }
  const filePath = resolvePath(path)
  let fileStat
  try {
    fileStat = await statFile(filePath)
  } catch (error) {
    throw new Bio3dmNativeError(
      'bio-3dm-native-invalid-path',
      `无法读取 3dm 文件：${filePath}（${messageOf(error)}）`,
      { filePath },
    )
  }
  if (!fileStat.isFile()) {
    throw new Bio3dmNativeError('bio-3dm-native-invalid-path', `不是普通文件：${filePath}`, {
      filePath,
    })
  }
  if (fileStat.size === 0) {
    throw new Bio3dmNativeError('bio-3dm-native-invalid-path', `3dm 文件为空：${filePath}`, {
      filePath,
    })
  }

  const sidecarPath = options.sidecarPath ?? defaultSidecarPath()
  const requestedBackend = options.backend ?? 'auto'
  const explicitBinary = options.binaryPath?.trim()
  if (options.binaryPath !== undefined && explicitBinary === '') {
    throw new Bio3dmNativeError(
      'bio-3dm-native-unavailable',
      'binaryPath 不能为空；要自动发现请删掉该选项，要显式配置请指向 3dm-sidecar。',
    )
  }
  if (requestedBackend === 'auto' && options.binaryPath !== undefined) {
    throw new Bio3dmNativeError(
      'bio-3dm-native-unavailable',
      'binaryPath 与 backend="auto" 不能同时给出：显式二进制表示“只用它”，请改 backend="native"。',
    )
  }
  if (requestedBackend === 'python' && options.binaryPath !== undefined) {
    throw new Bio3dmNativeError(
      'bio-3dm-native-unavailable',
      'binaryPath 与 backend="python" 不能同时给出：请删掉其中一个。',
    )
  }

  // 显式 sidecarPath 默认表示“调用方在配置 Python 回退”（单测的假脚本、部署
  // 自定义脚本），这是包发布以来的旧语义；只有显式写了 backend='auto'（或
  // 'native'）时才在它之上再尝试 C++ 二进制。HTTP 路由只传 pythonPath，
  // 因此仍会优先走二进制。
  const explicitBackend = options.backend !== undefined
  const tryBinary =
    explicitBinary !== undefined ||
    requestedBackend === 'native' ||
    (requestedBackend === 'auto' && (options.sidecarPath === undefined || explicitBackend))

  let binaryPath: string | undefined
  let fallbackReason: string | undefined
  if (tryBinary) {
    if (explicitBinary !== undefined) {
      binaryPath = resolvePath(explicitBinary)
    } else {
      const resolution = resolveNative3dmBinary({ ...options.binaryDiscovery })
      if (resolution.ok && resolution.binPath !== undefined) {
        binaryPath = resolution.binPath
      } else if (requestedBackend === 'native') {
        // 验收入口：配置成“只用二进制”时绝不回退，否则测到的可能是 Python。
        throw new Bio3dmNativeError(
          'bio-3dm-native-unavailable',
          resolution.reason ?? '找不到可用的 3dm-sidecar 二进制',
        )
      } else {
        fallbackReason = resolution.reason ?? '找不到可用的 3dm-sidecar 二进制'
      }
    }
  }
  const backend: Native3dmBackend = binaryPath === undefined ? 'python' : 'native-cpp'

  let pythonPath = options.pythonPath
  if (backend === 'python' && pythonPath === undefined) {
    // 没有显式解释器时先探测；这样“没装 rhino3dm”会得到 503 可读原因，
    // 而不是一个伪装成“坏文件”的非零退出码。
    const availability = await probeNative3dm({ sidecarPath })
    if (!availability.available || availability.pythonPath === undefined) {
      throw new Bio3dmNativeError(
        'bio-3dm-native-unavailable',
        availability.reason ?? 'Python + rhino3dm 不可用',
      )
    }
    pythonPath = availability.pythonPath
  }

  /*
   * M1-B2：Brep 导入默认走中性拓扑（`--breps-topology` → 文档 `brep`），
   * **不调用 OCCT**。`brepFallback='occt'` 才走 P362 的旧路径（OCCT 重建
   * polysurface），用于显式回退与差分；Python 后端没有 Brep 行，直接 off。
   */
  const requestedBreps = options.breps !== false
  const fallback = options.brepFallback ?? 'none'
  const brepMode: 'neutral' | 'occt' | 'off' =
    backend !== 'native-cpp' || !requestedBreps
      ? 'off'
      : fallback === 'occt'
        ? 'occt'
        : 'neutral'
  const neutralMaxBreps = resolveNeutralMaxBreps(options.maxBreps)
  const brepConfig: BrepImportConfig =
    brepMode === 'occt'
      ? resolveBrepImportConfig({
          ...(options.breps !== undefined ? { enabled: options.breps } : {}),
          ...(options.brepImporter !== undefined ? { importer: options.brepImporter } : {}),
          ...(options.occtBinPath !== undefined ? { occtBinPath: options.occtBinPath } : {}),
          ...(options.maxBreps !== undefined ? { maxBreps: options.maxBreps } : {}),
          ...(options.brepBudgetMs !== undefined ? { budgetMs: options.brepBudgetMs } : {}),
          ...(options.brepMaxRssBytes !== undefined
            ? { maxRssBytes: options.brepMaxRssBytes }
            : {}),
        })
      : {
          enabled: false,
          reason:
            brepMode === 'neutral'
              ? 'Brep 走中性拓扑，不需要 OCCT'
              : backend !== 'native-cpp'
                ? '3dm sidecar 回退到 Python rhino3dm，Python 后端不输出 Brep'
                : '调用方关闭了 Brep 导入',
          importer: null,
          owned: false,
          maxBreps: neutralMaxBreps,
          budgetMs: 0,
          maxRssBytes: 0,
          timeoutMs: 0,
        }
  const brepArgs: readonly string[] =
    brepMode === 'neutral'
      ? neutralMaxBreps > 0
        ? ['--breps', '--breps-topology', '--breps-limit', String(neutralMaxBreps)]
        : ['--breps', '--breps-topology']
      : brepMode === 'occt' && brepConfig.enabled
        ? ['--breps', '--breps-limit', String(brepConfig.maxBreps)]
        : []
  /*
   * R5：块/组/用户数据开关默认全开；关闭时显式传 `--no-*`（C++ sidecar 默认
   * 开）。只对 C++ 后端传——Python 回退不认这些参数，也没有实现块导入。
   */
  const r5Args: string[] = []
  if (backend === 'native-cpp') {
    if (options.blocks === false) r5Args.push('--no-blocks')
    if (options.groups === false) r5Args.push('--no-groups')
    if (options.userData === false) r5Args.push('--no-user-data')
  }
  const sidecarArgs = [...brepArgs, ...r5Args]

  let header: ParsedHeader | undefined
  let context: MapContext | undefined
  let doneWarnings: readonly string[] = []
  let doneStats: Native3dmDoneStats = {}
  let sawDone = false
  let objectRecords = 0

  const onRecord = (value: unknown): void => {
    if (!isRecord(value)) throw protocolError('sidecar 每一行必须是 JSON 对象')
    if (sawDone) throw protocolError('done 之后不应再有记录')
    const type = value['type']
    if (type === 'header') {
      if (header !== undefined) throw protocolError('header 只能出现一次')
      header = parseHeader(value)
      context = createContext(header, brepMode)
      return
    }
    if (type === 'object') {
      if (context === undefined) throw protocolError('首行必须是 header，object 不能先出现')
      objectRecords += 1
      mapObject(context, value)
      if (options.onProgress !== undefined && objectRecords % PROGRESS_INTERVAL === 0) {
        options.onProgress({ objects: objectRecords, elapsedMs: Date.now() - started })
      }
      return
    }
    if (type === 'block-definition') {
      if (context === undefined) throw protocolError('block-definition 不能先于 header')
      // 定义内几何在流结束后统一导入（嵌套定义可能排在后面）。
      context.blockRecords.push(value as unknown as Native3dmBlockDefinitionRecord)
      return
    }
    if (type === 'group') {
      if (context === undefined) throw protocolError('group 不能先于 header')
      // 组成员要等 object id 映射完才能落成文档 id。
      context.groupRecords.push(value as unknown as Native3dmGroupRecord)
      return
    }
    if (type === 'done') {
      if (context === undefined) throw protocolError('done 之前没有 header')
      sawDone = true
      const warningsValue = value['warnings']
      doneWarnings = Array.isArray(warningsValue)
        ? warningsValue.filter((item): item is string => typeof item === 'string')
        : []
      const statsValue = value['stats']
      doneStats = isRecord(statsValue) ? parseDoneStats(statsValue) : {}
      return
    }
    if (type === 'error') {
      const message =
        typeof value['message'] === 'string' && value['message'].trim() !== ''
          ? value['message']
          : 'sidecar 报告了一个没有 message 的错误'
      const sidecarCode = typeof value['code'] === 'string' ? value['code'] : ''
      throw new Bio3dmNativeError('bio-3dm-native-sidecar-error', message, {
        sidecarCode,
      })
    }
    throw protocolError(`未知记录类型：${String(type)}`)
  }

  const outcome =
    binaryPath !== undefined
      ? await runNative3dmSidecar({
          binPath: binaryPath,
          filePath,
          ...(sidecarArgs.length > 0 ? { args: sidecarArgs } : {}),
          timeoutMs: options.timeoutMs ?? DEFAULT_SIDECAR_TIMEOUT_MS,
          ...(options.env !== undefined ? { env: options.env } : {}),
          onRecord,
        })
      : await runSidecar({
          filePath,
          // backend='python' 分支在上面保证了 pythonPath 已解析。
          pythonPath: pythonPath as string,
          sidecarPath,
          timeoutMs: options.timeoutMs ?? DEFAULT_SIDECAR_TIMEOUT_MS,
          ...(options.env !== undefined ? { env: options.env } : {}),
          onRecord,
        })

  if (context === undefined) {
    throw protocolError(`sidecar 没有输出 header（stderr：${outcome.stderrTail.trim() || '空'}）`)
  }
  if (!sawDone) {
    throw protocolError(
      `sidecar 没有输出 done，可能中途崩溃（stderr：${outcome.stderrTail.trim() || '空'}）`,
    )
  }
  const mapContext = context
  const parsedHeader = header
  if (parsedHeader === undefined) {
    // 逻辑上 context 存在就意味着 header 存在；这里只是让类型收窄。
    throw protocolError('sidecar 没有输出 header')
  }

  // OCCT 回退才需要流结束后串行重建；中性拓扑在 mapObject 里已同步落成
  // `brep` 对象，这里传空记录（不会 spawn）。
  const brepOutcome = await convertBrepRecords(
    mapContext.brepRecords,
    brepConfig,
    mapContext.metersPerUnit,
    {
      ...(options.brepDeflection !== undefined ? { deflection: options.brepDeflection } : {}),
      ...(options.brepAngle !== undefined ? { angle: options.brepAngle } : {}),
    },
  )
  await closeBrepImportConfig(brepConfig)
  for (const { record, result } of brepOutcome.converted) {
    pushPolySurface(mapContext, record.record, result)
  }

  // R5：先块定义（内部几何/嵌套实例），再顶层块实例（定义映射现在完整），
  // 最后组（成员要等所有顶层对象 id 映射完）。
  if (options.blocks !== false && mapContext.blockRecords.length > 0) {
    importBlocks(mapContext)
  }
  for (const pending of mapContext.pendingInstances) {
    mapInstanceReference(mapContext, pending.record, pending.description)
  }
  if (options.groups !== false && mapContext.groupRecords.length > 0) {
    importGroups(mapContext)
  }
  // 实例计数从最终文档结构重算：失败定义里的实例不能算“导入成功”。
  let blockInstancesImported = 0
  for (const definition of mapContext.definitions) {
    for (const inner of definition.objects) {
      if (inner.kind === 'block-instance') blockInstancesImported += 1
    }
  }
  for (const object of mapContext.objects) {
    if (object.kind === 'block-instance') blockInstancesImported += 1
  }
  mapContext.blockInstancesImported = blockInstancesImported

  const skippedByKind = mergeSkipped(mapContext.skippedObserved, doneStats.skippedByKind)
  // 3dm sidecar 的 skippedByKind 只统计"没输出成 brep 行"的；转换失败/只有
  // faces/畸形记录也要计入，否则 objectCount 的四项分解会少一截。
  const brepConversionSkipped =
    brepMode === 'neutral'
      ? mapContext.malformedBreps + mapContext.brepTopologyFails
      : mapContext.brepRecords.length - brepOutcome.converted.length + mapContext.malformedBreps
  if (brepConversionSkipped > 0) {
    skippedByKind['Brep'] = (skippedByKind['Brep'] ?? 0) + brepConversionSkipped
  }
  const skippedObjects = Object.values(skippedByKind).reduce((sum, count) => sum + count, 0)
  // sidecar 读出来但映射层拒掉的对象（坐标重合/非法法线等）：单独计数，
  // 让 objectCount 的四项分解可核对，而不是看起来“少了几个对象”。
  // 注意 Extrusion 是 1→2（轮廓曲线 + extrude-surface），有它时
  // `objects.length` 可能大于“源对象数 - 跳过数”，max(0) 后 rejected 为 0。
  const rejectedObjects = Math.max(
    0,
    parsedHeader.objectCount -
      mapContext.objects.length -
      skippedObjects -
      (doneStats.failedObjects ?? 0),
  )
  const warnings = [...mapContext.warnings]
  if (fallbackReason !== undefined) {
    // 回退是**显式**的：响应里必须能看出这次跑的是 Python，否则验收“确认走
    // 的是 C++ 二进制”时只能靠猜。stats.backend 同时给出机器可读的标记。
    warnings.push(
      '未找到原生 3dm sidecar 二进制（3dm-sidecar），已回退 Python rhino3dm 导入；' +
        '构建方式见 tools/3dm-sidecar/README.md，或用 BIO_3DM_NATIVE_BIN 指向已构建的二进制。' +
        `原因：${fallbackReason}`,
    )
  }
  if (mapContext.splineApproximations > 0) {
    warnings.push(
      `${mapContext.splineApproximations} 条 NurbsCurve（含 Extrusion 轮廓）以控制点近似导入为样条` +
        '（fitPoints 保存控制点，曲线形状不是原 NURBS）',
    )
  }
  if (mapContext.openExtrusions > 0) {
    warnings.push(
      `${mapContext.openExtrusions} 个 Extrusion 的轮廓不闭合：文档 extrude-surface ` +
        '要求闭合轮廓，已跳过（不伪造拉伸面）',
    )
  }
  if (mapContext.cappedExtrusions > 0) {
    warnings.push(
      `${mapContext.cappedExtrusions} 个 Extrusion 的封盖未导入（文档 extrude-surface ` +
        '没有封盖语义；Brep 转 polysurface 后可保留封盖）',
    )
  }
  if (mapContext.holeExtrusions > 0) {
    warnings.push(
      `${mapContext.holeExtrusions} 个 Extrusion 有内层轮廓（洞）：extrude-surface ` +
        '只有一个 profile，只导入了外层轮廓',
    )
  }
  // Brep 告警：区分“中性拓扑成功/只有 faces/预算截断/OCCT 回退”，不混成
  // “能力不支持”。中性模式不探测 OCCT，因此绝不会因为缺 OCCT 而丢 Brep。
  const brepSkippedTotal = skippedByKind['Brep'] ?? 0
  const brepsLimited = doneStats.brepsLimited ?? 0
  if (brepMode === 'off' && brepSkippedTotal > 0) {
    warnings.push(
      `3dm 中有 ${brepSkippedTotal} 个 Brep（多重曲面）未导入：${brepConfig.reason}；` +
        '用 breps:true + 原生 C++ sidecar 可导入中性 B-Rep',
    )
  } else if (brepMode === 'neutral') {
    const parts: string[] = []
    if (mapContext.brepTopologyCount > 0) {
      parts.push(`已导入 ${mapContext.brepTopologyCount} 个中性 B-Rep（完整拓扑，未调用 OCCT）`)
    }
    if (brepSkippedTotal > 0) {
      const limitedNote =
        brepsLimited > 0
          ? `，其中 ${brepsLimited} 个因 BIO_3DM_MAX_BREPS=${neutralMaxBreps} 未输出`
          : ''
      parts.push(`${brepSkippedTotal} 个 Brep 未导入${limitedNote}`)
    }
    if (mapContext.brepFacesOnly > 0) {
      parts.push(
        `${mapContext.brepFacesOnly} 个 Brep 行只有 faces、没有 topology，已按中性 ` +
          'Brep（topologyComplete=false）导入；完整拓扑请用带 --breps-topology 的 sidecar',
      )
    }
    if (mapContext.brepTopologyFails > 0) {
      parts.push(`${mapContext.brepTopologyFails} 个 Brep 拓扑转换失败（原因见下）`)
    }
    if (parts.length > 0) warnings.push(`Brep：${parts.join('；')}`)
  } else if (brepSkippedTotal > 0) {
    const limitedNote =
      brepsLimited > 0 ? `，其中 ${brepsLimited} 个因 BIO_3DM_MAX_BREPS=${brepConfig.maxBreps} 未输出` : ''
    const failedNote = brepOutcome.failed > 0 ? `，${brepOutcome.failed} 个转换失败` : ''
    warnings.push(
      `Brep：已转换 ${brepOutcome.converted.length} 个 polysurface；` +
        `${brepSkippedTotal} 个未导入${limitedNote}${failedNote}（失败原因见下）`,
    )
  }
  for (const warning of brepOutcome.warnings) warnings.push(warning)
  if (mapContext.malformedBreps > 0) {
    warnings.push(`${mapContext.malformedBreps} 个 Brep 记录缺少 faces，已跳过`)
  }
  pushSkippedWarnings(warnings, skippedByKind, mapContext.blocksImported)
  if (mapContext.missingLayerObjects > 0) {
    warnings.push(
      `有 ${mapContext.missingLayerObjects} 个对象引用了不存在的图层，` +
        `已归入默认图层（${mapContext.layers.defaultLayerId}）`,
    )
  }
  if ((doneStats.failedObjects ?? 0) > 0) {
    warnings.push(`sidecar 读取失败 ${doneStats.failedObjects ?? 0} 个对象，已跳过`)
  }
  for (const warning of doneWarnings) warnings.push(warning)

  const document: ArchDocument = {
    format: 'bio-arch',
    version: ARCH_DOCUMENT_VERSION,
    units: 'm',
    tolerance: DEFAULT_TOLERANCE,
    layers: mapContext.layers.layers,
    currentLayerId: mapContext.layers.defaultLayerId,
    counters: mapContext.counters,
    // 块定义是库对象，按文档契约排在模型空间对象之前；实例保持实例语义
    // （不在这里展开成普通对象）。
    objects: [...mapContext.definitions, ...mapContext.objects],
    ...(mapContext.groups.length > 0 ? { groups: mapContext.groups } : {}),
    ...(Object.keys(parsedHeader.userStrings).length > 0
      ? { userStrings: parsedHeader.userStrings }
      : {}),
    ...(parsedHeader.userData.length > 0
      ? { userData: parsedHeader.userData.filter((entry) => typeof entry.dataBase64 === 'string') }
      : {}),
  }
  const issues = validateArchDocument(document)
  if (hasGeoErrors(issues)) {
    const detail = issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.message)
      .join('；')
    throw new Bio3dmNativeError(
      'bio-3dm-native-invalid-document',
      `原生 3dm 导入结果未通过文档校验：${detail}`,
      { issues: issues.length },
    )
  }

  const stats: Import3dmNativeStats = {
    filePath,
    bytes: fileStat.size,
    objectCount: parsedHeader.objectCount,
    importedObjects: mapContext.objects.length,
    skippedObjects,
    rejectedObjects,
    skippedByKind,
    failedObjects: doneStats.failedObjects ?? 0,
    layerCount: mapContext.layers.layers.length,
    sourceUnits: parsedHeader.units,
    metersPerUnit: mapContext.metersPerUnit,
    sidecarElapsedMs: doneStats.elapsedMs ?? 0,
    elapsedMs: Date.now() - started,
    sidecarRssBytes: doneStats.maxRssBytes ?? 0,
    backend,
    ...(binaryPath !== undefined ? { sidecarBinaryPath: binaryPath } : {}),
    brepMode,
    brepsTopology: mapContext.brepTopologyCount,
    brepsFacesOnly: mapContext.brepFacesOnly,
    brepsImported: brepOutcome.converted.length,
    brepsSkipped: brepSkippedTotal,
    brepsBudgetHit:
      (brepMode === 'neutral' && (doneStats.brepsLimited ?? 0) > 0) ||
      (brepConfig.enabled && (brepOutcome.budgetHit || (doneStats.brepsLimited ?? 0) > 0)),
    brepsJsonBytes: mapContext.brepJsonBytes,
    blocks: mapContext.blocksImported,
    blockInstances: mapContext.blockInstancesImported,
    groups: mapContext.groups.length,
    userStrings:
      mapContext.userStringsImported +
      Object.keys(parsedHeader.userStrings).length +
      mapContext.layers.layers.reduce(
        (sum, layer) => sum + Object.keys(layer.userStrings ?? {}).length,
        0,
      ),
    userDataOpaque: mapContext.userDataOpaque,
  }
  return { document, warnings, stats }
}
