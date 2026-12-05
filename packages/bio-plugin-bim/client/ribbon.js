/**
 * BIM 功能区：**「开始」页签的文件组** + 「BIM 查看」页签的显示命令。
 *
 * ## 命令放在哪
 *
 * | 页签 | 分组 | 命令 |
 * |---|---|---|
 * | 开始（宿主 `file` 页签） | 文件 | 打开 IFC、关闭 |
 * | BIM 查看 | 显示 | 楼层过滤、隔离选中、隐藏选中、显示全部、缩放到选择、缩放到全部 |
 * | BIM 查看 | 选择 | 全选、反选、取消选择（候选集 = 当前可见构件） |
 *
 * 为什么打开/关闭挪到「开始」：文件的打开/关闭是**会话级**动作，用户找它时
 * 视线扫的是最左侧的「开始 → 文件」（Office/SAP 的共同习惯）；「BIM 查看」
 * 只留"看哪一段模型"的显示命令，页签语义因此更干净。
 *
 * 全部是**查看/显示**动作，刻意不注册建模/荷载/分析类命令——ADR-0058 §4
 * 定死了只读边界，给一个灰色占位按钮也会让用户以为以后能在这里建模。
 * 按钮的可用性全部读 store 的当前状态：没有打开文件时，只有「打开」可用。
 *
 * ## 宿主默认文件命令
 *
 * BIM profile 还装了宿主层面的文件能力（「新建」等，由 `app.js` 注册）。
 * 本插件是只读查看器，这些命令在这里没有意义，必须从「开始 → 文件」组里
 * 消失。bio-ui 的 `Ribbon` 只有 `registerCommand`（返回**自己**的注销函数），
 * **没有**按 profile 隐藏别人的命令/提供命令可见性过滤的 API（见
 * `packages/bio-ui/src/ribbon.ts` 的 `Ribbon` 接口）；而本任务的边界是
 * 只改 `packages/bio-plugin-bim/**`，不能动 bio-ui / examples。
 * 因此这里用宿主本来就给插件的样式注入器 `api.injectStylesOnce`，按
 * **稳定的命令 id** 把宿主文件命令在「开始」页签里隐藏：
 *
 *  - 按 id 而不是按文字/语言：切语言后仍然命中；
 *  - 按「开始」页签作用域：只影响这一个页签，别的页签/快捷键注册不受牵连；
 *  - 不删除命令对象：宿主自己的快捷键/其它入口仍然工作，我们只负责
 *    "BIM 的开始页文件组只显示 BIM 的两个按钮"这个界面事实。
 *
 * 这比在 DOM 里删节点稳（ribbon 每次 `renderAll()` 会重建按钮，删了还会回来），
 * 也比拦截 `registerRibbonCommand` 干净（那会把宿主注册顺序变成隐式契约）。
 */

import { filterText } from './logic.js'
import { selectionText } from './selection-messages.js'

export const BIM_RIBBON_TAB_ID = 'bim'

/** 宿主平台页签 id：标题就是「开始」。文件命令注册到这里。 */
export const BIM_FILE_TAB_ID = 'file'

/** 页签描述（注册用的稳定对象）。 */
export const BIM_RIBBON_TAB = Object.freeze({
  id: BIM_RIBBON_TAB_ID,
  title: 'BIM 查看',
  order: 12,
  empty: {
    title: '暂无 BIM 命令',
    hint: '打开一个 IFC 文件后，这里会出现楼层过滤、隐藏与缩放命令。',
  },
})

/**
 * 宿主注册的文件命令 id（BIM profile 下要从「开始 → 文件」组隐藏）。
 *
 * 列出已知的多个命名变体而不是用 `^bio.file.` 前缀：前缀会连
 * `bio.file.settings`（设置）一起隐藏，而设置是宿主级系统命令，应该保留。
 */
export const HOST_FILE_COMMAND_IDS = Object.freeze([
  'bio.file.new-project',
  'bio.file.newProject',
  'bio.file.new',
  'bio.file.open',
  'bio.file.open-project',
  'bio.file.save',
  'bio.file.save-as',
  'bio.file.saveAs',
  'bio.file.import',
  'bio.file.export',
  'host.file.new',
  'host.file.open',
  'host.file.save',
  'host.file.save-as',
  'host.file.import',
  'host.file.export',
])

