/**
 * 组件原语的单测（P1a）。
 *
 * 用与 `dialog.test.ts` 同风格的**最小 DOM 替身**：只实现原语真正用到的
 * API（createElement / classList / 属性 / hidden / 表单字段 / 事件派发 /
 * remove），刻意不实现 innerHTML / querySelector——原语一旦悄悄用了替身
 * 没有的能力，测试会以 TypeError 失败，而不是等浏览器里才发现。
 *
 * 断言重点不是"节点长什么样"，而是 P1b 会依赖的三件事：
 *
 *  1. **行为**：点击/输入/切换回调是否只在该触发时触发（disabled/loading 不触发）；
 *  2. **更新语义**：`update()` 前后根节点是同一引用，只改必要属性；
 *  3. **清理**：`destroy()` 是否解绑监听、移除 DOM。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import {
  Button,
  Card,
  Checkbox,
  ColorInput,
  Field,
  FormGrid,
  FormRow,
  IconButton,
  NumberInput,
  SearchBox,
  Section,
  Select,
  Spacer,
  StatusChip,
  Switch,
  TextInput,
  Toolbar,
} from './primitives.ts'
import type { PrimitiveOptions } from './primitives.ts'
import { PRIMITIVES_STYLES } from './primitives-styles.ts'
import { t as translate } from './i18n.ts'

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
  private readonly listeners = new Map<string, Listener[]>()

  createElement(tagName: string): StubElement {
    return new StubElement(tagName, this)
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

  /** 文档级事件（tooltip 的 Esc 关闭挂在 document 上）。 */
  dispatch(type: string, props: Record<string, unknown> = {}): StubEvent {
    const event: StubEvent = {
      type,
      target: this.body,
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true
      },
      ...props,
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event)
    return event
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

/* ── 断言辅助 ─────────────────────────────────────────────── */

/** 把句柄上的 DOM 类型当替身用：替身实现了原语实际调用到的全部成员。 */
function stub(node: unknown): StubElement {
  return node as unknown as StubElement
}

function allElements(node: unknown): StubElement[] {
  const result: StubElement[] = []
  const visit = (current: StubElement | StubText): void => {
    if (current instanceof StubElement) {
      result.push(current)
      for (const child of current.childNodes) visit(child)
    }
  }
  visit(stub(node))
  return result
}

function byClass(node: unknown, className: string): StubElement[] {
  return allElements(node).filter((element) => element.classList.contains(className))
}

function byClassOne(node: unknown, className: string): StubElement | undefined {
  return byClass(node, className)[0]
}

/**
 * 把替身元素当 `HTMLElement` 传给原语参数。
 *
 * 替身实现了原语实际调用到的全部成员（见 StubElement 注释），这里的断言
 * 只是为了跨过 TS 的 DOM 类型表面——测试失败会表现为 TypeError，不会假通过。
 */
function asElement(node: StubElement): HTMLElement {
  return node as unknown as HTMLElement
}

function hasClass(node: unknown, className: string): boolean {
  return stub(node).classList.contains(className)
}

interface Harness {
  readonly doc: StubDocument
  readonly options: PrimitiveOptions
}

function createHarness(t: TestContext): Harness {
  const doc = new StubDocument()
  t.after(() => {
    // 清掉注入的原语样式，避免 ref count 跨测试累积（每个测试的文档是新的，
    // 其实不影响断言，但能顺带验证注入器在替身文档里也能被引用计数清空）。
    const style = doc.getElementById('bio-ui.primitives')
    style?.remove()
  })
  // 替身实现了原语实际调用到的全部成员，断言为 Document 是安全的。
  return { doc, options: { doc: doc as unknown as Document } }
}

function appendToBody(harness: Harness, ...elements: StubElement[]): void {
  for (const element of elements) harness.doc.body.append(element)
}

/* ── Button ───────────────────────────────────────────────── */

test('Button：默认 secondary/md，点击回调、变体与尺寸类名、type=button', (t) => {
  const harness = createHarness(t)
  let clicks = 0
  const button = Button({ label: '保存', onClick: () => (clicks += 1) }, harness.options)
  const root = stub(button.element)
  appendToBody(harness, root)

  assert.equal(root.tagName, 'BUTTON')
  assert.equal(root.type, 'button', '默认 type=button，避免误触发表单提交')
  assert.ok(hasClass(root, 'bio-ui-btn'))
  assert.ok(hasClass(root, 'bio-ui-btn--secondary'))
  assert.ok(hasClass(root, 'bio-ui-btn--md'))
  assert.equal(byClassOne(root, 'bio-ui-btn-label')?.textContent, '保存')

  root.dispatch('click')
  assert.equal(clicks, 1)
})

test('Button：disabled / loading 时点击不触发，loading 额外 aria-busy', (t) => {
  const harness = createHarness(t)
  let clicks = 0
  const button = Button({ label: '跑', onClick: () => (clicks += 1) }, harness.options)
  const root = stub(button.element)

  button.update({ disabled: true })
  assert.equal(root.disabled, true)
  root.dispatch('click')
  assert.equal(clicks, 0, 'disabled 时一次都不能触发')

  button.update({ disabled: false, loading: true })
  assert.equal(root.disabled, true, 'loading 也禁用（避免重复提交）')
  assert.equal(root.getAttribute('aria-busy'), 'true')
  assert.ok(hasClass(root, 'is-loading'))
  root.dispatch('click')
  assert.equal(clicks, 0)

  button.update({ loading: false })
  assert.equal(root.disabled, false)
  assert.equal(root.getAttribute('aria-busy'), null)
  assert.ok(!hasClass(root, 'is-loading'))
  root.dispatch('click')
  assert.equal(clicks, 1)
})

