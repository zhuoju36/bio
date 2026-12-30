/**
 * 快捷键：求解（F5）与文件页（Ctrl+S / Ctrl+Shift+S / Ctrl+O）。
 *
 * 为什么单独一个模块：`app.js` 是浏览器原生 ES 模块、不经 TS 构建，而"焦点在
 * 输入框里不接管 / 求解中忽略 / 拦截浏览器刷新 / 不覆盖既有 F5 与 Ctrl+Z"
 * 这几条是决策点，必须能在 `node --test` 里用替身钉住。宿主通过
 * `import('/plugins/bio-plugin-struct-workbench/shortcuts.js')` 取用（与客户端
 * 插件同一个静态目录，不新增打包步骤）。
 *
 * ## 为什么不直接绑 `document` 上的命令对象
 *
 * 功能区没有"按 id 执行命令"的公开 API；`shell.ribbon` 只有 register/refresh。
 * 所以快捷键的落点是**点击那条命令按钮**：按钮被禁用（求解中 / 命令注册失败）
 * 时点击本来就不触发，浏览器默认刷新则由本模块 `preventDefault` 拦掉。
 *
 * 文件页三条快捷键与 F5 是**互斥的键位**：本模块只认 Ctrl/Meta + S/O，其它键
 * 一律直接返回，既不 `preventDefault` 也不执行命令。所以 `app.js` 里已有的
 * F5（求解）与 Ctrl+Z（撤销）不会被这里盖住——两组监听器各管各的键位。
 */

/**
 * F5 对应的分析命令 id（与 `analysis-commands.js` 一致）。
 *
 * 指向「选择工况求解…」（`struct.analysis.solve-cases`）而非直接全量求解：
 * 每次分析都先让用户在工况列表里勾选要运行的工况。该按钮若被移除/禁用，
 * `isCommandDisabled` / `app.js` 的 `data-command` 查找都以这个常量为准。
 */
export const SOLVE_COMMAND_ID = 'struct.analysis.solve-cases'

/** 文件页三条快捷键对应的命令 id（与 `file-commands.js` 一致）。 */
export const FILE_COMMAND_IDS = {
  open: 'struct.file.open',
  save: 'struct.file.save',
  saveAs: 'struct.file.save-as',
}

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
 * 功能区里分析命令按钮当前是否禁用（`aria-disabled="true"`）。
 *
 * 读 DOM 而不是读命令闭包：功能区刷新（`ribbon.refresh()`）之后，`aria-disabled`
 * 才是界面上的真相。按钮不存在返回 `false`（"没找到"不等于"正在运行"——
 * 让 F5 去点击，点击失败会给出提示）。在工况选择对话框打开期间该按钮禁用，
 * 因此 `isRunning()` 也会把"正在选工况"视为忙态，避免 F5 重复弹出选择窗口。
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

/**
 * 绑定文件页快捷键：Ctrl+S → 保存、Ctrl+Shift+S → 另存为、Ctrl+O → 打开。
 *
 * ## 判断顺序（为什么先看修饰键、再看键名、最后才 preventDefault）
 *
 * 1. 没有 Ctrl/Meta 或带 Alt 的按键**一律不管**：Alt+S 是系统/输入法组合；
 * 2. 只认 `s` / `o`（大小写折叠）；`Ctrl+Shift+O` 之类不抢，留给浏览器；
 * 3. 焦点在输入控件里**直接返回、连 preventDefault 都不做**：用户在输入框里
 *    按 Ctrl+S 时，这里不接管才算"不打断输入"；同时不拦浏览器默认行为，
 *    与"没有这条快捷键"时的体验一致；
 * 4. 到这里才 `preventDefault`（拦掉浏览器"保存网页/打开文件"）；
 * 5. `event.repeat` 只拦默认行为、不再执行命令：按住不放不应该连下多份文件。
 *
 * F5 与 Ctrl+Z 不在这里判断——本函数不处理这两个键，`app.js` 的原绑定照旧生效。
 *
 * @param {{
 *   target?: { addEventListener: Function, removeEventListener: Function },
 *   runCommand: (commandId: string) => void,
 *   isEditable?: (target: unknown) => boolean,
 * }} options
 * @returns {() => void} 解绑函数
 */
export function bindFileShortcuts({
  target = typeof window === 'object' ? window : undefined,
  runCommand,
  isEditable = isEditableTarget,
} = {}) {
  if (target === null || target === undefined || typeof target.addEventListener !== 'function') {
    throw new Error('bindFileShortcuts 需要一个事件目标（浏览器里是 window）')
  }
  if (typeof runCommand !== 'function') {
    throw new Error('bindFileShortcuts 需要 runCommand(id)：按下快捷键时要执行的命令 id')
  }

  const handler = (event) => {
    if (event === null || typeof event !== 'object') return
    // 只接管 Ctrl/Meta + 字母；AltGr 等组合留给系统。
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    if (typeof event.key !== 'string') return
    const key = event.key.toLowerCase()
    let commandId
    if (key === 's') {
      commandId = event.shiftKey ? FILE_COMMAND_IDS.saveAs : FILE_COMMAND_IDS.save
    } else if (key === 'o' && !event.shiftKey) {
      commandId = FILE_COMMAND_IDS.open
    } else {
      // F5 / Ctrl+Z / 其它组合：**不碰**。既不 preventDefault 也不执行。
      return
    }
    // 输入控件内不接管：先返回，再决定要不要 preventDefault。
    if (isEditable(event.target) === true) return
    event.preventDefault?.()
    if (event.repeat === true) return
    runCommand(commandId)
  }

  target.addEventListener('keydown', handler)
  return () => {
    target.removeEventListener?.('keydown', handler)
  }
}
