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
import { v7Fixture } from './fixtures.js'
import { test } from 'node:test'

import {
  CASE_DIALOG_ID,
  CASE_TYPE_OPTIONS,
  buildCaseDefinition,
  caseDraftErrors,
  caseUsesPatternLoads,
  continuationPolicy,
  draftFromCase,
  openCaseDialog,
  timeLoadRowsOf,
} from '../case-dialog.js'
import { setLocale } from '../i18n.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'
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
  const injectedStyles = []
  return {
    host,
    notifications,
    statuses,
    injectedStyles,
    api: {
      openDialog: host.openDialog,
      ui: createTestDialogUi(doc),
      injectStylesOnce(id, css) {
        injectedStyles.push({ id, css })
      },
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

/** Checkbox 的包装与 input 共用基类，这里按标签取真正可勾选/禁用的 input。 */
function inputByClass(root, className) {
  const found = findByClass(root, className).filter((element) => element.tagName === 'INPUT')
  assert.equal(found.length, 1, `期望恰好一个 input.${className}，实际 ${found.length}`)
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

test('样式叠加只属于线性 / 非线性静力工况；其余类型不显示顶层样式入口', () => {
  assert.equal(caseUsesPatternLoads('linear-static'), true)
  assert.equal(caseUsesPatternLoads('nonlinear-static'), true)
  for (const type of [
    'staged-construction',
    'modal',
    'response-spectrum',
    'buckling',
    'time-history',
    'moving-load',
    'steady-state',
    'psd',
    'hyperstatic',
  ]) {
    assert.equal(caseUsesPatternLoads(type), false, `${type} 不应使用顶层样式叠加`)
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
  // 旧文档的 legacy 值原样回填；新 UI 的命名源字段缺省为空（= 材料密度）。
  assert.equal(modal.params.legacyMassSource, 'dead')
  assert.equal(modal.params.massSourceName, '')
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

test('模态：对话框保存原样保留 tolerance / maxIter / subspaceExtra（B-06）', () => {
  const draft = draftFromCase({
    name: '模态 6 阶',
    type: 'modal',
    spec: {
      type: 'modal',
      numModes: 6,
      method: 'eigen',
      tolerance: 1e-7,
      maxIter: 250,
      subspaceExtra: 12,
    },
  })
  assert.deepEqual(buildCaseDefinition(draft), {
    name: '模态 6 阶',
    type: 'modal',
    spec: {
      type: 'modal',
      numModes: 6,
      method: 'eigen',
      tolerance: 1e-7,
      maxIter: 250,
      subspaceExtra: 12,
    },
  })
})

test('模态：收敛参数留空恢复内核默认，非法值由界面前置校验拒绝（B-06）', () => {
  const draft = draftFromCase({
    name: '模态 6 阶',
    type: 'modal',
    spec: {
      type: 'modal',
      numModes: 6,
      method: 'eigen',
      tolerance: 1e-7,
      maxIter: 250,
      subspaceExtra: 12,
    },
  })
  draft.params.modalTolerance = ''
  draft.params.modalMaxIter = ''
  draft.params.modalSubspaceExtra = ''
  assert.deepEqual(buildCaseDefinition(draft).spec, {
    type: 'modal',
    numModes: 6,
    method: 'eigen',
  })

  const invalid = draftFromCase({
    name: '模态 6 阶',
    type: 'modal',
    spec: {
      type: 'modal',
      numModes: 6,
      method: 'eigen',
      tolerance: 0,
      maxIter: 10_001,
      subspaceExtra: 1_001,
    },
  })
  assert.deepEqual(
    caseDraftErrors(invalid, v4Document())
      .map((error) => error.field)
      .filter((field) => field.startsWith('spec.')),
    ['spec.tolerance', 'spec.maxIter', 'spec.subspaceExtra'],
  )

  // 两种类型的 tolerance 语义不同：按打开时的类型回填，切换时不能串用。
  const nonlinear = draftFromCase({
    name: '非线性',
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 20,
      tolerance: 1e-6,
      maxIterations: 50,
      loadApplication: 'full',
    },
  })
  assert.equal(nonlinear.params.modalTolerance, '')
  assert.equal(nonlinear.params.modalMaxIter, '')
  assert.equal(nonlinear.params.modalSubspaceExtra, '')
  const modalDraft = draftFromCase({
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 6, method: 'eigen', tolerance: 1e-7 },
  })
  assert.equal(modalDraft.params.modalTolerance, '1e-7')
  assert.equal(modalDraft.params.tolerance, '1e-6', '非线性容差不应拿到模态的 1e-7')

  const atLimits = draftFromCase({
    name: '模态上限',
    type: 'modal',
    spec: {
      type: 'modal',
      numModes: 6,
      method: 'eigen',
      maxIter: 10_000,
      subspaceExtra: 0,
    },
  })
  assert.equal(atLimits.params.modalMaxIter, '10000')
  assert.equal(atLimits.params.modalSubspaceExtra, '0')
  assert.equal(buildCaseDefinition(atLimits).spec.maxIter, 10_000)
  assert.equal(buildCaseDefinition(atLimits).spec.subspaceExtra, 0)
})

test('非线性类型（P5.2b）：material 写进 spec，geometric（缺省）不写；旧文档保存逐位不变', () => {
  const material = draftFromCase({
    name: '材料非线性',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 20,
      tolerance: 1e-6,
      maxIterations: 50,
      loadApplication: 'full',
      nonlinearity: 'material',
    },
  })
  assert.equal(material.params.nonlinearity, 'material')
  assert.deepEqual(buildCaseDefinition(material).spec, {
    type: 'nonlinear-static',
    numSteps: 20,
    tolerance: 1e-6,
    maxIterations: 50,
    loadApplication: 'full',
    nonlinearity: 'material',
  })

  const geometric = draftFromCase({
    name: '几何非线性',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 20,
      tolerance: 1e-6,
      maxIterations: 50,
      loadApplication: 'full',
    },
  })
  assert.equal(geometric.params.nonlinearity, 'geometric')
  assert.equal('nonlinearity' in buildCaseDefinition(geometric).spec, false, '缺省不写键')
  // 显式写 geometric 也归一成缺省（与省略同一份请求体）。
  const explicit = draftFromCase({
    name: '几何非线性',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 20,
      tolerance: 1e-6,
      maxIterations: 50,
      loadApplication: 'full',
      nonlinearity: 'geometric',
    },
  })
  assert.equal('nonlinearity' in buildCaseDefinition(explicit).spec, false)
})

test('非线性类型校验（P5.2b）：材料非线性只接受实体 8 顶点 + standard / arc-length', () => {
  const base = v4Document()
  // v7 的体块顶点在 `members[].joints`；夹具由 v6 形状直接构造 v7。
  const solidDoc = v7Fixture({
    ...base,
    members: [
      {
        id: 1,
        kind: 'solid',
        materialId: 1,
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0],
          [0, 0, 1],
          [1, 0, 1],
          [1, 1, 1],
          [0, 1, 1],
        ],
      },
    ],
    materials: [{ ...base.materials[0], fy: 355e6 }],
  })
  const draftFor = (patch = {}) =>
    draftFromCase({
      name: '材料非线性',
      type: 'nonlinear-static',
      loads: [{ pattern: '恒载样式', factor: 1 }],
      spec: {
        type: 'nonlinear-static',
        numSteps: 20,
        tolerance: 1e-6,
        maxIterations: 50,
        loadApplication: 'full',
        nonlinearity: 'material',
        ...patch,
      },
    })

  // 合法：实体 + standard。
  assert.deepEqual(
    caseDraftErrors(draftFor(), solidDoc).filter((error) => error.field === 'spec.nonlinearity'),
    [],
  )
  // arc-length 也合法。
  assert.deepEqual(
    caseDraftErrors(draftFor({ solution: 'arc-length' }), solidDoc).filter(
      (error) => error.field === 'spec.nonlinearity',
    ),
    [],
  )
  // p-delta 不接受材料非线性。
  assert.match(
    caseDraftErrors(draftFor({ solution: 'p-delta' }), solidDoc).find(
      (error) => error.field === 'spec.nonlinearity',
    ).message,
    /standard|arc-length/,
  )
  // 框架 / 面无实体 → 拒绝。
  assert.ok(
    caseDraftErrors(draftFor(), base).some(
      (error) => error.field === 'spec.nonlinearity' && /实体/.test(error.message),
    ),
  )
  // 4 顶点体块（tet4）→ 拒绝。
  // v7：顶点个数 = `member.joints` 长度；换成前 4 个 joint 即 tet4。
  const tet4Doc = {
    ...solidDoc,
    members: [{ ...solidDoc.members[0], joints: solidDoc.members[0].joints.slice(0, 4) }],
  }
  assert.ok(
    caseDraftErrors(draftFor(), tet4Doc).some(
      (error) => error.field === 'spec.nonlinearity' && /8 顶点/.test(error.message),
    ),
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
  assert.equal(record.options.title, '定义荷载工况', '编辑既有工况也使用统一的定义标题')
  assert.equal(record.options.height, 640, '定义对话框统一固定高度')
  assert.equal(byClass(record.root, 'case-name').value, '恒载')
  assert.equal(byClass(record.root, 'case-type').value, 'linear-static')
  assert.equal(maybeClass(record.root, 'case-param-spec-numModes'), undefined)
  assert.match(byClass(record.root, 'case-params-note').textContent, /线性静力没有专属参数/)

  // 切到模态：出现阶数 / 质量源 / 方法 / 收敛参数。
  const typeSelect = byClass(record.root, 'case-type')
  typeSelect.value = 'modal'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-param-spec-numModes').value, '6')
  // 新 UI 的默认是「默认（材料密度）」：下拉值为空，不写 legacy / 命名源。
  assert.equal(byClass(record.root, 'case-param-spec-massSourceName').value, '')
  assert.equal(byClass(record.root, 'case-param-spec-method').value, 'eigen')
  assert.equal(byClass(record.root, 'case-param-spec-tolerance').value, '')
  assert.equal(byClass(record.root, 'case-param-spec-maxIter').value, '')
  assert.equal(byClass(record.root, 'case-param-spec-subspaceExtra').value, '')
})

