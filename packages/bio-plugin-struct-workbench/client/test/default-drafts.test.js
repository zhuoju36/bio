/**
 * 定义类对话框的“新建即合法”默认草稿：唯一命名、合法默认值、切换不覆盖手改值。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '../i18n.js'
import { uniqueDefinitionName } from '../definition-defaults.js'
import {
  applyMaterialKindDefaults,
  newMaterialDraft,
  newSectionDraft,
  validateMaterialDraft,
  validateSectionDraft,
} from '../definitions-model.js'
import { newLinkPropertyDraft, validateLinkPropertyDraft } from '../link-property-model.js'
import {
  newTimeFunctionDraft,
  timeFunctionDraftErrors,
} from '../time-function-dialog.js'
import {
  newResponseSpectrumDraft,
  responseSpectrumDraftErrors,
} from '../response-spectrum-dialog.js'
import {
  massSourceDraftErrors,
  newMassSourceDraft,
} from '../mass-source-dialog.js'
import { caseDraftErrors, newCaseDraft } from '../case-dialog.js'
import {
  combinationDraftErrors,
  newCombinationDraft,
} from '../combination-dialog.js'

setLocale('zh-CN')

const MATERIALS = [
  { id: 'm1', name: '混凝土 C30', kind: 'concrete' },
  { id: 'm2', name: '钢材 Q355', kind: 'steel' },
  { id: 'm3', name: '钢筋 HRB400', kind: 'rebar' },
]
const NAMES = (prefix, count = 1) =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`)
const DOCUMENT = {
  materials: MATERIALS,
  patterns: [{ name: '恒载样式', id: 1, kind: 'dead', loads: [] }],
  loadCases: [
    { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' }, loads: [] },
  ],
  loadCombinations: [{ name: '基本组合', kind: 'envelope', factors: {} }],
  massSources: [],
  timeFunctions: [],
  responseSpectra: [],
}

test('默认名称：从 1 开始避开已有名称，不改变已有定义', () => {
  assert.equal(uniqueDefinitionName('材料', []), '材料 1')
  assert.equal(uniqueDefinitionName('材料', ['材料 1', '材料 3']), '材料 2')
  assert.equal(uniqueDefinitionName(' 材料 ', [' 材料 1 ']), '材料 2')
})

test('材料默认值：各常用种类直接通过校验，切换种类只更新未手改的默认字段', () => {
  for (const kind of ['concrete', 'steel', 'rebar', 'aluminum', 'timber', 'other']) {
    const draft = newMaterialDraft(kind, { existingNames: NAMES('材料', 1) })
    assert.equal(draft.name, '材料 2')
    assert.deepEqual(validateMaterialDraft(draft).errors, [], kind)
  }

  const draft = newMaterialDraft('concrete')
  draft.E = '31'
  applyMaterialKindDefaults(draft, 'concrete', 'steel')
  assert.equal(draft.grade, 'Q355', '未手改的牌号跟随新种类')
  assert.equal(draft.nu, '0.3')
  assert.equal(draft.density, '78.5')
  assert.equal(draft.E, '31', '手改 E 不被覆盖')
})

test('截面默认值：预选兼容材料、默认厚度/面积，并在有材料时通过校验', () => {
  const frame = newSectionDraft('frame', { materials: MATERIALS })
  assert.equal(frame.parts[0].materialId, 'm1')
  assert.equal(validateSectionDraft(frame, { materials: MATERIALS }).errors.length, 0)

  const surface = newSectionDraft('surface', { materials: MATERIALS })
  assert.equal(surface.materialId, 'm1')
  assert.equal(surface.thickness, '200')
  assert.equal(validateSectionDraft(surface, { materials: MATERIALS }).errors.length, 0)

  const cable = newSectionDraft('cable', { materials: MATERIALS })
  assert.equal(cable.materialId, 'm2')
  assert.equal(cable.areaMm2, '1500')
  assert.equal(validateSectionDraft(cable, { materials: MATERIALS }).errors.length, 0)

  const solid = newSectionDraft('solid', { materials: MATERIALS })
  assert.equal(solid.materialId, 'm1')
  assert.equal(validateSectionDraft(solid, { materials: MATERIALS }).errors.length, 0)

  const src = newSectionDraft('frame', { materials: MATERIALS, template: 'SRC' })
  assert.equal(src.parts[0].materialId, 'm1')
  assert.equal(src.parts[1].materialId, 'm2')
  assert.equal(src.parts[2].materialId, 'm3')
  assert.equal(validateSectionDraft(src, { materials: MATERIALS }).errors.length, 0)
})

test('连接属性默认值：唯一名称 + 刚性模板，直接通过校验', () => {
  const draft = newLinkPropertyDraft({ existingNames: ['连接属性 1'] })
  assert.equal(draft.name, '连接属性 2')
  assert.deepEqual(validateLinkPropertyDraft(draft).errors, [])
  assert.equal(draft.directions.U1.fixed, true)
  assert.equal(draft.directions.R3.fixed, true)
})

test('时程函数/反应谱/质量源默认值：名称唯一，默认数据合法', () => {
  const timeFunction = newTimeFunctionDraft({ existingNames: ['时程函数 1'] })
  assert.equal(timeFunction.name, '时程函数 2')
  assert.deepEqual(timeFunctionDraftErrors(timeFunction), [])

  const spectrum = newResponseSpectrumDraft({
    existingNames: ['反应谱 1'],
  })
  assert.equal(spectrum.name, '反应谱 2')
  assert.deepEqual(responseSpectrumDraftErrors(spectrum), [])

  const massSource = newMassSourceDraft({ existingNames: ['质量源 1'] })
  assert.equal(massSource.name, '质量源 2')
  assert.deepEqual(
    massSourceDraftErrors(massSource, {
      massSources: DOCUMENT.massSources,
      patterns: DOCUMENT.patterns,
      members: [],
    }),
    [],
  )
})

test('工况/组合默认值：唯一名称并引用首条兼容样式/工况，直接通过校验', () => {
  const loadCase = newCaseDraft(DOCUMENT, {})
  assert.equal(loadCase.name, '荷载工况 1')
  assert.deepEqual(loadCase.loads, [{ pattern: '恒载样式', factor: '1' }])
  assert.deepEqual(caseDraftErrors(loadCase, DOCUMENT), [])

  const combination = newCombinationDraft(DOCUMENT)
  assert.equal(combination.name, '荷载组合 1')
  assert.equal(combination.kind, 'linear-add')
  assert.deepEqual(combination.factors, [{ caseName: '恒载', factor: '1' }])
  assert.deepEqual(combinationDraftErrors(combination, DOCUMENT), [])

  const repeatedCase = newCaseDraft(
    {
      ...DOCUMENT,
      loadCases: [...DOCUMENT.loadCases, { name: '荷载工况 1', type: 'linear-static' }],
    },
    {},
  )
  assert.equal(repeatedCase.name, '荷载工况 2')
})

test('缺少材料/样式等前置条件时不伪造引用，校验仍保持严格', () => {
  const section = newSectionDraft('frame', { materials: [] })
  assert.equal(section.parts[0].materialId, '')
  assert.ok(validateSectionDraft(section, { materials: [] }).errors.length > 0)

  const loadCase = newCaseDraft({ patterns: [], loadCases: [] }, {})
  assert.deepEqual(loadCase.loads, [])
  assert.ok(caseDraftErrors(loadCase, { patterns: [], loadCases: [] }).length > 0)
  assert.deepEqual(
    newLinkPropertyDraft().directions.U1.fixed,
    true,
    '连接属性不依赖外部清单，始终有合法默认模板',
  )
})
