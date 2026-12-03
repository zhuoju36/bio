/**
 * P133 真机验收：**镜像复制**（P7.11，ADR-0050）。
 *
 * 用法（仓库根目录；默认端口 **5188**，错开 p132 的 5187）：
 *
 *   node docs/ui-mockups/real/p133-acceptance.mjs
 *
 * 脚本自起隔离服务（`/tmp/p133-mirror-*` 数据目录、`BIO_PROFILE=struct`），
 * 在真 Chromium 里跑完设计文档 §10 / ADR-0050 的验收：
 *
 *  ① 选梁关于 X=0 镜像复制 → 新 id、原件不动、坐标正确（i/j 交换）；
 *  ② frame i/j 交换：方向 / 端部释放 / 刚臂偏移 / beta 正确；
 *  ③ 面镜像 → 角点顺序反转、法向正确；
 *  ④ 实体镜像 → 4xx 可操作拒绝、文档不变；
 *  ⑤ 非对称截面 warning（对话框与 API 都显示）；
 *  ⑥ 支座 / 荷载复制与切换关闭（端部换端）；
 *  ⑦ 一步撤销（标签 + 文档 / nextId 恢复）；
 *  ⑧ 锁定 422（dryRun 预览仍可用）。
 *
 * 截图 p133-01…05；日志 `p133-verify-log.txt`；≥ 40 项检查。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P133_PORT ?? 5188)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p133-mirror-data'
const WORKSPACE_DIR = '/tmp/p133-mirror-workspace'
const LOG_PATH = resolve(HERE, 'p133-verify-log.txt')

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
// `/api/struct/state.document` 是 v7：几何从 `joints` 读；面的锚点仍取
// corners[0] / corners[2]（与 v6 的 points 口径一致，只是这里按 v7 现算）。
const membersOf = (state) => {
  const document = state?.document
  if (document === undefined || document === null) return []
  const coords = new Map((document.joints ?? []).map((joint) => [joint.id, joint.coords]))
  return (document.members ?? []).map((member) => {
    const corners = (member.joints ?? []).map((id) => coords.get(id))
    const points = member.kind === 'surface' ? [corners[0], corners[2]].filter(Boolean) : corners
    return { ...member, corners, points }
  })
}
const memberOf = (state, id) => membersOf(state).find((member) => Number(member?.id) === id)
const pointsOf = (state, id) => memberOf(state, id)?.points ?? []
const memberOfJoint = (state, jointId) =>
  membersOf(state).find((member) => (member.joints ?? []).includes(jointId))
const supportsOf = (state) => state?.document?.supports ?? []
const patternsOf = (state) => state?.document?.patterns ?? []
const loadCount = (state) => patternsOf(state).reduce((sum, pattern) => sum + (pattern.loads?.length ?? 0), 0)
const undoSteps = (state) => Number(state?.history?.undoSteps ?? 0)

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

/** 绕过 3 分量检查的"任意数组"（角点个数 3 / 4 都能比）。 */
const cornersEqual = (actual, expected) =>
  Array.isArray(actual) &&
  Array.isArray(expected) &&
  actual.length === expected.length &&
  actual.every((point, index) => pointsClose([point], [expected[index] ?? []]))

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(380)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

const dialog = (page) => page.locator('.bio-dialog').last()

/**
 * 对话框正文文本。
 *
 * 平台对话框把正文放在 `.mirror-root`（部分宿主版本里它不是 `.bio-dialog`
 * 的 innerText 内容），所以优先取正文根；退回 `.bio-dialog` 全文。
 */
async function dialogBodyText(page) {
  const roots = page.locator('.mirror-root')
  if ((await roots.count()) > 0) return roots.last().innerText()
  return dialog(page).innerText()
}

async function waitMirrorDialog(page, timeout = 20000) {
  await page.waitForSelector('.mirror-root', { state: 'visible', timeout })
}

async function waitDialogText(page, text, timeout = 20000) {
  await page.waitForFunction(
    (wanted) => {
      const roots = document.querySelectorAll('.mirror-root')
      if (roots.length > 0) return (roots[roots.length - 1]?.textContent ?? '').includes(wanted)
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

const MIRROR_COMMAND = 'struct.model.transform.mirror'

async function selectMembers(page, members) {
  await page.evaluate((ids) => {
    window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: { members: ids } }))
  }, members)
}

