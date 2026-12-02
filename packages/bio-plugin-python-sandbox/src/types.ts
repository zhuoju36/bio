/**
 * `@building-in-one/bio-plugin-python-sandbox` 的核心类型与硬性资源上限。
 *
 * 对应设计文档：`docs/design-python-sandbox-pyodide.md`。
 */

/** 允许注入到 `bio` 桥接模块的只读上下文范围。 */
export type PythonContextScope = 'summary' | 'document' | 'results' | 'selection'

export const PYTHON_CONTEXT_SCOPES: readonly PythonContextScope[] = Object.freeze([
  'summary',
  'document',
  'results',
  'selection',
])

export const DEFAULT_CONTEXT_SCOPES: readonly PythonContextScope[] = Object.freeze([
  'summary',
  'selection',
])

/** 允许在沙箱中按需预加载的白名单科学计算包（禁止任意 PyPI 联网安装）。 */
export type PythonAllowedPackage = 'numpy'

export const ALLOWED_PACKAGES: readonly PythonAllowedPackage[] = Object.freeze(['numpy'])

/** 沙箱硬性安全与资源上限（与设计草案 §3 对齐）。 */
export const SANDBOX_LIMITS = Object.freeze({
  /** Python 源码 UTF-8 字节上限（32 KB）。 */
  maxCodeBytes: 32 * 1024,
  /** 默认单次执行超时（15 s）。 */
  defaultTimeoutMs: 15_000,
  /** 允许配置的最小超时（1 s）。 */
  minTimeoutMs: 1_000,
  /** 允许配置的最大超时（60 s）。 */
  maxTimeoutMs: 60_000,
  /** `stdout` 截断上限（8 KB）。 */
  maxStdoutBytes: 8 * 1024,
  /** `stderr` 截断上限（8 KB）。 */
  maxStderrBytes: 8 * 1024,
  /** 结构化 `result` JSON 字节上限（64 KB）。 */
  maxResultJsonBytes: 64 * 1024,
  /** 单次 `python.run_batch_ops` 允许产出的最大写操作条数。 */
  maxBatchOps: 200,
  /** Worker 默认老生代内存上限（MB）。 */
  defaultMaxOldGenMb: 512,
  /** Worker 默认新生代内存上限（MB）。 */
  defaultMaxYoungGenMb: 64,
})

/** 默认目标 Pyodide 运行时版本。 */
export const DEFAULT_PYODIDE_VERSION = '0.27.5'

/** 离线目录环境变量名（与 `FEMRS_MODULE` / `BIO_OCCT_NATIVE_BIN` 口径一致）。 */
export const PYODIDE_DIR_ENV = 'BIO_PYODIDE_DIR'

/** 传给 Python `bio` 桥接模块的只读上下文快照（纯 JSON 可序列化数据）。 */
export interface PythonContextSnapshot {
  readonly summary?: unknown
  readonly document?: unknown
  readonly results?: unknown
  readonly selection?: unknown
  readonly units?: Readonly<Record<string, string>>
}

/** 宿主按需提供当前只读上下文快照的回调。 */
export type PythonContextProvider = (
  scopes: readonly PythonContextScope[],
) => PythonContextSnapshot | Promise<PythonContextSnapshot>

/** `python.run_analysis` 输入参数。 */
export interface PythonRunAnalysisInput {
  /** 待执行的 Python 3 源码（UTF-8，长度上限 32 KB）。 */
  readonly code: string
  /** 需要注入到 `bio` 模块的只读上下文范围；默认 `['summary', 'selection']`。 */
  readonly context?: readonly PythonContextScope[]
  /** 需要预加载的白名单科学计算包；目前仅允许 `['numpy']`。 */
  readonly packages?: readonly PythonAllowedPackage[]
  /** 单次超时毫秒数（1000 ~ 60000，默认 15000）。 */
  readonly timeoutMs?: number
}

/** 沙箱执行错误码。 */
export type PythonSandboxErrorCode =
  | 'timeout'
  | 'runtime-error'
  | 'memory-limit'
  | 'output-too-large'
  | 'runtime-unavailable'
  | 'invalid-input'
  | 'policy-rejected'
  | 'batch-failed'
  | 'batch-unavailable'

