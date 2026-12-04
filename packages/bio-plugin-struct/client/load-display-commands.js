/**
 * 荷载页「显示荷载」组（P304 / 需求 5）：**三个独立开关 + 样式下拉 + 方向下拉**。
 *
 * ## 为什么在 `bio-plugin-struct` 而不是工作台
 *
 * 显示状态（`showPointLoads` / `showFrameLoads` / `showSurfaceLoads` /
 * `loadDirectionFilter`）与画布都在本包的 store / 视口里；功能区命令可以
 * 注册到任意页签（`tab: 'load'` 是 bio-ui 的内置页签），所以这里只需要
 * 一个纯描述符模块，不跨包调用工作台。
 *
 * 视图页原来的「显示荷载」总开关按用户裁决**移除**：荷载页这一组才是唯一
 * 入口。三个开关彼此独立——只画点荷载、只画框架荷载、只画面荷载都是合法
 * 组合，不能用一个总开关 + 分类过滤冒充。
 *
 * ## 样式 / 方向过滤（需求 5 起）
 *
 * - **样式下拉**（替代原工况下拉）：只列文档 `patterns[]`，读写
 *   `store.loadDisplayPatternId`。选项 `'all'` = 全部样式；没有选中时显示层
 *   回落到第一条样式（用户要求「没有收到事件时默认第一个样式」）。选值同时
 *   派发 `bio:struct-load-display-pattern`（`detail.patternId`；`null` =
 *   全部样式），与工作台保持同一契约。荷载显示**不再展开工况/组合**，所以
 *   这个选择不会改变结果页的 `caseName`。
 * - 方向下拉：`all` = **当前荷载方向**（每条荷载按自己的方向画，不额外过滤）
 *   / `gravity` 重力 / `global` 全局轴 / `local` 局部轴。过滤逻辑在
 *   `loads.js` 的纯函数 `loadDisplayAllowed`，视口与单测共用。
 *
 * ## 标题与 tooltip
 *
 * 下拉按钮文字由 bio-ui 直接取**选中项标签**（`全部方向` / `恒载样式`），
 * 不靠标题携带当前值。样式标题仍带当前值（`选择样式：恒载样式`，无选中时
 * 兜底）；方向标题只写「方向」——tooltip 由 bio-ui 组装成 `标题（当前：
 * 选中项）`，标题里再写一次当前值就会出现「方向：全部方向（当前：全部方向）」
 * 的重复。
 */
import { t } from './i18n.js'
import { LOAD_DIRECTION_FILTERS, isLoadDirectionFilter } from './loads.js'
import {
  LOAD_DISPLAY_PATTERN_EVENT,
  LOAD_PATTERN_ALL,
  loadPatternChoices,
  loadPatternsOf,
  resolveLoadPatternSelection,
} from './load-patterns.js'

/** 荷载页页签 id（bio-ui 内置页签）。 */
export const LOAD_DISPLAY_TAB = 'load'

/** 「显示荷载」组 id：与施加/卸载组区分，组序用组内最小 order。 */
export const LOAD_DISPLAY_GROUP = 'load-display'

/** 三个分类开关的稳定 id / store 字段 / 词条。 */
export const LOAD_DISPLAY_TOGGLES = Object.freeze([
  {
    id: 'struct.load.display.point',
    field: 'showPointLoads',
    setter: 'setShowPointLoads',
    patchKey: 'point',
    labelKey: 'struct.load.display.point',
    nounKey: 'struct.load.display.noun.point',
    iconKey: 'point',
    order: 60,
  },
  {
    id: 'struct.load.display.frame',
    field: 'showFrameLoads',
    setter: 'setShowFrameLoads',
    patchKey: 'frame',
    labelKey: 'struct.load.display.frame',
    nounKey: 'struct.load.display.noun.frame',
    iconKey: 'frame',
    order: 61,
  },
  {
    id: 'struct.load.display.surface',
    field: 'showSurfaceLoads',
    setter: 'setShowSurfaceLoads',
    patchKey: 'surface',
    labelKey: 'struct.load.display.surface',
    nounKey: 'struct.load.display.noun.surface',
    iconKey: 'surface',
    order: 62,
  },
])

