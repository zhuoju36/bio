import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  buildMemberOrientation,
  buildProperties,
  formatOrigin,
  renderProperties,
  sectionDimensions,
} from '../properties.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
import { setUnitSystem, toDisplayPoint, unitSystemId } from '../units.js'
import { renderDom } from '../vdom.js'
import {
  MATERIAL_C30,
  SECTION_LIBRARY,
  SECTION_RECT,
  sampleDocument,
  sampleDocumentV6,
  v7Fixture,
} from './fixtures.js'

/** 取一行字段值；没有该行返回 undefined（让"少一行"也能被断言出来）。 */
function valueOf(properties, label) {
  return properties.rows.find((row) => row.label === label)?.value
}

test('属性：选中构件时展开截面尺寸（m → mm）与材料 E、密度、来源', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
  })
  assert.equal(properties.empty, false)
  assert.match(properties.title, /C1/)
  assert.equal(valueOf(properties, t('workbench.section')), 'KL-1 300×600 #sec-10')
  assert.equal(valueOf(properties, t('workbench.dimensions')), '300×600 · C30')
  assert.equal(valueOf(properties, t('workbench.elastic-modulus')), 'C30 30 GPa')
  assert.equal(valueOf(properties, t('workbench.density')), 'C30 24.5166 kN/m³')
  assert.equal(valueOf(properties, t('workbench.material-source')), t('workbench.manual-origin'))
})

test('属性：截面来源按手填备注显示，库来源显示库 id/版本/条目', () => {
  assert.equal(formatOrigin(SECTION_RECT.origin), '手工填写（结构平面图）')
  assert.equal(formatOrigin(SECTION_LIBRARY.origin), '库 gb-cn 2024-11 · 条目 HW300x300')
  assert.equal(formatOrigin(undefined), t('workbench.manual-origin'))
  assert.equal(formatOrigin({ kind: 'library' }), '库 未知库 版本未知 · 条目 未知')
  assert.equal(formatOrigin({ kind: '外星来源' }), '未知来源（外星来源）')
})

test('属性：选中截面显示名称、形状、mm 尺寸与来源', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'section', id: 'sec-11' },
  })
  assert.equal(valueOf(properties, t('workbench.link.name')), 'HW300×300')
  assert.equal(valueOf(properties, t('workbench.properties.section-family')), '框架截面')
  assert.match(valueOf(properties, t('workbench.dimensions')), /H 300×300×10×15 · C30/)
  assert.equal(valueOf(properties, t('workbench.source')), '库 gb-cn 2024-11 · 条目 HW300x300')
})

test('属性：选中材料显示 E、密度、泊松比、线膨胀系数', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'material', id: 'mat-20' },
  })
  assert.equal(valueOf(properties, t('workbench.elastic-modulus')), '30 GPa')
  assert.equal(valueOf(properties, t('workbench.density')), '24.5166 kN/m³')
  assert.equal(valueOf(properties, t('workbench.poisson-ratio')), '0.2')
  assert.equal(valueOf(properties, t('workbench.thermal-expansion')), '0.00001 1/℃')
})

test('属性：未选中时给出操作提示，而不是空白', () => {
  const properties = buildProperties({ document: sampleDocument(), selection: null })
  assert.equal(properties.rows.length, 0)
  assert.match(properties.message, /未选中实体/)
})

test('属性：选中实体已被删除时明确说"不在当前文档中"', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 999 },
  })
  assert.match(properties.message, /构件 #999 不在当前文档中/)
})

