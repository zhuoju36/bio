/**
 * `@building-in-one/bio-plugin-python-sandbox` —— BiO AI 助手内置轻量 Python 沙箱插件。
 *
 * - 仅依赖 `@building-in-one/bio-sdk`（遵守 `sdk → host → core` 单向边界）；
 * - 启动时向 `ctx.bio.tools` 登记 `python.run_analysis` 与 `python.run_batch_ops`，卸载时自动注销并终止隔离 Worker；
 * - 通过 `defineConfig` 自动生成「设置 → Python 沙箱」配置面板。
 */

import { defineConfig, Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'

import { PYODIDE_DIR_ENV, SANDBOX_LIMITS } from './types.ts'
import type {
  PyodideRuntimeStatus,
  PythonBatchExecutor,
  PythonContextProvider,
  PythonRunAnalysisInput,
  PythonRunAnalysisOutput,
  PythonRunBatchOpsInput,
  PythonRunBatchOpsOutput,
  PythonSandboxPluginConfig,
} from './types.ts'
import { pythonSandboxTools } from './tools.ts'
import { PythonSandboxRunner } from './worker-runner.ts'

export * from './types.ts'
export * from './runtime.ts'
export * from './downloader.ts'
export * from './bridge-python.ts'
export * from './worker-source.ts'
export * from './worker-runner.ts'
export * from './tools.ts'

export const PYTHON_SANDBOX_CONFIG = defineConfig({
  label: 'Python 沙箱',
  description:
    '为 AI 助手提供基于 Pyodide WASM 的只读 Python 计算与统计环境（无宿主机文件与网络权限）。',
  fields: {
    runtimeDir: {
      kind: 'string',
      label: '离线 Pyodide 运行时目录',
      default: '',
      description: `留空则按环境变量 ${PYODIDE_DIR_ENV} 或本地默认缓存目录（~/.bio/runtime/pyodide/）自动查找。`,
    },
    timeoutSeconds: {
      kind: 'number',
      label: '单次执行超时（秒）',
      default: SANDBOX_LIMITS.defaultTimeoutMs / 1000,
      min: 5,
      max: 60,
      step: 1,
      description: '超时后强制终止隔离 Worker 并在下次调用时自动重建。',
    },
    enableNumpy: {
      kind: 'boolean',
      label: '允许加载 numpy',
      default: true,
      description: '允许脚本在白名单内按需加载本地缓存的 numpy（禁止联网装包）。',
    },
    maxMemoryMb: {
      kind: 'number',
      label: 'Worker 内存上限（MB）',
      default: SANDBOX_LIMITS.defaultMaxOldGenMb,
      min: 128,
      max: 2048,
      step: 64,
      description: '隔离 Worker 老生代堆内存上限，触顶时返回 memory-limit 而不影响主服务。',
    },
  },
})

export interface PythonSandboxService {
  runAnalysis(input: PythonRunAnalysisInput): Promise<PythonRunAnalysisOutput>
  runBatchOps(input: PythonRunBatchOpsInput): Promise<PythonRunBatchOpsOutput>
  setBatchExecutor(executor: PythonBatchExecutor | undefined): void
  getRuntimeStatus(): PyodideRuntimeStatus
  setContextProvider(provider: PythonContextProvider | undefined): void
  dispose(): Promise<void>
}

declare module '@building-in-one/bio-sdk' {
  interface PluginContext {
    pythonSandbox?: PythonSandboxService
  }
}

export class PythonSandboxPlugin extends Service implements PythonSandboxService {
  static inject = ['bio']
  static Config = PYTHON_SANDBOX_CONFIG

  private readonly runner: PythonSandboxRunner

  constructor(ctx: Context, config: PythonSandboxPluginConfig = {}) {
    super(ctx, 'pythonSandbox')

    const timeoutMs =
      typeof config.timeoutSeconds === 'number' && Number.isFinite(config.timeoutSeconds)
        ? Math.round(config.timeoutSeconds * 1000)
        : SANDBOX_LIMITS.defaultTimeoutMs

    this.runner = new PythonSandboxRunner({
      ...(config.runtimeDir ? { runtimeDir: config.runtimeDir } : {}),
      defaultTimeoutMs: timeoutMs,
      ...(config.enableNumpy === undefined ? {} : { enableNumpy: config.enableNumpy }),
      ...(config.maxMemoryMb === undefined
        ? {}
        : { maxOldGenerationSizeMb: config.maxMemoryMb }),
    })

    const handles = pythonSandboxTools({
      runAnalysis: (input) => this.runner.runAnalysis(input),
      runBatchOps: (input) => this.runner.runBatchOps(input),
    }).map((tool) => ctx.bio.tools.register(tool))

    ctx.effect(() => () => {
      for (const handle of handles) handle()
      void this.runner.dispose()
    })
  }

  runAnalysis(input: PythonRunAnalysisInput): Promise<PythonRunAnalysisOutput> {
    return this.runner.runAnalysis(input)
  }

  runBatchOps(input: PythonRunBatchOpsInput): Promise<PythonRunBatchOpsOutput> {
    return this.runner.runBatchOps(input)
  }

  setBatchExecutor(executor: PythonBatchExecutor | undefined): void {
    this.runner.setBatchExecutor(executor)
  }

  getRuntimeStatus(): PyodideRuntimeStatus {
    return this.runner.getRuntimeStatus()
  }

  setContextProvider(provider: PythonContextProvider | undefined): void {
    this.runner.setContextProvider(provider)
  }

  dispose(): Promise<void> {
    return this.runner.dispose()
  }
}

export default PythonSandboxPlugin
