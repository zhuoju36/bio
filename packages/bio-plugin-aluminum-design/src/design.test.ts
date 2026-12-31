import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runAluminumDesign, AluminumDesignError } from './design.ts'
import { emptySidecar } from './sidecar.ts'
import {
  fakeAnalysis,
  testAmplitudeEnvelopeRun,
  testDerived,
  testDocument,
  testDocumentWithEnvelope,
  testEnvelopeRun,
  testRun,
} from './test-support.ts'

const STATE = emptySidecar('test-aluminum-doc')

function close(actual: number | null | undefined, expected: number, tolerance = 1e-9): void {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `D/C 不是有限数：${String(actual)}`)
  assert.ok(Math.abs(actual - expected) <= tolerance, `D/C=${actual}，期望 ${expected}`)
}

test('设计结果：框架构件/站/组合/控制项完整，规范化引用 GB 50429', () => {
  const result = runAluminumDesign(fakeAnalysis(), STATE)
  assert.equal(result.documentGuid, 'test-aluminum-doc')
  assert.equal(result.inputHash, 'hash-aluminum-1')
  assert.equal(result.members.length, 2)
  assert.equal(result.summary.memberCount, 2)
  assert.equal(result.summary.combinationCount, 2)
  assert.ok(result.summary.checkCount > 0)
  assert.ok(result.notes.some((note) => note.includes('GB 50429-2007')))
  assert.ok(result.notes.some((note) => note.includes('不复用') && note.includes('GB 50017-2017')))
  assert.ok(result.systemChecks.some((check) => check.id === 'gb50429-2007.4.4.1-deformation' && check.status === 'skipped'))
  assert.ok(result.members.every((member) => member.stations.every((station) =>
    station.combinations.every((combination) => combination.checks.every((check) => !check.provision.includes('GB 50017'))),
  )))
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(column.grade, '6061-T6')
  assert.equal(column.hardening, 'weak')
  assert.equal(column.f, 200e6)
  assert.equal(column.f02, 240e6)
  assert.equal(column.gammaX, 1)
  assert.equal(column.gammaY, 1.05)
  assert.equal(column.points[0][2], 0)
  assert.equal(column.points[1][2], 4)
  assert.ok(column.stations.length >= 2)
})

test('手算包络：柱 C1 单向压弯与 C2 弱轴压弯的控制 D/C', () => {
  const result = runAluminumDesign(fakeAnalysis(), STATE)
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  const station = column.stations[0]
  assert.ok(station !== undefined)
  const c1 = station.combinations.find((combination) => combination.combination === 'C1')
  const c2 = station.combinations.find((combination) => combination.combination === 'C2')
  assert.ok(c1 !== undefined && c2 !== undefined)
  close(c1.checks.find((check) => check.id === 'gb50429-2007.8.2.1-3')?.dc, 1.4098925377144556)
  close(c1.checks.find((check) => check.id === 'gb50429-2007.8.2.1-1')?.dc, 0.5665585073734178)
  close(c1.checks.find((check) => check.id === 'gb50429-2007.7.2.1')?.dc, 0.9130312213060681)
  // C2 只绕弱轴：出现 8.2.1-1（弱轴）与 8.2.1-3 无关；不出现 8.2.2
  close(c2.checks.find((check) => check.id === 'gb50429-2007.8.2.1-1')?.dc, 1.6664247427766121)
  assert.ok(!c2.checks.some((check) => check.id === 'gb50429-2007.8.2.1-3'))
  assert.ok(!c2.checks.some((check) => check.id === 'gb50429-2007.8.2.2'))
  assert.equal(column.governing?.combination, 'C2')
  assert.equal(column.governing?.checkId, 'gb50429-2007.8.2.1-1')
  close(column.governing?.dc, 1.6664247427766121)
})

test('拉弯梁 C1：D/C 由 8.1.1 控制（7.1.1 同时给出）', () => {
  const result = runAluminumDesign(fakeAnalysis(), STATE)
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(beam !== undefined)
  const c1 = beam.stations[0]?.combinations.find((combination) => combination.combination === 'C1')
  assert.ok(c1 !== undefined)
  close(c1.checks.find((check) => check.id === 'gb50429-2007.7.1.1')?.dc, 0.09328358208955224)
  close(c1.checks.find((check) => check.id === 'gb50429-2007.8.1.1')?.dc, 0.5054173874656822)
  assert.equal(beam.governing?.checkId, 'gb50429-2007.8.1.1')
  close(beam.governing?.dc, 0.5054173874656822)
})

