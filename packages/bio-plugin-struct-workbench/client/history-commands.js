/**
 * 「编辑」组的撤销 / 重做命令（`struct.edit.undo` / `struct.edit.redo`）。
 *
 * ## 为什么主题是"调服务端"，不是本地历史
 *
 * 编辑历史是**服务端会话**权威的（快照式双栈，见 `examples/bio-demo-web/src/struct-undo.ts`）。
 * 客户端不保存历史：它只读 `/api/struct/state` 快照里的 `history.canUndo /
 * canRedo` 决定按钮 enabled，点下去发一次 `POST /api/struct/undo|redo`。
 * 这样刷新页面、切换面板、任何插件都不会各有一份会漂移的历史。
 *
 * ## 锁定期间：按钮**不禁用**，点下去给原因
 *
 * 与模型锁的其它入口同一原则（见 `model-lock.js`）：锁定不是"界面坏了"。
 * 撤销 / 重做按钮保持可用状态，`run` 走 {@link guardModelEdit} 给出可读文案
 * （含解锁路径），**一个请求都不发**。锁定态把按钮藏起来或灰掉，用户只会
 * 以为功能缺失。
 *
 * ## enabled 的两种"不能"
 *
 *  - 宿主没提供接口（旧桥接）：禁用 + tooltip 说明缺哪个端点；
 *  - 历史为空：禁用 + tooltip 说明"没有可撤销的操作"。
 *
 * 两者都不影响锁定态的解释——锁定态 enabled 仍按历史判定，点下去才解释锁。
 */

import { guardModelEdit } from './model-lock.js'
import { t } from './i18n.js'

/** 「编辑」组所在选项卡：与「模型」页的建模命令同页（顶层放最常用的编辑动作）。 */
export const HISTORY_TAB = 'define'

/** 两个稳定命令 id（功能区去重、测试与快捷键都按 id 认）。 */
export const HISTORY_COMMAND_IDS = Object.freeze({
  undo: 'struct.edit.undo',
  redo: 'struct.edit.redo',
})

/** 24×24 Inline SVG：与骨架占位同一套画法（`currentColor` 跟随按钮态）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12H9"/>'),
  redo: svg('<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h5"/>'),
}

/** 命令失败时交给提示条的 kind：栈空 / 锁定是"事实"，不是错误。 */
function notifyKindOf(code) {
  return code === 'model-locked' ||
    code === 'nothing-to-undo' ||
    code === 'nothing-to-redo'
    ? 'info'
    : 'error'
}

/**
 * 造两条历史命令。
 *
 * @param {{
 *   api: object,              // 宿主 facade（需要 notify；功能区可选）
 *   source: object,           // 数据源（撤销 / 重做时用 source.undo() / redo()）
 *   store: object,            // 工作台 store（读 state.history / state.locked）
 * }} options
 * @returns {{ commands: object[], run: (direction: string) => Promise<void> }}
 */
export function createHistoryCommands({ api, source, store }) {
  /** 同一时刻只允许一条历史命令在飞（双击不会发两次请求）。 */
  let running = false

  const notify = (message, kind) => {
    try {
      api?.notify?.(message, kind)
    } catch {
      // 提示通道失败不能把命令结果吞掉：栈已经变了，重画照常。
    }
  }

  const refreshRibbon = () => {
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch {
      // 宿主没有功能区（测试替身 / 嵌入式）：没有可刷新的。
    }
  }

  const canRun = (direction) => {
    const method = direction === 'undo' ? 'undo' : 'redo'
    if (source === null || typeof source !== 'object' || typeof source[method] !== 'function') {
      return false
    }
    const history = store?.state?.history
    return direction === 'undo' ? history?.canUndo === true : history?.canRedo === true
  }

  const disabledReasonOf = (direction) => {
    const method = direction === 'undo' ? 'undo' : 'redo'
    if (source === null || typeof source !== 'object' || typeof source[method] !== 'function') {
      return direction === 'undo'
        ? t('workbench.edit.no-undo-api')
        : t('workbench.edit.no-redo-api')
    }
    return direction === 'undo'
      ? t('workbench.edit.nothing-to-undo')
      : t('workbench.edit.nothing-to-redo')
  }

  /**
   * 执行一次撤销 / 重做。
   *
   * 顺序：锁定检查（不发请求）→ 调用数据源 → 成功时提示并重读快照。
   * 失败把服务端原文交给提示条，不在这里改写措辞。
   */
  async function run(direction) {
    if (running) return
    const action = direction === 'undo' ? 'undo' : 'redo'
    const verb = direction === 'undo' ? t('workbench.edit.undo') : t('workbench.edit.redo')
    // 锁定态：按钮仍可点，但这里一个请求都不发，直接给可操作原因。
    if (!guardModelEdit(store?.state, action, notify)) return

    const method = direction === 'undo' ? 'undo' : 'redo'
    if (source === null || typeof source !== 'object' || typeof source[method] !== 'function') {
      notify(disabledReasonOf(direction), 'info')
      return
    }

    running = true
    refreshRibbon()
    try {
      const result = await source[method]()
      if (result?.ok === true) {
        const label =
          typeof result.label === 'string' && result.label.trim() !== ''
            ? result.label.trim()
            : verb
        notify(
          direction === 'undo'
            ? t('workbench.edit.undone', { label })
            : t('workbench.edit.redone', { label }),
          'info',
        )
        // 桥接层已经 reload 过快照（并广播了 document-replaced）；这里再重读一遍
        // 是**幂等**的：SSE 可能还没到，按钮 enabled 必须立刻反映新栈状态。
        store?.refresh?.()
        return
      }
      const code = result?.error?.code
      const message =
        typeof result?.error?.message === 'string' && result.error.message !== ''
          ? result.error.message
          : t(direction === 'undo' ? 'workbench.edit.undo-rejected' : 'workbench.edit.redo-rejected')
      notify(message, notifyKindOf(code))
    } catch (error) {
      notify(
        t(direction === 'undo' ? 'workbench.edit.undo-failed' : 'workbench.edit.redo-failed', {
          message: error instanceof Error ? error.message : String(error),
        }),
        'error',
      )
    } finally {
      running = false
      refreshRibbon()
    }
  }

  const command = (direction) => {
    const isUndo = direction === 'undo'
    return {
      id: isUndo ? HISTORY_COMMAND_IDS.undo : HISTORY_COMMAND_IDS.redo,
      title: () => t(isUndo ? 'workbench.edit.undo' : 'workbench.edit.redo'),
      tab: HISTORY_TAB,
      group: 'edit',
      groupLabel: () => t('workbench.group.edit'),
      // 「编辑」组排在最前：撤销 / 重做是任何编辑之后第一个要找的动作。
      // P14 用户裁决：撤销 / 重做改小按钮，与「编辑」组其它命令同一密度。
      order: isUndo ? 5 : 6,
      size: 'small',
      icon: isUndo ? ICONS.undo : ICONS.redo,
      enabled: () => canRun(direction),
      disabledReason: () => disabledReasonOf(direction),
      run: () => {
        void run(direction)
      },
    }
  }

  return {
    commands: [command('undo'), command('redo')],
    run,
  }
}
