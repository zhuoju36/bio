/**
 * P57 验收：支座局部坐标轴（ADR-0027）从数据层接到界面。
 *
 * 用法：先在 5192 起演示服务（本 worktree 代码），再
 *   node docs/ui-mockups/real/p57-acceptance.mjs
 *
 * 覆盖：
 *  ① 门式刚架右支座改成"只沿局部 x 的弹簧"（直连 HTTP 造场景；固定/铰接/滚动
 *    在绕 Z 旋转下约束张成不变，**数值上不敏感**，只有方向性弹簧能暴露转轴），
 *    求解并记录全局轴结果；
 *  ② 用属性面板把该支座设「绕 Z 45°」→ 应用 → 求解：/api/struct/state 回显
 *    axes 四舍五入 = 45°，且 preset/springs 未丢；u·x′≈0、反力两分量相等，
 *    与全局轴结果**明显不同**；
 *  ③ 锁定态改轴 → 可读提示、零写请求；
 *  ④ 清除（跟随全局）→ 求解回到全局轴结果；
 *  ⑤ 坏形状 axes 直连端点 → HTTP 422 + 逐分量可读原因；
 *  ⑥ 截图 + 控制台 0 错误。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5192/'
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

/** 右支座 = 门式刚架 C2 柱脚（构件 4 的 i 端，坐标 (6,0,0)）。 */
const SUPPORT_ID = 9
const SPRING_K = 1e11
const SQRT1_2 = Math.SQRT1_2

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
// 1200 高：右侧属性面板是固定高度分栏，编辑器的完整高度（含按钮）需要更多纵向空间。
const page = await browser.newPage({ viewport: { width: 1600, height: 1200 } })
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
  if (url.pathname.includes('preview') || url.pathname.endsWith('/validate')) return
  writeRequests.push({ path: url.pathname, body: request.postData() })
})

const wait = (ms) => page.waitForTimeout(ms)
const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  log(`SHOT ${name}`)
}
const structState = () =>
  page.evaluate(async () => (await fetch('/api/struct/state')).json())
const analysisState = () =>
  page.evaluate(async () => (await fetch('/api/state?workspace=portal-frame')).json())
const post = (path, body) =>
  page.evaluate(
    async ({ path, body }) => {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      let json = null
      try {
        json = await response.json()
      } catch {
        json = null
      }
      return { status: response.status, json }
    },
    { path, body },
  )
const supportOf = async (id) => {
  const snapshot = await structState()
  return { snapshot, support: (snapshot?.document?.supports ?? []).find((item) => item?.id === id) }
}
const tab = async (name) => {
  await page.getByText(name, { exact: true }).first().click()
  await wait(250)
}
const command = async (id) => {
  await page.locator(`[data-command="${id}"]`).first().click()
  await wait(350)
}
const statusText = () => page.locator('.bio-status-text').innerText()
/**
 * 选中一个支座：支座组默认折叠（`DEFAULT_COLLAPSED` 含 supports），先展开再点。
 * 组已经展开时不再点（再点会折叠）。
 */
const selectSupport = async (id) => {
  const row = page.locator(
    `.bio-slot-left .bio-tree-row[data-item-kind="support"][data-item-id="${id}"]`,
  )
  if ((await row.count()) === 0) {
    await page.locator('.bio-slot-left [data-group-header="supports"]').first().click()
    await wait(350)
  }
  await row.first().click()
  await wait(400)
}
const axesStatus = async () => {
  const element = page.locator('[data-role="axes-status"]')
  return (await element.count()) === 0 ? '' : (await element.first().innerText()).trim()
}

/**
 * 求解并等到**本次文档**的结果可用（`run` 非空、不 stale、且 inputHash 变化）。
 * F5 走功能区那条命令（与用户操作同一条路径）。
 */
async function solveAndWait(previousHash) {
  await page.keyboard.press('F5')
  const started = Date.now()
  while (Date.now() - started < 30_000) {
    await wait(400)
    const snapshot = await structState()
    if (
      snapshot?.run !== undefined &&
      snapshot.stale === false &&
      typeof snapshot.run.inputHash === 'string' &&
      snapshot.run.inputHash !== previousHash
    ) {
      return snapshot
    }
  }
  throw new Error('求解超时：30 s 内没有拿到新的结果')
}

