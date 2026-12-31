import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runChecksForStation } from './checks.ts'
import type { CheckContext, CheckMember } from './checks.ts'
import { aluminumStrength } from './materials.ts'
import { computeDesignSection } from './sections.ts'
import type { DesignSectionShape } from './types.ts'

const H = { h: 0.2, b: 0.15, tw: 0.01, tf: 0.012 }

function memberOf(shape: DesignSectionShape, params: Record<string, number>, length = 4): CheckMember {
  const section = computeDesignSection({ shape, params })
  assert.ok(section.ok, '测试截面必须可计算')
  const strength = aluminumStrength('6061-T6', section.thicknessMm)
  assert.ok(strength !== undefined)
  return {
    memberId: 1,
    name: '测试构件',
    role: 'beam',
    shape,
    section,
    grade: '6061-T6',
    strength,
    hardening: strength.hardening,
    elasticModulus: 7e10,
    shearModulus: 2.7e10,
    Kx: 1,
    Ky: 1,
    L0x: length,
    L0y: length,
    lambdaX: length / section.ix,
    lambdaY: length / section.iy,
    beta1: 1,
    betaMx: null,
    betaMy: null,
    dcLimit: 1,
    length,
  }
}

function contextOf(member: CheckMember, N: number, Mx: number, My: number): CheckContext {
  return {
    member,
    forces: { station: 0, ratio: 0, N, Mx, My, Vy: 0, Vz: 0 },
    beta: { mx: 1, my: 1, source: 'test' },
    combination: 'C1',
    spanLoadKind: 'none',
  }
}

function checkById(checks: ReturnType<typeof runChecksForStation>, id: string) {
  const matches = checks.filter((check) => check.id === id)
  assert.ok(matches.length > 0, `缺少判据 ${id}；实际 ${checks.map((c) => c.id).join(', ')}`)
  return matches[0]!
}

test('轴心受拉强度 7.1.1：D/C = N/(A·f)', () => {
  const member = memberOf('h', H)
  const checks = runChecksForStation(contextOf(member, 500e3, 0, 0))
  const check = checkById(checks, 'gb50429-2007.7.1.1')
  assert.equal(check.provision, 'GB 50429-2007 7.1.1')
  assert.equal(check.status, 'pass')
  assert.ok(Math.abs(check.dc! - 500e3 / (member.section.A * 200e6)) < 1e-12)
})

test('受弯强度 6.1.1 + 整体稳定 6.2.2（N=0，绕强轴）', () => {
  const member = memberOf('h', H)
  const checks = runChecksForStation(contextOf(member, 0, 30e3, 0))
  const strength = checkById(checks, 'gb50429-2007.6.1.1')
  assert.ok(Math.abs(strength.dc! - 30e3 / (member.section.Wx * 200e6)) < 1e-12)
  const stability = checkById(checks, 'gb50429-2007.6.2.2')
  assert.equal(stability.provision, 'GB 50429-2007 6.2.2 / 附录 C')
  // 同一根 H、L=4 m、β1=1 的附录 C φb = 0.552983…（见 stability.test.ts 独立复算）
  assert.ok(Math.abs(stability.dc! - 30e3 / (0.5529830179512748 * member.section.Wx * 200e6)) < 1e-9)
  assert.equal(stability.inputs['closed'], false)
})

test('仅绕弱轴受弯的梁：只做强度 6.1.1，不套 6.2.2 强轴弯扭公式', () => {
  const member = memberOf('h', H)
  const checks = runChecksForStation(contextOf(member, 0, 0, 5e3))
  assert.ok(checks.some((check) => check.id === 'gb50429-2007.6.1.1'))
  assert.ok(!checks.some((check) => check.id === 'gb50429-2007.6.2.2'))
})

test('压弯（绕强轴）：7.1.2、7.2.1、8.1.1、8.2.1-1 与 8.2.1-3 均出现；D/C 与手算一致', () => {
  const member = memberOf('h', H)
  const checks = runChecksForStation(contextOf(member, -200e3, 20e3, 0))
  assert.ok(Math.abs(checkById(checks, 'gb50429-2007.7.1.2').dc! - 200e3 / (member.section.A * 200e6)) < 1e-12)
  assert.ok(Math.abs(checkById(checks, 'gb50429-2007.7.2.1').dc! - 0.9130312213060681) < 1e-9)
  assert.ok(Math.abs(checkById(checks, 'gb50429-2007.8.1.1').dc! - 0.4613230344298578) < 1e-9)
  assert.ok(Math.abs(checkById(checks, 'gb50429-2007.8.2.1-1').dc! - 0.5665585073734178) < 1e-9)
  assert.ok(Math.abs(checkById(checks, 'gb50429-2007.8.2.1-3').dc! - 1.4098925377144556) < 1e-9)
  assert.equal(checkById(checks, 'gb50429-2007.8.2.1-3').provision, 'GB 50429-2007 8.2.1-3')
})

