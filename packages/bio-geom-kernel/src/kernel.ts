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
 * | `query` | mass / bbox / valid（ray 未绑定，明确拒绝） |
 * | `import` / `export` | **本阶段不绑定**：明确 `solid-kernel-unavailable` |
 * | `dispose` / `close` / `status` | 支持 |
 *
 * 能力表见 `bio-solid` 的 `geomKernelCapabilities`：`brep:true`、`curve` /
 * `surface:false`、高级能力全 false。曲线/曲面/IO 的"假成功"比"不可用"更糟，
 * 所以这些入口全部显式报错。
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
  ImportFormat,
  ImportResult,
  IoFormat,
  KernelCapabilities,
  MassProperties,
  MeshData,
  PrimitiveKind,
  SolidBBox,
  SolidKernel,
  SolidKernelFactory,
  SolidKernelStatus,
  SolidQuery,
  SolidQueryResult,
  TessellationOptions,
  TessellationResult,
  TransformResult,
  TransformSpec,
  Vec3,
} from '@building-in-one/bio-solid'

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

function protocolError(message: string, field?: string) {
  return solidError('solid-operation-failed', `geom-sidecar 响应异常：${message}`, field)
}

function requireNumberField(response: GeomModelResponse, field: string): number {
  const value = response[field]
  if (!isFiniteNumber(value)) throw protocolError(`缺少有限数值字段 ${field}`, field)
  return value
}

function requireIntegerField(response: GeomModelResponse, field: string): number {
  const value = requireNumberField(response, field)
  if (!Number.isInteger(value) || value < 0) throw protocolError(`${field} 必须是非负整数`, field)
  return value
}

function requireBooleanField(response: GeomModelResponse, field: string): boolean {
  const value = response[field]
  if (typeof value !== 'boolean') throw protocolError(`缺少布尔字段 ${field}`, field)
  return value
}

function requireNumberTriples(response: GeomModelResponse, field: string): number[][] {
  const value = response[field]
  if (!Array.isArray(value)) throw protocolError(`${field} 必须是数组`, field)
  const triples: number[][] = []
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index]
    if (!Array.isArray(item) || item.length !== 3) {
      throw protocolError(`${field}[${index}] 必须是长度 3 的数值数组`, `${field}[${index}]`)
    }
    const triple: number[] = []
    for (let axis = 0; axis < 3; axis += 1) {
      const component: unknown = item[axis]
      if (!isFiniteNumber(component)) {
        throw protocolError(`${field}[${index}][${axis}] 必须是有限数值`, `${field}[${index}]`)
      }
      triple.push(component)
    }
    triples.push(triple)
  }
  return triples
}

function requireIndexTriples(response: GeomModelResponse, field: string): number[][] {
  const value = response[field]
  if (!Array.isArray(value)) throw protocolError(`${field} 必须是数组`, field)
  const triples: number[][] = []
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index]
    if (!Array.isArray(item) || item.length !== 3) {
      throw protocolError(`${field}[${index}] 必须是长度 3 的下标数组`, `${field}[${index}]`)
    }
    const triple: number[] = []
    for (let corner = 0; corner < 3; corner += 1) {
      const component: unknown = item[corner]
      if (!isFiniteNumber(component) || !Number.isInteger(component) || component < 0) {
        throw protocolError(
          `${field}[${index}][${corner}] 必须是非负整数`,
          `${field}[${index}]`,
        )
      }
      triple.push(component)
    }
    triples.push(triple)
  }
  return triples
}

function requireBounds(response: GeomModelResponse): SolidBBox {
  const value = response['bounds']
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError('缺少 bounds 对象', 'bounds')
  }
  const record = value as { min?: unknown; max?: unknown }
  return { min: requireVec3(record.min, 'bounds.min'), max: requireVec3(record.max, 'bounds.max') }
}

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
 */
export class GeomRustKernel implements SolidKernel {
  readonly #session: GeomModelSession
  readonly #bodies = new Map<BodyId, BodyState>()
  #sequence = 0
  #sidecarVersion: string | null = null
  #closed = false

  constructor(options: GeomRustKernelOptions = {}) {
    this.#session = new GeomModelSession({
      ...(options.binPath === undefined ? {} : { binPath: options.binPath }),
      ...(options.args === undefined ? {} : { args: options.args }),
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
      })
      const positions = flattenTriples(requireNumberTriples(response, 'positions'))
      const normals = flattenTriples(requireNumberTriples(response, 'normals'))
      const indices = flattenIndexTriples(requireIndexTriples(response, 'indices'))
      const faceOfTriangleRaw = response['faceOfTriangle']
      if (!Array.isArray(faceOfTriangleRaw)) {
        throw protocolError('缺少 faceOfTriangle 数组', 'faceOfTriangle')
      }
      const faceOfTriangle = new Uint32Array(faceOfTriangleRaw.length)
      for (let index = 0; index < faceOfTriangleRaw.length; index += 1) {
        const value: unknown = faceOfTriangleRaw[index]
        if (!isFiniteNumber(value) || !Number.isInteger(value) || value < 0) {
          throw protocolError(`faceOfTriangle[${index}] 必须是非负整数`, 'faceOfTriangle')
        }
        faceOfTriangle[index] = value
      }
      const mesh: MeshData = { positions, normals, indices, faceOfTriangle, edges: [] }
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
        triangleCount: indices.length / 3,
      }
    })
  }

  async query(bodyId: BodyId, query: SolidQuery): Promise<SolidQueryResult> {
    return this.#call(async () => {
      const state = this.#requireBody(bodyId)
      if (query.kind === 'ray') {
        throw solidError(
          'solid-kernel-unavailable',
          'geom 后端未绑定射线查询（geom-sidecar --model 没有 ray op）；' +
            '需要拾取请用 wasm 或 native 后端。',
          'ray',
        )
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

function flattenTriples(triples: readonly (readonly number[])[]): Float32Array {
  const flat = new Float32Array(triples.length * 3)
  for (let index = 0; index < triples.length; index += 1) {
    const triple = triples[index]
    if (triple === undefined) continue
    flat[index * 3] = triple[0] as number
    flat[index * 3 + 1] = triple[1] as number
    flat[index * 3 + 2] = triple[2] as number
  }
  return flat
}

function flattenIndexTriples(triples: readonly (readonly number[])[]): Uint32Array {
  const flat = new Uint32Array(triples.length * 3)
  for (let index = 0; index < triples.length; index += 1) {
    const triple = triples[index]
    if (triple === undefined) continue
    flat[index * 3] = triple[0] as number
    flat[index * 3 + 1] = triple[1] as number
    flat[index * 3 + 2] = triple[2] as number
  }
  return flat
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
