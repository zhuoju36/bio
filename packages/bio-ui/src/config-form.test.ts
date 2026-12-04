
/**
 * `renderConfigForm` 的 DOM 测试（schema 派生 + P1b 原语迁移）。
 *
 * 仓库单测里没有浏览器，这里用最小 DOM 替身只实现表单真正用到的 API。
 * 重点钉住：
 *
 * 1. `secret: true` 渲染成密码框，且**永不回填值**（服务端不回传明文）；
 * 2. 占位文案由 `secrets` 表达"已配置 / 未配置"，不是猜测；
 * 3. 用户刚输入的新值不会被一次 `update()` 冲掉（保存别的字段时）；
 * 4. 字段容器/控件/状态 chip 用的是 bio-ui 原语：label[for] 关联、hint 的
 *    aria-describedby、TextInput 的显示/隐藏、disabled 传播、数字约束。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ConfigDescribe } from '@building-in-one/bio-core'

import { renderConfigForm } from './config-form.ts'

/* ── 最小 DOM 替身 ─────────────────────────────────────────── */

class StubStyle {
  private readonly properties = new Map<string, string>()

  setProperty(name: string, value: string): void {
    this.properties.set(name, String(value))
  }

  getPropertyValue(name: string): string {
    return this.properties.get(name) ?? ''
  }

  removeProperty(name: string): void {
    this.properties.delete(name)
  }
}

class StubClassList {
  private readonly element: StubElement

  constructor(element: StubElement) {
    this.element = element
  }

  private tokens(): string[] {
    return this.element.className.split(/\s+/).filter(Boolean)
  }

  contains(token: string): boolean {
    return this.tokens().includes(token)
  }

  add(...tokens: string[]): void {
    const set = new Set(this.tokens())
    for (const token of tokens) set.add(token)
    this.element.className = [...set].join(' ')
  }

  remove(...tokens: string[]): void {
    const set = new Set(this.tokens())
    for (const token of tokens) set.delete(token)
    this.element.className = [...set].join(' ')
  }

  toggle(token: string, force?: boolean): boolean {
    const shouldAdd = force ?? !this.contains(token)
    if (shouldAdd) this.add(token)
    else this.remove(token)
    return shouldAdd
  }
}

interface StubEvent {
  readonly type: string
  readonly target: unknown
  defaultPrevented: boolean
  readonly [key: string]: unknown
}

type Listener = (event: StubEvent) => void

class StubElement {
  readonly nodeType = 1
  readonly tagName: string
  readonly ownerDocument: StubDocument
  parentNode: StubElement | null = null
  childNodes: Array<StubElement | StubText> = []
  className = ''
  title = ''
  type = ''
  value = ''
  name = ''
  placeholder = ''
  checked = false
  readOnly = false
  selected = false
  disabled = false
  hidden = false
  min = ''
  max = ''
  step = ''
  tabIndex = 0
  id = ''
  readonly style = new StubStyle()
  readonly dataset: Record<string, string> = {}
  readonly classList: StubClassList
  private readonly attributes = new Map<string, string>()
  private readonly listeners = new Map<string, Listener[]>()
  private ownText = ''

  constructor(tagName: string, ownerDocument: StubDocument) {
    this.tagName = tagName.toUpperCase()
    this.ownerDocument = ownerDocument
    this.classList = new StubClassList(this)
  }

  get firstChild(): StubElement | StubText | null {
    return this.childNodes[0] ?? null
  }

  get textContent(): string {
    return this.ownText + this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.ownText = String(value)
    this.childNodes = []
  }

  appendChild(node: StubElement | StubText): void {
    this.append(node)
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  append(...nodes: Array<StubElement | StubText | string>): void {
    for (const node of nodes) {
      const child = typeof node === 'string' ? new StubText(node, this.ownerDocument) : node
      child.parentNode = this
      this.childNodes.push(child)
    }
  }

  remove(): void {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentNode = null
  }

  focus(): void {
    this.ownerDocument.activeElement = this
  }

  addEventListener(type: string, handler: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((item) => item !== handler),
    )
  }

  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length
  }

  dispatch(type: string, props: Record<string, unknown> = {}): StubEvent {
    const event: StubEvent = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true
      },
      ...props,
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event)
    return event
  }
}

class StubText {
  readonly nodeType = 3
  text: string
  parentNode: StubElement | null = null
  readonly ownerDocument: StubDocument

  constructor(text: string, ownerDocument: StubDocument) {
    this.text = text
    this.ownerDocument = ownerDocument
  }