const ICON_OPEN =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 7h6l2 2h10v10H3z"/><path d="M3 7V5h6l2 2"/></svg>'
const ICON_CLOSE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
const ICON_FLOOR =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/></svg>'
const ICON_ISOLATE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="4"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>'
const ICON_HIDE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 12s3.4-5.5 9-5.5S21 12 21 12s-3.4 5.5-9 5.5S3 12 3 12z"/>' +
  '<circle cx="12" cy="12" r="2.4"/><path d="M4 4l16 16"/></svg>'
const ICON_ALL =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/>' +
  '<rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/></svg>'
const ICON_ZOOM_SELECTION =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>' +
  '<circle cx="12" cy="11" r="3"/><path d="M14.2 13.2L17 16"/></svg>'
const ICON_ZOOM =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><path d="M9 9h6v6H9z"/></svg>'
// 选择组图标：全选（虚线框 + 勾）、反选（双向箭头）、取消（框 + 斜杠）。
const ICON_SELECT_ALL =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" stroke-dasharray="2 2"/>' +
  '<path d="M8 12.5l3 3 5.5-6"/></svg>'
const ICON_INVERT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 8h13l-3-3M20 16H7l3 3"/></svg>'
const ICON_SELECT_NONE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M6 18L18 6"/></svg>'

/**
 * 「开始」页签里隐藏宿主文件命令的 CSS。
 *
 * 单独导出是为了让"隐藏了哪些命令"可单测（不用起浏览器）；选择器只作用于
 * `data-tab="file"` 的页签面板，`!important` 是为了压过宿主按钮的 display
 * 兜底（按钮本身没有内联 display，这里是防御性写法，不影响其它页签）。
 *
 * @param {readonly string[]} ids 要隐藏的命令 id
 * @returns {string} 可直接交给 `api.injectStylesOnce` 的 CSS 文本
 */
export function hostFileCommandHideStyles(ids = HOST_FILE_COMMAND_IDS) {
  const list = Array.isArray(ids) ? ids : []
  return list
    .filter((id) => typeof id === 'string' && id !== '')
    .map((id) =>
      `.bio-shell-ribbon-panel[data-tab="${BIM_FILE_TAB_ID}"] [data-command="${id}"]` +
      '{display:none !important}',
    )
    .join('\n')
}

/**
 * 把宿主文件命令从「开始 → 文件」组隐藏（见文件头注释）。
 *
 * @returns {() => void} 注销样式注入
 */
function hideHostFileCommands(api) {
  if (typeof api?.injectStylesOnce !== 'function') return () => {}
  try {
    return api.injectStylesOnce('bio-plugin-bim.ribbon-host-file', hostFileCommandHideStyles())
  } catch (error) {
    console.warn('[bio-plugin-bim] 隐藏宿主文件命令失败', error)
    return () => {}
  }
}

/**
 * 生成命令描述符。
 *
 * @param {object} options
 * @param {ReturnType<import('./bim-store.js').createBimStore>} options.store
 * @param {{ ui?: { prompt?: Function, confirm?: Function }, notify?: Function }} options.api
 */
