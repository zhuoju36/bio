/**
 * P67 真机验收：左栏模型树标题下不再有摘要行。
 *
 * 用法：先在本 worktree 起演示服务（5180），再
 *   node docs/ui-mockups/real/p67-acceptance.mjs
 *
 * 在真实 Chromium（Playwright 缓存）上断言：
 *  1. 默认演示：「模型」标题的直接兄弟节点就是分组滚动区（`div.bio-tree-scroll`），
 *     标题下没有 `共 N 根构件 · N 个节点 · N 个支座` 摘要行；树文本不含
 *     `共 N 根构件` / `已选`；底部「文档里没有分组…」提示保留；
 *  2. 多选 3 根构件（走仓库既有的 `bio:struct-select-request` 反向通道，
 *     与树里点截面行选中"引用它的构件"同一条事件路径）后：
 *     树文本仍不含 `已选` / `共 N 根构件`；树仍只高亮主选中一行（梁 #3）；
 *     视口 HUD 显示 `已选 3 个构件`、底栏构件表 note 仍显示 `已选 3 根构件`
 *     ——摘要在别处照常可见；
 *  3. 全程控制台 0 错误。
 *
 * 截图：p67-01-tree-no-summary.png / p67-02-tree-after-selection.png。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5180/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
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
  note(`SHOT ${name}（1600×1000 @2x）`)
}

/** 读取左栏模型树：标题、标题的直接兄弟、树文本、分组顺序、选中行。 */
const readTree = () =>
  page.evaluate(() => {
    const tree = document.querySelector('.bio-model-tree')
    const heading = [...(tree?.querySelectorAll('h3') ?? [])].find(
      (element) => element.textContent.trim() === '模型',
    )
    const next = heading?.nextElementSibling ?? null
    return {
      found: tree !== null,
      heading: heading?.textContent ?? '',
      nextTag: next?.tagName ?? '',
      nextClass: typeof next?.className === 'string' ? next.className : '',
      text: tree?.textContent ?? '',
      selectedMembers: [...(tree?.querySelectorAll('.is-selected[data-item-kind="member"]') ?? [])].map(
        (element) => element.dataset.itemId,
      ),
      directParagraphs: [...(tree?.children ?? [])]
        .filter((element) => element.tagName === 'P')
        .map((element) => element.textContent ?? ''),
      groups: [...(tree?.querySelectorAll('[data-group-header]') ?? [])].map(
        (element) => element.dataset.groupHeader,
      ),
      firstGroupLabel:
        tree?.querySelector('[data-group-header]')?.children[1]?.textContent ?? '',
    }
  })

const readHud = () => page.evaluate(() => document.querySelector('.bio-viewport-hud')?.textContent ?? '')
const readBody = () => page.evaluate(() => document.body.textContent ?? '')
const readProperties = () =>
  page.evaluate(() => document.querySelector('.bio-properties')?.textContent ?? '')

/* ── 打开演示：默认工作区（门式刚架），等视口 HUD 退出"正在加载" ───── */
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForFunction(
  () => {
    const hud = document.querySelector('.bio-viewport-hud')
    return hud !== null && !hud.textContent.includes('正在加载')
  },
  { timeout: 60000 },
)
await wait(600)
note(`打开演示：${BASE}`)
note(`视口 HUD（初始）：${await readHud()}`)

/* ── ① 默认：标题下直接是分组，没有摘要行 ─────────────────────── */
const before = await readTree()
expect(before.found, '左栏存在模型树')
expect(before.heading === '模型', '树标题仍是「模型」', before.heading)
expect(
  before.nextTag === 'DIV' && before.nextClass.includes('bio-tree-scroll'),
  '「模型」标题的直接兄弟是分组滚动区（不是摘要 <p>）',
  `${before.nextTag}.${before.nextClass}`,
)
expect(!/共 \d+ 根构件/.test(before.text), '树文本不含「共 N 根构件」摘要', before.text.slice(0, 60))
expect(!before.text.includes('已选'), '树文本不含「已选」多选摘要')
expect(
  before.directParagraphs.some((text) => text.includes('文档里没有分组')),
  '底部「文档里没有分组」提示保留（没有顺手删别的行）',
  JSON.stringify(before.directParagraphs),
)
expect(
  before.groups.slice(0, 2).join(',') === 'materials,sections',
  '标题下第一个分组是材料、第二个是截面',
  before.groups.join(','),
)
expect(before.firstGroupLabel.startsWith('材料'), '第一个分组标签是「材料」', before.firstGroupLabel)
note(`树文本前 60 字：${before.text.slice(0, 60)}`)
await screenshot('p67-01-tree-no-summary.png')

/* ── ② 多选 3 根构件：树仍不出现摘要，选区/底栏照常 ─────────────── */
// 与「树里点截面行 → 选中引用它的全部构件」同一条反向事件通道。
const handled = await page.evaluate(() => {
  const detail = { members: [1, 2, 3], nodes: [] }
  window.dispatchEvent(new CustomEvent('bio:struct-select-request', { detail }))
  return detail.handled === true
})
await wait(900)
expect(handled, '多选事件被视口接受（3 根构件）')

const after = await readTree()
const hud = await readHud()
const body = await readBody()
const properties = await readProperties()
expect(!after.text.includes('已选'), '多选后树文本仍不含「已选」摘要')
expect(!/共 \d+ 根构件/.test(after.text), '多选后树文本仍不含「共 N 根构件」')
expect(
  after.selectedMembers.length === 1 && after.selectedMembers[0] === '3',
  '树仍只高亮主选中一行（梁 #3）',
  JSON.stringify(after.selectedMembers),
)
expect(hud.includes('已选 3 个构件'), '视口 HUD 仍给出多选规模', hud)
expect(body.includes('已选 3 根构件'), '底栏构件表 note 仍显示「已选 3 根构件」')
expect(properties.includes('已选 3 个'), '属性面板仍显示多选摘要')
note(`多选后 HUD：${hud}`)
note(`多选后树选中行：${JSON.stringify(after.selectedMembers)}`)
await screenshot('p67-02-tree-after-selection.png')

/* ── ③ 控制台错误 ───────────────────────────────────────────── */
expect(consoleErrors.length === 0, '控制台 0 错误', JSON.stringify(consoleErrors.slice(0, 3)))

/* ── 汇总 / 写日志 ───────────────────────────────────────────── */
const passed = checks.filter((check) => check.pass).length
note('')
note(`结果：${passed}/${checks.length} 断言通过；控制台错误 ${consoleErrors.length} 条`)
if (consoleErrors.length > 0) {
  for (const error of consoleErrors) note(`  CONSOLE_ERROR ${error}`)
}
const failed = checks.filter((check) => !check.pass)
if (failed.length > 0) {
  for (const check of failed) note(`  FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
}
writeFileSync(
  resolve(SHOT, 'p67-verify-log.txt'),
  `${log.join('\n')}\n`,
  'utf8',
)
await browser.close()
process.exit(failed.length === 0 ? 0 : 1)
