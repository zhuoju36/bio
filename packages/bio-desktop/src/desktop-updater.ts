/**
 * Electron 桌面应用本体更新控制器。
 *
 * 与 `bio-updater` 的 Bundle / 外部插件 npm 更新完全分离：这里只负责
 * 桌面安装包本身的检查、下载与退出安装。更新清单采用 Nightly 发布中
 * `electron-builder` 生成的通用 `latest*.yml`（`channel: latest`），避免 GitHub
 * provider 对滚动 tag `nightly-desktop`（不是合法 semver）的限制。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'

export const DESKTOP_UPDATER_CHANNELS = {
  getState: 'bio:desktop-updater:get-state',
  check: 'bio:desktop-updater:check',
  download: 'bio:desktop-updater:download',
  install: 'bio:desktop-updater:install',
  setAutoCheck: 'bio:desktop-updater:set-auto-check',
  openReleasePage: 'bio:desktop-updater:open-release-page',
  state: 'bio:desktop-updater:state',
} as const

/** 手动兜底入口：自动安装失败或平台未签名时，用户仍可下载对应安装包。 */
export const DESKTOP_UPDATE_RELEASE_URL =
  'https://github.com/zhuoju36/bio/releases/tag/nightly-desktop'

export type DesktopUpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'
  | 'unsupported'

export type DesktopUnsupportedReason =
  | 'development'
  | 'platform'
  | 'portable'
  | 'unsigned-macos'
  | 'invalid-config'
  | 'component-missing'

export interface DesktopUpdateState {
  readonly supported: boolean
  readonly currentVersion: string
  readonly latestVersion: string | null
  readonly hasUpdate: boolean
  readonly downloaded: boolean
  readonly phase: DesktopUpdatePhase
  readonly progressPercent: number | null
  readonly transferred: number | null
  readonly total: number | null
  readonly bytesPerSecond: number | null
  readonly checkedAt: string | null
  readonly error: string | null
  readonly autoCheckEnabled: boolean
  readonly unsupportedReason: DesktopUnsupportedReason | null
}

export interface DesktopUpdateInfoLike {
  readonly version?: string
}

export interface DesktopUpdateCheckResultLike {
  readonly isUpdateAvailable?: boolean
  readonly updateInfo?: DesktopUpdateInfoLike
}

export interface DesktopDownloadProgressLike {
  readonly percent?: number
  readonly transferred?: number
  readonly total?: number
  readonly bytesPerSecond?: number
}

export interface GenericFeedOptionsLike {
  readonly provider: 'generic'
  readonly url: string
  readonly channel: 'latest'
}

/**
 * `electron-updater` 的最小依赖面。保留成接口是为了让单测不加载 Electron，
 * 也便于未来替换更新实现。
 */
export interface DesktopUpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  autoRunAppAfterInstall?: boolean
  setFeedURL?(options: GenericFeedOptionsLike | string): void
  checkForUpdates(): Promise<DesktopUpdateCheckResultLike | null>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: string, listener: (...args: unknown[]) => void): unknown
}

export interface DesktopUpdaterOptions {
  readonly currentVersion: string
  readonly platform: NodeJS.Platform
  readonly isPackaged: boolean
  readonly prefsPath: string
  /** Windows 便携 `.zip` 解压版（非 NSIS 安装目录）时置为 true，避免误装到默认目录（ADR-0083 P2-1）。 */
  readonly isPortable?: boolean
  /** macOS 代码签名状态；显式为 false 时引导用户下载 DMG 手动替换，避免下载失败（ADR-0083 P2-1）。 */
  readonly isCodeSigned?: boolean
  /** 没有保存过偏好时的默认自动检查开关（与服务的 BIO_AUTO_UPDATE_CHECK 对齐）。 */
  readonly defaultAutoCheck?: boolean
  readonly feedUrl?: string
  /** 仅测试环境放行 127.0.0.1/localhost 的 http:// 更新源；生产环境强制 https://（ADR-0083 P1-2）。 */
  readonly allowInsecureLoopbackFeed?: boolean
  /** `quitAndInstall()` 调用后若应用未进入 `will-quit` 的恢复超时（毫秒，默认 8000）。 */
  readonly installWatchdogMs?: number
  readonly updater?: DesktopUpdaterLike
  readonly loadUpdater?: () => DesktopUpdaterLike
  readonly sendState?: (state: DesktopUpdateState) => void
  readonly onBeforeInstall?: () => Promise<void> | void
  /** 安装失败或超时未退出时调用，用于恢复本地服务与关闭标记（ADR-0083 P0-3）。 */
  readonly onInstallFailed?: (reason: string) => Promise<void> | void
}

