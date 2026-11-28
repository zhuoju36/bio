/**
 * 建筑几何文档的**存储层**：所有写操作都按“构造新文档 → 全量校验 → 快照入栈”
 * 的顺序执行，校验不过就零写入。撤销栈保存的是完整文档快照，因此 undo/redo
 * 能还原 id、计数器、图层与引用关系，而不需要为每种对象写反向操作。
 *
 * 图层语义按 Rhino：新建对象一律进入 `currentLayerId`；删除图层不删对象，
 * 有对象时必须显式 `moveTo`，且当前层/最后一层受保护。一次公开写 = 一条 undo，
 * 图层写与对象写共用同一套历史。
 */

import {
  cloneArchDocument,
  decodeMeshDef,
  emptyArchDocument,
  encodeMesh,
  findGeoObject,
  findLayer,
  hasGeoErrors,
  nextGeoObjectId,
  nextLayerId,
  parseArchDocument,
  referrersOf,
  validateArchDocument,
  withCounterBumped,
  withLayerCounterBumped,
} from '@zhuoju36/bio-geo'
import type {
  ArchDocument,
  GeoArcDef,
  GeoCircleDef,
  GeoEllipseDef,
  GeoExtrudeSurfaceDef,
  GeoIssue,
  GeoIssueCode,
  GeoLayerId,
  GeoLineDef,
  GeoLoftSurfaceDef,
  GeoMeshDef,
  GeoMeshInput,
  GeoObjectDef,
  GeoObjectId,
  GeoOffsetCurveDef,
  GeoPatchSurfaceDef,
  GeoPlanarSurfaceDef,
  GeoPointDef,
  GeoPolylineDef,
  GeoRevolveSurfaceDef,
  GeoSplineDef,
  GeoStyle,
  GeoSweepSurfaceDef,
  GeoTrimmedCurveDef,
  LayerDef,
  Vec3,
} from '@zhuoju36/bio-geo'

/**
 * 存储层错误码。图层相关码前四个与 `geo-geo` 校验器共用词表：
 * - `geo-layer-invalid` / `geo-layer-name-duplicate` / `geo-layer-ref-missing` /
 *   `geo-layer-cycle`：文档校验不通过（HTTP 归 400/404，见 `geo-api.ts`）；
 * - `geo-layer-last` / `geo-layer-current` / `geo-layer-in-use` / `geo-layer-not-found`：
 *   只有写闸门才知道的操作上下文（HTTP 归 409/404）。
 */
export type GeoStoreErrorCode =
  | 'geo-not-found'
  | 'geo-in-use'
  | 'geo-invalid-document'
  /** 预留：M1 尚未实现锁定语义，等 UI 的锁定/解锁交互落地后再启用。 */
  | 'geo-locked'
  | 'geo-layer-not-found'
  | 'geo-layer-last'
  | 'geo-layer-current'
  | 'geo-layer-in-use'
  | 'geo-layer-invalid'
  | 'geo-layer-name-duplicate'
  | 'geo-layer-ref-missing'
  | 'geo-layer-cycle'

/** 由文档校验器产生、但语义上属于“图层参数错误”的码。 */
const LAYER_CONTRACT_CODES = [
  'geo-layer-invalid',
  'geo-layer-name-duplicate',
  'geo-layer-ref-missing',
  'geo-layer-cycle',
] as const

type LayerContractCode = (typeof LAYER_CONTRACT_CODES)[number]

function isLayerContractCode(code: GeoIssueCode): code is LayerContractCode {
  return LAYER_CONTRACT_CODES.some((candidate) => candidate === code)
}

export class GeoStoreError extends Error {
  readonly code: GeoStoreErrorCode
  readonly issues?: GeoIssue[]
  readonly referrers?: GeoObjectDef[]
  /** 出错的图层 id（layer-not-found / last / current / in-use 都会带）。 */
  readonly layerId?: GeoLayerId
  /** `geo-layer-in-use` 时该层上的对象 id，客户端据此提示“先迁移哪些对象”。 */
  readonly objectIds?: GeoObjectId[]

  constructor(
    code: GeoStoreErrorCode,
    message: string,
    options?: {
      issues?: GeoIssue[]
      referrers?: GeoObjectDef[]
      layerId?: GeoLayerId
      objectIds?: GeoObjectId[]
    },
  ) {
    super(message)
    this.name = 'GeoStoreError'
    this.code = code
    if (options?.issues !== undefined) this.issues = options.issues
    if (options?.referrers !== undefined) this.referrers = options.referrers
    if (options?.layerId !== undefined) this.layerId = options.layerId
    if (options?.objectIds !== undefined) this.objectIds = options.objectIds
  }
}

export interface GeoHistoryState {
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  redoLabel?: string
  depth: number
}

/** 新建图层的输入。`order` 缺省时追加到面板末尾（max(order) + 1）。 */
export interface CreateLayerInput {
  name: string
  color?: string
  visible?: boolean
  locked?: boolean
  parentId?: GeoLayerId
  order?: number
}

/**
 * 更新图层的补丁。字段缺省 = 不改；`color`/`parentId` 也**不支持清空**
 * （P171 没有“恢复主题色/提升到根层”的 UI，等需要时再加显式 null 语义）。
 */
export interface UpdateLayerPatch {
  name?: string
  color?: string
  visible?: boolean
  locked?: boolean
  parentId?: GeoLayerId
  order?: number
}

export interface DeleteLayerOptions {
  /** 把该层上的对象迁到这一层；缺省且有对象时报 `geo-layer-in-use`。 */
  moveTo?: GeoLayerId
}

/**
 * 网格更新补丁（P176）。
 *
 * 字段省略 = 保留原值；`positions`/`indices` 是**整体替换**，写闸门会重新编码
 * 并按新长度校验。`normals` 显式传 `undefined` 表示删除法向：
 *  - 省略且顶点数不变：保留原法向；
 *  - 省略且顶点数变化：旧法向长度必然不匹配，自动丢弃（要法向就同时给）。
 */
export interface UpdateMeshPatch {
  positions?: Float32Array
  indices?: Uint32Array
  normals?: Float32Array | undefined
  style?: Partial<GeoStyle>
}

/**
 * 批量创建的单条输入：字段与 `POST /api/geo/objects` 的某个 spec **同形**。
 *
 * 与各 `createX` 方法的分工：这里只负责按 kind 组装定义、分配 id，几何/引用
 * 合法性统一交给 `#commit` 的全量校验。批量写要么全部成立，要么一条都不写——
 * 不能因为第 5 条坏掉而让前 4 条留在文档里。
 */
