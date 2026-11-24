/**
 * 「结果表 → 按分量」数据层测试。
 *
 * 覆盖的**决策点**（不只是行覆盖）：
 *  - 12 元组 → 截面内力的符号换算必须与结构插件的 `sectionForcesFromTuple`
 *    逐分量一致（这里直接 import 对方的函数做对照，防止两边各写一套符号）；
 *  - 一个构件拆成多个单元时取绝对值最大的那个（不是第一个、也不是求和）；
 *  - i/j 两端取绝对值大者，行里要给出**是哪一端**；
 *  - 畸形输入逐条跳过并计数，绝不抛异常、也不把缺失显示成 0；
 *  - 位移是结点量，没有构件归属时 `memberId` 为 null，不猜一个构件。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

// 结构插件的截面内力口径（结果视图 / 视口图例的唯一口径）。这里只做**对照**：
// 两个客户端插件运行时互不依赖，测试可以读对方源码来钉住"没有另立一套符号"。
import { sectionForcesFromTuple } from '../../../bio-plugin-struct/client/loads.js'

import {
  RESULT_COMPONENTS,
  componentExtremes,
  componentExtremesReport,
  componentKind,
  componentUnitSymbol,
  isResultComponent,
  readEndForceTable,
} from '../results-components.js'
import { componentValueText } from '../tables.js'

/** 造一张 CSR 端力表：`[{elementId, values, basis?, type?}]` → 表对象。 */
function endForceTable(segments) {
  const values = []
  const offsets = [0]
  const elementIds = []
  const bases = []
  const types = []
  for (const segment of segments) {
    values.push(...segment.values)
    offsets.push(values.length)
    elementIds.push(segment.elementId)
    bases.push(segment.basis ?? 'local')
    types.push(segment.type ?? 'frame3d')
  }
  return { values, offsets, elementIds, bases, types }
}

/** 单构件单单元的工况结果。 */
function caseWith(segments, extra = {}) {
  return { localEndForces: endForceTable(segments), ...extra }
}

test('分量清单：位移在前 + 六个内力；未知值一律拒绝', () => {
  assert.deepEqual([...RESULT_COMPONENTS], ['displacement', 'N', 'V_y', 'V_z', 'T', 'M_y', 'M_z'])
  assert.equal(isResultComponent('M_z'), true)
  assert.equal(isResultComponent('MZ'), false)
  assert.equal(isResultComponent(undefined), false)
  assert.equal(componentUnitSymbol('N'), 'kN')
  assert.equal(componentUnitSymbol('M_z'), 'kN·m')
  assert.equal(componentUnitSymbol('displacement'), 'mm')
  assert.equal(componentKind('N'), 'force')
  assert.equal(componentKind('T'), 'moment')
  assert.equal(componentKind('displacement'), 'displacement')
})

test('符号换算与结构插件 sectionForcesFromTuple 逐分量一致（不另立一套）', () => {
  // 12 个互不相等的值：任何一处符号/下标写错都会与对照函数不一致。
  const tuple = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]
  const canonical = sectionForcesFromTuple(tuple)
  assert.ok(canonical, '对照函数应能解释 12 元组')
  const memberToElements = new Map([[1, [7]]])
  const caseResult = caseWith([{ elementId: 7, values: tuple }])
  // 结果表分量 id（V_y / M_z…）与截面内力口径的键（Vy / Mz…）是两套命名：
  // 后者是结构插件的 `sectionForcesFromTuple` 的键，前者带下划线（与视图
  // 标签 / Ribbon 一致）。映射写在测试里，顺带钉住这套命名。
  const CANONICAL_KEY = { N: 'N', V_y: 'Vy', V_z: 'Vz', T: 'T', M_y: 'My', M_z: 'Mz' }
  for (const component of ['N', 'V_y', 'V_z', 'T', 'M_y', 'M_z']) {
    const rows = componentExtremes(caseResult, memberToElements, component)
    assert.equal(rows.length, 1, `${component} 应有一行`)
    const row = rows[0]
    const iValue = canonical.i[CANONICAL_KEY[component]]
    const jValue = canonical.j[CANONICAL_KEY[component]]
    const expected = Math.abs(iValue) >= Math.abs(jValue) ? iValue : jValue
    assert.equal(row.value, expected, `${component} 的读数必须等于截面内力口径`)
    assert.equal(
      row.end,
      Math.abs(iValue) >= Math.abs(jValue) ? 'i' : 'j',
      `${component} 的端号必须指向取到极值的那一端`,
    )
    // 反向核对：从行的端号回算，应等于对照函数同一端的值。
    assert.equal(row.value, row.end === 'i' ? iValue : jValue)
  }
})

