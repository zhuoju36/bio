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

interface ElectronAppLike {
  requestSingleInstanceLock(): boolean
  quit(): void
  whenReady(): Promise<void>
  on(event: string, listener: (...args: unknown[]) => void): void
  getVersion?(): string
}

interface ElectronBrowserWindowLike {
  loadURL(url: string): Promise<void>
  isMinimized(): boolean
  restore(): void
  focus(): void
  on(event: string, listener: () => void): void
  webContents: {
    setWindowOpenHandler(
      handler: (details: { url: string }) => { action: 'allow' | 'deny' },
    ): void
  }
}

interface ElectronModuleLike {
  app: ElectronAppLike
  BrowserWindow: new (options: Record<string, unknown>) => ElectronBrowserWindowLike
  dialog: {
    showErrorBox(title: string, content: string): void
  }
  shell: {
    openExternal(url: string): Promise<void>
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
let shuttingDown = false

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

async function shutdownAndQuit(): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  try {
    await serverController?.stop()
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

    await createMainWindow(serverController.baseUrl)
  })
}
