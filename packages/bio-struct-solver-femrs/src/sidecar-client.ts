/**
 * `femrs --sidecar` 原生多线程 NDJSON 侧车客户端。
 *
 * 对应 `fem-rs/crates/fem-cli/src/sidecar.rs` 协议（PROTOCOL_VERSION = 1）：
 * - 启动子进程 `femrs --sidecar`，首行读取 `ready` 握手（`protocolVersion` / `kernelVersion` / `threads`）；
 * - 后续复用常驻子进程收发 NDJSON 请求：`ping` / `solve` / `batch_solve`（原生多线程并行）/ `bench` / `shutdown`；
 * - 进程意外退出或崩溃时拒绝当前在途请求并清空句柄，下一次调用自动懒重启。
 */

import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

/** 环境变量名：指向原生 `femrs` 可执行文件。 */
export const FEMRS_SIDECAR_BIN_ENV = 'FEMRS_SIDECAR_BIN'

/** 平台目标（`<platform>-<arch>`）对应的原生 npm 包名（ADR-0080）。 */
export const FEMRS_NATIVE_PACKAGE_BY_TARGET: Readonly<Record<string, string>> = Object.freeze({
  'linux-x64': '@building-in-one/fem-native-linux-x64',
  'win32-x64': '@building-in-one/fem-native-win32-x64',
  'darwin-arm64': '@building-in-one/fem-native-darwin-arm64',
})

/** 返回当前平台对应的原生 `femrs` npm 包名；不支持的目标（如 darwin-x64）返回 null。 */
export function femrsNativePackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  return FEMRS_NATIVE_PACKAGE_BY_TARGET[`${platform}-${arch}`] ?? null
}

export interface FemrsSidecarHandshake {
  readonly protocolVersion: number
  readonly kernelVersion: string
  readonly threads: number
}

export interface FemrsSidecarNodeSpec {
  readonly id: number
  readonly coords: readonly number[]
}

export interface FemrsSidecarElementSpec {
  readonly kind: string
  readonly id: number
  readonly nodes: readonly number[]
  readonly [key: string]: unknown
}

export interface FemrsSidecarRestraintSpec {
  readonly node: number
  readonly dofs: readonly number[]
}

export interface FemrsSidecarLoadSpec {
  readonly node: number
  readonly dof: number
  readonly value: number
}

export interface FemrsSidecarModelSpec {
  readonly ndf: number
  readonly nodes: readonly FemrsSidecarNodeSpec[]
  readonly elements?: readonly FemrsSidecarElementSpec[]
  readonly restraints?: readonly FemrsSidecarRestraintSpec[]
  readonly springs?: readonly Record<string, unknown>[]
  readonly masses?: readonly Record<string, unknown>[]
}

export interface FemrsSidecarSolveOptions {
  readonly solver?: 'direct' | 'ldlt' | 'amg-pcg'
  readonly numModes?: number
  readonly maxIter?: number
  readonly tol?: number
}

export interface FemrsSidecarSolveRequest {
  readonly id?: string
  readonly analysis?: 'linear' | 'modal' | 'buckling' | 'pdelta'
  readonly model: FemrsSidecarModelSpec
  readonly loads?: readonly FemrsSidecarLoadSpec[]
  readonly options?: FemrsSidecarSolveOptions
}

export interface FemrsSidecarBatchRequest {
  readonly maxThreads?: number
  readonly jobs: readonly FemrsSidecarSolveRequest[]
}

export interface FemrsSidecarBenchRequest {
  readonly kind: string
  readonly n: number
  readonly ldlt?: boolean
  readonly iterative?: boolean
}

export interface FemrsSidecarResponse {
  readonly type: string
  readonly id?: string
  readonly ok?: boolean
  readonly error?: string
  readonly [key: string]: unknown
}

export interface FemrsSidecarClientOptions {
  readonly binaryPath: string
  /** 传给可执行文件的启动参数；默认 `['--sidecar']`（单测可覆盖为 `['-e', script]`）。 */
  readonly args?: readonly string[]
  /** 握手超时毫秒数（默认 5000）。 */
  readonly handshakeTimeoutMs?: number
  /** 单次请求超时毫秒数（默认 120000）。 */
  readonly requestTimeoutMs?: number
}