test('对话框：类型参数采用双列紧凑布局，宽块横跨两列', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host, injectedStyles } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[2] })
  const record = host.last()

  const params = byClass(record.root, 'case-params')
  assert.equal(params.children.length, 6, '模态的六个参数都挂在参数网格里')
  assert.ok(
    params.children.every((child) =>
      String(child.className).split(/\s+/).includes('case-param-row'),
    ),
    '普通参数各占一个网格单元',
  )
  const classes = String(params.className).split(/\s+/)
  assert.ok(classes.includes('bio-ui-form-grid'), '参数区应使用共享 FormGrid')
  assert.ok(classes.includes('bio-ui-form-grid--compact'), '参数区应使用紧凑网格')
  assert.equal(params.style.getPropertyValue('--bio-form-grid-columns'), '2')
  assert.equal(params.style.getPropertyValue('--bio-form-grid-label-width'), '88px')
  const css = injectedStyles.map((entry) => entry.css).join('\n')
  assert.match(
    css,
    /\.bio-dialog \.case-params > \.case-param-block,\s*\.bio-dialog \.case-params > \.case-stage-editor \{ grid-column: 1 \/ -1; \}/u,
  )
})

test('对话框：锁定态仍可打开查看，应用 / 确定 / 删除禁用；解锁后恢复', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const listeners = new Set()
  const store = {
    state: { locked: true },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setLocked(next) {
      store.state.locked = next
      for (const listener of [...listeners]) listener()
    },
  }
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, store, case: v4Document().loadCases[0] })
  const record = host.last()

  assert.equal(byClass(record.root, 'case-name').value, '恒载')
  assert.equal(byClass(record.footer, 'case-apply').disabled, true)
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  assert.equal(byClass(record.footer, 'case-delete').disabled, true)

  store.setLocked(false)
  assert.equal(byClass(record.footer, 'case-apply').disabled, false)
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
  assert.equal(byClass(record.footer, 'case-delete').disabled, false)
})

