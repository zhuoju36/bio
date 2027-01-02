/**
 * 体块**视口叠加层**（ADR-0066 **M1**）：标高线 / 正交轴网 / 派生楼板线。
 *
 * ## 三块内容
 *
 * | 对象 | 名字（稳定钩子） | 说明 |
 * |---|---|---|
 * | 标高线 | `bio-plugin-arch-mass.level:<levelId>` | 每层底/顶各一条水平线（沿场景 AABB 的 X 向），共 `层数 × 2` 段 |
 * | 轴网 | `bio-plugin-arch-mass.grid:x` / `…:y` | 按 `grids.x/y.values` 画正交直线，端点截断到场景 AABB；轴线坐标越界时钳到 AABB 边界 |
 * | 楼板线 | `bio-plugin-arch-mass.floor:<bodyId>:<levelId>` | 对每个已标注且 `enableLevels !== false` 的 body，用 M0 `sliceMeshLevels` 在层中高度切片，把闭合成环的线段画成 `LineSegments` |
 *
 * **不修改 cad3d 网格**：叠加层全部是本插件自建的 `BufferGeometry`，登记进
 * 宿主 `ownership`；重建时先释放旧几何，`dispose()` 后 ownership 归零。
 *
 * ## 数据来源
 *
 * ```text
 * documentStore.subscribe ─┐
 *                          ├─ request() ──300ms 尾沿合并──> rebuild()
 * viewport.onSceneMeshChange ┘
 * ```
 *
 * 与指标插件同一节流口径（300 ms）：窗口内连续变化只重建**一次**，重建读取
 * 执行那一刻的最新文档语义与网格快照。空网格 / 文档没有语义 → **清空**叠加
 * 层并给出可读原因（`state.overlayNote`），不画"上一次的旧线"。
 *
 * ## 性能闸值（M1 明确口径）
 *
 * 逐层切片是 O(三角形数 × 层数)，对超大体块会拖慢视口。因此：
 * - 已标注 body 数 **> 100**，或这些 body 的顶点总数 **> 500 000** → 只画标高
 *   线与轴网，**跳过逐层切片**，并在 `state.overlayNote` 里说明原因与阈值；
 * - 阈值是常量（`MAX_SLICE_BODY_COUNT` / `MAX_SLICE_VERTEX_COUNT`），测试可
 *   直接用它们构造边界用例。
 *
 * ## 单位
 *
 * `sceneMesh()` 的 `lengthUnit` 支持 `mm`（缺省）与 `m`：`m` 时切片前把顶点
 * 换算到 mm 交给 M0，画回场景时再除回去；其它单位**拒绝**叠加（不猜比例尺）。
 *
 * ## 没做的
 *
 * 标高/轴号的 sprite 标签是 M1 的**可选项**，本轮没做（面板列表已给出读数）；
 * 半透明表皮属于 M2。`import * as THREE from 'three'` 的解析与 cad3d / 场地
 * 插件相同（页面 import map → `/vendor/three.module.js`）。
 */

import { t } from './i18n.js'
import * as THREE from 'three'

import { sliceMeshLevels } from './semantics/index.js'

/** provider id（视口诊断/验收按它确认体块内容已注册）。 */
export const MASS_SCENE_PROVIDER_ID = 'bio-plugin-arch-mass.scene'

/** 根组名：测试与真机验收按 `scene.getObjectByName()` 找它。 */
export const MASS_GROUP_NAME = 'bio-plugin-arch-mass'

/** 标高线子组名。 */
export const MASS_LEVEL_GROUP_NAME = 'bio-plugin-arch-mass.levels'

/** 单层标高线名字前缀（后接 `levelId`）。 */
export const MASS_LEVEL_LINE_PREFIX = 'bio-plugin-arch-mass.level:'

/** 轴网子组名。 */
export const MASS_GRID_GROUP_NAME = 'bio-plugin-arch-mass.grids'

