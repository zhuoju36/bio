/**
 * `bio-mesh` 的 manifold-3d wasm 适配。
 *
 * 架构位置：`bio-mesh` 只有契约与纯函数；需要真正做 CSG 的地方由本包提供。
 * 上层（cad3d 插件 / HTTP / 测试）只依赖 `MeshKernel`，不 import `manifold-3d`。
 *
 * 为什么每个操作都重新建立 Manifold：
 *
 *  - wasm 对象不在 JS 堆里，必须手动 `delete()`；把 Manifold 对象长期挂在会话里
 *    一旦某次操作抛异常就会泄漏；
 *  - 会话只存 `MeshData`（TypedArray，可结构化克隆），布尔/减面时从它重建
 *    Manifold，成功与否都不会让会话进入半损坏状态。
 *
 * 非流形输入的处理原则（AGENTS §7 不静默降级）：
 * 先 weld + 去退化 + 统一朝向，**仍然非流形就报 `mesh-not-manifold`**，不把
 * 非流形塞给 manifold 让它产生不可解释的结果。
 *
 * 许可：`manifold-3d`（Apache-2.0）与 `meshoptimizer`（MIT）见 README。
 */

import Module from 'manifold-3d'
import type { Manifold as ManifoldObject, ManifoldToplevel } from 'manifold-3d'
import { MeshoptSimplifier } from 'meshoptimizer'
import {
  MESH_BOOLEAN_OPS,
  MESH_FORMATS,
  buildBoundaryCutter,
  buildMeshData,
  checkWatertight,
  cleanupMesh,
  cloneMesh,
  compactMesh,
  computeArea,
  computeBounds,
  computeVolume,
  decodeText,
  editMeshNormals,
  encodeText,
  errorFromUnknown,
  extractBoundary,
  extractEdgeLines,
  fillMeshHoles,
  isManifold,
  isMeshKernelError,
  joinMeshes,
  meshError,
  orientTriangles,
  parseObj,
  parsePly,
  parseStl,
  remeshMesh,
  removeDegenerateTriangles,
  repairMesh,
  smoothMesh,
  splitMeshByPlane,
  trimMeshByPlane,
  unweldMeshByAngle,
  unweldMeshEdges,
  validateMeshData,
  weldMeshByAngle,
  weldVertices,
  writeObj,
  writePly,
  writeStlAscii,
} from '@building-in-one/bio-mesh'
import type {
  FillHolesOptions,
  MeshBooleanOp,
  MeshBooleanResult,
  MeshBoundary,
  MeshData,
  MeshEdgeExtraction,
  MeshEdgeExtractionOptions,
  MeshEditOutcome,
  MeshEditResult,
  MeshExportResult,
  MeshFormat,
  MeshId,
  MeshInfo,
  MeshJoinOptions,
  MeshJoinResult,
  MeshKernel,
  MeshMeasure,
  MeshNormalMode,
  MeshPlane,
  MeshRebuildResult,
  MeshReduceResult,
  MeshRepairResult,
  MeshSmoothOutcome,
  MeshSmoothResult,
  MeshSplitOptions,
  MeshSplitResult,
  MeshTrimOptions,
  MeshTrimResult,
  RemeshOptions,
  SimplifyOptions,
  SmoothOptions,
  UnweldOptions,
  WeldOptions,
} from '@building-in-one/bio-mesh'

/** 实现标识（写进溯源；版本与 package.json 的精确锁定一致）。 */
const KERNEL_VERSION = 'manifold-3d@3.5.5 + meshoptimizer@1.3.0'

/** 减面缺省目标比例：减半。 */
const DEFAULT_TARGET_RATIO = 0.5

/**
 * 目标驱动的减面（比例或面数）缺省误差上界：1（100%）。
 *
 * meshoptimizer 在误差超过 `target_error` 时会**提前停住**：粗网格上沿用 1%
 * 会得到"要减半却只减掉几个面"的结果（实测 16 段圆柱 half 只从 64 → 60）。
 * 用户给的是面数目标，误差只是可选的额外约束——只有显式给 `targetError`
 * 才收紧。实际误差由 `stats.resultError` 如实回报。
 */
