'use strict'

const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('bioDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
})

// M3：宿主文件 IO 契约里的原生对话框。
//
// `window.__BIO_HOST__.fileDialog.open / save` 由这里实现；客户端
// （examples/bio-demo-web/public/app.js）检测到它们后自动优先于 Web 路径输入框。
// `openDirectory` 给“工作区目录”入口用。`pathForFile` 解决 Electron 32+
// 拖放文件不再带 File.path 的问题（webUtils.getPathForFile 必须在预加载里调）。
const fileDialog = {
  open: (options) => ipcRenderer.invoke('bio:file-dialog:open', options),
  save: (options) => ipcRenderer.invoke('bio:file-dialog:save', options),
  openDirectory: (options) => ipcRenderer.invoke('bio:file-dialog:open-directory', options),
  pathForFile: (file) => {
    try {
      if (webUtils !== null && typeof webUtils?.getPathForFile === 'function') {
        const path = webUtils.getPathForFile(file)
        return typeof path === 'string' ? path : ''
      }
    } catch {
      // 非本机文件 / 旧版 Electron：退回浏览器上传路径。
    }
    return ''
  },
}

// 桌面应用本体更新：仅暴露状态查询、检查/下载/安装与偏好切换，
// 不向页面暴露 Electron 的 autoUpdater 或任意 IPC 通道。
const desktopUpdaterChannels = {
  getState: 'bio:desktop-updater:get-state',
  check: 'bio:desktop-updater:check',
  download: 'bio:desktop-updater:download',
  install: 'bio:desktop-updater:install',
  setAutoCheck: 'bio:desktop-updater:set-auto-check',
  openReleasePage: 'bio:desktop-updater:open-release-page',
  state: 'bio:desktop-updater:state',
}

const desktopUpdater = {
  getState: () => ipcRenderer.invoke(desktopUpdaterChannels.getState),
  check: () => ipcRenderer.invoke(desktopUpdaterChannels.check),
  download: () => ipcRenderer.invoke(desktopUpdaterChannels.download),
  install: () => ipcRenderer.invoke(desktopUpdaterChannels.install),
  setAutoCheck: (enabled) =>
    ipcRenderer.invoke(desktopUpdaterChannels.setAutoCheck, enabled === true),
  openReleasePage: () => ipcRenderer.invoke(desktopUpdaterChannels.openReleasePage),
  onState: (listener) => {
    if (typeof listener !== 'function') return () => {}
    const handler = (_event, state) => listener(state)
    ipcRenderer.on(desktopUpdaterChannels.state, handler)
    return () => ipcRenderer.removeListener(desktopUpdaterChannels.state, handler)
  },
}

contextBridge.exposeInMainWorld('__BIO_HOST__', { fileDialog, desktopUpdater })
