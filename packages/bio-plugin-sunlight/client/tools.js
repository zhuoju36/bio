/**
 * 日照分析的**客户端 AI 工具表**（M3，[ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M3）。
 *
 * 注册方式与 `bio-plugin-cad3d/client/geo-ai-client-tools.js` 完全一致：插件在
 * `apply()` 时把这份描述符数组逐条登记进应用级注册表 `api.tools`
 * （`api.tools.register(tool)`），`bio-plugin-ai` 的合并层再把客户端表与服务端
 * `/api/tools` 合成**一张** function 表。**不需要改 AI 插件**：它只认注册表。
 *
 * ## 四条工具
 *
 * | 工具 | impact | 干什么 |
 * |---|---|---|
 * | `sunlight.get_state` | `read` | 读当前城市/经纬度/计算日/时间窗/步长/最近结果摘要 |
 * | `sunlight.set_city` | `reversible` | 按城市预设或经纬度改场地（含真北偏角、气候区） |
 * | `sunlight.run_analysis` | `reversible` | 跑一次累计日照（长任务，有等待预算） |
 * | `sunlight.export_report` | `read` | 把最近一次结果导出成 Markdown + CSV **文本** |
 *
 * impact 口径：平台的 `ToolImpact` 只有 `read` / `reversible` / `irreversible`
 * 三档，没有单独的 "write"。任务书里的"write"在这里映射成 `reversible`
 * （改了日照状态/结果，但可再改回来/再算一次），`get_state`/`export_report`
 * 是 `read`（不改任何状态，导出也不写服务器文件）。**没有** `irreversible`
 * 工具：日照分析不动几何文档、不写盘。
 *
 * ## 口径必须写给模型看
 *
 * 工具描述里明确重复三条容易搞错的约定，避免模型自己"脑补"：
 *
 * 1. **Z 向上**：三维场景与太阳方向都是 Z-up 世界坐标（与 cad3d 一致）；
 * 2. **长度单位取快照**：采样点/遮挡体都用快照的 `lengthUnit`（cad3d 默认
 *    `mm`），本插件**不做**米/毫米换算；
 * 3. **时间口径**：时间窗是**当地民用时**（时区偏移），GB 50180 原表写的
 *    "当地真太阳时"，两者相差均时差与经度修正；工具不偷偷加减分钟数。
 *
 * ## 长任务与等待预算
 *
 * `sunlight.run_analysis` 默认最多等 **120 s**（`SUNLIGHT_DEFAULT_RUN_BUDGET_MS`）：
 * 超过预算就返回 `status:'running'` 而**不是**假完成——分析仍在后台跑，
 * 模型应当用 `sunlight.get_state` 查最近结果，或者告诉用户"还在算"。
 * 取消只能由用户/面板做，工具不替用户取消。
 *
 * ## 无网格 / 无会话：返回可读错误，不抛
 *
 * handler 一律返回 `{ok:false, error, issues?}`（注册表约定），不把异常抛给
 * 模型循环；"当前场景没有可分析的三角网格""宿主没有三维视口"这类失败都带
 * 可操作中文。
 *
 * ## 纯逻辑、可直接单测
 *
 * 本文件不 import three / DOM / fetch；所有副作用都经注入的 `state` 与
 * `session` 发生（`session` 是 `analysis-session.js` 的实例，Node 测试用假会话
 * 断言"调了什么、返回什么"）。
 */

import {
  CITY_PRESETS,
  SOLAR_DAY_PRESETS,
  findCityPreset,
  solarDayPresetIdOf,
} from './viewer-state.js'
import {
  SUNLIGHT_CLIMATE_ZONES,
  SUNLIGHT_JUDGMENT_DAYS,
  judgeSunlightCompliance,
  judgmentDateTypeOf,
  maxContinuousMinutes,
  normalizeClimateZone,
  sunlightVerdictText,
} from './standards.js'
import {
  defaultWindowForDay,
  formatClockText,
  parseClockText,
} from '@building-in-one/bio-solar'
import { buildSunlightReport } from './report.js'
import { SUNLIGHT_SESSION_ERRORS } from './analysis-session.js'

