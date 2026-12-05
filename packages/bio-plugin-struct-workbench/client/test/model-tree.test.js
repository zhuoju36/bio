import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  MODEL_TREE_STYLES,
  TREE_LIST_LIMIT,
  applyRowBox,
  buildModelTree,
  createModelTreePanel,
  flattenModelTree,
  isCollapsedByDefault,
  renderModelTree,
} from '../model-tree.js'
import { createWorkbenchStore } from '../store.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
import { sampleDocument, sampleDocumentWithStages, sampleLargeDocument } from './fixtures.js'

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

/** 等一轮微任务（P155 起删除确认是异步消息对话框）。 */
function flushTree() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 按 dataset 找元素。 */
function findElement(node, datasetKey, datasetValue) {
  return collectElements(node, (element) => element.dataset[datasetKey] === datasetValue)[0]
}

function click(element) {
  assert.ok(element, '要点击的元素应存在')
  element.dispatch('click')
}

test('模型树：默认全部折叠（含施工阶段；动态组不再按内容展开）', () => {
  const plain = buildModelTree({ document: sampleDocument() })
  for (const group of plain.groups) {
    assert.equal(isCollapsedByDefault(group), true, `${group.key} 默认折叠`)
  }
  // 动态组（施工阶段）与将来新增的组都走同一条规则：不再按有没有内容判断。
  const staged = buildModelTree({ document: sampleDocumentWithStages() })
  assert.equal(isCollapsedByDefault(groupOf(staged, 'stages')), true, '有阶段也默认折叠')
  assert.equal(groupOf(staged, 'stages').countLabel, '3 个阶段', '折叠不影响组头计数')
  assert.equal(
    isCollapsedByDefault({ key: 'future-group', count: 5 }),
    true,
    '将来新增的组同样默认折叠',
  )
})

test('模型树：十九个分组按"材料→框架截面→面截面→编组→时程函数→质量源→实例"顺序出现，都带计数', () => {
  const model = buildModelTree({ document: sampleDocument() })
  assert.deepEqual(
    model.groups.map((group) => group.key),
    [
      'materials',
      'frame-sections',
      'surface-sections',
      'solid-sections',
      'cable-sections',
      'groups',
      'time-functions',
      'mass-sources',
      'nodes',
      'members',
      'slabs',
      'solids',
      'cables',
      'supports',
      'constraints',
      'rigid-links',
      'prestress',
      'loads',
      'stages',
    ],
  )
  assert.deepEqual(
    model.groups.slice(0, 4).map((group) => group.key),
    ['materials', 'frame-sections', 'surface-sections', 'solid-sections'],
    '材料/截面放最前，且材料在截面之前（截面要选材料）',
  )
  assert.deepEqual(
    model.groups.map((group) => group.label),
    [t('workbench.tree.materials'), t('workbench.tree.frame-sections'),
      t('workbench.tree.surface-sections'), t('workbench.tree.solid-sections'), t('workbench.tree.cable-sections'), t('workbench.tree.groups'), t('workbench.tree.time-functions'), t('workbench.tree.mass-sources'), t('workbench.tree.nodes'), t('workbench.tree.members'), t('workbench.tree.slabs'), t('workbench.tree.solids'), t('workbench.tree.cables'), t('workbench.tree.supports'), t('workbench.tree.constraints'), t('workbench.rigid-link.tree-group'), t('workbench.tree.prestress'), t('workbench.tree.loads'), t('workbench.tree.stages')],
  )
  for (const group of model.groups) {
    assert.equal(typeof group.count, 'number', `${group.key} 需要计数徽标`)
  }
})

