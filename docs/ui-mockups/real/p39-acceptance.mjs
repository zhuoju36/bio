/**
 * 连接（Link）界面验收截图脚本（feat-link-ui）。
 *
 * 用法：先起演示服务（**全新进程**，文档里不能已有 Link；撤销点也只在本次
 * 会话内有效），再运行本脚本：
 *
 *   cd <repo>
 *   PORT=5299 FEMRS_MODULE=<femrs>/crates/fem-wasm/pkg/femrs.js node examples/bio-demo-web/server.ts
 *   node docs/ui-mockups/real/p39-acceptance.mjs
 *
 * ## 为什么要先标定屏幕 → 工作平面
 *
 * 「连接」是**3D 点画**：真实用户看着画布点节点。Playwright 没有相机矩阵，
 * 但画布左下角有 `.bio-vcursor` 落点读数（吸附前的世界坐标，mm）。脚本在
 * 画布上取 4 个点、读出对应的世界坐标，拟合屏幕→z=0 平面的单应矩阵，再反解
 * "世界坐标 → 屏幕像素"。因此两次点击走的是真实 pointer 事件与吸附逻辑，
 * 不是直接调 API。
 *
 * ## 覆盖的 7 条
 *
 * 1. 点「连接」→ HUD → 两次点击 → 刚度对话框（端点坐标正确）；
 * 2. UZ=1e6 → 确定 → 模型树「约束」组出现该 Link、属性面板显示刚度；
 * 3. 悬空端点（节点 + 网格点）→ 提示条/属性面板出现 link-dangling-endpoint 原文；
 * 4. 树上点该 Link → 对话框预填 → UZ=2e6 → 保存 → 属性面板更新；
 * 5. 删除该 Link → 树条目消失、Ctrl+Z 恢复；
 * 6. 切英文 → 命令标题与对话框按钮/字段变英文（单位符号不变）；
 * 7. 控制台 0 错误。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5299/'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const fail = (message) => {
  throw new Error(message)
}
const expect = (condition, message) => {
  if (!condition) fail(`断言失败：${message}`)
}

/** 4×4 线性方程组（高斯-约当消元）；单应矩阵只有 8 个未知量。 */
function solveLinear(matrix, vector) {
  const size = matrix.length
  const work = matrix.map((row, index) => [...row, vector[index]])
  for (let column = 0; column < size; column += 1) {
    let pivot = column
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(work[row][column]) > Math.abs(work[pivot][column])) pivot = row
    }
    ;[work[column], work[pivot]] = [work[pivot], work[column]]
    const divisor = work[column][column]
    if (Math.abs(divisor) < 1e-12) throw new Error('标定点退化：无法拟合单应矩阵')
    for (let cell = column; cell <= size; cell += 1) work[column][cell] /= divisor
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue
      const factor = work[row][column]
      for (let cell = column; cell <= size; cell += 1) {
        work[row][cell] -= factor * work[column][cell]
      }
    }
  }
  return work.map((row) => row[size])
}

function homography(screenPoints, worldPoints) {
  const A = []
  const b = []
  for (let index = 0; index < 4; index += 1) {
    const [u, v] = screenPoints[index]
    const [x, y] = worldPoints[index]
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x])
    b.push(x)
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y])
    b.push(y)
  }
  const h = solveLinear(A, b)
  return [
    [h[0], h[1], h[2]],
    [h[3], h[4], h[5]],
    [h[6], h[7], 1],
  ]
}

function invert3(matrix) {
  const [[a, b, c], [d, e, f], [g, h, i]] = matrix
  const A = e * i - f * h
  const B = -(d * i - f * g)
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  return [
    [A / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [C / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ]
}

function apply3(matrix, vector) {
  return matrix.map((row) => row[0] * vector[0] + row[1] * vector[1] + row[2] * vector[2])
}

/** 世界 (x,y)（米）→ 画布像素。 */
function screenFor(inverse, x, y) {
  const projected = apply3(inverse, [x, y, 1])
  return [projected[0] / projected[2], projected[1] / projected[2]]
}

/** `.bio-vcursor` 文本 → 世界坐标（mm 读数，转米）。 */
function parseReadout(text) {
  const numbers = text.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
  return { x: numbers[0] / 1000, y: numbers[1] / 1000 }
}

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))
page.on('dialog', (dialog) => {
  note(`  浏览器确认框：${dialog.message()}`)
  dialog.accept()
})

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}
const state = () => page.evaluate(async () => (await fetch('/api/struct/state')).json())
const promptText = () => page.locator('.bio-vprompt').innerText()
const wait = (ms) => page.waitForTimeout(ms)

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await wait(3500)
// 默认左栏 248px 放不下"连接 #12 · 名称 + 两端坐标 + 刚度摘要 + 删除"，
// 用户可拖宽；验收截图用 420px 展示条目的完整副标题（仍是真实 UI 状态）。
await page.evaluate(() => {
  const shell = document.querySelector('.bio-shell')
  if (shell) {
    shell.style.setProperty('--bio-left-width', '420px')
    shell.style.setProperty('--bio-right-width', '340px')
  }
})
await wait(400)

