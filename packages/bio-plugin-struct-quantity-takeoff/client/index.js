/**
 * `@building-in-one/bio-plugin-struct-quantity-takeoff` 的客户端模块（ADR-0105）。
 *
 * 贡献：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 页签 | `quantity`「工程量」，`order: 1002`（排在「绘图」1001 之后） |
 * | 命令 | `struct.quantity.takeoff`「工程量统计…」 |
 * | 对话框 | `quantity-dialog.js` 非模态窗口（按组统计/明细/合计/未统计/导出/视口联动） |
 * | 验收钩子 | `window.__bioStructQuantityTakeoff` |
 *
 * 贡献全部走宿主 facade，不 import `bio-ui`、不 import 其它插件的客户端。
 * 插件卸载 / 禁用时关闭仍打开的窗口并注销页签、命令与调试钩子；服务端路由与
 * AI 工具由其 `ctx.effect` 同步注销。
 */
import { t } from './i18n.js'
import { QUANTITY_TAKEOFF_DIALOG_ID, openQuantityTakeoffDialog } from './quantity-dialog.js'

/** 插件 id（与配置清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-struct-quantity-takeoff'

/** Ribbon 页签 id / 排序。 */
export const QUANTITY_TAKEOFF_TAB_ID = 'quantity'
export const QUANTITY_TAKEOFF_TAB_ORDER = 1002

/** 命令 id / 分组（稳定 id，切语言不变）。 */
export const QUANTITY_TAKEOFF_COMMAND_ID = 'struct.quantity.takeoff'
export const QUANTITY_TAKEOFF_COMMAND_GROUP = 'quantity-takeoff'

/** 「工程量」页签描述。 */
export const QUANTITY_TAKEOFF_TAB = Object.freeze({
  id: QUANTITY_TAKEOFF_TAB_ID,
  title: () => t('quantityTakeoff.tab'),
  order: QUANTITY_TAKEOFF_TAB_ORDER,
  empty: {
    title: () => t('quantityTakeoff.tab.empty.title'),
    hint: () => t('quantityTakeoff.tab.empty.hint'),
  },
})

/** 工程量统计图标：截面轮廓 + 尺寸标尺（内联 SVG，跟随 currentColor）。 */
const ICON_QUANTITY_TAKEOFF =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="10" height="16" rx="1"/><rect x="7" y="8" width="4" height="8" rx="0.5"/>' +
  '<path d="M17 5v14M15 5h4M15 19h4M17 8h3M17 12h3M17 16h3"/></svg>'

const DEBUG_KEY = '__bioStructQuantityTakeoff'

/** 从宿主 facade / 全局桥里找可用的当前结构文档数据源（只读）。 */
export function resolveQuantityDocumentSource(api) {
  const globalObject = typeof globalThis === 'object' ? globalThis : {}
  const candidates = [
    api?.structWorkbench,
    api?.structAnalysis,
    globalObject.__BIO_STRUCT_WORKBENCH__,
  ]
  for (const candidate of candidates) {
    if (
      candidate !== null &&
      candidate !== undefined &&
      (typeof candidate === 'object' || typeof candidate === 'function') &&
      typeof candidate.document === 'function'
    ) {
      return candidate
    }
  }
  return null
}

/** 命令可用性：无项目文档时禁用并给出可操作原因。 */
export function quantityTakeoffAvailability(api) {
  const source = resolveQuantityDocumentSource(api)
  if (source === null) {
    return { enabled: false, reason: t('quantityTakeoff.command.disabled.no-source') }
  }
  try {
    const document = source.document()
    if (document !== null && document !== undefined && typeof document === 'object') {
      return { enabled: true, reason: '' }
    }
  } catch {
    // 未打开文档 / 数据源尚未载入：与“没有文档”同一可操作原因。
  }
  return { enabled: false, reason: t('quantityTakeoff.command.disabled.no-document') }
}

/** 承载命令，供测试拿命令描述符与执行入口。 */
export function createQuantityTakeoffCommand(api, open = () => openQuantityTakeoffDialog(api)) {
  return {
    id: QUANTITY_TAKEOFF_COMMAND_ID,
    tab: QUANTITY_TAKEOFF_TAB_ID,
    group: QUANTITY_TAKEOFF_COMMAND_GROUP,
    groupLabel: () => t('quantityTakeoff.group'),
    title: () => t('quantityTakeoff.command.title'),
    hint: t('quantityTakeoff.command.hint'),
    icon: ICON_QUANTITY_TAKEOFF,
    order: 10,
    size: 'small',
    enabled: () => quantityTakeoffAvailability(api).enabled,
    disabledReason: () => quantityTakeoffAvailability(api).reason,
    run: () => open(),
  }
}

/** 插件默认导出。`apply(api)` 返回卸载函数（撤销页签 / 命令 / 对话框 / 调试钩子）。 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object') {
      throw new Error('bio-plugin-struct-quantity-takeoff: host facade must be an object')
    }
    const notify = (message, kind) => {
      if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
    }
    const disposers = []
    let activeDialog = null
    const open = () => {
      if (activeDialog !== null && !activeDialog.isClosed?.()) {
        activeDialog.focus?.()
        return activeDialog
      }
      const dialog = openQuantityTakeoffDialog(api, {
        onClose: () => {
          if (activeDialog === dialog) activeDialog = null
        },
      })
      if (dialog !== null && dialog !== undefined) activeDialog = dialog
      return dialog
    }

    if (typeof api.registerRibbonTab === 'function') {
      const dispose = api.registerRibbonTab(QUANTITY_TAKEOFF_TAB)
      if (typeof dispose === 'function') disposers.push(dispose)
    } else {
      notify(
        '宿主没有 api.registerRibbonTab（旧宿主）：「工程量」页签未注册；工程量统计命令仍可能被直接调用。',
        'warn',
      )
    }
    if (typeof api.registerRibbonCommand === 'function') {
      const dispose = api.registerRibbonCommand(createQuantityTakeoffCommand(api, open))
      if (typeof dispose === 'function') disposers.push(dispose)
    } else {
      notify(
        '宿主没有 api.registerRibbonCommand（旧宿主）：工程量统计命令未注册。',
        'warn',
      )
    }

    const win = typeof window !== 'undefined' ? window : null
    const debugHandle =
      win === null
        ? null
        : {
            pluginId: PLUGIN_ID,
            tabId: QUANTITY_TAKEOFF_TAB_ID,
            commandId: QUANTITY_TAKEOFF_COMMAND_ID,
            dialogId: QUANTITY_TAKEOFF_DIALOG_ID,
            open,
          }
    if (win !== null && debugHandle !== null) win[DEBUG_KEY] = debugHandle

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-struct-quantity-takeoff] 卸载贡献失败', error)
        }
      }
      if (win !== null && win[DEBUG_KEY] === debugHandle) delete win[DEBUG_KEY]
      if (activeDialog !== null) {
        try {
          activeDialog.destroy?.()
        } catch (error) {
          console.error('[bio-plugin-struct-quantity-takeoff] 关闭工程量对话框失败', error)
        }
        activeDialog = null
      }
    }
  },
}

export default plugin
