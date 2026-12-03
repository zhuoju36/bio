/**
 * P132 真机验收：**复制（clone 核心）+ 阵列**（P7.10）。
 *
 * 用法（仓库根目录；默认端口 **5187**，错开 p131 的 5186）：
 *
 *   node docs/ui-mockups/real/p132-acceptance.mjs
 *
 * 脚本自起隔离服务（`/tmp/p132-copy-*` 数据目录、`BIO_PROFILE=struct`），
 * 在真 Chromium 里跑完设计文档 §12 / ADR-0048 的验收：
 *
 *  ① 复制单梁（偏移 1 m）→ 新 id、原件不动、几何正确；
 *  ② 复制带支座与荷载的构件 → 支座 / 荷载条目复制、计数正确；
 *  ③ 复制默认不进原编组；
 *  ④ 线性阵列 3 副本、圆形阵列（总角度 90°/3 份 = 30° 步长）；
 *  ⑤ 一条命令一步撤销（阵列整批回退，撤销标签正确）；
 *  ⑥ 无效（数量超限 / 未知 id / 端点越界）→ 4xx 可操作错误、文档不变；
 *  ⑦ 锁定 422（dryRun 预览仍可用）；
 *  ⑧ preview counts 与实际一致。
 *
 * 截图 p132-01…06；日志 `p132-verify-log.txt`。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P132_PORT ?? 5187)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p132-copy-data'
const WORKSPACE_DIR = '/tmp/p132-copy-workspace'
const LOG_PATH = resolve(HERE, 'p132-verify-log.txt')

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
// `/api/struct/state.document` 是 v7：几何从 `joints` 读，支座锚 `joint`，连接是
// `kind:'link'` 构件。
const membersOf = (state) => state?.document?.members ?? []
const memberOf = (state, id) => membersOf(state).find((member) => Number(member?.id) === id)
const coordsOf = (state) =>
  new Map(
    (state?.document?.joints ?? []).map((joint) => [joint.id, joint.coords]),
  )
const pointsOf = (state, id) => {
  const coords = coordsOf(state)
  return (memberOf(state, id)?.joints ?? []).map((jointId) => coords.get(jointId))
}
const memberOfJoint = (state, jointId) =>
  membersOf(state).find((member) => (member.joints ?? []).includes(jointId))
const supportsOf = (state) => state?.document?.supports ?? []
const patternsOf = (state) => state?.document?.patterns ?? []
const loadCount = (state) => patternsOf(state).reduce((sum, pattern) => sum + (pattern.loads?.length ?? 0), 0)

const closeTo = (value, expected, tolerance = 1e-6) =>
  typeof value === 'number' && Math.abs(value - expected) <= tolerance
const pointClose = (actual, expected, tolerance = 1e-6) =>
  Array.isArray(actual) &&
  actual.length === 3 &&
  closeTo(actual[0], expected[0], tolerance) &&
  closeTo(actual[1], expected[1], tolerance) &&
  closeTo(actual[2], expected[2], tolerance)
const pointsClose = (actual, expected, tolerance = 1e-6) =>
  Array.isArray(actual) &&
  actual.length === expected.length &&
  actual.every((point, index) => pointClose(point, expected[index], tolerance))
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right)

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(380)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

const dialog = (page) => page.locator('.bio-dialog').last()

async function waitCloneDialog(page, timeout = 20000) {
  await page.waitForSelector('.clone-root', { state: 'visible', timeout })
}

async function waitArrayDialog(page, timeout = 20000) {
  await page.waitForSelector('.array-root', { state: 'visible', timeout })
}

async function waitDialogText(page, text, timeout = 20000) {
  await page.waitForFunction(
    (wanted) => {
      const dialogs = document.querySelectorAll('.bio-dialog')
      const root = dialogs[dialogs.length - 1]
      return (root?.textContent ?? '').includes(wanted)
    },
    text,
    { timeout },
  )
}

const commandButton = (page, id) => page.locator(`[data-command="${id}"]`)
const commandDisabled = async (page, id) =>
  (await commandButton(page, id).getAttribute('aria-disabled')) === 'true'
const commandTitle = async (page, id) => (await commandButton(page, id).getAttribute('title')) ?? ''
const clickCommand = async (page, id) => commandButton(page, id).click()

async function selectMembers(page, members) {
  await page.evaluate((ids) => {
    window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: { members: ids } }))
  }, members)
}

async function openClone(page) {
  await clickCommand(page, 'struct.model.transform.copy')
  await waitCloneDialog(page)
}

async function openArray(page) {
  await clickCommand(page, 'struct.model.transform.array')
  await waitArrayDialog(page)
}

async function applyDialog(page, rootClass) {
  await page.click(`.${rootClass}-apply`)
  await page.waitForSelector(`.${rootClass}`, { state: 'detached', timeout: 20000 })
}

const cloneId = 'struct.model.transform.copy'
const arrayId = 'struct.model.transform.array'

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

  const fixture = await api('api/state?workspace=portal-frame')
  const fixtureDocument = fixture.body?.projectDocument
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: fixtureDocument, mode: 'editable', workspace: 'portal-frame' }),
  })
  expect(opened.status === 200 && opened.body?.ok !== false, 'POST /api/struct/open 打开 portal-frame')
  const base = await stateDocument()
  expect(membersOf(base).length === 4, 'portal-frame 有 4 根构件', String(membersOf(base).length))
  expect(supportsOf(base).length === 2, 'portal-frame 有 2 个支座', String(supportsOf(base).length))
  expect(
    patternsOf(base).every((pattern) => (pattern.loads?.length ?? 0) === 1),
    'portal-frame 的两个荷载样式各 1 条荷载',
  )
  const baseNextId = Number(base?.document?.nextId)
  expect(Number.isInteger(baseNextId), '文档带 nextId 高水位', String(baseNextId))

  /* ── 浏览器：打开面板，等首屏稳定（页面加载会重开工作区文档） ── */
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
  await waitUntil(async () => (await stateDocument())?.document?.members?.length === 4, '页面已打开 portal-frame', 30000)

  /* ── 页面稳定后补夹具：给 B1（#2）加支座；建一个含 B2（#3）的显式编组 ── */
  // v7 支座锚 joint（旧的 /api/struct/restraints 已 404）。
  const supportBase = await stateDocument()
  const supportMember = supportBase.document.members.find((member) => Number(member.id) === 2)
  const supportJoint = supportMember.joints[supportMember.joints.length - 1]
  const addedSupport = await api('api/struct/supports', {
    method: 'POST',
    body: JSON.stringify({ joint: supportJoint, preset: 'pinned' }),
  })
  expect(
    addedSupport.status === 200 && addedSupport.body?.ok === true,
    '给 B1（#2）的 j 端加一个铰支座',
    addedSupport.body?.issues?.[0]?.message ?? addedSupport.body?.error?.message ?? '',
  )
  const supportId = Number(addedSupport.body?.id)
  expect(Number.isInteger(supportId), '新支座拿到 id', String(supportId))
  expect(supportsOf(await stateDocument()).length === 3, '现在有 3 个支座')

  const group = await api('api/struct/groups', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      group: { name: '主梁组', kind: 'explicit-set', membership: 'explicit' },
      memberIds: [3],
    }),
  })
  expect(
    group.status === 200 && group.body?.ok === true,
    'POST /api/struct/groups 建「主梁组」（成员 B2 #3）',
    group.body?.error?.message ?? '',
  )
  const groupId = Number(group.body?.id)
  const groupedState = await stateDocument()
  expect(
    (memberOf(groupedState, 3)?.groupIds ?? []).includes(groupId),
    'B2（#3）在「主梁组」里',
    JSON.stringify(memberOf(groupedState, 3)?.groupIds),
  )

  /* ── 功能区：命令存在；空选禁用并说明 ── */
  // P349：变换组在「编辑」页签（旧 model 页签已不存在）。
  await page.locator('.bio-shell-ribbon-tab[data-tab="define"]').first().click()
  await page.waitForTimeout(250)
  expect((await commandButton(page, cloneId).count()) === 1, '功能区有「复制…」命令')
  expect((await commandButton(page, arrayId).count()) === 1, '功能区有「阵列…」命令')
  await selectMembers(page, [])
  await page.waitForTimeout(200)
  expect(await commandDisabled(page, cloneId), '空选时「复制…」禁用')
  expect(/选中/.test(await commandTitle(page, cloneId)), '复制禁用原因说明"先选中对象"', await commandTitle(page, cloneId))
  expect(await commandDisabled(page, arrayId), '空选时「阵列…」禁用')
  expect(/选中/.test(await commandTitle(page, arrayId)), '阵列禁用原因说明"先选中对象"', await commandTitle(page, arrayId))

  /* ── ① 复制单梁（偏移 1 m）：新 id、原件不动、几何正确 ── */
  note('── ① 复制 B2（#3），偏移 ΔY = 1 m ──')
  await selectMembers(page, [3])
  await page.waitForTimeout(250)
  expect(!(await commandDisabled(page, cloneId)), '选中 B2 后「复制…」启用')
  await openClone(page)
  expect(/选中：1 个构件、0 条连接/.test(await dialog(page).innerText()), '复制对话框显示选择摘要（1 个构件）')
  expect(
    /节点随构件一起复制/.test(await dialog(page).innerText()),
    '复制对话框说明节点随构件复制',
  )
  expect(
    (await page.isChecked('.bio-dialog .clone-copy-supports')) === true,
    '「复制支座」缺省勾选',
  )
  expect(
    (await page.isChecked('.bio-dialog .clone-copy-loads')) === true,
    '「复制荷载」缺省勾选',
  )
  expect(
    (await page.isChecked('.bio-dialog .clone-add-groups')) === false,
    '「加入原编组」缺省不勾选',
  )
  await page.fill('.bio-dialog .clone-dx-y', '1')
  await waitDialogText(page, '将新建 1 构件')
  const cloneDialogText = await dialog(page).innerText()
  expect(/将新建 1 构件、0 支座、0 荷载条目/.test(cloneDialogText), '复制预览：1 构件 / 0 支座 / 0 荷载', cloneDialogText.split('\n').slice(-3).join(' | '))
  await shot(page, 'p132-01-copy-dialog.png')
  const stateBeforeCopy = await stateDocument()
  const newMemberId = Number(stateBeforeCopy?.document?.nextId)
  await applyDialog(page, 'clone')
  await waitUntil(
    async () => membersOf(await stateDocument()).length === 5,
    '复制后构件数 4 → 5',
    20000,
  )
  const afterCopy = await stateDocument()
  expect(memberOf(afterCopy, newMemberId) !== undefined, '副本用文档 nextId 作为新 id', String(newMemberId))
  expect(
    pointsClose(pointsOf(afterCopy, newMemberId), [
      [3, 1, 4],
      [6, 1, 4],
    ]),
    '副本几何 = 原件 + ΔY 1 m',
    JSON.stringify(pointsOf(afterCopy, newMemberId)),
  )
  expect(
    sameJson(pointsOf(afterCopy, 3), pointsOf(stateBeforeCopy, 3)),
    '原件 B2（#3）几何逐位不变',
  )
  expect(
    sameJson(memberOf(afterCopy, 3)?.groupIds, memberOf(stateBeforeCopy, 3)?.groupIds),
    '原件编组成员关系不变',
  )
  expect(
    memberOf(afterCopy, newMemberId)?.groupIds === undefined,
    '③ 副本默认不加入原编组（groupIds 省略）',
    JSON.stringify(memberOf(afterCopy, newMemberId)?.groupIds),
  )
  expect(
    memberOf(afterCopy, newMemberId)?.name === 'B2-副本',
    '副本名称自动加「-副本」后缀',
    String(memberOf(afterCopy, newMemberId)?.name),
  )
  expect(
    Number(afterCopy?.document?.nextId) === newMemberId + 1,
    'nextId 前移 1',
    String(afterCopy?.document?.nextId),
  )
  await shot(page, 'p132-02-copied-beam.png')

  /* ── ② 复制带支座与荷载的构件 ── */
  note('── ② 复制 B1（#2，带铰支座 + 节点荷载），偏移 ΔY = -1 m ──')
  await selectMembers(page, [2])
  await page.waitForTimeout(250)
  await openClone(page)
  await page.fill('.bio-dialog .clone-dx-y', '-1')
  await waitDialogText(page, '1 支座')
  const supportPreview = await dialog(page).innerText()
  expect(/将新建 1 构件、1 支座、1 荷载条目/.test(supportPreview), '复制预览：1 构件 / 1 支座 / 1 荷载条目', supportPreview.split('\n').slice(-3).join(' | '))
  await shot(page, 'p132-03-copy-support-load.png')
  const beforeSupportCopy = await stateDocument()
  const copyMember2Id = Number(beforeSupportCopy?.document?.nextId)
  const beforeSupports = supportsOf(beforeSupportCopy)
  const beforeLoads = loadCount(beforeSupportCopy)
  await applyDialog(page, 'clone')
  await waitUntil(
    async () => supportsOf(await stateDocument()).length === beforeSupports.length + 1,
    '复制后支座数 +1',
    20000,
  )
  const afterSupportCopy = await stateDocument()
  expect(
    supportsOf(afterSupportCopy).length === beforeSupports.length + 1,
    '② 支座条目被复制（3 → 4）',
    String(supportsOf(afterSupportCopy).length),
  )
  const copiedSupport = supportsOf(afterSupportCopy).find(
    (support) => memberOfJoint(afterSupportCopy, support.joint)?.id === copyMember2Id,
  )
  expect(copiedSupport !== undefined, '新支座锚在副本构件上', JSON.stringify(supportsOf(afterSupportCopy)))
  const copiedMember = memberOf(afterSupportCopy, copyMember2Id)
  expect(
    copiedMember?.joints?.at(-1) === copiedSupport?.joint,
    '新支座锚在副本构件的 j 端（i/j 不随复制改变）',
    String(copiedSupport?.joint),
  )
  expect(
    loadCount(afterSupportCopy) === beforeLoads + 1,
    '② 荷载条目被复制（2 → 3，进入同一荷载样式）',
    String(loadCount(afterSupportCopy)),
  )
  const copiedLoads = patternsOf(afterSupportCopy)
    .flatMap((pattern) => pattern.loads ?? [])
    .filter((load) => memberOfJoint(afterSupportCopy, load?.joint)?.id === copyMember2Id)
  expect(copiedLoads.length === 1, '副本荷载引用副本构件', JSON.stringify(copiedLoads))
  expect(
    copiedLoads[0]?.kind === 'nodal' && copiedLoads[0]?.joint === copiedMember?.joints?.at(-1),
    '节点荷载的 kind / 端部保持（只换锚定构件）',
    JSON.stringify(copiedLoads[0]),
  )
  const originalLoads = patternsOf(afterSupportCopy)
    .flatMap((pattern) => pattern.loads ?? [])
    .filter((load) => memberOfJoint(afterSupportCopy, load?.joint)?.id === 2)
  expect(originalLoads.length === 1, '原件荷载未被改写/复制到原件上', JSON.stringify(originalLoads))
  expect(
    patternsOf(afterSupportCopy).length === patternsOf(beforeSupportCopy).length,
    '不新建荷载样式（pattern 引用不变）',
  )
  expect(
    pointsClose(pointsOf(await stateDocument(), 2), [
      [0, 0, 4],
      [3, 0, 4],
    ]),
    '原件 B1（#2）几何不变',
  )

  /* ── ④a 线性阵列 3 副本 ── */
  note('── ④a 线性阵列 B1（#2）：方向 +X、间距 2 m、3 份副本（不含原件） ──')
  await selectMembers(page, [2])
  await page.waitForTimeout(250)
  expect(!(await commandDisabled(page, arrayId)), '选中构件后「阵列…」启用')
  await openArray(page)
  expect(/副本份数（不含原件）/.test(await dialog(page).innerText()), '阵列对话框写明"份数不含原件"')
  expect(/上限 200/.test(await dialog(page).innerText()), '阵列对话框提示数量上限 200')
  expect((await page.locator('.bio-dialog .array-limit-hint').count()) === 1, '阵列对话框有上限说明行')
  await page.selectOption('.bio-dialog .array-direction-mode', 'x')
  await page.fill('.bio-dialog .array-spacing', '2')
  await page.fill('.bio-dialog .array-count', '3')
  await waitDialogText(page, '将新建 3 份副本')
  expect(true, '阵列预览：将新建 3 份副本')
  await shot(page, 'p132-04-array-linear.png')
  const beforeArray = await stateDocument()
  const beforeArrayMembers = beforeArray.document.members.length
  const beforeArrayNextId = Number(beforeArray?.document?.nextId)
  await applyDialog(page, 'array')
  await waitUntil(
    async () => (await stateDocument())?.document?.members?.length === beforeArrayMembers + 3,
    '线性阵列后构件数 +3',
    20000,
  )
  const afterArray = await stateDocument()
  expect(
    afterArray.document.members.length === beforeArrayMembers + 3,
    '④ 线性阵列生成 3 份副本（原件不计入）',
    String(afterArray.document.members.length),
  )
  expect(
    pointsClose(pointsOf(afterArray, beforeArrayNextId), [
      [2, 0, 4],
      [5, 0, 4],
    ]),
    '第 1 份副本沿 +X 偏移 2 m',
    JSON.stringify(pointsOf(afterArray, beforeArrayNextId)),
  )
  expect(
    pointsClose(pointsOf(afterArray, beforeArrayNextId + 1), [
      [4, 0, 4],
      [7, 0, 4],
    ]),
    '第 2 份副本偏移 4 m',
  )
  expect(
    pointsClose(pointsOf(afterArray, beforeArrayNextId + 2), [
      [6, 0, 4],
      [9, 0, 4],
    ]),
    '第 3 份副本偏移 6 m',
  )
  expect(
    pointsClose(pointsOf(afterArray, 2), [
      [0, 0, 4],
      [3, 0, 4],
    ]),
    '阵列不移动原件',
  )

  /* ── ⑤ 一条命令一步撤销（阵列整批回退） ── */
  const undoArray = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(undoArray.status === 200 && undoArray.body?.ok === true, 'POST /api/struct/undo 成功', `HTTP ${undoArray.status}`)
  expect(
    undoArray.body?.label === '线性阵列 3 个副本',
    '⑤ 撤销标签 = 线性阵列 3 个副本',
    String(undoArray.body?.label),
  )
  const afterUndoArray = await stateDocument()
  expect(
    afterUndoArray.document.members.length === beforeArrayMembers,
    '⑤ 一次撤销回退整批 3 份副本',
    String(afterUndoArray.document.members.length),
  )
  expect(
    Number(afterUndoArray?.document?.nextId) === beforeArrayNextId,
    '撤销恢复 nextId（不留下编号空洞）',
    String(afterUndoArray?.document?.nextId),
  )

  /* ── ④b 圆形阵列：总角度 90°、3 份 → 步长 30° ── */
  note('── ④b 圆形阵列 B1（#2）：中心 (0,0,4)、轴 +Z、总角度 90°、3 份 ──')
  await selectMembers(page, [2])
  await page.waitForTimeout(250)
  await openArray(page)
  await page.selectOption('.bio-dialog .array-kind', 'circular')
  await page.fill('.bio-dialog .array-center-x', '0')
  await page.fill('.bio-dialog .array-center-y', '0')
  await page.fill('.bio-dialog .array-center-z', '4')
  await page.selectOption('.bio-dialog .array-axis-mode', 'z')
  await page.fill('.bio-dialog .array-total-angle', '90')
  await page.fill('.bio-dialog .array-count', '3')
  await waitDialogText(page, '将新建 3 份副本')
  const beforeCircular = await stateDocument()
  const circularBaseId = Number(beforeCircular?.document?.nextId)
  await applyDialog(page, 'array')
  await waitUntil(
    async () => (await stateDocument())?.document?.members?.length === beforeCircular.document.members.length + 3,
    '圆形阵列后构件数 +3',
    20000,
  )
  const afterCircular = await stateDocument()
  const expectedAngles = [30, 60, 90]
  let anglesOk = true
  for (const [index, degrees] of expectedAngles.entries()) {
    const radians = (degrees * Math.PI) / 180
    const point = pointsOf(afterCircular, circularBaseId + index)[1]
    const ok =
      pointClose(point, [3 * Math.cos(radians), 3 * Math.sin(radians), 4], 1e-9)
    if (!ok) anglesOk = false
    note(`  ${String(degrees)}° 副本端点：${JSON.stringify(point)}`)
  }
  expect(anglesOk, '④ 圆形阵列步长 = 总角度 / 份数（30° / 60° / 90°）')
  expect(
    closeTo(pointsOf(afterCircular, circularBaseId)[0]?.[0], 0) &&
      closeTo(pointsOf(afterCircular, circularBaseId)[0]?.[2], 4),
    '圆形阵列绕 pivot (0,0,4) 旋转（pivot 上的端点不动）',
    JSON.stringify(pointsOf(afterCircular, circularBaseId)),
  )
  const undoCircular = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(
    undoCircular.body?.label === '圆形阵列 3 个副本',
    '圆形阵列撤销标签 = 圆形阵列 3 个副本',
    String(undoCircular.body?.label),
  )
  await waitUntil(
    async () => (await stateDocument())?.document?.members?.length === beforeCircular.document.members.length,
    '圆形阵列撤销回退整批',
    20000,
  )
  await shot(page, 'p132-05-array-circular.png')

  /* ── ⑧ preview counts 与实际一致 ── */
  note('── ⑧ 预览计数 vs 实际写入 ──')
  const previewBefore = await stateDocument()
  const clonePreview = await api('api/struct/clone', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      transform: { kind: 'translate', delta: [0, 0, 5] },
      dryRun: true,
    }),
  })
  expect(clonePreview.status === 200 && clonePreview.body?.dryRun === true, 'clone dryRun 返回 dryRun: true')
  expect(clonePreview.body?.counts?.members === 1, 'clone 预览 members = 1', JSON.stringify(clonePreview.body?.counts))
  expect(clonePreview.body?.counts?.supports === 1, 'clone 预览 supports = 1（锚在副本 j 端的支座）', JSON.stringify(clonePreview.body?.counts))
  expect(clonePreview.body?.counts?.loads === 1, 'clone 预览 loads = 1', JSON.stringify(clonePreview.body?.counts))
  const previewDocAfter = await stateDocument()
  expect(
    sameJson(previewDocAfter.document.members, previewBefore.document.members),
    'clone dryRun 不写文档',
  )
  const appliedClone = await api('api/struct/clone', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      transform: { kind: 'translate', delta: [0, 0, 5] },
    }),
  })
  expect(appliedClone.status === 200 && appliedClone.body?.ok === true, 'clone 写入成功', `HTTP ${appliedClone.status}`)
  const afterAppliedClone = await stateDocument()
  expect(
    afterAppliedClone.document.members.length === previewBefore.document.members.length + clonePreview.body.counts.members,
    '⑧ clone 预览 members 与实际新增一致',
  )
  expect(
    supportsOf(afterAppliedClone).length === supportsOf(previewBefore).length + clonePreview.body.counts.supports,
    '⑧ clone 预览 supports 与实际新增一致',
  )
  expect(
    loadCount(afterAppliedClone) === loadCount(previewBefore) + clonePreview.body.counts.loads,
    '⑧ clone 预览 loads 与实际新增一致',
  )
  await api('api/struct/undo', { method: 'POST', body: '{}' })

  const arrayPreview = await api('api/struct/array', {
    method: 'POST',
    body: JSON.stringify({
      memberIds: [2],
      kind: 'linear',
      direction: [0, 1, 0],
      spacing: 2,
      count: 2,
      dryRun: true,
    }),
  })
  expect(arrayPreview.status === 200 && arrayPreview.body?.dryRun === true, 'array dryRun 返回 dryRun: true')
  expect(arrayPreview.body?.counts?.copies === 2, 'array 预览 copies = 2（不含原件）', JSON.stringify(arrayPreview.body?.counts))
  expect(arrayPreview.body?.counts?.members === 2, 'array 预览 members = 2', JSON.stringify(arrayPreview.body?.counts))
  const arrayBeforeApply = await stateDocument()
  const appliedArray = await api('api/struct/array', {
    method: 'POST',
    body: JSON.stringify({
      memberIds: [2],
      kind: 'linear',
      direction: [0, 1, 0],
      spacing: 2,
      count: 2,
    }),
  })
  expect(appliedArray.status === 200 && appliedArray.body?.ok === true, 'array 写入成功', `HTTP ${appliedArray.status}`)
  const arrayAfterApply = await stateDocument()
  expect(
    arrayAfterApply.document.members.length ===
      arrayBeforeApply.document.members.length + arrayPreview.body.counts.members,
    '⑧ array 预览 members 与实际新增一致',
  )
  expect(
    arrayAfterApply.document.members.length - arrayBeforeApply.document.members.length ===
      arrayPreview.body.counts.copies,
    '⑧ 每份副本 1 根构件：新增数 = copies',
  )
  await api('api/struct/undo', { method: 'POST', body: '{}' })

  /* ── ⑥ 无效请求：4xx 可操作错误、文档不变 ── */
  note('── ⑥ 无效请求 ──')
  const invalidBefore = await stateDocument()
  const tooMany = await api('api/struct/array', {
    method: 'POST',
    body: JSON.stringify({
      memberIds: [2],
      kind: 'linear',
      direction: [1, 0, 0],
      spacing: 1,
      count: 201,
    }),
  })
  expect(tooMany.status === 400 && tooMany.body?.ok === false, '⑥ 数量超限（201）→ 400', `HTTP ${tooMany.status}`)
  expect(
    /超过上限 200/.test(tooMany.body?.issues?.[0]?.message ?? ''),
    '⑥ 超限错误可操作（说明上限 200）',
    tooMany.body?.issues?.[0]?.message ?? '',
  )
  expect(tooMany.body?.issues?.[0]?.field === 'count', '⑥ 超限错误定位到 count 字段', String(tooMany.body?.issues?.[0]?.field))
  const unknown = await api('api/struct/clone', {
    method: 'POST',
    body: JSON.stringify({ targets: { memberIds: [999] } }),
  })
  expect(unknown.status === 400, '⑥ 未知构件 id → 400', `HTTP ${unknown.status}`)
  expect(
    /不存在的构件 999/.test(unknown.body?.issues?.[0]?.message ?? ''),
    '⑥ 未知 id 错误可操作',
    unknown.body?.issues?.[0]?.message ?? '',
  )
  const emptyTargets = await api('api/struct/clone', {
    method: 'POST',
    body: JSON.stringify({ targets: { memberIds: [] } }),
  })
  expect(emptyTargets.status === 400, '⑥ 空 id 数组 → 400', `HTTP ${emptyTargets.status}`)
  expect(
    /空数组/.test(emptyTargets.body?.issues?.[0]?.message ?? ''),
    '⑥ 空数组错误说明"不是什么都不做"',
  )
  const zeroSpacing = await api('api/struct/array', {
    method: 'POST',
    body: JSON.stringify({
      memberIds: [2],
      kind: 'linear',
      direction: [1, 0, 0],
      spacing: 0,
      count: 2,
    }),
  })
  expect(zeroSpacing.status === 400, '⑥ 零间距 → 400', `HTTP ${zeroSpacing.status}`)
  expect(
    /不能是 0/.test(zeroSpacing.body?.issues?.[0]?.message ?? ''),
    '⑥ 零间距错误可操作',
  )
  const invalidAfter = await stateDocument()
  expect(
    sameJson(invalidAfter.document.members, invalidBefore.document.members) &&
      sameJson(invalidAfter.document.supports, invalidBefore.document.supports) &&
      sameJson(invalidAfter.document.patterns, invalidBefore.document.patterns),
    '⑥ 全部无效请求后文档逐位不变',
  )

  /* ── ⑥b 端点越界：打开一份带畸形 Link 的文档，复制该连接 → 400 ── */
  const validDocument = invalidAfter.document
  const brokenLinkId = Number(validDocument.nextId)
  // v7 的连接是 `members[].kind:'link'`，端点必须是 2 个 joint id。这里故意只给
  // 1 个（旧的 v6 `links[].positions` 字段已经不存在），验证"复制坏连接"的报错。
  const brokenDocument = {
    ...validDocument,
    nextId: brokenLinkId + 1,
    members: [
      ...validDocument.members,
      {
        id: brokenLinkId,
        kind: 'link',
        joints: [validDocument.members[0].joints[0]],
        stiffness: [1e6, 0, 0, 0, 0, 0],
      },
    ],
  }
  const openedBroken = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: brokenDocument, mode: 'editable', workspace: 'p132-broken-link' }),
  })
  expect(
    openedBroken.status === 200,
    '⑥b 以 editable 打开带畸形 Link 的文档（内容级 error 允许打开）',
    `HTTP ${openedBroken.status}`,
  )
  const outOfRange = await api('api/struct/clone', {
    method: 'POST',
    body: JSON.stringify({
      targets: { linkIds: [brokenLinkId] },
      transform: { kind: 'translate', delta: [0, 0, 1] },
    }),
  })
  expect(outOfRange.status === 400, '⑥b 连接端点越界 → 400', `HTTP ${outOfRange.status}`)
  expect(
    /端点几何无法解析|joints/.test(outOfRange.body?.issues?.[0]?.message ?? ''),
    '⑥b 端点越界错误可操作（说明 joints 形状）',
    outOfRange.body?.issues?.[0]?.message ?? '',
  )
  const afterBroken = await stateDocument()
  expect(
    sameJson(afterBroken.document.members, brokenDocument.members),
    '⑥b 端点越界失败后文档不变',
  )
  // 收尾：换回干净的 portal-frame。
  const reopened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: fixtureDocument, mode: 'editable', workspace: 'portal-frame' }),
  })
  expect(reopened.status === 200, '⑥b 收尾重新打开 portal-frame')

  /* ── ⑦ 锁定 422；dryRun 预览仍可用 ── */
  note('── ⑦ 锁定契约 ──')
  const locked = await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: true }) })
  expect(locked.status === 200 && locked.body?.locked === true, '锁定模型')
  const cloneLocked = await api('api/struct/clone', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      transform: { kind: 'translate', delta: [0, 0, 1] },
    }),
  })
  expect(
    cloneLocked.status === 422 && cloneLocked.body?.error?.code === 'model-locked',
    '⑦ 锁定期间复制 → 422 model-locked',
    `HTTP ${cloneLocked.status}`,
  )
  const arrayLocked = await api('api/struct/array', {
    method: 'POST',
    body: JSON.stringify({
      memberIds: [2],
      kind: 'linear',
      direction: [1, 0, 0],
      spacing: 1,
      count: 2,
    }),
  })
  expect(
    arrayLocked.status === 422 && arrayLocked.body?.error?.code === 'model-locked',
    '⑦ 锁定期间阵列 → 422 model-locked',
    `HTTP ${arrayLocked.status}`,
  )
  const clonePreviewLocked = await api('api/struct/clone', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      transform: { kind: 'translate', delta: [0, 0, 1] },
      dryRun: true,
    }),
  })
  expect(
    clonePreviewLocked.status === 200 && clonePreviewLocked.body?.ok === true,
    '⑦ 锁定期间 dryRun 预览仍可用（预览不是编辑）',
    `HTTP ${clonePreviewLocked.status}`,
  )
  const arrayPreviewLocked = await api('api/struct/array', {
    method: 'POST',
    body: JSON.stringify({
      memberIds: [2],
      kind: 'linear',
      direction: [1, 0, 0],
      spacing: 1,
      count: 2,
      dryRun: true,
    }),
  })
  expect(
    arrayPreviewLocked.status === 200 && arrayPreviewLocked.body?.ok === true,
    '⑦ 锁定期间阵列 dryRun 预览仍可用',
    `HTTP ${arrayPreviewLocked.status}`,
  )
  const docWhileLocked = await stateDocument()
  expect(docWhileLocked.document.members.length === 4, '锁定期间文档没有被写（仍是 4 根构件）', String(docWhileLocked.document.members.length))
  await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })
  expect((await stateDocument())?.locked === false, '解锁模型（收尾）')

  /* ── 工具表：两个新工具已注册 ── */
  const tools = await api('api/tools')
  const toolNames = (tools.body?.tools ?? []).map((tool) => tool.name)
  expect(toolNames.includes('struct.copy_members'), '工具表包含 struct.copy_members')
  expect(toolNames.includes('struct.array_members'), '工具表包含 struct.array_members')

  /* ── 收尾截图 / 控制台 / 服务端日志 ── */
  await selectMembers(page, [])
  await page.waitForTimeout(300)
  await shot(page, 'p132-06-after-undo.png')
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
  note(`\nP132 验收：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    exitCode = 1
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