// ── 标定：屏幕 → 工作平面（z = 0） ───────────────────────────────
//
// 必须在**进入连接工具之后**标定：切换选项卡 / 启动绘制会让视口重排与相机
// 稳定下来，提前标定的单应矩阵会差出半米（实测点击落到网格点而不是节点）。
let inverse = null
const calibrate = async () => {
  const canvas = await page.locator('canvas').first().boundingBox()
  expect(canvas !== null, '应找得到结构视口画布')
  const fractions = [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.75, 0.75],
    [0.25, 0.75],
  ]
  const screenPoints = []
  const worldPoints = []
  for (const [fx, fy] of fractions) {
    const x = canvas.x + canvas.width * fx
    const y = canvas.y + canvas.height * fy
    await page.mouse.move(x, y)
    await wait(120)
    const readout = parseReadout(await page.locator('.bio-vcursor').innerText())
    screenPoints.push([x, y])
    worldPoints.push([readout.x, readout.y])
  }
  inverse = invert3(homography(screenPoints, worldPoints))
  note(
    '标定点（屏幕 → 世界，米）：' +
      worldPoints.map((point) => `(${point[0].toFixed(2)}, ${point[1].toFixed(2)})`).join(' '),
  )
}
const at = (x, y) => screenFor(inverse, x, y)
const clickWorld = async (x, y) => {
  const [px, py] = at(x, y)
  await page.mouse.click(px, py)
  await wait(250)
}

// ── ① 命令 → HUD → 两次点击 → 刚度对话框 ─────────────────────────
await page.getByText('建模', { exact: true }).first().click()
await wait(300)
await page.getByRole('button', { name: '连接', exact: true }).first().click()
await wait(500)
await calibrate()
const hud = await promptText()
note(`① HUD：${JSON.stringify(hud)}`)
expect(hud.includes('点取连接端点 1'), 'HUD 应提示点取连接端点 1')
expect(hud.includes('吸附：节点 > 构件端点 > 网格'), 'HUD 应显示吸附优先级')
expect(hud.includes('✓') || (await page.getByRole('button', { name: '✓ 绘制中', exact: true }).count()) > 0, '按钮标题应变成 ✓ 绘制中')

await clickWorld(0, 0)
const hud2 = await promptText()
expect(hud2.includes('点取连接端点 2'), '第一次点击后应提示点取端点 2')
await clickWorld(6, 0)
await wait(400)
expect(await page.locator('.bio-link-dialog').isVisible(), '第二次点击后应弹出刚度对话框')
const dialogText = await page.locator('.bio-link-dialog').innerText()
note('① 对话框：' + dialogText.replace(/\n/g, ' | '))
for (const expected of [
  '连接 #新建',
  '端点 1：节点 #1 (0.000, 0.000, 0.000)',
  '端点 2：节点 #5 (6.000, 0.000, 0.000)',
  '名称（可选）',
  '平动刚度',
  '转动刚度',
  '0 = 该方向不连接；全 0 不能保存',
]) {
  expect(dialogText.includes(expected), `对话框应包含「${expected}」`)
}
for (const unit of ['N/m', 'N·m/rad']) {
  expect(dialogText.includes(unit), `对话框单位 ${unit} 不应被翻译/改写`)
}
await screenshot('p39-01-link-dialog.png')

// ── ② 填 UZ=1e6 → 确定 → 树 + 属性面板 ──────────────────────────
await page.locator('.bio-link-k-uz').fill('1000000')
await page.locator('.bio-link-name').fill('端部弹簧')
await page.getByRole('button', { name: '确定', exact: true }).first().click()
await wait(900)
note(`② 创建后提示：${JSON.stringify(await promptText())}`)
let snapshot = await state()
const created = snapshot.document?.links?.find((link) => link.id === 12)
expect(created !== undefined, '文档里应出现 id=12 的 Link')
expect(created.positions[0][0] === 0 && created.positions[1][0] === 6, 'Link 端点坐标应保持点选值')
expect(created.stiffness[2] === 1000000, 'UZ 刚度应为 1e6')
expect(created.name === '端部弹簧', '名称应保存')
expect((await page.getByRole('button', { name: '连接', exact: true }).count()) > 0, '创建成功后应退出绘制态')

