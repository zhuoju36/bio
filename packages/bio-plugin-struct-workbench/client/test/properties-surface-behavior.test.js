/**
 * 属性面板「面行为」（`DocumentMember.surface.behavior`）：
 * 读值 / 只对面出现 / 写回既有编辑命令 / 锁定 / 非法 / 未实现状态。
 *
 * 这些用例锁的是**决策点**：
 *  - 只有 `surface` 出现下拉；frame / solid 没有（不造一个点了会报错的入口）；
 *  - 当前值来自文档（缺省 shell），写回走 `POST /api/struct/members`
 *    的既有 `edit()`（撤销 / 文档事件 / 与求解互斥都在服务端）；
 *  - 本地非法值、锁定态、无改动：零请求；
 *  - plate / membrane / solid 的"未实现"提示优先引用**服务端派生原文**，
 *    没有原文时只说明该行为的派生契约，不写死一句假话。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  SURFACE_BEHAVIOR_OPTIONS,
  buildProperties,
  buildSurfaceBehaviorEdit,
  renderProperties,
  submitMemberSurfaceBehavior,
} from '../properties.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

const CORNERS = [
  [0, 0, 4],
  [6, 0, 4],
  [6, 6, 4],
  [0, 6, 4],
]

/** 把 B1 改成面（四个角点 + 可选 surface.behavior）。 */
function surfaceDocument(behavior) {
  const document = sampleDocument()
  document.members = document.members.map((member) =>
    member.id === 3
      ? {
          ...member,
          kind: 'surface',
          corners: CORNERS,
          points: [CORNERS[0], CORNERS[2]],
          ...(behavior === undefined ? {} : { surface: { behavior } }),
        }
      : member,
  )
  return document
}

/** 把 B1 改成合法体块（8 点 → hex8；体块不引用截面）。 */
const SOLID_CUBE = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

function solidDocument() {
  const document = sampleDocument()
  document.members = document.members.map((member) =>
    member.id === 3
      ? { id: member.id, kind: 'solid', materialId: member.materialId, vertices: SOLID_CUBE }
      : member,
  )
  return document
}

function selectOf(root) {
  return collectElements(root, (element) => element.dataset?.field === 'member-surface-behavior')[0]
}

function applyButton(root) {
  return collectElements(root, (element) => element.dataset?.action === 'save-member-surface-behavior')[0]
}

function statusText(root) {
  return (
    collectElements(root, (element) => element.dataset?.role === 'surface-behavior-status')[0]
      ?.textContent ?? ''
  )
}

function noticeText(root, role) {
  return (
    collectElements(root, (element) => element.dataset?.role === role)[0]?.textContent ?? ''
  )
}

/** 记录请求的 fetch 替身（默认成功）。 */
function recordingFetch(respond = () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })) {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    return respond(url, init)
  }
  return { calls, fetch }
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test('面行为：可选值就是 shell / plate / membrane / none，顺序固定', () => {
  assert.deepEqual(SURFACE_BEHAVIOR_OPTIONS, ['shell', 'plate', 'membrane', 'none'])
})

test('面行为：面构件显示下拉，缺省值 shell；框架不出现编辑块', () => {
  const document = surfaceDocument()
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.ok(properties.surfaceBehaviorEdit, '面必须有 surfaceBehaviorEdit')
  assert.equal(properties.surfaceBehaviorEdit.value, 'shell')
  const row = properties.rows.find((item) => item.label === t('workbench.surfaceBehavior'))
  assert.equal(row?.value, t('workbench.surfaceBehavior.shell'))

  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(selectOf(root)?.value, 'shell')
  assert.ok(applyButton(root), '必须有「应用」按钮')

  // 框架没有这个入口。
  const frame = buildProperties({ document: sampleDocument(), selection: { kind: 'member', id: 3 } })
  assert.equal(frame.surfaceBehaviorEdit, undefined)
})

test('面行为：下拉选项带 value（原生 select 能读、能切）', () => {
  const document = surfaceDocument()
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  const options = collectElements(root, (element) => element.tagName === 'OPTION')
  assert.deepEqual(
    options.map((option) => option.value),
    ['shell', 'plate', 'membrane', 'none'],
  )
  assert.deepEqual(
    options.map((option) => option.textContent),
    [
      t('workbench.surfaceBehavior.shell'),
      t('workbench.surfaceBehavior.plate'),
      t('workbench.surfaceBehavior.membrane'),
      t('workbench.surfaceBehavior.none'),
    ],
  )
})

