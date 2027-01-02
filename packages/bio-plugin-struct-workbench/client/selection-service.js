/**
 * 结构设计的**选择服务生产者**（`bio.selection.v1`）。
 *
 * 工作台的选中是两份状态（见 `client/store.js`）：
 *
 *  - `state.selection`：**主选中** `{kind, id}`（属性面板/模型树跟着它）；
 *  - `state.selectionSet`：视口广播的集合 `{members, nodes}`（框选/Shift 追加）。
 *
 * 本服务把它们合并成带命名空间前缀的 id，避免"构件 3"与"节点 3"在一份快照
 * 里撞车：
 *
 *  - 构件 → `member:<id>`，`items[].kind = 'member'`，label `构件#<id>`；
 *  - 节点 → `node:<id>`，`items[].kind = 'node'`，label `节点#<id>`。
 *
 * 只收进 `member` / `node` 两类主选中：材料/截面/编组/连接不是画布上的
 * "构件或节点"，把它们塞进这个服务会让 AI 读到"已选中 1 个构件"却找不到
 * 那根构件。编组选中如果同步进了 `selectionSet.members`，仍按集合口径计入。
 *
 * 纯逻辑 + 注入：不 import store 单例；`getState` / `subscribe` 由插件在
 * `apply` 时注入（测试可以各建一个 store）。
 */

/** 服务 id：`PluginServices` 要求 `<plugin>.<name>.v<major>`。 */
import { t } from './i18n.js'

export const BIO_SELECTION_SERVICE_ID = 'bio.selection.v1'

/** 领域标识。 */
export const SELECTION_DOMAIN = 'struct'

/** 契约上限。 */
const ID_LIMIT = 500
const ITEM_LIMIT = 50