test('H 形双向压弯 8.2.2 显式跳过（缺 φby），不伪造 D/C', () => {
  const member = memberOf('h', H)
  const checks = runChecksForStation(contextOf(member, -150e3, 10e3, 5e3))
  const skipped = checks.find((check) => check.id === 'gb50429-2007.8.2.2')
  assert.ok(skipped !== undefined)
  assert.equal(skipped.status, 'skipped')
  assert.equal(skipped.dc, null)
  assert.match(skipped.reason ?? '', /φby/)
  // 单向 8.2.1 不在此分支伪造
  assert.ok(!checks.some((check) => check.id.startsWith('gb50429-2007.8.2.1')))
})

test('受压板件超全截面有效限值：只给 5.2.1 skipped，不按毛截面继续算', () => {
  // 翼缘 (150-8)/2/6 = 11.83 > 6ε：弱硬化非加劲板件超限。
  const member = memberOf('h', { h: 0.2, b: 0.15, tw: 0.008, tf: 0.006 }, 2)
  const checks = runChecksForStation(contextOf(member, -20e3, 0, 0))
  assert.equal(checks.length, 1)
  assert.equal(checks[0]!.id, 'gb50429-2007.5.2.1')
  assert.equal(checks[0]!.status, 'skipped')
  assert.equal(checks[0]!.dc, null)
  assert.match(checks[0]!.reason ?? '', /5\.2\.3/)
})

test('全部判据只引用 GB 50429，不复用 GB 50017 钢材条文', () => {
  const member = memberOf('h', H)
  const checks = runChecksForStation(contextOf(member, -200e3, 20e3, 0))
  assert.ok(checks.every((check) => !check.provision.includes('GB 50017')))
  assert.ok(checks.every((check) => check.provision.includes('GB 50429-2007')))
  assert.ok(checks.every((check) => check.mandatory.every((clause) => clause.includes('GB 50429-2007'))))
})

test('v10 不等翼缘 I：几何按真实上下翼缘计算，单轴对称显式跳过判据', () => {
  const params = { h: 0.3, b: 0.2, tw: 0.01, tf: 0.015, bb: 0.12, tb: 0.02 }
  const section = computeDesignSection({ shape: 'h', params })
  assert.equal(section.ok, true)
  if (!section.ok) return
  assert.equal(section.sectionForm, 'single-symmetric')

  const h = 0.3
  const b = 0.2
  const tf = 0.015
  const bb = 0.12
  const tb = 0.02
  const tw = 0.01
  const hw = h - tf - tb
  const A = b * tf + bb * tb + hw * tw
  const Iy = (tf * b ** 3 + tb * bb ** 3 + hw * tw ** 3) / 12
  const close = (actual: number, expected: number, label: string): void => {
    assert.ok(Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected)), label)
  }
  close(section.A, A, 'A')
  close(section.Iy, Iy, 'Iy')
  assert.equal(section.thicknessMm, 20)
  assert.ok(section.warpingConstant > 0)
  // 等翼缘退化：b³·tf·h0²/24
  const sym = computeDesignSection({ shape: 'h', params: { h, b, tw, tf } })
  assert.equal(sym.ok, true)
  if (sym.ok) {
    close(sym.warpingConstant, (b ** 3 * tf * (h - tf) ** 2) / 24, 'warping')
    close(sym.torsionConstant, (2 * b * tf ** 3 + (h - 2 * tf) * tw ** 3) / 3, 'torsion')
  }

  const member = memberOf('h', params)
  const checks = runChecksForStation(contextOf(member, -100e3, 20e3, 0))
  assert.equal(checks.length, 1)
  assert.equal(checks[0]?.id, 'gb50429-2007.section-form-unsupported')
  assert.equal(checks[0]?.status, 'skipped')
  assert.equal(checks[0]?.dc, null)
  assert.match(checks[0]?.reason ?? '', /单轴对称/)
  assert.match(checks[0]?.reason ?? '', /不会用上翼缘冒充全截面/)
})
