import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  TABLE_TABS,
  buildIssueTable,
  buildLoadTable,
  buildMemberTable,
  buildMessageTable,
  buildResultTable,
  buildTables,
  createTablesPanel,
  issueTarget,
  maxBendingMoment,
  readEndForceTable,
  showTablesTab,
  summarizeMemberForces,
  summarizeMemberForcesAcrossCases,
} from '../tables.js'
import { createWorkbenchStore, STRUCT_EVENTS } from '../store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import {
  createFakeSource,
  sampleDocument,
  sampleDocumentWithStages,
  sampleEndForces,
  sampleEvents,
  sampleIssues,
  sampleLargeDocument,
  sampleMemberToElements,
  sampleRun,
  sampleRunWithEndForces,
} from './fixtures.js'

/** 构件表的固定视图（结果、映射、校验问题都给全）。 */
function memberView(overrides = {}) {
  return {
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    stale: false,
    memberToElements: sampleMemberToElements(),
    documentIssues: sampleIssues(),
    selection: null,
    currentStageId: null,
    ...overrides,
  }
}

/** 取某一行的文本数组。 */
function rowOf(table, id) {
  const row = table.rows.find((item) => item.id === id)
  assert.ok(row, `应有 id=${String(id)} 的行`)
  return row.cells.map((cell) => cell.text)
}

test('构件表：编号/类型/截面/材料/β/L 来自文档，六类内力来自端力表', () => {
  const table = buildMemberTable(memberView())
  assert.deepEqual(
    table.columns.map((column) => column.label),
    [
      '编号',
      '类型',
      '截面',
      '材料',
      'β',
      'L / m',
      'N / kN',
      'V_y / kN',
      'V_z / kN',
      'T / kN·m',
      'M_y / kN·m',
      'M_z / kN·m',
      '状态',
    ],
  )
  assert.equal(table.rows.length, 4)
  assert.deepEqual(rowOf(table, 1), [
    '#1',
    '柱',
    '300×600',
    'C30',
    '0°',
    '4 m',
    '90 kN',
    '17.9 kN',
    '0 kN',
    '0 kN·m',
    '0 kN·m',
    '48.19 kN·m',
    '提示 1',
  ])
  assert.deepEqual(rowOf(table, 3), [
    '#3',
    '梁',
    '300×600',
    'C30',
    '0°',
    '6 m',
    '12.4 kN',
    '15 kN',
    '0 kN',
    '0 kN·m',
    '0 kN·m',
    '33.75 kN·m',
    'OK',
  ])
})

test('构件表：校验问题按 member- 前缀与 subject 归到构件（error 红/ warning 黄不混）', () => {
  const table = buildMemberTable(memberView())
  assert.equal(rowOf(table, 4)[12], '错误 1')
  assert.equal(rowOf(table, 1)[12], '提示 1')
  assert.equal(rowOf(table, 2)[12], 'OK')
})

test('构件表：没有校验收据时状态列显示 —，不谎报 OK', () => {
  const table = buildMemberTable(memberView({ documentIssues: undefined }))
  assert.equal(rowOf(table, 1)[12], '—')
  assert.match(table.note, /数据源未提供校验问题/)
})

test('构件表：没有结果时六列内力显示 —，title 说明去求解', () => {
  const table = buildMemberTable(memberView({ run: undefined, stale: false }))
  const cells = table.rows.find((row) => row.id === 1).cells
  assert.deepEqual(
    cells.slice(6, 12).map((cell) => cell.text),
    ['—', '—', '—', '—', '—', '—'],
  )
  for (const cell of cells.slice(6, 12)) {
    assert.match(cell.title, /尚未求解/)
  }
  assert.match(table.note, /尚未求解/)
})

test('构件表：结果已过期时也不显示旧内力', () => {
  const table = buildMemberTable(memberView({ stale: true }))
  assert.deepEqual(
    rowOf(table, 1).slice(6, 12),
    ['—', '—', '—', '—', '—', '—'],
  )
  assert.match(table.note, /尚未求解（或结果已过期）/)
})

test('构件表：没有"构件→单元"映射时不按 id 相等去猜，内力显示 —', () => {
  const table = buildMemberTable(memberView({ memberToElements: undefined }))
  assert.deepEqual(
    rowOf(table, 1).slice(6, 12),
    ['—', '—', '—', '—', '—', '—'],
  )
  assert.match(table.note, /memberToElements/)
  // 行级原因也写进 title（表格上方的 note 只留第一条）。
  const cells = table.rows.find((row) => row.id === 1).cells
  assert.match(cells[6].title, /memberToElements/)
})

