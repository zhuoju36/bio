import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createVirtualList } from '../virtual-list.js'
import { collectElements, createStubDocument } from './dom-stub.js'

/** 视口 260px / 行高 26px = 10 行 + 上下各 6 行缓冲。 */
const VIEWPORT = 260
const ROW_HEIGHT = 26
const OVERSCAN = 6

/**
 * 造一个带视口的替身 scrollHost 与虚拟列表。
 *
 * `renderRow` 模拟真实渲染器：收到 `reuse` 就改内容并返回同一个节点
 * （表格/模型树都用这个写法），这样"同一 DOM 节点的 data-index 变化"
 * 才可断言。
 */
function createHarness(options = {}) {
  const document = createStubDocument({ clientHeight: options.viewport ?? VIEWPORT })
  const host = document.createElement('div')
  host.clientHeight = options.viewport ?? VIEWPORT

  let created = 0
  let rendered = 0
  const renderRow = (index, reuse) => {
    rendered += 1
    if (reuse !== undefined) {
      reuse.textContent = `row ${String(index)}`
      return reuse
    }
    created += 1
    const element = document.createElement('div')
    element.textContent = `row ${String(index)}`
    return element
  }

  const list = createVirtualList({
    scrollHost: host,
    rowHeight: ROW_HEIGHT,
    overscan: OVERSCAN,
    renderRow,
  })
  return {
    document,
    host,
    list,
    created: () => created,
    rendered: () => rendered,
    rows: () => collectElements(host, (element) => element.dataset.index !== undefined),
  }
}

/** 设置 scrollTop 并派发 scroll（真实 DOM 里由浏览器派发）。 */
function scrollTo(host, scrollTop) {
  host.scrollTop = scrollTop
  host.dispatch('scroll')
}

test('虚拟列表：10 万行只渲染可见行 + 上下缓冲', () => {
  const harness = createHarness()
  harness.list.setCount(100000)

  const atTop = harness.rows()
  // 顶部没有"上面"的缓冲行：10 个可见 + 6 个下方缓冲。
  assert.equal(atTop.length, 10 + OVERSCAN)
  assert.equal(atTop[0].dataset.index, '0')
  assert.equal(atTop[atTop.length - 1].dataset.index, String(10 + OVERSCAN - 1))
  assert.equal(harness.host.style.height, undefined, '占位高度在内容层，不在 scrollHost 上')

  // 滚到中间：10 个可见 + 上下各 6 个缓冲 = 22 行，与 10 万行无关。
  scrollTo(harness.host, 50 * ROW_HEIGHT)
  const inMiddle = harness.rows()
  assert.equal(inMiddle.length, 10 + OVERSCAN * 2)
  assert.equal(inMiddle[0].dataset.index, String(50 - OVERSCAN))
  assert.equal(inMiddle[inMiddle.length - 1].dataset.index, String(50 + 10 + OVERSCAN - 1))
})

test('虚拟列表：visibleRange 是纯视口区间（不含 overscan）', () => {
  const harness = createHarness()
  harness.list.setCount(100000)
  assert.deepEqual(harness.list.visibleRange, { start: 0, end: 10 })

  scrollTo(harness.host, 50 * ROW_HEIGHT)
  assert.deepEqual(harness.list.visibleRange, { start: 50, end: 60 })
})

test('虚拟列表：滚动时复用行元素——同一 DOM 节点的 data-index 变了', () => {
  const harness = createHarness()
  harness.list.setCount(100000)
  scrollTo(harness.host, 50 * ROW_HEIGHT)

  const nodeAt = (index) =>
    harness.rows().find((element) => element.dataset.index === String(index))
  const before = nodeAt(50 - OVERSCAN)
  assert.ok(before, '缓冲首行应存在')
  const createdBefore = harness.created()

  // 向下滚一行：窗口整体平移 1，最上面的行被回收去显示新进入底部的行。
  scrollTo(harness.host, 51 * ROW_HEIGHT)
  const recycled = nodeAt(50 + 10 + OVERSCAN)
  assert.ok(recycled, '新进入底部缓冲的行应存在')
  assert.equal(recycled, before, '回收的是同一个 DOM 节点（不是重建）')
  assert.equal(recycled.dataset.index, String(50 + 10 + OVERSCAN))
  assert.equal(harness.created(), createdBefore, '平移一行不应新建行元素')
})

test('虚拟列表：setCount 缩小后窗口不越界、scrollTop 被夹回', () => {
  const harness = createHarness()
  harness.list.setCount(100000)
  scrollTo(harness.host, 5000 * ROW_HEIGHT)

  harness.list.setCount(7)
  assert.equal(harness.host.scrollTop, 0, '内容不足一屏时 scrollTop 必须是 0')
  assert.ok(harness.list.visibleRange.start >= 0)
  assert.ok(harness.list.visibleRange.end <= 7)
  for (const row of harness.rows()) {
    assert.ok(Number(row.dataset.index) < 7, `data-index ${row.dataset.index} 越界`)
  }
  assert.equal(harness.rows().length, 7)
})

