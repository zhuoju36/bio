/**
 * 三维 CAD 的**主屏视口**（three.js）。
 *
 * - Z 向上（平台坐标约定，与结构视口一致）；透视相机 + OrbitControls；
 * - 深色背景 + 环境光/方向光；工作平面网格由几何覆盖层（geo-viewport）按
 *   当前 CPlane 绘制，视口本身不再固定画世界 XY 网格；
 * - 左上角**真三维坐标轴 gizmo**（独立小场景 + 正交相机，随主相机旋转），
 *   与结构设计视图同尺寸/边距/配色。它画在同一个 WebGL 画布的第二个小视口里，
 *   不是 HTML/canvas 覆盖层，因此不会挡住主视口的鼠标事件；
 * - 只画会话里**内核返回的网格**：没有网格就空网格背景，不在客户端造几何；
 * - 内核未就绪时左上角说明原因（服务端原文），命令由功能区禁用；
 * - 按需渲染：OrbitControls `change`、尺寸变化、会话更新才画一帧。
 *
 * ## Phase 7（P353）：接入 `bio-viewport` 真实宿主 + provider
 *
 * renderer / scene / camera / OrbitControls / 渲染循环 / resize / DPR /
 * dispose / fit 归 `createViewportHost`；本文件只保留 CAD 领域内容：
 *
 *  - 实体/B-rep 结果网格的创建、材质、显示模式、剖切、选中高亮；
 *  - 拾取走内核 `Picker`（`PickProvider` 解析体/面号），不再自建 Raycaster；
 *  - 标准视图方向/`camera.up` 走内核相机预设（距离仍按 CAD 语义保持不变）；
 *  - 三个适配层 provider：`cad3d-bodies` / `cad3d-results`（Scene）、
 *    `cad3d-body`（Pick）、`cad3d-gizmo`（Overlay，主场景后的坐标轴 pass）。
 *
 * 旧路径（`?bioViewportHost=legacy` 或
 * `localStorage['bio.cad3d.viewportHost.v1']='legacy'`）整段保留：自建
 * renderer/loop，但拾取仍走内核 `Picker`、provider 由本文件手动 build/update/
 * render，两条路径共用同一份域逻辑。
 *
 * 几何覆盖层（`geo-viewport.js`）不感知宿主：它继续只读 `view.scene/camera/
 * renderer/domElement/controls/requestRender`，两条路径给的是同一组对象。
 */

import * as THREE from 'three'
import { OrbitControls } from '/vendor/jsm/controls/OrbitControls.js'
import {
  Picker,
  cameraPresetDirection,
  cameraPresetUp,
  createProviderOwnership,
  createSection,
  createViewportBackgroundController,
  createViewportHost,
  readViewportBackgroundPreference,
  saveViewportScreenshot,
  sectionPlaneFromDirection,
  subscribeViewportBackgroundPreference,
} from '@building-in-one/bio-viewport'

import { trianglesOfFaces } from './geo-brep-session.js'
import { createGizmo } from './geo-gizmo.js'
import {
  captureSceneMeshState,
  createGeoSceneMeshSource,
  diffSceneMeshState,
} from './geo-scene-mesh.js'
import { GIZMO_MARGIN, GIZMO_SIZE, gizmoLayout } from './gizmo-layout.js'
import { resolveViewportHostModeFromWindow } from './viewport-host-mode.js'
import {
  CAD3D_BODIES_PROVIDER_ID,
  CAD3D_GIZMO_PROVIDER_ID,
  CAD3D_PICK_PROVIDER_ID,
  CAD3D_RESULTS_PROVIDER_ID,
  createCad3dBodyPickProvider,
  createCad3dGizmoOverlayProvider,
  createCad3dSceneProvider,
} from './viewport-providers.js'

/**
 * 多个实体的区分色（线性 RGB；与深色背景对比足够，不依赖设计 token）。
 *
 * B-rep 结果复用同一套色系（按源实体取色），让"结果是哪个体的编辑"一眼可读；
 * 这里导出是为了不让结果层再抄一份配色。
 */
export const BODY_COLORS = [0x4cc2ff, 0xffb454, 0x7ee787, 0xff7b72, 0xb392f0, 0x58d6c3]

/** 选中高亮色（与 `--bio-warn` 同值；three 材质只吃数字）。 */
const SELECTED_COLOR = 0xffb454

/** 空场景的默认相机（与 fit 的复位口径一致）。 */
const DEFAULT_CAMERA = Object.freeze({ position: [5.5, -5.5, 4.5], target: [0, 0, 0.5] })

/**
 * 造主屏面板。
 *
 * @param {object} session `createSolidSession` 的返回值（subscribe/getState）
 * @param {{
 *   onViewChange?: (view: object|null) => void,
 *   onBodyPick?: (hit: {bodyId:any,faceId:number|null,triangleIndex:number|null,distance:number}|null, modifiers:{additive:boolean,facePick:boolean})=>void,
 *   brepSession?: {subscribe?:Function,state?:Function,get?:Function},
 *   viewportService?: {attachHost?:Function,registerSceneMeshSource?:Function}|null,
 * }} [options]
 * @returns {{id:string,title:string,slot:string,order:number,icon:string,mount:(container:HTMLElement)=>()=>void}}
 */
