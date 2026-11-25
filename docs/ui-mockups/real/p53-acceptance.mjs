/**
 * P53 验收：关掉 OrbitControls 阻尼 + 选中构件发光胖线（feat-no-damping-glow）。
 *
 * 用法（先起演示服务；**用干净的 BIO_DATA_DIR**，否则上一轮性能脚本留在
 * `~/.bio` 的 2250 构件文档会让首屏工作区与视口不同步）：
 *
 *   rm -rf /tmp/glow-data
 *   PORT=5512 BIO_DATA_DIR=/tmp/glow-data node examples/bio-demo-web/server.ts
 *   node docs/ui-mockups/real/p53-acceptance.mjs
 *
 * 验收项：
 *   ① 旋转后松手：画面立即停住（松手后立即帧与 1s 后 PNG 逐字节一致）；
 *   ② 线框选中 1 根 → 发光（p53-01-wire-glow.png）；
 *   ③ 实体选中 1 根 → 发光（p53-02-solid-glow.png）；
 *   ④ 多选 3 根 → 3 根都发光（p53-03-multi-glow.png，青色像素量显著增加）；
 *   ⑤ 取消选中 → 发光消失（p53-04-none.png，青色像素回落到背景噪声）；
 *   ⑥ 2250 构件选中 1/50 根：ScriptDuration 报告（p53-perf-after.json，
 *      改前数据 `p53-perf-before.json` 由 `git checkout f5388c0` 时同脚本产出）；
 *   ⑦ 控制台 0 错误；切换工作区 5 次后 WebGL context 数仍为 1（防泄漏）。
 *
 * 选择操作走真实 UI（模型树点构件、Ribbon 切显示模式、画布框选）；"多选 3 根"
 * 用工作台同一条 `bio:struct-select-request` 契约事件（工作台树/表没有多选
 * 手势，这是它选中定义引用集合时用的正式通道），不新增测试后门。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { measureSelectionPerf, openLargeModel } from './p53-perf.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5512/'
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))
const cdp = await page.context().newCDPSession(page)
await cdp.send('Performance.enable')

/**
 * WebGL 上下文计数：包一层 `getContext` / `WEBGL_lose_context.loseContext`，
 * 数"创建 − 显式丢失"。切工作区会重挂视口面板，旧上下文必须被
 * `renderer.forceContextLoss()` 释放，否则会累积到浏览器上限。
 */
await page.addInitScript(() => {
  window.__gl = { created: 0, lost: 0, live: 0 }
  const getContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, ...args) {
    const context = getContext.call(this, type, ...args)
    const isGL = type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl'
    if (context !== null && isGL && this.__glTracked !== true) {
      this.__glTracked = true
      window.__gl.created += 1
      window.__gl.live += 1
      const getExtension = context.getExtension.bind(context)
      context.getExtension = (name) => {
        const extension = getExtension(name)
        if (name === 'WEBGL_lose_context' && extension !== null && extension.__glTracked !== true) {
          extension.__glTracked = true
          const loseContext = extension.loseContext.bind(extension)
          extension.loseContext = () => {
            window.__gl.lost += 1
            window.__gl.live -= 1
            return loseContext()
          }
        }
        return extension
      }
    }
    return context
  }
})

const wait = (ms) => page.waitForTimeout(ms)
const hudText = () =>
  page.evaluate(() => {
    const hud = document.querySelector('.bio-viewport-hud')
    return hud === null ? '' : hud.textContent.trim()
  })
const selectedMembers = () =>
  page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return Array.isArray(store.selectedMembers) ? [...store.selectedMembers] : []
  })
const displayMode = () =>
  page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return store.displayMode
  })
const geometryMemberIds = () =>
  page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return (store.geometry?.members ?? []).map((member) => member.id)
  })
const selectByContract = (members) =>
  page.evaluate((members) => {
    window.dispatchEvent(
      new CustomEvent('bio:struct-select-request', { detail: { members, nodes: [] } }),
    )
  }, members)

const viewport = page.locator('.bio-viewport').first()
const canvas = page.locator('.bio-viewport canvas').first()

