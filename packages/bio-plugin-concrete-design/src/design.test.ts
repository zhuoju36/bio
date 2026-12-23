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
  // 该构件仍有其它组合可算，不算"无结果"；但 biaxial 必须作为主要原因出现。
  const biaxial = result.summary.skipReasons.find((item) => item.category === 'biaxial')
  assert.ok(biaxial !== undefined)
  assert.equal(biaxial?.memberCount, 1)
  assert.match(biaxial?.reason ?? '', /双向/)
})

test('边界：唯一组合双向受力 → 构件无结果，摘要不得当作全部通过', () => {
  // 柱：两轴弯矩同量级，首版单向偏压不适用；只请求 C1，该构件没有任何控制项。
  // 轴力 N=-200kN（受压）；强轴 Mx=+200kN·m、弱轴 My=+100kN·m（>5% 强轴）。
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
  assert.equal(column?.governing, null)
  assert.equal(result.summary.noResultMemberCount, 1)
  assert.equal(result.summary.checkedMemberCount, 1)
  const biaxial = result.summary.skipReasons.find((item) => item.category === 'biaxial')
  assert.ok(biaxial !== undefined)
  assert.equal(biaxial?.memberCount, 1)
  assert.ok((biaxial?.checkCount ?? 0) > 0)
  assert.match(biaxial?.reason ?? '', /双向/)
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
  // 二阶效应导致整根柱跳过；摘要必须带"整根跳过"计数与二阶效应原因。
  assert.equal(result.summary.skippedMemberCount, 1)
  const secondOrder = result.summary.skipReasons.find((item) => item.category === 'second-order')
  assert.ok(secondOrder !== undefined)
  assert.equal(secondOrder?.memberCount, 1)
  assert.match(secondOrder?.reason ?? '', /二阶效应|长细比/)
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
    assert.equal(check.inputs['M'], 350e3)
  }
  const check = eccentric[0]!
  const meta = check.inputs['envelope'] as
    | {
        readonly governingBranch?: string
        readonly branches?: readonly {
          readonly branch: string
          readonly N?: number
          readonly Mx?: number
        }[]
      }
    | undefined
  assert.deepEqual(meta?.branches?.map((branch) => branch.branch), ['min', 'max'])
  assert.equal(meta?.governingBranch, check.envelopeBranch)
  // 两个角点都通过了 |M|=|S_M|+R_M 的弯矩包络：旧 min/max 支在
  // N=−900 kN 上只有 M=250 kN·m，会漏掉这个压缩+最大弯矩角点。
  const minBranch = meta?.branches?.find((branch) => branch.branch === 'min')
  const maxBranch = meta?.branches?.find((branch) => branch.branch === 'max')
  assert.equal(minBranch?.N, -900e3)
  assert.equal(maxBranch?.N, -700e3)
  assert.equal(Math.abs(minBranch?.Mx ?? 0), 350e3)
  assert.equal(Math.abs(maxBranch?.Mx ?? 0), 350e3)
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
