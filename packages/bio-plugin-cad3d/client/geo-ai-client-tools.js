/**
 * 三维 CAD 的**客户端 AI 工具表**：把几何文档的读写入口声明成一张可调用的表，
 * 由插件在 `apply()` 时登记进应用的客户端注册表（`api.tools`），AI 助手
 * （`bio-plugin-ai`）再把这张表与服务端 `/api/tools` 合成**一张** function 表。
 *
 * ## 为什么客户端还要一张表
 *
 * 服务端已经有一张几何 AI 工具表（`examples/bio-demo-web/src/geo-api.ts` 的
 * `GEO_AI_TOOLS`，M8/P185）。两张表分工不同，不是重复：
 *
 * | | 服务端 `/api/geo/ai/*` | 客户端（这里） |
 * |---|---|---|
 * | 文档 | 服务端内存里那一份 | **用户眼前这一份** |
 * | 选择集 | 服务端保存的选中 id | 视口/面板当前选择 |
 * | 执行位置 | Node | 浏览器（`geo-session.js` → `/api/geo/*`） |
 * | 不可撤销 | 服务端 409 要求 `confirm:true` | 注册表按 `impact` 拦，AI agent 问用户 |
 *
 * 两边的工具名故意同名（`cad.*`）：服务端表与客户端表同时存在时，合并层会
 * 报“同名冲突”，但**客户端优先**（见 `bio-plugin-ai/client/tools.js`）。
 * 这是有意的：AI 面板面向的是用户眼前的文档，应当由客户端实现回答；
 * 服务端表留给无头脚本与 HTTP 调用方。若宿主没有客户端注册表（旧宿主），
 * 这张表根本不会出现，服务端那半边照常工作。
 *
 * ## 纯逻辑，可直接单测
 *
 * 本文件不 import three / DOM / fetch，也不直接读 `window`：全部副作用都经
 * `options.session`（`createGeoSession()` 的实例）发生。因此可以在 Node 里用
 * 一个假 session 断言“调了什么 API、请求体长什么样、返回值是什么”。
 *
 * ## 参数 DSL
 *
 * 参数表用 `bio-core` 的 `ParamShape`（`{type, required, description, items}`），
 * 与注册表的 `argsJsonSchema` 投影规则一致，**不手写 JSON Schema**。但本文件
 * 不 import `@zhuoju36/bio-core`：`bio-plugin-cad3d` 的客户端模块由服务端原样
 * 下发，包依赖里没有 `bio-core`，import 它会让浏览器解析失败。参数校验因此用
 * 下面的小校验器，语义与 `runTool` 一致：缺参数/坏类型返回**问题清单**，不抛异常。
 *
 * ## handler 返回约定（与 `ClientToolDescriptor` 一致）
 *
 *  - 成功：`{ ok: true, value: {...} }`（只回模型需要的摘要，不回整份文档）；
 *  - 参数/语义错误：`{ ok: false, error: '可操作中文', issues?: [...] }`；
 *  - 服务端失败：把 `geo-session` 的 `message` **原文透传**，不改写成“操作失败”。
 *
 * ## 一条 undo
 *
 * 所有创建都走 `session.createBatch()` / `session.create()`：端点先建、曲线/面
 * 在同一次批量请求里引用它们，服务端把整批写成**一条 undo**。批量创建无法预知
 * 服务端分配的 id，因此这里按文档的 `counters` 试算 id——与服务端
 * `aiCreate` 的 `aiIdPlanner` 同一套规则（`pt-N`/`cv-N`/`sf-N` 取自计数器）。
 * 试算只用于“同一批里互相引用”；若期间文档被别处改过，服务端会以 422
 * “引用不存在”原文拒绝，不会静默建出一条指向错点的线。
 *
 * ## 阶段 1（P194）：曲线编辑 / 变换 / 图层 / 选择
 *
 * 工具表从 10 条扩到 29 条，新增的四组都**复用现有会话 API 与纯函数**，不重写
 * 业务：
 *  - 曲线：`geo-commands.js` 的 `curveEditUnavailableReason` / `joinPolylines` /
 *    `buildSplitPayloads` / `projectToCurveTarget` / `buildProjectPointPayload` /
 *    `buildIntersectionPointPayloads` / `buildJoinScriptActions`；
 *  - 内核：`geo-curve-session.js` 的 `intersectObjects` / `projectPointToCurve`
 *    （经 `options.curveSession` 注入，Node 单测用假会话断言调用参数）；
 *  - 变换：`geo-transform.js` 的 `buildTransformPatches` / `buildCopyPayload`；
 *  - 图层：`geo-session.js` 的 `createLayer/updateLayer/deleteLayer/setCurrentLayer/
 *    assignLayer`，读侧复用 `geo-model.js` 的 `layerRows`。
 *
 * 两组“按 id 点名”的工具（曲线编辑、变换）把 id 临时拼成一次选择快照，交给
 * 命令层同一份可用性判定——这样“AI 能不能做”和“按钮能不能点”不会给出两种答案。
 *
 * 图层删除标 `reversible`：服务端删除图层也是可 undo 的写事务（与删除对象不同），
 * 因此不能借用 `cad.delete_objects` 的 `irreversible`。当前层/最后层/在用层的
 * 拒绝文案由服务端给出，这里**原文透传**，不改写成泛泛的“删除失败”。
 */

import {
  buildIntersectionPointPayloads,
  buildJoinScriptActions,
  buildProjectPointPayload,
  buildSplitPayloads,
  curveEditUnavailableReason,
  findCoincidentPoint,
  joinPolylines,
  joinUnavailableReason,
  projectToCurveTarget,
} from './geo-commands.js'
import {
  GEO_KIND_LABELS,
  effectiveGeoStyle,
  findObject as findGeoObject,
  layerRows,
} from './geo-model.js'
import {
  buildCopyPayload,
  buildTransformPatches,
  selectionCenter,
} from './geo-transform.js'

/**
 * 参数：三维坐标。只声明形状；长度=3 与有限数由 handler 再判（ParamShape
 * 没有 `minItems`/`maxItems`，在 DSL 里硬塞一个近似字段只会制造两份真相）。
 */
const vec3 = (description) => ({
  type: 'array',
  items: { type: 'number' },
  description,
})

/**
 * `cad.create_line` 的端点参数：参数表按数组声明，但 handler 也接受已有点 id。
 *
 * ParamShape 没有 union 类型，而服务端契约（`GEO_AI_TOOLS`）确实允许
 * `start`/`end` 是 `[x,y,z]` 或 `pt-N`。这里保留数组声明（模型侧看到的是
 * 坐标，符合"让模型先建点"的推荐路径），再用 `acceptsId` 让本文件的校验器
 * 放行字符串；`argsJsonSchema` 不读这个扩展字段，投影仍是数组。
 */
const pointRef = (description) => ({
  type: 'array',
  items: { type: 'number' },
  acceptsId: true,
  description,
})

/** 目标图层。 */
const layerRef = {
  type: 'string',
  description: '目标图层 id；缺省 = 当前图层。服务端只允许写入当前图层（见 handler 说明）。',
}

/** 对象是否是普通记录（与注册表同口径）。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 对象是否是一条可引用的点定义。 */
function isPointObject(object) {
  return isRecord(object) && object.kind === 'point' && typeof object.id === 'string'
}

/**
 * 参数校验：缺必填、类型不对都变成问题清单。
 *
 * 只校验声明过的字段，未声明的键忽略——与 `bio-core` 的 `validateArgs`
 * 和注册表投影的 `additionalProperties: true` 同口径。
 */
function validateArgsShape(parameters, args) {
  if (!isRecord(args)) return ['参数必须是 JSON 对象']
  const issues = []
  for (const [key, spec] of Object.entries(parameters)) {
    const present = Object.hasOwn(args, key) && args[key] !== undefined
    if (!present) {
      if (spec.required === true) issues.push(`${key}：必填`)
      continue
    }
    validateSpec(key, args[key], spec, issues)
  }
  return issues
}

function validateSpec(path, value, spec, issues) {
  if (!isRecord(spec)) return
  switch (spec.type) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push(`${path}：应为有限数字`)
      }
      return
    case 'string':
      if (typeof value !== 'string' || value.trim() === '') {
        issues.push(`${path}：应为非空字符串`)
      }
      return
    case 'boolean':
      if (typeof value !== 'boolean') issues.push(`${path}：应为布尔值`)
      return
    case 'array':
      // `acceptsId`：数组参数也接受已有点 id（ParamShape 无 union，见 pointRef）。
      if (spec.acceptsId === true && typeof value === 'string' && value !== '') return
      if (!Array.isArray(value)) {
        issues.push(`${path}：应为数组`)
        return
      }
      value.forEach((item, index) => validateSpec(`${path}[${index}]`, item, spec.items, issues))
      return
    case 'object': {
      if (!isRecord(value)) {
        issues.push(`${path}：应为对象`)
        return
      }
      const properties = isRecord(spec.properties) ? spec.properties : {}
      for (const [key, child] of Object.entries(properties)) {
        const present = Object.hasOwn(value, key) && value[key] !== undefined
        if (!present) {
          if (child.required === true) issues.push(`${path}.${key}：必填`)
          continue
        }
        validateSpec(`${path}.${key}`, value[key], child, issues)
      }
      return
    }
    default:
      return
  }
}

