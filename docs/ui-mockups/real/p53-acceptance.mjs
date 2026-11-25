/**
 * p53 验收：「原始模型」结果视图（feat-no-result-view）。
 *
 * 用法：先在 5196 起演示服务（本 worktree 代码），再
 *   node docs/ui-mockups/real/p53-acceptance.mjs
 *
 * 端到端走真实 UI：门式刚架 → 分析/求解 → 结果页 → 点「原始模型」→ 断言
 * 结果图层/色标/结果说明全部消失（不出现「暂无结果」）→ 切回「变形」恢复。
 *
 * 本机没有系统 Chrome，Chromium 来自 Playwright 缓存（executablePath 显式指定）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5196/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1180 } })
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

/** 功能区当前面板里按可见文字点按钮。 */
async function clickPanelButton(name) {
  await page.locator('.bio-shell-ribbon-panel:not([hidden]) button', { hasText: name }).first().click()
  await wait(400)
}

/** 功能区按钮（当前面板）的文字/标题。 */
const ribbonLabels = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bio-shell-ribbon-panel:not([hidden]) button')].map(
      (button) => button.textContent.trim(),
    ),
  )

/** HUD 图例 + 提示条文字：结果说明在 `.bio-viewport-notices`。 */
const viewportText = () =>
  page.evaluate(() => ({
    hud: document.querySelector('.bio-viewport-hud')?.textContent ?? '',
    notices: document.querySelector('.bio-viewport-notices')?.textContent ?? '',
    colorbarDisplay: getComputedStyle(document.querySelector('.bio-viewport-colorbar')).display,
    colorbarText: document.querySelector('.bio-viewport-colorbar')?.textContent ?? '',
  }))

const solved = async () => {
  const response = await page.evaluate(async () => {
    const result = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
    return result.ok ? result.json() : null
  })
  return response?.run?.result !== null && response?.run?.result !== undefined
}

const solve = async () => {
  await page.getByText('分析', { exact: true }).first().click()
  await wait(400)
  await page.getByRole('button', { name: '求解', exact: true }).first().click()
  await wait(7000)
}

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await wait(3000)
note(`打开演示：${BASE}`)

/* ── 1. 求解门式刚架 ───────────────────────────────────── */
if (!(await solved())) await solve()
expect(await solved(), '门式刚架已求解（有结果）')

/* ── 2. 结果页：原始模型按钮存在且带 ✓ / 无 ✓ ───────────── */
await page.getByText('结果', { exact: true }).first().click()
await wait(500)
const labels = await ribbonLabels()
expect(labels.includes('原始模型'), '结果页有「原始模型」按钮', labels.join(' | '))
expect(labels.some((label) => label.includes('变形')), '结果页仍有「变形」按钮')

// 先点变形：进入有结果的状态（色标 / 结果说明可见）。
await clickPanelButton('变形')
await wait(500)
const deformation = await viewportText()
note(`变形视图：colorbar=${deformation.colorbarDisplay}，notices=${JSON.stringify(deformation.notices.slice(0, 120))}`)
expect(deformation.colorbarDisplay === 'block', '变形视图显示色标')
expect(deformation.hud.includes('变形'), '变形视图 HUD 图例含「变形」（长说明已移除，色标保留）')
  expect(!deformation.notices.includes('个结点按'), '变形云图不再写 HUD 长说明（P56 移除）')

/* ── 3. 切「原始模型」：只有模型，无结果图层/色标/结果文字 ── */
await clickPanelButton('原始模型')
await wait(700)
const raw = await viewportText()
note(`原始模型：colorbar=${raw.colorbarDisplay}，hud=${JSON.stringify(raw.hud.slice(0, 160))}，notices=${JSON.stringify(raw.notices)}`)
const rawLabels = await ribbonLabels()
expect(rawLabels.includes('✓ 原始模型'), '当前视图标题带 ✓ 原始模型', rawLabels.join(' | '))
expect(raw.colorbarDisplay === 'none', '原始模型不显示色标')
expect(!raw.notices.includes('暂无结果'), '原始模型不写「暂无结果」')
expect(!/结果|变形|内力|应力|振型|屈曲/.test(raw.notices), '原始模型不写任何结果说明', raw.notices)
expect(raw.hud.includes('原始构架'), 'HUD 仍标明原始构架（模型本身可看）')

await page.screenshot({ path: resolve(SHOT, 'p53-01-raw-model.png') })
note('SHOT p53-01-raw-model.png')

/* ── 4. 切回「变形」：结果图层与色标恢复 ─────────────────── */
await clickPanelButton('变形')
await wait(700)
const back = await viewportText()
const backLabels = await ribbonLabels()
expect(backLabels.includes('✓ 变形'), '切回后标题带 ✓ 变形', backLabels.join(' | '))
expect(back.colorbarDisplay === 'block', '切回变形后色标恢复')
expect(back.hud.includes('变形'), '切回变形后 HUD 图例恢复')

await page.screenshot({ path: resolve(SHOT, 'p53-02-back-to-deformation.png') })
note('SHOT p53-02-back-to-deformation.png')

const failed = checks.filter((check) => !check.pass)
writeFileSync(resolve(SHOT, 'p53-verify-log.txt'), `${log.join('\n')}\n`)
writeFileSync(resolve(SHOT, 'p53-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 1)}\n`)
note(`\n${checks.length - failed.length}/${checks.length} 条断言通过；控制台错误 ${consoleErrors.length} 条`)
if (failed.length > 0) process.exitCode = 1

await browser.close()
