/**
 * `api.ui` 原语替身（P2c1 对话框测试用）。
 *
 * 客户端插件不 import bio-ui，只看宿主注入的 `api.ui` 契约。这个替身实现
 * 四个对话框真正用到的子集（Field/FormRow/TextInput/Select/Checkbox/Button/
 * Card/Section/StatusChip/Toolbar），并把每次创建记到 `calls`，这样测试可以
 * 断言"确实走了原语"而不依赖真实 CSS/DOM 能力。
 *
 * 与 `dom-stub.js` 一样，只实现插件用到的能力；插件一旦偷偷用了替身没有的
 * API，测试会以 TypeError 失败。
 */

function el(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className !== undefined && className !== '') node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function box(doc, tag, className) {
  const element = el(doc, tag, className)
  return element
}

export function createTestDialogUi(doc) {
  const calls = []
  const record = (name) => calls.push(name)
  const handle = (element, update, extra = {}) => ({
    element,
    update,
    destroy: () => element.remove(),
    ...extra,
  })

  const Button = (props = {}) => {
    record('Button')
    const element = box(doc, 'button', 'bio-ui-btn')
    element.type = 'button'
    const label = el(doc, 'span', 'bio-ui-btn-label', props.label ?? '')
    element.append(label)
    if (props.className !== undefined) element.className += ` ${props.className}`
    if (props.title !== undefined) element.title = props.title
    let onClick = props.onClick
    const listener = () => {
      if (element.disabled) return
      onClick?.()
    }
    element.disabled = props.disabled === true
    element.addEventListener('click', listener)
    return handle(element, (patch = {}) => {
      if (patch.label !== undefined) label.textContent = patch.label
      if (patch.disabled !== undefined) element.disabled = patch.disabled
      if (patch.loading !== undefined) element.disabled = patch.loading === true
      if (patch.title !== undefined) element.title = patch.title ?? ''
      if (patch.onClick !== undefined) onClick = patch.onClick
    })
  }

  const makeField = (props = {}, row = false) => {
    record(row ? 'FormRow' : 'Field')
    const element = box(doc, 'div', row ? 'bio-ui-form-row' : 'bio-ui-field')
    if (props.className !== undefined) element.className += ` ${props.className}`
    const label = el(doc, 'label', row ? 'bio-ui-form-row-label' : 'bio-ui-field-label', props.label ?? '')
    const hint = el(doc, 'span', row ? 'bio-ui-form-row-hint' : 'bio-ui-field-hint', props.hint ?? '')
    hint.hidden = props.hint === undefined || props.hint === ''
    const controlSlot = el(doc, 'div', row ? 'bio-ui-form-row-control' : 'bio-ui-field-control')
    if (props.control !== undefined && props.control !== null) controlSlot.append(props.control)
    for (const child of props.children ?? []) controlSlot.append(child)
    const error = el(doc, 'p', 'bio-ui-field-error', props.error ?? '')
    error.hidden = props.error === undefined || props.error === ''
    element.append(label, controlSlot, hint, error)
    return handle(
      element,
      (patch = {}) => {
        if (patch.label !== undefined) label.textContent = patch.label
        if (patch.hint !== undefined) {
          hint.textContent = patch.hint ?? ''
          hint.hidden = patch.hint === undefined || patch.hint === ''
        }
        if (patch.error !== undefined) {
          error.textContent = patch.error ?? ''
          error.hidden = patch.error === undefined || patch.error === ''
        }
        if (patch.children !== undefined || patch.control !== undefined) {
          controlSlot.replaceChildren()
          if (patch.control !== undefined && patch.control !== null) controlSlot.append(patch.control)
          for (const child of patch.children ?? []) controlSlot.append(child)
        }
      },
      { controlSlot },
    )
  }

  const TextInput = (props = {}) => {
    record('TextInput')
    const element = box(doc, 'div', 'bio-ui-input')
    const input = el(doc, 'input', 'bio-ui-input-control')
    input.type = props.type ?? 'text'
    input.value = props.value ?? ''
    if (props.placeholder !== undefined) input.placeholder = props.placeholder
    if (props.id !== undefined) input.id = props.id
    input.addEventListener('input', () => props.onInput?.(input.value))
    input.addEventListener('change', () => props.onChange?.(input.value))
    element.append(input)
    return handle(
      element,
      (patch = {}) => {
        if (patch.value !== undefined) input.value = patch.value ?? ''
        if (patch.placeholder !== undefined) input.placeholder = patch.placeholder ?? ''
        if (patch.disabled !== undefined) input.disabled = patch.disabled
        if (patch.invalid !== undefined) input.setAttribute('aria-invalid', patch.invalid ? 'true' : 'false')
        if (patch.onInput !== undefined) input.oninput = patch.onInput
      },
      { input },
    )
  }

  const Select = (props = {}) => {
    record('Select')
    const element = box(doc, 'select', 'bio-ui-select')
    if (props.className !== undefined) element.className += ` ${props.className}`
    let onChange = props.onChange
    const applyOptions = (options = []) => {
      element.replaceChildren()
      for (const item of options) {
        const option = el(doc, 'option', '', item.label)
        option.value = item.value
        if (item.disabled === true) option.disabled = true
        element.append(option)
      }
    }
    applyOptions(props.options ?? [])
    if (props.value !== undefined) element.value = props.value
    element.disabled = props.disabled === true
    element.addEventListener('change', () => onChange?.(element.value))
    return handle(element, (patch = {}) => {
      if (patch.options !== undefined) applyOptions(patch.options)
      if (patch.value !== undefined) element.value = patch.value ?? ''
      if (patch.disabled !== undefined) element.disabled = patch.disabled
      if (patch.invalid !== undefined) element.setAttribute('aria-invalid', patch.invalid ? 'true' : 'false')
      if (patch.onChange !== undefined) onChange = patch.onChange
    })
  }

  const Checkbox = (props = {}) => {
    record('Checkbox')
    const element = box(doc, 'label', 'bio-ui-checkbox')
    const input = el(doc, 'input', 'bio-ui-checkbox-input')
    input.type = 'checkbox'
    input.checked = props.checked === true
    if (props.id !== undefined) input.id = props.id
    const text = el(doc, 'span', 'bio-ui-checkbox-text', props.label ?? '')
    input.addEventListener('change', () => props.onChange?.(input.checked))
    element.append(input, text)
    return handle(
      element,
      (patch = {}) => {
        if (patch.checked !== undefined) input.checked = patch.checked
        if (patch.disabled !== undefined) input.disabled = patch.disabled
        if (patch.label !== undefined) text.textContent = patch.label
      },
      { input },
    )
  }

  const Card = (props = {}) => {
    record('Card')
    const element = box(doc, 'div', 'bio-ui-card')
    if (props.className !== undefined) element.className += ` ${props.className}`
    const title = el(doc, 'h3', 'bio-ui-card-title', props.title ?? '')
    title.hidden = props.title === undefined || props.title === ''
    const desc = el(doc, 'p', 'bio-ui-card-desc', props.description ?? '')
    desc.hidden = props.description === undefined || props.description === ''
    const head = el(doc, 'div', 'bio-ui-card-head')
    head.append(title, desc)
    head.hidden = title.hidden && desc.hidden
    const body = el(doc, 'div', 'bio-ui-card-body')
    for (const child of props.children ?? []) body.append(child)
    element.append(head, body)
    return handle(element, () => {}, { body })
  }

  const Section = (props = {}) => {
    record('Section')
    const element = box(doc, 'section', 'bio-ui-section')
    if (props.className !== undefined) element.className += ` ${props.className}`
    const title = el(doc, 'h2', 'bio-ui-section-title', props.title ?? '')
    const desc = el(doc, 'p', 'bio-ui-section-desc', props.description ?? '')
    desc.hidden = props.description === undefined || props.description === ''
    const head = el(doc, 'div', 'bio-ui-section-head')
    head.append(title, desc)
    const body = el(doc, 'div', 'bio-ui-section-body')
    for (const child of props.children ?? []) body.append(child)
    element.append(head, body)
    return handle(element, (patch = {}) => {
      if (patch.title !== undefined) title.textContent = patch.title
      if (patch.children !== undefined) {
        body.replaceChildren()
        for (const child of patch.children ?? []) body.append(child)
      }
    }, { body })
  }

  const StatusChip = (props = {}) => {
    record('StatusChip')
    const element = box(doc, 'span', `bio-ui-chip bio-ui-chip--${props.tone ?? 'muted'}`)
    if (props.className !== undefined) element.className += ` ${props.className}`
    const text = el(doc, 'span', 'bio-ui-chip-text', props.text ?? '')
    element.append(text)
    return handle(element, (patch = {}) => {
      if (patch.text !== undefined) text.textContent = patch.text
      if (patch.tone !== undefined) {
        element.className = `bio-ui-chip bio-ui-chip--${patch.tone}`
        if (props.className !== undefined) element.className += ` ${props.className}`
      }
    })
  }

  const Toolbar = (props = {}) => {
    record('Toolbar')
    const element = box(doc, 'div', 'bio-ui-toolbar')
    element.setAttribute('role', 'toolbar')
    for (const child of props.children ?? []) element.append(child)
    return handle(element, (patch = {}) => {
      if (patch.children !== undefined) {
        element.replaceChildren()
        for (const child of patch.children ?? []) element.append(child)
      }
    })
  }

  const IconButton = (props = {}) => {
    record('IconButton')
    const handleButton = Button({ ...props, label: props.icon ?? '' })
    return handleButton
  }

  const Switch = (props = {}) => {
    record('Switch')
    const element = box(doc, 'button', 'bio-ui-switch')
    element.type = 'button'
    return handle(element, () => {})
  }

  const Spacer = () => {
    record('Spacer')
    return handle(box(doc, 'span', 'bio-ui-spacer'), () => {})
  }

  return {
    calls,
    Button,
    IconButton,
    Field: (props = {}) => makeField(props, false),
    FormRow: (props = {}) => makeField(props, true),
    TextInput,
    Select,
    Checkbox,
    Card,
    Section,
    StatusChip,
    Toolbar,
    Switch,
    Spacer,
  }
}
