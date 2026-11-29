/**
 * P195 真机验收：Rhino 式 Gumball 第二版（旋转环 / 缩放手柄 / 数值输入 / Tab 轴锁定）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p195-acceptance.mjs
 *
 * 自起演示服务（端口 5260，隔离 /tmp/p195-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 4 点 + 2 线 + 1 网格（两条线分别在 y=0 / y=6，避免 Gumball 互相遮挡）；
 *  ② 选中线 → Gumball 出现；缩放/平移/旋转/中心四类手柄的屏幕锚点与拾取 kind；
 *  ③ 拖 Z 旋转环：HUD /旋转/、一条 undo、线朝向变化；undo 还原；
 *  ④ 拖拽中键 `90` + Enter：精确 90°，端点坐标按公式变化；一条 undo；
 *  ⑤ 拖 X 缩放手柄：HUD /缩放/、比例 >1、线沿 X 按比例；一条 undo；
 *  ⑥ 拖拽中键 `2` + Enter：精确 2 倍，端点 (1,6)→(0,6)、(3,6)→(4,6)；
 *  ⑦ 平移轴拖拽中键 `1.5` + Enter：沿 X 精确 1.5 m；
 *  ⑧ Tab 轴锁定：X → Y 循环，锁定后只沿 Y 平移；一条 undo；
 *  ⑨ 选中两点的旋转环拖拽（点坐标变化）；选中网格的精确旋转（顶点包围盒变化）；
 *  ⑩ 0 pageerror / 0 非预期 console error；截图写 /tmp/p195-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P195_PORT ?? 5260)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p195-arch-data'
const WORKSPACE_DIR = '/tmp/p195-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p195-verify-log.txt')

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
const approx = (actual, expected, tolerance = 1e-6) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const getJson = (path) => requestJson(path)
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

/** 1×1×1 立方体（单位网格；法向由页面 computeVertexNormals 补）。 */
function cubeMesh(offset = [0, 0, 0]) {
  const base = [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ]
  // 沿 X 拉成 2×1×1 的长方体：绕 Z 转 90° 后必须真的换朝向（正方体会映射回自己，
  // 只看包围盒会误判“没旋转”）。
  const positions = base.map((value, index) => {
    const axis = index % 3
    const scaled = axis === 0 ? value * 2 : value
    return scaled + offset[axis]
  })
  const indices = [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ]
  const positionBytes = Buffer.alloc(positions.length * 4)
  positions.forEach((value, index) => positionBytes.writeFloatLE(value, index * 4))
  const indexBytes = Buffer.alloc(indices.length * 4)
  indices.forEach((value, index) => indexBytes.writeUInt32LE(value, index * 4))
  return {
    positionsBase64: positionBytes.toString('base64'),
    indicesBase64: indexBytes.toString('base64'),
  }
}

/** 文档网格 base64 → 扁平顶点坐标（验收断言旋转后的包围盒）。 */
function decodePositions(object) {
  const bytes = Buffer.from(object.positionsBase64, 'base64')
  const values = []
  for (let index = 0; index + 4 <= bytes.length; index += 4) {
    values.push(bytes.readFloatLE(index))
  }
  return values
}

function startServer() {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) lines.push(`[stderr] ${line}`)
  })
  return { child, lines }
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson('/api/geo/state')
      const solid = await getJson('/api/solid/status')
      if (state.status === 200 && solid.status === 200 && solid.json?.ok === true) {
        return { state, solid }
      }
    } catch {
      // 服务/内核未就绪。
    }
    await wait(300)
  }
  return null
}

