/**
 * p58 验收：功能区「定义入口统一」——荷载样式/工况/组合/生成组合都在定义页。
 *
 * 用法：先在本 worktree 起演示服务（5189），再
 *   node docs/ui-mockups/real/p58-acceptance.mjs
 *
 * 端到端走真实 UI（Playwright + 本机缓存里的 Chromium）：
 *  1. 定义页：分组顺序 材料 / 截面 / 分组 / 荷载样式 / 工况与组合，
 *     且「荷载样式…」只出现一次、「工况… / 组合… / 生成组合」同组；
 *  2. 荷载页：只剩 施加/卸载，没有任何"打开定义对话框"的按钮；
 *  3. 点定义页「荷载样式…」→ 弹出荷载样式对话框（真实控制器）；
 *  4. 截图 p58-01/02/03，日志写 p58-verify-log.txt。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5189/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}

const wait = (ms) => page.waitForTimeout(ms)
const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

/** 当前页（tab）的分组清单：`[{ label, buttons: [{ text, command }] }]`。 */
const groupsOf = (tab) =>
  page.evaluate((tabId) => {
    const panel = document.querySelector(`.bio-shell-ribbon-panel[data-tab="${tabId}"]`)
    if (panel === null) return null
    return [...panel.querySelectorAll('.bio-shell-ribbon-group')].map((group) => ({
      label: group.getAttribute('aria-label'),
      buttons: [...group.querySelectorAll('button')].map((button) => ({
        text: button.textContent.trim(),
        command: button.getAttribute('data-command'),
      })),
    }))
  }, tab)

const activeTab = () =>
  page.evaluate(() => document.querySelector('.bio-shell-ribbon-tab.is-active')?.getAttribute('data-tab'))

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await wait(3000)
note(`打开演示：${BASE}`)

/* ── 1. 定义页：分组与按钮清单 ───────────────────────────── */
await page.locator('.bio-shell-ribbon-tab[data-tab="define"]').click()
await wait(500)
expect((await activeTab()) === 'define', '已切到定义页')
const defineGroups = await groupsOf('define')
note(`定义页分组：${defineGroups.map((group) => group.label).join(' / ')}`)
for (const group of defineGroups) {
  note(`  分组「${group.label}」→ ${group.buttons.map((button) => button.text).join(' | ')}`)
}

const expectedDefineGroups = ['材料', '截面', '分组', '荷载样式', '工况与组合']
expect(
  JSON.stringify(defineGroups.map((group) => group.label)) === JSON.stringify(expectedDefineGroups),
  '定义页分组顺序为 材料 / 截面 / 分组 / 荷载样式 / 工况与组合',
  defineGroups.map((group) => group.label).join(' / '),
)

const expectedDefineButtons = [
  ['材料', ['材料…（1）', '材料库…']],
  ['截面', ['截面…（2）', '截面库…']],
  ['分组', ['楼层分组', '构件组']],
  ['荷载样式', ['荷载样式…']],
  ['工况与组合', ['工况…（2）', '组合…（1）', '生成组合']],
]
expect(
  JSON.stringify(
    defineGroups.map((group) => [group.label, group.buttons.map((button) => button.text)]),
  ) === JSON.stringify(expectedDefineButtons),
  '定义页每组按钮清单与目标布局一致（材料 2 / 截面 2 / 分组 2 / 荷载样式 1 / 工况与组合 3）',
  JSON.stringify(defineGroups.map((group) => group.buttons.map((button) => button.text))),
)

const defineCommands = defineGroups.flatMap((group) => group.buttons.map((button) => button.command))
for (const [label, id] of [
  ['荷载样式', 'struct.load.style'],
  ['工况', 'struct.define.case'],
  ['组合', 'struct.define.combination'],
  ['生成组合', 'struct.load.generate-combinations'],
]) {
  const count = defineCommands.filter((command) => command === id).length
  expect(count === 1, `定义页「${label}」命令恰好 1 个`, `${id} × ${count}`)
}
expect(
  !defineCommands.includes('struct.load.case') && !defineCommands.includes('struct.load.combination'),
  '定义页没有重复的 struct.load.case / struct.load.combination',
  defineCommands.join(' | '),
)
// 荷载样式在「荷载样式」组，工况/组合/生成组合在「工况与组合」组（按 DOM 父组判定）。
const groupOfCommand = (id) =>
  defineGroups.find((group) => group.buttons.some((button) => button.command === id))?.label