test('Button：update 只改必要属性，根节点与文字节点身份不变', (t) => {
  const harness = createHarness(t)
  const button = Button({ label: '旧' }, harness.options)
  const root = stub(button.element)
  const labelNode = byClassOne(root, 'bio-ui-btn-label')
  assert.ok(labelNode !== undefined)

  button.update({ label: '新', variant: 'primary', size: 'lg' })

  assert.equal(stub(button.element), root, '根节点不重建')
  assert.equal(byClassOne(root, 'bio-ui-btn-label'), labelNode, '文字节点不重建')
  assert.equal(labelNode.textContent, '新')
  assert.ok(hasClass(root, 'bio-ui-btn--primary'))
  assert.ok(!hasClass(root, 'bio-ui-btn--secondary'))
  assert.ok(hasClass(root, 'bio-ui-btn--lg'))
  assert.ok(!hasClass(root, 'bio-ui-btn--md'))
})

test('Button：destroy 移除 DOM 并解绑点击监听，重复调用安全', (t) => {
  const harness = createHarness(t)
  const button = Button({ label: '关' }, harness.options)
  const root = stub(button.element)
  appendToBody(harness, root)
  assert.equal(root.listenerCount('click'), 1)

  button.destroy()
  assert.equal(root.parentNode, null)
  assert.equal(root.listenerCount('click'), 0)

  button.destroy()
  assert.equal(root.listenerCount('click'), 0)
})

test('Button：键盘激活走原生 button，不重复绑定 keydown', (t) => {
  const harness = createHarness(t)
  const button = Button({ label: '键盘' }, harness.options)
  const root = stub(button.element)
  // Enter/Space 由浏览器对 <button> 的原生激活处理；如果原语再绑一次 keydown
  // 就会一次按键触发两次回调。这里断言"没有额外的 keydown 监听"。
  assert.equal(root.listenerCount('keydown'), 0)
  assert.equal(root.tagName, 'BUTTON')
})

test('IconButton：ariaLabel 必填，只渲染图标，update 同步 aria-label', (t) => {
  const harness = createHarness(t)
  assert.throws(
    () => IconButton({ icon: '⚙', ariaLabel: '' }, harness.options),
    TypeError,
  )
  assert.throws(
    () => IconButton({ icon: '', ariaLabel: '设置' }, harness.options),
    TypeError,
  )

  const button = IconButton({ icon: '⚙', ariaLabel: '设置' }, harness.options)
  const root = stub(button.element)
  assert.equal(root.getAttribute('aria-label'), '设置')
  assert.ok(hasClass(root, 'bio-ui-btn--icon'))
  assert.equal(byClassOne(root, 'bio-ui-btn-label'), undefined, '图标按钮没有文字节点')
  assert.equal(byClassOne(root, 'bio-ui-btn-icon')?.textContent, '⚙')

  button.update({ ariaLabel: '打开设置', icon: '✦' })
  assert.equal(root.getAttribute('aria-label'), '打开设置')
  assert.equal(byClassOne(root, 'bio-ui-btn-icon')?.textContent, '✦')

  assert.throws(() => button.update({ ariaLabel: '  ' }), TypeError)
})

/* ── Field ────────────────────────────────────────────────── */

test('Field：label for 指向控件，hint/error 通过 aria-describedby 关联', (t) => {
  const harness = createHarness(t)
  const input = harness.doc.createElement('input')
  input.id = 'name-input'
  const field = Field(
    { label: '名称', hint: '给构件起个名字', control: asElement(input) },
    harness.options,
  )
  const root = stub(field.element)
  const label = byClassOne(root, 'bio-ui-field-label')
  assert.equal(label?.getAttribute('for'), 'name-input')
  assert.equal(byClassOne(root, 'bio-ui-field-label-text')?.textContent, '名称')

  const hint = byClassOne(root, 'bio-ui-field-hint')
  assert.equal(hint?.hidden, false)
  assert.equal(hint?.textContent, '给构件起个名字')
  assert.equal(input.getAttribute('aria-describedby'), hint?.id)

  field.update({ error: '名称不能为空' })
  const error = byClassOne(root, 'bio-ui-field-error')
  assert.equal(error?.hidden, false)
  assert.equal(byClassOne(root, 'bio-ui-field-error-text')?.textContent, '名称不能为空')
  assert.equal(
    input.getAttribute('aria-describedby'),
    `${hint?.id} ${error?.id}`,
    'hint 与 error 都要被读到',
  )

  field.update({ hint: null, error: null })
  assert.equal(hint?.hidden, true)
  assert.equal(error?.hidden, true)
  assert.equal(input.getAttribute('aria-describedby'), null)
})

test('Field：更新 label/required 不重建节点，required 星号随状态显隐', (t) => {
  const harness = createHarness(t)
  const field = Field({ label: '跨度', required: true }, harness.options)
  const root = stub(field.element)
  const label = byClassOne(root, 'bio-ui-field-label')
  const labelText = byClassOne(root, 'bio-ui-field-label-text')
  const required = byClassOne(root, 'bio-ui-field-required')
  assert.ok(label !== undefined && labelText !== undefined && required !== undefined)
  assert.equal(required.hidden, false)

  field.update({ label: '跨度（m）', required: false })
  assert.equal(stub(field.element), root)
  assert.equal(byClassOne(root, 'bio-ui-field-label'), label)
  assert.equal(labelText.textContent, '跨度（m）')
  assert.equal(required.hidden, true)
})

test('Field：换控件时清掉旧控件的 aria-describedby，label 指向新控件', (t) => {
  const harness = createHarness(t)
  const first = harness.doc.createElement('input')
  first.id = 'first'
  const field = Field(
    { label: '截面', hint: '按材料过滤', control: asElement(first) },
    harness.options,
  )
  const second = harness.doc.createElement('input')
  second.id = 'second'

  field.update({ control: asElement(second) })

  assert.equal(first.getAttribute('aria-describedby'), null, '旧控件不能留悬挂引用')
  assert.ok(second.getAttribute('aria-describedby')?.includes('bio-ui-field-hint'))
  assert.equal(byClassOne(stub(field.element), 'bio-ui-field-label')?.getAttribute('for'), 'second')
  assert.equal(first.parentNode, null)
  assert.equal(second.parentNode, stub(field.controlSlot))
})

