/**
 * OCCT wasm 内核 worker（Node `worker_threads`）。
 *
 * ## 生命周期
 *
 * 1. 启动：异步加载 `opencascade.js@1.1.1`（CJS 包装 + `wasmBinary`），
 *    成功后给主线程发 `ready`；失败发 `init-error`，之后所有请求回
 *    `solid-kernel-unavailable`，**不退出**——主线程能拿到可读原因。
 * 2. 请求：单线程串行处理。所有 OCCT 调用都在 try/catch 里；
 *    `Standard_Failure` / embind 异常 / wasm 抛出的裸值都归一成契约错误，
 *    **坏参数不会杀 worker**。
 * 3. 退出：主线程 `terminate()`（超时/崩溃隔离）或 `close()`。
 *
 * ## 内存
 *
 * `Map<BodyId, TopoDS_Shape>` 持有全部存活的 BRep。每个 body 占 9.5 KB 起
 * （ADR-0054 实测），布尔/网格化峰值是输入的 2–5 倍。这里不依赖 V8 GC：
 * 形状、拓扑探索器、临时 `gp_Pnt` 都显式 `delete()`，否则 wasm 线性内存
 * 只增不减。`maxHeapBytes` / `maxBodies` 是硬闸门，超限回
 * `solid-memory-limit`，而不是等 Emscripten `abort()` 把线程炸掉。
 *
 * ## 文件 I/O 的坑
 *
 * 该构建的 Emscripten FS 是 MEMFS，OCCT 的 STEP/IGES/BREP 只认**相对路径**
 * （绝对路径 `/tmp/x.step` 会写到奇怪名字甚至读不到，实测）。所以每次
 * 导入/导出用唯一的相对文件名，并在 `finally` 里 unlink。
 * STL 不走 OCCT（`StlAPI_Writer` 在本装载方式下返回 false），由三角网格
 * 直接写 ASCII STL。
 */

import { parentPort, workerData } from 'node:worker_threads'

import {
  SOLID_MAX_IMPORT_BYTES,
  crossVec3,
  decodeBase64,
  dotVec3,
  errorFromUnknown,
  isFiniteNumber,
  isSolidKernelError,
  brepCodecError,
  brepDataCorruptionError,
  brepGeometryInvalidError,
  brepSnapshotImportError,
  lengthVec3,
  normalizeVec3,
  OCCT_BREP_CODEC,
  parseGeoBrepChain,
  parseGeoBrepOp,
  parseGeoBrepSew,
  parseGeoBrepTrim,
  parseGeoBrepTrimCurves,
  parseGeoCurveDivideRequest,
  parseGeoCurveOffsetDistance,
  parseGeoCurveKnotInsert,
  parseGeoCurveKnotRemoval,
  parseGeoCurvePoleEdits,
  parseGeoCurveSpec,
  parseGeoCurveSplitParameters,
  parseGeoCurveTrimRange,
  parseGeoCurveWeightEdits,
  parseGeoNurbsCurveSpec,
  parseGeoShapeSpec,
  parseGeoSurfaceSpec,
  resolveTessellationOptions,
  scaleVec3,
  solidError,
  subtractVec3,
  validateMesh,
  writeStlAscii,
} from '@building-in-one/bio-solid'
import type {
  BooleanOp,
  GeoBrepChainStep,
  GeoBrepResult,
  GeoBrepResultKind,
  GeoBrepSnapshot,
  GeoCurveControlPoints,
  GeoCurveDivideRequest,
  GeoCurveDivision,
  GeoCurveDivisionPoint,
  GeoCurveInfo,
  GeoCurveIntersection,
  GeoCurveKind,
  GeoCurveKnotEditResult,
  GeoCurveProjection,
  GeoCurveSegment,
  GeoCurveSpec,
  GeoCurveTessellation,
  GeoCurveTessellationOptions,
  GeoShapeInfo,
  GeoShapeKind,
  GeoShapeRayHit,
  GeoShapeSpec,
  GeoShapeTessellation,
  GeoSurfaceInfo,
  GeoSurfaceKind,
  GeoSurfaceSpec,
  GeoSurfaceTessellation,
  GeoTrimCurveCutter,
  GeoTrimCurveKeep,
  GeoTrimPlane,
  GeoNurbsCurveSpec,
  ImportFormat,
  IoFormat,
  MassProperties,
  MeshData,
  MeshEdge,
  PrimitiveKind,
  RayHit,
  SolidBBox,
  SolidKernelError,
  TessellationOptions,
  Vec3,
} from '@building-in-one/bio-solid'

import {
  OCCT_INSTALL_HINT,
  loadOcct,
} from './solid-loader.ts'
import type {
  OcctAxis2,
  OcctBSplineCurve,
  OcctBounds,
  OcctCurveHandle,
  OcctIntegerArray,
  OcctLoadResult,
  OcctModule,
  OcctPoint,
  OcctPntArray,
  OcctRealArray,
  OcctShape,
  OcctWire,
} from './solid-loader.ts'
import type {
  SolidWorkerInitData,
  SolidWorkerMessage,
  SolidWorkerRequest,
  StatusPayload,
} from './solid-worker-protocol.ts'

if (parentPort === null) {
  throw new Error('solid-worker 必须在 worker_threads 中运行')
}
const port = parentPort

const initData = (workerData ?? {}) as Partial<SolidWorkerInitData>
const maxHeapBytes = isFiniteNumber(initData.maxHeapBytes) ? initData.maxHeapBytes : 1_500 * 1024 * 1024
const maxBodies = isFiniteNumber(initData.maxBodies) ? initData.maxBodies : 10_000
if (typeof initData.occtDir === 'string' && initData.occtDir.length > 0) {
  process.env.BIO_SOLID_OCCT_DIR = initData.occtDir
}

interface StoredGeoShape {
  readonly shape: OcctShape
  readonly kind: GeoShapeKind
}

interface StoredGeoSurface {
  readonly shape: OcctShape
  readonly kind: GeoSurfaceKind
}

/** B-rep 编辑结果：形状 + 操作种类（tessellate 不需要重算 kind）。 */
interface StoredBrep {
  readonly shape: OcctShape
  readonly kind: GeoBrepResultKind
}

/**
 * 一条精确曲线：同时持有 Geom 句柄（投影用）与 B-Rep 边（长度/包围盒/采样用）。
 *
 * 两者都引用同一份几何：句柄让我们能用 `GeomAPI_ProjectPointOnCurve` 拿到
 * 解析最近点，边让 `BRepGProp` / `BRepBndLib` / `BRepAdaptor_Curve` 直接工作。
 * `firstParameter` / `lastParameter` 在建曲线时从 Geom 对象取一次，用于把
 * 投影参数归一化到 `[0,1]`。
 */
interface StoredGeoCurve {
  readonly curve: OcctCurveHandle
  readonly edge: OcctShape
  readonly kind: GeoCurveKind
  /**
   * 内核对象本身是否就是 `Geom_BSplineCurve`（而不是包了一层的
   * `Geom_TrimmedCurve` / `Geom_OffsetCurve`，也不是解析二次曲线）。
   *
   * 控制点读写只对这个值为 true 的曲线开放：spline / nurbs 直接建出
   * `Geom_BSplineCurve`；split/trim/offset 的结果只是基曲线的参数区间/偏移，
   * 不拥有自己的 poles/knots 数组，读出来再重建会把段撑回整条源曲线。
   */
  readonly bsplineCurve: boolean
  readonly firstParameter: number
  readonly lastParameter: number
  readonly closed: boolean
  /** 特征半径：圆/弧为半径，椭圆为长半轴（chord → 分段数换算用）。 */
  readonly radius: number
  readonly length: number
  /**
   * 曲线所在平面的法向，**朝向"绕它逆时针走"的方向**（`offsetGeoCurve` 的
   * 正距离沿它向离心方向外扩）。圆/椭圆取创建时给的法向；三点弧按
   * `cross(through-start, end-through)` 定出走向；样条没有平面法向，为 `null`
   * （所以样条不支持偏移）。
   */
  readonly normal: Vec3 | null
  /** 椭圆的半轴；非椭圆为 `null`（段长度要用参数积分而不是 GProp）。 */
  readonly ellipse: { readonly majorRadius: number; readonly minorRadius: number } | null
}

const bodies = new Map<string, OcctShape>()
/**
 * 几何 shape 与 body **分开**命名空间：`shape-N` 不会和 `body-N` 撞号，
 * 调用方把 body 的 id 传进 shape 操作时会得到 `solid-body-not-found`，
 * 而不是误操作另一个对象。
 */
const geoShapes = new Map<string, StoredGeoShape>()
/**
 * 几何曲面（M3）再开一个 `surface-N` 命名空间。拉伸/旋转/放样/扫掠/patch
 * 的结果可能是实体（带端盖），但它们是"曲面体"语义，不参与 body 的布尔/IO，
 * 所以不能复用 `bodies`——否则 `dispose` 会在两个契约之间串味。
 */
const geoSurfaces = new Map<string, StoredGeoSurface>()
/** 精确曲线独立命名空间：`curve-N`。 */
const geoCurves = new Map<string, StoredGeoCurve>()
/**
 * B-rep 编辑结果独立命名空间：`brep-N`（M4）。
 *
 * 编辑结果不能塞回 `bodies`：body 的 `dispose`/布尔/IO 语义与编辑结果不同，
 * 混用会让"释放编辑结果"看起来像删了一个 body。源对象也不被改动。
 */
const breps = new Map<string, StoredBrep>()
let loaded: OcctLoadResult | null = null
let initError: SolidKernelError | null = null
let initPromise: Promise<OcctLoadResult> | null = null
let sequence = 0
let geoSequence = 0
let surfaceSequence = 0
let curveSequence = 0
let brepSequence = 0
let fileSequence = 0

/* ─────────────────────────── 初始化 ─────────────────────────── */

function post(message: SolidWorkerMessage): void {
  port.postMessage(message)
}

function rssBytes(): number {
  return process.memoryUsage().rss
}

async function initialize(): Promise<OcctLoadResult> {
  try {
    const result = await loadOcct()
    loaded = result
    post({
      type: 'ready',
      version: result.version,
      wasmBytes: result.wasmBytes,
      loadMs: result.loadMs,
      heapBytes: result.oc.HEAPU8.byteLength,
      rssBytes: rssBytes(),
    })
    return result
  } catch (error) {
    initError = errorFromUnknown(
      error,
      'solid-kernel-unavailable',
      `OCCT wasm 加载失败。${OCCT_INSTALL_HINT}`,
    )
    post({ type: 'init-error', error: initError })
    throw initError
  }
}

function ensureLoaded(): Promise<OcctLoadResult> {
  if (initError !== null) return Promise.reject(initError)
  if (loaded !== null) return Promise.resolve(loaded)
  initPromise ??= initialize()
  return initPromise
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function safeDelete(value: { delete(): void } | null | undefined): void {
  if (value === null || value === undefined) return
  try {
    value.delete()
  } catch {
    // 释放失败不影响请求语义；不能因为清理异常把成功结果改写成失败。
  }
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw solidError('solid-invalid-parameter', '请求 payload 必须是对象', field)
  }
  return value as Record<string, unknown>
}

function requireString(record: Record<string, unknown>, field: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw solidError('solid-invalid-parameter', `缺少或非法的 ${field}`, field)
  }
  return value
}

function requireNumber(record: Record<string, unknown>, field: string): number {
  const value = record[field]
  if (!isFiniteNumber(value)) {
    throw solidError('solid-invalid-parameter', `${field} 必须是有限数`, field)
  }
  return value
}

function asVec3(value: unknown, field: string): Vec3 {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !isFiniteNumber(value[0]) ||
    !isFiniteNumber(value[1]) ||
    !isFiniteNumber(value[2])
  ) {
    throw solidError('solid-invalid-parameter', `${field} 必须是 [x,y,z] 三个有限数`, field)
  }
  return [value[0], value[1], value[2]]
}

function optionalVec3(record: Record<string, unknown>, field: string): Vec3 | undefined {
  const value = record[field]
  return value === undefined ? undefined : asVec3(value, field)
}

function guardHeap(): void {
  if (loaded === null) return
  const heap = loaded.oc.HEAPU8.byteLength
  if (heap > maxHeapBytes) {
    throw solidError(
      'solid-memory-limit',
      `wasm 线性内存 ${(heap / 1024 / 1024).toFixed(1)} MB 超过预算 ` +
        `${(maxHeapBytes / 1024 / 1024).toFixed(0)} MB；请 dispose 不再需要的 body，或切换原生后端。`,
    )
  }
}

function registerBody(shape: OcctShape): string {
  if (shape.IsNull()) {
    safeDelete(shape)
    throw solidError('solid-operation-failed', '内核返回了空形状')
  }
  if (bodies.size >= maxBodies) {
    safeDelete(shape)
    throw solidError('solid-memory-limit', `body 数已达上限 ${maxBodies}；请 dispose 不再需要的 body。`)
  }
  guardHeap()
  sequence += 1
  const bodyId = `body-${sequence}`
  bodies.set(bodyId, shape)
  return bodyId
}

function bodyOf(bodyId: string): OcctShape {
  const shape = bodies.get(bodyId)
  if (shape === undefined) {
    throw solidError('solid-body-not-found', `body 不存在或已 dispose：${bodyId}`, 'bodyId')
  }
  return shape
}

function bodyIdOf(record: Record<string, unknown>): string {
  return requireString(record, 'bodyId')
}

function faceCountOf(oc: OcctModule, shape: OcctShape): number {
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let count = 0
  try {
    while (explorer.More()) {
      count += 1
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  return count
}

/** 读 `Bnd_Box` 并校验有限性（`boundsOf` 与 `curveBoundsOf` 共用）。 */
function readBounds(bounds: OcctBounds): SolidBBox {
  const min: Vec3 = [bounds.GetXmin(), bounds.GetYmin(), bounds.GetZmin()]
  const max: Vec3 = [bounds.GetXmax(), bounds.GetYmax(), bounds.GetZmax()]
  if (min.some((value) => !Number.isFinite(value)) || max.some((value) => !Number.isFinite(value))) {
    throw solidError('solid-operation-failed', '形状没有有限包围盒（可能是空壳）')
  }
  return { min, max }
}

function boundsOf(oc: OcctModule, shape: OcctShape, useTriangulation = true): SolidBBox {
  const bounds = new oc.Bnd_Box_1()
  try {
    // body 用已有三角化加速；几何 shape 建完还没有网格（或网格是 wire），
    // 必须让 OCCT 直接按几何算，否则会拿到空盒（spike 结论）。
    oc.BRepBndLib.Add(shape, bounds, useTriangulation)
    return readBounds(bounds)
  } finally {
    safeDelete(bounds)
  }
}

/**
 * 曲线的**紧**包围盒（`BRepBndLib.AddOptimal`）。
 *
 * 为什么曲线不用 `boundsOf`：`BRepBndLib.Add` 对 BSpline 取**控制点盒**、
 * 对 `Geom_OffsetCurve` 取保守盒，实测都明显偏大——
 * 3 点样条的 `y∈[0,1.375]`（真实峰值 1）、圆 r=2 外偏 0.5 后盒到 ±2.517
 * （真实 ±2.5）、椭圆偏移盒到 ±3.534/±2.032（真实 ±3.5/±2）。这些都是
 * "上界"，不是错误，但 UI 取景/对齐会被撑大；AddOptimal 对曲线做数值寻优，
 * 实测与解析值相差 <= 2e-5 m（闭合样条的控制点盒到 ±2.0265，AddOptimal
 * 给 ±2.0000），代价是每条曲线多一次寻优——曲线只有一条边，代价可接受。
 */
function curveBoundsOf(oc: OcctModule, shape: OcctShape): SolidBBox {
  const bounds = new oc.Bnd_Box_1()
  try {
    oc.BRepBndLib.AddOptimal(shape, bounds, false, false)
    return readBounds(bounds)
  } finally {
    safeDelete(bounds)
  }
}

/**
 * 质量属性。
 *
 * `withInertia` 只在需要时算：`MatrixOfInertia` 相对质心，9 个数行主序，
 * 单位 kg·m²（密度按 1 计，与 OCCT `GProp_GProps` 的口径一致）。
 */
function massOf(oc: OcctModule, shape: OcctShape, withInertia = false): MassProperties {
  const volumeProps = new oc.GProp_GProps_1()
  const surfaceProps = new oc.GProp_GProps_1()
  try {
    oc.BRepGProp.VolumeProperties_1(shape, volumeProps, false, false, false)
    oc.BRepGProp.SurfaceProperties_1(shape, surfaceProps, false, false)
    const centroid = volumeProps.CentreOfMass()
    let centre: Vec3
    try {
      centre = [centroid.X(), centroid.Y(), centroid.Z()]
    } finally {
      safeDelete(centroid)
    }
    let inertia: number[] | undefined
    if (withInertia) {
      const matrix = volumeProps.MatrixOfInertia()
      try {
        inertia = [
          matrix.Value(1, 1),
          matrix.Value(1, 2),
          matrix.Value(1, 3),
          matrix.Value(2, 1),
          matrix.Value(2, 2),
          matrix.Value(2, 3),
          matrix.Value(3, 1),
          matrix.Value(3, 2),
          matrix.Value(3, 3),
        ]
      } finally {
        safeDelete(matrix)
      }
    }
    const volume = volumeProps.Mass()
    const area = surfaceProps.Mass()
    const bounds = boundsOf(oc, shape)
    return inertia === undefined
      ? { volume, area, centroid: centre, bounds }
      : { volume, area, centroid: centre, inertia, bounds }
  } finally {
    safeDelete(volumeProps)
    safeDelete(surfaceProps)
  }
}

function translateShape(oc: OcctModule, shape: OcctShape, offset: Vec3): OcctShape {
  const trsf = new oc.gp_Trsf_1()
  const vector = new oc.gp_Vec_4(offset[0], offset[1], offset[2])
  try {
    trsf.SetTranslation_1(vector)
    const builder = new oc.BRepBuilderAPI_Transform_2(shape, trsf, true)
    try {
      return builder.Shape()
    } finally {
      safeDelete(builder)
    }
  } finally {
    safeDelete(vector)
    safeDelete(trsf)
  }
}

/* ─────────────────────────── 操作 ─────────────────────────── */

function opCreate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const kind = record.kind
  if (kind !== 'box' && kind !== 'cylinder' && kind !== 'cone' && kind !== 'sphere') {
    throw solidError(
      'solid-invalid-parameter',
      `未知的基本体 kind：${String(kind)}（可选 box / cylinder / cone / sphere）`,
      'kind',
    )
  }
  const sizeRaw = record.size
  if (!Array.isArray(sizeRaw)) {
    throw solidError('solid-invalid-parameter', 'size 必须是数值数组', 'size')
  }
  const size = sizeRaw.map((value, index) => {
    if (!isFiniteNumber(value)) {
      throw solidError('solid-invalid-parameter', `size[${index}] 必须是有限数`, `size[${index}]`)
    }
    return value
  })
  const positive = (index: number, allowZero = false): number => {
    const value = size[index]
    if (value === undefined || (allowZero ? value < 0 : value <= 0)) {
      throw solidError(
        'solid-invalid-parameter',
        `size[${index}] 必须${allowZero ? '非负' : '大于 0'}`,
        `size[${index}]`,
      )
    }
    return value
  }

  let maker: { Shape(): OcctShape } & { delete(): void }
  switch (kind as PrimitiveKind) {
    case 'box': {
      const dx = positive(0)
      const dy = positive(1)
      const dz = positive(2)
      maker = new oc.BRepPrimAPI_MakeBox_1(dx, dy, dz)
      break
    }
    case 'cylinder': {
      const radius = positive(0)
      const height = positive(1)
      maker = new oc.BRepPrimAPI_MakeCylinder_1(radius, height)
      break
    }
    case 'cone': {
      const radius1 = positive(0)
      const radius2 = positive(1, true)
      const height = positive(2)
      maker = new oc.BRepPrimAPI_MakeCone_1(radius1, radius2, height)
      break
    }
    case 'sphere': {
      const radius = positive(0)
      maker = new oc.BRepPrimAPI_MakeSphere_1(radius)
      break
    }
  }

  let shape: OcctShape
  try {
    shape = maker.Shape()
  } finally {
    safeDelete(maker)
  }
  const position = optionalVec3(record, 'position')
  if (position !== undefined) {
    const moved = translateShape(oc, shape, position)
    safeDelete(shape)
    shape = moved
  }
  const bodyId = registerBody(shape)
  return { bodyId, mass: massOf(oc, shape), faceCount: faceCountOf(oc, shape) }
}

function opBoolean(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const op = record.op
  if (op !== 'union' && op !== 'cut' && op !== 'common') {
    throw solidError('solid-invalid-parameter', `未知布尔运算：${String(op)}`, 'op')
  }
  const a = requireString(record, 'a')
  const b = requireString(record, 'b')
  if (a === b) {
    throw solidError('solid-invalid-parameter', '布尔运算的两个 body 不能相同', 'b')
  }
  const shapeA = bodyOf(a)
  const shapeB = bodyOf(b)
  let operation: { Shape(): OcctShape; IsDone?(): boolean } & { delete(): void }
  switch (op as BooleanOp) {
    case 'union':
      operation = new oc.BRepAlgoAPI_Fuse_3(shapeA, shapeB)
      break
    case 'cut':
      operation = new oc.BRepAlgoAPI_Cut_3(shapeA, shapeB)
      break
    case 'common':
      operation = new oc.BRepAlgoAPI_Common_3(shapeA, shapeB)
      break
  }
  let shape: OcctShape
  try {
    if (operation.IsDone !== undefined && !operation.IsDone()) {
      throw solidError('solid-operation-failed', '布尔运算未完成（输入可能不相交或退化）')
    }
    shape = operation.Shape()
  } finally {
    safeDelete(operation)
  }
  const bodyId = registerBody(shape)
  return { bodyId, mass: massOf(oc, shape), faceCount: faceCountOf(oc, shape) }
}

function opTransform(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const bodyId = bodyIdOf(record)
  const shape = bodyOf(bodyId)
  const translateValue = record.translate
  const rotateValue = record.rotate
  const scaleValue = record.scale
  if (translateValue === undefined && rotateValue === undefined && scaleValue === undefined) {
    throw solidError(
      'solid-invalid-parameter',
      'transform 至少需要 translate / rotate / scale 之一',
      'translate',
    )
  }
  const translate = translateValue === undefined ? undefined : asVec3(translateValue, 'translate')
  const scale =
    scaleValue === undefined ? undefined : isFiniteNumber(scaleValue) && scaleValue > 0 ? scaleValue : (() => {
      throw solidError('solid-invalid-parameter', 'scale 必须是有限正数', 'scale')
    })()

  const resultTrsf = new oc.gp_Trsf_1()
  try {
    // 顺序固定：缩放 → 旋转 → 平移。gp_Trsf.Multiply 是 this = this * other，
    // 所以按平移、旋转、缩放的顺序乘，得到 T * R * S。
    if (translate !== undefined) {
      const t = new oc.gp_Trsf_1()
      const vec = new oc.gp_Vec_4(translate[0], translate[1], translate[2])
      try {
        t.SetTranslation_1(vec)
        resultTrsf.Multiply(t)
      } finally {
        safeDelete(vec)
        safeDelete(t)
      }
    }
    if (rotateValue !== undefined) {
      const rotate = requireRecord(rotateValue, 'rotate')
      const axis = asVec3(rotate.axis, 'rotate.axis')
      const direction = normalizeVec3(axis)
      if (direction === null) {
        throw solidError('solid-invalid-parameter', 'rotate.axis 不能是零向量', 'rotate.axis')
      }
      const angle = requireNumber(rotate, 'angle')
      const center = optionalVec3(rotate, 'center')
      const r = new oc.gp_Trsf_1()
      const ax1 = new oc.gp_Ax1_2(new oc.gp_Pnt_3(0, 0, 0), new oc.gp_Dir_4(...direction))
      try {
        r.SetRotation_1(ax1, angle)
        if (center !== undefined) {
          // R_c(p) = R(p - c) + c = R p + (c - R c)
          const centerPoint = new oc.gp_Pnt_3(center[0], center[1], center[2])
          let rotatedCenter: OcctPoint | null = null
          let delta: Vec3
          try {
            rotatedCenter = centerPoint.Transformed(r)
            delta = [
              center[0] - rotatedCenter.X(),
              center[1] - rotatedCenter.Y(),
              center[2] - rotatedCenter.Z(),
            ]
          } finally {
            safeDelete(rotatedCenter)
            safeDelete(centerPoint)
          }
          const shift = new oc.gp_Vec_4(delta[0], delta[1], delta[2])
          try {
            r.SetTranslationPart(shift)
          } finally {
            safeDelete(shift)
          }
        }
        resultTrsf.Multiply(r)
      } finally {
        safeDelete(ax1)
        safeDelete(r)
      }
    }
    if (scale !== undefined) {
      const s = new oc.gp_Trsf_1()
      try {
        s.SetScaleFactor(scale)
        resultTrsf.Multiply(s)
      } finally {
        safeDelete(s)
      }
    }
    const builder = new oc.BRepBuilderAPI_Transform_2(shape, resultTrsf, true)
    let moved: OcctShape
    try {
      moved = builder.Shape()
    } finally {
      safeDelete(builder)
    }
    if (moved.IsNull()) {
      safeDelete(moved)
      throw solidError('solid-operation-failed', '变换结果为空形状')
    }
    bodies.set(bodyId, moved)
    safeDelete(shape)
    return { bodyId, mass: massOf(oc, moved), faceCount: faceCountOf(oc, moved) }
  } finally {
    safeDelete(resultTrsf)
  }
}

/**
 * 从 B-Rep 边离散出折线（不是网格边界）。
 *
 * 实体网格化与几何 shape（edge / polyline）的线框共用这一条路径：直线得到
 * 两个点，圆弧按 `chord` 折线化；`GCPnts_QuasiUniformDeflection` 的返回点
 * 是有序的，所以多段线的段顺序天然正确。
 */
function collectEdges(oc: OcctModule, shape: OcctShape, chord: number): MeshEdge[] {
  const edges: MeshEdge[] = []
  const edgeExplorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_EDGE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  try {
    while (edgeExplorer.More()) {
      const rawEdge = edgeExplorer.Current()
      const edge = oc.TopoDS.Edge_1(rawEdge)
      safeDelete(rawEdge)
      const curve = new oc.BRepAdaptor_Curve_2(edge)
      const deflection = new oc.GCPnts_QuasiUniformDeflection_2(curve, chord, 1e-7)
      try {
        if (deflection.IsDone() && deflection.NbPoints() >= 2) {
          const points: number[] = []
          const count = deflection.NbPoints()
          for (let index = 1; index <= count; index += 1) {
            const point = deflection.Value(index)
            try {
              points.push(point.X(), point.Y(), point.Z())
            } finally {
              safeDelete(point)
            }
          }
          if (points.length % 3 === 0 && points.length > 0) {
            edges.push({ points: Float32Array.from(points) })
          }
        }
      } finally {
        safeDelete(deflection)
        safeDelete(curve)
        safeDelete(edge)
      }
      edgeExplorer.Next()
    }
  } finally {
    safeDelete(edgeExplorer)
  }
  return edges
}

/**
 * 接缝边数量：同一张 face 内出现两次的边（`IsSame`）就是闭合面的接缝。
 *
 * `TopExp_Explorer` 从整体形状遍历 EDGE 只给唯一的一条，数不出“被同一张面
 * 用两次”；这里逐面遍历，面内重复的边才计为接缝。实测整圆旋转面
 * （r=1..2、h=2）有 2 条接缝（内外两个闭合面各一条），与 Rhino 的 Seam
 * 概念一致。只做检测，不改几何——调整接缝需要 NURBS 控制网（native-only）。
 */
function seamEdgeCount(oc: OcctModule, shape: OcctShape): number {
  let seams = 0
  const faceExplorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  try {
    while (faceExplorer.More()) {
      const rawFace = faceExplorer.Current()
      const face = oc.TopoDS.Face_1(rawFace)
      safeDelete(rawFace)
      const edges: OcctShape[] = []
      const edgeExplorer = new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      )
      try {
        while (edgeExplorer.More()) {
          const rawEdge = edgeExplorer.Current()
          const edge = oc.TopoDS.Edge_1(rawEdge)
          safeDelete(rawEdge)
          let duplicate = false
          for (const previous of edges) {
            if (previous.IsSame(edge)) {
              duplicate = true
              break
            }
          }
          if (duplicate) seams += 1
          else edges.push(edge)
          if (duplicate) safeDelete(edge)
          edgeExplorer.Next()
        }
      } finally {
        safeDelete(edgeExplorer)
        for (const edge of edges) safeDelete(edge)
        safeDelete(face)
      }
      faceExplorer.Next()
    }
  } finally {
    safeDelete(faceExplorer)
  }
  return seams
}

