/**
 * 画布顶部居中的**短回声 toast**（`.bio-vtoast`）。
 *
 * ## 为什么需要它
 *
 * 结果视图（原始模型 / 变形 / 弯矩 / 剪力 / 轴力 / 扭矩 / 应力）与振型、阶次
 * 只是"切换成功"的回声：没有可取消的动作、不需要撤销，也不该长期占用画布
 * 顶部。它们原先借道 `prompt.js` 的 32px 满宽提示条（还带「取消 Esc」），
 * 视觉重量与"绘制命令"相同；用户裁决改成**顶部居中小 toast**，淡入淡出，
 * 靠近图例那一行，减少干扰。
 *
 * P7.13 把同一判据推广到所有**非操作性信息回执**：视图页命令（显示模式 / 缩放 /
 * 预设 / 工作平面）、显示开关、模型锁切换 / 自动锁、跨插件 `bio:struct-info`。
 * 它们都由 `index.js` 接到同一个 `createResultToast` 实例上——"哪条通道"只有
 * 一处决策，画布上也只有一种浮动回声。
 *
 * ## 时序（默认值即契约）
 *
 * `show()` → 立刻可见（opacity 1）→ 保持 `holdMs`（1200ms）→ 开始淡出
 * （opacity 0，由视口上的 `transition: opacity 180ms` 完成）→ 再过 `fadeMs`
 * （200ms）→ `display:none`。`fadeMs` 必须 ≥ CSS 过渡时长，否则会在透明度
 * 还没走完时把元素摘掉（看起来像闪一下）。
 *
 * 连续 `show()` **重置**计时并替换文本：不排队、不叠加——结果视图连点 5 次
 * 只应看到最后一条。空串 / 非字符串消息忽略，且**不打断**正在显示的旧消息。
 *
 * ## 注入式
 *
 * 定时器可注入（`timers.setTimeout / clearTimeout`），Node 单测用假 timer 断言
 * hold/fade 的顺序与次数；本模块不 import three、不 import i18n。
 *
 * ## 只填内容与时序
 *
 * 位置 / 尺寸 / 配色由视口写在 host 的 inline style 上（与 `prompt.js` 同一
 * 分工）：本模块只改 `textContent` / `display` / `opacity` / `dataset.state`。
 * 用户可控文本永远走 `textContent`，不存在注入路径。
 */

/**
 * 创建一个 toast 实例。
 *
 * @param {HTMLElement} host 视口里预留的 `.bio-vtoast` 容器（定位/外观由视口给）
 * @param {{
 *   holdMs?: number,
 *   fadeMs?: number,
 *   timers?: { setTimeout?: Function, clearTimeout?: Function },
 * }} [options]
 * @returns {{
 *   show: (message: string) => boolean,
 *   hide: () => void,
 *   destroy: () => void,
 *   readonly visible: boolean,
 * }}
 */