/** 成功结果。 */
function ok(value) {
  return { ok: true, value }
}

/** 失败结果；`issues` 只在“参数/语义可逐条修正”时给。 */
function fail(error, issues) {
  return issues === undefined || issues.length === 0
    ? { ok: false, error }
    : { ok: false, error, issues }
}

/** 读会话快照；没有会话/读失败都按“未就绪”处理，不抛给模型循环。 */
function stateOf(session) {
  if (session === null || session === undefined) return null
  if (typeof session.getState !== 'function') return null
  try {
    const state = session.getState()
    return isRecord(state) ? state : null
  } catch {
    return null
  }
}

/**
 * 取已加载的文档；没有就返回可操作错误。
 *
 * 写操作在 `geo-session` 里也会拒绝并给 `geo-not-loaded`，这里提前拦一次是为了
 * 让错误文案对模型更直接（“先打开/新建一份几何文档”），而不是一串英文码。
 */
function requireDocument(session) {
  const state = stateOf(session)
  if (state === null) {
    return { error: '几何会话尚未就绪：三维视口还在加载，请稍后重试。' }
  }
  if (state.loaded !== true || !isRecord(state.document)) {
    return { error: '几何文档尚未加载：请先打开或新建一份几何文档，再重试。' }
  }
  return { state, document: state.document }
}

/** 文档里的对象数组（坏文档按空数组，不抛）。 */
function objectsOf(document) {
  return Array.isArray(document.objects) ? document.objects : []
}

/**
 * 对象摘要：id/kind/layerId + 可选名称。
 *
 * 刻意不回整份定义——列表工具要回答的是“有哪些 id 可以引用”，
 * 几何细节应当读文档本身，不占模型的上下文。
 */
function objectSummary(object) {
  const summary = {
    id: object.id,
    kind: object.kind,
    layerId: object.layerId,
  }
  const name = isRecord(object.style) && typeof object.style.name === 'string' ? object.style.name : ''
  if (name !== '') summary.name = name
  return summary
}

/** 文档里按 id 找对象。 */
function findObject(document, id) {
  return objectsOf(document).find((object) => isRecord(object) && object.id === id)
}

/** 地址文本：[x, y, z]；坏值原样 JSON。 */
function formatVec(value) {
  if (!Array.isArray(value) || value.length !== 3) return JSON.stringify(value)
  return `[${value.map((item) => (typeof item === 'number' ? item : String(item))).join(', ')}]`
}

/** 三维坐标：必须是 3 个有限数字。 */
function parseVec3(value) {
  if (!Array.isArray(value) || value.length !== 3) {
    return { error: `应为 [x, y, z] 三个数字，收到 ${formatVec(value)}` }
  }
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      return { error: `坐标必须是有限数字，收到 ${formatVec(value)}` }
    }
  }
  return { value: [value[0], value[1], value[2]] }
}

/** id 数组：非空、元素非空字符串。 */
function parseIds(value, field, label) {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `${field} 必须是非空的${label}数组。` }
  }
  for (const id of value) {
    if (typeof id !== 'string' || id.trim() === '') {
      return { error: `${field} 的每一项都必须是${label}字符串，收到 ${JSON.stringify(id)}。` }
    }
  }
  return { value: [...value] }
}

/**
 * 服务端写入只允许进入**当前图层**（`/api/geo/objects*` 明确拒绝 `layerId`）。
 *
 * 客户端工具的 `layerId` 参数因此只能“点名当前图层”；点名别的层时给可操作
 * 错误，而不是静默忽略——后者会让模型以为“建到了 A 层”，实际进了 B 层。
 */
function checkLayer(document, layerId) {
  if (layerId === undefined) return null
  const layers = Array.isArray(document.layers) ? document.layers : []
  const layer = layers.find((entry) => isRecord(entry) && entry.id === layerId)
  if (layer === undefined) {
    const available = layers
      .filter((entry) => isRecord(entry) && typeof entry.id === 'string')
      .map((entry) => entry.id)
      .join('、')
    return `图层 ${layerId} 不存在；可用图层：${available === '' ? '（无）' : available}。`
  }
  const currentId =
    typeof document.currentLayerId === 'string' && document.currentLayerId !== ''
      ? document.currentLayerId
      : null
  if (currentId !== null && layerId !== currentId) {
    return (
      `服务端契约规定新对象一律进入当前图层（${currentId}），不能直接写入 ${layerId}；` +
      `请先切换当前图层，或不传 layerId。`
    )
  }
  return null
}

/* ───────────────────────── 批量创建时的 id 试算 ───────────────────────── */

/**
 * 各 kind 的 id 前缀与计数器字段（与 `bio-geo/src/query.ts` 的
 * `ID_PREFIX`/`COUNTER_FIELD` 同一套规则，只列本文件用得到的 kind）。
 */
const ID_RULES = Object.freeze({
  point: { prefix: 'pt', field: 'point' },
  line: { prefix: 'cv', field: 'curve' },
  circle: { prefix: 'cv', field: 'curve' },
  arc: { prefix: 'cv', field: 'curve' },
  ellipse: { prefix: 'cv', field: 'curve' },
  spline: { prefix: 'cv', field: 'curve' },
  'extrude-surface': { prefix: 'sf', field: 'surface' },
})

/** 文档计数器副本；缺字段按 0（坏文档也不让试算崩）。 */
function countersOf(document) {
  const counters = isRecord(document.counters) ? document.counters : {}
  return {
    point: Number.isInteger(counters.point) && counters.point >= 0 ? counters.point : 0,
    curve: Number.isInteger(counters.curve) && counters.curve >= 0 ? counters.curve : 0,
    surface: Number.isInteger(counters.surface) && counters.surface >= 0 ? counters.surface : 0,
    mesh: Number.isInteger(counters.mesh) && counters.mesh >= 0 ? counters.mesh : 0,
    layer: Number.isInteger(counters.layer) && counters.layer >= 0 ? counters.layer : 0,
  }
}

/** 造一个“按批内顺序试算 id”的规划器（与服务端 `aiIdPlanner` 同规则）。 */
function createIdPlanner(document) {
  const counters = countersOf(document)
  return {
    reserve(kind) {
      const rule = ID_RULES[kind]
      counters[rule.field] += 1
      return `${rule.prefix}-${counters[rule.field]}`
    },
  }
}

/* ───────────────────────────── 各工具的执行体 ───────────────────────────── */

/** 写操作共用的返回摘要：新建 id + 版本/历史（不回整份文档）。 */
function changeValue(document, history, ids, extra) {
  const value = {
    ids,
    created: ids.length,
    history: isRecord(history) ? { ...history } : { canUndo: false, canRedo: false, depth: 0 },
    ...(extra === undefined ? {} : extra),
  }
  // 版本只在真的读到时才写：凭空补一个 undefined 字段会让“没有文档”和
  // “版本未知”在序列化后长得一样。
  if (isRecord(document) && document.version !== undefined) value.version = document.version
  return value
}

/** 服务端失败 → 原文透传（`geo-session` 的 `message` 已经是可读中文）。 */
function passthrough(result) {
  return fail(typeof result.message === 'string' && result.message !== '' ? result.message : '几何请求失败。')
}

function getState(session) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { state, document } = loaded
  const byKind = {}
  for (const object of objectsOf(document)) {
    if (!isRecord(object) || typeof object.kind !== 'string') continue
    byKind[object.kind] = (byKind[object.kind] ?? 0) + 1
  }
  const layers = (Array.isArray(document.layers) ? document.layers : [])
    .filter((layer) => isRecord(layer) && typeof layer.id === 'string')
    .map((layer) => ({
      id: layer.id,
      name: typeof layer.name === 'string' ? layer.name : '',
      visible: layer.visible !== false,
      locked: layer.locked === true,
      order: Number.isInteger(layer.order) ? layer.order : 0,
    }))
  return ok({
    loaded: true,
    version: document.version,
    units: document.units,
    objectCount: objectsOf(document).length,
    byKind,
    layers,
    currentLayerId:
      typeof document.currentLayerId === 'string' ? document.currentLayerId : null,
    selectedIds: Array.isArray(state.selectedIds) ? [...state.selectedIds] : [],
    selectedId:
      typeof state.selectedId === 'string'
        ? state.selectedId
        : Array.isArray(state.selectedIds) && state.selectedIds.length > 0
          ? state.selectedIds[0]
          : null,
    history: isRecord(state.history) ? { ...state.history } : { canUndo: false, canRedo: false, depth: 0 },
  })
}

function listObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const kind = args.kind
  if (kind !== undefined) {
    // 用静态 kind 清单而不是“当前文档里出现过的 kind”：空文档里按 point 过滤
    // 应当返回 count=0，而不是“类型不存在”这种误导性错误（与服务端
    // `aiListObjects` 的 GEO_OBJECT_KINDS 同口径）。
    const known = Object.keys(GEO_KIND_LABELS)
    if (typeof kind !== 'string' || !known.includes(kind)) {
      return fail(
        `kind=${JSON.stringify(kind)} 不是已知对象类型；可用类型：${known.join('、')}。`,
      )
    }
  }
  const objects = objectsOf(document)
    .filter((object) => isRecord(object) && (kind === undefined || object.kind === kind))
    .map(objectSummary)
  return ok({ count: objects.length, objects })
}

function readSelection(session, selectionGetter) {
  const state = stateOf(session)
  const selected = typeof selectionGetter === 'function' ? selectionGetter() : state?.selectedIds
  const ids = Array.isArray(selected)
    ? selected.filter((id) => typeof id === 'string' && id !== '')
    : []
  const document = isRecord(state?.document) ? state.document : null
  const objects =
    document === null
      ? []
      : ids
          .map((id) => findObject(document, id))
          .filter((object) => object !== undefined)
          .map(objectSummary)
  return ok({ count: ids.length, ids: [...ids], objects })
}

async function createPoint(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const point = parseVec3(args.point)
  if (point.error !== undefined) return fail(`point ${point.error}。`, ['point：应为 [x, y, z]'])
  const layerIssue = checkLayer(loaded.document, args.layerId)
  if (layerIssue !== null) return fail(layerIssue, ['layerId：不是当前图层'])

  const result = await session.createBatch([{ kind: 'point', point: point.value }])
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.ids ?? []))
}

async function createLine(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const layerIssue = checkLayer(document, args.layerId)
  if (layerIssue !== null) return fail(layerIssue, ['layerId：不是当前图层'])

  const startIsId = typeof args.start === 'string' && args.start !== ''
  const endIsId = typeof args.end === 'string' && args.end !== ''
  // 两个端点必须同形（都坐标或都 id）：混着传时“哪一端是坐标”没有唯一解释，
  // 与服务端 `aiCreateLine` 同口径，直接给可操作错误。
  if (startIsId !== endIsId) {
    return fail(
      'start/end 必须同时是坐标 [x,y,z]，或同时是已有点 id（如 pt-1）；不能一端坐标一端 id。',
      ['start/end：形状不一致'],
    )
  }

  if (startIsId && endIsId) {
    const ids = [args.start, args.end]
    for (const id of ids) {
      const object = findObject(document, id)
      if (object === undefined) {
        return fail(`端点引用的对象 ${id} 不存在；请先创建点，或直接传坐标。`, [
          `start/end：${id} 不存在`,
        ])
      }
      if (!isPointObject(object)) {
        return fail(`端点引用的 ${id} 是 ${object.kind}，不是点对象。`, [
          `start/end：${id} 不是点`,
        ])
      }
    }
    const result = await session.create({ kind: 'line', start: args.start, end: args.end })
    if (result?.ok !== true) return passthrough(result ?? {})
    return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
  }

  const start = parseVec3(args.start)
  if (start.error !== undefined) return fail(`start ${start.error}。`, ['start：应为 [x, y, z]'])
  const end = parseVec3(args.end)
  if (end.error !== undefined) return fail(`end ${end.error}。`, ['end：应为 [x, y, z]'])

  // 一条批量：两个端点 + 一条线；线引用批内试算的端点 id，服务端一次写入。
  const planner = createIdPlanner(document)
  const startId = planner.reserve('point')
  const endId = planner.reserve('point')
  planner.reserve('line')
  const result = await session.createBatch([
    { kind: 'point', point: start.value },
    { kind: 'point', point: end.value },
    { kind: 'line', start: startId, end: endId },
  ])
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.ids ?? []))
}

async function createCircle(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const layerIssue = checkLayer(document, args.layerId)
  if (layerIssue !== null) return fail(layerIssue, ['layerId：不是当前图层'])

  const center = parseVec3(args.center)
  if (center.error !== undefined) return fail(`center ${center.error}。`, ['center：应为 [x, y, z]'])
  const radius = args.radius
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
    return fail(`radius 必须是大于 0 的有限数字（米），收到 ${JSON.stringify(radius)}。`, [
      'radius：应 > 0',
    ])
  }
  let normal = [0, 0, 1]
  if (args.normal !== undefined) {
    const parsed = parseVec3(args.normal)
    if (parsed.error !== undefined) return fail(`normal ${parsed.error}。`, ['normal：应为 [x, y, z]'])
    // 零向量没有平面方向；服务端会以校验失败拒绝，这里给出更直白的错误。
    if (parsed.value.every((item) => item === 0)) {
      return fail('normal 不能是零向量 [0, 0, 0]；缺省为 [0, 0, 1]。', ['normal：不能为零向量'])
    }
    normal = parsed.value
  }

  const planner = createIdPlanner(document)
  const centerId = planner.reserve('point')
  planner.reserve('circle')
  const result = await session.createBatch([
    { kind: 'point', point: center.value },
    { kind: 'circle', center: centerId, normal, radius },
  ])
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.ids ?? []))
}

async function createSpline(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const layerIssue = checkLayer(document, args.layerId)
  if (layerIssue !== null) return fail(layerIssue, ['layerId：不是当前图层'])

  const points = []
  const issues = []
  args.fitPoints.forEach((value, index) => {
    const parsed = parseVec3(value)
    if (parsed.error !== undefined) issues.push(`fitPoints[${index}]：${parsed.error}`)
    else points.push(parsed.value)
  })
  if (issues.length > 0) {
    return fail(`fitPoints 有 ${issues.length} 个坐标不合法：${issues.join('；')}。`, issues)
  }
  if (points.length < 2) {
    return fail('fitPoints 至少需要 2 个坐标，才能定义一条样条。', ['fitPoints：至少 2 个点'])
  }

  const planner = createIdPlanner(document)
  const fitIds = points.map(() => planner.reserve('point'))
  planner.reserve('spline')
  const specs = points.map((point) => ({ kind: 'point', point }))
  specs.push({ kind: 'spline', fitPoints: fitIds, closed: args.closed === true })
  const result = await session.createBatch(specs)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.ids ?? []))
}

async function createExtrudeSurface(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded

  const profile = parseIds(args.profile, 'profile', '点 id')
  if (profile.error !== undefined) return fail(profile.error, ['profile：应为点 id 数组'])
  if (profile.value.length < 3) {
    return fail('profile 至少需要 3 个点 id（闭合轮廓），当前只有 ' + `${profile.value.length} 个。`, [
      'profile：至少 3 个点',
    ])
  }
  if (new Set(profile.value).size !== profile.value.length) {
    return fail('profile 里的点 id 有重复；闭合轮廓的点必须互不重复。', ['profile：id 重复'])
  }
  const issues = []
  for (const id of profile.value) {
    const object = findObject(document, id)
    if (object === undefined) issues.push(`profile：引用的对象 ${id} 不存在`)
    else if (!isPointObject(object)) issues.push(`profile：${id} 是 ${object.kind}，不是点对象`)
  }
  if (issues.length > 0) return fail(`${issues.join('；')}。请先创建这些点，再建拉伸面。`, issues)

  const vector = parseVec3(args.vector)
  if (vector.error !== undefined) {
    return fail(`vector ${vector.error}。`, ['vector：应为 [x, y, z]'])
  }
  if (vector.value.every((item) => item === 0)) {
    return fail('vector 不能是零向量 [0, 0, 0]；拉伸方向与长度都由它表达。', [
      'vector：不能为零向量',
    ])
  }

  const result = await session.create({
    kind: 'extrude-surface',
    profile: profile.value,
    vector: vector.value,
  })
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
}

