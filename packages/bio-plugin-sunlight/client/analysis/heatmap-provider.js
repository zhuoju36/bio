/**
 * 累计日照**热力云图** provider（M2，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §3）。
 *
 * ## 为什么用 `THREE.Points` 而不是给原网格顶点着色
 *
 * 两个方案都能出云图，但"顶点着色原网格"在 M2 有一条硬约束：
 * **不得修改 cad3d 的网格对象**（ADR-0064 §3 的只读快照契约，M0 的
 * `SceneMeshSnapshot` 也明确"消费方不得写回 positions/indices"）。给原网格
 * 着色意味着改它的 `geometry`/`material` 或克隆全部顶点+索引，前者越界，
 * 后者在几十万三角形时内存翻倍、还得处理 M0 快照没有的材质语义。
 *
 * 因此 M2 选择 **自有 `THREE.Points`**：
 *
 * - 几何只含"采样点位置 + 每点颜色"，与 cad3d 对象零共享；
 * - 采样点本来就经过 `sampling.js` 去重/降采样，点数远小于三角形数；
 * - `sizeAttenuation=false` 让点大小是**屏幕像素**，缩放时不会糊成一片，
 *   颜色读数稳定；
 * - "无数据点不画"是天然的：只把有有限分钟数的点写进几何，NaN 直接跳过
 *   （顶点着色方案要么给个兜底色、要么留黑点，都不如"不画"诚实）。
 *
 * 代价：点云之间有空隙，远看不连续。M2 的验收是"逐采样点累计日照时长 +
 * 色阶正确"，不是"照片级连续着色"；M3 若需要连续表面，可以在此 provider
 * 之外再做一个"顶点着色（克隆几何）"版本，两者互不影响。
 *
 * ## 生命周期与所有权
 *
 * - `build(context)` 由宿主在 provider 附着时调用一次；此时才拿得到 three
 *   场景。结果可能比 build 早到（面板先算完、视口后建），所以 provider 把
 *   结果存在 `result` 里，build 后补建对象；
 * - 所有 three 资源（geometry / material）登记进 `context.ownership`，
 *   `dispose()` 与 `clear()` 逐个 `release()`（release 会 dispose 并从宿主
 *   兜底表摘掉）；因此 `ownership.size` 归零是可断言的；
 * - **空数据不建对象**：没有结果或没有有限分钟数时，场景里连 `Group` 都不加；
 *   `clear()` 之后再 `stats().pointCount === 0`；
 * - 重复 `build()` 抛错（契约要求 dispose 后再建），重复 `dispose()` 安全。
 */

import * as THREE from 'three'

import { sunlightHeatColor } from './color-scale.js'

const F32 = Float32Array

/** provider id（视口诊断/验收按它确认云图已注册）。 */
export const SUNLIGHT_HEATMAP_PROVIDER_ID = 'bio-plugin-sunlight.analysis.heatmap'

/** 云图根组名（测试/验收按 `scene.getObjectByName()` 找）。 */
export const SUNLIGHT_HEATMAP_GROUP_NAME = 'bio-plugin-sunlight.analysis.heatmap'

/** 点对象名。 */
export const SUNLIGHT_HEATMAP_POINTS_NAME = 'bio-plugin-sunlight.analysis.heatmap.points'

/** 默认点大小（CSS 像素；`sizeAttenuation=false` 时与缩放无关）。 */
export const SUNLIGHT_HEATMAP_POINT_SIZE = 4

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
  return { positions, minutes, windowMinutes }
}

/**
 * 创建热力云图 provider。
 *
 * @param {{id?: string, pointSize?: number}} [options]
 */
export function createSunlightHeatmapProvider(options = {}) {
  const id = options.id ?? SUNLIGHT_HEATMAP_PROVIDER_ID
  const pointSize =
    options.pointSize === undefined ? SUNLIGHT_HEATMAP_POINT_SIZE : options.pointSize
  if (typeof pointSize !== 'number' || !Number.isFinite(pointSize) || !(pointSize > 0)) {
    throw new RangeError('pointSize 必须是 > 0 的有限数。')
  }

  let scene = null
  let ownership = null
  let requestRender = () => {}
  let built = false
  let disposed = false
  let visible = true
  let result = null

  /** three 对象（空数据时全部为 null，场景里不出现任何本 provider 的对象）。 */
  let group = null
  let points = null
  let geometry = null
  let material = null
  /** 最近一次真正写进几何的点数（诊断/验收）。 */
  let pointCount = 0

  function releaseResource(resource) {
    if (resource === null || resource === undefined) return
    if (ownership !== null) ownership.release(resource)
    else resource.dispose?.()
  }

  function disposeObjects() {
    if (group !== null && scene !== null && group.parent === scene) scene.remove(group)
    if (points !== null && group !== null) group.remove(points)
    releaseResource(geometry)
    releaseResource(material)
    geometry = null
    material = null
    points = null
    group = null
    pointCount = 0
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

  /** 按当前 `result` 重建 three 对象；空数据时把对象全部摘掉。 */
  function rebuild() {
    if (!built || disposed || scene === null) return
    const compact = compactPoints(result)
    if (compact === null) {
      disposeObjects()
      requestRender()
      return
    }
    if (group === null) {
      group = new THREE.Group()
      group.name = SUNLIGHT_HEATMAP_GROUP_NAME
      group.visible = visible
      scene.add(group)
    }
    if (points === null) {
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
      points = new THREE.Points(geometry, material)
      points.name = SUNLIGHT_HEATMAP_POINTS_NAME
      // 点云包围盒由采样点决定，交给 three 自己算会每帧重算；M2 的采样点
      // 覆盖整个可见场景，保守地关掉视锥剔除不会丢内容，还省一次遍历。
      points.frustumCulled = false
      group.add(points)
    }
    const positionAttribute = new THREE.BufferAttribute(compact.positions, 3)
    const colorAttribute = new THREE.BufferAttribute(compact.colors, 3)
    geometry.setAttribute('position', positionAttribute)
    geometry.setAttribute('color', colorAttribute)
    geometry.computeBoundingSphere()
    pointCount = compact.count
    group.visible = visible
    requestRender()
  }

  const provider = {
    id,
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
        pointCount,
        visible,
        windowMinutes: result === null ? null : result.windowMinutes,
        sampleCount: result === null ? 0 : result.minutes.length,
        objectCount: group === null ? 0 : group.children.length,
        groupInScene:
          group !== null && scene !== null && group.parent === scene,
        pointSize,
      }
    },
  }

  return provider
}
