/**
 * **轮前/轮后文档快照与 diff 计数**：P273 的“简要结果”只从这里来。
 *
 * 每轮结束不再贴工具 JSON、不贴坐标、不贴逐条工具过程，只给一句按对象类型
 * 统计的数量，例如：
 *
 * ```
 * 已创建：点 2、直线 1；已修改：图层 1；已删除：圆 1；可用 undo 撤销。
 * ```
 *
 * 这句话必须来自**文档事实**，而不是模型自述或工具返回值：
 *
 *  - 轮开始时读一份只读快照（对象 id → 类型 + 内容 hash、图层 id → 内容 hash、
 *    undo 栈深度）；
 *  - 轮结束时再读一份，按 id 集合差算创建/删除，按内容 hash 变化算修改；
 *  - 图层单独统计（`图层` 不是对象类型，但在用户眼里就是“改了一个图层”）。
 *
 * 这一层同样是纯函数 + 只读探测：读不到文档源时返回 `null`，摘要退化为
 * “本轮未修改文档”，绝不编造数量。
 */

import { t } from './i18n.js'

/** 对象类型 → 中文标签（与界面/提示词同一套用词；未知类型保留英文 kind）。 */
export const KIND_LABELS = Object.freeze({
  point: '点',
  line: '直线',
  polyline: '折线',
  circle: '圆',
  arc: '圆弧',
  ellipse: '椭圆',
  spline: '样条',
  'trimmed-curve': '修剪曲线',
  'offset-curve': '偏移曲线',
  'nurbs-curve': 'NURBS 曲线',
  'planar-surface': '平面',
  'extrude-surface': '拉伸面',
  'revolve-surface': '旋转面',
  'loft-surface': '放样面',
  'sweep-surface': '扫掠面',
  'patch-surface': '嵌补面',
  'trimmed-surface': '修剪面',
  'joined-surface': '缝合面',
  'offset-surface': '偏移面',
  'shell-surface': '壳面',
  polysurface: '多重曲面',
  mesh: '网格',
  'linear-dimension': '尺寸标注',
  text: '文字',
  leader: '引线',
  level: '标高',
  'block-definition': '块定义',
  'block-instance': '块实例',
  layer: '图层',
})

/** 未知种类的兜底标签：`kind=foo` 仍然可读。 */
function labelOfKind(kind) {
  const text = typeof kind === 'string' ? kind : ''
  if (text === '') return t('ai.document.unknown-kind')
  if (Object.hasOwn(KIND_LABELS, text)) return t(`ai.document.kind.${text}`)
  return text
}

/** 是否是普通对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 安全读字段（getter 抛错当“没有”）。 */
function readField(target, key) {
  if (target === null || target === undefined) return undefined
  try {
    const raw = target[key]
    return typeof raw === 'function' ? undefined : raw
  } catch {
    return undefined
  }
}

/** 稳定序列化（按对象键排序），用作内容 hash 的输入。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    try {
      return JSON.stringify(value) ?? String(value)
    } catch {
      return String(value)
    }
  }
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

/** 内容指纹：只用于同一次会话内的前后比较，不承担安全职责。 */
function fingerprint(value) {
  const text = stableStringify(value)
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * 从宿主 / 调试钩子里找一个**同步**文档快照源。
 *
 * 只认能同步返回快照的对象：AI 一轮结束时要立刻算 diff，异步读服务端状态
 * 会让摘要晚到一拍。当前支持：
 *
 *  - 门面显式注入的 `api.document`（`snapshot()` / `state()`）；
 *  - 三维几何的调试钩子 `globalThis.__cad3dGeo`（`state()` → `{document,history}`）；
 *  - 二维图纸的 `globalThis.__draftViewportApi`（`state()` 或 `editor`）。
 *
 * @param {object|null|undefined} api 客户端插件 façade
 * @param {object} [globalObject] 全局对象（测试可注入）
 * @returns {object|undefined}
 */
export function resolveDocumentSource(api, globalObject = globalThis) {
  const candidates = []
  try {
    candidates.push(api?.document)
  } catch {
    // façade getter 抛错：当作没有该能力
  }
  if (globalObject !== null && globalObject !== undefined) {
    candidates.push(globalObject.__cad3dGeo, globalObject.__draftViewportApi)
  }
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue
    const type = typeof candidate
    if (type !== 'object' && type !== 'function') continue
    return candidate
  }
  return undefined
}

/** 读一份快照：源对象 → 原始 state（失败返回 null）。 */
function readRawState(source) {
  if (source === null || source === undefined) return null
  for (const method of ['state', 'snapshot', 'documentState']) {
    try {
      const read = source[method]
      if (typeof read !== 'function') continue
      const value = read.call(source)
      if (isRecord(value)) return value
    } catch {
      // 这个入口读不到就试下一个；文档没打开不是崩溃
    }
  }
  // 源本身就是快照（测试/调用方直接给对象）时直接接受。
  return isRecord(source) ? source : null
}

