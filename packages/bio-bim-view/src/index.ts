/**
 * `@building-in-one/bio-bim-view`：BIM 客户端**纯逻辑**（ADR-0058 §2）。
 *
 * 空间树索引、楼层/隔离可见性、按类型/属性确定性着色、IFC 实体名到中文、
 * 选择键与状态文案等可单测规则。面板与视口只负责把它们画出来；这样
 * "树里点一个构件、视口里只亮它"这类映射不依赖浏览器就能验证。
 *
 * 约束：本包禁止依赖 three / DOM / Node（由 `boundary.test.ts` 钉住），
 * 只做纯数据变换。用户可见文案统一用「构件 / 楼层」，不用「结点」。
 */

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object'
}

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

/**
 * 链接专业 → 中文短标签 + 图标字符。
 *
 * 图标用单字（建/结/机/场/它）而不是 SVG：树行只有 23px 高，专业又是
 * "一眼认出这是哪份文件"的辅助信息；单字在任何主题下都能读，也避免引入
 * 一套图标资源。枚举与宿主 `IFC_LINK_DISCIPLINES` 一一对应。
 */
export const DISCIPLINE_LABELS = Object.freeze({
  arch: { label: '建筑', icon: '建' },
  struct: { label: '结构', icon: '结' },
  mep: { label: '机电', icon: '机' },
  site: { label: '场地', icon: '场' },
  other: { label: '其它', icon: '它' },
})

type DisciplineKey = keyof typeof DISCIPLINE_LABELS

function isDisciplineKey(value: unknown): value is DisciplineKey {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DISCIPLINE_LABELS, value)
}

/** 专业标签；未知值原样返回（不编造专业）。 */
export function disciplineLabel(value: unknown): string {
  if (isDisciplineKey(value)) return DISCIPLINE_LABELS[value].label
  return typeof value === 'string' && value !== '' ? value : '其它'
}

/** 专业图标字符（树行的单字徽标）。 */
export function disciplineIcon(value: unknown): string {
  return isDisciplineKey(value) ? DISCIPLINE_LABELS[value].icon : '它'
}

/**
 * 多链接选择键：`linkId\u0000elementId`。
 *
 * 树高亮/框选候选都用它做复合键；`\u0000` 不会出现在 IFC expressID、链接 id
 * 或 GUID 里，拆分时按第一个分隔符切即可。
 */
export function selectionKey(linkId: string, elementId: string): string {
  return `${linkId}\u0000${elementId}`
}

/** 拆分 {@link selectionKey}；非法输入返回 null。 */
export function splitSelectionKey(key: unknown): { linkId: string; elementId: string } | null {
  if (typeof key !== 'string') return null
  const index = key.indexOf('\u0000')
  if (index <= 0 || index === key.length - 1) return null
  return { linkId: key.slice(0, index), elementId: key.slice(index + 1) }
}

/** 链接根行的稳定 id（不会与 IFC 节点的 expressID 撞）。 */
export function linkRowId(linkId: string): string {
  return `link:${linkId}`
}

/** IFC 实体名 -> 用户可读的类型名。 */
export function typeLabel(type: unknown): string {
  if (typeof type !== 'string' || type.trim() === '') return '未知类型'
  const key = type.trim().toUpperCase()
  return (TYPE_LABELS as Record<string, string>)[key] ?? key
}

/** 节点的默认显示名（IFC 允许 Name 为空，但 UI 不能显示空白行）。 */
export function nodeLabel(node: unknown): string {
  if (!isRecord(node)) return '未命名'
  const name = typeof node['name'] === 'string' ? node['name'].trim() : ''
  if (name !== '') return name
  if (node['kind'] === 'element') return `构件 #${String(node['id'])}`
  if (node['kind'] === 'storey') return '未命名楼层'
  const kind = node['kind']
  return (typeof kind === 'string' ? (KIND_LABELS as Record<string, string>)[kind] : undefined) ?? '未命名对象'
}

/** 构件显示名。 */
export function elementLabel(element: unknown): string {
  if (!isRecord(element)) return '构件'
  const name = typeof element['name'] === 'string' ? element['name'].trim() : ''
  return name !== '' ? name : `构件 #${String(element['id'])}`
}