async function openMirror(page) {
  await clickCommand(page, MIRROR_COMMAND)
  await waitMirrorDialog(page)
}

/**
 * 选中 ids 再打开镜像对话框；文档刚被替换（异步刷新会清选择）时重试。
 *
 * 不重试的话，`document-replaced` 之后的选择可能在 300 ms 内被清掉，命令变灰、
 * 点击无效果——脚本会误以为"对话框没打开"。
 */
async function openMirrorFor(page, ids) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await selectMembers(page, ids)
    await page.waitForTimeout(500)
    await clickCommand(page, MIRROR_COMMAND)
    try {
      await page.waitForSelector('.mirror-root', { state: 'visible', timeout: 6000 })
      return true
    } catch {
      // 页面还在刷新 / 选择被清空：重试一次。
    }
  }
  return false
}

async function applyDialog(page, rootClass) {
  await page.click(`.${rootClass}-apply`)
  await page.waitForSelector(`.${rootClass}`, { state: 'detached', timeout: 20000 })
}

/** 打开一个工作区夹具为 editable 文档。 */
async function openWorkspace(workspace, document) {
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document, mode: 'editable', workspace }),
  })
  return opened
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
  note('演示服务已启动（BIO_PROFILE=struct，端口 5188）')

  const fixture = await api('api/state?workspace=portal-frame')
  const fixtureDocument = fixture.body?.projectDocument
  const opened = await openWorkspace('portal-frame', fixtureDocument)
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
  expect(
    pointsClose(pointsOf(base, 2), [
      [0, 0, 4],
      [3, 0, 4],
    ]),
    'B1（#2）几何 = (0,0,4)–(3,0,4)',
  )

  /* ── 浏览器：打开面板，等首屏稳定 ── */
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

  /* ── 功能区：命令存在；空选禁用并说明 ── */
  // P349：变换组在「编辑」页签（旧 model 页签已不存在）。
  await page.locator('.bio-shell-ribbon-tab[data-tab="define"]').first().click()
  await page.waitForTimeout(250)
  expect((await commandButton(page, MIRROR_COMMAND).count()) === 1, '功能区有「镜像复制…」命令')
  expect(
    (await commandTitle(page, MIRROR_COMMAND)).includes('镜像复制'),
    '命令标题是「镜像复制…」',
    await commandTitle(page, MIRROR_COMMAND),
  )
  await selectMembers(page, [])
  await page.waitForTimeout(200)
  expect(await commandDisabled(page, MIRROR_COMMAND), '空选时「镜像复制…」禁用')
  expect(
    /选中/.test(await commandTitle(page, MIRROR_COMMAND)),
    '禁用原因说明"先选中构件 / 连接"',
    await commandTitle(page, MIRROR_COMMAND),
  )
  await selectMembers(page, [2])
  await page.waitForTimeout(250)
  expect(!(await commandDisabled(page, MIRROR_COMMAND)), '选中 B1 后「镜像复制…」启用')

  /* ── 工具表：struct.mirror_copy 已注册 ── */
  const tools = await api('api/tools')
  const toolNames = (tools.body?.tools ?? []).map((tool) => tool.name)
  expect(toolNames.includes('struct.mirror_copy'), '工具表包含 struct.mirror_copy')
  expect(
    (tools.body?.tools ?? []).filter((tool) => tool.name.startsWith('struct.')).length === 75,
    '工具表有 75 个 struct 工具',
    String((tools.body?.tools ?? []).filter((tool) => tool.name.startsWith('struct.')).length),
  )

  /* ── ① dryRun 预览：计数 / 不写文档 ── */
  note('── ① 镜像复制 B1（#2）关于 X=0 平面：dryRun 预览 ──')
  const beforePreview = await stateDocument()
  const preview = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      dryRun: true,
    }),
  })
  expect(preview.status === 200 && preview.body?.ok === true, 'mirror dryRun 返回 200 / ok', `HTTP ${preview.status}`)
  expect(preview.body?.dryRun === true, 'mirror dryRun 返回 dryRun: true')
  expect(preview.body?.action === 'mirror-copy', 'mirror 响应 action = mirror-copy')
  expect(preview.body?.counts?.members === 1, 'dryRun 预览 members = 1', JSON.stringify(preview.body?.counts))
  expect(preview.body?.counts?.supports === 0, 'dryRun 预览 supports = 0（B1 上没有支座）')
  expect(preview.body?.counts?.loads === 1, 'dryRun 预览 loads = 1（B1 j 端的节点荷载）')
  expect(preview.body?.counts?.asymmetricMembers === 0, '矩形截面不是非对称 → 0 warning')
  expect((preview.body?.blocked ?? []).length === 0, 'dryRun 预览没有被拒绝项')
  expect(
    sameJson((await stateDocument()).document.members, beforePreview.document.members),
    'dryRun 不写文档',
  )

  /* ── ① UI：打开对话框 → 预览 → 应用 → 新 id / 原件不动 / 坐标 / 撤销 ── */
  note('── ① UI：对话框预览并应用镜像复制 ──')
  await openMirror(page)
  expect(/镜像复制选中对象/.test(await dialogBodyText(page)) || /镜像复制选中对象/.test(await dialog(page).innerText()), '对话框标题 = 镜像复制选中对象')
  expect(/选中：1 个构件、0 条连接/.test(await dialogBodyText(page)), '对话框显示选择摘要')
  expect(
    (await dialogBodyText(page)).includes('X = 0 平面'),
    '默认平面是 X = 0',
  )
  expect(
    (await page.isChecked('.bio-dialog .mirror-copy-supports')) === true,
    '「复制支座」缺省勾选',
  )
  expect(
    (await page.isChecked('.bio-dialog .mirror-copy-loads')) === true,
    '「复制荷载」缺省勾选',
  )
  expect(
    (await page.isChecked('.bio-dialog .mirror-add-groups')) === false,
    '「加入原编组」缺省不勾选',
  )
  expect(
    (await page.locator('.bio-dialog .mirror-plane-custom').isHidden()) === true,
    '快捷平面时自定义 point/normal 输入隐藏',
  )
  await waitDialogText(page, '将新建 1 构件')
  const dialogText = await dialogBodyText(page)
  expect(/将新建 1 构件、0 支座、1 荷载条目/.test(dialogText), '对话框预览：1 构件 / 0 支座 / 1 荷载条目')
  expect(/镜像只是复制方式/.test(dialogText), '对话框说明"镜像只是复制方式 / 原件不动"')
  await shot(page, 'p133-01-mirror-dialog.png')

  const beforeUiApply = await stateDocument()
  const expectedCopyId = Number(beforeUiApply?.document?.nextId)
  await applyDialog(page, 'mirror')
  await waitUntil(
    async () => membersOf(await stateDocument()).length === 5,
    '镜像复制后构件数 4 → 5',
    20000,
  )
  const afterUiApply = await stateDocument()
  expect(memberOf(afterUiApply, expectedCopyId) !== undefined, '副本用文档 nextId 作为新 id', String(expectedCopyId))
  expect(
    pointsClose(pointsOf(afterUiApply, expectedCopyId), [
      [-3, 0, 4],
      [0, 0, 4],
    ]),
    '副本几何 = 反射 + i/j 交换（(−3,0,4)–(0,0,4)）',
    JSON.stringify(pointsOf(afterUiApply, expectedCopyId)),
  )
  expect(
    sameJson(pointsOf(afterUiApply, 2), pointsOf(beforeUiApply, 2)),
    '原件 B1（#2）几何逐位不变',
  )
  expect(
    memberOf(afterUiApply, expectedCopyId)?.name === 'B1-副本',
    '副本名称自动加「-副本」',
    String(memberOf(afterUiApply, expectedCopyId)?.name),
  )
  expect(
    Number(afterUiApply?.document?.nextId) === expectedCopyId + 1,
    'nextId 前移 1',
    String(afterUiApply?.document?.nextId),
  )
  const copiedLoads = patternsOf(afterUiApply)
    .flatMap((pattern) => pattern.loads ?? [])
    .filter((load) => Number(load?.member) === expectedCopyId)
  expect(copiedLoads.length === 1, '节点荷载被复制到副本', JSON.stringify(copiedLoads))
  expect(
    copiedLoads[0]?.end === 'i',
    '节点荷载端部跟着换端（原 j → 副本 i）',
    JSON.stringify(copiedLoads[0]),
  )
  await shot(page, 'p133-02-mirrored-beam.png')

  /* ── ⑦ 一步撤销 ── */
  note('── ⑦ 一步撤销 ──')
  const undoMirror = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(undoMirror.status === 200 && undoMirror.body?.ok === true, 'POST /api/struct/undo 成功')
  expect(
    undoMirror.body?.label === '镜像复制 1 个构件',
    '⑦ 撤销标签 = 镜像复制 1 个构件',
    String(undoMirror.body?.label),
  )
  const afterUndo = await stateDocument()
  expect(
    afterUndo.document.members.length === beforeUiApply.document.members.length,
    '⑦ 一次撤销回退镜像副本',
    String(afterUndo.document.members.length),
  )
  expect(
    Number(afterUndo?.document?.nextId) === Number(beforeUiApply?.document?.nextId),
    '撤销恢复 nextId（不留下编号空洞）',
    String(afterUndo?.document?.nextId),
  )
  expect(
    sameJson(afterUndo.document.supports, beforeUiApply.document.supports) &&
      sameJson(afterUndo.document.patterns, beforeUiApply.document.patterns),
    '撤销恢复支座 / 荷载',
  )

  /* ── ② frame 手性：释放 / 刚臂偏移 / beta ── */
  note('── ② frame i/j 交换：端部释放 / 偏心 / beta ──')
  const updated = await api('api/struct/members', {
    method: 'POST',
    body: JSON.stringify({
      action: 'update',
      id: 2,
      member: {
        beta: 0.2,
        offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] },
        releases: { i: ['ux'], j: ['ry', 'rz'] },
      },
    }),
  })
  expect(updated.status === 200 && updated.body?.ok === true, '② 给 B1 设置 beta / 端部释放 / 刚臂偏移')
  const chiralSource = memberOf(await stateDocument(), 2)
  expect(
    pointsClose(chiralSource?.points, [
      [0, 0, 4],
      [3, 0, 4],
    ]) && chiralSource?.beta === 0.2,
    '② 源构件已带 beta=0.2 与释放 / 偏移',
  )
  const chiralPreview = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      options: { copySupports: false, copyLoads: false },
      dryRun: true,
    }),
  })
  expect(chiralPreview.status === 200 && chiralPreview.body?.ok === true, '② 手性 dryRun 成功')
  const beforeChiral = await stateDocument()
  const chiralId = Number(beforeChiral?.document?.nextId)
  const chiralWrite = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      options: { copySupports: false, copyLoads: false },
    }),
  })
  expect(chiralWrite.status === 200 && chiralWrite.body?.ok === true, '② 手性镜像写入成功')
  const afterChiral = await stateDocument()
  const chiralCopy = memberOf(afterChiral, chiralId)
  expect(
    pointsClose(chiralCopy?.points, [
      [-3, 0, 4],
      [0, 0, 4],
    ]),
    '② 副本 points 反序（i/j 交换）',
    JSON.stringify(chiralCopy?.points),
  )
  expect(chiralCopy?.beta === 0.2, '② beta 保持不变（截面相对杆件的安装角）', String(chiralCopy?.beta))
  expect(
    sameJson(chiralCopy?.releases, { i: ['ry', 'rz'], j: ['ux'] }),
    '② 端部释放换端（原 i=[ux] → 副本 j；原 j=[ry,rz] → 副本 i）',
    JSON.stringify(chiralCopy?.releases),
  )
  expect(
    pointsClose([chiralCopy?.offsets?.i ?? []], [[0, 0.2, 0]]),
    '② 刚臂偏移 i 端 = 原 j 端反射',
    JSON.stringify(chiralCopy?.offsets),
  )
  expect(
    pointsClose([chiralCopy?.offsets?.j ?? []], [[-0.1, 0, 0]]),
    '② 刚臂偏移 j 端 = 原 i 端反射（x 变号）',
    JSON.stringify(chiralCopy?.offsets),
  )
  await selectMembers(page, [chiralId])
  await page.waitForTimeout(400)
  await shot(page, 'p133-03-frame-chirality.png')
  const undoChiral = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(
    undoChiral.status === 200 && undoChiral.body?.label === '镜像复制 1 个构件',
    '② 撤销镜像（标签正确）',
    String(undoChiral.body?.label),
  )
  // 恢复 B1 的原始字段（清空 beta / 释放 / 偏移）。
  const resetMember = await api('api/struct/members', {
    method: 'POST',
    body: JSON.stringify({
      action: 'update',
      id: 2,
      member: { beta: null, offsets: null, releases: null },
    }),
  })
  expect(resetMember.status === 200 && resetMember.body?.ok === true, '② 恢复 B1 原始字段')

  /* ── ⑥ 支座 / 荷载复制与切换关闭 ── */
  note('── ⑥ 支座 / 荷载复制与切换关闭 ──')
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
    '⑥ 给 B1 的 j 端加铰支座',
    addedSupport.body?.issues?.[0]?.message ?? addedSupport.body?.error?.message ?? '',
  )
  const supportId = Number(addedSupport.body?.id)
  expect(Number.isInteger(supportId), '⑥ 新支座拿到 id', String(supportId))
  const beforeSupportMirror = await stateDocument()
  expect(
    supportsOf(beforeSupportMirror).length === 3,
    '⑥ 现在有 3 个支座',
    String(supportsOf(beforeSupportMirror).length),
  )
  const supportMirrorPreview = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      dryRun: true,
    }),
  })
  expect(
    supportMirrorPreview.body?.counts?.supports === 1,
    '⑥ dryRun 预览 supports = 1（锚在 B1 j 端）',
    JSON.stringify(supportMirrorPreview.body?.counts),
  )
  expect(
    supportMirrorPreview.body?.counts?.loads === 1,
    '⑥ dryRun 预览 loads = 1',
    JSON.stringify(supportMirrorPreview.body?.counts),
  )
  const supportCopyId = Number(beforeSupportMirror?.document?.nextId)
  const supportWrite = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
    }),
  })
  expect(supportWrite.status === 200 && supportWrite.body?.ok === true, '⑥ 支座 / 荷载镜像写入成功')
  const afterSupportMirror = await stateDocument()
  expect(
    supportsOf(afterSupportMirror).length === 4,
    '⑥ 支座条目被复制（3 → 4）',
    String(supportsOf(afterSupportMirror).length),
  )
  const copiedSupport = supportsOf(afterSupportMirror).find(
    (support) => memberOfJoint(afterSupportMirror, support.joint)?.id === supportCopyId,
  )
  const copiedSupportMember = memberOf(afterSupportMirror, supportCopyId)
  expect(copiedSupport !== undefined, '⑥ 新支座锚在副本构件上', JSON.stringify(supportsOf(afterSupportMirror)))
  expect(
    copiedSupport?.joint === copiedSupportMember?.joints?.[0],
    '⑥ 支座端部换端（原 j → 副本 i）',
    JSON.stringify(copiedSupport),
  )
  const afterSupportLoads = patternsOf(afterSupportMirror)
    .flatMap((pattern) => pattern.loads ?? [])
    .filter((load) => memberOfJoint(afterSupportMirror, load?.joint)?.id === supportCopyId)
  expect(afterSupportLoads.length === 1, '⑥ 荷载条目被复制（进入同一荷载样式）')
  expect(
    afterSupportLoads[0]?.joint === copiedSupportMember?.joints?.[0],
    '⑥ 节点荷载端部换端（原 j → 副本 i）',
    JSON.stringify(afterSupportLoads[0]),
  )
  expect(
    patternsOf(afterSupportMirror).length === patternsOf(beforeSupportMirror).length,
    '⑥ 不新建荷载样式',
  )
  await api('api/struct/undo', { method: 'POST', body: '{}' })

  const toggled = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      options: { copySupports: false, copyLoads: false },
      dryRun: true,
    }),
  })
  expect(
    toggled.body?.counts?.supports === 0 && toggled.body?.counts?.loads === 0,
    '⑥ 关闭复制支座 / 荷载后 dryRun 计数为 0',
    JSON.stringify(toggled.body?.counts),
  )
  const beforeToggled = await stateDocument()
  const toggledWrite = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      options: { copySupports: false, copyLoads: false },
    }),
  })
  expect(toggledWrite.status === 200 && toggledWrite.body?.ok === true, '⑥ 关闭附属对象后写入成功')
  const afterToggled = await stateDocument()
  expect(
    supportsOf(afterToggled).length === supportsOf(beforeToggled).length &&
      loadCount(afterToggled) === loadCount(beforeToggled),
    '⑥ 关闭后不新增支座 / 荷载（只复制几何）',
  )
  await api('api/struct/undo', { method: 'POST', body: '{}' })

  /* ── ⑤ 非对称截面 warning ── */
  note('── ⑤ 非对称截面 warning（槽钢） ──')
  const channelCreate = await api('api/struct/definitions/frame-section', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      section: {
        name: 'P133 槽钢 C200',
        shape: 'channel',
        params: { h: 0.2, b: 0.075, tw: 0.009, tf: 0.011 },
      },
    }),
  })
  expect(
    channelCreate.status === 200 && Number.isInteger(channelCreate.body?.id),
    '⑤ 新建槽钢截面',
    channelCreate.body?.error?.message ?? '',
  )
  const channelId = Number(channelCreate.body?.id)
  const setChannel = await api('api/struct/members', {
    method: 'POST',
    body: JSON.stringify({ action: 'update', id: 2, member: { sectionId: channelId } }),
  })
  expect(setChannel.status === 200 && setChannel.body?.ok === true, '⑤ B1 改用槽钢截面')
  const asymmetricPreview = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      dryRun: true,
    }),
  })
  expect(
    asymmetricPreview.body?.counts?.asymmetricMembers === 1,
    '⑤ dryRun counts.asymmetricMembers = 1',
    JSON.stringify(asymmetricPreview.body?.counts),
  )
  expect(
    /非双对称/.test(String((asymmetricPreview.body?.warnings ?? []).join('\n'))),
    '⑤ warnings 说明"不是双对称"',
  )
  expect(
    /镜像截面定义/.test(String((asymmetricPreview.body?.warnings ?? []).join('\n'))),
    '⑤ warnings 建议新建镜像截面',
  )
  expect(await openMirrorFor(page, [2]), '⑤ 打开镜像复制对话框（B1 已选中）')
  await waitDialogText(page, '非对称截面 warning')
  const warningText = await dialogBodyText(page)
  expect(/1 个非对称截面 warning/.test(warningText), '⑤ 对话框显示"1 个非对称截面 warning"')
  expect(/槽钢 C200/.test(warningText), '⑤ 对话框点名槽钢截面')
  await shot(page, 'p133-04-asymmetric-warning.png')
  await page.click('.bio-dialog .mirror-cancel')
  await page.waitForSelector('.mirror-root', { state: 'detached', timeout: 20000 })
  const undoChannel = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(undoChannel.status === 200 && undoChannel.body?.ok === true, '⑤ 撤销"改 B1 截面"一步')

  /* ── ③ 面镜像：角点顺序反转、法向正确 ── */
  note('── ③ 面镜像（plate 工作区） ──')
  const plateState = await api('api/state?workspace=plate')
  const plateDocument = plateState.body?.projectDocument
  const openedPlate = await openWorkspace('plate', plateDocument)
  expect(openedPlate.status === 200 && openedPlate.body?.ok !== false, '③ 打开 plate 工作区（editable）')
  const plateBefore = await stateDocument()
  const surface = membersOf(plateBefore).find((member) => member?.kind === 'surface')
  expect(surface !== undefined, '③ plate 工作区里有面构件')
  const surfaceId = Number(surface?.id)
  expect(
    cornersEqual(surface?.corners, [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ]),
    '③ 面 #1 角点 = 1 m × 1 m 逆时针',
    JSON.stringify(surface?.corners),
  )
  const surfacePreview = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [surfaceId] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      options: { copySupports: false, copyLoads: false },
      dryRun: true,
    }),
  })
  expect(surfacePreview.status === 200 && surfacePreview.body?.ok === true, '③ 面镜像 dryRun 成功', JSON.stringify(surfacePreview.body?.issues ?? []))
  expect(surfacePreview.body?.counts?.members === 1, '③ 预览 members = 1')
  expect(surfacePreview.body?.counts?.asymmetricMembers === 0, '③ 面构件不参与"非对称截面"warning')
  const surfaceCopyId = Number(plateBefore?.document?.nextId)
  const surfaceWrite = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [surfaceId] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      options: { copySupports: false, copyLoads: false },
    }),
  })
  expect(surfaceWrite.status === 200 && surfaceWrite.body?.ok === true, '③ 面镜像写入成功', JSON.stringify(surfaceWrite.body?.issues ?? []))
  const plateAfter = await stateDocument()
  const surfaceCopy = memberOf(plateAfter, surfaceCopyId)
  expect(surfaceCopy !== undefined, '③ 面副本拿新 id', String(surfaceCopyId))
  expect(
    cornersEqual(surfaceCopy?.corners, [
      [0, 0, 0],
      [0, 1, 0],
      [-1, 1, 0],
      [-1, 0, 0],
    ]),
    '③ 角点顺序反转（以原 points[0] 的镜像为起点）',
    JSON.stringify(surfaceCopy?.corners),
  )
  expect(
    pointsClose(surfaceCopy?.points, [
      [0, 0, 0],
      [-1, 1, 0],
    ]),
    '③ 锚点口径 points[0]=corners[0] / points[last]=corners[2]',
    JSON.stringify(surfaceCopy?.points),
  )
  const corners = surfaceCopy?.corners ?? []
  const c0 = corners[0] ?? []
  const c1 = corners[1] ?? []
  const c2 = corners[2] ?? []
  const normalZ =
    (Number(c1[0]) - Number(c0[0])) * (Number(c2[1]) - Number(c1[1])) -
    (Number(c1[1]) - Number(c0[1])) * (Number(c2[0]) - Number(c1[0]))
  expect(normalZ > 0, '③ 副本法向仍是 +Z（X 镜像不翻 Z 法向；角点序已反转保持右手系）', String(normalZ))
  expect(
    sameJson(corners, surface?.corners) === false,
    '③ 原件角点序未被改写',
  )
  await api('api/struct/undo', { method: 'POST', body: '{}' })

  /* ── ④ 实体镜像：4xx 可操作拒绝、文档不变 ── */
  note('── ④ 实体（solid）镜像被拒绝 ──')
  const materialId = Number((fixtureDocument?.materials ?? [])[0]?.id)
  const solidId = Number(fixtureDocument?.nextId)
  const solidDocument = {
    ...fixtureDocument,
    nextId: solidId + 1,
    members: [
      ...(fixtureDocument?.members ?? []),
      {
        id: solidId,
        kind: 'solid',
        materialId,
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
      },
    ],
  }
  const openedSolid = await openWorkspace('p133-solid', solidDocument)
  expect(openedSolid.status === 200, '④ 打开带实体构件的文档（editable）', `HTTP ${openedSolid.status}`)
  const solidBefore = await stateDocument()
  expect(
    memberOf(solidBefore, solidId)?.kind === 'solid',
    '④ 文档里有一个体块构件',
    String(memberOf(solidBefore, solidId)?.kind),
  )
  const solidReject = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [solidId] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
    }),
  })
  expect(solidReject.status === 400 && solidReject.body?.ok === false, '④ 实体内镜像 → 400', `HTTP ${solidReject.status}`)
  expect(
    /体块|solid/.test(String(solidReject.body?.issues?.[0]?.message ?? '')),
    '④ 错误说明"体块不支持实体镜像复制"',
    String(solidReject.body?.issues?.[0]?.message ?? ''),
  )
  expect(
    /Jacobian/.test(String(solidReject.body?.issues?.[0]?.message ?? '')),
    '④ 错误说明 Jacobian 变负的原因',
  )
  expect(
    solidReject.body?.issues?.[0]?.field === 'targets.memberIds',
    '④ 错误定位到 targets.memberIds',
    String(solidReject.body?.issues?.[0]?.field),
  )
  expect(
    sameJson((await stateDocument()).document.members, solidBefore.document.members) &&
      undoSteps(await stateDocument()) === undoSteps(solidBefore),
    '④ 拒绝后文档与撤销栈都不变',
  )

  // UI：选中实体 → 打开镜像对话框 → 显示拒绝原因（截图 5）
  expect(await openMirrorFor(page, [solidId]), '④ 打开镜像复制对话框（实体已选中）')
  await waitDialogText(page, '体块', 30000)
  const solidDialogText = await dialogBodyText(page)
  expect(
    /影响预览失败/.test(solidDialogText) && /体块/.test(solidDialogText),
    '④ 对话框提示预览失败并给出"体块"原因',
  )
  expect(/Jacobian/.test(solidDialogText), '④ 对话框显示 Jacobian 原文')
  expect(
    (await page.locator('.bio-dialog .mirror-apply').isDisabled()) === true,
    '④ 预览被拒绝时「应用」禁用',
  )
  await shot(page, 'p133-05-solid-blocked.png')
  await page.click('.bio-dialog .mirror-cancel')
  await page.waitForSelector('.mirror-root', { state: 'detached', timeout: 20000 })

  /* ── 回到 portal-frame；⑧ 锁定 422 / dryRun 仍可用 ── */
  const reopened = await openWorkspace('portal-frame', fixtureDocument)
  expect(reopened.status === 200 && reopened.body?.ok !== false, '收尾重新打开 portal-frame')
  await waitUntil(
    async () => (await stateDocument())?.document?.members?.length === 4,
    '重新打开后仍是 4 根构件',
    20000,
  )

  const invalidBefore = await stateDocument()
  const zeroNormal = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({ targets: { memberIds: [2] }, plane: { point: [0, 0, 0], normal: [0, 0, 0] } }),
  })
  expect(zeroNormal.status === 400, '平面零法向 → 400', `HTTP ${zeroNormal.status}`)
  expect(
    zeroNormal.body?.issues?.[0]?.field === 'plane.normal' &&
      /零向量/.test(String(zeroNormal.body?.issues?.[0]?.message ?? '')),
    '平面零法向错误定位到 plane.normal 且说明零向量',
    String(zeroNormal.body?.issues?.[0]?.message ?? ''),
  )
  const unknownMember = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({ targets: { memberIds: [999] }, plane: { point: [0, 0, 0], normal: [1, 0, 0] } }),
  })
  expect(unknownMember.status === 400, '未知构件 id → 400', `HTTP ${unknownMember.status}`)
  expect(
    /不存在的构件 999/.test(String(unknownMember.body?.issues?.[0]?.message ?? '')),
    '未知 id 错误可操作',
  )
  const missingPlane = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({ targets: { memberIds: [2] } }),
  })
  expect(missingPlane.status === 400, '缺 plane → 400', `HTTP ${missingPlane.status}`)
  expect(
    missingPlane.body?.issues?.[0]?.field === 'plane',
    '缺 plane 错误定位到 plane',
    String(missingPlane.body?.issues?.[0]?.field),
  )
  expect(
    sameJson((await stateDocument()).document.members, invalidBefore.document.members),
    '全部无效请求后文档不变',
  )

  note('── ⑧ 锁定契约 ──')
  const locked = await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: true }) })
  expect(locked.status === 200 && locked.body?.locked === true, '⑧ 锁定模型')
  const mirrorLocked = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({ targets: { memberIds: [2] }, plane: { point: [0, 0, 0], normal: [1, 0, 0] } }),
  })
  expect(
    mirrorLocked.status === 422 && mirrorLocked.body?.error?.code === 'model-locked',
    '⑧ 锁定期间镜像复制 → 422 model-locked',
    `HTTP ${mirrorLocked.status}`,
  )
  const mirrorPreviewLocked = await api('api/struct/mirror-copy', {
    method: 'POST',
    body: JSON.stringify({
      targets: { memberIds: [2] },
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      dryRun: true,
    }),
  })
  expect(
    mirrorPreviewLocked.status === 200 && mirrorPreviewLocked.body?.ok === true,
    '⑧ 锁定期间 dryRun 预览仍可用（预览不是编辑）',
    `HTTP ${mirrorPreviewLocked.status}`,
  )
  const docWhileLocked = await stateDocument()
  expect(
    docWhileLocked.document.members.length === 4,
    '⑧ 锁定期间文档没有被写（仍是 4 根构件）',
    String(docWhileLocked.document.members.length),
  )
  await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })
  expect((await stateDocument())?.locked === false, '解锁模型（收尾）')

  /* ── 收尾：控制台 / 服务端日志 ── */
  await selectMembers(page, [])
  await page.waitForTimeout(300)
  expect(pageErrors.length === 0, '页面无未捕获异常', pageErrors.slice(0, 2).join(' | '))
  // 对话框的 dryRun 预览对"实体内镜像"故意返回 400；浏览器会把这条 fetch 记成
  // "Failed to load resource: 400"。它是**预期**的（页面内已显示可操作原因），
  // 只把其余 error 当作缺陷。
  const unexpectedConsoleErrors = consoleErrors.filter(
    (line) => !/Failed to load resource.*400/.test(line),
  )
  expect(
    unexpectedConsoleErrors.length === 0,
    '控制台 0 条非预期 error（仅允许对话框预览的预期 400）',
    unexpectedConsoleErrors.slice(0, 3).join(' | '),
  )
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
  note(`\nP133 验收：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    exitCode = 1
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
