/**
 * 文档级**体块语义存储**（ADR-0066 **M1**）。
 *
 * M0 只冻结了 `LevelTable` / `BuildingSpec` 的结构与**键名常量**；M1 把它们
 * 收进**一条**文档级记录，避免"标高表一个键、每栋楼一个对象键、轴网又一个键"
 * 带来的多次写与多份 undo：
 *
 * ```text
 * ArchDocument.userStrings['bio.arch-mass.doc.v1'] = serializeDocStore(value)
 * ```
 *
 * ## 数据契约（M1 冻结）
 *
 * ```json
 * {
 *   "version": 1,
 *   "levels": { "version": 1, "levels": [{ "id": "L1", "name": "1F", "elevation": 0, "height": 3000 }] },
 *   "buildings": { "<bodyId>": { "version": 1, "useType": "住宅", "counted": true, "wwr": 0.4 } },
 *   "grids": { "x": { "values": [0, 6000, 12000] }, "y": { "values": [0, 6000] },
 *              "labels": { "x": "①②③", "y": "ⒶⒷ" } }
 * }
 * ```
 *
 * | 字段 | 口径 |
 * |---|---|
 * | `levels` | M0 `LevelTable` 原样内嵌（`{version, levels[]}`），单位 mm |
 * | `buildings` | 键是 `sceneMesh()` 的 `bodyId`；值按 M0 `BuildingSpec` 校验 |
 * | `grids.x` / `grids.y` | 正交轴网在 X / Y 方向上的轴线坐标（mm），排序去重 |
 * | `grids.labels` | 可选的轴号串（如 `①②③` / `ⒶⒷ`），M1 只持久化、不画气泡 |
 *
 * `grids` 缺省（旧文档 / 第一次写建筑）时归一化成 `{x:{values:[]}, y:{values:[]},
 * labels:{}}`；`buildings` 缺省 `{}`。未知字段一律丢弃，键序固定为
 * `version, levels, buildings, grids`，`buildings` 的 bodyId 按键名排序，
 * 保证同一份数据序列化结果稳定（测试可直接比较字符串）。
 *
 * ## 读改写与坏数据
 *
 * 所有写路径都是**读-改-写**：先 `GET /api/geo/state` 拿文档，改本插件那一个
 * 键，再 `POST /api/geo/document`（整体替换 `userStrings`，所以必须把其它键
 * 原样合并回去）。一次写 = **一条 undo**。
 *
 * **坏 JSON / 坏结构绝不覆盖**：`readDocStore` 返回 `{ok:false, reason}`；
 * `setLevels` / `setBuilding` / `removeBuilding` / `setGrids` 读到坏记录时同样
 * 返回失败并说明"已拒绝写入以避免覆盖"，不静默清空文档。只有调用方显式调用
 * `writeDocStore(next)` 才允许整体替换这个键。
 *
 * 失败一律返回 `{ok:false, message, status?}`（解析失败额外带 `reason`），
 * **从不抛异常**——插件是服务端原样下发的浏览器模块，一次网络抖动不该让面板 /
 * 装配炸掉。
 *
 * ## 变更推送
 *
 * 订阅方只在本会话**自己的读成功 / 写成功**后收到通知：`readDocStore()` 成功
 * 也通知一次（哪怕值没变）——启动恢复是订阅方第一次拿到文档语义的时机，
 * 指标插件曾因"读成功不通知"在页面刷新后永远看到 null。
 *
 * 纯逻辑部分（`normalizeDocStore` / `parseGridValueList` 等）不碰 DOM、不碰
 * three；`createDocumentStore` 只依赖注入的 `fetch`，Node 单测与浏览器跑同一份。
 */

import { t } from '../i18n.js'
import { normalizeBuildingSpec } from './building-spec.js'
import { normalizeLevelTable } from './level-table.js'

