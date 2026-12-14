/**
 * ADR-0070 **轴网命令增强批次**真机验收：
 *
 *  A. 造 2 条轴线（line + arc），用 M1 点选 / Shift 追加选中两条；
 *  B. `AXMOVE`：输入基点/第二点（坐标）→ **一次**批量 PATCH → 两条曲线都平移；
 *     `POST /api/struct/undo` **一次**全部回退；
 *  C. `AXROTATE`：90°，line 端点旋转、arc 圆心绕原点旋转；undo；
 *  D. `AXMIRROR`：沿 X 轴镜像 → y 取反（Z 保持）、arc normal 翻转；undo；
 *  E. `AXA 3P`：三点弧（3,0 / 4,1 / 5,0）→ GET 的 arc 圆心/半径/角度正确，
 *     且第二点落在弧上（最近距离 < 1e-6）；
 *  F. `AXD` 多选删除：**一次**批量 DELETE，一次 undo 全部恢复；
 *  G. 0 pageerror / 0 非预期 console error。
 *
 * 自起演示服务（`BIO_PROFILE=struct`，隔离 `/tmp/axes-transform-*`，端口默认
 * 5943；5199 上的演示服务**不碰**），真实 Chromium + WebGL。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/axes-transform-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/axes-transform-verify-log.txt`；
 * 截图：`docs/ui-mockups/real/axes-transform.png`。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_AXES_TRANSFORM_PORT ?? 5943)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/axes-transform-data'
const WORKSPACE_DIR = '/tmp/axes-transform-workspace'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'axes-transform-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'axes-transform.png')
const EPS = 1e-6

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面 / 服务可能正在切换或请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

let BASE = ''
async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

async function pickPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = PORT + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}
const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

/* ─────────────────────────── 演示服务 ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(ACTUAL_PORT),
    BIO_PROFILE: 'struct',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

/** 与 provider 同一口径的"点到弧的最近距离"（解析式，不用采样近似）。 */
function arcDistanceToPoint(curve, point) {
  const center = curve.center
  const radial = Math.hypot(point[0] - center[0], point[1] - center[1]) - curve.radius
  const twoPi = Math.PI * 2
  const angle = Math.atan2(point[1] - center[1], point[0] - center[0])
  const positive = (value) => ((value % twoPi) + twoPi) % twoPi
  const sweep = positive(curve.endAngle - curve.startAngle)
  const offset = positive(angle - curve.startAngle)
  const inside = offset >= 0 && offset <= sweep + 1e-12
  return inside ? Math.abs(radial) : Math.hypot(Math.abs(radial), curve.radius * Math.sin(Math.min(offset, sweep - offset)))
}

