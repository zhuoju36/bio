/**
 * Ribbon「参照」组的命令描述符（导入 / 管理 / 显示开关）。
 *
 * 纯描述符：不注册、不执行；`index.js` 交给 `createRibbonCommandRegistrar`。
 * 不 import three / DOM，Node 单测可直接 import 本文件钉住 id / tab / group /
 * order / enabled / run。
 */

import { t } from './i18n.js'

/** 「参照」组按钮 order：紧接「轴网」组的变换按钮（27–29）之后。 */
export const REFERENCE_RIBBON_ORDER = Object.freeze({
  import: 31,
  manage: 32,
  toggle: 33,
})

const ICON_IMPORT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 5h9l2 2h5v12H4z"/><path d="M12 11v6M9 14h6"/></svg>'

const ICON_MANAGE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="1.6"/>' +
  '<circle cx="15" cy="12" r="1.6"/><circle cx="10" cy="18" r="1.6"/></svg>'

const ICON_TOGGLE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>'

/**
 * 构造「参照」组的三条命令描述符。
 *
 * @param {{
 *   store?: object | null,
 *   openImport?: () => unknown,
 *   openManage?: () => unknown,
 *   report?: (message: string, tone?: string) => void,
 * }} [options]
 * @returns {object[]}
 */
export function createReferenceRibbonCommands(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const store = source.store ?? null
  const openImport = typeof source.openImport === 'function' ? source.openImport : () => null
  const openManage = typeof source.openManage === 'function' ? source.openManage : () => null
  const report = typeof source.report === 'function' ? source.report : () => {}

  const workspaceAvailable = () => {
    try {
      return (
        store !== null &&
        typeof store === 'object' &&
        typeof store.workspaceId === 'string' &&
        store.workspaceId !== ''
      )
    } catch {
      return false
    }
  }
  const disabledReason = () =>
    workspaceAvailable() ? undefined : t('struct.references.disabled.noWorkspace')

  const toggleVisible = () => {
    if (!workspaceAvailable()) {
      report(t('struct.references.disabled.noWorkspace'), 'error')
      return
    }
    const next = store.showReferences === false
    try {
      if (typeof store.setShowReferences === 'function') store.setShowReferences(next)
      else {
        store.showReferences = next
        if (typeof store.emit === 'function') store.emit()
      }
      report(next ? t('struct.references.shown') : t('struct.references.hidden'), 'info')
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  return [
    {
      id: 'struct.references.import',
      title: () => t('struct.references.import'),
      tab: 'define',
      group: 'references',
      groupLabel: () => t('struct.group.references'),
      order: REFERENCE_RIBBON_ORDER.import,
      size: 'large',
      icon: ICON_IMPORT,
      hint: t('struct.references.hint.import'),
      enabled: workspaceAvailable,
      disabledReason,
      run: () => {
        openImport()
      },
    },
    {
      id: 'struct.references.manage',
      title: () => t('struct.references.manage'),
      tab: 'define',
      group: 'references',
      groupLabel: () => t('struct.group.references'),
      order: REFERENCE_RIBBON_ORDER.manage,
      size: 'large',
      icon: ICON_MANAGE,
      hint: t('struct.references.hint.manage'),
      enabled: workspaceAvailable,
      disabledReason,
      run: () => {
        openManage()
      },
    },
    {
      id: 'struct.references.toggle',
      title: () => t('struct.references.toggle'),
      tab: 'define',
      group: 'references',
      groupLabel: () => t('struct.group.references'),
      order: REFERENCE_RIBBON_ORDER.toggle,
      size: 'small',
      icon: ICON_TOGGLE,
      hint: t('struct.references.hint.toggle'),
      checked: () => store?.showReferences !== false,
      enabled: workspaceAvailable,
      disabledReason,
      run: toggleVisible,
    },
  ]
}
