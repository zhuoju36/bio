/**
 * P59 验收：左下角 X/Y/Z 坐标读数**定宽**。
 *
 * 用法：先在本 worktree 起演示服务（5188），再
 *   node docs/ui-mockups/real/p59-acceptance.mjs
 *
 * 真机（Playwright + 本机缓存 Chromium）上：
 *  1. 在画布上扫 64 个位置，采样 `.bio-vcursor` 外框宽度 → 极差必须 ≤ 0.5 px；
 *  2. 每行 X/Y/Z 三个数值 span 宽度必须相等（min-width:9ch 生效）；
 *  3. 扫到的读数必须同时包含固定小数（如 142.9）与科学计数法（如 -2.94e+4），
 *     以及正负号；
 *  4. 键盘 2（立面）后再 W 切工作平面，让视线与平面平行 → hint 出现；
 *     hint 必须在第二行，且外框宽度与扫描时一致（差 ≤ 0.5 px）；
 *  5. 截图 p59-01/02/03，日志写 p59-verify-log.txt。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5188/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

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
const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForFunction(
  () => {
    const canvas = document.querySelector('.bio-viewport canvas')
    return canvas !== null && canvas.getBoundingClientRect().width > 100
  },
  { timeout: 30000 },
)
await page.waitForTimeout(2500)
note(`打开演示：${BASE}`)

const canvas = page.locator('.bio-viewport canvas')
const box = await canvas.boundingBox()
if (box === null) throw new Error('找不到画布')
note(`画布：${String(Math.round(box.width))} × ${String(Math.round(box.height))} @ (${String(Math.round(box.x))}, ${String(Math.round(box.y))})`)

/** 当前读数的完整快照（外框 / 第一行 / 三个数值 span / hint）。 */
const readReadout = () =>
  page.evaluate(() => {
    const root = document.querySelector('.bio-vcursor')
    const row = root.firstElementChild
    const hint = root.lastElementChild
    const spans = [...row.querySelectorAll('span')].filter(
      (element) => element.style.display === 'inline-block',
    )
    const rectOf = (element) => {
      const rect = element.getBoundingClientRect()
      return { width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom }
    }
    return {
      width: rectOf(root).width,
      height: rectOf(root).height,
      rowWidth: rectOf(row).width,
      rootRect: rectOf(root),
      rowRect: rectOf(row),
      hintRect: rectOf(hint),
      values: spans.map((element) => element.textContent),
      spanWidths: spans.map((element) => rectOf(element).width),
      hint: hint.textContent,
    }
  })

const moveTo = async (x, y) => {
  await page.mouse.move(x, y)
  // 读数在 pointermove 里同步更新；给渲染/换行一帧时间。
  await page.waitForTimeout(45)
}

/* ── 1. 画布上扫 64 个位置（覆盖正负、不同量级）──────────────── */
const samples = []
for (let rowIndex = 0; rowIndex < 8; rowIndex += 1) {
  for (let columnIndex = 0; columnIndex < 8; columnIndex += 1) {
    const x = box.x + box.width * (0.06 + (0.88 * columnIndex) / 7)
    const y = box.y + box.height * (0.06 + (0.88 * rowIndex) / 7)
    await moveTo(x, y)
    const sample = await readReadout()
    samples.push({ x, y, ...sample })
  }
}

const widths = samples.map((sample) => sample.width)
const widthMin = Math.min(...widths)
const widthMax = Math.max(...widths)
const widthRange = widthMax - widthMin
note(`扫描 ${String(samples.length)} 个位置：外框宽度 min=${widthMin.toFixed(3)} max=${widthMax.toFixed(3)} 极差=${widthRange.toFixed(3)} px`)
expect(widthRange <= 0.5, '外框宽度极差 ≤ 0.5 px', `${widthRange.toFixed(3)} px`)

const rowWidths = samples.map((sample) => sample.rowWidth)
const rowWidthMin = Math.min(...rowWidths)
const rowWidthMax = Math.max(...rowWidths)
note(`第一行宽度 min=${rowWidthMin.toFixed(3)} max=${rowWidthMax.toFixed(3)} 极差=${(rowWidthMax - rowWidthMin).toFixed(3)} px`)
expect(rowWidthMax - rowWidthMin <= 0.5, '第一行宽度极差 ≤ 0.5 px', `${(rowWidthMax - rowWidthMin).toFixed(3)} px`)

