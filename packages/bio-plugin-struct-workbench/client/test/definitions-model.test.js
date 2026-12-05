/**
 * 定义对话框**纯函数层**的测试（v8：材料对象 + 截面 parts）。
 *
 * 数值对拍用 `@building-in-one/bio-struct-analysis` 的**真注册表**：预览里的
 * A / I / J 与派生用的是同一份形状公式，不是测试里再抄一遍。
 *
 * 单位口径是本文件的主要断言点：界面 E 用 GPa、存储 kPa；density 界面/存储
 * 都是 kN/m³；design 界面 MPa、存储 kPa。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DESIGN_FIELDS,
  E_GPA_TO_KPA,
  FRAME_TEMPLATES,
  MATERIAL_KIND_OPTIONS,
  PART_SHAPE_FIELDS,
  STRESS_MPA_TO_KPA,
  blankMaterialDraft,
  blankSectionDraft,
  copyMaterialDraft,
  copySectionDraft,
  definitionRowLabel,
  designFieldKeysOfKind,
  draftWithTemplate,
  formatSectionValue,
  libraryChoices,
  materialDraftOf,
  parseLibraryChoice,
  sectionDraftOf,
  templateOf,
  usageCount,
  validateMaterialDraft,
  validateSectionDraft,
} from '../definitions-model.js'
import { setSectionShapeSpecs } from '../section-shape-registry.js'

const analysis = await import('@building-in-one/bio-struct-analysis')
setSectionShapeSpecs(analysis.createBuiltinSectionShapeRegistry().list())

const C30 = {
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  grade: 'C30',
  elastic: { E: 30000, nu: 0.2, density: 25, alpha: 1e-5 },
  design: { fc: 20100 },
}
const Q355 = {
  id: 'mat-2',
  name: 'Q355',
  kind: 'steel',
  grade: 'Q355',
  elastic: { E: 206000000, nu: 0.3, density: 78.5 },
  design: { fy: 355000 },
}
const MATERIALS = [C30, Q355]

/* ─────────────────────────── 材料 ─────────────────────────── */

test('材料种类：v8 五种（混凝土 / 钢 / 钢筋 / 铝 / 其它）', () => {
  assert.deepEqual(
    MATERIAL_KIND_OPTIONS.map((item) => item.value),
    ['concrete', 'steel', 'rebar', 'aluminum', 'other'],
  )
})

test('材料草稿：v8 字段 E kPa→GPa、design kPa→MPa；kind 决定显示哪些设计强度', () => {
  const draft = materialDraftOf({
    ...C30,
    elastic: { E: 3e7, nu: 0.2, density: 25, alpha: 1e-5 },
    design: { fc: 20100, ft: 2010 },
  })
  assert.equal(draft.E, '30')
  assert.equal(draft.density, '25')
  assert.equal(draft.alpha, '1e-5')
  assert.equal(draft.fc, '20.1')
  assert.equal(draft.ft, '2.01')
  assert.deepEqual(designFieldKeysOfKind('concrete'), ['fc', 'ft', 'fcu'])
  assert.deepEqual(designFieldKeysOfKind('steel'), ['fy', 'fu'])
  assert.deepEqual(designFieldKeysOfKind('other'), [])
  assert.equal(blankMaterialDraft('steel').kind, 'steel')
  assert.equal(copyMaterialDraft({ ...draft, name: 'C30' }).name, 'C30-副本')
})

test('材料校验：换算成 v8 材料（E kPa、density kN/m³、design kPa），只带当前种类的强度', () => {
  const draft = {
    ...blankMaterialDraft('concrete'),
    name: 'C40',
    grade: 'C40',
    E: '32.5',
    nu: '0.2',
    density: '25',
    alpha: '0.00001',
    fc: '26.8',
    fy: '400', // 混凝土不显示 fy：不写进文档
  }
  const result = validateMaterialDraft(draft)
  assert.deepEqual(result.errors, [])
  assert.equal(result.values.name, 'C40')
  assert.equal(result.values.kind, 'concrete')
  assert.equal(result.values.grade, 'C40')
  assert.equal(result.values.elastic.E, 32.5 * E_GPA_TO_KPA)
  assert.equal(result.values.elastic.density, 25)
  assert.equal(result.values.elastic.alpha, 1e-5)
  assert.equal(result.values.design.fc, 26.8 * STRESS_MPA_TO_KPA)
  assert.equal('fy' in result.values.design, false)
})