/**
 * 删除对象（`impact: 'irreversible'`）。
 *
 * handler **看不到** `execution.confirmed`——注册表只把 args 交给 handler，
 * 确认闸门在注册表/AI agent：`impact: 'irreversible'` 的调用未带
 * `{ confirmed: true }` 时注册表直接拒绝，问过用户后才重试到这里。
 * 因此这里只管删，并把服务端结果（含被引用 409 的原文）透传。
 *
 * 走 `session.script([{op:'delete', ids}])` 而不是逐个 `remove`：整批一条 undo，
 * 且同一批内互相引用（点+线）可以一起删，不会被“仍被引用”误挡。
 */
async function deleteObjects(session, notify, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])

  const result = await session.script([{ op: 'delete', ids: ids.value }])
  if (result?.ok !== true) return passthrough(result ?? {})
  const action = Array.isArray(result.results) ? result.results[0] : undefined
  const deleted =
    isRecord(action) && Array.isArray(action.ids) && action.ids.length > 0
      ? action.ids
      : ids.value
  notify?.(`已删除 ${deleted.length} 个几何对象。`, 'info')
  const value = {
    deleted,
    count: deleted.length,
    history: isRecord(result.history) ? { ...result.history } : { canUndo: false, canRedo: false, depth: 0 },
  }
  if (isRecord(result.document) && result.document.version !== undefined) {
    value.version = result.document.version
  }
  return ok(value)
}

async function runScript(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  if (args.actions.length === 0) {
    return fail('actions 不能是空数组；脚本至少需要一个 create/update/delete 动作。', [
      'actions：至少 1 个动作',
    ])
  }
  const result = await session.script(args.actions)
  if (result?.ok !== true) return passthrough(result ?? {})
  const value = {
    ids: Array.isArray(result.ids) ? [...result.ids] : [],
    results: Array.isArray(result.results) ? result.results : [],
    history: isRecord(result.history) ? { ...result.history } : { canUndo: false, canRedo: false, depth: 0 },
  }
  if (isRecord(result.document) && result.document.version !== undefined) {
    value.version = result.document.version
  }
  return ok(value)
}

/* ───────────────────── 阶段 1：曲线编辑 / 变换 / 图层（P194） ───────────────────── */

/** 会话快照里的历史；没有会话/坏快照时给空历史（与 `geo-session` 同形）。 */
function currentHistory(session) {
  const state = stateOf(session)
  return isRecord(state?.history)
    ? { ...state.history }
    : { canUndo: false, canRedo: false, depth: 0 }
}

/**
 * 把“按 id 点名”的一组对象拼成一次选择快照，交给命令层同一份可用性判定。
 *
 * 曲线编辑 / 变换的 UI 命令都以“当前选择”为输入；AI 工具按 id 点名。临时拼
 * 快照而不是复制一套 kind/锁定/内核判断，保证“AI 能不能做”与“按钮能不能点”
 * 不会给出两种答案。快照只读，不写回会话。
 */
function selectionState(document, ids) {
  return {
    loaded: true,
    busy: false,
    document,
    selectedIds: [...ids],
    selectedId: ids[0] ?? null,
    selectedLayerId: null,
  }
}

/** 按 id 找对象；找不到给可操作错误，不伪造。 */
function requireObject(document, id) {
  const object = findGeoObject(document, id)
  if (object === undefined) {
    return { error: `未找到几何对象 ${id}；请先用 cad.list_objects 查看可用 id。` }
  }
  return { object }
}

/**
 * 曲线编辑目标：存在性 + 命令层可用性（是否曲线、是否锁定、能否进内核）。
 *
 * `mode` 与 `curveEditUnavailableReason` 同口径：'offset' / 'trim' / 'split' /
 * 'intersect'。offset 还会检查基础曲线是不是圆/弧/椭圆（样条不支持）。
 */
function requireCurveTarget(document, id, mode) {
  const found = requireObject(document, id)
  if (found.error !== undefined) return found
  const reason = curveEditUnavailableReason(selectionState(document, [id]), 1, mode)
  return reason === null ? found : { error: reason }
}

/** 三点弧：坐标与点 id 两种形式不能混用（与 cad.create_line 同口径）。 */
async function createArc(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const fields = ['start', 'through', 'end']
  const forms = fields.map((field) =>
    typeof args[field] === 'string' && args[field] !== '' ? 'id' : 'point',
  )
  if (new Set(forms).size !== 1) {
    return fail(
      'start/through/end 必须同时是坐标 [x,y,z]，或同时是已有点 id（如 pt-1）；不能混用。',
      ['start/through/end：形状不一致'],
    )
  }

  if (forms[0] === 'id') {
    const ids = fields.map((field) => args[field])
    const issues = []
    for (const id of ids) {
      const found = requireObject(document, id)
      if (found.error !== undefined) issues.push(found.error)
      else if (!isPointObject(found.object)) {
        issues.push(`引用的 ${id} 是 ${found.object.kind}，不是点对象。`)
      }
    }
    if (issues.length > 0) return fail(`${issues.join('；')}请先创建这三个点。`, issues)
    const result = await session.create({
      kind: 'arc',
      start: ids[0],
      through: ids[1],
      end: ids[2],
    })
    if (result?.ok !== true) return passthrough(result ?? {})
    return ok(
      changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]),
    )
  }

  const points = []
  const issues = []
  fields.forEach((field, index) => {
    const parsed = parseVec3(args[field])
    if (parsed.error !== undefined) issues.push(`${field}：${parsed.error}`)
    else points[index] = parsed.value
  })
  if (issues.length > 0) return fail(`三点弧的坐标不合法：${issues.join('；')}。`, issues)

  const planner = createIdPlanner(document)
  const pointIds = points.map(() => planner.reserve('point'))
  planner.reserve('arc')
  const result = await session.createBatch([
    ...points.map((point) => ({ kind: 'point', point })),
    { kind: 'arc', start: pointIds[0], through: pointIds[1], end: pointIds[2] },
  ])
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.ids ?? []))
}

/** 椭圆：中心坐标会自动建点；rotation 输入用度，文档/服务端存弧度。 */
async function createEllipse(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded

  const majorRadius = args.majorRadius
  const minorRadius = args.minorRadius
  if (typeof majorRadius !== 'number' || !Number.isFinite(majorRadius) || majorRadius <= 0) {
    return fail(`majorRadius 必须是大于 0 的有限数字（米），收到 ${JSON.stringify(majorRadius)}。`, [
      'majorRadius：应 > 0',
    ])
  }
  if (typeof minorRadius !== 'number' || !Number.isFinite(minorRadius) || minorRadius <= 0) {
    return fail(`minorRadius 必须是大于 0 的有限数字（米），收到 ${JSON.stringify(minorRadius)}。`, [
      'minorRadius：应 > 0',
    ])
  }
  // 与「创建椭圆」对话框、服务端校验同一口径：长短轴写反了在客户端先拦下。
  if (majorRadius < minorRadius) {
    return fail('majorRadius 必须大于等于 minorRadius（长短轴写反了）。', [
      'majorRadius：应 ≥ minorRadius',
    ])
  }

  let normal = [0, 0, 1]
  if (args.normal !== undefined) {
    const parsed = parseVec3(args.normal)
    if (parsed.error !== undefined) return fail(`normal ${parsed.error}。`, ['normal：应为 [x, y, z]'])
    if (parsed.value.every((item) => item === 0)) {
      return fail('normal 不能是零向量 [0, 0, 0]；缺省为 [0, 0, 1]。', ['normal：不能为零向量'])
    }
    normal = parsed.value
  }
  let rotation = 0
  if (args.rotation !== undefined) {
    if (typeof args.rotation !== 'number' || !Number.isFinite(args.rotation)) {
      return fail(`rotation 必须是有限数字（度），收到 ${JSON.stringify(args.rotation)}。`, [
        'rotation：应为有限数字',
      ])
    }
    rotation = (args.rotation * Math.PI) / 180
  }

  const centerIsId = typeof args.center === 'string' && args.center !== ''
  if (centerIsId) {
    const found = requireObject(document, args.center)
    if (found.error !== undefined) return fail(found.error, ['center：引用的点不存在'])
    if (!isPointObject(found.object)) {
      return fail(`center 引用的 ${args.center} 是 ${found.object.kind}，不是点对象。`, [
        'center：不是点',
      ])
    }
    const result = await session.create({
      kind: 'ellipse',
      center: args.center,
      normal,
      majorRadius,
      minorRadius,
      rotation,
    })
    if (result?.ok !== true) return passthrough(result ?? {})
    return ok(
      changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]),
    )
  }

  const center = parseVec3(args.center)
  if (center.error !== undefined) return fail(`center ${center.error}。`, ['center：应为 [x, y, z]'])
  const planner = createIdPlanner(document)
  const centerId = planner.reserve('point')
  planner.reserve('ellipse')
  const result = await session.createBatch([
    { kind: 'point', point: center.value },
    {
      kind: 'ellipse',
      center: centerId,
      normal,
      majorRadius,
      minorRadius,
      rotation,
    },
  ])
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.ids ?? []))
}

