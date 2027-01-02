/**
 * 荷载编辑对话框的 DOM 替身测试。
 *
 * 锁的是用户能看见的决策点（不是内部实现）：
 *
 *  - 类型切换只显示该类型真实的字段（框架荷载给分量/坐标系、节点荷载给位置）；
 *  - 独立入口（节点 / 框架 / 面 / 体块，温度与应变按目标拆分）锁定类型与目标范围：
 *    标题对应、没有可切换的单选按钮、对话框 id 按入口区分；
 *  - 目标从选中对象预填：选中框架→框架荷载；选中面→面荷载；选中节点/支座端点
 *    →节点荷载的 member+end（共结点按 member id 最小规范化并提示）；
 *  - 孤立节点 / 中间控制点如实提示"不能施加"，不伪造目标；
 *  - 数值非法 → 输入框红框 + 一行中文 + 「应用/确定」禁用；
 *  - 提交的是**转成 SI 的数值**（界面 -10 kN/m → 文档 -10000 N/m），换算只经 units.js；
 *  - 节点荷载按端点（i/j）提交；面荷载没有可用构件时明确说"没有面"而不是空列表；
 *  - 编辑既有荷载 → `action:'update'` + 原 `loadIndex`，且不允许换样式；
 *  - 服务端错误在 footer 原样显示、窗口不关；成功后「应用」不关窗、「确定」关窗。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LOAD_DIALOG_IDS,
  applyDialogIdFor,
  blankLoadDraft,
  buildLoadPayload,
  defaultCoordinateFor,
  directionOf,
  draftFromLoad,
  loadDraftErrors,
  openCaseDialog,
  openCombinationDialog,
  openLoadEditorDialog,
  openLoadPickerDialog,
  openPatternDialog,
} from '../load-editor-dialog.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'
import { sampleDocument, sampleDocumentV6, v7Fixture } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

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
        if (typeof options.onBeforeClose === 'function' && options.onBeforeClose() === false) return
        closed = true
        options.onClose?.()
      },
    }
    const record = { options, handle, root, body, footer, isClosed: () => closed }
    opened.push(record)
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function makeApi(doc, source, extra = {}) {
  const host = createDialogHost(doc)
  const notifications = []
  const statuses = []
  const api = {
    openDialog: host.openDialog,
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    setStatus(text) {
      statuses.push(text)
    },
    structWorkbench: source,
    ui: createTestDialogUi(doc),
    ...extra,
  }
  return { api, host, notifications, statuses }
}

function createSource(document, overrides = {}) {
  const calls = {
    saveLoad: [],
    applyLoad: [],
    applySpanPointLoad: [],
    savePattern: [],
    saveCase: [],
    saveCombination: [],
    reload: 0,
  }
  const documentHandlers = new Set()
  const source = {
    calls,
    document: () => overrides.document?.() ?? document,
    on(event, handler) {
      if (event !== 'struct/document-changed' || typeof handler !== 'function') return () => {}
      documentHandlers.add(handler)
      return () => documentHandlers.delete(handler)
    },
    emitDocumentChanged(payload = { invalidated: [] }) {
      for (const handler of [...documentHandlers]) handler(payload)
    },
    async reload() {
      calls.reload += 1
    },
    async saveLoad(payload) {
      calls.saveLoad.push(payload)
      if (typeof overrides.saveLoad === 'function') return overrides.saveLoad(payload)
      return { ok: true, action: payload.action, patternId: payload.patternId, loadIndex: 1 }
    },
    async applyLoad(payload) {
      calls.applyLoad.push(payload)
      if (typeof overrides.applyLoad === 'function') return overrides.applyLoad(payload)
      return {
        ok: true,
        action: 'apply',
        mode: payload.mode ?? 'append',
        applied: 1,
        replaced: 0,
        skipped: [],
        notes: [],
      }
    },
    async applySpanPointLoad(payload) {
      calls.applySpanPointLoad.push(payload)
      if (typeof overrides.applySpanPointLoad === 'function')
        return overrides.applySpanPointLoad(payload)
      return {
        ok: true,
        action: 'apply-span-point',
        patternId: payload.patternId,
        applied: (payload.memberIds ?? []).length,
        counts: {
          targets: (payload.memberIds ?? []).length,
          split: (payload.memberIds ?? []).length,
          created: (payload.memberIds ?? []).length,
          reused: 0,
          loads: (payload.memberIds ?? []).length,
        },
        splits: [],
        skipped: [],
        notes: [],
      }
    },
    async savePattern(payload) {
      calls.savePattern.push(payload)
      if (typeof overrides.savePattern === 'function') return overrides.savePattern(payload)
      return { ok: true, action: payload.action, patternId: 99 }
    },
    async saveCase(payload) {
      calls.saveCase.push(payload)
      if (typeof overrides.saveCase === 'function') return overrides.saveCase(payload)
      return { ok: true, action: payload.action, caseId: 77 }
    },
    async saveCombination(payload) {
      calls.saveCombination.push(payload)
      if (typeof overrides.saveCombination === 'function') return overrides.saveCombination(payload)
      return { ok: true, action: payload.action, combinationId: 88 }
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
  const found = findByClass(root, className)
  return found[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

const LINE_LOAD = { kind: 'line', member: 3, direction: 'local-v', q: -30_000 }

/** 样例文档 + 一块 6×4 m 的面：验证面荷载入口与"选中面时点框架荷载"。 */
function documentWithSurface() {
  // 先按 v6 形状组装，再一次性构造 v7（v7 的构件只存 joint 引用）。
  const base = sampleDocumentV6()
  return v7Fixture({
    ...base,
    members: [
      ...base.members,
      {
        id: 9,
        kind: 'surface',
        name: 'S1',
        sectionId: 10,
        materialId: 20,
        points: [
          [0, 0, 0],
          [6, 0, 4],
        ],
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 0, 4],
          [0, 0, 4],
        ],
      },
    ],
  })
}

/** 样例文档 + 一块只导荷虚面（surface.behavior='none'）：验证不能选到壳。 */
function documentWithLoadOnlySurface() {
  const base = documentWithSurface()
  return {
    ...base,
    members: base.members.map((member) =>
      member.id === 9 ? { ...member, surface: { behavior: 'none' } } : member,
    ),
  }
}

/** 样例文档 + 一块面 + 样式里的一条既有面荷载（验证旧文档 transfer 默认）。 */
function documentWithSurfaceLoad(load) {
  const base = documentWithSurface()
  return {
    ...base,
    patterns: base.patterns.map((pattern) =>
      pattern.id === 40 ? { ...pattern, loads: [load] } : pattern,
    ),
  }
}

/** 样例文档 + 把构件 3 换成体块：验证"目标全是体块"的渲染。 */
function documentWithSolid() {
  const base = sampleDocumentV6()
  return v7Fixture({
    ...base,
    members: base.members.map((member) =>
      member.id === 3
        ? {
            ...member,
            kind: 'solid',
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
          }
        : member,
    ),
  })
}

/* ─────────────────────────── 纯函数 ─────────────────────────── */
test('草稿：界面数值按类型转 SI，非法输入不折成 0', () => {
  const line = draftFromLoad(null, 40, 0, LINE_LOAD)
  assert.equal(line.type, 'line')
  assert.equal(line.value, '-30')
  assert.deepEqual(buildLoadPayload({ ...line, value: '-10' }), {
    kind: 'line',
    member: 3,
    direction: 'local-v',
    q: -10_000,
  })

  const nodal = draftFromLoad(null, 40, 1, {
    kind: 'nodal',
    joint: 6,
    components: { fz: -60_000 },
  })
  assert.equal(nodal.type, 'nodal')
  assert.equal(nodal.jointId, 6)
  assert.equal(nodal.value, '-60')
  assert.deepEqual(buildLoadPayload(nodal), {
    kind: 'nodal',
    joint: 6,
    components: { fz: -60_000 },
  })

  const document = sampleDocument()
  const errors = loadDraftErrors(
    { ...line, value: '不是数' },
    document,
  )
  assert.match(errors[0]?.message ?? '', /数值必须是有限数/)
})

test('草稿：面荷载只能落在面上（样例文档没有面 → 明确报错）', () => {
  const document = sampleDocument()
  const draft = draftFromLoad(null, 40, 0, LINE_LOAD)
  const errors = loadDraftErrors({ ...draft, type: 'surface', value: '-2' }, document)
  assert.match(errors[0]?.message ?? '', /面荷载只能施加在面构件（surface）上/)
})

test('草稿：集中力六个分量全零 / 缺目标也在提交前拦下', () => {
  const document = sampleDocument()
  const draft = draftFromLoad(null, 40, 0, {
    kind: 'nodal',
    joint: 5,
    components: { fz: -60_000 },
  })
  assert.match(
    loadDraftErrors({ ...draft, value: '0' }, document)[0]?.message ?? '',
    /分量不能为 0/,
  )
  // P6.5：施加模式下目标来自选择（草稿里没有 joint），只有"编辑既有荷载"
  // 才要求 jointId；这里显式用 editing 口径验证那条分支仍然拦得住。
  assert.match(
    loadDraftErrors({ ...draft, jointId: undefined }, document, { editing: true })[0]?.message ?? '',
    /找不到目标节点/,
  )
})

test('草稿：温度荷载 → 文档 TemperatureLoad（负值允许、梯度缺省 0、alpha 可留空）', () => {
  const document = sampleDocument()
  const draft = blankLoadDraft({
    type: 'temperature',
    patternId: 40,
    memberId: 3,
    dtUniform: '-20',
    dtGradient: '',
    alpha: '',
  })
  assert.deepEqual(loadDraftErrors(draft, document), [])
  assert.deepEqual(buildLoadPayload(draft), {
    kind: 'temperature',
    member: 3,
    dtUniform: -20,
  })

  assert.deepEqual(
    buildLoadPayload({ ...draft, dtGradient: '-10', alpha: '1.2e-5' }),
    { kind: 'temperature', member: 3, dtUniform: -20, dtGradient: -10, alpha: 1.2e-5 },
  )

  assert.match(
    loadDraftErrors({ ...draft, dtUniform: '0' }, document)[0]?.message ?? '',
    /不会产生任何约束应变/,
  )
  assert.match(
    loadDraftErrors({ ...draft, alpha: '0' }, document)[0]?.message ?? '',
    /必须是正的有限数/,
  )
  assert.match(
    loadDraftErrors({ ...draft, dtUniform: '不是数' }, document)[0]?.message ?? '',
    /必须是有限数值/,
  )
})

