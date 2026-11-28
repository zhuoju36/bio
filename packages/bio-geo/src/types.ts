/**
 * 三维几何对象层的**唯一契约**：文档结构、对象定义、样式与计数器。
 *
 * 这一层刻意不依赖 DOM / Node / OCCT / cordis：内核 worker、HTTP 路由和
 * cad3d 客户端都从这里取类型，序列化格式才能保持一致。字段名一旦发布就是
 * 外部协议的一部分，改动必须同步升级 `version`。
 */

/** 米制坐标（右手系，单位 m）。 */
export type Vec3 = readonly [number, number, number]

/** 形如 `pt-1` / `cv-1` / `sf-1`；前缀由对象类型决定。 */
export type GeoObjectId = string

export type GeoObjectKind = 'point' | 'line' | 'polyline' | 'planar-surface'

export interface GeoStyle {
  name?: string
  color?: string
  visible?: boolean
  locked?: boolean
  group?: string
}

export interface GeoPointDef {
  kind: 'point'
  id: GeoObjectId
  point: Vec3
  style?: GeoStyle
}

/** 引用两个点；端点不得是同一个点，也不得在容差内重合。 */
export interface GeoLineDef {
  kind: 'line'
  id: GeoObjectId
  start: GeoObjectId
  end: GeoObjectId
  style?: GeoStyle
}

/**
 * 引用一串点。`closed` 表示首尾自动闭合，**不要**在 `points` 里重复第一个点，
 * 否则会被校验判为重复点。
 */
export interface GeoPolylineDef {
  kind: 'polyline'
  id: GeoObjectId
  points: readonly GeoObjectId[]
  closed: boolean
  style?: GeoStyle
}

/**
 * 平行四边形：origin、origin+u、origin+u+v、origin+v。
 * `u` / `v` 是**点引用**（向量 = 该点 − origin），不是向量本身。
 */
export interface GeoPlanarSurfaceDef {
  kind: 'planar-surface'
  id: GeoObjectId
  origin: GeoObjectId
  u: GeoObjectId
  v: GeoObjectId
  style?: GeoStyle
}

export type GeoObjectDef = GeoPointDef | GeoLineDef | GeoPolylineDef | GeoPlanarSurfaceDef

/**
 * 已用编号（每个类型独立）。删除对象**不回收**编号，保存/重开后 id 必须稳定，
 * 因此计数器随文档持久化。
 */
export interface GeoCounters {
  point: number
  curve: number
  surface: number
}

export interface ArchDocument {
  readonly format: 'bio-arch'
  readonly version: 1
  readonly units: 'm'
  /** 几何容差（m），默认 1e-6；必须有限且 > 0。 */
  readonly tolerance: number
  readonly objects: readonly GeoObjectDef[]
  readonly counters: GeoCounters
}
