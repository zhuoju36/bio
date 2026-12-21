/**
 * P358 真机验收：结构视口鼠标映射与 CAD3D 一致 / 点画端点复用既有节点 /
 * 批量删除只重建一次。
 *
 * 自起演示服务（struct profile，隔离 /tmp/p358-*），真实 Chromium + WebGL：
 *
 *  A. 鼠标映射（读 `controls` 生效值 + 真实拖拽）：
 *     左键 null（点选 / 框选）、中键平移、右键旋转、Shift/Ctrl+右键平移、
 *     滚轮缩放；阻尼关、旋转/平移速度 1、触摸单指旋转/双指缩放+平移；
 *     与 `bio-plugin-cad3d/client/viewport.js` 的源码常量逐项对照。
 *  B. 左键点选 / 框选仍工作（拖拽中矩形出现、相机不动；点构件选中一根）。
 *  C. 从支座节点画框架到另一节点：文档派生结点数不增加、新构件端点坐标
 *     与既有结点逐位相同、派生结点 id 与既有构件共享、支座仍在；一次 undo。
 *  D. 批量删除 100 / 1000 构件：只发一个 batch-remove、一个引用清单请求、
 *     不逐根 POST；`/api/state` 与模型重建次数为常数（不随 N 增长）；
 *     一次 undo 全部恢复。
 *  E. 0 pageerror / 0 非预期 console error。
 *
 * 端口默认 5358（`BIO_P358_PORT` 可覆盖），数据 / 工作区在 `/tmp/p358-acc-*`。
 * 运行前先 `pnpm run build`；脚本自起服务、自清理。
 *
 * 用法（仓库根）：
 *   node docs/ui-mockups/real/p358-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
/** 支座节点 + 非 3 位小数端点：长度 7.1039… 的显示值 7.103 会把终点推离 1e-6 容差。 */
const FIXTURE_SRC = resolve(DEMO_DIR, 'examples/p358-node-reuse.project.json')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const PORT = Number(process.env.BIO_P358_PORT ?? 5358)
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = '/tmp/p358-acc-data'
const WORKSPACE_DIR = '/tmp/p358-acc-workspace'
const LOG_PATH = resolve(HERE, 'p358-verify-log.txt')
const DRAW_WS = 'P358 支座节点复用'
const BENCH_100_WS = 'P358 批量删除 100'
const BENCH_1000_WS = 'P358 批量删除 1000'

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

async function waitUntil(predicate, label, timeout = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return true
    await wait(120)
  }
  throw new Error(`等待超时：${label}`)
}

let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}

async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    try {
      const response = await fetch(BASE)
      if (response.ok) return
    } catch {
      // 还没监听。
    }
    await wait(200)
  }
  throw new Error(`服务 180s 内未启动（端口 ${PORT}）`)
}

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
      finish()
    }, 5000)
  })
}

/**
 * 生成一个 N 根构件的合法结构文档（每根独立竖向框架，1 m 间距）。
 * 用于批量删除基准/验收；写进隔离工作区，不落仓库。
 */