test('Field：control 是 TextInput 容器时，label/描述落到内部 input', (t) => {
  const harness = createHarness(t)
  const text = TextInput({ placeholder: '名称' }, harness.options)
  const field = Field(
    { label: '名称', hint: '说明', control: text.element },
    harness.options,
  )
  const root = stub(field.element)
  const label = byClassOne(root, 'bio-ui-field-label')
  const input = stub(text.input)
  const hint = byClassOne(root, 'bio-ui-field-hint')

  assert.ok(label !== undefined && hint !== undefined)
  assert.equal(input.id, label.getAttribute('for'), 'label for 指向内部 input，而不是外层容器')
  assert.equal(input.getAttribute('aria-describedby'), hint.id)
  assert.equal(
    stub(text.element).getAttribute('aria-describedby'),
    null,
    'aria-describedby 不应落在外层 div 上',
  )
})

test('className：附加类生效，但不能从 className 注入/删除 bio-ui 结构类', (t) => {
  const harness = createHarness(t)
  const button = Button({ label: 'x', className: 'demo-extra' }, harness.options)
  const root = stub(button.element)
  assert.ok(hasClass(root, 'demo-extra'))

  button.update({ className: 'bio-ui-btn demo-next' })
  assert.ok(hasClass(root, 'bio-ui-btn'), '结构类不能被 className 删掉')
  assert.ok(hasClass(root, 'demo-next'))
  assert.ok(!hasClass(root, 'demo-extra'))
  assert.ok(!hasClass(root, 'bio-ui-btn--primary'), '变体只能通过 variant 改')
})

test('Field：没有 id 的控件自动生成 id，保证 label 关联', (t) => {
  const harness = createHarness(t)
  const input = harness.doc.createElement('input')
  const field = Field({ label: '材料', control: asElement(input) }, harness.options)
  const forId = byClassOne(stub(field.element), 'bio-ui-field-label')?.getAttribute('for')
  assert.ok(forId !== null && forId !== undefined && forId !== '')
  assert.equal(input.id, forId)
})

test('Field：labelExtra 渲染在标签行，update 可替换且移除旧内容', (t) => {
  const harness = createHarness(t)
  const chip = StatusChip({ text: '已配置', tone: 'ok' }, harness.options)
  const field = Field({ label: 'API Key', labelExtra: chip.element }, harness.options)
  const root = stub(field.element)
  const label = byClassOne(root, 'bio-ui-field-label')
  assert.ok(label !== undefined)
  assert.equal(chip.element.parentNode, label, '附加内容与字段名同一行')

  const next = StatusChip({ text: '未配置', tone: 'muted' }, harness.options)
  field.update({ labelExtra: next.element })
  assert.equal(chip.element.parentNode, null, '旧附加内容必须移除')
  assert.equal(next.element.parentNode, label)
  assert.match(label.textContent, /API Key.*未配置/u)
})

/* ── TextInput ────────────────────────────────────────────── */

test('TextInput：输入/失焦回调带值，type/placeholder 生效', (t) => {
  const harness = createHarness(t)
  const values: string[] = []
  const changed: string[] = []
  const text = TextInput(
    {
      type: 'text',
      placeholder: '输入名称',
      value: '初始',
      onInput: (value) => values.push(value),
      onChange: (value) => changed.push(value),
    },
    harness.options,
  )
  const input = stub(text.input)
  assert.equal(input.tagName, 'INPUT')
  assert.equal(input.type, 'text')
  assert.equal(input.placeholder, '输入名称')
  assert.equal(input.value, '初始')

  input.value = '新值'
  input.dispatch('input')
  input.dispatch('change')
  assert.deepEqual(values, ['新值'])
  assert.deepEqual(changed, ['新值'])
})

test('TextInput：password 可见切换，update 不重建内部 input', (t) => {
  const harness = createHarness(t)
  const text = TextInput({ type: 'password', reveal: true, value: 'secret' }, harness.options)
  const root = stub(text.element)
  const input = stub(text.input)
  const reveal = byClassOne(root, 'bio-ui-input-reveal')
  assert.ok(reveal !== undefined, 'password + reveal 应有切换按钮')
  assert.ok(hasClass(root, 'has-reveal'))

  reveal.dispatch('click')
  assert.equal(input.type, 'text')
  assert.equal(reveal.textContent, '隐藏')

  reveal.dispatch('click')
  assert.equal(input.type, 'password')

  text.update({ value: 'x', invalid: true, disabled: true })
  assert.equal(stub(text.input), input, 'update 不重建 input')
  assert.equal(input.value, 'x')
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.ok(hasClass(root, 'is-invalid'))
  assert.equal(input.disabled, true)

  text.update({ type: 'text', invalid: false, disabled: false })
  assert.equal(byClassOne(root, 'bio-ui-input-reveal'), undefined, '非密码类型移除切换按钮')
  assert.equal(input.type, 'text')
  assert.equal(input.getAttribute('aria-invalid'), null)
})

test('TextInput：disabled 同时禁用密码可见切换按钮', (t) => {
  const harness = createHarness(t)
  const text = TextInput({ type: 'password', reveal: true, disabled: true }, harness.options)
  const reveal = byClassOne(stub(text.element), 'bio-ui-input-reveal')
  assert.ok(reveal !== undefined)
  assert.equal(reveal.disabled, true, '禁用输入时不能继续查看密钥')

  text.update({ disabled: false })
  assert.equal(reveal.disabled, false)
})