test('材料校验：必填 / 取值区间 / 重名；ν ∈ (−1, 0.5)', () => {
  const blank = validateMaterialDraft(blankMaterialDraft())
  const fields = new Set(blank.errors.map((error) => error.field))
  assert.ok(fields.has('name'))
  assert.ok(fields.has('E'))
  assert.ok(fields.has('nu'))
  assert.ok(fields.has('density'))

  const badNu = validateMaterialDraft({
    ...blankMaterialDraft(),
    name: 'X',
    E: '30',
    nu: '0.5',
    density: '25',
  })
  assert.ok(badNu.errors.some((error) => error.field === 'nu' && /0\.5/.test(error.message)))

  const duplicate = validateMaterialDraft(
    { ...blankMaterialDraft(), name: 'C30', E: '30', nu: '0.2', density: '25' },
    { materials: MATERIALS },
  )
  assert.ok(duplicate.errors.some((error) => error.field === 'name' && /已存在/.test(error.message)))

  const noDesign = validateMaterialDraft({
    ...blankMaterialDraft('steel'),
    name: 'Q235',
    E: '206',
    nu: '0.3',
    density: '78.5',
    fy: '',
    fu: '',
  })
  assert.deepEqual(noDesign.errors, [])
  assert.equal('design' in noDesign.values, false, '留空 = 不写 design（规范插件按 grade 查表）')
})

/* ─────────────────────────── 模板 ─────────────────────────── */

test('框架模板：十种 uniform 单 part + SRC / CFST 组合模板', () => {
  const uniform = FRAME_TEMPLATES.filter((template) => template.kind === 'uniform').map((item) => item.value)
  assert.deepEqual(uniform, [
    'rect',
    'circle',
    'circle-tube',
    'rect-tube',
    'I',
    'box',
    'tee',
    'channel',
    'angle',
    'zed',
  ])
  const src = templateOf('SRC', 'frame')
  assert.deepEqual(
    src.parts.map((part) => [part.role, part.shape]),
    [
      ['concrete', 'rect'],
      ['steel', 'I'],
      ['rebar', 'rebar-layer'],
    ],
  )
  const cfst = templateOf('CFST', 'frame')
  assert.deepEqual(
    cfst.parts.map((part) => [part.role, part.shape]),
    [
      ['tube', 'circle-tube'],
      ['concrete', 'circle'],
    ],
  )
  // 每种 part 形状的字段名与 v8 SectionPart 逐字一致。
  assert.deepEqual(PART_SHAPE_FIELDS.tee.map((field) => field.key), [
    'height',
    'flangeWidth',
    'webThickness',
    'flangeThickness',
  ])
  assert.deepEqual(PART_SHAPE_FIELDS.angle.map((field) => field.key), ['legA', 'legB', 'thickness'])
})

test('截面草稿：v8 定义 → 模板草稿（字段 / 材料按 part 对齐）；切换模板保留同名字段', () => {
  const rect = {
    id: 'sec-1',
    name: 'KL-1',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.6 }],
  }
  const draft = sectionDraftOf(rect, 'frame')
  assert.equal(draft.template, 'rect')
  assert.equal(draft.parts[0].materialId, 'mat-1')
  assert.equal(draft.parts[0].fields.width, '0.3')
  assert.equal(draft.parts[0].fields.height, '0.6')

  const cfst = {
    id: 'sec-2',
    name: 'CFST',
    family: 'frame',
    kind: 'composite',
    parts: [
      { id: 'part-1', role: 'tube', materialId: 'mat-2', shape: 'circle-tube', outer: 0.4, thickness: 0.01 },
      { id: 'part-2', role: 'concrete', materialId: 'mat-1', shape: 'circle', diameter: 0.38 },
    ],
    composite: { type: 'CFST', referenceMaterialId: 'mat-1' },
  }
  const cfstDraft = sectionDraftOf(cfst, 'frame')
  assert.equal(cfstDraft.template, 'CFST')
  assert.deepEqual(cfstDraft.parts.map((part) => part.role), ['tube', 'concrete'])
  assert.equal(cfstDraft.parts[0].fields.outer, '0.4')

  const switched = draftWithTemplate(draft, 'box')
  assert.equal(switched.template, 'box')
  assert.equal(switched.parts[0].fields.width, '0.3')
  assert.equal(switched.parts[0].fields.height, '0.6')
  assert.equal(copySectionDraft({ ...draft, name: 'KL-1' }).name, 'KL-1-副本')
})

/* ─────────────────────────── 截面校验 ─────────────────────────── */

test('矩形 uniform 截面：parts 单 part + role 由材料种类决定；预览含派生量', () => {
  const draft = {
    name: 'KL-1',
    category: 'frame',
    template: 'rect',
    parts: [
      {
        partId: 'part-1',
        role: null,
        materialId: 'mat-1',
        shape: 'rect',
        fields: { width: '0.3', height: '0.6' },
      },
    ],
  }
  const result = validateSectionDraft(draft, { materials: MATERIALS })
  assert.deepEqual(result.errors, [])
  assert.equal(result.values.family, 'frame')
  assert.equal(result.values.kind, 'uniform')
  assert.equal(result.values.parts.length, 1)
  assert.deepEqual(result.values.parts[0], {
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-1',
    shape: 'rect',
    width: 0.3,
    height: 0.6,
  })
  assert.equal(result.preview.ok, true)
  const a = result.preview.rows.find((row) => row.key === 'A')
  assert.equal(a.text, '0.18')
  const iy = result.preview.rows.find((row) => row.key === 'Iy')
  assert.equal(iy.text, '5.4e-3')
})