export type GeoObjectCreateInput =
  | { readonly kind: 'point'; readonly point: Vec3; readonly style?: GeoStyle }
  | {
      readonly kind: 'line'
      readonly start: GeoObjectId
      readonly end: GeoObjectId
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'polyline'
      readonly points: readonly GeoObjectId[]
      readonly closed: boolean
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'circle'
      readonly center: GeoObjectId
      readonly normal: Vec3
      readonly radius: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'arc'
      readonly start: GeoObjectId
      readonly through: GeoObjectId
      readonly end: GeoObjectId
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'ellipse'
      readonly center: GeoObjectId
      readonly normal: Vec3
      readonly majorRadius: number
      readonly minorRadius: number
      readonly rotation: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'spline'
      readonly fitPoints: readonly GeoObjectId[]
      readonly closed: boolean
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'trimmed-curve'
      readonly source: GeoObjectId
      readonly start: number
      readonly end: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'offset-curve'
      readonly source: GeoObjectId
      readonly distance: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'planar-surface'
      readonly origin: GeoObjectId
      readonly u: GeoObjectId
      readonly v: GeoObjectId
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'extrude-surface'
      readonly profile: readonly GeoObjectId[]
      readonly vector: Vec3
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'revolve-surface'
      readonly profile: readonly GeoObjectId[]
      readonly axisOrigin: Vec3
      readonly axisDirection: Vec3
      readonly angle: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'loft-surface'
      readonly sections: readonly (readonly GeoObjectId[])[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'sweep-surface'
      readonly profile: readonly GeoObjectId[]
      readonly path: readonly GeoObjectId[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'patch-surface'
      readonly boundaries: readonly (readonly GeoObjectId[])[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'mesh'
      readonly positions: Float32Array
      readonly indices: Uint32Array
      readonly normals?: Float32Array
      readonly style?: GeoStyle
    }

/**
 * 单条创建输入 → 对象定义（批量创建的组装步骤）。
 *
 * 只做两件各 createX 方法也在做的事：按当前图层落 `layerId`、把外部数组/向量
 * 复制成新数组（批量返回后调用方改自己的入参不能污染文档）。id 由调用方给，
 * 因此同一批里能连续分配而不必反复读 `#document`。
 */
function buildCreateDefinition(
  input: GeoObjectCreateInput,
  id: GeoObjectId,
  layerId: GeoLayerId,
): GeoObjectDef {
  const style = mergeStyle(undefined, input.style)
  switch (input.kind) {
    case 'point':
      return withStyle<GeoPointDef>(
        { kind: 'point', id, layerId, point: cloneVec(input.point) },
        style,
      )
    case 'line':
      return withStyle<GeoLineDef>(
        { kind: 'line', id, layerId, start: input.start, end: input.end },
        style,
      )
    case 'polyline':
      return withStyle<GeoPolylineDef>(
        { kind: 'polyline', id, layerId, points: cloneRefs(input.points), closed: input.closed },
        style,
      )
    case 'circle':
      return withStyle<GeoCircleDef>(
        {
          kind: 'circle',
          id,
          layerId,
          center: input.center,
          normal: cloneVec(input.normal),
          radius: input.radius,
        },
        style,
      )
    case 'arc':
      return withStyle<GeoArcDef>(
        { kind: 'arc', id, layerId, start: input.start, through: input.through, end: input.end },
        style,
      )
    case 'ellipse':
      return withStyle<GeoEllipseDef>(
        {
          kind: 'ellipse',
          id,
          layerId,
          center: input.center,
          normal: cloneVec(input.normal),
          majorRadius: input.majorRadius,
          minorRadius: input.minorRadius,
          rotation: input.rotation,
        },
        style,
      )
    case 'spline':
      return withStyle<GeoSplineDef>(
        {
          kind: 'spline',
          id,
          layerId,
          fitPoints: cloneRefs(input.fitPoints),
          closed: input.closed,
        },
        style,
      )
    case 'trimmed-curve':
      return withStyle<GeoTrimmedCurveDef>(
        { kind: 'trimmed-curve', id, layerId, source: input.source, start: input.start, end: input.end },
        style,
      )
    case 'offset-curve':
      return withStyle<GeoOffsetCurveDef>(
        { kind: 'offset-curve', id, layerId, source: input.source, distance: input.distance },
        style,
      )
    case 'planar-surface':
      return withStyle<GeoPlanarSurfaceDef>(
        { kind: 'planar-surface', id, layerId, origin: input.origin, u: input.u, v: input.v },
        style,
      )
    case 'extrude-surface':
      return withStyle<GeoExtrudeSurfaceDef>(
        {
          kind: 'extrude-surface',
          id,
          layerId,
          profile: cloneRefs(input.profile),
          vector: cloneVec(input.vector),
        },
        style,
      )
    case 'revolve-surface':
      return withStyle<GeoRevolveSurfaceDef>(
        {
          kind: 'revolve-surface',
          id,
          layerId,
          profile: cloneRefs(input.profile),
          axisOrigin: cloneVec(input.axisOrigin),
          axisDirection: cloneVec(input.axisDirection),
          angle: input.angle,
        },
        style,
      )
    case 'loft-surface':
      return withStyle<GeoLoftSurfaceDef>(
        { kind: 'loft-surface', id, layerId, sections: cloneRefLists(input.sections) },
        style,
      )
    case 'sweep-surface':
      return withStyle<GeoSweepSurfaceDef>(
        {
          kind: 'sweep-surface',
          id,
          layerId,
          profile: cloneRefs(input.profile),
          path: cloneRefs(input.path),
        },
        style,
      )
    case 'patch-surface':
      return withStyle<GeoPatchSurfaceDef>(
        { kind: 'patch-surface', id, layerId, boundaries: cloneRefLists(input.boundaries) },
        style,
      )
    case 'mesh': {
      // 网格只在文档里存 base64；这里重新编码一次，与 createMesh 走同一份实现。
      const encoded = encodeMesh(input.positions, input.indices, input.normals)
      return withStyle<GeoMeshDef>({ kind: 'mesh', id, layerId, ...encoded }, style)
    }
  }
}

interface Snapshot {
  label: string
  document: ArchDocument
}

/** 历史深度上限：快照是整份文档，防内存无界增长。 */
const HISTORY_LIMIT = 100

function cloneVec(point: Vec3): Vec3 {
  return [point[0], point[1], point[2]]
}

function cloneRefs(refs: readonly GeoObjectId[]): GeoObjectId[] {
  return [...refs]
}

/** 截面/边界是二维引用表：外层与每个内层都要新数组，避免与调用方共享可变结构。 */
function cloneRefLists(lists: readonly (readonly GeoObjectId[])[]): GeoObjectId[][] {
  return lists.map((list) => [...list])
}

/**
 * 可选样式只在有值时落键：`exactOptionalPropertyTypes` 下 `style: undefined`
 * 不是一个合法的“无样式”，会污染序列化与 `deepEqual` 的字段有无语义。
 */
function withStyle<T extends { style?: GeoStyle }>(def: T, style: GeoStyle | undefined): T {
  return style === undefined ? def : { ...def, style }
}

/**
 * 合并样式补丁：只在补丁里出现过的字段才覆盖，未出现的保留。
 * 逐字段复制而不是对象展开，是为了让 `undefined` 不落键（exactOptionalPropertyTypes
 * 的语义），也避免空 style 对象污染序列化结果。
 */
function mergeStyle(
  base: GeoStyle | undefined,
  patch: Partial<GeoStyle> | undefined,
): GeoStyle | undefined {
  const merged: GeoStyle = {}
  let hasField = false
  for (const source of [base, patch]) {
    if (source === undefined) continue
    if (source.name !== undefined) {
      merged.name = source.name
      hasField = true
    }
    if (source.color !== undefined) {
      merged.color = source.color
      hasField = true
    }
    if (source.visible !== undefined) {
      merged.visible = source.visible
      hasField = true
    }
    if (source.locked !== undefined) {
      merged.locked = source.locked
      hasField = true
    }
    if (source.group !== undefined) {
      merged.group = source.group
      hasField = true
    }
  }
  return hasField ? merged : undefined
}

/**
 * 换图层归属。对象定义是联合类型，逐个分支重建才能保持 `kind` 与其余字段的类型；
 * 这里只改一个字段，用展开会被 `exactOptionalPropertyTypes` 卡住可选字段的语义。
 */
function withLayerId(object: GeoObjectDef, layerId: GeoLayerId): GeoObjectDef {
  switch (object.kind) {
    case 'point':
      return { ...object, layerId }
    case 'line':
      return { ...object, layerId }
    case 'polyline':
      return { ...object, layerId }
    case 'circle':
      return { ...object, layerId }
    case 'arc':
      return { ...object, layerId }
    case 'ellipse':
      return { ...object, layerId }
    case 'spline':
      return { ...object, layerId }
    case 'trimmed-curve':
      return { ...object, layerId }
    case 'offset-curve':
      return { ...object, layerId }
    case 'planar-surface':
      return { ...object, layerId }
    case 'extrude-surface':
      return { ...object, layerId }
    case 'revolve-surface':
      return { ...object, layerId }
    case 'loft-surface':
      return { ...object, layerId }
    case 'sweep-surface':
      return { ...object, layerId }
    case 'patch-surface':
      return { ...object, layerId }
    case 'mesh':
      return { ...object, layerId }
  }
}

/** 重建图层定义（只改父引用），同样保持可选字段“不落键”。 */
function withParentId(layer: LayerDef, parentId: GeoLayerId | undefined): LayerDef {
  const next: LayerDef = {
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    locked: layer.locked,
    order: layer.order,
  }
  if (layer.color !== undefined) next.color = layer.color
  if (parentId !== undefined) next.parentId = parentId
  return next
}

function validationMessage(prefix: string, issues: readonly GeoIssue[]): string {
  const errors = issues.filter((issue) => issue.severity === 'error')
  const first = errors[0]
  const detail = first === undefined ? '未知校验错误' : first.message
  return `${prefix}校验未通过（${errors.length} 项错误）：${detail}`
}

function kindMismatch(id: GeoObjectId, expected: string): GeoStoreError {
  return new GeoStoreError('geo-not-found', `几何对象 ${id} 不是${expected}`)
}

function replaceObject(
  document: ArchDocument,
  id: GeoObjectId,
  replacement: GeoObjectDef,
): ArchDocument {
  return {
    ...document,
    objects: document.objects.map((object) => (object.id === id ? replacement : object)),
  }
}

/** 面板顺序：追加到当前最大 order 之后；没有图层时从 0 开始。 */
function nextLayerOrder(document: ArchDocument): number {
  let max = -1
  for (const layer of document.layers) {
    if (layer.order > max) max = layer.order
  }
  return max + 1
}

export class GeoStore {
  #document: ArchDocument
  #undoStack: Snapshot[] = []
  #redoStack: Snapshot[] = []

  constructor(document?: ArchDocument) {
    const initial = document ?? emptyArchDocument()
    const issues = validateArchDocument(initial)
    if (hasGeoErrors(issues)) {
      throw new GeoStoreError('geo-invalid-document', validationMessage('初始文档', issues), {
        issues,
      })
    }
    this.#document = cloneArchDocument(initial)
  }

  /** 深拷贝：调用方改返回值不会影响内部状态与历史快照。 */
  get document(): ArchDocument {
    return cloneArchDocument(this.#document)
  }

  get history(): GeoHistoryState {
    const undo = this.#undoStack[this.#undoStack.length - 1]
    const redo = this.#redoStack[this.#redoStack.length - 1]
    const state: GeoHistoryState = {
      canUndo: undo !== undefined,
      canRedo: redo !== undefined,
      depth: this.#undoStack.length,
    }
    if (undo !== undefined) state.undoLabel = undo.label
    if (redo !== undefined) state.redoLabel = redo.label
    return state
  }

  // ─────────────────────────── 图层 ───────────────────────────

  createLayer(input: CreateLayerInput): GeoLayerId {
    const id = nextLayerId(this.#document.counters)
    // 先查父层：不存在时给 geo-layer-not-found（404），而不是让校验器报成
    // geo-layer-ref-missing 这种“文档坏了”的错误。
    if (input.parentId !== undefined) this.#requireLayer(input.parentId)
    const layer: LayerDef = {
      id,
      name: input.name,
      visible: input.visible ?? true,
      locked: input.locked ?? false,
      order: input.order ?? nextLayerOrder(this.#document),
    }
    if (input.color !== undefined) layer.color = input.color
    if (input.parentId !== undefined) layer.parentId = input.parentId
    this.#commit('创建图层', (document) => ({
      ...document,
      layers: [...document.layers, layer],
      counters: withLayerCounterBumped(document.counters),
    }))
    return id
  }

  updateLayer(id: GeoLayerId, patch: UpdateLayerPatch): void {
    const target = this.#requireLayer(id)
    if (patch.parentId !== undefined) {
      if (patch.parentId === id) {
        throw new GeoStoreError('geo-layer-cycle', `图层 ${id} 不能把自己作为父图层`, {
          layerId: id,
        })
      }
      this.#requireLayer(patch.parentId)
    }
    const next: LayerDef = {
      id: target.id,
      name: patch.name ?? target.name,
      visible: patch.visible ?? target.visible,
      locked: patch.locked ?? target.locked,
      order: patch.order ?? target.order,
    }
    const color = patch.color ?? target.color
    if (color !== undefined) next.color = color
    const parentId = patch.parentId ?? target.parentId
    if (parentId !== undefined) next.parentId = parentId
    // 跨层成环由 `#commit` 的全量校验兜住（geo-layer-cycle → 400）。
    this.#commit('更新图层', (document) => ({
      ...document,
      layers: document.layers.map((layer) => (layer.id === id ? next : layer)),
    }))
  }

  setCurrentLayer(id: GeoLayerId): void {
    this.#requireLayer(id)
    this.#commit('切换当前图层', (document) => ({ ...document, currentLayerId: id }))
  }

  /**
   * 删除图层：不删对象。
   *
   * 规则顺序：最后一层 → 当前层 → 有对象没 moveTo。默认图层**没有**特殊保护，
   * 同样受前两条约束。删除时把直接子层的 parentId 提升到被删层的父层（或根），
   * 否则会留下悬空父引用、让整份文档校验失败。
   */
  deleteLayer(
    id: GeoLayerId,
    options?: DeleteLayerOptions,
  ): { deleted: GeoLayerId; moved: GeoObjectId[] } {
    const target = this.#requireLayer(id)
    if (this.#document.layers.length <= 1) {
      throw new GeoStoreError('geo-layer-last', `图层 ${id} 是文档中最后一个图层，不能删除`, {
        layerId: id,
      })
    }
    if (this.#document.currentLayerId === id) {
      throw new GeoStoreError(
        'geo-layer-current',
        `图层 ${id} 是当前图层，不能删除；请先切换到其它图层`,
        { layerId: id },
      )
    }
    const moveTo = options?.moveTo
    if (moveTo !== undefined) {
      if (moveTo === id) {
        throw new GeoStoreError('geo-layer-invalid', `moveTo 不能是被删除的图层 ${id}`, {
          layerId: id,
        })
      }
      this.#requireLayer(moveTo)
    }
    const moved = this.#document.objects
      .filter((object) => object.layerId === id)
      .map((object) => object.id)
    if (moved.length > 0 && moveTo === undefined) {
      throw new GeoStoreError(
        'geo-layer-in-use',
        `图层 ${id} 上还有 ${moved.length} 个对象（${moved.join(', ')}），不能删除；` +
          '请用 moveTo 指定迁移图层，或先移动这些对象',
        { layerId: id, objectIds: moved },
      )
    }
    const movedSet = new Set(moved)
    const parentId = target.parentId
    this.#commit('删除图层', (document) => ({
      ...document,
      layers: document.layers
        .filter((layer) => layer.id !== id)
        .map((layer) => (layer.parentId === id ? withParentId(layer, parentId) : layer)),
      objects:
        moveTo === undefined
          ? document.objects
          : document.objects.map((object) =>
              movedSet.has(object.id) ? withLayerId(object, moveTo) : object,
            ),
    }))
    return { deleted: id, moved }
  }

  /**
   * 批量改图层归属：一次 undo。返回去重后的对象 id（按入参顺序）。
   * 空列表是幂等空操作——不产生“什么都没改”的撤销条目。
   */
  assignLayer(objectIds: readonly GeoObjectId[], layerId: GeoLayerId): GeoObjectId[] {
    this.#requireLayer(layerId)
    const assigned: GeoObjectId[] = []
    const seen = new Set<GeoObjectId>()
    for (const objectId of objectIds) {
      this.#require(objectId)
      if (seen.has(objectId)) continue
      seen.add(objectId)
      assigned.push(objectId)
    }
    if (assigned.length === 0) return []
    const assignedSet = new Set(assigned)
    this.#commit('移动对象到图层', (document) => ({
      ...document,
      objects: document.objects.map((object) =>
        assignedSet.has(object.id) ? withLayerId(object, layerId) : object,
      ),
    }))
    return assigned
  }

  // ─────────────────────────── 对象 ───────────────────────────

  /**
   * 批量创建：所有对象在**一次** `#commit` 里写入，因此只产生一条 undo。
   *
   * 入参按顺序分配 id（各自计数器连续递增，和逐条创建结果一致）；任一对象
   * 不合法（缺引用、几何退化、trimmed/offset 的 source 类型不符…）时整批回滚：
   * `#commit` 在不可变副本上全量校验，失败不触碰 `#document` 与历史栈。
   *
   * 空数组是幂等空操作：不产生“什么都没改”的撤销条目（与 `assignLayer` 同口径）。
   */
  createObjects(inputs: readonly GeoObjectCreateInput[]): GeoObjectId[] {
    if (inputs.length === 0) return []
    const layerId = this.#document.currentLayerId
    let counters = this.#document.counters
    const definitions: GeoObjectDef[] = []
    const ids: GeoObjectId[] = []
    for (const input of inputs) {
      const id = nextGeoObjectId(input.kind, counters)
      definitions.push(buildCreateDefinition(input, id, layerId))
      ids.push(id)
      counters = withCounterBumped(counters, input.kind)
    }
    this.#commit('批量创建几何对象', (document) => ({
      ...document,
      objects: [...document.objects, ...definitions],
      counters,
    }))
    return ids
  }

  createPoint(point: Vec3, style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('point', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoPointDef =
      normalized === undefined
        ? { kind: 'point', id, layerId: this.#document.currentLayerId, point: cloneVec(point) }
        : {
            kind: 'point',
            id,
            layerId: this.#document.currentLayerId,
            point: cloneVec(point),
            style: normalized,
          }
    this.#commit('创建点', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'point'),
    }))
    return id
  }

  updatePoint(
    id: GeoObjectId,
    patch: { point?: Vec3; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'point') throw kindMismatch(id, '点')
    const point = patch.point === undefined ? target.point : cloneVec(patch.point)
    const style = mergeStyle(target.style, patch.style)
    const def: GeoPointDef =
      style === undefined
        ? { kind: 'point', id, layerId: target.layerId, point }
        : { kind: 'point', id, layerId: target.layerId, point, style }
    this.#commit('更新点', (document) => replaceObject(document, id, def))
  }

  createLine(start: GeoObjectId, end: GeoObjectId, style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('line', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoLineDef =
      normalized === undefined
        ? { kind: 'line', id, layerId: this.#document.currentLayerId, start, end }
        : {
            kind: 'line',
            id,
            layerId: this.#document.currentLayerId,
            start,
            end,
            style: normalized,
          }
    this.#commit('创建线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'line'),
    }))
    return id
  }

  updateLine(
    id: GeoObjectId,
    patch: { start?: GeoObjectId; end?: GeoObjectId; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'line') throw kindMismatch(id, '线')
    const style = mergeStyle(target.style, patch.style)
    const start = patch.start ?? target.start
    const end = patch.end ?? target.end
    const def: GeoLineDef =
      style === undefined
        ? { kind: 'line', id, layerId: target.layerId, start, end }
        : { kind: 'line', id, layerId: target.layerId, start, end, style }
    this.#commit('更新线', (document) => replaceObject(document, id, def))
  }

  createPolyline(
    points: readonly GeoObjectId[],
    closed = false,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('polyline', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoPolylineDef =
      normalized === undefined
        ? {
            kind: 'polyline',
            id,
            layerId: this.#document.currentLayerId,
            points: [...points],
            closed,
          }
        : {
            kind: 'polyline',
            id,
            layerId: this.#document.currentLayerId,
            points: [...points],
            closed,
            style: normalized,
          }
    this.#commit('创建折线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'polyline'),
    }))
    return id
  }

  updatePolyline(
    id: GeoObjectId,
    patch: { points?: readonly GeoObjectId[]; closed?: boolean; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'polyline') throw kindMismatch(id, '折线')
    const style = mergeStyle(target.style, patch.style)
    const points = patch.points === undefined ? target.points : [...patch.points]
    const closed = patch.closed ?? target.closed
    const def: GeoPolylineDef =
      style === undefined
        ? { kind: 'polyline', id, layerId: target.layerId, points, closed }
        : { kind: 'polyline', id, layerId: target.layerId, points, closed, style }
    this.#commit('更新折线', (document) => replaceObject(document, id, def))
  }

  createPlanarSurface(
    origin: GeoObjectId,
    u: GeoObjectId,
    v: GeoObjectId,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('planar-surface', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoPlanarSurfaceDef =
      normalized === undefined
        ? {
            kind: 'planar-surface',
            id,
            layerId: this.#document.currentLayerId,
            origin,
            u,
            v,
          }
        : {
            kind: 'planar-surface',
            id,
            layerId: this.#document.currentLayerId,
            origin,
            u,
            v,
            style: normalized,
          }
    this.#commit('创建面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'planar-surface'),
    }))
    return id
  }

  updatePlanarSurface(
    id: GeoObjectId,
    patch: {
      origin?: GeoObjectId
      u?: GeoObjectId
      v?: GeoObjectId
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'planar-surface') throw kindMismatch(id, '平面')
    const style = mergeStyle(target.style, patch.style)
    const origin = patch.origin ?? target.origin
    const u = patch.u ?? target.u
    const v = patch.v ?? target.v
    const def: GeoPlanarSurfaceDef =
      style === undefined
        ? { kind: 'planar-surface', id, layerId: target.layerId, origin, u, v }
        : { kind: 'planar-surface', id, layerId: target.layerId, origin, u, v, style }
    this.#commit('更新面', (document) => replaceObject(document, id, def))
  }

  // ─────────────────────── 生成曲面（P172） ───────────────────────
  //
  // 五种生成曲面共用 `counters.surface` 与 `sf-` 前缀；写路径与其他对象一样，
  // 一次公开写 = 构造完整定义 → 全量校验 → 一条 undo，失败零写入。
  // 曲面之间不互相引用（M3 不做修剪/布尔），引用只到 point。

  createExtrudeSurface(
    profile: readonly GeoObjectId[],
    vector: Vec3,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('extrude-surface', this.#document.counters)
    const def = withStyle<GeoExtrudeSurfaceDef>(
      {
        kind: 'extrude-surface',
        id,
        layerId: this.#document.currentLayerId,
        profile: cloneRefs(profile),
        vector: cloneVec(vector),
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建拉伸曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'extrude-surface'),
    }))
    return id
  }

  updateExtrudeSurface(
    id: GeoObjectId,
    patch: {
      profile?: readonly GeoObjectId[]
      vector?: Vec3
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'extrude-surface') throw kindMismatch(id, '拉伸曲面')
    const def = withStyle<GeoExtrudeSurfaceDef>(
      {
        kind: 'extrude-surface',
        id,
        layerId: target.layerId,
        profile: patch.profile === undefined ? cloneRefs(target.profile) : cloneRefs(patch.profile),
        vector: patch.vector === undefined ? target.vector : cloneVec(patch.vector),
      },
      mergeStyle(target.style, patch.style),
    )
    this.#commit('更新拉伸曲面', (document) => replaceObject(document, id, def))
  }

  createRevolveSurface(
    profile: readonly GeoObjectId[],
    axisOrigin: Vec3,
    axisDirection: Vec3,
    angle: number,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('revolve-surface', this.#document.counters)
    const def = withStyle<GeoRevolveSurfaceDef>(
      {
        kind: 'revolve-surface',
        id,
        layerId: this.#document.currentLayerId,
        profile: cloneRefs(profile),
        axisOrigin: cloneVec(axisOrigin),
        axisDirection: cloneVec(axisDirection),
        angle,
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建旋转曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'revolve-surface'),
    }))
    return id
  }

  updateRevolveSurface(
    id: GeoObjectId,
    patch: {
      profile?: readonly GeoObjectId[]
      axisOrigin?: Vec3
      axisDirection?: Vec3
      angle?: number
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'revolve-surface') throw kindMismatch(id, '旋转曲面')
    const def = withStyle<GeoRevolveSurfaceDef>(
      {
        kind: 'revolve-surface',
        id,
        layerId: target.layerId,
        profile: patch.profile === undefined ? cloneRefs(target.profile) : cloneRefs(patch.profile),
        axisOrigin: patch.axisOrigin === undefined ? target.axisOrigin : cloneVec(patch.axisOrigin),
        axisDirection:
          patch.axisDirection === undefined ? target.axisDirection : cloneVec(patch.axisDirection),
        angle: patch.angle ?? target.angle,
      },
      mergeStyle(target.style, patch.style),
    )
    this.#commit('更新旋转曲面', (document) => replaceObject(document, id, def))
  }

  createLoftSurface(
    sections: readonly (readonly GeoObjectId[])[],
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('loft-surface', this.#document.counters)
    const def = withStyle<GeoLoftSurfaceDef>(
      {
        kind: 'loft-surface',
        id,
        layerId: this.#document.currentLayerId,
        sections: cloneRefLists(sections),
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建放样曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'loft-surface'),
    }))
    return id
  }

  updateLoftSurface(
    id: GeoObjectId,
    patch: {
      sections?: readonly (readonly GeoObjectId[])[]
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'loft-surface') throw kindMismatch(id, '放样曲面')
    const def = withStyle<GeoLoftSurfaceDef>(
      {
        kind: 'loft-surface',
        id,
        layerId: target.layerId,
        sections:
          patch.sections === undefined ? cloneRefLists(target.sections) : cloneRefLists(patch.sections),
      },
      mergeStyle(target.style, patch.style),
    )
    this.#commit('更新放样曲面', (document) => replaceObject(document, id, def))
  }

  createSweepSurface(
    profile: readonly GeoObjectId[],
    path: readonly GeoObjectId[],
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('sweep-surface', this.#document.counters)
    const def = withStyle<GeoSweepSurfaceDef>(
      {
        kind: 'sweep-surface',
        id,
        layerId: this.#document.currentLayerId,
        profile: cloneRefs(profile),
        path: cloneRefs(path),
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建扫掠曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'sweep-surface'),
    }))
    return id
  }

  updateSweepSurface(
    id: GeoObjectId,
    patch: {
      profile?: readonly GeoObjectId[]
      path?: readonly GeoObjectId[]
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'sweep-surface') throw kindMismatch(id, '扫掠曲面')
    const def = withStyle<GeoSweepSurfaceDef>(
      {
        kind: 'sweep-surface',
        id,
        layerId: target.layerId,
        profile: patch.profile === undefined ? cloneRefs(target.profile) : cloneRefs(patch.profile),
        path: patch.path === undefined ? cloneRefs(target.path) : cloneRefs(patch.path),
      },
      mergeStyle(target.style, patch.style),
    )
    this.#commit('更新扫掠曲面', (document) => replaceObject(document, id, def))
  }

  createPatchSurface(
    boundaries: readonly (readonly GeoObjectId[])[],
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('patch-surface', this.#document.counters)
    const def = withStyle<GeoPatchSurfaceDef>(
      {
        kind: 'patch-surface',
        id,
        layerId: this.#document.currentLayerId,
        boundaries: cloneRefLists(boundaries),
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建 patch 曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'patch-surface'),
    }))
    return id
  }

  updatePatchSurface(
    id: GeoObjectId,
    patch: {
      boundaries?: readonly (readonly GeoObjectId[])[]
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'patch-surface') throw kindMismatch(id, 'patch 曲面')
    const def = withStyle<GeoPatchSurfaceDef>(
      {
        kind: 'patch-surface',
        id,
        layerId: target.layerId,
        boundaries:
          patch.boundaries === undefined
            ? cloneRefLists(target.boundaries)
            : cloneRefLists(patch.boundaries),
      },
      mergeStyle(target.style, patch.style),
    )
    this.#commit('更新 patch 曲面', (document) => replaceObject(document, id, def))
  }

  createCircle(
    center: GeoObjectId,
    normal: Vec3,
    radius: number,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('circle', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoCircleDef =
      normalized === undefined
        ? {
            kind: 'circle',
            id,
            layerId: this.#document.currentLayerId,
            center,
            normal: cloneVec(normal),
            radius,
          }
        : {
            kind: 'circle',
            id,
            layerId: this.#document.currentLayerId,
            center,
            normal: cloneVec(normal),
            radius,
            style: normalized,
          }
    this.#commit('创建圆', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'circle'),
    }))
    return id
  }

  updateCircle(
    id: GeoObjectId,
    patch: { center?: GeoObjectId; normal?: Vec3; radius?: number; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'circle') throw kindMismatch(id, '圆')
    const style = mergeStyle(target.style, patch.style)
    const center = patch.center ?? target.center
    const normal = patch.normal === undefined ? target.normal : cloneVec(patch.normal)
    const radius = patch.radius ?? target.radius
    const def: GeoCircleDef =
      style === undefined
        ? { kind: 'circle', id, layerId: target.layerId, center, normal, radius }
        : { kind: 'circle', id, layerId: target.layerId, center, normal, radius, style }
    this.#commit('更新圆', (document) => replaceObject(document, id, def))
  }

  createArc(
    start: GeoObjectId,
    through: GeoObjectId,
    end: GeoObjectId,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('arc', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoArcDef =
      normalized === undefined
        ? {
            kind: 'arc',
            id,
            layerId: this.#document.currentLayerId,
            start,
            through,
            end,
          }
        : {
            kind: 'arc',
            id,
            layerId: this.#document.currentLayerId,
            start,
            through,
            end,
            style: normalized,
          }
    this.#commit('创建弧', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'arc'),
    }))
    return id
  }

  updateArc(
    id: GeoObjectId,
    patch: {
      start?: GeoObjectId
      through?: GeoObjectId
      end?: GeoObjectId
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'arc') throw kindMismatch(id, '弧')
    const style = mergeStyle(target.style, patch.style)
    const start = patch.start ?? target.start
    const through = patch.through ?? target.through
    const end = patch.end ?? target.end
    const def: GeoArcDef =
      style === undefined
        ? { kind: 'arc', id, layerId: target.layerId, start, through, end }
        : { kind: 'arc', id, layerId: target.layerId, start, through, end, style }
    this.#commit('更新弧', (document) => replaceObject(document, id, def))
  }

  createEllipse(
    center: GeoObjectId,
    normal: Vec3,
    majorRadius: number,
    minorRadius: number,
    rotation = 0,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('ellipse', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoEllipseDef =
      normalized === undefined
        ? {
            kind: 'ellipse',
            id,
            layerId: this.#document.currentLayerId,
            center,
            normal: cloneVec(normal),
            majorRadius,
            minorRadius,
            rotation,
          }
        : {
            kind: 'ellipse',
            id,
            layerId: this.#document.currentLayerId,
            center,
            normal: cloneVec(normal),
            majorRadius,
            minorRadius,
            rotation,
            style: normalized,
          }
    this.#commit('创建椭圆', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'ellipse'),
    }))
    return id
  }

  updateEllipse(
    id: GeoObjectId,
    patch: {
      center?: GeoObjectId
      normal?: Vec3
      majorRadius?: number
      minorRadius?: number
      rotation?: number
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'ellipse') throw kindMismatch(id, '椭圆')
    const style = mergeStyle(target.style, patch.style)
    const center = patch.center ?? target.center
    const normal = patch.normal === undefined ? target.normal : cloneVec(patch.normal)
    const majorRadius = patch.majorRadius ?? target.majorRadius
    const minorRadius = patch.minorRadius ?? target.minorRadius
    const rotation = patch.rotation ?? target.rotation
    const def: GeoEllipseDef =
      style === undefined
        ? {
            kind: 'ellipse',
            id,
            layerId: target.layerId,
            center,
            normal,
            majorRadius,
            minorRadius,
            rotation,
          }
        : {
            kind: 'ellipse',
            id,
            layerId: target.layerId,
            center,
            normal,
            majorRadius,
            minorRadius,
            rotation,
            style,
          }
    this.#commit('更新椭圆', (document) => replaceObject(document, id, def))
  }

  createSpline(
    fitPoints: readonly GeoObjectId[],
    closed = false,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('spline', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoSplineDef =
      normalized === undefined
        ? {
            kind: 'spline',
            id,
            layerId: this.#document.currentLayerId,
            fitPoints: [...fitPoints],
            closed,
          }
        : {
            kind: 'spline',
            id,
            layerId: this.#document.currentLayerId,
            fitPoints: [...fitPoints],
            closed,
            style: normalized,
          }
    this.#commit('创建样条', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'spline'),
    }))
    return id
  }

  updateSpline(
    id: GeoObjectId,
    patch: {
      fitPoints?: readonly GeoObjectId[]
      closed?: boolean
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'spline') throw kindMismatch(id, '样条')
    const style = mergeStyle(target.style, patch.style)
    const fitPoints =
      patch.fitPoints === undefined ? target.fitPoints : [...patch.fitPoints]
    const closed = patch.closed ?? target.closed
    const def: GeoSplineDef =
      style === undefined
        ? { kind: 'spline', id, layerId: target.layerId, fitPoints, closed }
        : { kind: 'spline', id, layerId: target.layerId, fitPoints, closed, style }
    this.#commit('更新样条', (document) => replaceObject(document, id, def))
  }

  // ─────────────────── 文档曲线编辑（P173） ───────────────────
  //
  // 修剪/偏移曲线把内核结果落成可保存的文档对象：source 是另一条曲线，
  // 语义（start/end 归一化参数、distance 正=外扩）与 M2b 内核完全一致。
  // `update` 有意**不接受 source**：引用关系只在创建时确定，从结构上排除成环；
  // 与内核一样，一次公开写 = 一条 undo，校验失败零写入。

  createTrimmedCurve(
    source: GeoObjectId,
    start: number,
    end: number,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('trimmed-curve', this.#document.counters)
    const def = withStyle<GeoTrimmedCurveDef>(
      {
        kind: 'trimmed-curve',
        id,
        layerId: this.#document.currentLayerId,
        source,
        start,
        end,
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建修剪曲线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'trimmed-curve'),
    }))
    return id
  }

  /**
   * 更新修剪参数/样式。`source` 不在 patch 里：改来源等于换一条曲线，而且可能
   * 成环；要换来源请删掉重建（引用保护会让调用方先处理下游）。
   */
  updateTrimmedCurve(
    id: GeoObjectId,
    patch: { start?: number; end?: number; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'trimmed-curve') throw kindMismatch(id, '修剪曲线')
    const def = withStyle<GeoTrimmedCurveDef>(
      {
        kind: 'trimmed-curve',
        id,
        layerId: target.layerId,
        source: target.source,
        start: patch.start ?? target.start,
        end: patch.end ?? target.end,
      },
      mergeStyle(target.style, patch.style),
    )
    this.#commit('更新修剪曲线', (document) => replaceObject(document, id, def))
  }

  createOffsetCurve(
    source: GeoObjectId,
    distance: number,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('offset-curve', this.#document.counters)
    const def = withStyle<GeoOffsetCurveDef>(
      {
        kind: 'offset-curve',
        id,
        layerId: this.#document.currentLayerId,
        source,
        distance,
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建偏移曲线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'offset-curve'),
    }))
    return id
  }

  /** 更新偏移距离/样式；`distance` 必须有限且非零（0 就是源曲线）。 */
  updateOffsetCurve(
    id: GeoObjectId,
    patch: { distance?: number; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'offset-curve') throw kindMismatch(id, '偏移曲线')
    const def = withStyle<GeoOffsetCurveDef>(
      {
        kind: 'offset-curve',
        id,
        layerId: target.layerId,
        source: target.source,
        distance: patch.distance ?? target.distance,
      },
      mergeStyle(target.style, patch.style),
    )
    this.#commit('更新偏移曲线', (document) => replaceObject(document, id, def))
  }

  // ─────────────────────── 三角网格（P176/M5b） ───────────────────────
  //
  // 文档里的网格是 base64 字节；这里收 TypedArray、写闸门前统一用 `encodeMesh`
  // 重新编码，因此 `triangleCount` / `vertexCount` 永远由实际数组长度推出，
  // 调用方伪造的计数不可能落进文档。一次公开写 = 一条 undo，校验失败零写入。

  /** 新建网格；id 是 `ms-N`，共用 `counters.mesh`。 */
  createMesh(input: GeoMeshInput, style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('mesh', this.#document.counters)
    const encoded = encodeMesh(input.positions, input.indices, input.normals)
    const def = withStyle<GeoMeshDef>(
      { kind: 'mesh', id, layerId: this.#document.currentLayerId, ...encoded },
      mergeStyle(undefined, style),
    )
    this.#commit('创建网格', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'mesh'),
    }))
    return id
  }

  /**
   * 更新网格几何/样式：先解码现有 base64，再合并补丁、重新编码、全量校验。
   *
   * 语义见 {@link UpdateMeshPatch}；只改 style 时也应走这里，保证“一次公开写
   * = 一条 undo”的口径与其它对象一致。
   */
  updateMesh(id: GeoObjectId, patch: UpdateMeshPatch): void {
    const target = this.#require(id)
    if (target.kind !== 'mesh') throw kindMismatch(id, '网格')
    const decoded = decodeMeshDef(target)
    const positions = patch.positions ?? decoded.positions
    const indices = patch.indices ?? decoded.indices
    const vertexCount = Math.floor(positions.length / 3)

    let normals: Float32Array | undefined
    if ('normals' in patch) {
      normals = patch.normals
    } else if (vertexCount === target.vertexCount) {
      // 顶点数没变才保留原法向；变了旧法向长度必然不匹配，交给补丁决定。
      normals = decoded.normals
    }

    const encoded = encodeMesh(positions, indices, normals)
    const def = withStyle<GeoMeshDef>(
      { kind: 'mesh', id, layerId: target.layerId, ...encoded },
      mergeStyle(target.style, patch.style),
    )
    this.#commit('更新网格', (document) => replaceObject(document, id, def))
  }

  deleteObject(id: GeoObjectId, options?: { force?: boolean }): { deleted: GeoObjectId[] } {
    this.#require(id)
    const referrers = referrersOf(this.#document, id)
    const force = options?.force === true
    if (referrers.length > 0 && !force) {
      throw new GeoStoreError(
        'geo-in-use',
        `几何对象 ${id} 仍被 ${referrers.length} 个对象引用，不能删除；请先删除引用它的对象，或使用级联删除`,
        { referrers },
      )
    }
    const deleted: GeoObjectId[] = []
    if (force) this.#collectCascade(id, deleted)
    else deleted.push(id)
    const removeSet = new Set(deleted)
    this.#commit('删除几何对象', (document) => ({
      ...document,
      objects: document.objects.filter((object) => !removeSet.has(object.id)),
    }))
    return { deleted }
  }

  // ─────────────────────────── 历史 / 持久化 ───────────────────────────

  undo(): void {
    const entry = this.#undoStack.pop()
    if (entry === undefined) return
    this.#redoStack.push({ label: entry.label, document: cloneArchDocument(this.#document) })
    this.#document = cloneArchDocument(entry.document)
  }

  redo(): void {
    const entry = this.#redoStack.pop()
    if (entry === undefined) return
    this.#undoStack.push({ label: entry.label, document: cloneArchDocument(this.#document) })
    if (this.#undoStack.length > HISTORY_LIMIT) this.#undoStack.shift()
    this.#document = cloneArchDocument(entry.document)
  }

  /**
   * 用一份外部文档整体替换当前文档（3dm 导入等“换文档”入口）。
   *
   * 语义：校验通过才写入、一次替换、清空两个历史栈。导入不是一次可撤销的
   * 编辑——旧文档已经不存在，把它压进撤销栈只会让“撤销”跳回另一份文档。
   *
   * 为什么不让调用方自己 `new GeoStore(...)`：撤销历史属于会话，替换必须
   * 发生在同一个 store 上，HTTP 的 `/api/geo/state` 才能继续读到新文档。
   *
   * 失败时抛 `geo-invalid-document`，当前文档与历史都不动（零写入）。
   */
  replaceDocument(document: ArchDocument): void {
    const parsed = parseArchDocument(document)
    if (!parsed.ok) {
      throw new GeoStoreError('geo-invalid-document', validationMessage('替换文档', parsed.issues), {
        issues: parsed.issues,
      })
    }
    this.#document = parsed.document
    this.#undoStack = []
    this.#redoStack = []
  }

  /**
   * 载入文档：校验通过后替换并清空历史；load 本身不进入撤销栈。
   * v1 文档经 `parseArchDocument` 迁移为 v2 后载入（打开旧文件的兼容入口）。
   *
   * 实现委托 `replaceDocument`：两者行为必须完全一致，复制一份“校验 → 替换
   * → 清历史”只会让日后的修改漂移。
   */
  load(document: ArchDocument): void {
    this.replaceDocument(document)
  }

  toJSON(): ArchDocument {
    return this.document
  }

  #require(id: GeoObjectId): GeoObjectDef {
    const object = findGeoObject(this.#document, id)
    if (object === undefined) {
      throw new GeoStoreError('geo-not-found', `未找到几何对象 ${id}`)
    }
    return object
  }

  #requireLayer(id: GeoLayerId): LayerDef {
    const layer = findLayer(this.#document, id)
    if (layer === undefined) {
      throw new GeoStoreError('geo-layer-not-found', `未找到图层 ${id}`, { layerId: id })
    }
    return layer
  }

  /** 级联收集：引用者先删、被引用者后删；M1 引用图无环，但仍用 seen 防御。 */
  #collectCascade(id: GeoObjectId, deleted: GeoObjectId[]): void {
    if (deleted.includes(id)) return
    for (const referrer of referrersOf(this.#document, id)) {
      this.#collectCascade(referrer.id, deleted)
    }
    deleted.push(id)
  }

  /**
   * 写操作的唯一入口：先在不可变副本上构造，再整体校验；失败时
   * `#document` 与两个历史栈都未被触碰，保证零写入。
   *
   * 校验失败时把“图层字段类”问题翻译成具体错误码（HTTP 归 400/404），
   * 其余归 `geo-invalid-document`（422）；这样一个入口就能同时服务对象写与图层写。
   */
  #commit(label: string, build: (document: ArchDocument) => ArchDocument): void {
    const next = build(this.#document)
    const issues = validateArchDocument(next)
    if (hasGeoErrors(issues)) {
      for (const issue of issues) {
        if (!isLayerContractCode(issue.code)) continue
        throw new GeoStoreError(issue.code, issue.message, { issues })
      }
      throw new GeoStoreError('geo-invalid-document', validationMessage(`${label}后文档`, issues), {
        issues,
      })
    }
    this.#undoStack.push({ label, document: cloneArchDocument(this.#document) })
    if (this.#undoStack.length > HISTORY_LIMIT) this.#undoStack.shift()
    this.#redoStack.length = 0
    this.#document = next
  }
}
