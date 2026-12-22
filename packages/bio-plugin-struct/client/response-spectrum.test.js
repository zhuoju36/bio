/**
 * ADR-0075 客户端边界：反应谱只有正幅值、含 RSA 组合是逐分量包络。
 *
 * 钉住：
 *  1. store 的 caseTypeOf / stepAvailability / hasAvailableResult 识别
 *     response-spectrum 与 envelope 组合；
 *  2. RSA 只有「幅值 / 包络」一档，不列模态阶次 / 步骤，不画变形；选它不切
 *     到缩放变形视图；
 *  3. 含 RSA 组合只有一档「包络」，变形用 governing 支配；
 *  4. RSA / envelope 不提供应力（含 von Mises），平衡校核显式拒绝。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { balanceCheck } from './balance.js'
import { translate } from './i18n.js'
import { createModeCommands } from './mode-commands.js'
import { stepAvailability } from './result-step.js'
import { applySolutionPayload, installResultNotice, store } from './store.js'
import { createResultCommands } from './view-commands.js'

const zh = (key, params) => translate('zh-CN', key, params)

/** 每个用例前恢复 store 到"刚打开、无结果"。 */
function resetStore() {
  store.workspaceId = null
  store.workspace = null
  store.geometry = null
  store.solution = null
  store.modal = null
  store.buckling = null
  store.modeOrder = 1
  store.caseName = null
  store.document = null
  store.documentError = null
  store.documentOrigin = null
  store.resultView = 'none'
  store.status = '就绪'
  store.clearFrameStress()
  installResultNotice(() => {})
}

const zero12 = () => new Array(12).fill(0)

function flatWith(values) {
  const array = zero12()
  for (const [index, value] of Object.entries(values)) array[Number(index)] = value
  return array
}

function amplitudeEndForces() {
  return {
    values: [100e3, 20e3, 0, 0, 30e3, 40e3, 90e3, 15e3, 0, 0, 25e3, 35e3],
    offsets: [0, 12],
    elementIds: [101],
    bases: ['local'],
    types: ['frame3d'],
  }
}

function responseSpectrumEntry(overrides = {}) {
  return {
    kind: 'response-spectrum',
    responseSpectrum: {
      method: 'SRSS',
      dampingRatio: 0.05,
      modesUsed: 3,
      massRatioByDir: [0.92, 0.88, 0.1],
      targetMassRatio: 0.9,
      periodRange: { min: 0.1, max: 1.2 },
      byDirection: [],
      combined: flatWith({ 6: 0.003, 8: 0.002 }),
      directionalFactors: [{ dir: 0, factor: 1 }],
      warnings: ['累计质量参与比未达目标'],
      amplitude: {
        endForces: amplitudeEndForces(),
        reactions: flatWith({ 2: 90e3, 6: 12e3 }),
        reactionDofs: [2, 6],
        omittedReactionDofs: [],
        omissions: [],
      },
      ...overrides,
    },
  }
}

function envelopeEntry(overrides = {}) {
  return {
    kind: 'envelope',
    min: {
      displacements: flatWith({ 6: -0.001, 7: 0.001 }),
      reactions: flatWith({ 6: -10e3 }),
      localEndForces: {
        values: [-100e3, -20e3, 0, 0, -40e3, -50e3, -90e3, -15e3, 0, 0, -30e3, -35e3],
        offsets: [0, 12],
        elementIds: [101],
        bases: ['local'],
        types: ['frame3d'],
      },
    },
    max: {
      displacements: flatWith({ 6: 0.002, 7: -0.003 }),
      reactions: flatWith({ 6: 20e3 }),
      localEndForces: {
        values: [50e3, 10e3, 0, 0, 20e3, 30e3, 40e3, 5e3, 0, 0, 10e3, 15e3],
        offsets: [0, 12],
        elementIds: [101],
        bases: ['local'],
        types: ['frame3d'],
      },
    },
    governing: {
      displacements: flatWith({ 6: 0.002, 7: -0.003 }),
      reactions: flatWith({ 6: 20e3 }),
      localEndForces: {
        values: [50e3, 10e3, 0, 0, 20e3, 30e3, 40e3, 5e3, 0, 0, 10e3, 15e3],
        offsets: [0, 12],
        elementIds: [101],
        bases: ['local'],
        types: ['frame3d'],
      },
    },
    sources: [
      { name: '恒载', factor: 1, kind: 'static' },
      { name: '反应谱', factor: 1, kind: 'response-spectrum' },
    ],
    omissions: [],
    ...overrides,
  }
}