/** 文档级 `userStrings` 的持久化键（值为 `serializeDocStore` 的紧凑 JSON）。 */
export const DOC_STORE_KEY = 'bio.arch-mass.doc.v1'

/** 体块语义记录的契约版本。 */
export const DOC_STORE_VERSION = 1

/** 跨插件只读服务 id（`arch-mass.context.v1`）。 */
export const DOC_CONTEXT_SERVICE_ID = 'arch-mass.context.v1'

/** 轴网的两个正交方向（顺序固定：先 X 后 Y）。 */
export const GRID_AXES = Object.freeze(['x', 'y'])

/** 这些路径与 `server.ts` 的 `/api/geo/*` 路由一一对应。 */
const STATE_URL = '/api/geo/state'
const DOCUMENT_URL = '/api/geo/document'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 失败对象：解析类失败带 `reason`，HTTP 类失败带 `status`。 */
function failure(message, extra) {
  const result = { ok: false, message }
  if (extra !== undefined && extra !== null) Object.assign(result, extra)
  return result
}

/** 默认标高表：1 层 / 1F / 0–3000 mm（第一次写建筑或轴网时的打底值）。 */
export function defaultLevelTable() {
  return {
    version: 1,
    levels: [{ id: 'L1', name: '1F', elevation: 0, height: 3000 }],
  }
}

/** 空轴网：两个方向都没有轴线，没有轴号。 */
export function emptyGrids() {
  return { x: { values: [] }, y: { values: [] }, labels: {} }
}

/**
 * 一条**完整、合法**的空白体块语义记录（第一次写时打底）。
 *
 * 为什么不给 `levels: null`：写建筑标注时如果还没有标高表，下游面板/叠加层
 * 需要一张可用的表才能显示楼层。默认 1 层是显式打底，不是"推断用户要几层"。
 */
export function defaultDocStore() {
  return {
    version: DOC_STORE_VERSION,
    levels: defaultLevelTable(),
    buildings: {},
    grids: emptyGrids(),
  }
}

/** 轴线坐标数组归一化：有限数、升序、去重（重复轴线没有意义）。 */
function normalizeAxisValues(values, axis, errors) {
  if (values === undefined) return []
  if (!Array.isArray(values)) {
    errors.push(t('archmass.grids-0-values-must-be-an-array-of-numbers', { 0: axis }))
    return []
  }
  const parsed = []
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (!isFiniteNumber(value)) {
      errors.push(t('archmass.grids-0-values-1-must-be-a-finite-number-mm', { 0: axis, 1: index }))
      return []
    }
    parsed.push(value)
  }
  return [...new Set(parsed)].sort((a, b) => a - b)
}

/**
 * 校验并归一化轴网。**不抛异常**。
 *
 * @param {unknown} input
 * @returns {{ok:true, value:{x:{values:number[]},y:{values:number[]},labels:{x?:string,y?:string}}}
 *   | {ok:false, errors:string[]}}
 */
