/**
 * 左栏「项目浏览器」的**纯逻辑**：搜索/筛选、按图层分组、注释行、组行、
 * 以及撤销历史的客户端缓存。
 *
 * 为什么单独一层：
 *  - 浏览器 DOM 逻辑重，Node 里测不了；但“搜索命中哪些对象”“历史第几条是
 *    当前指针”这些规则必须能直接跑单测；
 *  - 左栏是**视图**，不另存文档副本：这里所有函数都只读
 *    `geo-session` 的文档快照，返回派生行，不缓存对象本身。
 */

import {
  GEO_CURVE_KINDS,
  GEO_KIND_LABELS,
  GEO_SURFACE_KINDS,
  effectiveGeoStyle,
  findObject,
  isArchDocument,
  layersOf,
} from './geo-model.js'

/** 注释对象的四种 kind（与 `bio-geo` 的 `isAnnotationKind` 同一清单）。 */
export const ANNOTATION_KINDS = Object.freeze(['linear-dimension', 'text', 'leader', 'level'])

/** 注释类型的中文名；模型树与注释页共用同一份词表。 */
export const ANNOTATION_LABELS = Object.freeze({
  'linear-dimension': '线性尺寸',
  text: '文字',
  leader: '引线',
  level: '标高',
})

/** 左栏六个页签（顺序即渲染顺序；P312 用户要求「图层」第一、「模型」最后）。 */
export const BROWSER_TABS = Object.freeze([
  { key: 'layers', title: '图层' },
  { key: 'groups', title: '组/选择集' },
  { key: 'blocks', title: '块' },
  { key: 'annotations', title: '注释' },
  { key: 'views', title: '视图' },
  { key: 'model', title: '模型' },
])

/** 模型树一页最多渲染多少行（≥500 对象时用「显示更多」翻页）。 */
export const MODEL_PAGE_SIZE = 200

/** 历史列表最多保留多少条（需求：最近 20 条）。 */
export const HISTORY_LIMIT = 20

/**
 * 虚拟列表默认行高（px）。
 *
 * 壳把 `--bio-control-sm` 定为 26px，左栏行（图层行 / 树头 / 对象行）都是
 * `min-height: var(--bio-control-sm)`，实测行高 26px。DOM 层挂载时会再读一次
 * 该 token（旧宿主可能不同），这里只是无样式环境（Node/测试、极旧宿主）的
 * 兜底值。
 */
export const VIRTUAL_ROW_HEIGHT = 26

/** 图层列表行间距：`.bio-geo-layers { gap: 1px }`。模型树行之间没有间距。 */
export const VIRTUAL_ROW_GAP = 1

/** 虚拟列表在视口上下各多渲染的行数（滚动到新位置时提前一屏备好行）。 */
export const VIRTUAL_OVERSCAN = 10

/**
 * 少于这么多行就不虚拟化：小列表直接按原路径整段渲染，像素与交互完全不变。
 *
 * 阈值取 50：一屏约 25 行，50 行以内整段渲染也只要一次布局，虚拟化反而多一层
 * 绝对定位与滚动监听。
 */
export const VIRTUAL_THRESHOLD = 50

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function styleOf(object) {
  return isRecord(object?.style) ? object.style : {}
}

/** 对象名称：`style.name`（服务端可持久化）优先，空串表示未命名。 */
export function objectNameOf(object) {
  // 块定义的名字在 `name`（文档契约字段），不是 `style.name`；列表/属性面板
  // 都显示这个用户命名，而不是 `blk-N`。
  if (object?.kind === 'block-definition' && typeof object.name === 'string') {
    return object.name.trim()
  }
  const name = styleOf(object).name
  return typeof name === 'string' ? name.trim() : ''
}

/** 行主标签：有名称显示名称，否则显示 id。 */
export function objectLabelOf(object) {
  const name = objectNameOf(object)
  return name === '' ? String(object?.id ?? '') : name
}

/** 类型中文名；注释和几何共用一张表。 */
export function objectKindLabelOf(kind) {
  return ANNOTATION_LABELS[kind] ?? GEO_KIND_LABELS[kind] ?? String(kind ?? '')
}