const TARGET_DRIVEN_ERROR = 1

/**
 * manifold-3d wasm 网格内核。
 *
 * 会话里只存 `MeshData`；id 形如 `mesh-0`，dispose 前唯一。`create` 是异步的
 * （装载/编译 wasm），之后所有方法都是 Promise 以保持 SPI 一致（未来可换
 * worker/原生 sidecar）。
 */
export class ManifoldMeshKernel implements MeshKernel {
  readonly version = KERNEL_VERSION
  private readonly wasm: ManifoldToplevel
  private readonly meshes = new Map<MeshId, MeshData>()
  private nextId = 0
  private closed = false

  private constructor(wasm: ManifoldToplevel) {
    this.wasm = wasm
  }

  /** 装载 wasm 并等待 meshoptimizer 就绪。 */
  static async create(): Promise<ManifoldMeshKernel> {
    const wasm = await Module()
    wasm.setup()
    await MeshoptSimplifier.ready
    return new ManifoldMeshKernel(wasm)
  }

  async createMesh(mesh: MeshData): Promise<MeshInfo> {
    this.ensureOpen()
    this.assertValidMesh(mesh)
    return this.storeMesh(cloneMesh(mesh))
  }

  async boolean(op: MeshBooleanOp, a: MeshId, b: MeshId): Promise<MeshBooleanResult> {
    this.ensureOpen()
    if (!(MESH_BOOLEAN_OPS as readonly string[]).includes(op)) {
      throw meshError('mesh-invalid-parameter', `未知布尔运算：${String(op)}`, 'op')
    }
    const sourceA = this.getMesh(a)
    const sourceB = this.getMesh(b)
    const beforeTriangles: [number, number] = [
      Math.floor(sourceA.indices.length / 3),
      Math.floor(sourceB.indices.length / 3),
    ]
    const left = this.toManifold(sourceA, a)
    try {
      const right = this.toManifold(sourceB, b)
      try {
        const result = this.applyBoolean(op, left, right)
        let mesh: MeshData
        try {
          mesh = this.fromManifold(result)
        } finally {
          result.delete()
        }
        const info = this.storeMesh(mesh)
        return {
          meshId: info.meshId,
          info,
          stats: {
            op,
            beforeTriangles,
            afterTriangles: info.triangleCount,
            watertight: checkWatertight(mesh),
          },
        }
      } finally {
        right.delete()
      }
    } finally {
      left.delete()
    }
  }

  /**
   * 平面切割（M3/P250）：纯函数切两半，各自存成新 id；输入保留。
   *
   * 不要求输入闭合流形——开放网格也能切；这一步完全不碰 wasm，所以非流形
   * 输入不会在这里被拒绝。是否水密由 `stats` 如实报告。
   */
  async split(
    id: MeshId,
    plane: MeshPlane,
    options?: MeshSplitOptions,
  ): Promise<MeshSplitResult> {
    this.ensureOpen()
    const source = this.getMesh(id)
    let outcome: ReturnType<typeof splitMeshByPlane>
    try {
      outcome = splitMeshByPlane(source, plane, options)
    } catch (error) {
      if (isMeshKernelError(error)) throw error
      throw errorFromUnknown(error, 'mesh-operation-failed', '平面切割失败', 'meshId')
    }
    const positive = this.storeMesh(outcome.positive)
    const negative = this.storeMesh(outcome.negative)
    return { positive, negative, stats: outcome.stats }
  }

