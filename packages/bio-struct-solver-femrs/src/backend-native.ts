/**
 * 原生 `femrs --sidecar-v2` 后端（协议 v2）。
 *
 * 范围：把模型程序分块发给 sidecar、执行全部内核分析入口、按列名重建
 * `Femrs*Result`；缺失的必需列 / 标量字段显式失败，可选列缺失时**不补 0**
 * （按字段缺省）。派生查询（solid-stresses / tension-membrane / catenary /
 * catenary-shape）用同一会话里保存的模型与源结果句柄完成；结果句柄在下一次
 * 求解 / close 时释放。
 *
 * 反应谱不在 native 侧：仍由 TS 用 modal 的 `participation.*` 组合。
 */

import {
  FemrsBackendError,
  createModelRecorder,
  createStagedModelRecorder,
} from './backend.ts'
import type {
  FemrsBackend,
  FemrsBackendInfo,
  FemrsBackendModel,
  FemrsBackendStagedModel,
  FemrsCapabilities,
  FemrsModelProgram,
  FemrsOp,
  FemrsQueryOutcome,
  FemrsQueryRequest,
  FemrsLinearBatchOutcome,
  FemrsLinearBatchRequest,
  FemrsSolveOutcome,
  FemrsSolveRequest,
} from './backend.ts'
import type {
  FemrsArcLengthResult,
  FemrsBucklingResult,
  FemrsCatenaryResult,
  FemrsModalResult,
  FemrsModeForces,
  FemrsModeForceOmission,
  FemrsNonlinearResult,
  FemrsPDeltaResult,
  FemrsSolidStress,
  FemrsStagedResult,
  FemrsStaticResult,
  FemrsTensionMembraneResult,
  FemrsTransientResult,
} from './module.ts'
import { FemrsSidecarV2Client } from './sidecar-v2-client.ts'
import {
  FemrsSidecarV2ProtocolError,
  FemrsSidecarV2RemoteError,
} from './sidecar-v2-protocol.ts'
import type {
  FemrsV2Column,
  FemrsV2Ready,
  FemrsV2ResultOpen,
  FemrsV2WireOp,
} from './sidecar-v2-protocol.ts'
import type { FemrsSidecarV2ClientOptions } from './sidecar-v2-client.ts'

/**
 * `FemrsOp` → 协议 v2 命名参数名（与 `FemrsModel` 方法参数顺序一一对应）。
 *
 * 参数名与 fem-rs `sidecar_v2/ops.rs` 的 `deny_unknown_fields` 结构逐项对齐；
 * 未列出的 op 在 native 路径上显式 `unsupported_feature`。
 */
