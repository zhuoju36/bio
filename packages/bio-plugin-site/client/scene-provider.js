/**
 * 场地**场景 provider**（ADR-0065 M1）：控高包络、超界高亮与退界线。
 *
 * ## 三块内容
 *
 * | 对象 | 名字（稳定钩子） | 说明 |
 * |---|---|---|
 * | 控高包络 | `bio-plugin-site.envelope` | 红线多边形按 `constraints.maxHeight` 竖直挤出的半透明棱柱（自建 `THREE.BufferGeometry`，`DoubleSide` + `depthWrite:false`） |
 * | 超界高亮 | `bio-plugin-site.violation:<bodyId>` | 超界体块外包的红色半透明框（包围盒放大 2%，避免与实体表面 z-fighting） |
 * | 退界线 | `bio-plugin-site.setback-line` | 退界控制线 `LineLoop`，**不同颜色**显示（与 cad3d 里红线的默认色区分） |
 * | 周边遮挡体线框 | `bio-plugin-site.occluder:<bodyId>`（子组 `bio-plugin-site.occluders`） | 按 `context.contextOccluders` 从 `sceneMesh()` 的 `positions/indices` 自建 `MeshBasicMaterial{wireframe:true}` 半透明壳；**不改** cad3d 几何 |
 * | 地形地面网格 | `bio-plugin-site.terrain` | `terrain.kind='elevation'` 时按红线包围盒铺水平网格；`kind='heightmap'` 时按高程数组建线框三角网 |
 *
 * ## 能力边界（不假装）
 *
 * 遮挡体线框与地形地面都是本插件**叠加**的参考对象。facade 没有隐藏 cad3d
 * 本体的能力，所以面板的「显示周边线框」只切 `occluderGroup.visible`；
 * 用户要隐藏 cad3d 里的白模本身，仍要回到 cad3d 的对象显隐。
 *
 * ## 数据来源与口径
 *
 * - 包络底面多边形 = **红线**（`context.siteBoundary.polygon2d`），底面 Z 取
 *   `state.boundaryZ`（通常 0），顶面 = `baseZ + maxHeight`，单位 **mm**；
 * - 超界判定 = `envelope.js` 的 `evaluateEnvelope`：体块 `maxZ > maxHeight` 是
 *   高度超界；体块任意顶点落在**退界线**（没有退界线时用红线）之外是水平超界，
 *   边界上的点算不超界；判定结果写回 `state.violations` 供面板列出；
 * - 场景网格来自 `api.viewport.sceneMesh()`，变更订阅 `onSceneMeshChange`
 *   （M0 只读网格契约，与日照插件同一写法）。
 *
 * ## 生命周期
 *
 * `build()` 建组并登记 `ownership`；`dispose()` 摘组、退订、逐个
 * `ownership.release()`（release 会 dispose 并从宿主兜底表里摘掉，避免宿主
 * 再释放一次），因此重复调用安全。**按需渲染**：每次更新只 `requestRender()`。
 *
 * ## three 从哪来
 *
 * `import * as THREE from 'three'`，由页面 import map 指到
 * `/vendor/three.module.js`（与 cad3d / 日照插件相同）。本文件不 import 任何
 * 工作区包：provider 契约由宿主在运行时给。
 */

import { t } from './i18n.js'
import * as THREE from 'three'

import {
  boundaryPolygonOf,
  envelopePolygonOf,
  formatBounds,
} from './site-state.js'
import { describeTerrain } from '@building-in-one/bio-site-context'
import { buildEnvelopePrism, evaluateEnvelope } from './envelope.js'

/** provider id（视口诊断/验收按它确认场地内容已注册）。 */
export const SITE_SCENE_PROVIDER_ID = 'bio-plugin-site.scene'

/** 根组名：测试与真机验收按 `scene.getObjectByName()` 找它。 */
export const SITE_GROUP_NAME = 'bio-plugin-site'

/** 包络棱柱的对象名。 */
export const SITE_ENVELOPE_MESH_NAME = 'bio-plugin-site.envelope'

/** 超界高亮子组名。 */
export const SITE_VIOLATION_GROUP_NAME = 'bio-plugin-site.violations'

