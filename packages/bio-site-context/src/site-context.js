/**
 * 场地上下文（`SiteContext`）的**纯函数契约层**（ADR-0065 M0）。
 *
 * 这一层不碰 DOM、不依赖 three、不发请求：只做结构校验/归一化、序列化、
 * 角色标记与从 `ArchDocument` 只读几何里取红线多边形。浏览器插件
 * （`client/index.js`）与 Node 测试跑的是同一份实现。
 *
 * ## 数据契约（M0 冻结）
 *
 * ```ts
 * {
 *   version: 1,
 *   location: {
 *     cityName?: string,
 *     lat: number,              // [-90, 90]
 *     lng: number,              // [-180, 180]
 *     altitude?: number,        // 有限数（可为负，例如低于海平面）
 *     trueNorthDeg: number      // 输入 [-360, 360]，归一化到 (-180, 180]
 *   },
 *   siteBoundary?: {
 *     objectId: string,
 *     netArea?: number,         // 有限且 > 0
 *     polygon2d?: number[][]    // 至少 3 个 [x, y]（忽略 Z）
 *   },
 *   constraints?: {
 *     maxHeight?: number,       // 有限且 > 0
 *     setbackRules?: { default?: number, bySide?: Record<string, number> },
 *     maxFar?: number,          // 有限且 > 0
 *     maxDensity?: number       // 有限且 > 0
 *   },
 *   terrain?:
 *     | { kind: 'elevation', elevation: number }   // 场地基准高程（mm，可为负）
 *     | { kind: 'heightmap', origin: [number, number], spacing: number,
 *         rows: number, cols: number, heights: number[] }, // mm，行优先
 *   contextOccluders?: string[]
 * }
 * ```
 *
 * ## 地形（M2）
 *
 * 两种形态都描述**场地基准面**（bodies 的顶点 Z 通常是相对 0 的模型坐标）：
 *
 * - `elevation`：整场同一个基准高程（mm）；日照分析把采样点 `Z += elevation`；
 * - `heightmap`：规则高程网格（mm），`origin` 是第 0 行第 0 列节点的 `[x, y]`，
 *   `spacing` 是节点间距（mm），`heights[row * cols + col]` 行优先；
 *   日照分析在采样点 `[x, y]` 处做**双线性**插值后 `Z += h`（超出网格范围按
 *   最近边界节点取值，不外推）。`rows`/`cols` 至少为 2，否则双线性没有意义。
 *
 * 向后兼容：没有 `terrain` 的旧 context 仍然合法；坏 `terrain` 只产生一条
 * 关于 `terrain.*` 的错误，不会让其它合法字段被误报（也不静默丢弃）。
 *
 *
 * ## 校验口径（测试钉住）
 *
 * `normalizeSiteContext` **不抛异常**，返回 `{ ok: true, value }` 或
 * `{ ok: false, errors: string[] }`；只有 `serializeSiteContext` 在拿到非法
 * 结构时抛 `TypeError`（它的调用方是写路径，非法输入应当在调用处暴露）。
 *
 *  - 未知字段**丢弃**（归一化产物只含上面的字段，字段顺序固定）；
 *  - 缺失必填（`version` / `location.lat` / `location.lng` /
 *    `location.trueNorthDeg`）→ 非法；
 *  - `version` 不是 1 → 非法（主版本不兼容不做隐式迁移）；
 *  - 面积/高度/退距/容积率必须有限且 > 0；`altitude` 只要求有限；
 *  - 负数/超范围经纬度、超范围真北角 → 非法；真北合法值归一化到 `(-180, 180]`；
 *  - 空对象约束/空规则表归一化时省略（不写出空壳）。
 *
 * ## userStrings 键
 *
 * 文档级与对象级都写 `Record<string,string>`（bio-geo R5 既有字段）：
 *
 *  - `bio.site.context.v1`：文档级，紧凑 JSON 字符串；
 *  - `bio.site.role`：对象级，`site-boundary` / `setback` / `terrain` / `context-body`。
 *
 * 角色标记**只增删自己的键**，其它键原样保留，返回新对象（不可变）。
 */

import { getLocale, t } from '@building-in-one/bio-i18n'
import './messages.js'
/** 当前 `SiteContext` 主版本；不匹配一律按非法处理。 */
export const SITE_CONTEXT_VERSION = 1

