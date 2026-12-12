/**
 * 3dm sidecar 的进程管理与二进制发现。
 *
 * 两条后端共用同一份 NDJSON 协议，但进程形态不同：
 *
 *  - **C++ / OpenNURBS（首选）**：`3dm-sidecar <file.3dm>`，直接读对象表；
 *  - **Python / rhino3dm（回退）**：`python import_3dm.py <file.3dm>`，开发机
 *    没构建二进制时的便利路径。
 *
 * ## 二进制发现顺序（显式优先）
 *
 * 1. `BIO_3DM_NATIVE_BIN`：部署方显式配置。**设置了但不可用时立即失败**，
 *    不静默回退 Python——否则“我明明配了路径”和“实际跑的是 Python”会同时
 *    成立，排查无从下手；
 * 2. 仓库构建产物：`tools/3dm-sidecar/build/{cmake/,bin/,}3dm-sidecar`
 *    （`build.sh` 的输出位置；`npm` 包不含二进制，这条只对源码仓库/私有部署有效）；
 * 3. `PATH` 上的 `3dm-sidecar`。
 *
 * 都没有时，`import3dmFromPath` 在 `backend='auto'` 下回退 Python 并追加一条
 * 显式 warning（“使用 Python 回退”），同时把 `stats.backend` 标成 `python`。
 *
 * ## 超时 / 崩溃
 *
 * 与 `bio-occt-native` 同口径：超时 SIGKILL；非零退出映射成
 * `bio-3dm-native-exit`；spawn 的 ENOENT 映射成 `bio-3dm-native-unavailable`。
 * `shell: false`，路径来自部署方而不是用户输入，不经过 shell 解析。
 */

import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readNdjsonRecords } from './ndjson.ts'
import { Bio3dmNativeError, DEFAULT_SIDECAR_TIMEOUT_MS } from './types.ts'
import type {
  Native3dmAvailability,
  Native3dmBinaryDiscoveryInput,
} from './types.ts'

/** 探测 `import rhino3dm` 的超时：venv 正常时 <1 s，15 s 足够冷启动。 */
const PROBE_TIMEOUT_MS = 15_000

/** 退出码错误里最多带多少 stderr 字符（防止把整段 traceback 塞进 HTTP 响应）。 */
const STDERR_TAIL_CHARS = 16 * 1024

/** 显式指定 C++ sidecar 可执行文件的环境变量（与 `bio-occt-native` 同风格）。 */
export const NATIVE_3DM_BIN_ENV = 'BIO_3DM_NATIVE_BIN'

/** C++ 可执行文件名（与 CMake target 一致）。 */
export const NATIVE_3DM_BINARY_NAME = '3dm-sidecar'

/** 构建/配置指引（错误信息里原样给出，避免“去翻文档”）。 */
export const NATIVE_3DM_DISCOVERY_HINT =
  '构建见 tools/3dm-sidecar/README.md（tools/3dm-sidecar/build.sh），' +
  `也可以把 BIO_3DM_NATIVE_BIN 指向自己的 3dm-sidecar。`

/**
 * Windows 上 `spawn(shell:false)` 能**直接**执行的文件扩展名。
 *
 * Windows 没有 POSIX 的可执行位：`fs.accessSync(path, X_OK)` 在 Windows 上是
 * 空操作（等价于 F_OK），任何存在的文件都会“通过”可执行判定。但本模块用
 * `shell:false` 拉起原生 sidecar，只有 PE 可执行文件能被 CreateProcess 直接
 * 执行：`.cmd`/`.bat` 需要 `shell:true`（本模块明确不用），shebang 脚本更是
 * 直接 `spawn EFTYPE`。所以 Windows 上必须按扩展名判定——否则一个同名脚本
 * 会被发现逻辑选中，错误推迟到 spawn 阶段，报错完全指不到“路径配错了”。
 */
export const WINDOWS_SPAWNABLE_EXTENSIONS = ['.exe', '.com'] as const