/** 对象是否注释。 */
export function isAnnotationObject(object) {
  return ANNOTATION_KINDS.includes(object?.kind)
}

/**
 * 模型树的对象分类：点 / 曲线 / 曲面 / 网格 / 注释。
 *
 * `groupObjects`（右栏旧实现）不含注释；这里补上，需求明确要求模型树按
 * “点/曲线/曲面/实体/网格/注释”分类，有则显示。
 */
export function modelCategoryOf(kind) {
  if (kind === 'point') return 'points'
  if (GEO_CURVE_KINDS.includes(kind)) return 'curves'
  if (GEO_SURFACE_KINDS.includes(kind)) return 'surfaces'
  if (kind === 'mesh') return 'meshes'
  if (ANNOTATION_KINDS.includes(kind)) return 'annotations'
  if (kind === 'block-definition' || kind === 'block-instance') return 'blocks'
  return 'other'
}

/** 搜索文本：id + 名称 + kind + 中文类型名，全部小写。 */
export function objectSearchText(object) {
  const kind = typeof object?.kind === 'string' ? object.kind : ''
  return [String(object?.id ?? ''), objectNameOf(object), kind, objectKindLabelOf(kind)]
    .join(' ')
    .toLowerCase()
}

/**
 * 浏览器过滤：搜索 + 可见性 + 锁定状态。
 *
 * `visibility`：`all` / `visible` / `hidden`；`locked`：`all` / `locked` /
 * `unlocked`。可见/锁定用 **ByLayer 有效值**（图层隐藏/锁定也算），与视口
 * 拾取口径一致——否则“列表里亮着、点不中”会让人以为列表坏了。
 */
export function filterBrowserObjects(document, options = {}) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return []
  const search = typeof options.search === 'string' ? options.search.trim().toLowerCase() : ''
  const visibility = options.visibility ?? 'all'
  const locked = options.locked ?? 'all'
  const result = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (search !== '' && !objectSearchText(object).includes(search)) continue
    const effective = effectiveGeoStyle(document, object)
    if (visibility === 'visible' && effective.visible !== true) continue
    if (visibility === 'hidden' && effective.visible !== false) continue
    if (locked === 'locked' && effective.locked !== true) continue
    if (locked === 'unlocked' && effective.locked === true) continue
    result.push(object)
  }
  return result
}

/**
 * 按 `order` 排序的图层（同 order 保持文档顺序）。
 *
 * 与 `geo-model.layerRows` 的排序规则一致，但**不统计对象数**——按图层分组、
 * 图层行计数各自只需要其中一半，分开算避免"311 层 × 6700 对象"的 O(n²)。
 */
function orderedLayerRows(document) {
  if (!isArchDocument(document)) return []
  const currentId = document.currentLayerId
  return layersOf(document)
    .map((layer, index) => ({ layer, index }))
    .sort((left, right) => {
      const orderA = Number.isFinite(left.layer?.order) ? left.layer.order : left.index
      const orderB = Number.isFinite(right.layer?.order) ? right.layer.order : right.index
      return orderA === orderB ? left.index - right.index : orderA - orderB
    })
    .map(({ layer }) => {
      const row = {
        id: layer.id,
        name: typeof layer.name === 'string' ? layer.name : '',
        visible: layer.visible !== false,
        locked: layer.locked === true,
        order: Number.isFinite(layer.order) ? layer.order : 0,
        current: layer.id === currentId,
      }
      if (typeof layer.color === 'string' && layer.color !== '') row.color = layer.color
      return row
    })
}

/**
 * 图层面板行（含对象数），**一次遍历**统计对象数。
 *
 * 为什么不在左栏直接用 `geo-model.layerRows`：它对每个图层都 filter 一遍
 * 对象数组，311 层 × 6700 对象实测 ~116ms（首屏预算 150ms 里占了大头）。
 * 这里字段/顺序与 `layerRows` 完全一致，计数改成先扫一遍对象建 Map。
 * 单测里对同一文档与 `layerRows` 逐字段对拍，避免两套口径漂移。
 */
