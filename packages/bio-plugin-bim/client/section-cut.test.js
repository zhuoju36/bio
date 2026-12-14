/**
 * BIM 剖切领域状态/平面推导单测（不启 WebGL）。
 *
 * 钉住：BIM 是 Y-up（默认水平 = Y）、三轴法向、offset 沿未翻转轴定位、
 * flip 只反保留侧不移动平面、以及 store 部分更新的严格校验。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_SECTION_CUT_AXIS,
  SECTION_CUT_AXES,
  applySectionCutPatch,
  cloneSectionCut,
  createSectionCut,
  formatSectionCut,
  normalizeSectionCut,
  sameSectionCut,
  sectionAxisLabel,
  sectionAxisNormal,
  sectionCutDebug,
  sectionCutPlane,
} from './section-cut.js'

test('默认剖切状态：关闭、水平 Y（BIM/IFC 是 Y-up）、offset 0、不翻转', () => {
  const cut = createSectionCut()
  assert.deepEqual(cut, { enabled: false, axis: 'y', offset: 0, flipped: false })
  assert.equal(DEFAULT_SECTION_CUT_AXIS, 'y')
  assert.deepEqual([...SECTION_CUT_AXES], ['y', 'x', 'z'])
  assert.equal(sectionAxisLabel('y'), '水平（Y 轴，模型向上）')
  assert.deepEqual([...sectionAxisNormal('y')], [0, 1, 0])
  // 关闭状态仍推导出参数平面（供再次开启），但 enabled=false、不产生裁剪。
  const plane = sectionCutPlane(cut)
  assert.equal(plane.enabled, false)
  assert.deepEqual(plane.origin, [0, 0, 0])
  assert.deepEqual(plane.normal, [0, 1, 0])
  assert.equal(plane.constant, 0)
})

test('三轴平面：offset 沿轴定位，constant 与 three Plane 口径一致', () => {
  const y = sectionCutPlane({ enabled: true, axis: 'y', offset: 3, flipped: false })
  assert.deepEqual(y.origin, [0, 3, 0])
  assert.deepEqual(y.normal, [0, 1, 0])
  assert.equal(y.constant, -3)
  assert.equal(y.offset, 3)
  assert.equal(y.flipped, false)

  const x = sectionCutPlane({ enabled: true, axis: 'x', offset: 2.5, flipped: false })
  assert.deepEqual(x.origin, [2.5, 0, 0])
  assert.deepEqual(x.normal, [1, 0, 0])
  assert.equal(x.constant, -2.5)

  const z = sectionCutPlane({ enabled: true, axis: 'z', offset: 5, flipped: false })
  assert.deepEqual(z.origin, [0, 0, 5])
  assert.deepEqual(z.normal, [0, 0, 1])
  assert.equal(z.constant, -5)
})

test('翻转只改保留侧，不移动切口位置；offset 始终沿未翻转轴', () => {
  const normal = sectionCutPlane({ enabled: true, axis: 'y', offset: 3, flipped: false })
  const flipped = sectionCutPlane({ enabled: true, axis: 'y', offset: 3, flipped: true })
  assert.deepEqual(flipped.origin, normal.origin, '翻转不移动平面')
  assert.deepEqual(flipped.normal, [0, -1, 0], '法向取反 = 保留侧互换')
  assert.equal(flipped.constant, 3, 'constant = -(normal·origin)')
  assert.equal(flipped.offset, 3)
  assert.equal(flipped.flipped, true)

  const moved = sectionCutPlane({ enabled: true, axis: 'y', offset: 7, flipped: true })
  assert.deepEqual(moved.origin, [0, 7, 0], '翻转后调 offset 仍沿 +Y 移动')
  assert.equal(moved.constant, 7)
})

test('宽松归一化：坏字段回退默认，不抛异常、不把 -0 写进状态', () => {
  assert.deepEqual(normalizeSectionCut(null), createSectionCut())
  assert.deepEqual(normalizeSectionCut('x'), createSectionCut())
  assert.deepEqual(normalizeSectionCut({ enabled: 'true', axis: 'q', offset: NaN, flipped: 1 }), {
    enabled: false,
    axis: 'y',
    offset: 0,
    flipped: false,
  })
  assert.deepEqual(normalizeSectionCut({ enabled: true, axis: 'X', offset: -0, flipped: true }), {
    enabled: true,
    axis: 'x',
    offset: 0,
    flipped: true,
  })
  const raw = { enabled: true, axis: 'z', offset: 4, flipped: false }
  const copy = cloneSectionCut(raw)
  copy.offset = 99
  assert.equal(raw.offset, 4, 'clone 不与入参共享可变状态')
})

test('部分更新：缺省字段保留当前值；非法参数整体拒绝且不落半截状态', () => {
  const current = { enabled: false, axis: 'y', offset: 0, flipped: false }
  const enabled = applySectionCutPatch(current, { enabled: true })
  assert.equal(enabled.ok, true)
  assert.deepEqual(enabled.state, { enabled: true, axis: 'y', offset: 0, flipped: false })
  assert.deepEqual(current, { enabled: false, axis: 'y', offset: 0, flipped: false }, '不修改入参')

  const combined = applySectionCutPatch(current, { axis: 'z', offset: 12.5, flipped: true })
  assert.equal(combined.ok, true)
  assert.deepEqual(combined.state, { enabled: false, axis: 'z', offset: 12.5, flipped: true })

  for (const patch of [
    null,
    'x',
    { enabled: 'yes' },
    { axis: 'w' },
    { offset: Number.NaN },
    { offset: '3' },
    { flipped: 1 },
  ]) {
    const result = applySectionCutPatch(current, patch)
    assert.equal(result.ok, false, `应拒绝 ${JSON.stringify(patch)}`)
    assert.ok(result.problems.length > 0)
  }

  assert.equal(sameSectionCut(current, { enabled: false, axis: 'y', offset: 0, flipped: false }), true)
  assert.equal(sameSectionCut(current, { enabled: true, axis: 'y', offset: 0, flipped: false }), false)
})

test('状态文案：关闭/开启、方向、两位小数米、翻转；调试信息合并内核诊断', () => {
  assert.equal(formatSectionCut(createSectionCut()), '剖切：关')
  assert.equal(
    formatSectionCut({ enabled: true, axis: 'y', offset: 3, flipped: false }),
    '剖切：开 · 水平（Y 轴，模型向上） · 3.00 m',
  )
  assert.equal(
    formatSectionCut({ enabled: true, axis: 'z', offset: 12.5, flipped: true }),
    '剖切：开 · Z 向（Z 轴） · 12.50 m · 已翻转',
  )
  // 关闭时即使带着翻转参数也不显示“已翻转”干扰状态栏。
  assert.equal(formatSectionCut({ enabled: false, axis: 'x', offset: 2, flipped: true }), '剖切：关')

  const debug = sectionCutDebug(
    { enabled: true, axis: 'y', offset: 3, flipped: true },
    { planeCount: 1, clippedMaterialCount: 2, helperVisible: true },
  )
  assert.equal(debug.enabled, true)
  assert.equal(debug.axis, 'y')
  assert.equal(debug.offset, 3)
  assert.equal(debug.flipped, true)
  assert.deepEqual(debug.normal, [0, -1, 0])
  assert.equal(debug.constant, 3)
  assert.equal(debug.planeCount, 1)
  assert.equal(debug.clippedMaterialCount, 2)
  assert.equal(debug.helperVisible, true)
  assert.match(debug.text, /水平（Y 轴，模型向上）/)
  // 内核诊断缺省时也不抛错。
  assert.equal(sectionCutDebug(createSectionCut()).planeCount, 0)
})
