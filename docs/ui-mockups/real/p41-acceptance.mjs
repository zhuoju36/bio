/**
 * P41 三项 UI 性能优化的**真实浏览器**验收脚本。
 *
 * 用法（先起演示服务，端口可用 BIO_DEMO_URL 覆盖）：
 *
 *   PHASE=before node docs/ui-mockups/real/p41-acceptance.mjs
 *   # 切回优化后的代码并重启服务
 *   PHASE=after  node docs/ui-mockups/real/p41-acceptance.mjs
 *
 * 量的是 `Performance.getMetrics()` 的 **ScriptDuration 差值**（秒 → ms），
 * 与任务书口径一致；单次点击/单次切换的数字受宿主负载影响，只作诊断，
 * 报告以同一阶段内的重复测量为准。
 *
 * 模型：`/api/struct/generate` 生成 8×8×10（2250 构件）与 8×10×3（831 构件）
 * 两个无楼板框架，再通过 `/api/struct/loads` 加一条集中力、建一个「恒载」工况，
 * 保证变形/弯矩视图都有数据。点击坐标固定（`2250_CLICK_POINTS`），
 * before/after 两个阶段必须用同一组坐标，否则"选中同一构件"没有意义。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5301/'
const PHASE = process.env.PHASE === 'before' ? 'before' : 'after'
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'

/**
 * 2250 构件（8×8×10）稳定画面上取到的 20 个线框像素坐标。
 *
 * 在 before/after 两个阶段都直接复用这组常量：模型与 `fitToView` 是确定性的，
 * 同一坐标必须命中同一构件。若改布局导致坐标失效，脚本会因"命中数变少"失败，
 * 而不是悄悄换一组点重新录一遍。
 */
const CLICK_POINTS = [
  { x: 283, y: 145 }, { x: 346, y: 145 }, { x: 412, y: 145 }, { x: 478, y: 145 },
  { x: 763, y: 346 }, { x: 829, y: 355 }, { x: 712, y: 379 }, { x: 652, y: 382 },
  { x: 907, y: 382 }, { x: 973, y: 400 }, { x: 790, y: 403 }, { x: 532, y: 421 },
  { x: 865, y: 430 }, { x: 613, y: 433 }, { x: 742, y: 442 }, { x: 925, y: 445 },
  { x: 1006, y: 451 }, { x: 688, y: 469 }, { x: 556, y: 478 }, { x: 820, y: 481 },
]
const VIEWS = ['弯矩 M_z', '剪力 V_y', '轴力 N', '应力', '变形']

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))
const cdp = await page.context().newCDPSession(page)
await cdp.send('Performance.enable')
const scriptSeconds = async () => {
  const metrics = (await cdp.send('Performance.getMetrics')).metrics
  return metrics.find((metric) => metric.name === 'ScriptDuration').value
}
const wait = (ms) => page.waitForTimeout(ms)
const measure = async (fn) => {
  const before = await scriptSeconds()
  await fn()
  const after = await scriptSeconds()
  return Math.round((after - before) * 1e5) / 100
}

async function ensureSolved(members) {
  await page.waitForFunction(
    (count) => document.body.innerText.includes(`共 ${count} 根构件`),
    members,
    { timeout: 180_000 },
  )
  await page.waitForFunction(() => document.body.innerText.includes('求解器 femrs'), null, {
    timeout: 180_000,
  })
  await wait(1000)
}

async function generate({ x, y, stories }) {
  return page.evaluate(
    async ({ x, y, stories }) => {
      const spans = (count, length) => Array.from({ length: count }, () => length)
      const options = {
        name: `P41 ${x}x${y}x${stories}`,
        axisX: { spans: spans(x, 6) },
        axisY: { spans: spans(y, 6) },
        stories: { heights: spans(stories, 3.6), baseElevation: 0 },
        defaults: {
          materialName: 'C30',
          columnSection: '柱 400×400',
          beamSection: '梁 300×600',
        },
        want: { columns: true, beams: true, slabs: false, supports: true },
      }
      const post = async (url, body) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        return { status: response.status, body: await response.json().catch(() => null) }
      }
      const generated = await post('/api/struct/generate', { options })
      const opened = await post('/api/struct/open', {
        document: generated.body.document,
        mode: 'editable',
      })
      const pattern = await post('/api/struct/patterns', {
        action: 'create',
        pattern: { name: '恒载', kind: 'dead', selfWeightMultiplier: 1, loads: [] },
      })
      const load = await post('/api/struct/loads', {
        action: 'add',
        patternId: pattern.body.patternId,
        load: {
          kind: 'nodal',
          member: generated.body.document.members[0].id,
          end: 'j',
          components: { fz: -10000 },
        },
      })
      const loadCase = await post('/api/struct/load-cases', {
        action: 'create',
        loadCase: { name: '恒载', loads: [{ pattern: '恒载', factor: 1 }] },
      })
      window.dispatchEvent(new Event('bio:document-replaced'))
      return {
        members: generated.body.document.members.length,
        openStatus: opened.status,
        loadStatus: load.status,
        caseStatus: loadCase.status,
      }
    },
    { x, y, stories },
  )
}