/** 方向过滤的界面名（顺序 = `LOAD_DIRECTION_FILTERS`）。 */
const DIRECTION_LABEL_KEYS = Object.freeze({
  all: 'struct.load.display.direction.all',
  gravity: 'struct.load.display.direction.gravity',
  global: 'struct.load.display.direction.global',
  local: 'struct.load.display.direction.local',
})

/** 取方向界面名；坏值回落 `all`（与 store 的白名单一致）。 */
export function loadDirectionFilterLabel(value) {
  const key = isLoadDirectionFilter(value) ? value : 'all'
  return t(DIRECTION_LABEL_KEYS[key])
}

/** 24×24 Inline SVG（与视图页同一套画法：`currentColor` 描边）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  point: svg('<path d="M12 4v10"/><path d="M8 10l4 4 4-4"/><circle cx="12" cy="19" r="2"/>'),
  frame: svg('<path d="M3 6h18"/><path d="M6 10v8M11 10v8M16 10v8M21 10v8"/><path d="M4 21h16"/>'),
  surface: svg('<path d="M3 4h18v16H3z"/><path d="M8 8v8M12 8v8M16 8v8"/>'),
  pattern: svg('<path d="M4 6h16v12H4z"/><path d="M8 10h8M8 14h5"/>'),
  direction: svg('<path d="M12 20V4"/><path d="M7 9l5-5 5 5"/><path d="M5 20h14"/>'),
}

/**
 * 生成荷载页「显示荷载」组的 5 条命令。
 *
 * @param {{
 *   store: object,
 *   report?: (message: string) => void,
 *   api?: { shell?: { ribbon?: { refresh?: () => void } } },
 * }} options
 * @returns {object[]} bio-ui 的 `RibbonCommand` 数组（含两个 dropdown）
 */
