/**
 * 结构轴线的**客户端 AI 工具表**（ADR-0070 M3）。
 *
 * 注册方式与 `bio-plugin-site/client/tools.js` / `bio-plugin-metrics/client/tools.js`
 * 一致：插件在 `apply()` 时把描述符逐条交给 `api.tools.register(tool)`，
 * `bio-plugin-ai` 的合并层再把客户端表与服务端 `/api/tools` 合成一张 function 表。
 *
 * ## 四条工具都直接走 HTTP 端点
 *
 * `struct` 没有服务端轴写工具，轴线的唯一写入口就是工作台的 HTTP 端点：
 *
 * ```
 * GET    /api/struct/axes        → { ok:true, axes, nextAxisId, issues }
 * POST   /api/struct/axes        { axes:[{ name?, curve, visible? }, …] } 批量追加
 * PATCH  /api/struct/axes/:id    { name?, curve?, visible? }               改一条
 * DELETE /api/struct/axes/:id                                              删一条
 * ```
 *
 * 因此本文件是**客户端工具**：在浏览器里用当前会话的 fetch 调同一批端点，
 * 客户端不复制曲线校验 / id 分配 / undo 记账——这些仍由服务端裁决。
 *
 * | 工具 | impact | 干什么 |
 * |---|---|---|
 * | `struct.axis_list` | `read` | 列轴线；`includeCurve:false` 时只给 kind/摘要，不塞控制点 |
 * | `struct.axis_create` | `reversible` | 批量追加 1..N 条轴线（一条请求 = 一条 undo） |
 * | `struct.axis_update` | `reversible` | 按 id 改 name / curve / visible（空 patch 拒绝） |
 * | `struct.axis_delete` | `reversible` | 按 id 删一条（不级联构件 / 节点） |
 *
 * 写成功后调用注入的 `store.refreshDocument()`：视口的轴线叠加层读的是
 * `/api/struct/state.axesGeometry`，重读一次才能在同一拍看到新轴线。
 *
 * ## 失败是领域结果
 *
 * 参数问题在本地拦（不伪造"已创建"）；服务端 400/422 的 `issues` **原文**
 * 放进返回值的 `issues`，`message` 给可读摘要。未打开文档 / 没有 fetch /
 * 网络失败都返回 `{ ok:false, message, issues }`，不抛异常——AI 循环按
 * 领域失败处理。
 *
 * ## 纯逻辑、可单测
 *
 * 本文件不 import DOM / three / fetch 实现；`store` 与 `fetchImpl` 都注入。
 * Node 测试用假 fetch 断言 URL / method / body、成功失败路径与刷新调用。
 */

import { t } from './i18n.js'

/** 四条工具的真实注册名（手册、验收与测试都按它取）。 */
export const AXES_AI_TOOL_NAMES = Object.freeze({
  list: 'struct.axis_list',
  create: 'struct.axis_create',
  update: 'struct.axis_update',
  delete: 'struct.axis_delete',
})

/** 轴线端点。写端点与编辑对话框 / 导入共用同一服务端契约。 */
const AXES_ENDPOINT = '/api/struct/axes'

/** 曲线参数：形状由服务端 `validateAxes` 裁决，客户端只要求"是对象"。 */
const CURVE_PARAMETER = Object.freeze({
  type: 'object',
  description:
    'GeoCurveShape（与 POST /api/struct/axes 同一契约）：line / polyline / arc / ellipse / ' +
    'nurbs-curve / polycurve。曲线合法性、单位与点数由服务端校验，客户端不复制判据。',
  properties: {},
  additionalProperties: true,
})

/** POST 的一条创建项（id 由服务端水位线分配，不接受客户端自带 id）。 */
const CREATE_ITEM_PARAMETER = Object.freeze({
  type: 'object',
  properties: Object.freeze({
    name: Object.freeze({
      type: 'string',
      description: '显示名（可空；只用于显示与溯源）',
    }),
    curve: Object.freeze({ ...CURVE_PARAMETER, required: true }),
    visible: Object.freeze({
      type: 'boolean',
      description: '是否可见；缺省 true。false 时视口与生成预览参照都不画它',
    }),
  }),
  additionalProperties: false,
})

const PATCH_PARAMETER = Object.freeze({
  type: 'object',
  description: '只发改动字段，至少一个；空对象会被拒绝',
  properties: Object.freeze({
    name: Object.freeze({ type: 'string', description: '新显示名（可空串）' }),
    curve: Object.freeze({ ...CURVE_PARAMETER, required: false }),
    visible: Object.freeze({ type: 'boolean', description: '是否可见' }),
  }),
  additionalProperties: false,
})

