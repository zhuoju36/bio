import assert from 'node:assert/strict'
import { test } from 'node:test'

import { gammaREFor, runChecksForStation, systemChecks } from './checks.ts'
import type { CheckContext, TimberCheckMember } from './checks.ts'
import type { TimberCheckResult } from './types.ts'
import { compressionStabilityCoefficient } from './stability.ts'

const A = 0.08
const Wx = (0.2 * 0.4 ** 2) / 6
const Wy = (0.4 * 0.2 ** 2) / 6
const Ix = (0.2 * 0.4 ** 3) / 12
const Iy = (0.4 * 0.2 ** 3) / 12
const ix = Math.sqrt(Ix / A)
const iy = Math.sqrt(Iy / A)
const L = 4
const lambdaX = L / ix
const lambdaY = L / iy

function makeMember(overrides: Partial<TimberCheckMember> = {}): TimberCheckMember {
  return {
    memberId: 1,
    name: '构件-1',
    grade: 'TC17',
    gradeGroup: 'A',
    sectionLabel: '矩形 200×400',
    b: 0.2,
    h: 0.4,
    A,
    Wx,
    Wy,
    Ix,
    Iy,
    ix,
    iy,
    length: L,
    l0x: L,
    l0y: L,
    lambdaX,
    lambdaY,
    phiX: compressionStabilityCoefficient(lambdaX, 'TC17'),
    phiY: compressionStabilityCoefficient(lambdaY, 'TC17'),
    strongAxis: 'w',
    strongDepth: 0.4,
    strongWidth: 0.2,
    le: 6,
    lambdaB: Math.sqrt((6 * 0.4) / 0.2 ** 2),
    phiL: 1,
    lateralBracing: 'none',
    lateralSupportSatisfies5_2_3: true,
    elasticModulus: 1e10,
    designElasticModulus: 1e10,
    ft0: 10e6 * 1.1,
    fc0: 16e6 * 1.1,
    fm: 17e6 * 1.1,
    fv: 1.7e6 * 1.1,
    memberCategory: 'main',
    deflectionCategory: 'floor-joist',
    initialEccentricityRatio: 0.05,
    dcLimit: 1,
    ...overrides,
  }
}

function check(forces: Partial<CheckContext['forces']> = {}, overrides: Partial<TimberCheckMember> = {}, options: { seismic?: boolean; considerSeismic?: boolean } = {}) {
  const member = makeMember(overrides)
  const context: CheckContext = {
    member,
    forces: { station: 1, ratio: 0.25, N: 0, Mx: 0, My: 0, Vy: 0, Vz: 0, ...forces },
    combination: 'C1',
    seismic: options.seismic ?? false,
    considerSeismic: options.considerSeismic ?? true,
  }
  return { member, checks: runChecksForStation(context) }
}

const byId = (checks: readonly TimberCheckResult[], id: string): TimberCheckResult | undefined =>
  checks.find((c) => c.id === id)

test('5.1.1 轴心受拉：N/An ≤ ft，D/C 随 N 线性', () => {
  const { checks } = check({ N: 100e3 })
  const result = byId(checks, 'gb50005-2017.5.1.1')
  assert.ok(result !== undefined)
  assert.equal(result.status, 'pass')
  assert.ok(Math.abs(result.demand! - 100e3 / A) < 1e-9)
  assert.ok(Math.abs(result.capacity! - 11e6) < 1e-6)
  assert.ok(Math.abs(result.dc! - 1.25e6 / 11e6) < 1e-12)
  // 受拉时不生成受压判据
  assert.equal(byId(checks, 'gb50005-2017.5.1.2-1'), undefined)
})

test('5.1.2 轴心受压强度 + 两主轴稳定 + 4.3.17 长细比', () => {
  const { checks, member } = check({ N: -100e3 })
  assert.ok(byId(checks, 'gb50005-2017.5.1.2-1') !== undefined)
  const strong = byId(checks, 'gb50005-2017.5.1.2-2.strong')
  const weak = byId(checks, 'gb50005-2017.5.1.2-2.weak')
  const slender = byId(checks, 'gb50005-2017.4.3.17')
  assert.ok(strong !== undefined && weak !== undefined && slender !== undefined)
  assert.ok(Math.abs(strong.demand! - 100e3 / (member.phiX * A)) < 1e-9)
  assert.ok(Math.abs(weak.demand! - 100e3 / (member.phiY * A)) < 1e-9)
  assert.ok(weak.demand! > strong.demand!, '弱轴长细比更大，稳定应力更高')
  assert.equal(slender.status, 'pass')
  assert.ok(Math.abs(slender.dc! - lambdaY / 120) < 1e-12)
  // 超限（λ > 120）→ fail
  const over = check({ N: -100e3 }, { memberCategory: 'main', lambdaX: 130, lambdaY: 130 })
  const overCheck = byId(over.checks, 'gb50005-2017.4.3.17')
  assert.ok(overCheck !== undefined)
  assert.equal(overCheck.status, 'fail')
})

