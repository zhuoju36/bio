/**
 * BIM 客户端**纯逻辑**（不碰 DOM、不 import three）。
 *
 * 这里的东西全部可单测：空间树索引、楼层/隔离可见性、按类型哈希色、
 * IFC 实体名到中文、base64 编码。面板与视口只负责把它们画出来；这样
 * "树里点一个构件、视口里只亮它"这类映射不依赖浏览器就能验证。
 *
 * 约束：用户可见文案统一用「构件 / 楼层」，不用「结点」。
 */

/** IFC 实体名 → 中文短标签。未知类型原样返回，不编造专业词。 */
const TYPE_LABELS = Object.freeze({
  IFCWALL: '墙',
  IFCWALLSTANDARDCASE: '墙',
  IFCSLAB: '楼板',
  IFCSLABSTANDARDCASE: '楼板',
  IFCCOLUMN: '柱',
  IFCCOLUMNSTANDARDCASE: '柱',
  IFCBEAM: '梁',
  IFCBEAMSTANDARDCASE: '梁',
  IFCDOOR: '门',
  IFCWINDOW: '窗',
  IFCROOF: '屋面',
  IFCSTAIR: '楼梯',
  IFCSTAIRFLIGHT: '梯段',
  IFCFOOTING: '基础',
  IFCPILE: '桩',
  IFCMEMBER: '杆件',
  IFCPLATE: '板件',
  IFCCURTAINWALL: '幕墙',
  IFCFURNISHINGELEMENT: '家具',
  IFCRAILING: '栏杆',
  IFCRAMP: '坡道',
  IFCCOVERING: '面层',
  IFCBUILDINGELEMENTPROXY: '代理构件',
})

/** 空间节点类型 → 中文标签（用于树行副标题与空态）。 */
export const KIND_LABELS = Object.freeze({
  project: '项目',
  site: '场地',
  building: '建筑',
  storey: '楼层',
  element: '构件',
  other: '对象',
})

/** IFC 实体名 -> 用户可读的类型名。 */
export function typeLabel(type) {
  if (typeof type !== 'string' || type.trim() === '') return '未知类型'
  const key = type.trim().toUpperCase()
  return TYPE_LABELS[key] ?? key
}

/** 节点的默认显示名（IFC 允许 Name 为空，但 UI 不能显示空白行）。 */
export function nodeLabel(node) {
  if (node === null || typeof node !== 'object') return '未命名'
  const name = typeof node.name === 'string' ? node.name.trim() : ''
  if (name !== '') return name
  if (node.kind === 'element') return `构件 #${node.id}`
  if (node.kind === 'storey') return '未命名楼层'
  return KIND_LABELS[node.kind] ?? '未命名对象'
}

/** 构件显示名。 */
export function elementLabel(element) {
  if (element === null || typeof element !== 'object') return '构件'
  const name = typeof element.name === 'string' ? element.name.trim() : ''
  return name !== '' ? name : `构件 #${element.id}`
}

/**
 * 按 IFC 类型做**确定性**哈希色（M1 先按类型着色，M2 再按属性）。
 *
 * 用 FNV-1a 32 位哈希：同一类型在任何会话、任何机器上颜色一致，验收截图
 * 可复现。色相取整到 360 分之一，避免同类型在两次计算里差 1e-9 导致
 * 浮点比较抖动。
 */
export function colorForType(type) {
  const text = typeof type === 'string' && type.trim() !== '' ? type.trim().toUpperCase() : 'UNKNOWN'
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  const hue = ((hash >>> 0) % 360) / 360
  return hslToRgb(hue, 0.55, 0.58)
}

/** HSL（0..1）→ 线性 sRGB 分量（0..1），three 的 Color 可直接用。 */
export function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l]
  const hue2rgb = (p, q, t) => {
    let value = t
    if (value < 0) value += 1
    if (value > 1) value -= 1
    if (value < 1 / 6) return p + (q - p) * 6 * value
    if (value < 1 / 2) return q
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)]
}