/** 结点 id → 该结点在结果数组里的下标（派生结点顺序 = 求解模型顺序）。 */
async function nodeResultOf(snapshot) {
  const analysis = await analysisState()
  const restraint = (analysis?.restraints ?? []).find((item) => {
    const coords = analysis.nodes?.find((node) => node.id === item.node)?.coords
    return Array.isArray(coords) && Math.hypot(coords[0] - 6, coords[1], coords[2]) < 1e-6
  })
  if (restraint === undefined) throw new Error('找不到 (6,0,0) 的支座约束（右柱脚）')
  const index = (analysis?.nodes ?? []).findIndex((node) => node.id === restraint.node)
  if (index < 0) throw new Error('找不到约束所在结点')
  const caseName = '基本组合'
  const caseResult = snapshot?.run?.result?.cases?.[caseName]
  if (caseResult === undefined) {
    throw new Error(
      `结果里没有 ${caseName}；现有工况：${Object.keys(snapshot?.run?.result?.cases ?? {}).join(', ')}`,
    )
  }
  const pick = (values) => (Array.isArray(values) ? values.slice(index * 6, index * 6 + 6) : undefined)
  const nodeCoords = analysis.nodes[index].coords
  return {
    nodeIndex: index,
    nodeCoords,
    displacement: pick(caseResult.displacements),
    reaction: pick(caseResult.reactions),
    springForce: pick(caseResult.springForces),
    inputHash: snapshot.run.inputHash,
  }
}

const round = (value, digits = 9) =>
  typeof value === 'number' && Number.isFinite(value) ? Number(value.toPrecision(digits)) : value

const dotOf = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const normOf = (a) => Math.hypot(a[0], a[1], a[2])

/* ── 屏幕 ↔ 世界（z = 0 平面）标定：取自 P54 的同名实现，用于把视口
      平移到右柱脚再放大，拍清 0.25 m 的三轴箭头 ── */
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

/**
 * 把右柱脚 (6,0,0) 平移到画布中心并放大，拍清 0.25 m 的三轴箭头。
 * 先标定 z=0 平面的屏幕↔世界映射（光标读数就是这条射线与工作平面的交点），
 * 再中键平移（Rhino profile：中键 = 平移）、滚轮放大。
 */
async function focusOnSupport() {
  const canvas = await page.locator('canvas').first().boundingBox()
  if (canvas === null) throw new Error('找不到结构视口画布')
  const fractions = [
    [0.25, 0.3],
    [0.75, 0.3],
    [0.75, 0.7],
    [0.25, 0.7],
  ]
  const screenPoints = []
  const worldPoints = []
  for (const [fx, fy] of fractions) {
    const x = canvas.x + canvas.width * fx
    const y = canvas.y + canvas.height * fy
    await page.mouse.move(x, y)
    await wait(120)
    screenPoints.push([x, y])
    const readout = parseReadout(await page.locator('.bio-vcursor').innerText())
    worldPoints.push([readout.x, readout.y])
  }
  const inverse = invert3(homography(screenPoints, worldPoints))
  const [supportX, supportY] = screenFor(inverse, 6, 0)
  const centerX = canvas.x + canvas.width / 2
  const centerY = canvas.y + canvas.height / 2
  // 中键拖拽 = 平移（见 pointer-profile：rhino 的 MIDDLE 恒为 pan）。
  await page.mouse.move(supportX, supportY)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(centerX, centerY, { steps: 12 })
  await page.mouse.up({ button: 'middle' })
  await wait(300)
  await page.mouse.move(centerX, centerY)
  for (let step = 0; step < 9; step += 1) {
    await page.mouse.wheel(0, -120)
    await wait(90)
  }
  await wait(400)
  // 再把相机压低一点（右键拖 = 旋转）：纯侧向视角里 y 轴几乎指向屏幕内，
  // 俯视一点才能一眼看清三支箭头。
  await page.mouse.move(centerX, centerY)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(centerX, centerY + 150, { steps: 10 })
  await page.mouse.up({ button: 'right' })
  await wait(600)
}

/* ── 打开页面 ── */
await page.goto(BASE, { waitUntil: 'load', timeout: 60_000 })
await wait(4000)
const opened = await structState()
expect((opened?.document?.members ?? []).length === 4, '默认门式刚架 4 根构件')
expect(opened?.documentError === null, '工作台文档已打开')
expect(consoleErrors.length === 0, '首屏无控制台错误')

// 视口要画支座才看得到三轴；默认 showSupports = false。
await tab('视图')
await command('struct.view.supports')
expect(
  (await page.locator('[data-command="struct.view.supports"]').first().innerText()).includes('✓'),
  '「显示支座」已打开（三轴跟随该开关）',
)

