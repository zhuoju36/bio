import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runTimberDesign, TimberDesignError } from './design.ts'
import { defaultPreferences } from './preferences.ts'
import { fakeAnalysis, testDocument } from './test-support.ts'
import type { TimberSidecar } from './types.ts'

function state(overrides: Partial<TimberSidecar> = {}): TimberSidecar {
  return {
    formatVersion: 1,
    documentGuid: 'test-timber-doc',
    preferences: defaultPreferences(),
    groups: [],
    memberOverrides: {},
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  }
}

test('木框架算例：柱压弯、梁受弯/受剪/挠度（标准组合），构件级挠度参与控制', () => {
  const result = runTimberDesign(fakeAnalysis(), state())
  assert.equal(result.documentGuid, 'test-timber-doc')
  assert.equal(result.inputHash, 'hash-timber-1')
  assert.equal(result.members.length, 2)
  assert.equal(result.skippedMembers.length, 0)
  assert.equal(result.summary.memberCount, 2)
  assert.equal(result.summary.combinationCount, 2)
  assert.equal(result.summary.failCount, 0)

  const column = result.members.find((member) => member.memberId === 1)
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(column !== undefined && beam !== undefined)

  // 柱：N=-300kN、Mx=40kN·m，控制项应为压弯强度（5.3.2-1）。
  assert.ok(column.governing !== null)
  assert.equal(column.governing.checkId, 'gb50005-2017.5.3.2-1')
  assert.ok(column.governing.dc > 0.5 && column.governing.dc < 0.8)
  // 柱的标准组合挠度显式跳过（柱类构件不按受弯构件 5.2.9）。
  const columnDeflection = column.memberChecks.find((entry) => entry.combination === 'C2')
  assert.ok(columnDeflection !== undefined)
  assert.equal(columnDeflection.checks[0]?.id, 'gb50005-2017.5.2.9')
  assert.equal(columnDeflection.checks[0]?.status, 'skipped')
  assert.match(columnDeflection.checks[0]?.reason ?? '', /柱类构件/)

  // 梁：6m 简支、10kN/m。挠度 5qL⁴/(384EI) ≈ 0.015815 m，控制项应为挠度。
  const beamDeflection = beam.memberChecks.find((entry) => entry.combination === 'C2')
  assert.ok(beamDeflection !== undefined)
  const defCheck = beamDeflection.checks[0]
  assert.ok(defCheck !== undefined && defCheck.id === 'gb50005-2017.5.2.9')
  assert.equal(defCheck.status, 'pass')
  const analytic = (5 * 10e3 * 6 ** 4) / (384 * 1e10 * beam.Ix)
  assert.ok(
    Math.abs((defCheck.demand ?? 0) - analytic) / analytic < 0.005,
    `挠度积分 ${defCheck.demand} 与解析 ${analytic} 偏差过大`,
  )
  assert.equal(defCheck.capacity, 6 / 250)
  assert.ok(beam.governing !== null)
  assert.equal(beam.governing.checkId, 'gb50005-2017.5.2.9')
  assert.equal(beam.governing.combination, 'C2')
  assert.ok(Math.abs(beam.governing.dc - (defCheck.demand ?? 0) / (6 / 250)) < 1e-12)

  // 梁的弯矩/抗剪判据存在（第 5.2 节）。
  const beamStationIds = new Set(
    beam.stations.flatMap((station) => station.combinations.flatMap((c) => c.checks.map((k) => k.id))),
  )
  assert.ok(beamStationIds.has('gb50005-2017.5.2.1-1'))
  assert.ok(beamStationIds.has('gb50005-2017.5.2.1-2'))
  assert.ok(beamStationIds.has('gb50005-2017.5.2.4.z'))
  // C1 是基本组合，不生成挠度判据。
  assert.equal(beam.memberChecks.some((entry) => entry.combination === 'C1'), false)
})