export function normalizeGrids(input) {
  /** @type {string[]} */
  const errors = []
  if (input === undefined || input === null) {
    return { ok: true, value: emptyGrids() }
  }
  if (!isRecord(input)) {
    return { ok: false, errors: [t('archmass.grids-must-be-an-object')] }
  }
  const value = { x: { values: [] }, y: { values: [] }, labels: {} }
  for (const axis of GRID_AXES) {
    const raw = input[axis]
    if (raw === undefined || raw === null) continue
    if (!isRecord(raw)) {
      errors.push(t('archmass.grids-0-must-be-an-object', { 0: axis }))
      continue
    }
    value[axis] = { values: normalizeAxisValues(raw.values, axis, errors) }
  }
  if (input.labels !== undefined && input.labels !== null) {
    if (!isRecord(input.labels)) {
      errors.push(t('archmass.grids-labels-must-be-an-object'))
    } else {
      for (const axis of GRID_AXES) {
        const label = input.labels[axis]
        if (label === undefined) continue
        if (typeof label !== 'string') {
          errors.push(t('archmass.grids-labels-0-must-be-a-string', { 0: axis }))
          continue
        }
        const trimmed = label.trim()
        if (trimmed !== '') value.labels[axis] = trimmed
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value }
}

/**
 * 校验并归一化整条体块语义记录。**不抛异常**。
 *
 * @param {unknown} input
 * @returns {{ok:true, value:{version:1, levels:object, buildings:Record<string,object>, grids:object}}
 *   | {ok:false, errors:string[]}}
 */
export function normalizeDocStore(input) {
  /** @type {string[]} */
  const errors = []
  if (!isRecord(input)) {
    return { ok: false, errors: [t('archmass.the-massing-semantics-record-must-be-an-object')] }
  }
  if (input.version !== DOC_STORE_VERSION) {
    errors.push(t('archmass.version-must-be-0', { 0: DOC_STORE_VERSION }))
  }

  const levels = normalizeLevelTable(input.levels)
  if (!levels.ok) {
    for (const error of levels.errors) errors.push(`levels：${error}`)
  }

  /** @type {Record<string, object>} */
  const buildings = {}
  if (input.buildings !== undefined && input.buildings !== null) {
    if (!isRecord(input.buildings)) {
      errors.push(t('archmass.buildings-must-be-an-object-bodyid-buildingspec'))
    } else {
      // 键名排序：同一组单体换输入顺序时序列化字符串不变。
      for (const bodyId of Object.keys(input.buildings).sort()) {
        const trimmed = bodyId.trim()
        if (trimmed === '') {
          errors.push(t('archmass.a-building-s-bodyid-cannot-be-an-empty-string'))
          continue
        }
        const spec = normalizeBuildingSpec(input.buildings[bodyId])
        if (!spec.ok) {
          for (const error of spec.errors) errors.push(`buildings[${trimmed}]：${error}`)
          continue
        }
        buildings[trimmed] = spec.value
      }
    }
  }

  const grids = normalizeGrids(input.grids)
  if (!grids.ok) {
    for (const error of grids.errors) errors.push(`grids：${error}`)
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      version: DOC_STORE_VERSION,
      levels: levels.value,
      buildings,
      grids: grids.value,
    },
  }
}

/**
 * 序列化为**紧凑 JSON**（键序稳定、无空白），用于 `userStrings`。
 *
 * 只接受合法记录：非法输入抛 `TypeError`（编程错误；用户数据请先
 * `normalizeDocStore`）。
 */
export function serializeDocStore(value) {
  const normalized = normalizeDocStore(value)
  if (!normalized.ok) {
    throw new TypeError(t('archmass.invalid-massing-semantics-record-0', { 0: normalized.errors.join('；') }))
  }
  return JSON.stringify(normalized.value)
}

/**
 * 解析持久化文本。坏 JSON / 坏结构 → `{ ok:false, reason }`，**不抛异常**。
 */
export function parseDocStore(text) {
  if (typeof text !== 'string') {
    return { ok: false, reason: t('archmass.massing-semantics-record-text-must-be-a-string') }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, reason: t('archmass.massing-semantics-json-parse-failed-0', { 0: String(error) }) }
  }
  const normalized = normalizeDocStore(parsed)
  if (!normalized.ok) {
    return { ok: false, reason: normalized.errors.join('；') }
  }
  return { ok: true, value: normalized.value }
}

/**
 * 解析面板/命令里的轴网输入：逗号（中英文）、空格、分号、顿号分隔。
 *
 * 空串 = 清空该方向（合法）。任一 token 不是有限数 → 整条拒绝并给可读原因
 * （不静默丢掉坏值）。
 *
 * @param {unknown} input
 * @returns {{ok:true, values:number[]} | {ok:false, reason:string}}
 */
