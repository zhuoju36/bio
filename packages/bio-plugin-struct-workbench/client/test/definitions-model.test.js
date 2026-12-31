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
  rebarLayerPositions,
  sectionDraftOf,
  templateOf,
  usageCount,
  validateMaterialDraft,
  validateSectionDraft,
} from '../definitions-model.js'
import { setSectionShapeSpecs } from '../section-shape-registry.js'
import { partLabel, sectionLabelOf } from '../section-summary.js'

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

test('材料种类：v8 六种（混凝土 / 钢材 / 钢筋 / 铝合金 / 木材 / 其它），顺序即下拉顺序', () => {
  assert.deepEqual(
    MATERIAL_KIND_OPTIONS.map((item) => item.value),
    ['concrete', 'steel', 'rebar', 'aluminum', 'timber', 'other'],
  )
  assert.deepEqual(
    MATERIAL_KIND_OPTIONS.map((item) => item.label),
    ['混凝土', '钢材', '钢筋', '铝合金', '木材', '其它'],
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
  assert.deepEqual(designFieldKeysOfKind('rebar'), ['fy', 'fu'])
  assert.deepEqual(designFieldKeysOfKind('aluminum'), ['fy', 'fu'])
  assert.deepEqual(designFieldKeysOfKind('timber'), ['ft0', 'fc0', 'fm', 'fv'])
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

test('材料校验：density=0 合法（显式无质量），负值非法', () => {
  const valid = validateMaterialDraft({
    ...blankMaterialDraft(),
    name: '无质量材料',
    E: '30',
    nu: '0.2',
    density: '0',
  })
  assert.deepEqual(valid.errors, [])
  assert.equal(valid.values.elastic.density, 0)

  const invalid = validateMaterialDraft({
    ...blankMaterialDraft(),
    name: '负密度材料',
    E: '30',
    nu: '0.2',
    density: '-1',
  })
  assert.ok(invalid.errors.some((error) => error.field === 'density'))
})

test('材料草稿：木材显示并只写顺纹设计强度 ft0 / fc0 / fm / fv（界面 MPa → 存储 kPa）', () => {
  const draft = materialDraftOf({
    id: 'mat-t',
    name: 'TC17',
    kind: 'timber',
    grade: 'TC17',
    elastic: { E: 1.0e7, nu: 0.3, density: 5.0, alpha: 5.0e-6 },
    design: { ft0: 10e3, fc0: 16e3, fm: 17e3, fv: 1.7e3, fy: 999 },
  })
  assert.equal(draft.kind, 'timber')
  assert.equal(draft.ft0, '10')
  assert.equal(draft.fc0, '16')
  assert.equal(draft.fm, '17')
  assert.equal(draft.fv, '1.7')

  const result = validateMaterialDraft({
    ...blankMaterialDraft('timber'),
    name: 'TC17',
    grade: 'TC17',
    E: '10',
    nu: '0.3',
    density: '5',
    alpha: '0.000005',
    ft0: '10',
    fc0: '16',
    fm: '17',
    fv: '1.7',
    fy: '400', // 木材不显示 fy：不写进文档
  })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.values.design, {
    ft0: 10 * STRESS_MPA_TO_KPA,
    fc0: 16 * STRESS_MPA_TO_KPA,
    fm: 17 * STRESS_MPA_TO_KPA,
    fv: 1.7 * STRESS_MPA_TO_KPA,
  })
  assert.equal('fy' in result.values.design, false)
  assert.equal(Object.hasOwn(materialDraftOf(C30), 'ft0'), true, '草稿始终带齐所有设计强度字段')

  const bad = validateMaterialDraft({
    ...blankMaterialDraft('timber'),
    name: 'TC17',
    E: '10',
    nu: '0.3',
    density: '5',
    fm: '-1',
  })
  assert.ok(bad.errors.some((error) => error.field === 'fm' && /非负/.test(error.message)))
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
  const iw = result.preview.rows.find((row) => row.key === 'Iw')
  assert.equal(iw.text, '5.4e-3')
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
    cableSections: { 'sec-4': 5 },
  }
  assert.equal(usageCount(usage, 'material', 'mat-1'), 2)
  assert.equal(usageCount(usage, 'frame-section', 'sec-1'), 3)
  assert.equal(usageCount(usage, 'surface-section', 'sec-2'), 1)
  assert.equal(usageCount(usage, 'solid-section', 'sec-3'), 4)
  assert.equal(usageCount(usage, 'cable-section', 'sec-4'), 5)
  assert.equal(usageCount(usage, 'cable', 'sec-4'), 5)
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

/* ───────────────────── v8 P2-A：SRC / CFST 组合截面 ───────────────────── */

const C40 = {
  id: 'mat-c40',
  name: 'C40',
  kind: 'concrete',
  grade: 'C40',
  elastic: { E: 32500000, nu: 0.2, density: 25 },
}
const Q355B = {
  id: 'mat-q355',
  name: 'Q355',
  kind: 'steel',
  grade: 'Q355',
  elastic: { E: 206000000, nu: 0.3, density: 78.5 },
}
const HRB400 = {
  id: 'mat-hrb400',
  name: 'HRB400',
  kind: 'rebar',
  grade: 'HRB400',
  elastic: { E: 200000000, nu: 0.3, density: 78.5 },
}
const COMPOSITE_MATERIALS = [C40, Q355B, HRB400]

/** 一个可保存的 SRC 600×600：H400×300、上下各 4Φ25、保护层 40、C40/Q355/HRB400。 */
function srcDraft() {
  const draft = blankSectionDraft('frame', 'SRC')
  draft.name = 'SRC 600×600'
  draft.parts[0].materialId = 'mat-c40'
  draft.parts[0].fields = { width: '0.6', height: '0.6' }
  draft.parts[1].materialId = 'mat-q355'
  draft.parts[1].fields = {
    height: '0.4',
    flangeWidth: '0.3',
    webThickness: '0.012',
    flangeThickness: '0.02',
    bottomFlangeWidth: '0.3',
    bottomFlangeThickness: '0.02',
  }
  draft.parts[2].materialId = 'mat-hrb400'
  draft.parts[2].fields = { layers: '2', barCount: '4', barDiameter: '0.025', cover: '0.04' }
  return draft
}

test('P2-A：SRC 模板 = 混凝土 + 可偏置型钢 + 钢筋层；CFST 圆 / 方两个模板', () => {
  const src = templateOf('SRC', 'frame')
  assert.deepEqual(
    src.parts.map((part) => [part.role, part.shape, part.offset === true]),
    [
      ['concrete', 'rect', false],
      ['steel', 'I', true],
      ['rebar', 'rebar-layer', false],
    ],
  )
  // 钢筋层的布置参数是层数 / 每层根数 / 直径 / 保护层。
  assert.deepEqual(
    PART_SHAPE_FIELDS['rebar-layer'].map((field) => field.key),
    ['layers', 'barCount', 'barDiameter', 'cover'],
  )

  const blank = blankSectionDraft('frame', 'SRC')
  assert.deepEqual(blank.parts[1].offset, { y: '0', z: '0' })
  assert.deepEqual(blank.parts[2].fields, {
    layers: '2',
    barCount: '4',
    barDiameter: '0.025',
    cover: '0.04',
  })
  assert.deepEqual(blank.composite, {
    referenceMaterialId: '',
    code: '',
    confinement: '',
    slip: '',
  })

  assert.equal(templateOf('CFST', 'frame').parts[1].shape, 'circle')
  const rect = templateOf('CFST-RECT', 'frame')
  assert.deepEqual(
    rect.parts.map((part) => [part.role, part.shape]),
    [
      ['tube', 'rect-tube'],
      ['concrete', 'rect'],
    ],
  )
})

test('P2-A：钢筋层 positions = 层数 × 每层根数，保护层到钢筋表面，落在混凝土内', () => {
  const generated = rebarLayerPositions({
    layers: 2,
    barsPerLayer: 4,
    barDiameter: 0.025,
    cover: 0.04,
    width: 0.6,
    height: 0.6,
  })
  assert.equal(generated.ok, true)
  assert.equal(generated.positions.length, 8)
  // 最外排钢筋中心 = 半宽 − 保护层 − d/2。
  const edge = 0.3 - 0.04 - 0.0125
  assert.deepEqual(generated.positions[0], [-edge, -edge])
  assert.deepEqual(generated.positions[3], [edge, -edge])
  assert.deepEqual(generated.positions[4], [-edge, edge])
  // 全部落在混凝土内（含保护层后仍在截面内）。
  for (const [y, z] of generated.positions) {
    assert.ok(Math.abs(y) < 0.3 && Math.abs(z) < 0.3)
  }
  // 保护层过大 / 层数非正 → 显式失败（不返回空数组冒充成功）。
  const tooLarge = rebarLayerPositions({
    layers: 2,
    barsPerLayer: 4,
    barDiameter: 0.025,
    cover: 0.6,
    width: 0.6,
    height: 0.6,
  })
  assert.equal(tooLarge.ok, false)
  assert.match(tooLarge.message, /保护层/)
})

test('P2-A：SRC 保存 payload 与 v8 契约逐字一致（parts / composite / 型钢 offset）', () => {
  const draft = srcDraft()
  draft.composite = { referenceMaterialId: 'mat-c40', code: 'GB 50936', confinement: '约束', slip: '' }
  draft.parts[1].offset = { y: '0.05', z: '-0.1' }
  const result = validateSectionDraft(draft, { materials: COMPOSITE_MATERIALS })
  assert.deepEqual(result.errors, [])
  const section = result.values
  assert.equal(section.family, 'frame')
  assert.equal(section.kind, 'composite')
  assert.deepEqual(section.composite, {
    type: 'SRC',
    referenceMaterialId: 'mat-c40',
    code: 'GB 50936',
    confinement: '约束',
  })
  assert.deepEqual(section.parts[0], {
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-c40',
    shape: 'rect',
    width: 0.6,
    height: 0.6,
  })
  assert.deepEqual(section.parts[1], {
    id: 'part-2',
    role: 'steel',
    materialId: 'mat-q355',
    shape: 'I',
    height: 0.4,
    flangeWidth: 0.3,
    webThickness: 0.012,
    flangeThickness: 0.02,
    bottomFlangeWidth: 0.3,
    bottomFlangeThickness: 0.02,
    offset: [0.05, -0.1],
  })
  const rebar = section.parts[2]
  assert.equal(rebar.shape, 'rebar-layer')
  assert.equal(rebar.barDiameter, 0.025)
  assert.equal(rebar.barCount, 8, 'layers × 每层根数 = v8 barCount')
  assert.equal(rebar.positions.length, 8, 'positions.length 必须 = barCount')
  assert.equal('layers' in rebar, false, 'layers 是对话框布置参数，不写进 v8 part')
  assert.equal('cover' in rebar, false, 'cover 是对话框布置参数，不写进 v8 part')

  // 默认形心不写 offset（保持 payload 最小）。
  const centered = validateSectionDraft(srcDraft(), { materials: COMPOSITE_MATERIALS })
  assert.deepEqual(centered.errors, [])
  assert.equal('offset' in centered.values.parts[1], false)

  // 派生量按换算截面法；参考材料 C40 的 E 是基准，EA / 质量随 parts 汇总。
  assert.equal(centered.preview.ok, true)
  const aeq = centered.preview.rows.find((row) => row.key === 'A')
  const mass = centered.preview.rows.find((row) => row.key === 'massPerLength')
  const reference = centered.preview.rows.find((row) => row.key === 'reference-material')
  assert.ok(aeq.value > 0.36, 'A_eq = 混凝土 + n·型钢 + n·钢筋 > 混凝土面积')
  assert.match(mass.text, /^[0-9]/)
  assert.match(reference.text, /C40/)
})

test('P2-A：CFST 圆 / 方模板默认核心混凝土在钢管内腔（选模板即可保存）', () => {
  for (const template of ['CFST', 'CFST-RECT']) {
    const draft = blankSectionDraft('frame', template)
    draft.name = template
    const result = validateSectionDraft(draft, { materials: COMPOSITE_MATERIALS })
    assert.deepEqual(result.errors, [], `${template} 默认值不该一打开就非法`)
    assert.equal(result.preview.ok, true)
  }
})

test('P2-A：CFST 方管保存 payload（rect-tube + 核心 rect）；圆管保留', () => {
  const draft = blankSectionDraft('frame', 'CFST-RECT')
  draft.name = 'CFST 方 500'
  draft.parts[0].materialId = 'mat-q355'
  draft.parts[0].fields = { outer: '0.5', height: '0.5', thickness: '0.012' }
  draft.parts[1].materialId = 'mat-c40'
  draft.parts[1].fields = { width: '0.476', height: '0.476' }
  const result = validateSectionDraft(draft, { materials: COMPOSITE_MATERIALS })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.values.composite, { type: 'CFST', referenceMaterialId: 'mat-c40' })
  assert.deepEqual(
    result.values.parts.map((part) => [part.role, part.shape]),
    [
      ['tube', 'rect-tube'],
      ['concrete', 'rect'],
    ],
  )

  // 重开：靠钢管 part 形状识别方管模板（composite.type 只有 CFST）。
  const reopened = sectionDraftOf(result.values, 'frame')
  assert.equal(reopened.template, 'CFST-RECT')
  assert.equal(reopened.parts[0].fields.outer, '0.5')
  assert.equal(reopened.parts[1].fields.width, '0.476')
})

test('P2-A：SRC 重开从 positions 反推层数 / 每层根数 / 保护层（编辑不丢参数）', () => {
  const result = validateSectionDraft(srcDraft(), { materials: COMPOSITE_MATERIALS })
  assert.deepEqual(result.errors, [])
  const reopened = sectionDraftOf(result.values, 'frame')
  assert.equal(reopened.template, 'SRC')
  assert.equal(reopened.composite.referenceMaterialId, 'mat-c40')
  assert.deepEqual(reopened.parts[1].offset, { y: '0', z: '0' })
  assert.deepEqual(reopened.parts[2].fields, {
    layers: '2',
    barCount: '4',
    barDiameter: '0.025',
    cover: '0.04',
  })
  // 不改任何参数重开再保存：positions 逐位一致（自动布置是确定性的，不丢钢筋）。
  const resaved = validateSectionDraft(reopened, { materials: COMPOSITE_MATERIALS })
  assert.deepEqual(resaved.errors, [])
  assert.deepEqual(resaved.values.parts[2].positions, result.values.parts[2].positions)
})

test('P2-A：SRC / CFST 校验错误路径（保护层 / 型钢偏置 / 核心混凝土 / 层数）', () => {
  // 保护层过大 → part 级可读中文。
  const overCover = srcDraft()
  overCover.parts[2].fields = { layers: '2', barCount: '4', barDiameter: '0.025', cover: '0.29' }
  const cover = validateSectionDraft(overCover, { materials: COMPOSITE_MATERIALS })
  assert.ok(cover.errors.some((error) => error.field === 'parts.2.cover' && /保护层/.test(error.message)))
  assert.equal(cover.preview.ok, false)

  // 型钢偏置后超出混凝土 → section-composite 约束 + 指到偏置字段。
  const outSteel = srcDraft()
  outSteel.parts[1].offset = { y: '0.2', z: '0' }
  const steel = validateSectionDraft(outSteel, { materials: COMPOSITE_MATERIALS })
  assert.ok(
    steel.errors.some(
      (error) => error.field === 'parts.1.offset' && /超出混凝土截面/.test(error.message),
    ),
  )

  // SRC 至少上下两层。
  const oneLayer = srcDraft()
  oneLayer.parts[2].fields.layers = '1'
  const layers = validateSectionDraft(oneLayer, { materials: COMPOSITE_MATERIALS })
  assert.ok(layers.errors.some((error) => error.field === 'parts.2.layers' && /至少上下两层/.test(error.message)))

  // 核心混凝土超出钢管内腔 → section-composite-invalid。
  const cfst = blankSectionDraft('frame', 'CFST-RECT')
  cfst.name = 'CFST'
  cfst.parts[0].materialId = 'mat-q355'
  cfst.parts[0].fields = { outer: '0.5', height: '0.5', thickness: '0.012' }
  cfst.parts[1].materialId = 'mat-c40'
  cfst.parts[1].fields = { width: '0.49', height: '0.49' }
  const core = validateSectionDraft(cfst, { materials: COMPOSITE_MATERIALS })
  assert.ok(core.errors.some((error) => error.code === 'section-composite-invalid' && /钢管内腔/.test(error.message)))

  // 型钢偏置不是有限数 → part-offset-invalid。
  const badOffset = srcDraft()
  badOffset.parts[1].offset = { y: 'abc', z: '0' }
  const offset = validateSectionDraft(badOffset, { materials: COMPOSITE_MATERIALS })
  assert.ok(offset.errors.some((error) => error.code === 'part-offset-invalid'))
})

test('P2-A：树 / 表格摘要 `SRC 600×600 · 型钢 Q355 + 混凝土 C40 + 钢筋 HRB400`', () => {
  const result = validateSectionDraft(srcDraft(), { materials: COMPOSITE_MATERIALS })
  const label = sectionLabelOf(
    { ...result.values, id: 'sec-src', name: 'SRC 600×600' },
    COMPOSITE_MATERIALS,
  )
  assert.equal(label, 'SRC 600×600 · 型钢 Q355 + 混凝土 C40 + 钢筋 HRB400')

  const cfst = blankSectionDraft('frame', 'CFST')
  cfst.name = 'CFST-1'
  cfst.parts[0].materialId = 'mat-q355'
  cfst.parts[0].fields = { outer: '0.5', thickness: '0.012' }
  cfst.parts[1].materialId = 'mat-c40'
  cfst.parts[1].fields = { diameter: '0.476' }
  const cfstResult = validateSectionDraft(cfst, { materials: COMPOSITE_MATERIALS })
  assert.deepEqual(cfstResult.errors, [])
  assert.equal(
    sectionLabelOf(cfstResult.values, COMPOSITE_MATERIALS),
    'CFST Φ500 · 钢管 Q355 + 混凝土 C40',
  )
})

/* ───────────────────── v10：I 截面不等翼缘 ───────────────────── */

/** 一个可保存的 I 截面草稿（默认联动：下翼缘 = 上翼缘）。 */
function iDraft() {
  const draft = blankSectionDraft('frame', 'I')
  draft.name = 'H400'
  draft.parts[0].materialId = 'mat-2'
  return draft
}

test('v10：I 模板默认上下翼缘联动，六个字段齐全并写盘', () => {
  assert.deepEqual(
    PART_SHAPE_FIELDS.I.map((field) => field.key),
    [
      'height',
      'flangeWidth',
      'webThickness',
      'flangeThickness',
      'bottomFlangeWidth',
      'bottomFlangeThickness',
    ],
  )
  const draft = iDraft()
  assert.equal(draft.parts[0].bottomLinked, true)
  assert.equal(draft.parts[0].fields.bottomFlangeWidth, draft.parts[0].fields.flangeWidth)
  assert.equal(draft.parts[0].fields.bottomFlangeThickness, draft.parts[0].fields.flangeThickness)

  const result = validateSectionDraft(draft, { materials: MATERIALS })
  assert.deepEqual(result.errors, [])
  const part = result.values.parts[0]
  assert.equal(part.bottomFlangeWidth, Number(draft.parts[0].fields.flangeWidth))
  assert.equal(part.bottomFlangeThickness, Number(draft.parts[0].fields.flangeThickness))

  // 联动打开时，即使下翼缘输入框残留了旧值 / 空串，也按上翼缘镜像保存。
  draft.parts[0].fields.bottomFlangeWidth = ''
  draft.parts[0].fields.bottomFlangeThickness = '0.099'
  const mirrored = validateSectionDraft(draft, { materials: MATERIALS })
  assert.deepEqual(mirrored.errors, [])
  assert.equal(mirrored.values.parts[0].bottomFlangeWidth, Number(draft.parts[0].fields.flangeWidth))
  assert.equal(
    mirrored.values.parts[0].bottomFlangeThickness,
    Number(draft.parts[0].fields.flangeThickness),
  )
})

test('v10：取消联动后可独立编辑下翼缘；摘要显示真实上下翼缘', () => {
  const draft = iDraft()
  Object.assign(draft.parts[0].fields, {
    height: '0.5',
    flangeWidth: '0.3',
    flangeThickness: '0.02',
    webThickness: '0.012',
    bottomFlangeWidth: '0.2',
    bottomFlangeThickness: '0.016',
  })
  draft.parts[0].bottomLinked = false
  const result = validateSectionDraft(draft, { materials: MATERIALS })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(
    {
      height: result.values.parts[0].height,
      topW: result.values.parts[0].flangeWidth,
      topT: result.values.parts[0].flangeThickness,
      bottomW: result.values.parts[0].bottomFlangeWidth,
      bottomT: result.values.parts[0].bottomFlangeThickness,
    },
    { height: 0.5, topW: 0.3, topT: 0.02, bottomW: 0.2, bottomT: 0.016 },
  )
  // 不等翼缘：摘要必须显示下翼缘；等翼缘仍保持旧格式。
  assert.equal(partLabel(result.values.parts[0]), 'H 500×300×12×20（下翼缘 200×16）')
  const equal = validateSectionDraft(iDraft(), { materials: MATERIALS }).values.parts[0]
  assert.equal(partLabel(equal), 'H 400×200×8×12')
  // 预览派生按真实下翼缘（与等翼缘结果不同）。
  const asymmetricA = result.preview.rows.find((row) => row.key === 'A').value
  const equalDraft = iDraft()
  Object.assign(equalDraft.parts[0].fields, {
    height: '0.5',
    flangeWidth: '0.3',
    flangeThickness: '0.02',
    webThickness: '0.012',
    bottomFlangeWidth: '0.3',
    bottomFlangeThickness: '0.02',
  })
  const equalA = validateSectionDraft(equalDraft, { materials: MATERIALS }).preview.rows.find(
    (row) => row.key === 'A',
  ).value
  assert.ok(asymmetricA < equalA, '下翼缘更窄时面积应更小')
})

test('v10：六尺寸约束（正有限 / 翼缘宽 ≥ 腹板厚 / 腹板净高 > 0）逐字段报错', () => {
  const invalidBottomWidth = iDraft()
  invalidBottomWidth.parts[0].bottomLinked = false
  invalidBottomWidth.parts[0].fields.bottomFlangeWidth = '0.004'
  const width = validateSectionDraft(invalidBottomWidth, { materials: MATERIALS })
  assert.ok(
    width.errors.some(
      (error) =>
        error.field === 'parts.0.bottomFlangeWidth' && /下翼缘宽必须不小于腹板厚/.test(error.message),
    ),
  )

  const invalidTopWidth = iDraft()
  invalidTopWidth.parts[0].fields.flangeWidth = '0.004'
  invalidTopWidth.parts[0].bottomFlangeWidth = '0.004'
  const topWidth = validateSectionDraft(invalidTopWidth, { materials: MATERIALS })
  assert.ok(
    topWidth.errors.some(
      (error) => error.field === 'parts.0.flangeWidth' && /上翼缘宽必须不小于腹板厚/.test(error.message),
    ),
  )

  const invalidWeb = iDraft()
  invalidWeb.parts[0].fields.height = '0.05'
  invalidWeb.parts[0].fields.flangeThickness = '0.02'
  invalidWeb.parts[0].bottomLinked = false
  invalidWeb.parts[0].fields.bottomFlangeThickness = '0.04'
  const web = validateSectionDraft(invalidWeb, { materials: MATERIALS })
  assert.ok(
    web.errors.some(
      (error) =>
        error.field === 'parts.0.bottomFlangeThickness' &&
        /h − 上翼缘厚 − 下翼缘厚/.test(error.message),
    ),
  )

  for (const [key, value] of [
    ['bottomFlangeWidth', ''],
    ['bottomFlangeWidth', '-1'],
    ['bottomFlangeThickness', '0'],
    ['bottomFlangeThickness', 'abc'],
  ]) {
    const draft = iDraft()
    draft.parts[0].bottomLinked = false
    draft.parts[0].fields[key] = value
    const result = validateSectionDraft(draft, { materials: MATERIALS })
    assert.ok(
      result.errors.some((error) => error.field === `parts.0.${key}`),
      `${key}=${JSON.stringify(value)} 必须报字段级错误`,
    )
  }
})

test('v10：旧 I part（缺下翼缘）打开后按联动 = 上翼缘；不等翼缘重开保留独立状态', () => {
  const legacy = {
    id: 'sec-old',
    name: '旧 H',
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        materialId: 'mat-2',
        shape: 'I',
        height: 0.4,
        flangeWidth: 0.2,
        webThickness: 0.008,
        flangeThickness: 0.012,
      },
    ],
  }
  const legacyDraft = sectionDraftOf(legacy, 'frame')
  assert.equal(legacyDraft.parts[0].bottomLinked, true)
  assert.equal(legacyDraft.parts[0].fields.bottomFlangeWidth, '0.2')
  assert.equal(legacyDraft.parts[0].fields.bottomFlangeThickness, '0.012')
  const legacyResult = validateSectionDraft(legacyDraft, { materials: MATERIALS })
  assert.deepEqual(legacyResult.errors, [])
  assert.equal(legacyResult.values.parts[0].bottomFlangeWidth, 0.2)

  const asymmetric = {
    ...legacy,
    parts: [
      {
        ...legacy.parts[0],
        flangeWidth: 0.3,
        bottomFlangeWidth: 0.2,
        bottomFlangeThickness: 0.016,
      },
    ],
  }
  const asymmetricDraft = sectionDraftOf(asymmetric, 'frame')
  assert.equal(asymmetricDraft.parts[0].bottomLinked, false)
  assert.equal(asymmetricDraft.parts[0].fields.bottomFlangeWidth, '0.2')
  assert.equal(asymmetricDraft.parts[0].fields.bottomFlangeThickness, '0.016')
})
