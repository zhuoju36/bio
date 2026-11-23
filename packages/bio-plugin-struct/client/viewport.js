/**
 * 结构视口面板（主屏槽位）。
 *
 * 这是**插件贡献的面板**：它知道"我有一个 three.js 场景、我要画构件/支座/荷载/
 * 结果"，对外壳一无所知；外壳也只知道它是个面板（ADR-0015）。
 *
 * ## 场景组成
 *
 *  - 主场景：Z 轴向上的透视相机 + OrbitControls（与求解器同一坐标约定，
 *    见 `docs/identity-and-spatial.md`）；环境光 + 主/补两盏方向光；
 *    随模型尺寸自适应的地面网格；深色渐变背景。
 *  - 第二个小场景：右下角三维坐标轴 gizmo。它是**真三维**（独立的 scene +
 *    正交相机，每帧复制主相机朝向），不是一张固定方向的小图。
 *  - 组：构件 / 板墙 / 未激活幽灵 / 支座 / 荷载 / 标签 / 变形 / 内力旗 / 选中。
 *
 * ## 数据从哪里来
 *
 *  - 构件、结点、支座掩码、位移/反力：`/api/state` + `/api/solve`（store）；
 *  - 截面真实尺寸、板/墙角点、荷载样式：`/api/struct/state` 的 `document`
 *    （只读，store 里叫 `document`）。`/api/state` 只有截面**名**，画不出
 *    真实的 300×600 盒子；没有文档时退化为解析截面名并显式提示。
 *
 * ## 结论性的数据缺口
 *
 * 内力图/应力云图需要 `CaseResult.localEndForces`，但当前 `/api/solve`
 * （`examples/bio-demo-web/src/solve.ts` 的 `casesOf`）只序列化位移与反力。
 * 本视口已经实现"端力 → 内力采样 → 三角带旗帜"的完整路径；数据缺失时
 * **显式提示**（不是画假图，也不是静默什么都不画）。解锁条件写在内力渲染处。
 *
 * ## 性能与生命周期
 *
 *  - 只在"需要时"渲染：OrbitControls 交互/阻尼/相机动画/脏标记，空闲不占帧；
 *  - 每类重建各自独立（模型/荷载/结果/选中），拖动变形倍数不会重建模型；
 *  - 重建时释放旧几何/贴图/非共享材质，卸载时 `renderer.dispose()` 并摘监听。
 */
import * as THREE from 'three'
import { OrbitControls } from '/vendor/jsm/controls/OrbitControls.js'

import { createWarnOnce, displacedPoint, displacementMismatch, rotationAt } from './deformation.js'
import * as G from './geometry.js'
import * as L from './loads.js'
import { createViewportPanel } from './panel-meta.js'
import {
  buildArrowRow,
  buildForceFlag,
  buildLabel,
  buildMemberMesh,
  buildNodalArrow,
  buildPlateMesh,
  buildSupportGroup,
  createGizmo,
  createPalette,
  disposeObject,
  gradientTexture,
  paintUtilization,
} from './scene.js'
import { store } from './store.js'

/** 右下角 gizmo 的像素尺寸与边距（与 CSS 图例错开）。 */
const GIZMO_SIZE = 92
const GIZMO_MARGIN = 14

/** 结果视图的显示名。 */
const VIEW_LABEL = {
  deformation: '变形',
  moment: '弯矩 M',
  shear: '剪力 V',
  axial: '轴力 N',
  stress: '应力 / 利用率',
}

/** 结果视图 → 端力分量（与 loads.js 的 VIEW_COMPONENT 保持一致）。 */
const VIEW_COMPONENT = { moment: 'Mz', shear: 'Vy', axial: 'N' }

/** 内力图在截面平面里的偏移方向：Mz 绕局部 z 弯 → 画在局部 y（width）。 */
const COMPONENT_PLANE = { Mz: 'width', My: 'height', Vy: 'width', Vz: 'height', N: 'width' }

const DASH = '—'

function vec3(vector) {
  return new THREE.Vector3(vector[0], vector[1], vector[2])
}

