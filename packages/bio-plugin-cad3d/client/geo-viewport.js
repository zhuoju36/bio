/**
 * 几何对象在**现有 three.js 视口**里的覆盖层 + 拾取。
 *
 * 覆盖层不重建场景/相机/渲染器，只往 `viewport.js` 暴露的 scene 里加一个
 * `THREE.Group`：
 *  - 点：每个点一个 `THREE.Points`（圆点，选中放大并变色）；
 *  - 直线/多段线：`THREE.LineSegments`（选中变色；闭合折线补回边）；
 *  - 圆/弧/椭圆/样条：`THREE.Line` 绘制采样折线，闭合曲线首尾相连，
 *    选中高亮与直线同一套材质逻辑（P170/M2a）；
 *  - 矩形面：两个三角形的 `THREE.Mesh`（DoubleSide、半透明）+ 边界线；
 *  - 三角网格（P176/M5b）：文档自带 base64 几何，画成 `THREE.Mesh` +
 *    `MeshStandardMaterial`（token 色、DoubleSide），与点/线/面一样参与拾取；
 *  - 生成曲面（P172/M3）：网格来自 `geo-surface-session.js` 的内核
 *    tessellate（positions/normals/indices + edges），同样半透明 + 边界线，
 *    与平面面共用拾取优先级；内核还没就绪时**不画**，状态由面板显示；
 *  - 拾取：Raycaster 命中后整理成 `{id, kind, distance}`，交给 `pickByPriority`
 *    统一执行「点 > 线 > 面 > 网格」；阈值按相机距离换算成屏幕像素；
 *  - 空白点击：`onPick(null)`，由命令层决定清空选择。
 *
 * 颜色从 `--bio-*` token 读（three 的材质只吃数字，读不到时用同一套缺省色），
 * 不留裸色值到 CSS 之外。
 *
 * 锁定（P171）：锁定层/对象仍**绘制**但置灰、降透明，且不参与选择——
 * 这是"看得见但不能操作"的视觉反馈，不能靠隐藏来回避（用户需要知道层上有东西）。
 */

import * as THREE from 'three'

import {
  GEO_PICK_PRIORITY,
  buildDrawData,
  closedCurveVertices,
  collectBounds,
  objectCenter,
  pickByPriority,
  projectPointToScreen,
} from './geo-model.js'

/** 需要用连续折线（`THREE.Line`）绘制的新曲线；直线/多段线保持 LineSegments。 */
const SAMPLED_CURVE_KINDS = Object.freeze([
  'circle',
  'arc',
  'ellipse',
  'spline',
  'trimmed-curve',
  'offset-curve',
])

/** 覆盖层样式；只在拾取模式切换画布光标。 */
export const GEO_VIEWPORT_STYLES = `
.bio-cad3d-canvas.bio-cad3d-picking {
  cursor: crosshair;
}
.bio-cad3d-geo-hint {
  position: absolute;
  left: 50%;
  bottom: 44px;
  transform: translateX(-50%);
  max-width: calc(100% - var(--bio-space-8));
  padding: var(--bio-space-1) var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.5 ui-sans-serif, system-ui, sans-serif;
  pointer-events: none;
  z-index: 3;
}
.bio-cad3d-geo-hint[hidden] {
  display: none;
}
`

/** token 读不到时的缺省色（与 `--bio-accent` / `--bio-text-dim` / `--bio-warn` 同值）。 */
const FALLBACK_COLORS = Object.freeze({
  point: 0x4cc2ff,
  line: 0xa9b8c6,
  surface: 0x4cc2ff,
  selected: 0xffb454,
  /** 锁定对象的灰：`--bio-text-dim` 读不到时用它，灰度足够低但不至于看不见。 */
  locked: 0x8b929c,
})

function readTokenColor(doc, token, fallback) {
  try {
    const value = globalThis.getComputedStyle?.(doc?.documentElement)?.getPropertyValue(token)?.trim()
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
      return Number.parseInt(value.slice(1), 16)
    }
  } catch {
    // 无 DOM / 无样式环境：用缺省色。
  }
  return fallback
}

/**
 * ByLayer 颜色：对象/图层给的 `#RRGGBB` 优先，没有时回落到主题色。
 * 数值解析放在这里，`geo-model` 只负责给出字符串，不知道 three 的颜色口径。
 */
