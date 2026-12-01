/**
 * 主线程 ↔ OCCT worker 的内部协议。
 *
 * 这个协议**不是** `bio-solid` 契约：契约是 `SolidKernel`（可换原生后端），
 * 这里只是本实现的进程内消息格式，字段可以随 worker 调整。
 *
 * 约定：
 * - 一个请求一个 `id`，回复必须带同一个 `id`；
 * - 失败回复是 `{ok:false,error}`，错误是 `bio-solid` 的值类型；
 * - import 的字节用 Transferable（`ArrayBuffer`）传，避免 64 MB 复制；
 * - 启动成功/失败各有一条主动消息（`ready` / `init-error`），主线程据此
 *   决定"懒启动"完成还是返回 503。
 */

import type {
  BooleanOp,
  GeoBrepOp,
  GeoCurvePoleEdit,
  GeoCurveSpec,
  GeoCurveTessellationOptions,
  GeoCurveWeightEdit,
  GeoNurbsCurveSpec,
  GeoShapeSpec,
  GeoSurfaceSpec,
  GeoTrimPlane,
  ImportFormat,
  IoFormat,
  PrimitiveKind,
  SolidErrorCode,
  SolidKernelError,
  SolidRay,
  TessellationOptions,
  Vec3,
} from '@building-in-one/bio-solid'

/** worker 支持的操作名（与 `solid-kernel.ts` 一一对应）。 */
export const SOLID_WORKER_OPS = [
  'status',
  'create',
  'boolean',
  'transform',
  'tessellate',
  'query',
  'import',
  'export',
  'dispose',
  // 几何 shape（P169/M1b）：与 body 分开的命名空间，但共用同一个 worker。
  'geo-create',
  'geo-update',
  'geo-tessellate',
  'geo-raycast',
  'geo-dispose',
  // 几何曲面（M3）：拉伸/旋转/放样/扫掠/patch，独立 id 命名空间。
  'surface-create',
  'surface-tessellate',
  'surface-dispose',
  // 精确曲线（P170/M2b）：`curve-N` 命名空间，同样共用一个 worker。
  'geo-curve-create',
  'geo-curve-tessellate',
  'geo-curve-project',
  'geo-curve-dispose',
  // 真 NURBS 控制点曲线（阶段 B）：建/读/改极点/改权值，同一 `curve-N` 命名空间。
  'geo-curve-nurbs-create',
  'geo-curve-control-points',
  'geo-curve-set-poles',
  'geo-curve-set-weights',
  // 节点编辑（P218）：插入/删除节点，同一 curveId 重建，返回编辑后的控制点。
  'geo-curve-insert-knot',
  'geo-curve-remove-knot',
  // 曲线编辑（M2b）：求交 / 分割 / 修剪 / 偏移，都只产生新 id、不动源曲线。
  'geo-curve-intersect',
  'geo-curve-divide',
  'geo-curve-split',
  'geo-curve-trim',
  'geo-curve-offset',
  // B-rep 编辑（M4）：圆角/倒角/抽壳/偏移/加厚/截面，结果进 `brep-N` 命名空间。
  'brep-apply',
  // 曲面级 B-rep（M3 收尾）：缝合 / 按平面修剪 / 按闭合边界修剪，结果同样进 `brep-N`。
  'brep-sew',
  'brep-trim',
  // 曲面历史（S3）：按闭合边界修剪 + 重建链重放（trimmed/joined 显示）。
  'brep-trim-curves',
  'brep-chain',
  'brep-tessellate',
  'brep-dispose',
  // 多重曲面（P259）：捕获精确定义/拓扑/网格，或从 BRep 字节还原。
  'brep-capture',
  // 单张面捕获（P261 ExtractSrf）：按面序取一张面做独立快照。
  'brep-capture-face',
  // 一组面捕获（P266 面级 Split）：选中面缝成壳后做同一份快照。
  'brep-capture-faces',
  'surface-capture',
  'brep-restore',
] as const

/** 操作名。 */
export type SolidWorkerOp = (typeof SOLID_WORKER_OPS)[number]

/** 启动参数（主线程通过 `workerData` 传入）。 */
export interface SolidWorkerInitData {
  /** wasm 线性内存预算（字节）。超过后拒绝新建体。 */
  readonly maxHeapBytes: number
  /** body 数上限。 */
  readonly maxBodies: number
  /** 覆盖 opencascade.js dist 目录（自定义构建 / 验收隔离）。 */
  readonly occtDir?: string
}

/** 主线程 → worker。 */
export interface SolidWorkerRequest {
  readonly id: number
  readonly op: SolidWorkerOp
  readonly payload: unknown
}

/** worker 启动成功的主动消息。 */
export interface SolidWorkerReady {
  readonly type: 'ready'
  readonly version: string
  readonly wasmBytes: number
  readonly loadMs: number
  readonly heapBytes: number
  readonly rssBytes: number
}

/** worker 启动失败。之后所有请求都以 `solid-kernel-unavailable` 拒绝。 */
export interface SolidWorkerInitError {
  readonly type: 'init-error'
  readonly error: SolidKernelError
}

/** 单个请求的回复。 */
export interface SolidWorkerReply {
  readonly type: 'reply'
  readonly id: number
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: SolidKernelError
}

/** worker → 主线程。 */
export type SolidWorkerMessage = SolidWorkerReady | SolidWorkerInitError | SolidWorkerReply

/* ───────────── 各操作的 payload（主线程填、worker 校验） ───────────── */

export interface StatusPayload {}

