import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  documentV8FromCoordinates,
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  analysisOptionsOf,
  hashAnalysisModel,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  ResponseSpectrumCaseSpec,
  ResponseSpectrumDef,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModelV8 } from './derive.ts'
import { StructModelStore } from './store.ts'
import { rectFrameSection, materialOf } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

/**
 * 命名反应谱库在 **store 写入口 / 派生层** 的契约（P315）。
 *
 * 这里钉住四件事：
 *  - CRUD 可撤销、改名不改 `spectrumId`（工况按 id 引用）；
 *  - 被工况引用的谱不能删（拒绝并点名工况）；
 *  - 派生把 `spectrumId` 解析成内联点列；换谱点列会改变 `inputHash`；
 *  - 缺失的 `spectrumId` 在打开 / 派生时**显式失败**，不静默空谱。
 */

function baseDocumentV6(): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '反应谱库夹具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 'sec-2',
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    frameSections: [rectFrameSection('sec-2', '柱 400×400', 'mat-3', 0.4, 0.4)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 })],
    groups: [],
    supports: [{ id: 4, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

const MODAL: DocumentLoadCase = {
  name: '模态',
  type: 'modal',
  spec: { type: 'modal', numModes: 5, massSource: 'dead', method: 'eigen' },
}

function spectrumCase(spectrumId: number): DocumentLoadCase {
  return {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'srss',
      damping: 0.05,
      spectrumId,
    } as ResponseSpectrumCaseSpec,
  }
}

function spectrumDefinition(): Omit<ResponseSpectrumDef, 'id'> {
  return {
    name: '规范谱',
    points: [
      { period: 0.1, value: 2 },
      { period: 1, value: 0.5 },
    ],
    damping: 0.05,
    unit: 'm/s²',
  }
}

/** v7 夹具：构造器直接产 joints，不再走打开迁移。 */
function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

test('store：谱 CRUD 可撤销；改名后 spectrumId 不变；被工况引用不可删', () => {
  const store = StructModelStore.from(baseDocument())
  const id = store.addResponseSpectrum(spectrumDefinition())
  assert.equal(store.responseSpectra().length, 1)
  assert.equal(store.getResponseSpectrum(id)?.name, '规范谱')

  store.addCase(MODAL)
  store.addCase(spectrumCase(id))
  assert.throws(() => store.removeResponseSpectrum(id), /仍被 1 个工况引用/)
  assert.throws(() => store.removeResponseSpectrum(id), /反应谱/)

  // 改名安全：工况按 id 引用，改名后引用不悬空。
  store.updateResponseSpectrum(id, { ...spectrumDefinition(), name: '改名后的谱' })
  assert.equal(store.getResponseSpectrum(id)?.name, '改名后的谱')
  const renamedCase = store.documentV8().loadCases[1]
  if (renamedCase?.type !== 'response-spectrum') throw new Error('用例夹具应保持 response-spectrum')
  assert.equal(renamedCase.spec.spectrumId, id)

  // 撤销改名 / 新建都可恢复。
  store.undo()
  assert.equal(store.getResponseSpectrum(id)?.name, '规范谱')
  store.undo()
  store.undo()
  store.undo()
  assert.equal(store.responseSpectra().length, 0)
})

test('store：点列 / 阻尼 / 单位 / 重名在入口显式拒绝（与文档校验同一份规则）', () => {
  const store = StructModelStore.from(baseDocument())
  const id = store.addResponseSpectrum(spectrumDefinition())
  assert.throws(
    () => store.addResponseSpectrum({ ...spectrumDefinition(), name: '规范谱' }),
    /已存在/,
  )
  assert.throws(
    () => store.addResponseSpectrum({ ...spectrumDefinition(), name: '坏点列', points: [{ period: 1, value: 1 }, { period: 0.5, value: 2 }] }),
    /period-order/,
  )
  assert.throws(
    () => store.updateResponseSpectrum(id, { ...spectrumDefinition(), damping: 1 }),
    /damping/,
  )
  assert.throws(
    () => store.updateResponseSpectrum(id, { ...spectrumDefinition(), unit: 'N' as never }),
    /unit/,
  )
})

test('派生：spectrumId 解析成内联点列；换谱点列改变 inputHash；缺失显式失败', () => {
  const store = StructModelStore.from(baseDocument())
  const id = store.addResponseSpectrum(spectrumDefinition())
  store.addCase(MODAL)
  store.addCase(spectrumCase(id))

  const first = deriveAnalysisModelV8(store.documentV8())
  const options = analysisOptionsOf(
    first.model.cases!.find((item) => item.type === 'response-spectrum')!,
    first.model.cases,
  )
  assert.equal(
    options.numModes,
    5,
    'maxModes 缺省时沿用引用模态工况的 numModes（不能落回 DEFAULT_MODAL_COUNT=10）',
  )
  assert.equal(options.responseSpectrum?.directions?.[0]?.spectrum.kind, 'acceleration')
  assert.deepEqual(options.responseSpectrum?.directions?.[0]?.spectrum.points, [
    { period: 0.1, value: 2 },
    { period: 1, value: 0.5 },
  ])
  const firstHash = hashAnalysisModel(first.model)

  store.updateResponseSpectrum(id, {
    ...spectrumDefinition(),
    points: [
      { period: 0.1, value: 4 },
      { period: 1, value: 1 },
    ],
  })
  const second = deriveAnalysisModelV8(store.documentV8())
  assert.notEqual(hashAnalysisModel(second.model), firstHash)

  // 缺失谱：打开就被文档校验拒绝（不是等求解才失败）。
  const dangling = documentV8FromCoordinates({
    ...baseDocumentV6(),
    loadCases: [MODAL, spectrumCase(999)],
  }).document
  assert.throws(() => StructModelStore.from(dangling), /case-spectrum-not-found/)
})

test('派生：反应谱 maxModes 缺省沿用 modalCase.numModes；显式 maxModes 不注入 numModes', () => {
  const store = StructModelStore.from(baseDocument())
  const id = store.addResponseSpectrum(spectrumDefinition())
  store.addCase({
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 20, massSource: 'dead', method: 'eigen' },
  })
  store.addCase(spectrumCase(id))

  const derived = deriveAnalysisModelV8(store.documentV8())
  const responseCase = derived.model.cases?.find((item) => item.type === 'response-spectrum')
  assert.ok(responseCase, '派生结果里应有反应谱工况')
  assert.equal(
    analysisOptionsOf(responseCase, derived.model.cases).numModes,
    20,
    '引用 20 阶模态、maxModes 缺省 → 反应谱请求 20 阶',
  )

  const baseCase = spectrumCase(id)
  if (baseCase.type !== 'response-spectrum') throw new Error('夹具应为 response-spectrum')
  store.addCase({
    name: '反应谱限阶',
    type: 'response-spectrum',
    spec: { ...baseCase.spec, maxModes: 5 },
  })
  const limited = deriveAnalysisModelV8(store.documentV8())
  const limitedCase = limited.model.cases?.find(
    (item) => item.type === 'response-spectrum' && item.name === '反应谱限阶',
  )
  assert.ok(limitedCase, '派生结果里应有显式 maxModes 的反应谱工况')
  const options = analysisOptionsOf(limitedCase, limited.model.cases)
  assert.equal(options.numModes, undefined, '显式 maxModes 时不再注入 numModes，避免阶数冲突警告')
  assert.equal(options.responseSpectrum?.maxModes, 5)
})

