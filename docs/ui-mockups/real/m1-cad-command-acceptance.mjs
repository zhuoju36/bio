/** ADR-0068 M1 真机验收：AutoCAD 式命令行（别名/极坐标/直接距离）。 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['CAD_CMD_PORT'] ?? 5916)
const BASE = `http://127.0.0.1:${PORT}`
const DRAFT_MODULE =
  process.env['DRAFT_MODULE'] ?? resolve(REPO, '../draft-rs/pkg/draft_io.js')
const LOG_PATH = join(HERE, 'm1-cad-command-verify-log.txt')
const SHOT_PATH = join(HERE, 'm1-cad-command.png')
const CHROME_BIN = process.env['CAD_CMD_CHROME'] ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'

const lines = []
const log = (text) => { lines.push(text); console.log(text) }
const failures = []
const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}

function startServer() {
  const dataDir = mkdirSync(join(tmpdir(), `cad-cmd-${Date.now()}`), { recursive: true })
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'cad-only',
      DRAFT_MODULE,
      BIO_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  return child
}

async function waitForServer(timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { const r = await fetch(`${BASE}/api/profile`); if (r.ok) return await r.json() } catch {}
    await new Promise((done) => setTimeout(done, 400))
  }
  throw new Error('服务未就绪（cad-only 需要 DRAFT_MODULE）')
}

let server = null
try {
  server = startServer()
  const profile = await waitForServer()
  check('cad-only profile 启动', (profile.profile?.id ?? profile.id) === 'cad-only')

  const browser = await chromium.launch({ executablePath: CHROME_BIN })
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean(window.__draftViewportApi), null, { timeout: 60_000 })

  // 底部 dock 默认可能停在别的标签：先点「命令」，输入框才展开到可用状态。
  await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.bio-dock-tab, .bio-tab, [role="tab"]')]
    const node = tabs.find((tab) => /命令/.test((tab.textContent ?? '').trim()))
    if (node !== undefined) node.click()
  })
  await page.waitForTimeout(400)

  const box = await page.evaluate(() => {
    const el = document.querySelector('input[aria-label="命令输入"]')
    if (el === null) return null
    const rect = el.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, hidden: rect.width === 0 || rect.height === 0 }
  })
  check('命令输入框可见', box !== null && box.hidden === false)
  await page.mouse.click(box.x, box.y)
  await page.waitForTimeout(150)

  const submit = async (text) => {
    await page.keyboard.type(text, { delay: 15 })
    await page.keyboard.press('Enter')
    await page.waitForTimeout(250)
  }
  const entityCount = () => page.evaluate(() => window.__draftViewportApi.editor.entities.length)
  const lastEntity = () => page.evaluate(() => {
    const list = window.__draftViewportApi.editor.entities
    return list[list.length - 1] ?? null
  })
  const lengthOf = (entity) => {
    const points = entity?.points
    if (!Array.isArray(points) || points.length < 4) return null
    return Math.hypot(points[2] - points[0], points[3] - points[1])
  }

  // 1) 别名 l + 极坐标 5000<45
  const before = await entityCount()
  await submit('l')
  await submit('0,0')
  await submit('5000<45')
  await submit('')
  const polarLine = await lastEntity()
  check('别名 l 新建实体', (await entityCount()) === before + 1)
  check('极坐标 5000<45 建出长度 5000 的线',
    polarLine?.kind === 'line' && Math.abs(lengthOf(polarLine) - 5000) < 0.01,
    JSON.stringify(polarLine?.points ?? null))

  // 2) 直接距离：先给起点，移动鼠标定方向，再直接敲 3000
  await submit('l')
  await submit('0,0')
  await page.mouse.move(1000, 450) // 视口内任意方向
  await page.waitForTimeout(150)
  await submit('3000')
  await submit('')
  const distanceLine = await lastEntity()
  check('直接距离输入 3000 建出长度 3000 的线',
    distanceLine?.kind === 'line' && Math.abs(lengthOf(distanceLine) - 3000) < 0.01,
    JSON.stringify(distanceLine?.points ?? null))

  check('无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  await page.screenshot({ path: SHOT_PATH })
  check('截图已保存', true, SHOT_PATH)
  await browser.close()
} catch (error) {
  failures.push('exception')
  log(`FAIL exception  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  if (server !== null) { server.kill('SIGKILL'); await new Promise((done) => server.once('exit', done)) }
  log(failures.length === 0 ? 'ALL_OK' : `FAILURES=${failures.join(',')}`)
  writeFileSync(LOG_PATH, `${lines.join('\n')}\n`, 'utf8')
  process.exit(failures.length === 0 ? 0 : 1)
}
