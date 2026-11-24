/**
 * 时程分析界面验收截图脚本（feat-time-history）。
 *
 * 用法：先按 th-acceptance.md 在 5299 起演示服务，再
 *   node docs/ui-mockups/real/th-acceptance.mjs
 *
 * 本机没有系统 Chrome，Chromium 来自 Playwright 的缓存（见下方 executablePath）。
 * 端到端走**真实 UI 操作**：定义 → 工况… → 新建/编辑 → 求解，不直接改文档 JSON。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5299/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1180 } })
const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(String(e)))

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const state = () => page.evaluate(async () => (await fetch('/api/struct/state')).json())
const timeHistoryOf = async () => (await state()).run?.result?.timeHistory
const peaksOf = async () => (await timeHistoryOf())?.peak?.displacements ?? null
const fmtPeaks = (peaks) =>
  peaks === null ? '(无时程结果)' : peaks.map((value, index) => `#${index}=${value}`).join(', ')
const widenRight = async () => {
  await page.evaluate(() => {
    const shell = document.querySelector('.bio-shell')
    if (shell) shell.style.setProperty('--bio-right-width', '640px')
  })
  await page.waitForTimeout(300)
}
const scrollCurve = async () => {
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas.bio-th-curve')
    if (canvas) canvas.scrollIntoView({ block: 'center' })
  })
  await page.waitForTimeout(400)
}
const waitSolve = async () => {
  await page.getByRole('button', { name: '求解', exact: true }).first().click()
  await page.waitForTimeout(4500)
}
const screenshot = async (name) => {
  await widenRight()
  await scrollCurve()
  await page.screenshot({ path: resolve(SHOT, name) })
  console.log('SHOT', name)
}
const openCases = async () => {
  await page.getByText('定义', { exact: true }).first().click()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: /^工况…/ }).first().click()
  await page.waitForTimeout(700)
}
const chooseCase = async (name) => {
  await page.locator(`.case-list-item[data-case-name="${name}"]`).click()
  await page.waitForTimeout(500)
}
const saveCase = async () => {
  await page.locator('.case-ok').click()
  await page.waitForTimeout(1200)
}
const solveTab = async () => {
  await page.getByText('分析', { exact: true }).first().click()
  await page.waitForTimeout(400)
}

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(3000)

// ① 新建时程工况 + 构件 #1 i 端 UZ 常数 1000 N
await openCases()
await page.locator('.case-name').fill('时程')
await page.locator('.case-type').selectOption('time-history')
await page.waitForTimeout(400)
await page.locator('.case-param-spec-dt').fill('0.01')
await page.locator('.case-param-spec-steps').fill('100')
await page.locator('.case-th-add').click()
await page.waitForTimeout(300)
await page.locator('.case-th-member-0').selectOption('1')
await page.locator('.case-th-end-0').selectOption('i')
await page.locator('.case-th-dof-0').selectOption('2')
await page.locator('.case-th-a-0').fill('1000')
await page.waitForTimeout(300)
await page.screenshot({ path: resolve(SHOT, 'th-01-case-dialog.png') })
await saveCase()
note(`① 保存成功：${JSON.stringify((await state()).document.loadCases.find((c) => c.type === 'time-history'))}`)

// ② 求解
await solveTab()
await waitSolve()
const peakLiteral = await peaksOf()
note(`② 字面施加点（构件 #1 i 端 = 固定支座）峰值：${fmtPeaks(peakLiteral)}`)
await screenshot('th-02-solved-curve.png')

// ③ 施加点改成构件 #2 i 端
await openCases()
await chooseCase('时程')
await page.locator('.case-th-member-0').selectOption('2')
await page.waitForTimeout(300)
await saveCase()
await solveTab()
await waitSolve()
const peakMoved = await peaksOf()
note(`③ 施加点改为构件 #2 i 端后峰值：${fmtPeaks(peakMoved)}`)
await screenshot('th-03-target-changed.png')

// ④ 波形 trig，周期 0.5 s
await openCases()
await chooseCase('时程')
await page.locator('.case-th-kind-0').selectOption('trig')
await page.waitForTimeout(400)
await page.locator('.case-th-b-0').fill('0.5')
await page.locator('.case-th-c-0').fill('0')
await page.waitForTimeout(300)
await saveCase()
await solveTab()
await waitSolve()
note(`④ trig：${JSON.stringify(await page.evaluate(() => {
  const canvas = document.querySelector('canvas.bio-th-curve')
  return canvas === null ? null : { dof: canvas.dataset.dof, points: canvas.dataset.points, tMax: canvas.dataset.tMax, unit: canvas.dataset.unit }
}))}`)
await screenshot('th-04-trig-curve.png')

// ⑤ method:'modal'
await openCases()
await page.locator('.case-list-new').click()
await page.waitForTimeout(300)
await page.locator('.case-name').fill('模态')
await page.locator('.case-type').selectOption('modal')
await page.waitForTimeout(300)
await saveCase()
await openCases()
await chooseCase('时程')
await page.locator('.case-param-spec-thMethod').selectOption('modal')
await page.waitForTimeout(400)
await page.locator('.case-param-spec-modalCase').fill('模态')
await page.waitForTimeout(300)
await saveCase()
await solveTab()
await waitSolve()
const errorText = await page.locator('.bio-results').innerText()
note(`⑤ 面板含 method='modal' 原文：${/method='modal'/.test(errorText)}`)
await screenshot('th-05-modal-error.png')

// ⑥ 控制台错误
writeFileSync(resolve(SHOT, 'th-06-console-errors.txt'), JSON.stringify(consoleErrors, null, 1) + '\n')
note(`⑥ 控制台错误数：${consoleErrors.length}`)
writeFileSync(resolve(SHOT, 'th-verify-log.txt'), log.join('\n') + '\n')
await browser.close()
