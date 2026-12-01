/**
 * 内联 SVG 图标净化（P324 A6）单测。
 *
 * 钉住"功能区 command.icon 与钢结构 html 分支都只接受白名单 SVG"：脚本、
 * 事件属性、foreignObject、javascript:/data: 一律拒绝；合法图标保持结构。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StubDocument, stub } from './test-dom.ts'
import { applySvgIcon, sanitizeSvgIcon } from './svg-icon.ts'

test('SVG 净化：合法图标原样保留（路径/描边/渐变）', () => {
  const source =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<path d="M4 12h16" stroke-linecap="round"/><circle cx="12" cy="12" r="3"/></svg>'
  const clean = sanitizeSvgIcon(source)
  assert.match(clean, /^<svg /)
  assert.match(clean, /<path d="M4 12h16" stroke-linecap="round" \/>/)
  assert.match(clean, /<circle cx="12" cy="12" r="3" \/>/)
  assert.match(clean, /<\/svg>$/)
})

test('SVG 净化：script / on* / foreignObject / javascript: 全部拒绝', () => {
  assert.equal(sanitizeSvgIcon('<svg><script>alert(1)</script></svg>'), '')
  assert.equal(sanitizeSvgIcon('<svg onload="alert(1)"></svg>'), '')
  assert.equal(sanitizeSvgIcon('<svg><foreignObject><div>x</div></foreignObject></svg>'), '')
  assert.equal(sanitizeSvgIcon('<svg fill="javascript:alert(1)"></svg>'), '')
  assert.equal(sanitizeSvgIcon('<svg fill="url(javascript:alert(1))"></svg>'), '')
  assert.equal(sanitizeSvgIcon('<svg><a href="https://example.com">x</a></svg>'), '')
  assert.equal(sanitizeSvgIcon('<img src=x onerror=alert(1)>'), '')
})

test('SVG 净化：结构必须闭合、根必须是 svg、只允许 url(#id)', () => {
  assert.equal(sanitizeSvgIcon('<path d="M0 0"/>'), '', '根不是 svg')
  assert.equal(sanitizeSvgIcon('<svg><g><path d="M0 0"/></svg>'), '', '标签未闭合')
  assert.equal(sanitizeSvgIcon('<svg><path d="M0 0"/></g></svg>'), '', '多余闭合标签')
  assert.equal(sanitizeSvgIcon('<svg><path d="M0 0">文本</path></svg>'), '', '标签间文本')
  assert.notEqual(
    sanitizeSvgIcon('<svg><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect fill="url(#g)" width="4" height="4"/></svg>'),
    '',
    '同文档 url(#id) 合法',
  )
})

test('SVG 净化：applySvgIcon 只把净化结果写进 innerHTML，非法图标退化首字', () => {
  const doc = new StubDocument()
  const icon = doc.createElement('span') as unknown as HTMLElement & { innerHTML: string }
  icon.innerHTML = ''
  const ok = applySvgIcon(icon, '<svg><path d="M0 0"/></svg>', '图')
  assert.equal(ok, true)
  assert.match(icon.innerHTML, /^<svg>/)
  assert.equal(stub(icon).classList.contains('bio-shell-ribbon-icon-svg'), true)

  const bad = doc.createElement('span') as unknown as HTMLElement & { innerHTML: string }
  bad.innerHTML = ''
  const rejected = applySvgIcon(bad, '<svg onload="alert(1)"></svg>', '图')
  assert.equal(rejected, false)
  assert.equal(bad.innerHTML, '', '未净化内容不会进入 innerHTML')
  assert.equal(bad.textContent, '图', '退化首字')
  assert.equal(stub(bad).classList.contains('bio-shell-ribbon-icon-text'), true)
})
