/**
 * P158：右栏结果面板的选中对象视图模型（纯函数）。
 *
 * 这些用例钉住的是**决策点**：选择闸门先于结果三态、过期不给数字、局部 12 元组
 * 只在 type/basis 都对时解释、面构件不硬凑梁端、结点按 `nodeOrder` 结果顺序
 * 取（旧宿主没有时才退回 `(id-1)*dofs`）。
 * 不只断言"渲染成功"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import { renderResults } from '../results.js'
import {
  SELECTED_RESULT_STATES,
  buildSelectedResult,
} from '../selected-result.js'
import { collectElements, createStubDocument, findByClass, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'

const MEMBER_ID = 1

/** 两根框架 + 一块面；面没有派生单元（load-only）时由用例按需给映射。 */
function sampleDocument() {
  return {
    members: [
      { id: 1, kind: 'frame', name: 'B1' },
      { id: 2, kind: 'frame', name: 'C1' },
      { id: 3, kind: 'surface', name: 'S1', corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] },
    ],
    groups: [],
  }
}

/**
 * 一段可以手算的局部 12 元组：
 * i = [N=-100, Vy=+20, Vz=+30, T=-40, My=-50, Mz=-60] kN / kN·m
 * j = [N=+110, Vy=-21, Vz=-31, T=+41, My=+51, Mz=+61]
 *
 * 按截面内力约定（i 端取反、j 端保持）应得到：
 * i: N=+100, Vy=+20, Vz=+30, T=+40, My=+50, Mz=+60
 * j: N=+110, Vy=+21, Vz=+31, T=+41, My=+51, Mz=+61
 */
function tupleA() {
  return [-100e3, 20e3, 30e3, -40e3, -50e3, -60e3, 110e3, -21e3, -31e3, 41e3, 51e3, 61e3]
}

/** 第二段（多单元构件用），数值整体加 1000 以便区分。 */
function tupleB() {
  return [-101e3, 21e3, 31e3, -41e3, -51e3, -61e3, 111e3, -22e3, -32e3, 42e3, 52e3, 62e3]
}

function endForceTable(segments) {
  const values = []
  const offsets = [0]
  const elementIds = []
  const bases = []
  const types = []
  for (const segment of segments) {
    values.push(...segment.values)
    offsets.push(values.length)
    elementIds.push(segment.elementId)
    bases.push(segment.basis ?? 'local')
    types.push(segment.type ?? 'frame3d')
  }
  return { values, offsets, elementIds, bases, types }
}

/** 两个结点的扁平数组（dofs=6）；结点 1 全零，结点 2 是给定值。 */
function flatWithNode2(values) {
  const array = new Array(12).fill(0)
  for (let offset = 0; offset < values.length; offset += 1) array[6 + offset] = values[offset]
  return array
}

function sampleRun(overrides = {}) {
  const deadForces = endForceTable([{ elementId: 101, values: tupleA() }])
  const liveForces = endForceTable([{ elementId: 101, values: tupleB() }])
  const dead = {
    kind: 'static',
    displacements: flatWithNode2([0.001, 0.002, 0.003, 0.02, 0.03, 0.04]),
    reactions: flatWithNode2([1000, 2000, 3000, 4000, 5000, 6000]),
    localEndForces: deadForces,
  }
  return {
    dofs: 6,
    result: {
      cases: {
        恒载: dead,
        活载: {
          ...dead,
          localEndForces: liveForces,
        },
      },
      provenance: {},
    },
    ...overrides,
  }
}

function sampleView(overrides = {}) {
  return {
    document: sampleDocument(),
    selectionSet: { members: [MEMBER_ID], nodes: [] },
    run: sampleRun(),
    stale: false,
    memberToElements: new Map([[1, [101]]]),
    // 夹具里有两条静力工况；默认显式选中恒载，只有"未选工况"用例才覆盖成 null。
    resultCase: '恒载',
    ...overrides,
  }
}

const textOf = (overrides = {}) => vnodeText(renderResults(sampleView(overrides)))

/* ───────────────────────── 选择闸门 ───────────────────────── */