  /**
   * 修剪（M3/P250）：平面模式走纯函数切割；边界模式把闭合折线拉伸成棱柱，
   * 再用 manifold 实体布尔取交集/差集。
   *
   * 边界模式要求输入与切割体都是闭合流形（实体布尔的前提）；开口网格会以
   * `mesh-not-manifold` 拒绝，并说明是哪一侧——不把开放壳硬塞给 manifold。
   */
  async trim(id: MeshId, options: MeshTrimOptions): Promise<MeshTrimResult> {
    this.ensureOpen()
    const source = this.getMesh(id)
    if (options === null || typeof options !== 'object') {
      throw meshError('mesh-invalid-parameter', 'trim 需要参数对象', 'options')
    }
    if (options.mode === 'boundary') {
      return this.trimByBoundary(id, source, options.boundary, options.keepInside !== false)
    }
    let outcome: ReturnType<typeof trimMeshByPlane>
    try {
      outcome = trimMeshByPlane(source, options.plane, {
        ...(options.keepSide === undefined ? {} : { keepSide: options.keepSide }),
        ...(options.cap === undefined ? {} : { cap: options.cap }),
        ...(options.tolerance === undefined ? {} : { tolerance: options.tolerance }),
      })
    } catch (error) {
      if (isMeshKernelError(error)) throw error
      throw errorFromUnknown(error, 'mesh-operation-failed', '平面修剪失败', 'meshId')
    }
    const info = this.storeMesh(outcome.mesh)
    return { meshId: info.meshId, info, stats: outcome.stats }
  }

  private trimByBoundary(
    id: MeshId,
    source: MeshData,
    boundary: Extract<MeshTrimOptions, { mode: 'boundary' }>['boundary'],
    keepInside: boolean,
  ): MeshTrimResult {
    let cutter: MeshData
    try {
      cutter = buildBoundaryCutter(boundary, source).cutter
    } catch (error) {
      if (isMeshKernelError(error)) throw error
      throw errorFromUnknown(error, 'mesh-invalid-parameter', '边界折线无法构造切割体', 'boundary')
    }
    const beforeTriangles = Math.floor(source.indices.length / 3)
    const left = this.toManifold(source, id)
    try {
      const right = this.toManifold(cutter, 'boundary')
      try {
        const op: MeshBooleanOp = keepInside ? 'intersection' : 'difference'
        const result = this.applyBoolean(op, left, right)
        let mesh: MeshData
        try {
          mesh = this.fromManifold(result)
        } finally {
          result.delete()
        }
        const info = this.storeMesh(mesh)
        return {
          meshId: info.meshId,
          info,
          stats: {
            mode: 'boundary',
            keepSide: keepInside ? 'inside' : 'outside',
            beforeTriangles,
            afterTriangles: info.triangleCount,
            // 边界模式丢弃多少输入面由布尔内部决定，没有可靠口径；不编一个
            // 看起来精确的数字，平面模式才给 removedTriangles。
            removedTriangles: 0,
            cutEdges: 0,
            cappedLoops: 0,
            watertight: checkWatertight(mesh),
          },
        }
      } finally {
        right.delete()
      }
    } finally {
      left.delete()
    }
  }

  /** 合并多个网格（M3/P250）：至少 2 个互不相同的会话 id；输入全部保留。 */
  async join(ids: readonly MeshId[], options?: MeshJoinOptions): Promise<MeshJoinResult> {
    this.ensureOpen()
    if (!Array.isArray(ids) || ids.length < 2) {
      throw meshError(
        'mesh-invalid-parameter',
        `join 至少需要 2 个 meshId（当前 ${Array.isArray(ids) ? ids.length : 0} 个）`,
        'meshIds',
      )
    }
    const seen = new Set<string>()
    const meshes: MeshData[] = []
    for (let index = 0; index < ids.length; index += 1) {
      const meshId = ids[index]
      if (typeof meshId !== 'string' || meshId === '') {
        throw meshError(
          'mesh-invalid-parameter',
          `meshIds[${index}] 必须是非空字符串`,
          `meshIds[${index}]`,
        )
      }
      if (seen.has(meshId)) {
        throw meshError(
          'mesh-invalid-parameter',
          `meshIds 里重复出现 ${meshId}（同一个网格只能合并一次）`,
          'meshIds',
        )
      }
      seen.add(meshId)
      meshes.push(this.getMesh(meshId))
    }
    let outcome: ReturnType<typeof joinMeshes>
    try {
      outcome = joinMeshes(meshes, options)
    } catch (error) {
      if (isMeshKernelError(error)) throw error
      throw errorFromUnknown(error, 'mesh-operation-failed', '网格合并失败', 'meshIds')
    }
    const info = this.storeMesh(outcome.mesh)
    return { meshId: info.meshId, info, stats: outcome.stats }
  }

