/**
 * 与 `bio-plugin-site` 的**只读联动**（ADR-0065 M2 / ADR-0064 回归）。
 *
 * 跨插件红线（ADR-0015）：日照插件**不 import** 场地插件的实现，只在运行时
 * 通过宿主 facade 的 `api.services` 读取字符串 id `site.context.v1` 发布的服务
 * 对象（`{get(), subscribe()}`）。本文件因此按场地侧**已冻结的契约**实现了
 * 一份等价的最小逻辑（地形归一化读取 + 双线性高程），不复制场地插件的校验器。
 *
 * ## 联动口径
 *
 * 1. **默认值，不是强制值**：有场地上下文时，把经纬度与真北偏角作为日照状态
 *    的**默认值**（`locationSource` / `trueNorthSource` = `'site'`）；用户一旦在
 *    日照面板/工具里改过对应字段，来源变 `'local'`，之后场地再变也不再覆盖
 *    用户的选择。
 * 2. **高程基准**：`terrain.elevation`（或 `heightmap` 在采样点 `[x, y]` 处的
 *    双线性高程）加到**采样点 Z** 上（`Z += h`）。场景网格（遮挡体）本身不动：
 *    体块顶点 Z 通常是相对 0 的模型坐标，场地基准只改变"采样点站在多高"。
 * 3. **周边遮挡体标记不影响遮挡集合**：`contextOccluders` 只用于结果摘要里
 *    的计数；射线仍然对**全部** `sceneMesh()` 网格求交（保守，不漏遮挡）。
 * 4. **没有 site 服务时行为完全不变**：`getContext()` 返回 `null`，不移动任何
 *    采样点、不改任何状态字段；回归测试钉住"与基线逐值一致"。
 *
 * ## 为什么还要 `api.services.subscribe`
 *
 * arch-scheme 的装配顺序是"日照 addon 先、场地 addon 后"（见
 * `examples/bio-demo-web/src/profiles.ts`），日照 `apply()` 时场地服务可能还没
 * 发布。`services.subscribe(id, …)` 在服务发布/撤销时通知，本模块据此延迟
 * attach，而不是假设服务已存在。
 */

import { getLocale, t } from './i18n.js'
import { findCityPresetByLocation } from './viewer-state.js'

/** 场地上下文服务 id（与 `bio-plugin-site` 的 `SITE_CONTEXT_SERVICE_ID` 一致）。 */
export const SITE_CONTEXT_SERVICE_ID = 'site.context.v1'

/** 地形形态（与场地契约一致）。 */
export const SITE_TERRAIN_KINDS = Object.freeze(['elevation', 'heightmap'])

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 地形在 `[x, y]` 处的基准高程（mm）；没有/非法地形返回 `null`。
 *
 * `heightmap` 用**双线性**插值，越界按最近边界节点取值（不外推）。算法与
 * `bio-plugin-site/client/site-context.js` 的 `terrainElevationAt` 一致；两边
 * 各有一份实现是刻意的（跨插件不 import），两侧测试都钉住同一组数值。
 *
 * @param {unknown} terrain
 * @param {number} x @param {number} y
 * @returns {number | null}
 */
export function terrainElevationAt(terrain, x, y) {
  if (!isRecord(terrain) || !isFiniteNumber(x) || !isFiniteNumber(y)) return null
  if (terrain.kind === 'elevation') {
    return isFiniteNumber(terrain.elevation) ? terrain.elevation : null
  }
  if (terrain.kind !== 'heightmap') return null
  const { origin, spacing, rows, cols, heights } = terrain
  if (
    !Array.isArray(origin) ||
    !isFiniteNumber(origin[0]) ||
    !isFiniteNumber(origin[1]) ||
    !isFiniteNumber(spacing) ||
    !(spacing > 0) ||
    !Number.isInteger(rows) ||
    !Number.isInteger(cols) ||
    rows < 2 ||
    cols < 2 ||
    !Array.isArray(heights) ||
    heights.length !== rows * cols
  ) {
    return null
  }
  const u = Math.min(cols - 1, Math.max(0, (x - origin[0]) / spacing))
  const v = Math.min(rows - 1, Math.max(0, (y - origin[1]) / spacing))
  const column0 = Math.min(cols - 2, Math.floor(u))
  const row0 = Math.min(rows - 2, Math.floor(v))
  const column1 = column0 + 1
  const row1 = row0 + 1
  const fractionX = u - column0
  const fractionY = v - row0
  const h00 = heights[row0 * cols + column0]
  const h10 = heights[row0 * cols + column1]
  const h01 = heights[row1 * cols + column0]
  const h11 = heights[row1 * cols + column1]
  if (
    !isFiniteNumber(h00) ||
    !isFiniteNumber(h10) ||
    !isFiniteNumber(h01) ||
    !isFiniteNumber(h11)
  ) {
    return null
  }
  const bottom = h00 * (1 - fractionX) + h10 * fractionX
  const top = h01 * (1 - fractionX) + h11 * fractionX
  return bottom * (1 - fractionY) + top * fractionY
}

