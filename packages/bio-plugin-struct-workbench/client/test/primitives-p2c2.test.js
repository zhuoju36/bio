/**
 * P2c2：轴网生成 / 荷载组合 / 定义（材料 · 截面）四个窗口确实走 `api.ui` 原语。
 *
 * 只钉迁移契约与用户可见的决策点，不复制各对话框的既有行为测试：
 *
 *  - 创建了预期的原语（Field/FormRow/TextInput/Select/Checkbox/Button/
 *    IconButton/Card），正文没有内联样式；
 *  - 校验错误落在控件/Field 上（`aria-invalid` + `is-invalid`），提交被禁用；
 *  - 保存 / 取消回调与关闭语义不变；
 *  - 锁定态（服务端返回 model-locked）在 footer 原样显示、窗口不关；
 *  - 定义被引用时删除被拒绝、窗口不关。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openCombinationDialog } from '../combination-dialog.js'
import { openMaterialDialog, openSectionDialog } from '../definitions-dialog.js'
import { openGenerateDialog } from '../generate-dialog.js'
import { collectElements, createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'
import { v4Document } from './fixtures.js'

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
  return { openDialog, opened, last: () => opened[opened.length - 1] }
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

function assertNoInlineStyle(root, label) {
  const styled = collectElements(
    root,
    (element) => typeof element.getAttribute === 'function' && element.getAttribute('style') !== undefined,
  )
  assert.deepEqual(
    styled.map((element) => `${element.tagName}.${element.className}`),
    [],
    `${label} 不应写内联样式`,
  )
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function generateSource(overrides = {}) {
  const calls = { preview: 0, generate: [] }
  return {
    calls,
    source: {
      async previewGeneration() {
        calls.preview += 1
        return {
          ok: true,
          preview: {
            nodes: 8,
            members: 12,
            supports: 4,
            slabs: 0,
            stories: 2,
            axisX: [0, 6, 12],
            axisY: [0, 5],
            elevations: [0, 3.6],
            creates: ['C30'],
          },
        }
      },
      async generate(options) {
        calls.generate.push(options)
        if (typeof overrides.generate === 'function') return overrides.generate(options)
        return { ok: true, report: { nodes: 8, members: 12 } }
      },
    },
  }
}

function definitionsSource(overrides = {}) {
  const calls = { saveMaterial: [], saveSection: [], deleteMaterial: [], deleteSection: [] }
  return {
    calls,
    source: {
      async definitions() {
        return {
          ok: true,
          definitions: {
            materials: [
              {
                id: 'mat-5',
                name: 'C30',
                kind: 'concrete',
                grade: 'C30',
                elastic: { E: 30000000, nu: 0.2, density: 25 },
              },
            ],
            frameSections: [
              {
                id: 'sec-7',
                name: '400×400',
                family: 'frame',
                kind: 'uniform',
                parts: [
                  { id: 'part-1', role: 'concrete', materialId: 'mat-5', shape: 'rect', width: 0.4, height: 0.4 },
                ],
              },
            ],
            surfaceSections: [],
            solidSections: [],
            usage: {
              materials: { 'mat-5': 4 },
              frameSections: { 'sec-7': 12 },
              surfaceSections: {},
              solidSections: {},
            },
          },
        }
      },
      async saveMaterial(payload) {
        if (payload.action === 'delete') calls.deleteMaterial.push(payload)
        else calls.saveMaterial.push(payload)
        if (typeof overrides.saveMaterial === 'function') return overrides.saveMaterial(payload)
        return { ok: true, id: payload.action === 'delete' ? payload.id : 'mat-5' }
      },
      async saveSection(payload) {
        if (payload.action === 'delete') calls.deleteSection.push(payload)
        else calls.saveSection.push(payload)
        if (typeof overrides.saveSection === 'function') return overrides.saveSection(payload)
        return { ok: true, id: payload.action === 'delete' ? payload.id : 'sec-7' }
      },
    },
  }
}

/* ─────────────────────── 轴网生成 ─────────────────────── */