test('面行为：读取文档里的 plate / membrane / none；plate / membrane 正常可选、不再显示未实现', () => {
  for (const behavior of ['plate', 'membrane']) {
    const document = surfaceDocument(behavior)
    const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
    assert.equal(properties.surfaceBehaviorEdit.value, behavior)
    const root = renderDom(
      renderProperties({ document, selection: { kind: 'member', id: 3 } }),
      createStubDocument(),
    )
    assert.equal(selectOf(root).value, behavior)
    assert.equal(
      noticeText(root, 'surface-behavior-not-implemented'),
      '',
      'P4.1 接通后不能再显示"未实现"',
    )
    assert.equal(
      noticeText(root, 'surface-behavior-server-detail'),
      '',
      '没有派生错误时不能伪造一条服务端原文',
    )
  }

  const none = surfaceDocument('none')
  const noneRoot = renderDom(
    renderProperties({ document: none, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(selectOf(noneRoot).value, 'none')
  assert.match(noticeText(noneRoot, 'surface-behavior-load-only'), /只导荷/)
})

test('面行为：服务端派生原文（指向本构件）逐字显示，不写死提示', () => {
  const document = surfaceDocument('plate')
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    derivationError:
      'inclined-surface-requires-p4-2: 构件 3 是面，刚度行为 plate，但它不是轴对齐面：法向 e3 = (0, 0.7071, 0.7071)。',
  }
  const properties = buildProperties(view)
  assert.match(properties.surfaceBehaviorEdit.serverError, /inclined-surface-requires-p4-2/)
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.match(
    noticeText(root, 'surface-behavior-server-detail'),
    /inclined-surface-requires-p4-2/,
    '错误原文必须逐字显示（倾斜面错误码与法向都要可见）',
  )
})

test('面行为：派生原文指向别的构件时不冒充本构件的错误', () => {
  const document = surfaceDocument('plate')
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    derivationError: 'solid-density-missing: 构件 9（solid）引用的材料缺少密度。',
  }
  const properties = buildProperties(view)
  assert.equal(properties.surfaceBehaviorEdit.serverError, undefined)
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(noticeText(root, 'surface-behavior-server-detail'), '')
  assert.equal(
    noticeText(root, 'surface-behavior-not-implemented'),
    '',
    '别的构件的错误不能让这个面显示"未实现"',
  )
})

test('面行为：写回走 /api/struct/members 的既有命令并刷新（一次请求）', async () => {
  const document = surfaceDocument()
  const { calls, fetch } = recordingFetch()
  let refreshed = 0
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    api: { fetch },
    refresh: () => {
      refreshed += 1
    },
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  selectOf(root).value = 'plate'
  applyButton(root).dispatch('click')
  await flush()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/struct/members')
  assert.deepEqual(calls[0].body, {
    action: 'update',
    id: 3,
    member: { surface: { behavior: 'plate' } },
  })
  assert.match(statusText(root), /已保存/)
  assert.equal(refreshed, 1, '成功后必须 refresh 面板')
})

test('面行为：无改动 / 非法值 / 锁定态都是零请求', async () => {
  // 无改动
  {
    const document = surfaceDocument('none')
    const { calls, fetch } = recordingFetch()
    const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
    const root = renderDom(renderProperties(view), createStubDocument())
    applyButton(root).dispatch('click')
    await flush()
    assert.equal(calls.length, 0, '值没变不该发请求')
    assert.equal(statusText(root), t('workbench.properties.surfaceBehavior.unchanged'))
  }
  // 非法值（外部把 select 改成未知值）
  {
    const document = surfaceDocument('shell')
    const { calls, fetch } = recordingFetch()
    const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
    const root = renderDom(renderProperties(view), createStubDocument())
    selectOf(root).value = 'beam'
    applyButton(root).dispatch('click')
    await flush()
    assert.equal(calls.length, 0, '非法值不该发请求')
    assert.equal(statusText(root), t('workbench.properties.surfaceBehavior.invalid'))
    const direct = await submitMemberSurfaceBehavior(view, 3, 'beam')
    assert.equal(direct.ok, false)
    assert.equal(direct.error.code, 'surface-behavior-invalid')
  }
  // 锁定态：控件保留但禁用，点「应用」只给原因
  {
    const document = surfaceDocument('shell')
    const { calls, fetch } = recordingFetch()
    const view = {
      document,
      selection: { kind: 'member', id: 3 },
      locked: true,
      api: { fetch },
      refresh: () => {},
    }
    const root = renderDom(renderProperties(view), createStubDocument())
    assert.equal(selectOf(root).disabled, true, '锁定态控件保留但禁用')
    selectOf(root).value = 'none'
    applyButton(root).dispatch('click')
    await flush()
    assert.equal(calls.length, 0, '锁定态零写请求')
    assert.match(statusText(root), /锁定/)
  }
})

test('面行为：服务端 issue（member-surface-*）按失败显示，不谎称已保存', async () => {
  const document = surfaceDocument('shell')
  const { fetch } = recordingFetch(() => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      issues: [{ code: 'member-surface-behavior-invalid', severity: 'error', message: '面行为非法' }],
    }),
  }))
  const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
  const root = renderDom(renderProperties(view), createStubDocument())
  selectOf(root).value = 'none'
  applyButton(root).dispatch('click')
  await flush()
  assert.equal(statusText(root), '面行为非法')
})