/**
 * 校验自定义更新源 URL（ADR-0083 P1-2）：
 * 未签名 Windows 包绝不允许明文 HTTP 更新源；仅测试模式显式允许 loopback HTTP。
 */
export function validateUpdateFeedUrl(
  rawUrl: string,
  options: { readonly allowInsecureLoopback?: boolean } = {},
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly message: string } {
  const trimmed = rawUrl.trim()
  if (trimmed === '') {
    return { ok: false, message: '更新源地址为空。' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: `自定义更新源 URL 格式无效：${trimmed}` }
  }
  if (parsed.protocol === 'https:') {
    return { ok: true, url: parsed.toString() }
  }
  const isLoopback =
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '[::1]'
  if (parsed.protocol === 'http:' && options.allowInsecureLoopback === true && isLoopback) {
    return { ok: true, url: parsed.toString() }
  }
  return {
    ok: false,
    message: `自定义更新源必须使用 https:// 协议（当前为 ${parsed.protocol}）。`,
  }
}

/** 校验发布页覆写 URL，非法时回落到默认 GitHub Nightly 发布页。 */
export function resolveDesktopReleasePageUrl(rawUrl: string | undefined): string {
  if (rawUrl === undefined || rawUrl.trim() === '') return DESKTOP_UPDATE_RELEASE_URL
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol === 'https:') return parsed.toString()
  } catch {
    // 忽略非法覆写，回退默认发布页
  }
  return DESKTOP_UPDATE_RELEASE_URL
}

export function loadElectronAutoUpdater(): DesktopUpdaterLike {
  const localRequire = createRequire(import.meta.url)
  const module = localRequire('electron-updater') as { autoUpdater?: DesktopUpdaterLike }
  if (module.autoUpdater === undefined || module.autoUpdater === null) {
    throw new Error('electron-updater 未导出 autoUpdater')
  }
  return module.autoUpdater
}

function readAutoCheckPreference(prefsPath: string, fallback: boolean): boolean {
  try {
    if (!existsSync(prefsPath)) return fallback
    const parsed = JSON.parse(readFileSync(prefsPath, 'utf8')) as { autoCheckEnabled?: unknown }
    return typeof parsed.autoCheckEnabled === 'boolean' ? parsed.autoCheckEnabled : fallback
  } catch {
    return fallback
  }
}

function writeAutoCheckPreference(prefsPath: string, enabled: boolean): void {
  let existing: Record<string, unknown> = {}
  try {
    if (existsSync(prefsPath)) {
      const parsed = JSON.parse(readFileSync(prefsPath, 'utf8')) as unknown
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>
      }
    }
  } catch {
    // 旧文件损坏时直接重建，不把错误留给之后的更新检查。
  }
  mkdirSync(dirname(prefsPath), { recursive: true })
  writeFileSync(
    prefsPath,
    `${JSON.stringify({ ...existing, autoCheckEnabled: enabled }, null, 2)}\n`,
    'utf8',
  )
}

/** 面向 UI 的单行错误摘要（ADR-0083 P3-3），避免把多行 HTTP 响应头或堆栈直接塞进状态芯片。 */
function formatError(error: unknown): string {
  let raw: string
  if (error instanceof Error) {
    raw = error.message || error.name
  } else if (typeof error === 'string') {
    raw = error
  } else {
    try {
      raw = JSON.stringify(error)
    } catch {
      raw = String(error)
    }
  }
  const firstLine =
    raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line !== '') ?? '未知错误'
  return firstLine.length > 240 ? `${firstLine.slice(0, 239)}…` : firstLine
}

function nowIso(): string {
  return new Date().toISOString()
}

function clampPercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10))
}

