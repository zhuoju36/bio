import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  TABLE_TAB_SPECS,
  tableTabs,
  buildIssueTable,
  buildMessageTable,
  buildResultTable,
  buildTables,
  createTablesPanel,
  issueTarget,
  maxBendingMoment,
  showTablesTab,
  summarizeMemberForces,
} from '../tables.js'
import { createWorkbenchStore, STRUCT_EVENTS } from '../store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import {
  createFakeSource,
  sampleDocument,
  sampleEndForces,
  sampleEvents,
  sampleIssues,
  sampleRun,
  sampleRunWithEndForces,
} from './fixtures.js'

/** 取某一行的文本数组。 */
function rowOf(table, id) {
  const row = table.rows.find((item) => item.id === id)
  assert.ok(row, `应有 id=${String(id)} 的行`)
  return row.cells.map((cell) => cell.text)
}

/** 造一个已连接数据源、已挂载的底栏表格面板。 */
function mountTablesPanel(options = {}) {
  const run = Object.hasOwn(options, 'run') ? options.run : sampleRunWithEndForces()
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: options.document ?? sampleDocument(),
    run,
    documentIssues: options.documentIssues ?? sampleIssues(),
  })
  store.connect(source)
  // 先编辑再求解：消息页能看到两条 struct/* 事件；结果表恢复为 fresh。
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  if (run !== undefined) source.emit(STRUCT_EVENTS.resultChanged, { run })
  const document = createStubDocument(
    options.clientHeight === undefined ? {} : { clientHeight: options.clientHeight },
  )
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  return { store, container, unmount }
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

function tabButton(container, id) {
  return collectElements(
    container,
    (element) => element.dataset.tab === id && element.tagName === 'DIV',
  )[0]
}

/* ───────────────────────────── 结果表（只有概览） ───────────────────────────── */

test('结果表：每工况最大位移/位置/最大弯矩/位置/支座反力', () => {
  const table = buildResultTable({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    stale: false,
  })
  assert.deepEqual(
    table.columns.map((column) => column.label),
    [
      t('workbench.case'),
      t('workbench.max-displacement'),
      t('workbench.location'),
      t('workbench.max-bending-moment'),
      t('workbench.location'),
      t('workbench.support-reactions'),
    ],
  )
  assert.deepEqual(rowOf(table, t('workbench.dead')), [
    t('workbench.dead'),
    '7.5e-5 m',
    '结点 1',
    '48.19 kN·m',
    '单元 #101',
    '90 kN',
  ])
  assert.deepEqual(rowOf(table, t('workbench.wind')), [
    t('workbench.wind'),
    '0.0021 m',
    '结点 1',
    '48.19 kN·m',
    '单元 #101',
    '30 kN',
  ])
})

test('结果表：最大位移位置用 nodeOrder 显示真实结点 id（稀疏 id 不再显示结果下标）', () => {
  const table = buildResultTable({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    stale: false,
    nodeOrder: [9000002, 10001994],
  })
  assert.equal(rowOf(table, t('workbench.dead'))[2], '结点 9000002')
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
  assert.equal(rowOf(table, t('workbench.dead'))[3], '—')
  assert.match(table.note, /localEndForces/)
})

test('结果表：位移数组坏掉时该工况不给最大值（不猜）', () => {
  const base = sampleRunWithEndForces()
  const run = sampleRunWithEndForces({
    result: { ...base.result, cases: { 恒载: { kind: 'static', localEndForces: sampleEndForces() } } },
  })
  const table = buildResultTable({ document: sampleDocument(), run })
  assert.deepEqual(rowOf(table, t('workbench.dead')).slice(1, 2), ['—'])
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
      ...base.result.cases[t('workbench.dead')],
      displacements,
      reactions,
    },
  }
  const run = { ...base, result: { ...base.result, cases } }
  const table = buildResultTable({ document: sampleDocument(), run, stale: false })
  const row = rowOf(table, t('workbench.dead'))
  assert.equal(row[1], '0.000 m')
  assert.equal(row[5], '0.000 kN')
})

