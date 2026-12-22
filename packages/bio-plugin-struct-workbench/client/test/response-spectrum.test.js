/**
 * ADR-0075 工作台客户端：反应谱幅值与含 RSA 的组合包络。
 *
 * 钉住：
 *  1. 选中构件 / 节点的结果面板纳入 RSA（正幅值）与 envelope（min / max /
 *     governing），缺端力 / 反力按 omissions.quantity 显示原因；
 *  2. 底栏结果表纳入 RSA / envelope 并标注；
 *  3. 工况选择器标「组合包络」，被拒绝组合有可见入口与原因；
 *  4. 解锁对话框、导出工况清单纳入新类型并标注；
 *  5. 组合对话框拒绝非 linear-add 引用 RSA。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { caseEntries } from '../case-commands.js'
import { blankCombinationDraft, combinationDraftErrors } from '../combination-dialog.js'
import { caseChoicesOf, caseNamesOf } from '../file-commands.js'
import { t } from '../i18n.js'
import { renderResults } from '../results.js'
import { buildSelectedResult } from '../selected-result.js'
import { buildResultTable } from '../tables.js'
import { describeResultSet, unlockDialogText } from '../unlock-dialog.js'
import { vnodeText } from './dom-stub.js'
import {
  sampleDocument,
  sampleEnvelopeCombination,
  sampleResponseSpectrumCase,
  sampleRunWithResponseSpectrum,
  v4Document,
} from './fixtures.js'

const MEMBER_TO_ELEMENTS = new Map([[1, [101]]])

function viewOf(overrides = {}) {
  return {
    document: sampleDocument(),
    selectionSet: { members: [1], nodes: [] },
    run: sampleRunWithResponseSpectrum(),
    stale: false,
    memberToElements: MEMBER_TO_ELEMENTS,
    resultCase: '反应谱',
    ...overrides,
  }
}

function rowOf(table, id) {
  const row = table.rows.find((item) => item.id === id)
  assert.ok(row, `应有 id=${String(id)} 的行`)
  return row.cells.map((cell) => cell.text)
}

/* ───────────────────── 选中构件 / 节点：RSA 正幅值 ───────────────────── */

test('RSA 工况：节点显示位移 / 反力正幅值，只列 reactionDofs，标注幅值口径', () => {
  const result = buildSelectedResult(
    viewOf({ selectionSet: { members: [], nodes: [2] } }),
  )
  assert.equal(result.state, 'ready')
  assert.equal(result.caseKind, 'response-spectrum')
  assert.equal(result.displacements.rows[0].value, '0.003 m')
  const fx = result.reactions.rows.find((row) => row.label === 'FX')
  assert.ok(fx, 'reactionDofs 含 node2 的 uX')
  assert.equal(fx.value, '12 kN')
  assert.equal(
    result.reactions.rows.some((row) => row.label === 'FZ'),
    false,
    'omittedReactionDofs 的占位 0 不显示成真实反力 0',
  )
  assert.match(result.displacements.note, /正幅值/)
  assert.match(result.reactions.note, /reactionDofs/)
  assert.match(result.notes.join('\n'), /SRSS/)
  assert.match(result.notes.join('\n'), /累计质量参与比未达目标/)
  const text = vnodeText(renderResults(viewOf({ selectionSet: { members: [], nodes: [2] } })))
  assert.match(text, /反应谱（幅值）/)
  assert.match(text, /正幅值/)
})

test('RSA 工况：构件端力幅值按分量展示（不做截面符号换算）', () => {
  const result = buildSelectedResult(viewOf())
  assert.equal(result.caseKind, 'response-spectrum')
  assert.equal(result.rows.length, 1)
  const axial = result.rows[0].components[0]
  assert.equal(axial.key, 'N')
  assert.equal(axial.i, '100 kN')
  assert.equal(axial.j, '90 kN')
  assert.match(result.notes.join('\n'), /正幅值/)
  assert.match(result.notes.join('\n'), /不做截面符号换算/)
})

test('RSA 缺端力 / 反力：按 quantity 显示服务端原因，不显示假零表', () => {
  const missingForces = sampleRunWithResponseSpectrum()
  missingForces.result.cases.反应谱 = {
    kind: 'response-spectrum',
    responseSpectrum: sampleResponseSpectrumCase({
      amplitude: {
        reactions: undefined,
        reactionDofs: [],
        omittedReactionDofs: [],
        omissions: [
          { quantity: 'end-forces', reason: '求解内核未恢复逐模端力' },
          { quantity: 'reactions', reason: '求解内核未恢复约束反力' },
        ],
      },
    }),
  }
  const member = buildSelectedResult(viewOf({ run: missingForces }))
  assert.deepEqual(member.rows, [])
  assert.match(member.problems.join('\n'), /求解内核未恢复逐模端力/)
  const node = buildSelectedResult(
    viewOf({ run: missingForces, selectionSet: { members: [], nodes: [2] } }),
  )
  assert.deepEqual(node.reactions.rows, [])
  assert.match(node.reactions.note, /求解内核未恢复约束反力/)
})

