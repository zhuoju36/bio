/**
 * 模型锁的**纯判定与订阅**（不依赖任何具体面板或对话框）。
 *
 * 锁语义只有一条：锁定 / 求解期间**不能改文档**，但**可以读**。因此对话框
 * 入口允许打开查看，真正要拦的是写请求与写动作的提交按钮。这里集中放：
 *
 *  - 单一判定 `canEditModel`（与写入口兜底闸门、命令层共用）；
 *  - 对话框层的 `dialogLocked` / `dialogLockReason`；
 *  - 打开对话框时的 `guardDialogEntry`（只拦求解中，锁定不拦）；
 *  - `watchModelLock`，让已经打开的对话框跟随锁定 / 求解状态更新按钮。
 *
 * 为什么单独一层：`model-lock.js` 还要导入解锁确认框，而解锁确认框又会
 * 导入对话框控件。若对话框直接反向依赖它，会形成模块环。这里只依赖 i18n。
 */

import { t } from './i18n.js'

/** 锁状态变化事件（工作台 → 视口 / 已打开的对话框）。`detail = { locked }`。 */
export const LOCK_CHANGED_EVENT = 'bio:struct-lock-changed'

/**
 * 工作台侧**改文档**的动作枚举。
 *
 * 稳定字符串（不翻译、不随界面语言变化），只用于"给用户哪句解释"与测试矩阵。
 * 新增写入口必须在这里加一项，否则 {@link canEditModel} 对未知动作**一律拒绝**
 * （fail-closed：拼错动作名不会悄悄放行）。
 */
export const MODEL_EDIT_ACTIONS = Object.freeze([
  'property-apply',
  'table-edit',
  'dialog-save',
  'tree-delete',
  'undo',
  'redo',
  'generate',
])

const ACTION_LABEL_KEYS = Object.freeze({
  'property-apply': 'workbench.lock.action.property-apply',
  'table-edit': 'workbench.lock.action.table-edit',
  'dialog-save': 'workbench.lock.action.dialog-save',
  'tree-delete': 'workbench.lock.action.tree-delete',
  undo: 'workbench.lock.action.undo',
  redo: 'workbench.lock.action.redo',
  generate: 'workbench.lock.action.generate',
})

/** 动作是否属于"改文档"（未知动作返回 false）。 */
export function isModelEditAction(action) {
  return typeof action === 'string' && MODEL_EDIT_ACTIONS.includes(action)
}

/**
 * 当前是否能执行某个改文档动作。
 *
 * `context` 只读 `locked` 与求解状态（工作台 store 快照或 store 本身都行）。
 * 缺字段 / 非布尔 / `null` 一律按**未锁定、未求解**——锁定是显式会话态，
 * 求解由 `analysisStatus.phase === 'solving'` 表达；读不到就按旧行为放行。
 * **未知动作**一律 false：入口拼错时宁可拦住并报出来，也不要静默放行一个
 * 没有文案的写操作。
 *
 * @param {{locked?: unknown, solving?: unknown, analysisStatus?: {phase?: unknown}}|null|undefined} context
 * @param {string} action
 * @returns {boolean}
 */
export function canEditModel(context, action) {
  if (!isModelEditAction(action)) return false
  if (context?.solving === true || context?.analysisStatus?.phase === 'solving') return false
  return context?.locked !== true
}

/** 当前是否在求解。 */
export function isModelSolving(context) {
  const state = context?.state ?? context
  return state?.solving === true || state?.analysisStatus?.phase === 'solving'
}

/** 求解中拦写的可操作文案（与关闭被拦同一口径：等它结束，不承诺取消）。 */
export function blockedSolvingNotice(action) {
  const key = isModelEditAction(action)
    ? ACTION_LABEL_KEYS[action]
    : 'workbench.lock.action.edit'
  return t('workbench.lock.blocked-solving', { action: t(key) })
}

/**
 * 被拦住时的**可操作**文案：说清为什么、去哪里解锁。
 *
 * @param {string} action {@link MODEL_EDIT_ACTIONS} 之一
 * @returns {string}
 */
export function blockedNotice(action) {
  const key = isModelEditAction(action)
    ? ACTION_LABEL_KEYS[action]
    : 'workbench.lock.action.edit'
  return t('workbench.lock.blocked', { action: t(key) })
}

/**
 * 命令入口的统一判定：锁定或求解中则提示并返回 false。
 *
 * 按钮**不**被禁用——`run` 照常执行到这里，由本函数给出可读原因。
 *
 * @param {{locked?: unknown}|null|undefined} context
 * @param {string} action
 * @param {(message: string, kind?: string) => void} [notify] 宿主通知条
 * @returns {boolean} true = 可以继续
 */
