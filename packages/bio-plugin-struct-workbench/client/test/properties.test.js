import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  buildMemberOrientation,
  buildProperties,
  createPropertiesUi,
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
        kind: 'frame',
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
    members: [{ id: 1, kind: 'frame', name: '裸构件', points: [[0, 0, 0]] }],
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
        kind: 'frame',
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

/* ───────────── 构件 β / 偏心：局部坐标行内编辑 ───────────── */

/** 面板里按 `data-field` 找一个元素。 */
function fieldElement(root, field) {
  return collectElements(root, (element) => element.dataset?.field === field)[0]
}

function roleElement(root, role) {
  return collectElements(root, (element) => element.dataset?.role === role)[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 一份记录请求的 fetch 替身；`respond` 决定每次响应。 */
function recordingFetch(respond = () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })) {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, init })
    return respond(url, init)
  }
  return { calls, fetch }
}

test('属性：选中杆件时 β / 偏心两行可编辑，回显的是局部值', () => {
  const document = sampleDocument()
  // 梁 B1 是水平梁（p1→p2 沿 +X）；给它一个全局偏移 −Z 100 mm。
  document.members[2] = { ...document.members[2], offsets: { i: [0, 0, -0.1] } }
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  const betaRow = properties.rows.find((row) => row.label === 'β')
  const offsetRow = properties.rows.find((row) => row.label === t('workbench.offset'))
  assert.equal(betaRow?.edit, 'beta')
  assert.equal(offsetRow?.edit, 'offsets')
  assert.equal(betaRow?.value, '0°')
  // 局部系：水平梁 v = +Z，所以全局 −Z 就是局部 z = −100 mm（与用户当初填的一致）。
  assert.match(offsetRow?.value ?? '', /i \(0, 0, -100\) mm/)
  assert.match(offsetRow?.value ?? '', /j \(0, 0, 0\) mm/)

  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.ok(fieldElement(root, 'orientation-beta'), 'β 应有输入框')
  for (const field of [
    'orientation-i-x',
    'orientation-i-y',
    'orientation-i-z',
    'orientation-j-x',
    'orientation-j-y',
    'orientation-j-z',
  ]) {
    assert.ok(fieldElement(root, field), `应有偏心输入框 ${field}`)
  }
  assert.ok(roleElement(root, 'orientation-global-i'), '应有换算后的全局值预览')
  assert.match(vnodeText(renderProperties({ document, selection: { kind: 'member', id: 3 } })), /mm/)
})

test('属性：板 / 墙不出现 β / 偏心两行（schema 对它们报错）', () => {
  for (const kind of ['surface', 'surface']) {
    const document = sampleDocument()
    document.members[2] = { ...document.members[2], kind }
    const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
    const labels = properties.rows.map((row) => row.label)
    assert.equal(labels.includes('β'), false, `${kind} 不应出现 β 行`)
    assert.equal(labels.includes(t('workbench.offset')), false, `${kind} 不应出现偏心行`)
    assert.equal(properties.orientationEdit, undefined)

    const root = renderDom(
      renderProperties({ document, selection: { kind: 'member', id: 3 } }),
      createStubDocument(),
    )
    assert.equal(fieldElement(root, 'orientation-beta'), undefined)
    assert.equal(fieldElement(root, 'orientation-i-x'), undefined)
  }
})

test('属性：β 30° + 局部偏心 i x = 100 mm → 提交体是弧度与全局米', async () => {
  const document = sampleDocument()
  const { calls, fetch } = recordingFetch()
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    api: { fetch },
    refresh: () => {},
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  fieldElement(root, 'orientation-beta').value = '30'
  fieldElement(root, 'orientation-i-z').value = '0'
  fieldElement(root, 'orientation-i-x').value = '100'
  fieldElement(root, 'orientation-i-y').value = '0'
  fieldElement(root, 'orientation-j-x').value = '0'
  fieldElement(root, 'orientation-j-y').value = '0'
  fieldElement(root, 'orientation-j-z').value = '0'
  collectElements(root, (element) => element.dataset?.action === 'save-member-orientation')[0].dispatch(
    'click',
  )
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/struct/members')
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.action, 'update')
  assert.equal(body.id, 3)
  assert.ok(Math.abs(body.member.beta - Math.PI / 6) < 1e-12, `β 应是弧度：${body.member.beta}`)
  // 水平梁：局部 x 沿全局 +X，所以 100 mm → (0.1, 0, 0) m（β 不改轴向分量）。
  assert.ok(Math.abs(body.member.offsets.i[0] - 0.1) < 1e-12, JSON.stringify(body.member.offsets.i))
  assert.ok(Math.abs(body.member.offsets.i[1]) < 1e-12)
  assert.ok(Math.abs(body.member.offsets.i[2]) < 1e-12)
  assert.deepEqual(body.member.offsets.j.map((value) => Math.abs(value) < 1e-12), [true, true, true])
})

test('属性：只改 β 时不重发 offsets（未动字段不写回）', async () => {
  const document = sampleDocument()
  const { calls, fetch } = recordingFetch()
  const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
  const root = renderDom(renderProperties(view), createStubDocument())
  fieldElement(root, 'orientation-beta').value = '90'
  collectElements(root, (element) => element.dataset?.action === 'save-member-orientation')[0].dispatch(
    'click',
  )
  await flush()
  assert.equal(calls.length, 1)
  const body = JSON.parse(calls[0].init.body)
  assert.ok(Math.abs(body.member.beta - Math.PI / 2) < 1e-12)
  assert.equal(Object.prototype.hasOwnProperty.call(body.member, 'offsets'), false)
})

