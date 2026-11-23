/**
 * 求解快捷键（F5）。
 *
 * 为什么单独一个模块：`app.js` 是浏览器原生 ES 模块、不经 TS 构建，而"焦点在
 * 输入框里不接管 / 求解中忽略 / 拦截浏览器刷新"这三条是决策点，必须能在
 * `node --test` 里用替身钉住。宿主通过
 * `import('/plugins/bio-plugin-struct-workbench/shortcuts.js')` 取用（与客户端
 * 插件同一个静态目录，不新增打包步骤）。
 *
 * ## 为什么不直接绑 `document` 上的命令对象
 *
 * 功能区没有"按 id 执行命令"的公开 API；`shell.ribbon` 只有 register/refresh。
 * 所以 F5 的落点是**点击那条命令按钮**：按钮被禁用（求解中 / 命令注册失败）
 * 时点击本来就不触发，浏览器默认刷新则由本模块 `preventDefault` 拦掉。
 */

/** 求解命令 id（与 `analysis-commands.js` 一致）。 */
export const SOLVE_COMMAND_ID = 'struct.analysis.solve'

/**
 * 焦点是否在文本输入控件里。
 *
 * 用 `tagName` + `isContentEditable` 判断而不是 `document.activeElement`：
 * 事件目标就是按键发生的位置，比再去查一次焦点更可靠，也便于测试替身。
 *
 * @param {unknown} target
 * @returns {boolean}
 */
export function isEditableTarget(target) {
  if (target === null || typeof target !== 'object') return false
  const element = target
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return element.isContentEditable === true
}

/**
 * 功能区里某条命令按钮当前是否禁用（`aria-disabled="true"`）。
 *
 * 读 DOM 而不是读命令闭包：功能区刷新（`ribbon.refresh()`）之后，`aria-disabled`
 * 才是界面上的真相。按钮不存在返回 `false`（"没找到"不等于"正在运行"——
 * 让 F5 去点击，点击失败会给出提示）。
 *
 * @param {Document|undefined|null} doc
 * @param {string} commandId
 * @returns {boolean}
 */
export function isCommandDisabled(doc, commandId = SOLVE_COMMAND_ID) {
  const button = doc?.querySelector?.(`[data-command="${commandId}"]`)
  if (button === null || button === undefined) return false
  return button.getAttribute?.('aria-disabled') === 'true'
}

/**
 * 绑定 F5 → 求解。
 *
 * @param {{
 *   target?: { addEventListener: Function, removeEventListener: Function },
 *   run: () => void,
 *   isRunning?: () => boolean,
 *   isEditable?: (target: unknown) => boolean,
 * }} options
 * @returns {() => void} 解绑函数
 */
export function bindSolveShortcut({
  target = typeof window === 'object' ? window : undefined,
  run,
  isRunning = () => false,
  isEditable = isEditableTarget,
} = {}) {
  if (target === null || target === undefined || typeof target.addEventListener !== 'function') {
    throw new Error('bindSolveShortcut 需要一个事件目标（浏览器里是 window）')
  }
  if (typeof run !== 'function') {
    throw new Error('bindSolveShortcut 需要 run()：F5 按下时要执行的求解动作')
  }

  const handler = (event) => {
    if (event === null || typeof event !== 'object') return
    if (event.key !== 'F5') return
    // 修饰键组合不是"求解"：Ctrl+F5 是浏览器强制刷新，不抢。
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    // 焦点在输入控件里不接管：用户在填跨度/荷载值，F5 不该把输入打断。
    if (isEditable(event.target) === true) return

    // 无论是否在求解中都要拦掉浏览器刷新：求解中按 F5 被忽略，但"忽略"不该
    // 变成"页面重新加载、丢掉当前结果"。
    event.preventDefault?.()
    if (isRunning() === true) return
    run()
  }

  target.addEventListener('keydown', handler)
  return () => {
    target.removeEventListener?.('keydown', handler)
  }
}