/**
 * 网格化。返回 `MeshData` + 面数；`edges` 从 B-Rep 边离散（不是网格边界），
 * 这样直线/圆弧在低 LOD 下也不会变成锯齿。
 */
function tessellateShape(
  oc: OcctModule,
  shape: OcctShape,
  options: TessellationOptions | undefined,
): { mesh: MeshData; faceCount: number; triangleCount: number; seamCount: number } {
  const resolved = resolveTessellationOptions(options)
  if (!resolved.ok) throw resolved.error
  const { chord, angle } = resolved.value
  const mesher = new oc.BRepMesh_IncrementalMesh_2(shape, chord, false, angle, false)
  safeDelete(mesher)

  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  const faceOfTriangle: number[] = []
  let faceIndex = 0

  const faceExplorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  try {
    while (faceExplorer.More()) {
      const rawFace = faceExplorer.Current()
      const face = oc.TopoDS.Face_1(rawFace)
      safeDelete(rawFace)
      const reversed = face.Orientation_1().value === 1
      const location = new oc.TopLoc_Location_1()
      const handle = oc.BRep_Tool.Triangulation(face, location)
      try {
        if (!handle.operator_bool() || handle.IsNull()) {
          faceIndex += 1
          faceExplorer.Next()
          continue
        }
        const triangulation = handle.get()
        const trsf = location.Transformation()
        const identity = trsf.Form().value === 0
        const baseVertex = positions.length / 3
        const nodeCount = triangulation.NbNodes()
        try {
          for (let node = 1; node <= nodeCount; node += 1) {
            const point = triangulation.Node(node)
            let x = point.X()
            let y = point.Y()
            let z = point.Z()
            if (!identity) {
              const moved = point.Transformed(trsf)
              try {
                x = moved.X()
                y = moved.Y()
                z = moved.Z()
              } finally {
                safeDelete(moved)
              }
            }
            safeDelete(point)
            positions.push(x, y, z)
            normals.push(0, 0, 0)
          }

          const triangleCount = triangulation.NbTriangles()
          for (let triangle = 1; triangle <= triangleCount; triangle += 1) {
            const item = triangulation.Triangle(triangle)
            let i0 = item.Value(1) - 1
            let i1 = item.Value(2) - 1
            let i2 = item.Value(3) - 1
            safeDelete(item)
            if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= nodeCount || i1 >= nodeCount || i2 >= nodeCount) {
              throw solidError('solid-invalid-mesh', `三角化索引越界（face ${faceIndex}）`)
            }
            if (reversed) {
              const swap = i1
              i1 = i2
              i2 = swap
            }
            const a = baseVertex + i0
            const b = baseVertex + i1
            const c = baseVertex + i2
            indices.push(a, b, c)
            faceOfTriangle.push(faceIndex)

            const ax = positions[a * 3] as number
            const ay = positions[a * 3 + 1] as number
            const az = positions[a * 3 + 2] as number
            const bx = positions[b * 3] as number
            const by = positions[b * 3 + 1] as number
            const bz = positions[b * 3 + 2] as number
            const cx = positions[c * 3] as number
            const cy = positions[c * 3 + 1] as number
            const cz = positions[c * 3 + 2] as number
            const ux = bx - ax
            const uy = by - ay
            const uz = bz - az
            const vx = cx - ax
            const vy = cy - ay
            const vz = cz - az
            const nx = uy * vz - uz * vy
            const ny = uz * vx - ux * vz
            const nz = ux * vy - uy * vx
            for (const vertex of [a, b, c]) {
              normals[vertex * 3] = (normals[vertex * 3] as number) + nx
              normals[vertex * 3 + 1] = (normals[vertex * 3 + 1] as number) + ny
              normals[vertex * 3 + 2] = (normals[vertex * 3 + 2] as number) + nz
            }
          }

          // 每个面内累计后归一化：平面得到硬边，曲面上相邻三角形平均成平滑法线。
          for (let vertex = baseVertex; vertex < positions.length / 3; vertex += 1) {
            const nx = normals[vertex * 3] as number
            const ny = normals[vertex * 3 + 1] as number
            const nz = normals[vertex * 3 + 2] as number
            const length = Math.hypot(nx, ny, nz)
            if (length > 0) {
              normals[vertex * 3] = nx / length
              normals[vertex * 3 + 1] = ny / length
              normals[vertex * 3 + 2] = nz / length
            } else {
              normals[vertex * 3] = 0
              normals[vertex * 3 + 1] = 0
              normals[vertex * 3 + 2] = 1
            }
          }
        } finally {
          safeDelete(trsf)
        }
      } finally {
        safeDelete(handle)
        safeDelete(location)
        safeDelete(face)
      }
      faceIndex += 1
      faceExplorer.Next()
    }
  } finally {
    safeDelete(faceExplorer)
  }

  const edges = collectEdges(oc, shape, chord)

  const faceCount = faceIndex
  const mesh: MeshData = {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    indices: Uint32Array.from(indices),
    faceOfTriangle: Uint32Array.from(faceOfTriangle),
    edges,
  }
  const issues = validateMesh(mesh, faceCount)
  if (issues.length > 0) {
    const first = issues[0]
    throw solidError('solid-invalid-mesh', first?.message ?? '网格结构不自洽', first?.field)
  }
  return { mesh, faceCount, triangleCount: indices.length / 3, seamCount: seamEdgeCount(oc, shape) }
}

function opTessellate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const bodyId = bodyIdOf(record)
  const shape = bodyOf(bodyId)
  const options = record.options === undefined ? undefined : (record.options as TessellationOptions)
  return tessellateShape(oc, shape, options)
}

function findFaceId(oc: OcctModule, shape: OcctShape, target: OcctShape): number {
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let index = 0
  try {
    while (explorer.More()) {
      const rawFace = explorer.Current()
      const face = oc.TopoDS.Face_1(rawFace)
      safeDelete(rawFace)
      const same = face.IsSame(target)
      safeDelete(face)
      if (same) return index
      index += 1
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  return -1
}

function rayQuery(oc: OcctModule, shape: OcctShape, ray: { origin: Vec3; direction: Vec3 }): RayHit | null {
  const direction = normalizeVec3(ray.direction)
  if (direction === null) {
    throw solidError('solid-invalid-parameter', 'ray.direction 不能是零向量', 'ray.direction')
  }
  const origin = new oc.gp_Pnt_3(ray.origin[0], ray.origin[1], ray.origin[2])
  const dir = new oc.gp_Dir_4(direction[0], direction[1], direction[2])
  const line = new oc.gp_Lin_3(origin, dir)
  const intersector = new oc.IntCurvesFace_ShapeIntersector()
  try {
    intersector.Load(shape, 1e-6)
    intersector.Perform_1(line, -1e12, 1e12)
    if (!intersector.IsDone() || intersector.NbPnt() === 0) return null
    intersector.SortResult()
    const face = intersector.Face(1)
    const point = intersector.Pnt(1)
    try {
      const faceId = findFaceId(oc, shape, face)
      if (faceId < 0) {
        throw solidError('solid-operation-failed', '射线命中的面不在该 body 的面表里')
      }
      return {
        faceId,
        point: [point.X(), point.Y(), point.Z()],
        distance: intersector.WParameter(1),
      }
    } finally {
      safeDelete(point)
      safeDelete(face)
    }
  } finally {
    safeDelete(intersector)
    safeDelete(line)
    safeDelete(dir)
    safeDelete(origin)
  }
}

function opQuery(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const bodyId = bodyIdOf(record)
  const shape = bodyOf(bodyId)
  const kind = record.kind
  if (kind === 'mass') {
    return { kind, mass: massOf(oc, shape, record.withInertia === true) }
  }
  if (kind === 'bbox') {
    return { kind, bounds: boundsOf(oc, shape) }
  }
  if (kind === 'valid') {
    const analyzer = new oc.BRepCheck_Analyzer(shape, true)
    try {
      return { kind, valid: analyzer.IsValid_2() }
    } finally {
      safeDelete(analyzer)
    }
  }
  if (kind === 'ray') {
    const rayRaw = requireRecord(record.ray, 'ray')
    const ray = {
      origin: asVec3(rayRaw.origin, 'ray.origin'),
      direction: asVec3(rayRaw.direction, 'ray.direction'),
    }
    return { kind, hit: rayQuery(oc, shape, ray) }
  }
  throw solidError(
    'solid-invalid-parameter',
    `未知查询 kind：${String(kind)}（可选 mass / bbox / valid / ray）`,
    'kind',
  )
}

/**
 * MEMFS 文件名必须很短：实测 `STEPControl_Writer.Write` 的文件名超过 10 个
 * 字符时返回成功却不落盘（该绑定把路径塞进固定缓冲区）。所以用
 * `1 位前缀 + 4 位 base36 + .ext`，总长 ≤ 10。
 */
function memfsName(prefix: string, format: string): string {
  fileSequence += 1
  const serial = fileSequence.toString(36).padStart(4, '0').slice(-4)
  return `${prefix}${serial}.${format}`
}

function importName(format: ImportFormat): string {
  return memfsName('r', format)
}

function importShape(oc: OcctModule, format: ImportFormat, bytes: Uint8Array): OcctShape {
  const name = importName(format)
  oc.FS.writeFile(name, bytes)
  try {
    if (format === 'step' || format === 'iges') {
      const reader = format === 'step' ? new oc.STEPControl_Reader_1() : new oc.IGESControl_Reader_1()
      try {
        const status = reader.ReadFile(name)
        if (status.value !== 1) {
          throw solidError(
            'solid-import-failed',
            `${format.toUpperCase()} 读取失败（状态 ${status.value}）；文件可能损坏或不是该格式。`,
          )
        }
        const transferred = reader.TransferRoots()
        if (transferred <= 0) {
          throw solidError('solid-import-failed', `${format.toUpperCase()} 没有可导入的根形状`)
        }
        const shape = reader.OneShape()
        if (shape.IsNull()) {
          safeDelete(shape)
          throw solidError('solid-import-failed', `${format.toUpperCase()} 解析结果为空形状`)
        }
        return shape
      } finally {
        safeDelete(reader)
      }
    }
    // BREP
    const shape = new oc.TopoDS_Shape()
    const builder = new oc.BRep_Builder()
    const progress = new oc.Handle_Message_ProgressIndicator_1()
    try {
      const ok = oc.BRepTools.Read_2(shape, name, builder, progress)
      if (!ok || shape.IsNull()) {
        safeDelete(shape)
        throw solidError('solid-import-failed', 'BREP 读取失败；文件可能损坏。')
      }
      return shape
    } finally {
      safeDelete(progress)
      safeDelete(builder)
    }
  } finally {
    try {
      oc.FS.unlink(name)
    } catch {
      // 文件不存在也不影响结果；MEMFS 每次 worker 退出即释放。
    }
  }
}

function opImport(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const format = record.format
  if (format !== 'step' && format !== 'iges' && format !== 'brep') {
    throw solidError(
      'solid-unsupported-format',
      `不支持的导入格式：${String(format)}（本期 STEP / IGES / BREP；STL 只导出）`,
      'format',
    )
  }
  if (format === 'iges') {
    // 实测：本构建的 IGESControl_Reader.ReadFile 对 MEMFS 里存在的文件也返回
    // 状态 2（"File not found"），连 IGESControl_Writer 自己刚写出的文件都读不回。
    // STEP/BREP 正常，所以 IGES 只保证导出，导入显式报不可用，不让调用方
    // 以为"文件损坏"而来回重试。
    throw solidError(
      'solid-import-failed',
      'IGES 导入在 opencascade.js@1.1.1 的 MEMFS 装载下不可用（ReadFile 恒返回状态 2）；' +
        '请用 STEP 或 BREP 往返。IGES 导出可用。',
      'format',
    )
  }
  const bytes = record.bytes
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw solidError('solid-invalid-parameter', 'bytes 必须是非空 Uint8Array', 'bytes')
  }
  if (bytes.length > SOLID_MAX_IMPORT_BYTES) {
    throw solidError(
      'solid-too-large',
      `导入原始字节 ${(bytes.length / 1024 / 1024).toFixed(1)} MB 超过 ` +
        `${(SOLID_MAX_IMPORT_BYTES / 1024 / 1024).toFixed(0)} MB 上限。`,
      'bytes',
    )
  }
  const shape = importShape(oc, format, bytes)
  const bodyId = registerBody(shape)
  return { bodyId, mass: massOf(oc, shape), faceCount: faceCountOf(oc, shape) }
}

function exportName(_bodyId: string, format: IoFormat): string {
  return memfsName('p', format)
}

function readMemfs(oc: OcctModule, name: string): Uint8Array {
  const bytes = oc.FS.readFile(name)
  return Uint8Array.from(bytes)
}

function opExport(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const bodyId = bodyIdOf(record)
  const shape = bodyOf(bodyId)
  const format = record.format
  if (format !== 'step' && format !== 'iges' && format !== 'stl' && format !== 'brep') {
    throw solidError(
      'solid-invalid-parameter',
      `未知导出格式：${String(format)}（可选 step / iges / stl / brep）`,
      'format',
    )
  }
  const typedFormat = format as IoFormat
  if (typedFormat === 'stl') {
    // STL 从三角网格导出：本装载方式下 StlAPI_Writer 不可用（见文件头）。
    const { mesh } = tessellateShape(oc, shape, { chord: 0.005, angle: 0.5 })
    const text = writeStlAscii(mesh, bodyId)
    return { bytes: new TextEncoder().encode(text), filename: `${bodyId}.stl` }
  }
  const name = exportName(bodyId, typedFormat)
  try {
    if (typedFormat === 'step') {
      const writer = new oc.STEPControl_Writer_1()
      try {
        const transferred = writer.Transfer(shape, oc.STEPControl_StepModelType.STEPControl_AsIs, true)
        if (transferred.value !== 1) {
          throw solidError('solid-export-failed', `STEP 写出前转换失败（状态 ${transferred.value}）`)
        }
        const status = writer.Write(name)
        if (status.value !== 1) {
          throw solidError('solid-export-failed', `STEP 写出失败（状态 ${status.value}）`)
        }
        return { bytes: readMemfs(oc, name), filename: `${bodyId}.step` }
      } finally {
        safeDelete(writer)
      }
    }
    if (typedFormat === 'iges') {
      const writer = new oc.IGESControl_Writer_1()
      try {
        if (!writer.AddShape(shape)) {
          throw solidError('solid-export-failed', 'IGES 添加形状失败')
        }
        if (!writer.Write_2(name, true)) {
          throw solidError('solid-export-failed', 'IGES 写出失败')
        }
        return { bytes: readMemfs(oc, name), filename: `${bodyId}.iges` }
      } finally {
        safeDelete(writer)
      }
    }
    // BREP
    const progress = new oc.Handle_Message_ProgressIndicator_1()
    try {
      if (!oc.BRepTools.Write_2(shape, name, progress)) {
        throw solidError('solid-export-failed', 'BREP 写出失败')
      }
      return { bytes: readMemfs(oc, name), filename: `${bodyId}.brep` }
    } finally {
      safeDelete(progress)
    }
  } finally {
    try {
      oc.FS.unlink(name)
    } catch {
      // 同上：清理失败不改变导出结果。
    }
  }
}

function opDispose(payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const bodyId = bodyIdOf(record)
  const shape = bodies.get(bodyId)
  if (shape === undefined) return { disposed: false }
  bodies.delete(bodyId)
  safeDelete(shape)
  return { disposed: true }
}

function opStatus(oc: OcctModule, payload: unknown): unknown {
  void (payload as StatusPayload)
  return {
    version: loaded?.version ?? 'unknown',
    wasmBytes: loaded?.wasmBytes ?? 0,
    loadMs: loaded?.loadMs ?? 0,
    memory: { heapBytes: oc.HEAPU8.byteLength, rssBytes: rssBytes() },
    bodies: bodies.size,
    bodyIds: [...bodies.keys()],
  }
}

/* ─────────────────── 几何 shape（P169/M1b） ─────────────────── */

function makeVertexShape(oc: OcctModule, point: Vec3): OcctShape {
  const pnt = new oc.gp_Pnt_3(point[0], point[1], point[2])
  try {
    const maker = new oc.BRepBuilderAPI_MakeVertex(pnt)
    try {
      return maker.Vertex()
    } finally {
      safeDelete(maker)
    }
  } finally {
    // 构造器本身抛异常（极端坐标）时也要回收 gp_Pnt。
    safeDelete(pnt)
  }
}

function makeEdgeShape(oc: OcctModule, start: Vec3, end: Vec3): OcctShape {
  const p1 = new oc.gp_Pnt_3(start[0], start[1], start[2])
  try {
    const p2 = new oc.gp_Pnt_3(end[0], end[1], end[2])
    try {
      const maker = new oc.BRepBuilderAPI_MakeEdge_3(p1, p2)
      try {
        return maker.Edge()
      } finally {
        safeDelete(maker)
      }
    } finally {
      safeDelete(p2)
    }
  } finally {
    safeDelete(p1)
  }
}

/**
 * `MakePolygon_1` + `Add_1` + 可选 `Close()`。
 *
 * `Wire()` 返回的是 `TopoDS_Wire` 实例；`MakeFace_15` 运行时只认这个类型，
 * 传 `TopoDS_Shape` 基类会 BindingError（p169 spike）。所以 face 必须复用
 * 这里的返回值，不能拿 `TopoDS.Shape()` 之类的通用句柄去凑。
 */
function makeWireShape(oc: OcctModule, points: readonly Vec3[], closed: boolean): OcctWire {
  const maker = new oc.BRepBuilderAPI_MakePolygon_1()
  try {
    for (const point of points) {
      const pnt = new oc.gp_Pnt_3(point[0], point[1], point[2])
      try {
        maker.Add_1(pnt)
      } finally {
        safeDelete(pnt)
      }
    }
    if (closed) maker.Close()
    return maker.Wire()
  } finally {
    safeDelete(maker)
  }
}

function makeGeoShape(oc: OcctModule, spec: GeoShapeSpec): OcctShape {
  switch (spec.kind) {
    case 'vertex':
      return makeVertexShape(oc, spec.point)
    case 'edge':
      return makeEdgeShape(oc, spec.start, spec.end)
    case 'polyline':
      return makeWireShape(oc, spec.points, spec.closed)
    case 'face': {
      const wire = makeWireShape(oc, spec.points, true)
      try {
        const maker = new oc.BRepBuilderAPI_MakeFace_15(wire, false)
        try {
          const face = maker.Face()
          if (face.IsNull()) {
            safeDelete(face)
            throw solidError('solid-operation-failed', 'MakeFace 返回了空面（点可能退化）')
          }
          return face
        } finally {
          safeDelete(maker)
        }
      } finally {
        safeDelete(wire)
      }
    }
  }
}

function registerGeoShape(shape: OcctShape, kind: GeoShapeKind): string {
  if (shape.IsNull()) {
    safeDelete(shape)
    throw solidError('solid-operation-failed', '内核返回了空 shape')
  }
  if (geoShapes.size >= maxBodies) {
    safeDelete(shape)
    throw solidError(
      'solid-memory-limit',
      `shape 数已达上限 ${maxBodies}；请 disposeGeoShape 不再需要的对象。`,
    )
  }
  try {
    guardHeap()
  } catch (error) {
    // 预算拒绝时新 shape 还没进 Map，必须在这里回收，否则 wasm 线性内存只增不减。
    safeDelete(shape)
    throw error
  }
  geoSequence += 1
  const shapeId = `shape-${geoSequence}`
  geoShapes.set(shapeId, { shape, kind })
  return shapeId
}

function geoShapeEntry(shapeId: string): StoredGeoShape {
  const entry = geoShapes.get(shapeId)
  if (entry === undefined) {
    throw solidError(
      'solid-body-not-found',
      `shape 不存在或已 dispose：${shapeId}`,
      'shapeId',
    )
  }
  return entry
}

/**
 * shape 信息。
 *
 * 长度/面积用 `GProp` 的精确积分（不读网格），所以 4×2 面正好 8 m²，
 * 与 UI 端解析面积同口径。faceCount 用拓扑探索器而不是按 kind 猜：
 * 如果 OCCT 把多边形建成了 0 个面的退化形状，这里能暴露出来。
 */
function geoInfoOf(
  oc: OcctModule,
  shape: OcctShape,
  kind: GeoShapeKind,
  shapeId: string,
): GeoShapeInfo {
  const bounds = boundsOf(oc, shape, false)
  const faceCount = faceCountOf(oc, shape)
  if (kind === 'edge' || kind === 'polyline') {
    const props = new oc.GProp_GProps_1()
    try {
      oc.BRepGProp.LinearProperties(shape, props, false, false)
      const length = props.Mass()
      if (!isFiniteNumber(length) || length < 0) {
        throw solidError(
          'solid-operation-failed',
          `shape ${shapeId} 的长度不是有限非负数：${String(length)}`,
        )
      }
      return { shapeId, kind, bounds, faceCount, length }
    } finally {
      safeDelete(props)
    }
  }
  if (kind === 'face') {
    const props = new oc.GProp_GProps_1()
    try {
      oc.BRepGProp.SurfaceProperties_1(shape, props, false, false)
      const area = props.Mass()
      if (!isFiniteNumber(area) || area <= 0) {
        throw solidError(
          'solid-operation-failed',
          `shape ${shapeId} 的面积不是有限正数：${String(area)}`,
        )
      }
      return { shapeId, kind, bounds, faceCount, area }
    } finally {
      safeDelete(props)
    }
  }
  return { shapeId, kind, bounds, faceCount }
}

/**
 * vertex / edge / polyline 的网格化。
 *
 * 契约允许 `positions` / `indices` 为空，但"点/边也要能画"：顶点给一个
 * 位置点，边与折线给 `edges` 折线并同时把折点摊进 `positions`，渲染端两种
 * 数据都能用。`faceOfTriangle` 没有三角形，长度必须为 0（`validateMesh`）。
 */
function wireframeTessellation(
  oc: OcctModule,
  shape: OcctShape,
  kind: Exclude<GeoShapeKind, 'face'>,
  chord: number,
): GeoShapeTessellation {
  if (kind === 'vertex') {
    const point = oc.BRep_Tool.Pnt(shape)
    try {
      const mesh: MeshData = {
        positions: Float32Array.from([point.X(), point.Y(), point.Z()]),
        normals: Float32Array.from([0, 0, 1]),
        indices: new Uint32Array(0),
        faceOfTriangle: new Uint32Array(0),
        edges: [],
      }
      const issues = validateMesh(mesh, 0)
      if (issues.length > 0) {
        const first = issues[0]
        throw solidError('solid-invalid-mesh', first?.message ?? '单点网格不自洽', first?.field)
      }
      return { mesh, faceCount: 0 }
    } finally {
      safeDelete(point)
    }
  }
  const edges = collectEdges(oc, shape, chord)
  const coordinates: number[] = []
  for (const edge of edges) {
    for (let index = 0; index < edge.points.length; index += 1) {
      const value = edge.points[index]
      if (value !== undefined) coordinates.push(value)
    }
  }
  const mesh: MeshData = {
    positions: Float32Array.from(coordinates),
    normals: new Float32Array(coordinates.length),
    indices: new Uint32Array(0),
    faceOfTriangle: new Uint32Array(0),
    edges,
  }
  const issues = validateMesh(mesh, 0)
  if (issues.length > 0) {
    const first = issues[0]
    throw solidError('solid-invalid-mesh', first?.message ?? '线框网格不自洽', first?.field)
  }
  return { mesh, faceCount: 0 }
}

/**
 * 面 shape 的射线拾取。
 *
 * 与 body 的 `rayQuery` 分开：`IntCurvesFace` 的 `Face(1)` 是参数最小
 * （可能落在射线**背后**）的命中，不是"从原点沿方向最近的命中"。
 * shape 拾取必须过滤 `WParameter < 0` 再取最小，否则从面背后打一条射线
 * 会得到负距离的"命中"。
 */
function raycastFaceShape(
  oc: OcctModule,
  shape: OcctShape,
  ray: { origin: Vec3; direction: Vec3 },
): GeoShapeRayHit | null {
  const direction = normalizeVec3(ray.direction)
  if (direction === null) {
    throw solidError('solid-invalid-parameter', 'ray.direction 不能是零向量', 'ray.direction')
  }
  const origin = new oc.gp_Pnt_3(ray.origin[0], ray.origin[1], ray.origin[2])
  const dir = new oc.gp_Dir_4(direction[0], direction[1], direction[2])
  const line = new oc.gp_Lin_3(origin, dir)
  const intersector = new oc.IntCurvesFace_ShapeIntersector()
  try {
    // 范围按 spike 的 ±1e6 m；线参数与米同值（gp_Lin 方向已归一化）。
    intersector.Load(shape, 1e-6)
    intersector.Perform_1(line, -1e6, 1e6)
    if (!intersector.IsDone() || intersector.NbPnt() === 0) return null
    let bestIndex = 0
    let bestDistance = Number.POSITIVE_INFINITY
    const count = intersector.NbPnt()
    for (let index = 1; index <= count; index += 1) {
      const parameter = intersector.WParameter(index)
      if (!isFiniteNumber(parameter) || parameter < 0) continue
      if (parameter < bestDistance) {
        bestDistance = parameter
        bestIndex = index
      }
    }
    if (bestIndex === 0) return null
    const face = intersector.Face(bestIndex)
    const point = intersector.Pnt(bestIndex)
    try {
      const faceId = findFaceId(oc, shape, face)
      if (faceId < 0) {
        throw solidError('solid-operation-failed', '射线命中的面不在该 shape 的面表里')
      }
      return {
        faceId,
        point: [point.X(), point.Y(), point.Z()],
        distance: bestDistance,
      }
    } finally {
      safeDelete(point)
      safeDelete(face)
    }
  } finally {
    safeDelete(intersector)
    safeDelete(line)
    safeDelete(dir)
    safeDelete(origin)
  }
}

function opGeoCreate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const parsed = parseGeoShapeSpec(record.spec)
  if (!parsed.ok) throw parsed.error
  const shape = makeGeoShape(oc, parsed.spec)
  const shapeId = registerGeoShape(shape, parsed.spec.kind)
  try {
    return geoInfoOf(oc, shape, parsed.spec.kind, shapeId)
  } catch (error) {
    geoShapes.delete(shapeId)
    safeDelete(shape)
    throw error
  }
}

