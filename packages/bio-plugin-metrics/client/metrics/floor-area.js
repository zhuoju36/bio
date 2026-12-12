/**
 * 分层面积与计容核算（ADR-0067 M0 §2）。
 *
 * 一个建筑单体有两种可用的输入口径，结果里**显式区分**，不混同：
 *
 * | 输入 | `method` | `estimated` | 面积来源 |
 * |---|---|---|---|
 * | 有 `floors`（逐层切片面积） | `sliced` | `false` | 每层 `area`（mm²） |
 * | 只有 `height` + `footprint` | `estimated` | `true` | `基底面积 × round(height / 参考层高)` |
 *
 * ## 单位口径
 *
 * 输入长度 **mm**、面积 **mm²**；输出面积 **m²**（`mm² / 1e6`），结果里带
 * `lengthUnit: 'mm'`。高度在输出里同时给 mm（`height`）与 m（`heightM`），
 * 计算过程不做"米/毫米混算"。
 *
 * ## 计容口径（写死在测试里）
 *
 * ```text
 * grossArea   = Σ 全部层的 area                       ← 总建筑面积
 * countedArea = Σ (area × grossFactor)  仅 counted≠false ← 计容建筑面积
 * ```
 *
 * - `grossFactor` 缺省 **1.0**；`counted: false`（架空层 / 避难层）的面积**计入
 *   总建面但不计容**——这正是两个字段必须分开的原因；
 * - `counted` 缺省 `true`；`grossFactor` 与 `counted` 同时给出时，`counted:false`
 *   优先（面积不进计容，`grossFactor` 不再参与）。
 *
 * ## 拒绝而不是猜
 *
 * - `height` 不是有限正数 → 拒绝（无法判断这几层算不算数）；
 * - `footprint` 存在但退化（< 3 点、非有限坐标、面积 0）→ 拒绝；
 * - `floors` 存在但某一层缺 `area` → 拒绝。**不**拿基底面积冒充切片面积：
 *   精确口径与估算口径混在一起，报表就没法解释；
 * - `floors` 与 `footprint` 都没有 → 拒绝（连层数或基底都无从谈起）。
 */

import { polygonArea2d } from './footprint-union.js'

/** 缺省参考层高（mm）：ADR-0067 §2 "高度 / 默认参考层高"。 */
export const DEFAULT_REFERENCE_FLOOR_HEIGHT = 3000

/** 1 m² = 1e6 mm²。 */
export const MM2_PER_M2 = 1e6

/** 没有填写 `useType` 时的分组名（只是展示口径，不是编造的业态）。 */
export const UNSPECIFIED_USE_TYPE = '未分类'

/**
 * 计算单个建筑的分层面积与计容面积。
 *
 * @param {object} building 见模块头注释；`height`（mm）必填
 * @param {{ referenceFloorHeight?: number, label?: string }} [options]
 *   `referenceFloorHeight` 默认 3000 mm；`label` 只用于错误文案（引擎传入
 *   `建筑 "id"`，直接调用时可以省略）
 * @returns
 *   | { ok: true, building: object, lengthUnit: 'mm' }
 *   | { ok: false, reason: string }
 */