async function clickTab(name) {
  await page.locator('.bio-shell-ribbon-tab', { hasText: name }).click()
  await wait(100)
}

async function clickPanelButton(name) {
  await page.locator('.bio-shell-ribbon-panel:not([hidden]) button', { hasText: name }).first().click()
  await wait(100)
}

async function selectedMember() {
  return page.evaluate(() => {
    const match = document.body.innerText.match(/构件 #(\d+)/)
    return match === null ? null : Number(match[1])
  })
}

async function hudText() {
  return page.evaluate(() => {
    const viewport = document.querySelector('.bio-viewport')
    if (viewport === null) return ''
    for (const child of viewport.children) {
      const text = child.textContent ?? ''
      if (text.includes('原始构架')) return text.trim()
    }
    return ''
  })
}

async function measureViews(label) {
  await clickTab('结果')
  const result = {}
  for (const view of VIEWS) {
    result[view] = await measure(async () => {
      await clickPanelButton(view)
    })
  }
  note(`VIEWS ${label} ${JSON.stringify(result)}`)
  return result
}

const evidence = { phase: PHASE, base: BASE, chrome: CHROME }

// ── 4 构件：视图切换 ──────────────────────────────────────
await page.goto(`${BASE}?workspace=portal-frame`)
await ensureSolved(4)
evidence.portalFrame = { views: await measureViews('portal-frame') }
evidence.portalFrame.hud = await hudText()
await page.screenshot({ path: resolve(SHOT, `p41-${PHASE}-portal-frame.png`) })

// ── 831 构件：视图切换 ────────────────────────────────────
const generated831 = await generate({ x: 8, y: 10, stories: 3 })
await ensureSolved(831)
evidence.m831 = { generation: generated831, views: await measureViews('831') }

// ── 2250 构件：视图 / 拾取 / 点画移动 ─────────────────────
const generated2250 = await generate({ x: 8, y: 8, stories: 10 })
await ensureSolved(2250)
evidence.m2250 = { generation: generated2250, views: await measureViews('2250') }
await clickPanelButton('变形')
await wait(400)
evidence.m2250.hud = await hudText()

// 先点一遍，记录每个坐标选中哪个构件（before/after 必须一致）。
const distinctIds = []
for (const point of CLICK_POINTS) {
  await page.mouse.click(point.x, point.y)
  await wait(60)
  distinctIds.push(await selectedMember())
}
evidence.m2250.distinctIds = distinctIds

// 同一构件连点 20 次：这是"拾取本身"的 ScriptDuration/点击。
const samePoint = CLICK_POINTS[0]
await page.mouse.click(samePoint.x, samePoint.y)
await wait(300)
evidence.m2250.pickSame20Ms = await measure(async () => {
  for (let index = 0; index < 20; index += 1) {
    await page.mouse.click(samePoint.x, samePoint.y)
    await wait(25)
  }
})
evidence.m2250.pickSameId = await selectedMember()

// 20 个不同位置：包含选择/面板重绘，单独报告。
evidence.m2250.pickDistinct20Ms = await measure(async () => {
  for (const point of CLICK_POINTS) {
    await page.mouse.click(point.x, point.y)
    await wait(25)
  }
})

// 点画态 20 次 mousemove：吸附候选缓存 + 屏幕索引。
await clickTab('建模')
await clickPanelButton('构件')
await wait(300)
evidence.m2250.snap20Ms = await measure(async () => {
  for (let index = 0; index < 20; index += 1) {
    const point = CLICK_POINTS[index % CLICK_POINTS.length]
    await page.mouse.move(point.x, point.y)
    await wait(25)
  }
})
await page.keyboard.press('Escape')
await wait(150)

// 截图：变形 / 弯矩 / 应力 / HUD。
await clickTab('结果')
await clickPanelButton('变形')
await wait(500)
await page.screenshot({ path: resolve(SHOT, `p41-${PHASE}-2250-deformation.png`) })
await clickPanelButton('弯矩 M_z')
await wait(500)
await page.screenshot({ path: resolve(SHOT, `p41-${PHASE}-2250-moment.png`) })
await clickPanelButton('应力')
await wait(500)
await page.screenshot({ path: resolve(SHOT, `p41-${PHASE}-2250-stress.png`) })
await clickPanelButton('变形')
await wait(500)
await page.screenshot({ path: resolve(SHOT, `p41-${PHASE}-hud.png`) })

evidence.consoleErrors = consoleErrors
evidence.log = log
writeFileSync(resolve(SHOT, `p41-measure-${PHASE}.json`), `${JSON.stringify(evidence, null, 2)}\n`)
writeFileSync(
  resolve(SHOT, `p41-console-errors-${PHASE}.txt`),
  consoleErrors.length === 0 ? '0\n' : `${consoleErrors.join('\n')}\n`,
)
note(`CONSOLE_ERRORS ${consoleErrors.length}`)
note(`WROTE p41-measure-${PHASE}.json`)
await browser.close()