/** 偏移圆/弧/椭圆（含其修剪/偏移结果）；样条/直线/折线不支持。 */
async function offsetCurve(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const target = requireCurveTarget(document, args.id, 'offset')
  if (target.error !== undefined) return fail(target.error, [`id：${args.id} 不能偏移`])
  const distance = args.distance
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance === 0) {
    return fail(`distance 必须是非零有限数字（米，正=外扩、负=内缩），收到 ${JSON.stringify(distance)}。`, [
      'distance：应非零',
    ])
  }
  const result = await session.create({
    kind: 'offset-curve',
    source: args.id,
    distance,
  })
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, result.id === undefined ? [] : [result.id], {
      source: args.id,
      distance,
    }),
  )
}

/** 修剪曲线：归一化区间 0..1，start < end；源曲线不被修改。 */
async function trimCurve(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const target = requireCurveTarget(document, args.id, 'trim')
  if (target.error !== undefined) return fail(target.error, [`id：${args.id} 不能修剪`])

  const start = args.start
  const end = args.end
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start > 1) {
    return fail(`start 必须是 0..1 的归一化参数（0 是曲线起点），收到 ${JSON.stringify(start)}。`, [
      'start：应在 0..1',
    ])
  }
  if (typeof end !== 'number' || !Number.isFinite(end) || end < 0 || end > 1) {
    return fail(`end 必须是 0..1 的归一化参数（1 是曲线终点），收到 ${JSON.stringify(end)}。`, [
      'end：应在 0..1',
    ])
  }
  if (!(end > start)) {
    return fail(`end 必须大于 start（当前 start=${start}、end=${end}）。`, ['end：应大于 start'])
  }

  const result = await session.create({
    kind: 'trimmed-curve',
    source: args.id,
    start,
    end,
  })
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, result.id === undefined ? [] : [result.id], {
      source: args.id,
      interval: [start, end],
    }),
  )
}

/** 分割曲线：N 个内部分割点 → N+1 段 trimmed-curve，批量一条 undo。 */
async function splitCurve(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const target = requireCurveTarget(document, args.id, 'split')
  if (target.error !== undefined) return fail(target.error, [`id：${args.id} 不能分割`])

  const built = buildSplitPayloads(args.id, args.parameters)
  if (!built.ok) return fail(built.message, ['parameters：应为 (0,1) 内的内部分割点'])
  const result = await session.createBatch(built.payloads)
  if (result?.ok !== true) return passthrough(result ?? {})
  const ids = Array.isArray(result.ids) ? result.ids : []
  return ok(
    changeValue(result.document, result.history, ids, {
      source: args.id,
      segments: built.payloads.length,
    }),
  )
}

/** 连接直线/多段线：纯函数排链 → 同一条脚本事务建 polyline 并删源线。 */
async function joinCurves(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  if (ids.value.length < 2) {
    return fail(`连接至少需要 2 条直线/多段线（当前 ${ids.value.length} 个）。`, ['ids：至少 2 个'])
  }
  const issues = []
  for (const id of ids.value) {
    const found = requireObject(document, id)
    if (found.error !== undefined) issues.push(found.error)
  }
  if (issues.length > 0) return fail(issues.join('；'), issues)

  const reason = joinUnavailableReason(selectionState(document, ids.value))
  if (reason !== null) return fail(reason)
  const sources = ids.value.map((id) => findGeoObject(document, id))
  const joined = joinPolylines(sources, objectsOf(document))
  if (!joined.ok) return fail(joined.message)
  const scripted = buildJoinScriptActions(joined, ids.value)
  if (!scripted.ok) return fail(scripted.message)
  // 先建后删同一事务：任一步失败整段回滚，不会留下“线删了、折线没建”的半成品。
  const result = await session.script(scripted.actions)
  if (result?.ok !== true) return passthrough(result ?? {})
  const created = Array.isArray(result.ids) ? result.ids : []
  return ok(
    changeValue(result.document, result.history, created, {
      id: created[0] ?? null,
      sourceIds: [...ids.value],
      pointIds: [...joined.pointIds],
      closed: joined.closed === true,
    }),
  )
}

/** 点到曲线投影：内核最近点 → 与已有点重合（<1e-6）时不新增。 */
async function projectPoint(session, curveSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  if (args.pointId === args.curveId) {
    return fail('pointId 与 curveId 不能是同一个对象：投影需要 1 个点和 1 条曲线。', [
      'pointId/curveId：不能相同',
    ])
  }
  const pointExists = requireObject(document, args.pointId)
  if (pointExists.error !== undefined) return fail(pointExists.error, ['pointId：对象不存在'])
  if (!isPointObject(pointExists.object)) {
    return fail(`pointId 引用的 ${args.pointId} 是 ${pointExists.object.kind}，不是点对象。`, [
      'pointId：不是点',
    ])
  }
  const curveExists = requireObject(document, args.curveId)
  if (curveExists.error !== undefined) return fail(curveExists.error, ['curveId：对象不存在'])

  const target = projectToCurveTarget(selectionState(document, [args.pointId, args.curveId]))
  if (!target.ok) return fail(target.message)
  if (curveSession === null || typeof curveSession.projectPointToCurve !== 'function') {
    return fail('曲线内核会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const coordinates = parseVec3(target.point.point)
  if (coordinates.error !== undefined) {
    return fail(`点 ${args.pointId} 的坐标无效：${coordinates.error}。`)
  }

  // 内核会话的“当前文档”由订阅对账更新；AI 调用可能紧跟 load() 之后，这里
  // 显式同步一次（签名相同 = 零请求），避免首次投影读到“文档未加载”。
  if (typeof curveSession.sync === 'function') await curveSession.sync(document)
  const projected = await curveSession.projectPointToCurve(args.curveId, coordinates.value)
  if (projected?.ok !== true) return passthrough(projected ?? {})
  const built = buildProjectPointPayload(projected.projection)
  if (!built.ok) return fail(built.message)

  const existing = findCoincidentPoint(document, built.payload.point)
  if (existing !== null) {
    return ok({
      id: existing.id,
      created: false,
      reused: true,
      distance: built.distance,
      parameter: built.parameter,
      point: built.payload.point,
      history: currentHistory(session),
    })
  }
  const result = await session.create(built.payload)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, result.id === undefined ? [] : [result.id], {
      id: result.id ?? null,
      reused: false,
      distance: built.distance,
      parameter: built.parameter,
      point: built.payload.point,
    }),
  )
}

/** 两曲线求交：内核交点按 1e-6 去重后批量建点；无交点不写文档。 */
async function intersectCurves(session, curveSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  if (args.idA === args.idB) {
    return fail('不能对同一条曲线求交：idA 与 idB 必须是两条不同的曲线。', [
      'idA/idB：不能相同',
    ])
  }
  const issues = []
  for (const id of [args.idA, args.idB]) {
    const found = requireObject(document, id)
    if (found.error !== undefined) issues.push(found.error)
  }
  if (issues.length > 0) return fail(issues.join('；'), issues)
  const reason = curveEditUnavailableReason(
    selectionState(document, [args.idA, args.idB]),
    2,
    'intersect',
  )
  if (reason !== null) return fail(reason)
  if (curveSession === null || typeof curveSession.intersectObjects !== 'function') {
    return fail('曲线内核会话尚未就绪：三维视口还在加载，请稍后重试。')
  }

  // 同投影：先与内核会话对账一次，避免首次求交读到“文档未加载”。
  if (typeof curveSession.sync === 'function') await curveSession.sync(document)
  const intersected = await curveSession.intersectObjects(args.idA, args.idB)
  if (intersected?.ok !== true) return passthrough(intersected ?? {})
  const built = buildIntersectionPointPayloads(intersected.intersections)
  if (!built.ok) return fail(built.message)
  // 无交点不写文档：不能为了让用户“看到点什么”而创建假点。
  if (built.payloads.length === 0) {
    return ok({
      ids: [],
      created: 0,
      count: 0,
      points: [],
      message: '两条曲线没有交点；未写入文档。',
      history: currentHistory(session),
    })
  }
  const result = await session.createBatch(built.payloads)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, result.ids ?? [], {
      points: built.payloads.map((payload) => payload.point),
    }),
  )
}

/** 变换的公共写入口：一批 `{id, patch}` → 一次批量更新（一条 undo）。 */
async function transformObjects(session, ids, op) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const built = buildTransformPatches(loaded.document, ids, op)
  if (!built.ok) return fail(built.message)
  const result = await session.updateBatch(built.patches)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(
      result.document,
      result.history,
      Array.isArray(result.ids) ? result.ids : built.patchedIds,
      { count: built.selectedCount, pointIds: built.pointIds },
    ),
  )
}

