/**
 * `GeomRustKernel`：把 `geom-sidecar --model` 会话适配成 `bio-solid` 的
 * {@link SolidKernel} 契约（P316 第四运行时）。
 *
 * ## 绑定范围（能力表 = 实际绑定，不虚报）
 *
 * | 契约面 | geom 后端 |
 * |---|---|
 * | `create` | box / cylinder / cone / torus（sphere 明确拒绝，见下） |
 * | `boolean` | union / cut / common（精确 B-Rep 布尔） |
 * | `transform` | translate / rotate / scale（同一 bodyId 就地替换） |
 * | `tessellate` | 逐面三角化，带 `faceOfTriangle` |
 * | `query` | mass / bbox / valid / ray（`body.raycast`，协议 §9） |
 * | `import` / `export` | **本阶段不绑定**：明确 `solid-kernel-unavailable` |
 * | `dispose` / `close` / `status` | 支持 |
 *
 * 同一个实例还实现曲线 / 曲线自交 / 曲面 / 形状 / B-rep 编辑五个子内核
 * （`GeoCurveKernel` / `GeoCurveSelfIntersectKernel` / `GeoSurfaceKernel` /
 * `GeoShapeKernel` / `GeoBrepKernel`）：五者与 body 共用
 * **同一个** `GeomModelSession`（同一条 NDJSON 串行队列、同一个 sidecar 进程），
 * sidecar 内部按 `body-N` / `curve-N` / `surface-N` / `shape-N` / `brep-N` 隔离
 * id 命名空间。实现见 `extensions.ts`，本类只做生命周期与转发，不复制字段翻译。
 *
 * 能力表见 `bio-solid` 的 `geomKernelCapabilities`：`brep:true`、`curve` /
 * `surface:false`、高级能力全 false。**曲线/曲面能力位本轮保持 false**（用户
 * 决定：能力位翻开会改变客户端的 UI 门禁与验收口径，等真机集成后再单独翻），
 * 但方法本身已绑定：直接调用 `/api/geo/curve|surface|shape|solid/brep`
 * 的路由不再被替身拦成 503。`/api/solid/capability` 预检仍按能力表回 503，
 * 二者口径不同，部署方不要用预检结果推断路由是否可用。
 *
 * **射线不经过能力位门禁**：`KernelCapabilities` 没有 `ray` 位（本轮不新增，
 * 避免改变客户端 UI 门禁），`query({kind:'ray'})` 直接走同一套路由；不支持
 * 射线的旧 sidecar 会回 `invalid-parameter`（未知 op），不会被静默当成未命中。
 *
 * ## 契约与 sidecar 的语义差
 *
 * - **box 原点**：契约的 box 从原点起（`[0,0,0]..[dx,dy,dz]`），sidecar 的
 *   `box_solid` 以 center 为中心；适配器把 center 设成 `size/2 + position`。
 * - **transform 就地替换**：sidecar 的 transform 产生**新 id** 并保留源；契约
 *   要求 bodyId 不变。适配器维护 `契约 bodyId → sidecar id` 映射，成功后再
 *   dispose 源，失败时不动旧映射。
 * - **质量属性**：sidecar 的 create/boolean/transform 只回面数（boolean 附带
 *   volume/area），所以每次变更后补一次 `query` 拿 centroid/bounds，返回的
 *   mass 是同一会话里的精确积分，不是拼凑值。
 * - **radius2 圆台**：`geom-sidecar --model` 的 cone 只有单一 radius（尖锥）；
 *   契约的 cone 允许 `radius2`。`radius2 == 0` 映射尖锥，`radius2 == radius1`
 *   映射圆柱（几何等价），其余明确 `solid-invalid-parameter`，不拿近似形状
 *   冒充成功。
 * - **torus**：契约的 `PrimitiveKind` 还没有 torus，本类作为**后端扩展**
 *   接受 `kind:'torus'`（`size = [majorRadius, minorRadius]`，`position` 为
 *   环心）。HTTP 的 `/api/solid/create` 把 body 原样转交，因此这条路径可用；
 *   等契约扩展 torus 后无需改实现。
 *
 * ## 错误映射
 *
 * sidecar 的稳定错误码在会话层翻成契约错误（`body-not-found` →
 * `solid-body-not-found`，`invalid-parameter` → `solid-invalid-parameter`，
 * `operation-failed` → `solid-operation-failed`，`unsupported-kind` →
 * `solid-invalid-parameter` 带可读原因）。本类只补契约级校验（kind/size/
 * transform 字段），**不**把参数错误伪装成几何失败。
 */

import { readFileSync } from 'node:fs'