export function createBimRibbonCommands({ store, api }) {
  const isOpen = () => store.getState().sessionId !== null
  const hasSelection = () => (store.getState().selectedIds ?? []).length > 0
  const hasVisible = () => store.getVisibleIds().length > 0
  const selectedHidden = () => {
    const state = store.getState()
    return state.selectedId !== null && state.hiddenElements.has(state.selectedId)
  }
  const disabledOpen = () => '请先打开 IFC 文件'
  const disabledSelection = () => selectionText('selection.ribbon.noSelection')
  const disabledVisible = () => selectionText('selection.ribbon.noVisible')

  return [
    {
      id: 'bim.open',
      tab: BIM_FILE_TAB_ID,
      group: 'file',
      groupLabel: '文件',
      title: '打开 IFC',
      order: 10,
      size: 'large',
      icon: ICON_OPEN,
      hint: '按宿主本地路径打开，或把 .ifc 拖进视口',
      enabled: () => true,
      run: async () => {
        const prompt = api?.ui?.prompt
        if (typeof prompt !== 'function') {
          api?.notify?.('当前宿主没有输入对话框（api.ui.prompt）；请在左栏「BIM 模型树」输入路径。', 'error')
          return
        }
        let path
        try {
          path = await prompt({
            title: '打开 IFC',
            label: 'IFC 文件路径',
            message: '输入宿主本地的 .ifc 文件路径（绝对路径或相对当前工作目录）。',
            placeholder: '/path/to/model.ifc',
            confirmLabel: '打开',
            validate: (value) => (String(value ?? '').trim() === '' ? '路径不能为空' : null),
          })
        } catch (error) {
          api?.notify?.(`输入路径失败：${error instanceof Error ? error.message : String(error)}`, 'error')
          return
        }
        if (path === null || String(path).trim() === '') return
        await store.openPath(String(path).trim())
      },
    },
    {
      id: 'bim.close',
      tab: BIM_FILE_TAB_ID,
      group: 'file',
      groupLabel: '文件',
      title: '关闭',
      order: 20,
      size: 'small',
      icon: ICON_CLOSE,
      hint: '关闭当前 IFC 会话（不修改文件）',
      enabled: isOpen,
      disabledReason: disabledOpen,
      run: () => {
        void store.close()
      },
    },
    {
      id: 'bim.storey-filter',
      kind: 'dropdown',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: '显示',
      title: '楼层过滤',
      order: 10,
      size: 'small',
      icon: ICON_FLOOR,
      hint: '只显示某一个楼层；「全部楼层」恢复',
      enabled: isOpen,
      disabledReason: disabledOpen,
      options: () => {
        const state = store.getState()
        const options = [{ value: 'all', label: '全部楼层' }]
        for (const storey of state.index?.storeys ?? []) {
          const count = state.index?.storeyCounts.get(storey.id) ?? 0
          options.push({ value: storey.id, label: `${storey.name}（${count} 构件）` })
        }
        return options
      },
      selected: () => store.getState().soloStoreyId ?? 'all',
      select: (value) => {
        store.setSoloStorey(value === 'all' ? null : value)
      },
    },
    {
      id: 'bim.isolate',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: '显示',
      title: '隔离选中',
      order: 20,
      size: 'small',
      icon: ICON_ISOLATE,
      hint: '只显示当前选中构件；「显示全部」恢复',
      enabled: hasSelection,
      disabledReason: disabledSelection,
      run: () => {
        store.isolateSelected()
      },
    },
    // ── 选择组：全选 / 反选 / 取消选择 ─────────────────────────
    //
    // 独立成组（而不是塞进「显示」）：全选/反选是**选择集**操作，与楼层过滤/
    // 隐藏/隔离是两类动作。组的显示顺序取组内最小 order（21），因此排在
    // 「显示」组之后、紧接着"隐藏/隔离"的视线位置。候选集始终是
    // `store.getVisibleIds()`，隐藏的楼层/隔离外的构件不会被全选偷偷加进来。
    {
      id: 'bim.select-all',
      tab: BIM_RIBBON_TAB_ID,
      group: 'selection',
      groupLabel: selectionText('selection.ribbon.group'),
      title: selectionText('selection.ribbon.selectAll'),
      order: 21,
      size: 'small',
      icon: ICON_SELECT_ALL,
      hint: selectionText('selection.ribbon.selectAllHint'),
      enabled: hasVisible,
      disabledReason: disabledVisible,
      run: () => {
        const count = store.selectAllVisible()
        if (count === 0) {
          api?.notify?.(selectionText('selection.ribbon.noVisible'), 'warn')
          return
        }
        api?.notify?.(selectionText('selection.ribbon.selected', { count }), 'info')
      },
    },
    {
      id: 'bim.invert-selection',
      tab: BIM_RIBBON_TAB_ID,
      group: 'selection',
      groupLabel: selectionText('selection.ribbon.group'),
      title: selectionText('selection.ribbon.invert'),
      order: 22,
      size: 'small',
      icon: ICON_INVERT,
      hint: selectionText('selection.ribbon.invertHint'),
      enabled: hasVisible,
      disabledReason: disabledVisible,
      run: () => {
        if (!hasVisible()) {
          api?.notify?.(selectionText('selection.ribbon.noVisible'), 'warn')
          return
        }
        const count = store.invertVisibleSelection()
        api?.notify?.(selectionText('selection.ribbon.inverted', { count }), 'info')
      },
    },
    {
      id: 'bim.clear-selection',
      tab: BIM_RIBBON_TAB_ID,
      group: 'selection',
      groupLabel: selectionText('selection.ribbon.group'),
      title: selectionText('selection.ribbon.clear'),
      order: 23,
      size: 'small',
      icon: ICON_SELECT_NONE,
      hint: selectionText('selection.ribbon.clearHint'),
      enabled: hasSelection,
      disabledReason: disabledSelection,
      run: () => {
        store.clearSelection()
      },
    },
    {
      id: 'bim.hide-selected',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: '显示',
      title: '隐藏选中',
      order: 25,
      size: 'small',
      icon: ICON_HIDE,
      hint: '把当前选中构件从显示中隐藏；「显示全部」恢复',
      enabled: () => hasSelection() && !selectedHidden(),
      disabledReason: () => (hasSelection() ? '选中构件已隐藏；用「显示全部」恢复' : disabledSelection()),
      run: () => {
        store.hideSelected()
      },
    },
    {
      id: 'bim.show-all',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: '显示',
      title: '显示全部',
      order: 30,
      size: 'small',
      icon: ICON_ALL,
      hint: '清除隔离、楼层过滤与逐层/逐构件隐藏',
      enabled: isOpen,
      disabledReason: disabledOpen,
      run: () => {
        store.showAll()
      },
    },
    {
      id: 'bim.zoom-selection',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: '显示',
      title: '缩放到选择',
      order: 35,
      size: 'small',
      icon: ICON_ZOOM_SELECTION,
      hint: '把相机移到当前选中构件的包围盒',
      enabled: hasSelection,
      disabledReason: disabledSelection,
      run: () => {
        store.fitSelected()
      },
    },
    {
      id: 'bim.zoom-all',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: '显示',
      title: '缩放到全部',
      order: 40,
      size: 'small',
      icon: ICON_ZOOM,
      hint: '把相机移到当前可见几何的包围盒',
      enabled: isOpen,
      disabledReason: disabledOpen,
      run: () => {
        store.fitAll()
      },
    },
  ]
}

