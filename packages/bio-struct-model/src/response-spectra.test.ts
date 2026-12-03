import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  documentV7FromV6Shape,
  CONVENTIONS,
  FORMAT_VERSION,
  analysisOptionsOf,
  hashAnalysisModel,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  ProjectDocument,
  ResponseSpectrumCaseSpec,
  ResponseSpectrumDef,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel, deriveAnalysisModelV7 } from './derive.ts'
import { StructModelStore } from './store.ts'

/**
 * 命名反应谱库在 **store 写入口 / 派生层** 的契约（P315）。
 *
 * 这里钉住四件事：
 *  - CRUD 可撤销、改名不改 `spectrumId`（工况按 id 引用）；
 *  - 被工况引用的谱不能删（拒绝并点名工况）；
 *  - 派生把 `spectrumId` 解析成内联点列；换谱点列会改变 `inputHash`；
 *  - 缺失的 `spectrumId` 在打开 / 派生时**显式失败**，不静默空谱。
 */

function baseDocumentV6(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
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
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    frameSections: [{ id: 2, name: '柱 400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } }],
    surfaceSections: [],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }],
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
function baseDocument(): ProjectDocumentV7 {
  return documentV7FromV6Shape(baseDocumentV6()).document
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
  const renamedCase = store.documentV7().loadCases[1]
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

  const first = deriveAnalysisModelV7(store.documentV7())
  const options = analysisOptionsOf(first.model.cases!.find((item) => item.type === 'response-spectrum')!)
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
  const second = deriveAnalysisModelV7(store.documentV7())
  assert.notEqual(hashAnalysisModel(second.model), firstHash)

  // 缺失谱：打开就被文档校验拒绝（不是等求解才失败）。
  const dangling = { ...baseDocumentV6(), loadCases: [MODAL, spectrumCase(999)] }
  assert.throws(() => StructModelStore.from(dangling), /case-spectrum-not-found/)
})

test('打开：legacy 内联谱被迁移成命名谱，派生结果与迁移前一致', () => {
  const direct: ProjectDocument = {
    ...baseDocumentV6(),
    loadCases: [
    MODAL,
    {
      name: '旧反应谱',
      type: 'response-spectrum',
      spec: {
        type: 'response-spectrum',
        modalCase: '模态',
        combination: 'srss',
        damping: 0.05,
        spectrum: {
          kind: 'inline',
          valueKind: 'acceleration',
          points: [
            { period: 0.1, value: 2 },
            { period: 1, value: 0.5 },
          ],
        },
      },
    },
    ],
  }
  const directHash = hashAnalysisModel(deriveAnalysisModel(direct).model)

  const opened = StructModelStore.open(direct)
  assert.ok(opened.issues.some((issue) => issue.code === 'document-migrated'))
  const migrated = opened.store.documentV7()
  assert.equal(migrated.responseSpectra?.length, 1)
  const migratedCase = migrated.loadCases[1]
  if (migratedCase?.type !== 'response-spectrum') {
    throw new Error('迁移后的工况类型变了；用例夹具应保持 response-spectrum')
  }
  assert.equal(migratedCase.spec.spectrum, undefined)
  assert.equal(migratedCase.spec.spectrumId, migrated.responseSpectra?.[0]?.id)
  assert.equal(hashAnalysisModel(opened.store.derive().model), directHash)
})