const FEMRS_MODEL_OP_ARG_NAMES: Readonly<Record<string, readonly string[]>> = {
  addNode: ['id', 'x', 'y', 'z'],
  addNodalMass: ['node', 'comp', 'mass'],
  addTruss: ['id', 'n1', 'n2', 'e', 'a'],
  addCable: ['id', 'n1', 'n2', 'e', 'a', 'eps0', 'density'],
  addCatenaryCable: [
    'id', 'n1', 'n2', 'e', 'a', 'unstressedLength', 'density', 'wx', 'wy', 'wz',
  ],
  addCatenaryCableFromStrain: [
    'id', 'n1', 'n2', 'e', 'a', 'eps0', 'density', 'wx', 'wy', 'wz',
  ],
  setCatenaryDistributedLoad: ['id', 'wx', 'wy', 'wz', 'proportional'],
  clearCatenaryLineLoads: ['id'],
  addCatenaryLineLoad: [
    'id', 'local', 's0x', 's0y', 's0z', 's1x', 's1y', 's1z', 'proportional',
  ],
  clearCatenaryPointLoads: ['id'],
  addCatenaryPointLoad: [
    'id', 'atFraction', 'local', 'fx', 'fy', 'fz', 'proportional',
  ],
  setCatenaryTemperature: ['id', 'deltaT', 'alpha'],
  setCatenaryInitialStrainLoad: ['id', 'eps'],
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
  addShell3: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  addShell3Corotational: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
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
  setElementPressure: ['id', 'pressure'],
  setShellMembraneLoad: ['id', 'q1', 'q2'],
  addLink: ['id', 'n1', 'n2', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6'],
  addLinkEx: ['id', 'n1', 'n2', 'params'],
  addNonlinearLink: ['id', 'n1', 'n2', 'type', 'params'],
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

/**
 * 阶段程序（`program: "staged"`）的参数名。
 *
 * 与普通程序**不同**：`addFrame3D` / `addFrame3DCorotational` 的第 9 个参数是
 * `nu`（不是 `hinge1`），`addFrame3DPlastic` 多了可选 `density`，`setFrameLoad`
 * 的 `comp` 是数字 1/2（照 `FemrsStagedModel` 签名，Bio 记录器原样记录）。
 */
const FEMRS_STAGED_OP_ARG_NAMES: Readonly<Record<string, readonly string[]>> = {
  addNode: ['id', 'x', 'y', 'z'],
  fixNode: ['node', 'comps'],
  beginStage: ['gravity'],
  addFrame3D: ['id', 'n1', 'n2', 'e', 'a', 'iy', 'iz', 'j', 'nu', 'density'],
  addFrame3DCorotational: ['id', 'n1', 'n2', 'e', 'a', 'iy', 'iz', 'j', 'nu', 'density'],
  addFrame3DPlastic: [
    'id', 'n1', 'n2', 'e', 'a', 'iy', 'iz', 'j', 'nu',
    'myI', 'mzI', 'myJ', 'mzJ', 'alpha', 'density',
  ],
  addTruss: ['id', 'n1', 'n2', 'e', 'a', 'density'],
  addTrussCorotational: ['id', 'n1', 'n2', 'e', 'a', 'density'],
  addCable: ['id', 'n1', 'n2', 'e', 'a', 'eps0', 'density'],
  addCatenaryCable: ['id', 'n1', 'n2', 'e', 'a', 'unstressedLength', 'density'],
  addCatenaryCableFromStrain: ['id', 'n1', 'n2', 'e', 'a', 'eps0', 'density'],
  setCatenaryDistributedLoad: ['id', 'wx', 'wy', 'wz', 'proportional'],
  clearCatenaryLineLoads: ['id'],
  addCatenaryLineLoad: [
    'id', 'local', 's0x', 's0y', 's0z', 's1x', 's1y', 's1z', 'proportional',
  ],
  clearCatenaryPointLoads: ['id'],
  addCatenaryPointLoad: ['id', 'atFraction', 'local', 'fx', 'fy', 'fz', 'proportional'],
  setCatenaryTemperature: ['id', 'deltaT', 'alpha'],
  setCatenaryInitialStrainLoad: ['id', 'eps'],
  addShell3: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  addShell4: ['id', 'nodes', 'e', 'nu', 'thickness', 'density', 'pressure'],
  setShellMembraneLoad: ['id', 'q1', 'q2'],
  setFrameLoad: ['id', 'comp', 'q1', 'q2'],
  addLoad: ['node', 'comp', 'value'],
}

/**
 * 求解调用 → 协议 `solve.options`。
 *
 * `includeModeForces` 只能由调用方在**握手声明了 `modal.mode-forces`** 时置位；
 * 旧 sidecar 的 `ModalOptionsDto` 是 `deny_unknown_fields`，多一个字段整个求解
 * 都会被拒绝，所以这里由 {@link FemrsNativeBackend.solve} 按能力决定是否允许。
 */
function optionsOf(
  call: FemrsSolveRequest['call'],
  options: {
    readonly includeModeForces?: boolean
    /** 握手声明了 `modal.solver-options` 时才允许下发 `subspaceExtra`（B-06）。 */
    readonly modalSolverOptions?: boolean
  } = {},
): Readonly<Record<string, unknown>> {
  switch (call.analysis) {
    case 'linear':
      return call.gravity === undefined ? {} : { gravity: call.gravity }
    case 'modal': {
      // `tol` / `maxIter` 是协议 v2 一开始就有的字段（旧 sidecar 已支持）；
      // `subspaceExtra` 是 B-06 新增字段，旧 sidecar 的 DTO 是
      // `deny_unknown_fields`，只能在能力位声明后下发。缺能力的调用方由
      // `FemrsNativeBackend.solve` 提前显式拒绝，不会走到这里盲发。
      const out: Record<string, unknown> = { numModes: call.numModes }
      if (options.includeModeForces === true) out['includeModeForces'] = true
      if (call.tolerance !== undefined) out['tol'] = call.tolerance
      if (call.maxIter !== undefined) out['maxIter'] = call.maxIter
      if (options.modalSolverOptions === true && call.subspaceExtra !== undefined) {
        out['subspaceExtra'] = call.subspaceExtra
      }
      return out
    }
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
    case 'nonlinear-transient':
      return {
        dt: call.dt,
        steps: call.steps,
        rayleighMass: call.rayleighMass,
        rayleighStiffness: call.rayleighStiffness,
        alpha: call.alpha,
        maxIter: call.maxIter,
        tol: call.tolerance,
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
    case 'nonlinear-transient':
      return 'nonlinear-transient'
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
function wireOp(
  op: FemrsOp,
  programKind: FemrsModelProgram['kind'],
): FemrsV2WireOp {
  const table =
    programKind === 'staged' ? FEMRS_STAGED_OP_ARG_NAMES : FEMRS_MODEL_OP_ARG_NAMES
  const names = table[op.op]
  if (names === undefined) {
    throw new FemrsBackendError(
      'unsupported_feature',
      `原生 femrs 后端（协议 v2）未实现${programKind === 'staged' ? '阶段' : ''}模型操作 ${op.op}；` +
        '本次请求不能发往 native。请用 auto 策略让整次求解回退 WASM。',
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
    const name = names[index]!
    // WASM 的 addLinkEx / addNonlinearLink 第 4 / 5 个参数是 paramsJson **字符串**
    // （`FemrsModel` 签名），而 sidecar v2 的 AddLinkExArgs / AddNonlinearLinkArgs
    // 把 `params` 声明为 JSON 对象（`serde_json::Value`）。在协议边界解析一次，
    // 让同一个模型程序在 WASM / native 上表达完全相同的 Link 参数；非法 JSON
    // 在这里显式失败，不把字符串盲发给内核。
    if (
      (op.op === 'addLinkEx' || op.op === 'addNonlinearLink') &&
      name === 'params' &&
      typeof value === 'string'
    ) {
      let parsed: unknown
      try {
        parsed = JSON.parse(value)
      } catch (error) {
        throw new FemrsBackendError(
          'invalid_op_args',
          `模型操作 ${op.op} 的 params 不是合法 JSON 字符串：` +
            (error instanceof Error ? error.message : String(error)),
        )
      }
      args[name] = parsed
      continue
    }
    args[name] = wireValue(value, `${op.op}.${name}`)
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

/**
 * 校验 `catenary-shape` 请求并转成 sidecar 的 `query.args`。
 *
 * 口径与 WASM 后端一致：`catenaryElementIds` 必须是正整数数组（可为空），
 * `pointsPerElement` 必须是 ≥ 2 的整数；错误文案也保持一致，便于两类后端互换。
 */
function catenaryShapeQueryOf(request: FemrsQueryRequest): {
  readonly args: Readonly<Record<string, unknown>>
  readonly pointsPerElement: number
} {
  const ids = request.catenaryElementIds
  const points = request.pointsPerElement
  if (ids === undefined || !Array.isArray(ids) || !ids.every((id) => Number.isInteger(id) && id > 0)) {
    throw new Error('catenary-shape 查询需要正整数数组 catenaryElementIds。')
  }
  if (points === undefined || !Number.isInteger(points) || points < 2) {
    throw new Error(`catenary-shape 查询的 pointsPerElement=${String(points)} 必须是 ≥2 的整数。`)
  }
  return {
    args: { catenaryElementIds: [...ids], pointsPerElement: points },
    pointsPerElement: points,
  }
}

export interface FemrsNativeBackendOptions extends FemrsSidecarV2ClientOptions {}

/** 原生后端当前状态（宿主诊断 / 子进程清理用）。 */
export interface FemrsNativeBackendStatus {
  readonly binaryPath: string
  readonly ready: boolean
  readonly pid: number | null
  readonly protocolVersion: number | null
  readonly kernelVersion: string | null
  readonly sessionId: string | null
  readonly capabilities: FemrsCapabilities | null
  readonly error: string | null
  readonly errorCode: string | null
}

interface PendingNativeSolve {
  readonly program: FemrsModelProgram
  readonly modelId: string
  readonly resultId: string
  readonly analysis: string
  /**
   * 产出这些句柄的 sidecar 握手对象。**按对象身份**比对：超时 / 崩溃后
   * `FemrsSidecarV2Client` 会丢弃旧会话并在下一次请求拉起新进程，旧句柄在
   * 新会话里没有意义，必须清空而不是发过去换一个误导性的远端错误。
   */
  readonly session: FemrsV2Ready | null
}

export class FemrsNativeBackend implements FemrsBackend {
  readonly kind = 'native' as const

  readonly #options: FemrsNativeBackendOptions
  #client: FemrsSidecarV2Client | undefined
  #info: FemrsBackendInfo | undefined
  /** 写入当前 `#info` 的握手对象；自动重启后新握手对象与它不同。 */
  #infoSession: FemrsV2Ready | null = null
  #ready: Promise<FemrsBackendInfo> | undefined
  /** 当前保留的求解结果（供派生查询）；下一次求解 / close 时释放。 */
  #pending: PendingNativeSolve | undefined
  /**
   * 握手失败后缓存原因，避免每次 `auto` 求解都重复启动一个不兼容（例如仍是 v1）
   * 的原生进程。`close()` 清空缓存（重配部署后可重建 solver 再试）。
   */
  #failure: Error | undefined
  #closing: Promise<void> | undefined

  constructor(options: FemrsNativeBackendOptions) {
    this.#options = options
  }

  async ensureReady(): Promise<FemrsBackendInfo> {
    if (this.#info !== undefined) {
      // 超时 / 崩溃废弃旧会话后 client.lastHandshake 为 null：立即拉起新进程
      // 再同步 info / pid，避免继续返回已死进程的旧 PID 或让 auto 策略误判存活。
      if (
        this.#client !== undefined &&
        (!this.#client.isRunning || this.#client.lastHandshake === null)
      ) {
        try {
          await this.#client.ensureStarted()
        } catch (error) {
          throw normalizeNativeError(error)
        }
      }
      this.#syncInfoWithSession()
      return this.#info
    }
    if (this.#failure !== undefined) throw this.#failure
    if (this.#ready !== undefined) return this.#ready
    this.#ready = (async () => {
      const client = new FemrsSidecarV2Client(this.#options)
      try {
        const ready = await client.ensureStarted()
        this.#client = client
        this.#infoSession = ready
        const capabilities: FemrsCapabilities = { ...ready.capabilities }
        const info: FemrsBackendInfo = {
          kind: 'native',
          kernelVersion: ready.kernelVersion,
          protocolVersion: ready.protocolVersion,
          capabilities,
          ...(ready.pid === undefined ? {} : { pid: ready.pid }),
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

  /** 当前握手对象与 `#info` 不同时刷新 info（会话自动重启后的 kernel / pid）。 */
  #syncInfoWithSession(): void {
    const info = this.#info
    const ready = this.#client?.lastHandshake ?? null
    if (info === undefined || ready === null || ready === this.#infoSession) return
    this.#infoSession = ready
    this.#info = {
      kind: info.kind,
      kernelVersion: ready.kernelVersion,
      protocolVersion: ready.protocolVersion,
      ...(ready.pid === undefined ? {} : { pid: ready.pid }),
      ...(ready.sessionId === undefined ? {} : { sessionId: ready.sessionId }),
      ...(ready.threads === undefined ? {} : { threads: ready.threads }),
      capabilities: { ...ready.capabilities },
    }
  }

  createModel(ndf: number): FemrsBackendModel {
    // 原生后端只记录程序；模型在 solve 时按协议分块发送并构建。
    return createModelRecorder(ndf)
  }

  createStagedModel(ndf: number): FemrsBackendStagedModel {
    return createStagedModelRecorder(ndf)
  }

  /**
   * 当前原生后端状态（不启动/不重试握手）：供宿主展示协议版本 / 内核版本 /
   * 能力摘要、记录子进程 PID（强制终止时兜底清理）与握手失败原因。
   */
  status(): FemrsNativeBackendStatus {
    this.#syncInfoWithSession()
    const ready = this.#client?.lastHandshake ?? null
    const info = this.#info
    const failure = this.#failure
    return {
      binaryPath: this.#options.binaryPath,
      ready: ready !== null,
      pid: ready?.pid ?? null,
      protocolVersion: ready?.protocolVersion ?? info?.protocolVersion ?? null,
      kernelVersion: ready?.kernelVersion ?? info?.kernelVersion ?? null,
      sessionId: ready?.sessionId ?? null,
      capabilities: ready === null ? null : { ...ready.capabilities },
      error: failure === undefined ? null : failure.message,
      errorCode:
        failure instanceof FemrsBackendError ? failure.code : failure === undefined ? null : 'sidecar-start-failed',
    }
  }

  async #releasePending(): Promise<void> {
    const pending = this.#pending
    if (pending === undefined) return
    this.#pending = undefined
    const client = this.#client
    if (client === undefined) return
    // 会话已经换了（超时 / 崩溃后自动重启）：旧句柄在新进程里不存在，发
    // release 只会白启动一个 sidecar；直接丢弃即可。
    if (!this.#sessionMatches(client, pending)) return
    await client.releaseResult(pending.resultId).catch(() => {})
    // releaseResult 自身超时同样会废弃会话；不能把旧 modelId 发进新会话。
    if (!this.#sessionMatches(client, pending)) return
    await client.releaseModel(pending.modelId).catch(() => {})
  }

  #sessionMatches(client: FemrsSidecarV2Client, pending: PendingNativeSolve): boolean {
    return pending.session !== null && client.lastHandshake === pending.session
  }

  async solve(request: FemrsSolveRequest): Promise<FemrsSolveOutcome> {
    const info = await this.ensureReady()
    const client = this.#client
    if (client === undefined) {
      throw new FemrsBackendError('sidecar-start-failed', '原生 femrs 后端尚未就绪。')
    }
    const call = request.call
    const program = request.program
    if (program.kind === 'staged' && call.analysis !== 'staged-nonlinear') {
      throw new FemrsBackendError(
        'unsupported_analysis',
        `阶段模型程序只能执行 staged-nonlinear 求解（收到 ${call.analysis}）。`,
      )
    }
    if (program.kind === 'model' && call.analysis === 'staged-nonlinear') {
      throw new FemrsBackendError(
        'unsupported_analysis',
        'staged-nonlinear 需要 program:"staged" 的模型程序。',
      )
    }
    const protocolAnalysis = protocolAnalysisOf(call.analysis)
    const declared = info.capabilities?.analysis ?? []
    const analysisDeclared =
      declared.includes(protocolAnalysis) ||
      (call.analysis === 'staged-nonlinear' && declared.includes('staged'))
    if (!analysisDeclared) {
      throw new FemrsBackendError(
        'unsupported_analysis',
        `原生 femrs sidecar 未声明分析能力 ${protocolAnalysis}（握手 capabilities.analysis）。`,
      )
    }
    const features = info.capabilities?.features ?? []
    // B-06：`subspaceExtra` 是新增的 modal 选项字段；旧 sidecar 的选项结构是
    // deny_unknown_fields，盲发会让整次求解报 invalid_options。缺能力时在
    // 建模型之前显式失败，绝不静默忽略用户参数。
    if (
      call.analysis === 'modal' &&
      call.subspaceExtra !== undefined &&
      !features.includes('modal.solver-options')
    ) {
      throw new FemrsBackendError(
        'unsupported_feature',
        '原生 femrs sidecar 不支持模态参数 subspaceExtra：握手 capabilities.features ' +
          '未声明 modal.solver-options（旧 sidecar 的 ModalOptionsDto 不认该字段）。' +
          '请升级 sidecar，或去掉 spec.subspaceExtra 后重试；不会静默忽略该参数。',
      )
    }

    const wireOps = program.ops.map((op) => wireOp(op, program.kind))
    await this.#releasePending()

    let modelId: string | undefined
    let opened: FemrsV2ResultOpen | undefined
    let solveSession: FemrsV2Ready | null = null
    try {
      modelId = await client.beginModel(
        program.ndf,
        program.kind === 'staged' ? { program: 'staged' } : {},
      )
      // 记下产出 modelId 的会话；下面若超时 / 崩溃，所有句柄类 RPC 绑定此会话
      // 立即报 sidecar-crashed，绝不向重启后的新进程发送旧句柄。
      solveSession = client.lastHandshake
      // beginModel 内部可能刚把上一个失效会话换成新进程：先同步握手再读
      // maxOpsPerChunk 与 features，避免沿用旧值或硬编码 fallback。
      this.#syncInfoWithSession()
      const maxOpsPerChunk = client.maxOpsPerChunk
      const liveFeatures = this.#info?.capabilities?.features ?? features
      let index = 0
      for (let offset = 0; offset < wireOps.length; offset += maxOpsPerChunk) {
        const chunk = wireOps.slice(offset, offset + maxOpsPerChunk)
        await client.extendModel(modelId, index, chunk, solveSession)
        index += 1
      }
      await client.commitModel(modelId, solveSession)
      // 只有握手特性位声明了 modal.mode-forces 才敢把 includeModeForces 发出去：
      // 旧 sidecar 的选项结构 deny_unknown_fields，盲发会让旧内核直接报错。
      const includeModeForces =
        call.analysis === 'modal' &&
        call.includeModeForces === true &&
        liveFeatures.includes('modal.mode-forces')
      opened = await client.solve(
        {
          modelId,
          analysis: protocolAnalysis,
          options: optionsOf(call, {
            includeModeForces,
            modalSolverOptions: liveFeatures.includes('modal.solver-options'),
          }),
        },
        solveSession,
      )
      const result = await reconstructResult(call.analysis, opened, client, solveSession)
      // 保留模型与结果句柄，供本次求解后的派生查询（solid-stresses / tension-membrane）。
      this.#pending = {
        program,
        modelId,
        resultId: opened.resultId,
        analysis: protocolAnalysis,
        session: solveSession,
      }
      return { analysis: call.analysis, result } as FemrsSolveOutcome
    } catch (error) {
      if (solveSession !== null && client.lastHandshake === solveSession) {
        if (opened !== undefined) {
          await client.releaseResult(opened.resultId, solveSession).catch(() => {})
        }
        // 前一次 release 自身也可能超时并废弃会话：再核对一次，不能把 modelId
        // 发进自动重启后的新进程。
        if (modelId !== undefined && client.lastHandshake === solveSession) {
          await client.releaseModel(modelId, solveSession).catch(() => {})
        }
      }
      throw normalizeNativeError(error)
    }
  }

  /**
   * 线性静力批量：一个基模型 + 逐工况荷载 op，一次分解、多列 RHS 回代。
   *
   * 服务端 `solve.batch` 会先对每个 case 清荷载再重放 op；这里负责模型构建、
   * 能力检查、按 `caseId` 核对结果，并在成功或失败后释放全部结果 / 模型句柄。
   * 批量结果**不**保留为派生查询的 `#pending`：查询需要按结果句柄绑定模型荷载
   * 状态，批量里只有最后一个工况可查询；Bio 只在无实体 / 无悬链线的线性模型上
   * 使用本入口，因此不会走到这些查询。
   */
  async solveLinearBatch(
    request: FemrsLinearBatchRequest,
  ): Promise<FemrsLinearBatchOutcome> {
    const info = await this.ensureReady()
    const client = this.#client
    if (client === undefined) {
      throw new FemrsBackendError('sidecar-start-failed', '原生 femrs 后端尚未就绪。')
    }
    if (request.program.kind !== 'model') {
      throw new FemrsBackendError(
        'unsupported_feature',
        'solveLinearBatch 只支持普通 model 程序；阶段化 / 续算模型不能批量线性静力。',
      )
    }
    if (!(info.capabilities?.features ?? []).includes('linear.batch-rhs')) {
      throw new FemrsBackendError(
        'unsupported_feature',
        '原生 femrs sidecar 未声明 linear.batch-rhs 能力：不能使用多列 RHS 批量入口。' +
          '请升级 sidecar，或回退逐工况求解。',
      )
    }
    if (request.cases.length === 0) return { cases: [] }

    const baseWireOps = request.program.ops.map((op) => wireOp(op, request.program.kind))
    const caseWireOps = request.cases.map((batchCase) => {
      if (batchCase.loadProgram.kind !== 'model') {
        throw new FemrsBackendError(
          'unsupported_feature',
          `批量工况 ${JSON.stringify(batchCase.caseId)} 的荷载程序不是普通 model 程序。`,
        )
      }
      return batchCase.loadProgram.ops.map((op) =>
        wireOp(op, batchCase.loadProgram.kind),
      )
    })

    await this.#releasePending()
    let modelId: string | undefined
    let openResultIds: string[] = []
    let solveSession: FemrsV2Ready | null = null
    try {
      modelId = await client.beginModel(request.program.ndf, {})
      solveSession = client.lastHandshake
      this.#syncInfoWithSession()
      const maxOpsPerChunk = client.maxOpsPerChunk
      const maxResultsPerBatch = Math.max(1, client.maxResults)
      const liveFeatures = this.#info?.capabilities?.features ?? []
      if (!liveFeatures.includes('linear.batch-rhs')) {
        throw new FemrsBackendError(
          'unsupported_feature',
          'femrs sidecar 会话重启后未声明 linear.batch-rhs 能力：批量入口已不可用。',
        )
      }
      let opIndex = 0
      for (let offset = 0; offset < baseWireOps.length; offset += maxOpsPerChunk) {
        const chunk = baseWireOps.slice(offset, offset + maxOpsPerChunk)
        await client.extendModel(modelId, opIndex, chunk, solveSession)
        opIndex += 1
      }
      await client.commitModel(modelId, solveSession)
      const cases: FemrsLinearBatchOutcome['cases'][number][] = []
      // 按 sidecar 的 `limits.maxResults`（默认 16）分块批量，复用同一个已提交基模型，
      // 且每条结果重构完成后立即释放结果句柄，避免 ≥17 个工况触发 `resource_limit`。
      for (let offset = 0; offset < request.cases.length; offset += maxResultsPerBatch) {
        const chunkCases = request.cases.slice(offset, offset + maxResultsPerBatch)
        const opened = await client.solveBatch(
          {
            modelId,
            analysis: 'linear',
            options: { solver: 'direct' },
            cases: chunkCases.map((batchCase, chunkIdx) => ({
              caseId: batchCase.caseId,
              ops: caseWireOps[offset + chunkIdx]!,
              ...(batchCase.gravity === undefined ? {} : { gravity: batchCase.gravity }),
              ...(batchCase.gravityElements === undefined
                ? {}
                : { gravityElements: batchCase.gravityElements }),
            })),
          },
          solveSession,
        )
        openResultIds = opened.results.map((entry) => entry.resultId)
        if (opened.results.length !== chunkCases.length) {
          throw new FemrsBackendError(
            'sidecar-protocol-invalid',
            `solve.batch 返回 ${opened.results.length} 个结果，但请求了 ${chunkCases.length} 个工况。`,
          )
        }
        for (const [chunkIdx, resultOpen] of opened.results.entries()) {
          const expectedCase = chunkCases[chunkIdx]!
          if (resultOpen.caseId !== expectedCase.caseId) {
            throw new FemrsBackendError(
              'sidecar-protocol-invalid',
              `solve.batch 第 ${offset + chunkIdx} 个结果的 caseId=${JSON.stringify(resultOpen.caseId)}，` +
                `与请求 ${JSON.stringify(expectedCase.caseId)} 不符（结果尚未使用）。`,
            )
          }
          const result = await reconstructResult(
            'linear',
            resultOpen,
            client,
            solveSession,
          )
          // 读完即释放结果句柄，释放 Rust 端内存并为下一批腾出句柄槽位
          await client.releaseResult(resultOpen.resultId, solveSession).catch(() => {})
          openResultIds = openResultIds.filter((id) => id !== resultOpen.resultId)
          cases.push({
            caseId: resultOpen.caseId,
            // `reconstructResult` 的 analysis 参数固定为 'linear'，返回类型联合无法自动收窄。
            result: { analysis: 'linear', result: result as FemrsStaticResult },
          })
        }
      }
      return { cases }
    } catch (error) {
      throw normalizeNativeError(error)
    } finally {
      if (solveSession !== null && client.lastHandshake === solveSession) {
        for (const resultId of openResultIds) {
          if (client.lastHandshake !== solveSession) break
          await client.releaseResult(resultId, solveSession).catch(() => {})
        }
        if (modelId !== undefined && client.lastHandshake === solveSession) {
          await client.releaseModel(modelId, solveSession).catch(() => {})
        }
      }
    }
  }

  async query(request: FemrsQueryRequest): Promise<FemrsQueryOutcome> {
    await this.ensureReady()
    const client = this.#client
    const pending = this.#pending
    if (client === undefined || pending === undefined || pending.program !== request.program) {
      throw new FemrsBackendError(
        'invalid_query',
        '当前原生 femrs 会话里没有这次求解对应的结果句柄（可能已释放、所属 sidecar 会话已因' +
          '请求超时 / 子进程崩溃而重启，或来自别的后端）。请重新执行 solve（或重新求解该工况）' +
          '后再查询。',
      )
    }
    if (!this.#sessionMatches(client, pending)) {
      // 句柄属于已废弃的旧会话：先清掉，下一次 query 明确报没有句柄；
      // 下一次 solve 会自动重启 sidecar 并重建模型。
      this.#pending = undefined
      throw new FemrsBackendError(
        'invalid_query',
        '这次求解的 model / result 句柄属于已经失效的 femrs sidecar 会话' +
          '（请求超时或子进程崩溃后会话已重启）：旧句柄已丢弃，不能在新会话上继续查询。' +
          '请重新执行 solve（或重新求解该工况）后再查询。',
      )
    }
    const shapeRequest =
      request.kind === 'catenary-shape' ? catenaryShapeQueryOf(request) : undefined
    let opened: FemrsV2ResultOpen
    let querySession: FemrsV2Ready | null = null
    try {
      opened = await client.query(
        {
          modelId: pending.modelId,
          fromResultId: pending.resultId,
          kind: request.kind,
          ...(shapeRequest === undefined ? {} : { args: shapeRequest.args }),
        },
        pending.session,
      )
      querySession = client.lastHandshake
    } catch (error) {
      // 查询本身超时 / 会话崩溃同样会让 pending 里的句柄失效；此时立即清掉，
      // 避免下一次 query 把旧 modelId/resultId 发给自动重启的新进程。
      if (!this.#sessionMatches(client, pending)) this.#pending = undefined
      throw normalizeNativeError(error)
    }
    try {
      let values: unknown
      switch (request.kind) {
        case 'solid-stresses':
          values = await reconstructSolidStressQuery(opened, client, querySession)
          break
        case 'tension-membrane':
          values = await reconstructTensionMembraneQuery(opened, client, querySession)
          break
        case 'catenary':
          values = await reconstructCatenaryQuery(opened, client, querySession)
          break
        case 'catenary-shape':
          if (shapeRequest === undefined) {
            throw new FemrsBackendError(
              'invalid_query',
              'catenary-shape 查询缺少采样参数。',
            )
          }
          values = await reconstructCatenaryShapeQuery(
            opened,
            client,
            shapeRequest.pointsPerElement,
            querySession,
          )
          break
      }
      return { kind: request.kind, values }
    } catch (error) {
      // 重建结果列时的分块 `result.read` 也可能超时并废弃会话。
      if (!this.#sessionMatches(client, pending)) this.#pending = undefined
      throw normalizeNativeError(error)
    } finally {
      // 分块 read 超时会把整条会话判死；只有会话仍是产出 opened 的那一条时才
      // release，否则会把旧 resultId 发进自动重启的新进程。
      if (querySession !== null && client.lastHandshake === querySession) {
        await client.releaseResult(opened.resultId).catch(() => {})
      }
      // release 自己超时同样会废弃会话；别把旧句柄留给下一次 query。
      if (!this.#sessionMatches(client, pending)) this.#pending = undefined
    }
  }

  async close(): Promise<void> {
    if (this.#closing !== undefined) return this.#closing
    this.#closing = (async () => {
      const client = this.#client
      await this.#releasePending()
      this.#client = undefined
      this.#info = undefined
      this.#infoSession = null
      this.#ready = undefined
      this.#failure = undefined
      if (client !== undefined) await client.shutdown()
    })()
    try {
      await this.#closing
    } finally {
      this.#closing = undefined
    }
  }
}

// ===========================================================================
// 结果列读取 / 重建
// ===========================================================================

type AnyFemrsResult =
  | FemrsStaticResult
  | FemrsModalResult
  | FemrsBucklingResult
  | FemrsPDeltaResult
  | FemrsNonlinearResult
  | FemrsArcLengthResult
  | FemrsTransientResult
  | FemrsStagedResult

type ColumnDtype = 'f64' | 'u32'

interface ColumnReader {
  has(name: string): boolean
  optional(name: string, dtype: ColumnDtype): Promise<Float64Array | Uint32Array | undefined>
  require(name: string, dtype: ColumnDtype): Promise<Float64Array | Uint32Array>
}

function columnDescriptor(
  opened: FemrsV2ResultOpen,
  name: string,
  dtype: ColumnDtype,
): FemrsV2Column | undefined {
  const column = opened.columns.find((candidate) => candidate.name === name)
  if (column === undefined) return undefined
  if (column.dtype !== dtype) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `结果列 ${name} 的 dtype=${column.dtype}，适配层期望 ${dtype}。`,
    )
  }
  return column
}

function makeColumnReader(
  opened: FemrsV2ResultOpen,
  client: FemrsSidecarV2Client,
  expectedSession?: FemrsV2Ready | null,
): ColumnReader {
  const cache = new Map<string, Promise<Float64Array | Uint32Array>>()
  const read = (
    name: string,
    dtype: ColumnDtype,
  ): Promise<Float64Array | Uint32Array> | undefined => {
    const column = columnDescriptor(opened, name, dtype)
    if (column === undefined) return undefined
    let pending = cache.get(name)
    if (pending === undefined) {
      pending = client.readColumn(opened.resultId, column, expectedSession)
      cache.set(name, pending)
    }
    return pending
  }
  return {
    has(name) {
      return opened.columns.some((column) => column.name === name)
    },
    optional(name, dtype) {
      return read(name, dtype) ?? Promise.resolve(undefined)
    },
    async require(name, dtype) {
      const value = await read(name, dtype)
      if (value === undefined) {
        throw new FemrsBackendError(
          'sidecar-protocol-invalid',
          `结果缺少必需列 ${name}（${dtype}）：不会用空数组或 0 冒充。`,
        )
      }
      return value
    },
  }
}

async function f64Reader(reader: ColumnReader, name: string): Promise<Float64Array> {
  return (await reader.require(name, 'f64')) as Float64Array
}

async function u32Reader(reader: ColumnReader, name: string): Promise<Uint32Array> {
  return (await reader.require(name, 'u32')) as Uint32Array
}

function metaValue(opened: FemrsV2ResultOpen, key: string): unknown {
  return opened.meta[key]
}

function requireMetaInteger(
  opened: FemrsV2ResultOpen,
  key: string,
  minimum = 0,
): number {
  const value = metaValue(opened, key)
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `result.open.meta.${key}=${String(value)} 必须是 ≥ ${minimum} 的整数。`,
    )
  }
  return value
}

function requireMetaNumber(opened: FemrsV2ResultOpen, key: string): number {
  const value = metaValue(opened, key)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `result.open.meta.${key}=${String(value)} 必须是有限数。`,
    )
  }
  return value
}

function requireMetaBoolean(opened: FemrsV2ResultOpen, key: string): boolean {
  const value = metaValue(opened, key)
  if (typeof value !== 'boolean') {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `result.open.meta.${key}=${String(value)} 必须是布尔值。`,
    )
  }
  return value
}

function optionalMetaBoolean(opened: FemrsV2ResultOpen, key: string): boolean | undefined {
  const value = metaValue(opened, key)
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `result.open.meta.${key}=${String(value)} 必须是布尔值。`,
    )
  }
  return value
}

function optionalMetaString(opened: FemrsV2ResultOpen, key: string): string | undefined {
  const value = metaValue(opened, key)
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `result.open.meta.${key}=${String(value)} 必须是字符串。`,
    )
  }
  return value
}

function requireMetaStringArray(opened: FemrsV2ResultOpen, key: string): readonly string[] {
  const value = metaValue(opened, key)
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `result.open.meta.${key} 必须是字符串数组。`,
    )
  }
  return value as readonly string[]
}

function expectLength(name: string, actual: number, expected: number): void {
  if (actual !== expected) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `结果列 ${name} 的长度 ${actual} 与期望 ${expected} 不符：不能按错位数据重建结果。`,
    )
  }
}