function opGeoUpdate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const shapeId = requireString(record, 'shapeId')
  const existing = geoShapeEntry(shapeId)
  const parsed = parseGeoShapeSpec(record.spec)
  if (!parsed.ok) throw parsed.error
  // 先建新 shape；建失败时旧 shape 原样保留（契约要求 update 失败不破坏旧对象）。
  const shape = makeGeoShape(oc, parsed.spec)
  try {
    const info = geoInfoOf(oc, shape, parsed.spec.kind, shapeId)
    geoShapes.set(shapeId, { shape, kind: parsed.spec.kind })
    safeDelete(existing.shape)
    return info
  } catch (error) {
    safeDelete(shape)
    throw error
  }
}

function opGeoTessellate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const shapeId = requireString(record, 'shapeId')
  const entry = geoShapeEntry(shapeId)
  const options = record.options === undefined ? undefined : (record.options as TessellationOptions)
  if (entry.kind === 'face') {
    // 面复用实体网格化：BRepMesh + BRep_Tool.Triangulation + 边界折线。
    const result = tessellateShape(oc, entry.shape, options)
    return { mesh: result.mesh, faceCount: result.faceCount } satisfies GeoShapeTessellation
  }
  // 线框没有三角化参数，但仍校验 options，保证"坏 LOD 一律 400"的口径一致。
  const resolved = resolveTessellationOptions(options)
  if (!resolved.ok) throw resolved.error
  return wireframeTessellation(oc, entry.shape, entry.kind, resolved.value.chord)
}

function opGeoRaycast(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const shapeId = requireString(record, 'shapeId')
  const entry = geoShapeEntry(shapeId)
  const rayRaw = requireRecord(record.ray, 'ray')
  const ray = {
    origin: asVec3(rayRaw.origin, 'ray.origin'),
    direction: asVec3(rayRaw.direction, 'ray.direction'),
  }
  // M1b 只做面拾取；线/点返回 null 而不是报错（调用方按"没命中"处理）。
  if (entry.kind !== 'face') {
    if (normalizeVec3(ray.direction) === null) {
      throw solidError('solid-invalid-parameter', 'ray.direction 不能是零向量', 'ray.direction')
    }
    return null
  }
  return raycastFaceShape(oc, entry.shape, ray)
}

function opGeoDispose(payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const shapeId = requireString(record, 'shapeId')
  const entry = geoShapes.get(shapeId)
  if (entry === undefined) return { disposed: false }
  geoShapes.delete(shapeId)
  safeDelete(entry.shape)
  return { disposed: true }
}

/* ─────────────────── 几何曲面（M3） ─────────────────── */

/** 闭合多边形 → 平面面（拉伸/旋转/扫掠的轮廓都先变成面，结果带端盖）。 */
function makeProfileFace(oc: OcctModule, points: readonly Vec3[]): OcctShape {
  const wire = makeWireShape(oc, points, true)
  try {
    const maker = new oc.BRepBuilderAPI_MakeFace_15(wire, false)
    try {
      const face = maker.Face()
      if (face.IsNull()) {
        safeDelete(face)
        throw solidError('solid-operation-failed', '轮廓面为空（点可能退化或自交）')
      }
      return face
    } finally {
      safeDelete(maker)
    }
  } finally {
    safeDelete(wire)
  }
}

/**
 * 取构造器的结果。
 *
 * OCCT 的 `Shape()` 在 `IsDone() === false` 时也可能返回一个空壳，所以先查
 * 完成标志再查空；两者都失败时报 422（输入合法但内核做不出来），而不是 400。
 */
function shapeOfMaker(
  maker: { Shape(): OcctShape; IsDone(): boolean },
  label: string,
): OcctShape {
  if (!maker.IsDone()) {
    throw solidError('solid-operation-failed', `${label}构造未完成（输入可能退化或自交）`)
  }
  const shape = maker.Shape()
  if (shape.IsNull()) {
    safeDelete(shape)
    throw solidError('solid-operation-failed', `${label}构造返回了空形状`)
  }
  return shape
}

function makeExtrudeSurface(
  oc: OcctModule,
  profile: readonly Vec3[],
  vector: Vec3,
): OcctShape {
  const face = makeProfileFace(oc, profile)
  const vec = new oc.gp_Vec_4(vector[0], vector[1], vector[2])
  const maker = new oc.BRepPrimAPI_MakePrism_1(face, vec, false, true)
  try {
    return shapeOfMaker(maker, '拉伸')
  } finally {
    safeDelete(maker)
    safeDelete(vec)
    safeDelete(face)
  }
}

function makeRevolveSurface(
  oc: OcctModule,
  spec: Extract<GeoSurfaceSpec, { kind: 'revolve' }>,
): OcctShape {
  const face = makeProfileFace(oc, spec.profile)
  const origin = new oc.gp_Pnt_3(spec.axisOrigin[0], spec.axisOrigin[1], spec.axisOrigin[2])
  const dir = new oc.gp_Dir_4(
    spec.axisDirection[0],
    spec.axisDirection[1],
    spec.axisDirection[2],
  )
  const axis = new oc.gp_Ax1_2(origin, dir)
  const maker = new oc.BRepPrimAPI_MakeRevol_2(face, axis, spec.angle)
  try {
    return shapeOfMaker(maker, '旋转')
  } finally {
    safeDelete(maker)
    safeDelete(axis)
    safeDelete(dir)
    safeDelete(origin)
    safeDelete(face)
  }
}

function makeLoftSurface(
  oc: OcctModule,
  sections: readonly (readonly Vec3[])[],
): OcctShape {
  // 3 参是 OCCT 默认值 `(isSolid=false, ruled=false, pres3d=1e-6)` 的展开：
  // 该绑定没有默认参数，少传会 BindingError（spike 实测）。
  const maker = new oc.BRepOffsetAPI_ThruSections(false, false, 1e-6)
  const wires: OcctWire[] = []
  try {
    for (const section of sections) {
      const wire = makeWireShape(oc, section, true)
      wires.push(wire)
      maker.AddWire(wire)
    }
    maker.CheckCompatibility(true)
    maker.Build()
    return shapeOfMaker(maker, '放样')
  } finally {
    for (const wire of wires) safeDelete(wire)
    safeDelete(maker)
  }
}

function makeSweepSurface(
  oc: OcctModule,
  profile: readonly Vec3[],
  path: readonly Vec3[],
): OcctShape {
  const face = makeProfileFace(oc, profile)
  const spine = makeWireShape(oc, path, false)
  // `MakePipe_1(spine, profile)` 是 2 参重载；4 参重载叫 `_2`（spike 实测）。
  const maker = new oc.BRepOffsetAPI_MakePipe_1(spine, face)
  try {
    return shapeOfMaker(maker, '扫掠')
  } finally {
    safeDelete(maker)
    safeDelete(spine)
    safeDelete(face)
  }
}

/** 两条开放边界 → 直纹面（`BRepOffsetAPI_ThruSections`，非实体、非闭合）。 */
function makeRuledSurface(
  oc: OcctModule,
  boundaries: readonly (readonly Vec3[])[],
): OcctShape {
  const maker = new oc.BRepOffsetAPI_ThruSections(false, false, 1e-6)
  const wires: OcctWire[] = []
  try {
    for (const boundary of boundaries) {
      const wire = makeWireShape(oc, boundary, false)
      wires.push(wire)
      maker.AddWire(wire)
    }
    maker.CheckCompatibility(true)
    maker.Build()
    return shapeOfMaker(maker, '直纹面')
  } finally {
    for (const wire of wires) safeDelete(wire)
    safeDelete(maker)
  }
}

/**
 * 2–4 条边界折线 → 一张面（Rhino `EdgeSrf` 的 2–4 边语义）。
 *
 * - 2 条：`BRepOffsetAPI_ThruSections(false, false, 1e-6)` + 两条开放 wire，
 *   得到直纹面（实测 4 m × 2 m 两条平行线面积 8、1 面、valid）；
 * - 3–4 条：`BRepOffsetAPI_MakeFilling` 逐段建边、全部以 `GeomAbs_C0` 约束
 *   加入；实测三角形边界面积 8、1 面、valid。
 *
 * 折线首尾相接由 OCCT 容差负责（不相接时 Build 失败 → 422）。10 个构造参数
 * 是 OCCT 默认值的展开（embind 无默认参数，spike 实测）。
 */
function makePatchSurface(
  oc: OcctModule,
  boundaries: readonly (readonly Vec3[])[],
): OcctShape {
  if (boundaries.length === 2) return makeRuledSurface(oc, boundaries)
  const maker = new oc.BRepOffsetAPI_MakeFilling(
    3, // Degree
    15, // NbPtsOnCur
    2, // NbIter
    false, // Anisotropie
    1e-5, // Tol2d
    1e-4, // Tol3d
    0.01, // TolAng
    0.1, // TolCurv
    8, // MaxDeg
    9, // MaxSegments
  )
  try {
    for (const boundary of boundaries) {
      for (let index = 1; index < boundary.length; index += 1) {
        const previous = boundary[index - 1]
        const current = boundary[index]
        if (previous === undefined || current === undefined) continue
        const edge = makeEdgeShape(oc, previous, current)
        try {
          // 该绑定需要显式第三参 `isBound`；两参调用会 BindingError（spike）。
          maker.Add_1(edge, oc.GeomAbs_Shape.GeomAbs_C0, true)
        } finally {
          safeDelete(edge)
        }
      }
    }
    maker.Build()
    return shapeOfMaker(maker, 'patch')
  } finally {
    safeDelete(maker)
  }
}

function makeGeoSurface(oc: OcctModule, spec: GeoSurfaceSpec): OcctShape {
  switch (spec.kind) {
    case 'planar':
      return makeProfileFace(oc, spec.points)
    case 'extrude':
      return makeExtrudeSurface(oc, spec.profile, spec.vector)
    case 'revolve':
      return makeRevolveSurface(oc, spec)
    case 'loft':
      return makeLoftSurface(oc, spec.sections)
    case 'sweep':
      return makeSweepSurface(oc, spec.profile, spec.path)
    case 'patch':
      return makePatchSurface(oc, spec.boundaries)
  }
}

function registerGeoSurface(shape: OcctShape, kind: GeoSurfaceKind): string {
  if (shape.IsNull()) {
    safeDelete(shape)
    throw solidError('solid-operation-failed', '内核返回了空曲面')
  }
  if (geoSurfaces.size >= maxBodies) {
    safeDelete(shape)
    throw solidError(
      'solid-memory-limit',
      `surface 数已达上限 ${maxBodies}；请 disposeGeoSurface 不再需要的对象。`,
    )
  }
  try {
    guardHeap()
  } catch (error) {
    safeDelete(shape)
    throw error
  }
  surfaceSequence += 1
  const surfaceId = `surface-${surfaceSequence}`
  geoSurfaces.set(surfaceId, { shape, kind })
  return surfaceId
}

function geoSurfaceEntry(surfaceId: string): StoredGeoSurface {
  const entry = geoSurfaces.get(surfaceId)
  if (entry === undefined) {
    throw solidError(
      'solid-body-not-found',
      `surface 不存在或已 dispose：${surfaceId}`,
      'surfaceId',
    )
  }
  return entry
}

/**
 * 曲面信息。
 *
 * 面积用 `BRepGProp.SurfaceProperties_1` 的精确积分（不读网格），与 shape 的
 * face 口径一致；faceCount 从拓扑探索器数，壳/实体可能是多张面。build 后
 * 没有三角化，包围盒必须 `useTriangulation=false`（否则会拿到空盒）。
 */
function geoSurfaceInfoOf(
  oc: OcctModule,
  shape: OcctShape,
  kind: GeoSurfaceKind,
  surfaceId: string,
): GeoSurfaceInfo {
  // patch 的填充面是 B-spline，`BRepBndLib` 按控制点算出的盒会比裁剪后的
  // 实际面大（实测 4×2 的方形 patch 报出 [-0.2,4.2]×[-0.1,2.1]）。先按
  // 默认容差网格化，再用网格节点求盒；节点在裁剪面上，盒才不会误导 UI 取景。
  if (kind === 'patch') {
    const mesher = new oc.BRepMesh_IncrementalMesh_2(shape, 0.005, false, 0.5, false)
    safeDelete(mesher)
  }
  const bounds = boundsOf(oc, shape, kind === 'patch')
  const faceCount = faceCountOf(oc, shape)
  if (faceCount <= 0) {
    throw solidError(
      'solid-operation-failed',
      `曲面 ${surfaceId} 没有 B-Rep 面（构造可能退化）`,
    )
  }
  const props = new oc.GProp_GProps_1()
  try {
    oc.BRepGProp.SurfaceProperties_1(shape, props, false, false)
    const area = props.Mass()
    if (!isFiniteNumber(area) || area <= 0) {
      throw solidError(
        'solid-operation-failed',
        `曲面 ${surfaceId} 的面积不是有限正数：${String(area)}`,
      )
    }
    return { surfaceId, kind, area, bounds, faceCount }
  } finally {
    safeDelete(props)
  }
}

function opSurfaceCreate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const parsed = parseGeoSurfaceSpec(record.spec)
  if (!parsed.ok) throw parsed.error
  const shape = makeGeoSurface(oc, parsed.spec)
  const surfaceId = registerGeoSurface(shape, parsed.spec.kind)
  try {
    return geoSurfaceInfoOf(oc, shape, parsed.spec.kind, surfaceId)
  } catch (error) {
    geoSurfaces.delete(surfaceId)
    safeDelete(shape)
    throw error
  }
}

function opSurfaceTessellate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const surfaceId = requireString(record, 'surfaceId')
  const entry = geoSurfaceEntry(surfaceId)
  const options = record.options === undefined ? undefined : (record.options as TessellationOptions)
  const result = tessellateShape(oc, entry.shape, options)
  return {
    mesh: result.mesh,
    faceCount: result.faceCount,
    seamCount: result.seamCount,
  } satisfies GeoSurfaceTessellation
}

function opSurfaceDispose(payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const surfaceId = requireString(record, 'surfaceId')
  const entry = geoSurfaces.get(surfaceId)
  if (entry === undefined) return { disposed: false }
  geoSurfaces.delete(surfaceId)
  safeDelete(entry.shape)
  return { disposed: true }
}

/* ─────────────────── B-rep 编辑（M4） ─────────────────── */

/** 编辑源种类：body 是实体，face 是单张面，surface 是曲面体（可能是实体/壳）。 */
type EditSourceKind = 'body' | 'face' | 'surface' | 'other'

interface EditSource {
  readonly shape: OcctShape
  readonly kind: EditSourceKind
}

/**
 * 按 id 找编辑源。
 *
 * 编辑操作横跨三个已有命名空间：`body-N`（实体）、`shape-N`（面 shape，用于
 * 加厚）、`surface-N`（曲面体，用于偏移/加厚）。这里**只在编辑入口**做统一
 * 解析，body/shape/surface 各自的 tessellate/dispose 仍保持命名空间隔离：
 * 把 shapeId 传给 `tessellate` 依旧报 `solid-body-not-found`。
 *
 * 源形状是借用的（Map 持有），调用方绝不能在这里 delete。
 */
function editSourceOf(objectId: string): EditSource {
  const body = bodies.get(objectId)
  if (body !== undefined) return { shape: body, kind: 'body' }
  const geoShape = geoShapes.get(objectId)
  if (geoShape !== undefined) {
    return { shape: geoShape.shape, kind: geoShape.kind === 'face' ? 'face' : 'other' }
  }
  const surface = geoSurfaces.get(objectId)
  if (surface !== undefined) return { shape: surface.shape, kind: 'surface' }
  throw solidError('solid-body-not-found', `对象不存在或已 dispose：${objectId}`, 'bodyId')
}

/** 实体体积（m³）。面对 VolumeProperties 给 0，不抛。 */
function volumeOf(oc: OcctModule, shape: OcctShape): number {
  const props = new oc.GProp_GProps_1()
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false)
    return props.Mass()
  } finally {
    safeDelete(props)
  }
}

/** 表面面积（m²）。纯边结果为 0。 */
function areaOf(oc: OcctModule, shape: OcctShape): number {
  const props = new oc.GProp_GProps_1()
  try {
    oc.BRepGProp.SurfaceProperties_1(shape, props, false, false)
    return props.Mass()
  } finally {
    safeDelete(props)
  }
}