const LIST_PARAMETERS = Object.freeze({
  includeCurve: Object.freeze({
    type: 'boolean',
    description:
      '是否返回完整曲线控制点；缺省 true。false 时只给 kind 与摘要（点数量），' +
      '避免把整份控制点塞进上下文。',
  }),
})

const CREATE_PARAMETERS = Object.freeze({
  axes: Object.freeze({
    type: 'array',
    required: true,
    description: '1..N 条创建项；每项 { name?, curve, visible? }，id 由服务端分配',
    items: CREATE_ITEM_PARAMETER,
  }),
})

const UPDATE_PARAMETERS = Object.freeze({
  id: Object.freeze({
    type: 'number',
    integer: true,
    minimum: 1,
    required: true,
    description: '要修改的轴线 id（正整数）',
  }),
  patch: Object.freeze({ ...PATCH_PARAMETER, required: true }),
})

const DELETE_PARAMETERS = Object.freeze({
  id: Object.freeze({
    type: 'number',
    integer: true,
    minimum: 1,
    required: true,
    description: '要删除的轴线 id（正整数）',
  }),
})

/* ─────────────────────────── 基础判定 ─────────────────────────── */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function hasOwn(record, key) {
  return Object.prototype.hasOwnProperty.call(record, key)
}

function fail(message, issues = []) {
  return { ok: false, message, issues }
}

/** 服务端 issues 原样透传；message 从 error / issues / 原文里取一条可读摘要。 */
function failureOf(response, fallback) {
  const body = response?.body
  const issues = Array.isArray(body?.issues) ? body.issues : []
  const issueMessages = issues
    .map((issue) => (isRecord(issue) && typeof issue.message === 'string' ? issue.message : ''))
    .filter((message) => message.trim() !== '')
  let message = ''
  if (typeof body?.error?.message === 'string' && body.error.message.trim() !== '') {
    message =
      issueMessages.length > 0
        ? `${body.error.message}（${issueMessages.join('；')}）`
        : body.error.message
  } else if (typeof body?.message === 'string' && body.message.trim() !== '') {
    message = body.message
  } else if (issueMessages.length > 0) {
    message = issueMessages.join('；')
  } else if (typeof response?.text === 'string' && response.text.trim() !== '') {
    message = response.text.trim()
  } else if (typeof response?.message === 'string' && response.message.trim() !== '') {
    message = response.message.trim()
  }
  return {
    ok: false,
    message: message === '' ? fallback : message,
    issues,
    ...(response?.status === undefined ? {} : { status: response.status }),
  }
}

/* ─────────────────────────── 参数校验 ─────────────────────────── */

/**
 * 参数表 DSL 的最小递归校验器（语义与 `bio-core` 的 `validateArgs` 一致：
 * 只报问题，不抛；`required` 由父层判断）。
 */
function validateSpec(spec, value, path, issues) {
  if (spec === null || typeof spec !== 'object') return
  switch (spec.type) {
    case 'string':
      if (typeof value !== 'string') {
        issues.push(`${path}：应为字符串`)
      } else if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
        issues.push(`${path}：应为 ${spec.enum.join(' / ')} 之一`)
      }
      return
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push(`${path}：应为有限数字`)
        return
      }
      if (spec.integer === true && !Number.isInteger(value)) issues.push(`${path}：应为整数`)
      if (typeof spec.minimum === 'number' && value < spec.minimum) {
        issues.push(`${path}：不能小于 ${spec.minimum}`)
      }
      if (typeof spec.maximum === 'number' && value > spec.maximum) {
        issues.push(`${path}：不能大于 ${spec.maximum}`)
      }
      return
    case 'boolean':
      if (typeof value !== 'boolean') issues.push(`${path}：应为布尔值`)
      return
    case 'array':
      if (!Array.isArray(value)) {
        issues.push(`${path}：应为数组`)
        return
      }
      for (const [index, item] of value.entries()) {
        validateSpec(spec.items, item, `${path}[${index}]`, issues)
      }
      return
    case 'object': {
      if (!isRecord(value)) {
        issues.push(`${path}：应为对象`)
        return
      }
      const properties = spec.properties ?? {}
      for (const [key, childSpec] of Object.entries(properties)) {
        if (!hasOwn(value, key)) {
          if (childSpec.required === true) issues.push(`${path}.${key}：必填`)
          continue
        }
        const child = value[key]
        // JSON 里没有 undefined；显式 undefined 按"没给"处理（与必填判定一致）。
        if (child === undefined) {
          if (childSpec.required === true) issues.push(`${path}.${key}：必填`)
          continue
        }
        validateSpec(childSpec, child, `${path}.${key}`, issues)
      }
      if (spec.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!hasOwn(properties, key)) issues.push(`${path}.${key}：不认识的字段`)
        }
      }
      return
    }
    default:
      return
  }
}

