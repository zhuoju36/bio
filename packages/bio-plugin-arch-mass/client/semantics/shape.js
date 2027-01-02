/**
 * 外表面积 / 体积 / **体形系数**（ADR-0066 **M2**）。
 *
 * 纯函数、零 DOM、零 three：面板、AI 工具与 Node 单测跑同一份实现。网格是
 * `api.viewport.sceneMesh()` 的三角网格（世界坐标，**mm**，Z-up）。
 *
 * ## 口径（M2 冻结，写死单测）
 *
 * ```text
 * 外表面积 surfaceAreaM2 = Σ 三角形面积 / 1e6          （mm² → m²）
 * 体积     volumeM3      = |Σ a·(b×c) / 6| / 1e9      （散度定理，闭合网格）
 * 体形系数 coefficient   = 外表面积 surfaceAreaM2 / 体积 volumeM3   （1/m）
 * ```
 *
 * 体形系数**只做这一条除法**：不按层数折算、不乘任何经验系数、不区分地上地下；
 * 单位是 **1/m**。数值越小越"紧凑"。
 *
 * ## 闭合性（先验拓扑检查，不靠体积符号兜底）
 *
 * 散度定理只对**闭合、外向绕序**的曲面成立。只检查"体积 > 0"并不够：例如漏掉
 * 底面的盒子，底面在 z=0 上的通量为 0，体积公式仍会给出正确体积。因此先做
 * **半边拓扑检查**：
 *
 * 1. 顶点按坐标（完全相等）焊接成规范顶点（重复顶点不影响闭合判断）；
 * 2. 每条无向边必须恰好被 **2** 个三角形共享，且两个方向各一次；
 * 3. 自环边（退化三角形）忽略；只被 1 个三角形共享的是**开放边界**，被 >2 个
 *    共享的是**非流形边**——两类都判失败并给可读原因；
 * 4. 通过检查后才算体积；体积 **≤ 0**（绕序整体反向/零体积）同样判失败。
 *
 * 失败一律返回 `{ok:false, reason}`（**不返回负数、不猜**），调用方据此提示
 * "体块未闭合，体形系数不可用"。
 *
 * ## 已知取舍
 *
 * - 顶点按**完全相等**焊接，不做容差合并：有微小裂缝的网格按"未闭合"处理
 *   （宁可拒绝，也不把开网格当闭合体块）；
 * - 叠加体块（两个各自闭合的盒子相交）按整张网格算包围体积，不是并集体积；
 *   真机体块应保持单个闭合实体。
 */

import { t } from '../i18n.js'
import { readMeshData } from './slice.js'

/** 1 m² = 1e6 mm²。 */
const MM2_PER_M2 = 1e6

/** 1 m³ = 1e9 mm³。 */
const MM3_PER_M3 = 1e9

/** 三角形 3D 面积（mm²）。 */
function triangleArea(positions, indices, triangle) {
  const ia = indices[triangle * 3]
  const ib = indices[triangle * 3 + 1]
  const ic = indices[triangle * 3 + 2]
  const ax = positions[ia * 3]
  const ay = positions[ia * 3 + 1]
  const az = positions[ia * 3 + 2]
  const bx = positions[ib * 3]
  const by = positions[ib * 3 + 1]
  const bz = positions[ib * 3 + 2]
  const cx = positions[ic * 3]
  const cy = positions[ic * 3 + 1]
  const cz = positions[ic * 3 + 2]
  const ux = bx - ax
  const uy = by - ay
  const uz = bz - az
  const vx = cx - ax
  const vy = cy - ay
  const vz = cz - az
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  return Math.hypot(nx, ny, nz) / 2
}

/**
 * 网格外表面积（全部三角形面积之和）。
 *
 * @param {{positions: ArrayLike<number>, indices: ArrayLike<number>}} mesh
 * @returns {{ok:true, areaMm2:number, areaM2:number, triangleCount:number}
 *   | {ok:false, reason:string}}
 */
export function meshSurfaceArea(mesh) {
  const read = readMeshData(mesh)
  if (!read.ok) return { ok: false, reason: read.reason }
  const positions = read.positions
  const indices = read.indices
  const triangleCount = indices.length / 3
  let areaMm2 = 0
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    areaMm2 += triangleArea(positions, indices, triangle)
  }
  return {
    ok: true,
    areaMm2,
    areaM2: areaMm2 / MM2_PER_M2,
    triangleCount,
  }
}

/**
 * 半边拓扑检查：每条无向边恰好 2 个三角形、两个方向各一次。
 *
 * @returns {{open:number, nonManifold:number}} 开放边数 / 非流形边数
 */