  /** 只读提取边界/特征边线（M3/P250）；不产生新网格。 */
  async extractEdges(
    id: MeshId,
    options?: MeshEdgeExtractionOptions,
  ): Promise<MeshEdgeExtraction> {
    this.ensureOpen()
    return extractEdgeLines(this.getMesh(id), options)
  }

  async simplify(id: MeshId, options: SimplifyOptions): Promise<MeshReduceResult> {
    this.ensureOpen()
    const mesh = this.getMesh(id)
    const hasRatio = options.targetRatio !== undefined
    const hasCount = options.targetTriangleCount !== undefined
    if (hasRatio && hasCount) {
      throw meshError(
        'mesh-invalid-parameter',
        'targetRatio 与 targetTriangleCount 只能给一个（按百分比或按面数）',
        'targetTriangleCount',
      )
    }
    // 保留旧语义：只给 targetError 时按默认 50% 减面（"误差优先"仍需要一个比例）。
    if (!hasRatio && !hasCount && options.targetError === undefined) {
      throw meshError(
        'mesh-invalid-parameter',
        'simplify 至少需要 targetRatio、targetTriangleCount 或 targetError',
        'options',
      )
    }
    if (hasRatio) {
      const targetRatio = options.targetRatio
      if (typeof targetRatio !== 'number' || !Number.isFinite(targetRatio) || targetRatio <= 0 || targetRatio > 1) {
        throw meshError('mesh-invalid-parameter', 'targetRatio 必须在 (0,1] 内', 'targetRatio')
      }
    }
    if (hasCount) {
      const targetTriangleCount = options.targetTriangleCount
      if (
        typeof targetTriangleCount !== 'number' ||
        !Number.isInteger(targetTriangleCount) ||
        targetTriangleCount < 1
      ) {
        throw meshError(
          'mesh-invalid-parameter',
          `targetTriangleCount 必须是正整数（当前 ${String(targetTriangleCount)}）`,
          'targetTriangleCount',
        )
      }
    }
    // 目标面数模式下误差上界默认放到 1（100%）：面数才是用户给的硬约束，
    // 若沿用 0.01，meshoptimizer 会在误差超限处提前停住（实测圆柱目标 6 却只
    // 减到 66）。显式给 targetError 时按用户给的误差走——两者冲突时以误差为准，
    // 实际面数由 stats.afterTriangles 如实报告，不把"目标"冒充成"结果"。
    const targetError = options.targetError ?? TARGET_DRIVEN_ERROR
    if (!Number.isFinite(targetError) || targetError < 0) {
      throw meshError('mesh-invalid-parameter', 'targetError 必须是有限非负数', 'targetError')
    }
    const normalized = this.normalizeMesh(mesh, id)
    const triangleCount = normalized.indices.length / 3
    if (triangleCount === 0) {
      throw meshError('mesh-invalid-parameter', '空网格无法减面', 'meshId')
    }
    // 面数封顶：减面只能减不能加，超过输入的请求按输入数处理（不报错——用户
    // 往往拿一个通用目标撞到大网格上）。比例四舍五入到最近整数。
    const targetTriangles = hasCount
      ? Math.max(1, Math.min(triangleCount, options.targetTriangleCount ?? 1))
      : Math.max(
          1,
          Math.min(triangleCount, Math.round(triangleCount * (options.targetRatio ?? DEFAULT_TARGET_RATIO))),
        )
    let simplifiedIndices: Uint32Array
    let resultError = 0
    try {
      const [result, error] = MeshoptSimplifier.simplify(
        normalized.indices,
        normalized.positions,
        3,
        targetTriangles * 3,
        targetError,
        ['LockBorder'],
      )
      simplifiedIndices = new Uint32Array(result)
      resultError = Number.isFinite(error) ? error : 0
    } catch (error) {
      throw errorFromUnknown(error, 'mesh-operation-failed', '减面失败', 'meshId')
    }
    if (simplifiedIndices.length === 0) {
      throw meshError('mesh-operation-failed', '减面结果为空', 'meshId')
    }
    const simplified = compactMesh(buildMeshData(normalized.positions, simplifiedIndices))
    const info = this.storeMesh(simplified)
    return {
      meshId: info.meshId,
      info,
      stats: {
        beforeTriangles: triangleCount,
        afterTriangles: info.triangleCount,
        targetTriangles,
        resultError,
      },
    }
  }

