/**
 * 时程工况「样式 + 时程函数」输入的**决策点**测试。
 *
 * 钉住：
 *  1. 新式时程荷载表 = 荷载样式 + 时程函数 + 系数，不再逐点填施加点 / 波形；
 *  2. 被引用样式必须只含节点荷载，否则行内报错（不静默忽略线 / 面 / 温度…）；
 *  3. 地面加速度 = 方向 + 函数 + 系数；只有它是合法激励；
 *  4. 旧版 `spec.loads` / `spec.groundMotion` 只读展示 + 「清除旧定义」；
 *     新旧输入不能同时保存（会被施加两次）；
 *  5. 保存形状：新字段写 `timeHistoryLoads` / `groundMotionFunction`，
 *     旧字段在未清除时原样保留、清除后消失；
 *  6. 函数 / 样式被删后引用失效在行内报错，保存被拦。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blankGroundMotionFunctionDraft,
  buildCaseDefinition,
  caseDraftErrors,
  draftFromCase,
  groundMotionFunctionErrors,
  groundMotionFunctionFromDraft,
  missingDensityMaterials,
  openCaseDialog,
  timeHistoryLoadRowErrors,
  timeHistoryLoadRowsOf,
  timeHistoryLoadsFromRows,
} from '../case-dialog.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'
import { sampleDocument, v4Document } from './fixtures.js'

/* ─────────────────────────── 替身（与 case-dialog.test.js 同构） ─────────────────────────── */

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
  return {
    host,
    api: {
      openDialog: host.openDialog,
      ui: createTestDialogUi(doc),
      notify() {},
      setStatus() {},
      structWorkbench: source,
    },
  }
}

