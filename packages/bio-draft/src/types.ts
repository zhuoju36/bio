/**
 * 图纸契约（L2 基础专业）。
 *
 * 定位见 [ADR-0011](../../../docs/adr/0011-cad-editing-as-base-profession.md)：
 * CAD 编辑是**基础专业**——一个有自己文档模型、零依赖、
 * 可被所有工程专业依赖的插件。
 *
 * 两条硬约束：
 *
 *  1. **不暴露第三方类型**。契约里的 `DraftEntity` 是 bio 自己的扁平表示，
 *     不是 acadrust / cadcraft 的实体类型。换后端不应改契约。
 *  2. **图元没有专业语义**。这里只有线、圆、弧、多段线——没有梁、墙、管。
 *     "这些线怎么变成梁柱"是**专业插件**的规则，不是本契约的事。
 */

/** 图元种类。最小实现只覆盖这几种。 */
export type EntityKind = 'line' | 'circle' | 'arc' | 'polyline' | 'point' | 'text' | 'other'

/**
 * 一个图元的扁平表示。
 *
 * `points` 的语义随 `kind` 变化：
 *
 * | kind | points |
 * |---|---|
 * | `line` | `[x0, y0, x1, y1]` |
 * | `circle` | `[cx, cy, r]` |
 * | `arc` | `[cx, cy, r, startAngle, endAngle]`（弧度） |
 * | `polyline` | `[x0, y0, x1, y1, …]`（顶点；弧段信息见下） |
 * | `point` / `text` | `[x, y]` |
 * | `other` | 空 |
 */
export interface DraftEntity {
  readonly kind: EntityKind
  /** 原始 DXF 类型名，便于排查（`other` 时尤其有用）。 */
  readonly rawType: string
  /** 所属图层名。 */
  readonly layer: string
  /** 扁平二维坐标。 */
  readonly points: readonly number[]
  /** 文字内容（仅 `text`）。 */
  readonly text?: string
}

/** 二维包围盒。 */
export interface DraftBBox {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/** 图元查询条件。全部为 AND 语义。 */
export interface DraftQuery {
  /** 限定图层（精确匹配）。 */
  readonly layers?: readonly string[]
  /** 限定种类。 */
  readonly kinds?: readonly EntityKind[]
  /** 限定包围盒（只做粗筛，用图元的坐标范围判断相交）。 */
  readonly bbox?: DraftBBox
}

/**
 * 只读图纸文档。
 *
 * **只读**是刻意的：编辑能力（选择集、命令、撤销）属于**编辑引擎**，
 * 不属于"读一张图"这件事。V0 先冻结只读契约，编辑随后在它之上叠加。
 */
export interface DraftDocument {
  /** 实际解析出的格式。 */
  readonly format: 'dxf' | 'dwg'
  /** 图层名（按文件顺序）。 */
  readonly layers: readonly string[]
  /** 二维包围盒；无图元时为 `null`。 */
  readonly bbox: DraftBBox | null
  /**
   * 后端无法处理的图元数。
   *
   * **必须如实暴露**——静默丢弃会让用户以为"图读全了"，
   * 而实际上少了东西。这与导入 IFC 时报告 `dropped` 是同一条原则。
   */
  readonly skipped: number
  /** 按条件取图元。 */
  entities(query?: DraftQuery): readonly DraftEntity[]
}

/**
 * 读取后端。
 *
 * 这是一个 **SPI**：具体实现可以是 Rust→WASM（acadrust）、Node 原生、
 * 或测试用的内存实现。契约只要求它能读字节、给出扁平图元。
 */
export interface DraftBackend {
  /** 后端标识，写进溯源。 */
  readonly name: string
  /** 后端版本。 */
  readonly version: string
  /**
   * 读取图纸，返回**本契约约定的**扁平 JSON。
   *
   * 之所以是 JSON 而不是 TypedArray：最小实现阶段图元种类多、字段差异大，
   * JSON 接线成本最低。契约稳定后换编码不改接口形状。
   */
  read(bytes: Uint8Array, format: 'auto' | 'dxf' | 'dwg'): string
  /**
   * 把扁平 JSON 写成图纸字节。
   *
   * **未支持的图元类型必须抛错，不能静默丢弃。**
   * 静默丢图元比报错危险得多——用户会以为保存成功，实际少了东西。
   */
  write(json: string, format: 'dxf'): Uint8Array
}

/** 写图纸的输入。 */
export interface DraftSaveInput {
  /** 图层名。 */
  readonly layers: readonly string[]
  /** 要写出的图元。 */
  readonly entities: readonly DraftEntity[]
}

/** 图纸服务（挂到 `ctx.draft`）。 */
export interface DraftService {
  readonly backend: string
  readonly version: string
  /** 打开一张图纸。 */
  open(bytes: Uint8Array, format?: 'auto' | 'dxf' | 'dwg'): Promise<DraftDocument>
  /**
   * 存回图纸。v0 只保证 DXF（DWG 写出后置，见 ADR-0010 的阶段 S5）。
   */
  save(input: DraftSaveInput, format?: 'dxf'): Promise<Uint8Array>
}

/** 图纸服务占用的 ctx 槽位名。 */
export const DRAFT_SERVICE_SLOT = 'draft'
