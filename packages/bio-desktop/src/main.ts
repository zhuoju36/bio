/**
 * BiO Electron 主进程入口。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_DESKTOP_PORT,
  pickAvailableLoopbackPort,
  readDesktopVersion,
  resolveDesktopDataDir,
  resolveDesktopServerEntry,
  resolveDesktopBundlesDir,
  seedBundledDefaultBundle,
  startDesktopServerController,
  type DesktopServerController,
} from './runtime.ts'
import {
  FILE_DIALOG_CHANNELS,
  baseNameOf,
  buildOpenDialogOptions,
  buildOpenDirectoryDialogOptions,
  buildSaveDialogOptions,
  type OpenDialogOptions,
  type OpenDirectoryDialogOptions,
  type SaveDialogOptions,
} from './file-dialog.ts'
import {
  installMicrophonePermissions,
  type MicrophoneSessionLike,
} from './microphone-permissions.ts'
import {
  DESKTOP_UPDATER_CHANNELS,
  DesktopUpdaterController,
  resolveDesktopReleasePageUrl,
} from './desktop-updater.ts'

interface ElectronAppLike {
  requestSingleInstanceLock(): boolean
  quit(): void
  whenReady(): Promise<void>
  on(event: string, listener: (...args: unknown[]) => void): void
  getVersion?(): string
  isPackaged?: boolean
}

interface ElectronFrameLike {
  readonly url?: string
}

interface ElectronBrowserWindowLike {
  loadURL(url: string): Promise<void>
  isMinimized(): boolean
  restore(): void
  focus(): void
  on(event: string, listener: () => void): void
  webContents: {
    id: number
    mainFrame?: ElectronFrameLike
    send(channel: string, ...args: unknown[]): void
    on?(event: string, listener: (...args: unknown[]) => void): void
    setWindowOpenHandler(
      handler: (details: { url: string }) => { action: 'allow' | 'deny' },
    ): void
  }
}

interface ElectronDialogResult {
  readonly canceled: boolean
  readonly filePaths?: readonly string[]
  readonly filePath?: string
}

interface ElectronModuleLike {
  app: ElectronAppLike
  BrowserWindow: new (options: Record<string, unknown>) => ElectronBrowserWindowLike
  ipcMain: {
    handle(
      channel: string,
      listener: (
        event: { sender: { id: number }; senderFrame?: ElectronFrameLike | null },
        ...args: unknown[]
      ) => unknown,
    ): void
  }
  dialog: {
    showErrorBox(title: string, content: string): void
    showOpenDialog(options: OpenDialogOptions): Promise<ElectronDialogResult>
    showOpenDialog(
      window: ElectronBrowserWindowLike,
      options: OpenDialogOptions | OpenDirectoryDialogOptions,
    ): Promise<ElectronDialogResult>
    showSaveDialog(
      window: ElectronBrowserWindowLike,
      options: SaveDialogOptions,
    ): Promise<ElectronDialogResult>
    showSaveDialog(options: SaveDialogOptions): Promise<ElectronDialogResult>
  }
  shell: {
    openExternal(url: string): Promise<void>
  }
  session: {
    defaultSession: MicrophoneSessionLike
  }
  systemPreferences?: {
    getMediaAccessStatus(mediaType: string): string
    askForMediaAccess(mediaType: string): Promise<boolean>
  }
}

const require = createRequire(import.meta.url)
const electron = require('electron') as ElectronModuleLike

const moduleDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(moduleDir, '..')
const preloadPath = join(moduleDir, 'preload.cjs')
const iconPath = join(packageRoot, 'build', 'icon.png')
const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath

let mainWindow: ElectronBrowserWindowLike | null = null
let mainAppOrigin: string | null = null
let serverController: DesktopServerController | null = null
let desktopUpdater: DesktopUpdaterController | null = null
let shuttingDown = false

function originOf(rawUrl: string | undefined): string | null {
  if (typeof rawUrl !== 'string' || rawUrl === '') return null
  try {
    return new URL(rawUrl).origin
  } catch {
    return null
  }
}

/** 只接受主窗口主帧且与本地应用同源的 IPC；iframe / 外部跳转页不能唤起原生对话框或更新器（ADR-0083 P1-3）。 */
function isTrustedSender(event: {
  sender: { id: number }
  senderFrame?: ElectronFrameLike | null
}): boolean {
  if (mainWindow === null || event.sender.id !== mainWindow.webContents.id) return false
  if (mainWindow.webContents.mainFrame !== undefined && event.senderFrame !== undefined) {
    if (event.senderFrame !== mainWindow.webContents.mainFrame) return false
  }
  if (mainAppOrigin !== null && event.senderFrame?.url !== undefined) {
    if (originOf(event.senderFrame.url) !== mainAppOrigin) return false
  }
  return true
}