test('构件表：当前施工阶段只列活动构件（前 k 阶段并集）', () => {
  const table = buildMemberTable(
    memberView({ document: sampleDocumentWithStages(), currentStageId: 71 }),
  )
  assert.deepEqual(
    table.rows.map((row) => row.id),
    [1, 2, 3],
  )
})

test('构件表：文档为空时给可操作空态，不是空白', () => {
  const table = buildMemberTable({ document: sampleDocument({ members: [] }) })
  assert.equal(table.rows.length, 0)
  assert.match(table.empty.title, /文档里没有构件/)
  assert.match(table.empty.hint, /创建构件/)
})

test('构件表：未打开文档时提示打开文档', () => {
  const table = buildMemberTable({ document: null })
  assert.match(table.empty.title, /尚未打开项目文档/)
})

test('构件表：点击行 → store.select(member)', () => {
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    documentIssues: sampleIssues(),
    memberToElements: sampleMemberToElements(),
  })
  store.connect(source)
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })

  const row = collectElements(
    container,
    (element) => element.dataset.rowKind === 'member' && element.dataset.rowId === '3',
  )[0]
  assert.ok(row, '构件 #3 的行应存在')
  row.dispatch('click')
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })
  unmount()
})

test('结果表：每工况最大位移/位置/最大弯矩/位置/支座反力', () => {
  const table = buildResultTable({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    stale: false,
  })
  assert.deepEqual(
    table.columns.map((column) => column.label),
    ['工况', '最大位移', '位置', '最大弯矩', '位置', '支座反力'],
  )
  assert.deepEqual(rowOf(table, '恒载'), [
    '恒载',
    '0.075 mm',
    '结点 1',
    '48.19 kN·m',
    '单元 #101',
    '90 kN',
  ])
  assert.deepEqual(rowOf(table, '风载'), [
    '风载',
    '2.1 mm',
    '结点 1',
    '48.19 kN·m',
    '单元 #101',
    '30 kN',
  ])
})

test('结果表：没有结果时显示"尚未求解"，过期时不显示旧数字', () => {
  const waiting = buildResultTable({ document: sampleDocument() })
  assert.match(waiting.empty.title, /尚未求解/)
  const expired = buildResultTable({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    stale: true,
  })
  assert.match(expired.empty.title, /结果已过期/)
  assert.equal(expired.rows.length, 0)
})

test('结果表：没有端力表时最大弯矩是 —，并说明原因', () => {
  const table = buildResultTable({ document: sampleDocument(), run: sampleRun(), stale: false })
  assert.equal(rowOf(table, '恒载')[3], '—')
  assert.match(table.note, /localEndForces/)
})

test('结果表：位移数组坏掉时该工况不给最大值（不猜）', () => {
  const base = sampleRunWithEndForces()
  const run = sampleRunWithEndForces({
    result: { ...base.result, cases: { 恒载: { localEndForces: sampleEndForces() } } },
  })
  const table = buildResultTable({ document: sampleDocument(), run })
  assert.deepEqual(rowOf(table, '恒载').slice(1, 2), ['—'])
})

test('校验问题表：code/severity/message/subject 映射；可关联对象给选择目标', () => {
  const table = buildIssueTable({ document: sampleDocument(), documentIssues: sampleIssues() })
  assert.equal(table.rows.length, 4)
  assert.deepEqual(rowOf(table, 0), [
    '错误',
    'member-corners-missing',
    '构件 4（beam）派生为 shell4 的角点缺失；请补 corners 或改 behavior。',
    'member #4',
  ])
  assert.deepEqual(table.rows[0].selection, { kind: 'member', id: 4 })
  assert.equal(table.rows[2].selection.kind, 'section')
  assert.equal(table.rows[3].selection, undefined, '没有 subject 的问题不可选')
  assert.match(table.note, /2 条错误、2 条警告/)
})

test('校验问题表：读不到清单时明确"无法读取"，不显示成"没有问题"', () => {
  const table = buildIssueTable({ document: sampleDocument(), documentIssues: undefined })
  assert.match(table.empty.title, /无法读取校验问题/)
  assert.match(table.empty.hint, /没有清单不等于/)
})

