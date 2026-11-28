/**
 * 模型树行内删除动作：**支座**与**孤立节点**。
 *
 * 为什么不是面板直接 POST：支座与孤立节点的 HTTP 写入口在 `bio-plugin-struct`
 * 的视口插件里（`postDraw` + 文档级撤销点都在那边），工作台只派发意图。
 * 这与 `link-model.js` 的「删除连接」完全同构：窗口事件 + `detail.handled`
 * 回答"有没有视口接住"——没装视口时如实提示，不假装删掉了。
 *
 * 二次确认沿用与连接删除同一约定：宿主有 `api.confirm` 就用它，否则退回
 * `globalThis.confirm`；两者都没有时按允许处理（测试替身/嵌入式宿主）。
 */

import { t } from './i18n.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { requireConfirm } from './dialog-confirm.js'

/** 工作台 → 视口：删除一个支座。`detail = { id, handled }`。 */
export const SUPPORT_DELETE_EVENT = 'bio:struct-support-delete'

/** 工作台 → 视口：删除一个孤立节点（按 `isolatedNodes` 下标）。`detail = { index, handled }`。 */
export const ISOLATED_NODE_DELETE_EVENT = 'bio:struct-isolated-node-delete'

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function defaultWindow() {
  return typeof globalThis === 'object' ? globalThis.window : undefined
}

/** 宿主注入的 confirm 优先；没有就退回浏览器原生（与 link-model 同一约定）。 */
function resolveConfirm(view) {
  if (typeof view?.api?.confirm === 'function') return view.api.confirm
  if (typeof globalThis.confirm === 'function') return (message) => globalThis.confirm(message)
  return undefined
}

async function confirmOrAllow(view, message, options) {
  // P155：统一走宿主消息对话框；拿不到确认能力时**不删**并报错。
  return requireConfirm(view?.api, resolveConfirm(view), message, options)
}

/** 模型锁：树里的删除按钮可点，点下去说明原因；锁定期间不发任何写请求。 */
function refuseWhenLocked(view, action) {
  if (canEditModel(view, action)) return false
  const message = blockedNotice(action)
  try {
    view?.api?.notify?.(message, 'info')
  } catch {
    // 通知条不可用：返回值已经告诉调用方"没删"。
  }
  return true
}

function dispatch(targetWindow, eventName, detail) {
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.dispatchEvent !== 'function' ||
    typeof CustomEvent !== 'function'
  ) {
    return false
  }
  targetWindow.dispatchEvent(new CustomEvent(eventName, { detail }))
  return detail.handled === true
}

/**
 * 请求删除一个支座（模型树支座行的「删除」）。
 *
 * @returns {boolean} 是否被视口接住并执行
 */
export async function requestSupportDelete(view, support, targetWindow = defaultWindow()) {
  if (refuseWhenLocked(view, 'tree-delete')) return false
  const id = finiteNumber(support?.id)
  if (id === undefined || id <= 0 || !Number.isInteger(id)) return false
  if (
    !(await confirmOrAllow(view, t('workbench.support.delete-confirm', { id: String(id) }), {
      title: '删除支座',
      detail: '可以用撤销恢复。',
      confirmLabel: '删除',
      tone: 'danger',
    }))
  ) {
    return false
  }
  const detail = { id, handled: false }
  if (dispatch(targetWindow, SUPPORT_DELETE_EVENT, detail)) return true
  view?.api?.notify?.(t('workbench.support.delete-unavailable'), 'error')
  return false
}

/**
 * 请求删除一个孤立节点（模型树节点组里的「删除」）。
 *
 * 下标 0 合法：这里不能沿用"正整数 id"的校验。
 *
 * @param {{index?: unknown}} item 树行条目的 `index`（`isolatedNodes` 下标）
 * @returns {boolean} 是否被视口接住并执行
 */
export async function requestIsolatedNodeDelete(view, item, targetWindow = defaultWindow()) {
  if (refuseWhenLocked(view, 'tree-delete')) return false
  const index = finiteNumber(item?.index)
  if (index === undefined || index < 0 || !Number.isInteger(index)) return false
  if (
    !(await confirmOrAllow(
      view,
      t('workbench.isolated.delete-confirm', { index: String(index + 1) }),
      { title: '删除孤立节点', detail: '可以用撤销恢复。', confirmLabel: '删除', tone: 'danger' },
    ))
  ) {
    return false
  }
  const detail = { index, handled: false }
  if (dispatch(targetWindow, ISOLATED_NODE_DELETE_EVENT, detail)) return true
  view?.api?.notify?.(t('workbench.isolated.delete-unavailable'), 'error')
  return false
}