/** Geo 文档对象 → `{kind, id}`（只用 id/kind；内容另算）。 */
function objectEntriesOf(container) {
  const objects = Array.isArray(readField(container, 'objects'))
    ? readField(container, 'objects')
    : Array.isArray(readField(container, 'entities'))
      ? readField(container, 'entities')
      : null
  if (objects === null) return null
  const entries = []
  for (const object of objects) {
    if (!isRecord(object)) continue
    const id = typeof object.id === 'string' || typeof object.id === 'number' ? String(object.id) : ''
    if (id === '') continue
    const kind = typeof object.kind === 'string' ? object.kind : 'other'
    entries.push({ id, kind, hash: fingerprint(object) })
  }
  return entries
}

/** 图层数组 → `{id}`（内容另算）。 */
function layerEntriesOf(container) {
  const layers = readField(container, 'layers')
  if (!Array.isArray(layers)) return null
  const entries = []
  for (const layer of layers) {
    if (!isRecord(layer)) continue
    const id = typeof layer.id === 'string' || typeof layer.id === 'number' ? String(layer.id) : ''
    if (id === '') continue
    entries.push({ id, hash: fingerprint(layer) })
  }
  return entries
}

/** 历史深度（`history.depth`；没有就 0，`null` 表示读不到）。 */
function historyOf(raw) {
  const history = readField(raw, 'history')
  if (!isRecord(history)) return null
  return {
    depth: Number.isInteger(history.depth) && history.depth >= 0 ? history.depth : 0,
    canUndo: history.canUndo === true,
    canRedo: history.canRedo === true,
    ...(typeof history.undoLabel === 'string' ? { undoLabel: history.undoLabel } : {}),
  }
}

/**
 * 归一化一份文档快照。
 *
 * 接受三种形状（都只读）：
 *  1. `{ document: ArchDocument, history: {depth} }`（cad3d 调试钩子）；
 *  2. `{ objects, layers, history }`（宿主门面直接给）；
 *  3. `{ editor: { entities } }` 或 `{ entities }`（二维图纸）。
 *
 * @param {object|null} raw
 * @returns {{objects:Map<string,{kind:string,hash:string}>, layers:Map<string,{hash:string}>, history:{depth:number,canUndo:boolean,canRedo:boolean}|null, count:number}|null}
 */
export function normalizeDocumentSnapshot(raw) {
  if (!isRecord(raw)) return null
  const document = isRecord(raw.document) ? raw.document : raw
  const editor = isRecord(raw.editor) ? raw.editor : null
  const objectSource = objectEntriesOf(document) ?? (editor === null ? null : objectEntriesOf(editor))
  if (objectSource === null) return null
  const layers = layerEntriesOf(document) ?? (editor === null ? null : layerEntriesOf(editor)) ?? []
  const history = historyOf(raw) ?? historyOf(document)
  return {
    objects: new Map(objectSource.map((entry) => [entry.id, { kind: entry.kind, hash: entry.hash }])),
    layers: new Map(layers.map((entry) => [entry.id, { hash: entry.hash }])),
    history,
    count: objectSource.length,
  }
}

/**
 * 读当前文档快照；没有源 / 文档没打开 / 源抛错时返回 null。
 *
 * @param {object|null|undefined} source `resolveDocumentSource` 的结果
 * @returns {ReturnType<typeof normalizeDocumentSnapshot> extends infer T ? T : never}
 */
export function readDocumentSnapshot(source) {
  try {
    return normalizeDocumentSnapshot(readRawState(source))
  } catch {
    return null
  }
}

/**
 * 两份快照 → 按类型统计的差异。
 *
 * 图层与对象共用 `created/modified/deleted` 三张表（kind 记作 `layer`）：
 * 用户看到的是一句“已修改：图层 1”，不是两套统计口径。
 *
 * @param {object|null} before
 * @param {object|null} after
 * @returns {{created:Map<string,number>, modified:Map<string,number>, deleted:Map<string,number>, canUndo:boolean, changed:number}|null}
 */
