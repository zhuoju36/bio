import { DRAFT_ENTITY_KINDS } from './types.ts'
import type {
  DraftBackend,
  DraftBBox,
  DraftDocument,
  DraftEntity,
  DraftLoop,
  DraftQuery,
  DraftService,
} from './types.ts'

/** 后端返回的原始 JSON 形状（本契约的一部分，Rust 侧按此输出）。 */
interface RawDrawing {
  readonly format: 'dxf' | 'dwg'
  readonly layers: readonly string[]
  readonly entities: readonly RawEntity[]
  readonly bbox: readonly [number, number, number, number] | null
  readonly skipped: number
  readonly insunits?: number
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
  return {
    ...(points3d === undefined || points3d.length === 0 ? {} : { points3d }),
    ...(closed === undefined ? {} : { closed }),
    ...(elevation === undefined ? {} : { elevation }),
    ...(bulges === undefined || bulges.length === 0 ? {} : { bulges }),
    ...(normal === undefined ? {} : { normal }),
    ...(loops === undefined ? {} : { loops }),
    ...(raw.arcApprox === true ? { arcApprox: true as const } : {}),
  }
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

/**
 * 把后端的扁平 JSON 包成只读文档，并实现查询过滤。
 *
 * 过滤放在 TS 侧而不是后端：查询语义（尤其包围盒粗筛）属于契约，
 * 换后端时行为必须一致。
 */
export function createDocumentFromJson(json: string): DraftDocument {
  const raw = JSON.parse(json) as RawDrawing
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
    bbox: toBBox(raw?.bbox ?? null),
    skipped: typeof raw?.skipped === 'number' && Number.isFinite(raw.skipped) ? raw.skipped : 0,
    ...(insunits === undefined ? {} : { insunits }),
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
        entities: input.entities.map((entity) => ({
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
        })),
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
  entities: readonly DraftEntity[]
  insunits?: number
}): DraftBackend {
  const entities = drawing.entities.map((entity) => ({
    kind: entity.kind,
    raw_type: entity.rawType,
    layer: entity.layer,
    points: entity.points,
    ...(entity.text !== undefined ? { text: entity.text } : {}),
    ...(entity.points3d === undefined ? {} : { points3d: entity.points3d }),
    ...(entity.loops === undefined ? {} : { loops: entity.loops }),
    ...(entity.closed === undefined ? {} : { closed: entity.closed }),
    ...(entity.elevation === undefined ? {} : { elevation: entity.elevation }),
    ...(entity.bulges === undefined ? {} : { bulges: entity.bulges }),
    ...(entity.normal === undefined ? {} : { normal: entity.normal }),
    ...(entity.arcApprox === undefined ? {} : { arcApprox: entity.arcApprox }),
  }))

  const payload: RawDrawing = {
    format: drawing.format ?? 'dxf',
    layers: drawing.layers ?? [...new Set(entities.map((e) => e.layer))],
    entities,
    bbox: computeBBox(entities),
    skipped: entities.filter((e) => e.kind === 'other').length,
    ...(drawing.insunits === undefined ? {} : { insunits: drawing.insunits }),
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
    points: readonly number[]
    points3d?: readonly number[]
    loops?: readonly DraftLoop[]
  }[],
): [number, number, number, number] | null {
  const extent = emptyExtent()
  for (const entity of entities) {
    for (let i = 0; i + 1 < entity.points.length; i += 2) {
      include(extent, entity.points[i]!, entity.points[i + 1]!)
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
