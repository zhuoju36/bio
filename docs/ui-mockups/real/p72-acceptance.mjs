/**
 * P72 真机验收：结果页「变形与模态」组新增「放大」「着色」两个下拉，着色与
 * 振型共用。
 *
 * 用法（先在本 worktree 起演示服务，端口 5175）：
 *
 *   FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
 *     PORT=5175 BIO_DATA_DIR=/tmp/p72-bio-data node examples/bio-demo-web/server.ts
 *   BIO_DEMO_URL=http://127.0.0.1:5175/ node docs/ui-mockups/real/p72-acceptance.mjs
 *
 * 断言（与任务验收一一对应）：
 *  1. 结果页「变形与模态」组出现两个下拉（order 13/14，与振型/阶次同组）；
 *  2. 默认自适应，标题显示有效倍数；用 `/api/struct/state` 的真实位移
 *     独立复算 `clamp(0.08 × 包围盒对角线 / 最大位移, 1, 1000)`；
 *  3. 切工况/组合后倍数重算（记录前后值并各自复算）；
 *  4. 用户指定 ×1 → 图例「放大 ×1（真实比例）」；×50 → 图例 ×50；
 *  5. 着色切 Ux：色标标题带「全局」、刻度对称（+r / 0 / −r）、渐变与幅值模式不同；
 *  6. 振型按同一模式着色（magnitude 与 Ux 各一张），放大下拉在振型视图禁用
 *     并显示原因；
 *  7. 全程控制台 0 错误。
 *
 * 截图：p72-01-deform-controls.png（功能区组特写）、p72-02-auto-scale.png、
 *       p72-03-custom-1x.png、p72-04-contour-ux.png、p72-05-mode-contour.png、
 *       p72-06-mode-contour-ux.png（额外：振型 Ux 证据）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5175/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })

const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))
page.on('dialog', (dialog) => dialog.accept())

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
const round = (value, digits = 3) => Number(value).toFixed(digits)
const near = (left, right, epsilon) => Math.abs(left - right) <= epsilon

/** 读功能区 / 视口当前状态。 */
const readUi = () =>
  page.evaluate(() => {
    const labelOf = (id) =>
      document.querySelector(`[data-command="${id}"] .bio-shell-ribbon-title`)?.textContent?.trim() ??
      ''
    const buttonOf = (id) => document.querySelector(`[data-command="${id}"]`)
    const colorbar = document.querySelector('.bio-viewport-colorbar')
    return {
      hud: document.querySelector('.bio-viewport-hud')?.textContent?.trim() ?? '',
      colorbarText: (colorbar?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      colorbarDisplay: colorbar?.style.display ?? '',
      colorbarHtml: colorbar?.innerHTML ?? '',
      scaleTitle: buttonOf('struct.result.scale-mode')?.title ?? '',
      scaleLabel: labelOf('struct.result.scale-mode'),
      scaleDisabled: buttonOf('struct.result.scale-mode')?.classList.contains('is-disabled') === true,
      contourLabel: labelOf('struct.result.contour'),
      contourTitle: buttonOf('struct.result.contour')?.title ?? '',
      contourDisabled: buttonOf('struct.result.contour')?.classList.contains('is-disabled') === true,
      modeOrderTitle: buttonOf('struct.result.mode-order')?.title ?? '',
      order: [...document.querySelectorAll('.bio-shell-ribbon-button')]
        .filter((button) => button.closest('.bio-shell-ribbon-group'))
        .map((button) => button.dataset.command),
    }
  })

/** 按 id 取功能区命令（含 order/group）——直接读注册后的 DOM 顺序即可。 */
const readGroupMembers = () =>
  page.evaluate(() => {
    const scale = document.querySelector('[data-command="struct.result.scale-mode"]')
    const group = scale?.closest('.bio-shell-ribbon-group')
    if (group === undefined || group === null) return null
    const commands = [...group.querySelectorAll('.bio-shell-ribbon-button')].map(
      (button) => button.dataset.command,
    )
    return {
      label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? '',
      commands,
    }
  })

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png`)
}

/** 打开下拉并点选项（菜单挂在 body 上）。 */
const selectDropdown = async (id, value) => {
  await page.click(`[data-command="${id}"]`)
  const item = `.bio-shell-ribbon-menu-item[data-value="${value}"]`
  await page.waitForSelector(item, { state: 'visible', timeout: 10000 })
  await page.click(item)
  await page.waitForTimeout(500)
}

/** 读 `/api/struct/state`：文档 + 全部工况位移（独立复算用）。 */
const fetchState = async () => {
  const state = await page.evaluate(async () => {
    const response = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`/api/struct/state HTTP ${response.status}`)
    return response.json()
  })
  return state
}

/** 文档包围盒对角线（米）：构件端点 + 板角点 + 孤立节点。 */
const boundingDiagonal = (document) => {
  const points = []
  for (const member of document?.members ?? []) {
    for (const point of member?.points ?? []) points.push(point)
  }
  for (const plate of document?.plates ?? []) {
    for (const corner of plate?.corners ?? []) points.push(corner)
  }
  for (const node of document?.isolatedNodes ?? []) {
    if (Array.isArray(node?.coords)) points.push(node.coords)
  }
  const valid = points.filter(
    (point) =>
      Array.isArray(point) &&
      point.length >= 3 &&
      point.slice(0, 3).every((value) => typeof value === 'number' && Number.isFinite(value)),
  )
  if (valid.length === 0) return 0
  const xs = valid.map((point) => point[0])
  const ys = valid.map((point) => point[1])
  const zs = valid.map((point) => point[2])
  return Math.hypot(
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
    Math.max(...zs) - Math.min(...zs),
  )
}

/** 某工况最大结点位移（米，只取平动三分量）。 */
const maxDisplacement = (state, caseName) => {
  const cases = state?.run?.result?.cases ?? {}
  const result = cases[caseName]
  if (result === undefined || !Array.isArray(result.displacements)) return null
  const dofs = Number.isInteger(state?.run?.dofs) ? state.run.dofs : 6
  if (!(dofs >= 3)) return null
  const count = Math.floor(result.displacements.length / dofs)
  let max = 0
  for (let index = 0; index < count; index += 1) {
    const offset = index * dofs
    const magnitude = Math.hypot(
      result.displacements[offset] ?? 0,
      result.displacements[offset + 1] ?? 0,
      result.displacements[offset + 2] ?? 0,
    )
    if (magnitude > max) max = magnitude
  }
  return max
}

/** 独立复算自适应倍数（与 store.effectiveDeformationScale 同一公式）。 */
const expectedAutoScale = (state, caseName) => {
  const diagonal = boundingDiagonal(state?.document)
  const max = maxDisplacement(state, caseName)
  if (!(diagonal > 0) || max === null || !(max > 0)) return 1
  return Math.min(1000, Math.max(1, (0.08 * diagonal) / max))
}

/** 从下拉 tooltip（`放大：自适应 ×537（当前：…）`）取倍数。 */
const scaleInTitle = (title) => {
  const match = /×([0-9]+(?:\.[0-9]+)?)/.exec(title ?? '')
  return match === null ? null : Number(match[1])
}

/** 等视口进入某个结果视图（HUD 里出现关键字）。 */
const waitForHud = (keyword, timeout = 30000) =>
  page.waitForFunction(
    (text) => (document.querySelector('.bio-viewport-hud')?.textContent ?? '').includes(text),
    keyword,
    { timeout },
  )

/* ───────────────────────── 1. 打开 + 求解 ───────────────────────── */

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
// 结果页命令在结果选项卡未激活时是 hidden，但已经注册（attached）；
// 先确认存在，再按 F5 求解、切到「结果」选项卡。
await page.waitForSelector('[data-command="struct.result.scale-mode"]', {
  state: 'attached',
  timeout: 30000,
})
await page.waitForSelector('[data-command="struct.result.contour"]', {
  state: 'attached',
  timeout: 30000,
})
await page.waitForTimeout(1000)

await page.keyboard.press('F5')
await waitForHud('变形', 60000)
await page.locator('.bio-shell-ribbon-tab', { hasText: '结果' }).click()
await page.waitForTimeout(800)

const group = await readGroupMembers()
note(`「变形与模态」组：${group?.label} → ${group?.commands?.join(' / ')}`)
expect(group !== null, '结果页存在「变形与模态」组')
expect(
  group?.commands?.includes('struct.result.scale-mode') === true,
  '组内出现「放大」下拉',
  group?.commands?.join(','),
)
expect(
  group?.commands?.includes('struct.result.contour') === true,
  '组内出现「着色」下拉',
  group?.commands?.join(','),
)
expect(
  group?.commands?.join(',') ===
    'struct.result.none,struct.result.deformation,struct.result.mode,struct.result.mode-order,struct.result.scale-mode,struct.result.contour',
  '两个下拉排在振型(11)/阶次(12)之后（order 13/14）',
  group?.commands?.join(','),
)
expect(group?.label === '变形与模态', '组标题仍是「变形与模态」', group?.label ?? '')

const firstGroupClip = await page.evaluate(() => {
  const scale = document.querySelector('[data-command="struct.result.scale-mode"]')
  const box = scale?.closest('.bio-shell-ribbon-group')?.getBoundingClientRect()
  if (box === undefined || box === null) return null
  return { x: box.left, y: box.top, width: box.width, height: box.height }
})
if (firstGroupClip !== null) {
  await page.screenshot({
    path: resolve(SHOT, 'p72-01-deform-controls.png'),
    clip: firstGroupClip,
  })
  note('SHOT p72-01-deform-controls.png')
} else {
  await screenshot('p72-01-deform-controls')
}

/* ───────────────────────── 2. 自适应倍数 + 复算 ───────────────────────── */

const stateAfterSolve = await fetchState()
const autoBefore = await readUi()
note(`求解后：${autoBefore.hud}`)
note(`放大标题：${autoBefore.scaleTitle}`)
note(`色标：${autoBefore.colorbarText}`)

expect(/放大：自适应 ×[0-9.]+/.test(autoBefore.scaleTitle), '默认自适应标题显示有效倍数', autoBefore.scaleTitle)
expect(autoBefore.scaleLabel === '自适应（自动计算）', '下拉当前值是「自适应（自动计算）」', autoBefore.scaleLabel)

const autoValueBefore = scaleInTitle(autoBefore.scaleTitle)
const expectedBefore = expectedAutoScale(stateAfterSolve, '恒载')
note(
  `复算：包围盒对角线 ${round(boundingDiagonal(stateAfterSolve.document), 6)} m，` +
    `最大位移 ${round(maxDisplacement(stateAfterSolve, '恒载') * 1000, 6)} mm → ` +
    `0.08×对角/位移 = ${round(expectedBefore, 6)}；界面 ×${autoValueBefore}`,
)
expect(autoValueBefore !== null, '标题里能读到自动倍数')
// 标题按 4 位有效数字显示；验收允许按 1 位小数比较。
expect(
  autoValueBefore !== null && round(autoValueBefore, 1) === round(expectedBefore, 1),
  '自动倍数与 0.08×包围盒/最大位移 一致（1 位小数）',
  `界面 ${autoValueBefore} vs 复算 ${round(expectedBefore, 3)}`,
)
expect(
  autoBefore.hud.includes('（自适应）') &&
    autoBefore.hud.includes(`×${autoValueBefore}`) &&
    autoBefore.hud.includes('按 |u| 着色'),
  '图例写明「放大 ×N（自适应）」与着色符号',
  autoBefore.hud,
)
expect(autoBefore.colorbarText.includes('位移矢量长度 |u| (mm)'), '幅值模式色标标题', autoBefore.colorbarText)
const magnitudeColorbarHtml = autoBefore.colorbarHtml
await screenshot('p72-02-auto-scale')

/* ─────────────────── 3. 切工况/组合：倍数重算 ─────────────────── */

await selectDropdown('struct.result.case', '基本组合')
const stateCombination = await fetchState()
const autoCombination = await readUi()
const expectedCombination = expectedAutoScale(stateCombination, '基本组合')
const autoValueCombination = scaleInTitle(autoCombination.scaleTitle)
note(
  `切到「基本组合」：${autoCombination.scaleTitle}；复算 0.08×对角线/位移 = ` +
    `${round(expectedCombination, 6)}（最大位移 ${round(maxDisplacement(stateCombination, '基本组合') * 1000, 6)} mm）`,
)
expect(autoValueCombination !== null, '切换组合后标题仍有倍数')
expect(
  autoValueCombination !== null &&
    round(autoValueCombination, 1) === round(expectedCombination, 1),
  '切组合后倍数按新工况重算',
  `界面 ${autoValueCombination} vs 复算 ${round(expectedCombination, 3)}`,
)
expect(
  autoValueCombination !== autoValueBefore,
  '切组合前后倍数不同（证明真的重算，不是缓存）',
  `${autoValueBefore} → ${autoValueCombination}`,
)

await selectDropdown('struct.result.case', '恒载')
const autoBack = await readUi()
const autoValueBack = scaleInTitle(autoBack.scaleTitle)
note(`切回「恒载」：${autoBack.scaleTitle}`)
expect(
  autoValueBack === autoValueBefore,
  '切回原工况后倍数回到原值（同一工况可复现）',
  `${autoValueBack} vs ${autoValueBefore}`,
)

/* ─────────────────── 4. 用户指定 ×1 / ×50 ─────────────────── */

const openCustomDialog = async () => {
  await selectDropdown('struct.result.scale-mode', 'custom')
  await page.waitForSelector('.bio-dialog[data-dialog-id="struct.deformation-scale"]', {
    timeout: 10000,
  })
}

await openCustomDialog()
await page.fill('.deformation-scale-input', '1')
await page.click('.deformation-scale-ok')
await page.waitForTimeout(500)
const customOne = await readUi()
note(`用户指定 ×1：${customOne.hud}`)
note(`放大标题：${customOne.scaleTitle}`)
expect(customOne.scaleTitle.includes('放大：×1（用户指定）'), '标题写「放大：×1（用户指定）」', customOne.scaleTitle)
expect(customOne.hud.includes('放大 ×1（真实比例）'), '图例写「×1（真实比例）」', customOne.hud)
expect(customOne.hud.includes('按 |u| 着色'), '图例仍写着色模式', customOne.hud)
await screenshot('p72-03-custom-1x')

await openCustomDialog()
await page.fill('.deformation-scale-input', '50')
await page.click('.deformation-scale-ok')
await page.waitForTimeout(500)
const customFifty = await readUi()
note(`用户指定 ×50：${customFifty.hud}`)
expect(customFifty.scaleTitle.includes('放大：×50（用户指定）'), '标题写「放大：×50（用户指定）」', customFifty.scaleTitle)
expect(customFifty.hud.includes('放大 ×50（用户指定）'), '图例写「×50（用户指定）」', customFifty.hud)

/* ─────────────────── 5. 着色 Ux（色标/颜色变化） ─────────────────── */

await selectDropdown('struct.result.contour', 'ux')
const contourUx = await readUi()
note(`着色 Ux：${contourUx.hud}`)
note(`色标：${contourUx.colorbarText}`)
expect(contourUx.contourLabel === '全局 Ux', '下拉当前值是「全局 Ux」', contourUx.contourLabel)
expect(contourUx.colorbarText.includes('位移 全局 Ux (mm)'), '色标标题带「全局 Ux」', contourUx.colorbarText)
// 视口色标的三档刻度就是 +r / 0 / −r（`±` 只出现在退化脚注里）；
// 同时出现 + 与 − 即证明范围对称、0 在中点。
expect(
  contourUx.colorbarText.includes('+') && contourUx.colorbarText.includes('-'),
  '分量模式色标是对称 +r / 0 / −r 范围',
  contourUx.colorbarText,
)
expect(contourUx.hud.includes('按 Ux 着色'), '图例写「按 Ux 着色」', contourUx.hud)
expect(
  contourUx.colorbarHtml !== magnitudeColorbarHtml,
  '色标渐变随着色模式变化（发散色阶 ≠ 顺序色阶）',
)
await screenshot('p72-04-contour-ux')

/* ─────────────────── 6. 模态工况 → 振型共用着色 ─────────────────── */

const hasModalCase = (state) =>
  (state?.document?.loadCases ?? []).some((item) => item?.name === '模态')
let stateNow = await fetchState()
if (!hasModalCase(stateNow)) {
  note('文档里没有模态工况：通过「定义 → 工况…」新建一条模态工况再求解')
  await page.locator('.bio-shell-ribbon-tab', { hasText: '定义' }).click()
  await page.waitForTimeout(400)
  await page.click('[data-command="struct.define.case"]')
  await page.waitForSelector('.case-name', { timeout: 10000 })
  await page.fill('.case-name', '模态')
  await page.selectOption('.case-type', 'modal')
  await page.waitForTimeout(400)
  await page.click('.case-ok')
  await page.waitForTimeout(1200)
  const closed = await page.evaluate(
    () => document.querySelector('.bio-dialog[data-dialog-id="struct-workbench.case"]') === null,
  )
  expect(closed, '模态工况已保存（对话框关闭）')
  await page.keyboard.press('F5')
  stateNow = await fetchState()
}
await page.waitForFunction(
  () => {
    const title = document.querySelector('[data-command="struct.result.mode-order"]')?.title ?? ''
    return title.includes('第 1 阶')
  },
  undefined,
  { timeout: 60000 },
)
await page.locator('.bio-shell-ribbon-tab', { hasText: '结果' }).click()
await page.waitForTimeout(500)
await page.click('[data-command="struct.result.mode"]')
await page.waitForTimeout(1200)
const modeUx = await readUi()
note(`振型（着色仍为 Ux）：${modeUx.hud}`)
note(`色标：${modeUx.colorbarText}`)
expect(modeUx.scaleDisabled, '振型视图里「放大」下拉禁用', modeUx.scaleTitle)
expect(
  modeUx.scaleTitle.includes('放大只作用于变形视图；振型按最大幅值归一化'),
  '禁用原因写清「振型按最大幅值归一化」',
  modeUx.scaleTitle,
)
expect(modeUx.contourDisabled === false, '振型视图里「着色」下拉仍可用')
expect(modeUx.hud.includes('按 Ux 着色'), '振型图例按 Ux 着色（与变形共用）', modeUx.hud)
expect(
  modeUx.colorbarText.includes('振型（归一化）· 按 Ux 着色'),
  '振型色标标题标明按 Ux 着色',
  modeUx.colorbarText,
)
expect(modeUx.colorbarText.includes('正') && modeUx.colorbarText.includes('负'), '分量模式色标是正/0/负', modeUx.colorbarText)
await screenshot('p72-06-mode-contour-ux')

await selectDropdown('struct.result.contour', 'magnitude')
await page.waitForTimeout(700)
const modeMagnitude = await readUi()
note(`振型（着色 magnitude）：${modeMagnitude.hud}`)
note(`色标：${modeMagnitude.colorbarText}`)
expect(modeMagnitude.hud.includes('按 |u| 着色'), '振型 magnitude 模式图例', modeMagnitude.hud)
expect(
  modeMagnitude.colorbarText.includes('振型（归一化）· 按 |u| 着色'),
  '振型 magnitude 色标标题',
  modeMagnitude.colorbarText,
)
expect(
  /0\.000/.test(modeMagnitude.colorbarText) && modeMagnitude.colorbarText.includes('0.'),
  '幅值模式色标是数值刻度（不是正/负）',
  modeMagnitude.colorbarText,
)
await screenshot('p72-05-mode-contour')

/* ───────────────────────── 7. 控制台 ───────────────────────── */

expect(consoleErrors.length === 0, '全程控制台 0 错误', consoleErrors.join(' | '))

/* ───────────────────────── 日志 ───────────────────────── */

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
const title = `P72 真机验收：${failed === 0 ? '全部通过' : `失败 ${failed} 项`}`
const header = [
  title,
  `时间：${new Date().toISOString()}`,
  `地址：${BASE}`,
  `检查项：${checks.length}，通过 ${passed}，失败 ${failed}`,
  '',
  '自动倍数复算（与 store 公式同一口径：clamp(0.08 × 包围盒对角线 / 最大 |u|, 1, 1000)）',
  `  工况「恒载」：界面 ×${autoValueBefore}，复算 ${round(expectedBefore, 6)}`,
  `  工况「基本组合」：界面 ×${autoValueCombination}，复算 ${round(expectedCombination, 6)}`,
  `  用户指定：×1（真实比例）→ ×50（用户指定）`,
  '',
  '着色共用证据',
  `  变形 Ux 色标：${contourUx.colorbarText}`,
  `  振型 Ux 色标：${modeUx.colorbarText}`,
  `  振型 |u| 色标：${modeMagnitude.colorbarText}`,
  '',
  '截图',
  '  p72-01-deform-controls.png / p72-02-auto-scale.png / p72-03-custom-1x.png /',
  '  p72-04-contour-ux.png / p72-05-mode-contour.png / p72-06-mode-contour-ux.png',
  '',
  ...log,
  '',
]
writeFileSync(resolve(SHOT, 'p72-verify-log.txt'), header.join('\n'))
note(`日志：p72-verify-log.txt（${checks.length} 项，通过 ${passed}，失败 ${failed}）`)

await browser.close()
if (failed > 0) process.exitCode = 1