export interface FemrsSidecarStatus {
  readonly available: boolean
  readonly source: 'config' | 'env' | 'cache' | 'npm' | 'missing'
  readonly binaryPath: string | null
  readonly running: boolean
  readonly handshake: FemrsSidecarHandshake | null
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    accessSync(filePath, platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** 计算平台默认的 `femrs` 原生侧车二进制缓存路径。 */
export function resolveDefaultFemrsSidecarPath(options: {
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  readonly env?: Readonly<Record<string, string | undefined>>
} = {}): string {
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? homedir()
  const env = options.env ?? process.env
  const binName = platform === 'win32' ? 'femrs.exe' : 'femrs'
  if (platform === 'win32') {
    const appData = env['APPDATA']?.trim()
    const base = appData && appData.length > 0 ? appData : join(home, 'AppData', 'Roaming')
    return join(base, 'BiO', 'runtime', 'femrs', binName)
  }
  return join(home, '.bio', 'runtime', 'femrs', binName)
}

/** 从已安装的 `@building-in-one/fem-native-<platform>-<arch>` npm 平台包解析原生二进制路径。 */
export function resolveNpmFemrsSidecarBinary(options: {
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly searchDirs?: readonly string[]
  readonly fromUrl?: string
} = {}): string | null {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const pkgName = femrsNativePackageName(platform, arch)
  if (pkgName === null) return null

  const binName = platform === 'win32' ? 'femrs.exe' : 'femrs'
  const tryResolveFrom = (req: NodeRequire): string | null => {
    try {
      const pkgJsonPath = req.resolve(`${pkgName}/package.json`)
      const binPath = join(dirname(pkgJsonPath), 'bin', binName)
      if (isExecutableFile(binPath, platform)) return binPath
    } catch {
      // 该解析根未安装对应平台包，继续尝试其他候选目录。
    }
    try {
      const mod = req(pkgName) as { readonly binaryPath?: unknown }
      if (typeof mod?.binaryPath === 'string' && isExecutableFile(mod.binaryPath, platform)) {
        return mod.binaryPath
      }
    } catch {
      // 同上。
    }
    return null
  }

  for (const dir of options.searchDirs ?? []) {
    const trimmed = dir.trim()
    if (!trimmed) continue
    const absDir = resolve(trimmed)
    const directBin = join(absDir, 'node_modules', ...pkgName.split('/'), 'bin', binName)
    if (isExecutableFile(directBin, platform)) return directBin
    const fromDir = tryResolveFrom(createRequire(join(absDir, 'package.json')))
    if (fromDir !== null) return fromDir
  }

  const fromDefault = tryResolveFrom(createRequire(options.fromUrl ?? import.meta.url))
  if (fromDefault !== null) return fromDefault
  return null
}

/** 按优先级探测可用的原生 `femrs` 可执行文件（配置 → `FEMRS_SIDECAR_BIN` → 默认缓存 → npm 平台包）。 */
export function resolveFemrsSidecarBinary(options: {
  readonly configBinaryPath?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly homeDir?: string
  readonly searchDirs?: readonly string[]
  readonly fromUrl?: string
} = {}): { readonly source: 'config' | 'env' | 'cache' | 'npm' | 'missing'; readonly binaryPath: string | null } {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const candidates: { source: 'config' | 'env' | 'cache'; path: string }[] = []
  const cfg = options.configBinaryPath?.trim()
  if (cfg) candidates.push({ source: 'config', path: resolve(cfg) })
  const envBin = env[FEMRS_SIDECAR_BIN_ENV]?.trim()
  if (envBin) candidates.push({ source: 'env', path: resolve(envBin) })
  candidates.push({
    source: 'cache',
    path: resolveDefaultFemrsSidecarPath({
      platform,
      ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
      env,
    }),
  })
  for (const item of candidates) {
    if (isExecutableFile(item.path, platform)) {
      return { source: item.source, binaryPath: item.path }
    }
  }
  const npmBin = resolveNpmFemrsSidecarBinary({
    platform,
    ...(options.arch === undefined ? {} : { arch: options.arch }),
    ...(options.searchDirs === undefined ? {} : { searchDirs: options.searchDirs }),
    ...(options.fromUrl === undefined ? {} : { fromUrl: options.fromUrl }),
  })
  if (npmBin !== null) {
    return { source: 'npm', binaryPath: npmBin }
  }
  return { source: 'missing', binaryPath: null }
}

interface PendingCall {
  readonly id: string
  readonly resolve: (value: FemrsSidecarResponse) => void
  readonly reject: (reason: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export class FemrsSidecarClient {
  private readonly binaryPath: string
  private readonly args: readonly string[]
  private readonly handshakeTimeoutMs: number
  private readonly requestTimeoutMs: number

  private child: ChildProcessWithoutNullStreams | null = null
  private handshake: FemrsSidecarHandshake | null = null
  private startPromise: Promise<FemrsSidecarHandshake> | null = null
  private buffer = ''
  private stderrTail = ''
  private nextId = 1
  private readonly pending = new Map<string, PendingCall>()
  private disposed = false

  constructor(options: FemrsSidecarClientOptions) {
    this.binaryPath = options.binaryPath
    this.args = options.args ?? ['--sidecar']
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5_000
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000
  }

  get isRunning(): boolean {
    return this.child !== null && !this.child.killed
  }

  get lastHandshake(): FemrsSidecarHandshake | null {
    return this.handshake
  }

  /** 启动侧车进程并完成 `ready` 握手（幂等，并发共享同一启动 Promise）。 */
  async ensureStarted(): Promise<FemrsSidecarHandshake> {
    if (this.disposed) {
      throw new Error('FemrsSidecarClient 已关闭。')
    }
    if (this.handshake !== null && this.isRunning) {
      return this.handshake
    }
    if (this.startPromise !== null) {
      return this.startPromise
    }

    this.startPromise = new Promise<FemrsSidecarHandshake>((resolveReady, rejectReady) => {
      let settled = false
      const child = spawn(this.binaryPath, [...this.args], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      this.child = child
      this.buffer = ''
      this.stderrTail = ''

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        this.cleanupChild(child, new Error(`femrs sidecar 握手超时（${this.handshakeTimeoutMs} ms）`))
        rejectReady(new Error(`femrs sidecar 握手超时（${this.handshakeTimeoutMs} ms）`))
      }, this.handshakeTimeoutMs)

      child.stderr.on('data', (chunk: Buffer) => {
        this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-2048)
      })

      child.on('error', (err) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          this.cleanupChild(child, err)
          rejectReady(err)
          return
        }
        this.cleanupChild(child, err)
      })

      child.on('exit', (code, signal) => {
        const msg = `femrs sidecar 意外退出（code=${String(code)}, signal=${String(signal)}）${
          this.stderrTail.trim() ? `: ${this.stderrTail.trim()}` : ''
        }`
        const err = new Error(msg)
        if (!settled) {
          settled = true
          clearTimeout(timer)
          this.cleanupChild(child, err)
          rejectReady(err)
          return
        }
        this.cleanupChild(child, err)
      })

      child.stdout.on('data', (chunk: Buffer) => {
        this.buffer += chunk.toString('utf8')
        let nl = this.buffer.indexOf('\n')
        while (nl !== -1) {
          const line = this.buffer.slice(0, nl).trim()
          this.buffer = this.buffer.slice(nl + 1)
          if (line !== '') {
            let parsed: FemrsSidecarResponse
            try {
              parsed = JSON.parse(line) as FemrsSidecarResponse
            } catch {
              nl = this.buffer.indexOf('\n')
              continue
            }

            if (!settled && parsed.type === 'ready') {
              settled = true
              clearTimeout(timer)
              const info: FemrsSidecarHandshake = {
                protocolVersion: Number(parsed['protocolVersion'] ?? 1),
                kernelVersion: String(parsed['kernelVersion'] ?? 'unknown'),
                threads: Number(parsed['threads'] ?? 1),
              }
              this.handshake = info
              resolveReady(info)
            } else if (typeof parsed.id === 'string' && this.pending.has(parsed.id)) {
              const call = this.pending.get(parsed.id)!
              this.pending.delete(parsed.id)
              clearTimeout(call.timer)
              call.resolve(parsed)
            } else if (parsed.type === 'error' && this.pending.size > 0) {
              // 例如请求 JSON 解析失败时，服务端返回无 id 的 error 帧：快速失败最早在途请求，避免挂到超时。
              const firstKey = this.pending.keys().next().value
              if (firstKey !== undefined) {
                const call = this.pending.get(firstKey)!
                this.pending.delete(firstKey)
                clearTimeout(call.timer)
                call.resolve(parsed)
              }
            }
          }
          nl = this.buffer.indexOf('\n')
        }
      })
    })

    try {
      return await this.startPromise
    } finally {
      this.startPromise = null
    }
  }

