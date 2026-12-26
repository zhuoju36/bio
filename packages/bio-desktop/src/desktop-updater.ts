/**
 * Electron 桌面应用本体更新控制器。
 *
 * 与 `bio-updater` 的套件 / 外部插件 npm 更新完全分离：这里只负责
 * 桌面安装包本身的检查、下载与退出安装。更新清单采用 Nightly 发布中
 * `electron-builder` 生成的通用 `latest*.yml`，避免 GitHub provider 对
 * 滚动 tag `nightly-desktop`（不是合法 semver）的限制。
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

export type DesktopUnsupportedReason = 'development' | 'platform' | 'component-missing'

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

/**
 * `electron-updater` 的最小依赖面。保留成接口是为了让单测不加载 Electron，
 * 也便于未来替换更新实现。
 */
export interface DesktopUpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  autoRunAppAfterInstall?: boolean
  setFeedURL?(url: string): void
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
  /** 没有保存过偏好时的默认自动检查开关（与服务的 BIO_AUTO_UPDATE_CHECK 对齐）。 */
  readonly defaultAutoCheck?: boolean
  readonly feedUrl?: string
  readonly updater?: DesktopUpdaterLike
  readonly loadUpdater?: () => DesktopUpdaterLike
  readonly sendState?: (state: DesktopUpdateState) => void
  readonly onBeforeInstall?: () => Promise<void> | void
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

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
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
  #autoCheckEnabled: boolean

  constructor(options: DesktopUpdaterOptions) {
    this.#currentVersion = options.currentVersion
    this.#prefsPath = options.prefsPath
    this.#sendState = options.sendState ?? (() => {})
    this.#onBeforeInstall = options.onBeforeInstall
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

    try {
      const updater = options.updater ?? (options.loadUpdater ?? loadElectronAutoUpdater)()
      if (options.feedUrl !== undefined && options.feedUrl.trim() !== '') {
        if (typeof updater.setFeedURL !== 'function') {
          throw new Error('当前更新组件不支持自定义更新源')
        }
        updater.setFeedURL(options.feedUrl.trim())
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
      this.#phase === 'installing' ||
      this.#phase === 'downloaded'
    ) {
      return this.getState()
    }

    this.#phase = 'checking'
    this.#latestVersion = null
    this.#hasUpdate = false
    this.#downloaded = false
    this.#progressPercent = null
    this.#transferred = null
    this.#total = null
    this.#bytesPerSecond = null
    this.#checkedAt = null
    this.#error = null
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
      this.#fail(error, true)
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
      this.#fail(error, false)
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
    this.#emit()
    try {
      await this.#onBeforeInstall?.()
      this.#updater.quitAndInstall(false, true)
    } catch (error) {
      this.#fail(error, false)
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
      this.#emit()
      return this.getState()
    }
    this.#emit()
    return this.getState()
  }

  #attachEvents(): void {
    const updater = this.#updater
    if (updater === null) return

    updater.on('update-available', (...args: unknown[]) => {
      const info = args[0] as DesktopUpdateInfoLike | undefined
      const version = typeof info?.version === 'string' ? info.version : null
      this.#latestVersion = version ?? this.#latestVersion
      this.#hasUpdate = true
      this.#downloaded = false
      this.#phase = 'available'
      this.#progressPercent = null
      this.#transferred = null
      this.#total = null
      this.#bytesPerSecond = null
      this.#checkedAt ??= nowIso()
      this.#error = null
      this.#emit()
    })

    updater.on('update-not-available', (...args: unknown[]) => {
      const info = args[0] as DesktopUpdateInfoLike | undefined
      this.#latestVersion = typeof info?.version === 'string' ? info.version : null
      this.#hasUpdate = false
      this.#downloaded = false
      this.#phase = 'up-to-date'
      this.#progressPercent = null
      this.#transferred = null
      this.#total = null
      this.#bytesPerSecond = null
      this.#checkedAt = nowIso()
      this.#error = null
      this.#emit()
    })

    updater.on('download-progress', (...args: unknown[]) => {
      const progress = args[0] as DesktopDownloadProgressLike | undefined
      this.#phase = 'downloading'
      this.#progressPercent = clampPercent(progress?.percent)
      this.#transferred =
        typeof progress?.transferred === 'number' ? progress.transferred : null
      this.#total = typeof progress?.total === 'number' ? progress.total : null
      this.#bytesPerSecond =
        typeof progress?.bytesPerSecond === 'number' ? progress.bytesPerSecond : null
      this.#error = null
      this.#emit()
    })

    updater.on('update-downloaded', (...args: unknown[]) => {
      const info = args[0] as DesktopUpdateInfoLike | undefined
      this.#latestVersion =
        typeof info?.version === 'string' ? info.version : this.#latestVersion
      this.#hasUpdate = true
      this.#downloaded = true
      this.#phase = 'downloaded'
      this.#progressPercent = 100
      this.#error = null
      this.#emit()
    })

    updater.on('error', (...args: unknown[]) => {
      const error = args[0]
      this.#fail(error, this.#phase === 'checking')
    })
  }

  #fail(error: unknown, fromCheck: boolean): void {
    this.#error = formatError(error)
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
