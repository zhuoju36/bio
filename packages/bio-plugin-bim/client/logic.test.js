/**
 * 树构建 / 过滤 / 可见性 / 颜色 / base64 的纯逻辑单测。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildSpatialIndex,
  bytesToBase64,
  colorForType,
  defaultCollapsedIds,
  elementIsVisible,
  flattenTree,
  formatBytes,
  formatElapsed,
  typeLabel,
  visibleElementCount,
} from './logic.js'
import {
  COLUMN_ID,
  LEVEL1_ID,
  LEVEL2_ID,
  WALL_GUID,
  WALL_ID,
  sampleTree,
} from './test-support.js'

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

test('typeLabel / 格式化：用户可见文案用「构件/楼层」，不用「结点」', () => {
  assert.equal(typeLabel('IFCWALL'), '墙')
  assert.equal(typeLabel('IFCSLAB'), '楼板')
  assert.equal(typeLabel('IFCUNKNOWNTHING'), 'IFCUNKNOWNTHING')
  assert.equal(typeLabel(''), '未知类型')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatElapsed(0.4), '<1 ms')
  assert.equal(formatElapsed(12.6), '13 ms')
})

test('bytesToBase64：与 Buffer 的 base64 一致（拖拽打开走这条）', () => {
  const bytes = new Uint8Array([0, 1, 2, 253, 254, 255])
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'))
  assert.equal(bytesToBase64(new Uint8Array()), '')
})
