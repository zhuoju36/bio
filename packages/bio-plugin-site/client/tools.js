/**
 * 场地的**客户端 AI 工具表**（ADR-0065 M2 §4）。
 *
 * 注册方式与 `bio-plugin-cad3d/client/geo-ai-client-tools.js` /
 * `bio-plugin-sunlight/client/tools.js` 完全一致：插件在 `apply()` 时把这份
 * 描述符数组逐条登记进 `api.tools.register(tool)`，`bio-plugin-ai` 的合并层再
 * 把客户端表与服务端 `/api/tools` 合成一张 function 表。**不需要改 AI 插件**。
 *
 * ## 五条工具
 *
 * | 工具 | impact | 干什么 |
 * |---|---|---|
 * | `site.get_context` | `read` | 读真北/经纬度、红线与净面积、规划控制、周边遮挡体数量、地形 |
 * | `site.set_location` | `reversible` | 按城市预设或经纬度 + 真北角写场地（越界拒绝，不钳制） |
 * | `site.bind_boundary` | `reversible` | 把闭合对象绑定为用地红线，返回净用地面积 |
 * | `site.generate_setback` | `reversible` | 按 default / bySide / byEdge 退距生成退界线，返回 id/面积/undo 条数 |
 * | `site.check_envelope` | `read` | 按红线挤出控高包络，返回超界 bodyId 与原因（height/horizontal） |
 *
 * impact 口径与既有客户端工具一致：平台的 `ToolImpact` 只有 `read` /
 * `reversible` / `irreversible`。写文档的工具都是**一条 undo**（绑红线是两条：
 * 对象角色 + 文档，M1 已如实说明），因此归 `reversible`；`get_context` /
 * `check_envelope` 只读，归 `read`。本表没有 `irreversible` 工具。
 *
 * ## 口径必须写给模型看
 *
 * 1. **Z 向上**：三维场景与包络都是 Z-up 世界坐标（与 cad3d 一致）；
 * 2. **单位 mm**：坐标、控高、退距、净面积都是文档单位 **mm / mm²**；工具同时
 *    给 `netAreaM2`（按 `1 m² = 1e6 mm²`）只是方便读数，不改变存储口径；
 * 3. **边界点不算超界**：顶点正好落在退界线/红线上算不超界（射线法 + 1e-6 mm
 *    容差）；正好等于控高也不算超界；
 * 4. **包络按红线挤出**：控高包络的底面是**用地红线**（不是退界线）；超界判定
 *    的水平范围优先用**退界线**（没有退界线时退回红线）；
 * 5. **周边遮挡体**：`context.contextOccluders` 是"标记"，`check_envelope` 与
 *    场地包络都只对**高度 + 退界**负责，不把标记当成"只检查这些体块"。
 *
 * ## 纯逻辑、可直接单测
 *
 * 本文件不 import three / DOM / fetch；所有副作用都经注入的 `session`
 * （`createSiteSession()`）、`state`（`createSiteState()`）与 `viewport`
 * （`api.viewport` 的那两个只读方法）发生。Node 测试用假实现断言"调了什么、
 * 返回什么"。
 */

import {
  SITE_CITY_PRESETS,
  buildSiteContext,
  cityIdOfContext,
  findSiteCity,
} from './site-state.js'
import { describeTerrain, polygonArea2d } from '@building-in-one/bio-site-context'
import { evaluateEnvelope } from './envelope.js'

/** 五条工具的真实注册名（手册、验收与测试都按它取）。 */
export const SITE_TOOL_NAMES = Object.freeze({
  getContext: 'site.get_context',
  setLocation: 'site.set_location',
  bindBoundary: 'site.bind_boundary',
  generateSetback: 'site.generate_setback',
  checkEnvelope: 'site.check_envelope',
})

/** 净面积换算口径：1 m² = 1e6 mm²（文档单位是 mm）。 */
export const SITE_AREA_MM2_PER_M2 = 1e6

function ok(value) {
  return { ok: true, value }
}

