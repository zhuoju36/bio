/**
 * 设计站编排 + **三个手算例题**（单向压弯、双向压弯、拉弯）。
 *
 * 手算输入固定为 H 400×300×10×16、Q355（t=16 → fy=355、f=305 MPa）、
 * 柱 L=4 m、Kx=Ky=1、两端等弯矩（βmx=βtx=1）；梁 L=6 m。
 *
 * 手算值（用 GB 50017-2017 附录 D / C / 8.2.5 的公式独立复算）：
 *
 * | 例题 | 输入 | 控制 D/C |
 * |---|---|---|
 * | 单向压弯 | N=−800 kN，Mx=120 kN·m | 0.5028（8.2.5-2 平面外） |
 * | 双向压弯 | N=−600 kN，Mx=80，My=30 | 0.5411（8.2.5-2） |
 * | 拉弯 | N=+300 kN，Mx=100 | 0.2319（8.1.1-1 强度） |
 *
 * 容差 1e-3（绝对）：手算中间量保留 4–6 位小数，夹具端力是精确整数。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  runSteelDesign,
  runSteelDesignCompact,
  SteelDesignError,
  SteelDesignScopeError,
  summarizeMemberResults,
} from './design.ts'
import { computeDesignSection } from './sections.ts'
import { emptySidecar } from './sidecar.ts'
import {
  fakeAnalysis,
  testAmplitudeEnvelopeRun,
  testDerived,
  testDocument,
  testDocumentWithEnvelope,
  testEnvelopeRun,
  testRun,
  testScaledDocument,
} from './test-support.ts'

const STATE = emptySidecar('test-steel-doc')

function close(actual: number | null | undefined, expected: number, tolerance = 1e-3): void {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `D/C 不是有限数：${String(actual)}`)
  assert.ok(Math.abs(actual - expected) <= tolerance, `D/C=${actual}，期望 ${expected}（容差 ${tolerance}）`)
}

function governingOf(result: ReturnType<typeof runSteelDesign>, memberId: number) {
  const member = result.members.find((candidate) => candidate.memberId === memberId)
  assert.ok(member !== undefined, `没有构件 ${memberId}`)
  return member.governing
}

test('手算例题 1（单向压弯）：柱 N=−800 kN、Mx=120 kN·m → 控制 D/C≈0.5028（8.2.5-2 平面外）', () => {
  const result = runSteelDesign(fakeAnalysis(), STATE)
  const member = result.members.find((candidate) => candidate.memberId === 1)
  assert.ok(member !== undefined)
  const combo = member.stations[0]?.combinations.find((candidate) => candidate.combination === 'C1')
  assert.ok(combo !== undefined)
  const check = combo.checks.find((candidate) => candidate.id === 'gb50017-2017.8.2.5-2')
  assert.ok(check !== undefined)
  assert.equal(check.provision, 'GB 50017-2017 8.2.5-2')
  close(check.dc, 0.5027877334181317)
  // 构件级控制项是 C2（0.5411），比 C1 的 0.5028 更大。
  assert.equal(member.governing?.combination, 'C2')
})

test('手算例题 2（双向压弯）：柱 N=−600 kN、Mx=80、My=30 → 控制 D/C≈0.5411（8.2.5-2）', () => {
  const result = runSteelDesign(fakeAnalysis(), STATE)
  const member = result.members.find((candidate) => candidate.memberId === 1)
  assert.ok(member !== undefined)
  // 该构件在 C2 的 8.2.5-2。
  const station = member.stations.find((candidate) =>
    candidate.combinations.some((combination) => combination.combination === 'C2'),
  )
  assert.ok(station !== undefined)
  const combination = station.combinations.find((candidate) => candidate.combination === 'C2')
  assert.ok(combination !== undefined)
  const check = combination.checks.find((candidate) => candidate.id === 'gb50017-2017.8.2.5-2')
  assert.ok(check !== undefined)
  close(check.dc, 0.5411227579505177)
})

test('手算例题 3（拉弯）：梁 N=+300 kN、Mx=100 kN·m → 强度 D/C≈0.2319（8.1.1-1）', () => {
  const result = runSteelDesign(fakeAnalysis(), STATE)
  const governing = governingOf(result, 2)
  assert.ok(governing !== null)
  assert.equal(governing.combination, 'C1')
  assert.equal(governing.checkId, 'gb50017-2017.8.1.1-1')
  assert.equal(governing.provision, 'GB 50017-2017 8.1.1-1')
  close(governing.dc, 0.23191963163665635)
})

test('结果结构：构件/站/组合/控制项、summary 与 notes 完整', () => {
  const result = runSteelDesign(fakeAnalysis(), STATE)
  assert.equal(result.members.length, 2)
  assert.equal(result.summary.memberCount, 2)
  assert.equal(result.summary.combinationCount, 2)
  assert.ok(result.summary.checkCount > 0)
  assert.ok(result.summary.maxDc !== null && result.summary.maxDc >= 0.54)
  assert.equal(result.inputHash, 'hash-steel-1')
  assert.ok(result.notes.some((note) => note.includes('GB 50017-2017')))
  assert.ok(result.systemChecks.some((check) => check.id === 'gb50011-2010.5.5.1-drift' && check.status === 'skipped'))
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(column.stations.length, 7)
  assert.equal(column.sectionClass, 'S3')
  assert.ok(column.fy === 355e6 && column.f === 305e6)
  assert.ok(column.points[0][2] === 0 && column.points[1][2] === 4)
})

test('没有求解结果 / 没有组合 / 空派生模型 → 可操作错误（不拿旧结果凑合）', () => {
  assert.throws(
    () => runSteelDesign(fakeAnalysis({ run: undefined }), STATE),
    (error: unknown) => error instanceof SteelDesignError && /没有可用的求解结果/.test(error.message),
  )
  const noCombination = testDocument()
  const document = { ...noCombination, loadCombinations: [] } as typeof noCombination
  assert.throws(
    () => runSteelDesign(fakeAnalysis({ document }), STATE),
    (error: unknown) => error instanceof SteelDesignError && /没有荷载组合/.test(error.message),
  )
  assert.throws(
    () => runSteelDesign(fakeAnalysis({ derived: undefined }), STATE),
    (error: unknown) => error instanceof SteelDesignError && /派生/.test(error.message),
  )
})

test('按需组合：result() 只含工况时，验算读取 resultWithCombinations 的临时视图', () => {
  const port = {
    ...fakeAnalysis({ run: undefined }),
    resultWithCombinations: () => testRun(),
  }
  const result = runSteelDesign(port, STATE)
  assert.equal(result.members.length, 2, '组合按需物化后验算仍有构件结果')
})

test('不适用项逐根跳过并给原因：beta≠0 / 变截面 / 非钢材料', () => {
  const base = testDocument()
  const withBeta = {
    ...base,
    members: base.members.map((member) => (member.id === 1 ? { ...member, beta: 0.2 } : member)),
  } as typeof base
  const result = runSteelDesign(fakeAnalysis({ document: withBeta }), STATE)
  assert.ok(result.members.every((member) => member.memberId !== 1))
  assert.ok(result.skippedMembers.some((entry) => entry.memberId === 1 && /beta/.test(entry.reason)))

  const withTaper = {
    ...base,
    members: base.members.map((member) =>
      member.id === 1
        ? {
            ...member,
            taper: {
              stations: [
                { at: 0, sectionId: 10 },
                { at: 1, sectionId: 10 },
              ],
            },
          }
        : member,
    ),
  } as unknown as typeof base
  const tapered = runSteelDesign(fakeAnalysis({ document: withTaper }), STATE)
  assert.ok(tapered.skippedMembers.some((entry) => entry.memberId === 1 && /变截面/.test(entry.reason)))

  const concrete = {
    ...base,
    materials: [{ id: 20, name: 'C30', kind: 'concrete', E: 3e10 }],
  } as unknown as typeof base
  assert.throws(
    () => runSteelDesign(fakeAnalysis({ document: concrete }), STATE),
    (error: unknown) => error instanceof SteelDesignError && /全部被跳过/.test(error.message),
  )
})

test('v10 不等翼缘 I：几何按真实上下翼缘计算，但稳定 / 分类按单轴对称显式跳过', () => {
  const base = testDocument()
  const document = {
    ...base,
    frameSections: base.frameSections.map((section) => ({
      ...section,
      parts: section.parts.map((part) =>
        part.shape === 'I'
          ? { ...part, bottomFlangeWidth: 0.15, bottomFlangeThickness: 0.01 }
          : part,
      ),
    })),
  } as unknown as typeof base
  assert.throws(
    () => runSteelDesign(fakeAnalysis({ document }), STATE),
    (error: unknown) => {
      assert.ok(error instanceof SteelDesignError)
      assert.match(error.message, /全部被跳过/)
      assert.match(error.message, /单轴对称/)
      assert.match(error.message, /不会用上翼缘冒充全截面/)
      return true
    },
  )
})

test('S5 覆盖项：该构件整根跳过（8.4.2 有效截面法未实现），不静默按全截面算', () => {
  const state = {
    ...STATE,
    memberOverrides: { '1': { sectionClass: 'S5' as const } },
  }
  const result = runSteelDesign(fakeAnalysis(), state)
  assert.ok(result.members.every((member) => member.memberId !== 1))
  const skipped = result.skippedMembers.find((entry) => entry.memberId === 1)
  assert.ok(skipped !== undefined)
  assert.match(skipped.reason, /S5/)
})

test('组合语义：envelope 组合不能沿杆长还原线荷载 → 显式跳过并给可操作原因（不线性累加）', () => {
  const base = testDocument()
  const document = {
    ...base,
    loadCombinations: base.loadCombinations.map((combination) => ({
      ...combination,
      kind: 'envelope' as const,
    })),
  } as unknown as typeof base
  assert.throws(
    () => runSteelDesign(fakeAnalysis({ document }), STATE),
    (error: unknown) => {
      assert.ok(error instanceof SteelDesignError)
      assert.match(error.message, /全部被跳过/)
      assert.match(error.message, /envelope/)
      assert.match(error.message, /linear-add/)
      return true
    },
  )
})

test('截面几何缓存：同一运行里不同设计截面不串用（key = shape + 全参数）', () => {
  const base = testDocument()
  const document = {
    ...base,
    frameSections: [
      ...base.frameSections,
      {
        id: 'sec-11',
        name: '箱形 400×300×12',
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role: 'steel',
            materialId: 'mat-20',
            shape: 'box',
            width: 0.3,
            height: 0.4,
            wallThickness: 0.012,
          },
        ],
      },
    ],
    members: base.members.map((member) =>
      member.id === 2 ? { ...member, sectionId: 'sec-11' } : member,
    ),
  } as typeof base
  const expected = computeDesignSection({
    shape: 'box',
    params: { b: 0.3, h: 0.4, t: 0.012 },
  })
  assert.ok(expected.ok, '箱形截面夹具必须可计算')
  const result = runSteelDesign(fakeAnalysis({ document }), STATE)
  const steelH = result.members.find((member) => member.memberId === 1)
  const steelBox = result.members.find((member) => member.memberId === 2)
  assert.ok(steelH !== undefined && steelBox !== undefined)
  assert.equal(steelH.shape, 'h')
  assert.equal(steelBox.shape, 'box')
  // 缓存按 shape+参数分键；若把 H 的几何串给箱形，这两个值会对不上。
  assert.ok(Math.abs(steelBox.A - expected.A) < 1e-12)
  assert.ok(Math.abs(steelBox.Wx - expected.Wx) < 1e-12)
  assert.ok(Math.abs(steelBox.A - steelH.A) > 1e-6)
})


/* ─────────── ADR-0076：含反应谱的包络组合（真实 S±R，只对 S 做静力采样） ─────────── */

