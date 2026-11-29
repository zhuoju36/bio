/**
 * P204 真实模型端到端验收：DeepSeek 选工具 → 确认 → 执行 → 读回填。
 *
 * 前置（不在脚本里保存密钥）：
 *   - 起一个 arch-scheme 演示服务，并设置 DEEPSEEK_API_KEY；
 *   - 例：PORT=5269 BIO_PROFILE=arch-scheme BIO_DATA_DIR=/tmp/ai-e2e-data \
 *         DEEPSEEK_API_KEY=... node examples/bio-demo-web/server.ts
 *   - 然后：node docs/ui-mockups/real/p204-ai-e2e.mjs
 *
 * 断言：AI 状态已配置；提示后出现变更提案；应用后文档出现
 * (0,0,0)-(1,0,0) 的 line（含两点）；助手回复报告长度 1.000 m；
 * 工具执行记录含 cad.create_line；0 pageerror / 0 非预期 console error。
 */
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BASE = process.env.BIO_AI_E2E_URL ?? 'http://127.0.0.1:5269/'
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PROMPT =
  '创建一条从坐标 (0,0,0) 到 (1,0,0) 的直线。创建后读取文档，用一句话告诉我这条线的长度。'

const checks = []
const note = (line) => {
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const status = await (await fetch(`${BASE}api/ai/status`)).json()
  expect(status.configured === true, 'AI 已配置 Key', JSON.stringify(status))
  expect(status.provider === 'deepseek', 'provider=deepseek', String(status.provider))

  // 每次从空文档开始，避免上一次验收留下的对象影响断言。
  const reset = await fetch(`${BASE}api/geo/new`, { method: 'POST' })
  expect(reset.ok, '新文档重置成功', String(reset.status))

  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 120000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await wait(1500)

  await page.locator('.bio-ai-input').fill(PROMPT)
  await page.locator('.bio-ai-send-btn').click()
  note('已发送提示词')

  let applied = 0
  const started = Date.now()
  let sawProposal = false
  while (Date.now() - started < 180000) {
    const proposal = page.locator('.bio-ai-proposal:not(.is-hidden)')
    if ((await proposal.count()) > 0 && (await proposal.first().isVisible())) {
      sawProposal = true
      const text = await proposal.first().innerText()
      note(`提案：${text.slice(0, 300).replace(/\n/g, ' | ')}`)
      const apply = proposal.locator('[data-act="apply"]')
      if ((await apply.count()) > 0) {
        await apply.click()
        applied += 1
        note(`应用第 ${applied} 次`)
      }
      await wait(1500)
      continue
    }
    const state = await page.evaluate(() => window.__cad3dGeo.state())
    const line = state.document.objects.find((object) => object.kind === 'line')
    const idle = (await page.locator('.bio-ai-send-btn').innerText()).trim() === '发送'
    if (line !== undefined && idle) break
    await wait(1500)
  }
  await wait(2500)

  const state = await page.evaluate(() => window.__cad3dGeo.state())
  const objects = state.document.objects
  const line = objects.find((object) => object.kind === 'line')
  const points = new Map(objects.filter((o) => o.kind === 'point').map((o) => [o.id, o.point]))
  expect(sawProposal === true, '模型产生变更提案')
  expect(applied >= 1, '提案已应用', String(applied))
  expect(line !== undefined, '文档出现直线', JSON.stringify(line))
  if (line !== undefined) {
    const a = points.get(line.start)
    const b = points.get(line.end)
    expect(JSON.stringify(a) === '[0,0,0]', '起点 = (0,0,0)', JSON.stringify(a))
    expect(JSON.stringify(b) === '[1,0,0]', '终点 = (1,0,0)', JSON.stringify(b))
    if (a !== undefined && b !== undefined) {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      expect(Math.abs(length - 1) < 1e-9, '线长 = 1.000 m', String(length))
    }
  }

  const bubbles = await page.locator('.bio-ai-bubble').allInnerTexts()
  const assistant = bubbles.filter((text) => text !== PROMPT).join('\n')
  expect(/1\.000\s*m|长度[^\n]*1(\.000)?\s*m/.test(assistant), '助手回复报告长度 1.000 m', assistant.slice(-240))
  const toolRows = await page.locator('.bio-ai-tool, .bio-ai-msg').allInnerTexts()
  expect(
    (await page.locator('text=cad.create_line').count()) > 0,
    '界面记录 cad.create_line 工具执行',
    toolRows.filter((text) => text.includes('cad.create_line')).join(' | ').slice(0, 160),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpected = consoleErrors.filter(
    (text) => !/status of (503|409|404)/.test(text) && !/Failed to load resource/.test(text),
  )
  expect(unexpected.length === 0, '0 非预期 console error', unexpected.slice(0, 3).join(' | '))

  await page.screenshot({ path: resolve(HERE, 'p204-ai-e2e.png'), fullPage: true })
  await browser.close()
}

let fatal = null
try {
  await main()
} catch (error) {
  fatal = error
  note(`FAIL 异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
}
const passed = checks.filter((c) => c.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P204 真实模型端到端验收（DeepSeek → cad.create_line → 读回填）',
  '',
  `- 服务：${BASE}`,
  `- 断言：${passed}/${checks.length} PASS；FAIL ${failed}`,
  ...checks.map((c) => `${c.pass ? 'PASS' : 'FAIL'} ${c.label}`),
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal.message}`,
].join('\n')
writeFileSync(resolve(HERE, 'p204-verify-log.txt'), `${summary}\n`)
console.log(`\nP204 ${passed}/${checks.length} PASS；FAIL ${failed}`)
if (failed > 0) process.exitCode = 1