function createSource(document, overrides = {}) {
  const calls = { saveCase: [] }
  const source = {
    calls,
    document: () => overrides.document?.() ?? document,
    async reload() {},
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

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 一条只含节点荷载的样式 + 两个时程函数（正弦 / 表格）。 */
function timeHistoryDocument(overrides = {}) {
  const document = v4Document()
  return {
    ...document,
    patterns: [
      ...document.patterns,
      {
        id: 42,
        name: '节点样式',
        kind: 'seismic',
        loads: [
          { kind: 'nodal', member: 1, end: 'j', components: { fx: 1000, fz: 2000 } },
        ],
      },
    ],
    timeFunctions: [
      { id: 60, name: '正弦', kind: 'trig', a: 1, b: 0.5, c: 0 },
      { id: 61, name: '记录', kind: 'table', points: [{ t: 0, a: 0 }, { t: 1, a: 2 }] },
    ],
    ...overrides,
  }
}

/** 新建一条时程工况并加一行时程荷载。 */
function openTimeHistoryCase(document = timeHistoryDocument()) {
  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '时程'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-th-add').dispatch('click')
  return { record, source }
}

/* ─────────────────────────── 草稿 / 形状 ─────────────────────────── */

test('草稿缺省：新式时程荷载为空、地面加速度未启用；旧字段同样为空', () => {
  const draft = draftFromCase({
    name: '时程',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
  })
  assert.deepEqual(draft.params.timeHistoryLoads, [])
  assert.equal(draft.params.groundMotionFunction.enabled, false)
  assert.deepEqual(draft.params.timeLoads, [])
  assert.equal(draft.params.legacyCleared, false)
})

test('旧文档回填：timeHistoryLoads / groundMotionFunction 与 legacy 字段互不覆盖', () => {
  const draft = draftFromCase({
    name: '时程',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 100,
      timeHistoryLoads: [{ pattern: '节点样式', function: '正弦', scale: 2 }],
      groundMotionFunction: { dof: 'UY', function: '记录', scale: 0.5 },
      loads: [{ target: { member: 1, end: 'i' }, dof: 2, kind: 'const', a: 1 }],
    },
  })
  assert.deepEqual(draft.params.timeHistoryLoads, [
    { pattern: '节点样式', function: '正弦', scale: '2' },
  ])
  assert.deepEqual(draft.params.groundMotionFunction, {
    enabled: true,
    dof: 'UY',
    function: '记录',
    scale: '0.5',
  })
  // 旧字段仍回填为只读行——用户能看到"它还在"，只是不能逐点编辑。
  assert.equal(draft.params.timeLoads.length, 1)
})

test('timeHistoryLoadsFromRows：系数 1 / 缺省不写，其它数值写成 number', () => {
  assert.deepEqual(
    timeHistoryLoadsFromRows([
      { pattern: '节点样式', function: '正弦', scale: '1' },
      { pattern: '节点样式', function: '记录', scale: '2.5' },
    ]),
    [
      { pattern: '节点样式', function: '正弦' },
      { pattern: '节点样式', function: '记录', scale: 2.5 },
    ],
  )
  assert.deepEqual(timeHistoryLoadRowsOf([{ pattern: 'a', function: 'b' }]), [
    { pattern: 'a', function: 'b', scale: '1' },
  ])
})

/* ─────────────────────────── 校验 ─────────────────────────── */

test('校验：样式 / 函数缺失与悬空引用 → 行内字段错误', () => {
  const document = timeHistoryDocument()
  const rows = [
    { pattern: '', function: '', scale: '1' },
    { pattern: '不在文档', function: '也不在', scale: '1' },
  ]
  const errors = timeHistoryLoadRowErrors(rows, document)
  const field = (name) => errors.find((error) => error.field === name)?.message ?? ''
  assert.match(field('spec.timeHistoryLoads.0.pattern'), /没有选择荷载样式/)
  assert.match(field('spec.timeHistoryLoads.0.pattern'), /"节点样式"/, '错误要列可用样式')
  assert.match(field('spec.timeHistoryLoads.0.function'), /没有选择时程函数/)
  assert.match(field('spec.timeHistoryLoads.1.pattern'), /不在当前文档中/)
  assert.match(field('spec.timeHistoryLoads.1.function'), /不在当前文档中/)
})

test('校验：被引用样式含线 / 面 / 温度 → 明确拒绝（不静默忽略）', () => {
  const document = timeHistoryDocument()
  document.patterns = [
    ...document.patterns,
    {
      id: 43,
      name: '线样式',
      kind: 'live',
      loads: [{ kind: 'line', member: 1, direction: 'global-z', q: -5 }],
    },
    {
      id: 44,
      name: '空样式',
      kind: 'live',
      loads: [],
    },
  ]
  const errors = timeHistoryLoadRowErrors(
    [
      { pattern: '线样式', function: '正弦', scale: '1' },
      { pattern: '空样式', function: '正弦', scale: '1' },
    ],
    document,
  )
  assert.match(
    errors.find((error) => error.field === 'spec.timeHistoryLoads.0.pattern')?.message ?? '',
    /暂只支持节点荷载样式/,
  )
  assert.match(
    errors.find((error) => error.field === 'spec.timeHistoryLoads.1.pattern')?.message ?? '',
    /没有节点荷载/,
  )
})

test('校验：系数 0 / 空 / 非数都是错误（0 等于不施加）', () => {
  const document = timeHistoryDocument()
  const rows = [
    { pattern: '节点样式', function: '正弦', scale: '0' },
    { pattern: '节点样式', function: '正弦', scale: '' },
    { pattern: '节点样式', function: '正弦', scale: 'abc' },
  ]
  const errors = timeHistoryLoadRowErrors(rows, document)
  for (const index of [0, 1, 2]) {
    assert.match(
      errors.find((error) => error.field === `spec.timeHistoryLoads.${index}.scale`)?.message ?? '',
      /非零数/,
    )
  }
})

test('校验：地面加速度函数的方向 / 函数 / 系数各自报错', () => {
  const document = timeHistoryDocument()
  const params = {
    groundMotionFunction: { enabled: true, dof: 'RX', function: '不存在', scale: '0' },
  }
  const errors = groundMotionFunctionErrors(params, document)
  assert.match(errors.find((error) => error.field === 'spec.groundMotionFunction.dof')?.message ?? '', /UX \/ UY \/ UZ/)
  assert.match(
    errors.find((error) => error.field === 'spec.groundMotionFunction.function')?.message ?? '',
    /不在当前文档中/,
  )
  assert.match(
    errors.find((error) => error.field === 'spec.groundMotionFunction.scale')?.message ?? '',
    /非零数/,
  )
})

test('校验：没有激励时一个 error；只有地面加速度函数是合法激励', () => {
  const document = timeHistoryDocument()
  const empty = draftFromCase({
    name: '时程',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
  })
  const emptyErrors = caseDraftErrors(empty, document)
  assert.ok(
    emptyErrors.some((error) => error.field === 'spec.timeHistoryLoads' && /没有任何激励/.test(error.message)),
    '空时程工况必须报"没有激励"',
  )

  empty.params.groundMotionFunction = {
    enabled: true,
    dof: 'UZ',
    function: '正弦',
    scale: '1',
  }
  assert.deepEqual(caseDraftErrors(empty, document), [])
})

test('校验：旧定义存在时，新输入会被拦截（避免施加两次）', () => {
  const document = timeHistoryDocument()
  const draft = draftFromCase({
    name: '旧时程',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 100,
      loads: [{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1000 }],
    },
  })
  draft.params.timeHistoryLoads = [{ pattern: '节点样式', function: '正弦', scale: '1' }]
  const errors = caseDraftErrors(draft, document)
  assert.match(
    errors.find((error) => error.field === 'spec.timeHistoryLoads')?.message ?? '',
    /新旧输入不能同时保存/,
  )

  // 仅保留旧定义 → 合法（legacy 仍可单独使用）。
  draft.params.timeHistoryLoads = []
  assert.deepEqual(caseDraftErrors(draft, document), [])
})