/** X / Y 方向轴网对象名。 */
export const MASS_GRID_X_LINE_NAME = 'bio-plugin-arch-mass.grid:x'
export const MASS_GRID_Y_LINE_NAME = 'bio-plugin-arch-mass.grid:y'

/** 楼板线子组名。 */
export const MASS_FLOOR_GROUP_NAME = 'bio-plugin-arch-mass.floors'

/** 单个 body × 层的楼板线名字前缀（后接 `bodyId:levelId`）。 */
export const MASS_FLOOR_LINE_PREFIX = 'bio-plugin-arch-mass.floor:'

/** 重建节流窗口（ms）：与指标插件同口径的 300 ms。 */
export const OVERLAY_THROTTLE_MS = 300

/** 逐层切片 body 数上限：超过只画标高/轴网。 */
export const MAX_SLICE_BODY_COUNT = 100

/** 逐层切片顶点数上限（已标注 body 的顶点总和）：超过只画标高/轴网。 */
export const MAX_SLICE_VERTEX_COUNT = 500000

/** 标高线颜色（暖黄）。 */
const LEVEL_COLOR = 0xe0b24a

/** 轴网颜色（冷灰蓝）。 */
const GRID_COLOR = 0x8fa6bd

/** 楼板线颜色（青绿）。 */
const FLOOR_COLOR = 0x4fbf9a

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 场景快照的长度单位 → 换算到 mm 的倍数；不支持的单位返回失败（不猜）。 */
function readUnitScale(snapshot) {
  const unit = snapshot?.lengthUnit
  if (unit === undefined || unit === null || unit === 'mm') {
    return { ok: true, scale: 1, lengthUnit: 'mm' }
  }
  if (unit === 'm') return { ok: true, scale: 1000, lengthUnit: 'm' }
  return {
    ok: false,
    reason: t('archmass.unsupported-viewport-length-unit-0-overlays', { 0: JSON.stringify(unit) }),
  }
}

/**
 * 场景网格快照的 AABB（mm）。只读 `positions`；没有有限顶点返回失败。
 *
 * @returns {{ok:true, minX:number,minY:number,minZ:number,maxX:number,maxY:number,maxZ:number,
 *   meshCount:number, vertexCount:number} | {ok:false, reason:string}}
 */
function sceneBoundsOf(snapshot, scale) {
  const meshes = Array.isArray(snapshot?.meshes) ? snapshot.meshes : []
  if (meshes.length === 0) {
    return { ok: false, reason: t('archmass.the-scene-has-no-bodies-scenemesh-meshes-is-2') }
  }
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let vertexCount = 0
  for (const mesh of meshes) {
    const positions = mesh?.positions
    if (positions === null || positions === undefined || typeof positions.length !== 'number') {
      continue
    }
    for (let index = 0; index + 2 < positions.length; index += 3) {
      const x = Number(positions[index]) * scale
      const y = Number(positions[index + 1]) * scale
      const z = Number(positions[index + 2]) * scale
      if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) continue
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
      vertexCount += 1
    }
  }
  if (vertexCount === 0) {
    return { ok: false, reason: t('archmass.the-scene-mesh-has-no-finite-coordinate') }
  }
  return {
    ok: true,
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    meshCount: meshes.length,
    vertexCount,
  }
}

/** 已标注 body 的顶点数与网格查找表。 */
function annotatedMeshInfo(snapshot, buildings) {
  const meshes = Array.isArray(snapshot?.meshes) ? snapshot.meshes : []
  const byBodyId = new Map()
  for (const mesh of meshes) {
    const bodyId = typeof mesh?.bodyId === 'string' ? mesh.bodyId.trim() : ''
    if (bodyId === '' || byBodyId.has(bodyId)) continue
    byBodyId.set(bodyId, mesh)
  }
  const bodyIds = Object.keys(buildings).sort()
  let vertexCount = 0
  for (const bodyId of bodyIds) {
    const mesh = byBodyId.get(bodyId)
    const length = mesh?.positions?.length
    if (typeof length === 'number' && Number.isFinite(length)) vertexCount += length / 3
  }
  return { bodyIds, byBodyId, vertexCount }
}

