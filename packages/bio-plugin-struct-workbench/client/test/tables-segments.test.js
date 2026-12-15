/**
 * 结果聚合 × 构件级细分：表格 / 内力图仍按**构件**展示，不能因中间段丢端力。
 *
 * 现有聚合（`componentExtremes`）本来就遍历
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

/** 局部 12 元组：i 端 0–5、j 端 6–11；这里只关心 Mw（下标 5 / 11）与 Mv（下标 4 / 10）。 */
function tuple(extra = {}) {
  const values = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  if (extra.iMw !== undefined) values[5] = extra.iMw
  if (extra.jMw !== undefined) values[11] = extra.jMw
  if (extra.jMv !== undefined) values[10] = extra.jMv
  return values
}

test('构件摘要：j 端（末段 j）端力参与取大，不被首段盖掉', () => {
  const localEndForces = endForceTable([
    { elementId: 101, values: tuple({ iMw: 100, jMw: -50 }) },
    { elementId: 102, values: tuple({ iMw: -80, jMw: 60 }) },
    { elementId: 103, values: tuple({ iMw: 40, jMw: -900 }) },
  ])
  const summary = summarizeMemberForces(localEndForces, new Map([[1, [101, 102, 103]]]), 1)
  assert.ok(summary !== undefined && !('problem' in summary))
  assert.equal(summary.Mw, 900, '末段 j 端的 900 必须是构件 Mw 包络')
})

test('构件摘要：中间段跨内极值也参与包络（不只看首末段）', () => {
  const localEndForces = endForceTable([
    { elementId: 101, values: tuple({ iMw: 100, jMw: -50 }) },
    { elementId: 102, values: tuple({ iMw: -80, jMw: 5000 }) },
    { elementId: 103, values: tuple({ iMw: 40, jMw: -900 }) },
  ])
  const summary = summarizeMemberForces(localEndForces, new Map([[1, [101, 102, 103]]]), 1)
  assert.ok(summary !== undefined && !('problem' in summary))
  assert.equal(summary.Mw, 5000, '跨内更大时必须取中间段的 5000')
})

test('按分量取极值：memberId 归到构件，elementId/end 指到真正取极值的段', () => {
  const caseResult = {
    localEndForces: endForceTable([
      { elementId: 101, values: tuple({ iMw: 100, jMw: -50 }) },
      { elementId: 102, values: tuple({ iMw: -80, jMw: 60 }) },
      // 末段 j 端的 Mv 最大：应为该构件 Mv 的极值来源。
      { elementId: 103, values: tuple({ iMw: 40, jMw: -900, jMv: 8000 }) },
    ]),
  }
  const memberToElements = new Map([[1, [101, 102, 103]]])

  const mwRows = componentExtremes(caseResult, memberToElements, 'M_w')
  assert.equal(mwRows.length, 1)
  assert.equal(mwRows[0].memberId, 1)
  assert.equal(mwRows[0].elementId, 103, 'Mw 极值来自末段')
  assert.equal(mwRows[0].end, 'j')

  const mvRows = componentExtremes(caseResult, memberToElements, 'M_v')
  assert.equal(mvRows.length, 1)
  assert.equal(mvRows[0].elementId, 103)
  assert.equal(mvRows[0].end, 'j')
  assert.equal(Math.abs(mvRows[0].value), 8000)
})
