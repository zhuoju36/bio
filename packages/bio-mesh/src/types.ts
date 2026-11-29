/**
 * 网格内核契约（M5a / P173，L2 基础专业）。
 *
 * 与 `bio-solid` 的分工：
 *
 *  - `bio-solid` 管 **B-Rep 实体**（精确几何、body 布尔、STEP/IGES）；
 *  - 本包管 **三角网格**（近似几何、网格布尔、OBJ/STL/PLY）。网格不是 B-Rep：
 *    它没有解析曲面，所有测量都是离散意义上的（体积偏差随三角化精度变化）。
 *
 * 三条硬约束（沿用 ADR-0054 的边界）：
 *
 *  1. **不暴露第三方类型**。这里不出现 `manifold-3d` / `meshoptimizer` 的类型，
 *     换内核不改契约。
 *  2. **单位一律 SI（米、平方米、立方米）**。工程单位换算在 UI 层。
 *  3. **错误是值**：`{code, message, field?}`，不是 `Error` 子类；跨 worker /
 *     HTTP / 浏览器可以原样传输。
 */

import type { RemeshOptions } from './remesh.ts'
import type { MeshSmoothResult, SmoothOptions } from './smooth.ts'

/** 三维点 / 向量：`[x, y, z]`（米）。 */
export type Vec3 = readonly [number, number, number]

/** 轴对齐包围盒（米）。 */
export interface MeshBounds {
  readonly min: Vec3
  readonly max: Vec3
}

/** 一条网格边线折线（世界坐标，米）。当前网格内核不产生 B-Rep 边，恒为空数组。 */
export interface MeshEdge {
  /** 扁平坐标 `[x0,y0,z0, x1,y1,z1, …]`。 */
  readonly points: Float32Array
  /** 相邻面的 faceId；网格内核没有 B-Rep 面，可省略。 */
  readonly faceIds?: Uint32Array
}

/**
 * 三角网格。
 *
 * 列式布局，与 `bio-solid` 的 `MeshData` 同构：`positions` / `normals` 每 3 个数
 * 一个顶点，`indices` 每 3 个是一个三角形的顶点下标，`faceOfTriangle` 每个三角形
 * 一项（网格没有 B-Rep 面，通常是 0）。
 *
 * 与 B-Rep 网格最大的区别：网格内核的顶点**可以共享**（焊接过的拓扑），因此
 * `isManifold` / `computeVolume` 有明确含义；`bio-solid` 的按面展开网格则不能
 * 直接做拓扑判断，必须先 `weldVertices`。
 */
export interface MeshData {
  readonly positions: Float32Array
  readonly normals: Float32Array
  readonly indices: Uint32Array
  readonly faceOfTriangle: Uint32Array
  readonly edges: readonly MeshEdge[]
}

/** 网格错误码。HTTP 层按它决定 400/404/422（见 `errors.ts`）。 */
export const MESH_ERROR_CODES = [
  /** 请求参数不合法（缺字段 / 非有限数 / 越界索引 / 未知布尔运算）。HTTP 400。 */
  'mesh-invalid-parameter',
  /** 网格拓扑不满足流形要求（每条边恰好 2 面 + 朝向一致），拒绝进入布尔/减面。HTTP 422。 */
  'mesh-not-manifold',
  /** 内核操作失败（wasm 异常、空结果、导入文件损坏）。HTTP 422。 */
  'mesh-operation-failed',
  /** 网格 id 不存在或已 dispose。HTTP 404。 */
  'mesh-not-found',
  /** 不支持的交换格式（当前只有 obj / stl / ply）。HTTP 400。 */
  'mesh-unsupported-format',
] as const

/** 网格错误码。 */
export type MeshErrorCode = (typeof MESH_ERROR_CODES)[number]

/**
 * 结构化网格错误。
 *
 * 是**值**不是 `Error`：要跨 worker / HTTP / 浏览器原样传输。
 * 调用方按 `code` 分支，不要按 message 字符串匹配。
 */
export interface MeshKernelError {
  readonly code: MeshErrorCode
  readonly message: string
  /** 出错的请求字段（`mesh.indices[7]`、`format`、`meshId` …），便于前端定位。 */
  readonly field?: string
}

/**
 * 内核会话里的网格 id（**不是**文档层网格对象 id）。
 *
 * 由内核分配、在 dispose 之前唯一。文档层持久化的是 OBJ/STL/PLY 字节或
 * 建模参数，不是这个 id——把会话 id 写进文档会让重开文档后引用悬空。
 */
export type MeshId = string

/** 网格交换格式。三种都是三角网格（STL 无拓扑，允许顶点重复）。 */
export const MESH_FORMATS = ['obj', 'stl', 'ply'] as const
export type MeshFormat = (typeof MESH_FORMATS)[number]

