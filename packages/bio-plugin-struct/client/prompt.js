/**
 * 画布底部行的 **32px 状态提示条**组件（命令 HUD 是 `.bio-vprompt`，
 * 点画提示是 `.bio-vhint`）。
 *
 * ## 为什么要有它
 *
 * 用户的裁决是：**不做命令行输入**（底部已经有自然语言 AI 入口，两者混用会让
 * 用户分不清"在打字"还是"在点命令"），命令的下一步、已完成步骤、可选项和
 * 取消统一放在画布上的窄条里。所以它必须和底部带 `✦` 的 AI 条在视觉上
 * 明确不同：这里是深色窄条 + 左侧一个小图标，只有结构化文字与按钮。
 *
 * ## 同一份组件、两个实例
 *
 * 视口建两个互不相干的实例、都放在底部行：`.bio-vprompt` 承接命令/求解/错误，
 * `.bio-vhint` 承接**点画**的下一步/长度/取消。它们共享同一套状态渲染，
 * 但路由不同（`draw-hint.js`）——点画退出只收底部，不能把顶部的回执一起清掉。
 *
 * ## idle 态整体隐藏
 *
 * 用户裁决（2026-11-23）：画布上方只保留 HUD（结果状态那行），不要再常驻
 * "选择构件，或从功能区开始一个新命令"。所以 `idle()` 的 API 保留（调用方
 * 仍在用），但语义是**收起整条带**：`display:none` + 清空内容。只有
 * `command` / `busy` / `error` 才出现；`clear()` 与 `idle()` 等价。
 *
 * ## 它不做什么
 *
 * 本模块只负责"把状态画出来"，**不持有命令状态机**：
 *
 *  - `steps` 是命令自己维护的**已完成步骤**，这里只渲染成 `label value ✓` 的 chip；
 *  - `options` 是命令给出的可选操作，点哪个、做什么由调用方的回调决定；
 *  - `cancel` / `retry` 也只是回调——提示条不猜"取消"应该回退到哪一步。
 *
 * 这样同一个组件既能给"绘制构件"用，也能给"求解中"和"失败重试"用，
 * 而不会把任何建模逻辑漏进 UI 组件。
 *
 * ## 32px 是契约
 *
 * 视口把两个 host 都放到底部行（`flex:1 1 auto`、`height:32px`）。本模块
 * **只填内部**：绝不写 `host.style.cssText`，否则会把视口预留的定位一起冲掉。
 * 也不写 `width/height`：宽度由视口的外层 flex 决定，超长文案走 message
 * 的 `min-width:0` + ellipsis。
 *
 * ## 无 DOM 依赖
 *
 * 不 import 任何东西，浏览器里跑、Node 里用 DOM 替身也能测。图标用字符而不是
 * SVG：没有 `innerHTML`，用户可控文本永远走 `textContent`，不存在注入路径。
 */

import { t } from './i18n.js'

/** 提示条高度（px）。视口按这个高度在 HUD 下方预留位置。 */
export const PROMPT_BAR_HEIGHT = 32

/** 四种状态；未知状态按 `idle`（隐藏）处理（坏调用不能把界面里突然多出一条带子）。 */
export const PROMPT_STATES = Object.freeze(['idle', 'command', 'busy', 'error'])

/** 状态图标：左侧小图标，颜色随状态走。别用 emoji（不同平台宽度不一致）。 */
const STATE_ICON = Object.freeze({
  command: '▸',
  busy: '◐',
  error: '!',
})

/** 状态配色：深色窄条，和底部 AI 条的浅色 `✦` 输入区明显不同。 */
const STATE_STYLE = Object.freeze({
  command: { background: 'rgba(15,24,33,.96)', border: '#35506b', color: '#d8e2ec', accent: '#4cc2ff' },
  busy: { background: 'rgba(32,26,14,.96)', border: '#7a5a25', color: '#ffd9a0', accent: '#e0a23c' },
  error: { background: 'rgba(40,16,18,.96)', border: '#7a2f35', color: '#ffb4b8', accent: '#ff6b6b' },
})

const OPTION_STYLE =
  'height:22px;padding:0 8px;border:1px solid #33414e;border-radius:var(--bio-radius-md);' +
  'background:#16202b;color:#cfe0ee;font:11px ui-sans-serif,system-ui,sans-serif;' +
  'cursor:pointer;outline:none;flex:0 0 auto;'
