/**
 * 荷载页「显示荷载」组（P304）：**三个独立开关 + 工况下拉 + 方向下拉**。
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
 * ## 工况 / 方向过滤
 *
 * - 工况下拉（P308）：**只读写荷载预览工况 `store.previewCaseName`**，不写
 *   结果页的 `caseName`。选项来自文档 `loadCases`（组合随后），当前值优先
 *   预览选择，没有时回落到 `caseName` / 第一条工况（与 `loadDisplayCaseName()`
 *   同口径）。结果页的工况下拉有自己的状态——切荷载显示工况不会改变结果
 *   当前工况，反之亦然。
 * - 方向下拉：`all` = **当前荷载方向**（每条荷载按自己的方向画，不额外过滤）
 *   / `gravity` 重力 / `global` 全局轴 / `local` 局部轴。过滤逻辑在
 *   `loads.js` 的纯函数 `loadDisplayAllowed`，视口与单测共用。
 *
 * ## 标题里带当前值
 *
 * 两个下拉的标题是 `选择工况：恒载` / `方向：全部方向`：标题参与注册器的
 * "标题变了才重注册"比较，值一变功能区按钮文字立刻更新（与结果页「放大」
 * 下拉同一套机制），不依赖额外的 `refresh()` 时机。
 */
import { t } from './i18n.js'
import {
  LOAD_DIRECTION_FILTERS,
  isLoadDirectionFilter,
  loadCaseNames,
  loadCombinationNames,
} from './loads.js'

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

/**
 * 工况下拉的候选项：文档工况在前、组合在后。
 *
 * 标签带类型后缀（`恒载 · 工况` / `基本组合 · 组合`），因为两者在荷载展开里
 * 都能当"当前工况"，只写名字无法区分。坏文档返回空数组（按钮禁用）。
 *
 * @param {unknown} document
 * @returns {{value: string, label: string}[]}
 */
export function loadCaseChoices(document) {
  const choices = []
  for (const name of loadCaseNames(document)) {
    choices.push({ value: name, label: `${name} · ${t('struct.load.display.case-kind.case')}` })
  }
  for (const name of loadCombinationNames(document)) {
    if (choices.some((choice) => choice.value === name)) continue
    choices.push({
      value: name,
      label: `${name} · ${t('struct.load.display.case-kind.combination')}`,
    })
  }
  return choices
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
  case: svg('<path d="M4 6h16v12H4z"/><path d="M8 10h8M8 14h5"/>'),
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
      // 打开某一类时画布要立刻有箭头：`loadDisplayCaseName()` 自己会回落到
      // 第一条工况。这里**不写** `caseName`（那会切掉结果当前工况），也不
      // 伪造一次"用户选了预览工况"——预览选择只在用户动下拉时产生。
      refreshRibbon()
      return say(
        t(next ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
          label: t(entry.nounKey),
        }),
      )
    },
  }))

  const currentCase = () => {
    if (typeof store.loadDisplayCaseName === 'function') return store.loadDisplayCaseName()
    return typeof store.caseName === 'string' && store.caseName !== '' ? store.caseName : null
  }

  const caseCommand = {
    ...base('struct.load.display.case', 63, ICONS.case),
    kind: 'dropdown',
    title: () =>
      t('struct.load.display.case', {
        case: currentCase() ?? t('struct.load.display.case-none'),
      }),
    options: () => loadCaseChoices(store.document),
    selected: () => currentCase() ?? undefined,
    select(value) {
      if (typeof value !== 'string' || value === '') return
      // 只接受当前候选项里的值：过期名字写进 store 会让按钮显示一个文档里
      // 根本不存在的工况（菜单只可能点到现有项，脚本调用才可能越界）。
      if (!loadCaseChoices(store.document).some((choice) => choice.value === value)) return
      // 只写荷载预览；**不广播** `bio:struct-case-changed`——结果页按自己的
      // `caseName` 显示，不能被荷载页的选择带走。
      store.setPreviewCase?.(value)
      refreshRibbon()
      return say(t('struct.load.display.case.toast', { case: value }))
    },
    enabled: () => loadCaseChoices(store.document).length > 0,
    disabledReason: () =>
      loadCaseChoices(store.document).length > 0
        ? null
        : store.document === null || store.document === undefined
          ? t('struct.load.display.case.no-document')
          : t('struct.load.display.case.empty'),
  }

  const directionCommand = {
    ...base('struct.load.display.direction', 64, ICONS.direction),
    kind: 'dropdown',
    title: () =>
      t('struct.load.display.direction', {
        direction: loadDirectionFilterLabel(store.loadDirectionFilter),
      }),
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

  return [...toggles, caseCommand, directionCommand]
}

