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

import { runSteelDesign, SteelDesignError } from './design.ts'
import { computeDesignSection } from './sections.ts'
import { emptySidecar } from './sidecar.ts'
import { fakeAnalysis, testDocument, testDocumentWithEnvelope, testEnvelopeRun } from './test-support.ts'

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


/* ─────────────── ADR-0075：含反应谱的包络组合（min/max 两支最不利） ─────────────── */

/** 与夹具 C2 相同的端力元组（柱 N=−600 kN、Mx=80、My=30；梁零内力）。 */
const ENVELOPE_C2_COLUMN = [600e3, 0, 0, 0, -30e3, -80e3, -600e3, 0, 0, 0, 30e3, 80e3] as const
const ENVELOPE_C2_BEAM = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const

test('包络组合：min/max 两支分别验算，逐判据取更不利（返回结构保留组合名与普通组合对比）', () => {
  const document = testDocumentWithEnvelope()
  const result = runSteelDesign(
    fakeAnalysis({ document, run: testEnvelopeRun() }),
    STATE,
  )
  assert.deepEqual([...result.combinations].sort(), ['C1', 'C2', 'E1'])
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  const normalC2 = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'C2',
  )
  const envelope = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'E1',
  )
  assert.ok(normalC2 !== undefined && envelope !== undefined)
  assert.equal(normalC2.combinationKind, 'static')
  assert.equal(envelope.combinationKind, 'envelope')
  // max 支是 C2（0.5411），min 支是 C1（0.5028）→ 包络控制项应来自 max 支。
  assert.equal(envelope.envelopeBranch, 'max')
  const envelopeCheck = envelope.checks.find((check) => check.id === 'gb50017-2017.8.2.5-2')
  const normalCheck = normalC2.checks.find((check) => check.id === 'gb50017-2017.8.2.5-2')
  assert.ok(envelopeCheck !== undefined && normalCheck !== undefined)
  assert.equal(envelopeCheck.envelopeBranch, 'max')
  close(envelopeCheck.dc, normalCheck.dc ?? Number.NaN)
  assert.equal(envelope.dc !== null, true)
  // 每判据都带两支溯源，不是悄悄只取 governing。
  const meta = envelopeCheck.inputs['envelope'] as
    | { readonly governingBranch?: string; readonly branches?: readonly { readonly branch: string }[] }
    | undefined
  assert.equal(meta?.governingBranch, 'max')
  assert.deepEqual(meta?.branches?.map((branch) => branch.branch), ['min', 'max'])
})

test('包络组合：min 支更不利时控制项与组合内力明确标为 min，不倒向 max', () => {
  const document = testDocumentWithEnvelope()
  const result = runSteelDesign(
    fakeAnalysis({
      document,
      run: testEnvelopeRun({
        min: { column: ENVELOPE_C2_COLUMN, beam: ENVELOPE_C2_BEAM },
        max: { column: [800e3, 0, 0, 0, 0, -120e3, -800e3, 0, 0, 0, 0, 120e3], beam: [-300e3, 0, 0, 0, 0, -100e3, 300e3, 0, 0, 0, 0, 100e3] },
      }),
    }),
    STATE,
  )
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  const normalC2 = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'C2',
  )
  const envelope = column.stations[0]?.combinations.find(
    (combination) => combination.combination === 'E1',
  )
  assert.ok(normalC2 !== undefined && envelope !== undefined)
  assert.equal(envelope.envelopeBranch, 'min')
  const envelopeCheck = envelope.checks.find((check) => check.id === 'gb50017-2017.8.2.5-2')
  const normalCheck = normalC2.checks.find((check) => check.id === 'gb50017-2017.8.2.5-2')
  assert.ok(envelopeCheck !== undefined && normalCheck !== undefined)
  assert.equal(envelopeCheck.envelopeBranch, 'min')
  close(envelopeCheck.dc, normalCheck.dc ?? Number.NaN)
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
    fakeAnalysis({ document: testDocumentWithEnvelope(), run: testEnvelopeRun() }),
    STATE,
  )
  assert.ok(result.notes.some((note) => note.includes('包络组合（ADR-0075）')))
  assert.ok(result.notes.some((note) => note.includes('E1')))
  const column = result.members.find((member) => member.memberId === 1)
  assert.ok(column !== undefined)
  assert.equal(column.governing?.combination, 'C2')
  assert.equal(column.governing?.combinationKind, 'static')
})