async function moveObjects(session, args) {
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const delta = parseVec3(args.delta)
  if (delta.error !== undefined) return fail(`delta ${delta.error}。`, ['delta：应为 [x, y, z]'])
  return transformObjects(session, ids.value, { kind: 'move', delta: delta.value })
}

/** 旋转：绕世界 Z 轴，角度用度；中心缺省 = 包围盒中心。 */
async function rotateObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const angle = args.angle
  if (typeof angle !== 'number' || !Number.isFinite(angle)) {
    return fail(`angle 必须是有限数字（度），收到 ${JSON.stringify(angle)}。`, [
      'angle：应为有限数字',
    ])
  }
  let center
  if (args.center !== undefined) {
    const parsed = parseVec3(args.center)
    if (parsed.error !== undefined) return fail(`center ${parsed.error}。`, ['center：应为 [x, y, z]'])
    center = parsed.value
  } else {
    center = selectionCenter(loaded.document, ids.value)
    if (center === null) {
      return fail('无法确定旋转中心：这些对象没有可见几何；请显式传 center。')
    }
  }
  return transformObjects(session, ids.value, {
    kind: 'rotate',
    angle: (angle * Math.PI) / 180,
    axis: [0, 0, 1],
    center,
  })
}

/** 缩放：以包围盒中心（或显式 center）等比缩放，scale > 0。 */
async function scaleObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const scale = args.scale
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    return fail(`scale 必须是大于 0 的有限数字，收到 ${JSON.stringify(scale)}。`, [
      'scale：应 > 0',
    ])
  }
  let center
  if (args.center !== undefined) {
    const parsed = parseVec3(args.center)
    if (parsed.error !== undefined) return fail(`center ${parsed.error}。`, ['center：应为 [x, y, z]'])
    center = parsed.value
  } else {
    center = selectionCenter(loaded.document, ids.value)
    if (center === null) {
      return fail('无法确定缩放中心：这些对象没有可见几何；请显式传 center。')
    }
  }
  return transformObjects(session, ids.value, { kind: 'scale', factor: scale, center })
}

/** 复制：新点 + 副本一次批量创建（一条 undo）；id 与预测不符时撤销并报错。 */
async function copyObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const delta = parseVec3(args.delta)
  if (delta.error !== undefined) return fail(`delta ${delta.error}。`, ['delta：应为 [x, y, z]'])

  const built = buildCopyPayload(loaded.document, ids.value, delta.value)
  if (!built.ok) return fail(built.message)
  const result = await session.createBatch(built.payloads)
  if (result?.ok !== true) return passthrough(result ?? {})
  const createdIds = Array.isArray(result.ids) ? result.ids : []
  const mismatch =
    createdIds.length !== built.expectedIds.length ||
    createdIds.some((id, index) => id !== built.expectedIds[index])
  if (mismatch) {
    if (typeof session.undo === 'function') await session.undo()
    return fail(
      '复制期间文档被其它操作修改（新对象 id 与预测不一致），已撤销本次复制，请重试。',
    )
  }
  const copies = built.selectedCopyIds.filter((id) => typeof id === 'string' && id !== '')
  return ok(
    changeValue(result.document, result.history, copies, {
      payloadCount: built.payloads.length,
    }),
  )
}

/* ─────────────────────────── 图层 / 选择（P194） ─────────────────────────── */

/** 图层写操作的公共摘要：图层行 + 当前层 + 历史/版本。 */
function layerValue(result, extra) {
  const document = isRecord(result.document) ? result.document : null
  const value = {
    layers: document === null ? [] : layerRows(document),
    currentLayerId:
      document !== null && typeof document.currentLayerId === 'string'
        ? document.currentLayerId
        : null,
    history: isRecord(result.history)
      ? { ...result.history }
      : { canUndo: false, canRedo: false, depth: 0 },
    ...(extra ?? {}),
  }
  if (document !== null && document.version !== undefined) value.version = document.version
  return ok(value)
}

function listLayers(session) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const layers = layerRows(document)
  return ok({
    count: layers.length,
    currentLayerId:
      typeof document.currentLayerId === 'string' ? document.currentLayerId : null,
    layers,
  })
}

async function createLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const input = { name: args.name }
  if (args.color !== undefined) input.color = args.color
  if (args.visible !== undefined) input.visible = args.visible
  if (args.locked !== undefined) input.locked = args.locked
  const result = await session.createLayer(input)
  if (result?.ok !== true) return passthrough(result ?? {})
  return layerValue(result, { id: typeof result.id === 'string' ? result.id : null })
}

/** 图层 patch 允许的字段（与服务端 `UPDATE_LAYER_PATCH_FIELDS` 的常用子集一致）。 */
const LAYER_PATCH_FIELDS = Object.freeze(['name', 'color', 'visible', 'locked'])

async function updateLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const patch = args.patch
  if (!isRecord(patch)) return fail('patch 必须是对象。', ['patch：应为对象'])
  const unknown = Object.keys(patch).filter((key) => !LAYER_PATCH_FIELDS.includes(key))
  if (unknown.length > 0) {
    return fail(
      `patch 不接受字段 ${unknown.join('、')}；只接受 ${LAYER_PATCH_FIELDS.join('、')}。`,
      unknown.map((key) => `patch.${key}：不支持`),
    )
  }
  if (Object.keys(patch).length === 0) {
    return fail('patch 至少要改一个字段（name/color/visible/locked）。', [
      'patch：至少 1 个字段',
    ])
  }
  const result = await session.updateLayer(args.id, patch)
  if (result?.ok !== true) return passthrough(result ?? {})
  return layerValue(result, { id: args.id })
}

async function setCurrentLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const result = await session.setCurrentLayer(args.id)
  if (result?.ok !== true) return passthrough(result ?? {})
  return layerValue(result, { id: args.id })
}

async function assignLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const result = await session.assignLayer(ids.value, args.layerId)
  if (result?.ok !== true) return passthrough(result ?? {})
  const assigned = Array.isArray(result.ids) ? result.ids : ids.value
  return layerValue(result, { ids: [...assigned], count: assigned.length, layerId: args.layerId })
}

/**
 * 删除图层（可撤销）。
 *
 * 不在客户端“自动迁移”或预判当前层/最后层：这些是服务端写闸门的判断，
 * 原文透传（`geo-layer-current`/`geo-layer-last`/`geo-layer-in-use`）才能让
 * 用户看到真实原因与对象 id。
 */
async function deleteLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const options = {}
  if (typeof args.moveTo === 'string' && args.moveTo !== '') options.moveTo = args.moveTo
  const result = await session.deleteLayer(args.id, options)
  if (result?.ok !== true) return passthrough(result ?? {})
  const moved = Array.isArray(result.moved)
    ? result.moved.filter((id) => typeof id === 'string' && id !== '')
    : []
  return layerValue(result, {
    deleted: typeof result.deleted === 'string' ? result.deleted : args.id,
    moved,
    movedCount: moved.length,
  })
}

/**
 * 只改选择、不改文档。
 *
 * 隐藏/锁定/不存在的 id 不静默丢掉：逐个记进 `ignored` 并说明原因。全部不可选
 * 时直接失败（`session.selectMany` 会把它们过滤成空选择，那种“成功但什么都没
 * 选中”的结果对模型没有信息量）。
 */
async function selectObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])

  const selectable = []
  const ignored = []
  for (const id of new Set(ids.value)) {
    const object = findGeoObject(document, id)
    if (object === undefined) {
      ignored.push({ id, reason: '对象不存在' })
      continue
    }
    const style = effectiveGeoStyle(document, object)
    if (!style.visible) {
      ignored.push({ id, reason: '对象已隐藏' })
      continue
    }
    if (style.locked) {
      ignored.push({ id, reason: '对象在锁定图层上' })
      continue
    }
    selectable.push(id)
  }
  if (selectable.length === 0) {
    return fail(
      `没有可被选中的对象：${ignored.map((entry) => `${entry.id}（${entry.reason}）`).join('、')}。`,
      ignored.map((entry) => `${entry.id}：${entry.reason}`),
    )
  }
  if (typeof session.selectMany === 'function') session.selectMany(selectable)
  const state = stateOf(session)
  const selected = Array.isArray(state?.selectedIds)
    ? state.selectedIds.filter((id) => typeof id === 'string' && id !== '')
    : [...selectable]
  return ok({
    ids: selected,
    count: selected.length,
    ignored,
    selectedId: selected[0] ?? null,
    history: isRecord(state?.history)
      ? { ...state.history }
      : { canUndo: false, canRedo: false, depth: 0 },
  })
}