export function layerRowsWithCounts(document) {
  if (!isArchDocument(document)) return []
  const counts = new Map()
  if (Array.isArray(document.objects)) {
    for (const object of document.objects) {
      const layerId = object?.layerId
      if (typeof layerId !== 'string') continue
      counts.set(layerId, (counts.get(layerId) ?? 0) + 1)
    }
  }
  return orderedLayerRows(document).map((row) => {
    const result = {
      id: row.id,
      name: row.name,
      visible: row.visible,
      locked: row.locked,
      order: row.order,
      count: counts.get(row.id) ?? 0,
      current: row.current,
    }
    if (Object.hasOwn(row, 'color')) result.color = row.color
    return result
  })
}

/**
 * 按图层分组（图层顺序取 `layerRows` 的 order，对象保持文档顺序）。
 *
 * 只返回**过滤后仍有对象**的图层；空图层留给图层页签，不在模型树里占位置。
 * 找不到图层的对象（坏文档）归入“未分配”，不丢行。
 */
export function groupBrowserObjectsByLayer(document, objects, options = {}) {
  if (!Array.isArray(objects)) return []
  const rows = orderedLayerRows(document)
  const byId = new Map()
  const groups = rows.map((layer) => {
    const group = {
      id: layer.id,
      name: layer.name,
      current: layer.current === true,
      visible: layer.visible !== false,
      locked: layer.locked === true,
      color: typeof layer.color === 'string' ? layer.color : '',
      objects: [],
    }
    byId.set(layer.id, group)
    return group
  })
  const unassigned = {
    id: '',
    name: '未分配图层',
    current: false,
    visible: true,
    locked: false,
    color: '',
    objects: [],
  }
  for (const object of objects) {
    const group = byId.get(object?.layerId)
    if (group === undefined) unassigned.objects.push(object)
    else group.objects.push(object)
  }
  if (options.includeEmpty === true) {
    const all = [...groups]
    if (unassigned.objects.length > 0) all.push(unassigned)
    return all
  }
  const nonEmpty = groups.filter((group) => group.objects.length > 0)
  if (unassigned.objects.length > 0) nonEmpty.push(unassigned)
  return nonEmpty
}

/**
 * 虚拟列表的可见窗口（纯计算，不碰 DOM）。
 *
 * 坐标系：`offsetTop` 是列表内容在滚动容器**滚动坐标**里的原点。浏览器里
 * `scrollTop` 与 `element.offsetTop` 都以滚动容器的 padding edge 为原点，
 * 所以 `local = scrollTop - offsetTop`（DOM 层把 `.bio-browser-body` 设为
 * `position: relative` 后直接读 `offsetTop`，不需要 getBoundingClientRect）。
 *
 * 返回的 `start / end` 是**渲染区间**（含 overscan，`end` 开区间），
 * `visibleStart / visibleEnd` 是纯视口区间（用于验收统计与"当前可见行"）。
 * 行高均匀（同一列表的行由同一条 CSS 规则给高度），`rowPitch` 已含行间距。
 *
 * 畸形输入不抛异常：缺省/NaN/负数都收敛到安全值，`count` 取整数。
 */
export function computeVirtualWindow(options = {}) {
  const source = isRecord(options) ? options : {}
  const rowPitch =
    Number.isFinite(source.rowPitch) && source.rowPitch > 0
      ? source.rowPitch
      : VIRTUAL_ROW_HEIGHT + VIRTUAL_ROW_GAP
  const rawCount = Number.isFinite(source.count) ? source.count : 0
  const count = Math.max(0, Math.trunc(rawCount))
  const viewportHeight = Number.isFinite(source.viewportHeight)
    ? Math.max(0, source.viewportHeight)
    : 0
  const overscan = Number.isFinite(source.overscan)
    ? Math.max(0, Math.trunc(source.overscan))
    : VIRTUAL_OVERSCAN
  const offsetTop = Number.isFinite(source.offsetTop) ? source.offsetTop : 0
  const scrollTop = Number.isFinite(source.scrollTop) ? source.scrollTop : 0

  const totalHeight = count * rowPitch
  // 滚出内容范围（overscroll / 恢复滚动位置时内容变短）都夹到内容里，
  // 否则窗口会落到负数或内容之外，DOM 里一行都没有。
  const local = Math.min(Math.max(scrollTop - offsetTop, 0), totalHeight)
  // 视口至少算一行：容器还没布局（clientHeight=0）时也要能画出一个窗口。
  const visibleCount = Math.max(1, Math.ceil(viewportHeight / rowPitch))
  const visibleStart =
    count === 0 ? 0 : Math.min(count - 1, Math.floor(local / rowPitch))
  const visibleEnd = Math.min(count, visibleStart + visibleCount)
  const start = Math.max(0, visibleStart - overscan)
  const end = Math.min(count, visibleEnd + overscan)

  return {
    start,
    end,
    offsetY: start * rowPitch,
    totalHeight,
    visibleStart,
    visibleEnd,
    rowPitch,
  }
}