test('TextInput：destroy 解绑 input/change 监听并移除容器', (t) => {
  const harness = createHarness(t)
  const text = TextInput({ type: 'text' }, harness.options)
  const root = stub(text.element)
  const input = stub(text.input)
  appendToBody(harness, root)
  assert.equal(input.listenerCount('input'), 1)
  assert.equal(input.listenerCount('change'), 1)

  text.destroy()
  assert.equal(input.listenerCount('input'), 0)
  assert.equal(input.listenerCount('change'), 0)
  assert.equal(root.parentNode, null)
})

/* ── ColorInput ───────────────────────────────────────────── */

test('ColorInput：label 必填，初始值规范为小写，取色器/文本框共享颜色', (t) => {
  const harness = createHarness(t)
  assert.throws(() => ColorInput({ label: '   ' }, harness.options), /label 必填/)

  const changes: string[] = []
  const color = ColorInput(
    {
      label: '背景颜色',
      pickerLabel: '选择背景颜色',
      value: '#ABCDEF',
      onChange: (value) => changes.push(value),
    },
    harness.options,
  )
  const root = stub(color.element)
  const picker = stub(color.picker)
  const input = stub(color.input)
  const error = byClassOne(root, 'bio-ui-color-input-error')

  assert.equal(root.getAttribute('role'), 'group')
  assert.equal(root.getAttribute('aria-label'), '背景颜色')
  assert.equal(picker.type, 'color')
  assert.equal(picker.getAttribute('aria-label'), '选择背景颜色')
  assert.equal(input.getAttribute('aria-label'), '背景颜色')
  assert.equal(input.placeholder, '#RRGGBB')
  assert.equal(picker.value, '#abcdef', '取色器只接受小写 rrggbb')
  assert.equal(input.value, '#abcdef')
  assert.equal(error?.hidden, true)
  assert.equal(changes.length, 0, '构造本身不回调')

  assert.throws(
    () => color.update({ label: ' ' }),
    /label 不能为空/,
    'update 也不能把可读名称清空',
  )
})

test('ColorInput：非法草稿就地报错且不回调；合法输入与取色器回调小写值', (t) => {
  const harness = createHarness(t)
  const changes: string[] = []
  const rawInputs: string[] = []
  const color = ColorInput(
    {
      label: '背景颜色',
      onInput: (raw) => rawInputs.push(raw),
      onChange: (value) => changes.push(value),
    },
    harness.options,
  )
  const root = stub(color.element)
  const picker = stub(color.picker)
  const input = stub(color.input)
  const error = byClassOne(root, 'bio-ui-color-input-error')
  const errorText = byClassOne(root, 'bio-ui-color-input-error-text')

  // 非法草稿：只报原始输入，不通过 onChange 落库。
  input.value = 'nope'
  input.dispatch('input')
  assert.deepEqual(changes, [])
  assert.deepEqual(rawInputs, ['nope'])
  assert.equal(error?.hidden, false)
  assert.equal(errorText?.textContent, translate('bio-ui.color-input.invalid'))
  assert.equal(input.getAttribute('aria-invalid'), 'true')

  // 合法输入：规范成小写再回调，错误收起。
  input.value = '#12AB34'
  input.dispatch('input')
  assert.deepEqual(changes, ['#12ab34'])
  assert.equal(error?.hidden, true)
  assert.equal(input.getAttribute('aria-invalid'), null)

  // 同一个值重复输入不重复回调。
  input.dispatch('input')
  assert.deepEqual(changes, ['#12ab34'])

  // 取色器：input / change 都触发；change 重复同值不重复回调。
  picker.value = '#00FF00'
  picker.dispatch('input')
  picker.dispatch('change')
  assert.deepEqual(changes, ['#12ab34', '#00ff00'])
  assert.equal(input.value, '#00ff00', '取色器改色同步文本框')
})

test('ColorInput：disabled 同时禁用取色器与文本框；update 清错/换值；destroy 清理', (t) => {
  const harness = createHarness(t)
  const changes: string[] = []
  const color = ColorInput(
    {
      label: '背景颜色',
      value: '#AABBCC',
      invalidMessage: '自定义错误',
      disabled: true,
      onChange: (value) => changes.push(value),
    },
    harness.options,
  )
  const root = stub(color.element)
  const picker = stub(color.picker)
  const input = stub(color.input)
  const error = byClassOne(root, 'bio-ui-color-input-error')
  const errorText = byClassOne(root, 'bio-ui-color-input-error-text')

  assert.equal(picker.disabled, true)
  assert.equal(input.disabled, true)
  assert.equal(picker.value, '#aabbcc')

  // 程序化派发也不能绕过 disabled。
  input.value = '#ffffff'
  input.dispatch('input')
  picker.value = '#ffffff'
  picker.dispatch('input')
  assert.deepEqual(changes, [])

  color.update({
    label: '新名称',
    pickerLabel: '新取色器',
    hexLabel: '新十六进制',
    disabled: false,
    invalidMessage: '自定义错误',
  })
  assert.equal(root.getAttribute('aria-label'), '新名称')
  assert.equal(picker.getAttribute('aria-label'), '新取色器')
  assert.equal(input.getAttribute('aria-label'), '新十六进制')
  assert.equal(picker.disabled, false)
  assert.equal(input.disabled, false)

  // 非法时用调用方给的错误文案。
  input.value = 'zzz'
  input.dispatch('input')
  assert.equal(error?.hidden, false)
  assert.equal(errorText?.textContent, '自定义错误')

  // 显式 value 覆盖非法草稿并清错。
  color.update({ value: '#AABBCC' })
  assert.equal(input.value, '#aabbcc')
  assert.equal(error?.hidden, true)
  assert.equal(input.getAttribute('aria-invalid'), null)

  appendToBody(harness, root)
  color.destroy()
  assert.equal(picker.listenerCount('input'), 0)
  assert.equal(picker.listenerCount('change'), 0)
  assert.equal(input.listenerCount('input'), 0)
  assert.equal(root.parentNode, null)
})