/** 网格布尔种类。命名对齐 `bio-solid` 的 `union` / `difference` / `intersection`。 */
export const MESH_BOOLEAN_OPS = ['union', 'difference', 'intersection'] as const
export type MeshBooleanOp = (typeof MESH_BOOLEAN_OPS)[number]

/** 网格概要（建网格 / 布尔 / 减面 / 导入时返回）。 */
export interface MeshInfo {
  readonly meshId: MeshId
  /** 顶点数（`positions.length / 3`，包含未被三角形引用的顶点）。 */
  readonly vertexCount: number
  readonly triangleCount: number
  /** 空网格为 `null`。 */
  readonly bounds: MeshBounds | null
  /** 有向体积的绝对值（立方米）。非流形网格无法定义内外，返回 0。 */
  readonly volume: number
  /** 表面积（平方米）。 */
  readonly area: number
  /** 每条边恰好 2 个面且朝向一致。 */
  readonly manifold: boolean
}

/** 测量结果（`measure`）。字段与 `MeshInfo` 的几何部分同口径。 */
export interface MeshMeasure {
  readonly volume: number
  readonly area: number
  readonly triangleCount: number
  readonly bounds: MeshBounds | null
  readonly manifold: boolean
}

/** 减面参数。`targetRatio` 与 `targetTriangleCount` 至多给一个；一个都不给时默认 50%。 */
export interface SimplifyOptions {
  /** 目标三角数比例，`(0, 1]`；0.5 = 减到一半。与 `targetTriangleCount` 互斥。 */
  readonly targetRatio?: number
  /**
   * 目标三角数（绝对数量，≥1）。与 `targetRatio` 互斥。
   *
   * 超过输入三角数时按输入三角数封顶（减面只能减、不能加）；实际结果以
   * `MeshReduceStats.targetTriangles` / `info.triangleCount` 为准。
   */
  readonly targetTriangleCount?: number
  /** 允许的**相对**几何误差上界（`0.01` = 边界偏差约 1% 网格尺寸）。 */
  readonly targetError?: number
}

/**
 * 减面（ReduceMesh）统计（M2/P248）。
 *
 * 全量快照：调用方不必再 measure 一次就能把"减到多少、误差多大"显示出来。
 */
export interface MeshReduceStats {
  /** 减面前的三角数。 */
  readonly beforeTriangles: number
  /** 减面后的三角数。 */
  readonly afterTriangles: number
  /** 实际生效的目标三角数（比例换算/面数封顶后）。 */
  readonly targetTriangles: number
  /** meshoptimizer 返回的相对几何误差（0.01 = 1%）。 */
  readonly resultError: number
}

/** 一次减面的结果：新 meshId + 概要 + 统计。源网格保留。 */
export interface MeshReduceResult {
  readonly meshId: MeshId
  readonly info: MeshInfo
  readonly stats: MeshReduceStats
}

/**
 * 重网格/重建（Rebuild）统计（M2/P248）。
 *
 * 目标可以按**边长**或按**面数**给：按面数时由表面积换算目标边长（各向同性
 * 三角化下 `面积 ≈ N·(√3/4)·L²`），实际面数以 `afterTriangles` 为准，偏差
 * 超过 20% 会出现在 `warnings` 里——不把"目标"冒充成"结果"。
 */
export interface MeshRebuildStats {
  readonly beforeTriangles: number
  readonly afterTriangles: number
  /** 实际使用的目标边长（米）；按面数给时是换算值。 */
  readonly targetEdgeLength: number
  /** 请求的目标面数；按边长重网格时为 `null`。 */
  readonly targetTriangleCount: number | null
  readonly iterations: number
  /** 非致命提示（自动修复、体积误差、面数偏差等）。 */
  readonly warnings: readonly string[]
}

/** 一次重建的结果：新 meshId + 概要 + 统计。源网格保留。 */
export interface MeshRebuildResult {
  readonly meshId: MeshId
  readonly info: MeshInfo
  readonly stats: MeshRebuildStats
}

/**
 * 按角度焊接参数（M1/P246）。
 *
 * 焊接不是"把所有重合点并成一个"：Rhino 式 Weld 同时看**法向夹角**，夹角超过
 * 容差的重合点保持分离，这样立方体/折痕的硬边不会被抹平。
 */
export interface WeldOptions {
  /** 位置容差（米）。0 / 缺省 = 只合并坐标完全相同的点。 */
  readonly tolerance?: number
  /**
   * 法向夹角容差（度），`(0, 180]`；缺省 180 = 合并全部重合点。
   *
   * 判定口径：同一位置上两个顶点的**顶点法向**（面法线按面积加权）夹角
   * ≤ 容差才合并。180 时任何两个法向都满足，退化成经典 Weld。
   */
  readonly angleDeg?: number
}