/** 校验一次工具调用的参数；返回中文问题清单（空数组 = 通过）。 */
function validateToolArgs(parameters, args) {
  if (!isRecord(args)) return ['参数：应为对象']
  const issues = []
  for (const [key, spec] of Object.entries(parameters)) {
    if (!hasOwn(args, key) || args[key] === undefined) {
      if (spec.required === true) issues.push(`${key}：必填`)
      continue
    }
    validateSpec(spec, args[key], key, issues)
  }
  return issues
}

/* ─────────────────────────── 轴线摘要 ─────────────────────────── */

/** 曲线 → 不给控制点时的摘要（kind + 点数量；不含任何坐标）。 */
function curveSummaryOf(curve) {
  if (!isRecord(curve)) return null
  const kind = typeof curve.kind === 'string' ? curve.kind : null
  const summary = { kind }
  if (Array.isArray(curve.points)) summary.pointCount = curve.points.length
  else if (Array.isArray(curve.vertices)) summary.pointCount = curve.vertices.length
  if (kind === 'line') summary.pointCount = 2
  if (curve.closed === true) summary.closed = true
  return summary
}

/** 一条轴线的模型可读摘要；`includeCurve` 为假时不带完整曲线。 */
function summarizeAxis(axis, includeCurve) {
  const curve = isRecord(axis?.curve) ? axis.curve : null
  const summary = {
    id: Number.isInteger(axis?.id) ? axis.id : null,
    name: typeof axis?.name === 'string' ? axis.name : null,
    kind: typeof curve?.kind === 'string' ? curve.kind : null,
    visible: axis?.visible !== false,
  }
  if (includeCurve) summary.curve = curve
  else summary.curveSummary = curveSummaryOf(curve)
  return summary
}

/* ─────────────────────────── HTTP ─────────────────────────── */

