/**
 * `geom-sidecar` 的 Node 侧接入（M2-B）——**只从 `bio-geom/node` 导入**。
 *
 * 为什么要单独一个入口：`bio-geom` 的主入口必须零依赖、浏览器可 import；而
 * 三角化求值要 spawn 外部进程、读文件系统、看 PATH，这些只能在 Node 里做。
 * 把 Node 专属代码隔离在 `./node` 子路径，浏览器打包（或误 import 主入口）
 * 不会把 `node:child_process` 带进来。
 *
 * 两件事：
 *  1. **二进制发现**（`resolveGeomSidecarBin`）：`GEOM_SIDECAR_BIN` 显式配置 >
 *     仓库/开发态构建产物（`geom-rs/target/{release,debug}`）> 随包 `bin/` >
 *     当前目录的相对位置 > PATH。显式配置无效时**立即失败**，不回退——避免
 *     部署方以为跑的是自己指定的二进制。
 *  2. **批量三角化**（`runGeomTessellate`）：把中性 Brep 转成 3dm-sidecar
 *     记录行，喂给 `geom-sidecar --tessellate`，按行解析 `bio-geom-mesh`。
 *     批内有坏 Brep 时递归二分（`sidecar` 只输出成功的行，不标 id），把失败
 *     精确落到单个 Brep；可读错误随结果返回，不是整批 500。
 *
 * 与 `bio-3dm-native` 的边界：那边管 3dm 文件读写（C++/Python sidecar），这边
 * 只管中性 Brep → 显示网格；两边都按"sidecar 缺失 = 能力不可用，不伪造"处理。
 */

import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { brepToThreeDmRecord } from './three-dm.ts'
import { parseMeshLine } from './tessellate.ts'
import type {
  BioGeomMesh,
  BioGeomTessellateParams,
  TessellateBrepResult,
  TessellateError,
} from './tessellate.ts'
import type { BioGeomBrep } from './types.ts'

/** 显式指定 geom-sidecar 的环境变量（与 `BIO_3DM_NATIVE_BIN` 同一命名口径）。 */
export const GEOM_SIDECAR_BIN_ENV = 'GEOM_SIDECAR_BIN'

/** 二进制名（Windows 带 .exe）。 */
export const GEOM_SIDECAR_BINARY_NAME =
  process.platform === 'win32' ? 'geom-sidecar.exe' : 'geom-sidecar'

/** 随包/部署方放置二进制的目录（相对包根）。 */
const PACKAGE_BIN_DIR = 'bin'

/** 安装/构建提示（503 的 `install` 数组，按可操作性排序）。 */
export const GEOM_SIDECAR_INSTALL_STEPS = [
  'cd geom-rs && cargo build --release -p geom-sidecar（构建到 geom-rs/target/release/geom-sidecar）',
  '或把 GEOM_SIDECAR_BIN 指向已构建的 geom-sidecar',
  '部署包可把二进制放到 @building-in-one/bio-geom/bin/geom-sidecar',
] as const

/** 错误码（客户端按 code 分流：503 能力缺失 / 504 超时 / 502 其它）。 */
export const GEOM_SIDECAR_ERROR_CODES = [
  'geo-geom-sidecar-unavailable',
  'geo-geom-sidecar-spawn-failed',
  'geo-geom-sidecar-timeout',
  'geo-geom-sidecar-protocol',
  'geo-geom-tessellate-too-large',
] as const

/** `GeomSidecarError` 的 code 联合。 */
export type GeomSidecarErrorCode = (typeof GEOM_SIDECAR_ERROR_CODES)[number]

/** sidecar 进程级失败（不可用/超时/协议）；单个 Brep 的几何失败走返回值。 */
export class GeomSidecarError extends Error {
  readonly code: GeomSidecarErrorCode
  readonly details?: readonly string[]

