/**
 * 原生 `femrs --sidecar` 后端（协议 v2）。
 *
 * S1 实现范围：把模型程序分块发给 sidecar、执行 `linear` 求解、按列名重建
 * `FemrsStaticResult`；缺失的必要列显式失败，可选列缺失时**不补 0**（按字段缺省）。
 * 其余分析类型即使在握手能力里声明，也先在 Bio 侧回退（`auto`）或显式失败
 * （`native`）——它们的 native 结果重建属于 S2，不在本切片里假装支持。
 *
 * 派生查询（`solidStresses` / `tensionMembraneResults`）在 S1 的 native 路径上
 * 尚未实现：模型需要它们时由能力需求路由到 WASM，或显式失败。
 */

import {
  FemrsBackendError,
  FemrsQueryUnavailableError,
  createModelRecorder,
} from './backend.ts'
import type {
  FemrsBackend,
  FemrsBackendInfo,
  FemrsBackendModel,
  FemrsBackendStagedModel,
  FemrsCapabilities,
  FemrsOp,
  FemrsQueryOutcome,
  FemrsQueryRequest,
  FemrsSolveOutcome,
  FemrsSolveRequest,
} from './backend.ts'
import type { FemrsStaticResult } from './module.ts'
import { FemrsSidecarV2Client } from './sidecar-v2-client.ts'
import {
  FemrsSidecarV2ProtocolError,
  FemrsSidecarV2RemoteError,
} from './sidecar-v2-protocol.ts'
import type { FemrsV2ResultOpen, FemrsV2WireOp } from './sidecar-v2-protocol.ts'
import type { FemrsSidecarV2ClientOptions } from './sidecar-v2-client.ts'

/** S1：Bio 侧当前能从协议结果重建的分析类型。 */
const NATIVE_RESULT_ANALYSES: readonly string[] = ['linear']
/**
 * S1 原生路径承诺的元素面（设计文档 §5.3）：`frame3d`（完整尾参）、`shell4`
 * （含密度 / 压力）、`link`。其它元素（实体、三角壳、共旋、纯板膜、张拉膜、
 * 拉索）即使服务端声明能力，也先在 Bio 侧不路由到 native（S3 再逐项开）。
 */
const NATIVE_RESULT_ELEMENTS: readonly string[] = ['frame3d', 'shell4', 'link']

/**
 * `FemrsOp` → 协议 v2 命名参数名（与 `FemrsModel` 方法参数顺序一一对应）。
 *
 * 参数名直接沿用 `module.ts` 的 `FemrsModel` 签名；线协议示例（设计文档 §3.6）
 * 也用 camelCase 命名参数。未列出的 op 在 native 路径上显式 `unsupported_feature`。
 */