test('单构件单单元：取两端绝对值最大的端，并给出单元号', () => {
  // i 端 N = −(−90000) = +90000；j 端 N = +70000 → 取 i。
  const tuple = [-90000, 0, 0, 0, 0, 0, 70000, 0, 0, 0, 0, 0]
  const rows = componentExtremes(
    caseWith([{ elementId: 101, values: tuple }]),
    new Map([[1, [101]]]),
    'N',
  )
  assert.deepEqual(rows, [
    {
      component: 'N',
      memberId: 1,
      elementId: 101,
      end: 'i',
      value: 90000,
      absValue: 90000,
    },
  ])
})

test('单构件多单元：取绝对值最大的单元，不是第一个、也不是求和', () => {
  const memberToElements = new Map([[1, [101, 102, 103]]])
  const caseResult = caseWith([
    { elementId: 101, values: [-1000, 0, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 0] },
    { elementId: 102, values: [-50000, 0, 0, 0, 0, 0, 50000, 0, 0, 0, 0, 0] },
    { elementId: 103, values: [-2000, 0, 0, 0, 0, 0, 2000, 0, 0, 0, 0, 0] },
  ])
  const rows = componentExtremes(caseResult, memberToElements, 'N')
  assert.equal(rows.length, 1, '一个构件只出一行')
  assert.equal(rows[0].elementId, 102)
  assert.equal(rows[0].value, 50000)
})

test('多构件：按 absValue 降序，同值时按构件 id 稳定排序', () => {
  const memberToElements = new Map([
    [1, [101]],
    [2, [102]],
    [3, [103]],
  ])
  const caseResult = caseWith([
    { elementId: 101, values: [-1000, 0, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 0] },
    { elementId: 102, values: [-30000, 0, 0, 0, 0, 0, 30000, 0, 0, 0, 0, 0] },
    { elementId: 103, values: [-30000, 0, 0, 0, 0, 0, 30000, 0, 0, 0, 0, 0] },
  ])
  const rows = componentExtremes(caseResult, memberToElements, 'N')
  assert.deepEqual(
    rows.map((row) => row.memberId),
    [2, 3, 1],
  )
  assert.ok(rows[0].absValue >= rows[1].absValue && rows[1].absValue >= rows[2].absValue)
})

test('i/j 端取大者：i 大时给 i，j 大时给 j', () => {
  const memberToElements = new Map([[1, [101]]])
  const iBigger = caseWith([
    { elementId: 101, values: [0, 0, 0, 0, 0, 0, 0, 999, 0, 0, 0, 0] },
  ])
  assert.equal(componentExtremes(iBigger, memberToElements, 'V_y')[0].end, 'j')
  const jTuple = [0, 999, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]
  const jBigger = caseWith([{ elementId: 101, values: jTuple }])
  assert.equal(componentExtremes(jBigger, memberToElements, 'V_y')[0].end, 'i')
  assert.equal(componentExtremes(jBigger, memberToElements, 'V_y')[0].value, 999)
})

test('位移分量：按工况给平动峰值（构件/端为 null），转角不参与', () => {
  const dofs = 6
  const displacements = new Array(12).fill(0)
  displacements[1] = -0.0012 // 结点 1 · uY = 1.2 mm（最大平动）
  displacements[3] = 0.5 // 结点 1 · rX 是转角，不能当位移
  const caseResult = { displacements }
  const report = componentExtremesReport(caseResult, new Map(), 'displacement', { dofs })
  assert.equal(report.problem, null)
  assert.deepEqual(report.rows, [
    {
      component: 'displacement',
      memberId: null,
      elementId: null,
      end: null,
      value: -0.0012,
      absValue: 0.0012,
    },
  ])
  // 没有 dofs 就不猜：转角（rad）和位移（m）量纲不同，混着取最大会给出假读数。
  const noDofs = componentExtremesReport(caseResult, new Map(), 'displacement')
  assert.deepEqual(noDofs.rows, [])
  assert.match(noDofs.problem, /自由度/)
})