/* ───────────────────── 组合包络：min / max / governing ───────────────────── */

test('组合包络：节点逐分量显示 min / max / 主控，标注组合包络与来源', () => {
  const result = buildSelectedResult(
    viewOf({
      selectionSet: { members: [], nodes: [2] },
      resultCase: '恒载加反应谱',
    }),
  )
  assert.equal(result.caseKind, 'envelope')
  assert.equal(result.envelope.sources.length, 2)
  const ux = result.displacements.rows.find((row) => row.label === 'uX')
  assert.equal(ux.min, '-0.001 m')
  assert.equal(ux.max, '0.002 m')
  assert.equal(ux.governing, 'max')
  const uy = result.displacements.rows.find((row) => row.label === 'uY')
  assert.equal(uy.min, '-0.003 m')
  assert.equal(uy.max, '0.001 m')
  assert.equal(uy.governing, 'min')
  assert.match(result.notes.join('\n'), /组合包络（逐分量取最不利）/)
  assert.match(result.notes.join('\n'), /恒载×1、反应谱×1（RSA）/)
  const text = vnodeText(
    renderResults(
      viewOf({
        selectionSet: { members: [], nodes: [2] },
        resultCase: '恒载加反应谱',
      }),
    ),
  )
  assert.match(text, /组合包络/)
  assert.match(text, /min/)
  assert.match(text, /max/)
  assert.match(text, /主控/)
})

test('组合包络：构件端力逐分量 min / max / 主控（i、j 端分别取最不利）', () => {
  const result = buildSelectedResult(viewOf({ resultCase: '恒载加反应谱' }))
  assert.equal(result.caseKind, 'envelope')
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].envelope, true)
  const axial = result.rows[0].components[0]
  assert.equal(axial.key, 'N')
  assert.equal(axial.minI, -50e3)
  assert.equal(axial.maxI, 100e3)
  assert.equal(axial.governingI, 'max')
  assert.equal(axial.minJ, -90e3)
  assert.equal(axial.maxJ, 40e3)
  assert.equal(axial.governingJ, 'min')
  assert.match(axial.i, /min .* \/ max .* · 主控 max/)
  assert.match(axial.j, /主控 min/)
  assert.match(result.notes.join('\n'), /组合包络（逐分量取最不利）/)
})

test('组合包络缺端力 / 反力：显示 omissions 原因，不显示假零表', () => {
  const envelopeWithoutForces = sampleEnvelopeCombination({
    min: { displacements: sampleEnvelopeCombination().min.displacements, reactions: sampleEnvelopeCombination().min.reactions },
    max: { displacements: sampleEnvelopeCombination().max.displacements, reactions: sampleEnvelopeCombination().max.reactions },
    omissions: [{ quantity: 'end-forces', reason: '求解内核未恢复逐模内力' }],
  })
  const run = sampleRunWithResponseSpectrum()
  run.result.combinations = { 恒载加反应谱: envelopeWithoutForces }
  const member = buildSelectedResult(viewOf({ run, resultCase: '恒载加反应谱' }))
  assert.deepEqual(member.rows, [])
  assert.match(member.problems.join('\n'), /求解内核未恢复逐模内力/)

  const envelopeWithoutReactions = sampleEnvelopeCombination({
    min: { displacements: sampleEnvelopeCombination().min.displacements, localEndForces: sampleEnvelopeCombination().min.localEndForces },
    max: { displacements: sampleEnvelopeCombination().max.displacements, localEndForces: sampleEnvelopeCombination().max.localEndForces },
    omissions: [{ quantity: 'reactions', reason: '求解内核未恢复约束反力' }],
  })
  const run2 = sampleRunWithResponseSpectrum()
  run2.result.combinations = { 恒载加反应谱: envelopeWithoutReactions }
  const node = buildSelectedResult(
    viewOf({
      run: run2,
      resultCase: '恒载加反应谱',
      selectionSet: { members: [], nodes: [2] },
    }),
  )
  assert.deepEqual(node.reactions.rows, [])
  assert.match(node.notes.join('\n'), /求解内核未恢复约束反力/)
})

