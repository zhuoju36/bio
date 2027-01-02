import { t } from './i18n.js'
/**
 * 二维制图的**选择服务生产者**（`bio.selection.v1`）。
 *
 * 纯逻辑 + 注入：本模块不 import 视口、不碰 DOM，`getEditor` 由插件在 `apply`
 * 时注入（读 `window.__draftViewportApi?.editor`）。这样 Node 单测可以直接把
 * 一个 `{ entities, selection }` 替身喂进来，不需要浏览器。
 *
 * 口径（见 `docs/selection-service.md`）：
 *
 *  - `get()` **永不抛**：editor 缺失、`entities`/`selection` 形状不对、甚至
 *    `getEditor` 自己抛错，都返回空快照（不是 `null`；`null` 只表示服务未就绪）；
 *  - `revision` 只在快照内容**真变化**时 +1；同值重复 `notifyChanged()` 不通知；
 *  - `ids` 最多 500 条、`items` 最多 50 条；超限截断并置 `truncated: true`；
 *  - `label` 是给 AI 读的一句话（`矩形#3` / `直线#5`），不塞几何。
 */

/** 服务 id：`PluginServices` 要求 `<plugin>.<name>.v<major>`。 */
export const BIO_SELECTION_SERVICE_ID = 'bio.selection.v1'

/** 领域标识；消费侧据此决定怎么解释 id。 */
export const SELECTION_DOMAIN = '2d'

/** 契约上限。 */
const ID_LIMIT = 500
const ITEM_LIMIT = 50

/** 无选择时的固定文案（契约原文）。 */
const EMPTY_SUMMARY = t("cad.selection.no-object-selected")

/**
 * 图元种类 → 中文。
 *
 * 与本包 `client/properties.js` 的 `KIND_LABELS` / `client/tools.js` 的
 * `TOOLS.*.label` 同口径；`rectangle` 在本编辑器里会落成四条 line，但历史图纸
 * 或外部 DXF 可能保存该 kind，保留映射避免退化成英文原文。
 */
const KIND_LABELS = Object.freeze({
  line: t("cad.selection.line"),
  circle: t("cad.commands.circle"),
  arc: t("cad.commands.arc"),
  polyline: t("cad.commands.polyline"),
  point: t("cad.commands.point"),
  text: t("cad.commands.text"),
  mtext: t("cad.properties.multiline-text"),
  insert: t("cad.properties.block-insert"),
  dimension: t("cad.commands.dimension"),
  viewport: t("cad.commands.viewport"),
  rectangle: t("cad.commands.rectangle"),
  other: t("cad.properties.other"),
})

/**
 * 单个图元的可读标签：`种类#id`。
 *
 * 未知种类用 kind 原文（不假装认识）；连 kind 都没有时退回 `#id`。
 *
 * @param {{id?: unknown, kind?: unknown}} entity
 * @returns {string}
 */
export function labelOfEntity(entity) {
  if (entity === null || typeof entity !== 'object') return ''
  const id = String(entity.id)
  const kind = typeof entity.kind === 'string' ? entity.kind : ''
  if (kind === '') return `#${id}`
  return `${KIND_LABELS[kind] ?? kind}#${id}`
}

/** 空快照的正文（不含 revision）。 */
function emptyBody() {
  return {
    domain: SELECTION_DOMAIN,
    count: 0,
    ids: [],
    items: [],
    faces: [],
    summary: EMPTY_SUMMARY,
  }
}

/**
 * 从 editor 现算快照正文（不含 revision）。
 *
 * 不缓存 editor 引用：视口会随工作区重挂，缓存一个旧 editor 会让 `get()` 永远
 * 返回上一张图的选择。
 */