test('属性：构件引用的截面/材料缺失时如实显示，不回退到默认值', () => {
  const document = sampleDocument()
  document.members = [
    { id: 1, kind: 'frame', name: '孤儿构件', sectionId: 'sec-999', joints: [1, 2] },
  ]
  document.frameSections = []
  document.surfaceSections = []
  document.solidSections = []
  document.materials = []
  const properties = buildProperties({ document, selection: { kind: 'member', id: 1 } })
  assert.match(valueOf(properties, t('workbench.section')), /#sec-999（不在文档中）/)
  assert.equal(valueOf(properties, t('workbench.material')), t('workbench.unspecified'))
})

test('属性：未指定截面/材料是显式状态，不是"#undefined"', () => {
  const document = sampleDocument()
  document.members = [{ id: 1, kind: 'frame', name: '裸构件', joints: [1, 2] }]
  const properties = buildProperties({ document, selection: { kind: 'member', id: 1 } })
  assert.equal(valueOf(properties, t('workbench.section')), t('workbench.unspecified'))
  assert.equal(valueOf(properties, t('workbench.material')), t('workbench.unspecified'))
})

test('属性：材料 E 为 NaN 时显示破折号，不抛异常、不显示 NaN', () => {
  const document = sampleDocument()
  document.materials[0].elastic.E = Number.NaN
  assert.doesNotThrow(() => renderProperties({ document, selection: { kind: 'material', id: 'mat-20' } }))
  const properties = buildProperties({ document, selection: { kind: 'material', id: 'mat-20' } })
  assert.equal(valueOf(properties, t('workbench.elastic-modulus')), '—')
  assert.doesNotMatch(vnodeText(renderProperties({ document })), /NaN/)
})

test('属性：分组原样显示 kind 与 attributes，不内置种类语义', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'group', id: 30 },
  })
  assert.equal(valueOf(properties, t('workbench.link.name')), '北区')
  assert.equal(valueOf(properties, t('workbench.kind')), 'zone')
  // 楼层 / 层高这类字段语义属特化：通用属性面板不得按 kind 特判。
  assert.doesNotMatch(vnodeText(renderProperties({ document: sampleDocument() })), /层高/)
  assert.match(valueOf(properties, t('workbench.properties.title')), /"note":"B"/)
})

test('属性：未知选中类型给出可读消息，不静默空白', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'element', id: 1 },
  })
  assert.match(properties.message, /未知的选中类型「element」/)
})

test('属性：截面尺寸按 v8 parts 摘要显示（矩形给 300×600 · C30，H 给完整尺寸）', () => {
  const document = sampleDocument()
  assert.equal(sectionDimensions(document.frameSections[0], document.materials), '300×600 · C30')
  assert.equal(sectionDimensions(document.frameSections[1], document.materials), 'H 300×300×10×15 · C30')
  assert.equal(sectionDimensions({ family: 'surface', thickness: 0.15, parts: [] }, document.materials), 't=150 mm')
  assert.equal(sectionDimensions(null, document.materials), t('workbench.dimensions-missing'))
})

test('属性：选择 id 非有限、引用 id 非有限时不显示 #NaN / #undefined', () => {
  const document = sampleDocument()
  document.members = [{ id: 1, kind: 'frame', name: '坏引用', sectionId: Number.NaN, joints: [1, 2] }]
  const properties = buildProperties({ document, selection: { kind: 'member', id: 1 } })
  assert.equal(valueOf(properties, t('workbench.section')), t('workbench.unspecified'))
  assert.equal(valueOf(properties, t('workbench.material')), t('workbench.unspecified'))

  const missing = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: Number.NaN },
  })
  assert.match(missing.message, /构件 #\?/)
  assert.doesNotMatch(missing.message, /#NaN|#undefined/)
})

/* ─────────────────────────── 连接（Link） ─────────────────────────── */

function sampleDocumentWithLink() {
  return sampleDocument({
    links: [
      {
        id: 12,
        name: '端部弹簧',
        positions: [
          [6, 0, 4],
          [6, 0, 3.999],
        ],
        stiffness: [0, 0, 1e6, 0, 0, 0],
      },
    ],
  })
}

test('属性：选中连接显示编号/名称/两端坐标与 6 个刚度（0 = 不连接）', () => {
  const properties = buildProperties({
    document: sampleDocumentWithLink(),
    selection: { kind: 'link', id: 12 },
  })
  assert.equal(properties.title, '连接 #12 · 端部弹簧')
  assert.deepEqual(valueOf(properties, t('workbench.id')), '#12')
  assert.deepEqual(valueOf(properties, t('workbench.link.name')), '端部弹簧')
  assert.equal(valueOf(properties, t('workbench.link.endpoint1')), '(6.000, 0.000, 4.000)')
  assert.equal(valueOf(properties, t('workbench.link.endpoint2')), '(6.000, 0.000, 3.999)')
  // 6 个刚度行：平动 UX/UY/UZ、转动 RX/RY/RZ；0 明确写"不连接"。
  assert.equal(valueOf(properties, '平动 UX'), t('workbench.link.not-connected'))
  assert.equal(valueOf(properties, '平动 UZ'), '1e6 N/m')
  assert.equal(valueOf(properties, '转动 RX'), t('workbench.link.not-connected'))
  assert.equal(valueOf(properties, '转动 RZ'), t('workbench.link.not-connected'))
})

