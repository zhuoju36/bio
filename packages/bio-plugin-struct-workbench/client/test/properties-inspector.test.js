/**
 * P330：属性面板的可编辑检查器（β / 偏心 / 面行为）与荷载表检查器。
 *
 * 这些用例锁的是**写文档的语义**，而不是 DOM：
 *  - 可编辑行只在宿主检查器声明能力、且单选一根构件时出现（多选/旧宿主只读）；
 *  - 一次提交 = 一个请求 = 服务端一条 undo；失败只写行内错误、不刷新文档；
 *  - 荷载表的样式/工况/条目结构 + 「编辑」动作走既有荷载编辑器。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  buildInspectorGroups,
  buildLoadInspectorGroups,
  createPropertiesUi,
  editableMemberOf,
} from '../properties.js'
import { LOAD_DIALOG_IDS } from '../load-editor-dialog.js'
import { createStubDocument } from './dom-stub.js'
import { sampleDocument, sampleDocumentV6, v7Fixture } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

const CAPABILITIES = Object.freeze({
  editable: true,
  validate: true,
  dirty: true,
  subgroups: true,
  actions: true,
  preserveFocus: true,
})

/** 只声明能力标记的宿主检查器替身（分组由 properties.js 构造）。 */
function editableUi() {
  return { PropertyInspector: Object.assign(() => ({}), { capabilities: CAPABILITIES }) }
}

/** 旧宿主：有检查器但没有 P330 能力标记。 */
function legacyUi() {
  return { PropertyInspector: () => ({}) }
}

function createFetch(respond = () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })) {
  const requests = []
  const fetch = async (url, init = {}) => {
    requests.push({ url, body: JSON.parse(init.body ?? '{}') })
    return respond(url, init, requests.length)
  }
  return { fetch, requests }
}

function viewOf(document, extra = {}) {
  const ui = createPropertiesUi(() => {})
  const refreshes = []
  return {
    document,
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3], nodes: [] },
    locked: false,
    api: {},
    source: undefined,
    refresh() {
      refreshes.push(1)
    },
    ui,
    ...extra,
    __refreshes: refreshes,
  }
}

/** 收集一组检查器行（geometry/physical）里的可编辑行。 */
function rowById(groups, id) {
  for (const group of groups) {
    const found = [...(group.rows ?? []), ...(group.subgroups ?? []).flatMap((item) => item.rows)].find(
      (row) => row.id === id,
    )
    if (found !== undefined) return found
  }
  return undefined
}

function flush(times = 8) {
  let chain = Promise.resolve()
  for (let index = 0; index < times; index += 1) {
    chain = chain.then(() => new Promise((resolve) => setImmediate(resolve)))
  }
  return chain
}

function surfaceDocument(behavior = 'shell', corners = 4) {
  const document = sampleDocumentV6()
  const points =
    corners === 3
      ? [
          [0, 0, 0],
          [4, 0, 0],
          [0, 4, 0],
        ]
      : [
          [0, 0, 0],
          [4, 0, 0],
          [4, 4, 0],
          [0, 4, 0],
        ]
  // 先按 v6 形状组装（面构件用 corners），再整体构造 v7。
  return v7Fixture({
    ...document,
    members: [
      {
        id: 5,
        kind: 'surface',
        name: 'W1',
        sectionId: 60,
        materialId: 20,
        points,
        corners: points,
        ...(behavior === 'shell' ? {} : { surface: { behavior } }),
      },
    ],
    surfaceSections: [{ id: 60, name: 'Q-200', params: { thickness: 0.2 } }],
    patterns: [],
    loads: [],
    loadCases: [],
    selection: undefined,
  })
}

/** 对话框宿主替身：与 assign-dialogs 测试同源的最小实现。 */
function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    const state = { closed: false, description: '', error: '' }
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      setDescription(text) {
        state.description = text ?? ''
      },
      setError(message) {
        state.error = message ?? ''
      },
      setBusy() {},
      focusInitial() {},
      setOnSubmit(handler) {
        state.onSubmit = handler
      },
      close() {
        if (state.closed) return
        state.closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, state, isClosed: () => state.closed })
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

/* ─────────────────────── 可编辑成员判定 ─────────────────────── */