export function createSolidViewportPanel(session, options = {}) {
  return {
    id: 'bio-plugin-cad3d.viewport',
    title: '三维视图',
    slot: 'main',
    order: 20,
    icon: '◈',
    mount(container) {
      const doc = container.ownerDocument ?? globalThis.document

      const root = doc.createElement('div')
      root.className = 'bio-cad3d-viewport'
      root.setAttribute('data-role', 'cad3d-viewport')
      container.append(root)

      const notice = doc.createElement('div')
      notice.className = 'bio-cad3d-notice'
      notice.setAttribute('data-role', 'cad3d-notice')
      notice.setAttribute('role', 'status')
      root.append(notice)

      /**
       * 视口宿主（Phase 7/P353）。
       *
       * `?bioViewportHost=legacy`（或 CAD 自己的 localStorage /
       * `__BIO_CAD3D_VIEWPORT_HOST__`）整段回退：自建 renderer/相机/控制器/
       * 循环，域逻辑与 provider 生命周期由本文件手动驱动。宿主创建失败
       * （没有 WebGL 等）时同样回退旧路径并留下原因，不把面板变成白屏。
       */
      const viewportHostMode = resolveViewportHostModeFromWindow()
      let hostFailure = null
      let viewportHost = null
      if (viewportHostMode === 'host') {
        try {
          viewportHost = createViewportHost({
            container: root,
            // CAD 图纸单位：内核不换算，只作为 provider 上下文的稳定值。
            units: { length: 'mm' },
            rendererOptions: { antialias: true, preserveDrawingBuffer: true },
            cameraOptions: {
              fov: 45,
              near: 0.05,
              far: 500,
              position: DEFAULT_CAMERA.position,
              up: [0, 0, 1],
            },
            controlsOptions: {
              target: DEFAULT_CAMERA.target,
              enableDamping: false,
              screenSpacePanning: true,
              zoomSpeed: 0.9,
            },
            autoStart: true,
          })
        } catch (error) {
          hostFailure = error
        }
      }

      let renderer = viewportHost?.renderer ?? null
      if (renderer === null) {
        try {
          renderer = new THREE.WebGLRenderer({
            antialias: true,
            preserveDrawingBuffer: true,
          })
        } catch (error) {
          notice.hidden = false
          notice.textContent = `无法创建三维画布：${
            error instanceof Error ? error.message : String(error)
          }`
          const disposeNoop = session.subscribe(() => {})
          options.onViewChange?.(null)
          return () => {
            disposeNoop()
            root.remove()
            options.onViewChange?.(null)
          }
        }
        renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2))
        root.append(renderer.domElement)
      }
      if (hostFailure !== null) {
        // 回退原因写进控制台：面板仍可用，但不能让"宿主没接上"静默发生。
        console.warn(
          '[bio-plugin-cad3d] 视口宿主创建失败，回退 legacy 路径：' +
            (hostFailure instanceof Error ? hostFailure.message : String(hostFailure)),
        )
      }
      /**
       * 视口服务（M0，ADR-0064 §3）：facade 上的 `api.viewport`（旧宿主没有）。
       *
       * 它让**其它插件**（日照 M1）注册 Scene/Pick/Overlay provider、订阅只读
       * 网格快照，两条都不需要 import 本插件源码。真实宿主在 CAD 自己的四个
       * provider 注册**之后**才附着（见下方 `attachHost`），这样外部 provider
       * 的 id 冲突只会让附着失败并告警，不会把主视口弄崩。
       */
      const viewportService = options.viewportService ?? null

      // M7 剖切：逐材质 `clippingPlanes` 只有在这个开关打开时才生效。
      // 用逐材质而不是 renderer.clippingPlanes：工作平面网格/剖切面示意等
      // 辅助物不该被一起裁掉。
      renderer.localClippingEnabled = true
      renderer.domElement.className = 'bio-cad3d-canvas'
      renderer.domElement.tabIndex = 0
      /** 画布元素：拾取/坐标换算都用它（与 geo 覆盖层的 `element` 同名同义）。 */
      const element = renderer.domElement

      // 新路径下 scene / camera / controls 由宿主创建并持有；这里只取同一实例
      // 继续配置，保证两条路径的相机/控制器参数与初始化顺序完全一致。
      const scene = viewportHost?.scene ?? new THREE.Scene()

      // 平台坐标约定 Z 向上；three.js/OrbitControls 默认 Y 向上，必须显式指定。
      const camera = viewportHost?.camera ?? new THREE.PerspectiveCamera(45, 1, 0.05, 500)
      camera.up.set(0, 0, 1)
      camera.position.set(...DEFAULT_CAMERA.position)

      const controls = viewportHost?.controls ?? new OrbitControls(camera, element)
      controls.enableDamping = false
      controls.screenSpacePanning = true
      controls.zoomSpeed = 0.9
      controls.target.set(...DEFAULT_CAMERA.target)
      // M7 框选要求“空白处左键拖拽 = 选择矩形”，因此把旋转挪到右键、平移挪到
      // 中键（Rhino 同款分工）；左键不绑定相机动作后，拖拽才能被几何覆盖层接管。
      controls.mouseButtons = {
        LEFT: null,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.ROTATE,
      }

      scene.add(new THREE.AmbientLight(0xbfd8ff, 0.95))
      const keyLight = new THREE.DirectionalLight(0xffffff, 2)
      keyLight.position.set(6, -8, 12)
      const fillLight = new THREE.DirectionalLight(0x9ec4e8, 0.7)
      fillLight.position.set(-8, 6, 4)
      scene.add(keyLight, keyLight.target, fillLight, fillLight.target)

      /**
       * 左上角坐标轴 gizmo：独立场景 + 正交相机，渲染时用 scissor 画进主画布。
       * 它是真三维的（随相机旋转），不是 CSS 假轴；同一张画布所以不挡鼠标事件。
       */
      const gizmo = createGizmo()

      /** bodyKey → { object, meshObject, body, geometry, material, edgeGeometry, edgeMaterial }。 */
      const entries = new Map()

      /**
       * 拾取条目快照：`getEntries()` 返回的**稳定数组**。
       *
       * 为什么不在每次拾取时 `[...entries.values()]`：`createCad3dBodyPickProvider`
       * 以数组引用判断"entry 索引 / 可见列表 / 世界 AABB 是否还新鲜"；每次都
       * 新建数组会让缓存永远失效（上千 body 时等于没缓存）。快照变化、显隐
       * 变化、销毁时把它置空，下一次拾取重建。
       */
      let pickEntriesSnapshot = null
      function invalidatePickEntries() {
        pickEntriesSnapshot = null
      }
      function pickEntries() {
        if (pickEntriesSnapshot === null) {
          pickEntriesSnapshot = [...entries.values()].map((entry) => ({
            bodyId: entry.body?.bodyId,
            object: entry.object,
            meshObject: entry.meshObject,
            faceOfTriangle: entry.body?.mesh?.faceOfTriangle ?? null,
          }))
        }
        return pickEntriesSnapshot
      }

      /**
       * 只读三角网格快照来源（M0，ADR-0064 §3）：日照插件（M1）经
       * `api.viewport.sceneMesh()` 拿到**当前渲染中的实体网格**，不 import
       * 本插件、也不重新请求 `/api/geo/tessellate`。
       *
       * 粒度 = 每个实体一条（`bodyId` + 世界坐标 positions/normals/indices）；
       * 隐藏的体与拾取同一口径不导出（见 `geo-scene-mesh.js`）。没有
       * `api.viewport`（旧宿主）时不注册，来源也不占用任何订阅。
       */
      const sceneMeshSource =
        typeof viewportService?.registerSceneMeshSource === 'function'
          ? createGeoSceneMeshSource({
              getEntries: () => [...entries.values()],
              lengthUnit: 'mm',
            })
          : null
      const unregisterSceneMeshSource =
        sceneMeshSource === null
          ? () => {}
          : viewportService.registerSceneMeshSource(sceneMeshSource)

      const bodiesGroup = new THREE.Group()

      /** brepId → 结果 overlay 对象；结果**不替换**源 body，只是叠一层。 */
      const resultEntries = new Map()
      const resultsGroup = new THREE.Group()
      resultsGroup.name = 'bio-brep-results'

      /** 最近一次实体会话/ B-rep 会话快照（选中高亮与显示模式要用两者）。 */
      let lastSolid = null
      let lastBrep = null

      /* ── 显示分析（M7）：剖切裁剪 / 显示模式 ─────────────────── */

      /** 着色 / 线框 / 半透明；只作用于面材质（body、结果、面高亮）。 */
      let displayMode = 'shaded'

      /**
       * 给一个材质挂当前剖切面（内核 `Section.attach`）。
       *
       * 体网格与 B-rep 结果都走这里；`needsUpdate` 只在平面**数量**变化或新建
       * 材质时置位（0→1/1→0 会改变着色器里的 NUM_CLIPPING_PLANES，必须重编译）。
       */
      function attachClipping(material, force) {
        if (material === null || material === undefined) return
        section.attach(material)
        if (force === true) material.needsUpdate = true
      }

      /**
       * 设置剖切面（纯描述 `{normal:[x,y,z], constant}`；空数组 = 关闭）。
       *
       * Phase 3 起裁剪平面与材质挂载归 `bio-viewport` 的 `createSection`：
       * 这里只把描述换成"方向 + 平面上一点"的状态。CAD3D 当前只使用一个
       * 剖切面（来自工作平面），传入多个时只取第一个。
       *
       * 返回当前状态供命令层/验收脚本读取；畸形平面直接忽略，不把渲染弄崩。
       */
      function setClippingPlanes(descriptors) {
        let next = null
        if (Array.isArray(descriptors)) {
          for (const descriptor of descriptors) {
            const normal = descriptor?.normal
            const constant = descriptor?.constant
            if (!Array.isArray(normal) || normal.length < 3) continue
            if (!normal.every((component) => Number.isFinite(component))) continue
            if (!Number.isFinite(constant)) continue
            const direction = new THREE.Vector3(normal[0], normal[1], normal[2])
            if (direction.lengthSq() < 1e-12) continue
            direction.normalize()
            // `constant = -(normal · origin)` → 平面上一点 origin = -constant·normal。
            const origin = direction.clone().multiplyScalar(-constant)
            next = sectionPlaneFromDirection(
              [direction.x, direction.y, direction.z],
              [origin.x, origin.y, origin.z],
              { enabled: true },
            )
            break
          }
        }
        section.apply(next)
        requestRender()
        return clippingInfo()
      }

      /** 剖切状态（验收脚本断言“体/结果材质真的挂了裁剪平面”）。 */
      function clippingInfo() {
        const info = section.info()
        return {
          localClippingEnabled: renderer.localClippingEnabled === true,
          planeCount: info.planeCount,
          materialCount: info.clippedMaterialCount,
          planes: section.planes.map((plane) => ({
            normal: plane.normal.toArray(),
            constant: plane.constant,
          })),
        }
      }

      /** B-rep 结果材质的显示模式（结果面可以在着色/线框/半透明间切）。 */
      function applyResultAppearance() {
        for (const entry of resultEntries.values()) {
          const material = entry.material
          if (material === null || material === undefined) continue
          material.wireframe = displayMode === 'wireframe'
          if (displayMode === 'ghost') {
            material.transparent = true
            material.opacity = Math.min(material.opacity ?? 0.94, 0.25)
            material.depthWrite = false
          } else {
            material.transparent = true
            material.opacity = 0.94
            material.depthWrite = true
          }
          material.needsUpdate = true
        }
      }

      /**
       * 切换显示模式；未知值按着色。返回生效的模式。
       *
       * body 的透明度还要叠加“结果模式把源体退成参考”的逻辑，所以体材质由
       * `applySelectionAppearance()` 统一算，结果材质由 `applyResultAppearance()`。
       */
      function setDisplayMode(mode) {
        displayMode =
          mode === 'wireframe' || mode === 'ghost' || mode === 'shaded' ? mode : 'shaded'
        applySelectionAppearance()
        applyResultAppearance()
        requestRender()
        return displayMode
      }

      /** 显示模式状态（验收脚本用）。 */
      function displayInfo() {
        let faceMaterialCount = 0
        let wireframeCount = 0
        let ghostedCount = 0
        const collect = (material) => {
          if (material === null || material === undefined) return
          faceMaterialCount += 1
          if (material.wireframe === true) wireframeCount += 1
          if (material.transparent === true && (material.opacity ?? 1) <= 0.25) ghostedCount += 1
        }
        for (const entry of entries.values()) collect(entry.material)
        for (const entry of resultEntries.values()) collect(entry.material)
        return { mode: displayMode, faceMaterialCount, wireframeCount, ghostedCount }
      }

      /**
       * 额外包围盒来源（几何对象覆盖层）。
       *
       * 覆盖层自己知道文档在哪、是否为空；视口只把它们返回的 `{min,max}`
       * 并进「适应窗口」，不让 viewport.js 反向依赖 geo 模块。
       */
      const boundsProviders = new Set()

      /**
       * 把坐标轴 gizmo 画到主画布的左上角小视口。
       *
       * 落点来自纯函数 `gizmoLayout`（CSS 左上角 ↔ WebGL 左下角换算只写一份），
       * 验收脚本读 `viewportDiagnostics()` 与这里调用的是同一份结果。
       *
       * 宿主路径由 `cad3d-gizmo` OverlayProvider 在**主场景 render 之后**调用，
       * 旧路径在本地 rAF 里显式调用同一函数：两种路径的 pass 顺序一致。
       */
      function renderGizmo(context) {
        const width =
          Number.isFinite(context?.width) && context.width > 0
            ? context.width
            : renderer.domElement.clientWidth
        const height =
          Number.isFinite(context?.height) && context.height > 0
            ? context.height
            : renderer.domElement.clientHeight
        if (!(width > 0) || !(height > 0)) return
        gizmo.follow(camera, controls.target)
        const layout = gizmoLayout({ width, height, size: GIZMO_SIZE, margin: GIZMO_MARGIN })
        renderer.autoClear = false
        renderer.setScissorTest(true)
        renderer.setViewport(
          layout.webgl.x,
          layout.webgl.y,
          layout.webgl.width,
          layout.webgl.height,
        )
        renderer.setScissor(
          layout.webgl.x,
          layout.webgl.y,
          layout.webgl.width,
          layout.webgl.height,
        )
        renderer.clearDepth()
        renderer.render(gizmo.scene, gizmo.camera)
        renderer.setScissorTest(false)
        renderer.setViewport(0, 0, width, height)
        renderer.autoClear = true
      }

      // 宿主路径的每帧动画回调：当前 CAD 没有领域动画（P295 的曲线过渡/预览
      // 都由 `geo-viewport` 自己 `view.requestRender()` 驱动），所以不注册
      // frameHandler；以后要加（如相机飞行的读数刷新）直接 `addFrameHandler`。

      let disposed = false
      let frame = 0
      let initialResizeFrame = 0

      /** 旧路径的按需渲染：一次 rAF 一帧（宿主路径的循环归宿主）。 */
      function scheduleLocalFrame() {
        if (disposed || frame !== 0) return
        frame = requestAnimationFrame(() => {
          frame = 0
          if (disposed) return
          controls.update()
          renderer.render(scene, camera)
          // 旧路径没有宿主渲染循环：叠加层 provider 由这里驱动（与 host 路径
          // "每帧 render 后调 overlay provider"同一语义）。
          gizmoOverlayProvider.render({
            camera,
            width: renderer.domElement.clientWidth,
            height: renderer.domElement.clientHeight,
            pixelRatio: renderer.getPixelRatio(),
            units: { length: 'mm' },
            interactionMode: 'select',
          })
        })
      }

      /**
       * 请求一帧：宿主路径交给宿主（合并同帧、空闲不占 rAF），旧路径走本地 rAF。
       *
       * `geo-viewport.js` 只认 `view.requestRender()`，所以两条路径的域代码
       * 完全不用分支。
       */
      function requestRender() {
        if (disposed) return
        if (viewportHost !== null) {
          viewportHost.requestRender()
          return
        }
        scheduleLocalFrame()
      }

      if (viewportHost === null) controls.addEventListener('change', requestRender)

      /**
       * 视口背景（用户级偏好）：default 保持 CAD 的固定深色 `#0b1015`；
       * 自定义时换成纯色。只改背景/清屏色/容器底色/浮层 tone 并请求一帧，
       * 不重建场景、不移动相机、不改几何结果。
       */
      const backgroundController = createViewportBackgroundController({
        scene,
        renderer,
        container: root,
        root,
        defaults: {
          createSceneBackground: () => new THREE.Color(0x0b1015),
          clearColor: 0x0b1015,
          cssBackground: new THREE.Color(0x0b1015).getStyle(),
          tone: 'dark',
        },
        requestRender,
      })
      backgroundController.apply(readViewportBackgroundPreference())
      const unsubscribeBackground = subscribeViewportBackgroundPreference((preference) => {
        backgroundController.apply(preference)
      })

      /* ── Phase 5：provider 适配层 ────────────────────────────
       *
       *  - `cad3d-bodies`  Scene：实体组（entries）的挂载与快照重建；
       *  - `cad3d-results` Scene：B-rep 结果组（结果不替换源体）；
       *  - `cad3d-gizmo`   Overlay：主场景后的坐标轴小视口 pass；
       *  - `cad3d-body`    Pick：可见实体的对象级命中 + 面号（见拾取段）。
       *
       * 旧路径不注册到宿主，但复用同一批 provider 实例（build/attach/update/
       * render 直接调用）：两条路径不会各写一套域逻辑。
       */
      const bodiesSceneProvider = createCad3dSceneProvider({
        id: CAD3D_BODIES_PROVIDER_ID,
        owns: ['bodies'],
        mount: ({ scene: targetScene }) => {
          targetScene.add(bodiesGroup)
        },
        unmount: () => {
          scene.remove(bodiesGroup)
        },
        rebuild: (detail) => {
          // 一次 broadcast 会调所有 provider：只处理带 `solid` 的批次，B-rep
          // 变化不能被实体 provider 当成"空快照"把体清掉。
          if (detail !== null && typeof detail === 'object' && 'solid' in detail) {
            applySnapshot(detail.solid)
          }
        },
      })
      const resultsSceneProvider = createCad3dSceneProvider({
        id: CAD3D_RESULTS_PROVIDER_ID,
        owns: ['results'],
        mount: ({ scene: targetScene }) => {
          targetScene.add(resultsGroup)
        },
        unmount: () => {
          scene.remove(resultsGroup)
        },
        rebuild: (detail) => {
          if (detail !== null && typeof detail === 'object' && 'brep' in detail) {
            applyBrepState(detail.brep)
          }
        },
      })
      const gizmoOverlayProvider = createCad3dGizmoOverlayProvider({
        id: CAD3D_GIZMO_PROVIDER_ID,
        renderFrame: (context) => renderGizmo(context),
        disposeGizmo: () => gizmo.dispose(),
      })

      /** 旧路径下的对象所有权作用域（宿主路径由宿主为每个 provider 建）。 */
      let legacyProviderOwnership = null
      if (viewportHost !== null) {
        viewportHost.addSceneProvider(bodiesSceneProvider)
        viewportHost.addSceneProvider(resultsSceneProvider)
        viewportHost.addOverlayProvider(gizmoOverlayProvider)
      } else {
        legacyProviderOwnership = createProviderOwnership()
        const units = { length: 'mm' }
        bodiesSceneProvider.build({
          scene,
          units,
          ownership: legacyProviderOwnership,
          requestRender,
        })
        resultsSceneProvider.build({
          scene,
          units,
          ownership: legacyProviderOwnership,
          requestRender,
        })
        gizmoOverlayProvider.attach({
          scene,
          camera,
          units,
          ownership: legacyProviderOwnership,
          requestRender,
        })
      }

      function disposeEntry(entry) {
        bodiesGroup.remove(entry.object)
        entry.geometry.dispose()
        entry.material.dispose()
        entry.edgeGeometry?.dispose()
        entry.edgeMaterial?.dispose()
      }

      function createEntry(body, index) {
        const mesh = body.mesh
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
        if (mesh.normals !== null && mesh.normals !== undefined) {
          geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3))
        } else {
          geometry.computeVertexNormals()
        }
        if (mesh.indices !== null && mesh.indices !== undefined) {
          geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
        }
        geometry.computeBoundingBox()
        const baseColor = BODY_COLORS[index % BODY_COLORS.length]
        const material = new THREE.MeshStandardMaterial({
          color: baseColor,
          metalness: 0.08,
          roughness: 0.55,
          side: THREE.DoubleSide,
        })
        const object = new THREE.Group()
        object.userData.bodyId = body.bodyId
        const meshObject = new THREE.Mesh(geometry, material)
        meshObject.userData.bodyId = body.bodyId
        object.add(meshObject)

        let edgeGeometry = null
        let edgeMaterial = null
        if (mesh.edges !== null && mesh.edges !== undefined && mesh.edges.length >= 6) {
          edgeGeometry = new THREE.BufferGeometry()
          edgeGeometry.setAttribute('position', new THREE.BufferAttribute(mesh.edges, 3))
          edgeMaterial = new THREE.LineBasicMaterial({
            color: 0xcfe9ff,
            transparent: true,
            opacity: 0.45,
          })
          object.add(new THREE.LineSegments(edgeGeometry, edgeMaterial))
        }
        attachClipping(material, true)
        attachClipping(edgeMaterial, true)
        return {
          object,
          meshObject,
          body,
          baseColor,
          geometry,
          material,
          edgeGeometry,
          edgeMaterial,
        }
      }

      function disposeResultEntry(entry) {
        resultsGroup.remove(entry.object)
        entry.geometry?.dispose()
        entry.material?.dispose()
        entry.edgeGeometry?.dispose()
        entry.edgeMaterial?.dispose()
      }

      function hasBrepResults() {
        return Array.isArray(lastBrep?.results) && lastBrep.results.length > 0
      }

      /** 显示模式为「结果」时源实体画成半透明参考，既能看见结果又能点选源。 */
      function bodiesGhosted() {
        return lastBrep?.displayMode === 'result' && hasBrepResults()
      }

      /** 选中面高亮：按 faceOfTriangle 把主选中体的面三角形单独画一层。 */
      let faceHighlight = null

      /**
       * 实体 / B-rep 材质的剖切句柄（Phase 3：`bio-viewport` 的 `createSection`）。
       *
       * 不画示意面（`helper:false`）：示意面由几何覆盖层按工作平面统一画一份，
       * 这里只负责给体/结果/面高亮材质挂裁剪平面。
       */
      const section = createSection({
        helper: false,
        materials: () => {
          const materials = []
          for (const entry of entries.values()) {
            materials.push(entry.material, entry.edgeMaterial)
          }
          for (const entry of resultEntries.values()) {
            materials.push(entry.material, entry.edgeMaterial)
          }
          if (faceHighlight !== null) materials.push(faceHighlight.material)
          return materials
        },
      })
      function clearFaceHighlight() {
        if (faceHighlight === null) return
        bodiesGroup.remove(faceHighlight.object)
        faceHighlight.geometry.dispose()
        faceHighlight.material.dispose()
        faceHighlight = null
      }

      function updateFaceHighlight() {
        clearFaceHighlight()
        const primaryId = lastSolid?.selectedBodyId
        const faceIds = Array.isArray(lastSolid?.selectedFaceIds) ? lastSolid.selectedFaceIds : []
        if (primaryId === null || primaryId === undefined || faceIds.length === 0) return
        const entry = entries.get(String(primaryId))
        const mesh = entry?.body?.mesh
        if (mesh === undefined || mesh === null) return
        const faceOfTriangle = mesh.faceOfTriangle
        if (faceOfTriangle === null || faceOfTriangle === undefined) return
        const triangles = trianglesOfFaces(faceOfTriangle, faceIds)
        if (triangles.length === 0) return
        const positions = []
        const source = mesh.positions
        const indices = mesh.indices
        const pushVertex = (vertexIndex) => {
          positions.push(source[vertexIndex * 3], source[vertexIndex * 3 + 1], source[vertexIndex * 3 + 2])
        }
        for (const triangle of triangles) {
          if (indices !== null && indices !== undefined) {
            pushVertex(indices[triangle * 3])
            pushVertex(indices[triangle * 3 + 1])
            pushVertex(indices[triangle * 3 + 2])
          } else {
            pushVertex(triangle * 3)
            pushVertex(triangle * 3 + 1)
            pushVertex(triangle * 3 + 2)
          }
        }
        if (positions.length < 9) return
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
        const material = new THREE.MeshBasicMaterial({
          color: SELECTED_COLOR,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.72,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        })
        const object = new THREE.Mesh(geometry, material)
        object.renderOrder = 3
        attachClipping(material, true)
        bodiesGroup.add(object)
        faceHighlight = { object, geometry, material }
      }

      /** 选中体换色 + 源/结果显示模式；每次快照变化都重算（体/结果数量小）。 */
      function applySelectionAppearance() {
        // 这里会同步体的显隐；拾取缓存必须跟着换代，否则隐藏体仍被 AABB 粗筛
        // 选中、或显示回来的体不在缓存里（都是"眼睛点了没反应"）。
        invalidatePickEntries()
        const selected = new Set(
          (Array.isArray(lastSolid?.selectedBodyIds) ? lastSolid.selectedBodyIds : []).map(String),
        )
        const ghost = bodiesGhosted()
        for (const [key, entry] of entries) {
          // P312：树里的眼睛 = 客户端显示状态；隐藏的体不画也不参与拾取
          // （pickBodyAt 只对 entry.object.visible === true 的体做射线）。
          entry.object.visible = entry.body.visible !== false
          const isSelected = selected.has(key)
          // 结果模式下源体退成中性参考色：选中色（橙）若铺满半透明体，
          // 会把截面交线/结果轮廓盖住，只剩一团色块。
          entry.material.color.setHex(ghost ? entry.baseColor : isSelected ? SELECTED_COLOR : entry.baseColor)
          entry.material.emissive.setHex(!ghost && isSelected ? 0x3a2400 : 0x000000)
          const ghostDisplay = displayMode === 'ghost'
          entry.material.transparent = ghost || ghostDisplay
          entry.material.opacity = ghost ? (isSelected ? 0.2 : 0.1) : ghostDisplay ? 0.25 : 1
          entry.material.depthWrite = !(ghost || ghostDisplay)
          entry.material.wireframe = displayMode === 'wireframe'
          entry.material.needsUpdate = true
          if (entry.edgeMaterial !== null && entry.edgeMaterial !== undefined) {
            entry.edgeMaterial.color.setHex(isSelected ? SELECTED_COLOR : 0xcfe9ff)
            entry.edgeMaterial.opacity = ghost ? (isSelected ? 0.35 : 0.2) : 0.45
          }
        }
        resultsGroup.visible = lastBrep?.displayMode !== 'source'
        updateFaceHighlight()
      }

      /**
       * B-rep 结果 overlay：面用 `MeshStandardMaterial`（与 body 同色系），
       * 边线单独画一条 `LineSegments`。截面结果是**纯边**（没有三角形），
       * 这时只画边线——不能因为 positions 为空就整块跳过。
       */
      function createResultEntry(record, result, bodyIndex) {
        const mesh = record.mesh
        const group = new THREE.Group()
        group.userData.brepId = result.brepId
        let geometry = null
        let material = null
        let edgeGeometry = null
        let edgeMaterial = null

        const hasSurface =
          mesh.positions.length >= 9 &&
          mesh.indices !== null &&
          mesh.indices !== undefined &&
          mesh.indices.length >= 3
        if (hasSurface) {
          geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
          if (mesh.normals !== null && mesh.normals !== undefined) {
            geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3))
          } else {
            geometry.computeVertexNormals()
          }
          geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
          geometry.computeBoundingBox()
          const sourceSelected = (
            Array.isArray(lastSolid?.selectedBodyIds) ? lastSolid.selectedBodyIds : []
          ).some((id) => String(id) === String(result.sourceBodyId))
          const color = sourceSelected
            ? SELECTED_COLOR
            : BODY_COLORS[(bodyIndex ?? 0) % BODY_COLORS.length]
          material = new THREE.MeshStandardMaterial({
            color,
            metalness: 0.1,
            roughness: 0.5,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.94,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          })
          const object = new THREE.Mesh(geometry, material)
          object.userData.brepId = result.brepId
          group.add(object)
        }

        if (mesh.edges.length >= 6) {
          edgeGeometry = new THREE.BufferGeometry()
          edgeGeometry.setAttribute('position', new THREE.BufferAttribute(mesh.edges, 3))
          edgeGeometry.computeBoundingBox()
          edgeMaterial = new THREE.LineBasicMaterial({
            color: 0xcfe9ff,
            transparent: true,
            opacity: 0.55,
          })
          group.add(new THREE.LineSegments(edgeGeometry, edgeMaterial))
        }
        if (geometry === null && edgeGeometry === null) return null
        attachClipping(material, true)
        attachClipping(edgeMaterial, true)
        resultsGroup.add(group)
        return {
          object: group,
          geometry,
          material,
          edgeGeometry,
          edgeMaterial,
          brepId: result.brepId,
          sourceBodyId: result.sourceBodyId,
        }
      }

      function rebuildBrepResults() {
        for (const entry of resultEntries.values()) disposeResultEntry(entry)
        resultEntries.clear()
        const results = Array.isArray(lastBrep?.results) ? lastBrep.results : []
        // 只画"当前选中"的结果（apply 后自动选中最新）：结果与源在同一位置，
        // 同时画多次编辑的结果会互相遮挡，反而看不出截面/圆角的实际形状。
        const selectedId = lastBrep?.selectedBrepId
        const current =
          results.find((result) => result.brepId === selectedId) ?? results.at(-1) ?? null
        const bodyIndex = new Map(
          (Array.isArray(lastSolid?.bodies) ? lastSolid.bodies : []).map((body, index) => [
            String(body.bodyId),
            index,
          ]),
        )
        if (current !== undefined && current !== null) {
          const record = brepSession?.get?.(current.brepId)
          if (record !== undefined && record.mesh !== null && record.mesh !== undefined) {
            const entry = createResultEntry(
              record,
              current,
              bodyIndex.get(String(current.sourceBodyId)),
            )
            if (entry !== null) resultEntries.set(current.brepId, entry)
          }
        }
        resultsGroup.visible = lastBrep?.displayMode !== 'source'
        applyResultAppearance()
      }

      /** 把会话快照同步成场景对象；只增删差异，不整场重建。 */
      function applySnapshot(snapshot) {
        // 变更前的可见性/网格摘要：快照来源据此得到 added/removed/geometry/
        // visibility（不在消费方逐顶点 diff，也不让领域层手工猜 kind）。
        const previousSceneMeshState =
          sceneMeshSource === null ? null : captureSceneMeshState([...entries.values()])
        lastSolid = snapshot
        const ready = snapshot?.kernel?.ready === true
        if (ready) {
          notice.hidden = true
          notice.textContent = ''
        } else {
          notice.hidden = false
          notice.textContent =
            typeof snapshot?.kernel?.message === 'string' && snapshot.kernel.message !== ''
              ? snapshot.kernel.message
              : '三维内核未就绪：视口等待 /api/solid/status。'
        }

        const seen = new Set()
        const bodies = Array.isArray(snapshot?.bodies) ? snapshot.bodies : []
        for (const [index, body] of bodies.entries()) {
          const key = String(body.bodyId)
          seen.add(key)
          const existing = entries.get(key)
          if (existing === undefined) {
            const entry = createEntry(body, index)
            entries.set(key, entry)
            bodiesGroup.add(entry.object)
          } else if (existing.body?.mesh !== body.mesh) {
            // P312：transform/tessellate 后同一个 bodyId 的网格引用会换新；
            // 只更新 body 元数据会让视口继续画旧网格（“数值变了画面没变”）。
            disposeEntry(existing)
            const entry = createEntry(body, index)
            entries.set(key, entry)
            bodiesGroup.add(entry.object)
          } else {
            // 同网格：同步可见性/质量等元数据（不重建 three 对象）。
            existing.body = body
          }
        }
        for (const [key, entry] of entries) {
          if (seen.has(key)) continue
          disposeEntry(entry)
          entries.delete(key)
        }
        // 结果颜色取决于"源实体是否选中"，体选择变化时同步重算结果 overlay。
        if (resultEntries.size > 0) rebuildBrepResults()
        applySelectionAppearance()
        // 快照来源的变更通知放在可见性更新**之后**：`entry.object.visible`
        // 此时才与 `body.visible` 一致，diff 得到的 visibility 才可信。
        if (sceneMeshSource !== null) {
          const kinds = diffSceneMeshState(previousSceneMeshState, [...entries.values()])
          if (kinds.length > 0) sceneMeshSource.notifyChange(kinds)
        }
        requestRender()
      }

      function fit() {
        const box = new THREE.Box3()
        let hasBounds = false
        for (const entry of entries.values()) {
          const bounds = entry.geometry.boundingBox
          if (bounds === null) continue
          box.union(bounds)
          hasBounds = true
        }
        // B-rep 结果（含纯边截面）也要进「适应窗口」；源模式时不参与。
        if (resultsGroup.visible) {
          for (const entry of resultEntries.values()) {
            const bounds = entry.geometry?.boundingBox ?? entry.edgeGeometry?.boundingBox
            if (bounds === null || bounds === undefined) continue
            box.union(bounds)
            hasBounds = true
          }
        }
        // 几何对象（点/线/面）的包围盒也参与 fit；覆盖层卸载后 provider 被移除。
        for (const provider of boundsProviders) {
          let bounds = null
          try {
            bounds = provider()
          } catch (error) {
            console.warn('[bio-plugin-cad3d] 包围盒来源失败', error)
          }
          if (bounds === null || bounds === undefined) continue
          if (!Array.isArray(bounds.min) || !Array.isArray(bounds.max)) continue
          const providerBox = new THREE.Box3(
            new THREE.Vector3(...bounds.min),
            new THREE.Vector3(...bounds.max),
          )
          box.union(providerBox)
          hasBounds = true
        }
        if (!hasBounds) {
          if (viewportHost !== null) {
            // 空场景复位：沿用默认机位（瞬移，与旧 fit 一样不播过渡）。
            viewportHost.flyTo(DEFAULT_CAMERA.position, DEFAULT_CAMERA.target, 0)
            return
          }
          camera.position.set(...DEFAULT_CAMERA.position)
          controls.target.set(...DEFAULT_CAMERA.target)
          camera.lookAt(controls.target)
          controls.update()
          requestRender()
          return
        }
        if (viewportHost !== null) {
          // 宿主 fit：包围球 → 距离的唯一实现（`fitDistance`）。方向沿用 CAD
          // 默认机位（右前上方），外扩 1.35 与旧 fit 一致；`animate:false`
          // 保持"立即到位"的既有手感。
          viewportHost.fit(box, {
            animate: false,
            direction: [0.8, -0.8, 0.65],
            margin: 1.35,
          })
          return
        }
        const center = box.getCenter(new THREE.Vector3())
        const size = box.getSize(new THREE.Vector3())
        const radius = Math.max(size.length() / 2, 0.5)
        const fov = (camera.fov * Math.PI) / 180
        const distance = (radius / Math.sin(fov / 2)) * 1.35
        // 方向与默认相机一致（右前上方），保证 fit 后仍是熟悉的视角。
        const direction = new THREE.Vector3(0.8, -0.8, 0.65).normalize()
        camera.position.copy(center.clone().add(direction.multiplyScalar(distance)))
        controls.target.copy(center)
        camera.near = Math.max(distance / 1000, 0.01)
        camera.far = Math.max(distance * 100, 10)
        camera.updateProjectionMatrix()
        camera.lookAt(center)
        controls.update()
        requestRender()
      }

      /**
       * 标准视图（M7）：把相机放到 target 的某个方向上，**距离保持不变**。
       *
       * 方向与 `camera.up` 走内核相机预设（`cameraPresetDirection` /
       * `cameraPresetUp`）：顶视图必须换 +Y 向上，否则与视线共线、lookAt 退化；
       * 其余视图恢复平台约定的 +Z。`iso` 用内核的 `[0.75,-0.85,0.6]`（与旧的
       * `[0.8,-0.8,0.65]` 只差几度，观感一致），其它三个方向与旧值逐位相同。
       * CAD 的"标准视图"语义是**只换方向、不改取景距离**，因此不调用
       * `applyCameraPreset` 的包围盒适配。
       */
      const VIEW_PRESET_BY_NAME = Object.freeze({
        top: 'top',
        front: 'front',
        right: 'right',
        iso: 'iso',
      })

      function setView(name) {
        const preset = VIEW_PRESET_BY_NAME[name]
        if (preset === undefined) return null
        const target = controls.target.clone()
        const distance = Math.max(camera.position.distanceTo(target), 0.5)
        const direction = new THREE.Vector3(...cameraPresetDirection(preset)).normalize()
        camera.up.set(...cameraPresetUp(preset))
        camera.position.copy(target.clone().addScaledVector(direction, distance))
        camera.lookAt(target)
        controls.update()
        requestRender()
        return name
      }

      /* ── resize：宿主路径归宿主（ResizeObserver + DPR 重建）──────────
       *
       * 旧路径保留自建的 ResizeObserver / window.resize。两条路径的初测都
       * 补一次 `resize`，防止面板挂载时容器还在布局（0×0）。
       */
      let observer = null
      function resize() {
        if (viewportHost !== null) {
          viewportHost.resize()
          return
        }
        const width = container.clientWidth || root.clientWidth || 800
        const height = container.clientHeight || root.clientHeight || 600
        renderer.setSize(width, height, false)
        camera.aspect = width / Math.max(height, 1)
        camera.updateProjectionMatrix()
        requestRender()
      }

      if (viewportHost === null) {
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(resize)
          observer.observe(container)
        } else {
          globalThis.addEventListener?.('resize', resize)
        }
      }

      /* ── 实体拾取（选中体 / Alt 拾面） ─────────────────────── */

      /**
       * 内核拾取器：`bio-viewport` 是 `THREE.Raycaster` 的唯一封装。
       *
       * CAD 只把"对象 → 体/面"的领域解析留在 provider；屏幕坐标 → 射线、
       * 可见性过滤、命中排序都由内核负责。
       */
      const picker = new Picker({ camera, domElement: element })

      /**
       * 实体拾取 provider：`pickables()` 只给可见体；`resolve(hit)` 用内核
       * 透传的 `faceIndex` 经 `faceIdOfTriangle` 解析面号。`lastHit` 保留
       * `{bodyId, faceId, triangleIndex, distance}`，供公开的 `pickBody` 原样返回。
       */
      const bodyPickProvider = createCad3dBodyPickProvider({
        id: CAD3D_PICK_PROVIDER_ID,
        // 稳定快照：同一代际内数组引用不变，provider 的 entry 索引 / 可见列表 /
        // 世界 AABB 缓存才真正命中（否则每次悬停都 O(体数) 重建）。
        getEntries: pickEntries,
      })
      if (viewportHost !== null) viewportHost.addPickProvider(bodyPickProvider)

      /**
       * M0 附着点（ADR-0064 §3）：**四个自有 provider 都注册之后**才把宿主
       * 交给视口服务。
       *
       * 顺序有语义：先占住 `cad3d-bodies` / `cad3d-results` / `cad3d-gizmo` /
       * `cad3d-body` 四个 id，外部插件（日照 M1）的任何 id 冲突都会让
       * `attachHost` 抛错（这里捕获成告警），而不是让 CAD 自己的注册炸掉。
       * legacy 回退路径没有宿主，服务保持未附着（插件按 `attached` 降级）。
       */
      let detachViewportService = null
      if (
        viewportHost !== null &&
        viewportService !== null &&
        typeof viewportService.attachHost === 'function'
      ) {
        try {
          detachViewportService = viewportService.attachHost({
            addSceneProvider: (provider) => viewportHost.addSceneProvider(provider),
            removeSceneProvider: (id) => viewportHost.removeSceneProvider(id),
            addPickProvider: (provider) => viewportHost.addPickProvider(provider),
            removePickProvider: (id) => viewportHost.removePickProvider(id),
            addOverlayProvider: (provider) => viewportHost.addOverlayProvider(provider),
            removeOverlayProvider: (id) => viewportHost.removeOverlayProvider(id),
          })
        } catch (error) {
          detachViewportService = null
          console.warn(
            '[bio-plugin-cad3d] api.viewport.attachHost 失败：' +
              (error instanceof Error ? error.message : String(error)),
          )
        }
      }

      /**
       * 屏幕坐标 → 命中的实体与面号。
       *
       * 面号来自该体 tessellate 的 `faceOfTriangle`（与 brep shell 的 faceIds
       * 同口径）；没有面号时返回 null，调用方按"点中体但没点中面"处理。
       * 只对**可见**的体做射线：结果模式下源体是半透明参考，仍然可选中。
       */
      function pickBodyAt(clientX, clientY) {
        const rect = element.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return null
        // Picker 不在这里 updateMatrixWorld：相机矩阵由渲染循环维护；点选前
        // 显式更新一次，避免读到上一帧矩阵（拾取发生在 pointerup，帧已渲染）。
        camera.updateMatrixWorld()
        if (!picker.setFromClient(clientX, clientY)) return null
        // provider 路径：内核只对可见体的网格求交，命中解析回领域（体 + 面号）。
        const resolved = picker.pickProviders([bodyPickProvider])
        if (resolved === null) return null
        const hit = bodyPickProvider.lastHit()
        return hit === null ? null : { ...hit }
      }

      /** 实体包围盒中心投到页面 CSS 坐标（验收脚本点击定位用）。 */
      function projectBody(bodyId) {
        const entry = entries.get(String(bodyId))
        if (entry === undefined) return null
        const bounds = entry.geometry.boundingBox
        if (bounds === null) return null
        const center = bounds.getCenter(new THREE.Vector3())
        const rect = element.getBoundingClientRect()
        const width = rect.width > 0 ? rect.width : element.clientWidth
        const height = rect.height > 0 ? rect.height : element.clientHeight
        if (!(width > 0) || !(height > 0)) return null
        camera.updateMatrixWorld()
        camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
        const projected = center.project(camera)
        if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return null
        return {
          x: rect.left + (projected.x * 0.5 + 0.5) * width,
          y: rect.top + (-projected.y * 0.5 + 0.5) * height,
        }
      }

      /** 实体包围盒中心/范围（P312：Gumball 外部目标与框选用世界坐标）。 */
      function bodyInfo(bodyId) {
        const entry = entries.get(String(bodyId))
        if (entry === undefined) return null
        const bounds = entry.geometry.boundingBox
        if (bounds === null) return null
        const center = bounds.getCenter(new THREE.Vector3())
        return {
          bodyId: entry.body.bodyId,
          visible: entry.body.visible !== false,
          center: center.toArray(),
          min: bounds.min.toArray(),
          max: bounds.max.toArray(),
        }
      }

      let pointerDown = null
      const onPointerDown = (event) => {
        if (event.button !== 0) {
          pointerDown = null
          return
        }
        pointerDown = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
      }
      const onPointerUp = (event) => {
        if (event.button !== 0) return
        const start = pointerDown
        pointerDown = null
        if (start === null || event.pointerId !== start.pointerId) return
        // 拖动旋转后不触发选择：超过 4 px 视为旋转/平移手势。
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
        const hit = pickBodyAt(event.clientX, event.clientY)
        options.onBodyPick?.(hit, {
          additive: event.ctrlKey === true || event.metaKey === true,
          facePick: event.altKey === true,
          // P312：同一屏幕点可能既有实体又有 SDF 预览；命令层用坐标判断
          // 谁在视觉前面，避免“点 SDF 却选中后面的实体”。
          clientX: event.clientX,
          clientY: event.clientY,
        })
      }
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        const state = lastSolid
        if (!Array.isArray(state?.selectedBodyIds) || state.selectedBodyIds.length === 0) return
        event.preventDefault?.()
        options.onBodyPick?.(null, { additive: false, facePick: false })
      }
      element.addEventListener('pointerdown', onPointerDown)
      element.addEventListener('pointerup', onPointerUp)
      element.addEventListener('keydown', onKeyDown)

      /**
       * 场景同步入口：宿主路径走 `dispatchSceneChange`（按注册顺序广播，两个
       * 场景 provider 各自只处理带自己 detail 键的批次）；旧路径直接 update。
       * 一次订阅回调只广播一次，同一帧不会因为"体变了 + 结果变了"重复全量重建。
       */
      function syncSolid(snapshot) {
        const change = { kind: 'rebuild', detail: { solid: snapshot } }
        if (viewportHost !== null) viewportHost.dispatchSceneChange(change)
        else bodiesSceneProvider.update(change)
      }
      function syncBrep(brep) {
        const change = { kind: 'rebuild', detail: { brep } }
        if (viewportHost !== null) viewportHost.dispatchSceneChange(change)
        else resultsSceneProvider.update(change)
      }

      const unsubscribe = session.subscribe(syncSolid)
      syncSolid(session.getState())

      /** B-rep 会话订阅：结果网格/显示模式变化时重建结果 overlay。 */
      const brepSession = options.brepSession ?? null
      function applyBrepState(brep) {
        lastBrep = brep
        rebuildBrepResults()
        applySelectionAppearance()
        requestRender()
      }
      const unsubscribeBrep =
        typeof brepSession?.subscribe === 'function'
          ? brepSession.subscribe(syncBrep)
          : () => {}
      if (typeof brepSession?.state === 'function') syncBrep(brepSession.state())

      resize()
      // 首帧之后再量一次：面板刚挂载时容器可能还在做布局（host.resize 幂等）。
      initialResizeFrame = requestAnimationFrame(() => {
        initialResizeFrame = 0
        if (!disposed) resize()
      })

      const view = {
        fit,
        /** 保存当前三维视口（画面 + 坐标轴/提示等 DOM 叠加层）为 PNG。 */
        screenshot: () => saveViewportScreenshot(root, { filenamePrefix: 'cad3d' }),
        /** 顶/前/右/等轴标准视图；未知名字返回 null。 */
        setView,
        /** 当前相机状态（验收脚本判断标准视图是否生效；P212 起含 fov/zoom/投影）。 */
        cameraState: () => ({
          position: camera.position.toArray(),
          target: controls.target.toArray(),
          up: camera.up.toArray(),
          fov: camera.fov,
          zoom: camera.zoom,
          projection: camera.isOrthographicCamera === true ? 'orthographic' : 'perspective',
        }),
        isMounted: () => true,
        /** 屏幕坐标拾取实体；返回 `{bodyId, faceId, triangleIndex, distance}` 或 null。 */
        pickBody: pickBodyAt,
        /** 实体包围盒中心 → 页面 CSS 坐标（验收脚本用）。 */
        projectBody,
        /** 实体世界包围盒（Gumball 中心/框选；没有该体返回 null）。 */
        bodyInfo,
        /**
         * 只读网格快照（M0，ADR-0064 §3）。
         *
         * 既是给日照插件（经 `api.viewport.sceneMesh()`）的数据来源，也是
         * 真机验收的直接入口：`view.sceneMesh()?.meshes` 就是"当前可见实体"。
         * 未接 `api.viewport`（旧宿主）时返回 null。
         */
        sceneMesh: () => sceneMeshSource?.snapshot() ?? null,
        /** 指定体的 three 对象（Gumball 外部目标预览用；未知 id 跳过）。 */
        bodyObjects: (ids) =>
          (Array.isArray(ids) ? ids : []).flatMap((id) => {
            const entry = entries.get(String(id))
            return entry === undefined ? [] : [entry.object]
          }),
        /** 当前画出来的 B-rep 结果 overlay 数量（验收断言"结果真画了"）。 */
        brepObjectCount: () => resultEntries.size,
        // M7 显示分析：剖切裁剪与显示模式（状态在 index.js，视口只应用）。
        setClippingPlanes,
        clippingInfo,
        setDisplayMode,
        displayInfo,
        /**
         * 视口布局只读快照（P294 真机验收用）。
         *
         * 坐标轴是 WebGL 小视口，DOM 里没有对应元素；验收要断言它在左上角，
         * 只能由视口自己给出落点。这里复用渲染同一份 `gizmoLayout`，不另写
         * 一套换算（否则"验收通过、画面在别处"）。
         */
        viewportDiagnostics: () => {
          const width = renderer.domElement.clientWidth || root.clientWidth || 0
          const height = renderer.domElement.clientHeight || root.clientHeight || 0
          // P312：坐标轴字母的“底透明”只能从贴图像素证明；把每个标签的
          // 左上角 alpha 与材质 alphaTest 一起给出（不读画面，读同一张贴图）。
          const gizmoLabels = []
          for (const child of gizmo.scene.children) {
            const text = child?.userData?.label
            const canvas = child?.material?.map?.image
            if (typeof text !== 'string' || canvas === undefined || canvas === null) continue
            let cornerAlpha = null
            try {
              const context = canvas.getContext?.('2d')
              if (context !== null && context !== undefined) {
                cornerAlpha = context.getImageData(0, 0, 1, 1).data[3]
              }
            } catch {
              cornerAlpha = null
            }
            gizmoLabels.push({
              text,
              cornerAlpha,
              alphaTest: typeof child.material.alphaTest === 'number' ? child.material.alphaTest : 0,
            })
          }
          return {
            width,
            height,
            gizmo: gizmoLayout({ width, height, size: GIZMO_SIZE, margin: GIZMO_MARGIN }),
            gizmoLabels,
          }
        },
        // 几何覆盖层需要的句柄（scene/camera/renderer/DOM/按需渲染）。
        // 只暴露已有对象，不改变视口的渲染/控制逻辑。
        scene,
        camera,
        renderer,
        domElement: renderer.domElement,
        controls,
        requestRender,
        /**
         * Phase 7 宿主/provider 只读诊断（真机验收断言"真的走了新路径"）。
         *
         * 两条路径都返回同一个形状：`mode` 区分 host/legacy，`providers` 是
         * 四个适配层 provider 的调用计数（拾取次数、重建次数、gizmo pass 数）。
         */
        hostDiagnostics: () => ({
          mode: viewportHost === null ? 'legacy' : 'host',
          hostFailure:
            hostFailure === null
              ? null
              : String(hostFailure?.message ?? hostFailure),
          frameCount: viewportHost === null ? null : viewportHost.state.frameCount,
          width: viewportHost === null ? null : viewportHost.state.width,
          height: viewportHost === null ? null : viewportHost.state.height,
          pixelRatio: viewportHost === null ? null : viewportHost.state.pixelRatio,
          disposed: viewportHost === null ? false : viewportHost.state.disposed,
          canvasConnected:
            viewportHost === null ? null : viewportHost.domElement.isConnected === true,
          rendererMatches: viewportHost === null ? null : viewportHost.renderer === renderer,
          cameraMatches: viewportHost === null ? null : viewportHost.camera === camera,
          controlsMatches: viewportHost === null ? null : viewportHost.controls === controls,
          sceneProviderIds:
            viewportHost === null
              ? [CAD3D_BODIES_PROVIDER_ID, CAD3D_RESULTS_PROVIDER_ID]
              : [...viewportHost.sceneProviderIds],
          pickProviderIds:
            viewportHost === null
              ? [CAD3D_PICK_PROVIDER_ID]
              : [...viewportHost.pickProviderIds],
          overlayProviderIds:
            viewportHost === null
              ? [CAD3D_GIZMO_PROVIDER_ID]
              : [...viewportHost.overlayProviderIds],
          providers: {
            bodies: bodiesSceneProvider.stats(),
            results: resultsSceneProvider.stats(),
            pick: bodyPickProvider.stats(),
            gizmo: gizmoOverlayProvider.stats(),
          },
        }),
        /**
         * 注册一个额外包围盒来源：`() => ({min:[x,y,z], max:[x,y,z]}) | null`。
         * 返回注销函数。`fit()` 会把所有来源与 body 包围盒合并。
         */
        addBoundsProvider(provider) {
          if (typeof provider !== 'function') return () => {}
          boundsProviders.add(provider)
          return () => {
            boundsProviders.delete(provider)
          }
        },
      }
      options.onViewChange?.(view)

      return () => {
        disposed = true
        if (frame !== 0) cancelAnimationFrame(frame)
        frame = 0
        if (initialResizeFrame !== 0) cancelAnimationFrame(initialResizeFrame)
        initialResizeFrame = 0
        unsubscribe()
        unsubscribeBrep()
        // 背景偏好的订阅与当前背景纹理同生命周期：先退订，再释放。
        unsubscribeBackground()
        backgroundController.dispose()
        // M0：先把视口从服务上摘下来（宿主 destroy 前），再退订网格来源：
        // detach 会按注册倒序把**其它插件**的 provider 从宿主移除，避免
        // 宿主 dispose 与服务的 attached 状态不一致；来源退订保证面板重建
        // 期间 `sceneMesh()` 不会读到已释放的 entries。
        try {
          detachViewportService?.()
        } catch (error) {
          console.warn(
            '[bio-plugin-cad3d] api.viewport detach 失败：' +
              (error instanceof Error ? error.message : String(error)),
          )
        }
        detachViewportService = null
        unregisterSceneMeshSource()
        element.removeEventListener('pointerdown', onPointerDown)
        element.removeEventListener('pointerup', onPointerUp)
        element.removeEventListener('keydown', onKeyDown)
        if (viewportHost === null) {
          controls.removeEventListener('change', requestRender)
          observer?.disconnect()
          if (observer === null) globalThis.removeEventListener?.('resize', resize)
        }
        picker.dispose()
        for (const entry of entries.values()) disposeEntry(entry)
        entries.clear()
        invalidatePickEntries()
        for (const entry of resultEntries.values()) disposeResultEntry(entry)
        resultEntries.clear()
        clearFaceHighlight()
        boundsProviders.clear()
        section.dispose()
        if (viewportHost !== null) {
          // 宿主按注册倒序释放 provider（gizmo.dispose → 摘组），再释放
          // controls / renderer / 画布；域几何已在上面释放。
          try {
            viewportHost.dispose()
          } finally {
            root.remove()
            options.onViewChange?.(null)
          }
          return
        }
        // 旧路径：provider 生命周期由本文件持有（与 Phase 5 结构视口同构）。
        bodiesSceneProvider.dispose()
        resultsSceneProvider.dispose()
        gizmoOverlayProvider.dispose()
        legacyProviderOwnership?.dispose()
        scene.remove(resultsGroup)
        controls.dispose()
        renderer.dispose()
        root.remove()
        options.onViewChange?.(null)
      }
    },
  }
}
