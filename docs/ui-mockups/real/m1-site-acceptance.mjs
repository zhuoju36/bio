/** ADR-0065 M1 真机验收：场地页签、红线绑定、控高包络与超界高亮。 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['SITE_PORT'] ?? 5903)
const BASE = `http://127.0.0.1:${PORT}`
const LOG_PATH = join(HERE, 'm1-site-verify-log.txt')
const SHOT_PATH = join(HERE, 'm1-site.png')
const CHROME_BIN = process.env['SITE_CHROME'] ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'

const lines = []
const log = (text) => { lines.push(text); console.log(text) }
const failures = []
const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}
const post = (path, body) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json())

function startServer() {
  const dataDir = mkdirSync(join(tmpdir(), `m1-site-${Date.now()}`), { recursive: true })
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

  // 1) 红线：闭合折线 10m × 10m（mm 单位）
  const created = await post('/api/geo/objects', {
    kind: 'polyline',
    vertices: [[0, 0, 0], [10000, 0, 0], [10000, 10000, 0], [0, 10000, 0]],
    closed: true,
  })
  const state = await fetch(`${BASE}/api/geo/state`).then((r) => r.json())
  const boundary = (state.document?.objects ?? []).find((object) => object.kind === 'polyline')
  const boundaryId = boundary?.id
  log(`红线对象：ok=${created.ok} id=${boundaryId}`)
  check('红线折线已创建', created.ok === true && typeof boundaryId === 'string')

  // 2) 超界体块：2 m 立方体，控高 1 m
  const box = await post('/api/solid/create', { kind: 'box', size: [2000, 2000, 2000] })
  check('实体已创建', box.ok === true, `bodyId=${box.bodyId}`)

  // 3) 角色 + 文档级 SiteContext（maxHeight 1000 mm、真北 15°）
  const updated = await post('/api/geo/update/batch', {
    patches: [{ id: boundaryId, patch: { userStrings: { 'bio.site.role': 'site-boundary' } } }],
  })
  check('红线角色已写入', updated.ok === true)
  const context = {
    version: 1,
    location: { cityName: '北京', lat: 39.9, lng: 116.4, trueNorthDeg: 15 },
    siteBoundary: { objectId: boundaryId },
    constraints: { maxHeight: 1000 },
    // M2：周边遮挡体标记 + 场地高程
    contextOccluders: [box.bodyId],
    terrain: { kind: 'elevation', elevation: 500 },
  }
  const written = await post('/api/geo/document', { userStrings: { 'bio.site.context.v1': JSON.stringify(context) } })
  check('SiteContext 已写入', written.ok === true)

  const browser = await chromium.launch({ executablePath: CHROME_BIN })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean(window.__bioSite), null, { timeout: 60_000 })
  // 等 cad3d 首屏把内核 body 拉回网格
  await page.waitForFunction(() => {
    try { const s = window.__bioViewport.sceneMesh(); return s !== null && s.meshes.length > 0 } catch { return false }
  }, null, { timeout: 90_000 })
  // 右栏是 tabs 布局：先激活「场地参数」面板页签，面板才会 mount。
  await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('[role="tab"], .bio-tab')]
    const node = nodes.find((candidate) => (candidate.textContent ?? '').trim() === '场地参数')
    if (node !== undefined) node.click()
  })
  await page.waitForSelector('[data-role="site-envelope-toggle"]', { state: 'attached', timeout: 30_000 })
  // 包络默认关闭（与产品一致：用户按需打开）；这里点面板开关而不是直接改内部状态。
  await page.evaluate(() => {
    const toggle = document.querySelector('[data-role="site-envelope-toggle"]')
    if (toggle !== null && toggle.checked !== true) {
      toggle.checked = true
      toggle.dispatchEvent(new Event('change', { bubbles: true }))
    }
  })
  await page.waitForFunction(() => {
    try { return window.__bioSite.provider.stats().envelope !== null } catch { return false }
  }, null, { timeout: 60_000 })

  // 4) 「场地」页签存在
  const tabExists = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('[role="tab"], .bio-tab, button')]
    const node = nodes.find((candidate) => (candidate.textContent ?? '').trim() === '场地')
    if (node === undefined) return false
    node.click()
    return true
  })
  check('存在「场地」Ribbon 页签', tabExists)
  await page.waitForTimeout(500)

  const info = await page.evaluate(() => ({
    stats: window.__bioSite.provider.stats(),
    context: window.__bioSite.service.get(),
    summary: (document.querySelector('[data-role="site-summary"]')?.textContent ?? '').trim(),
  }))
  log(`provider：${JSON.stringify({ envelope: info.stats.envelope, violations: info.stats.violations })}`)
  check('控高包络已建（半透明棱柱）',
    info.stats.envelope !== null && info.stats.envelope.pointCount > 0 && info.stats.envelope.transparent === true,
    `points=${info.stats.envelope?.pointCount} transparent=${info.stats.envelope?.transparent}`)
  check('包络顶面 = 底面 + maxHeight(1000)',
    info.stats.envelope?.baseZ === 0 && info.stats.envelope?.topZ === 1000,
    `base=${info.stats.envelope?.baseZ} top=${info.stats.envelope?.topZ}`)
  const violations = Array.isArray(info.stats.violations) ? info.stats.violations : []
  const heightViolation = violations.find((item) => (item.reasons ?? []).includes('height'))
  check('2 m 体块被判高度超界（maxHeight 1 m）', heightViolation !== undefined,
    JSON.stringify(violations.map((v) => ({ id: v.bodyId, reasons: v.reasons }))))
  check('SiteContext 服务可读且真北 15°',
    info.context !== null && info.context?.location?.trueNorthDeg === 15,
    JSON.stringify(info.context?.location ?? null))
  check('周边遮挡体标记与线框叠加层（overlayOnly，不隐藏 cad3d 本体）',
    info.stats.occluders?.marked === 1 &&
      info.stats.occluders?.overlayOnly === true &&
      info.stats.occluders?.wireframe === true,
    JSON.stringify(info.stats.occluders))
  check('场地高程网格已生成（elevation 500）',
    info.stats.terrain !== null &&
      info.stats.terrain.elevation === 500 &&
      info.stats.terrain.vertexCount > 0,
    JSON.stringify({ kind: info.stats.terrain?.kind, elevation: info.stats.terrain?.elevation, vertices: info.stats.terrain?.vertexCount }))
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
