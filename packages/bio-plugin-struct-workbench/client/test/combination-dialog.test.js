/**
 * 组合对话框的单元测试。
 *
 * 钉住的决策点：
 *
 *  1. **`kind` 与 `category` 是两个字段**：`kind` 是数学叠加方式，`category` 是规范
 *     类别（P3 新增）；保存后文档里两个字段都对；
 *  2. **`linear-add` 引用非线性 / 时程工况 → 就地 error**（ADR-0024 §4，不是 warning）；
 *  3. `srss` 只接受模态 / 反应谱；引用静力工况就地报错；
 *  4. 分项沿用 v4 的"工况名 → 系数"对象（不是数组、不是 id）；
 *  5. 取消不写、服务端错误原样显示且不关窗。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMBINATION_DIALOG_ID,
  blankCombinationDraft,
  buildCombinationDefinition,
  combinationDraftErrors,
  draftFromCombination,
  openCombinationDialog,
} from '../combination-dialog.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { v4Document } from './fixtures.js'

/* ─────────────────────────── 替身 ─────────────────────────── */

function createDialogHost(doc) {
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

function makeApi(doc, source) {
  const host = createDialogHost(doc)
  const statuses = []
  const notifications = []
  return {
    host,
    statuses,
    notifications,
    api: {
      openDialog: host.openDialog,
      notify: (message, kind) => notifications.push({ message, kind }),
      setStatus: (text) => statuses.push(text),
      structWorkbench: source,
    },
  }
}

function createSource(document, overrides = {}) {
  const calls = { saveCombination: [], reload: 0 }
  const source = {
    calls,
    document: () => overrides.document?.() ?? document,
    async reload() {
      calls.reload += 1
    },
    async saveCombination(payload) {
      calls.saveCombination.push(payload)
      if (typeof overrides.saveCombination === 'function') return overrides.saveCombination(payload)
      return {
        ok: true,
        action: payload.action,
        combinationName: payload.combination?.name ?? payload.combinationName,
      }
    },
  }
  return source
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 额外加一条非线性静力工况（用来验证 linear-add 的跨类型规则）。 */
function documentWithNonlinear() {
  const document = v4Document()
  return v4Document({
    loadCases: [
      ...document.loadCases,
      {
        name: '非线性',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载样式', factor: 1 }],
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 50,
          loadApplication: 'full',
        },
      },
    ],
  })
}

test('组合对话框：左侧列出全部组合，点选回填；取消删除不写服务端', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source, confirm: () => false })
  const record = host.last()
  await flush()

  const items = findByClass(record.root, 'combination-list-item')
  assert.equal(items.length, v4Document().loadCombinations.length, '列表显示文档里的每一条组合')

  items[0].dispatch('click')
  await flush()
  assert.equal(byClass(record.root, 'combination-name').value, v4Document().loadCombinations[0].name)

  items[1].dispatch('click')
  await flush()
  assert.equal(byClass(record.root, 'combination-name').value, v4Document().loadCombinations[1].name)

  byClass(record.footer, 'combination-delete').dispatch('click')
  await flush()
  assert.equal(source.calls.saveCombination.length, 0, '取消删除不写服务端')
})

test('组合对话框：AI 写入后刷新左列表（有草稿时不覆盖右侧）', async () => {
  const doc = createStubDocument()
  const fixture = v4Document()
  const handlers = new Set()
  const source = createSource(fixture)
  source.on = (event, handler) => {
    if (event !== 'struct/document-changed') return () => {}
    handlers.add(handler)
    return () => handlers.delete(handler)
  }
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()
  await flush()

  byClass(record.root, 'combination-name').value = '正在输入'
  byClass(record.root, 'combination-name').dispatch('input')
  fixture.loadCombinations.push({
    name: 'AI-组合',
    kind: 'linear-add',
    factors: { 恒载: 1 },
  })
  for (const handler of [...handlers]) handler({ invalidated: [] })
  await flush()

  assert.match(record.root.textContent, /AI-组合/, '外部写入后列表刷新')
  assert.equal(byClass(record.root, 'combination-name').value, '正在输入', '草稿不被覆盖')
})

/* ─────────────────────────── 纯函数 ─────────────────────────── */

test('草稿：预填 kind / category / 分项（工况名 → 系数）', () => {
  const draft = draftFromCombination(v4Document().loadCombinations[0])
  assert.equal(draft.name, '基本组合')
  assert.equal(draft.kind, 'envelope')
  assert.equal(draft.category, 'fundamental')
  assert.deepEqual(draft.factors, [
    { caseName: '恒载', factor: '1.2' },
    { caseName: '风载', factor: '1.4' },
  ])
})

test('buildCombinationDefinition：kind 与 category 并列写出；未分类时不写 category', () => {
  const draft = draftFromCombination(v4Document().loadCombinations[1])
  assert.deepEqual(buildCombinationDefinition(draft), {
    name: '标准组合',
    kind: 'linear-add',
    category: 'characteristic',
    factors: { 恒载: 1, 风载: 1 },
  })

  const unclassified = blankCombinationDraft({
    name: '未分类',
    kind: 'envelope',
    factors: [{ caseName: '恒载', factor: '1' }],
  })
  assert.deepEqual(buildCombinationDefinition(unclassified), {
    name: '未分类',
    kind: 'envelope',
    factors: { 恒载: 1 },
  })
})