const FEMRS_OP_ARG_NAMES: Readonly<Record<string, readonly string[]>> = {
  addNode: ['id', 'x', 'y', 'z'],
  addNodalMass: ['node', 'comp', 'mass'],
  addTruss: ['id', 'n1', 'n2', 'e', 'a'],
  addCable: ['id', 'n1', 'n2', 'e', 'a', 'eps0', 'density'],
  addFrame3D: [
    'id', 'n1', 'n2', 'e', 'a', 'iy', 'iz', 'j', 'hinge1', 'hinge2',
    'udlY', 'udlZ', 'density', 'nu', 'asY', 'asZ', 'iyz',
    'oiX', 'oiY', 'oiZ', 'ojX', 'ojY', 'ojZ', 'releaseI', 'releaseJ',
  ],
  setFrameLoad: ['id', 'comp', 'q1', 'q2'],
  setElementTemperature: ['id', 'dtUniform', 'dtGradient', 'alpha'],
  setElementInitialStrain: ['id', 'eps0'],
  setElementInitialStrain2D: ['id', 'ex', 'ey', 'gxy'],
  setFrameSectionDepth: ['id', 'depth'],
  addFrame3DPlastic: [
    'id', 'n1', 'n2', 'e', 'a', 'iy', 'iz', 'j', 'nu',
    'myI', 'mzI', 'myJ', 'mzJ', 'alpha',
  ],
  addFrame3DCorotational: [
    'id', 'n1', 'n2', 'e', 'a', 'iy', 'iz', 'j', 'hinge1', 'hinge2',
    'udlY', 'udlZ', 'density', 'nu', 'asY', 'asZ', 'iyz',
    'oiX', 'oiY', 'oiZ', 'ojX', 'ojY', 'ojZ',
  ],
  addTrussCorotational: ['id', 'n1', 'n2', 'e', 'a', 'density'],
  addShell3: ['id', 'nodes', 'e', 'nu', 'thickness'],
  addShell4: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  addHex8: ['id', 'nodes', 'e', 'nu', 'density'],
  addHex8TL: ['id', 'nodes', 'e', 'nu', 'density'],
  addHex8J2: ['id', 'nodes', 'e', 'nu', 'fy', 'h', 'density'],
  addTet4: ['id', 'nodes', 'e', 'nu', 'density'],
  setHex8FacePressure: ['id', 'face', 'q'],
  setTet4FacePressure: ['id', 'face', 'q'],
  setSolidTemperature: ['id', 'dtUniform', 'alpha'],
  addMPC: ['slave_node', 'slave_comp', 'master_nodes', 'master_comps', 'coefs', 'rhs'],
  addPlate4: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  addMembrane4: ['id', 'nodes', 'e', 'nu', 'thickness', 'density'],
  addPlate3: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  addMembrane3: ['id', 'nodes', 'e', 'nu', 'thickness', 'density'],
  addPlate3Corotational: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  addMembrane3Corotational: ['id', 'nodes', 'e', 'nu', 'thickness', 'density'],
  addPlate4Corotational: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  addMembrane4Corotational: ['id', 'nodes', 'e', 'nu', 'thickness', 'density'],
  addTensionMembrane4: [
    'id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure',
    'prestrainX', 'prestrainY', 'prestrainXY',
  ],
  addShell4Corotational: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  setShellMembraneLoad: ['id', 'q1', 'q2'],
  addLink: ['id', 'n1', 'n2', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6'],
  setNodeAxes: ['node', 'axes'],
  fixNode: ['node', 'comps'],
  setConstraint: ['node', 'comp', 'value'],
  prescribeNode: ['node', 'comp', 'value'],
  addSpring: ['node', 'comp', 'k'],
  addLoad: ['node', 'comp', 'value'],
  addPattern: ['node', 'comp', 'kind', 'a', 'b', 'c'],
  addPatternTable: ['node', 'comp', 'times', 'values'],
  setGroundMotion: ['comp', 'kind', 'a', 'b', 'c'],
  setGroundMotionTable: ['comp', 'times', 'values'],
}

/** 求解调用 → 协议 `solve.options`（只映射 S1 支持的分析）。 */
function optionsOf(call: FemrsSolveRequest['call']): Readonly<Record<string, unknown>> {
  switch (call.analysis) {
    case 'linear':
      return call.gravity === undefined ? {} : { gravity: call.gravity }
    case 'modal':
    case 'buckling':
      return { numModes: call.numModes }
    case 'p-delta':
      return { maxIter: call.maxIter, tol: call.tolerance }
    case 'nonlinear-static':
      return { loadSteps: call.loadSteps, maxIter: call.maxIter, tol: call.tolerance }
    case 'arc-length':
      return {
        maxSteps: call.maxSteps,
        maxIter: call.maxIter,
        tol: call.tolerance,
        psi: call.psi,
      }
    case 'time-history':
      return {
        dt: call.dt,
        steps: call.steps,
        rayleighMass: call.rayleighMass,
        rayleighStiffness: call.rayleighStiffness,
      }
    case 'staged-nonlinear':
      return { maxIter: call.maxIter, tol: call.tolerance, substeps: call.substeps }
  }
}

function protocolAnalysisOf(analysis: FemrsSolveRequest['call']['analysis']): string {
  switch (analysis) {
    case 'p-delta':
      return 'pdelta'
    case 'nonlinear-static':
      return 'nonlinear'
    case 'time-history':
      return 'transient'
    case 'staged-nonlinear':
      return 'staged-nonlinear'
    default:
      return analysis
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/** 把模型程序里的参数转成可 JSON 传输的形状；非有限数显式失败（不静默变 null）。 */
function wireValue(value: unknown, where: string): unknown {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new FemrsBackendError(
        'invalid_op_args',
        `${where} 是 ${String(value)}：协议 v2 不接受非有限数（不会静默变成 null）。`,
      )
    }
    return value
  }
  if (typeof value === 'string' || typeof value === 'boolean' || value === null) return value
  if (ArrayBuffer.isView(value)) {
    const array = Array.from(value as unknown as ArrayLike<number | bigint>)
    return array.map((entry, index) => wireValue(entry, `${where}[${index}]`))
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) => wireValue(entry, `${where}[${index}]`))
  }
  if (typeof value === 'object' && value !== undefined) {
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) continue
      output[key] = wireValue(entry, `${where}.${key}`)
    }
    return output
  }
  throw new FemrsBackendError(
    'invalid_op_args',
    `${where} 的值（${typeof value}）无法编码为协议 v2 的 JSON 参数。`,
  )
}

