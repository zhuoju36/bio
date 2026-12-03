/**
 * P135 真机验收：**荷载按当前选择施加 + 线荷载 q1/q2**（P6.5）。
 *
 * 用法（仓库根目录；默认端口 **5188**）：
 *
 *   node docs/ui-mockups/real/p135-acceptance.mjs
 *
 * 脚本自起隔离服务（`/tmp/p135-loads-*`、`BIO_PROFILE=struct`），在真 Chromium 里
 * 走 P6.5 的验收项：
 *
 *  ① 选 2 根框架 → 打开框架荷载 → **没有目标选择器**、摘要显示"框架 2"；
 *     施加梯形 q1/q2 → 样式里 2 条线荷载（q=-10000 / q2=-20000）；
 *  ② 再次打开选「覆盖」→ 预览"将覆盖 2 条"，提交后旧 2 条被删、新 2 条写入；
 *     一步撤销回到覆盖前（整批回退）；
 *  ③ 选面 → 面荷载施加成功；混合选面+框架施加框架荷载 → 面跳过并计数；
 *  ④ 选节点 → 结点荷载锚到规范构件端（member id 最小），notes 说明；
 *  ⑤ 空选择 → 命令禁用并说明；孤立节点 → 可操作拒绝；
 *  ⑥ 锁定 → POST /api/struct/loads 422；
 *  ⑦ q1/q2 解析对拍：三角形简支梁反力 1:2、合力 L(q1+q2)/2、跨中弯矩
 *     （由反力 + 分布荷载解析式核算，wL²/16）。
 *
 * 截图 p135-01…05；日志 `p135-verify-log.txt`。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P135_PORT ?? 5188)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p135-loads-data'
const WORKSPACE_DIR = '/tmp/p135-loads-workspace'
const LOG_PATH = resolve(HERE, 'p135-verify-log.txt')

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
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function waitUntil(run, label, timeoutMs = 30000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面重绘 / 服务端还在写：继续等
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

const serverLines = []

function startServer() {
  const env = {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
  }
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })
  return proc
}

async function stopServer(proc) {
  if (proc === null || proc === undefined || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    proc.kill('SIGKILL')
    await new Promise((resolvePromise) => proc.once('exit', resolvePromise))
  }
}

async function api(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    ...options,
  })
  const text = await response.text()
  let body = null
  try {
    body = text === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { status: response.status, body }
}

const stateDocument = async () => (await api('api/struct/state')).body
const membersOf = (state) => state?.document?.members ?? []
const memberOf = (state, id) => membersOf(state).find((member) => Number(member?.id) === id)
const patternsOf = (state) => state?.document?.patterns ?? []
const patternOf = (state, id) => patternsOf(state).find((pattern) => Number(pattern?.id) === id)
const loadsOf = (state, id) => patternOf(state, id)?.loads ?? []

const closeTo = (value, expected, tolerance = 1e-6) =>
  typeof value === 'number' && Math.abs(value - expected) <= tolerance
const pointClose = (actual, expected, tolerance = 1e-6) =>
  Array.isArray(actual) &&
  actual.length === 3 &&
  actual.every((value, index) => closeTo(value, expected[index], tolerance))

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(360)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

const commandButton = (page, id) => page.locator(`[data-command="${id}"]`)

async function commandDisabled(page, id) {
  return (await commandButton(page, id).getAttribute('aria-disabled')) === 'true'
}

async function commandTitle(page, id) {
  return (await commandButton(page, id).getAttribute('title')) ?? ''
}

/** 视口选择广播（与真实框选同一条窗口事件）。 */
async function select(page, detail) {
  await page.evaluate((payload) => {
    window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: payload }))
  }, detail)
}

async function waitLoadDialog(page, timeout = 20000) {
  await page.waitForSelector('.bio-dialog .load-root', { state: 'visible', timeout })
}

async function dialogText(page) {
  return page.locator('.bio-dialog').last().innerText()
}

/** 选荷载样式（打开对话框时的默认值是文档里第一个样式，不一定是验收样式）。 */
async function selectPattern(page, patternId) {
  await page.selectOption('.bio-dialog .load-pattern', String(patternId))
  await page.waitForTimeout(200)
}

async function fillInput(page, className, value) {
  const input = page.locator(`.bio-dialog ${className}`)
  await input.fill(String(value))
  await input.dispatchEvent('input')
}

async function clickApply(page) {
  await page.click('.bio-dialog .load-apply')
}

async function closeDialog(page) {
  await page.click('.bio-dialog .load-cancel')
  await page.waitForSelector('.bio-dialog .load-root', { state: 'detached', timeout: 20000 })
}