test('没有求解结果 / 没有组合 / 空派生模型 → 可操作错误（不拿旧结果凑合）', () => {
  assert.throws(
    () => runAluminumDesign(fakeAnalysis({ run: undefined }), STATE),
    (error: unknown) => error instanceof AluminumDesignError && /没有可用的求解结果/.test(error.message),
  )
  const base = testDocument()
  const noCombination = { ...base, loadCombinations: [] } as typeof base
  assert.throws(
    () => runAluminumDesign(fakeAnalysis({ document: noCombination }), STATE),
    (error: unknown) => error instanceof AluminumDesignError && /没有荷载组合/.test(error.message),
  )
  assert.throws(
    () => runAluminumDesign(fakeAnalysis({ derived: undefined }), STATE),
    (error: unknown) => error instanceof AluminumDesignError && /派生/.test(error.message),
  )
})

test('按需组合：result() 只含工况时，验算读取 resultWithCombinations 的临时视图', () => {
  const port = {
    ...fakeAnalysis({ run: undefined }),
    resultWithCombinations: () => testRun(),
  }
  const result = runAluminumDesign(port, STATE)
  assert.ok(result.members.length > 0, '组合按需物化后验算仍有构件结果')
})

test('不适用项逐根跳过：beta≠0、变截面、非铝合金材料 → 给出原因', () => {
  const base = testDocument()
  const withBeta = {
    ...base,
    members: base.members.map((member) => (member.id === 1 ? { ...member, beta: 0.2 } : member)),
  } as typeof base
  const betaResult = runAluminumDesign(fakeAnalysis({ document: withBeta }), STATE)
  assert.ok(betaResult.members.every((member) => member.memberId !== 1))
  assert.ok(betaResult.skippedMembers.some((entry) => entry.memberId === 1 && /beta/.test(entry.reason)))

  const withTaper = {
    ...base,
    members: base.members.map((member) =>
      member.id === 1
        ? { ...member, taper: { stations: [{ at: 0, sectionId: 10 }, { at: 1, sectionId: 10 }] } }
        : member,
    ),
  } as unknown as typeof base
  const taperResult = runAluminumDesign(fakeAnalysis({ document: withTaper }), STATE)
  assert.ok(taperResult.skippedMembers.some((entry) => entry.memberId === 1 && /变截面/.test(entry.reason)))

  const concrete = {
    ...base,
    materials: [{ id: 'mat-20', name: 'C30', kind: 'concrete', grade: 'C30', elastic: { E: 3e7, nu: 0.2, density: 2500 } }],
  } as unknown as typeof base
  assert.throws(
    () => runAluminumDesign(fakeAnalysis({ document: concrete }), STATE),
    (error: unknown) => error instanceof AluminumDesignError && /全部被跳过/.test(error.message),
  )
})

test('不支持的截面/牌号显式跳过或拒绝（不按 H 形等效、不猜牌号）', () => {
  const base = testDocument()
  const tee = {
    ...base,
    frameSections: base.frameSections.map((section) => ({
      ...section,
      parts: section.parts.map((part) =>
        part.shape === 'I' ? { ...part, shape: 'tee', flangeWidth: 0.15 } : part,
      ),
    })),
  } as unknown as typeof base
  assert.throws(
    () => runAluminumDesign(fakeAnalysis({ document: tee }), STATE),
    (error: unknown) => error instanceof AluminumDesignError && /全部被跳过/.test(error.message) && /T 形/.test(error.message),
  )

  const unknownGrade = {
    ...base,
    materials: base.materials.map((material) => ({ ...material, grade: '6063A-T5' })),
  } as unknown as typeof base
  assert.throws(
    () => runAluminumDesign(fakeAnalysis({ document: unknownGrade }), STATE),
    (error: unknown) => error instanceof AluminumDesignError && /全部被跳过/.test(error.message) && /6063A-T5|首版只收录/.test(error.message),
  )
})

test('v10 不等翼缘 I：单轴对称显式跳过，不按上翼缘冒充全截面', () => {
  const base = testDocument()
  const asymmetric = {
    ...base,
    frameSections: base.frameSections.map((section) => ({
      ...section,
      parts: section.parts.map((part) =>
        part.shape === 'I'
          ? { ...part, bottomFlangeWidth: 0.08, bottomFlangeThickness: 0.008 }
          : part,
      ),
    })),
  } as unknown as typeof base
  assert.throws(
    () => runAluminumDesign(fakeAnalysis({ document: asymmetric }), STATE),
    (error: unknown) => {
      assert.ok(error instanceof AluminumDesignError)
      assert.match(error.message, /全部被跳过/)
      assert.match(error.message, /单轴对称/)
      assert.match(error.message, /不会用上翼缘冒充全截面/)
      return true
    },
  )
})

test('非铝合金材料（kind 不是 aluminum）即使牌号字符串像铝合金也拒绝', () => {
  const base = testDocument()
  const steel = {
    ...base,
    materials: base.materials.map((material) => ({ ...material, kind: 'steel' })),
  } as unknown as typeof base
  assert.throws(
    () => runAluminumDesign(fakeAnalysis({ document: steel }), STATE),
    (error: unknown) => error instanceof AluminumDesignError && /不是 aluminum/.test(error.message),
  )
})


