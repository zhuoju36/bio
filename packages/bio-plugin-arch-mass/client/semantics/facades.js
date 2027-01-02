/**
 * 立面投影面积与窗墙比（ADR-0066 **M2**）。
 *
 * 纯函数、零 DOM、零 three：浏览器面板 / AI 工具 / Node 单测跑同一份实现。
 *
 * ## 面积口径（M2 冻结）
 *
 * 对每一段立面 `{orientation, from, to, wwr, area?}`：
 *
 * 1. **法向分类**：对三角网格逐三角形求外向法向 `n̂`，取该朝向的外向单位向量
 *    `d`（N=+Y、E=+X、S=−Y、W=−X）；`n̂ · d > cos 45° = √2/2` 的三角形算作
 *    "朝这个立面的三角形"。45° 是**严格小于**：正好 45°（`dot === √2/2`）不算。
 *    水平面（屋顶/楼板）的 `dot ≈ 0` 自然被排除，背面 `dot < 0` 也被排除。
 * 2. **高度区间裁剪**：三角形面积只在 `[from, to]`（mm，闭区间）内计入。整个
 *    三角形落在区间内取全面积；跨过区间边界时用 Sutherland–Hodgman 把三角形
 *    裁到 `z ≥ from` 与 `z ≤ to` 两条水平半空间内，再取裁剪后多边形的 3D 面积。
 *    于是"同一朝向、上下相邻两段"的面积之和等于整面（**不重复、不遗漏**）。
 * 3. **不投影到竖直平面**：分段面积是"朝该朝向的三角形面积之和"（M2 明确口径），
 *    不是把任意斜面投影到竖直面的面积。竖直墙面两者相同；倾斜墙面按斜面面积计。
 * 4. **无匹配三角形**：该段面积记 **0** 并给一条 `warnings`，**不猜**、不拿相邻
 *    朝向或包围盒补值。
 * 5. **人工面积**：分段自带 `area`（m²）时优先用它（`source:'manual'`），用于
 *    模型没有对应三角面（例如玻璃幕墙单独建模）的场合；`area` 为 0 时窗面积也
 *    是 0，并给 warning。
 *
 * 面积单位：网格顶点是 **mm**，`areaM2 = mm² / 1e6`；窗面积
 * `windowAreaM2 = areaM2 × wwr`。
 *
 * ## 边界
 *
 * - `facades` 为空数组 → `{ok:true, facades:[], totalAreaM2:0, ...}`（合法空结果）；
 * - 朝向词表 / `from < to` / `from ≥ 0` / `wwr ∈ [0,1]` / `area ≥ 0` 任一非法 →
 *   `{ok:false, reason}`，不返回部分结果（调用方应先用 `normalizeBuildingSpec`）；
 * - 同朝向区间重叠不在这里二次拦截（`BuildingSpec` 已冻结该约束），但重叠会
 *   导致重复计入，因此调用方必须传归一化后的分段。
 */

import { t } from '../i18n.js'
import { FACADE_ORIENTATIONS } from './building-spec.js'
import { readMeshData } from './slice.js'

/** 法向分类阈值：`cos 45°`（夹角严格小于 45° 才算朝向该立面）。 */
export const FACADE_NORMAL_COS_THRESHOLD = Math.SQRT1_2

/** 各朝向的**外向**单位向量（世界坐标 Z-up：+X 东、+Y 北）。 */
export const FACADE_DIRECTIONS = Object.freeze({
  N: Object.freeze([0, 1, 0]),
  E: Object.freeze([1, 0, 0]),
  S: Object.freeze([0, -1, 0]),
  W: Object.freeze([-1, 0, 0]),
})

/** 1 m² = 1e6 mm²。 */
const MM2_PER_M2 = 1e6

/** 裁剪容差（mm）：只吸收浮点尾差，不改变几何判断。 */
const EPS = 1e-9

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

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

/** 三角形外向单位法向；退化三角形返回 `null`。 */
function unitNormal(positions, indices, triangle) {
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
  const length = Math.hypot(nx, ny, nz)
  if (!(length > 0)) return null
  return [nx / length, ny / length, nz / length]
}