/** 单个超界框的名字前缀（后接 `bodyId`）。 */
export const SITE_VIOLATION_PREFIX = 'bio-plugin-site.violation:'

/** 退界线对象名。 */
export const SITE_SETBACK_LINE_NAME = 'bio-plugin-site.setback-line'

/** 周边遮挡体线框子组名。 */
export const SITE_OCCLUDER_GROUP_NAME = 'bio-plugin-site.occluders'

/** 单个遮挡体线框的名字前缀（后接 `bodyId`）。 */
export const SITE_OCCLUDER_PREFIX = 'bio-plugin-site.occluder:'

/** 地形地面网格对象名。 */
export const SITE_TERRAIN_MESH_NAME = 'bio-plugin-site.terrain'

/** 包络材质参数（半透明参考体；不写深度避免挡住后面的实体）。 */
export const ENVELOPE_OPACITY = 0.16

/** 超界框材质参数。 */
export const VIOLATION_OPACITY = 0.28

/** 周边遮挡体线框的不透明度（本插件叠加层，不遮蔽 cad3d 本体）。 */
export const OCCLUDER_OPACITY = 0.55

/** 地形地面网格的不透明度。 */
export const TERRAIN_OPACITY = 0.32

/** 超界框相对体块包围盒的放大比例（防 z-fighting）。 */
const VIOLATION_EXPAND = 1.02

/** 高程网格渲染上限（节点数）：超过就只给原因，不生成上百万顶点的网格。 */
export const TERRAIN_MAX_HEIGHTMAP_NODES = 250000

/** 基准高程地面网格的分段数（每边），间距按红线包围盒自适应。 */
const TERRAIN_GRID_SEGMENTS = 20

/** 高程网格线框的颜色（与包络/退界线区分）。 */
const TERRAIN_COLOR = 0x7a8f6a

/** 周边遮挡体线框的颜色。 */
const OCCLUDER_COLOR = 0xd08a2e

function polygonSignature(polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return 'none'
  return polygon.map((point) => `${point[0]},${point[1]}`).join(';')
}

/**
 * 创建场地场景 provider。
 *
 * @param {{
 *   state: ReturnType<typeof import('./site-state.js').createSiteState>,
 *   viewport?: {
 *     sceneMesh?: () => object|null,
 *     onSceneMeshChange?: (listener: (change: object) => void) => () => void,
 *   } | null,
 *   id?: string,
 * }} options
 */
