/**
 * 面截面（`SectionDef.kind: 'surface'`）在界面上的**可读 / 可编辑**入口。
 *
 * 锁的是决策点：
 *  - `sectionLabel` 三种形态：框架截面 `300×600`、面截面自动名 `t=150 mm`、
 *    自定义名 `屋面 · t=150 mm`；旧文档（无 kind、只带 thickness）按面截面显示；
 *  - 模型树的「截面」组用同一标签，面截面行与框架截面行同样可选中/过滤；
 *  - 构件表的截面列对面构件显示 `t=… mm`；
 *  - 属性面板：面构件有「厚度」行；面截面可就地编辑，框架截面给出去定义
 *    对话框改的原因；锁定态禁用并说明。
 *
 * 这里不 import 服务端 TS：这些是浏览器面板的纯函数/渲染结果，用 DOM 替身断言。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  SECTION_KIND_OPTIONS,
  blankSectionDraft,
  draftSectionKind,
  reshapeSurfaceDraftParams,
  sectionDraftOf,
  surfaceSectionAutoName,
  surfaceThicknessMmText,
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
import { buildMemberTable } from '../tables.js'
import { createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

const SURFACE_SECTION = { id: 60, name: '面 150', shape: 'rect', params: { thickness: 0.15 } }

/** 面构件（4 角点 + 面截面）：构件表 / 树 / 属性面板共用。 */
function surfaceMember(sectionId, overrides = {}) {
  return {
    id: 60,
    kind: 'surface',
    name: 'S1',
    sectionId,
    materialId: 20,
    points: [
      [0, 0, 4],
      [6, 4, 4],
    ],
    corners: [
      [0, 0, 4],
      [6, 0, 4],
      [6, 4, 4],
      [0, 4, 4],
    ],
    ...overrides,
  }
}

/** sampleDocument + 一块面（默认引用 session 层的面截面）。 */
function surfaceDocument(overrides = {}) {
  const base = sampleDocument()
  const section = overrides.section ?? SURFACE_SECTION
  const member = overrides.member ?? surfaceMember(section.id)
  return {
    ...base,
    nextId: 200,
    sections: [...base.sections, section],
    members: [...base.members, member],
    ...(overrides.document ?? {}),
  }
}

function rowOf(table, id) {
  const row = table.rows.find((candidate) => candidate.id === id)
  assert.ok(row, `构件表应当有构件 #${id}`)
  return row.cells.map((cell) => cell.text)
}

/* ─────────────────────────── sectionLabel ─────────────────────────── */

test('sectionLabel：框架截面保持 300×600', () => {
  const document = sampleDocument()
  assert.equal(sectionLabel(document, { sectionId: 10 }), '300×600')
})

test('sectionLabel：面截面自动名 → t=150 mm（不重复名字）', () => {
  const document = surfaceDocument()
  assert.equal(sectionLabel(document, { sectionId: 60 }), 't=150 mm')
  assert.equal(sectionDefinitionLabel(document, 60), 't=150 mm')
})

test('sectionLabel：面截面自定义名 → 名称 · t=150 mm', () => {
  const document = surfaceDocument({
    section: { id: 60, name: '屋面 150', kind: 'surface', shape: 'rect', params: { thickness: 0.15 } },
  })
  assert.equal(sectionLabel(document, { sectionId: 60 }), '屋面 150 · t=150 mm')
})

test('sectionLabel：旧文档（无 kind、只带 thickness）按面截面显示', () => {
  const document = surfaceDocument()
  const section = document.sections.find((item) => item.id === 60)
  assert.equal(section.kind, undefined)
  assert.equal(surfaceSectionThickness(section), 0.15)
  assert.equal(isSurfaceSectionDefinition(section), true)
  assert.equal(surfaceSectionLabel(section), 't=150 mm')
})

test('sectionLabel：框架截面即使带着 thickness 也显示 b×h（不是面截面）', () => {
  const document = surfaceDocument({
    section: {
      id: 60,
      name: '梁截面',
      kind: 'frame',
      shape: 'rect',
      params: { b: 0.3, h: 0.6, thickness: 0.15 },
    },
    member: surfaceMember(60),
  })
  assert.equal(surfaceSectionThickness(document.sections.find((item) => item.id === 60)), undefined)
  assert.equal(sectionDefinitionLabel(document, 60), '300×600')
  // 但**面构件**的行显示厚度：面只用厚度算刚度，显示 300×600 会让人以为按矩形算。
  assert.equal(sectionLabel(document, surfaceMember(60)), '梁截面 · t=150 mm')
})

test('sectionLabel：面截面缺厚度 / 引用悬空时不崩', () => {
  const document = surfaceDocument({
    section: { id: 60, name: '面 150', kind: 'surface', shape: 'rect', params: {} },
  })
  assert.equal(sectionDefinitionLabel(document, 60), '面 150 · t=—')
  assert.equal(sectionLabel(document, { sectionId: 999 }), '#999（不在文档中）')
  assert.equal(sectionLabel(document, {}), t('workbench.unspecified'))
})