test('P158 选择：没有选中 → 只提示选一个，不显示任何旧汇总', () => {
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [] } }),
  )
  assert.equal(result.state, 'no-selection')
  assert.equal(
    result.message,
    t('workbench.selected-results.no-selection'),
  )
  assert.equal(result.rows, undefined)
  const text = textOf({ selectionSet: { members: [], nodes: [] } })
  assert.match(text, /选中一个构件或节点/)
  assert.doesNotMatch(text, /平动最大值|转动最大值|规范验算|自振模态|时程/)
  assert.doesNotMatch(text, /mm|kN|rad/)
})

test('P158 选择：多选 2 个构件 → 多选提示（带数量），没有结果数字', () => {
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [1, 2], nodes: [] } }),
  )
  assert.equal(result.state, 'multi-selection')
  assert.equal(result.selectionKind, 'multiple')
  assert.equal(result.count, 2)
  assert.equal(
    result.message,
    t('workbench.selected-results.multi-selection', { count: '2' }),
  )
  const text = textOf({ selectionSet: { members: [1, 2], nodes: [] } })
  assert.match(text, /当前选中 2 个对象/)
  assert.doesNotMatch(text, /mm|kN|rad|平动最大值/)
})

test('P158 选择：一个构件 + 一个结点 → 歧义提示（不是静力结果）', () => {
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [1], nodes: [2] } }),
  )
  assert.equal(result.state, 'multi-selection')
  assert.equal(result.selectionKind, 'ambiguous')
  assert.equal(
    result.message,
    t('workbench.selected-results.ambiguous-selection'),
  )
  const text = textOf({ selectionSet: { members: [1], nodes: [2] } })
  assert.match(text, /请只保留一个构件或节点/)
  assert.doesNotMatch(text, /mm|kN|rad/)
})

test('P158 选择：结点单选 → node 模式；主选中 selection 只在旧宿主没有 selectionSet 时回退', () => {
  const node = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [2] } }),
  )
  assert.equal(node.state, 'ready')
  assert.equal(node.target.kind, 'node')
  assert.equal(node.target.id, 2)

  const legacy = buildSelectedResult(
    sampleView({ selectionSet: undefined, selection: { kind: 'member', id: 2 } }),
  )
  assert.equal(legacy.state, 'ready')
  assert.equal(legacy.target.kind, 'member')
  assert.equal(legacy.target.id, 2)
})

test('P158 状态：选择闸门先于结果三态（未求解时仍只提示选择）', () => {
  const result = buildSelectedResult(
    sampleView({
      selectionSet: { members: [], nodes: [] },
      run: undefined,
      stale: false,
    }),
  )
  assert.equal(result.state, 'no-selection')
  assert.doesNotMatch(result.message, /尚未求解/)
})

/* ───────────────────── 构件：局部 12 元组 ───────────────────── */