test('校验问题表：没有问题时仍提醒"不等于可以分析"', () => {
  const table = buildIssueTable({ document: sampleDocument(), documentIssues: [] })
  assert.match(table.empty.title, /没有校验问题/)
  assert.match(table.empty.hint, /不代表"可以分析"/)
})

test('issueTarget：按 code 前缀推断实体类型，前缀不认识就不猜', () => {
  assert.deepEqual(issueTarget({ code: 'member-x', subject: 3 }), { kind: 'member', id: 3 })
  assert.deepEqual(issueTarget({ code: 'section-x', subject: 4 }), { kind: 'section', id: 4 })
  assert.deepEqual(issueTarget({ code: 'material-x', subject: 5 }), { kind: 'material', id: 5 })
  assert.deepEqual(issueTarget({ code: 'group-x', subject: 6 }), { kind: 'group', id: 6 })
  assert.equal(issueTarget({ code: 'load-member-missing', subject: 7 }), undefined)
  assert.equal(issueTarget({ code: 'member-x', subject: Number.NaN }), undefined)
})

test('消息表：事件名/说明/时间倒序（新的在前）', () => {
  const table = buildMessageTable({ events: sampleEvents() })
  assert.equal(table.rows.length, 2)
  assert.equal(rowOf(table, '1')[1], 'struct/result-changed')
  assert.equal(rowOf(table, '1')[2], '结果已更新')
  assert.equal(rowOf(table, '2')[1], 'struct/document-changed')
  assert.equal(rowOf(table, '2')[2], '文档已变更（2 项失效）')
  assert.match(rowOf(table, '2')[0], /^\d{2}:\d{2}:\d{2}$/)
})

test('消息表：空态说明事件来自 SSE，不是"没有消息"了事', () => {
  const table = buildMessageTable({ events: [] })
  assert.match(table.empty.title, /还没有收到结构事件/)
  assert.match(table.empty.hint, /\/api\/struct\/events/)
})

test('消息：store 只保留最近 50 条事件，新事件在后', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  for (let index = 0; index < 60; index += 1) {
    store.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: [`member:${index}`] })
  }
  assert.equal(store.state.events.length, 50)
  assert.equal(store.state.events[49].invalidatedCount, 1)
  assert.equal(store.state.lastEvent, STRUCT_EVENTS.documentChanged)
})

test('端力表：形状/offset 坏掉时不硬切（返回可显示的问题）', () => {
  assert.equal(readEndForceTable(undefined), undefined)
  assert.equal(readEndForceTable({ values: [1, 2] }), undefined)
  const broken = readEndForceTable({
    values: new Array(12).fill(0),
    offsets: [0, 24],
    elementIds: [1],
  })
  assert.match(broken.problem, /offsets 越界/)

  const nonFinite = readEndForceTable({
    values: [Number.NaN, ...new Array(11).fill(0)],
    offsets: [0, 12],
    elementIds: [1],
  })
  assert.match(nonFinite.problem, /非有限值/)
})

test('端力表：构件内力按单元两端取绝对值最大；非 frame3d 单元跳过', () => {
  const table = readEndForceTable(sampleEndForces())
  assert.equal(table.segments.length, 4)
  const summary = summarizeMemberForces(
    sampleEndForces(),
    new Map([[1, [101]]]),
    1,
  )
  assert.deepEqual(summary, { N: 90000, Vy: 17900, Vz: 0, T: 0, My: 0, Mz: 48190 })

  const shell = readEndForceTable({
    values: new Array(24).fill(999),
    offsets: [0, 24],
    elementIds: [9],
    bases: ['global'],
    types: ['shell4'],
  })
  assert.equal(shell.segments[0].type, 'shell4')
  const skipped = summarizeMemberForces(
    {
      values: new Array(24).fill(999),
      offsets: [0, 24],
      elementIds: [9],
      bases: ['global'],
      types: ['shell4'],
    },
    new Map([[1, [9]]]),
    1,
  )
  assert.match(skipped.problem, /没有该构件的杆单元端力/)
})

/** 由若干 12 元组造一张 frame3d / local 端力表（单元 id 从 101 起）。 */
function endForceTableOf(...tuples) {
  const values = tuples.flat()
  return {
    values,
    offsets: [...tuples.map((_, index) => index * 12), values.length],
    elementIds: tuples.map((_, index) => 101 + index),
    bases: tuples.map(() => 'local'),
    types: tuples.map(() => 'frame3d'),
  }
}

