/**
 * 「结果视图 → 结果表分量」的**跨插件联动**（单向：功能区 → 底栏表格）。
 *
 * ## 为什么需要它
 *
 * 用户在功能区点「弯矩 M_y」时，底栏「结果表」应自动切到 `M_y` 分量——同一
 * 批端力的两种呈现（画布上的内力图 / 表里的极值行），看的是同一个分量。
 *
 * ## 为什么不是改 `bio-plugin-struct`
 *
 * 结果视图的 8 条命令在 `bio-plugin-struct`（另一个议程的领地）。最干净的
 * 接法是那条命令的 `run()` 里派发一条窗口事件，但本任务**不能改**它；两个
 * 客户端插件也互不依赖（换 profile 可能只装一个），所以这里不在运行时 import
 * 对方的 store。
 *
 * 因此本模块收**两条**通道：
 *
 *  1. **窗口事件 `bio:struct-result-view`（正式契约）**：`run()` 派发
 *     `CustomEvent('bio:struct-result-view', { detail: { command } | { view } | { component } })`。
 *     这是仓库既有的跨包约定（同 `bio:struct-selection-changed` /
 *     `bio:struct-show-table-tab`）。结构插件补上这一行后，通道 2 可以删掉。
 *  2. **功能区点击委托（当前可用的过渡通道）**：不碰结构插件的代码，在
 *     `shell.ribbon.root` 上听冒泡的 click，从 `event.target` 往上找带
 *     `data-command` 的按钮（这是 `bio-ui/src/ribbon.ts` 给每条命令渲染的
 *     稳定属性，**不是**按标题文字猜）。认得的命令 id 直接映射到分量。
 *
 * 通道 2 只在能拿到功能区根节点时挂载；拿不到就只保留通道 1，并在
 * `attach` 的返回值里如实说明——**不假装联动生效**（`active` 字段）。
 *
 * ## 映射规则
 *
 * `deformation`（变形）→ `displacement`；六个内力视图与结果表的六个分量
 * 一一对应。`stress` / `mode` / 未知命令**不改**表里的分量：它们不是"某一
 * 端力分量的图"，切过去会让表显示一个与画布无关的列，比保持不动更糟。
 */

/** 结构插件派发的正式事件名（约定与 `bio:struct-show-table-tab` 同形）。 */
export const RESULT_VIEW_EVENT = 'bio:struct-result-view'

/**
 * 功能区命令 id → 结果表分量。
 *
 * 命令 id 见 `bio-plugin-struct/client/view-commands.js` 的
 * `RESULT_VIEW_COMMANDS`（稳定 id，不随语言变）。
 */
export const RESULT_VIEW_COMMAND_COMPONENTS = Object.freeze({
  'struct.result.deformation': 'displacement',
  'struct.result.moment-my': 'M_y',
  'struct.result.moment-mz': 'M_z',
  'struct.result.shear-y': 'V_y',
  'struct.result.shear-z': 'V_z',
  'struct.result.axial': 'N',
  'struct.result.torsion': 'T',
})

/**
 * 结果视图名（`store.resultView` 的取值）→ 结果表分量。
 *
 * 事件载荷允许直接给 `view`（结构插件本来就有这个值），不必绕命令 id。
 * `stress` / `mode` 不在表里：它们不是单分量内力图。
 */
export const RESULT_VIEW_COMPONENTS = Object.freeze({
  deformation: 'displacement',
  momentY: 'M_y',
  momentZ: 'M_z',
  shearY: 'V_y',
  shearZ: 'V_z',
  axial: 'N',
  torsion: 'T',
})

/** 命令 id → 分量；不认识返回 `undefined`（不落到某个默认分量）。 */
export function componentForResultViewCommand(commandId) {
  if (typeof commandId !== 'string') return undefined
  return Object.hasOwn(RESULT_VIEW_COMMAND_COMPONENTS, commandId)
    ? RESULT_VIEW_COMMAND_COMPONENTS[commandId]
    : undefined
}

