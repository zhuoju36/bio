/**
 * P54 验收：模型锁定 / 解锁（会话级、客户端层）。
 *
 * 用法：先在 5195 起演示服务（本 worktree 代码），再
 *   node docs/ui-mockups/real/p54-acceptance.mjs
 *
 * 覆盖：
 *  ① 锁定 → 状态栏持久提示 + 按钮变「解锁模型」；
 *  ② 锁定时点「构件」/「节点」绘制入口、按 Delete 删除构件 → 有可读提示、
 *     **零写请求**、文档不变；
 *  ③ 锁定时仍可选中构件、切内力/变形视图、求解（不改文档）；
 *  ④ 解锁 → 删除/撤销恢复；实际用「构件」工具画出第五根构件；
 *  ⑤ 截图 + 控制台 0 错误。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5195/'
const verifyLog = []

const log = (line) => {
  verifyLog.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  log(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}

/* ── 标定：屏幕 ↔ 工作平面（z = 0），抄自 P39 的同名实现 ── */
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
function screenFor(inverse, x, y) {
  const projected = apply3(inverse, [x, y, 1])
  return [projected[0] / projected[2], projected[1] / projected[2]]
}
function parseReadout(text) {
  const numbers = text.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
  return { x: numbers[0] / 1000, y: numbers[1] / 1000 }
}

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
const writeRequests = []
page.on('request', (request) => {
  const url = new URL(request.url())
  if (request.method() !== 'POST') return
  if (!url.pathname.startsWith('/api/struct/')) return
  // 只读计算类 POST 不算写请求。
  if (url.pathname.includes('preview') || url.pathname.endsWith('/validate')) return
  writeRequests.push({ path: url.pathname, body: request.postData() })
})

const wait = (ms) => page.waitForTimeout(ms)
const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  log(`SHOT ${name}`)
}
const state = () => page.evaluate(async () => (await fetch('/api/struct/state')).json())
const memberCount = async () => {
  const payload = await state()
  return Array.isArray(payload?.document?.members) ? payload.document.members.length : -1
}
const statusText = () => page.locator('.bio-status-text').innerText()
const toastText = async () => {
  const toast = page.locator('.bio-vtoast')
  if ((await toast.count()) === 0) return ''
  return (await toast.first().innerText()).trim()
}
const promptText = async () => {
  const prompt = page.locator('.bio-vprompt')
  if ((await prompt.count()) === 0) return ''
  return (await prompt.first().innerText()).trim()
}
const toolTitle = async (commandId) =>
  (await page.locator(`[data-command="${commandId}"]`).first().innerText()).trim()

const tab = async (name) => {
  await page.getByText(name, { exact: true }).first().click()
  await wait(250)
}
const command = async (id) => {
  const button = page.locator(`[data-command="${id}"]`).first()
  await button.click()
  await wait(300)
}
const selectTreeMember = async (id) => {
  await page.locator(`.bio-slot-left .bio-tree-row[data-item-kind="member"][data-item-id="${id}"]`).click()
  await wait(250)
}

/* ── 打开页面 ── */
await page.goto(BASE, { waitUntil: 'load', timeout: 60_000 })
await wait(3500)
const initialMembers = await memberCount()
expect(initialMembers === 4, '默认工作区门式刚架 4 根构件', String(initialMembers))
expect(consoleErrors.length === 0, '首屏无控制台错误')
const writesBeforeLock = writeRequests.length
log(`初始写请求数：${writesBeforeLock}`)

/* ── ① 锁定 ── */
await tab('建模')
expect((await page.locator('[data-command="struct.model.toggle-lock"]').count()) === 1, '「模型」页有锁定命令')
expect((await toolTitle('struct.model.toggle-lock')).includes('锁定模型'), '锁定前按钮标题是「锁定模型」')
await command('struct.model.toggle-lock')
await wait(300)
const statusLocked = await statusText()
expect(statusLocked.includes('模型已锁定'), '锁定后状态栏给出持久提示', statusLocked)
expect((await toolTitle('struct.model.toggle-lock')).includes('解锁模型'), '锁定后按钮变「解锁模型」')
expect(writeRequests.length === writesBeforeLock, '切换锁本身不发出写请求')
await screenshot('p54-01-locked.png')

/* ── ② 锁定时绘制 / 删除被拦：零写请求 ── */
const beforeBlocked = writeRequests.length
await command('struct.model.member')
const drawToast = `${await promptText()}\n${await toastText()}`
expect(drawToast.includes('模型已锁定'), '锁定时点「构件」有可锁定提示', drawToast.replaceAll('\n', ' | '))
expect(drawToast.includes('解锁'), '提示写明解锁路径')
expect(!(await toolTitle('struct.model.member')).includes('✓'), '锁定时不进入绘制态')
await screenshot('p54-02-blocked-toast.png')
await command('struct.model.node')
expect(!(await toolTitle('struct.model.node')).includes('✓'), '锁定时不进入节点绘制态')

await selectTreeMember(2)
const selectedClass = await page
  .locator('.bio-slot-left .bio-tree-row[data-item-kind="member"][data-item-id="2"]')
  .getAttribute('class')
