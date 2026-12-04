/**
 * 支座六自由度编辑的纯逻辑：预设 → 掩码、摘要、保存 payload。
 *
 * 只钉决策点（与视口 DOM 无关）：
 *  - 快捷预设给哪个掩码；custom 没有默认掩码；
 *  - 手动组合后摘要的"固定 / 自由 / 弹簧"三段与实际掩码一致；
 *  - 空自定义 / 弹簧预设无刚度 / 负刚度在发请求前被拦下；
 *  - payload 只在有正刚度时带 springs（全 0 = 不设，不压一个空字段）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SUPPORT_DOF_NAMES,
  SUPPORT_PRESET_MASKS,
  buildSupportCreatePayload,
  formatSupportDofSummary,
  supportDofsOfMask,
  supportMaskOfDofs,
  supportPresetMask,
  supportSpringDofs,
  supportSpringsFromInputs,
} from './support-dofs.js'

test('预设 → 掩码：快捷预设沿用文档层唯一映射，custom 没有默认掩码', () => {
  assert.equal(supportPresetMask('fixed'), 0b111111)
  assert.equal(supportPresetMask('pinned'), 0b111)
  assert.equal(supportPresetMask('roller'), 0b100)
  assert.equal(supportPresetMask('one-way'), 0b100)
  assert.equal(supportPresetMask('spring'), 0)
  assert.equal(supportPresetMask('custom'), undefined)
  assert.equal(supportPresetMask('unknown'), undefined)
  assert.deepEqual(
    Object.keys(SUPPORT_PRESET_MASKS).sort(),
    ['fixed', 'one-way', 'pinned', 'roller', 'spring'],
  )
})

test('掩码 ↔ 自由度名：任意组合往返一致（仅转动 / 单平动 / 混合）', () => {
  for (const mask of [0, 1, 2, 4, 8, 16, 32, 0b111000, 0b100001, 0b101001, 0b111111]) {
    assert.equal(supportMaskOfDofs(supportDofsOfMask(mask)), mask, `掩码 ${mask} 往返`)
  }
  assert.deepEqual(supportDofsOfMask(0b100001), ['UX', 'RZ'])
  assert.deepEqual(supportDofsOfMask(0b111000), ['RX', 'RY', 'RZ'])
  // 坏掩码不抛、不返回 NaN 项。
  assert.deepEqual(supportDofsOfMask(Number.NaN), [])
  assert.deepEqual(supportDofsOfMask(64), [])
  assert.deepEqual(supportDofsOfMask(undefined), [])
})

test('摘要：固定 / 自由 / 弹簧三段与掩码、刚度一致', () => {
  const text = formatSupportDofSummary({
    fixed: supportMaskOfDofs(['UX', 'UZ', 'RX']),
    springs: [0, 0, 1e6, 0, 0, 0],
  })
  assert.match(text, /固定：UX UZ RX/)
  assert.match(text, /自由：UY RY RZ/)
  assert.match(text, /弹簧：UZ/)

  // 全固定：自由 = 无；没有弹簧时不出现弹簧段。
  const all = formatSupportDofSummary({ fixed: 0b111111 })
  assert.match(all, /固定：UX UY UZ RX RY RZ/)
  assert.match(all, /自由：无/)
  assert.doesNotMatch(all, /弹簧/)

  // 空掩码 + 弹簧：固定 = 无，弹簧段列出自由度。
  const springOnly = formatSupportDofSummary({ fixed: 0, springs: [0, 0, 0, 0, 1e5, 0] })
  assert.match(springOnly, /固定：无/)
  assert.match(springOnly, /弹簧：RY/)
})

test('弹簧输入：空串按 0，负值 / 非数在摘要里按 0（不污染其它自由度）', () => {
  assert.deepEqual(supportSpringsFromInputs(['', '0', '1e6', '2', 'x', '-3']), [
    0, 0, 1e6, 2, 0, 0,
  ])
  assert.deepEqual(supportSpringDofs(['', '', '100', '', '1', '']), ['UZ', 'RY'])
})

test('保存 payload：PATCH 结点属性的 {support}，弹簧只在正刚度时出现', () => {
  // ADR-0057：支座是结点属性——body = {support:{preset,fixed,springs?}}，
  // 寻址用 URL 里的 joint id，请求体里不再有 joint / 支座 id。
  const fixed = buildSupportCreatePayload(
    { joint: 3 },
    { preset: 'pinned', fixed: 0b111, springs: ['0', '0', '0', '0', '0', '0'] },
  )
  assert.equal(fixed.ok, true)
  if (!fixed.ok) return
  assert.deepEqual(fixed.payload, { support: { preset: 'pinned', fixed: 0b111 } })

  const custom = buildSupportCreatePayload(
    { joint: 1 },
    { preset: 'custom', fixed: 0b100001 },
  )
  assert.equal(custom.ok, true)
  if (!custom.ok) return
  assert.equal(custom.payload.support.fixed, 0b100001)

  const mixed = buildSupportCreatePayload(
    { joint: 2 },
    { preset: 'custom', fixed: 0b000001, springs: ['0', '0', '5e5', '0', '0', '0'] },
  )
  assert.equal(mixed.ok, true)
  if (!mixed.ok) return
  assert.deepEqual(mixed.payload.support.springs, [0, 0, 5e5, 0, 0, 0])
})

test('保存 payload：空自定义 / 弹簧预设无刚度 / 负刚度被前置拦下', () => {
  const empty = buildSupportCreatePayload(
    { joint: 1 },
    { preset: 'custom', fixed: 0 },
  )
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.code, 'support-custom-empty')

  const noSpring = buildSupportCreatePayload(
    { joint: 1 },
    { preset: 'spring', fixed: 0 },
  )
  assert.equal(noSpring.ok, false)
  if (!noSpring.ok) assert.equal(noSpring.code, 'support-springs-missing')

  const negative = buildSupportCreatePayload(
    { joint: 1 },
    { preset: 'spring', fixed: 0, springs: ['0', '-1', '0', '0', '0', '0'] },
  )
  assert.equal(negative.ok, false)
  if (!negative.ok) assert.equal(negative.code, 'support-springs-invalid')
})

test('六个自由度名的顺序与位序固定（UI / 3D 符号共用）', () => {
  assert.deepEqual([...SUPPORT_DOF_NAMES], ['UX', 'UY', 'UZ', 'RX', 'RY', 'RZ'])
})