/** 边数（截面结果可能只有边，没有面）。 */
function edgeCountOf(oc: OcctModule, shape: OcctShape): number {
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_EDGE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let count = 0
  try {
    while (explorer.More()) {
      count += 1
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  return count
}

/** `BRepCheck_Analyzer` 的 valid 口径（与 `query.valid` 相同）。 */
function validOf(oc: OcctModule, shape: OcctShape): boolean {
  const analyzer = new oc.BRepCheck_Analyzer(shape, true)
  try {
    return analyzer.IsValid_2()
  } finally {
    safeDelete(analyzer)
  }
}

function registerBrep(shape: OcctShape, kind: GeoBrepResultKind): string {
  if (shape.IsNull()) {
    safeDelete(shape)
    throw solidError('solid-operation-failed', 'B-rep 编辑返回了空形状')
  }
  if (breps.size >= maxBodies) {
    safeDelete(shape)
    throw solidError(
      'solid-memory-limit',
      `brep 数已达上限 ${maxBodies}；请 disposeGeoBrep 不再需要的结果。`,
    )
  }
  try {
    guardHeap()
  } catch (error) {
    safeDelete(shape)
    throw error
  }
  brepSequence += 1
  const brepId = `brep-${brepSequence}`
  breps.set(brepId, { shape, kind })
  return brepId
}

function brepEntry(brepId: string): StoredBrep {
  const entry = breps.get(brepId)
  if (entry === undefined) {
    throw solidError(
      'solid-body-not-found',
      `brep 不存在或已 dispose：${brepId}`,
      'brepId',
    )
  }
  return entry
}

/** 结果度量；`volume` 只在有实体体积时出现（面/边结果省略）。 */
function brepResultOf(
  oc: OcctModule,
  shape: OcctShape,
  kind: GeoBrepResultKind,
  brepId: string,
): GeoBrepResult {
  const volume = volumeOf(oc, shape)
  const area = areaOf(oc, shape)
  if (!Number.isFinite(area) || !Number.isFinite(volume)) {
    throw solidError('solid-operation-failed', `编辑结果 ${brepId} 的面积/体积不是有限数`)
  }
  return volume > 0
    ? {
        brepId,
        kind,
        volume,
        area,
        bounds: boundsOf(oc, shape, false),
        faceCount: faceCountOf(oc, shape),
        valid: validOf(oc, shape),
      }
    : {
        brepId,
        kind,
        area,
        bounds: boundsOf(oc, shape, false),
        faceCount: faceCountOf(oc, shape),
        valid: validOf(oc, shape),
      }
}

/** 登记 + 度量；度量失败时把刚登记的 brep 回收，避免半成品。 */
function finishBrep(oc: OcctModule, shape: OcctShape, kind: GeoBrepResultKind): GeoBrepResult {
  const brepId = registerBrep(shape, kind)
  try {
    return brepResultOf(oc, shape, kind, brepId)
  } catch (error) {
    breps.delete(brepId)
    safeDelete(shape)
    throw error
  }
}

/** 顶点数（TopExp_Explorer 的 VERTEX 计数；snapshot 拓扑摘要用）。 */
function vertexCountOf(oc: OcctModule, shape: OcctShape): number {
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let count = 0
  try {
    while (explorer.More()) {
      count += 1
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  return count
}

/** 各面面积：逐面 `GProp.SurfaceProperties`（顺序与 tessellate 的 faceId 一致）。 */
function faceAreasOf(oc: OcctModule, shape: OcctShape): number[] {
  const areas: number[] = []
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  try {
    while (explorer.More()) {
      const rawFace = explorer.Current()
      const face = oc.TopoDS.Face_1(rawFace)
      safeDelete(rawFace)
      try {
        areas.push(areaOf(oc, face))
      } finally {
        safeDelete(face)
      }
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  return areas
}

/**
 * 形状 → OCCT BREP 字节（MEMFS 短文件名；与 export 的 BREP 分支同一 API）。
 *
 * 注意 `BRepTools.Read_2` 需要 `BRep_Builder` + 进度指示器；这里成对提供。
 */
function writeShapeBrep(oc: OcctModule, shape: OcctShape): Uint8Array {
  const name = memfsName('w', 'brep')
  const progress = new oc.Handle_Message_ProgressIndicator_1()
  try {
    if (!oc.BRepTools.Write_2(shape, name, progress)) {
      throw solidError('solid-export-failed', 'BRep 快照写出失败；无法持久化多重曲面')
    }
    return Uint8Array.from(oc.FS.readFile(name))
  } finally {
    safeDelete(progress)
    try {
      oc.FS.unlink(name)
    } catch {
      // 清理失败不改变结果；worker 退出即释放 MEMFS。
    }
  }
}

/** OCCT BREP 字节 → 形状（损坏/空形状报 422 `solid-import-failed`）。 */
function readShapeBrep(oc: OcctModule, bytes: Uint8Array): OcctShape {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw brepDataCorruptionError('BRep 快照字节必须是非空 Uint8Array')
  }
  const name = memfsName('r', 'brep')
  oc.FS.writeFile(name, bytes)
  const shape = new oc.TopoDS_Shape()
  const builder = new oc.BRep_Builder()
  const progress = new oc.Handle_Message_ProgressIndicator_1()
  try {
    const ok = oc.BRepTools.Read_2(shape, name, builder, progress)
    if (!ok || shape.IsNull()) {
      safeDelete(shape)
      throw brepDataCorruptionError('BRep 读取失败；字节可能损坏或不是 OCCT BREP 文本')
    }
    return shape
  } finally {
    safeDelete(progress)
    safeDelete(builder)
    try {
      oc.FS.unlink(name)
    } catch {
      // 同上。
    }
  }
}

/**
 * 边的相邻面索引（P261）：`collectEdges` 从整体形状遍历边，但 BRep 边本身不带
 * 「边 → 面」表；这里逐面走其边，用 `IsSame` 与整体边表配对。
 *
 * 为什么不在整体边上再查面：OCCT 的 `TopExp_Explorer` 从 shape 出发只给唯一
 * 边，反查需要 `TopTools_IndexedMapOfShape`，本项目没有绑定。配对用端点桶
 * 预筛（开边按端点、闭边按端点+长度），把 O(F·E) 的 IsSame 压到每个面边只比
 * 1–2 个候选；失败/数量不一致时返回空索引（宁缺不伪造）。
 */
function edgeFaceIndicesOf(
  oc: OcctModule,
  shape: OcctShape,
  edgePoints: readonly Float32Array[],
): Uint32Array[] {
  const empty = edgePoints.map(() => new Uint32Array(0))
  const edges: OcctShape[] = []
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_EDGE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  try {
    while (explorer.More()) {
      const rawEdge = explorer.Current()
      edges.push(oc.TopoDS.Edge_1(rawEdge))
      safeDelete(rawEdge)
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  if (edges.length !== edgePoints.length) {
    for (const edge of edges) safeDelete(edge)
    return empty
  }
  const round = (value: number): number => Math.round(value * 1e6) / 1e6
  const pointKey = (x: number, y: number, z: number): string =>
    `${round(x)},${round(y)},${round(z)}`
  const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)
  const buckets = new Map<string, number[]>()
  for (let index = 0; index < edgePoints.length; index += 1) {
    const points = edgePoints[index]
    if (points === undefined || points.length < 6) continue
    const first = pointKey(points[0] ?? 0, points[1] ?? 0, points[2] ?? 0)
    const last = pointKey(
      points[points.length - 3] ?? 0,
      points[points.length - 2] ?? 0,
      points[points.length - 1] ?? 0,
    )
    const key = pairKey(first, last)
    const list = buckets.get(key)
    if (list === undefined) buckets.set(key, [index])
    else list.push(index)
  }
  const result: number[][] = edgePoints.map(() => [])
  const faceExplorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let faceIndex = 0
  try {
    while (faceExplorer.More()) {
      const rawFace = faceExplorer.Current()
      const face = oc.TopoDS.Face_1(rawFace)
      safeDelete(rawFace)
      const faceEdges = new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      )
      try {
        while (faceEdges.More()) {
          const rawEdge = faceEdges.Current()
          const edge = oc.TopoDS.Edge_1(rawEdge)
          safeDelete(rawEdge)
          const curve = new oc.BRepAdaptor_Curve_2(edge)
          let firstPoint: OcctPoint | null = null
          let lastPoint: OcctPoint | null = null
          try {
            firstPoint = curve.Value(curve.FirstParameter())
            lastPoint = curve.Value(curve.LastParameter())
            const key = pairKey(
              pointKey(firstPoint.X(), firstPoint.Y(), firstPoint.Z()),
              pointKey(lastPoint.X(), lastPoint.Y(), lastPoint.Z()),
            )
            for (const candidate of buckets.get(key) ?? []) {
              const known = edges[candidate]
              if (known === undefined) continue
              if (!known.IsSame(edge)) continue
              const bucket = result[candidate]
              if (bucket === undefined) continue
              if (!bucket.includes(faceIndex)) bucket.push(faceIndex)
            }
          } finally {
            safeDelete(firstPoint)
            safeDelete(lastPoint)
            safeDelete(curve)
            safeDelete(edge)
          }
          faceEdges.Next()
        }
      } finally {
        safeDelete(faceEdges)
        safeDelete(face)
      }
      faceIndex += 1
      faceExplorer.Next()
    }
  } finally {
    safeDelete(faceExplorer)
    for (const edge of edges) safeDelete(edge)
  }
  return result.map((indices) => Uint32Array.from(indices))
}

/**
 * 逐面三角形数（P261）：`tessellateShape` 按面顺序连续追加三角形，因此对
 * `faceOfTriangle` 做一次直方图即可；越界 faceId 丢弃（坏网格由
 * `validateMesh` 先拦，这里只防御）。
 */
function faceTriangleCountsOf(
  faceCount: number,
  faceOfTriangle: Uint32Array,
): number[] {
  const counts = new Array<number>(faceCount).fill(0)
  for (let index = 0; index < faceOfTriangle.length; index += 1) {
    const faceId = faceOfTriangle[index]
    if (faceId === undefined || faceId >= faceCount) continue
    counts[faceId] = (counts[faceId] ?? 0) + 1
  }
  return counts
}

/**
 * 多面 B-rep 快照（P259）：精确 BREP 字节 + 拓扑 + 网格 + 度量。
 *
 * 一次捕获三份数据是刻意的：文档对象需要同时回答"精确几何是什么"（字节）、
 * "由几张面/几条边组成"（拓扑）、"没有内核时怎么画"（网格）。任何一个缺失都会
 * 让保存/重开后的行为退化，所以这里一次算全，不靠调用方补。
 */
function snapshotShape(oc: OcctModule, shape: OcctShape): GeoBrepSnapshot {
  const meshResult = tessellateShape(oc, shape, undefined)
  const faceAreas = faceAreasOf(oc, shape)
  const faceIndicesByEdge = edgeFaceIndicesOf(
    oc,
    shape,
    meshResult.mesh.edges.map((edge) => edge.points),
  )
  const volume = volumeOf(oc, shape)
  const area = areaOf(oc, shape)
  if (!Number.isFinite(area)) {
    throw solidError('solid-operation-failed', '多重曲面面积不是有限数，无法持久化')
  }
  return {
    codec: OCCT_BREP_CODEC,
    data: writeShapeBrep(oc, shape),
    topology: {
      solid: volume > 1e-12,
      faceAreas,
      faceTriangleCounts: faceTriangleCountsOf(faceAreas.length, meshResult.mesh.faceOfTriangle),
      edges: meshResult.mesh.edges.map((edge, index) => ({
        points: edge.points,
        faceIndices: edge.faceIds ?? faceIndicesByEdge[index] ?? new Uint32Array(0),
      })),
    },
    mesh: meshResult.mesh,
    area,
    bounds: boundsOf(oc, shape, false),
    valid: validOf(oc, shape),
    faceCount: faceCountOf(oc, shape),
    edgeCount: edgeCountOf(oc, shape),
    vertexCount: vertexCountOf(oc, shape),
  }
}

/**
 * OCCT 构造器的 `Shape()` 在未完成时可能抛裸值（embind 把指针当异常抛），
 * 直接让它冒到 dispatch 会被归一成"内核操作失败：16402712"这种不可读消息。
 * 这里统一转成 422 + 可操作的说明；已经是契约错误的原样保留。
 */
function makerShape(
  maker: { IsDone(): boolean; Shape(): OcctShape },
  label: string,
): OcctShape {
  let shape: OcctShape
  try {
    shape = shapeOfMaker(maker, label)
  } catch (error) {
    if (isSolidKernelError(error)) throw error
    throw solidError(
      'solid-operation-failed',
      `${label}没有返回可用形状：OCCT 在该输入上抛出了未结构化错误（形状可能退化或超出可偏移范围）`,
      'bodyId',
    )
  }
  return shape
}

/** 无完成标志的算法（布尔 cut）的结果形状；同样兜住裸值异常。 */
function operationShape(operation: { Shape(): OcctShape }, label: string): OcctShape {
  let shape: OcctShape
  try {
    shape = operation.Shape()
  } catch (error) {
    if (isSolidKernelError(error)) throw error
    throw solidError(
      'solid-operation-failed',
      `${label}没有返回可用形状：OCCT 在该输入上抛出了未结构化错误`,
      'bodyId',
    )
  }
  if (shape.IsNull()) {
    safeDelete(shape)
    throw solidError('solid-operation-failed', `${label}返回了空形状`, 'bodyId')
  }
  return shape
}

/**
 * 圆角/倒角/抽壳需要**有体积的闭合形状**（实体）。
 *
 * 单张面（shape face / planar surface）没有体积，直接拒成 422 比让 OCCT
 * 返回一张"偏移过的面"更诚实；面请走 thicken（加厚）或 offset（平行面）。
 */
function requireSolidSource(oc: OcctModule, source: EditSource, label: string): void {
  if (
    source.kind === 'face' ||
    source.kind === 'other' ||
    !(volumeOf(oc, source.shape) > 0)
  ) {
    throw solidError(
      'solid-operation-failed',
      `${label}需要实体或壳体（当前对象没有实体体积）；面请用 thicken 或 offset`,
      'bodyId',
    )
  }
}

/**
 * 把 `faceIds`（与 tessellate 的 faceId 同口径：TopExp_Explorer 顺序）追加到
 * 闭合面列表。
 *
 * 越界编号是参数错误（400），不是内核失败：调用方拿了别的 shape 的编号。
 */
function appendClosingFaces(
  oc: OcctModule,
  shape: OcctShape,
  faceIds: readonly number[],
  list: { Append_1(face: OcctShape): void },
): void {
  const wanted = new Set(faceIds)
  let index = 0
  let appended = 0
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  try {
    while (explorer.More()) {
      const rawFace = explorer.Current()
      if (wanted.has(index)) {
        const face = oc.TopoDS.Face_1(rawFace)
        try {
          list.Append_1(face)
        } finally {
          safeDelete(face)
        }
        appended += 1
      }
      safeDelete(rawFace)
      index += 1
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  if (appended !== wanted.size) {
    const outOfRange = [...wanted].filter((faceId) => faceId >= index).sort((a, b) => a - b)
    throw solidError(
      'solid-invalid-parameter',
      `faceIds 超出面数（该对象共 ${index} 个面）：${outOfRange.join(', ')}`,
      'faceIds',
    )
  }
}

/**
 * 圆角：全部边逐条 `Add_2(radius, edge)` 后 Build。
 *
 * v1 不暴露选边——没有稳定 edge id，按索引传边等于让调用方猜 OCCT 的遍历
 * 顺序，误操作比"不支持"更难排查。
 */
function applyFillet(oc: OcctModule, shape: OcctShape, radius: number): OcctShape {
  const maker = new oc.BRepFilletAPI_MakeFillet(
    shape,
    oc.ChFi3d_FilletShape.ChFi3d_Rational,
  )
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_EDGE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let edgeCount = 0
  try {
    while (explorer.More()) {
      const rawEdge = explorer.Current()
      const edge = oc.TopoDS.Edge_1(rawEdge)
      safeDelete(rawEdge)
      try {
        maker.Add_2(radius, edge)
      } finally {
        safeDelete(edge)
      }
      edgeCount += 1
      explorer.Next()
    }
    if (edgeCount === 0) {
      throw solidError('solid-operation-failed', '该对象没有 B-Rep 边，无法圆角', 'bodyId')
    }
    maker.Build()
    return makerShape(maker, '圆角')
  } finally {
    safeDelete(explorer)
    safeDelete(maker)
  }
}

/** 倒角：全部边逐条 `Add_2(distance, edge)` 后 Build（与圆角同口径）。 */
function applyChamfer(oc: OcctModule, shape: OcctShape, distance: number): OcctShape {
  const maker = new oc.BRepFilletAPI_MakeChamfer(shape)
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_EDGE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let edgeCount = 0
  try {
    while (explorer.More()) {
      const rawEdge = explorer.Current()
      const edge = oc.TopoDS.Edge_1(rawEdge)
      safeDelete(rawEdge)
      try {
        maker.Add_2(distance, edge)
      } finally {
        safeDelete(edge)
      }
      edgeCount += 1
      explorer.Next()
    }
    if (edgeCount === 0) {
      throw solidError('solid-operation-failed', '该对象没有 B-Rep 边，无法倒角', 'bodyId')
    }
    maker.Build()
    return makerShape(maker, '倒角')
  } finally {
    safeDelete(explorer)
    safeDelete(maker)
  }
}

/**
 * 抽壳。
 *
 * - 给了开口面：`MakeThickSolidByJoin(S, 开口面, -thickness, ...)`，厚度取
 *   负值 = 向实体内部抽（正厚度会向外加料）；实测 1 m 立方体开一个面、0.05
 *   壁厚得到体积 0.2305、11 面、valid。
 * - 没给开口面：`MakeThickSolidByJoin` 传空闭合面列表**不会**得到封闭空腔
 *   （本构建实测返回的是内缩后的实体，0.9³ = 0.729，包围盒也缩到 0.05..0.95），
 *   所以改用"内偏移 + 布尔差"：OffsetShape(-thickness) 得到内腔实体，再
 *   用 `BRepAlgoAPI_Cut(S, 内腔)` 得到壁厚为 thickness 的封闭空心体（实测
 *   体积 0.271、12 面、valid）。这不是近似——差集是精确 B-Rep。
 *   内偏移或差集失败（厚度过大等）如实报 422，不返回半成品。
 */
function applyShell(
  oc: OcctModule,
  shape: OcctShape,
  thickness: number,
  faceIds: readonly number[] | undefined,
): OcctShape {
  if (faceIds !== undefined && faceIds.length > 0) {
    const maker = new oc.BRepOffsetAPI_MakeThickSolid_1()
    const list = new oc.TopTools_ListOfShape_1()
    try {
      appendClosingFaces(oc, shape, faceIds, list)
      maker.MakeThickSolidByJoin(
        shape,
        list,
        -thickness,
        1e-3,
        oc.BRepOffset_Mode.BRepOffset_Skin,
        false,
        false,
        oc.GeomAbs_JoinType.GeomAbs_Arc,
        false,
      )
      return makerShape(maker, '抽壳')
    } finally {
      safeDelete(list)
      safeDelete(maker)
    }
  }

  const offsetMaker = new oc.BRepOffsetAPI_MakeOffsetShape_1()
  let inner: OcctShape
  try {
    offsetMaker.PerformByJoin(
      shape,
      -thickness,
      1e-3,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc,
      false,
    )
    inner = makerShape(offsetMaker, '无开口抽壳的内偏移')
  } finally {
    safeDelete(offsetMaker)
  }
  try {
    const cut = new oc.BRepAlgoAPI_Cut_3(shape, inner)
    try {
      if (cut.IsDone !== undefined && !cut.IsDone()) {
        throw solidError(
          'solid-operation-failed',
          '无开口抽壳的布尔差未完成（壁厚可能大于构件尺寸）',
          'thickness',
        )
      }
      return operationShape(cut, '无开口抽壳')
    } finally {
      safeDelete(cut)
    }
  } finally {
    safeDelete(inner)
  }
}

/** 偏移：实体/壳体/面都走 `PerformByJoin`（面得到平行面，实体得到加料/减料实体）。 */
function applyOffset(oc: OcctModule, shape: OcctShape, distance: number): OcctShape {
  const maker = new oc.BRepOffsetAPI_MakeOffsetShape_1()
  try {
    maker.PerformByJoin(
      shape,
      distance,
      1e-3,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc,
      false,
    )
    return makerShape(maker, '偏移')
  } finally {
    safeDelete(maker)
  }
}

/**
 * 翻转朝向：`TopoDS_Shape.Reverse()`。
 *
 * 不是镜像（不改坐标、不改面积/体积），只把面/壳的 orientation 反过来；实测
 * 4×2 平面的 area 仍为 8、orientation 从 0 变 1。网格法向由
 * `tessellateShape` 按 orientation 交换三角形绕序，所以翻转后显示的法向也反了。
 * 退化/空形状在 `finishBrep` 统一拒绝。
 */
function applyFlip(shape: OcctShape): OcctShape {
  shape.Reverse()
  return shape
}

/**
 * 加厚：面/壳体 → 实体（`MakeThickSolidBySimple`）。
 *
 * 方向按面的法向：先试 `-thickness`（实测 4×2 平面得到 z∈[-0.1,0]、体积
 * 0.8），若体积非正再换 `+thickness` 重试（面朝向由 B-Rep 决定，不能假设）。
 * 实体 body 不走这条路径——`MakeThickSolidBySimple` 在本构建对实体返回不可读
 * 的 `Shape()`，而且"实体加厚"本身应由 offset 表达。
 */
function thickenOnce(oc: OcctModule, shape: OcctShape, offset: number): OcctShape {
  const maker = new oc.BRepOffsetAPI_MakeThickSolid_1()
  try {
    try {
      maker.MakeThickSolidBySimple(shape, offset)
    } catch (error) {
      if (isSolidKernelError(error)) throw error
      throw solidError(
        'solid-operation-failed',
        '加厚失败：该面/壳体在当前 OCCT 构建下不可偏移（可能不是单一面或已退化）',
        'bodyId',
      )
    }
    return makerShape(maker, '加厚')
  } finally {
    safeDelete(maker)
  }
}

function applyThicken(oc: OcctModule, shape: OcctShape, thickness: number): OcctShape {
  let result = thickenOnce(oc, shape, -thickness)
  if (volumeOf(oc, result) > 0) return result
  safeDelete(result)
  result = thickenOnce(oc, shape, thickness)
  if (!(volumeOf(oc, result) > 0)) {
    safeDelete(result)
    throw solidError(
      'solid-operation-failed',
      '加厚结果的体积非正（面可能退化或朝向不可用）',
      'bodyId',
    )
  }
  return result
}

/**
 * 截面：`BRepAlgoAPI_Section_3(a, b, true)`。
 *
 * 两个实体求交得到的是**边**（交线），所以 `faceCount`/`area` 可以是 0；
 * 用边数判断"非空"。结果为空（不相交）报 422，不能当成功返回。
 */
function applySection(
  oc: OcctModule,
  shapeA: OcctShape,
  shapeB: OcctShape,
  idA: string,
  idB: string,
): OcctShape {
  const section = new oc.BRepAlgoAPI_Section_3(shapeA, shapeB, true)
  try {
    if (!section.IsDone()) {
      throw solidError(
        'solid-operation-failed',
        `截面计算未完成（${idA} × ${idB} 可能已退化）`,
        'bodyId',
      )
    }
    const shape = operationShape(section, '截面')
    const faces = faceCountOf(oc, shape)
    const edges = edgeCountOf(oc, shape)
    if (faces === 0 && edges === 0) {
      safeDelete(shape)
      throw solidError(
        'solid-operation-failed',
        `两个对象没有相交结果：${idA} × ${idB}`,
        'bodyId',
      )
    }
    return shape
  } finally {
    safeDelete(section)
  }
}

function opBrepApply(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const parsed = parseGeoBrepOp(record.op)
  if (!parsed.ok) throw parsed.error
  const op = parsed.spec
  const source = editSourceOf(op.bodyId)

  switch (op.kind) {
    case 'fillet': {
      requireSolidSource(oc, source, '圆角')
      return finishBrep(oc, applyFillet(oc, source.shape, op.radius), op.kind)
    }
    case 'chamfer': {
      requireSolidSource(oc, source, '倒角')
      return finishBrep(oc, applyChamfer(oc, source.shape, op.distance), op.kind)
    }
    case 'shell': {
      requireSolidSource(oc, source, '抽壳')
      return finishBrep(
        oc,
        applyShell(oc, source.shape, op.thickness, op.faceIds),
        op.kind,
      )
    }
    case 'offset': {
      if (source.kind === 'other') {
        throw solidError(
          'solid-operation-failed',
          '偏移需要实体、壳体或面；点/线/折线不能偏移',
          'bodyId',
        )
      }
      return finishBrep(oc, applyOffset(oc, source.shape, op.distance), op.kind)
    }
    case 'thicken': {
      if (source.kind === 'body') {
        throw solidError(
          'solid-operation-failed',
          'thicken 需要面/壳体；该 id 是实体 body，请用 offset 加料',
          'bodyId',
        )
      }
      if (source.kind === 'other') {
        throw solidError(
          'solid-operation-failed',
          'thicken 需要面/壳体；点/线/折线没有可加厚的面',
          'bodyId',
        )
      }
      if (volumeOf(oc, source.shape) > 1e-9) {
        throw solidError(
          'solid-operation-failed',
          'thicken 需要面/壳体；该对象已经是实体（有体积），请用 offset',
          'bodyId',
        )
      }
      return finishBrep(oc, applyThicken(oc, source.shape, op.thickness), op.kind)
    }
    case 'section': {
      const other = editSourceOf(op.otherBodyId)
      return finishBrep(
        oc,
        applySection(oc, source.shape, other.shape, op.bodyId, op.otherBodyId),
        op.kind,
      )
    }
  }
}

function opBrepTessellate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const brepId = requireString(record, 'brepId')
  const entry = brepEntry(brepId)
  const options = record.options === undefined ? undefined : (record.options as TessellationOptions)
  const result = tessellateShape(oc, entry.shape, options)
  return {
    mesh: result.mesh,
    faceCount: result.faceCount,
    seamCount: result.seamCount,
  } satisfies GeoSurfaceTessellation
}

function opBrepDispose(payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const brepId = requireString(record, 'brepId')
  const entry = breps.get(brepId)
  if (entry === undefined) return { disposed: false }
  breps.delete(brepId)
  safeDelete(entry.shape)
  return { disposed: true }
}

/* ─────────────────── 曲面级 B-rep（M3 收尾）：缝合 / 修剪 ─────────────────── */

/**
 * 缝合默认容差（米）。
 *
 * 取 OCCT `BRepBuilderAPI_Sewing` 的默认值 1e-6：建筑构件是米制，1 µm 足够
 * 合并重合的顶点/边。导入的网格化面片间隙更大时，调用方显式传 `tolerance`。
 */
const DEFAULT_SEW_TOLERANCE = 1e-6

/**
 * 修剪半空间盒的边长系数（相对源包围盒对角线）。
 *
 * 2 倍对角线保证盒完全覆盖保留侧的模型：横向以包围盒中心在平面上的投影为
 * 中心时，任意模型点的平面内偏移 ≤ 对角线/2（< 盒半边长 = 对角线），沿
 * 保留侧的高度也 ≥ 对角线。盒子只是"无限半空间"的有限替身，做大不影响
 * 结果（布尔交是精确的），做小会漏几何。
 */
const TRIM_BOX_DIAGONAL_FACTOR = 2

/**
 * 缝合：`Add` 全部形状 → `Perform` → `SewedShape`。
 *
 * 输入形状是**借用**（`geoSurfaces` 持有），这里绝不 delete。进度句柄必须
 * 显式传：本构建 `Perform()` 0 参会抛 BindingError（见 loader 的
 * {@link OcctSewingMaker} 注释）。
 */
function applySew(oc: OcctModule, shapes: readonly OcctShape[], tolerance: number): OcctShape {
  const sewing = new oc.BRepBuilderAPI_Sewing(tolerance, true, true, true, true)
  const progress = new oc.Handle_Message_ProgressIndicator_1()
  try {
    for (const shape of shapes) sewing.Add(shape)
    try {
      sewing.Perform(progress)
    } catch (error) {
      if (isSolidKernelError(error)) throw error
      throw solidError(
        'solid-operation-failed',
        `缝合计算失败：OCCT 抛出了未结构化错误（容差 ${tolerance} m 可能过小或输入面退化）`,
        'tolerance',
      )
    }
    let shape: OcctShape
    try {
      shape = sewing.SewedShape()
    } catch (error) {
      if (isSolidKernelError(error)) throw error
      throw solidError(
        'solid-operation-failed',
        `缝合没有返回可用形状（容差 ${tolerance} m 下这些面无法接合）`,
        'surfaceIds',
      )
    }
    if (shape.IsNull()) {
      safeDelete(shape)
      throw solidError(
        'solid-operation-failed',
        `缝合没有返回可用形状（容差 ${tolerance} m 下这些面无法接合）`,
        'surfaceIds',
      )
    }
    return shape
  } finally {
    safeDelete(progress)
    safeDelete(sewing)
  }
}

/** 构造器结果形状；错误带精确 field（曲面级操作没有 bodyId）。 */
function brepOperationShape(
  operation: { Shape(): OcctShape },
  label: string,
  field: string,
): OcctShape {
  let shape: OcctShape
  try {
    shape = operation.Shape()
  } catch (error) {
    if (isSolidKernelError(error)) throw error
    throw solidError(
      'solid-operation-failed',
      `${label}没有返回可用形状：OCCT 在该输入上抛出了未结构化错误（形状可能退化）`,
      field,
    )
  }
  if (shape.IsNull()) {
    safeDelete(shape)
    throw solidError('solid-operation-failed', `${label}返回了空形状`, field)
  }
  return shape
}

/**
 * 修剪用的半空间盒：按平面法向定向、只覆盖保留侧的长方体。
 *
 * 盒的局部 z 沿**保留侧**（`normal` 或 `-normal`），z=0 面正好落在修剪平面
 * 上，所以 `源 ∩ 盒` 就是"留下那一半"。横向以包围盒中心在平面上的投影为
 * 中心：`origin` 离模型很远但平面仍与模型相交时，盒不会开在模型旁边而漏掉
 * 几何（实测把 origin 放在 (1000,0,0) 时结果为空——那是保留侧确实没有
 * 几何，不是放置 bug）。
 */
function trimHalfSpaceBox(oc: OcctModule, shape: OcctShape, plane: GeoTrimPlane): OcctShape {
  const bounds = boundsOf(oc, shape, false)
  const diagonal = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  )
  if (!Number.isFinite(diagonal) || diagonal <= 0) {
    throw solidError(
      'solid-operation-failed',
      '源曲面的包围盒退化（对角线为 0），无法按平面修剪',
      'surfaceId',
    )
  }
  const unitNormal = normalizeVec3(plane.normal)
  if (unitNormal === null) {
    throw solidError('solid-invalid-parameter', 'plane.normal 不能是零向量', 'plane.normal')
  }
  const direction: Vec3 =
    plane.keepSide === 'positive'
      ? unitNormal
      : [-unitNormal[0], -unitNormal[1], -unitNormal[2]]
  // 平面内 X 轴沿用曲线平面那套参考轴规则（法向接近 ±X 时改用全局 Y）。
  const xAxis = curvePlaneXDirection(direction, 0)
  const yAxis = crossVec3(direction, xAxis)
  const extent = diagonal * TRIM_BOX_DIAGONAL_FACTOR
  const center: Vec3 = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ]
  const along = dotVec3(subtractVec3(center, plane.origin), direction)
  // 包围盒中心投影到平面（沿 dir 退回到 z=0 面）。
  const base = subtractVec3(center, scaleVec3(direction, along))
  const origin = subtractVec3(
    subtractVec3(base, scaleVec3(xAxis, extent / 2)),
    scaleVec3(yAxis, extent / 2),
  )
  const height = Math.max(extent, along + diagonal / 2)
  const originPoint = new oc.gp_Pnt_3(origin[0], origin[1], origin[2])
  const zDirection = new oc.gp_Dir_4(direction[0], direction[1], direction[2])
  const xDirection = new oc.gp_Dir_4(xAxis[0], xAxis[1], xAxis[2])
  let axis: OcctAxis2 | null = null
  let maker: { Shape(): OcctShape; delete(): void } | null = null
  try {
    axis = new oc.gp_Ax2_2(originPoint, zDirection, xDirection)
    maker = new oc.BRepPrimAPI_MakeBox_4(axis, extent, extent, height)
    return brepOperationShape(maker, '修剪半空间盒', 'surfaceId')
  } finally {
    safeDelete(maker)
    safeDelete(axis)
    safeDelete(xDirection)
    safeDelete(zDirection)
    safeDelete(originPoint)
  }
}

/**
 * 按平面修剪：`源 ∩ 半空间盒`（`BRepAlgoAPI_Common`，精确 B-Rep 布尔）。
 *
 * 结果为空（面数 0）报 422：平面把对象整块裁掉时回一个 0 面积的成功结果会
 * 让调用方以为裁出了什么东西。源形状借用，不 delete。
 */
function applyTrim(oc: OcctModule, shape: OcctShape, plane: GeoTrimPlane): OcctShape {
  const box = trimHalfSpaceBox(oc, shape, plane)
  try {
    const common = new oc.BRepAlgoAPI_Common_3(shape, box)
    try {
      if (common.IsDone !== undefined && !common.IsDone()) {
        throw solidError(
          'solid-operation-failed',
          '按平面修剪的布尔交未完成（源曲面可能与平面退化相交）',
          'surfaceId',
        )
      }
      const result = brepOperationShape(common, '按平面修剪', 'surfaceId')
      if (faceCountOf(oc, result) === 0) {
        safeDelete(result)
        throw solidError(
          'solid-operation-failed',
          '保留侧没有剩余面：平面把曲面全部裁掉了',
          'plane',
        )
      }
      return result
    } finally {
      safeDelete(common)
    }
  } finally {
    safeDelete(box)
  }
}

/**
 * 修剪边界"共面"的判定容差（米）。
 *
 * 文档层的闭合曲线（圆/椭圆/样条）采样点本来就在一个平面上，数值误差是
 * 1e-15 量级；1 µm 给手工输入的闭合折线留一点余量，同时明确拒绝真正非共面
 * 的边界——那种边界围出的"区域"没有唯一解释，替调用方挑一个投影方向会静默
 * 剪错地方。
 */
const TRIM_CUTTER_PLANAR_TOLERANCE = 1e-6

/** Newell 法向（未归一化）；退化边界返回 null。 */
function polygonNormal(points: readonly Vec3[]): Vec3 | null {
  let nx = 0
  let ny = 0
  let nz = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (current === undefined || next === undefined) return null
    nx += (current[1] - next[1]) * (current[2] + next[2])
    ny += (current[2] - next[2]) * (current[0] + next[0])
    nz += (current[0] - next[0]) * (current[1] + next[1])
  }
  const unit = normalizeVec3([nx, ny, nz])
  return unit
}

/**
 * 把闭合边界拉成"切片棱柱"：沿边界平面法向贯穿源曲面。
 *
 * 边界先投影到它自己的最佳拟合平面（只吸收数值误差，不改变几何意图）；
 * 投影后仍有超过容差的点面距就报 422，错误字段指向 `cutters`。
 */
function makeCutterPrism(
  oc: OcctModule,
  source: OcctShape,
  points: readonly Vec3[],
  cuttersField: string,
): OcctShape {
  const normal = polygonNormal(points)
  const origin = points[0]
  if (normal === null || origin === undefined) {
    throw solidError(
      'solid-operation-failed',
      '修剪边界退化（围不出有面积的区域），无法确定保留侧',
      cuttersField,
    )
  }
  let deviation = 0
  for (const point of points) {
    const distance = Math.abs(dotVec3(subtractVec3(point, origin), normal))
    if (distance > deviation) deviation = distance
  }
  if (deviation > TRIM_CUTTER_PLANAR_TOLERANCE) {
    throw solidError(
      'solid-operation-failed',
      `修剪边界不共面（最大点面距 ${deviation.toExponential(3)} m）；` +
        '按曲线修剪要求闭合边界落在同一平面上',
      cuttersField,
    )
  }
  const projected = points.map((point) =>
    subtractVec3(point, scaleVec3(normal, dotVec3(subtractVec3(point, origin), normal))),
  )

  const bounds = boundsOf(oc, source, false)
  const diagonal = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  )
  if (!Number.isFinite(diagonal) || diagonal <= 0) {
    throw solidError(
      'solid-operation-failed',
      '源曲面的包围盒退化（对角线为 0），无法按曲线修剪',
      'surfaceId',
    )
  }
  const center: Vec3 = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ]
  const along = dotVec3(subtractVec3(center, origin), normal)
  // 边长覆盖"边界平面到源包围盒中心的距离 + 2 倍对角线"，两个方向都够穿。
  const half = diagonal * TRIM_BOX_DIAGONAL_FACTOR + Math.abs(along)
  const basePoints = projected.map((point) => subtractVec3(point, scaleVec3(normal, half)))
  const cutterFace = makeProfileFace(oc, basePoints)
  const vec = new oc.gp_Vec_4(normal[0] * 2 * half, normal[1] * 2 * half, normal[2] * 2 * half)
  const maker = new oc.BRepPrimAPI_MakePrism_1(cutterFace, vec, false, true)
  try {
    return shapeOfMaker(maker, '修剪边界棱柱')
  } finally {
    safeDelete(maker)
    safeDelete(vec)
    safeDelete(cutterFace)
  }
}

/**
 * 按闭合边界修剪：`inside` = 源 ∩ 每条边界的棱柱；`outside` = 源 − 每条边界。
 *
 * 多条边界依次应用：inside 连续求交、outside 连续求差——与"同时保留每条边界
 * 内部/同时避开每条边界"是同一语义。源形状借用（调用方持有），中间结果在
 * 下一次布尔后释放；最终结果为空报 422。
 */
function applyTrimByCurves(
  oc: OcctModule,
  shape: OcctShape,
  cutters: readonly GeoTrimCurveCutter[],
  keep: GeoTrimCurveKeep,
): OcctShape {
  let current: OcctShape | null = null
  for (let index = 0; index < cutters.length; index += 1) {
    const cutter = cutters[index]
    if (cutter === undefined) continue
    const prism = makeCutterPrism(oc, shape, cutter.points, `cutters[${index}].points`)
    let operation: { Shape(): OcctShape; IsDone?(): boolean; delete(): void } | null = null
    try {
      const input = current ?? shape
      let made: { Shape(): OcctShape; IsDone?(): boolean; delete(): void }
      try {
        made =
          keep === 'inside'
            ? new oc.BRepAlgoAPI_Common_3(input, prism)
            : new oc.BRepAlgoAPI_Cut_3(input, prism)
      } catch (error) {
        if (isSolidKernelError(error)) throw error
        throw solidError(
          'solid-operation-failed',
          `按曲线修剪的布尔运算未执行：OCCT 抛出了未结构化错误（${messageOfError(error)}）`,
          'cutters',
        )
      }
      operation = made
      if (made.IsDone !== undefined && !made.IsDone()) {
        throw solidError(
          'solid-operation-failed',
          '按曲线修剪的布尔运算未完成（边界棱柱可能没有穿过曲面，或边界退化）',
          'cutters',
        )
      }
      const result = brepOperationShape(made, '按曲线修剪', 'cutters')
      if (faceCountOf(oc, result) === 0) {
        safeDelete(result)
        throw solidError(
          'solid-operation-failed',
          keep === 'inside'
            ? '保留侧没有剩余面：边界圈出的区域与曲面没有交集'
            : '保留侧没有剩余面：边界把曲面全部裁掉了',
          'cutters',
        )
      }
      if (current !== null) safeDelete(current)
      current = result
    } finally {
      safeDelete(operation)
      safeDelete(prism)
    }
  }
  if (current === null) {
    throw solidError('solid-invalid-parameter', '按曲线修剪至少需要 1 条闭合边界', 'cutters')
  }
  return current
}

/**
 * 重放曲面重建链（基础曲面 → trim/sew），只注册最终结果。
 *
 * 中间形状全部在本函数内释放：joined-surface 的来源链可能很深，若中间结果
 * 都留在内核里，浏览一张历史曲面就会永久占住 N 张面。失败时同样清空栈，
 * 不留半成品。
 */
function applySurfaceChain(
  oc: OcctModule,
  steps: readonly GeoBrepChainStep[],
): { shape: OcctShape; kind: 'trim' | 'sew' | 'offset' | 'shell' | 'flip' } {
  const stack: OcctShape[] = []
  let kind: 'trim' | 'sew' | 'offset' | 'shell' | 'flip' | null = null
  try {
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]
      if (step === undefined) continue
      if (step.type === 'surface') {
        stack.push(makeGeoSurface(oc, step.spec))
        continue
      }
      if (step.type === 'brep') {
        // P266：以持久化多重曲面的 B-Rep 快照作链底（S4 偏移/壳作用在多面 B-Rep 上）。
        // `parseGeoBrepChain` 只保证 codec 在已知列表里；wasm 后端还要拒绝别的
        // 后端写的字节（`brepCodecError` → 422 solid-import-failed）。
        const codecError = brepCodecError(step.codec, OCCT_BREP_CODEC)
        if (codecError !== undefined) throw codecError
        stack.push(
          readShapeBrep(oc, decodeBase64(step.dataBase64, `steps[${index}].dataBase64`)),
        )
        continue
      }
      if (step.type === 'trim') {
        const source = stack.pop()
        if (source === undefined) {
          throw solidError(
            'solid-invalid-parameter',
            `重建链第 ${index} 步是 trim，但没有可修剪的来源曲面`,
            'steps',
          )
        }
        let trimmed: OcctShape
        try {
          trimmed = applyTrimByCurves(oc, source, step.cutters, step.keep)
        } finally {
          safeDelete(source)
        }
        stack.push(trimmed)
        kind = 'trim'
        continue
      }
      if (step.type === 'offset') {
        const source = stack.pop()
        if (source === undefined) {
          throw solidError(
            'solid-invalid-parameter',
            `重建链第 ${index} 步是 offset，但没有可偏移的来源曲面`,
            'steps',
          )
        }
        let offset: OcctShape
        try {
          offset = applyOffset(oc, source, step.distance)
        } finally {
          safeDelete(source)
        }
        stack.push(offset)
        kind = 'offset'
        continue
      }
      if (step.type === 'shell') {
        const source = stack.pop()
        if (source === undefined) {
          throw solidError(
            'solid-invalid-parameter',
            `重建链第 ${index} 步是 shell，但没有可加厚的来源曲面`,
            'steps',
          )
        }
        let shell: OcctShape
        try {
          shell = applyThicken(oc, source, step.thickness)
        } finally {
          safeDelete(source)
        }
        stack.push(shell)
        kind = 'shell'
        continue
      }
      if (step.type === 'flip') {
        const source = stack.pop()
        if (source === undefined) {
          throw solidError(
            'solid-invalid-parameter',
            `重建链第 ${index} 步是 flip，但没有可翻转的来源曲面`,
            'steps',
          )
        }
        stack.push(applyFlip(source))
        kind = 'flip'
        continue
      }
      const sources = stack.splice(stack.length - step.sourceCount, step.sourceCount)
      let sewn: OcctShape
      try {
        sewn = applySew(oc, sources, DEFAULT_SEW_TOLERANCE)
      } finally {
        for (const source of sources) safeDelete(source)
      }
      stack.push(sewn)
      kind = 'sew'
    }
    if (stack.length !== 1 || kind === null) {
      throw solidError(
        'solid-invalid-parameter',
        `重建链必须只留下 1 个结果（当前 ${stack.length} 个）`,
        'steps',
      )
    }
    const [shape] = stack
    stack.length = 0
    if (shape === undefined) {
      throw solidError('solid-operation-failed', '重建链没有产生结果', 'steps')
    }
    return { shape, kind }
  } catch (error) {
    for (const shape of stack) safeDelete(shape)
    throw error
  }
}

