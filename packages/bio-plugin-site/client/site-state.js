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

import { t } from './i18n.js'
import {
  describeTerrain,
  normalizeSiteContext,
  normalizeTerrain,
  polygonArea2d,
} from '@building-in-one/bio-site-context'

/** 城市预设（经纬度写死常量；海拔不预设，留给用户按项目填）。 */
export const SITE_CITY_PRESETS = Object.freeze([
  Object.freeze({ id: 'beijing', name: t('site.beijing'), lat: 39.9, lng: 116.4 }),
  Object.freeze({ id: 'shanghai', name: t('site.shanghai'), lat: 31.23, lng: 121.47 }),
  Object.freeze({ id: 'guangzhou', name: t('site.guangzhou'), lat: 23.13, lng: 113.26 }),
  Object.freeze({ id: 'harbin', name: t('site.harbin'), lat: 45.8, lng: 126.53 }),
  Object.freeze({ id: 'urumqi', name: t('site.urumqi'), lat: 43.83, lng: 87.62 }),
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

/** 包围盒格式化（mm；面板列表用）。 */
export function formatBounds(bounds) {
  if (bounds === null || bounds === undefined) return '—'
  const min = bounds.min
  const max = bounds.max
  if (!Array.isArray(min) || !Array.isArray(max)) return '—'
  const axis = (index) => `${Number(min[index]).toFixed(0)}–${Number(max[index]).toFixed(0)}`
  return `X ${axis(0)} / Y ${axis(1)} / Z ${axis(2)} mm`
}

/**
 * 从只读场景网格快照里列出**当前所有 body**（M2 周边遮挡体候选）。
 *
 * 不 import three：只读 `positions` / `indices`（M0 契约的扁平数组），算出
 * 包围盒与三角形数。非有限顶点跳过；没有可用顶点的 body 也列出（三角形数 0），
 * 用户仍能看到"它存在但几何读不出来"，而不是被静默从列表里删掉。
 *
 * @param {{meshes?: readonly object[], lengthUnit?: string}|null} snapshot
 * @returns {{bodyId:string, bounds:{min:number[], max:number[]}|null,
 *   vertexCount:number, triangleCount:number}[]}
 */
export function bodiesFromSceneMesh(snapshot) {
  const meshes = Array.isArray(snapshot?.meshes) ? snapshot.meshes : []
  const bodies = []
  for (const mesh of meshes) {
    if (mesh === null || typeof mesh !== 'object') continue
    const bodyId = typeof mesh.bodyId === 'string' ? mesh.bodyId : ''
    if (bodyId === '') continue
    const positions = mesh.positions
    const indices = mesh.indices
    let min = [Infinity, Infinity, Infinity]
    let max = [-Infinity, -Infinity, -Infinity]
    let vertexCount = 0
    if (positions !== null && positions !== undefined && typeof positions.length === 'number') {
      for (let offset = 0; offset + 2 < positions.length; offset += 3) {
        const x = positions[offset]
        const y = positions[offset + 1]
        const z = positions[offset + 2]
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
        vertexCount += 1
        if (x < min[0]) min[0] = x
        if (y < min[1]) min[1] = y
        if (z < min[2]) min[2] = z
        if (x > max[0]) max[0] = x
        if (y > max[1]) max[1] = y
        if (z > max[2]) max[2] = z
      }
    }
    const bounds = vertexCount === 0 ? null : { min, max }
    const triangleCount =
      indices !== null && indices !== undefined && typeof indices.length === 'number'
        ? Math.floor(indices.length / 3)
        : 0
    bodies.push({ bodyId, bounds, vertexCount, triangleCount })
  }
  return bodies
}

/**
 * 周边遮挡体的加载状态：标记列表 vs 当前快照里真实存在的 body。
 *
 * 快照里消失的 body **保留标记**（文档记录的是"周边是哪些体块"，不因本次
 * 视口没加载就抹掉），只是在下游统计里算作"未加载"。
 *
 * @param {{context?: object|null, sceneBodies?: readonly object[],
 *   sceneBodiesNote?: string|null, occludersVisible?: boolean}} stateSnapshot
 * @returns {{marked:string[], loaded:string[], missing:string[], visible:boolean,
 *   note:string|null}}
 */
export function occluderStateOf(stateSnapshot) {
  const context = stateSnapshot?.context ?? null
  const markedRaw = context?.contextOccluders
  const marked = Array.isArray(markedRaw)
    ? markedRaw.filter((id) => typeof id === 'string' && id !== '')
    : []
  const bodies = Array.isArray(stateSnapshot?.sceneBodies) ? stateSnapshot.sceneBodies : []
  const known = new Set(
    bodies
      .map((body) => (typeof body?.bodyId === 'string' ? body.bodyId : ''))
      .filter((id) => id !== ''),
  )
  const loaded = marked.filter((id) => known.has(id))
  const missing = marked.filter((id) => !known.has(id))
  return {
    marked,
    loaded,
    missing,
    visible: stateSnapshot?.occludersVisible !== false,
    note: typeof stateSnapshot?.sceneBodiesNote === 'string' ? stateSnapshot.sceneBodiesNote : null,
  }
}

/**
 * 退距规则的可读文字（`default` + 按方向 / 按边序号）。
 *
 * @param {{default?: number, bySide?: Record<string, number>}|undefined} rules
 * @returns {string}
 */
export function describeSetbackRules(rules) {
  if (rules === null || rules === undefined || typeof rules !== 'object') return t('site.not-set')
  const parts = []
  if (Number.isFinite(rules.default)) parts.push(t('site.default-0-mm', { 0: rules.default }))
  const bySide = rules.bySide
  if (bySide !== null && typeof bySide === 'object') {
    for (const key of Object.keys(bySide).sort()) {
      if (!Number.isFinite(bySide[key])) continue
      parts.push(`${key} ${bySide[key]} mm`)
    }
  }
  return parts.length === 0 ? t('site.not-set') : parts.join('；')
}

/** 按 `1 m² = 1e6 mm²` 把面积写成 `x.xx m²`（mm² 非法给 `—`）。 */
function areaText(mm2) {
  return Number.isFinite(mm2) ? formatAreaM2(mm2) : '—'
}

/**
 * 周边遮挡体的一行可读文字（摘要 / 面板 / AI 工具共用）。
 *
 * @param {ReturnType<typeof occluderStateOf>} occluders
 * @returns {string}
 */
export function describeOccluders(occluders) {
  if (occluders.marked.length === 0) return t('site.no-surrounding-occluders-marked')
  const base = t('site.0-marked-1-loaded-in-the-current-snapshot', { 0: occluders.marked.length, 1: occluders.loaded.length })
  return occluders.missing.length === 0
    ? `${base}）`
    : t('site.0-1-not-loaded-2', { 0: base, 1: occluders.missing.length, 2: occluders.missing.join('、') })
}

/**
 * 解析面板「导入 JSON 高程网格」的文本（M2）。
 *
 * 接受两种写法：
 *  - `terrain` 对象本身：`{"kind":"heightmap", "origin":[0,0], …}`；
 *    省略 `kind` 但带 `heights` 时按 `heightmap` 处理；
 *  - `SiteContext` 形状的包装：`{"terrain": {…}}`（从别处复制上下文时省一步）。
 *
 * 坏 JSON / 坏结构都返回 `{ok:false, reason}`，不抛异常（面板直接显示原因）。
 *
 * @param {unknown} text
 * @returns {{ok:true, terrain:object} | {ok:false, reason:string}}
 */
export function parseTerrainImportText(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, reason: t('site.paste-an-elevation-grid-json-e-g-origin-0-0') }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      reason: t('site.json-parse-failed-0', { 0: error instanceof Error ? error.message : String(error) }),
    }
  }
  let candidate = parsed
  if (
    candidate !== null &&
    typeof candidate === 'object' &&
    !Array.isArray(candidate) &&
    candidate.terrain !== undefined
  ) {
    candidate = candidate.terrain
  }
  if (
    candidate !== null &&
    typeof candidate === 'object' &&
    !Array.isArray(candidate) &&
    candidate.kind === undefined &&
    candidate.heights !== undefined
  ) {
    candidate = { ...candidate, kind: 'heightmap' }
  }
  const errors = []
  const terrain = normalizeTerrain(candidate, errors)
  if (terrain === undefined) {
    return { ok: false, reason: t('site.invalid-terrain-data-0', { 0: errors.join('；') }) }
  }
  return { ok: true, terrain }
}