const OPTION_DANGER_STYLE = 'border-color:#5c3438;background:#241417;color:#ffb4b8;'
const STEP_STYLE =
  'flex:0 0 auto;padding:0 6px;border:1px solid #2f3d4b;border-radius:var(--bio-radius-md);' +
  'background:rgba(22,32,43,.9);color:#9fb0c0;font-variant-numeric:tabular-nums;'

/**
 * 归一化消息：空串/非字符串不能让 command/busy/error 三条带子空着
 * （idle 是隐藏的，那条路径不会走到这里）。
 *
 * @param {unknown} value
 * @param {string} state
 * @returns {string}
 */
function normalizeMessage(value, state) {
  if (typeof value === 'string' && value.trim() !== '') return value
  if (state === 'command') return t('struct.auto.bb89cc2d96')
  if (state === 'busy') return t('struct.auto.88ee048c99')
  if (state === 'error') return t('struct.auto.e14f17d198')
  return ''
}

/**
 * 归一化步骤：`{label, value, done}`。
 *
 * `done` 缺省为 true——调用方传进来的 `steps` 约定就是"已完成步骤"；要显示
 * 尚未完成的步骤才显式传 `done: false`（这时不画 ✓）。
 *
 * @param {unknown} steps
 * @returns {{label: string, value: string, done: boolean}[]}
 */
function normalizeSteps(steps) {
  if (!Array.isArray(steps)) return []
  const result = []
  for (const step of steps) {
    if (step === null || typeof step !== 'object') continue
    const label = typeof step.label === 'string' ? step.label.trim() : ''
    if (label === '') continue
    const value =
      step.value === null || step.value === undefined ? '' : String(step.value)
    result.push({ label, value, done: step.done !== false })
  }
  return result
}

/**
 * 归一化可选项：`{label, onSelect, disabled, reason}`。
 *
 * 缺 `label` 的直接跳过（空按钮没有可点的地方）；缺 `onSelect` 的保留但禁用，
 * 并写明原因——"看起来能点却什么都不发生"比按钮灰掉更难排查。
 *
 * @param {unknown} options
 * @returns {{label: string, onSelect: Function|null, disabled: boolean, reason: string}[]}
 */
function normalizeOptions(options) {
  if (!Array.isArray(options)) return []
  const result = []
  for (const option of options) {
    if (option === null || typeof option !== 'object') continue
    const label = typeof option.label === 'string' ? option.label.trim() : ''
    if (label === '') continue
    const onSelect = typeof option.onSelect === 'function' ? option.onSelect : null
    const disabled = option.disabled === true || onSelect === null
    const reason =
      typeof option.reason === 'string' && option.reason.trim() !== ''
        ? option.reason.trim()
        : onSelect === null
          ? t('struct.auto.72768ff615')
          : ''
    result.push({ label, onSelect, disabled, reason })
  }
  return result
}

/** 把动作包一层：单个回调抛错不能让键盘/点击路径把整个提示条弄崩。 */
function guard(action) {
  return () => {
    try {
      action()
    } catch (error) {
      console.error('[bio-plugin-struct] 提示条操作失败', error)
    }
  }
}

/**
 * 创建一个提示条实例。
 *
 * @param {HTMLElement} host 视口里预留的 `.bio-vprompt` 容器（定位/高度由视口给）
 * @returns {{
 *   set: (spec: object) => object,
 *   idle: () => object,
 *   command: (message: string, options?: object) => object,
 *   busy: (message: string, options?: object) => object,
 *   error: (message: string, options?: object) => object,
 *   clear: () => object,
 *   destroy: () => object,
 *   readonly state: string,
 * }}
 */
