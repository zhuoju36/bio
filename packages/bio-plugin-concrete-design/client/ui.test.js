/**
 * 混凝土 UI kit 的 SVG 净化与 XSS 防护单测（P324 A6 / B3-H12）。
 *
 * `el(..., { html })` 只接受白名单 SVG；非法串不进 innerHTML。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { el, sanitizeSvgMarkup } from './ui.js'

test('混凝土 html 分支：合法 SVG 保留，script/on*/foreignObject/非 SVG 拒绝', () => {
  const ok = sanitizeSvgMarkup('<svg viewBox="0 0 8 8"><path d="M0 0L8 8"/></svg>')
  assert.match(ok, /^<svg /)
  assert.match(ok, /<path d="M0 0L8 8" \/>/)

  assert.equal(sanitizeSvgMarkup('<svg><script>alert(1)</script></svg>'), '')
  assert.equal(sanitizeSvgMarkup('<svg onload="alert(1)"></svg>'), '')
  assert.equal(sanitizeSvgMarkup('<svg><foreignObject></foreignObject></svg>'), '')
  assert.equal(sanitizeSvgMarkup('<svg fill="javascript:alert(1)"></svg>'), '')
  assert.equal(sanitizeSvgMarkup('<img src=x onerror=alert(1)>'), '')
  assert.equal(sanitizeSvgMarkup('<div>普通 HTML</div>'), '', '非 SVG 也拒绝')
})

test('混凝土 el(..., { html })：非法 XSS 载荷不写入 innerHTML，合法 SVG 写入净化结果', () => {
  const originalDocument = globalThis.document
  globalThis.document = {
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        innerHTML: '',
        textContent: '',
        className: '',
        setAttribute() {},
        addEventListener() {},
        append() {},
      }
    },
    createTextNode(text) {
      return { textContent: String(text) }
    },
  }
  try {
    const xssNode = el('div', { html: '<img src=x onerror="alert(1)"><script>alert(2)</script>' })
    assert.equal(xssNode.innerHTML, '', 'XSS 载荷不得写入 innerHTML')

    const svgScript = el('div', { html: '<svg onload="alert(1)"><script>alert(1)</script></svg>' })
    assert.equal(svgScript.innerHTML, '', '含 script / on* 的 SVG 不得写入 innerHTML')

    const safeNode = el('div', { html: '<svg viewBox="0 0 12 12"><circle cx="6" cy="6" r="4" /></svg>' })
    assert.match(safeNode.innerHTML, /^<svg viewbox="0 0 12 12"><circle cx="6" cy="6" r="4" \/><\/svg>$/)
  } finally {
    globalThis.document = originalDocument
  }
})