/**
 * 当前场地摘要（`site.report` 命令与面板「摘要」段共用）。
 *
 * 只读、纯函数：不查文档、不发请求，只用上下文快照 + 超界列表。
 *
 * @param {{context: object|null, violations?: readonly object[], setbackPolygon?: number[][]|null,
 *   sceneBodies?: readonly object[], sceneBodiesNote?: string|null,
 *   occludersVisible?: boolean}} stateSnapshot
 * @returns {{ok:boolean, lines:string[], text:string, reason?:string}}
 */
export function describeSiteState(stateSnapshot) {
  const context = stateSnapshot?.context ?? null
  if (context === null || typeof context !== 'object') {
    return {
      ok: false,
      reason: t('site.the-document-has-no-site-context-choose-a-city'),
      lines: [],
      text: t('site.site-is-not-configured-yet'),
    }
  }
  const location = context.location ?? {}
  const boundary = context.siteBoundary ?? {}
  const constraints = context.constraints ?? {}
  const lines = []
  lines.push(t('site.city-0', { 0: typeof location.cityName === 'string' ? location.cityName : t('site.unnamed-custom') }))
  lines.push(t('site.latitude-longitude-0-1', { 0: Number(location.lat).toFixed(4), 1: Number(location.lng).toFixed(4) }))
  if (Number.isFinite(location.altitude)) lines.push(t('site.elevation-0-m', { 0: location.altitude.toFixed(1) }))
  lines.push(t('site.true-north-offset-0-2', { 0: Number(location.trueNorthDeg).toFixed(2) }))
  lines.push(t('site.site-terrain-0', { 0: describeTerrain(context.terrain) }))
  if (typeof boundary.objectId === 'string') {
    lines.push(
      t('site.site-boundary-0-net-site-area-1', { 0: boundary.objectId, 1: formatAreaM2(boundary.netArea) }) +
        t('site.stored-in-mm'),
    )
  } else {
    lines.push(t('site.site-boundary-not-bound'))
  }
  lines.push(
    Number.isFinite(constraints.maxHeight)
      ? t('site.planned-height-limit-0', { 0: formatLengthMm(constraints.maxHeight) })
      : t('site.planned-height-limit-not-set'),
  )
  lines.push(t('site.setback-rules-0', { 0: describeSetbackRules(constraints.setbackRules) }))
  lines.push(t('site.surrounding-occluders-0', { 0: describeOccluders(occluderStateOf(stateSnapshot)) }))
  const violations = Array.isArray(stateSnapshot.violations) ? stateSnapshot.violations : []
  lines.push(t('site.out-of-bounds-bodies-0', { 0: violations.length }))
  for (const violation of violations) {
    lines.push(`  · ${describeViolation(violation)}`)
  }
  return { ok: true, lines, text: lines.join('\n') }
}

