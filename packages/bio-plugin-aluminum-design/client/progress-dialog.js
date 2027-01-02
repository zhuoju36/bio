/**
 * 「运行验算」的**进度反馈对话框**（P333）。
 *
 * 后台接口 `POST /api/aluminum/run` 是一次请求返回最终结果，没有阶段/构件
 * 进度事件。所以这里**不伪造百分比**：进度条是不确定态（来回滑动），
 * 同时显示已用时间；阶段文案如实写"等待服务端返回（接口未提供阶段事件）"。
 *
 * 有构件总数时显示"构件 N 根（进度未知）"——N 来自 `/api/aluminum/query?view=filters`
 * 的轻量元数据或调用方缓存，不加载构件/结果表。
 *
 * 完成后 `success()` / `fail()` 先关窗再走平台 toast；任何异常都不会让
 * 功能区按钮卡在"验算中"。
 */

import { t } from './i18n.js'
import { el, openDialog } from './ui.js'

/**
 * @param {object} api 宿主 facade
 * @param {{title?: string, memberCount?: number|null}} [options]
 * @returns {{
 *   setStage: (text: string) => void,
 *   setMemberCount: (count: number|null) => void,
 *   success: (message: string) => void,
 *   fail: (message: string) => void,
 *   close: () => void,
 *   elapsedMs: () => number,
 * }}
 */
export function createRunProgressDialog(api, options = {}) {
  const started = Date.now()
  let closed = false
  const title = el('div', { class: 'bio-aluminum-progress-title', text: options.title ?? t('aluminum.ui.running-design-check') })
  const stage = el('div', { class: 'bio-aluminum-progress-stage', text: t('aluminum.ui.stage-waiting-for-the-server-response-this-endpoint-provides-no-stage') })
  const memberLine = el('div', {
    class: 'bio-aluminum-progress-stage',
    text:
      typeof options.memberCount === 'number' && Number.isFinite(options.memberCount)
        ? t('aluminum.ui.count-members-progress-unknown', { count: options.memberCount })
        : t('aluminum.ui.members-loading'),
  })
  const elapsed = el('div', { class: 'bio-aluminum-progress-elapsed', text: t('aluminum.ui.elapsed-0-0-s') })
  const bar = el('div', { class: 'bio-aluminum-progress-bar' })
  const content = el('div', { class: 'bio-aluminum-progress' }, [
    title,
    el('div', { class: 'bio-aluminum-progress-track', role: 'progressbar', 'aria-label': t('aluminum.ui.design-check-progress-indeterminate') }, [bar]),
    stage,
    memberLine,
    elapsed,
  ])
  const timer = setInterval(() => {
    if (closed) return
    elapsed.textContent = t('aluminum.ui.elapsed-seconds-s', { seconds: ((Date.now() - started) / 1000).toFixed(1) })
  }, 200)
  if (typeof timer.unref === 'function') timer.unref()
  const clear = () => {
    if (closed) return false
    closed = true
    clearInterval(timer)
    return true
  }
  const dialog = openDialog(api, {
    id: `bio-aluminum.run-progress.${started}`,
    title: t('aluminum.ui.run-design-check'),
    content,
    size: 'standard',
    modal: true,
    onClose: clear,
  })
  const close = () => {
    clear()
    try {
      dialog.close()
    } catch {
      // 窗口可能已被 Esc/遮罩关掉；关闭要幂等。
    }
  }
  return {
    setStage(text) {
      if (!closed && typeof text === 'string' && text !== '') stage.textContent = t('aluminum.ui.stage-stage', { stage: text })
    },
    setMemberCount(count) {
      if (closed) return
      memberLine.textContent =
        typeof count === 'number' && Number.isFinite(count) ? t('aluminum.ui.count-members-progress-unknown', { count: count }) : t('aluminum.ui.members-unknown')
    },
    elapsedMs: () => Date.now() - started,
    success(message) {
      close()
      api?.notify?.(message, 'info')
    },
    fail(message) {
      close()
      api?.notify?.(message, 'error')
    },
    close,
  }
}
