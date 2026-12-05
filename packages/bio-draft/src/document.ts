import { DRAFT_ENTITY_KINDS } from './types.ts'
import type {
  DraftAttribute,
  DraftBackend,
  DraftBBox,
  DraftBlock,
  DraftDimensionType,
  DraftDocument,
  DraftEntity,
  DraftGroup,
  DraftLayerColor,
  DraftLayout,
  DraftLoop,
  DraftQuery,
  DraftService,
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
  readonly attachment?: number
  readonly textRotation?: number
  readonly width?: number
  readonly height?: number
  readonly viewCenter?: readonly number[]
  readonly viewHeight?: number
  readonly viewportId?: number
  readonly locked?: boolean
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
  return {
    ...(points3d === undefined || points3d.length === 0 ? {} : { points3d }),
    ...(closed === undefined ? {} : { closed }),
    ...(elevation === undefined ? {} : { elevation }),
    ...(bulges === undefined || bulges.length === 0 ? {} : { bulges }),
    ...(normal === undefined ? {} : { normal }),
    ...(loops === undefined ? {} : { loops }),
    ...(raw.arcApprox === true ? { arcApprox: true as const } : {}),
    ...(layout === undefined ? {} : { layout }),
    ...(blockName === undefined ? {} : { blockName }),
    ...(scale === undefined ? {} : { scale }),
    ...(rotation === undefined ? {} : { rotation }),
    ...(attributes === undefined ? {} : { attributes }),
    ...(dimType === undefined ? {} : { dimType }),
    ...(textPoint === undefined ? {} : { textPoint }),
    ...(measurement === undefined ? {} : { measurement }),
    ...(style === undefined ? {} : { style }),
    ...(attachment === undefined ? {} : { attachment }),
    ...(textRotation === undefined ? {} : { textRotation }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(viewCenter === undefined ? {} : { viewCenter }),
    ...(viewHeight === undefined ? {} : { viewHeight }),
    ...(viewportId === undefined ? {} : { viewportId }),
    ...(locked === undefined ? {} : { locked }),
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
    ...(entity.attachment === undefined ? {} : { attachment: entity.attachment }),
    ...(entity.textRotation === undefined ? {} : { textRotation: entity.textRotation }),
    ...(entity.width === undefined ? {} : { width: entity.width }),
    ...(entity.height === undefined ? {} : { height: entity.height }),
    ...(entity.viewCenter === undefined ? {} : { viewCenter: entity.viewCenter }),
    ...(entity.viewHeight === undefined ? {} : { viewHeight: entity.viewHeight }),
    ...(entity.viewportId === undefined ? {} : { viewportId: entity.viewportId }),
    ...(entity.locked === undefined ? {} : { locked: entity.locked }),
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
      const json = JSON.stringify({
        layers: input.layers,
        ...(input.layerColors === undefined ? {} : { layerColors: input.layerColors }),
        entities: input.entities.map(entityToJson),
        ...(input.blocks === undefined ? {} : { blocks: input.blocks.map(blockToJson) }),
        ...(input.layouts === undefined ? {} : { layouts: input.layouts }),
        ...(input.xrefs === undefined ? {} : { xrefs: input.xrefs }),
        ...(input.groups === undefined ? {} : { groups: input.groups }),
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
  }
  if (!extent.seen) return null
  return [extent.minX, extent.minY, extent.maxX, extent.maxY]
}