test('P158 构件：单段 frame3d → i/j 六分量，N 按 −local[0] = +local[6] 显示', () => {
  const result = buildSelectedResult(sampleView())
  assert.equal(result.state, 'ready')
  assert.equal(result.target.kind, 'member')
  assert.equal(result.target.id, 1)
  assert.match(result.target.label, /构件 #1/)
  assert.match(result.target.label, /B1/)
  assert.equal(result.caseName, '恒载')
  assert.equal(result.rows.length, 1)
  const element = result.rows[0]
  assert.equal(element.elementId, 101)
  assert.equal(element.type, 'frame3d')
  assert.equal(element.basis, 'local')
  assert.deepEqual(
    element.components.map((component) => component.key),
    ['N', 'V_v', 'V_w', 'T', 'M_v', 'M_w'],
  )
  assert.deepEqual(element.components[0], {
    key: 'N',
    label: t('workbench.component.axial'),
    i: '100 kN',
    j: '110 kN',
  })
  assert.equal(element.components[1].i, '20 kN')
  assert.equal(element.components[1].j, '21 kN')
  assert.equal(element.components[3].i, '40 kN·m')
  assert.equal(element.components[3].j, '41 kN·m')
  assert.equal(element.components[5].i, '60 kN·m')
  assert.equal(element.components[5].j, '61 kN·m')
  assert.ok(
    result.notes.some((note) => note.includes('N = −local[0] = +local[6]')),
    'N 的符号约定必须写在面板上，不能静默翻号',
  )

  const text = textOf()
  assert.match(text, /构件 #1/)
  assert.match(text, /B1/)
  assert.match(text, /工况「恒载」/)
  assert.match(text, /100 kN/)
  assert.match(text, /110 kN/)
  assert.match(text, /i 端/)
  assert.match(text, /j 端/)
  assert.doesNotMatch(text, /平动最大值|规范验算|自振模态/)
})

test('P158 构件：多段构件逐段列出 elementId（不是只取绝对值最大）', () => {
  const table = endForceTable([
    { elementId: 101, values: tupleA() },
    { elementId: 102, values: tupleB() },
  ])
  const view = sampleView({
    memberToElements: new Map([[1, [101, 102]]]),
    run: sampleRun({
      result: {
        cases: { 恒载: { ...sampleRun().result.cases.恒载, localEndForces: table } },
        provenance: {},
      },
    }),
  })
  const result = buildSelectedResult(view)
  assert.equal(result.rows.length, 2)
  assert.deepEqual(result.rows.map((row) => row.elementId), [101, 102])
  assert.equal(result.rows[1].components[0].i, '101 kN')
})

test('P158 构件：缺少 memberToElements 时，端力表里唯一同 id 单元可回退并说明', () => {
  const table = endForceTable([{ elementId: 1, values: tupleA() }])
  const view = sampleView({
    memberToElements: undefined,
    run: sampleRun({
      result: {
        cases: { 恒载: { ...sampleRun().result.cases.恒载, localEndForces: table } },
        provenance: {},
      },
    }),
  })
  const result = buildSelectedResult(view)
  assert.equal(result.state, 'ready')
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].elementId, 1)
  assert.ok(result.notes.some((note) => note.includes('回退口径')))
})

test('P158 构件：完全没有映射、也没有同 id 单元 → 明确原因，不显示 0', () => {
  const result = buildSelectedResult(sampleView({ memberToElements: undefined }))
  assert.equal(result.state, 'ready')
  assert.deepEqual(result.rows, [])
  assert.match(result.problems[0], /memberToElements/)
  assert.doesNotMatch(textOf({ memberToElements: undefined }), /0 kN|\b0\b.*kN/)
})

test('P158 构件：缺 localEndForces → 明确原因，不给零端力', () => {
  const dead = sampleRun().result.cases.恒载
  const run = sampleRun({
    result: { cases: { 恒载: { ...dead, localEndForces: undefined } }, provenance: {} },
  })
  const result = buildSelectedResult(sampleView({ run }))
  assert.equal(result.state, 'ready')
  assert.deepEqual(result.rows, [])
  assert.match(result.problems[0], /localEndForces/)
  assert.doesNotMatch(textOf({ run }), /0 kN|0 kN·m/)
})

test('P158 构件：basis 不是 local（如 shell4 全局分量）→ 不按梁端解释', () => {
  const table = endForceTable([
    { elementId: 101, values: new Array(12).fill(5000), basis: 'global', type: 'shell4' },
  ])
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...sampleRun().result.cases.恒载, localEndForces: table } },
      provenance: {},
    },
  })
  const result = buildSelectedResult(sampleView({ run }))
  assert.deepEqual(result.rows, [])
  assert.match(result.problems[0], /不是局部 12 元组/)
  assert.doesNotMatch(textOf({ run }), /5 kN/)
})

test('P158 构件：局部 12 元组长度不是 12 → 明确长度原因', () => {
  const table = endForceTable([
    { elementId: 101, values: new Array(11).fill(1) },
  ])
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...sampleRun().result.cases.恒载, localEndForces: table } },
      provenance: {},
    },
  })
  const result = buildSelectedResult(sampleView({ run }))
  assert.deepEqual(result.rows, [])
  assert.match(result.problems[0], /端力长度 11 不是 12/)
})

test('P158 构件：端力表形状坏掉（offsets 错位）→ 只报原因，不给任何数', () => {
  const broken = { values: tupleA(), offsets: [0], elementIds: [101], bases: ['local'], types: ['frame3d'] }
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...sampleRun().result.cases.恒载, localEndForces: broken } },
      provenance: {},
    },
  })
  const result = buildSelectedResult(sampleView({ run }))
  assert.deepEqual(result.rows, [])
  assert.ok(result.problems.length > 0)
  assert.doesNotMatch(textOf({ run }), /100 kN/)
})