function applyRsa() {
  resetStore()
  store.document = {
    loadCases: [{ name: '反应谱', type: 'response-spectrum' }],
    loadCombinations: [],
  }
  const applied = applySolutionPayload({
    dofs: 6,
    cases: { 反应谱: responseSpectrumEntry() },
    combinations: {},
  })
  assert.equal(applied, true)
}

function applyEnvelope() {
  resetStore()
  store.document = {
    loadCases: [
      { name: '恒载', type: 'linear-static' },
      { name: '反应谱', type: 'response-spectrum' },
    ],
    loadCombinations: [{ name: '恒载+反应谱', kind: 'linear-add' }],
  }
  const applied = applySolutionPayload({
    dofs: 6,
    cases: {
      恒载: { kind: 'static', displacements: flatWith({ 6: 0.001 }), reactions: flatWith({}) },
      反应谱: responseSpectrumEntry(),
    },
    combinations: { '恒载+反应谱': envelopeEntry() },
    caseName: '恒载+反应谱',
  })
  assert.equal(applied, true)
}

/* ───────────────────────────── store / 阶次步 ───────────────────────────── */

test('store：RSA 工况的 caseType / stepAvailability / 不画变形', () => {
  applyRsa()
  assert.equal(store.caseTypeOf(), 'response-spectrum')
  const availability = store.stepAvailability()
  assert.equal(availability.kind, 'amplitude')
  assert.equal(availability.count, 1)
  assert.match(availability.reason, /正幅值/)
  // 反应谱没有带符号变形；不应被当作静力类 CaseResult。
  assert.equal(store.activeCase(), null)
  assert.notEqual(store.activeResponseSpectrum(), null)
  assert.equal(store.activeEnvelope(), null)
  assert.equal(store.hasAvailableResult('deformation'), false)
  assert.equal(store.hasAvailableResult('momentV'), false)
  assert.equal(store.hasAvailableResult('stress'), false)
  assert.equal(store.hasAvailableResult('frameStress'), false)
  assert.equal(store.activeDisplacements(), null)
  assert.match(store.resultUnavailableReason('deformation'), /带符号变形/)
  assert.match(store.resultUnavailableReason('stress'), /不提供应力/)
})

test('store：含 RSA 组合是包络，变形 / 内力用 governing，应力仍不可用', () => {
  applyEnvelope()
  assert.equal(store.caseTypeOf(), 'envelope')
  const availability = store.stepAvailability()
  assert.equal(availability.kind, 'envelope')
  assert.equal(availability.count, 1)
  assert.match(availability.reason, /逐分量/)
  const envelope = store.activeEnvelope()
  assert.notEqual(envelope, null)
  assert.equal(store.activeCase(), envelope.governing)
  assert.equal(store.activeDisplacements(), envelope.governing.displacements)
  assert.equal(store.hasAvailableResult('deformation'), true)
  assert.equal(store.hasAvailableResult('stress'), false)
  assert.equal(store.hasAvailableResult('frameStress'), false)
  assert.match(store.resultUnavailableReason('stress'), /不提供应力/)
})

test('store：RSA 工况点内力图给 no-force-diagram 原因，而不是「请先求解」', () => {
  applyRsa()
  assert.match(store.resultUnavailableReason('momentV'), /不画带符号内力图/)
  assert.match(store.resultUnavailableReason('axial'), /不画带符号内力图/)
})

