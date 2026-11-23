import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  TREE_LIST_LIMIT,
  buildModelTree,
  createModelTreePanel,
  flattenModelTree,
  isCollapsedByDefault,
  renderModelTree,
} from '../model-tree.js'
import { createWorkbenchStore } from '../store.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
import { sampleDocument, sampleDocumentWithStages, sampleLargeDocument, sampleStages } from './fixtures.js'

/** 取某个分组。 */
function groupOf(model, key) {
  return model.groups.find((group) => group.key === key)
}

/** 取分组里的条目（标签）。 */
function labelsOf(model, key) {
  return (groupOf(model, key)?.items ?? []).map((item) => item.label)
}

/** 挂载模型树，返回容器与卸载函数。 */
function mountTree(store) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createModelTreePanel(store).mount(container, {
    workspaceId: null,
    flash() {},
  })
  return { container, unmount }
}

/** 按 dataset 找元素。 */
function findElement(node, datasetKey, datasetValue) {
  return collectElements(node, (element) => element.dataset[datasetKey] === datasetValue)[0]
}

function click(element) {
  assert.ok(element, '要点击的元素应存在')
  element.dispatch('click')
}

test('模型树：默认折叠规则——结点折叠、构件展开、施工阶段有阶段时展开', () => {
  const plain = buildModelTree({ document: sampleDocument() })
  const plainGroups = new Map(plain.groups.map((group) => [group.key, group]))
  assert.equal(isCollapsedByDefault(plainGroups.get('nodes')), true, '17 个结点展开会挤掉下半栏')
  assert.equal(isCollapsedByDefault(plainGroups.get('members')), false, '构件默认展开')
  for (const key of ['slabs', 'supports', 'constraints', 'prestress', 'loads']) {
    assert.equal(isCollapsedByDefault(plainGroups.get(key)), true, `${key} 默认折叠`)
  }
  assert.equal(isCollapsedByDefault(plainGroups.get('stages')), true, '没有阶段时折叠')

  const staged = buildModelTree({ document: sampleDocumentWithStages() })
  assert.equal(isCollapsedByDefault(groupOf(staged, 'stages')), false, '有阶段时默认展开')
  assert.equal(groupOf(staged, 'stages').countLabel, '3 个阶段')
})

test('模型树：八个分组按设计稿顺序出现，都带计数', () => {
  const model = buildModelTree({ document: sampleDocument() })
  assert.deepEqual(
    model.groups.map((group) => group.key),
    ['nodes', 'members', 'slabs', 'supports', 'constraints', 'prestress', 'loads', 'stages'],
  )
  assert.deepEqual(
    model.groups.map((group) => group.label),
    ['结点', '构件', '板 / 墙', '支座', '约束', '预应力 / 索', '荷载', '施工阶段'],
  )
  for (const group of model.groups) {
    assert.equal(typeof group.count, 'number', `${group.key} 需要计数徽标`)
  }
})

test('模型树：结点由构件控制点按容差合并派生（6 个唯一结点）', () => {
  const model = buildModelTree({ document: sampleDocument() })
  const nodes = groupOf(model, 'nodes')
  assert.equal(nodes.count, 6)
  // 结点 id 只是本次视图顺序号，不是文档身份。
  assert.deepEqual(
    nodes.items.map((item) => item.detail),
    ['(0, 0, 0)', '(0, 0, 4)', '(6, 0, 0)', '(6, 0, 4)', '(0, 0, 9)', '(6, 0, 9)'],
  )
})

test('模型树：构件与板墙分开；构件带截面徽标', () => {
  const model = buildModelTree({ document: sampleDocument() })
  const members = groupOf(model, 'members')
  assert.equal(members.count, 4, '梁/柱都在"构件"组')
  assert.equal(groupOf(model, 'slabs').count, 0)
  assert.deepEqual(labelsOf(model, 'members'), [
    '柱 #1 · C1',
    '柱 #2 · C2',
    '梁 #3 · B1',
    '梁 #4 · B2 悬空',
  ])
  assert.equal(members.items[0].badge, '300×600')
})

test('模型树：板 / 墙进独立分组', () => {
  const document = sampleDocument({
    members: [
      {
        id: 9,
        kind: 'slab',
        name: '楼板',
        points: [
          [0, 0, 0],
          [4, 0, 4],
        ],
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [4, 0, 4],
          [0, 0, 4],
        ],
      },
    ],
  })
  const model = buildModelTree({ document })
  assert.equal(groupOf(model, 'members').count, 0)
  assert.equal(groupOf(model, 'slabs').count, 1)
  assert.match(labelsOf(model, 'slabs')[0], /板 #9/)
})