function fail(error, issues) {
  return issues === undefined ? { ok: false, error } : { ok: false, error, issues }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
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
        if (!isFiniteNumber(value)) issues.push(`${key}：应为有限数字`)
        break
      case 'boolean':
        if (typeof value !== 'boolean') issues.push(`${key}：应为布尔值`)
        break
      case 'array':
        if (!Array.isArray(value)) issues.push(`${key}：应为数组`)
        break
      case 'object':
        if (!isRecord(value)) issues.push(`${key}：应为对象`)
        break
      default:
        break
    }
  }
  return issues
}

/** 城市预设的可读清单（找不到城市时给模型看）。 */
function cityPresetList() {
  return SITE_CITY_PRESETS.map((city) => `${city.id}（${city.name}）`).join('、')
}

/** 城市预设查找：id / 中文名（容忍两侧空白）。 */
function findCityPresetByName(name) {
  if (typeof name !== 'string') return undefined
  const text = name.trim()
  const direct = findSiteCity(text)
  if (direct !== undefined) return direct
  return SITE_CITY_PRESETS.find((city) => city.name === text)
}

/** `mm² → m²`；非法 → null（不补 0）。 */
function squareMetersOrNull(mm2) {
  return isFiniteNumber(mm2) ? mm2 / SITE_AREA_MM2_PER_M2 : null
}

/** 坐标/面积保留 4 位再给模型（避免把 float32 噪声当成精度）。 */
function round(value, digits = 4) {
  return isFiniteNumber(value) ? Number(value.toFixed(digits)) : null
}

/**
 * 读当前场地上下文：先看会话快照，没有就重新 GET 一次文档。
 *
 * 文档完全没配置场地时返回 `null`（调用方给可操作提示），不抛异常。
 */
async function readContext(session) {
  const cached = session.get()
  if (isRecord(cached)) return cached
  const read = await session.readContext()
  return read.ok === true && isRecord(read.context) ? read.context : null
}

/** 地形 → 模型可读摘要（不塞整份 heights；几十万个高程不该进上下文）。 */
function terrainPayload(terrain) {
  if (!isRecord(terrain)) return null
  if (terrain.kind === 'elevation') {
    return {
      kind: 'elevation',
      elevation: terrain.elevation,
      text: describeTerrain(terrain),
      units: 'mm',
    }
  }
  if (terrain.kind === 'heightmap') {
    let min = Infinity
    let max = -Infinity
    let heightCount = 0
    if (Array.isArray(terrain.heights)) {
      for (const height of terrain.heights) {
        if (!isFiniteNumber(height)) continue
        heightCount += 1
        if (height < min) min = height
        if (height > max) max = height
      }
    }
    return {
      kind: 'heightmap',
      origin: Array.isArray(terrain.origin) ? [...terrain.origin] : null,
      spacing: terrain.spacing,
      rows: terrain.rows,
      cols: terrain.cols,
      heightCount,
      elevationRange: heightCount === 0 ? null : { min, max },
      text: describeTerrain(terrain),
      units: 'mm',
    }
  }
  return null
}

/** 红线 → 模型可读摘要（不给整份 polygon2d；需要点数就够了）。 */
function boundaryPayload(context) {
  const boundary = context?.siteBoundary
  if (!isRecord(boundary) || typeof boundary.objectId !== 'string') return null
  const polygon = Array.isArray(boundary.polygon2d) ? boundary.polygon2d : null
  const area = isFiniteNumber(boundary.netArea)
    ? boundary.netArea
    : polygon === null
      ? null
      : polygonArea2d(polygon)
  return {
    objectId: boundary.objectId,
    netArea: area,
    netAreaM2: squareMetersOrNull(area),
    polygonPointCount: polygon === null ? 0 : polygon.length,
    units: 'mm²',
  }
}

