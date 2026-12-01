/**
 * 钢结构 UI kit 的 SVG 净化单测（P324 A6）。
 *
 * `el(..., { html })` 只接受白名单 SVG；非法串不进 innerHTML。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sanitizeSvgMarkup } from './ui.js'

test('钢结构 html 分支：合法 SVG 保留，script/on*/foreignObject 拒绝', () => {
  const ok = sanitizeSvgMarkup('<svg viewBox="0 0 8 8"><path d="M0 0L8 8"/></svg>')
  assert.match(ok, /^<svg /)
  assert.match(ok, /<path d="M0 0L8 8" \/>/)

  assert.equal(sanitizeSvgMarkup('<svg><script>alert(1)</script></svg>'), '')
  assert.equal(sanitizeSvgMarkup('<svg onload="alert(1)"></svg>'), '')
  assert.equal(sanitizeSvgMarkup('<svg><foreignObject></foreignObject></svg>'), '')
  assert.equal(sanitizeSvgMarkup('<svg fill="javascript:alert(1)"></svg>'), '')
  assert.equal(sanitizeSvgMarkup('<div>普通 HTML</div>'), '', '非 SVG 也拒绝')
})