  async remesh(id: MeshId, options: RemeshOptions): Promise<MeshRebuildResult> {
    this.ensureOpen()
    const mesh = this.getMesh(id)
    // 先修复：焊接/去退化/统一朝向是重网格的前置条件；remeshMesh 内部会再走一遍
    // （幂等），这里先做是为了让"输入坏在哪"在纯函数抛错前就归一化。
    const repaired = repairMesh(mesh)
    try {
      const result = remeshMesh(repaired.mesh, options)
      const info = this.storeMesh(result.mesh)
      return {
        meshId: info.meshId,
        info,
        stats: {
          beforeTriangles: result.inputTriangles,
          afterTriangles: result.outputTriangles,
          targetEdgeLength: result.targetEdgeLength,
          targetTriangleCount: result.targetTriangleCount,
          iterations: result.iterations,
          warnings: result.warnings,
        },
      }
    } catch (error) {
      if (isMeshKernelError(error)) throw error
      throw errorFromUnknown(error, 'mesh-operation-failed', '重网格失败', 'meshId')
    }
  }

  /**
   * 平滑（M2）：Laplacian / Taubin，只改顶点位置。产生**新** id，输入保留。
   *
   * 纯函数负责参数校验与几何决策；这里只存结果并回传统计，异常归一化为
   * `mesh-operation-failed`（参数错误保持 400 原样）。
   */
  async smooth(id: MeshId, options?: SmoothOptions): Promise<MeshSmoothResult> {
    this.ensureOpen()
    const source = this.getMesh(id)
    let outcome: MeshSmoothOutcome
    try {
      outcome = smoothMesh(source, options)
    } catch (error) {
      if (isMeshKernelError(error)) throw error
      throw errorFromUnknown(error, 'mesh-operation-failed', '网格平滑失败', 'meshId')
    }
    const info = this.storeMesh(outcome.mesh)
    return { meshId: info.meshId, info, stats: outcome.stats }
  }

  async repair(id: MeshId): Promise<MeshRepairResult> {
    this.ensureOpen()
    const repaired = repairMesh(this.getMesh(id))
    const info = this.storeMesh(repaired.mesh)
    return {
      meshId: info.meshId,
      info,
      weldedVertices: repaired.stats.weldedVertices,
      removedTriangles: repaired.stats.removedTriangles,
      flippedTriangles: repaired.stats.flippedTriangles,
      boundaryEdges: repaired.stats.boundaryEdges,
      nonManifoldEdges: repaired.stats.nonManifoldEdges,
      manifold: repaired.stats.manifold,
    }
  }

  /**
   * M1 编辑族（P246）：全部产生**新** id，输入网格保留。
   *
   * 纯函数已经做完参数校验与几何决策；这里只负责"存结果 + 报 info + 回传统计"，
   * 并把意外异常归一化成 `mesh-operation-failed`（参数错误保持 400 原样）。
   */
  async weld(id: MeshId, options?: WeldOptions): Promise<MeshEditResult> {
    return this.edit(id, (mesh) => weldMeshByAngle(mesh, options))
  }

  async unweld(id: MeshId, options?: UnweldOptions): Promise<MeshEditResult> {
    return this.edit(id, (mesh) => {
      if (options?.mode === 'edges') {
        return unweldMeshEdges(mesh, options.edges ?? [])
      }
      return unweldMeshByAngle(mesh, options?.angleDeg)
    })
  }

  async cleanup(id: MeshId): Promise<MeshEditResult> {
    return this.edit(id, (mesh) => cleanupMesh(mesh))
  }

  async fillHoles(id: MeshId, options?: FillHolesOptions): Promise<MeshEditResult> {
    return this.edit(id, (mesh) => fillMeshHoles(mesh, options))
  }

  async normals(id: MeshId, mode: MeshNormalMode): Promise<MeshEditResult> {
    return this.edit(id, (mesh) => editMeshNormals(mesh, mode))
  }

  async boundary(id: MeshId): Promise<MeshBoundary> {
    this.ensureOpen()
    return extractBoundary(this.getMesh(id))
  }