test('P330：单选构件才内联编辑；多选 / 非构件返回 undefined', () => {
  const document = sampleDocument()
  const single = viewOf(document)
  assert.equal(editableMemberOf(single)?.id, 3)

  const multi = viewOf(document, {
    selectionSet: { members: [3, 1], nodes: [] },
  })
  assert.equal(editableMemberOf(multi), undefined, '多选不内联编辑（每根构件局部系不同）')

  const node = viewOf(document, { selection: { kind: 'node', id: 0 } })
  assert.equal(editableMemberOf(node), undefined)

  const missing = viewOf(document, {
    selection: { kind: 'member', id: 999 },
    selectionSet: { members: [999], nodes: [] },
  })
  assert.equal(editableMemberOf(missing), undefined, '选中构件不在文档里时不可编辑')
})

/* ─────────────────────── β / 偏心编辑行 ─────────────────────── */

test('P330：几何页把 β 摘要行换成 number（°），偏心换成 6 个 number（mm）分组', () => {
  const document = sampleDocument()
  const view = viewOf(document)
  const member = editableMemberOf(view)
  const rows = [
    { label: '截面', value: 'KL-1 300×600 #10' },
    { key: 'beta', label: 'β', value: '0°' },
    { key: 'offsets', label: '偏心', value: '0, 0, 0' },
  ]
  const groups = buildInspectorGroups(view, editableUi(), 'geometry', rows, member)

  assert.equal(groups.length, 1)
  assert.equal(groups[0].id, 'geometry')
  const beta = rowById(groups, 'beta')
  assert.ok(beta)
  assert.equal(beta.kind, 'number')
  assert.equal(beta.unit, '°')
  assert.equal(beta.value, 0)
  assert.equal(beta.controlClassName, 'bio-properties-beta-input')
  assert.equal(typeof beta.onChange, 'function')
  assert.equal(typeof beta.validate, 'function')

  assert.equal(
    groups[0].rows.some((row) => row.id === 'offsets'),
    false,
    '可编辑时摘要行被替换，不重复显示',
  )
  const subgroup = groups[0].subgroups?.[0]
  assert.ok(subgroup)
  assert.equal(subgroup.id, 'offsets')
  assert.equal(subgroup.title, t('workbench.properties.offsets.title'))
  assert.equal(subgroup.rows.length, 6)
  const ids = subgroup.rows.map((row) => row.id)
  assert.deepEqual(ids, [
    'offset-i-x',
    'offset-i-y',
    'offset-i-z',
    'offset-j-x',
    'offset-j-y',
    'offset-j-z',
  ])
  for (const row of subgroup.rows) {
    assert.equal(row.kind, 'number')
    assert.equal(row.unit, 'mm')
    assert.equal(row.step, 1)
    assert.equal(typeof row.validate, 'function')
  }
})

test('P330：旧宿主 / 多选 / 锁定态保持只读行（不半装配输入框）', () => {
  const document = sampleDocument()
  const rows = [
    { key: 'beta', label: 'β', value: '0°' },
    { key: 'offsets', label: '偏心', value: '0, 0, 0' },
  ]
  const legacy = buildInspectorGroups(viewOf(document), legacyUi(), 'geometry', rows, {
    id: 3,
    kind: 'frame',
  })
  assert.equal(rowById(legacy, 'beta').readonly, true)
  assert.equal(rowById(legacy, 'offsets').readonly, true)
  assert.equal(legacy[0].subgroups, undefined, '旧宿主没有跨列分组能力')

  const multiView = viewOf(document, { selectionSet: { members: [3, 1], nodes: [] } })
  const multi = buildInspectorGroups(multiView, editableUi(), 'geometry', rows, undefined)
  assert.equal(rowById(multi, 'beta').readonly, true)
  assert.equal(rowById(multi, 'offsets').readonly, true)

  const locked = viewOf(document, {
    locked: true,
    lockedReason: '模型已锁定',
  })
  // 锁定态用同一个判定：canEditModel 失败时不给可编辑行。
  const lockedGroups = buildInspectorGroups(locked, editableUi(), 'geometry', rows, editableMemberOf(locked))
  assert.equal(rowById(lockedGroups, 'beta').readonly, true)
})