  constructor(code: GeomSidecarErrorCode, message: string, details?: readonly string[]) {
    super(message)
    this.name = 'GeomSidecarError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

/* ─────────────────────────── 二进制发现 ─────────────────────────── */

/** 一个候选路径及来源（错误信息里要能说清"试过哪里"）。 */
export interface GeomSidecarCandidate {
  readonly path: string
  readonly source: 'env' | 'repo-build' | 'package-bin' | 'cwd' | 'path'
}

/** `geomSidecarCandidates` 的输入（全部可注入，方便纯单测）。 */
export interface GeomSidecarCandidateSpec {
  readonly envValue?: string | undefined
  readonly repoRoot?: string
  readonly packageRoot?: string
  readonly cwd?: string
  readonly pathEnv?: string | undefined
  readonly binaryName?: string
}

/** `resolveGeomSidecarBin` 的探测结果；失败是值，不抛异常。 */
export interface GeomSidecarResolution {
  readonly ok: boolean
  readonly binPath?: string
  readonly source?: GeomSidecarCandidate['source']
  readonly attempts: readonly (GeomSidecarCandidate & {
    readonly problem: 'missing' | 'not-executable'
  })[]
  readonly reason?: string
}

function defaultPackageRoot(): string {
  // dist/sidecar.js 与 src/sidecar.ts 都在包根下一层，`..` 都回到包根。
  return resolve(dirname(fileURLToPath(import.meta.url)), '..')
}

function defaultRepoRoot(packageRoot: string): string {
  return resolve(packageRoot, '..', '..')
}

function dedupeCandidates(
  candidates: readonly GeomSidecarCandidate[],
): GeomSidecarCandidate[] {
  const seen = new Set<string>()
  const unique: GeomSidecarCandidate[] = []
  for (const candidate of candidates) {
    const key = resolve(candidate.path)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push({ ...candidate, path: key })
  }
  return unique
}

/**
 * 候选顺序（纯函数）：
 *  1. env（显式配置，单独判失败语义）；
 *  2. 仓库构建产物（release 优先，debug 兜底）；
 *  3. 随包 `bin/`（部署形态）；
 *  4. 当前目录及上一级的 `geom-rs/target`（从 `examples/bio-demo-web` 起服务）；
 *  5. PATH。
 */
export function geomSidecarCandidates(spec: GeomSidecarCandidateSpec = {}): GeomSidecarCandidate[] {
  const packageRoot = spec.packageRoot ?? defaultPackageRoot()
  const repoRoot = spec.repoRoot ?? defaultRepoRoot(packageRoot)
  const binaryName = spec.binaryName ?? GEOM_SIDECAR_BINARY_NAME
  const candidates: GeomSidecarCandidate[] = []
  const envValue = spec.envValue?.trim() ?? ''
  if (envValue !== '') candidates.push({ path: envValue, source: 'env' })
  candidates.push(
    { path: join(repoRoot, 'geom-rs', 'target', 'release', binaryName), source: 'repo-build' },
    { path: join(repoRoot, 'geom-rs', 'target', 'debug', binaryName), source: 'repo-build' },
    // 开发态常见布局：geom-rs 与 bio 是**兄弟目录**（不是 bio/geom-rs）。
    {
      path: join(dirname(repoRoot), 'geom-rs', 'target', 'release', binaryName),
      source: 'repo-build',
    },
    {
      path: join(dirname(repoRoot), 'geom-rs', 'target', 'debug', binaryName),
      source: 'repo-build',
    },
    { path: join(packageRoot, PACKAGE_BIN_DIR, binaryName), source: 'package-bin' },
  )
  const cwd = spec.cwd ?? process.cwd()
  candidates.push(
    { path: join(cwd, 'geom-rs', 'target', 'release', binaryName), source: 'cwd' },
    { path: join(cwd, '..', 'geom-rs', 'target', 'release', binaryName), source: 'cwd' },
    { path: join(cwd, '..', '..', 'geom-rs', 'target', 'release', binaryName), source: 'cwd' },
    { path: join(cwd, '..', '..', '..', 'geom-rs', 'target', 'release', binaryName), source: 'cwd' },
    { path: join(cwd, 'target', 'release', binaryName), source: 'cwd' },
  )
  const pathEnv = spec.pathEnv ?? process.env['PATH'] ?? ''
  for (const directory of pathEnv.split(delimiter)) {
    if (directory.trim() === '') continue
    candidates.push({ path: join(directory, binaryName), source: 'path' })
  }
  return dedupeCandidates(candidates)
}

/** 失败文案：候选/尝试/修复方式都写清楚（用户能照着做）。 */
export function formatGeomSidecarFailure(input: {
  readonly attempts: readonly (GeomSidecarCandidate & {
    readonly problem: 'missing' | 'not-executable'
  })[]
  readonly envValue: string
}): string {
  const lines = ['找不到可用的 geom-sidecar（中性 Brep 三角化）。']
  if (input.envValue !== '') {
    lines.push(`  ${GEOM_SIDECAR_BIN_ENV}=${input.envValue} 无效（文件不存在或不可执行）。`)
  }
  if (input.attempts.length > 0) {
    lines.push('  尝试过的路径：')
    for (const attempt of input.attempts) {
      lines.push(
        `    - ${attempt.path}（${attempt.source}，${attempt.problem === 'missing' ? '不存在' : '不可执行'}）`,
      )
    }
  }
  lines.push('  修复方式：')
  for (const step of GEOM_SIDECAR_INSTALL_STEPS) lines.push(`    - ${step}`)
  return lines.join('\n')
}

/**
 * 纯函数发现：按候选顺序探测。
 *
 * env 是**显式配置**：文件不存在/不可执行立即失败，不继续找构建产物或 PATH。
 * 其它来源逐个尝试；存在但不可执行时记一条尝试并继续。
 */
export function planGeomSidecarResolution(
  spec: GeomSidecarCandidateSpec & {
    readonly exists: (path: string) => boolean
    readonly isExecutable: (path: string) => boolean
  },
): GeomSidecarResolution {
  const envRaw = spec.envValue !== undefined ? spec.envValue : process.env[GEOM_SIDECAR_BIN_ENV]
  const envValue = envRaw?.trim() ?? ''
  const candidates = geomSidecarCandidates({ ...spec, envValue })
  const attempts: (GeomSidecarCandidate & {
    readonly problem: 'missing' | 'not-executable'
  })[] = []

  const envCandidate = candidates.find((candidate) => candidate.source === 'env')
  if (envCandidate !== undefined) {
    if (!spec.exists(envCandidate.path)) {
      attempts.push({ ...envCandidate, problem: 'missing' })
      return { ok: false, attempts, reason: formatGeomSidecarFailure({ attempts, envValue }) }
    }
    if (!spec.isExecutable(envCandidate.path)) {
      attempts.push({ ...envCandidate, problem: 'not-executable' })
      return { ok: false, attempts, reason: formatGeomSidecarFailure({ attempts, envValue }) }
    }
    return { ok: true, binPath: envCandidate.path, source: 'env', attempts: [] }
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
  return { ok: false, attempts, reason: formatGeomSidecarFailure({ attempts, envValue }) }
}

function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function fileIsExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** 真实探测（读 env + 构建产物 + PATH）；失败返回 `{ok:false}`，不抛异常。 */
export function resolveGeomSidecarBin(
  spec: GeomSidecarCandidateSpec = {},
): GeomSidecarResolution {
  return planGeomSidecarResolution({ ...spec, exists: fileExists, isExecutable: fileIsExecutable })
}

/* ─────────────────────────── sidecar 运行 ─────────────────────────── */

/** 一次 sidecar 进程的统计（`--stats` stderr JSON 的聚合）。 */
export interface GeomSidecarStats {
  readonly spawns: number
  readonly breps: number
  readonly triangles: number
  readonly meshVertices: number
  readonly tessellationMs: number
  readonly elapsedMs: number
  readonly peakMemoryMb?: number
}

/** 运行选项。 */
export interface RunGeomTessellateOptions extends BioGeomTessellateParams {
  /** 显式二进制路径；省略时自动发现。 */
  readonly binPath?: string
  /** 单次进程超时（毫秒）；缺省 120000。 */
  readonly timeoutMs?: number
  /** stdout 上限（字节）；单次进程超限按错误处理（批内会二分重试）。 */
  readonly maxOutputBytes?: number
  /** 调用方取消（超时/断开）。 */
  readonly signal?: AbortSignal
}

/** 批量三角化结果：与输入等长，逐 Brep 成功/失败。 */
export interface GeomTessellateRunResult {
  readonly results: readonly TessellateBrepResult[]
  readonly stats: GeomSidecarStats
  readonly binPath: string
  readonly source: GeomSidecarCandidate['source'] | 'explicit'
}

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024 * 1024

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface SpawnTessellateResult {
  readonly meshes: BioGeomMesh[]
  readonly stderr: string
  readonly stats?:
    | {
        readonly breps?: number
        readonly triangles?: number
        readonly meshVertices?: number
        readonly tessellationMs?: number
        readonly elapsedMs?: number
        readonly peakMemoryMb?: number
      }
    | undefined
}

/**
 * 启动一次 sidecar 进程并读回网格行。
 *
 * 输入是**3dm-sidecar 记录行**（`kind:"brep"`），不是 `bio-geom` 文档包装：
 * `geom-sidecar` 的输入契约与 3dm sidecar 的 NDJSON 相同，转换由
 * `brepToThreeDmRecord` 完成。
 */
function spawnTessellate(
  binPath: string,
  lines: readonly string[],
  options: RunGeomTessellateOptions,
): Promise<SpawnTessellateResult> {
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS
  const maxOutputBytes =
    typeof options.maxOutputBytes === 'number' &&
    Number.isFinite(options.maxOutputBytes) &&
    options.maxOutputBytes > 0
      ? options.maxOutputBytes
      : DEFAULT_MAX_OUTPUT_BYTES
  const args = ['--tessellate', '--stats']
  if (typeof options.deflection === 'number') args.push('--deflection', String(options.deflection))
  if (typeof options.angle === 'number') args.push('--angle', String(options.angle))
  if (typeof options.maxTriangles === 'number') {
    args.push('--max-triangles', String(options.maxTriangles))
  }
  if (typeof options.weldTolerance === 'number') {
    args.push('--weld-tolerance', String(options.weldTolerance))
  }

  return new Promise<SpawnTessellateResult>((resolvePromise, rejectPromise) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(binPath, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      rejectPromise(
        new GeomSidecarError(
          'geo-geom-sidecar-spawn-failed',
          `无法启动 geom-sidecar（${binPath}）：${messageOf(error)}`,
        ),
      )
      return
    }

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let settled = false
    let timedOut = false
    let aborted = false
    let tooLarge = false

    const finish = (error?: GeomSidecarError): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (error !== undefined) {
        rejectPromise(error)
        return
      }
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')
      const stderr = Buffer.concat(stderrChunks).toString('utf8')
      const meshes: BioGeomMesh[] = []
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        let value: unknown
        try {
          value = JSON.parse(trimmed)
        } catch {
          // 单行坏 JSON：按协议错误处理（整个进程的输出不可信）。
          rejectPromise(
            new GeomSidecarError(
              'geo-geom-sidecar-protocol',
              `geom-sidecar 输出不是合法 JSON：${trimmed.slice(0, 200)}`,
            ),
          )
          return
        }
        const mesh = parseMeshLine(value)
        if (mesh === undefined) {
          rejectPromise(
            new GeomSidecarError(
              'geo-geom-sidecar-protocol',
              'geom-sidecar 输出不是合法的 bio-geom-mesh 行',
            ),
          )
          return
        }
        meshes.push(mesh)
      }
      resolvePromise({ meshes, stderr, stats: parseStats(stderr) })
    }

    const kill = (): void => {
      try {
        child.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
    }

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return
            timedOut = true
            kill()
          }, timeoutMs)
        : undefined

    const onAbort = (): void => {
      if (settled) return
      aborted = true
      kill()
    }
    if (options.signal?.aborted === true) {
      onAbort()
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true })
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > maxOutputBytes) {
        tooLarge = true
        kill()
        return
      }
      stdoutChunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
      // stderr 只用于错误文案/统计，最多留 1 MiB，避免坏文件把内存吃满。
      if (stderrBytes <= 1024 * 1024) stderrChunks.push(chunk)
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(
          new GeomSidecarError(
            'geo-geom-sidecar-unavailable',
            `找不到 geom-sidecar：${binPath}（${GEOM_SIDECAR_BIN_ENV} 或构建产物）`,
          ),
        )
        return
      }
      finish(
        new GeomSidecarError(
          'geo-geom-sidecar-spawn-failed',
          `geom-sidecar 启动失败（${binPath}）：${error.message}`,
        ),
      )
    })
    child.on('close', (code: number | null) => {
      if (settled) return
      if (timedOut) {
        finish(new GeomSidecarError('geo-geom-sidecar-timeout', `geom-sidecar 超时（>${timeoutMs} ms）`))
        return
      }
      if (aborted) {
        finish(new GeomSidecarError('geo-geom-sidecar-spawn-failed', 'geom-sidecar 请求已取消'))
        return
      }
      if (tooLarge) {
        finish(
          new GeomSidecarError(
            'geo-geom-tessellate-too-large',
            `geom-sidecar 输出超过上限 ${(maxOutputBytes / 1024 / 1024).toFixed(0)} MB；请降低 maxTriangles 或拆批`,
          ),
        )
        return
      }
      // 退出码 2 = 参数/IO 错误（服务端配置问题，不按“某个 Brep 坏了”处理）。
      if (code === 2) {
        finish(
          new GeomSidecarError(
            'geo-geom-sidecar-spawn-failed',
            `geom-sidecar 参数/IO 错误（退出码 2）：${Buffer.concat(stderrChunks).toString('utf8').trim()}`,
          ),
        )
        return
      }
      finish()
    })

    try {
      child.stdin?.on('error', () => {
        // sidecar 先退出时写 stdin 会 EPIPE；最终以 close 为准。
      })
      child.stdin?.end(`${lines.join('\n')}\n`)
    } catch (error) {
      kill()
      finish(
        new GeomSidecarError(
          'geo-geom-sidecar-spawn-failed',
          `写入 geom-sidecar 输入失败：${messageOf(error)}`,
        ),
      )
    }
  })
}