/* ───────────────────────── 面构件 ───────────────────────── */

test('P158 面构件：shell4 全局 24 分量只做摘要，不硬凑梁端六分量', () => {
  const values = new Array(24).fill(0)
  values[2] = 12345
  values[20] = -54321
  const table = endForceTable([
    { elementId: 201, values, basis: 'global', type: 'shell4' },
  ])
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...sampleRun().result.cases.恒载, localEndForces: table } },
      provenance: {},
    },
  })
  const view = sampleView({
    selectionSet: { members: [3], nodes: [] },
    memberToElements: new Map([[3, [201]]]),
    run,
  })
  const result = buildSelectedResult(view)
  assert.equal(result.state, 'ready')
  assert.equal(result.surface, true)
  assert.deepEqual(result.rows, [])
  assert.equal(result.surfaceRows.length, 1)
  assert.equal(result.surfaceRows[0].elementId, 201)
  assert.equal(result.surfaceRows[0].type, 'shell4')
  assert.equal(result.surfaceRows[0].componentCount, '24')
  // displayNumber 默认 3 位有效数字；最大绝对值只作量级参考。
  assert.equal(result.surfaceRows[0].maxAbs, '54300')
  assert.ok(result.notes.some((note) => note.includes('面构件没有局部 12 元组端力')))
  const text = vnodeText(renderResults(view))
  assert.match(text, /面构件没有局部 12 元组端力/)
  assert.match(text, /shell4/)
  assert.match(text, /24/)
  assert.doesNotMatch(text, /i 端|j 端|100 kN/)
})

test('P158 面构件：三角面 shell3 同样只给摘要', () => {
  const table = endForceTable([
    { elementId: 202, values: new Array(18).fill(0), basis: 'global', type: 'shell3' },
  ])
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...sampleRun().result.cases.恒载, localEndForces: table } },
      provenance: {},
    },
  })
  const view = sampleView({
    selectionSet: { members: [3], nodes: [] },
    memberToElements: new Map([[3, [202]]]),
    run,
  })
  const result = buildSelectedResult(view)
  assert.equal(result.surface, true)
  assert.equal(result.surfaceRows[0].componentCount, '18')
  assert.match(vnodeText(renderResults(view)), /面构件没有局部 12 元组端力/)
})

/* ───────────────────────── 结点 ───────────────────────── */

test('P158 结点：旧宿主没有 nodeOrder 时按 (nodeId−1)*dofs 取，标签与单位正确', () => {
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [2] } }),
  )
  assert.equal(result.state, 'ready')
  assert.equal(result.target.kind, 'node')
  assert.equal(result.target.id, 2)
  assert.deepEqual(
    result.displacements.rows.map((row) => row.label),
    ['uX', 'uY', 'uZ', 'rX', 'rY', 'rZ'],
  )
  assert.equal(result.displacements.rows[0].value, '0.001 m')
  assert.equal(result.displacements.rows[1].value, '0.002 m')
  assert.equal(result.displacements.rows[2].value, '0.003 m')
  assert.equal(result.displacements.rows[3].value, '0.02 rad')
  assert.equal(result.displacements.rows[5].value, '0.04 rad')
  assert.deepEqual(
    result.reactions.rows.map((row) => row.label),
    ['FX', 'FY', 'FZ', 'MX', 'MY', 'MZ'],
  )
  assert.equal(result.reactions.rows[0].value, '1 kN')
  assert.equal(result.reactions.rows[3].value, '4 kN·m')
  assert.equal(result.reactions.note, undefined)
  const text = textOf({ selectionSet: { members: [], nodes: [2] } })
  assert.match(text, /结点 #2/)
  assert.match(text, /工况「恒载」/)
  assert.match(text, /0\.001 m/)
  assert.match(text, /6 kN·m/)
})

