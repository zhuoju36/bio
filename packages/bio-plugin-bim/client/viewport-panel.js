/**
 * 主视口面板：three 场景 + BIM `SceneProvider` + 拖拽打开。
 *
 * 视口宿主由 `@building-in-one/bio-viewport` 提供（import map 已映射）；如果
 * profile 装了 `bio-plugin-viewport`，优先用它的全局注册表
 * `globalThis.__bioViewport3d`（DPR/循环策略与其它专业一致），否则直接
 * `createViewportHost`（库可用即可的回退，与结构视口同一策略）。
 *
 * 本文件**不处理 IFC 解析**：chunk 由 store 通过 `/api/ifc/*` 拉好，
 * `scene-provider.js` 只负责把 typed array 塞进 BufferGeometry。
 */

import * as THREE from 'three'
import { createViewportHost } from '@building-in-one/bio-viewport'

import { createEl, injectPanelStyles } from './dom.js'
import { formatElapsed } from './logic.js'
import { createBimSceneProvider, BIM_SCENE_PROVIDER_ID } from './scene-provider.js'

export const VIEWPORT_PANEL_ID = 'bio-plugin-bim.viewport'

/** 背景色兜底（优先读宿主 `--bio-bg`；无主题变量时用这个数值）。 */
const BACKGROUND_FALLBACK = 0x0d1218
const GRID_MAJOR_FALLBACK = 0x2a3a49
const GRID_MINOR_FALLBACK = 0x1a2630

/**
 * 读宿主主题变量；WebGL 颜色也尽量跟随 CSS token，而不是在 JS 里另写一套色值。
 * `getComputedStyle` 在测试/SSR 里不存在时返回数值兜底。
 */
function tokenColor(root, name, fallback) {
  try {
    const style = globalThis.getComputedStyle?.(root)
    const value = style?.getPropertyValue?.(name)?.trim()
    if (typeof value === 'string' && value !== '') return value
  } catch {
    // 忽略：非浏览器环境没有计算样式。
  }
  return fallback
}

/**
 * @param {ReturnType<import('./bim-store.js').createBimStore>} store
 * @param {{ injectStylesOnce?: Function, notify?: Function }} api
 */
