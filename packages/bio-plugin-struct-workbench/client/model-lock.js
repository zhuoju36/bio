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
 * P104 起锁**真实写进服务端**：所有切换都走 `store.requestLock()` →
 * `POST /api/struct/lock`，服务端 `DocumentSession.locked` 再拦写路由（409
 * `model-locked`）与 AI 工具。因此它约束的不只是这一个页面——刷新、重开、
 * AI/脚本都被同一把锁挡住。
 *
 * 仍然**不是多用户鉴权**：没有会话身份，锁是**进程级**的（同一服务端进程
 * 的所有连接共享一把锁，最后一个写者生效）；锁**不随文档保存**、不进 schema，
 * 换 profile（新 `DocumentSession`）或打开/替换文档时由服务端释放。真鉴权是
 * 另一个任务，不在本文件里假装做到。详见 `docs/ui-mockups/real/p104-acceptance.md`。
 *
 * ## 为什么状态在工作台 store、视口只留镜像
 *
 * 工作台与视口是两个互不依赖的客户端插件（换 profile 可能只装一个）。锁的
 * 权威状态放在工作台 store（`bio-plugin-struct-workbench`），视口通过窗口事件
 * `bio:struct-lock-changed` 维护自己的 `locked` 镜像——视口**不 import 工作台**，
 * 与既有 `bio:struct-selection-changed` / `bio:document-replaced` 同一种跨包约定。
 *
 * ## 回执走顶部 toast，失败才走右下角
 *
 * 手动锁定/解锁、求解后自动锁、换文档自动解锁都是"刚才那一下生效了"的回执：
 * 没有下一步、不需要撤销。它们经 `announceInfo` 派发 `bio:struct-info`，由结构
 * 插件用画布顶部居中的 `.bio-vtoast` 显示（见 `announce.js`）；只有服务端拒绝 /
 * 清结果失败这类**需要用户处理**的消息仍走 `api.notify(..., 'error')`。
 *
 * ## 一个判定函数，不散落 if
 *
 * 工作台侧所有写入口统一走 {@link canEditModel}；服务面写方法（`source.save*` /
 * `generate` / `undo` / `redo`）再由 {@link withModelLock} 包一层，任何漏掉入口检查的
 * 对话框也发不出写请求。视口侧对应 {@link ../bio-plugin-struct/client/lock-guard.js}。
 */

import { announceInfo } from './announce.js'
import { t } from './i18n.js'
import { viewHasResults } from './result-presence.js'
import { openUnlockDialog } from './unlock-dialog.js'

/** 锁状态变化事件（工作台 → 视口）。`detail = { locked: boolean }`。 */
export const LOCK_CHANGED_EVENT = 'bio:struct-lock-changed'

/**
 * 结果被清空事件（工作台 → 视口，`detail = { cleared: number }`）。
 *
 * 解锁成功后才发：服务端已经删完结果，视口据此清空 `solution/modal/buckling`、
 * 把结果视图切回原始模型并重绘。视口**不重拉** `/api/state`（几何没变），
 * 也不重新求解——见 `bio-plugin-struct/client/store.js` 的 `applyResultsCleared`。
 */
export const RESULTS_CLEARED_EVENT = 'bio:struct-results-cleared'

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
 * `context` 只读 `locked` 与求解状态（工作台 store 快照或 store 本身都行）。
 * 缺字段 / 非布尔 / `null` 一律按**未锁定、未求解**——锁定是显式会话态，
 * 求解由 `analysisStatus.phase === 'solving'` 表达；读不到就按旧行为放行。
 * **未知动作**一律 false：入口拼错时宁可拦住并报出来，也不要静默放行一个
 * 没有文案的写操作。
 *
 * P93：求解期间文档必须保持不变（服务端 `edit()` 本来就会拒绝），客户端在
 * 所有写入口先给一句可读原因，而不是等服务端 409。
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
  const solving = context?.solving === true || context?.analysisStatus?.phase === 'solving'
  const message = solving ? blockedSolvingNotice(action) : blockedNotice(action)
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
  // 通用编组（P7.1）：与其它定义/编辑对话框同一动作名；锁定期间兜底返回失败，
  // 原 saveGroup 一次都不调用（零写请求）。
  saveGroup: 'dialog-save',
  // P7.9 三维变换：平移 / 旋转在锁定与求解期间都必须被兜底闸门拦住（零写请求）。
  // 只拦截**写**入口；影响预览走 `previewTransform`（dryRun），不在本表里。
  transform: 'dialog-save',
  generate: 'generate',
  generateCombinations: 'generate',
  undo: 'undo',
  // 重做与撤销同样是"改文档"：锁定期间必须被兜底闸门拦住，零写请求。
  redo: 'redo',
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
function blockedResult(action, solving = false) {
  return {
    ok: false,
    issues: [],
    error: {
      code: solving ? 'solve-in-progress' : 'model-locked',
      message: solving ? blockedSolvingNotice(action) : blockedNotice(action),
    },
  }
}

