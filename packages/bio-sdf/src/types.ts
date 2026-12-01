/**
 * `@building-in-one/bio-sdf` 的公开契约：SDF 文档树、网格结果与错误码。
 *
 * 定位：本包只做**几何内核**（f-rep 建树 + Dual Contouring 提网格），不做
 * HTTP、UI 或文档对象。调用方拿到的是 `bio-mesh` 的 {@link MeshData}，因此
 * 下游的减面 / 流形校验 / 导出可以直接复用，不需要认识 libfive。
 *
 * 三条约定与 `bio-mesh` 一致：
 *
 *  1. **不暴露第三方类型**：`SdfNode` 是本包自己的判别联合，libfive 的 wasm
 *     模块面只出现在 `loader.ts` / `kernel.ts` 内部；
 *  2. **单位一律 SI（米）**：坐标、半径、偏移、padding 都是米；旋转角是弧度；
 *  3. **错误是值**：`{code, message, field?}`，可跨 worker 原样传输。
 */

import type { MeshData } from '@building-in-one/bio-mesh'

/** 三维点 / 向量：`[x, y, z]`（米）。 */
export type Vec3 = readonly [number, number, number]

/** 轴对齐包围盒（米）。 */
export interface SdfBounds {
  readonly min: Vec3
  readonly max: Vec3
}

/**
 * SDF 文档树的节点。
 *
 * 每个基元都**位于局部原点**，需要位移/旋转/缩放时用 `translate` / `rotate` /
 * `scale` 包裹——这与 libfive 的坐标替换实现一致，也让同一棵树在 CPU 求值与
 * wasm 求值之间不会出现"基元自带 center"的语义分叉。
 *
 * 联合是**可扩展**的：新增 op 时同时补 `validate.ts`、`canonical.ts`、
 * `toLibfiveDocument` 与 libfive wrapper 的 `buildNode`；未识别的 op 在三个
 * 地方都会以 `sdf-invalid-tree` 拒绝，而不是静默忽略。
 */
export type SdfNode =
  | SdfSphereNode
  | SdfBoxNode
  | SdfCylinderNode
  | SdfConeNode
  | SdfTorusNode
  | SdfPlaneNode
  | SdfUnionNode
  | SdfSmoothUnionNode
  | SdfSubtractNode
  | SdfIntersectNode
  | SdfTranslateNode
  | SdfRotateNode
  | SdfScaleNode
  | SdfOffsetNode

/** 球：`|p| - r`。 */
export interface SdfSphereNode {
  readonly op: 'sphere'
  readonly r: number
}

/** 轴对齐盒：全尺寸 `size`（不是半尺寸），中心在原点。 */
export interface SdfBoxNode {
  readonly op: 'box'
  readonly size: Vec3
}

/** 圆柱：轴为 Z，中心在原点。 */
export interface SdfCylinderNode {
  readonly op: 'cylinder'
  readonly r: number
  readonly h: number
}

/** 圆台：轴为 Z，`z=-h/2` 处半径 `r1`，`z=+h/2` 处半径 `r2`。 */
export interface SdfConeNode {
  readonly op: 'cone'
  readonly r1: number
  readonly r2: number
  readonly h: number
}

/** 圆环：绕 Z 轴，大半径 `R`、管半径 `r`。 */
export interface SdfTorusNode {
  readonly op: 'torus'
  readonly R: number
  readonly r: number
}

/**
 * 无限平面半空间：`dot(normalize(normal), p) - offset`。
 *
 * 单独 mesh 不会得到网格（libfive 对无界半空间返回空），必须与盒求交：
 * `{op:'intersect', children:[plane, box]}`。
 */
export interface SdfPlaneNode {
  readonly op: 'plane'
  readonly normal: Vec3
  /** 缺省 0；正值把平面沿法向推出。 */
  readonly offset?: number
}

/** 并集：`min(a, b, …)`。 */
export interface SdfUnionNode {
  readonly op: 'union'
  readonly children: readonly SdfNode[]
}

