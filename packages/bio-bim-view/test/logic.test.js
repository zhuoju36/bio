/**
 * 树构建 / 过滤 / 可见性 / 颜色 / 多链接展开的纯逻辑单测。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  PROPERTY_CONFLICT_COLOR,
  PROPERTY_UNSET_COLOR,
  buildSpatialIndex,
  classifyPropertyValues,
  colorForPropertyValue,
  colorForType,
  defaultCollapsedIds,
  disciplineLabel,
  elementIsVisible,
  flattenLinkTrees,
  flattenTree,
  formatBytes,
  formatElapsed,
  normalizePropertyColorRule,
  propertyColorForValues,
  projectFilterText,
  projectSummaryText,
  selectionKey,
  splitSelectionKey,
  typeLabel,
  visibleElementCount,
} from '../src/index.ts'
import {
  COLUMN_ID,
  LEVEL1_ID,
  LEVEL2_ID,
  WALL_GUID,
  WALL_ID,
  sampleTree,
} from './fixtures.js'

test('buildSpatialIndex：两个楼层 / 两个构件，构件带所属楼层', () => {
  const index = buildSpatialIndex(sampleTree())
  assert.equal(index.elements.size, 2)
  assert.equal(index.elementList.length, 2)
  assert.deepEqual(index.storeys.map((storey) => storey.name), ['Level 1', 'Level 2'])
  assert.equal(index.storeys[0].id, LEVEL1_ID)
  assert.equal(index.elements.get(WALL_ID).type, 'IFCWALL')
  assert.equal(index.elements.get(WALL_ID).storeyId, LEVEL1_ID)
  assert.equal(index.elements.get(WALL_ID).storeyName, 'Level 1')
  assert.equal(index.elements.get(COLUMN_ID).storeyId, LEVEL2_ID)
  assert.equal(index.storeyCounts.get(LEVEL1_ID), 1)
  assert.equal(index.storeyCounts.get(LEVEL2_ID), 1)
  assert.equal(index.parentOf.get(WALL_ID), LEVEL1_ID)
})

test('flattenTree：默认展开全部层级，depth 从 0 递增', () => {
  const tree = sampleTree()
  const index = buildSpatialIndex(tree)
  const rows = flattenTree(tree, index)
  assert.deepEqual(
    rows.map((row) => row.label),
    ['Minimal IFC4', 'Site', 'Building', 'Level 1', 'Wall 01', 'Level 2', 'Column 01'],
  )
  assert.deepEqual(rows.map((row) => row.depth), [0, 1, 2, 3, 4, 3, 4])
  assert.equal(rows[0].kind, 'project')
  assert.equal(rows[4].kind, 'element')
  assert.equal(rows[4].storeyId, LEVEL1_ID)
  assert.equal(rows[3].count, 1)
  assert.equal(rows[5].count, 1)
})

test('flattenTree：折叠节点只显示它自己（子节点隐藏）', () => {
  const tree = sampleTree()
  const index = buildSpatialIndex(tree)
  const rows = flattenTree(tree, index, { collapsed: new Set([tree.id]) })
  assert.deepEqual(rows.map((row) => row.label), ['Minimal IFC4'])
  assert.equal(rows[0].expanded, false)
})

test('搜索按名称 / GUID（大小写不敏感），并保留祖先路径', () => {
  const tree = sampleTree()
  const index = buildSpatialIndex(tree)
  const byName = flattenTree(tree, index, { query: 'wall' })
  assert.deepEqual(
    byName.map((row) => row.label),
    ['Minimal IFC4', 'Site', 'Building', 'Level 1', 'Wall 01'],
    '命中构件必须带出 project/site/building/storey 祖先',
  )
  assert.equal(byName.at(-1).matched, true)
  assert.equal(byName[0].matched, false)

  const byGuid = flattenTree(tree, index, { query: WALL_GUID.toLowerCase() })
  assert.deepEqual(byGuid.map((row) => row.id), ['16', '18', '20', LEVEL1_ID, WALL_ID])

  const none = flattenTree(tree, index, { query: '不存在的构件' })
  assert.deepEqual(none, [])
})

test('elementIsVisible：隐藏楼层 / 楼层单选 / 隔离的优先级', () => {
  const index = buildSpatialIndex(sampleTree())
  const wall = index.elements.get(WALL_ID)
  const column = index.elements.get(COLUMN_ID)

  assert.equal(elementIsVisible(wall, {}), true)
  assert.equal(elementIsVisible(wall, { hiddenStoreys: new Set([LEVEL1_ID]) }), false)
  assert.equal(elementIsVisible(column, { hiddenStoreys: new Set([LEVEL1_ID]) }), true)

  assert.equal(elementIsVisible(wall, { soloStoreyId: LEVEL2_ID }), false)
  assert.equal(elementIsVisible(column, { soloStoreyId: LEVEL2_ID }), true)

  // 隔离优先于楼层隐藏：用户点了"隔离选中"，视口必须有反应。
  assert.equal(
    elementIsVisible(wall, { hiddenStoreys: new Set([LEVEL1_ID]), isolatedId: WALL_ID }),
    true,
  )
  assert.equal(elementIsVisible(column, { isolatedId: WALL_ID }), false)

  assert.equal(visibleElementCount(index, { soloStoreyId: LEVEL2_ID }), 1)
  assert.equal(visibleElementCount(index, {}), 2)

  // 逐构件隐藏优先级最高：即使被隔离也会隐藏，恢复只走「显示全部」。
  assert.equal(elementIsVisible(wall, { hiddenElements: new Set([WALL_ID]) }), false)
  assert.equal(elementIsVisible(column, { hiddenElements: new Set([WALL_ID]) }), true)
  assert.equal(
    elementIsVisible(wall, { hiddenElements: new Set([WALL_ID]), isolatedId: WALL_ID }),
    false,
    '逐构件隐藏优先于隔离',
  )
  assert.equal(visibleElementCount(index, { hiddenElements: new Set([WALL_ID]) }), 1)
})

test('defaultCollapsedIds：默认只展开到楼层，装配/构件节点收起', () => {
  const tree = sampleTree()
  const collapsed = defaultCollapsedIds(tree)
  assert.deepEqual([...collapsed].sort(), [LEVEL1_ID, LEVEL2_ID], '只折叠楼层')
  const rows = flattenTree(tree, buildSpatialIndex(tree), { collapsed })
  assert.deepEqual(
    rows.map((row) => row.label),
    ['Minimal IFC4', 'Site', 'Building', 'Level 1', 'Level 2'],
    '首屏只有空间层级，不展开构件',
  )
  assert.equal(rows.every((row) => row.kind !== 'element'), true)

  // 楼层以下的装配节点也要默认折叠：用户点开楼层时先看到楼层内容，
  // 而不是一次性展开到构件。
  const withAssembly = {
    id: 'p',
    kind: 'project',
    children: [
      {
        id: 'b',
        kind: 'building',
        children: [
          {
            id: 's1',
            kind: 'storey',
            children: [
              {
                id: 'asm',
                kind: 'element',
                type: 'IFCELEMENTASSEMBLY',
                children: [{ id: 'e1', kind: 'element', type: 'IFCWALL', children: [] }],
              },
            ],
          },
        ],
      },
    ],
  }
  const assemblyCollapsed = defaultCollapsedIds(withAssembly)
  assert.equal(assemblyCollapsed.has('s1'), true)
  assert.equal(assemblyCollapsed.has('asm'), true)
  assert.equal(assemblyCollapsed.has('b'), false, '建筑保持展开，用户才看得到楼层')
})

test('flattenTree：逐构件隐藏在行上标 hidden/visible，不影响楼层行', () => {
  const tree = sampleTree()
  const index = buildSpatialIndex(tree)
  const rows = flattenTree(tree, index, {
    hiddenElements: new Set([WALL_ID]),
    hiddenStoreys: new Set(),
  })
  const wall = rows.find((row) => row.id === WALL_ID)
  const column = rows.find((row) => row.id === COLUMN_ID)
  const level1 = rows.find((row) => row.id === LEVEL1_ID)
  assert.equal(wall.hidden, true)
  assert.equal(wall.visible, false)
  assert.equal(column.hidden, false)
  assert.equal(column.visible, true)
  assert.equal(level1.hidden, false, '逐构件隐藏不应把整层标成隐藏')
})

test('colorForType：同类型颜色稳定、范围 0..1；不同类型一般不同', () => {
  const wall = colorForType('IFCWALL')
  assert.deepEqual(colorForType('IFCWALL'), wall)
  assert.deepEqual(colorForType('ifcwall'), wall, '大小写归一')
  for (const component of wall) {
    assert.ok(component >= 0 && component <= 1)
  }
  assert.notDeepEqual(colorForType('IFCSLAB'), wall)
  // 未知/空类型也要有确定颜色，而不是 NaN。
  const unknown = colorForType(undefined)
  assert.deepEqual(colorForType(''), unknown)
  assert.ok(unknown.every((component) => Number.isFinite(component)))
})

test('colorForPropertyValue：同值跨会话稳定、范围 0..1、与类型着色分命名空间', () => {
  const external = colorForPropertyValue('true')
  assert.deepEqual(colorForPropertyValue('true'), external, '同一取值再次计算必须同色')
  assert.ok(external.every((component) => component >= 0 && component <= 1))
  assert.notDeepEqual(colorForPropertyValue('false'), external)
  assert.notDeepEqual(
    colorForPropertyValue('WALL'),
    colorForType('WALL'),
    '属性值着色与按类型着色使用不同哈希前缀，不能混用色相',
  )
  const numeric = colorForPropertyValue(300)
  assert.deepEqual(numeric, colorForPropertyValue('300'), '非字符串按字符串处理')
})

test('classifyPropertyValues：缺失/空值/同值/不唯一各有明确策略', () => {
  assert.deepEqual(classifyPropertyValues([]), { status: 'missing' })
  assert.deepEqual(classifyPropertyValues(undefined), { status: 'missing' })
  assert.deepEqual(classifyPropertyValues(['']), { status: 'empty' })
  assert.deepEqual(classifyPropertyValues(['  ', '\t']), { status: 'empty' })
  assert.deepEqual(classifyPropertyValues(['true']), { status: 'value', value: 'true' })
  assert.deepEqual(classifyPropertyValues(['true', 'true']), {
    status: 'value',
    value: 'true',
  })
  assert.deepEqual(classifyPropertyValues(['true', 'false']), { status: 'conflict' })
  assert.deepEqual(classifyPropertyValues(['true', '']), {
    status: 'conflict',
  })
  // 大小写是 IFC 属性值语义的一部分：不做归一，两个值视为不唯一。
  assert.deepEqual(classifyPropertyValues(['True', 'true']), { status: 'conflict' })
})

test('propertyColorForValues：真实值走哈希色，缺失/空值走中性色，不唯一走警示色', () => {
  const value = propertyColorForValues(['Wall-01'])
  assert.equal(value.status, 'value')
  assert.equal(value.value, 'Wall-01')
  assert.deepEqual(value.color, colorForPropertyValue('Wall-01'))

  const missing = propertyColorForValues([])
  assert.equal(missing.status, 'missing')
  assert.deepEqual(missing.color, PROPERTY_UNSET_COLOR)
  const empty = propertyColorForValues([''])
  assert.equal(empty.status, 'empty')
  assert.deepEqual(empty.color, PROPERTY_UNSET_COLOR)
  const conflict = propertyColorForValues(['A', 'B'])
  assert.equal(conflict.status, 'conflict')
  assert.deepEqual(conflict.color, PROPERTY_CONFLICT_COLOR)
})

test('normalizePropertyColorRule：属性集与属性名都必须非空，不能只给属性名', () => {
  assert.deepEqual(
    normalizePropertyColorRule({ propertySet: ' Pset_WallCommon ', propertyName: ' IsExternal ' }),
    { propertySet: ' Pset_WallCommon ', propertyName: ' IsExternal ' },
    '名字按服务端原文保留，避免修剪后匹配不到真实属性',
  )
  assert.equal(normalizePropertyColorRule(null), null)
  assert.equal(normalizePropertyColorRule({ propertyName: 'IsExternal' }), null)
  assert.equal(normalizePropertyColorRule({ propertySet: '', propertyName: 'IsExternal' }), null)
  assert.equal(normalizePropertyColorRule({ propertySet: 'Pset', propertyName: '   ' }), null)
})

test('typeLabel / 格式化：用户可见文案用「构件/楼层」，不用「结点」', () => {
  assert.equal(typeLabel('IFCWALL'), '墙')
  assert.equal(typeLabel('IFCSLAB'), '楼板')
  assert.equal(typeLabel('IFCUNKNOWNTHING'), 'IFCUNKNOWNTHING')
  assert.equal(typeLabel(''), '未知类型')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatElapsed(0.4), '<1 ms')
  assert.equal(formatElapsed(12.6), '13 ms')
})

test('selectionKey：复合键可逆，非法输入拆分返回 null', () => {
  assert.equal(selectionKey('lnk-1', '40'), 'lnk-1\u000040')
  assert.deepEqual(splitSelectionKey(selectionKey('lnk-1', '40')), { linkId: 'lnk-1', elementId: '40' })
  assert.equal(splitSelectionKey('没有分隔符'), null)
  assert.equal(splitSelectionKey('\u0000x'), null)
  assert.equal(splitSelectionKey(null), null)
})

test('多链接树：顶层每链接一行，节点 id 撞车靠 linkId 区分', () => {
  const tree = sampleTree()
  const other = JSON.parse(JSON.stringify(tree))
  other.children[0].children[0].children[0].name = 'Level B1'
  const linkA = {
    id: 'lnk-1',
    displayName: '建筑',
    path: '/tmp/建筑.ifc',
    discipline: 'arch',
    visible: true,
    tree,
    index: buildSpatialIndex(tree),
    collapsed: defaultCollapsedIds(tree),
    hiddenStoreys: new Set(),
    hiddenElements: new Set(),
    soloStoreyId: null,
    isolatedId: null,
  }
  const linkB = {
    ...linkA,
    id: 'lnk-2',
    displayName: '结构',
    path: '/tmp/结构.ifc',
    discipline: 'struct',
    tree: other,
    index: buildSpatialIndex(other),
  }
  const rows = flattenLinkTrees([linkA, linkB])
  const linkRows = rows.filter((row) => row.kind === 'link')
  assert.deepEqual(linkRows.map((row) => row.label), ['建筑', '结构'])
  assert.deepEqual(linkRows.map((row) => row.depth), [0, 0])
  assert.equal(linkRows[0].key, 'link\u0000lnk-1')
  // 两个链接的楼层/构件 id 相同，但 linkId 不同 → 行不合并。
  const levelRows = rows.filter((row) => row.kind === 'storey')
  assert.equal(levelRows.length, 4)
  assert.equal(levelRows.filter((row) => row.linkId === 'lnk-2').length, 2)
  // 默认：链接根展开、楼层折叠（沿用单链接规则）→ 构件行不出现。
  assert.equal(rows.filter((row) => row.kind === 'element').length, 0)
  assert.equal(disciplineLabel('struct'), '结构')
  assert.equal(disciplineLabel('未知专业'), '未知专业')
})

test('多链接树：链接根可收起、搜索跨链接、显示名命中保留子树', () => {
  const tree = sampleTree()
  const index = buildSpatialIndex(tree)
  const source = {
    id: 'lnk-1',
    displayName: '建筑',
    path: '/tmp/建筑.ifc',
    discipline: 'arch',
    tree,
    index,
    collapsed: defaultCollapsedIds(tree),
    hiddenStoreys: new Set(),
    hiddenElements: new Set(),
    soloStoreyId: null,
    isolatedId: null,
  }
  // 收起链接根：只剩链接行。
  const collapsedRows = flattenLinkTrees([source], { collapsedLinks: new Set(['lnk-1']) })
  assert.deepEqual(collapsedRows.map((row) => row.kind), ['link'])
  assert.equal(collapsedRows[0].expanded, false)
  // 搜索构件名：保留链接行 + 命中路径（楼层/项目…），其它链接不出现。
  const other = JSON.parse(JSON.stringify(tree))
  other.children[0].children[0].children[0].children[0].name = 'Column B'
  const searched = flattenLinkTrees(
    [
      source,
      {
        ...source,
        id: 'lnk-2',
        displayName: '结构',
        tree: other,
        index: buildSpatialIndex(other),
      },
    ],
    { query: 'wall' },
  )
  assert.ok(searched.some((row) => row.linkId === 'lnk-1' && row.id === WALL_ID))
  assert.ok(!searched.some((row) => row.linkId === 'lnk-2'))
  // 搜索链接显示名：整棵子树按 query 展开（链接行的 matched=true）。
  const byName = flattenLinkTrees([source], { query: '建筑' })
  assert.equal(byName[0].kind, 'link')
  assert.equal(byName[0].matched, true)
})

test('项目状态文案：链接/楼层/构件/可见数与过滤描述', () => {
  const links = [
    {
      summary: { storeys: [{}, {}], elementCount: 2 },
      hiddenElements: new Set([WALL_ID]),
      hiddenStoreys: new Set(),
      soloStoreyId: null,
      isolatedId: null,
    },
    {
      summary: { storeys: [{}], elementCount: 1 },
      hiddenElements: new Set(),
      hiddenStoreys: new Set([LEVEL1_ID]),
      soloStoreyId: null,
      isolatedId: null,
    },
  ]
  assert.match(projectSummaryText(links, 2), /2 个链接 · 3 个楼层 · 3 个构件 · 当前显示 2 个/)
  assert.match(projectFilterText(links), /已隐藏 1 个构件/)
  assert.equal(projectSummaryText([], 0), '尚未导入 IFC 链接')
  assert.equal(projectFilterText([], {}), '显示全部楼层')
})