/** 四个工具的真实注册名（手册、验收与测试都按它取）。 */
export const SUNLIGHT_TOOL_NAMES = Object.freeze({
  getState: 'sunlight.get_state',
  setCity: 'sunlight.set_city',
  runAnalysis: 'sunlight.run_analysis',
  exportReport: 'sunlight.export_report',
})

/** `run_analysis` 默认等待预算（毫秒）：超时返回 `status:'running'`。 */
export const SUNLIGHT_DEFAULT_RUN_BUDGET_MS = 120000

/** 等待预算上限（毫秒）：再长就等于让模型会话挂死。 */
export const SUNLIGHT_MAX_RUN_BUDGET_MS = 600000

/** 等待预算下限（毫秒）：只用于测试注入，正常调用不该给这么小。 */
export const SUNLIGHT_MIN_RUN_BUDGET_MS = 1

/** 采样上限的合法区间（与面板输入框的意图一致：防手滑）。 */
export const SUNLIGHT_MIN_SAMPLES = 1
export const SUNLIGHT_MAX_SAMPLES = 1000000

/** 不达标采样点最多回给模型几个（其余只给计数：上下文要留给人读的结论）。 */
export const SUNLIGHT_MAX_REPORTED_NON_COMPLIANT = 20

function ok(value) {
  return { ok: true, value }
}

function fail(error, issues) {
  return issues === undefined ? { ok: false, error } : { ok: false, error, issues }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 参数表 DSL 的最小校验器（语义与 `bio-core` 的 `runTool` 一致：只报问题，不抛）。 */
function validateArgsShape(parameters, args) {
  const issues = []
  const input = isRecord(args) ? args : {}
  for (const [key, shape] of Object.entries(parameters)) {
    const value = input[key]
    if (value === undefined || value === null) {
      if (shape.required === true) issues.push(`${key}：必填`)
      continue
    }
    switch (shape.type) {
      case 'string':
        if (typeof value !== 'string') issues.push(`${key}：应为字符串`)
        else if (Array.isArray(shape.enum) && !shape.enum.includes(value)) {
          issues.push(`${key}：应为 ${shape.enum.join(' / ')} 之一`)
        }
        break
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          issues.push(`${key}：应为有限数字`)
        }
        break
      case 'boolean':
        if (typeof value !== 'boolean') issues.push(`${key}：应为布尔值`)
        break
      case 'array':
        if (!Array.isArray(value)) issues.push(`${key}：应为数组`)
        break
      default:
        break
    }
  }
  return issues
}

/** 城市名（面板/工具/报告同一口径）。 */
function cityLabelOf(snapshot) {
  const preset = CITY_PRESETS.find((city) => city.id === snapshot.cityId)
  return preset === undefined ? '自定义' : preset.name
}

/** 计算日名称。 */
function dayLabelOf(snapshot) {
  const preset = SOLAR_DAY_PRESETS.find(
    (candidate) => candidate.month === snapshot.month && candidate.day === snapshot.day,
  )
  return preset === undefined ? '自定义日期' : preset.name
}

/** 状态快照 → 模型可读的场地/时间摘要（`get_state` 与 `set_city` 共用）。 */
function stateSummary(state) {
  const snapshot = state.get()
  const judgmentDateType = judgmentDateTypeOf(snapshot.month, snapshot.day)
  return {
    city: {
      id: snapshot.cityId,
      name: cityLabelOf(snapshot),
      latitude: snapshot.latitude,
      longitude: snapshot.longitude,
      timeZoneOffsetMinutes: snapshot.timeZoneOffsetMinutes,
      climateZone: snapshot.climateZone,
    },
    trueNorthDeg: snapshot.trueNorthDeg,
    analysisDay: {
      year: snapshot.year,
      month: snapshot.month,
      day: snapshot.day,
      presetId: solarDayPresetIdOf(snapshot),
      presetName: dayLabelOf(snapshot),
      judgmentDateType,
      judgmentDayName:
        judgmentDateType === null ? null : SUNLIGHT_JUDGMENT_DAYS[judgmentDateType].name,
    },
    time: { minutesOfDay: snapshot.minutesOfDay, clock: formatClockText(snapshot.minutesOfDay) },
    judgmentSettings: { climateZone: snapshot.climateZone, elderly: snapshot.elderly === true },
    // M2 场地联动：当前经纬度/真北是谁给的（'site' = 场地默认值，'local' = 本地）。
    locationSource: snapshot.locationSource ?? 'local',
    trueNorthSource: snapshot.trueNorthSource ?? 'local',
  }
}

