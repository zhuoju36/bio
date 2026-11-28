/**
 * 建筑几何文档的**存储层**：所有写操作都按“构造新文档 → 全量校验 → 快照入栈”
 * 的顺序执行，校验不过就零写入。撤销栈保存的是完整文档快照，因此 undo/redo
 * 能还原 id、计数器与引用关系，而不需要为每种对象写反向操作。
 */

import {
  cloneArchDocument,
  emptyArchDocument,
  findGeoObject,
  hasGeoErrors,
  nextGeoObjectId,
  parseArchDocument,
  referrersOf,
  validateArchDocument,
  withCounterBumped,
} from '@zhuoju36/bio-geo'
import type {
  ArchDocument,
  GeoArcDef,
  GeoCircleDef,
  GeoEllipseDef,
  GeoIssue,
  GeoLineDef,
  GeoObjectDef,
  GeoObjectId,
  GeoPlanarSurfaceDef,
  GeoPointDef,
  GeoPolylineDef,
  GeoSplineDef,
  GeoStyle,
  Vec3,
} from '@zhuoju36/bio-geo'

export type GeoStoreErrorCode =
  | 'geo-not-found'
  | 'geo-in-use'
  | 'geo-invalid-document'
  /** 预留：M1 尚未实现锁定语义，等 UI 的锁定/解锁交互落地后再启用。 */
  | 'geo-locked'

export class GeoStoreError extends Error {
  readonly code: GeoStoreErrorCode
  readonly issues?: GeoIssue[]
  readonly referrers?: GeoObjectDef[]

  constructor(
    code: GeoStoreErrorCode,
    message: string,
    options?: { issues?: GeoIssue[]; referrers?: GeoObjectDef[] },
  ) {
    super(message)
    this.name = 'GeoStoreError'
    this.code = code
    if (options?.issues !== undefined) this.issues = options.issues
    if (options?.referrers !== undefined) this.referrers = options.referrers
  }
}

export interface GeoHistoryState {
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  redoLabel?: string
  depth: number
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

  createPoint(point: Vec3, style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('point', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoPointDef =
      normalized === undefined
        ? { kind: 'point', id, point: cloneVec(point) }
        : { kind: 'point', id, point: cloneVec(point), style: normalized }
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
        ? { kind: 'point', id, point }
        : { kind: 'point', id, point, style }
    this.#commit('更新点', (document) => replaceObject(document, id, def))
  }

  createLine(start: GeoObjectId, end: GeoObjectId, style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('line', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoLineDef =
      normalized === undefined
        ? { kind: 'line', id, start, end }
        : { kind: 'line', id, start, end, style: normalized }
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
        ? { kind: 'line', id, start, end }
        : { kind: 'line', id, start, end, style }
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
        ? { kind: 'polyline', id, points: [...points], closed }
        : { kind: 'polyline', id, points: [...points], closed, style: normalized }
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
        ? { kind: 'polyline', id, points, closed }
        : { kind: 'polyline', id, points, closed, style }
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
        ? { kind: 'planar-surface', id, origin, u, v }
        : { kind: 'planar-surface', id, origin, u, v, style: normalized }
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
        ? { kind: 'planar-surface', id, origin, u, v }
        : { kind: 'planar-surface', id, origin, u, v, style }
    this.#commit('更新面', (document) => replaceObject(document, id, def))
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
        ? { kind: 'circle', id, center, normal: cloneVec(normal), radius }
        : { kind: 'circle', id, center, normal: cloneVec(normal), radius, style: normalized }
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
        ? { kind: 'circle', id, center, normal, radius }
        : { kind: 'circle', id, center, normal, radius, style }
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
        ? { kind: 'arc', id, start, through, end }
        : { kind: 'arc', id, start, through, end, style: normalized }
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
        ? { kind: 'arc', id, start, through, end }
        : { kind: 'arc', id, start, through, end, style }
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
        ? { kind: 'ellipse', id, center, normal: cloneVec(normal), majorRadius, minorRadius, rotation }
        : {
            kind: 'ellipse',
            id,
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
        ? { kind: 'ellipse', id, center, normal, majorRadius, minorRadius, rotation }
        : { kind: 'ellipse', id, center, normal, majorRadius, minorRadius, rotation, style }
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
        ? { kind: 'spline', id, fitPoints: [...fitPoints], closed }
        : { kind: 'spline', id, fitPoints: [...fitPoints], closed, style: normalized }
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
        ? { kind: 'spline', id, fitPoints, closed }
        : { kind: 'spline', id, fitPoints, closed, style }
    this.#commit('更新样条', (document) => replaceObject(document, id, def))
  }

  deleteObject(id: GeoObjectId, options?: { force?: boolean }): { deleted: GeoObjectId[] } {    this.#require(id)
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

  /** 载入文档：校验通过后替换并清空历史；load 本身不进入撤销栈。 */
  load(document: ArchDocument): void {
    const parsed = parseArchDocument(document)
    if (!parsed.ok) {
      throw new GeoStoreError('geo-invalid-document', validationMessage('载入文档', parsed.issues), {
        issues: parsed.issues,
      })
    }
    this.#document = parsed.document
    this.#undoStack = []
    this.#redoStack = []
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
   */
  #commit(label: string, build: (document: ArchDocument) => ArchDocument): void {
    const next = build(this.#document)
    const issues = validateArchDocument(next)
    if (hasGeoErrors(issues)) {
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
