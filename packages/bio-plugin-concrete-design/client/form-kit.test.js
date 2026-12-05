/**
 * 行内表单 kit 的纯逻辑单测（不建 DOM）。
 *
 * 钉住三件事：① 行内结构是 label | control | hint/error；② 同一列用
 * labelWidth 固定、控件列按内容宽；③ help 的 aria 只在显示时挂
 * `aria-describedby`，Esc 由 form-kit 在 window 捕获阶段先收 tooltip。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FORM_LABEL_WIDTH_MAX,
  FORM_LABEL_WIDTH_MIN,
  FORM_ROW_PARTS,
  formRowSpec,
  helpAttrs,
  helpButtonAttributes,
  helpDescribedBy,
  helpRows,
  labelVisualWidth,
  placeTooltip,
  positivePx,
  suggestLabelWidth,
  tooltipStyle,
} from './form-kit.js'

test('行内字段结构：label / control / hint / error，固定标签列 + 控件列', () => {
  const spec = formRowSpec('稳定曲线（强轴）', { labelWidth: 120, width: 220 })
  assert.equal(spec.inline, true)
  assert.deepEqual([...spec.parts], [...FORM_ROW_PARTS])
  assert.equal(spec.className, 'bio-form-row')
  assert.equal(spec.labelClassName, 'bio-form-label')
  assert.equal(spec.controlClassName, 'bio-form-control')
  assert.equal(spec.hintClassName, 'bio-form-hint')
  assert.equal(spec.errorClassName, 'bio-form-error')
  assert.equal(spec.labelWidth, 120)
  assert.equal(spec.width, 220)
  assert.equal(spec.rowStyle, '--bio-form-label-width:120px')
  assert.equal(spec.controlStyle, '--bio-form-width:220px')

  const bare = formRowSpec('D/C 限值', {})
  assert.equal(bare.rowStyle, '', '没给 labelWidth 时不写变量')
  assert.equal(bare.controlStyle, '', '没给 width 时控件列按内容')
  assert.equal(bare.labelWidth, null)
  assert.equal(bare.width, null)
})

test('labelWidth：按最长标签取整到 4px，并夹在 96–120px', () => {
  assert.equal(positivePx(0), null)
  assert.equal(positivePx(-3), null)
  assert.equal(positivePx(Number.NaN), null)
  assert.equal(positivePx(104.4), 104)

  assert.ok(labelVisualWidth('稳定曲线（强轴）') > labelVisualWidth('Lx'))
  assert.equal(suggestLabelWidth(['Lx']), FORM_LABEL_WIDTH_MIN)
  assert.equal(
    suggestLabelWidth(['稳定曲线（强轴）', '结构体系']),
    FORM_LABEL_WIDTH_MAX,
    '最长标签 96px + 问号余量后取到 120 上限',
  )
  assert.equal(suggestLabelWidth(['纵筋配筋率']), FORM_LABEL_WIDTH_MIN, '5 个汉字 + 问号仍在 96 下限内')
  assert.equal(suggestLabelWidth(['设计组 id']), FORM_LABEL_WIDTH_MIN)
  assert.ok(suggestLabelWidth(['默认稳定曲线（强轴）'], { max: 200 }) > 120, '显式 max 可放宽')
})

test('help：三段说明拆分；空文案不建「?」入口', () => {
  const rows = helpRows({ clause: 'GB 50017-2017 8.3.1', meaning: '计算长度系数', impact: 'K 越大 D/C 越大' })
  assert.deepEqual(rows.map((row) => row.label), ['来源', '含义', '影响'])
  assert.deepEqual(helpRows('一句话说明'), [{ label: null, text: '一句话说明' }])
  assert.deepEqual(helpRows(''), [])
  assert.deepEqual(helpRows(null), [])
  assert.deepEqual(helpRows({ clause: ' ', meaning: '', impact: '' }), [], '空字段不产出行')
})

test('help 的 aria：收起不挂 describedby，展开才挂且带 role=tooltip', () => {
  const button = helpButtonAttributes('bio-form-tip-1', '稳定曲线（强轴）')
  assert.equal(button.type, 'button')
  assert.equal(button['aria-expanded'], 'false')
  assert.equal(button['aria-label'], '稳定曲线（强轴）：说明')
  assert.equal(button['aria-describedby'], undefined, '收起时不能常挂隐藏节点')

  const collapsed = helpAttrs('bio-form-tip-1', false)
  assert.equal(collapsed.role, 'tooltip')
  assert.equal(collapsed.hidden, 'hidden')
  const expanded = helpAttrs('bio-form-tip-1', true)
  assert.equal(expanded.role, 'tooltip')
  assert.equal(expanded.hidden, undefined, '展开时节点必须真的可见')

  assert.equal(helpDescribedBy('bio-form-hint-1', 'bio-form-tip-1', true), 'bio-form-hint-1 bio-form-tip-1')
  assert.equal(helpDescribedBy('bio-form-hint-1 bio-form-tip-1', 'bio-form-tip-1', false), 'bio-form-hint-1')
  assert.equal(helpDescribedBy('', 'bio-form-tip-1', false), '')
})

test('tooltip 定位：下方放不下翻到上方，且不越出视口', () => {
  const anchor = { left: 300, top: 500, width: 16, height: 16 }
  const size = { width: 240, height: 100 }
  const below = placeTooltip(anchor, size, { width: 1280, height: 800 })
  assert.equal(below.left, 300)
  assert.ok(below.top > anchor.top + anchor.height, '放得下时在锚点下方')
  assert.ok(below.top + size.height <= 800)

  const flipped = placeTooltip(anchor, size, { width: 1280, height: 560 })
  assert.ok(flipped.top < anchor.top, '下方越界时翻到锚点上方')
  assert.ok(flipped.top >= 4)

  const clamped = placeTooltip({ left: 1250, top: -20, width: 16, height: 16 }, size, { width: 1280, height: 800 })
  assert.ok(clamped.left + size.width <= 1280 - 4 + 1, '右边不越界')
  assert.ok(clamped.top >= 4, '上边不越界')

  assert.equal(tooltipStyle({ left: 12.4, top: 30.6 }), '--bio-form-tip-left:12px;--bio-form-tip-top:31px')
})