import { GEOM_SIDECAR_BIN_ENV } from '@building-in-one/bio-geom/node'
import type { GeomSidecarCandidateSpec } from '@building-in-one/bio-geom/node'
import {
  BOOLEAN_OPS,
  IMPORT_FORMATS,
  IO_FORMATS,
  errorFromUnknown,
  geomKernelCapabilities,
  isFiniteNumber,
  isSolidKernelError,
  resolveTessellationOptions,
  solidError,
  validateMesh,
} from '@building-in-one/bio-solid'
import type {
  BooleanOp,
  BooleanResult,
  BodyId,
  CreateBodyResult,
  ExportResult,
  GeoCurveControlPoints,
  GeoCurveDivideRequest,
  GeoCurveDivision,
  GeoCurveId,
  GeoCurveInfo,
  GeoCurveIntersection,
  GeoCurveKernel,
  GeoCurveKnotEditResult,
  GeoCurvePoleEdit,
  GeoCurveProjection,
  GeoCurveSegment,
  GeoCurveSelfIntersectKernel,
  GeoCurveSelfIntersectPoint,
  GeoCurveSpec,
  GeoCurveTessellation,
  GeoCurveTessellationOptions,
  GeoCurveWeightEdit,
  GeoBrepChainStep,
  GeoBrepKernel,
  GeoBrepOp,
  GeoBrepResult,
  GeoBrepSnapshot,
  GeoNurbsCurveSpec,
  GeoShapeId,
  GeoShapeInfo,
  GeoShapeKernel,
  GeoShapeRayHit,
  GeoShapeSpec,
  GeoShapeTessellation,
  GeoSurfaceId,
  GeoSurfaceInfo,
  GeoSurfaceKernel,
  GeoSurfaceSpec,
  GeoSurfaceTessellation,
  GeoTrimCurveCutter,
  GeoTrimCurveKeep,
  GeoTrimPlane,
  ImportFormat,
  ImportResult,
  IoFormat,
  KernelCapabilities,
  MassProperties,
  PrimitiveKind,
  SolidKernel,
  SolidKernelFactory,
  SolidKernelStatus,
  SolidQuery,
  SolidQueryResult,
  SolidRay,
  TessellationOptions,
  TessellationResult,
  TransformResult,
  TransformSpec,
  Vec3,
} from '@building-in-one/bio-solid'

import { GeomBrepKernel, GeomCurveKernel, GeomShapeKernel, GeomSurfaceKernel } from './extensions.ts'
import {
  readMesh,
  readRayHit,
  requireBooleanField,
  requireBounds,
  requireIntegerField,
  requireNumberField,
} from './protocol.ts'
import { GeomModelSession } from './session.ts'
import type { GeomModelResponse } from './session.ts'

/** sidecar 建体 kind（契约的 `PrimitiveKind` 之外多一个后端扩展 `torus`）。 */
export type GeomKernelBodyKind = PrimitiveKind | 'torus'

/**
 * 建体参数（契约 `CreateBodySpec` 的 geom 扩展版本）。
 *
 * 与契约唯一差别：`kind` 允许多一个 `'torus'`（`size = [majorRadius,
 * minorRadius]`）。`sphere` 仍是合法 kind，但 geom 后端会明确拒绝。
 */
export interface GeomKernelCreateBodySpec {
  readonly kind: GeomKernelBodyKind
  readonly size: readonly number[]
  /** 建体后平移（米）；box/torus 是中心相对原点的偏移，cylinder/cone 是底面中心。 */
  readonly position?: Vec3
}

/** 内核构造参数。 */
export interface GeomRustKernelOptions {
  /** 显式 sidecar 路径；省略时按 `GEOM_SIDECAR_BIN` / 构建产物 / 随包 / PATH 发现。 */
  readonly binPath?: string
  /** 传给 sidecar 的参数；缺省 `['--model']`（测试用 node + 脚本起替身时覆盖）。 */
  readonly args?: readonly string[]
  /** 传输编码：缺省 `'ndjson'`；`'frame'` 启用 `--frame` 二进制帧传输。 */
  readonly framing?: 'ndjson' | 'frame'
  /** 单请求超时（毫秒）；缺省 {@link SOLID_DEFAULT_TIMEOUT_MS}。 */
  readonly timeoutMs?: number
  /** 启动（spawn）超时（毫秒）。 */
  readonly startupTimeoutMs?: number
  /** stdout 单行上限（字符）。 */
  readonly maxLineChars?: number
  /** 二进制发现参数（测试注入）；缺省读 `process.env`。 */
  readonly discovery?: GeomSidecarCandidateSpec
  /** 环境变量视图（决定 `GEOM_SIDECAR_BIN`）；缺省读 `process.env`。 */
  readonly env?: Readonly<Record<string, string | undefined>>
}

interface BodyState {
  /** 当前 sidecar 会话里的 id（transform 会换）。 */
  readonly sidecarId: string
  /** B-Rep 面数（create/boolean/transform 的响应）。 */
  readonly faces: number
}

const SIDECAR_OP_NAMES: Readonly<Record<BooleanOp, string>> = {
  union: 'union',
  cut: 'difference',
  common: 'intersection',
}

/* ─────────────────────────── 字段读取（响应即协议） ─────────────────────────── */

// 响应字段读取（number / integer / bool / triples / bounds / mesh）集中在
// `protocol.ts`，与曲线/曲面/形状子内核共用；本文件只保留读**请求**参数的
// 校验（下面这些是 `solid-invalid-parameter`，与响应协议异常分开）。

function hasFiniteShape(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.length === 3 && value.every((item) => isFiniteNumber(item))
}