test('强度来源：按等级查表 4.3.1-3；短边 200mm 的 4.3.2-2 提高 10%', () => {
  const result = runTimberDesign(fakeAnalysis(), state())
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(beam !== undefined)
  assert.equal(beam.grade, 'TC17')
  assert.equal(beam.gradeGroup, 'A')
  assert.equal(beam.ft0, 10e6 * 1.1)
  assert.equal(beam.fc0, 16e6 * 1.1)
  assert.equal(beam.fm, 17e6 * 1.1)
  assert.equal(beam.fv, 1.7e6 * 1.1)
  assert.equal(beam.strengthSource.ft0, 'grade')
  assert.equal(beam.strengthSource.fm, 'grade')
  assert.match(beam.strengthBasis, /表 4\.3\.1-3/)
  assert.equal(beam.adjustments.sizeFactor, 1.1)
})

test('材料 design 显式覆盖：按字段生效并记录来源', () => {
  const document = testDocument({ materialDesign: { fm: 7000 } })
  const result = runTimberDesign(fakeAnalysis({ document }), state())
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(beam !== undefined)
  assert.equal(beam.strengthSource.fm, 'material')
  assert.equal(beam.strengthSource.ft0, 'grade')
  assert.equal(beam.strengthBase.fm, 7000 * 1000)
  assert.equal(beam.fm, 7000 * 1000 * 1.1)
  assert.match(beam.strengthBasis, /design 显式值/)
  assert.ok(beam.governing !== null && beam.governing.dc > 1, 'fm 覆盖为 7MPa 后梁的 D/C 应超限')
})

test('不适用路径：非 timber 材料、未知等级整根跳过并给出可操作原因', () => {
  assert.throws(
    () => runTimberDesign(fakeAnalysis({ document: testDocument({ materialKind: 'steel' }) }), state()),
    (error: unknown) => {
      assert.ok(error instanceof TimberDesignError)
      assert.match(error.message, /没有构件通过首版适用范围/)
      assert.match(error.message, /不是 timber/)
      return true
    },
  )
  assert.throws(
    () => runTimberDesign(fakeAnalysis({ document: testDocument({ materialGrade: 'Q355' }) }), state()),
    (error: unknown) => {
      assert.ok(error instanceof TimberDesignError)
      assert.match(error.message, /TC17/)
      return true
    },
  )
})

test('未求解 / 结果缺失 → 可操作错误；不自行求解', () => {
  assert.throws(
    () => runTimberDesign(fakeAnalysis({ run: undefined }), state()),
    (error: unknown) => error instanceof TimberDesignError && /没有可用的求解结果/.test(error.message),
  )
  assert.throws(
    () => runTimberDesign(fakeAnalysis({ derived: undefined }), state()),
    (error: unknown) => error instanceof TimberDesignError && /派不出可分析模型/.test(error.message),
  )
})

test('β≠0 或变截面显式跳过（不按矩形强算）', () => {
  const betaDoc = testDocument()
  ;(betaDoc.members[1] as { beta?: number }).beta = 0.2
  const betaResult = runTimberDesign(fakeAnalysis({ document: betaDoc }), state())
  assert.equal(betaResult.skippedMembers.some((entry) => entry.memberId === 2), true)

  const taperDoc = testDocument()
  ;(taperDoc.members[1] as { taper?: unknown }).taper = { start: 0.2, end: 0.4 }
  const taperResult = runTimberDesign(fakeAnalysis({ document: taperDoc }), state())
  assert.equal(taperResult.skippedMembers.some((entry) => entry.memberId === 2), true)
})

test('非标准组合时挠度不生成，体系限制里明确提示', () => {
  const document = testDocument()
  ;(document.loadCombinations as unknown as { name: string; kind: string; category?: string; factors: Record<string, number> }[])[1] = {
    name: 'C2',
    kind: 'linear-add',
    category: 'fundamental',
    factors: { D: 1 },
  }
  const result = runTimberDesign(fakeAnalysis({ document }), state())
  assert.equal(result.members.some((member) => member.memberChecks.length > 0), false)
  assert.ok(result.systemChecks.some((entry) => entry.id === 'gb50005-2017.5.2.9' && entry.status === 'skipped'))
})
