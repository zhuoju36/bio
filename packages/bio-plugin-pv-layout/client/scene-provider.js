/**
 * 光伏布置的只读场景 provider（ADR-0108 M0）。
 *
 * 只通过 `SceneProviderContext` 拿 `scene` / `ownership` / `requestRender`，
 * 不 import cad3d 的内部实现。输入是 `pv-layout` 会话里**已校验**的项目与
 * 派生结果；阵列几何由参数化结果重画，不在这里重复布置算法。
 *
 * 坐标：模型与派生结果都是 mm、Z 向上。M0 基础包没有 CAD 实体来触发宿主的
 * `fit`，而默认视口的相机尺度约在 10 个世界单位；因此本 provider 对**显示
 * 内容**做一次“取景变换”（等比缩放到固定包围半径并居中），只影响场景图形，
 * 不改项目坐标、摘要或任何持久化字段。后续接入通用相机 fit 后应移除这层
 * 取景缩放并直接使用 mm；M0 不提供拾取/测量，避免把显示坐标误当模型坐标。
 */
import * as THREE from 'three'

export const PV_SCENE_PROVIDER_ID = 'bio-plugin-pv-layout.scene'
export const PV_GROUP_NAME = 'bio-plugin-pv-layout'
export const PV_ROOFS_NAME = 'bio-plugin-pv-layout.roofs'
export const PV_MODULES_NAME = 'bio-plugin-pv-layout.modules'
export const PV_CONTENT_NAME = 'bio-plugin-pv-layout.content'

/** 默认空场景相机下可完整看到的目标包围半径（世界单位）。 */
const PREVIEW_TARGET_RADIUS = 2.8

/**
 * @param {{ session: ReturnType<import('./project-state.js').createPvProjectSession> }} options
 */
