/**
 * 主视口面板（**多链接**）：three 场景 + 每链接一个 BIM `SceneProvider`。
 *
 * 视口宿主由 `@building-in-one/bio-viewport` 提供（import map 已映射）；如果
 * profile 装了 `bio-plugin-viewport`，优先用它的全局注册表
 * `globalThis.__bioViewport3d`（DPR/循环策略与其它专业一致），否则直接
 * `createViewportHost`（库可用即可的回退，与结构视口同一策略）。
 *
 * ## 多链接的实现口径
 *
 * - **一个链接一个 provider**：每链接的 pages/mesh/高亮/楼层过滤都在自己的
 *   provider 里，互不影响；链接级可见性就是 `provider.setVisible()` 改
 *   group.visible。
 * - **拾取取最近**：`pickProviders([provider])` 返回的是"该 provider 内最近的
 *   命中"，跨链接再按 `hit.distance` 取最小。命中结果带 `linkId`，选择写进
 *   `(linkId, elementId)`。
 * - **框选跨链接**：候选 id 用 `linkId\u0000elementId` 复合键喂给纯逻辑
 *   `selectElementsInBox`，再按链接拆回项目 store。
 * - **缩放**：`visibleBounds()` 合并所有可见 provider；隐藏链接不参与。
 *
 * 本文件**不处理 IFC 解析**：chunk 由链接会话 store 通过 `/api/ifc/*?link=`
 * 拉好，`scene-provider.js` 只负责把 typed array 塞进 BufferGeometry。
 */

import { t } from './i18n.js'
import * as THREE from 'three'
import {
  DEFAULT_SECTION_COLORS,
  createMenuSlot,
  createPicker,
  createViewportBackgroundController,
  createViewportHost,
  readViewportBackgroundPreference,
  subscribeViewportBackgroundPreference,
  viewportBackgroundTone,
} from '@building-in-one/bio-viewport'

import {
  boxCorners,
  boxSelectMode,
  normalizeScreenBox,
  selectElementsInBox,
} from './box-select.js'
import { createEl, injectPanelStyles } from './dom.js'
import { linkTransformKey } from './link-transform.js'
import { elementLabel, formatElapsed, selectionKey, splitSelectionKey } from '@building-in-one/bio-bim-view'
import { applyRhinoMouseControls } from './mouse-controls.js'
import { createBimSceneProvider, BIM_SCENE_PROVIDER_ID } from './scene-provider.js'
import {
  formatSectionCut,
  normalizeSectionCut,
  sectionCutDebug,
} from './section-cut.js'
import { selectionBoxModeLabel, selectionText } from './selection-messages.js'
import { createViewportSection } from './viewport-section.js'
import { viewMenuFor } from './viewport-menu.js'

export const VIEWPORT_PANEL_ID = 'bio-plugin-bim.viewport'

/** 背景色兜底（优先读宿主 `--bio-bg`；无主题变量时用这个数值）。 */
const BACKGROUND_FALLBACK = 0x0d1218
const GRID_MAJOR_FALLBACK = 0x2a3a49
const GRID_MINOR_FALLBACK = 0x1a2630

/** 选中高亮兜底色（`--bio-warn` 的深色主题值；token 缺失时使用）。 */
const HIGHLIGHT_FALLBACK = 0xffb454

/** 左键位移超过 4 CSS px 才算框选，否则仍按点选处理（与旧点选阈值一致）。 */
const BOX_DRAG_THRESHOLD = 4

/** 每链接 provider 的注册 id（宿主按 id 去重，必须全局唯一）。 */
export function linkProviderId(linkId) {
  return `${BIM_SCENE_PROVIDER_ID}:${linkId}`
}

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
 * @param {ReturnType<import('./project-store.js').createProjectStore>} store
 * @param {{ injectStylesOnce?: Function, notify?: Function }} api
 */