test('对话框：初始条件分组按工况类型显示，「继续自」下拉排除自己', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[0] })
  const record = host.last()

  const initialSection = byClass(record.root, 'case-initial-section')
  const zeroInput = byClass(record.root, 'case-initial-zero-input')
  const continueInput = byClass(record.root, 'case-initial-continue-input')
  const continueSelect = byClass(record.root, 'case-continues-from')
  assert.equal(initialSection.hidden, true, '线性静力无需向用户显示初始条件')
  assert.equal(continueInput.disabled, true, '线性静力禁止续算')
  assert.equal(continueSelect.disabled, true)

  const values = continueSelect.childNodes
    .filter((node) => node.nodeType === 1)
    .map((node) => node.value)
  assert.deepEqual(values, ['', '风载', '模态'], '不含自己（恒载）')

  // 切到非线性静力：允许继承，下拉出现「风载 / 模态」；恒载仍被排除。
  const typeSelect = byClass(record.root, 'case-type')
  typeSelect.value = 'nonlinear-static'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-initial-section').hidden, false)
  assert.equal(byClass(record.root, 'case-initial-continue-input').disabled, false)
  assert.equal(byClass(record.root, 'case-initial-zero-input').disabled, false)
  const nextSelect = byClass(record.root, 'case-continues-from')
  assert.deepEqual(
    nextSelect.childNodes.filter((node) => node.nodeType === 1).map((node) => node.value),
    ['', '风载', '模态'],
  )
})

test('对话框：不支持续算的工况类型都隐藏初始条件分组', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[0] })
  const record = host.last()

  const typeSelect = byClass(record.root, 'case-type')
  for (const type of [
    'linear-static',
    'modal',
    'response-spectrum',
    'buckling',
    'staged-construction',
  ]) {
    typeSelect.value = type
    typeSelect.dispatch('change')
    assert.equal(
      byClass(record.root, 'case-initial-section').hidden,
      true,
      `${type} 不应显示初始条件`,
    )
  }

  // 时程工况必须先选非线性，才显示初始条件并允许继承。
  typeSelect.value = 'time-history'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-initial-section').hidden, true)
  const linearity = byClass(record.root, 'case-param-spec-linearity')
  linearity.value = 'nonlinear'
  linearity.dispatch('change')
  assert.equal(byClass(record.root, 'case-initial-section').hidden, false)
  assert.equal(byClass(record.root, 'case-initial-continue-input').disabled, false)
})

test('对话框：切到不支持续算的类型会清除隐藏的继承状态', async () => {
  const doc = createStubDocument()
  const document = v4Document({
    loadCases: [
      ...v4Document().loadCases,
      {
        name: '非线性',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载样式', factor: 1 }],
        spec: { type: 'nonlinear-static' },
      },
    ],
  })
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[0] })
  const record = host.last()

  const typeSelect = byClass(record.root, 'case-type')
  typeSelect.value = 'nonlinear-static'
  typeSelect.dispatch('change')
  const continueInput = byClass(record.root, 'case-initial-continue-input')
  continueInput.checked = true
  continueInput.dispatch('change')
  const continueSelect = byClass(record.root, 'case-continues-from')
  continueSelect.value = '非线性'
  continueSelect.dispatch('change')
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)

  typeSelect.value = 'modal'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-initial-section').hidden, true)
  assert.equal(byClass(record.root, 'case-initial-zero-input').checked, true)
  assert.equal(byClass(record.root, 'case-initial-continue-input').checked, false)
  assert.equal(
    byClass(record.footer, 'case-ok').disabled,
    false,
    '隐藏的继承状态不能继续阻止保存',
  )

  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()
  assert.equal(source.calls.saveCase[0].loadCase.continuesFrom, null)
  assert.equal(source.calls.saveCase[0].loadCase.loads, null)
  assert.equal(source.calls.saveCase[0].loadCase.type, 'modal')
})

test('对话框：新建线性静力 → create 请求体，确定后关窗', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host, statuses } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  // 新建即有唯一名称与第一条荷载样式引用（系数 1），无需先手动补行。
  assert.equal(record.options.title, '定义荷载工况', '新建与编辑共用同一标题')
  assert.equal(byClass(record.root, 'case-name').value, '荷载工况 1')
  const firstRow = byClass(record.root, 'case-load-row-0')
  assert.equal(firstRow.dataset.pattern, '恒载样式')
  assert.equal(byClass(record.root, 'case-load-checkbox-0').checked, true)
  assert.equal(byClass(firstRow, 'case-load-factor-0').value, '1')
  byClass(record.root, 'case-name').value = '恒载 2'
  byClass(record.root, 'case-name').dispatch('input')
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
      continuesFrom: null,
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
  assert.equal(numModes.getAttribute('aria-invalid'), 'true')

  numModes.value = '6'
  numModes.dispatch('input')
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
})

test('对话框：模态收敛参数可编辑、清空并回写 spec（B-06）', async () => {
  const document = v4Document()
  const modal = document.loadCases[2]
  const withConvergence = {
    ...modal,
    spec: {
      ...modal.spec,
      tolerance: 1e-7,
      maxIter: 250,
      subspaceExtra: 12,
    },
  }
  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: withConvergence })
  const record = host.last()

  const tolerance = byClass(record.root, 'case-param-spec-tolerance')
  const maxIter = byClass(record.root, 'case-param-spec-maxIter')
  const subspaceExtra = byClass(record.root, 'case-param-spec-subspaceExtra')
  assert.equal(Number(tolerance.value), 1e-7)
  assert.equal(maxIter.value, '250')
  assert.equal(subspaceExtra.value, '12')

  tolerance.value = '1e-8'
  tolerance.dispatch('input')
  maxIter.value = '300'
  maxIter.dispatch('input')
  subspaceExtra.value = '16'
  subspaceExtra.dispatch('input')
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()

  assert.equal(source.calls.saveCase.length, 1)
  assert.deepEqual(source.calls.saveCase[0].loadCase.spec, {
    type: 'modal',
    numModes: 6,
    massSource: 'dead',
    method: 'eigen',
    tolerance: 1e-8,
    maxIter: 300,
    subspaceExtra: 16,
  })
})

