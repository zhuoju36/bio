/**
 * WASM 内核后端：复用现有 `FemrsModule`，结果语义与重构前逐位一致。
 *
 * 模型构建器由 {@link createModelRecorder} 创建——它把每个 `add*` / `set*`
 * 调用记录进模型程序，同时立即转发给真实的 `FemrsModel`（因此构建期错误时机、
 * 旧产物缺入口时的显式失败行为都不变）。`solve` 用模型程序绑定到的那个真实
 * 模型执行对应的 `solve*`，返回同形的 `Femrs*Result`。
 */

import {
  FemrsBackendError,
  FemrsQueryUnavailableError,
  createModelRecorder,
  createStagedModelRecorder,
  programTargetOf,
} from './backend.ts'
import type {
  FemrsBackend,
  FemrsBackendInfo,
  FemrsBackendModel,
  FemrsBackendStagedModel,
  FemrsQueryOutcome,
  FemrsQueryRequest,
  FemrsSolveOutcome,
  FemrsSolveRequest,
} from './backend.ts'
import type {
  FemrsModalResult,
  FemrsModel,
  FemrsModule,
  FemrsStagedModel,
  FemrsStagedResult,
  FemrsStaticResult,
} from './module.ts'
import { DEFAULT_MODAL_OPTIONS } from '@building-in-one/bio-struct-analysis'

export interface WasmFemrsBackendOptions {
  /** 与 `FemrsSolverOptions.load` 同义：加载 femrs WASM 模块。 */
  readonly load: () => FemrsModule | Promise<FemrsModule>
}

export class WasmFemrsBackend implements FemrsBackend {
  readonly kind = 'wasm' as const

  readonly #options: WasmFemrsBackendOptions
  #module: FemrsModule | undefined
  #ready: Promise<FemrsBackendInfo> | undefined

  constructor(options: WasmFemrsBackendOptions) {
    this.#options = options
  }

