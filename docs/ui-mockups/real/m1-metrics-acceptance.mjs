/** ADR-0067 M1 真机验收：指标页签 + KPI 看板按场地净用地与体块联动。 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['METRICS_PORT'] ?? 5904)
const BASE = `http://127.0.0.1:${PORT}`
const LOG_PATH = join(HERE, 'm1-metrics-verify-log.txt')
const SHOT_PATH = join(HERE, 'm1-metrics.png')
const CHROME_BIN = process.env['METRICS_CHROME'] ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'

const lines = []
const log = (text) => { lines.push(text); console.log(text) }
const failures = []
const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}
const post = (path, body) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json())

function startServer() {
  const dataDir = mkdirSync(join(tmpdir(), `m1-metrics-${Date.now()}`), { recursive: true })
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO,
    env: { ...process.env, PORT: String(PORT), BIO_PROFILE: 'arch-scheme', BIO_DATA_DIR: dataDir, BIO_3DM_MAX_BREPS: '20' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  return child
}

async function waitForServer(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { const r = await fetch(`${BASE}/api/profile`); if (r.ok) return await r.json() } catch {}
    await new Promise((done) => setTimeout(done, 400))
  }
  throw new Error('服务未就绪')
}

let server = null
try {
  server = startServer()
  await waitForServer()

  // 红线 10m × 10m（净用地 100 m²）；体块 10m × 10m × 6m
  await post('/api/geo/objects', {
    kind: 'polyline',
    vertices: [[0, 0, 0], [10000, 0, 0], [10000, 10000, 0], [0, 10000, 0]],
    closed: true,
  })
  const state = await fetch(`${BASE}/api/geo/state`).then((r) => r.json())
  const boundaryId = (state.document?.objects ?? []).find((object) => object.kind === 'polyline')?.id
  await post('/api/solid/create', { kind: 'box', size: [10000, 10000, 6000] })
  await post('/api/geo/update/batch', {
    patches: [{ id: boundaryId, patch: { userStrings: { 'bio.site.role': 'site-boundary' } } }],
  })
  const context = {
    version: 1,
    location: { cityName: '北京', lat: 39.9, lng: 116.4, trueNorthDeg: 15 },
    siteBoundary: { objectId: boundaryId },
    constraints: { maxHeight: 8000, maxFar: 3, maxDensity: 1.2 },
  }
  await post('/api/geo/document', { userStrings: { 'bio.site.context.v1': JSON.stringify(context) } })

  const browser = await chromium.launch({ executablePath: CHROME_BIN })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean(window.__bioMetrics), null, { timeout: 60_000 })

  // 指标面板 mount 时才 activate（与产品一致）：先等右栏「指标看板」页签出现再点
  // （插件是动态 import，直接 evaluate 点击会赶上"页签还没渲染"的竞态）。
  await page.waitForFunction(() => {
    const nodes = [...document.querySelectorAll('.bio-slot-right [role="tab"], .bio-slot-right .bio-tab, .bio-slot-right button')]
    return nodes.some((candidate) => (candidate.textContent ?? '').trim() === '指标看板')
  }, null, { timeout: 60_000 })
  await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.bio-slot-right [role="tab"], .bio-slot-right .bio-tab, .bio-slot-right button')]
    const node = nodes.find((candidate) => (candidate.textContent ?? '').trim() === '指标看板')
    if (node !== undefined) node.click()
  })
  await page.waitForSelector('[data-role="metrics-summary"]', { state: 'attached', timeout: 30_000 })
  await page.waitForFunction(() => {
    try { const result = window.__bioMetrics.lastResult; return result !== null && result !== undefined } catch { return false }
  }, null, { timeout: 90_000 })
  await page.waitForTimeout(1200) // 等节流尾沿 + 场地 context 发布

  const tabExists = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('[role="tab"], .bio-tab, button')]
    const node = nodes.find((candidate) => (candidate.textContent ?? '').trim() === '指标')
    if (node === undefined) return false
    node.click()
    return true
  })
  check('存在「指标」Ribbon 页签', tabExists)
  await page.waitForTimeout(400)

  const info = await page.evaluate(() => {
    const hook = window.__bioMetrics
    return {
      result: hook.lastResult,
      counters: hook.lastCounters?.() ?? null,
      panel: (document.querySelector('[data-role="metrics-summary"]')?.textContent ?? '').trim().slice(0, 200),
      far: (document.querySelector('[data-role="metrics-far"]')?.textContent ?? '').trim(),
      density: (document.querySelector('[data-role="metrics-density"]')?.textContent ?? '').trim(),
      status: (document.querySelector('[data-role="metrics-status"]')?.textContent ?? '').trim(),
    }
  })
  log(`result: ${JSON.stringify({ totals: info.result?.totals, site: info.result?.site, methods: info.result?.methods })}`)
  check('总建面 200 m²（2 层估算 × 100 m²）', info.result?.totals?.grossArea === 200, String(info.result?.totals?.grossArea))
  check('计容 200 m²', info.result?.totals?.countedArea === 200, String(info.result?.totals?.countedArea))
  check('基底 100 m²（AABB 并集）', info.result?.totals?.baseArea === 100, String(info.result?.totals?.baseArea))
  check('净用地来自场地 context = 100 m²', info.result?.site?.netArea === 100, String(info.result?.site?.netArea))
  check('FAR = 2.00', info.result?.site?.far === 2, String(info.result?.site?.far))
  check('密度 = 1.00', info.result?.site?.density === 1, String(info.result?.site?.density))
  check('最高高度 6 m', info.result?.totals?.maxHeightM === 6, String(info.result?.totals?.maxHeightM))
  check('状态 ok（未超 maxFar 3 / maxDensity 1.2 / maxHeight 8m）', info.result?.site?.status === 'ok', String(info.result?.site?.status))
  check('输入口径标注为估算（AABB）', info.result?.methods?.exact === false, JSON.stringify(info.result?.methods))
  log(`panel/far/density/status: ${JSON.stringify({ far: info.far, density: info.density, status: info.status })}`)
  check('面板 FAR 显示 2.00', info.far.includes('2.00'), info.far)
  check('面板密度显示 100.0%', info.density.includes('100.0'), info.density)
  // ── M2：保存快照 → 选中对比 → 导出 CSV（真实下载） ─────────────
  await page.evaluate(() => {
    const button = document.querySelector('[data-role="metrics-save-snapshot"]')
    if (button !== null) button.click()
  })
  await page.waitForTimeout(400)
  const snapshotInfo = await page.evaluate(() => {
    const list = document.querySelector('[data-role="metrics-snapshot-list"]')
    const items = [...document.querySelectorAll('[data-role="metrics-snapshot-item"]')]
    if (items.length > 0) items[0].click()
    return { count: items.length, text: (list?.textContent ?? '').trim().slice(0, 80) }
  })
  check('保存快照成功（列表 1 条）', snapshotInfo.count === 1, `count=${snapshotInfo.count} text=${snapshotInfo.text}`)
  await page.waitForTimeout(400)
  const comparisonVisible = await page.evaluate(() => {
    const node = document.querySelector('[data-role="metrics-comparison"]')
    return node !== null && node.hidden === false && node.textContent.trim().length > 0
  })
  check('选中快照出现对比表', comparisonVisible === true)

  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
  await page.evaluate(() => {
    const format = document.querySelector('[data-role="metrics-export-format"]')
    if (format !== null) { format.value = 'csv'; format.dispatchEvent(new Event('change', { bubbles: true })) }
    const button = document.querySelector('[data-role="metrics-export"]')
    if (button !== null) button.click()
  })
  const download = await downloadPromise
  const csvText = await download.path().then(async (path) => {
    const { readFile } = await import('node:fs/promises')
    return await readFile(path, 'utf8')
  })
  log(`download: ${download.suggestedFilename()} bytes=${csvText.length}`)
  check('导出文件名含城市与日期', /经济技术指标-北京-\d{8}\.csv/.test(download.suggestedFilename()), download.suggestedFilename())
  check('CSV 表头与数值正确', csvText.includes('metric,value,unit,limit,status') && csvText.includes('容积率'), csvText.split('\n').slice(0, 2).join(' | '))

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