function messageOfError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

function opBrepSew(oc: OcctModule, payload: unknown): unknown {
  const parsed = parseGeoBrepSew(payload)
  if (!parsed.ok) throw parsed.error
  // 逐个查 surface（404 带 surfaceId）；查完再进 OCCT，避免建到一半才发现缺 id。
  const shapes = parsed.spec.surfaceIds.map((surfaceId: string) => geoSurfaceEntry(surfaceId).shape)
  const tolerance = parsed.spec.tolerance ?? DEFAULT_SEW_TOLERANCE
  return finishBrep(oc, applySew(oc, shapes, tolerance), 'sew')
}

function opBrepTrim(oc: OcctModule, payload: unknown): unknown {
  const parsed = parseGeoBrepTrim(payload)
  if (!parsed.ok) throw parsed.error
  const entry = geoSurfaceEntry(parsed.spec.surfaceId)
  return finishBrep(oc, applyTrim(oc, entry.shape, parsed.spec.plane), 'trim')
}

function opBrepTrimCurves(oc: OcctModule, payload: unknown): unknown {
  const parsed = parseGeoBrepTrimCurves(payload)
  if (!parsed.ok) throw parsed.error
  const entry = geoSurfaceEntry(parsed.spec.surfaceId)
  return finishBrep(
    oc,
    applyTrimByCurves(oc, entry.shape, parsed.spec.cutters, parsed.spec.keep),
    'trim',
  )
}

function opBrepChain(oc: OcctModule, payload: unknown): unknown {
  const parsed = parseGeoBrepChain(payload)
  if (!parsed.ok) throw parsed.error
  const { shape, kind } = applySurfaceChain(oc, parsed.spec.steps)
  return finishBrep(oc, shape, kind)
}

function opBrepCapture(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  return snapshotShape(oc, brepEntry(requireString(record, 'brepId')).shape)
}

function opSurfaceCapture(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  return snapshotShape(oc, geoSurfaceEntry(requireString(record, 'surfaceId')).shape)
}

/**
 * 单张面捕获（P261 ExtractSrf）：按 `TopExp_Explorer` 面序取第 `faceId` 张面，
 * 把它当独立 shape 做同一份快照。
 *
 * 不构造 compound：一张 `TopoDS_Face` 本身就是 `TopoDS_Shape`，Write/网格化/
 * 面积/有效性都能直接工作；多张面由客户端逐面调用（Rhino 的 ExtractSrf 也是
 * 每张面产出一个对象），避免为批量路径引入复合体拓扑。
 */
