/**
 * 结果聚合 × 构件级细分：表格 / 内力图仍按**构件**展示，不能因中间段丢端力。
 *
 * 现有聚合（`summarizeMemberForces` / `componentExtremes`）本来就遍历
 * `memberToElements` 的全部单元取绝对值最大，而不是只取首末单元——本组用例
 * 把它钉住：
 *  - 构件 j 端（末段 j）的端力必须出现在构件摘要里；
 *  - 跨内更大（中间段）的内力也不能被首段盖掉；
 *  - 结果表按分量给出的 `elementId` / `end` 要能指到真正取到极值的那一段。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { componentExtremes } from '../results-components.js'
import { summarizeMemberForces } from '../tables.js'

/** 造一张 CSR 端力表：`[{elementId, values}]` → 表对象。 */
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
    bases.push('local')
    types.push('frame3d')
  }
  return { values, offsets, elementIds, bases, types }
}

/** 局部 12 元组：i 端 0–5、j 端 6–11；这里只关心 Mz（下标 5 / 11）。 */
function tuple(extra = {}) {
  const values = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  if (extra.iMz !== undefined) values[5] = extra.iMz
  if (extra.jMz !== undefined) values[11] = extra.jMz
  if (extra.jMy !== undefined) values[10] = extra.jMy
  return values
}

test('构件摘要：j 端（末段 j）端力参与取大，不被首段盖掉', () => {
  const localEndForces = endForceTable([
    { elementId: 101, values: tuple({ iMz: 100, jMz: -50 }) },
    { elementId: 102, values: tuple({ iMz: -80, jMz: 60 }) },
    { elementId: 103, values: tuple({ iMz: 40, jMz: -900 }) },
  ])
  const memberToElements = new Map([[1, [101, 102, 103]]])
  const summary = summarizeMemberForces(localEndForces, memberToElements, 1)
  assert.ok(summary !== undefined && !('problem' in summary))
  assert.equal(summary.Mz, 900, '末段 j 端的 900 必须是构件 Mz 包络')
})

test('构件摘要：中间段跨内极值也参与包络（不只看首末段）', () => {
  const localEndForces = endForceTable([
    { elementId: 101, values: tuple({ iMz: 100, jMz: -50 }) },
    { elementId: 102, values: tuple({ iMz: -80, jMz: 5000 }) },
    { elementId: 103, values: tuple({ iMz: 40, jMz: -900 }) },
  ])
  const memberToElements = new Map([[1, [101, 102, 103]]])
  const summary = summarizeMemberForces(localEndForces, memberToElements, 1)
  assert.ok(summary !== undefined && !('problem' in summary))
  assert.equal(summary.Mz, 5000, '跨内更大时必须取中间段的 5000')
})

test('按分量取极值：memberId 归到构件，elementId/end 指到真正取极值的段', () => {
  const caseResult = {
    localEndForces: endForceTable([
      { elementId: 101, values: tuple({ iMz: 100, jMz: -50 }) },
      { elementId: 102, values: tuple({ iMz: -80, jMz: 60 }) },
      // 末段 j 端的 My 最大：应为该构件 My 的极值来源。
      { elementId: 103, values: tuple({ iMz: 40, jMz: -900, jMy: 8000 }) },
    ]),
  }
  const memberToElements = new Map([[1, [101, 102, 103]]])

  const mzRows = componentExtremes(caseResult, memberToElements, 'M_z')
  assert.equal(mzRows.length, 1)
  assert.equal(mzRows[0].memberId, 1)
  assert.equal(mzRows[0].elementId, 103, 'Mz 极值来自末段')
  assert.equal(mzRows[0].end, 'j')

  const myRows = componentExtremes(caseResult, memberToElements, 'M_y')
  assert.equal(myRows.length, 1)
  assert.equal(myRows[0].elementId, 103)
  assert.equal(myRows[0].end, 'j')
  assert.equal(Math.abs(myRows[0].value), 8000)
})

test('单段构件（segments=1）聚合结果不变：映射里只有一个单元', () => {
  const localEndForces = endForceTable([
    { elementId: 101, values: tuple({ iMz: 100, jMz: -900 }) },
  ])
  const memberToElements = new Map([[1, [101]]])
  const summary = summarizeMemberForces(localEndForces, memberToElements, 1)
  assert.ok(summary !== undefined && !('problem' in summary))
  assert.equal(summary.Mz, 900)
})