/* ───────────────────────────── 工具表定义 ───────────────────────────── */

/**
 * 造客户端 AI 工具表。
 *
 * @param {object} options
 * @param {object} options.session `createGeoSession()` 实例（create/createBatch/updateBatch/
 *   script/图层写入口/getState）
 * @param {object} [options.curveSession] `createGeoCurveSession()` 实例；求交/投影经它
 *   访问曲线内核（缺省时这两条工具给“内核会话未就绪”，不会伪造结果）
 * @param {() => string[]} [options.getSelection] 当前选中 id（缺省读会话快照）
 * @param {(message: string, kind?: string) => void} [options.notify] 成功提示出口（删除用）
 * @returns {object[]} `ClientToolDescriptor[]`，按本数组顺序稳定登记
 */
export function createCadClientTools(options = {}) {
  const session = options.session ?? null
  const curveSession = options.curveSession ?? null
  const selectionOf =
    typeof options.getSelection === 'function' ? options.getSelection : undefined
  const notify = typeof options.notify === 'function' ? options.notify : undefined

  /** 一条工具：统一参数校验 + 执行体。 */
  const define = ({ name, title, description, parameters, impact, execute }) => ({
    name,
    namespace: 'cad',
    title,
    description,
    parameters,
    impact,
    handler: async (args) => {
      const issues = validateArgsShape(parameters, args)
      if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
      return execute(args)
    },
  })

  return [
    define({
      name: 'cad.get_state',
      title: '几何文档状态',
      description:
        '读取当前几何文档摘要：版本、单位、对象总数与各类型计数、图层、当前选中 id、撤销历史。改图前先读它。',
      parameters: {},
      impact: 'read',
      execute: () => getState(session),
    }),
    define({
      name: 'cad.list_objects',
      title: '列出几何对象',
      description:
        '列出当前文档里的几何对象摘要（id/kind/layerId/名称），可按 kind 过滤（如 point/line/circle/extrude-surface）。列表只给可引用的 id，细节请读文档。',
      parameters: {
        kind: {
          type: 'string',
          description: '可选的对象类型过滤，如 point/line/circle/spline/extrude-surface',
        },
      },
      impact: 'read',
      execute: (args) => listObjects(session, args),
    }),
    define({
      name: 'cad.create_point',
      title: '创建点',
      description:
        '按坐标创建一个点对象（单位米）。创建的端点可以被 cad.create_line / cad.create_spline 等工具引用。',
      parameters: {
        point: { ...vec3('[x, y, z]（米）'), required: true },
        layerId: layerRef,
      },
      impact: 'reversible',
      execute: (args) => createPoint(session, args),
    }),
    define({
      name: 'cad.create_line',
      title: '创建直线',
      description:
        '创建直线：start/end 都传 [x,y,z] 时同时创建两个端点；都传已有点 id 时只建线。整批只产生一条 undo。',
      parameters: {
        start: {
          ...pointRef('[x, y, z] 坐标；或已有点 id（如 pt-1）'),
          required: true,
        },
        end: {
          ...pointRef('[x, y, z] 坐标；或已有点 id（如 pt-2）'),
          required: true,
        },
        layerId: layerRef,
      },
      impact: 'reversible',
      execute: (args) => createLine(session, args),
    }),
    define({
      name: 'cad.create_circle',
      title: '创建圆',
      description:
        '创建圆：圆心坐标 + 半径（米）；normal 缺省 [0,0,1]。会自动创建圆心点，整批只产生一条 undo。',
      parameters: {
        center: { ...vec3('圆心 [x, y, z]（米）'), required: true },
        normal: vec3('圆所在平面的法向，缺省 [0, 0, 1]'),
        radius: { type: 'number', required: true, description: '半径（米，必须 > 0）' },
        layerId: layerRef,
      },
      impact: 'reversible',
      execute: (args) => createCircle(session, args),
    }),
    define({
      name: 'cad.create_spline',
      title: '创建样条',
      description:
        '过拟合点创建样条：fitPoints 是 [[x,y,z], ...] 坐标数组，closed 表示首尾闭合。会自动创建拟合点，整批只产生一条 undo。',
      parameters: {
        fitPoints: {
          type: 'array',
          items: { ...vec3('[x, y, z]（米）'), required: true },
          required: true,
          description: '拟合点坐标数组 [[x,y,z], ...]，至少 2 个',
        },
        closed: { type: 'boolean', description: '是否首尾闭合（缺省 false）' },
        layerId: layerRef,
      },
      impact: 'reversible',
      execute: (args) => createSpline(session, args),
    }),
    define({
      name: 'cad.create_extrude_surface',
      title: '创建拉伸面',
      description:
        '把闭合轮廓点引用沿 vector 拉伸成曲面。profile 是 ≥3 个互不重复的点 id，vector 同时表达方向与长度。',
      parameters: {
        profile: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '闭合轮廓的点 id 数组（≥3、互不重复）',
        },
        vector: { ...vec3('拉伸向量 [x, y, z]（米）'), required: true },
      },
      impact: 'reversible',
      execute: (args) => createExtrudeSurface(session, args),
    }),
    define({
      name: 'cad.delete_objects',
      title: '删除几何对象',
      description:
        '删除多个几何对象（不可撤销：调用前必须由用户确认）。被其它对象引用时服务端拒绝并列出引用者。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要删除的对象 id 数组（至少 1 个）',
        },
      },
      impact: 'irreversible',
      execute: (args) => deleteObjects(session, notify, args),
    }),
    define({
      name: 'cad.run_script',
      title: '运行几何脚本',
      description:
        '执行一段脚本事务（create/update/delete），整段原子写入且只产生一条 undo；后一个动作能看到前一个动作的结果。actions 与 POST /api/geo/script 同形。',
      parameters: {
        actions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: ['create', 'update', 'delete'],
                required: true,
                description: '动作类型',
              },
            },
          },
          required: true,
          description:
            '脚本动作数组：create 带 objects、update 带 patches、delete 带 ids（与 POST /api/geo/script 同形）',
        },
      },
      impact: 'reversible',
      execute: (args) => runScript(session, args),
    }),
    define({
      name: 'cad.get_selection',
      title: '当前选择',
      description:
        '读取用户当前选中的几何对象（id 与摘要）。用户说“这个/选中的”时先读它，不要猜 id。',
      parameters: {},
      impact: 'read',
      execute: () => readSelection(session, selectionOf),
    }),
    /* ── 阶段 1：曲线编辑（P194） ── */
    define({
      name: 'cad.create_arc',
      title: '创建三点弧',
      description:
        '创建三点弧。start/through/end 同时传 [x,y,z] 时自动创建三个点再建弧；同时传已有点 id（如 pt-1）时只建弧。两种形式不能混用；三点共线/重合由服务端拒绝并原文返回。整批一条 undo，新对象进入当前图层。',
      parameters: {
        start: { ...pointRef('弧起点：[x, y, z] 或已有点 id'), required: true },
        through: { ...pointRef('弧上中间点：[x, y, z] 或已有点 id'), required: true },
        end: { ...pointRef('弧终点：[x, y, z] 或已有点 id'), required: true },
      },
      impact: 'reversible',
      execute: (args) => createArc(session, args),
    }),
    define({
      name: 'cad.create_ellipse',
      title: '创建椭圆',
      description:
        '创建椭圆。center 传 [x,y,z] 时自动创建中心点，传点 id 时只建椭圆；normal 缺省 [0,0,1]；majorRadius 必须 ≥ minorRadius（米）；rotation 是绕法向的角度（度，输入用度、文档存弧度）。整批一条 undo。',
      parameters: {
        center: { ...pointRef('椭圆中心：[x, y, z] 或已有点 id'), required: true },
        normal: vec3('椭圆所在平面的法向，缺省 [0, 0, 1]'),
        majorRadius: { type: 'number', required: true, description: '长半轴（米，> 0）' },
        minorRadius: { type: 'number', required: true, description: '短半轴（米，> 0 且 ≤ 长半轴）' },
        rotation: { type: 'number', description: '绕法向的旋转角（度，缺省 0）' },
      },
      impact: 'reversible',
      execute: (args) => createEllipse(session, args),
    }),
    define({
      name: 'cad.offset_curve',
      title: '偏移曲线',
      description:
        '偏移圆/弧/椭圆（含它们的修剪/偏移结果）：distance 单位米，正 = 外扩、负 = 内缩，不能为 0；样条/直线/折线没有内核偏移，直接拒绝。创建一条 offset-curve，一条 undo。',
      parameters: {
        id: { type: 'string', required: true, description: '源曲线 id（圆/弧/椭圆及其修剪/偏移结果）' },
        distance: { type: 'number', required: true, description: '偏移距离（米，非零；正=外扩、负=内缩）' },
      },
      impact: 'reversible',
      execute: (args) => offsetCurve(session, args),
    }),
    define({
      name: 'cad.trim_curve',
      title: '修剪曲线',
      description:
        '按归一化参数 start/end（0..1，start < end）修剪曲线，创建一条 trimmed-curve；源曲线不被修改。一条 undo。',
      parameters: {
        id: { type: 'string', required: true, description: '源曲线 id' },
        start: { type: 'number', required: true, description: '起点归一化参数（0..1）' },
        end: { type: 'number', required: true, description: '终点归一化参数（0..1，且 > start）' },
      },
      impact: 'reversible',
      execute: (args) => trimCurve(session, args),
    }),
    define({
      name: 'cad.split_curve',
      title: '分割曲线',
      description:
        '按内部分割点 parameters（(0,1) 开区间，可乱序，自动升序去重）把曲线切成 N+1 段 trimmed-curve；批量一条 undo，返回全部分段 id。',
      parameters: {
        id: { type: 'string', required: true, description: '源曲线 id' },
        parameters: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '内部分割点数组（每项在 (0,1) 内，如 [0.25, 0.5] 切成 3 段）',
        },
      },
      impact: 'reversible',
      execute: (args) => splitCurve(session, args),
    }),
    define({
      name: 'cad.join_curves',
      title: '连接曲线',
      description:
        '把 ≥2 条直线/多段线按端点容差（≤1e-6 m）连成一条 polyline；分叉/断口/闭合多段线带原因拒绝。先建新折线再删源线，同一事务一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要连接的直线/多段线 id 数组（至少 2 条）',
        },
      },
      impact: 'reversible',
      execute: (args) => joinCurves(session, args),
    }),
    define({
      name: 'cad.project_point',
      title: '点投影到曲线',
      description:
        '把点投影到曲线（圆/弧/椭圆/样条及其修剪/偏移结果）上的最近点。投影点与已有点重合（<1e-6 m）时不新增，直接返回已有点 id；否则新建一个点（一条 undo）。返回 id、距离与曲线参数。',
      parameters: {
        pointId: { type: 'string', required: true, description: '待投影的点 id' },
        curveId: { type: 'string', required: true, description: '目标曲线 id（内核可建曲线种类）' },
      },
      impact: 'reversible',
      execute: (args) => projectPoint(session, curveSession, args),
    }),
    define({
      name: 'cad.intersect_curves',
      title: '两曲线求交',
      description:
        '求两条曲线（圆/弧/椭圆/样条及其修剪/偏移结果）的交点，坐标按 1e-6 去重后批量建点，返回 ids 与坐标；没有交点时不写文档。一条 undo。',
      parameters: {
        idA: { type: 'string', required: true, description: '第一条曲线 id' },
        idB: { type: 'string', required: true, description: '第二条曲线 id（不能与 idA 相同）' },
      },
      impact: 'reversible',
      execute: (args) => intersectCurves(session, curveSession, args),
    }),
    /* ── 阶段 1：变换（P194） ── */
    define({
      name: 'cad.move_objects',
      title: '移动对象',
      description:
        '按 delta [dx,dy,dz]（米）移动指定对象；对象引用的点一起移动。整批一条 undo，选择不受影响。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要移动的对象 id 数组（至少 1 个）',
        },
        delta: { ...vec3('位移 [dx, dy, dz]（米）'), required: true },
      },
      impact: 'reversible',
      execute: (args) => moveObjects(session, args),
    }),
    define({
      name: 'cad.rotate_objects',
      title: '旋转对象',
      description:
        '绕世界 Z 轴旋转指定对象，angle 单位度；center 缺省为对象包围盒中心。整批一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要旋转的对象 id 数组（至少 1 个）',
        },
        angle: { type: 'number', required: true, description: '旋转角（度，逆时针为正）' },
        center: vec3('旋转中心 [x, y, z]（米），缺省为包围盒中心'),
      },
      impact: 'reversible',
      execute: (args) => rotateObjects(session, args),
    }),
    define({
      name: 'cad.scale_objects',
      title: '缩放对象',
      description:
        '以 center（缺省为对象包围盒中心）为中心等比缩放指定对象，scale 必须 > 0。整批一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要缩放的对象 id 数组（至少 1 个）',
        },
        scale: { type: 'number', required: true, description: '等比缩放系数（> 0）' },
        center: vec3('缩放中心 [x, y, z]（米），缺省为包围盒中心'),
      },
      impact: 'reversible',
      execute: (args) => scaleObjects(session, args),
    }),
    define({
      name: 'cad.copy_objects',
      title: '复制对象',
      description:
        '复制指定对象并偏移 delta [dx,dy,dz]（米）；被引用的点和 trimmed/offset 来源链一起复制。返回副本 id，副本进入当前图层。整批一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要复制的对象 id 数组（至少 1 个）',
        },
        delta: { ...vec3('副本位移 [dx, dy, dz]（米）'), required: true },
      },
      impact: 'reversible',
      execute: (args) => copyObjects(session, args),
    }),
    /* ── 阶段 1：图层 / 选择（P194） ── */
    define({
      name: 'cad.list_layers',
      title: '列出图层',
      description:
        '列出全部图层：id、名称、颜色、可见/锁定、对象数、是否当前层，以及当前图层 id。',
      parameters: {},
      impact: 'read',
      execute: () => listLayers(session),
    }),
    define({
      name: 'cad.create_layer',
      title: '新建图层',
      description:
        '新建图层（name 必填，可带 color/visible/locked）。新对象仍进入当前图层，切换用 cad.set_current_layer。一条 undo，可撤销。',
      parameters: {
        name: { type: 'string', required: true, description: '图层名称（非空，不能与已有图层重名）' },
        color: { type: 'string', description: '图层颜色（十六进制色值字符串）' },
        visible: { type: 'boolean', description: '是否可见（缺省 true）' },
        locked: { type: 'boolean', description: '是否锁定（缺省 false）' },
      },
      impact: 'reversible',
      execute: (args) => createLayer(session, args),
    }),
    define({
      name: 'cad.update_layer',
      title: '修改图层',
      description:
        '修改图层字段：patch 只接受 name/color/visible/locked 中的项（至少一项）。一条 undo，可撤销。',
      parameters: {
        id: { type: 'string', required: true, description: '图层 id' },
        patch: {
          type: 'object',
          required: true,
          properties: {
            name: { type: 'string', description: '新名称（非空，不能重名）' },
            color: { type: 'string', description: '新颜色（十六进制色值字符串）' },
            visible: { type: 'boolean', description: '是否可见' },
            locked: { type: 'boolean', description: '是否锁定' },
          },
          description: '要改的字段（只接受 name/color/visible/locked）',
        },
      },
      impact: 'reversible',
      execute: (args) => updateLayer(session, args),
    }),
    define({
      name: 'cad.set_current_layer',
      title: '切换当前图层',
      description: '把指定图层设为当前图层；之后新建的对象进入该层。一条 undo，可撤销。',
      parameters: {
        id: { type: 'string', required: true, description: '目标图层 id' },
      },
      impact: 'reversible',
      execute: (args) => setCurrentLayer(session, args),
    }),
    define({
      name: 'cad.assign_layer',
      title: '对象改图层',
      description: '把一批对象移到指定图层，一次批量写入、一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要迁移的对象 id 数组（至少 1 个）',
        },
        layerId: { type: 'string', required: true, description: '目标图层 id' },
      },
      impact: 'reversible',
      execute: (args) => assignLayer(session, args),
    }),
    define({
      name: 'cad.delete_layer',
      title: '删除图层',
      description:
        '删除图层（可 undo，与删除对象不同）。当前图层/最后一个图层/层上仍有对象时服务端拒绝，错误原文返回；层上仍有对象时必须显式给 moveTo，不会自动迁移。',
      parameters: {
        id: { type: 'string', required: true, description: '要删除的图层 id' },
        moveTo: { type: 'string', description: '层上对象的迁移目标图层 id（层为空时不需要）' },
      },
      impact: 'reversible',
      execute: (args) => deleteLayer(session, args),
    }),
    define({
      name: 'cad.select_objects',
      title: '设置当前选择',
      description:
        '把指定对象设为当前选择（只改选择、不改文档、不入 undo）。隐藏/锁定/不存在的 id 不静默丢弃，会在 ignored 里逐个说明原因。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要选中的对象 id 数组（至少 1 个）',
        },
      },
      impact: 'reversible',
      execute: (args) => selectObjects(session, args),
    }),
  ]
}
