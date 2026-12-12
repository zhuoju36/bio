/**
 * 日照插件的**唯一状态**（M1）。
 *
 * 为什么单独成模块：面板（用户输入）与场景 provider（三维对象）必须读同一份
 * 状态，而两者之间不允许互相 import（面板不 import provider、provider 不认识
 * DOM）。状态对象是这条边界的唯一交点：
 *
 * ```text
 *   面板 <── get()/set()/subscribe() ──> viewer-state <── subscribe() ──> scene-provider
 * ```
 *
 * 字段口径：
 *  - `latitude`/`longitude`：十进制度，东经/北纬为正（与 `solar-position.js` 一致）；
 *  - `timeZoneOffsetMinutes`：当地时区相对 UTC 的分钟数（北京 = +480）。它只影响
 *    "当地墙上时间 ↔ 绝对时刻"的换算，不参与天文计算；
 *  - `trueNorthDeg`：**真北在模型坐标里的方位角**（从 +Y 顺时针）。0 = 图纸北
 *    就是真北；+15 = 真北在图纸北顺时针 15°（偏东）；
 *  - `year`/`month`/`day`：当地日历日（1-based 月）；
 *  - `minutesOfDay`：当地时刻，0–1440 的分钟数（1440 等价于次日 00:00，滑块
 *    允许拖到右端，`instantUtcMs` 因此可能落在次日零点——这是刻意的，
 *    "24:00"是当天结束的合法表达）；
 *  - `shadowEnabled`：是否让 `DirectionalLight` 投影；
 *  - `pathVisible`：太阳轨迹弧线与太阳位置小球是否可见；
 *  - `climateZone`：**建筑气候区划**（M3，`Ⅰ`–`Ⅶ`，见 GB 50180-2018 4.0.9），
 *    规范判定用它选阈值；城市预设自带一个（北京 Ⅱ、上海 Ⅲ、广州 Ⅳ、
 *    哈尔滨 Ⅰ、乌鲁木齐 Ⅵ），自定义经纬度时必须显式给；
 *  - `elderly`：是否按**老年人居住建筑**标准（冬至日 ≥ 2 h）判定。默认 false
 *    ——这是"单独选项"，不会因为项目里出现居住建筑就自动套用；
 *  - `locationSource` / `trueNorthSource`（M2 场地联动）：`'site'` = 当前值是
 *    从 `site.context.v1` 的默认值来的；`'local'` = 用户自己设的/没有场地服务。
 *    用户一旦改过对应字段就变 `'local'`，之后场地再变也不覆盖它（"以用户为准"）。
 *    它们只用于读数与联动判定，不参与天文/阴影计算。
 *
 * 状态只做**字段级校验与钳制**，不做天文计算（那是 `solar-position.js` 的事），
 * 也不碰 three/DOM。
 */

import { normalizeClimateZone } from './standards.js'

/** 内置城市（经纬度取自公开城市中心坐标；时区偏移按现行民用时区）。 */
export const CITY_PRESETS = Object.freeze([
  Object.freeze({
    id: 'beijing',
    name: '北京',
    nameEn: 'Beijing',
    latitude: 39.9,
    longitude: 116.4,
    timeZoneOffsetMinutes: 480,
    climateZone: 'II',
  }),
  Object.freeze({
    id: 'shanghai',
    name: '上海',
    nameEn: 'Shanghai',
    latitude: 31.23,
    longitude: 121.47,
    timeZoneOffsetMinutes: 480,
    climateZone: 'III',
  }),
  Object.freeze({
    id: 'guangzhou',
    name: '广州',
    nameEn: 'Guangzhou',
    latitude: 23.13,
    longitude: 113.26,
    timeZoneOffsetMinutes: 480,
    climateZone: 'IV',
  }),
  Object.freeze({
    id: 'harbin',
    name: '哈尔滨',
    nameEn: 'Harbin',
    latitude: 45.8,
    longitude: 126.53,
    timeZoneOffsetMinutes: 480,
    climateZone: 'I',
  }),
  Object.freeze({
    id: 'urumqi',
    name: '乌鲁木齐',
    nameEn: 'Urumqi',
    latitude: 43.83,
    longitude: 87.62,
    timeZoneOffsetMinutes: 480,
    climateZone: 'VI',
  }),
])

