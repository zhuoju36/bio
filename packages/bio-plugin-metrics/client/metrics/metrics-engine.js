/**
 * 指标汇总与场地约束比对（ADR-0067 M0 §2.3）。
 *
 * 输入是"建筑单体列表 + 可选场地净面积/规划限值"，输出是一张带**口径标注**的
 * 经济技术指标表。整个函数是纯计算：不读文档、不 import `bio-plugin-site`，
 * 场地净面积由调用方从 `SiteContext.siteBoundary.netArea`（mm²）只读传入。
 *
 * ## 口径与字段
 *
 * ```text
 * totals.grossArea   = Σ 各建筑总建面（m²）        ← 全部层面积
 * totals.countedArea = Σ 各建筑计容建面（m²）      ← 计容系数折算后
 * totals.baseArea    = 全部建筑 footprint 的**并集**（m²）
 * FAR                = countedArea / netArea(m²)
 * 建筑密度            = baseArea / netArea(m²)
 * maxHeight          = max(各建筑 height)（mm，另给 maxHeightM）
 * ```
 *
 * - `footprint` 并集走 `footprint-union.js`：正交轮廓精确、非正交轮廓网格采样，
 *   结果在 `methods.footprintUnion` / `methods.exact` 里如实标注；
 * - 无 `site` 或 `site.netArea`：`far`/`density` 为 `null`、`status: 'unbound'`，
 *   **不编造默认用地面积**；
 * - 规划限值缺失时对应 `*OverLimit` 为 `null`（不适用），不是 `false`；
 * - 面积超限/高度超限各写一条可读 `warnings`；容积率与密度用比值比较，
 *   与限值**相等不算超**。
 *
 * ## 不静默丢弃
 *
 * 任一建筑非法（缺 `height`、`footprint` 退化、某层缺 `area`）→ 整单
 * `{ ok:false, reason }`，reason 里带建筑 id；不会跳过坏建筑继续汇总。
 * 某建筑有逐层面积却没有 footprint 是**允许**的：基底面积记 `null`、密度
 * 不可用并给 warning——不拿首层面积或 0 补猜。
 */

import { t } from '../i18n.js'
import { unionFootprints } from './footprint-union.js'
import {
  DEFAULT_REFERENCE_FLOOR_HEIGHT,
  MM2_PER_M2,
  computeBuildingAreas,
} from './floor-area.js'
import { formatFar, formatHeight, formatPercent } from './format.js'

/** 输入长度单位（mm），结果口径字段。 */
export const LENGTH_UNIT = 'mm'

/** 输出面积单位（m²），结果口径字段。 */
export const AREA_UNIT = 'm2'

/** 用地状态：已绑定且全部达标。 */
export const SITE_STATUS_OK = 'ok'

/** 用地状态：已绑定但至少一项超限。 */
export const SITE_STATUS_OVER = 'over'

/** 用地状态：没有净用地面积（未绑定红线），FAR/密度不可用。 */
export const SITE_STATUS_UNBOUND = 'unbound'

/**
 * 汇总指标。
 *
 * @param {{
 *   buildings: readonly object[],
 *   site?: { netArea?: number, constraints?: { maxFar?: number, maxDensity?: number, maxHeight?: number } },
 *   referenceFloorHeight?: number,
 * }} input
 * @returns
 *   | { ok: true, buildings: object[], totals: object, byUseType: object[],
 *       site: object, methods: object, warnings: string[], ... }
 *   | { ok: false, reason: string }
 */