test('属性：保存失败保留用户输入并显示可操作原因（不静默回滚）', async () => {
  const document = sampleDocument()
  const reason = '构件 3（beam）在几何非线性分析（nonlinear-static）下给出了 beta=0.5236；请改用 linear 分析。'
  const { calls, fetch } = recordingFetch(() => ({
    ok: false,
    status: 400,
    json: async () => ({ ok: false, issues: [{ code: 'member-beta-nonlinear', message: reason }] }),
  }))
  const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
  const root = renderDom(renderProperties(view), createStubDocument())
  const betaInput = fieldElement(root, 'orientation-beta')
  betaInput.value = '30'
  collectElements(root, (element) => element.dataset?.action === 'save-member-orientation')[0].dispatch(
    'click',
  )
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(betaInput.value, '30', '失败后输入框里的值必须保留')
  assert.match(roleElement(root, 'orientation-status').textContent, /nonlinear-static/)
})

test('属性：几何非线性下提前警告并阻止保存（不发请求）', async () => {
  const document = sampleDocument({ analysisConfig: { ...sampleDocument().analysisConfig, type: 'nonlinear-static' } })
  const { calls, fetch } = recordingFetch()
  const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.ok(roleElement(root, 'orientation-nonlinear'), '应有非线性 warning')
  fieldElement(root, 'orientation-beta').value = '30'
  collectElements(root, (element) => element.dataset?.action === 'save-member-orientation')[0].dispatch(
    'click',
  )
  await flush()
  assert.equal(calls.length, 0, '被阻止的保存不得发请求')
  assert.match(roleElement(root, 'orientation-status').textContent, /非线性|弧长法/)
  assert.equal(fieldElement(root, 'orientation-beta').value, '30', '被阻止时输入保留')
})

test('属性：β 与偏移同一次保存时按**新 β** 换算全局值', async () => {
  // 旧实现用渲染时的 β 换算：β 30°→90° 同改时，局部 z 会落到 30° 的方向上
  // （实测 +Y 0.05 而不是 0.1）。这条用例钉住"草稿 β 参与换算"。
  const document = sampleDocument()
  const { calls, fetch } = recordingFetch()
  const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
  const root = renderDom(renderProperties(view), createStubDocument())
  fieldElement(root, 'orientation-beta').value = '90'
  fieldElement(root, 'orientation-i-z').value = '-100'
  collectElements(root, (element) => element.dataset?.action === 'save-member-orientation')[0].dispatch(
    'click',
  )
  await flush()
  assert.equal(calls.length, 1)
  const body = JSON.parse(calls[0].init.body)
  assert.ok(Math.abs(body.member.beta - Math.PI / 2) < 1e-12)
  // 水平梁 β=90°：v = −Y，所以局部 z=−100 mm → 全局 +Y 0.1 m。
  assert.ok(Math.abs(body.member.offsets.i[1] - 0.1) < 1e-12, JSON.stringify(body.member.offsets.i))
  assert.ok(Math.abs(body.member.offsets.i[0]) < 1e-12)
  assert.ok(Math.abs(body.member.offsets.i[2]) < 1e-12)
})

test('属性：几何非线性下非零偏心同样阻止保存（beta=0 也不放行）', async () => {
  const document = sampleDocument({
    analysisConfig: { ...sampleDocument().analysisConfig, type: 'nonlinear-static' },
  })
  const { calls, fetch } = recordingFetch()
  const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
  const root = renderDom(renderProperties(view), createStubDocument())
  fieldElement(root, 'orientation-i-x').value = '100'
  collectElements(root, (element) => element.dataset?.action === 'save-member-orientation')[0].dispatch(
    'click',
  )
  await flush()
  assert.equal(calls.length, 0, '非零偏心在非线性下不得发请求')
  assert.match(roleElement(root, 'orientation-status').textContent, /几何非线性|弧长法/)
  assert.equal(fieldElement(root, 'orientation-i-x').value, '100', '被阻止时输入保留')
})

test('属性：几何 / β 变化后反算按当前局部轴显示并给出说明（不显示 0）', () => {
  const document = sampleDocument()
  const horizontal = { ...document.members[2], offsets: { i: [0, 0, -0.1] } }
  const ui = createPropertiesUi(() => {})
  ui.rememberOrientation(3, { i: [0, 0, -0.1], j: [0, 0, 0] }, 'test-guid')
  assert.equal(ui.orientationNote(horizontal, 'test-guid'), undefined, '没变时不应编造提示')

  // 同一根构件改成竖向：全局 −Z 在当前局部系里是 x = −0.1（照实反算，不是 0）。
  const vertical = { ...horizontal, points: [[0, 0, 0], [0, 0, 4]] }
  const orientation = buildMemberOrientation({ document, ui }, vertical)
  assert.ok(orientation)
  assert.ok(Math.abs(orientation.local.i[0] + 0.1) < 1e-12, JSON.stringify(orientation.local.i))
  assert.ok(Math.abs(orientation.local.i[2]) < 1e-12)
  assert.match(ui.orientationNote(vertical, 'test-guid') ?? '', /重新解释|unaffected|unchanged/)

  const root = renderDom(
    renderProperties({
      document: {
        ...document,
        members: document.members.map((member) => (member.id === 3 ? vertical : member)),
      },
      selection: { kind: 'member', id: 3 },
      ui,
    }),
    createStubDocument(),
  )
  const note = roleElement(root, 'orientation-stale')
  assert.ok(note, '应显示"按当前局部轴重新解释"的说明')
  assert.ok(note.textContent.length > 0)
  // 输入框里的值是新反算值（x = −100 mm），不是 0。
  assert.equal(fieldElement(root, 'orientation-i-x').value, '-100')
})