export function createToast(host, { holdMs = 1200, fadeMs = 200, timers } = {}) {
  if (
    host === null ||
    typeof host !== 'object' ||
    host.style === null ||
    typeof host.style !== 'object'
  ) {
    throw new Error('createToast requires a .bio-vtoast container (HTMLElement)')
  }

  const timerApi = timers !== null && typeof timers === 'object' ? timers : {}
  const setTimer =
    typeof timerApi.setTimeout === 'function'
      ? (callback, delay) => timerApi.setTimeout(callback, delay)
      : (callback, delay) => globalThis.setTimeout(callback, delay)
  const clearTimer =
    typeof timerApi.clearTimeout === 'function'
      ? (id) => timerApi.clearTimeout(id)
      : (id) => globalThis.clearTimeout(id)

  let destroyed = false
  /** 用户此时是否能在画面上看到它（淡出过程中仍算可见，隐藏后 false）。 */
  let shown = false
  /** 两个计时器句柄；`null` = 没有排队中的计时器（不能拿 0 当哨兵，浏览器 id 可能为 0）。 */
  let holdTimer = null
  let fadeTimer = null

  /** `dataset.state` 只作调试/验收入口（idle / shown / fading），不参与逻辑。 */
  const setState = (state) => {
    if (host.dataset !== undefined && host.dataset !== null) host.dataset.state = state
  }

  const clearTimers = () => {
    if (holdTimer !== null) {
      clearTimer(holdTimer)
      holdTimer = null
    }
    if (fadeTimer !== null) {
      clearTimer(fadeTimer)
      fadeTimer = null
    }
  }

  /** 立即回到不可见：display:none 是最终态，opacity 归零让下次淡入从 0 开始。 */
  const hideNow = () => {
    shown = false
    host.style.display = 'none'
    host.style.opacity = '0'
    setState('idle')
  }

  const show = (message) => {
    if (destroyed) return false
    // 空内容没有可读信息，也不能把正在显示的旧消息顶掉（忽略 ≠ 清空）。
    if (typeof message !== 'string' || message.trim() === '') return false

    // 连续 show：先撤掉上一轮的 hold/fade，再从这一条重新计时。
    clearTimers()
    host.textContent = message
    shown = true
    setState('shown')

    // display:none → block 与 opacity 0 → 1 若在同一次样式重算里提交，
    // 浏览器会跳过过渡（看起来是"突然出现"）。先读一次布局宽度，把
    // opacity 0 的初始态落地，再置 1 才会真的走 CSS transition。
    host.style.display = 'block'
    void host.offsetWidth
    host.style.opacity = '1'

    holdTimer = setTimer(() => {
      holdTimer = null
      if (destroyed) return
      // 淡出只改 opacity：DOM 留到 fadeMs 后再收起，CSS 过渡才看得见。
      host.style.opacity = '0'
      setState('fading')
      fadeTimer = setTimer(() => {
        fadeTimer = null
        if (destroyed) return
        hideNow()
      }, fadeMs)
    }, holdMs)
    return true
  }

  const hide = () => {
    if (destroyed) return
    clearTimers()
    hideNow()
  }

  const destroy = () => {
    if (destroyed) return
    destroyed = true
    clearTimers()
    host.textContent = ''
    hideNow()
  }

  const api = {
    show,
    hide,
    destroy,
    get visible() {
      return shown
    },
  }

  // 创建即隐藏：视口刚挂载时画布顶部不应先闪一下空 pill。
  hideNow()

  return api
}

/**
 * **非操作性信息回执**的反馈路由器：有视口 → 顶部 toast；没有视口 → 平台通知。
 *
 * 为什么抽成纯函数而不是写在 `index.js` 里：`index.js` import 了依赖 three 的
 * `viewport.js`，Node 里 import 不了；把"选择哪条反馈通道"的决策放在本模块，
 * 单测就能用替身分别断言 toast / notify 的调用。
 *
 * `toast(message)` 返回 boolean：视口未挂载或消息被 toast 忽略时为 false，
 * 这时才退回 `notify`，避免同一条回声响两遍（toast 一次、通知一次）。
 *
 * 使用者（P7.13 起统一）：结果视图 / 振型 / 阶次、视图页命令（显示模式 / 图层 /
 * 预设 / 缩放 / 工作平面）、显示开关、工作台的模型锁回执。**点画命令的下一步
 * 仍走 `prompt.js` 的提示条**，错误 / 警告仍走平台通知或对话框——它们都不经过
 * 这里。
 *
 * @param {{
 *   toast: (message: string) => boolean,
 *   notify?: (message: string) => void,
 * }} options
 * @returns {(message: string) => boolean} 是否由 toast 承接
 */
export function createResultToast({ toast, notify } = {}) {
  if (typeof toast !== 'function') {
    throw new Error('createResultToast requires viewportCommands.toast')
  }
  const fallback = typeof notify === 'function' ? notify : () => {}
  return (message) => {
    if (toast(message) === true) return true
    fallback(message)
    return false
  }
}
