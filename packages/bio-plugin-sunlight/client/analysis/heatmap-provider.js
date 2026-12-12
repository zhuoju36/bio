/**
 * 累计日照**热力云图** provider（M2 点云 + M3 顶点着色副本网格，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §3）。
 *
 * ## 两种模式，默认 mesh
 *
 * | 模式 | 对象 | 什么时候用 |
 * |---|---|---|
 * | `mesh`（M3 默认） | 克隆快照几何的自有 `THREE.Mesh`（`MeshBasicMaterial({vertexColors:true})`） | 顶点数 ≤ `SUNLIGHT_MESH_VERTEX_LIMIT`（20 万） |
 * | `points`（M2 + 回退） | 自有 `THREE.Points`（每采样点一个点） | 超过顶点上限、或没有网格快照、或顶点坐标不可用 |
 *
 * M2 只有 `points`：8 个顶点的立方体画出 8 个点，"看不出面"。M3 把它换成
 * **顶点着色的副本网格**——面上每个像素都是插值后的颜色，云图才真的"成面"。
 * `points` 保留为回退路径（ADR 明确要求"保留 points 作为回退/超大场景"）。
 *
 * ## 硬约束：不修改 cad3d 的网格对象
 *
 * M0 的 `SceneMeshSnapshot` 契约是**只读**（消费方不得写回 positions/indices）。
 * 所以 mesh 模式**复制**快照的 positions/indices 到自有 `BufferGeometry`：
 *
 * - 不 `geometry.setAttribute` 到 cad3d 的对象上，也不改它的 material；
 * - 复制后三个数组（position/index/color）都归本 provider 所有，`dispose()`
 *   释放它们不会影响视口里原来的网格——这一点由测试里"快照数组内容与
 *   buffer 未被改写"钉住。
 *
 * ## 顶点色从哪来
 *
 * 顶点色 = 该顶点累计日照分钟数 → `color-scale.js` 的同一份色阶（与 colorbar
 * 完全同源）。采样点与顶点之间不是一一对应（`vertexSamples` 会去重 +
 * 降采样），缺值顶点按**最近采样点**填充，理由与实现见
 * `analysis/vertex-colors.js`（不做三角形质心加权，避免把不达标区域涂淡）。
 *
 * ## 生命周期与所有权
 *
 * - `build(context)` 由宿主在 provider 附着时调用一次；此时才拿得到 three
 *   场景。结果可能比 build 早到（面板先算完、视口后建），所以 provider 把
 *   结果存在 `result` 里，build 后补建对象；
 * - 所有 three 资源（geometry / material）登记进 `context.ownership`，
 *   `dispose()` 与 `clear()` 逐个 `release()`（release 会 dispose 并从宿主
 *   兜底表摘掉）；因此 `ownership.size` 归零是可断言的；
 * - **空数据不建对象**：没有结果或没有可着色数据时，场景里连 `Group` 都不加；
 * - 模式切换（mesh ↔ points）时先释放旧几何/材质再建新的，不残留两套；
 * - 重复 `build()` 抛错（契约要求 dispose 后再建），重复 `dispose()` 安全。
 */

import * as THREE from 'three'

import { sunlightHeatColor } from './color-scale.js'
import {
  SUNLIGHT_MESH_FILL_NOTE,
  SUNLIGHT_MESH_VERTEX_LIMIT,
  buildMeshVertexColors,
  countMeshVertices,
} from './vertex-colors.js'

const F32 = Float32Array

/** provider id（视口诊断/验收按它确认云图已注册）。 */
export const SUNLIGHT_HEATMAP_PROVIDER_ID = 'bio-plugin-sunlight.analysis.heatmap'

/** 云图根组名（测试/验收按 `scene.getObjectByName()` 找）。 */
export const SUNLIGHT_HEATMAP_GROUP_NAME = 'bio-plugin-sunlight.analysis.heatmap'

/** 点对象名。 */
export const SUNLIGHT_HEATMAP_POINTS_NAME = 'bio-plugin-sunlight.analysis.heatmap.points'

/** 顶点着色网格对象名。 */
export const SUNLIGHT_HEATMAP_MESH_NAME = 'bio-plugin-sunlight.analysis.heatmap.mesh'

/** 默认点大小（CSS 像素；`sizeAttenuation=false` 时与缩放无关）。 */
export const SUNLIGHT_HEATMAP_POINT_SIZE = 4

/** 默认模式：mesh（连续表面）；`auto` 等价于"尽量 mesh，条件不满足退 points"。 */
export const SUNLIGHT_HEATMAP_DEFAULT_MODE = 'mesh'

