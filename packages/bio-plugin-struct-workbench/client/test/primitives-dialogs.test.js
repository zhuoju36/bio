/**
 * P2c1：四个对话框确实走 `api.ui` 原语（而不是原生裸 DOM）。
 *
 * 这里只钉契约，不复制既有行为测试：
 *  - 每个对话框至少创建了预期的原语（Button/Field/FormRow/TextInput/Select/
 *    Section/Card/Checkbox/StatusChip）；
 *  - 迁移后的正文不再写内联样式（check:styles 的 inlineStyle 清零）；
 *  - 错误落在控件/Field 行内，而不是只写 footer；
 *  - 类型切换 / 表格 / 预览等关键交互在原语路径下仍然工作。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openCaseDialog } from '../case-dialog.js'
import { openLoadEditorDialog } from '../load-editor-dialog.js'
import { openMassSourceDialog } from '../mass-source-dialog.js'
import { openTimeFunctionDialog } from '../time-function-dialog.js'
import { collectElements, createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'
import { sampleDocument, v4Document } from './fixtures.js'

function createHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    let closed = false
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      close() {
        if (closed) return
        closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer, isClosed: () => closed })
    return handle
  }
  return { openDialog, last: () => opened[opened.length - 1] }
}

function createApi(doc, source) {
  const host = createHost(doc)
  const ui = createTestDialogUi(doc)
  return {
    ui,
    host,
    api: {
      openDialog: host.openDialog,
      ui,
      notify() {},
      setStatus() {},
      structWorkbench: source,
    },
  }
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function maybeClass(root, className) {
  return findByClass(root, className)[0]
}

function assertNoInlineStyle(root, label) {
  const styled = collectElements(root, (element) =>
    typeof element.getAttribute === 'function' && element.getAttribute('style') !== undefined,
  )
  assert.deepEqual(
    styled.map((element) => `${element.tagName}.${element.className}`),
    [],
    `${label} 不应写内联样式`,
  )
}

function createCaseSource() {
  return {
    document: () => v4Document(),
    async reload() {},
    async saveCase(payload) {
      return { ok: true, caseName: payload.loadCase?.name ?? payload.caseName }
    },
  }
}

function createLoadSource() {
  return {
    document: () => sampleDocument(),
    async reload() {},
    async saveLoad() {
      return { ok: true }
    },
  }
}

function createDefinitionsSource() {
  return {
    async definitions() {
      return {
        ok: true,
        definitions: {
          timeFunctions: [{ id: 60, name: '正弦', kind: 'trig', a: 1, b: 0.5, c: 0 }],
          massSources: [{ id: 7, name: '设备源', selfWeight: true, loadPatterns: [] }],
          materials: [],
          frameSections: [],
          usage: { functions: { 60: 1 }, massSources: { 7: 1 }, materials: {}, frameSections: {} },
        },
      }
    },
    async saveTimeFunction() {
      return { ok: true, id: 60 }
    },
    async saveMassSource() {
      return { ok: true, id: 7 }
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

test('工况对话框：原语创建 + 无内联样式 + 错误落 Field', () => {
  const doc = createStubDocument()
  const { api, host, ui } = createApi(doc, createCaseSource())
  openCaseDialog(api, { source: api.structWorkbench, defaultType: 'modal' })
  const record = host.last()

  for (const name of ['Button', 'Field', 'Select', 'TextInput', 'Section', 'StatusChip']) {
    assert.ok(ui.calls.includes(name), `应创建 ${name} 原语`)
  }
  assertNoInlineStyle(record.root, '工况对话框')
  assert.ok(findByClass(record.root, 'case-list-item').length === 3, '左侧列表仍在')

  const numModes = byClass(record.root, 'case-param-spec-numModes')
  numModes.value = '0'
  numModes.dispatch('input')
  assert.equal(numModes.getAttribute('aria-invalid'), 'true')
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  const field = numModes.closest?.('.bio-ui-field')
  assert.ok(field === undefined || field !== null, 'Field 关联仍成立')
})

test('荷载对话框：原语 + 类型切换显隐用 hidden + 行内错误', () => {
  const doc = createStubDocument()
  const { api, host, ui } = createApi(doc, createLoadSource())
  openLoadEditorDialog(api, { source: api.structWorkbench })
  const record = host.last()

  for (const name of ['Button', 'Field', 'TextInput', 'Select', 'StatusChip']) {
    assert.ok(ui.calls.includes(name), `应创建 ${name} 原语`)
  }
  assertNoInlineStyle(record.root, '施加荷载对话框')
  assert.equal(byClass(record.root, 'load-direction-row').hidden, false)
  assert.equal(byClass(record.root, 'load-nodal-row').hidden, true)

  const nodal = byClass(record.root, 'load-type-nodal')
  nodal.checked = true
  nodal.dispatch('change')
  // 结点荷载也显示方向行（坐标系只有 分量 / 重力 两种取值）。
  assert.equal(byClass(record.root, 'load-direction-row').hidden, false)
  assert.equal(byClass(record.root, 'load-nodal-row').hidden, false)

  const value = byClass(record.root, 'load-value')
  value.value = 'abc'
  value.dispatch('input')
  assert.equal(value.getAttribute('aria-invalid'), 'true')
  assert.match(value.className, /is-invalid/)
  assert.equal(byClass(record.footer, 'load-confirm').disabled, true)
})

test('时程函数对话框：表格编辑器走原语按钮 + 预览无内联样式', async () => {
  const doc = createStubDocument()
  const { api, host, ui } = createApi(doc, createDefinitionsSource())
  openTimeFunctionDialog(api, { source: api.structWorkbench })
  await flush()
  const record = host.last()

  for (const name of ['Button', 'Field', 'FormRow', 'TextInput', 'Select']) {
    assert.ok(ui.calls.includes(name), `应创建 ${name} 原语`)
  }
  assertNoInlineStyle(record.root, '时程函数对话框')
  assert.ok(findByTag(record.root, 'svg').length > 0, '预览仍是 SVG')
  assert.equal(
    findByTag(record.root, 'polyline')[0]?.getAttribute('style'),
    undefined,
    '曲线不写内联样式',
  )

  byClass(record.root, 'tf-kind').value = 'table'
  byClass(record.root, 'tf-kind').dispatch('change')
  assert.ok(maybeClass(record.root, 'tf-table-editor'), '表格类型出现表格编辑器')
  assert.equal(byClass(record.root, 'tf-a-row').hidden, true)
})

test('质量源对话框：Checkbox/Section 原语 + 荷载样式字段无内联样式；不再有附加质量入口', async () => {
  const doc = createStubDocument()
  const { api, host, ui } = createApi(doc, createDefinitionsSource())
  openMassSourceDialog(api, { source: api.structWorkbench })
  await flush()
  const record = host.last()

  assert.equal(record.options.height, 640, '质量源对话框固定 640px 高度：左右栏各自滚动')
  for (const name of ['Button', 'Field', 'TextInput', 'Checkbox', 'Section']) {
    assert.ok(ui.calls.includes(name), `应创建 ${name} 原语`)
  }
  assertNoInlineStyle(record.root, '质量源对话框')
  assert.ok(byClass(record.root, 'ms-self-weight'), '自重是 Checkbox 原语')

  assert.equal(maybeClass(record.root, 'ms-add-added'), undefined, '附加质量已迁到节点属性')
  byClass(record.root, 'ms-add-pattern').dispatch('click')
  assert.ok(ui.calls.includes('Select'), '荷载样式行出现后创建 Select 原语')
  assertNoInlineStyle(record.root, '质量源对话框（荷载样式）')
})