/* ─────────────────────────── 对话框 ─────────────────────────── */

test('对话框：时程荷载表 = 样式下拉 + 函数下拉 + 系数；添加 / 删除行', () => {
  const { record } = openTimeHistoryCase()
  const patternLabels = byClass(record.root, 'case-th-pattern-0')
    .childNodes.filter((node) => node.nodeType === 1)
    .map((node) => node.textContent)
  assert.ok(patternLabels.some((label) => label.includes('节点样式')), '样式下拉取自文档')
  const functionLabels = byClass(record.root, 'case-th-function-0')
    .childNodes.filter((node) => node.nodeType === 1)
    .map((node) => node.textContent)
  assert.ok(functionLabels.some((label) => label.includes('正弦')), '函数下拉取自文档')
  assert.equal(byClass(record.root, 'case-th-scale-0').value, '1', '系数缺省 1')

  // 加第二行 → 出现 1 号行；删第一行 → 原来的第二行前移。
  byClass(record.root, 'case-th-add').dispatch('click')
  assert.ok(maybeClass(record.root, 'case-th-pattern-1'))
  byClass(record.root, 'case-th-pattern-1').value = '节点样式'
  byClass(record.root, 'case-th-pattern-1').dispatch('change')
  byClass(record.root, 'case-th-function-1').value = '记录'
  byClass(record.root, 'case-th-function-1').dispatch('change')
  byClass(record.root, 'case-th-remove-0').dispatch('click')
  assert.equal(maybeClass(record.root, 'case-th-pattern-1'), undefined)
  assert.equal(byClass(record.root, 'case-th-function-0').value, '记录', '删除后索引重排')
})