test('轴网生成：原语 + 无内联样式 + 字段渲染', () => {
  const doc = createStubDocument()
  const { source } = generateSource()
  const { api, host, ui } = createApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1000 })
  const record = host.last()

  for (const name of ['Button', 'FormRow', 'TextInput', 'Select', 'Checkbox', 'Card']) {
    assert.ok(ui.calls.includes(name), `应创建 ${name} 原语`)
  }
  assertNoInlineStyle(record.root, '轴网生成对话框')
  const counts = findByClass(record.root, 'gen-count')
  assert.equal(counts.length, 3, 'X / Y 跨数 + 层数')
  assert.equal(counts[0].value, '3')
  assert.equal(findByClass(record.root, 'gen-span-input').length, 5, 'X 3 跨 + Y 2 跨')
  assert.equal(findByClass(record.root, 'gen-height-input').length, 3, '3 层层高')
  for (const className of ['gen-floor-dead', 'gen-base']) {
    assert.ok(byClass(record.root, className), `${className} 输入仍在`)
  }
  assert.equal(byClass(record.root, 'gen-material').value, 'C30')
  assert.equal(findByTag(record.root, 'svg')[0]?.getAttribute('class'), 'gen-svg')
  handle.close()
})

test('轴网生成：校验错误 → aria-invalid + 中文提示 + 生成禁用；合法后恢复', () => {
  const doc = createStubDocument()
  const { source } = generateSource()
  const { api, host } = createApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1000 })
  const record = host.last()

  const span = findByClass(record.root, 'gen-span-input')[0]
  span.value = '0'
  span.dispatch('input')
  assert.equal(span.getAttribute('aria-invalid'), 'true')
  assert.match(span.className, /is-invalid/)
  assert.match(byClass(record.root, 'gen-client-hint').textContent, /跨度必须为正/)
  assert.equal(byClass(record.footer, 'gen-generate').disabled, true)

  span.value = '6'
  span.dispatch('input')
  assert.equal(span.getAttribute('aria-invalid'), 'false')
  assert.equal(byClass(record.footer, 'gen-generate').disabled, false)
  handle.close()
})

test('轴网生成：生成 / 取消回调；锁定态错误留在 footer 且不关窗', async () => {
  const doc = createStubDocument()

  // 保存成功：请求参数 + 关闭。
  {
    const { source, calls } = generateSource()
    const { api, host } = createApi(doc, source)
    const handle = openGenerateDialog(api, { source, debounceMs: 1000 })
    byClass(host.last().footer, 'gen-generate').dispatch('click')
    await flush()
    assert.equal(calls.generate.length, 1)
    assert.deepEqual(calls.generate[0].want, {
      columns: true,
      beams: true,
      slabs: false,
      supports: true,
    })
    assert.equal(host.last().isClosed(), true)
    handle.close()
  }

  // 取消：零写请求 + 关闭。
  {
    const { source, calls } = generateSource()
    const { api, host } = createApi(doc, source)
    const handle = openGenerateDialog(api, { source, debounceMs: 1000 })
    byClass(host.last().footer, 'gen-cancel').dispatch('click')
    assert.equal(calls.generate.length, 0)
    assert.equal(host.last().isClosed(), true)
    handle.close()
  }

  // 锁定态：服务端拒绝；footer 显示原因，窗口保留供解锁后重试。
  {
    const { source } = generateSource({
      generate: () => ({
        ok: false,
        error: { code: 'model-locked', message: '模型已锁定，不能生成。请先解锁。', field: 'model' },
      }),
    })
    const { api, host } = createApi(doc, source)
    const handle = openGenerateDialog(api, { source, debounceMs: 1000 })
    byClass(host.last().footer, 'gen-generate').dispatch('click')
    await flush()
    assert.match(host.last().footer.textContent, /模型已锁定/)
    assert.equal(host.last().isClosed(), false)
    handle.close()
  }
})