test('对话框：模态收敛参数非法时阻止保存，清空后恢复默认（B-06）', async () => {
  const document = v4Document()
  const modal = document.loadCases[2]
  const withConvergence = {
    ...modal,
    spec: { ...modal.spec, tolerance: 1e-7, maxIter: 250, subspaceExtra: 12 },
  }
  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: withConvergence })
  const record = host.last()
  const tolerance = byClass(record.root, 'case-param-spec-tolerance')
  const maxIter = byClass(record.root, 'case-param-spec-maxIter')
  const subspaceExtra = byClass(record.root, 'case-param-spec-subspaceExtra')

  tolerance.value = '0'
  tolerance.dispatch('input')
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  assert.match(byClass(record.root, 'case-error').textContent, /收敛容差/)

  tolerance.value = '1e-7'
  tolerance.dispatch('input')
  maxIter.value = '10001'
  maxIter.dispatch('input')
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  assert.match(byClass(record.root, 'case-error').textContent, /最大迭代/)

  maxIter.value = '250'
  maxIter.dispatch('input')
  subspaceExtra.value = '1001'
  subspaceExtra.dispatch('input')
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  assert.match(byClass(record.root, 'case-error').textContent, /额外维数/)

  maxIter.value = ''
  maxIter.dispatch('input')
  subspaceExtra.value = ''
  subspaceExtra.dispatch('input')
  tolerance.value = ''
  tolerance.dispatch('input')
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()
  assert.equal(source.calls.saveCase.length, 1)
  assert.deepEqual(source.calls.saveCase[0].loadCase.spec, {
    type: 'modal',
    numModes: 6,
    massSource: 'dead',
    method: 'eigen',
  })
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
  assert.equal(byClass(record.root, 'case-name').value, '荷载工况 1')
  assert.equal(byClass(record.root, 'case-type').value, 'linear-static')
  assert.equal(
    byClass(record.root, 'case-load-row-0').dataset.pattern,
    '恒载样式',
  )
})

test('对话框：样式区块只对静力工况显示、位于表单最后，并采用紧凑清单', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host, injectedStyles } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  const section = byClass(record.root, 'case-loads-section')
  assert.equal(section.hidden, false)
  const form = byClass(record.root, 'case-dialog-root')
  const sections = Array.from(form.children).filter((element) => element.tagName === 'SECTION')
  assert.equal(sections.at(-1), section, '样式区块位于所有类型参数之后')

  const rows = findByClass(record.root, 'case-load-row')
  assert.deepEqual(
    rows.map((row) => row.dataset.pattern),
    ['恒载样式', '风载样式'],
    '清单列出全部可用荷载样式',
  )
  const row = rows[0]
  assert.deepEqual(
    Array.from(row.children).map((element) => element.tagName),
    ['TD', 'TD', 'TD', 'TD'],
    '勾选 / 样式 / 类型 / 系数四列在同一行',
  )
  assert.match(row.children[0].className, /case-load-cell-check/)
  assert.match(row.children[1].className, /case-load-cell-name/)
  assert.match(row.children[2].className, /case-load-cell-kind/)
  assert.match(row.children[3].className, /case-load-cell-factor/)
  assert.equal(row.children[1].textContent, '恒载样式')
  assert.equal(row.children[2].textContent, '恒载')
  const headers = byClass(record.root, 'case-load-table').children[0].children[0].children
  assert.deepEqual(
    headers.map((header) => header.className),
    [
      'case-load-cell-check',
      'case-load-cell-name',
      'case-load-cell-kind',
      'case-load-cell-factor',
    ],
    '表头与数据行共用列宽类，固定表格布局才不会四列均分',
  )
  assert.equal(byClass(record.root, 'case-load-count').textContent, '已选 1 / 2 个样式')
  assert.equal(inputByClass(rows[0], 'case-load-checkbox').checked, true)
  assert.equal(inputByClass(rows[1], 'case-load-checkbox').checked, false)
  assert.equal(byClass(rows[1], 'case-load-factor').disabled, true)
  const sectionHead = Array.from(section.children).find((child) =>
    String(child.className).split(/\s+/).includes('bio-ui-section-head'),
  )
  assert.ok(sectionHead !== undefined, '缺少 Section 标题行')
  const loadsHeader = byClass(section, 'case-loads-header')
  assert.equal(loadsHeader.parentNode, sectionHead, '批量操作应挂在「样式」标题同一行')
  assert.deepEqual(
    loadsHeader.children.map((element) => element.tagName),
    ['SPAN', 'BUTTON', 'BUTTON'],
    '标题行右侧是已选计数 / 全选 / 全不选',
  )

  const css = injectedStyles.map((entry) => entry.css).join('\n')
  const listPane = byClass(record.root, 'bio-dialog-list-pane')
  assert.ok(
    listPane !== undefined && String(listPane.className).split(/\s+/).includes('case-list-pane'),
    '左侧列表应走共享 DialogListPane',
  )
  const listHeader = byClass(record.root, 'bio-dialog-list-header')
  const listActions = byClass(record.root, 'bio-dialog-list-actions')
  assert.equal(listActions?.parentNode, listHeader, '操作区位于标题行')
  assert.equal(
    byClass(record.root, 'case-list-new')?.parentNode,
    listActions,
    '新建按钮由标题行操作区对齐，不再由 case 专用 margin 推到右侧',
  )
  const listBody = byClass(record.root, 'bio-dialog-list')
  assert.ok(
    findByClass(record.root, 'case-list-item').every((item) => item.parentNode === listBody),
    '工况条目挂在可滚动的共享列表体内',
  )
  for (const className of ['case-loads-section', 'case-initial-section', 'case-params-section']) {
    assert.ok(
      String(byClass(record.root, className)?.className)
        .split(/\s+/)
        .includes('bio-ui-section--compact'),
      `${className} 应使用 Section 紧凑变体`,
    )
  }
  assert.match(
    css,
    /\.bio-dialog \.case-dialog-root > \.bio-ui-section \{ margin-top: var\(--bio-space-2\); \}/u,
  )
  assert.match(css, /\.case-loads-section > \.bio-ui-section-head \{[^}]*flex-direction: row;/u)
  assert.match(css, /\.case-loads-header \{[^}]*margin-left: auto;/u)
  assert.match(css, /\.case-loads-scroll \{[^}]*max-height: 180px;/u)
  assert.match(css, /\.case-load-table \{[^}]*border-collapse: collapse;/u)
  assert.match(css, /\.case-load-cell-factor \.bio-ui-input-control \{[^}]*height: var\(--bio-control-sm\);/u)
  assert.match(css, /\.case-initial-section\[hidden\] \{ display: none; \}/u)
  assert.match(css, /\.case-loads-section\[hidden\] \{ display: none; \}/u)

  const typeSelect = byClass(record.root, 'case-type')
  typeSelect.value = 'response-spectrum'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-loads-section').hidden, true)

  typeSelect.value = 'time-history'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-loads-section').hidden, true)

  typeSelect.value = 'nonlinear-static'
  typeSelect.dispatch('change')
  assert.equal(byClass(record.root, 'case-loads-section').hidden, false)
})

