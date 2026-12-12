/** M1 真机验收：日照插件（ADR-0064 M1）。node docs/ui-mockups/real/m1-sunlight-acceptance.mjs */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['M1_PORT'] ?? 5901)
const BASE = `http://127.0.0.1:${PORT}`
const LOG_PATH = join(HERE, 'm1-sunlight-verify-log.txt')
const SHOT_PATH = join(HERE, 'm1-sunlight.png')
const KEEP = process.env['M1_KEEP'] === '1'
// 与 m3 验收同一口径：本机缓存里有 chromium-1140，而 dev 目录的 playwright 版本
// 期望 headless shell 1217——给显式二进制，别让验收脚本依赖下载。
const CHROME_BIN =
  process.env['M1_CHROME'] ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'

const lines = []
const log = (text) => { lines.push(text); console.log(text) }
const failures = []
const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}

function startServer() {
  const dataDir = mkdirSync(join(tmpdir(), `m1-sunlight-${Date.now()}`), { recursive: true })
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
  throw new Error(`服务在 ${timeoutMs}ms 内没有就绪：${BASE}/api/profile`)
}

let server = null
try {
  server = startServer()
  const profile = await waitForServer()
  const profileId = profile?.profile?.id ?? profile?.id ?? '(unknown)'
  const plugins = JSON.stringify(profile?.plugins ?? profile?.profile?.plugins ?? [])
  log(`服务就绪：profile=${profileId}；插件清单含日照=${plugins.includes('bio-plugin-sunlight')}`)
  check('profile 是 arch-scheme', profileId === 'arch-scheme', String(profileId))
  check('profile 装配含 bio-plugin-sunlight', plugins.includes('bio-plugin-sunlight'))

  const browser = await chromium.launch({ executablePath: CHROME_BIN })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean(window.__bioSunlight), null, { timeout: 60_000 })

  const tabHandle = await page.evaluateHandle(() => {
    const nodes = [...document.querySelectorAll('[role="tab"], .bio-ribbon-tab, button')]
    return nodes.find((node) => (node.textContent ?? '').trim() === '日照') ?? null
  })
  const tabExists = await tabHandle.evaluate((node) => node !== null)
  check('存在「日照」Ribbon 页签', tabExists === true)
  if (tabExists === true) {
    await tabHandle.evaluate((node) => node.click())
    await page.waitForTimeout(500)
  }

  // 右栏是 tabs 布局，只有 active 面板才 mount：先点「日照参数」页签。
  const panelTabHandle = await page.evaluateHandle(() => {
    const nodes = [...document.querySelectorAll('[role="tab"], .bio-tab')]
    return nodes.find((node) => (node.textContent ?? '').trim() === '日照参数') ?? null
  })
  const panelTabExists = await panelTabHandle.evaluate((node) => node !== null)
  check('右栏存在「日照参数」面板页签', panelTabExists === true)
  if (panelTabExists === true) {
    await panelTabHandle.evaluate((node) => node.click())
    await page.waitForTimeout(400)
  }
  await page.waitForSelector('[data-role="sunlight-time"]', { state: 'attached', timeout: 30_000 })
  check('参数面板已挂载（含时刻滑块）', true)

  const readState = () => page.evaluate(() => {
    const hook = window.__bioSunlight
    return { state: hook.state.get(), stats: hook.provider.stats() }
  })
  const before = await readState()
  const stats = before.stats
  check('provider 已 build', stats.built === true)
  check('DirectionalLight 存在且 castShadow', stats.light !== null && stats.light.castShadow === true, JSON.stringify(stats.light))
  check('太阳球存在且可见（12:00 白天）', stats.sunMesh !== null && stats.sunMesh.visible === true, JSON.stringify(stats.sunMesh))
  check('太阳轨迹有采样点且可见', stats.pathSampleCount > 0 && stats.pathVisible === true, `samples=${stats.pathSampleCount}`)
  check('阴影相机数值合理', stats.shadowCamera !== null && stats.shadowCamera.near > 0 && stats.shadowCamera.far > stats.shadowCamera.near && stats.shadowCamera.right > stats.shadowCamera.left, JSON.stringify(stats.shadowCamera))

  await page.evaluate(() => {
    const slider = document.querySelector('[data-role="sunlight-time"]')
    slider.value = '480'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    slider.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page.waitForTimeout(600)
  const after = await readState()
  check('拖滑块后 DirectionalLight 位置变化',
    JSON.stringify(before.stats.light?.position) !== JSON.stringify(after.stats.light?.position),
    `${JSON.stringify(before.stats.light?.position)} → ${JSON.stringify(after.stats.light?.position)}`)
  check('拖滑块后太阳球位置变化',
    JSON.stringify(before.stats.sunMesh?.position) !== JSON.stringify(after.stats.sunMesh?.position))
  check('状态时刻更新为 480', after.state.minutesOfDay === 480, String(after.state.minutesOfDay))

  await page.screenshot({ path: SHOT_PATH })
  check('截图已保存', true, SHOT_PATH)
  check('无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  await browser.close()
} catch (error) {
  failures.push('exception')
  log(`FAIL exception  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  if (server !== null && KEEP !== true) {
    server.kill('SIGKILL')
    await new Promise((done) => server.once('exit', done))
  }
  log(failures.length === 0 ? 'ALL_OK' : `FAILURES=${failures.join(',')}`)
  writeFileSync(LOG_PATH, `${lines.join('\n')}\n`, 'utf8')
  process.exit(failures.length === 0 ? 0 : 1)
}