/** 读取二维列并按行切成数组；行宽来自列 shape，缺省用 meta 的 rowLengthKey。 */
async function readRows(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
  name: string,
  expectedRows: number,
  rowLengthKey?: string,
): Promise<Float64Array[] | undefined> {
  const column = columnDescriptor(opened, name, 'f64')
  if (column === undefined) return undefined
  const flat = await f64Reader(reader, name)
  const shape = column.shape
  let rows: number
  let rowLength: number
  if (shape !== undefined && shape.length === 2) {
    rows = shape[0]!
    rowLength = shape[1]!
  } else if (rowLengthKey !== undefined) {
    rows = expectedRows
    rowLength = requireMetaInteger(opened, rowLengthKey)
  } else {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `结果列 ${name} 缺少 shape，无法确定行数组形状。`,
    )
  }
  expectLength(name, rows, expectedRows)
  expectLength(name, flat.length, rows * rowLength)
  const out: Float64Array[] = []
  for (let row = 0; row < rows; row += 1) {
    out.push(flat.slice(row * rowLength, (row + 1) * rowLength))
  }
  return out
}

async function readModes(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<Float64Array[]> {
  const modes = await readRows(
    opened,
    reader,
    'modes',
    requireMetaInteger(opened, 'numModes'),
    'modeLength',
  )
  if (modes === undefined) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      '模态 / 屈曲结果缺少必需列 modes：不会用空振型冒充。',
    )
  }
  return modes
}