const constraints = page.locator('[data-group-header="constraints"]')
await constraints.first().click()
await wait(500)
const treeText = await page.locator('.bio-model-tree').innerText()
note('② 树：' + treeText.split('\n').filter((line) => line.trim() !== '').slice(0, 30).join(' / '))
expect(treeText.includes('连接 #12 · 端部弹簧'), '约束组应出现该 Link')
expect(treeText.includes('k3=1e6 N/m'), '树副标题应显示非零刚度摘要')
const propertiesText = await page.locator('.bio-properties').innerText()
note('② 属性面板：' + propertiesText.replace(/\n/g, ' | ').slice(0, 500))
expect(propertiesText.includes('连接 #12'), '属性面板应显示选中的连接')
expect(propertiesText.includes('1e6 N/m'), '属性面板应显示 UZ=1e6 N/m')
expect(propertiesText.includes('不连接'), '属性面板 0 刚度应显示为「不连接」')
await screenshot('p39-02-link-created.png')

// ── ④ 树上点击 → 预填 → 改 UZ=2e6 → 保存 ─────────────────────────
const firstLinkRow = page.locator('[data-item-kind="link"]').first()
await firstLinkRow.click()
await wait(500)
expect(await page.locator('.bio-link-dialog').isVisible(), '点击树上的 Link 应打开刚度对话框')
expect(await page.locator('.bio-link-dialog').innerText().then((text) => text.includes('连接 #12')), '编辑模式标题应带编号')
const prefilled = await page.locator('.bio-link-k-uz').inputValue()
note(`④ 预填 UZ=${prefilled}`)
expect(prefilled === '1000000', '编辑模式应预填原刚度')
await page.locator('.bio-link-k-uz').fill('2000000')
await page.getByRole('button', { name: '确定', exact: true }).first().click()
await wait(1200)
snapshot = await state()
const edited = snapshot.document?.links?.find((link) => link.id === 12)
expect(edited?.stiffness?.[2] === 2000000, '保存后 UZ 应更新为 2e6')
const editedProperties = await page.locator('.bio-properties').innerText()
note('④ 属性面板：' + editedProperties.replace(/\n/g, ' | ').slice(0, 400))
expect(editedProperties.includes('2e6 N/m'), '属性面板应更新为 2e6 N/m')
await screenshot('p39-04-link-edited.png')

// ── ⑤ 删除 → 树条目消失 → Ctrl+Z 恢复 ───────────────────────────
const beforeDelete = await page.locator('[data-item-kind="link"]').count()
expect(beforeDelete === 1, '删除前约束组应有 1 条 Link（此时还没建悬空端点那条）')
const rowFor12 = page.locator('[data-item-kind="link"]').first()
await rowFor12.locator('[data-action="delete-link"]').click()
await wait(1800)
const afterDeleteText = await page.locator('.bio-model-tree').innerText()
note(`⑤ 删除后树：${JSON.stringify(afterDeleteText.match(/约束[\s\S]{0,160}/)?.[0] ?? '')}`)
expect((await page.locator('[data-item-kind="link"]').count()) === 0, '删除后约束组不应再有 Link')
expect(!afterDeleteText.includes('连接 #12'), '树里不应再有 #12')
await screenshot('p39-05a-link-deleted.png')

await page.keyboard.press('Control+z')
await wait(2800)
const restoredText = await page.locator('.bio-model-tree').innerText()
note(`⑤ 撤销后树：${JSON.stringify(restoredText.match(/约束[\s\S]{0,200}/)?.[0] ?? '')}`)
expect(restoredText.includes('连接 #12'), 'Ctrl+Z 后 Link #12 应恢复')
snapshot = await state()
expect(snapshot.document?.links?.some((link) => link.id === 12), '撤销后文档里应有 #12')
await screenshot('p39-05b-link-restored.png')

