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
import { createPicker, createViewportHost } from '@building-in-one/bio-viewport'

import {
  boxCorners,
  boxSelectMode,
  normalizeScreenBox,
  selectElementsInBox,
} from './box-select.js'
import { createEl, injectPanelStyles } from './dom.js'
import { formatElapsed, visibleElementCount } from './logic.js'
import { applyRhinoMouseControls } from './mouse-controls.js'
import { createBimSceneProvider, BIM_SCENE_PROVIDER_ID } from './scene-provider.js'
import { selectionBoxModeLabel, selectionText } from './selection-messages.js'

export const VIEWPORT_PANEL_ID = 'bio-plugin-bim.viewport'

/** 背景色兜底（优先读宿主 `--bio-bg`；无主题变量时用这个数值）。 */
const BACKGROUND_FALLBACK = 0x0d1218
const GRID_MAJOR_FALLBACK = 0x2a3a49
const GRID_MINOR_FALLBACK = 0x1a2630

/** 选中高亮兜底色（`--bio-warn` 的深色主题值；token 缺失时使用）。 */
const HIGHLIGHT_FALLBACK = 0xffb454

/** 左键位移超过 4 CSS px 才算框选，否则仍按点选处理（与旧点选阈值一致）。 */
const BOX_DRAG_THRESHOLD = 4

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
 * 把 CSS 颜色（token 值）解析成 `0xRRGGBB` 数值，供顶点色使用。
 *
 * 只接受 token 常见的 `#rgb` / `#rrggbb` / `rgb()` / `rgba()`：
 * `--bio-warn` 在深色主题是 `#ffb454`，浅色主题是 `#a96400`，两者都能被
 * 这个函数读成原始 sRGB 分量。解析失败（变量未定义、值是 `var(...)` 未
 * 展开）时回退 `fallback`，绝不让选中高亮因为没有主题而失效。
 */
