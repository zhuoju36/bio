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

import { el, openDialog } from './ui.js'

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
  const started = Date.now()
  let closed = false
  const title = el('div', { class: 'bio-concrete-progress-title', text: options.title ?? '正在验算…' })
  const stage = el('div', { class: 'bio-concrete-progress-stage', text: '阶段：等待服务端返回（该接口不提供阶段事件）' })
  const memberLine = el('div', {
    class: 'bio-concrete-progress-stage',
    text:
      typeof options.memberCount === 'number' && Number.isFinite(options.memberCount)
        ? `构件 ${options.memberCount} 根（进度未知）`
        : '构件数：读取中…',
  })
  const elapsed = el('div', { class: 'bio-concrete-progress-elapsed', text: '已用时间 0.0 s' })
  const bar = el('div', { class: 'bio-concrete-progress-bar' })
  const content = el('div', { class: 'bio-concrete-progress' }, [
    title,
    el('div', { class: 'bio-concrete-progress-track', role: 'progressbar', 'aria-label': '验算进度（不确定）' }, [bar]),
    stage,
    memberLine,
    elapsed,
  ])
  const timer = setInterval(() => {
    if (closed) return
    elapsed.textContent = `已用时间 ${((Date.now() - started) / 1000).toFixed(1)} s`
  }, 200)
  if (typeof timer.unref === 'function') timer.unref()
  const clear = () => {
    if (closed) return false
    closed = true
    clearInterval(timer)
    return true
  }
  const dialog = openDialog(api, {
    id: `bio-concrete.run-progress.${started}`,
    title: '运行验算',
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
      if (!closed && typeof text === 'string' && text !== '') stage.textContent = `阶段：${text}`
    },
    setMemberCount(count) {
      if (closed) return
      memberLine.textContent =
        typeof count === 'number' && Number.isFinite(count) ? `构件 ${count} 根（进度未知）` : '构件数：未知'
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
}