function readBody(getEditor) {
  let editor
  try {
    editor = getEditor()
  } catch {
    return emptyBody()
  }
  if (editor === null || typeof editor !== 'object') return emptyBody()

  const entities = Array.isArray(editor.entities) ? editor.entities : []
  let selected = []
  const selection = editor.selection
  try {
    if (selection instanceof Set || Array.isArray(selection)) {
      selected = [...selection]
    } else if (
      selection !== null &&
      typeof selection === 'object' &&
      typeof selection[Symbol.iterator] === 'function'
    ) {
      selected = [...selection]
    }
  } catch {
    // 坏掉的选择集只影响选择，不影响图元表：按空选择处理。
    selected = []
  }

  // id → 图元。id 在 DXF 里是 number，但外部/测试替身可能给 string：统一按
  // String 索引，输出仍用选择集里的原始 id。
  const byId = new Map()
  for (const entity of entities) {
    if (entity === null || typeof entity !== 'object') continue
    byId.set(String(entity.id), entity)
  }

  const ids = selected.slice(0, ID_LIMIT)
  const items = []
  const labels = []
  for (let index = 0; index < selected.length; index += 1) {
    if (items.length >= ITEM_LIMIT) break
    const id = selected[index]
    const entity = byId.get(String(id))
    if (entity === undefined) {
      items.push({ id })
      if (labels.length < 3) labels.push(`#${String(id)}`)
      continue
    }
    const label = labelOfEntity(entity)
    const item = { id, label }
    if (typeof entity.kind === 'string') item.kind = entity.kind
    items.push(item)
    if (labels.length < 3) labels.push(label)
  }

  const count = ids.length
  if (count === 0) return { ...emptyBody(), count }

  const shown = labels.slice(0, 3).join(t('cad.list.separator'))
  const suffix = count > 3 ? t("cad.selection.p0-more", { p0: String(count) }) : ''
  return {
    domain: SELECTION_DOMAIN,
    count,
    ids,
    items,
    faces: [],
    summary: t("cad.selection.p0-entities-selected-p1p2", { p0: String(count), p1: String(shown), p2: String(suffix) }),
    ...(selected.length > ID_LIMIT ? { truncated: true } : {}),
  }
}

/** 比较快照正文的稳定键（不含 revision：revision 是变化的**结果**）。 */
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
 * 建一个二维选择服务。
 *
 * @param {object} options
 * @param {() => ({entities?: Array<{id: unknown, kind?: string}>, selection?: Iterable<unknown>}|null)} options.getEditor
 *   取当前 editor；拿不到时返回 null/undefined（`get()` 给空快照）。
 * @param {() => number} [options.now] 预留时钟注入（当前快照契约没有时间字段，
 *   保留给将来做节流/去抖；不传不影响行为）。
 * @returns {{
 *   get: () => object,
 *   subscribe: (listener: (snapshot: object) => void) => () => void,
 *   notifyChanged: () => void,
 *   dispose: () => void,
 * }}
 */
export function createSelectionService(options = {}) {
  const getEditor = typeof options.getEditor === 'function' ? options.getEditor : () => null

  const listeners = new Set()
  let revision = 0
  /** 上一次**已通知**的快照正文键：同值不重复通知。 */
  let lastKey = EMPTY_KEY
  let disposed = false

  /** 当前快照；每次现算，不缓存 editor 引用。 */
  function get() {
    return { ...readBody(getEditor), revision }
  }

  /**
   * 选择可能变了：重新算快照，内容真的变了才 +revision 并通知订阅方。
   *
   * 由插件监听 `bio:draft-state-change` 调用（视口每次状态变化都会派发）；
   * 也允许测试/脚本直接调用。同步派发：二维的事件已经是"一次变化一次事件"，
   * 不需要再合并。
   */
  function notifyChanged() {
    if (disposed) return
    const body = readBody(getEditor)
    const key = bodyKey(body)
    if (key === lastKey) return
    lastKey = key
    revision += 1
    const snapshot = { ...body, revision }
    for (const listener of [...listeners]) {
      try {
        listener(snapshot)
      } catch (error) {
        // 一个订阅方炸掉不能影响其它订阅方，也不能把异常抛回视口的事件循环。
        console.error('[bio-plugin-cad] bio.selection.v1 订阅方抛错：', error)
      }
    }
  }

  /** 订阅选择变化；返回退订（幂等）。 */
  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError(t("cad.selection.bio-selection-v1-subscribe-listener-requires-fun"))
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /** 卸载：停止通知并释放监听（之后 `notifyChanged()` 是 no-op）。 */
  function dispose() {
    disposed = true
    listeners.clear()
  }

  return { get, subscribe, notifyChanged, dispose }
}