/**
 * 跨插件只读服务 id（与 `src/index.ts` 的 `SITE_CONTEXT_SERVICE_ID` 一致）。
 *
 * 形状 `<plugin>.<name>.v<major>`，由 `bio-ui` 的 `PluginServices` 校验。
 */
export const SITE_CONTEXT_SERVICE_ID = 'site.context.v1'

/** `userStrings` 键名。改这些键就是改持久化格式，必须与 M1/M2 一起评审。 */
export const SITE_STRING_KEYS = Object.freeze({
  context: 'bio.site.context.v1',
  role: 'bio.site.role',
})

/** 对象角色取值（M0 只定义，不改几何）。 */
export const SITE_ROLES = Object.freeze([
  'site-boundary',
  'setback',
  'terrain',
  'context-body',
])

/** 是否是已定义的角色。 */
export function isSiteRole(value) {
  return typeof value === 'string' && SITE_ROLES.includes(value)
}

/** 是否是扁平字符串表（`Record<string,string>`）。 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 有限数（NaN/Infinity/非 number 都不算）。 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 真北角归一化到 `(-180, 180]`（-180 归到 180，避免同一方向两种写法）。 */
export function normalizeTrueNorthDeg(deg) {
  let normalized = ((deg % 360) + 540) % 360 - 180
  if (normalized === -180) normalized = 180
  return normalized
}

/**
 * 校验并归一化 `SiteContext`。
 *
 * @returns {{ok:true, value:object} | {ok:false, errors:string[]}}
 */
export function normalizeSiteContext(value) {
  /** @type {string[]} */
  const errors = []
  if (!isRecord(value)) {
    return { ok: false, errors: [t('site.sitecontext-must-be-an-object')] }
  }
  if (value.version !== SITE_CONTEXT_VERSION) {
    errors.push(t('site.version-must-be-0', { 0: SITE_CONTEXT_VERSION }))
  }

  const location = normalizeLocation(value.location, errors)
  const siteBoundary = normalizeSiteBoundary(value.siteBoundary, errors)
  const constraints = normalizeConstraints(value.constraints, errors)
  const terrain = normalizeTerrain(value.terrain, errors)
  const contextOccluders = normalizeOccluders(value.contextOccluders, errors)

  if (errors.length > 0) return { ok: false, errors }

  // 字段顺序固定：序列化与 roundtrip 比较不随输入键顺序漂移。
  const normalized = { version: SITE_CONTEXT_VERSION, location }
  if (siteBoundary !== undefined) normalized.siteBoundary = siteBoundary
  if (constraints !== undefined) normalized.constraints = constraints
  if (terrain !== undefined) normalized.terrain = terrain
  if (contextOccluders !== undefined) normalized.contextOccluders = contextOccluders
  return { ok: true, value: normalized }
}

/** @param {unknown} value @param {string[]} errors */
function normalizeLocation(value, errors) {
  if (!isRecord(value)) {
    errors.push(t('site.location-must-be-an-object'))
    return undefined
  }
  const lat = value.lat
  const lng = value.lng
  const trueNorthDeg = value.trueNorthDeg
  if (!isFiniteNumber(lat)) errors.push(t('site.location-lat-must-be-a-finite-number'))
  else if (lat < -90 || lat > 90) errors.push(t('site.location-lat-must-be-within-90-90'))
  if (!isFiniteNumber(lng)) errors.push(t('site.location-lng-must-be-a-finite-number'))
  else if (lng < -180 || lng > 180) errors.push(t('site.location-lng-must-be-within-180-180'))
  if (!isFiniteNumber(trueNorthDeg)) {
    errors.push(t('site.location-truenorthdeg-must-be-a-finite-number'))
  } else if (trueNorthDeg < -360 || trueNorthDeg > 360) {
    errors.push(t('site.location-truenorthdeg-must-be-within-360-360'))
  }

  /** @type {Record<string, unknown>} */
  const normalized = {}
  if (value.cityName !== undefined) {
    if (typeof value.cityName !== 'string' || value.cityName.trim() === '') {
      errors.push(t('site.location-cityname-must-be-a-non-empty-string'))
    } else {
      normalized.cityName = value.cityName
    }
  }
  normalized.lat = lat
  normalized.lng = lng
  if (value.altitude !== undefined) {
    if (!isFiniteNumber(value.altitude)) {
      errors.push(t('site.location-altitude-must-be-a-finite-number'))
    } else {
      normalized.altitude = value.altitude
    }
  }
  normalized.trueNorthDeg = isFiniteNumber(trueNorthDeg)
    ? normalizeTrueNorthDeg(trueNorthDeg)
    : trueNorthDeg
  return normalized
}

