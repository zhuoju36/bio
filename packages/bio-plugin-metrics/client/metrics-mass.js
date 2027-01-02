/**
 * 指标插件的 **arch-mass 联动层**（ADR-0066 M2 + ADR-0067 M1/M2 联调）。
 *
 * ## 只读契约，不跨插件 import
 *
 * 体块插件（`bio-plugin-arch-mass`）把文档语义与逐层面积发布成只读服务
 * `arch-mass.context.v1`：
 *
 * ```js
 * const service = api.services.get('arch-mass.context.v1')
 * service.get()          // {levels, buildings, grids} | null
 * service.getFloorAreas()// [{bodyId, levels:[{levelId, areaM2, ok}]}] | null
 * ```
 *
 * 本题**只读这两个方法**，不 import 体块插件的任何内部模块（两个插件可以分别
 * 装卸、分别发版）。逐层面积由体块插件用 M0 切片算好并**同步缓存**；指标插件
 * 只消费结果，因此不会出现"两套切片算法各自一套口径"。
 *
 * ## 输入替换口径（精确 vs 估算，绝不混同）
 *
 * | 情形 | 指标输入 | 引擎口径 |
 * |---|---|---|
 * | 有服务 + 该 body `enableLevels !== false` + 有正面积层 | 用逐层面积 `floors` 替换估算 | `method:'sliced'`、`estimated:false` |
 * | 有服务但 `getFloorAreas()` 返回 `null` / 没有该 body 缓存 / 切片全为空 | **回退** AABB 估算 | `method:'estimated'`、`exact:false` |
 * | 该 body `enableLevels:false` | **回退** AABB 估算（尊重用户选择） | 同上 |
 * | 没有 arch-mass 服务 | **回退** AABB 估算（M1 原有行为） | 同上 |
 *
 * 回退时**一定**写一条可读 `warnings`（原因 + `exact:false`），面板/报表/工具
 * 都会原样展示；不存在"用估算值假装精确"的路径。
 *
 * 每层 `counted` / `grossFactor` 来自体块插件的单体语义（缺省 `counted:true`、
 * `grossFactor:1`）；`useType` / `name` 也沿用体块语义（不再一律「未分类」）。
 *
 * 纯函数、零 DOM、零 three、零 fetch：Node 单测与浏览器跑同一份实现。
 */

import { t } from './i18n.js'
/** 体块上下文只读服务 id（与 `bio-plugin-arch-mass` 的 `DOC_CONTEXT_SERVICE_ID` 一致）。 */
export const METRICS_MASS_SERVICE_ID = 'arch-mass.context.v1'

/** 面积来源标签：逐层切片（arch-mass 精确值）。 */
export const FLOOR_AREA_SOURCE_ARCH_MASS = 'arch-mass'

/** 面积来源标签：AABB + 层数估算（M1 原有降级口径）。 */
export const FLOOR_AREA_SOURCE_AABB = 'aabb-bbox'

/** 1 m² = 1e6 mm²。 */
const MM2_PER_M2 = 1e6

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 从宿主服务注册表读 `arch-mass.context.v1`。
 *
 * @param {object | null} services `api.services`
 * @returns {{available:true, service:object} | {available:false, reason:string}}
 */
export function readMassService(services) {
  if (services === null || typeof services !== 'object' || typeof services.get !== 'function') {
    return {
      available: false,
      reason: t('metrics.the-host-has-no-api-services-get-arch-mass'),
    }
  }
  let service
  try {
    service = services.get(METRICS_MASS_SERVICE_ID)
  } catch (error) {
    return {
      available: false,
      reason: t('metrics.failed-to-read-0-1-areas-use-an-aabb-estimate', { 0: METRICS_MASS_SERVICE_ID, 1: error instanceof Error ? error.message : String(error) }),
    }
  }
  if (service === null || service === undefined || typeof service !== 'object') {
    return {
      available: false,
      reason:
        t('metrics.no-0-service-the-massing-plugin-is-not', { 0: METRICS_MASS_SERVICE_ID }) +
        t('metrics.areas-use-an-aabb-estimate-exact-false'),
    }
  }
  return { available: true, service }
}

/**
 * 读服务的两个只读方法：文档语义 + 逐层面积缓存。
 *
 * @param {ReturnType<typeof readMassService>} serviceInfo
 * @returns {{
 *   context: object | null,
 *   contextAvailable: boolean,
 *   floorAreas: object[] | null,
 *   floorAreasReason: string | null,
 *   reason: string | null,
 * }}
 */
export function readMassInputs(serviceInfo) {
  if (serviceInfo?.available !== true) {
    const reason = serviceInfo?.reason ?? t('metrics.arch-mass-context-v1-is-unavailable-areas-use')
    return {
      context: null,
      contextAvailable: false,
      floorAreas: null,
      floorAreasReason: reason,
      reason,
    }
  }
  const service = serviceInfo.service
  let context = null
  if (typeof service.get === 'function') {
    try {
      context = service.get()
    } catch {
      context = null
    }
  } else if (isRecord(service)) {
    // 兼容只发布快照的宿主（没有 get() 方法）：服务对象本身就是上下文。
    context = service
  }
  const normalizedContext = isRecord(context) ? context : null

  if (typeof service.getFloorAreas !== 'function') {
    return {
      context: normalizedContext,
      contextAvailable: normalizedContext !== null,
      floorAreas: null,
      floorAreasReason:
        t('metrics.arch-mass-context-v1-has-no-getfloorareas-old') +
        t('metrics.falling-back-to-an-aabb-estimate-exact-false'),
      reason: null,
    }
  }
  let floorAreas = null
  let floorAreasReason = null
  try {
    floorAreas = service.getFloorAreas()
  } catch (error) {
    floorAreasReason =
      t('metrics.arch-mass-context-v1-getfloorareas-threw-0', { 0: error instanceof Error ? error.message : String(error) })
  }
  if (!Array.isArray(floorAreas) && floorAreasReason === null) {
    floorAreasReason =
      t('metrics.arch-mass-context-v1-getfloorareas-returned') +
      t('metrics.overlay-not-computed-no-scene-mesh-no-level')
  }
  return {
    context: normalizedContext,
    contextAvailable: normalizedContext !== null,
    floorAreas: Array.isArray(floorAreas) ? floorAreas : null,
    floorAreasReason,
    reason: null,
  }
}