  /** 编辑公共路径：取输入 → 纯函数 → 存新网格；参数错误原样抛，其余归一化。 */
  private edit(id: MeshId, run: (mesh: MeshData) => MeshEditOutcome): MeshEditResult {
    this.ensureOpen()
    const source = this.getMesh(id)
    let outcome: MeshEditOutcome
    try {
      outcome = run(source)
    } catch (error) {
      if (isMeshKernelError(error)) throw error
      throw errorFromUnknown(error, 'mesh-operation-failed', '网格编辑失败', 'meshId')
    }
    const info = this.storeMesh(outcome.mesh)
    return { meshId: info.meshId, info, stats: outcome.stats }
  }

  async measure(id: MeshId): Promise<MeshMeasure> {
    this.ensureOpen()
    const mesh = this.getMesh(id)
    const manifold = isManifold(mesh)
    return {
      // 非流形/开放网格没有可定义的"内外"，不返回一个看起来像体积的数。
      volume: manifold ? Math.abs(computeVolume(mesh)) : 0,
      area: computeArea(mesh),
      triangleCount: mesh.indices.length / 3,
      bounds: computeBounds(mesh),
      manifold,
    }
  }

  async readMesh(id: MeshId): Promise<MeshData> {
    this.ensureOpen()
    // 深拷贝：会话数据是内核状态，调用方不得直接改。
    return cloneMesh(this.getMesh(id))
  }

  async exportMesh(id: MeshId, format: MeshFormat): Promise<MeshExportResult> {
    this.ensureOpen()
    if (!(MESH_FORMATS as readonly string[]).includes(format)) {
      throw meshError(
        'mesh-unsupported-format',
        `不支持的网格格式：${String(format)}；可选 ${MESH_FORMATS.join(' / ')}`,
        'format',
      )
    }
    const mesh = this.getMesh(id)
    let text: string
    switch (format) {
      case 'obj':
        text = writeObj(mesh)
        break
      case 'stl':
        text = writeStlAscii(mesh, id)
        break
      case 'ply':
        text = writePly(mesh)
        break
    }
    return { bytes: encodeText(text), filename: `${id}.${format}` }
  }

  async importMesh(format: MeshFormat, bytes: Uint8Array): Promise<MeshInfo> {
    this.ensureOpen()
    if (!(MESH_FORMATS as readonly string[]).includes(format)) {
      throw meshError(
        'mesh-unsupported-format',
        `不支持的网格格式：${String(format)}；可选 ${MESH_FORMATS.join(' / ')}`,
        'format',
      )
    }
    if (!(bytes instanceof Uint8Array)) {
      throw meshError('mesh-invalid-parameter', '导入字节必须是 Uint8Array', 'bytes')
    }
    try {
      const parsed =
        format === 'obj'
          ? parseObj(decodeText(bytes))
          : format === 'stl'
            ? parseStl(bytes)
            : parsePly(bytes)
      // STL 没有拓扑，解析结果是按面展开的 3×三角形数个顶点；进会话前焊接，
      // 否则 info.manifold 会把一个完好的实体报成"非流形"。OBJ/PLY 自带索引，
      // 保持原样（焊接可能误合并贴在一起的两个壳）。
      const mesh = format === 'stl' ? removeDegenerateTriangles(weldVertices(parsed).mesh).mesh : parsed
      return this.createMesh(mesh)
    } catch (error) {
      if (isMeshKernelError(error)) throw error
      throw errorFromUnknown(error, 'mesh-operation-failed', `导入 ${format} 失败`, 'bytes')
    }
  }

  async disposeMesh(id: MeshId): Promise<boolean> {
    this.ensureOpen()
    return this.meshes.delete(id)
  }

  async close(): Promise<void> {
    this.closed = true
    this.meshes.clear()
  }

  /* ─────────────────────────── 内部实现 ─────────────────────────── */

  private ensureOpen(): void {
    if (this.closed) {
      throw meshError('mesh-operation-failed', '网格内核已关闭', 'kernel')
    }
  }

  private assertValidMesh(mesh: MeshData): void {
    const issues = validateMeshData(mesh)
    const first = issues[0]
    if (first !== undefined) {
      throw meshError('mesh-invalid-parameter', first.message, first.field)
    }
  }