test('结果表：不出现任何分量选择器（概览/位移/轴力/剪力/扭矩/弯矩/实体应力）', () => {
  const { container, unmount } = mountTablesPanel()
  try {
    // 原语 Button 把选择器写成 data-component；P159 之后一个都不该有。
    assert.equal(
      collectElements(container, (element) => element.dataset.component !== undefined).length,
      0,
      '结果表没有分量选择按钮',
    )
    const heads = collectElements(container, (element) => element.tagName === 'TH')
    assert.deepEqual(
      heads.map((element) => element.textContent),
      [
        t('workbench.case'),
        t('workbench.max-displacement'),
        t('workbench.location'),
        t('workbench.max-bending-moment'),
        t('workbench.location'),
        t('workbench.support-reactions'),
      ],
      '结果表只有概览六列',
    )
    assert.doesNotMatch(
      container.textContent,
      /概览|轴力 N|剪力 V_v|剪力 V_w|扭矩 T|弯矩 M_v|弯矩 M_w|实体应力/,
      '结果表区域不再出现分量入口',
    )
  } finally {
    unmount()
  }
})

/* ───────────────────────────── 校验问题 / 消息 ───────────────────────────── */

test('校验问题表：code/severity/message/subject 映射；可关联对象给选择目标', () => {
  const table = buildIssueTable({ document: sampleDocument(), documentIssues: sampleIssues() })
  assert.equal(table.rows.length, 4)
  assert.deepEqual(rowOf(table, 0), [
    t('workbench.error'),
    'member-corners-missing',
    '构件 4（beam）派生为 shell4 的角点缺失；请补 corners 或改 behavior。',
    'member #4',
  ])
  assert.deepEqual(table.rows[0].selection, { kind: 'member', id: 4 })
  assert.equal(table.rows[2].selection.kind, 'section')
  assert.equal(table.rows[3].selection, undefined, '没有 subject 的问题不可选')
  assert.match(table.note, /2 条错误、2 条警告/)
})

test('校验问题表：体块诊断码保留原文，title 补人话名与服务端原因', () => {
  const table = buildIssueTable({
    document: sampleDocument(),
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
        subject: 4,
        message: '构件 4（solid，8 点）的顶点几何退化。',
      },
    ],
  })
  const codeCell = table.rows[0].cells[1]
  assert.equal(codeCell.text, 'solid-density-missing', 'code 原文必须保留（可引用 / 可搜索）')
  assert.match(codeCell.title, /密度/, 'title 补人话名')
  assert.match(codeCell.title, /缺少密度/, 'title 也带服务端原文')
  assert.deepEqual(table.rows[0].selection, { kind: 'member', id: 3 })
  assert.deepEqual(table.rows[1].selection, { kind: 'member', id: 4 })
})

