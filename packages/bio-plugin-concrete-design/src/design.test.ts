import assert from 'node:assert/strict'
import test from 'node:test'

import { ConcreteDesignError, runConcreteDesign } from './design.ts'
import { emptySidecar } from './sidecar.ts'
import { defaultPreferences } from './preferences.ts'
import {
  C1_BEAM,
  C1_COLUMN,
  C2_BEAM,
  C2_COLUMN,
  fakeAnalysis,
  testDocument,
  testEnvelopeRun,
  testRun,
} from './test-support.ts'
import type { LocalTuple } from './test-support.ts'
import type { ConcreteSidecar } from './types.ts'

function state(): ConcreteSidecar {
  return emptySidecar('test-concrete-doc')
}

function findCheck(
  result: ReturnType<typeof runConcreteDesign>,
  memberId: number,
  checkId: string,
): import('./types.ts').ConcreteCheckResult | undefined {
  const member = result.members.find((entry) => entry.memberId === memberId)
  for (const station of member?.stations ?? []) {
    for (const combination of station.combinations) {
      const found = combination.checks.find((check) => check.id === checkId)
      if (found !== undefined) return found
    }
  }
  return undefined
}

test('集成：矩形柱 + 矩形梁 → 2 构件 / 14 站 / 2 组合；控制判据与 D/C 可手算', () => {
  const result = runConcreteDesign(fakeAnalysis(), state())
  assert.equal(result.members.length, 2)
  assert.equal(result.summary.stationCount, 14)
  assert.equal(result.summary.combinationCount, 2)
  assert.equal(result.summary.checkCount > 20, true)
  assert.equal(result.skippedMembers.length, 0)

  const column = result.members.find((member) => member.memberId === 1)
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(column !== undefined && beam !== undefined)
  assert.equal(column?.role, 'column')
  assert.equal(beam?.role, 'beam')
  // 柱：As=2×1063.2 mm²、假定 1%×500×500=2500 mm² → D/C≈0.8506。
  assert.equal(column?.governing?.checkId, 'gb50010-2010.6.2.17')
  assert.ok(Math.abs((column?.governing?.dc ?? 0) - 2126.4 / 2500) < 1e-3, String(column?.governing?.dc))
  // 梁：As=1079.4 mm²、假定 1%×300×560=1680 mm² → D/C≈0.6425。
  assert.equal(beam?.governing?.checkId, 'gb50010-2010.6.2.10')
  assert.ok(Math.abs((beam?.governing?.dc ?? 0) - 1079.4 / 1680) < 1e-3, String(beam?.governing?.dc))
  assert.ok(column?.longitudinalBars !== null)
  assert.ok(beam?.stirrups !== null)
  assert.ok(result.notes.some((note) => note.includes('GB 55008-2021')))
  assert.ok(result.notes.some((note) => note.includes('D/C 口径')))
  assert.ok(result.systemChecks.some((check) => check.id === 'concrete.system.second-order' && check.status === 'skipped'))
})

test('集成：memberIds / combinationNames 过滤', () => {
  const onlyBeam = runConcreteDesign(fakeAnalysis(), state(), { memberIds: [2] })
  assert.equal(onlyBeam.members.length, 1)
  assert.equal(onlyBeam.members[0]?.memberId, 2)

  const onlyC1 = runConcreteDesign(fakeAnalysis(), state(), { combinationNames: ['C1'] })
  assert.deepEqual(onlyC1.combinations, ['C1'])
})

test('边界：非矩形截面 → 整根跳过并说明原因；只剩梁时仍可算', () => {
  const document = testDocument({
    columnSection: {
      id: 'sec-10',
      name: '圆 500',
      family: 'frame',
      kind: 'uniform',
      parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-20', shape: 'circle', diameter: 0.5 }],
    },
  })
  const result = runConcreteDesign(fakeAnalysis({ document }), state())
  assert.equal(result.members.length, 1)
  assert.equal(result.members[0]?.memberId, 2)
  assert.equal(result.skippedMembers.length, 1)
  assert.match(result.skippedMembers[0]?.reason ?? '', /矩形/)
})

test('边界：全部非矩形 → 抛可操作错误（不静默算）', () => {
  const document = testDocument({
    columnSection: {
      id: 'sec-10',
      name: '圆 500',
      family: 'frame',
      kind: 'uniform',
      parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-20', shape: 'circle', diameter: 0.5 }],
    },
    beamSection: {
      id: 'sec-11',
      name: '圆 300',
      family: 'frame',
      kind: 'uniform',
      parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-20', shape: 'circle', diameter: 0.3 }],
    },
  })
  assert.throws(
    () => runConcreteDesign(fakeAnalysis({ document }), state()),
    (error: unknown) => error instanceof ConcreteDesignError && /矩形/.test(error.message),
  )
})

