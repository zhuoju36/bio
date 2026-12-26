import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { EventEmitter } from 'node:events'

import {
  DESKTOP_UPDATER_CHANNELS,
  DesktopUpdaterController,
  type DesktopUpdateCheckResultLike,
  type DesktopUpdateState,
  type DesktopUpdaterLike,
} from './desktop-updater.ts'

test('更新 IPC 通道名稳定，且 preload 使用同一组通道', () => {
  assert.deepEqual(DESKTOP_UPDATER_CHANNELS, {
    getState: 'bio:desktop-updater:get-state',
    check: 'bio:desktop-updater:check',
    download: 'bio:desktop-updater:download',
    install: 'bio:desktop-updater:install',
    setAutoCheck: 'bio:desktop-updater:set-auto-check',
    openReleasePage: 'bio:desktop-updater:open-release-page',
    state: 'bio:desktop-updater:state',
  })
  const preload = readFileSync(new URL('./preload.cjs', import.meta.url), 'utf8')
  for (const channel of Object.values(DESKTOP_UPDATER_CHANNELS)) {
    assert.equal(preload.includes(channel), true, `preload 缺少通道：${channel}`)
  }
})

class FakeUpdater extends EventEmitter implements DesktopUpdaterLike {
  autoDownload = true
  autoInstallOnAppQuit = true
  allowPrerelease = false
  autoRunAppAfterInstall = false
  feedUrl: string | null = null
  checkCalls = 0
  downloadCalls = 0
  installed: Array<{ isSilent: boolean | undefined; isForceRunAfter: boolean | undefined }> = []
  checkResult: DesktopUpdateCheckResultLike | null = { isUpdateAvailable: false }
  checkError: Error | null = null
  downloadError: Error | null = null

  setFeedURL(url: string): void {
    this.feedUrl = url
  }

  async checkForUpdates(): Promise<DesktopUpdateCheckResultLike | null> {
    this.checkCalls += 1
    if (this.checkError !== null) throw this.checkError
    return this.checkResult
  }

  async downloadUpdate(): Promise<unknown> {
    this.downloadCalls += 1
    if (this.downloadError !== null) throw this.downloadError
    return []
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.installed.push({ isSilent, isForceRunAfter })
  }
}

function makeTempPrefs(): { dir: string; prefsPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'bio-desktop-updater-'))
  return { dir, prefsPath: join(dir, 'update-prefs.json') }
}

function makeController(
  prefsPath: string,
  updater: FakeUpdater | null,
  options: {
    platform?: NodeJS.Platform
    isPackaged?: boolean
    defaultAutoCheck?: boolean
    feedUrl?: string
    loadUpdater?: () => DesktopUpdaterLike
    onBeforeInstall?: () => Promise<void> | void
    sendState?: (state: DesktopUpdateState) => void
  } = {},
): DesktopUpdaterController {
  return new DesktopUpdaterController({
    currentVersion: '0.1.11-nightly.20261225',
    platform: options.platform ?? 'win32',
    isPackaged: options.isPackaged ?? true,
    prefsPath,
    ...(options.defaultAutoCheck === undefined
      ? {}
      : { defaultAutoCheck: options.defaultAutoCheck }),
    ...(updater === null ? {} : { updater }),
    ...(options.feedUrl === undefined ? {} : { feedUrl: options.feedUrl }),
    ...(options.loadUpdater === undefined ? {} : { loadUpdater: options.loadUpdater }),
    ...(options.onBeforeInstall === undefined ? {} : { onBeforeInstall: options.onBeforeInstall }),
    ...(options.sendState === undefined ? {} : { sendState: options.sendState }),
  })
}