/**
 * 按 IFC 类型做**确定性**哈希色（默认着色；按属性着色见下方 property* 系列）。
 *
 * 用 FNV-1a 32 位哈希：同一类型在任何会话、任何机器上颜色一致，验收截图
 * 可复现。色相取整到 360 分之一，避免同类型在两次计算里差 1e-9 导致
 * 浮点比较抖动。
 */
export function colorForType(type: unknown): number[] {
  const text = typeof type === 'string' && type.trim() !== '' ? type.trim().toUpperCase() : 'UNKNOWN'
  return colorFromText(text)
}

/** FNV-1a 32 位哈希 → 与 `colorForType` 同一套饱和度/明度。 */
function colorFromText(text: string): number[] {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  const hue = ((hash >>> 0) % 360) / 360
  return hslToRgb(hue, 0.55, 0.58)
}

/**
 * 按属性值着色的**未着色**颜色（属性缺失 / 空值）。
 *
 * 缺失与空值都表示"没有可比较的值"，所以共用同一个中性灰蓝，而不是把它们
 * 哈希进调色板——否则"没有值"会被伪装成一个真实取值，用户无法区分。
 * 颜色是顶点色口径（原始 sRGB 分量 0..1），只读。
 */
export const PROPERTY_UNSET_COLOR = Object.freeze([0.42, 0.46, 0.52])

/**
 * 同一属性名在同一个属性集里出现多个**不同**值时的警示色（值不唯一）。
 *
 * 与未着色区分开，UI 同时会报告这类构件的数量；绝不悄悄挑其中一个值。
 */
export const PROPERTY_CONFLICT_COLOR = Object.freeze([0.78, 0.38, 0.30])

/** 属性值分类状态 → 用户可读标签（属性着色统计/提示用）。 */
export const PROPERTY_COLOR_STATUS_LABELS = Object.freeze({
  value: '属性值',
  missing: '属性缺失',
  empty: '空值',
  conflict: '值不唯一',
})

/**
 * 按属性值做的确定性哈希色（跨会话/跨机器一致）。
 *
 * 与 `colorForType` 使用同一套 hue 参数，但哈希输入带 `PROPERTY\0` 前缀，
 * 避免"属性值恰好等于某个 IFC 类型名"时把两种着色方案混成同一个色相。
 * 值不做大小写/数字归一（IFC 属性值大小写有意义），仅把非字符串转成字符串。
 */
export function colorForPropertyValue(value: unknown): number[] {
  const text =
    typeof value === 'string'
      ? value
      : value === null || value === undefined
        ? ''
        : String(value)
  return colorFromText(`PROPERTY\u0000${text}`)
}

/** 属性值分类结果（`value` 只在唯一非空值时出现）。 */
export type PropertyValueClassification =
  | { status: 'missing' }
  | { status: 'empty' }
  | { status: 'conflict' }
  | { status: 'value'; value: string }

/**
 * 把一个构件在属性集里匹配到的**原始值列表**分类。
 *
 * 策略（明确、不编造）：
 *  - 没有匹配到该属性 → `missing`；
 *  - 匹配到但值全为空/空白 → `empty`；
 *  - 匹配到多个不同的非空值（或非空与空值混在一起）→ `conflict`；
 *  - 恰好一个非空值（重复写同一个值也算）→ `value`。
 *
 * 值按 worker 给的显示串比较（含可选单位），不在客户端二次格式化。
 */
export function classifyPropertyValues(values: unknown): PropertyValueClassification {
  if (!Array.isArray(values) || values.length === 0) return { status: 'missing' }
  const unique = new Set<string>()
  let sawEmpty = false
  let onlyValue = ''
  for (const raw of values) {
    const text =
      typeof raw === 'string'
        ? raw
        : raw === null || raw === undefined
          ? ''
          : String(raw)
    if (text.trim() === '') {
      sawEmpty = true
      continue
    }
    unique.add(text)
    onlyValue = text
  }
  if (unique.size === 0) return { status: 'empty' }
  if (unique.size > 1) return { status: 'conflict' }
  if (sawEmpty) return { status: 'conflict' }
  return { status: 'value', value: onlyValue }
}

/** 属性着色的结果：状态 + 可选真实值 + 原始 sRGB 颜色。 */
export interface PropertyColorResult {
  status: 'value' | 'missing' | 'empty' | 'conflict'
  value?: string
  color: readonly number[]
}

