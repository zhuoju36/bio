/**
 * 设置分区 Node 单测用的**最小 `bio-ui` 替身**。
 *
 * 为什么不是 jsdom：仓库单测没有浏览器依赖，`bio-ui` 自己的原语测试也用
 * 最小 DOM 替身；这里只需要让「设置分区如何用原语」可测（事件、禁用、
 * 文本、card/body 结构），原语自身的视觉/焦点/无障碍由 bio-ui 测试与真机
 * 验收覆盖。
 *
 * 替身只实现设置分区真正调用的成员；缺 API 会以 TypeError 失败，而不是
 * 静默通过。
 */

export class TestElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase()
    this.className = ''
    this.ownText = ''
    this.children = []
    this.parentNode = null
    this.dataset = {}
    this.hidden = false
    this.disabled = false
    this.value = ''
    this.placeholder = ''
    this.maxLength = 0
    this.title = ''
    this.id = ''
    this.type = ''
    this.checked = false
    this.attributes = new Map()
    this.listeners = new Map()
    const element = this
    this.classList = {
      add(...tokens) {
        const set = new Set(element.className.split(/\s+/).filter(Boolean))
        for (const token of tokens) set.add(token)
        element.className = [...set].join(' ')
      },
      remove(...tokens) {
        const set = new Set(element.className.split(/\s+/).filter(Boolean))
        for (const token of tokens) set.delete(token)
        element.className = [...set].join(' ')
      },
      contains(token) {
        return element.className.split(/\s+/).includes(token)
      },
      toggle(token, force) {
        const shouldAdd = force ?? !this.contains(token)
        if (shouldAdd) this.add(token)
        else this.remove(token)
        return shouldAdd
      },
    }
  }

  get textContent() {
    return this.ownText + this.children.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    this.ownText = String(value)
    this.children = []
  }

  append(...nodes) {
    for (const node of nodes) {
      const child = typeof node === 'string' ? new TestText(node) : node
      child.parentNode = this
      this.children.push(child)
    }
  }

  remove() {
    if (this.parentNode === null) return
    const index = this.parentNode.children.indexOf(this)
    if (index >= 0) this.parentNode.children.splice(index, 1)
    this.parentNode = null
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value))
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name) {
    this.attributes.delete(name)
  }

  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type, handler) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((item) => item !== handler),
    )
  }

  dispatch(type) {
    for (const handler of [...(this.listeners.get(type) ?? [])]) {
      handler({ type, target: this, preventDefault() {} })
    }
  }
}

class TestText {
  constructor(text) {
    this.nodeType = 3
    this.text = String(text)
    this.parentNode = null
  }

  get textContent() {
    return this.text
  }
}

export class TestDocument {
  createElement(tagName) {
    return new TestElement(tagName)
  }
}

const handle = (element, update = () => {}, destroy = () => element.remove()) => ({
  element,
  update,
  destroy,
})