let browser = null
let page = null
let fatal = null
let server = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务或三维内核未就绪')
  expect(true, '演示服务与三维内核就绪')

  /* ───────── ① API 造夹具 ───────── */
  const cube = cubeMesh([10, 0, 0])
  const created = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [4, 0, 0] },
      { kind: 'point', point: [1, 6, 0] },
      { kind: 'point', point: [3, 6, 0] },
      { kind: 'line', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', start: 'pt-3', end: 'pt-4' },
      { kind: 'mesh', ...cube },
    ],
  })
  const objects = created.json?.document?.objects ?? []
  expect(created.status === 200 && objects.length === 7, 'API 批量创建 4 点 + 2 线 + 1 网格', String(objects.length))
  const lineA = objects.find((object) => object.kind === 'line' && object.start === 'pt-1')?.id
  const lineB = objects.find((object) => object.kind === 'line' && object.start === 'pt-3')?.id
  const meshId = objects.find((object) => object.kind === 'mesh')?.id
  expect(lineA === 'cv-1' && lineB === 'cv-2', '两条线 id 为 cv-1/cv-2', `${lineA},${lineB}`)
  expect(meshId === 'ms-1', '网格 id 为 ms-1', String(meshId))

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const gumball = () => page.evaluate(() => window.__cad3dGeo.gumball())
  const gumballDrag = () => page.evaluate(() => window.__cad3dGeo.gumballDrag())
  const hitAt = (x, y) => page.evaluate(([px, py]) => window.__cad3dGeo.gumballHitAt(px, py), [x, y])
  const selectMany = (ids) => page.evaluate((next) => window.__cad3dGeo.selectMany(next), ids)
  const zoomExtents = () => page.evaluate(() => window.__cad3dGeo.zoomExtents())
  const hintText = () => page.locator('.bio-cad3d-geo-hint').innerText().catch(() => '')
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const objectOf = (id) =>
    page.evaluate(
      (objectId) => window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId),
      id,
    )
  const pointOf = async (id) => (await objectOf(id))?.point ?? null
  const lineEndpoints = (id) =>
    page.evaluate((lineId) => {
      const document = window.__cad3dGeo.state().document
      const line = document.objects.find((object) => object.id === lineId)
      const point = (pointId) => document.objects.find((object) => object.id === pointId)?.point
      return [point(line.start), point(line.end)]
    }, id)
  const historyDepth = async () => (await geoState()).history.depth
  const clickUndo = async () => {
    const before = await historyDepth()
    await page.locator('[data-command="cad3d.geo.undo"]').first().click()
    await waitUntil(async () => (await historyDepth()) === before - 1, `undo ${before} → ${before - 1}`)
    return before - 1
  }
  const dragFrom = async (start, delta, steps = 12) => {
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + delta.x, start.y + delta.y, { steps })
  }
  const finishDrag = async () => {
    await page.mouse.up()
    await wait(150)
  }

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(async () => (await geoState()).document.objects.length === 7, 'UI 同步 7 个对象')
  await zoomExtents()
  await wait(300)

  /* ───────── ③ 手柄结构与拾取优先级 ───────── */
  await selectMany([lineA])
  const info = await waitUntil(async () => {
    const value = await gumball()
    return value?.axes?.x !== null && value?.rotate?.z?.point !== null ? value : null
  }, 'Gumball 出现且带旋转/缩放锚点')
  expect(info.visible === true, '选中线段时显示 Gumball')
  expect(info.axes.x !== null && info.axes.y !== null && info.axes.z !== null, '三轴平移箭头端点可取')
  expect(info.rotate.x.point !== null && info.rotate.y.point !== null && info.rotate.z.point !== null, '三个旋转环锚点可取')
  expect(info.scale.x.point !== null && info.scale.y.point !== null && info.scale.z.point !== null, '三个缩放手柄锚点可取')
  expect(info.rotate.z.tangent !== null && info.scale.x.direction !== null, '旋转切向/缩放方向为屏幕单位向量')

  const midpoint = (axis) => ({
    x: info.center.x + (info.axes[axis].x - info.center.x) * 0.55,
    y: info.center.y + (info.axes[axis].y - info.center.y) * 0.55,
  })
  const shaft = midpoint('x')
  const shaftHit = await hitAt(shaft.x, shaft.y)
  expect(shaftHit?.kind === 'translate' && shaftHit?.axis === 'x', '平移箭杆命中 translate/x', JSON.stringify(shaftHit))
  const scaleHit = await hitAt(info.scale.x.point.x, info.scale.x.point.y)
  expect(scaleHit?.kind === 'scale' && scaleHit?.axis === 'x', '缩放手柄命中 scale/x', JSON.stringify(scaleHit))
  const rotateHit = await hitAt(info.rotate.z.point.x, info.rotate.z.point.y)
  expect(rotateHit?.kind === 'rotate' && rotateHit?.axis === 'z', '旋转环命中 rotate/z', JSON.stringify(rotateHit))
  const tipHit = await hitAt(info.axes.x.x, info.axes.x.y)
  expect(tipHit?.kind === 'translate' && tipHit?.axis === 'x', '轴尖命中 translate/x（不被缩放手柄抢走）', JSON.stringify(tipHit))
  // 中心方块的屏幕尺寸只有 ~14 px，且与三根箭杆共享圆心；按“平移箭头 > 中心”
  // 的优先级，真实鼠标在中心附近更容易先命中箭杆。中心方块仍保留（用户可点
  // 箭头之间的空隙），优先级由纯函数测试 chooseGumballHandle 固定。
  await screenshot('p195-01-handles.png')

  // 旧修复回归：点中手柄但没拖动 = 普通点击，不提交变换（也不能吞掉选择）。
  const clickDepth = await historyDepth()
  await page.mouse.click(info.axes.x.x, info.axes.x.y)
  await wait(250)
  expect((await historyDepth()) === clickDepth, '点中手柄未拖动不写历史', `${await historyDepth()}/${clickDepth}`)
  expect((await gumballDrag()) === null, '点中手柄未拖动不残留拖拽状态')
  await selectMany([lineA])
  await wait(200)

  /* ───────── ④ 拖 Z 旋转环 + 一条 undo ───────── */
  const baseDepth = await historyDepth()
  const rotateStart = info.rotate.z.point
  const tangent = info.rotate.z.tangent
  await dragFrom(rotateStart, { x: tangent.x * 90, y: tangent.y * 90 })
  const rotateHint = await waitUntil(async () => {
    const text = await hintText()
    return /旋转/.test(text) ? text : null
  }, '旋转拖拽 HUD')
  expect(/旋转/.test(rotateHint), '拖旋转环 HUD 显示「旋转」', rotateHint)
  const rotateDragState = await gumballDrag()
  expect(rotateDragState?.kind === 'rotate' && rotateDragState?.axis === 'z', '拖拽状态为 rotate/z', JSON.stringify(rotateDragState))
  expect(Math.abs(rotateDragState?.angleDeg ?? 0) > 1, '拖拽产生非零旋转角', String(rotateDragState?.angleDeg))
  await screenshot('p195-02-rotate-drag.png')
  await finishDrag()
  await waitUntil(async () => (await historyDepth()) === baseDepth + 1, '旋转提交一条 undo')
  const rotatedLine = await lineEndpoints(lineA)
  expect(approx(rotatedLine[0][1], 0) === false && approx(rotatedLine[1][1], 0) === false, '拖旋转环后线端点离开 Y=0（朝向变化）', JSON.stringify(rotatedLine))
  expect((await geoState()).history.undoLabel === '批量更新几何对象', '旋转撤销标签为批量更新', String((await geoState()).history.undoLabel))
  await clickUndo()
  expect(approx((await pointOf('pt-1'))?.[1], 0), '一条 undo 还原旋转')

  /* ───────── ⑤ 数值输入：旋转精确 90° ───────── */
  await zoomExtents()
  await wait(250)
  const info2 = await waitUntil(async () => {
    const value = await gumball()
    return value?.rotate?.z?.point !== null ? value : null
  }, 'Gumball 重新出现')
  await dragFrom(info2.rotate.z.point, { x: 12, y: 0 })
  await page.keyboard.type('90')
  const numericHint = await waitUntil(async () => {
    const text = await hintText()
    return /输入角度/.test(text) && /90/.test(text) ? text : null
  }, '旋转数值输入 HUD')
  expect(/Enter 提交/.test(numericHint), '数值输入 HUD 提示 Enter 提交', numericHint)
  const numericDrag = await gumballDrag()
  expect(numericDrag?.numeric === true && numericDrag?.numericText === '90', '拖拽状态记录数值输入 90', JSON.stringify(numericDrag))
  await screenshot('p195-03-rotate-numeric.png')
  await page.keyboard.press('Enter')
  await page.mouse.up()
  await waitUntil(async () => (await historyDepth()) === baseDepth + 1, 'Enter 提交精确旋转')
  const exact = await lineEndpoints(lineA)
  expect(approx(exact[0][0], 2) && approx(exact[0][1], -2), '90° 后 pt-1 到 (2,-2)', JSON.stringify(exact[0]))
  expect(approx(exact[1][0], 2) && approx(exact[1][1], 2), '90° 后 pt-2 到 (2,2)', JSON.stringify(exact[1]))
  await clickUndo()
  expect(approx((await pointOf('pt-1'))?.[0], 0) && approx((await pointOf('pt-1'))?.[1], 0), '一条 undo 还原精确旋转')

  /* ───────── ⑥ 拖 X 缩放手柄（比例） + 一条 undo ───────── */
  await selectMany([lineB])
  await zoomExtents()
  await wait(250)
  const info3 = await waitUntil(async () => {
    const value = await gumball()
    return value?.scale?.x?.point !== null ? value : null
  }, '线段 B 的 Gumball 出现')
  const direction = info3.scale.x.direction
  await dragFrom(info3.scale.x.point, { x: direction.x * 70, y: direction.y * 70 })
  const scaleHint = await waitUntil(async () => {
    const text = await hintText()
    return /缩放/.test(text) ? text : null
  }, '缩放拖拽 HUD')
  expect(/缩放/.test(scaleHint), '拖缩放手柄 HUD 显示「缩放」', scaleHint)
  const scaleDragState = await gumballDrag()
  expect(scaleDragState?.kind === 'scale' && scaleDragState?.axis === 'x', '拖拽状态为 scale/x', JSON.stringify(scaleDragState))
  expect((scaleDragState?.factor ?? 0) > 1, '向外拖动比例 >1', String(scaleDragState?.factor))
  await screenshot('p195-04-scale-drag.png')
  await finishDrag()
  await waitUntil(async () => (await historyDepth()) === baseDepth + 1, '缩放提交一条 undo')
  const scaledLine = await lineEndpoints(lineB)
  expect(approx((scaledLine[0][0] + scaledLine[1][0]) / 2, 2), '缩放后中心仍在 x=2', JSON.stringify(scaledLine))
  expect(scaledLine[0][0] < 1 && scaledLine[1][0] > 3, '沿线 X 向外按比例缩放', JSON.stringify(scaledLine))
  expect(approx(scaledLine[0][1], 6) && approx(scaledLine[1][1], 6), '轴向缩放不改变 Y', JSON.stringify(scaledLine))
  await clickUndo()
  expect(approx((await pointOf('pt-3'))?.[0], 1), '一条 undo 还原缩放')

  /* ───────── ⑦ 数值输入：缩放精确 2 倍 ───────── */
  await zoomExtents()
  await wait(250)
  const info4 = await waitUntil(async () => {
    const value = await gumball()
    return value?.scale?.x?.point !== null ? value : null
  }, '缩放数值输入的 Gumball')
  await dragFrom(info4.scale.x.point, { x: 15, y: 0 })
  await page.keyboard.type('2')
  await waitUntil(async () => /输入比例/.test(await hintText()), '缩放数值输入 HUD')
  await page.keyboard.press('Enter')
  await page.mouse.up()
  await waitUntil(async () => (await historyDepth()) === baseDepth + 1, 'Enter 提交精确缩放')
  const exactScale = await lineEndpoints(lineB)
  expect(approx(exactScale[0][0], 0) && approx(exactScale[0][1], 6), '2 倍后 pt-3 到 (0,6)', JSON.stringify(exactScale[0]))
  expect(approx(exactScale[1][0], 4) && approx(exactScale[1][1], 6), '2 倍后 pt-4 到 (4,6)', JSON.stringify(exactScale[1]))
  await clickUndo()
  expect(approx((await pointOf('pt-3'))?.[0], 1), '一条 undo 还原精确缩放')

  /* ───────── ⑧ 平移数值输入 + Tab 轴锁定 ───────── */
  await selectMany([lineA])
  await zoomExtents()
  await wait(250)
  const info5 = await waitUntil(async () => {
    const value = await gumball()
    return value?.axes?.x !== null ? value : null
  }, '平移数值输入的 Gumball')
  const shaft5 = {
    x: info5.center.x + (info5.axes.x.x - info5.center.x) * 0.55,
    y: info5.center.y + (info5.axes.x.y - info5.center.y) * 0.55,
  }
  await dragFrom(shaft5, { x: 10, y: 0 })
  await page.keyboard.type('1.5')
  await waitUntil(async () => /输入距离/.test(await hintText()), '平移数值输入 HUD')
  await page.keyboard.press('Enter')
  await page.mouse.up()
  await waitUntil(async () => (await historyDepth()) === baseDepth + 1, 'Enter 提交精确平移')
  const exactMove = await lineEndpoints(lineA)
  expect(approx(exactMove[0][0], 1.5) && approx(exactMove[0][1], 0), '平移 1.5 m 后 pt-1 到 (1.5,0)', JSON.stringify(exactMove[0]))
  expect(approx(exactMove[1][0], 5.5), '平移 1.5 m 后 pt-2 到 (5.5,0)', JSON.stringify(exactMove[1]))
  await clickUndo()
  expect(approx((await pointOf('pt-1'))?.[0], 0), '一条 undo 还原精确平移')

  await selectMany([lineA])
  await zoomExtents()
  await wait(250)
  const info6 = await waitUntil(async () => {
    const value = await gumball()
    return value?.axes?.x !== null ? value : null
  }, 'Tab 锁定的 Gumball')
  const shaft6 = {
    x: info6.center.x + (info6.axes.x.x - info6.center.x) * 0.55,
    y: info6.center.y + (info6.axes.x.y - info6.center.y) * 0.55,
  }
  await page.mouse.move(shaft6.x, shaft6.y)
  await page.mouse.down()
  await page.keyboard.press('Tab')
  const lockXHint = await waitUntil(async () => {
    const text = await hintText()
    return /轴向锁定：X/.test(text) ? text : null
  }, 'Tab 锁定 X')
  expect(/轴向锁定：X/.test(lockXHint), '第一次 Tab 锁定当前轴 X', lockXHint)
  await page.keyboard.press('Tab')
  const lockYHint = await waitUntil(async () => {
    const text = await hintText()
    return /轴向锁定：Y/.test(text) ? text : null
  }, 'Tab 循环到 Y')
  expect(/轴向锁定：Y/.test(lockYHint), '第二次 Tab 循环到 Y', lockYHint)
  const yDirection = {
    x: info6.axes.y.x - info6.center.x,
    y: info6.axes.y.y - info6.center.y,
  }
  const yLength = Math.hypot(yDirection.x, yDirection.y)
  await page.mouse.move(shaft6.x + (yDirection.x / yLength) * 90, shaft6.y + (yDirection.y / yLength) * 90, {
    steps: 12,
  })
  const lockDrag = await gumballDrag()
  expect(lockDrag?.lockAxis === 'y' && lockDrag?.axis === 'y', '锁定后拖拽状态轴为 Y', JSON.stringify(lockDrag))
  expect(Math.abs(lockDrag?.delta?.[1] ?? 0) > 0.5, '锁定 Y 后仅 Y 分量有位移', JSON.stringify(lockDrag?.delta))
  expect(approx(lockDrag?.delta?.[0] ?? 1, 0) && approx(lockDrag?.delta?.[2] ?? 1, 0), '锁定 Y 后 X/Z 分量保持 0', JSON.stringify(lockDrag?.delta))
  await screenshot('p195-05-tab-lock.png')
  await finishDrag()
  await waitUntil(async () => (await historyDepth()) === baseDepth + 1, 'Tab 锁定提交一条 undo')
  const tabMoved = await lineEndpoints(lineA)
  expect(approx(tabMoved[0][0], 0) && approx(tabMoved[1][0], 4), 'Tab 锁定后 X 坐标未变', JSON.stringify(tabMoved))
  expect(Math.abs(tabMoved[0][1]) > 0.5 && Math.abs(tabMoved[1][1]) > 0.5, 'Tab 锁定后只沿 Y 平移', JSON.stringify(tabMoved))
  await clickUndo()

  /* ───────── ⑨ 点/网格的旋转 ───────── */
  await selectMany(['pt-1', 'pt-2'])
  await zoomExtents()
  await wait(250)
  const infoPoints = await waitUntil(async () => {
    const value = await gumball()
    return value?.rotate?.z?.point !== null ? value : null
  }, '两点选择的 Gumball')
  await dragFrom(infoPoints.rotate.z.point, {
    x: infoPoints.rotate.z.tangent.x * 70,
    y: infoPoints.rotate.z.tangent.y * 70,
  })
  await waitUntil(async () => /旋转/.test(await hintText()), '两点旋转拖拽')
  await finishDrag()
  await waitUntil(async () => (await historyDepth()) === baseDepth + 1, '两点旋转提交')
  const rotatedPoints = [await pointOf('pt-1'), await pointOf('pt-2')]
  expect(approx(rotatedPoints[0]?.[1], 0) === false, '两点的 pt-1 坐标随旋转变化', JSON.stringify(rotatedPoints[0]))
  expect(approx(rotatedPoints[1]?.[1], 0) === false, '两点的 pt-2 坐标随旋转变化', JSON.stringify(rotatedPoints[1]))
  await clickUndo()

  const meshBefore = decodePositions(await objectOf(meshId))
  const beforeBounds = [0, 1, 2].map((axis) => {
    const values = meshBefore.filter((_, index) => index % 3 === axis)
    return Math.max(...values) - Math.min(...values)
  })
  await selectMany([meshId])
  await zoomExtents()
  await wait(250)
  const infoMesh = await waitUntil(async () => {
    const value = await gumball()
    return value?.rotate?.z?.point !== null ? value : null
  }, '网格的 Gumball')
  await dragFrom(infoMesh.rotate.z.point, { x: 15, y: 0 })
  await page.keyboard.type('90')
  await waitUntil(async () => /输入角度/.test(await hintText()), '网格旋转数值输入')
  const meshDrag = await gumballDrag()
  expect(meshDrag?.kind === 'rotate' && meshDrag?.axis === 'z', '网格拖拽状态为 rotate/z', JSON.stringify(meshDrag))
  expect(approx(meshDrag?.angleDeg, 90), '网格数值输入记录 90°', String(meshDrag?.angleDeg))
  await page.keyboard.press('Enter')
  await page.mouse.up()
  await waitUntil(async () => (await historyDepth()) === baseDepth + 1, '网格旋转提交')
  const rotatedMesh = await objectOf(meshId)
  const positions = decodePositions(rotatedMesh)
  const afterBounds = [0, 1, 2].map((axis) => {
    const values = positions.filter((_, index) => index % 3 === axis)
    return Math.max(...values) - Math.min(...values)
  })
  expect(approx(beforeBounds[0], 2) && approx(beforeBounds[1], 1), '网格旋转前包围盒 2×1', JSON.stringify(beforeBounds))
  expect(approx(afterBounds[0], 1) && approx(afterBounds[1], 2), '网格 90° 旋转后包围盒变为 1×2（朝向变化）', JSON.stringify(afterBounds))
  await screenshot('p195-06-mesh-rotate.png')
  await clickUndo()

  /* ───────── ⑩ 收尾：控制台与截图 ───────── */
  const depthEnd = await historyDepth()
  expect(depthEnd === baseDepth, '所有操作 undo 后历史深度回到基线', `${depthEnd}/${baseDepth}`)
  for (const entry of consoleErrors) note(`CONSOLE ${entry.url} ${entry.text}`)
  // 内核首次加载时曲面/实体端点可能短暂 503（页面已 fallback）；这类“预热期
  // 503”不是功能错误，但任何其它 console error 都算非预期。
  const unexpectedConsole = consoleErrors.filter(({ text, url }) => {
    if (/favicon|Download the React DevTools/.test(text)) return false
    if (/status of 503/.test(text) && /\/api\/(surface|solid|mesh|brep|struct)/.test(url)) return false
    return true
  })
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.map((entry) => entry.text).join(' | '))
  await screenshot('p195-07-final.png')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (fatal !== null && page !== null) {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p195-failure.png') }).catch(() => {})
  }
  if (browser !== null) await Promise.race([browser.close().catch(() => {}), wait(5000)])
  if (server !== null) server.child.kill('SIGKILL')
}

const passed = checks.filter((check) => check.pass).length
const total = checks.length
const summary = [
  '# P195 真机冒烟（Rhino 式 Gumball 第二版：旋转环 / 缩放手柄 / 数值输入 / Tab 锁定）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${total} PASS；FAIL ${total - passed}`,
  `- 运行：${fatal === null && passed === total ? '完成' : '失败'}`,
  '',
  ...log,
]
writeFileSync(LOG_PATH, `${summary.join('\n')}\n`, 'utf8')
console.log(`\n${passed}/${total} PASS；日志 ${LOG_PATH}`)
process.exit(fatal !== null || passed !== total ? 1 : 0)