/** 无选择时的固定文案（契约原文）。 */
const EMPTY_SUMMARY_KEY = 'workbench.selection.empty'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 正整数 id（跨包广播可能带字符串/浮点/负数：一律不猜）。 */
function positiveId(value) {
  const id = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

/** 空快照正文（不含 revision）。 */
function emptyBody() {
  return {
    domain: SELECTION_DOMAIN,
    count: 0,
    ids: [],
    items: [],
    faces: [],
    summary: t(EMPTY_SUMMARY_KEY),
  }
}

/** 从 store 状态组装快照正文（不含 revision）。 */
function buildBody(state) {
  if (!isRecord(state)) return emptyBody()

  const selectionSet = isRecord(state.selectionSet) ? state.selectionSet : null
  const members = []
  const nodes = []
  const seenMembers = new Set()
  const seenNodes = new Set()

  const pushMember = (value) => {
    const id = positiveId(value)
    if (id === null || seenMembers.has(id)) return
    seenMembers.add(id)
    members.push(id)
  }
  const pushNode = (value) => {
    const id = positiveId(value)
    if (id === null || seenNodes.has(id)) return
    seenNodes.add(id)
    nodes.push(id)
  }

  // 集合优先（视口多选）；主选中只补"集合里还没有"的那一个。
  if (selectionSet !== null) {
    for (const value of Array.isArray(selectionSet.members) ? selectionSet.members : []) {
      pushMember(value)
    }
    for (const value of Array.isArray(selectionSet.nodes) ? selectionSet.nodes : []) {
      pushNode(value)
    }
  }
  const primary = isRecord(state.selection) ? state.selection : null
  if (primary !== null) {
    const id = positiveId(primary.id)
    if (id !== null) {
      if (primary.kind === 'node') pushNode(id)
      else if (primary.kind === 'member') pushMember(id)
    }
  }

  // 截断后的快照只放前 500 条；真实数量另算（`truncated` 用）。
  const total = members.length + nodes.length
  const ids = []
  const items = []
  const add = (id, kind, label) => {
    if (ids.length >= ID_LIMIT) return
    ids.push(id)
    if (items.length < ITEM_LIMIT) items.push({ id, kind, label })
  }
  for (const id of members) {
    add(`member:${id}`, 'member', t('workbench.selection.member-item', { id }))
  }
  for (const id of nodes) {
    add(`node:${id}`, 'node', t('workbench.selection.node-item', { id }))
  }

  if (ids.length === 0) return { ...emptyBody(), count: 0 }

  // 摘要按**快照里能看到的**构件/节点计数（与 count = ids.length 同口径；
  // 超出 500 的真实数量由 `truncated: true` 表达，不在这里编一个不一致的 N）。
  const shownMembers = Math.min(members.length, ID_LIMIT)
  const shownNodes = Math.min(nodes.length, Math.max(0, ID_LIMIT - shownMembers))
  const parts = []
  if (shownMembers > 0) {
    parts.push(t('workbench.selection.members-count', { count: shownMembers }))
  }
  if (shownNodes > 0) {
    parts.push(t('workbench.selection.nodes-count', { count: shownNodes }))
  }
  const summary = t('workbench.selection.summary', {
    parts: parts.join(t('workbench.list-separator')),
  })

  return {
    domain: SELECTION_DOMAIN,
    count: ids.length,
    ids,
    items,
    faces: [],
    summary,
    ...(total > ID_LIMIT ? { truncated: true } : {}),
  }
}

/** 快照正文的稳定键（不含 revision）。 */
function bodyKey(body) {
  return JSON.stringify({
    domain: body.domain,
    count: body.count,
    ids: body.ids,
    items: body.items,
    faces: body.faces,
    summary: body.summary,
    truncated: body.truncated === true,
  })
}

const EMPTY_KEY = bodyKey(emptyBody())

/**
 * 建一个结构选择服务。
 *
 * @param {object} options
 * @param {() => object|null} options.getState 取工作台 store 的状态（`state.selection` / `state.selectionSet`）
 * @param {(listener: () => void) => (() => void)} [options.subscribe]
 *   订阅 store 变化（`store.subscribe`）；服务内部负责转成"选择真变了才通知"。
 * @returns {{
 *   get: () => object,
 *   subscribe: (listener: (snapshot: object) => void) => () => void,
 *   notifyChanged: () => void,
 *   dispose: () => void,
 * }}
 */
export function createSelectionService(options = {}) {
  const getState = typeof options.getState === 'function' ? options.getState : () => null

  const listeners = new Set()
  let revision = 0
  let lastKey = EMPTY_KEY
  let disposed = false

  /** 当前快照；每次现算，不缓存 store 引用。 */
  function get() {
    let state = null
    try {
      state = getState()
    } catch {
      // store 在重连/销毁窗口里可能暂时不可读：按空选择处理，get 永不抛。
      state = null
    }
    return { ...buildBody(state), revision }
  }

  /** store 任何状态变了：只有选择内容真变才 +revision 并通知。 */
  function notifyChanged() {
    if (disposed) return
    let state = null
    try {
      state = getState()
    } catch {
      state = null
    }
    const body = buildBody(state)
    const key = bodyKey(body)
    if (key === lastKey) return
    lastKey = key
    revision += 1
    const snapshot = { ...body, revision }
    for (const listener of [...listeners]) {
      try {
        listener(snapshot)
      } catch (error) {
        console.error('[bio-plugin-struct-workbench] bio.selection.v1 订阅方抛错：', error)
      }
    }
  }

  /** 订阅选择变化；返回退订（幂等）。 */
  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('bio.selection.v1 subscribe(listener) 需要函数')
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /** 卸载：先退订 store，再停止通知并清空监听。 */
  function dispose() {
    if (disposed) return
    disposed = true
    if (typeof offStore === 'function') {
      offStore()
      offStore = null
    }
    listeners.clear()
  }

  /** store 订阅（订阅失败不能拖垮插件装配；此时服务退化为只能 `get()`）。 */
  let offStore = null
  if (typeof options.subscribe === 'function') {
    try {
      const off = options.subscribe(() => notifyChanged())
      offStore = typeof off === 'function' ? off : null
    } catch (error) {
      console.warn('[bio-plugin-struct-workbench] 选择服务订阅 store 失败：', error)
    }
  }

  return { get, subscribe, notifyChanged, dispose }
}