function opBrepCaptureFace(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const brepId = requireString(record, 'brepId')
  const faceIdValue = record.faceId
  if (
    typeof faceIdValue !== 'number' ||
    !Number.isInteger(faceIdValue) ||
    faceIdValue < 0
  ) {
    throw solidError(
      'solid-invalid-parameter',
      `faceId 必须是非负整数（当前 ${String(faceIdValue)}）`,
      'faceId',
    )
  }
  const shape = brepEntry(brepId).shape
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let index = 0
  try {
    while (explorer.More()) {
      const rawFace = explorer.Current()
      if (index === faceIdValue) {
        const face = oc.TopoDS.Face_1(rawFace)
        safeDelete(rawFace)
        try {
          return snapshotShape(oc, face)
        } finally {
          safeDelete(face)
        }
      }
      safeDelete(rawFace)
      index += 1
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  throw solidError(
    'solid-invalid-parameter',
    `faceId ${faceIdValue} 超出面数（${brepId} 共 ${index} 张面）`,
    'faceId',
  )
}

/**
 * 多张面捕获（P266 面级 Split）：按面号取子集，缝回一个壳后做同一份快照。
 *
 * 为什么不直接把这些面装进 `TopoDS_Compound`：复合体保留的是"每张面各自
 * 独立"的拓扑，共边不会被合并，分割结果里每张面都是孤岛（边相邻面、后续
 * 面级编辑都会失真）。`BRepBuilderAPI_Sewing` 才是把面缝成壳的正确路径，也是
 * Join/Sew 已经用的那条。
 *
 * 面号集合先校验再进 OCCT：空集合、重复、负数、越界都在参数层拒绝；越界
 * **不静默丢弃**（丢弃会让"分割"少一块，用户会看到一个面积不对的结果）。
 */
function opBrepCaptureFaces(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const brepId = requireString(record, 'brepId')
  const rawIds = record.faceIds
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    throw solidError(
      'solid-invalid-parameter',
      'faceIds 必须是非空的面号数组（0 基，来自 captureGeoBrep 拓扑）',
      'faceIds',
    )
  }
  const wanted = new Set<number>()
  for (const value of rawIds) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw solidError(
        'solid-invalid-parameter',
        `faceIds 的每一项都必须是非负整数（当前 ${String(value)}）`,
        'faceIds',
      )
    }
    if (wanted.has(value)) {
      throw solidError(
        'solid-invalid-parameter',
        `faceIds 不能重复（${value} 出现了两次）`,
        'faceIds',
      )
    }
    wanted.add(value)
  }
  const shape = brepEntry(brepId).shape
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  const faces: OcctShape[] = []
  let index = 0
  try {
    while (explorer.More()) {
      const rawFace = explorer.Current()
      if (wanted.has(index)) {
        const face = oc.TopoDS.Face_1(rawFace)
        safeDelete(rawFace)
        faces.push(face)
      } else {
        safeDelete(rawFace)
      }
      index += 1
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  if (faces.length !== wanted.size) {
    // 逐个求最大值：面号集合可能很大，`Math.max(...wanted)` 在大集合上会爆栈。
    let largest = -1
    for (const value of wanted) if (value > largest) largest = value
    for (const face of faces) safeDelete(face)
    throw solidError(
      'solid-invalid-parameter',
      `faceIds 里有越界面号（最大 ${largest}，${brepId} 共 ${index} 张面）`,
      'faceIds',
    )
  }
  let sewn: OcctShape
  try {
    sewn = applySew(oc, faces, DEFAULT_SEW_TOLERANCE)
  } catch (error) {
    for (const face of faces) safeDelete(face)
    throw error
  }
  try {
    return snapshotShape(oc, sewn)
  } finally {
    safeDelete(sewn)
    for (const face of faces) safeDelete(face)
  }
}

/**
 * 快照还原（P259）：**先判 codec**，再读字节。
 *
 * `codec` 不是本后端写出的 `occt-brep@1` 时直接 422 `solid-import-failed`，
 * 不把别的后端的字节喂给 OCCT（不做"看起来像 BREP 就读"的隐式猜测）。
 * 字节读不出是"数据损坏"；能读出但拓扑完全为空（无面/边/点）是"几何非法"——
 * 两者同码不同文案。
 *
 * 注意：**纯边结果（section）是合法快照**（有边、没有面），不能按"面数 0"
 * 判非法；只有面/边/顶点全为 0 才是空几何。
 */
function opBrepRestore(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const importError = brepSnapshotImportError(record, OCCT_BREP_CODEC)
  if (importError !== undefined) throw importError
  const shape = readShapeBrep(oc, record.data as Uint8Array)
  if (
    faceCountOf(oc, shape) === 0 &&
    edgeCountOf(oc, shape) === 0 &&
    vertexCountOf(oc, shape) === 0
  ) {
    safeDelete(shape)
    throw brepGeometryInvalidError('BRep 读回后面/边/顶点全为空，不是可还原的 B-rep 快照')
  }
  return finishBrep(oc, shape, 'polysurface')
}

/* ─────────────────── 精确曲线（P170/M2b） ─────────────────── */

/** 曲线默认分段数：圆/椭圆/样条 64，弧 32（半圆至少 8 段的要求在此之上）。 */
const DEFAULT_CURVE_SEGMENTS: Record<GeoCurveKind, number> = {
  circle: 64,
  ellipse: 64,
  arc: 32,
  spline: 64,
  // NURBS 与样条同量级：都是三次左右的自由曲线，64 段是显示/拾取够用的缺省。
  nurbs: 64,
}
/** 最少分段：闭合曲线至少 3 段，弧至少 8 段，样条/NURBS 至少 4 段（契约要求）。 */
const MIN_CURVE_SEGMENTS: Record<GeoCurveKind, number> = {
  circle: 3,
  ellipse: 3,
  arc: 8,
  spline: 4,
  nurbs: 4,
}
const MAX_CURVE_SEGMENTS = 4096
/**
 * 样条拟合容差（米）。
 *
 * `GeomAPI_PointsToBSpline` 是**逼近**不是插值：容差是"曲线到拟合点的最大
 * 偏差"，不是"点必须过曲线"。1 mm 对建筑构件足够（整条曲线是显示/长度用），
 * 且能让 2 点退化成正直线、闭合样条也能收敛；要求更贴点时由调用方加密拟合点。
 */
const SPLINE_FIT_TOLERANCE = 1e-3
/**
 * 求交的"重合段"判据（米）：section 结果里出现长度大于它的边，说明两曲线
 * 在某段区间上重合，交集不是有限点集，不能当交点返回。
 */
const SECTION_OVERLAP_TOLERANCE = 1e-7
/** 交点去重距离（米）：OCCT 对同一点可能给出两枚重合顶点（圆-圆相切实测）。 */
const INTERSECTION_DEDUPE_TOLERANCE = 1e-9
/**
 * 节点编辑的容差（P218）。
 *
 * `InsertKnot` 用它判断 `u` 是否落在已有节点上（落在已有节点上 = 增加该节点
 * 重数）；`RemoveKnot` 用它判断删除后的曲线与原曲线是否仍在容差内。取 1e-9
 * 而不是 OCCT 默认的 `Precision::Confusion()`（1e-7）：节点编辑的语义是
 * "只换表示、不改几何"，容差放宽会让不符合预期的几何改动被悄悄接受。插入
 * 再删除的往返在 1e-12 下实测也能精确还原，1e-9 留了足够数值余量。
 */
const CURVE_KNOT_TOLERANCE = 1e-9

/**
 * 曲线平面的 X 方向（`gp_Ax2` 的第三参）。
 *
 * 约定 `rotation = 0` 时长轴沿**全局 X 在法平面上的投影**；法向接近 ±X 时
 * 改用全局 Y 作为参考，避免投影退化成零向量。`rotation` 再绕法向旋转这个
 * 基准方向——这样 +Z 平面上 rotation=0 的椭圆长轴就是 +X，与 bio-geo 的
 * `ellipseParams` 口径一致。
 */
function curvePlaneXDirection(normal: Vec3, rotation: number): Vec3 {
  const reference: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const projection = dotVec3(reference, normal)
  const inPlane: Vec3 = [
    reference[0] - normal[0] * projection,
    reference[1] - normal[1] * projection,
    reference[2] - normal[2] * projection,
  ]
  const x0 = normalizeVec3(inPlane)
  if (x0 === null) return [1, 0, 0]
  const y0 = crossVec3(normal, x0)
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  return (
    normalizeVec3([
      x0[0] * cos + y0[0] * sin,
      x0[1] * cos + y0[1] * sin,
      x0[2] * cos + y0[2] * sin,
    ]) ?? x0
  )
}

/** 三点外接圆半径（纯 JS；chord → 分段数换算需要）。 */
function circumradius(start: Vec3, through: Vec3, end: Vec3): number {
  const firstEdge = subtractVec3(through, start)
  const secondEdge = subtractVec3(end, start)
  const thirdEdge = subtractVec3(end, through)
  const doubleArea = lengthVec3(crossVec3(firstEdge, secondEdge))
  if (!(doubleArea > 0)) return 1
  const radius =
    (lengthVec3(firstEdge) * lengthVec3(thirdEdge) * lengthVec3(secondEdge)) / (2 * doubleArea)
  return isFiniteNumber(radius) && radius > 0 ? radius : 1
}

/**
 * 椭圆弧长（参数积分，`u` 是椭圆的偏近点角）。
 *
 * `x = a·cos u, y = b·sin u` 时弧长 = `∫ sqrt(a²sin²u + b²cos²u) du`。被积函数
 * 是光滑周期函数，复合梯形（Euler–Maclaurin）收敛极快：整圈 4096 段已到双精度，
 * 这里按区间跨度等比缩放段数。
 *
 * 为什么不直接用 `BRepGProp.LinearProperties`：实测 OCCT 对闭合椭圆边的线性
 * 积分偏高 **0.13%**（a=3,b=1.5 时 14.551759 vs 真值 14.532672），达不到
 * 契约「椭圆长度与 Ramanujan 误差 < 0.1%」的要求；圆/弧的 GProp 结果则是
 * 精确的（4π / 2π 到双精度），所以只有椭圆走解析积分。
 * 椭圆段（split/trim/offset 的源）也用同一积分，避免同一族曲线两种口径。
 */
function ellipseArcLength(
  majorRadius: number,
  minorRadius: number,
  firstParameter: number,
  lastParameter: number,
): number {
  const span = Math.abs(lastParameter - firstParameter)
  if (!(span > 0)) return 0
  const integrand = (parameter: number): number =>
    Math.hypot(majorRadius * Math.sin(parameter), minorRadius * Math.cos(parameter))
  const segments = Math.max(64, Math.ceil((span / (2 * Math.PI)) * 4096))
  const step = span / segments
  const start = Math.min(firstParameter, lastParameter)
  let sum = 0.5 * (integrand(start) + integrand(start + span))
  for (let index = 1; index < segments; index += 1) {
    sum += integrand(start + step * index)
  }
  return sum * step
}

/**
 * 三点弧的走向法向：`cross(through-start, end-through)` 归一化。
 *
 * "绕它逆时针走"的方向——`Geom_OffsetCurve` 沿这个法向给正距离就是离心
 * 方向（半径变大）。校验已经保证三点不共线，`cross` 不会是零向量；极端
 * 病态输入（叉积下溢）退回 +Z，让偏移至少不会崩。
 */
function arcPlaneNormal(start: Vec3, through: Vec3, end: Vec3): Vec3 {
  const first = subtractVec3(through, start)
  const second = subtractVec3(end, through)
  return normalizeVec3(crossVec3(first, second)) ?? [0, 0, 1]
}

/**
 * 样条的特征半径（只给 chord → 分段数换算用）。
 *
 * 用拟合点折线周长 / 2π 当量级：曲线长度总是 >= 折线弦长，圆的弦长又总小于
 * 周长，所以这个值偏小——偏小会让分段数偏多（更细），符合"偏差不超过 chord"
 * 的保守方向。
 */
function splineFeatureRadius(fitPoints: readonly Vec3[], closed: boolean): number {
  let total = 0
  for (let index = 1; index < fitPoints.length; index += 1) {
    const previous = fitPoints[index - 1]
    const current = fitPoints[index]
    if (previous !== undefined && current !== undefined) total += pointDistance(previous, current)
  }
  if (closed) {
    const first = fitPoints[0]
    const last = fitPoints[fitPoints.length - 1]
    if (first !== undefined && last !== undefined) total += pointDistance(last, first)
  }
  return Math.max(total / (2 * Math.PI), 1e-9)
}

/** 边的 B-Rep 精确长度（GProp 线性积分，米）。 */
function linearLengthOf(oc: OcctModule, edge: OcctShape): number {
  const props = new oc.GProp_GProps_1()
  try {
    oc.BRepGProp.LinearProperties(edge, props, false, false)
    const length = props.Mass()
    if (!isFiniteNumber(length) || length < 0) {
      throw solidError(
        'solid-operation-failed',
        `曲线长度不是有限非负数：${String(length)}`,
      )
    }
    return length
  } finally {
    safeDelete(props)
  }
}

/** `finishGeoCurve` 的附加信息（法向必填，长度/椭圆参数按需覆盖）。 */
interface FinishGeoCurveOptions {
  /** 平面法向（偏移用）；样条为 null。 */
  readonly normal: Vec3 | null
  /** 内核对象是否就是 `Geom_BSplineCurve`（见 {@link StoredGeoCurve.bsplineCurve}）。 */
  readonly bspline: boolean
  /** 椭圆半轴；非椭圆为 null（段长度改用参数积分）。 */
  readonly ellipse?: { readonly majorRadius: number; readonly minorRadius: number }
  /** 覆盖 GProp 积分长度（椭圆整圈/段用参数积分）。 */
  readonly lengthOverride?: number
}

/**
 * 把 OCCT 取回的曲线句柄落成可存活的 `StoredGeoCurve`。
 *
 * `valueHandle` 在 finally 里释放；`raw` 由它借出（**不删除**），
 * `Handle_Geom_Curve_2(raw)` 会加一次引用，随后 B-Rep 边再持一份，
 * 所以句柄与边都活着时裸对象不会悬空。
 *
 * 对 `new Geom_TrimmedCurve/Geom_OffsetCurve` 出来的裸对象同样成立：一旦上转成
 * 句柄，生命周期就归 OCCT 引用计数管，**不能**再 `delete()` 裸对象（实测悬空
 * 崩溃）；所以这里只删句柄。
 */
function finishGeoCurve(
  oc: OcctModule,
  valueHandle: OcctCurveHandle,
  kind: GeoCurveKind,
  closed: boolean,
  radius: number,
  options: FinishGeoCurveOptions,
): StoredGeoCurve {
  try {
    if (valueHandle.IsNull()) {
      throw solidError('solid-operation-failed', 'OCCT 返回了空曲线句柄（参数可能退化）')
    }
    const raw = valueHandle.get()
    const firstParameter = raw.FirstParameter()
    const lastParameter = raw.LastParameter()
    if (
      !isFiniteNumber(firstParameter) ||
      !isFiniteNumber(lastParameter) ||
      !(lastParameter > firstParameter)
    ) {
      throw solidError(
        'solid-operation-failed',
        `曲线参数区间非法：[${String(firstParameter)}, ${String(lastParameter)}]`,
      )
    }
    const curve = new oc.Handle_Geom_Curve_2(raw)
    try {
      const maker = new oc.BRepBuilderAPI_MakeEdge_24(curve)
      try {
        const edge = maker.Edge()
        if (edge.IsNull()) {
          safeDelete(edge)
          throw solidError('solid-operation-failed', 'BRepBuilderAPI_MakeEdge 返回了空边')
        }
        try {
          const length = options.lengthOverride ?? linearLengthOf(oc, edge)
          return {
            curve,
            edge,
            kind,
            bsplineCurve: options.bspline,
            firstParameter,
            lastParameter,
            closed,
            radius,
            length,
            normal: options.normal,
            ellipse: options.ellipse ?? null,
          }
        } catch (error) {
          safeDelete(edge)
          throw error
        }
      } finally {
        safeDelete(maker)
      }
    } catch (error) {
      safeDelete(curve)
      throw error
    }
  } finally {
    safeDelete(valueHandle)
  }
}

function makeGeoCurve(oc: OcctModule, spec: GeoCurveSpec): StoredGeoCurve {
  switch (spec.kind) {
    case 'circle': {
      const point = new oc.gp_Pnt_3(spec.center[0], spec.center[1], spec.center[2])
      const normal = new oc.gp_Dir_4(spec.normal[0], spec.normal[1], spec.normal[2])
      try {
        const axis = new oc.gp_Ax2_3(point, normal)
        try {
          const maker = new oc.GC_MakeCircle_2(axis, spec.radius)
          try {
            if (!maker.IsDone()) {
              throw solidError(
                'solid-operation-failed',
                `GC_MakeCircle 失败（r=${spec.radius}，法向可能共线退化）`,
              )
            }
            return finishGeoCurve(oc, maker.Value(), 'circle', true, spec.radius, {
              normal: spec.normal,
              bspline: false,
            })
          } finally {
            safeDelete(maker)
          }
        } finally {
          safeDelete(axis)
        }
      } finally {
        safeDelete(normal)
        safeDelete(point)
      }
    }
    case 'ellipse': {
      const xDirection = curvePlaneXDirection(spec.normal, spec.rotation)
      const point = new oc.gp_Pnt_3(spec.center[0], spec.center[1], spec.center[2])
      const normal = new oc.gp_Dir_4(spec.normal[0], spec.normal[1], spec.normal[2])
      const xAxis = new oc.gp_Dir_4(xDirection[0], xDirection[1], xDirection[2])
      try {
        const axis = new oc.gp_Ax2_2(point, normal, xAxis)
        try {
          const maker = new oc.GC_MakeEllipse_2(
            axis,
            spec.majorRadius,
            spec.minorRadius,
          )
          try {
            if (!maker.IsDone()) {
              throw solidError(
                'solid-operation-failed',
                `GC_MakeEllipse 失败（major=${spec.majorRadius}, minor=${spec.minorRadius}）`,
              )
            }
            return finishGeoCurve(oc, maker.Value(), 'ellipse', true, spec.majorRadius, {
              normal: spec.normal,
              bspline: false,
              ellipse: { majorRadius: spec.majorRadius, minorRadius: spec.minorRadius },
              lengthOverride: ellipseArcLength(
                spec.majorRadius,
                spec.minorRadius,
                0,
                2 * Math.PI,
              ),
            })
          } finally {
            safeDelete(maker)
          }
        } finally {
          safeDelete(axis)
        }
      } finally {
        safeDelete(xAxis)
        safeDelete(normal)
        safeDelete(point)
      }
    }
    case 'arc': {
      const start = new oc.gp_Pnt_3(spec.start[0], spec.start[1], spec.start[2])
      const through = new oc.gp_Pnt_3(spec.through[0], spec.through[1], spec.through[2])
      const end = new oc.gp_Pnt_3(spec.end[0], spec.end[1], spec.end[2])
      try {
        // `GC_MakeArcOfCircle_4` 是三点重载（_1.._3 是 gp_Circ 重载，_5 是 点+切矢）。
        const maker = new oc.GC_MakeArcOfCircle_4(start, through, end)
        try {
          if (!maker.IsDone()) {
            throw solidError(
              'solid-operation-failed',
              'GC_MakeArcOfCircle 失败（三点可能共线或重合）',
            )
          }
          return finishGeoCurve(
            oc,
            maker.Value(),
            'arc',
            false,
            circumradius(spec.start, spec.through, spec.end),
            {
              normal: arcPlaneNormal(spec.start, spec.through, spec.end),
              bspline: false,
            },
          )
        } finally {
          safeDelete(maker)
        }
      } finally {
        safeDelete(end)
        safeDelete(through)
        safeDelete(start)
      }
    }
    case 'spline': {
      // 闭合样条：末尾补一次首点，再 `SetPeriodic()` 转成周期 B 样条。
      // 闭合处的连续性受"首尾重合"约束，是 C0 接缝（不做切向匹配）；
      // `GeomAPI_PointsToBSpline` 本身就是逼近，所以不许诺 C1 闭合。
      const fitCount = spec.fitPoints.length + (spec.closed ? 1 : 0)
      const array = new oc.TColgp_Array1OfPnt_2(1, fitCount)
      try {
        const setPoint = (index: number, point: Vec3): void => {
          const raw = new oc.gp_Pnt_3(point[0], point[1], point[2])
          try {
            array.SetValue(index, raw)
          } finally {
            safeDelete(raw)
          }
        }
        spec.fitPoints.forEach((point, index) => {
          setPoint(index + 1, point)
        })
        if (spec.closed) {
          const first = spec.fitPoints[0]
          if (first === undefined) {
            throw solidError(
              'solid-invalid-parameter',
              '闭合样条至少要有 1 个拟合点',
              'spec.fitPoints',
            )
          }
          setPoint(fitCount, first)
        }
        const maker = new oc.GeomAPI_PointsToBSpline_2(
          array,
          1,
          3,
          oc.GeomAbs_Shape.GeomAbs_C1,
          SPLINE_FIT_TOLERANCE,
        )
        try {
          if (!maker.IsDone()) {
            throw solidError(
              'solid-operation-failed',
              'GeomAPI_PointsToBSpline 失败（拟合点可能重合或共线退化）',
            )
          }
          const handle = maker.Curve()
          try {
            if (handle.IsNull()) {
              throw solidError('solid-operation-failed', '拟合返回了空样条句柄')
            }
            if (spec.closed) {
              // 拟合结果的真实类型是 Geom_BSplineCurve（`Curve()` 的绑定类型就是这么
              // 声明的），所以下转安全；圆/椭圆的裸对象上没有 SetPeriodic。
              const bspline = handle.get() as OcctBSplineCurve
              bspline.SetPeriodic()
            }
          } catch (error) {
            safeDelete(handle)
            throw error
          }
          return finishGeoCurve(
            oc,
            handle,
            'spline',
            spec.closed,
            splineFeatureRadius(spec.fitPoints, spec.closed),
            { normal: null, bspline: true },
          )
        } finally {
          safeDelete(maker)
        }
      } finally {
        safeDelete(array)
      }
    }
  }
}

/* ─────────────── 真 NURBS 控制点曲线（阶段 B） ─────────────── */

/**
 * 控制点曲线的特征半径（只给 chord → 分段数换算用）。
 *
 * 与 `splineFeatureRadius` 同口径：控制多边形周长 / 2π。控制多边形总是比曲线
 * 长，所以这个半径偏大、按它换算出的分段数偏少——但 NURBS 的 chord 控制本来
 * 就是保守近似，精确的偏差要由 `BRepAdaptor_Curve` 采样决定，这里只保证量级
 * 正确（不会因为半径太小把 4096 段的上限打满）。
 */
function controlPolygonFeatureRadius(poles: readonly Vec3[], closed: boolean): number {
  let total = 0
  for (let index = 1; index < poles.length; index += 1) {
    const previous = poles[index - 1]
    const current = poles[index]
    if (previous !== undefined && current !== undefined) total += pointDistance(previous, current)
  }
  if (closed) {
    const first = poles[0]
    const last = poles[poles.length - 1]
    if (first !== undefined && last !== undefined) total += pointDistance(last, first)
  }
  return Math.max(total / (2 * Math.PI), 1e-9)
}

/** 用 Vec3 列表填 `TColgp_Array1OfPnt`（1 基；调用方负责 delete）。 */
function makePoleArray(oc: OcctModule, poles: readonly Vec3[]): OcctPntArray {
  const array = new oc.TColgp_Array1OfPnt_2(1, poles.length)
  try {
    for (let index = 0; index < poles.length; index += 1) {
      const point = poles[index]
      if (point === undefined) continue
      const raw = new oc.gp_Pnt_3(point[0], point[1], point[2])
      try {
        array.SetValue(index + 1, raw)
      } finally {
        safeDelete(raw)
      }
    }
    return array
  } catch (error) {
    safeDelete(array)
    throw error
  }
}

/** 用有限数列表填 `TColStd_Array1OfReal`（1 基；调用方负责 delete）。 */
function makeRealArray(oc: OcctModule, values: readonly number[]): OcctRealArray {
  const array = new oc.TColStd_Array1OfReal_2(1, values.length)
  try {
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index]
      if (value === undefined) continue
      array.SetValue(index + 1, value)
    }
    return array
  } catch (error) {
    safeDelete(array)
    throw error
  }
}

/** 用整数列表填 `TColStd_Array1OfInteger`（1 基；调用方负责 delete）。 */
function makeIntegerArray(oc: OcctModule, values: readonly number[]): OcctIntegerArray {
  const array = new oc.TColStd_Array1OfInteger_2(1, values.length)
  try {
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index]
      if (value === undefined) continue
      array.SetValue(index + 1, value)
    }
    return array
  } catch (error) {
    safeDelete(array)
    throw error
  }
}

/** 构造 NURBS 曲线所需的原始数据（控制点数组的另一种说法）。 */
interface BsplineCurveData {
  readonly degree: number
  readonly poles: readonly Vec3[]
  readonly weights: readonly number[] | null
  readonly knots: readonly number[]
  readonly multiplicities: readonly number[]
  readonly periodic: boolean
}

/**
 * 用控制点数据构造一条新的 `Geom_BSplineCurve`（裸对象，尚未上句柄/建边）。
 *
 * 数组全部是本次调用新建的副本：OCCT 构造器会复制它们（`CheckCurveData` 之后
 * `ChangeArray1() = ...`），所以 `finally` 里可以安全释放。**不在任何共享
 * curve 上原地修改**——这是 setPoles/setWeights "失败不改旧曲线" 的前提。
 */
function buildBsplineCurve(oc: OcctModule, data: BsplineCurveData): OcctBSplineCurve {
  const poles = makePoleArray(oc, data.poles)
  const knots = makeRealArray(oc, data.knots)
  const multiplicities = makeIntegerArray(oc, data.multiplicities)
  let weights: OcctRealArray | null = null
  try {
    if (data.weights === null) {
      return new oc.Geom_BSplineCurve_1(
        poles,
        knots,
        multiplicities,
        data.degree,
        data.periodic,
      )
    }
    weights = makeRealArray(oc, data.weights)
    // 第 7 参 CheckRational=true：全等权重会被 OCCT 判成非有理（数学定义），
    // 契约的 `readGeoCurveControlPoints` 也按 `IsRational()` 如实报 null。
    return new oc.Geom_BSplineCurve_2(
      poles,
      weights,
      knots,
      multiplicities,
      data.degree,
      data.periodic,
      true,
    )
  } finally {
    safeDelete(weights)
    safeDelete(multiplicities)
    safeDelete(knots)
    safeDelete(poles)
  }
}

/** 新建一条 `nurbs` 曲线（已上句柄 + 建边 + 算长度），尚未注册。 */
function makeNurbsCurve(oc: OcctModule, spec: GeoNurbsCurveSpec): StoredGeoCurve {
  const raw = buildBsplineCurve(oc, {
    degree: spec.degree,
    poles: spec.poles,
    weights: spec.weights ?? null,
    knots: spec.knots,
    multiplicities: spec.multiplicities,
    periodic: spec.periodic,
  })
  const handle = new oc.Handle_Geom_Curve_2(raw)
  return finishGeoCurve(
    oc,
    handle,
    'nurbs',
    spec.periodic,
    controlPolygonFeatureRadius(spec.poles, spec.periodic),
    { normal: null, bspline: true },
  )
}

/**
 * 读一条 BSpline 曲线的真实控制点数据。
 *
 * 四个数组都用 `_1` 输出参数重载读，原因见 `solid-loader.ts` 里
 * {@link OcctBSplineCurve} 的注释：`Weights_2()` 是内部权值数组的引用包装，
 * `delete()` 会把曲线一起弄坏（实测长度从 π/2 掉到 ~0）。
 *
 * 读操作只读不写：`entry.curve.get()` 借出的裸对象在句柄存活期间有效，
 * 这里不 delete 它，也不在任何数组上做原地修改。
 */
function readBsplineControlPoints(
  oc: OcctModule,
  entry: StoredGeoCurve,
): GeoCurveControlPoints {
  // kind 为 spline/nurbs 且 bsplineCurve 为 true，运行时对象就是
  // Geom_BSplineCurve；下转安全（trim/offset 的结果已由 bsplineCurve 排除）。
  return readRawBsplineControlPoints(oc, entry.curve.get() as OcctBSplineCurve)
}