/**
 * 运行记录 → 规范判定。
 *
 * 判定日/窗口取记录（结果算的是那一天那个窗口），气候区/老年人取**当前状态**
 * （用户/AI 可以不重算就修正判定条件；分钟数与区划无关）。
 */
function judgmentForRecord(state, record) {
  const snapshot = state.get()
  return judgeSunlightCompliance({
    minutesPerSample: record.result.minutes,
    windowMinutes: record.result.windowMinutes,
    dateType: judgmentDateTypeOf(record.state.month, record.state.day),
    climateZone: snapshot.climateZone,
    isElderly: snapshot.elderly === true,
    stepMinutes: record.result.stepMinutes,
    month: record.state.month,
    day: record.state.day,
  })
}

/** 采样点里最不利（分钟数最小）的下标；没有有限值返回 -1。 */
function worstSampleIndexOf(minutes) {
  let worst = Infinity
  let index = -1
  for (let current = 0; current < minutes.length; current += 1) {
    const value = minutes[current]
    if (!Number.isFinite(value)) continue
    if (value < worst) {
      worst = value
      index = current
    }
  }
  return index
}

/**
 * `siteBasis` 里可能带整份高程网格（几十万个数字）；回给模型前只留摘要，
 * 不把 heights 数组塞进上下文。
 */
function siteBasisSummary(basis) {
  if (basis === null || typeof basis !== 'object') return null
  const terrain = basis.terrain
  return {
    linked: basis.linked === true,
    locationSource: basis.locationSource ?? 'local',
    trueNorthSource: basis.trueNorthSource ?? 'local',
    terrain:
      terrain === null || typeof terrain !== 'object'
        ? null
        : terrain.kind === 'elevation'
          ? { kind: 'elevation', elevation: terrain.elevation, units: 'mm' }
          : {
              kind: terrain.kind,
              origin: Array.isArray(terrain.origin) ? [...terrain.origin] : null,
              spacing: terrain.spacing,
              rows: terrain.rows,
              cols: terrain.cols,
              heightCount: Array.isArray(terrain.heights) ? terrain.heights.length : 0,
              units: 'mm',
            },
    terrainText: basis.terrainText ?? '未设置',
    terrainApplied: basis.terrainApplied === true,
    elevationRange: basis.elevationRange ?? null,
    contextOccluderCount: basis.contextOccluderCount ?? 0,
    occluderBodyCount: basis.occluderBodyCount ?? null,
  }
}

