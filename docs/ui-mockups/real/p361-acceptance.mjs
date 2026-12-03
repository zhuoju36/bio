/**
 * P361 真机验收：局部坐标轴显示 + u/v/w 方向名。
 *
 * 自起演示服务（`BIO_PROFILE=struct`，隔离 `/tmp/p361-*`），真实 Chromium +
 * WebGL。夹具 = 门式刚架 + 面 + 体块 + 连接 + **1000 根附加框架**
 * （性能段：1000 个对象的局部轴仍是一个 LineSegments），并给左侧支座加
 * 45° 局部轴（节点局部轴的自定义方向判据）。
 *
 * 覆盖（≥40 断言）：
 *  A. 视图页四个按钮：节点 / 框架 / 面 / 体块，分别落在「点显示 / 框架显示 /
 *     面显示 / 体块显示」组；小按钮、初始未勾选；
 *  B. 每个按钮独立开关：打开只建自己那一类批次，关闭后批次消失；四个可同时开；
 *  C. 颜色与方向：u 红 / v 绿 / w 蓝写进顶点色；框架 u 沿 i→j、面 w 是法向、
 *     体块 u 沿顶点 1→2、节点自定义轴按支座 45°；三者右手正交；
 *  D. 屏幕长度：约 18 px；滚轮缩放前后像素长度基本不变；
 *  E. 隐藏过滤：隐藏构件 / 框架隐藏 / 面隐藏 / 体块隐藏 / 点显示关闭 → 对应
 *     局部轴不画，其它类别不受影响；
 *  F. 结果视图（变形）不画局部轴（本轮明确只画原始结构），切回原始恢复；
 *  G. 刷新持久化：四个开关进 localStorage，reload 后开关与批次都还在；
 *  H. u/v/w 文案：支座局部轴对话框三行、构件方向属性、框架/面荷载局部方向
 *     下拉都是 u/v/w；全局方向仍是 X/Y/Z；
 *  I. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p361-acceptance.mjs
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
const PORT = Number(process.env.BIO_P361_PORT ?? 5510)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p361-acc-data'
const WORKSPACE_DIR = '/tmp/p361-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'p361-verify-log.txt')
const EXTRA_FRAMES = 1000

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/服务可能正在切换或请求在途。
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
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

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
    FEMRS_MODULE: FEMRS,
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

/* ─────────────────── 夹具：四类对象 + 1000 框架 ─────────────────── */

/**
 * 往 v7 文档里追加 joints（夹具坐标 → joint id），返回按顺序的 id。
 *
 * `nextJointId` 是独立水位线；夹具一次建完再交给工作台打开，不经过任何
 * 旧版本文档迁移。
 */
function addJoints(document, points) {
  const ids = []
  for (const coords of points) {
    const id = document.nextJointId
    document.joints.push({ id, coords })
    document.nextJointId = id + 1
    ids.push(id)
  }
  return ids
}

/**
 * 门式刚架 + 面 + 体块 + 连接（P349 同一夹具）+ 1000 根短柱。
 *
 * 1000 根短柱只为一件事：证明"对象多时仍是一个批次"，不是逐对象 1 个
 * three 对象。它们不参与求解（本脚本不求解），所以不影响结果视图的语义。
 */
function acceptanceDocument() {
  const workspace = buildWorkspace(WORKSPACE)
  const document = structuredClone(workspace.document)
  const materialId = document.materials[0].id
  const frameSectionId = document.members[0]?.sectionId ?? document.frameSections[0]?.id
  document.materials.push({
    id: 2,
    name: 'Q355',
    kind: 'steel',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
  })
  document.surfaceSections = [{ id: 60, name: '板 t=150', params: { thickness: 0.15 } }]
  // 面 / 体块 / 连接：与 P349 同一份，保证四类对象都存在（v7 只写 joints）。
  document.members.push(
    {
      id: 5,
      kind: 'surface',
      name: 'S1',
      sectionId: 60,
      materialId,
      joints: addJoints(document, [
        [10, 0, 0],
        [11, 0, 0],
        [11, 1, 0],
        [10, 1, 0],
      ]),
    },
    {
      id: 6,
      kind: 'solid',
      name: 'V1',
      materialId,
      joints: addJoints(document, [
        [20, 0, 0],
        [21, 0, 0],
        [21, 1, 0],
        [20, 1, 0],
        [20, 0, 1],
        [21, 0, 1],
        [21, 1, 1],
        [20, 1, 1],
      ]),
    },
  )
  // v7：连接并入 members（kind:'link'），用 joints + stiffness 表达。
  document.members.push({
    id: 12,
    kind: 'link',
    name: 'L1',
    joints: addJoints(document, [
      [30, 0, 0],
      [30, 0, 1],
    ]),
    stiffness: [0, 0, 1e6, 0, 0, 0],
  })
  // 注意：实体单元与支座局部轴（ADR-0027）**互斥**（实体结点转动分量由
  // 内核自动约束，按全局分量判定）。主夹具要同时测体块，所以这里不给支座
  // 加 axes；节点局部轴的自定义 45° 方向放到最后的第二份文档里单独验证。
  // 1000 根短柱，按 40 × 25 网格铺在 +X/+Y 远处；每根 2 m 高。
  const baseId = 1000
  for (let index = 0; index < EXTRA_FRAMES; index += 1) {
    const gx = index % 40
    const gy = Math.floor(index / 40)
    const x = 100 + gx * 3
    const y = 100 + gy * 3
    document.members.push({
      id: baseId + index,
      kind: 'frame',
      name: `P${index + 1}`,
      sectionId: frameSectionId,
      materialId,
      joints: addJoints(document, [
        [x, y, 0],
        [x, y, 2],
      ]),
    })
  }
  document.nextId = 5000
  return document
}

