/**
 * 工况对话框的单元测试（`node --test` + 最小 DOM 替身）。
 *
 * 钉住的决策点（不是内部实现）：
 *
 *  1. **类型参数随类型切换**：默认线性静力没有阶数输入；切到模态出现 `numModes`；
 *     切到屈曲出现参考工况；未实现类型出现在下拉里但**禁用**且 tooltip 写"未实现"；
 *  2. **继续自**：下拉只列文档里已存在的工况、**排除自己**；线性静力 / 线性时程
 *     禁用「继承」单选框并给出原因；
 *  3. **校验前置**：名称非空 / 唯一、阶数正整数、`dt > 0`、参考工况 / 模态工况
 *     必须存在——不通过时「确定」禁用且红框落在那一个字段上；
 *  4. **写回**：新建走 `action:'create'`、编辑走 `update + caseName`，且请求体是
 *     文档层的 `{ name, type, spec, loads, continuesFrom? }`（不是整份替换文档）；
 *  5. **取消不写**；服务端错误在 footer 原样显示、窗口不关。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CASE_DIALOG_ID,
  CASE_TYPE_OPTIONS,
  buildCaseDefinition,
  caseDraftErrors,
  continuationPolicy,
  draftFromCase,
  openCaseDialog,
  timeLoadRowsOf,
} from '../case-dialog.js'
import { setLocale } from '../i18n.js'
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
    let titleSuffix = null
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix(node) {
        titleSuffix = node
      },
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
  const notifications = []
  const statuses = []
  return {
    host,
    notifications,
    statuses,
    api: {
      openDialog: host.openDialog,
      notify(message, kind) {
        notifications.push({ message, kind })
      },
      setStatus(text) {
        statuses.push(text)
      },
      structWorkbench: source,
    },
  }
}

function createSource(document, overrides = {}) {
  const calls = { saveCase: [], reload: 0 }
  const source = {
    calls,
    document: () => overrides.document?.() ?? document,
    async reload() {
      calls.reload += 1
    },
    async saveCase(payload) {
      calls.saveCase.push(payload)
      if (typeof overrides.saveCase === 'function') return overrides.saveCase(payload)
      return { ok: true, action: payload.action, caseName: payload.loadCase?.name ?? payload.caseName }
    },
  }
  return source
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function maybeClass(root, className) {
  return findByClass(root, className)[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/* ─────────────────────────── 纯函数：草稿 / 校验 ─────────────────────────── */

test('类型下拉：11 种类型都在，4 种未实现类型禁用且 tooltip 写"未实现"', () => {
  assert.equal(CASE_TYPE_OPTIONS.length, 11)
  const disabled = CASE_TYPE_OPTIONS.filter((option) => option.disabled === true)
  assert.deepEqual(
    disabled.map((option) => option.value),
    ['moving-load', 'steady-state', 'psd', 'hyperstatic'],
  )
  for (const option of disabled) {
    assert.match(option.title, /未实现/)
    assert.match(option.label, /未实现/)
  }
})

test('续算策略：线性静力 / 线性时程禁止；非线性静力 / 非线性直接积分时程允许', () => {
  assert.equal(continuationPolicy('linear-static').allowed, false)
  assert.match(continuationPolicy('linear-static').reason, /线性静力/)
  assert.equal(
    continuationPolicy('time-history', { linearity: 'linear' }).allowed,
    false,
  )
  assert.equal(
    continuationPolicy('time-history', { linearity: 'nonlinear' }).allowed,
    true,
  )
  assert.equal(continuationPolicy('nonlinear-static').allowed, true)
  assert.equal(continuationPolicy('modal').allowed, false)
});

test('草稿：从既有工况预填名称 / 类型 / 样式引用 / 专属参数', () => {
  const document = v4Document()
  const draft = draftFromCase(document.loadCases[0])
  assert.equal(draft.name, '恒载')
  assert.equal(draft.type, 'linear-static')
  assert.deepEqual(draft.loads, [{ pattern: '恒载样式', factor: '1' }])
  assert.equal(draft.initial, 'zero')

  const modal = draftFromCase(document.loadCases[2])
  assert.equal(modal.params.numModes, '6')
  assert.equal(modal.params.massSource, 'dead')
  assert.equal(modal.params.method, 'eigen')
})