function colorFromDefinition(definition, fallback) {
  const value = definition?.color
  if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
    return Number.parseInt(value.slice(1), 16)
  }
  return fallback
}

function pointMaterial(color, size, opacity = 0.95) {
  return new THREE.PointsMaterial({
    color,
    size,
    sizeAttenuation: false,
    transparent: true,
    opacity,
    depthWrite: false,
  })
}

/**
 * 在视口里挂几何覆盖层。
 *
 * @param {object} session 几何会话（subscribe/getState）
 * @param {object} view `viewport.js` 暴露的 `{scene,camera,renderer,domElement,controls,requestRender,addBoundsProvider}`
 * @param {{
 *   onPick?: (hit: {id:string, kind:string, distance:number}|null) => void,
 *   onDoubleClick?: () => void,
 *   onKeyDown?: (event: KeyboardEvent) => void,
 *   surfaceSession?: {subscribe: Function, get: Function},
 * }} [options]
 * @returns {{
 *   dispose: () => void,
 *   project: (id:string) => {x:number, y:number}|null,
 *   setPicking: (on:boolean) => void,
 *   pickAt: (clientX:number, clientY:number) => object|null,
 *   setHint: (text:string) => void,
 * }}
 */
export function createGeoViewportOverlay(session, view, options = {}) {
  const scene = view?.scene
  const camera = view?.camera
  const renderer = view?.renderer
  const element = view?.domElement ?? renderer?.domElement
  /** 生成曲面的内核网格会话（P172）；测试/无内核环境下可以为空。 */
  const surfaceSession = options.surfaceSession ?? null
  if (scene === undefined || camera === undefined || element === undefined) {
    return {
      dispose() {},
      project: () => null,
      setPicking() {},
      pickAt: () => null,
      setHint() {},
    }
  }

  const doc = element.ownerDocument ?? globalThis.document
  const colors = {
    point: readTokenColor(doc, '--bio-accent', FALLBACK_COLORS.point),
    line: readTokenColor(doc, '--bio-text-dim', FALLBACK_COLORS.line),
    surface: readTokenColor(doc, '--bio-accent', FALLBACK_COLORS.surface),
    selected: readTokenColor(doc, '--bio-warn', FALLBACK_COLORS.selected),
    locked: readTokenColor(doc, '--bio-text-dim', FALLBACK_COLORS.locked),
  }

  const root = new THREE.Group()
  root.name = 'bio-geo-overlay'
  scene.add(root)

  // 命令提示走视口内的一条窄条，而不是 toast：拾取过程中每点一次都弹 toast
  // 会在右下角堆一列，挡住对象面板（P169 真人视觉复核发现）。
  const hint = doc.createElement('div')
  hint.className = 'bio-cad3d-geo-hint'
  hint.setAttribute('role', 'status')
  hint.hidden = true
  element.parentElement?.append(hint)

  function setHint(text) {
    const value = typeof text === 'string' ? text.trim() : ''
    hint.textContent = value
    hint.hidden = value === ''
  }

  /** 当前覆盖层自己创建、需要在重建/卸载时释放的几何与材质。 */
  let owned = []
  let pickables = []
  /** 锁定层的对象仍参与射线检测，只用来回答“为什么点不中”，绝不进入选择。 */
  let lockedIds = new Set()
  let disposed = false

  const raycaster = new THREE.Raycaster()
  const pointerNdc = new THREE.Vector2()

  function clearOverlay() {
    for (const child of [...root.children]) root.remove(child)
    for (const resource of owned) resource?.dispose?.()
    owned = []
    pickables = []
    lockedIds = new Set()
  }

  function track(geometry, material) {
    owned.push(geometry)
    if (Array.isArray(material)) owned.push(...material.filter(Boolean))
    else if (material) owned.push(material)
  }

  function addPoint(definition, selected) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(definition.position, 3))
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.point)
    // 锁定点：灰色 + 半透明 + 更小，仍能看出位置，但一眼就知道不可操作。
    const material = pointMaterial(
      locked ? colors.locked : selected ? colors.selected : base,
      locked ? 5 : selected ? 11 : 7,
      locked ? 0.5 : 0.95,
    )
    const object = new THREE.Points(geometry, material)
    object.renderOrder = 2
    object.userData.geoId = definition.id
    object.userData.geoKind = 'point'
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    if (definition.locked === true) lockedIds.add(definition.id)
  }

  function addSegments(definition, segments, selected) {
    if (segments.length < 2) return
    const positions = []
    for (let index = 0; index + 1 < segments.length; index += 2) {
      const a = segments[index]
      const b = segments[index + 1]
      positions.push(a[0], a[1], a[2], b[0], b[1], b[2])
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.line)
    const material = new THREE.LineBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      transparent: true,
      opacity: locked ? 0.45 : selected ? 1 : 0.9,
    })
    const object = new THREE.LineSegments(geometry, material)
    object.renderOrder = 1
    object.userData.geoId = definition.id
    object.userData.geoKind = definition.kind
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    if (definition.locked === true) lockedIds.add(definition.id)
  }

  /**
   * 新曲线（圆/弧/椭圆/样条）用 `THREE.Line` 画采样折线。
   *
   * 用连续折线而不是 LineSegments：采样点本身就是顺序的，闭合曲线补一条
   * 回边（`closedCurveVertices` 避免圆/椭圆因采样已含重复首点而画出零长段）。
   */
  function addCurve(definition, selected) {
    const vertices = closedCurveVertices(definition.segments, definition.closed)
    if (vertices.length < 2) return
    const positions = []
    for (const vertex of vertices) positions.push(vertex[0], vertex[1], vertex[2])
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.line)
    const material = new THREE.LineBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      transparent: true,
      opacity: locked ? 0.45 : selected ? 1 : 0.9,
    })
    const object = new THREE.Line(geometry, material)
    object.renderOrder = 1
    object.userData.geoId = definition.id
    object.userData.geoKind = definition.kind
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    if (definition.locked === true) lockedIds.add(definition.id)
  }

  function addSurface(definition, selected) {
    const positions = []
    for (const triangle of definition.triangles) {
      for (const corner of triangle) positions.push(corner[0], corner[1], corner[2])
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.computeVertexNormals()
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.surface)
    const material = new THREE.MeshBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: locked ? 0.22 : selected ? 0.55 : 0.26,
      depthWrite: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.renderOrder = 0
    mesh.userData.geoId = definition.id
    mesh.userData.geoKind = 'planar-surface'
    track(geometry, material)
    root.add(mesh)
    pickables.push(mesh)
    if (definition.locked === true) lockedIds.add(definition.id)

    // 边界线帮助用户在深色背景上看出面的范围；不参与拾取。
    const edgePositions = []
    const corners = definition.corners
    for (let index = 0; index < corners.length; index += 1) {
      const a = corners[index]
      const b = corners[(index + 1) % corners.length]
      edgePositions.push(a[0], a[1], a[2], b[0], b[1], b[2])
    }
    const edgeGeometry = new THREE.BufferGeometry()
    edgeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3))
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      transparent: true,
      opacity: locked ? 0.4 : selected ? 0.95 : 0.55,
    })
    const outline = new THREE.LineSegments(edgeGeometry, edgeMaterial)
    outline.renderOrder = 1
    track(edgeGeometry, edgeMaterial)
    root.add(outline)
  }

  /**
   * 三角网格（P176/M5b）：几何直接来自文档（base64 已在 `geo-model` 解码），
   * 不经过内核，所以和点/线/面同一次 rebuild 画出来。
   *
   * 用 `MeshStandardMaterial`（视口本来就有环境光 + 两盏方向光）：实体网格要有
   * 明暗才读得出形体；`DoubleSide` 让导入网格即使法向朝内也看得见。锁定层仍
   * 绘制、置灰降透明，并进入 `lockedIds`（点得中但不参与选择）。
   */
  function addMesh(definition, selected) {
    const positions = definition.positions
    const indices = definition.indices
    if (!positions || positions.length < 9 || !indices || indices.length === 0) return
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    if (
      definition.normals &&
      definition.normals.length === positions.length
    ) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(definition.normals, 3))
    } else {
      geometry.computeVertexNormals()
    }
    geometry.setIndex(new THREE.BufferAttribute(indices, 1))
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.surface)
    const material = new THREE.MeshStandardMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.05,
      transparent: locked,
      opacity: locked ? 0.4 : 1,
      depthWrite: locked !== true,
    })
    const object = new THREE.Mesh(geometry, material)
    object.renderOrder = 0
    object.userData.geoId = definition.id
    object.userData.geoKind = 'mesh'
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    if (locked) lockedIds.add(definition.id)
  }

  /**
   * 生成曲面的内核网格：`positions/normals/indices` 直接进 BufferGeometry，
   * `edges` 单独画一条 LineSegments（可选边界线，不参与拾取）。
   *
   * 用 MeshBasicMaterial 而不是 Standard：覆盖层没有自己的灯光，
   * 依赖场景灯光会让曲面在切换视图时变黑；半透明 + token 色已经够读。
   */
  function addSurfaceMesh(definition, mesh, selected) {
    if (mesh === null || typeof mesh !== 'object') return
    if (!Array.isArray(mesh.positions) || !Array.isArray(mesh.indices)) return
    if (mesh.indices.length === 0) return
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3))
    if (Array.isArray(mesh.normals) && mesh.normals.length === mesh.positions.length) {
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3))
    } else {
      geometry.computeVertexNormals()
    }
    geometry.setIndex(mesh.indices)
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.surface)
    const material = new THREE.MeshBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: locked ? 0.22 : selected ? 0.55 : 0.3,
      depthWrite: false,
    })
    const object = new THREE.Mesh(geometry, material)
    object.renderOrder = 0
    object.userData.geoId = definition.id
    object.userData.geoKind = definition.kind
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    if (definition.locked === true) lockedIds.add(definition.id)

    // 边界线：内核 tessellate 给的 B-Rep 边（扁平坐标），帮助在半透明面上
    // 读出曲面范围；不着色、不参与拾取。
    const edgePositions = []
    if (Array.isArray(mesh.edges)) {
      for (const edge of mesh.edges) {
        if (!Array.isArray(edge?.points)) continue
        for (let index = 0; index + 2 < edge.points.length; index += 3) {
          edgePositions.push(edge.points[index], edge.points[index + 1], edge.points[index + 2])
        }
      }
    }
    if (edgePositions.length < 6) return
    const edgeGeometry = new THREE.BufferGeometry()
    edgeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3))
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      transparent: true,
      opacity: locked ? 0.4 : selected ? 0.95 : 0.55,
    })
    const outline = new THREE.LineSegments(edgeGeometry, edgeMaterial)
    outline.renderOrder = 1
    track(edgeGeometry, edgeMaterial)
    root.add(outline)
  }

  /** 把会话快照同步成覆盖层对象；M1a 对象数量小，整层重建最简单也最稳。 */
  function rebuild(snapshot) {
    if (disposed) return
    clearOverlay()
    const document = snapshot?.document
    if (document === null || document === undefined) {
      view.requestRender?.()
      return
    }
    const data = buildDrawData(document)
    const selectedId = snapshot?.selectedId ?? null
    // 锁定对象的置灰样式优先于选中高亮：先选中再锁定（或直接锁定）时，
    // 不能让高亮色把"不可操作"的信号盖掉。
    const isSelected = (definition) =>
      definition.id === selectedId && definition.locked !== true

    // 网格先画：它是"实体表面"，后画的半透明曲面/线/点仍能叠在上面。
    for (const mesh of data.meshes) {
      if (!mesh.visible) continue
      addMesh(mesh, isSelected(mesh))
    }
    for (const surface of data.surfaces) {
      if (!surface.visible) continue
      if (surface.kind !== 'planar-surface') {
        // 生成曲面：文档层只给元数据，网格在内核会话里；未就绪时不画（不伪造）。
        const record = surfaceSession?.get?.(surface.id)
        if (record === undefined || record.mesh === null) continue
        addSurfaceMesh(surface, record.mesh, isSelected(surface))
        continue
      }
      addSurface(surface, isSelected(surface))
    }
    for (const line of data.lines) {
      if (!line.visible) continue
      addSegments(line, line.vertices, isSelected(line))
    }
    for (const polyline of data.polylines) {
      if (!polyline.visible) continue
      const vertices = polyline.closed
        ? [...polyline.vertices, polyline.vertices[0]]
        : polyline.vertices
      addSegments(polyline, vertices, isSelected(polyline))
    }
    for (const curve of data.curves) {
      if (!SAMPLED_CURVE_KINDS.includes(curve.kind)) continue
      if (!curve.visible) continue
      addCurve(curve, isSelected(curve))
    }
    for (const point of data.points) {
      if (!point.visible) continue
      addPoint(point, isSelected(point))
    }
    view.requestRender?.()
  }

  function worldPerPixel() {
    const rect = element.getBoundingClientRect()
    const height = rect.height > 0 ? rect.height : element.clientHeight || 1
    const fov = ((camera.fov ?? 45) * Math.PI) / 180
    const target = view.controls?.target
    let distance = target ? camera.position.distanceTo(target) : camera.position.length()
    if (!Number.isFinite(distance) || distance <= 0) distance = 1
    return (2 * Math.tan(fov / 2) * distance) / height
  }

  /** 屏幕坐标拾取；返回 `{id, kind, distance}` 或 null。 */
  function pickAt(clientX, clientY) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    )
    camera.updateMatrixWorld()
    raycaster.setFromCamera(pointerNdc, camera)

    const unit = worldPerPixel()
    raycaster.params.Points.threshold = 9 * unit
    raycaster.params.Line.threshold = 7 * unit

    const intersections = raycaster.intersectObjects(pickables, false)
    const unlocked = []
    const locked = []
    for (const intersection of intersections) {
      const { geoId, geoKind } = intersection.object?.userData ?? {}
      if (typeof geoId !== 'string' || typeof geoKind !== 'string') continue
      const hit = { id: geoId, kind: geoKind, distance: intersection.distance }
      if (lockedIds.has(geoId)) locked.push(hit)
      else unlocked.push(hit)
    }
    // 锁定对象不参与选择；但如果鼠标底下只有锁定对象，返回它并带 `locked:true`，
    // 让命令层给出「图层已锁定」提示，而不是像点到空白一样静默清空选择。
    const best = pickByPriority(unlocked)
    if (best !== null) return best
    const lockedBest = pickByPriority(locked)
    return lockedBest === null ? null : { ...lockedBest, locked: true }
  }

  /** 对象中心投影到**页面 CSS 坐标**（调试钩子/验收脚本用）。 */
  function project(id) {
    const document = session.getState().document
    const center = objectCenter(document, id)
    if (center === null) return null
    const rect = element.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : element.clientWidth
    const height = rect.height > 0 ? rect.height : element.clientHeight
    if (!(width > 0) || !(height > 0)) return null
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    const projected = projectPointToScreen(center, matrix.elements, width, height)
    if (projected === null) return null
    return { x: rect.left + projected.x, y: rect.top + projected.y }
  }

  function setPicking(on) {
    element.classList.toggle('bio-cad3d-picking', on === true)
  }

  /* ── 指针 / 键盘 ─────────────────────────────────────────── */

  let down = null

  const onPointerDown = (event) => {
    if (event.button !== 0) {
      down = null
      return
    }
    down = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
  }

  const onPointerUp = (event) => {
    if (event.button !== 0) return
    const start = down
    down = null
    if (start === null || event.pointerId !== start.pointerId) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
    const hit = pickAt(event.clientX, event.clientY)
    options.onPick?.(hit)
  }

  const onDoubleClick = (event) => {
    event.preventDefault?.()
    options.onDoubleClick?.()
  }

  const onKeyDown = (event) => {
    options.onKeyDown?.(event)
  }

  element.addEventListener('pointerdown', onPointerDown)
  element.addEventListener('pointerup', onPointerUp)
  element.addEventListener('dblclick', onDoubleClick)
  element.addEventListener('keydown', onKeyDown)

  const unsubscribe = session.subscribe(rebuild)
  // 内核网格异步就绪/更新时单独重绘：几何会话不会因为 mesh 变化而 emit。
  const unsubscribeSurface =
    typeof surfaceSession?.subscribe === 'function'
      ? surfaceSession.subscribe(() => rebuild(session.getState()))
      : () => {}
  rebuild(session.getState())

  const removeBoundsProvider = view.addBoundsProvider?.(() =>
    collectBounds(session.getState().document),
  )
  view.requestRender?.()

  return {
    dispose() {
      if (disposed) return
      disposed = true
      unsubscribe()
      unsubscribeSurface()
      element.removeEventListener('pointerdown', onPointerDown)
      element.removeEventListener('pointerup', onPointerUp)
      element.removeEventListener('dblclick', onDoubleClick)
      element.removeEventListener('keydown', onKeyDown)
      setPicking(false)
      if (typeof removeBoundsProvider === 'function') removeBoundsProvider()
      clearOverlay()
      scene.remove(root)
      try {
        hint.remove()
      } catch {
        // 宿主已移除画布父节点。
      }
      view.requestRender?.()
    },
    project,
    setPicking,
    pickAt,
    setHint,
    // 供测试/调试读当前优先级表，不参与绘制。
    priority: GEO_PICK_PRIORITY,
  }
}