/** 结果视图名 → 分量；不认识返回 `undefined`。 */
export function componentForResultView(view) {
  if (typeof view !== 'string') return undefined
  return Object.hasOwn(RESULT_VIEW_COMPONENTS, view) ? RESULT_VIEW_COMPONENTS[view] : undefined
}

/**
 * 事件载荷 → 分量。
 *
 * 接受 `{ component }` / `{ command }` / `{ resultView }` / `{ view }` 四种写法
 * （发方可能是旧/新版本的结构插件），认出哪个用哪个；都不认识返回 `undefined`。
 *
 * @param {unknown} detail
 * @returns {string|undefined}
 */
export function componentForResultViewEvent(detail) {
  if (detail === null || typeof detail !== 'object') return undefined
  const record = detail
  if (typeof record.component === 'string') {
    // 分量 id 由本插件定义，白名单在调用方（tables.js 的 setResultComponent）
    // 再校验一次；这里不复制清单，避免两处漂移。
    return record.component
  }
  const byCommand = componentForResultViewCommand(record.command)
  if (byCommand !== undefined) return byCommand
  const byView = componentForResultView(record.view) ?? componentForResultView(record.resultView)
  return byView
}

/**
 * 从点击目标往上找功能区命令 id。
 *
 * 真实浏览器里 `event.target` 常是按钮里的 `<svg>/<path>/<span>`，所以要沿
 * `parentNode` 上溯；`dataset.command` 与 `getAttribute('data-command')` 都认
 * （DOM 替身只有其中一个）。找不到返回 `undefined`。
 *
 * @param {unknown} target
 * @returns {string|undefined}
 */
export function commandIdOfTarget(target) {
  let current = target
  // 上溯深度设上限：坏 DOM 里 parentNode 可能成环，不能死循环。
  for (let depth = 0; depth < 32; depth += 1) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined
    const dataset = current.dataset
    if (dataset !== null && typeof dataset === 'object' && typeof dataset.command === 'string') {
      return dataset.command
    }
    if (typeof current.getAttribute === 'function') {
      const attribute = current.getAttribute('data-command')
      if (typeof attribute === 'string' && attribute !== '') return attribute
    }
    current = current.parentNode
  }
  return undefined
}

/**
 * 挂上联动，返回卸载函数与"哪些通道真的挂上了"。
 *
 * @param {{
 *   ribbonRoot?: EventTarget|null,
 *   targetWindow?: EventTarget|null,
 *   onChange?: (component: string) => void,
 * }} [options]
 * @returns {{ active: { ribbonClick: boolean, windowEvent: boolean }, dispose: () => void }}
 */
export function createResultViewLink(options = {}) {
  const { ribbonRoot, targetWindow, onChange } = options
  let disposed = false

  const notify = (component) => {
    if (disposed || typeof component !== 'string') return
    if (typeof onChange === 'function') onChange(component)
  }

  const onClick = (event) => {
    const component = componentForResultViewCommand(commandIdOfTarget(event?.target))
    if (component !== undefined) notify(component)
  }
  const onEvent = (event) => {
    const component = componentForResultViewEvent(event?.detail)
    if (component !== undefined) notify(component)
  }

  const canListen = (target) =>
    target !== null &&
    target !== undefined &&
    typeof target.addEventListener === 'function' &&
    typeof target.removeEventListener === 'function'

  const ribbonClick = canListen(ribbonRoot)
  const windowEvent = canListen(targetWindow)
  if (ribbonClick) ribbonRoot.addEventListener('click', onClick)
  if (windowEvent) targetWindow.addEventListener(RESULT_VIEW_EVENT, onEvent)

  return {
    active: { ribbonClick, windowEvent },
    dispose() {
      if (disposed) return
      disposed = true
      if (ribbonClick) ribbonRoot.removeEventListener('click', onClick)
      if (windowEvent) targetWindow.removeEventListener(RESULT_VIEW_EVENT, onEvent)
    },
  }
}
