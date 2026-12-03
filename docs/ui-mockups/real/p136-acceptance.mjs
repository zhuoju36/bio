/**
 * P136 真机验收：**跨内集中力（产品变通：自动打断构件 + 节点荷载）**（P6.6）。
 *
 * 用法（仓库根目录；默认端口 **5189**，错开 p135 的 5188）：
 *
 *   node docs/ui-mockups/real/p136-acceptance.mjs
 *
 * 脚本自起隔离服务（`/tmp/p136-span-*`、`BIO_PROFILE=struct`），在真 Chromium 里
 * 走 P6.6 的验收项：
 *
 *  ① 选梁 a/L=0.4 → 对话框预览打断 → 应用后构件变两段（新 id）、打断点坐标正确、
 *     节点荷载锚在打断点；
 *  ② 位置在端点 → 不打断，直接端部节点荷载；
 *  ③ 位置已有节点 → 复用、不再打断；
 *  ④ 原 j 端支座 / 结点荷载迁移到第二段 j，i 端不动；
 *  ⑤ 原线荷载（均布 / 梯形）按位置拆分正确；
 *  ⑥ 编组 / 施工阶段同时包含两段；
 *  ⑦ 变截面 / segments>1 → 可操作拒绝；
 *  ⑧ 一步撤销（打断 + 荷载整批回退）；锁定 422。
 *
 * 截图 p136-01…05；日志 `p136-verify-log.txt`。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P136_PORT ?? 5189)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p136-span-data'
const WORKSPACE_DIR = '/tmp/p136-span-workspace'
const LOG_PATH = resolve(HERE, 'p136-verify-log.txt')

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
// `/api/struct/state.document` 是 v7：几何从 `joints` 读；支座 / 结点荷载锚
// `joint`，断言需要的 member/end 由脚本按当前构件反查（不经过迁移投影）。
const coordsOf = (state) =>
  new Map((state?.document?.joints ?? []).map((joint) => [joint.id, joint.coords]))
const membersOf = (state) => {
  const coords = coordsOf(state)
  return (state?.document?.members ?? []).map((member) => ({
    ...member,
    points: (member.joints ?? []).map((id) => coords.get(id)),
  }))
}
const memberOf = (state, id) => membersOf(state).find((member) => Number(member?.id) === id)
const memberOfJoint = (state, jointId) =>
  membersOf(state).find((member) => (member.joints ?? []).includes(jointId))
const endOfJoint = (member, jointId) =>
  member?.joints?.[0] === jointId ? 'i' : member?.joints?.at(-1) === jointId ? 'j' : undefined
const patternsOf = (state) => state?.document?.patterns ?? []
const patternOf = (state, id) => patternsOf(state).find((pattern) => Number(pattern?.id) === id)
const loadsOf = (state, id) =>
  (patternOf(state, id)?.loads ?? []).map((load) => {
    if (load?.kind !== 'nodal') return load
    const member = memberOfJoint(state, load.joint)
    return member === undefined
      ? load
      : { ...load, member: member.id, end: endOfJoint(member, load.joint) }
  })
const supportsOf = (state) =>
  (state?.document?.supports ?? []).map((support) => {
    const member = memberOfJoint(state, support.joint)
    return member === undefined
      ? support
      : { ...support, target: { kind: 'member-end', member: member.id, end: endOfJoint(member, support.joint) } }
  })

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

async function fillInput(page, className, value) {
  const input = page.locator(`.bio-dialog ${className}`)
  await input.fill(String(value))
  await input.dispatchEvent('input')
}

async function closeDialog(page) {
  await page.click('.bio-dialog .load-cancel')
  await page.waitForSelector('.bio-dialog .load-root', { state: 'detached', timeout: 20000 })
}

/* ─────────────────────────── 文档夹具 ─────────────────────────── */

/**
 * 一根 6 m 简支梁 + 均布 / 梯形线荷载 + j 端结点荷载 + 支座 + 编组 + 施工阶段。
 *
 * 打点位置 0.4L = 2.4 m：数值不是整数倍，能区分"按比例插值"和"凭感觉取中间"。
 */
