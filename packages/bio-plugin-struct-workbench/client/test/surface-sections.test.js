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

const SURFACE_SECTION = { id: 60, name: '面 150', params: { thickness: 0.15 } }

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

/**
 * sampleDocument + 一块面。
 *
 * 面截面进 `surfaceSections`、框架截面留在 `frameSections`（ADR-0045）。
 * `overrides.section` 可以换一条面截面定义；`overrides.frameSection` 则把该
 * id 放进框架集合，用来测"面构件引用框架截面"这种非法但可能出现的旧数据。
 */
function surfaceDocument(overrides = {}) {
  const base = sampleDocument()
  const section = overrides.section ?? SURFACE_SECTION
  const inFrame = overrides.frameSection === true
  const member = overrides.member ?? surfaceMember(section.id)
  return {
    ...base,
    nextId: 200,
    frameSections: inFrame ? [...base.frameSections, section] : [...base.frameSections],
    surfaceSections: inFrame ? [...(base.surfaceSections ?? [])] : [...(base.surfaceSections ?? []), section],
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
  assert.equal(sectionLabel(document, { sectionId: 10, kind: 'frame' }), '300×600')
  assert.equal(sectionDefinitionLabel(document, 10, 'frame'), '300×600')
})

test('sectionLabel：面截面自动名 → t=150 mm（不重复名字）', () => {
  const document = surfaceDocument()
  assert.equal(sectionLabel(document, surfaceMember(60)), 't=150 mm')
  assert.equal(sectionDefinitionLabel(document, 60, 'surface'), 't=150 mm')
})

test('sectionLabel：面截面自定义名 → 名称 · t=150 mm', () => {
  const document = surfaceDocument({
    section: { id: 60, name: '屋面 150', params: { thickness: 0.15 } },
  })
  assert.equal(sectionLabel(document, surfaceMember(60)), '屋面 150 · t=150 mm')
})

test('sectionLabel：面截面缺厚度 / 引用悬空时不崩', () => {
  const document = surfaceDocument({ section: { id: 60, name: '面 150', params: {} } })
  assert.equal(sectionDefinitionLabel(document, 60, 'surface'), '面 150 · t=—')
  assert.equal(sectionLabel(document, { sectionId: 999, kind: 'surface' }), '#999（不在文档中）')
  assert.equal(sectionLabel(document, {}), t('workbench.unspecified'))
})

test('sectionLabel：两类截面不串（框架构件只看 frameSections、面构件只看 surfaceSections）', () => {
  const document = surfaceDocument()
  // 面构件引用面截面 → 厚度标签。
  assert.equal(sectionLabel(document, surfaceMember(60)), 't=150 mm')
  // 面构件引用框架截面（旧数据 / 畸形文档）：按面口径显示该截面名 + 厚度缺失，
  // 不会把 300×600 当成面的刚度来源。
  const forged = { ...surfaceMember(10), sectionId: 10 }
  assert.equal(sectionLabel(document, forged), 'KL-1 300×600 · t=—')
  // 框架构件引用框架截面 → b×h。
  assert.equal(sectionLabel(document, { sectionId: 10, kind: 'frame' }), '300×600')
})

/* ───────────────────── 定义对话框的数据层 ───────────────────── */

test('截面类型：两个选项（框架 / 面），草稿类别决定表单口径', () => {
  assert.deepEqual(
    SECTION_KIND_OPTIONS.map((item) => item.label),
    ['框架截面', '面截面'],
  )
  assert.equal(draftSectionKind({}), 'frame')
  assert.equal(draftSectionKind({ kind: 'surface' }), 'surface')
})

test('新建面截面草稿：只带 thickness', () => {
  assert.deepEqual(blankSectionDraft([], 'surface'), {
    name: '',
    kind: 'surface',
    shape: 'rect',
    params: { thickness: '' },
  })
})

test('sectionDraftOf：显式类别优先；面截面只保留厚度', () => {
  const surface = sectionDraftOf(
    { id: 60, name: '面 150', params: { thickness: 0.15 } },
    'surface',
  )
  assert.deepEqual(surface, {
    name: '面 150',
    kind: 'surface',
    shape: 'rect',
    params: { thickness: '0.15' },
  })
  // 旧调用点不给类别：按厚度推断成面截面（兼容）。
  assert.equal(sectionDraftOf({ id: 60, params: { thickness: 0.15 } }).kind, 'surface')
})