test('5.2.1 受弯强度 + 5.2.1-2 侧向稳定 + 5.2.4 受剪（矩形 τ=1.5V/(b·h)）', () => {
  const { checks } = check({ Mx: 45e3, Vy: 30e3 })
  const bend = byId(checks, 'gb50005-2017.5.2.1-1')
  const lateral = byId(checks, 'gb50005-2017.5.2.1-2')
  const shear = byId(checks, 'gb50005-2017.5.2.4.y')
  assert.ok(bend !== undefined && lateral !== undefined && shear !== undefined)
  assert.ok(Math.abs(bend.demand! - 45e3 / Wx) < 1e-9)
  assert.ok(Math.abs(bend.capacity! - 17e6 * 1.1) < 1e-6)
  assert.equal(lateral.inputs['phiL'], 1)
  assert.ok(Math.abs(shear.demand! - (1.5 * 30e3) / (0.2 * 0.4)) < 1e-9)
  assert.ok(Math.abs(shear.capacity! - 1.7e6 * 1.1) < 1e-6)
})

test('5.2.10 双向受弯交互公式；5.3.1 拉弯；5.3.2/5.3.3 压弯', () => {
  const biaxial = check({ Mx: 20e3, My: 10e3 }).checks
  const interaction = byId(biaxial, 'gb50005-2017.5.2.10-1')
  assert.ok(interaction !== undefined)
  const expected = 20e3 / (Wx * 17e6 * 1.1) + 10e3 / (Wy * 17e6 * 1.1)
  assert.ok(Math.abs(interaction.demand! - expected) < 1e-12)

  const tensionBend = check({ N: 100e3, Mx: 20e3 }).checks
  const tb = byId(tensionBend, 'gb50005-2017.5.3.1')
  assert.ok(tb !== undefined)
  assert.ok(tb.status === 'pass' || tb.status === 'fail')

  const compressionBend = check({ N: -300e3, Mx: 40e3 }).checks
  assert.ok(byId(compressionBend, 'gb50005-2017.5.3.2-1') !== undefined)
  const stab = byId(compressionBend, 'gb50005-2017.5.3.2-2')
  const outPlane = byId(compressionBend, 'gb50005-2017.5.3.3')
  assert.ok(stab !== undefined && outPlane !== undefined)
  assert.ok(stab.inputs['phiM'] !== undefined)
  assert.ok(stab.status === 'pass' || stab.status === 'fail')
})

test('双向压弯显式跳过 5.3 判据并给原因（不按单向近似）', () => {
  const { checks } = check({ N: -300e3, Mx: 20e3, My: 10e3 })
  for (const id of ['gb50005-2017.5.3.2-1', 'gb50005-2017.5.3.2-2', 'gb50005-2017.5.3.3']) {
    const result = byId(checks, id)
    assert.ok(result !== undefined, `缺少 ${id}`)
    assert.equal(result.status, 'skipped')
    assert.match(result.reason ?? '', /双向压弯/)
  }
})

test('λB > 50 且不满足 5.2.3 时侧向稳定显式跳过', () => {
  const { checks } = check(
    { Mx: 45e3 },
    { lambdaB: 60, lateralSupportSatisfies5_2_3: false },
  )
  const lateral = byId(checks, 'gb50005-2017.5.2.1-2')
  assert.ok(lateral !== undefined)
  assert.equal(lateral.status, 'skipped')
  assert.match(lateral.reason ?? '', /50/)
})

test('表 4.2.10 抗震调整：柱/梁 0.80，偏拉/受剪 0.85；非地震不折减', () => {
  assert.equal(gammaREFor('compression', true, true).gammaRE, 0.8)
  assert.equal(gammaREFor('bending', true, true).gammaRE, 0.8)
  assert.equal(gammaREFor('tension', true, true).gammaRE, 0.85)
  assert.equal(gammaREFor('shear', true, true).gammaRE, 0.85)
  assert.equal(gammaREFor('compression', true, false).gammaRE, 1)
  assert.equal(gammaREFor('compression', false, true).gammaRE, 1)

  const seismic = check({ N: -300e3, Mx: 40e3, Vy: 30e3 }, {}, { seismic: true })
  const comp = byId(seismic.checks, 'gb50005-2017.5.1.2-1')
  const shear = byId(seismic.checks, 'gb50005-2017.5.2.4.y')
  assert.ok(comp !== undefined && shear !== undefined)
  assert.equal(comp.inputs['gammaRE'], 0.8)
  assert.equal(shear.inputs['gammaRE'], 0.85)
  assert.ok(Math.abs(comp.capacity! - (16e6 * 1.1) / 0.8) < 1e-6)
})

test('体系/超范围项列出显式省略（连接/防火/振动/胶合木/二阶/双向压弯等）', () => {
  const ids = systemChecks().map((entry) => entry.id)
  assert.ok(ids.includes('gb50005-2017.6'))
  assert.ok(ids.includes('gb50005-2017.10'))
  assert.ok(ids.includes('gb50005-2017.Q'))
  assert.ok(ids.includes('gb50005-2017.second-order'))
  assert.ok(ids.includes('gb50005-2017.biaxial-beam-column'))
  for (const entry of systemChecks()) assert.equal(entry.status, 'skipped')
})