/** 平滑并集：多项式 smin，`k > 0` 是过渡带宽度（米）。 */
export interface SdfSmoothUnionNode {
  readonly op: 'smoothUnion'
  /** 过渡带宽度，米，必须 > 0。 */
  readonly k: number
  readonly children: readonly SdfNode[]
}

/** 差集：`max(a, -b)`；恰好两个子节点。 */
export interface SdfSubtractNode {
  readonly op: 'subtract'
  readonly children: readonly [SdfNode, SdfNode]
}

/** 交集：`max(a, b, …)`。 */
export interface SdfIntersectNode {
  readonly op: 'intersect'
  readonly children: readonly SdfNode[]
}

/** 平移：子节点局部坐标换成 `p - by`。 */
export interface SdfTranslateNode {
  readonly op: 'translate'
  readonly by: Vec3
  readonly child: SdfNode
}

/** 欧拉旋转（弧度）：`R = Rz · Ry · Rx`；子节点局部坐标换成 `R⁻¹ p`。 */
export interface SdfRotateNode {
  readonly op: 'rotate'
  readonly euler: Vec3
  readonly child: SdfNode
}

/**
 * 缩放：数字 = 均匀缩放，数组 = 非均匀（各分量必须 > 0）。
 *
 * 非均匀缩放的 SDF 是**近似距离**（符号正确、体积正确），依赖"SDF 是精确
 * 欧氏距离"的算法（例如按距离做偏移）要谨慎。
 */
export interface SdfScaleNode {
  readonly op: 'scale'
  readonly by: number | Vec3
  readonly child: SdfNode
}

/** 偏移：`child - amount`；正数外扩、负数内缩。 */
export interface SdfOffsetNode {
  readonly op: 'offset'
  readonly amount: number
  readonly child: SdfNode
}

/** SDF 错误码。HTTP 层按它决定状态码（见 README）。 */
export const SDF_ERROR_CODES = [
  /** 树或请求参数不合法（节点、深度、节点数、bounds、resolution、padding）。HTTP 400。 */
  'sdf-invalid-tree',
  /** 表面不在包围盒内，或无限平面没有与盒求交；libfive 返回空网格。HTTP 422。 */
  'sdf-mesh-empty',
  /** 单次 mesh 超时；worker 会被终止，句柄全部失效。HTTP 504/422。 */
  'sdf-mesh-timeout',
  /** 内核装载失败、worker 崩溃、wasm 异常或已关闭的内核。HTTP 500/503。 */
  'sdf-kernel-error',
] as const

/** SDF 错误码。 */
export type SdfErrorCode = (typeof SDF_ERROR_CODES)[number]

/**
 * 结构化内核错误。
 *
 * 是**值**也是 `Error`（本包用类抛出，便于 `try/catch` 与堆栈），
 * `isSdfKernelError` 按形状判断，跨 worker 序列化后仍然成立。
 */
export interface SdfKernelError {
  readonly code: SdfErrorCode
  readonly message: string
  /** 出错的字段路径（`node.r`、`node.children[1]`、`bounds.min[2]`、`resolution` …）。 */
  readonly field?: string | undefined
}

/** `SdfKernelError` 的 `Error` 实现。`field` 恒存在（可能为 `undefined`）。 */
export class SdfKernelException extends Error implements SdfKernelError {
  readonly code: SdfErrorCode
  readonly field: string | undefined

  constructor(code: SdfErrorCode, message: string, field?: string) {
    super(message)
    this.name = 'SdfKernelError'
    this.code = code
    this.field = field
  }
}

/** 构造 `SdfKernelException` 的简写。 */
export function sdfError(
  code: SdfErrorCode,
  message: string,
  field?: string,
): SdfKernelException {
  return new SdfKernelException(code, message, field)
}

/** 按形状判断是否是 SDF 内核错误（兼容跨 worker 的普通对象）。 */
export function isSdfKernelError(value: unknown): value is SdfKernelError {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { code?: unknown; message?: unknown }
  return (
    typeof candidate.code === 'string' &&
    (SDF_ERROR_CODES as readonly string[]).includes(candidate.code) &&
    typeof candidate.message === 'string'
  )
}

