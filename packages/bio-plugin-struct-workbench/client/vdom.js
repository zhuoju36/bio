/**
 * 极简虚拟节点 + 真实 DOM 挂载。
 *
 * 为什么要一层 vnode、而不是让渲染函数直接 `document.createElement()`：
 *
 *  - 渲染函数保持**纯函数**（状态 → 节点树），Node 测试可以不用 DOM 就断言结构；
 *  - 真正挂载时才接触 `document`，测试用一个最小 DOM 替身即可覆盖"挂载 + 事件"
 *    这一段（仓库没有浏览器，`browser_navigate` 也起不来 Chrome）；
 *  - 面板不各自拼字符串 innerHTML——那是最容易把用户数据（构件名、错误消息）
 *    当 HTML 执行的地方。这里的文本一律走 `textContent`。
 *
 * 只实现本插件面板需要的标签与属性（含表格标签），不追求通用虚拟 DOM。
 */

/**
 * 建一个元素节点。
 *
 * `props.class` 用 `className` 而不是 `class`，是为了和 DOM API 同名，
 * 减少"属性名拼错但页面看起来正常"的坑。
 */
export function h(tag, props, ...children) {
  return {
    tag,
    props: props === null || props === undefined ? {} : props,
    children: children.flat(Infinity),
  }
}

/** 建一个文本节点。 */
export function text(value) {
  return { text: String(value) }
}

/** 空节点：条件渲染里 `&&` 会产出 `false` / `null`，挂载时忽略。 */
export function nothing() {
  return null
}

/**
 * 把 vnode 挂成真实 DOM。
 *
 * 属性白名单刻意很短：面板只需要 class / style / title / dataset / click /
 * contextmenu / ref，以及构件端部释放区块用到的**原生表单态**（`input` 的
 * type / checked / indeterminate / disabled 与 `change`）。不实现 `innerHTML`
 * ——渲染出来的任何字符串都是用户数据，不能被当 HTML 解释。
 *
 * 表单态为什么按**属性**写而不是靠 `ref` 事后赋值：面板每次重绘都
 * `replaceChildren`，`ref` 回调只能拿到刚建的节点；把 checked/disabled 写成
 * vnode 属性，渲染树本身就是"当前文档状态"的完整描述，测试也能直接断言。
 *
 * `props.ref(element)` 在**该元素的子节点都挂完之后**调用：虚拟列表要在自己的
 * 滚动容器里继续挂行，必须先拿到已经建好的容器（表格还需要容器里的 `<tbody>`）。
 * ref 可能在元素还没挂到 `document` 上时触发（根节点），所以回调里**不要**
 * 依赖祖先节点；需要找后代时用 `element.children`。
 */
export function renderDom(node, document) {
  if (node === null || node === undefined || node === false) {
    return document.createTextNode('')
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return document.createTextNode(String(node))
  }
  if (node.text !== undefined) {
    return document.createTextNode(String(node.text))
  }

  const element = document.createElement(node.tag)
  const props = node.props ?? {}

  if (typeof props.class === 'string') element.className = props.class
  if (typeof props.style === 'string') element.style.cssText = props.style
  if (typeof props.title === 'string') element.title = props.title
  if (typeof props.id === 'string') {
    element.id = props.id
    element.setAttribute('id', props.id)
  }
  // 无障碍：属性面板的分类标签用 tablist/tab/tabpanel 语义，读屏与键盘
  // 行为都依赖这些属性。它们不是视觉样式，所以按原生属性写而不是塞 dataset。
  if (typeof props.role === 'string') element.setAttribute('role', props.role)
  // 无障碍名：图标/文字按钮的可见文本可能被截断或将来换成图标，读屏需要
  // 一份独立的、完整的名字。
  if (typeof props.ariaLabel === 'string') {
    element.setAttribute('aria-label', props.ariaLabel)
  }
  if (typeof props.ariaSelected === 'string') {
    element.setAttribute('aria-selected', props.ariaSelected)
  }
  if (typeof props.ariaControls === 'string') {
    element.setAttribute('aria-controls', props.ariaControls)
  }
  if (typeof props.ariaLabelledby === 'string') {
    element.setAttribute('aria-labelledby', props.ariaLabelledby)
  }
  if (typeof props.tabIndex === 'number') {
    element.tabIndex = props.tabIndex
    element.setAttribute('tabindex', String(props.tabIndex))
  }
  // 原生表单态：复选框的"已选/半选/禁用"直接来自文档，重绘即同步。
  if (typeof props.type === 'string') element.type = props.type
  // 原生表单值：`<option value>` 与 `<select value>` 都需要它。写入的是**值**
  // 不是文本，所以走属性而不是 textContent（选项显示名仍来自子文本节点）。
  if (typeof props.value === 'string' && 'value' in element) element.value = props.value
  if (props.checked !== undefined) element.checked = props.checked === true
  if (props.indeterminate !== undefined) element.indeterminate = props.indeterminate === true
  if (props.disabled !== undefined) element.disabled = props.disabled === true
  if (typeof props.onChange === 'function') {
    element.addEventListener('change', props.onChange)
  }
  if (props.dataset !== undefined && props.dataset !== null) {
    for (const [key, value] of Object.entries(props.dataset)) {
      element.dataset[key] = String(value)
    }
  }
  if (typeof props.onClick === 'function') {
    element.addEventListener('click', props.onClick)
  }
  if (typeof props.onKeyDown === 'function') {
    element.addEventListener('keydown', props.onKeyDown)
  }
  // 右键菜单：工况树用它展开"运行 / 删结果 / 删工况"。不提供 `onContextMenu`
  // 时按钮就只剩左键入口，而有些动作（删除）不该放在左键单击上。
  if (typeof props.onContextMenu === 'function') {
    element.addEventListener('contextmenu', props.onContextMenu)
  }

  for (const child of node.children ?? []) {
    if (child === null || child === undefined || child === false || child === '') continue
    element.append(renderDom(child, document))
  }
  if (typeof props.ref === 'function') props.ref(element)
  return element
}