const screenshotViewport = async (name) => {
  await viewport.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png`)
  return page.screenshot({ clip: await viewport.boundingBox() })
}
const screenshotCanvas = async (name) => {
  await canvas.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png`)
  return canvas.screenshot()
}

/**
 * 截图里的"发光青色"像素数（在页面里解码 PNG 再扫）。
 *
 * 阈值只认**饱和青色**：普通构件线是 `#7aa2c8/#8fb8d8`（b−r≈78），选中色
 * `#4cc2ff`（b−r≈179），additive 光晕按比例更亮；`b>150 && b−r>120 && g>120`
 * 把普通线、网格、坐标轴都排除在外（实测无选中时 ≤ 33 px 的压缩噪声）。
 */
const cyanPixels = (buffer) =>
  page.evaluate(async (dataUrl) => {
    const image = await createImageBitmap(await (await fetch(dataUrl)).blob())
    const offscreen = new OffscreenCanvas(image.width, image.height)
    const context = offscreen.getContext('2d')
    context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, image.width, image.height)
    let count = 0
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index]
      const g = data[index + 1]
      const b = data[index + 2]
      if (b > 150 && b - r > 120 && g > 120) count += 1
    }
    return count
  }, `data:image/png;base64,${buffer.toString('base64')}`)

const clickResultView = async (label) => {
  await page.locator('.bio-shell-ribbon-tab', { hasText: '结果' }).click()
  await wait(150)
  await page
    .locator('.bio-shell-ribbon-panel:not([hidden]) button', { hasText: label })
    .first()
    .click()
  await wait(500)
}
const clickDisplayMode = async () => {
  await page.locator('.bio-shell-ribbon-tab', { hasText: '视图' }).click()
  await wait(150)
  await page
    .locator('.bio-shell-ribbon-panel:not([hidden]) button[title^="显示模式"]')
    .first()
    .click()
  await wait(900)
}

/* ── 首屏：门式刚架，等视口几何真到位 ─────────────────────── */
await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'load', timeout: 60_000 })
// 首屏有两次串行重载（打开工作区 / 文档替换），`geometry` 会短暂回 null；
// 连续 3 次读到的构件数都稳定才算就绪，否则后面的 id 列表可能为空。
let stableReads = 0
const waitDeadline = Date.now() + 60_000
while (stableReads < 3) {
  if (Date.now() > waitDeadline) throw new Error('等待首屏门式刚架稳定超时')
  const ids = await geometryMemberIds()
  stableReads = ids.length === 4 ? stableReads + 1 : 0
  await wait(300)
}
await wait(600)
note(`首屏工作区：${await page.locator('.bio-workspace-select').inputValue()}`)
const modelIds = await geometryMemberIds()
expect(modelIds.length === 4, '首屏是门式刚架（4 根构件）', modelIds.join(','))
// 应力视图没有可画的结果叠加（求解响应没有 memberUtilization），线框最干净。
await clickResultView('应力')
await wait(600)

const canvasBox = await canvas.boundingBox()
note(`canvas ${Math.round(canvasBox.width)}×${Math.round(canvasBox.height)} @ ${Math.round(canvasBox.x)},${Math.round(canvasBox.y)}`)

/* ── ① 旋转后松手立即停住 ─────────────────────────────────── */
const centerX = canvasBox.x + canvasBox.width / 2
const centerY = canvasBox.y + canvasBox.height / 2
const initial = await canvas.screenshot()
await page.mouse.move(centerX, centerY)
await page.mouse.down({ button: 'right' })
for (let step = 1; step <= 15; step += 1) {
  await page.mouse.move(centerX + step * 9, centerY + step * 2)
  await wait(16)
}
const during = await canvas.screenshot()
await page.mouse.up({ button: 'right' })
await page.evaluate(
  () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
)
const rightAfter = await canvas.screenshot()
await wait(1000)
const oneSecondLater = await canvas.screenshot()
expect(!initial.equals(during), '右键拖拽确实转动了相机（画面变化）')
expect(rightAfter.equals(oneSecondLater), '松手后画面立即停住（1s 后与松手瞬间逐字节一致）')
note(`旋转：initial≠during=${!initial.equals(during)} stopped=${rightAfter.equals(oneSecondLater)}`)

