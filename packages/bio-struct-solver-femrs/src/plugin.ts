import { Service, defineConfig } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'
import type {
  AnalysisModel,
  AnalysisType,
  CaseOutcome,
  ChainSolveInput,
  ChainSolveResult,
  SolveOptions,
  SolveResult,
  StagedSolveInput,
  StagedSolveResult,
  StructSolverRegistry,
  StructSolverService,
} from '@building-in-one/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsNativeBackend } from './backend-native.ts'
import { WasmFemrsBackend } from './backend-wasm.ts'
import type { FemrsBackend } from './backend.ts'
import {
  FemrsSidecarClient,
  resolveFemrsSidecarBinary,
} from './sidecar-client.ts'
import type { FemrsSidecarStatus } from './sidecar-client.ts'
import { FEMRS_SUPPORTED_ANALYSIS_TYPES, FEMRS_SUPPORTED_TYPES, FemrsSolver } from './solver.ts'

/**
 * femrs 求解器插件的配置。
 *
 * 这些字段直接进 `FemrsSolverOptions` / 内核调用，因此改配置会改变**结果**：
 *  `femrsModule` 决定加载哪份 WASM 内核；`femrsSidecarBin` /
 *  `femrsBackendPolicy` 决定原生 sidecar 的接入与回退策略；`standards` 写进
 *  provenance（计算书要引用）；`gravity` 决定自重工况的加速度
 *  （`LoadCase.gravity` 是系数，要乘上它）。
 */
export const FEMRS_CONFIG = defineConfig({
  label: 'femrs 求解器',
  description:
    '把分析模型 IR 交给 femrs 内核求解（原生 sidecar 优先，能力不足 / 握手失败回退 WASM）。' +
    '求解器以服务形式登记进 ctx.structSolvers。',
  fields: {
    femrsModule: {
      kind: 'string',
      label: '求解内核（wasm 路径）',
      default: '',
      description: 'femrs 的 femrs.js 路径；留空则使用服务端配置的默认路径',
    },
    femrsSidecarBin: {
      kind: 'string',
      label: '原生侧车二进制（femrs --sidecar-v2）',
      default: '',
      description:
        '可选：原生 femrs 可执行文件路径（协议 v2）；留空则按标准安装目录自动探测，未找到时使用 WASM 求解',
    },
    femrsBackendPolicy: {
      kind: 'select',
      label: '求解后端策略',
      default: 'auto',
      values: ['auto', 'native', 'wasm'],
      description:
        'auto = 原生优先（握手/能力不足在求解开始前回退 WASM 并记录原因）；' +
        'native = 强制原生（不回退）；wasm = 强制 WASM。结果溯源记录实际后端',
    },
    standards: {
      kind: 'string',
      label: '规范版本',
      default: '',
      description: '写进溯源供计算书引用，例如「GB 50009-2012, GB 50017-2017」；逗号或分号分隔',
    },
    gravity: {
      kind: 'number',
      label: '重力加速度（m/s²）',
      default: 9.80665,
      min: 0,
      max: 100,
      step: 0.00001,
      description: '自重工况的加速度；IR 里的 gravity 是系数，适配层乘上本值再给内核',
    },
  },
})

/** 插件构造函数收到的配置（cordis 已按 schema 补过默认值）。 */
export interface FemrsSolverPluginConfig {
  readonly femrsModule?: string
  readonly femrsSidecarBin?: string
  readonly femrsBackendPolicy?: 'auto' | 'native' | 'wasm'
  /** 逗号 / 分号分隔的规范版本列表。 */
  readonly standards?: string
  readonly gravity?: number
}

/**
 * 本插件只要求一个能力：`ctx.structSolvers` 是注册表。
 *
 * 不 `declare module 'cordis'` 的原因很实际：本包不直接依赖 cordis
 * （插件只依赖 `@building-in-one/bio-sdk`），模块增强会因找不到模块而报 TS2664。
 * 用局部窄化 + 一次断言，同时把"依赖方向"写在类型上：
 * 求解器插件依赖的是**注册表契约**，不是 workbench。
 */
interface SolversContext extends Context {
  readonly structSolvers: StructSolverRegistry
}