/** 检测 Windows 打包版是否为便携 `.zip` 解压运行（非 NSIS 安装目录，缺少卸载程序）。 */
function isWindowsPortableBuild(isPackaged: boolean): boolean {
  if (!isPackaged || process.platform !== 'win32') return false
  const exeDir = dirname(process.execPath)
  return !existsSync(join(exeDir, 'Uninstall BiO.exe'))
}

/** 检测 macOS 打包版是否具有稳定代码签名（ad-hoc / 未签名会被 Squirrel.Mac 拒绝，ADR-0083 P2-1）。 */
function isMacBundleCodeSigned(isPackaged: boolean): boolean {
  if (!isPackaged || process.platform !== 'darwin') return true
  if (process.env['BIO_DESKTOP_ALLOW_UNSIGNED_MAC_UPDATE'] === '1') return true
  const appBundle = dirname(dirname(dirname(process.execPath)))
  const result = spawnSync('codesign', ['-dv', appBundle], {
    encoding: 'utf8',
    timeout: 3_000,
  })
  if (result.error || result.status !== 0) return false
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
  if (/Signature=adhoc/i.test(output)) return false
  return /Authority=/i.test(output)
}

/**
 * M3：把 `window.__BIO_HOST__.fileDialog` 的三个方法接到 Electron 原生对话框。
 *
 * 只在主进程注册一次；窗口不存在 / 不是主窗口发来的请求一律回 `null`
 * （客户端按"用户取消"处理），不做任何路径推断。
 */
function registerFileDialogHandlers(): void {
  electron.ipcMain.handle(FILE_DIALOG_CHANNELS.open, async (event, raw) => {
    if (!isTrustedSender(event) || mainWindow === null) return null
    try {
      const options = buildOpenDialogOptions(raw)
      const result = await electron.dialog.showOpenDialog(mainWindow, options)
      if (result.canceled) return null
      const selected = result.filePaths?.[0]
      if (typeof selected !== 'string' || selected === '') return null
      return { kind: 'path', path: selected, name: baseNameOf(selected) }
    } catch (error) {
      console.error('[bio-desktop] 打开文件对话框失败：', error)
      return null
    }
  })

  electron.ipcMain.handle(FILE_DIALOG_CHANNELS.save, async (event, raw) => {
    if (!isTrustedSender(event) || mainWindow === null) return null
    try {
      const options = buildSaveDialogOptions(raw)
      const result = await electron.dialog.showSaveDialog(mainWindow, options)
      if (result.canceled) return null
      const selected = result.filePath
      if (typeof selected !== 'string' || selected === '') return null
      return { path: selected }
    } catch (error) {
      console.error('[bio-desktop] 保存文件对话框失败：', error)
      return null
    }
  })

  electron.ipcMain.handle(FILE_DIALOG_CHANNELS.openDirectory, async (event, raw) => {
    if (!isTrustedSender(event) || mainWindow === null) return null
    try {
      const options = buildOpenDirectoryDialogOptions(raw)
      const result = await electron.dialog.showOpenDialog(mainWindow, options)
      if (result.canceled) return null
      const selected = result.filePaths?.[0]
      if (typeof selected !== 'string' || selected === '') return null
      return { path: selected }
    } catch (error) {
      console.error('[bio-desktop] 打开目录对话框失败：', error)
      return null
    }
  })
}