test('虚拟列表：destroy 后滚动不再触发渲染', () => {
  const harness = createHarness()
  harness.list.setCount(1000)
  scrollTo(harness.host, 10 * ROW_HEIGHT)
  const before = harness.rendered()

  harness.list.destroy()
  assert.equal(
    collectElements(harness.host, (element) => element.dataset.index !== undefined).length,
    0,
    'destroy 应移除自己创建的行',
  )
  scrollTo(harness.host, 20 * ROW_HEIGHT)
  assert.equal(harness.rendered(), before, '解绑监听后滚动不得再渲染')
})

test('虚拟列表：setRowHeight 重新算窗口并撑开占位高度', () => {
  const harness = createHarness()
  harness.list.setCount(1000)
  harness.list.setRowHeight(40)

  // 260 / 40 = 6.5 → 7 个可见行 + 6 个缓冲。
  assert.deepEqual(harness.list.visibleRange, { start: 0, end: 7 })
  assert.equal(harness.rows().length, 7 + OVERSCAN)
  const content = harness.host.childNodes[0]
  assert.equal(content.style.height, `${1000 * 40}px`)
})

test('虚拟列表（overlay）：行 top 是内容绝对坐标，滚动后行不会被画到内容顶部', () => {
  const harness = createHarness()
  harness.list.setCount(1000)
  scrollTo(harness.host, 500 * ROW_HEIGHT)

  const rows = harness.rows()
  const first = rows[0]
  assert.equal(first.dataset.index, String(500 - OVERSCAN))
  // content 的高度是 count × 行高，行必须落在同一个内容坐标系里；相对
  // renderStart 定位会让窗口起点一过 overscan，整屏行都跑到内容顶部。
  assert.equal(
    first.style.top,
    `${(500 - OVERSCAN) * ROW_HEIGHT}px`,
    '首行 top = index × 行高（不是相对渲染窗口）',
  )
  const target = rows.find((element) => element.dataset.index === '500')
  assert.ok(target, '目标行应被渲染')
  assert.equal(target.style.top, `${500 * ROW_HEIGHT}px`)
  // 浏览器把与 scrollTop 同坐标的行放在视口顶部——两者相差不到一行。
  assert.ok(Math.abs(500 * ROW_HEIGHT - harness.host.scrollTop) < ROW_HEIGHT)
})

test('虚拟列表：scrollToIndex 把目标行滚进视口', () => {
  const harness = createHarness()
  harness.list.setCount(1000)
  harness.list.scrollToIndex(500)

  assert.equal(harness.host.scrollTop, 500 * ROW_HEIGHT)
  assert.equal(harness.list.visibleRange.start, 500)
  assert.ok(
    harness.rows().some((element) => element.dataset.index === '500'),
    '目标行必须被渲染',
  )
})

test('虚拟列表：refresh 强制重取内容但仍复用行节点', () => {
  const harness = createHarness()
  harness.list.setCount(100)
  const before = harness.rows()[0]
  const createdBefore = harness.created()

  harness.list.refresh()
  assert.equal(harness.created(), createdBefore, 'refresh 不应新建行元素')
  assert.equal(harness.rows()[0], before, '行节点仍是同一个')
})

test('虚拟列表：rows 布局用上下占位行撑开原生表格，可见行夹在中间', () => {
  const document = createStubDocument({ clientHeight: VIEWPORT })
  const host = document.createElement('div')
  host.clientHeight = VIEWPORT
  const table = document.createElement('table')
  const tbody = document.createElement('tbody')
  table.append(tbody)
  host.append(table)

  const makeSpacer = () => {
    const row = document.createElement('tr')
    const cell = document.createElement('td')
    cell.setAttribute('colspan', '3')
    row.append(cell)
    return {
      element: row,
      setHeight(height) {
        row.style.height = `${height}px`
        cell.style.height = `${height}px`
      },
    }
  }

  let created = 0
  const list = createVirtualList({
    scrollHost: host,
    rowHeight: ROW_HEIGHT,
    overscan: OVERSCAN,
    layout: 'rows',
    rowParent: tbody,
    createSpacer: makeSpacer,
    renderRow(index, reuse) {
      const row = reuse ?? (created += 1, document.createElement('tr'))
      row.dataset.kind = 'data'
      row.textContent = `row ${String(index)}`
      return row
    },
  })
  list.setCount(200)

  const children = tbody.children
  assert.equal(children[0].style.height, '0px', '顶部占位 = start × rowHeight')
  assert.equal(
    children[children.length - 1].style.height,
    `${(200 - 16) * ROW_HEIGHT}px`,
    '底部占位 = (count - end) × rowHeight',
  )

  scrollTo(host, 50 * ROW_HEIGHT)
  const dataRows = collectElements(tbody, (element) => element.dataset.index !== undefined)
  assert.equal(dataRows.length, 10 + OVERSCAN * 2)
  assert.equal(dataRows[0].dataset.index, String(50 - OVERSCAN))
  // 初始 16 行 + 跳转后多出的 6 行；其余 16 个节点是回收复用的。
  assert.equal(created, 16 + 6)
  list.destroy()
})
