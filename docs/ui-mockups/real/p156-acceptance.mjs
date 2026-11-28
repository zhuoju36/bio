/**
 * P156：三维视图在「原始 → 位移 → 框架内力 → 框架应力」以及跨工况切换时
 * 必须真正更新。用 canvas 截图哈希钉住“画面变了”，而不是只看 store 字段。
 *
 * 端口 5217，数据/工作区 /tmp/p156-* 隔离；夹具 examples/three-story-frame.project.json。
 */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P156_PORT ?? 5217)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p156-data'
const WORKSPACE_DIR = '/tmp/p156-workspace'
const WORKSPACE_NAME = '三层框架示例'
const WORKSPACE_ID = `default:${WORKSPACE_NAME}`
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE = process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p156-verify-log.txt')

const log = []
const checks = []
const note = (line) => { log.push(line); console.log(line) }
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n'); buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}
async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) throw new Error('服务装配失败')
    await wait(200)
  }
  throw new Error('服务 180s 内未启动')
}
async function stopServer() {
  const proc = child; child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => { if (!settled) { settled = true; done() } }
    proc.once('exit', finish)
    try { proc.kill('SIGTERM') } catch { finish() }
    setTimeout(finish, 5000)
  })
}

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(PROJECT_DIR, { recursive: true })
  copyFileSync(PROJECT_SRC, join(PROJECT_DIR, 'project.json'))
  note(`夹具 ${PROJECT_SRC} → ${PROJECT_DIR}/project.json`)

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: { ...process.env, PORT: String(PORT), BIO_DATA_DIR: DATA_DIR, BIO_WORKSPACE_DIR: WORKSPACE_DIR, FEMRS_MODULE },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
  await wait(1200)
  const response = page.waitForResponse((item) => item.url().includes('/api/state') && item.status() === 200, { timeout: 60_000 })
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await response
  await wait(2500)

  const solved = await page.evaluate(async () => {
    const { store, applySolutionPayload } = await import('/plugins/bio-plugin-struct/store.js')
    const res = await fetch('/api/solve/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ document: store.document, workspace: store.workspaceId }),
    })
    const lines = (await res.text()).split('\n').map((line) => line.trim()).filter(Boolean).map((line) => JSON.parse(line))
    const line = lines.find((item) => item.type === 'result')
    const error = lines.find((item) => item.type === 'error')
    if (line === undefined) return { ok: false, error, cases: [] }
    const payload = line.result ?? line.payload ?? line
    applySolutionPayload(payload)
    return { ok: true, cases: (payload.cases ?? []).map((item) => item.name) }
  })
  expect(solved.ok === true, '求解全部工况成功', JSON.stringify(solved))
  expect(solved.cases.includes('恒载') && solved.cases.includes('活载'), '结果含恒载/活载', JSON.stringify(solved.cases))

  const canvas = page.locator('canvas').first()
  const hash = async () => createHash('sha256').update(await canvas.screenshot()).digest('hex').slice(0, 12)
  const set = async (caseName, view) => {
    await page.evaluate(async ({ caseName, view }) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setCase(caseName); store.setResultView(view)
    }, { caseName, view })
    await wait(view === 'frameStress' ? 1800 : 1200)
  }
  const snapshot = async () => page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return { caseName: store.caseName, view: store.resultView, frameStressCase: store.frameStress?.caseName ?? null, frameStressCount: store.frameStress?.members?.length ?? null }
  })
  const rows = {}
  for (const caseName of ['恒载', '活载']) {
    rows[caseName] = {}
    for (const view of ['none', 'deformation', 'momentY', 'frameStress']) {
      await set(caseName, view)
      rows[caseName][view] = { hash: await hash(), ...(await snapshot()) }
      await page.screenshot({ path: resolve(HERE, `p156-${caseName}-${view}.png`) })
    }
  }
  note(JSON.stringify(rows, null, 2))

  for (const caseName of ['恒载', '活载']) {
    const views = rows[caseName]
    expect(views.none.hash !== views.deformation.hash, `${caseName}：原始 → 位移画面更新`, `${views.none.hash} / ${views.deformation.hash}`)
    expect(views.deformation.hash !== views.momentY.hash, `${caseName}：位移 → 框架内力画面更新`, `${views.deformation.hash} / ${views.momentY.hash}`)
    expect(views.momentY.hash !== views.frameStress.hash, `${caseName}：框架内力 → 框架应力画面更新`, `${views.momentY.hash} / ${views.frameStress.hash}`)
    expect(views.frameStress.frameStressCase === caseName && views.frameStress.frameStressCount > 0, `${caseName}：框架应力数据属于当前工况`, `${views.frameStress.frameStressCase} / ${views.frameStress.frameStressCount}`)
  }
  for (const view of ['deformation', 'momentY', 'frameStress']) {
    expect(rows['恒载'][view].hash !== rows['活载'][view].hash, `${view}：恒载 ↔ 活载画面更新`, `${rows['恒载'][view].hash} / ${rows['活载'][view].hash}`)
  }
  // 切回原工况：同一视图必须回到同一画面（验证没有“上一工况残留”）
  await set('恒载', 'momentY')
  const back = await hash()
  expect(back === rows['恒载'].momentY.hash, '切回恒载弯矩视图恢复原画面', `${back} / ${rows['恒载'].momentY.hash}`)

  // 变形视图的“原始构形”叠加：关掉时必须只剩变形曲线；线框模式下
  // 原始线框不在 groups.members，而在 wireObjects 批次（P156 用户实测“直线+曲线”）。
  const setUndeformed = async (value) => {
    await page.evaluate(async (value) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setShowUndeformed(value)
    }, value)
    await wait(900)
  }
  await set('恒载', 'deformation')
  await setUndeformed(false)
  const noGhost = await hash()
  await setUndeformed(true)
  const withGhost = await hash()
  expect(noGhost !== withGhost, '变形视图：原始构形叠加开关真的改变画面（线框模式）', `${noGhost} / ${withGhost}`)
  await setUndeformed(false)

  expect(errors.length === 0, '浏览器控制台 0 非预期 error', errors.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try { await browser?.close() } catch {}
  try { await stopServer() } catch {}
  const passed = checks.filter((item) => item.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(exitCode === 0 && checks.every((item) => item.pass) ? 0 : 1)
}
