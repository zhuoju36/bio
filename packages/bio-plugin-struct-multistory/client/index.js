/**
 * `@building-in-one/bio-plugin-struct-multistory` 的客户端模块（ADR-0085 §4）。
 *
 * 贡献全部走宿主 facade，不 import `bio-ui`、不 import 其它插件的客户端：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 页签 | `multistory`「多高层」，`order: 96`（场地 92 / 指标 93 / 日照 95 之后、构件设计 1000 之前） |
 * | 命令 | `multistory.assign-storeys`、`multistory.propose-storeys`、`multistory.storey-table`、`multistory.metrics-summary` |
 * | 分组 | `multistory-storeys`（楼层编组）、`multistory-metrics`（楼层指标） |
 * | 验收钩子 | `window.__bioStructMultistory` |
 *
 * 未安装多高层 Addon 时本模块不加载，默认 `struct` profile 不出现「多高层」页签、
 * 命令、服务端路由或 AI 工具。
 */

import { t } from './i18n.js'
import { openStoreyMetricsDialog } from './metrics-dialog.js'
import {
  openAssignStoreysDialog,
  openProposeStoreysDialog,
  openStoreyTableDialog,
} from './storeys-dialog.js'

/** 插件 id（与 profile 清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-struct-multistory'

/** Ribbon 页签 id / 排序。96 = ADR-0085 §4 的产品位次。 */
export const MULTISTORY_TAB_ID = 'multistory'

export const MULTISTORY_TAB = Object.freeze({
  id: MULTISTORY_TAB_ID,
  title: () => t('multistory.tab'),
  order: 96,
  empty: {
    title: () => t('multistory.tab.empty.title'),
    hint: () => t('multistory.tab.empty.hint'),
  },
})

/** 功能区分组（稳定 id）。 */
export const MULTISTORY_GROUPS = Object.freeze({
  storeys: Object.freeze({ id: 'multistory-storeys', label: () => t('multistory.group.storeys') }),
  metrics: Object.freeze({ id: 'multistory-metrics', label: () => t('multistory.group.metrics') }),
})

/** 命令 id（验收/测试按它取按钮）。 */
export const MULTISTORY_COMMAND_IDS = Object.freeze({
  assignStoreys: 'multistory.assign-storeys',
  proposeStoreys: 'multistory.propose-storeys',
  storeyTable: 'multistory.storey-table',
  metricsSummary: 'multistory.metrics-summary',
})

/** 调试/真机验收钩子的全局键（与 `__bioStructDrawings` 同一约定）。 */
const DEBUG_KEY = '__bioStructMultistory'

/**
 * Ribbon 命令图标（内联 SVG，随 currentColor 跟随按钮态）。
 *
 * 按 CTO 约束：Ribbon 按钮不得用文字 / 首字 / emoji 作图标回退；每条命令都必须
 * 带有效 `<svg viewBox=...>`（客户端测试断言 `icon` 以 `<svg` 开头）。
 */
const ICON_ASSIGN_STOREYS =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20h16M6 20V9l6-5 6 5v11"/><path d="M9 20v-5h6v5"/><path d="M16 11l2 2 3-4"/></svg>'

const ICON_PROPOSE_STOREYS =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 7h9M4 12h9M4 17h9"/><path d="M18 5v6M15 8h6"/><path d="M17 15l3 4-3 4"/></svg>'

const ICON_STOREY_TABLE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 9h18M3 14h18M9 4v16"/></svg>'

const ICON_STOREY_METRICS =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20V4M4 20h16"/><path d="M7 16v-4M11 16V8M15 16v-6M19 16v-2"/></svg>'

/** 承载命令，供测试拿命令 id 与执行入口。 */
export function createMultistoryCommands(api) {
  return [
    {
      id: MULTISTORY_COMMAND_IDS.assignStoreys,
      icon: ICON_ASSIGN_STOREYS,
      tab: MULTISTORY_TAB_ID,
      group: MULTISTORY_GROUPS.storeys.id,
      groupLabel: MULTISTORY_GROUPS.storeys.label,
      title: () => t('multistory.command.assign.title'),
      hint: t('multistory.command.assign.hint'),
      order: 10,
      size: 'small',
      run: () => openAssignStoreysDialog(api),
    },
    {
      id: MULTISTORY_COMMAND_IDS.proposeStoreys,
      icon: ICON_PROPOSE_STOREYS,
      tab: MULTISTORY_TAB_ID,
      group: MULTISTORY_GROUPS.storeys.id,
      groupLabel: MULTISTORY_GROUPS.storeys.label,
      title: () => t('multistory.command.propose.title'),
      hint: t('multistory.command.propose.hint'),
      order: 20,
      size: 'small',
      run: () => openProposeStoreysDialog(api),
    },
    {
      id: MULTISTORY_COMMAND_IDS.storeyTable,
      icon: ICON_STOREY_TABLE,
      tab: MULTISTORY_TAB_ID,
      group: MULTISTORY_GROUPS.storeys.id,
      groupLabel: MULTISTORY_GROUPS.storeys.label,
      title: () => t('multistory.command.table.title'),
      hint: t('multistory.command.table.hint'),
      order: 30,
      size: 'small',
      run: () => openStoreyTableDialog(api),
    },
    {
      id: MULTISTORY_COMMAND_IDS.metricsSummary,
      icon: ICON_STOREY_METRICS,
      tab: MULTISTORY_TAB_ID,
      group: MULTISTORY_GROUPS.metrics.id,
      groupLabel: MULTISTORY_GROUPS.metrics.label,
      title: () => t('multistory.command.metrics.title'),
      hint: t('multistory.command.metrics.hint'),
      order: 40,
      size: 'small',
      run: () => openStoreyMetricsDialog(api),
    },
  ]
}

/** 插件默认导出。`apply(api)` 返回卸载函数（撤销命令/页签/调试钩子）。 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object') {
      throw new Error('bio-plugin-struct-multistory: host facade must be an object')
    }
    const notify = (message, kind) => {
      if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
    }
    const disposers = []

    if (typeof api.registerRibbonTab === 'function') {
      const dispose = api.registerRibbonTab(MULTISTORY_TAB)
      if (typeof dispose === 'function') disposers.push(dispose)
    } else {
      notify(
        '宿主没有 api.registerRibbonTab（旧宿主）：「多高层」页签未注册；多高层对话框命令仍可能被直接调用。',
        'warn',
      )
    }

    if (typeof api.registerRibbonCommand === 'function') {
      for (const command of createMultistoryCommands(api)) {
        const dispose = api.registerRibbonCommand(command)
        if (typeof dispose === 'function') disposers.push(dispose)
      }
    } else {
      notify(
        '宿主没有 api.registerRibbonCommand（旧宿主）：多高层命令未注册。',
        'warn',
      )
    }

    const win = typeof window !== 'undefined' ? window : null
    const debugHandle =
      win === null
        ? null
        : {
            pluginId: PLUGIN_ID,
            tabId: MULTISTORY_TAB_ID,
            commandIds: MULTISTORY_COMMAND_IDS,
            openAssignStoreys: () => openAssignStoreysDialog(api),
            openProposeStoreys: () => openProposeStoreysDialog(api),
            openStoreyTable: () => openStoreyTableDialog(api),
            openMetrics: () => openStoreyMetricsDialog(api),
          }
    if (win !== null && debugHandle !== null) win[DEBUG_KEY] = debugHandle

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-struct-multistory] 卸载贡献失败', error)
        }
      }
      if (win !== null && win[DEBUG_KEY] === debugHandle) delete win[DEBUG_KEY]
    }
  },
}

export default plugin