export class DesktopUpdaterController {
  readonly #currentVersion: string
  readonly #prefsPath: string
  readonly #sendState: (state: DesktopUpdateState) => void
  readonly #onBeforeInstall: (() => Promise<void> | void) | undefined
  readonly #onInstallFailed: ((reason: string) => Promise<void> | void) | undefined
  readonly #installWatchdogMs: number
  #updater: DesktopUpdaterLike | null = null
  #supported = false
  #unsupportedReason: DesktopUnsupportedReason | null = null
  #phase: DesktopUpdatePhase = 'unsupported'
  #latestVersion: string | null = null
  #hasUpdate = false
  #downloaded = false
  #progressPercent: number | null = null
  #transferred: number | null = null
  #total: number | null = null
  #bytesPerSecond: number | null = null
  #checkedAt: string | null = null
  #error: string | null = null
  #lastErrorSource: 'updater' | 'prefs' | null = null
  #autoCheckEnabled: boolean
  #errorEmittedInActiveOp = false
  #willQuit = false
  #installWatchdog: ReturnType<typeof setTimeout> | null = null

  constructor(options: DesktopUpdaterOptions) {
    this.#currentVersion = options.currentVersion
    this.#prefsPath = options.prefsPath
    this.#sendState = options.sendState ?? (() => {})
    this.#onBeforeInstall = options.onBeforeInstall
    this.#onInstallFailed = options.onInstallFailed
    this.#installWatchdogMs = Math.max(50, options.installWatchdogMs ?? 8_000)
    this.#autoCheckEnabled = readAutoCheckPreference(
      options.prefsPath,
      options.defaultAutoCheck ?? true,
    )

    if (!options.isPackaged) {
      this.#unsupportedReason = 'development'
      return
    }
    if (options.platform !== 'win32' && options.platform !== 'darwin') {
      this.#unsupportedReason = 'platform'
      return
    }
    if (options.platform === 'win32' && options.isPortable === true) {
      this.#unsupportedReason = 'portable'
      return
    }
    if (options.platform === 'darwin' && options.isCodeSigned === false) {
      this.#unsupportedReason = 'unsigned-macos'
      return
    }

    let validatedFeedUrl: string | undefined
    if (options.feedUrl !== undefined && options.feedUrl.trim() !== '') {
      const checked = validateUpdateFeedUrl(options.feedUrl, {
        ...(options.allowInsecureLoopbackFeed === true ? { allowInsecureLoopback: true } : {}),
      })
      if (!checked.ok) {
        console.error(`[bio-desktop] 无效的桌面更新源配置：${checked.message}`)
        this.#unsupportedReason = 'invalid-config'
        this.#error = checked.message
        this.#phase = 'unsupported'
        return
      }
      validatedFeedUrl = checked.url
    }