test('草稿：温度荷载接受 frame / surface / solid（solid 只均匀升温）；其它类型显式拒绝', () => {
  const document = sampleDocument()
  const solidDocument = {
    ...document,
    members: document.members.map((member) =>
      member.id === 3
        ? {
            ...member,
            kind: 'solid',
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
          }
        : member,
    ),
  }
  const surfaceDocument = {
    ...document,
    members: document.members.map((member) =>
      member.id === 3 ? { ...member, kind: 'surface' } : member,
    ),
  }
  const draft = blankLoadDraft({
    type: 'temperature',
    patternId: 40,
    memberId: 3,
    dtUniform: '20',
  })
  // P5.2：体块支持均匀升温。
  assert.deepEqual(loadDraftErrors(draft, solidDocument), [])
  // 体块不允许温度梯度（派生 / 内核都会拒绝）。
  assert.match(
    loadDraftErrors({ ...draft, dtGradient: '5' }, solidDocument)[0]?.message ?? '',
    /只支持均匀升温|温度梯度/,
  )
  // P16：面构件（壳 / 板 / 膜）也接受温度；梯度沿板厚，不在这里拦。
  assert.deepEqual(loadDraftErrors(draft, surfaceDocument), [])
  // 但"种类对、单元能力不对"的只导荷面要给出可操作的拒绝原因；三角壳的
  // 线性温度已经接通，不再按角点数拒绝。
  const loadOnlyDocument = {
    ...document,
    members: document.members.map((member) =>
      member.id === 3 ? { ...member, kind: 'surface', surface: { behavior: 'none' } } : member,
    ),
  }
  assert.match(
    loadDraftErrors(draft, loadOnlyDocument)[0]?.message ?? '',
    /只导荷面/,
  )
  const triangleDocument = {
    ...document,
    members: document.members.map((member) =>
      member.id === 3 ? { ...member, kind: 'surface', joints: [1, 2, 3] } : member,
    ),
  }
  assert.deepEqual(loadDraftErrors(draft, triangleDocument), [])
  // 非目标类型（link）仍显式拒绝，并给出可用种类。
  const linkDocument = {
    ...document,
    members: document.members.map((member) =>
      member.id === 3 ? { ...member, kind: 'link' } : member,
    ),
  }
  assert.match(
    loadDraftErrors(draft, linkDocument)[0]?.message ?? '',
    /只能施加在框架构件（frame）、面构件（surface）或体块（solid）上/,
  )
})

test('草稿：应变荷载 → 文档 StrainLoad（科学计数法、负值 = 预张、0 拒绝）', () => {
  const document = sampleDocument()
  const draft = blankLoadDraft({ type: 'strain', patternId: 40, memberId: 3, eps0: '-5e-4' })
  assert.deepEqual(loadDraftErrors(draft, document), [])
  assert.deepEqual(buildLoadPayload(draft), { kind: 'strain', member: 3, eps0: -5e-4 })

  assert.match(
    loadDraftErrors({ ...draft, eps0: '0' }, document)[0]?.message ?? '',
    /不能为 0/,
  )
  assert.match(
    loadDraftErrors({ ...draft, eps0: 'abc' }, document)[0]?.message ?? '',
    /必须是有限数值/,
  )
  assert.match(
    loadDraftErrors({ ...draft, eps0: '' }, document)[0]?.message ?? '',
    /必须给出均匀初始应变/,
  )
})

test('草稿：应变荷载面形态必须给三个分量，全 0 被拒', () => {
  const draft = blankLoadDraft({
    type: 'strain',
    patternId: 40,
    memberId: 9,
    strainForm: 'surface',
    epsX: '1e-3',
    epsY: '-2e-4',
    epsGamma: '0',
  })
  assert.deepEqual(loadDraftErrors(draft, sampleDocument()), [])
  assert.deepEqual(buildLoadPayload(draft), {
    kind: 'strain',
    member: 9,
    eps: [1e-3, -2e-4, 0],
  })
  assert.match(
    loadDraftErrors({ ...draft, epsY: '' }, sampleDocument())[0]?.message ?? '',
    /必须给出三个分量/,
  )
  assert.match(
    loadDraftErrors({ ...draft, epsX: '0', epsY: '0', epsGamma: '0' }, sampleDocument())[0]
      ?.message ?? '',
    /不能全为 0/,
  )

  // 框架形态仍只收标量 ε0。
  const frame = blankLoadDraft({
    type: 'strain',
    patternId: 40,
    memberId: 3,
    strainForm: 'frame',
    eps0: '-5e-4',
  })
  assert.deepEqual(loadDraftErrors(frame, sampleDocument()), [])
  assert.deepEqual(buildLoadPayload(frame), { kind: 'strain', member: 3, eps0: -5e-4 })

  // 混合选择无法用一条荷载表达。
  assert.match(
    loadDraftErrors(
      { ...frame, strainForm: 'mixed' },
      sampleDocument(),
    )[0]?.message ?? '',
    /分两次施加/,
  )
})

test('草稿：编辑既有温度 / 应变荷载时回填原文，不丢字段', () => {
  const temperature = draftFromLoad(null, 40, 2, {
    kind: 'temperature',
    member: 3,
    dtUniform: 20,
    dtGradient: -8,
    alpha: 1.2e-5,
  })
  assert.equal(temperature.type, 'temperature')
  assert.equal(temperature.dtUniform, '20')
  assert.equal(temperature.dtGradient, '-8')
  assert.equal(temperature.alpha, '0.000012')
  assert.deepEqual(buildLoadPayload(temperature), {
    kind: 'temperature',
    member: 3,
    dtUniform: 20,
    dtGradient: -8,
    alpha: 1.2e-5,
  })

  const strain = draftFromLoad(null, 40, 3, { kind: 'strain', member: 3, eps0: -5e-4 })
  assert.equal(strain.type, 'strain')
  assert.equal(strain.strainForm, 'frame')
  assert.equal(strain.eps0, '-0.0005')
  assert.deepEqual(buildLoadPayload(strain), { kind: 'strain', member: 3, eps0: -5e-4 })

  // 面应变：回填三个分量（原文保留），提交仍是 eps 数组。
  const surfaceStrain = draftFromLoad(null, 40, 4, {
    kind: 'strain',
    member: 9,
    eps: [1e-3, -2e-4, 5e-5],
  })
  assert.equal(surfaceStrain.type, 'strain')
  assert.equal(surfaceStrain.strainForm, 'surface')
  assert.equal(surfaceStrain.epsX, '0.001')
  assert.equal(surfaceStrain.epsY, '-0.0002')
  assert.equal(surfaceStrain.epsGamma, '0.00005')
  assert.deepEqual(buildLoadPayload(surfaceStrain), {
    kind: 'strain',
    member: 9,
    eps: [1e-3, -2e-4, 5e-5],
  })
})

test('草稿：ignored 荷载回填 / 提交保留 ignored，并在编辑期跳过目标能力错误', () => {
  const document = sampleDocument()
  const plateDocument = {
    ...document,
    members: document.members.map((member) =>
      member.id === 3 ? { ...member, kind: 'surface', surface: { behavior: 'plate' } } : member,
    ),
  }
  const temperature = draftFromLoad(null, 40, 0, {
    kind: 'temperature',
    member: 3,
    dtUniform: 20,
    alpha: 1.2e-5,
    ignored: true,
  })
  assert.equal(temperature.ignored, true)
  assert.deepEqual(buildLoadPayload(temperature), {
    kind: 'temperature',
    member: 3,
    ignored: true,
    dtUniform: 20,
    alpha: 1.2e-5,
  })

  const strain = draftFromLoad(null, 40, 1, {
    kind: 'strain',
    member: 3,
    eps: [1e-3, 0, 0],
  })
  assert.match(loadDraftErrors(strain, plateDocument)[0]?.message ?? '', /纯弯板/)
  strain.ignored = true
  assert.deepEqual(loadDraftErrors(strain, plateDocument), [])
  assert.deepEqual(buildLoadPayload(strain), {
    kind: 'strain',
    member: 3,
    ignored: true,
    eps: [1e-3, 0, 0],
  })
})

/* ─────────────────────────── 施加荷载窗口 ─────────────────────────── */

test('施加荷载：线荷载默认字段就是线荷载那套（分量 / 坐标系可见，位置不可见）', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, { source: api.structWorkbench })

  const record = host.last()
  assert.equal(record.options.title, '施加荷载')
  // P155：施加荷载对话框改用 wide 档（720×600）；复杂表单要宽度放两列。
  assert.equal(record.options.size, 'wide')
  assert.equal(record.options.width, undefined)
  assert.equal(byClass(record.root, 'load-direction-row').hidden, false, '线荷载显示分量/坐标系')
  assert.equal(byClass(record.root, 'load-nodal-row').hidden, true, '线荷载不显示集中力的位置')
  assert.equal(byClass(record.root, 'load-value-unit').textContent, 'kN/m')
  // P16 用户裁决：框架荷载默认重力方向，轴下拉收起（重力方向不需要轴）。
  assert.equal(byClass(record.root, 'load-coordinate').value, 'gravity')
  assert.equal(byClass(record.root, 'load-direction').hidden, true)
})

test('施加荷载：锁定态仍可打开查看，应用 / 确定禁用；解锁后恢复', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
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
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    store,
    selectionSet: { members: [3], nodes: [] },
  })
  const record = host.last()
  const value = byClass(record.root, 'load-value')
  value.value = '-10'
  value.dispatch('input')

  assert.equal(byClass(record.footer, 'load-apply').disabled, true)
  assert.equal(byClass(record.footer, 'load-confirm').disabled, true)
  assert.notEqual(value.disabled, true, '字段仍可查看 / 编辑草稿')

  store.setLocked(false)
  assert.equal(byClass(record.footer, 'load-apply').disabled, false)
  assert.equal(byClass(record.footer, 'load-confirm').disabled, false)
})