/** 文件名是否是 Windows 可直接 spawn 的可执行文件（扩展名大小写不敏感）。 */
export function isWindowsSpawnableBinary(path: string): boolean {
  const lower = path.toLowerCase()
  return WINDOWS_SPAWNABLE_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

/** 默认的 Python sidecar 脚本位置（相对本文件；src 与 dist 到仓库根的深度相同）。 */
export function defaultSidecarPath(): string {
  const fromEnv = process.env['BIO_3DM_NATIVE_SIDECAR']?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  return fileURLToPath(new URL('../../../tools/rhino3dm-sidecar/import_3dm.py', import.meta.url))
}

/**
 * 解释器候选顺序。
 *
 * 显式参数 > `BIO_3DM_NATIVE_PYTHON` > 开发用 `/tmp/bio-3dm-native-venv`
 * （与 `tools/rhino3dm-sidecar/README.md` 的创建命令一致，让真机验收不用额外
 * 设环境变量）> PATH 上的 `python3` / `python`。
 *
 * 生产部署应显式设置 `BIO_3DM_NATIVE_PYTHON`：`/tmp` 不是持久位置，也不该
 * 成为部署契约的一部分。
 */
export function pythonCandidates(explicit?: string): string[] {
  const candidates: string[] = []
  const add = (value: string | undefined): void => {
    if (value === undefined) return
    const trimmed = value.trim()
    if (trimmed !== '' && !candidates.includes(trimmed)) candidates.push(trimmed)
  }
  add(explicit)
  add(process.env['BIO_3DM_NATIVE_PYTHON'])
  // 兼容早期脚本可能用过的名字；只做兜底，文档只提 BIO_3DM_NATIVE_PYTHON。
  add(process.env['BIO_3DM_PYTHON'])
  const devVenv = join(tmpdir(), 'bio-3dm-native-venv', 'bin', 'python')
  if (existsSync(devVenv)) add(devVenv)
  add('python3')
  add('python')
  return candidates
}

/** 探测某个解释器能否 `import rhino3dm`；成功返回版本号，失败返回 undefined。 */
async function probePython(pythonPath: string): Promise<string | undefined> {
  return await new Promise<string | undefined>((resolvePromise) => {
    let settled = false
    const finish = (value: string | undefined): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(value)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(pythonPath, ['-c', 'import rhino3dm; print(rhino3dm.__version__)'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      })
    } catch {
      resolvePromise(undefined)
      return
    }
    let stdout = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      // 版本号很短；仍然设上限，避免异常解释器刷屏。
      if (stdout.length < 4096) stdout += chunk.toString('utf8')
    })
    // stderr 只用于判失败，不需要内容。
    child.stderr?.on('data', () => {})
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(undefined)
    }, PROBE_TIMEOUT_MS)
    child.once('error', () => finish(undefined))
    child.once('close', (code) => {
      finish(code === 0 && stdout.trim() !== '' ? stdout.trim() : undefined)
    })
  })
}

interface PythonProbeResult {
  readonly pythonPath?: string
  readonly rhino3dmVersion?: string
  readonly reason?: string
}

/** 探测 Python + rhino3dm + sidecar 脚本是否齐备；失败是值，不抛异常。 */
async function probePythonSidecar(
  explicitPython: string | undefined,
  sidecarPath: string,
): Promise<PythonProbeResult> {
  if (!existsSync(sidecarPath)) {
    return {
      reason: `sidecar 脚本不存在：${sidecarPath}。请确认仓库完整，或设置 BIO_3DM_NATIVE_SIDECAR。`,
    }
  }
  const tried: string[] = []
  for (const candidate of pythonCandidates(explicitPython)) {
    tried.push(candidate)
    const version = await probePython(candidate)
    if (version !== undefined) {
      return { pythonPath: candidate, rhino3dmVersion: version }
    }
  }
  return {
    reason:
      `没有可用的 Python + rhino3dm（已尝试：${tried.join(', ')}）。` +
      '安装方式：python3 -m venv /tmp/bio-3dm-native-venv && ' +
      '/tmp/bio-3dm-native-venv/bin/pip install rhino3dm；' +
      '然后用 BIO_3DM_NATIVE_PYTHON 指向该解释器。',
  }
}

/* ─────────────────────────── 二进制发现 ─────────────────────────── */

/** 仓库根目录（`src/`/`dist/` 到仓库根的深度相同）。 */
export function defaultRepoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
}

/** 候选来源：显式环境变量 / 仓库构建产物 / PATH。 */
export type Native3dmBinarySource = 'env' | 'build' | 'path'

/** 一个候选路径；`label` 只用于错误信息与诊断。 */
export interface Native3dmBinaryCandidate {
  readonly path: string
  readonly source: Native3dmBinarySource
  readonly label: string
}