function requireVec3(value: unknown, field: string): Vec3 {
  if (!hasFiniteShape(value)) {
    throw solidError('solid-invalid-parameter', `${field} 必须是长度 3 的有限数值数组`, field)
  }
  return [value[0] as number, value[1] as number, value[2] as number]
}

function requireFinite(value: unknown, field: string): number {
  if (!isFiniteNumber(value)) {
    throw solidError('solid-invalid-parameter', `${field} 必须是有限数值`, field)
  }
  return value
}

function requirePositive(value: unknown, field: string, allowZero = false): number {
  const number = requireFinite(value, field)
  if (allowZero ? number < 0 : number <= 0) {
    throw solidError(
      'solid-invalid-parameter',
      `${field} 必须${allowZero ? '非负' : '大于 0'}（实际 ${number}）`,
      field,
    )
  }
  return number
}

function requireSize(spec: { readonly kind: string; readonly size: readonly number[] }, needed: number): number[] {
  const size = spec.size
  if (!Array.isArray(size) || size.length < needed) {
    throw solidError(
      'solid-invalid-parameter',
      `kind=${spec.kind} 需要至少 ${needed} 个 size 分量（收到 ${Array.isArray(size) ? size.length : '非数组'}）`,
      'size',
    )
  }
  const values: number[] = []
  for (let index = 0; index < needed; index += 1) {
    values.push(requireFinite(size[index], `size[${index}]`))
  }
  return values
}

function optionalPosition(spec: { readonly position?: Vec3 }, field = 'position'): Vec3 {
  return spec.position === undefined ? [0, 0, 0] : requireVec3(spec.position, field)
}

function isZeroVec3(value: Vec3): boolean {
  return value[0] === 0 && value[1] === 0 && value[2] === 0
}

function massOf(response: GeomModelResponse): MassProperties {
  return {
    volume: requireNumberField(response, 'volume'),
    area: requireNumberField(response, 'area'),
    centroid: requireVec3(response['centroid'], 'centroid'),
    bounds: requireBounds(response),
  }
}

/** 读 sidecar 进程 RSS（/proc；非 Linux 返回 0，不伪造数字）。 */
function processRssBytes(pid: number | undefined): number {
  if (pid === undefined || process.platform !== 'linux') return 0
  try {
    const status = readFileSync(`/proc/${String(pid)}/status`, 'utf8')
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)
    return match === null ? 0 : Number(match[1] ?? '0') * 1024
  } catch {
    return 0
  }
}

/**
 * geom-rs 后端的 `SolidKernel` 实现（Node-only）。
 *
 * 一个实例对应一个 `geom-sidecar --model` 会话；首次请求时才 spawn。
 * 进程崩溃/超时终止后，body 表随进程丢失（真实语义）——实现清空本地映射，
 * 旧 id 一律 `solid-body-not-found`，不会假装还能用。
 *
 * 同时实现 `GeoCurveKernel` / `GeoCurveSelfIntersectKernel` / `GeoSurfaceKernel` /
 * `GeoShapeKernel` / `GeoBrepKernel`，五个子内核复用同一个 `#session`（见
 * `extensions.ts`），因此 body 与曲线/曲面/形状/B-rep 的请求共享同一条串行
 * 队列，不会在 sidecar 里交错。
 */