/** 有限正数校验；非法时压入一条错误并返回 undefined。 */
function positiveNumber(value, field, errors) {
  if (value === undefined) return undefined
  if (!isFiniteNumber(value)) {
    errors.push(t('site.0-must-be-a-finite-number', { 0: field }))
    return undefined
  }
  if (!(value > 0)) {
    errors.push(t('site.0-must-be-greater-than-0', { 0: field }))
    return undefined
  }
  return value
}

/** @param {unknown} value @param {string[]} errors */
function normalizeSiteBoundary(value, errors) {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    errors.push(t('site.siteboundary-must-be-an-object'))
    return undefined
  }
  /** @type {Record<string, unknown>} */
  const normalized = {}
  if (typeof value.objectId !== 'string' || value.objectId.trim() === '') {
    errors.push(t('site.siteboundary-objectid-must-be-a-non-empty-string'))
  } else {
    normalized.objectId = value.objectId
  }
  const netArea = positiveNumber(value.netArea, 'siteBoundary.netArea', errors)
  if (netArea !== undefined) normalized.netArea = netArea

  if (value.polygon2d !== undefined) {
    const polygon = normalizePolygon2d(value.polygon2d, 'siteBoundary.polygon2d', errors)
    if (polygon !== undefined) normalized.polygon2d = polygon
  }
  return normalized
}

/** 校验 `number[][]`：至少 3 个 `[x, y]`，全部有限。 */
function normalizePolygon2d(value, field, errors) {
  if (!Array.isArray(value)) {
    errors.push(t('site.0-must-be-an-array-of-points', { 0: field }))
    return undefined
  }
  if (value.length < 3) {
    errors.push(t('site.0-needs-at-least-3-points', { 0: field }))
    return undefined
  }
  /** @type {number[][]} */
  const points = []
  for (let index = 0; index < value.length; index += 1) {
    const point = value[index]
    if (!Array.isArray(point) || point.length !== 2) {
      errors.push(t('site.0-1-must-be-x-y', { 0: field, 1: index }))
      return undefined
    }
    const [x, y] = point
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
      errors.push(t('site.0-1-coordinates-must-be-finite-numbers', { 0: field, 1: index }))
      return undefined
    }
    points.push([x, y])
  }
  return points
}

/** @param {unknown} value @param {string[]} errors */
function normalizeConstraints(value, errors) {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    errors.push(t('site.constraints-must-be-an-object'))
    return undefined
  }
  /** @type {Record<string, unknown>} */
  const normalized = {}
  const maxHeight = positiveNumber(value.maxHeight, 'constraints.maxHeight', errors)
  if (maxHeight !== undefined) normalized.maxHeight = maxHeight
  const maxFar = positiveNumber(value.maxFar, 'constraints.maxFar', errors)
  if (maxFar !== undefined) normalized.maxFar = maxFar
  const maxDensity = positiveNumber(value.maxDensity, 'constraints.maxDensity', errors)
  if (maxDensity !== undefined) normalized.maxDensity = maxDensity

  if (value.setbackRules !== undefined) {
    const rules = normalizeSetbackRules(value.setbackRules, errors)
    if (rules !== undefined) normalized.setbackRules = rules
  }
  return Object.keys(normalized).length === 0 ? undefined : normalized
}

/** @param {unknown} value @param {string[]} errors */
function normalizeSetbackRules(value, errors) {
  if (!isRecord(value)) {
    errors.push(t('site.constraints-setbackrules-must-be-an-object'))
    return undefined
  }
  /** @type {Record<string, unknown>} */
  const normalized = {}
  const fallback = positiveNumber(
    value.default,
    'constraints.setbackRules.default',
    errors,
  )
  if (fallback !== undefined) normalized.default = fallback
  if (value.bySide !== undefined) {
    if (!isRecord(value.bySide)) {
      errors.push(t('site.constraints-setbackrules-byside-must-be-an'))
    } else {
      /** @type {Record<string, number>} */
      const bySide = {}
      // 排序键：同一组退距用不同输入顺序序列化时必须得到同一字符串。
      for (const side of Object.keys(value.bySide).sort()) {
        const distance = positiveNumber(
          value.bySide[side],
          `constraints.setbackRules.bySide.${side}`,
          errors,
        )
        if (distance !== undefined) bySide[side] = distance
      }
      normalized.bySide = bySide
    }
  }
  return Object.keys(normalized).length === 0 ? undefined : normalized
}