test('施加荷载：切到集中力只显示位置字段，单位变 kN', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, { source: api.structWorkbench })
  const record = host.last()

  const nodalRadio = maybeClass(record.root, 'load-type-nodal')
  nodalRadio.checked = true
  nodalRadio.dispatch('change')

  // 结点荷载也显示方向行：方向下拉只有「分量 / 重力（-Z）」两种取值。
  assert.equal(byClass(record.root, 'load-direction-row').hidden, false)
  assert.equal(byClass(record.root, 'load-nodal-row').hidden, false)
  assert.equal(byClass(record.root, 'load-value-unit').textContent, 'kN')
  // 换类型时方向回到该类型默认：结点荷载默认全局分量，不继承线荷载的重力。
  assert.equal(byClass(record.root, 'load-coordinate').value, 'global')
  assert.equal(byClass(record.root, 'load-component').hidden, false)
})

test('施加荷载：数值非法 → 红框 + 中文错误 + 提交禁用；改成合法后恢复', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    selectionSet: { members: [3], nodes: [] },
  })
  const record = host.last()

  const value = byClass(record.root, 'load-value')
  const apply = byClass(record.footer, 'load-apply')
  value.value = ''
  value.dispatch('input')
  // P155：字段错误只就地显示一次；汇总条不再重复同一条字段错误。
  assert.match(record.root.textContent, /数值必须是有限数/)
  assert.equal(byClass(record.root, 'load-error').textContent, '')
  assert.equal(apply.disabled, true)
  assert.match(value.className, /is-invalid/)

  value.value = '-10'
  value.dispatch('input')
  assert.equal(byClass(record.root, 'load-error').textContent, '')
  assert.equal(apply.disabled, false)
  assert.doesNotMatch(value.className, /is-invalid/)
})

test('施加荷载「应用」：不关窗、按 SI 提交、状态栏说明箭头显示', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host, statuses } = makeApi(doc, source)
  const handle = openLoadEditorDialog(api, {
    source,
    selectionSet: { members: [3], nodes: [] },
  })
  const record = host.last()

  byClass(record.root, 'load-value').value = '10'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.equal(source.calls.applyLoad.length, 1, '应用发一次 POST')
  assert.deepEqual(source.calls.applyLoad[0], {
    patternId: 40,
    // 默认重力方向：正值向下，界面上不再需要选轴。
    load: { kind: 'line', direction: 'gravity', q: 10_000 },
    targets: { memberIds: [3], surfaceIds: [], jointIds: [] },
    mode: 'append',
  })
  assert.match(statuses.at(-1) ?? '', /已施加 1 条荷载/)
  assert.equal(record.isClosed(), false, '「应用」不关窗，可以连续加多条')
  assert.equal(handle, record.handle)
})

test('施加荷载：节点荷载没有位置 / 端部行，按 joint id 提交', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'nodal',
    lockType: true,
    selectionSet: { members: [], nodes: [2] },
  })
  const record = host.last()

  // ADR-0057：节点荷载作用在结点上，没有"构件端部 i/j"可选。
  assert.equal(findByClass(record.root, 'load-end').length, 0, '位置 / 端部行已删除')
  byClass(record.root, 'load-value').value = '-60'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0], {
    patternId: 40,
    load: { kind: 'nodal', components: { fz: -60_000 } },
    targets: { memberIds: [], surfaceIds: [], jointIds: [2] },
    mode: 'append',
  })
})

test('施加荷载：编辑既有荷载用 update + 原下标，且不允许换样式', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initial: { patternId: 40, loadIndex: 0, load: LINE_LOAD },
  })
  const record = host.last()

  assert.equal(record.options.title, '编辑荷载')
  const style = byClass(record.root, 'load-pattern')
  assert.equal(style.disabled, true, '换样式等于删掉再建一条，会改变撤销粒度')
  assert.equal(style.value, '40')
  assert.equal(byClass(record.root, 'load-value').value, '-30')

  byClass(record.root, 'load-value').value = '-12'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveLoad[0], {
    action: 'update',
    patternId: 40,
    loadIndex: 0,
    load: { kind: 'line', member: 3, direction: 'local-v', q: -12_000 },
  })
  assert.equal(record.isClosed(), true, '「确定」保存成功后关窗')
})

test('施加荷载：编辑型 ignored 应变荷载保留勾选，提交 ignored:true', async () => {
  const plateDocument = {
    ...sampleDocument(),
    members: sampleDocument().members.map((member) =>
      member.id === 3 ? { ...member, kind: 'surface', surface: { behavior: 'plate' } } : member,
    ),
  }
  const source = createSource(plateDocument)
  const { api, host } = makeApi(createStubDocument(), source)
  openLoadEditorDialog(api, {
    source,
    initial: {
      patternId: 40,
      loadIndex: 0,
      load: { kind: 'strain', member: 3, eps: [1e-3, 0, 0], ignored: true },
    },
  })
  const record = host.last()
  const checkbox = byClass(record.root, 'load-ignored-checkbox')
  assert.equal(byClass(record.root, 'load-ignored-block').hidden, false)
  assert.equal(checkbox.checked, true, '编辑既有忽略荷载时回填勾选')

  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveLoad[0], {
    action: 'update',
    patternId: 40,
    loadIndex: 0,
    load: { kind: 'strain', member: 3, ignored: true, eps: [1e-3, 0, 0] },
  })
})

test('编辑荷载选择器：列出现有荷载，点击编辑后打开既有荷载编辑器', () => {
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(createStubDocument(), source)
  const picked = []
  openLoadPickerDialog(api, {
    source,
    onSelect: (selection) => picked.push(selection),
  })
  const picker = host.last()
  assert.equal(picker.options.title, '编辑荷载')
  assert.ok(
    findByClass(picker.root, 'load-picker-group-title').some((title) =>
      title.textContent.includes('恒载样式'),
    ),
  )
  const editButtons = findByClass(picker.root, 'load-picker-edit')
  assert.ok(editButtons.length >= 1)

  editButtons[0].dispatch('click')
  assert.equal(picker.isClosed(), true, '选中后关闭选择器')
  assert.equal(picked.length, 1)
  assert.equal(picked[0].patternId, 40)
  assert.equal(picked[0].loadIndex, 0)
  const editor = host.last()
  assert.notEqual(editor, picker)
  assert.equal(editor.options.title, '编辑荷载')
})

test('施加荷载：服务端错误在 footer 原样显示，窗口不关', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument(), {
    applyLoad: () => ({
      ok: false,
      error: { code: 'load-target-missing', message: '构件 #999 不存在：结点荷载必须施加在已有构件上。', field: 'load.member' },
    }),
  })
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, { source, selectionSet: { members: [3], nodes: [] } })
  const record = host.last()

  byClass(record.root, 'load-value').value = '-10'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.match(byClass(record.footer, 'load-footer-error').textContent, /构件 #999 不存在/)
  assert.equal(record.isClosed(), false)
})

test('施加荷载：没有对话框能力时显式报错，不静默失败', () => {
  const notifications = []
  assert.throws(
    () => openLoadEditorDialog({ notify: (message) => notifications.push(message) }, {}),
    /需要对话框能力（api\.openDialogShell \/ api\.openDialog）/,
  )
})

/* ─────────────── 独立入口：类型锁定 + 目标预填 ─────────────── */

test('节点荷载入口：标题/对话框 id/只读类型行都对，类型单选不再出现', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    initialType: 'nodal',
    lockType: true,
    target: { kind: 'member', id: 1 },
  })
  const record = host.last()
  assert.equal(record.options.title, '节点荷载')
  assert.equal(record.options.id, LOAD_DIALOG_IDS.applyNodal)
  assert.equal(applyDialogIdFor('nodal'), LOAD_DIALOG_IDS.applyNodal)
  assert.equal(byClass(record.root, 'load-type-locked').textContent, '节点荷载')
  assert.match(byClass(record.root, 'load-type-locked-hint').textContent, /本入口固定类型/)
  assert.equal(findByClass(record.root, 'load-type-input').length, 0, '锁定后不能切换类型')
  assert.equal(byClass(record.root, 'load-direction-row').hidden, false)
  assert.equal(byClass(record.root, 'load-nodal-row').hidden, false)
  assert.equal(byClass(record.root, 'load-value-unit').textContent, 'kN')
})

test('节点荷载入口：选中节点 → 目标就是 joint id，不做锚点规范化说明', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'nodal',
    lockType: true,
    // [0,0,4] 是构件 1 j 与构件 3 i 的共享节点；目标身份就是 joint #2，
    // 没有"构件 + 端部"的规范化（ADR-0057）。
    selectionSet: { members: [], nodes: [2] },
  })
  const record = host.last()
  assert.match(byClass(record.root, 'load-selection-summary').textContent, /已选/)
  assert.match(byClass(record.root, 'load-selection-summary').textContent, /节点 1/)
  assert.equal(byClass(record.root, 'load-selection-detail').textContent, '')

  byClass(record.root, 'load-value').value = '-50'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [],
    surfaceIds: [],
    jointIds: [2],
  })
})

test('节点荷载：构件 + 节点混选 → 只取节点 joint，构件没有位置概念', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'nodal',
    lockType: true,
    // 构件 1 不是节点荷载目标（没有位置概念）；节点 2 = joint 2 是唯一目标。
    selectionSet: { members: [1], nodes: [2] },
  })
  const record = host.last()
  const summary = byClass(record.root, 'load-selection-summary').textContent
  assert.match(summary, /本次将施加 1 个/)
  assert.doesNotMatch(summary, /跳过|不兼容/)

  byClass(record.root, 'load-value').value = '-10'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [],
    surfaceIds: [],
    jointIds: [2],
  })
  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'nodal',
    components: { fz: -10_000 },
  })
})

test('节点荷载入口：空选择 → 摘要给可操作提示、提交禁用', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    initialType: 'nodal',
    lockType: true,
  })
  const record = host.last()
  assert.match(
    byClass(record.root, 'load-selection-summary').textContent,
    /没有可施加节点荷载的选中对象/,
  )
  assert.equal(byClass(record.footer, 'load-apply').disabled, true)
})

test('节点荷载入口：不存在的 joint 如实说不支持，提交禁用', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(v7Fixture(sampleDocumentV6())))
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    initialType: 'nodal',
    lockType: true,
    target: { kind: 'node', id: 999 },
  })
  const record = host.last()
  const summary = byClass(record.root, 'load-selection-summary').textContent
  assert.match(summary, /没有可施加节点荷载的选中对象/)
  assert.equal(byClass(record.footer, 'load-apply').disabled, true)
})