const ZERO_BEAM = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const

/**
 * 非平衡的 RSA 幅值：只在 i 端有剪力、j 端为 0。
 * 它只作为 R 叠加；若把 min/max 原始端力当静力状态，闭合检查必然失败。
 */
const NON_EQUILIBRIUM_AMPLITUDE_COLUMN = [0, 5e3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const

/**
 * 控制角点覆盖的 RSA 幅值：柱 N 幅值 100 kN、Mx 幅值 50 kN·m。
 * S（C1）为 N=−800 kN、Mx=+120 kN·m，因此两个 N 角点为 −900/−700 kN，
 * 二者弯矩幅值都应是 |S_M|+R_M=170 kN·m（而不是旧 min/max 支的 70/170 相关角点）。
 */
const CORNER_AMPLITUDE_COLUMN = [100e3, 0, 0, 0, 0, 50e3, 100e3, 0, 0, 0, 0, 50e3] as const

test('包络组合（真实 S±R）：静力均值 S 通过闭合采样，不把非平衡 min/max 当静力状态', () => {
  const document = testDocumentWithEnvelope()
  const result = runSteelDesign(
    fakeAnalysis({
      document,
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
  assert.equal(
    column.warnings.some((warning) => warning.includes('组合 E1') && warning.includes('不自洽')),
    false,
  )
})

test('包络组合控制角点：N 取 S_N±R_N，弯矩取 |S_M|+R_M（不遗漏压缩+最大弯矩角点）', () => {
  const document = testDocumentWithEnvelope()
  const result = runSteelDesign(
    fakeAnalysis({
      document,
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
  // 两个角点的 N 是 S_N−R_N 与 S_N+R_N。
  const compressionChecks = envelope.checks.filter(
    (check) => typeof check.inputs['N'] === 'number' && check.inputs['N'] < 0,
  )
  assert.ok(compressionChecks.length > 0)
  assert.ok(
    compressionChecks.some((check) => check.inputs['N'] === -900e3),
    'min 角点 N=S_N−R_N=−900 kN 必须被验算',
  )
  for (const check of compressionChecks) {
    assert.equal(
      Math.abs(Number(check.inputs['Mx'])),
      170e3,
      '每个角点的弯矩都应取 |S_M|+R_M=170 kN·m，不能按 min/max 分支相关性只取 70 kN·m',
    )
  }
  const check = compressionChecks[0]!
  const meta = check.inputs['envelope'] as
    | { readonly governingBranch?: string; readonly branches?: readonly { readonly branch: string }[] }
    | undefined
  assert.deepEqual(meta?.branches?.map((branch) => branch.branch), ['min', 'max'])
  assert.equal(meta?.governingBranch, check.envelopeBranch)
})

test('包络组合缺支端力：整条组合显式跳过并说明 min/max 支缺失，不补零、不只用另一支', () => {
  const document = testDocumentWithEnvelope()
  const result = runSteelDesign(
    fakeAnalysis({ document, run: testEnvelopeRun({ min: null }) }),
    STATE,
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(
    column.stations.some((station) =>
      station.combinations.some((combination) => combination.combination === 'E1'),
    ),
    false,
  )
  assert.ok(
    column.warnings.some(
      (warning) => warning.includes('组合 E1（min 支）') && warning.includes('缺少局部端力'),
    ),
  )
  // 普通组合不受影响（不回归）。
  assert.ok(
    column.stations.some((station) =>
      station.combinations.some((combination) => combination.combination === 'C1'),
    ),
  )
  // 另一支即使有完整端力，也不得产出 E1 的验算结论。
  const summaries = column.stations.flatMap((station) => station.combinations)
  assert.equal(summaries.some((combination) => combination.combination === 'E1'), false)
})

test('包络组合：结果 notes 明确说明包络语义，普通组合组合名/控制项不回归', () => {
  const result = runSteelDesign(
    fakeAnalysis({
      document: testDocumentWithEnvelope(),
      run: testAmplitudeEnvelopeRun({
        amplitude: { column: NON_EQUILIBRIUM_AMPLITUDE_COLUMN, beam: ZERO_BEAM },
      }),
    }),
    STATE,
  )
  assert.ok(result.notes.some((note) => note.includes('包络组合（ADR-0075）')))
  assert.ok(result.notes.some((note) => note.includes('E1')))
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(column.governing?.combination, 'C2')
  assert.equal(column.governing?.combinationKind, 'static')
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
  const result = runSteelDesign(
    fakeAnalysis({ document, run: testRun('hash-ramp-steel', undefined, rampBeam), derived }),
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

/* ───────────────────────── B-13 结果体积/范围保护 ───────────────────────── */

test('B-13：紧凑结果丢掉逐站判据与 inputs，只留控制判据摘要（完整结果仍可供详情重算）', () => {
  const full = runSteelDesign(fakeAnalysis(), STATE)
  const compact = runSteelDesignCompact(fakeAnalysis(), STATE)
  const fullMember = full.members.find((member) => member.memberId === 1)
  const compactMember = compact.members.find((member) => member.memberId === 1)
  assert.ok(fullMember !== undefined && compactMember !== undefined)
  const fullCombo = fullMember.stations[0]?.combinations[0]
  const compactCombo = compactMember.stations[0]?.combinations[0]
  assert.ok(fullCombo !== undefined && compactCombo !== undefined)
  assert.ok(fullCombo.checks.length > 0, '完整结果要有判据')
  assert.equal(compactCombo.checks.length, 0, '紧凑结果不保留判据数组')
  assert.ok(compactCombo.governingCheck !== undefined, '紧凑结果要有控制判据摘要')
  assert.equal(
    compactCombo.governingCheck?.id,
    compactMember.governing?.checkId,
    '控制判据摘要与构件控制项一致',
  )
  assert.ok(compactMember.governing !== null, '构件控制项保留')
  assert.ok(
    JSON.stringify(compact).length < JSON.stringify(full).length,
    '紧凑结果序列化体积必须小于完整结果',
  )
  assert.equal(fullMember.role, compactMember.role)
})

test('B-13：默认范围保护在 构件×组合 超限时抛 413 级错误；allowLarge 才放行', () => {
  const document = testScaledDocument(1501, 100) // 150,100 > 150,000
  assert.throws(
    () => runSteelDesign(fakeAnalysis({ document }), STATE),
    (error: unknown) =>
      error instanceof SteelDesignScopeError &&
      /范围过大/.test(error.message) &&
      /memberIds/.test(error.message) &&
      /allowLarge/.test(error.message),
  )
  // 显式全量放行范围保护；本夹具只有前两根构件能出结果，其余因无派生单元跳过。
  const full = runSteelDesign(fakeAnalysis({ document }), STATE, { allowLarge: true })
  assert.equal(full.summary.memberCount, 2)
})

test('B-13：范围保护按 站×组合 估算，阈值边界（714×100 站通过、715×100 站触发）', () => {
  const pass = runSteelDesign(fakeAnalysis({ document: testScaledDocument(714, 100) }), STATE)
  assert.equal(pass.summary.memberCount, 2, '低于阈值时应正常进入计算（夹具只有前两根有单元）')
  assert.throws(
    () => runSteelDesign(fakeAnalysis({ document: testScaledDocument(715, 100) }), STATE),
    (error: unknown) => error instanceof SteelDesignScopeError && /站-组合/.test(error.message),
  )
})

/* ───────────────────────── B-14 口径 ───────────────────────── */

test('B-14：汇总区分构件级失败与判据条目失败；越界哨兵不参与 maxDc', () => {
  // 只构造 summarizeMemberResults 读取的字段，避免复制整份结果类型。
  const member = {
    memberId: 1,
    name: '测试构件',
    stations: [
      {
        station: 0,
        ratio: 0,
        combinations: [
          {
            combination: 'C1',
            checks: [
              { id: 'a', label: 'a', provision: 'p', mandatory: [], status: 'pass', dc: 0.5, inputs: {} },
              { id: 'b', label: 'b', provision: 'p', mandatory: [], status: 'fail', dc: 1.2, inputs: {} },
              {
                id: 'c',
                label: 'c',
                provision: 'p',
                mandatory: [],
                status: 'fail',
                dc: Number.MAX_VALUE,
                outOfDomain: true,
                inputs: {},
              },
              { id: 'd', label: 'd', provision: 'p', mandatory: [], status: 'skipped', dc: null, inputs: {} },
            ],
          },
        ],
      },
    ],
    governing: { checkId: 'b', dc: 1.2 },
  } as unknown as import('./types.ts').SteelMemberResult
  const summary = summarizeMemberResults([member], 1)
  assert.equal(summary.memberCount, 1)
  assert.equal(summary.failedMemberCount, 1, '至少一条判据 fail 的构件只有 1 根')
  assert.equal(summary.failedCheckEntryCount, 2, '判据条目失败数仍是 2（含越界条目）')
  assert.equal(summary.failCount, summary.failedCheckEntryCount)
  assert.equal(summary.outOfDomainCount, 1, 'MAX_VALUE 哨兵单列')
  assert.equal(summary.maxDc, 1.2, 'maxDc 不得被 MAX_VALUE 污染')
  assert.equal(summary.checkedMemberCount, 1)
  assert.equal(summary.passedMemberCount, 0, '有 fail 判据的构件不计入通过')
  assert.equal(summary.checkCount, 4)
})

test('B-14：构件角色可由覆盖项显式指定；auto 对纯轴心受力构件按弦杆/支撑判定', () => {
  // 梁改为纯轴心受拉（N=+300 kN，弯矩 0）。
  const beamTension = [-300e3, 0, 0, 0, 0, 0, 300e3, 0, 0, 0, 0, 0] as const
  const auto = runSteelDesign(fakeAnalysis({ run: testRun('hash-steel-1', undefined, beamTension) }), STATE)
  const autoBeam = auto.members.find((member) => member.memberId === 2)
  assert.ok(autoBeam !== undefined)
  assert.equal(autoBeam.role, 'chord', '水平、纯轴心的构件应自动识别为桁架弦杆')
  assert.ok(autoBeam.warnings.some((text) => /自动判定/.test(text)))
  const autoChecks = autoBeam.stations.flatMap((station) =>
    station.combinations.flatMap((combination) => combination.checks.map((check) => check.id)),
  )
  assert.ok(autoChecks.includes('gb50017-2017.7.1.1'), '轴心受拉按 7.1.1')
  assert.ok(!autoChecks.some((id) => id.startsWith('gb50017-2017.8.2.')), '不得再套梁的压弯稳定')

  // 显式 memberRole=brace 优先于自动判定。
  const explicit = runSteelDesign(fakeAnalysis({ run: testRun('hash-steel-1', undefined, beamTension) }), {
    ...STATE,
    memberOverrides: { '2': { memberRole: 'brace' } },
  })
  const explicitBeam = explicit.members.find((member) => member.memberId === 2)
  assert.ok(explicitBeam !== undefined)
  assert.equal(explicitBeam.role, 'brace')
})

test('B-14：纯轴组合 + 微小弯曲主导组合不能被 auto 误判为轴心构件（逐站/组合判定）', () => {
  // C1：纯轴心受拉（N=+300 kN，M=0）；C2：N=0、Mx=1 kN·m。
  // 弯矩取 1 kN·m（不是 100）：旧实现按跨组合 maxAxial/maxBending 比较时，
  // 会把这一微小弯曲也吞进 5% 判据而误判 chord；新实现逐站/组合检查必判 beam。
  // 该用例在旧实现下会失败，不是"旧实现也能过"的空断言。
  const axialTension = [-300e3, 0, 0, 0, 0, 0, 300e3, 0, 0, 0, 0, 0] as const
  const bendingOnly = [0, 0, 0, 0, 0, -1e3, 0, 0, 0, 0, 0, 1e3] as const
  const result = runSteelDesign(
    fakeAnalysis({ run: testRun('hash-steel-1', undefined, axialTension, bendingOnly) }),
    STATE,
  )
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(beam !== undefined)
  assert.equal(beam.role, 'beam', '任一站/组合弯曲主导就保持梁角色')
  assert.ok(!beam.warnings.some((text) => /自动判定/.test(text)))
})

test('B-14 审计：显式 chord/brace + 显著弯矩 + 截面 S5 不得绕过 8.4.x 按全截面算', () => {
  // N=-300 kN 且 Mx=50 kN·m（弯曲应力远大于轴向应力的 5%），显式 brace；
  // 设计截面用薄壁 H（翼缘/腹板宽厚比达到 S5，sectionClass 仍为 auto）。
  const beamCompressionMoment = [300e3, 0, 0, 0, 0, -50e3, -300e3, 0, 0, 0, 0, 50e3] as const
  const result = runSteelDesign(
    fakeAnalysis({ run: testRun('hash-steel-1', undefined, beamCompressionMoment) }),
    {
      ...STATE,
      memberOverrides: {
        '2': {
          memberRole: 'brace',
          designSection: { shape: 'h', params: { h: 0.4, b: 0.4, tw: 0.008, tf: 0.01 } },
        },
      },
    },
  )
  const member = result.members.find((candidate) => candidate.memberId === 2)
  assert.ok(member !== undefined)
  assert.equal(member.role, 'brace')
  assert.equal(member.sectionClass, 'S5', '薄壁截面应自动分类到 S5')
  const ids = member.stations.flatMap((station) =>
    station.combinations.flatMap((combination) => combination.checks.map((check) => check.id)),
  )
  assert.ok(ids.includes('gb50017-2017.8.4.1'), '显著弯矩的 S5 站必须保留 8.4.x 处理')
  assert.ok(!ids.some((id) => id.startsWith('gb50017-2017.8.1.')), '不得按全截面做 8.1.1')
  assert.ok(!ids.some((id) => id.startsWith('gb50017-2017.8.2.')), '不得按全截面做 8.2.x')
  assert.ok(!ids.includes('gb50017-2017.7.2.1'), 'S5 短接时不应再输出 7.x 结论')
})

test('B-14：轴心受压构件的 auto 角色走 7.2.1 稳定、7.3.1 局部稳定与 7.4.6 长细比', () => {
  // 梁改为纯轴心受压（N=-300 kN，弯矩 0）。
  const beamCompression = [300e3, 0, 0, 0, 0, 0, -300e3, 0, 0, 0, 0, 0] as const
  const result = runSteelDesign(
    fakeAnalysis({ run: testRun('hash-steel-1', undefined, beamCompression) }),
    STATE,
  )
  const beam = result.members.find((member) => member.memberId === 2)
  assert.ok(beam !== undefined)
  assert.equal(beam.role, 'chord')
  // 该 H 截面按纯压分类为 S5；轴心角色不得因此短接 7.x 检查。
  assert.equal(beam.sectionClass, 'S5', '表 3.5.1 分类仍可展示')
  const comboIds = beam.stations.flatMap((station) =>
    station.combinations.flatMap((combination) => combination.checks.map((check) => check.id)),
  )
  assert.ok(!comboIds.includes('gb50017-2017.8.4.1'), '轴心角色不应只剩 8.4.1 skipped 短路')
  assert.ok(comboIds.includes('gb50017-2017.7.2.1'), '轴心受压整体稳定')
  assert.ok(comboIds.includes('gb50017-2017.7.3.1'), '轴压局部稳定')
  assert.ok(comboIds.includes('gb50017-2017.7.4.6'), '受压容许长细比')
  assert.ok(!comboIds.some((id) => id.startsWith('gb50017-2017.8.2.')), '不套梁/压弯稳定')

  // 显式 memberRole=brace 同样不因 S5 短接（sectionClass 仍为 auto）。
  const explicit = runSteelDesign(
    fakeAnalysis({ run: testRun('hash-steel-1', undefined, beamCompression) }),
    { ...STATE, memberOverrides: { '2': { memberRole: 'brace' } } },
  )
  const brace = explicit.members.find((member) => member.memberId === 2)
  assert.ok(brace !== undefined)
  assert.equal(brace.role, 'brace')
  assert.equal(brace.sectionClass, 'S5')
  const braceIds = brace.stations.flatMap((station) =>
    station.combinations.flatMap((combination) => combination.checks.map((check) => check.id)),
  )
  assert.ok(braceIds.includes('gb50017-2017.7.2.1'))
  assert.ok(braceIds.includes('gb50017-2017.7.3.1'))
  assert.ok(braceIds.includes('gb50017-2017.7.4.6'))
})