/** 拆分模式：按角度（所有硬边）或按选中边（只拆给定边集）。 */
export const MESH_UNWELD_MODES = ['angle', 'edges'] as const
export type MeshUnweldMode = (typeof MESH_UNWELD_MODES)[number]

/** 拆分参数（M1/P246）。 */
export interface UnweldOptions {
  /** `angle`（缺省）按二面角拆全部硬边；`edges` 只拆 `edges` 里的边。 */
  readonly mode?: MeshUnweldMode
  /** 角度模式的二面角阈值（度），`(0, 180]`；缺省 30。 */
  readonly angleDeg?: number
  /** 边模式要拆的边（顶点下标对）。`mode:'edges'` 时必须非空。 */
  readonly edges?: readonly (readonly [number, number])[]
}

/** 补洞参数（M1/P246）：只补**小**洞，超过上限的边界环保持原样并计数。 */
export interface FillHolesOptions {
  /** 单个边界环最多多少条边；缺省 64，允许 3..4096。 */
  readonly maxBoundaryEdges?: number
}

/** 法向操作：统一朝向 / 整体翻转。 */
export const MESH_NORMAL_MODES = ['unify', 'flip'] as const
export type MeshNormalMode = (typeof MESH_NORMAL_MODES)[number]

/**
 * 一次网格编辑的统计（M1/P246）。
 *
 * 全量快照而不是增量：`boundaryEdges` / `manifold` 是编辑**之后**的值，调用方
 * 不必再 measure 一次就能更新面板。未涉及的计数恒为 0。
 */
export interface MeshEditStats {
  /** 按角度焊接掉的顶点数。 */
  readonly weldedVertices: number
  /** 拆分新增的顶点数（角度/选中边两种模式同一口径）。 */
  readonly unweldedVertices: number
  /** 清理时删除的孤立顶点数。 */
  readonly removedVertices: number
  /** 删除的三角形数（退化 + 重复）。 */
  readonly removedTriangles: number
  /** 其中因为三角形顶点集合重复而删除的数量。 */
  readonly duplicateTriangles: number
  /** 翻转的三角形数（统一/翻转法向）。 */
  readonly flippedTriangles: number
  /** 补上的边界环数。 */
  readonly filledHoles: number
  /** 因超过 `maxBoundaryEdges` 跳过的边界环数。 */
  readonly skippedHoles: number
  /** 补洞新增的三角形数。 */
  readonly addedTriangles: number
  /** 编辑后仍是边界边（只被 1 个三角形使用）的数量。 */
  readonly boundaryEdges: number
  /** 编辑后被 3 个及以上三角形使用（或自环）的边数。 */
  readonly nonManifoldEdges: number
  /** 编辑后是否满足流形判据（每条边恰好 2 面且朝向一致）。 */
  readonly manifold: boolean
}

/** 一次网格编辑的结果：新 meshId + 概要 + 统计。源网格保留。 */
export interface MeshEditResult {
  readonly meshId: MeshId
  readonly info: MeshInfo
  readonly stats: MeshEditStats
}

/**
 * 边界边提取结果（M1/P246）。
 *
 * `edges` 是去重后的无向边（顶点下标对，`a < b`，首次出现顺序稳定）；`loops`
 * 是按边界有向边串起来的封闭环（顶点下标按环顺序）。非流形边界（一个顶点
 * 有多个出边）无法唯一串环，落在 `edges` 里但不强凑进 `loops`。
 */
export interface MeshBoundary {
  readonly boundaryEdges: number
  readonly edges: readonly (readonly [number, number])[]
  readonly loops: readonly (readonly number[])[]
}

/** 修复统计与结果。 */
export interface MeshRepairResult {
  /** 修复后产生的**新**网格 id；源网格保留。 */
  readonly meshId: MeshId
  readonly info: MeshInfo
  /** 被合并的重复顶点数（原顶点数 − 焊接后顶点数）。 */
  readonly weldedVertices: number
  /** 被删除的退化三角形数（重复顶点 / 零面积）。 */
  readonly removedTriangles: number
  /** 因朝向不一致被翻转的三角形数。 */
  readonly flippedTriangles: number
  /** 边界边数（只被 1 个三角形使用的边）。v1 只统计、不补洞。 */
  readonly boundaryEdges: number
  /** 非流形边数（被 3 个及以上三角形使用）。 */
  readonly nonManifoldEdges: number
  readonly manifold: boolean
}

/** 导出结果：字节留在契约里，base64 由 HTTP 边界做。 */
export interface MeshExportResult {
  readonly bytes: Uint8Array
  /** 建议文件名（不含路径），例如 `mesh-3.obj`。 */
  readonly filename: string
}