/** 三角形三个顶点的 Z 区间（mm）。 */
function triangleZRange(positions, indices, triangle) {
  const ia = indices[triangle * 3]
  const ib = indices[triangle * 3 + 1]
  const ic = indices[triangle * 3 + 2]
  const az = positions[ia * 3 + 2]
  const bz = positions[ib * 3 + 2]
  const cz = positions[ic * 3 + 2]
  return { min: Math.min(az, bz, cz), max: Math.max(az, bz, cz) }
}

/**
 * Sutherland–Hodgman：用 `signedDistance(point) >= 0` 的半空间裁剪多边形。
 * 多边形顶点是 `[x, y, z]`；裁剪平面与 Z 轴平行，只改 Z 插值，不改拓扑。
 */
function clipPolygon(polygon, signedDistance) {
  if (polygon.length === 0) return []
  /** @type {number[][]} */
  const out = []
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index]
    const next = polygon[(index + 1) % polygon.length]
    const dc = signedDistance(current)
    const dn = signedDistance(next)
    if (dc >= -EPS) out.push(current)
    const crosses = (dc > EPS && dn < -EPS) || (dc < -EPS && dn > EPS)
    if (crosses) {
      const t = dc / (dc - dn)
      out.push([
        current[0] + t * (next[0] - current[0]),
        current[1] + t * (next[1] - current[1]),
        current[2] + t * (next[2] - current[2]),
      ])
    }
  }
  return out
}

/** 3D 平面多边形面积（mm²）：`|Σ p_i × p_{i+1}| / 2`。 */
function polygonArea(polygon) {
  if (polygon.length < 3) return 0
  let nx = 0
  let ny = 0
  let nz = 0
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index]
    const next = polygon[(index + 1) % polygon.length]
    nx += current[1] * next[2] - current[2] * next[1]
    ny += current[2] * next[0] - current[0] * next[2]
    nz += current[0] * next[1] - current[1] * next[0]
  }
  return Math.hypot(nx, ny, nz) / 2
}

/** 三角形在 `[from, to]`（mm）内的面积；完全在区间外返回 0。 */
function triangleAreaInBand(positions, indices, triangle, from, to) {
  const range = triangleZRange(positions, indices, triangle)
  if (range.max <= from + EPS || range.min >= to - EPS) return 0
  const area = triangleArea(positions, indices, triangle)
  if (!(area > 0)) return 0
  if (range.min >= from - EPS && range.max <= to + EPS) return area
  const ia = indices[triangle * 3]
  const ib = indices[triangle * 3 + 1]
  const ic = indices[triangle * 3 + 2]
  /** @type {number[][]} */
  let polygon = [
    [positions[ia * 3], positions[ia * 3 + 1], positions[ia * 3 + 2]],
    [positions[ib * 3], positions[ib * 3 + 1], positions[ib * 3 + 2]],
    [positions[ic * 3], positions[ic * 3 + 1], positions[ic * 3 + 2]],
  ]
  polygon = clipPolygon(polygon, (point) => point[2] - from)
  polygon = clipPolygon(polygon, (point) => to - point[2])
  return polygonArea(polygon)
}

/** 校验一段立面输入；非法返回可读 reason（不抛）。 */
function validateFacade(facade, index) {
  const label = `facades[${index}]`
  if (!isRecord(facade)) return t('archmass.0-must-be-an-object', { 0: label })
  if (
    typeof facade.orientation !== 'string' ||
    !FACADE_ORIENTATIONS.includes(facade.orientation)
  ) {
    return t('archmass.0-orientation-must-be-one-of-1', { 0: label, 1: FACADE_ORIENTATIONS.join(' / ') })
  }
  if (!isFiniteNumber(facade.from) || facade.from < 0) {
    return t('archmass.0-from-must-be-a-finite-number-0-mm', { 0: label })
  }
  if (!isFiniteNumber(facade.to) || !(facade.to > facade.from)) {
    return t('archmass.0-to-must-be-greater-than-from-got-1', { 0: label, 1: String(facade.to) })
  }
  if (!isFiniteNumber(facade.wwr) || facade.wwr < 0 || facade.wwr > 1) {
    return t('archmass.0-wwr-must-be-a-finite-number-within-0-1', { 0: label })
  }
  if (
    facade.area !== undefined &&
    (!isFiniteNumber(facade.area) || facade.area < 0)
  ) {
    return t('archmass.0-area-must-be-a-finite-number-0-m', { 0: label })
  }
  return null
}