export class GeomRustKernel
  implements
    SolidKernel,
    GeoCurveKernel,
    GeoCurveSelfIntersectKernel,
    GeoSurfaceKernel,
    GeoShapeKernel,
    GeoBrepKernel
{
  readonly #session: GeomModelSession
  readonly #curve: GeomCurveKernel
  readonly #surface: GeomSurfaceKernel
  readonly #shape: GeomShapeKernel
  readonly #brep: GeomBrepKernel
  readonly #bodies = new Map<BodyId, BodyState>()
  #sequence = 0
  #sidecarVersion: string | null = null
  #closed = false

  constructor(options: GeomRustKernelOptions = {}) {
    this.#session = new GeomModelSession({
      ...(options.binPath === undefined ? {} : { binPath: options.binPath }),
      ...(options.args === undefined ? {} : { args: options.args }),
      ...(options.framing === undefined ? {} : { framing: options.framing }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.startupTimeoutMs === undefined
        ? {}
        : { startupTimeoutMs: options.startupTimeoutMs }),
      ...(options.maxLineChars === undefined ? {} : { maxLineChars: options.maxLineChars }),
      ...(options.discovery === undefined ? {} : { discovery: options.discovery }),
      ...(options.env === undefined ? {} : { env: options.env }),
      // 进程一死，会话里的 id 表就没了：本地映射必须同时清空，否则旧 id 会
      // 被误发到新进程并得到 body-not-found（延迟一步、错误更难懂）。
      onExit: () => {
        this.#bodies.clear()
      },
    })
    // 四个子内核实例只持有同一个会话：它们自己无状态，id 由 sidecar 管理；
    // 曲线自交是 `GeoCurveKernel` 之上的可选接口，由同一个实例转发。
    this.#curve = new GeomCurveKernel(this.#session)
    this.#surface = new GeomSurfaceKernel(this.#session)
    this.#shape = new GeomShapeKernel(this.#session)
    this.#brep = new GeomBrepKernel(this.#session)
  }

  /** 后端标识：`geom-sidecar@<version>`（启动前 `unknown`；不是 OCCT 版本）。 */
  get version(): string {
    return `geom-sidecar@${this.#sidecarVersion ?? 'unknown'}`
  }

  /** 能力表（同步可读，不触发进程启动）。 */
  get capabilities(): KernelCapabilities {
    return geomKernelCapabilities(this.version)
  }

  /* ─────────────────────────── 生命周期 ─────────────────────────── */

  async status(): Promise<SolidKernelStatus> {
    return this.#call(async () => {
      const response = await this.#request({ op: 'status' })
      this.#sidecarVersion = typeof response['version'] === 'string' ? response['version'] : null
      const bodies = requireIntegerField(response, 'bodies')
      return {
        version: this.version,
        // geom-rs 是进程内 Rust 内核，没有 wasm 线性内存；两个数字如实报 0，
        // 不拿 sidecar RSS 充当 wasm heap。
        wasmBytes: 0,
        memory: {
          heapBytes: 0,
          rssBytes: processRssBytes(this.#session.pid),
        },
        bodies,
        bodyIds: [...this.#bodies.keys()],
        loadMs: this.#session.loadMs,
      }
    })
  }

  /**
   * 关闭内核：发 `close`、等进程退出（缺省 1s 宽限后 SIGKILL）。
   *
   * 之后所有操作（含 `status`）都以 `solid-kernel-unavailable` 拒绝。
   */
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#bodies.clear()
    await this.#session.close()
  }

  /* ─────────────────────────── 建体 / 布尔 / 变换 ─────────────────────────── */

  async create(spec: GeomKernelCreateBodySpec): Promise<CreateBodyResult> {
    return this.#call(async () => {
      const mapped = this.#createParams(spec)
      const bodyId = this.#nextBodyId()
      const response = await this.#request({
        op: 'create',
        id: bodyId,
        kind: mapped.kind,
        params: mapped.params,
      })
      const faces = requireIntegerField(response, 'faces')
      try {
        const mass = await this.#massOf(bodyId)
        this.#bodies.set(bodyId, { sidecarId: bodyId, faces })
        return { bodyId, mass, faceCount: faces }
      } catch (error) {
        // 建体已经在 sidecar 里占了一个 id：补一次 dispose，避免失败路径泄漏。
        await this.#request({ op: 'dispose', id: bodyId }).catch(() => undefined)
        throw error
      }
    })
  }

  async boolean(op: BooleanOp, a: BodyId, b: BodyId): Promise<BooleanResult> {
    return this.#call(async () => {
      if (!(BOOLEAN_OPS as readonly string[]).includes(op)) {
        throw solidError(
          'solid-invalid-parameter',
          `未知布尔运算：${String(op)}（可选 ${BOOLEAN_OPS.join(' / ')}）`,
          'op',
        )
      }
      const left = this.#requireBody(a)
      const right = this.#requireBody(b)
      const bodyId = this.#nextBodyId()
      const response = await this.#request({
        op: SIDECAR_OP_NAMES[op],
        id: bodyId,
        a: left.sidecarId,
        b: right.sidecarId,
      })
      const faces = requireIntegerField(response, 'faces')
      try {
        const mass = await this.#massOf(bodyId)
        this.#bodies.set(bodyId, { sidecarId: bodyId, faces })
        return { bodyId, mass, faceCount: faces }
      } catch (error) {
        await this.#request({ op: 'dispose', id: bodyId }).catch(() => undefined)
        throw error
      }
    })
  }

  async transform(spec: TransformSpec): Promise<TransformResult> {
    return this.#call(async () => {
      const state = this.#requireBody(spec.bodyId)
      const steps = this.#transformSteps(spec)
      const created: string[] = []
      let current = state.sidecarId
      let faces = state.faces
      try {
        for (const step of steps) {
          const nextId = this.#nextSidecarId()
          const response = await this.#request({
            op: 'transform',
            id: nextId,
            source: current,
            ...step,
          })
          faces = requireIntegerField(response, 'faces')
          created.push(nextId)
          current = nextId
        }
        const mass = await this.#massOf(current)
        // 成功后才换映射并释放旧 id：中途失败时旧 body 仍然可用。
        this.#bodies.set(spec.bodyId, { sidecarId: current, faces })
        if (current !== state.sidecarId) {
          for (const id of [state.sidecarId, ...created.slice(0, -1)]) {
            await this.#request({ op: 'dispose', id }).catch(() => undefined)
          }
        }
        return { bodyId: spec.bodyId, mass, faceCount: faces }
      } catch (error) {
        for (const id of created) {
          await this.#request({ op: 'dispose', id }).catch(() => undefined)
        }
        throw error
      }
    })
  }

  /* ─────────────────────────── 网格 / 查询 ─────────────────────────── */

  async tessellate(bodyId: BodyId, options?: TessellationOptions): Promise<TessellationResult> {
    return this.#call(async () => {
      const state = this.#requireBody(bodyId)
      const resolved = resolveTessellationOptions(options)
      if (!resolved.ok) throw resolved.error
      const response = await this.#request({
        op: 'tessellate',
        id: state.sidecarId,
        deflection: resolved.value.chord,
        angle: resolved.value.angle,
        flat: true,
      })
      const mesh = readMesh(response)
      const issues = validateMesh(mesh, state.faces)
      if (issues.length > 0) {
        const first = issues[0]
        throw solidError(
          'solid-invalid-mesh',
          `geom-sidecar 网格结构不自洽：${first?.message ?? '未知问题'}`,
          first?.field,
        )
      }
      return {
        mesh,
        faceCount: state.faces,
        triangleCount: mesh.indices.length / 3,
      }
    })
  }

  async query(bodyId: BodyId, query: SolidQuery): Promise<SolidQueryResult> {
    return this.#call(async () => {
      const state = this.#requireBody(bodyId)
      if (query.kind === 'ray') {
        // 零方向是参数错误，不是"没命中"——与 wasm/native 的 `assertQuerySpec` 同口径。
        const origin = requireVec3(query.ray.origin, 'query.ray.origin')
        const direction = requireVec3(query.ray.direction, 'query.ray.direction')
        if (Math.hypot(direction[0], direction[1], direction[2]) <= 0) {
          throw solidError(
            'solid-invalid-parameter',
            'query.ray.direction 不能是零向量',
            'query.ray.direction',
          )
        }
        const response = await this.#request({
          op: 'body.raycast',
          id: state.sidecarId,
          origin,
          direction,
        })
        return { kind: 'ray', hit: readRayHit(response) }
      }
      const response = await this.#request({ op: 'query', id: state.sidecarId })
      switch (query.kind) {
        case 'mass': {
          // sidecar 不提供惯性矩阵（inertia 是契约可选字段，省略而不是填 0）。
          return { kind: 'mass', mass: massOf(response) }
        }
        case 'bbox':
          return { kind: 'bbox', bounds: requireBounds(response) }
        case 'valid':
          return { kind: 'valid', valid: requireBooleanField(response, 'valid') }
      }
    })
  }

  /* ─────────────────────────── IO（本阶段不绑定） ─────────────────────────── */

  async import(format: ImportFormat, _bytes: Uint8Array): Promise<ImportResult> {
    this.#requireOpen()
    if (!(IMPORT_FORMATS as readonly string[]).includes(format)) {
      throw solidError(
        'solid-unsupported-format',
        `不支持的导入格式：${String(format)}（本期 step / iges / brep；STL 只导出）。`,
        'format',
      )
    }
    throw solidError(
      'solid-kernel-unavailable',
      `geom 后端本阶段未绑定 import（${format}）：geom-sidecar --model 没有 STEP/IGES/BREP 导入 op；` +
        '几何导入请用 wasm 或 native 后端。',
      'format',
    )
  }

  async export(bodyId: BodyId, format: IoFormat): Promise<ExportResult> {
    this.#requireOpen()
    if (!(IO_FORMATS as readonly string[]).includes(format)) {
      throw solidError(
        'solid-invalid-parameter',
        `未知导出格式：${String(format)}（可选 ${IO_FORMATS.join(' / ')}）`,
        'format',
      )
    }
    throw solidError(
      'solid-kernel-unavailable',
      `geom 后端本阶段未绑定 export（${format}，body=${bodyId}）：geom-sidecar --model 没有导出 op；` +
        '几何导出请用 wasm 或 native 后端。',
      'format',
    )
  }

  /* ─────────────────── 曲线 / 曲面 / 形状子内核（复用同一会话） ─────────────────── */

  async createGeoCurve(spec: GeoCurveSpec): Promise<GeoCurveInfo> {
    this.#requireOpen()
    return this.#curve.createGeoCurve(spec)
  }

  async createGeoNurbsCurve(spec: GeoNurbsCurveSpec): Promise<GeoCurveInfo> {
    this.#requireOpen()
    return this.#curve.createGeoNurbsCurve(spec)
  }

  async readGeoCurveControlPoints(
    curveId: GeoCurveId,
  ): Promise<GeoCurveControlPoints | null> {
    this.#requireOpen()
    return this.#curve.readGeoCurveControlPoints(curveId)
  }

  async setGeoCurvePoles(
    curveId: GeoCurveId,
    edits: readonly GeoCurvePoleEdit[],
  ): Promise<GeoCurveInfo> {
    this.#requireOpen()
    return this.#curve.setGeoCurvePoles(curveId, edits)
  }

  async setGeoCurveWeights(
    curveId: GeoCurveId,
    edits: readonly GeoCurveWeightEdit[],
  ): Promise<GeoCurveInfo> {
    this.#requireOpen()
    return this.#curve.setGeoCurveWeights(curveId, edits)
  }

  async insertGeoCurveKnot(
    curveId: GeoCurveId,
    u: number,
    times?: number,
  ): Promise<GeoCurveKnotEditResult> {
    this.#requireOpen()
    return this.#curve.insertGeoCurveKnot(curveId, u, times)
  }

  async removeGeoCurveKnot(
    curveId: GeoCurveId,
    index: number,
    times?: number,
  ): Promise<GeoCurveKnotEditResult> {
    this.#requireOpen()
    return this.#curve.removeGeoCurveKnot(curveId, index, times)
  }

  async disposeGeoCurve(curveId: GeoCurveId): Promise<boolean> {
    this.#requireOpen()
    return this.#curve.disposeGeoCurve(curveId)
  }

  async tessellateGeoCurve(
    curveId: GeoCurveId,
    options?: GeoCurveTessellationOptions,
  ): Promise<GeoCurveTessellation> {
    this.#requireOpen()
    return this.#curve.tessellateGeoCurve(curveId, options)
  }

  async projectPointToGeoCurve(
    curveId: GeoCurveId,
    point: Vec3,
  ): Promise<GeoCurveProjection | null> {
    this.#requireOpen()
    return this.#curve.projectPointToGeoCurve(curveId, point)
  }

  async intersectGeoCurves(a: GeoCurveId, b: GeoCurveId): Promise<GeoCurveIntersection[]> {
    this.#requireOpen()
    return this.#curve.intersectGeoCurves(a, b)
  }

  async selfIntersectGeoCurve(
    curveId: GeoCurveId,
    options?: { tolerance?: number },
  ): Promise<{
    points: readonly GeoCurveSelfIntersectPoint[]
    warnings: readonly string[]
  }> {
    this.#requireOpen()
    return this.#curve.selfIntersectGeoCurve(curveId, options)
  }

  async divideGeoCurve(
    curveId: GeoCurveId,
    request: GeoCurveDivideRequest,
  ): Promise<GeoCurveDivision> {
    this.#requireOpen()
    return this.#curve.divideGeoCurve(curveId, request)
  }

  async splitGeoCurve(
    curveId: GeoCurveId,
    parameters: readonly number[],
  ): Promise<GeoCurveSegment[]> {
    this.#requireOpen()
    return this.#curve.splitGeoCurve(curveId, parameters)
  }

  async trimGeoCurve(
    curveId: GeoCurveId,
    start: number,
    end: number,
  ): Promise<GeoCurveSegment> {
    this.#requireOpen()
    return this.#curve.trimGeoCurve(curveId, start, end)
  }

  async offsetGeoCurve(curveId: GeoCurveId, distance: number): Promise<GeoCurveInfo> {
    this.#requireOpen()
    return this.#curve.offsetGeoCurve(curveId, distance)
  }

  async createGeoSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo> {
    this.#requireOpen()
    return this.#surface.createGeoSurface(spec)
  }

  async tessellateGeoSurface(
    surfaceId: GeoSurfaceId,
    options?: TessellationOptions,
  ): Promise<GeoSurfaceTessellation> {
    this.#requireOpen()
    return this.#surface.tessellateGeoSurface(surfaceId, options)
  }

  async disposeGeoSurface(surfaceId: GeoSurfaceId): Promise<boolean> {
    this.#requireOpen()
    return this.#surface.disposeGeoSurface(surfaceId)
  }

  async createGeoShape(spec: GeoShapeSpec): Promise<GeoShapeInfo> {
    this.#requireOpen()
    return this.#shape.createGeoShape(spec)
  }

  async updateGeoShape(shapeId: GeoShapeId, spec: GeoShapeSpec): Promise<GeoShapeInfo> {
    this.#requireOpen()
    return this.#shape.updateGeoShape(shapeId, spec)
  }

  async tessellateGeoShape(
    shapeId: GeoShapeId,
    options?: TessellationOptions,
  ): Promise<GeoShapeTessellation> {
    this.#requireOpen()
    return this.#shape.tessellateGeoShape(shapeId, options)
  }

  async raycastGeoShape(shapeId: GeoShapeId, ray: SolidRay): Promise<GeoShapeRayHit | null> {
    this.#requireOpen()
    return this.#shape.raycastGeoShape(shapeId, ray)
  }

  async disposeGeoShape(shapeId: GeoShapeId): Promise<boolean> {
    this.#requireOpen()
    return this.#shape.disposeGeoShape(shapeId)
  }

  /* ─────────────────── B-rep 编辑 / 快照子内核（复用同一会话） ─────────────────── */

  async applyGeoBrep(op: GeoBrepOp): Promise<GeoBrepResult> {
    this.#requireOpen()
    return this.#brep.applyGeoBrep(op)
  }

  async sewGeoSurfaces(
    surfaceIds: readonly GeoSurfaceId[],
    tolerance?: number,
  ): Promise<GeoBrepResult> {
    this.#requireOpen()
    return this.#brep.sewGeoSurfaces(surfaceIds, tolerance)
  }

  async trimGeoSurface(
    surfaceId: GeoSurfaceId,
    plane: GeoTrimPlane,
  ): Promise<GeoBrepResult> {
    this.#requireOpen()
    return this.#brep.trimGeoSurface(surfaceId, plane)
  }

  async trimGeoSurfaceByCurves(
    surfaceId: GeoSurfaceId,
    cutters: readonly GeoTrimCurveCutter[],
    keep: GeoTrimCurveKeep,
  ): Promise<GeoBrepResult> {
    this.#requireOpen()
    return this.#brep.trimGeoSurfaceByCurves(surfaceId, cutters, keep)
  }

  async buildGeoSurfaceChain(steps: readonly GeoBrepChainStep[]): Promise<GeoBrepResult> {
    this.#requireOpen()
    return this.#brep.buildGeoSurfaceChain(steps)
  }

  async captureGeoBrep(brepId: string): Promise<GeoBrepSnapshot> {
    this.#requireOpen()
    return this.#brep.captureGeoBrep(brepId)
  }

  async captureGeoSurface(surfaceId: GeoSurfaceId): Promise<GeoBrepSnapshot> {
    this.#requireOpen()
    return this.#brep.captureGeoSurface(surfaceId)
  }

  async captureGeoBrepFace(brepId: string, faceId: number): Promise<GeoBrepSnapshot> {
    this.#requireOpen()
    return this.#brep.captureGeoBrepFace(brepId, faceId)
  }

  async captureGeoBrepFaces(
    brepId: string,
    faceIds: readonly number[],
  ): Promise<GeoBrepSnapshot> {
    this.#requireOpen()
    return this.#brep.captureGeoBrepFaces(brepId, faceIds)
  }

  async restoreGeoBrep(snapshot: GeoBrepSnapshot): Promise<GeoBrepResult> {
    this.#requireOpen()
    return this.#brep.restoreGeoBrep(snapshot)
  }

  async tessellateGeoBrep(
    brepId: string,
    options?: TessellationOptions,
  ): Promise<GeoSurfaceTessellation> {
    this.#requireOpen()
    return this.#brep.tessellateGeoBrep(brepId, options)
  }

  async disposeGeoBrep(brepId: string): Promise<boolean> {
    this.#requireOpen()
    return this.#brep.disposeGeoBrep(brepId)
  }

  /* ─────────────────────────── 释放 ─────────────────────────── */

  async dispose(bodyId: BodyId): Promise<boolean> {
    return this.#call(async () => {
      const state = this.#bodies.get(bodyId)
      if (state === undefined) return false
      const response = await this.#request({ op: 'dispose', id: state.sidecarId })
      this.#bodies.delete(bodyId)
      return response['freed'] === true
    })
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  #requireOpen(): void {
    if (this.#closed) {
      throw solidError('solid-kernel-unavailable', 'geom 内核已关闭；请创建新的内核实例。')
    }
  }

  async #call<T>(operation: () => Promise<T>): Promise<T> {
    this.#requireOpen()
    try {
      return await operation()
    } catch (error) {
      if (isSolidKernelError(error)) throw error
      throw errorFromUnknown(error, 'solid-operation-failed', 'geom 内核操作失败')
    }
  }

  async #request(fields: Record<string, unknown>): Promise<GeomModelResponse> {
    return this.#session.request(fields)
  }

  #requireBody(bodyId: string): BodyState {
    const state = this.#bodies.get(bodyId)
    if (state === undefined) {
      throw solidError('solid-body-not-found', `body 不存在或已 dispose：${bodyId}`, 'bodyId')
    }
    return state
  }

  #nextBodyId(): BodyId {
    this.#sequence += 1
    return `geom-body-${this.#sequence}`
  }

  #nextSidecarId(): string {
    this.#sequence += 1
    return `geom-xform-${this.#sequence}`
  }

  async #massOf(sidecarId: string): Promise<MassProperties> {
    const response = await this.#request({ op: 'query', id: sidecarId })
    return massOf(response)
  }

  /** 契约 spec → sidecar 的 kind/params（含 box 原点修正与 torus 扩展）。 */
  #createParams(spec: GeomKernelCreateBodySpec): {
    readonly kind: string
    readonly params: Record<string, unknown>
  } {
    const kind = spec.kind
    switch (kind) {
      case 'box': {
        const [dx, dy, dz] = requireSize(spec, 3) as [number, number, number]
        const position = optionalPosition(spec)
        // 契约 box 从原点起；sidecar box_solid 以 center 为中心。
        return {
          kind: 'box',
          params: {
            center: [position[0] + dx / 2, position[1] + dy / 2, position[2] + dz / 2],
            size: [requirePositive(dx, 'size[0]'), requirePositive(dy, 'size[1]'), requirePositive(dz, 'size[2]')],
          },
        }
      }
      case 'cylinder': {
        const [radius, height] = requireSize(spec, 2) as [number, number]
        return {
          kind: 'cylinder',
          params: {
            base: optionalPosition(spec),
            radius: requirePositive(radius, 'size[0]'),
            height: requirePositive(height, 'size[1]'),
          },
        }
      }
      case 'cone': {
        const [radius1, radius2, height] = requireSize(spec, 3) as [number, number, number]
        const r1 = requirePositive(radius1, 'size[0]')
        const r2 = requirePositive(radius2, 'size[1]', true)
        const h = requirePositive(height, 'size[2]')
        if (r2 !== 0 && r2 !== r1) {
          throw solidError(
            'solid-invalid-parameter',
            `geom 后端不支持圆台（cone size[1]=${r2} 必须为 0 或等于 size[0]=${r1}）；` +
              'geom-sidecar --model 的 cone 只有单一 radius（尖锥），请拆分建体或换后端。',
            'size[1]',
          )
        }
        if (r2 === r1) {
          // 上下半径相等 = 圆柱；映射到 cylinder_solid，几何上等价。
          return {
            kind: 'cylinder',
            params: { base: optionalPosition(spec), radius: r1, height: h },
          }
        }
        return {
          kind: 'cone',
          params: { base: optionalPosition(spec), radius: r1, height: h },
        }
      }
      case 'sphere': {
        throw solidError(
          'solid-invalid-parameter',
          'geom 后端不支持 sphere：geom-sidecar --model 的 create 只支持 box / cylinder / cone / torus；' +
            '需要球体请用 wasm 或 native 后端。',
          'kind',
        )
      }
      case 'torus': {
        const [major, minor] = requireSize(spec, 2) as [number, number]
        const majorRadius = requirePositive(major, 'size[0]')
        const minorRadius = requirePositive(minor, 'size[1]')
        if (minorRadius >= majorRadius) {
          throw solidError(
            'solid-invalid-parameter',
            `torus 的 size[1]（minorRadius=${minorRadius}）必须小于 size[0]（majorRadius=${majorRadius}）`,
            'size[1]',
          )
        }
        return {
          kind: 'torus',
          params: {
            center: optionalPosition(spec),
            majorRadius,
            minorRadius,
          },
        }
      }
      default:
        throw solidError(
          'solid-invalid-parameter',
          `未知的基本体 kind：${String(kind)}（geom 支持 box / cylinder / cone / torus；sphere 明确不支持）`,
          'kind',
        )
    }
  }

  /**
   * 契约 transform → 一到三步 sidecar transform。
   *
   * 顺序固定为「先 scale、再 rotate（绕 center）、最后 translate」：
   * - center 为原点：一步下发（sidecar 的顺序本来就是 scale → rotate → translate）；
   * - center 非原点：`rotate(c)` 等价于 `translate(-c) → rotate → translate(+c)`，
   *   拆成多步；每步都产生新的 sidecar id，成功后统一释放旧 id。
   */
  #transformSteps(spec: TransformSpec): Record<string, unknown>[] {
    const translate = spec.translate === undefined ? undefined : requireVec3(spec.translate, 'translate')
    const scale = spec.scale === undefined ? undefined : requireFinite(spec.scale, 'scale')
    const rotate =
      spec.rotate === undefined
        ? undefined
        : {
            axis: requireVec3(spec.rotate.axis, 'rotate.axis'),
            angle: requireFinite(spec.rotate.angle, 'rotate.angle'),
            center:
              spec.rotate.center === undefined
                ? ([0, 0, 0] as Vec3)
                : requireVec3(spec.rotate.center, 'rotate.center'),
          }
    if (rotate !== undefined && isZeroVec3(rotate.axis)) {
      throw solidError('solid-invalid-parameter', 'rotate.axis 不能是零向量', 'rotate.axis')
    }
    if (translate === undefined && scale === undefined && rotate === undefined) {
      throw solidError(
        'solid-invalid-parameter',
        'transform 至少需要 translate / rotate / scale 之一',
        'transform',
      )
    }
    if (scale === 0) {
      // 提前给出稳定错误（sidecar 也会报 invalid-parameter + transform.degenerate）。
      throw solidError('solid-invalid-parameter', 'scale 不能为 0（退化变换）', 'scale')
    }
    if (rotate !== undefined && !isZeroVec3(rotate.center)) {
      const center = rotate.center
      const steps: Record<string, unknown>[] = []
      if (scale !== undefined && scale !== 1) steps.push({ scale })
      steps.push({ translate: [-center[0], -center[1], -center[2]] })
      const total = translate ?? [0, 0, 0]
      steps.push({
        rotate: { axis: rotate.axis, angleRad: rotate.angle },
        translate: [center[0] + total[0], center[1] + total[1], center[2] + total[2]],
      })
      return steps
    }
    const step: Record<string, unknown> = {}
    if (scale !== undefined && scale !== 1) step['scale'] = scale
    if (rotate !== undefined) step['rotate'] = { axis: rotate.axis, angleRad: rotate.angle }
    if (translate !== undefined) step['translate'] = translate
    // scale === 1 且没有 translate/rotate：空变换，不向 sidecar 发请求（它要求
    // 至少一个分量），直接按当前几何返回。
    return Object.keys(step).length === 0 ? [] : [step]
  }
}

/**
 * `SolidKernelFactory` 实现：返回懒启动的 {@link GeomRustKernel}。
 *
 * 与 wasm / NATIVE 的工厂同一语义：`create()` 不 spawn 进程，第一次请求才
 * 解析二进制并启动；失败以契约错误返回，不回退到别的后端。
 */
export class GeomRustKernelFactory implements SolidKernelFactory {
  readonly name = 'geom-rust'
  readonly #options: GeomRustKernelOptions

  constructor(options: GeomRustKernelOptions = {}) {
    this.#options = options
  }

  async create(): Promise<GeomRustKernel> {
    return new GeomRustKernel(this.#options)
  }
}

export { GEOM_SIDECAR_BIN_ENV }