/** 把未知异常归一成契约错误；已经是 SDF 错误时原样返回。 */
export function sdfErrorFromUnknown(
  error: unknown,
  fallback: SdfErrorCode = 'sdf-kernel-error',
  fallbackMessage = 'SDF 内核操作失败',
  field?: string,
): SdfKernelException {
  if (error instanceof SdfKernelException) return error
  if (isSdfKernelError(error)) return new SdfKernelException(error.code, error.message, error.field)
  const message = error instanceof Error ? error.message : String(error)
  return new SdfKernelException(fallback, `${fallbackMessage}：${message}`, field)
}

/** 可跨 `postMessage` 的错误载荷（普通对象，不带堆栈）。 */
export interface SdfErrorPayload {
  readonly code: SdfErrorCode
  readonly message: string
  readonly field?: string | undefined
}

/** 把错误转成 worker 载荷；`undefined` 字段不落进对象。 */
export function toSdfErrorPayload(error: unknown): SdfErrorPayload {
  const normalized = sdfErrorFromUnknown(error)
  return {
    code: normalized.code,
    message: normalized.message,
    ...(normalized.field === undefined ? {} : { field: normalized.field }),
  }
}

/** `mesh()` 的结果：网格 + 本次求解的溯源信息。 */
export interface SdfMesh {
  /** 与 `bio-mesh` 同构；顶点共享、索引连续，可直接交给渲染或减面。 */
  readonly mesh: MeshData
  /** libfive 实际的每轴 octree cell 数（2 的幂，可能与请求的 resolution 不同）。 */
  readonly cells: number
  /** wasm 内部计时（毫秒），不含建树与 JS 侧转换。 */
  readonly meshMs: number
  readonly vertexCount: number
  readonly triangleCount: number
  /** libfive 的有效最小特征尺寸（最长边 / resolution，米）。 */
  readonly minFeature: number
  /** 实际用于求解的包围盒（已按 padding 外扩）。 */
  readonly bounds: SdfBounds
  /** 调用方请求的 resolution。 */
  readonly resolution: number
  /** 实际生效的 padding（米）：`max(请求 padding, 0.5 × cell)`。 */
  readonly padding: number
  /** `sdfKey` 的稳定缓存键；相同输入得到同一 key。 */
  readonly key: string
  /** 本次结果是否来自 worker 内 LRU 缓存。 */
  readonly cached: boolean
}

/**
 * SDF 内核（SPI）。
 *
 * 实现有两层：`LibfiveSdfKernel`（进程内直接调 wasm，供 bench / 测试 / 单线程
 * 服务用）与 `SdfWorkerKernel`（Node `worker_threads` + 串行队列，默认实现）。
 *
 * 生命周期：
 *
 *  - `createTree` 分配一个 wasm 句柄，`dispose` 释放；句柄只在当前 worker
 *    存活期间有效。`mesh(node, …)` **不要求**调用方持有句柄，内部自建自销；
 *  - `close` 之后所有操作以 `sdf-kernel-error` 拒绝；
 *  - `dispose` 幂等：不存在的句柄直接忽略。
 */
export interface SdfKernel {
  /** 实现标识，例如 `libfive@918387a + bio-sdf-wrapper@1`。 */
  readonly version: string
  /** 把 SDF 树放进内核，返回 wasm 句柄（供需要复用的调用方）。 */
  createTree(node: SdfNode): Promise<number>
  /**
   * 建树 + Dual Contouring 提网格。
   *
   * `bounds` 是**内容**包围盒；内核会按 `padding` 外扩（省略时 1.5 × cell），
   * 并保证至少外扩半个 cell——表面正好贴在盒面时 libfive 会缺面。
   */
  mesh(
    node: SdfNode,
    bounds: SdfBounds,
    resolution: number,
    padding?: number,
  ): Promise<SdfMesh>
  /** 释放句柄；不存在时静默返回（幂等）。 */
  dispose(handle: number): Promise<void>
  /** wasm 线性内存字节数（诊断 / 限额用）。 */
  heapBytes(): Promise<number>
  /** 关闭内核；之后所有操作以 `sdf-kernel-error` 拒绝。 */
  close(): Promise<void>
}