/**
 * 模型树页签的扁平行：图层头 + 对象行（供虚拟列表按 index 取行）。
 *
 * 为什么要扁平：模型树是"图层头 → 对象"的两层结构，虚拟列表只认一维
 * index；展开/折叠、分页都在这里一次算清，DOM 层只负责把第 i 行画出来。
 *
 * 语义与旧 `renderModelTab` 的循环完全一致：
 *  - 先图层头，再该层对象；`collapsed` 里的图层只画头；
 *  - 对象总数到 `modelLimit` 后不再新增行（含后续图层头），「显示更多」
 *    依据返回的 `objectCount`；
 *  - 空图层也画（`groups` 已由 `groupBrowserObjectsByLayer` 决定是否包含）。
 */
export function flattenModelRows(groups, options = {}) {
  const source = isRecord(options) ? options : {}
  const rawLimit = Number.isFinite(source.modelLimit) ? source.modelLimit : MODEL_PAGE_SIZE
  const modelLimit = Math.max(0, Math.trunc(rawLimit))
  const collapsed = source.collapsed
  const isCollapsed = (id) => {
    if (collapsed === null || collapsed === undefined) return false
    if (typeof collapsed.has === 'function') return collapsed.has(id) === true
    if (Array.isArray(collapsed)) return collapsed.includes(id) === true
    return false
  }

  const rows = []
  if (!Array.isArray(groups)) return { rows, objectCount: 0 }
  let objectCount = 0
  for (const group of groups) {
    if (objectCount >= modelLimit) break
    if (!isRecord(group)) continue
    rows.push({ kind: 'layer', key: `layer:${String(group.id)}`, group })
    if (isCollapsed(group.id)) continue
    const objects = Array.isArray(group.objects) ? group.objects : []
    for (const object of objects) {
      if (objectCount >= modelLimit) break
      if (!isRecord(object) || typeof object.id !== 'string' || object.id === '') continue
      rows.push({ kind: 'object', key: `object:${object.id}`, object, group })
      objectCount += 1
    }
  }
  return { rows, objectCount }
}

/** 某图层上的对象 id（文档顺序）；图层页点击行时用来整层选中。 */
export function layerObjectIds(document, layerId) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return []
  return document.objects
    .filter((object) => isRecord(object) && object.layerId === layerId && typeof object.id === 'string')
    .map((object) => object.id)
}

function pointOf(document, id) {
  const object = findObject(document, id)
  return object !== undefined && object.kind === 'point' && Array.isArray(object.point)
    ? object.point
    : undefined
}