test('内力六类：My=100、Mz=0 的 12 元组 → My=100、Mz=0（竖弯梁不显示成 0）', () => {
  // 局部元组 = [N_i, Vy_i, Vz_i, T_i, My_i, Mz_i, N_j, …]：竖弯在 My（4/10）。
  const tuple = [0, 0, 0, 0, 100, 0, 0, 0, 0, 0, -100, 0]
  const summary = summarizeMemberForces(endForceTableOf(tuple), new Map([[1, [101]]]), 1)
  assert.deepEqual(summary, { N: 0, Vy: 0, Vz: 0, T: 0, My: 100, Mz: 0 })
})

test('内力六类：My=0、Mz=100 的 12 元组 → My=0、Mz=100（柱的竖弯在 Mz）', () => {
  const tuple = [0, 0, 0, 0, 0, 100, 0, 0, 0, 0, 0, -100]
  const summary = summarizeMemberForces(endForceTableOf(tuple), new Map([[1, [101]]]), 1)
  assert.deepEqual(summary, { N: 0, Vy: 0, Vz: 0, T: 0, My: 0, Mz: 100 })
})

test('内力六类：六类全非零的夹具 → 六个分量各自取两端绝对值最大', () => {
  const tuple = [1000, 300, 500, 700, 900, 1100, -2000, -400, -600, -800, -1000, -1200]
  const summary = summarizeMemberForces(endForceTableOf(tuple), new Map([[1, [101]]]), 1)
  assert.deepEqual(summary, {
    N: 2000,
    Vy: 400,
    Vz: 600,
    T: 800,
    My: 1000,
    Mz: 1200,
  })
})

test('内力六类：跨工况包络对六个分量分别取最大（不按组合系数叠加）', () => {
  const first = endForceTableOf([100, 200, 300, 400, 500, 600, 0, 0, 0, 0, 0, 0])
  const second = endForceTableOf([700, 100, 100, 100, 100, 100, 0, 0, 0, 0, 0, 0])
  const merged = summarizeMemberForcesAcrossCases(
    [{ localEndForces: first }, { localEndForces: second }],
    new Map([[1, [101]]]),
    1,
  )
  assert.deepEqual(merged, { N: 700, Vy: 200, Vz: 300, T: 400, My: 500, Mz: 600 })
})

test('构件表：端力表畸形时六列显示 —，title 保留可读问题（不把坏值当零）', () => {
  const broken = {
    values: new Array(12).fill(0),
    offsets: [0, 24],
    elementIds: [101],
    bases: ['local'],
    types: ['frame3d'],
  }
  const summary = summarizeMemberForces(broken, new Map([[1, [101]]]), 1)
  assert.match(summary.problem, /offsets 越界/)
  assert.equal(summarizeMemberForces(undefined, new Map([[1, [101]]]), 1), undefined)

  const base = sampleRunWithEndForces()
  const table = buildMemberTable(
    memberView({
      run: {
        ...base,
        result: { ...base.result, cases: { 恒载: { localEndForces: broken } } },
      },
    }),
  )
  const cells = table.rows.find((row) => row.id === 1).cells
  assert.deepEqual(
    cells.slice(6, 12).map((cell) => cell.text),
    ['—', '—', '—', '—', '—', '—'],
  )
  assert.match(cells[6].title, /offsets 越界/)
})

test('构件表：note 说明内力按单元局部轴给出（竖弯梁在 M_y、桁架式构件在 M_z）', () => {
  const table = buildMemberTable(memberView())
  assert.match(table.note, /内力按单元局部轴给出/)
  assert.match(table.note, /竖弯梁的弯矩通常在 M_y/)
  assert.match(table.note, /桁架式构件在 M_z/)
  // 夹具没有 β≠0 的构件：不补那句"随 β 转"。
  assert.doesNotMatch(table.note, /β≠0/)
})

test('构件表：有 β≠0 的构件时 note 补一句"M_y/M_z 随截面转角 β 转"', () => {
  const base = sampleDocument()
  const document = {
    ...base,
    members: base.members.map((member, index) =>
      index === 0 ? { ...member, beta: Math.PI / 6 } : member,
    ),
  }
  const table = buildMemberTable(memberView({ document }))
  assert.match(table.note, /β≠0/)
  assert.match(table.note, /M_y \/ M_z 随截面转角 β 转/)
  // β 只影响口径说明，不改变读数的映射（同一根柱仍读 M_z）。
  assert.equal(rowOf(table, 1)[11], '48.19 kN·m')
})

