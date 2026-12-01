/**
 * 「框架应力」纯数据层测试（`node --test`）。
 *
 * 钉住三个决策点：分量白名单（拼错不回落）、范围口径（轴向保留符号 / 剪与 vm
 * 从 0 起）、色标单位（Pa→MPa、3 位有效数字）。视口本身依赖 three，Node 测
 * 不了；范围与图例抽在这里正是为了不用启动浏览器也能验证它们。
 */
import { setUnitSystem } from './units.js'

// 本文件按 N-mm 组合（应力 MPa）钉住色标文字；换算因子本身在 units.test.js。
setUnitSystem('N-mm')

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_FRAME_STRESS_COMPONENT,
  FRAME_STRESS_COMPONENTS,
  FRAME_STRESS_COMPONENT_KEYS,
  formatFrameStressValue,
  frameStressEndValue,
  frameStressEndpointColors,
  frameStressLegendTicks,
  frameStressRange,
  isFrameStressComponent,
} from './frame-stress.js'

/** 两个构件：轴向一拉一压（peak 与 i/j 不同），剪/ vm 非负。 */
const MEMBERS = [
  {
    member: 1,
    i: { axial: 1.2e6, shearY: 0.3e6, shearZ: 0.4e6, vonMises: 1.5e6 },
    j: { axial: 0.8e6, shearY: 0.2e6, shearZ: 0.3e6, vonMises: 1.1e6 },
    peak: { axial: 1.2e6, shearY: 0.3e6, shearZ: 0.4e6, vonMises: 1.5e6 },
  },
  {
    member: 2,
    i: { axial: -0.5e6, shearY: 0.1e6, shearZ: 0.2e6, vonMises: 0.6e6 },
    j: { axial: -1.5e6, shearY: 0.05e6, shearZ: 0.1e6, vonMises: 0.7e6 },
    peak: { axial: -1.5e6, shearY: 0.1e6, shearZ: 0.2e6, vonMises: 0.7e6 },
  },
]

test('分量白名单：四个分量、默认轴向；拼错/非字符串一律 false（不回落）', () => {
  assert.deepEqual(FRAME_STRESS_COMPONENTS, ['axial', 'shearY', 'shearZ', 'vonMises'])
  assert.equal(DEFAULT_FRAME_STRESS_COMPONENT, 'axial')
  for (const component of FRAME_STRESS_COMPONENTS) {
    assert.equal(isFrameStressComponent(component), true)
    assert.equal(typeof FRAME_STRESS_COMPONENT_KEYS[component], 'string')
  }
  for (const bad of ['axialStress', 'shear', 'vm', '', null, undefined, 1, {}]) {
    assert.equal(isFrameStressComponent(bad), false, `应拒绝 ${String(bad)}`)
  }
})

test('取端值：i/j/peak 与分量按名取；坏值/未知分量返回 null（不是 0）', () => {
  assert.equal(frameStressEndValue(MEMBERS[0], 'i', 'axial'), 1.2e6)
  assert.equal(frameStressEndValue(MEMBERS[1], 'j', 'axial'), -1.5e6)
  assert.equal(frameStressEndValue(MEMBERS[0], 'peak', 'vonMises'), 1.5e6)
  assert.equal(frameStressEndValue(MEMBERS[0], 'i', 'nope'), null)
  assert.equal(frameStressEndValue(null, 'i', 'axial'), null)
  assert.equal(
    frameStressEndValue({ i: { axial: Number.NaN } }, 'i', 'axial'),
    null,
    'NaN 不得当成 0 参与范围',
  )
})

test('范围·轴向：保留符号（min 为负、max 为正），走发散色阶', () => {
  const range = frameStressRange(MEMBERS, 'axial')
  assert.ok(range !== null)
  assert.equal(range.min, -1.5e6)
  assert.equal(range.max, 1.2e6)
  assert.equal(range.symmetric, true)
  assert.equal(range.mode, 'ux')
  assert.equal(range.degenerate, false)
})

test('范围·剪/vm：固定从 0 起（即使所有端值都大于 0），走顺序色阶', () => {
  const shear = frameStressRange(MEMBERS, 'shearY')
  assert.ok(shear !== null)
  assert.equal(shear.min, 0)
  assert.equal(shear.max, 0.3e6)
  assert.equal(shear.symmetric, false)
  assert.equal(shear.mode, 'magnitude')

  const vm = frameStressRange(MEMBERS, 'vonMises')
  assert.ok(vm !== null)
  assert.equal(vm.min, 0)
  assert.equal(vm.max, 1.5e6)
})

test('范围·退化：全为 0 或没有构件 → degenerate / null（不画假云图）', () => {
  const zeros = [
    { member: 1, i: { axial: 0 }, j: { axial: 0 }, peak: { axial: 0 } },
  ]
  const range = frameStressRange(zeros, 'axial')
  assert.ok(range !== null)
  assert.equal(range.degenerate, true)
  assert.deepEqual(frameStressLegendTicks(range, 'axial'), ['0.000'])

  assert.equal(frameStressRange([], 'axial'), null)
  assert.equal(frameStressRange([{ member: 1, i: { axial: Number.NaN } }], 'axial'), null)
  assert.equal(frameStressRange(MEMBERS, 'nope'), null)
  assert.equal(frameStressRange(null, 'axial'), null)
})

test('色标刻度：轴向三档（max/中点/min），剪/vm 三档（max/max/2/0），单位 MPa、3 位有效数字', () => {
  const axial = frameStressRange(MEMBERS, 'axial')
  assert.deepEqual(frameStressLegendTicks(axial, 'axial'), ['1.2', '-0.15', '-1.5'])

  const vm = frameStressRange(MEMBERS, 'vonMises')
  assert.deepEqual(frameStressLegendTicks(vm, 'vonMises'), ['1.5', '0.75', '0.000'])
})

test('formatFrameStressValue：Pa→MPa、3 位有效数字；0 写 0.000；非有限写 —', () => {
  assert.equal(formatFrameStressValue(1.234567e6), '1.23')
  assert.equal(formatFrameStressValue(-2.5e6), '-2.5')
  assert.equal(formatFrameStressValue(1234), '0.00123')
  assert.equal(formatFrameStressValue(0), '0.000')
  assert.equal(formatFrameStressValue(Number.NaN), '—')
  assert.equal(formatFrameStressValue(Number.POSITIVE_INFINITY), '—')
  assert.equal(formatFrameStressValue('1e6'), '—')
})

test('端点渐变：i→j 两色；缺 j 时回退 peak（不取范围中间色）', () => {
  const range = frameStressRange(MEMBERS, 'axial')
  const calls = []
  const colorOf = (value, r) => {
    calls.push([value, r])
    return [value, 0, 0]
  }
  const colors = frameStressEndpointColors(MEMBERS[0], 'axial', range, colorOf)
  assert.deepEqual(colors.start, [1.2e6, 0, 0])
  assert.deepEqual(colors.end, [0.8e6, 0, 0])

  const partial = { member: 9, i: { axial: 3e5 }, peak: { axial: 4e5 } }
  const fallback = frameStressEndpointColors(partial, 'axial', range, colorOf)
  assert.deepEqual(fallback.start, [3e5, 0, 0])
  assert.deepEqual(fallback.end, [4e5, 0, 0], 'j 缺失时用 peak')
  assert.equal(frameStressEndpointColors(null, 'axial', range, colorOf), null)
  assert.equal(frameStressEndpointColors(MEMBERS[0], 'axial', range, null), null)
})
