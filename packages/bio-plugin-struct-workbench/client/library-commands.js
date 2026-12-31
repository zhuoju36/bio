/**
 * 「定义」页的材料**库导入**入口（`struct.define.material-library`）。
 *
 * 命令做一件事：打开材料定义对话框，并**直接落到「从库导入」**
 * （`openLibrary: true`），而不是让用户开窗后再自己找按钮。
 *
 * 截面库入口已移除（2026-12-05 用户裁决）：框架截面对话框里本来就有
 * 「从库导入…」，ribbon 上再放一个「截面库」是重复入口。材料库保留——
 * 材料定义对话框的库入口是同一套路径，但 ribbon 上它是唯一入口。
 *
 * 为什么不是独立的"库浏览器"：当前宿主只有 `GET /api/struct/libraries` +
 * `POST /api/struct/definitions/import` 两个接口，导入后必须复用定义对话框的
 * 保存/校验/列表刷新路径（名称重名、参数、`origin.library` 都写在那里）。
 * 另起一个窗口等于把导入规则复制一份，迟早与对话框分叉。
 *
 * `enabled()` 与「材料… / 截面…」同一口径：数据源没有定义编辑能力时禁用并
 * 给出可操作原因，不放行一个"一定会失败"的窗口。
 */

import { openMaterialDialog, openSectionDialog } from './definitions-dialog.js'
import { guardDialogEntry } from './lock-rules.js'
import { t } from './i18n.js'

/** 24×24 Inline SVG（与骨架的 `library` 图标同形）。 */
const LIBRARY_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M5 4h4v16H5zM11 4h4v16h-4zM17 5l3 14"/></svg>'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 造两条库导入命令。
 *
 * @param {{
 *   api: object,
 *   source: object,
 *   store?: object,
 *   dialogs?: { openMaterialDialog?: Function, openSectionDialog?: Function },
 * }} options
 * @returns {object[]} `bio-ui` 的 `RibbonCommand` 数组
 */
export function createLibraryCommands({ api, source, dialogs, store } = {}) {
  const openMaterial = dialogs?.openMaterialDialog ?? openMaterialDialog
  const openSection = dialogs?.openSectionDialog ?? openSectionDialog
  const notify = (message, kind = 'info') => {
    try {
      api?.notify?.(message, kind)
    } catch {
      // 通知条不可用：guard 的返回值仍然阻止打开编辑窗口。
    }
  }

  const canEditMaterial = () =>
    source !== undefined &&
    source !== null &&
    typeof source.definitions === 'function' &&
    typeof source.saveMaterial === 'function'
  const canEditSection = () =>
    source !== undefined &&
    source !== null &&
    typeof source.definitions === 'function' &&
    typeof source.saveSection === 'function'
  const missingReason =
    '当前宿主没有提供定义编辑接口（缺 /api/struct/definitions），请在宿主桥接定义命令。'

  return [
    {
      id: 'struct.define.material-library',
      title: () => t('workbench.library.material'),
      tab: 'define',
      group: 'material',
      groupLabel: () => t('workbench.group.material'),
      order: 11,
      icon: LIBRARY_ICON,
      enabled: canEditMaterial,
      disabledReason: () => missingReason,
      run() {
        if (!guardDialogEntry(store?.state ?? {}, 'dialog-save', notify)) return
        try {
          openMaterial(api, { source, store, openLibrary: true })
        } catch (error) {
          api?.notify?.(`材料库窗口打不开：${messageOf(error)}`, 'error')
        }
      },
    },
  ]
}