test('校验问题表：自动忽略的派生 warning 合并显示，并可跳到对应构件', () => {
  const table = buildIssueTable({
    document: sampleDocument(),
    documentIssues: [],
    warnings: [
      {
        code: 'temperature-load-auto-ignored',
        severity: 'warning',
        message: '样式 全模型温度（id 10）loads[0] 在构件 7 上被自动忽略：只导荷面没有派生单元。',
        member: 7,
      },
    ],
  })
  assert.equal(table.rows.length, 1)
  assert.deepEqual(rowOf(table, 0), [
    t('workbench.warning'),
    'temperature-load-auto-ignored',
    '样式 全模型温度（id 10）loads[0] 在构件 7 上被自动忽略：只导荷面没有派生单元。',
    'member #7',
  ])
  assert.deepEqual(table.rows[0].selection, { kind: 'member', id: 7 })
  assert.match(table.note, /0 条错误、1 条警告/)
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
  // P5.1：solid-* 与 member-vertices-* 的 subject 也是构件 id。
  assert.deepEqual(issueTarget({ code: 'solid-density-missing', subject: 8 }), {
    kind: 'member',
    id: 8,
  })
  assert.deepEqual(issueTarget({ code: 'member-vertices-degenerate', subject: 9 }), {
    kind: 'member',
    id: 9,
  })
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
  assert.equal(rowOf(table, '1')[2], t('workbench.results-updated'))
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

/* ───────────────────────────── 最大弯矩 ───────────────────────────── */

test('最大弯矩：取 My/Mz 的绝对值最大，并给出单元号', () => {
  const moment = maxBendingMoment(sampleEndForces())
  assert.equal(moment.value, 48190)
  assert.equal(moment.elementId, 101)
  assert.equal(maxBendingMoment(undefined), undefined)
})

test('B3-H5：frame3d-corotational / frame3d-plastic 的局部 12 元组进入最大弯矩与构件内力汇总', () => {
  const table = {
    values: [
      -10000, 2000, 0, 0, -35000, 12000, 10000, -2000, 0, 0, 28000, -8000,
      -5000, 1000, 0, 0, -18000, 42000, 5000, -1000, 0, 0, 14000, -6000,
    ],
    offsets: [0, 12, 24],
    elementIds: [201, 202],
    bases: ['local', 'local'],
    types: ['frame3d-corotational', 'frame3d-plastic'],
  }
  const moment = maxBendingMoment(table)
  assert.equal(moment?.value, 42000)
  assert.equal(moment?.elementId, 202)

  const summary = summarizeMemberForces(table, new Map([[1, [201]]]), 1)
  assert.equal(summary?.N, 10000)
  assert.equal(summary?.Mv, 35000)

  const base = sampleRunWithEndForces()
  const nonlinearRun = {
    ...base,
    result: {
      cases: {
        非线性: {
          kind: 'nonlinear',
          displacements: base.result.cases[t('workbench.dead')].displacements,
          reactions: base.result.cases[t('workbench.dead')].reactions,
          globalEndForces: {
            values: table.values.slice(0, 12),
            offsets: [0, 12],
            elementIds: [201],
            bases: ['local'],
            types: ['frame3d-corotational'],
          },
        },
      },
    },
  }
  const resultTable = buildResultTable({ document: sampleDocument(), run: nonlinearRun, stale: false })
  assert.equal(rowOf(resultTable, '非线性')[3], '-35 kN·m')
  assert.equal(rowOf(resultTable, '非线性')[4], '单元 #201')
})

/* ───────────────────────────── 底栏：三个标签 ───────────────────────────── */

test('底栏面板：只有三个标签，顺序是 结果表 / 校验问题 / 消息', () => {
  assert.deepEqual(
    TABLE_TAB_SPECS.map((tab) => tab.id),
    ['results', 'issues', 'messages'],
  )
  assert.deepEqual(
    TABLE_TAB_SPECS.map((tab) => t(tab.key)),
    [t('workbench.results-table'), t('workbench.checks'), t('workbench.messages')],
  )
  // 构件表 / 荷载表两个入口彻底消失（不是隐藏，而是不再有标签）。
  assert.deepEqual(
    tableTabs().map((tab) => tab.label),
    [t('workbench.results-table'), t('workbench.checks'), t('workbench.messages')],
  )
})

test('底栏面板：默认落在结果表；切换标签后渲染对应表格', () => {
  const { container, unmount } = mountTablesPanel()
  try {
    assert.equal(activeTableTab(container), 'results', '面板打开默认是结果表')
    const ids = collectElements(
      container,
      (element) => element.dataset.tab !== undefined && element.tagName === 'DIV',
    ).map((element) => element.dataset.tab)
    assert.deepEqual(ids, ['results', 'issues', 'messages'])
    assert.equal(tabButton(container, 'members'), undefined, '没有构件表标签')
    assert.equal(tabButton(container, 'loads'), undefined, '没有荷载表标签')
    assert.match(container.textContent, /恒载/)
    assert.match(container.textContent, /7\.5e-5 m/)
    assert.match(container.textContent, /48\.19 kN·m/)
    assert.doesNotMatch(container.textContent, /构件表|荷载表/)

    tabButton(container, 'issues').dispatch('click')
    assert.equal(activeTableTab(container), 'issues')
    assert.match(container.textContent, /member-corners-missing/)
    assert.match(container.textContent, /member #4/)
    assert.match(container.textContent, /共 2 条错误、2 条警告/)

    tabButton(container, 'messages').dispatch('click')
    assert.equal(activeTableTab(container), 'messages')
    assert.match(container.textContent, /struct\/document-changed/)
    assert.match(container.textContent, /文档已变更（1 项失效）/)

    tabButton(container, 'results').dispatch('click')
    assert.equal(activeTableTab(container), 'results')
  } finally {
    unmount()
  }
})

test('底栏面板：标签栏只放标签名，不挂计数', () => {
  const { container, unmount } = mountTablesPanel()
  try {
    const labels = collectElements(
      container,
      (element) =>
        typeof element.className === 'string' &&
        element.className.split(/\s+/).includes('bio-table-tab'),
    )
    assert.equal(labels.length, 3)
    for (const element of labels) {
      assert.doesNotMatch(element.textContent ?? '', /\d/, '底栏标签不应包含数字')
    }
  } finally {
    unmount()
  }
})

test('底栏面板：结果表无结果时渲染"尚未求解"空态', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  try {
    assert.equal(activeTableTab(container), 'results')
    assert.match(container.textContent, /尚未求解/)
    assert.doesNotMatch(container.textContent, /0 mm/)
  } finally {
    unmount()
  }
})

test('底栏面板：结果表过期时不显示旧数字', () => {
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    documentIssues: sampleIssues(),
  })
  store.connect(source)
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  try {
    assert.match(container.textContent, /结果已过期/)
    assert.doesNotMatch(container.textContent, /7\.5e-5 m|48\.19 kN·m|90 kN/)
  } finally {
    unmount()
  }
})

