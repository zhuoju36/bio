/**
 * 3D 窗口/交叉框选 + Rhino 鼠标方案 的**真实浏览器**验收截图脚本
 * （feat-box-select / p36）。
 *
 * 用法：先起演示服务（本分支代码，5299），再
 *   node docs/ui-mockups/real/p36-acceptance.mjs
 *
 * 本机没有系统 Chrome，Chromium 来自 Playwright 的缓存（显式 executablePath）。
 * 全程只做**真实 UI 操作**（鼠标拖拽/点击、功能区、设置下拉），不直接改
 * store 或文档；断言读的是画布 HUD 与三个面板的可见文本。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5299/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(String(e)))

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}

/** 画布 HUD（左上角图例/选择状态）：按位置找，不依赖子节点顺序。 */
const hudText = () =>
  page.evaluate(() => {
    const vp = document.querySelector('.bio-viewport')
    if (!vp) return ''
    const element = [...vp.children].find(
      (child) =>
        child.tagName === 'DIV' &&
        child.style.left === '12px' &&
        child.style.top === '10px',
    )
    return element?.textContent ?? ''
  })

const rightPanelText = () => page.locator('.bio-slot-right').innerText().catch(() => '')
const leftPanelText = () => page.locator('.bio-slot-left').innerText().catch(() => '')
const bottomPanelText = () => page.locator('.bio-slot-bottom').innerText().catch(() => '')

const assert = (condition, message) => {
  if (!condition) throw new Error(`验收失败：${message}`)
}

/** 断言 HUD 里同时出现某段文字（通常是选择回执或"已选 N"）。 */
async function expectHud(substring, label) {
  const text = await hudText()
  assert(text.includes(substring), `${label}：HUD 未出现「${substring}」，实际「${text}」`)
  note(`  ✓ ${label}：${substring}`)
  return text
}

const screenshot = async (name, options = {}) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

const viewportShot = () => page.locator('.bio-viewport').screenshot()
const menuDisplay = () =>
  page.evaluate(() => {
    // p50 起菜单项按当前选择动态生成：用稳定的 data-role 定位，断言动作 id
    // 而不是一串固定文字（选中板时本来就不该有「删除构件」）。
    const menu = document.querySelector('.bio-vcontext-menu')
    if (menu === null) return null
    return {
      display: getComputedStyle(menu).display,
      text: menu.textContent,
      actions: [...menu.children].map((child) => child.dataset.action),
    }
  })

/** 鼠标拖拽（含修饰键）；右键拖拽由 OrbitControls 消费。 */
async function drag(x0, y0, x1, y1, { button = 'left', mods = [] } = {}) {
  for (const key of mods) await page.keyboard.down(key)
  await page.mouse.move(x0, y0)
  await page.mouse.down({ button })
  for (let index = 1; index <= 12; index += 1) {
    await page.mouse.move(x0 + ((x1 - x0) * index) / 12, y0 + ((y1 - y0) * index) / 12)
    await page.waitForTimeout(16)
  }
  await page.mouse.up({ button })
  for (const key of mods) await page.keyboard.up(key)
  await page.waitForTimeout(250)
}

/** 点空白 = 清空选择；点完等相机/状态稳定。 */
async function clearSelection() {
  await page.mouse.click(330, 720)
  await page.waitForTimeout(400)
}

/** 设置里的「鼠标习惯」下拉。 */
async function setPointerProfile(profile) {
  await page.evaluate(() => globalThis.bioDemo.shell.openSettings('bio.display'))
  await page.waitForTimeout(500)
  const select = page
    .locator('label.bio-config-field')
    .filter({ hasText: '鼠标习惯' })
    .locator('select')
  await select.selectOption(profile)
  await page.waitForTimeout(300)
  const value = await select.inputValue()
  await page.evaluate(() => globalThis.bioDemo.shell.closeSettings())
  await page.waitForTimeout(400)
  return value
}

// ── 打开演示并等模型就绪 ────────────────────────────────────
await page.goto(BASE, { waitUntil: 'domcontentloaded' })
await page.waitForFunction(
  () => {
    const vp = document.querySelector('.bio-viewport')
    const hud =
      vp &&
      [...vp.children].find(
        (child) =>
          child.tagName === 'DIV' && child.style.left === '12px' && child.style.top === '10px',
      )
    return hud && hud.textContent.includes('原始构架')
  },
  { timeout: 30000 },
)
// 相机首次 fit 与求解结果可能晚到一拍：等画面稳定再开始坐标相关的操作。
await page.waitForTimeout(2500)
note(`HUD 初始：${await hudText()}`)
note(`画布矩形：${JSON.stringify(await page.locator('canvas').boundingBox())}`)

