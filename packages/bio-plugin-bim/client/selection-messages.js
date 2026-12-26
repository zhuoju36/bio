/**
 * 选择相关文案（中英成对）。
 *
 * ## 为什么不直接 import `@building-in-one/bio-i18n`
 *
 * BIM 客户端目前**没有** i18n 依赖：树/属性/视口的历史文案都是中文直出，
 * 本轮只新增"选择"这一小块文案，不值得为一个面板引入新的包依赖与 importmap
 * 接线。但"新文案只写中文"会留下以后无法批量翻译的硬编码，所以这里先把
 * **中英两份词条集中在本文件**，调用点只认 key：
 *
 *  - 语言从宿主 `document.documentElement.lang` 读（`zh*` → 中文，`en*` →
 *    英文），读不到时回退中文（与当前产品默认语言一致）；
 *  - 占位符 `{count}` / `{mode}` / `{type}` 由 `selectionText` 替换，缺参数
 *    保留原文（与 bio-i18n 的容错口径一致）；
 *  - 词条成对由 `selection-messages.test.js` 钉住：任何一边少一条就失败。
 *
 * 等 BIM 接入 bio-i18n 时，把这些 key 原样搬进插件 catalog 即可，调用点
 * 不需要再改。
 */

/** 词条表：locale → key → 文案。两边 key 必须完全一致。 */
export const SELECTION_MESSAGES = Object.freeze({
  'zh-CN': Object.freeze({
    /** 多选属性面板标题。 */
    'selection.count': '已选 {count} 个构件',
    /** 多选类型统计小标题。 */
    'selection.types': '类型统计',
    /** 单个类型的计数后缀：`× 3`（类型名单独一列）。 */
    'selection.typeCount': '× {count}',
    /** 多选时提示"详情只对单选开放"，避免用户以为属性丢了。 */
    'selection.singleHint': '单选一个构件可查看属性集。',
    /** 框选语义标签。 */
    'selection.box.window': '窗口选择',
    'selection.box.crossing': '交叉选择',
    /** 框选结果回执。 */
    'selection.box.selected': '{mode} · 选中 {count} 个构件',
    'selection.box.empty': '{mode} · 没有框中构件',
    'selection.box.emptyCleared': '{mode} · 没有框中构件，已清空选择',
    /** 功能区「选择」组（与视口框选共用同一套选择语义）。 */
    'selection.ribbon.group': '选择',
    'selection.ribbon.selectAll': '全选',
    'selection.ribbon.invert': '反选',
    'selection.ribbon.clear': '取消选择',
    'selection.ribbon.selectAllHint': '选中所有可见构件（尊重楼层/隔离/隐藏过滤）',
    'selection.ribbon.invertHint': '在当前可见集合里反选（已选移出、未选加入）',
    'selection.ribbon.clearHint': '清空选择集（不改变可见性）',
    'selection.ribbon.noVisible': '当前没有可见构件',
    'selection.ribbon.noSelection': '当前没有选中的构件',
    'selection.ribbon.selected': '已选中 {count} 个可见构件',
    'selection.ribbon.inverted': '反选后选中 {count} 个可见构件',
    /** 视口右键菜单（顺序与结构视口一致）。 */
    'selection.menu.invert': '反选',
    'selection.menu.isolate': '隔离选中',
    'selection.menu.hideSelected': '隐藏选中',
    'selection.menu.showAll': '显示全部',
  }),
  'en-US': Object.freeze({
    'selection.count': '{count} elements selected',
    'selection.types': 'Type summary',
    'selection.typeCount': '× {count}',
    'selection.singleHint': 'Select a single element to see its property sets.',
    'selection.box.window': 'Window selection',
    'selection.box.crossing': 'Crossing selection',
    'selection.box.selected': '{mode} · {count} elements selected',
    'selection.box.empty': '{mode} · No elements in box',
    'selection.box.emptyCleared': '{mode} · No elements in box; selection cleared',
    'selection.ribbon.group': 'Selection',
    'selection.ribbon.selectAll': 'Select all',
    'selection.ribbon.invert': 'Invert selection',
    'selection.ribbon.clear': 'Clear selection',
    'selection.ribbon.selectAllHint': 'Select every visible element (respects storey/isolate/hide filters)',
    'selection.ribbon.invertHint': 'Invert within the visible set (selected removed, unselected added)',
    'selection.ribbon.clearHint': 'Clear the selection set (visibility unchanged)',
    'selection.ribbon.noVisible': 'No visible elements',
    'selection.ribbon.noSelection': 'No elements selected',
    'selection.ribbon.selected': '{count} visible elements selected',
    'selection.ribbon.inverted': 'Inverted: {count} visible elements selected',
    'selection.menu.invert': 'Invert selection',
    'selection.menu.isolate': 'Isolate selected',
    'selection.menu.hideSelected': 'Hide selected',
    'selection.menu.showAll': 'Show all',
  }),
})

/** 支持的 locale；`normalizeSelectionLocale` 只在这两个之间取值。 */
export const SELECTION_LOCALES = Object.freeze(['zh-CN', 'en-US'])

/** 宽松 locale → 受支持 locale（`en-GB`/`zh` 都能归一到词条表）。 */
export function normalizeSelectionLocale(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (text.startsWith('en')) return 'en-US'
  return 'zh-CN'
}

/** 从宿主 document 读当前语言；Node 测试/无 DOM 时回退中文。 */
export function detectSelectionLocale(doc) {
  const target = doc ?? globalThis.document
  return normalizeSelectionLocale(target?.documentElement?.lang ?? '')
}

/**
 * 取一条选择文案。
 *
 * @param {string} key 词条 key（如 `selection.count`）
 * @param {Record<string, unknown>} [params] 占位符参数
 * @param {{locale?: string, doc?: Document}} [options] 测试/嵌入方显式指定语言
 */
export function selectionText(key, params = {}, options = {}) {
  const locale = normalizeSelectionLocale(
    options.locale ?? detectSelectionLocale(options.doc),
  )
  const table = SELECTION_MESSAGES[locale] ?? SELECTION_MESSAGES['zh-CN']
  const template = table[key] ?? SELECTION_MESSAGES['zh-CN'][key] ?? key
  return String(template).replace(/\{(\w+)\}/g, (match, name) =>
    params[name] === undefined || params[name] === null ? match : String(params[name]),
  )
}

/**
 * 框选语义的中文/英文标签（`window` / `crossing` → 文案）。
 *
 * 未知语义按 window 处理：提示宁可说"窗口选择"，也不显示半截 key。
 */
export function selectionBoxModeLabel(mode, options = {}) {
  return selectionText(`selection.box.${mode === 'crossing' ? 'crossing' : 'window'}`, {}, options)
}

/**
 * 多选类型统计里的类型名。
 *
 * 中文沿用 `typeLabel()` 的短名（墙/柱/梁）；英文没有维护全量 IFC 术语表，
 * 直接用 IFC 实体名（`IFCWALL`）而不是机翻——对工程师来说实体名比错译更
 * 可核对。这条限制写在报告里。
 */
export function selectionTypeLabel(type, typeLabel, options = {}) {
  const locale = normalizeSelectionLocale(
    options.locale ?? detectSelectionLocale(options.doc),
  )
  if (locale === 'en-US') {
    return typeof type === 'string' && type.trim() !== '' ? type.trim().toUpperCase() : 'UNKNOWN'
  }
  return typeLabel(type)
}