test('buildTables：未知 / 历史标签回退到结果表（构件表、荷载表不会复活）', () => {
  const view = { document: sampleDocument(), run: sampleRunWithEndForces(), stale: false }
  const expected = buildResultTable(view).columns.map((column) => column.key)
  assert.deepEqual(buildTables(view, 'results').columns.map((column) => column.key), expected)
  assert.deepEqual(buildTables(view, 'members').columns.map((column) => column.key), expected)
  assert.deepEqual(buildTables(view, 'loads').columns.map((column) => column.key), expected)
  assert.deepEqual(buildTables(view, 'nope').columns.map((column) => column.key), expected)
  assert.deepEqual(buildTables(view, undefined).columns.map((column) => column.key), expected)
})

/* ───────────────────────────── 虚拟列表（概览行） ───────────────────────────── */

test('结果表概览（1000 工况行）：只渲染可见窗口的 <tr>，仍走虚拟列表', () => {
  const cases = {}
  for (let index = 0; index < 1000; index += 1) {
    cases[`工况 ${index + 1}`] = {
      displacements: [0, 0, 0.001 * (index + 1), 0, 0, 0],
      reactions: [0, 0, 1000 * (index + 1), 0, 0, 0],
    }
  }
  const base = sampleRun()
  const run = { ...base, result: { ...base.result, cases } }
  const { container, unmount } = mountTablesPanel({ run, clientHeight: 260 })
  try {
    const dataRows = () =>
      collectElements(container, (element) => element.dataset.index !== undefined)
    const allRows = () => collectElements(container, (element) => element.tagName === 'TR')
    // 视口 260 / 行高 26 = 10 行可见；顶部没有上方缓冲 → 10 + 6 = 16 个数据行。
    assert.equal(dataRows().length, 10 + 6)
    assert.equal(dataRows()[0].dataset.index, '0')
    assert.ok(allRows().length < 50, `1000 行时 DOM 行数应为 ~O(视口)，实际 ${allRows().length}`)

    const scrollHost = collectElements(
      container,
      (element) => element.className === 'bio-table-content',
    )[0]
    assert.ok(scrollHost, '表格内容区应存在')
    scrollHost.scrollTop = 50 * 26
    scrollHost.dispatch('scroll')
    assert.equal(dataRows().length, 10 + 6 * 2)
    assert.equal(dataRows()[0].dataset.index, String(50 - 6))
  } finally {
    unmount()
  }
})