function el(tag, className = '', text = undefined) {
  const element = new TestElement(tag)
  if (className !== '') element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/**
 * 生成一整套原语替身；测试把 `{ doc, ui }` 交给 section.render。
 *
 * P155：设置分区也通过 `ui.confirm/prompt/alert` 走 bio-ui 的统一消息对话框。
 * 替身把每次确认的**请求对象**记到 `dialogs`（测试按 `message`/`tone` 断言），
 * `confirm: () => false` 可模拟"用户取消"。
 */
export function createSettingsTestUi(options = {}) {
  const doc = new TestDocument()
  const dialogs = []
  const confirm =
    typeof options.confirm === 'function'
      ? options.confirm
      : async (request) => {
          dialogs.push(request)
          return options.answer !== false
        }

  const Button = (props) => {
    const element = el('button', `bio-ui-btn${props.variant ? ` bio-ui-btn--${props.variant}` : ''}`)
    element.type = 'button'
    element.textContent = props.label
    element.disabled = props.disabled === true
    if (props.title !== undefined) element.title = props.title
    let state = { ...props }
    element.addEventListener('click', () => {
      if (element.disabled) return
      state.onClick?.()
    })
    return handle(
      element,
      (patch) => {
        state = { ...state, ...patch }
        if (patch.label !== undefined) element.textContent = patch.label
        if (patch.disabled !== undefined) element.disabled = patch.disabled
        if (patch.title !== undefined) element.title = patch.title
      },
      () => element.remove(),
    )
  }

  const StatusChip = (props) => {
    const element = el('span', `bio-ui-chip bio-ui-chip--${props.tone ?? 'muted'}`, props.text)
    let state = { ...props }
    return handle(element, (patch) => {
      state = { ...state, ...patch }
      if (patch.text !== undefined) element.textContent = patch.text
      if (patch.tone !== undefined) {
        for (const token of [...element.className.split(/\s+/)]) {
          if (token.startsWith('bio-ui-chip--')) element.classList.remove(token)
        }
        element.classList.add(`bio-ui-chip--${patch.tone}`)
      }
      if (patch.title !== undefined) element.title = patch.title ?? ''
    })
  }

  const Spacer = () => handle(el('span', 'bio-ui-spacer'))

  const Toolbar = (props) => {
    const element = el('div', `bio-ui-toolbar${props.align === 'end' ? ' bio-ui-toolbar--end' : ''}`)
    element.append(...(props.children ?? []))
    return handle(element, (patch) => {
      if (patch.children !== undefined) {
        element.children = []
        element.append(...patch.children)
      }
    })
  }

  const Card = (props) => {
    const element = el('div', 'bio-ui-card bio-ui-card--pad-md')
    const head = el('div', 'bio-ui-card-head')
    const title = el('h3', 'bio-ui-card-title', props.title ?? '')
    title.hidden = props.title === undefined
    head.append(title)
    const body = el('div', 'bio-ui-card-body')
    element.append(head, body)
    if (props.children !== undefined) body.append(...props.children)
    return {
      ...handle(
        element,
        (patch) => {
          if (patch.title !== undefined) {
            title.textContent = patch.title ?? ''
            title.hidden = (patch.title ?? '') === ''
          }
          if (patch.children !== undefined) {
            body.append(...patch.children)
          }
        },
        () => element.remove(),
      ),
      body,
    }
  }

  const Field = (props) => {
    const element = el('div', 'bio-ui-field')
    const label = el('label', 'bio-ui-field-label')
    const labelText = el('span', 'bio-ui-field-label-text', props.label)
    label.append(labelText)
    const controlSlot = el('div', 'bio-ui-field-control')
    if (props.control !== undefined) controlSlot.append(props.control)
    const hint = el('p', 'bio-ui-field-hint', props.hint ?? '')
    hint.hidden = props.hint === undefined
    element.append(label, controlSlot, hint)
    return handle(element)
  }

  const TextInput = (props) => {
    const element = el('div', 'bio-ui-input')
    const input = el('input', 'bio-ui-input-control')
    input.type = props.type ?? 'text'
    input.value = props.value ?? ''
    input.placeholder = props.placeholder ?? ''
    input.disabled = props.disabled === true
    if (props.ariaLabel !== undefined) input.setAttribute('aria-label', props.ariaLabel)
    let state = { ...props }
    input.addEventListener('input', () => state.onInput?.(input.value))
    input.addEventListener('change', () => state.onChange?.(input.value))
    element.append(input)
    return {
      element,
      input,
      update(patch) {
        state = { ...state, ...patch }
        if (patch.value !== undefined) input.value = patch.value ?? ''
        if (patch.placeholder !== undefined) input.placeholder = patch.placeholder ?? ''
        if (patch.disabled !== undefined) input.disabled = patch.disabled === true
      },
      destroy: () => element.remove(),
    }
  }

  const Select = (props) => {
    const element = el('select', 'bio-ui-select')
    element.value = props.value ?? ''
    let state = { ...props }
    const renderOptions = () => {
      element.children = []
      for (const option of state.options ?? []) {
        const item = el('option', '', option.label)
        item.value = option.value
        element.append(item)
      }
      element.value = state.value ?? ''
    }
    element.addEventListener('change', () => state.onChange?.(element.value))
    renderOptions()
    return {
      element,
      update(patch) {
        state = { ...state, ...patch }
        if (patch.options !== undefined || patch.value !== undefined) renderOptions()
        if (patch.disabled !== undefined) element.disabled = patch.disabled
      },
      destroy: () => element.remove(),
    }
  }

  const Checkbox = (props) => {
    const element = el('label', 'bio-ui-checkbox')
    const input = el('input', 'bio-ui-checkbox-input')
    input.type = 'checkbox'
    input.checked = props.checked === true
    input.disabled = props.disabled === true
    let state = { ...props }
    input.addEventListener('change', () => {
      state.checked = input.checked
      state.onChange?.(input.checked)
    })
    element.append(input)
    return {
      element,
      input,
      update(patch) {
        state = { ...state, ...patch }
        if (patch.checked !== undefined) input.checked = patch.checked
        if (patch.disabled !== undefined) input.disabled = patch.disabled
      },
      destroy: () => element.remove(),
    }
  }

  /**
   * 开关替身：与真实 `Switch` 同契约——**自己翻转** `aria-checked` 再回调
   * `onChange`，`update({checked})` 用于失败回写。
   */
  const Switch = (props) => {
    const element = el('button', 'bio-ui-switch')
    element.type = 'button'
    element.setAttribute('role', 'switch')
    element.setAttribute('aria-checked', props.checked === true ? 'true' : 'false')
    element.disabled = props.disabled === true
    let state = { ...props }
    const sync = () => element.setAttribute('aria-checked', state.checked === true ? 'true' : 'false')
    element.addEventListener('click', () => {
      if (element.disabled) return
      state.checked = state.checked !== true
      sync()
      state.onChange?.(state.checked)
    })
    return {
      element,
      update(patch) {
        state = { ...state, ...patch }
        if (patch.checked !== undefined) {
          state.checked = patch.checked
          sync()
        }
        if (patch.disabled !== undefined) element.disabled = patch.disabled
      },
      destroy: () => element.remove(),
    }
  }

  const FormRow = (props) => {
    const element = el('div', 'bio-ui-form-row')
    const textBlock = el('div', 'bio-ui-form-row-text')
    textBlock.append(el('label', 'bio-ui-form-row-label', props.label))
    if (props.hint !== undefined) textBlock.append(el('span', 'bio-ui-form-row-hint', props.hint))
    const controlSlot = el('div', 'bio-ui-form-row-control')
    if (props.control !== undefined) controlSlot.append(props.control)
    element.append(textBlock, controlSlot)
    return handle(element)
  }

  /** schema 表单替身：每个字段一个 input，`change` 时回调 onChange。 */
  const renderConfigForm = (host, schema, options) => {
    const fields = new Map()
    const status = el('p', 'bio-config-status')
    status.hidden = true
    for (const { key, field } of schema.fields) {
      const wrapper = el('div', 'bio-config-field')
      wrapper.append(el('span', 'bio-ui-field-label-text', field.label))
      let input
      if (field.kind === 'boolean') {
        input = el('input')
        input.type = 'checkbox'
        input.checked = options.values[key] === true
        input.addEventListener('change', () => options.onChange(key, input.checked))
      } else if (field.kind === 'select') {
        input = el('select')
        for (const option of field.values) {
          const item = el('option', '', option)
          item.value = option
          input.append(item)
        }
        input.value = String(options.values[key] ?? field.default)
        input.addEventListener('change', () => options.onChange(key, input.value))
      } else {
        input = el('input')
        input.type = field.secret === true ? 'password' : field.kind === 'number' ? 'number' : 'text'
        input.value = field.secret === true ? '' : String(options.values[key] ?? field.default)
        input.addEventListener('change', () =>
          options.onChange(key, field.kind === 'number' ? Number(input.value) : input.value),
        )
      }
      input.dataset.key = key
      wrapper.append(input)
      if (field.secret === true) {
        const chip = StatusChip({
          text: options.secrets?.[key] === true ? '已配置' : '未配置',
          tone: options.secrets?.[key] === true ? 'ok' : 'muted',
        })
        wrapper.append(chip.element)
        fields.set(key, { input, chip, field })
      } else {
        fields.set(key, { input, field })
      }
      host.append(wrapper)
    }
    host.append(status)
    return {
      update(values, secrets) {
        for (const [key, entry] of fields) {
          if (entry.field.secret === true) {
            entry.chip.update({
              text: secrets?.[key] === true ? '已配置' : '未配置',
              tone: secrets?.[key] === true ? 'ok' : 'muted',
            })
            continue
          }
          if (typeof values[key] === 'string' || typeof values[key] === 'number') {
            entry.input.value = String(values[key])
          } else if (typeof values[key] === 'boolean') {
            entry.input.checked = values[key]
          }
        }
      },
      setStatus(text, kind = 'info') {
        status.textContent = text
        status.hidden = text === ''
        status.className = `bio-config-status${kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : ''}`
      },
      dispose() {
        host.children = []
      },
    }
  }

  return {
    doc,
    dialogs,
    ui: {
      confirm,
      prompt: async () => null,
      alert: async () => {},
      Button,
      Card,
      Checkbox,
      Field,
      FormRow,
      Select,
      Spacer,
      StatusChip,
      Switch,
      TextInput,
      Toolbar,
      renderConfigForm,
    },
  }
}