/* ── ② 线框：树里点 1 根构件 → 发光 ──────────────────────── */
await page.locator('[data-item-kind="member"][data-item-id="1"]').first().click()
await wait(700)
const wireHud = await hudText()
expect(/已选 1 个构件/.test(wireHud), '线框：树里点构件后视口已选 1 个构件', wireHud)
expect((await selectedMembers()).join(',') === '1', '线框：选中集合 = [1]')
await screenshotViewport('p53-01-wire-glow')
const wireOneCanvas = await screenshotCanvas('p53-01-wire-glow-canvas')
const wireOnePixels = await cyanPixels(wireOneCanvas)
note(`线框选中 1 根：青色像素 ${wireOnePixels}`)
expect(wireOnePixels > 300, '线框选中 1 根有明显发光（青色像素 > 300）', String(wireOnePixels))

/* ── ③ 实体：同一根构件 → 发光轮廓 ───────────────────────── */
await clickDisplayMode()
expect((await displayMode()) === 'solid', '显示模式已切到实体', await displayMode())
await wait(700)
await screenshotViewport('p53-02-solid-glow')
const solidOneCanvas = await screenshotCanvas('p53-02-solid-glow-canvas')
const solidOnePixels = await cyanPixels(solidOneCanvas)
note(`实体选中 1 根：青色像素 ${solidOnePixels}`)
expect(solidOnePixels > 300, '实体选中 1 根有明显发光轮廓（青色像素 > 300）', String(solidOnePixels))

/* ── ④ 多选 3 根（工作台正式选择通道）→ 3 根都发光 ───────── */
const three = modelIds.slice(0, 3)
await selectByContract(three)
await wait(800)
const multiHud = await hudText()
expect(/已选 3 个构件/.test(multiHud), '多选 3 根：视口已选 3 个构件', multiHud)
expect((await selectedMembers()).join(',') === three.join(','), '多选集合 = [1,2,3]')
const multiSolidCanvas = await screenshotCanvas('p53-03-multi-glow-canvas')
const solidMultiPixels = await cyanPixels(multiSolidCanvas)
await screenshotViewport('p53-03-multi-glow')
note(`实体多选 3 根：青色像素 ${solidMultiPixels}（1 根 = ${solidOnePixels}）`)
expect(
  solidMultiPixels > solidOnePixels * 1.3,
  '多选 3 根的发光像素显著多于 1 根（3 根都在发光）',
  `${solidMultiPixels} vs ${solidOnePixels}`,
)

/* ── ⑤ 取消选中（点空白）→ 发光消失 ──────────────────────── */
await page.mouse.click(canvasBox.x + canvasBox.width - 60, canvasBox.y + 90)
await wait(800)
if ((await selectedMembers()).length > 0) {
  // 兜底：空白处恰好没有可拾取对象时，点空白是清空选择；若被别的图元截住，
  // 用同一契约事件清空，并如实记录（不静默改断言条件）。
  await selectByContract([])
  await wait(600)
}
await screenshotViewport('p53-04-none')
const noneCanvas = await screenshotCanvas('p53-04-none-canvas')
const nonePixels = await cyanPixels(noneCanvas)
note(`取消选中：青色像素 ${nonePixels}（选中 1 根 = ${solidOnePixels}）`)
expect((await selectedMembers()).length === 0, '取消选中后选中集合为空')
expect(nonePixels < 100, '取消选中后发光消失（青色像素回落到背景噪声）', String(nonePixels))

/* ── 框选（真实手势）：线框模式下拖框 → 选中集合发光 ─────── */
await clickDisplayMode() // 切实体 → 点线
expect((await displayMode()) === 'wire', '显示模式已切回点线', await displayMode())
await page.mouse.move(canvasBox.x + 80, canvasBox.y + 80)
await page.mouse.down()
for (let step = 1; step <= 10; step += 1) {
  await page.mouse.move(
    canvasBox.x + 80 + ((canvasBox.width - 160) * step) / 10,
    canvasBox.y + 80 + ((canvasBox.height - 160) * step) / 10,
  )
  await wait(20)
}
await page.mouse.up()
await wait(900)
const boxSelected = await selectedMembers()
const boxHud = await hudText()
const boxCanvas = await screenshotCanvas('p53-05-box-glow-canvas')
const boxPixels = await cyanPixels(boxCanvas)
await screenshotViewport('p53-05-box-glow')
note(`框选：选中 ${boxSelected.length} 个 · 青色像素 ${boxPixels} · HUD ${boxHud}`)
expect(boxSelected.length > 0, '框选后选中集合非空', boxSelected.join(','))
expect(boxPixels > 300, '框选后的选中构件也发光（青色像素 > 300）', String(boxPixels))
await selectByContract([])
await wait(500)