test('最大弯矩：取 My/Mz 的绝对值最大，并给出单元号', () => {
  const moment = maxBendingMoment(sampleEndForces())
  assert.equal(moment.value, 48190)
  assert.equal(moment.elementId, 101)
  assert.equal(maxBendingMoment(undefined), undefined)
})

test('底栏面板：五个标签都在，切换标签后渲染对应表格', () => {
  assert.deepEqual(
    TABLE_TABS.map((tab) => tab.id),
    ['members', 'results', 'loads', 'issues', 'messages'],
  )
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    documentIssues: sampleIssues(),
    memberToElements: sampleMemberToElements(),
  })
  store.connect(source)
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })

  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })

  assert.match(container.textContent, /构件表/)
  assert.match(container.textContent, /结果表/)
  assert.match(container.textContent, /荷载表/)
  assert.match(container.textContent, /校验问题/)
  assert.match(container.textContent, /消息/)
  assert.match(container.textContent, /#1/)
  assert.match(container.textContent, /90 kN/)

  const tabs = collectElements(container, (element) => element.dataset.tab !== undefined)
  const tabLabels = collectElements(
    container,
    (element) =>
      typeof element.className === 'string' &&
      element.className.split(/\s+/).includes('bio-table-tab'),
  )
  // 标签栏只做入口，不挂计数：提示数在状态栏出现一次即可（审计条目 ②）。
  // 计数没有丢——校验问题表的 note 里仍有「共 M 条错误、K 条警告」。
  assert.equal(tabLabels.length, TABLE_TABS.length)
  for (const element of tabLabels) {
    assert.doesNotMatch(element.textContent ?? '', /\d/, '底栏标签不应包含数字')
  }
  const tab = (id) => tabs.find((element) => element.dataset.tab === id)

  tab('results').dispatch('click')
  assert.match(container.textContent, /恒载/)
  assert.match(container.textContent, /0\.075 mm/)
  assert.match(container.textContent, /单元 #101/)

  tab('issues').dispatch('click')
  assert.match(container.textContent, /member-corners-missing/)
  assert.match(container.textContent, /member #4/)
  // 标签栏去掉计数后，计数仍在表格自己的 note 里（入口 ≠ 仪表盘）。
  assert.match(container.textContent, /共 2 条错误、2 条警告/)

  tab('messages').dispatch('click')
  assert.match(container.textContent, /struct\/document-changed/)
  assert.match(container.textContent, /文档已变更（1 项失效）/)

  unmount()
  assert.equal(container.childNodes.length, 0)
})

test('底栏面板：结果表无结果时渲染"尚未求解"空态', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  const tabs = collectElements(container, (element) => element.dataset.tab !== undefined)
  tabs.find((element) => element.dataset.tab === 'results').dispatch('click')
  assert.match(container.textContent, /尚未求解/)
  assert.doesNotMatch(container.textContent, /0 mm/)
  unmount()
})

test('buildTables：未知标签回退到构件表（不白屏）', () => {
  const view = memberView({ run: undefined })
  assert.equal(buildTables(view, 'nope').columns[0].label, '编号')
})

/* ─────────── B4：10 万构件的 DOM 侧 ─────────── */

test('构件表（10 万行）：rowCount/cellAt 按需取行，不为 10 万行预造 cells', () => {
  const document = sampleLargeDocument(100000)
  const table = buildMemberTable(memberView({ document }), { start: 0, end: 20 })

  assert.equal(table.rowCount, 100000)
  assert.equal(table.rows.length, 100000, '数组语义的 length 仍是真实行数')
  assert.deepEqual(Object.keys(table.rows), [], '惰性视图不把 10 万个元素物化成键')

  assert.equal(table.cellAt(0)[0].text, '#1')
  assert.equal(table.cellAt(0)[1].text, '柱')
  assert.equal(table.cellAt(99999)[0].text, '#100000')
  assert.equal(table.cellAt(99999)[1].text, '梁')
  assert.equal(table.cellAt(100000), undefined, '越界不给行（不是抛异常/undefined 行）')
  assert.equal(table.cellAt(-1), undefined)
  assert.equal(table.rowAt(99999).id, 100000)

  // 老调用方仍然可用：rows.find 会按需逐行构造，而不是预先生成。
  const first = table.rows.find((row) => row.id === 1)
  assert.equal(first.cells[0].text, '#1')
})

