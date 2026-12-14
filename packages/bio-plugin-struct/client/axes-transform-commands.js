/**
 * Ribbon「轴网」组的**三条变换按钮**（移动 / 旋转 / 镜像轴线）。
 *
 * 纯描述符、无 three / DOM 依赖：`index.js` 把它交给
 * `createRibbonCommandRegistrar`；Node 单测（`axes-transform-commands.test.js`）
 * 直接 import 本文件钉住 id / tab / group / order / enabled / run。
 *
 * 为什么不放进 `axes-edit-dialog.js`：那个文件负责「编辑轴网」对话框与
 * `AX` / `AXP` / `AXA` / `AXD` 按钮，本次变换命令是独立的一批；单独成文件
 * 让新按钮的契约（order 27–29、提交 `AXMOVE` / `AXROTATE` / `AXMIRROR`）不必
 * 改动既有描述符，也不会把对话框代码拖进测试。
 *
 * ## 按钮只提交命令
 *
 * `run` 不自己算几何：调 `submitCommand('AXMOVE')`，与用户在命令坞输入完全
 * 同一条 `provider.execute` 路径（选择集读取、批量 PATCH、一条 undo 都在
 * provider 里）。命令层缺席时按钮置灰并给出原因，不伪造命令。
 */

import { t } from './i18n.js'

/** 三条按钮的 order：紧接「删除轴网」(26) 之后。 */
export const AXES_TRANSFORM_RIBBON_ORDER = Object.freeze({
  move: 27,
  rotate: 28,
  mirror: 29,
})

const ICON_MOVE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/></svg>'

const ICON_ROTATE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 12a8 8 0 1 1-3.2-6.4"/><path d="M17 3v5h-5"/><circle cx="12" cy="12" r="1.4"/></svg>'

const ICON_MIRROR =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v18" stroke-dasharray="2 3"/>' +
  '<path d="M9 6l-6 6 6 6zM15 6l6 6-6 6z"/></svg>'

/**
 * 构造「轴网」组的三条变换命令描述符。
 *
 * @param {{
 *   store?: object|null,
 *   viewport?: object|null,
 *   submitCommand?: (text: string) => unknown,
 *   commandAvailable?: () => boolean,
 *   report?: (message: string, tone?: string) => void,
 * }} [options]
 * @returns {object[]}
 */
export function createAxesTransformRibbonCommands(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const store = source.store ?? null
  const viewport = source.viewport ?? null
  const submitCommand = typeof source.submitCommand === 'function' ? source.submitCommand : null
  const commandAvailable =
    typeof source.commandAvailable === 'function' ? source.commandAvailable : () => false
  const report = typeof source.report === 'function' ? source.report : () => {}

  const documentOpen = () => {
    try {
      return (
        store !== null &&
        typeof store === 'object' &&
        store.document !== null &&
        store.document !== undefined
      )
    } catch {
      return false
    }
  }
  const drawing = () => {
    try {
      const drawState =
        typeof viewport?.drawState === 'function' ? viewport.drawState() : null
      if (drawState !== null && typeof drawState === 'object' && drawState.mode !== null) {
        return true
      }
      const axisState =
        typeof viewport?.axisDrawState === 'function' ? viewport.axisDrawState() : null
      return (
        axisState !== null &&
        typeof axisState === 'object' &&
        axisState.active === true
      )
    } catch {
      return false
    }
  }
  const disabledReason = () => {
    if (!commandAvailable()) return t('struct.axes.disabled.noCommandService')
    if (!documentOpen()) return t('struct.axes.disabled.noDocument')
    return t('struct.axes.disabled.drawing')
  }

  const runCommand = (text) => {
    if (!commandAvailable() || submitCommand === null) {
      report(t('struct.axes.disabled.noCommandService'), 'error')
      return
    }
    let result = null
    try {
      result = submitCommand(text)
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
      return
    }
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      result.then(
        (outcome) => {
          if (outcome !== null && typeof outcome === 'object' && outcome.ok === false) {
            report(outcome.message ?? t('struct.axes.runFailed'), 'error')
          }
        },
        (error) => report(error instanceof Error ? error.message : String(error), 'error'),
      )
      return
    }
    if (result !== null && typeof result === 'object' && result.ok === false) {
      report(result.message ?? t('struct.axes.runFailed'), 'error')
    }
  }

  const enabled = () => commandAvailable() && documentOpen() && !drawing()

  return [
    {
      id: 'struct.axes.move',
      title: () => t('struct.axes.move'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_TRANSFORM_RIBBON_ORDER.move,
      size: 'small',
      icon: ICON_MOVE,
      hint: t('struct.axes.hint.move'),
      enabled,
      disabledReason,
      run: () => runCommand('AXMOVE'),
    },
    {
      id: 'struct.axes.rotate',
      title: () => t('struct.axes.rotate'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_TRANSFORM_RIBBON_ORDER.rotate,
      size: 'small',
      icon: ICON_ROTATE,
      hint: t('struct.axes.hint.rotate'),
      enabled,
      disabledReason,
      run: () => runCommand('AXROTATE'),
    },
    {
      id: 'struct.axes.mirror',
      title: () => t('struct.axes.mirror'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_TRANSFORM_RIBBON_ORDER.mirror,
      size: 'small',
      icon: ICON_MIRROR,
      hint: t('struct.axes.hint.mirror'),
      enabled,
      disabledReason,
      run: () => runCommand('AXMIRROR'),
    },
  ]
}
