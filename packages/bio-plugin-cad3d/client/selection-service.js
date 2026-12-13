/**
 * 三维建模的**选择服务生产者**（`bio.selection.v1`）。
 *
 * 三维有两条并行的选择通道，本服务把它们合成一份快照：
 *
 *  - **对象级**：`geoSession.getState().selectedIds`（点/线/曲面/B-Rep/网格…）；
 *  - **实体 + B-Rep 面级**：`solidSession.getState().selectedBodyIds` /
 *    `selectedBodyId` / `selectedFaceIds`（内核 tessellate 的 faceId 同口径）。
 *
 * `faces` 只在"主选中体 + 非空面号"同时存在时给一条 `{bodyId, faceIds}`；
 * faceId 离开 body 就没有解释（面号只在那个体的 tessellation 里有意义），
 * 所以没有 bodyId 关联时按 `faces: []` 处理，不编造。
 *
 * 纯逻辑 + 注入：不 import 两个 session、不碰 DOM；`getGeoState` /
 * `getSolidState` 由插件在 `apply` 时注入。通知合并到一次微任务：一次用户
 * 操作可能先清几何选择、再写实体选择（见 `client/index.js` 的选择互斥），
 * 两次同步写入不能让订阅方看到"中间那帧空选择"。
 */

/** 服务 id：`PluginServices` 要求 `<plugin>.<name>.v<major>`。 */
export const BIO_SELECTION_SERVICE_ID = 'bio.selection.v1'

/** 领域标识。 */
export const SELECTION_DOMAIN = '3d'

/** 契约上限。 */
const ID_LIMIT = 500
const ITEM_LIMIT = 50

/** 无选择时的固定文案（契约原文）。 */
const EMPTY_SUMMARY = '未选中任何对象'

/**
 * 对象种类 → 中文（最小实现）。
 *
 * 口径对齐 `client/geo-ai-client-tools.js` 的 `objectSummary`（name/kind）与
 * `client/geo-model.js` 的 `GEO_KIND_LABELS`，但**刻意不 import**：那两个模块会
 * 把整个几何模型/工具表带进纯逻辑单测，而这里只需要一张标签表。
 */
