/**
 * 图纸会话容器 —— 给**工具调用方**（模型、脚本、CI）用的无头文档。
 *
 * ## 它不是第二份真相
 *
 * 用户正在编辑的那张图在**浏览器里**（`client/editor.js`），归编辑引擎所有；
 * 这里只装"通过工具打开或创建"的图。两者刻意**不同步**：
 * 让模型去改用户眼前那张图，走客户端桥接，而不是在这里复制一份再想办法合并。
 * 一旦这里开始同步编辑器的状态，就同时出现了双写与两套撤销栈。
 *
 * ## 它也不做几何
 *
 * 容器只负责三件事：存图元、发 id、算包围盒。
 * 修剪、打断、延伸的语义全部在 `draft-geom` 内核里——
 * 容器如果把"切完该留哪段"再实现一遍，就是第二套几何。
 */

import type {
  DraftBBox,
  DraftGeometryEntity,
  DraftLayerColor,
  DraftPiece,
  DraftSplit,
  EntityKind,
} from '@building-in-one/bio-draft'

/** 新建图元的输入：没有 id，由容器分配。 */
export interface DrawingEntityInput {
  readonly kind: EntityKind
  /** 原始 DXF 类型名。省略时由 `kind` 推导（大写）。 */
  readonly rawType?: string
  readonly layer: string
  readonly points: readonly number[]
  readonly text?: string
}

/** 创建图纸的输入。 */
export interface DrawingInput {
  readonly name?: string
  /** 图层表。省略时由图元图层推断（并保证含 `0`）。 */
  readonly layers?: readonly string[]
  /** 图层颜色（P325，可选）；缺省 = 全部用默认色板。 */
  readonly layerColors?: readonly DraftLayerColor[]
  /**
   * 图纸单位（DXF `$INSUNITS`，0..20；0 = 无单位）。缺省 = 没有声明。
   * 只是解释语义，保存时原样写回，**不缩放任何图元**。
   */
  readonly insunits?: number
  readonly entities?: readonly DrawingEntityInput[]
}

/** 图纸的只读视图。 */
export interface DrawingRecord {
  readonly id: string
  readonly name: string
  readonly layers: readonly string[]
  /**
   * 图层颜色（P325）。打开 DXF 时从图层表读入，保存时原样写回——
   * 无头图纸也要"打开 → 存回"不丢颜色。
   */
  readonly layerColors: readonly DraftLayerColor[]
  /** 图纸单位（DXF `$INSUNITS`，0..20）；缺省 = 文件没声明。 */
  readonly insunits?: number
  /**
   * 图元，**只读视图**。
   *
   * 修改必须走 {@link DrawingStore.replace} 或 {@link DrawingStore.applySplits}——
   * 直接改数组会让版本号与包围盒停在旧值上。
   */
  readonly entities: readonly DraftGeometryEntity[]
  /** 整张图的包围盒；空图为 `null`。 */
  readonly bbox: DraftBBox | null
  /** 每次内容变更 +1。调用方据此判断"我看到的还是不是同一版"。 */
  readonly version: number
}

/** 列表用的摘要（不含图元本体，避免动辄上千条把上下文撑爆）。 */
export interface DrawingSummary {
  readonly id: string
  readonly name: string
  readonly version: number
  readonly layers: readonly string[]
  readonly entities: number
  readonly bbox: DraftBBox | null
}

/** 一次切分应用的结果。 */
export interface SplitApplication {
  /** 被替换掉的源图元数。 */
  readonly removed: number
  /** 新增的段数（第一段沿用原 id，不计入）。 */
  readonly created: number
  /** 新增段的 id。 */
  readonly newIds: readonly number[]
  /** 应用之后的版本号。 */
  readonly version: number
}

/** 内部可变记录。 */
interface MutableDrawing {
  id: string
  name: string
  layers: string[]
  layerColors: DraftLayerColor[]
  insunits?: number
  entities: DraftGeometryEntity[]
  version: number
  /** 下一个可分配的图元 id。只增不减，因此不会与既有 id 冲突。 */
  nextId: number
}