function parseStats(stderr: string): SpawnTessellateResult['stats'] {
  const lines = stderr.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? ''
    if (!line.startsWith('{')) continue
    try {
      const value: unknown = JSON.parse(line)
      if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
      return value as SpawnTessellateResult['stats']
    } catch {
      // 继续往前找。
    }
  }
  return undefined
}

/** 从 stderr 提取“这一行/Brep 为什么失败”（sidecar 的固定前缀 `第 N 行`）。 */
function failureDetail(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  const details = lines.filter(
    (line) =>
      !line.startsWith('{') &&
      (line.includes('几何校验失败') ||
        line.includes('三角化失败') ||
        line.includes('三角化警告') ||
        line.includes('JSON 解析失败') ||
        line.startsWith('- ')),
  )
  if (details.length > 0) return details.slice(0, 8).join('；')
  // `--stats` 的 JSON 行不是错误原因；只把真正的文本行（去掉 JSON）当尾部。
  const tail = lines.filter((line) => !line.startsWith('{')).slice(-3).join('；')
  return tail === '' ? 'geom-sidecar 未返回网格' : tail
}

/**
 * 批量三角化中性 Brep（**不修改输入、不写文档**）。
 *
 * 流程：
 *  1. 每个 Brep 经 `brepToThreeDmRecord` 转成 sidecar 输入行；转换失败的条目
 *     直接得到 `geo-geom-invalid-brep`，不进入进程。
 *  2. 一次进程处理整批；sidecar 只输出**成功**的行，所以输出条数少于输入时
 *     二分（递归到单条）定位失败的 Brep。成功路径永远只有一次 spawn。
 *  3. 单条仍然失败时，把 stderr 里的原因折成该条的可读错误；视口保留 bbox。
 *
 * 进程级不可用/启动失败抛 {@link GeomSidecarError}（路由映射 503/502），
 * 单个 Brep 的几何失败只进返回值。
 */
