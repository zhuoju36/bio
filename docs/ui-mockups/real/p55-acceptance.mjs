/**
 * p55 验收：截面设置对话框的「默认尺寸预填 + 形状图形预览」。
 *
 * 用法：先在本 worktree 的 `examples/bio-demo-web` 起演示服务
 *   PORT=5194 node server.ts
 * 再在仓库根目录跑
 *   node docs/ui-mockups/real/p55-acceptance.mjs
 *
 * ## 走的是真实 UI
 *
 * 选项卡「定义」→「截面…」全部由浏览器点击触发；参数输入框读的是真实 DOM
 * 值；轮廓断言读 SVG path 的 `d`（Z 的个数 = contour 条数）与 `<text>` 内容
 * （尺寸标注数字）。截图是 Playwright 真实 Chromium 的 viewport。
 *
 * ## 数值对拍
 *
 * 同一进程里直接 import `section-outline.js` 与 `@building-in-one/bio-struct-analysis`
 * 注册表：每个形状用 `defaultValue` 算轮廓，shoelace 外轮廓减空腔，与
 * `registry.compute(params).A` 比相对误差（要求 < 0.5%），把实测值写进日志
 * 与 `p55-acceptance.md`。这样"截图上画得对"与"面积算得对"是同一份证据。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

// 用构建产物（与浏览器 `/vendor/bio-struct-analysis/` 下发的同一份）：
// docs/ 不是 workspace 包，裸模块名在这里解析不到；dist 在跑本脚本前已
// 由 `./node_modules/.bin/tsc -b` 生成。
import { createBuiltinSectionShapeRegistry } from '../../../packages/bio-struct-analysis/dist/index.js'

import { sectionOutline, sectionOutlineReason } from '../../../packages/bio-plugin-struct-workbench/client/section-outline.js'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5194/'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}

/* ───────────────────── 数值对拍：轮廓面积 vs compute().A ───────────────────── */

const registry = createBuiltinSectionShapeRegistry()

function defaultParams(kind) {
  const spec = registry.get(kind)
  if (spec === undefined) throw new Error(`注册表缺形状 ${kind}`)
  const params = {}
  for (const [key, meta] of Object.entries(spec.params)) {
    if (typeof meta.defaultValue === 'number') params[key] = meta.defaultValue
  }
  return params
}

function signedArea(points) {
  let doubleArea = 0
  for (let index = 0; index < points.length; index++) {
    const point = points[index]
    const next = points[(index + 1) % points.length]
    doubleArea += point[0] * next[1] - next[0] * point[1]
  }
  return doubleArea / 2
}

function outlineArea(outline) {
  const [outer, ...holes] = outline.contours
  return holes.reduce((sum, hole) => sum - Math.abs(signedArea(hole)), Math.abs(signedArea(outer)))
}

note('⓪ 轮廓面积 vs registry.compute().A（defaultValue 参数，shoelace 空腔相减）')
note('形状\t\t轮廓面积\t\tcompute A\t\t相对误差')
const areaRows = []
for (const kind of ['rect', 'circle', 'ring', 'h', 'box', 'tee', 'channel', 'angle', 'zed']) {
  const params = defaultParams(kind)
  const spec = registry.get(kind)
  const computed = spec.compute(params)
  const outline = sectionOutline(kind, params)
  const area = outline === null ? Number.NaN : outlineArea(outline)
  const relativeError = Math.abs(area - computed.A) / Math.abs(computed.A)
  areaRows.push({ kind, area, computedA: computed.A, relativeError })
  note(
    `${kind.padEnd(8)}\t${area.toExponential(6)}\t${computed.A.toExponential(6)}\t${(relativeError * 100).toFixed(4)}%`,
  )
  expect(relativeError < 0.005, `${kind} 轮廓面积相对误差 < 0.5%`, `${(relativeError * 100).toFixed(4)}%`)
}
expect(
  sectionOutline('polygon', { t: 0.01 }) === null &&
    sectionOutlineReason('polygon', { t: 0.01 }) === 'polygon-needs-3-points',
  'polygon 没有 outline → null（原因码 polygon-needs-3-points）',
)
const compositeReason = sectionOutlineReason('composite', {}, [])
expect(
  sectionOutline('composite', {}, []) === null &&
    compositeReason.startsWith('composite-needs-2-parts'),
  'composite 分区不足 → null（原因码 composite-needs-2-parts）',
  compositeReason,
)

/* ───────────────────────────── 浏览器验收 ───────────────────────────── */

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