/* ── ① 造方向性弹簧支座（全局轴）→ 求解 → 记录基线 ── */
const setup = await post('/api/struct/restraints', {
  action: 'update',
  id: SUPPORT_ID,
  // axes:null 让脚本可重复跑（上一轮可能留下 45° 轴）。
  patch: { preset: 'spring', springs: [SPRING_K, 0, 0, 0, 0, 0], axes: null },
})
expect(setup.status === 200 && setup.json?.ok === true, '右支座改为 k1=1e11 N/m 的方向性弹簧', `HTTP ${setup.status}`)
{
  const { support } = await supportOf(SUPPORT_ID)
  expect(support?.preset === 'spring', '预设已变为 spring')
  expect(support?.axes === undefined, '此时尚无局部轴（全局轴基线）')
}

await tab('结果')
let solved = await solveAndWait(undefined)
let global = await nodeResultOf(solved)
log(
  `全局轴基线：u=[${global.displacement?.map((v) => round(v, 6)).join(', ')}] m，` +
    `R=[${global.reaction?.map((v) => round(v, 6)).join(', ')}] N，` +
    `springF=[${global.springForce?.map((v) => round(v, 6)).join(', ')}] N`,
)
expect(Array.isArray(global.displacement) && Array.isArray(global.reaction), '基线结果含位移与反力')
expect(Math.abs(global.reaction?.[1] ?? Number.NaN) < 1e-6, '全局轴弹簧的反力 Y 分量为 0', String(global.reaction?.[1]))

/* ── ② 属性面板设「绕 Z 45°」→ 应用 ── */
await tab('建模')
await selectSupport(SUPPORT_ID)
expect((await page.locator('[data-role="support-axes"]').count()) === 1, '支座选中后出现「局部坐标轴」区')
const beforeLabel = await page.locator('[data-role="axes-current-label"]').innerText()
expect(beforeLabel.includes('跟随全局'), '初始状态显示「跟随全局」', beforeLabel)
expect((await page.locator('[data-role="axes-linear-only"]').innerText()).includes('线性静力'), '区里有 v1 只支持线性静力的提示')

const alphaInput = page.locator('[data-field="support-axes-alpha"]').first()
await alphaInput.fill('45')
await wait(200)
const previewX = await page.locator('[data-role="axes-preview-x"]').innerText()
const previewY = await page.locator('[data-role="axes-preview-y"]').innerText()
const previewZ = await page.locator('[data-role="axes-preview-z"]').innerText()
expect(/0\.7071/.test(previewX), 'α=45° 时预览 x 行 = (cos45, sin45, 0)', previewX)
expect(/-0\.7071/.test(previewY), 'α=45° 时预览 y 行 = (−sin45, cos45, 0)', previewY)
expect(/1\.0000/.test(previewZ), 'α=45° 时预览 z 行 = (0, 0, 1)', previewZ)

const writesBeforeApply = writeRequests.length
await page.locator('[data-action="apply-support-axes"]').first().click()
await wait(1200)
const applyWrites = writeRequests.slice(writesBeforeApply)
expect(
  applyWrites.some((item) => item.path === '/api/struct/restraints'),
  '应用确实发出一条支座写请求',
  JSON.stringify(applyWrites.map((item) => item.path)),
)
const applied = await supportOf(SUPPORT_ID)
expect(applied.support?.axes !== undefined, '文档里已有 axes')
expect(applied.support?.preset === 'spring', '应用 axes 未把 preset 改掉')
expect(
  (applied.support?.springs ?? []).every((value, index) => value === (index === 0 ? SPRING_K : 0)),
  '应用 axes 未丢 springs（patch 语义）',
  JSON.stringify(applied.support?.springs),
)
log(`回显 axes：${JSON.stringify(applied.support?.axes)}`)
expect(Math.abs((applied.support?.axes?.x?.[0] ?? 0) - SQRT1_2) < 1e-6, '回显 axes.x[0] ≈ cos45')
expect(Math.abs((applied.support?.axes?.x?.[1] ?? 0) - SQRT1_2) < 1e-6, '回显 axes.x[1] ≈ sin45')
expect(Math.abs(applied.support?.axes?.x?.[2] ?? 1) < 1e-9, '回显 axes.x[2] = 0')
expect(Math.abs((applied.support?.axes?.z?.[2] ?? 0) - 1) < 1e-9, '回显 axes.z = 全局 Z（z 尽量贴近 +Z）')

