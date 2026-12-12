/**
 * 场地插件的**界面状态**（ADR-0065 M1）。
 *
 * 面板与场景 provider 共享这一份状态：
 *
 * ```text
 * 面板输入 ──session.writeContext──> 文档
 *    │                                  │
 *    └──── state.set({context}) ────────┘
 *                │
 *                ├──> 场景 provider（包络盒 / 超界高亮）
 *                └──> 面板读数、site.report 命令
 * ```
 *
 * 状态只保存**界面需要的最小快照**（文档上下文、闭合对象清单、退界线、超界
 * 列表），不保存整份 `ArchDocument`——文档可能很大，而且面板每次都用
 * `session.readDocument()` 重新取，不做第二份几何缓存。
 *
 * 这里也放"没有 DOM/three/fetch"的纯辅助：城市预设、上下文合并校验、面积格式
 * 化、摘要文本。它们被面板、命令与测试共用。
 */

import { normalizeSiteContext, polygonArea2d } from './site-context.js'

/** 城市预设（经纬度写死常量；海拔不预设，留给用户按项目填）。 */
export const SITE_CITY_PRESETS = Object.freeze([
  Object.freeze({ id: 'beijing', name: '北京', lat: 39.9, lng: 116.4 }),
  Object.freeze({ id: 'shanghai', name: '上海', lat: 31.23, lng: 121.47 }),
  Object.freeze({ id: 'guangzhou', name: '广州', lat: 23.13, lng: 113.26 }),
  Object.freeze({ id: 'harbin', name: '哈尔滨', lat: 45.8, lng: 126.53 }),
  Object.freeze({ id: 'urumqi', name: '乌鲁木齐', lat: 43.83, lng: 87.62 }),
])

/** 默认城市（与日照插件的默认一致：北京）。 */
export const DEFAULT_CITY_ID = 'beijing'

/** 找城市预设；找不到返回 `undefined`（`custom` 是"自定义"，不是一个预设）。 */
export function findSiteCity(id) {
  return SITE_CITY_PRESETS.find((city) => city.id === id)
}

/** 按经纬度找同名预设（读回文档后用于回填城市下拉框）。 */
export function findSiteCityByLocation(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined
  return SITE_CITY_PRESETS.find(
    (city) => Math.abs(city.lat - lat) <= 1e-6 && Math.abs(city.lng - lng) <= 1e-6,
  )
}

/**
 * 从已有上下文推断城市下拉框的值：城市名优先，其次经纬度精确匹配预设，
 * 都对不上就是 `custom`（用户手改过经纬度）。
 */
export function cityIdOfContext(context) {
  const location = context?.location
  if (location === undefined || location === null) return DEFAULT_CITY_ID
  if (typeof location.cityName === 'string') {
    const byName = SITE_CITY_PRESETS.find((city) => city.name === location.cityName)
    if (byName !== undefined) return byName.id
  }
  const byLocation = findSiteCityByLocation(location.lat, location.lng)
  return byLocation === undefined ? 'custom' : byLocation.id
}

/**
 * 把 `location` 补丁合并进现有上下文并**用 M0 的 `normalizeSiteContext` 校验**。
 *
 * 不回写任何字段、不钳制输入：越界值由 M0 的校验器给出可读错误（面板据此拒绝，
 * 而不是偷偷把 120° 纬度改成 90°）。
 *
 * @param {object | null | undefined} base 现有上下文（没有就用默认城市打底）
 * @param {{cityName?: string, lat: number, lng: number, altitude?: number, trueNorthDeg: number}} patch
 * @returns {{ok:true, value:object} | {ok:false, errors:string[]}}
 */
export function buildSiteContext(base, patch) {
  const fallbackCity = findSiteCity(DEFAULT_CITY_ID)
  const existing =
    base !== null && typeof base === 'object'
      ? base
      : {
          version: 1,
          location: {
            lat: fallbackCity.lat,
            lng: fallbackCity.lng,
            trueNorthDeg: 0,
          },
        }
  const location = { ...existing.location, ...patch }
  return normalizeSiteContext({ ...existing, location })
}