  get textContent(): string {
    return this.text
  }

  remove(): void {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentNode = null
  }
}

class StubDocument {
  readonly head = new StubElement('head', this)
  readonly body = new StubElement('body', this)
  activeElement: StubElement | null = null
  readonly defaultView = null

  createElement(tagName: string): StubElement {
    return new StubElement(tagName, this)
  }

  getElementById(id: string): StubElement | null {
    const visit = (node: StubElement | StubText): StubElement | null => {
      if (node instanceof StubElement) {
        if (node.id === id) return node
        for (const child of node.childNodes) {
          const hit = visit(child)
          if (hit !== null) return hit
        }
      }
      return null
    }
    return visit(this.head)
  }
}



/** 递归收集替身元素。 */
function allElements(node: unknown): StubElement[] {
  const result: StubElement[] = []
  const visit = (current: StubElement | StubText): void => {
    if (current instanceof StubElement) {
      result.push(current)
      for (const child of current.childNodes) visit(child)
    }
  }
  visit(node as unknown as StubElement)
  return result
}

function byClass(node: unknown, className: string): StubElement[] {
  return allElements(node).filter((element) => element.classList.contains(className))
}

function byClassOne(node: unknown, className: string): StubElement | undefined {
  return byClass(node, className)[0]
}

function fieldByLabel(container: StubElement, label: string): StubElement {
  const field = byClass(container, 'bio-config-field').find((child) =>
    child.textContent.startsWith(label),
  )
  assert.ok(field, `应有字段「${label}」`)
  return field
}

function inputOf(container: StubElement, label: string): StubElement {
  const input = allElements(fieldByLabel(container, label)).find(
    (element) => element.tagName === 'INPUT',
  )
  assert.ok(input, `字段「${label}」应有输入控件`)
  return input
}

const SCHEMA: ConfigDescribe = {
  label: 'AI 助手',
  fields: [
    {
      key: 'provider',
      field: { kind: 'select', label: '服务商', default: 'deepseek', values: ['deepseek', 'kimi'] },
    },
    {
      key: 'model',
      field: { kind: 'string', label: '模型', default: '', description: '模型名，留空用默认' },
    },
    { key: 'apiKey', field: { kind: 'string', label: 'API Key', default: '', secret: true } },
  ],
}

function setup(options: {
  values?: Readonly<Record<string, unknown>>
  secrets?: Readonly<Record<string, boolean>>
  overridden?: ReadonlySet<string>
  disabled?: boolean
} = {}) {
  const document = new StubDocument()
  // renderConfigForm 走全局 document（与生产浏览器同一入口），测试装一份替身。
  ;(globalThis as unknown as { document: StubDocument }).document = document
  const container = document.createElement('div')
  const changes: { key: string; value: unknown }[] = []
  const handle = renderConfigForm(container as unknown as HTMLElement, SCHEMA, {
    values: options.values ?? { provider: 'deepseek', model: '', apiKey: '' },
    ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
    ...(options.overridden === undefined ? {} : { overridden: options.overridden }),
    ...(options.disabled === undefined ? {} : { disabled: options.disabled }),
    onChange: (key, value) => {
      changes.push({ key, value })
    },
  })
  return { document, container, handle, changes }
}

test('secret：渲染成密码框，未配置时占位「未配置」，不回填值', () => {
  const { container } = setup({ secrets: { apiKey: false } })
  const input = inputOf(container, 'API Key')
  assert.equal(input.type, 'password')
  assert.equal(input.value, '')
  assert.equal(input.placeholder, '未配置')
  assert.equal(input.getAttribute('autocomplete'), 'new-password')

  // 非敏感字符串仍是普通文本框
  assert.equal(inputOf(container, '模型').type, 'text')

  // 防御性：即使调用方误把明文塞进 values，敏感控件也不复制它
  const leaky = setup({ values: { provider: 'deepseek', model: '', apiKey: 'sk-must-not-render' } })
  assert.equal(inputOf(leaky.container, 'API Key').value, '')
  assert.ok(
    !leaky.container.textContent.includes('sk-must-not-render'),
    '明文不得出现在 DOM 文本里',
  )
})