// 编辑器截图取元素本身：属性面板是固定高度的滚动容器，整页截图会把
// "应用 / 清除"按钮截在折叠区外；元素截图能完整看清当前状态、两种输入、
// 生成的三行与按钮。
const axesSection = page.locator('[data-role="support-axes"]').first()
await axesSection.scrollIntoViewIfNeeded()
await wait(200)
await axesSection.screenshot({ path: resolve(SHOT, 'p57-01-axes-editor.png') })
log('SHOT p57-01-axes-editor.png (axes editor element)')

/* ── ③ 45° 求解：u·x′≈0、反力两分量相等、与全局明显不同 ── */
await tab('结果')
const globalHash = global.inputHash
solved = await solveAndWait(globalHash)
const rotated = await nodeResultOf(solved)
const xAxis = [SQRT1_2, SQRT1_2, 0]
const uDotX = dotOf(rotated.displacement, xAxis)
const reactionDelta = Math.abs(rotated.reaction[0] - rotated.reaction[1])
log(
  `45°：u=[${rotated.displacement.map((v) => round(v, 9)).join(', ')}] m，` +
    `R=[${rotated.reaction.map((v) => round(v, 9)).join(', ')}] N，` +
    `u·x'=${round(uDotX, 6)} m，ΔR=|R_x−R_y|=${round(reactionDelta, 6)} N`,
)
expect(Math.hypot(...rotated.displacement) > 1e-4, '45° 下位移量级可测（非全零）')
expect(Math.abs(uDotX) < 1e-4, `u·x′ ≈ 0（实测 ${round(uDotX, 9)} m）`)
expect(Math.abs(uDotX) < 0.01 * normOf(rotated.displacement), 'u·x′ 远小于位移模（约束方向确实几乎不可动）')
const reactionScale = Math.max(Math.abs(rotated.reaction[0]), Math.abs(rotated.reaction[1]))
expect(
  reactionDelta < 1e-6 * Math.max(1, reactionScale),
  `反力两分量相等（ΔR=${round(reactionDelta, 9)} N，量级 ${round(reactionScale, 6)} N）`,
)
const displacementChange = Math.hypot(
  rotated.displacement[0] - global.displacement[0],
  rotated.displacement[1] - global.displacement[1],
  rotated.displacement[2] - global.displacement[2],
)
const reactionChange = Math.hypot(
  rotated.reaction[0] - global.reaction[0],
  rotated.reaction[1] - global.reaction[1],
)
log(`与全局轴对比：|Δu|=${round(displacementChange, 9)} m，|ΔR|=(${round(rotated.reaction[0] - global.reaction[0], 6)}, ${round(rotated.reaction[1] - global.reaction[1], 6)}) N`)
expect(displacementChange > 1e-5, '45° 与全局轴的位移**明显不同**')
expect(Math.abs(rotated.reaction[1]) > 1, '45° 的反力 Y 分量非零（全局轴时为 0）')

// 三轴截图：视口缩放到能看清 0.25 m 箭头（zoom-fit 在「视图」页，先切页再点）。
await tab('视图')
await command('struct.view.zoom-fit')
await wait(600)
await focusOnSupport()
await screenshot('p57-02-triad.png')
// 结果页截图：45° 求解后的全页状态（状态栏 / 结果表 / 视口）。
// 回到标准透视（也重置刚才为拍三轴做的旋转），否则 45° 与清除后两张图
// 不是同一视角，没法对比。
await tab('视图')
await command('struct.view.perspective')
await wait(600)
await tab('结果')
await wait(400)
await screenshot('p57-03-45deg-result.png')

/* ── ④ 锁定态：改轴 → 提示 + 零写请求 ── */
await tab('建模')
await command('struct.model.toggle-lock')
await wait(300)
expect((await statusText()).includes('模型已锁定'), '模型已锁定')
await selectSupport(SUPPORT_ID)
const writesBeforeLock = writeRequests.length
await page.locator('[data-field="support-axes-alpha"]').first().fill('30')
await page.locator('[data-action="apply-support-axes"]').first().click()
await page.locator('[data-action="clear-support-axes"]').first().click()
await wait(800)
const lockedStatus = await axesStatus()
expect(lockedStatus.includes('模型已锁定'), '锁定时应用轴给出可读提示', lockedStatus.replaceAll('\n', ' | '))
expect(
  writeRequests.length === writesBeforeLock,
  '锁定期间应用 / 清除轴零写请求',
  `新增 ${writeRequests.length - writesBeforeLock} 条`,
)
const lockedSupport = await supportOf(SUPPORT_ID)
expect(lockedSupport.support?.axes !== undefined, '锁定期间文档里的 axes 未被改动')
await command('struct.model.toggle-lock')
await wait(300)