export const viewportPanel = createViewportPanel(function mount(container) {
    // ── DOM 骨架 ─────────────────────────────────────────────
    const wrapper = document.createElement('div')
    wrapper.className = 'bio-viewport'
    wrapper.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:#0b1015;'
    container.append(wrapper)

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.domElement.tabIndex = 0
    renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;outline:none;touch-action:none;'
    wrapper.append(renderer.domElement)

    /** 左上角图例（HTML 允许：它是控件/图例，不是模型图元）。 */
    const hud = document.createElement('div')
    hud.style.cssText =
      'position:absolute;left:12px;top:12px;max-width:calc(100% - 260px);' +
      'padding:6px 9px;border-radius:4px;background:rgba(13,18,24,.82);' +
      'border:1px solid #26313d;color:#7d8b9a;font:11px/1.6 ui-sans-serif,system-ui,sans-serif;' +
      'pointer-events:none;white-space:nowrap;'
    wrapper.append(hud)

    /** 左下角问题清单：数据缺失/不支持的显式提示。 */
    const notices = document.createElement('div')
    notices.style.cssText =
      'position:absolute;left:12px;bottom:12px;max-width:min(560px,calc(100% - 150px));' +
      'display:flex;flex-direction:column;gap:4px;pointer-events:none;' +
      'font:11px/1.55 ui-sans-serif,system-ui,sans-serif;'
    wrapper.append(notices)

    /** 右下角色标（HTML 图例；模型本身仍是三维）。 */
    const colorbar = document.createElement('div')
    colorbar.style.cssText =
      'position:absolute;right:12px;bottom:120px;width:150px;display:none;' +
      'padding:8px 10px;border-radius:4px;background:rgba(13,18,24,.86);' +
      'border:1px solid #26313d;color:#7d8b9a;font:11px ui-sans-serif,system-ui,sans-serif;'
    wrapper.append(colorbar)

    /** 顶部临时提示（"未实现"之类）。 */
    const toast = document.createElement('div')
    toast.style.cssText =
      'position:absolute;left:50%;top:12px;transform:translateX(-50%);display:none;' +
      'padding:6px 12px;border-radius:4px;background:rgba(37,29,16,.95);' +
      'border:1px solid #7a5a25;color:#ffd9a0;font:12px ui-sans-serif,system-ui,sans-serif;'
    wrapper.append(toast)

    /** 右键上下文菜单（占位：只渲染菜单 + "未实现"提示）。 */
    const menu = document.createElement('div')
    menu.style.cssText =
      'position:absolute;z-index:20;display:none;min-width:158px;padding:4px;' +
      'background:rgba(13,18,24,.97);border:1px solid #33414e;border-radius:5px;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.45);font:12px ui-sans-serif,system-ui,sans-serif;'
    wrapper.append(menu)

    let toastTimer = 0
    const showToast = (text) => {
      toast.textContent = text
      toast.style.display = 'block'
      window.clearTimeout(toastTimer)
      toastTimer = window.setTimeout(() => {
        toast.style.display = 'none'
      }, 2600)
    }

    // ── 渲染器 / 相机 / 控制器 ──────────────────────────────
    const scene = new THREE.Scene()
    const background = gradientTexture('#0d1218', '#0b1015')
    if (background !== null) scene.background = background

    // 平台约定 Z 轴向上；three.js / OrbitControls 默认 Y 向上，必须显式指定。
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500)
    camera.up.set(0, 0, 1)
    camera.position.set(13, -10, 9)

    // Shift+左键临时改成平移：必须在 OrbitControls 读取 mouseButtons 之前设置。
    // 用 window 捕获阶段监听（事件先于 canvas 上的 controls 处理）最稳。
    const mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: null,
    }
    const onWindowPointerDown = (event) => {
      if (event.target !== renderer.domElement) return
      if (event.button === 0 && event.shiftKey) mouseButtons.LEFT = THREE.MOUSE.PAN
    }
    const onWindowPointerUp = () => {
      mouseButtons.LEFT = THREE.MOUSE.ROTATE
    }
    window.addEventListener('pointerdown', onWindowPointerDown, true)
    window.addEventListener('pointerup', onWindowPointerUp, true)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.mouseButtons = mouseButtons
    controls.target.set(3, 0, 2)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.screenSpacePanning = true
    controls.zoomSpeed = 0.9

    // ── 光照：环境光 + 主光 + 补光 ──────────────────────────
    // 半球光沿 Y 轴取"天空/地面"，Z-up 下会把顶面照黑；方向光方向显式按 Z-up 摆。
    scene.add(new THREE.AmbientLight(0xbfd8ff, 0.95))
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.0)
    const fillLight = new THREE.DirectionalLight(0x9ec4e8, 0.7)
    scene.add(keyLight, keyLight.target, fillLight, fillLight.target)

    // ── 组 ─────────────────────────────────────────────────
    const groups = {}
    for (const name of [
      'members',
      'plates',
      'inactive',
      'restraints',
      'loads',
      'labels',
      'deformed',
      'internalForces',
      'selection',
    ]) {
      groups[name] = new THREE.Group()
      scene.add(groups[name])
    }

    /** 地面网格：尺寸随模型变化，所以每次重建模型都换一份。 */
    let grid = null

    const palette = createPalette()
    const gizmo = createGizmo()

    // ── 状态 ───────────────────────────────────────────────
    let disposed = false
    let rafId = 0
    let dirty = true
    let interacting = false
    let tween = null
    let sceneBox = new THREE.Box3(new THREE.Vector3(-5, -5, 0), new THREE.Vector3(5, 5, 4))
    let extent = 6
    let cloudValues = null // { map: Map<number, number>, min, max } 或 null
    let pickables = []
    /**
     * 结点坐标索引：id → `coords` 数组。
     *
     * **只存坐标、不存结点对象**（角点、支座锚点这些热路径只要坐标）。
     * 名字写全 `coordsByNodeId` 是为了让"这里拿到的是坐标数组"一眼可见——
     * 变形图曾经把这里当成结点对象去读 `.coords`，于是 `vec3(undefined)`
     * 抛 TypeError（见 `rebuildDeformation` 处的注释）。
     */
    const coordsByNodeId = new Map()
    /** 结点对象索引：id → 派生 IR 的结点（变形图同时需要 `id` 与 `coords`）。 */
    const nodesByNodeId = new Map()
    let docMembers = new Map()
    let plateCornerCache = new Map()
    let loadEntries = []
    const notes = { model: [], loads: [], results: [] }

    /**
     * 同一原因只打一次 warning（去重规则在 `deformation.js` 里，Node 测试可覆盖）。
     * 用户能看到的持久提示在画布左下角的问题清单里。
     */
    const warnOnce = createWarnOnce((message) => console.warn(`[bio-plugin-struct] ${message}`))

    let lastFitGeometry = null

    // ── 渲染循环（按需）────────────────────────────────────
    const schedule = () => {
      if (rafId !== 0 || disposed) return
      rafId = requestAnimationFrame(frame)
    }
    const requestRender = () => {
      dirty = true
      schedule()
    }

    const renderGizmo = () => {
      const width = renderer.domElement.clientWidth
      const height = renderer.domElement.clientHeight
      if (width <= 0 || height <= 0) return
      gizmo.follow(camera, controls.target)
      renderer.autoClear = false
      renderer.setScissorTest(true)
      renderer.setViewport(width - GIZMO_SIZE - GIZMO_MARGIN, GIZMO_MARGIN, GIZMO_SIZE, GIZMO_SIZE)
      renderer.setScissor(width - GIZMO_SIZE - GIZMO_MARGIN, GIZMO_MARGIN, GIZMO_SIZE, GIZMO_SIZE)
      renderer.clearDepth()
      renderer.render(gizmo.scene, gizmo.camera)
      renderer.setScissorTest(false)
      renderer.setViewport(0, 0, width, height)
      renderer.autoClear = true
    }

    const stepTween = () => {
      if (tween === null) return false
      const t = Math.min(1, (performance.now() - tween.start) / tween.duration)
      // ease-in-out（200ms 的过渡要能看出"到了"，但不能拖）。
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
      camera.position.lerpVectors(tween.fromPosition, tween.toPosition, eased)
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, eased)
      if (t >= 1) tween = null
      return true
    }

    function frame() {
      rafId = 0
      if (disposed) return
      const moved = controls.update()
      const tweening = stepTween()
      if (moved || dirty || tweening) {
        renderer.render(scene, camera)
        renderGizmo()
        dirty = false
      }
      if (moved || tweening || interacting) schedule()
    }

    controls.addEventListener('start', () => {
      interacting = true
      schedule()
    })
    controls.addEventListener('end', () => {
      interacting = false
      requestRender()
    })

    /** 相机过渡（120–200ms）：预设视图与 fit 共用。 */
    const animateCamera = (position, target, duration = 200) => {
      tween = {
        start: performance.now(),
        duration,
        fromPosition: camera.position.clone(),
        toPosition: position.clone(),
        fromTarget: controls.target.clone(),
        toTarget: target.clone(),
      }
      requestRender()
    }

    // ── 数据索引 ───────────────────────────────────────────
    const indexNodes = () => {
      coordsByNodeId.clear()
      nodesByNodeId.clear()
      for (const node of store.geometry?.nodes ?? []) {
        if (Array.isArray(node?.coords)) {
          coordsByNodeId.set(node.id, node.coords)
          nodesByNodeId.set(node.id, node)
        }
      }
      docMembers = new Map()
      for (const member of store.document?.members ?? []) {
        if (member !== null && typeof member === 'object' && Number.isFinite(member.id)) {
          docMembers.set(member.id, member)
        }
      }
      plateCornerCache = new Map()
    }

    const docMemberOf = (member) => docMembers.get(member?.id)

    const isPlateMember = (member) => {
      if (member?.type === 'shell4') return true
      const kind = docMemberOf(member)?.kind
      return kind === 'slab' || kind === 'wall'
    }

    /**
     * 板/墙角点：文档的 `corners` 优先（权威），否则用派生的 4 个结点。
     *
     * 缓存键必须带 **elementId**：一块板派生多个 shell 单元时，每个单元的
     * 4 个结点不同；只按构件 id 缓存会让所有单元都拿到第一块的角点。
     * 有文档 `corners` 时整块板只画一次，键里的 elementId 无关紧要。
     */
    const cornersOf = (member) => {
      const id = member?.id
      const cacheKey = `${String(id)}:${String(member?.elementId ?? '')}`
      if (plateCornerCache.has(cacheKey)) return plateCornerCache.get(cacheKey)
      let corners = null
      const documentCorners = docMemberOf(member)?.corners
      if (Array.isArray(documentCorners) && documentCorners.length >= 4) {
        corners = documentCorners.slice(0, 4).map((corner) => [corner[0], corner[1], corner[2]])
      } else if (Array.isArray(member?.nodeIds) && member.nodeIds.length >= 4) {
        const points = member.nodeIds.slice(0, 4).map((nodeId) => coordsByNodeId.get(nodeId))
        if (points.every((point) => Array.isArray(point))) {
          corners = points.map((point) => [point[0], point[1], point[2]])
        }
      }
      plateCornerCache.set(cacheKey, corners)
      return corners
    }

    const sectionSizeOf = (member) => G.sectionSize(member, store.document?.sections)
    // `/api/state` 的构件行不带 `sectionId`（那是文档成员的字段），所以第二个来源
    // 必须经 `docMemberOf` 把单元接回文档，否则 16 块板都会退回默认 0.2 m。
    const thicknessOf = (member) =>
      G.plateThickness(member, store.document?.sections, docMemberOf(member))
    const memberKindOf = (member) => {
      if (isPlateMember(member)) return 'slab'
      const kind = docMemberOf(member)?.kind
      if (typeof kind === 'string') return kind
      // 没有文档时按几何近似：竖向（|Δz| 大于水平长度）当柱，其余当梁。
      // 只是配色/分区用的视觉提示，不参与任何计算。
      if (Array.isArray(member?.from) && Array.isArray(member?.to)) {
        const dz = Math.abs(member.to[2] - member.from[2])
        const horizontal = Math.hypot(member.to[0] - member.from[0], member.to[1] - member.from[1])
        if (dz > horizontal) return 'column'
      }
      return 'beam'
    }

    const baseMaterialFor = (mesh) => {
      if (mesh.userData.plate) return palette.plate
      return mesh.userData.kind === 'column' ? palette.column : palette.beam
    }

    // ── 包围盒 / 相机适配 ──────────────────────────────────
    const selectedMeshes = () => {
      if (store.selection === null) return []
      return pickables.filter((mesh) => mesh.userData.memberId === store.selection)
    }

    /** 包围盒直接由**已建好的网格**求（板/墙自然包含在内）。 */
    const boundsOf = (meshes) => {
      const box = new THREE.Box3()
      for (const mesh of meshes) box.expandByObject(mesh)
      if (!box.isEmpty()) return box
      // 没有网格时（几何为空/全部坏数据）退化为结点包围盒，避免相机原地不动。
      const nodes = store.geometry?.nodes ?? []
      if (nodes.length === 0) return null
      const fallback = new THREE.Box3()
      for (const node of nodes) {
        if (Array.isArray(node.coords)) fallback.expandByPoint(vec3(node.coords))
      }
      return fallback.isEmpty() ? null : fallback
    }

    const applyFit = (box, animate) => {
      if (box === null) return
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      const radius = Math.max(sphere.radius, 0.5)
      const distance = G.fitDistance(radius, camera.fov, camera.aspect, 1.2)
      const direction = new THREE.Vector3().subVectors(camera.position, controls.target)
      if (direction.lengthSq() < 1e-9) direction.set(0.75, -0.85, 0.6)
      direction.normalize()
      const position = sphere.center.clone().addScaledVector(direction, distance)
      camera.near = Math.max(0.02, radius * 0.01)
      camera.far = Math.max(400, radius * 200)
      camera.updateProjectionMatrix()
      controls.minDistance = radius * 0.15
      controls.maxDistance = radius * 40
      if (animate) animateCamera(position, sphere.center, 200)
      else {
        camera.position.copy(position)
        controls.target.copy(sphere.center)
        controls.update()
        requestRender()
      }
    }

    const fitToView = (scope = 'all', animate = true) => {
      const meshes = scope === 'selection' ? selectedMeshes() : pickables
      applyFit(boundsOf(meshes.length > 0 ? meshes : pickables), animate)
    }

    const applyPreset = (preset) => {
      const box = boundsOf(pickables)
      if (box === null) return
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      const radius = Math.max(sphere.radius, 0.5)
      const distance = G.fitDistance(radius, camera.fov, camera.aspect, 1.25)
      const directions = {
        1: new THREE.Vector3(0.75, -0.85, 0.6), // 透视（西南等轴）
        2: new THREE.Vector3(0, -1, 0), // 立面 X：沿 +Y 看 XZ 平面
        3: new THREE.Vector3(0.0001, -0.0001, 1), // 平面：俯视，留极小偏移避免 lookAt 退化
      }
      const direction = directions[preset]
      if (direction === undefined) return
      const position = sphere.center.clone().addScaledVector(direction.normalize(), distance)
      camera.near = Math.max(0.02, radius * 0.01)
      camera.far = Math.max(400, radius * 200)
      camera.updateProjectionMatrix()
      animateCamera(position, sphere.center, 200)
    }

    // ── 清空 / 释放 ────────────────────────────────────────
    const clearGroup = (group) => {
      if (group === null || group === undefined) return
      for (const child of [...group.children]) {
        group.remove(child)
        disposeObject(child)
      }
    }

    const clearAll = () => {
      for (const group of Object.values(groups)) clearGroup(group)
      if (grid !== null) {
        scene.remove(grid)
        disposeObject(grid)
        grid = null
      }
    }

    // ── 云图数据 ───────────────────────────────────────────
    /** 求解结果里的构件级利用率/应力（可选字段，尚无生产方）。 */
    const readCloudValues = () => {
      const caseResult = store.activeCase()
      const raw = caseResult?.memberUtilization ?? caseResult?.utilization
      const map = new Map()
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item === null || typeof item !== 'object') continue
          if (!Number.isFinite(item.memberId) || !Number.isFinite(item.value)) continue
          map.set(item.memberId, item.value)
        }
      } else if (raw !== null && typeof raw === 'object') {
        for (const [key, value] of Object.entries(raw)) {
          const id = Number(key)
          if (Number.isInteger(id) && Number.isFinite(value)) map.set(id, value)
        }
      }
      if (map.size === 0) return null
      let min = Infinity
      let max = -Infinity
      for (const value of map.values()) {
        min = Math.min(min, value)
        max = Math.max(max, value)
      }
      return { map, min, max }
    }

    const cloudWanted = () => store.resultView === 'stress' && readCloudValues() !== null

    const paintCloud = (mesh, memberId) => {
      if (cloudValues === null) return
      const value = cloudValues.map.get(memberId)
      if (value === undefined) return
      paintUtilization(mesh, G.colorScale(value, cloudValues.min, cloudValues.max), palette.cloud)
    }

    // ── 模型重建 ───────────────────────────────────────────
    const rebuildModel = ({ fit = false } = {}) => {
      clearGroup(groups.members)
      clearGroup(groups.plates)
      clearGroup(groups.inactive)
      clearGroup(groups.restraints)
      clearGroup(groups.selection)
      pickables = []
      notes.model = []
      cloudValues = cloudWanted() ? readCloudValues() : null

      const geometry = store.geometry
      if (geometry === null) {
        extent = 6
        return
      }

      const inactive = new Set((store.inactiveMemberIds ?? []).map(Number))
      let fallbackSections = 0
      let fallbackThickness = 0
      let invalidMembers = 0

      // 第一遍：算出每个构件画什么（真实截面尺寸/角点）。
      const visuals = []
      const seenPlates = new Set()
      for (const member of geometry.members ?? []) {
        if (member === null || typeof member !== 'object') continue
        if (isPlateMember(member)) {
          // 有文档 `corners` 时，一根板会派生多个 shell 单元——只画一次整块板，
          // 否则同一块板会被重复叠画。没有文档时按单元逐个画（各单元的 4 个
          // 结点正好铺满整块板），不能去重，否则只画出第一块单元。
          const hasDocumentCorners = Array.isArray(docMemberOf(member)?.corners)
          if (hasDocumentCorners && seenPlates.has(member.id)) continue
          if (hasDocumentCorners) seenPlates.add(member.id)
          const corners = cornersOf(member)
          if (corners === null) {
            invalidMembers += 1
            continue
          }
          const thickness = thicknessOf(member)
          if (thickness.source === 'fallback') fallbackThickness += 1
          visuals.push({ kind: 'plate', member, corners, thickness: thickness.thickness })
        } else {
          const size = sectionSizeOf(member)
          if (size.source === 'fallback') fallbackSections += 1
          if (!Array.isArray(member.from) || !Array.isArray(member.to)) {
            invalidMembers += 1
            continue
          }
          visuals.push({ kind: 'member', member, size })
        }
      }

      // 第二遍：建网格。
      for (const visual of visuals) {
        const member = visual.member
        const inactiveHere = inactive.has(member.id)
        if (visual.kind === 'plate') {
          const mesh = buildPlateMesh(
            visual.corners,
            visual.thickness,
            palette.plate,
            member.id,
          )
          if (mesh === null) {
            invalidMembers += 1
            continue
          }
          mesh.userData.plate = true
          mesh.userData.kind = 'slab'
          paintCloud(mesh, member.id)
          if (inactiveHere) {
            mesh.material = palette.ghost
            groups.inactive.add(mesh)
            addDashedEdges(mesh, groups.inactive)
          } else {
            groups.plates.add(mesh)
            pickables.push(mesh)
          }
          continue
        }
        const built = buildMemberMesh(member, visual.size, palette.beam)
        if (built === null) {
          invalidMembers += 1
          continue
        }
        const { mesh } = built
        const kind = memberKindOf(member)
        mesh.userData.kind = kind
        mesh.material = kind === 'column' ? palette.column : palette.beam
        paintCloud(mesh, member.id)
        if (inactiveHere) {
          // 施工阶段未激活：半透明幽灵 + 虚线边（不是把构件藏掉）。
          mesh.material = palette.ghost
          groups.inactive.add(mesh)
          addDashedEdges(mesh, groups.inactive)
        } else {
          groups.members.add(mesh)
          pickables.push(mesh)
        }
      }

      // 包围盒：**由已建网格求**，板/墙自然算进去（任务点名的验收点）。
      const box = boundsOf(pickables)
      if (box !== null) {
        sceneBox = box
        const size = box.getSize(new THREE.Vector3())
        extent = Math.max(size.x, size.y, size.z, 1)
      }

      // 支座：从结点向下画（墩/锥/滚轴/螺旋弹簧）。
      const unit = Math.max(0.16, Math.min(1.2, extent * 0.05))
      for (const restraint of geometry.restraints ?? []) {
        const coords = coordsByNodeId.get(restraint?.node)
        if (!Array.isArray(coords)) continue
        groups.restraints.add(buildSupportGroup(restraint, coords, unit, palette))
      }

      rebuildGrid()
      updateLights()
      updateCameraRange()

      if (fit || lastFitGeometry !== geometry) {
        lastFitGeometry = geometry
        fitToView('all', false)
      }

      if (fallbackSections > 0) {
        notes.model.push(
          `${fallbackSections} 根构件没有可用的截面尺寸（文档未载入），按默认 300×500 显示`,
        )
      }
      if (fallbackThickness > 0) {
        notes.model.push(G.fallbackThicknessNote(fallbackThickness))
      }
      if (invalidMembers > 0) {
        notes.model.push(`${invalidMembers} 个构件几何无效，已跳过绘制`)
      }
    }

    /** 幽灵构件的虚线边。`LineDashedMaterial` 必须 computeLineDistances。 */
    function addDashedEdges(mesh, group) {
      const edges = new THREE.EdgesGeometry(mesh.geometry, 20)
      const line = new THREE.LineSegments(edges, palette.ghostEdge)
      line.position.copy(mesh.position)
      line.quaternion.copy(mesh.quaternion)
      line.computeLineDistances()
      group.add(line)
    }

    const rebuildGrid = () => {
      if (grid !== null) {
        scene.remove(grid)
        disposeObject(grid)
        grid = null
      }
      const span = Math.max(sceneBox.max.x - sceneBox.min.x, sceneBox.max.y - sceneBox.min.y, 1)
      const { size, divisions } = G.niceGridSize(span, 1.5)
      grid = new THREE.GridHelper(size, divisions, 0x26313d, 0x1a232c)
      // GridHelper 在 XZ 平面（Y-up）；转到 XY 平面配合 Z-up。
      grid.rotation.x = Math.PI / 2
      const center = sceneBox.getCenter(new THREE.Vector3())
      grid.position.set(center.x, center.y, 0)
      scene.add(grid)
    }

    const updateLights = () => {
      const center = sceneBox.getCenter(new THREE.Vector3())
      const span = Math.max(extent, 1)
      keyLight.position.copy(center).add(new THREE.Vector3(1.0, -1.2, 2.1).multiplyScalar(span))
      keyLight.target.position.copy(center)
      fillLight.position.copy(center).add(new THREE.Vector3(-1.3, 1.0, 0.7).multiplyScalar(span))
      fillLight.target.position.copy(center)
      keyLight.target.updateMatrixWorld()
      fillLight.target.updateMatrixWorld()
    }

    const updateCameraRange = () => {
      const radius = Math.max(extent, 1)
      camera.near = Math.max(0.02, radius * 0.005)
      camera.far = Math.max(400, radius * 200)
      camera.updateProjectionMatrix()
      controls.minDistance = radius * 0.1
      controls.maxDistance = radius * 50
    }

    // ── 荷载重建 ───────────────────────────────────────────
    const rebuildLoads = () => {
      clearGroup(groups.loads)
      clearGroup(groups.labels)
      notes.loads = []
      loadEntries = []

      if (!store.showLoads) return
      if (store.document === null) {
        if (store.documentError !== null) {
          notes.loads.push(`荷载不可用：${store.documentError}`)
        } else {
          notes.loads.push('荷载不可用：尚未读取结构工作台文档（/api/struct/state）')
        }
        return
      }

      const expanded = L.expandCaseLoads(store.document, store.caseName)
      loadEntries = expanded.entries
      if (expanded.error !== null) notes.loads.push(expanded.error)
      if (expanded.entries.length === 0) return

      const maxima = L.maxLoadMagnitudes(expanded.entries)
      const maxArrow = Math.max(0.22, extent * 0.09)
      const labelHeight = Math.max(0.12, extent * 0.028)
      const memberById = new Map((store.geometry?.members ?? []).map((item) => [item.id, item]))
      const documentMembers = store.document.members ?? []

      for (const entry of expanded.entries) {
        const load = entry.load
        const scale = entry.factor
        if (load.kind === 'temperature') {
          notes.loads.push('温度荷载以约束应变参与求解，不绘制箭头')
          continue
        }
        if (load.kind === 'nodal') {
          const point = L.resolveNodalPoint(load, documentMembers)
          if (point === null) {
            notes.loads.push(`结点荷载找不到锚点（构件 #${String(load.member)}）`)
            continue
          }
          const { force, magnitude } = L.nodalForceVector(load.components)
          const label = L.loadLabel(load, scale)
          if (magnitude > 0 && maxima.nodal > 0) {
            const sign = scale >= 0 ? 1 : -1
            const direction = [
              (force[0] / magnitude) * sign,
              (force[1] / magnitude) * sign,
              (force[2] / magnitude) * sign,
            ]
            const length = L.arrowLength(magnitude * Math.abs(scale), maxima.nodal, maxArrow)
            // 尖端贴到锚定构件的截面表面（否则箭头会钻进 300×600 的梁里看不见）。
            const anchorMember = memberById.get(load.member)
            let tip = point
            if (anchorMember !== undefined) {
              const basis = G.memberBasis(anchorMember.from, anchorMember.to, anchorMember.bDir)
              const size = sectionSizeOf(anchorMember)
              const tipOffset =
                Math.abs(
                  direction[0] * basis.width[0] + direction[1] * basis.width[1] + direction[2] * basis.width[2],
                ) *
                  (size.b / 2) +
                Math.abs(
                  direction[0] * basis.height[0] + direction[1] * basis.height[1] + direction[2] * basis.height[2],
                ) *
                  (size.h / 2)
              tip = G.sub(point, G.mul(direction, tipOffset))
            }
            const arrow = buildNodalArrow(tip, direction, length, palette.loadNodal, palette)
            if (arrow !== null) {
              groups.loads.add(arrow)
              if (label !== null) {
                // 标签贴在箭头尾部（离开结点，不压住构件上的其他标注）。
                addLabel(label, G.sub(tip, G.mul(direction, length)), labelHeight)
              }
            }
          } else if (label !== null) {
            // 纯力矩：没有可画的方向，但数值标签仍要出现。
            addLabel(label, G.add(point, [0, 0, labelHeight]), labelHeight)
          }
          continue
        }
        if (load.kind === 'line') {
          const member = memberById.get(load.member)
          if (member === undefined) {
            notes.loads.push(`线荷载找不到构件 #${String(load.member)}`)
            continue
          }
          const basis = G.memberBasis(member.from, member.to, member.bDir)
          const directionVector = L.memberDirectionVector(load.direction, basis)
          if (directionVector === null) {
            notes.loads.push(`线荷载方向 ${String(load.direction)} 无法在三维里表达，已跳过`)
            continue
          }
          const q = Number.isFinite(load.q) ? load.q : 0
          const magnitude = Math.abs(q * scale)
          if (!(magnitude > 0) || !(maxima.line > 0)) continue
          const sign = q * scale >= 0 ? 1 : -1
          const direction = directionVector.map((value) => value * sign)
          const length = L.arrowLength(magnitude, maxima.line, maxArrow)
          const size = sectionSizeOf(member)
          // 尖端贴到截面表面：只在力的方向上计算截面投影。
          const tipOffset =
            Math.abs(direction[0] * basis.width[0] + direction[1] * basis.width[1] + direction[2] * basis.width[2]) *
              (size.b / 2) +
            Math.abs(direction[0] * basis.height[0] + direction[1] * basis.height[1] + direction[2] * basis.height[2]) *
              (size.h / 2)
          const count = G.clamp(Math.round(basis.length / 0.55), 3, 14)
          const arrows = G.arrowsAlong({
            from: member.from,
            to: member.to,
            dir: direction,
            count,
            length,
            tipOffset,
          })
          groups.loads.add(buildArrowRow(arrows, palette.loadLine, palette))
          const label = L.loadLabel(load, scale)
          if (label !== null && arrows.length > 0) {
            const middle = arrows[Math.floor(arrows.length / 2)]
            addLabel(label, middle.origin, labelHeight)
          }
          continue
        }
        if (load.kind === 'surface') {
          const member = memberById.get(load.member)
          if (member === undefined) {
            notes.loads.push(`面荷载找不到板/墙 #${String(load.member)}`)
            continue
          }
          const corners = cornersOf(member)
          if (corners === null) {
            notes.loads.push(`面荷载所在构件 #${String(load.member)} 没有四角点，已跳过`)
            continue
          }
          const axes = G.plateAxes(corners)
          if (axes === null) {
            notes.loads.push(`面荷载所在构件 #${String(load.member)} 的角点退化，已跳过`)
            continue
          }
          const directionVector = L.plateDirectionVector(load.direction, axes)
          if (directionVector === null) {
            notes.loads.push(`面荷载方向 ${String(load.direction)} 无法在三维里表达，已跳过`)
            continue
          }
          const q = Number.isFinite(load.q) ? load.q : 0
          const magnitude = Math.abs(q * scale)
          if (!(magnitude > 0) || !(maxima.surface > 0)) continue
          const sign = q * scale >= 0 ? 1 : -1
          const direction = directionVector.map((value) => value * sign)
          const length = L.arrowLength(magnitude, maxima.surface, maxArrow)
          const solid = G.plateSolid(corners, thicknessOf(member).thickness)
          const area = solid?.area ?? 1
          const side = G.clamp(Math.round(Math.sqrt(area) / 0.65), 2, 5)
          const thickness = thicknessOf(member).thickness
          const arrows = G.arrowsOnQuad({
            corners,
            dir: direction,
            rows: side,
            cols: side,
            length,
            thickness,
          })
          groups.loads.add(buildArrowRow(arrows, palette.loadSurface, palette))
          const label = L.loadLabel(load, scale)
          if (label !== null) {
            const centroid = G.quadPoint(corners, 0.5, 0.5)
            const tail = G.add(centroid, G.mul(axes.e3, thickness / 2 + labelHeight * 1.4))
            addLabel(label, tail, labelHeight)
          }
        }
      }

      // 自重/体积力：默认关（一上来满屏箭头没有信息量）。
      if (store.showGravity) {
        const selfWeight = L.selfWeightEntries(store.document, store.caseName, documentMembers)
        if (selfWeight.multiplier > 0) {
          const maxWeight = Math.max(...selfWeight.entries.map((item) => item.weight), 0)
          for (const item of selfWeight.entries) {
            const member = memberById.get(item.memberId)
            if (member === undefined || !(maxWeight > 0)) continue
            const size = sectionSizeOf(member)
            const length = L.arrowLength(item.weight, maxWeight, maxArrow * 0.6)
            const tip = G.add(G.lerp(member.from, member.to, 0.5), [0, 0, size.h / 2])
            const arrow = G.forceArrow({ point: tip, dir: [0, 0, -1], length })
            if (arrow === null) continue
            groups.loads.add(buildNodalArrow(tip, [0, 0, -1], length, palette.loadGravity, palette))
          }
          if (selfWeight.entries.some((item) => !item.densityKnown)) {
            notes.loads.push('自重箭头按体积相对长度（材料未给密度，不能读成牛顿值）')
          }
        } else if (selfWeight.error === null) {
          notes.loads.push('当前工况没有自重系数（selfWeightMultiplier），未绘制自重箭头')
        }
      }
    }

    /**
     * 场景内的数值标签（`CanvasTexture` + `Sprite`，真三维位置）。
     *
     * @param {string} text
     * @param {number[]} position 世界坐标（标签中心）
     * @param {number} [worldHeight] 字高（米）
     */
    function addLabel(text, position, worldHeight) {
      if (!Array.isArray(position)) return
      const height = worldHeight ?? Math.max(0.12, extent * 0.026)
      const sprite = buildLabel(text, height)
      if (sprite === null) return
      sprite.position.set(position[0], position[1], position[2])
      groups.labels.add(sprite)
    }

    // ── 结果重建 ───────────────────────────────────────────
    /**
     * 变形图。
     *
     * 两条前置校验，任一失败就**整张不画**并把原因放进画布左下角的问题清单
     * （`notes.results`），而不是抛异常：
     *
     *  1. `displacements.length === nodes.length * dofs`：不等说明 `/api/solve`
     *     的位移与 `/api/state` 的结点不是同一份模型，按下标猜会画出别的模型；
     *  2. 每个结点都能在 `nodesByNodeId` 里找到（`displacedPoint` 自己还会
     *     跳过单点坏数据，并保证同一原因只 warning 一次）。
     *
     * **曾经的真 bug**：这里从 `nodeById` 取结点，而那张表存的是 `coords`
     * 数组本身，于是 `vec3(node.coords)` 收到 `undefined`，在 `vec3` 里抛
     * `TypeError: Cannot read properties of undefined (reading '0')`。
     * 索引现在分成 `coordsByNodeId` / `nodesByNodeId` 两张表，名字写清楚
     * 各自存什么，避免再被当成同一种东西。
     */
    const rebuildDeformation = (caseResult) => {
      const geometry = store.geometry
      const dofs = store.solution?.dofs ?? 6
      const scale = store.scale
      const nodes = geometry?.nodes ?? []
      const mismatch = displacementMismatch(caseResult.displacements, nodes.length, dofs)
      if (mismatch !== null) {
        notes.results.push(`变形图不可用：${mismatch}`)
        warnOnce(mismatch)
        return
      }
      for (const member of geometry?.members ?? []) {
        if (isPlateMember(member)) {
          const corners = cornersOf(member)
          const nodeIds = member.nodeIds ?? []
          if (corners === null || nodeIds.length < 4) continue
          const points = []
          for (let index = 0; index < 4; index += 1) {
            const point = displacedPoint(
              nodesByNodeId.get(nodeIds[index]),
              caseResult.displacements,
              dofs,
              scale,
              warnOnce,
            )
            if (point === undefined) {
              points.length = 0
              break
            }
            points.push(new THREE.Vector3(...point))
          }
          if (points.length !== 4) continue
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([...points, points[0].clone()]),
            palette.deformed,
          )
          line.renderOrder = 999
          groups.deformed.add(line)
          continue
        }
        const node0 = nodesByNodeId.get(member.nodeIds?.[0])
        const node1 = nodesByNodeId.get(member.nodeIds?.[1])
        if (node0 === undefined || node1 === undefined) continue
        const p0 = displacedPoint(node0, caseResult.displacements, dofs, scale, warnOnce)
        const p1 = displacedPoint(node1, caseResult.displacements, dofs, scale, warnOnce)
        if (p0 === undefined || p1 === undefined) continue
        const length = new THREE.Vector3(...node0.coords).distanceTo(new THREE.Vector3(...node1.coords))
        const m0 = rotationAt(node0, caseResult.displacements, dofs).map((value) => value * length * scale)
        const m1 = rotationAt(node1, caseResult.displacements, dofs).map((value) => value * length * scale)
        const points = G.hermiteCurvePoints(p0, p1, m0, m1, 24).map(
          (point) => new THREE.Vector3(...point),
        )
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), palette.deformed)
        line.renderOrder = 999
        groups.deformed.add(line)
      }
    }

    /** 当前工况里带跨间荷载（线荷载）的构件 id：端力线性插值在它们身上不成立。 */
    const memberIdsWithLineLoads = () => {
      const set = new Set()
      // 荷载开关关掉时 `loadEntries` 是空的，但内力图的线性假设仍要知道
      // "这根构件上有没有跨间线荷载"，所以按需重新展开一次（纯引用展开）。
      let entries = loadEntries
      if (entries.length === 0 && store.document !== null) {
        entries = L.expandCaseLoads(store.document, store.caseName).entries
      }
      for (const entry of entries) {
        if (entry.load?.kind === 'line' && Number.isFinite(entry.load.member)) set.add(entry.load.member)
      }
      return set
    }

    const rebuildInternalForces = (caseResult, component) => {
      notes.results = []
      const localEndForces = caseResult?.localEndForces ?? store.solution?.localEndForces ?? null
      const explicit = Array.isArray(caseResult?.memberForces) ? caseResult.memberForces : null
      const lineLoadMembers = memberIdsWithLineLoads()
      let rendered = 0
      let skippedByLoads = 0
      let firstError = ''
      const maxOffset = Math.max(0.18, extent * 0.12)

      for (const member of store.geometry?.members ?? []) {
        if (isPlateMember(member)) continue
        let stations = null
        if (explicit !== null) {
          const entry = explicit.find(
            (item) =>
              item !== null &&
              typeof item === 'object' &&
              item.memberId === member.id &&
              (item.component === undefined || item.component === component) &&
              Array.isArray(item.stations),
          )
          if (entry !== undefined) stations = entry.stations
        } else if (localEndForces !== null && Number.isFinite(member.elementId)) {
          if (lineLoadMembers.has(member.id)) {
            skippedByLoads += 1
            continue
          }
          const sampled = L.internalForceSamples(localEndForces, member.elementId, component)
          if (sampled.stations === null) {
            firstError ||= sampled.error
          } else {
            stations = sampled.stations
          }
        }
        if (stations === null) continue
        const basis = G.memberBasis(member.from, member.to, member.bDir)
        const planeDir = basis[COMPONENT_PLANE[component] ?? 'width']
        const flag = G.internalForceFlag({
          from: member.from,
          to: member.to,
          planeDir,
          stations,
          maxOffset,
        })
        if (flag === null) continue
        groups.internalForces.add(buildForceFlag(flag, palette))
        rendered += 1
      }

      if (rendered === 0) {
        if (localEndForces === null && explicit === null) {
          const reason =
            '求解响应不含单元端力：`/api/solve` 只序列化位移/反力。' +
            '视口已实现"端力→内力采样→三角带旗帜"的渲染路径，数据到位即生效；' +
            '需要求解响应提供 `cases[].localEndForces` 或 `cases[].memberForces`。'
          notes.results.push(`${VIEW_LABEL[store.resultView] ?? '内力图'}不可用：${reason}`)
        } else if (skippedByLoads > 0) {
          notes.results.push(
            `${skippedByLoads} 根构件带跨间线荷载：端力线性插值还原不了二次/三次内力分布，已跳过（不画错的直线）`,
          )
        } else if (firstError.length > 0) {
          notes.results.push(`内力图不可用：${firstError}`)
        } else {
          notes.results.push(
            '内力图不可用：结果里没有与构件 id 对应的单元端力（`geometry.members[].elementId` 或端力表为空）。',
          )
        }
      } else {
        notes.results.push(
          `内力图：${rendered} 根构件（${COMPONENT_PLANE[component] === 'width' ? '局部 y' : '局部 z'} 平面，` +
            `正/负两色，最大偏移 ${maxOffset.toFixed(2)} m）`,
        )
        if (skippedByLoads > 0) {
          notes.results.push(`${skippedByLoads} 根构件带跨间线荷载，内力图已跳过`)
        }
      }
    }

    const rebuildResults = () => {
      clearGroup(groups.deformed)
      clearGroup(groups.internalForces)
      notes.results = []
      const caseResult = store.activeCase()

      // 原构形与变形图：默认同时显示；取消"显示原构形"时隐藏实体构件，
      // 只留下琥珀色变形线（与真实软件的"仅显示变形后"一致）。
      updateVisibility()

      if (caseResult !== null && store.resultView === 'deformation') {
        rebuildDeformation(caseResult)
      }
      if (store.resultView === 'moment' || store.resultView === 'shear' || store.resultView === 'axial') {
        const component = VIEW_COMPONENT[store.resultView]
        rebuildInternalForces(caseResult, component)
      }
      if (store.resultView === 'stress') {
        cloudValues = readCloudValues()
        if (cloudValues === null) {
          notes.results.push(
            '应力/利用率云图不可用：求解响应没有 `memberUtilization`。视口已实现顶点着色与色标映射，数据到位即生效。',
          )
        } else {
          notes.results.push(
            `云图：${cloudValues.map.size} 根构件（${cloudValues.min.toFixed(3)} – ${cloudValues.max.toFixed(3)}，` +
              '蓝→绿→黄→红，超界夹紧）',
          )
        }
      }
      renderLegend()
    }

    /** 实体构件/板是否可见：只在"变形视图 + 取消显示原构形 + 有结果"时隐藏。 */
    const updateVisibility = () => {
      const hideOriginal =
        store.resultView === 'deformation' &&
        store.solution !== null &&
        store.activeCase() !== null &&
        !store.showUndeformed
      groups.members.visible = !hideOriginal
      groups.plates.visible = !hideOriginal
    }

    // ── 选中 ───────────────────────────────────────────────
    const updateSelection = () => {
      clearGroup(groups.selection)
      const cloudActive = cloudValues !== null && store.resultView === 'stress'
      for (const mesh of pickables) {
        if (cloudActive) continue
        const selected = mesh.userData.memberId === store.selection
        mesh.material = selected ? palette.selected : baseMaterialFor(mesh)
      }
      if (store.selection === null) {
        requestRender()
        return
      }
      const meshes = selectedMeshes()
      if (meshes.length === 0) {
        requestRender()
        return
      }
      const handleRadius = G.clamp(extent * 0.012, 0.055, 0.22)
      const handleMaterial = palette.handle
      const addedHandles = new Set()
      for (const mesh of meshes) {
        const edges = new THREE.EdgesGeometry(mesh.geometry, 20)
        const line = new THREE.LineSegments(edges, palette.edge)
        line.position.copy(mesh.position)
        line.quaternion.copy(mesh.quaternion)
        groups.selection.add(line)

        const member = (store.geometry?.members ?? []).find((item) => item.id === store.selection)
        const points = []
        if (member !== undefined) {
          if (isPlateMember(member)) {
            const corners = cornersOf(member)
            if (corners !== null) points.push(...corners)
          } else {
            points.push(member.from, member.to)
          }
        }
        for (const point of points) {
          const key = `${point[0].toFixed(4)},${point[1].toFixed(4)},${point[2].toFixed(4)}`
          if (addedHandles.has(key)) continue
          addedHandles.add(key)
          // 每个抓手各自一份几何：共享几何会在 clearGroup 时被 dispose 多次。
          const handle = new THREE.Mesh(new THREE.SphereGeometry(handleRadius, 14, 12), handleMaterial)
          handle.position.set(point[0], point[1], point[2])
          groups.selection.add(handle)
        }
      }
      requestRender()
    }

    // ── 图例 / 色标 / 提示 ─────────────────────────────────
    const renderLegend = () => {
      hud.textContent = ''
      if (store.geometry === null) {
        hud.textContent = store.status || '正在加载模型…'
        notices.textContent = ''
        colorbar.style.display = 'none'
        return
      }
      const addDot = (color, label) => {
        const dot = document.createElement('span')
        dot.style.cssText =
          `display:inline-block;width:9px;height:9px;border-radius:2px;background:${color};` +
          'margin:0 4px 0 8px;vertical-align:middle;'
        hud.append(dot, document.createTextNode(label))
      }
      addDot('#8fb8d8', '原始构架')
      if (store.solution !== null && store.resultView === 'deformation') {
        addDot('#ffb454', `变形（放大 ${store.scale}×）`)
      }
      const mode = VIEW_LABEL[store.resultView] ?? store.resultView
      const caseName = store.caseName === null ? DASH : store.caseName
      hud.append(document.createTextNode(`  ·  视图 ${mode}  ·  工况 ${caseName}`))

      // 色标：云图有数据时才显示（HTML 图例允许，模型本身仍是三维）。
      if (store.resultView === 'stress' && cloudValues !== null) {
        const stops = [0, 0.25, 0.5, 0.75, 1]
          .map((t) => {
            const [r, g, b] = G.colorScale(t * (cloudValues.max - cloudValues.min) + cloudValues.min, cloudValues.min, cloudValues.max)
            return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`
          })
          .join(',')
        colorbar.innerHTML =
          '<div style="display:flex;justify-content:space-between;margin-bottom:5px">' +
          '<span>利用率 / 应力</span><span style="color:#d8e2ec">云图</span></div>' +
          `<div style="height:9px;border-radius:2px;background:linear-gradient(90deg,${stops})"></div>` +
          `<div style="display:flex;justify-content:space-between;margin-top:4px;font-size:10px">` +
          `<span>${cloudValues.min.toFixed(3)}</span><span>${cloudValues.max.toFixed(3)}</span></div>`
        colorbar.style.display = 'block'
      } else {
        colorbar.style.display = 'none'
      }
    }

    const renderNotes = () => {
      notices.textContent = ''
      const lines = []
      if (store.documentError !== null && store.showLoads) lines.push(`荷载/截面数据：${store.documentError}`)
      for (const line of notes.model) lines.push(line)
      for (const line of notes.loads) lines.push(line)
      for (const line of notes.results) lines.push(line)
      // 最多显示 4 条：多了会盖住模型，完整信息在控制台/报告里。
      for (const line of lines.slice(0, 4)) {
        const item = document.createElement('div')
        item.textContent = `⚠ ${line}`
        item.style.cssText =
          'padding:4px 8px;border-radius:3px;background:rgba(38,29,16,.85);border:1px solid #5c4721;color:#e6c98f;'
        notices.append(item)
      }
    }

    // ── 交互：拾取 ─────────────────────────────────────────
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const canvas = renderer.domElement

    const pickAt = (event) => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return null
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const visiblePickables = pickables.filter(
        (mesh) => mesh.visible && (mesh.parent === null || mesh.parent.visible),
      )
      const hits = raycaster.intersectObjects(visiblePickables, false)
      return hits.length > 0 ? hits[0].object.userData.memberId ?? null : null
    }

    let pointerDown = null
    const onPointerDown = (event) => {
      canvas.focus({ preventScroll: true })
      hideMenu()
      pointerDown = { x: event.clientX, y: event.clientY, button: event.button }
      requestRender()
    }
    const onPointerUp = (event) => {
      if (pointerDown === null) return
      const start = pointerDown
      pointerDown = null
      if (start.button !== 0) return
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
      const id = pickAt(event)
      if (id === null) store.select(null)
      else store.select({ kind: 'member', id })
    }
    const onDoubleClick = (event) => {
      const id = pickAt(event)
      if (id !== null) store.select({ kind: 'member', id })
      fitToView(id !== null || store.selection !== null ? 'selection' : 'all', true)
    }

    // ── 交互：右键菜单 ─────────────────────────────────────
    const hideMenu = () => {
      menu.style.display = 'none'
    }
    const menuItems = [
      { label: '加荷载…', action: '加荷载' },
      { label: '释放约束…', action: '释放约束' },
      { label: '删除构件', action: '删除构件' },
    ]
    for (const item of menuItems) {
      const button = document.createElement('div')
      button.textContent = item.label
      button.style.cssText = 'padding:7px 10px;border-radius:3px;color:#c8d6e2;cursor:default;'
      button.addEventListener('mouseenter', () => {
        button.style.background = '#1d2a35'
      })
      button.addEventListener('mouseleave', () => {
        button.style.background = 'transparent'
      })
      button.addEventListener('click', () => {
        hideMenu()
        showToast(`「${item.action}」尚未实现（本任务只渲染菜单与占位提示）`)
      })
      menu.append(button)
    }
    const onContextMenu = (event) => {
      event.preventDefault()
      const rect = wrapper.getBoundingClientRect()
      const x = G.clamp(event.clientX - rect.left, 4, Math.max(4, rect.width - 172))
      const y = G.clamp(event.clientY - rect.top, 4, Math.max(4, rect.height - 120))
      menu.style.left = `${x}px`
      menu.style.top = `${y}px`
      menu.style.display = 'block'
    }
    const onWindowPointerDownHide = (event) => {
      if (!menu.contains(event.target)) hideMenu()
    }

    // ── 交互：键盘 ─────────────────────────────────────────
    const onKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault()
        fitToView('all', true)
        return
      }
      if (event.key === '1' || event.key === '2' || event.key === '3') {
        event.preventDefault()
        applyPreset(Number(event.key))
        return
      }
      if (event.key === 'Escape') {
        hideMenu()
        store.select(null)
      }
    }

    // ── 尺寸 ───────────────────────────────────────────────
    const resize = () => {
      const width = wrapper.clientWidth || 1
      const height = wrapper.clientHeight || 1
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      requestRender()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(wrapper)
    window.addEventListener('resize', resize)

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('dblclick', onDoubleClick)
    canvas.addEventListener('contextmenu', onContextMenu)
    canvas.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onWindowPointerDownHide, true)

    resize()
    // 首帧先给一个"看得到东西"的相机；几何到达后会 fit。
    controls.update()
    requestRender()

    // ── 数据订阅（按变化范围最小重建）──────────────────────
    let last = {
      geometry: undefined,
      document: undefined,
      solution: undefined,
      caseName: undefined,
      scale: undefined,
      selection: undefined,
      showUndeformed: undefined,
      showLoads: undefined,
      showGravity: undefined,
      resultView: undefined,
      inactive: '',
      cloud: false,
    }

    const sync = () => {
      if (disposed) return
      const cloud = cloudWanted()
      const geometryChanged = store.geometry !== last.geometry
      const documentChanged = store.document !== last.document
      const inactiveKey = (store.inactiveMemberIds ?? []).join(',')
      const inactiveChanged = inactiveKey !== last.inactive
      const solutionChanged = store.solution !== last.solution
      const caseChanged = store.caseName !== last.caseName
      const scaleChanged = store.scale !== last.scale
      const viewChanged = store.resultView !== last.resultView
      const selectionChanged = store.selection !== last.selection
      const loadsToggle = store.showLoads !== last.showLoads
      const gravityToggle = store.showGravity !== last.showGravity
      const ghostToggle = store.showUndeformed !== last.showUndeformed
      const cloudChanged = cloud !== last.cloud

      last = {
        geometry: store.geometry,
        document: store.document,
        solution: store.solution,
        caseName: store.caseName,
        scale: store.scale,
        selection: store.selection,
        showUndeformed: store.showUndeformed,
        showLoads: store.showLoads,
        showGravity: store.showGravity,
        resultView: store.resultView,
        inactive: inactiveKey,
        cloud,
      }

      // 云图颜色是**烘焙进几何**的：换了工况/结果而仍处于应力视图时，
      // 必须重建模型才能换色（否则还是上一工况的颜色）。
      const needsCloudRepaint = cloud && (solutionChanged || caseChanged)
      //
      // 单个渲染器异常不许拖垮 store：`store.emit` 已经有 per-subscriber 的
      // try/catch，但异常一旦从 `sync` 里逃出去，本帧剩下的
      // `renderNotes`/`requestRender` 就不执行，视口会停在半更新状态（旧变形
      // 图还挂在场景里、连提示都不刷新）。所以在**viewport 内部**兜住：
      // 把异常变成画布角落的一条提示，本次重建的其余部分照常收尾。
      try {
        if (geometryChanged || documentChanged || inactiveChanged || cloudChanged || needsCloudRepaint) {
          // 文档与几何是**两条异步到达的数据**（`/api/state` 先到、求解后的
          // `/api/struct/state` 后到）。文档晚到时必须重建 docMembers，否则
          // `docMemberOf()` 永远查不到板构件，板厚/角点都退回默认——这正是
          // "16 块板按 0.2 m 显示"的直接原因。
          if (geometryChanged || documentChanged) indexNodes()
          rebuildModel()
          rebuildLoads()
          rebuildResults()
          updateSelection()
        } else {
          if (solutionChanged || caseChanged || scaleChanged || viewChanged) rebuildResults()
          if (solutionChanged || caseChanged || loadsToggle || gravityToggle) rebuildLoads()
          if (selectionChanged) updateSelection()
          if (ghostToggle) updateVisibility()
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        notes.results.push(`视口重建失败：${message}（其余面板不受影响，数据变化时会重试）`)
        warnOnce(`视口重建异常：${message}`)
      }
      renderLegend()
      renderNotes()
      requestRender()
    }

    const unsubscribe = store.subscribe(sync)
    sync()

    return () => {
      disposed = true
      if (rafId !== 0) cancelAnimationFrame(rafId)
      observer.disconnect()
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointerdown', onWindowPointerDown, true)
      window.removeEventListener('pointerup', onWindowPointerUp, true)
      window.removeEventListener('pointerdown', onWindowPointerDownHide, true)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('dblclick', onDoubleClick)
      canvas.removeEventListener('contextmenu', onContextMenu)
      canvas.removeEventListener('keydown', onKeyDown)
      window.clearTimeout(toastTimer)
      unsubscribe()
      controls.dispose()
      clearAll()
      palette.dispose()
      gizmo.dispose()
      if (background !== null) background.dispose()
      renderer.dispose()
      renderer.domElement.remove()
      wrapper.remove()
    }
})