/**
 * 网格内核（SPI）。
 *
 * 实现可以是 manifold-3d wasm（本期）、原生布尔库或测试替身。所有方法都可能以
 * {@link MeshKernelError} 拒绝；调用方按 `code` 分支。
 *
 * 生命周期约定：
 *
 *  - `createMesh` / `importMesh` / `boolean` / `simplify` / `repair` / `remesh` /
 *    `smooth` **都产生新 id**，输入网格保留，调用方自己 `disposeMesh`（与
 *    `bio-solid` 的 body 布尔一致）；
 *  - `disposeMesh` 幂等，不存在时返回 `false`；
 *  - `close` 之后所有操作为 `mesh-operation-failed`（wasm 内存已释放）。
 */
export interface MeshKernel {
  /** 实现标识，例如 `manifold-3d@3.5.5 + meshoptimizer@1.3.0`。 */
  readonly version: string
  /**
   * 把一份网格放进会话。
   *
   * 只做**结构**校验（索引/长度/有限数）；非流形网格允许进入会话，由
   * `info.manifold` 如实报告，方便调用方先 `repair` 再 `boolean`。
   * 布尔与减面才要求流形。
   */
  createMesh(mesh: MeshData): Promise<MeshInfo>
  boolean(op: MeshBooleanOp, a: MeshId, b: MeshId): Promise<MeshInfo>
  /**
   * 减面（meshoptimizer）：按比例或**目标面数**减三角数。源网格保留。
   *
   * 非流形输入报 `mesh-not-manifold`；参数错误报 `mesh-invalid-parameter`
   * （比例与面数互斥、比例不在 (0,1]、面数不是正整数）。
   */
  simplify(id: MeshId, options: SimplifyOptions): Promise<MeshReduceResult>
  /**
   * 各向同性三角重网格：先修复（焊接/去退化/统一朝向），再按目标边长细分/塌缩/
   * 翻边/切向松弛/投影。结果产生**新** id，输入保留（与 `simplify` 同模式）。
   *
   * 目标可按边长或面数给（面数由表面积换算边长，见 `MeshRebuildStats`）。
   * 非流形边（被 3 个及以上三角形使用）会被拒绝为 `mesh-not-manifold`；
   * 参数与安全上限分别报 `mesh-invalid-parameter` / `mesh-operation-failed`。
   */
  remesh(id: MeshId, options: RemeshOptions): Promise<MeshRebuildResult>
  /**
   * 平滑（Laplacian / Taubin）：只移动顶点、不改拓扑与三角形数。产生**新** id，
   * 输入保留。`preserveBoundary` / `preserveFeatures` 分别钉住边界与折痕顶点。
   */
  smooth(id: MeshId, options?: SmoothOptions): Promise<MeshSmoothResult>
  repair(id: MeshId): Promise<MeshRepairResult>
  /**
   * 按角度焊接重合顶点（M1/P246）。只合并位置在容差内、顶点法向夹角在
   * `angleDeg` 内的点；产生**新** id，输入保留。
   */
  weld(id: MeshId, options?: WeldOptions): Promise<MeshEditResult>
  /**
   * 拆分顶点（M1/P246）：按二面角拆全部硬边，或只拆 `edges` 里的选中边。
   * 产生**新** id，输入保留。
   */
  unweld(id: MeshId, options?: UnweldOptions): Promise<MeshEditResult>
  /** 清理：删除退化/重复三角形与孤立顶点，重算法向。产生**新** id。 */
  cleanup(id: MeshId): Promise<MeshEditResult>
  /** 补小洞：每个不超过 `maxBoundaryEdges` 的边界环用中心扇形补面。产生**新** id。 */
  fillHoles(id: MeshId, options?: FillHolesOptions): Promise<MeshEditResult>
  /** 统一（按共享边定向）或整体翻转法向。产生**新** id。 */
  normals(id: MeshId, mode: MeshNormalMode): Promise<MeshEditResult>
  /** 只读提取边界边与边界环，不产生新网格。 */
  boundary(id: MeshId): Promise<MeshBoundary>
  measure(id: MeshId): Promise<MeshMeasure>
  /**
   * 读取会话里的网格几何（渲染 / 下载前取数据）。
   *
   * 返回**深拷贝**：调用方改返回的 TypedArray 不会影响内核会话。
   * 原 SPI 清单只要求概要，但 UI 渲染必须拿到 positions/indices，这个读取面是
   * 最小可用集的一部分（否则只能先 `exportMesh` 再解析，白白多一次 IO）。
   */
  readMesh(id: MeshId): Promise<MeshData>
  exportMesh(id: MeshId, format: MeshFormat): Promise<MeshExportResult>
  importMesh(format: MeshFormat, bytes: Uint8Array): Promise<MeshInfo>
  /** 释放网格；不存在时返回 `false`（幂等调用方的判据）。 */
  disposeMesh(id: MeshId): Promise<boolean>
  /** 关闭内核（释放 wasm）。之后所有操作为 `mesh-operation-failed`。 */
  close(): Promise<void>
}