test('构件表（10 万行）：只渲染可见窗口的 <tr>，不是 10 万行 DOM', () => {
  const document = createStubDocument({ clientHeight: 260 })
  const store = createWorkbenchStore()
  store.setDocument(sampleLargeDocument(100000))
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })

  const dataRows = () =>
    collectElements(container, (element) => element.dataset.index !== undefined)
  const allRows = () => collectElements(container, (element) => element.tagName === 'TR')

  // 视口 260 / 行高 26 = 10 行可见；顶部没有上方缓冲 → 10 + 6 = 16 个数据行。
  assert.equal(dataRows().length, 10 + 6)
  assert.equal(dataRows()[0].dataset.index, '0')
  assert.match(container.textContent, /#1/)

  // 整张表（表头 + 2 个占位行 + 数据行）也只有 19 个 <tr>。
  assert.equal(allRows().length, 1 + 2 + 16)
  assert.ok(allRows().length < 50, `10 万行时 DOM 行数应为 ~O(视口)，实际 ${allRows().length}`)

  // 滚到第 50 行：窗口平移，行数仍是 10 + 上下各 6。
  const scrollHost = collectElements(
    container,
    (element) => element.className === 'bio-table-content',
  )[0]
  assert.ok(scrollHost, '表格内容区应存在')
  scrollHost.scrollTop = 50 * 26
  scrollHost.dispatch('scroll')
  assert.equal(dataRows().length, 10 + 6 * 2)
  assert.equal(dataRows()[0].dataset.index, String(50 - 6))
  assert.equal(dataRows()[dataRows().length - 1].dataset.index, String(50 + 10 + 6 - 1))

  unmount()
})

test('构件表：键盘 ↑/↓ 移动选中行（先滚动再选中，重绘后不跳回顶部）', () => {
  const document = createStubDocument()
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })

  const content = () =>
    collectElements(container, (element) => element.className === 'bio-table-content')[0]

  content().dispatch('keydown', { key: 'ArrowDown' })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 1 })

  content().dispatch('keydown', { key: 'ArrowDown' })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 2 })

  content().dispatch('keydown', { key: 'ArrowUp' })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 1 })

  unmount()
})

/* ─────────────────────────── 荷载表（第五个标签） ─────────────────────────── */

test('荷载表：列出所有样式下的所有荷载（样式 / 目标 / 类型 / 分量 / 数值）', () => {
  const table = buildLoadTable({ document: sampleDocument() })
  assert.equal(table.rowCount, 2, '样例文档两个样式各 1 条荷载')
  assert.equal(table.columns.map((column) => column.label).at(-1), '操作')

  const dead = table.rows.find((row) => row.patternId === 40)
  assert.ok(dead, '恒载样式的荷载有一行')
  assert.equal(dead.loadIndex, 0)
  assert.equal(dead.memberId, 3)
  assert.match(dead.cells[0].text, /恒载样式 #40 · 恒载/)
  assert.equal(dead.cells[1].text, '构件 #3 梁')
  assert.equal(dead.cells[2].text, '结点荷载')
  assert.equal(dead.cells[3].text, 'fz')
  assert.equal(dead.cells[4].text, '-60 kN')
  assert.equal(dead.cells[5].action.label, '删除')

  const wind = table.rows.find((row) => row.patternId === 41)
  assert.equal(wind.cells[3].text, 'fx')
  assert.equal(wind.cells[4].text, '30 kN')
})

test('荷载表：删除按钮把样式 id + 下标交给 ui.deleteLoad（表格不自己发请求）', () => {
  const calls = []
  const view = {
    document: sampleDocument(),
    ui: { deleteLoad: (...args) => calls.push(args) },
  }
  const table = buildLoadTable(view)
  const row = table.rows.find((item) => item.patternId === 41)
  row.cells[5].action.run()
  assert.deepEqual(calls, [[41, 0, '风载样式 #41 的第 1 条荷载']])
})

test('荷载表：无文档 / 无荷载时给可操作空态，而不是空白', () => {
  const unopened = buildLoadTable({ document: null })
  assert.equal(unopened.rowCount, 0)
  assert.match(unopened.empty.title, /尚未打开项目文档/)

  const empty = buildLoadTable({
    document: sampleDocument({ patterns: [] }),
  })
  assert.equal(empty.rowCount, 0)
  assert.match(empty.empty.hint, /施加荷载/)
})

test('荷载表：切换到底栏荷载表标签后渲染表格内容', () => {
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    documentIssues: sampleIssues(),
    memberToElements: sampleMemberToElements(),
  })
  store.connect(source)
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: [] })

  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  const tabs = collectElements(container, (element) => element.dataset.tab !== undefined)
  tabs.find((element) => element.dataset.tab === 'loads').dispatch('click')

  assert.match(container.textContent, /恒载样式 #40/)
  assert.match(container.textContent, /-60 kN/)
  assert.match(container.textContent, /共 2 条荷载/)
  unmount()
})