test('模型树：荷载组按"样式 → 工况 → 组合"三层计数', () => {
  const model = buildModelTree({ document: sampleDocument() })
  const loads = groupOf(model, 'loads')
  assert.equal(loads.count, 2 + 3 + 2)
  assert.deepEqual(
    loads.children.map((child) => [child.key, child.label, child.count]),
    [
      ['patterns', '样式', 2],
      ['loadCases', '工况', 3],
      ['loadCombinations', '组合', 2],
    ],
  )
})

test('模型树：施工阶段列出"阶段 N · 名称"，并给出一次成型入口', () => {
  const model = buildModelTree({ document: sampleDocumentWithStages() })
  const stages = groupOf(model, 'stages')
  assert.equal(stages.count, 3)
  assert.deepEqual(
    stages.items.map((item) => item.label),
    ['一次成型（全部构件）', '阶段 1 · 柱施工', '阶段 2 · 梁施工', '阶段 3 · 悬空梁安装'],
  )
})

test('模型树：当前阶段的活动集是前 k 阶段并集，不是本阶段增量', () => {
  const document = sampleDocumentWithStages()
  const stage2 = buildModelTree({ document, currentStageId: 71 })
  assert.deepEqual(
    groupOf(stage2, 'members').items.map((item) => item.id),
    [1, 2, 3],
    '阶段 2 应包含阶段 1 已激活的两根柱',
  )
  assert.equal(stage2.stage.activeCount, 3)
  assert.equal(stage2.stage.totalCount, 4)
  assert.equal(groupOf(stage2, 'members').countLabel, '3 / 4 激活')

  const stage3 = buildModelTree({ document, currentStageId: 72 })
  assert.deepEqual(
    groupOf(stage3, 'members').items.map((item) => item.id),
    [1, 2, 3, 4],
  )
  assert.equal(stage3.stage.activeCount, 4)
})

test('模型树：阶段切换后结点也只显示活动构件上的结点', () => {
  const document = sampleDocumentWithStages()
  const stage1 = buildModelTree({ document, currentStageId: 70 })
  assert.equal(groupOf(stage1, 'nodes').count, 4, '两根柱的 4 个端点')
  const stage3 = buildModelTree({ document, currentStageId: 72 })
  assert.equal(groupOf(stage3, 'nodes').count, 6)
})

test('模型树：当前阶段 id 不在文档中时如实说明并显示全部构件', () => {
  const model = buildModelTree({ document: sampleDocument(), currentStageId: 999 })
  assert.match(model.stageProblem, /阶段 #999 不在当前文档中/)
  assert.equal(model.stage, null)
  assert.equal(groupOf(model, 'members').count, 4)
})

test('模型树：选中的构件/结点带 selected 标记', () => {
  const model = buildModelTree({
    document: sampleDocument(),
    selection: { kind: 'member', id: 3 },
  })
  const selected = groupOf(model, 'members').items.filter((item) => item.selected)
  assert.deepEqual(
    selected.map((item) => item.id),
    [3],
  )

  const nodeModel = buildModelTree({
    document: sampleDocument(),
    selection: { kind: 'node', id: 2 },
  })
  assert.equal(groupOf(nodeModel, 'nodes').items.filter((item) => item.selected).length, 1)
})

test('模型树：空文档 / 未打开文档不崩，提示可操作', () => {
  const empty = buildModelTree({
    document: { members: [], groups: [], sections: [], materials: [], supports: [] },
  })
  assert.equal(empty.empty, false)
  assert.match(empty.message, /文档里没有构件、结点或支座/)
  assert.match(vnodeText(renderModelTree({ document: emptyDoc() })), /模型/)

  const waiting = vnodeText(renderModelTree({ document: null, documentError: null }))
  assert.match(waiting, /尚未打开项目文档/)
})

test('模型树：畸形实体不抛异常（缺 points、NaN id、unknown kind）', () => {
  const document = {
    members: [
      null,
      { id: Number.NaN, kind: 'beam', points: null },
      { id: 2, kind: '外星构件', points: [[0, 0, Number.NaN]] },
      { id: 3, kind: 'column', points: [] },
    ],
    supports: [null, { id: Number.NaN, target: null }],
    links: [null],
    patterns: [null],
    loadCases: [null],
    loadCombinations: [null],
    groups: [null],
    analysisConfig: null,
  }
  assert.doesNotThrow(() => buildModelTree({ document }))

  // 行 DOM 由虚拟列表创建（不在 vnode 里），所以这里挂载后看真实文本。
  const store = createWorkbenchStore()
  store.setDocument(document)
  const { container, unmount } = mountTree(store)
  const text = container.textContent
  assert.match(text, /外星构件/)
  assert.doesNotMatch(text, /NaN|undefined/)
  unmount()
})

test('面板：点击构件行 → store.select(member)；点结点 → store.select(node)', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  click(findElement(container, 'itemKind', 'member'))
  assert.deepEqual(store.state.selection, { kind: 'member', id: 1 })

  // 结点组默认折叠（展开 17 个结点会挤掉下半栏），点结点前先展开。
  click(findElement(container, 'groupHeader', 'nodes'))
  click(findElement(container, 'itemKind', 'node'))
  assert.deepEqual(store.state.selection, { kind: 'node', id: 1 })
  unmount()
})

