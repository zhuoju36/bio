/**
 * BiO Electron 桌面应用主进程运行时管理。
 *
 * 保持零 Electron 类型硬耦合，以便 Node 下独立单测：
 * - 端口冲突自适应（首选 5199，占用时回退系统随机本地环回端口）；
 * - 数据目录与外部 Bundle 目录跨平台解析（与 `bio-cli` 一致）；
 * - 首次离线冷启动时若用户 Bundle 目录为空，自动播种预置的 `modeling` Bundle；
 * - 通过 `ELECTRON_RUN_AS_NODE=1` 以独立子进程拉起 `server.js` 并接管 `exit 75` 平滑重启。
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const DEFAULT_DESKTOP_PORT = 5199
export const RESTART_EXIT_CODE = 75
export const DEFAULT_HEALTH_TIMEOUT_MS = 20_000

const MODELING_BUNDLE_PKG = '@building-in-one/bio-bundle-modeling'
const MODELING_PROBE_PLUGIN = join('@building-in-one', 'bio-plugin-cad3d')

export function readDesktopVersion(packageJsonPath: string): string {
  try {
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version?: unknown }
    return typeof parsed.version === 'string' && parsed.version.trim() !== ''
      ? parsed.version.trim()
      : '0.1.1'
  } catch {
    return '0.1.1'
  }
}

export function resolveDesktopDataDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  const override = env['BIO_DATA_DIR']?.trim() || env['DATA_DIR']?.trim()
  if (override) return resolve(override)
  if (platform === 'win32') {
    const appData = env['APPDATA']?.trim()
    if (appData) return join(appData, 'BiO', 'data')
    return join(home, 'AppData', 'Roaming', 'BiO', 'data')
  }
  return join(home, '.bio', 'data')
}

export function resolveDesktopBundlesDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  const override = env['BIO_BUNDLES_DIR']?.trim()
  if (override) return resolve(override)
  if (platform === 'win32') {
    const appData = env['APPDATA']?.trim()
    if (appData) return join(appData, 'BiO', 'bundles')
    return join(home, 'AppData', 'Roaming', 'BiO', 'bundles')
  }
  return join(home, '.bio', 'bundles')
}

export function resolveDesktopServerEntry(options: {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly resourcesPath?: string
  readonly moduleDir: string
}): string | undefined {
  const env = options.env ?? process.env
  const explicit = env['BIO_DESKTOP_SERVER_ENTRY']?.trim() || env['BIO_SERVER_ENTRY']?.trim()
  if (explicit) {
    const abs = resolve(explicit)
    if (existsSync(abs)) return abs
  }

  const candidates: string[] = []
  if (options.resourcesPath) {
    candidates.push(join(options.resourcesPath, 'server', 'dist', 'server.js'))
  }
  candidates.push(resolve(options.moduleDir, '..', '..', '..', 'examples', 'bio-demo-web', 'dist', 'server.js'))

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

function directoryHasAnyBundle(bundlesDir: string): boolean {
  if (!existsSync(bundlesDir)) return false
  try {
    const entries = readdirSync(bundlesDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === 'node_modules') {
        const scopedDir = join(bundlesDir, 'node_modules', '@building-in-one')
        if (existsSync(scopedDir)) {
          const scoped = readdirSync(scopedDir, { withFileTypes: true })
          // 契约包 `bio-bundle` 与 Addon `bio-bundle-addon-*` 都不是可启动的
          // Base Bundle，不能因为它们存在就跳过默认工作台播种。
          if (
            scoped.some(
              (d) =>
                d.isDirectory() &&
                d.name.startsWith('bio-bundle-') &&
                !d.name.startsWith('bio-bundle-addon-'),
            )
          ) {
            return true
          }
        }
        continue
      }
      if (!entry.name.startsWith('.')) return true
    }
  } catch {
    return false
  }
  return false
}

/**
 * 桌面端首次启动防空缺：当打包服务端已裁掉专业插件、且用户 Bundle 目录尚未安装任何工作台时，
 * 从应用安装包内置的 `resources/bundled-bundles` 复制一份 `bio-bundle-modeling` 到用户目录，
 * 保证无网双开也立即进入三维建模工作台，且用户后续仍可自由更新/卸载/扩展。
 */