/** 发现输入的扩展（允许测试注入平台与 PATH 分隔符）。 */
export interface Native3dmBinaryCandidateSpec extends Native3dmBinaryDiscoveryInput {
  readonly platform?: string
  readonly pathDelimiter?: string
}

/**
 * 按优先级生成候选路径（**不做文件探测**）。
 *
 * 构建产物按 `build.sh` 的默认输出位置排列；多列一条扁平/`bin` 位置是为了
 * 兼容“把二进制单独拷进 build/”的手工部署。
 */
export function native3dmBinaryCandidates(
  spec: Native3dmBinaryCandidateSpec = {},
): readonly Native3dmBinaryCandidate[] {
  const platform = spec.platform ?? process.platform
  const binary =
    platform === 'win32' ? `${NATIVE_3DM_BINARY_NAME}.exe` : NATIVE_3DM_BINARY_NAME
  const candidates: Native3dmBinaryCandidate[] = []
  const seen = new Set<string>()
  const add = (path: string, source: Native3dmBinarySource, label: string): void => {
    if (path.trim() === '' || seen.has(path)) return
    seen.add(path)
    candidates.push({ path, source, label })
  }

  const envRaw = spec.envValue !== undefined ? spec.envValue : process.env[NATIVE_3DM_BIN_ENV]
  const envValue = envRaw?.trim() ?? ''
  if (envValue !== '') add(envValue, 'env', `${NATIVE_3DM_BIN_ENV}（显式配置）`)

  const root = spec.repoRoot ?? defaultRepoRoot()
  if (root.trim() !== '') {
    add(
      join(root, 'tools', '3dm-sidecar', 'build', 'cmake', binary),
      'build',
      '构建产物（build/cmake）',
    )
    add(join(root, 'tools', '3dm-sidecar', 'build', binary), 'build', '构建产物（build）')
    add(join(root, 'tools', '3dm-sidecar', 'build', 'bin', binary), 'build', '构建产物（build/bin）')
  }

  const pathRaw = spec.pathValue !== undefined ? spec.pathValue : process.env.PATH
  const separator = spec.pathDelimiter ?? delimiter
  for (const entry of (pathRaw ?? '').split(separator)) {
    if (entry.trim() === '') continue
    add(join(entry, binary), 'path', 'PATH')
  }
  return candidates
}

/** 探测失败原因。 */
export type Native3dmBinaryAttemptProblem = 'missing' | 'not-executable'

/** 一次探测记录。 */
export interface Native3dmBinaryAttempt {
  readonly path: string
  readonly source: Native3dmBinarySource
  readonly label: string
  readonly problem: Native3dmBinaryAttemptProblem
}

/** 发现结果；失败时 `reason` 是可直接展示的中文（多行）。 */
export interface Native3dmBinaryResolution {
  readonly ok: boolean
  readonly binPath?: string
  readonly source?: Native3dmBinarySource
  readonly reason?: string
  readonly attempts: readonly Native3dmBinaryAttempt[]
}

/** 探测函数（注入：真实解析用 `node:fs`，单测用内存表）。 */
export interface Native3dmBinaryProbe {
  readonly exists: (path: string) => boolean
  readonly isExecutable: (path: string) => boolean
}

function describeAttempt(attempt: Native3dmBinaryAttempt, platform: string): string {
  const problem =
    attempt.problem === 'missing'
      ? '不存在'
      : platform === 'win32'
        ? '存在但不是 Windows 可执行文件（需要 .exe/.com）'
        : '存在但不可执行（chmod +x 或重新构建）'
  return `${attempt.path}（${problem}）`
}

/** 生成可读的发现失败原因（先讲试过什么，再讲怎么修）。 */
export function formatNative3dmBinaryFailure(input: {
  readonly attempts: readonly Native3dmBinaryAttempt[]
  readonly envValue: string
  /** 决定“不可执行”的修复提示口径（Windows 无 chmod 概念）。 */
  readonly platform?: string
}): string {
  const platform = input.platform ?? process.platform
  const lines: string[] = ['找不到可用的原生 3dm sidecar 可执行文件（3dm-sidecar）。']
  if (input.envValue !== '') {
    lines.push(
      `  ${NATIVE_3DM_BIN_ENV}=${input.envValue} 已设置，但它不可用；` +
        '显式配置不会静默回退到其他二进制。',
    )
  }
  if (input.attempts.length > 0) {
    lines.push('  尝试过的路径：')
    for (const attempt of input.attempts) {
      lines.push(`    - ${describeAttempt(attempt, platform)}`)
    }
  }
  lines.push('  修复方式：')
  lines.push('    1) 从源码构建：tools/3dm-sidecar/build.sh（或 cmake -S tools/3dm-sidecar -B build）')
  lines.push(`    2) 或把 ${NATIVE_3DM_BIN_ENV} 指向已构建的 3dm-sidecar`)
  lines.push('    3) 开发机暂时不构建也可以：客户端会回退 Python rhino3dm（stats.backend=python）')
  lines.push(`  ${NATIVE_3DM_DISCOVERY_HINT}`)
  return lines.join('\n')
}