test('面荷载入口：选中面 + 框架混选 → 只对目标面生效，界面不提示"跳过不兼容"', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    initialType: 'surface',
    lockType: true,
    selectionSet: { members: [1, 9], nodes: [] },
  })
  const record = host.last()
  assert.equal(record.options.title, '面荷载')
  assert.equal(record.options.id, LOAD_DIALOG_IDS.applySurface)
  assert.equal(byClass(record.root, 'load-value-unit').textContent, 'kN/m²')
  // 默认方向 = 重力（P16）。
  assert.equal(byClass(record.root, 'load-coordinate').value, 'gravity')
  const summary = byClass(record.root, 'load-selection-summary').textContent
  assert.match(summary, /框架 1、面 1/)
  assert.match(summary, /本次将施加 1 个面荷载/)
  // 混选静默过滤：界面不出现跳过计数 / 不兼容目标提示。
  const detail = byClass(record.root, 'load-selection-detail').textContent
  assert.doesNotMatch(summary, /跳过|不兼容/)
  assert.doesNotMatch(detail, /跳过|不兼容/)
  assert.equal(byClass(record.root, 'load-selection-detail').dataset.tone, '')

  byClass(record.root, 'load-value').value = '2'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'surface',
    direction: 'gravity',
    q: 2_000,
    transfer: { target: 'shell' },
  })
  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [],
    surfaceIds: [9],
    jointIds: [],
  })
})

test('框架荷载入口：选中面 + 框架混选 → 只对框架生效，界面不提示"跳过不兼容"', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    initialType: 'line',
    lockType: true,
    selectionSet: { members: [9, 3], nodes: [] },
  })
  const record = host.last()
  assert.equal(record.options.title, '框架荷载')
  assert.equal(record.options.id, LOAD_DIALOG_IDS.applyFrame)
  // 默认方向 = 重力（P16）。
  assert.equal(byClass(record.root, 'load-coordinate').value, 'gravity')
  const summary = byClass(record.root, 'load-selection-summary').textContent
  assert.match(summary, /本次将施加 1 个框架荷载/)
  assert.doesNotMatch(summary, /跳过|不兼容/)
  assert.doesNotMatch(byClass(record.root, 'load-selection-detail').textContent, /跳过|不兼容/)

  byClass(record.root, 'load-value').value = '10'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'line',
    direction: 'gravity',
    q: 10_000,
  })
  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [3],
    surfaceIds: [],
    jointIds: [],
  })
})

test('面荷载入口：文档没有可施加的面 → 摘要说明原因、提交禁用', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    initialType: 'surface',
    lockType: true,
    selectionSet: { members: [1], nodes: [] },
  })
  const record = host.last()
  assert.match(
    byClass(record.root, 'load-selection-summary').textContent,
    /没有可施加面荷载的选中对象|面荷载只能施加在面构件/,
  )
  assert.equal(byClass(record.footer, 'load-apply').disabled, true)
})

test('基础施加入口端到端：节点 / 框架 / 面各提交一条形状正确的荷载', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)

  // 节点荷载：节点 #2 → 目标就是 joint id（没有位置 / 端部）。
  openLoadEditorDialog(api, {
    source,
    initialType: 'nodal',
    lockType: true,
    selectionSet: { members: [], nodes: [2] },
  })
  let record = host.last()
  byClass(record.root, 'load-value').value = '-50'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[0], {
    patternId: 40,
    load: { kind: 'nodal', components: { fz: -50_000 } },
    targets: { memberIds: [], surfaceIds: [], jointIds: [2] },
    mode: 'append',
  })
  assert.equal(record.isClosed(), true)

  // 框架荷载：选中梁 #3，默认重力方向（P16），10 kN/m 向下。
  openLoadEditorDialog(api, {
    source,
    initialType: 'line',
    lockType: true,
    selectionSet: { members: [3], nodes: [] },
  })
  record = host.last()
  assert.equal(record.options.title, '框架荷载')
  assert.equal(byClass(record.root, 'load-coordinate').value, 'gravity')
  byClass(record.root, 'load-value').value = '10'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[1].load, {
    kind: 'line',
    direction: 'gravity',
    q: 10_000,
  })

  // 面荷载：默认重力方向；切到整体系 Z 后按整体坐标提交 -2 kN/m²。
  const surfaceSource = createSource(documentWithSurface())
  const surfaceApi = makeApi(doc, surfaceSource)
  openLoadEditorDialog(surfaceApi.api, {
    source: surfaceSource,
    initialType: 'surface',
    lockType: true,
    selectionSet: { members: [9], nodes: [] },
  })
  record = surfaceApi.host.last()
  assert.equal(byClass(record.root, 'load-coordinate').value, 'gravity')
  byClass(record.root, 'load-value').value = '-2'
  byClass(record.root, 'load-value').dispatch('input')
  const coordinate = byClass(record.root, 'load-coordinate')
  coordinate.value = 'global'
  coordinate.dispatch('change')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()
  assert.deepEqual(surfaceSource.calls.applyLoad[0].load, {
    kind: 'surface',
    direction: 'global-Z',
    q: -2_000,
    transfer: { target: 'shell' },
  })
})

/* ─────────────────────────── 样式 / 工况 / 组合 ─────────────────────────── */

test('样式对话框：新建提交名称/种类/空荷载数组', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source })
  const record = host.last()
  assert.equal(record.options.id, LOAD_DIALOG_IDS.pattern)
  assert.equal(record.options.height, 640, '定义对话框统一固定高度')
  assert.ok(byClass(record.root, 'bio-ui-form-grid'), '样式表单使用共享 FormGrid')
  assert.match(
    String(byClass(record.footer, 'load-pattern-save').className),
    /bio-ui-btn/,
    '主操作走 Button 原语，而不是裸 button',
  )

  // 与材料/截面对话框一致：默认选中第一条，新建要点「+ 新建」。
  byClass(record.root, 'load-pattern-new').dispatch('click')
  byClass(record.root, 'load-pattern-name').value = '风载 2'
  byClass(record.root, 'load-pattern-name').dispatch('input')
  byClass(record.root, 'load-pattern-kind').value = 'wind'
  byClass(record.footer, 'load-pattern-save').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.savePattern[0], {
    action: 'create',
    pattern: { name: '风载 2', kind: 'wind', loads: [] },
  })
})

test('样式对话框：左侧列出全部样式，点选切换右侧参数（不再是单张小表单）', async () => {
  const doc = createStubDocument()
  const fixture = sampleDocument()
  const source = createSource(fixture)
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source })
  const record = host.last()
  await flush()

  const items = findByClass(record.root, 'load-pattern-list-item')
  assert.equal(items.length, fixture.patterns.length, '列表显示文档里的每一条样式')
  assert.match(record.root.textContent, /荷载样式/)
  assert.match(byClass(record.root, 'load-pattern-name').value, /./, '默认选中第一条并回填名称')

  // 点第二条：右侧名称/种类跟着换。
  const second = fixture.patterns[1]
  items[1].dispatch('click')
  await flush()
  assert.equal(byClass(record.root, 'load-pattern-name').value, second.name)
})

test('样式对话框：AI 写入后刷新左列表（有草稿时只换列表、不覆盖输入）', async () => {
  const doc = createStubDocument()
  const fixture = sampleDocument()
  const source = createSource(fixture)
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source })
  const record = host.last()
  await flush()

  byClass(record.root, 'load-pattern-name').value = '正在输入'
  byClass(record.root, 'load-pattern-name').dispatch('input')
  fixture.patterns.push({ id: 999, name: 'AI-样式', kind: 'live', loads: [] })
  source.emitDocumentChanged()
  await flush()

  assert.match(record.root.textContent, /AI-样式/, 'AI 新建的样式必须出现在列表里')
  assert.equal(byClass(record.root, 'load-pattern-name').value, '正在输入', '草稿不被覆盖')
})

test('样式对话框：删除被工况引用时显示服务端中文原因、不关窗', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument(), {
    savePattern: () => ({
      ok: false,
      error: {
        code: 'pattern-in-use',
        message: '荷载样式 恒载样式（id 40）仍被 2 个荷载工况引用：恒载（id 50）、恒载+风载（id 52）。',
        field: 'patternId',
      },
    }),
  })
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, {
    source,
    pattern: sampleDocument().patterns[0],
    confirm: () => true,
  })
  const record = host.last()
  byClass(record.footer, 'load-pattern-delete').dispatch('click')
  await flush()

  assert.match(byClass(record.footer, 'load-footer-error').textContent, /仍被 2 个荷载工况引用/)
  assert.equal(record.isClosed(), false)
})

test('样式对话框：编辑只提交元数据，不带旧 loads；未知 kind 保留为禁用选项', async () => {
  const doc = createStubDocument()
  const fixture = sampleDocument()
  fixture.patterns[0].kind = 'future-kind'
  const source = createSource(fixture)
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source })
  const record = host.last()
  await flush()

  const kind = byClass(record.root, 'load-pattern-kind')
  assert.equal(kind.value, 'future-kind', '未知种类不能被静默回填成 dead')
  const unknown = kind.children.find((option) => option.value === 'future-kind')
  assert.equal(unknown?.disabled, true, '未知种类只读保留，用户可显式改选支持的选项')

  const name = byClass(record.root, 'load-pattern-name')
  name.value = '只改名称'
  name.dispatch('input')
  byClass(record.footer, 'load-pattern-save').dispatch('click')
  await flush()

  const payload = source.calls.savePattern[0]
  assert.equal(payload.action, 'update')
  assert.equal(payload.patternId, 40)
  assert.equal(payload.pattern.name, '只改名称')
  assert.equal(payload.pattern.kind, 'future-kind')
  assert.equal('loads' in payload.pattern, false, '更新样式元数据不能回传打开时的旧荷载数组')
})

test('样式对话框：首次异步重载不覆盖用户已输入的草稿', async () => {
  const doc = createStubDocument()
  const fixture = sampleDocument()
  const source = createSource(fixture)
  let releaseReload
  source.reload = () =>
    new Promise((resolve) => {
      releaseReload = resolve
    })
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source })
  const record = host.last()

  const name = byClass(record.root, 'load-pattern-name')
  name.value = 'reload 完成前输入'
  name.dispatch('input')
  assert.equal(typeof releaseReload, 'function', '首次 reload 应处于等待状态')
  releaseReload()
  await flush()

  assert.equal(name.value, 'reload 完成前输入', '异步重载回来只能刷新列表，不能覆盖草稿')
})