/**
 * 按朝向 / 高度分段计算立面投影面积与窗面积。
 *
 * @param {{positions: ArrayLike<number>, indices: ArrayLike<number>}} mesh
 *   世界坐标（mm，Z-up）三角网格。
 * @param {ReadonlyArray<object>} facades `BuildingSpec.facades`（已归一化；
 *   同朝向区间不得重叠）。
 * @returns
 *   | {ok:true, facades:Array<{orientation:string,from:number,to:number,areaM2:number,
 *       wwr:number,windowAreaM2:number,source:'mesh'|'manual',matchedTriangles:number}>,
 *      totalAreaM2:number, totalWindowAreaM2:number, warnings:string[],
 *      criterion:string, units:object}
 *   | {ok:false, reason:string}
 */
export function computeFacadeAreas(mesh, facades) {
  if (!Array.isArray(facades)) {
    return { ok: false, reason: t('archmass.facades-must-be-an-array-buildingspec-facades') }
  }
  if (facades.length === 0) {
    return {
      ok: true,
      facades: [],
      totalAreaM2: 0,
      totalWindowAreaM2: 0,
      warnings: [],
      criterion: t('archmass.sum-of-triangle-areas-whose-normal-is-within-45'),
      units: { height: 'mm', area: 'm2' },
    }
  }

  const read = readMeshData(mesh)
  if (!read.ok) return { ok: false, reason: read.reason }
  const positions = read.positions
  const indices = read.indices
  const triangleCount = indices.length / 3

  /** @type {string[]} */
  const warnings = []
  /** @type {Array<object>} */
  const results = []
  let totalAreaM2 = 0
  let totalWindowAreaM2 = 0

  for (let index = 0; index < facades.length; index += 1) {
    const invalid = validateFacade(facades[index], index)
    if (invalid !== null) return { ok: false, reason: invalid }
    const facade = facades[index]
    const orientation = facade.orientation
    const direction = FACADE_DIRECTIONS[orientation]
    const from = facade.from
    const to = facade.to

    let areaM2
    let source
    let matchedTriangles = 0
    if (facade.area !== undefined) {
      areaM2 = facade.area
      source = 'manual'
      if (areaM2 === 0) {
        warnings.push(
          t('archmass.manual-area-for-facade-0-1-2-mm-is-0-m-window', { 0: orientation, 1: from, 2: to }),
        )
      }
    } else {
      let areaMm2 = 0
      for (let triangle = 0; triangle < triangleCount; triangle += 1) {
        const normal = unitNormal(positions, indices, triangle)
        if (normal === null) continue
        const dot =
          normal[0] * direction[0] + normal[1] * direction[1] + normal[2] * direction[2]
        if (!(dot > FACADE_NORMAL_COS_THRESHOLD)) continue
        const clipped = triangleAreaInBand(positions, indices, triangle, from, to)
        if (clipped > 0) {
          areaMm2 += clipped
          matchedTriangles += 1
        }
      }
      areaM2 = areaMm2 / MM2_PER_M2
      source = 'mesh'
      if (matchedTriangles === 0) {
        warnings.push(
          t('archmass.no-matching-triangles-for-facade-0-1-2-mm', { 0: orientation, 1: from, 2: to }) +
            t('archmass.normal-within-45-of-the-orientation-area-is'),
        )
      }
    }

    const windowAreaM2 = areaM2 * facade.wwr
    totalAreaM2 += areaM2
    totalWindowAreaM2 += windowAreaM2
    results.push({
      orientation,
      from,
      to,
      areaM2,
      wwr: facade.wwr,
      windowAreaM2,
      source,
      matchedTriangles,
    })
  }

  return {
    ok: true,
    facades: results,
    totalAreaM2,
    totalWindowAreaM2,
    warnings,
    criterion:
      t('archmass.sum-of-triangle-areas-whose-normal-is-within-45-2') +
      t('archmass.from-to-mm-closed-interval-sloped-surfaces-are'),
    units: { height: 'mm', area: 'm2' },
  }
}
