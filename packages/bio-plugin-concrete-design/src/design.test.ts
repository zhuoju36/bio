import assert from 'node:assert/strict'
import test from 'node:test'

import { ConcreteDesignError, runConcreteDesign } from './design.ts'
import { emptySidecar } from './sidecar.ts'
import { defaultPreferences } from './preferences.ts'
import {
  fakeAnalysis,
  testAmplitudeEnvelopeRun,
  testDerived,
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

/** 10m 柱：N=−800 kN、Mx 300→150 kN·m、Vz=−15 kN（与 10m 几何闭合）。 */
const SLENDER_COLUMN: LocalTuple = [
  800e3,
  -15e3,
  0,
  0,
  0,
  -300e3,
  -800e3,
  15e3,
  0,
  0,
  0,
  150e3,
]
/** N=−800 kN、Mx 两端均为 300 kN·m（M1/M2=1，单曲率），3m 柱。 */
const EQUAL_END_MOMENT_COLUMN: LocalTuple = [
  800e3,
  0,
  0,
  0,
  0,
  -300e3,
  -800e3,
  0,
  0,
  0,
  0,
  300e3,
]
/** N=−3.5 MN（μ>0.9）、Mx 315→350 kN·m（M1/M2=0.9）、3m 柱。 */
const HIGH_AXIAL_COLUMN: LocalTuple = [
  3.5e6,
  350e3 / 30,
  0,
  0,
  0,
  -315e3,
  -3.5e6,
  -350e3 / 30,
  0,
  0,
  0,
  350e3,
]
/**
 * N=−200 kN；强轴 Mx 300→600 kN·m、Vz=100 kN；弱轴 My 600→0 kN·m、Vy=200 kN。
 * 3m 无跨间荷载时两端力闭合：Mw_j=300+100×3=600，Mv_j=600−200×3=0。
 * 强/弱轴 λ 在 i 端均为 3；弱轴 V=200 kN > Vc 使 Asv/s 由弱轴控制。
 */
const WEAK_SHEAR_COLUMN: LocalTuple = [
  200e3,
  100e3,
  200e3,
  0,
  -600e3,
  -300e3,
  -200e3,
  -100e3,
  -200e3,
  0,
  0,
  600e3,
]

/**
 * N=−200 kN；强轴 Mx 600→1200 kN·m、Vz=200 kN；弱轴 My 0→−300 kN·m、Vy=100 kN。
 * 检验站（i 端）强轴 λ=3、V=200 kN > Vc，Asv/s 由强轴控制。
 */
const STRONG_SHEAR_COLUMN: LocalTuple = [
  200e3,
  200e3,
  100e3,
  0,
  0,
  -600e3,
  -200e3,
  -200e3,
  -100e3,
  0,
  -300e3,
  1200e3,
]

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
  // C1 柱：M1/M2=0.5、μ=0.224、lc/i=20.8，满足 6.2.3 三条件 → 二阶系数=1。
  const columnFlexure = findCheck(result, 1, 'gb50010-2010.6.2.17')
  const columnSecondOrder = columnFlexure?.inputs['secondOrder'] as
    | { readonly strong?: { readonly exempt?: boolean; readonly factor?: number } }
    | null
    | undefined
  assert.equal(columnSecondOrder?.strong?.exempt, true)
  assert.equal(columnSecondOrder?.strong?.factor, 1)
  assert.equal(columnFlexure?.inputs['M'], columnFlexure?.inputs['MFirstOrder'])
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
  // 该构件仍有其它组合可算，不算"无结果"；但 biaxial 必须作为主要原因出现。
  const biaxial = result.summary.skipReasons.find((item) => item.category === 'biaxial')
  assert.ok(biaxial !== undefined)
  assert.equal(biaxial?.memberCount, 1)
  assert.match(biaxial?.reason ?? '', /双向/)
})

