/**
 * 功能区命令「截面分析…」（`struct.analysis.section-analysis`）。
 *
 * ## 挂在哪
 *
 * 用户裁决：命令挂**框架页**（与「框架截面…」同在「截面」组，紧跟在定义之后）。
 * 截面分析是"看这个截面能弯到什么程度"，与截面定义一起放最顺；分析页签留给
 * 整体求解，截面分析不进求解器。
 *
 * ## 启用条件
 *
 * - 宿主有对话框能力（`api.openDialogShell` / `api.openDialog`）；
 * - 当前文档至少有一个**框架截面**（没有截面时窗口无事可做）。
 *
 * 不要求数据源有写接口：分析完全在浏览器里跑（引擎由
 * `section-analysis-engine.js` 注入），不改文档、不进模型锁。
 *
 * ## 失败
 *
 * 打开窗口失败（引擎缺失之外的装配问题）时 `notify` 原文，**不静默**；
 * 引擎/参数问题在对话框内显示（可读原因），命令本身仍算执行成功。
 */

import { canOpenDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { SECTION_GROUP_ORDER } from './object-tab-order.js'
import {
  SECTION_ANALYSIS_COMMAND,
  openSectionAnalysisDialog,
} from './section-analysis-dialog.js'
import { frameSectionsOf } from './section-analysis.js'

/**
 * 造一条功能区命令。
 *
 * @param {{
 *   api: object,
 *   store?: object,
 *   dialogs?: { openSectionAnalysisDialog?: Function },
 * }} options
 * @returns {{ command: object, enabled: () => boolean, run: () => boolean }}
 */
export function createSectionAnalysisCommand({ api, store, dialogs } = {}) {
  const open = dialogs?.openSectionAnalysisDialog ?? openSectionAnalysisDialog
  const sectionsOf = () => frameSectionsOf(store?.state?.document)
  const canOpen = () => canOpenDialog(api)
  const enabled = () => canOpen() && sectionsOf().length > 0

  const command = {
    id: SECTION_ANALYSIS_COMMAND.id,
    title: () => t(SECTION_ANALYSIS_COMMAND.titleKey),
    hint: () => t(SECTION_ANALYSIS_COMMAND.hintKey),
    tab: 'frames',
    group: 'section',
    groupLabel: () => t('workbench.group.section'),
    // 与「框架截面…」（SECTION_GROUP_ORDER）同组，排在它后面一个槽位。
    order: SECTION_GROUP_ORDER + 1,
    icon: SECTION_ANALYSIS_COMMAND.icon,
    enabled,
    disabledReason: () =>
      canOpen() ? t('workbench.section-analysis.no-sections') : t('workbench.section-analysis.no-dialog'),
    run() {
      if (!enabled()) return false
      try {
        open(api, { store })
        return true
      } catch (error) {
        api?.notify?.(
          t('workbench.section-analysis.open-failed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
        return false
      }
    },
  }

  return { command, enabled, run: () => command.run() }
}