/* ─────────────────────── 荷载组合 ─────────────────────── */

test('荷载组合：原语 + 字段预填 + 保存/取消回调', async () => {
  const doc = createStubDocument()
  const saved = []
  const source = {
    document: () => v4Document(),
    async reload() {},
    async saveCombination(payload) {
      saved.push(payload)
      return { ok: true, combinationName: payload.combination?.name }
    },
  }
  const { api, host, ui } = createApi(doc, source)
  const handle = openCombinationDialog(api, { source, combination: v4Document().loadCombinations[0] })
  const record = host.last()

  for (const name of ['Button', 'IconButton', 'FormRow', 'TextInput', 'Select']) {
    assert.ok(ui.calls.includes(name), `应创建 ${name} 原语`)
  }
  assertNoInlineStyle(record.root, '荷载组合对话框')
  assert.equal(byClass(record.root, 'combination-name').value, '基本组合')
  assert.equal(byClass(record.root, 'combination-kind').value, 'envelope')
  assert.equal(byClass(record.root, 'combination-category').value, 'fundamental')
  assert.ok(byClass(record.root, 'combination-factor-remove-0'), '删除分项用 IconButton')

  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()
  assert.equal(saved.length, 1)
  assert.equal(saved[0].action, 'update')
  assert.equal(host.last().isClosed(), true)
  handle.close()
})

test('荷载组合：校验错误就地显示 + 确定禁用；锁定态不关窗', async () => {
  const doc = createStubDocument()
  const locked = {
    document: () => v4Document(),
    async reload() {},
    async saveCombination() {
      return {
        ok: false,
        error: { code: 'model-locked', message: '模型已锁定，不能保存组合。请先解锁。', field: 'combination' },
      }
    },
  }
  const { api, host } = createApi(doc, locked)
  const handle = openCombinationDialog(api, { source: locked })
  const record = host.last()

  byClass(record.root, 'combination-name').value = '锁定组合'
  byClass(record.root, 'combination-name').dispatch('input')
  byClass(record.root, 'combination-add').dispatch('click')
  const caseSelect = byClass(record.root, 'combination-factor-case-0')
  caseSelect.value = '不存在的工况'
  caseSelect.dispatch('change')
  assert.equal(caseSelect.getAttribute('aria-invalid'), 'true')
  assert.match(byClass(record.root, 'combination-error').textContent, /不在当前文档中/)
  assert.equal(byClass(record.footer, 'combination-ok').disabled, true)

  // 改回合法值后保存 → 服务端锁定错误留在 footer，窗口不关。
  caseSelect.value = '恒载'
  caseSelect.dispatch('change')
  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()
  assert.match(byClass(record.footer, 'combination-footer-error').textContent, /模型已锁定/)
  assert.equal(record.isClosed(), false)
  handle.close()
})

/* ─────────────────────── 定义：材料 ─────────────────────── */

test('材料对话框：原语 + 字段渲染 + 只读规范身份', async () => {
  const doc = createStubDocument()
  const { source } = definitionsSource()
  const { api, host, ui } = createApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()
  const record = host.last()

  for (const name of ['Button', 'FormRow', 'TextInput', 'Select', 'Card']) {
    assert.ok(ui.calls.includes(name), `应创建 ${name} 原语`)
  }
  assertNoInlineStyle(record.root, '材料定义对话框')
  for (const className of ['defs-name', 'defs-kind', 'defs-grade', 'defs-E', 'defs-nu', 'defs-density', 'defs-alpha']) {
    assert.ok(byClass(record.root, className), `${className} 字段仍在`)
  }
  assert.match(byClass(record.root, 'defs-usage').textContent, /被 4 条截面/)
  handle.close()
})