test('边界：非混凝土材料 → 跳过并说明是 concrete', () => {
  const document = testDocument({
    material: {
      id: 'mat-20',
      name: 'Q355',
      kind: 'steel',
      grade: 'Q355',
      elastic: { E: 2.06e8, nu: 0.3, density: 7850 / 9.80665 },
    },
  })
  assert.throws(
    () => runConcreteDesign(fakeAnalysis({ document }), state()),
    (error: unknown) => error instanceof ConcreteDesignError && /concrete/.test(error.message),
  )
})

test('边界：超筋 → 正截面判据 fail 且原因含“超筋”', () => {
  const overBeam: LocalTuple = [0, 0, 0, 0, 0, -800e3, 0, 0, 0, 0, 0, 800e3]
  const result = runConcreteDesign(fakeAnalysis({ run: testRun('hash-over', undefined, overBeam) }), state())
  const check = findCheck(result, 2, 'gb50010-2010.6.2.10')
  assert.ok(check !== undefined)
  assert.equal(check?.status, 'fail')
  assert.match(check?.reason ?? '', /超筋/)
})

test('边界：少筋 → 计算配筋低于 ρmin，按 ρmin 控制（minGoverns=true，判据通过）', () => {
  const smallBeam: LocalTuple = [0, 0, 0, 0, 0, -10e3, 0, 0, 0, 0, 0, 10e3]
  const result = runConcreteDesign(fakeAnalysis({ run: testRun('hash-small', undefined, smallBeam) }), state())
  const check = findCheck(result, 2, 'gb50010-2010.6.2.10')
  assert.ok(check !== undefined)
  assert.equal(check?.inputs['minGoverns'], true)
  assert.equal(check?.status, 'pass')
  const minCheck = findCheck(result, 2, 'gb50010-2010.8.5.1-min')
  assert.equal(minCheck?.status, 'pass')
})

test('边界：弱轴弯矩显著 → 双向受力 skipped（不按单向静默算）', () => {
  // 梁：Mx=200 kN·m（Mw）、My=100 kN·m（Mv，弱轴 > 5% 强轴）。
  const biaxialBeam: LocalTuple = [0, 0, 0, 0, -100e3, -200e3, 0, 0, 0, 0, 100e3, 200e3]
  const result = runConcreteDesign(fakeAnalysis({ run: testRun('hash-biaxial', undefined, biaxialBeam) }), state())
  const check = findCheck(result, 2, 'concrete.biaxial')
  assert.ok(check !== undefined)
  assert.equal(check?.status, 'skipped')
  assert.match(check?.reason ?? '', /双向/)
})

test('边界：柱轴力为拉 → 偏心受拉 skipped', () => {
  // 柱：N=+100 kN（拉），Mx=200 kN·m（Mw）。
  const tensionColumn: LocalTuple = [-100e3, 0, 0, 0, 0, -200e3, 100e3, 0, 0, 0, 0, 200e3]
  const result = runConcreteDesign(fakeAnalysis({ run: testRun('hash-ten', tensionColumn) }), state())
  const check = findCheck(result, 1, 'concrete.column-tension')
  assert.ok(check !== undefined)
  assert.equal(check?.status, 'skipped')
  assert.match(check?.reason ?? '', /受压|受拉/)
})

test('边界：柱长细比超 6.2.3 条件 → 该组合整条跳过并说明二阶效应未实现', () => {
  const document = testDocument({ columnLength: 10 })
  const result = runConcreteDesign(
    fakeAnalysis({ document, run: testRun('hash-slender') }),
    state(),
  )
  // 派生模型仍按 3m/6m 建；这里只验证跳过原因由长度触发（若派生缺失则走另一错误）。
  assert.equal(result.members.length, 1)
  assert.equal(result.members[0]?.memberId, 2)
  assert.match(result.skippedMembers[0]?.reason ?? '', /长细比|二阶效应/)
})

test('错误路径：没有求解结果 / 没有组合 / 自由度不是 6', () => {
  assert.throws(
    () => runConcreteDesign(fakeAnalysis({ run: undefined }), state()),
    (error: unknown) => error instanceof ConcreteDesignError && /求解/.test(error.message),
  )
  assert.throws(
    () => runConcreteDesign(fakeAnalysis({ document: testDocument({ combinations: [] }) }), state()),
    (error: unknown) => error instanceof ConcreteDesignError && /组合/.test(error.message),
  )
  const derived = {
    model: { dofs: 3, nodes: [], elements: [] },
    memberToElements: new Map<number, readonly number[]>(),
  }
  assert.throws(
    () => runConcreteDesign(fakeAnalysis({ derived }), state()),
    (error: unknown) => error instanceof ConcreteDesignError && /自由度/.test(error.message),
  )
})

