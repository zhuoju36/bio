/**
 * 面截面（v8：`family:'surface'`，单 rect/circle part + thickness）在界面上的
 * 可读 / 可编辑入口。
 *
 * 锁的是决策点：
 *  - `sectionLabel` 三族：框架 `300×600 · C30`、面 `t=150 mm · C30`、体块 `体块 · C30`；
 *  - 模型树「面截面」组用同一标签，面截面行同样可选中 / 过滤；
 *  - 属性面板面构件有厚度行；厚度属于截面定义，可就地编辑（写 v8 parts）；
 *  - 面构件引用框架截面时给出去定义对话框改的原因。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  SECTION_KIND_OPTIONS,
  blankSectionDraft,
  sectionDraftOf,
  surfaceSectionAutoName,
  validateSectionDraft,
} from '../definitions-model.js'
import {
  isSurfaceSectionDefinition,
  sectionDefinitionLabel,
  sectionLabel,
  surfaceSectionLabel,
  surfaceSectionThickness,
} from '../labels.js'
import { buildModelTree } from '../model-tree.js'
import {
  buildProperties,
  buildSurfaceThicknessEdit,
  renderProperties,
} from '../properties.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

const MATERIALS = [
  { id: 'mat-20', name: 'C30', kind: 'concrete', elastic: { E: 30000000, nu: 0.2, density: 25 } },
]

const SURFACE_SECTION = {
  id: 'sec-60',
  name: '面 150',
  family: 'surface',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-20', shape: 'rect', width: 0.15, height: 0.15 }],
  thickness: 0.15,
}

function surfaceDocument(overrides = {}) {
  const base = sampleDocument()
  const section = overrides.section ?? SURFACE_SECTION
  return {
    ...base,
    surfaceSections: overrides.frameSection === true ? [] : [section],
    frameSections:
      overrides.frameSection === true ? [...base.frameSections, section] : base.frameSections,
    materials: base.materials,
    members: [
      ...base.members,
      {
        id: 60,
        kind: 'surface',
        name: 'S1',
        sectionId: section.id,
        joints: [1, 2, 3, 4],
      },
    ],
  }
}

/* ─────────────────────────── sectionLabel ─────────────────────────── */

test('sectionLabel：三族标签（框架 / 面 / 体块）', () => {
  const document = surfaceDocument()
  assert.equal(sectionLabel(document, { sectionId: 'sec-10', kind: 'frame' }), '300×600 · C30')
  assert.equal(sectionDefinitionLabel(document, 'sec-10', 'frame'), '300×600 · C30')
  assert.equal(sectionLabel(document, { sectionId: 'sec-60', kind: 'surface' }), 't=150 mm · C30')
  assert.equal(sectionDefinitionLabel(document, 'sec-60', 'surface'), 't=150 mm · C30')
  assert.equal(sectionLabel(document, {}), t('workbench.unspecified'))
  assert.equal(sectionLabel(document, { sectionId: 'sec-999', kind: 'surface' }), '#sec-999（不在文档中）')
})

test('sectionLabel：面截面自动名不重复；自定义名保留', () => {
  assert.equal(surfaceSectionLabel({ ...SURFACE_SECTION, name: '面 150' }), 't=150 mm')
  assert.equal(surfaceSectionLabel({ ...SURFACE_SECTION, name: '屋面 150' }), '屋面 150 · t=150 mm')
  assert.equal(surfaceSectionLabel({ ...SURFACE_SECTION, name: '面 150', thickness: undefined, parts: [] }, undefined), '面 150 · t=—')
  assert.equal(surfaceSectionThickness(SURFACE_SECTION), 0.15)
  assert.equal(isSurfaceSectionDefinition(SURFACE_SECTION), true)
  assert.equal(isSurfaceSectionDefinition({ family: 'frame' }), false)
})

/* ───────────────────── 定义对话框的数据层 ───────────────────── */

test('截面类别：四个入口（框架 / 面 / 体块 / 索）', () => {
  assert.deepEqual(
    SECTION_KIND_OPTIONS.map((item) => item.value),
    ['frame', 'surface', 'solid', 'cable'],
  )
  assert.deepEqual(blankSectionDraft('surface'), {
    name: '',
    category: 'surface',
    template: 'rect',
    materialId: '',
    thickness: '',
    // P4-B 张拉膜预张力（无应力应变，留空 = 0）：只属于面截面草稿。
    prestrainX: '',
    prestrainY: '',
  })
  const draft = sectionDraftOf(SURFACE_SECTION, 'surface')
  assert.equal(draft.category, 'surface')
  assert.equal(draft.template, 'rect')
  assert.equal(draft.materialId, 'mat-20')
  assert.equal(draft.thickness, '150')
})