/** 云图模式白名单。 */
export const SUNLIGHT_HEATMAP_MODES = Object.freeze(['auto', 'mesh', 'points'])

function toFloat32(values, name) {
  if (values === null || values === undefined) return null
  if (values instanceof F32) return values
  if (typeof values.length !== 'number') {
    throw new TypeError(`${name} 必须是可索引的数值序列（Float32Array/数组）。`)
  }
  const out = new F32(values.length)
  for (let index = 0; index < values.length; index += 1) out[index] = values[index]
  return out
}

/**
 * 规范化一次结果输入。
 *
 * 接受 `{positions, minutes, windowMinutes}`，也接受
 * `{positions, minutesPerSample, windowMinutes}`（与 `accumulate` 的字段名对齐）。
 * `positions` 与 `minutes` 长度必须满足 `positions.length === minutes.length * 3`
 * ——不满足是调用方的 bug，直接抛错而不是静默少画点。
 *
 * `meshes` 是 M0 快照的网格数组（可选）：给了且模式允许时就出顶点着色网格；
 * 不给就退点云。`meshes` 本身**不被修改**（只读取，`vertex-colors.js` 负责复制）。
 */
export function normalizeHeatmapResult(result) {
  if (result === null || result === undefined) return null
  if (typeof result !== 'object') throw new TypeError('云图结果必须是对象。')
  const positions = toFloat32(result.positions ?? result.samples?.positions, 'positions')
  const minutes = toFloat32(result.minutes ?? result.minutesPerSample, 'minutes')
  const windowMinutes = result.windowMinutes
  if (positions === null || minutes === null) {
    throw new TypeError('云图结果需要 positions 与 minutes（或 minutesPerSample）。')
  }
  if (positions.length !== minutes.length * 3) {
    throw new RangeError(
      `positions 长度 ${positions.length} 与 minutes 长度 ${minutes.length} 不匹配` +
        '（应为 minutes.length × 3）。',
    )
  }
  if (typeof windowMinutes !== 'number' || !Number.isFinite(windowMinutes)) {
    throw new TypeError('windowMinutes 必须是有限数。')
  }
  const meshes = Array.isArray(result.meshes) ? result.meshes : null
  return { positions, minutes, windowMinutes, meshes }
}

/**
 * 创建热力云图 provider。
 *
 * @param {{id?: string, pointSize?: number, mode?: 'auto'|'mesh'|'points', maxVertices?: number}} [options]
 */