export function computeMetrics(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, reason: t('metrics.computemetrics-input-must-be-an-object') }
  }
  if (!Array.isArray(input.buildings)) {
    return { ok: false, reason: t('metrics.buildings-must-be-an-array') }
  }
  const referenceFloorHeight =
    input.referenceFloorHeight === undefined
      ? DEFAULT_REFERENCE_FLOOR_HEIGHT
      : input.referenceFloorHeight
  if (!Number.isFinite(referenceFloorHeight) || referenceFloorHeight <= 0) {
    return {
      ok: false,
      reason: t('metrics.referencefloorheight-must-be-a-finite-positive', { 0: String(referenceFloorHeight) }),
    }
  }

  const siteInfo = normalizeSiteInput(input.site)
  if (siteInfo.ok !== true) return { ok: false, reason: siteInfo.reason }

  /* ── 逐建筑核算（坏建筑整单失败） ─────────────────────────────── */
  const buildings = []
  const footprints = []
  let footprintMissing = false
  for (let index = 0; index < input.buildings.length; index += 1) {
    const raw = input.buildings[index]
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, reason: t('metrics.building-0-not-an-object', { 0: index + 1 }) }
    }
    const hasId = typeof raw.id === 'string' && raw.id !== ''
    const label = hasId ? t('metrics.building-0', { 0: raw.id }) : t('metrics.building-0-no-id', { 0: index + 1 })
    const computed = computeBuildingAreas(raw, { referenceFloorHeight, label })
    if (computed.ok !== true) return { ok: false, reason: computed.reason }
    buildings.push(computed.building)
    if (Array.isArray(raw.footprint)) {
      footprints.push({ id: hasId ? raw.id : `#${index + 1}`, polygon: raw.footprint })
    } else {
      footprintMissing = true
    }
  }

  /* ── 基底投影并集（跨建筑也去重） ─────────────────────────────── */
  const union = unionFootprints(footprints)
  if (union.ok !== true) return { ok: false, reason: union.reason }
  const baseArea = union.area / MM2_PER_M2
  const baseAreaComplete = !footprintMissing

  /* ── 汇总 ─────────────────────────────────────────────────────── */
  let grossArea = 0
  let countedArea = 0
  let maxHeight = null
  const groups = new Map()
  for (const building of buildings) {
    grossArea += building.grossArea
    countedArea += building.countedArea
    if (maxHeight === null || building.height > maxHeight) maxHeight = building.height
    let group = groups.get(building.useType)
    if (group === undefined) {
      group = { useType: building.useType, grossArea: 0, countedArea: 0 }
      groups.set(building.useType, group)
    }
    group.grossArea += building.grossArea
    group.countedArea += building.countedArea
  }
  const byUseType = [...groups.values()].map((group) => ({
    useType: group.useType,
    grossArea: group.grossArea,
    countedArea: group.countedArea,
    share: countedArea > 0 ? group.countedArea / countedArea : null,
  }))

  const totals = {
    grossArea,
    countedArea,
    baseArea,
    baseAreaComplete,
    buildingCount: buildings.length,
    maxHeight,
    maxHeightM: maxHeight === null ? null : maxHeight / 1000,
  }

  /* ── 场地约束 ─────────────────────────────────────────────────── */
  const netAreaM2 = siteInfo.netAreaMm2 === null ? null : siteInfo.netAreaMm2 / MM2_PER_M2
  const far = netAreaM2 === null ? null : countedArea / netAreaM2
  // 有建筑缺 footprint 时基底并集不完整：密度必须不可用，不能拿部分面积去除。
  const density = netAreaM2 === null || !baseAreaComplete ? null : baseArea / netAreaM2
  const constraints = siteInfo.constraints

  const farOverLimit =
    constraints.maxFar === undefined || far === null ? null : far > constraints.maxFar
  const densityOverLimit =
    constraints.maxDensity === undefined || density === null
      ? null
      : density > constraints.maxDensity
  const heightOverLimit =
    constraints.maxHeight === undefined || maxHeight === null
      ? null
      : maxHeight > constraints.maxHeight

  let status = SITE_STATUS_OK
  if (netAreaM2 === null) {
    status = SITE_STATUS_UNBOUND
  } else if (
    farOverLimit === true ||
    densityOverLimit === true ||
    heightOverLimit === true
  ) {
    status = SITE_STATUS_OVER
  }

  /* ── warnings（可读、去重前） ─────────────────────────────────── */
  const warnings = []
  const estimatedBuildings = buildings.filter((building) => building.estimated)
  if (estimatedBuildings.length > 0) {
    const names = estimatedBuildings
      .map((building) => (building.id === null ? t('metrics.unnamed') : `"${building.id}"`))
      .join('、')
    warnings.push(
      t('metrics.0-has-unsliced-storeys-area-uses-height-1-mm', { 0: names, 1: referenceFloorHeight }) +
        t('metrics.as-an-estimate-method-estimated-estimates-are'),
    )
  }
  if (footprintMissing) {
    warnings.push(
      t('metrics.some-buildings-have-no-footprint-base-area') +
        t('metrics.no-guessing-with-0-or-first-floor-area'),
    )
  }
  if (union.exact !== true) {
    warnings.push(
      t('metrics.the-footprint-union-contains-non-orthogonal', { 0: union.resolution, 1: union.resolution }) +
        t('metrics.method-grid-sampling-this-is-an-estimate-not-an'),
    )
  }
  if (farOverLimit === true) {
    warnings.push(
      t('metrics.far-0-exceeds-the-planned-limit-1', { 0: formatFar(far), 1: formatFar(constraints.maxFar) }),
    )
  }
  if (densityOverLimit === true) {
    warnings.push(
      t('metrics.building-density-0-exceeds-the-planned-limit-1', { 0: formatPercent(density), 1: formatPercent(
        constraints.maxDensity,
      ) }),
    )
  }
  if (heightOverLimit === true) {
    warnings.push(
      t('metrics.tallest-building-height-0-exceeds-the-planned', { 0: formatHeight(maxHeight / 1000), 1: formatHeight(
        constraints.maxHeight / 1000,
      ) }),
    )
  }

  const methods = {
    footprintUnion: union.method,
    hasEstimated: estimatedBuildings.length > 0,
    exact:
      union.exact === true && estimatedBuildings.length === 0 && baseAreaComplete,
  }

  return {
    ok: true,
    buildings,
    totals,
    byUseType,
    site: {
      netArea: netAreaM2,
      netAreaMm2: siteInfo.netAreaMm2,
      constraints,
      far,
      density,
      farOverLimit,
      densityOverLimit,
      heightOverLimit,
      status,
    },
    methods,
    warnings,
    referenceFloorHeight,
    lengthUnit: LENGTH_UNIT,
    areaUnit: AREA_UNIT,
  }
}