  private getMesh(id: MeshId): MeshData {
    const mesh = this.meshes.get(id)
    if (mesh === undefined) {
      throw meshError('mesh-not-found', `网格 ${id} 不存在或已 dispose`, 'meshId')
    }
    return mesh
  }

  private storeMesh(mesh: MeshData): MeshInfo {
    this.assertValidMesh(mesh)
    const id: MeshId = `mesh-${this.nextId}`
    this.nextId += 1
    this.meshes.set(id, mesh)
    return this.infoOf(id, mesh)
  }

  private infoOf(id: MeshId, mesh: MeshData): MeshInfo {
    const manifold = isManifold(mesh)
    return {
      meshId: id,
      vertexCount: mesh.positions.length / 3,
      triangleCount: mesh.indices.length / 3,
      bounds: computeBounds(mesh),
      volume: manifold ? Math.abs(computeVolume(mesh)) : 0,
      area: computeArea(mesh),
      manifold,
    }
  }

  private applyBoolean(op: MeshBooleanOp, a: ManifoldObject, b: ManifoldObject): ManifoldObject {
    try {
      switch (op) {
        case 'union':
          return a.add(b)
        case 'difference':
          return a.subtract(b)
        case 'intersection':
          return a.intersect(b)
      }
    } catch (error) {
      throw errorFromUnknown(error, 'mesh-operation-failed', `布尔 ${op} 失败`, 'meshId')
    }
  }

  /**
   * MeshData → Manifold。
   *
   * 先 weld/去退化/定向；仍非流形则拒绝。体积为负的输入（整体朝内）由
   * `orientTriangles` 翻到外侧；如果仍有分量体积为负，manifold 会拒收，错误
   * 归一化成 `mesh-not-manifold`。
   */
  private toManifold(mesh: MeshData, id: MeshId): ManifoldObject {
    const normalized = this.normalizeMesh(mesh, id)
    const meshClass = this.wasm.Mesh
    const manifoldMesh = new meshClass({
      numProp: 3,
      vertProperties: normalized.positions,
      triVerts: normalized.indices,
    })
    try {
      return this.wasm.Manifold.ofMesh(manifoldMesh)
    } catch (error) {
      throw meshError(
        'mesh-not-manifold',
        `网格 ${id} 不是 manifold-3d 可接受的闭合流形：${errorFromUnknown(error).message}`,
        'meshId',
      )
    }
  }

  private normalizeMesh(mesh: MeshData, id: MeshId): MeshData {
    const welded = weldVertices(mesh)
    const cleaned = removeDegenerateTriangles(welded.mesh)
    if (cleaned.mesh.indices.length === 0) {
      throw meshError('mesh-not-manifold', `网格 ${id} 没有有效三角形`, 'meshId')
    }
    const oriented = orientTriangles(cleaned.mesh)
    if (!isManifold(oriented.mesh)) {
      throw meshError(
        'mesh-not-manifold',
        `网格 ${id} 不是闭合流形（每条边需恰好 2 个面且朝向一致）`,
        'meshId',
      )
    }
    return oriented.mesh
  }

  private fromManifold(result: ManifoldObject): MeshData {
    const mesh = result.getMesh()
    const propertyStride = mesh.numProp
    if (propertyStride < 3) {
      throw meshError('mesh-operation-failed', `manifold 结果属性数 ${propertyStride} < 3`)
    }
    const vertexCount = Math.floor(mesh.vertProperties.length / propertyStride)
    const positions = new Float32Array(vertexCount * 3)
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const base = vertex * propertyStride
      positions[vertex * 3] = mesh.vertProperties[base] ?? 0
      positions[vertex * 3 + 1] = mesh.vertProperties[base + 1] ?? 0
      positions[vertex * 3 + 2] = mesh.vertProperties[base + 2] ?? 0
    }
    return buildMeshData(positions, mesh.triVerts)
  }
}

/** 创建一个 manifold-3d 网格内核（wasm 装载失败时以原始错误拒绝）。 */
export async function createManifoldMeshKernel(): Promise<MeshKernel> {
  return ManifoldMeshKernel.create()
}