/**
 * 原始值列表 → `{ status, value?, color }`。
 *
 * 颜色是原始 sRGB 分量 `[r,g,b]`（0..1）；缺失/空值用 `PROPERTY_UNSET_COLOR`，
 * 值不唯一用 `PROPERTY_CONFLICT_COLOR`，真实值用确定性哈希色。
 */
export function propertyColorForValues(values: unknown): PropertyColorResult {
  const classification = classifyPropertyValues(values)
  if (classification.status === 'value') {
    return {
      status: 'value',
      value: classification.value,
      color: colorForPropertyValue(classification.value),
    }
  }
  if (classification.status === 'conflict') {
    return { status: 'conflict', color: PROPERTY_CONFLICT_COLOR }
  }
  return { status: classification.status, color: PROPERTY_UNSET_COLOR }
}

/**
 * 规范化按属性着色规则；缺字段/空白返回 null（调用方据此拒绝，而不是猜）。
 *
 * 规则只锁定 `(属性集名, 属性名)` 这一对键：同一个属性名在不同属性集里
 * 可能有不同含义，必须由用户明确选属性集。
 */
export function normalizePropertyColorRule(
  rule: unknown,
): { propertySet: string; propertyName: string } | null {
  if (!isRecord(rule)) return null
  const propertySet = typeof rule['propertySet'] === 'string' ? rule['propertySet'] : ''
  const propertyName = typeof rule['propertyName'] === 'string' ? rule['propertyName'] : ''
  // 只校验非空白；名字按服务端给的原文保留（属性集/属性名要与目录精确匹配，
  // 不能因为修掉空格反而匹配不到真实 IFC 名称）。
  if (propertySet.trim() === '' || propertyName.trim() === '') return null
  return { propertySet, propertyName }
}