function syntheticDocument(n) {
  const joints = []
  const members = []
  for (let index = 0; index < n; index += 1) {
    const x = index * 1
    const i = index * 2 + 1
    const j = index * 2 + 2
    joints.push({ id: i, coords: [x, 0, 0] }, { id: j, coords: [x, 0, 3.6] })
    members.push({
      id: index + 1,
      kind: 'frame',
      sectionId: 1,
      materialId: 1,
      joints: [i, j],
    })
  }
  return {
    formatVersion: 7,
    // 固定 21 字符 Guid（与 `newGuid()` 同形）：验收夹具不依赖随机值。
    guid: `P358BENCH${String(n).padStart(4, '0')}AAAAAAAA`,
    name: `P358 批量删除 ${n}`,
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: n + 1,
    nextJointId: n * 2 + 1,
    joints,
    members,
    frameSections: [{ id: 1, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10 }],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function seedWorkspace(name, document) {
  const dir = resolve(WORKSPACE_DIR, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(resolve(dir, 'project.json'), `${JSON.stringify(document, null, 2)}\n`, 'utf8')
}

/* ─────────────────────────── 页面辅助 ─────────────────────────── */

/** 当前工作区 id（`default:<name>`）在打开后缓存；切面板后下拉会被卸载。 */
let currentWorkspaceId = ''

async function selectWorkspace(page, label, workspaceId) {
  await page.locator('[data-panel="bio-plugin-files.workspace"]').first().click()
  await page.waitForSelector('select.bio-workspace-select', { timeout: 30_000 })
  const opened = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      decodeURIComponent(response.url()).includes(workspaceId) &&
      response.status() === 200,
    { timeout: 90_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label })
  currentWorkspaceId = await page.locator('select.bio-workspace-select').inputValue()
  await opened.catch(() => {})
  await wait(2500)
  await page.locator('[data-panel="struct-workbench.properties"]').first().click()
  await page.waitForSelector('.bio-properties', { timeout: 60_000 })
  await wait(600)
}

/** 读 `/api/state`（当前工作区）的文档 + 派生几何摘要。 */
async function readState(page) {
  return await page.evaluate(async (workspaceId) => {
    const response = await fetch(`/api/state?workspace=${encodeURIComponent(workspaceId)}`)
    const payload = await response.json()
    return {
      ok: response.ok,
      status: response.status,
      nodes: Array.isArray(payload.nodes) ? payload.nodes : [],
      members: Array.isArray(payload.members) ? payload.members : [],
      document: payload.projectDocument ?? null,
    }
  }, currentWorkspaceId)
}

/** 视口命令的只读诊断（相机 / 控件 / 选择 / 绘制态）。 */
async function diagnostics(page) {
  return await page.evaluate(async () => {
    const mod = await import('/plugins/bio-plugin-struct/viewport.js')
    const commands = mod.viewportCommands
    return {
      controls: commands.controlsDiagnostics(),
      camera: commands.viewportDiagnostics()?.camera ?? null,
      selection: commands.selectionDiagnostics()?.selection ?? null,
      box: commands.selectionDiagnostics()?.box ?? null,
      draw: commands.drawState(),
    }
  })
}

async function canvasBox(page) {
  return await page.locator('canvas').first().boundingBox()
}

/** 在画布内坐标 (x,y) 处按下并拖动；`mods` 为修饰键列表。 */
async function drag(page, box, from, to, { button = 'left', mods = [] } = {}) {
  for (const key of mods) await page.keyboard.down(key)
  const x0 = box.x + from.x
  const y0 = box.y + from.y
  const x1 = box.x + to.x
  const y1 = box.y + to.y
  await page.mouse.move(x0, y0)
  await page.mouse.down({ button })
  for (let index = 1; index <= 10; index += 1) {
    await page.mouse.move(x0 + ((x1 - x0) * index) / 10, y0 + ((y1 - y0) * index) / 10)
    await page.waitForTimeout(16)
  }
  await page.mouse.up({ button })
  for (const key of mods) await page.keyboard.up(key)
  await page.waitForTimeout(300)
}

const azimuthOf = (camera) =>
  Math.atan2(camera.position[1] - camera.target[1], camera.position[0] - camera.target[0])

const distanceOf = (camera) =>
  Math.hypot(
    camera.position[0] - camera.target[0],
    camera.position[1] - camera.target[1],
    camera.position[2] - camera.target[2],
  )

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  try {
    const probe = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(800) })
    if (probe.ok) throw new Error(`端口 ${PORT} 已被占用，先停掉旧服务再复跑 p358。`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }

  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(resolve(WORKSPACE_DIR, DRAW_WS), { recursive: true })
  copyFileSync(FIXTURE_SRC, resolve(WORKSPACE_DIR, DRAW_WS, 'project.json'))
  seedWorkspace(BENCH_100_WS, syntheticDocument(100))
  seedWorkspace(BENCH_1000_WS, syntheticDocument(1000))
  note(`夹具：${FIXTURE_SRC} → ${resolve(WORKSPACE_DIR, DRAW_WS, 'project.json')}`)
  note(`批量删除夹具：${BENCH_100_WS}（100 根）/ ${BENCH_1000_WS}（1000 根）`)

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  const requests = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('request', (request) => {
    requests.push({ url: request.url(), method: request.method() })
  })

  await page.goto(`${BASE}?workspace=portal-frame`, {
    waitUntil: 'domcontentloaded',
    timeout: 90_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 90_000 })
  await wait(1500)
  expect(true, 'P358-00 演示服务启动（struct profile，真实 Chromium + WebGL）')

  await selectWorkspace(page, DRAW_WS, `default:${DRAW_WS}`)
  const initial = await readState(page)
  expect(
    initial.ok && initial.nodes.length === 3 && initial.members.length === 2,
    'P358-01 绘制夹具已打开（3 个派生结点 / 2 根构件）',
    JSON.stringify({ nodes: initial.nodes.length, members: initial.members.length }),
  )
  expect(
    initial.document?.supports?.length === 1,
    'P358-02 夹具里有 1 个支座（锚在构件 1 的 i 端）',
    String(initial.document?.supports?.length),
  )

  /* ── A. 鼠标映射：读 controls 生效值 ── */
  const diag0 = await diagnostics(page)
  const controls = diag0.controls
  expect(controls !== null, 'P358-03 controlsDiagnostics 可读')
  expect(
    controls?.mouseButtons?.left === null &&
      controls?.mouseButtons?.middle === 'pan' &&
      controls?.mouseButtons?.right === 'rotate',
    'P358-04 左键 null（点选/框选）/ 中键平移 / 右键旋转',
    JSON.stringify(controls?.mouseButtons),
  )
  expect(controls?.damping === false, 'P358-05 阻尼关闭（松手即停）', String(controls?.damping))
  expect(
    controls?.screenSpacePanning === true,
    'P358-06 平移沿屏幕平面（与 CAD3D 同值）',
    String(controls?.screenSpacePanning),
  )
  expect(
    controls?.zoomSpeed === 0.9 && controls?.rotateSpeed === 1 && controls?.panSpeed === 1,
    'P358-07 缩放 0.9 / 旋转 1 / 平移 1（与 CAD3D 同值）',
    JSON.stringify({
      zoomSpeed: controls?.zoomSpeed,
      rotateSpeed: controls?.rotateSpeed,
      panSpeed: controls?.panSpeed,
    }),
  )
  expect(
    controls?.touches?.one === 'rotate' && controls?.touches?.two === 'dolly-pan',
    'P358-08 触摸单指旋转 / 双指缩放+平移（与 CAD3D 同值）',
    JSON.stringify(controls?.touches),
  )
  // 源码级对照：CAD3D 视口的固定映射与结构视口写进 OrbitControls 的值一致。
  const cad3dSource = readFileSync(
    resolve(REPO, 'packages/bio-plugin-cad3d/client/viewport.js'),
    'utf8',
  )
  expect(
    /LEFT:\s*null/.test(cad3dSource) &&
      /MIDDLE:\s*THREE\.MOUSE\.PAN/.test(cad3dSource) &&
      /RIGHT:\s*THREE\.MOUSE\.ROTATE/.test(cad3dSource) &&
      /controls\.enableDamping = false/.test(cad3dSource) &&
      /controls\.screenSpacePanning = true/.test(cad3dSource) &&
      /controls\.zoomSpeed = 0\.9/.test(cad3dSource),
    'P358-09 CAD3D 视口源码常量与结构视口逐项对照（同一套映射）',
  )

  /* ── A2. 真实拖拽：旋转 / 平移 / 缩放 ── */
  const box = await canvasBox(page)
  const center = { x: box.width * 0.5, y: box.height * 0.5 }
  // 先点一下空白：让画布拿到焦点（首个手势之前页面可能还没收到过 canvas 事件）。
  await page.mouse.click(box.x + 30, box.y + box.height - 30)
  await wait(300)
  const baseline = await diagnostics(page)
  // 右键拖 = 旋转：围绕 target 转，target 与距离不变。
  await drag(page, box, center, { x: center.x + 160, y: center.y }, { button: 'right' })
  const rotated = await diagnostics(page)
  const rotateDelta = azimuthOf(rotated.camera) - azimuthOf(baseline.camera)
  const expectedRotate = (-2 * Math.PI * 160) / box.height
  expect(
    Math.abs(distanceOf(rotated.camera) - distanceOf(baseline.camera)) < 1e-6 &&
      Math.hypot(
        rotated.camera.target[0] - baseline.camera.target[0],
        rotated.camera.target[1] - baseline.camera.target[1],
        rotated.camera.target[2] - baseline.camera.target[2],
      ) < 1e-9 &&
      Math.abs(rotateDelta) > 0.05,
    'P358-10 右键拖=旋转（target / 距离不变，方位角变化）',
    JSON.stringify({ rotateDelta, expectedRotate, before: baseline.camera, after: rotated.camera }),
  )
  expect(
    Math.abs(rotateDelta - expectedRotate) < 0.02,
    'P358-11 旋转方向与幅度和 OrbitControls（CAD3D 同一库）一致',
    `${rotateDelta.toFixed(4)} vs ${expectedRotate.toFixed(4)}`,
  )

  // Shift+右键 = 平移：target 移动、距离不变、方位角基本不变。
  const beforePan = await diagnostics(page)
  await drag(page, box, center, { x: center.x + 140, y: center.y + 80 }, { button: 'right', mods: ['Shift'] })
  const afterPan = await diagnostics(page)
  const targetMoved = Math.hypot(
    afterPan.camera.target[0] - beforePan.camera.target[0],
    afterPan.camera.target[1] - beforePan.camera.target[1],
    afterPan.camera.target[2] - beforePan.camera.target[2],
  )
  expect(
    targetMoved > 0.05 &&
      Math.abs(distanceOf(afterPan.camera) - distanceOf(beforePan.camera)) < 1e-6,
    'P358-12 Shift+右键拖=平移（target 移动、距离不变）',
    String(targetMoved),
  )

  // Ctrl+右键 = 平移（CAD3D 同款）；旧结构视口是 dolly，会改变距离。
  const beforeCtrl = await diagnostics(page)
  await drag(page, box, center, { x: center.x + 120, y: center.y }, { button: 'right', mods: ['Control'] })
  const afterCtrl = await diagnostics(page)
  const ctrlTargetMoved = Math.hypot(
    afterCtrl.camera.target[0] - beforeCtrl.camera.target[0],
    afterCtrl.camera.target[1] - beforeCtrl.camera.target[1],
    afterCtrl.camera.target[2] - beforeCtrl.camera.target[2],
  )
  expect(
    ctrlTargetMoved > 0.05 &&
      Math.abs(distanceOf(afterCtrl.camera) - distanceOf(beforeCtrl.camera)) < 1e-6,
    'P358-13 Ctrl+右键拖=平移（不再 dolly；与 CAD3D 一致）',
    JSON.stringify({ ctrlTargetMoved, distance: distanceOf(afterCtrl.camera) }),
  )

  // 中键拖 = 平移。
  const beforeMiddle = await diagnostics(page)
  await drag(page, box, center, { x: center.x - 120, y: center.y + 60 }, { button: 'middle' })
  const afterMiddle = await diagnostics(page)
  const middleMoved = Math.hypot(
    afterMiddle.camera.target[0] - beforeMiddle.camera.target[0],
    afterMiddle.camera.target[1] - beforeMiddle.camera.target[1],
    afterMiddle.camera.target[2] - beforeMiddle.camera.target[2],
  )
  expect(middleMoved > 0.05, 'P358-14 中键拖=平移（target 移动）', String(middleMoved))

  // 滚轮 = 缩放：距离变化、target 不变。
  const beforeWheel = await diagnostics(page)
  await page.mouse.move(box.x + center.x, box.y + center.y)
  await page.mouse.wheel(0, -240)
  await page.waitForTimeout(350)
  const afterWheel = await diagnostics(page)
  const wheelDistance = distanceOf(afterWheel.camera)
  expect(
    Math.abs(wheelDistance - distanceOf(beforeWheel.camera)) > 1e-4 &&
      Math.hypot(
        afterWheel.camera.target[0] - beforeWheel.camera.target[0],
        afterWheel.camera.target[1] - beforeWheel.camera.target[1],
        afterWheel.camera.target[2] - beforeWheel.camera.target[2],
      ) < 1e-9,
    'P358-15 滚轮=缩放（距离变化、target 不变）',
    String(wheelDistance),
  )

  // 恢复一个稳定视角（右键旋转会累积）；还原视图已不再重置相机，这里显式 fit。
  await page.evaluate(async () => {
    const mod = await import('/plugins/bio-plugin-struct/viewport.js')
    mod.viewportCommands.fit()
  })
  await wait(800)

  /* ── B. 左键点选 / 框选仍工作 ── */
  const memberScreen = await page.evaluate(async () => {
    const mod = await import('/plugins/bio-plugin-struct/viewport.js')
    return mod.viewportCommands.memberScreenPoint(1)
  })
  expect(memberScreen !== null, 'P358-16 memberScreenPoint 可定位构件 1', JSON.stringify(memberScreen))

  const cameraBeforeClick = (await diagnostics(page)).camera
  await page.mouse.click(box.x + memberScreen.x, box.y + memberScreen.y)
  await wait(400)
  const afterPick = await diagnostics(page)
  expect(
    afterPick.selection?.members === 1 && afterPick.selection?.primary?.id === 1,
    'P358-17 左键点击=拾取构件 1（不旋转）',
    JSON.stringify(afterPick.selection),
  )
  expect(
    Math.hypot(
      afterPick.camera.position[0] - cameraBeforeClick.position[0],
      afterPick.camera.position[1] - cameraBeforeClick.position[1],
      afterPick.camera.position[2] - cameraBeforeClick.position[2],
    ) < 1e-9,
    'P358-18 左键点击不移动相机',
  )

  // 左键从空白拖框：拖拽中出现矩形、相机不动、抬起后选中构件。
  const boxBefore = (await diagnostics(page)).camera
  const fromBlank = { x: Math.max(20, memberScreen.x - 140), y: Math.max(20, memberScreen.y - 140) }
  await page.mouse.move(box.x + fromBlank.x, box.y + fromBlank.y)
  await page.mouse.down({ button: 'left' })
  for (let index = 1; index <= 8; index += 1) {
    await page.mouse.move(
      box.x + fromBlank.x + ((memberScreen.x + 120 - fromBlank.x) * index) / 8,
      box.y + fromBlank.y + ((memberScreen.y + 120 - fromBlank.y) * index) / 8,
    )
    await page.waitForTimeout(16)
  }
  const boxDuring = await page.evaluate(() => {
    const overlay = document.querySelector('.bio-vbox-select')
    return overlay === null
      ? null
      : {
          display: getComputedStyle(overlay).display,
          label: overlay.textContent,
          width: overlay.style.width,
        }
  })
  await page.mouse.up({ button: 'left' })
  await wait(500)
  const afterBox = await diagnostics(page)
  const boxCamera = afterBox.camera
  expect(
    boxDuring !== null && boxDuring.display !== 'none' && Number.parseFloat(boxDuring.width) > 0,
    'P358-19 左键拖拽=框选矩形可见（不旋转）',
    JSON.stringify(boxDuring),
  )
  expect(
    Math.hypot(
      boxCamera.position[0] - boxBefore.position[0],
      boxCamera.position[1] - boxBefore.position[1],
      boxCamera.position[2] - boxBefore.position[2],
    ) < 1e-9,
    'P358-20 框选期间相机不动（左键没有绑定旋转）',
  )
  expect(
    (afterBox.selection?.members ?? 0) >= 1,
    'P358-21 框选选中至少一根构件',
    JSON.stringify(afterBox.selection),
  )
  expect(
    afterBox.box?.mode === 'window' || afterBox.box?.mode === 'crossing',
    'P358-22 框选模式记录 window/crossing',
    JSON.stringify(afterBox.box),
  )

  /* ── C. 从支座节点画框架到另一节点：复用既有结点 ── */
  const drawStart = await page.evaluate(async () => {
    const mod = await import('/plugins/bio-plugin-struct/viewport.js')
    return mod.viewportCommands.toggleDraw('member')
  })
  expect(drawStart.active === true, 'P358-23 进入框架点画模式', JSON.stringify(drawStart))

  const points = await page.evaluate(async () => {
    const mod = await import('/plugins/bio-plugin-struct/viewport.js')
    return {
      support: mod.viewportCommands.nodeScreenPoint([0, 0, 0]),
      target: mod.viewportCommands.nodeScreenPoint([6.1234, 0, 3.6]),
    }
  })
  expect(
    points.support !== null && points.target !== null,
    'P358-24 支座节点 / 目标节点可投影为画布坐标',
    JSON.stringify(points),
  )

  const clickCanvas = async (point) => {
    const x = box.x + point.x
    const y = box.y + point.y
    await page.mouse.move(x, y)
    await wait(120)
    await page.mouse.click(x, y)
    await wait(350)
  }
  await clickCanvas(points.support)
  const afterFirstClick = await diagnostics(page)
  expect(
    afterFirstClick.draw?.stage === 'awaiting-end' &&
      JSON.stringify(afterFirstClick.draw?.start) === JSON.stringify([0, 0, 0]),
    'P358-25 第一点吸附到支座节点（坐标 [0,0,0]）',
    JSON.stringify(afterFirstClick.draw),
  )

  // 属性浮窗在起手前已经打开；先移到目标但不点击，检查长度字段跟随光标。
  const targetX = box.x + points.target.x
  const targetY = box.y + points.target.y
  await page.mouse.move(targetX, targetY)
  await wait(200)
  const dialogInfo = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('.bio-vdraw-dialog')].filter(
      (node) => getComputedStyle(node).display !== 'none',
    )
    return visible.map((node) => {
      const numbers = [...node.querySelectorAll('input[type="number"]')]
      return {
        text: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
        length: numbers[numbers.length - 1]?.value ?? null,
      }
    })
  })
  const expectedLength = Math.hypot(6.1234, 3.6).toFixed(3)
  expect(
    dialogInfo.length === 1 && dialogInfo[0].length === expectedLength,
    'P358-26 构件属性浮窗的长度字段跟随光标（7.103…）',
    JSON.stringify(dialogInfo),
  )

  const memberRequest = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/struct/members') &&
      response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page.mouse.click(targetX, targetY)
  const memberResponse = await memberRequest
  const memberBody = await memberResponse.json()
  expect(
    memberResponse.status() === 200 && memberBody?.ok === true,
    'P358-27 新建框架成功（HTTP 200）',
    String(memberResponse.status()),
  )
  await wait(2000)
  await page.keyboard.press('Escape')
  await wait(300)

  const afterDraw = await readState(page)
  // document 是 v7：端点坐标按 `members[].joints` → `joints[].coords` 读。
  const drawDocument = afterDraw.document
  const drawCoords = new Map(
    (drawDocument?.joints ?? []).map((joint) => [joint.id, joint.coords]),
  )
  const newMember = drawDocument?.members?.find((member) => member.id === memberBody.id)
  const newMemberPoints = (newMember?.joints ?? []).map((id) => drawCoords.get(id))
  expect(
    afterDraw.nodes.length === initial.nodes.length,
    'P358-28 派生结点数不增加（没有新建重合结点）',
    `${initial.nodes.length} → ${afterDraw.nodes.length}`,
  )
  expect(
    afterDraw.members.length === initial.members.length + 1,
    'P358-29 构件数 +1（只新增被画的那根）',
    `${initial.members.length} → ${afterDraw.members.length}`,
  )
  expect(
    newMember !== undefined &&
      JSON.stringify(newMemberPoints) === JSON.stringify([[0, 0, 0], [6.1234, 0, 3.6]]),
    'P358-30 新构件端点坐标与既有结点逐位相同（未被长度预填值推离）',
    JSON.stringify(newMemberPoints),
  )
  const derivedNodes = afterDraw.members
  const columnMember = derivedNodes.find((member) => member.id === 1)
  const beamMember = derivedNodes.find((member) => member.id === 2)
  const createdDerived = derivedNodes.find((member) => member.id === memberBody.id)
  expect(
    createdDerived !== undefined &&
      columnMember !== undefined &&
      beamMember !== undefined &&
      createdDerived.nodeIds[0] === columnMember.nodeIds[0] &&
      createdDerived.nodeIds[1] === beamMember.nodeIds[1],
    'P358-31 新构件与既有构件共享派生结点 id（支座结点被复用）',
    JSON.stringify({
      column: columnMember?.nodeIds,
      beam: beamMember?.nodeIds,
      created: createdDerived?.nodeIds,
    }),
  )
  expect(
    afterDraw.document?.supports?.length === initial.document?.supports?.length,
    'P358-32 支座仍在（未被新端点替换/丢失）',
    String(afterDraw.document?.supports?.length),
  )

  const undoDraw = await page.evaluate(async () => {
    const response = await fetch('/api/struct/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    return { status: response.status, body: await response.json() }
  })
  await wait(1500)
  const afterUndoDraw = await readState(page)
  expect(
    undoDraw.status === 200 &&
      afterUndoDraw.members.length === initial.members.length &&
      afterUndoDraw.nodes.length === initial.nodes.length,
    'P358-33 一次 undo 撤销新建（构件/结点数回到画前）',
    JSON.stringify({ undo: undoDraw.status, members: afterUndoDraw.members.length }),
  )

  /* ── D. 批量删除：一次请求 / 常数重建 / 一次 undo ── */
  const batchCase = async (label, expectedCount) => {
    await selectWorkspace(page, label, `default:${label}`)
    const before = await readState(page)
    expect(
      before.members.length === expectedCount,
      `P358-34 ${expectedCount} 构件夹具已打开`,
      String(before.members.length),
    )
    const ids = before.document.members.map((member) => member.id)
    await page.evaluate(async (memberIds) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.selectMany({ members: memberIds, nodes: [] }, { mode: 'replace' })
    }, ids)
    await wait(400)
    const baseline = await diagnostics(page)
    const requestMark = requests.length
    const startedAt = Date.now()
    await page.locator('canvas').first().focus()
    await page.keyboard.press('Delete')
    // 轮询 store 的几何（不发网络）：不污染下面的 `/api/state` 计数。
    await waitUntil(
      async () =>
        await page.evaluate(async () => {
          const { store } = await import('/plugins/bio-plugin-struct/store.js')
          return (store.geometry?.members?.length ?? -1) === 0
        }),
      `批量删除 ${expectedCount}`,
      120_000,
    )
    await wait(1200)
    const elapsedMs = Date.now() - startedAt
    const final = await diagnostics(page)
    const windowRequests = requests.slice(requestMark)
    const after = await readState(page)
    const batchPosts = windowRequests.filter(
      (request) =>
        request.url.endsWith('/api/struct/members/batch-remove') && request.method === 'POST',
    )
    const singleRemoves = windowRequests.filter(
      (request) =>
        request.url.endsWith('/api/struct/members') &&
        request.method === 'POST',
    )
    const singleReferenceReads = windowRequests.filter(
      (request) => request.url.includes('/api/struct/member-references?id='),
    )
    const batchReferenceReads = windowRequests.filter(
      (request) => request.url.includes('/api/struct/member-references?ids='),
    )
    const stateReads = windowRequests.filter((request) => request.url.includes('/api/state?'))
    const rebuilds = final.controls.modelRebuilds - baseline.controls.modelRebuilds
    expect(batchPosts.length === 1, `P358-35 批量删除 ${expectedCount}：只发 1 个 batch-remove`, String(batchPosts.length))
    expect(singleRemoves.length === 0, `P358-36 批量删除 ${expectedCount}：没有逐根 remove POST`, String(singleRemoves.length))
    expect(
      singleReferenceReads.length === 0 && batchReferenceReads.length === 1,
      `P358-37 批量删除 ${expectedCount}：引用清单一次批量查`,
      JSON.stringify({ single: singleReferenceReads.length, batch: batchReferenceReads.length }),
    )
    expect(
      stateReads.length <= 2,
      `P358-38 批量删除 ${expectedCount}：/api/state 请求数为常数（≤2）`,
      String(stateReads.length),
    )
    expect(
      rebuilds <= 2,
      `P358-39 批量删除 ${expectedCount}：模型重建次数为常数（≤2，不随 N 增长）`,
      String(rebuilds),
    )
    expect(after.members.length === 0, `P358-40 批量删除 ${expectedCount}：构件已全部删除`, String(after.members.length))
    note(`  批量删除 ${expectedCount} 耗时 ${elapsedMs} ms；state 请求 ${stateReads.length}；模型重建 ${rebuilds} 次`)

    const undo = await page.evaluate(async () => {
      const response = await fetch('/api/struct/undo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      return { status: response.status, body: await response.json() }
    })
    await wait(1800)
    const restored = await readState(page)
    expect(
      undo.status === 200 && restored.members.length === expectedCount,
      `P358-41 批量删除 ${expectedCount}：一次 undo 恢复全部`,
      JSON.stringify({ undo: undo.status, members: restored.members.length }),
    )
    return { expectedCount, elapsedMs, stateReads: stateReads.length, rebuilds }
  }

  const batch100 = await batchCase(BENCH_100_WS, 100)
  const batch1000 = await batchCase(BENCH_1000_WS, 1000)
  expect(
    batch1000.rebuilds <= 2 && batch100.rebuilds <= 2,
    'P358-42 100 与 1000 构件删除的重建次数相同（与 N 无关）',
    JSON.stringify({ batch100, batch1000 }),
  )

  /* ── D2. 右键纪律：平台默认禁用原生菜单，自定义菜单仍可用 ── */
  const contextPrevented = await page.evaluate(() => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    document.querySelector('.bio-shell')?.dispatchEvent(event)
    return event.defaultPrevented
  })
  expect(contextPrevented === true, 'P358-44 平台默认阻止浏览器原生右键菜单')
  const contextCanvasBox = await page.locator('canvas').first().boundingBox()
  if (contextCanvasBox !== null) {
    const cx = contextCanvasBox.x + contextCanvasBox.width / 2
    const cy = contextCanvasBox.y + contextCanvasBox.height / 2
    await page.mouse.move(cx, cy)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(cx + 90, cy + 30, { steps: 12 })
    await page.mouse.up({ button: 'right' })
    await page.waitForTimeout(250)
    expect(!(await page.locator('.bio-vcontext-menu').isVisible().catch(() => false)), 'P358-45 右键拖拽结束不弹自定义菜单')
    await page.mouse.click(cx, cy, { button: 'right' })
    await page.waitForTimeout(250)
    expect(await page.locator('.bio-vcontext-menu').isVisible().catch(() => false), 'P358-46 右键点击仍弹自定义菜单')
    await page.keyboard.press('Escape')
  }

  /* ── E. 控制台 ── */
  expect(errors.length === 0, 'P358-43 浏览器 console / pageerror 0 error', errors.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer().catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP358 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P358 验收日志（结构视口 CAD3D 手感 / 节点复用 / 批量删除）',
    '',
    ...log,
    '',
    '## 检查清单',
    ...checks.map(
      (check) =>
        `- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? `：${check.detail}` : ''}`,
    ),
    '',
  ].join('\n'),
  'utf8',
)
if (failed > 0) exitCode = 1
process.exitCode = exitCode