function buildBeamFixture(base) {
  // base 是 `/api/state.projectDocument`（v7）：直接写 joints / joint 锚点。
  const document = structuredClone(base)
  const source = document.members.find((member) => member.id === 2) ?? document.members[0]
  document.name = '跨内集中力验收'
  document.nextId = 500
  document.nextJointId = 3
  document.joints = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [6, 0, 0] },
  ]
  document.members = [
    {
      id: 1,
      kind: 'frame',
      name: 'SS1',
      sectionId: source?.sectionId,
      materialId: source?.materialId,
      joints: [1, 2],
      groupIds: [30],
    },
  ]
  document.groups = [
    { id: 30, kind: 'explicit-set', name: '验收组', membership: 'explicit', attributes: {} },
  ]
  document.supports = [
    { id: 1, joint: 1, preset: 'custom', fixed: 0b001111 },
    { id: 2, joint: 2, preset: 'custom', fixed: 0b001111 },
  ]
  document.patterns = [
    { id: 10, name: '均布', kind: 'dead', loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -10_000 }] },
    {
      id: 11,
      name: '梯形',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-y', q: -2_000, q2: -6_000 }],
    },
    {
      id: 12,
      name: '端荷载',
      kind: 'dead',
      loads: [
        { kind: 'nodal', joint: 2, components: { fz: -5_000 } },
        { kind: 'nodal', joint: 1, components: { fx: 1_000 } },
      ],
    },
  ]
  document.loadCases = [
    {
      name: '线性',
      type: 'linear-static',
      loads: [
        { pattern: '均布', factor: 1 },
        { pattern: '梯形', factor: 1 },
        { pattern: '端荷载', factor: 1 },
      ],
      spec: { type: 'linear-static' },
    },
    {
      name: '施工',
      type: 'staged-construction',
      spec: { type: 'staged-construction', stages: [{ name: 'S1', activates: [1] }] },
    },
  ]
  document.loadCombinations = []
  return document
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

  const fixtureState = await api('api/state?workspace=portal-frame')
  const fixture = buildBeamFixture(fixtureState.body?.projectDocument)
  const openFixture = async () => {
    const opened = await api('api/struct/open', {
      method: 'POST',
      body: JSON.stringify({ document: fixture, mode: 'editable', workspace: 'portal-frame' }),
    })
    expect(opened.status === 200 && opened.body?.ok !== false, '打开跨内集中力验收夹具')
    await waitUntil(
      async () => membersOf(await stateDocument()).length === 1,
      '画布已加载单梁夹具',
    )
  }
  await openFixture()
  await page.click('[data-tab="load"]')
  await page.waitForTimeout(300)

  const spanCommand = 'struct.load.apply.span-point'
  const applySpanPoint = (body) =>
    api('api/struct/loads', {
      method: 'POST',
      body: JSON.stringify({ action: 'apply-span-point', patternId: 10, ...body }),
    })

  /* ── ① 选梁 a/L=0.4 → 预览打断 → 应用 ── */
  note('── ① 跨内集中力：自动打断 + 节点荷载 ──')
  await select(page, { members: [1], nodes: [] })
  await page.waitForTimeout(300)
  const spanDisabled = (await commandButton(page, spanCommand).getAttribute('aria-disabled')) === 'true'
  expect(!spanDisabled, '选中框架后「跨内集中力」启用')
  await commandButton(page, spanCommand).click()
  await waitLoadDialog(page)
  await page.selectOption('.bio-dialog .load-pattern', '10')
  await page.waitForTimeout(200)
  await fillInput(page, '.load-span-at', '0.4')
  await fillInput(page, '.load-span-fz', '-20')
  const previewText = await dialogText(page)
  expect(/打断构件 #1/.test(previewText), '预览说明将打断构件 #1')
  expect(/Fz|fz=-20/.test(previewText), '预览包含集中力分量', previewText.split('\n').find((line) => line.includes('打断')) ?? '')
  await shot(page, 'p136-01-dialog-span.png')
  await page.click('.bio-dialog .load-apply')
  await waitUntil(async () => membersOf(await stateDocument()).length === 2, '构件已打断成两段')
  const afterApply = await stateDocument()
  const first = memberOf(afterApply, 1)
  const newMember = membersOf(afterApply).find((member) => member.id !== 1)
  const newId = newMember?.id
  expect(newId > 1, '新段用新发号的 id', String(newId))
  expect(pointClose(first?.points[1], [2.4, 0, 0]), '第一段 i..split：止于 2.4 m', JSON.stringify(first?.points))
  expect(pointClose(newMember?.points[0], [2.4, 0, 0]), '第二段 split..j：从 2.4 m 起', JSON.stringify(newMember?.points))
  expect(pointClose(newMember?.points[1], [6, 0, 0]), '第二段止于 6 m')
  expect(loadsOf(afterApply, 10).some((load) => load?.kind === 'nodal' && load.member === 1 && load.end === 'j' && closeTo(load.components?.fz, -20_000)), '荷载锚在打断点（构件 #1 j 端）', JSON.stringify(loadsOf(afterApply, 10).at(-1)))
  await shot(page, 'p136-02-split.png')
  // 施加对话框保持打开是产品行为；要点击画布验证拾取，先关掉它。
  if (await page.locator('.bio-dialog .load-root').count()) await closeDialog(page)

  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setDisplayMode('solid')
  })
  await page.waitForTimeout(300)

  const newSegmentPoint = await waitUntil(
    async () =>
      page.evaluate(async (id) => {
        const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
        const diagnostics = viewportCommands.solidDiagnostics()
        const record = diagnostics?.records?.find((item) => item.id === id)
        if (record === undefined) return null
        return { x: record.screenPoint.x, y: record.screenPoint.y }
      }, newId),
    '新段进入实体视口拾取记录',
    15000,
  )
  expect(newSegmentPoint !== null, '新段已进入实体视口拾取记录', String(newId))
  if (newSegmentPoint !== null) {
    const canvas = page.locator('.bio-viewport canvas')
    await canvas.click({ position: newSegmentPoint })
    await page.waitForTimeout(250)
    const selected = await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return Array.isArray(store.selectedMembers) ? [...store.selectedMembers] : []
    })
    expect(selected.includes(newId), '点击第二段可被选中', JSON.stringify(selected))
  }

  /* ── ④⑤⑥ 引用迁移：支座 / j 端结点荷载 / 线荷载拆分 / 编组 / 阶段 ── */
  note('── ④⑤⑥ 引用迁移 ──')
  const supportJ = supportsOf(afterApply).find((support) => support.id === 2)
  expect(
    supportJ?.target?.member === newId && supportJ?.target?.end === 'j',
    '原 j 端支座改锚第二段 j 端',
    JSON.stringify(supportJ?.target),
  )
  const supportI = supportsOf(afterApply).find((support) => support.id === 1)
  expect(supportI?.target?.member === 1 && supportI?.target?.end === 'i', 'i 端支座不动')
  const endLoads = loadsOf(afterApply, 12)
  expect(
    endLoads.some((load) => load.end === 'j' && load.member === newId) &&
      endLoads.some((load) => load.end === 'i' && load.member === 1),
    'j 端结点荷载改锚第二段、i 端留在第一段',
    JSON.stringify(endLoads),
  )
  const uniform = loadsOf(afterApply, 10).filter((load) => load.kind === 'line')
  expect(
    uniform.length === 2 && uniform.every((load) => closeTo(load.q, -10_000) && load.q2 === undefined),
    '均布线荷载拆成两段、都保持均布',
    JSON.stringify(uniform),
  )
  const trapezoid = loadsOf(afterApply, 11)
  expect(
    trapezoid.length === 2 &&
      closeTo(trapezoid[0]?.q, -2_000) &&
      closeTo(trapezoid[0]?.q2, -3_600) &&
      closeTo(trapezoid[1]?.q, -3_600) &&
      closeTo(trapezoid[1]?.q2, -6_000),
    '梯形线荷载按位置线性拆分（q(0.4L) = -3600）',
    JSON.stringify(trapezoid.map((load) => [load.q, load.q2])),
  )
  expect(
    Array.isArray(first?.groupIds) && first.groupIds.includes(30) &&
      Array.isArray(newMember?.groupIds) && newMember.groupIds.includes(30),
    '两段都保留原编组 #30',
  )
  const staged = (afterApply?.document?.loadCases ?? []).find((loadCase) => loadCase.name === '施工')
  const stages = staged?.spec?.stages ?? []
  expect(
    stages[0]?.activates?.includes(1) && stages[0]?.activates?.includes(newId),
    '施工阶段 activates 同时包含两段',
    JSON.stringify(stages[0]?.activates),
  )

  /* ── ⑧ 一步撤销 ── */
  note('── ⑧ 一步撤销（打断 + 荷载整批回退） ──')
  const undo = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(undo.status === 200, '一步撤销成功')
  const afterUndo = await stateDocument()
  expect(membersOf(afterUndo).length === 1, '撤销后回到一根构件')
  expect(pointClose(memberOf(afterUndo, 1)?.points?.[1], [6, 0, 0]), '撤销后几何恢复 6 m')
  expect(loadsOf(afterUndo, 10).length === 1, '撤销后线荷载恢复 1 条（打断新增的节点荷载一并回退）')
  expect(supportsOf(afterUndo).find((support) => support.id === 2)?.target?.member === 1, '撤销后 j 端支座回到原构件')
  await shot(page, 'p136-03-undo.png')

  /* ── ② 端点位置：不打断 ── */
  note('── ② 端点：不打断 ──')
  await openFixture()
  const atEnd = await applySpanPoint({ memberIds: [1], at: 0, components: { fz: -3_000 } })
  expect(atEnd.status === 200 && atEnd.body?.ok === true, '端点位置施加成功', String(atEnd.status))
  expect(atEnd.body?.counts?.split === 0, '端点不打断（split=0）', JSON.stringify(atEnd.body?.counts))
  expect(membersOf(await stateDocument()).length === 1, '端点施加后仍是 1 根构件')

  /* ── ③ 已有节点：复用 ── */
  note('── ③ 已有节点复用 ──')
  const withCrossMember = structuredClone(fixture)
  withCrossMember.members.push({
    ...fixture.members[0],
    id: 2,
    name: '横杆',
    points: [
      [2.4, 0, 0],
      [2.4, 0, 3],
    ],
  })
  withCrossMember.nextId = 600
  const openedCross = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: withCrossMember, mode: 'editable', workspace: 'portal-frame' }),
  })
  expect(openedCross.status === 200 && openedCross.body?.ok !== false, '打开"已有节点"夹具')
  const reused = await applySpanPoint({ memberIds: [1], at: 0.4, components: { fz: -1_000 } })
  expect(reused.status === 200 && reused.body?.ok === true, '已有节点位置施加成功', String(reused.status))
  expect(reused.body?.counts?.reused === 1 && reused.body?.counts?.split === 0, '复用既有节点、不再打断', JSON.stringify(reused.body?.counts))
  expect(membersOf(await stateDocument()).length === 2, '构件数不变（没有新建段）')
  await shot(page, 'p136-04-reuse-node.png')

  /* ── ⑦ 变截面 / segments>1 拒绝 ── */
  note('── ⑦ 变截面 / 细分拒绝 ──')
  const tapered = structuredClone(fixture)
  tapered.members[0].taper = {
    kind: 'linear',
    stations: [
      { at: 0, sectionId: tapered.members[0].sectionId },
      { at: 1, sectionId: tapered.members[0].sectionId },
    ],
  }
  tapered.nextId = 700
  const openedTaper = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: tapered, mode: 'editable', workspace: 'portal-frame' }),
  })
  expect(openedTaper.status === 200 && openedTaper.body?.ok !== false, '打开变截面夹具')
  const rejectedTaper = await applySpanPoint({ memberIds: [1], at: 0.4, components: { fz: -1_000 } })
  expect(
    rejectedTaper.status === 400 && /变截面/.test(rejectedTaper.body?.error?.message ?? ''),
    '变截面构件可操作拒绝（400 + 原因）',
    `${rejectedTaper.status} ${rejectedTaper.body?.error?.message ?? ''}`.slice(0, 200),
  )
  const segmented = structuredClone(fixture)
  segmented.members[0].segments = 3
  segmented.nextId = 800
  await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: segmented, mode: 'editable', workspace: 'portal-frame' }),
  })
  const rejectedSegments = await applySpanPoint({ memberIds: [1], at: 0.4, components: { fz: -1_000 } })
  expect(
    rejectedSegments.status === 400 && /segments=3/.test(rejectedSegments.body?.error?.message ?? ''),
    'segments>1 可操作拒绝',
    String(rejectedSegments.status),
  )

  /* ── ⑧b 锁定 422 ── */
  note('── ⑧b 锁定 422 ──')
  await openFixture()
  await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: true }) })
  const blocked = await applySpanPoint({ memberIds: [1], at: 0.4, components: { fz: -1_000 } })
  expect(blocked.status === 422, '锁定期间 apply-span-point 被 422 拒绝', String(blocked.status))
  await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })

  /* ── 收尾 ── */
  await select(page, { members: [], nodes: [] })
  await shot(page, 'p136-05-final.png')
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
  note(`\nP136 验收：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    exitCode = 1
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