// ── ③ 悬空端点：节点 + 网格点 ────────────────────────────────────
await page.getByRole('button', { name: '连接', exact: true }).first().click()
await wait(500)
await calibrate()
await clickWorld(0, 0)
await clickWorld(3, 1)
await wait(400)
const danglingDialog = await page.locator('.bio-link-dialog').innerText()
note('③ 悬空端点对话框：' + danglingDialog.replace(/\n/g, ' | ').slice(0, 300))
expect(danglingDialog.includes('(3.000, 1.000, 0.000)'), '端点 2 应为网格点 (3,1,0)')
await page.locator('.bio-link-k-uz').fill('1000000')
await page.getByRole('button', { name: '确定', exact: true }).first().click()
await wait(1200)
const danglingPrompt = await promptText()
note('③ 提示条：' + JSON.stringify(danglingPrompt))
expect(danglingPrompt.includes('link-dangling-endpoint'), '提示条应显示 link-dangling-endpoint 诊断码')
expect(danglingPrompt.includes('MATRIX_SINGULAR'), '提示条应显示原文（会奇异）')
const warning = page.locator('.bio-properties-warning').first()
expect(await warning.count() > 0, '属性面板应出现警示行')
const warningText = await warning.innerText()
note('③ 属性面板警示：' + JSON.stringify(warningText))
expect(warningText.includes('link-dangling-endpoint'), '属性面板警示应含诊断码')
expect(warningText.includes('MATRIX_SINGULAR'), '属性面板警示应含原文')
await screenshot('p39-03-dangling-warning.png')

// ── ⑥ 切英文 → 命令/对话框英文，单位不变 ────────────────────────
await page.locator('button[title="设置"]').click()
await wait(400)
await page.getByText('界面语言', { exact: true }).first().click()
await wait(300)
await page.locator('#bio-settings-locale').selectOption('en-US')
await wait(800)
await page.locator('.bio-settings-close').click()
await wait(400)
expect((await page.locator('.bio-shell-ribbon-tab').allInnerTexts()).includes('Model'), '选项卡应切换为英文')
await page.getByText('Model', { exact: true }).first().click()
await wait(300)
const linkButtonEn = page.getByRole('button', { name: 'Link', exact: true }).first()
expect(await linkButtonEn.count() > 0, '命令标题应变成 Link')
await linkButtonEn.click()
await wait(500)
await calibrate()
const hudEn = await promptText()
note('⑥ 英文 HUD：' + JSON.stringify(hudEn))
expect(hudEn.includes('Pick link endpoint 1'), '英文 HUD 应使用英文')
await clickWorld(0, 0)
await clickWorld(6, 0)
await wait(400)
const dialogEn = await page.locator('.bio-link-dialog').innerText()
note('⑥ 英文对话框：' + dialogEn.replace(/\n/g, ' | ').slice(0, 500))
for (const expected of ['Link #new', 'Endpoint 1', 'Name (optional)', 'Translation stiffness', 'Rotation stiffness', 'Cancel', 'OK']) {
  expect(dialogEn.includes(expected), `英文对话框应包含「${expected}」`)
}
expect(dialogEn.includes('N/m') && dialogEn.includes('N·m/rad'), '单位符号不应被翻译')
expect(dialogEn.includes('UX') && dialogEn.includes('RX'), '自由度符号不应被翻译')
const treeEn = await page.locator('.bio-model-tree').innerText()
expect(treeEn.includes('Link #12'), '面板应随语言切换重画（Link #12）')
await screenshot('p39-06-en-dialog.png')

// 收尾：关掉对话框、恢复中文（截图已留证）
await page.keyboard.press('Escape')
await wait(300)
await page.locator('button[title="Settings"]').click().catch(async () => {
  await page.locator('button[title="设置"]').click()
})
await wait(300)
await page.getByText('Language', { exact: true }).first().click().catch(() => {})
await wait(300)
await page.locator('#bio-settings-locale').selectOption('zh-CN').catch(() => {})
await wait(400)

// ── ⑦ 控制台 ─────────────────────────────────────────────────────
note(`⑦ 控制台错误数：${consoleErrors.length}`)
if (consoleErrors.length > 0) {
  for (const message of consoleErrors) note(`  ✖ ${message}`)
}
writeFileSync(resolve(SHOT, 'p39-console-errors.txt'), JSON.stringify(consoleErrors, null, 2) + '\n')
writeFileSync(resolve(SHOT, 'p39-verify-log.txt'), log.join('\n') + '\n')
expect(consoleErrors.length === 0, `控制台应有 0 错误，实际 ${consoleErrors.length}`)

await browser.close()
console.log('p39 验收完成')