/**
 * 规范计算日（GB 50180 用大寒日/冬至日，方案推敲另看夏至/春秋分）。
 *
 * 用**固定日历日**而不是精确节气时刻：日照分析要的是"典型日"，固定日让
 * 同一项目的报告可复现；精确节气时刻随年份抖动几分钟，对日照时长的意义
 * 远小于采样步长。来源：GB 50180 的"大寒日"（1 月 20 日）与常规"冬至
 * 12 月 21 日 / 夏至 6 月 21 日 / 春秋分 3 月 20 日"。
 */
export const SOLAR_DAY_PRESETS = Object.freeze([
  Object.freeze({ id: 'dahan', name: '大寒日', nameEn: 'Major Cold', month: 1, day: 20 }),
  Object.freeze({ id: 'winter', name: '冬至日', nameEn: 'Winter solstice', month: 12, day: 21 }),
  Object.freeze({ id: 'summer', name: '夏至日', nameEn: 'Summer solstice', month: 6, day: 21 }),
  Object.freeze({ id: 'equinox', name: '春秋分', nameEn: 'Equinox', month: 3, day: 20 }),
])

const MINUTES_PER_DAY = 1440
const MS_PER_MINUTE = 60000

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function assertFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} 必须是有限数（收到 ${String(value)}）。`)
  }
  return value
}

/** 建筑气候区划：接受 `II`/`ii`/`Ⅱ`；无法识别时抛错（不静默退回默认值）。 */
function normalizeClimateZoneOrThrow(value) {
  const zone = normalizeClimateZone(value)
  if (zone === null) {
    throw new TypeError(
      `climateZone 必须是建筑气候区划 Ⅰ–Ⅶ 之一（收到 ${String(value)}）。`,
    )
  }
  return zone
}

/** 默认状态：北京、冬至日、当地 12:00、阴影与轨迹都开；非老年人标准。 */
export function defaultViewerState() {
  const city = CITY_PRESETS[0]
  return {
    cityId: city.id,
    latitude: city.latitude,
    longitude: city.longitude,
    timeZoneOffsetMinutes: city.timeZoneOffsetMinutes,
    trueNorthDeg: 0,
    year: 2024,
    month: 12,
    day: 21,
    minutesOfDay: 12 * 60,
    shadowEnabled: true,
    pathVisible: true,
    climateZone: city.climateZone,
    elderly: false,
    // M2 场地联动：没有 site.context.v1 时两个来源都是 local（行为与 M1 一致）。
    locationSource: 'local',
    trueNorthSource: 'local',
  }
}

/** 来源字段的合法取值。 */
export const VIEWER_SOURCE_KINDS = Object.freeze(['local', 'site'])

/** 归一化来源字段：只认 `'site'`，其它一律当 `'local'`。 */
function normalizeSource(value) {
  return value === 'site' ? 'site' : 'local'
}

/** 当地日界（UTC 毫秒）：`year/month/day` 在 `timeZoneOffsetMinutes` 的 00:00。 */
export function localDayStartUtcMs(state) {
  return Date.UTC(state.year, state.month - 1, state.day) - state.timeZoneOffsetMinutes * MS_PER_MINUTE
}

/** 当前状态的绝对时刻（UTC 毫秒）。 */
export function stateInstantUtcMs(state) {
  return localDayStartUtcMs(state) + state.minutesOfDay * MS_PER_MINUTE
}

/** 当前状态的 `solarPosition` 日期入参（当地日历日）。 */
export function stateDateInput(state) {
  return { year: state.year, month: state.month, day: state.day }
}

/** 与状态对应的 `sunPathSamples`/`solarPosition` 公共入参。 */
export function stateSunlightInput(state) {
  return {
    latitude: state.latitude,
    longitude: state.longitude,
    trueNorthDeg: state.trueNorthDeg,
    timeZoneOffsetMinutes: state.timeZoneOffsetMinutes,
  }
}

/** 从某一天的预设里找当前日期匹配项（没有就是自定义日期）。 */
export function solarDayPresetIdOf(state) {
  const preset = SOLAR_DAY_PRESETS.find(
    (candidate) => candidate.month === state.month && candidate.day === state.day,
  )
  return preset === undefined ? 'custom' : preset.id
}

/** 城市预设（找不到返回 undefined，调用方决定是报错还是当自定义经纬度）。 */
export function findCityPreset(cityId) {
  return CITY_PRESETS.find((city) => city.id === cityId)
}

/**
 * 按经纬度精确匹配城市预设（M2 场地联动回填 `cityId`）。
 *
 * 只做 1e-6° 的精确匹配：场地上下文给的是用户/城市库的坐标，不做"最近城市"
 * 猜测——把上海郊区的坐标显示成"上海"，会让来源标签看起来比实际更确定。
 */
export function findCityPresetByLocation(latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined
  return CITY_PRESETS.find(
    (city) =>
      Math.abs(city.latitude - latitude) <= 1e-6 &&
      Math.abs(city.longitude - longitude) <= 1e-6,
  )
}

/** 按当地时区把绝对时刻拆成 `{year, month, day, minutesOfDay}`。 */
export function localCalendarOf(utcMs, timeZoneOffsetMinutes) {
  const shifted = new Date(utcMs + timeZoneOffsetMinutes * MS_PER_MINUTE)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    minutesOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  }
}

/**
 * 创建状态容器。
 *
 * `set()` 只接受**已知字段**的局部更新；未知字段忽略（老面板/新状态混用时
 * 不因多一个字段崩溃）。`latitude/longitude/minutesOfDay` 会被钳制到合法区间，
 * 非法类型抛 `TypeError`——滑块给了 NaN 就是 bug，不能静默吸收。
 *
 * @param {Partial<ReturnType<typeof defaultViewerState>>} [initial]
 */
export function createViewerState(initial = {}) {
  let current = Object.freeze(normalize({ ...defaultViewerState(), ...initial }))
  const listeners = new Set()

  function normalize(next) {
    const normalized = {
      cityId: typeof next.cityId === 'string' ? next.cityId : 'custom',
      latitude: clamp(assertFinite(next.latitude, 'latitude'), -90, 90),
      longitude: clamp(assertFinite(next.longitude, 'longitude'), -180, 180),
      timeZoneOffsetMinutes: clamp(
        assertFinite(next.timeZoneOffsetMinutes, 'timeZoneOffsetMinutes'),
        -14 * 60,
        14 * 60,
      ),
      trueNorthDeg: ((assertFinite(next.trueNorthDeg, 'trueNorthDeg') % 360) + 360) % 360,
      year: Math.round(assertFinite(next.year, 'year')),
      month: clamp(Math.round(assertFinite(next.month, 'month')), 1, 12),
      day: clamp(Math.round(assertFinite(next.day, 'day')), 1, 31),
      minutesOfDay: clamp(assertFinite(next.minutesOfDay, 'minutesOfDay'), 0, MINUTES_PER_DAY),
      shadowEnabled: next.shadowEnabled !== false,
      pathVisible: next.pathVisible !== false,
      // 建筑气候区划：非法值直接抛错（面板下拉与 AI 工具都会先校验）。
      // 不静默退回默认区划——区划决定阈值，猜一个会让判定结论看起来有依据。
      climateZone: normalizeClimateZoneOrThrow(next.climateZone),
      elderly: next.elderly === true,
      // 来源只是联动标记，不参与计算；非法值静默按 local（旧状态/旧面板没有它）。
      locationSource: normalizeSource(next.locationSource),
      trueNorthSource: normalizeSource(next.trueNorthSource),
    }
    // 2 月 30 日这类"钳制后仍不存在"的日期落到月末：日界计算用 JS 日历语义，
    // 不在这里另写一套闰年表；`stateInstantUtcMs` 会自然滚到下月 1 日，而面板
    // 的日期来源是预设或 `localCalendarOf()` 的真实日历，不会产出这种输入。
    return normalized
  }

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(current)
      } catch (error) {
        // 订阅方互不影响：一个面板渲染抛错不能让 provider 收不到更新。
        console.error('[bio-plugin-sunlight] 状态订阅回调失败', error)
      }
    }
  }

  return {
    /** 当前状态（冻结快照；同一对象直到下次真正变化）。 */
    get() {
      return current
    },
    /**
     * 局部更新；返回**是否真的发生了变化**。
     *
     * 相等就什么都不发：拖动滑块到同一分钟不该触发重建/重绘。
     */
    set(patch) {
      if (patch === null || typeof patch !== 'object') {
        throw new TypeError('state.set(patch) 需要对象。')
      }
      const merged = normalize({ ...current, ...patch })
      const changed = Object.keys(merged).some((key) => merged[key] !== current[key])
      if (!changed) return false
      current = Object.freeze(merged)
      emit()
      return true
    },
    /** 订阅；返回幂等退订函数。不立即回调（订阅方自己读 `get()` 做首帧）。 */
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** 当前订阅者数量（测试/诊断用：证明 dispose 真的摘干净了）。 */
    get listenerCount() {
      return listeners.size
    },
  }
}