/** @param {unknown} value @param {string[]} errors */
function normalizeOccluders(value, errors) {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    errors.push(t('site.contextoccluders-must-be-an-array-of-object-ids'))
    return undefined
  }
  /** @type {string[]} */
  const ids = []
  for (let index = 0; index < value.length; index += 1) {
    const id = value[index]
    if (typeof id !== 'string' || id.trim() === '') {
      errors.push(t('site.contextoccluders-0-must-be-a-non-empty-string', { 0: index }))
      return undefined
    }
    ids.push(id)
  }
  return ids
}

/**
 * 场地地形形态（M2）：`elevation` 单一基准 / `heightmap` 规则高程网格。
 *
 * @typedef {{kind:'elevation', elevation:number}
 *   | {kind:'heightmap', origin:[number,number], spacing:number,
 *      rows:number, cols:number, heights:number[]}} SiteTerrain
 */

/** 地形形态的合法取值。 */
export const TERRAIN_KINDS = Object.freeze(['elevation', 'heightmap'])

/** 是否已定义的地形形态。 */
export function isTerrainKind(value) {
  return typeof value === 'string' && TERRAIN_KINDS.includes(value)
}

/**
 * 校验并归一化 `terrain`（M2）。
 *
 * 非法时**只压入一条** `terrain.*` 错误并返回 `undefined`：坏地形不能连累
 * `location` / `siteBoundary` / `constraints` 的合法字段被报成错误。
 *
 * @param {unknown} value @param {string[]} errors
 * @returns {SiteTerrain | undefined}
 */
export function normalizeTerrain(value, errors = []) {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    errors.push(t('site.terrain-must-be-an-object'))
    return undefined
  }
  const kind = value.kind
  if (!isTerrainKind(kind)) {
    errors.push(t('site.terrain-kind-must-be-one-of-0-got-1', { 0: TERRAIN_KINDS.join(' / '), 1: String(kind) }))
    return undefined
  }
  if (kind === 'elevation') {
    if (!isFiniteNumber(value.elevation)) {
      errors.push(t('site.terrain-elevation-must-be-a-finite-number-mm'))
      return undefined
    }
    return { kind: 'elevation', elevation: value.elevation }
  }
  return normalizeHeightmapTerrain(value, errors)
}

/**
 * 高程网格归一化：`origin` / `spacing` / `rows` / `cols` / `heights` 全量校验。
 *
 * 网格至少 2×2：1 行的"网格"做不了双线性插值，只会在下游变成一处静默的特例。
 *
 * @param {Record<string, unknown>} value @param {string[]} errors
 * @returns {SiteTerrain | undefined}
 */
function normalizeHeightmapTerrain(value, errors) {
  const origin = value.origin
  if (
    !Array.isArray(origin) ||
    origin.length !== 2 ||
    !isFiniteNumber(origin[0]) ||
    !isFiniteNumber(origin[1])
  ) {
    errors.push(t('site.terrain-origin-must-be-x-y-finite-numbers-mm'))
    return undefined
  }
  if (!isFiniteNumber(value.spacing) || !(value.spacing > 0)) {
    errors.push(t('site.terrain-spacing-must-be-a-finite-positive'))
    return undefined
  }
  const rowsOk = Number.isInteger(value.rows) && value.rows >= 2
  const colsOk = Number.isInteger(value.cols) && value.cols >= 2
  if (!rowsOk) {
    errors.push(t('site.terrain-rows-must-be-an-integer-2'))
    return undefined
  }
  if (!colsOk) {
    errors.push(t('site.terrain-cols-must-be-an-integer-2'))
    return undefined
  }
  const heights = value.heights
  if (!Array.isArray(heights)) {
    errors.push(t('site.terrain-heights-must-be-an-array-of-numbers-row'))
    return undefined
  }
  const expected = value.rows * value.cols
  if (heights.length !== expected) {
    errors.push(
      t('site.terrain-heights-length-must-be-rows-cols-0-got-1', { 0: expected, 1: heights.length }),
    )
    return undefined
  }
  /** @type {number[]} */
  const normalizedHeights = []
  for (let index = 0; index < heights.length; index += 1) {
    const height = heights[index]
    if (!isFiniteNumber(height)) {
      errors.push(t('site.terrain-heights-0-must-be-a-finite-number', { 0: index }))
      return undefined
    }
    normalizedHeights.push(height)
  }
  return {
    kind: 'heightmap',
    origin: [origin[0], origin[1]],
    spacing: value.spacing,
    rows: value.rows,
    cols: value.cols,
    heights: normalizedHeights,
  }
}