export function diffDocumentSnapshots(before, after) {
  if (before === null || after === null) return null
  const created = new Map()
  const modified = new Map()
  const deleted = new Map()
  const bump = (map, kind) => map.set(kind, (map.get(kind) ?? 0) + 1)

  for (const [id, current] of after.objects) {
    const previous = before.objects.get(id)
    if (previous === undefined) bump(created, current.kind)
    else if (previous.hash !== current.hash) bump(modified, current.kind)
  }
  for (const [id, previous] of before.objects) {
    if (!after.objects.has(id)) bump(deleted, previous.kind)
  }

  for (const [id, current] of after.layers) {
    const previous = before.layers.get(id)
    if (previous === undefined) bump(created, 'layer')
    else if (previous.hash !== current.hash) bump(modified, 'layer')
  }
  for (const id of before.layers.keys()) {
    if (!after.layers.has(id)) bump(deleted, 'layer')
  }

  const changed =
    [...created.values()].reduce((sum, count) => sum + count, 0) +
    [...modified.values()].reduce((sum, count) => sum + count, 0) +
    [...deleted.values()].reduce((sum, count) => sum + count, 0)

  return {
    created,
    modified,
    deleted,
    canUndo: after.history?.canUndo === true,
    changed,
  }
}

/** 数量降序 + 标签稳定排序：同一份 diff 每次渲染同一句话。 */
function orderedParts(map) {
  return [...map.entries()]
    .filter(([, count]) => Number.isInteger(count) && count > 0)
    .map(([kind, count]) => ({ kind, count, label: labelOfKind(kind) }))
    .sort((left, right) => {
      if (right.count !== left.count) return right.count - left.count
      return left.label.localeCompare(right.label, 'zh-Hans-CN')
    })
}

/** `点 2、直线 1` */
function joinParts(parts) {
  return parts
    .map((part) => `${part.label} ${part.count}`)
    .join(t('ai.list.separator'))
}

/**
 * diff → 用户可读的一句话（P273 唯一的轮末结果格式）。
 *
 * 例：`已创建：点 2、直线 1；已修改：图层 1；已删除：圆 1；可用 undo 撤销。`
 *
 * @param {ReturnType<typeof diffDocumentSnapshots>} diff
 * @returns {string}
 */
export function formatDiffSummary(diff) {
  if (diff === null) return t('ai.document.diff.none')
  const sections = []
  const created = orderedParts(diff.created)
  const modified = orderedParts(diff.modified)
  const deleted = orderedParts(diff.deleted)
  if (created.length > 0) {
    sections.push(t('ai.document.diff.created', { items: joinParts(created) }))
  }
  if (modified.length > 0) {
    sections.push(t('ai.document.diff.modified', { items: joinParts(modified) }))
  }
  if (deleted.length > 0) {
    sections.push(t('ai.document.diff.deleted', { items: joinParts(deleted) }))
  }
  if (sections.length === 0) return t('ai.document.diff.none')
  const undo = diff.canUndo ? t('ai.document.diff.undo') : t('ai.document.diff.no-undo')
  return `${sections.join(t('ai.list.semicolon'))}${undo}`
}

/**
 * 快照摘要（动态上下文里的一句话）：`对象 12（点 2、直线 1、圆 1）· 图层 3`。
 *
 * 只进提示词，不进对话 UI；模型靠它知道“现在文档里有什么”，不必先调用
 * list_objects 把整份文档塞进上下文。
 *
 * @param {object|null} snapshot
 * @returns {string}
 */
export function formatDocumentBrief(snapshot) {
  if (snapshot === null || snapshot === undefined) return ''
  const counts = new Map()
  for (const entry of snapshot.objects.values()) {
    counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1)
  }
  const parts = orderedParts(counts)
  const details =
    parts.length === 0 ? '' : t('ai.document.brief-details', { items: joinParts(parts) })
  const layers = snapshot.layers.size
  return t('ai.document.brief', { count: snapshot.count, details, layers })
}

/**
 * 从文档源或工具表解析单步 undo 执行器。
 *
 * 优先级：
 *  1. `source.session.undo()`（cad3d geoSession 等调试/宿主入口）
 *  2. `source.undo()`（测试假源或直接暴露 undo 的文档门面）
 *  3. 工具表里已注册的 `cad.undo` / `struct.undo`
 *
 * @param {unknown} source
 * @param {{list?:Function, call?:Function}|null} [tools]
 * @returns {(() => Promise<unknown>)|null}
 */
export function resolveUndoExecutor(source, tools = null) {
  if (source !== null && source !== undefined) {
    if (typeof source.session?.undo === 'function') {
      return async () => source.session.undo()
    }
    if (typeof source.undo === 'function') {
      return async () => source.undo()
    }
  }
  if (tools !== null && tools !== undefined && typeof tools.call === 'function') {
    let entries = []
    try {
      entries = typeof tools.list === 'function' ? tools.list() : []
    } catch {
      entries = []
    }
    const names = new Set(
      Array.isArray(entries) ? entries.map((entry) => entry?.name).filter((name) => typeof name === 'string') : [],
    )
    if (names.has('cad.undo')) {
      return async () => tools.call('cad.undo', {}, { confirmed: true })
    }
    if (names.has('struct.undo')) {
      return async () => tools.call('struct.undo', { direction: 'undo' }, { confirmed: true })
    }
  }
  return null
}