test('P330：β / 偏心行级校验（非线性拒绝非零，与「指定」页同规则）', () => {
  const document = sampleDocument()
  const linear = viewOf(document)
  const member = editableMemberOf(linear)
  const rows = [
    { key: 'beta', label: 'β', value: '0°' },
    { key: 'offsets', label: '偏心', value: '0, 0, 0' },
  ]
  const groups = buildInspectorGroups(linear, editableUi(), 'geometry', rows, member)
  assert.equal(rowById(groups, 'beta').validate(90), undefined)
  assert.equal(rowById(groups, 'beta').validate(Number.NaN), t('workbench.properties.orientation.invalid-beta'))
  assert.equal(rowById(groups, 'offset-i-x').validate(10), undefined)
  assert.equal(
    rowById(groups, 'offset-i-x').validate(Number.NaN),
    t('workbench.properties.orientation.invalid-offset', { end: 'i', axis: 'x' }),
  )

  const nonlinearDocument = sampleDocument()
  nonlinearDocument.analysisConfig = { type: 'nonlinear-static' }
  const nonlinear = viewOf(nonlinearDocument)
  const nonlinearRows = [
    { key: 'beta', label: 'β', value: '0°' },
    { key: 'offsets', label: '偏心', value: '0, 0, 0' },
  ]
  const nonlinearGroups = buildInspectorGroups(
    nonlinear,
    editableUi(),
    'geometry',
    nonlinearRows,
    editableMemberOf(nonlinear),
  )
  assert.equal(
    rowById(nonlinearGroups, 'beta').validate(45),
    t('workbench.properties.orientation.nonlinear-beta'),
  )
  assert.equal(rowById(nonlinearGroups, 'beta').validate(0), undefined)
  assert.equal(
    rowById(nonlinearGroups, 'offset-i-x').validate(1),
    t('workbench.properties.orientation.nonlinear-offsets'),
  )
})

/* ─────────────────────── 提交 / 零写入 ─────────────────────── */

test('P330：提交 β 一次 = 一个成员更新请求（一条 undo），成功才刷新文档', async () => {
  const document = sampleDocument()
  const { fetch, requests } = createFetch()
  const view = viewOf(document, { api: { fetch } })
  const member = editableMemberOf(view)
  const groups = buildInspectorGroups(
    view,
    editableUi(),
    'geometry',
    [{ key: 'beta', label: 'β', value: '0°' }],
    member,
  )
  rowById(groups, 'beta').onChange(90)
  await flush()

  assert.equal(requests.length, 1, '一次提交只发一个请求')
  assert.equal(requests[0].url, '/api/struct/members')
  assert.deepEqual(requests[0].body, {
    action: 'update',
    id: 3,
    member: { beta: Math.PI / 2 },
  })
  assert.equal(view.__refreshes.length, 1, '成功后刷新文档')
  assert.equal(view.ui.inspectorErrors.get('beta'), undefined)
})

test('P330：提交 β 失败只写行内错误、不刷新文档（校验失败零写入）', async () => {
  const document = sampleDocument()
  const { fetch, requests } = createFetch(() => ({
    ok: false,
    status: 400,
    json: async () => ({
      ok: false,
      issues: [{ code: 'member-beta-invalid', message: 'β 超过允许范围' }],
    }),
  }))
  const view = viewOf(document, { api: { fetch } })
  const member = editableMemberOf(view)
  const groups = buildInspectorGroups(
    view,
    editableUi(),
    'geometry',
    [{ key: 'beta', label: 'β', value: '0°' }],
    member,
  )
  rowById(groups, 'beta').onChange(180)
  await flush()

  assert.equal(requests.length, 1)
  assert.equal(view.__refreshes.length, 0, '失败不刷新（文档没有变化）')
  assert.equal(view.ui.inspectorErrors.get('beta'), 'β 超过允许范围')

  // 下一次绘制把错误回填到行上（受控：错误来自 view.ui）。
  const next = buildInspectorGroups(
    view,
    editableUi(),
    'geometry',
    [{ key: 'beta', label: 'β', value: '0°' }],
    member,
  )
  assert.equal(rowById(next, 'beta').error, 'β 超过允许范围')
})

