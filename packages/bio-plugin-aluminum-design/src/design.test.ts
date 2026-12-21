import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runAluminumDesign, AluminumDesignError } from './design.ts'
import { emptySidecar } from './sidecar.ts'
import {
  C1_BEAM,
  C1_COLUMN,
  C2_BEAM,
  C2_COLUMN,
  fakeAnalysis,
  testDocument,
  testDocumentWithEnvelope,
  testEnvelopeRun,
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


/* ─────────────── ADR-0075：含反应谱的包络组合（min/max 两支最不利） ─────────────── */

test('包络组合：min/max 两支分别验算，逐判据取更不利；判据并集与分支溯源完整', () => {
  const result = runAluminumDesign(
    fakeAnalysis({ document: testDocumentWithEnvelope(), run: testEnvelopeRun() }),
    STATE,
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
  // 柱 C2（max 支）弱轴 D/C 更大 → 包络控制支为 max。
  assert.equal(envelope.envelopeBranch, 'max')
  const c1Weak = normalC1.checks.find((check) => check.id === 'gb50429-2007.8.2.1-1')
  const c2Weak = normalC2.checks.find((check) => check.id === 'gb50429-2007.8.2.1-1')
  const envelopeWeak = envelope.checks.find((check) => check.id === 'gb50429-2007.8.2.1-1')
  assert.ok(c1Weak !== undefined && c2Weak !== undefined && envelopeWeak !== undefined)
  assert.equal(envelopeWeak.envelopeBranch, 'max')
  close(envelopeWeak.dc, c2Weak.dc ?? Number.NaN)
  // 强轴压弯判据只在 C1 支出现：保留并标 min，不被 max 支缺失顶掉。
  const envelopeStrong = envelope.checks.find((check) => check.id === 'gb50429-2007.8.2.1-3')
  const c1Strong = normalC1.checks.find((check) => check.id === 'gb50429-2007.8.2.1-3')
  assert.ok(envelopeStrong !== undefined && c1Strong !== undefined)
  assert.equal(envelopeStrong.envelopeBranch, 'min')
  close(envelopeStrong.dc, c1Strong.dc ?? Number.NaN)
  const meta = envelopeWeak.inputs['envelope'] as
    | { readonly governingBranch?: string; readonly branches?: readonly { readonly branch: string }[] }
    | undefined
  assert.equal(meta?.governingBranch, 'max')
  assert.deepEqual(meta?.branches?.map((branch) => branch.branch), ['min', 'max'])
  assert.ok(result.notes.some((note) => note.includes('包络组合（ADR-0075）')))
})

test('包络组合：min 支更不利时控制项标为 min', () => {
  const result = runAluminumDesign(
    fakeAnalysis({
      document: testDocumentWithEnvelope(),
      run: testEnvelopeRun({
        min: { column: C2_COLUMN, beam: C2_BEAM },
        max: { column: C1_COLUMN, beam: C1_BEAM },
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
  assert.equal(envelope.envelopeBranch, 'min')
  const check = envelope.checks.find((item) => item.id === 'gb50429-2007.8.2.1-1')
  assert.equal(check?.envelopeBranch, 'min')
  close(column.governing?.dc, check?.dc ?? Number.NaN)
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