function edgeDefects(positions, indices) {
  const vertexCount = positions.length / 3
  /** @type {Map<string, number>} 坐标键 → 规范顶点索引 */
  const canonicalByPosition = new Map()
  const canonical = new Uint32Array(vertexCount)
  let canonicalCount = 0
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const key = `${positions[vertex * 3]}|${positions[vertex * 3 + 1]}|${positions[vertex * 3 + 2]}`
    let index = canonicalByPosition.get(key)
    if (index === undefined) {
      index = canonicalCount
      canonicalCount += 1
      canonicalByPosition.set(key, index)
    }
    canonical[vertex] = index
  }

  /** @type {Map<string, {forward:number, backward:number}>} */
  const edges = new Map()
  const triangleCount = indices.length / 3
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const a = canonical[indices[triangle * 3]]
    const b = canonical[indices[triangle * 3 + 1]]
    const c = canonical[indices[triangle * 3 + 2]]
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      if (from === to) continue
      const low = Math.min(from, to)
      const high = Math.max(from, to)
      const key = `${low}:${high}`
      let entry = edges.get(key)
      if (entry === undefined) {
        entry = { forward: 0, backward: 0 }
        edges.set(key, entry)
      }
      if (from === low) entry.forward += 1
      else entry.backward += 1
    }
  }

  let open = 0
  let nonManifold = 0
  for (const entry of edges.values()) {
    const total = entry.forward + entry.backward
    if (entry.forward === 1 && entry.backward === 1) continue
    if (total === 1) open += 1
    else nonManifold += 1
  }
  return { open, nonManifold, edgeCount: edges.size }
}

/**
 * 网格体积（散度定理，**只对闭合网格有意义**）。
 *
 * @param {{positions: ArrayLike<number>, indices: ArrayLike<number>}} mesh
 * @returns
 *   | {ok:true, volumeMm3:number, volumeM3:number, closed:true, edgeCount:number}
 *   | {ok:false, reason:string, closed:false, openEdgeCount:number,
 *      nonManifoldEdgeCount:number}
 */
export function meshVolume(mesh) {
  const read = readMeshData(mesh)
  if (!read.ok) return { ok: false, reason: read.reason, closed: false, openEdgeCount: 0, nonManifoldEdgeCount: 0 }
  const positions = read.positions
  const indices = read.indices
  const triangleCount = indices.length / 3
  if (triangleCount < 4) {
    return {
      ok: false,
      reason: t('archmass.the-mesh-has-only-0-triangles-and-does-not-form', { 0: triangleCount }),
      closed: false,
      openEdgeCount: 0,
      nonManifoldEdgeCount: 0,
    }
  }

  const defects = edgeDefects(positions, indices)
  if (defects.open > 0 || defects.nonManifold > 0) {
    const parts = []
    if (defects.open > 0) parts.push(t('archmass.0-edges-are-shared-by-only-1-triangle-open', { 0: defects.open }))
    if (defects.nonManifold > 0) {
      parts.push(t('archmass.0-edges-are-shared-by-more-than-2-triangles-or', { 0: defects.nonManifold }))
    }
    return {
      ok: false,
      reason:
        t('archmass.the-mesh-is-not-closed-0', { 0: parts.join('，') }) +
        t('archmass.the-shape-coefficient-is-meaningful-only-for'),
      closed: false,
      openEdgeCount: defects.open,
      nonManifoldEdgeCount: defects.nonManifold,
    }
  }

  let sixTimesVolume = 0
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = indices[triangle * 3]
    const ib = indices[triangle * 3 + 1]
    const ic = indices[triangle * 3 + 2]
    const ax = positions[ia * 3]
    const ay = positions[ia * 3 + 1]
    const az = positions[ia * 3 + 2]
    const bx = positions[ib * 3]
    const by = positions[ib * 3 + 1]
    const bz = positions[ib * 3 + 2]
    const cx = positions[ic * 3]
    const cy = positions[ic * 3 + 1]
    const cz = positions[ic * 3 + 2]
    sixTimesVolume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
  }
  const volumeMm3 = sixTimesVolume / 6
  if (!(volumeMm3 > 0)) {
    return {
      ok: false,
      reason:
        t('archmass.mesh-volume-is-0-mm-0', { 0: formatNumber(volumeMm3) }) +
        t('archmass.triangle-winding-is-globally-reversed-or-the'),
      closed: false,
      openEdgeCount: 0,
      nonManifoldEdgeCount: 0,
    }
  }
  return {
    ok: true,
    volumeMm3,
    volumeM3: volumeMm3 / MM3_PER_M3,
    closed: true,
    edgeCount: defects.edgeCount,
  }
}

/**
 * 体形系数 = 外表面积 / 体积（1/m）。
 *
 * @param {{positions: ArrayLike<number>, indices: ArrayLike<number>}} mesh
 * @returns
 *   | {ok:true, surfaceAreaM2:number, volumeM3:number, coefficient:number,
 *      surfaceAreaMm2:number, volumeMm3:number, units:{surfaceArea:'m2', volume:'m3', coefficient:'1/m'}}
 *   | {ok:false, reason:string}
 */
export function shapeCoefficient(mesh) {
  const surface = meshSurfaceArea(mesh)
  if (surface.ok !== true) return { ok: false, reason: surface.reason }
  const volume = meshVolume(mesh)
  if (volume.ok !== true) return { ok: false, reason: volume.reason }
  if (!(volume.volumeM3 > 0)) {
    return { ok: false, reason: t('archmass.volume-is-0-shape-coefficient-unavailable-no') }
  }
  return {
    ok: true,
    surfaceAreaM2: surface.areaM2,
    volumeM3: volume.volumeM3,
    coefficient: surface.areaM2 / volume.volumeM3,
    surfaceAreaMm2: surface.areaMm2,
    volumeMm3: volume.volumeMm3,
    units: { surfaceArea: 'm2', volume: 'm3', coefficient: '1/m' },
  }
}

/** 只用于提示文案的数字（最多 4 位小数，去掉多余的 .0）。 */
function formatNumber(value) {
  const fixed = value.toFixed(4)
  return fixed.endsWith('.0000') ? fixed.slice(0, -5) : fixed
}