test('样式对话框：首次异步重载用最新文档刷新 options.pattern，外部删除时切新建并提示（B3-H9）', async () => {
  // 1. options.pattern 是旧快照，reload 回来拿到最新字段 → 表单更新为最新字段。
  {
    const doc = createStubDocument()
    const fixture = sampleDocument()
    const stalePattern = { ...fixture.patterns[0], name: '旧恒载名', kind: 'dead' }
    const freshPattern = {
      ...fixture.patterns[0],
      name: '服务端最新名',
      kind: 'live',
      selfWeightMultiplier: 0.5,
    }
    let releaseReload
    const source = createSource(fixture)
    source.reload = () =>
      new Promise((resolve) => {
        releaseReload = () => {
          fixture.patterns = [freshPattern, fixture.patterns[1]]
          resolve()
        }
      })
    const { api, host } = makeApi(doc, source)
    openPatternDialog(api, { source, pattern: stalePattern })
    const record = host.last()

    assert.equal(byClass(record.root, 'load-pattern-name').value, '旧恒载名')
    releaseReload()
    await flush()

    assert.equal(byClass(record.root, 'load-pattern-name').value, '服务端最新名')
    assert.equal(byClass(record.root, 'load-pattern-kind').value, 'live')
    assert.equal(byClass(record.root, 'load-pattern-multiplier').value, '0.5')
  }

  // 2. options.pattern 在首次 reload 时已被外部删除（用户未输入）→ 切新建模式并提示。
  {
    const doc = createStubDocument()
    const fixture = sampleDocument()
    const stalePattern = { ...fixture.patterns[0] }
    let releaseReload
    const source = createSource(fixture)
    source.reload = () =>
      new Promise((resolve) => {
        releaseReload = () => {
          fixture.patterns = fixture.patterns.filter((item) => item.id !== stalePattern.id)
          resolve()
        }
      })
    const { api, host } = makeApi(doc, source)
    openPatternDialog(api, { source, pattern: stalePattern })
    const record = host.last()

    releaseReload()
    await flush()

    assert.match(byClass(record.footer, 'load-footer-error').textContent, /已被删除/)
    assert.equal(byClass(record.footer, 'load-pattern-delete').hidden, true)
    byClass(record.footer, 'load-pattern-save').dispatch('click')
    await flush()
    assert.equal(source.calls.savePattern[0].action, 'create')
  }

  // 3. options.pattern 在首次 reload 前用户已输入草稿，且该样式已被外部删除 → 保留草稿并切新建模式。
  {
    const doc = createStubDocument()
    const fixture = sampleDocument()
    const stalePattern = { ...fixture.patterns[0] }
    let releaseReload
    const source = createSource(fixture)
    source.reload = () =>
      new Promise((resolve) => {
        releaseReload = () => {
          fixture.patterns = fixture.patterns.filter((item) => item.id !== stalePattern.id)
          resolve()
        }
      })
    const { api, host } = makeApi(doc, source)
    openPatternDialog(api, { source, pattern: stalePattern })
    const record = host.last()

    const name = byClass(record.root, 'load-pattern-name')
    name.value = '用户在重载前改的名字'
    name.dispatch('input')

    releaseReload()
    await flush()

    assert.equal(name.value, '用户在重载前改的名字', '不能覆盖用户输入')
    assert.match(byClass(record.footer, 'load-footer-error').textContent, /已被删除/)
    assert.equal(byClass(record.footer, 'load-pattern-delete').hidden, true)
    byClass(record.footer, 'load-pattern-save').dispatch('click')
    await flush()
    assert.equal(source.calls.savePattern[0].action, 'create')
    assert.equal(source.calls.savePattern[0].pattern.name, '用户在重载前改的名字')
  }
})

test('样式对话框：当前样式被外部删除时转为新建状态，草稿可按新建保存', async () => {
  const doc = createStubDocument()
  const fixture = sampleDocument()
  const source = createSource(fixture)
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source })
  const record = host.last()
  await flush()

  const name = byClass(record.root, 'load-pattern-name')
  name.value = '外部删除后的草稿'
  name.dispatch('input')
  const originalLoads = fixture.patterns[0].loads
  fixture.patterns = fixture.patterns.filter((pattern) => pattern.id !== 40)
  source.emitDocumentChanged()
  await flush()

  assert.match(record.root.textContent, /已被删除/)
  assert.equal(byClass(record.footer, 'load-pattern-delete').hidden, true)
  byClass(record.footer, 'load-pattern-save').dispatch('click')
  await flush()

  const payload = source.calls.savePattern[0]
  assert.equal(payload.action, 'create', '编辑目标已消失，保存必须真的走新建')
  assert.equal(payload.pattern.name, '外部删除后的草稿')
  assert.deepEqual(payload.pattern.loads, originalLoads, '新建保留草稿里的荷载')
})

test('样式对话框：没有确认能力时删除被拒绝并报错，不发删除请求', async () => {
  const doc = createStubDocument()
  const fixture = sampleDocument()
  const source = createSource(fixture)
  const { api, host, notifications } = makeApi(doc, source, { ui: {} })
  openPatternDialog(api, { source })
  const record = host.last()
  await flush()

  byClass(record.footer, 'load-pattern-delete').dispatch('click')
  await flush()

  assert.equal(source.calls.savePattern.length, 0, '问不了就不能删')
  assert.ok(notifications.some((item) => item.kind === 'error'), '缺少确认能力必须明确报错')
  assert.equal(record.isClosed(), false)
})

test('样式对话框：删除确认使用文档里的实际名称，而不是未保存草稿名', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  let prompt = ''
  const confirm = (message) => {
    prompt = message
    return false
  }
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source, confirm })
  const record = host.last()
  await flush()

  const name = byClass(record.root, 'load-pattern-name')
  name.value = '还没保存的新名字'
  name.dispatch('input')
  byClass(record.footer, 'load-pattern-delete').dispatch('click')
  await flush()

  assert.match(prompt, /恒载样式/, '确认框应说实际将被删除的样式')
  assert.doesNotMatch(prompt, /还没保存的新名字/)
  assert.equal(source.calls.savePattern.length, 0)
})

test('样式对话框：删除唯一且已修改的样式后直接进入新建，不再二次弹放弃确认', async () => {
  const doc = createStubDocument()
  const fixture = sampleDocument()
  fixture.patterns = [fixture.patterns[0]]
  const source = createSource(fixture, {
    savePattern(payload) {
      if (payload.action === 'remove') {
        fixture.patterns = []
        return { ok: true, action: 'remove', patternId: payload.patternId }
      }
      return { ok: true, action: 'update', patternId: payload.patternId }
    },
  })
  let confirmCalls = 0
  const confirm = () => {
    confirmCalls += 1
    return true
  }
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source, confirm })
  const record = host.last()
  await flush()

  const name = byClass(record.root, 'load-pattern-name')
  name.value = '删除前改一下'
  name.dispatch('input')
  byClass(record.footer, 'load-pattern-delete').dispatch('click')
  await flush()

  assert.equal(confirmCalls, 1, '删除后已经没有任何草稿需要保存，不应再弹放弃修改')
  assert.notEqual(name.value, '删除前改一下', '删除成功后必须真的进入新建表单')
  assert.equal(byClass(record.footer, 'load-pattern-delete').hidden, true)
})

test('样式对话框：保存期间禁用新建/切换并阻止关闭', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  let releaseSave
  source.savePattern = () =>
    new Promise((resolve) => {
      releaseSave = resolve
    })
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source })
  const record = host.last()
  await flush()

  const name = byClass(record.root, 'load-pattern-name')
  name.value = '保存进行中'
  name.dispatch('input')
  byClass(record.footer, 'load-pattern-save').dispatch('click')

  assert.equal(typeof releaseSave, 'function', '保存请求应处于等待状态')
  assert.equal(byClass(record.root, 'load-pattern-new').disabled, true)
  assert.equal(byClass(record.root, 'load-pattern-name').disabled, true, '保存期间不能改表单')
  assert.ok(
    findByClass(record.root, 'load-pattern-list-item').every((item) => item.disabled === true),
    '保存期间不能切换样式',
  )
  record.handle.close()
  assert.equal(record.isClosed(), false, '保存请求未返回时不能关窗吞掉错误')

  releaseSave({ ok: true, action: 'update', patternId: 40 })
  await flush()
  assert.equal(record.isClosed(), true, '保存成功后“确定”仍然关窗')
})

test('工况对话框：勾选两个样式并按系数提交；空名称/空引用禁用保存', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  const name = byClass(record.root, 'load-ref-name')
  name.value = ''
  name.dispatch('input')
  assert.equal(byClass(record.footer, 'load-ref-save').disabled, true, '空名称不能保存')

  name.value = '恒+风'
  name.dispatch('input')
  const checks = findByClass(record.root, 'load-ref-check')
  assert.equal(checks.length, 2)
  const factors = findByClass(record.root, 'load-ref-factor')
  for (const check of checks) {
    check.checked = true
    check.dispatch('change')
  }
  factors[1].value = '0.6'
  factors[1].dispatch('input')
  assert.equal(byClass(record.footer, 'load-ref-save').disabled, false)

  byClass(record.footer, 'load-ref-save').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCase[0], {
    action: 'create',
    loadCase: {
      name: '恒+风',
      patterns: [
        { patternId: 40, factor: 1 },
        { patternId: 41, factor: 0.6 },
      ],
    },
  })
})

test('组合对话框：按工况分项系数提交，种类来自下拉', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()

  const name = byClass(record.root, 'load-ref-name')
  name.value = '基本组合'
  name.dispatch('input')
  const kind = byClass(record.root, 'load-ref-kind')
  kind.value = 'fundamental'
  const checks = findByClass(record.root, 'load-ref-check')
  // 样例文档有 3 个工况（50 / 51 / 52）；这里只勾前两个，锁"勾选的才进组合"。
  for (const check of checks.slice(0, 2)) {
    check.checked = true
    check.dispatch('change')
  }
  const factors = findByClass(record.root, 'load-ref-factor')
  factors[0].value = '1.2'
  factors[0].dispatch('input')
  factors[1].value = '1.4'
  factors[1].dispatch('input')

  byClass(record.footer, 'load-ref-save').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCombination[0], {
    action: 'create',
    combination: {
      name: '基本组合',
      kind: 'fundamental',
      factors: [
        { caseId: 50, factor: 1.2 },
        { caseId: 51, factor: 1.4 },
      ],
    },
  })
})