export function seedBundledDefaultBundle(options: {
  readonly serverRoot: string
  readonly bundlesDir: string
  readonly resourcesPath?: string
}): boolean {
  const hasBuiltInModeling = existsSync(join(options.serverRoot, 'node_modules', MODELING_PROBE_PLUGIN))
  if (hasBuiltInModeling || directoryHasAnyBundle(options.bundlesDir)) {
    return false
  }
  if (!options.resourcesPath) return false
  const sourceBundleDir = join(
    options.resourcesPath,
    'bundled-bundles',
    'node_modules',
    ...MODELING_BUNDLE_PKG.split('/'),
  )
  if (!existsSync(join(sourceBundleDir, 'bundle.json'))) {
    return false
  }
  const destBundleDir = join(
    options.bundlesDir,
    'node_modules',
    ...MODELING_BUNDLE_PKG.split('/'),
  )
  mkdirSync(dirname(destBundleDir), { recursive: true })
  cpSync(sourceBundleDir, destBundleDir, { recursive: true, dereference: true })
  return true
}

async function tryBindLoopbackPort(port: number): Promise<number | undefined> {
  return new Promise((resolvePort) => {
    const server = createServer()
    server.unref()
    server.once('error', () => {
      resolvePort(undefined)
    })
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      const boundPort = typeof address === 'object' && address !== null ? address.port : undefined
      server.close(() => {
        resolvePort(boundPort)
      })
    })
  })
}

/** 首选指定本地环回端口（默认 5199）；若被占用则向系统申请空闲环回端口。 */
export async function pickAvailableLoopbackPort(preferredPort: number = DEFAULT_DESKTOP_PORT): Promise<number> {
  if (Number.isInteger(preferredPort) && preferredPort >= 1 && preferredPort <= 65535) {
    const bound = await tryBindLoopbackPort(preferredPort)
    if (bound !== undefined) return bound
  }
  const fallback = await tryBindLoopbackPort(0)
  if (fallback === undefined) {
    throw new Error('无法分配可用的本地环回监听端口。')
  }
  return fallback
}

export function buildDesktopServerEnv(options: {
  readonly baseEnv: Readonly<Record<string, string | undefined>>
  readonly port: number
  readonly dataDir: string
  readonly bundlesDir: string
  readonly desktopVersion: string
  readonly profile?: string
  readonly isElectronRuntime: boolean
}): NodeJS.ProcessEnv {
  // M3：桌面壳的原生文件对话框返回绝对路径，服务端必须认可这些路径。
  // 默认允许用户主目录（单用户桌面应用的常规范围）；部署方显式设置了
  // BIO_LOCAL_FILE_ROOTS 时以外部配置为准（可扩大或收窄）。
  const configuredRoots = options.baseEnv['BIO_LOCAL_FILE_ROOTS']?.trim() ?? ''
  return {
    ...options.baseEnv,
    PORT: String(options.port),
    BIO_DATA_DIR: options.dataDir,
    DATA_DIR: options.dataDir,
    BIO_BUNDLES_DIR: options.bundlesDir,
    BIO_DESKTOP: '1',
    BIO_DESKTOP_VERSION: options.desktopVersion,
    ...(configuredRoots === '' ? { BIO_LOCAL_FILE_ROOTS: homedir() } : {}),
    ...(options.profile ? { BIO_PROFILE: options.profile } : {}),
    ...(options.isElectronRuntime ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  }
}

export async function waitForServerHealth(
  healthUrl: string,
  timeoutMs: number = DEFAULT_HEALTH_TIMEOUT_MS,
  options: {
    readonly isAborted?: () => boolean
    readonly pollIntervalMs?: number
    readonly fetchImpl?: typeof fetch
  } = {},
): Promise<boolean> {
  const fetchFn = options.fetchImpl ?? fetch
  const interval = options.pollIntervalMs ?? 200
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (options.isAborted?.()) return false
    try {
      const res = await fetchFn(healthUrl)
      if (res.ok) return true
    } catch {
      // 服务端仍在启动中
    }
    await new Promise((r) => setTimeout(r, interval))
  }
  return false
}

export interface DesktopServerController {
  readonly baseUrl: string
  readonly port: number
  waitReady(): Promise<boolean>
  stop(): Promise<void>
}

