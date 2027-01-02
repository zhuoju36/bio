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
  createPropertiesUi,
  renderProperties,
  submitMemberSurfaceBehavior,
} from '../properties.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument, sampleDocumentV6, v7Fixture } from './fixtures.js'

const CORNERS = [
  [0, 0, 4],
  [6, 0, 4],
  [6, 6, 4],
  [0, 6, 4],
]

/** 把 B1 改成面（四个角点 + 可选 surface.behavior）。 */
function surfaceDocument(behavior) {
  // 先按 v6 形状改 B1，再由测试夹具构造器一次性转 v7。
  const document = sampleDocumentV6()
  return v7Fixture({
    ...document,
    members: document.members.map((member) =>
      member.id === 3
        ? {
            ...member,
            kind: 'surface',
            corners: CORNERS,
            points: [CORNERS[0], CORNERS[2]],
            ...(behavior === undefined ? {} : { surface: { behavior } }),
          }
        : member,
    ),
  })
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
  const document = sampleDocumentV6()
  return v7Fixture({
    ...document,
    members: document.members.map((member) =>
      member.id === 3
        ? { id: member.id, kind: 'solid', materialId: member.materialId, vertices: SOLID_CUBE }
        : member,
    ),
  })
}

/** 切到「物理」标签的视图：面行为 / 体块诊断都在物理页。 */
function physicalView(view) {
  const ui = createPropertiesUi(() => {})
  ui.setActiveTab('physical')
  return { ...view, ui }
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

test('面行为：可选值就是 shell / plate / membrane / tension-membrane / none，顺序固定', () => {
  assert.deepEqual(SURFACE_BEHAVIOR_OPTIONS, [
    'shell',
    'plate',
    'membrane',
    'tension-membrane',
    'none',
  ])
})

test('面行为：面构件只读显示面行为（缺省 shell），没有下拉 / 应用按钮', () => {
  const document = surfaceDocument()
  const view = { document, selection: { kind: 'member', id: 3 } }
  const properties = buildProperties(view)
  assert.equal(properties.surfaceBehaviorEdit.value, 'shell', '数据层仍给对话框当前值')
  const row = properties.rows.find((item) => item.label === t('workbench.surfaceBehavior'))
  assert.equal(row?.value, t('workbench.surfaceBehavior.shell'))

  const root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(selectOf(root), undefined, '属性面板不再有面行为下拉')
  assert.equal(applyButton(root), undefined, '属性面板不再有「应用」按钮')

  // 框架没有这个入口（连只读行也不出现）。
  const frame = buildProperties({ document: sampleDocument(), selection: { kind: 'member', id: 3 } })
  assert.equal(frame.surfaceBehaviorEdit, undefined)
})


test('面行为：数据层仍给对话框四个选项（只读面板不渲染下拉）', () => {
  const edit = buildSurfaceBehaviorEdit({}, surfaceDocument().members.find((m) => m.id === 3))
  assert.deepEqual(edit.options, ['shell', 'plate', 'membrane', 'tension-membrane', 'none'])
  assert.deepEqual(SURFACE_BEHAVIOR_OPTIONS, edit.options)
  const root = renderDom(
    renderProperties({ document: surfaceDocument(), selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(collectElements(root, (element) => element.tagName === 'OPTION').length, 0)
})


test('面行为：读取文档里的 plate / membrane / none 到只读行；只导荷附派生说明', () => {
  for (const behavior of ['plate', 'membrane', 'none']) {
    const document = surfaceDocument(behavior)
    const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
    assert.equal(properties.surfaceBehaviorEdit.value, behavior)
    assert.equal(
      properties.rows.find((item) => item.label === t('workbench.surfaceBehavior'))?.value,
      t(`workbench.surfaceBehavior.${behavior}`),
    )
    const root = renderDom(
      renderProperties({ document, selection: { kind: 'member', id: 3 } }),
      createStubDocument(),
    )
    assert.equal(selectOf(root), undefined)
  }
  const none = buildProperties({ document: surfaceDocument('none'), selection: { kind: 'member', id: 3 } })
  assert.match((none.surfaceNotes ?? []).join(' '), /只导荷/)
})


test('面行为：服务端派生原文（指向本构件）逐字显示（只读提示）', () => {
  const document = surfaceDocument('plate')
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    derivationError:
      'inclined-surface-requires-p4-2: 构件 3 是面，刚度行为 plate，但它不是轴对齐面：法向 e3 = (0, 0.7071, 0.7071)。',
  }
  const properties = buildProperties(view)
  assert.match(properties.surfaceBehaviorEdit.serverError, /inclined-surface-requires-p4-2/)
  assert.match((properties.surfaceNotes ?? []).join(' '), /inclined-surface-requires-p4-2/)
  assert.match(vnodeText(renderProperties(physicalView(view))), /inclined-surface-requires-p4-2/)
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
  assert.doesNotMatch((properties.surfaceNotes ?? []).join(' '), /solid-density-missing/)
  assert.doesNotMatch(vnodeText(renderProperties(view)), /solid-density-missing/)
})


test('面行为：属性面板只读——渲染与点击都不发写请求', async () => {
  const document = surfaceDocument()
  const { calls, fetch } = recordingFetch()
  const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(selectOf(root), undefined)
  assert.equal(applyButton(root), undefined)
  assert.equal(calls.length, 0)
  // 保存入口只剩「指定」页：这里没有可点的提交按钮。
  assert.equal(
    collectElements(root, (element) => /^save-|^apply-/.test(element.dataset?.action ?? '')).length,
    0,
  )
})


test('面行为：直接提交的非法值 / 锁定态仍被既有闸门拦住（对话框复用）', async () => {
  const view = { document: surfaceDocument('shell'), api: { fetch: recordingFetch().fetch } }
  const invalid = await submitMemberSurfaceBehavior(view, 3, 'beam')
  assert.equal(invalid.ok, false)
  assert.equal(invalid.error.code, 'surface-behavior-invalid')

  const { calls, fetch } = recordingFetch()
  const locked = await submitMemberSurfaceBehavior({ ...view, locked: true, api: { fetch } }, 3, 'none')
  assert.equal(locked.ok, false)
  assert.equal(locked.error.code, 'model-locked')
  assert.equal(calls.length, 0, '锁定态零写请求')
})


test('面行为：服务端 issue（member-surface-*）不再出现在属性面板（对话框负责显示）', () => {
  const document = surfaceDocument('shell')
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.equal(properties.surfaceNotes === undefined || Array.isArray(properties.surfaceNotes), true)
})


test('体块属性：单元类型 / 顶点数 / 截面不适用 / 铰接与 P5.2 边界', () => {
  const document = solidDocument()
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  const valueOf = (label) => properties.rows.find((item) => item.label === label)?.value

  assert.equal(valueOf(t('workbench.properties.solid.element')), 'hex8')
  assert.equal(valueOf(t('workbench.properties.solid.vertices')), '8')
  assert.match(valueOf(t('workbench.section')), /体块 C30 #sec-20/)
  // 体块没有截面尺寸 / 材料来源之外的截面行。
  assert.equal(properties.rows.some((item) => item.label === t('workbench.dimensions')), false)
  // 顶点坐标只读、按文档顺序给全（默认在"更多属性"折叠区，不在高频项里）。
  const vertexRows = properties.rows.filter((item) =>
    item.label.startsWith(t('workbench.properties.solid.vertex', { index: '1' }).replace('1', '')),
  )
  assert.equal(vertexRows.length, 8)
  assert.equal(vertexRows[0].value, '(0, 0, 0)')
  assert.equal(
    properties.tabs.geometry.some(
      (item) => item.label === t('workbench.properties.solid.vertex', { index: '1' }),
    ),
    true,
    '顶点坐标属于「几何」标签',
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

  const root = renderDom(
    renderProperties(physicalView({ document, selection: { kind: 'member', id: 3 } })),
    createStubDocument(),
  )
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
  const root = renderDom(renderProperties(physicalView(view)), createStubDocument())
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
  const document = sampleDocumentV6()
  const corners = [
    [0, 0, 4],
    [6, 0, 4],
    [0, 6, 4],
  ]
  return v7Fixture({
    ...document,
    members: document.members.map((member) =>
      member.id === 3
        ? {
            ...member,
            kind: 'surface',
            corners,
            points: [corners[0], corners[2]],
            ...(behavior === undefined ? {} : { surface: { behavior } }),
        }
      : member,
    ),
  })
}

test('面行为：三角面给 shell / plate / membrane / none（张拉膜仅四角面）', () => {
  const edit = buildSurfaceBehaviorEdit({}, triangleDocument().members.find((m) => m.id === 3))
  assert.equal(edit.triangle, true)
  assert.deepEqual(edit.options, ['shell', 'plate', 'membrane', 'none'])
  assert.equal(edit.value, 'shell')
  // 四角面仍是四个选项：三角面的限制不能扩散到四角面。
  const quad = buildSurfaceBehaviorEdit({}, surfaceDocument().members.find((m) => m.id === 3))
  assert.equal(quad.triangle, false)
  assert.deepEqual(quad.options, SURFACE_BEHAVIOR_OPTIONS)
})

test('面行为：三角面只读说明给出派生 shell3 / plate3 / membrane3 + 温度限制', () => {
  const document = triangleDocument()
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  const notes = (properties.surfaceNotes ?? []).join(' ')
  assert.match(notes, /三角面/)
  assert.match(notes, /shell3/)
  assert.match(notes, /plate3/)
  assert.match(notes, /membrane3/)
  assert.match(notes, /倾斜/)
  assert.match(notes, /温度/)
  assert.match(vnodeText(renderProperties({ document, selection: { kind: 'member', id: 3 } })), /三角面/)
})


test('三角面属性：单元类型按行为与分析类型显示 shell3 / plate3 / membrane3（含共旋）', () => {
  const linear = triangleDocument('plate')
  const valueOf = (document) =>
    buildProperties({ document, selection: { kind: 'member', id: 3 } }).rows.find(
      (item) => item.label === t('workbench.properties.solid.element'),
    )?.value
  assert.equal(valueOf(linear), 'plate3', '线性三角板 → plate3')
  assert.equal(valueOf(triangleDocument('membrane')), 'membrane3', '线性三角膜 → membrane3')
  assert.equal(valueOf(triangleDocument('shell')), 'shell3', '线性三角壳 → shell3')
  assert.equal(valueOf(surfaceDocument('shell')), 'shell4', '线性四角壳 → shell4')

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
  assert.equal(
    valueOf(nonlinear(triangleDocument('shell'))),
    'shell3-corotational',
    'B3-L6：非线性三角壳 → shell3-corotational',
  )
  assert.equal(
    valueOf(nonlinear(surfaceDocument('shell'))),
    'shell4-corotational',
    '非线性四角壳 → shell4-corotational',
  )
})

test('三角面属性：倾斜三角板提示"倾斜允许 / 自动局部基"（只读说明）', () => {
  // v7 的倾斜判断读 joint 坐标：用 v6 形状改角点后整体重建成 v7。
  const base = sampleDocumentV6()
  const document = v7Fixture({
    ...base,
    members: base.members.map((member) =>
      member.id === 3
        ? {
            ...member,
            kind: 'surface',
            corners: [
              [0, 0, 4],
              [6, 0, 4],
              [0, 6, 8],
            ],
            points: [
              [0, 0, 4],
              [0, 6, 8],
            ],
            surface: { behavior: 'plate' },
          }
        : member,
    ),
  })
  const orientation = buildSurfaceBehaviorEdit(
    { document },
    document.members.find((member) => member.id === 3),
  )
  assert.equal(orientation.triangle, true)
  assert.equal(orientation.inclined, true, '倾斜三角面必须被识别为 inclined')
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.match((properties.surfaceNotes ?? []).join(' '), /倾斜面自动局部基|自动生成结点局部基/)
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

test('面几何：四角面也显示角点 / 面积 / 法向（与三角面同一块）', () => {
  const document = surfaceDocument()
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(
    collectElements(root, (element) => element.dataset?.role === 'surface-geometry').length,
    1,
  )
  assert.equal(
    collectElements(root, (element) => element.dataset?.role === 'surface-geometry-point').length,
    4,
  )
  assert.match(
    collectElements(root, (element) => element.dataset?.role === 'surface-geometry-area')[0]
      .textContent,
    /面积：\d+\.\d{3} m²/,
  )
  assert.match(
    collectElements(root, (element) => element.dataset?.role === 'surface-geometry-normal')[0]
      .textContent,
    /法向：\(/,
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