test('体块属性：单元类型 / 顶点数 / 截面不适用 / 铰接与 P5.2 边界', () => {
  const document = solidDocument()
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  const valueOf = (label) => properties.rows.find((item) => item.label === label)?.value

  assert.equal(valueOf(t('workbench.properties.solid.element')), 'hex8')
  assert.equal(valueOf(t('workbench.properties.solid.vertices')), '8')
  assert.equal(valueOf(t('workbench.section')), t('workbench.properties.solid.section-na'))
  // 体块没有截面尺寸 / 材料来源之外的截面行。
  assert.equal(properties.rows.some((item) => item.label === t('workbench.dimensions')), false)
  // 顶点坐标只读、按文档顺序给全（默认在"更多属性"折叠区，不在高频项里）。
  const vertexRows = properties.rows.filter((item) =>
    item.label.startsWith(t('workbench.properties.solid.vertex', { index: '1' }).replace('1', '')),
  )
  assert.equal(vertexRows.length, 8)
  assert.equal(vertexRows[0].value, '(0, 0, 0)')
  assert.equal(
    properties.highRows.some((item) => item.label === t('workbench.properties.solid.vertex', { index: '1' })),
    false,
    '8 个顶点不能挤进高频项',
  )
  // 连接假定必须写清"铰接"，能力边界写清 P5.2 暂不支持项。
  assert.ok(properties.solidNotes.some((note) => note.includes('铰接')))
  assert.ok(properties.solidNotes.some((note) => note.includes('P5.2')))
  // P5.2 已接通的能力要写"已接通"；未做项点名（不再有"未实现（等 P5）"式占位）。
  assert.ok(properties.solidNotes.some((note) => note.includes('已接通')))
  assert.ok(properties.solidNotes.some((note) => note.includes('hex8-tl')))
  assert.equal(properties.solidNotes.some((note) => /等 P5/.test(note)), false)
  // 不再有"实现状态 / 未实现（等 P5）"占位行。
  assert.equal(
    properties.rows.some((item) => /未实现|等 P5/.test(String(item.value))),
    false,
  )

  const root = renderDom(renderProperties({ document, selection: { kind: 'member', id: 3 } }), createStubDocument())
  const text = collectElements(root, () => true)
    .map((element) => element.textContent ?? '')
    .join('\n')
  assert.match(text, /铰接/)
  assert.match(text, /P5\.2/)
  assert.equal(selectOf(root), undefined, '体块没有面行为下拉')
})

