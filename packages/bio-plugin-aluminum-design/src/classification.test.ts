import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classifyPlates, stiffenedPlateK } from './classification.ts'

const F02_240 = 240e6

test('H 形（5.83/17.6）在 6061-T6 均匀受压时全截面有效（表 5.2.1-1）', () => {
  const c = classifyPlates({
    shape: 'h',
    hardening: 'weak',
    f02: F02_240,
    flangeRatio: 5.833,
    webRatio: 17.6,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  })
  assert.equal(c.fullyEffective, true)
  assert.equal(c.epsilon, 1)
  const flange = c.plates.find((p) => p.plate === 'flange')
  assert.ok(flange !== undefined)
  assert.equal(flange.limit, 6) // 弱硬化非加劲板件 6ε，k'=1
  const web = c.plates.find((p) => p.plate === 'web')
  assert.ok(web !== undefined)
  assert.equal(web.limit, 21.5)
  assert.equal(web.k, 4)
})

test('H 形翼缘超限：显式判定不完全有效并给出有效厚度法原因', () => {
  const c = classifyPlates({
    shape: 'h',
    hardening: 'weak',
    f02: F02_240,
    flangeRatio: 6.5,
    webRatio: 17,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  })
  assert.equal(c.fullyEffective, false)
  assert.match(c.reason ?? '', /5\.2\.3/)
  assert.match(c.reason ?? '', /有效厚度法/)
  assert.equal(c.governing?.plate, 'flange')
})

test('强硬化限值更严：翼缘 5.8 对弱硬化通过、对强硬化不通过', () => {
  const common = {
    shape: 'h' as const,
    f02: F02_240,
    flangeRatio: 5.8,
    webRatio: 18,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  }
  assert.equal(classifyPlates({ ...common, hardening: 'weak' }).fullyEffective, true)
  const strong = classifyPlates({ ...common, hardening: 'strong' })
  assert.equal(strong.fullyEffective, false)
  assert.equal(strong.governing?.plate, 'flange')
})

test('腹板应力梯度影响 k′：纯压 25 超限，纯弯（ψ=−1）25 通过', () => {
  const common = {
    shape: 'h' as const,
    hardening: 'weak' as const,
    f02: F02_240,
    flangeRatio: 5.5,
    webRatio: 25,
  }
  const uniform = classifyPlates({ ...common, stress: { sigmaMax: 100e6, sigmaMin: 100e6 } })
  assert.equal(uniform.fullyEffective, false)
  assert.equal(uniform.governing?.plate, 'web')
  const bending = classifyPlates({ ...common, stress: { sigmaMax: 100e6, sigmaMin: -100e6 } })
  assert.equal(bending.fullyEffective, true)
  const web = bending.plates.find((p) => p.plate === 'web')
  assert.ok(web !== undefined)
  // ψ=-1 → k=7.81+6.29+9.78=23.88；k'=k/4=5.97；限值 21.5·√5.97≈52.5
  assert.equal(web.psi, -1)
  assert.ok(Math.abs(web.k! - 23.88) < 1e-9)
  assert.ok(Math.abs(web.limit - 21.5 * Math.sqrt(23.88 / 4)) < 1e-9)
})

test('箱形：翼缘/腹板均按加劲板件，弱硬化 21.5ε / 强硬化 17ε', () => {
  const weak = classifyPlates({
    shape: 'box',
    hardening: 'weak',
    f02: F02_240,
    flangeRatio: 20,
    webRatio: 18,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  })
  assert.equal(weak.fullyEffective, true)
  const strong = classifyPlates({
    shape: 'box',
    hardening: 'strong',
    f02: F02_240,
    flangeRatio: 20,
    webRatio: 18,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  })
  assert.equal(strong.fullyEffective, false)
  assert.equal(strong.governing?.plate, 'flange')
})

test('圆管径厚比按表 5.2.1-2：弱硬化 50(240/f0.2)、强硬化 35(240/f0.2)', () => {
  const weak = classifyPlates({
    shape: 'ring',
    hardening: 'weak',
    f02: F02_240,
    diameterRatio: 49,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  })
  assert.equal(weak.fullyEffective, true)
  const weakOver = classifyPlates({
    shape: 'ring',
    hardening: 'weak',
    f02: F02_240,
    diameterRatio: 51,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  })
  assert.equal(weakOver.fullyEffective, false)
  assert.equal(weakOver.governing?.plate, 'tube')
  const strong = classifyPlates({
    shape: 'ring',
    hardening: 'strong',
    f02: F02_240,
    diameterRatio: 40,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  })
  assert.equal(strong.fullyEffective, false)
  // f0.2=110 MPa、强硬化：35*(240/110)=76.36
  const lowStrength = classifyPlates({
    shape: 'ring',
    hardening: 'strong',
    f02: 110e6,
    diameterRatio: 40,
    stress: { sigmaMax: 100e6, sigmaMin: 100e6 },
  })
  assert.equal(lowStrength.fullyEffective, true)
})

test('全截面受拉时没有受压板件，不做局部屈曲判定', () => {
  const c = classifyPlates({
    shape: 'h',
    hardening: 'weak',
    f02: F02_240,
    flangeRatio: 20,
    webRatio: 80,
    stress: { sigmaMax: -10e6, sigmaMin: -100e6 },
  })
  assert.equal(c.fullyEffective, true)
})

test('加劲板件屈曲系数按 5.2.5 分三段', () => {
  assert.ok(Math.abs(stiffenedPlateK(1) - 4) < 1e-12)
  assert.ok(Math.abs(stiffenedPlateK(0.5) - 8.2 / 1.55) < 1e-12)
  assert.ok(Math.abs(stiffenedPlateK(0) - 7.81) < 1e-12)
  assert.ok(Math.abs(stiffenedPlateK(-1) - 23.88) < 1e-12)
  assert.ok(Math.abs(stiffenedPlateK(-2) - 5.98 * 9) < 1e-12)
})