/* ── Select ───────────────────────────────────────────────── */

test('Select：渲染 placeholder/options，change 回调带当前值', (t) => {
  const harness = createHarness(t)
  const changed: string[] = []
  const select = Select(
    {
      placeholder: '请选择',
      options: [
        { value: 'c30', label: 'C30' },
        { value: 'c40', label: 'C40', disabled: true },
      ],
      onChange: (value) => changed.push(value),
    },
    harness.options,
  )
  const root = stub(select.element)
  assert.equal(root.tagName, 'SELECT')
  const options = allElements(root).filter((element) => element.tagName === 'OPTION')
  assert.equal(options.length, 3)
  assert.equal(options[0]?.textContent, '请选择')
  assert.equal(options[0]?.disabled, true)
  assert.equal(options[2]?.textContent, 'C40')
  assert.equal(options[2]?.disabled, true)

  root.value = 'c40'
  root.dispatch('change')
  assert.deepEqual(changed, ['c40'])
})

test('Select：update value 不重建 options；换 options 数组才重建', (t) => {
  const harness = createHarness(t)
  const select = Select(
    {
      value: 'a',
      options: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
      ],
    },
    harness.options,
  )
  const root = stub(select.element)
  const firstOption = allElements(root).find((element) => element.tagName === 'OPTION')

  select.update({ value: 'b' })
  assert.equal(root.value, 'b')
  assert.equal(allElements(root).find((element) => element.tagName === 'OPTION'), firstOption)

  select.update({ options: [{ value: 'x', label: 'X' }], invalid: true })
  assert.equal(allElements(root).filter((element) => element.tagName === 'OPTION').length, 1)
  assert.equal(root.getAttribute('aria-invalid'), 'true')
  assert.ok(hasClass(root, 'is-invalid'))
})

/* ── Checkbox / Switch ────────────────────────────────────── */

test('Checkbox：自定义 16×16，label 包裹 input，change 回调带勾选状态', (t) => {
  const harness = createHarness(t)
  const changes: boolean[] = []
  const checkbox = Checkbox(
    { label: '参与分析', onChange: (checked) => changes.push(checked) },
    harness.options,
  )
  const root = stub(checkbox.element)
  const input = stub(checkbox.input)
  assert.equal(root.tagName, 'LABEL')
  assert.equal(input.tagName, 'INPUT')
  assert.equal(input.type, 'checkbox')
  assert.ok(hasClass(root, 'bio-ui-checkbox'))
  assert.equal(byClassOne(root, 'bio-ui-checkbox-text')?.textContent, '参与分析')

  input.checked = true
  input.dispatch('change')
  assert.deepEqual(changes, [true])
  assert.equal(checkbox.input.checked, true)

  checkbox.update({ checked: false, label: '不参与', disabled: true })
  assert.equal(input.checked, false)
  assert.equal(byClassOne(root, 'bio-ui-checkbox-text')?.textContent, '不参与')
  assert.equal(input.disabled, true)
  assert.ok(hasClass(root, 'is-disabled'))
})

test('Switch：role=switch + aria-checked，点击自行翻转并回调，disabled 不响应', (t) => {
  const harness = createHarness(t)
  const changes: boolean[] = []
  const toggle = Switch(
    { label: '显示网格', onChange: (checked) => changes.push(checked) },
    harness.options,
  )
  const root = stub(toggle.element)
  assert.equal(root.tagName, 'BUTTON')
  assert.equal(root.getAttribute('role'), 'switch')
  assert.equal(root.getAttribute('aria-checked'), 'false')
  assert.equal(byClassOne(root, 'bio-ui-switch-text')?.textContent, '显示网格')

  root.dispatch('click')
  assert.equal(root.getAttribute('aria-checked'), 'true')
  assert.deepEqual(changes, [true])

  root.dispatch('click')
  assert.equal(root.getAttribute('aria-checked'), 'false')
  assert.deepEqual(changes, [true, false])

  toggle.update({ disabled: true })
  root.dispatch('click')
  assert.deepEqual(changes, [true, false], 'disabled 时不再回调')
  assert.equal(root.disabled, true)

  toggle.update({ checked: true, disabled: false })
  assert.equal(root.getAttribute('aria-checked'), 'true')
})

/* ── Card / Section ───────────────────────────────────────── */

test('Card：标题/描述/操作区结构，update 不重建根节点，body 可追加', (t) => {
  const harness = createHarness(t)
  const action = Button({ label: '编辑' }, harness.options)
  const card = Card(
    { title: '材料', description: 'C30 混凝土', actions: action.element },
    harness.options,
  )
  const root = stub(card.element)
  assert.ok(hasClass(root, 'bio-ui-card'))
  assert.ok(hasClass(root, 'bio-ui-card--pad-md'))
  assert.equal(byClassOne(root, 'bio-ui-card-title')?.textContent, '材料')
  assert.equal(byClassOne(root, 'bio-ui-card-desc')?.textContent, 'C30 混凝土')
  assert.equal(byClassOne(root, 'bio-ui-card-actions')?.childNodes.length, 1)

  const extra = harness.doc.createElement('div')
  stub(card.body).append(extra)
  assert.equal(stub(card.body).childNodes.length, 1)

  card.update({ title: '截面', padding: 'sm', actions: null })
  assert.equal(stub(card.element), root)
  assert.equal(byClassOne(root, 'bio-ui-card-title')?.textContent, '截面')
  assert.ok(hasClass(root, 'bio-ui-card--pad-sm'))
  assert.ok(!hasClass(root, 'bio-ui-card--pad-md'))
  assert.equal(byClassOne(root, 'bio-ui-card-actions')?.childNodes.length, 0)

  card.update({ title: null, description: null })
  assert.equal(byClassOne(root, 'bio-ui-card-head')?.hidden, true, '没有标题/描述/操作时整行隐藏')
})