export function createSiteSceneProvider(options) {
  const state = options?.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError(t('site.createsitesceneprovider-needs-a-site-state'))
  }
  const id = options.id ?? SITE_SCENE_PROVIDER_ID
  const viewport = options.viewport ?? null

  let scene = null
  let ownership = null
  let requestRender = () => {}
  let built = false
  let disposed = false

  let group = null
  let violationGroup = null
  let occluderGroup = null
  let envelopeMesh = null
  let envelopeGeometry = null
  let envelopeMaterial = null
  let setbackLine = null
  let setbackGeometry = null
  let setbackMaterial = null
  let violationMaterial = null
  let occluderMaterial = null
  /** @type {{mesh: THREE.Mesh, geometry: THREE.BufferGeometry}[]} */
  let violationBoxes = []
  /** @type {{bodyId:string, mesh:THREE.Mesh, geometry:THREE.BufferGeometry}[]} */
  let occluderMeshes = []
  let terrainMesh = null
  let terrainGeometry = null
  let terrainMaterial = null
  let offState = null
  let offSceneMesh = null

  /** 上一次包络重建键（多边形 + 高度 + 底面 Z + 显隐）。 */
  let envelopeKey = null
  /** 上一次退界线键（点列 + 底面 Z）。 */
  let setbackKey = null
  /** 上一次周边遮挡体键（标记 bodyId + 显隐）。 */
  let occluderKey = null
  /** 上一次地形重建键（terrain 引用 + 红线签名）。 */
  let terrainRef = undefined
  let terrainPolygonKey = null
  /** 上一次地形失败原因（避免每次状态变化都重置 state）。 */
  let terrainNote = null
  /** 上一次超界签名（用于避免无意义的 state 写入与重建）。 */
  let violationSignature = null
  /** 上一次超界检查键（判定多边形 + 控高）：状态里与检查无关的变化不重算。 */
  let checkKey = null

  function release(resource) {
    if (resource === null || resource === undefined || ownership === null) return
    ownership.release(resource)
  }

  function disposeEnvelope() {
    if (envelopeMesh !== null && group !== null) group.remove(envelopeMesh)
    release(envelopeGeometry)
    envelopeGeometry = null
    if (envelopeMaterial !== null) {
      // 材质与网格一一对应：随包络一起释放，重建时再建（重建很罕见）。
      release(envelopeMaterial)
      envelopeMaterial = null
    }
    envelopeMesh = null
    envelopeKey = null
  }

  function disposeSetback() {
    if (setbackLine !== null && group !== null) group.remove(setbackLine)
    release(setbackGeometry)
    release(setbackMaterial)
    setbackGeometry = null
    setbackMaterial = null
    setbackLine = null
    setbackKey = null
  }

  function clearViolationBoxes() {
    for (const entry of violationBoxes) {
      if (violationGroup !== null) violationGroup.remove(entry.mesh)
      release(entry.geometry)
    }
    violationBoxes = []
  }

  function clearOccluderMeshes() {
    for (const entry of occluderMeshes) {
      if (occluderGroup !== null) occluderGroup.remove(entry.mesh)
      release(entry.geometry)
    }
    occluderMeshes = []
    occluderKey = null
  }

  function disposeTerrain() {
    if (terrainMesh !== null && group !== null) group.remove(terrainMesh)
    release(terrainGeometry)
    release(terrainMaterial)
    terrainGeometry = null
    terrainMaterial = null
    terrainMesh = null
    terrainRef = undefined
    terrainPolygonKey = null
  }

  function reportTerrainNote(note) {
    if (note === terrainNote) return
    terrainNote = note
    state.set({ terrainNote: note })
  }

  /**
   * 按 `contextOccluders` 从场景网格快照建**本插件自有**的线框（M2）。
   *
   * 只读 `positions` / `indices`：不改 cad3d 几何、不隐藏 cad3d 本体。显隐开关
   * 只切这个子组（`state.occludersVisible`）。快照里消失的 body **保留标记**，
   * 只是不画线框（面板摘要提示"未加载"）。
   *
   * @param {boolean} force 场景网格变化时强制重读快照
   */
  function refreshOccluders(force = false) {
    if (!built || disposed) return
    const snapshotState = state.get()
    const markedRaw = snapshotState.context?.contextOccluders
    const marked = Array.isArray(markedRaw)
      ? markedRaw.filter((id) => typeof id === 'string' && id !== '')
      : []
    const visible = snapshotState.occludersVisible !== false
    const key = `${marked.join('|')}|${visible}`
    if (!force && key === occluderKey) return
    occluderKey = key
    clearOccluderMeshes()
    occluderKey = key
    if (occluderGroup !== null) occluderGroup.visible = visible
    if (marked.length === 0) return
    if (viewport === null || typeof viewport.sceneMesh !== 'function') return

    let snapshot = null
    try {
      snapshot = viewport.sceneMesh()
    } catch {
      return
    }
    const meshes = Array.isArray(snapshot?.meshes) ? snapshot.meshes : []
    const byBodyId = new Map()
    for (const mesh of meshes) {
      const bodyId = typeof mesh?.bodyId === 'string' ? mesh.bodyId : ''
      if (bodyId === '' || byBodyId.has(bodyId)) continue
      byBodyId.set(bodyId, mesh)
    }
    for (const bodyId of marked) {
      const entry = byBodyId.get(bodyId)
      if (entry === undefined) continue
      const positions = entry.positions
      if (positions === null || positions === undefined || positions.length < 3) continue
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute(
        'position',
        new THREE.BufferAttribute(
          positions instanceof Float32Array ? positions : Float32Array.from(positions),
          3,
        ),
      )
      if (entry.indices !== undefined && entry.indices !== null && entry.indices.length > 0) {
        geometry.setIndex(
          new THREE.BufferAttribute(
            entry.indices instanceof Uint32Array ? entry.indices : Uint32Array.from(entry.indices),
            1,
          ),
        )
      }
      geometry.computeBoundingSphere()
      const mesh = new THREE.Mesh(geometry, occluderMaterial)
      mesh.name = `${SITE_OCCLUDER_PREFIX}${bodyId}`
      mesh.userData = {
        providerId: id,
        bodyId,
        vertexCount: Math.floor(positions.length / 3),
        triangleCount: Math.floor((entry.indices?.length ?? 0) / 3),
        lengthUnit: 'mm',
        overlay: true,
      }
      if (occluderGroup !== null) occluderGroup.add(mesh)
      occluderMeshes.push({ bodyId, mesh, geometry })
      if (ownership !== null) ownership.add(geometry, 'site-occluder-geometry')
    }
    requestRender()
  }

  /**
   * 按 `context.terrain` 画半透明地面网格（M2）。
   *
   * - `elevation`：以红线包围盒为范围、按 20 段自适应间距铺水平网格；
   * - `heightmap`：按 `origin/spacing/rows/cols/heights` 建三角网格（线框）。
   *
   * 不覆盖 cad3d 地面/网格：它是本插件叠加的参考面，登记 ownership、重建前释放。
   */
  function refreshTerrain() {
    if (!built || disposed) return
    const snapshotState = state.get()
    const terrain = snapshotState.context?.terrain
    const boundaryPolygon = boundaryPolygonOf(snapshotState)
    const polygonKey = polygonSignature(boundaryPolygon)
    if (terrain === undefined || terrain === null) {
      if (terrainMesh !== null || terrainNote !== null) {
        disposeTerrain()
        reportTerrainNote(null)
        requestRender()
      }
      return
    }
    if (terrain === terrainRef && polygonKey === terrainPolygonKey) return
    const previousTerrain = terrainRef
    const previousPolygon = terrainPolygonKey
    disposeTerrain()
    terrainRef = terrain
    terrainPolygonKey = polygonKey
    const built2 = buildTerrainObject(terrain, boundaryPolygon)
    if (!built2.ok) {
      // 建不出来就把原因交给面板；不抛错、不影响包络/超界。
      terrainRef = previousTerrain === undefined ? undefined : previousTerrain
      terrainPolygonKey = previousPolygon
      reportTerrainNote(t('site.terrain-ground-was-not-generated-0', { 0: built2.reason }))
      requestRender()
      return
    }
    reportTerrainNote(null)
    requestRender()
  }

  /** 真正建地形对象；失败返回可读原因（不抛）。 */
  function buildTerrainObject(terrain, boundaryPolygon) {
    if (terrain !== null && typeof terrain === 'object' && terrain.kind === 'heightmap') {
      const { origin, spacing, rows, cols, heights } = terrain
      if (
        !Array.isArray(origin) ||
        !Number.isFinite(origin[0]) ||
        !Number.isFinite(origin[1]) ||
        !Number.isFinite(spacing) ||
        !(spacing > 0) ||
        !Number.isInteger(rows) ||
        !Number.isInteger(cols) ||
        rows < 2 ||
        cols < 2 ||
        !Array.isArray(heights) ||
        heights.length !== rows * cols
      ) {
        return { ok: false, reason: t('site.invalid-elevation-grid-structure-origin-spacing') }
      }
      if (rows * cols > TERRAIN_MAX_HEIGHTMAP_NODES) {
        return {
          ok: false,
          reason: t('site.the-elevation-grid-has-0-nodes-above-the-render', { 0: rows * cols, 1: TERRAIN_MAX_HEIGHTMAP_NODES }),
        }
      }
      const positions = new Float32Array(rows * cols * 3)
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < cols; column += 1) {
          const index = row * cols + column
          positions[index * 3] = origin[0] + column * spacing
          positions[index * 3 + 1] = origin[1] + row * spacing
          positions[index * 3 + 2] = heights[index]
        }
      }
      const indices = []
      for (let row = 0; row < rows - 1; row += 1) {
        for (let column = 0; column < cols - 1; column += 1) {
          const a = row * cols + column
          const b = a + 1
          const c = a + cols
          const d = c + 1
          indices.push(a, b, d, a, d, c)
        }
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      geometry.setIndex(indices)
      geometry.computeVertexNormals()
      const material = new THREE.MeshBasicMaterial({
        color: TERRAIN_COLOR,
        wireframe: true,
        transparent: true,
        opacity: TERRAIN_OPACITY,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = SITE_TERRAIN_MESH_NAME
      mesh.userData = {
        providerId: id,
        kind: 'heightmap',
        rows,
        cols,
        spacing,
        triangleCount: indices.length / 3,
        lengthUnit: 'mm',
      }
      terrainGeometry = geometry
      terrainMaterial = material
      terrainMesh = mesh
      if (group !== null) group.add(mesh)
      if (ownership !== null) {
        ownership.add(geometry, 'site-terrain-geometry')
        ownership.add(material, 'site-terrain-material')
      }
      return { ok: true }
    }
    if (terrain === null || typeof terrain !== 'object' || terrain.kind !== 'elevation') {
      return { ok: false, reason: t('site.terrain-kind-is-not-elevation-heightmap') }
    }
    if (!Number.isFinite(terrain.elevation)) {
      return { ok: false, reason: t('site.base-elevation-is-not-a-finite-number') }
    }
    if (!Array.isArray(boundaryPolygon) || boundaryPolygon.length < 3) {
      return { ok: false, reason: t('site.no-site-boundary-so-the-ground-mesh-extent') }
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const point of boundaryPolygon) {
      const x = point?.[0]
      const y = point?.[1]
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
    const width = maxX - minX
    const height = maxY - minY
    if (!(width > 0) || !(height > 0)) {
      return { ok: false, reason: t('site.boundary-bounding-box-is-degenerate-width-or') }
    }
    const segments = TERRAIN_GRID_SEGMENTS
    const z = terrain.elevation
    const positions = []
    for (let index = 0; index <= segments; index += 1) {
      const x = minX + (width * index) / segments
      positions.push(x, minY, z, x, maxY, z)
      const y = minY + (height * index) / segments
      positions.push(minX, y, z, maxX, y, z)
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(positions), 3),
    )
    const material = new THREE.LineBasicMaterial({
      color: TERRAIN_COLOR,
      transparent: true,
      opacity: TERRAIN_OPACITY,
    })
    const lines = new THREE.LineSegments(geometry, material)
    lines.name = SITE_TERRAIN_MESH_NAME
    lines.userData = {
      providerId: id,
      kind: 'elevation',
      elevation: z,
      segments,
      segmentCount: segments * 2 * 2,
      lengthUnit: 'mm',
    }
    terrainGeometry = geometry
    terrainMaterial = material
    terrainMesh = lines
    if (group !== null) group.add(lines)
    if (ownership !== null) {
      ownership.add(geometry, 'site-terrain-geometry')
      ownership.add(material, 'site-terrain-material')
    }
    return { ok: true }
  }

  function buildEnvelopeMesh(polygon, baseZ, maxHeight) {
    const prism = buildEnvelopePrism(polygon, { baseZ, height: maxHeight })
    if (!prism.ok) return prism
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(prism.positions, 3))
    geometry.computeVertexNormals()
    const material = new THREE.MeshBasicMaterial({
      color: 0x4f8cff,
      transparent: true,
      opacity: ENVELOPE_OPACITY,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = SITE_ENVELOPE_MESH_NAME
    mesh.userData = {
      providerId: id,
      maxHeight,
      baseZ,
      topZ: prism.topZ,
      polygonPointCount: polygon.length,
      triangleCount: prism.triangleCount,
      lengthUnit: 'mm',
    }
    envelopeGeometry = geometry
    envelopeMaterial = material
    envelopeMesh = mesh
    if (group !== null) group.add(mesh)
    if (ownership !== null) {
      ownership.add(geometry, 'site-envelope-geometry')
      ownership.add(material, 'site-envelope-material')
    }
    return prism
  }

  function rebuildSetback(polygon, baseZ) {
    disposeSetback()
    if (!Array.isArray(polygon) || polygon.length < 3) return
    const positions = new Float32Array(polygon.length * 3)
    for (let index = 0; index < polygon.length; index += 1) {
      positions[index * 3] = polygon[index][0]
      positions[index * 3 + 1] = polygon[index][1]
      positions[index * 3 + 2] = baseZ
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const material = new THREE.LineBasicMaterial({ color: 0x2f9e6e })
    const line = new THREE.LineLoop(geometry, material)
    line.name = SITE_SETBACK_LINE_NAME
    line.userData = { providerId: id, pointCount: polygon.length, lengthUnit: 'mm' }
    setbackGeometry = geometry
    setbackMaterial = material
    setbackLine = line
    if (group !== null) group.add(line)
    if (ownership !== null) {
      ownership.add(geometry, 'site-setback-geometry')
      ownership.add(material, 'site-setback-material')
    }
  }

  function rebuildViolationBoxes(violations) {
    clearViolationBoxes()
    if (violationGroup === null) return
    for (const violation of violations) {
      const bounds = violation?.bounds
      if (bounds === undefined || bounds === null) continue
      const size = [
        Math.max(bounds.max[0] - bounds.min[0], 1e-3) * VIOLATION_EXPAND,
        Math.max(bounds.max[1] - bounds.min[1], 1e-3) * VIOLATION_EXPAND,
        Math.max(bounds.max[2] - bounds.min[2], 1e-3) * VIOLATION_EXPAND,
      ]
      const center = [
        (bounds.min[0] + bounds.max[0]) / 2,
        (bounds.min[1] + bounds.max[1]) / 2,
        (bounds.min[2] + bounds.max[2]) / 2,
      ]
      const geometry = new THREE.BoxGeometry(size[0], size[1], size[2])
      const mesh = new THREE.Mesh(geometry, violationMaterial)
      mesh.name = `${SITE_VIOLATION_PREFIX}${violation.bodyId}`
      mesh.position.set(center[0], center[1], center[2])
      mesh.userData = {
        providerId: id,
        bodyId: violation.bodyId,
        reasons: [...violation.reasons],
        maxZ: violation.maxZ,
        lengthUnit: 'mm',
      }
      violationGroup.add(mesh)
      violationBoxes.push({ mesh, geometry })
      if (ownership !== null) ownership.add(geometry, 'site-violation-geometry')
    }
  }

  /** 包络与退界线的显隐/重建（状态驱动的部分）。 */
  function refresh() {
    if (!built || disposed) return
    const snapshot = state.get()
    const boundaryPolygon = boundaryPolygonOf(snapshot)
    const maxHeight = snapshot.context?.constraints?.maxHeight
    const baseZ =
      typeof snapshot.boundaryZ === 'number' && Number.isFinite(snapshot.boundaryZ)
        ? snapshot.boundaryZ
        : 0
    const visible = snapshot.envelopeVisible === true && boundaryPolygon !== null
    const key = [
      String(visible),
      polygonSignature(boundaryPolygon),
      Number.isFinite(maxHeight) ? maxHeight : 'none',
      baseZ,
    ].join('|')

    if (snapshot.envelopeVisible !== true) {
      if (envelopeMesh !== null) envelopeMesh.visible = false
    } else if (boundaryPolygon === null || !Number.isFinite(maxHeight) || !(maxHeight > 0)) {
      // 包络需要"红线 + 控高"两样都有；缺一样就隐藏，面板负责说明原因。
      if (envelopeMesh !== null) envelopeMesh.visible = false
    } else if (key !== envelopeKey) {
      disposeEnvelope()
      const prism = buildEnvelopeMesh(boundaryPolygon, baseZ, maxHeight)
      envelopeKey = key
      if (!prism.ok) {
        // 几何建不出来（红线自交/退化）：不抛错，把原因交给面板。
        state.set({ violationNote: t('site.envelope-was-not-generated-0', { 0: prism.reason }) })
      }
    } else if (envelopeMesh !== null) {
      envelopeMesh.visible = true
    }

    const setbackPolygon = snapshot.setbackPolygon
    const nextSetbackKey = `${polygonSignature(setbackPolygon)}|${baseZ}`
    if (Array.isArray(setbackPolygon) && setbackPolygon.length >= 3) {
      if (nextSetbackKey !== setbackKey) {
        rebuildSetback(setbackPolygon, baseZ)
        setbackKey = nextSetbackKey
      }
    } else if (setbackLine !== null) {
      disposeSetback()
      setbackKey = null
    }

    refreshOccluders(false)
    refreshTerrain()
    requestRender()
  }

  /**
   * 超界判定（场景网格/判定多边形/控高驱动）。`force` 用于场景网格变化——
   * 判定输入没变时（例如只改了一条提示）不重复算。
   */
  function refreshViolations(options = {}) {
    if (!built || disposed) return
    const snapshot = state.get()
    const maxHeight = snapshot.context?.constraints?.maxHeight
    const polygon = envelopePolygonOf(snapshot)
    const nextCheckKey = `${polygonSignature(polygon)}|${Number.isFinite(maxHeight) ? maxHeight : 'none'}`
    if (options?.force !== true && nextCheckKey === checkKey) return
    checkKey = nextCheckKey
    let violations = []
    let note = null
    if (!Number.isFinite(maxHeight) || !(maxHeight > 0)) {
      note = t('site.no-planned-height-limit-mm-enter-a-limit-before')
    } else if (viewport === null || typeof viewport.sceneMesh !== 'function') {
      note = t('site.the-viewport-has-no-read-only-mesh-api-viewport')
    } else {
      let meshSnapshot = null
      try {
        meshSnapshot = viewport.sceneMesh()
      } catch (error) {
        note = t('site.failed-to-read-the-scene-mesh-0', { 0: error instanceof Error ? error.message : String(error) })
      }
      if (note === null) {
        const result = evaluateEnvelope({ snapshot: meshSnapshot, polygon, maxHeight })
        if (result.ok) {
          violations = result.violations
          note = result.note ?? null
          if (!result.horizontalChecked) {
            note = t('site.no-setback-boundary-polygon-this-check-covers')
          }
        } else {
          note = result.reason
        }
      }
    }

    const signature = `${JSON.stringify(
      violations.map((violation) => [violation.bodyId, violation.reasons.join(','), violation.maxZ]),
    )}|${note ?? ''}`
    if (signature !== violationSignature) {
      violationSignature = signature
      rebuildViolationBoxes(violations)
      state.set({ violations, violationNote: note })
    }
    requestRender()
  }

  const provider = {
    id,
    build(context) {
      if (built) throw new Error(t('site.the-site-scene-provider-is-already-built'))
      if (context === null || typeof context !== 'object') {
        throw new TypeError(t('site.sceneprovidercontext-is-missing'))
      }
      const targetScene = context.scene
      if (targetScene === null || typeof targetScene !== 'object' || typeof targetScene.add !== 'function') {
        throw new TypeError(t('site.the-site-scene-provider-needs-a-three-scene'))
      }
      scene = targetScene
      ownership = context.ownership ?? null
      requestRender = typeof context.requestRender === 'function' ? context.requestRender : () => {}

      group = new THREE.Group()
      group.name = SITE_GROUP_NAME

      violationGroup = new THREE.Group()
      violationGroup.name = SITE_VIOLATION_GROUP_NAME
      group.add(violationGroup)

      occluderGroup = new THREE.Group()
      occluderGroup.name = SITE_OCCLUDER_GROUP_NAME
      group.add(occluderGroup)

      violationMaterial = new THREE.MeshBasicMaterial({
        color: 0xff3b30,
        transparent: true,
        opacity: VIOLATION_OPACITY,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      if (ownership !== null) ownership.add(violationMaterial, 'site-violation-material')

      // 共享一份遮挡体线框材质：每个 body 只差几何；释放时随 provider 一起走。
      occluderMaterial = new THREE.MeshBasicMaterial({
        color: OCCLUDER_COLOR,
        wireframe: true,
        transparent: true,
        opacity: OCCLUDER_OPACITY,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      if (ownership !== null) ownership.add(occluderMaterial, 'site-occluder-material')

      scene.add(group)
      built = true
      refresh()
      refreshViolations({ force: true })
      offState = state.subscribe(() => {
        refresh()
        refreshViolations()
      })
      if (viewport !== null && typeof viewport.onSceneMeshChange === 'function') {
        offSceneMesh = viewport.onSceneMeshChange(() => {
          refreshOccluders(true)
          refreshViolations({ force: true })
        })
      }
    },
    /** 场景变更由 `viewport.onSceneMeshChange` 驱动；保留方法以符合契约可选形态。 */
    update() {},
    dispose() {
      if (disposed) return
      disposed = true
      if (typeof offState === 'function') offState()
      if (typeof offSceneMesh === 'function') offSceneMesh()
      offState = null
      offSceneMesh = null
      clearViolationBoxes()
      clearOccluderMeshes()
      checkKey = null
      disposeSetback()
      disposeEnvelope()
      disposeTerrain()
      release(violationMaterial)
      violationMaterial = null
      release(occluderMaterial)
      occluderMaterial = null
      if (scene !== null && group !== null) scene.remove(group)
      violationGroup = null
      occluderGroup = null
      group = null
      scene = null
      ownership = null
      built = false
      violationSignature = null
      terrainNote = null
    },
    /** 诊断：验收脚本/测试读它，不猜内部字段。 */
    stats() {
      const boundaryPolygon = boundaryPolygonOf(state.get())
      return {
        id,
        built,
        envelope:
          envelopeMesh === null
            ? null
            : {
                name: envelopeMesh.name,
                visible: envelopeMesh.visible !== false,
                pointCount: envelopeMesh.geometry?.getAttribute?.('position')?.count ?? 0,
                maxHeight: envelopeMesh.userData?.maxHeight,
                baseZ: envelopeMesh.userData?.baseZ,
                topZ: envelopeMesh.userData?.topZ,
                triangleCount: envelopeMesh.userData?.triangleCount,
                transparent: envelopeMesh.material?.transparent === true,
                opacity: envelopeMesh.material?.opacity,
                doubleSided: envelopeMesh.material?.side === THREE.DoubleSide,
                depthWrite: envelopeMesh.material?.depthWrite,
              },
        boundaryPolygonPointCount: boundaryPolygon === null ? 0 : boundaryPolygon.length,
        setbackPolygonPointCount: Array.isArray(state.get().setbackPolygon)
          ? state.get().setbackPolygon.length
          : 0,
        violationMeshCount: violationBoxes.length,
        violations: state.get().violations,
        violationNote: state.get().violationNote,
        occluders: {
          marked: Array.isArray(state.get().context?.contextOccluders)
            ? state.get().context.contextOccluders.length
            : 0,
          meshCount: occluderMeshes.length,
          bodyIds: occluderMeshes.map((entry) => entry.bodyId),
          visible: occluderGroup === null ? false : occluderGroup.visible !== false,
          wireframe: occluderMaterial?.wireframe === true,
          opacity: occluderMaterial?.opacity,
          overlayOnly: true,
        },
        terrain:
          terrainMesh === null
            ? null
            : {
                name: terrainMesh.name,
                kind: terrainMesh.userData?.kind,
                visible: terrainMesh.visible !== false,
                vertexCount: terrainMesh.geometry?.getAttribute?.('position')?.count ?? 0,
                pointCount: state.get().context?.terrain?.kind === 'heightmap'
                  ? (state.get().context.terrain.rows ?? 0) * (state.get().context.terrain.cols ?? 0)
                  : 0,
                elevation: terrainMesh.userData?.elevation,
                rows: terrainMesh.userData?.rows,
                cols: terrainMesh.userData?.cols,
                spacing: terrainMesh.userData?.spacing,
                triangleCount: terrainMesh.userData?.triangleCount,
                text: describeTerrain(state.get().context?.terrain),
              },
        terrainNote,
        sceneBodies: Array.isArray(state.get().sceneBodies)
          ? state.get().sceneBodies.map((body) => ({
              bodyId: body.bodyId,
              boundsText: formatBounds(body.bounds),
              triangleCount: body.triangleCount,
            }))
          : [],
      }
    },
  }
  return provider
}