const rawTypeOf = (kind: EntityKind): string => kind.toUpperCase()

/** 单个图元的包围盒：按点对粗算，圆/弧再按半径外扩（与 `DraftQuery.bbox` 的粗筛语义一致）。 */
export function entityBBox(entity: DraftGeometryEntity): DraftBBox | null {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let seen = false

  const expand = (x: number, y: number): void => {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    seen = true
  }

  const points = entity.points
  for (let index = 0; index + 1 < points.length; index += 2) {
    const x = points[index]
    const y = points[index + 1]
    if (x === undefined || y === undefined) continue
    expand(x, y)
  }
  if (entity.kind === 'circle' || entity.kind === 'arc') {
    const cx = points[0]
    const cy = points[1]
    const radius = points[2]
    if (cx !== undefined && cy !== undefined && radius !== undefined) {
      expand(cx - radius, cy - radius)
      expand(cx + radius, cy + radius)
    }
  }

  return seen ? { minX, minY, maxX, maxY } : null
}

/** 整批图元的包围盒；没有可算几何时为 `null`。 */
function computeBBox(entities: readonly DraftGeometryEntity[]): DraftBBox | null {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let seen = false

  for (const entity of entities) {
    const box = entityBBox(entity)
    if (box === null) continue
    seen = true
    if (box.minX < minX) minX = box.minX
    if (box.minY < minY) minY = box.minY
    if (box.maxX > maxX) maxX = box.maxX
    if (box.maxY > maxY) maxY = box.maxY
  }

  return seen ? { minX, minY, maxX, maxY } : null
}

function collectLayers(
  declared: readonly string[] | undefined,
  entities: readonly DraftGeometryEntity[],
): string[] {
  const layers: string[] = []
  const push = (name: string): void => {
    if (!layers.includes(name)) layers.push(name)
  }
  push('0')
  for (const name of declared ?? []) push(name)
  for (const entity of entities) push(entity.layer)
  return layers
}

/** 无头图纸容器。 */
export class DrawingStore {
  readonly #drawings = new Map<string, MutableDrawing>()
  #sequence = 0

  /** 创建一张图纸，返回它的记录。 */
  create(input: DrawingInput = {}): DrawingRecord {
    const record: MutableDrawing = {
      id: `d${++this.#sequence}`,
      name: input.name ?? `图纸 ${this.#sequence}`,
      layers: [],
      // 只保留指向本图纸图层表的名字：颜色条目指向不存在的图层没有意义。
      layerColors: [],
      ...(input.insunits === undefined ? {} : { insunits: input.insunits }),
      entities: [],
      version: 1,
      nextId: 1,
    }
    for (const entity of input.entities ?? []) {
      record.entities.push({
        id: record.nextId++,
        kind: entity.kind,
        rawType: entity.rawType ?? rawTypeOf(entity.kind),
        layer: entity.layer,
        points: entity.points,
        ...(entity.text === undefined ? {} : { text: entity.text }),
      })
    }
    record.layers = collectLayers(input.layers, record.entities)
    // P325：颜色按图层名对齐（名字不在图层表里的条目丢弃，不新增图层）。
    record.layerColors = (input.layerColors ?? [])
      .filter((color) => record.layers.includes(color.name))
      .map((color) => ({
        name: color.name,
        rgb: color.rgb.toLowerCase(),
        ...(color.aci === undefined ? {} : { aci: color.aci }),
      }))
    this.#drawings.set(record.id, record)
    return this.#view(record)
  }