/** 规划控制 → 模型可读摘要。 */
function constraintsPayload(context) {
  const constraints = isRecord(context?.constraints) ? context.constraints : {}
  return {
    maxHeight: isFiniteNumber(constraints.maxHeight) ? constraints.maxHeight : null,
    maxHeightM: isFiniteNumber(constraints.maxHeight) ? round(constraints.maxHeight / 1000, 3) : null,
    setbackRules: isRecord(constraints.setbackRules) ? constraints.setbackRules : null,
    maxFar: isFiniteNumber(constraints.maxFar) ? constraints.maxFar : null,
    maxDensity: isFiniteNumber(constraints.maxDensity) ? constraints.maxDensity : null,
    units: 'mm / mm²（maxFar / maxDensity 为无量纲限值）',
  }
}

/** 场地上下文 → 模型可读摘要（get_context 与写工具共用，字段不各写一套）。 */
function contextSummary(context) {
  const occluders = Array.isArray(context.contextOccluders) ? context.contextOccluders : []
  const location = isRecord(context.location) ? context.location : {}
  return {
    location: {
      cityName: typeof location.cityName === 'string' ? location.cityName : null,
      lat: location.lat,
      lng: location.lng,
      altitude: isFiniteNumber(location.altitude) ? location.altitude : null,
      trueNorthDeg: location.trueNorthDeg,
    },
    siteBoundary: boundaryPayload(context),
    constraints: constraintsPayload(context),
    contextOccluders: {
      count: occluders.length,
      ids: [...occluders],
      note:
        '标记列表只用于展示与统计；日照分析仍然用全部场景网格做遮挡（保守），不会因为标记而漏掉遮挡。',
    },
    terrain: terrainPayload(context.terrain),
    units: '长度 mm；面积 mm²（另给 m²）',
  }
}

/**
 * 创建客户端工具描述符数组。
 *
 * @param {{
 *   session: object,
 *   state?: object | null,
 *   viewport?: object | null,
 * }} options
 */