/** 从逐层面积缓存里取某 body 的层列表。 */
function levelsOfBody(floorAreas, bodyId) {
  if (!Array.isArray(floorAreas)) return null
  for (const entry of floorAreas) {
    if (isRecord(entry) && entry.bodyId === bodyId && Array.isArray(entry.levels)) {
      return entry.levels
    }
  }
  return null
}

/**
 * 把 arch-mass 的逐层面积 / 单体语义接到指标输入上。
 *
 * 返回新的 `buildings` 数组（不修改入参）与可读 warnings；`source` 只在**至少
 * 一个体块真的用了逐层切片**时才是 `'arch-mass'`，否则是 `'aabb-bbox'`。
 *
 * @param {readonly object[]} buildings `buildingsFromSceneMesh()` 的建筑输入（AABB 基底）
 * @param {ReturnType<typeof readMassInputs>} mass
 * @returns {{
 *   buildings: object[],
 *   warnings: string[],
 *   source: 'arch-mass' | 'aabb-bbox',
 *   slicedBodyIds: string[],
 *   estimatedBodyIds: string[],
 *   floorAreaReason: string | null,
 * }}
 */
export function applyMassContext(buildings, mass) {
  const list = Array.isArray(buildings) ? buildings.map((building) => ({ ...building })) : []
  /** @type {string[]} */
  const warnings = []
  if (mass === null || typeof mass !== 'object' || !isRecord(mass.context)) {
    return {
      buildings: list,
      warnings,
      source: FLOOR_AREA_SOURCE_AABB,
      slicedBodyIds: [],
      estimatedBodyIds: list.map((building) => building.id),
      floorAreaReason: mass?.floorAreasReason ?? mass?.reason ?? null,
    }
  }

  const specs = isRecord(mass.context.buildings) ? mass.context.buildings : {}
  const slicedBodyIds = []
  const estimatedBodyIds = []
  const unannotated = []

  for (const building of list) {
    const bodyId = typeof building.id === 'string' ? building.id : ''
    const spec = bodyId === '' ? undefined : specs[bodyId]
    if (!isRecord(spec)) {
      unannotated.push(bodyId)
      estimatedBodyIds.push(bodyId)
      continue
    }
    if (typeof spec.name === 'string' && spec.name.trim() !== '') building.name = spec.name
    if (typeof spec.useType === 'string' && spec.useType.trim() !== '') {
      building.useType = spec.useType
    }
    if (spec.enableLevels === false) {
      estimatedBodyIds.push(bodyId)
      warnings.push(
        t('metrics.body-0-is-marked-as-not-participating-in-storey', { 0: bodyId }) +
          t('metrics.falling-back-to-an-aabb-estimate-exact-false'),
      )
      continue
    }
    const levels = levelsOfBody(mass.floorAreas, bodyId)
    if (levels === null) {
      estimatedBodyIds.push(bodyId)
      warnings.push(
        t('metrics.body-0-has-no-storey-area-cache-yet-overlay-not', { 0: bodyId }) +
          t('metrics.falling-back-to-an-aabb-estimate-exact-false'),
      )
      continue
    }
    const positive = levels.filter(
      (level) => isRecord(level) && level.ok !== false && isFiniteNumber(level.areaM2) && level.areaM2 > 0,
    )
    if (positive.length === 0) {
      estimatedBodyIds.push(bodyId)
      warnings.push(
        t('metrics.storey-slicing-for-body-0-produced-no-positive', { 0: bodyId }) +
          t('metrics.falling-back-to-an-aabb-estimate-exact-false'),
      )
      continue
    }
    const counted = spec.counted !== false
    const grossFactor = isFiniteNumber(spec.grossFactor) && spec.grossFactor > 0 ? spec.grossFactor : 1
    building.floors = positive.map((level) => {
      /** @type {{area:number, counted:boolean, grossFactor?:number}} */
      const floor = { area: level.areaM2 * MM2_PER_M2, counted }
      if (grossFactor !== 1) floor.grossFactor = grossFactor
      return floor
    })
    slicedBodyIds.push(bodyId)
    const skipped = levels.length - positive.length
    if (skipped > 0) {
      warnings.push(
        t('metrics.body-0-has-1-storeys-with-zero-area-failed', { 0: bodyId, 1: skipped }),
      )
    }
  }

  if (unannotated.length > 0) {
    warnings.push(
      t('metrics.0-scene-bodies-are-not-annotated-in-the-massing', { 0: unannotated.length }) +
        t('metrics.these-use-an-aabb-estimate-exact-false-the-rest'),
    )
  }

  return {
    buildings: list,
    warnings,
    source: slicedBodyIds.length > 0 ? FLOOR_AREA_SOURCE_ARCH_MASS : FLOOR_AREA_SOURCE_AABB,
    slicedBodyIds,
    estimatedBodyIds,
    floorAreaReason: mass.floorAreasReason ?? null,
  }
}