/**
 * 从任意 `Geom_BSplineCurve` 裸对象读控制点（表项曲线与节点编辑的临时副本共用）。
 *
 * 只读不写：四个 `_1` 重载把数据复制到调用方数组，裸对象在调用方管理生命周期
 * 期间保持有效；这里不 delete 它，也不在任何数组上做原地修改。
 */
function readRawBsplineControlPoints(
  oc: OcctModule,
  bspline: OcctBSplineCurve,
): GeoCurveControlPoints {
  const degree = bspline.Degree()
  const rational = bspline.IsRational()
  const periodic = bspline.IsPeriodic()
  const nbPoles = bspline.NbPoles()
  const nbKnots = bspline.NbKnots()
  if (
    !Number.isInteger(degree) ||
    !Number.isInteger(nbPoles) ||
    !Number.isInteger(nbKnots) ||
    nbPoles <= 0 ||
    nbKnots < 2
  ) {
    throw solidError(
      'solid-operation-failed',
      `BSpline 数据非法：degree=${String(degree)}, NbPoles=${String(nbPoles)}, NbKnots=${String(nbKnots)}`,
    )
  }

  const poleArray = new oc.TColgp_Array1OfPnt_2(1, nbPoles)
  const knotArray = new oc.TColStd_Array1OfReal_2(1, nbKnots)
  const multiplicityArray = new oc.TColStd_Array1OfInteger_2(1, nbKnots)
  let weightArray: OcctRealArray | null = null
  try {
    bspline.Poles_1(poleArray)
    bspline.Knots_1(knotArray)
    bspline.Multiplicities_1(multiplicityArray)
    const poles: Vec3[] = []
    for (let index = 1; index <= nbPoles; index += 1) {
      const point = poleArray.Value(index)
      try {
        const values: Vec3 = [point.X(), point.Y(), point.Z()]
        if (!values.every(isFiniteNumber)) {
          throw solidError('solid-operation-failed', `第 ${index} 个控制点不是有限数`)
        }
        poles.push(values)
      } finally {
        safeDelete(point)
      }
    }
    const knots: number[] = []
    for (let index = 1; index <= nbKnots; index += 1) knots.push(knotArray.Value(index))
    const multiplicities: number[] = []
    for (let index = 1; index <= nbKnots; index += 1) {
      multiplicities.push(multiplicityArray.Value(index))
    }
    let weights: number[] | null = null
    if (rational) {
      weightArray = new oc.TColStd_Array1OfReal_2(1, nbPoles)
      bspline.Weights_1(weightArray)
      weights = []
      for (let index = 1; index <= nbPoles; index += 1) {
        weights.push(weightArray.Value(index))
      }
    }
    return { degree, rational, periodic, poles, weights, knots, multiplicities }
  } finally {
    safeDelete(weightArray)
    safeDelete(multiplicityArray)
    safeDelete(knotArray)
    safeDelete(poleArray)
  }
}

/**
 * 用新数据重建一条曲线并**替换表项**（同一 curveId）。
 *
 * 顺序是契约要求的"失败不改 Map"：构造新 curve → 建边 → 算长度/包围盒 →
 * 堆预算检查，全部成功后才 `set` 覆盖并释放旧 curve/edge。任何一步抛错时
 * 新对象就地释放，旧表项原样保留。
 *
 * `lengthOverride` 只给"几何不变、只换表示"的编辑（节点插入/删除）用：同一条
 * 曲线的弧长是几何属性，不随节点分段变化；但 `BRepGProp` 对 sqrt(多项式) 的
 * 数值积分**按分段做**，插入/删除节点后实测会有 3e-4 量级的跳变（几何采样
 * 差 <1e-15）。节点编辑传编辑前的精确长度，避免把积分误差误报成曲线变长/变短。
 */
function replaceStoredCurve(
  oc: OcctModule,
  curveId: string,
  entry: StoredGeoCurve,
  data: GeoCurveControlPoints,
  lengthOverride?: number,
): GeoCurveInfo {
  const raw = buildBsplineCurve(oc, {
    degree: data.degree,
    poles: data.poles,
    weights: data.weights,
    knots: data.knots,
    multiplicities: data.multiplicities,
    periodic: data.periodic,
  })
  const handle = new oc.Handle_Geom_Curve_2(raw)
  const replacement = finishGeoCurve(
    oc,
    handle,
    entry.kind,
    entry.closed,
    controlPolygonFeatureRadius(data.poles, entry.closed),
    {
      normal: entry.normal,
      bspline: true,
      ...(lengthOverride === undefined ? {} : { lengthOverride }),
    },
  )
  let bounds: SolidBBox
  try {
    bounds = curveBoundsOf(oc, replacement.edge)
    guardHeap()
  } catch (error) {
    disposeStoredCurve(replacement)
    throw error
  }
  geoCurves.set(curveId, replacement)
  disposeStoredCurve(entry)
  return { curveId, kind: replacement.kind, length: replacement.length, bounds }
}

function opGeoCurveNurbsCreate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const parsed = parseGeoNurbsCurveSpec(record.spec)
  if (!parsed.ok) throw parsed.error
  const entry = makeNurbsCurve(oc, parsed.spec)
  const curveId = registerGeoCurve(entry)
  try {
    const info: GeoCurveInfo = {
      curveId,
      kind: entry.kind,
      length: entry.length,
      bounds: curveBoundsOf(oc, entry.edge),
    }
    return info
  } catch (error) {
    geoCurves.delete(curveId)
    disposeStoredCurve(entry)
    throw error
  }
}

function opGeoCurveControlPoints(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const curveId = requireString(record, 'curveId')
  const entry = geoCurveEntry(curveId)
  // 圆/弧/椭圆是解析曲线；split/trim/offset 的结果不是 BSpline 对象。
  // 契约允许 null，不猜一个隐式转换。
  if (!entry.bsplineCurve) return null
  return readBsplineControlPoints(oc, entry)
}

function requireEditableCurve(entry: StoredGeoCurve): void {
  if (entry.bsplineCurve) return
  throw solidError(
    'solid-operation-failed',
    '只有 spline / nurbs 曲线支持控制点编辑：圆/弧/椭圆是解析曲线，' +
      'split/trim/offset 的结果只是源曲线的参数区间/偏移，没有自己的控制点数组。',
    'curveId',
  )
}

function opGeoCurveSetPoles(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const curveId = requireString(record, 'curveId')
  const entry = geoCurveEntry(curveId)
  requireEditableCurve(entry)
  const parsed = parseGeoCurvePoleEdits(record.edits)
  if (!parsed.ok) throw parsed.error
  const data = readBsplineControlPoints(oc, entry)
  const poles: Vec3[] = [...data.poles]
  for (let index = 0; index < parsed.value.length; index += 1) {
    const edit = parsed.value[index]
    if (edit === undefined) continue
    if (edit.index >= poles.length) {
      throw solidError(
        'solid-invalid-parameter',
        `edits[${index}].index=${edit.index} 越界（曲线共 ${poles.length} 个极点，下标 0..${poles.length - 1}）`,
        `edits[${index}].index`,
      )
    }
    poles[edit.index] = edit.point
  }
  return replaceStoredCurve(oc, curveId, entry, { ...data, poles })
}

function opGeoCurveSetWeights(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const curveId = requireString(record, 'curveId')
  const entry = geoCurveEntry(curveId)
  requireEditableCurve(entry)
  const parsed = parseGeoCurveWeightEdits(record.edits)
  if (!parsed.ok) throw parsed.error
  const data = readBsplineControlPoints(oc, entry)
  if (!data.rational || data.weights === null) {
    throw solidError(
      'solid-invalid-parameter',
      '曲线不是有理曲线（IsRational()=false），没有可编辑的权值；' +
        '要改形状请用 setGeoCurvePoles，或用带 weights 的 createGeoNurbsCurve 重建。',
      'curveId',
    )
  }
  const weights: number[] = [...data.weights]
  for (let index = 0; index < parsed.value.length; index += 1) {
    const edit = parsed.value[index]
    if (edit === undefined) continue
    if (edit.index >= weights.length) {
      throw solidError(
        'solid-invalid-parameter',
        `edits[${index}].index=${edit.index} 越界（曲线共 ${weights.length} 个权值，下标 0..${weights.length - 1}）`,
        `edits[${index}].index`,
      )
    }
    weights[edit.index] = edit.weight
  }
  return replaceStoredCurve(oc, curveId, entry, { ...data, weights })
}

/* ─────────────── 节点插入/删除（P218） ─────────────── */

/**
 * 节点编辑只对真正拥有节点向量的 BSpline 开放。
 *
 * 与 `requireEditableCurve`（控制点编辑，422）分开：新契约把"曲线种类不支持"
 * 归为参数错误（400），field 指向 curveId，调用方据此提示"换一条样条/NURBS"，
 * 而不是误以为内核执行失败。
 */
function requireKnotEditableCurve(entry: StoredGeoCurve): void {
  if (entry.bsplineCurve) return
  throw solidError(
    'solid-invalid-parameter',
    '节点编辑只支持 spline / nurbs 曲线：圆/弧/椭圆是解析二次曲线，' +
      'split/trim/offset 的段只是源曲线的参数区间/偏移，都没有自己的节点向量。',
    'curveId',
  )
}

/** 找与 `u` 相差不超过节点编辑容差的节点下标（0 基）；没有返回 -1。 */
function knotIndexNear(knots: readonly number[], u: number): number {
  for (let index = 0; index < knots.length; index += 1) {
    const knot = knots[index]
    if (knot !== undefined && Math.abs(knot - u) <= CURVE_KNOT_TOLERANCE) return index
  }
  return -1
}

/**
 * 在控制点数据的一份**临时副本**上做节点编辑并读回结果。
 *
 * 副本先上 `Handle_Geom_Curve`（与 `makeNurbsCurve` 同一所有权模型：句柄释放
 * 裸对象，不能直接 delete 裸对象），编辑/读取完成后在 finally 释放。表里的
 * 曲线从头到尾没被碰过——失败时 Map 原样保留，这是契约"失败不改旧曲线"的
 * 实现基础。
 */
function editBsplineCopy(
  oc: OcctModule,
  data: GeoCurveControlPoints,
  edit: (copy: OcctBSplineCurve) => void,
): GeoCurveControlPoints {
  const raw = buildBsplineCurve(oc, {
    degree: data.degree,
    poles: data.poles,
    weights: data.weights,
    knots: data.knots,
    multiplicities: data.multiplicities,
    periodic: data.periodic,
  })
  const handle = new oc.Handle_Geom_Curve_2(raw)
  try {
    const copy = handle.get() as OcctBSplineCurve
    edit(copy)
    return readRawBsplineControlPoints(oc, copy)
  } finally {
    safeDelete(handle)
  }
}

/**
 * 用节点编辑后的数据替换表项，返回"存储曲线的控制点 + info"。
 *
 * 控制点从替换后的表项重新读，而不是直接回传编辑前的临时数据：两者理论上
 * 一致，但重建走了一次 OCCT 构造/读取，读存储值能保证响应与调用方随后
 * `readGeoCurveControlPoints` 拿到的永远相同（包括浮点最后一位）。
 */
function replaceKnotEditedCurve(
  oc: OcctModule,
  curveId: string,
  entry: StoredGeoCurve,
  edited: GeoCurveControlPoints,
): GeoCurveKnotEditResult {
  // 节点编辑不改变曲线几何（RemoveKnot 也只在容差内保形时才成功），所以弧长
  // 直接沿用编辑前的精确值；理由见 `replaceStoredCurve` 的 lengthOverride。
  const info = replaceStoredCurve(oc, curveId, entry, edited, entry.length)
  const stored = geoCurveEntry(curveId)
  return { ...readBsplineControlPoints(oc, stored), info }
}

/** 编辑后结构必须仍然同族（degree/周期/有理标志不能被节点编辑改变）。 */
function requireSameBsplineFamily(
  before: GeoCurveControlPoints,
  after: GeoCurveControlPoints,
  operation: string,
): void {
  if (
    after.degree !== before.degree ||
    after.periodic !== before.periodic ||
    after.rational !== before.rational
  ) {
    throw solidError(
      'solid-operation-failed',
      `${operation} 改变了曲线结构（degree ${before.degree}->${after.degree}，` +
        `periodic ${before.periodic}->${after.periodic}，` +
        `rational ${before.rational}->${after.rational}）`,
    )
  }
}

function opGeoCurveInsertKnot(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const curveId = requireString(record, 'curveId')
  const entry = geoCurveEntry(curveId)
  requireKnotEditableCurve(entry)
  const parsed = parseGeoCurveKnotInsert(record.u, record.times)
  if (!parsed.ok) throw parsed.error
  const { u, times } = parsed.value
  const data = readBsplineControlPoints(oc, entry)
  const firstKnot = data.knots[0]
  const lastKnot = data.knots[data.knots.length - 1]
  if (firstKnot === undefined || lastKnot === undefined) {
    throw solidError('solid-operation-failed', 'BSpline 曲线没有节点数组')
  }
  // 契约口径：u 必须严格落在 (knots[0], knots[last]) 内，且不能是端点。
  if (!(u > firstKnot && u < lastKnot)) {
    throw solidError(
      'solid-invalid-parameter',
      `u=${u} 必须严格落在节点区间 (${firstKnot}, ${lastKnot}) 内（不能是端点）`,
      'u',
    )
  }
  // 非 clamped 曲线在 knots[0]/knots[last] 附近还有辅助节点，真正的参数区间是
  // [FirstParameter, LastParameter]；落在辅助区间的 u 交给 OCCT 会抛裸异常。
  if (!(u > entry.firstParameter && u < entry.lastParameter)) {
    throw solidError(
      'solid-invalid-parameter',
      `u=${u} 必须严格落在曲线参数区间 (${entry.firstParameter}, ${entry.lastParameter}) 内`,
      'u',
    )
  }
  if (times > data.degree) {
    throw solidError(
      'solid-invalid-parameter',
      `times=${times} 超过曲线次数 degree=${data.degree}（一次最多插入 degree 重）`,
      'times',
    )
  }
  const existing = knotIndexNear(data.knots, u)
  if (existing === 0 || existing === data.knots.length - 1) {
    throw solidError(
      'solid-invalid-parameter',
      `u=${u} 与${existing === 0 ? '首' : '尾'}节点相差不到 ${CURVE_KNOT_TOLERANCE}：` +
        '节点编辑不接受端点（OCCT 会把它当成端点重数处理）。',
      'u',
    )
  }
  if (existing > 0) {
    const multiplicity = data.multiplicities[existing]
    if (multiplicity !== undefined && multiplicity + times > data.degree) {
      throw solidError(
        'solid-invalid-parameter',
        `u=${u} 是已有节点（重数 ${multiplicity}），再插入 ${times} 次后重数会变成 ` +
          `${multiplicity + times}，超过 degree=${data.degree}；请减小 times。`,
        'times',
      )
    }
  }
  const edited = editBsplineCopy(oc, data, (copy) => {
    copy.InsertKnot(u, times, CURVE_KNOT_TOLERANCE, true)
  })
  requireSameBsplineFamily(data, edited, 'InsertKnot')
  const expectedKnots = existing >= 0 ? data.knots.length : data.knots.length + 1
  if (edited.poles.length !== data.poles.length + times || edited.knots.length !== expectedKnots) {
    throw solidError(
      'solid-operation-failed',
      `InsertKnot 未按预期改变结构（极点 ${data.poles.length}->${edited.poles.length}，` +
        `节点 ${data.knots.length}->${edited.knots.length}，times=${times}）`,
    )
  }
  return replaceKnotEditedCurve(oc, curveId, entry, edited)
}

function opGeoCurveRemoveKnot(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const curveId = requireString(record, 'curveId')
  const entry = geoCurveEntry(curveId)
  requireKnotEditableCurve(entry)
  const parsed = parseGeoCurveKnotRemoval(record.index, record.times)
  if (!parsed.ok) throw parsed.error
  const { index, times } = parsed.value
  const data = readBsplineControlPoints(oc, entry)
  const nbKnots = data.knots.length
  if (index > nbKnots) {
    throw solidError(
      'solid-invalid-parameter',
      `index=${index} 越界（曲线共 ${nbKnots} 个 distinct 节点，index 1..${nbKnots}）`,
      'index',
    )
  }
  const bspline = entry.curve.get() as OcctBSplineCurve
  const firstUnique = bspline.FirstUKnotIndex()
  const lastUnique = bspline.LastUKnotIndex()
  if (index <= firstUnique || index >= lastUnique) {
    const endpoint = index === 1 || index === nbKnots
    throw solidError(
      'solid-invalid-parameter',
      endpoint
        ? `index=${index} 是${index === 1 ? '首' : '尾'}节点，不能删除（端点是曲线边界，不是内部节点）`
        : `index=${index} 不是参数区间内部的节点（可删除范围 ${firstUnique + 1}..${lastUnique - 1}；` +
            '非 clamped 曲线两端的辅助节点也不能删）',
      'index',
    )
  }
  if (times > data.degree) {
    throw solidError(
      'solid-invalid-parameter',
      `times=${times} 超过曲线次数 degree=${data.degree}（一次最多减 degree 重）`,
      'times',
    )
  }
  const multiplicity = data.multiplicities[index - 1]
  if (multiplicity === undefined) {
    throw solidError('solid-operation-failed', `读不到第 ${index} 个节点的重数`)
  }
  if (times > multiplicity) {
    throw solidError(
      'solid-invalid-parameter',
      `第 ${index} 个节点的重数是 ${multiplicity}，times=${times} 超过它；` +
        `要整个删除该节点请用 times=${multiplicity}。`,
      'times',
    )
  }
  // OCCT 的 RemoveKnot 第三参不是"删几次"，而是"删除后保留的重数"：重数减 1
  // 要传 mults[index]-1，传原重数会直接 return true 但不改曲线（spike 实测）。
  const newMultiplicity = multiplicity - times
  const edited = editBsplineCopy(oc, data, (copy) => {
    if (!copy.RemoveKnot(index, newMultiplicity, CURVE_KNOT_TOLERANCE)) {
      throw solidError(
        'solid-operation-failed',
        `不能在不改变曲线的前提下删除第 ${index} 个节点的 ${times} 重（原重数 ${multiplicity}）：` +
          '该节点对曲线形状有贡献；只有由节点插入产生的节点才能无损删除。',
        'index',
      )
    }
  })
  requireSameBsplineFamily(data, edited, 'RemoveKnot')
  const expectedKnots = data.knots.length - (newMultiplicity === 0 ? 1 : 0)
  if (data.poles.length - edited.poles.length !== times || edited.knots.length !== expectedKnots) {
    throw solidError(
      'solid-operation-failed',
      `RemoveKnot 未按预期改变结构（极点 ${data.poles.length}->${edited.poles.length}，` +
        `节点 ${data.knots.length}->${edited.knots.length}，times=${times}，` +
        `新重数 ${newMultiplicity}）`,
    )
  }
  return replaceKnotEditedCurve(oc, curveId, entry, edited)
}

/**
 * 解析采样参数并换算分段数。
 *
 * - 缺省：圆/椭圆/样条 64、弧 32；
 * - `segments` 显式给定且优先；
 * - 只给 `chord` 时按矢高换算：圆 `r(1-cos(π/n))`、弧 `r(1-cos(sweep/2n))`。
 *   这是**保守近似**（椭圆用长半轴、样条用拟合点折线周长/2π 当特征半径），
 *   保证折线偏差不超过 chord。
 */
function resolveCurveTessellation(
  options: GeoCurveTessellationOptions | undefined,
  kind: GeoCurveKind,
  radius: number,
  firstParameter: number,
  lastParameter: number,
): number {
  const minimum = MIN_CURVE_SEGMENTS[kind]
  if (options === undefined) return DEFAULT_CURVE_SEGMENTS[kind]
  if (options.segments !== undefined) {
    const segments = options.segments
    if (
      !Number.isInteger(segments) ||
      segments < minimum ||
      segments > MAX_CURVE_SEGMENTS
    ) {
      throw solidError(
        'solid-invalid-parameter',
        `options.segments 必须是 ${minimum}..${MAX_CURVE_SEGMENTS} 的整数（当前 ${String(segments)}）`,
        'options.segments',
      )
    }
    return segments
  }
  const chord = options.chord
  if (chord === undefined) return DEFAULT_CURVE_SEGMENTS[kind]
  if (!isFiniteNumber(chord) || chord <= 0) {
    throw solidError(
      'solid-invalid-parameter',
      'options.chord 必须是有限正数（米）',
      'options.chord',
    )
  }
  const cosine = Math.min(1, Math.max(-1, 1 - chord / radius))
  const halfAngle = Math.acos(cosine)
  const sweep = Math.abs(lastParameter - firstParameter)
  const required =
    kind === 'arc'
      ? sweep / (2 * Math.max(halfAngle, 1e-12))
      : Math.PI / Math.max(halfAngle, 1e-12)
  const rounded = Math.ceil(required)
  return Math.min(MAX_CURVE_SEGMENTS, Math.max(minimum, rounded))
}

/**
 * 曲线采样。
 *
 * 参数 `u` 在 `[FirstParameter, LastParameter]` 上均匀取值，点由
 * `BRepAdaptor_Curve.Value(u)` 给出——对圆/弧就是均匀角度，对椭圆是偏近点角。
 * 闭合曲线取 `segments` 个点（不含重复首点），开放曲线取 `segments + 1`
 * 个点（含首尾）。
 */
function tessellateGeoCurve(
  oc: OcctModule,
  entry: StoredGeoCurve,
  options: GeoCurveTessellationOptions | undefined,
): GeoCurveTessellation {
  const segments = resolveCurveTessellation(
    options,
    entry.kind,
    entry.radius,
    entry.firstParameter,
    entry.lastParameter,
  )
  const adaptor = new oc.BRepAdaptor_Curve_2(entry.edge)
  try {
    const first = adaptor.FirstParameter()
    const last = adaptor.LastParameter()
    if (!isFiniteNumber(first) || !isFiniteNumber(last) || !(last > first)) {
      throw solidError(
        'solid-operation-failed',
        `采样时曲线参数区间非法：[${String(first)}, ${String(last)}]`,
      )
    }
    const count = entry.closed ? segments : segments + 1
    const points: Vec3[] = []
    for (let index = 0; index < count; index += 1) {
      const parameter = first + ((last - first) * index) / segments
      const point = adaptor.Value(parameter)
      try {
        points.push([point.X(), point.Y(), point.Z()])
      } finally {
        safeDelete(point)
      }
    }
    return { points, closed: entry.closed, length: entry.length }
  } finally {
    safeDelete(adaptor)
  }
}

function pointDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/**
 * 点到曲线的最近点投影。
 *
 * 两个 OCCT 语义坑：
 *
 *  1. `GeomAPI_ProjectPointOnCurve` 求的是**距离函数的驻点**，当最小值落在
 *     开区间端点（例如点位于圆弧下方，最近点只能是弧端点）时，它可能只返回
 *     区间内部的驻点（甚至是极大值点）。所以这里额外比较两个端点，取真正
 *     最近的一个。
 *  2. 圆上点、轴线上点这类"最近点不唯一"或"驻点退化"的输入，OCCT 可能返回
 *     `NbPoints() = 0`；契约允许 `null`，但端点比较能给出一个确定的最近点，
 *     更符合调用方预期。
 *
 * `parameter` 按 `[FirstParameter, LastParameter]` 线性归一化到 `[0,1]`。
 */
