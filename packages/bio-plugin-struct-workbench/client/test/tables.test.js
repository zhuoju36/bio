import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  TABLE_TAB_SPECS,
  RESULT_COMPONENT_OPTIONS,
  RESULT_COMPONENT_OVERVIEW,
  SOLID_STRESS_COMPONENT,
  tableTabs,
  buildComponentResultTable,
  buildIssueTable,
  buildLoadTable,
  buildMemberTable,
  buildMessageTable,
  buildResultTable,
  buildSolidStressTable,
  buildTables,
  componentValueText,
  documentHasSolidMembers,
  hasSolidStressResults,
  resultComponentOptions,
  solidStressText,
  createTablesPanel,
  issueTarget,
  maxBendingMoment,
  readEndForceTable,
  showResultComponent,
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

test('构件表：编号/类型/截面/材料/β/L/状态来自文档，没有内力列', () => {
  const table = buildMemberTable(memberView())
  assert.deepEqual(
    table.columns.map((column) => column.label),
    [
      t('workbench.id'),
      t('workbench.type'),
      t('workbench.tables.col.element'),
      t('workbench.section'),
      t('workbench.material'),
      'β',
      'L / m',
      t('workbench.status'),
    ],
  )
  // 审计条目 ④：六类内力列从构件表移除；这里用"没有带单位的内力列"钉住，
  // 防止以后又把 N / V_y / M_z 之类加回来造成两处重复。
  assert.ok(
    !table.columns.some((column) => /kN|kN·m/.test(column.label)),
    '构件表不应再出现内力列',
  )
  assert.equal(table.rows.length, 4)
  assert.deepEqual(rowOf(table, 1), [
    '#1',
    t('workbench.frame'),
    '—',
    '300×600',
    'C30',
    '0°',
    '4 m',
    '提示 1',
  ])
  assert.deepEqual(rowOf(table, 3), [
    '#3',
    t('workbench.frame'),
    '—',
    '300×600',
    'C30',
    '0°',
    '6 m',
    'OK',
  ])
})

test('构件表类型列：按维度显示框架/面/体块，面行为加后缀（壳缺省只显示"面"）', () => {
  const document = sampleDocument()
  document.members = document.members.map((member) =>
    member.id === 1
      ? { ...member, kind: 'surface', surface: { behavior: 'plate' } }
      : member.id === 2
        ? {
            id: member.id,
            kind: 'solid',
            materialId: member.materialId,
            // 8 点 → hex8（体块可以没有 points）。
            vertices: [
              [0, 0, 0],
              [1, 0, 0],
              [1, 1, 0],
              [0, 1, 0],
              [0, 0, 1],
              [1, 0, 1],
              [1, 1, 1],
              [0, 1, 1],
            ],
          }
        : member.id === 3
          ? { ...member, kind: 'surface', surface: { behavior: 'none' } }
          : { ...member, kind: 'surface' },
  )
  const table = buildMemberTable(memberView({ document }))
  assert.equal(rowOf(table, 1)[1], '面（板）')
  assert.equal(rowOf(table, 2)[1], '体块')
  assert.equal(rowOf(table, 3)[1], '面（只导荷）')
  assert.equal(rowOf(table, 4)[1], '面', '缺省 shell 只显示"面"')
  // 单元 / 顶点列：体块给 hex8 + 顶点数，其它构件给 —。
  assert.equal(rowOf(table, 2)[2], 'hex8 · 8')
  assert.equal(rowOf(table, 1)[2], '—')
  // 分类色与类型列文字同源（表头之外仍能一眼区分维度 / 面行为）。
  assert.equal(table.rows.find((row) => row.id === 1)?.cells[1].tone, '#e0b06a')
  assert.equal(table.rows.find((row) => row.id === 2)?.cells[1].tone, '#c0a080')
  assert.equal(table.rows.find((row) => row.id === 4)?.cells[1].tone, '#7bd88f')
  // 旧角色词（梁/柱/墙/板）不得出现在类型列。
  for (const id of [1, 2, 3, 4]) {
    assert.doesNotMatch(rowOf(table, id)[1], /梁|柱|墙/)
  }
})

test('构件表：校验问题按 member- 前缀与 subject 归到构件（error 红/ warning 黄不混）', () => {
  const table = buildMemberTable(memberView())
  assert.equal(rowOf(table, 4)[7], '错误 1')
  assert.equal(rowOf(table, 1)[7], '提示 1')
  assert.equal(rowOf(table, 2)[7], 'OK')
})

test('构件表：没有校验收据时状态列显示 —，不谎报 OK', () => {
  const table = buildMemberTable(memberView({ documentIssues: undefined }))
  assert.equal(rowOf(table, 1)[7], '—')
  assert.match(table.note, /数据源未提供校验问题/)
})