test('校验：名称空 / 重复、阶数非正整数、dt=0、参考工况不存在都报错', () => {
  const document = v4Document()
  const blank = draftFromCase({
    name: '',
    type: 'linear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec: { type: 'linear-static' },
  })
  assert.match(
    caseDraftErrors(blank, document).find((error) => error.field === 'name').message,
    /不能为空/,
  )

  const duplicated = { ...blank, name: '恒载' }
  assert.match(
    caseDraftErrors(duplicated, document).find((error) => error.field === 'name').message,
    /已存在/,
  )

  const modal = draftFromCase({
    name: '模态 2',
    type: 'modal',
    spec: { type: 'modal', numModes: 0, massSource: 'dead', method: 'eigen' },
  })
  assert.match(
    caseDraftErrors(modal, document).find((error) => error.field === 'spec.numModes').message,
    /正整数/,
  )

  const buckling = draftFromCase({
    name: '屈曲',
    type: 'buckling',
    spec: { type: 'buckling', numModes: 2, referenceCase: '不存在的工况' },
  })
  assert.match(
    caseDraftErrors(buckling, document).find((error) => error.field === 'spec.referenceCase').message,
    /不在当前文档中/,
  )

  const timeHistory = draftFromCase({
    name: '时程',
    type: 'time-history',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0,
      steps: 100,
    },
  })
  assert.match(
    caseDraftErrors(timeHistory, document).find((error) => error.field === 'spec.dt').message,
    /dt 必须是 > 0/,
  )
})

test('校验：线性静力下选「继承」被拒绝，且提示指向 ADR-0024 §3', () => {
  const document = v4Document()
  const draft = draftFromCase({
    name: '新线性工况',
    type: 'linear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    continuesFrom: '恒载',
    spec: { type: 'linear-static' },
  })
  const error = caseDraftErrors(draft, document).find((item) => item.field === 'continuesFrom')
  assert.ok(error !== undefined)
  assert.match(error.message, /线性静力从零状态开始/)
})

test('buildCaseDefinition：模态写出 numModes / 质量源 / 方法，不认识的类型抛错', () => {
  const draft = draftFromCase({
    name: '模态 6 阶',
    type: 'modal',
    spec: { type: 'modal', numModes: 6, massSource: 'dead+live', method: 'ritz' },
  })
  assert.deepEqual(buildCaseDefinition(draft), {
    name: '模态 6 阶',
    type: 'modal',
    spec: { type: 'modal', numModes: 6, massSource: 'dead+live', method: 'ritz' },
  })

  assert.throws(
    () =>
      buildCaseDefinition(
        draftFromCase({ name: '移动', type: 'moving-load', spec: { type: 'moving-load' } }),
      ),
    /未实现/,
  )
})

/* ─────────────────────────── 对话框行为 ─────────────────────────── */

test('对话框：预填文档里的工况，类型参数随类型切换重建', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[0] })
  const record = host.last()

  assert.equal(record.options.id, CASE_DIALOG_ID)
  assert.equal(byClass(record.root, 'case-name').value, '恒载')
  assert.equal(byClass(record.root, 'case-type').value, 'linear-static')
  assert.equal(maybeClass(record.root, 'case-param-spec-numModes'), undefined)
  assert.match(byClass(record.root, 'case-params-note').textContent, /线性静力没有专属参数/)

  // 切到模态：出现阶数 / 质量源 / 方法。
  const typeSelect = byClass(record.root, 'case-type')
  typeSelect.value = 'modal'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-param-spec-numModes').value, '6')
  assert.equal(byClass(record.root, 'case-param-spec-massSource').value, 'dead')
  assert.equal(byClass(record.root, 'case-param-spec-method').value, 'eigen')
})

test('对话框：「继续自」下拉只列已存在工况并排除自己，线性静力下单选被禁用', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[0] })
  const record = host.last()

  const zeroInput = byClass(record.root, 'case-initial-zero-input')
  const continueInput = byClass(record.root, 'case-initial-continue-input')
  const continueSelect = byClass(record.root, 'case-continues-from')
  assert.equal(continueInput.disabled, true, '线性静力禁止续算')
  assert.equal(continueSelect.disabled, true)
  assert.match(byClass(record.root, 'case-initial-hint').textContent, /线性静力从零状态开始/)

  const values = continueSelect.childNodes
    .filter((node) => node.nodeType === 1)
    .map((node) => node.value)
  assert.deepEqual(values, ['', '风载', '模态'], '不含自己（恒载）')

  // 切到非线性静力：允许继承，下拉出现「风载 / 模态」；恒载仍被排除。
  const typeSelect = byClass(record.root, 'case-type')
  typeSelect.value = 'nonlinear-static'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-initial-continue-input').disabled, false)
  assert.equal(byClass(record.root, 'case-initial-zero-input').disabled, false)
  const nextSelect = byClass(record.root, 'case-continues-from')
  assert.deepEqual(
    nextSelect.childNodes.filter((node) => node.nodeType === 1).map((node) => node.value),
    ['', '风载', '模态'],
  )
})