/**
 * 纯函数版发现：按候选顺序探测，返回选中的路径或可读失败原因。
 *
 * 语义细节：
 *  - `BIO_3DM_NATIVE_BIN` 是**显式配置**：文件不存在/不可执行立即失败，
 *    不继续找构建产物或 PATH（避免“配了却跑了另一个 binary”）；
 *  - 构建产物与 PATH 逐个尝试：存在但不可执行时记一条尝试并继续；
 *  - 任何候选都没有时返回 `ok=false`，由调用方决定回退 Python。
 */
export function planNative3dmBinaryResolution(
  spec: Native3dmBinaryCandidateSpec & Native3dmBinaryProbe,
): Native3dmBinaryResolution {
  const envRaw = spec.envValue !== undefined ? spec.envValue : process.env[NATIVE_3DM_BIN_ENV]
  const envValue = envRaw?.trim() ?? ''
  const platform = spec.platform ?? process.platform
  const candidates = native3dmBinaryCandidates({ ...spec, envValue })
  const attempts: Native3dmBinaryAttempt[] = []
  const failure = (): Native3dmBinaryResolution => ({
    ok: false,
    attempts,
    reason: formatNative3dmBinaryFailure({ attempts, envValue, platform }),
  })

  const envCandidate = candidates.find((candidate) => candidate.source === 'env')
  if (envCandidate !== undefined) {
    if (!spec.exists(envCandidate.path)) {
      attempts.push({ ...envCandidate, problem: 'missing' })
      return failure()
    }
    if (!spec.isExecutable(envCandidate.path)) {
      attempts.push({ ...envCandidate, problem: 'not-executable' })
      return failure()
    }
    return { ok: true, binPath: envCandidate.path, source: 'env', attempts: [] }
  }

  if (candidates.length === 0) {
    return failure()
  }

  for (const candidate of candidates) {
    if (!spec.exists(candidate.path)) {
      attempts.push({ ...candidate, problem: 'missing' })
      continue
    }
    if (!spec.isExecutable(candidate.path)) {
      attempts.push({ ...candidate, problem: 'not-executable' })
      continue
    }
    return { ok: true, binPath: candidate.path, source: candidate.source, attempts }
  }
  return failure()
}

/** 真实文件系统判定：存在且是普通文件才算候选（目录不能 spawn）。 */
function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * 可执行判定（平台敏感）：
 *
 *  - POSIX：普通文件 + `X_OK`（缺文件/缺执行位都不算命中）；
 *  - Windows：普通文件 + 扩展名在 {@link WINDOWS_SPAWNABLE_EXTENSIONS} 内。
 *    `X_OK` 在 Windows 上是空操作，只按它判定会把任何同名脚本当成可执行，
 *    最终在 spawn 阶段报 `EFTYPE`——那不是“发现”该给出的错误。
 */