/**
 * 第二份文档：只有门式刚架 + 左侧支座 45° 局部轴，**没有实体 / 面**。
 *
 * ADR-0027 的数据层门禁：实体单元与支座局部轴互斥（实体结点转动分量自动
 * 约束按全局分量判定）。所以节点局部轴的真实斜向基必须在一份不带体块的
 * 文档上验证——这正是本脚本最后一段做的事。
 */
function axesOnlyDocument() {
  const workspace = buildWorkspace(WORKSPACE)
  const document_ = structuredClone(workspace.document)
  const s = Math.SQRT1_2
  document_.supports[0].axes = {
    x: [s, s, 0],
    y: [-s, s, 0],
    z: [0, 0, 1],
  }
  return document_
}

const OBJECT_COMMANDS = [
  ['node', 'struct.view.localAxes.node', '视图'],
  ['frame', 'struct.view.localAxes.frame', '视图'],
  ['surface', 'struct.view.localAxes.surface', '视图'],
  ['solid', 'struct.view.localAxes.solid', '视图'],
]

const ALL_LOCAL_AXIS_IDS = OBJECT_COMMANDS.map(([, id]) => id)

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  note(`演示服务已启动：${BASE}`)
  expect(true, 'A0 演示服务启动（BIO_PROFILE=struct）')

  const opened = await postJson('/api/struct/open', {
    document: acceptanceDocument(),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, 'A0 夹具严格打开', opened.text.slice(0, 300))
  if (opened.status !== 200) throw new Error(`夹具打开失败：${opened.text}`)

  const state = await getJson(`/api/state?workspace=${WORKSPACE}`)
  expect(state.status === 200, 'A0 /api/state 可读', String(state.status))
  // `/api/state.projectDocument` 是 v7：几何从 `joints` 读。
  const document_ = state.json?.projectDocument
  const expectedFrames = (document_?.members ?? []).filter((member) => member.kind === 'frame').length
  const expectedSurfaces = (document_?.members ?? []).filter((member) => member.kind === 'surface').length
  const expectedSolids = (document_?.members ?? []).filter((member) => member.kind === 'solid').length
  const expectedNodes = (state.json?.nodes ?? []).length
  expect(expectedFrames === 4 + EXTRA_FRAMES, 'A0 夹具含 1004 根框架', String(expectedFrames))
  expect(expectedSurfaces === 1 && expectedSolids === 1, 'A0 夹具含 1 面 + 1 体块', `${expectedSurfaces}/${expectedSolids}`)
  expect(expectedNodes > 2000, 'A0 夹具结点数（含 1000 框架端点）', String(expectedNodes))

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const selectTab = async (id) => {
    await tab(id).click()
    await wait(200)
  }
  const clickCommand = async (id) => {
    const button = command(id)
    await button.waitFor({ state: 'visible', timeout: 15000 })
    await button.click({ force: true })
    await wait(260)
  }
  const pressed = async (id) => (await command(id).getAttribute('aria-pressed')) === 'true'
  const groupOf = (id) =>
    command(id).evaluate((button) => {
      const group = button.closest('.bio-shell-ribbon-group')
      return group?.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? ''
    })
  const selectObjects = async (detail) => {
    await page.evaluate((payload) => {
      window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: payload }))
    }, detail)
    await wait(450)
  }
  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        showNodeLocalAxes: store.showNodeLocalAxes,
        showFrameLocalAxes: store.showFrameLocalAxes,
        showSurfaceLocalAxes: store.showSurfaceLocalAxes,
        showSolidLocalAxes: store.showSolidLocalAxes,
        showNodes: store.showNodes,
        displayMode: store.displayMode,
        surfaceDisplayMode: store.surfaceDisplayMode,
        solidDisplayMode: store.solidDisplayMode,
        resultView: store.resultView,
      }
    })
  const readDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.localAxisDiagnostics()
    })
  const waitDiagnostics = async (label, predicate, timeout = 20000) => {
    const value = await waitUntil(async () => {
      const data = await readDiagnostics()
      return data !== null && predicate(data) ? data : false
    }, label, timeout)
    return value
  }
  const setStore = (code) =>
    page.evaluate(async (source) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      // eslint-disable-next-line no-new-func
      new Function('store', source)(store)
    }, code)
  const closeDialog = async () => {
    // 原生 <select> 展开时 Esc 只关下拉，不关对话框；一律点关闭按钮。
    const close = page.locator('.bio-dialog-layer .bio-dialog .bio-dialog-close').first()
    if ((await close.count()) > 0) await close.click({ force: true })
    else await page.keyboard.press('Escape')
    // 改过坐标系的荷载对话框会弹「修改还没保存，确定关闭？」确认框；
    // 点主操作（最后一个按钮）丢弃草稿。
    await wait(300)
    if ((await page.locator('.bio-message-actions').count()) > 0) {
      await page.locator('.bio-message-actions button').last().click({ force: true })
    }
    await waitUntil(
      async () => (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0,
      '关闭对话框',
      15000,
    )
  }

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await command('struct.view.localAxes.node').count()) === 1,
    '局部轴命令注册',
    30000,
  )
  await waitUntil(async () => (await readStore()).displayMode !== undefined, 'store 就绪', 30000)
  await waitUntil(
    async () => {
      const data = await readDiagnostics()
      return data !== null
    },
    '局部轴诊断可用',
    30000,
  )
  await wait(500)
  expect(true, 'A1 页面外壳 + 功能区 + 视口加载完成')

  /* ═══════════ A. 四个按钮：存在 / 分组 / 小按钮 / 初始未勾选 ═══════════ */
  await selectTab('view')
  for (const [category, id, groupLabel] of OBJECT_COMMANDS) {
    expect((await command(id).count()) === 1, `A2 ${category} 局部轴按钮存在`)
    const label = (await command(id).innerText()).replace(/\s+/g, '')
    expect(/局部轴/.test(label), `A2 ${category} 按钮文字含「局部轴」`, label)
    const className = String(await command(id).getAttribute('class'))
    expect(className.includes('is-small'), `A2 ${category} 是小按钮`, className)
    expect((await groupOf(id)) === groupLabel, `A3 ${category} 按钮在「${groupLabel}」组`, await groupOf(id))
    expect((await pressed(id)) === false, `A4 ${category} 初始未勾选`)
    const title = String(await command(id).getAttribute('title'))
    expect(title.includes('u/v/w'), `A4 ${category} tooltip 写明 u/v/w`, title)
  }
  const before = await readStore()
  expect(
    before.showNodeLocalAxes === false &&
      before.showFrameLocalAxes === false &&
      before.showSurfaceLocalAxes === false &&
      before.showSolidLocalAxes === false,
    'A5 四个开关默认全关',
    JSON.stringify(before),
  )
  const initial = await readDiagnostics()
  expect(initial !== null && initial.totalDrawCalls === 0, 'A5 默认不建任何局部轴批次', JSON.stringify(initial))
  expect(
    Object.values(initial?.categories ?? {}).every((item) => item.count === 0 && item.drawCalls === 0),
    'A5 默认四类 count 都是 0',
  )

  /* ═══════════ B. 独立开关 + 批次 ═══════════ */
  // 节点：打开 → 只建节点批次。
  await selectTab('nodes')
  await selectTab('nodes')
  await clickCommand('struct.view.localAxes.node')
  expect((await readStore()).showNodeLocalAxes === true, 'B1 打开节点局部轴写 store')
  expect((await pressed('struct.view.localAxes.node')) === true, 'B1 节点按钮勾选')
  let diag = await waitDiagnostics('节点局部轴批次', (data) => data.categories.node.drawCalls === 1)
  expect(diag.categories.node.count === expectedNodes, 'B1 节点批次包含全部节点', `${diag.categories.node.count}/${expectedNodes}`)
  expect(diag.categories.node.drawCalls === 1, 'B1 节点 1 个 draw call')
  expect(diag.categories.node.vertexCount === expectedNodes * 6, 'B1 每个节点 6 个顶点')
  expect(
    diag.categories.frame.drawCalls === 0 &&
      diag.categories.surface.drawCalls === 0 &&
      diag.categories.solid.drawCalls === 0,
    'B1 节点开关不影响其它三类',
  )
  // 没有自定义支座轴时，节点局部基 = 全局（ADR-0027 的缺省语义）：u=X/v=Y/w=Z。
  // 真正的 45° 自定义轴在最后第二份文档里验证（实体与支座轴互斥）。
  const nodeSample = diag.categories.node.sample
  expect(
    Math.abs(nodeSample.u[0] - 1) < 1e-9 &&
      Math.abs(nodeSample.u[1]) < 1e-9 &&
      Math.abs(nodeSample.u[2]) < 1e-9,
    'B2 无自定义轴时节点 u = 全局 X',
    JSON.stringify(nodeSample.u),
  )
  expect(
    Math.abs(nodeSample.v[1] - 1) < 1e-9 && Math.abs(nodeSample.w[2] - 1) < 1e-9,
    'B2 无自定义轴时节点 v=Y / w=Z',
    JSON.stringify({ v: nodeSample.v, w: nodeSample.w }),
  )
  expect(orthonormalRightHanded(nodeSample.u, nodeSample.v, nodeSample.w), 'B2 节点 u/v/w 右手单位正交基')
  // 关闭节点 → 批次消失。
  await selectTab('nodes')
  await clickCommand('struct.view.localAxes.node')
  diag = await waitDiagnostics('关闭节点局部轴', (data) => data.categories.node.drawCalls === 0)
  expect((await readStore()).showNodeLocalAxes === false, 'B3 关闭节点局部轴写 store')
  expect(diag.categories.node.count === 0, 'B3 关闭后不建节点批次')
  expect(diag.totalDrawCalls === 0, 'B3 关闭后全场景 0 个局部轴批次')

  // 框架：1000+ 根仍一个批次。
  await selectTab('frames')
  await clickCommand('struct.view.localAxes.frame')
  diag = await waitDiagnostics('框架局部轴批次', (data) => data.categories.frame.drawCalls === 1)
  expect(diag.categories.frame.count === expectedFrames, 'B4 框架批次 = 全部框架（含 1000 根附加柱）', `${diag.categories.frame.count}/${expectedFrames}`)
  expect(diag.categories.frame.drawCalls === 1, 'B4 1004 根框架只有 1 个 draw call')
  expect(diag.categories.frame.vertexCount === expectedFrames * 6, 'B4 每根框架 6 个顶点')
  expect(diag.categories.node.drawCalls === 0 && diag.categories.surface.drawCalls === 0 && diag.categories.solid.drawCalls === 0, 'B4 框架开关不影响其它三类')

  // 面 / 体块：各一个批次，各自独立。
  await selectTab('surfaces')
  await clickCommand('struct.view.localAxes.surface')
  diag = await waitDiagnostics('面局部轴批次', (data) => data.categories.surface.drawCalls === 1)
  expect(diag.categories.surface.count === expectedSurfaces, 'B5 面批次 = 全部面', `${diag.categories.surface.count}/${expectedSurfaces}`)
  expect(diag.categories.frame.drawCalls === 1 && diag.categories.surface.drawCalls === 1, 'B5 面与框架可同时开')
  await selectTab('solids')
  await clickCommand('struct.view.localAxes.solid')
  diag = await waitDiagnostics('体块局部轴批次', (data) => data.categories.solid.drawCalls === 1)
  expect(diag.categories.solid.count === expectedSolids, 'B6 体块批次 = 全部体块', `${diag.categories.solid.count}/${expectedSolids}`)
  expect(diag.totalDrawCalls === 3, 'B6 三类同时开 = 3 个 draw call', String(diag.totalDrawCalls))
  // 再打开节点 → 四个批次。
  await selectTab('nodes')
  await clickCommand('struct.view.localAxes.node')
  diag = await waitDiagnostics('四类局部轴同时开', (data) => data.totalDrawCalls === 4)
  expect(diag.totalDrawCalls === 4, 'B7 四类同时开 = 4 个 draw call（不是逐对象）', String(diag.totalDrawCalls))
  expect(diag.groupObjects === 4, 'B7 场景里只有 4 个局部轴对象', String(diag.groupObjects))

  /* ═══════════ C. 颜色 / 方向 / 右手基 ═══════════ */
  const frameSample = diag.categories.frame.sample
  // 几何直接从文档 v7 的 `joints` 读；`/api/state.members` 是派生单元行，
  // 早已没有 from / to 字段。
  const frameMember = (document_?.members ?? []).find((item) => item.kind === 'frame')
  const frameExpected = frameMemberFromTo(state.json, document_, frameMember)
  const uDot = dot3(frameSample.u, frameExpected)
  expect(uDot > 0.999, 'C1 框架 u 沿 i→j（不是截面向量）', `${uDot.toFixed(6)} / ${JSON.stringify(frameSample.u)}`)
  expect(orthonormalRightHanded(frameSample.u, frameSample.v, frameSample.w), 'C1 框架 u/v/w 右手单位正交基')
  const surfaceSample = diag.categories.surface.sample
  const surfaceMember = (document_?.members ?? []).find((item) => item.kind === 'surface')
  const surfaceNormal = plateNormalOf(memberCoords(document_, surfaceMember))
  expect(dot3(surfaceSample.w, surfaceNormal) > 0.999, 'C2 面 w = 面法向（1→2 × …）', JSON.stringify(surfaceSample.w))
  expect(orthonormalRightHanded(surfaceSample.u, surfaceSample.v, surfaceSample.w), 'C2 面 u/v/w 右手单位正交基')
  const solidSample = diag.categories.solid.sample
  expect(
    Math.abs(solidSample.origin[0] - 20.5) < 1e-9 &&
      Math.abs(solidSample.origin[1] - 0.5) < 1e-9 &&
      Math.abs(solidSample.origin[2] - 0.5) < 1e-9,
    'C3 体块轴画在体块中心',
    JSON.stringify(solidSample.origin),
  )
  expect(
    Math.abs(solidSample.u[0] - 1) < 1e-9 &&
      Math.abs(solidSample.u[1]) < 1e-9 &&
      Math.abs(solidSample.u[2]) < 1e-9,
    'C3 体块 u 沿顶点 1→2（+X）',
    JSON.stringify(solidSample.u),
  )
  expect(orthonormalRightHanded(solidSample.u, solidSample.v, solidSample.w), 'C3 体块 u/v/w 右手单位正交基')
  // 顶点色：前 6 个顶点 = u/v/w 各两端，前三个是 u 红、接着 v 绿、再 w 蓝。
  const colors = frameSample.colors
  // 顶点顺序：u 起/止（0–5）、v 起/止（6–11）、w 起/止（12–17）。
  const uRed = colors[0] > colors[1] && colors[0] > colors[2]
  const vGreen = colors[7] > colors[6] && colors[7] > colors[8]
  const wBlue = colors[14] > colors[12] && colors[14] > colors[13]
  expect(uRed && vGreen && wBlue, 'C4 顶点色：u 红 / v 绿 / w 蓝', JSON.stringify(colors.slice(0, 15)))
  const nodeSampleAgain = diag.categories.node.sample
  const nodeRed = nodeSampleAgain.colors[0] > nodeSampleAgain.colors[1] && nodeSampleAgain.colors[0] > nodeSampleAgain.colors[2]
  expect(nodeRed, 'C4 节点轴同样是 u 红')

  /* ═══════════ D. 屏幕长度恒定 ═══════════ */
  const lengthBefore = diag.categories.frame.screenLengthPx
  expect(lengthBefore > 10 && lengthBefore < 30, 'D1 框架短线约 18 px', lengthBefore.toFixed(1))
  const canvas = await page.locator('.bio-viewport canvas').first().boundingBox()
  if (canvas === null) throw new Error('找不到画布')
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  await page.mouse.wheel(0, -800)
  await wait(600)
  let diagZoom = await readDiagnostics()
  expect(
    diagZoom.categories.frame.screenLengthPx > 10 && diagZoom.categories.frame.screenLengthPx < 30,
    'D2 放大后短线仍约 18 px',
    diagZoom.categories.frame.screenLengthPx.toFixed(1),
  )
  expect(
    Math.abs(diagZoom.categories.frame.screenLengthPx - lengthBefore) < 4,
    'D2 放大前后屏幕长度差 < 4 px',
    `${lengthBefore.toFixed(1)} → ${diagZoom.categories.frame.screenLengthPx.toFixed(1)}`,
  )
  await page.mouse.wheel(0, 1600)
  await wait(600)

  /* ═══════════ E. 隐藏过滤 ═══════════ */
  // 外露：先记录当前四类 count。
  diag = await waitDiagnostics('隐藏前四类批次', (data) => data.totalDrawCalls === 4)
  const counts = {
    node: diag.categories.node.count,
    frame: diag.categories.frame.count,
    surface: diag.categories.surface.count,
    solid: diag.categories.solid.count,
  }
  // 隐藏一根框架：框架 count −1，其它不变。
  const firstFrameId = (document_?.members ?? []).find((item) => item.kind === 'frame')?.id
  await setStore(`store.setHiddenMembers(new Set([${firstFrameId}]))`)
  diag = await waitDiagnostics('隐藏一根框架', (data) => data.categories.frame.count === counts.frame - 1)
  expect(diag.categories.frame.count === counts.frame - 1, 'E1 隐藏构件后它自己的局部轴不画', `${diag.categories.frame.count}/${counts.frame}`)
  expect(diag.categories.node.count === counts.node && diag.categories.surface.count === counts.surface && diag.categories.solid.count === counts.solid, 'E1 隐藏构件不影响其它类别')
  await setStore('store.setHiddenMembers(new Set())')
  await waitDiagnostics('恢复隐藏框架', (data) => data.categories.frame.count === counts.frame)

  // 框架显示 = 隐藏：框架 count 0，其它不变。
  await setStore("store.setDisplayMode('hidden')")
  diag = await waitDiagnostics('框架隐藏', (data) => data.categories.frame.count === 0)
  expect(diag.categories.frame.count === 0 && diag.categories.frame.drawCalls === 0, 'E2 框架显示=隐藏 → 框架局部轴不画')
  expect(diag.categories.node.count === counts.node && diag.categories.surface.count === counts.surface && diag.categories.solid.count === counts.solid, 'E2 框架隐藏不影响节点/面/体块')
  await setStore("store.setDisplayMode('wire')")
  await waitDiagnostics('恢复框架显示', (data) => data.categories.frame.count === counts.frame)
  // 点显示关闭：节点 count 0。
  await setStore('store.setShowNodes(false)')
  diag = await waitDiagnostics('点显示关闭', (data) => data.categories.node.count === 0)
  expect(diag.categories.node.count === 0, 'E3 点显示关闭 → 节点局部轴不画')
  expect(diag.categories.frame.count === counts.frame, 'E3 点显示关闭不影响框架')
  await setStore('store.setShowNodes(true)')
  await waitDiagnostics('恢复点显示', (data) => data.categories.node.count === counts.node)
  // 面隐藏：面 count 0。
  await setStore("store.setSurfaceDisplayMode('hidden')")
  diag = await waitDiagnostics('面隐藏', (data) => data.categories.surface.count === 0)
  expect(diag.categories.surface.count === 0, 'E4 面显示=隐藏 → 面局部轴不画')
  expect(diag.categories.frame.count === counts.frame, 'E4 面隐藏不影响框架')
  await setStore("store.setSurfaceDisplayMode('wire')")
  await waitDiagnostics('恢复面显示', (data) => data.categories.surface.count === counts.surface)
  // 体块隐藏：体块 count 0。
  await setStore("store.setSolidDisplayMode('hidden')")
  diag = await waitDiagnostics('体块隐藏', (data) => data.categories.solid.count === 0)
  expect(diag.categories.solid.count === 0, 'E5 体块显示=隐藏 → 体块局部轴不画')
  expect(diag.categories.frame.count === counts.frame, 'E5 体块隐藏不影响框架')
  await setStore("store.setSolidDisplayMode('show')")
  await waitDiagnostics('恢复体块显示', (data) => data.categories.solid.count === counts.solid)
  // 隐藏面 / 体块对象本身也要过滤。
  await setStore('store.setHiddenMembers(new Set([5, 6]))')
  diag = await waitDiagnostics('隐藏面与体块', (data) => data.categories.surface.count === counts.surface - 1 && data.categories.solid.count === counts.solid - 1)
  expect(diag.categories.surface.count === counts.surface - 1 && diag.categories.solid.count === counts.solid - 1, 'E6 隐藏面/体块后它们自己的局部轴不画')
  await setStore('store.setHiddenMembers(new Set())')
  await waitDiagnostics('恢复面与体块', (data) => data.categories.surface.count === counts.surface && data.categories.solid.count === counts.solid)

  /* ═══════════ F. 结果视图不画 / 切回恢复 ═══════════ */
  await setStore("store.setResultView('deformation')")
  diag = await waitDiagnostics('变形视图不画局部轴', (data) => data.resultView === 'deformation')
  expect(diag.totalDrawCalls === 0, 'F1 变形视图不画局部轴（本轮只画原始结构）', JSON.stringify(diag))
  await setStore("store.setResultView('none')")
  diag = await waitDiagnostics('回到原始结构恢复局部轴', (data) => data.totalDrawCalls === 4)
  expect(diag.categories.frame.count === counts.frame && diag.categories.node.count === counts.node, 'F2 切回原始结构四类批次恢复')

  /* ═══════════ H. u/v/w 文案 ═══════════ */
  // H1：构件方向属性行。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.select({ kind: 'member', id: 1 })
    store.setSelectedMembers?.([1])
  })
  await selectObjects({ members: [1], nodes: [], links: [] })
  await wait(500)
  let properties = await page.locator('.bio-slot-right .bio-properties').innerText().catch(() => '')
  expect(properties.includes('局部：u 沿轴 · v 横向 · w 竖向'), 'H1 构件方向属性显示 u/v/w', properties.slice(0, 120))
  expect(!properties.includes('局部：x 沿轴'), 'H1 不再出现「局部：x 沿轴」')

  // H2：节点局部轴对话框三行。
  await selectTab('nodes')
  await selectObjects({ members: [], nodes: [1], links: [] })
  await clickCommand('struct.assign.node-axes')
  await waitUntil(
    async () => (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 1,
    '节点局部轴对话框',
    15000,
  )
  const axesDialog = await page.locator('.bio-dialog-layer .bio-dialog').first().innerText()
  expect(axesDialog.includes('局部 u 方向'), 'H2 支座局部轴对话框标题行是「局部 u 方向」', axesDialog.slice(0, 120))
  expect(/u\s+\[/.test(axesDialog) && /v\s+\[/.test(axesDialog) && /w\s+\[/.test(axesDialog), 'H2 预览三行是 u / v / w')
  expect(!/局部 X 方向/.test(axesDialog), 'H2 不再出现「局部 X 方向」')
  await closeDialog()

  // H3：框架荷载局部方向下拉 v/w；整体仍是 X/Y/Z。
  await selectTab('load')
  await selectObjects({ members: [1], nodes: [], links: [] })
  await clickCommand('struct.load.apply.frame')
  await waitUntil(
    async () => (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 1,
    '框架荷载对话框',
    15000,
  )
  const lineLocalOptions = await page
    .locator('.bio-dialog-layer .load-direction option')
    .allTextContents()
  expect(lineLocalOptions.some((text) => text.includes('局部 w')), 'H3 框架荷载局部方向含 w', lineLocalOptions.join(' / '))
  expect(lineLocalOptions.some((text) => text.includes('局部 v')), 'H3 框架荷载局部方向含 v', lineLocalOptions.join(' / '))
  expect(!lineLocalOptions.some((text) => /局部 z|局部 y/.test(text)), 'H3 不再出现局部 y/z', lineLocalOptions.join(' / '))
  await page.locator('.bio-dialog-layer .load-coordinate').selectOption('global')
  await wait(300)
  const lineGlobalOptions = await page
    .locator('.bio-dialog-layer .load-direction option')
    .allTextContents()
  expect(lineGlobalOptions.some((text) => text.includes('整体 X')), 'H3 整体方向仍是 X/Y/Z', lineGlobalOptions.join(' / '))
  await closeDialog()

  // H4：面荷载局部方向 u/v/w；整体仍是 X/Y/Z。
  await selectObjects({ members: [5], nodes: [], links: [] })
  await clickCommand('struct.load.apply.surface')
  await waitUntil(
    async () => (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 1,
    '面荷载对话框',
    15000,
  )
  // 面荷载默认坐标系就是 local（法向 w 是指向板外的主流用法）：初始选项
  // 必须是 u/v/w；再切到整体，证明全局仍是 X/Y/Z。
  const surfaceLocalOptions = await page
    .locator('.bio-dialog-layer .load-direction option')
    .allTextContents()
  expect(
    surfaceLocalOptions.some((text) => text.includes('局部 u')) &&
      surfaceLocalOptions.some((text) => text.includes('局部 v')) &&
      surfaceLocalOptions.some((text) => text.includes('局部 w')),
    'H4 面荷载局部方向是 u/v/w',
    surfaceLocalOptions.join(' / '),
  )
  expect(!surfaceLocalOptions.some((text) => /^[XYZ]/.test(text.trim())), 'H4 面荷载局部方向不再显示 X/Y/Z', surfaceLocalOptions.join(' / '))
  await page.locator('.bio-dialog-layer .load-coordinate').selectOption('global')
  await wait(300)
  const surfaceGlobalOptions = await page
    .locator('.bio-dialog-layer .load-direction option')
    .allTextContents()
  expect(
    surfaceGlobalOptions.some((text) => text.includes('Z（竖向 / 法向）')) &&
      surfaceGlobalOptions.some((text) => text.trim() === 'Y') &&
      surfaceGlobalOptions.some((text) => text.trim() === 'X'),
    'H4 面荷载整体方向保持 X/Y/Z',
    surfaceGlobalOptions.join(' / '),
  )
  await closeDialog()

  // 截图：四类轴同时开 + 对话框文案各一张。
  await selectTab('view')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p361-01-local-axes-all.png` })
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p361-02-ribbon-view.png` })

  /* ═══════════ G. 刷新持久化 ═══════════ */
  // 固定为 node + surface 开、frame + solid 关；reload 后必须保持。
  await setStore("store.setShowLocalAxes('node', true)")
  await setStore("store.setShowLocalAxes('surface', true)")
  await setStore("store.setShowLocalAxes('frame', false)")
  await setStore("store.setShowLocalAxes('solid', false)")
  await wait(400)
  diag = await readDiagnostics()
  expect(diag.categories.node.drawCalls === 1 && diag.categories.surface.drawCalls === 1, 'G1 reload 前 node+surface 批次在')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    'reload 后功能区',
    30000,
  )
  await waitUntil(
    async () => (await command('struct.view.localAxes.node').count()) === 1,
    'reload 后命令注册',
    30000,
  )
  await waitUntil(
    async () => {
      const data = await readDiagnostics()
      return data !== null && data.categories.node.count > 0
    },
    'reload 后局部轴恢复',
    30000,
  )
  const reloaded = await readStore()
  expect(reloaded.showNodeLocalAxes === true && reloaded.showSurfaceLocalAxes === true, 'G2 reload 后开关保持（localStorage）')
  expect(reloaded.showFrameLocalAxes === false && reloaded.showSolidLocalAxes === false, 'G2 reload 后关闭的两个仍关')
  const reloadedDiag = await readDiagnostics()
  expect(reloadedDiag.categories.node.drawCalls === 1 && reloadedDiag.categories.surface.drawCalls === 1, 'G2 reload 后 node+surface 批次恢复')
  expect(reloadedDiag.categories.frame.drawCalls === 0 && reloadedDiag.categories.solid.drawCalls === 0, 'G2 reload 后未开的类别仍不画')
  await selectTab('view')
  expect((await pressed('struct.view.localAxes.node')) === true, 'G3 reload 后节点按钮勾选')
  expect((await pressed('struct.view.localAxes.surface')) === true, 'G3 reload 后面按钮勾选')
  expect((await pressed('struct.view.localAxes.frame')) === false, 'G3 reload 后框架按钮未勾选')

  /* ═══════════ G4/H5. 第二份文档：节点自定义 45° 局部轴 ═══════════ */
  const axesOpened = await postJson('/api/struct/open', {
    document: axesOnlyDocument(),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(axesOpened.status === 200 && axesOpened.json?.ok === true, 'G4 第二份文档（支座 45° 轴、无体块）打开', axesOpened.text.slice(0, 200))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await command('struct.view.localAxes.node').count()) === 1,
    '第二份文档命令注册',
    30000,
  )
  await waitUntil(
    async () => {
      const data = await readDiagnostics()
      return data !== null && data.categories.node.count > 0
    },
    '第二份文档节点局部轴恢复',
    30000,
  )
  const axesState = await getJson(`/api/state?workspace=${WORKSPACE}`)
  expect((axesState.json?.nodes ?? []).length > 0, 'G4 第二份文档派生成功（支座轴不再与实体互斥）', String(axesState.json?.nodes?.length))
  const customDiag = await readDiagnostics()
  const customNode = customDiag.categories.node.sample
  const s = Math.SQRT1_2
  expect(
    Math.abs(customNode.u[0] * s + customNode.u[1] * s - 1) < 1e-6,
    'H5 节点局部 u = 支座 45° 轴（数据层 axes.x 原样显示）',
    JSON.stringify(customNode.u),
  )
  expect(
    Math.abs(customNode.v[0] * -s + customNode.v[1] * s - 1) < 1e-6,
    'H5 节点局部 v = 支座 axes.y',
    JSON.stringify(customNode.v),
  )
  expect(
    Math.abs(customNode.w[2] - 1) < 1e-6,
    'H5 节点局部 w = 支座 axes.z',
    JSON.stringify(customNode.w),
  )
  expect(orthonormalRightHanded(customNode.u, customNode.v, customNode.w), 'H5 自定义节点轴仍是右手单位正交基')

  /* ═══════════ I. 错误 ═══════════ */
  expect(pageErrors.length === 0, 'I1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(unexpected.length === 0, 'I2 0 非预期 console error', unexpected.join(' | ').slice(0, 300))
  exitCode = 0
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
  if (child.exitCode === null) child.kill('SIGKILL')
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note(`────────────────────────────────────────`)
  note(`P361 验收：${passed}/${checks.length} PASS，${failed} FAIL，exit=${exitCode}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n`,
    'utf8',
  )
  process.exitCode = failed === 0 && exitCode === 0 ? 0 : 1
}

/* ─────────────────── 纯函数（验收脚本自用） ─────────────────── */

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
function norm3(a) {
  return Math.hypot(a[0], a[1], a[2])
}
function normalize3(a) {
  const length = norm3(a)
  return length > 0 ? [a[0] / length, a[1] / length, a[2] / length] : [0, 0, 1]
}
function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function orthonormalRightHanded(u, v, w) {
  const unit = [u, v, w].every((row) => Math.abs(norm3(row) - 1) < 1e-6)
  const orthogonal =
    Math.abs(dot3(u, v)) < 1e-6 &&
    Math.abs(dot3(v, w)) < 1e-6 &&
    Math.abs(dot3(u, w)) < 1e-6
  const rightHanded = dot3(u, cross3(v, w)) > 0.999
  return unit && orthogonal && rightHanded
}
function memberCoords(document_, member) {
  const coords = new Map((document_?.joints ?? []).map((joint) => [joint.id, joint.coords]))
  return (member?.joints ?? []).map((id) => coords.get(id)).filter((point) => Array.isArray(point))
}
function frameMemberFromTo(stateJson, document_, member) {
  const points = memberCoords(document_, member)
  if (points.length >= 2) {
    return normalize3(sub3(points[points.length - 1], points[0]))
  }
  const derived = (stateJson?.members ?? []).find((row) => row.id === member?.id)
  if (derived !== undefined) return normalize3(sub3(derived.to, derived.from))
  return [0, 0, 1]
}
function plateNormalOf(corners) {
  if (!Array.isArray(corners) || corners.length < 3) return [0, 0, 1]
  const first = sub3(corners[1], corners[0])
  const diagonal =
    corners.length === 4
      ? cross3(sub3(corners[2], corners[0]), sub3(corners[3], corners[1]))
      : cross3(sub3(corners[1], corners[0]), sub3(corners[2], corners[0]))
  return normalize3(diagonal)
}