test('P158 结点：稀疏 joint id 通过 nodeOrder 映射到结果下标，不拿 id 当索引', () => {
  const view = sampleView({
    selectionSet: { members: [], nodes: [10001994] },
    nodeOrder: [9000002, 10001994],
  })
  const result = buildSelectedResult(view)
  assert.equal(result.state, 'ready')
  assert.equal(result.target.kind, 'node')
  assert.equal(result.target.id, 10001994)
  assert.equal(result.displacements.problem, undefined, 'id 10001994 在组成员的第 2 位，不应越界')
  assert.equal(result.displacements.rows[0].value, '0.001 m')
  assert.equal(result.reactions.rows[0].value, '1 kN')
  const text = vnodeText(renderResults(view))
  assert.match(text, /结点 #10001994/)
  assert.match(text, /0\.001 m/)
})

test('P158 结点：给了 nodeOrder 但选中 id 不在其中 → 才报告越界（共结果结点数）', () => {
  const result = buildSelectedResult(
    sampleView({
      selectionSet: { members: [], nodes: [10001995] },
      nodeOrder: [9000002, 10001994],
    }),
  )
  assert.deepEqual(result.displacements.rows, [])
  assert.match(result.displacements.problem, /共 2 个结点/)
  assert.match(result.displacements.problem, /10001995/)
})

test('P158 结点：该结点反力全为 0 → 明说"没有反力"，不显示六行 0', () => {
  const dead = sampleRun().result.cases.恒载
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...dead, reactions: new Array(12).fill(0) } },
      provenance: {},
    },
  })
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [2] }, run }),
  )
  assert.deepEqual(result.reactions.rows, [])
  assert.equal(result.reactions.note, t('workbench.selected-results.no-reaction'))
  assert.match(textOf({ selectionSet: { members: [], nodes: [2] }, run }), /该结点没有反力/)
})

test('P158 结点：结果没有 reactions → "该结果未提供反力"，不是全零反力', () => {
  const dead = sampleRun().result.cases.恒载
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...dead, reactions: undefined } },
      provenance: {},
    },
  })
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [2] }, run }),
  )
  assert.deepEqual(result.reactions.rows, [])
  assert.equal(
    result.reactions.note,
    t('workbench.selected-results.no-reaction-result'),
  )
})

test('P158 结点：位移数组长度不是 dofs 整数倍 → 原因，不按下标猜', () => {
  const dead = sampleRun().result.cases.恒载
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...dead, displacements: new Array(23).fill(0) } },
      provenance: {},
    },
  })
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [2] }, run }),
  )
  assert.deepEqual(result.displacements.rows, [])
  assert.match(result.displacements.problem, /dofs=6/)
  assert.match(result.problems[0], /dofs=6/)
})

test('P158 结点：本结点含 NaN/Infinity → 整块不给数值', () => {
  const dead = sampleRun().result.cases.恒载
  const displacements = new Array(12).fill(0)
  displacements[6] = Number.NaN
  const run = sampleRun({
    result: {
      cases: { 恒载: { ...dead, displacements } },
      provenance: {},
    },
  })
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [2] }, run }),
  )
  assert.deepEqual(result.displacements.rows, [])
  assert.match(result.displacements.problem, /非有限值/)
  assert.doesNotMatch(textOf({ selectionSet: { members: [], nodes: [2] }, run }), /NaN mm/)
})

test('P158 结点：越界 → 原因里写共几个结点', () => {
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [5] } }),
  )
  assert.deepEqual(result.displacements.rows, [])
  assert.match(result.displacements.problem, /共 2 个结点/)
})

test('P158 结点：dofs 非法 → 不定位结点', () => {
  const run = sampleRun({ dofs: 0 })
  const result = buildSelectedResult(
    sampleView({ selectionSet: { members: [], nodes: [1] }, run }),
  )
  assert.deepEqual(result.displacements.rows, [])
  assert.match(result.displacements.problem, /dofs=0/)
})

/* ───────────── 结果三态 / 工况选择 / 结果类型限制 ───────────── */

test('P158 三态：尚未求解 → 可操作提示，没有数字', () => {
  const result = buildSelectedResult(sampleView({ run: undefined, stale: false }))
  assert.equal(result.state, 'unsolved')
  assert.equal(result.message, t('workbench.not-solved'))
  assert.match(result.detail, /点「求解」（F5）后这里显示结果/)
  const text = textOf({ run: undefined, stale: false })
  assert.match(text, /尚未求解/)
  assert.doesNotMatch(text, /结果已过期/)
  // 目标名里的 "#1" / 名称里的数字是对象标识，不是结果；结果量纲一个都不许出现。
  assert.doesNotMatch(text, /mm|kN|rad|平动最大值|规范验算|自振模态/)
})

