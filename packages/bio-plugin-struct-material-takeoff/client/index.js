/**
 * `@building-in-one/bio-plugin-struct-material-takeoff` 的客户端模块（ADR-0086 §5）。
 *
 * 不新增一级 Ribbon 页签：只在既有 `member-design`（「构件设计」）页签注册
 * `materials` 分组与一条命令 `struct.material.takeoff`（「材料统计…」/
 * “Material takeoff…”）。不放在 `result`（结果）页：材料统计不要求先求解，
 * 而结果页按既有规则在无结果 / 结果过期时禁用。
 *
 * 构件设计页现有分组 order：member-steel 10–16 / member-concrete 20–26 /
 * member-aluminum 30–36 / member-timber 40–46；`materials` 取 50 排在它们
 * 之后，且与既有命令不冲突（不占用 10–46）。
 *
 * 贡献全部走宿主 facade，不 import `bio-ui`、不 import 其它插件的客户端：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 命令 | `struct.material.takeoff`（tab `member-design` / group `materials`） |
 * | 对话框 | `takeoff-dialog.js` 非模态窗口（汇总/明细/过滤/未统计/导出/视口联动） |
 * | 验收钩子 | `window.__bioStructMaterialTakeoff` |
 *
 * 插件被禁用 / 卸载后命令与调试钩子随 `apply` 返回的卸载函数移除；服务端路由
 * 与 AI 工具也随插件的 `ctx.effect` 注销。
 */
import { t } from './i18n.js'
import { openMaterialTakeoffDialog } from './takeoff-dialog.js'

/** 插件 id（与 profile 清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-struct-material-takeoff'

/** 命令 id / 所在页签 / 分组（稳定 id，切语言不变）。 */
export const MATERIAL_TAKEOFF_COMMAND_ID = 'struct.material.takeoff'
export const MATERIAL_TAKEOFF_COMMAND_TAB = 'member-design'
export const MATERIAL_TAKEOFF_COMMAND_GROUP = 'materials'
/**
 * 排在构件设计页既有分组之后（member-steel 10–16 / member-concrete 20–26 /
 * member-aluminum 30–36 / member-timber 40–46），取 50 且不与既有 order 冲突。
 */
export const MATERIAL_TAKEOFF_COMMAND_ORDER = 50

/** 材料统计图标：叠层材料块 + 数量标尺（内联 SVG，跟随 currentColor）。 */
const ICON_MATERIAL_TAKEOFF =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3l8 4.5-8 4.5-8-4.5L12 3z"/><path d="M4 12l8 4.5 8-4.5"/>' +
  '<path d="M4 16.5l8 4.5 8-4.5"/><path d="M19 6v6M17 10h4"/></svg>'

const DEBUG_KEY = '__bioStructMaterialTakeoff'

/** 从宿主 facade / 全局桥里找可用的当前结构文档数据源（只读）。 */
export function resolveTakeoffDocumentSource(api) {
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

/**
 * 命令可用性：无项目文档时禁用并给出可操作原因（ADR-0086 §5）。
 * 每次 `enabled()` / `disabledReason()` 都现查数据源快照，不用注册时快照。
 */
export function materialTakeoffAvailability(api) {
  const source = resolveTakeoffDocumentSource(api)
  if (source === null) {
    return { enabled: false, reason: t('materialTakeoff.command.disabled.no-source') }
  }
  try {
    const document = source.document()
    if (document !== null && document !== undefined && typeof document === 'object') {
      return { enabled: true, reason: '' }
    }
  } catch {
    // 未打开文档 / 数据源尚未载入：与"没有文档"同一可操作原因。
  }
  return { enabled: false, reason: t('materialTakeoff.command.disabled.no-document') }
}

/** 承载命令，供测试拿命令描述符与执行入口。 */
export function createMaterialTakeoffCommand(api, open = () => openMaterialTakeoffDialog(api)) {
  return {
    id: MATERIAL_TAKEOFF_COMMAND_ID,
    tab: MATERIAL_TAKEOFF_COMMAND_TAB,
    group: MATERIAL_TAKEOFF_COMMAND_GROUP,
    groupLabel: () => t('materialTakeoff.group'),
    title: () => t('materialTakeoff.command.title'),
    hint: t('materialTakeoff.command.hint'),
    icon: ICON_MATERIAL_TAKEOFF,
    order: MATERIAL_TAKEOFF_COMMAND_ORDER,
    size: 'small',
    enabled: () => materialTakeoffAvailability(api).enabled,
    disabledReason: () => materialTakeoffAvailability(api).reason,
    run: () => open(),
  }
}

/** 插件默认导出。`apply(api)` 返回卸载函数（撤销命令 / 调试钩子）。 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object') {
      throw new Error('bio-plugin-struct-material-takeoff: host facade must be an object')
    }
    const notify = (message, kind) => {
      if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
    }
    const disposers = []
    let activeDialog = null
    const open = () => {
      const dialog = openMaterialTakeoffDialog(api)
      if (dialog !== null && dialog !== undefined) activeDialog = dialog
      return dialog
    }
    if (typeof api.registerRibbonCommand === 'function') {
      const dispose = api.registerRibbonCommand(createMaterialTakeoffCommand(api, open))
      if (typeof dispose === 'function') disposers.push(dispose)
    } else {
      notify(
        '宿主没有 api.registerRibbonCommand（旧宿主）：材料统计命令未注册；材料统计对话框仍可能被直接调用。',
        'warn',
      )
    }

    const win = typeof window !== 'undefined' ? window : null
    const debugHandle =
      win === null
        ? null
        : {
            pluginId: PLUGIN_ID,
            commandId: MATERIAL_TAKEOFF_COMMAND_ID,
            group: MATERIAL_TAKEOFF_COMMAND_GROUP,
            open,
          }
    if (win !== null && debugHandle !== null) win[DEBUG_KEY] = debugHandle

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-struct-material-takeoff] 卸载贡献失败', error)
        }
      }
      if (win !== null && win[DEBUG_KEY] === debugHandle) delete win[DEBUG_KEY]
      // 禁用 / 卸载插件时关闭仍打开的材料统计窗口，避免留下没有命令入口的悬浮窗口。
      if (activeDialog !== null) {
        try {
          activeDialog.destroy?.()
        } catch (error) {
          console.error('[bio-plugin-struct-material-takeoff] 关闭材料统计对话框失败', error)
        }
        activeDialog = null
      }
    }
  },
}

export default plugin