/**
 * 场地摘要的 **Markdown** 版本（M2「可复制为 Markdown，不写文件」）。
 *
 * 与 {@link describeSiteState} 同源：同一份快照、同一套格式化函数；区别只是
 * 输出成一段可粘贴进会议纪要的列表。没有场地上下文时返回一句说明，而不是
 * 半截空列表。
 *
 * @param {Parameters<typeof describeSiteState>[0]} stateSnapshot
 * @returns {string}
 */
export function describeSiteMarkdown(stateSnapshot) {
  const summary = describeSiteState(stateSnapshot)
  if (summary.ok !== true) return `（${summary.reason ?? t('site.site-is-not-configured-yet-2')}）`
  const lines = [t('site.site-summary-2'), '']
  for (const line of summary.lines) {
    if (line.startsWith('  · ')) {
      lines.push(`  - ${line.slice(4)}`)
    } else {
      lines.push(`- ${line}`)
    }
  }
  return lines.join('\n')
}

/** 一条超界记录的可读描述（面板列表与摘要共用）。 */
export function describeViolation(violation) {
  const reasons = Array.isArray(violation?.reasons) ? violation.reasons : []
  const parts = []
  if (reasons.includes('height')) {
    const maxZ = Number(violation?.maxZ)
    const excess = Number(violation?.heightExcess)
    parts.push(
      t('site.height-out-of-bounds-maxz-0-mm', { 0: Number.isFinite(maxZ) ? maxZ.toFixed(1) : '?' }) +
        (Number.isFinite(excess) ? t('site.exceeds-by-0-mm', { 0: excess.toFixed(1) }) : '') +
        '）',
    )
  }
  if (reasons.includes('horizontal')) {
    const sample = Array.isArray(violation?.outsideVertex) ? violation.outsideVertex : null
    parts.push(
      t('site.beyond-the-setback-line-horizontally-0', { 0: sample === null ? t('site.some-vertices-outside') : t('site.vertex-0-1', { 0: sample[0].toFixed(1), 1: sample[1].toFixed(1) }) }),
    )
  }
  const bodyId = typeof violation?.bodyId === 'string' ? violation.bodyId : '?'
  return `${bodyId}：${parts.join('；') || t('site.unknown-reason')}`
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
    /** 当前场景网格里的所有 body（周边遮挡体候选，`bodiesFromSceneMesh()`）。 */
    sceneBodies: [],
    /** 场景网格读不到时的可读原因（null = 正常）。 */
    sceneBodiesNote: null,
    /** 只控制本插件叠加的遮挡体线框，与 cad3d 本体显隐无关。 */
    occludersVisible: true,
    /** 地形导入/写入失败时的可读原因（面板「地形」段显示）。 */
    terrainNote: null,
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
        throw new TypeError(t('site.state-set-patch-needs-an-object'))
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
        throw new TypeError(t('site.state-subscribe-listener-needs-a-function'))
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
