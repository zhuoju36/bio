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

import * as THREE from 'three'

import { boundaryPolygonOf, envelopePolygonOf } from './site-state.js'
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

/** 包络材质参数（半透明参考体；不写深度避免挡住后面的实体）。 */
export const ENVELOPE_OPACITY = 0.16

/** 超界框材质参数。 */
export const VIOLATION_OPACITY = 0.28

/** 超界框相对体块包围盒的放大比例（防 z-fighting）。 */
const VIOLATION_EXPAND = 1.02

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
    throw new TypeError('createSiteSceneProvider 需要 site-state 实例。')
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
  let envelopeMesh = null
  let envelopeGeometry = null
  let envelopeMaterial = null
  let setbackLine = null
  let setbackGeometry = null
  let setbackMaterial = null
  let violationMaterial = null
  /** @type {{mesh: THREE.Mesh, geometry: THREE.BufferGeometry}[]} */
  let violationBoxes = []
  let offState = null
  let offSceneMesh = null

  /** 上一次包络重建键（多边形 + 高度 + 底面 Z + 显隐）。 */
  let envelopeKey = null
  /** 上一次退界线键（点列 + 底面 Z）。 */
  let setbackKey = null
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
        state.set({ violationNote: `包络未生成：${prism.reason}` })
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
      note = '未设置规划控高（mm）：先填写控高再检查超界'
    } else if (viewport === null || typeof viewport.sceneMesh !== 'function') {
      note = '视口没有只读网格（api.viewport.sceneMesh）：无法判定超界'
    } else {
      let meshSnapshot = null
      try {
        meshSnapshot = viewport.sceneMesh()
      } catch (error) {
        note = `读取场景网格失败：${error instanceof Error ? error.message : String(error)}`
      }
      if (note === null) {
        const result = evaluateEnvelope({ snapshot: meshSnapshot, polygon, maxHeight })
        if (result.ok) {
          violations = result.violations
          note = result.note ?? null
          if (!result.horizontalChecked) {
            note = '没有退界线/红线多边形：本次只检查高度'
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
      if (built) throw new Error('场地场景 provider 已经 build 过；请先 dispose 再重建。')
      if (context === null || typeof context !== 'object') {
        throw new TypeError('SceneProviderContext 缺失。')
      }
      const targetScene = context.scene
      if (targetScene === null || typeof targetScene !== 'object' || typeof targetScene.add !== 'function') {
        throw new TypeError('场地场景 provider 需要 three 场景（context.scene.add 不存在）。')
      }
      scene = targetScene
      ownership = context.ownership ?? null
      requestRender = typeof context.requestRender === 'function' ? context.requestRender : () => {}

      group = new THREE.Group()
      group.name = SITE_GROUP_NAME

      violationGroup = new THREE.Group()
      violationGroup.name = SITE_VIOLATION_GROUP_NAME
      group.add(violationGroup)

      violationMaterial = new THREE.MeshBasicMaterial({
        color: 0xff3b30,
        transparent: true,
        opacity: VIOLATION_OPACITY,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      if (ownership !== null) ownership.add(violationMaterial, 'site-violation-material')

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
      checkKey = null
      disposeSetback()
      disposeEnvelope()
      release(violationMaterial)
      violationMaterial = null
      if (scene !== null && group !== null) scene.remove(group)
      violationGroup = null
      group = null
      scene = null
      ownership = null
      built = false
      violationSignature = null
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
      }
    },
  }
  return provider
}