const KIND_LABELS = Object.freeze({
  point: '点',
  line: '直线',
  arc: '圆弧',
  ellipse: '椭圆',
  polyline: '多段线',
  polycurve: '复合曲线',
  'nurbs-curve': 'NURBS 曲线',
  'nurbs-surface': 'NURBS 曲面',
  'trimmed-curve': '修剪曲线',
  'offset-curve': '偏移曲线',
  'planar-surface': '矩形面',
  'extrude-surface': '拉伸面',
  'revolve-surface': '旋转面',
  'loft-surface': '放样面',
  'sweep-surface': '扫掠面',
  'patch-surface': '补面',
  'trimmed-surface': '修剪面',
  'joined-surface': '缝合面',
  'offset-surface': '偏移面',
  'shell-surface': '壳面',
  polysurface: '多重曲面',
  brep: '中性 B-Rep',
  mesh: '网格',
  'block-definition': '块定义',
  'block-instance': '块实例',
  // 三维实体（solid session 的 body）没有几何文档 kind，用这条统一口径。
  body: '三维体',
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isId(value) {
  return (typeof value === 'string' && value !== '') || (typeof value === 'number' && Number.isFinite(value))
}

function idsOf(value) {
  return Array.isArray(value) ? value.filter(isId) : []
}

/** 调注入的取状态函数；它抛错时按"没有状态"处理（get 永不抛）。 */
function readState(getter) {
  try {
    const value = getter()
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

/**
 * 对象的一行标签：优先对象自己的名字（`style.name` / 块定义顶层 `name`），
 * 否则用 kind 中文名；两者都没有时用 kind 原文。格式与二维一致：`名字#id`。
 */
function objectLabel(object) {
  const id = String(object.id)
  const kind = typeof object.kind === 'string' ? object.kind : ''
  const style = isRecord(object.style) ? object.style : null
  const styleName = style !== null && typeof style.name === 'string' ? style.name.trim() : ''
  const topName = typeof object.name === 'string' ? object.name.trim() : ''
  const base = styleName !== '' ? styleName : topName !== '' ? topName : (KIND_LABELS[kind] ?? kind)
  return base === '' ? `#${id}` : `${base}#${id}`
}

/** 空快照正文（不含 revision）。 */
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

/** 从两份会话状态组装快照正文（不含 revision）。 */
function buildBody(geo, solid) {
  const document = geo !== null && isRecord(geo.document) ? geo.document : null
  const objects = document !== null && Array.isArray(document.objects) ? document.objects : []
  const objectById = new Map()
  for (const object of objects) {
    if (isRecord(object) && isId(object.id)) objectById.set(String(object.id), object)
  }

  const geoIds = idsOf(geo?.selectedIds)
  const bodyIds = idsOf(solid?.selectedBodyIds)
  // 旧/精简状态可能只给单选 `selectedBodyId`：不要求两者同时存在。
  if (bodyIds.length === 0 && isId(solid?.selectedBodyId)) bodyIds.push(solid.selectedBodyId)

  const ids = []
  const items = []
  const labels = []
  const seen = new Set()
  /** 真实去重后的数量；ids 截断后仍要能判 `truncated`。 */
  let total = 0
  const add = (id, kind, label) => {
    const key = String(id)
    if (seen.has(key)) return
    seen.add(key)
    total += 1
    if (ids.length < ID_LIMIT) ids.push(id)
    if (items.length < ITEM_LIMIT) {
      const item = { id, label }
      if (typeof kind === 'string' && kind !== '') item.kind = kind
      items.push(item)
    }
    if (labels.length < 3) labels.push(label)
  }

  for (const id of geoIds) {
    const object = objectById.get(String(id))
    if (object === undefined) {
      // undo/删对象后选择可能短暂落后于文档：如实给 id，不编种类。
      add(id, '', `#${String(id)}`)
    } else {
      add(id, typeof object.kind === 'string' ? object.kind : '', objectLabel(object))
    }
  }
  for (const id of bodyIds) add(id, 'body', `三维体#${String(id)}`)

  const faces = assembleFaces(solid, bodyIds)
  const faceCount = faces.reduce((sum, entry) => sum + entry.faceIds.length, 0)
  if (ids.length === 0 && faceCount === 0) return { ...emptyBody(), count: 0 }

  let summary
  if (ids.length === 0) {
    summary = `已选中 ${faceCount} 个面`
  } else {
    const shown = labels.slice(0, 3).join('、')
    const suffix = ids.length > 3 ? `等 ${ids.length} 个` : ''
    const faceText = faceCount > 0 ? `，面级 ${faceCount} 个面` : ''
    summary = `已选中 ${ids.length} 个对象${faceText}：${shown}${suffix}`
  }

  return {
    domain: SELECTION_DOMAIN,
    count: ids.length,
    ids,
    items,
    faces,
    summary,
    ...(total > ID_LIMIT ? { truncated: true } : {}),
  }
}

/**
 * B-Rep 面级选择：`{ bodyId, faceIds }[]`。
 *
 * `bodyId` 取主选中体（`selectedBodyId`，缺省用 `selectedBodyIds` 的最后一项）；
 * 没有体就没有面的解释，直接空数组。面号排序后再给，快照对同一组选择稳定。
 */
function assembleFaces(solid, bodyIds) {
  if (solid === null) return []
  const bodyId = isId(solid.selectedBodyId)
    ? solid.selectedBodyId
    : bodyIds.length > 0
      ? bodyIds[bodyIds.length - 1]
      : null
  if (bodyId === null) return []
  const faceIds = Array.isArray(solid.selectedFaceIds)
    ? solid.selectedFaceIds.filter((faceId) => Number.isInteger(faceId))
    : []
  if (faceIds.length === 0) return []
  return [{ bodyId, faceIds: [...faceIds].sort((left, right) => left - right) }]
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

/**
 * 只由选择数组决定的快速键：会话还会因 busy/加载/网格等无关状态 emit，
 * 先用它挡掉"选择没变"的刷新，避免每次 emit 都扫一遍几何文档。
 */
function selectionKey(geo, solid) {
  return JSON.stringify([
    idsOf(geo?.selectedIds),
    idsOf(solid?.selectedBodyIds),
    solid?.selectedBodyId ?? null,
    Array.isArray(solid?.selectedFaceIds) ? solid.selectedFaceIds : [],
  ])
}

const EMPTY_KEY = bodyKey(emptyBody())

const scheduleMicrotask =
  typeof queueMicrotask === 'function'
    ? (callback) => queueMicrotask(callback)
    : (callback) => {
        void Promise.resolve().then(callback)
      }

/**
 * 建一个三维选择服务。
 *
 * @param {object} options
 * @param {() => object|null} options.getGeoState 几何会话快照（读 `selectedIds`/`document`）
 * @param {() => object|null} options.getSolidState 实体会话快照（读 `selectedBodyIds`/`selectedFaceIds`）
 * @returns {{
 *   get: () => object,
 *   subscribe: (listener: (snapshot: object) => void) => () => void,
 *   notifyChanged: () => void,
 *   dispose: () => void,
 * }}
 */
export function createSelectionService(options = {}) {
  const getGeoState = typeof options.getGeoState === 'function' ? options.getGeoState : () => null
  const getSolidState =
    typeof options.getSolidState === 'function' ? options.getSolidState : () => null

  const listeners = new Set()
  let revision = 0
  let lastKey = EMPTY_KEY
  /** 上一次 flush 看到的选择数组键（挡掉无关会话 emit）。 */
  let lastSelectionKey = null
  let disposed = false
  let pending = false

  /** 当前快照；每次现算两份会话状态。 */
  function get() {
    return { ...buildBody(readState(getGeoState), readState(getSolidState)), revision }
  }

  function emit(snapshot) {
    for (const listener of [...listeners]) {
      try {
        listener(snapshot)
      } catch (error) {
        console.error('[bio-plugin-cad3d] bio.selection.v1 订阅方抛错：', error)
      }
    }
  }

  function flush() {
    pending = false
    if (disposed) return
    const geo = readState(getGeoState)
    const solid = readState(getSolidState)
    const selection = selectionKey(geo, solid)
    if (selection === lastSelectionKey) return
    lastSelectionKey = selection
    const body = buildBody(geo, solid)
    const key = bodyKey(body)
    if (key === lastKey) return
    lastKey = key
    revision += 1
    emit({ ...body, revision })
  }

  /**
   * 会话状态变了：合并到一次微任务派发。
   *
   * 一次选择动作可能同时写两个会话（例如点实体时先清几何选择），同步派发会
   * 先把"中间帧空选择"推给订阅方；微任务里读的是动作完成后的最终状态。
   */
  function notifyChanged() {
    if (disposed || pending) return
    pending = true
    scheduleMicrotask(flush)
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

  /** 卸载：停止通知并释放监听（已排队的微任务也会变成 no-op）。 */
  function dispose() {
    disposed = true
    pending = false
    listeners.clear()
  }

  return { get, subscribe, notifyChanged, dispose }
}