/**
 * 给工作台数据源套上模型锁：锁定期间**所有写方法直接返回失败**，原方法一次
 * 都不调用（因此不会发出任何写请求）。
 *
 * ## 为什么是**普通对象包装**，不是 `new Proxy`
 *
 * 桥接源（`examples/bio-demo-web/public/struct-workbench-bridge.js`）用
 * `Object.defineProperties` 挂 `generate` / `previewGeneration` / `undo` / `redo`，
 * 而 `defineProperty` 的 `writable` / `configurable` 默认都是 `false`。Proxy 的
 * `get` 陷阱对"非可配置、只读的数据属性"有一条强制不变量：**必须返回属性的
 * 原值**（不能是包装函数）。于是读 `source.generate` 直接抛
 * `TypeError: 'get' on proxy: property 'generate' is a read-only and
 * non-configurable data property ...`——「轴网生成」命令在任何工作区都打不开
 * 对话框。改由普通对象逐属性复制描述符即可：包装对象是**另一份新对象**，
 * 它的属性怎么定义不受原对象描述符约束，同时还能做到：
 *
 *  - **getter/setter 转发原对象**：`stale` / `analysisBlocked` /
 *    `derivationFingerprint` 每次读都现算，不会冻成打开那一刻的快照；
 *  - **写方法做成访问器**：锁定时返回守卫函数、解锁时返回原函数（解锁后
 *    身份就是原函数本身，调用语义不变）；
 *  - 只读方法、事件订阅等其余数据属性原样复制描述符，可枚举性保持不变。
 *
 * 注意：写方法的守卫只在**从包装对象现读**时生效。调用方必须像现有客户端
 * 代码那样在调用点读 `source.generate(...)`，不要先在解锁时把函数引用缓存
 * 起来再跨锁使用——那等于绕过兜底闸门（显式入口检查仍会拦住界面操作）。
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
  // 数据源在契约里是对象；函数原样返回（包装可调用对象需要额外处理 `apply`，
  // 当前没有这种数据源，不为想象中的形态增加复杂度）。
  if (typeof source !== 'object') return source
  const isLocked = typeof options.isLocked === 'function' ? options.isLocked : () => false
  const isSolving = typeof options.isSolving === 'function' ? options.isSolving : () => false
  /** 同一个方法只建一个守卫（保持引用稳定，重复读取不产生新函数）。 */
  const guards = new Map()

  const guardFor = (method) => {
    const cached = guards.get(method)
    if (cached !== undefined) return cached
    const guard = async (...args) => {
      const action = actionOfWrite(method, args[0])
      const solving = isSolving() === true
      if (!canEditModel({ locked: isLocked() === true, solving }, action)) {
        return blockedResult(action, solving)
      }
      // 现取方法：数据源可能被重连替换，缓存旧函数会把写入发到旧实例上。
      const current = source[method]
      if (typeof current !== 'function') return blockedResult(action)
      return Reflect.apply(current, source, args)
    }
    guards.set(method, guard)
    return guard
  }

  const wrapper = {}
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key)
    if (descriptor === undefined) continue

    const writeMethod =
      typeof key === 'string' &&
      Object.hasOwn(WRITE_METHOD_ACTIONS, key) &&
      ('value' in descriptor ? typeof descriptor.value === 'function' : true)
    if (writeMethod) {
      // 每次读取决定返回守卫还是原函数；属性本身是访问器，所以这里永远不会
      // 把源上的"非可配置只读数据属性"换成别的值（Proxy 不变量正是在此被违反）。
      Object.defineProperty(wrapper, key, {
        get() {
          const value = source[key]
          if (typeof value !== 'function') return value
          return isLocked() === true || isSolving() === true ? guardFor(key) : value
        },
        set(value) {
          // 与 Proxy 默认 set 转发一致：写回原对象（原属性只读时同样会失败）。
          source[key] = value
        },
        enumerable: descriptor.enumerable === true,
        configurable: descriptor.configurable === true,
      })
      continue
    }

    if (!('value' in descriptor)) {
      // 访问器逐次转发到原对象：`stale` / `analysisBlocked` 必须实时读快照，
      // 复制求值结果会把它冻成打开那一刻的值（这正是当初用 Proxy 的原因）。
      Object.defineProperty(wrapper, key, {
        get: descriptor.get === undefined ? undefined : () => descriptor.get.call(source),
        set:
          descriptor.set === undefined ? undefined : (value) => descriptor.set.call(source, value),
        enumerable: descriptor.enumerable === true,
        configurable: descriptor.configurable === true,
      })
      continue
    }

    // 普通数据属性（读方法、事件订阅等）原样复制描述符。
    Object.defineProperty(wrapper, key, descriptor)
  }
  return wrapper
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
 * 派发"结果已清空"给视口。
 *
 * 没有 window / CustomEvent 时静默跳过（状态已经在工作台；视口下次重开工作区
 * 自然没有结果）。派发失败不抛——结果已经删掉了，不能因为通知失败再解锁一次。
 *
 * @param {{dispatchEvent?: Function}|null|undefined} targetWindow
 * @param {number} cleared 已删除的已完成工况结果条数
 * @returns {boolean} 是否真的派发
 */
