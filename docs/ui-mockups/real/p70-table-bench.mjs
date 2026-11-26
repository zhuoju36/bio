/**
 * p70 表格构建/排序微基准：脱离浏览器，直接量三个热点函数。
 *
 * 说明：这个脚本**不是** p70 验收的主口径（主口径是 `p70-acceptance.mjs`
 * 的真机点击）。它用来在 Node 里稳定复现"29,400 行结果表每次重绘要重扫一遍"
 * 的代价，以及缓存前后的对照——浏览器里的 rAF 会混入渲染/面板重绘，单看总
 * 时间无法把表格数据层摘出来。
 *
 * 用法：
 *   node docs/ui-mockups/real/p70-table-bench.mjs
 *
 * 输出三张表各 5 次构建耗时（第一次含 JIT，后几次是稳态）：
 *  - 分量结果表 M_z（29,400 行：3 工况 × 9800 构件）
 *  - 分量结果表位移（每工况 1 行）
 *  - 荷载表（2,450 行，按构件 id 反查 9,800 根的旧热点）
 */
import { buildComponentResultTable, buildLoadTable } from '../../../packages/bio-plugin-struct-workbench/client/tables.js'

const MEMBERS = 9800
const CASES = 3
const elements = []
const values = []
const memberToElements = new Map()
for (let index = 1; index <= MEMBERS; index += 1) {
  elements.push(1000 + index)
  values.push(-90000, 17900, 0, 0, 0, 48190 + index, 90000, -17900, 0, 0, 0, -48190 - index)
  memberToElements.set(index, [1000 + index])
}
const offsets = elements.map((_, index) => index * 12)
offsets.push(elements.length * 12)
const localEndForces = {
  values,
  offsets,
  elementIds: elements,
  bases: elements.map(() => 'local'),
  types: elements.map(() => 'frame3d'),
}
const cases = {}
for (const name of ['恒载', '活载', '基本组合']) {
  cases[name] = { displacements: [0.1, 0.2], reactions: [1, 2], localEndForces }
}
const view = {
  run: { dofs: 6, result: { cases } },
  memberToElements,
  stale: false,
}

for (const component of ['M_z', 'displacement']) {
  const times = []
  let rowCount = 0
  for (let round = 0; round < 5; round += 1) {
    const started = performance.now()
    const table = buildComponentResultTable(view, component)
    times.push(performance.now() - started)
    rowCount = table.rowCount
  }
  console.log(
    `分量结果表 ${component}：${rowCount} 行；构建耗时（ms）= ` +
      times.map((time) => time.toFixed(1)).join(' / '),
  )
}

const members = []
for (let index = 1; index <= MEMBERS; index += 1) members.push({ id: index, kind: 'frame', name: `M${index}` })
const patterns = []
for (let pattern = 0; pattern < 2; pattern += 1) {
  const loads = []
  for (let index = 1; index <= 1225; index += 1) {
    loads.push({ kind: 'point', member: index, value: -1000 })
  }
  patterns.push({ id: 10 + pattern, name: `P${pattern}`, kind: 'dead', loads })
}
const document = { members, patterns, sections: [], materials: [] }
const loadTimes = []
let loadRows = 0
for (let round = 0; round < 5; round += 1) {
  const started = performance.now()
  const table = buildLoadTable({ document })
  loadTimes.push(performance.now() - started)
  loadRows = table.rowCount
}
console.log(
  `荷载表：${loadRows} 行；构建耗时（ms）= ` +
    loadTimes.map((time) => time.toFixed(1)).join(' / '),
)
