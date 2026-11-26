import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ConfigDescribe } from '@zhuoju36/bio-core'

import { renderConfigForm } from './config-form.ts'

/**
 * `renderConfigForm` 的 DOM 测试（敏感字段契约）。
 *
 * 仓库单测里没有浏览器，这里用最小 DOM 替身只实现表单真正用到的 API。
 * 重点钉三件事：
 *
 * 1. `secret: true` 渲染成 `type=password`，且**永不回填值**（服务端不回传明文）；
 * 2. 占位文案由 `secrets` 表达"已配置 / 未配置"，不是猜测；
 * 3. 用户刚输入的新值不会被一次 `update()` 冲掉（保存别的字段时）。
 */

class StubElement {
  constructor(tagName: string, ownerDocument: StubDocument) {
    this.tagName = tagName.toUpperCase()
    this.ownerDocument = ownerDocument
  }

  tagName: string
  ownerDocument: StubDocument
  children: StubElement[] = []
  parentNode: StubElement | null = null
  className = ''
  type = ''
  value = ''
  placeholder = ''
  autocomplete = ''
  checked = false
  selected = false
  min = ''
  max = ''
  step = ''
  attributes = new Map<string, string>()
  listeners = new Map<string, ((event: { target?: StubElement }) => void)[]>()
  private text = ''