test('对话框：新建线性静力 → create 请求体，确定后关窗', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host, statuses } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  byClass(record.root, 'case-name').value = '恒载 2'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()

  // 还没有样式引用：线性静力必须至少引用一个样式 → 不提交。
  assert.deepEqual(source.calls.saveCase, [])
  assert.match(byClass(record.root, 'case-error').textContent, /至少引用一个荷载样式/)

  byClass(record.root, 'case-load-add').dispatch('click')
  const patternSelect = byClass(record.root, 'case-load-pattern-0')
  patternSelect.value = '恒载样式'
  patternSelect.dispatch('change')
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveCase, [
    {
      action: 'create',
      loadCase: {
        name: '恒载 2',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        loads: [{ pattern: '恒载样式', factor: 1 }],
      },
    },
  ])
  assert.equal(record.isClosed(), true)
  assert.match(statuses.at(-1), /已保存荷载工况「恒载 2」/)
})

test('对话框：编辑走 update + caseName；「应用」保存后不关窗', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[0] })
  const record = host.last()

  byClass(record.root, 'case-load-factor-0').value = '1.5'
  byClass(record.root, 'case-load-factor-0').dispatch('input')
  byClass(record.footer, 'case-apply').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveCase[0], {
    action: 'update',
    caseName: '恒载',
    loadCase: {
      name: '恒载',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      loads: [{ pattern: '恒载样式', factor: 1.5 }],
    },
  })
  assert.equal(record.isClosed(), false, '「应用」不关窗')
})

test('对话框：模态阶数非法时红框 + 禁用确定；改回正整数后恢复', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[2] })
  const record = host.last()

  const numModes = byClass(record.root, 'case-param-spec-numModes')
  numModes.value = '0'
  numModes.dispatch('input')
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  assert.match(byClass(record.root, 'case-error').textContent, /正整数/)
  assert.equal(numModes.style.borderColor, '#e05c5c')

  numModes.value = '6'
  numModes.dispatch('input')
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
})

test('对话框：屈曲参考工况可以键入不存在的名字，校验拒绝并给出「不在当前文档中」', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  const typeSelect = byClass(record.root, 'case-type')
  typeSelect.value = 'buckling'
  typeSelect.dispatch('change')
  byClass(record.root, 'case-name').value = '屈曲'
  byClass(record.root, 'case-name').dispatch('input')

  const reference = byClass(record.root, 'case-param-spec-referenceCase')
  reference.value = '不存在的工况'
  reference.dispatch('input')
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  assert.match(byClass(record.root, 'case-error').textContent, /不在当前文档中/)

  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCase, [], '校验不通过时一个请求都不发')
})

test('对话框：取消不写任何东西', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  byClass(record.root, 'case-name').value = '不保存的工况'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.footer, 'case-cancel').dispatch('click')
  assert.equal(record.isClosed(), true)
  assert.deepEqual(source.calls.saveCase, [])
})

test('对话框：服务端错误在 footer 原样显示、窗口不关', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document(), {
    saveCase: () => ({
      ok: false,
      error: {
        code: 'case-invalid',
        message: '荷载工况 恒载 的 spec.referenceCase 指向不存在的工况；请修正。',
        field: 'case.spec',
      },
    }),
  })
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[0] })
  const record = host.last()

  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()
  assert.match(byClass(record.footer, 'case-footer-error').textContent, /指向不存在的工况/)
  assert.equal(record.isClosed(), false)
})

test('对话框：没有 saveCase 的数据源时提示缺端点，不弹空表单', () => {
  const doc = createStubDocument()
  const notifications = []
  const api = {
    openDialog: () => {
      throw new Error('不该打开')
    },
    notify: (message, kind) => notifications.push({ message, kind }),
    structWorkbench: { document: () => v4Document() },
  }
  assert.equal(openCaseDialog(api, {}), undefined)
  assert.match(notifications[0].message, /saveCase/)
})