test('体块属性：solid-* / member-vertices-* 诊断码显示人话名与服务端原文', () => {
  const document = solidDocument()
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    documentIssues: [
      {
        code: 'solid-density-missing',
        severity: 'error',
        subject: 3,
        message: '构件 3（solid）引用的材料缺少密度。',
      },
      {
        code: 'member-vertices-degenerate',
        severity: 'warning',
        subject: 3,
        message: '构件 3（solid）的顶点几何退化。',
      },
      {
        code: 'solid-density-missing',
        severity: 'error',
        subject: 99,
        message: '别的构件的问题，不应显示。',
      },
    ],
    warnings: [
      {
        code: 'solid-rotational-dof-auto-constrained',
        severity: 'warning',
        message: '实体结点没有转动自由度，rx/ry/rz 被隐式固定。',
      },
      {
        code: 'member-vertices-ignored',
        severity: 'warning',
        member: 77,
        message: '别的构件的问题，不应显示。',
      },
    ],
  }
  const properties = buildProperties(view)
  // 文档校验 2 条 + 模型级派生 warning 1 条；别的构件与重复项都不显示。
  assert.equal(properties.solidIssues.length, 3)
  assert.equal(properties.solidIssues[0].code, 'solid-density-missing')
  const root = renderDom(renderProperties(view), createStubDocument())
  const codes = collectElements(root, (element) => element.dataset?.code !== undefined).map(
    (element) => `${element.dataset.code}\n${element.textContent}`,
  )
  const density = codes.find((text) => text.includes('solid-density-missing')) ?? ''
  assert.match(density, /密度/, '已知 code 必须显示人话名')
  assert.match(density, /构件 3（solid）引用的材料缺少密度。/, '服务端原文逐字显示')
  assert.equal(codes.some((text) => text.includes('别的构件')), false, '别的构件的问题不混进来')
})

/* ───────────────── P6.2：三角面（3 角点 → shell3）───────────────── */

/** 把 B1 改成**三角面**（3 个角点，锚点 corners[0] / corners[2]）。 */
function triangleDocument(behavior) {
  const document = sampleDocument()
  const corners = [
    [0, 0, 4],
    [6, 0, 4],
    [0, 6, 4],
  ]
  document.members = document.members.map((member) =>
    member.id === 3
      ? {
          ...member,
          kind: 'surface',
          corners,
          points: [corners[0], corners[2]],
          ...(behavior === undefined ? {} : { surface: { behavior } }),
        }
      : member,
  )
  return document
}

test('面行为：三角面给 shell / plate / membrane 三个选项（只导荷仍 fail-closed）', () => {
  const edit = buildSurfaceBehaviorEdit({}, triangleDocument().members.find((m) => m.id === 3))
  assert.equal(edit.triangle, true)
  assert.deepEqual(edit.options, ['shell', 'plate', 'membrane'])
  assert.equal(edit.value, 'shell')
  // 四角面仍是四个选项：三角面的限制不能扩散到四角面。
  const quad = buildSurfaceBehaviorEdit({}, surfaceDocument().members.find((m) => m.id === 3))
  assert.equal(quad.triangle, false)
  assert.deepEqual(quad.options, SURFACE_BEHAVIOR_OPTIONS)
})

test('面行为：三角面渲染出"派生 shell3 / plate3 / membrane3 + 温度限制"的说明', () => {
  const document = triangleDocument()
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  const notices = collectElements(
    root,
    (element) => element.dataset?.role === 'surface-behavior-triangle',
  )
  assert.equal(notices.length, 1)
  assert.match(notices[0].textContent, /三角面/)
  assert.match(notices[0].textContent, /shell3/)
  assert.match(notices[0].textContent, /plate3/)
  assert.match(notices[0].textContent, /membrane3/)
  assert.match(notices[0].textContent, /倾斜/)
  assert.match(notices[0].textContent, /温度/)
})

test('三角面属性：单元类型按行为与分析类型显示 plate3 / membrane3（含共旋）', () => {
  const linear = triangleDocument('plate')
  const valueOf = (document) =>
    buildProperties({ document, selection: { kind: 'member', id: 3 } }).rows.find(
      (item) => item.label === t('workbench.properties.solid.element'),
    )?.value
  assert.equal(valueOf(linear), 'plate3', '线性三角板 → plate3')
  assert.equal(valueOf(triangleDocument('membrane')), 'membrane3', '线性三角膜 → membrane3')
  assert.equal(valueOf(triangleDocument('shell')), 'shell3', '三角壳仍是 shell3')

  const nonlinear = (document) => ({
    ...document,
    loadCases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        spec: { type: 'nonlinear-static' },
        loads: [],
      },
    ],
  })
  assert.equal(valueOf(nonlinear(triangleDocument('plate'))), 'plate3-corotational')
  assert.equal(valueOf(nonlinear(triangleDocument('membrane'))), 'membrane3-corotational')
  assert.equal(valueOf(nonlinear(triangleDocument('shell'))), 'shell3')
})