interface ElementForceColumns {
  readonly elementForces: Float64Array
  readonly elementForceOffsets: Uint32Array
  readonly elementIds: Uint32Array
}

async function readElementForceColumns(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<ElementForceColumns | undefined> {
  const values = await reader.optional('elementForces', 'f64')
  const offsets = await reader.optional('elementForceOffsets', 'u32')
  const ids = await reader.optional('elementIds', 'u32')
  const present = [values, offsets, ids].filter((value) => value !== undefined).length
  if (present === 0) return undefined
  if (present !== 3) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      '结果的 elementForces / elementForceOffsets / elementIds 必须同时出现或同时缺省。',
    )
  }
  return {
    elementForces: values as Float64Array,
    elementForceOffsets: offsets as Uint32Array,
    elementIds: ids as Uint32Array,
  }
}

interface AutoColumns {
  readonly autoConstrained?: Uint32Array
  readonly autoLocalAxes?: Float64Array
  readonly autoLocalAxisNodes?: Uint32Array
}

async function readAutoColumns(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<AutoColumns> {
  const autoConstrained = await reader.optional('autoConstrained', 'u32')
  const autoLocalAxes = await reader.optional('autoLocalAxes', 'f64')
  const autoLocalAxisNodes = await reader.optional('autoLocalAxisNodes', 'u32')
  if ((autoLocalAxes === undefined) !== (autoLocalAxisNodes === undefined)) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      '结果的 autoLocalAxes / autoLocalAxisNodes 必须同时出现或同时缺省。',
    )
  }
  return {
    ...(autoConstrained === undefined
      ? {}
      : { autoConstrained: autoConstrained as Uint32Array }),
    ...(autoLocalAxes === undefined
      ? {}
      : {
          autoLocalAxes: autoLocalAxes as Float64Array,
          autoLocalAxisNodes: autoLocalAxisNodes as Uint32Array,
        }),
  }
}