/** 把一个模型操作投影成协议 v2 的 `{op, args}`（命名参数）。 */
function wireOp(op: FemrsOp): { readonly op: string; readonly args: Record<string, unknown> } {
  const names = FEMRS_OP_ARG_NAMES[op.op]
  if (names === undefined) {
    throw new FemrsBackendError(
      'unsupported_feature',
      `原生 femrs 后端（协议 v2）未实现模型操作 ${op.op}；本次请求不能发往 native。` +
        '请用 auto 策略让整次求解回退 WASM。',
    )
  }
  if (op.args.length > names.length) {
    throw new FemrsBackendError(
      'invalid_op_args',
      `模型操作 ${op.op} 收到 ${op.args.length} 个参数，但协议只定义 ${names.length} 个。`,
    )
  }
  const args: Record<string, unknown> = {}
  for (let index = 0; index < op.args.length; index += 1) {
    const value = op.args[index]
    if (value === undefined) continue
    args[names[index]!] = wireValue(value, `${op.op}.${names[index]!}`)
  }
  return { op: op.op, args }
}

function normalizeNativeError(error: unknown): Error {
  if (error instanceof FemrsBackendError) return error
  if (error instanceof FemrsSidecarV2RemoteError) {
    // 内核错误原文放 message，不重写。
    return new FemrsBackendError(error.code, error.message, { cause: error })
  }
  if (error instanceof FemrsSidecarV2ProtocolError) {
    return new FemrsBackendError(error.code, error.message, { cause: error })
  }
  return error instanceof Error ? error : new Error(messageOf(error))
}

export interface FemrsNativeBackendOptions extends FemrsSidecarV2ClientOptions {}

export class FemrsNativeBackend implements FemrsBackend {
  readonly kind = 'native' as const

  readonly #options: FemrsNativeBackendOptions
  #client: FemrsSidecarV2Client | undefined
  #info: FemrsBackendInfo | undefined
  #ready: Promise<FemrsBackendInfo> | undefined
  /**
   * 握手失败后缓存原因，避免每次 `auto` 求解都重复启动一个不兼容（例如仍是 v1）
   * 的原生进程。`close()` 清空缓存（重配部署后可重建 solver 再试）。
   */
  #failure: Error | undefined

  constructor(options: FemrsNativeBackendOptions) {
    this.#options = options
  }