test('属性：连接选中不存在时明确说"不在当前文档中"', () => {
  const properties = buildProperties({
    document: sampleDocumentWithLink(),
    selection: { kind: 'link', id: 999 },
  })
  assert.match(properties.message, /连接 #999 不在当前文档中/)
})

/** 服务端 `/api/struct/state.warnings` 里一条悬空端点告警（原文逐字取自派生）。 */
function serverDanglingWarning(overrides = {}) {
  return {
    code: 'link-dangling-endpoint',
    message:
      '连接单元 #2（Link 12）的端点 j (6.000, 0.000, 3.999) 只被该连接单元引用，' +
      '没有其它构件或支座提供刚度——求解会因 MATRIX_SINGULAR 失败。' +
      '请让该端点连到构件/板，或改掉这条连接，或给这个点加一个支座' +
      '（当前支座只能锚在构件端点上，孤立结点不行）。',
    field: 'links[12].positions[1]',
    severity: 'warning',
    linkId: 12,
    end: 'j',
    ...overrides,
  }
}

test('属性：悬空告警只读快照 warnings，原文逐字显示（不本地重算）', () => {
  const warning = serverDanglingWarning()
  const view = {
    document: sampleDocumentWithLink(),
    selection: { kind: 'link', id: 12 },
    warnings: [warning],
  }
  const properties = buildProperties(view)
  assert.equal(properties.warnings.length, 1)
  assert.equal(properties.warnings[0].code, 'link-dangling-endpoint')
  const text = vnodeText(renderProperties(view))
  assert.match(text, /link-dangling-endpoint/)
  // 逐字一致：面板只加一行 code 前缀，不改写 message。
  assert.ok(text.includes(warning.message), '警示行必须逐字显示服务端 message')
  assert.match(text, /MATRIX_SINGULAR/)
  assert.match(text, /端点 j/)
})

test('属性：快照不含 warning 时不显示告警——即使文档几何上看起来悬空', () => {
  // 这条 Link 的 j 端 (6,0,3.999) 不落在梁端上，按几何"看起来悬空"；
  // 但快照（服务端派生）没有给出 warning，面板就**不得**自己推断。
  const view = {
    document: sampleDocumentWithLink(),
    selection: { kind: 'link', id: 12 },
    warnings: [],
  }
  assert.deepEqual(buildProperties(view).warnings, [])
  const text = vnodeText(renderProperties(view))
  assert.doesNotMatch(text, /link-dangling-endpoint|MATRIX_SINGULAR/)
  assert.doesNotMatch(text, /去「指定」修改/, '属性面板不再有去指定入口')
})

test('属性：warnings 读不到 / 属于别的 Link 时都不显示告警', () => {
  const document = sampleDocumentWithLink()
  for (const warnings of [
    undefined,
    null,
    [serverDanglingWarning({ linkId: 13, field: 'links[13].positions[0]' })],
    [serverDanglingWarning({ code: 'taper-section-property-interpolation' })],
  ]) {
    const view = { document, selection: { kind: 'link', id: 12 }, warnings }
    assert.deepEqual(buildProperties(view).warnings, [], `warnings=${JSON.stringify(warnings)}`)
    assert.doesNotMatch(vnodeText(renderProperties(view)), /link-dangling-endpoint/)
  }
})

test('属性：连接只读——没有「编辑刚度…」按钮，只有「去『指定』修改」', () => {
  const view = { document: sampleDocumentWithLink(), selection: { kind: 'link', id: 12 } }
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(
    collectElements(root, (element) => element.className === 'bio-link-edit').length,
    0,
    '连接刚度编辑已迁到「指定」页，属性面板不得再留按钮',
  )
  assert.equal(editControls(root).length, 0, '面板里不得有任何输入控件或保存按钮')
  assert.equal(
    collectElements(root, (element) => element.className === 'bio-properties-goto-assign').length,
    0,
    '属性面板不再有「去『指定』修改」按钮',
  )
})

test('属性：v10 Link 显示 β / 显式局部轴 / 落地 / Link 属性（优先于旧六刚度）', () => {
  const document = sampleDocumentWithLink()
  const link = document.members.find((member) => member?.kind === 'link' && member.id === 12)
  assert.ok(link)
  Object.assign(link, {
    beta: Math.PI / 2,
    linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
    linkGround: true,
    linkPropertyId: 'lp-1',
  })
  document.linkProperties = [
    {
      id: 'lp-1',
      name: '隔震垫',
      type: 'linear',
      directions: {
        U1: { effectiveStiffness: 5 },
        U3: { effectiveStiffness: 1e6, effectiveDamping: 10 },
        R1: { effectiveStiffness: 0, fixed: true },
      },
    },
  ]
  const properties = buildProperties({ document, selection: { kind: 'link', id: 12 } })
  assert.equal(valueOf(properties, t('workbench.link.beta')), '90°')
  assert.match(valueOf(properties, t('workbench.link.link-axes')), /x 轴 \(1\.000, 0\.000, 0\.000\)/)
  assert.equal(valueOf(properties, t('workbench.link.link-ground')), '是（1 节点，j 端接地）')
  assert.equal(valueOf(properties, t('workbench.link.endpoint2')), '接地（j 端）')
  assert.equal(valueOf(properties, '类型'), '线性')
  assert.match(valueOf(properties, '方向 U3'), /ke=1e6 N\/m/)
  assert.match(valueOf(properties, '方向 U3'), /ce=10 N·s\/m/)
  assert.match(valueOf(properties, '方向 R1'), /固结/)
  // linkPropertyId 生效：不再把旧 stiffness 六行当权威显示，只明确标注被忽略。
  assert.equal(properties.rows.some((row) => row.label === '平动 UX'), false)
  assert.equal(
    valueOf(properties, t('workbench.link.property-legacy-ignored')),
    t('workbench.link.property-legacy-ignored-value'),
  )

  // 悬空属性引用：明确说明不在文档中，不回退到旧刚度。
  link.linkPropertyId = 'nope'
  const missing = buildProperties({ document, selection: { kind: 'link', id: 12 } })
  assert.match(valueOf(missing, t('workbench.link.property')), /属性 #nope（不在文档中）/)
  assert.equal(missing.rows.some((row) => row.label === '平动 UX'), false)
})

test('属性：不再提供「去『指定』修改」入口（面板自己不写文档）', () => {
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(
    collectElements(root, (element) => element.dataset?.action === 'goto-assign').length,
    0,
    '属性面板不再有去指定入口',
  )
  assert.equal(editControls(root).length, 0, '面板仍不得有编辑控件')
})

/* ───────────── 构件 β / 偏心：只读回显（编辑在「指定」页） ───────────── */

/** 面板里按 `data-field` 找一个元素。 */
function fieldElement(root, field) {
  return collectElements(root, (element) => element.dataset?.field === field)[0]
}

/** 面板里所有"会写文档"的控件：输入框 / 下拉 / 文本域 / 保存类按钮。 */
function editControls(root) {
  return collectElements(root, (element) => {
    if (element.tagName === 'INPUT' || element.tagName === 'SELECT' || element.tagName === 'TEXTAREA') {
      return true
    }
    const action = element.dataset?.action
    if (typeof action !== 'string') return false
    return /^save-|^apply-|^clear-|^edit-link$/.test(action)
  })
}

test('属性：选中杆件时 β / 偏心只读回显局部值，没有输入框', () => {
  const document = sampleDocument()
  // 梁 B1 是水平梁（p1→p2 沿 +X）；给它一个全局偏移 −Z 100 mm。
  document.members[2] = { ...document.members[2], offsets: { i: [0, 0, -0.1] } }
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  const betaRow = properties.rows.find((row) => row.label === 'β')
  const offsetRow = properties.rows.find((row) => row.label === t('workbench.offset'))
  assert.equal(betaRow?.edit, undefined, 'β 行不再带行内编辑标记')
  assert.equal(offsetRow?.edit, undefined, '偏心行不再带行内编辑标记')
  assert.equal(betaRow?.value, '0°')
  // 局部系：水平梁 v = +Z，所以全局 −Z 就是局部 v = −100 mm（与用户当初填的一致）。
  assert.match(offsetRow?.value ?? '', /i \(0, -100, 0\) mm/)
  assert.match(offsetRow?.value ?? '', /j \(0, 0, 0\) mm/)

  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(fieldElement(root, 'orientation-beta'), undefined, '不应再有 β 输入框')
  for (const field of [
    'orientation-i-x',
    'orientation-i-y',
    'orientation-i-z',
    'orientation-j-x',
    'orientation-j-y',
    'orientation-j-z',
  ]) {
    assert.equal(fieldElement(root, field), undefined, `不应再有偏心输入框 ${field}`)
  }
  assert.match(vnodeText(renderProperties({ document, selection: { kind: 'member', id: 3 } })), /mm/)
  assert.equal(editControls(root).length, 0)
})

test('属性：选中的 joint 显示结点坐标与引用计数（v7 joints 一等实体）', () => {
  const document = sampleDocument()
  // [0,0,4]：构件 1 的 j 端 + 构件 3 的 i 端 → 关联 2 根构件。
  const joint = document.joints.find(
    (candidate) =>
      candidate.coords[0] === 0 && candidate.coords[1] === 0 && candidate.coords[2] === 4,
  )
  assert.ok(joint, '夹具里应有 [0,0,4] 这个 joint')
  const properties = buildProperties({
    document,
    selection: { kind: 'node', id: joint.id },
  })
  assert.equal(properties.empty, false)
  const rows = new Map(properties.rows.map((row) => [row.label, row.value]))
  assert.equal(
    rows.get(t('workbench.coordinates')),
    `${toDisplayPoint(joint.coords)} m`,
    '属性面板必须直接显示 document.joints 里的坐标',
  )
  assert.equal(rows.get(t('workbench.node-members')), t('workbench.count-roots', { count: 2 }))
  assert.equal(rows.get(t('workbench.node-support')), t('workbench.node-support-free'))
  // 孤立 joint：没有构件引用，仍显示坐标（用户要能确认自己点画在哪）。
  const isolatedId = document.joints.length + 1
  const withIsolated = {
    ...document,
    joints: [...document.joints, { id: isolatedId, coords: [7, 0, 0] }],
  }
  const isolated = buildProperties({
    document: withIsolated,
    selection: { kind: 'node', id: isolatedId },
  })
  const isolatedRows = new Map(isolated.rows.map((row) => [row.label, row.value]))
  assert.equal(isolatedRows.get(t('workbench.coordinates')), `${toDisplayPoint([7, 0, 0])} m`)
  assert.equal(isolatedRows.get(t('workbench.node-members')), t('workbench.count-roots', { count: 0 }))
})

test('属性：结点坐标后缀单位跟随 UI 单位系统（m → mm）', () => {
  const previous = unitSystemId()
  try {
    setUnitSystem('kN-mm')
    const document = sampleDocument()
    const joint = document.joints[0]
    assert.ok(joint)
    const properties = buildProperties({
      document,
      selection: { kind: 'node', id: joint.id },
    })
    const rows = new Map(properties.rows.map((row) => [row.label, row.value]))
    assert.equal(
      rows.get(t('workbench.coordinates')),
      `${toDisplayPoint(joint.coords)} mm`,
      '数值按 mm 缩放，后缀必须是当前长度单位',
    )
  } finally {
    setUnitSystem(previous)
  }
})

test('属性：板 / 墙不出现 β / 偏心两行（schema 对它们报错）', () => {
  const document = sampleDocument()
  document.members[2] = { ...document.members[2], kind: 'surface' }
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  const labels = properties.rows.map((row) => row.label)
  assert.equal(labels.includes('β'), false, '面构件不应出现 β 行')
  assert.equal(labels.includes(t('workbench.offset')), false, '面构件不应出现偏心行')
  assert.equal(properties.orientationEdit, undefined)

  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(fieldElement(root, 'orientation-beta'), undefined)
  assert.equal(fieldElement(root, 'orientation-i-x'), undefined)
})

test('属性：几何 / β 变化后反算按当前局部轴显示（照实反算，不折成 0）', () => {
  // v7 的几何来自 joints：先在 v6 形状里把构件 3 改成竖向并加全局偏心，
  // 再整体构造成 v7（直接改 v7 成员的 points 不会改变 joint 坐标）。
  const base = sampleDocumentV6()
  const document = v7Fixture({
    ...base,
    members: base.members.map((member) =>
      member.id === 3
        ? { ...member, points: [[0, 0, 0], [0, 0, 4]], offsets: { i: [0, 0, -0.1] } }
        : member,
    ),
  })
  const vertical = document.members.find((member) => member.id === 3)
  const orientation = buildMemberOrientation({ document }, vertical)
  assert.ok(orientation)
  // 竖向柱：局部 e1 = +Z，全局 −Z 在局部系里是 x = −0.1。
  assert.ok(Math.abs(orientation.local.i[0] + 0.1) < 1e-12, JSON.stringify(orientation.local.i))
  assert.ok(Math.abs(orientation.local.i[2]) < 1e-12)

  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.match(
    properties.rows.find((row) => row.label === t('workbench.offset'))?.value ?? '',
    /i \(-100, 0, 0\) mm/,
  )
})

/** 一块四角面（复用 sampleDocument 的构件 3）。 */
function surfaceDocument() {
  const document = sampleDocument()
  document.members[2] = {
    ...document.members[2],
    kind: 'surface',
    corners: [
      [0, 0, 4],
      [6, 0, 4],
      [6, 6, 4],
      [0, 6, 4],
    ],
  }
  return document
}

/** 一个固定支座（v6 夹具输入 → 折叠成构件 1 i 端 joint 的结点属性）。 */
function supportDocument() {
  return sampleDocument({
    supports: [
      { id: 8, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
  })
}

test('属性：框架 / 面 / 支座 / 连接都只剩只读值与「去指定」引导', () => {
  const cases = [
    { document: sampleDocument(), selection: { kind: 'member', id: 3 } },
    { document: surfaceDocument(), selection: { kind: 'member', id: 3 } },
    { document: supportDocument(), selection: { kind: 'node', id: 1 } },
    { document: sampleDocumentWithLink(), selection: { kind: 'link', id: 12 } },
  ]
  for (const view of cases) {
    const root = renderDom(renderProperties(view), createStubDocument())
    assert.equal(
      editControls(root).length,
      0,
      `${view.selection.kind} 面板不得有输入控件 / 保存按钮`,
    )
  }
})

test('属性：所有选中类型都没有编辑控件——包括分组 / 刚性连接 / 截面 / 材料', () => {
  const withRigidLink = sampleDocument({
    rigidLinks: [
      {
        id: 13,
        positions: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
  })
  const cases = [
    { document: sampleDocument(), selection: { kind: 'member', id: 1 } },
    { document: surfaceDocument(), selection: { kind: 'member', id: 3 } },
    { document: supportDocument(), selection: { kind: 'node', id: 1 } },
    { document: sampleDocumentWithLink(), selection: { kind: 'link', id: 12 } },
    { document: withRigidLink, selection: { kind: 'rigid-link', id: 13 } },
    { document: sampleDocument(), selection: { kind: 'group', id: 30 } },
    { document: sampleDocument(), selection: { kind: 'section', id: 10 } },
    { document: sampleDocument(), selection: { kind: 'material', id: 20 } },
  ]
  for (const view of cases) {
    const root = renderDom(renderProperties(view), createStubDocument())
    const controls = collectElements(
      root,
      (element) =>
        element.tagName === 'INPUT' ||
        element.tagName === 'SELECT' ||
        element.tagName === 'TEXTAREA' ||
        element.tagName === 'BUTTON',
    )
    assert.equal(
      controls.length,
      0,
      `${view.selection.kind} 面板不得有任何输入 / 下拉 / 文本域 / 按钮`,
    )
  }
})
