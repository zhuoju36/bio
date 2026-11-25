/**
 * 模型锁（对应 SAP2000 的 Set Model Lock）——**客户端会话级**的编辑闸门。
 *
 * ## 锁什么、不锁什么
 *
 * 锁上后**所有改文档的入口**失效：属性应用、表格行内写操作、各类定义/工况/
 * 组合/时程对话框保存、树/表删除、撤销/重做、参数化生成。查看类操作一律照常：
 * 选择 / 框选 / 模型树选择、切视图与显示设置、结果视图与云图、求解/重算
 * （不改文档）、导出 CSV / 截图、帮助。
 *
 * 为什么用**允许清单的反面**（只锁写入口）而不是把所有按钮禁用：锁定不是
 * "界面坏了"。按钮仍然可点，点下去给一句可读的原因——把按钮藏起来或灰掉，
 * 用户只会以为功能缺失（这正是任务里明确禁止的"把锁定实现成删按钮"）。
 *
 * ## 边界（v1 的诚实声明）
 *
 * **只在客户端界面层生效**。v1 没有会话身份，直接 `POST /api/struct/*` 的
 * 脚本 / 工具调用**绕得过**这把锁（服务端不检查）；锁也**不随文档保存**、
 * 不进 schema、不持久化——刷新页面即解锁。真锁需要服务端会话身份 + 鉴权，
 * 那是另一个任务，不在本文件里假装做到。详见 `docs/ui-mockups/real/p54-acceptance.md`。
 *
 * ## 为什么状态在工作台 store、视口只留镜像
 *
 * 工作台与视口是两个互不依赖的客户端插件（换 profile 可能只装一个）。锁的
 * 权威状态放在工作台 store（`bio-plugin-struct-workbench`），视口通过窗口事件
 * `bio:struct-lock-changed` 维护自己的 `locked` 镜像——视口**不 import 工作台**，
 * 与既有 `bio:struct-selection-changed` / `bio:document-replaced` 同一种跨包约定。
 *
 * ## 一个判定函数，不散落 if
 *
 * 工作台侧所有写入口统一走 {@link canEditModel}；服务面写方法（`source.save*` /
 * `generate` / `undo`）再由 {@link withModelLock} 包一层，任何漏掉入口检查的
 * 对话框也发不出写请求。视口侧对应 {@link ../bio-plugin-struct/client/lock-guard.js}。
 */

import { t } from './i18n.js'

/** 锁状态变化事件（工作台 → 视口）。`detail = { locked: boolean }`。 */
export const LOCK_CHANGED_EVENT = 'bio:struct-lock-changed'

/** 文档被整份替换（生成 / 撤销 / 打开）后宿主广播的事件，与视口插件的常量同名。 */
export const DOCUMENT_REPLACED_EVENT = 'bio:document-replaced'

/** 文件页打开 / 导入 / 另存为成功后广播的事件（同样意味着"换了一份模型"）。 */
export const DOCUMENT_OPENED_EVENT = 'bio:document-opened'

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
 * `context` 只读 `locked`（工作台 store 快照或 store 本身都行）。缺字段 / 非
 * 布尔 / `null` 一律按**未锁定**——锁定是显式会话态，不会因为读不到状态而
 * 把整个界面变成只读。**未知动作**一律 false：入口拼错时宁可拦住并报出来，
 * 也不要静默放行一个没有文案的写操作。
 *
 * @param {{locked?: unknown}|null|undefined} context
 * @param {string} action
 * @returns {boolean}
 */
export function canEditModel(context, action) {
  if (!isModelEditAction(action)) return false
  return context?.locked !== true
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
 * 命令入口的统一判定：锁定则提示并返回 false。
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
  const message = blockedNotice(action)
  try {
    if (typeof notify === 'function') notify(message, 'info')
  } catch {
    // 提示通道本身失败不能让命令吞掉；返回值仍然告诉调用方"被拦住"。
  }
  return false
}

/* ─────────────── 服务面写方法的兜底闸门 ─────────────── */