/** 结构化错误信息。 */
export interface PythonSandboxError {
  readonly code: PythonSandboxErrorCode
  readonly message: string
  readonly traceback?: string
}

/** `python.run_analysis` 返回结构。 */
export interface PythonRunAnalysisOutput {
  readonly ok: boolean
  readonly source: 'python-sandbox'
  readonly durationMs: number
  readonly stdout: string
  readonly stderr: string
  /** 脚本赋值给全局变量 `RESULT` 或调用 `bio.set_result(...)` 的 JSON 结果。 */
  readonly result?: unknown
  readonly truncated?: boolean
  readonly error?: PythonSandboxError
}

/** 单条由 `bio.emit(tool, args)` 收集的提案写操作。 */
export interface PythonBatchOp {
  readonly tool: string
  readonly args: Record<string, unknown>
}

/** `python.run_batch_ops` 输入参数。 */
export interface PythonRunBatchOpsInput extends PythonRunAnalysisInput {
  /** 可选：本次批量编辑在撤销历史中的操作标签。 */
  readonly label?: string
}

/** `runBatchScript`（沙箱侧仅收集 `ops` 而不直接触碰宿主状态）的返回结构。 */
export interface PythonRunBatchScriptOutput extends PythonRunAnalysisOutput {
  readonly ops: readonly PythonBatchOp[]
}

/** 单条被宿主策略或执行器拒绝的提案写操作。 */
export interface PythonBatchOpRejection {
  readonly index: number
  readonly tool: string
  readonly reason: string
}

/** 宿主批量执行器返回结果。 */
export interface PythonBatchApplyResult {
  readonly ok: boolean
  readonly appliedCount: number
  readonly recorded: boolean
  readonly canUndo: boolean
  readonly ops?: readonly PythonBatchOp[]
  readonly rejectedOps?: readonly PythonBatchOpRejection[]
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly failedAtIndex?: number
    readonly tool?: string
  }
  readonly rolledBack?: boolean
}

/** 宿主注入的批量写操作事务执行回调。 */
export type PythonBatchExecutor = (input: {
  readonly ops: readonly PythonBatchOp[]
  readonly label?: string
}) => Promise<PythonBatchApplyResult>

/** `python.run_batch_ops` 返回结构。 */
export interface PythonRunBatchOpsOutput {
  readonly ok: boolean
  readonly source: 'python-sandbox'
  readonly durationMs: number
  readonly stdout: string
  readonly stderr: string
  readonly result?: unknown
  readonly truncated?: boolean
  readonly ops: readonly PythonBatchOp[]
  readonly appliedCount: number
  readonly recorded: boolean
  readonly canUndo: boolean
  readonly rolledBack?: boolean
  readonly rejectedOps?: readonly PythonBatchOpRejection[]
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly traceback?: string
    readonly failedAtIndex?: number
    readonly tool?: string
  }
}

/** 本地 Pyodide 运行时资产状态。 */
export interface PyodideRuntimeStatus {
  readonly ready: boolean
  readonly version: string
  readonly source: 'env' | 'config' | 'cache' | 'package' | 'missing'
  readonly runtimeDir: string
  readonly missingFiles: readonly string[]
  readonly totalBytes: number
  readonly numpyAvailable: boolean
  readonly actionableHint?: string
}

/** 离线资产 SHA-256 清单项。 */
export interface PyodideAssetChecksum {
  readonly file: string
  readonly sha256: string
}

/** 插件配置项（与 `defineConfig` 对齐）。 */
export interface PythonSandboxPluginConfig {
  /** 可选：自定义本地 Pyodide 运行时目录（留空则按 `BIO_PYODIDE_DIR` 或默认缓存目录解析）。 */
  readonly runtimeDir?: string
  /** 默认单次执行超时（秒，5 ~ 60，默认 15）。 */
  readonly timeoutSeconds?: number
  /** 是否允许脚本加载白名单 `numpy` 包。 */
  readonly enableNumpy?: boolean
  /** 隔离 Worker 内存上限（MB，128 ~ 2048，默认 512）。 */
  readonly maxMemoryMb?: number
}
