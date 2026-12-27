/**
 * `@building-in-one/bio-plugin-struct-drawings` 的客户端模块。
 *
 * 贡献只有两件（全部走宿主 facade，不 import `bio-ui`、不 import 其它插件的
 * 客户端）：
 *
 * | 贡献 | 内容 |
 * |---|---|
 * | Ribbon 页签 | `drawings`「绘图」，`order: 94`（避开既有的 91/92/93/95 页签） |
 * | 命令 | `drawings.system-composition`「结构体系构成图…」、`drawings.three-view`「结构三视图…」 |
 *
 * 两个命令分别打开 `composition-dialog.js` 的体系构成 / 三视图对话框：每次
 * 打开只读当前结构项目（`GET /api/struct/document.json`），在浏览器里生成
 * A3 图纸并下载 SVG/DXF/PNG。不注册服务端能力、不开路由、不写项目文档。
 *
 * 本插件只装配到 struct profile；其它 profile 不加载它。宿主缺少功能区 API 时
 * 各给一次可读提示，不假装注册成功；对话框能力缺失时命令会提示无法打开。
 */

import {
  COMPOSITION_DIALOG_ID,
  THREE_VIEW_DIALOG_ID,
  openSystemCompositionDialog,
  openThreeViewDialog,
} from './composition-dialog.js'
import { t } from './i18n.js'

/** 插件 id（与 profile 清单一致）。 */
export const PLUGIN_ID = 'bio-plugin-struct-drawings'

/** Ribbon 页签 id / 排序。 */
export const DRAWINGS_TAB_ID = 'drawings'

/**
 * 「绘图」页签描述。
 *
 * 产品位次：现有官方页签占用了 91（体块）/92（场地）/93（指标）/95（日照），
 * 这里取 94，避免与任何已注册页签冲突；struct profile 只加载本插件，页签在
 * 结构工作台后面出现。
 */
export const DRAWINGS_TAB = Object.freeze({
  id: DRAWINGS_TAB_ID,
  title: () => t('drawings.tab'),
  order: 94,
  empty: {
    title: () => t('drawings.empty.title'),
    hint: () => t('drawings.empty.hint'),
  },
})

/** 功能区分组（稳定 id）。 */
export const DRAWINGS_GROUPS = Object.freeze({
  composition: Object.freeze({
    id: 'drawings-composition',
    label: () => t('drawings.group.composition'),
  }),
  threeView: Object.freeze({
    id: 'drawings-three-view',
    label: () => t('drawings.group.threeView'),
  }),
})

/** 命令 id（验收/测试按它取按钮）。 */
export const DRAWINGS_COMMAND_IDS = Object.freeze({
  systemComposition: 'drawings.system-composition',
  threeView: 'drawings.three-view',
})

/** 调试/真机验收钩子的全局键（与 `__bioSite` / `__bioArchMass` 同一约定）。 */
const DEBUG_KEY = '__bioStructDrawings'

/** 承载命令，供测试拿命令 id 与执行入口。 */
export function createDrawingsCommands(api) {
  return [
    {
      id: DRAWINGS_COMMAND_IDS.systemComposition,
      tab: DRAWINGS_TAB_ID,
      group: DRAWINGS_GROUPS.composition.id,
      groupLabel: DRAWINGS_GROUPS.composition.label,
      title: () => t('drawings.command.title'),
      hint: t('drawings.command.hint'),
      order: 10,
      size: 'small',
      run: () => openSystemCompositionDialog(api),
    },
    {
      id: DRAWINGS_COMMAND_IDS.threeView,
      tab: DRAWINGS_TAB_ID,
      group: DRAWINGS_GROUPS.threeView.id,
      groupLabel: DRAWINGS_GROUPS.threeView.label,
      title: () => t('drawings.command.threeView.title'),
      hint: t('drawings.command.threeView.hint'),
      order: 20,
      size: 'small',
      run: () => openThreeViewDialog(api),
    },
  ]
}

/** 插件默认导出。`apply(api)` 返回卸载函数（撤销命令/页签/调试钩子）。 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object') {
      throw new Error('bio-plugin-struct-drawings: host facade must be an object')
    }
    const notify = (message, kind) => {
      if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
    }
    const disposers = []

    if (typeof api.registerRibbonTab === 'function') {
      const dispose = api.registerRibbonTab(DRAWINGS_TAB)
      if (typeof dispose === 'function') disposers.push(dispose)
    } else {
      notify(
        '宿主没有 api.registerRibbonTab（旧宿主）：「绘图」页签未注册；结构制图命令仍可能被直接调用。',
        'warn',
      )
    }

    if (typeof api.registerRibbonCommand === 'function') {
      for (const command of createDrawingsCommands(api)) {
        const dispose = api.registerRibbonCommand(command)
        if (typeof dispose === 'function') disposers.push(dispose)
      }
    } else {
      notify(
        '宿主没有 api.registerRibbonCommand（旧宿主）：结构制图命令未注册。',
        'warn',
      )
    }

    const win = typeof window !== 'undefined' ? window : null
    const debugHandle = win === null
      ? null
      : {
          pluginId: PLUGIN_ID,
          tabId: DRAWINGS_TAB_ID,
          commandId: DRAWINGS_COMMAND_IDS.systemComposition,
          dialogId: COMPOSITION_DIALOG_ID,
          open: () => openSystemCompositionDialog(api),
          threeViewCommandId: DRAWINGS_COMMAND_IDS.threeView,
          threeViewDialogId: THREE_VIEW_DIALOG_ID,
          openThreeView: () => openThreeViewDialog(api),
        }
    if (win !== null && debugHandle !== null) win[DEBUG_KEY] = debugHandle

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-struct-drawings] 卸载贡献失败', error)
        }
      }
      if (win !== null && win[DEBUG_KEY] === debugHandle) delete win[DEBUG_KEY]
    }
  },
}

export default plugin