/** 把逗号 / 分号分隔的规范字符串拆成列表；空项丢弃，避免 `['', '']` 进 provenance。 */
function parseStandards(text: string | undefined): readonly string[] {
  if (text === undefined) return []
  return text
    .split(/[,;，；]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

/**
 * femrs 求解器插件：**只做装配**。
 *
 * `FemrsSolver`（适配层）保持原样——它包含投影、逐工况求解、叠加与溯源，
 * 那些是“怎么算”，不属于插件的职责；“谁来装配、注册到哪、何时注销”才是。
 *
 * ## 为什么 `static inject = ['structSolvers']`
 *
 * 注册表由 workbench 装配根创建。`inject` 让 cordis 在注册表就绪前不启动本插件，
 * 从而使“插件加载顺序”不再是部署方的隐式责任——顺序错了应该由框架挡住，
 * 而不是等用户第一次点【运行分析】才看到 `ctx.structSolvers is undefined`。
 *
 * ## 为什么用 `private solver` 而不是 `#solver`
 *
 * cordis 的服务是**按访问生成的可追踪代理**：经 `ctx.femrsSolver` 调方法时
 * `this` 不是实例本身，JS 原生私有字段在代理下会直接抛错。
 * 但注册进注册表的是构造期的**真实实例**，`pick()` 返回它、方法在它上面调用，
 * 所以适配层 `FemrsSolver` 自己的 `#` 字段不受影响。
 */
export class FemrsSolverPlugin extends Service implements StructSolverService {
  static inject = ['structSolvers']
  static Config = FEMRS_CONFIG

  readonly solverId = 'femrs'
  readonly supportedTypes: readonly string[] = FEMRS_SUPPORTED_TYPES
  /**
   * 支持的**分析类型**。
   *
   * ⚠️ **必须显式转发给注册表**：`StructSolverService.supportedAnalysisTypes`
   * 是可选字段，缺省语义是 `['linear']`（见 `solvers.ts` 的
   * `supportedAnalysisTypesOf`）。本插件曾经只声明 `supportedTypes`，
   * 于是**真实装配**下 `pick` 把 modal / buckling / time-history /
   * nonlinear-static / p-delta 全部判成 no-solver——所有真机测试都直接
   * `new FemrsSolver(...)` 注册，恰好绕过了插件层，所以直到接通 P-Δ 才暴露。
   *
   * 新增/删除分析类型时**两处必须同时更新**：`FemrsSolver` 与这里都引用
   * {@link FEMRS_SUPPORTED_ANALYSIS_TYPES}，不要各写一份字面量。
   */
  readonly supportedAnalysisTypes: readonly AnalysisType[] = FEMRS_SUPPORTED_ANALYSIS_TYPES

  private readonly solver: FemrsSolver
  private readonly nativeBackend: FemrsNativeBackend | null
  private readonly sidecarResolution: {
    readonly source: 'config' | 'env' | 'cache' | 'missing'
    readonly binaryPath: string | null
  }
  private sidecarClient: FemrsSidecarClient | null = null

  /** 求解器版本要等内核加载后才有确定值，因此透传 getter 而不是缓存。 */
  get solverVersion(): string {
    return this.solver.solverVersion
  }

  /** 查询原生 `femrs --sidecar` 侧车可用状态（不触发子进程启动）。 */
  sidecarStatus(): FemrsSidecarStatus {
    return {
      available: this.sidecarResolution.binaryPath !== null,
      source: this.sidecarResolution.source,
      binaryPath: this.sidecarResolution.binaryPath,
      running: this.sidecarClient?.isRunning ?? false,
      handshake: this.sidecarClient?.lastHandshake ?? null,
    }
  }

  /** 按需获取原生 `femrs --sidecar` 客户端；未检测到二进制时返回 `null`（透明回退 WASM）。 */
  getSidecarClient(): FemrsSidecarClient | null {
    if (this.sidecarResolution.binaryPath === null) return null
    if (this.sidecarClient === null) {
      this.sidecarClient = new FemrsSidecarClient({
        binaryPath: this.sidecarResolution.binaryPath,
      })
    }
    return this.sidecarClient
  }

  constructor(ctx: Context, config: FemrsSolverPluginConfig = {}) {
    super(ctx, 'femrsSolver')

    // 路径由配置或环境给出：平台不硬编码对 femrs 仓库的依赖（同 CAD 插件的做法）。
    // 用 || 而不是 ??：schema 的默认值是空串，空串必须视为「未设置」才能回退到环境变量。
    const modulePath = config.femrsModule || process.env['FEMRS_MODULE']
    if (modulePath === undefined || modulePath === '') {
      throw new Error(
        '缺少求解内核：请在设置里填写「求解内核」，' +
          '或联系管理员完成安装。' +
          '求解器插件没有内核无法登记——静默装载一个算不了的求解器，' +
          '只会让用户在下一次 run 时收到更难懂的失败。',
      )
    }

    const standards = parseStandards(config.standards)
    this.sidecarResolution = resolveFemrsSidecarBinary({
      ...(config.femrsSidecarBin ? { configBinaryPath: config.femrsSidecarBin } : {}),
    })
    // S1：检测到原生二进制时接入协议 v2 后端（auto = native-first）。握手失败 /
    // 能力不足只在求解开始前回退 WASM，并在 provenance 记录原因；显式 native
    // 策略（直接构造 FemrsSolver 时）不回退。桌面仍保留 WASM 作为保证集。
    this.nativeBackend =
      this.sidecarResolution.binaryPath === null
        ? null
        : new FemrsNativeBackend({ binaryPath: this.sidecarResolution.binaryPath })
    const backends: FemrsBackend[] = []
    if (this.nativeBackend !== null) backends.push(this.nativeBackend)
    backends.push(new WasmFemrsBackend({ load: createNodeLoader({ modulePath }) }))
    this.solver = new FemrsSolver({
      backends,
      ...(config.femrsBackendPolicy === undefined
        ? {}
        : { backendPolicy: config.femrsBackendPolicy }),
      ...(standards.length > 0 ? { standards } : {}),
      ...(config.gravity === undefined ? {} : { gravity: config.gravity }),
    })

    // 登记的是**插件自己**（它实现 StructSolverService），而不是内部的适配器实例：
    // 这样注册表里的 solverId / supportedTypes 与插件对外声明的完全一致。
    const registration = (ctx as SolversContext).structSolvers.register(this)
    // 热改配置会重建插件实例：旧实例必须在 dispose 时注销，
    // 否则新实例登记同一个 `femrs` 会撞上"求解器已登记"。
    ctx.effect(() => () => {
      registration()
      void this.sidecarClient?.shutdown()
      this.sidecarClient = null
      void this.nativeBackend?.close()
    })
  }

  solve(model: AnalysisModel, options?: SolveOptions): Promise<SolveResult> {
    return this.solver.solve(model, options)
  }

  /**
   * **单工况求解**（ADR-0024 §2）：转发给适配层的 `solveCase`。
   *
   * 注册进 `ctx.structSolvers` 的是插件实例，编排层（`runAnalysis`）只认实例上
   * 声明的方法。漏转发时编排层会以 `case-solver-capability-missing` 失败；
   * 而所有"直接 new FemrsSolver"的测试仍会通过——与 `solveStaged` /
   * `supportedAnalysisTypes` 曾经漏转发是同一类坑。
   *
   * 适配层已经做了全部入口守卫（工况不存在 / 未实现类型 / 带 `continuesFrom`
   * 的单工况 / 时程能力边界 / 预检），插件**不再重复实现**，否则两套文案与
   * 判定顺序必然分叉。
   */
  solveCase(
    model: AnalysisModel,
    caseName: string,
    options?: SolveOptions,
  ): Promise<CaseOutcome> {
    return this.solver.solveCase(model, caseName, options)
  }

  /**
   * **续算链**（ADR-0024 §5）：转发给适配层的 `solveChain`。
   *
   * 链必须整条交给求解器（状态在链的推进过程里），编排层只对链头调
   * `solveCase`；漏转发会让所有续算链 `continuation-unsupported`，且**绝不**
   * 退回逐工况从零算——那正是契约禁止的静默降级。
   */
  solveChain(input: ChainSolveInput, options?: SolveOptions): Promise<ChainSolveResult> {
    return this.solver.solveChain(input, options)
  }

  /**
   * **阶段化求解**（ADR-0022 §六，T3）：转发给适配层的 `solveStaged`。
   *
   * 为什么必须在这里显式转发：注册进 `ctx.structSolvers` 的是**插件实例**，
   * 编排层只认它声明的方法。少这一个转发，真实装配下
   * `stage-solver-capability-missing`——而"直接 new FemrsSolver"的测试会全部通过
   * （与 `supportedAnalysisTypes` 曾经漏转发是同一类坑，见类文档）。
   */
  solveStaged(input: StagedSolveInput, options?: SolveOptions): Promise<StagedSolveResult> {
    return this.solver.solveStaged(input, options)
  }
}
