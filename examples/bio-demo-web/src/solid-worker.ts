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
  errorFromUnknown,
  isFiniteNumber,
  normalizeVec3,
  parseGeoShapeSpec,
  parseGeoSurfaceSpec,
  resolveTessellationOptions,
  solidError,
  validateMesh,
  writeStlAscii,
} from '@zhuoju36/bio-solid'
import type {
  BooleanOp,
  GeoShapeInfo,
  GeoShapeKind,
  GeoShapeRayHit,
  GeoShapeSpec,
  GeoShapeTessellation,
  GeoSurfaceInfo,
  GeoSurfaceKind,
  GeoSurfaceSpec,
  GeoSurfaceTessellation,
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
} from '@zhuoju36/bio-solid'

import {
  OCCT_INSTALL_HINT,
  loadOcct,
} from './solid-loader.ts'
import type {
  OcctLoadResult,
  OcctModule,
  OcctPoint,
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
let loaded: OcctLoadResult | null = null
let initError: SolidKernelError | null = null
let initPromise: Promise<OcctLoadResult> | null = null
let sequence = 0
let geoSequence = 0
let surfaceSequence = 0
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

function boundsOf(oc: OcctModule, shape: OcctShape, useTriangulation = true): SolidBBox {
  const bounds = new oc.Bnd_Box_1()
  try {
    // body 用已有三角化加速；几何 shape 建完还没有网格（或网格是 wire），
    // 必须让 OCCT 直接按几何算，否则会拿到空盒（spike 结论）。
    oc.BRepBndLib.Add(shape, bounds, useTriangulation)
    const min: Vec3 = [bounds.GetXmin(), bounds.GetYmin(), bounds.GetZmin()]
    const max: Vec3 = [bounds.GetXmax(), bounds.GetYmax(), bounds.GetZmax()]
    if (min.some((value) => !Number.isFinite(value)) || max.some((value) => !Number.isFinite(value))) {
      throw solidError('solid-operation-failed', '形状没有有限包围盒（可能是空壳）')
    }
    return { min, max }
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
 * 网格化。返回 `MeshData` + 面数；`edges` 从 B-Rep 边离散（不是网格边界），
 * 这样直线/圆弧在低 LOD 下也不会变成锯齿。
 */
function tessellateShape(
  oc: OcctModule,
  shape: OcctShape,
  options: TessellationOptions | undefined,
): { mesh: MeshData; faceCount: number; triangleCount: number } {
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
  return { mesh, faceCount, triangleCount: indices.length / 3 }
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

/**
 * 四条边界折线 → 一张填充面（`BRepOffsetAPI_MakeFilling`）。
 *
 * 每条边界按折线逐段建边，全部以 `GeomAbs_C0` 约束加入；折线首尾相接由
 * `parseGeoSurfaceSpec` 之外的 OCCT 容差负责（不相接时 Build 失败 → 422）。
 * 10 个构造参数是 OCCT 默认值的展开（embind 无默认参数，spike 实测）。
 */
function makePatchSurface(
  oc: OcctModule,
  boundaries: readonly (readonly Vec3[])[],
): OcctShape {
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
  return { mesh: result.mesh, faceCount: result.faceCount } satisfies GeoSurfaceTessellation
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