export async function runGeomTessellate(
  breps: readonly BioGeomBrep[],
  options: RunGeomTessellateOptions = {},
): Promise<GeomTessellateRunResult> {
  let binPath: string
  let source: GeomSidecarCandidate['source'] | 'explicit'
  if (typeof options.binPath === 'string' && options.binPath.trim() !== '') {
    binPath = resolve(options.binPath)
    source = 'explicit'
  } else {
    const resolution = resolveGeomSidecarBin()
    if (resolution.binPath === undefined) {
      throw new GeomSidecarError(
        'geo-geom-sidecar-unavailable',
        resolution.reason ?? '找不到可用的 geom-sidecar',
      )
    }
    binPath = resolution.binPath
    source = resolution.source ?? 'repo-build'
  }

  const results: TessellateBrepResult[] = new Array(breps.length)
  const lines: string[] = []
  const spawnIndexes: number[] = []
  for (let index = 0; index < breps.length; index += 1) {
    const brep = breps[index]
    if (brep === undefined) {
      results[index] = {
        ok: false,
        error: { code: 'geo-geom-invalid-brep', message: '缺少 Brep' },
      }
      continue
    }
    const converted = brepToThreeDmRecord(brep)
    if (converted.ok !== true) {
      const issue = converted.issues[0]
      results[index] = {
        ok: false,
        error: {
          code: 'geo-geom-invalid-brep',
          message:
            issue === undefined
              ? 'Brep 无法转成 3dm sidecar 记录'
              : `${issue.message}（${issue.path}）`,
          ...(issue === undefined ? {} : { field: issue.path }),
        },
      }
      continue
    }
    try {
      lines[spawnIndexes.length] = JSON.stringify(converted.value)
      spawnIndexes.push(index)
    } catch (error) {
      results[index] = {
        ok: false,
        error: {
          code: 'geo-geom-invalid-brep',
          message: `Brep 无法序列化：${messageOf(error)}`,
        },
      }
    }
  }

  const aggregate = {
    spawns: 0,
    breps: 0,
    triangles: 0,
    meshVertices: 0,
    tessellationMs: 0,
    elapsedMs: 0,
    peakMemoryMb: 0,
  }

  const recordStats = (inputCount: number, stats: SpawnTessellateResult['stats']): void => {
    aggregate.spawns += 1
    aggregate.breps += stats?.breps ?? inputCount
    aggregate.triangles += stats?.triangles ?? 0
    aggregate.meshVertices += stats?.meshVertices ?? 0
    aggregate.tessellationMs += stats?.tessellationMs ?? 0
    aggregate.elapsedMs += stats?.elapsedMs ?? 0
    aggregate.peakMemoryMb = Math.max(aggregate.peakMemoryMb, stats?.peakMemoryMb ?? 0)
  }

  const failureFor = (stderr: string, detail?: string): TessellateError => ({
    code: 'geo-geom-tessellate-failed',
    message: detail ?? `三角化失败：${failureDetail(stderr)}`,
  })

  /** 递归处理一段 sidecar 输入行（`from`/`to` 是 `lines` 下标）。 */
  const tessellateRange = async (from: number, to: number, depth: number): Promise<void> => {
    const count = to - from
    if (count <= 0) return
    const slice = lines.slice(from, to)
    try {
      const spawned = await spawnTessellate(binPath, slice, options)
      recordStats(count, spawned.stats)
      if (spawned.meshes.length === count) {
        for (let offset = 0; offset < count; offset += 1) {
          const resultIndex = spawnIndexes[from + offset]
          if (resultIndex === undefined) continue
          const mesh = spawned.meshes[offset]
          results[resultIndex] =
            mesh === undefined
              ? { ok: false, error: failureFor(spawned.stderr) }
              : { ok: true, mesh }
        }
        return
      }
      if (count === 1) {
        const resultIndex = spawnIndexes[from]
        if (resultIndex !== undefined) {
          results[resultIndex] = { ok: false, error: failureFor(spawned.stderr) }
        }
        return
      }
      // 批内有失败行：二分定位。depth 只用于错误文案/防御性上限。
      const middle = from + Math.floor(count / 2)
      await tessellateRange(from, middle, depth + 1)
      await tessellateRange(middle, to, depth + 1)
    } catch (error) {
      if (!(error instanceof GeomSidecarError)) throw error
      if (error.code === 'geo-geom-sidecar-unavailable' || error.code === 'geo-geom-sidecar-spawn-failed') {
        throw error
      }
      if (count > 1 && (error.code === 'geo-geom-sidecar-timeout' || error.code === 'geo-geom-tessellate-too-large')) {
        // 整批超时/超输出：拆小后重试（单条仍失败则落到该条的错误）。
        const middle = from + Math.floor(count / 2)
        await tessellateRange(from, middle, depth + 1)
        await tessellateRange(middle, to, depth + 1)
        return
      }
      const errorCode =
        error.code === 'geo-geom-sidecar-timeout'
          ? 'geo-geom-tessellate-timeout'
          : error.code === 'geo-geom-tessellate-too-large'
            ? 'geo-geom-tessellate-too-large'
            : 'geo-geom-sidecar-protocol'
      for (let offset = 0; offset < count; offset += 1) {
        const resultIndex = spawnIndexes[from + offset]
        if (resultIndex === undefined) continue
        results[resultIndex] = {
          ok: false,
          error: { code: errorCode, message: error.message },
        }
      }
    }
  }

  await tessellateRange(0, lines.length, 0)

  return {
    results,
    binPath,
    source,
    stats: {
      spawns: aggregate.spawns,
      breps: aggregate.breps,
      triangles: aggregate.triangles,
      meshVertices: aggregate.meshVertices,
      tessellationMs: aggregate.tessellationMs,
      elapsedMs: aggregate.elapsedMs,
      ...(aggregate.peakMemoryMb > 0 ? { peakMemoryMb: aggregate.peakMemoryMb } : {}),
    },
  }
}