/** 运行记录 + 判定 → 模型侧摘要（两个工具共用，字段不各写一套）。 */
function recordSummary(state, record, budgetMs) {
  const judgment = judgmentForRecord(state, record)
  const stats = record.result.stats ?? {}
  const worstIndex = worstSampleIndexOf(record.result.minutes)
  let worstContinuousMinutes = null
  if (record.result.hits !== null && worstIndex >= 0) {
    worstContinuousMinutes = maxContinuousMinutes({
      hits: record.result.hits,
      sunCount: record.result.sunDirectionCount,
      sampleIndex: worstIndex,
      stepMinutes: record.result.stepMinutes,
    })
  }
  return {
    status: 'done',
    mode: record.result.mode,
    sampleCount: record.result.minutes.length,
    sunDirectionCount: record.result.sunDirectionCount,
    stepMinutes: record.result.stepMinutes,
    windowMinutes: record.result.windowMinutes,
    window: {
      start: formatClockText(record.result.startMinutes),
      end: formatClockText(record.result.endMinutes),
    },
    date: {
      year: record.state.year,
      month: record.state.month,
      day: record.state.day,
      presetName: dayLabelOf(record.state),
      judgmentDateType: judgment.dateType,
    },
    climateZone: judgment.climateZone,
    isElderly: judgment.isElderly,
    meanMinutes: stats.mean ?? null,
    minMinutes: stats.min ?? null,
    maxMinutes: stats.max ?? null,
    occluderBodyCount: record.result.occluderBodyCount,
    contextOccluderCount: record.result.contextOccluderCount ?? 0,
    siteBasis: siteBasisSummary(record.result.siteBasis),
    recordHits: record.result.recordHits === true,
    worstContinuousMinutes,
    // 规范判定（原样给结论，不让模型自己数）
    verdict: judgment.verdict,
    verdictText: sunlightVerdictText(judgment),
    thresholdMinutes: judgment.thresholdMinutes,
    complianceRate: judgment.complianceRate,
    compliantCount: judgment.compliantCount,
    totalCount: judgment.totalCount,
    nonCompliantSampleCount: judgment.nonCompliantCount,
    nonCompliantSampleIndices: judgment.nonCompliantSampleIndices.slice(
      0,
      SUNLIGHT_MAX_REPORTED_NON_COMPLIANT,
    ),
    worstMinutes: judgment.worstMinutes,
    basis: judgment.basis,
    reason: judgment.reason,
    elapsedMs: Math.round(record.elapsedMs),
    budgetMs,
    note:
      '口径：Z 向上、长度单位取三维视口快照（cad3d 默认 mm，不换算）；时间窗是当地民用时' +
      '（GB 50180 原表为当地真太阳时，相差均时差与经度修正）；采样点取自场景顶点，不代表' +
      '"底层窗台面"。本结果不替代施工图审查/正式日照分析软件结论。',
  }
}

/** 会话错误 → 可操作中文（不抛给模型循环）。 */
function messageForSessionError(error) {
  const reason = error instanceof Error ? error.message : String(error)
  switch (error?.code) {
    case SUNLIGHT_SESSION_ERRORS.noViewport:
      return '当前宿主没有三维视口（api.viewport.sceneMesh），无法读取场景网格做日照分析。'
    case SUNLIGHT_SESSION_ERRORS.noModel:
      return '当前场景没有可分析的三角网格：请先在三维视口里加载或创建体块，再执行分析。'
    case SUNLIGHT_SESSION_ERRORS.noSamples:
      return '场景网格里没有可用顶点（可能全部非有限或已隐藏），无法分析。'
    case SUNLIGHT_SESSION_ERRORS.zeroSun:
      return '时间窗内没有任何地平线以上的时刻：请检查计算日与时间窗（大寒日 8:00–16:00、冬至日 9:00–15:00）。'
    case SUNLIGHT_SESSION_ERRORS.badWindow:
      return `时间窗或步长不合法：${reason}`
    case SUNLIGHT_SESSION_ERRORS.running:
      return '已有一次日照分析在运行；请等它完成，或让用户在面板里取消后再试。'
    case SUNLIGHT_SESSION_ERRORS.disposed:
      return '日照分析会话已释放（插件可能已卸载），请重新打开日照面板。'
    default:
      return `日照分析失败：${reason}`
  }
}

/** 城市预设的可读清单（set_city 找不到城市时给模型看）。 */
function cityPresetList() {
  return CITY_PRESETS.map((city) => `${city.id}（${city.name}）`).join('、')
}

/**
 * 创建客户端工具描述符数组。
 *
 * @param {{
 *   state: object,
 *   session?: object | null,
 *   viewport?: object | null,
 *   now?: () => number,
 * }} options
 */