/** mm² → m²（文档单位是 mm，面积口径：1 m² = 1e6 mm²）。 */
export function squareMetersFromSquareMillimeters(area) {
  if (!Number.isFinite(area)) return null
  return area / 1e6
}

/** 面积格式化：`undefined/null` → `—`，否则两位小数的 m²。 */
export function formatAreaM2(mm2) {
  const value = squareMetersFromSquareMillimeters(mm2)
  if (value === null) return '—'
  return `${value.toFixed(2)} m²`
}

/** 长度格式化（mm → `1234 mm`，可选括号里给 m）。 */
export function formatLengthMm(mm) {
  if (!Number.isFinite(mm)) return '—'
  return `${mm.toFixed(0)} mm（${(mm / 1000).toFixed(2)} m）`
}

/**
 * 当前场地摘要（`site.report` 命令与面板「摘要」段共用）。
 *
 * 只读、纯函数：不查文档、不发请求，只用上下文快照 + 超界列表。
 *
 * @param {{context: object|null, violations?: readonly object[], setbackPolygon?: number[][]|null}} stateSnapshot
 * @returns {{ok:boolean, lines:string[], text:string, reason?:string}}
 */
export function describeSiteState(stateSnapshot) {
  const context = stateSnapshot?.context ?? null
  if (context === null || typeof context !== 'object') {
    return {
      ok: false,
      reason: '文档还没有场地上下文：先在「场地参数」里选城市/经纬度并写回',
      lines: [],
      text: '尚未配置场地。',
    }
  }
  const location = context.location ?? {}
  const boundary = context.siteBoundary ?? {}
  const constraints = context.constraints ?? {}
  const lines = []
  lines.push(`城市：${typeof location.cityName === 'string' ? location.cityName : '未命名（自定义）'}`)
  lines.push(`经纬度：${Number(location.lat).toFixed(4)}°, ${Number(location.lng).toFixed(4)}°`)
  if (Number.isFinite(location.altitude)) lines.push(`海拔：${location.altitude.toFixed(1)} m`)
  lines.push(`真北偏角：${Number(location.trueNorthDeg).toFixed(2)}°`)
  if (typeof boundary.objectId === 'string') {
    lines.push(
      `用地红线：${boundary.objectId}，净用地面积 ${formatAreaM2(boundary.netArea)}` +
        '（存储口径 mm²）',
    )
  } else {
    lines.push('用地红线：未绑定')
  }
  lines.push(
    Number.isFinite(constraints.maxHeight)
      ? `规划控高：${formatLengthMm(constraints.maxHeight)}`
      : '规划控高：未设置',
  )
  if (Number.isFinite(constraints.setbackRules?.default)) {
    lines.push(`默认退距：${constraints.setbackRules.default} mm`)
  }
  const violations = Array.isArray(stateSnapshot.violations) ? stateSnapshot.violations : []
  lines.push(`超界体块：${violations.length} 个`)
  for (const violation of violations) {
    lines.push(`  · ${describeViolation(violation)}`)
  }
  return { ok: true, lines, text: lines.join('\n') }
}

/** 一条超界记录的可读描述（面板列表与摘要共用）。 */
export function describeViolation(violation) {
  const reasons = Array.isArray(violation?.reasons) ? violation.reasons : []
  const parts = []
  if (reasons.includes('height')) {
    const maxZ = Number(violation?.maxZ)
    const excess = Number(violation?.heightExcess)
    parts.push(
      `高度超界（maxZ ${Number.isFinite(maxZ) ? maxZ.toFixed(1) : '?'} mm` +
        (Number.isFinite(excess) ? `，超出 ${excess.toFixed(1)} mm` : '') +
        '）',
    )
  }
  if (reasons.includes('horizontal')) {
    const sample = Array.isArray(violation?.outsideVertex) ? violation.outsideVertex : null
    parts.push(
      `水平超出退界线（${sample === null ? '有顶点在外' : `顶点 [${sample[0].toFixed(1)}, ${sample[1].toFixed(1)}]`}）`,
    )
  }
  const bodyId = typeof violation?.bodyId === 'string' ? violation.bodyId : '?'
  return `${bodyId}：${parts.join('；') || '未知原因'}`
}