export function startDesktopServerController(options: {
  readonly serverEntry: string
  readonly port: number
  readonly dataDir: string
  readonly bundlesDir: string
  readonly desktopVersion: string
  readonly profile?: string
  readonly execPath?: string
  readonly isElectronRuntime?: boolean
  readonly baseEnv?: Readonly<Record<string, string | undefined>>
  readonly healthTimeoutMs?: number
  readonly onFatalExit?: (code: number, tailLogs: string) => void
}): DesktopServerController {
  const isElectron = options.isElectronRuntime ?? Boolean(process.versions['electron'])
  const execPath = options.execPath ?? process.execPath
  const baseUrl = `http://127.0.0.1:${options.port}`
  const logRing: string[] = []
  let currentChild: ChildProcess | undefined
  let stopping = false

  const pushLogs = (chunk: Buffer | string) => {
    const text = String(chunk)
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue
      logRing.push(line)
      if (logRing.length > 40) logRing.shift()
    }
  }

  const spawnChild = () => {
    if (stopping) return
    const childEnv = buildDesktopServerEnv({
      baseEnv: options.baseEnv ?? process.env,
      port: options.port,
      dataDir: options.dataDir,
      bundlesDir: options.bundlesDir,
      desktopVersion: options.desktopVersion,
      ...(options.profile !== undefined ? { profile: options.profile } : {}),
      isElectronRuntime: isElectron,
    })

    const child = spawn(execPath, [options.serverEntry], {
      cwd: dirname(options.serverEntry),
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    currentChild = child
    child.stdout?.on('data', pushLogs)
    child.stderr?.on('data', pushLogs)

    child.on('exit', (code, signal) => {
      if (currentChild === child) currentChild = undefined
      if (stopping || signal) return
      if (code === RESTART_EXIT_CODE) {
        spawnChild()
        return
      }
      if ((code ?? 0) !== 0) {
        options.onFatalExit?.(code ?? 1, logRing.slice(-20).join('\n'))
      }
    })

    child.on('error', (error) => {
      pushLogs(error.message)
      if (currentChild === child) currentChild = undefined
      if (!stopping) {
        options.onFatalExit?.(1, logRing.slice(-20).join('\n'))
      }
    })
  }

  spawnChild()

  return {
    baseUrl,
    port: options.port,
    waitReady: () =>
      waitForServerHealth(`${baseUrl}/api/health`, options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS, {
        isAborted: () => stopping,
      }),
    stop: async () => {
      stopping = true
      const child = currentChild
      if (!child || child.exitCode !== null) return
      await new Promise<void>((resolveStop) => {
        let settled = false
        let sigtermTimer: ReturnType<typeof setTimeout> | undefined
        let forceKillTimer: ReturnType<typeof setTimeout> | undefined
        let postKillTimer: ReturnType<typeof setTimeout> | undefined
        const finish = () => {
          if (settled) return
          settled = true
          if (sigtermTimer !== undefined) clearTimeout(sigtermTimer)
          if (forceKillTimer !== undefined) clearTimeout(forceKillTimer)
          if (postKillTimer !== undefined) clearTimeout(postKillTimer)
          resolveStop()
        }

        const killProcessTree = () => {
          if (child.exitCode !== null) {
            finish()
            return
          }
          if (process.platform === 'win32' && child.pid !== undefined) {
            // Windows 上必须用 /T /F 递归终止子进程树，防止原生 sidecar/worker 锁住安装目录（ADR-0083 P0-2）。
            spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              stdio: 'ignore',
              timeout: 5_000,
            })
          } else {
            try {
              child.kill('SIGKILL')
            } catch {
              // 已退出
            }
          }
          // 强杀后继续等待真实 exit 事件（带有限上限），避免 quitAndInstall() 抢跑未释放句柄。
          postKillTimer = setTimeout(finish, 1_500)
          postKillTimer.unref()
        }

        child.once('exit', finish)
        forceKillTimer = setTimeout(killProcessTree, 3_500)
        forceKillTimer.unref()

        // 优先通过 IPC 通知服务端优雅退出（Windows 与 POSIX 均可执行完整 sidecar 清理）。
        let sentIpc = false
        if (child.connected) {
          try {
            child.send({ type: 'bio:shutdown' })
            sentIpc = true
          } catch {
            // IPC 已断开时退回信号/进程树清理
          }
        }
        if (process.platform !== 'win32') {
          if (sentIpc) {
            // 给 IPC 优雅关闭短暂窗口，避免 SIGTERM 抢先杀掉尚未读到 IPC 消息的子进程；
            // 若子进程未监听 IPC（如测试替身），250ms 后再发 SIGTERM。
            sigtermTimer = setTimeout(() => {
              if (child.exitCode === null) {
                try {
                  child.kill('SIGTERM')
                } catch {
                  // 已退出
                }
              }
            }, 250)
            sigtermTimer.unref()
          } else {
            try {
              child.kill('SIGTERM')
            } catch {
              finish()
            }
          }
        } else if (!sentIpc) {
          killProcessTree()
        }
      })
    },
  }
}