// ═══ 验收 1：左→右拖出窗口选择，HUD/三面板都反映 ═════════════
note('\n① 窗口选择（左→右）：框住梁 #2 与它的两个端点')
// 手动拖：中途截一张（矩形 + 「窗口选择」标签），抬起后再截一张（HUD 回执）。
await page.mouse.move(560, 220)
await page.mouse.down({ button: 'left' })
for (let index = 1; index <= 10; index += 1) {
  await page.mouse.move(560 + (270 * index) / 10, 220 + (130 * index) / 10)
  await page.waitForTimeout(18)
}
await screenshot('p36-01a-window-drag.png')
await page.mouse.up({ button: 'left' })
await page.waitForTimeout(300)
const hudWindow = await expectHud('窗口选择 · 选中 1 个构件 / 2 个节点', '窗口选择回执')
await screenshot('p36-01b-window-selected.png')
const right1 = await rightPanelText()
const left1 = await leftPanelText()
const bottom1 = await bottomPanelText()
assert(right1.includes('已选 1 个构件（2 个节点）'), '属性面板未显示多选摘要')
assert(right1.includes('共同截面'), '属性面板未给出共同截面')
assert(left1.includes('已选 1 根构件 / 2 个节点'), '模型树摘要未显示多选规模')
assert(bottom1.includes('已选 1 根构件 / 2 个节点'), '构件表 note 未显示多选规模')
note(`  属性面板：已选 1 个构件（2 个节点） + 共同截面`)
note(`  模型树摘要：已选 1 根构件 / 2 个节点`)
note(`  构件表 note：已选 1 根构件 / 2 个节点`)

// ═══ 验收 2：窗口不选部分跨越的构件，交叉会选 ═══════════════
note('\n② 同一矩形：窗口（左→右）vs 交叉（右→左）——部分跨越的梁 #3/#4')
await clearSelection()
await drag(900, 330, 990, 380)
const hudWindowPartial = await expectHud(
  '窗口选择 · 选中 0 个构件 / 1 个节点',
  '窗口不选部分跨越的构件',
)
await screenshot('p36-02a-window-partial.png')

await clearSelection()
await drag(990, 380, 900, 330)
const hudCrossing = await expectHud(
  '交叉选择 · 选中 2 个构件 / 1 个节点',
  '交叉会选择碰到的构件',
)
await screenshot('p36-02b-crossing-partial.png')

// ═══ 验收 3：Shift 追加；Ctrl 点击切换单项 ═══════════════════
note('\n③ Shift + 框选追加节点；Ctrl + 点击切换梁 #3')
await clearSelection()
await drag(560, 220, 830, 350)
await expectHud('窗口选择 · 选中 1 个构件 / 2 个节点', '先单选梁 #2')
await drag(890, 610, 980, 710, { mods: ['Shift'] })
await expectHud('已选 1 个构件 / 3 个节点', 'Shift 框选追加节点')
await screenshot('p36-03a-shift-add.png')

await page.keyboard.down('Control')
await page.mouse.click(820, 323)
await page.keyboard.up('Control')
await page.waitForTimeout(300)
await expectHud('已选 2 个构件 / 3 个节点', 'Ctrl 点击加入梁 #3')
await screenshot('p36-03b-ctrl-toggle.png')

await page.keyboard.down('Control')
await page.mouse.click(820, 323)
await page.keyboard.up('Control')
await page.waitForTimeout(300)
const hudToggledBack = await expectHud('已选 1 个构件 / 3 个节点', 'Ctrl 再点移除梁 #3')

// ═══ 验收 4：右键拖旋转 / Shift 平移 / Ctrl 缩放 ═════════════
note('\n④ 右键拖：旋转；Shift 平移；Ctrl 缩放（dolly）')
await clearSelection()
const rotateBefore = await viewportShot()
await screenshot('p36-04a-rotate-before.png')
await drag(800, 600, 900, 640, { button: 'right' })
const rotateAfter = await viewportShot()
assert(!rotateBefore.equals(rotateAfter), '右键拖没有改变画面（旋转未生效）')
assert((await menuDisplay())?.display === 'none', '右键拖之后弹出了上下文菜单')
await screenshot('p36-04b-rotate-after.png')
note('  ✓ 右键拖后画面像素已变化，且没有弹出菜单')

const panBefore = await viewportShot()
await drag(800, 600, 880, 660, { button: 'right', mods: ['Shift'] })
const panAfter = await viewportShot()
assert(!panBefore.equals(panAfter), 'Shift+右键拖没有改变画面（平移未生效）')
await screenshot('p36-04c-shift-pan.png')
note('  ✓ Shift+右键拖后画面像素已变化')

const dollyBefore = await viewportShot()
await drag(800, 600, 800, 480, { button: 'right', mods: ['Control'] })
const dollyAfter = await viewportShot()
assert(!dollyBefore.equals(dollyAfter), 'Ctrl+右键拖没有改变画面（dolly 未生效）')
await screenshot('p36-04d-ctrl-dolly.png')
note('  ✓ Ctrl+右键拖后画面像素已变化（dolly）')