  /** 全部图纸的摘要，按创建顺序。 */
  list(): readonly DrawingSummary[] {
    return [...this.#drawings.values()].map((record) => ({
      id: record.id,
      name: record.name,
      version: record.version,
      layers: record.layers,
      entities: record.entities.length,
      bbox: computeBBox(record.entities),
    }))
  }

  /** 取一张图纸；不存在返回 `undefined`。 */
  get(id: string): DrawingRecord | undefined {
    const record = this.#drawings.get(id)
    return record === undefined ? undefined : this.#view(record)
  }

  /**
   * 取一张图纸；不存在**抛错**，并在消息里列出可用 id。
   *
   * 这条是给模型用的：它一定会编造 id，而"图纸不存在"单独一句没法自我修正，
   * "图纸不存在：d9。当前可用：d1、d2" 才能让它下一轮直接改对。
   */
  require(id: string): DrawingRecord {
    const record = this.#drawings.get(id)
    if (record === undefined) {
      const available = [...this.#drawings.keys()]
      throw new Error(
        available.length === 0
          ? `图纸不存在：${id}。当前没有任何图纸，请先 create_drawing 或 open_dxf。`
          : `图纸不存在：${id}。当前可用：${available.join('、')}`,
      )
    }
    return this.#view(record)
  }

  /** 关闭一张图纸。返回是否真的存在。 */
  close(id: string): boolean {
    return this.#drawings.delete(id)
  }

  /** 整批替换图元（版本号 +1）。 */
  replace(id: string, entities: readonly DrawingEntityInput[]): DrawingRecord {
    const record = this.#mutable(id)
    record.entities = entities.map((entity) => ({
      id: record.nextId++,
      kind: entity.kind,
      rawType: entity.rawType ?? rawTypeOf(entity.kind),
      layer: entity.layer,
      points: entity.points,
      ...(entity.text === undefined ? {} : { text: entity.text }),
    }))
    record.layers = collectLayers(record.layers, record.entities)
    record.version++
    return this.#view(record)
  }

  /**
   * 分配一个新图元 id。
   *
   * 只增不减，因此取到的 id 永不复用——复用会让模型手里的旧 id 指向新对象，
   * 那种错误看起来完全正常，最难查。
   */
  allocateId(id: string): number {
    return this.#mutable(id).nextId++
  }

  /**
   * 把切分结果应用回图纸。
   *
   * **第一段沿用原 id**：修剪/打断之后它仍然是"同一个对象"，
   * 调用方手里的 id 不会凭空失效。这项语义与 `draft-geom` 的场景会话一致，
   * 两边的图元集合才对得上。
   */
  applySplits(id: string, splits: readonly DraftSplit[]): SplitApplication {
    if (splits.length === 0) {
      const record = this.#mutable(id)
      return { removed: 0, created: 0, newIds: [], version: record.version }
    }
    const record = this.#mutable(id)
    const replaced = new Set(splits.map((split) => split.sourceId))
    const kept = record.entities.filter((entity) => !replaced.has(entity.id))
    const newIds: number[] = []

    for (const split of splits) {
      for (const [index, piece] of split.pieces.entries()) {
        const pieceId = index === 0 ? split.sourceId : record.nextId++
        if (index > 0) newIds.push(pieceId)
        kept.push(toEntity(pieceId, piece))
      }
    }

    // 切分会把新段追加到末尾，枚举顺序因此变得不直观。容器不是渲染器，
    // 图元之间没有绘制次序语义，所以按 id 排一下，让 query 的结果可预测。
    record.entities = kept.sort((a, b) => a.id - b.id)
    record.version++
    return {
      removed: splits.length,
      created: newIds.length,
      newIds,
      version: record.version,
    }
  }

  #mutable(id: string): MutableDrawing {
    this.require(id)
    const record = this.#drawings.get(id)
    /* c8 ignore next 2 -- require 已经保证存在 */
    if (record === undefined) throw new Error(`图纸不存在：${id}`)
    return record
  }

  #view(record: MutableDrawing): DrawingRecord {
    return {
      id: record.id,
      name: record.name,
      layers: record.layers,
      layerColors: record.layerColors,
      ...(record.insunits === undefined ? {} : { insunits: record.insunits }),
      entities: record.entities,
      bbox: computeBBox(record.entities),
      version: record.version,
    }
  }
}

function toEntity(id: number, piece: DraftPiece): DraftGeometryEntity {
  return {
    id,
    kind: piece.kind,
    rawType: rawTypeOf(piece.kind),
    layer: piece.layer,
    points: piece.points,
  }
}
