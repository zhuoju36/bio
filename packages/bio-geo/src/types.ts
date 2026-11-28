/**
 * 三维几何对象层的**唯一契约**：文档结构、对象定义、图层、样式与计数器。
 *
 * 这一层刻意不依赖 DOM / Node / OCCT / cordis：内核 worker、HTTP 路由和
 * cad3d 客户端都从这里取类型，序列化格式才能保持一致。字段名一旦发布就是
 * 外部协议的一部分，改动必须同步升级 `version`。
 */

/** 米制坐标（右手系，单位 m）。 */
export type Vec3 = readonly [number, number, number]

/** 形如 `pt-1` / `cv-1` / `sf-1`；前缀由对象类型决定。 */
export type GeoObjectId = string

/** 形如 `ly-1`；图层编号与对象编号一样只增不减（见 `counters.layer`）。 */
export type GeoLayerId = string

/**
 * 对象类型。线/折线/圆/弧/椭圆/样条都属于“曲线”，共用 `cv-` 前缀与
 * `counters.curve` 计数器；面是 `sf-`，点是 `pt-`。
 */
export type GeoObjectKind =
  | 'point'
  | 'line'
  | 'polyline'
  | 'circle'
  | 'arc'
  | 'ellipse'
  | 'spline'
  | 'planar-surface'

/**
 * 对象级样式：**覆盖**图层（ByLayer）而不是替代它。
 *
 * `visible` / `locked` / `color` 的语义见 `effectiveGeoStyle`：
 * 图层隐藏/锁定优先，对象只能进一步关闭可见、进一步锁定、覆盖颜色。
 *
 * `group` 已废弃：分组不再承担“图层”职责（P171 起按图层归属），保留字段只为
 * 不破坏既有文档与客户端序列化；新代码不要写它。
 */
export interface GeoStyle {
  name?: string
  color?: string
  visible?: boolean
  locked?: boolean
  /** @deprecated 用对象归属的 `layerId` 组织图层；该字段不参与任何图层语义。 */
  group?: string
}

/**
 * 图层定义。颜色缺省表示“继承主题”，不是默认黑；`visible` / `locked` 是
 * ByLayer 的权威值，对象级样式只能在其之上收紧。
 *
 * `parentId` 是预留的嵌套关系：P171 的面板仍是平级列表，但校验器已经要求
 * 父引用存在且无环，等 UI 支持树形时不需要再改文档格式。
 */
export interface LayerDef {
  id: GeoLayerId
  /** 1–64 字符、非空、无控制字符，且在文档内不区分大小写唯一。 */
  name: string
  /** `#RRGGBB`；缺省（不写键）= 继承主题。 */
  color?: string
  visible: boolean
  locked: boolean
  /** 有限整数，面板顺序（不要求连续）。 */
  order: number
  parentId?: GeoLayerId
}

export interface GeoPointDef {
  kind: 'point'
  id: GeoObjectId
  layerId: GeoLayerId
  point: Vec3
  style?: GeoStyle
}

/** 引用两个点；端点不得是同一个点，也不得在容差内重合。 */
export interface GeoLineDef {
  kind: 'line'
  id: GeoObjectId
  layerId: GeoLayerId
  start: GeoObjectId
  end: GeoObjectId
  style?: GeoStyle
}

/**
 * 引用一串点。`closed` 表示首尾自动闭合，**不要**在 `points` 里重复第一个点，
 * 否则会被校验判为重复点。闭合折线至少 3 点（2 点闭合等于原路折返，没有面积语义）。
 */
export interface GeoPolylineDef {
  kind: 'polyline'
  id: GeoObjectId
  layerId: GeoLayerId
  points: readonly GeoObjectId[]
  closed: boolean
  style?: GeoStyle
}

/**
 * 圆：圆心是**点引用**，法向决定圆所在平面。`normal` 在文档里可以不是单位向量，
 * 校验只要求非零且长度 > tolerance；读取几何时一律归一化，这样客户端不必
 * 为“保存的向量被缩放”写兼容分支。
 */
export interface GeoCircleDef {
  kind: 'circle'
  id: GeoObjectId
  layerId: GeoLayerId
  center: GeoObjectId
  normal: Vec3
  /** 半径（m），必须有限且 > tolerance。 */
  radius: number
  style?: GeoStyle
}

/**
 * 三点弧：起点、经过点、终点都是点引用，三点不得共线。
 * 弧的平面/圆心/半径由三点唯一确定，不需要另存；方向由 `through` 决定
 * （从 start 到 end 的弧必须经过 through）。
 */
export interface GeoArcDef {
  kind: 'arc'
  id: GeoObjectId
  layerId: GeoLayerId
  start: GeoObjectId
  through: GeoObjectId
  end: GeoObjectId
  style?: GeoStyle
}

/**
 * 椭圆：圆心点引用 + 平面法向 + 长短半轴。`rotation` 是绕法向的弧度，
 * 0 表示使用自动正交基（与圆/椭圆的采样基一致）。文档约束 `majorRadius ≥ minorRadius`。
 */
export interface GeoEllipseDef {
  kind: 'ellipse'
  id: GeoObjectId
  layerId: GeoLayerId
  center: GeoObjectId
  normal: Vec3
  majorRadius: number
  minorRadius: number
  rotation: number
  style?: GeoStyle
}

/**
 * 过拟合点的样条：`fitPoints` 是点引用序列，曲线必须经过每个点。
 * `closed` 时首尾自动相接，不要在数组里重复第一个点。
 */
export interface GeoSplineDef {
  kind: 'spline'
  id: GeoObjectId
  layerId: GeoLayerId
  fitPoints: readonly GeoObjectId[]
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
  layerId: GeoLayerId
  origin: GeoObjectId
  u: GeoObjectId
  v: GeoObjectId
  style?: GeoStyle
}

/** 曲线族：所有 `cv-` 对象。查询函数按 kind 分派，不要在这里做联合假设。 */
export type GeoCurveDef =
  | GeoLineDef
  | GeoPolylineDef
  | GeoCircleDef
  | GeoArcDef
  | GeoEllipseDef
  | GeoSplineDef

export type GeoObjectDef = GeoPointDef | GeoCurveDef | GeoPlanarSurfaceDef

/**
 * 已用编号（每个类型独立）。删除对象/图层**不回收**编号，保存/重开后 id 必须稳定，
 * 因此计数器随文档持久化。所有曲线共用一个 `curve` 计数器。
 */
export interface GeoCounters {
  point: number
  curve: number
  surface: number
  /** 已创建的图层数；删除图层也不回退（`ly-N` 不复用）。 */
  layer: number
}

/**
 * 建筑几何文档（v2 起带图层）。
 *
 * `layers` 非空且 `currentLayerId` 必须指向其中一层：新建对象一律进入当前层
 * （Rhino 语义），对象自身的 `layerId` 必须存在。版本迁移见 `parseArchDocument`：
 * v1 文档读入时补一个默认图层，写出永远是 v2。
 */
export interface ArchDocument {
  readonly format: 'bio-arch'
  readonly version: 2
  readonly units: 'm'
  /** 几何容差（m），默认 1e-6；必须有限且 > 0。 */
  readonly tolerance: number
  /** 至少一层；默认文档只有 `ly-1`「默认图层」。 */
  readonly layers: readonly LayerDef[]
  readonly currentLayerId: GeoLayerId
  readonly counters: GeoCounters
  readonly objects: readonly GeoObjectDef[]
}