async function reconstructResult(
  analysis: FemrsSolveRequest['call']['analysis'],
  opened: FemrsV2ResultOpen,
  client: FemrsSidecarV2Client,
  expectedSession?: FemrsV2Ready | null,
): Promise<AnyFemrsResult> {
  const reader = makeColumnReader(opened, client, expectedSession)
  switch (analysis) {
    case 'linear':
      return reconstructLinear(opened, reader)
    case 'modal':
      return reconstructModal(opened, reader)
    case 'buckling':
      return reconstructBuckling(opened, reader)
    case 'p-delta':
      return reconstructPDelta(opened, reader)
    case 'nonlinear-static':
      return reconstructNonlinear(opened, reader)
    case 'arc-length':
      return reconstructArcLength(opened, reader)
    case 'time-history':
      return reconstructTransient(opened, reader)
    case 'nonlinear-transient':
      return reconstructTransient(opened, reader)
    case 'staged-nonlinear':
      return reconstructStaged(opened, reader)
  }
}

async function reconstructLinear(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<FemrsStaticResult> {
  const displacements = await f64Reader(reader, 'displacements')
  const reactions = await f64Reader(reader, 'reactions')
  const nDofs = requireMetaInteger(opened, 'nDofs')
  const nSystemDofs = requireMetaInteger(opened, 'nSystemDofs')
  const mass = await reader.optional('mass', 'f64')
  const springForces = await reader.optional('springForces', 'f64')
  const elementForces = await readElementForceColumns(opened, reader)
  const elementEndDisplacements = await reader.optional('elementEndDisplacements', 'f64')
  const elementEndDisplacementOffsets = await reader.optional(
    'elementEndDisplacementOffsets',
    'u32',
  )
  if (
    (elementEndDisplacements === undefined) !== (elementEndDisplacementOffsets === undefined)
  ) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'linear 结果的 elementEndDisplacements / elementEndDisplacementOffsets 必须配套。',
    )
  }
  if (elementEndDisplacements !== undefined && elementForces === undefined) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'linear 结果的 elementEndDisplacements 需要 elementIds（与端力表配套）。',
    )
  }
  const auto = await readAutoColumns(opened, reader)
  return {
    displacements,
    reactions,
    ...(mass === undefined ? {} : { mass: mass as Float64Array }),
    ...(springForces === undefined ? {} : { springForces: springForces as Float64Array }),
    nDofs,
    nSystemDofs,
    ...(elementForces === undefined ? {} : elementForces),
    ...(elementEndDisplacements === undefined
      ? {}
      : {
          elementEndDisplacements: elementEndDisplacements as Float64Array,
          elementEndDisplacementOffsets: elementEndDisplacementOffsets as Uint32Array,
        }),
    ...auto,
  } as unknown as FemrsStaticResult
}

function parseUint32ArrayValue(value: unknown, where: string): Uint32Array {
  if (!Array.isArray(value)) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `${where} 必须是整数数组（实际 ${typeof value}）。`,
    )
  }
  const out = new Uint32Array(value.length)
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    if (
      typeof entry !== 'number' ||
      !Number.isInteger(entry) ||
      entry < 0 ||
      entry > 0xffff_ffff
    ) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `${where}[${index}]=${String(entry)} 必须是非负 u32 整数。`,
      )
    }
    out[index] = entry
  }
  return out
}

function parseStringArrayValue(value: unknown, where: string): readonly string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `${where} 必须是字符串数组。`,
    )
  }
  return value as readonly string[]
}

/**
 * 重建 `meta.modeForces` 与逐模端力 / 反力列（ADR-0075；sidecar 0.3.2+）。
 *
 * `meta.modeForces` 缺省 = 本次求解没有请求或旧 sidecar 未提供逐模力：返回
 * `undefined`，不补空数组/零表。存在时校验列成套、offsets / 长度一致；缺列或
 * 错位显式报 `sidecar-protocol-invalid`。
 */
