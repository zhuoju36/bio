/**
 * 三维 CAD 插件的**客户端装配**。
 *
 * 只有三件事：
 *  1. 主屏 one panel（`bio-plugin-cad3d.viewport`）；
 *  2. 三维建模 / 视图 / 交换三组命令（`commands.js` 只给描述符）；
 *  3. 状态栏常驻项「三维内核 · N 体 · X MB」；未就绪显示 muted 的
 *     「三维内核未就绪」，点击重试 `/api/solid/status`。
 *
 * 数据全部经 `session.js` 走 `/api/solid/*`（P8.0 契约）。本插件**不碰**
 * `/api/solid/*` 的服务端实现，也不修改 `/api/struct/*` / `/api/draft/*`：
 * profile 只负责装配与 UI。
 *
 * 内核未就绪（503 / 端点缺失）时：视口仍显示网格背景，命令禁用并给出
 * 原文原因，状态项提供重试入口；**不伪造几何**，也不阻塞整个 profile。
 */

import { createCad3dCommands } from './commands.js'
import { createSolidSession } from './session.js'
import { formatKernelStatusText, kernelStatusTone } from './solid-api.js'
import { createSolidViewportPanel } from './viewport.js'

/** 只使用 token 的样式；经宿主 `api.injectStylesOnce` 注入一次。 */
const STYLES = `
.bio-cad3d-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bio-bg);
}
.bio-cad3d-canvas {
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
  touch-action: none;
}
.bio-cad3d-notice {
  position: absolute;
  left: var(--bio-space-3);
  top: var(--bio-space-3);
  max-width: calc(100% - var(--bio-space-8));
  padding: var(--bio-space-2) var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-muted);
  font: 11px/1.6 ui-sans-serif, system-ui, sans-serif;
  pointer-events: none;
  z-index: 2;
}
.bio-cad3d-notice[hidden] {
  display: none;
}
.bio-cad3d-hud {
  position: absolute;
  left: var(--bio-space-3);
  bottom: var(--bio-space-3);
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-muted);
  font: 11px/1.5 ui-sans-serif, system-ui, sans-serif;
  pointer-events: none;
  z-index: 2;
}
.bio-cad3d-file {
  display: none;
}
`

/** 文件选择框：放进 DOM 才能被真机验收定位/填文件，选完立即移除。 */
function pickStepFile(doc) {
  return new Promise((resolve) => {
    const input = doc.createElement('input')
    input.type = 'file'
    input.accept = '.step,.stp,.STEP,.STP'
    input.className = 'bio-cad3d-file'
    input.setAttribute('data-role', 'cad3d-step-file')

    const finish = (value) => {
      input.remove()
      resolve(value)
    }
    input.addEventListener(
      'change',
      () => {
        const file = input.files && input.files[0] ? input.files[0] : null
        if (file === null) {
          finish(null)
          return
        }
        readFileAsBase64(file).then(
          (dataBase64) => finish({ name: file.name, dataBase64 }),
          (error) => finish({ name: file.name, error }),
        )
      },
      { once: true },
    )
    input.addEventListener('cancel', () => finish(null), { once: true })
    doc.body.append(input)
    input.click()
  })
}

/** `File` → 纯 base64（去掉 data URL 前缀）。 */
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

/** 浏览器下载（base64 或纯文本）；调用方负责把失败原文显示出来。 */
function downloadFile(doc, fileName, { dataBase64, text }) {
  let blob
  if (typeof dataBase64 === 'string' && dataBase64 !== '') {
    const binary = atob(dataBase64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    blob = new Blob([bytes], { type: 'application/step' })
  } else {
    blob = new Blob([typeof text === 'string' ? text : ''], { type: 'text/plain' })
  }
  const url = URL.createObjectURL(blob)
  const anchor = doc.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  doc.body.append(anchor)
  anchor.click()
  anchor.remove()
  // 立刻 revoke 会让部分浏览器来不及开始下载；1 s 足够且不留泄漏。
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default {
  id: 'bio-plugin-cad3d',
  apply(api) {
    // 客户端模块只在浏览器里装载；`document` 仍用 typeof 判一次，避免 SSR /
    // 单测误 import 时在顶层ReferenceError。
    const doc = typeof globalThis.document === 'undefined' ? null : globalThis.document
    const notify = (message, kind = 'error') => api.notify?.(message, kind)

    const session = createSolidSession({ notify })

    /** 当前主屏视口（面板重挂时替换）；命令只拿这个惰性取值器。 */
    let view = null
    const panel = createSolidViewportPanel(session, {
      onViewChange: (next) => {
        view = next
      },
    })

    const disposers = [api.registerPanel(panel)]
    if (typeof api.injectStylesOnce === 'function') {
      const offStyles = api.injectStylesOnce('bio-plugin-cad3d.viewport', STYLES)
      if (typeof offStyles === 'function') disposers.push(offStyles)
    }

    const commands = createCad3dCommands({
      getState: () => session.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: {
        createBox: () => session.create('box'),
        createCylinder: () => session.create('cylinder'),
        deleteAll: () => session.deleteAll(),
        fit: () => {
          if (view === null) return { ok: false, message: '三维视口尚未就绪。' }
          view.fit()
          return { ok: true }
        },
        importStep: async () => {
          const file = await pickStepFile(doc)
          if (file === null) return { ok: true, cancelled: true }
          if (file.error !== undefined) {
            return { ok: false, message: file.error instanceof Error ? file.error.message : String(file.error) }
          }
          return session.importStep(file)
        },
        exportStep: async () => {
          const result = await session.exportStep()
          if (!result.ok) return result
          try {
            downloadFile(doc, result.fileName, result)
          } catch (error) {
            return {
              ok: false,
              message: `下载 STEP 失败：${error instanceof Error ? error.message : String(error)}`,
            }
          }
          return result
        },
      },
    })

    if (typeof api.registerRibbonCommand === 'function') {
      for (const command of commands) disposers.push(api.registerRibbonCommand(command))
    } else {
      // 老宿主没有功能区：视口与状态栏仍可用，但用户看不到建模入口。
      notify('当前宿主没有功能区（registerRibbonCommand），三维命令无法注册。', 'error')
    }

    /** 状态栏常驻项：文案/颜色是函数，会话变化后只需 handle.update()。 */
    let statusHandle = null
    if (typeof api.registerStatusItem === 'function') {
      statusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.kernel-status',
        commandId: 'cad3d.status',
        text: () => formatKernelStatusText(session.getState().kernel),
        title: () => {
          const kernel = session.getState().kernel
          return formatKernelStatusText(kernel) === '三维内核未就绪' && kernel.message !== ''
            ? `三维内核未就绪：${kernel.message}（点击重试）`
            : `${formatKernelStatusText(kernel)}（点击重试状态）`
        },
        tone: () => kernelStatusTone(session.getState().kernel),
        order: 60,
        enabled: () => true,
        onClick: () => {
          void session.refreshStatus()
        },
      })
    }

    const unsubscribe = session.subscribe(() => {
      statusHandle?.update?.()
      api.refreshRibbon?.()
    })

    // 首屏：读状态；可用时把内核里已有的 body 拉回网格（刷新页面后恢复画面）。
    void session.refreshStatus().then((result) => {
      if (result.ok) void session.syncExistingBodies()
    })

    return () => {
      unsubscribe()
      statusHandle?.dispose?.()
      session.release()
      for (const dispose of disposers) dispose()
    }
  },
}