test('Section：标题 + 描述 + 内容，空内容容器独立于头部', (t) => {
  const harness = createHarness(t)
  const field = Field({ label: '跨度' }, harness.options)
  const section = Section(
    { title: '模型', description: '单位与默认值', children: field.element },
    harness.options,
  )
  const root = stub(section.element)
  assert.equal(root.tagName, 'SECTION')
  assert.equal(byClassOne(root, 'bio-ui-section-title')?.textContent, '模型')
  assert.equal(byClassOne(root, 'bio-ui-section-desc')?.textContent, '单位与默认值')
  assert.equal(byClassOne(root, 'bio-ui-section-body')?.childNodes.length, 1)

  section.update({ description: null })
  const desc = byClassOne(root, 'bio-ui-section-desc')
  assert.equal(desc?.hidden, true)
  assert.equal(desc?.textContent, '')
})

test('Section：compact 只收紧标题到正文间距，update 可切换', (t) => {
  const harness = createHarness(t)
  const section = Section({ title: '分组', density: 'compact' }, harness.options)
  const root = stub(section.element)
  assert.ok(hasClass(root, 'bio-ui-section--compact'))

  section.update({ density: 'default' })
  assert.ok(!hasClass(root, 'bio-ui-section--compact'))
  section.update({ density: 'compact' })
  assert.ok(hasClass(root, 'bio-ui-section--compact'))
  assert.match(
    PRIMITIVES_STYLES,
    /\.bio-ui-section--compact \{[^}]*gap: var\(--bio-space-2\);/,
  )
})