test('默认首选项（非抗震）下不应出现 γRE 折减', () => {
  const result = runConcreteDesign(fakeAnalysis(), state())
  for (const member of result.members) {
    for (const station of member.stations) {
      for (const combination of station.combinations) {
        assert.equal(combination.gammaRE, 1)
        assert.equal(combination.seismic, false)
      }
    }
  }
  assert.equal(defaultPreferences().seismicGrade, '非抗震')
})

test('边界：覆盖项 b/h 只给一个或显式 null 时，另一个回落到文档截面', () => {
  const one = emptySidecar('test-concrete-doc')
  ;(one.memberOverrides as unknown as Record<string, { b: number | null; h: number | null }>)['1'] = { b: 0.55, h: null }
  const result = runConcreteDesign(fakeAnalysis(), one)
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(column.b, 0.55)
  assert.equal(column.h, 0.5)

  const cleared = emptySidecar('test-concrete-doc')
  ;(cleared.memberOverrides as unknown as Record<string, { b: number | null; h: number | null }>)['1'] = { b: null, h: null }
  const fallback = runConcreteDesign(fakeAnalysis(), cleared)
  const columnFallback = fallback.members.find((member) => member.memberId === 1)
  assert.equal(columnFallback?.b, 0.5)
  assert.equal(columnFallback?.h, 0.5)
})


/* ─────────────── ADR-0075：含反应谱的包络组合（min/max 两支最不利） ─────────────── */

test('包络组合：min/max 两支分别验算，逐判据取更不利；普通组合不回归', () => {
  const document = testDocument({ combinations: ['C1', 'C2', 'E1'] })
  const result = runConcreteDesign(
    fakeAnalysis({ document, run: testEnvelopeRun() }),
    state(),
  )
  assert.deepEqual([...result.combinations].sort(), ['C1', 'C2', 'E1'])
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  const normalC1 = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'C1',
  )
  const normalC2 = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'C2',
  )
  const envelope = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'E1',
  )
  assert.ok(normalC1 !== undefined && normalC2 !== undefined && envelope !== undefined)
  assert.equal(normalC1.combinationKind, 'static')
  assert.equal(normalC2.combinationKind, 'static')
  assert.equal(envelope.combinationKind, 'envelope')
  // 柱在 C1 支的 D/C 更大 → 包络控制支应为 min，不能只看 max。
  const c1Check = normalC1.checks.find((check) => check.id === 'gb50010-2010.6.2.17')
  const c2Check = normalC2.checks.find((check) => check.id === 'gb50010-2010.6.2.17')
  const envelopeCheck = envelope.checks.find((check) => check.id === 'gb50010-2010.6.2.17')
  assert.ok(c1Check !== undefined && c2Check !== undefined && envelopeCheck !== undefined)
  assert.equal(envelope.envelopeBranch, 'min')
  assert.equal(envelopeCheck.envelopeBranch, 'min')
  assert.ok((envelopeCheck.dc ?? 0) >= (c1Check.dc ?? 0))
  assert.ok((envelopeCheck.dc ?? 0) >= (c2Check.dc ?? 0))
  const meta = envelopeCheck.inputs['envelope'] as
    | { readonly governingBranch?: string; readonly branches?: readonly { readonly branch: string }[] }
    | undefined
  assert.equal(meta?.governingBranch, 'min')
  assert.deepEqual(meta?.branches?.map((branch) => branch.branch), ['min', 'max'])
  // 所需配筋取两支最大值，不悄悄只取控制支。
  assert.ok((envelope.asRequired ?? 0) >= Math.max(normalC1.asRequired ?? 0, normalC2.asRequired ?? 0) - 1e-12)
  assert.ok((envelope.asvRequired ?? 0) >= Math.max(normalC1.asvRequired ?? 0, normalC2.asvRequired ?? 0) - 1e-12)
  assert.ok(result.notes.some((note) => note.includes('包络组合（ADR-0075）')))
})

test('包络组合：max 支更不利时控制项标为 max', () => {
  const document = testDocument({ combinations: ['C1', 'C2', 'E1'] })
  const result = runConcreteDesign(
    fakeAnalysis({
      document,
      run: testEnvelopeRun({
        min: { column: C2_COLUMN, beam: C2_BEAM },
        max: { column: C1_COLUMN, beam: C1_BEAM },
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
  assert.equal(envelope.envelopeBranch, 'max')
  const check = envelope.checks.find((item) => item.id === 'gb50010-2010.6.2.17')
  assert.equal(check?.envelopeBranch, 'max')
})

test('包络组合缺支端力：整条组合显式跳过并给原因，不补零、不拿另一支顶替', () => {
  const document = testDocument({ combinations: ['C1', 'C2', 'E1'] })
  const result = runConcreteDesign(
    fakeAnalysis({ document, run: testEnvelopeRun({ min: null }) }),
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
  assert.ok(all.some((combination) => combination.combination === 'C1'))
})