function fileIsExecutable(path: string, platform: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (platform === 'win32') return isWindowsSpawnableBinary(path)
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 真实解析：读 `BIO_3DM_NATIVE_BIN` + 仓库构建产物 + `PATH`，探测文件系统。
 *
 * `spec.platform` 同时影响候选文件名（Windows 加 `.exe`）与可执行判定，
 * 保证“模拟另一个平台”的单测与真实运行走同一套语义。
 *
 * 不抛异常（失败是值），调用方决定“回退 Python”还是直接报错。
 */
export function resolveNative3dmBinary(
  spec: Native3dmBinaryCandidateSpec = {},
): Native3dmBinaryResolution {
  const platform = spec.platform ?? process.platform
  return planNative3dmBinaryResolution({
    ...spec,
    platform,
    exists: fileExists,
    isExecutable: (path) => fileIsExecutable(path, platform),
  })
}

/* ─────────────────────────── 可用性探测 ─────────────────────────── */

/**
 * 探测原生 sidecar 是否可用。
 *
 * 不传 `sidecarPath` 时优先看 C++ 二进制：找到就 `backend='native-cpp'`；
 * 同时仍会探测 Python（HTTP 路由目前以 `pythonPath` 作为可用判据，双后端
 * 都给出更稳）。传了 `sidecarPath` 表示调用方明确要走 Python 脚本（单测的
 * 假脚本/自定义部署），此时只探测 Python，保持旧行为不变。
 *
 * 不做模块级缓存：调用方（服务端）自己缓存结果并在部署修复后失效。
 */
export async function probeNative3dm(options?: {
  readonly pythonPath?: string
  readonly sidecarPath?: string
}): Promise<Native3dmAvailability> {
  const explicitSidecar = options?.sidecarPath
  const sidecarPath = explicitSidecar ?? defaultSidecarPath()
  const pythonOnly = explicitSidecar !== undefined
  const binary = pythonOnly ? undefined : resolveNative3dmBinary({})
  const python = await probePythonSidecar(options?.pythonPath, sidecarPath)

  if (binary !== undefined && binary.ok && binary.binPath !== undefined) {
    return {
      available: true,
      binaryPath: binary.binPath,
      sidecarPath,
      backend: 'native-cpp',
      ...(python.pythonPath !== undefined
        ? { pythonPath: python.pythonPath, rhino3dmVersion: python.rhino3dmVersion }
        : {}),
    }
  }
  if (python.pythonPath !== undefined) {
    return {
      available: true,
      pythonPath: python.pythonPath,
      sidecarPath,
      ...(python.rhino3dmVersion !== undefined
        ? { rhino3dmVersion: python.rhino3dmVersion }
        : {}),
      backend: 'python',
    }
  }
  const reasons: string[] = []
  if (binary?.reason !== undefined) reasons.push(binary.reason)
  if (python.reason !== undefined) reasons.push(`Python 回退也不可用：${python.reason}`)
  return {
    available: false,
    sidecarPath,
    reason: reasons.join('\n'),
  }
}

/* ─────────────────────────── 进程运行 ─────────────────────────── */

/** 一次子进程调用的公共参数。 */
interface RunProcessOptions {
  readonly command: string
  readonly args: readonly string[]
  readonly filePath: string
  readonly timeoutMs?: number
  readonly env?: Readonly<Record<string, string>>
  /** 每解析出一行就回调；回调抛错会强杀子进程并原样向上抛。 */
  readonly onRecord: (record: unknown) => void
  /** 错误文案里的进程称谓（“原生 3dm sidecar” / “Python sidecar”）。 */
  readonly label: string
  /** spawn ENOENT 时给用户的可操作提示。 */
  readonly missingHint: string
}

/** `runSidecar` / `runNative3dmSidecar` 的返回值。 */
export interface SidecarOutcome {
  readonly elapsedMs: number
  readonly stderrTail: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 运行 sidecar 直到退出，逐行把记录交给 `onRecord`。
 *
 * 失败语义（两种后端一致）：
 *  - spawn 失败（ENOENT）→ `bio-3dm-native-unavailable`；
 *  - 其它 spawn 失败（EACCES/架构不匹配）→ `bio-3dm-native-spawn-failed`；
 *  - 超时 → 强杀后 `bio-3dm-native-timeout`；
 *  - 非零退出 → `bio-3dm-native-exit`，message 带退出码与 stderr 尾部；
 *  - 回调里的错误（坏 JSON、sidecar error 行）原样抛出。
 */
async function runProcess(options: RunProcessOptions): Promise<SidecarOutcome> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SIDECAR_TIMEOUT_MS
  const started = Date.now()

  let child: ReturnType<typeof spawn>
  try {
    child = spawn(options.command, [...options.args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...options.env },
      // 不经过 shell：路径里的空格/Unicode/引号都是普通字符，不会被二次解析。
      shell: false,
    })
  } catch (error) {
    throw new Bio3dmNativeError(
      'bio-3dm-native-spawn-failed',
      `无法启动${options.label}（${options.command}）：${messageOf(error)}`,
    )
  }

  if (child.stdout === null) {
    child.kill('SIGKILL')
    throw new Bio3dmNativeError(
      'bio-3dm-native-spawn-failed',
      `${options.label}没有可读的 stdout 管道`,
    )
  }

  let stderrTail = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail += chunk.toString('utf8')
    // 只保留尾部：traceback/错误的关键行在最后，也避免无限增长。
    if (stderrTail.length > STDERR_TAIL_CHARS) {
      stderrTail = stderrTail.slice(-STDERR_TAIL_CHARS)
    }
  })

  // 'error' 与 'close' 二选一；用 settled 防止 spawn 失败时两者都触发。
  let exitResolved = false
  const exited = new Promise<{ code: number | null; signal: string | null }>(
    (resolveExit, reject) => {
      child.once('error', (error) => {
        if (exitResolved) return
        exitResolved = true
        reject(error)
      })
      child.once('close', (code, signal) => {
        if (exitResolved) return
        exitResolved = true
        resolveExit({ code, signal })
      })
    },
  )
  // 回调提前抛错时我们不会再 await 这个 Promise；挂一个空 catch 防止
  // unhandledRejection 把进程带崩（真正的错误已经由调用栈抛出）。
  exited.catch(() => {})

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, timeoutMs)

  try {
    for await (const record of readNdjsonRecords(child.stdout)) {
      options.onRecord(record.value)
    }
    const exit = await exited
    const elapsedMs = Date.now() - started
    if (timedOut) {
      throw new Bio3dmNativeError(
        'bio-3dm-native-timeout',
        `${options.label}超过 ${timeoutMs} ms 未完成，已强制结束（文件：${options.filePath}）`,
        { timeoutMs, elapsedMs, stderr: stderrTail },
      )
    }
    if (exit.code !== 0) {
      throw new Bio3dmNativeError(
        'bio-3dm-native-exit',
        `${options.label}退出码 ${String(exit.code)}${
          exit.signal === null ? '' : `（信号 ${exit.signal}）`
        }：${stderrTail.trim() === '' ? '没有 stderr 输出' : stderrTail.trim()}`,
        { exitCode: exit.code, signal: exit.signal, stderr: stderrTail },
      )
    }
    return { elapsedMs, stderrTail }
  } catch (error) {
    if (error instanceof Bio3dmNativeError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw new Bio3dmNativeError('bio-3dm-native-unavailable', options.missingHint)
    }
    throw new Bio3dmNativeError(
      'bio-3dm-native-spawn-failed',
      `${options.label}运行失败：${messageOf(error)}`,
      { stderr: stderrTail },
    )
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }
}