const allSpanWidths = samples.flatMap((sample) => sample.spanWidths)
const spanMin = Math.min(...allSpanWidths)
const spanMax = Math.max(...allSpanWidths)
note(`数值 span 宽度 min=${spanMin.toFixed(3)} max=${spanMax.toFixed(3)} 极差=${(spanMax - spanMin).toFixed(3)} px`)
expect(spanMax - spanMin <= 0.5, 'X/Y/Z 三个数值 span 宽度相等（极差 ≤ 0.5 px）', `${(spanMax - spanMin).toFixed(3)} px`)

const valueTexts = samples.flatMap((sample) => sample.values)
const scientific = valueTexts.filter((text) => /^-?\d\.\d{2}e\+\d+$/.test(text))
const fixed = valueTexts.filter((text) => /^-?\d+\.\d$/.test(text))
const negative = valueTexts.filter((text) => text.startsWith('-'))
note(`读数样本 ${String(valueTexts.length)} 个：科学计数法 ${String(scientific.length)} 个，固定小数 ${String(fixed.length)} 个，负数 ${String(negative.length)} 个`)
note(`科学计数法样例：${scientific.slice(0, 6).join(' / ')}`)
note(`固定小数样例：${fixed.slice(0, 6).join(' / ')}`)
note(`负数样例：${negative.slice(0, 6).join(' / ')}`)
expect(scientific.length > 0, '扫到科学计数法读数（|v| ≥ 1e4 mm）', scientific.slice(0, 3).join(' / '))
expect(fixed.length > 0, '扫到固定 1 位小数读数（|v| < 1e4 mm）', fixed.slice(0, 3).join(' / '))
expect(negative.length > 0, '扫到负坐标', negative.slice(0, 3).join(' / '))
expect(valueTexts.includes('0.0'), '扫到 0.0（无 -0.0）', valueTexts.filter((text) => text === '-0.0').join(' / ') || '无 -0.0')

// 逐行抽样写日志（8 行），便于人工复核位宽与数值。
for (let index = 0; index < 8; index += 1) {
  const sample = samples[Math.floor((index * samples.length) / 8)]
  note(
    `  样本 ${String(index + 1)}：${sample.values.join(' / ')}｜span ${sample.spanWidths.map((width) => width.toFixed(3)).join(' / ')}｜外框 ${sample.width.toFixed(3)}`,
  )
}

/* ── 2. 截图：正常坐标 / 科学计数法 ─────────────────────────── */
const normal = samples.find(
  (sample) =>
    sample.values.every((text) => text !== '—' && !text.includes('e+')) &&
    sample.values.every((text) => Math.abs(Number(text)) < 1e4) &&
    sample.values.some((text) => text !== '0.0'),
)
if (normal === undefined) throw new Error('扫描样本里没有纯固定小数读数，无法截正常坐标图')
await moveTo(normal.x, normal.y)
note(`截图 1 读数：${normal.values.join(' / ')}`)
await screenshot('p59-01-cursor-fixed.png')

const scientificSample = samples.find(
  (sample) => !sample.values.includes('—') && sample.values.some((text) => /e\+\d+$/.test(text)),
)
if (scientificSample === undefined) throw new Error('扫描样本里没有科学计数法读数，无法截图')
await moveTo(scientificSample.x, scientificSample.y)
note(`截图 2 读数：${scientificSample.values.join(' / ')}`)
await screenshot('p59-02-cursor-scientific.png')

/* ── 3. hint：立面视图 + 切工作平面，让视线与平面平行 ────────── */
await page.evaluate(() => document.querySelector('.bio-viewport canvas').focus())
await page.keyboard.press('2')
await page.waitForTimeout(800)
await moveTo(box.x + box.width / 2, box.y + box.height / 2)
const beforeHint = await readReadout()
note(`立面视图读数：${beforeHint.values.join(' / ')}（hint「${beforeHint.hint}」）`)