export function createPvSceneProvider(options) {
  const session = options?.session
  if (session === null || typeof session !== 'object' || typeof session.getProject !== 'function') {
    throw new TypeError('createPvSceneProvider 需要 pv 项目会话。')
  }

  let scene = null
  let ownership = null
  let group = null
  let requestRender = () => {}
  let unsubscribe = null
  let resources = []
  let built = false
  let disposed = false
  let lastProject = null
  let lastDerived = null
  let displayScale = 1

  function releaseResource(resource) {
    if (resource === null || resource === undefined) return
    if (ownership !== null && typeof ownership.release === 'function') {
      ownership.release(resource)
    } else if (typeof resource.dispose === 'function') {
      resource.dispose()
    }
  }

  function clearContent() {
    if (group !== null) {
      while (group.children.length > 0) {
        const child = group.children[0]
        if (child !== undefined) group.remove(child)
      }
    }
    for (const resource of resources) releaseResource(resource)
    resources = []
  }

  function track(resource) {
    resources.push(resource)
    if (ownership !== null && typeof ownership.add === 'function') {
      ownership.add(resource, 'pv-layout')
    }
    return resource
  }

  function previewBounds(snapshot) {
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    const include = (point) => {
      if (!Array.isArray(point) || point.length < 3) return
      const [x, y, z] = point
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      minZ = Math.min(minZ, z)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
      maxZ = Math.max(maxZ, z)
    }
    for (const surface of snapshot.derived.surfaces ?? []) {
      for (const point of surface.outline) include(point)
    }
    for (const module of snapshot.derived.modules ?? []) {
      for (const point of module.corners) include(point)
    }
    if (!Number.isFinite(minX)) return null
    const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
    const radius = Math.max(
      Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2,
      1e-6,
    )
    return { center, radius }
  }

  function roofShape(surface) {
    const ring = (points, close) => {
      const path = close ? new THREE.Path() : new THREE.Shape()
      points.forEach((point, index) => {
        if (index === 0) path.moveTo(point[0], point[1])
        else path.lineTo(point[0], point[1])
      })
      path.closePath()
      return path
    }
    const shape = ring(surface.outline, false)
    shape.holes = (surface.holes ?? []).map((hole) => ring(hole, true))
    return shape
  }

  function buildRoof(snapshot) {
    const roofGroup = new THREE.Group()
    roofGroup.name = PV_ROOFS_NAME
    const roofMaterial = track(
      new THREE.MeshStandardMaterial({
        color: 0x8b9bab,
        roughness: 0.9,
        metalness: 0,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
    )
    const edgeMaterial = track(
      new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.9 }),
    )

    for (const roof of snapshot.project.roofs) {
      for (const surface of roof.surfaces) {
        let geometry
        try {
          geometry = new THREE.ShapeGeometry(roofShape(surface))
        } catch (error) {
          console.warn('[bio-plugin-pv-layout] 屋面三角化失败，已跳过', surface.id, error)
          continue
        }
        const normal = new THREE.Vector3(...snapshot.derived.surfaces.find((item) => item.surfaceId === surface.id)?.normal ?? [0, 0, 1])
        const u = new THREE.Vector3(...surface.plane.u)
        const v = new THREE.Vector3(...surface.plane.v)
        const matrix = new THREE.Matrix4().makeBasis(u, v, normal)
        matrix.setPosition(...surface.plane.origin)
        geometry.applyMatrix4(matrix)
        geometry.computeVertexNormals()
        track(geometry)
        const mesh = new THREE.Mesh(geometry, roofMaterial)
        mesh.name = `bio-plugin-pv-layout.roof.${surface.id}`
        roofGroup.add(mesh)

        const edgesGeometry = track(new THREE.EdgesGeometry(geometry, 1))
        const edges = new THREE.LineSegments(edgesGeometry, edgeMaterial)
        edges.name = `bio-plugin-pv-layout.roof-edge.${surface.id}`
        roofGroup.add(edges)
      }
    }
    return roofGroup
  }

  function buildModules(snapshot) {
    const modules = snapshot.derived.modules ?? []
    const positions = []
    for (const module of modules) {
      const [a, b, c, d] = module.corners
      positions.push(...a, ...b, ...c, ...a, ...c, ...d)
    }
    const moduleGroup = new THREE.Group()
    moduleGroup.name = PV_MODULES_NAME
    if (positions.length === 0) return moduleGroup

    const geometry = track(
      new THREE.BufferGeometry().setAttribute(
        'position',
        new THREE.Float32BufferAttribute(positions, 3),
      ),
    )
    geometry.computeVertexNormals()
    const material = track(
      new THREE.MeshStandardMaterial({
        color: 0x2563eb,
        roughness: 0.38,
        metalness: 0.1,
        side: THREE.DoubleSide,
        flatShading: true,
      }),
    )
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'bio-plugin-pv-layout.modules.mesh'
    moduleGroup.add(mesh)

    const edgeGeometry = track(new THREE.EdgesGeometry(geometry, 20))
    const edgeMaterial = track(
      new THREE.LineBasicMaterial({ color: 0x1e3a8a, transparent: true, opacity: 0.85 }),
    )
    const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial)
    edges.name = 'bio-plugin-pv-layout.modules.edges'
    moduleGroup.add(edges)
    return moduleGroup
  }

  function rebuild(force = false) {
    if (!built || group === null) return
    const project = session.getProject()
    const derived = session.getDerived()
    if (!force && project === lastProject && derived === lastDerived) return
    lastProject = project
    lastDerived = derived
    clearContent()
    if (project !== null && derived !== null) {
      const snapshot = { project, derived }
      const content = new THREE.Group()
      content.name = PV_CONTENT_NAME
      content.add(buildRoof(snapshot))
      content.add(buildModules(snapshot))
      const bounds = previewBounds(snapshot)
      displayScale = bounds === null ? 1 : PREVIEW_TARGET_RADIUS / bounds.radius
      if (bounds !== null) {
        content.scale.setScalar(displayScale)
        content.position.set(
          -bounds.center[0] * displayScale,
          -bounds.center[1] * displayScale,
          -bounds.center[2] * displayScale,
        )
      }
      content.userData = {
        previewScale: displayScale,
        previewTargetRadius: PREVIEW_TARGET_RADIUS,
      }
      group.add(content)
    }
    requestRender()
  }

  return {
    id: PV_SCENE_PROVIDER_ID,

    build(context) {
      if (disposed) throw new Error('光伏场景 provider 已释放，不能再次 build。')
      if (built) throw new Error('光伏场景 provider 已经 build 过；请先 dispose 再重建。')
      if (context === null || typeof context !== 'object') {
        throw new TypeError('SceneProviderContext 缺失。')
      }
      if (
        context.scene === null ||
        typeof context.scene !== 'object' ||
        typeof context.scene.add !== 'function'
      ) {
        throw new TypeError('光伏场景 provider 需要 three 场景（context.scene.add 不存在）。')
      }
      scene = context.scene
      ownership = context.ownership ?? null
      requestRender = typeof context.requestRender === 'function' ? context.requestRender : () => {}
      group = new THREE.Group()
      group.name = PV_GROUP_NAME
      group.userData = { providerId: PV_SCENE_PROVIDER_ID }
      scene.add(group)
      built = true
      unsubscribe = session.subscribe(() => rebuild())
      rebuild(true)
    },

    dispose() {
      if (disposed) return
      disposed = true
      if (typeof unsubscribe === 'function') unsubscribe()
      unsubscribe = null
      if (scene !== null && group !== null) scene.remove(group)
      clearContent()
      group = null
      scene = null
      ownership = null
      built = false
      lastProject = null
      lastDerived = null
    },

    stats() {
      return {
        built,
        projectId: lastProject?.id ?? null,
        moduleCount: lastDerived?.summary?.moduleCount ?? 0,
        surfaceCount: lastDerived?.summary?.surfaceCount ?? 0,
        previewScale: displayScale,
      }
    },
  }
}