export function parseGridValueList(input) {
  if (typeof input !== 'string') {
    return { ok: false, reason: t('archmass.grid-input-must-be-a-string') }
  }
  const trimmed = input.trim()
  if (trimmed === '') return { ok: true, values: [] }
  const tokens = trimmed.split(/[\s,，、;；]+/).filter((token) => token !== '')
  /** @type {number[]} */
  const values = []
  for (const token of tokens) {
    const value = Number(token)
    if (!isFiniteNumber(value)) {
      return { ok: false, reason: t('archmass.0-is-not-a-valid-number-separate-with-commas-or', { 0: token }) }
    }
    values.push(value)
  }
  return { ok: true, values }
}

/**
 * 建一个文档级体块语义会话。
 *
 * @param {{
 *   fetch: (input: string, init?: object) => Promise<{ok?: boolean, status?: number, json: () => Promise<unknown>}>,
 *   notify?: (message: string, kind?: 'info' | 'warn' | 'error') => void,
 * }} options
 */
export function createDocumentStore(options) {
  if (typeof options?.fetch !== 'function') {
    throw new TypeError(t('archmass.createdocumentstore-needs-an-injected-fetch'))
  }
  const fetchImpl = options.fetch
  const notifyFn = typeof options.notify === 'function' ? options.notify : null

  /** 最近一次由本会话读到/写入的快照；外部改动不会更新它。 */
  let current = null
  /** @type {Set<(value: object | null) => void>} */
  const listeners = new Set()

  function report(message) {
    if (notifyFn === null) return
    try {
      notifyFn(message, 'warn')
    } catch {
      // notify 是宿主给的提示通道，它自己炸了不影响写路径。
    }
  }

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(current)
      } catch (error) {
        console.error('[bio-plugin-arch-mass] 体块语义订阅方抛错：', error)
      }
    }
  }

  /** 判定 HTTP 响应是否成功；假 fetch 只给 status 也应按它判断。 */
  function responseFailed(response) {
    if (response === null || typeof response !== 'object') return true
    if (response.ok === false) return true
    const status = response.status
    return typeof status === 'number' && status >= 400
  }

  function statusOf(response) {
    const status = response !== null && typeof response === 'object' ? response.status : undefined
    return typeof status === 'number' ? status : undefined
  }

  function failureWithStatus(message, status) {
    return status === undefined ? failure(message) : failure(message, { status })
  }

  /** GET /api/geo/state → document。 */
  async function fetchDocument() {
    let response
    try {
      response = await fetchImpl(STATE_URL, { method: 'GET' })
    } catch (error) {
      return failureWithStatus(t('archmass.failed-to-read-the-document-get-0-1', { 0: STATE_URL, 1: errorMessage(error) }))
    }
    if (responseFailed(response)) {
      return failureWithStatus(
        t('archmass.failed-to-read-the-document-get-0-http-1', { 0: STATE_URL, 1: String(statusOf(response) ?? 'unknown') }),
        statusOf(response),
      )
    }
    let body
    try {
      body = await response.json()
    } catch (error) {
      return failureWithStatus(
        t('archmass.failed-to-read-the-document-get-0-response-is', { 0: STATE_URL, 1: errorMessage(error) }),
      )
    }
    if (!isRecord(body) || body.ok !== true) {
      return failureWithStatus(t('archmass.failed-to-read-the-document-get-0-the-server', { 0: STATE_URL }))
    }
    if (!isRecord(body.document)) {
      return failureWithStatus(t('archmass.failed-to-read-the-document-get-0-the-response', { 0: STATE_URL }))
    }
    return { ok: true, document: body.document }
  }

  /** POST 文档级 userStrings；HTTP/网络错误统一成 `{ok:false,message,status?}`。 */
  async function postUserStrings(userStrings) {
    let response
    try {
      response = await fetchImpl(DOCUMENT_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userStrings }),
      })
    } catch (error) {
      return failureWithStatus(t('archmass.failed-to-write-the-document-post-0-1', { 0: DOCUMENT_URL, 1: errorMessage(error) }))
    }
    if (responseFailed(response)) {
      return failureWithStatus(
        t('archmass.failed-to-write-the-document-post-0-http-1', { 0: DOCUMENT_URL, 1: String(statusOf(response) ?? 'unknown') }),
        statusOf(response),
      )
    }
    let reply
    try {
      reply = await response.json()
    } catch {
      // 写成功但响应体不是 JSON（例如代理改写）：写入已被服务端接受。
      return { ok: true, body: null }
    }
    if (isRecord(reply) && reply.ok === false) {
      const error = isRecord(reply.error) ? reply.error : undefined
      const message =
        error !== undefined && typeof error.message === 'string'
          ? error.message
          : t('archmass.failed-to-write-the-document-post-0-the-server', { 0: DOCUMENT_URL })
      return failureWithStatus(message, statusOf(response))
    }
    return { ok: true, body: reply }
  }

  /** 从文档里取本插件的原始字符串（没有就是 undefined）。 */
  function docStoreText(document) {
    const userStrings = isRecord(document?.userStrings) ? document.userStrings : {}
    return userStrings[DOC_STORE_KEY]
  }

  /**
   * 从文档解析本插件记录：键不存在 → `value:null`（全新文档，不是错误）。
   * 坏 JSON / 坏结构 → 失败，且**不覆盖**。
   */
  function parseDocument(document) {
    const text = docStoreText(document)
    if (typeof text !== 'string') {
      return { ok: true, value: null, present: false }
    }
    const parsed = parseDocStore(text)
    if (!parsed.ok) {
      return {
        ok: false,
        reason: parsed.reason,
        message: t('archmass.0-in-the-document-cannot-be-parsed-1-the-write', { 0: DOC_STORE_KEY, 1: parsed.reason }),
      }
    }
    return { ok: true, value: parsed.value, present: true }
  }

  /** 保留文档级其它 userStrings，只替换/新增体块语义键。 */
  function mergeUserStrings(document, serialized) {
    const existing = isRecord(document?.userStrings) ? document.userStrings : {}
    return { ...existing, [DOC_STORE_KEY]: serialized }
  }

  /** 在当前文档上做读-改-写：一次 GET + 一次 POST = 一条 undo。 */
  async function mutate(reducer) {
    const read = await fetchDocument()
    if (!read.ok) {
      report(read.message)
      return read
    }
    const parsed = parseDocument(read.document)
    if (!parsed.ok) {
      report(parsed.message)
      return failure(parsed.message, { reason: parsed.reason })
    }
    const base = parsed.value === null ? defaultDocStore() : parsed.value
    const next = reducer(base)
    if (next === null || typeof next !== 'object' || next.ok !== true) {
      const message = next?.message ?? t('archmass.massing-semantics-change-rejected')
      return failure(message)
    }
    const normalized = normalizeDocStore(next.value)
    if (!normalized.ok) {
      const message = t('archmass.invalid-massing-semantics-record-0-2', { 0: normalized.errors.join('；') })
      report(message)
      return failure(message)
    }
    const written = await postUserStrings(
      mergeUserStrings(read.document, serializeDocStore(normalized.value)),
    )
    if (!written.ok) {
      report(written.message)
      return written
    }
    current = normalized.value
    emit()
    const result = { ok: true, value: current }
    if (next.removed !== undefined) result.removed = next.removed
    return result
  }

  return {
    /** 当前快照（可能过时；外部改动不推送）。 */
    get() {
      return current
    },

    /**
     * GET `/api/geo/state` → 文档级体块语义。
     *
     * 键不存在不算错误：`{ok:true, value:null}`（全新文档）。坏 JSON / 坏结构
     * 返回 `{ok:false, reason, message}`，**不改快照、不通知订阅方**。
     *
     * 成功读到时**必须通知订阅方**（哪怕值没变）：启动恢复是消费方第一次拿到
     * 文档语义的时机。
     */
    async readDocStore() {
      const read = await fetchDocument()
      if (!read.ok) return read
      const parsed = parseDocument(read.document)
      if (!parsed.ok) {
        return failure(parsed.message, { reason: parsed.reason })
      }
      current = parsed.value
      emit()
      return { ok: true, value: current }
    },

    /**
     * 整体写文档级体块语义（显式覆盖）：先 GET 保留其它 userStrings，再一次
     * POST（一条 undo）。非法输入直接返回失败，不发请求。
     */
    async writeDocStore(next) {
      const normalized = normalizeDocStore(next)
      if (!normalized.ok) {
        const message = t('archmass.invalid-massing-semantics-record-0-2', { 0: normalized.errors.join('；') })
        report(message)
        return failure(message)
      }
      const read = await fetchDocument()
      if (!read.ok) {
        report(read.message)
        return read
      }
      const written = await postUserStrings(
        mergeUserStrings(read.document, serializeDocStore(normalized.value)),
      )
      if (!written.ok) {
        report(written.message)
        return written
      }
      current = normalized.value
      emit()
      return { ok: true, value: current }
    },

    /**
     * 写项目标高表（读-改-写，一条 undo）。
     *
     * @param {object} levels M0 `LevelTable`（`{version:1, levels:[...]}`）
     */
    async setLevels(levels) {
      const normalized = normalizeLevelTable(levels)
      if (!normalized.ok) {
        return failure(t('archmass.invalid-level-table-0', { 0: normalized.errors.join('；') }))
      }
      return mutate((base) => ({ ok: true, value: { ...base, levels: normalized.value } }))
    },

    /**
     * 写/覆盖一个单体的语义（读-改-写，一条 undo）。
     *
     * @param {string} bodyId `sceneMesh()` 里的 bodyId
     * @param {object} spec M0 `BuildingSpec`
     */
    async setBuilding(bodyId, spec) {
      if (typeof bodyId !== 'string' || bodyId.trim() === '') {
        return failure(t('archmass.setbuilding-needs-a-non-empty-bodyid'))
      }
      const normalized = normalizeBuildingSpec(spec)
      if (!normalized.ok) {
        return failure(t('archmass.invalid-building-spec-0', { 0: normalized.errors.join('；') }))
      }
      const id = bodyId.trim()
      return mutate((base) => ({
        ok: true,
        value: { ...base, buildings: { ...base.buildings, [id]: normalized.value } },
      }))
    },

    /**
     * 删除一个单体的语义（读-改-写，一条 undo）。记录不存在也返回成功
     * （`removed:false`），不把"本来就没有"报成错误。
     */
    async removeBuilding(bodyId) {
      if (typeof bodyId !== 'string' || bodyId.trim() === '') {
        return failure(t('archmass.removebuilding-needs-a-non-empty-bodyid'))
      }
      const id = bodyId.trim()
      return mutate((base) => {
        const buildings = { ...base.buildings }
        const removed = Object.hasOwn(buildings, id)
        delete buildings[id]
        return { ok: true, value: { ...base, buildings }, removed }
      })
    },

    /**
     * 写正交轴网（读-改-写，一条 undo）。`labels` 原样接收，面板一般沿用旧值。
     *
     * @param {object} grids `{x:{values}, y:{values}, labels?}`
     */
    async setGrids(grids) {
      const normalized = normalizeGrids(grids)
      if (!normalized.ok) {
        return failure(t('archmass.invalid-grids-0', { 0: normalized.errors.join('；') }))
      }
      return mutate((base) => ({ ok: true, value: { ...base, grids: normalized.value } }))
    },

    /** 订阅本会话读/写成功后的快照；返回退订。 */
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError(t('archmass.documentstore-subscribe-listener-needs-a'))
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    /** 清空订阅（插件卸载时调用；不发起网络请求）。 */
    dispose() {
      listeners.clear()
      current = null
    },
  }
}