/** 校验场地输入；只接受有限正数，不钳制、不补默认值。 */
function normalizeSiteInput(site) {
  if (site === undefined || site === null) {
    return { ok: true, netAreaMm2: null, constraints: {} }
  }
  if (typeof site !== 'object' || Array.isArray(site)) {
    return { ok: false, reason: t('metrics.site-must-be-an-object') }
  }

  let netAreaMm2 = null
  if (site.netArea !== undefined && site.netArea !== null) {
    if (!Number.isFinite(site.netArea) || site.netArea <= 0) {
      return { ok: false, reason: t('metrics.site-netarea-must-be-a-finite-positive-number', { 0: String(site.netArea) }) }
    }
    netAreaMm2 = site.netArea
  }

  const constraints = {}
  const rawConstraints = site.constraints
  if (rawConstraints !== undefined && rawConstraints !== null) {
    if (typeof rawConstraints !== 'object' || Array.isArray(rawConstraints)) {
      return { ok: false, reason: t('metrics.site-constraints-must-be-an-object') }
    }
    for (const key of ['maxFar', 'maxDensity', 'maxHeight']) {
      const value = rawConstraints[key]
      if (value === undefined || value === null) continue
      if (!Number.isFinite(value) || value <= 0) {
        return {
          ok: false,
          reason: t('metrics.site-constraints-0-must-be-a-finite-positive', { 0: key, 1: String(value) }),
        }
      }
      constraints[key] = value
    }
  }

  return { ok: true, netAreaMm2, constraints }
}
