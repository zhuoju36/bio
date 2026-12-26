/**
 * BiO Electron 主进程入口。
 */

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
  resolveDesktopSuitesDir,
  seedBundledDefaultSuite,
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
  DESKTOP_UPDATE_RELEASE_URL,
  DESKTOP_UPDATER_CHANNELS,
  DesktopUpdaterController,
} from './desktop-updater.ts'

interface ElectronAppLike {
  requestSingleInstanceLock(): boolean
  quit(): void
  whenReady(): Promise<void>
  on(event: string, listener: (...args: unknown[]) => void): void
  getVersion?(): string
  isPackaged?: boolean
}

interface ElectronBrowserWindowLike {
  loadURL(url: string): Promise<void>
  isMinimized(): boolean
  restore(): void
  focus(): void
  on(event: string, listener: () => void): void
  webContents: {
    id: number
    send(channel: string, ...args: unknown[]): void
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
    handle(channel: string, listener: (event: { sender: { id: number } }, ...args: unknown[]) => unknown): void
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
let serverController: DesktopServerController | null = null
let desktopUpdater: DesktopUpdaterController | null = null
let shuttingDown = false

/** 只接受主窗口发来的 IPC；iframe / 其它 webContents 不能唤起原生对话框。 */
function isTrustedSender(event: { sender: { id: number } }): boolean {
  return mainWindow !== null && event.sender.id === mainWindow.webContents.id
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
    const options = buildOpenDialogOptions(raw)
    const result = await electron.dialog.showOpenDialog(mainWindow, options)
    if (result.canceled) return null
    const selected = result.filePaths?.[0]
    if (typeof selected !== 'string' || selected === '') return null
    return { kind: 'path', path: selected, name: baseNameOf(selected) }
  })

  electron.ipcMain.handle(FILE_DIALOG_CHANNELS.save, async (event, raw) => {
    if (!isTrustedSender(event) || mainWindow === null) return null
    const options = buildSaveDialogOptions(raw)
    const result = await electron.dialog.showSaveDialog(mainWindow, options)
    if (result.canceled) return null
    const selected = result.filePath
    if (typeof selected !== 'string' || selected === '') return null
    return { path: selected }
  })

  electron.ipcMain.handle(FILE_DIALOG_CHANNELS.openDirectory, async (event, raw) => {
    if (!isTrustedSender(event) || mainWindow === null) return null
    const options = buildOpenDirectoryDialogOptions(raw)
    const result = await electron.dialog.showOpenDialog(mainWindow, options)
    if (result.canceled) return null
    const selected = result.filePaths?.[0]
    if (typeof selected !== 'string' || selected === '') return null
    return { path: selected }
  })
}

/**
 * 桌面本体更新 IPC：只接受主窗口请求，所有状态都走同一个控制器，
 * 避免渲染进程直接接触文件系统或 Electron 的 autoUpdater。
 */
function registerDesktopUpdaterHandlers(updater: DesktopUpdaterController): void {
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
    await electron.shell.openExternal(DESKTOP_UPDATE_RELEASE_URL)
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

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(baseUrl) && isAllowedExternalUrl(url)) {
      void electron.shell.openExternal(url)
    }
    return { action: 'deny' }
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
    const suitesDir = resolveDesktopSuitesDir()
    mkdirSync(dataDir, { recursive: true })
    mkdirSync(suitesDir, { recursive: true })

    seedBundledDefaultSuite({
      serverRoot: dirname(dirname(serverEntry)),
      suitesDir,
      ...(resourcesPath !== undefined ? { resourcesPath } : {}),
    })

    const updateFeedUrl = process.env['BIO_DESKTOP_UPDATE_FEED_URL']?.trim()
    desktopUpdater = new DesktopUpdaterController({
      currentVersion: desktopVersion,
      platform: process.platform,
      isPackaged: electron.app.isPackaged === true,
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
      sendState: (state) => {
        if (mainWindow === null) return
        try {
          mainWindow.webContents.send(DESKTOP_UPDATER_CHANNELS.state, state)
        } catch {
          // 窗口正在关闭时（例如安装更新），忽略最后一次状态广播。
        }
      },
    })
    registerDesktopUpdaterHandlers(desktopUpdater)

    const port = await pickAvailableLoopbackPort(DEFAULT_DESKTOP_PORT)
    serverController = startDesktopServerController({
      serverEntry,
      port,
      dataDir,
      suitesDir,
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
