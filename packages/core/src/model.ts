import type { Guid } from './identity.ts'

/**
 * 专业标识。
 *
 * 平台**不**强制专业枚举——这样用户插件可以引入自己的专业（如 `solar`、
 * `rail`），而无需修改核心。已知专业用字面量以便获得补全。
 */
export type Discipline = 'arch' | 'struct' | 'plumb' | 'hvac' | 'elec' | (string & {})

/** 轴对齐包围盒。用于粗筛与碰撞定位。 */
export interface BBox {
  readonly min: readonly [number, number, number]
  readonly max: readonly [number, number, number]
}

/**
 * 几何引用。
 *
 * 几何**不内嵌**在元素记录里，而是以内容寻址 blob 的形式引用——
 * 这样专业模型可以保持轻量，几何可以独立缓存、独立版本化。
 */
export interface GeometryRef {
  /** 内容寻址引用，形如 `sha256://ab/cdef…`。 */
  readonly blob: string
  /**
   * 生成器标识，形如 `femrs-adj/1.0`。
   *
   * 几何是派生产物，必须记录生成器版本，
   * 否则参数变更后无法判断已有网格是否过期。
   */
  readonly generator: string
  readonly kind: 'mesh' | 'polyline' | 'points'
  readonly bbox?: BBox
}

/** 专业模型中的一个元素记录。 */
export interface ElementRecord {
  readonly guid: Guid
  /** 专业内部的类型标识，如 `struct.beam`、`mep.pipe`。 */
  readonly kind: string
  readonly name?: string
  /** 所属楼层（指向空间索引中的 `storey` 节点）。 */
  readonly storey?: Guid
  readonly properties: Readonly<Record<string, unknown>>
  readonly geometry?: GeometryRef
}

/** 元素查询条件。所有字段均为可选，语义是 AND。 */
export interface ElementQuery {
  readonly kinds?: readonly string[]
  readonly storeys?: readonly Guid[]
  readonly bbox?: BBox
  /** 属性等值匹配；数组值按"包含"匹配。 */
  readonly property?: Readonly<Record<string, unknown>>
}

/**
 * 专业模型。
 *
 * 每个专业（建筑/结构/水/暖/电）持有**自己的**模型，形状贴合本专业语义：
 * 结构模型天然是"节点/单元/约束/荷载集"，而不是从通用 BIM 派生的东西。
 */
export interface DisciplineModel {
  readonly discipline: Discipline
  /** 模型自身的 schema 版本，与平台版本解耦。 */
  readonly version: string
  elements(): Iterable<ElementRecord>
  get(guid: Guid): ElementRecord | undefined
  query(query: ElementQuery): readonly ElementRecord[]
}

/** 跨专业引用：指向某个专业模型中的某个元素。 */
export interface DisciplineRef {
  readonly discipline: Discipline
  readonly guid: Guid
}