test('RSA 结点：reactionDofs 缺省且结点定位失败时不抛 TypeError', () => {
  const result = buildSelectedResult(
    viewOf({
      selectionSet: { members: [], nodes: [1] },
      nodeOrder: [2],
    }),
  )
  assert.equal(result.state, 'ready')
  assert.ok(result.problems.length > 0)
  assert.equal(result.reactions.rows.length, 0)
})

test('RSA / 包络数值向量兼容 TypedArray', () => {
  const spectrum = sampleResponseSpectrumCase()
  spectrum.combined = Float64Array.from(spectrum.combined)
  spectrum.amplitude.reactions = Float64Array.from(spectrum.amplitude.reactions)
  spectrum.amplitude.reactionDofs = Uint32Array.from(spectrum.amplitude.reactionDofs)
  spectrum.amplitude.omittedReactionDofs = Uint32Array.from(spectrum.amplitude.omittedReactionDofs)
  const run = sampleRunWithResponseSpectrum()
  run.result.cases.反应谱 = { kind: 'response-spectrum', responseSpectrum: spectrum }
  const rsa = buildSelectedResult(
    viewOf({ run, selectionSet: { members: [], nodes: [2] } }),
  )
  assert.equal(rsa.displacements.rows.length, 6)
  assert.ok(rsa.reactions.rows.length > 0)

  const base = sampleEnvelopeCombination()
  const envelope = sampleEnvelopeCombination({
    min: {
      ...base.min,
      displacements: Float64Array.from(base.min.displacements),
      reactions: Float64Array.from(base.min.reactions),
    },
    max: {
      ...base.max,
      displacements: Float64Array.from(base.max.displacements),
      reactions: Float64Array.from(base.max.reactions),
    },
  })
  const envelopeRun = sampleRunWithResponseSpectrum()
  envelopeRun.result.combinations.恒载加反应谱 = envelope
  const node = buildSelectedResult(
    viewOf({
      run: envelopeRun,
      resultCase: '恒载加反应谱',
      selectionSet: { members: [], nodes: [2] },
    }),
  )
  assert.equal(node.displacements.rows.length, 6)
  assert.equal(node.problems.length, 0)
})

test('组合包络结点：零反力不显示假零表；缺位移显示 omissions 文案', () => {
  const base = sampleEnvelopeCombination()
  const zeroReactions = base.min.reactions.map(() => 0)
  const zeroEnvelope = sampleEnvelopeCombination({
    min: { ...base.min, reactions: zeroReactions },
    max: { ...base.max, reactions: zeroReactions.map(() => 0) },
  })
  const zeroRun = sampleRunWithResponseSpectrum()
  zeroRun.result.combinations.恒载加反应谱 = zeroEnvelope
  const zero = buildSelectedResult(
    viewOf({
      run: zeroRun,
      resultCase: '恒载加反应谱',
      selectionSet: { members: [], nodes: [2] },
    }),
  )
  assert.deepEqual(zero.reactions.rows, [])
  assert.equal(zero.reactions.note, t('workbench.selected-results.no-reaction'))

  const omittedEnvelope = sampleEnvelopeCombination({
    min: { reactions: base.min.reactions, localEndForces: base.min.localEndForces },
    max: { reactions: base.max.reactions, localEndForces: base.max.localEndForces },
    omissions: [{ quantity: 'displacements', reason: '位移幅值未下发' }],
  })
  const omittedRun = sampleRunWithResponseSpectrum()
  omittedRun.result.combinations.恒载加反应谱 = omittedEnvelope
  const omitted = buildSelectedResult(
    viewOf({
      run: omittedRun,
      resultCase: '恒载加反应谱',
      selectionSet: { members: [], nodes: [2] },
    }),
  )
  assert.deepEqual(omitted.displacements.rows, [])
  assert.match(omitted.displacements.note, /位移幅值未下发/)
})