export function createViewportPanel(store, api) {
  return {
    id: VIEWPORT_PANEL_ID,
    title: 'BIM 视口',
    slot: 'main',
    order: 10,
    mount(container) {
      const doc = container.ownerDocument
      const disposeStyles = injectPanelStyles(api, doc)

      const root = createEl(doc, 'div', 'bio-bim-viewport')
      root.dataset.bimViewport = ''
      const canvasHost = createEl(doc, 'div', 'bio-bim-canvas')
      const status = createEl(doc, 'div', 'bio-bim-viewport-status')
      status.dataset.bimViewportStatus = ''
      const empty = createEl(doc, 'div', 'bio-bim-viewport-empty')
      empty.dataset.bimViewportEmpty = ''
      empty.textContent = '等待打开 IFC 文件。把 .ifc 文件拖到这里，或在左栏输入路径。'
      const drop = createEl(doc, 'div', 'bio-bim-drop', '松开以打开 IFC 文件')
      const hint = createEl(doc, 'div', 'bio-bim-hint', '拖拽 .ifc 文件到视口也可打开')
      root.append(canvasHost, status, empty, drop, hint)
      container.append(root)

      let host = null
      let provider = null
      let unsubscribe = () => {}
      let unregisterViewport = () => {}
      let lastChunks = null
      let lastIndex = null
      let fitted = false

      const fit = () => {
        if (host === null || provider === null) {
          api?.notify?.('视口还没有准备好，暂时不能缩放到全部。', 'warn')
          return false
        }
        const box = provider.bounds()
        if (box === null) {
          api?.notify?.('当前没有可见几何可缩放（可能被楼层过滤或隔离了）。', 'warn')
          return false
        }
        try {
          host.resize()
          host.fit(box, { animate: true, margin: 1.35 })
          return true
        } catch (error) {
          api?.notify?.(`缩放到全部失败：${error instanceof Error ? error.message : String(error)}`, 'error')
          return false
        }
      }

      try {
        const factory = typeof globalThis.__bioViewport3d?.createHost === 'function'
          ? globalThis.__bioViewport3d.createHost.bind(globalThis.__bioViewport3d)
          : createViewportHost
        host = factory({
          container: canvasHost,
          units: { length: 'm' },
          // preserveDrawingBuffer：Node/Playwright 冒烟测试要 readPixels 断言
          // "视口不是全黑"；代价是每帧多一次拷贝，查看器（几何静态）可接受。
          rendererOptions: { antialias: true, preserveDrawingBuffer: true },
          cameraOptions: {
            fov: 45,
            near: 0.05,
            far: 20000,
            position: [8, 6, 8],
            up: [0, 1, 0],
          },
          autoStart: true,
        })
        host.scene.background = new THREE.Color(tokenColor(root, '--bio-bg', BACKGROUND_FALLBACK))

        // 场景灯光/格网由面板持有：provider 只负责 IFC 网格，换 provider 时
        // 不该把灯光一起拆掉。
        const ambient = new THREE.AmbientLight(0xffffff, 1.15)
        const key = new THREE.DirectionalLight(0xffffff, 2.1)
        key.position.set(6, 12, 8)
        const fill = new THREE.DirectionalLight(0xa8c8ff, 0.85)
        fill.position.set(-8, 6, -6)
        const grid = new THREE.GridHelper(
          20,
          20,
          tokenColor(root, '--bio-line', GRID_MAJOR_FALLBACK),
          tokenColor(root, '--bio-line', GRID_MINOR_FALLBACK),
        )
        grid.position.y = 0
        host.scene.add(ambient, key, fill, grid)

        provider = createBimSceneProvider({ getView: () => store.getView() })
        host.addSceneProvider(provider)
        unregisterViewport = store.registerViewport({ fitAll: fit })

        const onState = (state) => {
          if (state.chunks !== lastChunks || state.index !== lastIndex) {
            lastChunks = state.chunks
            lastIndex = state.index
            provider.setModel(state.chunks, state.index)
            provider.applyView(store.getView(), state.index)
            if (!fitted && state.chunks.length > 0) {
              fitted = true
              // 首帧后容器尺寸才稳定（ResizeObserver 异步）；等一下再 fit。
              globalThis.setTimeout?.(() => {
                try {
                  fit()
                } catch {
                  // 首屏自动 fit 失败不影响后续手动「缩放到全部」。
                }
              }, 60)
            }
          } else {
            provider.applyView(store.getView(), state.index)
          }
          provider.applyHighlight(state.selectedId)
          renderOverlay(state)
        }

        const renderOverlay = (state) => {
          const stats = provider.stats()
          const visible = countVisible(state)
          let text = ''
          if (state.status === 'opening') text = '正在打开 IFC 文件…'
          else if (state.geometry.loading) {
            text = `几何加载中 ${state.geometry.loadedChunks}/${state.geometry.totalChunks || '?'} chunk`
          } else if (state.sessionId !== null && state.geometry.error !== null) {
            text = `几何加载失败：${state.geometry.error.message}`
          } else if (state.sessionId !== null && state.chunks.length > 0) {
            const elapsed = formatElapsed(state.geometry.stats?.elapsedMs ?? state.geometry.elapsedMs)
            text = `几何 ${state.chunks.length} chunk · ${stats.triangles} 三角形 · ` +
              `显示 ${visible}/${state.summary?.elementCount ?? stats.elements} 个构件` +
              (elapsed === '' ? '' : ` · 首次三角化 ${elapsed}`)
          }
          status.textContent = text
          status.style.setProperty('display', text === '' ? 'none' : '')
          root.dataset.bimChunks = String(state.chunks.length)
          root.dataset.bimTriangles = String(stats.triangles)
          root.dataset.bimStatus = text
          root.dataset.bimSession = state.sessionId ?? ''
          const showEmpty = state.sessionId === null ||
            (state.geometry.loading === false &&
              state.chunks.length === 0 &&
              state.geometry.error === null &&
              state.status !== 'opening')
          empty.style.setProperty('display', showEmpty ? 'flex' : 'none')
          if (state.sessionId === null) {
            empty.textContent = '等待打开 IFC 文件。把 .ifc 文件拖到这里，或在左栏输入路径。'
          } else if (state.geometry.loading) {
            empty.textContent = '正在加载几何…'
          } else if (state.geometry.error !== null) {
            empty.textContent = `几何加载失败：${state.geometry.error.message}`
          } else {
            empty.textContent = '这份 IFC 没有可显示的三角网格（可能只有属性或未支持的表达）。'
          }
        }

        unsubscribe = store.subscribe(onState)
        onState(store.getState())
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        empty.textContent = `无法创建三维视口：${message}`
        empty.style.setProperty('display', 'flex')
        status.textContent = '三维视口不可用（模型树与属性仍可使用）'
        root.dataset.bimStatus = status.textContent
        api?.notify?.(`三维视口不可用：${message}`, 'error')
      }

      // ── 拖拽打开 ─────────────────────────────────────────────
      let dragDepth = 0
      const setDropActive = (active) => {
        if (active) drop.className = 'bio-bim-drop is-active'
        else drop.className = 'bio-bim-drop'
      }
      const onDragEnter = (event) => {
        event.preventDefault()
        dragDepth += 1
        setDropActive(true)
      }
      const onDragOver = (event) => {
        event.preventDefault()
        if (event.dataTransfer !== undefined) event.dataTransfer.dropEffect = 'copy'
      }
      const onDragLeave = (event) => {
        event.preventDefault()
        dragDepth = Math.max(0, dragDepth - 1)
        if (dragDepth === 0) setDropActive(false)
      }
      const onDrop = (event) => {
        event.preventDefault()
        dragDepth = 0
        setDropActive(false)
        const file = event.dataTransfer?.files?.[0]
        if (file === undefined || file === null) return
        if (!/\.ifc$/i.test(String(file.name ?? ''))) {
          api?.notify?.('只支持 .ifc 文件；IFCXML / ifcZIP 暂不支持。', 'warn')
          return
        }
        Promise.resolve(file.arrayBuffer())
          .then((buffer) => store.openArrayBuffer(buffer, file.name))
          .catch((error) => {
            api?.notify?.(`读取文件失败：${error instanceof Error ? error.message : String(error)}`, 'error')
          })
      }
      root.addEventListener('dragenter', onDragEnter)
      root.addEventListener('dragover', onDragOver)
      root.addEventListener('dragleave', onDragLeave)
      root.addEventListener('drop', onDrop)

      return () => {
        root.removeEventListener('dragenter', onDragEnter)
        root.removeEventListener('dragover', onDragOver)
        root.removeEventListener('dragleave', onDragLeave)
        root.removeEventListener('drop', onDrop)
        unsubscribe()
        unregisterViewport()
        if (host !== null) {
          try {
            if (provider !== null) host.removeSceneProvider(BIM_SCENE_PROVIDER_ID)
            const grid = host.scene.children.find((child) => child?.type === 'GridHelper')
            if (grid !== undefined && grid !== null) {
              host.scene.remove(grid)
              grid.geometry?.dispose?.()
              if (Array.isArray(grid.material)) {
                for (const material of grid.material) material.dispose?.()
              } else {
                grid.material?.dispose?.()
              }
            }
            host.dispose()
          } catch (error) {
            console.warn('[bio-plugin-bim] 释放视口失败', error)
          }
        }
        disposeStyles()
        root.remove()
      }
    },
  }
}

function countVisible(state) {
  if (state.index === null) return 0
  const view = {
    hiddenStoreys: state.hiddenStoreys,
    soloStoreyId: state.soloStoreyId,
    isolatedId: state.isolatedId,
  }
  let count = 0
  for (const element of state.index.elementList) {
    if (element.storeyId !== undefined && view.hiddenStoreys.has(element.storeyId)) continue
    if (view.soloStoreyId !== null && element.storeyId !== view.soloStoreyId) continue
    if (view.isolatedId !== null && element.id !== view.isolatedId) continue
    count += 1
  }
  return count
}