/**
 * 控高包络的水平底面：**红线**多边形（ADR-0065 §3：包络按红线挤出）。
 *
 * 退界线是"体块可建范围"，不是包络底面——包络量的是用地红线内的可建高度。
 */
export function boundaryPolygonOf(stateSnapshot) {
  const boundary = stateSnapshot?.context?.siteBoundary?.polygon2d
  if (Array.isArray(boundary) && boundary.length >= 3) return boundary
  return null
}

/** 超界判定的水平多边形：优先**退界线**，其次红线（没生成退界线时按红线判）。 */
export function envelopePolygonOf(stateSnapshot) {
  const setback = stateSnapshot?.setbackPolygon
  if (Array.isArray(setback) && setback.length >= 3) return setback
  const boundary = stateSnapshot?.context?.siteBoundary?.polygon2d
  if (Array.isArray(boundary) && boundary.length >= 3) return boundary
  return null
}

/** 红线面积（mm²）——只读派生，不从面板另算一份。 */
export function boundaryAreaOf(context) {
  const polygon = context?.siteBoundary?.polygon2d
  if (!Array.isArray(polygon) || polygon.length < 3) {
    return Number.isFinite(context?.siteBoundary?.netArea) ? context.siteBoundary.netArea : null
  }
  return polygonArea2d(polygon)
}

/**
 * 创建界面状态。
 *
 * `set(patch)` 是浅合并，且**只有值真的变了才通知**（`Object.is` 逐键比较）：
 * 场景 provider 与面板互相写状态时不会因为"写回同一个值"来回抖动。
 */
export function createSiteState(initial = {}) {
  /** @type {Record<string, unknown>} */
  let current = {
    /** 文档级 `SiteContext` 快照（null = 还没配置/还没读到）。 */
    context: null,
    /** 城市下拉框的当前值：预设 id 或 `custom`。 */
    cityId: DEFAULT_CITY_ID,
    /** 命令打开面板时希望用户看到的分段（`location` / `boundary` / `setback` / `envelope`）；null = 没有命令目标。 */
    activeSection: null,
    /** 控高包络是否显示（界面状态，不持久化）。 */
    envelopeVisible: false,
    /** 红线的 Z（mm）；包络底面取它。 */
    boundaryZ: 0,
    /** 最近一次超界判定结果（场景 provider 写）。 */
    violations: [],
    /** 超界判定不可用时的原因（没有快照 / 没退界线…）。 */
    violationNote: null,
    /** 文档里的闭合对象（红线候选）。 */
    closedObjects: [],
    /** 最近生成的退界线（多边形 + 对象 id）。 */
    setbackPolygon: null,
    setbackObjectId: null,
    /** 一条可读的操作结果/错误（面板顶部状态行）。 */
    status: null,
    /** 是否有写操作在跑（禁用按钮，避免重复点击）。 */
    busy: false,
    ...initial,
  }
  /** @type {Set<(state: Record<string, unknown>) => void>} */
  const listeners = new Set()

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(current)
      } catch (error) {
        console.error('[bio-plugin-site] state listener 抛错：', error)
      }
    }
  }

  return {
    get() {
      return current
    },
    /**
     * 浅合并补丁；返回是否真的变了（没变不通知）。
     *
     * @param {Record<string, unknown>} patch
     * @returns {boolean}
     */
    set(patch) {
      if (patch === null || typeof patch !== 'object') {
        throw new TypeError('state.set(patch) 需要对象')
      }
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch)) {
        if (Object.is(current[key], patch[key])) continue
        next[key] = patch[key]
        changed = true
      }
      if (!changed) return false
      current = next
      emit()
      return true
    },
    /** 订阅状态；返回退订。 */
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError('state.subscribe(listener) 需要函数')
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** 清空订阅（插件卸载时调用）。 */
    dispose() {
      listeners.clear()
    },
  }
}
