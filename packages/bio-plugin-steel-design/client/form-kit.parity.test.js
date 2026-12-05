/**
 * 钢 / 混凝土两个插件的本地 form-kit **逐字段一致**契约。
 *
 * 两个插件不能互相 import（客户端模块各自下发），所以允许两份文件存在；
 * 但语义必须一致：同一组 label/宽度/help 必须得到相同的行结构与 aria。
 * 这里直接 import 另一插件的文件比对，任何一边改了参数口径都会红。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as concrete from '../../bio-plugin-concrete-design/client/form-kit.js'
import * as steel from './form-kit.js'

const SAMPLES = [
  ['稳定曲线（强轴）', { labelWidth: 120, width: 220 }],
  ['D/C 限值', { labelWidth: 96 }],
  ['设计组 id', { width: 240 }],
]

test('两份 form-kit 的行规格逐字段一致', () => {
  for (const [label, options] of SAMPLES) {
    assert.deepEqual(steel.formRowSpec(label, options), concrete.formRowSpec(label, options), label)
  }
  assert.deepEqual(steel.FORM_ROW_PARTS, concrete.FORM_ROW_PARTS)
  assert.equal(steel.suggestLabelWidth(['稳定曲线（强轴）', 'Lx']), concrete.suggestLabelWidth(['稳定曲线（强轴）', 'Lx']))
})

test('两份 form-kit 的 help / aria / 定位逐字段一致', () => {
  const help = { clause: 'GB 50017-2017 8.3.1', meaning: '计算长度系数', impact: 'K 越大 D/C 越大' }
  assert.deepEqual(steel.helpRows(help), concrete.helpRows(help))
  assert.deepEqual(steel.helpRows('一句话'), concrete.helpRows('一句话'))
  assert.deepEqual(steel.helpButtonAttributes('tip-1', 'Kx'), concrete.helpButtonAttributes('tip-1', 'Kx'))
  assert.deepEqual(steel.helpAttrs('tip-1', true), concrete.helpAttrs('tip-1', true))
  assert.equal(
    steel.helpDescribedBy('hint-1', 'tip-1', true),
    concrete.helpDescribedBy('hint-1', 'tip-1', true),
  )
  const anchor = { left: 300, top: 500, width: 16, height: 16 }
  const size = { width: 240, height: 100 }
  const viewport = { width: 1280, height: 560 }
  assert.deepEqual(steel.placeTooltip(anchor, size, viewport), concrete.placeTooltip(anchor, size, viewport))
  assert.equal(
    steel.tooltipStyle(steel.placeTooltip(anchor, size, viewport)),
    concrete.tooltipStyle(concrete.placeTooltip(anchor, size, viewport)),
  )
})