test('store：文档工况缺 type 时 caseTypeOf 回退到结果条目 kind', () => {
  resetStore()
  store.document = { loadCases: [{ name: '反应谱' }], loadCombinations: [] }
  const applied = applySolutionPayload({
    dofs: 6,
    cases: { 反应谱: responseSpectrumEntry() },
    combinations: {},
  })
  assert.equal(applied, true)
  assert.equal(store.caseTypeOf(), 'response-spectrum')
})

test('未求解的 RSA 工况不启用「幅值 / 包络」下拉项', () => {
  resetStore()
  store.document = {
    loadCases: [{ name: '反应谱', type: 'response-spectrum' }],
    loadCombinations: [],
  }
  store.caseName = '反应谱'
  const availability = store.stepAvailability()
  assert.equal(availability.kind, 'amplitude')
  assert.equal(availability.count, 0)
  assert.match(availability.reason, /没有反应谱结果/)
  const commands = createModeCommands({ store, report: () => {} })
  assert.deepEqual(commands.options(), [])
  assert.equal(commands.selected(), undefined)
})

test('stepAvailability：RSA 只有幅值一档，含 RSA 组合只有包络一档', () => {
  const rsa = stepAvailability({ caseType: 'response-spectrum' })
  assert.equal(rsa.kind, 'amplitude')
  assert.equal(rsa.count, 1)
  const envelope = stepAvailability({ caseType: 'envelope' })
  assert.equal(envelope.kind, 'envelope')
  assert.equal(envelope.count, 1)
})

/* ───────────────────────────── 统一下拉 ───────────────────────────── */

function commandStore({ caseType, deformationAvailable, calls = [] }) {
  return {
    modal: null,
    buckling: null,
    modeOrder: 1,
    resultStep: 1,
    resultView: 'none',
    solution: {},
    document: {},
    caseName: '当前',
    calls,
    caseTypeOf: () => caseType,
    activeTimeHistory: () => null,
    activeNonlinearSteps: () => null,
    hasAvailableResult: (view) => (view === 'deformation' ? deformationAvailable : true),
    setResultView(view) {
      calls.push(`setResultView:${view}`)
      this.resultView = view
    },
    setResultStep(step) {
      calls.push(`setResultStep:${step}`)
    },
    setModeOrder(order) {
      calls.push(`setModeOrder:${order}`)
    },
    subscribe: () => () => {},
  }
}

test('统一下拉：RSA 有且仅有「幅值 / 包络」一档，不列模态阶次 / 步骤', () => {
  const calls = []
  const store = commandStore({ caseType: 'response-spectrum', deformationAvailable: false, calls })
  const commands = createModeCommands({ store, report: () => {} })
  const options = commands.options()
  assert.deepEqual(options, [
    { value: 'amplitude', label: zh('struct.result.option.spectrumAmplitude') },
  ])
  assert.equal(options[0].label, '幅值 / 包络')
  assert.equal(commands.selected(), 'amplitude')
})

test('统一下拉：选 RSA 幅值不切到缩放变形视图，只说明口径', () => {
  const calls = []
  const reports = []
  const store = commandStore({ caseType: 'response-spectrum', deformationAvailable: false, calls })
  const commands = createModeCommands({ store, report: (message) => reports.push(message) })
  commands.select('amplitude')
  assert.deepEqual(calls, [], '不应调用 setResultView / setStep / setModeOrder')
  assert.match(reports.join('\n'), /正幅值/)
})

test('统一下拉：含 RSA 组合只有一档包络，选择后进入变形视图（governing）', () => {
  const calls = []
  const reports = []
  const store = commandStore({ caseType: 'envelope', deformationAvailable: true, calls })
  const commands = createModeCommands({ store, report: (message) => reports.push(message) })
  assert.deepEqual(commands.options(), [
    { value: 'envelope', label: zh('struct.result.option.envelope') },
  ])
  assert.equal(commands.selected(), 'envelope')
  commands.select('envelope')
  assert.deepEqual(calls, ['setResultView:deformation'])
  assert.match(reports.join('\n'), /逐分量/)
})

/* ───────────────────────────── 应力 / 平衡 ───────────────────────────── */

