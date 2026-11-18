import type {
  DraftBackend,
  DraftBBox,
  DraftDocument,
  DraftEntity,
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
}

interface RawEntity {
  readonly kind: DraftEntity['kind']
  readonly raw_type: string
  readonly layer: string
  readonly points?: readonly number[]
  readonly text?: string
}

/** 把后端的 `[minX,minY,maxX,maxY]` 转成契约的包围盒。 */
function toBBox(raw: RawDrawing['bbox']): DraftBBox | null {
  if (!raw) return null
  const [minX, minY, maxX, maxY] = raw
  return { minX, minY, maxX, maxY }
}

/** 图元的二维包围盒（只用扁平坐标，与种类无关）。 */
function entityBBox(entity: DraftEntity): DraftBBox | null {
  const points = entity.points
  if (points.length < 2) return null
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  // circle / arc 的 points 前两个是圆心，半径在前三个之后，不参与包围盒
  const pairCount = entity.kind === 'circle' || entity.kind === 'arc'
    ? 1
    : Math.floor(points.length / 2)
  for (let i = 0; i < pairCount; i++) {
    const x = points[i * 2]!
    const y = points[i * 2 + 1]!
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  if (!Number.isFinite(minX)) return null
  return { minX, minY, maxX, maxY }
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
  const entities: DraftEntity[] = raw.entities.map((entity) => ({
    kind: entity.kind,
    rawType: entity.raw_type,
    layer: entity.layer,
    points: entity.points ?? [],
    ...(entity.text !== undefined ? { text: entity.text } : {}),
  }))

  const boxes = entities.map(entityBBox)

  return {
    format: raw.format,
    layers: raw.layers,
    bbox: toBBox(raw.bbox),
    skipped: raw.skipped,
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
}): DraftBackend {
  const entities = drawing.entities.map((entity) => ({
    kind: entity.kind,
    raw_type: entity.rawType,
    layer: entity.layer,
    points: entity.points,
    ...(entity.text !== undefined ? { text: entity.text } : {}),
  }))

  const payload: RawDrawing = {
    format: drawing.format ?? 'dxf',
    layers: drawing.layers ?? [...new Set(entities.map((e) => e.layer))],
    entities,
    bbox: computeBBox(entities),
    skipped: entities.filter((e) => e.kind === 'other').length,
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

function computeBBox(entities: readonly { points: readonly number[] }[]): [number, number, number, number] | null {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const entity of entities) {
    for (let i = 0; i + 1 < entity.points.length; i += 2) {
      minX = Math.min(minX, entity.points[i]!)
      minY = Math.min(minY, entity.points[i + 1]!)
      maxX = Math.max(maxX, entity.points[i]!)
      maxY = Math.max(maxY, entity.points[i + 1]!)
    }
  }
  if (!Number.isFinite(minX)) return null
  return [minX, minY, maxX, maxY]
}
