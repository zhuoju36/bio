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

// ───────────────────────────── 几何运算 ─────────────────────────────

/**
 * 二维点。
 *
 * 几何运算的输入输出用它，而不是扁平数组——求交/切分的接口里
 * "一对坐标"是个语义单位，用 `{ x, y }` 比 `[x, y]` 更难接错。
 */
export interface DraftPoint {
  readonly x: number
  readonly y: number
}

/**
 * 参与几何运算的图元：扁平图元 + id。
 *
 * id 由调用方给（编辑器里就是图元 id），运算结果用它指回原图元；
 * 契约不规定 id 怎么分配。
 */
export interface DraftGeometryEntity extends DraftEntity {
  readonly id: number
}

/** 一对图元的交点。 */
export interface DraftIntersection {
  readonly x: number
  readonly y: number
  /** 参与求交的第一个图元 id */
  readonly a: number
  /** 参与求交的第二个图元 id */
  readonly b: number
}

/** 批量求交的结果。 */
export interface DraftIntersectionResult {
  /** 全部交点（两两求交，跨图元对不去重） */
  readonly points: readonly DraftIntersection[]
  /** 包围盒剪枝之后**实际做了精确求交**的图元对数 */
  readonly testedPairs: number
  /** 没有可求交几何的图元数（点、文字等） */
  readonly skipped: number
}

/** 切分产出的一段图元。 */
export interface DraftPiece {
  readonly kind: EntityKind
  readonly layer: string
  readonly points: readonly number[]
  /**
   * 场景会话分配的新图元 id（≥ 1e9）。
   *
   * 无状态通道不填，由编辑器自己分配；场景通道必须采用它，
   * 客户端与服务端的图元集合才能保持一致。
   */
  readonly id?: number
}

/** 一个图元被切开的结果。 */
export interface DraftSplit {
  readonly sourceId: number
  readonly pieces: readonly DraftPiece[]
}

/** 批量切分的结果。 */
export interface DraftSplitResult {
  /** 只含**真的被切开**的图元；没切开的图元不出现 */
  readonly splits: readonly DraftSplit[]
  /** 没被切成（切点不在其上 / 图元不可切）的图元数 */
  readonly skipped: number
}

/** 求交并切分的结果（组合命令）。 */
export interface DraftBreakResult extends DraftSplitResult {
  /** 找到的交点数（**去重后**；三条线交于一点只算一个） */
  readonly intersections: number
}

/**
 * 几何运算后端（SPI）。
 *
 * 实现可以是 Rust→WASM（`draft-geom`）、Node 原生或测试替身。
 * 与 {@link DraftBackend} 分开：格式解析要用 acadrust（wasm 3.7 MB），
 * 几何内核只依赖 serde（wasm 196 KB），两者编译成本差两个数量级。
 */
export interface DraftGeomBackend {
  /** 后端标识（写进溯源）。 */
  readonly name: string
  readonly version: string
  /** 批量求交：`n` 个图元两两求交。 */
  intersections(entities: readonly DraftGeometryEntity[]): DraftIntersectionResult
  /**
   * 按点批量切分：把图元在给定点处切开，**不删材料**。
   *
   * `tolerance` 是"点落在图元上"的判定半径（世界坐标），默认 1e-6。
   */
  splitAtPoints(
    entities: readonly DraftGeometryEntity[],
    points: readonly DraftPoint[],
    tolerance?: number,
  ): DraftSplitResult
  /**
   * 批量修剪：剪掉每个目标图元**两端伸出边界**的部分。
   *
   * 只保留最外侧两个交点之间的那一段；交点少于两个（含端点上的交点）
   * 时该图元计入 `skipped`——只切一刀时"该留哪边"没有唯一答案。
   */
  trimOuter(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult
  /**
   * 批量延伸：把每个目标图元的**两端**都延伸到最近的边界。
   *
   * 没有边界的端保持不动；两端都没有边界时计入 `skipped`。
   * 圆是闭合图元，没有端点，跳过。
   */
  extendEnds(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult
  /**
   * 求交 + 在交点处切分（一次调用）。
   *
   * 语义等价于"先求交、再按点切分"，但省掉一整趟实体序列化：
   * 客户端不必把同一批图元发两遍，交点也不必经过 JSON。
   */
  breakAtIntersections(entities: readonly DraftGeometryEntity[]): DraftBreakResult
  /**
   * 求交 + 切分，**列式二进制**进出（格式见 draft-rs 的 `parcel.rs`）。
   *
   * 调用方（浏览器）负责编码图元与解码结果；服务端只把它原样转给 wasm，
   * 不做任何解析——这正是这条通道省下来的时间。
   */
  breakAtIntersectionsBytes(parcel: Uint8Array): Uint8Array
  /**
   * 建立场景会话：图元留在内核内存里，后续调用只传句柄。
   *
   * `parcel` 是列式二进制图元（由调用方编码）；返回的句柄由调用方负责释放。
   */
  createScene(parcel: Uint8Array): number
  /** 释放场景；返回是否真的存在过。 */
  dropScene(handle: number): boolean
  /** 在场景上求交 + 切分（返回 DGR1 字节）。 */
  sceneBreakAtIntersections(handle: number): Uint8Array
  /** 在场景上批量修剪（返回 DGS1 字节）。 */
  sceneTrimOuter(
    handle: number,
    targetIds: readonly number[],
    boundaryIds: readonly number[],
  ): Uint8Array
  /** 在场景上批量延伸（返回 DGS1 字节）。 */
  sceneExtendEnds(
    handle: number,
    targetIds: readonly number[],
    boundaryIds: readonly number[],
  ): Uint8Array
}