test('对话框：勾选管理参与样式，系数随后启用，保存只带已勾选样式', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  let rows = findByClass(record.root, 'case-load-row')
  const secondCheckbox = inputByClass(rows[1], 'case-load-checkbox')
  secondCheckbox.checked = true
  secondCheckbox.dispatch('change')
  rows = findByClass(record.root, 'case-load-row')
  assert.equal(inputByClass(rows[1], 'case-load-checkbox').checked, true)
  assert.equal(byClass(rows[1], 'case-load-factor-1').disabled, false)
  assert.equal(byClass(record.root, 'case-load-count').textContent, '已选 2 / 2 个样式')

  const secondFactor = byClass(rows[1], 'case-load-factor-1')
  secondFactor.value = '0.6'
  secondFactor.dispatch('input')
  const firstCheckbox = byClass(rows[0], 'case-load-checkbox-0')
  firstCheckbox.checked = false
  firstCheckbox.dispatch('change')
  rows = findByClass(record.root, 'case-load-row')
  assert.equal(inputByClass(rows[0], 'case-load-checkbox').checked, false)
  assert.equal(byClass(rows[0], 'case-load-factor').disabled, true)
  assert.equal(byClass(record.root, 'case-load-count').textContent, '已选 1 / 2 个样式')

  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCase[0].loadCase.loads, [
    { pattern: '风载样式', factor: 0.6 },
  ])
})

test('对话框：样式清单支持全选 / 全不选，并同步计数和保存闸门', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  byClass(record.root, 'case-load-select-all').dispatch('click')
  let rows = findByClass(record.root, 'case-load-row')
  assert.deepEqual(
    rows.map((row) => inputByClass(row, 'case-load-checkbox').checked),
    [true, true],
  )
  assert.equal(byClass(record.root, 'case-load-count').textContent, '已选 2 / 2 个样式')
  assert.equal(byClass(record.root, 'case-load-clear').disabled, false)

  byClass(record.root, 'case-load-clear').dispatch('click')
  rows = findByClass(record.root, 'case-load-row')
  assert.deepEqual(
    rows.map((row) => inputByClass(row, 'case-load-checkbox').checked),
    [false, false],
  )
  assert.equal(byClass(record.root, 'case-load-count').textContent, '已选 0 / 2 个样式')
  assert.equal(byClass(record.root, 'case-load-clear').disabled, true)
  assert.equal(byClass(record.root, 'case-load-select-all').disabled, false)
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
})

test('对话框：悬空的旧样式引用仍显示在清单中，可取消勾选移除', async () => {
  const doc = createStubDocument()
  const document = v4Document()
  const brokenCase = {
    name: '旧工况',
    type: 'linear-static',
    loads: [
      { pattern: '已删除样式', factor: 1 },
      { pattern: '恒载样式', factor: 1 },
    ],
    spec: { type: 'linear-static' },
  }
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: brokenCase })
  const record = host.last()

  let rows = findByClass(record.root, 'case-load-row')
  assert.deepEqual(rows.map((row) => row.dataset.pattern), [
    '恒载样式',
    '风载样式',
    '已删除样式',
  ])
  const danglingRow = rows[2]
  assert.match(danglingRow.className, /case-load-row--missing/)
  assert.equal(inputByClass(danglingRow, 'case-load-checkbox').checked, true)
  assert.equal(byClass(danglingRow, 'case-load-cell-kind').textContent, '（不在文档中）')

  const danglingCheckbox = inputByClass(danglingRow, 'case-load-checkbox')
  danglingCheckbox.checked = false
  danglingCheckbox.dispatch('change')
  rows = findByClass(record.root, 'case-load-row')
  assert.deepEqual(rows.map((row) => row.dataset.pattern), ['恒载样式', '风载样式'])
  assert.equal(byClass(record.root, 'case-load-count').textContent, '已选 1 / 2 个样式')
})

/* ───────── 时程工况：旧字段只读 + 新「样式 + 函数」输入 ───────── */

/**
 * 带节点荷载样式与时程函数的文档：新式时程输入的所有引用都能解析。
 *
 * 只给一条 frame 构件（v4Document 自带 #1），样式锚在它的 j 端。
 */
function timeHistoryDocument() {
  const document = v4Document()
  return {
    ...document,
    patterns: [
      ...document.patterns,
      {
        id: 42,
        name: '节点样式',
        kind: 'seismic',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 1000, fz: 2000 } }],
      },
    ],
    timeFunctions: [
      { id: 60, name: '正弦', kind: 'trig', a: 1, b: 0.5, c: 0 },
      { id: 61, name: '记录', kind: 'table', points: [{ t: 0, a: 0 }, { t: 1, a: 2 }] },
    ],
  }
}

test('时程荷载：旧 spec.loads 回填为只读行；新字段缺省为空', () => {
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
  assert.equal(draft.params.timeLoads.length, 1, '旧 loads 只作只读展示')
  assert.deepEqual(draft.params.timeHistoryLoads, [])
  assert.equal(draft.params.groundMotionFunction.enabled, false)
  assert.equal(draft.params.legacyCleared, false)
})

test('buildCaseDefinition：新式时程工况写 timeHistoryLoads + groundMotionFunction，不写旧字段', () => {
  const draft = draftFromCase({
    name: '时程',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
  })
  draft.params.timeHistoryLoads = [
    { pattern: '节点样式', function: '正弦', scale: '2' },
    { pattern: '节点样式', function: '记录', scale: '1' },
  ]
  draft.params.groundMotionFunction = {
    enabled: true,
    dof: 'UZ',
    function: '正弦',
    scale: '0.5',
  }
  const spec = buildCaseDefinition(draft).spec
  assert.deepEqual(spec.timeHistoryLoads, [
    { pattern: '节点样式', function: '正弦', scale: 2 },
    { pattern: '节点样式', function: '记录' },
  ])
  assert.deepEqual(spec.groundMotionFunction, { dof: 'UZ', function: '正弦', scale: 0.5 })
  assert.equal('loads' in spec, false)
  assert.equal('groundMotion' in spec, false)
})