test('组合包络构件：cable 从 globalEndForces 读取，空段不产生 -Infinity', () => {
  const base = sampleEnvelopeCombination()
  const cableTable = (values) => ({
    values,
    offsets: [0, values.length],
    elementIds: [101],
    bases: ['global'],
    types: ['cable'],
  })
  const envelope = sampleEnvelopeCombination({
    min: {
      displacements: base.min.displacements,
      reactions: base.min.reactions,
      globalEndForces: cableTable([1, 2, 3, 4, 5, 6]),
    },
    max: {
      displacements: base.max.displacements,
      reactions: base.max.reactions,
      globalEndForces: cableTable([1, 2, 3, 4, 5, 10]),
    },
  })
  const document = { ...sampleDocument(), members: [{ id: 1, kind: 'cable', name: '索1' }] }
  const run = sampleRunWithResponseSpectrum()
  run.result.combinations.恒载加反应谱 = envelope
  const result = buildSelectedResult(
    viewOf({ document, run, resultCase: '恒载加反应谱' }),
  )
  assert.deepEqual(result.problems, [])
  assert.equal(result.surfaceRows.length, 1)
  assert.equal(result.surfaceRows[0].maxAbs, '10')

  const emptyEnvelope = sampleEnvelopeCombination({
    min: {
      displacements: base.min.displacements,
      reactions: base.min.reactions,
      globalEndForces: cableTable([]),
    },
    max: {
      displacements: base.max.displacements,
      reactions: base.max.reactions,
      globalEndForces: cableTable([]),
    },
  })
  const emptyRun = sampleRunWithResponseSpectrum()
  emptyRun.result.combinations.恒载加反应谱 = emptyEnvelope
  const empty = buildSelectedResult(
    viewOf({ document, run: emptyRun, resultCase: '恒载加反应谱' }),
  )
  assert.equal(empty.surfaceRows.length, 1)
  assert.equal(empty.surfaceRows[0].maxAbs, '0.000')
})

/* ───────────────────── 底栏结果表 / 选择器 / 解锁 / 导出 ───────────────────── */

test('结果表：纳入 RSA 与组合包络并标注幅值 / min-max / 主控', () => {
  const table = buildResultTable({
    document: sampleDocument(),
    run: sampleRunWithResponseSpectrum(),
    stale: false,
  })
  const rsa = rowOf(table, '反应谱')
  assert.match(rsa[0], /反应谱（幅值）/)
  assert.equal(rsa[1], '0.003 m')
  assert.equal(rsa[3], '40 kN·m')
  assert.equal(rsa[5], '12 kN')
  const envelope = rowOf(table, '恒载加反应谱')
  assert.match(envelope[0], /组合包络/)
  assert.match(envelope[1], /min .* \/ max .* · 主控 max/)
  assert.match(envelope[3], /min .* \/ max .* · 主控/)
  assert.match(table.note, /组合包络/)
  assert.match(table.note, /反应谱工况/)
})

test('结果表：RSA 反力峰值只看平动 DOF，转动分量不参与', () => {
  const spectrum = sampleResponseSpectrumCase()
  spectrum.amplitude.reactions = new Array(12).fill(0)
  spectrum.amplitude.reactions[6] = 12e3
  spectrum.amplitude.reactions[9] = 999e3
  spectrum.amplitude.reactionDofs = [6, 9]
  spectrum.amplitude.omittedReactionDofs = []
  const run = sampleRunWithResponseSpectrum()
  run.result.cases.反应谱 = { kind: 'response-spectrum', responseSpectrum: spectrum }
  const table = buildResultTable({ document: sampleDocument(), run, stale: false })
  assert.equal(rowOf(table, '反应谱')[5], '12 kN')
})

test('结果表：包络 min / max 分支不重排，主控与位置列一致', () => {
  const base = sampleEnvelopeCombination()
  const minDisplacements = [...base.min.displacements]
  minDisplacements[6] = -0.005
  const envelope = sampleEnvelopeCombination({
    min: { ...base.min, displacements: minDisplacements },
  })
  const run = sampleRunWithResponseSpectrum()
  run.result.combinations.恒载加反应谱 = envelope
  const table = buildResultTable({ document: sampleDocument(), run, stale: false })
  const row = rowOf(table, '恒载加反应谱')
  assert.equal(row[1], 'min 0.005 m / max 0.003 m · 主控 min')
})

test('结果表：行级备注（RSA 缺端力 / 反力原因）在构造行之后仍进入总说明', () => {
  const spectrum = sampleResponseSpectrumCase({
    amplitude: {
      endForces: undefined,
      reactions: undefined,
      reactionDofs: [],
      omittedReactionDofs: [],
      omissions: [
        { quantity: 'end-forces', reason: '内核未恢复端力' },
        { quantity: 'reactions', reason: '内核未恢复反力' },
      ],
    },
  })
  const run = sampleRunWithResponseSpectrum()
  run.result.cases.反应谱 = { kind: 'response-spectrum', responseSpectrum: spectrum }
  const table = buildResultTable({ document: sampleDocument(), run, stale: false })
  assert.match(table.note, /内核未恢复端力/)
  assert.match(table.note, /内核未恢复反力/)
})