test('对话框：函数被删后引用悬空 → 行内报错 + 下拉保留"不在文档中"', () => {
  const document = timeHistoryDocument()
  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  const loadCase = {
    name: '时程',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 100,
      timeHistoryLoads: [{ pattern: '节点样式', function: '已删除函数', scale: 1 }],
    },
  }
  openCaseDialog(api, { source, case: loadCase })
  const record = host.last()
  const options = byClass(record.root, 'case-th-function-0')
    .childNodes.filter((node) => node.nodeType === 1)
    .map((node) => node.textContent)
  assert.ok(options.some((label) => label.includes('已删除函数') && label.includes('不在当前文档中')))
  assert.match(byClass(record.root, 'case-th-error-0').textContent, /不在当前文档中/)
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
})

test('对话框：地面加速度函数启用后出现方向 / 函数 / 系数；方向只有 UX/UY/UZ', () => {
  const doc = createStubDocument()
  const source = createSource(timeHistoryDocument())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '地震'
  byClass(record.root, 'case-name').dispatch('input')

  assert.equal(byClass(record.root, 'case-gm-function-enabled').checked, false)
  assert.equal(maybeClass(record.root, 'case-gm-function-dof'), undefined, '未启用时不显示方向')

  byClass(record.root, 'case-gm-function-enabled').checked = true
  byClass(record.root, 'case-gm-function-enabled').dispatch('change')
  const dofs = byClass(record.root, 'case-gm-function-dof')
    .childNodes.filter((node) => node.nodeType === 1)
    .map((node) => node.value)
  assert.deepEqual(dofs, ['UX', 'UY', 'UZ'], '只有平动')
  assert.equal(byClass(record.root, 'case-gm-function-scale').value, '1')
  // 选一个函数后：只有地面加速度也是合法激励，不报"没有激励"。
  byClass(record.root, 'case-gm-function-function').value = '正弦'
  byClass(record.root, 'case-gm-function-function').dispatch('change')
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
})

test('保存：地面加速度函数形状 = { dof, function, scale }，不写旧 groundMotion', async () => {
  const doc = createStubDocument()
  const source = createSource(timeHistoryDocument())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '地震'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-gm-function-enabled').checked = true
  byClass(record.root, 'case-gm-function-enabled').dispatch('change')
  byClass(record.root, 'case-gm-function-dof').value = 'UY'
  byClass(record.root, 'case-gm-function-dof').dispatch('change')
  byClass(record.root, 'case-gm-function-function').value = '正弦'
  byClass(record.root, 'case-gm-function-function').dispatch('change')
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()

  const spec = source.calls.saveCase[0].loadCase.spec
  assert.deepEqual(spec.groundMotionFunction, { dof: 'UY', function: '正弦' })
  assert.equal('groundMotion' in spec, false)
  assert.equal('timeHistoryLoads' in spec, false)
})

test('保存：系数缺省 1 不写；表格函数只写函数名（波形定义在函数上）', async () => {
  const doc = createStubDocument()
  const source = createSource(timeHistoryDocument())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '时程'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-th-add').dispatch('click')
  byClass(record.root, 'case-th-pattern-0').value = '节点样式'
  byClass(record.root, 'case-th-pattern-0').dispatch('change')
  byClass(record.root, 'case-th-function-0').value = '记录'
  byClass(record.root, 'case-th-function-0').dispatch('change')
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveCase[0].loadCase.spec.timeHistoryLoads, [
    { pattern: '节点样式', function: '记录' },
  ])
})

test('保存：旧定义 + 清除标记 → 旧字段消失、新字段生效', () => {
  const originalSpec = {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: 0.01,
    steps: 100,
    loads: [{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1000 }],
    groundMotion: { dof: 'UX', kind: 'const', a: 0.1 },
  }
  const draft = draftFromCase({ name: '旧时程', type: 'time-history', spec: originalSpec })
  draft.originalType = 'time-history'
  draft.originalSpec = originalSpec
  draft.params.legacyCleared = true
  draft.params.timeHistoryLoads = [{ pattern: '节点样式', function: '正弦', scale: '1' }]
  const spec = buildCaseDefinition(draft).spec
  assert.equal('loads' in spec, false)
  assert.equal('groundMotion' in spec, false)
  assert.deepEqual(spec.timeHistoryLoads, [{ pattern: '节点样式', function: '正弦' }])
})