/** HSL（0..1）→ 线性 sRGB 分量（0..1），three 的 Color 可直接用。 */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l]
  const hue2rgb = (p: number, q: number, t: number): number => {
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

/** 与 `/api/ifc/tree` 同形的空间树节点（只列视图逻辑读取的字段）。 */
export interface BimTreeNode {
  id: string
  kind?: string
  name?: string
  type?: string
  guid?: string
  children?: readonly BimTreeNode[]
}

/** 空间索引里的楼层条目。 */
export interface BimSpatialStorey {
  id: string
  name: string
  guid?: string
}

/** 空间索引里的构件条目。 */
export interface BimSpatialElement {
  id: string
  type: string
  name?: string
  guid?: string
  storeyId?: string
  storeyName?: string
  depth: number
}

/** `buildSpatialIndex` 的返回值。 */
export interface BimSpatialIndex {
  tree: unknown
  elements: Map<string, BimSpatialElement>
  elementsByGuid: Map<string, BimSpatialElement>
  elementList: BimSpatialElement[]
  storeys: BimSpatialStorey[]
  byId: Map<string, Record<string, unknown>>
  parentOf: Map<string, string>
  storeyCounts: Map<string, number>
}

/** 某个链接当前的视图过滤状态。 */
export interface BimViewState {
  hiddenElements?: ReadonlySet<string>
  isolatedId?: string | null
  soloStoreyId?: string | null
  hiddenStoreys?: ReadonlySet<string>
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
export function buildSpatialIndex(tree: unknown): BimSpatialIndex {
  const elements = new Map<string, BimSpatialElement>()
  const elementsByGuid = new Map<string, BimSpatialElement>()
  const elementList: BimSpatialElement[] = []
  const storeys: BimSpatialStorey[] = []
  const byId = new Map<string, Record<string, unknown>>()
  const parentOf = new Map<string, string>()
  const storeyCounts = new Map<string, number>()

  function visit(
    node: unknown,
    parentId: string | null,
    depth: number,
    storey: { id: string; node: Record<string, unknown> } | null,
  ): void {
    if (!isRecord(node)) return
    const nodeId = node['id']
    if (typeof nodeId !== 'string') return
    byId.set(nodeId, node)
    if (parentId !== null) parentOf.set(nodeId, parentId)

    const kind = node['kind']
    const currentStorey = kind === 'storey' ? { id: nodeId, node } : storey
    if (kind === 'storey') {
      storeys.push({
        id: nodeId,
        name: nodeLabel(node),
        ...(typeof node['guid'] === 'string' ? { guid: node['guid'] } : {}),
      })
    }
    if (kind === 'element') {
      const element: BimSpatialElement = {
        id: nodeId,
        type: typeof node['type'] === 'string' ? node['type'] : 'UNKNOWN',
        ...(typeof node['name'] === 'string' && node['name'].trim() !== ''
          ? { name: node['name'].trim() }
          : {}),
        ...(typeof node['guid'] === 'string' ? { guid: node['guid'] } : {}),
        ...(currentStorey === null
          ? {}
          : { storeyId: currentStorey.id, storeyName: nodeLabel(currentStorey.node) }),
        depth,
      }
      elements.set(nodeId, element)
      if (typeof element.guid === 'string' && element.guid !== '') {
        elementsByGuid.set(element.guid, element)
      }
      elementList.push(element)
      if (currentStorey !== null) {
        storeyCounts.set(currentStorey.id, (storeyCounts.get(currentStorey.id) ?? 0) + 1)
      }
    }
    // 叶子节点占 24k 里的绝大多数：不要为每个叶子分配一个空数组。
    const children = Array.isArray(node['children']) ? (node['children'] as unknown[]) : null
    if (children !== null) {
      for (const child of children) visit(child, nodeId, depth + 1, currentStorey)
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

/**
 * 打开文件后的**默认折叠集合**：只展开到楼层，构件/装配节点收起。
 *
 * 为什么不是"全展开"：148 MB 模型实测 9.95 万节点、首渲 9293 ms（见
 * tree-panel.js 的 M2-A 注释）。用户第一眼要的是"这份模型有哪些楼层"，
 * 不是 24k 个构件的平铺列表；把楼层以下全部折叠后首屏只需展开
 * 项目→场地→建筑→楼层这几行，展开成本从 O(全部节点) 降到 O(楼层数)。
 *
 * 规则（与用户手动展开互不冲突——这里只给**初始**集合）：
 *  - 楼层（`kind === 'storey'`）一律折叠：构件藏在楼层下面；
 *  - 楼层以下的中间节点（装配/分组）保留折叠：用户点开楼层时也不会
 *    被一次性灌进成百上千个构件行；
 *  - 项目/场地/建筑保持展开：否则用户只看到一行"项目"，还得逐级点开。
 *
 * @param tree `buildSpatialIndex` 使用的同一棵树
 * @returns 初始 `collapsed` 集合（可直接放进 store state）
 */
export function defaultCollapsedIds(tree: unknown): Set<string> {
  const collapsed = new Set<string>()
  const SPATIAL = new Set(['project', 'site', 'building', 'storey'])
  const walk = (node: unknown, depth: number): void => {
    if (!isRecord(node)) return
    const id = node['id']
    if (typeof id !== 'string') return
    const children = Array.isArray(node['children']) ? (node['children'] as unknown[]) : null
    const hasChildren = children !== null && children.length > 0
    const kind = node['kind']
    const isStorey = kind === 'storey'
    const isSpatial = typeof kind === 'string' && SPATIAL.has(kind)
    // 楼层一律折叠；非空间节点（构件/装配/分组）只要有子节点也折叠。
    // 根节点不折叠：否则整棵树在打开时只剩一行。
    if (isStorey || (depth > 0 && !isSpatial && hasChildren)) collapsed.add(id)
    if (children === null) return
    for (const child of children) walk(child, depth + 1)
  }
  walk(tree, 0)
  return collapsed
}

/** 名称 / GUID 的简单包含匹配（大小写不敏感）。 */
export function nodeMatches(node: unknown, query: unknown): boolean {
  const needle = String(query ?? '').trim().toLowerCase()
  if (needle === '') return true
  const record = isRecord(node) ? node : null
  const name =
    record !== null && typeof record['name'] === 'string' ? record['name'].toLowerCase() : ''
  const guid =
    record !== null && typeof record['guid'] === 'string' ? record['guid'].toLowerCase() : ''
  return name.includes(needle) || guid.includes(needle)
}

/**
 * 构件是否应在视口里可见。
 *
 * 优先级：逐构件隐藏 > 隔离 > 楼层单选 > 楼层隐藏。
 *
 * 逐构件隐藏排最前：用户点「隐藏选中」是一句明确的"现在别给我看它"，
 * 不应该被隔离/楼层状态重新解释回来；恢复统一走「显示全部」，语义只有
 * 一个出口。隔离选中时即使它所在楼层被隐藏也显示，否则"点树里的构件 →
 * 视口没反应"会像坏了。
 */
export function elementIsVisible(
  element: BimSpatialElement | null | undefined,
  view: BimViewState = {},
): boolean {
  if (element === null || element === undefined) return false
  if (view.hiddenElements instanceof Set && view.hiddenElements.has(element.id)) return false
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
export function visibleElementCount(
  index: BimSpatialIndex | null | undefined,
  view: BimViewState = {},
): number {
  if (index === null || index === undefined) return 0
  let count = 0
  for (const element of index.elementList) {
    if (elementIsVisible(element, view)) count += 1
  }
  return count
}

/**
 * 当前可见构件的 id 列表（功能区「全选 / 反选」用）。
 *
 * 与 `visibleElementCount` 共用同一个 `elementIsVisible` 判定：隐藏楼层、
 * 楼层单选、隔离、逐构件隐藏的优先级只有一份实现，不会出现"状态条说 10 个、
 * 全选却选了 12 个"。
 *
 * 复杂度 O(构件数)（24k 量级约 1–2 ms），不碰几何；选择本身也只写 store，
 * 视口按状态差量改顶点色，不需要重建任何 mesh。
 */
export function visibleElementIds(
  index: BimSpatialIndex | null | undefined,
  view: BimViewState = {},
): string[] {
  if (index === null || index === undefined) return []
  const ids: string[] = []
  for (const element of index.elementList) {
    if (elementIsVisible(element, view)) ids.push(element.id)
  }
  return ids
}

/** `flattenTree` 的选项（缺省/非法值按"空集合/未启用"处理）。 */
export interface BimTreeOptions {
  linkId?: string | undefined
  query?: string | undefined
  collapsed?: ReadonlySet<string> | undefined
  hiddenStoreys?: ReadonlySet<string> | undefined
  hiddenElements?: ReadonlySet<string> | undefined
  soloStoreyId?: string | null | undefined
  isolatedId?: string | null | undefined
}

/** 空间树展开后的一行（纯数据，面板只负责按 depth 缩进、按 kind 加图标）。 */
export interface BimTreeRow {
  id: string
  linkId?: string
  key?: string
  kind: unknown
  label: string
  type: string | undefined
  guid: string | undefined
  depth: number
  hasChildren: boolean
  expanded: boolean
  storeyId: string | undefined
  storeyName: string | undefined
  hidden: boolean
  visible: boolean
  count: number | undefined
  matched: boolean
}

/**
 * 树行展开。
 *
 * 搜索时忽略用户的折叠状态（命中的路径必须可见），并保留命中节点的祖先；
 * 非搜索时完全按 `collapsed` 集合展开。
 *
 * 返回的每一行都是纯数据，面板只负责按 `depth` 缩进、按 `kind` 加图标。
 */
export function flattenTree(
  tree: unknown,
  index: BimSpatialIndex,
  options: BimTreeOptions = {},
): BimTreeRow[] {
  const linkId = typeof options.linkId === 'string' && options.linkId !== '' ? options.linkId : null
  const query = String(options.query ?? '').trim()
  const collapsed = options.collapsed instanceof Set ? options.collapsed : new Set<string>()
  const hiddenStoreys =
    options.hiddenStoreys instanceof Set ? options.hiddenStoreys : new Set<string>()
  const hiddenElements =
    options.hiddenElements instanceof Set ? options.hiddenElements : new Set<string>()
  const soloStoreyId = options.soloStoreyId ?? null
  const isolatedId = options.isolatedId ?? null
  const matched = new Set<string>()

  if (query !== '') {
    const collect = (node: unknown): boolean => {
      if (!isRecord(node)) return false
      let hit = nodeMatches(node, query)
      const children = Array.isArray(node['children']) ? (node['children'] as unknown[]) : null
      if (children !== null) {
        for (const child of children) if (collect(child)) hit = true
      }
      const id = node['id']
      if (hit && typeof id === 'string') matched.add(id)
      return hit
    }
    collect(tree)
  }

  const rows: BimTreeRow[] = []
  const walk = (node: unknown, depth: number): void => {
    if (!isRecord(node)) return
    const id = node['id']
    if (typeof id !== 'string') return
    if (query !== '' && !matched.has(id)) return
    const children = Array.isArray(node['children']) ? (node['children'] as unknown[]) : null
    const expanded = query !== '' ? true : !collapsed.has(id)
    const kind = node['kind']
    const isStorey = kind === 'storey'
    const element = kind === 'element' ? index.elements.get(id) : undefined
    rows.push({
      id,
      // 多链接下 element id 会在两个 IFC 之间重复（都是 expressID），树行必须
      // 带上链接才能定位；`key` 只是行的稳定标识，选择仍用 (linkId, id)。
      ...(linkId === null ? {} : { linkId, key: `${linkId}\u0000${id}` }),
      kind,
      label: nodeLabel(node),
      type: typeof node['type'] === 'string' ? node['type'] : undefined,
      guid: typeof node['guid'] === 'string' ? node['guid'] : undefined,
      depth,
      hasChildren: children !== null && children.length > 0,
      expanded,
      storeyId: isStorey ? id : element?.storeyId,
      storeyName: isStorey ? nodeLabel(node) : element?.storeyName,
      hidden: isStorey
        ? hiddenStoreys.has(id)
        : kind === 'element' && hiddenElements.has(id),
      visible:
        kind === 'element'
          ? elementIsVisible(element, { hiddenElements, hiddenStoreys, soloStoreyId, isolatedId })
          : true,
      count: isStorey ? index.storeyCounts.get(id) ?? 0 : undefined,
      matched: query !== '' && nodeMatches(node, query),
    })
    if (expanded && children !== null) {
      for (const child of children) walk(child, depth + 1)
    }
  }
  walk(tree, 0)
  return rows
}

/** 多链接树展开的输入（项目 store 的链接快照；字段按实际使用收窄）。 */
export interface BimLinkTreeSource {
  id: string
  displayName?: string
  path?: string
  discipline?: string
  visible?: boolean
  tree?: unknown
  index?: BimSpatialIndex | null
  collapsed?: ReadonlySet<string>
  hiddenStoreys?: ReadonlySet<string>
  hiddenElements?: ReadonlySet<string>
  soloStoreyId?: string | null
  isolatedId?: string | null
}

/** 多链接树展开的选项。 */
export interface BimLinkTreeOptions {
  query?: string | undefined
  collapsedLinks?: ReadonlySet<string> | undefined
}

/** 多链接树的链接根行。 */
export interface BimLinkRow {
  id: string
  key: string
  linkId: string
  kind: 'link'
  label: string
  path: string
  discipline: string
  depth: number
  hasChildren: boolean
  expanded: boolean
  visible: boolean
  matched: boolean
}

/**
 * 多链接树的**行展开**：顶层每个链接一行，下面挂该链接自己的 IFC 空间树。
 *
 * 输入是项目 store 的链接快照数组（每个都带 tree/index/collapsed/过滤状态），
 * 输出仍是纯数据行，面板只负责缩进/图标/抽屉。行的形状：
 *
 *  - 链接根：`kind: 'link'`，`id: link:<linkId>`，`linkId`，显示名 + 专业 +
 *    路径 tooltip + 可见性开关；默认展开（`collapsedLinks` 里有它才收起）；
 *  - 空间节点：由 `flattenTree` 产出，`depth + 1`（链接根占第 0 层），
 *    `key = <linkId>\u0000<nodeId>`；
 *  - 搜索跨链接：链接显示名命中时保留整棵子树（按 query 展开），否则只保留
 *    命中节点及其祖先路径；两边都没命中就不出这一行。
 */
export function flattenLinkTrees(
  sources: unknown,
  options: BimLinkTreeOptions = {},
): Array<BimTreeRow | BimLinkRow> {
  const query = String(options.query ?? '').trim()
  const collapsedLinks =
    options.collapsedLinks instanceof Set ? options.collapsedLinks : new Set<string>()
  const rows: Array<BimTreeRow | BimLinkRow> = []
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!isRecord(source) || typeof source['id'] !== 'string') continue
    const id = source['id']
    const displayName =
      typeof source['displayName'] === 'string' && source['displayName'] !== ''
        ? source['displayName']
        : typeof source['path'] === 'string' && source['path'] !== ''
          ? source['path']
          : id
    const linkMatches = query !== '' && displayName.toLowerCase().includes(query.toLowerCase())
    const tree = source['tree']
    const index = source['index']
    const childRows =
      tree !== null && tree !== undefined && index !== null && index !== undefined
        ? flattenTree(tree, index as BimSpatialIndex, {
            linkId: id,
            query,
            // 这些字段来自 store 快照（JS）；flattenTree 内部仍按 instanceof Set /
            // nullish 防御，断言只描述调用约定，不改变运行时校验。
            collapsed: source['collapsed'] as ReadonlySet<string> | undefined,
            hiddenStoreys: source['hiddenStoreys'] as ReadonlySet<string> | undefined,
            hiddenElements: source['hiddenElements'] as ReadonlySet<string> | undefined,
            soloStoreyId: source['soloStoreyId'] as string | null | undefined,
            isolatedId: source['isolatedId'] as string | null | undefined,
          })
        : []
    if (query !== '' && !linkMatches && childRows.length === 0) continue
    const linkCollapsed = collapsedLinks.has(id)
    const expanded = query !== '' ? true : !linkCollapsed
    rows.push({
      id: linkRowId(id),
      key: `link\u0000${id}`,
      linkId: id,
      kind: 'link',
      label: displayName,
      path: typeof source['path'] === 'string' ? source['path'] : '',
      discipline: typeof source['discipline'] === 'string' ? source['discipline'] : 'other',
      depth: 0,
      hasChildren: childRows.length > 0,
      expanded,
      visible: source['visible'] !== false,
      matched: linkMatches,
    })
    if (!expanded) continue
    for (const row of childRows) {
      rows.push({ ...row, depth: row.depth + 1 })
    }
  }
  return rows
}

/**
 * 项目状态行：链接数 / 楼层数 / 构件数 / 当前显示数。
 *
 * `links` 是项目 store 的链接快照；`visibleCount` 由项目 store 用与视口同一套
 * 过滤判定算出（不在面板里重算，避免"状态说 10 个、画面显示 12 个"）。
 */
export function projectSummaryText(links: unknown, visibleCount: unknown): string {
  const list = Array.isArray(links) ? links : []
  if (list.length === 0) return '尚未导入 IFC 链接'
  let storeys = 0
  let elements = 0
  for (const link of list) {
    if (!isRecord(link)) continue
    const summary = isRecord(link['summary']) ? link['summary'] : null
    if (summary === null) continue
    const storeyList = summary['storeys']
    if (Array.isArray(storeyList)) storeys += storeyList.length
    const elementCount = summary['elementCount']
    if (typeof elementCount === 'number') elements += elementCount
  }
  const visible =
    typeof visibleCount === 'number' && Number.isFinite(visibleCount) ? visibleCount : elements
  return `${list.length} 个链接 · ${storeys} 个楼层 · ${elements} 个构件 · 当前显示 ${visible} 个`
}

/** 字节数 -> 人类可读（文件大小/几何载荷）。 */
export function formatBytes(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

/** 耗时 -> 短标签；未生成几何时返回空串。 */
export function formatElapsed(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return ''
  return value < 1 ? '<1 ms' : `${Math.round(value)} ms`
}

/**
 * 多链接项目的过滤状态描述（状态栏第二句）。
 *
 * 把各链接的过滤状态合成一句话：用户看到
 * "已隐藏 N 个构件"时不需要知道是哪个链接，展开细节在树里各自的行上。
 */
export function projectFilterText(
  links: unknown,
  options: { soloStoreyName?: string | undefined } = {},
): string {
  const list = Array.isArray(links) ? links : []
  let isolated = 0
  let hiddenElements = 0
  let hiddenStoreys = 0
  let solo = 0
  for (const link of list) {
    if (!isRecord(link)) continue
    if (link['isolatedId'] !== null && link['isolatedId'] !== undefined) isolated += 1
    if (link['hiddenElements'] instanceof Set) hiddenElements += link['hiddenElements'].size
    if (link['hiddenStoreys'] instanceof Set) hiddenStoreys += link['hiddenStoreys'].size
    if (link['soloStoreyId'] !== null && link['soloStoreyId'] !== undefined) solo += 1
  }
  if (isolated > 0) return '已隔离选中构件'
  if (solo > 0) {
    const name = options.soloStoreyName
    return name === undefined
      ? `${solo} 个链接仅显示单一楼层`
      : `仅显示楼层 ${name}`
  }
  if (hiddenElements > 0) return `已隐藏 ${hiddenElements} 个构件`
  if (hiddenStoreys > 0) return `已隐藏 ${hiddenStoreys} 个楼层`
  return '显示全部楼层'
}