/** 坏 JSON 也给出可读正文，不抛。 */
async function readJsonResponse(response) {
  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  let body = null
  try {
    body = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { body, text }
}

/** 发出一次 JSON 请求；网络异常由调用方变成 `{ ok:false }`。 */
async function requestJson(fetchImpl, url, init) {
  let response
  try {
    response = await fetchImpl(url, init)
  } catch (error) {
    return {
      ok: false,
      status: 0,
      body: null,
      text: '',
      message: error instanceof Error ? error.message : String(error),
    }
  }
  const { body, text } = await readJsonResponse(response)
  return {
    ok: response.ok === true,
    status: response.status,
    body,
    text,
  }
}

/* ─────────────────────────── 工具工厂 ─────────────────────────── */

/**
 * 创建 4 条客户端工具描述符。
 *
 * @param {{
 *   store?: object | null,
 *   fetchImpl?: typeof fetch | null,
 * }} [options]
 *   `store` 用来判断文档是否打开、写成功后重读快照；`fetchImpl` 供单测注入。
 */
export function createAxesAiTools(options = {}) {
  const store = options.store ?? null
  // 显式 `fetchImpl:null` 表示“这个宿主没有 fetch”（单测用）；省略才回落到全局。
  const providedFetch = Object.prototype.hasOwnProperty.call(options, 'fetchImpl')
    ? options.fetchImpl
    : undefined
  const fetchImpl =
    providedFetch === null
      ? null
      : typeof providedFetch === 'function'
        ? providedFetch
        : typeof globalThis.fetch === 'function'
          ? globalThis.fetch.bind(globalThis)
          : null

  /** 会话未打开文档时直接给可读错误，不发请求、不伪造成功。 */
  function documentOpen() {
    if (store === null || typeof store !== 'object') return true
    if (typeof store.workspaceId === 'string' && store.workspaceId !== '') return true
    if (isRecord(store.document)) return true
    return false
  }

  /** 写成功后的视口刷新：失败不影响"写入已经成功"这个事实。 */
  async function refreshAfterWrite() {
    if (store === null || typeof store !== 'object') return
    if (typeof store.refreshDocument !== 'function') return
    try {
      await store.refreshDocument()
    } catch {
      // SSE / 手动刷新仍会把新轴线送到视口；这里不把写成功改写成失败。
    }
  }

  /** 写工具的统一前置：文档已打开 + 有 fetch；否则返回领域失败。 */
  function writeGate() {
    if (!documentOpen()) return fail(t('struct.axisAi.noDocument'))
    if (fetchImpl === null) return fail(t('struct.axisAi.noFetch'))
    return null
  }

  const define = ({ name, title, description, parameters, impact, execute }) => ({
    name,
    namespace: 'struct',
    title,
    description,
    parameters,
    impact,
    handler: async (args) => {
      const issues = validateToolArgs(parameters, args)
      if (issues.length > 0) {
        return fail(t('struct.axisAi.badArgs', { issues: issues.join('；') }), issues)
      }
      return execute(args)
    },
  })

  return [
    define({
      name: AXES_AI_TOOL_NAMES.list,
      title: '列出轴线',
      description:
        '读取当前结构文档的轴线对象：返回 `{ count, nextAxisId, axes:[{ id, name, kind, visible, curve? }] }`。' +
        '轴线的唯一真相是 `GET /api/struct/axes`，id 由服务端分配。`includeCurve:false` 时**不返回控制点**，' +
        '只给 `kind` 与 `curveSummary`（点数量 / 是否闭合），适合先看规模；要改某条轴线前再用默认值读取完整曲线。' +
        '只读工具，不改文档、不需要确认。',
      parameters: LIST_PARAMETERS,
      impact: 'read',
      execute: async (args) => {
        if (!documentOpen()) return fail(t('struct.axisAi.noDocument'))
        if (fetchImpl === null) return fail(t('struct.axisAi.noFetch'))
        const includeCurve = args.includeCurve !== false
        const response = await requestJson(fetchImpl, AXES_ENDPOINT, {
          headers: { accept: 'application/json' },
        })
        if (
          response.ok !== true ||
          response.body?.ok !== true ||
          !Array.isArray(response.body.axes)
        ) {
          return failureOf(response, t('struct.axisAi.listFailed'))
        }
        const axes = response.body.axes.map((axis) => summarizeAxis(axis, includeCurve))
        const result = {
          ok: true,
          count: axes.length,
          nextAxisId: Number.isInteger(response.body.nextAxisId) ? response.body.nextAxisId : null,
          axes,
        }
        if (Array.isArray(response.body.issues) && response.body.issues.length > 0) {
          result.issues = response.body.issues
        }
        return result
      },
    }),

    define({
      name: AXES_AI_TOOL_NAMES.create,
      title: '批量创建轴线',
      description:
        '向当前文档批量追加 1..N 条轴线（`POST /api/struct/axes`，**一条请求 = 一条 undo**）。' +
        '每项 `{ name?, curve, visible? }`；`curve` 是 GeoCurveShape（line / polyline / arc / ellipse / ' +
        'nurbs-curve / polycurve），id 由服务端水位线分配，不要自带 id。成功返回 `createdIds / nextAxisId / summary`；' +
        '失败把服务端 `issues` 原文带回来（例如曲线不合法、名称类型错），不会伪造已创建。成功后自动刷新视口叠加层。',
      parameters: CREATE_PARAMETERS,
      impact: 'reversible',
      execute: async (args) => {
        const gate = writeGate()
        if (gate !== null) return gate
        const axes = args.axes
        if (!Array.isArray(axes) || axes.length === 0) {
          return fail(t('struct.axisAi.axesRequired'), ['axes：至少 1 条轴线'])
        }
        for (const [index, item] of axes.entries()) {
          if (!isRecord(item)) {
            return fail(t('struct.axisAi.badArgs', { issues: `axes[${index}]：应为对象` }), [
              `axes[${index}]：应为对象`,
            ])
          }
          if (!isRecord(item.curve)) {
            return fail(
              t('struct.axisAi.badArgs', { issues: `axes[${index}].curve：应为曲线对象` }),
              [`axes[${index}].curve：应为曲线对象`],
            )
          }
        }
        // 只转发契约字段：请求项里的 id 由服务端分配，AI 传了也不采用。
        const requestAxes = axes.map((item) => ({
          ...(item.name === undefined ? {} : { name: item.name }),
          curve: item.curve,
          ...(item.visible === undefined ? {} : { visible: item.visible }),
        }))
        const response = await requestJson(fetchImpl, AXES_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ axes: requestAxes }),
        })
        if (response.ok !== true || response.body?.ok !== true) {
          return failureOf(response, t('struct.axisAi.createFailed'))
        }
        const createdIds = Array.isArray(response.body.createdIds) ? response.body.createdIds : []
        const byId = new Map(
          (Array.isArray(response.body.axes) ? response.body.axes : []).map((axis) => [
            axis?.id,
            axis,
          ]),
        )
        const created = createdIds.map((id) => summarizeAxis(byId.get(id) ?? { id }, true))
        await refreshAfterWrite()
        const result = {
          ok: true,
          createdIds,
          nextAxisId: Number.isInteger(response.body.nextAxisId) ? response.body.nextAxisId : null,
          summary: { count: created.length, axes: created },
        }
        if (Array.isArray(response.body.issues) && response.body.issues.length > 0) {
          result.issues = response.body.issues
        }
        return result
      },
    }),

    define({
      name: AXES_AI_TOOL_NAMES.update,
      title: '修改一条轴线',
      description:
        '按 id 修改一条轴线的 `name` / `curve` / `visible`（`PATCH /api/struct/axes/:id`，一条 undo）。' +
        '`patch` 必须是非空对象，只发改动字段：改曲线时给完整 GeoCurveShape，改可见性给布尔值。' +
        '成功返回更新后摘要；空 patch、id 不是正整数、服务端拒绝都返回 `{ ok:false, message, issues }`。成功后自动刷新视口叠加层。',
      parameters: UPDATE_PARAMETERS,
      impact: 'reversible',
      execute: async (args) => {
        const gate = writeGate()
        if (gate !== null) return gate
        const id = args.id
        if (!isPositiveInteger(id)) {
          return fail(t('struct.axisAi.idInvalid'), ['id：必须是正整数'])
        }
        const patch = args.patch
        if (!isRecord(patch) || Object.keys(patch).length === 0) {
          return fail(t('struct.axisAi.patchEmpty'), ['patch：至少一个字段'])
        }
        const response = await requestJson(
          fetchImpl,
          `${AXES_ENDPOINT}/${encodeURIComponent(String(id))}`,
          {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(patch),
          },
        )
        if (response.ok !== true || response.body?.ok !== true) {
          return failureOf(response, t('struct.axisAi.updateFailed'))
        }
        await refreshAfterWrite()
        const result = {
          ok: true,
          axis: summarizeAxis(response.body.axis ?? { id }, true),
        }
        if (Array.isArray(response.body.issues) && response.body.issues.length > 0) {
          result.issues = response.body.issues
        }
        return result
      },
    }),

    define({
      name: AXES_AI_TOOL_NAMES.delete,
      title: '删除一条轴线',
      description:
        '按 id 删除一条轴线（`DELETE /api/struct/axes/:id`，一条 undo，**不级联**构件 / 节点）。' +
        '成功返回 `{ removedId, remaining }`（remaining = 删除后文档里的轴线条数）。' +
        'id 不存在或不是正整数时返回 `{ ok:false, message, issues }`，不伪造删除。成功后自动刷新视口叠加层。',
      parameters: DELETE_PARAMETERS,
      impact: 'reversible',
      execute: async (args) => {
        const gate = writeGate()
        if (gate !== null) return gate
        const id = args.id
        if (!isPositiveInteger(id)) {
          return fail(t('struct.axisAi.idInvalid'), ['id：必须是正整数'])
        }
        const response = await requestJson(
          fetchImpl,
          `${AXES_ENDPOINT}/${encodeURIComponent(String(id))}`,
          {
            method: 'DELETE',
            headers: { accept: 'application/json' },
          },
        )
        if (response.ok !== true || response.body?.ok !== true) {
          return failureOf(response, t('struct.axisAi.deleteFailed'))
        }
        await refreshAfterWrite()
        const axes = Array.isArray(response.body.axes) ? response.body.axes : null
        const result = {
          ok: true,
          removedId: Number.isInteger(response.body.removedId) ? response.body.removedId : id,
          remaining: axes === null ? null : axes.length,
          ...(axes === null ? {} : { remainingIds: axes.map((axis) => axis?.id) }),
        }
        if (Array.isArray(response.body.issues) && response.body.issues.length > 0) {
          result.issues = response.body.issues
        }
        return result
      },
    }),
  ]
}
