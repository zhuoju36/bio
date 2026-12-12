/** M2 真机验收：累计日照（云图 + 结果摘要 + colorbar）。node docs/ui-mockups/real/m2-sunlight-analysis-acceptance.mjs */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['M2_PORT'] ?? 5902)
const BASE = `http://127.0.0.1:${PORT}`
const LOG_PATH = join(HERE, 'm2-sunlight-verify-log.txt')
const SHOT_PATH = join(HERE, 'm2-sunlight.png')
const CHROME_BIN = process.env['M2_CHROME'] ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'

const lines = []
const log = (text) => { lines.push(text); console.log(text) }
const failures = []
const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}

function startServer() {
  const dataDir = mkdirSync(join(tmpdir(), `m2-sunlight-${Date.now()}`), { recursive: true })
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
    try {
      const response = await fetch(`${BASE}/api/profile`)
      if (response.ok) return await response.json()
    } catch {}
    await new Promise((done) => setTimeout(done, 400))
  }
  throw new Error('服务未就绪')
}

let server = null
try {
  server = startServer()
  await waitForServer()

  // 1) 造一个 2 m 立方体实体，让场景里有遮挡/受照面
  const created = await fetch(`${BASE}/api/solid/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'box', size: [2000, 2000, 2000] }),
  }).then((r) => r.json())
  log(`创建实体：ok=${created.ok} bodyId=${created.bodyId ?? created.id ?? '(none)'}`)
  check('实体创建成功', created.ok === true)

  const browser = await chromium.launch({ executablePath: CHROME_BIN })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean(window.__bioSunlight), null, { timeout: 60_000 })
  // 首屏会 refreshStatus → syncExistingBodies 把内核里已有的 body 拉回网格；
  // 等他完成再点分析，否则拿到的是空快照（这是验收脚本的等待问题，不是产品问题）。
  await page.waitForFunction(() => {
    try {
      const snapshot = window.__bioViewport.sceneMesh()
      return snapshot !== null && Array.isArray(snapshot.meshes) && snapshot.meshes.length > 0
    } catch {
      return false
    }
  }, null, { timeout: 90_000 })

  // 2) 「日照」页签 + 「累计日照」面板
  const clickByText = async (text) => page.evaluate((label) => {
    const nodes = [...document.querySelectorAll('[role="tab"], .bio-tab, button')]
    const node = nodes.find((candidate) => (candidate.textContent ?? '').trim() === label)
    if (node === undefined) return false
    node.click()
    return true
  }, text)
  check('点击「日照」页签', await clickByText('日照'))
  await page.waitForTimeout(400)
  check('点击「累计日照」面板页签', await clickByText('累计日照'))
  await page.waitForSelector('[data-role="sunlight-analysis-run"]', { state: 'attached', timeout: 30_000 })

  // 3) 运行分析
  const before = await page.evaluate(() => ({
    heatmap: window.__bioSunlight.heatmap.stats(),
    state: window.__bioSunlight.state.get(),
  }))
  await page.evaluate(() => {
    const button = document.querySelector('[data-role="sunlight-analysis-run"]')
    button.click()
  })
  // 等结果摘要出现（最多 3 分钟：20k 顶点 × 48 时刻）
  await page.waitForTimeout(3000)
  const diagnose = await page.evaluate(() => ({
    sceneMeshes: (() => {
      try {
        const snap = window.__bioViewport.sceneMesh()
        return snap === null ? null : snap.meshes.map((m) => m.bodyId)
      } catch (error) {
        return `err:${String(error)}`
      }
    })(),
    status: (document.querySelector('[data-role="sunlight-analysis-status"]')?.textContent ?? '').trim(),
    error: (document.querySelector('[data-role="sunlight-analysis-error"]')?.textContent ?? '').trim(),
    runDisabled: document.querySelector('[data-role="sunlight-analysis-run"]')?.disabled ?? null,
  }))
  log(`诊断：${JSON.stringify(diagnose)}`)
  const summary = await page.waitForFunction(() => {
    const node = document.querySelector('[data-role="sunlight-analysis-summary"]')
    const text = (node?.textContent ?? '').trim()
    return /采样点[：:]?\s*\d/.test(text) ? text : null
  }, null, { timeout: 180_000 }).then((handle) => handle.jsonValue())
  log(`摘要：${summary}`)

  const after = await page.evaluate(() => ({
    heatmap: window.__bioSunlight.heatmap.stats(),
    summary: (document.querySelector('[data-role="sunlight-analysis-summary"]')?.textContent ?? '').trim(),
    colorbar: Boolean(document.querySelector('.bio-viewport-colorbar')),
    stale: Boolean(document.querySelector('[data-role="sunlight-analysis-stale"]')?.hidden === false),
  }))

  check('云图 provider 已 build', after.heatmap.built === true)
  // M3 起默认是顶点着色副本网格（`mode: 'mesh'`），点云只在回退时出现；
  // 这里按"实际模式"断言有内容，不再写死 pointCount（M2 的旧断言会误报）。
  check(
    '云图有内容（mesh 顶点数或 points 点数 > 0）',
    after.heatmap.mode === 'mesh'
      ? after.heatmap.vertexCount > 0
      : after.heatmap.pointCount > 0,
    `mode=${after.heatmap.mode} vertices=${after.heatmap.vertexCount} points=${after.heatmap.pointCount}`,
  )
  check('云图已在场景里', after.heatmap.groupInScene === true)
  // 面板默认计算日是冬至日（GB 50180 口径），时间窗 9:00–15:00 = 360 分钟。
  check('窗口 360 分钟（默认冬至日 9–15）', after.heatmap.windowMinutes === 360, String(after.heatmap.windowMinutes))
  check('摘要写明采样点/时刻/步长', /采样点/.test(after.summary) && /步长/.test(after.summary), after.summary.slice(0, 120))
  check('colorbar 已挂到面板', after.colorbar === true)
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