  async ensureReady(): Promise<FemrsBackendInfo> {
    if (this.#ready !== undefined) return this.#ready
    this.#ready = (async () => {
      const module = await this.#options.load()
      this.#module = module
      // `version()` 在旧产物里可能不存在；保持适配层原有语义（原实现直接调用）。
      const kernelVersion = module.version()
      return { kind: 'wasm', kernelVersion }
    })()
    try {
      return await this.#ready
    } catch (error) {
      // 加载失败不缓存：下一次允许重试（与原先每次 `#load` 失败后可重试一致）。
      this.#ready = undefined
      throw error
    }
  }

  createModel(ndf: number): FemrsBackendModel {
    const module = this.#module
    if (module === undefined) {
      throw new Error('femrs WASM 后端尚未就绪：必须先 await ensureReady() 再创建模型。')
    }
    const target: FemrsModel = new module.FemModel(ndf)
    return createModelRecorder(ndf, target)
  }

  createStagedModel(ndf: number): FemrsBackendStagedModel | undefined {
    const module = this.#module
    if (module === undefined) {
      throw new Error('femrs WASM 后端尚未就绪：必须先 await ensureReady() 再创建框架模型。')
    }
    const StagedModel = module.StagedFemModel
    if (StagedModel === undefined) return undefined
    const target: FemrsStagedModel = new StagedModel(ndf)
    return createStagedModelRecorder(ndf, target)
  }

  async solve(request: FemrsSolveRequest): Promise<FemrsSolveOutcome> {
    const { program, call } = request
    const target = programTargetOf(program)
    if (target === undefined) {
      throw new Error(
        'femrs WASM 后端收到一个不是由本后端创建的模型程序：无法找到对应的内核模型。',
      )
    }
    if (call.analysis === 'staged-nonlinear') {
      const staged = target as FemrsStagedModel
      const result: FemrsStagedResult = staged.solve(
        call.maxIter,
        call.tolerance,
        call.substeps,
      )
      return { analysis: call.analysis, result }
    }
    const model = target as FemrsModel
    switch (call.analysis) {
      case 'linear': {
        const result: FemrsStaticResult =
          call.gravity === undefined
            ? model.solveStatic()
            : model.solveStaticWithGravity(call.gravity)
        return { analysis: call.analysis, result }
      }
      case 'modal':
        return { analysis: call.analysis, result: solveModalOf(model, call) }
      case 'buckling':
        return { analysis: call.analysis, result: model.solveBuckling(call.numModes) }
      case 'nonlinear-static':
        return {
          analysis: call.analysis,
          result: model.solveNonlinear(call.loadSteps, call.maxIter, call.tolerance),
        }
      case 'arc-length':
        return {
          analysis: call.analysis,
          result: model.solveArcLength(
            call.maxSteps,
            call.maxIter,
            call.tolerance,
            call.psi,
          ),
        }
      case 'p-delta':
        return {
          analysis: call.analysis,
          result: model.solvePDelta(call.maxIter, call.tolerance),
        }
      case 'time-history':
        return {
          analysis: call.analysis,
          result: model.solveTransient(
            call.dt,
            call.steps,
            call.rayleighMass,
            call.rayleighStiffness,
          ),
        }
      case 'nonlinear-transient': {
        // 非线性时程是 fem-rs 0.4.0 的新入口；旧产物缺方法时显式失败，
        // 绝不退回线性 solveTransient（那会丢掉塑性 / 大位移 / 非线性 Link 本构）。
        const solveNonlinearTransient = model.solveNonlinearTransient
        if (typeof solveNonlinearTransient !== 'function') {
          throw new FemrsBackendError(
            'unsupported_feature',
            'femrs WASM 产物没有 solveNonlinearTransient 入口：非线性时程需要 fem-rs 0.4.0+ ' +
              '（HHT-α + Newton）。请升级并重建 WASM 产物；不会退回线性 solveTransient。',
          )
        }
        return {
          analysis: call.analysis,
          result: solveNonlinearTransient.call(
            model,
            call.dt,
            call.steps,
            call.rayleighMass,
            call.rayleighStiffness,
            call.alpha,
            call.maxIter,
            call.tolerance,
          ),
        }
      }
    }
  }

  async query(request: FemrsQueryRequest): Promise<FemrsQueryOutcome> {
    const target = programTargetOf(request.program) as FemrsModel | undefined
    if (target === undefined) {
      throw new Error(
        'femrs WASM 后端收到一个不是由本后端创建的模型程序：无法执行派生查询。',
      )
    }
    if (request.kind === 'solid-stresses') {
      const read = thenableMethod(target, 'solidStresses')
      if (read === undefined) {
        throw new FemrsQueryUnavailableError('solid-stresses', 'wasm')
      }
      return { kind: request.kind, values: read.call(target, request.displacements) }
    }
    if (request.kind === 'catenary') {
      const read = thenableMethod(target, 'catenaryResults')
      if (read === undefined) {
        throw new FemrsQueryUnavailableError('catenary', 'wasm')
      }
      return { kind: request.kind, values: read.call(target, request.displacements) }
    }
    if (request.kind === 'catenary-shape') {
      const sample = target.sampleCatenaryPoints
      if (typeof sample !== 'function') {
        throw new FemrsQueryUnavailableError('catenary-shape', 'wasm')
      }
      const ids = request.catenaryElementIds
      const points = request.pointsPerElement
      if (ids === undefined || !Array.isArray(ids) || !ids.every((id) => Number.isInteger(id) && id > 0)) {
        throw new Error('catenary-shape 查询需要正整数数组 catenaryElementIds。')
      }
      if (points === undefined || !Number.isInteger(points) || points < 2) {
        throw new Error(`catenary-shape 查询的 pointsPerElement=${String(points)} 必须是 ≥2 的整数。`)
      }
      return {
        kind: request.kind,
        values: ids.map((id) => ({
          element: id,
          points: sample.call(target, id, request.displacements, points),
        })),
      }
    }
    const read = thenableMethod(target, 'tensionMembraneResults')
    if (read === undefined) {
      throw new FemrsQueryUnavailableError('tension-membrane', 'wasm')
    }
    return { kind: request.kind, values: read.call(target, request.displacements) }
  }
}