function distance(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return undefined
  const dx = (left[0] ?? 0) - (right[0] ?? 0)
  const dy = (left[1] ?? 0) - (right[1] ?? 0)
  const dz = (left[2] ?? 0) - (right[2] ?? 0)
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

/**
 * 注释行：类型 + 显示文字 + 测量值。
 *
 * 与 `resolveAnnotation`（bio-geo）同口径，但客户端不 import bio-geo：
 * 尺寸 = 两端点距离；文字/引线直接取 `text`；标高 = 锚点 Z 或覆盖值。
 * 引用缺失（坏文档）时测量值为 undefined，行仍显示，不吞掉对象。
 */
export function annotationRow(document, object) {
  if (!isAnnotationObject(object)) return null
  const kind = object.kind
  const style = styleOf(object)
  const precision = Number.isInteger(object.precision) && object.precision >= 0 ? object.precision : 3
  let measurement
  let text = ''
  if (kind === 'linear-dimension') {
    measurement = distance(pointOf(document, object.start), pointOf(document, object.end))
    text =
      typeof object.textOverride === 'string' && object.textOverride !== ''
        ? object.textOverride
        : measurement === undefined
          ? ''
          : measurement.toFixed(precision)
  } else if (kind === 'text' || kind === 'leader') {
    text = typeof object.text === 'string' ? object.text : ''
  } else if (kind === 'level') {
    const point = pointOf(document, object.point)
    measurement = Array.isArray(point) ? point[2] : undefined
    text =
      typeof object.textOverride === 'string' && object.textOverride !== ''
        ? object.textOverride
        : measurement === undefined
          ? ''
          : measurement.toFixed(precision)
  }
  return {
    id: object.id,
    name: objectNameOf(object),
    kind,
    kindLabel: ANNOTATION_LABELS[kind] ?? kind,
    measurement,
    measurementText: measurement === undefined ? '' : `${measurement.toFixed(precision)} m`,
    text,
    group: typeof style.group === 'string' ? style.group.trim() : '',
  }
}

/** 文档里的注释行（模型树与注释页共用）。 */
export function annotationRows(document) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return []
  const rows = []
  for (const object of document.objects) {
    const row = annotationRow(document, object)
    if (row !== null) rows.push(row)
  }
  return rows
}

/**
 * 组行（R6）：文档组 `document.groups` 为权威数据。
 *
 * 行形状保持 P212 的 `{name, count, ids}` 并补 `id` / `source`：组管理器的
 * 重命名/删除需要 `grp-N`，成员查看需要 ids。没有 `groups` 的旧文档返回空，
 * 旧 `style.group` 由 {@link legacyGroupRows} 单独列出（不混在一起，避免同一
 * 对象在管理器中出现两次）。
 */
export function groupRows(document) {
  if (!isRecord(document) || !Array.isArray(document.groups)) return []
  const rows = []
  for (const group of document.groups) {
    if (!isRecord(group) || typeof group.id !== 'string') continue
    const ids = Array.isArray(group.objectIds)
      ? group.objectIds.filter((id) => typeof id === 'string')
      : []
    rows.push({
      id: group.id,
      name: typeof group.name === 'string' ? group.name.trim() : '',
      count: ids.length,
      ids: [...ids],
      source: 'document',
    })
  }
  return rows
}

/**
 * 旧编组行（`style.group`，兼容视图）。
 *
 * 只列没有文档组归属的对象；迁移后它应为空。组管理器用独立小节展示并给
 * 「迁移为文档组」入口，未迁移时旧文档仍能整组选择。
 */
export function legacyGroupRows(document) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return []
  const grouped = new Set()
  for (const group of Array.isArray(document.groups) ? document.groups : []) {
    for (const id of group?.objectIds ?? []) grouped.add(id)
  }
  const order = []
  const byName = new Map()
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (grouped.has(object.id)) continue
    const name = typeof object.style?.group === 'string' ? object.style.group.trim() : ''
    if (name === '') continue
    let row = byName.get(name)
    if (row === undefined) {
      row = { name, ids: [], source: 'legacy' }
      byName.set(name, row)
      order.push(name)
    }
    row.ids.push(object.id)
  }
  return order.map((name) => {
    const row = byName.get(name)
    return { name, count: row.ids.length, ids: [...row.ids], source: 'legacy' }
  })
}

/** 选择集行（R6）：`document.selectionSets` → 管理器的只读派生。 */
export function selectionSetRows(document) {
  if (!isRecord(document) || !Array.isArray(document.selectionSets)) return []
  const rows = []
  for (const set of document.selectionSets) {
    if (!isRecord(set) || typeof set.id !== 'string' || typeof set.name !== 'string') continue
    const ids = Array.isArray(set.objectIds)
      ? set.objectIds.filter((id) => typeof id === 'string')
      : []
    rows.push({
      id: set.id,
      name: typeof set.name === 'string' ? set.name.trim() : '',
      count: ids.length,
      ids: [...ids],
    })
  }
  return rows
}