/**
 * 注册页签 + 命令，返回一个统一注销函数。
 *
 * 老宿主没有功能区时**显式提示**而不是静默：面板仍然可用（左栏/拖拽打开），
 * 但用户应该知道按钮去哪了。
 */
export function registerBimRibbon(api, store) {
  const registerTab =
    typeof api?.shell?.registerRibbonTab === 'function'
      ? api.shell.registerRibbonTab.bind(api.shell)
      : typeof api?.registerRibbonTab === 'function'
        ? api.registerRibbonTab.bind(api)
        : undefined
  const registerCommand =
    typeof api?.shell?.registerRibbonCommand === 'function'
      ? api.shell.registerRibbonCommand.bind(api.shell)
      : typeof api?.registerRibbonCommand === 'function'
        ? api.registerRibbonCommand.bind(api)
        : undefined
  if (typeof registerTab !== 'function' || typeof registerCommand !== 'function') {
    api?.notify?.(
      '当前宿主没有功能区 API（registerRibbonTab / registerRibbonCommand）：BIM 命令只能在左栏与拖拽入口使用。',
      'warn',
    )
    return () => {}
  }
  // 先隐藏宿主的文件命令，再挂页签/命令：避免首帧闪一下"新建"再消失。
  const disposers = [hideHostFileCommands(api), registerTab(BIM_RIBBON_TAB)]
  for (const command of createBimRibbonCommands({ store, api })) {
    disposers.push(registerCommand(command))
  }
  return () => {
    for (const dispose of disposers) dispose()
  }
}

/**
 * 页签按钮的 tooltip 文案（诊断/测试用）。
 *
 * 单独导出是为了让"楼层过滤当前是什么状态"可断言，而不必去读 DOM。
 */
export function ribbonStatusText(store) {
  const state = store.getState()
  if (state.sessionId === null) return '未打开 IFC'
  const view = store.getView()
  const soloName = state.soloStoreyId === null
    ? undefined
    : state.index?.storeys.find((item) => item.id === state.soloStoreyId)?.name
  return filterText({ ...view, soloStoreyName: soloName })
}