/* ───────────────────「结果表」命令的切换入口 ─────────────────── */

function mountTablesPanel() {
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    documentIssues: sampleIssues(),
    memberToElements: sampleMemberToElements(),
  })
  store.connect(source)
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: [] })
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  return { container, unmount }
}

/** 读底栏表格根节点当前活动标签（renderTables 把 tab 写进 dataset）。 */
function activeTableTab(container) {
  const root = collectElements(
    container,
    (element) =>
      typeof element.className === 'string' && element.className.includes('bio-bottom-tables'),
  )[0]
  return root?.dataset?.tab
}

test('showTablesTab：真的切到结果表标签并顺带展开底栏面板', () => {
  const { container, unmount } = mountTablesPanel()
  const opened = []
  const api = {
    shell: {
      openPanel(panelId) {
        opened.push(panelId)
      },
    },
  }
  assert.equal(activeTableTab(container), 'members')
  assert.equal(showTablesTab(api, 'results'), true)
  assert.deepEqual(opened, ['struct-workbench.tables'])
  assert.equal(activeTableTab(container), 'results')
  unmount()
})

test('showTablesTab：非法标签返回 false；面板未挂载时记住请求，挂载即生效', () => {
  const { container, unmount } = mountTablesPanel()
  unmount()

  assert.equal(showTablesTab({}, 'nope'), false)
  // 没挂载：返回 false（命令侧据此提示），但请求被记住。
  assert.equal(showTablesTab({}, 'results'), false)

  const { container: remounted, unmount: unmount2 } = mountTablesPanel()
  assert.equal(activeTableTab(remounted), 'results', '挂载时落到挂载前的请求标签')
  unmount2()
})

test('荷载表：点一条荷载行同时记下「这条荷载」与「它作用的构件」', () => {
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    documentIssues: sampleIssues(),
    memberToElements: sampleMemberToElements(),
  })
  store.connect(source)
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: [] })

  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  const tabs = collectElements(container, (element) => element.dataset.tab !== undefined)
  tabs.find((element) => element.dataset.tab === 'loads').dispatch('click')

  const row = () =>
    collectElements(
      container,
      (element) => element.dataset.rowKind === 'load' && element.dataset.rowId === '40:0',
    )[0]
  assert.ok(row(), '应有恒载样式第 1 条荷载的行')
  row().dispatch('click')

  assert.deepEqual(store.state.loadSelection, {
    kind: 'load',
    patternId: 40,
    loadIndex: 0,
  })
  // 构件选中仍然保留（右栏属性继续显示荷载作用的构件）。
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })
  // 选中后该行有高亮（删除命令删的就是这一行）。
  assert.match(row().className, /is-selected/)
  unmount()
})

test('结果表：极小残差按 0.000 显示（2.9e-11 N → 0.000 kN，不出现 e-14）', () => {
  const base = sampleRunWithEndForces()
  const reactions = new Array(12).fill(0)
  reactions[0] = 2.9e-11
  const displacements = new Array(12).fill(0)
  displacements[0] = 2.9e-11
  const cases = {
    ...base.result.cases,
    恒载: {
      ...base.result.cases['恒载'],
      displacements,
      reactions,
    },
  }
  const run = { ...base, result: { ...base.result, cases } }
  const table = buildResultTable({ document: sampleDocument(), run, stale: false })
  const row = rowOf(table, '恒载')
  assert.equal(row[1], '0.000 mm')
  assert.equal(row[5], '0.000 kN')
})