/**
 * 判断当前是否能通过文档门面或工具执行本轮复合撤销。
 *
 * @param {unknown} source
 * @param {{list?:Function, call?:Function}|null} [tools]
 * @returns {boolean}
 */
export function canUndoDocument(source, tools = null) {
  return resolveUndoExecutor(source, tools) !== null
}

/**
 * 轮级复合撤销（Turn-level Compound Undo）：
 * 顺序执行 `steps` 次单步 undo，并在开始/结束时校验文档历史深度，
 * 防止本轮之后已有用户手动操作时误回滚。
 *
 * @param {object} options
 * @param {unknown} [options.source]
 * @param {Function} [options.getSource]
 * @param {{list?:Function, call?:Function}|null} [options.tools]
 * @param {number} options.steps
 * @param {number|null} [options.expectedDepth]
 * @param {number|null} [options.expectedBeforeDepth]
 * @param {() => ReturnType<typeof readDocumentSnapshot>} [options.getSnapshot]
 * @returns {Promise<{ok:boolean, code?:string, message?:string, undoneSteps:number, beforeDepth:number|null, afterDepth:number|null}>}
 */
export async function undoDocumentSteps(options = {}) {
  const steps = Number.isInteger(options.steps) && options.steps > 0 ? options.steps : 0
  if (steps <= 0) {
    return {
      ok: false,
      code: 'nothing-to-undo',
      message: t('ai.document.undo.nothing'),
      undoneSteps: 0,
      beforeDepth: null,
      afterDepth: null,
    }
  }
  const source = typeof options.getSource === 'function' ? options.getSource() : options.source
  const snapshotNow = () =>
    typeof options.getSnapshot === 'function'
      ? options.getSnapshot()
      : readDocumentSnapshot(typeof options.getSource === 'function' ? options.getSource() : source)
  const expectedDepth =
    Number.isInteger(options.expectedDepth) && options.expectedDepth >= 0 ? options.expectedDepth : null
  const expectedBeforeDepth =
    Number.isInteger(options.expectedBeforeDepth) && options.expectedBeforeDepth >= 0
      ? options.expectedBeforeDepth
      : null

  const current = snapshotNow()
  const currentDepth = current?.history?.depth ?? null
  if (expectedDepth !== null && currentDepth !== null && currentDepth !== expectedDepth) {
    return {
      ok: false,
      code: 'depth-changed',
      message: t('ai.document.undo.depth-changed'),
      undoneSteps: 0,
      beforeDepth: currentDepth,
      afterDepth: currentDepth,
    }
  }

  const executor = resolveUndoExecutor(source, options.tools ?? null)
  if (executor === null) {
    return {
      ok: false,
      code: 'no-undo-executor',
      message: t('ai.document.undo.no-executor'),
      undoneSteps: 0,
      beforeDepth: currentDepth,
      afterDepth: currentDepth,
    }
  }

  let undoneSteps = 0
  for (let index = 0; index < steps; index += 1) {
    let reply
    try {
      reply = await executor()
    } catch (error) {
      return {
        ok: false,
        code: 'undo-failed',
        message: error instanceof Error ? error.message : String(error),
        undoneSteps,
        beforeDepth: currentDepth,
        afterDepth: snapshotNow()?.history?.depth ?? null,
      }
    }
    if (reply !== null && typeof reply === 'object' && reply.ok === false) {
      const msg =
        typeof reply.error === 'string'
          ? reply.error
          : typeof reply.error?.message === 'string'
            ? reply.error.message
            : typeof reply.message === 'string'
              ? reply.message
              : t('ai.document.undo.failed')
      return {
        ok: false,
        code: 'undo-failed',
        message: msg,
        undoneSteps,
        beforeDepth: currentDepth,
        afterDepth: snapshotNow()?.history?.depth ?? null,
      }
    }
    undoneSteps += 1
  }

  const afterDepth = snapshotNow()?.history?.depth ?? null
  if (expectedBeforeDepth !== null && afterDepth !== null && afterDepth !== expectedBeforeDepth) {
    return {
      ok: false,
      code: 'depth-mismatch',
      message: t('ai.document.undo.depth-mismatch', {
        expected: expectedBeforeDepth,
        actual: afterDepth,
      }),
      undoneSteps,
      beforeDepth: currentDepth,
      afterDepth,
    }
  }
  return {
    ok: true,
    undoneSteps,
    beforeDepth: currentDepth,
    afterDepth,
  }
}