test('面截面校验：厚度必填且为正；不要求 b/h；残留形状参数明确报错；请求体不含 kind/shape', () => {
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

  const ok = validateSectionDraft({ name: '面 150', kind: 'surface', shape: 'rect', params: { thickness: '0.15' } })
  assert.deepEqual(ok.values, { name: '面 150', params: { thickness: 0.15 } })
})

test('框架截面草稿不保留厚度（thickness 属于面截面集合）', () => {
  const draft = sectionDraftOf(
    {
      id: 10,
      name: 'KL-1 300×600',
      shape: 'rect',
      params: { b: 0.3, h: 0.6, thickness: 0.2 },
    },
    'frame',
  )
  assert.equal(draft.kind, 'frame')
  assert.deepEqual(draft.params, { b: '0.3', h: '0.6' })
})

test('面截面默认名 / mm 显示 / 切形态保留厚度', () => {
  assert.equal(surfaceSectionAutoName(200), '面 200')
  assert.equal(surfaceSectionAutoName(0), '')
  assert.equal(surfaceThicknessMmText({ params: { thickness: '0.2' } }), '200')
  assert.equal(surfaceThicknessMmText({ params: { thickness: '' } }), '')
  assert.deepEqual(reshapeSurfaceDraftParams({ params: { b: '0.3', h: '0.6', thickness: '0.2' } }), {
    thickness: '0.2',
  })
})

/* ─────────────────────── 模型树 / 构件表 ─────────────────────── */

test('模型树：框架 / 面截面是两个组，各自计数与标签独立', () => {
  const document = surfaceDocument()
  const model = buildModelTree({
    document,
    definitionsUsage: {
      frameSections: { 10: 3, 11: 1 },
      surfaceSections: { 60: 1 },
      materials: { 20: 5 },
    },
    definitionFilter: { kind: 'section', id: 60 },
  })
  const frameGroup = model.groups.find((group) => group.key === 'frame-sections')
  const surfaceGroup = model.groups.find((group) => group.key === 'surface-sections')
  assert.ok(frameGroup && surfaceGroup, '模型树必须有「框架截面」「面截面」两组')
  assert.equal(frameGroup.count, document.frameSections.length)
  assert.equal(surfaceGroup.count, document.surfaceSections.length)

  const frameLabels = frameGroup.items.map((item) => item.label)
  const surfaceLabels = surfaceGroup.items.map((item) => item.label)
  assert.ok(frameLabels.includes('300×600'), frameLabels.join(' / '))
  assert.ok(surfaceLabels.includes('t=150 mm'), surfaceLabels.join(' / '))
  assert.equal(frameLabels.includes('t=150 mm'), false, '面截面不能出现在框架组')
  assert.equal(surfaceLabels.includes('300×600'), false, '框架截面不能出现在面组')

  const surfaceRow = surfaceGroup.items.find((item) => item.id === 60)
  assert.equal(surfaceRow.kind, 'section')
  assert.equal(surfaceRow.selected, true, '点击定义过滤后面截面行必须显示为选中')
  assert.match(surfaceRow.detail, /1 根引用|引用/u)
})

test('构件表：框架构件的截面列仍显示 b×h（面截面数据不串到框架行）', () => {
  const document = surfaceDocument()
  const table = buildMemberTable({ document })
  const row = rowOf(table, 1)
  assert.equal(row[1], '框架')
  assert.equal(row[3], '300×600')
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

test('属性面板：面构件引用框架截面时厚度行显示 —并说明去定义对话框改', () => {
  const document = surfaceDocument({
    section: { id: 60, name: '梁截面', shape: 'rect', params: { b: 0.3, h: 0.6 } },
    frameSection: true,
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
  const edit = buildSurfaceThicknessEdit(
    view,
    view.document.members.at(-1),
    view.document.surfaceSections.at(-1),
  )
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
    section: { id: 60, name: '梁截面', shape: 'rect', params: { b: 0.3, h: 0.6 } },
    frameSection: true,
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