test('secret：已配置时占位说明可替换，update 后占位与状态 chip 跟着变', () => {
  const { container, handle } = setup({ secrets: { apiKey: true } })
  const input = inputOf(container, 'API Key')
  assert.equal(input.placeholder, '已配置（不显示；输入新值可替换）')
  assert.equal(input.value, '')

  const label = byClassOne(fieldByLabel(container, 'API Key'), 'bio-ui-field-label')
  assert.ok(label !== undefined, 'Field 应渲染 label 行')
  const chip = allElements(label).find((element) => element.classList.contains('bio-ui-chip'))
  assert.ok(chip !== undefined, '敏感字段 label 行应有状态 chip')
  assert.equal(chip.textContent, '已配置')
  assert.ok(chip.classList.contains('bio-ui-chip--ok'))

  handle.update({ provider: 'kimi', model: '', apiKey: '' }, { apiKey: false })
  assert.equal(input.placeholder, '未配置')
  assert.equal(input.value, '')
  assert.equal(chip.textContent, '未配置')
  assert.ok(chip.classList.contains('bio-ui-chip--muted'))

  handle.update({ provider: 'deepseek', model: '', apiKey: '' }, { apiKey: true })
  assert.equal(input.placeholder, '已配置（不显示；输入新值可替换）')
  assert.equal(chip.textContent, '已配置')
})

test('secret：用户正在输入的新值不会被 update() 冲掉；change 事件把新值交给 onChange', () => {
  const { container, handle, changes } = setup({ secrets: { apiKey: true } })
  const input = inputOf(container, 'API Key')

  input.value = 'sk-new-key'
  input.dispatch('change')
  assert.deepEqual(changes, [{ key: 'apiKey', value: 'sk-new-key' }])

  // 保存后 / 别人改了别的字段：update 不能把用户刚敲的值清掉
  handle.update({ provider: 'kimi', model: 'demo', apiKey: '' }, { apiKey: true })
  assert.equal(input.value, 'sk-new-key')
  assert.equal(input.placeholder, '已配置（不显示；输入新值可替换）')
})

test('非敏感字段：update 会刷新值（焦点不在该输入框时）', () => {
  const { container, handle } = setup()
  const model = inputOf(container, '模型')
  assert.equal(model.value, '')

  handle.update({ provider: 'deepseek', model: 'deepseek-flash', apiKey: '' })
  assert.equal(model.value, 'deepseek-flash')
})

test('Field 关联：label[for] 指向控件，hint 写进 aria-describedby', () => {
  const { container } = setup()
  const modelField = fieldByLabel(container, '模型')
  const input = inputOf(container, '模型')
  const label = byClassOne(modelField, 'bio-ui-field-label')
  assert.ok(label !== undefined)
  assert.equal(label.getAttribute('for'), input.id, 'label[for] 必须指向真实 input')
  assert.notEqual(input.id, '', '自动生成稳定 id')

  const hint = byClassOne(modelField, 'bio-ui-field-hint')
  assert.ok(hint !== undefined)
  assert.equal(hint.textContent, '模型名，留空用默认')
  assert.equal(input.getAttribute('aria-describedby'), hint.id)

  // 下拉是原生 select，Field 关联同样落到它上面
  const provider = fieldByLabel(container, '服务商')
  const select = allElements(provider).find((element) => element.tagName === 'SELECT')
  assert.ok(select !== undefined)
  assert.equal(byClassOne(provider, 'bio-ui-field-label')?.getAttribute('for'), select.id)
})