test('构件表：没有结果时也不补内力列——内力只在结果表看', () => {
  const table = buildMemberTable(memberView({ run: undefined, stale: false }))
  // 列集合不随"有没有结果"变化：构件表根本没有内力列可填 —。
  assert.deepEqual(
    table.columns.map((column) => column.key),
    ['id', 'kind', 'element', 'section', 'material', 'beta', 'length', 'status'],
  )
  // 内力在哪看：结果表在没有结果时给"尚未求解"，而不是在构件表补一列占位。
  const results = buildResultTable({ document: sampleDocument() })
  assert.match(results.empty.title, /尚未求解/)
})

test('构件表：结果过期也不会冒出旧内力（表里没有内力列）', () => {
  const table = buildMemberTable(memberView({ stale: true }))
  assert.ok(!table.columns.some((column) => /kN/.test(column.label)))
})

test('构件内力包络：没有"构件→单元"映射时不按 id 相等去猜', () => {
  // 这条决策点现在只活在聚合函数里（构件表不再用它）：映射缺失与
  // "映射给了但没有这根构件"必须报不同原因，不能拿 id 相等去兜底。
  assert.match(summarizeMemberForces(sampleEndForces(), undefined, 1).problem, /memberToElements/)
  assert.match(
    summarizeMemberForces(sampleEndForces(), new Map(), 1).problem,
    /没有该构件的单元端力/,
  )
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
    [t('workbench.case'), t('workbench.max-displacement'), t('workbench.location'), t('workbench.max-bending-moment'), t('workbench.location'), t('workbench.support-reactions')],
  )
  assert.deepEqual(rowOf(table, t('workbench.dead')), [
    t('workbench.dead'),
    '0.075 mm',
    '结点 1',
    '48.19 kN·m',
    '单元 #101',
    '90 kN',
  ])
  assert.deepEqual(rowOf(table, t('workbench.wind')), [
    t('workbench.wind'),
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
  assert.equal(rowOf(table, t('workbench.dead'))[3], '—')
  assert.match(table.note, /localEndForces/)
})

test('结果表：位移数组坏掉时该工况不给最大值（不猜）', () => {
  const base = sampleRunWithEndForces()
  const run = sampleRunWithEndForces({
    result: { ...base.result, cases: { 恒载: { localEndForces: sampleEndForces() } } },
  })
  const table = buildResultTable({ document: sampleDocument(), run })
  assert.deepEqual(rowOf(table, t('workbench.dead')).slice(1, 2), ['—'])
})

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

test('构件内力包络：端力表畸形时给可读问题（不把坏值当零）', () => {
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
})

test('构件表：note 不再残留内力口径说明（内力归结果表，审计条目 ④）', () => {
  const table = buildMemberTable(memberView())
  assert.doesNotMatch(table.note, /内力|M_y|V_y|端力|β≠0/)
})

test('构件表：β 列仍从文档读取（β≠0 的构件显示真实角度）', () => {
  const base = sampleDocument()
  const document = {
    ...base,
    members: base.members.map((member, index) =>
      index === 0 ? { ...member, beta: Math.PI / 6 } : member,
    ),
  }
  const table = buildMemberTable(memberView({ document }))
  // β 是几何/属性列，随审计条目 ④ 一并保留（不是被删掉的内力列）。
  assert.equal(rowOf(table, 1)[5], '30°')
})

test('最大弯矩：取 My/Mz 的绝对值最大，并给出单元号', () => {
  const moment = maxBendingMoment(sampleEndForces())
  assert.equal(moment.value, 48190)
  assert.equal(moment.elementId, 101)
  assert.equal(maxBendingMoment(undefined), undefined)
})

test('底栏面板：五个标签都在，切换标签后渲染对应表格', () => {
  assert.deepEqual(
    TABLE_TAB_SPECS.map((tab) => tab.id),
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
  // 先编辑（按需求结果立即 stale，不再显示旧数字），再成功求解恢复结果；
  // 这条用例验证的是"结果表标签里有什么"，同时让消息页看到两条事件。
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  source.emit(STRUCT_EVENTS.resultChanged, { run: sampleRunWithEndForces() })

  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })

  assert.match(container.textContent, /构件表/)
  assert.match(container.textContent, /结果表/)
  assert.match(container.textContent, /荷载表/)
  assert.match(container.textContent, /校验问题/)
  assert.match(container.textContent, /消息/)
  assert.match(container.textContent, /#1/)
  // 构件表不再有内力列（审计条目 ④）：打开时看不到 90 kN 之类的端力数字。
  assert.doesNotMatch(container.textContent, / kN/)

  const tabs = collectElements(container, (element) => element.dataset.tab !== undefined)
  const tabLabels = collectElements(
    container,
    (element) =>
      typeof element.className === 'string' &&
      element.className.split(/\s+/).includes('bio-table-tab'),
  )
  // 标签栏只做入口，不挂计数：提示数在状态栏出现一次即可（审计条目 ②）。
  // 计数没有丢——校验问题表的 note 里仍有「共 M 条错误、K 条警告」。
  assert.equal(tabLabels.length, tableTabs().length)
  for (const element of tabLabels) {
    assert.doesNotMatch(element.textContent ?? '', /\d/, '底栏标签不应包含数字')
  }
  const tab = (id) => tabs.find((element) => element.dataset.tab === id)

  tab('results').dispatch('click')
  assert.match(container.textContent, /恒载/)
  assert.match(container.textContent, /0\.075 mm/)
  assert.match(container.textContent, /单元 #101/)
  // 内力在结果表：最大弯矩与支座反力仍在（审计条目 ④ 只删构件表的列）。
  assert.match(container.textContent, /48\.19 kN·m/)
  assert.match(container.textContent, /90 kN/)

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
  assert.equal(buildTables(view, 'nope').columns[0].label, t('workbench.id'))
})

/* ─────────── B4：10 万构件的 DOM 侧 ─────────── */

test('构件表（10 万行）：rowCount/cellAt 按需取行，不为 10 万行预造 cells', () => {
  const document = sampleLargeDocument(100000)
  const table = buildMemberTable(memberView({ document }), { start: 0, end: 20 })

  assert.equal(table.rowCount, 100000)
  assert.equal(table.rows.length, 100000, '数组语义的 length 仍是真实行数')
  assert.deepEqual(Object.keys(table.rows), [], '惰性视图不把 10 万个元素物化成键')

  assert.equal(table.cellAt(0)[0].text, '#1')
  assert.equal(table.cellAt(0)[1].text, t('workbench.frame'))
  assert.equal(table.cellAt(99999)[0].text, '#100000')
  assert.equal(table.cellAt(99999)[1].text, t('workbench.frame'))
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
  assert.equal(table.columns.map((column) => column.label).at(-1), t('workbench.actions'))

  const dead = table.rows.find((row) => row.patternId === 40)
  assert.ok(dead, '恒载样式的荷载有一行')
  assert.equal(dead.loadIndex, 0)
  assert.equal(dead.memberId, 3)
  assert.match(dead.cells[0].text, /恒载样式 #40 · 恒载/)
  assert.equal(dead.cells[1].text, '构件 #3 框架')
  assert.equal(dead.cells[2].text, t('workbench.tables.nodal-load'))
  assert.equal(dead.cells[3].text, 'fz')
  assert.equal(dead.cells[4].text, '-60 kN')
  assert.equal(dead.cells[5].action.label, t('workbench.delete'))

  const wind = table.rows.find((row) => row.patternId === 41)
  assert.equal(wind.cells[3].text, 'fx')
  assert.equal(wind.cells[4].text, '30 kN')
})

test('荷载表：强制节点位移的类型列 / 分量 / 数值（m 与 rad 分开）', () => {
  const table = buildLoadTable({
    document: sampleDocument({
      patterns: [
        {
          id: 40,
          name: '位移样式',
          kind: 'dead',
          loads: [
            {
              kind: 'displacement',
              member: 3,
              end: 'j',
              components: { ux: 0.01, rz: -0.002 },
            },
          ],
        },
      ],
    }),
  })
  const row = table.rows[0]
  assert.equal(row.cells[2].text, t('workbench.displacement-load'))
  assert.equal(row.cells[3].text, 'ux')
  assert.equal(row.cells[4].text, '0.01 m')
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
  assert.match(empty.empty.hint, /节点荷载 \/ 框架荷载 \/ 面荷载/)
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
      ...base.result.cases[t('workbench.dead')],
      displacements,
      reactions,
    },
  }
  const run = { ...base, result: { ...base.result, cases } }
  const table = buildResultTable({ document: sampleDocument(), run, stale: false })
  const row = rowOf(table, t('workbench.dead'))
  assert.equal(row[1], '0.000 mm')
  assert.equal(row[5], '0.000 kN')
})

/* ─────────────────── 结果表「按分量」视图（P46） ─────────────────── */

/** 按分量的结果表视图：结果、映射都给全。 */
function componentView(component, overrides = {}) {
  return {
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    stale: false,
    memberToElements: sampleMemberToElements(),
    ...overrides,
  }
}

/** 底栏表格面板挂载后的根容器（结果标签 + 指定分量）。 */
function mountResultTable(component) {
  const store = createWorkbenchStore()
  const view = componentView(component)
  const source = createFakeSource({
    document: view.document,
    run: view.run,
    memberToElements: view.memberToElements,
  })
  store.connect(source)
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  // 切到结果表标签后再切分量（选择器只在结果标签下渲染）。
  const resultsTab = collectElements(
    container,
    (element) => element.dataset.tab === 'results',
  )[0]
  resultsTab.dispatch('click')
  if (component !== undefined) {
    const button = collectElements(
      container,
      (element) => element.dataset.component === component,
    )[0]
    button.dispatch('click')
  }
  return { container, unmount }
}

test('分量结果表：列构件/工况/端/值/单位，值与功能区口径一致（N = 90 kN）', () => {
  const table = buildComponentResultTable(componentView('N'), 'N')
  assert.deepEqual(
    table.columns.map((column) => column.label),
    [
      t('workbench.tables.col.member'),
      t('workbench.case'),
      t('workbench.tables.col.end'),
      t('workbench.tables.col.value'),
      t('workbench.tables.col.unit'),
    ],
  )
  const row = table.rows.find((item) => item.id === `${t('workbench.dead')}:2:102:i`)
  assert.ok(row, '构件 #2 的轴力行应存在')
  assert.deepEqual(
    row.cells.map((cell) => cell.text),
    ['#2', t('workbench.dead'), 'i', '90', 'kN'],
  )
  // 单位列是工程符号，不进 i18n；数值列不带单位。
  assert.equal(row.cells[4].text, 'kN')
  assert.equal(table.columns[4].numeric, undefined, '单位列不是数字列')
})

test('分量结果表：弯矩 M_z 读数按 3 位有效数字 + kN·m', () => {
  const table = buildComponentResultTable(componentView('M_z'), 'M_z')
  const row = table.rows.find((item) => item.id === `${t('workbench.dead')}:1:101:i`)
  assert.ok(row)
  assert.deepEqual(row.cells.map((cell) => cell.text), [
    '#1',
    t('workbench.dead'),
    'i',
    '-48.2',
    'kN·m',
  ])
})

test('分量结果表：未求解显示"尚未求解"、过期显示"结果已过期"，都不显示 0', () => {
  const waiting = buildComponentResultTable(
    componentView('N', { run: undefined }),
    'N',
  )
  assert.equal(waiting.rows.length, 0)
  assert.match(waiting.empty.title, /尚未求解/)

  const expired = buildComponentResultTable(
    componentView('N', { stale: true }),
    'N',
  )
  assert.equal(expired.rows.length, 0)
  assert.match(expired.empty.title, /结果已过期/)
})

test('分量结果表：缺端力给空态与原因，绝不把"没有数据"显示成内力 0', () => {
  const table = buildComponentResultTable(
    componentView('N', { run: sampleRun() }),
    'N',
  )
  assert.equal(table.rows.length, 0)
  assert.match(table.empty.title, /端力表/)
  assert.match(table.empty.hint, /0/)
})

test('分量结果表：畸形段跳过并计数（note 里能读到跳过条数）', () => {
  const malformed = {
    values: [-1000, 0, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 0, 1, 2, 3],
    offsets: [0, 12, 15],
    elementIds: [101, 102],
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
  const base = sampleRunWithEndForces()
  const run = {
    ...base,
    result: {
      ...base.result,
      cases: { [t('workbench.dead')]: { localEndForces: malformed } },
    },
  }
  const table = buildComponentResultTable(
    componentView('N', { run }),
    'N',
  )
  assert.equal(table.rows.length, 1)
  // 长度不足的 102 + 映射里有、端力表里没有的 103/104，共 3 条。
  assert.match(table.note, /跳过 3 条畸形端力/)
})

test('分量结果表：位移是结点量，构件/端显示 —，单位 mm', () => {
  const table = buildComponentResultTable(componentView('displacement'), 'displacement')
  assert.ok(table.rows.length > 0)
  const row = table.rows[0]
  assert.equal(row.cells[0].text, '—', '位移没有构件归属')
  assert.equal(row.cells[2].text, '—', '位移没有端')
  assert.equal(row.cells[4].text, 'mm')
  // 恒载位移数组里最大平动 |uZ| = 7.5e-5 m = 0.075 mm，转角 7.6e-4 rad 不参与。
  const dead = table.rows.find((item) => item.id.startsWith(`${t('workbench.dead')}:`))
  assert.equal(dead.cells[3].text, '-0.075')
})

test('底栏面板：结果表顶部的分量选择器（8 个分段按钮）与切换后的表头', () => {
  const { container, unmount } = mountResultTable()
  const buttons = collectElements(
    container,
    (element) => element.dataset.component !== undefined,
  )
  assert.deepEqual(
    buttons.map((element) => element.dataset.component),
    RESULT_COMPONENT_OPTIONS.map((option) => option.id),
    '分段按钮的顺序与词条清单一致',
  )
  // 默认停在概览：表头是总览的六列。
  assert.ok(buttons.find((element) => element.dataset.component === RESULT_COMPONENT_OVERVIEW))
  const overviewHeads = collectElements(container, (element) => element.tagName === 'TH')
  assert.equal(overviewHeads.length, 6, '概览仍是原来的六列')

  // 切到轴力 N：表头变成 构件/工况/端/值/单位，行里出现 #2。
  const axial = buttons.find((element) => element.dataset.component === 'N')
  axial.dispatch('click')
  const heads = collectElements(container, (element) => element.tagName === 'TH')
  assert.deepEqual(
    heads.map((element) => element.textContent),
    [
      t('workbench.tables.col.member'),
      t('workbench.case'),
      t('workbench.tables.col.end'),
      t('workbench.tables.col.value'),
      t('workbench.tables.col.unit'),
    ],
  )
  assert.match(container.textContent, /#2/)
  assert.match(
    collectElements(
      container,
      (element) => element.dataset.component !== undefined && element.className.includes('is-active'),
    )[0]?.textContent ?? '',
    /轴力 N/,
    '选中的分段按钮是轴力 N',
  )
  unmount()
})

test('底栏面板：分量选择在切标签后保持（面板内状态，不写 localStorage）', () => {
  const { container, unmount } = mountResultTable('M_z')
  const activeComponent = () =>
    collectElements(
      container,
      (element) => element.dataset.component !== undefined && element.className.includes('is-active'),
    )[0]?.dataset.component
  assert.equal(activeComponent(), 'M_z')

  // 切到构件表：选择器不渲染；切回结果表仍停在 M_z（同一面板实例的状态）。
  collectElements(container, (element) => element.dataset.tab === 'members')[0].dispatch('click')
  assert.equal(
    collectElements(container, (element) => element.dataset.component !== undefined).length,
    0,
    '非结果标签不显示分量选择器',
  )
  collectElements(container, (element) => element.dataset.tab === 'results')[0].dispatch('click')
  assert.equal(activeComponent(), 'M_z')
  const heads = collectElements(container, (element) => element.tagName === 'TH')
  assert.equal(heads[3].textContent, t('workbench.tables.col.value'))
  unmount()
})

test('联动落点 showResultComponent：切分量并自动切到结果表标签；非法值拒绝', () => {
  const { container, unmount } = mountResultTable()
  // 先回到构件表，模拟用户正在看构件。
  collectElements(container, (element) => element.dataset.tab === 'members')[0].dispatch('click')
  assert.equal(activeTableTab(container), 'members')

  assert.equal(showResultComponent('V_z'), true)
  assert.equal(activeTableTab(container), 'results', '联动必须让结果表真的可见')
  const active = collectElements(
    container,
    (element) => element.dataset.component !== undefined && element.className.includes('is-active'),
  )[0]
  assert.equal(active?.dataset.component, 'V_z')

  assert.equal(showResultComponent('not-a-component'), false)
  assert.equal(showResultComponent('M_z'), true)
  unmount()
})

test('分量结果表（1000 构件）：DOM 行数 < 60，仍走虚拟列表', () => {
  const count = 1000
  const members = new Array(count)
  const memberToElements = new Map()
  const elementIds = []
  const values = []
  const offsets = [0]
  for (let index = 0; index < count; index += 1) {
    const id = index + 1
    members[index] = {
      id,
      kind: index % 2 === 0 ? 'frame' : 'frame',
      name: `M${id}`,
      sectionId: 10,
      materialId: 20,
      points: [],
    }
    const elementId = 10000 + id
    memberToElements.set(id, [elementId])
    elementIds.push(elementId)
    values.push(-100 * id, 0, 0, 0, 0, 0, 100 * id, 0, 0, 0, 0, 0)
    offsets.push(values.length)
  }
  const base = sampleRun()
  const run = {
    ...base,
    result: {
      ...base.result,
      cases: {
        [t('workbench.dead')]: {
          localEndForces: {
            values,
            offsets,
            elementIds,
            bases: new Array(count).fill('local'),
            types: new Array(count).fill('frame3d'),
          },
        },
      },
    },
  }
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: sampleLargeDocument(count),
    run,
    memberToElements,
  })
  store.connect(source)
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  collectElements(container, (element) => element.dataset.tab === 'results')[0].dispatch('click')
  collectElements(container, (element) => element.dataset.component === 'N')[0].dispatch('click')

  const rows = collectElements(container, (element) => element.tagName === 'TR')
  assert.ok(rows.length > 0, '应渲染出可见行')
  assert.ok(rows.length < 60, `1000 构件只渲染可见窗口，实测 ${rows.length} 行`)
  unmount()
})

test('buildTables：分量只在结果标签下生效；其它标签不会构建结果表', () => {
  const view = componentView('N')
  // 结果标签 + 分量 → 按分量表的列。
  assert.deepEqual(
    buildTables(view, 'results', undefined, 'N').columns.map((column) => column.key),
    ['member', 'case', 'end', 'value', 'unit'],
  )
  // 结果标签 + overview / 未指定 → 原来的六列总览。
  assert.equal(buildTables(view, 'results', undefined, RESULT_COMPONENT_OVERVIEW).columns.length, 6)
  assert.equal(buildTables(view, 'results').columns.length, 6)
  // 其它标签即使把分量传进来也不生效（不构建结果表：按分量是 O(构件×单元) 扫描）。
  assert.deepEqual(
    buildTables(view, 'members', undefined, 'N').columns.map((column) => column.key),
    ['id', 'kind', 'element', 'section', 'material', 'beta', 'length', 'status'],
  )
  assert.equal(buildTables(view, 'messages', undefined, 'N').columns.length, 3)
})


/* ─────────────────── 实体应力结果视图（P5.1） ─────────────────── */

/** 带实体应力的求解结果：恒载工况两个单元、一个组合结果（组合不叠加应力）。 */
function solidStressRun() {
  const base = sampleRunWithEndForces()
  const point = (sigma, vonMises = sigma[0]) => ({ xi: 0, eta: 0, zeta: 0, sigma, vonMises })
  const stress = (element, kind, sigma, maxVonMises) => ({
    element,
    kind,
    maxVonMises,
    points: [point(sigma, maxVonMises)],
    centroid: point(sigma, maxVonMises),
  })
  return {
    ...base,
    result: {
      ...base.result,
      cases: {
        恒载: {
          ...base.result.cases['恒载'],
          solidStresses: [
            stress(101, 'hex8', [1.2e6, 2e5, 0, 0, 0, 0], 1.5e6),
            stress(102, 'tet4', [3e6, 0, 0, 1e5, 0, 0], 3.1e6),
          ],
        },
        风载: { ...base.result.cases['风载'] },
      },
      combinations: {
        'P110 组合': { displacements: [], reactions: [] },
      },
    },
  }
}

test('实体应力：只在有 solidStresses 的结果里出现（无实体 / 只算组合时不造死入口）', () => {
  const withStress = { document: sampleDocument(), run: solidStressRun(), stale: false }
  assert.equal(hasSolidStressResults(withStress), true)
  assert.deepEqual(
    resultComponentOptions(withStress).map((option) => option.id),
    [...RESULT_COMPONENT_OPTIONS.map((option) => option.id), SOLID_STRESS_COMPONENT],
    '有应力时在基础分量之后追加「实体应力」，顺序稳定',
  )

  const withoutStress = { document: sampleDocument(), run: sampleRun(), stale: false }
  assert.equal(hasSolidStressResults(withoutStress), false)
  assert.deepEqual(
    resultComponentOptions(withoutStress).map((option) => option.id),
    RESULT_COMPONENT_OPTIONS.map((option) => option.id),
    '没有 solidStresses 时不显示该视图',
  )
  // 畸形结果不抛异常。
  assert.equal(hasSolidStressResults({ run: { result: { cases: null } } }), false)
  assert.equal(hasSolidStressResults(undefined), false)
})

test('实体应力表：每单元 max von Mises + 6 个分量（Pa），组合不叠加并说明原因', () => {
  const view = { document: sampleDocument(), run: solidStressRun(), stale: false }
  const table = buildTables(view, 'results', undefined, SOLID_STRESS_COMPONENT)
  assert.deepEqual(
    table.columns.map((column) => column.key),
    [
      'case',
      'element',
      'kind',
      'max',
      'eps-p',
      'plastic',
      'sigma-xx',
      'sigma-yy',
      'sigma-zz',
      'tau-xy',
      'tau-yz',
      'tau-zx',
    ],
  )
  // 单位在表头写一次（Pa），单元格只放数；εp 无量纲、塑性是文字列。
  assert.ok(
    table.columns
      .filter((column) => ['max', 'sigma-xx', 'sigma-yy', 'sigma-zz', 'tau-xy', 'tau-yz', 'tau-zx'].includes(column.key))
      .every((column) => /\/ Pa$/.test(column.label)),
  )
  assert.doesNotMatch(table.columns.find((column) => column.key === 'eps-p').label, /\/ Pa$/)
  assert.equal(table.rowCount, 2)
  assert.equal(table.rows.length, 2)
  assert.deepEqual(rowOf(table, '恒载:101'), [
    '恒载',
    '#101',
    'hex8',
    '1.5e6',
    '—',
    '—',
    '1.2e6',
    '200000',
    '0',
    '0',
    '0',
    '0',
  ])
  assert.deepEqual(rowOf(table, '恒载:102'), [
    '恒载',
    '#102',
    'tet4',
    '3.1e6',
    '—',
    '—',
    '3e6',
    '0',
    '0',
    '100000',
    '0',
    '0',
  ])
  // 组合结果不在应力表里（它在 combinations，而不是 cases）。
  assert.equal(table.rows.some((row) => row.id.includes('P110 组合')), false)
  assert.match(table.note, /组合结果不叠加应力/)
})

test('实体应力表：没有 solidStresses 时给空态与原因，不显示成"应力为零"', () => {
  const table = buildSolidStressTable(
    { document: sampleDocument(), run: sampleRun(), stale: false },
    undefined,
  )
  assert.equal(table.rows.length, 0)
  assert.match(table.empty.title, /没有实体应力结果/)
  assert.match(table.empty.hint, /线性静力/)
  // 过期 / 未求解：沿用结果表同一套空态，不给旧数字或 0。
  const stale = buildSolidStressTable({ run: solidStressRun(), stale: true }, undefined)
  assert.match(stale.empty.title, /结果已过期/)
  const unsolved = buildSolidStressTable({ document: sampleDocument(), stale: false }, undefined)
  assert.match(unsolved.empty.title, /尚未求解/)
})

test('结果总览：体块模型没有实体应力时说明"组合结果不叠加应力"', () => {
  const solidDoc = sampleDocument({
    members: [
      {
        id: 1,
        kind: 'solid',
        materialId: 20,
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
      },
    ],
  })
  assert.equal(documentHasSolidMembers({ document: solidDoc }), true)
  assert.equal(documentHasSolidMembers({ document: sampleDocument() }), false)
  const overview = buildResultTable({ document: solidDoc, run: sampleRun(), stale: false })
  assert.match(overview.note, /组合结果不叠加应力/)
  const frameOnly = buildResultTable({ document: sampleDocument(), run: sampleRun(), stale: false })
  assert.doesNotMatch(frameOnly.note, /组合结果不叠加应力/)
})

test('实体应力读数：3 位有效数字、非有限值原样标出、残差归零', () => {
  assert.equal(solidStressText(1.2e6), '1.2e6')
  assert.equal(solidStressText(-200000), '-200000')
  // 精确 0 走紧凑写法；非零残差才改写成 0.000（与 units.js 的换算口径一致）。
  assert.equal(solidStressText(0), '0')
  assert.equal(solidStressText(2.9e-11), '0.000')
  assert.equal(solidStressText(Number.NaN), 'NaN')
  assert.equal(solidStressText(Number.POSITIVE_INFINITY), 'Infinity')
  assert.equal(solidStressText(undefined), '—')
})

test('底栏：有 solidStresses 时分量选择器多出「实体应力」，点开是每单元应力表', () => {
  const store = createWorkbenchStore()
  const view = { document: sampleDocument(), run: solidStressRun(), stale: false }
  store.connect(createFakeSource({ document: view.document, run: view.run }))
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  collectElements(container, (element) => element.dataset.tab === 'results')[0].dispatch('click')

  const components = collectElements(
    container,
    (element) => element.dataset.component !== undefined,
  )
  assert.deepEqual(
    components.map((element) => element.dataset.component),
    [...RESULT_COMPONENT_OPTIONS.map((option) => option.id), SOLID_STRESS_COMPONENT],
  )
  const stressButton = components.find(
    (element) => element.dataset.component === SOLID_STRESS_COMPONENT,
  )
  assert.match(stressButton.textContent, /实体应力/)

  stressButton.dispatch('click')
  const heads = collectElements(container, (element) => element.tagName === 'TH')
  assert.equal(heads.length, 12, '工况/单元/类型 + max + εp + 塑性 + 6 分量')
  assert.match(container.textContent, /1\.5e6/, '应力表直接显示 Pa 数值')
  unmount()
})

test('荷载表：构件反查用一次性 Map（重复 id 取第一条、缺构件写明不在文档中）', () => {
  // 决策点：原实现每行 `asArray(document.members).find(...)`，改为建一次 Map 后
  // 语义必须与 find 完全一致——同 id 重复取第一条，坏 id / 找不到仍报"不在文档中"。
  const table = buildLoadTable({
    document: sampleDocument({
      members: [
        { id: 1, kind: 'frame', name: 'C1' },
        { id: 1, kind: 'frame', name: '重复 id' },
        { id: 2, kind: 'frame', name: 'B2' },
      ],
      patterns: [
        {
          id: 60,
          name: '样式',
          kind: 'dead',
          loads: [
            { kind: 'nodal', member: 1, components: { fz: -1 } },
            { kind: 'nodal', member: 99, components: { fz: -1 } },
            { kind: 'nodal', components: { fz: -1 } },
          ],
        },
      ],
    }),
  })
  assert.equal(table.rowCount, 3)
  assert.match(table.rowAt(0).cells[1].text, /构件 #1 框架/, '重复 id 取 find 的第一条')
  assert.equal(table.rowAt(1).cells[1].text, '构件 #99（不在文档中）')
  assert.equal(table.rowAt(2).cells[1].text, t('workbench.tables.member-missing', { id: '?' }))
})

/* ───────────────── P6.2：面的单元类型列（shell3 / shell4）───────────────── */

test('构件表：面的单元类型按角点数 + 行为显示（三角面 shell3 / plate3 / membrane3、四角面 shell4 / plate4 / membrane4）', () => {
  const base = sampleDocument()
  const corners4 = [
    [0, 0, 4],
    [6, 0, 4],
    [6, 6, 4],
    [0, 6, 4],
  ]
  const corners3 = [
    [0, 0, 4],
    [6, 0, 4],
    [0, 6, 4],
  ]
  const document = {
    ...base,
    members: [
      {
        id: 1,
        kind: 'surface',
        materialId: 20,
        corners: corners3,
        points: [corners3[0], corners3[2]],
      },
      {
        id: 2,
        kind: 'surface',
        materialId: 20,
        corners: corners4,
        points: [corners4[0], corners4[2]],
      },
      {
        id: 3,
        kind: 'surface',
        materialId: 20,
        surface: { behavior: 'plate' },
        corners: corners4,
        points: [corners4[0], corners4[2]],
      },
      {
        id: 4,
        kind: 'surface',
        materialId: 20,
        surface: { behavior: 'membrane' },
        corners: corners4,
        points: [corners4[0], corners4[2]],
      },
      {
        id: 5,
        kind: 'surface',
        materialId: 20,
        surface: { behavior: 'none' },
        corners: corners4,
        points: [corners4[0], corners4[2]],
      },
      // P4.2b：三角面的板 / 膜也有 3 结点单元（线性口径）。
      {
        id: 6,
        kind: 'surface',
        materialId: 20,
        surface: { behavior: 'plate' },
        corners: corners3,
        points: [corners3[0], corners3[2]],
      },
      {
        id: 7,
        kind: 'surface',
        materialId: 20,
        surface: { behavior: 'membrane' },
        corners: corners3,
        points: [corners3[0], corners3[2]],
      },
    ],
  }
  const table = buildMemberTable({ document })
  assert.equal(rowOf(table, 1)[2], 'shell3 · 3', '三角面 → shell3（CST + DKT）')
  assert.equal(rowOf(table, 2)[2], 'shell4 · 4')
  assert.equal(rowOf(table, 3)[2], 'plate4 · 4')
  assert.equal(rowOf(table, 4)[2], 'membrane4 · 4')
  assert.equal(rowOf(table, 5)[2], '—', '只导荷的面不派生单元')
  assert.equal(rowOf(table, 6)[2], 'plate3 · 3', '三角板 → plate3（DKT）')
  assert.equal(rowOf(table, 7)[2], 'membrane3 · 3', '三角膜 → membrane3（CST）')
})

test('实体应力表：材料非线性 hex8_j2 显示 max εp 与塑性/弹性（线性实体仍是 —）', () => {
  const run = solidStressRun()
  run.result.cases['恒载'].solidStresses = [
    {
      element: 201,
      kind: 'hex8_j2',
      maxVonMises: 2.35e8,
      maxEquivalentPlasticStrain: 0.002,
      plastic: true,
      points: [],
      centroid: {
        xi: 0,
        eta: 0,
        zeta: 0,
        sigma: [-2.35e8, 0, 0, 0, 0, 0],
        vonMises: 2.35e8,
        equivalentPlasticStrain: 0.001,
        plastic: true,
      },
    },
    {
      element: 202,
      kind: 'hex8_j2',
      maxVonMises: 1e8,
      maxEquivalentPlasticStrain: 0,
      plastic: false,
      points: [],
      centroid: {
        xi: 0,
        eta: 0,
        zeta: 0,
        sigma: [-1e8, 0, 0, 0, 0, 0],
        vonMises: 1e8,
        equivalentPlasticStrain: 0,
        plastic: false,
      },
    },
  ]
  const table = buildSolidStressTable(
    { document: sampleDocument(), run, stale: false },
    undefined,
  )
  const cellsOf = (id) => table.rows.find((row) => row.id === id).cells.map((cell) => cell.text)
  assert.deepEqual(cellsOf('恒载:201').slice(0, 6), [
    '恒载',
    '#201',
    'hex8_j2',
    '2.35e8',
    '0.002',
    '塑性',
  ])
  assert.deepEqual(cellsOf('恒载:202').slice(3, 6), ['1e8', '0', '弹性'])
})
