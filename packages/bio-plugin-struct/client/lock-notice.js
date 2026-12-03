/**
 * 模型锁被拦时的**一次性**回执：顶部 toast，约 3 秒后自动收起。
 *
 * ## 为什么单独一个模块
 *
 * 之前视口把"模型已锁定…"同时写进 `.bio-vprompt` 提示条（`prompt.error`）。
 * 提示条是**命令态**的常驻组件：命令没结束它就不收，于是锁定后点一次删除，
 * 这条红字会一直挂在画布上方，直到下一条命令改写它。用户裁决（2026-12）：
 * 锁定拦截只是"刚才那一下没生效"的一次性回执，应该像其它信息回执一样在顶部
 * toast 里出现几秒就消失，不能长期驻留，也不能占住提示条。
 *
 * toast 的元素与淡出时序归 `bio-viewport` 的 `overlay.ts`；本模块不管 DOM，
 * 只做两件视口必须明确的事：
 *
 *  - **一次性**：到点主动 `hide()`，不让提示停留在画布上方；
 *  - **重复触发只重置计时**：连续按 Delete 不能叠加出多个 timer 或延长驻留，
 *    每次重新计满 `holdMs`；
 *  - **不误收别人的消息**：若 3 秒内有更新的 toast 顶替（`currentText` 变了），
 *    到点不能把新消息一起收掉。
 *
 * 时钟可注入（`timers`），Node 测试用假 timer 钉住 3 秒消失，不依赖真实等待。
 * 与 `lock-guard.js` / `delete-flow.js` 同一理由：决策点在纯逻辑里可断言。
 */

/** 锁定提示的驻留时长（ms）：用户要求的"约 3 秒"。 */
export const LOCK_NOTICE_MS = 3000

/** 默认时钟：浏览器/Node 都是全局 timer；测试注入替身。 */
const DEFAULT_TIMERS = {
  setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
  clearTimeout: (id) => globalThis.clearTimeout(id),
}

/**
 * 创建一个"锁定提示"发射器。
 *
 * @param {{
 *   show: (message: string, tone: 'warn') => unknown,
 *   hide: () => void,
 *   currentText?: () => string,
 *   timers?: {setTimeout: Function, clearTimeout: Function},
 *   holdMs?: number,
 * }} options
 *   `show` / `hide` 通常接视口的 toast；`currentText` 返回 toast 当前文本，
 *   用于判断到点时这条提示是否仍是最新一条（省略则无条件下调 `hide`）。
 * @returns {((message: string) => boolean) & {cancel: () => void}}
 */
export function createLockNotice({ show, hide, currentText, timers, holdMs = LOCK_NOTICE_MS } = {}) {
  if (typeof show !== 'function') {
    throw new Error('createLockNotice 需要 show 回调（toast 通道）')
  }
  if (typeof hide !== 'function') {
    throw new Error('createLockNotice 需要 hide 回调（到点收起）')
  }
  const clock = timers !== null && typeof timers === 'object' ? timers : DEFAULT_TIMERS
  const setTimer =
    typeof clock.setTimeout === 'function'
      ? clock.setTimeout.bind(clock)
      : DEFAULT_TIMERS.setTimeout
  const clearTimer =
    typeof clock.clearTimeout === 'function'
      ? clock.clearTimeout.bind(clock)
      : DEFAULT_TIMERS.clearTimeout

  let timer = null
  let latest = null

  const cancel = () => {
    if (timer === null) return
    clearTimer(timer)
    timer = null
    latest = null
  }

  /** 显示一次锁定提示；空串/非字符串忽略（不弹空提示）。 */
  const notice = (message) => {
    if (typeof message !== 'string' || message.trim() === '') return false
    // 连续触发：先撤上一轮计时，再从头计满；不叠加 timer，也不延长驻留。
    cancel()
    latest = message
    show(message, 'warn')
    timer = setTimer(() => {
      timer = null
      const stillMine = typeof currentText !== 'function' || currentText() === latest
      latest = null
      if (stillMine) hide()
    }, holdMs)
    return true
  }

  notice.cancel = cancel
  return notice
}
