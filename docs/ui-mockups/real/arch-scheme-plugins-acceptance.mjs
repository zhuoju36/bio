/** 四套 arch-scheme 插件的共存真机验收（日照/场地/指标/体块）。 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['PLUGINS_PORT'] ?? 5905)
const BASE = `http://127.0.0.1:${PORT}`
const LOG_PATH = join(HERE, 'arch-scheme-plugins-verify-log.txt')
const SHOT_PATH = join(HERE, 'arch-scheme-plugins.png')
const CHROME_BIN = process.env['PLUGINS_CHROME'] ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'

const lines = []
const log = (text) => { lines.push(text); console.log(text) }
const failures = []
const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}
const post = (path, body) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json())

function startServer() {
  const dataDir = mkdirSync(join(tmpdir(), `plugins-acc-${Date.now()}`), { recursive: true })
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
  const profile = await waitForServer()
  const plugins = profile.plugins ?? []
  check('arch-scheme 装配四套专业插件',
    plugins.includes('bio-plugin-sunlight') && plugins.includes('bio-plugin-site') &&
    plugins.includes('bio-plugin-metrics') && plugins.includes('bio-plugin-arch-mass'),
    JSON.stringify(plugins))

  // 给四个插件都准备真实数据：红线 + 体块 + 场地上下文（净用地/限高）
  await post('/api/geo/objects', {
    kind: 'polyline',
    vertices: [[0, 0, 0], [20000, 0, 0], [20000, 20000, 0], [0, 20000, 0]],
    closed: true,
  })
  const state = await fetch(`${BASE}/api/geo/state`).then((r) => r.json())
  const boundaryId = (state.document?.objects ?? []).find((object) => object.kind === 'polyline')?.id
  const box = await post('/api/solid/create', { kind: 'box', size: [10000, 10000, 6000] })
  await post('/api/geo/update/batch', {
    patches: [{ id: boundaryId, patch: { userStrings: { 'bio.site.role': 'site-boundary' } } }],
  })
  await post('/api/geo/document', {
    userStrings: {
      'bio.site.context.v1': JSON.stringify({
        version: 1,
        location: { cityName: '北京', lat: 39.9, lng: 116.4, trueNorthDeg: 15 },
        siteBoundary: { objectId: boundaryId },
        constraints: { maxHeight: 12000, maxFar: 3, maxDensity: 1.2 },
      }),
      'bio.arch-mass.doc.v1': JSON.stringify({
        version: 1,
        levels: {
          version: 1,
          levels: [
            { id: 'L1', name: '1F', elevation: 0, height: 3000 },
            { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
          ],
        },
        buildings: { [box.bodyId]: { version: 1, useType: '住宅', enableLevels: true, wwr: 0.4 } },
        grids: { x: { values: [0, 10000, 20000] }, y: { values: [0, 10000, 20000] } },
      }),
    },
  })

  const browser = await chromium.launch({ executablePath: CHROME_BIN })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })

  // 四个插件的验收钩子都要在（说明 apply 全部成功）
  await page.waitForFunction(
    () => Boolean(window.__bioSunlight && window.__bioSite && window.__bioMetrics && window.__bioArchMass),
    null,
    { timeout: 60_000 },
  )
  check('四个插件验收钩子都存在', true)

  // 四个功能页签都在
  const tabTexts = await page.evaluate(() =>
    [...document.querySelectorAll('[role="tab"], .bio-tab, button')].map((node) => (node.textContent ?? '').trim()),
  )
  for (const label of ['日照', '场地', '指标', '体块']) {
    check(`存在「${label}」页签`, tabTexts.includes(label))
  }

  // 服务注册表：site / arch-mass 只读服务都发布
  const serviceIds = await page.evaluate(() => window.__bioServices?.ids?.() ?? [])
  check('发布 site.context.v1', serviceIds.includes('site.context.v1'), JSON.stringify(serviceIds))
  check('发布 arch-mass.context.v1', serviceIds.includes('arch-mass.context.v1'))
  // 场地/体块服务的读取
  const contexts = await page.evaluate(() => ({
    site: window.__bioSite.service.get(),
    mass: (() => {
      const service = window.__bioServices.get('arch-mass.context.v1')
      return service?.get?.() ?? null
    })(),
  }))
  check('场地 context 可读（真北 15°）', contexts.site?.location?.trueNorthDeg === 15)
  check('体块 context 可读（2 层 + 1 个已标注体块）',
    contexts.mass?.levels?.levels?.length === 2 && Object.keys(contexts.mass?.buildings ?? {}).length === 1,
    JSON.stringify({ levels: contexts.mass?.levels?.levels?.length, buildings: Object.keys(contexts.mass?.buildings ?? {}).length }))

  // 指标面板 mount 才 activate：先激活右栏「指标看板」（与产品路径一致）。
  await page.waitForFunction(() => {
    const nodes = [...document.querySelectorAll('.bio-slot-right [role="tab"], .bio-slot-right .bio-tab, .bio-slot-right button')]
    return nodes.some((node) => (node.textContent ?? '').trim() === '指标看板')
  }, null, { timeout: 60_000 })
  await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.bio-slot-right [role="tab"], .bio-slot-right .bio-tab, .bio-slot-right button')]
    const node = nodes.find((candidate) => (candidate.textContent ?? '').trim() === '指标看板')
    if (node !== undefined) node.click()
  })
  await page.waitForSelector('[data-role="metrics-summary"]', { state: 'attached', timeout: 30_000 })

  // 等体块网格与切片缓存就绪，指标切到精确口径
  await page.waitForFunction(() => {
    try {
      const result = window.__bioMetrics?.lastResult
      return result !== null && result !== undefined && result.methods?.exact === true
    } catch { return false }
  }, null, { timeout: 90_000 }).catch(() => {})
  const metrics = await page.evaluate(() => window.__bioMetrics?.lastResult ?? null)
  check('指标采用精确逐层面积（exact:true）', metrics?.methods?.exact === true,
    JSON.stringify({ exact: metrics?.methods?.exact, gross: metrics?.totals?.grossArea }))
  check('指标 FAR 可用（净用地 400 m²）', Math.abs((metrics?.site?.far ?? 0) - 0.5) < 1e-9,
    `far=${metrics?.site?.far} gross=${metrics?.totals?.grossArea}`)

  // 体块叠加层已建（标高/轴网/楼板）
  const massStats = await page.evaluate(() => window.__bioArchMass?.provider?.stats?.() ?? null)
  check('体块叠加层有标高线与楼板环',
    (massStats?.levels?.segmentCount ?? 0) >= 4 && (massStats?.floors?.ringCount ?? 0) >= 2,
    JSON.stringify({ levels: massStats?.levels?.segmentCount, rings: massStats?.floors?.ringCount, grids: massStats?.grids?.lineCount }))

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