expect((selectedClass ?? '').includes('is-selected'), '锁定时仍能选择构件（模型树）', selectedClass ?? '')
await page.keyboard.press('Delete')
await wait(700)
expect((await memberCount()) === 4, '锁定时 Delete 不删构件')
const deleteToast = `${await promptText()}\n${await toastText()}`
expect(deleteToast.includes('模型已锁定'), '锁定时删除有可读提示', deleteToast.replaceAll('\n', ' | '))
expect(writeRequests.length === beforeBlocked, '锁定期间绘制/删除入口零写请求', `新增 ${writeRequests.length - beforeBlocked} 条`)

/* ── ③ 锁定时查看 / 选择 / 结果 / 求解照常 ── */
const beforeReadOnly = writeRequests.length
await tab('结果')
await command('struct.result.moment-mz')
expect((await toolTitle('struct.result.moment-mz')).includes('✓'), '锁定时仍能切到弯矩 M_z 结果视图')
await command('struct.result.deformation')
expect((await toolTitle('struct.result.deformation')).includes('✓'), '锁定时仍能切回变形视图')
await page.keyboard.press('F5')
await wait(2000)
expect(consoleErrors.length === 0, '锁定期间查看/求解不产生控制台错误')
expect(writeRequests.length === beforeReadOnly, '查看与求解不发出模型写请求', `新增 ${writeRequests.length - beforeReadOnly} 条`)

/* ── ④ 解锁 → 删除 / 撤销 / 绘制恢复 ── */
await tab('建模')
await command('struct.model.toggle-lock')
await wait(300)
expect(!(await statusText()).includes('模型已锁定'), '解锁后状态栏不再显示锁定提示', await statusText())
expect((await toolTitle('struct.model.toggle-lock')).includes('锁定模型'), '解锁后按钮变回「锁定模型」')
await screenshot('p54-03-unlocked.png')

await selectTreeMember(3)
await page.keyboard.press('Delete')
await wait(800)
expect((await memberCount()) === 3, '解锁后 Delete 真的删除构件（4→3）')
await page.keyboard.press('Control+z')
await wait(1000)
expect((await memberCount()) === 4, '一次 Ctrl+Z 恢复被删构件（3→4）')

// 真正用「构件」工具画一根：解锁后绘制入口必须能走完两次点击 + 参数对话框。
await command('struct.model.member')
expect((await toolTitle('struct.model.member')).includes('✓'), '解锁后「构件」进入绘制态')
const canvas = await page.locator('canvas').first().boundingBox()
expect(canvas !== null, '找得到结构视口画布')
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
const inverse = invert3(homography(screenPoints, worldPoints))
const clickWorld = async (x, y) => {
  const [px, py] = screenFor(inverse, x, y)
  await page.mouse.click(px, py)
  await wait(300)
}
log(`标定世界点：${worldPoints.map((p) => `(${p[0].toFixed(2)}, ${p[1].toFixed(2)})`).join(' ')}`)
await clickWorld(0, 3)
await clickWorld(3, 3)
await wait(400)
const dialogVisible = await page.locator('.bio-vdraw-dialog').first().isVisible()
expect(dialogVisible, '解锁后两次点击弹出构件参数对话框')
await page.getByRole('button', { name: '确定', exact: true }).first().click()
await wait(1200)
expect((await memberCount()) === 5, '解锁后绘制成功（构件 4→5）')
expect(consoleErrors.length === 0, '解锁流程无控制台错误')
await screenshot('p54-05-drawn.png')

/* ── ⑤ 写请求审计 + 落盘 ── */
const lockedPhaseWrites = writeRequests.slice(writesBeforeLock, beforeReadOnly)
expect(
  lockedPhaseWrites.length === 0,
  '锁定阶段（锁定 → 绘制/删除被拦 → 选择/结果/求解）写请求为 0',
  JSON.stringify(lockedPhaseWrites.map((item) => item.path)),
)
log(`启动时文档打开请求（基线，不计入锁定阶段）：${writeRequests[0]?.path ?? '无'}`)
const afterUnlockWrites = writeRequests.slice(beforeReadOnly)
log(`解锁后写请求：${JSON.stringify(afterUnlockWrites.map((item) => item.path))}`)
expect(
  afterUnlockWrites.some((item) => item.path === '/api/struct/members'),
  '解锁后的删除/绘制确实发出 /api/struct/members 写请求',
)

const failed = checks.filter((check) => check.pass !== true)
log('')
log(`检查项：${checks.length}，通过 ${checks.length - failed.length}，失败 ${failed.length}`)
log(`控制台错误：${consoleErrors.length}`)
if (consoleErrors.length > 0) log(consoleErrors.join('\n'))
writeFileSync(resolve(SHOT, 'p54-verify-log.txt'), verifyLog.join('\n') + '\n')
writeFileSync(
  resolve(SHOT, 'p54-console-errors.txt'),
  consoleErrors.length === 0 ? '' : consoleErrors.join('\n') + '\n',
)

await browser.close()
if (failed.length > 0) {
  console.error(failed.map((item) => `FAIL ${item.label}${item.detail === '' ? '' : `：${item.detail}`}`).join('\n'))
  process.exit(1)
}