test('P158 三态：stale → 结果已过期，旧端力 / 位移一个都不显示', () => {
  const result = buildSelectedResult(sampleView({ stale: true }))
  assert.equal(result.state, 'expired')
  assert.equal(result.message, t('workbench.results-expired'))
  assert.match(result.detail, /模型已改，点「求解」（F5）重算/)
  const text = textOf({ stale: true })
  assert.match(text, /结果已过期/)
  assert.doesNotMatch(text, /尚未求解/)
  assert.doesNotMatch(text, /mm|rad|kN|平动最大值|规范验算|自振模态/)
})

test('P158 三态：result 缺失 → invalid，仍不给旧数字', () => {
  for (const run of [sampleRun({ result: undefined }), sampleRun({ result: { provenance: {} } })]) {
    const result = buildSelectedResult(sampleView({ run }))
    assert.equal(result.state, 'invalid')
    assert.match(result.message, /结果数据不完整/)
    const text = textOf({ run })
    assert.doesNotMatch(text, /mm|kN|rad/)
    assert.doesNotMatch(text, /平动最大值|规范验算/)
  }
})

test('P158 工况：多条静力结果且没选中 → 只提示去下拉里选', () => {
  const run = sampleRun()
  delete run.caseName
  const result = buildSelectedResult(sampleView({ run, resultCase: null }))
  assert.equal(result.state, 'ready')
  assert.equal(result.caseRequired, true)
  assert.equal(result.message, t('workbench.selected-results.select-case'))
  assert.deepEqual(result.rows, [])
  assert.doesNotMatch(textOf({ run, resultCase: null }), /100 kN/)
})

test('P158 工况：选中不同工况 → 端力值跟着变（不是缓存旧值）', () => {
  const dead = buildSelectedResult(sampleView({ resultCase: '恒载' }))
  const live = buildSelectedResult(sampleView({ resultCase: '活载' }))
  assert.equal(dead.caseName, '恒载')
  assert.equal(dead.rows[0].components[0].i, '100 kN')
  assert.equal(live.caseName, '活载')
  assert.equal(live.rows[0].components[0].i, '101 kN')
  assert.notDeepEqual(dead.rows, live.rows)
})

test('P158 工况：选中的工况不在结果里 → 明确报缺哪个工况', () => {
  const result = buildSelectedResult(sampleView({ resultCase: '不存在' }))
  assert.equal(result.state, 'invalid')
  assert.match(result.message, /结果里没有工况「不存在」/)
  assert.doesNotMatch(textOf({ resultCase: '不存在' }), /100 kN/)
})

test('P158 工况：run.caseName 是唯一结果记录 → 用它（完整求解仍不指定）', () => {
  const result = buildSelectedResult(
    sampleView({ run: sampleRun({ caseName: '活载' }), resultCase: null }),
  )
  assert.equal(result.caseName, '活载')
  assert.equal(result.rows[0].components[0].i, '101 kN')
})

test('P158 结果类型：模态 / 屈曲 / 时程 / 施工阶段 → 明确说明暂只支持静力', () => {
  const patches = [
    {
      caseName: '模态',
      result: {
        cases: { 模态: { kind: 'modal', modal: { frequencies: [1], modes: [] } } },
        combinations: {},
        provenance: {},
      },
    },
    {
      caseName: '屈曲',
      result: {
        cases: { 屈曲: { kind: 'buckling', buckling: { factors: [2], modes: [] } } },
        combinations: {},
        provenance: {},
      },
    },
    {
      caseName: '时程',
      result: {
        cases: { 时程: { kind: 'time-history', timeHistory: { dt: 0.01, steps: 1 } } },
        combinations: {},
        provenance: {},
      },
    },
    { caseName: null, result: { cases: {}, combinations: {}, provenance: {} }, stages: [{ name: '阶段 1' }] },
  ]
  for (const patch of patches) {
    const run = sampleRun({ ...(patch.stages === undefined ? {} : { stages: patch.stages }), result: patch.result })
    const view = sampleView({
      run,
      resultCase: patch.caseName,
      ...(patch.caseName === null ? { resultCase: null } : {}),
    })
    const result = buildSelectedResult(view)
    assert.equal(result.state, 'ready', JSON.stringify(patch))
    assert.equal(result.unsupported, true)
    assert.equal(result.message, t('workbench.selected-results.unsupported'))
    assert.deepEqual(result.rows, [])
    const text = textOf(view)
    assert.match(text, /暂只支持静力工况/)
    assert.doesNotMatch(text, /平动最大值|自振模态|屈曲因子/)
  }
})