async function reconstructModalForces(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
  numModes: number,
  nDofs: number,
): Promise<FemrsModeForces | undefined> {
  const raw = metaValue(opened, 'modeForces')
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'result.open.meta.modeForces 必须是对象。',
    )
  }
  const record = raw as Record<string, unknown>
  const included = record['included']
  if (typeof included !== 'boolean') {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'result.open.meta.modeForces.included 必须是布尔值。',
    )
  }
  if (!included) {
    return { included: false, elementForcesAvailable: false, reactionsAvailable: false }
  }
  const metaModes = record['numModes']
  if (typeof metaModes !== 'number' || !Number.isInteger(metaModes) || metaModes < 0) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'result.open.meta.modeForces.numModes 必须是非负整数。',
    )
  }
  if (metaModes !== numModes) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `meta.modeForces.numModes=${String(metaModes)} 与 modes 行数 ${numModes} 不一致：` +
        '不能按错位的模态数解释逐模力。',
    )
  }
  const elementForcesAvailable = record['elementForcesAvailable']
  const reactionsAvailable = record['reactionsAvailable']
  for (const [key, value] of [
    ['elementForcesAvailable', elementForcesAvailable],
    ['reactionsAvailable', reactionsAvailable],
  ] as const) {
    if (typeof value !== 'boolean') {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `result.open.meta.modeForces.${key} 必须是布尔值。`,
      )
    }
  }
  const reactionDofs = parseUint32ArrayValue(
    record['reactionDofs'],
    'meta.modeForces.reactionDofs',
  )
  const omittedReactionDofs = parseUint32ArrayValue(
    record['omittedReactionDofs'],
    'meta.modeForces.omittedReactionDofs',
  )
  for (const [label, array] of [
    ['reactionDofs', reactionDofs],
    ['omittedReactionDofs', omittedReactionDofs],
  ] as const) {
    for (let index = 0; index < array.length; index += 1) {
      if (array[index]! >= nDofs) {
        throw new FemrsBackendError(
          'sidecar-protocol-invalid',
          `meta.modeForces.${label}[${index}]=${String(array[index])} 超出总自由度数 ${nDofs}。`,
        )
      }
    }
  }
  const omittedRaw = record['omitted']
  if (!Array.isArray(omittedRaw)) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'result.open.meta.modeForces.omitted 必须是对象数组。',
    )
  }
  const omitted: FemrsModeForceOmission[] = omittedRaw.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `meta.modeForces.omitted[${index}] 必须是 {quantity, reason} 对象。`,
      )
    }
    const item = entry as Record<string, unknown>
    const quantity = item['quantity']
    const reason = item['reason']
    if (typeof quantity !== 'string' || typeof reason !== 'string') {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `meta.modeForces.omitted[${index}] 的 quantity / reason 必须是字符串。`,
      )
    }
    return { quantity, reason }
  })

  const elementColumnNames = [
    'modeElementForces',
    'modeElementForceOffsets',
    'elementForceOffsets',
    'elementIds',
  ] as const
  const presentElementColumns = elementColumnNames.filter((name) => reader.has(name))

  let elementIds: Uint32Array | undefined
  let elementForceOffsets: Uint32Array | undefined
  let modeElementForces: Float64Array | undefined
  let modeElementForceOffsets: Uint32Array | undefined
  let elementTypes: readonly string[] | undefined
  let elementBases: readonly string[] | undefined
  if (elementForcesAvailable === true) {
    if (presentElementColumns.length !== elementColumnNames.length) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        'meta.modeForces.elementForcesAvailable=true 时，modeElementForces / ' +
          'modeElementForceOffsets / elementForceOffsets / elementIds 必须同时出现' +
          `（实际给了 ${presentElementColumns.length} 列）。`,
      )
    }
    elementIds = await u32Reader(reader, 'elementIds')
    elementForceOffsets = await u32Reader(reader, 'elementForceOffsets')
    modeElementForces = await f64Reader(reader, 'modeElementForces')
    modeElementForceOffsets = await u32Reader(reader, 'modeElementForceOffsets')
    const elementCount = elementIds.length
    expectLength('elementForceOffsets', elementForceOffsets.length, elementCount + 1)
    expectLength('modeElementForceOffsets', modeElementForceOffsets.length, numModes + 1)
    if (elementForceOffsets[0] !== 0) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `elementForceOffsets 首元素为 ${String(elementForceOffsets[0])}，应恒为 0。`,
      )
    }
    for (let index = 0; index < elementCount; index += 1) {
      if (elementForceOffsets[index]! > elementForceOffsets[index + 1]!) {
        throw new FemrsBackendError(
          'sidecar-protocol-invalid',
          `elementForceOffsets 在单元下标 ${index} 处不单调。`,
        )
      }
    }
    const perMode = elementForceOffsets[elementCount]!
    if (modeElementForceOffsets[0] !== 0) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `modeElementForceOffsets 首元素为 ${String(modeElementForceOffsets[0])}，应恒为 0。`,
      )
    }
    for (let mode = 0; mode < numModes; mode += 1) {
      const start = modeElementForceOffsets[mode]!
      const end = modeElementForceOffsets[mode + 1]!
      if (start > end || end > modeElementForces.length) {
        throw new FemrsBackendError(
          'sidecar-protocol-invalid',
          `modeElementForceOffsets 在第 ${mode + 1} 阶处越界：${start}..${end}` +
            `（modeElementForces 长度 ${modeElementForces.length}）。`,
        )
      }
      if (end - start !== perMode) {
        throw new FemrsBackendError(
          'sidecar-protocol-invalid',
          `第 ${mode + 1} 阶的端力段长度 ${end - start} 与单元端力总长 ${perMode} 不一致。`,
        )
      }
    }
    if (modeElementForceOffsets[numModes] !== modeElementForces.length) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `modeElementForceOffsets 末元素 ${String(modeElementForceOffsets[numModes])} 与 ` +
          `modeElementForces 长度 ${modeElementForces.length} 不一致。`,
      )
    }
    const typesValue = metaValue(opened, 'elementTypes')
    const basesValue = metaValue(opened, 'elementBases')
    if ((typesValue === undefined) !== (basesValue === undefined)) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        '结果 meta 的 elementTypes / elementBases 必须同时出现或同时缺省。',
      )
    }
    if (typesValue !== undefined) {
      elementTypes = parseStringArrayValue(typesValue, 'meta.elementTypes')
      elementBases = parseStringArrayValue(basesValue, 'meta.elementBases')
      expectLength('meta.elementTypes', elementTypes.length, elementCount)
      expectLength('meta.elementBases', elementBases?.length ?? 0, elementCount)
    }
  } else if (presentElementColumns.length > 0) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'meta.modeForces.elementForcesAvailable=false，但结果仍含逐模端力列：协议矛盾。',
    )
  }

  let modeReactions: Float64Array | undefined
  const hasReactionColumn = reader.has('modeReactions')
  if (reactionsAvailable === true) {
    if (!hasReactionColumn) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        'meta.modeForces.reactionsAvailable=true 但结果缺少 modeReactions 列。',
      )
    }
    modeReactions = await f64Reader(reader, 'modeReactions')
    expectLength('modeReactions', modeReactions.length, numModes * nDofs)
  } else if (hasReactionColumn) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'meta.modeForces.reactionsAvailable=false，但结果仍含 modeReactions 列：协议矛盾。',
    )
  }

  return {
    included: true,
    elementForcesAvailable: elementForcesAvailable === true,
    reactionsAvailable: reactionsAvailable === true,
    ...(elementIds === undefined
      ? {}
      : {
          elementIds,
          elementForceOffsets: elementForceOffsets as Uint32Array,
          modeElementForces: modeElementForces as Float64Array,
          modeElementForceOffsets: modeElementForceOffsets as Uint32Array,
        }),
    ...(modeReactions === undefined ? {} : { modeReactions }),
    reactionDofs,
    omittedReactionDofs,
    omitted,
    ...(elementTypes === undefined
      ? {}
      : { elementTypes, elementBases: elementBases as readonly string[] }),
    numModes: metaModes,
  }
}

async function reconstructModal(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<FemrsModalResult> {
  const frequencies = await f64Reader(reader, 'frequencies')
  const eigenvalues = await f64Reader(reader, 'eigenvalues')
  const modes = await readModes(opened, reader)
  const iterations = requireMetaInteger(opened, 'iterations')
  const converged = requireMetaBoolean(opened, 'converged')
  const auto = await readAutoColumns(opened, reader)
  const nDofs = modes[0]?.length ?? requireMetaInteger(opened, 'modeLength')
  const modeForces = await reconstructModalForces(opened, reader, modes.length, nDofs)

  const participationColumns = [
    'participation.factors',
    'participation.effectiveMass',
    'participation.cumulativeRatio',
    'participation.cumulativeRatios',
    'participation.totalMass',
  ] as const
  const present = participationColumns.filter((name) => reader.has(name)).length
  let participation: FemrsModalResult['participation']
  if (present !== 0 && present !== participationColumns.length) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'modal 结果的 participation.* 列必须同时出现或同时缺省。',
    )
  }
  if (present === participationColumns.length) {
    const pmeta = metaValue(opened, 'participation')
    if (typeof pmeta !== 'object' || pmeta === null || Array.isArray(pmeta)) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        'modal 结果缺少 meta.participation（numModes / numDirs）。',
      )
    }
    const record = pmeta as Record<string, unknown>
    const numModes = record['numModes']
    const numDirs = record['numDirs']
    if (
      typeof numModes !== 'number' ||
      !Number.isInteger(numModes) ||
      numModes < 0 ||
      typeof numDirs !== 'number' ||
      !Number.isInteger(numDirs) ||
      numDirs < 0
    ) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        'modal 结果的 meta.participation.numModes / numDirs 必须是非负整数。',
      )
    }
    const factors = await f64Reader(reader, 'participation.factors')
    const effectiveMass = await f64Reader(reader, 'participation.effectiveMass')
    const cumulativeRatio = await f64Reader(reader, 'participation.cumulativeRatio')
    const cumulativeRatios = await f64Reader(reader, 'participation.cumulativeRatios')
    const totalMass = await f64Reader(reader, 'participation.totalMass')
    expectLength('participation.factors', factors.length, numModes * numDirs)
    expectLength('participation.effectiveMass', effectiveMass.length, numModes * numDirs)
    expectLength('participation.cumulativeRatios', cumulativeRatios.length, numModes * numDirs)
    expectLength('participation.cumulativeRatio', cumulativeRatio.length, numDirs)
    expectLength('participation.totalMass', totalMass.length, numDirs)
    participation = {
      factors,
      effectiveMass,
      cumulativeRatio,
      cumulativeRatios,
      totalMass,
      numModes,
      numDirs,
    }
  }
  return {
    frequencies,
    eigenvalues,
    modes,
    iterations,
    converged,
    ...(participation === undefined ? {} : { participation }),
    ...(modeForces === undefined ? {} : { modeForces }),
    ...auto,
  } as unknown as FemrsModalResult
}

