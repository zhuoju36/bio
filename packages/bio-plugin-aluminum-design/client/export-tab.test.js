/**
 * 导出报告并入结果对话框后的界面契约（源码级断言）。
 *
 * 导出报告不再占用组件设计 Ribbon 的按钮位：结果对话框新增与「控制项 /
 * 结果表 / D/C 统计 / 体系·限制」并列的「导出报告」页签，并保留原有说明与
 * Markdown / CSV / HTML 三种导出。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const panel = readFileSync(new URL('./panel.js', import.meta.url), 'utf8')
const dialogs = readFileSync(new URL('./dialogs.js', import.meta.url), 'utf8')
const index = readFileSync(new URL('./index.js', import.meta.url), 'utf8')

test('结果对话框：新增「导出报告」页签，不在 Ribbon 注册导出命令', () => {
  assert.match(panel, /ALUMINUM_RESULT_TABS = Object\.freeze\(\[[^\]]*'export'[^\]]*\]\)/)
  assert.match(panel, /\['export', t\('aluminum\.ui\.export-report'\)\]/)
  assert.match(panel, /const renderExport = \(\) =>/)
  assert.match(panel, /aluminumApi\.report\(format/)
  assert.doesNotMatch(index, /id: 'aluminum\.export'/, 'Ribbon 不再注册导出报告命令')
  assert.doesNotMatch(dialogs, /openExportDialog|export-aluminum-design-report/, '独立导出对话框已移除')
})