    try {
      const updater = options.updater ?? (options.loadUpdater ?? loadElectronAutoUpdater)()
      if (validatedFeedUrl !== undefined) {
        if (typeof updater.setFeedURL !== 'function') {
          throw new Error('当前更新组件不支持自定义更新源')
        }
        // 显式固定 provider=generic 与 channel=latest，避免与 app-update.yml 通道分叉（ADR-0083 P0-1）。
        updater.setFeedURL({
          provider: 'generic',
          url: validatedFeedUrl,
          channel: 'latest',
        })
      }
      updater.autoDownload = false
      updater.autoInstallOnAppQuit = false
      updater.allowPrerelease = true
      updater.autoRunAppAfterInstall = true
      this.#updater = updater
      this.#supported = true
      this.#phase = 'idle'
      this.#attachEvents()
    } catch (error) {
      console.error(`[bio-desktop] 桌面更新组件初始化失败：${formatError(error)}`)
      this.#unsupportedReason = 'component-missing'
      this.#phase = 'unsupported'
    }
  }

  getState(): DesktopUpdateState {
    return {
      supported: this.#supported,
      currentVersion: this.#currentVersion,
      latestVersion: this.#latestVersion,
      hasUpdate: this.#hasUpdate,
      downloaded: this.#downloaded,
      phase: this.#phase,
      progressPercent: this.#progressPercent,
      transferred: this.#transferred,
      total: this.#total,
      bytesPerSecond: this.#bytesPerSecond,
      checkedAt: this.#checkedAt,
      error: this.#error,
      autoCheckEnabled: this.#autoCheckEnabled,
      unsupportedReason: this.#unsupportedReason,
    }
  }

  /** 主进程进入 `will-quit` 时调用，解除安装超时 watchdog。 */
  markWillQuit(): void {
    this.#willQuit = true
    this.#clearInstallWatchdog()
  }

  /** 启动时由主进程调用一次；用户关闭了自动检查时保持空闲。 */
  autoCheckIfEnabled(): void {
    if (!this.#supported || !this.#autoCheckEnabled || this.#phase !== 'idle') return
    void this.check()
  }

  async check(): Promise<DesktopUpdateState> {
    if (!this.#supported || this.#updater === null) return this.getState()
    if (
      this.#phase === 'checking' ||
      this.#phase === 'downloading' ||
      this.#phase === 'installing'
    ) {
      return this.getState()
    }

    this.#phase = 'checking'
    this.#latestVersion = null
    this.#hasUpdate = false
    this.#downloaded = false
    this.#resetProgress()
    this.#checkedAt = null
    this.#error = null
    this.#lastErrorSource = null
    this.#errorEmittedInActiveOp = false
    this.#emit()

    try {
      const result = await this.#updater.checkForUpdates()
      if (result === null) {
        this.#fail(new Error('当前运行方式不支持自动更新（仅安装版可用）。'), true)
        return this.getState()
      }
      // 正常路径由事件驱动；这里只兜底处理没有事件到达的更新器实现。
      if (this.#phase === 'checking') {
        const version =
          typeof result.updateInfo?.version === 'string' ? result.updateInfo.version : null
        this.#latestVersion = version
        this.#hasUpdate = result.isUpdateAvailable === true && version !== null
        this.#phase = this.#hasUpdate ? 'available' : 'up-to-date'
        this.#checkedAt ??= nowIso()
        this.#emit()
      }
    } catch (error) {
      if (!this.#errorEmittedInActiveOp) {
        this.#fail(error, true)
      }
    }
    return this.getState()
  }

  async download(): Promise<DesktopUpdateState> {
    if (!this.#supported || this.#updater === null) return this.getState()
    if (
      this.#phase === 'checking' ||
      this.#phase === 'downloading' ||
      this.#phase === 'installing' ||
      this.#phase === 'downloaded'
    ) {
      return this.getState()
    }
    if (!this.#hasUpdate || this.#latestVersion === null) {
      this.#fail(new Error('尚未检测到可下载的更新，请先检查更新。'), false)
      return this.getState()
    }

    this.#phase = 'downloading'
    this.#downloaded = false
    this.#progressPercent = 0
    this.#transferred = null
    this.#total = null
    this.#bytesPerSecond = null
    this.#error = null
    this.#lastErrorSource = null
    this.#errorEmittedInActiveOp = false
    this.#emit()

    try {
      await this.#updater.downloadUpdate()
      if (this.#phase === 'downloading') {
        this.#phase = 'downloaded'
        this.#downloaded = true
        this.#progressPercent = 100
        this.#emit()
      }
    } catch (error) {
      if (!this.#errorEmittedInActiveOp) {
        this.#fail(error, false)
      }
    }
    return this.getState()
  }

  async install(): Promise<DesktopUpdateState> {
    if (!this.#supported || this.#updater === null) return this.getState()
    if (this.#phase === 'installing') return this.getState()
    if (!this.#downloaded) {
      this.#fail(new Error('更新尚未下载完成，无法安装。'), false)
      return this.getState()
    }

    this.#phase = 'installing'
    this.#error = null
    this.#lastErrorSource = null
    this.#willQuit = false
    this.#errorEmittedInActiveOp = false
    this.#emit()

    try {
      await this.#onBeforeInstall?.()
      this.#updater.quitAndInstall(false, true)
      // 若 quitAndInstall() 未能真正退出应用（例如未签名拒接或杀毒拦截），watchdog 负责恢复服务并解除界面锁死（ADR-0083 P0-3）。
      if (!this.#willQuit && this.#phase === 'installing') {
        this.#startInstallWatchdog()
      }
    } catch (error) {
      await this.#recoverFromInstallFailure(error)
    }
    return this.getState()
  }

  setAutoCheck(enabled: boolean): DesktopUpdateState {
    const previous = this.#autoCheckEnabled
    this.#autoCheckEnabled = enabled
    try {
      writeAutoCheckPreference(this.#prefsPath, enabled)
    } catch (error) {
      this.#autoCheckEnabled = previous
      this.#error = `保存自动检查偏好失败：${formatError(error)}`
      this.#lastErrorSource = 'prefs'
      this.#emit()
      return this.getState()
    }
    if (this.#lastErrorSource === 'prefs') {
      this.#error = null
      this.#lastErrorSource = null
    }
    this.#emit()
    return this.getState()
  }

  #clearInstallWatchdog(): void {
    if (this.#installWatchdog !== null) {
      clearTimeout(this.#installWatchdog)
      this.#installWatchdog = null
    }
  }

  #startInstallWatchdog(): void {
    this.#clearInstallWatchdog()
    this.#installWatchdog = setTimeout(() => {
      this.#installWatchdog = null
      if (this.#willQuit || this.#phase !== 'installing') return
      void this.#recoverFromInstallFailure(
        new Error('安装程序未能接管退出，请点击「打开发布页」手动下载最新安装包。'),
      )
    }, this.#installWatchdogMs)
    this.#installWatchdog.unref()
  }

  async #recoverFromInstallFailure(error: unknown): Promise<void> {
    this.#clearInstallWatchdog()
    const message = formatError(error)
    try {
      await this.#onInstallFailed?.(message)
    } catch (recoverError) {
      console.error(`[bio-desktop] 安装失败后恢复本地服务异常：${formatError(recoverError)}`)
    }
    this.#fail(error, false)
  }

  #resetProgress(): void {
    this.#progressPercent = null
    this.#transferred = null
    this.#total = null
    this.#bytesPerSecond = null
  }

  #attachEvents(): void {
    const updater = this.#updater
    if (updater === null) return

    updater.on('update-available', (...args: unknown[]) => {
      if (this.#phase === 'installing') return
      const info = args[0] as DesktopUpdateInfoLike | undefined
      const version = typeof info?.version === 'string' ? info.version : null
      this.#latestVersion = version ?? this.#latestVersion
      this.#hasUpdate = true
      this.#downloaded = false
      this.#phase = 'available'
      this.#resetProgress()
      this.#checkedAt ??= nowIso()
      this.#error = null
      this.#lastErrorSource = null
      this.#emit()
    })

    updater.on('update-not-available', (...args: unknown[]) => {
      if (this.#phase === 'installing') return
      const info = args[0] as DesktopUpdateInfoLike | undefined
      this.#latestVersion = typeof info?.version === 'string' ? info.version : null
      this.#hasUpdate = false
      this.#downloaded = false
      this.#phase = 'up-to-date'
      this.#resetProgress()
      this.#checkedAt = nowIso()
      this.#error = null
      this.#lastErrorSource = null
      this.#emit()
    })

    updater.on('download-progress', (...args: unknown[]) => {
      // 仅在下载态接收进度事件，避免失败/安装中收到迟到进度覆盖终态（ADR-0083 P2-3）。
      if (this.#phase !== 'downloading') return
      const progress = args[0] as DesktopDownloadProgressLike | undefined
      this.#progressPercent = clampPercent(progress?.percent)
      this.#transferred =
        typeof progress?.transferred === 'number' ? progress.transferred : null
      this.#total = typeof progress?.total === 'number' ? progress.total : null
      this.#bytesPerSecond =
        typeof progress?.bytesPerSecond === 'number' ? progress.bytesPerSecond : null
      this.#error = null
      this.#lastErrorSource = null
      this.#emit()
    })

    updater.on('update-downloaded', (...args: unknown[]) => {
      if (this.#phase === 'installing') return
      const info = args[0] as DesktopUpdateInfoLike | undefined
      this.#latestVersion =
        typeof info?.version === 'string' ? info.version : this.#latestVersion
      this.#hasUpdate = true
      this.#downloaded = true
      this.#phase = 'downloaded'
      this.#progressPercent = 100
      this.#error = null
      this.#lastErrorSource = null
      this.#emit()
    })

    updater.on('error', (...args: unknown[]) => {
      const error = args[0]
      if (this.#phase === 'installing') {
        void this.#recoverFromInstallFailure(error)
        return
      }
      const fromCheck = this.#phase === 'checking'
      this.#errorEmittedInActiveOp = true
      this.#fail(error, fromCheck)
    })
  }

  #fail(error: unknown, fromCheck: boolean): void {
    this.#clearInstallWatchdog()
    this.#resetProgress()
    console.error('[bio-desktop] 桌面更新错误：', error)
    this.#error = formatError(error)
    this.#lastErrorSource = 'updater'
    this.#phase = 'error'
    if (fromCheck && this.#checkedAt === null) {
      this.#checkedAt = nowIso()
    }
    this.#emit()
  }

  #emit(): void {
    try {
      this.#sendState(this.getState())
    } catch (error) {
      console.error(`[bio-desktop] 广播桌面更新状态失败：${formatError(error)}`)
    }
  }
}