expect(
  groupOfCommand('struct.load.style') === '荷载样式',
  '荷载样式命令位于独立分组「荷载样式」',
  String(groupOfCommand('struct.load.style')),
)
expect(
  ['struct.define.case', 'struct.define.combination', 'struct.load.generate-combinations'].every(
    (id) => groupOfCommand(id) === '工况与组合',
  ),
  '工况 / 组合 / 生成组合同在「工况与组合」分组',
)
await screenshot('p58-01-define-tab.png')

/* ── 2. 荷载页：只剩施加/卸载 ────────────────────────────── */
await page.locator('.bio-shell-ribbon-tab[data-tab="load"]').click()
await wait(500)
expect((await activeTab()) === 'load', '已切到荷载页')
const loadGroups = await groupsOf('load')
note(
  `荷载页分组：${loadGroups
    .map((group) => `${group.label}（${group.buttons.map((button) => button.text).join(' / ')}）`)
    .join(' / ')}`,
)
expect(loadGroups.length === 1 && loadGroups[0].label === '施加', '荷载页只有「施加」一个分组')
const loadButtons = loadGroups.flatMap((group) => group.buttons)
expect(
  JSON.stringify(loadButtons.map((button) => [button.text, button.command])) ===
    JSON.stringify([
      ['施加荷载', 'struct.load.apply'],
      ['删除荷载', 'struct.load.remove'],
    ]),
  '荷载页按钮恰好 施加荷载 / 删除荷载',
  loadButtons.map((button) => button.text).join(' | '),
)
const definitionWords = ['荷载样式', '工况', '组合', '生成组合']
expect(
  loadButtons.every((button) => !definitionWords.some((word) => button.text.includes(word))),
  '荷载页没有任何"打开定义对话框"的按钮（按标题文字）',
  loadButtons.map((button) => button.text).join(' | '),
)
expect(
  !loadButtons.some((button) =>
    ['struct.load.style', 'struct.define.case', 'struct.define.combination', 'struct.load.generate-combinations', 'struct.load.case', 'struct.load.combination'].includes(
      button.command,
    ),
  ),
  '荷载页没有任何定义命令（按 data-command）',
  loadButtons.map((button) => button.command).join(' | '),
)
await screenshot('p58-02-load-tab.png')

/* ── 3. 定义页「荷载样式…」→ 样式对话框 ─────────────────── */
await page.locator('.bio-shell-ribbon-tab[data-tab="define"]').click()
await wait(400)
await page.locator('.bio-shell-ribbon-button[data-command="struct.load.style"]').click()
await wait(700)
const dialog = await page.evaluate(() => {
  const node = document.querySelector('.bio-dialog-layer .bio-dialog')
  if (node === null) return null
  const box = node.getBoundingClientRect()
  return {
    id: node.getAttribute('data-dialog-id'),
    title: node.querySelector('.bio-dialog-title')?.textContent.trim() ?? '',
    body: node.querySelector('.bio-dialog-body')?.textContent.trim().replace(/\s+/g, ' ') ?? '',
    footer: node.querySelector('.bio-dialog-footer')?.textContent.trim().replace(/\s+/g, ' ') ?? '',
    width: box.width,
    height: box.height,
  }
})
note(`样式对话框：${JSON.stringify(dialog)}`)
expect(dialog !== null && dialog.width > 0 && dialog.height > 0, '点「荷载样式…」弹出可见对话框')
expect(dialog?.id === 'struct-workbench.loads.pattern', '弹出的对话框是荷载样式编辑器（data-dialog-id）', String(dialog?.id))
expect((dialog?.title ?? '').includes('荷载样式'), '对话框标题含「荷载样式」', dialog?.title)
expect((dialog?.body ?? '').includes('名称') && (dialog?.body ?? '').includes('种类'), '对话框正文含 名称 / 种类 字段', dialog?.body?.slice(0, 80))
expect((dialog?.footer ?? '').includes('保存'), '对话框底部有「保存」按钮', dialog?.footer)
await screenshot('p58-03-pattern-dialog.png')

expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | '))

const failed = checks.filter((check) => !check.pass)
writeFileSync(resolve(SHOT, 'p58-verify-log.txt'), `${log.join('\n')}\n`)
note(`\n${checks.length - failed.length}/${checks.length} 条断言通过；控制台错误 ${consoleErrors.length} 条`)
if (failed.length > 0) process.exitCode = 1

await browser.close()