export function readTokenColor(root, name, fallback) {
  const raw = tokenColor(root, name, '')
  if (typeof raw !== 'string' || raw === '') return fallback
  const text = raw.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text)
  if (hex !== null) {
    const digits = hex[1]
    if (digits.length === 3) {
      const r = parseInt(digits[0] + digits[0], 16)
      const g = parseInt(digits[1] + digits[1], 16)
      const b = parseInt(digits[2] + digits[2], 16)
      return (r << 16) | (g << 8) | b
    }
    return parseInt(digits, 16)
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(text)
  if (rgb !== null) {
    const clamp = (value) => Math.min(255, Math.max(0, Math.round(Number(value))))
    return (clamp(rgb[1]) << 16) | (clamp(rgb[2]) << 8) | clamp(rgb[3])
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

      /**
       * 框选矩形（DOM overlay）。
       *
       * 为什么不用 WebGL 线：矩形必须贴着**屏幕像素**（用户按下/抬起的坐标），
       * 三维线会随透视变形且会被模型遮挡；DOM 永远在最上层，也天然支持
       * "窗口=蓝实线 / 交叉=绿虚线"。颜色/圆角全部由 styles.js 的 token
       * 类给出，这里只写运行时几何（left/top/width/height）。
       */
      const boxOverlay = createEl(doc, 'div', 'bio-bim-vbox')
      const boxLabel = createEl(doc, 'div', 'bio-bim-vbox-label')
      boxOverlay.append(boxLabel)
      boxOverlay.style.setProperty('display', 'none')
      root.append(boxOverlay)
      container.append(root)

      let host = null
      let provider = null
      let picker = null
      let unsubscribe = () => {}
      let unregisterViewport = () => {}
      let disposeMouseControls = () => {}
      let lastChunks = null
      let lastPages = null
      let lastIndex = null
      let fitted = false

      const fit = () => {
        if (host === null || provider === null) {
          api?.notify?.('视口还没有准备好，暂时不能缩放到全部。', 'warn')
          return false
        }
        // `visibleBounds()` = 合并可见内容后的单个 Box3；`bounds()` 是拾取粗筛
        // 的页级 AABB 数组，不能拿来 fit。
        const box = provider.visibleBounds()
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

      /**
       * 缩放到指定构件（「缩放到选择」）。
       *
       * 用 provider 缓存的 chunk 包围盒，不重新扫顶点；`margin` 与全模型
       * 一致（1.35），保证构件完整落在画面内而不是贴边。
       */
      const fitElement = (elementId) => {
        if (host === null || provider === null) {
          api?.notify?.('视口还没有准备好，暂时不能缩放到选择。', 'warn')
          return false
        }
        const box = typeof provider.elementBounds === 'function'
          ? provider.elementBounds(elementId)
          : null
        if (box === null) {
          api?.notify?.('选中的构件还没有几何可缩放（可能仍在加载）。', 'warn')
          return false
        }
        try {
          host.resize()
          host.fit(box, { animate: true, margin: 1.35 })
          return true
        } catch (error) {
          api?.notify?.(`缩放到选择失败：${error instanceof Error ? error.message : String(error)}`, 'error')
          return false
        }
      }

      /** 画布在客户端坐标里的矩形（框选/投影共用同一个基准）。 */
      const canvasRect = () => {
        const element = host?.domElement ?? canvasHost
        return element.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 0, height: 0 }
      }

      /**
       * 构件包围盒中心 → 客户端坐标（Playwright 点选/框选定位用）。
       *
       * 真实用户看屏幕点；验收脚本没有"眼睛"，只能拿同一套相机矩阵把构件
       * 投影回来。相机背后的点返回 `null`，不返回一个"镜像"坐标。
       */
      const elementScreenPoint = (elementId) => {
        if (host === null || provider === null) return null
        const box = typeof provider.elementBounds === 'function'
          ? provider.elementBounds(elementId)
          : null
        if (box === null || box === undefined) return null
        const rect = canvasRect()
        if (!(rect.width > 0) || !(rect.height > 0)) return null
        const center = box.getCenter(new THREE.Vector3())
        host.camera.updateMatrixWorld()
        const projected = center.clone().project(host.camera)
        if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return null
        if (!(projected.z < 1)) return null
        return {
          x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
          y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
          z: projected.z,
        }
      }

      // ── 框选：状态、overlay 与投影 ─────────────────────────────
      //
      // 一次左键手势只有两种归宿：位移 ≤4px 是点选，>4px 是框选。状态都放在
      // `pointerDown` 上，pointerup 一次结算；不在 pointermove 里改变选择，
      // 避免拖动过程中反复 emit 让属性面板闪。
      let pointerDown = null

      const hideBoxOverlay = () => {
        boxOverlay.style.setProperty('display', 'none')
      }

      /** 刷新矩形几何/模式 class/标签；只在进入框选后调用。 */
      const renderBoxOverlay = () => {
        if (pointerDown === null || pointerDown.dragging !== true) {
          hideBoxOverlay()
          return
        }
        const box = normalizeScreenBox(
          { x: pointerDown.startX, y: pointerDown.startY },
          { x: pointerDown.x, y: pointerDown.y },
        )
        if (box === null) {
          hideBoxOverlay()
          return
        }
        const mode = boxSelectMode(pointerDown.startX, pointerDown.x)
        boxOverlay.style.setProperty('display', 'block')
        boxOverlay.style.setProperty('left', `${box.left}px`)
        boxOverlay.style.setProperty('top', `${box.top}px`)
        boxOverlay.style.setProperty('width', `${box.right - box.left}px`)
        boxOverlay.style.setProperty('height', `${box.bottom - box.top}px`)
        // class 同时决定线型（实线/虚线）与配色（accent/ok token）。
        boxOverlay.className = `bio-bim-vbox is-${mode}`
        boxLabel.textContent = selectionBoxModeLabel(mode, { doc })
        // 贴到画布顶部时标签放到矩形内部，避免负 top 被 overflow:hidden 裁掉。
        if (box.top < 22) boxLabel.className = 'bio-bim-vbox-label is-inside'
        else boxLabel.className = 'bio-bim-vbox-label'
      }

      /**
       * 把候选 AABB 的 8 个角投影到画布像素。
       *
       * 只算一次 view-projection 矩阵，再逐角做 4 次乘加；3000 构件 = 2.4 万
       * 次投影，不分配 `Vector3`，也不会触发 three 的逐点矩阵更新。
       */
      const projectCandidates = (candidates) => {
        if (host === null) return []
        const rect = canvasRect()
        if (!(rect.width > 0) || !(rect.height > 0)) return []
        const camera = host.camera
        camera.updateMatrixWorld()
        const viewProjection = new THREE.Matrix4().multiplyMatrices(
          camera.projectionMatrix,
          camera.matrixWorldInverse,
        )
        const e = viewProjection.elements
        const project = (point) => {
          const x = point[0]
          const y = point[1]
          const z = point[2]
          const w = e[3] * x + e[7] * y + e[11] * z + e[15]
          // w <= 0 表示点在相机背后：投影会落到屏幕另一侧，必须剔除。
          if (!(w > 1e-9)) return null
          const nx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w
          const ny = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w
          const sx = (nx * 0.5 + 0.5) * rect.width
          const sy = (-ny * 0.5 + 0.5) * rect.height
          if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null
          return [sx, sy]
        }
        const projected = []
        for (const candidate of candidates) {
          const corners = boxCorners(candidate.min, candidate.max)
          if (corners.length !== 8) continue
          projected.push({
            id: candidate.elementId,
            points: corners.map(project),
          })
        }
        return projected
      }

      /**
       * 结算一次框选。
       *
       * 修饰键口径与点选一致：
       *  - 无修饰：`replace`（替换整组）；
       *  - Shift：`add`（加选）；
       *  - Ctrl/Cmd：`toggle`（已选中的移除、未选中的加入）。
       *
       * 0 个结果时：替换模式清空选择并提示；加选/减选模式保留原选择（Ctrl
       * 框空白不应该把整组清掉），只给"没有框中构件"的提示。
       */
      const applyBoxSelection = (start, event) => {
        if (provider === null) return
        const box = normalizeScreenBox(
          { x: start.startX, y: start.startY },
          { x: start.x, y: start.y },
        )
        if (box === null) return
        const mode = boxSelectMode(start.startX, start.x)
        const startedAt = globalThis.performance?.now?.() ?? Date.now()
        const candidates = typeof provider.boxCandidates === 'function' ? provider.boxCandidates() : []
        const projected = projectCandidates(candidates)
        const picked = selectElementsInBox(projected, box, mode)
        const selectionMode = event?.metaKey === true || event?.ctrlKey === true
          ? 'toggle'
          : event?.shiftKey === true
            ? 'add'
            : 'replace'
        store.selectElements(picked, { mode: selectionMode })
        const ms = (globalThis.performance?.now?.() ?? Date.now()) - startedAt
        const modeLabel = selectionBoxModeLabel(mode, { doc })
        root.dataset.bimBoxMode = mode
        root.dataset.bimBoxCount = String(picked.length)
        root.dataset.bimBoxMs = ms.toFixed(1)
        if (picked.length === 0) {
          if (selectionMode === 'replace') {
            store.clearSelection()
            api?.notify?.(selectionText('selection.box.emptyCleared', { mode: modeLabel }, { doc }), 'info')
          } else {
            api?.notify?.(selectionText('selection.box.empty', { mode: modeLabel }, { doc }), 'info')
          }
          return
        }
        api?.notify?.(
          selectionText(
            'selection.box.selected',
            { mode: modeLabel, count: picked.length },
            { doc },
          ),
          'info',
        )
      }

      /** Playwright/现场排查用：相机与控制器当前姿态。 */
      const debugViewport = () => {
        const state = store.getState()
        const selectedId = state.selectedId
        const box = selectedId !== null && typeof provider?.elementBounds === 'function'
          ? provider.elementBounds(selectedId)
          : null
        return {
          camera: host?.camera?.position?.toArray?.() ?? null,
          target: host?.controls?.target?.toArray?.() ?? null,
          distance: host?.camera !== null && host?.camera !== undefined &&
            host?.controls !== null && host?.controls !== undefined
            ? host.camera.position.distanceTo(host.controls.target)
            : null,
          mouseButtons: host?.controls?.mouseButtons ?? null,
          selectedId,
          selectedIds: [...(state.selectedIds ?? [])],
          selectedBounds: box === null || box === undefined
            ? null
            : {
                min: box.min.toArray(),
                max: box.max.toArray(),
                center: box.getCenter(new THREE.Vector3()).toArray(),
              },
          // 高亮走顶点色，这里给出"真正涂亮的构件/颜色"给验收断言。
          highlight: typeof provider?.highlightStats === 'function' ? provider.highlightStats() : null,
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

        // Rhino 式鼠标：左键留给选择，右键旋转、中键平移、滚轮缩放；同时
        // 拦住画布右键菜单（OrbitControls 自己不会阻止 contextmenu）。
        disposeMouseControls = applyRhinoMouseControls(host.controls, host.domElement ?? canvasHost)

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

        provider = createBimSceneProvider({
          getView: () => store.getView(),
          // 高亮色跟主题 token 走：浅色主题下 `--bio-warn` 是深一档的赭黄，
          // 仍能在浅背景上辨认；无 token 时 provider 内部回退 #ffb454。
          highlightColor: readTokenColor(root, '--bio-warn', HIGHLIGHT_FALLBACK),
        })
        host.addSceneProvider(provider)
        // 合并页后拾取走 provider 的 faceIndex → elementId 映射；同一个对象
        // 在宿主里分别登记为 scene provider / pick provider（两类注册表独立）。
        if (typeof host.addPickProvider === 'function') host.addPickProvider(provider)
        try {
          picker = createPicker({
            camera: host.camera,
            domElement: host.domElement ?? canvasHost,
          })
        } catch (error) {
          // 拾取不可用不应让视口整体不可用：树里仍可选中构件。
          console.warn('[bio-plugin-bim] 初始化拾取器失败', error)
        }
        unregisterViewport = store.registerViewport({
          fitAll: fit,
          fitElement,
          debug: debugViewport,
          elementScreenPoint,
        })

        let fitAttempts = 0
        const scheduleFirstFit = () => {
          if (fitted) return
          fitted = true
          // 首帧后容器尺寸才稳定（ResizeObserver 异步）；合并页还要等
          // provider 下一帧把 mesh 建出来，所以按 60ms 重试几次 bounds，
          // 而不是"一次拿不到就永远不 fit"。
          const attempt = () => {
            try {
              if (provider.visibleBounds() === null) {
                fitAttempts += 1
                if (fitAttempts < 10) globalThis.setTimeout?.(attempt, 60)
                return
              }
              fit()
            } catch {
              // 首屏自动 fit 失败不影响后续手动「缩放到全部」。
            }
          }
          globalThis.setTimeout?.(attempt, 60)
        }

        const onState = (state) => {
          const pages = Array.isArray(state.pages) ? state.pages : []
          const isV2 = state.geometry.format === 'BIFC2' && pages.length > 0
          if (isV2) {
            // 增量：store 每次给「旧页前缀 + 新页」，provider 自己去重。
            if (pages !== lastPages || state.index !== lastIndex) {
              lastPages = pages
              lastChunks = null
              lastIndex = state.index
              provider.setPages(pages, state.index)
              scheduleFirstFit()
            }
            provider.applyView(store.getView(), state.index)
          } else if (state.chunks !== lastChunks || state.index !== lastIndex) {
            lastChunks = state.chunks
            lastPages = null
            lastIndex = state.index
            provider.setModel(state.chunks, state.index)
            provider.applyView(store.getView(), state.index)
            if (state.chunks.length > 0) scheduleFirstFit()
          } else {
            provider.applyView(store.getView(), state.index)
          }
          // 多选：把整个 selectedIds 交给 provider，单选/多选共用一条颜色路径。
          provider.applyHighlight(state.selectedIds)
          renderOverlay(state)
        }

        const renderOverlay = (state) => {
          const stats = provider.stats()
          const visible = countVisible(state)
          const pages = Array.isArray(state.pages) ? state.pages : []
          const isV2 = state.geometry.format === 'BIFC2'
          // v2 的 chunk 计数在 meta 里（store 已累计），不是 pages.length。
          const chunkCount = isV2 ? state.geometry.loadedChunks : state.chunks.length
          const hasGeometry = isV2 ? pages.length > 0 : state.chunks.length > 0
          let text = ''
          if (state.status === 'opening') text = '正在打开 IFC 文件…'
          else if (state.geometry.loading) {
            text = `几何加载中 ${state.geometry.loadedChunks}/${state.geometry.totalChunks || '?'} chunk` +
              (isV2 && pages.length > 0 ? ` · ${pages.length} 页` : '')
          } else if (state.sessionId !== null && state.geometry.error !== null) {
            text = `几何加载失败：${state.geometry.error.message}`
          } else if (state.sessionId !== null && hasGeometry) {
            const elapsed = formatElapsed(state.geometry.stats?.elapsedMs ?? state.geometry.elapsedMs)
            const pageText = isV2 ? `${pages.length} 页 / ` : ''
            text = `几何 ${pageText}${chunkCount} chunk · ${stats.triangles} 三角形 · ` +
              `显示 ${visible}/${state.summary?.elementCount ?? stats.elements} 个构件` +
              (elapsed === '' ? '' : ` · 首次三角化 ${elapsed}`)
          }
          status.textContent = text
          status.style.setProperty('display', text === '' ? 'none' : '')
          root.dataset.bimChunks = String(chunkCount)
          root.dataset.bimPages = String(pages.length)
          root.dataset.bimTriangles = String(stats.triangles)
          root.dataset.bimStatus = text
          root.dataset.bimSession = state.sessionId ?? ''
          root.dataset.bimSelected = String((state.selectedIds ?? []).length)
          const showEmpty = state.sessionId === null ||
            (state.geometry.loading === false &&
              !hasGeometry &&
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

      // ── 点选 / 框选（合并几何的 faceIndex → 构件） ──────────────
      //
      // 不用 click：OrbitControls 旋转/平移也会触发 click；这里用
      // pointerdown/up 的位移阈值区分"点选"与"框选"：
      //  - ≤4 CSS px：点选（命中构件 → 替换/Shift 加选/Ctrl 减选；点空白清除）；
      //  - >4 CSS px：框选（窗口/交叉由拖动方向决定，见 box-select.js）。
      //
      // 左键在 OrbitControls 里是 null（mouse-controls.js），所以这一整套不会
      // 和相机操作抢事件；右键/中键在这里直接忽略。
      const localPointOf = (event) => {
        const rect = canvasRect()
        return {
          x: Number(event?.clientX) - rect.left,
          y: Number(event?.clientY) - rect.top,
        }
      }
      const onPointerDown = (event) => {
        if (provider === null) return
        if (typeof event?.button === 'number' && event.button !== 0) return
        const point = localPointOf(event)
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
        pointerDown = {
          startX: point.x,
          startY: point.y,
          x: point.x,
          y: point.y,
          dragging: false,
          shiftKey: event?.shiftKey === true,
          ctrlKey: event?.ctrlKey === true,
          metaKey: event?.metaKey === true,
        }
        // 捕获指针：拖出画布再松手也能结算，不会留下半截矩形。
        try {
          root.setPointerCapture?.(event?.pointerId)
        } catch {
          // 假 DOM / 老浏览器没有指针捕获：不捕获也能用（只是拖出画布会丢 up）。
        }
      }
      const onPointerMove = (event) => {
        if (pointerDown === null) return
        const point = localPointOf(event)
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
        pointerDown.x = point.x
        pointerDown.y = point.y
        if (
          pointerDown.dragging !== true &&
          (Math.abs(point.x - pointerDown.startX) > BOX_DRAG_THRESHOLD ||
            Math.abs(point.y - pointerDown.startY) > BOX_DRAG_THRESHOLD)
        ) {
          pointerDown.dragging = true
        }
        if (pointerDown.dragging === true) renderBoxOverlay()
      }
      const onPointerUp = (event) => {
        const start = pointerDown
        pointerDown = null
        hideBoxOverlay()
        try {
          root.releasePointerCapture?.(event?.pointerId)
        } catch {
          // 同上：没有指针捕获时忽略。
        }
        if (start === null || provider === null) return
        if (start.dragging === true) {
          // 用松手坐标结算：pointermove 的最后一帧可能还没到（快速拖拽）。
          const point = localPointOf(event)
          if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
            start.x = point.x
            start.y = point.y
          }
          applyBoxSelection(start, event)
          return
        }
        // 点选需要拾取器；没有拾取器时框选/树选中仍可用。
        if (picker === null) return
        const clientX = Number(event?.clientX)
        const clientY = Number(event?.clientY)
        if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return
        if (!picker.setFromClient(clientX, clientY)) return
        let hit = null
        try {
          hit = picker.pickProviders([provider])
        } catch (error) {
          console.warn('[bio-plugin-bim] 拾取失败', error)
          return
        }
        const toggle = event?.metaKey === true || event?.ctrlKey === true
        const add = event?.shiftKey === true
        if (hit === null) {
          // 空白单击清除选择；带修饰键时不误清（用户可能在做加选/减选）。
          if (!toggle && !add) store.clearSelection()
          return
        }
        const id = hit.selection?.id
        if (id === undefined || id === null) return
        if (toggle) store.selectElements([String(id)], { mode: 'toggle' })
        else if (add) store.selectElements([String(id)], { mode: 'add' })
        else void store.selectElement(String(id))
      }
      const onPointerCancel = () => {
        pointerDown = null
        hideBoxOverlay()
      }
      root.addEventListener('pointerdown', onPointerDown)
      root.addEventListener('pointermove', onPointerMove)
      root.addEventListener('pointerup', onPointerUp)
      root.addEventListener('pointercancel', onPointerCancel)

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
        root.removeEventListener('pointerdown', onPointerDown)
        root.removeEventListener('pointermove', onPointerMove)
        root.removeEventListener('pointerup', onPointerUp)
        root.removeEventListener('pointercancel', onPointerCancel)
        picker?.dispose?.()
        picker = null
        disposeMouseControls()
        unsubscribe()
        unregisterViewport()
        if (host !== null) {
          try {
            if (provider !== null) {
              host.removeSceneProvider(BIM_SCENE_PROVIDER_ID)
              if (typeof host.removePickProvider === 'function') {
                host.removePickProvider(BIM_SCENE_PROVIDER_ID)
              }
            }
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
  // 复用纯逻辑，避免"状态条数出来的可见数和视口实际过滤规则"两套实现。
  return visibleElementCount(state.index, {
    hiddenStoreys: state.hiddenStoreys,
    hiddenElements: state.hiddenElements,
    soloStoreyId: state.soloStoreyId,
    isolatedId: state.isolatedId,
  })
}