test('未打包与非 Windows/macOS 平台标记为不支持，且不加载更新组件', () => {
  const { dir, prefsPath } = makeTempPrefs()
  try {
    let loads = 0
    const loadUpdater = () => {
      loads += 1
      return new FakeUpdater()
    }
    const linux = makeController(prefsPath, null, { platform: 'linux', loadUpdater })
    assert.equal(linux.getState().supported, false)
    assert.equal(linux.getState().phase, 'unsupported')
    assert.equal(linux.getState().unsupportedReason, 'platform')

    const development = makeController(prefsPath, null, {
      platform: 'win32',
      isPackaged: false,
      loadUpdater,
    })
    assert.equal(development.getState().supported, false)
    assert.equal(development.getState().unsupportedReason, 'development')
    assert.equal(loads, 0)
    assert.equal(linux.getState().autoCheckEnabled, true)

    const autoCheckOff = makeController(prefsPath, new FakeUpdater(), {
      defaultAutoCheck: false,
    })
    assert.equal(autoCheckOff.getState().autoCheckEnabled, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('检查 → 下载 → 安装：状态事件、进度与退出安装回调依次生效', async () => {
  const { dir, prefsPath } = makeTempPrefs()
  try {
    const updater = new FakeUpdater()
    const events: DesktopUpdateState[] = []
    updater.checkForUpdates = async () => {
      updater.checkCalls += 1
      updater.emit('update-available', { version: '0.1.12-nightly.20261227' })
      return { isUpdateAvailable: true, updateInfo: { version: '0.1.12-nightly.20261227' } }
    }
    updater.downloadUpdate = async () => {
      updater.downloadCalls += 1
      updater.emit('download-progress', {
        percent: 37.55,
        transferred: 370,
        total: 1000,
        bytesPerSecond: 123,
      })
      updater.emit('update-downloaded', { version: '0.1.12-nightly.20261227' })
      return []
    }
    let beforeInstallCalls = 0
    const controller = makeController(prefsPath, updater, {
      feedUrl: 'https://example.test/feed/',
      onBeforeInstall: async () => {
        beforeInstallCalls += 1
        assert.equal(updater.installed.length, 0, '必须先停掉本地服务再触发安装')
      },
      sendState: (state) => events.push(state),
    })
    assert.equal(updater.feedUrl, 'https://example.test/feed/')
    assert.equal(updater.autoDownload, false)
    assert.equal(updater.autoInstallOnAppQuit, false)
    assert.equal(updater.allowPrerelease, true)
    assert.equal(updater.autoRunAppAfterInstall, true)

    const checking = controller.check()
    const afterCheck = await checking
    assert.equal(afterCheck.phase, 'available')
    assert.equal(afterCheck.latestVersion, '0.1.12-nightly.20261227')
    assert.equal(afterCheck.hasUpdate, true)
    assert.equal(afterCheck.downloaded, false)
    assert.match(afterCheck.checkedAt ?? '', /^\d{4}-\d{2}-\d{2}T/u)

    const afterDownload = await controller.download()
    assert.equal(updater.downloadCalls, 1)
    assert.equal(afterDownload.phase, 'downloaded')
    assert.equal(afterDownload.downloaded, true)
    assert.equal(afterDownload.progressPercent, 100)
    assert.equal(
      events.some((state) => state.phase === 'downloading' && state.progressPercent === 37.6),
      true,
      '应广播下载进度',
    )

    const afterInstall = await controller.install()
    assert.equal(beforeInstallCalls, 1)
    assert.equal(afterInstall.phase, 'installing')
    assert.deepEqual(updater.installed, [{ isSilent: false, isForceRunAfter: true }])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('无事件时检查结果兜底；检查失败与下载失败都保留错误状态', async () => {
  const { dir, prefsPath } = makeTempPrefs()
  try {
    const updater = new FakeUpdater()
    updater.checkResult = {
      isUpdateAvailable: true,
      updateInfo: { version: '0.1.11-nightly.20261226' },
    }
    const controller = makeController(prefsPath, updater)
    const available = await controller.check()
    assert.equal(available.phase, 'available')
    assert.equal(available.latestVersion, '0.1.11-nightly.20261226')

    updater.checkError = new Error('network offline')
    const failed = await controller.check()
    assert.equal(failed.phase, 'error')
    assert.equal(failed.error, 'network offline')
    assert.equal(failed.hasUpdate, false)
    assert.equal(failed.latestVersion, null)

    updater.checkError = null
    updater.checkResult = {
      isUpdateAvailable: true,
      updateInfo: { version: '0.1.11-nightly.20261227' },
    }
    await controller.check()
    updater.downloadError = new Error('download broken')
    const downloadFailed = await controller.download()
    assert.equal(downloadFailed.phase, 'error')
    assert.equal(downloadFailed.error, 'download broken')
    assert.equal(downloadFailed.hasUpdate, true)
    assert.equal(downloadFailed.downloaded, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('自动检查偏好写入 update-prefs.json，且只在开启时自动触发一次检查', async () => {
  const { dir, prefsPath } = makeTempPrefs()
  try {
    const updater = new FakeUpdater()
    updater.checkResult = { isUpdateAvailable: false, updateInfo: { version: '0.1.11' } }
    const controller = makeController(prefsPath, updater)

    controller.setAutoCheck(false)
    assert.equal(
      JSON.parse(readFileSync(prefsPath, 'utf8')).autoCheckEnabled,
      false,
      '关闭偏好应落盘',
    )
    controller.autoCheckIfEnabled()
    assert.equal(updater.checkCalls, 0)

    controller.setAutoCheck(true)
    assert.equal(
      JSON.parse(readFileSync(prefsPath, 'utf8')).autoCheckEnabled,
      true,
      '开启偏好应落盘',
    )
    controller.autoCheckIfEnabled()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(updater.checkCalls, 1)
    assert.equal(controller.getState().phase, 'up-to-date')

    const reloaded = makeController(prefsPath, new FakeUpdater())
    assert.equal(reloaded.getState().autoCheckEnabled, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('更新组件缺失时降级为不支持，不抛出到主进程启动流程', () => {
  const { dir, prefsPath } = makeTempPrefs()
  try {
    const controller = makeController(prefsPath, null, {
      loadUpdater: () => {
        throw new Error('missing module')
      },
    })
    const state = controller.getState()
    assert.equal(state.supported, false)
    assert.equal(state.phase, 'unsupported')
    assert.equal(state.unsupportedReason, 'component-missing')
    assert.equal(state.error, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