export function guardModelEdit(context, action, notify) {
  if (canEditModel(context, action)) return true
  const solving = context?.solving === true || context?.analysisStatus?.phase === 'solving'
  const message = solving ? blockedSolvingNotice(action) : blockedNotice(action)
  try {
    if (typeof notify === 'function') notify(message, 'info')
  } catch {
    // 提示通道本身失败不能让命令吞掉；返回值仍然告诉调用方"被拦住"。
  }
  return false
}

/**
 * 对话框入口的放行条件：**锁定不拦**（允许打开查看属性设置），只拦求解中。
 *
 * 求解期间文档冻结，界面不应再打开会立即改文档的窗口；等待求解结束即可。
 * 真正写入仍由对话框提交按钮、服务面兜底闸门与服务端三层共同保证。
 *
 * @param {{locked?: unknown, solving?: unknown, analysisStatus?: {phase?: unknown}}|null|undefined} context
 * @param {string} action
 * @param {(message: string, kind?: string) => void} [notify]
 * @returns {boolean}
 */
export function guardDialogEntry(context, action, notify) {
  const state = context?.state ?? context
  if (!isModelSolving(state)) return true
  try {
    if (typeof notify === 'function') notify(blockedSolvingNotice(action), 'info')
  } catch {
    // 与 guardModelEdit 同一约定：提示失败不改变"继续 / 拦住"的结论。
  }
  return false
}

/**
 * 对话框当前的提交 / 新建 / 删除动作是否应禁用。
 *
 * 锁定与求解中都禁用：锁定是用户显式会话锁，求解中是文档冻结窗口。判定
 * 与写入口共用 `canEditModel`，避免"按钮可点但请求必拒"的口径分叉。
 */
export function dialogLocked(context) {
  return !canEditModel(context?.state ?? context, 'dialog-save')
}

/** 对话框禁用提交按钮时的可操作原因（锁定给解锁路径，求解中给等待提示）。 */
export function dialogLockReason(context, action = 'dialog-save') {
  if (!dialogLocked(context)) return ''
  return isModelSolving(context) ? blockedSolvingNotice(action) : blockedNotice(action)
}

/**
 * 订阅"对话框是否只能查看"的变化。支持工作台 store（`subscribe`）和窗口的
 * 锁变化事件两条通道；返回解除函数。首次打开时由调用方自己读 `dialogLocked`。
 *
 * 只在判定值真的变化时才通知，避免 store 的其它状态（求解进度、选择）触发
 * 每个对话框重复重绘。
 *
 * @param {object|null|undefined} context store / 面板视图
 * @param {(locked: boolean) => void} listener
 * @returns {() => void}
 */
export function watchModelLock(context, listener) {
  let last = dialogLocked(context)
  const check = () => {
    const next = dialogLocked(context)
    if (next === last) return
    last = next
    listener(next)
  }
  if (typeof context?.subscribe === 'function') {
    const unsubscribe = context.subscribe(check)
    return typeof unsubscribe === 'function' ? unsubscribe : () => {}
  }
  const targetWindow = context?.targetWindow ?? globalThis.window
  if (targetWindow !== null && typeof targetWindow === 'object' && typeof targetWindow.addEventListener === 'function') {
    targetWindow.addEventListener(LOCK_CHANGED_EVENT, check)
    return () => targetWindow.removeEventListener?.(LOCK_CHANGED_EVENT, check)
  }
  return () => {}
}

/**
 * 把一个可提交按钮变成**锁感知**的按钮。
 *
 * 不改调用方现有的 `setDisabled(...)` 逻辑：包装后的 `setDisabled` 会把
 * "锁定 / 求解中"自动并入 disabled，锁定解除时恢复调用方最近一次要求的状态。
 * 这样按钮既保留自己的校验 / 保存中禁用条件，也不会在锁定态漏成可点。
 *
 * 返回 `{ stop, sync }`；对话框关闭时务必调用 `stop()`，否则会残留 store 订阅。
 *
 * @param {{element?: {disabled?: boolean, title?: string}, setDisabled?: (disabled: boolean) => void}} button
 * @param {object|null|undefined} context store
 * @returns {{ stop: () => void, sync: () => void }}
 */
export function bindLockedButton(button, context) {
  const element = button?.element ?? button
  let ownDisabled = element?.disabled === true
  const originalTitle = typeof element?.title === 'string' ? element.title : ''
  const originalSetDisabled =
    typeof button?.setDisabled === 'function' ? button.setDisabled.bind(button) : null
  const apply = () => {
    const locked = dialogLocked(context)
    if (originalSetDisabled !== null) originalSetDisabled(ownDisabled || locked)
    else if (element !== null && typeof element === 'object') element.disabled = ownDisabled || locked
    if (element !== null && typeof element === 'object') {
      element.title = locked ? dialogLockReason(context) : originalTitle
    }
  }
  if (typeof button?.setDisabled === 'function') {
    button.setDisabled = (disabled) => {
      ownDisabled = disabled === true
      apply()
    }
  }
  const stop =
    context === undefined || context === null ? () => {} : watchModelLock(context, apply)
  apply()
  return { stop, sync: apply }
}