/**
 * 地形文字缓存：面板在拖动时刻滑块时会频繁重读同一份 terrain 对象，而高程
 * 网格可能有几十万个节点；按对象身份缓存，避免每次刷新都遍历一遍。
 */
const terrainTextCache = new WeakMap()

/**
 * 地形 → 一行可读文字（面板读数 / 结果摘要 / 报告共用）。
 *
 * @param {unknown} terrain
 * @returns {string}
 */
export function describeTerrainText(terrain) {
  if (!isRecord(terrain)) return t('sunlight.terrain.unset')
  const locale = getLocale()
  const cached = terrainTextCache.get(terrain)
  if (cached !== undefined && cached.locale === locale) return cached.text
  const text = describeTerrainTextUncached(terrain)
  terrainTextCache.set(terrain, { locale, text })
  return text
}

/** @param {Record<string, unknown>} terrain */
function describeTerrainTextUncached(terrain) {
  if (terrain.kind === 'elevation') {
    return isFiniteNumber(terrain.elevation)
      ? t('sunlight.terrain.base', {
          elevation: terrain.elevation.toFixed(1),
          metres: (terrain.elevation / 1000).toFixed(2),
        })
      : t('sunlight.terrain.base-invalid')
  }
  if (terrain.kind === 'heightmap') {
    // 不展开高程数组（可能几十万节点）：逐个累加 min/max。
    let min = Infinity
    let max = -Infinity
    let count = 0
    if (Array.isArray(terrain.heights)) {
      for (const height of terrain.heights) {
        if (!isFiniteNumber(height)) continue
        count += 1
        if (height < min) min = height
        if (height > max) max = height
      }
    }
    if (count === 0) return t('sunlight.terrain.grid-empty')
    return t('sunlight.terrain.grid', {
      rows: terrain.rows,
      cols: terrain.cols,
      spacing: terrain.spacing,
      min: min.toFixed(1),
      max: max.toFixed(1),
    })
  }
  return t('sunlight.terrain.unset')
}

/**
 * 创建对 `site.context.v1` 的只读链接。
 *
 * @param {{
 *   services?: object | null,
 *   onAttach?: ((service: object) => void) | null,
 * }} options
 * @returns {{
 *   getContext: () => object | null,
 *   getTerrain: () => object | null,
 *   elevationAt: (x: number, y: number) => number | null,
 *   terrainText: () => string,
 *   available: () => boolean,
 *   subscribe: (listener: (context: object | null) => void) => () => void,
 *   dispose: () => void,
 * }}
 */
export function createSiteLink(options = {}) {
  const services =
    options.services !== null && typeof options.services === 'object' ? options.services : null
  /** @type {Set<(context: object|null) => void>} */
  const listeners = new Set()
  let service = null
  let offService = null
  let offRegistry = null
  let disposed = false

  function resolveService() {
    if (services === null || typeof services.get !== 'function') return null
    let candidate
    try {
      candidate = services.get(SITE_CONTEXT_SERVICE_ID)
    } catch {
      return null
    }
    if (
      candidate !== null &&
      typeof candidate === 'object' &&
      typeof candidate.get === 'function'
    ) {
      return candidate
    }
    return null
  }

  function emit() {
    if (disposed) return
    const context = getContext()
    for (const listener of [...listeners]) {
      try {
        listener(context)
      } catch (error) {
        console.error('[bio-plugin-sunlight] site.context.v1 订阅方抛错：', error)
      }
    }
  }

  /** 绑定/解绑服务对象；服务身份变了才动订阅。 */
  function attach(next) {
    if (next === service) return false
    if (offService !== null) {
      try {
        offService()
      } catch {
        // 场地侧的退订是幂等的；这里失败不该影响日照插件。
      }
      offService = null
    }
    service = next
    if (service !== null && typeof service.subscribe === 'function') {
      try {
        offService = service.subscribe(() => emit())
      } catch {
        offService = null
      }
    }
    return true
  }

  function sync() {
    if (disposed) return
    if (attach(resolveService())) emit()
  }

  function getContext() {
    if (disposed) return null
    sync()
    if (service === null) return null
    try {
      const value = service.get()
      return isRecord(value) ? value : null
    } catch {
      return null
    }
  }

  function getTerrain() {
    const context = getContext()
    return isRecord(context) && isRecord(context.terrain) ? context.terrain : null
  }

  function terrainText() {
    return describeTerrainText(getTerrain())
  }

  if (services !== null && typeof services.subscribe === 'function') {
    try {
      offRegistry = services.subscribe(SITE_CONTEXT_SERVICE_ID, () => sync())
    } catch {
      offRegistry = null
    }
  }
  // 发布时服务可能已经在场（apply 顺序不同）；先解析一次，不 emit（没有订阅者）。
  attach(resolveService())

  return {
    /** 当前场地上下文；没有服务/没有配置返回 `null`。 */
    getContext,
    /** 当前地形（`context.terrain`）；没有返回 `null`。 */
    getTerrain,
    /** 采样点 `[x, y]` 处的基准高程（mm）；没有地形返回 `null`。 */
    elevationAt(x, y) {
      return terrainElevationAt(getTerrain(), x, y)
    },
    /** 地形文字（没有服务/地形时是「未设置」）。 */
    terrainText,
    /** 场地服务是否可用且已有上下文。 */
    available() {
      return getContext() !== null
    },
    /** 订阅上下文变化；不立即回调（调用方自己先读一次 `getContext()`）。 */
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (typeof offService === 'function') {
        try {
          offService()
        } catch {
          // 幂等退订。
        }
      }
      if (typeof offRegistry === 'function') {
        try {
          offRegistry()
        } catch {
          // 宿主实现可能已释放注册表。
        }
      }
      offService = null
      offRegistry = null
      service = null
      listeners.clear()
    },
  }
}