export function dispatchResultsCleared(targetWindow, cleared) {
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.dispatchEvent !== 'function'
  ) {
    return false
  }
  try {
    const detail = { cleared: Number.isInteger(cleared) && cleared >= 0 ? cleared : 0 }
    const event =
      typeof CustomEvent === 'function'
        ? new CustomEvent(RESULTS_CLEARED_EVENT, { detail })
        : new Event(RESULTS_CLEARED_EVENT)
    if (typeof CustomEvent !== 'function') event.detail = detail
    targetWindow.dispatchEvent(event)
    return true
  } catch (error) {
    console.warn('[bio-workbench-client] 广播结果清空事件失败', error)
    return false
  }
}

/**
 * 「模型 → 编辑 → 锁定模型 / 解锁模型」命令。
 *
 * 标题与图标都**现读** store：锁定后标题变「解锁模型」、图标变开锁。图标是
 * 字符串（`bio-ui` 的 `RibbonCommand.icon` 不支持函数），所以由
 * {@link createModelLockRegistrar} 在锁状态变化时重注册。
 *
 * ## 锁动作一律先走服务端（P104）
 *
 * 手动锁定/解锁都调用 `store.requestLock()`（`POST /api/struct/lock`），
 * **成功后才**改本地状态、提示、刷新功能区。失败时不改本地并原样显示服务端
 * 原因。请求在途时 `enabled()` 返回 false（防连点），`run()` 里再兜一层：
 * 键盘/程序化调用也不能在在途时发出第二个请求。
 *
 * ## 解锁 = 有结果时先确认、确认后删结果、最后才调锁（P73 + P104）
 *
 * 这是传统结构软件的语义：锁定保护一份算过的结果，解锁意味着要去改模型，而
 * 旧结果必然失效。所以：
 *
 *  - **没有结果** → 直接 `requestLock(false)`；
 *  - **有结果** → 弹非模态确认框，列出将删除的工况/模态/屈曲/时程；取消则
 *    保持锁定与结果不变；
 *  - 确认 → 先让**服务端**清结果（`source.clearResults()`，级联与模态/阶段
 *    槽只有服务端清得干净），成功后 `source.reload()` 刷新面板、广播
 *    `bio:struct-results-cleared` 让视口清图，**最后**才 `requestLock(false)`。
 *    顺序是"先清结果、再解锁"：反过来的话解锁请求一失败就留下"已解锁但结果
 *    还在"的窗口，下一轮会误删。清结果失败 → 保持锁定、不调解锁接口。
 *    清结果成功但解锁失败 → **不回滚**（结果确实没了），提示并以服务端为准。
 *
 * 命令只在**请求在途**时禁用（`lockPending`）；锁定态本身不禁用——它是唯一
 * 的解锁入口。其它编辑命令也不禁用，点击时由各自的 {@link guardModelEdit}
 * 解释原因。
 *
 * @param {{store: object, api?: object, targetWindow?: object}} options
 * @returns {object} `bio-ui` 的 RibbonCommand
 */