/**
 * 桌面本体更新 IPC：只接受主窗口请求，所有状态都走同一个控制器，
 * 避免渲染进程直接接触文件系统或 Electron 的 autoUpdater。
 */
function registerDesktopUpdaterHandlers(
  updater: DesktopUpdaterController,
  releasePageUrl: string,
): void {
  const register = (
    channel: string,
    handler: (...args: unknown[]) => unknown,
  ): void => {
    electron.ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedSender(event) || mainWindow === null) return null
      return handler(...args)
    })
  }

  register(DESKTOP_UPDATER_CHANNELS.getState, () => updater.getState())
  register(DESKTOP_UPDATER_CHANNELS.check, () => updater.check())
  register(DESKTOP_UPDATER_CHANNELS.download, () => updater.download())
  register(DESKTOP_UPDATER_CHANNELS.install, () => updater.install())
  register(DESKTOP_UPDATER_CHANNELS.openReleasePage, async () => {
    await electron.shell.openExternal(releasePageUrl)
    return { ok: true }
  })
  register(DESKTOP_UPDATER_CHANNELS.setAutoCheck, (...args) => {
    const enabled = args[0]
    return typeof enabled === 'boolean' ? updater.setAutoCheck(enabled) : updater.getState()
  })
}

function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

async function createMainWindow(baseUrl: string): Promise<void> {
  const win = new electron.BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: 'BiO — Building in One',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  const appOrigin = originOf(baseUrl)
  mainAppOrigin = appOrigin

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (originOf(url) !== appOrigin && isAllowedExternalUrl(url)) {
      void electron.shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  // 阻止主窗口顶层导航跳转到外部源，避免外部页面获得主帧信任（ADR-0083 P1-3）。
  win.webContents.on?.('will-navigate', (event: unknown, url: unknown) => {
    if (typeof url !== 'string' || originOf(url) === appOrigin) return
    const navEvent = event as { preventDefault?: () => void } | undefined
    navEvent?.preventDefault?.()
    if (isAllowedExternalUrl(url)) {
      void electron.shell.openExternal(url)
    }
  })

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  mainWindow = win
  await win.loadURL(baseUrl)
}

async function stopLocalServer(): Promise<void> {
  const controller = serverController
  serverController = null
  if (controller !== null) await controller.stop()
}

async function shutdownAndQuit(): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  try {
    await stopLocalServer()
  } finally {
    electron.app.quit()
  }
}