test('P330：模型锁定时连 fetch 都不发（零写入）', async () => {
  const document = sampleDocument()
  const { fetch, requests } = createFetch()
  // 行在未锁定时构造（用户已在编辑），提交发生前模型被锁：写闸门必须拦下。
  const view = viewOf(document, { api: { fetch }, locked: false })
  const editableGroups = buildInspectorGroups(
    view,
    editableUi(),
    'geometry',
    [{ key: 'beta', label: 'β', value: '0°' }],
    editableMemberOf(view),
  )
  view.locked = true
  view.lockedReason = '模型已锁定'
  rowById(editableGroups, 'beta').onChange(90)
  await flush()
  assert.equal(requests.length, 0, '锁定期间零写请求')
  assert.ok(view.ui.inspectorErrors.get('beta'), '锁定原因显示在行内')

  // 锁定态下重新绘制：不给可编辑行（也不给输入框）。
  const relocked = viewOf(document, { locked: true, lockedReason: '模型已锁定' })
  const relockedGroups = buildInspectorGroups(
    relocked,
    editableUi(),
    'geometry',
    [{ key: 'beta', label: 'β', value: '0°' }],
    editableMemberOf(relocked),
  )
  assert.equal(rowById(relockedGroups, 'beta').readonly, true)
})

test('P330：偏心提交按当前局部系换算成全局偏移；全零写 null 清除', async () => {
  const document = sampleDocument()
  const { fetch, requests } = createFetch()
  const view = viewOf(document, { api: { fetch } })
  const member = editableMemberOf(view)
  const groups = buildInspectorGroups(
    view,
    editableUi(),
    'geometry',
    [{ key: 'offsets', label: '偏心', value: '0, 0, 0' }],
    member,
  )
  const row = rowById(groups, 'offset-i-x')
  assert.ok(row)
  row.onChange(100)
  await flush()

  assert.equal(requests.length, 1)
  const patch = requests[0].body.member
  assert.ok(Array.isArray(patch.offsets.i) && patch.offsets.i.length === 3)
  assert.ok(Array.isArray(patch.offsets.j) && patch.offsets.j.length === 3)
  assert.ok(
    patch.offsets.i.some((value) => Math.abs(value) > 1e-9),
    '局部 x = 100 mm 必须落到一个非零全局分量',
  )
  assert.equal(view.__refreshes.length, 1)

  // 再把六个分量都改回 0 → 文档里 offsets 清除为 null（与对话框同一规则）。
  const cleared = buildInspectorGroups(
    view,
    editableUi(),
    'geometry',
    [{ key: 'offsets', label: '偏心', value: '0, 0, 0' }],
    member,
  )
  rowById(cleared, 'offset-i-x').onChange(0)
  await flush()
  assert.deepEqual(requests.at(-1).body.member, { offsets: null })
})

/* ─────────────────────── 面行为 ─────────────────────── */

test('P330：面行为行是 select，提交写 surface.behavior；三角面不给 none', async () => {
  const document = surfaceDocument('shell')
  const { fetch, requests } = createFetch()
  const view = viewOf(document, {
    selection: { kind: 'member', id: 5 },
    selectionSet: { members: [5], nodes: [] },
    api: { fetch },
  })
  const member = editableMemberOf(view)
  const rows = [{ key: 'surface-behavior', label: '面行为', value: '壳' }]
  const groups = buildInspectorGroups(view, editableUi(), 'physical', rows, member)
  const select = rowById(groups, 'surface-behavior')
  assert.equal(select.kind, 'select')
  assert.equal(select.value, 'shell')
  assert.deepEqual(
    select.options.map((option) => option.value),
    ['shell', 'plate', 'membrane', 'none'],
  )
  assert.equal(select.validate('plate'), undefined)
  assert.equal(select.validate('nope'), t('workbench.properties.surfaceBehavior.invalid'))

  select.onChange('plate')
  await flush()
  assert.deepEqual(requests[0].body, {
    action: 'update',
    id: 5,
    member: { surface: { behavior: 'plate' } },
  })

  const triangle = viewOf(surfaceDocument('shell', 3), {
    selection: { kind: 'member', id: 5 },
    selectionSet: { members: [5], nodes: [] },
    api: { fetch },
  })
  const triangleRows = buildInspectorGroups(
    triangle,
    editableUi(),
    'physical',
    rows,
    editableMemberOf(triangle),
  )
  assert.deepEqual(
    rowById(triangleRows, 'surface-behavior').options.map((option) => option.value),
    ['shell', 'plate', 'membrane'],
    '三角面拒绝只导荷（与对话框同一规则）',
  )
})

/* ─────────────────────── 荷载表 ─────────────────────── */