test('buildCaseDefinition：旧定义未被清除时原样保留，不被新字段覆盖', () => {
  const originalSpec = {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: 0.01,
    steps: 100,
    loads: [{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1000 }],
  }
  const draft = draftFromCase({ name: '旧时程', type: 'time-history', spec: originalSpec })
  draft.originalType = 'time-history'
  draft.originalSpec = originalSpec
  const spec = buildCaseDefinition(draft).spec
  assert.deepEqual(spec.loads, originalSpec.loads, '旧波形原样带回')
  assert.equal('timeHistoryLoads' in spec, false)
})

test('校验：新式时程荷载行非法时就地报错（样式 / 函数 / 非节点样式 / 系数）', () => {
  const document = timeHistoryDocument()
  // 追加一个只含线荷载的样式：时程荷载暂不支持。
  document.patterns = [
    ...document.patterns,
    { id: 43, name: '线样式', kind: 'live', loads: [{ kind: 'line', member: 1, direction: 'global-z', q: -5 }] },
  ]
  const draft = draftFromCase({
    name: '时程',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
  })
  draft.params.timeHistoryLoads = [
    { pattern: '', function: '', scale: '1' },
    { pattern: '不存在', function: '不存在', scale: '1' },
    { pattern: '线样式', function: '正弦', scale: '0' },
  ]
  const errors = caseDraftErrors(draft, document)
  const field = (name) => errors.find((error) => error.field === name)?.message ?? ''
  assert.match(field('spec.timeHistoryLoads.0.pattern'), /没有选择荷载样式/)
  assert.match(field('spec.timeHistoryLoads.0.function'), /没有选择时程函数/)
  assert.match(field('spec.timeHistoryLoads.1.pattern'), /不在当前文档中/)
  assert.match(field('spec.timeHistoryLoads.1.function'), /不在当前文档中/)
  assert.match(field('spec.timeHistoryLoads.2.pattern'), /暂只支持节点荷载样式/)
  assert.match(field('spec.timeHistoryLoads.2.scale'), /非零数/)
})

test('对话框：旧定义只读提示，不暴露逐点编辑器；清除后新输入解锁', () => {
  const doc = createStubDocument()
  const source = createSource(timeHistoryDocument())
  const { api, host } = makeApi(doc, source)
  const loadCase = {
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
  }
  openCaseDialog(api, { source, case: loadCase })
  const record = host.last()
  assert.match(byClass(record.root, 'case-legacy-title').textContent, /旧版逐点时程输入（1 条）/)
  assert.match(byClass(record.root, 'case-legacy-note').textContent, /不再提供逐点编辑/)
  // 旧逐点编辑器（构件 / 方向 / 波形）不能出现。
  assert.equal(maybeClass(record.root, 'case-th-member-0'), undefined)
  assert.equal(maybeClass(record.root, 'case-th-kind-0'), undefined)

  // 未清除时加一条**合法**新输入 → 校验拦截（避免双倍施加）。
  byClass(record.root, 'case-th-add').dispatch('click')
  byClass(record.root, 'case-th-pattern-0').value = '节点样式'
  byClass(record.root, 'case-th-pattern-0').dispatch('change')
  byClass(record.root, 'case-th-function-0').value = '正弦'
  byClass(record.root, 'case-th-function-0').dispatch('change')
  const mixed = byClass(record.root, 'case-error').textContent
  assert.match(mixed, /新旧输入不能同时保存/)
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)

  // 清除旧定义：按钮换成"已标记清除"，错误消失（新输入现在合法）。
  byClass(record.root, 'case-legacy-clear').dispatch('click')
  assert.match(byClass(record.root, 'case-legacy-cleared').textContent, /保存后生效/)
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
})

test('对话框：新建时程工况 → 保存请求体写样式名 + 函数名 + 系数与地面加速度函数', async () => {
  const doc = createStubDocument()
  const source = createSource(timeHistoryDocument())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()

  byClass(record.root, 'case-name').value = '地震 A'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-th-add').dispatch('click')
  byClass(record.root, 'case-th-pattern-0').value = '节点样式'
  byClass(record.root, 'case-th-pattern-0').dispatch('change')
  byClass(record.root, 'case-th-function-0').value = '正弦'
  byClass(record.root, 'case-th-function-0').dispatch('change')
  byClass(record.root, 'case-th-scale-0').value = '2'
  byClass(record.root, 'case-th-scale-0').dispatch('input')

  byClass(record.root, 'case-gm-function-enabled').checked = true
  byClass(record.root, 'case-gm-function-enabled').dispatch('change')
  byClass(record.root, 'case-gm-function-dof').value = 'UZ'
  byClass(record.root, 'case-gm-function-dof').dispatch('change')
  byClass(record.root, 'case-gm-function-function').value = '记录'
  byClass(record.root, 'case-gm-function-function').dispatch('change')
  byClass(record.root, 'case-gm-function-scale').value = '0.5'
  byClass(record.root, 'case-gm-function-scale').dispatch('input')

  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()
  const spec = source.calls.saveCase[0].loadCase.spec
  assert.deepEqual(spec.timeHistoryLoads, [{ pattern: '节点样式', function: '正弦', scale: 2 }])
  assert.deepEqual(spec.groundMotionFunction, { dof: 'UZ', function: '记录', scale: 0.5 })
  assert.equal(record.isClosed(), true)
})

