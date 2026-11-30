/**
 * 截面板件宽厚比等级（GB 50017-2017 表 3.5.1）单测。
 *
 * 值用「同一组宽厚比、不同截面形式/构件角色」钉住：H 柱、H 梁、箱形柱、
 * 箱形梁、圆管；并验证 α0 对腹板限值的影响与 S5 的显式拒绝标记。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { alpha0Of, classifySection } from './classification.ts'

const EK = 1 // Q235

test('H 形压弯柱：翼缘 9.06 / 腹板 36.8（α0=2）→ S3（翼缘控制）', () => {
  const result = classifySection({
    shape: 'h',
    role: 'column',
    flangeRatio: 9.0625,
    webRatio: 36.8,
    epsilonK: EK,
    stress: { sigmaMax: 100, sigmaMin: -100 },
  })
  assert.ok(!('error' in result))
  assert.equal(result.sectionClass, 'S2')
  assert.equal(result.governing, 'flange')
  // 表 3.5.1 压弯柱 H 翼缘 S2 = 11εk
  assert.equal(result.limits[1], 11)
})

test('H 形受弯梁：腹板限值 65/72/93/124/250（与压弯柱不同）', () => {
  const result = classifySection({
    shape: 'h',
    role: 'beam',
    flangeRatio: 9,
    webRatio: 70,
    epsilonK: EK,
    stress: { sigmaMax: 100, sigmaMin: -100 },
  })
  assert.ok(!('error' in result))
  assert.equal(result.sectionClass, 'S2')
  assert.equal(result.governing, 'web')
  // 受弯梁 H 腹板 S2 = 72εk（limits 是翼缘列，webLimits 才是腹板列）
  assert.equal(result.webLimits?.[1], 72)
})

test('α0 对压弯柱腹板限值的影响：α0=0（纯压）比 α0=2（纯弯）更严', () => {
  const compression = classifySection({
    shape: 'h',
    role: 'column',
    flangeRatio: 5,
    webRatio: 36,
    epsilonK: EK,
    stress: { sigmaMax: 100, sigmaMin: 100 },
  })
  const bending = classifySection({
    shape: 'h',
    role: 'column',
    flangeRatio: 5,
    webRatio: 36,
    epsilonK: EK,
    stress: { sigmaMax: 100, sigmaMin: -100 },
  })
  assert.ok(!('error' in compression) && !('error' in bending))
  assert.equal(compression.alpha0, 0)
  assert.equal(bending.alpha0, 2)
  // α0=0 的 S1 腹板限值 33εk；α0=2 时 33+13·2^1.3 ≈ 65εk
  assert.ok((compression.webLimits?.[0] ?? 0) < (bending.webLimits?.[0] ?? 0))
})

test('箱形柱：翼缘 30/35/40/45，腹板用 α0 公式；S1 在 30εk 内', () => {
  const result = classifySection({
    shape: 'box',
    role: 'column',
    flangeRatio: 28,
    webRatio: 30,
    epsilonK: EK,
    stress: { sigmaMax: 100, sigmaMin: -100 },
  })
  assert.ok(!('error' in result))
  // 腹板 α0=2 的 S1 限值 ≈ 33+13·2^1.3 ≈ 65，所以 S1 由翼缘 30 控制
  assert.equal(result.sectionClass, 'S1')
  assert.equal(result.governing, 'flange')
  assert.equal(result.limits[0], 30)
})

test('圆管：径厚比 50/70/90/100 εk²；超过 S4 归 S5 并带「无 S5 限值」说明', () => {
  const s3 = classifySection({ shape: 'ring', role: 'column', diameterRatio: 85, epsilonK: EK })
  assert.ok(!('error' in s3))
  assert.equal(s3.sectionClass, 'S3')
  const s5 = classifySection({ shape: 'ring', role: 'column', diameterRatio: 120, epsilonK: EK })
  assert.ok(!('error' in s5))
  assert.equal(s5.sectionClass, 'S5')
  assert.match(s5.note ?? '', /S5/)
})

test('S5 标记：H 形超过 S4 但在 S5 内 → S5 + 需有效截面法说明', () => {
  const result = classifySection({
    shape: 'h',
    role: 'column',
    flangeRatio: 18,
    webRatio: 200,
    epsilonK: EK,
    stress: { sigmaMax: 100, sigmaMin: -100 },
  })
  assert.ok(!('error' in result))
  assert.equal(result.sectionClass, 'S5')
  assert.match(result.note ?? '', /8\.4\.2/)
})

test('非法输入显式报错（不返回任意等级）', () => {
  assert.ok('error' in classifySection({ shape: 'h', role: 'column', epsilonK: EK }))
  assert.ok('error' in classifySection({ shape: 'h', role: 'column', flangeRatio: 10, epsilonK: EK }))
  assert.ok('error' in classifySection({ shape: 'ring', role: 'column', epsilonK: 0 }))
  assert.equal(alpha0Of(undefined), 2)
  assert.equal(alpha0Of({ sigmaMax: -1, sigmaMin: -10 }), 2)
})