test('单位换算：N → kN、N·m → kN·m、m → mm（3 位有效数字 + 残差归零）', () => {
  assert.equal(componentValueText(90000, 'N'), '90')
  assert.equal(componentValueText(48190, 'M_z'), '48.2')
  assert.equal(componentValueText(-0.000075, 'displacement'), '-0.075')
  assert.equal(componentValueText(0.0012, 'displacement'), '1.2')
  // 2.9e-11 N 是求解残差：显示 0.000，不显示 2.9e-14 kN（阈值按 SI 判定）。
  assert.equal(componentValueText(2.9e-11, 'N'), '0.000')
  assert.equal(componentValueText(NaN, 'N'), 'NaN')
  assert.equal(componentValueText(Infinity, 'N'), 'Infinity')
  assert.equal(componentValueText(undefined, 'N'), '—')
})

test('缺数据：不给 0，返回空数组 + 明确原因（不抛）', () => {
  const map = new Map([[1, [101]]])
  const noEndForces = componentExtremesReport({}, map, 'N')
  assert.deepEqual(noEndForces.rows, [])
  assert.match(noEndForces.problem, /localEndForces/)

  const noMap = componentExtremesReport(
    caseWith([{ elementId: 101, values: new Array(12).fill(0) }]),
    undefined,
    'N',
  )
  assert.deepEqual(noMap.rows, [])
  assert.match(noMap.problem, /memberToElements/)

  const badMap = componentExtremesReport(
    caseWith([{ elementId: 101, values: new Array(12).fill(0) }]),
    [[1, [101]]],
    'N',
  )
  assert.deepEqual(badMap.rows, [])
  assert.match(badMap.problem, /Map/)

  const unknown = componentExtremesReport({}, map, 'Q')
  assert.deepEqual(unknown.rows, [])
  assert.match(unknown.problem, /未知结果分量/)

  const nullCase = componentExtremesReport(null, map, 'N')
  assert.deepEqual(nullCase.rows, [])
  assert.match(nullCase.problem, /没有结果数据/)
})

test('畸形端力：长度不足 / 非有限值 / 映射缺单元 → 跳过并计数，不抛', () => {
  const memberToElements = new Map([
    [1, [101]],
    [2, [102]],
    [3, [999]], // 映射有、端力表里没有这个单元
  ])
  const caseResult = caseWith([
    // 101：正常
    { elementId: 101, values: [-1000, 0, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 0] },
    // 102：只有 11 个数（长度不足）
    { elementId: 102, values: new Array(11).fill(0) },
  ])
  const report = componentExtremesReport(caseResult, memberToElements, 'N')
  assert.equal(report.rows.length, 1)
  assert.equal(report.rows[0].memberId, 1)
  assert.equal(report.problem, null)
  assert.equal(report.skipped, 2, '长度不足的段 + 映射里不存在的单元各计一次')

  // 非有限值：整表口径不可信 → 不给任何行（不把 NaN 洗成 0）。
  const nonFinite = caseWith([
    { elementId: 101, values: [NaN, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  ])
  const nonFiniteReport = componentExtremesReport(nonFinite, new Map([[1, [101]]]), 'N')
  assert.deepEqual(nonFiniteReport.rows, [])
  assert.match(nonFiniteReport.problem, /非有限值/)
})

test('口径/类型不认识（shell4 全局分量）的段跳过，不影响其它构件', () => {
  const memberToElements = new Map([
    [1, [101]],
    [2, [102]],
  ])
  const caseResult = caseWith([
    { elementId: 101, values: [-1000, 0, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 0] },
    { elementId: 102, values: new Array(12).fill(5000), type: 'shell4' },
  ])
  const report = componentExtremesReport(caseResult, memberToElements, 'N')
  assert.deepEqual(
    report.rows.map((row) => row.memberId),
    [1],
  )
  assert.equal(report.skipped, 1)
})

test('readEndForceTable 仍从 tables.js 可导入（re-export 不打断老调用方）', () => {
  const table = readEndForceTable(endForceTable([{ elementId: 101, values: new Array(12).fill(1) }]))
  assert.equal(table.segments.length, 1)
  assert.equal(readEndForceTable({}), undefined)
})
