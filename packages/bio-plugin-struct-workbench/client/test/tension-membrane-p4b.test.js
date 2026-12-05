/**
 * P4-B 张拉膜（tension-membrane）UI **数据层**：截面预张应变草稿 / 校验、
 * 面行为选项、结果表的面内膜力 Nx / Ny / Nxy（含松弛标记）。
 *
 * 只测纯函数（不挂 DOM）：对话框 / 属性面板 / 结果表只是消费这些结果。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  blankSectionDraft,
  sectionDraftOf,
  validateSectionDraft,
} from '../definitions-model.js'
import { SURFACE_BEHAVIOR_LABELS, elementTypeLabel, memberKindLabel } from '../labels.js'
import {
  RESULT_COMPONENTS,
  componentExtremesReport,
  componentKind,
  componentUnitSymbol,
} from '../results-components.js'

const MEMBRANE_MATERIAL = {
  id: 'mat-1',
  name: 'PVC 膜材',
  kind: 'other',
  elastic: { E: 1.0e6, nu: 0.3, density: 12 },
}

const MEMBRANE_SECTION = {
  id: 'sec-1',
  name: '张拉膜 t=1mm',
  family: 'surface',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'other',
      materialId: 'mat-1',
      shape: 'rect',
      width: 0.001,
      height: 0.001,
    },
  ],
  thickness: 0.001,
  prestrainX: -0.01,
  prestrainY: -0.01,
}

test('面截面草稿：包含预张应变字段（留空 = 不写键 = 0）', () => {
  const draft = blankSectionDraft('surface')
  assert.equal(draft.prestrainX, '')
  assert.equal(draft.prestrainY, '')
  // 预张应变只属于面截面；框架 / 索 / 体块草稿没有这两个键。
  assert.equal(blankSectionDraft('frame').prestrainX, undefined)
  assert.equal(blankSectionDraft('cable').prestrainX, undefined)
  assert.equal(blankSectionDraft('solid').prestrainX, undefined)
})

test('面截面草稿：预张应变写入 values（负值 = 预张），零值不写键', () => {
  const ok = validateSectionDraft(
    {
      name: '膜',
      category: 'surface',
      template: 'rect',
      materialId: 'mat-1',
      thickness: '1',
      prestrainX: '-0.01',
      prestrainY: '-0.01',
    },
    { materials: [MEMBRANE_MATERIAL], sections: [], category: 'surface' },
  )
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.values.family, 'surface')
  assert.equal(ok.values.prestrainX, -0.01)
  assert.equal(ok.values.prestrainY, -0.01)
  assert.ok(ok.preview.ok)
  assert.ok(
    ok.preview.rows.some((row) => row.key === 'prestrain'),
    '预览必须显示预张应变',
  )

  const zero = validateSectionDraft(
    {
      name: '膜',
      category: 'surface',
      template: 'rect',
      materialId: 'mat-1',
      thickness: '1',
      prestrainX: '',
      prestrainY: '0',
    },
    { materials: [MEMBRANE_MATERIAL], sections: [], category: 'surface' },
  )
  assert.deepEqual(zero.errors, [])
  assert.equal(Object.hasOwn(zero.values, 'prestrainX'), false, '空值不写键')
  assert.equal(Object.hasOwn(zero.values, 'prestrainY'), false, '零值不写键')
})

test('面截面草稿：预张应变必须有限且 > −1', () => {
  for (const bad of ['abc', '-1', '-2']) {
    const result = validateSectionDraft(
      {
        name: '膜',
        category: 'surface',
        template: 'rect',
        materialId: 'mat-1',
        thickness: '1',
        prestrainX: bad,
      },
      { materials: [MEMBRANE_MATERIAL], sections: [], category: 'surface' },
    )
    assert.ok(
      result.errors.some((error) => error.field === 'prestrainX'),
      `预张应变 ${bad} 必须报错`,
    )
  }
})

test('面截面 → 草稿：读回预张应变（渲染层据此填输入框）', () => {
  const draft = sectionDraftOf(MEMBRANE_SECTION, 'surface')
  assert.equal(Number(draft.prestrainX), -0.01)
  assert.equal(Number(draft.prestrainY), -0.01)
  // 没有预张力的截面：显示空（= 0），不把 0 塞成文本。
  const plain = sectionDraftOf({ ...MEMBRANE_SECTION, prestrainX: undefined, prestrainY: undefined }, 'surface')
  assert.equal(plain.prestrainX, '')
  assert.equal(plain.prestrainY, '')
})

test('面行为：标签表收录 tension-membrane', () => {
  assert.equal(SURFACE_BEHAVIOR_LABELS['tension-membrane'], 'workbench.surfaceBehavior.tension-membrane')
})

test('树 / 表格：张拉膜标注「张拉膜（只拉）」并给出 tension-membrane4', () => {
  // 文档层成员：4 个 joint + behavior。标签层只做展示，不读截面。
  const member = {
    id: 1,
    kind: 'surface',
    joints: [1, 2, 3, 4],
    surface: { behavior: 'tension-membrane' },
  }
  assert.equal(elementTypeLabel(member), 'tension-membrane4')
  assert.match(memberKindLabel(member), /张拉膜/)
})

test('结果分量：Nx / Ny / Nxy 是 N/m（单位宽度膜力），不是端力元组', () => {
  for (const component of ['Nx', 'Ny', 'Nxy']) {
    assert.ok(RESULT_COMPONENTS.includes(component))
    assert.equal(componentUnitSymbol(component), 'kN/m')
    assert.equal(componentKind(component), 'forcePerLength')
  }
})

const memberToElements = new Map([
  [1, [11]],
  [2, [12]],
])

function membraneCase() {
  return {
    tensionMembraneForces: [
      { element: 11, nx: 120e3, ny: 118e3, nxy: 2e3, slack: false },
      { element: 12, nx: 0, ny: 0, nxy: 0, slack: true },
    ],
  }
}

test('结果：面内膜力按单元取极值，松弛单元带 slack 标记', () => {
  const report = componentExtremesReport(membraneCase(), memberToElements, 'Nx')
  assert.equal(report.problem, null)
  assert.equal(report.rows.length, 2)
  const top = report.rows[0]
  assert.equal(top.component, 'Nx')
  assert.equal(top.memberId, 1)
  assert.equal(top.elementId, 11)
  assert.equal(top.end, null, '膜力是元素级结果，没有端')
  assert.equal(top.value, 120e3)
  assert.equal(top.slack, false)

  const slack = report.rows[1]
  assert.equal(slack.memberId, 2)
  assert.equal(slack.value, 0)
  assert.equal(slack.slack, true, '松弛必须显式标记（不把 0 当"内力很小"）')
})

test('结果：Ny / Nxy 读各自的字段', () => {
  const ny = componentExtremesReport(membraneCase(), memberToElements, 'Ny')
  assert.equal(ny.rows[0].value, 118e3)
  const nxy = componentExtremesReport(membraneCase(), memberToElements, 'Nxy')
  assert.equal(nxy.rows[0].value, 2e3)
})

test('结果：没有张拉膜结果表时给可读原因（不显示 0）', () => {
  const report = componentExtremesReport(
    { localEndForces: { values: [], offsets: [0], elementIds: [] } },
    memberToElements,
    'Nx',
  )
  assert.deepEqual(report.rows, [])
  assert.match(String(report.problem), /张拉膜/)
})