export function createViewportPanel(store, api) {
  return {
    id: VIEWPORT_PANEL_ID,
    title: t("bim.bim-viewport"),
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
      empty.textContent = t("bim.there-are-no-ifc-links-in-the-project-yet-use-2")
      const hint = createEl(doc, 'div', 'bio-bim-hint', t("bim.use-start-import-ifc-to-add-a-model-by-path"))
      root.append(canvasHost, status, empty, hint)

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
      // 共享右键菜单槽：只负责定位/显隐，菜单项由视口按「当前动作」重建。
      const contextMenu = createMenuSlot({
        parent: root,
        document: doc,
        className: 'bio-vcontext-menu bio-bim-context-menu',
      })
      container.append(root)

      let host = null
      /** 视口背景控制器（用户级偏好）；宿主创建失败时保持 null。 */
      let backgroundController = null
      /** 背景偏好订阅注销函数；与 controller 同生命周期。 */
      let unsubscribeBackground = () => {}
      /** 剖切句柄（M2）：状态 → 模型材质 clippingPlanes + 剖切面示意。 */
      let viewportSection = null
      /** 上次应用的剖切签名（避免选择/高亮 tick 重复写材质）。 */
      let lastSectionKey = null
      /**
       * 建页完成后的状态条刷新入口（见 createProvider 的 onUpdate）。
       *
       * `renderOverlay` 定义在下面的 try 块里，作用域上不能从 provider 创建处
       * 直接引用；用一个外层可写引用把两者接起来。
       */
      let refreshOverlay = () => {}
      /** linkId → provider（一个链接一组 pages/mesh）。 */
      const providers = new Map()
      /** linkId → 上次入场景的几何身份（页前缀/索引），避免重复重建。 */
      const lastGeometry = new Map()
      /** linkId → 上次应用的坐标对齐签名（避免每个状态 tick 重设 group）。 */
      const lastTransforms = new Map()
      let picker = null
      let unsubscribe = () => {}
      let unregisterViewport = () => {}
      let disposeMouseControls = () => {}
      let fitted = false

      /** 画布在客户端坐标里的矩形（框选/投影共用同一个基准）。 */
      const canvasRect = () => {
        const element = host?.domElement ?? canvasHost
        return element.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 0, height: 0 }
      }

      const visibleProviders = () => {
        const list = []
        for (const [linkId, provider] of providers) {
          if (store.linkVisible(linkId) === false) continue
          list.push([linkId, provider])
        }
        return list
      }

      // ── provider 生命周期 ─────────────────────────────────────

      function createProvider(link) {
        const provider = createBimSceneProvider({
          id: linkProviderId(link.id),
          // getView 每次调用时从项目 store 取最新过滤状态：provider 不需要
          // 在创建时捕获一份会过期的快照。
          getView: () => store.getLinkView(link.id),
          // 高亮色跟主题 token 走：浅色主题下 `--bio-warn` 是深一档的赭黄，
          // 仍能在浅背景上辨认；无 token 时 provider 内部回退 #ffb454。
          highlightColor: readTokenColor(root, '--bio-warn', HIGHLIGHT_FALLBACK),
          // 分帧建页完成后刷新状态条/空态：几何入场景不再是 store 事件，
          // 没有这个回调时"打开项目"会停在"没有可显示的三角网格"。
          onUpdate: () => refreshOverlay(),
          // 新链接的共享材质首次建页时立即继承当前剖切；之后新页共用该材质，
          // 自动继承（见 scene-provider 的 ensureMaterial/materials）。
          onMaterial: (material) => {
            viewportSection?.attach(material)
          },
          // 三角预算与 store 共用同一口径：超限时 provider 把页面降级为
          // 包围盒，状态条据 provider.stats() 如实显示。
          ...(typeof store.getGeometryTriangleBudget === 'function'
            ? { triangleBudget: store.getGeometryTriangleBudget() }
            : {}),
        })
        try {
          host.addSceneProvider(provider)
          // 合并页后拾取走 provider 的 faceIndex → elementId 映射；同一个对象
          // 在宿主里分别登记为 scene provider / pick provider（两类注册表独立）。
          if (typeof host.addPickProvider === 'function') host.addPickProvider(provider)
        } catch (error) {
          console.warn('[bio-plugin-bim] 注册链接视口失败', error)
        }
        providers.set(link.id, provider)
        lastGeometry.set(link.id, { pages: null, chunks: null, index: null })
        return provider
      }

      function disposeProvider(linkId) {
        const provider = providers.get(linkId)
        if (provider === undefined) return
        providers.delete(linkId)
        lastGeometry.delete(linkId)
        lastTransforms.delete(linkId)
        try {
          host?.removeSceneProvider?.(provider.id)
          if (typeof host?.removePickProvider === 'function') host.removePickProvider(provider.id)
        } catch (error) {
          console.warn('[bio-plugin-bim] 释放链接视口失败', error)
        }
      }

      /**
       * 把项目状态同步到场景：增删 provider、增量喂几何、应用过滤/高亮。
       *
       * 几何只在前缀身份或索引变化时入场景（store 每页都给"旧页前缀 + 新页"
       * 新数组），避免选择/隐藏触发的 emit 重放整份几何。
       */
      function syncProviders(state) {
        if (host === null) return false
        const present = new Set(state.links.map((link) => link.id))
        for (const linkId of [...providers.keys()]) {
          if (!present.has(linkId)) disposeProvider(linkId)
        }
        let geometryArrived = false
        for (const link of state.links) {
          let provider = providers.get(link.id)
          if (provider === undefined) provider = createProvider(link)
          provider.setVisible(link.visible !== false)
          // 按属性着色（M2）：每链接一份规则/颜色映射；null = 默认类型着色。
          // 先于几何喂入调用，新到页在 buildPage 时直接按当前模式上色。
          provider.setPropertyColorMode(link.colorByProperty ?? null)

          // 坐标对齐：只写 provider 的 group 变换，不重建几何、不烘焙顶点。
          // 用稳定签名比较（项目 store 每次 commit 都新建 transform 对象）。
          const transformKey = linkTransformKey(link.transform)
          if (lastTransforms.get(link.id) !== transformKey) {
            provider.setTransform(link.transform ?? null)
            lastTransforms.set(link.id, transformKey)
          }

          const pages = Array.isArray(link.pages) ? link.pages : []
          // 格式一旦判定为 BIFC2 就走 setPages，即使当前 pages 为空（例如
          // 所有楼层被隐藏后 LRU 释放）：否则会误走 setModel 把 provider
          // 重置成 v1 路径，重新显示时多一次整模型重建。
          const isV2 = link.geometry?.format === 'BIFC2'
          const previous = lastGeometry.get(link.id) ?? { pages: null, chunks: null, index: null }
          if (isV2) {
            if (pages !== previous.pages || link.index !== previous.index) {
              provider.setPages(pages, link.index)
              lastGeometry.set(link.id, { pages, chunks: null, index: link.index })
              geometryArrived = true
            }
          } else if (link.chunks !== previous.chunks || link.index !== previous.index) {
            provider.setModel(link.chunks, link.index)
            lastGeometry.set(link.id, { pages: null, chunks: link.chunks, index: link.index })
            if (link.chunks.length > 0) geometryArrived = true
          }
          provider.applyView(store.getLinkView(link.id), link.index)
          provider.applyHighlight(link.selectedIds)
        }
        return geometryArrived
      }

      // ── 缩放 / 相机 ───────────────────────────────────────────

      /** 所有可见链接的几何包围盒合并（没有可见几何返回 null）。 */
      function visibleBounds() {
        const box = new THREE.Box3()
        let any = false
        for (const [, provider] of visibleProviders()) {
          const bounds = provider.visibleBounds()
          if (bounds === null) continue
          box.union(bounds)
          any = true
        }
        return any ? box : null
      }

      const fit = () => {
        if (host === null || providers.size === 0) {
          api?.notify?.(t("bim.the-viewport-is-not-ready-cannot-zoom-to-all-yet"), 'warn')
          return false
        }
        // `visibleBounds()` = 合并所有可见链接后的单个 Box3；`bounds()` 是拾取
        // 粗筛的页级 AABB 数组，不能拿来 fit。
        const box = visibleBounds()
        if (box === null) {
          api?.notify?.(t("bim.no-visible-geometry-to-zoom-to-it-may-be"), 'warn')
          return false
        }
        try {
          host.resize()
          host.fit(box, { animate: true, margin: 1.35 })
          return true
        } catch (error) {
          api?.notify?.(t("bim.zoom-to-all-failed-0", { 0: error instanceof Error ? error.message : String(error) }), 'error')
          return false
        }
      }

      /**
       * 缩放到指定链接的指定构件（「缩放到选择」）。
       *
       * 用 provider 缓存的 chunk 包围盒，不重新扫顶点；`margin` 与全模型
       * 一致（1.35），保证构件完整落在画面内而不是贴边。
       */
      const fitElement = (linkId, elementId) => {
        const provider = providers.get(linkId)
        if (host === null || provider === undefined) {
          api?.notify?.(t("bim.the-viewport-is-not-ready-cannot-zoom-to-the"), 'warn')
          return false
        }
        const box = typeof provider.elementBounds === 'function'
          ? provider.elementBounds(elementId)
          : null
        if (box === null) {
          api?.notify?.(t("bim.the-selected-elements-have-no-geometry-to-zoom"), 'warn')
          return false
        }
        try {
          host.resize()
          host.fit(box, { animate: true, margin: 1.35 })
          return true
        } catch (error) {
          api?.notify?.(t("bim.zoom-to-selection-failed-0", { 0: error instanceof Error ? error.message : String(error) }), 'error')
          return false
        }
      }

      /** 相机姿态快照（项目文档的 `view.camera`）。 */
      const getCamera = () => {
        if (host === null) return null
        const position = host.camera?.position
        const target = host.controls?.target
        if (
          position === null || position === undefined ||
          target === null || target === undefined ||
          typeof position.toArray !== 'function' || typeof target.toArray !== 'function'
        ) {
          return null
        }
        return { position: position.toArray(), target: target.toArray() }
      }

      /**
       * 相机飞向一个世界坐标点（碰撞结果定位）。
       *
       * 保持当前视线方向，只把 target 移到点上并把距离钳到 2–30 m：碰撞点
       * 落在某个构件上，保持太远会让用户看不清是哪两个构件撞了；太近又会
       * 钻进构件内部。
       */
      const focusPoint = (point, options = {}) => {
        if (host === null) return false
        if (!Array.isArray(point) || point.length < 3) return false
        const x = Number(point[0])
        const y = Number(point[1])
        const z = Number(point[2])
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false
        try {
          const target = new THREE.Vector3(x, y, z)
          const camera = host.camera
          const controls = host.controls
          const offset = new THREE.Vector3()
          if (camera !== null && camera !== undefined) {
            const anchor = controls?.target ?? target
            offset.subVectors(camera.position, anchor)
          }
          if (offset.lengthSq() < 1e-9) offset.set(1, 1, 1)
          const current = offset.length()
          const wanted = Number.isFinite(options.distance)
            ? Math.max(0.1, Number(options.distance))
            : Math.min(Math.max(current, 2), 30)
          offset.normalize().multiplyScalar(wanted)
          camera?.position?.copy?.(target.clone().add(offset))
          controls?.target?.copy?.(target)
          controls?.update?.()
          camera?.updateMatrixWorld?.()
          host.requestRender?.()
          return true
        } catch (error) {
          console.warn('[bio-plugin-bim] 相机定位失败', error)
          return false
        }
      }

      /** 恢复项目文档里的相机姿态（打开项目后调用）。 */
      const applyCamera = (camera) => {
        if (host === null || camera === null || camera === undefined) return false
        if (!Array.isArray(camera.position) || !Array.isArray(camera.target)) return false
        try {
          host.camera.position.fromArray(camera.position)
          host.controls?.target?.fromArray?.(camera.target)
          host.controls?.update?.()
          host.camera.updateMatrixWorld()
          host.requestRender?.()
          return true
        } catch (error) {
          console.warn('[bio-plugin-bim] 恢复相机失败', error)
          return false
        }
      }

      /**
       * 构件包围盒中心 → 客户端坐标（Playwright 点选/框选定位用）。
       *
       * 真实用户看屏幕点；验收脚本没有"眼睛"，只能拿同一套相机矩阵把构件
       * 投影回来。相机背后的点返回 `null`，不返回一个"镜像"坐标。
       */
      const elementScreenPoint = (linkId, elementId) => {
        const provider = providers.get(linkId)
        if (host === null || provider === undefined) return null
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

      // ── 拾取 / 框选 ──────────────────────────────────────────
      //
      // 一次左键手势只有两种归宿：位移 ≤4px 是点选，>4px 是框选。状态都放在
      // `pointerDown` 上，pointerup 一次结算；不在 pointermove 里改变选择，
      // 避免拖动过程中反复 emit 让属性面板闪。
      let pointerDown = null
      let rightDragActive = false

      /**
       * 跨链接拾取最近命中。
       *
       * `pickProviders([provider])` 在 provider 内部已经按距离排序；跨链接
       * 再比一次 `hit.distance`（three 的命中距离，世界单位）。隐藏的链接
       * 不参与拾取，否则会点到看不见的构件。
       */
      const pickAcrossLinks = () => {
        if (picker === null) return null
        let best = null
        for (const [linkId, provider] of visibleProviders()) {
          let hit = null
          try {
            hit = picker.pickProviders([provider])
          } catch (error) {
            console.warn('[bio-plugin-bim] 拾取失败', error)
            continue
          }
          if (hit === null) continue
          const distance = Number.isFinite(hit.hit?.distance) ? hit.hit.distance : Infinity
          if (best === null || distance < best.distance) best = { linkId, hit, distance }
        }
        return best
      }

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
       * 次投影，不分配 `Vector3`，也不会触发 three 的逐点矩阵更新。候选 id
       * 是跨链接复合键，投影结果原样带回。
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
            id: candidate.id,
            points: corners.map(project),
          })
        }
        return projected
      }

      /** 跨链接框选候选：每链接 provider 给逐构件世界 AABB。 */
      const boxCandidates = () => {
        const candidates = []
        for (const [linkId, provider] of visibleProviders()) {
          const list = typeof provider.boxCandidates === 'function' ? provider.boxCandidates() : []
          for (const candidate of list) {
            candidates.push({
              id: selectionKey(linkId, candidate.elementId),
              min: candidate.min,
              max: candidate.max,
            })
          }
        }
        return candidates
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
        if (providers.size === 0) return
        const box = normalizeScreenBox(
          { x: start.startX, y: start.startY },
          { x: start.x, y: start.y },
        )
        if (box === null) return
        const mode = boxSelectMode(start.startX, start.x)
        const startedAt = globalThis.performance?.now?.() ?? Date.now()
        const projected = projectCandidates(boxCandidates())
        const keys = selectElementsInBox(projected, box, mode)
        const items = []
        for (const key of keys) {
          const split = splitSelectionKey(key)
          if (split !== null) items.push({ linkId: split.linkId, elementId: split.elementId })
        }
        const selectionMode = event?.metaKey === true || event?.ctrlKey === true
          ? 'toggle'
          : event?.shiftKey === true
            ? 'add'
            : 'replace'
        store.selectElements(items, { mode: selectionMode })
        const ms = (globalThis.performance?.now?.() ?? Date.now()) - startedAt
        const modeLabel = selectionBoxModeLabel(mode, { doc })
        root.dataset.bimBoxMode = mode
        root.dataset.bimBoxCount = String(items.length)
        root.dataset.bimBoxMs = ms.toFixed(1)
        if (items.length === 0) {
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
            { mode: modeLabel, count: items.length },
            { doc },
          ),
          'info',
        )
      }

      /** Playwright/现场排查用：相机、选择、每链接高亮与几何状态。 */
      const debugViewport = () => {
        const state = store.getState()
        const cut = normalizeSectionCut(state.section)
        const primaryLinkId = state.selection?.primaryLinkId ?? null
        const primaryElementId = state.selection?.primaryElementId ?? null
        const provider = primaryLinkId === null ? null : providers.get(primaryLinkId) ?? null
        const box = provider !== null && primaryElementId !== null &&
            typeof provider.elementBounds === 'function'
          ? provider.elementBounds(primaryElementId)
          : null
        return {
          camera: host?.camera?.position?.toArray?.() ?? null,
          target: host?.controls?.target?.toArray?.() ?? null,
          distance: host?.camera !== null && host?.camera !== undefined &&
            host?.controls !== null && host?.controls !== undefined
            ? host.camera.position.distanceTo(host.controls.target)
            : null,
          mouseButtons: host?.controls?.mouseButtons ?? null,
          selection: {
            count: state.selection?.entries?.length ?? 0,
            primaryLinkId,
            primaryElementId,
          },
          links: state.links.map((link) => ({
            id: link.id,
            displayName: link.displayName,
            visible: link.visible !== false,
            pages: Array.isArray(link.pages) ? link.pages.length : 0,
            chunks: Array.isArray(link.chunks) ? link.chunks.length : 0,
            geometryLoading: link.geometry?.loading === true,
            // 大模型策略（M2）：惰性模式/预算/降级与已释放楼层，验收脚本可直接读。
            geometryMode: link.geometry?.mode ?? null,
            geometryDegraded: link.geometry?.degraded === true,
            geometryBudget: link.geometry?.budget ?? null,
            loadedStoreys: Array.isArray(link.geometry?.loadedStoreys)
              ? [...link.geometry.loadedStoreys]
              : [],
            evictedStoreys: Array.isArray(link.geometry?.evictedStoreys)
              ? [...link.geometry.evictedStoreys]
              : [],
            selected: Array.isArray(link.selectedIds) ? link.selectedIds.length : 0,
            colorRule: link.colorByProperty === null || link.colorByProperty === undefined
              ? null
              : {
                  propertySet: link.colorByProperty.propertySet,
                  propertyName: link.colorByProperty.propertyName,
                  counts: link.colorByProperty.counts,
                },
            // 坐标对齐（M2）：验收脚本据此确认变换已进 provider。
            transform: link.transform ?? null,
            providerTransform: typeof providers.get(link.id)?.getTransform === 'function'
              ? providers.get(link.id).getTransform()
              : null,
          })),
          selectedBounds: box === null || box === undefined
            ? null
            : {
                min: box.min.toArray(),
                max: box.max.toArray(),
                center: box.getCenter(new THREE.Vector3()).toArray(),
              },
          providers: [...providers].map(([linkId, item]) => ({
            linkId,
            ...(typeof item.stats === 'function' ? item.stats() : {}),
          })),
          // 高亮走顶点色，这里给出"真正涂亮的构件/颜色"给验收断言。
          highlight: [...providers].map(([linkId, item]) => ({
            linkId,
            ...(typeof item.highlightStats === 'function' ? item.highlightStats() : {}),
          })),
          // 剖切（M2）：领域状态 + 内核诊断（裁剪面数量/挂载材质数/示意面）。
          section: viewportSection === null
            ? null
            : {
                ...sectionCutDebug(cut, viewportSection.info()),
                localClippingEnabled: host?.renderer?.localClippingEnabled === true,
              },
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
        /**
         * 视口背景（用户级偏好）：default 跟随界面主题 `--bio-bg`（现状），
         * 自定义时用全局纯色覆盖。tone 按**实际底色**亮度给，浅色画布下
         * 状态标签/提示不会糊在浅底上；只改背景，不重建 IFC 场景。
         */
        const currentDefaultBackground = () => tokenColor(root, '--bio-bg', BACKGROUND_FALLBACK)
        const currentDefaultBackgroundCss = () => {
          const background = currentDefaultBackground()
          return typeof background === 'string' && background !== ''
            ? background
            : `#${BACKGROUND_FALLBACK.toString(16).padStart(6, '0')}`
        }
        backgroundController = createViewportBackgroundController({
          scene: host.scene,
          renderer: host.renderer ?? null,
          container: root,
          root,
          defaults: {
            createSceneBackground: () =>
              new THREE.Color(tokenColor(root, '--bio-bg', BACKGROUND_FALLBACK)),
            get clearColor() {
              return currentDefaultBackground()
            },
            get cssBackground() {
              return currentDefaultBackgroundCss()
            },
            get tone() {
              return viewportBackgroundTone(
                `#${readTokenColor(root, '--bio-bg', BACKGROUND_FALLBACK)
                  .toString(16)
                  .padStart(6, '0')}`,
              )
            },
          },
          requestRender: () => host?.requestRender?.(),
        })
        backgroundController.apply(readViewportBackgroundPreference())
        unsubscribeBackground = subscribeViewportBackgroundPreference((preference) => {
          backgroundController?.apply(preference)
        })
        // 逐材质 clippingPlanes 只有打开 renderer.localClippingEnabled 才生效；
        // 刻意不用 renderer.clippingPlanes：网格/灯光/剖切面示意等辅助对象
        // 不应被一起裁掉（与 CAD3D 的视口约定一致）。
        if (host.renderer !== undefined && host.renderer !== null) {
          host.renderer.localClippingEnabled = true
        }

        // Rhino 式鼠标：左键留给选择，右键旋转、中键平移、滚轮缩放；同时
        // 拦住浏览器原生右键菜单。右键未拖动时由 pointerup 弹出自定义视图菜单。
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

        viewportSection = createViewportSection({
          scene: host.scene,
          providers,
          helper: true,
          // 示意面颜色跟随主题 token；token 缺失时用内核既有缺省色。
          colors: {
            surface: readTokenColor(root, '--bio-accent', DEFAULT_SECTION_COLORS.surface),
            border: readTokenColor(root, '--bio-warn', DEFAULT_SECTION_COLORS.border),
          },
        })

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
          root,
          fitAll: fit,
          fitElement,
          getCamera,
          applyCamera,
          focusPoint,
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
              if (visibleBounds() === null) {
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

        /**
         * 状态条 + 空态。`fmt` 数字只来自 store 快照与 provider 统计，
         * 不在面板里重算可见性（与树/功能区同一个口径）。
         */
        const renderOverlay = (state) => {
          const links = state.links
          const loadingLinks = links.filter((link) => link.geometry?.loading === true).length
          let pages = 0
          let triangles = 0
          let meshes = 0
          let sourceTriangles = 0
          let anyDegraded = false
          for (const link of links) {
            pages += Array.isArray(link.pages) ? link.pages.length : 0
          }
          for (const [, provider] of providers) {
            const stats = provider.stats()
            triangles += stats.triangles
            meshes += stats.meshes
            sourceTriangles += stats.sourceTriangles ?? stats.triangles ?? 0
            if (stats.degraded === true) anyDegraded = true
          }
          // v2 的 chunk 计数在 meta 里（store 已累计），不是 pages.length。
          let loadedChunks = 0
          for (const link of links) {
            loadedChunks += link.geometry?.loadedChunks ?? (Array.isArray(link.chunks) ? link.chunks.length : 0)
          }
          const hasGeometry = meshes > 0
          const elapsed = links
            .map((link) => formatElapsed(link.geometry?.stats?.elapsedMs ?? link.geometry?.elapsedMs))
            .filter((text) => text !== '')
            .at(-1)
          const primary = state.selection?.primaryElement ?? null
          const primaryLink = links.find((link) => link.id === state.selection?.primaryLinkId) ?? null

          const clashCount = Array.isArray(state.clashes) ? state.clashes.length : 0
          const cut = normalizeSectionCut(state.section)
          const colorLinks = links.filter(
            (link) => link.colorByProperty !== null && link.colorByProperty !== undefined,
          )
          const firstColorRule = colorLinks[0]?.colorByProperty ?? null

          let text = ''
          if (state.status === 'opening') text = t("bim.opening-project")
          else if (loadingLinks > 0 && !hasGeometry) {
            text = t("bim.loading-geometry-0-1-links-2-chunks", { 0: loadingLinks, 1: links.length, 2: loadedChunks })
          } else if (hasGeometry) {
            const pageText = pages > 0 ? t("bim.0-pages", { 0: pages }) : ''
            text = t("bim.geometry-0-1-chunks-2-triangles", { 0: pageText, 1: loadedChunks, 2: triangles }) +
              t("bim.0-links-1-elements-visible", { 0: links.length, 1: state.visibleCount }) +
              (elapsed === '' ? '' : t("bim.first-triangulation-0", { 0: elapsed }))
            if (primary !== null && primaryLink !== null) {
              text += t("bim.selected-0-1", { 0: primaryLink.displayName, 1: elementLabel(primary) })
            }
            if (anyDegraded) {
              text += t("bim.triangle-budget-exceeded-fell-back-to-bounding", { 0: sourceTriangles })
            }
            if (loadingLinks > 0) text += t("bim.0-links-still-loading", { 0: loadingLinks })
          } else if (links.length > 0 && state.status !== 'loading') {
            text = t("bim.these-links-have-no-triangle-mesh-to-display-yet")
          }
          // 状态条上带碰撞计数（M3）：结果面板在底部，状态条是抬头就能看到的
          // 那一个数；空结果不占位。
          if (clashCount > 0) text += t("bim.0-clash-results-1", { 0: text === '' ? '' : ' · ', 1: clashCount })
          // 剖切开启时在状态条报当前状态（方向/偏移/翻转），关闭不占位。
          if (cut.enabled) text += `${text === '' ? '' : ' · '}${formatSectionCut(cut)}`
          // 当前着色规则常驻状态条（对话框关闭后仍能确认颜色规则）。
          if (firstColorRule !== null) {
            const rule = `${firstColorRule.propertySet} / ${firstColorRule.propertyName}`
            const suffix = colorLinks.length > 1 ? t("bim.0-links-2", { 0: colorLinks.length }) : ''
            text += t("bim.0-colored-by-property-1-2", { 0: text === '' ? '' : ' · ', 1: rule, 2: suffix })
          }
          if (links.some((link) => link.colorByPropertyLoading === true)) {
            text += t("bim.0-loading-property-values", { 0: text === '' ? '' : ' · ' })
          }
          status.textContent = text
          status.style.setProperty('display', text === '' ? 'none' : '')
          root.dataset.bimChunks = String(loadedChunks)
          root.dataset.bimPages = String(pages)
          root.dataset.bimTriangles = String(triangles)
          root.dataset.bimSourceTriangles = String(sourceTriangles)
          root.dataset.bimDegraded = anyDegraded ? 'true' : 'false'
          root.dataset.bimMeshes = String(meshes)
          root.dataset.bimStatus = text
          root.dataset.bimLinks = String(links.length)
          root.dataset.bimSelected = String(state.selection?.entries?.length ?? 0)
          root.dataset.bimClashes = String(clashCount)
          root.dataset.bimColorRule = firstColorRule === null
            ? ''
            : `${firstColorRule.propertySet} / ${firstColorRule.propertyName}`
          root.dataset.bimColoredLinks = String(colorLinks.length)
          root.dataset.bimSelectionLink = primaryLink?.id ?? ''
          root.dataset.bimSection = cut.enabled ? 'on' : 'off'
          root.dataset.bimSectionAxis = cut.axis
          root.dataset.bimSectionOffset = String(cut.offset)
          root.dataset.bimSectionFlipped = cut.flipped ? '1' : '0'
          root.dataset.bimSectionText = formatSectionCut(cut)

          let showEmpty = false
          if (links.length === 0) {
            showEmpty = true
            empty.textContent = t("bim.there-are-no-ifc-links-in-the-project-yet-use-2")
          } else if (!hasGeometry && loadingLinks > 0) {
            showEmpty = true
            empty.textContent = t("bim.loading-geometry")
          } else if (!hasGeometry && state.status !== 'loading') {
            const failed = links.filter((link) => link.status === 'error')
            showEmpty = true
            empty.textContent = failed.length > 0
              ? t("bim.link-geometry-failed-to-load-0", { 0: failed[0].error?.message ?? t('bim.unknown-reason') })
              : t("bim.these-links-have-no-triangle-mesh-to-display")
          }
          empty.style.setProperty('display', showEmpty ? 'flex' : 'none')
        }

        // provider 的分帧建页不经过 store commit，靠这个回调刷新状态条/空态。
        refreshOverlay = () => renderOverlay(store.getState())

        /**
         * 把项目 store 的剖切状态应用到视口。
         *
         * 状态签名没变就跳过：选择/高亮/加载进度 tick 不应该反复重写材质。
         * 新链接材质由 createProvider 的 onMaterial 继承；这里负责已有材质的
         * 开关/换向/偏移/翻转与清理。
         */
        const applySectionState = (raw) => {
          if (viewportSection === null) return
          const cut = normalizeSectionCut(raw)
          const key = `${cut.enabled ? 1 : 0}|${cut.axis}|${cut.offset}|${cut.flipped ? 1 : 0}`
          if (key === lastSectionKey) return
          lastSectionKey = key
          try {
            viewportSection.apply(cut)
            host.requestRender?.()
          } catch (error) {
            console.warn('[bio-plugin-bim] 应用剖切失败', error)
          }
        }

        const onState = (state) => {
          if (syncProviders(state)) scheduleFirstFit()
          renderOverlay(state)
          applySectionState(state.section)
        }

        unsubscribe = store.subscribe(onState)
        onState(store.getState())
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        empty.textContent = t("bim.cannot-create-the-3d-viewport-0", { 0: message })
        empty.style.setProperty('display', 'flex')
        status.textContent = t("bim.the-3d-viewport-is-unavailable-the-model-tree")
        root.dataset.bimStatus = status.textContent
        api?.notify?.(t("bim.the-3d-viewport-is-unavailable-0", { 0: message }), 'error')
      }

      const localPointOf = (event) => {
        const rect = canvasRect()
        return {
          x: Number(event?.clientX) - rect.left,
          y: Number(event?.clientY) - rect.top,
        }
      }
      const hideContextMenu = () => {
        contextMenu.hide()
      }
      const runViewMenuAction = (action) => {
        if (action === 'invert-selection') {
          // 先检查当前是否有可见构件；全选后反选得到 0 个选中是合法操作，不能误报「当前没有可见构件」（ADR-0083 P2-7）。
          if (store.getVisibleElements().length === 0) {
            api?.notify?.(selectionText('selection.ribbon.noVisible', {}, { doc }), 'warn')
            return
          }
          const count = store.invertVisibleSelection()
          api?.notify?.(selectionText('selection.ribbon.inverted', { count }, { doc }), 'info')
          return
        }
        if (action === 'isolate-selection') {
          store.isolateSelected()
          return
        }
        if (action === 'hide-selected') {
          store.hideSelected()
          return
        }
        if (action === 'show-all') store.showAll()
      }
      const isViewActionDisabled = (action) => {
        const cur = store.getState()
        const hasSel = (cur.selection?.entries?.length ?? 0) > 0
        if (action === 'isolate-selection' || action === 'hide-selected') return !hasSel
        if (action === 'invert-selection') return store.getVisibleElements().length === 0
        return false
      }
      const buildContextMenu = () => {
        const menu = contextMenu.element
        menu.setAttribute?.('role', 'menu')
        menu.replaceChildren()
        for (const item of viewMenuFor()) {
          const button = doc.createElement('button')
          button.type = 'button'
          button.setAttribute?.('role', 'menuitem')
          button.className = 'bio-bim-menu-item'
          button.textContent = selectionText(item.labelKey, {}, { doc })
          button.dataset.action = item.action
          const disabled = isViewActionDisabled(item.action)
          button.disabled = disabled
          button.addEventListener('click', () => {
            if (button.disabled) return
            hideContextMenu()
            runViewMenuAction(item.action)
          })
          menu.append(button)
        }
      }
      /**
       * 右键点击（未拖拽）才弹菜单；拖拽仍由 OrbitControls 旋转。
       *
       * 位置先按指针坐标夹在视口内，再按实际菜单尺寸做底/右边回收，避免
       * 靠近窗口角落时菜单被 overflow:hidden 裁掉。
       */
      const showContextMenu = (event) => {
        buildContextMenu()
        const rect = root.getBoundingClientRect?.() ?? canvasRect()
        const pointX = Number(event?.clientX) - rect.left
        const pointY = Number(event?.clientY) - rect.top
        const x = Math.max(
          4,
          Math.min(Number.isFinite(pointX) ? pointX : 4, Math.max(4, rect.width - 172)),
        )
        const y = Math.max(
          4,
          Math.min(Number.isFinite(pointY) ? pointY : 4, Math.max(4, rect.height - 120)),
        )
        contextMenu.showAt(x, y)
        const bounds = contextMenu.element.getBoundingClientRect?.()
        if (bounds === undefined || bounds === null) return
        if (bounds.bottom > rect.bottom - 4) {
          contextMenu.element.style.setProperty('top', `${Math.max(4, rect.height - bounds.height - 4)}px`)
        }
        if (bounds.right > rect.right - 4) {
          contextMenu.element.style.setProperty('left', `${Math.max(4, rect.width - bounds.width - 4)}px`)
        }
      }
      const onPointerDown = (event) => {
        const button = typeof event?.button === 'number' ? event.button : 0
        if (button !== 0 && button !== 2) return
        hideContextMenu()
        if (providers.size === 0) return
        const point = localPointOf(event)
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
        rightDragActive = false
        pointerDown = {
          startX: point.x,
          startY: point.y,
          x: point.x,
          y: point.y,
          button,
          pointerId: event?.pointerId,
          dragging: false,
          shiftKey: event?.shiftKey === true,
          ctrlKey: event?.ctrlKey === true,
          metaKey: event?.metaKey === true,
        }
        if (button === 0) {
          // 捕获指针：拖出画布再松手也能结算，不会留下半截矩形。右键不抢捕获：
          // 右键拖拽的捕获与旋转由 OrbitControls 处理。
          try {
            root.setPointerCapture?.(event?.pointerId)
          } catch {
            // 假 DOM / 老浏览器没有指针捕获：不捕获也能用（只是拖出画布会丢 up）。
          }
        }
      }
      const onPointerMove = (event) => {
        if (pointerDown === null) return
        if (
          pointerDown.pointerId !== undefined &&
          event?.pointerId !== undefined &&
          event.pointerId !== pointerDown.pointerId
        ) {
          return
        }
        const point = localPointOf(event)
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
        pointerDown.x = point.x
        pointerDown.y = point.y
        if (pointerDown.button === 2) {
          if (
            rightDragActive !== true &&
            (Math.abs(point.x - pointerDown.startX) > BOX_DRAG_THRESHOLD ||
              Math.abs(point.y - pointerDown.startY) > BOX_DRAG_THRESHOLD)
          ) {
            rightDragActive = true
          }
          return
        }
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
        // 多按键/多指并存时只响应与 pointerDown 匹配的 pointerId 与 button，防止误触右键菜单（ADR-0083 P2-7）。
        if (start !== null) {
          if (
            start.pointerId !== undefined &&
            event?.pointerId !== undefined &&
            event.pointerId !== start.pointerId
          ) {
            return
          }
          if (typeof event?.button === 'number' && event.button !== start.button) {
            return
          }
        }
        pointerDown = null
        hideBoxOverlay()
        if (start !== null && start.button === 2) {
          const point = localPointOf(event)
          const dragged =
            rightDragActive ||
            (Number.isFinite(point.x) &&
              Number.isFinite(point.y) &&
              (Math.abs(point.x - start.startX) > BOX_DRAG_THRESHOLD ||
                Math.abs(point.y - start.startY) > BOX_DRAG_THRESHOLD))
          rightDragActive = false
          if (providers.size > 0 && !dragged) showContextMenu(event)
          return
        }
        try {
          root.releasePointerCapture?.(event?.pointerId)
        } catch {
          // 同上：没有指针捕获时忽略。
        }
        if (start === null || providers.size === 0) return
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
        const best = pickAcrossLinks()
        const toggle = event?.metaKey === true || event?.ctrlKey === true
        const add = event?.shiftKey === true
        if (best === null) {
          // 空白单击清除选择；带修饰键时不误清（用户可能在做加选/减选）。
          if (!toggle && !add) store.clearSelection()
          return
        }
        const id = best.hit.selection?.id
        if (id === undefined || id === null) return
        const item = { linkId: best.linkId, elementId: String(id) }
        if (toggle) store.selectElements([item], { mode: 'toggle' })
        else if (add) store.selectElements([item], { mode: 'add' })
        else void store.selectElement(best.linkId, String(id))
      }
      const onPointerCancel = () => {
        pointerDown = null
        rightDragActive = false
        hideBoxOverlay()
      }
      const onDocumentPointerDown = (event) => {
        if (!contextMenu.element.contains(event.target)) hideContextMenu()
      }
      const onDocumentKeyDown = (event) => {
        if (event.key === 'Escape') hideContextMenu()
      }
      const stopMenuPointer = (event) => {
        event.stopPropagation?.()
      }
      const onMenuContextMenu = (event) => {
        event.preventDefault?.()
        event.stopPropagation?.()
      }
      const onRootContextMenu = (event) => {
        // 统一在 root 层拦截浏览器原生右键菜单，避免 .bio-bim-viewport-empty 覆盖层漏出系统菜单（ADR-0083 P2-7）。
        event.preventDefault?.()
      }
      const onRootWheel = () => {
        hideContextMenu()
      }
      const onWindowReset = () => {
        pointerDown = null
        rightDragActive = false
        hideBoxOverlay()
        hideContextMenu()
      }
      const onMenuKeyDown = (event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const items = [...(contextMenu.element.querySelectorAll?.('button:not(:disabled)') ?? [])]
        if (items.length === 0) return
        event.preventDefault?.()
        const idx = items.indexOf(doc.activeElement)
        const next =
          event.key === 'ArrowDown'
            ? items[(idx + 1 + items.length) % items.length]
            : items[(idx - 1 + items.length) % items.length]
        next?.focus?.()
      }
      const win = doc.defaultView ?? globalThis
      contextMenu.element.addEventListener('pointerdown', stopMenuPointer)
      contextMenu.element.addEventListener('pointerup', stopMenuPointer)
      contextMenu.element.addEventListener('contextmenu', onMenuContextMenu)
      contextMenu.element.addEventListener('keydown', onMenuKeyDown)
      doc.addEventListener('pointerdown', onDocumentPointerDown, true)
      doc.addEventListener('keydown', onDocumentKeyDown)
      win?.addEventListener?.('resize', onWindowReset)
      win?.addEventListener?.('blur', onWindowReset)
      root.addEventListener('contextmenu', onRootContextMenu)
      root.addEventListener('wheel', onRootWheel, { passive: true })
      root.addEventListener('pointerdown', onPointerDown)
      root.addEventListener('pointermove', onPointerMove)
      root.addEventListener('pointerup', onPointerUp)
      root.addEventListener('pointercancel', onPointerCancel)

      return () => {
        root.removeEventListener('contextmenu', onRootContextMenu)
        root.removeEventListener('wheel', onRootWheel)
        root.removeEventListener('pointerdown', onPointerDown)
        root.removeEventListener('pointermove', onPointerMove)
        root.removeEventListener('pointerup', onPointerUp)
        root.removeEventListener('pointercancel', onPointerCancel)
        win?.removeEventListener?.('resize', onWindowReset)
        win?.removeEventListener?.('blur', onWindowReset)
        contextMenu.element.removeEventListener('pointerdown', stopMenuPointer)
        contextMenu.element.removeEventListener('pointerup', stopMenuPointer)
        contextMenu.element.removeEventListener('contextmenu', onMenuContextMenu)
        contextMenu.element.removeEventListener('keydown', onMenuKeyDown)
        doc.removeEventListener('pointerdown', onDocumentPointerDown, true)
        doc.removeEventListener('keydown', onDocumentKeyDown)
        contextMenu.destroy()
        picker?.dispose?.()
        picker = null
        disposeMouseControls()
        unsubscribe()
        unregisterViewport()
        // 背景偏好订阅与当前背景纹理先于宿主释放。
        unsubscribeBackground()
        backgroundController?.dispose()
        backgroundController = null
        // 先摘剖切（清材质 clippingPlanes、摘示意面），再释放 provider 材质。
        try {
          viewportSection?.dispose?.()
        } catch (error) {
          console.warn('[bio-plugin-bim] 释放剖切失败', error)
        }
        viewportSection = null
        lastSectionKey = null
        if (host !== null) {
          for (const linkId of [...providers.keys()]) disposeProvider(linkId)
          try {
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
