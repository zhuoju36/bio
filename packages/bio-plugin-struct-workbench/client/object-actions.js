/**
 * 模型树行内删除动作：**孤立节点**。
 *
 * 为什么不是面板直接 POST：孤立节点的 HTTP 写入口在 `bio-plugin-struct`
 * 的视口插件里（`postDraw` + 文档级撤销点都在那边），工作台只派发意图。
 * 这与 `link-model.js` 的「删除连接」完全同构：窗口事件 + `detail.handled`
 * 回答"有没有视口接住"——没装视口时如实提示，不假装删掉了。
 *
 * **支座没有删除动作**（ADR-0057）：支座是结点属性，删结点即删支座；
 * 清掉某个结点的支座走结点支座对话框，不再有"支座实体"可删。
 *
 * 二次确认沿用与连接删除同一约定：走宿主的统一消息对话框
 * （`api.ui.confirm`，P155）；拿不到确认能力时**拒绝删除并报错**。
 */

import { t } from './i18n.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { requireConfirm, resolveConfirm as resolveConfirmFrom } from './dialog-confirm.js'

/** 工作台 → 视口：删除一个孤立节点（按 joint id）。`detail = { joint, handled }`。 */
export const ISOLATED_JOINT_DELETE_EVENT = 'bio:struct-isolated-joint-delete'

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function defaultWindow() {
  return typeof globalThis === 'object' ? globalThis.window : undefined
}

/**
 * 宿主注入的 confirm（P155：`api.ui.confirm` 统一消息对话框；旧的同步
 * `api.confirm` 仍兼容）。**不再退回浏览器原生 confirm。**
 */
function resolveConfirm(view) {
  return resolveConfirmFrom(view?.api)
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
 * 请求删除一个孤立节点（模型树节点组里的「删除」）。
 *
 * v7 的孤立节点是有持久身份的 joint：直接按 **joint id** 删除
 * （`DELETE /api/struct/joints/:id`），不再换算下标。
 *
 * @param {{id?: unknown, joint?: unknown}} item 树行条目（`id` = joint id）
 * @returns {boolean} 是否被视口接住并执行
 */
export async function requestIsolatedJointDelete(view, item, targetWindow = defaultWindow()) {
  if (refuseWhenLocked(view, 'tree-delete')) return false
  const joint = finiteNumber(item?.joint ?? item?.id)
  if (joint === undefined || joint <= 0 || !Number.isInteger(joint)) return false
  if (
    !(await confirmOrAllow(
      view,
      t('workbench.isolated.delete-confirm', { id: String(joint) }),
      { title: t('workbench.confirm.delete-isolated-title'), detail: t('workbench.confirm.undo-detail'), confirmLabel: t('workbench.confirm.delete-label'), tone: 'danger' },
    ))
  ) {
    return false
  }
  const detail = { joint, handled: false }
  if (dispatch(targetWindow, ISOLATED_JOINT_DELETE_EVENT, detail)) return true
  view?.api?.notify?.(t('workbench.isolated.delete-unavailable'), 'error')
  return false
}