/**
 * 把空间树展开成索引：
 *  - `elements`：构件 id → 构件（含所属楼层，供过滤/属性）；
 *  - `storeys`：楼层列表（顺序同文件）；
 *  - `parentOf` / `byId`：树行折叠与祖先匹配；
 *  - `storeyCounts`：每个楼层下的构件数（树行计数徽标）。
 *
 * 为什么从 tree 而不是 `/elements` 建索引：树已经带层级，一次请求就能得到
 * "这个构件属于哪一层"；`/elements` 是给分页/搜索用的平表，M1 不必再拉一次。
 */
export function buildSpatialIndex(tree) {
  const elements = new Map()
  const elementsByGuid = new Map()
  const elementList = []
  const storeys = []
  const byId = new Map()
  const parentOf = new Map()
  const storeyCounts = new Map()

  function visit(node, parent, depth, storey) {
    if (node === null || typeof node !== 'object' || typeof node.id !== 'string') return
    byId.set(node.id, node)
    if (parent !== null) parentOf.set(node.id, parent.id)

    const currentStorey = node.kind === 'storey' ? node : storey
    if (node.kind === 'storey') {
      storeys.push({
        id: node.id,
        name: nodeLabel(node),
        ...(typeof node.guid === 'string' ? { guid: node.guid } : {}),
      })
    }
    if (node.kind === 'element') {
      const element = {
        id: node.id,
        type: typeof node.type === 'string' ? node.type : 'UNKNOWN',
        ...(typeof node.name === 'string' && node.name.trim() !== ''
          ? { name: node.name.trim() }
          : {}),
        ...(typeof node.guid === 'string' ? { guid: node.guid } : {}),
        ...(currentStorey === null
          ? {}
          : { storeyId: currentStorey.id, storeyName: nodeLabel(currentStorey) }),
        depth,
      }
      elements.set(node.id, element)
      if (typeof element.guid === 'string' && element.guid !== '') {
        elementsByGuid.set(element.guid, element)
      }
      elementList.push(element)
      if (currentStorey !== null) {
        storeyCounts.set(currentStorey.id, (storeyCounts.get(currentStorey.id) ?? 0) + 1)
      }
    }
    // 叶子节点占 24k 里的绝大多数：不要为每个叶子分配一个空数组。
    const children = Array.isArray(node.children) ? node.children : null
    if (children !== null) {
      for (const child of children) visit(child, node, depth + 1, currentStorey)
    }
  }

  visit(tree, null, 0, null)
  return {
    tree,
    elements,
    elementsByGuid,
    elementList,
    storeys,
    byId,
    parentOf,
    storeyCounts,
  }
}

/** 名称 / GUID 的简单包含匹配（大小写不敏感）。 */
export function nodeMatches(node, query) {
  const needle = String(query ?? '').trim().toLowerCase()
  if (needle === '') return true
  const name = typeof node?.name === 'string' ? node.name.toLowerCase() : ''
  const guid = typeof node?.guid === 'string' ? node.guid.toLowerCase() : ''
  return name.includes(needle) || guid.includes(needle)
}

/**
 * 构件是否应在视口里可见。
 *
 * 优先级：隔离 > 楼层单选 > 楼层隐藏。隔离选中时即使它所在楼层被隐藏也显示，
 * 否则"点树里的构件 → 视口没反应"会像坏了。
 */
export function elementIsVisible(element, view = {}) {
  if (element === null || element === undefined) return false
  const isolatedId = view.isolatedId ?? null
  if (isolatedId !== null) return element.id === isolatedId
  const soloStoreyId = view.soloStoreyId ?? null
  if (soloStoreyId !== null && element.storeyId !== soloStoreyId) return false
  const hiddenStoreys = view.hiddenStoreys
  if (hiddenStoreys instanceof Set && element.storeyId !== undefined) {
    if (hiddenStoreys.has(element.storeyId)) return false
  }
  return true
}

/** 统计当前可见构件数（状态栏/验收用）。 */
export function visibleElementCount(index, view = {}) {
  if (index === null || index === undefined) return 0
  let count = 0
  for (const element of index.elementList) {
    if (elementIsVisible(element, view)) count += 1
  }
  return count
}