export function createModelLockCommand({ store, api, targetWindow } = {}) {
  if (
    store === null ||
    typeof store !== 'object' ||
    typeof store.setLocked !== 'function' ||
    typeof store.requestLock !== 'function'
  ) {
    throw new Error('createModelLockCommand 需要工作台 store（含 requestLock / setLocked）')
  }
  const windowRef =
    targetWindow ?? (typeof globalThis === 'object' ? globalThis.window : undefined)

  /**
   * 切换成功后的回执/状态栏/功能区刷新（三条都是可选宿主能力）。
   *
   * 回执走 `announceInfo`：结构插件在时是画布顶部的短 toast；它不在 / 视口
   * 没挂载时由 `announceInfo` 退回平台通知，命令不会"静默成功"。
   */
  const refreshAfterSwitch = (locked) => {
    try {
      announceInfo(
        api,
        t(locked ? 'workbench.lock.locked-notice' : 'workbench.lock.unlocked-notice'),
        windowRef,
      )
      api?.setStatus?.(
        t(locked ? 'workbench.lock.status-locked' : 'workbench.lock.status-unlocked'),
      )
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      // 状态栏/功能区刷新是可选宿主能力：失败不影响锁已经切换。
      console.warn('[bio-workbench-client] 模型锁切换后的界面刷新失败', error)
    }
  }

  /** 失败提示：服务端原文优先，其次一句可操作的兜底。 */
  const notifyFailure = (result) => {
    const message =
      typeof result?.error?.message === 'string' && result.error.message !== ''
        ? result.error.message
        : t('workbench.lock.unlock-failed-unknown')
    try {
      api?.notify?.(t('workbench.lock.request-failed', { message }), 'error')
    } catch {
      // 提示通道不可用：锁状态本身没有被改动。
    }
  }

  /**
   * 一次「请求切换 → 成功提示 / 失败提示」。
   *
   * @param {boolean} target
   * @returns {Promise<object>} store.requestLock 的结果
   */
  const toggle = async (target) => {
    const result = await store.requestLock(target)
    if (result?.ok === true) refreshAfterSwitch(result.locked === true)
    else notifyFailure(result)
    return result ?? { ok: false }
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
    // 只在请求在途时禁用（防连点）。锁定态本身不禁用：它是唯一的解锁入口。
    enabled: () => store.state?.lockPending !== true,
    disabledReason: () => t('workbench.lock.in-flight'),
    async run() {
      if (store.state?.lockPending === true) {
        try {
          api?.notify?.(t('workbench.lock.in-flight'), 'info')
        } catch {
          // 提示失败不影响"拒绝第二个请求"这个事实。
        }
        return
      }
      const locked = store.state?.locked === true
      if (!locked) {
        await toggle(true)
        return
      }
      // 没有可用结果：直接解锁。`stale` 的结果不算"可用"，快照里 run 也是
      // undefined——此时不弹框、也不删（删一份用户看不见的结果同样是静默破坏）。
      if (!viewHasResults(store.state)) {
        await toggle(false)
        return
      }

      const dialog = await openUnlockDialog(api, store.state?.run)
      if (!dialog.available) {
        const reason =
          dialog.error instanceof Error
            ? dialog.error.message
            : dialog.error === undefined
              ? ''
              : String(dialog.error)
        api?.notify?.(
          reason === ''
            ? t('workbench.lock.unlock-no-facade')
            : t('workbench.lock.unlock-dialog-failed', { message: reason }),
          'error',
        )
        return
      }
      if (!dialog.confirmed) return

      const source = store.source
      if (source === null || typeof source !== 'object' || typeof source.clearResults !== 'function') {
        api?.notify?.(t('workbench.lock.unlock-no-endpoint'), 'error')
        return
      }

      let response
      try {
        response = await source.clearResults()
      } catch (error) {
        api?.notify?.(
          t('workbench.lock.unlock-failed', { message: messageOf(error) }),
          'error',
        )
        return
      }
      if (response === null || typeof response !== 'object' || response.ok !== true) {
        const message =
          typeof response?.error?.message === 'string' && response.error.message !== ''
            ? response.error.message
            : t('workbench.lock.unlock-failed-unknown')
        api?.notify?.(t('workbench.lock.unlock-failed', { message }), 'error')
        return
      }

      // 服务端已清：先刷新工作台快照（结果面板/工况树回「尚未求解」），
      // 再通知视口清图，最后才调解锁。重读失败不影响"结果已经没了"这个事实——
      // 不能因为一次快照读取失败就把用户留在"解锁了但说还锁着"的状态。
      try {
        await source.reload?.()
      } catch (error) {
        console.warn('[bio-workbench-client] 清空结果后重读快照失败', error)
      }
      dispatchResultsCleared(windowRef, response.cleared)

      // 顺序：清结果 → reload → 广播清空 → 解锁。解锁失败**不回滚**已删结果：
      // 结果确实没了，锁留在服务端（本地也不变），再点一次解锁即可。
      const unlocked = await store.requestLock(false)
      if (unlocked?.ok !== true) {
        const message =
          typeof unlocked?.error?.message === 'string' && unlocked.error.message !== ''
            ? unlocked.error.message
            : t('workbench.lock.unlock-failed-unknown')
        try {
          api?.notify?.(t('workbench.lock.results-cleared-unlock-failed', { message }), 'error')
          api?.shell?.ribbon?.refresh?.()
        } catch {
          // 提示/刷新失败不影响"结果已清空、锁仍在"这两件事实。
        }
        return
      }
      try {
        // "结果已清空、模型已解锁"同样是信息回执：顶部 toast，不再落到右下角。
        announceInfo(api, t('workbench.lock.results-cleared'), windowRef)
        api?.setStatus?.(t('workbench.lock.status-unlocked'))
        api?.shell?.ribbon?.refresh?.()
      } catch {
        // 同上：提示失败不影响已解锁的事实。
      }
    },
  }
}