test('对话框：左侧列出文档里的既有工况，点击载入表单，「+ 新建」清空', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  const items = findByClass(record.root, 'case-list-item')
  assert.equal(items.length, 3, '文档里 3 条工况都应出现')
  assert.deepEqual(
    items.map((item) => item.dataset.caseName),
    ['恒载', '风载', '模态'],
  )

  items[2].dispatch('click')
  assert.equal(byClass(record.root, 'case-name').value, '模态')
  assert.equal(byClass(record.root, 'case-type').value, 'modal')
  assert.equal(byClass(record.root, 'case-param-spec-numModes').value, '6')

  byClass(record.root, 'case-list-new').dispatch('click')
  assert.equal(byClass(record.root, 'case-name').value, '')
  assert.equal(byClass(record.root, 'case-type').value, 'linear-static')
})

/* ───────────── 时程荷载：结构化编辑器（施加点 = 构件端点）───────────── */

test('时程荷载：文档里的 target 荷载 → 结构化行；旧 node 荷载保留为只读备忘', () => {
  const targetRows = timeLoadRowsOf([
    { target: { member: 2, end: 'i' }, dof: 3, kind: 'trig', a: 500, b: 0.5, c: 0.25 },
  ])
  assert.deepEqual(targetRows, [
    { member: '2', end: 'i', dof: '3', kind: 'trig', a: '500', b: '0.5', c: '0.25' },
  ])

  const legacyRows = timeLoadRowsOf([{ node: 7, dof: 2, kind: 'const', a: 1000 }])
  assert.deepEqual(legacyRows, [
    { member: '', end: 'j', dof: '2', kind: 'const', a: '1000', b: '', c: '', node: '7' },
  ])
})

test('buildCaseDefinition：时程荷载写成 target；const 不带 b/c，旧结点号备忘原样带回', () => {
  const constDraft = draftFromCase({
    name: '时程',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
  })
  constDraft.params.timeLoads = [
    { member: '1', end: 'i', dof: '2', kind: 'const', a: '1000', b: '9', c: '9', node: '5' },
  ]
  assert.deepEqual(buildCaseDefinition(constDraft).spec.loads, [
    { target: { member: 1, end: 'i' }, dof: 2, kind: 'const', a: 1000, node: 5 },
  ])

  const trigDraft = draftFromCase({
    name: '时程 2',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
  })
  trigDraft.params.timeLoads = [
    { member: '1', end: 'j', dof: '0', kind: 'trig', a: '200', b: '0.5', c: '0.1' },
  ]
  assert.deepEqual(buildCaseDefinition(trigDraft).spec.loads, [
    { target: { member: 1, end: 'j' }, dof: 0, kind: 'trig', a: 200, b: 0.5, c: 0.1 },
  ])
})

test('校验：时程荷载行非法时就地报错（缺构件 / dof 越界 / trig 周期 / a 空）', () => {
  const document = v4Document()
  const draft = draftFromCase({
    name: '时程',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
  })
  draft.params.timeLoads = [
    { member: '', end: 'j', dof: '2', kind: 'const', a: '1000', node: '3' },
    { member: '1', end: 'j', dof: '6', kind: 'const', a: '1000' },
    { member: '1', end: 'j', dof: '2', kind: 'trig', a: '1000', b: '0', c: '' },
    { member: '99', end: 'j', dof: '2', kind: 'const', a: '' },
  ]
  const errors = caseDraftErrors(draft, document)
  const field = (name) => errors.find((error) => error.field === name)?.message ?? ''
  assert.match(field('spec.timeLoads.0.member'), /没有选择施加构件/)
  assert.match(field('spec.timeLoads.0.member'), /#1/, '错误要给可选构件')
  assert.match(field('spec.timeLoads.1.dof'), /0–5 的整数/)
  assert.match(field('spec.timeLoads.2.b'), /周期 b 必须是 > 0/)
  assert.match(field('spec.timeLoads.3.member'), /不在当前文档中/)
  assert.match(field('spec.timeLoads.3.a'), /幅值 a 必须是有限数/)
})

test('对话框：时程荷载结构化编辑——构件下拉取自文档，波形切换只显示用到的参数', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()

  // 还没有行：给空态说明，添加按钮可点。
  assert.match(byClass(record.root, 'case-th-empty').textContent, /还没有时程荷载/)
  byClass(record.root, 'case-th-add').dispatch('click')

  const memberSelect = byClass(record.root, 'case-th-member-0')
  const labels = memberSelect.childNodes
    .filter((node) => node.nodeType === 1)
    .map((node) => node.textContent)
  assert.ok(
    labels.some((label) => label.includes('#1') && label.includes('框架') && label.includes('C1')),
    `构件下拉要显示 #id 类型 名称，实际：${labels.join(' / ')}`,
  )
  assert.ok(
    labels.some((label) => label.includes('(0,0,0)→(0,0,4)')),
    '构件下拉要显示起点→终点坐标',
  )
  assert.equal(memberSelect.value, '1', '新行缺省锚在第一根构件上')
  assert.equal(byClass(record.root, 'case-th-dof-0').value, '2', '缺省方向 UZ')
  // const：只有 a，没有 b / c。
  assert.ok(maybeClass(record.root, 'case-th-a-0'))
  assert.equal(maybeClass(record.root, 'case-th-b-0'), undefined)
  assert.equal(maybeClass(record.root, 'case-th-c-0'), undefined)

  // 切到简谐：出现周期 b 与相位 c。
  const kindSelect = byClass(record.root, 'case-th-kind-0')
  kindSelect.value = 'trig'
  kindSelect.dispatch('change')
  assert.ok(maybeClass(record.root, 'case-th-b-0'), '简谐需要周期 b')
  assert.ok(maybeClass(record.root, 'case-th-c-0'), '简谐需要相位 c')
  assert.equal(byClass(record.root, 'case-th-b-0').placeholder, '周期 b (s)')
})