test('面截面校验：单 rect part，厚度（mm）→ 米；请求体是 v8 surface', () => {
  const missing = validateSectionDraft({
    name: '板',
    category: 'surface',
    template: 'rect',
    materialId: 'mat-20',
    thickness: '',
  }, { materials: MATERIALS })
  assert.equal(missing.values, undefined)
  assert.ok(missing.errors.some((error) => error.field === 'thickness' && /必填/.test(error.message)))

  const zero = validateSectionDraft({
    name: '板',
    category: 'surface',
    template: 'rect',
    materialId: 'mat-20',
    thickness: '0',
  }, { materials: MATERIALS })
  assert.ok(zero.errors.some((error) => /必须为正/.test(error.message)))

  const ok = validateSectionDraft({
    name: '板 150',
    category: 'surface',
    template: 'rect',
    materialId: 'mat-20',
    thickness: '150',
  }, { materials: MATERIALS })
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.values.family, 'surface')
  assert.equal(ok.values.thickness, 0.15)
  assert.deepEqual(ok.values.parts[0], {
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-20',
    shape: 'rect',
    width: 0.15,
    height: 0.15,
  })
  assert.equal(surfaceSectionAutoName(200), '面 200')
})

/* ─────────────────────── 模型树 ─────────────────────── */

test('模型树：框架 / 面截面两组各自标签，不串类', () => {
  const document = surfaceDocument()
  const model = buildModelTree({
    document,
    definitionsUsage: {
      frameSections: { 'sec-10': 3, 'sec-11': 1 },
      surfaceSections: { 'sec-60': 1 },
      solidSections: {},
      materials: { 'mat-20': 5 },
    },
  })
  const frameGroup = model.groups.find((group) => group.key === 'frame-sections')
  const surfaceGroup = model.groups.find((group) => group.key === 'surface-sections')
  assert.ok(frameGroup && surfaceGroup)
  const surfaceLabels = surfaceGroup.items.map((item) => item.label)
  assert.ok(surfaceLabels.includes('t=150 mm · C30'), surfaceLabels.join(' / '))
  assert.equal(frameGroup.items.map((item) => item.label).includes('t=150 mm · C30'), false)
})

/* ───────────────────────── 属性面板 ───────────────────────── */

test('属性面板：面构件厚度行（mm）+ 可编辑数据（v8 part 形状 / 材料）', () => {
  const document = surfaceDocument()
  const view = { document, selection: { kind: 'member', id: 60 } }
  const properties = buildProperties(view)
  const thicknessRow = properties.rows.find((item) => item.label === t('workbench.properties.thickness'))
  assert.ok(thicknessRow)
  assert.equal(thicknessRow.value, '150 mm')
  const edit = buildSurfaceThicknessEdit(view, document.members.at(-1), document.surfaceSections[0])
  assert.equal(edit.sectionId, 'sec-60')
  assert.equal(edit.partShape, 'rect')
  assert.equal(edit.materialId, 'mat-20')
  assert.equal(edit.value, 0.15)
  assert.equal(edit.editable, true)
})

test('属性面板：面构件引用框架截面 → 厚度 —，给出改定义的原因', () => {
  const document = surfaceDocument({
    section: { ...SURFACE_SECTION, family: 'frame' },
    frameSection: true,
  })
  const view = { document, selection: { kind: 'member', id: 60 } }
  const edit = buildSurfaceThicknessEdit(view, document.members.at(-1), document.frameSections.at(-1))
  assert.equal(edit.editable, false)
  assert.match(edit.reason, /框架截面|面截面/u)
  const properties = buildProperties(view)
  assert.equal(
    properties.rows.find((item) => item.label === t('workbench.properties.thickness')).value,
    '—',
  )
})

test('属性面板渲染：厚度只读，没有输入框', () => {
  const document = surfaceDocument()
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 60 } }),
    createStubDocument(),
  )
  assert.equal(findByClass(root, 'bio-properties-surface-thickness').length, 0)
  assert.equal(findByClass(root, 'bio-surface-thickness-input').length, 0)
})