/** 往 v7 文档里追加 joints（夹具坐标 → joint id），返回按顺序的 id。 */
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

/** 文档夹具：门式刚架 + 一块面 + 一个孤立节点（下一根用于"孤立锚点"验收）。 */
function buildFixture(base) {
  // base 是 `/api/state.projectDocument`（v7）：直接补 joints / 构件，不经过迁移。
  const document = structuredClone(base)
  const surfaceId = Math.max(...document.members.map((member) => member.id)) + 1
  document.surfaceSections = [
    ...(document.surfaceSections ?? []),
    { id: 90, name: '板 120', params: { thickness: 0.12 } },
  ]
  document.members.push({
    id: surfaceId,
    kind: 'surface',
    name: 'S1',
    sectionId: 90,
    materialId: document.materials[0]?.id ?? document.members[0]?.materialId,
    joints: addJoints(document, [
      [0, 0, 0],
      [3, 0, 0],
      [3, 0, 3],
      [0, 0, 3],
    ]),
  })
  document.patterns.push({ id: 12, name: '验收样式', kind: 'dead', loads: [] })
  document.loadCases.push({
    name: '验收工况',
    type: 'linear-static',
    loads: [{ pattern: '验收样式', factor: 1 }],
    spec: { type: 'linear-static' },
  })
  // v7 没有 `isolatedNodes`：没有构件引用的 joint 就是孤立结点。
  addJoints(document, [[9, 9, 9]])
  document.nextId = Math.max(document.nextId, 100)
  return { document, surfaceId }
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let serverProc = null
let exitCode = 0
const pageErrors = []
const consoleErrors = []

try {
  for (const dir of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  serverProc = startServer()

  await waitUntil(async () => {
    const status = await api('api/state?workspace=portal-frame')
    return status.status === 200 && status.body?.projectDocument !== undefined
  }, '演示服务就绪', 60000)
  note('演示服务已启动（BIO_PROFILE=struct）')

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  let lastNavigation = Date.now()
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) lastNavigation = Date.now()
  })
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('.bio-shell-ribbon', { state: 'visible', timeout: 60000 })
  await waitUntil(async () => Date.now() - lastNavigation > 1200, '页面稳定（无延迟刷新）', 30000)

  /* ── 打开验收夹具（页面加载会重开工作区文档：必须在页面稳定之后） ── */
  const fixtureState = await api('api/state?workspace=portal-frame')
  const { document: fixture, surfaceId } = buildFixture(fixtureState.body?.projectDocument)
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: fixture, mode: 'editable', workspace: 'portal-frame' }),
  })
  expect(opened.status === 200 && opened.body?.ok !== false, 'POST /api/struct/open 打开验收夹具')
  await waitUntil(
    async () => membersOf(await stateDocument()).length === fixture.members.length,
    '画布已加载验收夹具',
  )
  // 切到「荷载」页（施加入口在这里）。
  await page.click('[data-tab="load"]')
  await page.waitForTimeout(300)

  const frameCommand = 'struct.load.apply.frame'
  const surfaceCommand = 'struct.load.apply.surface'
  const nodalCommand = 'struct.load.apply.nodal'

  /* ── ① 选 2 根框架 → 无目标选择器 → 施加梯形 q1/q2 ── */
  note('── ① 选 2 根框架施加梯形线荷载 ──')
  await select(page, { members: [2, 3], nodes: [] })
  await page.waitForTimeout(300)
  expect(!(await commandDisabled(page, frameCommand)), '选中 2 根框架后「框架荷载」启用')
  await commandButton(page, frameCommand).click()
  await waitLoadDialog(page)
  await selectPattern(page, 12)
  const dialogBody = await dialogText(page)
  expect(!(await page.locator('.bio-dialog .load-target').count()), '对话框没有「目标构件」选择器')
  expect(/已选/.test(dialogBody), '顶部有只读的"已选"摘要')
  expect(/框架 2/.test(dialogBody), '摘要计数：框架 2')
  expect(/本次将施加 2 个框架荷载/.test(dialogBody), '摘要说明本次将施加 2 个框架荷载')
  await shot(page, 'p135-01-dialog-selection.png')
  await fillInput(page, '.load-value', '-10')
  await fillInput(page, '.load-value2', '-20')
  expect(
    /合力 L\(q1\+q2\)\/2 = -45 kN（L = 3 m）/.test(await dialogText(page)),
    '合力预览 = L(q1+q2)/2 = 3×(-30)/2 = -45 kN（L 取第一根目标构件）',
    (await dialogText(page)).split('\n').find((line) => line.includes('合力')) ?? '',
  )
  await clickApply(page)
  await waitUntil(async () => loadsOf(await stateDocument(), 12).length === 2, '2 条线荷载已写入')
  const afterTrapezoid = loadsOf(await stateDocument(), 12)
  expect(
    afterTrapezoid.every(
      (load) =>
        load?.kind === 'line' &&
        closeTo(load.q, -10_000) &&
        closeTo(load.q2, -20_000) &&
        load.direction === 'local-z',
    ),
    '2 条线荷载都是梯形：q=-10000、q2=-20000 N/m（局部 z）',
    JSON.stringify(afterTrapezoid),
  )
  await closeDialog(page)
  await shot(page, 'p135-02-applied.png')

  /* ── ② 覆盖模式：删同一样式/类型/目标的旧条目，一步撤销 ── */
  note('── ② 覆盖模式 + 一步撤销 ──')
  const stepsBeforeReplace = (await stateDocument())?.history?.undoSteps ?? 0
  await commandButton(page, frameCommand).click()
  await waitLoadDialog(page)
  await selectPattern(page, 12)
  await page.click('.bio-dialog .load-mode-replace')
  await page.waitForTimeout(200)
  expect(/将覆盖 2 条既有荷载/.test(await dialogText(page)), '覆盖模式预览：将覆盖 2 条既有荷载')
  await fillInput(page, '.load-value', '-12')
  await fillInput(page, '.load-value2', '-12')
  await clickApply(page)
  await waitUntil(async () => {
    const loads = loadsOf(await stateDocument(), 12)
    return loads.length === 2 && loads.every((load) => closeTo(load.q, -12_000) && load.q2 === undefined)
  }, '覆盖后 2 条均布线荷载')
  expect(true, '覆盖后旧梯形被删、新 2 条均布线荷载写入（q=-12000，无 q2）')
  const stepsAfterReplace = (await stateDocument())?.history?.undoSteps ?? 0
  expect(
    stepsAfterReplace === stepsBeforeReplace + 1,
    '覆盖 = 一条命令（历史只 +1 步）',
    `${stepsBeforeReplace} → ${stepsAfterReplace}`,
  )
  await closeDialog(page)
  const undo = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(undo.status === 200, '一步撤销覆盖+新增整批')
  const afterUndo = loadsOf(await stateDocument(), 12)
  expect(
    afterUndo.length === 2 && afterUndo.every((load) => closeTo(load.q2, -20_000)),
    '撤销后回到覆盖前的梯形荷载',
    JSON.stringify(afterUndo.map((load) => [load.q, load.q2])),
  )
  await shot(page, 'p135-03-undo.png')

  /* ── ③ 面 / 混合选择 ── */
  note('── ③ 面荷载 + 混合选择计数 ──')
  await select(page, { members: [surfaceId], nodes: [] })
  await page.waitForTimeout(300)
  await commandButton(page, surfaceCommand).click()
  await waitLoadDialog(page)
  await selectPattern(page, 12)
  expect(/面 1/.test(await dialogText(page)), '选中面时摘要计数：面 1')
  await fillInput(page, '.load-value', '-2')
  await clickApply(page)
  await waitUntil(
    async () => loadsOf(await stateDocument(), 12).some((load) => load?.member === surfaceId),
    '面荷载已写入',
  )
  expect(true, '面荷载施加成功（目标来自选择）')
  await closeDialog(page)

  const loadsBeforeMixed = loadsOf(await stateDocument(), 12).length
  await select(page, { members: [2, surfaceId], nodes: [] })
  await page.waitForTimeout(300)
  await commandButton(page, frameCommand).click()
  await waitLoadDialog(page)
  await selectPattern(page, 12)
  const mixedText = await dialogText(page)
  expect(/框架 1/.test(mixedText) && /面 1/.test(mixedText), '混合选择摘要：框架 1、面 1')
  expect(/不兼容跳过 1 个/.test(mixedText), '混合选择：不兼容跳过 1 个')
  await fillInput(page, '.load-value', '-5')
  await clickApply(page)
  await waitUntil(
    async () => loadsOf(await stateDocument(), 12).length === loadsBeforeMixed + 1,
    '混合选择只新增 1 条框架荷载',
  )
  expect(true, '混合选择只对兼容对象施加（面被跳过并计数）')
  await closeDialog(page)
  await shot(page, 'p135-04-mixed.png')

  /* ── ④ 节点选择 → 规范锚点 ── */
  note('── ④ 选节点 → 规范锚点 ──')
  await select(page, { members: [], nodes: [2] })
  await page.waitForTimeout(300)
  await commandButton(page, nodalCommand).click()
  await waitLoadDialog(page)
  await selectPattern(page, 12)
  const nodeText = await dialogText(page)
  expect(/节点 #2/.test(nodeText), '节点摘要提到节点 #2（[0,0,4]）')
  expect(/member id 最小/.test(nodeText), '摘要说明按 member id 最小规范化')
  expect(/构件 #1 的 终点 j 端/.test(nodeText), '锚点是构件 #1 的 j 端')
  await fillInput(page, '.load-value', '-50')
  const loadsBeforeNode = loadsOf(await stateDocument(), 12).length
  await clickApply(page)
  await waitUntil(
    async () => loadsOf(await stateDocument(), 12).length === loadsBeforeNode + 1,
    '结点荷载已写入',
  )
  const nodalLoad = loadsOf(await stateDocument(), 12).at(-1)
  expect(
    nodalLoad?.kind === 'nodal' &&
      nodalLoad.member === 1 &&
      nodalLoad.end === 'j' &&
      closeTo(nodalLoad.components?.fz, -50_000),
    '结点荷载锚在构件 #1 的 j 端、fz=-50000',
    JSON.stringify(nodalLoad),
  )
  await closeDialog(page)
  await shot(page, 'p135-05-node-anchor.png')

  /* ── ⑤ 空选择 / 孤立节点：禁用 + 可操作说明 ── */
  note('── ⑤ 空选择 / 孤立节点 ──')
  await select(page, { members: [], nodes: [] })
  await page.waitForTimeout(300)
  expect(await commandDisabled(page, frameCommand), '空选择时「框架荷载」禁用')
  expect(/没有可施加框架荷载的选中对象|没有选中/.test(await commandTitle(page, frameCommand)), '禁用原因说明"先选中对象"', await commandTitle(page, frameCommand))
  await select(page, { members: [], nodes: [], isolatedNodes: [0] })
  await page.waitForTimeout(300)
  expect(await commandDisabled(page, nodalCommand), '孤立节点时「节点荷载」禁用')
  expect(
    /孤立节点/.test(await commandTitle(page, nodalCommand)),
    '孤立节点的禁用原因说明"不进分析 IR"',
    await commandTitle(page, nodalCommand),
  )
  // v7：节点目标只按 joint id 引用。先查孤立结点的持久 id，再用 jointIds 施加。
  const isolatedJoints = (await api('api/struct/joints')).body?.joints ?? []
  const isolatedJoint = isolatedJoints.find(
    (joint) =>
      Array.isArray(joint?.coords) &&
      joint.coords[0] === 9 &&
      joint.coords[1] === 9 &&
      joint.coords[2] === 9,
  )
  expect(isolatedJoint !== undefined, 'GET joints 能查到夹具里的孤立结点 (9,9,9)')
  // 旧坐标目标显式 4xx，并指向 jointIds（不再按坐标匹配）。
  const legacyTargets = await api('api/struct/loads', {
    method: 'POST',
    body: JSON.stringify({
      action: 'apply',
      patternId: 12,
      load: { kind: 'nodal', end: 'i', components: { fz: -1000 } },
      targets: { memberIds: [], surfaceIds: [], joints: [[9, 9, 9]] },
      mode: 'append',
    }),
  })
  expect(
    legacyTargets.status === 400 &&
      legacyTargets.body?.error?.code === 'targets-joints-coordinates-removed' &&
      /jointIds/.test(legacyTargets.body?.error?.message ?? ''),
    'API：targets.joints 坐标已删除（400 + 指向 jointIds）',
    JSON.stringify(legacyTargets.body?.error),
  )
  const isolatedApply = await api('api/struct/loads', {
    method: 'POST',
    body: JSON.stringify({
      action: 'apply',
      patternId: 12,
      load: { kind: 'nodal', end: 'i', components: { fz: -1000 } },
      targets: {
        memberIds: [],
        surfaceIds: [],
        jointIds: isolatedJoint === undefined ? [] : [isolatedJoint.id],
      },
      mode: 'append',
    }),
  })
  expect(
    isolatedApply.status === 400 && /孤立节点/.test(isolatedApply.body?.error?.message ?? ''),
    'API：孤立锚点显式拒绝（400 + 可操作原因）',
    String(isolatedApply.status),
  )

  /* ── ⑥ 锁定 → 422 ── */
  note('── ⑥ 锁定 422 ──')
  const locked = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: true }),
  })
  expect(locked.status === 200, '锁定模型')
  const blocked = await api('api/struct/loads', {
    method: 'POST',
    body: JSON.stringify({
      action: 'apply',
      patternId: 12,
      load: { kind: 'line', direction: 'local-z', q: -1000 },
      targets: { memberIds: [2] },
      mode: 'append',
    }),
  })
  expect(blocked.status === 422, '锁定期间 apply 被 422 拒绝', String(blocked.status))
  await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })

  /* ── ⑦ q1/q2 解析对拍：三角形简支梁 ── */
  note('── ⑦ 三角形简支梁解析对拍 ──')
  const base = fixture
  const sourceMember = base.members.find((member) => member.id === 2)
  const beam = {
    id: 1,
    kind: 'frame',
    name: 'SS1',
    sectionId: sourceMember?.sectionId,
    materialId: sourceMember?.materialId,
    joints: [1, 2],
  }
  const beamDoc = {
    ...structuredClone(base),
    name: '三角形简支梁',
    nextId: 200,
    nextJointId: 3,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    members: [beam],
    // 简支：两端约束平动 + 绕杆轴扭转（rX），弯矩转动 ry/rz 自由。
    // 只给 pinned 会留下绕杆轴的刚体转动 → 稀疏矩阵奇异。
    supports: [
      { id: 1, joint: 1, preset: 'custom', fixed: 0b001111 },
      { id: 2, joint: 2, preset: 'custom', fixed: 0b001111 },
    ],
    patterns: [{ id: 10, name: '三角', kind: 'dead', loads: [] }],
    loadCases: [
      {
        name: '三角',
        type: 'linear-static',
        loads: [{ pattern: '三角', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [],
  }
  const openedBeam = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: beamDoc, mode: 'editable', workspace: 'portal-frame' }),
  })
  expect(openedBeam.status === 200 && openedBeam.body?.ok !== false, '打开三角形简支梁夹具')
  const appliedTriangle = await api('api/struct/loads', {
    method: 'POST',
    body: JSON.stringify({
      action: 'apply',
      patternId: 10,
      load: { kind: 'line', direction: 'local-z', q: 0, q2: -10_000 },
      targets: { memberIds: [1] },
      mode: 'append',
    }),
  })
  expect(appliedTriangle.status === 200, '施加三角形线荷载（q=0, q2=-10000 N/m）')
  const beamDocument = (await stateDocument())?.document
  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ document: beamDocument }),
  })
  expect(
    solved.status === 200,
    '三角形简支梁求解成功',
    `${solved.status} ${JSON.stringify(solved.body?.error ?? solved.body ?? {}).slice(0, 400)}`,
  )
  const reactions = (await stateDocument())?.run?.result?.cases?.['三角']?.reactions ?? []
  // 12 个自由度按结点排列：结点 i 的 uZ 在 2、结点 j 的 uZ 在 8。
  const ri = Number(reactions[2])
  const rj = Number(reactions[8])
  const w = 10_000
  const L = 6
  expect(closeTo(ri + rj, (w * L) / 2, 1e-6), '反力合力 = L(q1+q2)/2 = 30 kN', `${ri + rj}`)
  expect(closeTo(ri / rj, 0.5, 1e-6), '三角形反力比 Ri:Rj = 1:2', `${ri} / ${rj}`)
  // 跨中（x=L/2）弯矩由反力与分布荷载解析核算：M = Ri·L/2 − ∫0^{L/2} q(x)(L/2−x)dx = wL²/16。
  const mid = ri * (L / 2) - (w / (6 * L)) * Math.pow(L / 2, 3)
  expect(closeTo(mid, (w * L * L) / 16, 1e-6), '跨中弯矩 = wL²/16 = 22.5 kN·m', `${mid}`)

  /* ── 收尾：控制台 / 服务端日志 ── */
  expect(pageErrors.length === 0, '页面无未捕获异常', pageErrors.slice(0, 2).join(' | '))
  expect(consoleErrors.length === 0, '控制台 0 条非预期 error', consoleErrors.slice(0, 3).join(' | '))
  const serverErrors = serverLines.filter(
    (line) => /\[stderr\]/.test(line) || /Unhandled|TypeError|ReferenceError/.test(line),
  )
  expect(serverErrors.length === 0, '服务端日志无未处理异常', serverErrors.slice(0, 2).join(' | '))
} catch (error) {
  note(`FAIL 未捕获异常：${error instanceof Error ? error.stack : String(error)}`)
  expect(false, '验收脚本无未捕获异常', error instanceof Error ? error.message : String(error))
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论
  }
  await stopServer(serverProc)
  const failed = checks.filter((check) => !check.pass)
  note(`\nP135 验收：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    exitCode = 1
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