/**
 * 服务面写方法 → 动作。
 *
 * 这是**兜底**而不是唯一入口：对话框保存、树/表删除、撤销最终都落到这些方法
 * 上。包一层后，即使某个对话框忘了在按钮里检查，也不会真的发出写请求。
 */
const WRITE_METHOD_ACTIONS = Object.freeze({
  saveMaterial: 'dialog-save',
  saveSection: 'dialog-save',
  importDefinition: 'dialog-save',
  saveCase: 'dialog-save',
  saveCombination: 'dialog-save',
  saveLoad: 'dialog-save',
  savePattern: 'dialog-save',
  generate: 'generate',
  generateCombinations: 'generate',
  undo: 'undo',
})

/** 载荷里 `action:'remove'|'delete'` 是删除，给"删除"文案而不是"保存"。 */
function actionOfWrite(method, firstArgument) {
  const action = WRITE_METHOD_ACTIONS[method]
  if (action === 'dialog-save') {
    const bodyAction = firstArgument?.action
    if (bodyAction === 'remove' || bodyAction === 'delete') return 'tree-delete'
  }
  return action
}

/** 与对话框/删除一致的结果形状：调用方本来就会显示 `error.message`。 */
function blockedResult(action) {
  return {
    ok: false,
    issues: [],
    error: { code: 'model-locked', message: blockedNotice(action) },
  }
}

/**
 * 给工作台数据源套上模型锁：锁定期间**所有写方法直接返回失败**，原方法一次
 * 都不调用（因此不会发出任何写请求）。
 *
 * 为什么用 Proxy 而不是复制对象：数据源的 `stale` / `analysisBlocked` 是
 * getter，展开会冻结成快照；Proxy 只拦截方法读取，其它属性原样透传。
 *
 * 只在**写方法**上包一层；读方法（`document` / `definitions` / `reload` /
 * `previewGeneration` 等）不受影响——查看与求解在锁定期间照常。
 *
 * @param {object|null|undefined} source 工作台数据源
 * @param {{isLocked?: () => boolean}} [options]
 * @returns {object|null|undefined} 包装后的数据源（空值/非对象原样返回）
 */
export function withModelLock(source, options = {}) {
  if (source === null || source === undefined) return source
  // 数据源在契约里是对象；函数原样返回（包装可调用对象需要 `apply` 陷阱，
  // 当前没有这种数据源，不为想象中的形态增加复杂度）。
  if (typeof source !== 'object') return source
  const isLocked = typeof options.isLocked === 'function' ? options.isLocked : () => false
  /** 同一个方法只建一个包装（保持引用稳定，重复读取不产生新函数）。 */
  const wrappers = new Map()

  return new Proxy(source, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') return value
      if (typeof property !== 'string' || !Object.hasOwn(WRITE_METHOD_ACTIONS, property)) {
        return value
      }
      const cached = wrappers.get(property)
      if (cached !== undefined) return cached
      const wrapper = async (...args) => {
        const action = actionOfWrite(property, args[0])
        if (!canEditModel({ locked: isLocked() === true }, action)) {
          return blockedResult(action)
        }
        // 现取方法：数据源可能被重连替换，缓存旧函数会把写入发到旧实例上。
        const current = Reflect.get(target, property)
        if (typeof current !== 'function') return blockedResult(action)
        return Reflect.apply(current, target, args)
      }
      wrappers.set(property, wrapper)
      return wrapper
    },
  })
}

/* ─────────────── 功能区命令 ─────────────── */

const LOCK_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="5" y="11" width="14" height="9" rx="1.5"/>' +
  '<path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>'

const UNLOCK_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="5" y="11" width="14" height="9" rx="1.5"/>' +
  '<path d="M8 11V8a4 4 0 0 1 7.5-1"/></svg>'

/** 两个图标都是锁（开/合），测试据此断言状态确实换了图。 */
export const MODEL_LOCK_ICONS = Object.freeze({ locked: UNLOCK_ICON, unlocked: LOCK_ICON })

