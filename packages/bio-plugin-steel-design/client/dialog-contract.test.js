/**
 * 对话框尺寸 / 表单结构契约（源码级断言）。
 *
 * 规范 §4.4 的宽度四档与 auto 高度是**风格约定**，没有运行时断言就会在
 * 下一次改动里悄悄退回 1280 写死宽度。这里把关键口径钉在源码上：
 *  - 自建壳宽度 400/520/720/900，body 12px（与宿主壳同一对齐线）；
 *  - 结果对话框只用 xwide(900) + 显式 height:820（例外，理由写在 panel.js）；
 *  - 计算过程不写死高度；导出已并入结果对话框的「导出报告」页签；
 *  - 表单对话框统一用本地 form-kit 的行内结构，不再出现纵向字段类。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const ui = readFileSync(new URL('./ui.js', import.meta.url), 'utf8')
const panel = readFileSync(new URL('./panel.js', import.meta.url), 'utf8')
const dialogs = readFileSync(new URL('./dialogs.js', import.meta.url), 'utf8')
const index = readFileSync(new URL('./index.js', import.meta.url), 'utf8')

test('自建对话框壳：宽度四档 + body 12px 对齐', () => {
  assert.match(ui, /\.bio-steel-dialog\{[^}]*width:520px/)
  assert.match(ui, /\.bio-steel-dialog\.is-compact\{width:400px\}/)
  assert.match(ui, /\.bio-steel-dialog\.is-wide\{width:720px\}/)
  assert.match(ui, /\.bio-steel-dialog\.is-xwide\{width:900px\}/)
  assert.match(ui, /\.bio-steel-body\{[^}]*padding:var\(--bio-dialog-padding\)/)
  assert.doesNotMatch(ui, /width:760px|width:1080px|width:1320px/, '不再写 760/1080/1320 散点宽度')
  assert.doesNotMatch(ui, /\.bio-steel-body\{[^}]*padding:var\(--bio-space-4\)/, 'body 不再叠加 16px')
})

test('结果对话框：xwide(900) + auto 高度，不写死宽度/高度', () => {
  const start = panel.indexOf("title: t('steel.ui.steel-design-results')")
  assert.ok(start > 0, '结果对话框入口存在')
  const block = panel.slice(start - 160, start + 900)
  assert.match(block, /size: 'xwide'/)
  assert.doesNotMatch(block, /(?:^|\n)\s*height:\s*\d+/, '结果对话框使用 auto 高度')
  assert.doesNotMatch(block, /width:\s*1280/, '不得写死 width:1280')
  assert.match(block, /高度按规范默认 \*\*auto\*\*|max-height:88vh/)
})

test('计算过程：宽度用 wide；导出报告已并入结果对话框页签', () => {
  const detail = panel.indexOf("title: t('steel.ui.member-memberid-calculation-steps', { memberId: memberId })")
  assert.ok(detail > 0, '计算过程入口存在')
  assert.match(panel.slice(detail, detail + 140), /size: 'wide'/)
  assert.doesNotMatch(dialogs, /openExportDialog|export-steel-design-report/, '独立导出对话框已移除')
  assert.match(panel, /STEEL_RESULT_TABS = Object\.freeze\(\[[^\]]*'export'[^\]]*\]\)/)
  assert.match(panel, /const renderExport = \(\) =>/)
  assert.match(panel, /steelApi\.report\(format/)
  assert.doesNotMatch(index, /id: 'steel\.export'/, 'Ribbon 不再注册导出报告命令')
})

test('表单对话框：统一本地 form-kit 行内结构，没有纵向字段残留', () => {
  assert.match(dialogs, /class: 'bio-form-grid'/)
  assert.match(dialogs, /formRow\(api,/)
  assert.doesNotMatch(dialogs, /\bfield\(/, '旧 field() 已删除')
  assert.doesNotMatch(dialogs, /bio-steel-grid|bio-steel-field|bio-steel-label-row/, '旧纵向字段类已删除')
  assert.doesNotMatch(ui, /bio-steel-hint|bio-steel-label-row/, '旧自绘 hint popover 已删除')
  assert.doesNotMatch(dialogs, /paramHint|bio-steel-hint/, '旧 ? 实现已删除')
})

test('构件选型对话框可筛选且 Lx/Ly/Lz 带单位标签', () => {
  assert.match(dialogs, /label: 'Lx \(m\)'/)
  assert.match(dialogs, /label: 'Ly \(m\)'/)
  assert.match(dialogs, /label: 'Lz \(m\)'/)
  assert.match(dialogs, /type: 'search'/)
  assert.ok(dialogs.includes("t('steel.ui.matched-total-members-matched', { matched: filtered.length, total: members.length })"), '匹配计数走词条（占位符带实际计数）')
})