test('校验问题表：点一行选中出问题的构件；键盘 ↑/↓ 移动', () => {
  const { store, container, unmount } = mountTablesPanel()
  try {
    tabButton(container, 'issues').dispatch('click')
    // 每次选中都会触发重绘：键盘事件要重新取当前内容区（旧节点已摘掉监听）。
    const press = (key) =>
      collectElements(
        container,
        (element) => element.className === 'bio-table-content',
      )[0].dispatch('keydown', { key })
    // 第一条问题是 member #4（角点缺失）：点击行把画布带到那根构件。
    const firstRow = collectElements(
      container,
      (element) => element.tagName === 'TR' && element.dataset.index === '0',
    )[0]
    firstRow.dispatch('click')
    assert.deepEqual(store.state.selection, { kind: 'member', id: 4 })

    press('ArrowDown')
    assert.deepEqual(store.state.selection, { kind: 'member', id: 4 })
    press('ArrowDown')
    assert.deepEqual(store.state.selection, { kind: 'member', id: 1 })
    press('ArrowUp')
    assert.deepEqual(store.state.selection, { kind: 'member', id: 4 })
  } finally {
    unmount()
  }
})

/* ───────────────────────── 「结果表」命令的切换入口 ───────────────────────── */

test('showTablesTab：切到结果表 / 校验问题 / 消息并顺带展开底栏面板', () => {
  const { container, unmount } = mountTablesPanel()
  try {
    const opened = []
    const api = {
      shell: {
        openPanel(panelId) {
          opened.push(panelId)
        },
      },
    }
    assert.equal(activeTableTab(container), 'results')
    assert.equal(showTablesTab(api, 'results'), true)
    assert.deepEqual(opened, ['struct-workbench.tables'])
    assert.equal(activeTableTab(container), 'results')

    assert.equal(showTablesTab(api, 'issues'), true)
    assert.equal(activeTableTab(container), 'issues')
    assert.equal(showTablesTab(api, 'messages'), true)
    assert.equal(activeTableTab(container), 'messages')
  } finally {
    unmount()
  }
})

test('showTablesTab：构件表 / 荷载表 / 未知标签返回 false，不改变当前标签', () => {
  const { container, unmount } = mountTablesPanel()
  try {
    assert.equal(showTablesTab({}, 'members'), false)
    assert.equal(showTablesTab({}, 'loads'), false)
    assert.equal(showTablesTab({}, 'nope'), false)
    assert.equal(activeTableTab(container), 'results', '非法标签不改变当前标签')
  } finally {
    unmount()
  }
})

test('showTablesTab：面板未挂载时记住请求，挂载即生效；非法请求回退结果表', () => {
  const first = mountTablesPanel()
  first.unmount()

  assert.equal(showTablesTab({}, 'members'), false)
  // 没挂载：返回 false（命令侧据此提示），但请求被记住。
  assert.equal(showTablesTab({}, 'issues'), false)

  const remounted = mountTablesPanel()
  try {
    assert.equal(activeTableTab(remounted.container), 'issues', '挂载时落到挂载前的请求标签')
  } finally {
    remounted.unmount()
  }

  assert.equal(showTablesTab({}, 'members'), false)
  const third = mountTablesPanel()
  try {
    assert.equal(activeTableTab(third.container), 'results', '非法请求不写入 pending，默认结果表')
  } finally {
    third.unmount()
  }
})