await page.keyboard.press('w')
await page.waitForTimeout(500)
await moveTo(box.x + box.width / 2, box.y + box.height / 2)
const withHint = await readReadout()
note(`切工作平面后读数：${withHint.values.join(' / ')}；hint「${withHint.hint}」`)
expect(withHint.hint.length > 0, '视线与工作平面平行时 hint 出现', withHint.hint)
expect(
  withHint.values.every((text) => text === '—'),
  '无交点时 X/Y/Z 都显示 —（并保持定宽）',
  withHint.values.join(' / '),
)
expect(
  Math.abs(withHint.width - widthMin) <= 0.5,
  'hint 出现时外框宽度不变（与扫描极差同一基准）',
  `hint=${withHint.width.toFixed(3)} px / 扫描 min=${widthMin.toFixed(3)} px`,
)
expect(
  Math.abs(withHint.rowWidth - rowWidthMin) <= 0.5,
  'hint 不撑宽第一行（第一行宽度与扫描时一致）',
  `hint 行=${withHint.rowWidth.toFixed(3)} px / 扫描 min=${rowWidthMin.toFixed(3)} px`,
)
expect(
  withHint.hintRect.width <= withHint.rowWidth + 0.5,
  'hint 自身宽度不超过第一行（ellipsis 生效）',
  `hint=${withHint.hintRect.width.toFixed(3)} / 第一行=${withHint.rowWidth.toFixed(3)}`,
)
expect(
  withHint.hintRect.top >= withHint.rowRect.bottom - 0.5,
  'hint 在第二行（顶边不低于第一行底边）',
  `hint.top=${withHint.hintRect.top.toFixed(2)} / row.bottom=${withHint.rowRect.bottom.toFixed(2)}`,
)
note(
  `hint 高度：第一行 ${withHint.rowRect.height.toFixed(2)} px，外框 ${withHint.height.toFixed(2)} px（第二行可见）`,
)
await screenshot('p59-03-cursor-hint.png')

/* ── 4. 结果视图：左下角不再有结果黄框；HUD 保留「原始构架」─── */
// 回到透视相机再截结果视图：让左下角读数有真实交点，也避免截图停在
// hint 的第二行状态。
await page.evaluate(() => document.querySelector('.bio-viewport canvas').focus())
await page.keyboard.press('1')
await page.waitForTimeout(800)
// 工作平面回到世界 XY，透视相机下中心射线有真实交点，截图不会停在「—」。
await page.keyboard.press('w')
await page.waitForTimeout(300)
await moveTo(box.x + box.width / 2, box.y + box.height / 2)

const viewState = () =>
  page.evaluate(() => {
    const hud = document.querySelector('.bio-viewport-hud')
    const notices = document.querySelector('.bio-viewport-notices')
    return {
      hudText: hud.textContent.trim(),
      hudDisplay: getComputedStyle(hud).display,
      hudWidth: hud.getBoundingClientRect().width,
      notices: notices.children.length,
      noticesText: notices.textContent.trim(),
    }
  })

await page.locator('.bio-shell-ribbon-tab[data-tab="result"]').click()
await page.waitForTimeout(300)
const resultViews = [
  ['struct.result.none', '原始模型', 'p59-06-raw-hud-original.png'],
  ['struct.result.deformation', '变形', 'p59-05-hud-with-original.png'],
  ['struct.result.mode', '振型', null],
  ['struct.result.moment-mz', '弯矩 M_z', 'p59-04-no-result-notices.png'],
  ['struct.result.axial', '轴力 N', null],
  ['struct.result.stress', '应力', null],
]
const viewSnapshots = []
for (const [command, label, shot] of resultViews) {
  await page.locator(
    `.bio-shell-ribbon-panel[data-tab="result"] button[data-command="${command}"]`,
  ).click()
  await page.waitForTimeout(700)
  const state = await viewState()
  viewSnapshots.push({ label, command, ...state })
  note(
    `视图「${label}」：notices=${String(state.notices)}，HUD「${state.hudText}」display=${state.hudDisplay}`,
  )
  expect(state.notices === 0, `${label}视图左下角无黄框（notices 子节点 0）`, String(state.notices))
  expect(state.hudText.includes('原始构架'), `${label}视图 HUD 含「原始构架」`, state.hudText)
  if (shot !== null) {
    await screenshot(shot)
  }
}

const deformationView = viewSnapshots.find((state) => state.command === 'struct.result.deformation')
expect(
  deformationView?.hudDisplay === 'block' &&
    deformationView.hudText.includes('原始构架') &&
    deformationView.hudText.includes('变形'),
  '变形视图 HUD 含「原始构架」+ 变形图例',
  `${deformationView?.hudDisplay}｜${deformationView?.hudText}`,
)
const rawView = viewSnapshots.find((state) => state.command === 'struct.result.none')
expect(
  rawView?.hudDisplay === 'block' && rawView.hudText.includes('原始构架'),
  '原始模型视图 HUD 仍含「原始构架」',
  `display=${rawView?.hudDisplay}｜「${rawView?.hudText}」`,
)

/* ── 5. 结论 ──────────────────────────────────────────────── */
expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | '))
const passed = checks.filter((check) => check.pass).length
note(`结论：${String(passed)}/${String(checks.length)} 条断言通过，控制台错误 ${String(consoleErrors.length)} 条`)
writeFileSync(resolve(SHOT, 'p59-verify-log.txt'), `${log.join('\n')}\n`)

await browser.close()
if (passed !== checks.length) process.exitCode = 1