/* ─────────── 温度 / 应变入口：类型锁定 + 字段 + 提交 ─────────── */

test('温度荷载入口：标题/id/只读类型、温度字段可见、数值与位置行隐藏', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    initialType: 'temperature',
    lockType: true,
    target: { kind: 'member', id: 3 },
  })
  const record = host.last()

  assert.equal(record.options.title, '温度荷载')
  assert.equal(record.options.id, LOAD_DIALOG_IDS.applyTemperature)
  assert.equal(applyDialogIdFor('temperature'), LOAD_DIALOG_IDS.applyTemperature)
  assert.equal(byClass(record.root, 'load-type-locked').textContent, '温度荷载')
  assert.equal(findByClass(record.root, 'load-type-input').length, 0, '锁定后不能切换类型')
  // 温度三行可见；数值行 / 位置 / 方向 / 应变行隐藏。
  assert.notEqual(byClass(record.root, 'load-dt-uniform-row').hidden, true)
  assert.notEqual(byClass(record.root, 'load-dt-gradient-row').hidden, true)
  assert.notEqual(byClass(record.root, 'load-alpha-row').hidden, true)
  assert.equal(byClass(record.root, 'load-value-row').hidden, true)
  assert.equal(byClass(record.root, 'load-nodal-row').hidden, true)
  assert.equal(byClass(record.root, 'load-eps0-row').hidden, true)
  assert.match(
    byClass(record.root, 'load-temperature-note').textContent,
    /局部 \+z/,
  )
})

test('温度荷载入口：填温差 / 梯度 / alpha → POST 形状与文档层一致', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'temperature',
    lockType: true,
    selectionSet: { members: [3], nodes: [] },
  })
  const record = host.last()

  byClass(record.root, 'load-dt-uniform').value = '20'
  byClass(record.root, 'load-dt-uniform').dispatch('input')
  byClass(record.root, 'load-dt-gradient').value = '-10'
  byClass(record.root, 'load-dt-gradient').dispatch('input')
  byClass(record.root, 'load-alpha').value = '1.2e-5'
  byClass(record.root, 'load-alpha').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'temperature',
    dtUniform: 20,
    dtGradient: -10,
    alpha: 1.2e-5,
  })
})

test('多选目标渲染：全为体块时温度梯度归零并禁用（成员索引不改变选择语义）', () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSolid())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'temperature',
    lockType: true,
    // 重复 id / 缺失 id / 非法 id 混在一起：索引跳过无效项，与旧 find 语义一致。
    selectionSet: { members: [3, 3, 999, 0], nodes: [] },
  })
  const record = host.last()

  assert.equal(
    byClass(record.root, 'load-dt-gradient-row').hidden,
    true,
    '目标全是体块时梯度行收起',
  )
  assert.equal(byClass(record.root, 'load-dt-gradient').value, '0', '残留梯度被归零')
  assert.equal(byClass(record.root, 'load-dt-gradient').disabled, true)
  assert.match(byClass(record.root, 'load-temperature-note').textContent, /均匀升温/)
})

test('应变荷载入口：字段可见、科学计数法提交、锁定态类型只读', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'strain',
    lockType: true,
    selectionSet: { members: [3], nodes: [] },
  })
  const record = host.last()

  assert.equal(record.options.title, '应变荷载')
  assert.equal(record.options.id, LOAD_DIALOG_IDS.applyStrain)
  assert.equal(applyDialogIdFor('strain'), LOAD_DIALOG_IDS.applyStrain)
  assert.equal(byClass(record.root, 'load-type-locked').textContent, '应变荷载')
  assert.notEqual(byClass(record.root, 'load-eps0-row').hidden, true)
  assert.match(byClass(record.root, 'load-strain-note').textContent, /预张/)
  assert.equal(byClass(record.root, 'load-value-row').hidden, true)

  const eps0 = byClass(record.root, 'load-eps0')
  eps0.value = '-5e-4'
  eps0.dispatch('input')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'strain',
    eps0: -5e-4,
  })
  assert.equal(record.isClosed(), true, '「确定」保存成功后关窗')
})

/* ─────────── 面构件温度 / 应变：一个接通、一个明确置灰 ─────────── */

test('温度荷载入口：选中面构件 → 目标为面，按壳温提交均匀升温 + 梯度', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'temperature',
    lockType: true,
    selectionSet: { members: [9], nodes: [] },
  })
  const record = host.last()

  assert.equal(record.options.title, '温度荷载')
  assert.equal(record.options.id, LOAD_DIALOG_IDS.applyTemperature)
  // 面构件的说明与杆件不同：梯度沿板厚 / 壳法向。
  assert.match(byClass(record.root, 'load-temperature-note').textContent, /板厚|壳法向/)
  assert.equal(byClass(record.root, 'load-dt-gradient-row').hidden, false, '壳允许梯度')
  assert.equal(byClass(record.root, 'load-value-row').hidden, true)

  byClass(record.root, 'load-dt-uniform').value = '20'
  byClass(record.root, 'load-dt-uniform').dispatch('input')
  byClass(record.root, 'load-dt-gradient').value = '-10'
  byClass(record.root, 'load-dt-gradient').dispatch('input')
  byClass(record.root, 'load-alpha').value = '1.2e-5'
  byClass(record.root, 'load-alpha').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'temperature',
    dtUniform: 20,
    dtGradient: -10,
    alpha: 1.2e-5,
  })
  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [],
    surfaceIds: [9],
    jointIds: [],
  })
})

test('应变荷载入口：选中壳 / 膜面 → 三分量 eps 可见、按面形态提交', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'strain',
    lockType: true,
    selectionSet: { members: [9], nodes: [] },
  })
  const record = host.last()

  // 面形态：三个分量行可见、标量 ε0 行隐藏；说明点名壳单元局部轴。
  assert.equal(byClass(record.root, 'load-eps0-row').hidden, true)
  for (const key of ['epsX', 'epsY', 'epsGamma']) {
    assert.equal(
      byClass(record.root, `load-${key}-row`).hidden,
      false,
      `${key} 行应可见`,
    )
  }
  assert.match(byClass(record.root, 'load-strain-note').textContent, /壳.*局部轴|局部轴/)
  // 三个分量都必填：空表时不可提交，填完才启用。
  assert.equal(byClass(record.footer, 'load-apply').disabled, true)

  byClass(record.root, 'load-epsX').value = '1e-3'
  byClass(record.root, 'load-epsX').dispatch('input')
  byClass(record.root, 'load-epsY').value = '-2e-4'
  byClass(record.root, 'load-epsY').dispatch('input')
  byClass(record.root, 'load-epsGamma').value = '5e-5'
  byClass(record.root, 'load-epsGamma').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'strain',
    eps: [1e-3, -2e-4, 5e-5],
  })
  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [],
    surfaceIds: [9],
    jointIds: [],
  })
})



test('强制节点位移入口：标题/id/锁定类型、六分量可见、数值与温度/应变行隐藏', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, {
    source: api.structWorkbench,
    initialType: 'displacement',
    lockType: true,
    target: { kind: 'node', id: 2 },
  })
  const record = host.last()

  assert.equal(record.options.title, '强制节点位移')
  assert.equal(record.options.id, LOAD_DIALOG_IDS.applyDisplacement)
  assert.equal(applyDialogIdFor('displacement'), LOAD_DIALOG_IDS.applyDisplacement)
  assert.equal(byClass(record.root, 'load-type-locked').textContent, '强制节点位移')
  assert.equal(findByClass(record.root, 'load-type-input').length, 0, '锁定时不出现类型单选')
  for (const key of ['ux', 'uy', 'uz', 'rx', 'ry', 'rz']) {
    assert.equal(
      byClass(record.root, `load-displacement-${key}-row`).hidden,
      false,
      `${key} 行应可见`,
    )
  }
  assert.equal(byClass(record.root, 'load-value-row').hidden, true)
  assert.equal(byClass(record.root, 'load-dt-uniform-row').hidden, true)
  assert.equal(byClass(record.root, 'load-eps0-row').hidden, true)
  // 强制位移也没有位置 / 端部行：目标就是结点。
  assert.equal(findByClass(record.root, 'load-end').length, 0)
  assert.match(byClass(record.root, 'load-displacement-note').textContent, /按工况/)
})

test('强制节点位移入口：填 ux/rz → POST 只含非零分量，单位不换算', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'displacement',
    lockType: true,
    selectionSet: { members: [], nodes: [2] },
  })
  const record = host.last()

  byClass(record.root, 'load-displacement-ux').value = '0.01'
  byClass(record.root, 'load-displacement-ux').dispatch('input')
  byClass(record.root, 'load-displacement-rz').value = '-0.002'
  byClass(record.root, 'load-displacement-rz').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'displacement',
    components: { ux: 0.01, rz: -0.002 },
  })
  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [],
    surfaceIds: [],
    jointIds: [2],
  })
})

test('强制节点位移：全空 / 非法数值 → 行内错误、提交禁用；只 frame 端点', () => {
  // 只有面的文档：四个角点都不是框架端点（示例文档的框架会与面角点共点，
  // 不能用来验证"面角点被拒"）。
  const baseV6 = sampleDocumentV6()
  const document = v7Fixture({
    ...baseV6,
    members: [
      {
        id: 9,
        kind: 'surface',
        sectionId: 10,
        materialId: 20,
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 0, 4],
          [0, 0, 4],
        ],
      },
    ],
  })
  const base = blankLoadDraft({ patternId: 40, type: 'displacement' })
  const empty = loadDraftErrors(base, document)
  assert.ok(
    empty.some((error) => error.field === 'load.ux' && /全为空或全零/.test(error.message)),
    `全空应报"至少一个非零"，实际：${JSON.stringify(empty)}`,
  )

  const invalid = loadDraftErrors({ ...base, ux: 'abc' }, document)
  assert.ok(invalid.some((error) => error.field === 'load.ux' && /有限数值/.test(error.message)))

  // 面构件的角点不是框架端点：编辑既有强制位移时明确拒绝。
  const surfaceCorner = document.joints[0]
  assert.ok(surfaceCorner)
  const notFrame = loadDraftErrors(
    { ...base, loadIndex: 0, jointId: surfaceCorner.id, ux: '0.01' },
    document,
  )
  assert.ok(
    notFrame.some(
      (error) => error.field === 'load.joint' && /构件端点/.test(error.message),
    ),
    `面角点必须拒绝，实际：${JSON.stringify(notFrame)}`,
  )

  const payload = buildLoadPayload({ ...base, ux: '0.01', uz: '', rx: '0', ry: '', rz: '0.002' })
  assert.deepEqual(payload, {
    kind: 'displacement',
    components: { ux: 0.01, rz: 0.002 },
  })
})