test('对话框：非法时程荷载行就地标红 + 行内说明，确定被禁用', () => {
  const doc = createStubDocument()
  const source = createSource(timeHistoryDocument())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '时程'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-th-add').dispatch('click')

  // 行内错误：没有选样式 / 函数。
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  const error = byClass(record.root, 'case-th-error-0')
  assert.match(error.textContent, /没有选择荷载样式/)
  assert.equal(error.hidden, false)
  assert.equal(byClass(record.root, 'case-th-row-0').dataset.invalid, 'true')

  byClass(record.root, 'case-th-pattern-0').value = '节点样式'
  byClass(record.root, 'case-th-pattern-0').dispatch('change')
  byClass(record.root, 'case-th-function-0').value = '正弦'
  byClass(record.root, 'case-th-function-0').dispatch('change')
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

test('对话框：未保存修改保护关闭与列表切换，且接入 focusInitial / setOnSubmit', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const base = makeApi(doc, source)
  let focused = 0
  let submitHandler = null
  const confirms = []
  const api = {
    ...base.api,
    openDialog(options) {
      const handle = base.host.openDialog(options)
      handle.focusInitial = () => {
        focused += 1
      }
      handle.setOnSubmit = (handler) => {
        submitHandler = handler
      }
      return handle
    },
  }
  openCaseDialog(api, {
    source,
    confirm: (message) => {
      confirms.push(message)
      return false
    },
  })
  const record = base.host.last()
  assert.equal(focused, 1)
  assert.equal(typeof submitHandler, 'function')
  // 未修改时 onBeforeClose 直接放行
  assert.equal(record.options.onBeforeClose(), true)
  assert.equal(confirms.length, 0)

  // 载入一条合法已有工况，修改名称使表单 dirty 且校验仍通过
  findByClass(record.root, 'case-list-item')[0].dispatch('click')
  assert.equal(await record.options.onBeforeClose(), true)
  const name = byClass(record.root, 'case-name')
  name.value = '恒载_已修改'
  name.dispatch('input')
  assert.equal(await record.options.onBeforeClose(), false)
  assert.equal(confirms.length, 1)

  // 点「+ 新建」被取消时保留已输入内容
  byClass(record.root, 'case-list-new').dispatch('click')
  await Promise.resolve()
  assert.equal(confirms.length, 2)
  assert.equal(byClass(record.root, 'case-name').value, '恒载_已修改')

  // 通过 setOnSubmit 保存（closeAfter=true）后关闭，不弹确认
  submitHandler()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(record.isClosed(), true)
  assert.equal(confirms.length, 2)
})

test('buildCaseDefinition：反应谱工况可正常构建 spec 且不抛 ReferenceError（ADR-0079 A-01）', () => {
  const document = {
    loadCases: [{ name: 'Modal1', type: 'modal', spec: { type: 'modal', modes: 6 } }],
    responseSpectra: [{ id: 1, name: '地震谱', points: [{ t: 0, a: 1 }, { t: 1, a: 0.5 }] }],
    massSources: [{ id: 10, name: '默认质量源' }],
  }
  const draft = draftFromCase({
    name: 'EX',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: 'Modal1',
      spectrumId: 1,
      combination: 'cqc',
      damping: 0.05,
      directions: [{ dir: 0, scale: 1 }],
    },
  })
  // 反应谱不使用顶层样式叠加：即使草稿里残留旧 loads，校验与保存都不应带上它。
  draft.loads = [{ pattern: '不存在的样式', factor: '1' }]
  assert.deepEqual(caseDraftErrors(draft, document), [])
  const built = buildCaseDefinition(draft, document)
  assert.equal(built.name, 'EX')
  assert.equal(built.type, 'response-spectrum')
  assert.equal(built.spec.modalCase, 'Modal1')
  assert.equal(built.spec.spectrumId, 1)
  assert.equal(built.spec.damping, 0.05)
  assert.deepEqual(built.spec.directions, [{ dir: 0, scale: 1 }])
  assert.equal('loads' in built, false)

  // 非法 massSourceName 应在 caseDraftErrors 中被拦截而非在 buildCaseDefinition 崩溃
  draft.params.massSourceName = '不存在的质量源'
  const badErrors = caseDraftErrors(draft, document)
  assert.ok(badErrors.some((error) => error.field === 'spec.massSourceName'))
})

test('对话框：update 显式发送 continuesFrom: null / loads: null 以清除旧字段，create 保持省略（B3-H7）', async () => {
  const nlSpec = {
    type: 'nonlinear-static',
    numSteps: 10,
    tolerance: 1e-6,
    maxIterations: 20,
    loadApplication: 'full',
  }
  const nlPredecessor = {
    name: 'NL1',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec: nlSpec,
  }
  const nlContinued = {
    name: 'NL2',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    continuesFrom: 'NL1',
    spec: nlSpec,
  }
  const document = v4Document({
    loadCases: [...v4Document().loadCases, nlPredecessor, nlContinued],
  })

  // 1. 非线性续算工况改回「从零开始」→ update 带 continuesFrom: null。
  {
    const doc = createStubDocument()
    const source = createSource(document)
    const { api, host } = makeApi(doc, source)
    openCaseDialog(api, { source, case: nlContinued })
    const record = host.last()

    const zero = byClass(record.root, 'case-initial-zero-input')
    zero.checked = true
    zero.dispatch('change')
    byClass(record.footer, 'case-ok').dispatch('click')
    await flush()

    assert.equal(source.calls.saveCase[0].action, 'update')
    assert.equal(source.calls.saveCase[0].loadCase.continuesFrom, null)
    assert.deepEqual(source.calls.saveCase[0].loadCase.loads, [{ pattern: '恒载样式', factor: 1 }])
  }

  // 2. 非线性续算工况切换为线性静力 → update 带 continuesFrom: null（保留 loads）。
  {
    const doc = createStubDocument()
    const source = createSource(document)
    const { api, host } = makeApi(doc, source)
    openCaseDialog(api, { source, case: nlContinued })
    const record = host.last()

    const typeSelect = byClass(record.root, 'case-type')
    typeSelect.value = 'linear-static'
    typeSelect.dispatch('change')
    byClass(record.footer, 'case-ok').dispatch('click')
    await flush()

    assert.equal(source.calls.saveCase[0].action, 'update')
    assert.equal(source.calls.saveCase[0].loadCase.type, 'linear-static')
    assert.equal(source.calls.saveCase[0].loadCase.continuesFrom, null)
    assert.deepEqual(source.calls.saveCase[0].loadCase.loads, [{ pattern: '恒载样式', factor: 1 }])
  }

  // 3. 静力工况（含 loads）切换为模态 → update 带 loads: null 与 continuesFrom: null。
  {
    const doc = createStubDocument()
    const source = createSource(document)
    const { api, host } = makeApi(doc, source)
    openCaseDialog(api, { source, case: document.loadCases[0] })
    const record = host.last()

    const typeSelect = byClass(record.root, 'case-type')
    typeSelect.value = 'modal'
    typeSelect.dispatch('change')
    byClass(record.footer, 'case-ok').dispatch('click')
    await flush()

    assert.equal(source.calls.saveCase[0].action, 'update')
    assert.equal(source.calls.saveCase[0].loadCase.type, 'modal')
    assert.equal(source.calls.saveCase[0].loadCase.loads, null)
    assert.equal(source.calls.saveCase[0].loadCase.continuesFrom, null)
  }

  // 4. 新建模态工况（create）保持省略 loads / continuesFrom。
  {
    const doc = createStubDocument()
    const source = createSource(document)
    const { api, host } = makeApi(doc, source)
    openCaseDialog(api, { source, defaultType: 'modal' })
    const record = host.last()

    byClass(record.footer, 'case-ok').dispatch('click')
    await flush()

    assert.equal(source.calls.saveCase[0].action, 'create')
    assert.equal('loads' in source.calls.saveCase[0].loadCase, false)
    assert.equal('continuesFrom' in source.calls.saveCase[0].loadCase, false)
  }
})