test('校验：linear-add 引用非线性工况 → error（ADR-0024 §4，不是 warning）', () => {
  const document = documentWithNonlinear()
  const draft = blankCombinationDraft({
    name: '线性叠加',
    kind: 'linear-add',
    factors: [{ caseName: '非线性', factor: '1' }],
  })
  const error = combinationDraftErrors(draft, document).find((item) =>
    item.field.startsWith('factors['),
  )
  assert.ok(error !== undefined)
  assert.match(error.message, /linear-add/)
  assert.match(error.message, /叠加在物理上无效/)
})

test('校验：srss 引用静力工况 → error；envelope 引用非线性 → 允许', () => {
  const document = documentWithNonlinear()
  const srss = blankCombinationDraft({
    name: '平方和',
    kind: 'srss',
    factors: [{ caseName: '恒载', factor: '1' }],
  })
  assert.match(
    combinationDraftErrors(srss, document)[0].message,
    /平方和|静力结果取平方和/,
  )

  const envelope = blankCombinationDraft({
    name: '包络',
    kind: 'envelope',
    factors: [{ caseName: '非线性', factor: '1' }],
  })
  assert.deepEqual(combinationDraftErrors(envelope, document), [])
})

test('校验：空分项 / 系数 0 / 工况不存在 / 名称重复都报错', () => {
  const document = v4Document()
  assert.match(
    combinationDraftErrors(blankCombinationDraft({ name: '空' }), document)[0].message,
    /至少需要一个工况分项/,
  )
  assert.match(
    combinationDraftErrors(
      blankCombinationDraft({
        name: '零系数',
        factors: [{ caseName: '恒载', factor: '0' }],
      }),
      document,
    ).find((error) => error.field === 'factors[0].factor').message,
    /系数是 0/,
  )
  assert.match(
    combinationDraftErrors(
      blankCombinationDraft({
        name: '悬空',
        factors: [{ caseName: '不存在的工况', factor: '1' }],
      }),
      document,
    ).find((error) => error.field === 'factors[0].caseName').message,
    /不在当前文档中/,
  )
  assert.match(
    combinationDraftErrors(blankCombinationDraft({ name: '恒载' }), document).find(
      (error) => error.field === 'name',
    ).message,
    /已被占用/,
  )
})

/* ─────────────────────────── 对话框 ─────────────────────────── */

test('对话框：编辑既有组合预填 kind / category，保存写回两个字段', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source, combination: v4Document().loadCombinations[0] })
  const record = host.last()

  assert.equal(record.options.id, COMBINATION_DIALOG_ID)
  assert.equal(byClass(record.root, 'combination-name').value, '基本组合')
  assert.equal(byClass(record.root, 'combination-kind').value, 'envelope')
  assert.equal(byClass(record.root, 'combination-category').value, 'fundamental')

  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveCombination[0], {
    action: 'update',
    combinationName: '基本组合',
    combination: {
      name: '基本组合',
      kind: 'envelope',
      category: 'fundamental',
      factors: { 恒载: 1.2, 风载: 1.4 },
    },
  })
})

test('对话框：新建选 envelope + 规范类别「标准组合」→ 请求体两个字段都对', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()

  byClass(record.root, 'combination-name').value = '标准组合 2'
  byClass(record.root, 'combination-name').dispatch('input')
  const kind = byClass(record.root, 'combination-kind')
  kind.value = 'envelope'
  kind.dispatch('change')
  const category = byClass(record.root, 'combination-category')
  category.value = 'characteristic'
  category.dispatch('change')
  byClass(record.root, 'combination-add').dispatch('click')
  const caseSelect = byClass(record.root, 'combination-factor-case-0')
  caseSelect.value = '恒载'
  caseSelect.dispatch('change')
  const factor = byClass(record.root, 'combination-factor-value-0')
  factor.value = '1.2'
  factor.dispatch('input')
  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveCombination[0], {
    action: 'create',
    combination: {
      name: '标准组合 2',
      kind: 'envelope',
      category: 'characteristic',
      factors: { 恒载: 1.2 },
    },
  })
  assert.equal(record.isClosed(), true)
})

test('对话框：linear-add 选了非线性工况 → 就地报错、确定禁用、不发请求', async () => {
  const doc = createStubDocument()
  const document = documentWithNonlinear()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()

  byClass(record.root, 'combination-name').value = '线性叠加'
  byClass(record.root, 'combination-name').dispatch('input')
  byClass(record.root, 'combination-add').dispatch('click')
  const caseSelect = byClass(record.root, 'combination-factor-case-0')
  caseSelect.value = '非线性'
  caseSelect.dispatch('change')

  assert.equal(byClass(record.footer, 'combination-ok').disabled, true)
  assert.match(byClass(record.root, 'combination-error').textContent, /叠加在物理上无效/)

  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCombination, [])
})

test('对话框：取消不写；服务端错误原样显示且不关窗', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document(), {
    saveCombination: () => ({
      ok: false,
      error: {
        code: 'combination-invalid',
        message: '荷载组合 基本组合 是 linear-add，但引用了非线性静力工况。',
        field: 'combination.kind',
      },
    }),
  })
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source, combination: v4Document().loadCombinations[0] })
  const record = host.last()

  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()
  assert.match(byClass(record.footer, 'combination-footer-error').textContent, /linear-add/)
  assert.equal(record.isClosed(), false)

  byClass(record.footer, 'combination-cancel').dispatch('click')
  assert.equal(record.isClosed(), true)
})