test('P330：荷载表迁检查器——样式=跨列分组、工况=备注、条目=带「编辑」动作的行', () => {
  const document = sampleDocument()
  const view = viewOf(document, { api: { openDialog: () => ({}) } })
  const loadTab = {
    empty: false,
    total: 1,
    shown: 1,
    remaining: 0,
    groups: [
      {
        key: 'pattern:40',
        title: '恒载样式',
        cases: ['恒载', '恒载+风载'],
        patternId: 40,
        items: [
          {
            key: 'pattern:40:0',
            label: '节点荷载',
            value: 'FZ -60 kN · 起点 i',
            loadIndex: 0,
            load: { kind: 'nodal', member: 3, end: 'i', components: { fz: -60000 } },
          },
        ],
      },
    ],
  }
  const groups = buildLoadInspectorGroups(view, editableUi(), loadTab)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].id, 'loads')
  const subgroup = groups[0].subgroups[0]
  assert.equal(subgroup.title, '恒载样式')
  assert.equal(subgroup.dataset.role, 'load-group', '保留既有 data-role="load-group" 定位器')
  assert.match(subgroup.note, /工况：恒载、恒载\+风载/)
  assert.equal(subgroup.rows.length, 1)
  const row = subgroup.rows[0]
  assert.equal(row.readonly, true)
  assert.equal(row.action.id, 'edit-load')
  assert.equal(row.action.label, '编辑')
  assert.equal(row.action.disabled, false)
})

test('P330：荷载行「编辑」打开既有荷载编辑器（同一条命令 / 同一条 undo）', () => {
  const document = sampleDocument()
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const view = viewOf(document, {
    api: { openDialog: host.openDialog },
    source: {
      document: () => document,
      saveLoad: async () => ({ ok: true }),
    },
  })
  const loadTab = {
    empty: false,
    total: 1,
    shown: 1,
    remaining: 0,
    groups: [
      {
        key: 'pattern:40',
        title: '恒载样式',
        cases: [],
        patternId: 40,
        items: [
          {
            key: 'pattern:40:0',
            label: '节点荷载',
            value: 'FZ -60 kN',
            loadIndex: 0,
            load: { kind: 'nodal', member: 3, end: 'i', components: { fz: -60000 } },
          },
        ],
      },
    ],
  }
  const row = buildLoadInspectorGroups(view, editableUi(), loadTab)[0].subgroups[0].rows[0]
  row.action.onActivate()

  assert.equal(host.opened.length, 1, '动作打开一个对话框')
  assert.equal(host.last().options.id, LOAD_DIALOG_IDS.apply, '编辑既有荷载走通用 id')
  assert.equal(host.last().options.title, t('workbench.loads.edit-load'))
  assert.equal(host.last().isClosed(), false)
})

test('P330：锁定 / 无对话框能力 / 无样式归属时不给可编辑入口', () => {
  const document = sampleDocument()
  // 锁定：动作禁用并给出可操作原因。
  const locked = viewOf(document, { locked: true, lockedReason: '模型已锁定', api: { openDialog: () => ({}) } })
  const lockedRow = buildLoadInspectorGroups(locked, editableUi(), {
    empty: false,
    groups: [
      {
        key: 'pattern:40',
        title: '恒载样式',
        cases: [],
        patternId: 40,
        items: [{ key: 'pattern:40:0', label: '节点荷载', value: 'x', loadIndex: 0, load: {} }],
      },
    ],
  })[0].subgroups[0].rows[0]
  assert.equal(lockedRow.action.disabled, true)

  // 没有对话框能力：不给按钮（点了也没反应比没有更糟）。
  const noDialog = viewOf(document, { api: {} })
  const noDialogRow = buildLoadInspectorGroups(noDialog, editableUi(), {
    empty: false,
    groups: [
      {
        key: 'pattern:40',
        title: '恒载样式',
        cases: [],
        patternId: 40,
        items: [{ key: 'pattern:40:0', label: '节点荷载', value: 'x', loadIndex: 0, load: {} }],
      },
    ],
  })[0].subgroups[0].rows[0]
  assert.equal(noDialogRow.action, undefined)

  // 顶层（无样式）荷载：既有编辑器按 pattern 定位，这里不编造入口。
  const topLevel = buildLoadInspectorGroups(noDialog, editableUi(), {
    empty: false,
    groups: [
      {
        key: 'document:未指定样式',
        title: '未指定样式',
        cases: [],
        items: [{ key: 'document:未指定样式:0', label: '节点荷载', value: 'x', loadIndex: 0, load: {} }],
      },
    ],
  })[0].subgroups[0].rows[0]
  assert.equal(topLevel.action, undefined)
})