test('面板：分组可折叠（▸/▾），折叠后内容收起、计数仍在', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  // 构件组默认展开
  assert.match(container.textContent, /柱 #1/)
  const header = findElement(container, 'groupHeader', 'members')
  click(header)
  assert.doesNotMatch(container.textContent, /柱 #1/, '折叠后不再列出构件')
  assert.match(container.textContent, /构件/, '分组标题与计数始终可见')

  click(findElement(container, 'groupHeader', 'members'))
  assert.match(container.textContent, /柱 #1/, '再点一次展开')
  unmount()
})

test('面板：结点默认折叠、构件默认展开；折叠的组仍有计数，0 计数不占位', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  assert.doesNotMatch(container.textContent, /\(0, 0, 0\)/, '结点组默认折叠')
  assert.match(container.textContent, /结点6/, '折叠时标题仍给计数')
  assert.match(container.textContent, /柱 #1/, '构件组默认展开')
  assert.doesNotMatch(container.textContent, /板 \/ 墙 0/, '0 计数不该占徽标位')

  click(findElement(container, 'groupHeader', 'nodes'))
  assert.match(container.textContent, /\(0, 0, 0\)/, '点开结点组后列出结点')
  assert.match(container.textContent, /\(6, 0, 9\)/)
  unmount()
})

test('面板：手动展开状态跨重绘保留，换工作区时重置为默认', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocumentWithStages())
  const { container, unmount } = mountTree(store)

  assert.doesNotMatch(container.textContent, /\(0, 0, 0\)/)
  click(findElement(container, 'groupHeader', 'nodes'))
  assert.match(container.textContent, /\(0, 0, 0\)/)

  // 同一文档的界面状态变化（选中）会重绘，但不该丢掉用户展开的组。
  store.select({ kind: 'member', id: 1 })
  assert.match(container.textContent, /\(0, 0, 0\)/, '同一工作区重绘后仍保持展开')

  // 换工作区（文档 guid 变了）→ 回到默认折叠。
  store.setDocument(sampleDocumentWithStages({ guid: 'another-workspace' }))
  assert.doesNotMatch(container.textContent, /\(0, 0, 0\)/, '换工作区后回到默认折叠')
  unmount()
})

test('面板：施工阶段有阶段时默认展开，标题写"3 个阶段"；点阶段切换，再点"显示全部"清除', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocumentWithStages())
  const { container, unmount } = mountTree(store)

  assert.match(container.textContent, /施工阶段3 个阶段/)
  assert.match(container.textContent, /阶段 1 · 柱施工/, '施工阶段默认展开')

  click(findElement(container, 'itemKind', 'stage'))
  assert.equal(store.state.currentStageId, 70)
  assert.match(container.textContent, /当前阶段：阶段 1 · 柱施工/)
  assert.match(container.textContent, /2 \/ 4 构件/)
  assert.doesNotMatch(container.textContent, /B1/, '阶段 1 只有两根柱')

  click(findElement(container, 'action', 'show-all-stages'))
  assert.equal(store.state.currentStageId, null)
  assert.match(container.textContent, /B1/)
  unmount()
})

test('面板：文档变更后阶段 id 失效会自动回到一次成型（不空筛选）', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocumentWithStages())
  store.setCurrentStage(71)
  store.setDocument(sampleDocument())
  assert.equal(store.state.currentStageId, null, '新文档没有阶段 71，不能继续过滤')
})

function emptyDoc() {
  return {
    members: [],
    groups: [],
    sections: [],
    materials: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
  }
}

/* ─────────── B4：拍平 + 虚拟化 + 懒加载 500 ─────────── */

test('模型树拍平：组头行永远在扁平数组里（折叠时只剩组头）', () => {
  const model = buildModelTree({ document: sampleDocument() })
  const rows = flattenModelTree(model, { isCollapsed: () => true })
  assert.equal(rows.length, model.groups.length)
  assert.ok(rows.every((row) => row.kind === 'group-header'))
  assert.deepEqual(
    rows.map((row) => row.groupKey),
    ['nodes', 'members', 'slabs', 'supports', 'constraints', 'prestress', 'loads', 'stages'],
  )
})

