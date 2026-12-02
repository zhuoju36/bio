/**
 * 「定义」页 / 对象页签的**库导入**入口
 * （`struct.define.material-library` / `struct.define.section-library`）。
 *
 * 两条命令都做同一件事：打开对应的定义对话框，并**直接落到「从库导入」**
 * （`openLibrary: true`），而不是让用户开窗后再自己找按钮。
 *
 * P349：材料库留在「定义」页（材料定义仍在那里）；截面库是**通用截面库**
 * 入口，但 `openSectionDialog` 的默认类别是框架截面（面截面库由面页签的
 * 面截面对话框承担），所以它跟着 `struct.define.frame-section` 迁到「框架」
 * 页签的「截面」组，排在框架截面按钮之后。窗口本身不按类别过滤库清单，
 * 通用入口语义不受影响。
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
import { guardModelEdit } from './model-lock.js'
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
        if (!guardModelEdit(store?.state ?? {}, 'dialog-save', notify)) return
        try {
          openMaterial(api, { source, openLibrary: true })
        } catch (error) {
          api?.notify?.(`材料库窗口打不开：${messageOf(error)}`, 'error')
        }
      },
    },
    {
      id: 'struct.define.section-library',
      title: () => t('workbench.library.section'),
      // P349：与 `struct.define.frame-section` 同页同组，排在它之后（26 → 27）。
      tab: 'frames',
      group: 'section',
      groupLabel: () => t('workbench.group.section'),
      order: 27,
      icon: LIBRARY_ICON,
      enabled: canEditSection,
      disabledReason: () => missingReason,
      run() {
        if (!guardModelEdit(store?.state ?? {}, 'dialog-save', notify)) return
        try {
          openSection(api, { source, openLibrary: true })
        } catch (error) {
          api?.notify?.(`截面库窗口打不开：${messageOf(error)}`, 'error')
        }
      },
    },
  ]
}
