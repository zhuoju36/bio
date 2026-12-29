import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runTimberDesign, TimberDesignError } from './design.ts'
import { defaultPreferences } from './preferences.ts'
import {
  fakeAnalysis,
  testAmplitudeEnvelopeRun,
  testDerived,
  testDocument,
  testDocumentWithEnvelope,
  testEnvelopeRun,
  testRun,
} from './test-support.ts'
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

test('按需组合：result() 只含工况时，验算读取 resultWithCombinations 的临时视图', () => {
  const port = {
    ...fakeAnalysis({ run: undefined }),
    resultWithCombinations: () => testRun(),
  }
  const result = runTimberDesign(port, state())
  assert.ok(result.members.length > 0, '组合按需物化后验算仍有构件结果')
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


/* ─────────── ADR-0076：含反应谱的包络组合（真实 S±R，只对 S 做静力采样） ─────────── */

const ZERO_BEAM = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const
/** 非平衡 RSA 幅值：只在 i 端有剪力、j 端为 0；只有拆出 S 后才能闭合采样。 */
const NON_EQUILIBRIUM_AMPLITUDE_COLUMN = [0, 5e3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const
/** S（COLUMN）为 N=−300 kN、Mx=40 kN·m；幅值 N=100 kN、Mx=10 kN·m。 */
const CORNER_AMPLITUDE_COLUMN = [100e3, 0, 0, 0, 0, 10e3, 100e3, 0, 0, 0, 0, 10e3] as const

test('包络组合（真实 S±R）：静力均值 S 通过闭合采样，不把非平衡 min/max 当静力状态', () => {
  const result = runTimberDesign(
    fakeAnalysis({
      document: testDocumentWithEnvelope(),
      run: testAmplitudeEnvelopeRun({
        amplitude: { column: NON_EQUILIBRIUM_AMPLITUDE_COLUMN, beam: ZERO_BEAM },
      }),
    }),
    state(),
  )
  assert.deepEqual([...result.combinations].sort(), ['C1', 'C2', 'E1'])
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  const envelope = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'E1',
  )
  assert.ok(envelope !== undefined, 'S 是平衡静力状态，包络组合应产出验算结果')
  assert.equal(envelope.combinationKind, 'envelope')
  assert.ok(envelope.checks.length > 0)
  assert.notEqual(envelope.dc, null, '不应因 min/max 端力不闭合而整条跳过')
  assert.ok(result.notes.some((note) => note.includes('包络组合（ADR-0075）')))
})

test('包络组合控制角点：N 取 S_N±R_N，弯矩取 |S_M|+R_M', () => {
  const result = runTimberDesign(
    fakeAnalysis({
      document: testDocumentWithEnvelope(),
      run: testAmplitudeEnvelopeRun({
        amplitude: { column: CORNER_AMPLITUDE_COLUMN, beam: ZERO_BEAM },
      }),
    }),
    state(),
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  const envelope = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'E1',
  )
  assert.ok(envelope !== undefined)
  // 压弯强度 5.3.2-1 的 inputs 是 N（受压为正）与 M。
  // min 角点 Nc=300+100=400 kN、M=|40|+10=50 kN·m（旧 min/max 支在这一 N 上只有 30）。
  const strength = envelope.checks.filter((check) => check.id === 'gb50005-2017.5.3.2-1')
  assert.ok(strength.length > 0)
  assert.ok(
    strength.some((check) => check.inputs['N'] === 400e3),
    'min 角点 N=S_N−R_N（受压 400 kN）必须被验算',
  )
  for (const check of strength) {
    assert.equal(check.inputs['M'], 50e3)
  }
  const check = strength[0]!
  const meta = check.inputs['envelope'] as
    | { readonly governingBranch?: string; readonly branches?: readonly { readonly branch: string }[] }
    | undefined
  assert.deepEqual(meta?.branches?.map((branch) => branch.branch), ['min', 'max'])
  assert.equal(meta?.governingBranch, check.envelopeBranch)
})

test('包络组合的标准组合挠度：包络下 R 的跨内分布未知，显式 skipped 并给原因', () => {
  const result = runTimberDesign(
    fakeAnalysis({
      document: testDocumentWithEnvelope('characteristic'),
      run: testAmplitudeEnvelopeRun({
        amplitude: { column: NON_EQUILIBRIUM_AMPLITUDE_COLUMN, beam: ZERO_BEAM },
      }),
    }),
    state(),
  )
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(beam !== undefined)
  const normalC2 = beam.memberChecks.find((entry) => entry.combination === 'C2')
  const envelope = beam.memberChecks.find((entry) => entry.combination === 'E1')
  assert.ok(normalC2 !== undefined && envelope !== undefined)
  assert.equal(normalC2.combinationKind, 'static')
  assert.equal(normalC2.checks[0]?.envelopeBranch, undefined)
  assert.equal(envelope.combinationKind, 'envelope')
  const check = envelope.checks[0]
  assert.ok(check !== undefined)
  assert.equal(check.id, 'gb50005-2017.5.2.9')
  assert.equal(check.status, 'skipped', '包络组合挠度必须显式跳过，不按非平衡分支积分')
  assert.match(check.reason ?? '', /包络/)
  assert.match(check.reason ?? '', /跳过/)
})

test('包络组合缺支端力：整条组合显式跳过并给原因，不补零、不拿另一支顶替', () => {
  const result = runTimberDesign(
    fakeAnalysis({ document: testDocumentWithEnvelope(), run: testEnvelopeRun({ min: null }) }),
    state(),
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.ok(
    column.warnings.some(
      (warning) => warning.includes('组合 E1（min 支）') && warning.includes('缺少局部端力'),
    ),
  )
  const all = column.stations.flatMap((station) => station.combinations)
  assert.equal(all.some((combination) => combination.combination === 'E1'), false)
  assert.equal(column.memberChecks.some((entry) => entry.combination === 'E1'), false)
  assert.ok(all.some((combination) => combination.combination === 'C1'))
})

/* ───── issue #1 item 1：组合跨间荷载必须取自派生后的 ElementLoad（含 ramp） ───── */

test('回归：梯形 ElementLoad（load-only 面导荷）驱动梁验算，不再因不自洽整条跳过', () => {
  // 简支梁 L=6m、局部 v 向三角形荷载 0 → −20 kN/m；端力 i 剪力 +20 kN、
  // j 端局部力 +40 kN，跨中 Mx=45 kN·m。
  const rampBeam = [0, 20e3, 0, 0, 0, 0, 0, 40e3, 0, 0, 0, 0] as const
  const baseDerived = testDerived()
  const derived = {
    ...baseDerived,
    model: {
      ...baseDerived.model,
      cases: [
        {
          name: 'D',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          elementLoads: [
            { element: 2, components: [0, 0, 0, 0, 0, 0], ramp: [0, -20e3, 0, 0, 0, 0] },
          ],
        },
        { name: 'RSA1', type: 'response-spectrum', spec: { type: 'response-spectrum' } },
      ],
    },
  } as unknown as typeof baseDerived
  const result = runTimberDesign(
    fakeAnalysis({ document: testDocument(), run: testRun('hash-ramp-timber', undefined, rampBeam), derived }),
    state(),
  )
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(beam !== undefined)
  const mid = beam.stations
    .find((station) => Math.abs(station.station - 3) < 1e-9)
    ?.combinations.find((combination) => combination.combination === 'C1')
  assert.ok(mid !== undefined, 'C1 应因读到派生后的梯形 ElementLoad 而产出结果')
  assert.ok(Math.abs(mid.Mx - 45e3) < 1e-3, `跨中 Mx=${mid.Mx}`)
  assert.equal(
    beam.warnings.some((warning) => warning.includes('组合 C1') && warning.includes('不自洽')),
    false,
  )
})

test('ADR-0079 A-27：木结构包络组合站级判据 inputs.envelope.branches 记录各分支 forces', () => {
  const result = runTimberDesign(
    fakeAnalysis({ document: testDocumentWithEnvelope(), run: testEnvelopeRun() }),
    state(),
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  const envelopeCombo = column.stations
    .flatMap((station) => station.combinations)
    .find((combo) => combo.combination === 'E1')
  assert.ok(envelopeCombo !== undefined)
  const checkWithEnvelope = envelopeCombo.checks.find(
    (entry) => (entry.inputs as Record<string, unknown>)['envelope'] !== undefined,
  )
  assert.ok(checkWithEnvelope !== undefined)
  const envelope = (checkWithEnvelope!.inputs as {
    readonly envelope: {
      readonly branches: readonly {
        readonly branch: string
        readonly forces?: { readonly N: number; readonly Mx: number; readonly My: number; readonly Vy: number; readonly Vz: number }
      }[]
    }
  }).envelope
  assert.equal(envelope.branches.length, 2)
  for (const branch of envelope.branches) {
    assert.ok(branch.forces !== undefined, `分支 ${branch.branch} 应携带 forces 溯源`)
    assert.equal(typeof branch.forces!.N, 'number')
    assert.equal(typeof branch.forces!.Mx, 'number')
  }
})
