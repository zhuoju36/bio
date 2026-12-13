/**
 * ADR-0070 M3 真机验收：生成对话框轴线参照 + struct.axis_* AI 工具。
 *
 * 自起 struct 服务（默认 5939，不碰 5199），打开 portal-frame，造 2 条轴线
 * （1 可见 + 1 隐藏）：
 *  A. 生成对话框里轴线参照只画可见的 1 条，图例「参照：1 条轴线」，节点/构件计数不变
 *  B. Ribbon「编辑轴网」能打开并列出轴线；「直线轴线」进入 AX 命令态
 *  C. 4 个 AI 工具：list/create/update（空 patch 拒绝）/delete
 *  D. 0 pageerror / 0 非预期 console error
 *
 * 运行：node docs/ui-mockups/real/axes-m3-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['AXES_M3_PORT'] ?? 5939)
const BASE = `http://127.0.0.1:${PORT}`
const CHROME_BIN = '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'
const LOG_PATH = join(HERE, 'axes-m3-verify-log.txt')
const lines = []
const failures = []
const log = (text) => {
  lines.push(text)
  console.log(text)
}
const expect = (ok, name, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}

const dataDir = mkdirSync(join(tmpdir(), `axes-m3-${Date.now()}`), { recursive: true })
const server = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO,
  env: { ...process.env, PORT: String(PORT), BIO_PROFILE: 'struct', BIO_DATA_DIR: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
})
server.stderr.on('data', () => {})

async function waitServer() {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/api/profile`)
      if (response.ok) return
    } catch {}
    await new Promise((done) => setTimeout(done, 300))
  }
  throw new Error('服务未就绪')
}

try {
  await waitServer()
  const state = await fetch(`${BASE}/api/state?workspace=portal-frame`).then((response) => response.json())
  const opened = await fetch(`${BASE}/api/struct/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ document: state.projectDocument ?? state.document, workspace: 'portal-frame' }),
  })
  expect(opened.ok, 'A0 打开 portal-frame', String(opened.status))
  const before = await fetch(`${BASE}/api/struct/state`).then((response) => response.json())
  const created = await fetch(`${BASE}/api/struct/axes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      axes: [
        { name: 'A1', curve: { kind: 'line', start: [0, 0, 0], end: [6, 0, 0] } },
        { name: 'A2', curve: { kind: 'line', start: [0, 3, 0], end: [6, 3, 0] }, visible: false },
      ],
    }),
  }).then((response) => response.json())
  expect(created.ok === true && created.createdIds?.length === 2, 'A1 造 2 条轴线（1 条隐藏）', JSON.stringify(created.createdIds))

  const browser = await chromium.launch({ executablePath: CHROME_BIN })
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } })
    const errors = []
    const consoleErrors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => Boolean(window.__structAxisAiTools), null, { timeout: 90_000 })
    await page.waitForTimeout(2500)

    /* A. 生成对话框：轴线参照 */
    const clickText = async (text) => {
      const clicked = await page.evaluate((label) => {
        const nodes = [...document.querySelectorAll('button, [role="button"], .bio-ribbon-command')]
        const target = nodes.find((node) => (node.textContent ?? '').trim() === label)
        if (!target) return false
        target.click()
        return true
      }, text)
      if (!clicked) throw new Error(`找不到按钮：${text}`)
    }
    await clickText('轴网生成')
    await page.waitForTimeout(2500)
    const dialog = await page.evaluate(() => ({
      paths: document.querySelectorAll('[data-role="axis-reference"]').length,
      legend: [...document.querySelectorAll('.gen-preview-note')].map((node) => node.textContent ?? '').join(' | '),
      counts: document.querySelector('.gen-summary-counts')?.textContent ?? '',
    }))
    log(`生成对话框：${JSON.stringify(dialog)}`)
    expect(dialog.paths === 1, 'B1 轴线参照只画可见的 1 条', String(dialog.paths))
    expect(dialog.legend.includes('参照：1 条轴线'), 'B2 图例「参照：1 条轴线」', dialog.legend)
    expect(dialog.counts.includes('节点') && !dialog.counts.includes('轴线'), 'B3 节点/构件计数不含轴线字样', dialog.counts)
    await page.keyboard.press('Escape')

    /* B. Ribbon：编辑轴网 / 直线轴线 */
    await clickText('编辑轴网')
    await page.waitForTimeout(1500)
    const editDialog = await page.evaluate(() => ({
      hasA1: (document.body.textContent ?? '').includes('A1'),
      hasA2: (document.body.textContent ?? '').includes('A2'),
    }))
    expect(editDialog.hasA1 && editDialog.hasA2, 'C1 编辑轴网列出 A1/A2', JSON.stringify(editDialog))
    await page.keyboard.press('Escape')

    await clickText('直线轴线')
    await page.waitForTimeout(800)
    const draw = await page.evaluate(() => window.__structAxisDraw?.() ?? null)
    expect(draw?.commandId === 'AX', 'C2 直线轴线进入 AX 命令态', JSON.stringify(draw?.commandId))
    await page.keyboard.press('Escape')

    /* D. AI 工具 */
    const ai = await page.evaluate(async () => {
      const call = (name, args) => window.__structAxisAiTools.call(name, args)
      const list0 = await call('struct.axis_list', { includeCurve: false })
      const create = await call('struct.axis_create', {
        axes: [{ name: 'AI-L', curve: { kind: 'line', start: [1, 1, 0], end: [2, 1, 0] } }],
      })
      const list1 = await call('struct.axis_list', { includeCurve: false })
      const id = list1.axes[list1.axes.length - 1].id
      const update = await call('struct.axis_update', { id, patch: { name: 'AI-L2' } })
      const empty = await call('struct.axis_update', { id, patch: {} })
      const remove = await call('struct.axis_delete', { id })
      return { list0, create, list1, update, empty, remove }
    })
    expect(ai.list0.ok === true && ai.list0.count === 2, 'D1 axis_list count=2', String(ai.list0.count))
    expect(ai.create.ok === true && ai.create.createdIds?.length === 1, 'D2 axis_create 创建 1 条', JSON.stringify(ai.create.createdIds))
    expect(ai.list1.count === 3, 'D3 创建后 count=3', String(ai.list1.count))
    expect(ai.update.ok === true && ai.update.axis?.name === 'AI-L2', 'D4 axis_update 改名落库', JSON.stringify(ai.update.axis?.name))
    expect(ai.empty.ok === false && /patch/.test(ai.empty.message ?? ''), 'D5 空 patch 被拒绝', ai.empty.message)
    expect(ai.remove.ok === true && ai.remove.remaining === 2, 'D6 axis_delete 删除后剩 2', JSON.stringify(ai.remove))

    const after = await fetch(`${BASE}/api/struct/axes`).then((response) => response.json())
    expect(after.axes?.length === 2, 'E1 GET 轴线回到 2 条', String(after.axes?.length))

    expect(errors.length === 0, 'F1 0 pageerror', errors.slice(0, 2).join(' | '))
    expect(consoleErrors.length === 0, 'F2 0 非预期 console error', consoleErrors.slice(0, 2).join(' | '))

    await page.screenshot({ path: join(HERE, 'axes-m3.png') })
    await page.close()
  } finally {
    await browser.close()
  }
} catch (error) {
  failures.push('exception')
  log(`FAIL exception  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  server.kill('SIGKILL')
  log(failures.length === 0 ? 'ALL_OK' : `FAILURES=${failures.join(',')}`)
  writeFileSync(LOG_PATH, `${lines.join('\n')}\n`, 'utf8')
  process.exit(failures.length === 0 ? 0 : 1)
}