export function createSunlightClientTools(options = {}) {
  const state = options.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError('createSunlightClientTools 需要 viewer-state 实例。')
  }
  const session = options.session ?? null
  const now =
    typeof options.now === 'function'
      ? options.now
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

  /** 一条工具：统一参数校验 + 执行体（与 cad3d 同形）。 */
  const define = ({ name, title, description, parameters, impact, execute }) => ({
    name,
    namespace: 'sunlight',
    title,
    description,
    parameters,
    impact,
    handler: async (args) => {
      const issues = validateArgsShape(parameters, args)
      if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
      return execute(args ?? {})
    },
  })

  const zoneParameter = {
    type: 'string',
    enum: [...SUNLIGHT_CLIMATE_ZONES],
    description:
      '建筑气候区划 Ⅰ–Ⅶ（GB 50180-2018 4.0.9 的阈值按它选：Ⅰ/Ⅱ/Ⅲ/Ⅶ 大寒日 ≥2h；Ⅳ 大寒日 ≥3h；Ⅴ/Ⅵ 冬至日 ≥1h）',
  }

  return [
    define({
      name: SUNLIGHT_TOOL_NAMES.getState,
      title: '日照分析状态',
      description:
        '读取当前日照分析状态：城市/经纬度/时区/真北偏角、建筑气候区划与老年人标准选项、计算日（含是否规范判定日）、' +
        '最近一次累计日照结果的摘要（模式、采样点数、时间窗与步长、平均/最小/最大分钟数、遮挡体网格数、规范判定结论与达标率）。' +
        '口径：**Z 向上**；长度单位取三维视口快照（cad3d 默认 mm，本插件不做换算）；时间窗是**当地民用时**' +
        '（GB 50180 原表为当地真太阳时）。改场地或跑分析前先读它。',
      parameters: {},
      impact: 'read',
      execute: () => {
        const summary = stateSummary(state)
        const record = session === null ? null : session.getLastRun()
        return ok({
          ...summary,
          lastResult: record === null ? null : recordSummary(state, record, null),
          coordinateFrame: 'Z 向上；长度单位取三维视口快照的 lengthUnit（cad3d 默认 mm），不换算',
          timeBasis: '当地民用时（时区偏移）；GB 50180 原表为当地真太阳时',
          hasSession: session !== null,
        })
      },
    }),
    define({
      name: SUNLIGHT_TOOL_NAMES.setCity,
      title: '设置日照场地',
      description:
        '设置日照分析的场地条件。两种用法：① `name` 用内置城市预设（' +
        cityPresetList() +
        '，会一并带上该城市的经纬度、时区与建筑气候区划）；② 不给 name，直接给 `latitude`+`longitude`（十进制度，东经/北纬为正）。' +
        '`trueNorthDeg` 是真北在图纸北（+Y）顺时针的方位角（度，0 = 图纸北即真北）。' +
        '给了 name 又给经纬度时，经纬度覆盖预设并把城市置为「自定义」。' +
        '经纬度越界（纬度 −90…90、经度 −180…180）会被拒绝，不会静默钳制。' +
        '气候区划决定规范阈值，自定义经纬度时建议显式给 `climateZone`。',
      parameters: {
        name: {
          type: 'string',
          description: `城市名或 id（${cityPresetList()}），也接受英文名（Beijing/Shanghai/…）`,
        },
        latitude: { type: 'number', description: '纬度（十进制度，北纬为正，−90…90）' },
        longitude: { type: 'number', description: '经度（十进制度，东经为正，−180…180）' },
        trueNorthDeg: {
          type: 'number',
          description: '真北在图纸北（+Y）顺时针的方位角（度，0–360）',
        },
        climateZone: zoneParameter,
      },
      impact: 'reversible',
      execute: (args) => {
        const preset =
          typeof args.name === 'string' && args.name.trim() !== ''
            ? findCityNameMatch(args.name)
            : undefined
        if (typeof args.name === 'string' && args.name.trim() !== '' && preset === undefined) {
          return fail(
            `没有找到城市「${args.name}」。可用预设：${cityPresetList()}；也可以直接给 latitude/longitude。`,
          )
        }
        const hasLatitude = args.latitude !== undefined
        const hasLongitude = args.longitude !== undefined
        if (preset === undefined && (!hasLatitude || !hasLongitude)) {
          return fail(
            '需要给出城市预设名 name，或者同时给 latitude 与 longitude（十进制度）。',
          )
        }
        const latitude = hasLatitude ? args.latitude : preset.latitude
        const longitude = hasLongitude ? args.longitude : preset.longitude
        if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
          return fail(`纬度必须落在 −90…90（收到 ${String(latitude)}）。`)
        }
        if (
          typeof longitude !== 'number' ||
          !Number.isFinite(longitude) ||
          longitude < -180 ||
          longitude > 180
        ) {
          return fail(`经度必须落在 −180…180（收到 ${String(longitude)}）。`)
        }
        if (args.trueNorthDeg !== undefined) {
          const north = args.trueNorthDeg
          if (typeof north !== 'number' || !Number.isFinite(north)) {
            return fail('trueNorthDeg 必须是有限数（度）。')
          }
        }
        let climateZone = null
        if (args.climateZone !== undefined) {
          climateZone = normalizeClimateZone(args.climateZone)
          if (climateZone === null) {
            return fail(
              `建筑气候区划无法识别：请给 ${SUNLIGHT_CLIMATE_ZONES.join('/')} 之一（收到 ${String(args.climateZone)}）。`,
            )
          }
        }
        const usesPresetCoordinates = preset !== undefined && !hasLatitude && !hasLongitude
        const patch = {
          latitude,
          longitude,
          cityId: usesPresetCoordinates ? preset.id : 'custom',
          timeZoneOffsetMinutes:
            usesPresetCoordinates && preset.timeZoneOffsetMinutes !== undefined
              ? preset.timeZoneOffsetMinutes
              : state.get().timeZoneOffsetMinutes,
        }
        if (usesPresetCoordinates && preset.climateZone !== undefined) {
          patch.climateZone = preset.climateZone
        }
        if (climateZone !== null) patch.climateZone = climateZone
        // M2 场地联动：工具改场地 = 本地选择，之后场地上下文变化不再覆盖它。
        patch.locationSource = 'local'
        if (args.trueNorthDeg !== undefined) {
          patch.trueNorthDeg = args.trueNorthDeg
          patch.trueNorthSource = 'local'
        }
        try {
          state.set(patch)
        } catch (error) {
          return fail(
            `设置场地失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        return ok(stateSummary(state))
      },
    }),
    define({
      name: SUNLIGHT_TOOL_NAMES.runAnalysis,
      title: '执行累计日照分析',
      description:
        '在**当前三维场景**上跑一次累计日照分析（BVH 阴影射线，WebWorker 或主线程分块），返回摘要：模式、采样点数、时间窗与步长、' +
        '平均/最小/最大累计分钟数、遮挡体网格数、规范判定（阈值/达标率/不达标采样点数）与最不利点最长连续日照。' +
        '参数与「累计日照」面板一致：`dateType` 可切到规范判定日（major-cold 大寒日 1-20、winter-solstice 冬至日 12-21），' +
        '`start`/`end` 是 HH:MM（缺省按判定日取 8:00–16:00 / 9:00–15:00），`stepMinutes` 1/5/10/15/30，`maxSamples` 采样上限。' +
        '**长任务**：默认最多等 120 s（timeoutMs 可调，上限 600 s）；超时返回 `status:"running"` 而不是假完成，' +
        '之后用 sunlight.get_state 查最近结果，不要重复启动。' +
        '口径：Z 向上；长度单位取快照（cad3d 默认 mm，不换算）；时间窗是当地民用时（GB 50180 原表为当地真太阳时）；' +
        '采样点是场景顶点，不是"底层窗台面"。场景没有网格时返回可读错误，不抛异常。' +
        '只读不写几何文档：分析结果只进视口云图与本次会话，可用 sunlight.export_report 导出。',
      parameters: {
        dateType: {
          type: 'string',
          enum: Object.keys(SUNLIGHT_JUDGMENT_DAYS),
          description:
            '规范判定日：major-cold（大寒日 1-20，时间带 8:00–16:00）或 winter-solstice（冬至日 12-21，9:00–15:00）',
        },
        start: { type: 'string', description: '时间窗开始，HH:MM（当地民用时）；缺省按判定日取' },
        end: { type: 'string', description: '时间窗结束，HH:MM；缺省按判定日取' },
        stepMinutes: {
          type: 'number',
          description: '时间步长（分钟，1/5/10/15/30；缺省 10，必须整除时间窗）',
        },
        maxSamples: {
          type: 'number',
          description: `采样点上限（整数，${SUNLIGHT_MIN_SAMPLES}…${SUNLIGHT_MAX_SAMPLES}；缺省 20000，超过按均匀跨步降采样）`,
        },
        climateZone: zoneParameter,
        isElderly: {
          type: 'boolean',
          description:
            '是否按老年人居住建筑标准判定（冬至日 ≥2h）。单独选项，不会自动套用；为 true 时判定日必须是冬至日',
        },
        timeoutMs: {
          type: 'number',
          description: `等待预算（毫秒，缺省 ${SUNLIGHT_DEFAULT_RUN_BUDGET_MS}，上限 ${SUNLIGHT_MAX_RUN_BUDGET_MS}）；超时返回 status:"running"`,
        },
      },
      impact: 'reversible',
      execute: async (args) => {
        if (session === null) {
          return fail(
            '当前宿主没有累计日照分析会话（没有 api.viewport 或插件未装配），无法执行分析。',
          )
        }
        const budgetMs = clampBudget(args.timeoutMs)
        if (args.dateType !== undefined) {
          const day = SUNLIGHT_JUDGMENT_DAYS[args.dateType]
          if (day === undefined) {
            return fail(`dateType 只能是 major-cold 或 winter-solstice（收到 ${String(args.dateType)}）。`)
          }
          state.set({ month: day.month, day: day.day })
        }
        if (args.climateZone !== undefined) {
          const zone = normalizeClimateZone(args.climateZone)
          if (zone === null) {
            return fail(`建筑气候区划无法识别：请给 ${SUNLIGHT_CLIMATE_ZONES.join('/')} 之一。`)
          }
          state.set({ climateZone: zone })
        }
        if (args.isElderly !== undefined) {
          state.set({ elderly: args.isElderly === true })
        }
        const snapshot = state.get()
        const window = defaultWindowForDay(snapshot.month, snapshot.day)
        let startMinutes = window.startMinutes
        if (args.start !== undefined) {
          const parsed = parseClockText(args.start)
          if (parsed === null) return fail('start 必须是 HH:MM（例如 "08:00"）。')
          startMinutes = parsed
        }
        let endMinutes = window.endMinutes
        if (args.end !== undefined) {
          const parsed = parseClockText(args.end)
          if (parsed === null) return fail('end 必须是 HH:MM（例如 "16:00"）。')
          endMinutes = parsed
        }
        const stepMinutes = args.stepMinutes === undefined ? 10 : args.stepMinutes
        if (!Number.isInteger(stepMinutes) || stepMinutes < 1 || stepMinutes > 60) {
          return fail(`stepMinutes 必须是 1…60 的整数（收到 ${String(args.stepMinutes)}）。`)
        }
        const maxSamples = args.maxSamples === undefined ? 20000 : args.maxSamples
        if (
          !Number.isInteger(maxSamples) ||
          maxSamples < SUNLIGHT_MIN_SAMPLES ||
          maxSamples > SUNLIGHT_MAX_SAMPLES
        ) {
          return fail(
            `maxSamples 必须是 ${SUNLIGHT_MIN_SAMPLES}…${SUNLIGHT_MAX_SAMPLES} 的整数（收到 ${String(args.maxSamples)}）。`,
          )
        }
        if (session.running) {
          return fail(
            '已有一次日照分析在运行；请等它完成，或让用户在面板里取消后再试。',
          )
        }
        const startedAt = now()
        let handle
        try {
          handle = session.run({ startMinutes, endMinutes, stepMinutes, maxSamples })
        } catch (error) {
          return fail(messageForSessionError(error))
        }
        const budget = budgetMs
        let timer = null
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => resolve({ type: 'timeout' }), budget)
        })
        let outcome
        try {
          outcome = await Promise.race([
            handle.promise.then(
              (record) => ({ type: 'record', record }),
              (error) => ({ type: 'error', error }),
            ),
            timeout,
          ])
        } finally {
          // 竞速输了的那一边（通常是计时器）必须清掉：否则 Node 里一个
          // 120 s 的 setTimeout 会让测试进程白等两分钟。
          if (timer !== null) clearTimeout(timer)
        }
        if (outcome.type === 'error') return fail(messageForSessionError(outcome.error))
        if (outcome.type === 'timeout') {
          const elapsedMs = Math.round(now() - startedAt)
          return ok({
            status: 'running',
            mode: handle.mode,
            elapsedMs,
            budgetMs: budget,
            message:
              `分析在 ${budget / 1000} s 等待预算内没有结束，仍在后台运行（可能场景很大或步长很细）。` +
              '不要重复启动分析：稍后用 sunlight.get_state 读 lastResult，或让用户在看板上等它完成。',
          })
        }
        const record = outcome.record
        if (record === null || typeof record !== 'object' || record.cancelled === true) {
          return ok({
            status: 'cancelled',
            mode: handle.mode,
            message: '分析被取消（用户取消或面板卸载）；没有结果可用。',
          })
        }
        return ok(recordSummary(state, record, budget))
      },
    }),
    define({
      name: SUNLIGHT_TOOL_NAMES.exportReport,
      title: '导出日照分析报告',
      description:
        '把**最近一次**累计日照结果导出成 Markdown 报告与逐采样点 CSV **文本**（返回 `{markdown, csv}`，不写服务器文件、不下载）：' +
        'Markdown 含项目/城市/经纬度/真北/计算日/有效时间带/步长/采样点数/遮挡体网格数/平均·最小·最大/规范判定与达标率/结论；' +
        'CSV 每个采样点一行（x,y,z,minutes,compliant），行数 = 采样点数 + 表头。' +
        '内容与屏幕摘要**同源**（同一个结果对象，不重算）。报告含免责声明：' +
        '"本报告为计算摘要，不替代施工图审查/正式日照分析软件结论。"把文本转交给用户即可。' +
        '还没有结果时返回可读错误——先调用 sunlight.run_analysis。' +
        '口径：Z 向上、长度单位同快照、时间窗为当地民用时。',
      parameters: {
        projectName: {
          type: 'string',
          description: '可选：写进报告「项目」一行（缺省「未命名项目」）',
        },
      },
      impact: 'read',
      execute: (args) => {
        if (session === null) {
          return fail('当前宿主没有累计日照分析会话，没有可导出的结果。')
        }
        const record = session.getLastRun()
        if (record === null) {
          return fail(
            '还没有可导出的日照分析结果：请先调用 sunlight.run_analysis（或让用户在「累计日照」面板点「执行分析」）。',
          )
        }
        const judgment = judgmentForRecord(state, record)
        let report
        try {
          report = buildSunlightReport({
            state: record.state,
            result: record.result,
            judgment,
            projectName: args.projectName,
            generatedAt: new Date(),
          })
        } catch (error) {
          return fail(
            `生成报告失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        return ok({
          markdown: report.markdown,
          csv: report.csv,
          filenames: report.filenames,
          disclaimer: report.disclaimer,
          sampleCount: record.result.minutes.length,
          verdict: judgment.verdict,
          note: '文本已返回：请把 Markdown 与 CSV 转交给用户（必要时分两段）。本工具不写服务器文件。',
        })
      },
    }),
  ]
}

/** 等待预算：缺省 120 s，夹在 [1, 600 s]（1 ms 下限只为测试注入）。 */
function clampBudget(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return SUNLIGHT_DEFAULT_RUN_BUDGET_MS
  }
  return Math.min(SUNLIGHT_MAX_RUN_BUDGET_MS, Math.max(SUNLIGHT_MIN_RUN_BUDGET_MS, Math.round(value)))
}

/** 城市预设查找：id / 中文名 / 英文名（大小写不敏感，容忍两侧空白）。 */
function findCityNameMatch(name) {
  const text = name.trim()
  const direct = findCityPreset(text)
  if (direct !== undefined) return direct
  const lower = text.toLowerCase()
  return CITY_PRESETS.find(
    (city) =>
      city.name === text ||
      city.nameEn.toLowerCase() === lower ||
      city.id.toLowerCase() === lower,
  )
}