test('模型树：时程函数组显示名称 / 类型 / 引用数，点击可打开编辑', () => {
  const document = sampleDocument()
  document.timeFunctions = [
    { id: 60, name: '正弦 1Hz', kind: 'trig', a: 1, b: 1, c: 0 },
    { id: 61, name: '记录', kind: 'table', points: [{ t: 0, a: 0 }, { t: 1, a: 2 }] },
  ]
  const model = buildModelTree({
    document,
    definitionsUsage: { materials: {}, frameSections: {}, functions: { 60: 2 } },
  })
  const group = groupOf(model, 'time-functions')
  assert.equal(group.count, 2)
  assert.equal(group.items[0].label, '正弦 1Hz · 简谐（a·sin(2πt/b + c)） · a=1, b=1 s, c=0')
  assert.equal(group.items[0].detail, '引用 2 处')
  assert.equal(group.items[1].detail, '未被引用')
  assert.equal(group.items[1].timeFunction.name, '记录', '行上带函数对象，点击行可打开编辑')

  const empty = buildModelTree({ document: { ...document, timeFunctions: [] } })
  assert.equal(groupOf(empty, 'time-functions').count, 0)
  assert.match(groupOf(empty, 'time-functions').empty, /时程函数/)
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

test('模型树：带端部释放的构件行显示「铰」标记（只进 detail 单行，不新增行）', () => {
  const document = sampleDocument()
  document.members = document.members.map((member) =>
    member.id === 3 ? { ...member, releases: { i: ['ry', 'rz'] } } : member,
  )
  const model = buildModelTree({ document })
  const members = groupOf(model, 'members')
  const released = members.items.find((item) => item.id === 3)
  assert.match(released.detail ?? '', /铰/)
  assert.doesNotMatch(members.items.find((item) => item.id === 1)?.detail ?? '', /铰/)
  // 空数组 / 未知分量不算释放，不应出现假标记。
  const cleared = sampleDocument()
  cleared.members = cleared.members.map((member) =>
    member.id === 3 ? { ...member, releases: { i: [], j: [] } } : member,
  )
  const clearedModel = buildModelTree({ document: cleared })
  assert.doesNotMatch(
    groupOf(clearedModel, 'members').items.find((item) => item.id === 3)?.detail ?? '',
    /铰/,
  )
})

test('模型树：框架与面分开；框架带截面徽标', () => {
  const model = buildModelTree({ document: sampleDocument() })
  const members = groupOf(model, 'members')
  assert.equal(members.count, 4, '一维构件都在"框架"组')
  assert.equal(groupOf(model, 'slabs').count, 0)
  assert.deepEqual(labelsOf(model, 'members'), [
    '框架 #1 · C1',
    '框架 #2 · C2',
    '框架 #3 · B1',
    '框架 #4 · B2 悬空',
  ])
  assert.equal(members.items[0].badge, '300×600 · C30')
})

test('模型树：面进独立分组', () => {
  const document = sampleDocument({
    members: [
      {
        id: 9,
        kind: 'surface',
        name: t('workbench.generate.surface'),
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
  assert.match(labelsOf(model, 'slabs')[0], /面 #9/)
})

test('模型树：面行为写进行标签（板/膜/只导荷），体块进独立分组', () => {
  const surfaceBase = {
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
  }
  const document = sampleDocument({
    members: [
      { id: 1, kind: 'surface', surface: { behavior: 'plate' }, ...surfaceBase },
      { id: 2, kind: 'surface', surface: { behavior: 'membrane' }, ...surfaceBase },
      { id: 3, kind: 'surface', surface: { behavior: 'none' }, ...surfaceBase },
      { id: 4, kind: 'surface', ...surfaceBase },
      {
        id: 5,
        kind: 'solid',
        // 体块可以没有 points：几何来源是 vertices（8 点 → hex8）。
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
      },
    ],
  })
  const model = buildModelTree({ document })
  assert.deepEqual(
    groupOf(model, 'slabs').items.map((item) => item.label),
    ['面（板） #1', '面（膜） #2', '面（只导荷） #3', '面 #4'],
  )
  // 只导荷的面不派生单元：行 detail 明确标出（不靠用户猜）。
  assert.match(groupOf(model, 'slabs').items[2].detail ?? '', /只导荷/)
  // 最小视觉区分：维度 / 面行为各有一个分类色（文字标签之外的第二条线索）。
  assert.equal(groupOf(model, 'slabs').items[0].tone, '#e0b06a', '板 = 琥珀')
  assert.equal(groupOf(model, 'slabs').items[1].tone, '#c792ea', '膜 = 紫')
  assert.equal(groupOf(model, 'slabs').items[2].tone, '#9aa7b4', '只导荷 = 灰')
  assert.equal(groupOf(model, 'slabs').items[3].tone, '#7bd88f', '壳（缺省）= 绿')
  assert.equal(groupOf(model, 'solids').count, 1)
  assert.match(groupOf(model, 'solids').items[0].label, /体块 #5/)
  // 体块行必须写出单元类型 + 顶点数（4 → tet4、8 → hex8），不能只说"体块"。
  assert.equal(groupOf(model, 'solids').items[0].detail, 'hex8 · 8 顶点')
})

test('模型树：体块行按顶点数显示 hex8 / tet4；点数非法时给出期望值', () => {
  const document = sampleDocument({
    members: [
      {
        id: 1,
        kind: 'solid',
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
      },
      {
        id: 2,
        kind: 'solid',
        // 5 点既不是 tet4 也不是 hex8：派生会拒，树如实显示期望值。
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
          [1, 1, 1],
        ],
      },
      { id: 3, kind: 'solid' },
    ],
  })
  const model = buildModelTree({ document })
  const solids = groupOf(model, 'solids').items
  assert.deepEqual(
    solids.map((item) => item.detail),
    ['tet4 · 4 顶点', '顶点数 5（应为 4 或 8）', '顶点数 0（应为 4 或 8）'],
  )
})

test('模型树：面行带维度 / 面行为标记与分类色（最小视觉区分）', () => {
  const store = createWorkbenchStore()
  store.setDocument(
    sampleDocument({
      members: [
        {
          id: 1,
          kind: 'surface',
          surface: { behavior: 'none' },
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
    }),
  )
  const { container, unmount } = mountTree(store)
  // 「面」组默认折叠：先展开再取行（行只在展开时拍平进虚拟列表）。
  click(findElement(container, 'groupHeader', 'slabs'))
  const row = findElement(container, 'itemId', '1')
  assert.equal(row.dataset.memberKind, 'surface')
  assert.equal(row.dataset.surfaceBehavior, 'none')
  // 行标签左边线用分类色；字号 / 行高 / 缩进不变。
  // P2b：tone 是 labels.js 的数据色，经 CSS 变量传给 `.bio-tree-row-label.has-tone`
  //（不在行工厂里写 `style.borderLeft`，避免每行一次内联样式赋值）。
  assert.match(row.children[1].className, /has-tone/)
  assert.equal(row.children[1].style.getPropertyValue('--bio-tree-tone'), '#9aa7b4')
  unmount()
})

test('模型树：荷载组按"样式 → 工况 → 组合"三层计数', () => {
  const model = buildModelTree({ document: sampleDocument() })
  const loads = groupOf(model, 'loads')
  assert.equal(loads.count, 2 + 3 + 2)
  assert.deepEqual(
    loads.children.map((child) => [child.key, child.label, child.count]),
    [
      ['patterns', t('workbench.pattern'), 2],
      ['loadCases', t('workbench.case'), 3],
      ['loadCombinations', t('workbench.tree.combinations'), 2],
    ],
  )
})

test('模型树：施工阶段列出"阶段 N · 名称"，并给出一次成型入口', () => {
  const model = buildModelTree({ document: sampleDocumentWithStages() })
  const stages = groupOf(model, 'stages')
  assert.equal(stages.count, 3)
  assert.deepEqual(
    stages.items.map((item) => item.label),
    [t('workbench.tree.stage-all'), '阶段 1 · 柱施工', '阶段 2 · 梁施工', '阶段 3 · 悬空梁安装'],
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

test('模型树：阶段切换后节点也只显示活动构件上的节点', () => {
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

test('模型树：选中的构件/节点带 selected 标记', () => {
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

test('模型树：标题下没有摘要行（summary 字段已删除，防止加回来）', () => {
  const view = { document: sampleDocument() }
  const model = buildModelTree(view)
  assert.equal('summary' in model, false, '正常树不再有 summary 字段')
  assert.equal('summary' in buildModelTree({ document: null }), false, '空树分支同样没有 summary')

  // 渲染层：除了分组标签/计数，不应再出现"共 N 根构件 / N 个节点 / N 个支座"。
  const text = vnodeText(renderModelTree(view))
  assert.doesNotMatch(text, /共 \d+ 根构件/)
  assert.doesNotMatch(text, /个节点|个支座|个施工阶段/)
})

test('模型树：空文档 / 未打开文档不崩，提示可操作', () => {
  const empty = buildModelTree({
    document: { members: [], groups: [], frameSections: [], materials: [], supports: [] },
  })
  assert.equal(empty.empty, false)
  assert.match(empty.message, /文档里没有构件、节点或支座/)
  assert.match(vnodeText(renderModelTree({ document: emptyDoc() })), /模型/)

  const waiting = vnodeText(renderModelTree({ document: null, documentError: null }))
  assert.match(waiting, /尚未打开项目文档/)
})

test('模型树：畸形实体不抛异常（缺 points、NaN id、unknown kind）', () => {
  const document = {
    members: [
      null,
      { id: Number.NaN, kind: 'frame', points: null },
      { id: 2, kind: '外星构件', points: [[0, 0, Number.NaN]] },
      { id: 3, kind: 'frame', points: [] },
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
  // P7.7：默认全部折叠，先展开才能看到条目行。
  click(findElement(container, 'action', 'expand-all'))
  const text = container.textContent
  assert.match(text, /外星构件/)
  assert.doesNotMatch(text, /NaN|undefined/)
  unmount()
})

test('面板：点击构件行 → store.select(member)；点节点 → store.select(node)', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  // P7.7：默认全部折叠，先展开构件组再点行。
  click(findElement(container, 'groupHeader', 'members'))
  click(findElement(container, 'itemKind', 'member'))
  assert.deepEqual(store.state.selection, { kind: 'member', id: 1 })

  // 节点组默认折叠（展开 17 个节点会挤掉下半栏），点节点前先展开。
  click(findElement(container, 'groupHeader', 'nodes'))
  click(findElement(container, 'itemKind', 'node'))
  assert.deepEqual(store.state.selection, { kind: 'node', id: 1 })
  unmount()
})

test('面板：分组可折叠（+/−），折叠后内容收起、计数仍在', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  // P7.7：默认全部折叠。点一次展开构件组。
  assert.equal(findElement(container, 'groupHeader', 'members').children[0].textContent, '+')
  assert.doesNotMatch(container.textContent, /框架 #1/)
  const header = findElement(container, 'groupHeader', 'members')
  click(header)
  assert.match(container.textContent, /框架 #1/)
  assert.equal(
    findElement(container, 'groupHeader', 'members').children[0].textContent,
    '−',
    '展开态箭头',
  )

  click(findElement(container, 'groupHeader', 'members'))
  assert.doesNotMatch(container.textContent, /框架 #1/, '折叠后不再列出构件')
  assert.match(container.textContent, /框架/, '分组标题与计数始终可见')
  assert.equal(findElement(container, 'groupHeader', 'members').children[0].textContent, '+')

  click(findElement(container, 'groupHeader', 'members'))
  assert.match(container.textContent, /框架 #1/, '再点一次展开')
  unmount()
})

test('面板：默认全部折叠；组头仍有计数，0 计数不占位', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  assert.doesNotMatch(container.textContent, /\(0, 0, 0\)/, '节点组默认折叠')
  assert.doesNotMatch(container.textContent, /框架 #1/, '构件组默认折叠')
  assert.match(container.textContent, /节点6/, '折叠时标题仍给计数')
  assert.match(container.textContent, /框架4/, '构件计数仍在组头')
  assert.doesNotMatch(container.textContent, /面 0/, '0 计数不该占徽标位')

  click(findElement(container, 'groupHeader', 'nodes'))
  assert.match(container.textContent, /\(0, 0, 0\)/, '点开节点组后列出节点')
  assert.match(container.textContent, /\(6, 0, 9\)/)

  click(findElement(container, 'groupHeader', 'members'))
  assert.match(container.textContent, /框架 #1/, '点开构件组后列出构件')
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

test('面板：施工阶段有阶段也默认折叠，标题写"3 个阶段"；展开后点阶段切换，再点"显示全部"清除', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocumentWithStages())
  // 编组组头让树多一行：用更高的视口让"施工阶段"落在渲染窗口里（验的是阶段
  // 展开/切换，不是虚拟列表的窗口大小）。
  const document = createStubDocument({ clientHeight: 900 })
  const container = document.createElement('div')
  const unmount = createModelTreePanel(store).mount(container, { workspaceId: null, flash() {} })

  assert.match(container.textContent, /施工阶段3 个阶段/)
  assert.doesNotMatch(container.textContent, /阶段 1 · 柱施工/, '施工阶段默认折叠')
  // P7.7：默认全部折叠。展开构件组（后面要断言阶段筛选后 B1 可见），
  // 再展开施工阶段（动态组，只有展开才列出阶段行）。
  click(findElement(container, 'groupHeader', 'members'))
  click(findElement(container, 'groupHeader', 'stages'))
  assert.match(container.textContent, /阶段 1 · 柱施工/, '展开后列出阶段行')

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
    frameSections: [],
    materials: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
  }
}

/* ─────────── 行样式：字号对齐功能区、子项缩进加大 ─────────── */

/** applyRowBox 只需要一个带 dataset 的对象；行工厂内联在虚拟列表回调里。 */
function rowDepthAt(depth) {
  const element = { dataset: {} }
  applyRowBox(element, depth)
  return element.dataset.depth
}

/** 从注入 CSS 里取某一档缩进的左内边距（P2b 起样式只在 CSS 一个地方）。 */
function paddingLeftAt(depth) {
  const rule = new RegExp(
    `\\.bio-tree-row\\[data-depth="${depth}"\\]\\s*\\{\\s*padding:\\s*3px 10px(?: 3px (\\d+)px)?;`,
  )
  const match = rule.exec(MODEL_TREE_STYLES)
  assert.ok(match, `缺少 [data-depth="${depth}"] 的 padding 规则`)
  if (depth === '0') return 10
  const left = Number(match[1])
  assert.ok(Number.isFinite(left), '左缩进必须是 px 数值')
  return left
}

test('模型树行样式：字号 12px（与功能区小按钮标题一致），行高仍 1.4', () => {
  assert.equal(rowDepthAt(0), '0')
  assert.equal(rowDepthAt(1), '1')
  assert.equal(rowDepthAt(2), '2')
  assert.equal(rowDepthAt(99), '0', '未知深度按组头层处理，不造出第 4 档')
  // 行 CSS 只有一份：基础字号/行高 + 三种 data-depth 缩进。
  assert.match(MODEL_TREE_STYLES, /\.bio-tree-row \{[^}]*font-size: var\(--bio-font-sm\);/)
  assert.match(MODEL_TREE_STYLES, /\.bio-tree-row \{[^}]*line-height: 1\.4;/)
  assert.doesNotMatch(MODEL_TREE_STYLES, /font-size:\s*1[3-9](?:\.\d+)?px/, '树内文字不得大于 12px')
})

test('模型树行样式：depth 0/1/2 左缩进 10/34/56px，子项比组头多 24px', () => {
  assert.equal(paddingLeftAt('0'), 10)
  assert.equal(paddingLeftAt('1'), 34)
  assert.equal(paddingLeftAt('2'), 56)
  assert.equal(paddingLeftAt('1') - paddingLeftAt('0'), 24, '展开后的第一层比组头多缩进 24px')
  assert.equal(paddingLeftAt('2') - paddingLeftAt('1'), 22, '第二层继续加深（34→56）')
})

test('模型树行样式：子标题 11px，树内文字不超过 12px', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  // 荷载组默认折叠；展开后才有「样式/工况/组合」子标题（child-header）。
  // 先折叠默认展开的构件组，让「荷载」组头进入虚拟列表视口（新增刚性连接组后
  // 组数从 14 变 15，原视口高度装不下所有组头）。
  click(findElement(container, 'groupHeader', 'members'))
  click(findElement(container, 'groupHeader', 'loads'))
  const childHeader = collectElements(
    container,
    (element) => element.className === 'bio-tree-row bio-tree-child-header',
  )[0]
  assert.ok(childHeader, '展开荷载组后应有 child-header 行')
  assert.match(childHeader.className, /bio-tree-child-header/)
  // 子标题比组头小一号：类规则走 --bio-font-xs（11px），行内不再写字号。
  assert.match(
    MODEL_TREE_STYLES,
    /\.bio-tree-child-header \{[^}]*font-size: var\(--bio-font-xs\);/,
  )
  assert.equal(childHeader.style.fontSize, undefined, '行内不再写字号')

  const rows = collectElements(
    container,
    (element) =>
      typeof element.className === 'string' &&
      element.className.split(' ').includes('bio-tree-row'),
  )
  assert.ok(rows.length > 0)
  for (const row of rows) {
    assert.equal(row.style.fontSize, undefined, '行工厂不写内联字号')
  }
  unmount()
})

/* ─────────── B4：拍平 + 虚拟化 + 懒加载 500 ─────────── */

test('模型树拍平：组头行永远在扁平数组里（折叠时只剩组头）', () => {
  const model = buildModelTree({ document: sampleDocument() })
  const rows = flattenModelTree(model, { isCollapsed: () => true })
  assert.equal(rows.length, model.groups.length)
  assert.ok(rows.every((row) => row.kind === 'group-header'))
  assert.deepEqual(
    rows.map((row) => row.groupKey),
    [
      'materials',
      'frame-sections',
      'surface-sections',
      'solid-sections',
      'cable-sections',
      'groups',
      'time-functions',
      'mass-sources',
      'nodes',
      'members',
      'slabs',
      'solids',
      'cables',
      'supports',
      'constraints',
      'rigid-links',
      'prestress',
      'loads',
      'stages',
    ],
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

  // P7.7：默认全部折叠，先「全部展开」再验虚拟窗口。
  click(findElement(container, 'action', 'expand-all'))

  const rows = () => collectElements(container, (element) => element.dataset.index !== undefined)
  // 480 / 24 = 20 行可见；顶部没有上方缓冲 → 20 + 6 = 26 行。
  assert.equal(rows().length, 20 + 6)
  assert.ok(rows().length < 100, `10 万构件时树行数应为 ~O(视口)，实际 ${rows().length}`)
  assert.match(container.textContent, /框架/)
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
  // 组头行确实在扁平数组里，而不是被懒加载截掉。改成默认全折叠后，
  // 「全部展开」会在构件组前面多出其它组的行，所以窗口要覆盖
  // "显示更多行 + 它之后的所有组头"（本夹具约第 514–539 行）。
  scrollHost.scrollTop = 522 * 24
  scrollHost.dispatch('scroll')
  const text = container.textContent
  assert.match(text, /显示更多（还有 99 500 个）…/)
  for (const label of [t('workbench.tree.slabs'), t('workbench.tree.solids'), t('workbench.tree.cables'), t('workbench.tree.supports'), t('workbench.tree.constraints'), t('workbench.tree.prestress'), t('workbench.tree.loads'), t('workbench.tree.stages')]) {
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

  // P7.7：默认全部折叠；「显示更多」只在展开的列表组里出现。
  click(findElement(container, 'action', 'expand-all'))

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

/* ─────────────────────────── 连接（Link） ─────────────────────────── */

/** 带一条 Link 的文档：端点 i 落在梁端，j 自由（应触发悬空 warning 的数据源）。 */
function sampleDocumentWithLink(overrides = {}) {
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
    ...overrides,
  })
}

test('模型树：约束组的 Link 可选中，副标题显示两端坐标与非零刚度', () => {
  const document = sampleDocumentWithLink()
  const model = buildModelTree({
    document,
    selection: { kind: 'link', id: 12 },
  })
  const links = groupOf(model, 'constraints').items.filter((item) => item.kind === 'link')
  assert.equal(links.length, 1)
  assert.equal(links[0].id, 12)
  assert.equal(links[0].label, '连接 #12 · 端部弹簧')
  assert.equal(
    links[0].detail,
    'k3=1e6 N/m · (6, 0, 4) ↔ (6, 0, 3.999)',
  )
  assert.equal(links[0].selected, true)
})

test('模型树：Link 的刚度摘要只显示非零项（全 0 时明确说不连接）', () => {
  const document = sampleDocumentWithLink({
    links: [
      {
        id: 12,
        positions: [
          [6, 0, 4],
          [6, 0, 3.999],
        ],
        stiffness: [0, 0, 0, 0, 0, 0],
      },
    ],
  })
  const link = groupOf(buildModelTree({ document }), 'constraints').items.find(
    (item) => item.kind === 'link',
  )
  assert.match(link.detail, /刚度全为 0（不连接）/)
  assert.doesNotMatch(link.detail, /k1=|k2=|k3=/)
})

test('面板：点击 Link 行 → 选中并派发 bio:struct-link-edit（打开同一个刚度对话框）', () => {
  const previous = globalThis.window
  const events = []
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  try {
    const store = createWorkbenchStore()
    // P155：确认走宿主 api.ui.confirm（统一消息对话框），不再用浏览器原生 confirm。
    store.setApi({ ui: { confirm: async (request) => (asked.push(request.message), true) } })
    store.setDocument(sampleDocumentWithLink())
    const { container, unmount } = mountTree(store)
    click(findElement(container, 'groupHeader', 'constraints'))
    const row = findElement(container, 'itemKind', 'link')
    assert.ok(row, '约束组里应有 Link 行')
    click(row)
    assert.deepEqual(store.state.selection, { kind: 'link', id: 12 })
    // 同一个 window 上还有施工阶段的广播；只断言本任务关心的那条。
    const edits = events.filter((event) => event.type === 'bio:struct-link-edit')
    assert.equal(edits.length, 1)
    assert.equal(edits[0].detail.link.id, 12)
    unmount()
  } finally {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
})

test('面板：点击行内「删除」→ 二次确认后派发 bio:struct-link-delete（不触发编辑）', async () => {
  const previousWindow = globalThis.window
  const events = []
  const asked = []
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  try {
    const store = createWorkbenchStore()
    // P155：确认走宿主 api.ui.confirm（统一消息对话框），不再用浏览器原生 confirm。
    store.setApi({ ui: { confirm: async (request) => (asked.push(request.message), true) } })
    store.setDocument(sampleDocumentWithLink())
    const { container, unmount } = mountTree(store)
    click(findElement(container, 'groupHeader', 'constraints'))
    const row = findElement(container, 'itemKind', 'link')
    const action = collectElements(row, (element) => element.dataset.action === 'delete-link')[0]
    assert.ok(action, 'Link 行右侧应有删除动作')
    row.dispatch('click', { target: action, stopPropagation() {} })
    await flushTree()
    assert.equal(asked.length, 1)
    assert.match(asked[0], /确定删除连接 #12/)
    const deletes = events.filter((event) => event.type === 'bio:struct-link-delete')
    assert.equal(deletes.length, 1)
    assert.equal(deletes[0].detail.id, 12)
    assert.equal(store.state.selection, null, '删除动作不改选中（选择仍在行的点击路径）')
    unmount()
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

/**
 * 带支座与孤立节点的文档：支座折叠成 **结点属性**（ADR-0057），
 * 「支座」组是"带支座的节点"的只读视图，行 id 就是 joint id。
 */
function sampleDocumentWithSupportsAndNodes() {
  return sampleDocument({
    supports: [
      { id: 21, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
    isolatedNodes: [
      [10, 0, 0],
      [12, 0, 0],
    ],
  })
}

test('模型树：支座行 = 带支座的节点（joint id），选中按结点高亮', () => {
  const document = sampleDocumentWithSupportsAndNodes()
  const jointId = document.joints.find((joint) => joint.support !== undefined)?.id
  assert.ok(jointId !== undefined)
  const model = buildModelTree({
    document,
    selection: { kind: 'node', id: jointId },
  })
  const supports = groupOf(model, 'supports').items
  assert.equal(supports.length, 1)
  assert.equal(supports[0].kind, 'support')
  assert.equal(supports[0].id, jointId, '行身份 = joint id（没有支座实体 id）')
  assert.equal(supports[0].selected, true)
  assert.match(supports[0].detail, /构件 #1/)
})

test('模型树：无构件引用的 joint 进「节点」组并标为孤立（行仍是 node）', () => {
  const document = sampleDocumentWithSupportsAndNodes()
  // v7：孤立结点就是没有构件引用的 joint，有自己的持久 id，不再按下标选。
  const isolatedPoint = document.joints.find(
    (joint) => joint.coords[0] === 12 && joint.coords[1] === 0 && joint.coords[2] === 0,
  )
  assert.ok(isolatedPoint, '夹具应有一个孤立 joint')
  const model = buildModelTree({
    document,
    selection: { kind: 'node', id: isolatedPoint.id },
  })
  const nodes = groupOf(model, 'nodes').items
  // 结点组 = document.joints（全部），孤立行只是其中没有构件引用的那些。
  assert.equal(nodes.length, document.joints.length)
  assert.equal(groupOf(model, 'nodes').count, nodes.length)
  const isolated = nodes.filter((item) => item.isolated === true)
  assert.equal(isolated.length, 2)
  // 删除按 joint id（持久身份），行上不再带下标。
  assert.deepEqual(
    isolated.map((item) => item.id).sort((left, right) => left - right),
    [
      document.joints.find((joint) => joint.coords[0] === 10).id,
      document.joints.find((joint) => joint.coords[0] === 12).id,
    ].sort((left, right) => left - right),
  )
  assert.equal(isolated.every((item) => item.index === undefined), true)
  assert.equal(isolated[1].selected, true, '按 joint id 选中的行应高亮')
  assert.equal(isolated[0].selected, false)
  assert.equal(isolated[0].label, `#${String(isolated[0].id)}`)
})

test('面板：点击支座行 → 选中该结点（支座随结点，没有独立删除动作）', async () => {
  const previousWindow = globalThis.window
  globalThis.window = {
    dispatchEvent() {
      return true
    },
  }
  try {
    const document = sampleDocumentWithSupportsAndNodes()
    const jointId = document.joints.find((joint) => joint.support !== undefined)?.id
    assert.ok(jointId !== undefined)
    const store = createWorkbenchStore()
    store.setDocument(document)
    const { container, unmount } = mountTree(store)
    click(findElement(container, 'groupHeader', 'supports'))
    const row = findElement(container, 'itemKind', 'support')
    click(row)
    assert.deepEqual(store.state.selection, { kind: 'node', id: jointId })
    const action = collectElements(row, (element) => element.dataset.action === 'delete-support')[0]
    assert.equal(action, undefined, '支座是结点属性：不再有支座实体删除动作')
    unmount()
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('面板：点击孤立节点行 → 选中；行内「删除」→ 派发 bio:struct-isolated-node-delete（joint id）', async () => {
  const previousWindow = globalThis.window
  const events = []
  const asked = []
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  try {
    const store = createWorkbenchStore()
    store.setApi({ ui: { confirm: async (request) => (asked.push(request.message), true) } })
    store.setDocument(sampleDocumentWithSupportsAndNodes())
    const { container, unmount } = mountTree(store)
    click(findElement(container, 'groupHeader', 'nodes'))
    // 孤立行仍是 node 行，识别靠行内的 delete-isolated 动作（只有孤立 joint 有）。
    const actions = collectElements(
      container,
      (element) => element.dataset.action === 'delete-isolated',
    )
    assert.equal(actions.length, 2)
    const row = actions[0].parentNode ?? actions[0]
    // 点行 → 选中该 joint（持久 id），不再是 isolated-node 下标。
    click(row)
    assert.equal(store.state.selection?.kind, 'node')
    assert.ok(Number.isInteger(store.state.selection?.id))

    row.dispatch('click', { target: actions[0], stopPropagation() {} })
    await flushTree()
    assert.equal(asked.length, 1)
    assert.match(asked[0], /确定删除孤立节点 #\d+/)
    const deletes = events.filter((event) => event.type === 'bio:struct-isolated-node-delete')
    assert.equal(deletes.length, 1)
    // 编辑端点收 joint id：与行上 data-item-id 同一个持久身份。
    assert.equal(deletes[0].detail.joint, Number(actions[0].dataset.itemId))
    unmount()
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

/* ─────────── P2b：结构/空态/筛选条迁移到 token 类 ─────────── */

test('P2b 模型树：空态标题/说明是 token 类，不是内联样式', () => {
  const store = createWorkbenchStore()
  store.setDocument(emptyDoc())
  const { container, unmount } = mountTree(store)
  const heading = collectElements(
    container,
    (element) => element.className === 'bio-model-tree-heading',
  )[0]
  const note = collectElements(
    container,
    (element) => element.className === 'bio-model-tree-note',
  )[0]
  assert.ok(heading, '标题应使用 bio-model-tree-heading')
  assert.ok(note, '说明行应使用 bio-model-tree-note')
  assert.equal(heading.style.cssText, '', '标题不写内联样式')
  assert.equal(note.style.cssText, '', '说明行不写内联样式')
  unmount()
})

test('P2b 模型树：施工阶段筛选条是 token 类，点"显示全部"仍清筛选', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocumentWithStages())
  store.setCurrentStage(70)
  const { container, unmount } = mountTree(store)
  const banner = collectElements(
    container,
    (element) => element.className === 'bio-tree-stage-banner',
  )[0]
  const link = collectElements(
    container,
    (element) => element.className === 'bio-tree-stage-banner-link',
  )[0]
  assert.ok(banner, '当前阶段应有筛选条')
  assert.ok(link, '筛选条应有"显示全部"入口')
  assert.equal(banner.style.cssText, '', '筛选条不写内联样式')
  link.dispatch('click')
  assert.equal(store.state.currentStageId, null)
  unmount()
})

test('P2b 模型树：组头/行内动作结构可断言，虚拟列表复用不写内联样式', () => {
  const document = createStubDocument({ clientHeight: 480 })
  const store = createWorkbenchStore()
  store.setDocument(sampleLargeDocument(100000))
  const container = document.createElement('div')
  const unmount = createModelTreePanel(store).mount(container, {
    workspaceId: null,
    flash() {},
  })

  // P7.7：默认折叠 → 先「全部展开」再断言展开态箭头。
  const collapsedHeader = collectElements(
    container,
    (element) => element.dataset.groupHeader === 'members',
  )[0]
  assert.equal(collapsedHeader.children[0].textContent, '+', '默认折叠箭头')

  click(findElement(container, 'action', 'expand-all'))

  const groupHeader = collectElements(
    container,
    (element) => element.dataset.groupHeader === 'members',
  )[0]
  assert.ok(groupHeader, '组头应存在')
  assert.match(groupHeader.className, /bio-tree-group-header/)
  assert.equal(groupHeader.children[0].textContent, '−', '展开态箭头')
  assert.equal(groupHeader.style.fontSize, undefined, '组头不写内联字号')

  const rows = collectElements(container, (element) => element.dataset.index !== undefined)
  assert.ok(rows.length > 0)
  for (const row of rows) {
    for (const key of ['display', 'color', 'fontSize', 'flex', 'borderLeft', 'padding']) {
      assert.equal(row.style[key], undefined, `行不应写内联 ${key}`)
    }
  }
  unmount()
})

test('P2b 模型树：行内删除动作是真实 button，可聚焦/可点击', () => {
  const store = createWorkbenchStore()
  store.setDocument(
    sampleDocument({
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
    }),
  )
  const { container, unmount } = mountTree(store)
  click(findElement(container, 'groupHeader', 'constraints'))
  const action = collectElements(
    container,
    (element) => element.dataset.action === 'delete-link',
  )[0]
  assert.ok(action, '连接行应有删除动作')
  assert.equal(action.tagName, 'BUTTON', '删除动作应是真实按钮')
  assert.equal(action.type, 'button')
  assert.match(action.className, /bio-tree-row-action/)
  assert.notEqual(action.disabled, true, '删除动作默认可用')
  unmount()
})

test('P2b 模型树（10 万构件）：挂载/滚动/选择切换基准，行数仍 O(视口)', (t) => {
  const document = createStubDocument({ clientHeight: 480 })
  const store = createWorkbenchStore()
  store.setDocument(sampleLargeDocument(100000))
  const container = document.createElement('div')

  const started = performance.now()
  const unmount = createModelTreePanel(store).mount(container, {
    workspaceId: null,
    flash() {},
  })
  const mountMs = performance.now() - started

  const scrollHost = collectElements(
    container,
    (element) => element.dataset.treeScroll === '1',
  )[0]
  assert.ok(scrollHost)
  const scrollStarted = performance.now()
  for (let step = 0; step < 200; step += 1) {
    scrollHost.scrollTop = step * 24
    scrollHost.dispatch('scroll')
  }
  const scrollMs = performance.now() - scrollStarted

  // 取 3 轮里最好的一轮：选择耗时是能力判据（<100ms/次），不能让并行负载或
  // 一次 GC 把结果判红——单轮仍按同一预算断言，只是取更接近空载的真实值。
  let selectMs = Infinity
  for (let round = 0; round < 3; round += 1) {
    const roundStarted = performance.now()
    for (let index = 0; index < 50; index += 1) {
      store.select({ kind: 'member', id: ((round * 50 + index) % 500) + 1 })
    }
    selectMs = Math.min(selectMs, performance.now() - roundStarted)
  }

  const rows = collectElements(container, (element) => element.dataset.index !== undefined)
  assert.ok(rows.length <= 20 + 6 * 2, `10 万构件下 DOM 行数应 ~O(视口)，实际 ${rows.length}`)
  assert.ok(mountMs < 2000, `挂载应 < 2s，实际 ${mountMs.toFixed(1)}ms`)
  assert.ok(scrollMs / 200 < 20, `单次滚动应 < 20ms，实际 ${(scrollMs / 200).toFixed(2)}ms`)
  assert.ok(selectMs / 50 < 100, `单次选择（含整树 100k 重算）应 < 100ms，实际 ${(selectMs / 50).toFixed(2)}ms`)
  t.diagnostic(
    `100k 构件：挂载 ${mountMs.toFixed(1)}ms；滚动 200 帧 ${scrollMs.toFixed(1)}ms（${(scrollMs / 200).toFixed(2)}ms/帧）；选择切换 50 次 ${selectMs.toFixed(1)}ms（${(selectMs / 50).toFixed(2)}ms/次）；DOM 行 ${rows.length}`,
  )
  unmount()
})

/* ───────────────── P6.2：三角面的行标签与单元类型 ───────────────── */

test('模型树：三角面行写出 shell3 · 3 点（不是笼统的"面"）', () => {
  const triangle = [
    [0, 0, 4],
    [6, 0, 4],
    [0, 6, 4],
  ]
  const document = sampleDocument({
    members: [
      {
        id: 9,
        kind: 'surface',
        name: '填充区',
        corners: triangle,
        points: [triangle[0], triangle[2]],
      },
    ],
  })
  const model = buildModelTree({ document })
  const item = groupOf(model, 'slabs').items[0]
  assert.match(item.label, /面 #9 · 填充区/)
  assert.equal(item.detail, 'shell3 · 3 点', '三角面必须在树上标出派生成 shell3')
})

test('模型树：三角面 + plate / membrane 行写出 plate3 · 3 点 / membrane3 · 3 点', () => {
  const triangle = [
    [0, 0, 4],
    [6, 0, 4],
    [0, 6, 4],
  ]
  for (const [behavior, expected] of [
    ['plate', 'plate3 · 3 点'],
    ['membrane', 'membrane3 · 3 点'],
  ]) {
    const document = sampleDocument({
      members: [
        {
          id: 9,
          kind: 'surface',
          name: '填充区',
          surface: { behavior },
          corners: triangle,
          points: [triangle[0], triangle[2]],
        },
      ],
    })
    const item = groupOf(buildModelTree({ document }), 'slabs').items[0]
    assert.equal(item.detail, expected, `${behavior} 三角面必须在树上标出 3 结点单元`)
  }
})

test('模型树：角点数不合法（5 个）如实写出期望值，不硬塞成四角面', () => {
  const five = [
    [0, 0, 4],
    [6, 0, 4],
    [6, 6, 4],
    [0, 6, 4],
    [3, 3, 4],
  ]
  const document = sampleDocument({
    members: [
      {
        id: 9,
        kind: 'surface',
        corners: five,
        points: [five[0], five[2]],
      },
    ],
  })
  const model = buildModelTree({ document })
  assert.match(groupOf(model, 'slabs').items[0].detail ?? '', /5 个角点.*3 或 4/)
})