async function reconstructBuckling(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<FemrsBucklingResult> {
  const factors = await f64Reader(reader, 'factors')
  const modes = await readModes(opened, reader)
  return {
    factors,
    modes,
    iterations: requireMetaInteger(opened, 'iterations'),
    converged: requireMetaBoolean(opened, 'converged'),
  } as unknown as FemrsBucklingResult
}

async function reconstructPDelta(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<FemrsPDeltaResult> {
  const displacements = await f64Reader(reader, 'displacements')
  const reactions = await f64Reader(reader, 'reactions')
  const springForces = await reader.optional('springForces', 'f64')
  const elementForces = await readElementForceColumns(opened, reader)
  const iterationHistory = await f64Reader(reader, 'iterationHistory')
  return {
    displacements,
    reactions,
    ...(springForces === undefined ? {} : { springForces: springForces as Float64Array }),
    ...(elementForces === undefined ? {} : elementForces),
    iterations: requireMetaInteger(opened, 'iterations'),
    converged: requireMetaBoolean(opened, 'converged'),
    nearCritical: requireMetaBoolean(opened, 'nearCritical'),
    iterationHistory,
  } as unknown as FemrsPDeltaResult
}

async function reconstructNonlinear(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<FemrsNonlinearResult> {
  const displacements = await f64Reader(reader, 'displacements')
  const reactions = await f64Reader(reader, 'reactions')
  const springForces = await reader.optional('springForces', 'f64')
  const elementForces = await readElementForceColumns(opened, reader)
  const stepIterations = await u32Reader(reader, 'stepIterations')
  const residualHistory = await f64Reader(reader, 'residualHistory')
  const residualOffsets = await u32Reader(reader, 'residualOffsets')
  const negativePivots = await reader.optional('negativePivots', 'u32')
  const stepLoadFactors = await reader.optional('stepLoadFactors', 'f64')
  const stepDisplacements = await reader.optional('stepDisplacements', 'f64')
  if ((stepLoadFactors === undefined) !== (stepDisplacements === undefined)) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'nonlinear 结果的 stepLoadFactors / stepDisplacements 必须成对出现。',
    )
  }
  const warning = optionalMetaString(opened, 'warning')
  return {
    displacements,
    reactions,
    ...(springForces === undefined ? {} : { springForces: springForces as Float64Array }),
    ...(elementForces === undefined ? {} : elementForces),
    stepIterations,
    ...(stepLoadFactors === undefined
      ? {}
      : {
          stepLoadFactors: stepLoadFactors as Float64Array,
          stepDisplacements: stepDisplacements as Float64Array,
        }),
    residualHistory,
    residualOffsets,
    iterations: requireMetaInteger(opened, 'iterations'),
    steps: requireMetaInteger(opened, 'steps'),
    loadFactor: requireMetaNumber(opened, 'loadFactor'),
    converged: requireMetaBoolean(opened, 'converged'),
    ...(negativePivots === undefined
      ? {}
      : { negativePivots: negativePivots as Uint32Array }),
    ...(() => {
      const instability = optionalMetaBoolean(opened, 'instabilityDetected')
      return instability === undefined ? {} : { instabilityDetected: instability }
    })(),
    ...(() => {
      const snap = optionalMetaBoolean(opened, 'snapThroughSuspected')
      return snap === undefined ? {} : { snapThroughSuspected: snap }
    })(),
    ...(warning === undefined ? {} : { warning }),
  } as unknown as FemrsNonlinearResult
}

async function reconstructArcLength(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<FemrsArcLengthResult> {
  const loadFactors = await f64Reader(reader, 'loadFactors')
  const displacementNorms = await f64Reader(reader, 'displacementNorms')
  const limitPoints = await u32Reader(reader, 'limitPoints')
  const finalDisplacements = await f64Reader(reader, 'finalDisplacements')
  const finalReactions = await f64Reader(reader, 'finalReactions')
  const finalSpringForces = await reader.optional('finalSpringForces', 'f64')
  const elementForces = await readElementForceColumns(opened, reader)
  const failure = optionalMetaString(opened, 'failure')
  const displacements = await f64Reader(reader, 'displacements')
  const dofsPerPoint = requireMetaInteger(opened, 'dofsPerPoint')
  const pointCount = requireMetaInteger(opened, 'pointCount')
  expectLength('displacements', displacements.length, pointCount * dofsPerPoint)
  return {
    steps: requireMetaInteger(opened, 'steps'),
    converged: requireMetaBoolean(opened, 'converged'),
    pointCount,
    loadFactors,
    displacementNorms,
    displacements,
    dofsPerPoint,
    finalDisplacements,
    finalReactions,
    ...(finalSpringForces === undefined
      ? {}
      : { finalSpringForces: finalSpringForces as Float64Array }),
    limitPoints,
    ...(elementForces === undefined ? {} : elementForces),
    ...(failure === undefined ? {} : { failure }),
  } as unknown as FemrsArcLengthResult
}

async function reconstructTransient(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<FemrsTransientResult> {
  const time = await f64Reader(reader, 'time')
  const rows = time.length
  const displacements = await readRows(opened, reader, 'displacements', rows, 'stateLength')
  if (displacements === undefined) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      '时程结果缺少必需列 displacements：不会用空历史冒充。',
    )
  }
  const velocities = await readRows(opened, reader, 'velocities', rows, 'velocityLength')
  const accelerations = await readRows(
    opened,
    reader,
    'accelerations',
    rows,
    'accelerationLength',
  )
  const springForces = await readRows(opened, reader, 'springForces', rows, 'springForceLength')
  const linkForces = await readRows(opened, reader, 'linkForces', rows, 'linkForceLength')
  const linkElementIds = await reader.optional('linkElementIds', 'u32')
  const energy = await reader.optional('energy', 'f64')
  const rawCutbacks = opened.meta?.['cutbacks']
  const cutbacks =
    typeof rawCutbacks === 'number' && Number.isInteger(rawCutbacks) && rawCutbacks >= 0
      ? rawCutbacks
      : undefined
  const rawLinkKinds = opened.meta?.['linkKinds']
  const linkKinds =
    Array.isArray(rawLinkKinds) && rawLinkKinds.every((k) => typeof k === 'string')
      ? (rawLinkKinds as string[])
      : undefined
  return {
    time,
    displacements,
    ...(velocities === undefined ? {} : { velocities }),
    ...(accelerations === undefined ? {} : { accelerations }),
    ...(springForces === undefined ? {} : { springForces }),
    ...(linkForces === undefined ? {} : { linkForces }),
    ...(linkElementIds === undefined ? {} : { linkElementIds: linkElementIds as Uint32Array }),
    ...(linkKinds === undefined ? {} : { linkKinds }),
    ...(cutbacks === undefined ? {} : { cutbacks }),
    ...(energy === undefined ? {} : { energy: energy as Float64Array }),
  } as unknown as FemrsTransientResult
}

async function reconstructStaged(
  opened: FemrsV2ResultOpen,
  reader: ColumnReader,
): Promise<FemrsStagedResult> {
  const displacements = await f64Reader(reader, 'displacements')
  const reactions = await f64Reader(reader, 'reactions')
  const iterations = await u32Reader(reader, 'iterations')
  const activated = await u32Reader(reader, 'activated')
  const activatedOffsets = await u32Reader(reader, 'activatedOffsets')
  const finalDisplacements = await f64Reader(reader, 'finalDisplacements')
  const finalReactions = await f64Reader(reader, 'finalReactions')
  const elementForces = await readElementForceColumns(opened, reader)
  const elementForceStageOffsets = await reader.optional('elementForceStageOffsets', 'u32')
  if ((elementForces === undefined) !== (elementForceStageOffsets === undefined)) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      'staged 结果的端力三件套与 elementForceStageOffsets 必须配套。',
    )
  }
  return {
    dofs: requireMetaInteger(opened, 'dofs'),
    stageCount: requireMetaInteger(opened, 'stageCount'),
    converged: requireMetaBoolean(opened, 'converged'),
    displacements,
    reactions,
    iterations,
    activated,
    activatedOffsets,
    finalDisplacements,
    finalReactions,
    ...(elementForces === undefined ? {} : elementForces),
    ...(elementForceStageOffsets === undefined
      ? {}
      : { elementForceStageOffsets: elementForceStageOffsets as Uint32Array }),
  } as unknown as FemrsStagedResult
}

// ===========================================================================
// 派生查询重建
// ===========================================================================