/**
 * 取地形在 `[x, y]` 处的基准高程（mm）；没有地形/地形非法返回 `null`。
 *
 * - `elevation`：整场同一个值；
 * - `heightmap`：**双线性**插值，`u = (x − originX)/spacing`、
 *   `v = (y − originY)/spacing`；越界按最近边界节点取值（**不外推**——外推
 *   会把"网格没覆盖到的位置"凭空造出一个高程）。
 *
 * 日照插件不 import 本文件（跨插件红线），它的 `site-linkage.js` 按同一份
 * 契约实现了同一算法；本函数是场地侧/指标侧与测试的参考实现。
 *
 * @param {unknown} terrain @param {number} x @param {number} y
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
 * 地形文字的缓存：面板每次渲染都会读同一份 terrain 对象，高程网格可能有
 * 几十万个节点；按对象身份缓存，避免重复遍历。
 */
const terrainTextCache = new WeakMap()

/**
 * 地形的可读摘要（面板/摘要/AI 工具共用，口径只写一份）。
 *
 * @param {unknown} terrain
 * @returns {string}
 */
export function describeTerrain(terrain) {
  if (!isRecord(terrain)) return t('site.not-set')
  const locale = getLocale()
  const cached = terrainTextCache.get(terrain)
  if (cached !== undefined && cached.locale === locale) return cached.text
  const text = describeTerrainUncached(terrain)
  terrainTextCache.set(terrain, { locale, text })
  return text
}

/** @param {Record<string, unknown>} terrain */
function describeTerrainUncached(terrain) {
  if (terrain.kind === 'elevation') {
    return isFiniteNumber(terrain.elevation)
      ? t('site.base-elevation-0-mm-1-m', { 0: terrain.elevation.toFixed(1), 1: (terrain.elevation / 1000).toFixed(2) })
      : t('site.base-elevation-invalid-number')
  }
  if (terrain.kind === 'heightmap') {
    // 不用 Math.min(...heights)：高程网格可以有几十万个节点，展开传参会爆栈。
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
    if (count === 0) return t('site.elevation-grid-no-valid-elevations')
    return (
      t('site.elevation-grid-0-1-spacing-2-mm', { 0: terrain.rows, 1: terrain.cols, 2: terrain.spacing }) +
      t('site.elevations-0-1-mm', { 0: min.toFixed(1), 1: max.toFixed(1) })
    )
  }
  return t('site.not-set')
}

/**
 * 序列化为**紧凑 JSON**（字段顺序稳定、无空白），用于 `userStrings`。
 *
 * 非法结构抛 `TypeError`——写路径不能把坏数据静默降级成空对象。
 */
export function serializeSiteContext(context) {
  const normalized = normalizeSiteContext(context)
  if (!normalized.ok) {
    throw new TypeError(t('site.invalid-sitecontext-0', { 0: normalized.errors.join('；') }))
  }
  return JSON.stringify(normalized.value)
}

/**
 * 解析 `userStrings` 里的场地上下文字符串。
 *
 * 坏 JSON / 坏结构都**不抛**，返回 `{ ok: false, reason }`，便于 UI 直接展示。
 *
 * @returns {{ok:true, value:object} | {ok:false, reason:string}}
 */
export function parseSiteContext(text) {
  if (typeof text !== 'string') {
    return { ok: false, reason: t('site.sitecontext-must-be-a-json-string') }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: t('site.sitecontext-json-parse-failed-0', { 0: message }) }
  }
  const normalized = normalizeSiteContext(parsed)
  if (!normalized.ok) {
    return { ok: false, reason: t('site.invalid-sitecontext-structure-0', { 0: normalized.errors.join('；') }) }
  }
  return { ok: true, value: normalized.value }
}

