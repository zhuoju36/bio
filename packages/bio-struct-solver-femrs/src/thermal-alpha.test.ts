/**
 * v8 P3-B2：双 α → 内核单 α 的**唯一换算实现**（`thermal-alpha.ts`）。
 *
 * 这组用例只测纯函数，不加载 wasm：它钉住的是"组合截面两个等效 α 写成内核
 * 一个 α"的代数契约与 0 边界——
 *
 *  - 两个 α 都非零：内核 α = α_ax，梯度 × α_bend/α_ax；
 *  - α_ax = 0：内核 α = α_bend，均匀温差置 0；
 *  - α_bend = 0：梯度置 0，内核 α = α_ax；
 *  - 两个都为 0：`skip`，不调用内核（也绝不出现 0/0 → NaN）。
 *
 * 单 α 旧 IR（只有 `alpha`）必须逐位走"不缩放"路径：轴向与弯曲都取 `alpha`。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ThermalLoadFields } from './thermal-alpha.ts'
import { effectiveThermalAlphas, resolveThermalScaling } from './thermal-alpha.ts'

const AXIAL = 1e-5
const BEND = 1.2e-5

function load(overrides: Partial<ThermalLoadFields> = {}): ThermalLoadFields {
  return {
    element: 7,
    dtUniform: 0,
    alpha: AXIAL,
    ...overrides,
  }
}

test('双 α：只有 alpha（旧 IR）→ 轴向 / 弯曲都取 alpha，不缩放', () => {
  const thermal = load({ dtUniform: 20, dtGradient: 10 })
  assert.deepEqual(effectiveThermalAlphas(thermal), { axial: AXIAL, bending: AXIAL })
  assert.deepEqual(resolveThermalScaling(thermal), {
    skip: false,
    alpha: AXIAL,
    dtUniform: 20,
    dtGradient: 10,
  })
  // 单 α 数值必须完全不变：不是"缩放系数恰好为 1"的除法结果。
  assert.equal(resolveThermalScaling(thermal).dtGradient, 10)
})

test('双 α：两个 α 都非零 → 内核 α = α_ax，梯度按 α_bend/α_ax 缩放', () => {
  const thermal = load({ dtUniform: 20, dtGradient: 10, alphaAxial: AXIAL, alphaBending: BEND })
  const scaling = resolveThermalScaling(thermal)
  assert.equal(scaling.skip, false)
  assert.equal(scaling.alpha, AXIAL, '内核 α 取轴向值')
  assert.equal(scaling.dtUniform, 20, '均匀温差原样')
  assert.equal(scaling.dtGradient, 10 * (BEND / AXIAL), '梯度按弯曲/轴向 α 比例缩放')
  // 等价性判据：α_ax·ΔT_eff = α_bend·ΔT（浮点意义上接近）。
  const left = scaling.alpha * scaling.dtGradient
  const right = BEND * 10
  assert.ok(Math.abs(left - right) / Math.abs(right) < 1e-15, `缩放后 α·ΔT 不等价：${left} vs ${right}`)
})

test('双 α：α_ax = 0 且梯度非零 → 内核 α = α_bend，均匀温差置 0（不做 0/0）', () => {
  const thermal = load({ dtUniform: 20, dtGradient: 10, alphaAxial: 0, alphaBending: BEND })
  assert.deepEqual(resolveThermalScaling(thermal), {
    skip: false,
    alpha: BEND,
    dtUniform: 0,
    dtGradient: 10,
  })
})

test('双 α：α_bend = 0 → 梯度置 0，内核 α = α_ax', () => {
  const thermal = load({ dtUniform: 20, dtGradient: 10, alphaAxial: AXIAL, alphaBending: 0 })
  assert.deepEqual(resolveThermalScaling(thermal), {
    skip: false,
    alpha: AXIAL,
    dtUniform: 20,
    dtGradient: 0,
  })
})

test('双 α：两个 α 都为 0 → skip，返回的数值全是有限 0（无 NaN）', () => {
  const thermal = load({ dtUniform: 20, dtGradient: 10, alphaAxial: 0, alphaBending: 0 })
  const scaling = resolveThermalScaling(thermal)
  assert.equal(scaling.skip, true)
  assert.deepEqual(scaling, { skip: true, alpha: 0, dtUniform: 0, dtGradient: 0 })
})

test('双 α：只有均匀项时 α_ax = 0 → 整体为零（skip）', () => {
  const thermal = load({ dtUniform: 20, alphaAxial: 0 })
  assert.equal(resolveThermalScaling(thermal).skip, true)
})

test('双 α：只有梯度项时 α_bend = 0 → 整体为零（skip）', () => {
  const thermal = load({ dtGradient: 10, alphaBending: 0 })
  assert.equal(resolveThermalScaling(thermal).skip, true)
})

test('双 α：alphaAxial / alphaBending 缺省分别回落到 alpha', () => {
  assert.deepEqual(effectiveThermalAlphas(load({ alphaAxial: BEND })), {
    axial: BEND,
    bending: AXIAL,
  })
  assert.deepEqual(effectiveThermalAlphas(load({ alphaBending: 0 })), {
    axial: AXIAL,
    bending: 0,
  })
})

test('双 α：负 α / 非有限 α 显式失败（不让 NaN / 反向温度进内核）', () => {
  for (const thermal of [
    load({ alphaAxial: -1e-5 }),
    load({ alphaBending: -1e-5 }),
    load({ alphaAxial: Number.NaN }),
    load({ alphaBending: Number.POSITIVE_INFINITY }),
  ]) {
    assert.throws(() => resolveThermalScaling(thermal), /temperature-alpha-invalid/)
  }
})

test('双 α：温差非有限 → 显式失败', () => {
  assert.throws(
    () => resolveThermalScaling(load({ dtUniform: Number.NaN })),
    /temperature-dt-invalid/,
  )
  assert.throws(
    () => resolveThermalScaling(load({ dtGradient: Number.POSITIVE_INFINITY })),
    /temperature-dt-invalid/,
  )
})

test('双 α：缩放后溢出不静默交给内核', () => {
  // α_bend/α_ax = 1e295，再乘 1e300 的 ΔT → Infinity。
  assert.throws(
    () =>
      resolveThermalScaling(
        load({ dtUniform: 1, dtGradient: 1e300, alphaAxial: 1e-300, alphaBending: 1e-5 }),
      ),
    /temperature-alpha-scale-overflow/,
  )
})