test('强制节点位移：编辑既有荷载时回填六个分量，不丢 rx/ry/rz', () => {
  const draft = draftFromLoad(null, 40, 0, {
    kind: 'displacement',
    joint: 6,
    components: { ux: 0.01, rz: -0.002 },
  })
  assert.equal(draft.type, 'displacement')
  assert.equal(draft.jointId, 6)
  assert.equal(draft.ux, '0.01')
  assert.equal(draft.rz, '-0.002')
  assert.equal(draft.uy, '')
  // 回填后原样提交（空分量仍省略），形状与文档层一致。
  assert.deepEqual(buildLoadPayload(draft), {
    kind: 'displacement',
    joint: 6,
    components: { ux: 0.01, rz: -0.002 },
  })
})

test('草稿：alpha 留空且材料无 alphaT → 编辑期拦截（避免保存后文档无法派生）', () => {
  const document = sampleDocument()
  const withoutAlpha = {
    ...document,
    materials: document.materials.map((material) => ({
      ...material,
      elastic: { ...material.elastic, alpha: undefined },
    })),
  }
  const draft = blankLoadDraft({
    type: 'temperature',
    patternId: 40,
    memberId: 3,
    dtUniform: '-20',
    dtGradient: '',
    alpha: '',
  })
  const errors = loadDraftErrors(draft, withoutAlpha)
  assert.equal(errors.length, 1)
  assert.equal(errors[0]?.field, 'load.alpha')
  assert.match(errors[0]?.message ?? '', /没有可用的线膨胀系数/)
  // 显式给出 alpha 时不需要材料 alphaT：缺省链有第二条腿。
  assert.deepEqual(loadDraftErrors({ ...draft, alpha: '1.0e-5' }, withoutAlpha), [])
})


/* ───────────────────── 重力（-Z）方向 ───────────────────── */

test('directionOf：gravity 不依赖轴，其余方向仍按坐标系 + 轴拼出', () => {
  assert.equal(directionOf('gravity', 'z'), 'gravity')
  assert.equal(directionOf('gravity', undefined), 'gravity')
  assert.equal(directionOf('local', 'w'), 'local-w')
  assert.equal(directionOf('local', 'v'), 'local-v')
  assert.equal(directionOf('global', 'y'), 'global-Y')
  assert.equal(directionOf('local', undefined), undefined)
})

test('defaultCoordinateFor：面 / 框架荷载默认重力方向，结点与无方向类型保持全局', () => {
  assert.equal(defaultCoordinateFor('line'), 'gravity')
  assert.equal(defaultCoordinateFor('surface'), 'gravity')
  assert.equal(defaultCoordinateFor('nodal'), 'global')
  assert.equal(defaultCoordinateFor('temperature'), 'global')
  assert.equal(defaultCoordinateFor('strain'), 'global')
  assert.equal(defaultCoordinateFor('displacement'), 'global')
  assert.equal(defaultCoordinateFor('face-pressure'), 'global')
})

test('面荷载：坐标系可选重力，提交 direction=gravity + 正 q（正值向下）', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'surface',
    lockType: true,
    selectionSet: { members: [9], nodes: [] },
  })
  const record = host.last()
  byClass(record.root, 'load-value').value = '2'
  byClass(record.root, 'load-value').dispatch('input')
  const coordinate = byClass(record.root, 'load-coordinate')
  coordinate.value = 'gravity'
  coordinate.dispatch('change')

  // 重力方向不需要轴：轴下拉收起，符号提示改成"正值向下"。
  assert.equal(byClass(record.root, 'load-direction').hidden, true)
  assert.match(byClass(record.root, 'load-sign-hint').textContent, /正值表示向下/)
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'surface',
    direction: 'gravity',
    q: 2_000,
    transfer: { target: 'shell' },
  })
})

test('框架荷载：重力方向可用，q2 一并提交（不再受"只能局部"拦截）', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'line',
    lockType: true,
    selectionSet: { members: [3], nodes: [] },
  })
  const record = host.last()
  byClass(record.root, 'load-value').value = '10'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.root, 'load-value2').value = '20'
  byClass(record.root, 'load-value2').dispatch('input')
  const coordinate = byClass(record.root, 'load-coordinate')
  coordinate.value = 'gravity'
  coordinate.dispatch('change')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'line',
    direction: 'gravity',
    q: 10_000,
    q2: 20_000,
  })
})

test('节点荷载：坐标系切到重力后隐藏分量下拉，提交 direction=gravity', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'nodal',
    lockType: true,
    selectionSet: { members: [], nodes: [2] },
  })
  const record = host.last()
  byClass(record.root, 'load-value').value = '50'
  byClass(record.root, 'load-value').dispatch('input')
  const coordinate = byClass(record.root, 'load-coordinate')
  coordinate.value = 'gravity'
  coordinate.dispatch('change')
  assert.equal(byClass(record.root, 'load-component').hidden, true, '重力方向没有分量可选')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'nodal',
    direction: 'gravity',
    q: 50_000,
  })
})

test('编辑既有荷载：轴方向可切到重力，提交按新方向而不是残留旧方向', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initial: { patternId: 40, loadIndex: 0, load: LINE_LOAD },
  })
  const record = host.last()
  const coordinate = byClass(record.root, 'load-coordinate')
  assert.equal(coordinate.value, 'local')
  coordinate.value = 'gravity'
  coordinate.dispatch('change')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveLoad[0].load, {
    kind: 'line',
    member: 3,
    direction: 'gravity',
    q: -30_000,
  })
  assert.equal(source.calls.saveLoad[0].action, 'update')
})

test('编辑既有重力荷载：draftFromLoad 回填方向与 q，不需要猜正负号', () => {
  const draft = draftFromLoad(null, 40, 0, {
    kind: 'nodal',
    joint: 5,
    direction: 'gravity',
    q: 60_000,
  })
  assert.equal(draft.type, 'nodal')
  assert.equal(draft.coordinate, 'gravity')
  assert.equal(draft.value, '60')
  assert.deepEqual(buildLoadPayload(draft), {
    kind: 'nodal',
    joint: 5,
    direction: 'gravity',
    q: 60_000,
  })
})

/* ───────────── P339：框架线荷载支持整体 X/Y/Z ───────────── */

test('线荷载草稿：整体 X/Y/Z 通过校验并生成 global-* 方向；局部 u 仍拒绝', () => {
  const document = sampleDocument()
  for (const [axis, direction] of [
    ['x', 'global-X'],
    ['y', 'global-Y'],
    ['z', 'global-Z'],
  ]) {
    const draft = blankLoadDraft({
      type: 'line',
      patternId: 40,
      memberId: 3,
      coordinate: 'global',
      axis,
      value: '-10',
    })
    assert.deepEqual(loadDraftErrors(draft, document), [], `整体 ${axis} 应通过校验`)
    assert.deepEqual(buildLoadPayload(draft), {
      kind: 'line',
      member: 3,
      direction,
      q: -10_000,
    })
  }

  // 局部 u 是轴向均布，femrs frame3d 没有 qu 入口：入口仍要拦住并给出路。
  const localU = blankLoadDraft({
    type: 'line',
    patternId: 40,
    memberId: 3,
    coordinate: 'local',
    axis: 'u',
    value: '-10',
  })
  const errors = loadDraftErrors(localU, document)
  assert.equal(errors.length, 1)
  assert.equal(errors[0]?.field, 'load.direction')
  assert.match(errors[0]?.message ?? '', /局部 u/)
})

/* ───────────── ADR-0077：面荷载导荷（transfer）───────────── */

test('面荷载导荷：旧文档无 transfer 时按面行为显示派生默认；不改导荷保存不写字段', () => {
  const shellDoc = documentWithSurface()
  const legacyShell = draftFromLoad(shellDoc, 40, 0, {
    kind: 'surface',
    member: 9,
    direction: 'gravity',
    q: -10_000,
  })
  assert.equal(legacyShell.transferTarget, 'shell')
  assert.equal(legacyShell.transferDistribution, '')
  assert.equal(legacyShell.transferOrigin, 'legacy')
  assert.deepEqual(buildLoadPayload(legacyShell), {
    kind: 'surface',
    member: 9,
    direction: 'gravity',
    q: -10_000,
  })

  const noneDoc = documentWithLoadOnlySurface()
  const legacyNone = draftFromLoad(noneDoc, 40, 0, {
    kind: 'surface',
    member: 9,
    direction: 'gravity',
    q: -10_000,
  })
  assert.equal(legacyNone.transferTarget, 'frames')
  assert.equal(legacyNone.transferDistribution, 'auto')
  assert.equal(legacyNone.transferOrigin, 'legacy')
  assert.deepEqual(buildLoadPayload(legacyNone), {
    kind: 'surface',
    member: 9,
    direction: 'gravity',
    q: -10_000,
  })
})