/**
 * 模态入口：只有调用方请求逐模力且模块提供了 `solveModalWithForces` 时才走新入口。
 *
 * 旧产物缺方法（或普通模态分析不需要逐模力）一律用 `solveModal`，行为与改造前
 * 一致；缺方法时由求解器把"内核未提供逐模力"写成显式 omissions，不在这里失败。
 */
function solveModalOf(
  model: FemrsModel,
  call: Extract<FemrsSolveRequest['call'], { readonly analysis: 'modal' }>,
): FemrsModalResult {
  const optionFields = [
    call.tolerance === undefined ? undefined : 'tolerance',
    call.maxIter === undefined ? undefined : 'maxIter',
    call.subspaceExtra === undefined ? undefined : 'subspaceExtra',
  ].filter((field): field is string => field !== undefined)
  if (optionFields.length > 0) {
    // 用户显式给了模态收敛参数：必须有可承载这些参数的新入口。旧产物缺入口时
    // **显式失败**，不能悄悄退回 solveModal（那会算出与用户参数不同的结果）。
    const tolerance = call.tolerance ?? DEFAULT_MODAL_OPTIONS.tolerance
    const maxIter = call.maxIter ?? DEFAULT_MODAL_OPTIONS.maxIter
    const subspaceExtra = call.subspaceExtra ?? DEFAULT_MODAL_OPTIONS.subspaceExtra
    if (call.includeModeForces === true) {
      const withForces = (model as unknown as {
        readonly solveModalWithForcesWithOptions?: (
          numModes: number,
          tolerance: number,
          maxIter: number,
          subspaceExtra: number,
        ) => FemrsModalResult
      }).solveModalWithForcesWithOptions
      if (typeof withForces !== 'function') {
        throw new FemrsBackendError(
          'unsupported_feature',
          `femrs WASM 产物不支持模态求解参数（${optionFields.join(' / ')}）：` +
            '缺少 solveModalWithForcesWithOptions 入口（旧产物也不支持这些参数）。' +
            '请升级 WASM 产物，或去掉这些模态参数后重试；不会静默忽略参数。',
        )
      }
      return withForces.call(model, call.numModes, tolerance, maxIter, subspaceExtra)
    }
    const withOptions = (model as unknown as {
      readonly solveModalWithOptions?: (
        numModes: number,
        tolerance: number,
        maxIter: number,
        subspaceExtra: number,
      ) => FemrsModalResult
    }).solveModalWithOptions
    if (typeof withOptions !== 'function') {
      throw new FemrsBackendError(
        'unsupported_feature',
        `femrs WASM 产物不支持模态求解参数（${optionFields.join(' / ')}）：` +
          '缺少 solveModalWithOptions 入口（旧产物也不支持这些参数）。' +
          '请升级 WASM 产物，或去掉这些模态参数后重试；不会静默忽略参数。',
      )
    }
    return withOptions.call(model, call.numModes, tolerance, maxIter, subspaceExtra)
  }
  if (call.includeModeForces === true) {
    const withForces = (model as unknown as {
      readonly solveModalWithForces?: (numModes: number) => FemrsModalResult
    }).solveModalWithForces
    if (typeof withForces === 'function') {
      return withForces.call(model, call.numModes)
    }
  }
  return model.solveModal(call.numModes)
}

/** 读取可选的模型方法；缺失或不是函数都视为没有该入口。 */
function thenableMethod(
  target: FemrsModel,
  name: 'solidStresses' | 'tensionMembraneResults' | 'catenaryResults',
): ((this: FemrsModel, displacements: Float64Array) => readonly unknown[]) | undefined {
  const method = (target as unknown as Record<string, unknown>)[name]
  if (typeof method !== 'function') return undefined
  return method as (this: FemrsModel, displacements: Float64Array) => readonly unknown[]
}