  async ensureReady(): Promise<FemrsBackendInfo> {
    if (this.#info !== undefined) return this.#info
    if (this.#failure !== undefined) throw this.#failure
    if (this.#ready !== undefined) return this.#ready
    this.#ready = (async () => {
      const client = new FemrsSidecarV2Client(this.#options)
      try {
        const ready = await client.ensureStarted()
        this.#client = client
        const capabilities: FemrsCapabilities = {
          ...ready.capabilities,
          // S1：Bio 侧只实现 linear 的 native 结果重建；其余分析即使服务端声明
          // 也先不路由到 native（auto 回退 WASM；显式 native 会因缺能力失败）。
          analysis: ready.capabilities.analysis.filter((tag) =>
            NATIVE_RESULT_ANALYSES.includes(tag),
          ),
          // S1 元素面之外的元素同样先不路由到 native（例如实体 / 张拉膜的派生
          // 查询 native 尚未实现，不能"能算但少返回应力"却成功）。
          elements: ready.capabilities.elements.filter((tag) =>
            NATIVE_RESULT_ELEMENTS.includes(tag),
          ),
        }
        const info: FemrsBackendInfo = {
          kind: 'native',
          kernelVersion: ready.kernelVersion,
          protocolVersion: ready.protocolVersion,
          capabilities,
          ...(ready.sessionId === undefined ? {} : { sessionId: ready.sessionId }),
          ...(ready.threads === undefined ? {} : { threads: ready.threads }),
        }
        this.#info = info
        return info
      } catch (error) {
        await client.shutdown().catch(() => {})
        throw normalizeNativeError(error)
      }
    })()
    try {
      return await this.#ready
    } catch (error) {
      this.#ready = undefined
      const normalized = normalizeNativeError(error)
      this.#failure = normalized
      throw normalized
    }
  }

  createModel(ndf: number): FemrsBackendModel {
    // 原生后端只记录程序；模型在 solve 时按协议分块发送并构建。
    return createModelRecorder(ndf)
  }

  createStagedModel(_ndf: number): FemrsBackendStagedModel | undefined {
    // 阶段化协议属于后续切片（S3）；S1 的 native 路径不假装支持。
    return undefined
  }

  async solve(request: FemrsSolveRequest): Promise<FemrsSolveOutcome> {
    const info = await this.ensureReady()
    const client = this.#client
    if (client === undefined) {
      throw new FemrsBackendError('sidecar-start-failed', '原生 femrs 后端尚未就绪。')
    }
    if (request.program.kind !== 'model') {
      throw new FemrsBackendError(
        'unsupported_feature',
        '协议 v2 的 S1 原生后端只支持普通模型程序（staged 属于后续切片）。',
      )
    }
    const call = request.call
    if (call.analysis !== 'linear') {
      throw new FemrsBackendError(
        'unsupported_feature',
        `S1 原生后端尚未实现 ${call.analysis} 的结果重建；请用 auto 策略（会回退 WASM）或改用 WASM。`,
      )
    }
    const protocolAnalysis = protocolAnalysisOf(call.analysis)
    if (!(info.capabilities?.analysis ?? []).includes(protocolAnalysis)) {
      throw new FemrsBackendError(
        'unsupported_analysis',
        `原生 femrs sidecar 未声明分析能力 ${protocolAnalysis}（握手 capabilities.analysis）。`,
      )
    }

    const wireOps: FemrsV2WireOp[] = request.program.ops.map(wireOp)
    const maxOpsPerChunk = client.maxOpsPerChunk
    let modelId: string | undefined
    let opened: FemrsV2ResultOpen | undefined
    try {
      modelId = await client.beginModel(request.program.ndf)
      let index = 0
      for (let offset = 0; offset < wireOps.length; offset += maxOpsPerChunk) {
        const chunk = wireOps.slice(offset, offset + maxOpsPerChunk)
        await client.extendModel(modelId, index, chunk)
        index += 1
      }
      await client.commitModel(modelId)
      opened = await client.solve({
        modelId,
        analysis: protocolAnalysis,
        options: optionsOf(call),
      })
      const result = await reconstructLinearResult(opened, client)
      return { analysis: 'linear', result }
    } catch (error) {
      throw normalizeNativeError(error)
    } finally {
      if (opened !== undefined) {
        await client.releaseResult(opened.resultId).catch(() => {})
      }
      if (modelId !== undefined) {
        await client.releaseModel(modelId).catch(() => {})
      }
    }
  }

  async query(request: FemrsQueryRequest): Promise<FemrsQueryOutcome> {
    // 保留协议边界（query 命令）；S1 尚未实现原生派生查询。
    throw new FemrsQueryUnavailableError(request.kind, 'native')
  }

  async close(): Promise<void> {
    const client = this.#client
    this.#client = undefined
    this.#info = undefined
    this.#ready = undefined
    this.#failure = undefined
    if (client !== undefined) await client.shutdown()
  }
}

/** 读取必需的结果列；缺失时显式失败（不补 0）。 */
function columnOf(
  opened: FemrsV2ResultOpen,
  name: string,
  dtype: 'f64' | 'u32',
): { readonly column: FemrsV2ResultOpen['columns'][number] } | undefined {
  const column = opened.columns.find((candidate) => candidate.name === name)
  if (column === undefined) return undefined
  if (column.dtype !== dtype) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `结果列 ${name} 的 dtype=${column.dtype}，适配层期望 ${dtype}。`,
    )
  }
  return { column }
}