/* ───────────────────── 定义对话框的数据层 ───────────────────── */

test('截面类型：两个选项，缺省框架截面', () => {
  assert.deepEqual(
    SECTION_KIND_OPTIONS.map((item) => item.label),
    ['框架截面', '面截面'],
  )
  assert.equal(draftSectionKind({}), 'frame')
  assert.equal(draftSectionKind({ kind: 'surface' }), 'surface')
})

test('新建面截面草稿：只带 thickness，形状固定 rect', () => {
  assert.deepEqual(blankSectionDraft([], 'surface'), {
    name: '',
    kind: 'surface',
    shape: 'rect',
    params: { thickness: '' },
  })
})

test('编辑旧"只带 thickness 的截面"自动进入面截面形态（可保存）', () => {
  const draft = sectionDraftOf({ id: 60, name: '面 150', shape: 'rect', params: { thickness: 0.15 } })
  assert.deepEqual(draft, {
    name: '面 150',
    kind: 'surface',
    shape: 'rect',
    params: { thickness: '0.15' },
  })
  const validation = validateSectionDraft(draft, { shapes: [] })
  assert.deepEqual(validation.errors, [])
  assert.deepEqual(validation.values, {
    name: '面 150',
    kind: 'surface',
    shape: 'rect',
    params: { thickness: 0.15 },
  })
})

test('编辑框架截面（带 thickness 保留）：仍走框架形态，thickness 原样带上', () => {
  const draft = sectionDraftOf({
    id: 10,
    name: 'KL-1 300×600',
    shape: 'rect',
    params: { b: 0.3, h: 0.6, thickness: 0.2 },
  })
  assert.equal(draft.kind, 'frame')
  assert.deepEqual(draft.params, { b: '0.3', h: '0.6', thickness: '0.2' })
})

test('面截面校验：厚度必填且为正；不要求 b/h；残留形状参数明确报错', () => {
  const missing = validateSectionDraft({ name: '面 150', kind: 'surface', shape: 'rect', params: { thickness: '' } })
  assert.equal(missing.values, undefined)
  assert.equal(missing.errors[0].field, 'params.thickness')
  assert.match(missing.errors[0].message, /厚度必填/u)

  const zero = validateSectionDraft({ name: '面 150', kind: 'surface', shape: 'rect', params: { thickness: '0' } })
  assert.equal(zero.values, undefined)
  assert.match(zero.errors[0].message, /必须为正/u)

  const leftover = validateSectionDraft({
    name: '面 150',
    kind: 'surface',
    shape: 'rect',
    params: { thickness: '0.15', b: '0.3' },
  })
  assert.equal(leftover.values, undefined)
  assert.equal(leftover.errors[0].field, 'params.b')
  assert.match(leftover.errors[0].message, /面截面只用厚度/u)
})

test('面截面默认名 / mm 显示 / 切形态保留厚度', () => {
  assert.equal(surfaceSectionAutoName(200), '面 200')
  assert.equal(surfaceSectionAutoName(0), '')
  assert.equal(surfaceSectionAutoName(-1), '')
  assert.equal(surfaceThicknessMmText({ params: { thickness: '0.2' } }), '200')
  assert.equal(surfaceThicknessMmText({ params: { thickness: '' } }), '')
  assert.deepEqual(reshapeSurfaceDraftParams({ params: { b: '0.3', h: '0.6', thickness: '0.2' } }), {
    thickness: '0.2',
  })
  assert.deepEqual(reshapeSurfaceDraftParams({ params: {} }), { thickness: '' })
})

/* ─────────────────────── 模型树 / 构件表 ─────────────────────── */

test('模型树：截面组按同一套标签显示面截面（t=… mm）并支持过滤选中', () => {
  const document = surfaceDocument()
  const model = buildModelTree({
    document,
    definitionsUsage: { sections: { 10: 3, 11: 1, 60: 1 }, materials: { 20: 5 } },
    definitionFilter: { kind: 'section', id: 60 },
  })
  const sections = model.groups.find((group) => group.key === 'sections')
  assert.ok(sections)
  const labels = sections.items.map((item) => item.label)
  assert.ok(labels.includes('t=150 mm'), labels.join(' / '))
  assert.ok(labels.includes('300×600'), labels.join(' / '))
  const surfaceRow = sections.items.find((item) => item.id === 60)
  assert.equal(surfaceRow.kind, 'section')
  assert.equal(surfaceRow.label, 't=150 mm')
  assert.equal(surfaceRow.selected, true, '点击定义过滤后面截面行必须显示为选中')
  assert.match(surfaceRow.detail, /1 根引用|引用/u)
})

