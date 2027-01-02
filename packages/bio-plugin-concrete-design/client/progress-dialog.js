/**
 * 「运行验算」的**进度反馈对话框**（P333）。
 *
 * 后台接口 `POST /api/concrete/run` 是一次请求返回最终结果，没有阶段/构件
 * 进度事件。所以这里**不伪造百分比**：进度条是不确定态（来回滑动），
 * 同时显示已用时间；阶段文案如实写"等待服务端返回（接口未提供阶段事件）"。
 *
 * 有构件总数时显示"构件 N 根（进度未知）"——N 来自 `/api/concrete/query?view=filters`
 * 的轻量元数据或调用方缓存，不加载构件/结果表。
 *
 * 完成后 `success()` / `fail()` 先关窗再走平台 toast；任何异常都不会让
 * 功能区按钮卡在"验算中"。
 */

import { t } from './i18n.js'
import { el, focusOpenDialog, openDialog } from './ui.js'

/** 稳定 id：进度窗口同一时刻只应有一个（平台按 id 记忆位置、也是单实例键）。 */
const RUN_PROGRESS_ID = 'bio-concrete.run-progress'
/** 当前打开的进度控制器：同 id 重复创建时返回它，避免第二个定时器与孤儿窗口。 */
let activeProgress = null

/**
 * @param {object} api 宿主 facade
 * @param {{title?: string, memberCount?: number|null}} [options]
 * @returns {{
 *   setStage: (text: string) => void,
 *   setMemberCount: (count: number|null) => void,
 *   success: (message: string, tone?: 'info'|'warn'|'error') => void,
 *   fail: (message: string) => void,
 *   close: () => void,
 *   elapsedMs: () => number,
 * }}
 */
export function createRunProgressDialog(api, options = {}) {
  const existing = focusOpenDialog(RUN_PROGRESS_ID)
  if (existing !== undefined && activeProgress !== null) return activeProgress
  const started = Date.now()
  let closed = false
  let controller = null
  const title = el('div', { class: 'bio-concrete-progress-title', text: options.title ?? t('concrete.ui.running-design-check') })
  const stage = el('div', { class: 'bio-concrete-progress-stage', text: t('concrete.ui.stage-waiting-for-the-server-response-this-endpoint-provides-no-stage') })
  const memberLine = el('div', {
    class: 'bio-concrete-progress-stage',
    text:
      typeof options.memberCount === 'number' && Number.isFinite(options.memberCount)
        ? t('concrete.ui.count-members-progress-unknown', { count: options.memberCount })
        : t('concrete.ui.members-loading'),
  })
  const elapsed = el('div', { class: 'bio-concrete-progress-elapsed', text: t('concrete.ui.elapsed-0-0-s') })
  const bar = el('div', { class: 'bio-concrete-progress-bar' })
  const content = el('div', { class: 'bio-concrete-progress' }, [
    title,
    el('div', { class: 'bio-concrete-progress-track', role: 'progressbar', 'aria-label': t('concrete.ui.design-check-progress-indeterminate') }, [bar]),
    stage,
    memberLine,
    elapsed,
  ])
  const timer = setInterval(() => {
    if (closed) return
    elapsed.textContent = t('concrete.ui.elapsed-seconds-s', { seconds: ((Date.now() - started) / 1000).toFixed(1) })
  }, 200)
  if (typeof timer.unref === 'function') timer.unref()
  const clear = () => {
    if (closed) return false
    closed = true
    clearInterval(timer)
    return true
  }
  const dialog = openDialog(api, {
    id: RUN_PROGRESS_ID,
    title: t('concrete.ui.run-design-check'),
    content,
    size: 'standard',
    modal: true,
    onClose: () => {
      clear()
      if (activeProgress === controller) activeProgress = null
    },
  })
  const close = () => {
    clear()
    try {
      dialog.close()
    } catch {
      // 窗口可能已被 Esc/遮罩关掉；关闭要幂等。
    }
  }
  controller = {
    setStage(text) {
      if (!closed && typeof text === 'string' && text !== '') stage.textContent = t('concrete.ui.stage-stage', { stage: text })
    },
    setMemberCount(count) {
      if (closed) return
      memberLine.textContent =
        typeof count === 'number' && Number.isFinite(count) ? t('concrete.ui.count-members-progress-unknown', { count: count }) : t('concrete.ui.members-unknown')
    },
    elapsedMs: () => Date.now() - started,
    success(message, tone = 'info') {
      close()
      api?.notify?.(message, tone)
    },
    fail(message) {
      close()
      api?.notify?.(message, 'error')
    },
    close,
  }
  activeProgress = controller
  return controller
}