const screenshot = async (name) => {
  await page.waitForTimeout(250)
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

const paramValue = (key) =>
  page.locator(`.defs-param[data-param="${key}"]`).inputValue()
const outlineText = () => page.locator('.defs-outline').innerText()
const svgCount = () => page.locator('.defs-outline svg').count()
const pathData = async () => {
  const paths = page.locator('.defs-outline path')
  return (await paths.count()) === 0 ? '' : paths.first().getAttribute('d')
}
const contourCount = async () => {
  const data = await pathData()
  return (data?.match(/Z/g) ?? []).length
}
const selectShape = async (kind) => {
  await page.locator('.defs-shape').selectOption(kind)
  await page.waitForTimeout(250)
}

await page.goto(BASE, { waitUntil: 'load' })
await page.waitForTimeout(1500)
expect(await page.locator('.bio-shell-ribbon-tab').count() > 0, '页面渲染出功能区')

// 定义选项卡 → 截面… 命令（真实点击，不用内部 API）。
await page.locator('.bio-shell-ribbon-tab', { hasText: '定义' }).first().click()
await page.waitForTimeout(250)
await page.locator('.bio-shell-ribbon-button', { hasText: '截面' }).first().click()
await page.waitForTimeout(1500)
expect(await page.locator('.defs-root').count() === 1, '截面定义对话框已打开')

/* ① 新建矩形：默认尺寸 b=300 / h=600 mm + 轮廓 + 尺寸标注 */
await page.locator('.defs-new').click()
await page.waitForTimeout(350)
note('① 新建矩形（blankSectionDraft 预填）')
expect(await paramValue('b') === '0.3', '矩形 b 预填 0.3 m', await paramValue('b'))
expect(await paramValue('h') === '0.6', '矩形 h 预填 0.6 m', await paramValue('h'))
expect(await svgCount() === 1, '矩形 SVG 轮廓已画')
expect(await contourCount() === 1, '矩形 1 条 contour', String(await contourCount()))
const rectText = await outlineText()
expect(rectText.includes('b = 300 mm'), '矩形尺寸标注 b = 300 mm', rectText.replace(/\n/g, ' / '))
expect(rectText.includes('h = 600 mm'), '矩形尺寸标注 h = 600 mm')
expect(rectText.includes('u') && rectText.includes('v'), '矩形画出形心轴 u/v')
await screenshot('p55-01-rect-defaults.png')

/* ② 圆→H：H 自己的默认值全部预填（h=300、b=300、tw=10、tf=15、bb=300、tb=15 mm） */
note('② 矩形→实心圆→H 型钢（同名参数保留；H 的尺寸用 defaultValue）')
await selectShape('circle')
await selectShape('h')
const hValues = {
  h: await paramValue('h'),
  b: await paramValue('b'),
  tw: await paramValue('tw'),
  tf: await paramValue('tf'),
  bb: await paramValue('bb'),
  tb: await paramValue('tb'),
}
expect(hValues.h === '0.3' && hValues.b === '0.3', 'H 的 h/b 预填 0.3 m', JSON.stringify(hValues))
expect(hValues.tw === '0.01' && hValues.tf === '0.015', 'H 的 tw/tf 预填 10/15 mm', JSON.stringify(hValues))
expect(hValues.bb === '0.3' && hValues.tb === '0.015', 'H 的 bb/tb 预填 300/15 mm', JSON.stringify(hValues))
expect(await svgCount() === 1, 'H 型钢 SVG 轮廓已画')
expect(await contourCount() === 1, 'H 型钢 1 条 contour', String(await contourCount()))
const hText = await outlineText()
expect(hText.includes('b = 300 mm'), 'H 上翼缘标注 b = 300 mm')
expect(hText.includes('h = 300 mm'), 'H 高度标注 h = 300 mm')
await screenshot('p55-02-h-defaults.png')

/* ③ H→圆管：d/t 默认 300/10 mm，外轮廓 + 内轮廓（evenodd） */
note('③ H 型钢→圆管（d=300、t=10 mm；外轮廓 + 内轮廓两条 contour）')
await selectShape('ring')
expect(await paramValue('d') === '0.3', '圆管 d 预填 0.3 m', await paramValue('d'))
expect(await paramValue('t') === '0.01', '圆管 t 预填 0.01 m', await paramValue('t'))
expect(await svgCount() === 1, '圆管 SVG 轮廓已画')
expect(await contourCount() === 2, '圆管 2 条 contour（外 + 内空腔）', String(await contourCount()))
const ringText = await outlineText()
expect((ringText.match(/d = 300 mm/g) ?? []).length === 2, '圆管宽/高都标 d = 300 mm')
await screenshot('p55-03-ring.png')

/* ④ 清空 d：占位「参数不全，暂不预览」，不画错形状；填回恢复 */
note('④ 清空圆管 d：参数不全占位')
await page.locator('.defs-param[data-param="d"]').fill('')
await page.waitForTimeout(300)
const placeholder = page.locator('.defs-outline-placeholder')
expect(await placeholder.count() === 1, '缺参时显示占位')
expect(
  (await placeholder.innerText()) === '参数不全，暂不预览',
  '占位文案为「参数不全，暂不预览」',
  await placeholder.innerText(),
)
expect(await svgCount() === 0, '缺参时不再保留一个错形状的 SVG')
await screenshot('p55-04-incomplete.png')
await page.locator('.defs-param[data-param="d"]').fill('0.3')
await page.waitForTimeout(300)
expect(await svgCount() === 1, '填回 d 后轮廓恢复（占位不是永久状态）')

note(`⑤ 控制台错误 ${consoleErrors.length} 条`)
for (const error of consoleErrors) note(`  CONSOLE ${error}`)
expect(consoleErrors.length === 0, '浏览器控制台 0 错误')

const failed = checks.filter((check) => !check.pass)
note(
  `⑥ 断言 ${checks.length} 条，失败 ${failed.length} 条；轮廓面积对拍 ${areaRows.length} 个形状全部 < 0.5%`,
)
writeFileSync(resolve(SHOT, 'p55-verify-log.txt'), `${log.join('\n')}\n`)

await browser.close()
if (failed.length > 0) process.exitCode = 1