export function createSunlightHeatmapProvider(options = {}) {
  const id = options.id ?? SUNLIGHT_HEATMAP_PROVIDER_ID
  const pointSize =
    options.pointSize === undefined ? SUNLIGHT_HEATMAP_POINT_SIZE : options.pointSize
  if (typeof pointSize !== 'number' || !Number.isFinite(pointSize) || !(pointSize > 0)) {
    throw new RangeError('pointSize 必须是 > 0 的有限数。')
  }
  const requestedMode =
    options.mode === undefined ? SUNLIGHT_HEATMAP_DEFAULT_MODE : options.mode
  if (!SUNLIGHT_HEATMAP_MODES.includes(requestedMode)) {
    throw new RangeError(`云图模式只能是 ${SUNLIGHT_HEATMAP_MODES.join('/')}（收到 ${String(options.mode)}）。`)
  }
  const maxVertices =
    Number.isInteger(options.maxVertices) && options.maxVertices > 0
      ? options.maxVertices
      : SUNLIGHT_MESH_VERTEX_LIMIT

  let scene = null
  let ownership = null
  let requestRender = () => {}
  let built = false
  let disposed = false
  let visible = true
  let result = null

  /** three 对象（空数据时全部为 null，场景里不出现任何本 provider 的对象）。 */
  let group = null
  let object = null
  let geometry = null
  let material = null
  /** 最近一次真正建出来的模式与计数（诊断/验收）。 */
  let actualMode = null
  let pointCount = 0
  let vertexCount = 0
  let triangleCount = 0
  let ratioMin = null
  let ratioMax = null
  let fillNote = null
  /** 为什么没走 mesh（`null` = 走的就是 mesh 或没有数据）。 */
  let fallbackReason = null

  function releaseResource(resource) {
    if (resource === null || resource === undefined) return
    if (ownership !== null) ownership.release(resource)
    else resource.dispose?.()
  }

  function disposeObjects() {
    if (group !== null && scene !== null && group.parent === scene) scene.remove(group)
    if (object !== null && group !== null) group.remove(object)
    releaseResource(geometry)
    releaseResource(material)
    geometry = null
    material = null
    object = null
    group = null
    pointCount = 0
    vertexCount = 0
    triangleCount = 0
    actualMode = null
    ratioMin = null
    ratioMax = null
    fillNote = null
    fallbackReason = null
  }

  /** 从结果里挤出"有点且有点颜色"的紧凑数组；没有有限点返回 null。 */
  function compactPoints(current) {
    if (current === null) return null
    const { positions, minutes, windowMinutes } = current
    const count = minutes.length
    const colors = new F32(count * 3)
    const kept = []
    for (let index = 0; index < count; index += 1) {
      const color = sunlightHeatColor(minutes[index], windowMinutes)
      if (color === null) continue
      const base = index * 3
      const x = positions[base]
      const y = positions[base + 1]
      const z = positions[base + 2]
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      kept.push(index)
      const out = (kept.length - 1) * 3
      colors[out] = color[0]
      colors[out + 1] = color[1]
      colors[out + 2] = color[2]
    }
    if (kept.length === 0) return null
    const compactPositions = new F32(kept.length * 3)
    for (let index = 0; index < kept.length; index += 1) {
      const source = kept[index] * 3
      const destination = index * 3
      compactPositions[destination] = positions[source]
      compactPositions[destination + 1] = positions[source + 1]
      compactPositions[destination + 2] = positions[source + 2]
    }
    return {
      positions: compactPositions,
      colors: colors.subarray(0, kept.length * 3),
      count: kept.length,
    }
  }

  /** 顶点着色副本网格的数据（`null` = 这个结果/模式出不了 mesh）。 */
  function meshDataOf(current) {
    if (current === null) return null
    if (requestedMode === 'points') return null
    if (current.meshes === null || current.meshes.length === 0) return null
    const data = buildMeshVertexColors({
      meshes: current.meshes,
      positions: current.positions,
      minutes: current.minutes,
      windowMinutes: current.windowMinutes,
      maxVertices,
    })
    if (data === null) {
      // 顶点超限（或几何不可用）：回退点云，并把原因如实写进 stats。
      return { tooLarge: countMeshVertices(current.meshes) > maxVertices }
    }
    return data
  }

  function ensureGroup() {
    if (group !== null) return
    group = new THREE.Group()
    group.name = SUNLIGHT_HEATMAP_GROUP_NAME
    group.visible = visible
    scene.add(group)
  }

  /** 按当前 `result` 重建 three 对象；空数据时把对象全部摘掉。 */
  function rebuild() {
    if (!built || disposed || scene === null) return
    const current = result
    if (current === null) {
      disposeObjects()
      requestRender()
      return
    }

    const meshData = meshDataOf(current)
    if (meshData !== null && meshData.tooLarge !== true) {
      disposeObjects()
      ensureGroup()
      geometry = new THREE.BufferGeometry()
      material = new THREE.MeshBasicMaterial({ vertexColors: true })
      // 云图是"覆盖面"的数据层：单面网格（楼板/墙面）从背面看也要有颜色，
      // 所以双面。遮挡关系仍由深度测试决定，不会盖住更近的几何。
      material.side = THREE.DoubleSide
      if (ownership !== null) {
        ownership.add(geometry, 'sunlight-heatmap-mesh-geometry')
        ownership.add(material, 'sunlight-heatmap-mesh-material')
      }
      geometry.setAttribute('position', new THREE.BufferAttribute(meshData.positions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(meshData.colors, 3))
      geometry.setIndex(new THREE.BufferAttribute(meshData.indices, 1))
      geometry.computeBoundingSphere()
      object = new THREE.Mesh(geometry, material)
      object.name = SUNLIGHT_HEATMAP_MESH_NAME
      object.frustumCulled = false
      group.add(object)
      actualMode = 'mesh'
      vertexCount = meshData.vertexCount
      triangleCount = meshData.triangleCount
      pointCount = 0
      ratioMin = meshData.ratioMin
      ratioMax = meshData.ratioMax
      fillNote = meshData.filledVertexCount > 0 ? SUNLIGHT_MESH_FILL_NOTE : null
      fallbackReason = null
      group.visible = visible
      requestRender()
      return
    }

    // ── points（M2 回退/超大场景）────────────────────────────────
    const compact = compactPoints(current)
    if (compact === null) {
      disposeObjects()
      requestRender()
      return
    }
    disposeObjects()
    ensureGroup()
    geometry = new THREE.BufferGeometry()
    material = new THREE.PointsMaterial({
      size: pointSize,
      sizeAttenuation: false,
      vertexColors: true,
    })
    if (ownership !== null) {
      ownership.add(geometry, 'sunlight-heatmap-geometry')
      ownership.add(material, 'sunlight-heatmap-material')
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(compact.positions, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(compact.colors, 3))
    geometry.computeBoundingSphere()
    object = new THREE.Points(geometry, material)
    object.name = SUNLIGHT_HEATMAP_POINTS_NAME
    // 点云包围盒由采样点决定，交给 three 自己算会每帧重算；采样点覆盖整个
    // 可见场景，保守地关掉视锥剔除不会丢内容，还省一次遍历。
    object.frustumCulled = false
    group.add(object)
    actualMode = 'points'
    pointCount = compact.count
    vertexCount = 0
    triangleCount = 0
    // 点云的色域直接从"有点"的分钟数算（与 compactPoints 同一遍历口径）。
    let min = Infinity
    let max = -Infinity
    for (let index = 0; index < current.minutes.length; index += 1) {
      const value = current.minutes[index]
      if (!Number.isFinite(value)) continue
      if (value < min) min = value
      if (value > max) max = value
    }
    const span = current.windowMinutes
    ratioMin = min === Infinity ? null : Math.min(1, Math.max(0, min / span))
    ratioMax = max === -Infinity ? null : Math.min(1, Math.max(0, max / span))
    fillNote = null
    fallbackReason =
      meshData !== null && meshData.tooLarge === true
        ? 'vertex-limit'
        : requestedMode === 'points'
          ? 'configured'
          : 'no-mesh-snapshot'
    group.visible = visible
    requestRender()
  }

  const provider = {
    id,
    /** 本次结果实际用的模式（`null` = 还没有结果）。 */
    get mode() {
      return actualMode
    },
    build(context) {
      if (built) throw new Error('日照云图 provider 已经 build 过；请先 dispose 再重建。')
      if (context === null || typeof context !== 'object') {
        throw new TypeError('SceneProviderContext 缺失。')
      }
      const targetScene = context.scene
      if (
        targetScene === null ||
        typeof targetScene !== 'object' ||
        typeof targetScene.add !== 'function'
      ) {
        throw new TypeError('日照云图 provider 需要 three 场景（context.scene.add 不存在）。')
      }
      scene = targetScene
      ownership = context.ownership ?? null
      requestRender =
        typeof context.requestRender === 'function' ? context.requestRender : () => {}
      built = true
      disposed = false
      if (result !== null) rebuild()
    },
    /** 宿主广播的场景变更不影响云图数据（结果由面板推入）。 */
    update() {},
    dispose() {
      if (disposed) return
      disposed = true
      disposeObjects()
      scene = null
      ownership = null
      built = false
      result = null
    },
    /** 推入一次分析结果（`null` = 清空）。 */
    setResult(next) {
      if (disposed) throw new Error('日照云图 provider 已 dispose，不能再 setResult。')
      result = normalizeHeatmapResult(next)
      if (built) rebuild()
      else requestRender()
    },
    /** 清空结果（面板关闭/重新分析前）。 */
    clear() {
      if (disposed) return
      result = null
      if (built) rebuild()
      else requestRender()
    },
    setVisible(next) {
      visible = next !== false
      if (group !== null) group.visible = visible
      requestRender()
    },
    /** 诊断：测试/验收读它，不猜内部字段。 */
    stats() {
      return {
        id,
        built,
        disposed,
        /** 请求的模式（构造参数）。 */
        requestedMode,
        /** 实际模式：'mesh' | 'points' | null。 */
        mode: actualMode,
        pointCount,
        vertexCount,
        triangleCount,
        visible,
        windowMinutes: result === null ? null : result.windowMinutes,
        sampleCount: result === null ? 0 : result.minutes.length,
        meshCount: result === null || result.meshes === null ? 0 : result.meshes.length,
        objectCount: group === null ? 0 : group.children.length,
        groupInScene: group !== null && scene !== null && group.parent === scene,
        pointSize,
        maxVertices,
        /** 归一化色阶范围（0…1）；没有数据时为 null。 */
        ratioMin,
        ratioMax,
        /** 缺值顶点的填充口径（没有触发填充时为 null）。 */
        fillNote,
        /** 没走 mesh 的原因：'vertex-limit' | 'configured' | 'no-mesh-snapshot' | null。 */
        fallbackReason,
      }
    },
  }

  return provider
}
