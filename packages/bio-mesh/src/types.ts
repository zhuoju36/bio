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

/** 减面参数。`targetRatio` 与 `targetError` 至少给一个。 */
export interface SimplifyOptions {
  /** 目标三角数比例，`(0, 1]`；0.5 = 减到一半。 */
  readonly targetRatio?: number
  /** 允许的**相对**几何误差上界（`0.01` = 边界偏差约 1% 网格尺寸）。 */
  readonly targetError?: number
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
 *  - `createMesh` / `importMesh` / `boolean` / `simplify` / `repair` / `remesh`
 *    **都产生新 id**，输入网格保留，调用方自己 `disposeMesh`（与 `bio-solid` 的
 *    body 布尔一致）；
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
  simplify(id: MeshId, options: SimplifyOptions): Promise<MeshInfo>
  /**
   * 各向同性三角重网格：先修复（焊接/去退化/统一朝向），再按目标边长细分/塌缩/
   * 翻边/切向松弛/投影。结果产生**新** id，输入保留（与 `simplify` 同模式）。
   *
   * 非流形边（被 3 个及以上三角形使用）会被拒绝为 `mesh-not-manifold`；
   * 参数与安全上限分别报 `mesh-invalid-parameter` / `mesh-operation-failed`。
   */
  remesh(id: MeshId, options: RemeshOptions): Promise<MeshInfo>
  repair(id: MeshId): Promise<MeshRepairResult>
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