test('切换工况：A→B→A 时新式行与地面加速度正确回填，不串数据', () => {
  const document = timeHistoryDocument()
  const caseA = {
    name: 'A',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 100,
      timeHistoryLoads: [{ pattern: '节点样式', function: '正弦', scale: 2 }],
    },
  }
  const caseB = {
    name: 'B',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.02,
      steps: 50,
      groundMotionFunction: { dof: 'UZ', function: '记录', scale: 0.5 },
    },
  }
  document.loadCases = [...document.loadCases, caseA, caseB]
  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: caseA })
  const record = host.last()
  const pick = (name) => {
    const row = findByClass(record.root, 'case-list-item').find((node) =>
      node.textContent.includes(name),
    )
    assert.ok(row, `工况列表里应有 ${name}`)
    row.dispatch('click')
  }
  pick('B')
  assert.equal(byClass(record.root, 'case-gm-function-enabled').checked, true)
  assert.equal(byClass(record.root, 'case-gm-function-function').value, '记录')
  assert.equal(maybeClass(record.root, 'case-th-pattern-0'), undefined)
  pick('A')
  assert.equal(byClass(record.root, 'case-gm-function-enabled').checked, false)
  assert.equal(byClass(record.root, 'case-th-pattern-0').value, '节点样式')
  assert.equal(byClass(record.root, 'case-th-function-0').value, '正弦')
  assert.equal(byClass(record.root, 'case-th-scale-0').value, '2')
})

test('空态：没有样式 / 函数时给出可操作提示（去哪新建）', () => {
  const document = { ...v4Document(), patterns: [] } // 没有样式、没有时程函数
  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-th-add').dispatch('click')
  const hint = byClass(record.root, 'case-th-missing').textContent
  assert.match(hint, /荷载样式/)
  assert.match(hint, /时程函数/)
})

test('缺密度材料：地面加速度函数提示缺密度（只 warning，不拦保存）', () => {
  // v8：地振动函数提示要从截面 parts 解析材料密度；用 v8 样例文档 +
  // 一个时程函数，避免再维护一份旧形状夹具。
  const document = sampleDocument()
  document.timeFunctions = [{ id: 60, name: '正弦', kind: 'trig', a: 1, b: 0.5, c: 0 }]
  delete document.materials[0].elastic.density
  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '地震'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-gm-function-enabled').checked = true
  byClass(record.root, 'case-gm-function-enabled').dispatch('change')
  byClass(record.root, 'case-gm-function-function').value = '正弦'
  byClass(record.root, 'case-gm-function-function').dispatch('change')
  assert.match(byClass(record.root, 'case-gm-function-density').textContent, /C30/)
  assert.equal(byClass(record.footer, 'case-ok').disabled, false, '缺密度只 warning，不拦保存')
})

test('导出：blankGroundMotionFunctionDraft / groundMotionFunctionFromDraft 形状稳定', () => {
  assert.deepEqual(blankGroundMotionFunctionDraft(), {
    enabled: false,
    dof: 'UX',
    function: '',
    scale: '1',
  })
  assert.equal(groundMotionFunctionFromDraft({ groundMotionFunction: blankGroundMotionFunctionDraft() }), undefined)
  assert.deepEqual(
    groundMotionFunctionFromDraft({
      groundMotionFunction: { enabled: true, dof: 'UY', function: '正弦', scale: '2' },
    }),
    { dof: 'UY', function: '正弦', scale: 2 },
  )
})

test('缺密度材料：missingDensityMaterials 命中没有 density 的材料', () => {
  const document = sampleDocument()
  delete document.materials[0].elastic.density
  assert.deepEqual(missingDensityMaterials(document), ['C30'])
})