/** 校验 `userStrings` 入参形状；非法直接抛（角色标记是写路径）。 */
function assertUserStrings(userStrings) {
  if (userStrings === undefined) return {}
  if (!isRecord(userStrings)) {
    throw new TypeError(t('site.userstrings-must-be-a-flat-string-table-key'))
  }
  return userStrings
}

/**
 * 在既有 `userStrings` 上写入/覆盖 `bio.site.role`，**不动其它键**，返回新对象。
 *
 * @param {Readonly<Record<string,string>> | undefined} userStrings
 * @param {string} role 必须是 {@link SITE_ROLES} 之一
 * @returns {Record<string,string>}
 */
export function markRole(userStrings, role) {
  if (!isSiteRole(role)) {
    throw new TypeError(t('site.unknown-site-role-0-available-1', { 0: String(role), 1: SITE_ROLES.join(' / ') }))
  }
  const existing = assertUserStrings(userStrings)
  return { ...existing, [SITE_STRING_KEYS.role]: role }
}

/**
 * 读对象角色；未知值/非字符串返回 `undefined`（向前兼容：旧版本/别的插件的值
 * 不应该被误当成已知角色）。
 *
 * @param {Readonly<Record<string,string>> | undefined} userStrings
 * @returns {string | undefined}
 */
export function readRole(userStrings) {
  if (!isRecord(userStrings)) return undefined
  const value = userStrings[SITE_STRING_KEYS.role]
  return isSiteRole(value) ? value : undefined
}

/**
 * 删除 `bio.site.role`，**不动其它键**，返回新对象（即使没有该键也返回拷贝）。
 *
 * @param {Readonly<Record<string,string>> | undefined} userStrings
 * @returns {Record<string,string>}
 */
export function clearRole(userStrings) {
  const existing = assertUserStrings(userStrings)
  const next = { ...existing }
  delete next[SITE_STRING_KEYS.role]
  return next
}

/**
 * 二维多边形面积（shoelace，绝对值，忽略 Z）。
 *
 * 退化（少于 3 点 / 坐标非有限 / 共线）→ 0。首尾重复点贡献 0，不需要先去掉。
 *
 * @param {readonly (readonly number[])[]} points
 * @returns {number}
 */
export function polygonArea2d(points) {
  if (!Array.isArray(points) || points.length < 3) return 0
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (!Array.isArray(current) || !Array.isArray(next)) return 0
    const x1 = current[0]
    const y1 = current[1]
    const x2 = next[0]
    const y2 = next[1]
    if (!isFiniteNumber(x1) || !isFiniteNumber(y1) || !isFiniteNumber(x2) || !isFiniteNumber(y2)) {
      return 0
    }
    sum += x1 * y2 - x2 * y1
  }
  return Math.abs(sum) / 2
}

/* ── 从 ArchDocument 只读几何取红线 ─────────────────────────────── */

/** 3 维点 → `[x, y]`；非法返回 undefined。 */
function xyOf(point) {
  if (!Array.isArray(point)) return undefined
  const x = point[0]
  const y = point[1]
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return undefined
  return [x, y]
}

/** 去掉环里连续重复点与重复末点。 */
function cleanRing(points) {
  const cleaned = []
  for (const point of points) {
    const previous = cleaned.at(-1)
    if (
      previous !== undefined &&
      Math.abs(previous[0] - point[0]) <= 1e-9 &&
      Math.abs(previous[1] - point[1]) <= 1e-9
    ) {
      continue
    }
    cleaned.push(point)
  }
  const first = cleaned[0]
  const last = cleaned.at(-1)
  if (
    first !== undefined &&
    last !== undefined &&
    cleaned.length > 1 &&
    Math.abs(first[0] - last[0]) <= 1e-9 &&
    Math.abs(first[1] - last[1]) <= 1e-9
  ) {
    cleaned.pop()
  }
  return cleaned
}