test('组合截面：SRC / CFST 的 parts 顺序、referenceMaterialId；缺混凝土 / 材料角色错配报错', () => {
  const cfstDraft = blankSectionDraft('frame', 'CFST')
  cfstDraft.name = 'CFST-1'
  cfstDraft.parts[0].materialId = 'mat-2'
  cfstDraft.parts[0].fields = { outer: '0.4', thickness: '0.01' }
  cfstDraft.parts[1].materialId = 'mat-1'
  cfstDraft.parts[1].fields = { diameter: '0.38' }
  const cfst = validateSectionDraft(cfstDraft, { materials: MATERIALS })
  assert.deepEqual(cfst.errors, [])
  assert.equal(cfst.values.kind, 'composite')
  assert.deepEqual(cfst.values.composite, { type: 'CFST', referenceMaterialId: 'mat-1' })
  assert.deepEqual(cfst.values.parts.map((part) => part.role), ['tube', 'concrete'])

  const srcDraft = blankSectionDraft('frame', 'SRC')
  srcDraft.name = 'SRC-1'
  srcDraft.parts[0].materialId = 'mat-1'
  srcDraft.parts[1].materialId = 'mat-2'
  srcDraft.parts[2].materialId = 'mat-1'
  const src = validateSectionDraft(srcDraft, { materials: MATERIALS })
  // 第 3 个 part 是 rebar，只允许 rebar 材料（C30 不匹配）。
  assert.ok(src.errors.some((error) => /角色是 rebar/.test(error.message)))
})

test('面截面：单 rect / circle part，厚度 = part 几何（米）；体块只认 materialId', () => {
  const surface = {
    name: '板 150',
    category: 'surface',
    template: 'rect',
    materialId: 'mat-1',
    thickness: '150',
  }
  const result = validateSectionDraft(surface, { materials: MATERIALS })
  assert.deepEqual(result.errors, [])
  assert.equal(result.values.family, 'surface')
  assert.equal(result.values.thickness, 0.15)
  assert.deepEqual(result.values.parts[0], {
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-1',
    shape: 'rect',
    width: 0.15,
    height: 0.15,
  })

  const solid = validateSectionDraft(
    { name: '体块', category: 'solid', materialId: 'mat-2' },
    { materials: MATERIALS },
  )
  assert.deepEqual(solid.errors, [])
  assert.deepEqual(solid.values, { name: '体块', family: 'solid', materialId: 'mat-2' })

  const badSolid = validateSectionDraft({ name: '体块', category: 'solid', materialId: '' }, { materials: MATERIALS })
  assert.ok(badSolid.errors.some((error) => error.field === 'materialId'))
})

test('polygon（v7 自定义轮廓）显式不支持：不静默当矩形', () => {
  const section = {
    id: 'sec-9',
    name: '异形',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'steel', materialId: 'mat-2', shape: 'polygon' }],
  }
  const draft = sectionDraftOf(section, 'frame')
  const result = validateSectionDraft(draft, { materials: MATERIALS, sections: [section] })
  assert.ok(result.errors.some((error) => /polygon/.test(error.message) && /不支持/.test(error.message)))
})

/* ─────────────────────────── 使用计数 / 库 ─────────────────────────── */

test('使用计数 / 定义行标签 / 库选择：v8 集合（含体块截面）', () => {
  const usage = {
    materials: { 'mat-1': 2 },
    frameSections: { 'sec-1': 3 },
    surfaceSections: { 'sec-2': 1 },
    solidSections: { 'sec-3': 4 },
  }
  assert.equal(usageCount(usage, 'material', 'mat-1'), 2)
  assert.equal(usageCount(usage, 'frame-section', 'sec-1'), 3)
  assert.equal(usageCount(usage, 'surface-section', 'sec-2'), 1)
  assert.equal(usageCount(usage, 'solid-section', 'sec-3'), 4)
  assert.equal(definitionRowLabel({ id: 'sec-1', name: 'KL-1' }, usage, 'frame-section'), 'KL-1（3）')

  const libraries = [
    { id: 'gb', label: '国标', version: '2024', kind: 'material', entries: [{ entryId: 'C30', name: 'C30 混凝土' }] },
    { id: 'gb', label: '国标', version: '2024', kind: 'section', entries: [] },
  ]
  const choices = libraryChoices(libraries, 'material')
  assert.equal(choices.length, 1)
  assert.deepEqual(parseLibraryChoice(choices[0].value), { libraryId: 'gb', entryId: 'C30' })
  assert.equal(parseLibraryChoice('broken'), undefined)
  assert.equal(formatSectionValue(0.0054), '5.4e-3')
  assert.equal(DESIGN_FIELDS.fc.label, '轴心抗压 fc')
})