/** 把网格顶点换算到 mm 的扁平数组（切片内核只认 mm）。 */
function positionsInMillimeters(positions, scale) {
  if (scale === 1) {
    return positions instanceof Float64Array ? positions : Float64Array.from(positions)
  }
  const out = new Float64Array(positions.length)
  for (let index = 0; index < positions.length; index += 1) {
    const value = Number(positions[index])
    out[index] = isFiniteNumber(value) ? value * scale : Number.NaN
  }
  return out
}

/**
 * 创建体块场景 provider。
 *
 * @param {{
 *   store?: {
 *     get(): object|null,
 *     subscribe(listener: (value: object|null) => void): () => void,
 *   } | null,
 *   state?: ReturnType<typeof import('./mass-state.js').createMassState> | null,
 *   viewport?: {
 *     sceneMesh?: () => object|null,
 *     onSceneMeshChange?: (listener: (change: object) => void) => () => void,
 *   } | null,
 *   floorAreas?: import('./mass-floor-cache.js').createFloorAreaCache | null,
 *   id?: string,
 *   throttleMs?: number,
 *   setTimeout?: (handler: () => void, ms: number) => unknown,
 *   clearTimeout?: (handle: unknown) => void,
 * }} [options]
 */
export function createMassSceneProvider(options = {}) {
  const store = options.store ?? null
  const state = options.state ?? null
  const viewport = options.viewport ?? null
  const floorAreas = options.floorAreas ?? null
  const id = options.id ?? MASS_SCENE_PROVIDER_ID
  const throttleMs =
    Number.isFinite(options.throttleMs) && options.throttleMs >= 0
      ? options.throttleMs
      : OVERLAY_THROTTLE_MS
  const setTimeoutImpl =
    typeof options.setTimeout === 'function'
      ? options.setTimeout
      : (handler, ms) => setTimeout(handler, ms)
  const clearTimeoutImpl =
    typeof options.clearTimeout === 'function'
      ? options.clearTimeout
      : (handle) => clearTimeout(handle)

  let scene = null
  let ownership = null
  let requestRender = () => {}
  let group = null
  let levelGroup = null
  let gridGroup = null
  let floorGroup = null
  let levelMaterial = null
  let gridMaterial = null
  let floorMaterial = null
  let built = false
  let disposed = false
  /** @type {{object: THREE.Object3D, geometry: THREE.BufferGeometry}[]} */
  let levelLines = []
  let gridLines = []
  let floorLines = []
  let offStore = null
  let offSceneMesh = null
  let timer = null
  let requestCount = 0
  let rebuildCount = 0

  /** 最近一次重建统计（`stats()` 返回它）。 */
  let lastStats = null

  function release(resource) {
    if (resource === null || resource === undefined || ownership === null) return
    ownership.release(resource)
  }

  function publishNote(note) {
    if (state === null || typeof state.set !== 'function') return
    state.set({ overlayNote: note ?? null })
  }

  function clearLines() {
    for (const entry of levelLines) {
      if (levelGroup !== null) levelGroup.remove(entry.object)
      release(entry.geometry)
    }
    for (const entry of gridLines) {
      if (gridGroup !== null) gridGroup.remove(entry.object)
      release(entry.geometry)
    }
    for (const entry of floorLines) {
      if (floorGroup !== null) floorGroup.remove(entry.object)
      release(entry.geometry)
    }
    levelLines = []
    gridLines = []
    floorLines = []
  }

  /** 每层底/顶各一条水平线；返回段数与对象数。 */
  function rebuildLevels(documentSnapshot, bounds, scale) {
    const levels = Array.isArray(documentSnapshot?.levels?.levels)
      ? documentSnapshot.levels.levels
      : []
    const y = bounds.minY / scale
    const x0 = bounds.minX / scale
    const x1 = bounds.maxX / scale
    for (const level of levels) {
      if (
        !isFiniteNumber(level?.elevation) ||
        !isFiniteNumber(level?.height) ||
        !(level.height > 0)
      ) {
        continue
      }
      const bottom = level.elevation / scale
      const top = (level.elevation + level.height) / scale
      const positions = new Float32Array(12)
      positions.set([x0, y, bottom, x1, y, bottom, x0, y, top, x1, y, top])
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      const line = new THREE.LineSegments(geometry, levelMaterial)
      line.name = `${MASS_LEVEL_LINE_PREFIX}${level.id}`
      line.userData = {
        providerId: id,
        levelId: level.id,
        levelName: level.name,
        elevation: level.elevation,
        top: level.elevation + level.height,
        segmentCount: 2,
        lengthUnit: 'mm',
        overlay: true,
      }
      if (levelGroup !== null) levelGroup.add(line)
      levelLines.push({ object: line, geometry })
      if (ownership !== null) ownership.add(geometry, 'arch-mass-level-geometry')
    }
    return { objectCount: levelLines.length, segmentCount: levelLines.length * 2 }
  }

  /** 正交轴网：每个轴线一条线段，端点截断到场景 AABB。 */
  function rebuildGrids(documentSnapshot, bounds, scale) {
    const grids = documentSnapshot?.grids
    const axes = [
      {
        axis: 'x',
        values: Array.isArray(grids?.x?.values) ? grids.x.values : [],
        name: MASS_GRID_X_LINE_NAME,
      },
      {
        axis: 'y',
        values: Array.isArray(grids?.y?.values) ? grids.y.values : [],
        name: MASS_GRID_Y_LINE_NAME,
      },
    ]
    let clampedCount = 0
    let segmentCount = 0
    for (const entry of axes) {
      if (entry.values.length === 0) continue
      const positions = new Float32Array(entry.values.length * 6)
      let offset = 0
      for (const raw of entry.values) {
        if (!isFiniteNumber(raw)) continue
        const value = raw / scale
        if (entry.axis === 'x') {
          const x = Math.min(bounds.maxX / scale, Math.max(bounds.minX / scale, value))
          if (x !== value) clampedCount += 1
          positions.set([x, bounds.minY / scale, bounds.minZ / scale, x, bounds.maxY / scale, bounds.minZ / scale], offset)
        } else {
          const y = Math.min(bounds.maxY / scale, Math.max(bounds.minY / scale, value))
          if (y !== value) clampedCount += 1
          positions.set([bounds.minX / scale, y, bounds.minZ / scale, bounds.maxX / scale, y, bounds.minZ / scale], offset)
        }
        offset += 6
        segmentCount += 1
      }
      if (segmentCount === 0 || offset === 0) continue
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute(
        'position',
        new THREE.BufferAttribute(positions.subarray(0, offset), 3),
      )
      const line = new THREE.LineSegments(geometry, gridMaterial)
      line.name = entry.name
      line.userData = {
        providerId: id,
        axis: entry.axis,
        valueCount: entry.values.length,
        segmentCount: offset / 6,
        lengthUnit: 'mm',
        overlay: true,
      }
      if (gridGroup !== null) gridGroup.add(line)
      gridLines.push({ object: line, geometry })
      if (ownership !== null) ownership.add(geometry, 'arch-mass-grid-geometry')
    }
    return { xCount: axes[0].values.length, yCount: axes[1].values.length, lineCount: segmentCount, clampedCount }
  }

  /** 逐层切片 → 楼板环线（不修改 cad3d 网格）。 */
  function rebuildFloors(documentSnapshot, snapshot, scale) {
    const buildings =
      isRecord(documentSnapshot?.buildings) ? documentSnapshot.buildings : {}
    const info = annotatedMeshInfo(snapshot, buildings)
    if (info.bodyIds.length === 0) {
      return {
        bodyCount: 0,
        slicedBodyCount: 0,
        ringCount: 0,
        segmentCount: 0,
        skippedSlicing: false,
        floorAreaEntries: [],
        note: null,
      }
    }
    if (info.bodyIds.length > MAX_SLICE_BODY_COUNT || info.vertexCount > MAX_SLICE_VERTEX_COUNT) {
      return {
        bodyCount: info.bodyIds.length,
        slicedBodyCount: 0,
        ringCount: 0,
        segmentCount: 0,
        skippedSlicing: true,
        floorAreaEntries: [],
        note:
          t('archmass.0-annotated-bodies-1-vertices-above-the-storey', { 0: info.bodyIds.length, 1: info.vertexCount }) +
          t('archmass.0-bodies-or-1-vertices', { 0: MAX_SLICE_BODY_COUNT, 1: MAX_SLICE_VERTEX_COUNT }) +
          t('archmass.showing-only-level-lines-and-grids-skipping'),
      }
    }
    let slicedBodyCount = 0
    let ringCount = 0
    let segmentCount = 0
    let failedLevelCount = 0
    const missingBodyIds = []
    /** @type {Array<{bodyId:string, levels:Array<object>}>} 同步缓存给 ArchMassContext.getFloorAreas() */
    const floorAreaEntries = []
    for (const bodyId of info.bodyIds) {
      const spec = buildings[bodyId]
      if (spec?.enableLevels === false) continue
      const mesh = info.byBodyId.get(bodyId)
      if (mesh === undefined) {
        missingBodyIds.push(bodyId)
        continue
      }
      const positions = mesh.positions
      if (positions === null || positions === undefined || typeof positions.length !== 'number') {
        missingBodyIds.push(bodyId)
        continue
      }
      const indices = mesh.indices
      if (indices === null || indices === undefined || typeof indices.length !== 'number') {
        missingBodyIds.push(bodyId)
        continue
      }
      const meshMm = {
        positions: positionsInMillimeters(positions, scale),
        indices,
      }
      const levelResults = sliceMeshLevels(meshMm, documentSnapshot.levels, {
        building: spec,
      })
      slicedBodyCount += 1
      floorAreaEntries.push({
        bodyId,
        levels: levelResults.map((result) => {
          const level = {
            levelId: result.levelId,
            name: result.name,
            areaM2: result.ok ? result.areaM2 : 0,
            ok: result.ok,
          }
          if (!result.ok && typeof result.reason === 'string') level.reason = result.reason
          return level
        }),
      })
      for (const result of levelResults) {
        if (result.ok !== true) {
          failedLevelCount += 1
          continue
        }
        if (!Array.isArray(result.loops) || result.loops.length === 0) continue
        const coordinates = []
        for (const loop of result.loops) {
          if (!Array.isArray(loop) || loop.length < 3) continue
          for (let index = 0; index < loop.length; index += 1) {
            const current = loop[index]
            const next = loop[(index + 1) % loop.length]
            coordinates.push(
              current[0] / scale,
              current[1] / scale,
              result.sampleZ / scale,
              next[0] / scale,
              next[1] / scale,
              result.sampleZ / scale,
            )
          }
        }
        if (coordinates.length === 0) continue
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute(
          'position',
          new THREE.BufferAttribute(new Float32Array(coordinates), 3),
        )
        const line = new THREE.LineSegments(geometry, floorMaterial)
        line.name = `${MASS_FLOOR_LINE_PREFIX}${bodyId}:${result.levelId}`
        line.userData = {
          providerId: id,
          bodyId,
          levelId: result.levelId,
          sampleZ: result.sampleZ,
          loopCount: result.loops.length,
          segmentCount: coordinates.length / 6,
          areaM2: result.areaM2,
          lengthUnit: 'mm',
          overlay: true,
        }
        if (floorGroup !== null) floorGroup.add(line)
        floorLines.push({ object: line, geometry })
        if (ownership !== null) ownership.add(geometry, 'arch-mass-floor-geometry')
        ringCount += 1
        segmentCount += coordinates.length / 6
      }
    }
    const notes = []
    if (missingBodyIds.length > 0) {
      notes.push(
        t('archmass.0-annotated-bodies-were-not-found-in-the-scene-1', { 0: missingBodyIds.length, 1: missingBodyIds.slice(0, 3).join('、') }) +
          t('archmass.0-their-slab-lines-were-not-generated', { 0: missingBodyIds.length > 3 ? '…' : '' }),
      )
    }
    if (failedLevelCount > 0) {
      notes.push(t('archmass.0-storeys-did-not-slice-into-a-closed-loop-m0', { 0: failedLevelCount }))
    }
    return {
      bodyCount: info.bodyIds.length,
      slicedBodyCount,
      ringCount,
      segmentCount,
      skippedSlicing: false,
      floorAreaEntries,
      note: notes.length === 0 ? null : notes.join('；'),
    }
  }

  function readSceneMesh() {
    if (viewport === null || typeof viewport.sceneMesh !== 'function') {
      return { ok: false, reason: t('archmass.the-host-has-no-api-viewport-scenemesh-overlays') }
    }
    let snapshot
    try {
      snapshot = viewport.sceneMesh()
    } catch (error) {
      return {
        ok: false,
        reason: t('archmass.failed-to-read-the-scene-mesh-0', { 0: error instanceof Error ? error.message : String(error) }),
      }
    }
    if (snapshot === null || snapshot === undefined) {
      return { ok: false, reason: t('archmass.the-viewport-has-no-mesh-snapshot-yet-scenemesh') }
    }
    return { ok: true, snapshot }
  }

  /** 真正重建一次（同步）。空网格 / 无语义时清空叠加层。 */
  function rebuild() {
    if (!built || disposed) return
    rebuildCount += 1
    clearLines()
    const documentSnapshot = typeof store?.get === 'function' ? store.get() : null
    const read = readSceneMesh()
    if (!read.ok) {
      floorAreas?.clear()
      lastStats = emptyStats(read.reason)
      publishNote(read.reason)
      requestRender()
      return
    }
    const unit = readUnitScale(read.snapshot)
    if (!unit.ok) {
      floorAreas?.clear()
      lastStats = emptyStats(unit.reason)
      publishNote(unit.reason)
      requestRender()
      return
    }
    const bounds = sceneBoundsOf(read.snapshot, unit.scale)
    if (!bounds.ok) {
      floorAreas?.clear()
      lastStats = emptyStats(bounds.reason)
      publishNote(bounds.reason)
      requestRender()
      return
    }
    if (documentSnapshot === null) {
      const note =
        t('archmass.the-document-has-no-massing-semantics-bio-arch-2')
      floorAreas?.clear()
      lastStats = emptyStats(note, bounds, unit)
      publishNote(note)
      requestRender()
      return
    }

    const levels = rebuildLevels(documentSnapshot, bounds, unit.scale)
    const grids = rebuildGrids(documentSnapshot, bounds, unit.scale)
    const floors = rebuildFloors(documentSnapshot, read.snapshot, unit.scale)
    // 逐层面积同步缓存：只有真正跑过切片的 body 才进缓存；超阈值/没网格 → null。
    floorAreas?.set(
      floors.skippedSlicing ? null : floors.floorAreaEntries.length > 0 ? floors.floorAreaEntries : null,
    )
    const notes = []
    if (floors.note !== null) notes.push(floors.note)
    if (grids.clampedCount > 0) {
      notes.push(t('archmass.0-grid-coordinates-fell-outside-the-scene', { 0: grids.clampedCount }))
    }
    const note = notes.length === 0 ? null : notes.join('；')
    lastStats = {
      id,
      built,
      throttleMs,
      lengthUnit: unit.lengthUnit,
      bounds,
      levels,
      grids,
      floors,
      note,
      counters: { requestCount, rebuildCount, pending: timer !== null },
    }
    publishNote(note)
    requestRender()
  }

  function emptyStats(reason, bounds, unit) {
    return {
      id,
      built,
      throttleMs,
      lengthUnit: unit?.lengthUnit ?? null,
      bounds: bounds ?? null,
      levels: { objectCount: 0, segmentCount: 0 },
      grids: { xCount: 0, yCount: 0, lineCount: 0, clampedCount: 0 },
      floors: {
        bodyCount: 0,
        slicedBodyCount: 0,
        ringCount: 0,
        segmentCount: 0,
        skippedSlicing: false,
        note: null,
      },
      note: reason,
      counters: { requestCount, rebuildCount, pending: timer !== null },
    }
  }

  /**
   * 请求一次合并后的重建（尾沿 300 ms）。
   *
   * 已有 pending 时直接返回：不叠加定时器、不排队第二次——执行时读到的是
   * 那一刻的最新快照。
   */
  function request() {
    if (!built || disposed) return
    requestCount += 1
    if (timer !== null) return
    timer = setTimeoutImpl(() => {
      timer = null
      if (disposed) return
      rebuild()
    }, throttleMs)
  }

  const provider = {
    id,
    build(context) {
      if (built) throw new Error(t('archmass.the-massing-scene-provider-is-already-built'))
      if (context === null || typeof context !== 'object') {
        throw new TypeError(t('archmass.sceneprovidercontext-is-missing'))
      }
      const targetScene = context.scene
      if (
        targetScene === null ||
        typeof targetScene !== 'object' ||
        typeof targetScene.add !== 'function'
      ) {
        throw new TypeError(t('archmass.the-massing-scene-provider-needs-a-three-scene'))
      }
      scene = targetScene
      ownership = context.ownership ?? null
      requestRender = typeof context.requestRender === 'function' ? context.requestRender : () => {}

      group = new THREE.Group()
      group.name = MASS_GROUP_NAME
      levelGroup = new THREE.Group()
      levelGroup.name = MASS_LEVEL_GROUP_NAME
      gridGroup = new THREE.Group()
      gridGroup.name = MASS_GRID_GROUP_NAME
      floorGroup = new THREE.Group()
      floorGroup.name = MASS_FLOOR_GROUP_NAME
      group.add(levelGroup, gridGroup, floorGroup)

      levelMaterial = new THREE.LineBasicMaterial({
        color: LEVEL_COLOR,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      })
      gridMaterial = new THREE.LineBasicMaterial({
        color: GRID_COLOR,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
      })
      floorMaterial = new THREE.LineBasicMaterial({
        color: FLOOR_COLOR,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      })
      if (ownership !== null) {
        ownership.add(levelMaterial, 'arch-mass-level-material')
        ownership.add(gridMaterial, 'arch-mass-grid-material')
        ownership.add(floorMaterial, 'arch-mass-floor-material')
      }

      scene.add(group)
      built = true
      rebuild()
      if (store !== null && typeof store.subscribe === 'function') {
        offStore = store.subscribe(() => request())
      }
      if (viewport !== null && typeof viewport.onSceneMeshChange === 'function') {
        offSceneMesh = viewport.onSceneMeshChange(() => request())
      }
    },
    /** 场景变更由 `onSceneMeshChange` / 文档订阅驱动；保留方法以符合契约。 */
    update() {},
    dispose() {
      if (disposed) return
      disposed = true
      if (timer !== null) {
        try {
          clearTimeoutImpl(timer)
        } catch (error) {
          console.error('[bio-plugin-arch-mass] 取消 pending 重建失败', error)
        }
        timer = null
      }
      if (typeof offStore === 'function') offStore()
      if (typeof offSceneMesh === 'function') offSceneMesh()
      offStore = null
      offSceneMesh = null
      clearLines()
      floorAreas?.clear()
      release(levelMaterial)
      release(gridMaterial)
      release(floorMaterial)
      levelMaterial = null
      gridMaterial = null
      floorMaterial = null
      if (scene !== null && group !== null) scene.remove(group)
      group = null
      levelGroup = null
      gridGroup = null
      floorGroup = null
      scene = null
      ownership = null
      built = false
      lastStats = null
    },
    /** 诊断：验收脚本/测试读它，不猜内部字段。 */
    stats() {
      return lastStats
    },
    /** 只读计数（测试/验收用，不参与界面）。 */
    counters() {
      return { requestCount, rebuildCount, pending: timer !== null, built, disposed }
    },
  }
  return provider
}