test('材料对话框：校验错误 + 保存/取消 + 被引用删除保护', async () => {
  const doc = createStubDocument()
  const { source, calls } = definitionsSource({
    saveMaterial: (payload) =>
      payload.action === 'delete'
        ? {
            ok: false,
            error: {
              code: 'definition-in-use',
              message: '材料 C30 被 4 根构件引用，不能删除。请先把这些构件的材料改到别的定义，再删除。',
              field: 'id',
            },
          }
        : { ok: true, id: 5 },
  })
  const { api, host } = createApi(doc, source)
  const handle = openMaterialDialog(api, { source, confirm: () => true })
  await flush()

  const e = byClass(handle.root, 'defs-E')
  e.value = ''
  e.dispatch('input')
  assert.equal(e.getAttribute('aria-invalid'), 'true')
  assert.match(byClass(handle.root, 'defs-fields-error').textContent, /弹性模量 E 必填/)
  assert.equal(byClass(handle.footer, 'defs-apply').disabled, true)

  e.value = '35'
  e.dispatch('input')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()
  assert.equal(calls.saveMaterial.length, 1)

  // 被引用删除：footer 原样显示、窗口不关。
  byClass(handle.root, 'defs-delete').dispatch('click')
  await flush()
  assert.equal(calls.deleteMaterial.length, 1)
  assert.match(byClass(handle.footer, 'defs-footer-error').textContent, /不能删除/)
  assert.equal(host.last().isClosed(), false)
  handle.close()
})

/* ─────────────────────── 定义：截面 ─────────────────────── */

const RECT_SPEC = {
  kind: 'rect',
  label: '矩形',
  params: {
    b: { label: '宽', unit: 'm', required: true, description: '截面宽' },
    h: { label: '高', unit: 'm', required: true, description: '截面高' },
  },
  compute: (params) => ({ A: params.b * params.h, Iu: 1e-3, Iv: 1e-3, J: 1e-4 }),
}

test('截面对话框：原语 + 参数行 + 形状锁定（不可编辑形状禁用提交）', async () => {
  const doc = createStubDocument()
  const { source } = definitionsSource()
  const { api, host, ui } = createApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [RECT_SPEC] })
  await flush()
  const record = host.last()

  for (const name of ['Button', 'FormRow', 'TextInput', 'Select', 'Card']) {
    assert.ok(ui.calls.includes(name), `应创建 ${name} 原语`)
  }
  assertNoInlineStyle(record.root, '截面定义对话框')
  assert.equal(byClass(record.root, 'defs-part-0-width').value, '0.4')
  assert.equal(byClass(record.root, 'defs-part-0-height').value, '0.4')
  assert.ok(byClass(record.root, 'defs-outline'), '轮廓区仍在')
  assert.equal(findByTag(record.root, 'svg').length, 1, '已有截面参数完整 → 画出轮廓')
  assert.equal(
    findByTag(record.root, 'svg')[0].getAttribute('class'),
    'defs-outline-svg',
    'SVG 颜色走类名，不写行内样式',
  )
  handle.close()
})

test('截面对话框：参数错误显示 + 保存回调 + 被引用删除保护', async () => {
  const doc = createStubDocument()
  const { source, calls } = definitionsSource({
    saveSection: (payload) =>
      payload.action === 'delete'
        ? {
            ok: false,
            error: { code: 'definition-in-use', message: '截面 400×400 被 12 根构件引用，不能删除。', field: 'id' },
          }
        : { ok: true, id: 7 },
  })
  const { api, host } = createApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [RECT_SPEC], confirm: () => true })
  await flush()

  const h = byClass(handle.root, 'defs-part-0-height')
  h.value = ''
  h.dispatch('input')
  assert.equal(h.getAttribute('aria-invalid'), 'true')
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, true)

  h.value = '0.6'
  h.dispatch('input')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()
  assert.equal(calls.saveSection.length, 1)

  byClass(handle.root, 'defs-delete').dispatch('click')
  await flush()
  assert.equal(calls.deleteSection.length, 1)
  assert.match(byClass(handle.footer, 'defs-footer-error').textContent, /不能删除/)
  assert.equal(host.last().isClosed(), false)
  handle.close()
})