/** 单位化 3 维向量；零向量返回 undefined。 */
function normalizeVec3(v) {
  if (!Array.isArray(v) || v.length < 3) return undefined
  const [x, y, z] = v
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return undefined
  const length = Math.hypot(x, y, z)
  if (length === 0) return undefined
  return [x / length, y / length, z / length]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 平面基底：给定法向，返回两条互相垂直的单位向量。 */
function planeBasis(normal) {
  const helper = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  const u = normalizeVec3(cross(normal, helper))
  if (u === undefined) return undefined
  const v = normalizeVec3(cross(normal, u))
  if (v === undefined) return undefined
  return [u, v]
}

/** 完整的 arc/ellipse 环（仅在扫角为整圈时接受）。 */
function sampleFullEllipse(def) {
  const center = def.center
  if (!Array.isArray(center) || center.length < 3) return undefined
  const normal = normalizeVec3(def.normal)
  if (normal === undefined) return undefined
  const radiusX = def.kind === 'ellipse' ? def.majorRadius : def.radius
  const radiusY = def.kind === 'ellipse' ? def.minorRadius : def.radius
  if (!isFiniteNumber(radiusX) || !isFiniteNumber(radiusY)) return undefined
  if (!(radiusX > 0) || !(radiusY > 0)) return undefined
  const startAngle = def.startAngle
  const endAngle = def.endAngle
  if (!isFiniteNumber(startAngle) || !isFiniteNumber(endAngle)) return undefined
  const sweep = endAngle - startAngle
  if (Math.abs(sweep - Math.PI * 2) > 1e-6) return undefined

  let axisX
  if (Array.isArray(def.xAxis) && def.xAxis.length >= 3) {
    axisX = normalizeVec3(def.xAxis)
  }
  if (axisX === undefined) {
    const basis = planeBasis(normal)
    if (basis === undefined) return undefined
    axisX = basis[0]
  }
  const axisY = normalizeVec3(cross(normal, axisX))
  if (axisY === undefined) return undefined

  const segments = 64
  const points = []
  for (let index = 0; index < segments; index += 1) {
    const angle = startAngle + (sweep * index) / segments
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    points.push([
      center[0] + axisX[0] * radiusX * cos + axisY[0] * radiusY * sin,
      center[1] + axisX[1] * radiusX * cos + axisY[1] * radiusY * sin,
    ])
  }
  return points
}

/** `polycurve` 的分段点列（只接受直线/折线分段；其它分段明确拒绝）。 */
function polycurvePoints(def) {
  if (!Array.isArray(def.segments)) return undefined
  const points = []
  for (const segment of def.segments) {
    if (!isRecord(segment)) return undefined
    if (segment.kind === 'line') {
      const start = xyOf(segment.start)
      const end = xyOf(segment.end)
      if (start === undefined || end === undefined) return undefined
      points.push(start, end)
    } else if (segment.kind === 'polyline') {
      if (!Array.isArray(segment.vertices)) return undefined
      for (const vertex of segment.vertices) {
        const point = xyOf(vertex)
        if (point === undefined) return undefined
        points.push(point)
      }
    } else {
      return undefined
    }
  }
  return points
}

/**
 * 取闭合对象的多边形顶点（`[x, y]`，不重复首点）。
 *
 * M0 支持：闭合折线（`polyline` + `closed: true`）、闭合复合曲线
 * （`line`/`polyline` 分段）、整圆/整椭圆。自由 NURBS / trimmed / offset
 * 是链式历史包装或需要采样策略，M0 明确拒绝（M1 退界线生成时再按需接入）。
 *
 * @returns {{ok:true, points:number[][]} | {ok:false, reason:string}}
 */
function closedPolygonOfObject(def) {
  switch (def.kind) {
    case 'polyline': {
      if (def.closed !== true) {
        return { ok: false, reason: t('site.polyline-is-not-closed-closed-must-be-true') }
      }
      if (!Array.isArray(def.vertices)) {
        return { ok: false, reason: t('site.polyline-has-no-vertices') }
      }
      const points = []
      for (const vertex of def.vertices) {
        const point = xyOf(vertex)
        if (point === undefined) {
          return { ok: false, reason: t('site.polyline-vertices-are-not-finite-coordinates') }
        }
        points.push(point)
      }
      const ring = cleanRing(points)
      if (ring.length < 3) {
        return { ok: false, reason: t('site.a-closed-polyline-needs-at-least-3-distinct', { 0: ring.length }) }
      }
      return { ok: true, points: ring }
    }
    case 'polycurve': {
      if (def.closed !== true) {
        return { ok: false, reason: t('site.compound-curve-is-not-closed-closed-must-be-true') }
      }
      const raw = polycurvePoints(def)
      if (raw === undefined) {
        return {
          ok: false,
          reason: t('site.closed-compound-curves-currently-support-only'),
        }
      }
      const ring = cleanRing(raw)
      if (ring.length < 3) {
        return { ok: false, reason: t('site.a-closed-compound-curve-needs-at-least-3', { 0: ring.length }) }
      }
      return { ok: true, points: ring }
    }
    case 'arc':
    case 'ellipse': {
      const points = sampleFullEllipse(def)
      if (points === undefined) {
        return {
          ok: false,
          reason: t('site.0-is-not-a-full-loop-not-closed-or-its-geometry', { 0: def.kind === 'arc' ? t('site.circular-arc') : t('site.ellipse') }),
        }
      }
      return { ok: true, points }
    }
    case 'line':
      return { ok: false, reason: t('site.a-line-does-not-form-a-closed-loop') }
    case 'nurbs-curve':
      return { ok: false, reason: t('site.m0-does-not-yet-support-taking-a-site-boundary') }
    case 'trimmed-curve':
    case 'offset-curve':
      return { ok: false, reason: t('site.0-is-a-chained-history-wrapper-and-cannot', { 0: def.kind }) }
    default:
      return { ok: false, reason: t('site.object-type-0-is-not-a-closed-curve', { 0: String(def.kind) }) }
  }
}

/**
 * 从 `ArchDocument` 的对象里取闭合折线点（`[x, y]`，忽略 Z）。
 *
 * 点不足 3 或未闭合 → `{ ok: false, reason }`；找不到对象/类型不支持同样
 * 给出可读 reason，不抛异常。
 *
 * @returns {{ok:true, objectId:string, points:number[][]} | {ok:false, reason:string}}
 */
export function boundaryPolygonFromDocument(document, objectId) {
  if (!isRecord(document) || !Array.isArray(document.objects)) {
    return { ok: false, reason: t('site.document-must-be-an-archdocument-containing') }
  }
  if (typeof objectId !== 'string' || objectId.trim() === '') {
    return { ok: false, reason: t('site.objectid-must-be-a-non-empty-string') }
  }
  const object = document.objects.find(
    (candidate) => isRecord(candidate) && candidate.id === objectId,
  )
  if (object === undefined || !isRecord(object)) {
    return { ok: false, reason: t('site.object-0-was-not-found', { 0: objectId }) }
  }
  const polygon = closedPolygonOfObject(object)
  if (!polygon.ok) return polygon
  return { ok: true, objectId, points: polygon.points }
}

/**
 * 从文档级 `userStrings['bio.site.context.v1']` 读 `SiteContext`，并把
 * `bio.site.role === 'site-boundary'` 的对象补进 `siteBoundary`
 * （`objectId` + 用 shoelace 算出的 `netArea` + 多边形点）。
 *
 * 读不到/坏 JSON/坏结构 → `{ ok: false, reason }`（不抛）。
 *
 * @returns {{ok:true, value:object} | {ok:false, reason:string}}
 */
export function siteContextFromDocument(document) {
  if (!isRecord(document)) {
    return { ok: false, reason: t('site.document-must-be-an-archdocument') }
  }
  const userStrings = document.userStrings
  if (!isRecord(userStrings)) {
    return { ok: false, reason: t('site.the-document-has-no-bio-site-context-v1-missing') }
  }
  const text = userStrings[SITE_STRING_KEYS.context]
  if (typeof text !== 'string') {
    return { ok: false, reason: t('site.the-document-has-no-0', { 0: SITE_STRING_KEYS.context }) }
  }
  const parsed = parseSiteContext(text)
  if (!parsed.ok) return parsed

  let value = parsed.value
  const roleBoundary = Array.isArray(document.objects)
    ? document.objects.find(
        (object) => isRecord(object) && readRole(object.userStrings) === 'site-boundary',
      )
    : undefined
  if (isRecord(roleBoundary) && typeof roleBoundary.id === 'string') {
    const polygon = boundaryPolygonFromDocument(document, roleBoundary.id)
    const previous = isRecord(value.siteBoundary) ? value.siteBoundary : {}
    if (polygon.ok) {
      value = {
        ...value,
        siteBoundary: {
          ...previous,
          objectId: roleBoundary.id,
          netArea: polygonArea2d(polygon.points),
          polygon2d: polygon.points,
        },
      }
    } else {
      // 角色标记还在，但几何暂时读不出来：保留绑定关系，面积交给调用方从
      // reason 诊断（M0 不把已绑定的红线静默丢掉）。
      value = { ...value, siteBoundary: { ...previous, objectId: roleBoundary.id } }
    }
  }
  return { ok: true, value }
}