  /** 发送 `ping` 心跳检测。 */
  async ping(): Promise<boolean> {
    const res = await this.send({ type: 'ping' })
    return res.type === 'pong'
  }

  /** 单模型原生求解（`linear` / `modal` / `buckling` / `pdelta`）。 */
  async solve(request: FemrsSidecarSolveRequest): Promise<FemrsSidecarResponse> {
    const res = await this.send({
      type: 'solve',
      analysis: request.analysis ?? 'linear',
      model: request.model,
      loads: request.loads ?? [],
      options: request.options ?? {},
    })
    if (res.type === 'error') {
      throw new Error(typeof res['message'] === 'string' ? res['message'] : String(res.error ?? 'femrs sidecar solve error'))
    }
    return res
  }

  /** 原生多线程并行批量求解（严格保持输入顺序）。 */
  async batchSolve(request: FemrsSidecarBatchRequest): Promise<FemrsSidecarResponse> {
    const res = await this.send({
      type: 'batch_solve',
      ...(request.maxThreads === undefined ? {} : { max_threads: request.maxThreads }),
      jobs: request.jobs.map((job) => ({
        ...(job.id === undefined ? {} : { id: job.id }),
        analysis: job.analysis ?? 'linear',
        model: job.model,
        loads: job.loads ?? [],
        options: job.options ?? {},
      })),
    })
    if (res.type === 'error') {
      throw new Error(typeof res['message'] === 'string' ? res['message'] : String(res.error ?? 'femrs sidecar batch_solve error'))
    }
    return res
  }