export function computeBuildingAreas(building, options = {}) {
  if (building === null || typeof building !== 'object' || Array.isArray(building)) {
    return { ok: false, reason: '建筑必须是对象' }
  }
  const settings = options !== null && typeof options === 'object' ? options : {}
  const id = typeof building.id === 'string' && building.id !== '' ? building.id : null
  const label =
    typeof settings.label === 'string' && settings.label !== ''
      ? settings.label
      : id === null
        ? '建筑（无 id）'
        : `建筑 "${id}"`

  const height = building.height
  if (!Number.isFinite(height) || height <= 0) {
    return {
      ok: false,
      reason: `${label}：height 必须是有限正数（mm），实际 ${String(height)}`,
    }
  }

  const referenceFloorHeight =
    settings.referenceFloorHeight === undefined
      ? DEFAULT_REFERENCE_FLOOR_HEIGHT
      : settings.referenceFloorHeight
  if (!Number.isFinite(referenceFloorHeight) || referenceFloorHeight <= 0) {
    return {
      ok: false,
      reason: `${label}：referenceFloorHeight 必须是有限正数（mm），实际 ${String(
        referenceFloorHeight,
      )}`,
    }
  }

  const footprint = building.footprint
  let footprintAreaMm2 = null
  if (footprint !== undefined && footprint !== null) {
    const validated = validateFootprint(footprint, label)
    if (validated.ok !== true) return validated
    footprintAreaMm2 = validated.area
  }

  const rawFloors = building.floors
  if (rawFloors !== undefined && rawFloors !== null && !Array.isArray(rawFloors)) {
    return { ok: false, reason: `${label}：floors 必须是数组` }
  }
  const floors = Array.isArray(rawFloors) ? rawFloors : []

  let grossArea = 0
  let countedArea = 0
  let floorCount = 0
  let estimated = false
  let method = 'sliced'
  let warning = null

  if (floors.length > 0) {
    for (let index = 0; index < floors.length; index += 1) {
      const floor = floors[index]
      const floorLabel = `${label} 第 ${index + 1} 层`
      if (floor === null || typeof floor !== 'object' || Array.isArray(floor)) {
        return { ok: false, reason: `${floorLabel}：不是对象` }
      }
      const areaMm2 = floor.area
      if (!Number.isFinite(areaMm2) || areaMm2 <= 0) {
        return {
          ok: false,
          reason: `${floorLabel}：area 必须是有限正数（mm²），实际 ${String(
            areaMm2,
          )}——缺逐层面积时请整体改用 height + footprint 的估算口径，不拿基底面积冒充切片面积`,
        }
      }
      const grossFactor = floor.grossFactor === undefined ? 1 : floor.grossFactor
      if (!Number.isFinite(grossFactor) || grossFactor < 0) {
        return {
          ok: false,
          reason: `${floorLabel}：grossFactor 必须是有限非负数，实际 ${String(grossFactor)}`,
        }
      }
      const counted = floor.counted === undefined ? true : floor.counted
      if (typeof counted !== 'boolean') {
        return { ok: false, reason: `${floorLabel}：counted 必须是布尔值` }
      }
      grossArea += areaMm2 / MM2_PER_M2
      if (counted) countedArea += (areaMm2 * grossFactor) / MM2_PER_M2
    }
    floorCount = floors.length
  } else {
    if (footprintAreaMm2 === null) {
      return {
        ok: false,
        reason: `${label}：既没有 floors（逐层面积）也没有 footprint（基底轮廓），无法计算（不猜）`,
      }
    }
    floorCount = Math.max(1, Math.round(height / referenceFloorHeight))
    const baseAreaM2 = footprintAreaMm2 / MM2_PER_M2
    grossArea = baseAreaM2 * floorCount
    countedArea = grossArea
    estimated = true
    method = 'estimated'
    warning =
      `${label}：未切分楼层，按 height / 参考层高（${referenceFloorHeight} mm）四舍五入为 ` +
      `${floorCount} 层、每层面积 = 基底 ${formatNumber(baseAreaM2)} m² 估算；` +
      '这是估算值，不是精确切片值。'
  }

  const useType =
    typeof building.useType === 'string' && building.useType.trim() !== ''
      ? building.useType
      : UNSPECIFIED_USE_TYPE

  const result = {
    id,
    name: typeof building.name === 'string' && building.name !== '' ? building.name : null,
    useType,
    height,
    heightM: height / 1000,
    floorCount,
    grossArea,
    countedArea,
    baseArea: footprintAreaMm2 === null ? null : footprintAreaMm2 / MM2_PER_M2,
    estimated,
    method,
    lengthUnit: 'mm',
  }
  if (warning !== null) result.warning = warning
  return { ok: true, building: result, lengthUnit: 'mm' }
}

/** 校验基底轮廓并返回面积（mm²）；退化输入给出带建筑 label 的 reason。 */
function validateFootprint(footprint, label) {
  if (!Array.isArray(footprint)) {
    return { ok: false, reason: `${label}：footprint 必须是 [x, y][] 数组` }
  }
  if (footprint.length < 3) {
    return {
      ok: false,
      reason: `${label}：footprint 只有 ${footprint.length} 个点，至少需要 3 个`,
    }
  }
  for (let index = 0; index < footprint.length; index += 1) {
    const point = footprint[index]
    if (!Array.isArray(point) || point.length < 2) {
      return { ok: false, reason: `${label}：footprint[${index}] 不是 [x, y]` }
    }
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
      return { ok: false, reason: `${label}：footprint[${index}] 含非有限坐标` }
    }
  }
  const area = polygonArea2d(footprint)
  if (!(area > 0)) {
    return { ok: false, reason: `${label}：footprint 面积为 0（轮廓退化）` }
  }
  return { ok: true, area }
}

/** 只用于提示文案的数字（最多 1 位小数，去掉多余的 .0）。 */
function formatNumber(value) {
  const fixed = value.toFixed(1)
  return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed
}