/** 与其它客户端模块同口径的错误→一行文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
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
  /** 上一次已经同步进功能区的锁值（区分"静默快照校准"与"没有变化"）。 */
  let lastLocked = store.state?.locked === true

  const sync = () => {
    const command = createModelLockCommand({ store, api, targetWindow: windowRef })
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
    lastLocked = store.state?.locked === true
    sync()
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch {
      // 功能区不可用：标题/图标会在下一次刷新时自然更新。
    }
  }

  /**
   * 静默快照校准也要换图标/标题。
   *
   * P104：`store.refresh()` 从服务端快照同步锁时**不派发**
   * `bio:struct-lock-changed`（避免"读快照 → 写服务端"的回环与动作回声），
   * 但功能区图标是注册时快照的字符串，必须重注册。订阅 store 变更、只在
   * 锁值确实变了时同步；窗口事件路径会先更新 `lastLocked`，所以不会重复。
   */
  let detachStore = () => {}
  if (typeof store?.subscribe === 'function') {
    detachStore = store.subscribe(() => {
      const locked = store.state?.locked === true
      if (locked === lastLocked) return
      onLockChanged()
    })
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
        detachStore()
      } catch (error) {
        console.warn('[bio-workbench-client] 解除模型锁 store 订阅失败', error)
      }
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