async function reconstructSolidStressQuery(
  opened: FemrsV2ResultOpen,
  client: FemrsSidecarV2Client,
  expectedSession?: FemrsV2Ready | null,
): Promise<readonly FemrsSolidStress[]> {
  const reader = makeColumnReader(opened, client, expectedSession)
  const elementIds = await u32Reader(reader, 'elementIds')
  const pointOffsets = await u32Reader(reader, 'pointOffsets')
  const xi = await f64Reader(reader, 'xi')
  const eta = await f64Reader(reader, 'eta')
  const zeta = await f64Reader(reader, 'zeta')
  const sigmas = await f64Reader(reader, 'sigmas')
  const vonMises = await f64Reader(reader, 'vonMises')
  const equivalentPlasticStrains = await f64Reader(reader, 'equivalentPlasticStrains')
  const plastic = await u32Reader(reader, 'plastic')
  const centroidXi = await f64Reader(reader, 'centroidXi')
  const centroidEta = await f64Reader(reader, 'centroidEta')
  const centroidZeta = await f64Reader(reader, 'centroidZeta')
  const centroidSigmas = await f64Reader(reader, 'centroidSigmas')
  const centroidVonMises = await f64Reader(reader, 'centroidVonMises')
  const centroidEquivalentPlasticStrains = await f64Reader(
    reader,
    'centroidEquivalentPlasticStrains',
  )
  const centroidPlastic = await u32Reader(reader, 'centroidPlastic')
  const kinds = requireMetaStringArray(opened, 'kinds')

  const elementCount = elementIds.length
  expectLength('kinds', kinds.length, elementCount)
  expectLength('pointOffsets', pointOffsets.length, elementCount + 1)
  expectLength('centroidXi', centroidXi.length, elementCount)
  expectLength('centroidEta', centroidEta.length, elementCount)
  expectLength('centroidZeta', centroidZeta.length, elementCount)
  expectLength('centroidSigmas', centroidSigmas.length, elementCount * 6)
  expectLength('centroidVonMises', centroidVonMises.length, elementCount)
  expectLength(
    'centroidEquivalentPlasticStrains',
    centroidEquivalentPlasticStrains.length,
    elementCount,
  )
  expectLength('centroidPlastic', centroidPlastic.length, elementCount)
  if (pointOffsets[0] !== 0) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `solid-stresses 的 pointOffsets[0]=${String(pointOffsets[0])} 必须为 0。`,
    )
  }
  const pointCount = xi.length
  if (pointOffsets[elementCount] !== pointCount) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `solid-stresses 的 pointOffsets 末元素 ${String(pointOffsets[elementCount])} 与积分数 ${pointCount} 不符。`,
    )
  }
  expectLength('eta', eta.length, pointCount)
  expectLength('zeta', zeta.length, pointCount)
  expectLength('sigmas', sigmas.length, pointCount * 6)
  expectLength('vonMises', vonMises.length, pointCount)
  expectLength('equivalentPlasticStrains', equivalentPlasticStrains.length, pointCount)
  expectLength('plastic', plastic.length, pointCount)

  const sigmaAt = (flat: Float64Array, index: number): readonly number[] => {
    const values = flat.slice(index * 6, index * 6 + 6)
    return Array.from(values)
  }
  const strainOf = (value: number): number | null =>
    Number.isNaN(value) ? null : value
  const out: FemrsSolidStress[] = []
  for (let elementIndex = 0; elementIndex < elementCount; elementIndex += 1) {
    const start = pointOffsets[elementIndex]!
    const end = pointOffsets[elementIndex + 1]!
    if (start > end || end > pointCount) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `solid-stresses 的 pointOffsets 在第 ${elementIndex} 个单元不自洽：${start} → ${end}。`,
      )
    }
    const points = []
    for (let point = start; point < end; point += 1) {
      points.push({
        xi: xi[point]!,
        eta: eta[point]!,
        zeta: zeta[point]!,
        sigma: sigmaAt(sigmas, point),
        vonMises: vonMises[point]!,
        equivalentPlasticStrain: strainOf(equivalentPlasticStrains[point]!),
        plastic: plastic[point]! !== 0,
      })
    }
    const kind = kinds[elementIndex]!
    out.push({
      element: elementIds[elementIndex]!,
      kind: kind as FemrsSolidStress['kind'],
      points,
      centroid: {
        xi: centroidXi[elementIndex]!,
        eta: centroidEta[elementIndex]!,
        zeta: centroidZeta[elementIndex]!,
        sigma: sigmaAt(centroidSigmas, elementIndex),
        vonMises: centroidVonMises[elementIndex]!,
        equivalentPlasticStrain: strainOf(
          centroidEquivalentPlasticStrains[elementIndex]!,
        ),
        plastic: centroidPlastic[elementIndex]! !== 0,
      },
    })
  }
  return out
}

async function reconstructTensionMembraneQuery(
  opened: FemrsV2ResultOpen,
  client: FemrsSidecarV2Client,
  expectedSession?: FemrsV2Ready | null,
): Promise<readonly FemrsTensionMembraneResult[]> {
  const reader = makeColumnReader(opened, client, expectedSession)
  const elementIds = await u32Reader(reader, 'elementIds')
  const nx = await f64Reader(reader, 'nx')
  const ny = await f64Reader(reader, 'ny')
  const nxy = await f64Reader(reader, 'nxy')
  const sigmaX = await f64Reader(reader, 'sigmaX')
  const sigmaY = await f64Reader(reader, 'sigmaY')
  const tauXY = await f64Reader(reader, 'tauXY')
  const principalMax = await f64Reader(reader, 'principalMax')
  const principalMin = await f64Reader(reader, 'principalMin')
  const area = await f64Reader(reader, 'area')
  const slack = await u32Reader(reader, 'slack')
  const count = elementIds.length
  expectLength('nx', nx.length, count)
  expectLength('ny', ny.length, count)
  expectLength('nxy', nxy.length, count)
  expectLength('sigmaX', sigmaX.length, count)
  expectLength('sigmaY', sigmaY.length, count)
  expectLength('tauXY', tauXY.length, count)
  expectLength('principalMax', principalMax.length, count)
  expectLength('principalMin', principalMin.length, count)
  expectLength('area', area.length, count)
  expectLength('slack', slack.length, count)
  const out: FemrsTensionMembraneResult[] = []
  for (let index = 0; index < count; index += 1) {
    out.push({
      element: elementIds[index]!,
      nx: nx[index]!,
      ny: ny[index]!,
      nxy: nxy[index]!,
      sigmaX: sigmaX[index]!,
      sigmaY: sigmaY[index]!,
      tauXY: tauXY[index]!,
      principalMax: principalMax[index]!,
      principalMin: principalMin[index]!,
      slack: slack[index]! !== 0,
      area: area[index]!,
    })
  }
  return out
}

interface NativeCatenaryShape {
  readonly element: number
  readonly points: Float64Array
}

/**
 * 悬链线索端力 / 张力 / 松弛结果（`query.catenary`）。
 *
 * 列与 WASM `catenaryResults(disp)` 的 JS 对象逐字段同形；元素编号、有限性、
 * 重复 / 缺失与"必须是模型里的 cable"由 solver 的 `catenaryResultsOf` 按与
 * WASM 相同的口径校验（这里只校验列的结构与长度）。
 */
async function reconstructCatenaryQuery(
  opened: FemrsV2ResultOpen,
  client: FemrsSidecarV2Client,
  expectedSession?: FemrsV2Ready | null,
): Promise<readonly FemrsCatenaryResult[]> {
  const reader = makeColumnReader(opened, client, expectedSession)
  const elementIds = await u32Reader(reader, 'elementIds')
  const endForce1 = await f64Reader(reader, 'endForce1')
  const endForce2 = await f64Reader(reader, 'endForce2')
  const tension1 = await f64Reader(reader, 'tension1')
  const tension2 = await f64Reader(reader, 'tension2')
  const minTension = await f64Reader(reader, 'minTension')
  const slack = await u32Reader(reader, 'slack')
  const count = elementIds.length
  expectLength('endForce1', endForce1.length, count * 3)
  expectLength('endForce2', endForce2.length, count * 3)
  expectLength('tension1', tension1.length, count)
  expectLength('tension2', tension2.length, count)
  expectLength('minTension', minTension.length, count)
  expectLength('slack', slack.length, count)
  const out: FemrsCatenaryResult[] = []
  for (let index = 0; index < count; index += 1) {
    out.push({
      element: elementIds[index]!,
      endForce1: endForce1.slice(index * 3, index * 3 + 3),
      endForce2: endForce2.slice(index * 3, index * 3 + 3),
      tension1: tension1[index]!,
      tension2: tension2[index]!,
      minTension: minTension[index]!,
      slack: slack[index]! !== 0,
    })
  }
  return out
}

/**
 * 悬链线索形采样（`query.catenary-shape`）。
 *
 * sidecar 用 `elementIds` + `pointOffsets` + 扁平 `points` 三列返回；这里重建
 * 与 WASM `sampleCatenaryPoints(id, disp, nPoints)` 同形的 `Float64Array`
 * 扁平坐标。每个单元的采样点数必须**恰好**等于请求的 `pointsPerElement`；
 * 元素编号归属、重复 / 缺失与有限性由 solver 的 `catenaryShapesOf` 按与 WASM
 * 相同的口径校验。
 */
async function reconstructCatenaryShapeQuery(
  opened: FemrsV2ResultOpen,
  client: FemrsSidecarV2Client,
  pointsPerElement: number,
  expectedSession?: FemrsV2Ready | null,
): Promise<readonly NativeCatenaryShape[]> {
  const reader = makeColumnReader(opened, client, expectedSession)
  const elementIds = await u32Reader(reader, 'elementIds')
  const pointOffsets = await u32Reader(reader, 'pointOffsets')
  const points = await f64Reader(reader, 'points')
  const count = elementIds.length
  expectLength('pointOffsets', pointOffsets.length, count + 1)
  if (points.length % 3 !== 0) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `catenary-shape 的 points 列长度 ${points.length} 不是 3 的倍数。`,
    )
  }
  const pointCount = points.length / 3
  const column = columnDescriptor(opened, 'points', 'f64')
  if (column?.shape !== undefined) {
    const shape = column.shape
    if (shape.length !== 2 || shape[0] !== pointCount || shape[1] !== 3) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `catenary-shape 的 points 列 shape=${JSON.stringify(shape)} 与长度 ${points.length} 不符。`,
      )
    }
  }
  if (pointOffsets[0] !== 0) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `catenary-shape 的 pointOffsets[0]=${String(pointOffsets[0])} 必须为 0。`,
    )
  }
  if (pointOffsets[count] !== pointCount) {
    throw new FemrsBackendError(
      'sidecar-protocol-invalid',
      `catenary-shape 的 pointOffsets 末元素 ${String(pointOffsets[count])} 与采样点数 ${pointCount} 不符。`,
    )
  }
  const out: NativeCatenaryShape[] = []
  for (let index = 0; index < count; index += 1) {
    const start = pointOffsets[index]!
    const end = pointOffsets[index + 1]!
    if (start > end || end > pointCount) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `catenary-shape 的 pointOffsets 在第 ${index} 个单元不自洽：${start} → ${end}。`,
      )
    }
    const elementPointCount = end - start
    if (elementPointCount !== pointsPerElement) {
      throw new FemrsBackendError(
        'sidecar-protocol-invalid',
        `catenary-shape 单元 ${String(elementIds[index])} 返回 ${elementPointCount} 个采样点，期望 ${pointsPerElement} 个。`,
      )
    }
    out.push({
      element: elementIds[index]!,
      points: points.slice(start * 3, end * 3),
    })
  }
  return out
}

export type { FemrsSidecarV2ClientOptions }