test('双向偏压柱：6.2.21 承载力复核结果、Nikitin 数值自洽、D/C=NDesign/Nu', () => {
  // 柱：N=-200 kN（受压）；强轴 Mx=+200 kN·m、弱轴 My=+100 kN·m（>5% 强轴）。
  // 两端同号 M1/M2=+1，第二阶系数分别 1.0124887（强轴）/1.0244970（弱轴）。
  const biaxialColumn: LocalTuple = [200e3, 0, 0, 0, -100e3, -200e3, -200e3, 0, 0, 0, 100e3, 200e3]
  const result = runConcreteDesign(
    fakeAnalysis({
      document: testDocument({ combinations: ['C1'] }),
      run: testRun('hash-biaxial-only', biaxialColumn),
    }),
    state(),
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(result.summary.noResultMemberCount, 0)
  assert.equal(result.summary.checkedMemberCount, 2)
  assert.equal(result.summary.skipReasons.some((item) => item.category === 'biaxial'), false)
  assert.equal(column?.governing?.checkId, 'gb50010-2010.6.2.21')
  const check = findCheck(result, 1, 'gb50010-2010.6.2.21')
  assert.ok(check !== undefined)
  assert.equal(check?.status, 'fail')
  const inputs = check!.inputs as Readonly<Record<string, unknown>>
  const numberInput = (key: string): number => {
    const value = inputs[key]
    assert.equal(typeof value, 'number', key)
    return value as number
  }
  // 二阶系数已乘到 Mx/My，一阶项保留。
  assert.ok(Math.abs(numberInput('MxFirstOrder') - 200e3) < 1e-9)
  assert.ok(Math.abs(numberInput('MyFirstOrder') - 100e3) < 1e-9)
  assert.ok(Math.abs(numberInput('Mx') - 200e3 * 1.0124886877828054) < 1e-6)
  assert.ok(Math.abs(numberInput('My') - 100e3 * 1.0244970414201184) < 1e-6)
  // 6.2.21：Nu0=fcA+fyAs、Nux/Nuy 按 6.2.17 固定 e0 反算、Nu=1/(1/Nux+1/Nuy−1/Nu0)。
  const Nu0 = numberInput('Nu0')
  const Nux = numberInput('Nux')
  const Nuy = numberInput('Nuy')
  const Nu = numberInput('Nu')
  assert.ok(Math.abs(Nu0 - (14.3e6 * 0.25 + 360e6 * 0.0025)) < 1e-6)
  assert.ok(Math.abs(Nux - 229790.39445476027) < 1e-3, `Nux=${Nux}`)
  assert.ok(Math.abs(Nuy - 584870.3425161247) < 1e-3, `Nuy=${Nuy}`)
  assert.ok(Math.abs(Nu - 1 / (1 / Nux + 1 / Nuy - 1 / Nu0)) < 1e-6)
  assert.ok(Math.abs(Nu - 171288.34095406198) < 1e-3, `Nu=${Nu}`)
  // e0=MD/ND；ea=max(20mm, 边长/30)=20mm。
  assert.ok(Math.abs(numberInput('e0x') - 1.0124886877828054) < 1e-9)
  assert.ok(Math.abs(numberInput('e0y') - 0.5122485207100592) < 1e-9)
  assert.equal(numberInput('eax'), 0.02)
  assert.equal(numberInput('eay'), 0.02)
  assert.equal(numberInput('asProvided'), 0.0025)
  assert.ok(Math.abs((check?.dc ?? 0) - 200e3 / Nu) < 1e-12)
  assert.equal(check?.demand, 200e3)
  assert.equal(check?.capacity, Nu)
  const secondOrder = inputs['secondOrder'] as
    | {
        readonly strong?: { readonly factor?: number; readonly exempt?: boolean }
        readonly weak?: { readonly factor?: number; readonly exempt?: boolean }
      }
    | null
    | undefined
  assert.equal(secondOrder?.strong?.exempt, false)
  assert.equal(secondOrder?.weak?.exempt, false)
  assert.ok(Math.abs((secondOrder?.strong?.factor ?? 0) - 1.0124886877828054) < 1e-9)
  assert.ok(Math.abs((secondOrder?.weak?.factor ?? 0) - 1.0244970414201184) < 1e-9)
  // 双向偏压不反算所需 As：asRequired/asRequiredTotal 为 null，不把 null 当 0。
  const combination = column?.stations[0]?.combinations[0]
  assert.equal(combination?.asRequired, null)
  assert.equal(combination?.asRequiredTotal, null)
  assert.ok((combination?.rho ?? 0) > 0)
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

test('柱长细比超 6.2.3：不再整条跳过，按 6.2.4 放大 M（普通组合）', () => {
  const document = testDocument({ columnLength: 10, combinations: ['C1'] })
  const result = runConcreteDesign(
    fakeAnalysis({
      document,
      run: testRun('hash-slender', SLENDER_COLUMN),
      derived: testDerived(10),
    }),
    state(),
  )
  // 10m 柱 lc/i=69.3 > 34−12×0.5=28；μ=0.224≤0.9，仅长细比超限。
  assert.equal(result.members.length, 2)
  assert.equal(result.skippedMembers.length, 0)
  assert.equal(result.summary.skippedMemberCount, 0)
  assert.equal(result.summary.skipReasons.some((item) => item.category === 'second-order'), false)
  const check = findCheck(result, 1, 'gb50010-2010.6.2.17')
  assert.ok(check !== undefined)
  const inputs = check!.inputs as Readonly<Record<string, unknown>>
  assert.ok(Math.abs((inputs['MFirstOrder'] as number) - 300e3) < 1e-6)
  const secondOrder = inputs['secondOrder'] as
    | {
        readonly basis?: string
        readonly strong?: { readonly exempt?: boolean; readonly factor?: number; readonly lambda?: number }
        readonly weak?: { readonly factor?: number; readonly exempt?: boolean }
      }
    | null
    | undefined
  assert.equal(secondOrder?.basis, 'static')
  assert.equal(secondOrder?.strong?.exempt, false)
  assert.ok((secondOrder?.strong?.factor ?? 0) > 1)
  assert.ok(Math.abs((secondOrder?.strong?.factor ?? 0) - 1.154576436222006) < 1e-9)
  assert.ok(Math.abs((inputs['M'] as number) - 300e3 * (secondOrder?.strong?.factor ?? 0)) < 1e-6)
  assert.equal(secondOrder?.weak?.factor, 1)
})

test('柱端弯矩比 M1/M2=1>0.9：长细比≤22 仍按 6.2.4 放大（6.2.3 比例条件独立）', () => {
  const result = runConcreteDesign(
    fakeAnalysis({
      document: testDocument({ combinations: ['C1'] }),
      run: testRun('hash-equal-end-moment', EQUAL_END_MOMENT_COLUMN),
    }),
    state(),
  )
  assert.equal(result.members.length, 2)
  assert.equal(result.skippedMembers.length, 0)
  const check = findCheck(result, 1, 'gb50010-2010.6.2.17')
  assert.ok(check !== undefined)
  const inputs = check!.inputs as Readonly<Record<string, unknown>>
  const secondOrder = inputs['secondOrder'] as
    | {
        readonly strong?: {
          readonly ratio?: number
          readonly lambda?: number
          readonly exempt?: boolean
          readonly factor?: number
        }
      }
    | null
    | undefined
  assert.equal(secondOrder?.strong?.ratio, 1)
  assert.ok((secondOrder?.strong?.lambda ?? 0) < 22)
  assert.equal(secondOrder?.strong?.exempt, false)
  assert.ok(Math.abs((secondOrder?.strong?.factor ?? 0) - 1.0322492697176242) < 1e-9)
  assert.ok(Math.abs((inputs['MFirstOrder'] as number) - 300e3) < 1e-6)
  assert.ok(
    Math.abs((inputs['M'] as number) - 300e3 * (secondOrder?.strong?.factor ?? 0)) < 1e-6,
  )
})

test('柱轴压比超 6.2.3：仅 μ>0.9 也放大（M1/M2≤0.9、长细比满足）', () => {
  const result = runConcreteDesign(
    fakeAnalysis({
      document: testDocument({ combinations: ['C1'] }),
      run: testRun('hash-high-axial', HIGH_AXIAL_COLUMN),
    }),
    state(),
  )
  assert.equal(result.members.length, 2)
  assert.equal(result.skippedMembers.length, 0)
  const check = findCheck(result, 1, 'gb50010-2010.6.2.17')
  assert.ok(check !== undefined)
  const inputs = check!.inputs as Readonly<Record<string, unknown>>
  // 找 station 0（i 端 Mx=315 kN·m）；端弯矩比 0.9、长细比 20.8≤23.2，仅 μ=0.979>0.9 不满足。
  assert.ok(Math.abs((inputs['MFirstOrder'] as number) - 315e3) < 1e-6)
  const secondOrder = inputs['secondOrder'] as
    | {
        readonly strong?: {
          readonly mu?: number
          readonly exempt?: boolean
          readonly factor?: number
          readonly ratio?: number
        }
        readonly weak?: { readonly factor?: number }
        readonly M2x?: number
      }
    | null
    | undefined
  assert.ok((secondOrder?.strong?.mu ?? 0) > 0.9)
  assert.equal(secondOrder?.strong?.exempt, false)
  assert.ok(Math.abs((secondOrder?.strong?.ratio ?? 0) - 0.9) < 1e-12)
  assert.ok(Math.abs((secondOrder?.M2x ?? 0) - 350e3) < 1e-6)
  assert.ok(Math.abs((secondOrder?.strong?.factor ?? 0) - 1.0225878571428573) < 1e-9)
  assert.ok(Math.abs((inputs['M'] as number) - 315e3 * (secondOrder?.strong?.factor ?? 0)) < 1e-6)
  assert.equal(secondOrder?.weak?.factor, 1)
})

test('柱双向受剪：弱轴剪力>5% 且双轴弯矩仍产生结果，两方向手算 D/C', () => {
  const result = runConcreteDesign(
    fakeAnalysis({ run: testRun('hash-weak-shear', WEAK_SHEAR_COLUMN) }),
    state(),
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.notEqual(column?.governing, null, '弱轴剪力不再使柱 noResult')
  assert.equal(result.summary.skipReasons.some((item) => item.category === 'biaxial'), false)
  assert.equal(result.summary.noResultMemberCount, 0)

  // 6.3.12：强轴 Vz=100 kN/Mx=300 kN·m、弱轴 Vy=200 kN/My=600 kN·m。
  // 检验站（i 端）强/弱轴 λ 均为 3；Vc=1.75/4×1.43e6×0.5×0.46+0.07×200e3=157893.75 N。
  // j 端弱轴 My=0，λ 夹到 1（该站不控制）。
  // 强轴 V<Vc → Asv/s=0；弱轴 (200e3−157893.75)/(360e6×0.46)=2.5426479e-4 m²/m 控制。
  const expectedWeakAsv = (200e3 - (1.75 / 4) * 1.43e6 * 0.5 * 0.46 - 0.07 * 200e3) / (360e6 * 0.46)
  const expectedProvided = (0.3 / 100) * 0.5
  const check = findCheck(result, 1, 'gb50010-2010.6.3.12-shear')
  assert.ok(check !== undefined)
  assert.equal(check?.status, 'pass')
  const inputs = check!.inputs as Readonly<Record<string, unknown>>
  assert.equal(inputs['governingDirection'], 'weak')
  assert.ok(Math.abs((inputs['lambdaStrong'] as number) - 3) < 1e-12)
  assert.ok(Math.abs((inputs['lambdaWeak'] as number) - 3) < 1e-12)
  assert.ok(Math.abs((inputs['VStrong'] as number) - 100e3) < 1e-6)
  assert.ok(Math.abs((inputs['VWeak'] as number) - 200e3) < 1e-6)
  assert.equal(inputs['asvRequiredStrong'], 0)
  assert.ok(Math.abs((inputs['asvRequiredWeak'] as number) - expectedWeakAsv) < 1e-12)
  assert.ok(Math.abs((inputs['asvRequired'] as number) - expectedWeakAsv) < 1e-12)
  assert.ok(Math.abs((inputs['asvProvided'] as number) - expectedProvided) < 1e-12)
  assert.ok(Math.abs((check?.demand as number) - expectedWeakAsv) < 1e-12)
  assert.ok(Math.abs((check?.capacity as number) - expectedProvided) < 1e-12)
  assert.ok(Math.abs((check?.dc ?? 0) - expectedWeakAsv / expectedProvided) < 1e-9)

  // 6.3.1：两方向 hw/b 相同、vMax=0.25×14.3e6×0.5×0.46=822250 N；
  // 弱轴 VDesign=200 kN 的 D/C 更大，控制；两方向均未超限。
  const section = findCheck(result, 1, 'gb50010-2010.6.3.1-section')
  assert.ok(section !== undefined)
  assert.equal(section?.status, 'pass')
  const sectionInputs = section!.inputs as Readonly<Record<string, unknown>>
  assert.equal(sectionInputs['governingDirection'], 'weak')
  assert.ok(Math.abs((sectionInputs['VDesign'] as number) - 200e3) < 1e-6)
  assert.ok(Math.abs((sectionInputs['vMax'] as number) - 822250) < 1e-6)
  assert.ok(Math.abs((sectionInputs['vMaxStrong'] as number) - 822250) < 1e-6)
  assert.ok(Math.abs((sectionInputs['vMaxWeak'] as number) - 822250) < 1e-6)
})

test('柱双向受剪：强轴剪力更不利时由强轴控制（两方向仍都验算）', () => {
  const result = runConcreteDesign(
    fakeAnalysis({ run: testRun('hash-strong-shear', STRONG_SHEAR_COLUMN) }),
    state(),
  )
  const expectedStrongAsv = (200e3 - (1.75 / 4) * 1.43e6 * 0.5 * 0.46 - 0.07 * 200e3) / (360e6 * 0.46)
  const check = findCheck(result, 1, 'gb50010-2010.6.3.12-shear')
  assert.ok(check !== undefined)
  assert.equal(check?.status, 'pass')
  const inputs = check!.inputs as Readonly<Record<string, unknown>>
  assert.equal(inputs['governingDirection'], 'strong')
  assert.ok(Math.abs((inputs['lambdaStrong'] as number) - 3) < 1e-12)
  assert.ok(Math.abs((inputs['VStrong'] as number) - 200e3) < 1e-6)
  assert.ok(Math.abs((inputs['VWeak'] as number) - 100e3) < 1e-6)
  assert.ok(Math.abs((inputs['asvRequiredStrong'] as number) - expectedStrongAsv) < 1e-12)
  assert.equal(inputs['asvRequiredWeak'], 0)
  assert.ok(Math.abs((check?.demand as number) - expectedStrongAsv) < 1e-12)
  const section = findCheck(result, 1, 'gb50010-2010.6.3.1-section')
  assert.ok(section !== undefined)
  assert.equal(section?.status, 'pass')
  const sectionInputs = section!.inputs as Readonly<Record<string, unknown>>
  assert.equal(sectionInputs['governingDirection'], 'strong')
  assert.ok(Math.abs((sectionInputs['VDesign'] as number) - 200e3) < 1e-6)
})

test('边界：柱轴力为零 / 端力非有限 → 不崩溃，显式跳过或组合警告', () => {
  const zeroColumn: LocalTuple = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  const zero = runConcreteDesign(
    fakeAnalysis({
      document: testDocument({ combinations: ['C1'] }),
      run: testRun('hash-zero', zeroColumn),
    }),
    state(),
  )
  const zeroCheck = findCheck(zero, 1, 'concrete.column-tension')
  assert.ok(zeroCheck !== undefined)
  assert.equal(zeroCheck?.status, 'skipped')
  assert.match(zeroCheck?.reason ?? '', /受压|受拉/)

  const nanColumn: LocalTuple = [Number.NaN, 0, 0, 0, 0, -300e3, -800e3, 50e3, 0, 0, 0, 150e3]
  const nan = runConcreteDesign(fakeAnalysis({ run: testRun('hash-nan', nanColumn) }), state())
  const column = nan.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.ok(column?.warnings.some((warning) => warning.includes('组合 C1')))
  assert.ok((column?.stations.length ?? 0) > 0)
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

test('按需组合：result() 只含工况时，验算读取 resultWithCombinations 的临时视图', () => {
  const port = {
    ...fakeAnalysis({ run: undefined }),
    resultWithCombinations: () => testRun(),
  }
  const result = runConcreteDesign(port, state())
  assert.ok(result.members.length > 0, '组合按需物化后验算仍有构件结果')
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


/* ─────────── ADR-0076：含反应谱的包络组合（真实 S±R，只对 S 做静力采样） ─────────── */

const ZERO_BEAM: LocalTuple = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
/** 非平衡 RSA 幅值：只在 i 端有剪力、j 端为 0；只有拆出 S 后才能闭合采样。 */
const NON_EQUILIBRIUM_AMPLITUDE_COLUMN: LocalTuple = [0, 2e3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
/** S（C1 柱）为 N=−800 kN、Mx=300 kN·m；幅值 N=100 kN、Mx=50 kN·m。 */
const CORNER_AMPLITUDE_COLUMN: LocalTuple = [100e3, 0, 0, 0, 0, 50e3, 100e3, 0, 0, 0, 0, 50e3]
/** 一个压力较小、弯矩较小的静力状态：N=−100 kN、Mx=50 kN·m。 */
const LIGHT_COLUMN: LocalTuple = [100e3, 0, 0, 0, 0, -50e3, -100e3, 0, 0, 0, 0, 50e3]
/** 幅值 N=300 kN、Mx=0：使 max 角点变成轴心受拉、min 角点仍是偏心受压。 */
const TENSION_CORNER_AMPLITUDE_COLUMN: LocalTuple = [300e3, 0, 0, 0, 0, 0, 300e3, 0, 0, 0, 0, 0]

test('包络组合（真实 S±R）：静力均值 S 通过闭合采样，不把非平衡 min/max 当静力状态', () => {
  const document = testDocument({ combinations: ['C1', 'C2', 'E1'] })
  const result = runConcreteDesign(
    fakeAnalysis({
      document,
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
  assert.equal(
    column.warnings.some((warning) => warning.includes('组合 E1') && warning.includes('不自洽')),
    false,
  )
  assert.ok(result.notes.some((note) => note.includes('包络组合（ADR-0075）')))
})

test('包络组合控制角点：N 取 S_N±R_N，弯矩取 |S_M|+R_M', () => {
  const document = testDocument({ combinations: ['C1', 'C2', 'E1'] })
  const result = runConcreteDesign(
    fakeAnalysis({
      document,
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
  const eccentric = envelope.checks.filter((check) => check.id === 'gb50010-2010.6.2.17')
  assert.ok(eccentric.length > 0)
  for (const check of eccentric) {
    // 包络组合按 M1/M2=+1 保守二阶放大；一阶弯矩仍是角点值 350 kN·m。
    assert.ok(Math.abs((check.inputs['MFirstOrder'] as number) - 350e3) < 1e-6)
    const secondOrder = check.inputs['secondOrder'] as
      | {
          readonly basis?: string
          readonly strong?: { readonly factor?: number; readonly exempt?: boolean }
        }
      | null
      | undefined
    assert.equal(secondOrder?.basis, 'envelope-conservative')
    assert.equal(secondOrder?.strong?.exempt, false)
    assert.ok((secondOrder?.strong?.factor ?? 0) > 1)
    assert.ok(
      Math.abs((check.inputs['M'] as number) - 350e3 * (secondOrder?.strong?.factor ?? 0)) < 1e-6,
    )
  }
  const check = eccentric[0]!
  const meta = check.inputs['envelope'] as
    | {
        readonly governingBranch?: string
        readonly branches?: readonly {
          readonly branch: string
          readonly N?: number
          readonly Mx?: number
          readonly MxFirstOrder?: number
        }[]
      }
    | undefined
  assert.deepEqual(meta?.branches?.map((branch) => branch.branch), ['min', 'max'])
  assert.equal(meta?.governingBranch, check.envelopeBranch)
  // 两个角点都通过了 |M_first_order|=|S_M|+R_M 的弯矩包络：旧 min/max 支在
  // N=−900 kN 上只有 M=250 kN·m，会漏掉这个压缩+最大弯矩角点。
  const minBranch = meta?.branches?.find((branch) => branch.branch === 'min')
  const maxBranch = meta?.branches?.find((branch) => branch.branch === 'max')
  assert.equal(minBranch?.N, -900e3)
  assert.equal(maxBranch?.N, -700e3)
  assert.ok(Math.abs(Math.abs(minBranch?.MxFirstOrder ?? 0) - 350e3) < 1e-6)
  assert.ok(Math.abs(Math.abs(maxBranch?.MxFirstOrder ?? 0) - 350e3) < 1e-6)
  // 二阶放大后两支的 M 不同（N 不同 → ηns 不同），但仍应能回算一阶角点值。
  assert.ok(Math.abs(minBranch?.Mx ?? 0) > 350e3)
  assert.ok(Math.abs(maxBranch?.Mx ?? 0) > 350e3)
})

test('包络合并：一支因轴力变拉而 skipped、另一支通过 → 主导支取 skipped（失败>跳过>通过）', () => {
  const document = testDocument({ combinations: ['C1', 'C2', 'E1'] })
  const result = runConcreteDesign(
    fakeAnalysis({
      document,
      run: testAmplitudeEnvelopeRun({
        staticTuples: { column: LIGHT_COLUMN, beam: ZERO_BEAM },
        amplitude: { column: TENSION_CORNER_AMPLITUDE_COLUMN, beam: ZERO_BEAM },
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
  const skip = envelope.checks.find((check) => check.id === 'concrete.column-tension')
  assert.ok(skip !== undefined, '轴心受拉的 max 角点应产出显式 skipped 结论')
  assert.equal(skip.status, 'skipped')
  assert.equal(skip.envelopeBranch, 'max')
  // 另一支（min 角点，偏心受压）有通过/失败的实质判据，但主导支应按严重度取 skipped。
  assert.equal(envelope.envelopeBranch, 'max')
  const compressionChecks = envelope.checks.filter(
    (check) => check.id === 'gb50010-2010.6.2.17',
  )
  assert.ok(compressionChecks.length > 0, '压缩角点的验算结论也必须保留（判据取并集）')
  assert.equal(compressionChecks[0]?.envelopeBranch, 'min')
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

/* ───── issue #1 item 1：组合跨间荷载必须取自派生后的 ElementLoad（含 ramp） ───── */

test('回归：梯形 ElementLoad 来自派生模型 → 梁不再因端力不自洽整条跳过，跨中 Mx 正确', () => {
  // 简支梁 L=6m、局部 v 向三角形荷载 0 → −20 kN/m（i 端 0、j 端峰值）。
  // 端力：i 端剪力 +20 kN，j 端局部力 +40 kN（Vv_j=−40 kN）；跨中 Mx=45 kN·m。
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
      ],
    },
  } as unknown as typeof baseDerived
  const document = {
    ...testDocument(),
    loadCombinations: [
      { name: 'C1', kind: 'linear-add' as const, factors: { D: 1 } },
      // C2 不引用工况：保留原端力组合，避免与这条三角形荷载混算。
      { name: 'C2', kind: 'linear-add' as const, factors: {} },
    ],
  }
  const result = runConcreteDesign(
    fakeAnalysis({ document, run: testRun('hash-ramp', undefined, rampBeam), derived }),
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

test('ADR-0079 A-25：抗震柱受剪剪跨比 λ 不受 γRE,comp/γRE,shear 失真，且 6.2.21 披露两对边配筋前提', () => {
  // 3m 柱端力闭合：N=-800kN, Vz=150kN, Vy=20kN, Mx: 150→600kN·m, My: 60→0kN·m；
  // i 端物理剪跨比 M/(V*h0)=150/(150*0.46)=2.1739（在 [1.5, 3.0] 内），且 M1/M2=0.25 满足 6.2.3 豁免。
  const seismicCol: LocalTuple = [
    800e3,
    150e3,
    20e3,
    0,
    -60e3,
    -150e3,
    -800e3,
    -150e3,
    -20e3,
    0,
    0,
    600e3,
  ]
  const baseDoc = testDocument({ combinations: ['C1'] })
  const doc = {
    ...baseDoc,
    loadCases: [
      {
        name: 'E1',
        type: 'response-spectrum' as const,
        spec: {
          type: 'response-spectrum' as const,
          modalCase: 'M',
          combination: 'cqc' as const,
          damping: 0.05,
        },
      },
    ],
    loadCombinations: [{ name: 'C1', kind: 'linear-add' as const, factors: { E1: 1.4 } }],
  }
  const baseDerived = testDerived()
  const derived = {
    ...baseDerived,
    model: {
      ...baseDerived.model,
      cases: [{ name: 'E1', type: 'response-spectrum', spec: { type: 'response-spectrum' } }],
    },
  } as unknown as typeof baseDerived
  const baseState = state()
  const result = runConcreteDesign(
    fakeAnalysis({ document: doc, run: testRun('hash-seismic-lambda', seismicCol), derived }),
    { ...baseState, preferences: { ...baseState.preferences, seismicGrade: '二级' } },
    { memberIds: [1] },
  )
  const shear = findCheck(result, 1, 'gb50010-2010.6.3.12-shear')
  assert.ok(shear !== undefined)
  const shearInputs = shear!.inputs as { readonly lambda?: number; readonly lambdaStrong?: number }
  const expectedLambda = 150e3 / (150e3 * 0.46)
  const actualLambda = shearInputs.lambdaStrong ?? shearInputs.lambda ?? 0
  assert.ok(
    Math.abs(actualLambda - expectedLambda) < 1e-4,
    `抗震剪跨比 λ=${actualLambda} 应接近物理值 ${expectedLambda}（而非乘以 γRE,comp/γRE,shear）`,
  )
  const biaxial = findCheck(result, 1, 'gb50010-2010.6.2.21')
  assert.ok(biaxial !== undefined)
  assert.match(String((biaxial!.inputs as Record<string, unknown>)['note'] ?? ''), /6\.2\.19/)
})