test('面荷载导荷：新写入写显式 transfer；到框架必须显式单向/双向，auto 不再是新写入选项', () => {
  const doc = documentWithSurface()
  const shell = blankLoadDraft({
    patternId: 40,
    type: 'surface',
    memberId: 9,
    coordinate: 'gravity',
    value: '-10',
    transferTarget: 'shell',
  })
  assert.deepEqual(loadDraftErrors(shell, doc), [])
  assert.deepEqual(buildLoadPayload(shell), {
    kind: 'surface',
    member: 9,
    direction: 'gravity',
    q: -10_000,
    transfer: { target: 'shell' },
  })

  const framesNoDistribution = blankLoadDraft({
    patternId: 40,
    type: 'surface',
    memberId: 9,
    coordinate: 'gravity',
    value: '-10',
    transferTarget: 'frames',
    transferOrigin: 'new',
  })
  assert.ok(
    loadDraftErrors(framesNoDistribution, doc).some(
      (error) => error.field === 'load.transfer.distribution',
    ),
    '到框架必须显式选单向 / 双向',
  )
  const frames = { ...framesNoDistribution, transferDistribution: 'one-way' }
  assert.deepEqual(loadDraftErrors(frames, doc), [])
  assert.deepEqual(buildLoadPayload(frames), {
    kind: 'surface',
    member: 9,
    direction: 'gravity',
    q: -10_000,
    transfer: { target: 'frames', distribution: 'one-way' },
  })
  const auto = { ...framesNoDistribution, transferDistribution: 'auto' }
  assert.ok(
    loadDraftErrors(auto, doc).some((error) => /auto/.test(error.message)),
    '新写入不能再用 auto',
  )

  const noneDoc = documentWithLoadOnlySurface()
  const shellOnNone = blankLoadDraft({
    patternId: 40,
    type: 'surface',
    memberId: 9,
    coordinate: 'gravity',
    value: '-10',
    transferTarget: 'shell',
  })
  const shellErrors = loadDraftErrors(shellOnNone, noneDoc)
  assert.ok(
    shellErrors.some(
      (error) => error.field === 'load.transfer.target' && /只导荷/.test(error.message),
    ),
    '只导荷虚面不能选到壳',
  )
  assert.deepEqual(
    loadDraftErrors(
      { ...shellOnNone, transferTarget: 'frames', transferDistribution: 'one-way' },
      noneDoc,
    ),
    [],
  )
})

test('面荷载编辑器：默认到壳；选到框架必须明确选分布，提交写 transfer', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'surface',
    lockType: true,
    selectionSet: { members: [9], nodes: [] },
  })
  const record = host.last()
  byClass(record.root, 'load-value').value = '2'
  byClass(record.root, 'load-value').dispatch('input')
  const target = byClass(record.root, 'load-transfer-target')
  const distribution = byClass(record.root, 'load-transfer-distribution')
  assert.equal(byClass(record.root, 'load-transfer-target-row').hidden, false)
  assert.equal(target.value, 'shell')
  assert.equal(byClass(record.root, 'load-transfer-distribution-row').hidden, true)

  target.value = 'frames'
  target.dispatch('change')
  assert.equal(byClass(record.root, 'load-transfer-distribution-row').hidden, false)
  assert.equal(byClass(record.footer, 'load-apply').disabled, true, '尚未选单向/双向')
  assert.match(record.root.textContent, /单向或双向/)

  distribution.value = 'one-way'
  distribution.dispatch('change')
  assert.equal(byClass(record.footer, 'load-apply').disabled, false)
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'surface',
    direction: 'gravity',
    q: 2_000,
    transfer: { target: 'frames', distribution: 'one-way' },
  })
})

test('面荷载编辑器：只导荷面禁用到壳、默认落到框架', () => {
  const doc = createStubDocument()
  const source = createSource(documentWithLoadOnlySurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'surface',
    lockType: true,
    selectionSet: { members: [9], nodes: [] },
  })
  const record = host.last()
  const target = byClass(record.root, 'load-transfer-target')
  assert.equal(target.value, 'frames')
  const shellOption = target.children.find((option) => option.value === 'shell')
  assert.equal(shellOption?.disabled, true, '只导荷面不能选到壳')
  assert.equal(byClass(record.root, 'load-transfer-distribution-row').hidden, false)
  assert.match(record.root.textContent, /只导荷/)
  assert.equal(byClass(record.footer, 'load-apply').disabled, true)
})

test('面荷载编辑器：编辑旧文档无 transfer 的荷载显示派生默认；不改导荷保存不写字段', async () => {
  const doc = createStubDocument()
  const legacyLoad = {
    kind: 'surface',
    member: 9,
    direction: 'gravity',
    q: -10_000,
  }
  const source = createSource(documentWithSurfaceLoad(legacyLoad))
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initial: { patternId: 40, loadIndex: 0, load: legacyLoad },
  })
  const record = host.last()
  assert.equal(byClass(record.root, 'load-transfer-target').value, 'shell')
  assert.equal(byClass(record.root, 'load-transfer-distribution-row').hidden, true)
  assert.match(byClass(record.root, 'load-transfer-note').textContent, /旧文档/)

  byClass(record.root, 'load-value').value = '-20'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveLoad[0], {
    action: 'update',
    patternId: 40,
    loadIndex: 0,
    load: {
      kind: 'surface',
      member: 9,
      direction: 'gravity',
      q: -20_000,
    },
  })
})

test('面荷载入口：固定到壳，不显示导荷目标选择；只导荷面提示改用面导荷载', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'surface',
    lockType: true,
    targetScope: 'surface',
    surfaceTransferMode: 'shell',
    selectionSet: { members: [9], nodes: [] },
  })
  let record = host.last()
  assert.equal(record.options.title, '面荷载')
  assert.equal(byClass(record.root, 'load-transfer-target-row').hidden, true)
  assert.equal(byClass(record.root, 'load-transfer-distribution-row').hidden, true)
  assert.equal(byClass(record.root, 'load-ignored-block').hidden, true)

  byClass(record.root, 'load-value').value = '2'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'surface',
    direction: 'gravity',
    q: 2_000,
    transfer: { target: 'shell' },
  })
  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [],
    surfaceIds: [9],
    jointIds: [],
  })

  // 只导荷面没有壳单元：面荷载入口不应给出假目标，提示改走面导荷载。
  const onlySource = createSource(documentWithLoadOnlySurface())
  const only = makeApi(doc, onlySource)
  openLoadEditorDialog(only.api, {
    source: onlySource,
    initialType: 'surface',
    lockType: true,
    targetScope: 'surface',
    surfaceTransferMode: 'shell',
    selectionSet: { members: [9], nodes: [] },
  })
  record = only.host.last()
  assert.match(byClass(record.root, 'load-selection-summary').textContent, /面导荷载|只导荷面/)
  assert.equal(byClass(record.footer, 'load-apply').disabled, true)
})

test('面导荷载入口：只在到框架 / 到节点中选；到节点隐藏分布方式', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'surface',
    lockType: true,
    targetScope: 'surface',
    surfaceTransferMode: 'frames-or-joints',
    dialogId: 'struct-workbench.loads.apply.surface-transfer',
    dialogTitle: '面导荷载',
    selectionSet: { members: [9], nodes: [] },
  })
  const record = host.last()
  assert.equal(record.options.title, '面导荷载')
  assert.equal(record.options.id, 'struct-workbench.loads.apply.surface-transfer')
  assert.equal(byClass(record.root, 'load-ignored-block').hidden, true)

  const target = byClass(record.root, 'load-transfer-target')
  assert.equal(byClass(record.root, 'load-transfer-target-row').hidden, false)
  assert.deepEqual(
    target.children.map((option) => option.value),
    ['frames', 'joints'],
    '新建面导荷载不再提供到壳选项',
  )
  assert.equal(target.value, 'frames')
  assert.equal(byClass(record.root, 'load-transfer-distribution-row').hidden, false)

  byClass(record.root, 'load-value').value = '2'
  byClass(record.root, 'load-value').dispatch('input')
  target.value = 'joints'
  target.dispatch('change')
  assert.equal(byClass(record.root, 'load-transfer-distribution-row').hidden, true)
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'surface',
    direction: 'gravity',
    q: 2_000,
    transfer: { target: 'joints' },
  })
})

test('独立框架 / 面温度与应变对话框：标题与 id 区分入口', () => {
  const scenarios = [
    {
      type: 'temperature',
      targetScope: 'frame',
      title: '框架温度荷载',
      id: LOAD_DIALOG_IDS.applyTemperature,
    },
    {
      type: 'strain',
      targetScope: 'frame',
      title: '框架应变荷载',
      id: LOAD_DIALOG_IDS.applyStrain,
    },
    {
      type: 'temperature',
      targetScope: 'surface',
      title: '面温度荷载',
      id: 'struct-workbench.loads.apply.surface-temperature',
    },
    {
      type: 'strain',
      targetScope: 'surface',
      title: '面应变荷载',
      id: 'struct-workbench.loads.apply.surface-strain',
    },
  ]
  for (const scenario of scenarios) {
    const doc = createStubDocument()
    const source = createSource(documentWithSurface())
    const { api, host } = makeApi(doc, source)
    openLoadEditorDialog(api, {
      source,
      initialType: scenario.type,
      lockType: true,
      targetScope: scenario.targetScope,
      dialogId: scenario.id,
      dialogTitle: scenario.title,
      selectionSet: { members: [], nodes: [] },
    })
    const record = host.last()
    assert.equal(record.options.title, scenario.title)
    assert.equal(record.options.id, scenario.id)
    assert.equal(findByClass(record.root, 'load-type-input').length, 0)
  }
})

test('面温度入口：框架与面混选时只把面交给对话框，不提示跳过框架', async () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSurface())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'temperature',
    lockType: true,
    targetScope: 'surface',
    dialogId: 'struct-workbench.loads.apply.surface-temperature',
    dialogTitle: '面温度荷载',
    selectionSet: { members: [1, 9], nodes: [] },
  })
  const record = host.last()
  const summary = byClass(record.root, 'load-selection-summary').textContent
  assert.match(summary, /本次将施加 1 个温度荷载/)
  assert.doesNotMatch(summary, /跳过|不兼容/)

  byClass(record.root, 'load-dt-uniform').value = '20'
  byClass(record.root, 'load-dt-uniform').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.applyLoad[0].load, {
    kind: 'temperature',
    dtUniform: 20,
  })
  assert.deepEqual(source.calls.applyLoad[0].targets, {
    memberIds: [],
    surfaceIds: [9],
    jointIds: [],
  })
})

test('体块温度入口：标题区分、梯度隐藏并说明只支持均匀升温', () => {
  const doc = createStubDocument()
  const source = createSource(documentWithSolid())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initialType: 'temperature',
    lockType: true,
    targetScope: 'solid',
    dialogId: 'struct-workbench.loads.apply.solid-temperature',
    dialogTitle: '体块温度',
    selectionSet: { members: [3], nodes: [] },
  })
  const record = host.last()
  assert.equal(record.options.title, '体块温度')
  assert.equal(record.options.id, 'struct-workbench.loads.apply.solid-temperature')
  assert.equal(byClass(record.root, 'load-dt-gradient-row').hidden, true)
  assert.match(byClass(record.root, 'load-temperature-note').textContent, /均匀升温/)
})