test('构件表：面构件的截面列显示 t=150 mm', () => {
  const table = buildMemberTable({ document: surfaceDocument() })
  const row = rowOf(table, 60)
  // 列顺序：id / 类型 / 单元 / 截面 / 材料 / β / L / 状态
  assert.equal(row[3], 't=150 mm')
  assert.equal(row[1], '面')
})

/* ───────────────────────── 属性面板 ───────────────────────── */

test('属性面板：面构件有厚度行，面截面可就地编辑（米 → mm 显示）', () => {
  const view = { document: surfaceDocument(), selection: { kind: 'member', id: 60 } }
  const properties = buildProperties(view)
  const thicknessRow = properties.rows.find((item) => item.label === t('workbench.properties.thickness'))
  assert.ok(thicknessRow, '面构件必须有厚度行')
  assert.equal(thicknessRow.value, '150 mm')
  assert.ok(properties.highRows.includes(thicknessRow), '厚度必须是首屏高频项')
  const edit = properties.surfaceThicknessEdit
  assert.ok(edit)
  assert.equal(edit.sectionId, 60)
  assert.equal(edit.value, 0.15)
  assert.equal(edit.editable, true)
  assert.equal(edit.reason, undefined)
})

test('属性面板：引用框架截面时厚度行显示 —并说明去定义对话框改', () => {
  const document = surfaceDocument({
    section: { id: 60, name: '梁截面', kind: 'frame', shape: 'rect', params: { b: 0.3, h: 0.6 } },
  })
  const properties = buildProperties({ document, selection: { kind: 'member', id: 60 } })
  const thicknessRow = properties.rows.find((item) => item.label === t('workbench.properties.thickness'))
  assert.equal(thicknessRow.value, '—')
  assert.equal(properties.surfaceThicknessEdit.editable, false)
  assert.match(properties.surfaceThicknessEdit.reason, /定义 → 截面/u)
})

test('属性面板：锁定态禁用厚度编辑并给出解锁说明', () => {
  const view = {
    document: surfaceDocument(),
    selection: { kind: 'member', id: 60 },
    locked: true,
  }
  const edit = buildSurfaceThicknessEdit(view, view.document.members.at(-1), view.document.sections.at(-1))
  assert.equal(edit.locked, true)
  assert.match(edit.reason, /解锁/u)
  const properties = buildProperties(view)
  assert.equal(properties.surfaceThicknessEdit.locked, true)
})

test('属性面板：框架构件没有厚度区块（厚度只对面有意义）', () => {
  const properties = buildProperties({ document: sampleDocument(), selection: { kind: 'member', id: 1 } })
  assert.equal(properties.surfaceThicknessEdit, undefined)
  assert.equal(
    properties.rows.some((item) => item.label === t('workbench.properties.thickness')),
    false,
  )
})

test('属性面板渲染：厚度区块带 mm 输入与不可编辑原因；锁定态输入禁用', () => {
  const document = surfaceDocument()
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 60 } }),
    createStubDocument(),
  )
  const block = findByClass(root, 'bio-properties-surface-thickness')[0]
  assert.ok(block, '面构件应当渲染厚度区块')
  const input = findByClass(block, 'bio-surface-thickness-input')[0]
  assert.ok(input)
  assert.equal(input.value, '150')
  assert.equal(input.disabled, false)
  assert.match(block.textContent, /膜刚度/u)

  // 锁定态：输入禁用 + 原因写在区块里。
  const lockedRoot = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 60 }, locked: true }),
    createStubDocument(),
  )
  const lockedBlock = findByClass(lockedRoot, 'bio-properties-surface-thickness')[0]
  assert.equal(findByClass(lockedBlock, 'bio-surface-thickness-input')[0].disabled, true)
  const notice = findByClass(lockedBlock, 'bio-surface-thickness-notice')[0]
  assert.ok(notice, '禁用必须给出原因，而不是静默灰掉')
  assert.match(notice.textContent, /解锁/u)

  // 引用框架截面：输入禁用 + 指引去定义对话框。
  const frameSectionDocument = surfaceDocument({
    section: { id: 60, name: '梁截面', kind: 'frame', shape: 'rect', params: { b: 0.3, h: 0.6 } },
  })
  const frameRoot = renderDom(
    renderProperties({ document: frameSectionDocument, selection: { kind: 'member', id: 60 } }),
    createStubDocument(),
  )
  const frameBlock = findByClass(frameRoot, 'bio-properties-surface-thickness')[0]
  assert.equal(findByClass(frameBlock, 'bio-surface-thickness-input')[0].disabled, true)
  assert.match(findByClass(frameBlock, 'bio-surface-thickness-notice')[0].textContent, /定义 → 截面/u)
  assert.equal(findByTag(frameBlock, 'input').length, 1)
})