function metaNumber(
  opened: FemrsV2ResultOpen,
  key: string,
  fallback: number,
): number {
  const value = opened.meta[key]
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `result.open.meta.${key}=${String(value)} 必须是非负整数。`,
    )
  }
  return value
}

async function readColumn(
  opened: FemrsV2ResultOpen,
  client: FemrsSidecarV2Client,
  name: string,
  dtype: 'f64' | 'u32',
): Promise<Float64Array | Uint32Array | undefined> {
  const found = columnOf(opened, name, dtype)
  if (found === undefined) return undefined
  return client.readColumn(opened.resultId, found.column)
}

async function reconstructLinearResult(
  opened: FemrsV2ResultOpen,
  client: FemrsSidecarV2Client,
): Promise<FemrsStaticResult> {
  const displacements = await readColumn(opened, client, 'displacements', 'f64')
  const reactions = await readColumn(opened, client, 'reactions', 'f64')
  if (displacements === undefined || reactions === undefined) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'linear 结果缺少必需列 displacements / reactions：不会用空数组或 0 冒充。',
    )
  }
  const nDofs = metaNumber(opened, 'nDofs', (displacements as Float64Array).length)
  const nSystemDofs = metaNumber(opened, 'nSystemDofs', nDofs)
  const mass = await readColumn(opened, client, 'mass', 'f64')
  const springForces = await readColumn(opened, client, 'springForces', 'f64')

  const elementForces = await readColumn(opened, client, 'elementForces', 'f64')
  const elementForceOffsets = await readColumn(opened, client, 'elementForceOffsets', 'u32')
  const elementIds = await readColumn(opened, client, 'elementIds', 'u32')
  const forcesPresent = [elementForces, elementForceOffsets, elementIds].filter(
    (value) => value !== undefined,
  ).length
  if (forcesPresent !== 0 && forcesPresent !== 3) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'linear 结果的 elementForces / elementForceOffsets / elementIds 必须同时出现或同时缺省。',
    )
  }

  const elementEndDisplacements = await readColumn(
    opened,
    client,
    'elementEndDisplacements',
    'f64',
  )
  const elementEndDisplacementOffsets = await readColumn(
    opened,
    client,
    'elementEndDisplacementOffsets',
    'u32',
  )
  if (
    (elementEndDisplacements === undefined) !== (elementEndDisplacementOffsets === undefined) ||
    (elementEndDisplacements !== undefined && elementIds === undefined)
  ) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'linear 结果的 elementEndDisplacements / elementEndDisplacementOffsets / elementIds 必须配套。',
    )
  }

  const autoConstrained = await readColumn(opened, client, 'autoConstrained', 'u32')
  const autoLocalAxes = await readColumn(opened, client, 'autoLocalAxes', 'f64')
  const autoLocalAxisNodes = await readColumn(opened, client, 'autoLocalAxisNodes', 'u32')
  if ((autoLocalAxes === undefined) !== (autoLocalAxisNodes === undefined)) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'linear 结果的 autoLocalAxes / autoLocalAxisNodes 必须同时出现或同时缺省。',
    )
  }

  // `FemrsStaticResult.mass` 在类型上是必需字段，但旧 WASM 产物/替身本就可以没有
  // mass（适配层按"没有导出"处理）。这里仅在列存在时写入属性。
  const result: Record<string, unknown> = {
    displacements,
    reactions,
    nDofs,
    nSystemDofs,
    ...(mass === undefined ? {} : { mass }),
    ...(springForces === undefined ? {} : { springForces }),
    ...(forcesPresent === 3
      ? { elementForces, elementForceOffsets, elementIds }
      : {}),
    ...(elementEndDisplacements === undefined
      ? {}
      : { elementEndDisplacements, elementEndDisplacementOffsets }),
    ...(autoConstrained === undefined ? {} : { autoConstrained }),
    ...(autoLocalAxes === undefined
      ? {}
      : { autoLocalAxes, autoLocalAxisNodes }),
  }
  return result as unknown as FemrsStaticResult
}

// 让 `sidecar-v2-client` 的类型导出在编译期被引用（仅用于文档 / 消费者类型）。
export type { FemrsSidecarV2ClientOptions }