export interface CreatePayload {
  readonly kind: PrimitiveKind
  readonly size: readonly number[]
  readonly position?: readonly number[]
}

export interface BooleanPayload {
  readonly op: BooleanOp
  readonly a: string
  readonly b: string
}

export interface RotatePayload {
  readonly axis: readonly number[]
  readonly angle: number
  readonly center?: readonly number[]
}

export interface TransformPayload {
  readonly bodyId: string
  readonly translate?: readonly number[]
  readonly rotate?: RotatePayload
  readonly scale?: number
}

export interface TessellatePayload {
  readonly bodyId: string
  readonly options?: TessellationOptions
}

export interface QueryPayload {
  readonly bodyId: string
  readonly kind: 'mass' | 'bbox' | 'valid' | 'ray'
  readonly withInertia?: boolean
  readonly ray?: SolidRay
}

export interface ImportPayload {
  readonly format: ImportFormat
  readonly bytes: Uint8Array
}

export interface ExportPayload {
  readonly bodyId: string
  readonly format: IoFormat
}

export interface DisposePayload {
  readonly bodyId: string
}

/* ───────────── 几何 shape（P169/M1b）───────────── */

export interface CreateGeoShapePayload {
  readonly spec: GeoShapeSpec
}

export interface UpdateGeoShapePayload {
  readonly shapeId: string
  readonly spec: GeoShapeSpec
}

export interface TessellateGeoShapePayload {
  readonly shapeId: string
  readonly options?: TessellationOptions
}

export interface RaycastGeoShapePayload {
  readonly shapeId: string
  readonly ray: SolidRay
}

export interface DisposeGeoShapePayload {
  readonly shapeId: string
}

/* ───────────── 几何曲面（M3）───────────── */

export interface CreateGeoSurfacePayload {
  readonly spec: GeoSurfaceSpec
}

export interface TessellateGeoSurfacePayload {
  readonly surfaceId: string
  readonly options?: TessellationOptions
}

export interface DisposeGeoSurfacePayload {
  readonly surfaceId: string
}

/* ───────────── 精确曲线（P170/M2b）───────────── */

export interface CreateGeoCurvePayload {
  readonly spec: GeoCurveSpec
}

export interface TessellateGeoCurvePayload {
  readonly curveId: string
  readonly options?: GeoCurveTessellationOptions
}

export interface ProjectGeoCurvePayload {
  readonly curveId: string
  readonly point: Vec3
}

export interface DisposeGeoCurvePayload {
  readonly curveId: string
}

/** 真 NURBS 建曲线：worker 用 `parseGeoNurbsCurveSpec` 复核。 */
export interface CreateGeoNurbsCurvePayload {
  readonly spec: GeoNurbsCurveSpec
}

/** 读真实控制点；圆/弧/椭圆/段返回 null。 */
export interface ReadGeoCurveControlPointsPayload {
  readonly curveId: string
}

/** 改极点（同一 curveId 重建）：worker 用 `parseGeoCurvePoleEdits` 复核。 */
export interface SetGeoCurvePolesPayload {
  readonly curveId: string
  readonly edits: readonly GeoCurvePoleEdit[]
}

/** 改权值（只有有理曲线）：worker 用 `parseGeoCurveWeightEdits` 复核。 */
export interface SetGeoCurveWeightsPayload {
  readonly curveId: string
  readonly edits: readonly GeoCurveWeightEdit[]
}

/**
 * 插入节点（P218）：`u` 是曲线参数（不是归一化参数），`times` 缺省 1。
 *
 * worker 用 `parseGeoCurveKnotInsert` 复核结构，再按曲线数据判 u 区间与
 * times <= degree。
 */
export interface InsertGeoCurveKnotPayload {
  readonly curveId: string
  readonly u: number
  readonly times?: number
}

/** 删除节点（P218）：`index` 是 1 基 distinct 节点下标，`times` 缺省 1。 */
export interface RemoveGeoCurveKnotPayload {
  readonly curveId: string
  readonly index: number
  readonly times?: number
}

export interface IntersectGeoCurvesPayload {
  readonly a: string
  readonly b: string
}

export interface SplitGeoCurvePayload {
  readonly curveId: string
  /** 归一化内部分割点（严格升序，落在 (0,1)）。 */
  readonly parameters: readonly number[]
}

export interface TrimGeoCurvePayload {
  readonly curveId: string
  readonly start: number
  readonly end: number
}

export interface OffsetGeoCurvePayload {
  readonly curveId: string
  /** 带符号偏移距离（米，正 = 离心方向；不能为 0）。 */
  readonly distance: number
}

/* ───────────── B-rep 编辑（M4）───────────── */

export interface ApplyGeoBrepPayload {
  /** 已由主线程按 `GeoBrepOp` 传入；worker 仍用 `parseGeoBrepOp` 复核。 */
  readonly op: GeoBrepOp
}

/** 曲面缝合（M3 收尾）：worker 用 `parseGeoBrepSew` 复核。 */
export interface SewGeoSurfacesPayload {
  readonly surfaceIds: readonly string[]
  readonly tolerance?: number
}

/** 按平面修剪（M3 收尾）：worker 用 `parseGeoBrepTrim` 复核。 */
export interface TrimGeoSurfacePayload {
  readonly surfaceId: string
  readonly plane: GeoTrimPlane
}

export interface TessellateGeoBrepPayload {
  readonly brepId: string
  readonly options?: TessellationOptions
}

export interface DisposeGeoBrepPayload {
  readonly brepId: string
}

/** worker 内部失败时携带的稳定错误码（测试断言用）。 */
export type SolidWorkerErrorCode = SolidErrorCode