test('工况选择器：RSA 标「反应谱」，含 RSA 组合标「组合包络」，被拒绝组合有入口与原因', () => {
  const run = sampleRunWithResponseSpectrum()
  const document = {
    loadCases: [
      { name: '恒载', type: 'linear-static' },
      { name: '风载', type: 'linear-static' },
      { name: '反应谱', type: 'response-spectrum' },
    ],
    loadCombinations: [{ name: '恒载加反应谱', kind: 'linear-add' }],
  }
  const entries = caseEntries(run, document)
  const rsa = entries.find((entry) => entry.value === '反应谱')
  assert.equal(rsa.label, '反应谱 · 反应谱')
  const envelope = entries.find((entry) => entry.value === '恒载加反应谱')
  assert.equal(envelope.label, '恒载加反应谱 · 组合包络')

  // 被拒绝的组合（服务器写了 problems）：结果里没有它，但选择器必须有入口。
  const rejectedRun = sampleRunWithResponseSpectrum()
  rejectedRun.result.combinations = {}
  rejectedRun.result.problems = {
    被拒绝组合: {
      status: 'could-not-start',
      code: 'combination-skipped',
      message: '反应谱只能参与 linear-add 组合',
    },
  }
  const rejectedDocument = {
    ...document,
    loadCombinations: [{ name: '被拒绝组合', kind: 'envelope' }],
  }
  const rejected = caseEntries(rejectedRun, rejectedDocument).find(
    (entry) => entry.value === '被拒绝组合',
  )
  assert.ok(rejected, '被拒绝组合必须在下拉里有可见入口')
  assert.match(rejected.label, /组合（未生成：反应谱只能参与 linear-add 组合）/)
})

test('工况选择器：combinations 误存为数组时不把数组下标当工况名', () => {
  const run = sampleRunWithResponseSpectrum()
  run.result.combinations = [sampleEnvelopeCombination()]
  const entries = caseEntries(run, {
    loadCases: [
      { name: '恒载', type: 'linear-static' },
      { name: '风载', type: 'linear-static' },
      { name: '反应谱', type: 'response-spectrum' },
    ],
    loadCombinations: [],
  })
  assert.equal(
    entries.some((entry) => entry.value === '0'),
    false,
    '数组索引不能混进工况选择器',
  )
})

test('解锁对话框：单独列出反应谱结果与组合包络并标注幅值 / min-max 语义', () => {
  const description = describeResultSet(sampleRunWithResponseSpectrum())
  assert.deepEqual(description.spectrumNames, ['反应谱'])
  assert.deepEqual(description.envelopeNames, ['恒载加反应谱'])
  const text = unlockDialogText(description).lines.join('\n')
  assert.match(text, /反应谱结果 1 条：反应谱（位移 \/ 端力 \/ 反力幅值）/)
  assert.match(text, /组合包络 1 条：恒载加反应谱（逐分量 min \/ max）/)
})

test('导出工况清单：纳入 RSA 与组合包络，选择项带类型标注、值仍是原名', () => {
  const snapshot = { run: sampleRunWithResponseSpectrum() }
  assert.deepEqual(caseNamesOf(snapshot), ['恒载', '风载', '反应谱', '恒载加反应谱'])
  const choices = caseChoicesOf(snapshot)
  assert.deepEqual(
    choices.find((choice) => choice.value === '反应谱'),
    { value: '反应谱', label: '反应谱 · 反应谱（幅值）' },
  )
  assert.deepEqual(
    choices.find((choice) => choice.value === '恒载加反应谱'),
    { value: '恒载加反应谱', label: '恒载加反应谱 · 组合包络' },
  )
})

/* ───────────────────── 组合对话框校验 ───────────────────── */

test('组合对话框：RSA 只能参与 linear-add；absolute-add / envelope / srss 就地拒绝', () => {
  const base = v4Document()
  const document = {
    ...base,
    loadCases: [...base.loadCases, { name: '反应谱', type: 'response-spectrum' }],
  }
  for (const kind of ['absolute-add', 'envelope', 'srss']) {
    const draft = blankCombinationDraft({
      name: `拒绝-${kind}`,
      kind,
      factors: [{ caseName: '反应谱', factor: '1' }],
    })
    const errors = combinationDraftErrors(draft, document)
    const error = errors.find((item) => item.field === 'factors[0].caseName')
    assert.ok(error, `${kind} 引用 RSA 必须报错`)
    assert.match(error.message, /只能参与 linear-add/)
  }
  const allowed = blankCombinationDraft({
    name: '恒载+反应谱',
    kind: 'linear-add',
    factors: [
      { caseName: '恒载', factor: '1' },
      { caseName: '反应谱', factor: '1' },
    ],
  })
  assert.deepEqual(combinationDraftErrors(allowed, document), [])
})