/**
 * 「模型 → 编辑 → 锁定模型 / 解锁模型」命令。
 *
 * 标题与图标都**现读** store：锁定后标题变「解锁模型」、图标变开锁。图标是
 * 字符串（`bio-ui` 的 `RibbonCommand.icon` 不支持函数），所以由
 * {@link createModelLockRegistrar} 在锁状态变化时重注册。
 *
 * 命令**没有 `enabled`**：锁定后它自己必须还能点（否则永远解不开），其它编辑
 * 命令也不禁用——点击时由各自的 {@link guardModelEdit} 解释原因。
 *
 * @param {{store: object, api?: object}} options
 * @returns {object} `bio-ui` 的 RibbonCommand
 */
export function createModelLockCommand({ store, api } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.setLocked !== 'function') {
    throw new Error('createModelLockCommand 需要工作台 store（含 setLocked）')
  }
  return {
    id: 'struct.model.toggle-lock',
    title: () =>
      store.state?.locked === true
        ? t('workbench.lock.unlock')
        : t('workbench.lock.lock'),
    tab: 'model',
    group: 'edit',
    groupLabel: () => t('workbench.group.edit'),
    // 放在「模型」页末尾：「编辑」组与撤销/重做同组，是最后一条。
    order: 90,
    icon: store.state?.locked === true ? UNLOCK_ICON : LOCK_ICON,
    run() {
      const next = store.state?.locked !== true
      store.setLocked(next)
      const key = next ? 'workbench.lock.locked-notice' : 'workbench.lock.unlocked-notice'
      try {
        api?.notify?.(t(key), 'info')
        api?.setStatus?.(t(next ? 'workbench.lock.status-locked' : 'workbench.lock.status-unlocked'))
        api?.shell?.ribbon?.refresh?.()
      } catch (error) {
        // 状态栏/功能区刷新是可选宿主能力：失败不影响锁已经切换。
        console.warn('[bio-workbench-client] 模型锁切换后的界面刷新失败', error)
      }
    },
  }
}

/**
 * 注册（并在标题/图标变化时重注册）模型锁命令。
 *
 * 与 `view-commands.js` 的注册器同一套理由：`bio-ui` 的图标是注册时快照的
 * 字符串，锁定状态换图标只能重注册；标题虽然是函数，重注册也能让按钮的
 * tooltip/无障碍名称一起更新。
 *
 * @param {{api: object, store: object, targetWindow?: object}} options
 * @returns {{sync: () => void, dispose: () => void}}
 */
export function createModelLockRegistrar({ api, store, targetWindow } = {}) {
  const noop = { sync() {}, dispose() {} }
  if (typeof api?.registerRibbonCommand !== 'function') return noop

  let disposeCommand = null
  let registeredKey = null
  const windowRef =
    targetWindow ?? (typeof globalThis === 'object' ? globalThis.window : undefined)

  const sync = () => {
    const command = createModelLockCommand({ store, api })
    const key = `${command.title()}\u0000${command.icon}`
    if (key === registeredKey) return
    try {
      disposeCommand?.()
    } catch (error) {
      console.warn('[bio-workbench-client] 注销旧模型锁命令失败', error)
    }
    try {
      disposeCommand = api.registerRibbonCommand(command)
      registeredKey = key
    } catch (error) {
      // 功能区可能因旧骨架占位/别的插件同 id 抛错。模型锁注册失败不该让
      // 整个工作台装配中断——其余命令与面板照常（与其它注册器同一约定）。
      disposeCommand = null
      registeredKey = null
      console.warn('[bio-workbench-client] 模型锁命令注册失败', error)
    }
  }

  const onLockChanged = () => {
    sync()
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch {
      // 功能区不可用：标题/图标会在下一次刷新时自然更新。
    }
  }
  let detach = () => {}
  if (
    windowRef !== null &&
    windowRef !== undefined &&
    typeof windowRef.addEventListener === 'function'
  ) {
    windowRef.addEventListener(LOCK_CHANGED_EVENT, onLockChanged)
    detach = () => windowRef.removeEventListener?.(LOCK_CHANGED_EVENT, onLockChanged)
  }

  sync()
  return {
    sync,
    dispose() {
      detach()
      try {
        disposeCommand?.()
      } catch (error) {
        console.warn('[bio-workbench-client] 注销模型锁命令失败', error)
      }
      disposeCommand = null
      registeredKey = null
    },
  }
}