test('B-06 派生：模态收敛参数进入 IR，反应谱继承，并改变 inputHash', () => {
  const withOptions = StructModelStore.from(baseDocument())
  const id = withOptions.addResponseSpectrum(spectrumDefinition())
  withOptions.addCase({
    ...MODAL,
    spec: {
      ...MODAL.spec,
      tolerance: 1e-7,
      maxIter: 250,
      subspaceExtra: 12,
    },
  } as DocumentLoadCase)
  withOptions.addCase(spectrumCase(id))
  const derived = deriveAnalysisModelV8(withOptions.documentV8())

  const modalCase = derived.model.cases?.find((item) => item.type === 'modal')
  assert.ok(modalCase, '派生 IR 应保留模态工况')
  const modalSpec = modalCase.spec as {
    tolerance?: number
    maxIter?: number
    subspaceExtra?: number
  }
  assert.equal(modalSpec.tolerance, 1e-7, '派生不能丢掉文档里的模态 tolerance')
  assert.equal(modalSpec.maxIter, 250)
  assert.equal(modalSpec.subspaceExtra, 12)
  assert.deepEqual(analysisOptionsOf(modalCase).modal, {
    tolerance: 1e-7,
    maxIter: 250,
    subspaceExtra: 12,
  })

  const responseCase = derived.model.cases?.find(
    (item) => item.type === 'response-spectrum',
  )
  assert.ok(responseCase, '派生 IR 应保留反应谱工况')
  assert.deepEqual(analysisOptionsOf(responseCase, derived.model.cases).modal, {
    tolerance: 1e-7,
    maxIter: 250,
    subspaceExtra: 12,
  })

  const base = StructModelStore.from(baseDocument())
  const baseId = base.addResponseSpectrum(spectrumDefinition())
  base.addCase(MODAL)
  base.addCase(spectrumCase(baseId))
  const baseDerived = deriveAnalysisModelV8(base.documentV8())
  assert.notEqual(
    hashAnalysisModel(baseDerived.model),
    hashAnalysisModel(derived.model),
    '文档层模态收敛参数必须改变派生 IR 的 inputHash',
  )
})