export function createLoadDisplayCommands({ store, report = () => {}, api } = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createLoadDisplayCommands 需要结构数据层 store（读/写荷载显示状态）')
  }

  const say = (message, tone = 'info') => {
    report(message, tone)
    return message
  }

  /** 功能区是可选平台能力：没有它只是按钮文字不刷新，不影响 store。 */
  const refreshRibbon = () => {
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      console.warn('[bio-plugin-struct] 刷新功能区失败', error)
    }
  }

  const groupLabel = () => t('struct.load.display.group')
  const base = (id, order, icon) => ({
    id,
    tab: LOAD_DISPLAY_TAB,
    group: LOAD_DISPLAY_GROUP,
    groupLabel,
    order,
    size: 'small',
    icon,
  })

  const toggles = LOAD_DISPLAY_TOGGLES.map((entry) => ({
    ...base(entry.id, entry.order, ICONS[entry.iconKey]),
    title: () => t(entry.labelKey),
    checked: () => store[entry.field] === true,
    run() {
      const next = store[entry.field] !== true
      // 旧 store 替身没有新 setter：不抛，回执仍反映其当前（回落的）状态。
      if (typeof store[entry.setter] === 'function') store[entry.setter](next)
      else if (typeof store.setLoadVisibility === 'function') {
        store.setLoadVisibility({ [entry.patchKey]: next })
      }
      // 打开某一类时画布要立刻有箭头：`loadDisplayPatternOf()` 自己会回落到
      // 第一条样式。这里**不写** `caseName`（那会切掉结果当前工况），也不
      // 伪造一次"用户选了样式"——样式选择只在用户动下拉 / 工作台事件时产生。
      refreshRibbon()
      return say(
        t(next ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
          label: t(entry.nounKey),
        }),
      )
    },
  }))

  /** 当前选择：store 有现成解析就用它；单测替身没有时按同一纯函数回落。 */
  const currentPattern = () => {
    if (typeof store.loadDisplayPatternOf === 'function') return store.loadDisplayPatternOf()
    return resolveLoadPatternSelection(store.document, store.loadDisplayPatternId ?? null)
  }

  /** 选择值 → 下拉 / 标题上的可读名（`'all'` 用「全部样式」）。 */
  const patternLabel = (selection) => {
    if (selection === LOAD_PATTERN_ALL) return t('struct.load.display.pattern-all')
    const pattern = loadPatternsOf(store.document).find((item) => item.id === selection)
    if (pattern === undefined) return t('struct.load.display.pattern-none')
    return pattern.name.trim() === '' ? `#${pattern.id}` : pattern.name
  }

  /**
   * 派发跨插件事件：`detail.patternId` 是数字，`'all'` 时发 `null`。
   *
   * 非浏览器 / 没有全局事件目标时静默跳过（单测直接调 `select()` 不炸）。
   */
  const dispatchPatternSelection = (selection) => {
    const target = typeof globalThis === 'object' && globalThis !== null ? globalThis : null
    if (target === null || typeof target.dispatchEvent !== 'function') return false
    const detail = { patternId: selection === LOAD_PATTERN_ALL ? null : selection }
    try {
      const event =
        typeof CustomEvent === 'function'
          ? new CustomEvent(LOAD_DISPLAY_PATTERN_EVENT, { detail })
          : Object.assign(new Event(LOAD_DISPLAY_PATTERN_EVENT), { detail })
      target.dispatchEvent(event)
      return true
    } catch (error) {
      console.warn('[bio-plugin-struct] 派发荷载样式选择事件失败', error)
      return false
    }
  }

  const patternCommand = {
    // 59：排在三个开关（60/61/62）之前——用户先选样式，再看显示哪几类荷载。
    ...base('struct.load.display.pattern', 59, ICONS.pattern),
    kind: 'dropdown',
    title: () =>
      t('struct.load.display.pattern', {
        pattern: patternLabel(currentPattern()),
      }),
    // 第一项固定「全部样式」：工作台事件里的 `null` 语义就是它，用户也能在这里
    // 主动回到"看全部样式"。
    options: () => [
      { value: LOAD_PATTERN_ALL, label: t('struct.load.display.pattern-all') },
      ...loadPatternChoices(store.document),
    ],
    selected: () => {
      const current = currentPattern()
      return current === null || current === undefined ? undefined : String(current)
    },
    select(value) {
      const selection =
        value === LOAD_PATTERN_ALL
          ? LOAD_PATTERN_ALL
          : Number.isInteger(Number(value)) && Number(value) > 0
            ? Number(value)
            : undefined
      if (selection === undefined) return
      // 只接受当前候选项里的样式 id：过期 id 写进 store 会让按钮显示一个文档里
      // 根本不存在的样式（菜单只可能点到现有项，脚本调用才可能越界）。
      if (selection !== LOAD_PATTERN_ALL) {
        const exists = loadPatternsOf(store.document).some((pattern) => pattern.id === selection)
        if (!exists) return
      }
      // store 是真相源；事件让工作台/其它消费者同步（视口监听同一条事件）。
      store.setLoadDisplayPatternId?.(selection)
      dispatchPatternSelection(selection)
      refreshRibbon()
      return say(
        t('struct.load.display.pattern.toast', { pattern: patternLabel(selection) }),
      )
    },
    enabled: () => loadPatternsOf(store.document).length > 0,
    disabledReason: () =>
      loadPatternsOf(store.document).length > 0
        ? null
        : store.document === null || store.document === undefined
          ? t('struct.load.display.pattern.no-document')
          : t('struct.load.display.pattern.empty'),
  }

  const directionCommand = {
    ...base('struct.load.display.direction', 64, ICONS.direction),
    kind: 'dropdown',
    // 静态标题：按钮文字来自选中项标签，tooltip 由 bio-ui 拼成
    // `方向（当前：全部方向）`——只出现一次当前值，不再重复。
    title: () => t('struct.load.display.direction-title'),
    options: () =>
      LOAD_DIRECTION_FILTERS.map((value) => ({
        value,
        label: loadDirectionFilterLabel(value),
      })),
    selected: () =>
      isLoadDirectionFilter(store.loadDirectionFilter) ? store.loadDirectionFilter : 'all',
    select(value) {
      if (!isLoadDirectionFilter(value)) return
      store.setLoadDirectionFilter?.(value)
      refreshRibbon()
      return say(
        t('struct.load.display.direction.toast', {
          direction: loadDirectionFilterLabel(value),
        }),
      )
    },
  }

  return [...toggles, patternCommand, directionCommand]
}

