/**
 * P324 性能基准：10k 行 / 10k 节点的 DOM 数与交互耗时（前/后）。
 *
 * 用 bio-ui 的测试 DOM 替身（与单测同一套）在 Node 里跑，衡量的是
 * **组件自身的构建/重绘成本**——替身没有真实布局，所以浏览器里的绝对毫秒
 * 会更低/更依赖机器；DOM 节点数是确定的，可直接对比。真机 DOM 数由
 * `p324-acceptance.mjs` 在 Chromium 里再采样一次。
 *
 * 用法：仓库根目录 `node docs/ui-mockups/real/p324-bench.mjs`
 */
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Table } from '../../../packages/bio-ui/src/table.ts'
import { Tree } from '../../../packages/bio-ui/src/tree.ts'
import { StubDocument, allElements } from '../../../packages/bio-ui/src/test-dom.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(HERE, 'p324-bench.json')

const ROW_COUNT = 10_000
const NODE_COUNT = 10_000

const rows = Array.from({ length: ROW_COUNT }, (_value, index) => ({
  id: `r${index}`,
  name: `构件 ${index}`,
  force: (index * 37) % 1000,
}))
const columns = [
  { key: 'name', label: '名称', value: (row) => row.name },
  {
    key: 'force',
    label: '内力',
    value: (row) => row.force,
    numeric: true,
    unit: 'kN',
    sortValue: (row) => row.force,
  },
]
const treeNodes = [
  {
    id: 'root',
    label: '全部构件',
    children: Array.from({ length: NODE_COUNT }, (_value, index) => ({
      id: `n${index}`,
      label: `节点 ${index}`,
    })),
  },
]

const doc = () => new StubDocument()

function time(fn) {
  const start = performance.now()
  const value = fn()
  return { value, ms: Number((performance.now() - start).toFixed(2)) }
}

function tableRun(options) {
  const d = doc()
  const built = time(() =>
    Table(
      {
        columns,
        rows,
        rowKey: (row) => row.id,
        ariaLabel: '基准表',
        ...options,
      },
      { doc: d },
    ),
  )
  const handle = built.value
  d.body.append(handle.element)
  const domCount = allElements(handle.element).length
  const sortButton = allElements(handle.element).find(
    (element) => element.tagName === 'BUTTON' && element.classList.contains('bio-ui-table-sort'),
  )
  const sorted = time(() => sortButton?.dispatch('click'))
  const afterSortDom = allElements(handle.element).length
  const focused = time(() => {
    handle.focus?.('r9999')
  })
  handle.destroy()
  return {
    buildMs: built.ms,
    domCount,
    sortMs: sorted.ms,
    afterSortDom,
    focusLastMs: focused.ms,
  }
}

function treeRun(options) {
  const d = doc()
  const built = time(() =>
    Tree(
      {
        nodes: treeNodes,
        ariaLabel: '基准树',
        virtualize: true,
        rowHeight: 24,
        overscan: 6,
        fallbackViewportHeight: 320,
        ...options,
      },
      { doc: d },
    ),
  )
  const handle = built.value
  d.body.append(handle.element)
  const domCount = allElements(handle.element).length
  const focused = time(() => handle.focus('n9999'))
  handle.destroy()
  return { buildMs: built.ms, domCount, focusLastMs: focused.ms }
}

const beforeTable = tableRun({ virtualize: false })
const afterTable = tableRun({ virtualize: true, rowHeight: 26, overscan: 6 })
const beforeTree = treeRun({ virtualize: false })
const afterTree = treeRun({ virtualize: true })
// 非虚拟树用同一份数据但它只渲染展开的一层（root + 10k 子节点）。
const beforeTreeExpanded = (() => {
  const d = doc()
  const built = time(() =>
    Tree({ nodes: treeNodes, ariaLabel: '基准树', defaultExpanded: ['root'] }, { doc: d }),
  )
  const handle = built.value
  d.body.append(handle.element)
  const domCount = allElements(handle.element).length
  const focused = time(() => handle.focus('n9999'))
  handle.destroy()
  return { buildMs: built.ms, domCount, focusLastMs: focused.ms }
})()

const report = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  rows: ROW_COUNT,
  nodes: NODE_COUNT,
  table: { before: beforeTable, after: afterTable },
  tree: { before: beforeTreeExpanded, after: afterTree },
}
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`)

const pct = (before, after) =>
  before === 0 ? '—' : `${(((before - after) / before) * 100).toFixed(1)}%`
for (const [name, data] of [
  ['Table', report.table],
  ['Tree', report.tree],
]) {
  console.log(`\n${name}（${ROW_COUNT} 行 / ${NODE_COUNT} 节点）`)
  console.log(`  构建耗时  前 ${data.before.buildMs} ms → 后 ${data.after.buildMs} ms（-${pct(data.before.buildMs, data.after.buildMs)}）`)
  console.log(`  DOM 节点  前 ${data.before.domCount} → 后 ${data.after.domCount}（-${pct(data.before.domCount, data.after.domCount)}）`)
  console.log(`  focus 尾行 前 ${data.before.focusLastMs} ms → 后 ${data.after.focusLastMs} ms`)
  if (name === 'Table') {
    console.log(`  表头排序 前 ${data.before.sortMs} ms → 后 ${data.after.sortMs} ms；排序后 DOM ${data.after.afterSortDom}`)
  }
}
console.log(`\n写入 ${OUT}`)