test('模型树拍平：构件组默认只拍 500 条 + 一行"显示更多"', () => {
  const model = buildModelTree({ document: sampleLargeDocument(100000) })
  const members = groupOf(model, 'members')
  assert.equal(members.count, 100000)
  assert.equal(members.items.length, 100000, 'length 仍是真实数量')
  assert.deepEqual(Object.keys(members.items), [], '条目在真正读取前不物化')

  const rows = flattenModelTree(model, {})
  const itemRows = rows.filter((row) => row.kind === 'item' && row.groupKey === 'members')
  assert.equal(itemRows.length, TREE_LIST_LIMIT)
  const more = rows.find((row) => row.kind === 'more')
  assert.ok(more, '超过 500 条时必须有"显示更多"行')
  assert.equal(more.groupKey, 'members')
  assert.equal(more.shown, 500)
  assert.equal(more.remaining, 99500)
  // 组头仍是真实计数，不被 500 截断。
  const memberHeader = rows.find((row) => row.kind === 'group-header' && row.groupKey === 'members')
  assert.equal(memberHeader.badge, '100000')

  // 上限提高后拍出更多；它是纯函数，不依赖面板状态。
  const expanded = flattenModelTree(model, { limitFor: () => 1000 })
  assert.equal(
    expanded.filter((row) => row.kind === 'item' && row.groupKey === 'members').length,
    1000,
  )
})

test('模型树（10 万构件）：DOM 行数只受视口约束，不随构件数增长', () => {
  const document = createStubDocument({ clientHeight: 480 })
  const store = createWorkbenchStore()
  store.setDocument(sampleLargeDocument(100000))
  const container = document.createElement('div')
  const unmount = createModelTreePanel(store).mount(container, { workspaceId: null, flash() {} })

  const rows = () => collectElements(container, (element) => element.dataset.index !== undefined)
  // 480 / 24 = 20 行可见；顶部没有上方缓冲 → 20 + 6 = 26 行。
  assert.equal(rows().length, 20 + 6)
  assert.ok(rows().length < 100, `10 万构件时树行数应为 ~O(视口)，实际 ${rows().length}`)
  assert.match(container.textContent, /构件/)
  assert.match(container.textContent, /100000/)

  // 滚到第 300 行：窗口平移，行数仍是 20 + 上下各 6。
  const scrollHost = collectElements(
    container,
    (element) => element.dataset.treeScroll === '1',
  )[0]
  assert.ok(scrollHost, '树滚动容器应存在')
  scrollHost.scrollTop = 300 * 24
  scrollHost.dispatch('scroll')
  assert.equal(rows().length, 20 + 6 * 2)
  assert.equal(rows()[0].dataset.index, String(300 - 6))

  // 滚到构件组末尾：500 条之后是「显示更多」，再往后是其余组头——
  // 组头行确实在扁平数组里，而不是被懒加载截掉。
  scrollHost.scrollTop = 500 * 24
  scrollHost.dispatch('scroll')
  const text = container.textContent
  assert.match(text, /显示更多（还有 99 500 个）…/)
  for (const label of ['板 / 墙', '支座', '约束', '预应力 / 索', '荷载', '施工阶段']) {
    assert.match(text, new RegExp(label), `滚到构件组末尾后应看到组头「${label}」`)
  }

  unmount()
})

test('面板：点「显示更多」每次追加 500（501 条构件点一次就全显示）', () => {
  const document = createStubDocument({ clientHeight: 20000 })
  const store = createWorkbenchStore()
  store.setDocument(sampleLargeDocument(501))
  const container = document.createElement('div')
  const unmount = createModelTreePanel(store).mount(container, { workspaceId: null, flash() {} })

  const more = () =>
    collectElements(container, (element) => element.dataset.action === 'show-more')[0]
  assert.ok(more(), '501 条构件应出现"显示更多"')
  assert.match(more().textContent, /还有 1 个/)
  more().dispatch('click')

  assert.equal(more(), undefined, '501 < 1000，点一次后不再有"显示更多"')
  assert.match(container.textContent, /M501/)
  unmount()
})

test('面板：折叠/展开分组不丢选择', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  store.select({ kind: 'member', id: 3 })
  click(findElement(container, 'groupHeader', 'members'))
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 }, '折叠不改选择')

  click(findElement(container, 'groupHeader', 'members'))
  const selected = collectElements(
    container,
    (element) => element.dataset.itemKind === 'member' && element.dataset.itemId === '3',
  )[0]
  assert.ok(selected, '展开后构件 #3 应重新出现')
  assert.match(selected.className, /is-selected/)
  unmount()
})
