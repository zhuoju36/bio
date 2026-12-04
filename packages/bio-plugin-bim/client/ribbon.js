/**
 * 「BIM 查看」功能区页签与命令。
 *
 * 六个命令，全部是**查看/显示**动作：打开、关闭、楼层过滤、隔离选中、
 * 显示全部、缩放到全部。刻意不注册建模/荷载/分析类命令——ADR-0058 §4
 * 定死了只读边界，给一个灰色占位按钮也会让用户以为以后能在这里建模。
 *
 * 按钮的可用性全部读 store 的当前状态：没有打开文件时，只有「打开」可用。
 */

import { filterText } from './logic.js'

export const BIM_RIBBON_TAB_ID = 'bim'

/** 页签描述（注册用的稳定对象）。 */
export const BIM_RIBBON_TAB = Object.freeze({
  id: BIM_RIBBON_TAB_ID,
  title: 'BIM 查看',
  order: 12,
  empty: {
    title: '暂无 BIM 命令',
    hint: '打开一个 IFC 文件后，这里会出现楼层过滤、隔离与缩放命令。',
  },
})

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
const ICON_ALL =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/>' +
  '<rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/></svg>'
const ICON_ZOOM =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><path d="M9 9h6v6H9z"/></svg>'

/**
 * 生成命令描述符。
 *
 * @param {object} options
 * @param {ReturnType<import('./bim-store.js').createBimStore>} options.store
 * @param {{ ui?: { prompt?: Function, confirm?: Function }, notify?: Function }} options.api
 */
export function createBimRibbonCommands({ store, api }) {
  const isOpen = () => store.getState().sessionId !== null
  const hasSelection = () => store.getState().selectedId !== null
  const disabledOpen = () => '请先打开 IFC 文件'

  return [
    {
      id: 'bim.open',
      tab: BIM_RIBBON_TAB_ID,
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
      tab: BIM_RIBBON_TAB_ID,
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
      disabledReason: () => '请先在模型树里选择一个构件',
      run: () => {
        store.isolateSelected()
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
      hint: '清除隔离、楼层过滤与逐层隐藏',
      enabled: isOpen,
      disabledReason: disabledOpen,
      run: () => {
        store.showAll()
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
  const disposers = [registerTab(BIM_RIBBON_TAB)]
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