/* ── ⑤ 清除（跟随全局）→ 求解回到全局轴结果 ── */
await selectSupport(SUPPORT_ID)
const writesBeforeClear = writeRequests.length
await page.locator('[data-action="clear-support-axes"]').first().click()
await wait(1200)
expect(writeRequests.length === writesBeforeClear + 1, '清除发出一条支座写请求')
const cleared = await supportOf(SUPPORT_ID)
expect(cleared.support?.axes === undefined, '文档里 axes 已清除（不写空对象）')
expect(cleared.support?.preset === 'spring', '清除轴未改 preset')
expect(
  (cleared.support?.springs ?? []).every((value, index) => value === (index === 0 ? SPRING_K : 0)),
  '清除轴未丢 springs',
)

await tab('结果')
solved = await solveAndWait(rotated.inputHash)
const backToGlobal = await nodeResultOf(solved)
const restoreDelta = Math.hypot(
  backToGlobal.displacement[0] - global.displacement[0],
  backToGlobal.displacement[1] - global.displacement[1],
  backToGlobal.displacement[2] - global.displacement[2],
)
log(
  `清除后：u=[${backToGlobal.displacement.map((v) => round(v, 9)).join(', ')}] m，` +
    `R=[${backToGlobal.reaction.map((v) => round(v, 9)).join(', ')}] N，|Δu 对基线|=${round(restoreDelta, 12)} m`,
)
expect(restoreDelta < 1e-9, '清除轴后结果回到全局轴基线（|Δu| < 1e-9 m）')
expect(Math.abs(backToGlobal.reaction[1]) < 1e-6, '清除后反力 Y 分量回到 0')
await tab('视图')
await command('struct.view.perspective')
await wait(600)
await tab('结果')
await wait(300)
// 回到属性面板顶部：让「跟随全局」的当前状态与支座字段都进视野。
await page.evaluate(() => {
  const section = document.querySelector('[data-role="support-axes"]')
  const body = section?.closest('.bio-stack-section-body')
  if (body !== null && body !== undefined) body.scrollTop = 0
})
await wait(200)
await screenshot('p57-04-cleared-global.png')

/* ── ⑥ 坏形状 axes → HTTP 422 + 逐分量原因 ── */
// 用 Playwright 的 APIRequestContext 直连（不走页面 fetch）：故意制造的 422
// 不会在页面控制台留下 "Failed to load resource"，"零控制台错误"仍是干净判据。
const badResponse = await page.request.post(`${BASE}api/struct/restraints`, {
  data: { action: 'update', id: SUPPORT_ID, patch: { axes: { x: [1, 0], y: [0, 1, 0], z: [0, 0, 1] } } },
})
const badAxes = { status: badResponse.status(), json: await badResponse.json() }
expect(badAxes.status === 422, '坏形状 axes 返回 HTTP 422', `HTTP ${badAxes.status}`)
const badIssue = (badAxes.json?.issues ?? [])[0]
expect(badIssue?.code === 'support-axes-invalid', '错误码 support-axes-invalid', String(badIssue?.code))
expect(badIssue?.field === 'patch.axes.x', '错误 field 指向坏分量 patch.axes.x', String(badIssue?.field))
expect(/长度 3/.test(badIssue?.message ?? ''), '错误消息说明 x 行长度必须是 3', String(badIssue?.message))
const afterBad = await supportOf(SUPPORT_ID)
expect(afterBad.support?.axes === undefined, '422 失败不改文档（仍是跟随全局）')

/* ── 收尾 ── */
expect(consoleErrors.length === 0, '全流程无控制台错误', consoleErrors.join(' | '))
const failed = checks.filter((check) => check.pass !== true)
log('')
log(`检查项：${checks.length}，通过 ${checks.length - failed.length}，失败 ${failed.length}`)
log(`控制台错误：${consoleErrors.length}`)
if (consoleErrors.length > 0) log(consoleErrors.join('\n'))
writeFileSync(resolve(SHOT, 'p57-verify-log.txt'), verifyLog.join('\n') + '\n')
writeFileSync(
  resolve(SHOT, 'p57-console-errors.txt'),
  consoleErrors.length === 0 ? '' : consoleErrors.join('\n') + '\n',
)

await browser.close()
if (failed.length > 0) {
  console.error(
    failed.map((item) => `FAIL ${item.label}${item.detail === '' ? '' : `：${item.detail}`}`).join('\n'),
  )
  process.exit(1)
}
