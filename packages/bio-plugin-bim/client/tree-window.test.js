/**
 * 模型树虚拟化窗口的纯逻辑单测。
 *
 * 覆盖任务要求的三个口径：可见窗口计算、滚动偏移映射、搜索后的行数；
 * 另外用 24k 行规模断言"DOM 行数与总行数无关"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildSpatialIndex, flattenTree } from '@building-in-one/bio-bim-view'
import { sampleTree } from './test-support.js'
import {
  TREE_OVERSCAN,
  TREE_ROW_HEIGHT,
  clampTreeScrollTop,
  computeTreeWindow,
  firstVisibleTreeRow,
  treeRowOffset,
  treeScrollTopForRow,
} from './tree-window.js'

test('computeTreeWindow：只渲染可视区 + 上下缓冲，偏移用内容坐标系', () => {
  const window = computeTreeWindow({
    scrollTop: 100 * TREE_ROW_HEIGHT,
    viewportHeight: 10 * TREE_ROW_HEIGHT,
    totalRows: 24807,
    overscan: TREE_OVERSCAN,
  })
  assert.equal(window.visibleStart, 100)
  assert.equal(window.visibleEnd, 110)
  assert.equal(window.start, 100 - TREE_OVERSCAN)
  assert.equal(window.end, 110 + TREE_OVERSCAN)
  assert.equal(window.offsetY, window.start * TREE_ROW_HEIGHT)
  assert.equal(window.totalHeight, 24807 * TREE_ROW_HEIGHT)
  assert.ok(window.end - window.start <= 200, '任意滚动位置的 DOM 行数都应远小于总行数')
})

test('computeTreeWindow：滚到末尾时窗口被钳在总行数内', () => {
  const window = computeTreeWindow({
    scrollTop: 24800 * TREE_ROW_HEIGHT,
    viewportHeight: 10 * TREE_ROW_HEIGHT,
    totalRows: 24807,
  })
  assert.equal(window.visibleStart, 24800)
  assert.equal(window.visibleEnd, 24807, '视口超出内容末尾时钳到总行数')
  assert.equal(window.end, 24807)
  assert.equal(window.start, 24800 - TREE_OVERSCAN)

  // scrollTop 超过内容高度（例如折叠后浏览器还没来得及钳）：落到最后一行。
  const beyond = computeTreeWindow({
    scrollTop: 999999,
    viewportHeight: 10 * TREE_ROW_HEIGHT,
    totalRows: 24807,
  })
  assert.equal(beyond.visibleStart, 24806)
})

test('computeTreeWindow：空树 / 视口为 0 的边界', () => {
  assert.deepEqual(
    computeTreeWindow({ scrollTop: 100, viewportHeight: 300, totalRows: 0 }),
    {
      start: 0,
      end: 0,
      rowHeight: TREE_ROW_HEIGHT,
      offsetY: 0,
      totalHeight: 0,
      visibleStart: 0,
      visibleEnd: 0,
    },
  )
  // 视口高度 0（假 DOM 没布局）也要至少渲染 1 行，避免面板整块空白。
  const zero = computeTreeWindow({ scrollTop: 0, viewportHeight: 0, totalRows: 5, overscan: 0 })
  assert.equal(zero.visibleEnd, 1)
  assert.equal(zero.end, 1)

  // 负数/NaN 输入不应产生负数窗口。
  const dirty = computeTreeWindow({ scrollTop: -50, viewportHeight: Number.NaN, totalRows: 5 })
  assert.equal(dirty.start, 0)
  assert.ok(dirty.end >= 1)
})

test('滚动偏移映射：scrollTop ↔ 行号互逆，滚动到指定行不越界', () => {
  assert.equal(firstVisibleTreeRow(0), 0)
  assert.equal(firstVisibleTreeRow(TREE_ROW_HEIGHT * 77 + 5), 77)
  assert.equal(firstVisibleTreeRow(-10), 0)
  assert.equal(firstVisibleTreeRow(TREE_ROW_HEIGHT * 99999, TREE_ROW_HEIGHT, 100), 99)

  assert.equal(treeRowOffset(0), 0)
  assert.equal(treeRowOffset(77), 77 * TREE_ROW_HEIGHT)
  assert.equal(treeRowOffset(99999, TREE_ROW_HEIGHT, 100), 99 * TREE_ROW_HEIGHT)

  // 目标行已在视口内：不产生滚动跳动。
  const visible = { viewportHeight: 10 * TREE_ROW_HEIGHT, totalRows: 1000, scrollTop: 50 * TREE_ROW_HEIGHT }
  assert.equal(treeScrollTopForRow(53, visible), 50 * TREE_ROW_HEIGHT)
  // 目标行在视口外：滚到它所在的位置。
  assert.equal(treeScrollTopForRow(500, visible), 500 * TREE_ROW_HEIGHT)
  // 最后几行：不允许超过最大可滚动距离。
  assert.equal(treeScrollTopForRow(999, visible), 1000 * TREE_ROW_HEIGHT - 10 * TREE_ROW_HEIGHT)
})

test('clampTreeScrollTop：内容变短（搜索/折叠）时回拉到合法范围', () => {
  assert.equal(
    clampTreeScrollTop(10_000, {
      rowHeight: TREE_ROW_HEIGHT,
      viewportHeight: 5 * TREE_ROW_HEIGHT,
      totalRows: 10,
    }),
    5 * TREE_ROW_HEIGHT,
  )
  assert.equal(clampTreeScrollTop(-5, { totalRows: 10, viewportHeight: 100 }), 0)
})

test('搜索后的行数：命中节点 + 祖先路径，且与纯逻辑窗口口径一致', () => {
  const tree = sampleTree()
  const index = buildSpatialIndex(tree)
  const allRows = flattenTree(tree, index, {})
  assert.equal(allRows.length, 7, '默认展开：项目/场地/建筑/两层/两构件')

  const filtered = flattenTree(tree, index, { query: 'column' })
  assert.deepEqual(
    filtered.map((row) => row.label),
    ['Minimal IFC4', 'Site', 'Building', 'Level 2', 'Column 01'],
  )
  const window = computeTreeWindow({ scrollTop: 0, viewportHeight: 320, totalRows: filtered.length })
  assert.equal(window.start, 0)
  assert.equal(window.end, filtered.length, '小结果集必须全部落在窗口内')
})

test('24k 行规模：窗口高度/行数保持常量级', () => {
  const rows = 24807
  for (const scrollTop of [0, 1000, 200_000, rows * TREE_ROW_HEIGHT]) {
    const window = computeTreeWindow({
      scrollTop,
      viewportHeight: 900,
      totalRows: rows,
      overscan: TREE_OVERSCAN,
    })
    const rendered = window.end - window.start
    assert.ok(rendered > 0)
    assert.ok(rendered <= 60, `900px 面板应只渲染约 56 行，实际 ${rendered}`)
  }
})