export function createPromptBar(host) {
  if (host === null || typeof host !== 'object' || typeof host.append !== 'function') {
    throw new Error('createPromptBar 需要一个 .bio-vprompt 容器（HTMLElement）')
  }
  const doc = host.ownerDocument
  if (doc === null || typeof doc !== 'object' || typeof doc.createElement !== 'function') {
    throw new Error(t('struct.auto.b012ff536d'))
  }

  let destroyed = false
  let currentState = 'idle'
  /** 当前状态下 Esc / 取消按钮要执行的动作；null = 没有可取消的东西。 */
  let currentCancel = null

  // 只设置内部布局与外观，**不碰 position/top/left/right/height**：
  // 那些是视口给这条带子预留的位置（HUD 10px 起，提示条 48px 起）。
  // 初始就是 idle = 隐藏：创建后到第一条命令之前，画布上方不应多出一条空带子。
  host.style.display = 'none'
  host.style.alignItems = 'center'
  host.style.gap = '8px'
  host.style.padding = '0 8px'
  host.style.boxSizing = 'border-box'
  host.style.overflow = 'hidden'
  host.style.whiteSpace = 'nowrap'
  host.style.pointerEvents = 'auto'
  host.style.userSelect = 'none'
  host.style.borderRadius = 'var(--bio-radius-md)'
  host.style.font = '11px/1.5 ui-sans-serif,system-ui,sans-serif'

  const clear = () => {
    if (destroyed) return api
    host.replaceChildren()
    host.style.display = 'none'
    host.dataset.state = 'idle'
    currentState = 'idle'
    currentCancel = null
    return api
  }

  const destroy = () => {
    if (destroyed) return api
    destroyed = true
    doc.removeEventListener?.('keydown', onKeyDown)
    host.replaceChildren()
    host.style.display = 'none'
    currentCancel = null
    return api
  }

  /**
   * Esc = 取消当前命令。
   *
   * 不 `preventDefault` / 不 `stopPropagation`：视口自己也要用 Esc 取消选中，
   * 两件事不冲突——用户按一次 Esc，既退出命令也清掉选中，符合直觉。
   */
  function onKeyDown(event) {
    if (destroyed) return
    if (event === null || typeof event !== 'object' || event.key !== 'Escape') return
    if (typeof doc.querySelectorAll === 'function') {
      const dialogs = [...doc.querySelectorAll('.bio-vdraw-dialog')]
      if (dialogs.some((dialog) => dialog?.style?.display !== 'none')) return
    }
    if (typeof currentCancel !== 'function') return
    event.stopPropagation?.()
    try {
      currentCancel()
    } catch (error) {
      console.error('[bio-plugin-struct] 提示条取消失败', error)
    }
  }

  const makeButton = (label, action, options = {}) => {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = `bio-vprompt-option${options.danger === true ? ' is-danger' : ''}`
    button.textContent = label
    button.style.cssText = OPTION_STYLE + (options.danger === true ? OPTION_DANGER_STYLE : '')
    if (options.disabled === true) {
      button.disabled = true
      button.style.opacity = '0.5'
      button.style.cursor = 'not-allowed'
      if (typeof options.reason === 'string' && options.reason !== '') button.title = options.reason
    } else if (typeof options.reason === 'string' && options.reason !== '') {
      button.title = options.reason
    }
    if (action !== null && options.disabled !== true) {
      button.addEventListener('click', guard(action))
    }
    return button
  }

  const makeStepChip = (step) => {
    const chip = doc.createElement('span')
    chip.className = 'bio-vprompt-step'
    chip.style.cssText = STEP_STYLE
    chip.append(`${step.label} `)
    if (step.value !== '') {
      const value = doc.createElement('b')
      value.className = 'bio-vprompt-step-value'
      value.style.cssText = 'font-weight:600;color:#d8e2ec;'
      value.textContent = step.value
      chip.append(value)
    }
    if (step.done) {
      const done = doc.createElement('span')
      done.className = 'bio-vprompt-step-done'
      done.style.cssText = 'color:#6fd08c;margin-left:4px;'
      done.textContent = '✓'
      chip.append(' ', done)
    }
    return chip
  }

  const render = (spec) => {
    currentState = spec.state
    currentCancel = spec.cancel

    // idle = 整条带子收起（用户裁决：画布上方只留 HUD）。
    // 保留 dataset.state 方便调试/测试区分"隐藏中的 idle"与"从未初始化"。
    if (spec.state === 'idle') {
      host.replaceChildren()
      host.style.display = 'none'
      host.dataset.state = 'idle'
      host.setAttribute('role', 'status')
      host.setAttribute('aria-live', 'polite')
      return api
    }

    const palette = STATE_STYLE[spec.state] ?? STATE_STYLE.command

    host.dataset.state = spec.state
    host.setAttribute('role', spec.state === 'error' ? 'alert' : 'status')
    host.setAttribute('aria-live', spec.state === 'error' ? 'assertive' : 'polite')
    host.style.display = 'flex'
    host.style.background = palette.background
    host.style.border = `1px solid ${palette.border}`
    host.style.color = palette.color

    host.replaceChildren()

    const icon = doc.createElement('span')
    icon.className = 'bio-vprompt-icon'
    icon.setAttribute('aria-hidden', 'true')
    icon.style.cssText = `flex:0 0 auto;width:12px;text-align:center;font-weight:700;color:${palette.accent};`
    icon.textContent = STATE_ICON[spec.state] ?? STATE_ICON.command
    host.append(icon)

    const message = doc.createElement('span')
    message.className = 'bio-vprompt-message'
    // 消息可被压缩（长步骤提示不能把右侧按钮挤出画布），但保留完整 title 供悬停查看。
    message.style.cssText = 'flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;'
    message.textContent = spec.message
    message.title = spec.message
    host.append(message)

    for (const step of spec.steps) host.append(makeStepChip(step))

    if (spec.hint !== '') {
      const hint = doc.createElement('span')
      hint.className = 'bio-vprompt-hint'
      hint.style.cssText = 'flex:0 0 auto;color:#7d8b9a;'
      hint.textContent = spec.hint
      host.append(hint)
    }

    const spacer = doc.createElement('span')
    spacer.className = 'bio-vprompt-spacer'
    spacer.style.cssText = 'flex:1 1 auto;'
    host.append(spacer)

    for (const option of spec.options) {
      host.append(
        makeButton(option.label, option.onSelect, {
          disabled: option.disabled,
          reason: option.reason,
        }),
      )
    }

    if (spec.retry !== null) host.append(makeButton(t('struct.prompt.retry'), spec.retry))

    // command 态按需求始终提供「取消 Esc」；没有 cancel 回调时退化为收起提示条
    // （下一次命令会重新写回 idle，不会把带子永久留在空状态）。
    if (spec.state === 'command') {
      const cancel = spec.cancel ?? clear
      currentCancel = cancel
      host.append(makeButton(t('struct.prompt.cancel'), cancel, { danger: true }))
    } else if (spec.state === 'busy' && spec.cancel !== null) {
      host.append(makeButton(t('struct.auto.d1374e017e'), spec.cancel, { danger: true }))
    } else if (spec.state === 'error' && spec.cancel !== null) {
      host.append(makeButton(t('struct.auto.d1374e017e'), spec.cancel, { danger: true }))
    }

    return api
  }

  const set = (rawSpec) => {
    if (destroyed) return api
    const spec = rawSpec !== null && typeof rawSpec === 'object' ? rawSpec : {}

    let state = spec.state
    if (!PROMPT_STATES.includes(state)) {
      if (state !== undefined) {
        console.warn(
          `[bio-plugin-struct] 提示条状态未知：${String(state)}，已按 idle 处理`,
        )
      }
      state = 'idle'
    }

    return render({
      state,
      message: normalizeMessage(spec.message, state),
      steps: normalizeSteps(spec.steps),
      options: state === 'idle' ? [] : normalizeOptions(spec.options),
      hint: typeof spec.hint === 'string' && spec.hint.trim() !== '' ? spec.hint.trim() : '',
      // idle 没有"当前命令"，不能因为调用方多传一个 cancel 就让 Esc 触发它。
      cancel:
        state === 'idle'
          ? null
          : typeof spec.cancel === 'function'
            ? spec.cancel
            : null,
      retry: typeof spec.retry === 'function' ? spec.retry : null,
    })
  }

  /**
   * 回 idle：收起整条带子（清空内容 + `display:none`）。
   *
   * 签名保留无参形式；调用方早先传的"上下文文案"不再有显示位置，传了也被忽略。
   */
  const idle = () => set({ state: 'idle' })

  const command = (message, extra) => {
    const spec = extra !== null && typeof extra === 'object' ? extra : {}
    return set({
      state: 'command',
      message,
      steps: spec.steps,
      options: spec.options,
      hint: spec.hint,
      cancel: spec.cancel,
    })
  }

  const busy = (message, extra) => {
    const spec = extra !== null && typeof extra === 'object' ? extra : {}
    return set({ state: 'busy', message, cancel: spec.cancel })
  }

  const error = (message, extra) => {
    const spec = extra !== null && typeof extra === 'object' ? extra : {}
    return set({ state: 'error', message, retry: spec.retry, cancel: spec.cancel })
  }

  const api = {
    set,
    idle,
    command,
    busy,
    error,
    clear,
    destroy,
    get state() {
      return currentState
    },
  }

  doc.addEventListener?.('keydown', onKeyDown)

  return api
}