/** `runSidecar` 的入参（Python 后端）。 */
export interface RunSidecarOptions {
  readonly filePath: string
  readonly pythonPath: string
  readonly sidecarPath: string
  readonly timeoutMs?: number
  readonly env?: Readonly<Record<string, string>>
  readonly onRecord: (record: unknown) => void
}

/** 运行 Python sidecar。 */
export async function runSidecar(options: RunSidecarOptions): Promise<SidecarOutcome> {
  return await runProcess({
    command: options.pythonPath,
    args: [options.sidecarPath, options.filePath],
    filePath: options.filePath,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    onRecord: options.onRecord,
    label: 'Python sidecar',
    missingHint: `找不到 Python 解释器：${options.pythonPath}。请设置 BIO_3DM_NATIVE_PYTHON。`,
  })
}

/** `runNative3dmSidecar` 的入参（C++ 后端）。 */
export interface RunNative3dmSidecarOptions {
  readonly binPath: string
  readonly filePath: string
  /**
   * 追加在文件路径后的参数（P362：`--breps --breps-limit N`）。默认空数组，
   * 保持老协议/老二进制行为。
   */
  readonly args?: readonly string[]
  readonly timeoutMs?: number
  readonly env?: Readonly<Record<string, string>>
  readonly onRecord: (record: unknown) => void
}

/** 运行 C++ `3dm-sidecar`：参数只有文件路径，协议走 stdout。 */
export async function runNative3dmSidecar(
  options: RunNative3dmSidecarOptions,
): Promise<SidecarOutcome> {
  return await runProcess({
    command: options.binPath,
    args: [options.filePath, ...(options.args ?? [])],
    filePath: options.filePath,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    onRecord: options.onRecord,
    label: '原生 3dm sidecar',
    missingHint:
      `找不到原生 3dm sidecar 可执行文件：${options.binPath}。` +
      `${NATIVE_3DM_DISCOVERY_HINT} 或者删掉 BIO_3DM_NATIVE_BIN 让客户端回退 Python。`,
  })
}