test('三角面属性：倾斜三角板提示"倾斜允许 / 自动局部基"（不再只对四角面提示）', () => {
  const document = triangleDocument('plate')
  document.members = document.members.map((member) =>
    member.id === 3
      ? {
          ...member,
          corners: [
            [0, 0, 4],
            [6, 0, 4],
            [0, 6, 8],
          ],
          points: [
            [0, 0, 4],
            [0, 6, 8],
          ],
        }
      : member,
  )
  const orientation = buildSurfaceBehaviorEdit(
    {},
    document.members.find((member) => member.id === 3),
  )
  assert.equal(orientation.triangle, true)
  assert.equal(orientation.inclined, true, '倾斜三角面必须被识别为 inclined')
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.match(noticeText(root, 'surface-behavior-inclined'), /倾斜面自动局部基|自动生成结点局部基/)
})

test('面几何：三角面显示只读角点坐标 + "网格编辑器归 P6.3"', () => {
  const document = triangleDocument()
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  const block = collectElements(
    root,
    (element) => element.dataset?.role === 'surface-geometry',
  )
  assert.equal(block.length, 1, '三角面要显示几何只读块')
  const points = collectElements(
    root,
    (element) => element.dataset?.role === 'surface-geometry-point',
  )
  assert.equal(points.length, 3)
  assert.match(points[0].textContent, /0, 0, 4/)
  assert.match(
    collectElements(root, (element) => element.dataset?.role === 'surface-geometry-readonly')[0]
      .textContent,
    /P6\.3/,
  )
})

test('面几何：四角面**不**冒追加的只读几何块（原有编辑行为保留）', () => {
  const document = surfaceDocument()
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.deepEqual(
    collectElements(root, (element) => element.dataset?.role === 'surface-geometry'),
    [],
  )
})

test('体块属性：材料非线性显示 hex8_j2，几何非线性显示 hex8-tl（P5.2b）', () => {
  const materialDoc = solidDocument()
  materialDoc.loadCases = [
    {
      name: '材料非线性',
      type: 'nonlinear-static',
      loads: [],
      spec: {
        type: 'nonlinear-static',
        numSteps: 20,
        tolerance: 1e-6,
        maxIterations: 50,
        loadApplication: 'full',
        nonlinearity: 'material',
      },
    },
  ]
  const material = buildProperties({
    document: materialDoc,
    selection: { kind: 'member', id: 3 },
  })
  const elementRow = material.rows.find(
    (row) => row.label === t('workbench.properties.solid.element'),
  )
  assert.equal(elementRow.value, 'hex8_j2')
  assert.ok(
    material.solidNotes.some((note) =>
      note.includes(t('workbench.properties.solid.material-nonlinear')),
    ),
    '材料非线性说明必须出现在体块属性里',
  )

  const geometricDoc = solidDocument()
  geometricDoc.loadCases = [
    {
      name: '几何非线性',
      type: 'nonlinear-static',
      loads: [],
      spec: {
        type: 'nonlinear-static',
        numSteps: 20,
        tolerance: 1e-6,
        maxIterations: 50,
        loadApplication: 'full',
      },
    },
  ]
  const geometric = buildProperties({
    document: geometricDoc,
    selection: { kind: 'member', id: 3 },
  })
  assert.equal(
    geometric.rows.find((row) => row.label === t('workbench.properties.solid.element')).value,
    'hex8-tl',
  )
  // 线性文档仍是 hex8（旧行为逐位不变）。
  const linear = buildProperties({ document: solidDocument(), selection: { kind: 'member', id: 3 } })
  assert.equal(
    linear.rows.find((row) => row.label === t('workbench.properties.solid.element')).value,
    'hex8',
  )
})