test('对话框：删除工况必须走 requireConfirm；确认异步期间防竞态并同步最新文档（B3-M16）', async () => {
  // 1. 缺少确认能力时拒绝删除并报错，不发请求。
  {
    const doc = createStubDocument()
    const source = createSource(v4Document())
    const { api, host, notifications } = makeApi(doc, source)
    openCaseDialog(api, { source, case: v4Document().loadCases[0] })
    const record = host.last()

    byClass(record.footer, 'case-delete').dispatch('click')
    await flush()
    assert.equal(source.calls.saveCase.length, 0, '没有确认能力不能静默删除')
    assert.ok(notifications.some((entry) => entry.kind === 'error'))
  }

  // 2. 等待确认期间关闭窗口 → 确认回来后不发删除请求。
  {
    const doc = createStubDocument()
    const source = createSource(v4Document())
    const { api, host } = makeApi(doc, source)
    let resolveConfirm
    openCaseDialog(api, {
      source,
      case: v4Document().loadCases[0],
      confirm: () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        }),
    })
    const record = host.last()

    byClass(record.footer, 'case-delete').dispatch('click')
    record.handle.close()
    resolveConfirm(true)
    await flush()
    assert.equal(source.calls.saveCase.length, 0, '窗口已关闭不得继续删除')
  }

  // 3. 确认前锁定目标名、reload 完成前保持 saving 禁用、删除后同步 currentDocument 刷新列表。
  {
    const doc = createStubDocument()
    let current = v4Document()
    let resolveConfirm
    let resolveReload
    const source = createSource(current, {
      document: () => current,
      saveCase(payload) {
        if (payload.action === 'remove') {
          current = {
            ...current,
            loadCases: current.loadCases.filter((item) => item.name !== payload.caseName),
          }
        }
        return { ok: true, action: payload.action, caseName: payload.caseName }
      },
    })
    source.reload = () =>
      new Promise((resolve) => {
        source.calls.reload += 1
        resolveReload = resolve
      })
    const { api, host, statuses } = makeApi(doc, source)
    openCaseDialog(api, {
      source,
      case: current.loadCases[0],
      confirm: () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        }),
    })
    const record = host.last()

    byClass(record.footer, 'case-delete').dispatch('click')
    // 确认挂起期间切换到另一条工况：删除目标必须是点击删除时的「恒载」。
    findByClass(record.root, 'case-list-item')[1].dispatch('click')
    assert.equal(byClass(record.root, 'case-name').value, '风载')

    resolveConfirm(true)
    await flush()
    assert.deepEqual(source.calls.saveCase, [{ action: 'remove', caseName: '恒载' }])
    assert.equal(byClass(record.footer, 'case-ok').disabled, true, 'reload 完成前按钮应保持禁用')
    assert.equal(byClass(record.footer, 'case-delete').disabled, true)

    resolveReload()
    await flush()
    assert.match(statuses.at(-1), /恒载/)
    const remainingNames = findByClass(record.root, 'case-list-item').map(
      (node) => node.dataset.caseName,
    )
    assert.deepEqual(remainingNames, ['风载', '模态'], '删除后应同步文档并刷新左侧列表')
  }
})

test('对话框：重建参数或荷载行时清理 invalidTargets 中的已卸载控件（B3-L4）', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, case: v4Document().loadCases[2] })
  const record = host.last()

  // 1. 切换类型重建 paramsHost：旧 numModes 控件不应再被 refresh() 改写 aria-invalid。
  const oldNumModes = byClass(record.root, 'case-param-spec-numModes')
  const typeSelect = byClass(record.root, 'case-type')
  typeSelect.value = 'linear-static'
  typeSelect.dispatch('change')
  typeSelect.value = 'modal'
  typeSelect.dispatch('change')

  const freshNumModes = byClass(record.root, 'case-param-spec-numModes')
  assert.notEqual(freshNumModes, oldNumModes)
  oldNumModes.setAttribute('aria-invalid', 'detached')

  freshNumModes.value = '0'
  freshNumModes.dispatch('input')
  assert.equal(freshNumModes.getAttribute('aria-invalid'), 'true')
  assert.equal(
    oldNumModes.getAttribute('aria-invalid'),
    'detached',
    '已卸载的参数控件不得留在 invalidTargets 中',
  )

  // 2. 切回线性静力并重建 loadsHost：旧 factor 控件不应再被 refresh() 改写 aria-invalid。
  typeSelect.value = 'linear-static'
  typeSelect.dispatch('change')
  const firstCheckbox = inputByClass(
    findByClass(record.root, 'case-load-row')[0],
    'case-load-checkbox',
  )
  if (!firstCheckbox.checked) {
    firstCheckbox.checked = true
    firstCheckbox.dispatch('change')
  }
  const oldFactor = byClass(record.root, 'case-load-factor-0')
  const checkboxToClear = inputByClass(record.root, 'case-load-checkbox-0')
  checkboxToClear.checked = false
  checkboxToClear.dispatch('change')
  const checkboxToReadd = inputByClass(
    findByClass(record.root, 'case-load-row')[0],
    'case-load-checkbox',
  )
  checkboxToReadd.checked = true
  checkboxToReadd.dispatch('change')

  const freshFactor = byClass(record.root, 'case-load-factor-0')
  assert.notEqual(freshFactor, oldFactor)
  oldFactor.setAttribute('aria-invalid', 'detached')

  freshFactor.value = 'bad'
  freshFactor.dispatch('input')
  assert.equal(freshFactor.getAttribute('aria-invalid'), 'true')
  assert.equal(
    oldFactor.getAttribute('aria-invalid'),
    'detached',
    '已卸载的荷载系数控件不得留在 invalidTargets 中',
  )
})