function projectPointToGeoCurve(
  oc: OcctModule,
  entry: StoredGeoCurve,
  target: Vec3,
): GeoCurveProjection | null {
  // 端点候选：距离函数在闭区间上的最小值一定在"驻点 ∪ 端点"里。
  const adaptor = new oc.BRepAdaptor_Curve_2(entry.edge)
  let startPoint: Vec3
  let endPoint: Vec3
  try {
    const start = adaptor.Value(entry.firstParameter)
    const end = adaptor.Value(entry.lastParameter)
    try {
      startPoint = [start.X(), start.Y(), start.Z()]
      endPoint = [end.X(), end.Y(), end.Z()]
    } finally {
      safeDelete(end)
      safeDelete(start)
    }
  } finally {
    safeDelete(adaptor)
  }
  const startDistance = pointDistance(target, startPoint)
  const endDistance = pointDistance(target, endPoint)
  let best: GeoCurveProjection =
    startDistance <= endDistance
      ? { point: startPoint, distance: startDistance, parameter: 0 }
      : { point: endPoint, distance: endDistance, parameter: 1 }

  const point = new oc.gp_Pnt_3(target[0], target[1], target[2])
  try {
    const projector = new oc.GeomAPI_ProjectPointOnCurve_3(
      point,
      entry.curve,
      entry.firstParameter,
      entry.lastParameter,
    )
    try {
      const count = projector.NbPoints()
      if (!isFiniteNumber(count) || count <= 0) return best
      const nearest = projector.NearestPoint()
      try {
        const distance = projector.LowerDistance()
        const rawParameter = projector.LowerDistanceParameter()
        if (isFiniteNumber(distance) && isFiniteNumber(rawParameter)) {
          const span = entry.lastParameter - entry.firstParameter
          const normalized = span > 0 ? (rawParameter - entry.firstParameter) / span : 0
          // 只有严格更近才替换：同距时保留端点能让参数落在 0/1，口径更直观。
          if (distance < best.distance - 1e-12) {
            best = {
              point: [nearest.X(), nearest.Y(), nearest.Z()],
              distance,
              parameter: Math.min(1, Math.max(0, normalized)),
            }
          }
        }
      } finally {
        safeDelete(nearest)
      }
      return best
    } finally {
      safeDelete(projector)
    }
  } finally {
    safeDelete(point)
  }
}

function disposeStoredCurve(entry: StoredGeoCurve): void {
  safeDelete(entry.curve)
  safeDelete(entry.edge)
}

function registerGeoCurve(entry: StoredGeoCurve): string {
  if (geoCurves.size >= maxBodies) {
    disposeStoredCurve(entry)
    throw solidError(
      'solid-memory-limit',
      `curve 数已达上限 ${maxBodies}；请 disposeGeoCurve 不再需要的对象。`,
    )
  }
  try {
    guardHeap()
  } catch (error) {
    disposeStoredCurve(entry)
    throw error
  }
  curveSequence += 1
  const curveId = `curve-${curveSequence}`
  geoCurves.set(curveId, entry)
  return curveId
}

function geoCurveEntry(curveId: string): StoredGeoCurve {
  const entry = geoCurves.get(curveId)
  if (entry === undefined) {
    throw solidError(
      'solid-body-not-found',
      `曲线不存在或已 dispose：${curveId}`,
      'curveId',
    )
  }
  return entry
}

function opGeoCurveCreate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const parsed = parseGeoCurveSpec(record.spec)
  if (!parsed.ok) throw parsed.error
  const entry = makeGeoCurve(oc, parsed.spec)
  const curveId = registerGeoCurve(entry)
  try {
    const info: GeoCurveInfo = {
      curveId,
      kind: entry.kind,
      length: entry.length,
      bounds: curveBoundsOf(oc, entry.edge),
    }
    return info
  } catch (error) {
    geoCurves.delete(curveId)
    disposeStoredCurve(entry)
    throw error
  }
}

function opGeoCurveTessellate(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const curveId = requireString(record, 'curveId')
  const entry = geoCurveEntry(curveId)
  const options =
    record.options === undefined
      ? undefined
      : (requireRecord(record.options, 'options') as GeoCurveTessellationOptions)
  return tessellateGeoCurve(oc, entry, options)
}

function opGeoCurveProject(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const curveId = requireString(record, 'curveId')
  const entry = geoCurveEntry(curveId)
  const point = asVec3(record.point, 'point')
  return projectPointToGeoCurve(oc, entry, point)
}

function opGeoCurveDispose(payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const curveId = requireString(record, 'curveId')
  const entry = geoCurves.get(curveId)
  if (entry === undefined) return { disposed: false }
  geoCurves.delete(curveId)
  disposeStoredCurve(entry)
  return { disposed: true }
}

/* ─────────────── 曲线编辑（M2b）：求交 / 分割 / 修剪 / 偏移 ─────────────── */

/** 段在源曲线上的归一化参数区间。 */
interface CurveSlice {
  readonly start: number
  readonly end: number
}

/**
 * 在源曲线上按归一化参数取一段，返回**尚未注册**的曲线。
 *
 * `Geom_TrimmedCurve` 的 `U1/U2` 是源曲线参数空间里的值（对"修剪一条已修剪
 * 的曲线"也是同一口径），`Sense=true` 保持与源曲线同向。裸对象不 delete
 * （见 loader 的绑定注释），只交句柄；段长度椭圆走参数积分、其余用 GProp。
 */
function makeCurveSlice(oc: OcctModule, entry: StoredGeoCurve, slice: CurveSlice): StoredGeoCurve {
  const span = entry.lastParameter - entry.firstParameter
  const u1 = entry.firstParameter + span * slice.start
  const u2 = entry.firstParameter + span * slice.end
  const trimmed = new oc.Geom_TrimmedCurve(entry.curve, u1, u2, true, true)
  const handle = new oc.Handle_Geom_Curve_2(trimmed)
  const ellipse = entry.ellipse
  if (ellipse === null) {
    return finishGeoCurve(oc, handle, entry.kind, false, entry.radius, {
      normal: entry.normal,
      bspline: false,
    })
  }
  return finishGeoCurve(oc, handle, entry.kind, false, entry.radius, {
    normal: entry.normal,
    bspline: false,
    ellipse,
    lengthOverride: ellipseArcLength(ellipse.majorRadius, ellipse.minorRadius, u1, u2),
  })
}

/** 取一段并注册成新 curveId（源曲线不动）。 */
function registerCurveSlice(
  oc: OcctModule,
  entry: StoredGeoCurve,
  slice: CurveSlice,
): GeoCurveSegment {
  const piece = makeCurveSlice(oc, entry, slice)
  // 包围盒在建边之后、注册之前算：算失败时 piece 还没进表，直接释放即可，
  // 不会留下"注册了但没结果"的半成品 id。
  let bounds: SolidBBox
  try {
    bounds = curveBoundsOf(oc, piece.edge)
  } catch (error) {
    disposeStoredCurve(piece)
    throw error
  }
  const curveId = registerGeoCurve(piece)
  return {
    curveId,
    kind: piece.kind,
    length: piece.length,
    bounds,
    parameterRange: [slice.start, slice.end],
  }
}

/**
 * 按内部分割点切段。
 *
 * 任何一段失败（OCCT 异常 / 曲线数上限 / 堆超限）都要把已经注册的段撤掉：
 * 只切出一半的曲线集合比整体失败更难排查，调用方也没法用。
 */
function splitGeoCurve(
  oc: OcctModule,
  entry: StoredGeoCurve,
  parameters: readonly number[],
): GeoCurveSegment[] {
  const boundaries: readonly number[] = [0, ...parameters, 1]
  const segments: GeoCurveSegment[] = []
  try {
    for (let index = 1; index < boundaries.length; index += 1) {
      const start = boundaries[index - 1]
      const end = boundaries[index]
      if (start === undefined || end === undefined) continue
      segments.push(registerCurveSlice(oc, entry, { start, end }))
    }
    return segments
  } catch (error) {
    for (const segment of segments) {
      const registered = geoCurves.get(segment.curveId)
      if (registered === undefined) continue
      geoCurves.delete(segment.curveId)
      disposeStoredCurve(registered)
    }
    throw error
  }
}

/**
 * 定数/定距等分（P298）：OCCT `GCPnts_UniformAbscissa` 按**弧长**均分。
 *
 * 两个容易搞错的点：
 *  1. 绑定没有暴露 `Point(i)`，只给 `Parameter(i)`；点必须用
 *     `BRepAdaptor_Curve.Value(u)` 求。这里用同一份 adaptor，保证参数与点同源。
 *  2. `UniformAbscissa` 的“点数”包含两端点：定数 N 段要传 N+1 个点。
 *     闭合曲线的最后一个点与第一个点是接缝重复点，只保留一个；开放曲线两端
 *     都是端点，不属于“内部分点”。
 *
 * 只读：不注册新曲线、不改变源曲线。
 */
function divideGeoCurve(
  oc: OcctModule,
  entry: StoredGeoCurve,
  request: GeoCurveDivideRequest,
): GeoCurveDivision {
  const adaptor = new oc.BRepAdaptor_Curve_2(entry.edge)
  try {
    const span = entry.lastParameter - entry.firstParameter
    const normalized = (parameter: number): number => {
      if (!isFiniteNumber(parameter) || !(span > 0)) return 0
      const value = (parameter - entry.firstParameter) / span
      return Math.min(1, Math.max(0, value))
    }
    const points: GeoCurveDivisionPoint[] = []
    const seen = new Set<string>()
    const pushAt = (parameter: number): void => {
      const value = normalized(parameter)
      // 接缝/端点去重：弧长均分在闭合曲线上会把 0 与 1 算成同一点。
      const key = value.toPrecision(12)
      if (seen.has(key)) return
      seen.add(key)
      const raw = adaptor.Value(parameter)
      try {
        const point: Vec3 = [raw.X(), raw.Y(), raw.Z()]
        if (!point.every((coordinate) => isFiniteNumber(coordinate))) return
        points.push({ point, parameter: value })
      } finally {
        safeDelete(raw)
      }
    }
    let segments: number
    let remainder = 0
    if ('segments' in request) {
      segments = request.segments
      // N 段 → N+1 个均分点（含两端）。绑定参数是“点数”而不是“段数”。
      const distribution = new oc.GCPnts_UniformAbscissa_4(adaptor, segments + 1, 1e-7)
      try {
        if (!distribution.IsDone()) {
          throw solidError(
            'solid-operation-failed',
            `曲线 ${entry.kind} 按弧长均分失败（GCPnts_UniformAbscissa 未完成）`,
          )
        }
        const count = distribution.NbPoints()
        if (!isFiniteNumber(count) || count < 2) {
          throw solidError(
            'solid-operation-failed',
            `曲线 ${entry.kind} 的弧长均分点不足（${String(count)}）`,
          )
        }
        for (let index = 1; index <= count; index += 1) {
          const parameter = distribution.Parameter(index)
          if (!isFiniteNumber(parameter)) continue
          // 开放曲线去掉两端；闭合曲线只去掉与首点重合的末端（接缝点保留）。
          if (index === 1 && entry.closed !== true) continue
          if (index === count) continue
          pushAt(parameter)
        }
      } finally {
        safeDelete(distribution)
      }
      if (entry.closed !== true && points.length !== Math.max(0, segments - 1)) {
        // 采样点缺失/重复不该静默返回半份结果：调用方会少建点。
        throw solidError(
          'solid-operation-failed',
          `曲线 ${entry.kind} 应产生 ${segments - 1} 个内部分点，实际 ${points.length} 个`,
        )
      }
      if (entry.closed === true && points.length !== segments) {
        throw solidError(
          'solid-operation-failed',
          `闭合曲线 ${entry.kind} 应产生 ${segments} 个等分点，实际 ${points.length} 个`,
        )
      }
    } else {
      const distance = request.distance
      const distribution = new oc.GCPnts_UniformAbscissa_2(adaptor, distance, 1e-7)
      try {
        if (!distribution.IsDone()) {
          throw solidError(
            'solid-operation-failed',
            `曲线 ${entry.kind} 按弧长 ${distance} m 等分失败（GCPnts_UniformAbscissa 未完成）`,
          )
        }
        const count = distribution.NbPoints()
        if (!isFiniteNumber(count) || count < 2) {
          // 间距大于曲线长度：没有内部分点，末端不足即整条曲线。
          segments = 0
        } else {
          for (let index = 2; index < count; index += 1) {
            const parameter = distribution.Parameter(index)
            if (!isFiniteNumber(parameter)) continue
            const value = normalized(parameter)
            if (value >= 1 - 1e-12) continue
            pushAt(parameter)
          }
          segments = points.length + 1
        }
      } finally {
        safeDelete(distribution)
      }
      const total = entry.length
      const full = Math.floor(total / distance + 1e-9)
      remainder = total - full * distance
      if (remainder < distance * 1e-9 || remainder > distance * (1 - 1e-9)) remainder = 0
      // 间距整除时末点恰好落在端点上（不建点）；不整除时最后一段不足一个间距。
      segments = full
    }
    points.sort((left, right) => left.parameter - right.parameter)
    return {
      points,
      segments,
      length: entry.length,
      remainder: Math.max(0, remainder),
      closed: entry.closed,
    }
  } finally {
    safeDelete(adaptor)
  }
}

/**
 * Section 结果里最长的边（米）。
 *
 * 两曲线重合时 `BRepAlgoAPI_Section` 用**边**表示重合区间：实测两个完全
 * 重合的圆得到 2 枚重合顶点 + 1 条 4π 的边。这些点不能当交点返回。
 */
function sectionLongestEdgeLength(oc: OcctModule, shape: OcctShape): number {
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_EDGE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let longest = 0
  try {
    while (explorer.More()) {
      const raw = explorer.Current()
      const edge = oc.TopoDS.Edge_1(raw)
      safeDelete(raw)
      try {
        longest = Math.max(longest, linearLengthOf(oc, edge))
      } finally {
        safeDelete(edge)
      }
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  return longest
}

/** Section 结果的顶点坐标（重复顶点由调用方按距离去重）。 */
function sectionVertices(oc: OcctModule, shape: OcctShape): Vec3[] {
  const points: Vec3[] = []
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  try {
    while (explorer.More()) {
      const raw = explorer.Current()
      const vertex = oc.TopoDS.Vertex_1(raw)
      safeDelete(raw)
      try {
        const point = oc.BRep_Tool.Pnt(vertex)
        try {
          points.push([point.X(), point.Y(), point.Z()])
        } finally {
          safeDelete(point)
        }
      } finally {
        safeDelete(vertex)
      }
      explorer.Next()
    }
  } finally {
    safeDelete(explorer)
  }
  return points
}

/**
 * 精确求交：两条曲线的 B-Rep 边做 `BRepAlgoAPI_Section`，交点取结果顶点。
 *
 * 顶点坐标来自 OCCT 求交（不是最近点近似），`parameterA/B` 与 `separation`
 * 通过把顶点投影回两条曲线得到。重叠段报 `solid-operation-failed`：交集不是
 * 有限点集时返回几个点会让调用方误判。
 */
function intersectGeoCurves(
  oc: OcctModule,
  a: StoredGeoCurve,
  b: StoredGeoCurve,
): GeoCurveIntersection[] {
  const section = new oc.BRepAlgoAPI_Section_3(a.edge, b.edge, true)
  try {
    if (!section.IsDone()) {
      throw solidError(
        'solid-operation-failed',
        '两曲线求交失败（BRepAlgoAPI_Section 未完成；曲线可能不在同一空间或已退化）',
      )
    }
    const shape = section.Shape()
    try {
      if (shape.IsNull()) {
        throw solidError('solid-operation-failed', '求交返回了空形状')
      }
      const overlapLength = sectionLongestEdgeLength(oc, shape)
      if (overlapLength > SECTION_OVERLAP_TOLERANCE) {
        throw solidError(
          'solid-operation-failed',
          `两曲线在一段 ${overlapLength.toFixed(6)} m 的区间上重合，交集不是有限点集；` +
            '请先 split/trim 成互不重叠的段再求交。',
          'curveId',
        )
      }
      const intersections: GeoCurveIntersection[] = []
      for (const point of sectionVertices(oc, shape)) {
        // 同一切点 OCCT 可能给出两枚重合顶点（圆-圆相切实测），先按距离去重。
        const duplicate = intersections.some(
          (existing) =>
            pointDistance(existing.point, point) <= INTERSECTION_DEDUPE_TOLERANCE,
        )
        if (duplicate) continue
        const onA = projectPointToGeoCurve(oc, a, point)
        const onB = projectPointToGeoCurve(oc, b, point)
        if (onA === null || onB === null) continue
        intersections.push({
          point,
          parameterA: onA.parameter,
          parameterB: onB.parameter,
          separation: Math.max(onA.distance, onB.distance),
        })
      }
      intersections.sort((left, right) => left.parameterA - right.parameterA)
      return intersections
    } finally {
      safeDelete(shape)
    }
  } finally {
    safeDelete(section)
  }
}

/**
 * 平面偏移（`Geom_OffsetCurve`）。
 *
 * 正距离 = 沿法向的离心方向（圆/弧/椭圆半径增大）。样条没有平面法向，且实测
 * `Geom_OffsetCurve` 在 BSpline 基曲线上的采样与解析偏移不符——不实现，明确报错。
 *
 * 椭圆偏移的长度来自 B-Rep 离散边的 GProp 积分：实测 3/1.5 椭圆外偏 0.5 m
 * 得到 17.6137 m，解析值 17.6743 m（**偏低 0.34%**），这是 OCCT 把
 * `Geom_OffsetCurve` 离散成 B 样条的误差，不是本实现的近似。包围盒是精确的。
 */
function offsetGeoCurve(oc: OcctModule, entry: StoredGeoCurve, distance: number): GeoCurveInfo {
  const normal = entry.normal
  if (normal === null) {
    throw solidError(
      'solid-operation-failed',
      '样条偏移未实现：Geom_OffsetCurve 在 BSpline 基曲线上的采样与解析偏移不符' +
        '（实测 2.96 m 的样条偏移 0.5 m 只得到 1.85 m 的边），不能返回不正确的结果。' +
        '请改用圆/三点弧/椭圆的偏移，或在客户端采样后重建样条。',
      'curveId',
    )
  }
  const direction = new oc.gp_Dir_4(normal[0], normal[1], normal[2])
  let handle: OcctCurveHandle
  try {
    // 4 参重载；isNotCheckC0=false（C0 曲线也允许偏移）。
    handle = new oc.Handle_Geom_Curve_2(
      new oc.Geom_OffsetCurve(entry.curve, distance, direction, false),
    )
  } finally {
    safeDelete(direction)
  }
  // 特征半径只给 chord→分段数换算用：偏出去以后半径是 |r + d|（d 可负）。
  const characteristicRadius =
    entry.ellipse === null
      ? Math.max(1e-9, entry.radius + Math.abs(distance))
      : Math.max(1e-9, entry.ellipse.majorRadius + Math.abs(distance))
  const offset = finishGeoCurve(oc, handle, entry.kind, entry.closed, characteristicRadius, {
    normal,
    bspline: false,
  })
  let bounds: SolidBBox
  try {
    bounds = curveBoundsOf(oc, offset.edge)
  } catch (error) {
    disposeStoredCurve(offset)
    throw error
  }
  const curveId = registerGeoCurve(offset)
  return { curveId, kind: offset.kind, length: offset.length, bounds }
}

function opGeoCurveIntersect(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const a = geoCurveEntry(requireString(record, 'a'))
  const b = geoCurveEntry(requireString(record, 'b'))
  return intersectGeoCurves(oc, a, b)
}

function opGeoCurveDivide(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const entry = geoCurveEntry(requireString(record, 'curveId'))
  const parsed = parseGeoCurveDivideRequest(record.request)
  if (!parsed.ok) throw parsed.error
  return divideGeoCurve(oc, entry, parsed.request)
}

function opGeoCurveSplit(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const entry = geoCurveEntry(requireString(record, 'curveId'))
  const parsed = parseGeoCurveSplitParameters(record.parameters)
  if (!parsed.ok) throw parsed.error
  return splitGeoCurve(oc, entry, parsed.value)
}

function opGeoCurveTrim(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const entry = geoCurveEntry(requireString(record, 'curveId'))
  const parsed = parseGeoCurveTrimRange(record.start, record.end)
  if (!parsed.ok) throw parsed.error
  return registerCurveSlice(oc, entry, parsed.value)
}

function opGeoCurveOffset(oc: OcctModule, payload: unknown): unknown {
  const record = requireRecord(payload, 'payload')
  const entry = geoCurveEntry(requireString(record, 'curveId'))
  const parsed = parseGeoCurveOffsetDistance(record.distance)
  if (!parsed.ok) throw parsed.error
  return offsetGeoCurve(oc, entry, parsed.value)
}

/* ─────────────────────────── 分发 ─────────────────────────── */

async function dispatch(request: SolidWorkerRequest): Promise<unknown> {
  const loadedModule = await ensureLoaded()
  const oc = loadedModule.oc
  switch (request.op) {
    case 'status':
      return opStatus(oc, request.payload)
    case 'create':
      return opCreate(oc, request.payload)
    case 'boolean':
      return opBoolean(oc, request.payload)
    case 'transform':
      return opTransform(oc, request.payload)
    case 'tessellate':
      return opTessellate(oc, request.payload)
    case 'query':
      return opQuery(oc, request.payload)
    case 'import':
      return opImport(oc, request.payload)
    case 'export':
      return opExport(oc, request.payload)
    case 'dispose':
      return opDispose(request.payload)
    case 'geo-create':
      return opGeoCreate(oc, request.payload)
    case 'geo-update':
      return opGeoUpdate(oc, request.payload)
    case 'geo-tessellate':
      return opGeoTessellate(oc, request.payload)
    case 'geo-raycast':
      return opGeoRaycast(oc, request.payload)
    case 'geo-dispose':
      return opGeoDispose(request.payload)
    case 'surface-create':
      return opSurfaceCreate(oc, request.payload)
    case 'surface-tessellate':
      return opSurfaceTessellate(oc, request.payload)
    case 'surface-dispose':
      return opSurfaceDispose(request.payload)
    case 'geo-curve-create':
      return opGeoCurveCreate(oc, request.payload)
    case 'geo-curve-tessellate':
      return opGeoCurveTessellate(oc, request.payload)
    case 'geo-curve-project':
      return opGeoCurveProject(oc, request.payload)
    case 'geo-curve-dispose':
      return opGeoCurveDispose(request.payload)
    case 'geo-curve-nurbs-create':
      return opGeoCurveNurbsCreate(oc, request.payload)
    case 'geo-curve-control-points':
      return opGeoCurveControlPoints(oc, request.payload)
    case 'geo-curve-set-poles':
      return opGeoCurveSetPoles(oc, request.payload)
    case 'geo-curve-set-weights':
      return opGeoCurveSetWeights(oc, request.payload)
    case 'geo-curve-insert-knot':
      return opGeoCurveInsertKnot(oc, request.payload)
    case 'geo-curve-remove-knot':
      return opGeoCurveRemoveKnot(oc, request.payload)
    case 'geo-curve-intersect':
      return opGeoCurveIntersect(oc, request.payload)
    case 'geo-curve-divide':
      return opGeoCurveDivide(oc, request.payload)
    case 'geo-curve-split':
      return opGeoCurveSplit(oc, request.payload)
    case 'geo-curve-trim':
      return opGeoCurveTrim(oc, request.payload)
    case 'geo-curve-offset':
      return opGeoCurveOffset(oc, request.payload)
    case 'brep-apply':
      return opBrepApply(oc, request.payload)
    case 'brep-sew':
      return opBrepSew(oc, request.payload)
    case 'brep-trim':
      return opBrepTrim(oc, request.payload)
    case 'brep-trim-curves':
      return opBrepTrimCurves(oc, request.payload)
    case 'brep-chain':
      return opBrepChain(oc, request.payload)
    case 'brep-capture':
      return opBrepCapture(oc, request.payload)
    case 'brep-capture-face':
      return opBrepCaptureFace(oc, request.payload)
    case 'brep-capture-faces':
      return opBrepCaptureFaces(oc, request.payload)
    case 'surface-capture':
      return opSurfaceCapture(oc, request.payload)
    case 'brep-restore':
      return opBrepRestore(oc, request.payload)
    case 'brep-tessellate':
      return opBrepTessellate(oc, request.payload)
    case 'brep-dispose':
      return opBrepDispose(request.payload)
  }
}

port.on('message', (message: SolidWorkerRequest) => {
  const id = message !== null && typeof message === 'object' ? message.id : -1
  void (async () => {
    try {
      const result = await dispatch(message)
      port.postMessage({ type: 'reply', id, ok: true, result } satisfies SolidWorkerMessage)
    } catch (error) {
      const normalized = errorFromUnknown(error, 'solid-operation-failed', '内核操作失败')
      port.postMessage({
        type: 'reply',
        id,
        ok: false,
        error: normalized,
      } satisfies SolidWorkerMessage)
    }
  })()
})

// 初始化提前开始：主线程第一次 status 就能直接拿到 ready（不用等第一条请求）。
void initialize().catch(() => {
  // 失败已经通过 init-error 通知主线程；这里只阻断未处理的 rejection。
})
