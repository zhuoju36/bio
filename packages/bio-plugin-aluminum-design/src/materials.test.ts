import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  aluminumStrength,
  formatThicknessRange,
  hardeningOf,
  listAluminumGrades,
  normalizeAluminumGrade,
  ALUMINUM_ELASTIC_MODULUS,
  ALUMINUM_SHEAR_MODULUS,
  ALUMINUM_POISSON_RATIO,
} from './materials.ts'

test('GB 50429 表 4.3.4：6061-T6 强度设计值 f=200 MPa、fv=115 MPa、f0.2=240 MPa', () => {
  const s = aluminumStrength('6061-T6', 10)
  assert.ok(s !== undefined)
  assert.equal(s.f, 200e6)
  assert.equal(s.fv, 115e6)
  assert.equal(s.f02, 240e6)
  assert.equal(s.hardening, 'weak')
  assert.match(s.source, /GB 50429-2007 表 4\.3\.4/)
})

test('GB 50429 表 4.3.4：6063-T5 为强硬化（f=90 MPa、f0.2=110 MPa）', () => {
  const s = aluminumStrength('6063-T5', 8)
  assert.ok(s !== undefined)
  assert.equal(s.f, 90e6)
  assert.equal(s.f02, 110e6)
  assert.equal(s.hardening, 'strong')
})

test('6082-T6 按 4.3.4 条文说明由附录 A 的 f0.2=260 MPa 导出：f=215 MPa、fv=125 MPa', () => {
  const s = aluminumStrength('6082-T6', 12)
  assert.ok(s !== undefined)
  assert.equal(s.f02, 260e6)
  assert.equal(s.f, 215e6)
  assert.equal(s.fv, 125e6)
  assert.equal(s.hardening, 'weak')
})

test('未知牌号/非法厚度返回 undefined（不猜近似档位）', () => {
  assert.equal(aluminumStrength('7085-T6' as never, 10), undefined)
  assert.equal(aluminumStrength('6061-T6', 0), undefined)
  assert.equal(aluminumStrength('6061-T6', Number.NaN), undefined)
})

test('牌号规范化只接受首版集合；不猜 6063A / 6060 / Q355', () => {
  assert.equal(normalizeAluminumGrade('6061-T6'), '6061-T6')
  assert.equal(normalizeAluminumGrade('6061t6'), '6061-T6')
  assert.equal(normalizeAluminumGrade(' 6061 T6 '), '6061-T6')
  assert.equal(normalizeAluminumGrade('6063A-T5'), undefined)
  assert.equal(normalizeAluminumGrade('Q355'), undefined)
  assert.equal(normalizeAluminumGrade('6060-T5'), undefined)
})

test('硬化类别：T6 为弱硬化，其余状态为强硬化（2.1.8/2.1.9）', () => {
  assert.equal(hardeningOf('6061-T6'), 'weak')
  assert.equal(hardeningOf('6063-T6'), 'weak')
  assert.equal(hardeningOf('6082-T6'), 'weak')
  assert.equal(hardeningOf('6061-T4'), 'strong')
  assert.equal(hardeningOf('6063-T5'), 'strong')
  assert.equal(hardeningOf('6082-T4'), 'strong')
})

test('物理性能表 4.3.7：E=70 GPa、nu=0.3、G=27 GPa', () => {
  assert.equal(ALUMINUM_ELASTIC_MODULUS, 7e10)
  assert.equal(ALUMINUM_SHEAR_MODULUS, 2.7e10)
  assert.equal(ALUMINUM_POISSON_RATIO, 0.3)
})

test('厚度范围展示与牌号目录', () => {
  assert.equal(formatThicknessRange([0, Number.POSITIVE_INFINITY]), '所有厚度')
  assert.deepEqual([...listAluminumGrades()].sort(), [
    '6061-T4',
    '6061-T6',
    '6063-T5',
    '6063-T6',
    '6082-T4',
    '6082-T6',
  ])
})