/** 当前激活的命名视图/工作平面在左栏列表里显示“当前”徽标。 */
export function activeNameOf(value) {
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * 左栏「块」页签的行数据：定义列表 + 实例列表。
 *
 * 视图层只读文档派生，不另存副本：
 *  - 定义行：名称、id、内嵌对象数、被引用实例数、是否嵌套；
 *  - 实例行：id、定义 id/名称、插入点/旋转/缩放、图层与可见/锁定。
 *
 * 坏文档不抛异常：缺 `definitionId` 的实例仍列出来（名称显示「未知定义」），
 * 让用户能删掉它，而不是整页空白。
 */
export function blockDefinitionRows(document) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return []
  const instances = document.objects.filter((object) => object?.kind === 'block-instance')
  const rows = []
  for (const object of document.objects) {
    if (object?.kind !== 'block-definition' || typeof object.id !== 'string') continue
    const objects = Array.isArray(object.objects) ? object.objects : []
    const count = instances.filter((instance) => instance.definitionId === object.id).length
    rows.push({
      id: object.id,
      name: typeof object.name === 'string' ? object.name : '',
      label: typeof object.name === 'string' && object.name.trim() !== '' ? object.name : object.id,
      objectCount: objects.length,
      instanceCount: count,
      nested: objects.some((inner) => inner?.kind === 'block-instance'),
      layerId: typeof object.layerId === 'string' ? object.layerId : '',
    })
  }
  return rows
}

export function blockInstanceRows(document) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return []
  const definitions = new Map()
  for (const object of document.objects) {
    if (object?.kind === 'block-definition' && typeof object.id === 'string') {
      definitions.set(object.id, object)
    }
  }
  const rows = []
  for (const object of document.objects) {
    if (object?.kind !== 'block-instance' || typeof object.id !== 'string') continue
    const definition = definitions.get(object.definitionId)
    const style = effectiveGeoStyle(document, object)
    const insert = Array.isArray(object.insert) ? object.insert : [0, 0, 0]
    const scale = Array.isArray(object.scale) ? object.scale : [1, 1, 1]
    rows.push({
      id: object.id,
      kind: 'block-instance',
      definitionId: typeof object.definitionId === 'string' ? object.definitionId : '',
      definitionName: typeof definition?.name === 'string' ? definition.name : '',
      label:
        typeof definition?.name === 'string' && definition.name !== ''
          ? `${definition.name} · ${object.id}`
          : object.id,
      insert: [insert[0] ?? 0, insert[1] ?? 0, insert[2] ?? 0],
      rotation: Number.isFinite(object.rotation) ? object.rotation : 0,
      scale: [scale[0] ?? 1, scale[1] ?? 1, scale[2] ?? 1],
      visible: style.visible !== false,
      locked: style.locked === true,
      layerId: typeof object.layerId === 'string' ? object.layerId : '',
      object: object,
    })
  }
  return rows
}

/**
 * 撤销历史的**客户端缓存**。
 *
 * 服务端历史只暴露 `depth / canUndo / canRedo / undoLabel`（栈顶一条），
 * 没有“最近 20 条标签”的接口，也不允许改 `/api/geo`。所以左栏在会话
 * 事件上缓存标签：
 *  - 首次观察记录 `baselineDepth`，之前的历史没有标签，不伪造；
 *  - depth 增加 → 依次补标签（跳变时中间条目用“未命名操作”）；
 *  - depth 减少（undo）→ 指针回退，标签留在缓存里（redo 还能对上）；
 *  - 同 depth 但 `undoLabel` 变了 → 覆盖当前条目标签；
 *  - depth 归 0（新文档/全部撤销）→ 清空，避免把旧文档的标签带过来。
 *
 * 返回的 `canUndoTo(depth)` 只在“缓存里确实有这条”且不是当前指针时成立；
 * 调用方据此决定显示“撤销到此”还是只读。
 */