// ═══ 验收 5：右键点击（不拖）→ 上下文菜单 ═══════════════════
note('\n⑤ 右键点击（不拖）弹上下文菜单')
await page.mouse.click(760, 560, { button: 'right' })
await page.waitForTimeout(300)
const menu = await menuDisplay()
assert(menu !== null && menu.display === 'block', '右键点击后上下文菜单未出现')
assert(menu.actions.includes('delete-members'), '上下文菜单缺少「删除构件」动作')
await screenshot('p36-05-context-menu.png')
note(`  ✓ 菜单可见：${menu.text}`)

// ═══ 验收 6：切到 sap —— 左键拖恢复旋转、框选关闭 ═══════════
note('\n⑥ 设置切到 sap profile')
await clearSelection()
const hudBeforeSap = await hudText()
assert(!hudBeforeSap.includes('已选'), 'sap 测试前选择未清空')
const sapValue = await setPointerProfile('sap')
assert(sapValue === 'sap', `设置下拉未切到 sap（实际 ${sapValue}）`)
const sapBefore = await viewportShot()
await drag(800, 600, 900, 640)
const sapAfter = await viewportShot()
assert(!sapBefore.equals(sapAfter), 'sap 下左键拖没有旋转')
const hudSap = await hudText()
assert(!hudSap.includes('已选'), 'sap 下左键拖产生了选择（应只有相机旋转）')
const boxDisplaySap = await page.evaluate(
  () => getComputedStyle(document.querySelector('.bio-vbox-select')).display,
)
assert(boxDisplaySap === 'none', 'sap 下左键拖仍出现框选矩形')
await screenshot('p36-06-sap-drag-rotate.png')
note('  ✓ sap：左键拖旋转生效，没有产生选择，框选矩形未出现')

// ═══ 验收 7：切回 rhino，绘制态左键仍是点画 ═════════════════
note('\n⑦ 绘制态（3D 点画）左键不抢框选')
const rhinoValue = await setPointerProfile('rhino')
assert(rhinoValue === 'rhino', '设置下拉未切回 rhino')
await clearSelection()
assert(!(await hudText()).includes('已选'), '绘制测试前选择未清空')
await page.getByText('建模', { exact: true }).first().click()
await page.waitForTimeout(400)
await page.getByRole('button', { name: '构件', exact: true }).click()
await page.waitForTimeout(500)
const promptAfterEnter = await page.evaluate(
  () => document.querySelector('.bio-vprompt')?.textContent ?? '',
)
assert(promptAfterEnter.includes('点取构件起点'), '进入绘制态后没有起点提示')
await page.mouse.click(600, 450)
await page.waitForTimeout(500)
const promptAfterClick = await page.evaluate(
  () => document.querySelector('.bio-vprompt')?.textContent ?? '',
)
assert(promptAfterClick.includes('点取构件终点'), '绘制态左键没有完成"起点"步骤')
const hudDraw = await hudText()
assert(!hudDraw.includes('已选'), '绘制态左键改动了选择')
const boxDisplayDraw = await page.evaluate(
  () => getComputedStyle(document.querySelector('.bio-vbox-select')).display,
)
assert(boxDisplayDraw === 'none', '绘制态左键仍出现框选矩形')
await screenshot('p36-07-draw-mode.png')
note(`  ✓ 绘制态：${promptAfterClick.replace(/\s+/g, ' ').trim()}`)
note('  ✓ 绘制态左键仍是点画（没有产生选择、无框选矩形）')
await page.keyboard.press('Escape')
await page.waitForTimeout(250)
await page.keyboard.press('Escape')
await page.waitForTimeout(250)

// ═══ 验收 8：控制台 0 错误 ═════════════════════════════════
note('\n⑧ 控制台错误')
writeFileSync(resolve(SHOT, 'p36-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 2)}\n`)
assert(consoleErrors.length === 0, `控制台有 ${consoleErrors.length} 条错误`)
note('  ✓ 控制台 0 错误')

// ── 落盘验证日志 ───────────────────────────────────────────
writeFileSync(
  resolve(SHOT, 'p36-verify-log.txt'),
  [
    'feat-box-select 验收日志（Playwright + 真实 Chromium，页面 UI 操作）',
    '',
    `窗口选择回执：${hudWindow}`,
    `窗口（部分跨越）：${hudWindowPartial}`,
    `交叉（部分跨越）：${hudCrossing}`,
    `Ctrl 再点后：${hudToggledBack}`,
    `sap 左键拖后：${hudSap}`,
    `绘制态提示：${promptAfterClick.replace(/\s+/g, ' ').trim()}`,
    '',
    '右键拖：rotate / Shift-pan / Ctrl-dolly 三次画面像素均改变，且未弹菜单。',
    '右键点击（不拖）：菜单可见，含「删除构件」。',
    '控制台错误：0',
    '',
    ...log,
    '',
  ].join('\n'),
)
note(`\n验证日志：${resolve(SHOT, 'p36-verify-log.txt')}`)

await browser.close()
if (consoleErrors.length > 0) process.exitCode = 1