/* ─────────── ADR-0076：含反应谱的包络组合（真实 S±R，只对 S 做静力采样） ─────────── */

const ZERO_BEAM = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const
/** 非平衡 RSA 幅值：只在 i 端有剪力、j 端为 0；只有拆出 S 后才能闭合采样。 */
const NON_EQUILIBRIUM_AMPLITUDE_COLUMN = [0, 2e3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const
/** S=C1 柱 N=−200 kN、Mx=20 kN·m；幅值 N=50 kN、Mx=10 kN·m。 */
const CORNER_AMPLITUDE_COLUMN = [50e3, 0, 0, 0, 0, 10e3, 50e3, 0, 0, 0, 0, 10e3] as const

test('包络组合（真实 S±R）：静力均值 S 通过闭合采样，不把非平衡 min/max 当静力状态', () => {
  const result = runAluminumDesign(
    fakeAnalysis({
      document: testDocumentWithEnvelope(),
      run: testAmplitudeEnvelopeRun({
        amplitude: { column: NON_EQUILIBRIUM_AMPLITUDE_COLUMN, beam: ZERO_BEAM },
      }),
    }),
    STATE,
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
  const result = runAluminumDesign(
    fakeAnalysis({
      document: testDocumentWithEnvelope(),
      run: testAmplitudeEnvelopeRun({
        amplitude: { column: CORNER_AMPLITUDE_COLUMN, beam: ZERO_BEAM },
      }),
    }),
    STATE,
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  const envelope = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'E1',
  )
  assert.ok(envelope !== undefined)
  // 组合强度判据 8.1.1 的输入同时含 N 与 Mx：压缩 N 角点应取 S_N−R_N=−250 kN，
  // 且弯矩为 |S_M|+R_M=30 kN·m（旧 min/max 支在这一 N 上只有 10 kN·m）。
  const combined = envelope.checks.filter((check) => check.id === 'gb50429-2007.8.1.1')
  assert.ok(combined.length > 0)
  const compressionCombined = combined.filter(
    (check) => typeof check.inputs['N'] === 'number' && check.inputs['N'] < 0,
  )
  assert.ok(compressionCombined.length > 0)
  assert.ok(
    compressionCombined.some((check) => check.inputs['N'] === -250e3),
    'min 角点 N=S_N−R_N=−250 kN 必须被验算',
  )
  for (const check of compressionCombined) {
    assert.equal(Math.abs(Number(check.inputs['Mx'])), 30e3)
  }
  const check = compressionCombined[0]!
  const meta = check.inputs['envelope'] as
    | { readonly governingBranch?: string; readonly branches?: readonly { readonly branch: string }[] }
    | undefined
  assert.deepEqual(meta?.branches?.map((branch) => branch.branch), ['min', 'max'])
  assert.equal(meta?.governingBranch, check.envelopeBranch)
})

test('包络组合缺支端力：整条组合显式跳过并给原因，不补零、不拿另一支顶替', () => {
  const result = runAluminumDesign(
    fakeAnalysis({ document: testDocumentWithEnvelope(), run: testEnvelopeRun({ max: null }) }),
    STATE,
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.ok(
    column.warnings.some(
      (warning) => warning.includes('组合 E1（max 支）') && warning.includes('缺少局部端力'),
    ),
  )
  const all = column.stations.flatMap((station) => station.combinations)
  assert.equal(all.some((combination) => combination.combination === 'E1'), false)
  assert.ok(all.some((combination) => combination.combination === 'C1'))
})

/* ───── issue #1 item 1：组合跨间荷载必须取自派生后的 ElementLoad（含 ramp） ───── */

test('回归：梯形 ElementLoad（load-only 面导荷）驱动梁验算，不再因不自洽整条跳过', () => {
  // 简支梁 L=6m、局部 v 向三角形荷载 0 → −20 kN/m；端力 i 剪力 +20 kN、
  // j 端局部力 +40 kN，跨中 Mx=45 kN·m。
  const rampBeam = [0, 20e3, 0, 0, 0, 0, 0, 40e3, 0, 0, 0, 0] as const
  const base = testDocument()
  const document = {
    ...base,
    loadCombinations: [
      { name: 'C1', kind: 'linear-add' as const, factors: { L1: 1 } },
      // C2 不引用工况：保留原端力组合，避免与这条三角形荷载混算。
      { name: 'C2', kind: 'linear-add' as const, factors: {} },
    ],
  }
  const baseDerived = testDerived()
  const derived = {
    ...baseDerived,
    model: {
      ...baseDerived.model,
      cases: [
        {
          name: 'L1',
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
  const result = runAluminumDesign(
    fakeAnalysis({ document, run: testRun('hash-ramp-aluminum', undefined, rampBeam), derived }),
    STATE,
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