test('twoColumn：label 置顶、密钥整行、短字段并排；显示切换只改输入类型', () => {
  const document = new StubDocument()
  ;(globalThis as unknown as { document: StubDocument }).document = document
  const container = document.createElement('div')
  const handle = renderConfigForm(container as unknown as HTMLElement, SCHEMA, {
    values: { provider: 'deepseek', model: '', apiKey: '' },
    secrets: { apiKey: true },
    twoColumn: true,
    onChange: () => {},
  })

  const grid = container.childNodes[0]
  assert.ok(grid instanceof StubElement)
  assert.equal(grid.className, 'bio-config-fields')
  const fields = grid.childNodes.filter(
    (child): child is StubElement =>
      child instanceof StubElement && child.className.startsWith('bio-config-field'),
  )
  assert.equal(fields.length, 3)
  const [providerField, modelField, secretField] = fields
  assert.ok(
    providerField instanceof StubElement &&
      modelField instanceof StubElement &&
      secretField instanceof StubElement,
  )
  assert.equal(providerField.className, 'bio-config-field', '服务商是短字段（半列）')
  assert.equal(modelField.className, 'bio-config-field', '模型是短字段（半列）')
  assert.equal(secretField.className, 'bio-config-field is-full', 'API Key 整行')

  // label 置顶：Field 的第一个子元素是标签行，控件在它后面；说明不会挤进标签行。
  const providerInner = providerField.childNodes[0]
  assert.ok(providerInner instanceof StubElement)
  const providerElement = providerInner as StubElement
  assert.equal(providerElement.className, 'bio-ui-field')
  assert.equal((providerElement.childNodes[0] as StubElement | undefined)?.className, 'bio-ui-field-label')
  assert.equal((providerElement.childNodes[1] as StubElement | undefined)?.className, 'bio-ui-field-control')
  assert.equal(providerField.textContent.startsWith('服务商'), true)

  const chip = allElements(secretField).find(
    (element) => element.classList.contains('bio-ui-chip') === true,
  )
  assert.ok(chip !== undefined, '敏感字段标签行应有状态 chip')
  assert.equal(chip.textContent, '已配置')

  const input = inputOf(container, 'API Key')
  assert.equal(input.type, 'password')
  const toggle = byClassOne(secretField, 'bio-ui-input-reveal')
  assert.ok(toggle !== undefined, 'TextInput(reveal) 应给出显示/隐藏按钮')
  assert.equal(toggle.textContent, '显示')
  toggle.dispatch('click')
  assert.equal(input.type, 'text', '「显示」切换只改 input.type，不回填明文')
  assert.equal(input.value, '')
  assert.equal(toggle.textContent, '隐藏')
  toggle.dispatch('click')
  assert.equal(input.type, 'password')

  handle.dispose()
  assert.equal(container.textContent, '')
})

test('boolean / select / number：按 schema 选控件，disabled 传播到全部控件', () => {
  const document = new StubDocument()
  ;(globalThis as unknown as { document: StubDocument }).document = document
  const container = document.createElement('div')
  const changes: { key: string; value: unknown }[] = []
  const schema: ConfigDescribe = {
    label: '结构提取',
    fields: [
      {
        key: 'material',
        field: { kind: 'select', label: '材料', default: 'C30', values: ['C30', 'C40'] },
      },
      { key: 'beamZ', field: { kind: 'number', label: '梁标高', default: 4, min: 0, max: 20, step: 0.5 } },
      { key: 'grid', field: { kind: 'boolean', label: '把轴网也算作梁', default: false } },
    ],
  }
  renderConfigForm(container as unknown as HTMLElement, schema, {
    values: { material: 'C30', beamZ: 4, grid: false },
    disabled: true,
    onChange: (key, value) => {
      changes.push({ key, value })
    },
  })

  const select = allElements(container).find((element) => element.tagName === 'SELECT')
  assert.ok(select !== undefined)
  assert.equal(select.disabled, true)

  const number = inputOf(container, '梁标高')
  assert.equal(number.type, 'number')
  assert.equal(number.min, '0')
  assert.equal(number.max, '20')
  assert.equal(number.step, '0.5')
  assert.equal(number.disabled, true)

  const checkbox = allElements(container).find(
    (element) => element.tagName === 'INPUT' && element.type === 'checkbox',
  )
  assert.ok(checkbox !== undefined, '布尔字段渲染成 Checkbox')
  assert.equal(checkbox.disabled, true)

  // 不依赖 disabled 的浏览器行为：直接改值再派发，事件仍然能回调（回调层
  // 的 disabled 语义由原语测试覆盖；这里只钉 schema 派生与值类型）。
  select.value = 'C40'
  select.dispatch('change')
  number.value = '6.5'
  number.dispatch('change')
  checkbox.checked = true
  checkbox.dispatch('change')
  assert.deepEqual(changes, [
    { key: 'material', value: 'C40' },
    { key: 'beamZ', value: 6.5 },
    { key: 'grid', value: true },
  ])
})

test('状态行：setStatus 显示在表单尾部，错误/成功用既有色调类', () => {
  const { container, handle } = setup()
  const status = byClassOne(container, 'bio-config-status')
  assert.ok(status !== undefined, '状态行应挂进表单容器')
  assert.equal(status.hidden, true, '空状态不占位')

  handle.setStatus('保存失败：只读', 'error')
  assert.equal(status.hidden, false)
  assert.equal(status.textContent, '保存失败：只读')
  assert.ok(status.classList.contains('is-error'))

  handle.setStatus('已生效', 'ok')
  assert.ok(status.classList.contains('is-ok'))

  handle.setStatus('')
  assert.equal(status.hidden, true)
})