export function createUndoHistoryCache(options = {}) {
  const limit =
    Number.isInteger(options.limit) && options.limit > 0 ? options.limit : HISTORY_LIMIT
  let entries = []
  let position = 0
  let baselineDepth = 0
  let previousDepth = 0
  let initialized = false

  function snapshot() {
    return {
      entries: entries.map((entry) => ({ ...entry })),
      position,
      baselineDepth,
      maxDepth: entries.length > 0 ? entries[entries.length - 1].depth : baselineDepth,
      limit,
    }
  }

  function trim() {
    if (entries.length <= limit) return
    entries = entries.slice(entries.length - limit)
    // 被裁掉的条目不再可点：把 baseline 抬到最早保留条目的前一位。
    baselineDepth = Math.max(baselineDepth, entries[0].depth - 1)
  }

  function record(history) {
    const depth =
      isRecord(history) && Number.isInteger(history.depth) && history.depth >= 0
        ? history.depth
        : 0
    const rawLabel = isRecord(history) && typeof history.undoLabel === 'string'
      ? history.undoLabel.trim()
      : ''
    if (!initialized) {
      baselineDepth = depth
      previousDepth = depth
      position = depth
      initialized = true
      return snapshot()
    }
    if (depth === 0) {
      entries = []
      baselineDepth = 0
      position = 0
      previousDepth = 0
      return snapshot()
    }
    if (depth > previousDepth) {
      if (depth > previousDepth + 1) {
        // 一次跨多步（典型是首屏加载：面板先看到 depth=0，文档随后带着
        // 既有历史回来）。中间步骤没有观察过，不能编造“未命名操作”；
        // 只保留本次能对上的栈顶标签，并把 baseline 抬到它前一步。
        entries = []
        baselineDepth = depth - 1
        entries.push({ depth, label: rawLabel !== '' ? rawLabel : '未命名操作' })
        position = depth
        previousDepth = depth
        trim()
        return snapshot()
      }
      // 前进（redo 或撤销后的新写）：先丢掉旧指针之后的标签，再按本次
      // 响应里的栈顶标签重建；这样 redo 与“撤销后新写”都不会留下两套标签。
      entries = entries.filter((entry) => entry.depth <= previousDepth)
      for (let level = previousDepth + 1; level <= depth; level += 1) {
        const label = level === depth && rawLabel !== '' ? rawLabel : '未命名操作'
        entries.push({ depth: level, label })
      }
      entries.sort((left, right) => left.depth - right.depth)
      position = depth
    } else if (depth < previousDepth) {
      // 撤销：指针回退，但保留更晚的标签（redo 还能对上），列表里灰显。
      if (depth <= baselineDepth) {
        baselineDepth = depth
        entries = []
      }
      position = depth
    } else {
      if (rawLabel !== '' && depth > baselineDepth) {
        const index = entries.findIndex((entry) => entry.depth === depth)
        if (index >= 0) entries[index] = { depth, label: rawLabel }
        else entries.push({ depth, label: rawLabel })
      }
      position = depth
    }
    previousDepth = depth
    trim()
    return snapshot()
  }

  function canUndoTo(depth) {
    if (!Number.isInteger(depth)) return false
    if (depth <= baselineDepth || depth >= position) return false
    return entries.some((entry) => entry.depth === depth)
  }

  return {
    record,
    snapshot,
    canUndoTo,
    reset() {
      entries = []
      position = 0
      baselineDepth = 0
      previousDepth = 0
      initialized = false
      return snapshot()
    },
  }
}

/**
 * 历史列表的展示行：最近 `limit` 条，倒序（最新在上）。
 *
 * 当前指针 = `position` 对应的条目；撤销掉的历史仍保留（可 redo），但
 * 指针之后的行灰显并标注“已撤销”。
 */
export function historyListRows(snapshot, limit = HISTORY_LIMIT) {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.entries)) {
    return { rows: [], position: 0, baselineDepth: 0 }
  }
  const rows = snapshot.entries
    .slice(Math.max(0, snapshot.entries.length - limit))
    .map((entry) => ({
      ...entry,
      current: entry.depth === snapshot.position,
      undone: entry.depth > snapshot.position,
      canUndoTo: entry.depth > snapshot.baselineDepth && entry.depth < snapshot.position,
    }))
  return {
    rows: rows.reverse(),
    position: snapshot.position,
    baselineDepth: snapshot.baselineDepth,
  }
}