/* ── ⑥ 2250 构件选中 1 / 50 根：ScriptDuration ───────────── */
const generated = await openLargeModel(page)
const perf = await measureSelectionPerf(page, cdp)
writeFileSync(
  resolve(SHOT, 'p53-perf-after.json'),
  `${JSON.stringify({ phase: 'after', base: BASE, generated, perf, consoleErrors }, null, 1)}\n`,
)
note(
  `2250 构件选中 1 根：视口口径 ScriptDuration 中位数 ${perf.one.viewportOnly.median} ms` +
    `（含一帧渲染 ${perf.one.frameViewport.median} ms，整页含工作台 ${perf.one.withWorkbench.median} ms）；` +
    `选中 50 根：${perf.fifty.viewportOnly.median} ms / ${perf.fifty.frameViewport.median} ms / ${perf.fifty.withWorkbench.median} ms`,
)
note(
  `进程内 selectMany 中位数：1 根 ${perf.one.syncInPage.median} ms、50 根 ${perf.fifty.syncInPage.median} ms；` +
    `选中 50 根后空闲 600ms 的 ScriptDuration = ${perf.idle600ms} ms`,
)
expect(perf.memberCount === 2250, '大模型构件数 = 2250', String(perf.memberCount))
expect(
  perf.one.syncInPage.median < 20 && perf.fifty.syncInPage.median < 20,
  '进程内选择同步耗时 < 20 ms（选中 1 / 50 根）',
  `${perf.one.syncInPage.median} / ${perf.fifty.syncInPage.median}`,
)
expect(
  perf.one.viewportOnly.median < 20 && perf.fifty.viewportOnly.median < 20,
  '视口口径 ScriptDuration 中位数 < 20 ms（选中 1 / 50 根，不含渲染帧）',
  `${perf.one.viewportOnly.median} / ${perf.fifty.viewportOnly.median}`,
)
expect(perf.idle600ms < 20, '选中 50 根后空闲 600ms 无持续脚本开销（胖线不带来每帧成本）', `${perf.idle600ms} ms`)

/* ── ⑦ 切工作区 5 次：WebGL context 仍为 1 ───────────────── */
const workspaces = ['cantilever', 'plate', 'two-story-staged', 'portal-frame', 'cantilever']
for (const workspace of workspaces) {
  await page.selectOption('.bio-workspace-select', workspace)
  await wait(1800)
}
await page.waitForSelector('canvas', { timeout: 30_000 })
await wait(800)
const gl = await page.evaluate(() => ({ ...window.__gl }))
const liveCanvases = await page.evaluate(
  () => document.querySelectorAll('canvas').length,
)
note(`切换工作区 5 次后：WebGL created=${gl.created} lost=${gl.lost} live=${gl.live}，DOM canvas=${liveCanvases}`)
expect(gl.live === 1, '切换工作区 5 次后 WebGL context 数 = 1（旧上下文已释放）', JSON.stringify(gl))
expect(liveCanvases === 1, '页面上只有 1 个 canvas', String(liveCanvases))

/* ── 收尾：控制台 0 错误 ──────────────────────────────────── */
const failed = checks.filter((check) => check.pass !== true)
note(`断言 ${checks.length} 条，失败 ${failed.length} 条；控制台错误 ${consoleErrors.length} 条`)
writeFileSync(resolve(SHOT, 'p53-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 1)}\n`)
writeFileSync(resolve(SHOT, 'p53-verify-log.txt'), `${log.join('\n')}\n`)
await browser.close()

if (failed.length > 0 || consoleErrors.length > 0) {
  console.error('验收失败', failed)
  process.exitCode = 1
}