test('P158 结果类型：模态工况名被选中 → 同一句限制，不套静力结果', () => {
  const run = sampleRun({
    result: {
      cases: {
        恒载: sampleRun().result.cases.恒载,
        模态: { kind: 'modal', modal: { frequencies: [1], modes: [] } },
      },
      combinations: {},
      provenance: {},
    },
  })
  const result = buildSelectedResult(sampleView({ run, resultCase: '模态' }))
  assert.equal(result.unsupported, true)
  assert.equal(result.caseName, '模态')
  assert.doesNotMatch(textOf({ run, resultCase: '模态' }), /100 kN/)
})

/* ───────────────────── 旧 UI 已移除（回归） ───────────────────── */

test('P158 旧 UI：即使 view 里还带 checks / modal / 时程，面板也不渲染', () => {
  const run = sampleRun({
    result: {
      ...sampleRun().result,
      modal: { frequencies: [1.5] },
      timeHistories: { 时程: { caseName: '时程', dt: 0.01, steps: 1, peak: { displacements: [1] } } },
    },
  })
  const checks = [
    {
      checkId: 'gb50011-2010.5.5.1',
      verdict: 'pass',
      criterion: '层间位移角',
      demand: 0.001,
      capacity: 0.002,
      unit: 'rad',
      target: { kind: 'group', id: 30 },
    },
  ]
  const text = textOf({ run, checks, checkSpecs: [{ id: 'x' }] })
  assert.doesNotMatch(text, /规范验算/)
  assert.doesNotMatch(text, /自振模态|频率 f|参与质量/)
  assert.doesNotMatch(text, /时程结果|峰值表/)
  assert.doesNotMatch(text, /平动最大值|转动最大值/)
  assert.doesNotMatch(text, /层间位移角/)
})

test('P158 旧 UI：结果面板不再有验算区块 / 时程 canvas（DOM 断言）', () => {
  const document = createStubDocument()
  const root = renderDom(renderResults(sampleView()), document)
  assert.deepEqual(findByClass(root, 'bio-result-checks'), [])
  assert.deepEqual(collectElements(root, (element) => element.tagName === 'CANVAS'), [])
  assert.deepEqual(findByClass(root, 'bio-result-analysis'), [])
})

test('P158 状态名集合稳定（文档/测试共用）', () => {
  assert.deepEqual(SELECTED_RESULT_STATES, [
    'no-selection',
    'multi-selection',
    'unsolved',
    'expired',
    'invalid',
    'ready',
  ])
})

test('B3-H5 构件：frame3d-corotational（globalEndForces + basis=local）显示局部六分量并说明变形后局部系', () => {
  const table = endForceTable([
    { elementId: 101, values: tupleA(), basis: 'local', type: 'frame3d-corotational' },
  ])
  const run = sampleRun({
    result: {
      cases: {
        非线性: {
          kind: 'nonlinear',
          displacements: flatWithNode2([0.001, 0.002, 0.003, 0.02, 0.03, 0.04]),
          reactions: flatWithNode2([1000, 2000, 3000, 4000, 5000, 6000]),
          globalEndForces: table,
        },
      },
      provenance: {},
    },
  })
  const result = buildSelectedResult(sampleView({ run, resultCase: '非线性' }))
  assert.equal(result.state, 'ready')
  assert.equal(result.problems.length, 0)
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].type, 'frame3d-corotational')
  assert.equal(result.rows[0].basis, 'local')
  assert.equal(result.rows[0].components[0].i, '100 kN')
  assert.equal(result.rows[0].components[0].j, '110 kN')
  assert.ok(
    result.notes.some((note) => note.includes('变形后局部坐标系')),
    '共旋单元结果必须说明端力基于变形后局部坐标系',
  )
})