  append(...nodes: (StubElement | string)[]): void {
    for (const node of nodes) {
      const child = typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node
      child.parentNode = this
      this.children.push(child)
    }
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.children = []
    this.text = String(value)
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  getAttribute(name: string): string | undefined {
    return this.attributes.get(name)
  }

  addEventListener(type: string, handler: (event: { target?: StubElement }) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  dispatch(type: string, event: { target?: StubElement } = {}): void {
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event)
  }

  /** 只支持表单用到的选择器：`input` / `select` / `input, select`。 */
  querySelectorAll(selector: string): StubElement[] {
    const wanted = selector.split(',').map((part) => part.trim().toUpperCase())
    const found: StubElement[] = []
    const walk = (node: StubElement): void => {
      for (const child of node.children) {
        if (wanted.includes(child.tagName)) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }

  querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

class StubDocument {
  activeElement: StubElement | null = null
  createElement(tagName: string): StubElement {
    return new StubElement(tagName, this)
  }
  createTextNode(text: string): StubElement {
    const node = new StubElement('#text', this)
    node.textContent = text
    return node
  }
}

const SCHEMA: ConfigDescribe = {
  label: 'AI 助手',
  fields: [
    {
      key: 'provider',
      field: { kind: 'select', label: '服务商', default: 'deepseek', values: ['deepseek', 'kimi'] },
    },
    { key: 'model', field: { kind: 'string', label: '模型', default: '' } },
    { key: 'apiKey', field: { kind: 'string', label: 'API Key', default: '', secret: true } },
  ],
}

function setup(options: {
  values?: Readonly<Record<string, unknown>>
  secrets?: Readonly<Record<string, boolean>>
} = {}) {
  const document = new StubDocument()
  // renderConfigForm 走全局 document（与生产浏览器同一入口），测试装一份替身。
  ;(globalThis as unknown as { document: StubDocument }).document = document
  const container = document.createElement('div')
  const changes: { key: string; value: unknown }[] = []
  const handle = renderConfigForm(container as unknown as HTMLElement, SCHEMA, {
    values: options.values ?? { provider: 'deepseek', model: '', apiKey: '' },
    ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
    onChange: (key, value) => {
      changes.push({ key, value })
    },
  })
  const inputOf = (label: string): StubElement => {
    const field = container.children
      .filter((child) => child.className === 'bio-config-field')
      .find((child) => child.textContent.startsWith(label))
    assert.ok(field, `应有字段「${label}」`)
    const control = field.querySelector('input')
    assert.ok(control, `字段「${label}」应有输入控件`)
    return control
  }
  return { document, container, handle, changes, inputOf }
}

test('secret：渲染成密码框，未配置时占位「未配置」，不回填值', () => {
  const { inputOf, container } = setup({ secrets: { apiKey: false } })
  const input = inputOf('API Key')
  assert.equal(input.type, 'password')
  assert.equal(input.value, '')
  assert.equal(input.placeholder, '未配置')
  assert.equal(input.autocomplete, 'new-password')

  // 非敏感字符串仍是普通文本框
  assert.equal(inputOf('模型').type, 'text')

  // 防御性：即使调用方误把明文塞进 values，敏感控件也不复制它
  const leaky = setup({ values: { provider: 'deepseek', model: '', apiKey: 'sk-must-not-render' } })
  assert.equal(leaky.inputOf('API Key').value, '')
  assert.ok(
    !leaky.container.textContent.includes('sk-must-not-render'),
    '明文不得出现在 DOM 文本里',
  )
})

test('secret：已配置时占位说明可替换，update 后占位跟着变', () => {
  const { inputOf, handle, document } = setup({ secrets: { apiKey: true } })
  const input = inputOf('API Key')
  assert.equal(input.placeholder, '已配置（不显示；输入新值可替换）')
  assert.equal(input.value, '')

  handle.update({ provider: 'kimi', model: '', apiKey: '' }, { apiKey: false })
  assert.equal(input.placeholder, '未配置')
  assert.equal(input.value, '')
  // 下拉等普通控件照常更新
  assert.equal(document.activeElement, null)

  handle.update({ provider: 'deepseek', model: '', apiKey: '' }, { apiKey: true })
  assert.equal(input.placeholder, '已配置（不显示；输入新值可替换）')
})

test('secret：用户正在输入的新值不会被 update() 冲掉；change 事件把新值交给 onChange', () => {
  const { inputOf, handle, changes } = setup({ secrets: { apiKey: true } })
  const input = inputOf('API Key')

  input.value = 'sk-new-key'
  input.dispatch('change')
  assert.deepEqual(changes, [{ key: 'apiKey', value: 'sk-new-key' }])

  // 保存后 / 别人改了别的字段：update 不能把用户刚敲的值清掉
  handle.update({ provider: 'kimi', model: 'demo', apiKey: '' }, { apiKey: true })
  assert.equal(input.value, 'sk-new-key')
  assert.equal(input.placeholder, '已配置（不显示；输入新值可替换）')
})

test('非敏感字段：update 会刷新值（焦点不在该输入框时）', () => {
  const { inputOf, handle } = setup()
  const model = inputOf('模型')
  assert.equal(model.value, '')

  handle.update({ provider: 'deepseek', model: 'deepseek-flash', apiKey: '' })
  assert.equal(model.value, 'deepseek-flash')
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

  const grid = container.children[0]
  assert.ok(grid !== undefined, '两列模式应包一层栅格')
  assert.equal(grid.className, 'bio-config-fields')
  const fields = grid.children.filter((child) => child.className.startsWith('bio-config-field'))
  assert.equal(fields.length, 3)
  const [providerField, modelField, secretField] = fields
  assert.ok(providerField !== undefined && modelField !== undefined && secretField !== undefined)
  assert.equal(providerField.className, 'bio-config-field', '服务商是短字段（半列）')
  assert.equal(modelField.className, 'bio-config-field', '模型是短字段（半列）')
  assert.equal(secretField.className, 'bio-config-field is-full', 'API Key 整行')

  // label 置顶：第一个子元素是标签行，控件在它后面；说明不会挤进标签行。
  assert.equal(providerField.children[0]?.className, 'bio-config-label')
  assert.equal(providerField.textContent.startsWith('服务商'), true)
  const chip = secretField.children[0]?.children.find(
    (child) => child.className.includes('bio-config-state') === true,
  )
  assert.ok(chip !== undefined, '敏感字段标签行应有状态 chip')
  assert.equal(chip.textContent, '已配置')
  assert.equal(chip.className, 'bio-config-state is-on')

  const secretRow = secretField.children[1]
  assert.ok(secretRow !== undefined)
  assert.equal(secretRow.className, 'bio-config-secret')
  const input = secretRow.children[0] as StubElement
  const toggle = secretRow.children[1] as StubElement
  assert.equal(input.type, 'password')
  assert.equal(toggle.textContent, '显示')
  toggle.dispatch('click')
  assert.equal(input.type, 'text', '「显示」切换只改 input.type，不回填明文')
  assert.equal(input.value, '')
  assert.equal(toggle.textContent, '隐藏')
  toggle.dispatch('click')
  assert.equal(input.type, 'password')

  handle.dispose()
})