/**
 * 树行展开。
 *
 * 搜索时忽略用户的折叠状态（命中的路径必须可见），并保留命中节点的祖先；
 * 非搜索时完全按 `collapsed` 集合展开。
 *
 * 返回的每一行都是纯数据，面板只负责按 `depth` 缩进、按 `kind` 加图标。
 */
export function flattenTree(tree, index, options = {}) {
  const query = String(options.query ?? '').trim()
  const collapsed = options.collapsed instanceof Set ? options.collapsed : new Set()
  const hiddenStoreys = options.hiddenStoreys instanceof Set ? options.hiddenStoreys : new Set()
  const soloStoreyId = options.soloStoreyId ?? null
  const isolatedId = options.isolatedId ?? null
  const matched = new Set()

  if (query !== '') {
    const collect = (node) => {
      if (node === null || typeof node !== 'object') return false
      let hit = nodeMatches(node, query)
      const children = Array.isArray(node.children) ? node.children : null
      if (children !== null) {
        for (const child of children) if (collect(child)) hit = true
      }
      if (hit) matched.add(node.id)
      return hit
    }
    collect(tree)
  }

  const rows = []
  const walk = (node, depth) => {
    if (node === null || typeof node !== 'object') return
    if (query !== '' && !matched.has(node.id)) return
    const children = Array.isArray(node.children) ? node.children : null
    const expanded = query !== '' ? true : !collapsed.has(node.id)
    const isStorey = node.kind === 'storey'
    const element = node.kind === 'element' ? index.elements.get(node.id) : undefined
    rows.push({
      id: node.id,
      kind: node.kind,
      label: nodeLabel(node),
      type: typeof node.type === 'string' ? node.type : undefined,
      guid: typeof node.guid === 'string' ? node.guid : undefined,
      depth,
      hasChildren: children !== null && children.length > 0,
      expanded,
      storeyId: isStorey ? node.id : element?.storeyId,
      storeyName: isStorey ? nodeLabel(node) : element?.storeyName,
      hidden: isStorey ? hiddenStoreys.has(node.id) : false,
      visible: node.kind === 'element'
        ? elementIsVisible(element, { hiddenStoreys, soloStoreyId, isolatedId })
        : true,
      count: isStorey ? index.storeyCounts.get(node.id) ?? 0 : undefined,
      matched: query !== '' && nodeMatches(node, query),
    })
    if (expanded && children !== null) {
      for (const child of children) walk(child, depth + 1)
    }
  }
  walk(tree, 0)
  return rows
}

/** 字节数 -> 人类可读（文件大小/几何载荷）。 */
export function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

/** 耗时 -> 短标签；未生成几何时返回空串。 */
export function formatElapsed(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return ''
  return value < 1 ? '<1 ms' : `${Math.round(value)} ms`
}

/**
 * 浏览器 ArrayBuffer/Uint8Array → base64（拖拽打开走 `bytesBase64`）。
 *
 * 分块 `String.fromCharCode`：直接 `String.fromCharCode(...bytes)` 在几 MB
 * 文件上会超过引擎的实参上限。
 */
export function bytesToBase64(bytes) {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

/** 状态行：楼层数 / 构件数 / 可见数。 */
export function summaryText(summary, index, view = {}) {
  if (summary === null || summary === undefined) return '尚未打开 IFC 文件'
  const storeys = summary.storeys?.length ?? 0
  const elements = summary.elementCount ?? 0
  const visible = index === null || index === undefined ? elements : visibleElementCount(index, view)
  return `${storeys} 个楼层 · ${elements} 个构件 · 当前显示 ${visible} 个`
}

/** 当前过滤状态的中文描述（状态栏/按钮 tooltip）。 */
export function filterText(view = {}) {
  if (view.isolatedId !== null && view.isolatedId !== undefined) return '已隔离选中构件'
  if (view.soloStoreyId !== null && view.soloStoreyId !== undefined) {
    return `仅显示楼层 ${view.soloStoreyName ?? view.soloStoreyId}`
  }
  const hidden = view.hiddenStoreys instanceof Set ? view.hiddenStoreys.size : 0
  if (hidden > 0) return `已隐藏 ${hidden} 个楼层`
  return '显示全部楼层'
}
