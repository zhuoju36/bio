/**
 * 视口侧的模型锁镜像与编辑闸门。
 *
 * 权威状态在工作台 store（`bio-plugin-struct-workbench`）；视口**不 import**
 * 工作台，只监听窗口事件 `bio:struct-lock-changed` 维护自己的 `store.locked`
 * 镜像——与既有 `bio:struct-selection-changed` / `bio:document-replaced`
 * 同一种跨包约定（换 profile 可能只装一个插件，直接 import 会让另一个装不上）。
 *
 * ## 允许 / 禁止
 *
 * 锁上后视口**只**禁写：绘制（构件/节点/支座）、删除、拖动/移动、复制、
 * 创建连接、创建孤立节点。已有连接的编辑窗口仍可打开查看，但提交按钮禁用。
 * 选择、框选、切视图、显示设置、结果视图/云图、求解、导出截图全部照常——
 * 它们是**看**，不是改模型。
 *
 * 本文件保持纯逻辑（不碰 three / DOM），与 `draw.js` / `delete-flow.js` 同一
 * 理由：Node 测试能直接钉住判定矩阵；真实视口入口由 `viewport.js` 调用它。
 *
 * ## v1 边界
 *
 * 只是客户端界面层的锁：直接 `POST /api/struct/*` 绕得过（v1 没有会话身份），
 * 刷新页面即解锁。见 `model-lock.js` 与验收文档的同一段声明。
 */

import { t } from './i18n.js'

/** 锁状态变化事件（与工作台插件同名常量；跨包字符串是本仓库既有约定）。 */
export const LOCK_CHANGED_EVENT = 'bio:struct-lock-changed'

/**
 * 视口侧**改文档**的动作枚举。
 *
 * `drag` / `duplicate` 是预留给后续入口的：当前 v1 视口还没有"拖动修改几何"
 * 与"复制对象"（见验收文档的边界说明）。守卫先把策略定下来，未来接入口时
 * 必须走这里，不允许再散落一个 `if`。
 */
export const VIEWPORT_EDIT_ACTIONS = Object.freeze([
  'draw',
  'delete',
  'drag',
  'duplicate',
  'link',
  'isolate',
])

const ACTION_LABEL_KEYS = Object.freeze({
  draw: 'struct.lock.action.draw',
  delete: 'struct.lock.action.delete',
  drag: 'struct.lock.action.drag',
  duplicate: 'struct.lock.action.duplicate',
  link: 'struct.lock.action.link',
  isolate: 'struct.lock.action.isolate',
})

/** 动作是否属于视口"改文档"（未知动作返回 false）。 */
export function isViewportEditAction(action) {
  return typeof action === 'string' && VIEWPORT_EDIT_ACTIONS.includes(action)
}

/**
 * 当前是否能执行某个视口改文档动作。
 *
 * `store` 只读 `locked`。缺字段 / 非布尔按未锁定；**未知动作**一律 false
 * （与工作台守卫同一条 fail-closed 约定：拼错动作名不静默放行）。
 *
 * @param {{locked?: unknown}|null|undefined} store
 * @param {string} action
 * @returns {boolean}
 */
export function canEditViewport(store, action) {
  if (!isViewportEditAction(action)) return false
  return store?.locked !== true
}

/**
 * 被拦住时的可操作文案（含"去哪里解锁"）。
 *
 * @param {string} action
 * @returns {string}
 */
export function blockedViewportNotice(action) {
  const key = isViewportEditAction(action)
    ? ACTION_LABEL_KEYS[action]
    : 'struct.lock.action.draw'
  return t('struct.lock.blocked', { action: t(key) })
}

/**
 * 把窗口事件的 `detail` 落到镜像上。
 *
 * 只有**布尔** `locked` 才接受：跨包边界不信任输入，畸形载荷不改变镜像
 * （旧版/脚本发 `'true'`、`1` 一律忽略）。返回状态是否真的变了。
 *
 * @param {{locked?: unknown}} store
 * @param {{locked?: unknown}|null|undefined} detail
 * @returns {boolean}
 */
export function applyLockChanged(store, detail) {
  if (store === null || typeof store !== 'object') return false
  if (detail === null || typeof detail !== 'object') return false
  if (typeof detail.locked !== 'boolean') return false
  if (store.locked === detail.locked) return false
  store.locked = detail.locked
  // 视口用 store.subscribe 决定"锁定后退出绘制态"与重绘；镜像变化必须通知。
  try {
    store.emit?.()
  } catch (error) {
    console.warn('[bio-plugin-struct] 通知模型锁镜像变化失败', error)
  }
  return true
}

/**
 * 在指定窗口上安装锁镜像监听（浏览器里由 `store.js` 调用；测试注入替身）。
 *
 * @param {{locked?: unknown, emit?: Function}} store
 * @param {{addEventListener?: Function, removeEventListener?: Function}} [targetWindow]
 * @returns {() => void} 卸载函数
 */
export function installLockMirror(store, targetWindow = globalThis.window) {
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.addEventListener !== 'function'
  ) {
    return () => {}
  }
  const handler = (event) => {
    applyLockChanged(store, event?.detail)
  }
  targetWindow.addEventListener(LOCK_CHANGED_EVENT, handler)
  return () => {
    targetWindow.removeEventListener?.(LOCK_CHANGED_EVENT, handler)
  }
}
