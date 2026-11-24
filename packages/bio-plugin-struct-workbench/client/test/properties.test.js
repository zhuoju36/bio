import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  buildProperties,
  formatOrigin,
  renderProperties,
  sectionDimensions,
} from '../properties.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import {
  MATERIAL_C30,
  SECTION_LIBRARY,
  SECTION_RECT,
  sampleDocument,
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
  assert.equal(valueOf(properties, t('workbench.section')), 'KL-1 300×600 #10')
  assert.equal(valueOf(properties, t('workbench.dimensions')), '宽 300 mm × 高 600 mm')
  assert.equal(valueOf(properties, t('workbench.elastic-modulus')), '3e7 kN/m²')
  assert.equal(valueOf(properties, t('workbench.density')), '2500 kg/m³')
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
    selection: { kind: 'section', id: 11 },
  })
  assert.equal(valueOf(properties, t('workbench.link.name')), 'HW300×300')
  assert.equal(valueOf(properties, t('workbench.shape')), 'H')
  assert.match(valueOf(properties, t('workbench.dimensions')), /h 300 mm/)
  assert.match(valueOf(properties, t('workbench.dimensions')), /tw 10 mm/)
  assert.equal(valueOf(properties, t('workbench.source')), '库 gb-cn 2024-11 · 条目 HW300x300')
})

test('属性：选中材料显示 E、密度、泊松比、线膨胀系数', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'material', id: 20 },
  })
  assert.equal(valueOf(properties, t('workbench.elastic-modulus')), '3e7 kN/m²')
  assert.equal(valueOf(properties, t('workbench.density')), '2500 kg/m³')
  assert.equal(valueOf(properties, t('workbench.poisson-ratio')), '0.2')
  assert.equal(valueOf(properties, t('workbench.thermal-expansion')), '0.00001 1/K')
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
  const document = sampleDocument({
    members: [
      {
        id: 1,
        kind: 'beam',
        name: '孤儿构件',
        sectionId: 999,
        materialId: 888,
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
      },
    ],
    sections: [],
    materials: [],
  })
  const properties = buildProperties({ document, selection: { kind: 'member', id: 1 } })
  assert.match(valueOf(properties, t('workbench.section')), /#999（不在文档中）/)
  assert.match(valueOf(properties, t('workbench.material')), /#888（不在文档中）/)
})

test('属性：未指定截面/材料是显式状态，不是"#undefined"', () => {
  const document = sampleDocument({
    members: [{ id: 1, kind: 'beam', name: '裸构件', points: [[0, 0, 0]] }],
  })
  const properties = buildProperties({ document, selection: { kind: 'member', id: 1 } })
  assert.equal(valueOf(properties, t('workbench.section')), t('workbench.unspecified'))
  assert.equal(valueOf(properties, t('workbench.material')), t('workbench.unspecified'))
})

test('属性：材料 E 为 NaN 时显示破折号，不抛异常、不显示 NaN', () => {
  const document = sampleDocument({
    materials: [{ ...MATERIAL_C30, E: Number.NaN }],
  })
  assert.doesNotThrow(() => renderProperties({ document, selection: { kind: 'material', id: 20 } }))
  const properties = buildProperties({ document, selection: { kind: 'material', id: 20 } })
  assert.equal(valueOf(properties, t('workbench.elastic-modulus')), '—')
  assert.doesNotMatch(vnodeText(renderProperties({ document })), /NaN/)
})

test('属性：分组显示标高与层高，属性 JSON 原样可见', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'group', id: 30 },
  })
  assert.equal(valueOf(properties, t('workbench.link.name')), '2层')
  assert.equal(valueOf(properties, t('workbench.kind')), t('workbench.group.storey'))
  assert.equal(valueOf(properties, t('workbench.elevation')), '4 m')
  assert.equal(valueOf(properties, t('workbench.storey-height')), '3.6 m')
  assert.match(valueOf(properties, t('workbench.properties.title')), /"elevation":4/)
})

test('属性：未知选中类型给出可读消息，不静默空白', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'element', id: 1 },
  })
  assert.match(properties.message, /未知的选中类型「element」/)
})

test('属性：矩形截面尺寸按"宽 × 高"显示，其他形状按键值展开', () => {
  assert.equal(sectionDimensions(SECTION_RECT), '宽 300 mm × 高 600 mm')
  assert.match(sectionDimensions(SECTION_LIBRARY), /^h 300 mm · b 300 mm · tw 10 mm · tf 15 mm$/)
  assert.equal(sectionDimensions({ shape: 'rect', params: {} }), t('workbench.dimensions-missing'))
  assert.equal(sectionDimensions({ shape: 'rect', params: { b: 'x', h: null } }), t('workbench.dimensions-missing'))
})

test('属性：选择 id 非有限、引用 id 非有限时不显示 #NaN / #undefined', () => {
  const document = sampleDocument({
    members: [
      {
        id: 1,
        kind: 'beam',
        name: '坏引用',
        sectionId: Number.NaN,
        materialId: Number.POSITIVE_INFINITY,
        points: [],
      },
    ],
  })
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
  assert.match(text, /编辑刚度…/, '没有告警不影响编辑按钮')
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

test('属性：「编辑刚度…」按钮派发 bio:struct-link-edit（打开同一个对话框）', () => {
  const previous = globalThis.window
  const events = []
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  try {
    const document = createStubDocument()
    const view = { document: sampleDocumentWithLink(), selection: { kind: 'link', id: 12 } }
    const root = renderDom(renderProperties(view), document)
    const button = collectElements(root, (element) => element.className === 'bio-link-edit')[0]
    assert.ok(button, '应有「编辑刚度…」按钮')
    button.dispatch('click')
    const edits = events.filter((event) => event.type === 'bio:struct-link-edit')
    assert.equal(edits.length, 1)
    assert.equal(edits[0].detail.link.id, 12)
  } finally {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
})