test('应力命令：RSA 当前结果下不切应力视图，回执原因', () => {
  const calls = []
  const reports = []
  const store = {
    resultView: 'deformation',
    showUndeformed: false,
    frameStressComponent: 'axial',
    deformationScaleMode: 'auto',
    scale: 1,
    frameStressAvailable: true,
    activeResponseSpectrum: () => ({}),
    activeEnvelope: () => null,
    resultUnavailableReason: () => '反应谱不提供应力',
    hasAvailableResult: () => true,
    setResultView: (view) => {
      calls.push(view)
      store.resultView = view
    },
    setFrameStressComponent: () => {},
    setShowUndeformed: () => {},
  }
  const commands = createResultCommands({ store, report: (message) => reports.push(message) })
  const stress = commands.find((command) => command.id === 'struct.result.stress')
  assert.ok(stress)
  assert.equal(stress.run(), '反应谱不提供应力')
  assert.deepEqual(calls, [])
  assert.match(reports.join('\n'), /不提供应力/)
  const vonMises = commands.find((command) => command.id === 'struct.result.frame-stress.von-mises')
  assert.equal(vonMises.run(), '反应谱不提供应力')
  assert.deepEqual(calls, [])
})

test('变形命令：RSA 当前结果下不切缩放变形视图，回执原因', () => {
  const calls = []
  const store = {
    resultView: 'none',
    showUndeformed: false,
    frameStressComponent: 'axial',
    deformationScaleMode: 'auto',
    scale: 1,
    activeResponseSpectrum: () => ({}),
    activeEnvelope: () => null,
    resultUnavailableReason: (view) =>
      view === 'deformation' ? '反应谱工况只有正幅值，不提供带符号变形' : null,
    hasAvailableResult: () => false,
    setResultView: (view) => {
      calls.push(view)
      store.resultView = view
    },
    setShowUndeformed: () => {},
  }
  const commands = createResultCommands({ store, report: () => {} })
  const deformation = commands.find((command) => command.id === 'struct.result.deformation')
  assert.ok(deformation)
  assert.equal(deformation.run(), '反应谱工况只有正幅值，不提供带符号变形')
  assert.deepEqual(calls, [])
})

test('放大 / 着色：RSA 当前结果下禁用并给出正幅值原因', () => {
  const store = {
    resultView: 'deformation',
    showUndeformed: false,
    frameStressComponent: 'axial',
    deformationScaleMode: 'auto',
    scale: 1,
    activeResponseSpectrum: () => ({}),
    activeEnvelope: () => null,
    caseTypeOf: () => 'response-spectrum',
    resultUnavailableReason: (view) =>
      view === 'deformation' ? '反应谱工况只有正幅值，不提供带符号变形' : null,
    hasAvailableResult: () => false,
    setResultView() {},
  }
  const commands = createResultCommands({ store })
  const scale = commands.find((command) => command.id === 'struct.result.scale-mode')
  const contour = commands.find((command) => command.id === 'struct.result.contour')
  assert.ok(scale)
  assert.ok(contour)
  assert.equal(scale.enabled(), false, 'RSA 没有可缩放的协调变形')
  assert.match(scale.disabledReason(), /正幅值/)
  assert.equal(contour.enabled(), false, 'RSA 没有可着色的位移场')
  assert.match(contour.disabledReason(), /正幅值/)
})

test('平衡校核：RSA 与组合包络都显式拒绝，不拿正幅值 / 包络当单一受力状态', () => {
  const solution = {
    dofs: 6,
    cases: { 反应谱: responseSpectrumEntry() },
    combinations: { 包络: envelopeEntry() },
    nodes: [],
  }
  const document = { loadCases: [{ name: '反应谱', type: 'response-spectrum' }] }
  const rsa = balanceCheck({ solution, document, geometry: { nodes: [] }, caseName: '反应谱' })
  assert.match(rsa.problem, /反应谱/)
  assert.match(rsa.problem, /平衡校核/)
  const envelope = balanceCheck({ solution, document, geometry: { nodes: [] }, caseName: '包络' })
  assert.match(envelope.problem, /包络/)
  assert.match(envelope.problem, /平衡校核/)
})