test('FormGrid：列数与标签宽写 CSS 变量，compact 是变体类，children 可替换', (t) => {
  const harness = createHarness(t)
  const first = asElement(harness.doc.createElement('div'))
  const second = asElement(harness.doc.createElement('div'))
  const grid = FormGrid(
    { columns: 3, density: 'compact', labelWidth: 88, children: [first] },
    harness.options,
  )
  const root = stub(grid.element)
  assert.ok(hasClass(root, 'bio-ui-form-grid'))
  assert.ok(hasClass(root, 'bio-ui-form-grid--compact'))
  assert.equal(root.style.getPropertyValue('--bio-form-grid-columns'), '3')
  assert.equal(root.style.getPropertyValue('--bio-form-grid-label-width'), '88px')
  assert.equal(root.childNodes.length, 1)

  grid.update({ columns: 1, density: 'default', labelWidth: null, children: [second, first] })
  assert.ok(!hasClass(root, 'bio-ui-form-grid--compact'))
  assert.equal(root.style.getPropertyValue('--bio-form-grid-columns'), '1')
  assert.equal(root.style.getPropertyValue('--bio-form-grid-label-width'), '')
  assert.equal(root.childNodes.length, 2)

  assert.match(
    PRIMITIVES_STYLES,
    /\.bio-ui-form-grid--compact > \.bio-ui-form-row \{[^}]*min-height: var\(--bio-control-sm\);/,
  )
  assert.match(PRIMITIVES_STYLES, /var\(--bio-form-grid-label-width, auto\)/)
  assert.ok(
    !/\.bio-ui-form-grid--compact[^{]*\{[^}]*88px/.test(PRIMITIVES_STYLES),
    '标签列宽由调用方传，组件样式不能写死 88px',
  )
})

/* ── StatusChip ───────────────────────────────────────────── */

test('StatusChip：tone 换成类名、text/icon 可更新，tone 不做结构切换', (t) => {
  const harness = createHarness(t)
  const chip = StatusChip({ text: '已求解', tone: 'ok', icon: '✓' }, harness.options)
  const root = stub(chip.element)
  assert.ok(hasClass(root, 'bio-ui-chip'))
  assert.ok(hasClass(root, 'bio-ui-chip--ok'))
  assert.equal(byClassOne(root, 'bio-ui-chip-text')?.textContent, '已求解')
  assert.equal(byClassOne(root, 'bio-ui-chip-icon')?.textContent, '✓')

  chip.update({ tone: 'error', text: '求解失败', icon: null, title: '查看日志' })
  assert.ok(hasClass(root, 'bio-ui-chip--error'))
  assert.ok(!hasClass(root, 'bio-ui-chip--ok'))
  assert.equal(byClassOne(root, 'bio-ui-chip-text')?.textContent, '求解失败')
  assert.equal(byClassOne(root, 'bio-ui-chip-icon')?.hidden, true)
  assert.equal(root.getAttribute('title'), '查看日志')
})

/* ── FormRow ──────────────────────────────────────────────── */

test('FormRow：横向布局类名，label 关联与 hint 描述，控件在右侧槽位', (t) => {
  const harness = createHarness(t)
  const select = Select({
    options: [{ value: 'mm', label: 'mm' }],
  }, harness.options)
  const row = FormRow(
    { label: '默认单位', hint: '影响输入框的工程单位换算', control: select.element },
    harness.options,
  )
  const root = stub(row.element)
  assert.ok(hasClass(root, 'bio-ui-form-row'))
  assert.ok(byClassOne(root, 'bio-ui-form-row-text') !== undefined)
  assert.ok(byClassOne(root, 'bio-ui-form-row-control') !== undefined)
  const forId = byClassOne(root, 'bio-ui-form-row-label')?.getAttribute('for')
  assert.ok(forId !== undefined && forId !== null && forId !== '')
  assert.equal(stub(select.element).id, forId)

  const hint = byClassOne(root, 'bio-ui-form-row-hint')
  assert.equal(hint?.hidden, false)
  assert.equal(stub(select.element).getAttribute('aria-describedby'), hint?.id)

  row.update({ hint: null, disabled: true })
  assert.equal(hint?.hidden, true)
  assert.equal(stub(select.element).getAttribute('aria-describedby'), null)
  assert.ok(hasClass(root, 'is-disabled'))
})

/* ── Toolbar / Spacer ─────────────────────────────────────── */

test('Toolbar：role=toolbar、align=end 类名、children 整体替换', (t) => {
  const harness = createHarness(t)
  const save = Button({ label: '保存' }, harness.options)
  const cancel = Button({ label: '取消' }, harness.options)
  const toolbar = Toolbar(
    { ariaLabel: '操作', align: 'end', children: [save.element, cancel.element] },
    harness.options,
  )
  const root = stub(toolbar.element)
  assert.equal(root.getAttribute('role'), 'toolbar')
  assert.equal(root.getAttribute('aria-label'), '操作')
  assert.ok(hasClass(root, 'bio-ui-toolbar--end'))
  assert.equal(root.childNodes.length, 2)

  toolbar.update({ align: 'start', children: [save.element] })
  assert.ok(!hasClass(root, 'bio-ui-toolbar--end'))
  assert.equal(root.childNodes.length, 1)
})

test('Spacer：flex 占位、aria-hidden、destroy 移除', (t) => {
  const harness = createHarness(t)
  const spacer = Spacer({}, harness.options)
  const root = stub(spacer.element)
  appendToBody(harness, root)
  assert.ok(hasClass(root, 'bio-ui-spacer'))
  assert.equal(root.getAttribute('aria-hidden'), 'true')
  spacer.destroy()
  assert.equal(root.parentNode, null)
})

/* ── 样式注入 / 无 DOM 环境 ───────────────────────────────── */

test('原语共用一份样式：同文档只注入一个 bio-ui.primitives', (t) => {
  const harness = createHarness(t)
  Button({ label: 'A' }, harness.options)
  TextInput({}, harness.options)
  StatusChip({ text: 'B' }, harness.options)
  const styles = harness.doc.head.childNodes.filter(
    (node) => node instanceof StubElement && node.id === 'bio-ui.primitives',
  )
  assert.equal(styles.length, 1)
  assert.match(PRIMITIVES_STYLES, /var\(--bio-/)
})

test('原语在没有 DOM 时抛出可操作错误，而不是静默半装配', (t) => {
  const globalRecord = globalThis as { document?: Document }
  const original = globalRecord.document
  delete globalRecord.document
  t.after(() => {
    if (original !== undefined) globalRecord.document = original
  })
  assert.throws(() => Button({ label: 'x' }), /需要 Document/)
})

test('SearchBox（A7）：destroy 幂等，重复销毁不误删别人的样式引用', () => {
  const doc = new StubDocument()
  const a = SearchBox({ ariaLabel: '搜索 A' }, { doc: doc as unknown as Document })
  doc.body.append(stub(a.element))
  const b = SearchBox({ ariaLabel: '搜索 B', value: '荷载' }, { doc: doc as unknown as Document })
  doc.body.append(stub(b.element))
  assert.ok(doc.getElementById('bio-ui.primitives') !== null, '样式已注入')
  a.destroy()
  a.destroy()
  a.destroy()
  assert.ok(
    doc.getElementById('bio-ui.primitives') !== null,
    '重复销毁 A 不能把 B 还在用的样式摘掉',
  )
  assert.equal(b.value, '荷载', 'B 仍然可用')
  b.destroy()
  assert.equal(doc.getElementById('bio-ui.primitives'), null, '最后一个实例释放才移除样式')
})


/* ── 行内字段 / 「?」说明 / 显式宽度（UI 七条原则） ─────────── */

test('Field inline：标签与控件同一行，labelWidth/width 落到 CSS 变量', (t) => {
  const harness = createHarness(t)
  const number = NumberInput({ unit: 'mm', value: 5 }, harness.options)
  const field = Field(
    { label: '长度', layout: 'inline', labelWidth: 72, width: 56, control: number.element },
    harness.options,
  )
  const root = stub(field.element)
  assert.ok(hasClass(root, 'bio-ui-field--inline'), 'inline 必须加布局类')
  assert.equal(root.style.getPropertyValue('--bio-field-label-width'), '72px')
  assert.equal(root.style.getPropertyValue('--bio-field-width'), '56px')
  // 同一行的机制：flex 行 + 垂直居中；hint/error 换到整行下方（不挤进参数行）。
  assert.match(
    PRIMITIVES_STYLES,
    /\.bio-ui-field--inline \{[^}]*display: flex;[^}]*align-items: center;/,
  )
  assert.match(PRIMITIVES_STYLES, /\.bio-ui-field--inline \.bio-ui-field-hint,\s*\n\.bio-ui-field--inline \.bio-ui-field-error \{[^}]*flex: 1 0 100%/)
  assert.equal(number.element.parentNode, stub(field.controlSlot), '控件在字段槽内')
  // 单位后缀由 NumberInput 渲染在控件内，视觉上与标签/输入同一行（第三列）。
  assert.equal(byClassOne(root, 'bio-ui-number-unit')?.textContent, 'mm')

  // 缺省 stack 行为不变：没有 inline 类、没有宽度变量（其它页面不受影响）。
  const stacked = Field({ label: '材料' }, harness.options)
  assert.equal(hasClass(stub(stacked.element), 'bio-ui-field--inline'), false)
  assert.equal(stub(stacked.element).style.getPropertyValue('--bio-field-width'), '')

  field.update({ layout: 'stack', labelWidth: null, width: null })
  assert.equal(hasClass(root, 'bio-ui-field--inline'), false)
  assert.equal(root.style.getPropertyValue('--bio-field-label-width'), '')
  assert.equal(root.style.getPropertyValue('--bio-field-width'), '')
})

test('Field help：「?」按钮可聚焦、点击开 tooltip、aria-describedby 关联、Esc 关闭', (t) => {
  const harness = createHarness(t)
  const field = Field({ label: '弹性模量', help: '按材料规范取值' }, harness.options)
  const button = field.helpButton
  assert.ok(button !== null, '有 help 时必须渲染「?」按钮')
  const label = byClassOne(stub(field.element), 'bio-ui-field-label')
  assert.equal(button?.parentNode, label, '按钮在标签行内（标签之后）')
  assert.equal(button?.getAttribute('aria-label'), '字段说明', '按钮要有可读名称')
  assert.equal(button?.hidden, false)

  const tooltip = field.helpTooltip
  assert.ok(tooltip !== null)
  assert.equal(stub(tooltip.element).getAttribute('role'), 'tooltip')
  assert.equal(stub(tooltip.element).textContent, '按材料规范取值')

  // 点击路径服务触屏/键盘：打开后按钮 aria-describedby 指向 tooltip id。
  stub(button).dispatch('click')
  assert.equal(tooltip.visible, true)
  assert.equal(button?.getAttribute('aria-describedby'), tooltip.id)

  // Esc 关闭，且不留下悬挂的 aria-describedby。
  harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(tooltip.visible, false)
  assert.equal(button?.getAttribute('aria-describedby'), null)

  // update 清空 help：按钮收起、tooltip 销毁（不留挂在 body 上的浮层）。
  field.update({ help: null })
  assert.equal(field.helpButton, null)
  assert.equal(field.helpTooltip, null)
  assert.equal(button?.hidden, true)
})

test('TextInput / Select 显式宽度：默认 100% 不回归，update(null) 清掉内联宽度', (t) => {
  const harness = createHarness(t)
  const text = TextInput({ width: 56 }, harness.options)
  const textRoot = stub(text.element)
  assert.equal(textRoot.style.getPropertyValue('width'), '56px')
  text.update({ width: 80 })
  assert.equal(textRoot.style.getPropertyValue('width'), '80px')
  text.update({ width: null })
  assert.equal(textRoot.style.getPropertyValue('width'), '', '清空后交还给 CSS 的 width:100%')

  const select = Select({ options: [{ value: 'c30', label: 'C30' }], width: 90 }, harness.options)
  assert.equal(stub(select.element).style.getPropertyValue('width'), '90px')
  select.update({ width: null })
  assert.equal(stub(select.element).style.getPropertyValue('width'), '')
})

test('NumberInput 显式宽度：只钉输入框，单位后缀保留在右侧', (t) => {
  const harness = createHarness(t)
  const number = NumberInput({ value: 12, unit: 'kN', width: 56 }, harness.options)
  const root = stub(number.element)
  assert.ok(hasClass(root, 'bio-ui-number--fixed'))
  assert.equal(root.style.getPropertyValue('--bio-number-width'), '56px')
  assert.equal(number.unit.textContent, 'kN')
  assert.equal(number.unit.hidden, false)

  number.update({ width: null })
  assert.equal(hasClass(root, 'bio-ui-number--fixed'), false)
  assert.equal(root.style.getPropertyValue('--bio-number-width'), '')
})

test('FormRow：help 触发 tooltip/aria，labelWidth 固定标签列，width 固定控件列', (t) => {
  const harness = createHarness(t)
  const input = TextInput({ width: 180 }, harness.options)
  const row = FormRow(
    {
      label: '弹性模量',
      help: '按材料规范取值',
      labelWidth: 96,
      width: 200,
      control: input.element,
    },
    harness.options,
  )
  const root = stub(row.element)
  assert.ok(hasClass(root, 'bio-ui-form-row--fixed-label'))
  assert.equal(root.style.getPropertyValue('--bio-form-label-width'), '96px')
  assert.equal(root.style.getPropertyValue('--bio-form-width'), '200px')

  const button = row.helpButton
  assert.ok(button !== null)
  assert.equal(button?.parentNode, byClassOne(root, 'bio-ui-form-row-label'))
  const tooltip = row.helpTooltip
  assert.ok(tooltip !== null)
  stub(button).dispatch('click')
  assert.equal(tooltip.visible, true)
  assert.equal(button?.getAttribute('aria-describedby'), tooltip.id)
  harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(tooltip.visible, false)

  // 缺省不改变设置页现有行为：没有固定列类，也没有宽度变量。
  const plain = FormRow({ label: '名称' }, harness.options)
  const plainRoot = stub(plain.element)
  assert.equal(hasClass(plainRoot, 'bio-ui-form-row--fixed-label'), false)
  assert.equal(plainRoot.style.getPropertyValue('--bio-form-label-width'), '')
  assert.equal(plainRoot.style.getPropertyValue('--bio-form-width'), '')

  row.update({ help: null, labelWidth: null, width: null })
  assert.equal(row.helpButton, null)
  assert.equal(hasClass(root, 'bio-ui-form-row--fixed-label'), false)
  assert.equal(root.style.getPropertyValue('--bio-form-width'), '')
})

test('ColorInput.update：合法态大小写等价回写不打断大写 Hex 输入，非法草稿仍强制清掉（ADR-0079 A-06）', (t) => {
  const harness = createHarness(t)
  const changes: string[] = []
  const color = ColorInput(
    {
      label: '背景色',
      value: '#112233',
      onChange(next) {
        changes.push(next)
        // 模拟订阅者同步回写规范后的小写值
        color.update({ value: next })
      },
    },
    harness.options,
  )
  const input = stub(color.input)
  input.value = '#FF00AA'
  input.dispatch('input')
  assert.deepEqual(changes, ['#ff00aa'])
  assert.equal(input.value, '#FF00AA', '大小写等价回写不应强改用户输入')

  // 输入非法草稿后，外部显式 update 仍应清掉非法文本
  input.value = 'bad-color'
  input.dispatch('input')
  color.update({ value: '#ff00aa' })
  assert.equal(input.value, '#ff00aa')
})