/**
 * 把场地上下文作为日照状态的**默认值**（M2 联动）。
 *
 * 规则（测试钉住）：
 *  - 第一次拿到场地上下文：写经纬度 + 真北，并把 `locationSource` /
 *    `trueNorthSource` 标成 `'site'`；
 *  - 之后场地上下文再变：只更新**来源仍是 `'site'`** 的字段；用户改过的字段
 *    （来源 `'local'`）一律不覆盖——"覆盖后以用户为准"；
 *  - 场地没有 `location` 的上下文（理论上不会，M0 必填）直接忽略；
 *  - 不改 `timeZoneOffsetMinutes` / `climateZone`：场地契约里没有时区与区划，
 *    猜一个会让判定阈值看似有依据。
 *
 * @param {{
 *   siteLink: ReturnType<typeof createSiteLink>,
 *   state: {get: () => object, set: (patch: object) => boolean},
 * }} options
 * @returns {{ dispose: () => void, applyNow: () => void, applied: () => boolean }}
 */
export function createSiteDefaultsBridge(options = {}) {
  const siteLink = options.siteLink
  const state = options.state
  if (siteLink === null || typeof siteLink !== 'object' || typeof siteLink.getContext !== 'function') {
    throw new TypeError('createSiteDefaultsBridge 需要 site-linkage 实例。')
  }
  if (state === null || typeof state !== 'object' || typeof state.set !== 'function') {
    throw new TypeError('createSiteDefaultsBridge 需要 viewer-state 实例。')
  }
  let siteSeen = false

  function apply(context) {
    if (!isRecord(context) || !isRecord(context.location)) return
    const location = context.location
    if (!isFiniteNumber(location.lat) || !isFiniteNumber(location.lng)) return
    const snapshot = state.get()
    const first = siteSeen === false
    const useLocation = first || snapshot.locationSource === 'site'
    const useTrueNorth = first || snapshot.trueNorthSource === 'site'
    /** @type {Record<string, unknown>} */
    const patch = {}
    if (useLocation) {
      const preset = findCityPresetByLocation(location.lat, location.lng)
      patch.latitude = location.lat
      patch.longitude = location.lng
      patch.cityId = preset === undefined ? 'custom' : preset.id
      patch.locationSource = 'site'
    }
    if (useTrueNorth && isFiniteNumber(location.trueNorthDeg)) {
      patch.trueNorthDeg = location.trueNorthDeg
      patch.trueNorthSource = 'site'
    }
    if (Object.keys(patch).length > 0) {
      try {
        state.set(patch)
      } catch (error) {
        console.error('[bio-plugin-sunlight] 应用场地默认值失败', error)
      }
    }
    siteSeen = true
  }

  const initial = siteLink.getContext()
  if (initial !== null) apply(initial)
  const off = siteLink.subscribe(apply)

  return {
    dispose() {
      if (typeof off === 'function') off()
    },
    applyNow() {
      apply(siteLink.getContext())
    },
    applied() {
      return siteSeen
    },
  }
}