const gotLock = electron.app.requestSingleInstanceLock()
if (!gotLock) {
  electron.app.quit()
} else {
  electron.app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  electron.app.on('window-all-closed', () => {
    void shutdownAndQuit()
  })

  electron.app.on('before-quit', (event) => {
    if (shuttingDown || serverController === null) return
    const maybePrevent = event as { preventDefault?: () => void } | undefined
    maybePrevent?.preventDefault?.()
    void shutdownAndQuit()
  })

  electron.app.on('will-quit', () => {
    desktopUpdater?.markWillQuit()
  })

  void electron.app.whenReady().then(async () => {
    registerFileDialogHandlers()
    const serverEntry = resolveDesktopServerEntry({
      env: process.env,
      ...(resourcesPath !== undefined ? { resourcesPath } : {}),
      moduleDir,
    })
    if (!serverEntry) {
      electron.dialog.showErrorBox(
        'BiO 启动失败',
        '未找到 BiO 服务端入口（resources/server/dist/server.js）。请重新安装应用或在源码仓先执行 pnpm run build。',
      )
      electron.app.quit()
      return
    }

    const desktopVersion = readDesktopVersion(join(packageRoot, 'package.json'))
    const dataDir = resolveDesktopDataDir()
    const bundlesDir = resolveDesktopBundlesDir()
    mkdirSync(dataDir, { recursive: true })
    mkdirSync(bundlesDir, { recursive: true })

    seedBundledDefaultBundle({
      serverRoot: dirname(dirname(serverEntry)),
      bundlesDir,
      ...(resourcesPath !== undefined ? { resourcesPath } : {}),
    })

    const port = await pickAvailableLoopbackPort(DEFAULT_DESKTOP_PORT)
    const startServer = (): DesktopServerController =>
      startDesktopServerController({
        serverEntry,
        port,
        dataDir,
        bundlesDir,
        desktopVersion,
        onFatalExit: (code, tailLogs) => {
          if (shuttingDown) return
          electron.dialog.showErrorBox(
            'BiO 本地服务异常退出',
            `服务端退出码：${code}\n\n${tailLogs || '（无详细日志输出）'}`,
          )
          void shutdownAndQuit()
        },
      })

    const isPackaged = electron.app.isPackaged === true
    const updateFeedUrl = process.env['BIO_DESKTOP_UPDATE_FEED_URL']?.trim()
    const releasePageUrl = resolveDesktopReleasePageUrl(
      process.env['BIO_DESKTOP_UPDATE_RELEASE_URL'],
    )
    desktopUpdater = new DesktopUpdaterController({
      currentVersion: desktopVersion,
      platform: process.platform,
      isPackaged,
      isPortable: isWindowsPortableBuild(isPackaged),
      isCodeSigned: isMacBundleCodeSigned(isPackaged),
      prefsPath: join(dataDir, 'update-prefs.json'),
      defaultAutoCheck: process.env['BIO_AUTO_UPDATE_CHECK'] !== '0',
      ...(updateFeedUrl ? { feedUrl: updateFeedUrl } : {}),
      onBeforeInstall: async () => {
        if (shuttingDown) return
        shuttingDown = true
        try {
          await stopLocalServer()
        } catch (error) {
          // 更新器随后会退出应用；清理失败不应阻止安装包接管。
          console.error('[bio-desktop] 更新前停止本地服务失败：', error)
        }
      },
      onInstallFailed: async (reason) => {
        // 安装器未能接管退出：立即复位退出标记并重启本地服务，避免窗口成为僵尸态（ADR-0083 P0-3）。
        console.error(`[bio-desktop] 桌面更新安装未成功，正在恢复本地服务：${reason}`)
        shuttingDown = false
        if (serverController === null) {
          const restarted = startServer()
          serverController = restarted
          const recovered = await restarted.waitReady()
          if (!recovered && mainWindow !== null) {
            electron.dialog.showErrorBox(
              'BiO 更新安装失败',
              `更新安装失败（${reason}），且恢复本地服务超时。请重新启动 BiO 或前往发布页下载最新安装包。`,
            )
          }
        }
      },
      sendState: (state) => {
        if (mainWindow === null) return
        try {
          mainWindow.webContents.send(DESKTOP_UPDATER_CHANNELS.state, state)
        } catch {
          // 窗口正在关闭时（例如安装更新），忽略最后一次状态广播。
        }
      },
    })
    registerDesktopUpdaterHandlers(desktopUpdater, releasePageUrl)

    serverController = startServer()

    const ready = await serverController.waitReady()
    if (!ready) {
      if (!shuttingDown) {
        electron.dialog.showErrorBox(
          'BiO 本地服务启动超时',
          `等待 ${serverController.baseUrl}/api/health 就绪超时。`,
        )
        await shutdownAndQuit()
      }
      return
    }

    const systemPreferences = electron.systemPreferences
    installMicrophonePermissions(electron.session.defaultSession, {
      primary: () => mainWindow?.webContents,
      appOrigin: new URL(serverController.baseUrl).origin,
      platform: process.platform,
      ...(systemPreferences === undefined
        ? {}
        : {
            getMediaAccessStatus: () => systemPreferences.getMediaAccessStatus('microphone'),
            askForMediaAccess: () => systemPreferences.askForMediaAccess('microphone'),
          }),
    })
    await createMainWindow(serverController.baseUrl)
    desktopUpdater.autoCheckIfEnabled()
  })
}