export function createSiteClientTools(options = {}) {
  const session = options.session
  if (session === null || typeof session !== 'object') {
    throw new TypeError('createSiteClientTools 需要 site-session 实例。')
  }
  const state = options.state ?? null
  const viewport = options.viewport ?? null

  /** 写成功后同步面板共享状态（工具与面板看同一份场地快照）。 */
  function syncState(context) {
    if (state === null || typeof state.set !== 'function' || !isRecord(context)) return
    state.set({ context, cityId: cityIdOfContext(context) })
  }

  /** 一条工具：统一参数校验 + 执行体（与 cad3d / 日照同形）。 */
  const define = ({ name, title, description, parameters, impact, execute }) => ({
    name,
    namespace: 'site',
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

  return [
    define({
      name: SITE_TOOL_NAMES.getContext,
      title: '读取场地上下文',
      description:
        '读取文档里的场地上下文（`bio.site.context.v1`）：城市/经纬度/海拔/真北偏角、用地红线（objectId 与净用地面积，' +
        'mm² 与 m² 两种读数）、规划控制（控高 mm、退距规则、容积率/密度限值）、周边遮挡体标记数量、地形（基准高程或高程网格）。' +
        '口径：**Z 向上**、长度 **mm**、面积 mm²（1 m² = 1e6 mm²）。改场地前先读它；文档还没配置场地时返回可读错误。',
      parameters: {},
      impact: 'read',
      execute: async () => {
        const context = await readContext(session)
        if (context === null) {
          return fail(
            '文档还没有场地上下文：先用 site.set_location 写入经纬度与真北偏角，再绑定红线/地形。',
          )
        }
        return ok({
          ...contextSummary(context),
          note:
            '只读工具，不改文档。坐标 Z 向上，长度单位 mm；周边遮挡体是标记列表，日照分析仍用全部场景网格做遮挡。',
        })
      },
    }),
    define({
      name: SITE_TOOL_NAMES.setLocation,
      title: '设置场地位置与真北',
      description:
        '设置场地位置与真北偏角（写入文档级 SiteContext，一条 undo）。两种用法：① `city` 用城市预设（' +
        cityPresetList() +
        '）；② 不给 city，直接给 `latitude`+`longitude`（十进制度，东经/北纬为正）。' +
        '`trueNorthDeg` 是真北在图纸北（+Y）顺时针的偏角（度，输入 [-360, 360]，写入前归一化到 (-180, 180]）。' +
        '`altitude` 是海拔（m，可选）。经纬度越界（纬度 −90…90、经度 −180…180）会被**拒绝**，不静默钳制。' +
        '口径：Z 向上、长度 mm；改位置不会动红线/地形/遮挡体标记。',
      parameters: {
        city: {
          type: 'string',
          description: `城市预设 id 或中文名（${cityPresetList()}）`,
        },
        latitude: { type: 'number', description: '纬度（十进制度，北纬为正，−90…90）' },
        longitude: { type: 'number', description: '经度（十进制度，东经为正，−180…180）' },
        trueNorthDeg: {
          type: 'number',
          description: '真北在图纸北（+Y）顺时针的偏角（度，输入 [-360, 360]）',
        },
        altitude: { type: 'number', description: '海拔（m，可选，可为负）' },
      },
      impact: 'reversible',
      execute: async (args) => {
        const preset = findCityPresetByName(args.city)
        if (typeof args.city === 'string' && args.city.trim() !== '' && preset === undefined) {
          return fail(
            `没有找到城市「${args.city}」。可用预设：${cityPresetList()}；也可以直接给 latitude/longitude。`,
          )
        }
        const hasLatitude = args.latitude !== undefined
        const hasLongitude = args.longitude !== undefined
        if (preset === undefined && (!hasLatitude || !hasLongitude)) {
          return fail('需要给出城市预设 city，或者同时给 latitude 与 longitude（十进制度）。')
        }
        const latitude = hasLatitude ? args.latitude : preset.lat
        const longitude = hasLongitude ? args.longitude : preset.lng
        if (!isFiniteNumber(latitude) || latitude < -90 || latitude > 90) {
          return fail(`纬度必须落在 −90…90（收到 ${String(latitude)}）。`)
        }
        if (!isFiniteNumber(longitude) || longitude < -180 || longitude > 180) {
          return fail(`经度必须落在 −180…180（收到 ${String(longitude)}）。`)
        }
        if (args.trueNorthDeg !== undefined && !isFiniteNumber(args.trueNorthDeg)) {
          return fail('trueNorthDeg 必须是有限数（度）。')
        }
        if (args.trueNorthDeg !== undefined && (args.trueNorthDeg < -360 || args.trueNorthDeg > 360)) {
          return fail(`真北偏角必须在 [-360, 360] 内（收到 ${String(args.trueNorthDeg)}）。`)
        }
        if (args.altitude !== undefined && !isFiniteNumber(args.altitude)) {
          return fail('altitude 必须是有限数（m）。')
        }
        const base = await readContext(session)
        const usesPresetCoordinates = preset !== undefined && !hasLatitude && !hasLongitude
        /** @type {Record<string, unknown>} */
        const patch = { lat: latitude, lng: longitude }
        // 自定义经纬度必须把旧城市名清掉（否则"上海"的坐标写着广州的经纬度）。
        if (usesPresetCoordinates) patch.cityName = preset.name
        else patch.cityName = undefined
        if (args.trueNorthDeg !== undefined) patch.trueNorthDeg = args.trueNorthDeg
        else if (base === null) patch.trueNorthDeg = 0
        if (args.altitude !== undefined) patch.altitude = args.altitude
        const built = buildSiteContext(base, patch)
        if (!built.ok) {
          return fail(`场地上下文不合法：${built.errors.join('；')}`)
        }
        const written = await session.writeContext(built.value)
        if (written.ok !== true) return fail(written.message)
        syncState(written.context)
        return ok({
          ...contextSummary(written.context),
          note:
            '已写入文档（一条 undo）。Z 向上、长度 mm；经纬度越界会被拒绝而不是钳制。',
        })
      },
    }),
    define({
      name: SITE_TOOL_NAMES.bindBoundary,
      title: '绑定用地红线',
      description:
        '把一条**闭合**对象（闭合折线/闭合复合曲线/整圆/整椭圆）绑定为用地红线（`site-boundary`），' +
        '返回净用地面积（mm² 与 m²）。写路径与面板「设为红线」完全一致：对象角色 + 文档 siteBoundary ' +
        '**两次写、两条 undo**（两个端点无法合并）。对象未闭合/类型不支持/文档还没有场地上下文时返回可读错误，零写入。' +
        '口径：Z 向上、面积口径 mm²；红线的 Z 作为控高包络底面（通常 0）。',
      parameters: {
        objectId: { type: 'string', required: true, description: '文档对象的 id（闭合曲线）' },
      },
      impact: 'reversible',
      execute: async (args) => {
        const objectId = args.objectId
        if (typeof objectId !== 'string' || objectId.trim() === '') {
          return fail('objectId 必须是非空字符串。')
        }
        const result = await session.bindBoundary(objectId)
        if (result.ok !== true) return fail(result.message)
        syncState(result.context)
        const boundary = boundaryPayload(result.context)
        return ok({
          objectId,
          netArea: boundary?.netArea ?? null,
          netAreaM2: boundary?.netAreaM2 ?? null,
          polygonPointCount: boundary?.polygonPointCount ?? 0,
          undoCount: 2,
          note:
            '绑红线是两次写（对象角色 + 文档 siteBoundary），因此是两条 undo；面积按 mm² 存储，m² 只是换算读数。',
        })
      },
    }),
    define({
      name: SITE_TOOL_NAMES.generateSetback,
      title: '生成退界控制线',
      description:
        '按退距规则把已绑定的红线**向内偏置**，生成退界线（`setback` 对象）并写入 `constraints.setbackRules`。' +
        '规则三种写法可组合：`default`（默认退距，mm）、`bySide`（按方向 east/south/west/north 或按 `edge-N`）、' +
        '`byEdge`（按 1 基边序号）。优先级 `byEdge` > `bySide[edge-N]` > `bySide[方向]` > `default`；' +
        '某条边没有规则时整体失败（不默认 0）。返回退界线 id、控制线内面积（mm²/m²）、本次 undo 条数 ' +
        '（正常 2 条：脚本事务建线 + 文档规则；id 预测失败回退时 3 条）。失败时**零写入**。' +
        '口径：Z 向上、退距 mm；退界线是折线（圆弧红线按其采样多边形偏移）。',
      parameters: {
        default: { type: 'number', description: '默认退距（mm，正数）' },
        bySide: {
          type: 'object',
          description:
            '按方向或边的退距映射，例如 {"east":1000} 或 {"edge-2":2000}（方向也接受 东/南/西/北）',
        },
        byEdge: {
          type: 'object',
          description: '按 1 基边序号的退距映射，例如 {"1":1000,"3":2000}',
        },
      },
      impact: 'reversible',
      execute: async (args) => {
        const context = await readContext(session)
        if (context === null) {
          return fail('文档还没有场地上下文：先 site.set_location 并 site.bind_boundary。')
        }
        const objectId = context?.siteBoundary?.objectId
        if (typeof objectId !== 'string' || objectId === '') {
          return fail('生成退界线需要先绑定用地红线（site.bind_boundary）。')
        }
        if (args.default !== undefined && (!isFiniteNumber(args.default) || !(args.default > 0))) {
          return fail('default 必须是大于 0 的有限数（mm）。')
        }
        if (args.bySide !== undefined && !isRecord(args.bySide)) {
          return fail('bySide 必须是对象 {方向或 edge-N: 距离}。')
        }
        if (args.byEdge !== undefined && !isRecord(args.byEdge)) {
          return fail('byEdge 必须是对象 {边序号: 距离}。')
        }
        /** @type {Record<string, unknown>} */
        const rules = {}
        if (args.default !== undefined) rules.default = args.default
        if (args.bySide !== undefined) rules.bySide = args.bySide
        if (args.byEdge !== undefined) rules.byEdge = args.byEdge
        if (Object.keys(rules).length === 0) {
          return fail('至少给一个退距规则：default / bySide / byEdge。')
        }
        const result = await session.generateSetback({ objectId, rules })
        if (result.ok !== true) return fail(result.message)
        syncState(result.context)
        return ok({
          objectId: result.objectId,
          area: result.area,
          areaM2: squareMetersOrNull(result.area),
          undoCount: result.undoCount,
          warningCount: Array.isArray(result.warnings) ? result.warnings.length : 0,
          warnings: Array.isArray(result.warnings) ? result.warnings : [],
          rules: result.rules,
          note:
            '退界线已创建并写入 setbackRules；面积是控制线内面积（mm²）。退距是正数内缩，miter 尖角截断会在 warnings 里说明。',
        })
      },
    }),
    define({
      name: SITE_TOOL_NAMES.checkEnvelope,
      title: '检查控高与退界超界',
      description:
        '只读检查当前场景体块是否超出规划控高或退界控制线，返回超界 bodyId 与原因（`height` / `horizontal`）。' +
        '包络按**用地红线竖直挤出**（底面 = 红线 Z，顶面 = 底面 + maxHeight）；' +
        '水平判定优先用**退界线**（没有退界线时退回红线）。**边界点不算超界**：顶点正好落在线上、或体块顶面正好等于控高，都不报。' +
        '`maxHeight` 缺省取 `context.constraints.maxHeight`（mm）。没有视口/没有网格快照时返回 `{ok:false,error}`，**不抛异常**。' +
        '口径：Z 向上、长度 mm；只查顶点（抽稀时如实标 truncated），不查两点之间的边。',
      parameters: {
        maxHeight: {
          type: 'number',
          description: '规划控高（mm，正数）；缺省用场地上下文 constraints.maxHeight',
        },
      },
      impact: 'read',
      execute: async (args) => {
        const context = await readContext(session)
        const contextMaxHeight = context?.constraints?.maxHeight
        const maxHeight =
          args.maxHeight === undefined ? contextMaxHeight : args.maxHeight
        if (!isFiniteNumber(maxHeight) || !(maxHeight > 0)) {
          return fail(
            '没有可用的规划控高：先填写 constraints.maxHeight（mm），或在参数里给 maxHeight。',
          )
        }
        if (viewport === null || typeof viewport.sceneMesh !== 'function') {
          return fail('当前宿主没有三维视口（api.viewport.sceneMesh），无法读取体块做超界检查。')
        }
        let snapshot
        try {
          snapshot = viewport.sceneMesh()
        } catch (error) {
          return fail(
            `读取场景网格失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        if (snapshot === null || snapshot === undefined) {
          return fail('视口还没有网格快照（宿主未附着或场景未加载），无法判定超界。')
        }
        const rawPolygon = context?.siteBoundary?.polygon2d
        const polygon =
          Array.isArray(rawPolygon) &&
          rawPolygon.length >= 3 &&
          rawPolygon.every(
            (point) =>
              Array.isArray(point) &&
              point.length >= 2 &&
              isFiniteNumber(point[0]) &&
              isFiniteNumber(point[1]),
          )
            ? rawPolygon
            : null
        const result = evaluateEnvelope({ snapshot, polygon, maxHeight })
        if (result.ok !== true) return fail(result.reason)
        return ok({
          ok: result.violations.length === 0,
          maxHeight,
          horizontalChecked: result.horizontalChecked,
          bodyCount: result.bodyCount,
          checkedBodyCount: result.checkedBodyCount,
          skippedBodyCount: result.skippedBodyCount,
          truncated: result.truncated,
          violations: result.violations.map((violation) => ({
            bodyId: violation.bodyId,
            reasons: [...violation.reasons],
            maxZ: violation.maxZ,
            heightExcess: violation.heightExcess ?? null,
            outsideCount: violation.outsideCount ?? 0,
            outsideVertex: violation.outsideVertex ?? null,
            bounds: violation.bounds,
          })),
          note: result.note ?? null,
          lengthUnit: result.lengthUnit,
        })
      },
    }),
  ]
}