  /** 运行原生性能基准测试。 */
  async bench(request: FemrsSidecarBenchRequest): Promise<FemrsSidecarResponse> {
    const res = await this.send({
      type: 'bench',
      kind: request.kind,
      n: request.n,
      ldlt: request.ldlt ?? false,
      iterative: request.iterative ?? false,
    })
    if (res.type === 'error') {
      throw new Error(typeof res['message'] === 'string' ? res['message'] : String(res.error ?? 'femrs sidecar bench error'))
    }
    return res
  }

  /** 优雅关闭侧车进程（发送 `shutdown`，超时则强杀）。 */
  async shutdown(): Promise<void> {
    this.disposed = true
    const child = this.child
    if (child === null) return
    try {
      await Promise.race([
        this.sendRaw({ type: 'shutdown' }, 1_000),
        new Promise<void>((r) => setTimeout(r, 1_000)),
      ])
    } catch {
      // ignore during shutdown
    }
    this.cleanupChild(child, new Error('femrs sidecar 已关闭。'))
    if (!child.killed) {
      try {
        child.kill()
      } catch {
        // ignore
      }
    }
  }

  private async send(payload: Record<string, unknown>): Promise<FemrsSidecarResponse> {
    await this.ensureStarted()
    return this.sendRaw(payload, this.requestTimeoutMs)
  }

  private sendRaw(
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<FemrsSidecarResponse> {
    const child = this.child
    if (child === null || child.killed) {
      return Promise.reject(new Error('femrs sidecar 进程未运行。'))
    }
    const id = `req-${this.nextId++}`
    const line = `${JSON.stringify({ ...payload, id })}\n`

    return new Promise<FemrsSidecarResponse>((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectCall(new Error(`femrs sidecar 请求超时（${timeoutMs} ms，id=${id}）`))
      }, timeoutMs)

      this.pending.set(id, {
        id,
        resolve: resolveCall,
        reject: rejectCall,
        timer,
      })

      child.stdin.write(line, 'utf8', (err) => {
        if (err) {
          this.pending.delete(id)
          clearTimeout(timer)
          rejectCall(err)
        }
      })
    })
  }

  private cleanupChild(child: ChildProcessWithoutNullStreams, reason: Error): void {
    if (this.child === child) {
      this.child = null
      this.handshake = null
    }
    for (const [id, call] of this.pending.entries()) {
      this.pending.delete(id)
      clearTimeout(call.timer)
      call.reject(reason)
    }
  }
}