let browser = null
let exitCode = 1
try {
  await waitForServer()
  note(`演示服务已启动：${BASE}`)
  expect(true, 'A0 演示服务启动（BIO_PROFILE=struct）')

  /* ─────────── A. 打开夹具 + 造 line / arc 两条轴线 ─────────── */
  const workspace = buildWorkspace(WORKSPACE)
  const opened = await postJson('/api/struct/open', {
    document: structuredClone(workspace.document),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    'A1 门式刚架夹具严格打开',
    opened.text.slice(0, 200),
  )
  if (opened.status !== 200) throw new Error(`夹具打开失败：${opened.text}`)

  const AXIS_LINE = { kind: 'line', start: [0, 2, 0], end: [3, 2, 0] }
  const AXIS_ARC = {
    kind: 'arc',
    center: [1, 1, 0],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
    radius: 2,
    startAngle: 0,
    endAngle: Math.PI / 2,
  }
  const created = await postJson('/api/struct/axes', {
    axes: [
      { name: 'A1', curve: AXIS_LINE },
      { name: 'A2', curve: AXIS_ARC },
    ],
  })
  expect(
    created.status === 200 && created.json?.ok === true && created.json.createdIds?.length === 2,
    'A2 造 2 条轴线（line + arc）',
    created.text.slice(0, 200),
  )
  if (created.status !== 200) throw new Error(`造轴线失败：${created.text}`)

  /* ─────────── B. 页面装配 + 选中两条轴线 ─────────── */
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  const axisWrites = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('request', (request) => {
    try {
      const url = new URL(request.url())
      if (url.pathname === '/api/struct/axes' && request.method() !== 'GET') {
        let body = null
        try {
          body = request.postDataJSON()
        } catch {
          body = null
        }
        axisWrites.push({ method: request.method(), body })
      }
    } catch {
      // 静态资源 / 非 HTTP 请求。
    }
  })

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await page.locator('input[aria-label="命令输入"]').count()) === 1,
    '命令 dock 输入框出现',
    30000,
  )
  const commandTab = page.locator('.bio-dock-tab, [role="tab"]').filter({ hasText: '命令' }).first()
  if ((await commandTab.count()) > 0) {
    await commandTab.click()
    await wait(300)
  }
  const input = page.locator('input[aria-label="命令输入"]').first()
  await input.waitFor({ state: 'visible', timeout: 15000 })
  expect(true, 'B0 struct profile 出现「命令」dock 标签 + 命令输入框')

  const submit = async (text) => {
    await input.click()
    await wait(80)
    if (text !== '') await page.keyboard.type(text, { delay: 10 })
    await page.keyboard.press('Enter')
    await wait(200)
  }
  const promptText = () =>
    page.evaluate(() => {
      const node = document.querySelector('.bio-vprompt-message')
      return typeof node?.textContent === 'string' ? node.textContent : ''
    })
  const axesList = async () => {
    const result = await requestJson('/api/struct/axes')
    return Array.isArray(result.json?.axes) ? result.json.axes : []
  }
  const readSelection = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        axes: Array.isArray(store.selectedAxisIds) ? [...store.selectedAxisIds] : [],
        members: Array.isArray(store.selectedMembers) ? [...store.selectedMembers] : [],
        nodes: Array.isArray(store.selectedNodes) ? [...store.selectedNodes] : [],
      }
    })
  const refreshStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      await store.refreshDocument()
    })
  const axesSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structAxes
      return typeof hook === 'function' ? hook() : null
    })
  const axisDrawSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structAxisDraw
      return typeof hook === 'function' ? hook() : null
    })
  const waitDrawIdle = () =>
    waitUntil(async () => {
      const snapshot = await axisDrawSnapshot()
      return snapshot !== null && snapshot.active === false
    }, '轴线绘制会话结束')

  // 隐藏框架 / 结点，只留轴线，避免点选被遮挡（纯视图状态）。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setDisplayMode('hidden')
    store.setShowNodes(false)
  })
  await refreshStore()
  await waitUntil(async () => {
    const snapshot = await axesSnapshot()
    return snapshot !== null && snapshot.count === 2 && snapshot.drawn === true
  }, '两条轴线进入视口', 20000)
  const box = await page.locator('.bio-viewport canvas').first().boundingBox()
  if (box === null) throw new Error('画布没有布局尺寸')
  const snapshot = await axesSnapshot()
  const pickPoint = (id) => {
    const points = (snapshot.screenPoints ?? []).filter((point) => point.id === id)
    if (points.length === 0) throw new Error(`轴线 #${id} 没有屏幕采样点`)
    // 取中点附近，避开两端（端点上可能命中捕捉标记/端点）。
    return points[Math.floor(points.length / 2)]
  }
  const first = pickPoint(1)
  const second = pickPoint(2)
  await page.mouse.click(box.x + first.x, box.y + first.y)
  await waitUntil(async () => {
    const selection = await readSelection()
    return selection.axes.length === 1 && selection.axes[0] === 1
  }, '点选轴线 #1', 15000)
  await page.keyboard.down('Shift')
  await page.mouse.click(box.x + second.x, box.y + second.y)
  await page.keyboard.up('Shift')
  await waitUntil(async () => {
    const selection = await readSelection()
    return selection.axes.length === 2
  }, 'Shift 追加选中轴线 #2', 15000)
  const selection = await readSelection()
  expect(
    JSON.stringify([...selection.axes].sort((a, b) => a - b)) === '[1,2]',
    'B1 M1 点选/追加选中两条轴线（selected=[1,2]）',
    JSON.stringify(selection),
  )
  expect(
    selection.members.length === 0 && selection.nodes.length === 0,
    'B2 选中轴线不混入构件/结点',
    JSON.stringify(selection),
  )

  /* ─────────── C. AXMOVE：一次批量 PATCH + 一次 undo ─────────── */
  const beforeMove = await axesList()
  const writeCountBeforeMove = axisWrites.length
  await submit('AXMOVE')
  await waitUntil(async () => (await promptText()).includes('AXMOVE'), 'AXMOVE 进入基点步骤')
  await submit('0,0')
  await submit('3,2')
  await waitUntil(async () => (await promptText()).includes('已移动 2 条轴线'), 'AXMOVE 完成回执', 20000)
  const afterMove = await axesList()
  const moveWrites = axisWrites.slice(writeCountBeforeMove)
  expect(
    moveWrites.length === 1 && moveWrites[0].method === 'PATCH',
    'C1 AXMOVE 只发 1 次批量 PATCH（不是每条轴线各一次）',
    JSON.stringify(moveWrites.map((write) => write.method)),
  )
  expect(
    Array.isArray(moveWrites[0]?.body?.updates) && moveWrites[0].body.updates.length === 2,
    'C2 PATCH body 含 2 条 updates',
    JSON.stringify(moveWrites[0]?.body?.updates?.map((update) => update.id)),
  )
  const movedLine = afterMove.find((axis) => axis.id === 1)
  const movedArc = afterMove.find((axis) => axis.id === 2)
  expect(
    JSON.stringify(movedLine?.curve?.start) === '[3,4,0]' &&
      JSON.stringify(movedLine?.curve?.end) === '[6,4,0]',
    'C3 line 平移 (3,2,0)',
    JSON.stringify(movedLine?.curve),
  )
  expect(
    JSON.stringify(movedArc?.curve?.center) === '[4,3,0]' &&
      JSON.stringify(movedArc?.curve?.normal) === '[0,0,1]',
    'C4 arc 圆心平移、法向不变',
    JSON.stringify(movedArc?.curve),
  )
  const undoMove = await postJson('/api/struct/undo', {})
  expect(undoMove.status === 200 && undoMove.json?.ok === true, 'C5 一次 POST /api/struct/undo 成功', undoMove.text.slice(0, 200))
  const afterMoveUndo = await axesList()
  expect(
    JSON.stringify(afterMoveUndo) === JSON.stringify(beforeMove),
    'C6 一次 undo 把两条轴线全部回退（逐字段一致）',
    JSON.stringify(afterMoveUndo.map((axis) => axis.curve)),
  )
  await refreshStore()

  /* ─────────── D. AXROTATE：90° + undo ─────────── */
  const writeCountBeforeRotate = axisWrites.length
  await submit('AXROTATE')
  await waitUntil(async () => (await promptText()).includes('AXROTATE'), 'AXROTATE 进入基点步骤')
  await submit('0,0')
  await submit('90')
  await waitUntil(async () => (await promptText()).includes('已旋转 2 条轴线'), 'AXROTATE 完成回执', 20000)
  const rotateWrites = axisWrites.slice(writeCountBeforeRotate)
  expect(
    rotateWrites.length === 1 && rotateWrites[0].method === 'PATCH',
    'D1 AXROTATE 只发 1 次批量 PATCH',
    JSON.stringify(rotateWrites.map((write) => write.method)),
  )
  const afterRotate = await axesList()
  const rotatedLine = afterRotate.find((axis) => axis.id === 1)
  const rotatedArc = afterRotate.find((axis) => axis.id === 2)
  const near = (actual, expected) => Math.abs(actual - expected) < 1e-9
  expect(
    near(rotatedLine?.curve?.start?.[0] ?? Number.NaN, -2) &&
      near(rotatedLine?.curve?.start?.[1] ?? Number.NaN, 0) &&
      near(rotatedLine?.curve?.end?.[0] ?? Number.NaN, -2) &&
      near(rotatedLine?.curve?.end?.[1] ?? Number.NaN, 3),
    'D2 绕 Z 逆时针 90°：line 端点旋转',
    JSON.stringify(rotatedLine?.curve),
  )
  expect(
    near(rotatedArc?.curve?.center?.[0] ?? Number.NaN, -1) &&
      near(rotatedArc?.curve?.center?.[1] ?? Number.NaN, 1),
    'D3 arc 圆心绕原点旋转 90°',
    JSON.stringify(rotatedArc?.curve?.center),
  )
  const undoRotate = await postJson('/api/struct/undo', {})
  expect(undoRotate.status === 200 && undoRotate.json?.ok === true, 'D4 一次 undo 成功', undoRotate.text.slice(0, 200))
  expect(
    JSON.stringify(await axesList()) === JSON.stringify(beforeMove),
    'D5 一次 undo 把旋转全部回退',
    JSON.stringify((await axesList()).map((axis) => axis.curve)),
  )
  await refreshStore()

  /* ─────────── E. AXMIRROR：沿 X 轴 + undo ─────────── */
  const writeCountBeforeMirror = axisWrites.length
  await submit('AXMIRROR')
  await waitUntil(async () => (await promptText()).includes('AXMIRROR'), 'AXMIRROR 进入镜像线步骤')
  await submit('0,0')
  await submit('1,0')
  await waitUntil(async () => (await promptText()).includes('已镜像 2 条轴线'), 'AXMIRROR 完成回执', 20000)
  const mirrorWrites = axisWrites.slice(writeCountBeforeMirror)
  expect(
    mirrorWrites.length === 1 && mirrorWrites[0].method === 'PATCH',
    'E1 AXMIRROR 只发 1 次批量 PATCH',
    JSON.stringify(mirrorWrites.map((write) => write.method)),
  )
  const afterMirror = await axesList()
  const mirroredLine = afterMirror.find((axis) => axis.id === 1)
  const mirroredArc = afterMirror.find((axis) => axis.id === 2)
  expect(
    JSON.stringify(mirroredLine?.curve?.start) === '[0,-2,0]' &&
      JSON.stringify(mirroredLine?.curve?.end) === '[3,-2,0]',
    'E2 沿 X 轴镜像：line 的 y 取反、Z 保持',
    JSON.stringify(mirroredLine?.curve),
  )
  expect(
    JSON.stringify(mirroredArc?.curve?.center) === '[1,-1,0]' &&
      JSON.stringify(mirroredArc?.curve?.normal) === '[0,0,-1]',
    'E3 arc 圆心镜像、normal 翻转为 -Z（保持右手帧）',
    JSON.stringify(mirroredArc?.curve),
  )
  const undoMirror = await postJson('/api/struct/undo', {})
  expect(undoMirror.status === 200 && undoMirror.json?.ok === true, 'E4 一次 undo 成功', undoMirror.text.slice(0, 200))
  expect(
    JSON.stringify(await axesList()) === JSON.stringify(beforeMove),
    'E5 一次 undo 把镜像全部回退',
    JSON.stringify((await axesList()).map((axis) => axis.curve)),
  )
  await refreshStore()

  /* ─────────── F. AXA 三点弧 ─────────── */
  await submit('AXA')
  await waitUntil(async () => {
    const state = await axisDrawSnapshot()
    return state?.active === true && state.mode === 'axis-arc'
  }, 'AXA 进入圆弧绘制态')
  await submit('3P')
  await waitUntil(async () => {
    const state = await axisDrawSnapshot()
    return state?.active === true && state.variant === 'three-point'
  }, 'AXA 切换到三点弧变体')
  expect(true, 'F1 输入 3P 后进入三点弧变体')
  await submit('3,0')
  await submit('4,1')
  const threePointState = await axisDrawSnapshot()
  expect(
    Array.isArray(threePointState?.points) && threePointState.points.length === 2,
    'F2 已收起点与弧上一点（预览中）',
    JSON.stringify(threePointState?.points),
  )
  await submit('5,0')
  await waitUntil(async () => (await axesList()).length === 3, '三点弧写入轴线', 20000)
  await waitDrawIdle()
  const threePointAxis = (await axesList()).at(-1)
  expect(threePointAxis?.curve?.kind === 'arc', 'F3 新增曲线是 arc', JSON.stringify(threePointAxis?.curve))
  const center = threePointAxis?.curve?.center ?? []
  expect(
    near(center[0] ?? Number.NaN, 4) && near(center[1] ?? Number.NaN, 0),
    'F4 三点弧圆心 (4,0)',
    JSON.stringify(center),
  )
  expect(
    near(threePointAxis?.curve?.radius ?? Number.NaN, 1),
    'F5 三点弧半径 1',
    String(threePointAxis?.curve?.radius),
  )
  const angleSet = [
    threePointAxis?.curve?.startAngle ?? Number.NaN,
    threePointAxis?.curve?.endAngle ?? Number.NaN,
  ].sort((a, b) => a - b)
  expect(
    near(angleSet[0], 0) && near(angleSet[1], Math.PI),
    'F6 起止角 {0, π}（180°/0°）',
    JSON.stringify(angleSet),
  )
  const distance = arcDistanceToPoint(threePointAxis.curve, [4, 1, 0])
  expect(
    distance < EPS,
    'F7 第二点 (4,1) 落在弧上（最近距离 < 1e-6）',
    `distance=${distance.toExponential(3)}`,
  )

  /* ─────────── G. AXD 多选删除：一次批量 DELETE + 一次 undo ─────────── */
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.selectAxes([1, 2])
  })
  await wait(200)
  const writeCountBeforeDelete = axisWrites.length
  await submit('AXD')
  await waitUntil(async () => (await promptText()).includes('将删除 2 条轴线'), 'AXD 进入确认状态')
  await submit('')
  await waitUntil(async () => (await axesList()).length === 1, 'AXD 批量删除后只剩三点弧', 20000)
  const deleteWrites = axisWrites.slice(writeCountBeforeDelete)
  expect(
    deleteWrites.length === 1 &&
      deleteWrites[0].method === 'DELETE' &&
      JSON.stringify(deleteWrites[0].body?.ids) === '[1,2]',
    'G1 AXD 多选只发 1 次批量 DELETE，body 含全部 id',
    JSON.stringify(deleteWrites),
  )
  const undoDelete = await postJson('/api/struct/undo', {})
  expect(undoDelete.status === 200 && undoDelete.json?.ok === true, 'G2 一次 undo 成功', undoDelete.text.slice(0, 200))
  const restored = await axesList()
  expect(restored.length === 3, 'G3 一次 undo 恢复被删的 2 条轴线', String(restored.length))
  expect(
    restored.some((axis) => axis.id === 1) && restored.some((axis) => axis.id === 2),
    'G4 恢复的 id 是 1 / 2（水位线不回退）',
    JSON.stringify(restored.map((axis) => axis.id)),
  )
  await refreshStore()
  await wait(200)

  /* ─────────── H. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'H1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(unexpected.length === 0, 'H2 0 非预期 console error', unexpected.join(' | ').slice(0, 300))
  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)
  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`FAIL 验收中断：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  try {
    await browser?.close()
  } catch {
    // 已关闭。
  }
  child.kill('SIGTERM')
  await wait(300)
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(`汇总：${passed}/${checks.length} 通过；退出码 ${exitCode}`)
  if (failed === 0 && exitCode === 0) note('ALL_OK')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
