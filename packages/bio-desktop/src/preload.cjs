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

contextBridge.exposeInMainWorld('__BIO_HOST__', { fileDialog })