test('对话框：新建时程工况 → 保存请求体里 spec.loads 是构件端点 + 方向 + 波形', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()

  byClass(record.root, 'case-name').value = '时程'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-th-add').dispatch('click')
  byClass(record.root, 'case-th-a-0').value = '1000'
  byClass(record.root, 'case-th-a-0').dispatch('input')
  // 施加点改成 i 端，方向改成 UZ（缺省就是 UZ，这里显式走一遍交互）。
  const endSelect = byClass(record.root, 'case-th-end-0')
  endSelect.value = 'i'
  endSelect.dispatch('change')
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveCase, [
    {
      action: 'create',
      loadCase: {
        name: '时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 100,
          loads: [{ target: { member: 1, end: 'i' }, dof: 2, kind: 'const', a: 1000 }],
        },
      },
    },
  ])
  assert.equal(record.isClosed(), true)
})

test('对话框：时程荷载行非法就地标红 + 行内说明，且确定被禁用', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()

  byClass(record.root, 'case-name').value = '时程'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-th-add').dispatch('click')

  const memberSelect = byClass(record.root, 'case-th-member-0')
  memberSelect.value = ''
  memberSelect.dispatch('change')

  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  const error = byClass(record.root, 'case-th-error-0')
  assert.match(error.textContent, /没有选择施加构件/)
  assert.equal(error.style.display, 'block', '行内错误必须显示')
  assert.equal(byClass(record.root, 'case-th-row-0').style.borderColor, '#e05c5c')

  memberSelect.value = '1'
  memberSelect.dispatch('change')
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
})

test('对话框：时程积分方法切到模态叠加后，立刻出现「模态工况」输入框（否则永远填不上）', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()

  assert.equal(maybeClass(record.root, 'case-param-spec-modalCase'), undefined)
  const method = byClass(record.root, 'case-param-spec-thMethod')
  method.value = 'modal'
  method.dispatch('change')
  assert.ok(
    maybeClass(record.root, 'case-param-spec-modalCase'),
    '切到模态叠加必须出现模态工况输入框',
  )
})


/* ─────────────────────────── 语言切换（R2） ─────────────────────────── */

test('i18n：英文下对话框底部按钮是 Cancel / Apply / OK，切回中文恢复', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  try {
    setLocale('en-US')
    openCaseDialog(api, { source })
    const record = host.last()
    assert.equal(byClass(record.footer, 'case-cancel').textContent, 'Cancel')
    assert.equal(byClass(record.footer, 'case-apply').textContent, 'Apply')
    assert.equal(byClass(record.footer, 'case-ok').textContent, 'OK')
  } finally {
    setLocale('zh-CN')
  }

  openCaseDialog(api, { source })
  const record = host.last()
  assert.equal(byClass(record.footer, 'case-cancel').textContent, '取消')
  assert.equal(byClass(record.footer, 'case-ok').textContent, '确定')
})
