/**
 * P131 真机验收：**结构对象三维变换（移动 / 旋转）数值面板**（P7.9）。
 *
 * 用法（仓库根目录；默认端口 **5186**，错开 p125 的 5185 / p129 的 5229）：
 *
 *   node docs/ui-mockups/real/p131-acceptance.mjs
 *
 * 脚本自起隔离服务（`/tmp/p131-transform-*` 数据目录、`BIO_PROFILE=struct`），
 * 在真 Chromium 里跑完设计文档 §11 的 T2 验收：
 *
 *  ① 选中一根梁 → 「移动…」对话框（auto）→ 影响预览写明"拆开 2 处共享节点" →
 *     应用：梁端点与柱顶 / 相邻梁端拆开，柱与另一根梁不动；
 *  ② 框选整榀（4 根）→ 移动：无一分裂、整块刚性移动；
 *  ③ 切「联动」→ 只选梁时柱顶跟随（柱被拉长），连接端点也跟随；
 *  ④ 绕竖轴 90° 旋转（pivot=原点、轴=Z、角度=90°）：保长，共享节点拆开；
 *  ⑤ 影响预览拦下"会被拒绝"的变换（零长度构件）：显示原因、「应用」禁用；
 *  ⑥ 引用跟随：组 nodeRefs 改到新坐标、节点荷载锚在构件端随构件走、支座不变、
 *     未选中的连接留在原坐标；
 *  ⑦ 撤销：一步回到变换前（标签含"拆开 N 节点"）。
 *
 * 截图 p131-01…07；日志 `p131-verify-log.txt`。
 *
 * **镜像是后续任务**（原地反射改手性，改为 mirror-copy，见 ADR-0047），本验收
 * 不含镜像项；服务端对 `kind: 'mirror'` 显式拒绝。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P131_PORT ?? 5186)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p131-transform-data'
const WORKSPACE_DIR = '/tmp/p131-transform-workspace'
const LOG_PATH = resolve(HERE, 'p131-verify-log.txt')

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
const children = []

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
  children.push(proc)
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
const pointsOf = (state, id) => memberOf(state, id)?.points ?? []
const groupsOf = (state) => state?.document?.groups ?? []
const groupByName = (state, name) => groupsOf(state).find((group) => group.name === name)
const linksOf = (state) => state?.document?.links ?? []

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

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(360)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

const dialog = (page) => page.locator('.bio-dialog').last()

/** 等对话框可见（`.transform-root` 是变换面板的根）。 */
async function waitTransformDialog(page, timeout = 20000) {
  await page.waitForSelector('.transform-root', { state: 'visible', timeout })
}

/** 等**最后一个**对话框的文本里出现某段话（预览防抖后才会出现）。 */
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

/** 读**最后一个**对话框的文本（预览 / 错误行都在里面）。 */
async function dialogText(page) {
  return dialog(page).innerText()
}

const commandButton = (page, id) => page.locator(`[data-command="${id}"]`)

async function commandDisabled(page, id) {
  return (await commandButton(page, id).getAttribute('aria-disabled')) === 'true'
}

async function commandTitle(page, id) {
  return (await commandButton(page, id).getAttribute('title')) ?? ''
}

async function clickCommand(page, id) {
  await commandButton(page, id).click()
}

/** 视口 / 画布选择广播（与真实框选同一条窗口事件；工作台按它更新选择状态）。 */
async function selectMembers(page, members) {
  await page.evaluate((ids) => {
    window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: { members: ids } }))
  }, members)
}

/** 模型树默认折叠（P7.7）：先「全部展开」，否则构件 / 节点行根本不在 DOM 里。 */
async function expandTree(page) {
  const button = page.locator('[data-action="expand-all"]').first()
  if ((await button.count()) === 0) return
  await button.click()
  await page.waitForTimeout(400)
}

/**
 * 点模型树行（构件 / 节点）：与用户点树是同一条 `store.select` 路径。
 *
 * 树是虚拟列表：行不在可见窗口里时先滚到组附近再点。夹具只有十几行，
 * 「全部展开」后通常一屏可见；这里仍写重试，避免窗口高度差异把用例变成偶发。
 */
async function clickTreeRow(page, kind, id) {
  const selector = `[data-item-kind="${kind}"][data-item-id="${String(id)}"]`
  const row = page.locator(selector).first()
  if ((await row.count()) === 0) {
    await page.locator('.bio-tree-scroll').first().evaluate((element) => {
      element.scrollTop = 0
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await page.waitForTimeout(300)
  }
  await row.click({ timeout: 20000 })
}

async function clearSelection(page) {
  await selectMembers(page, [])
}

async function openTransform(page, commandId) {
  await clickCommand(page, commandId)
  await waitTransformDialog(page)
}

async function applyDialog(page) {
  await page.click('.transform-apply')
  await page.waitForSelector('.transform-root', { state: 'detached', timeout: 20000 })
}

async function cancelDialog(page) {
  await page.click('.transform-cancel')
  await page.waitForSelector('.transform-root', { state: 'detached', timeout: 20000 })
}

async function setSelect(page, className, value) {
  await page.selectOption(`.bio-dialog ${className}`, value)
}

async function fillInput(page, className, value) {
  await page.fill(`.bio-dialog ${className}`, String(value))
}

async function undo() {
  return api('api/struct/undo', { method: 'POST', body: '{}' })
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

  /* ── 0. 打开 portal-frame（4 根构件：两柱 + 两段梁） ── */
  const fixture = await api('api/state?workspace=portal-frame')
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({
      document: fixture.body?.projectDocument,
      mode: 'editable',
      workspace: 'portal-frame',
    }),
  })
  expect(opened.status === 200 && opened.body?.ok !== false, 'POST /api/struct/open 打开 portal-frame')
  const base = await stateDocument()
  expect(membersOf(base).length === 4, 'portal-frame 有 4 根构件', String(membersOf(base).length))
  expect(
    pointsClose(pointsOf(base, 2), [
      [0, 0, 4],
      [3, 0, 4],
    ]),
    'B1（#2）初始为 (0,0,4)–(3,0,4)',
  )

  /* ── 0b. 求解基线（"结果过期"必须与"从未求解"分开） ── */
  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: 'portal-frame' }),
  })
  expect(solved.status === 200, 'POST /api/solve 求解成功（结果过期基线）', `HTTP ${solved.status}`)
  const afterSolve = await stateDocument()
  expect(afterSolve?.run !== undefined && afterSolve?.stale === false, '刚求解完的结果不过期')

  /* ── 0d. 建一个"节点组"（节点引用是坐标，变换后必须重写，否则悬空） ── */
  const createdGroup = await api('api/struct/groups', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      group: { name: '节点组', kind: 'explicit-set', membership: 'explicit' },
      nodeRefs: [
        [0, 0, 4],
        [3, 0, 4],
      ],
    }),
  })
  expect(
    createdGroup.status === 200 && createdGroup.body?.ok === true,
    'POST /api/struct/groups 建「节点组」（2 个节点引用）',
    createdGroup.body?.error?.message ?? '',
  )
  const withGroup = await stateDocument()
  expect(
    (groupByName(withGroup, '节点组')?.nodeRefs ?? []).length === 2,
    '「节点组」有 2 个节点引用',
    JSON.stringify(groupByName(withGroup, '节点组')?.nodeRefs),
  )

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

  // 页面加载会重新打开工作区文档（组随之消失）：在**页面稳定之后**重建组。
  const pageGroup = await api('api/struct/groups', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      group: { name: '节点组', kind: 'explicit-set', membership: 'explicit' },
      nodeRefs: [
        [0, 0, 4],
        [3, 0, 4],
      ],
    }),
  })
  expect(
    pageGroup.status === 200 && pageGroup.body?.ok === true,
    '页面稳定后重建「节点组」（2 个节点引用）',
    pageGroup.body?.error?.message ?? '',
  )
  // 页面加载也会清掉结果缓存：在浏览器会话里再求解一次，让"变换 → 过期"可观察。
  const solvedAgain = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: 'portal-frame' }),
  })
  expect(solvedAgain.status === 200, '浏览器会话里重新求解（过期基线）', `HTTP ${solvedAgain.status}`)
  await waitUntil(async () => (await stateDocument())?.locked === true, '求解后自动锁模型', 15000)
  const unlockedAgain = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: false }),
  })
  expect(unlockedAgain.status === 200 && unlockedAgain.body?.locked === false, '再次解锁模型')
  const baseline = await stateDocument()
  expect(baseline?.run !== undefined && baseline?.stale === false, '解锁后结果仍在且不过期')

  /* ── 切到「建模」页：变换命令在「变换」组 ── */
  await page.click('[data-tab="model"]')
  await page.waitForTimeout(200)
  await expandTree(page)
  const translateId = 'struct.model.transform.translate'
  const rotateId = 'struct.model.transform.rotate'
  expect((await commandButton(page, translateId).count()) === 1, '功能区有「移动…」命令')
  expect((await commandButton(page, rotateId).count()) === 1, '功能区有「旋转…」命令')

  /* ── 空选：命令 disabled 并说明原因 ── */
  await clearSelection(page)
  await page.waitForTimeout(200)
  expect(await commandDisabled(page, translateId), '空选时「移动…」禁用')
  expect(/选中/.test(await commandTitle(page, translateId)), '禁用原因说明"先选中对象"', await commandTitle(page, translateId))

  /* ── ① 选梁（模型树点行）→ 移动 → 拆开柱节点 ── */
  note('── ① 选梁移动：拆开共享节点，柱不动 ──')
  await clickTreeRow(page, 'member', 2)
  await page.waitForTimeout(300)
  expect(!(await commandDisabled(page, translateId)), '选中 B1 后「移动…」启用')

  await openTransform(page, translateId)
  expect(/选中：1 个构件、0 个节点、0 条连接/.test(await dialogText(page)), '对话框显示选择摘要（1 个构件）')
  await waitDialogText(page, '平移后没有节点改变坐标')
  expect(true, '打开即显示影响预览（Δ=0 → 没有对象移动）')
  await fillInput(page, '.transform-dx-z', 1)
  await waitDialogText(page, '移动 1 个构件、2 个节点')
  expect(true, 'ΔZ=1 后影响预览：移动 1 个构件、2 个节点')
  expect(/拆开 2 处共享节点/.test(await dialogText(page)), '影响预览写明拆开 2 处共享节点')
  expect(!/不是有效数字/.test(await dialogText(page)), 'ΔZ=1 是合法数字（无字段错误）')
  await shot(page, 'p131-01-move-dialog-preview.png')

  await applyDialog(page)
  await waitUntil(async () => {
    const state = await stateDocument()
    return pointClose(pointsOf(state, 2)[0], [0, 0, 5])
  }, 'B1 已上移到 z=5')
  const afterBeamMove = await stateDocument()
  expect(pointsClose(pointsOf(afterBeamMove, 2), [[0, 0, 5], [3, 0, 5]]), 'B1 两端到 z=5', JSON.stringify(pointsOf(afterBeamMove, 2)))
  expect(
    pointsClose(pointsOf(afterBeamMove, 1), [[0, 0, 0], [0, 0, 4]]),
    'C1 柱留在原坐标（共享节点被拆开）',
    JSON.stringify(pointsOf(afterBeamMove, 1)),
  )
  expect(
    pointsClose(pointsOf(afterBeamMove, 3), [[3, 0, 4], [6, 0, 4]]),
    'B2 梁留在原坐标（共享节点被拆开）',
    JSON.stringify(pointsOf(afterBeamMove, 3)),
  )
  expect(
    pointsClose(pointsOf(afterBeamMove, 4), [[6, 0, 0], [6, 0, 4]]),
    'C2 柱不动',
  )
  expect(afterBeamMove?.stale === true, '变换后求解结果标记过期')
  expect(afterBeamMove?.run === undefined, '过期结果不再随快照下发')
  expect(
    afterBeamMove?.history?.undoLabel === '移动 1 个构件（拆开 2 节点）',
    '撤销标签 = 移动 1 个构件（拆开 2 节点）',
    String(afterBeamMove?.history?.undoLabel),
  )
  const movedGroupRefs = groupByName(afterBeamMove, '节点组')?.nodeRefs ?? []
  expect(
    movedGroupRefs.some((point) => pointClose(point, [0, 0, 5])) &&
      movedGroupRefs.some((point) => pointClose(point, [3, 0, 5])),
    '组 nodeRefs 重写到新坐标（0,0,5）/（3,0,5）',
    JSON.stringify(movedGroupRefs),
  )
  expect(linksOf(afterBeamMove).length === 0, '本场景还没建连接（引用跟随在③验证）')
  const deadPattern = (afterBeamMove?.document?.patterns ?? []).find((pattern) => pattern.name === '恒载样式')
  const windPattern = (afterBeamMove?.document?.patterns ?? []).find((pattern) => pattern.name === '风载样式')
  expect(
    deadPattern?.loads?.[0]?.kind === 'nodal' &&
      deadPattern.loads[0].member === 2 &&
      deadPattern.loads[0].end === 'j',
    '跨中节点荷载仍锚在 B1 的 j 端（随构件走，不重复移动）',
    JSON.stringify(deadPattern?.loads?.[0]),
  )
  expect(
    windPattern?.loads?.[0]?.kind === 'nodal' && windPattern.loads[0].member === 1,
    '柱顶风荷载仍锚在 C1（柱没动）',
  )
  const supports = afterBeamMove?.document?.supports ?? []
  expect(supports.length === 2, '两个支座仍在（锚在构件端，随构件自动跟随）', String(supports.length))
  expect(
    supports.some((support) => support.target?.member === 1 && support.target?.end === 'i') &&
      supports.some((support) => support.target?.member === 4 && support.target?.end === 'i'),
    '支座目标仍是 1.i / 4.i（未悬空）',
  )
  await shot(page, 'p131-02-move-applied-split.png')

  /* ── ⑦ 撤销：一步回到变换前 ── */
  note('── ⑦ 撤销：一步回退 ──')
  const undoneBeam = await undo()
  expect(undoneBeam.status === 200 && undoneBeam.body?.ok === true, '一步撤销变换成功')
  expect(
    undoneBeam.body?.label === '移动 1 个构件（拆开 2 节点）',
    '撤销的是"移动 1 个构件（拆开 2 节点）"这一步',
    String(undoneBeam.body?.label),
  )
  const afterUndo = await stateDocument()
  expect(pointsClose(pointsOf(afterUndo, 2), [[0, 0, 4], [3, 0, 4]]), '撤销后 B1 几何完全回退')
  const restoredRefs = groupByName(afterUndo, '节点组')?.nodeRefs ?? []
  expect(
    restoredRefs.some((point) => pointClose(point, [0, 0, 4])) &&
      restoredRefs.some((point) => pointClose(point, [3, 0, 4])),
    '撤销后组 nodeRefs 也回到旧坐标',
    JSON.stringify(restoredRefs),
  )
  expect(afterUndo?.stale === false, '撤销后结果重新对应当前文档（按 inputHash 恢复，不标记过期）')
  await shot(page, 'p131-07-undo-restored.png')

  /* ── ② 框选整榀（4 根）→ 移动：无一分裂 ── */
  note('── ② 框选整榀移动：整块刚性、无分裂 ──')
  await clearSelection(page)
  await selectMembers(page, [1, 2, 3, 4])
  await page.waitForTimeout(300)
  expect(!(await commandDisabled(page, translateId)), '框选 4 根后「移动…」启用')
  await openTransform(page, translateId)
  await fillInput(page, '.transform-dx-z', 1)
  await waitDialogText(page, '移动 4 个构件、5 个节点')
  const wholeText = await dialogText(page)
  expect(/移动 4 个构件、5 个节点/.test(wholeText), '预览：移动 4 个构件、5 个节点', wholeText.split('\n').find((line) => line.includes('移动 4')) ?? '')
  expect(!/拆开/.test(wholeText), '预览不再提示拆开（引用该节点的对象全部选中）')
  await applyDialog(page)
  await waitUntil(async () => pointClose(pointsOf(await stateDocument(), 1)[0], [0, 0, 1]), '整榀上移')
  const afterFrameMove = await stateDocument()
  expect(
    pointsClose(pointsOf(afterFrameMove, 1), [[0, 0, 1], [0, 0, 5]]),
    'C1 整体上移 1 m',
    JSON.stringify(pointsOf(afterFrameMove, 1)),
  )
  expect(
    pointsClose(pointsOf(afterFrameMove, 2), [[0, 0, 5], [3, 0, 5]]),
    'B1 与柱顶共享的节点没有分裂（梁端 = 柱顶）',
    JSON.stringify(pointsOf(afterFrameMove, 2)),
  )
  expect(
    pointsClose(pointsOf(afterFrameMove, 4), [[6, 0, 1], [6, 0, 5]]),
    'C2 整体上移 1 m',
  )
  expect(
    afterFrameMove?.history?.undoLabel === '移动 4 个构件',
    '撤销标签 = 移动 4 个构件（无"拆开"后缀）',
    String(afterFrameMove?.history?.undoLabel),
  )
  expect(afterFrameMove?.stale === true, '整榀移动后结果过期')
  await shot(page, 'p131-03-whole-frame-moved.png')
  const undoneFrame = await undo()
  expect(undoneFrame.status === 200 && undoneFrame.body?.label === '移动 4 个构件', '整榀移动一步撤销')
  await waitUntil(async () => pointClose(pointsOf(await stateDocument(), 1)[0], [0, 0, 0]), '整榀撤销回原位')

  /* ── 建一条连接（端点落在 B1.j / B2.i 的共享节点上），供③验证"连接跟随" ── */
  const createdLink = await api('api/struct/links', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      link: {
        positions: [
          [3, 0, 4],
          [3, 0, 4.001],
        ],
        stiffness: [0, 0, 1e6, 0, 0, 0],
      },
    }),
  })
  expect(
    createdLink.status === 200 && createdLink.body?.ok === true,
    'POST /api/struct/links 建连接（端点落在共享节点 (3,0,4)）',
    createdLink.body?.error?.message ?? '',
  )
  const linkId = createdLink.body?.id
  expect(Number.isInteger(linkId), '连接 id 是正整数', String(linkId))

  /* ── ③ 切「联动」：只选梁也让柱顶跟随 ── */
  note('── ③ 联动：柱顶与连接端点一起跟随 ──')
  await clearSelection(page)
  await clickTreeRow(page, 'member', 2)
  await page.waitForTimeout(300)
  await openTransform(page, translateId)
  await setSelect(page, '.transform-mode', 'linked')
  await fillInput(page, '.transform-dx-z', 1)
  await waitDialogText(page, '移动 3 个构件、2 个节点')
  const linkedText = await dialogText(page)
  expect(/移动 3 个构件、2 个节点/.test(linkedText), '联动预览：移动 3 个构件、2 个节点', linkedText.split('\n').find((line) => line.includes('移动 3')) ?? '')
  expect(!/拆开/.test(linkedText), '联动不拆开共享节点')
  await applyDialog(page)
  await waitUntil(async () => pointClose(pointsOf(await stateDocument(), 1)[1], [0, 0, 5]), '柱顶跟随')
  const afterLinked = await stateDocument()
  expect(
    pointsClose(pointsOf(afterLinked, 1), [[0, 0, 0], [0, 0, 5]]),
    'C1 柱顶随梁上移（柱被拉长）',
    JSON.stringify(pointsOf(afterLinked, 1)),
  )
  expect(
    pointsClose(pointsOf(afterLinked, 3), [[3, 0, 5], [6, 0, 4]]),
    'B2 起点随共享节点上移、远端不动',
    JSON.stringify(pointsOf(afterLinked, 3)),
  )
  expect(
    pointsClose(pointsOf(afterLinked, 4), [[6, 0, 0], [6, 0, 4]]),
    'C2 不受影响',
  )
  const linkedLink = linksOf(afterLinked).find((link) => Number(link.id) === linkId)
  expect(
    pointClose(linkedLink?.positions?.[0], [3, 0, 5]),
    '连接端点随共享节点移动（联动）',
    JSON.stringify(linkedLink?.positions),
  )
  expect(
    pointClose(linkedLink?.positions?.[1], [3, 0, 4.001]),
    '连接另一端不动',
  )
  expect(
    afterLinked?.history?.undoLabel === '移动 3 个构件',
    '联动撤销标签 = 移动 3 个构件',
    String(afterLinked?.history?.undoLabel),
  )
  await shot(page, 'p131-04-linked-columns-follow.png')
  const undoneLinked = await undo()
  expect(undoneLinked.status === 200 && undoneLinked.body?.label === '移动 3 个构件', '联动移动一步撤销')

  /* ── 删掉连接（后续旋转场景需要干净的共享关系） ── */
  const removedLink = await api('api/struct/links', {
    method: 'POST',
    body: JSON.stringify({ action: 'remove', id: linkId }),
  })
  expect(removedLink.status === 200 && removedLink.body?.ok === true, 'POST /api/struct/links 删除连接（收尾）')

  /* ── ④ 绕竖轴 90°：pivot=原点、轴=Z、角度=90 ── */
  note('── ④ 绕竖轴旋转 90° ──')
  await clearSelection(page)
  await clickTreeRow(page, 'member', 2)
  await page.waitForTimeout(300)
  await openTransform(page, rotateId)
  expect(/旋转中心/.test(await dialogText(page)), '旋转面板显示旋转中心选项')
  await setSelect(page, '.transform-pivot-mode', 'origin')
  await fillInput(page, '.transform-angle', 90)
  await waitDialogText(page, '旋转 1 个构件、1 个节点')
  expect(
    /旋转 1 个构件、1 个节点/.test(await dialogText(page)),
    '旋转预览：1 个节点改变坐标（(0,0,4) 落在 Z 轴上不动）',
    (await dialogText(page)).split('\n').find((line) => line.includes('旋转 1')) ?? '',
  )
  expect(/拆开 1 处共享节点/.test(await dialogText(page)), '旋转预览写明拆开 1 处共享节点')
  await shot(page, 'p131-05-rotate-dialog.png')
  await applyDialog(page)
  await waitUntil(async () => pointClose(pointsOf(await stateDocument(), 2)[1], [0, 3, 4]), 'B1 已旋转')
  const afterRotate = await stateDocument()
  expect(
    pointsClose(pointsOf(afterRotate, 2), [[0, 0, 4], [0, 3, 4]], 1e-6),
    'B1 绕 Z 轴 90° 后为 (0,0,4)–(0,3,4)',
    JSON.stringify(pointsOf(afterRotate, 2)),
  )
  const rotatedLength = Math.hypot(
    pointsOf(afterRotate, 2)[1][0] - pointsOf(afterRotate, 2)[0][0],
    pointsOf(afterRotate, 2)[1][1] - pointsOf(afterRotate, 2)[0][1],
    pointsOf(afterRotate, 2)[1][2] - pointsOf(afterRotate, 2)[0][2],
  )
  expect(closeTo(rotatedLength, 3, 1e-9), '旋转保长（3.0 m）', String(rotatedLength))
  expect(
    pointsClose(pointsOf(afterRotate, 1), [[0, 0, 0], [0, 0, 4]]),
    'C1 不动（共享节点被拆开）',
  )
  expect(
    pointsClose(pointsOf(afterRotate, 3), [[3, 0, 4], [6, 0, 4]]),
    'B2 不动（共享节点被拆开）',
  )
  expect(
    afterRotate?.history?.undoLabel === '旋转 1 个构件（拆开 1 节点）',
    '旋转撤销标签 = 旋转 1 个构件（拆开 1 节点）',
    String(afterRotate?.history?.undoLabel),
  )
  const undoneRotate = await undo()
  expect(undoneRotate.status === 200 && undoneRotate.body?.label === '旋转 1 个构件（拆开 1 节点）', '旋转一步撤销')
  await waitUntil(async () => pointClose(pointsOf(await stateDocument(), 2)[1], [3, 0, 4]), '旋转撤销回原位')

  /* ── ⑤ 影响预览拦下"会被拒绝"的变换（零长度构件） ── */
  note('── ⑤ 影响预览：会被拒绝 → 应用禁用 ──')
  await clearSelection(page)
  await clickTreeRow(page, 'node', 2)
  await page.waitForTimeout(300)
  await openTransform(page, translateId)
  await waitDialogText(page, '选中：0 个构件、1 个节点、0 条连接')
  await setSelect(page, '.transform-mode', 'linked')
  await fillInput(page, '.transform-dx-x', 3)
  await waitDialogText(page, '这次变换会被拒绝')
  expect(true, '预览明确写出"这次变换会被拒绝"')
  const blockedText = await dialogText(page)
  expect(/零长度|degenerate/.test(blockedText), '拒绝原因可操作（零长度构件）', blockedText.split('\n').find((line) => line.includes('拒绝')) ?? '')
  const applyDisabled = await page.locator('.transform-apply').isDisabled()
  expect(applyDisabled, '「应用」被禁用（不会写坏文档）')
  await shot(page, 'p131-06-blocked-preview.png')
  await cancelDialog(page)
  const afterBlockedCancel = await stateDocument()
  expect(
    pointsClose(pointsOf(afterBlockedCancel, 2), [[0, 0, 4], [3, 0, 4]]),
    '取消后文档一个字节都没变',
  )
  expect(
    afterBlockedCancel?.history?.undoLabel !== '移动 1 个节点',
    '被拒绝的变换不占撤销步',
    String(afterBlockedCancel?.history?.undoLabel),
  )

  /* ── 服务端契约补充：kind:'mirror' 显式拒绝（本轮不做镜像） ── */
  const mirror = await api('api/struct/transform', {
    method: 'POST',
    body: JSON.stringify({ kind: 'mirror', targets: { all: true } }),
  })
  expect(
    mirror.status === 400 && mirror.body?.ok === false,
    'POST /api/struct/transform kind=mirror → 400（本轮不做原地镜像）',
    `HTTP ${mirror.status}`,
  )
  expect(
    /镜像复制|ADR-0047/.test(mirror.body?.issues?.[0]?.message ?? ''),
    'mirror 的拒绝消息指向后续的镜像复制能力',
    mirror.body?.issues?.[0]?.message ?? '',
  )
  // dryRun 预览不写文档（服务端契约）
  const beforeDryRun = await stateDocument()
  const dryRun = await api('api/struct/transform', {
    method: 'POST',
    body: JSON.stringify({ kind: 'translate', targets: { memberIds: [2] }, delta: [0, 0, 1], dryRun: true }),
  })
  expect(dryRun.status === 200 && dryRun.body?.dryRun === true, 'dryRun 预览返回 counts')
  expect(dryRun.body?.counts?.splitNodes === 2, 'dryRun 计数含拆开 2 处共享节点', JSON.stringify(dryRun.body?.counts))
  const afterDryRun = await stateDocument()
  expect(
    JSON.stringify(afterDryRun?.document?.members) === JSON.stringify(beforeDryRun?.document?.members),
    'dryRun 不写文档',
  )

  /* ── 锁定期间：预览可用、写入 422 ── */
  const lockedNow = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: true }),
  })
  expect(lockedNow.status === 200 && lockedNow.body?.locked === true, '锁定模型（收尾契约检查）')
  const previewWhileLocked = await api('api/struct/transform', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'translate',
      targets: { memberIds: [2] },
      delta: [0, 0, 1],
      dryRun: true,
    }),
  })
  expect(
    previewWhileLocked.status === 200 && previewWhileLocked.body?.ok === true,
    '锁定期间 dryRun 预览仍可用（预览不是编辑）',
    `HTTP ${previewWhileLocked.status}`,
  )
  const writeWhileLocked = await api('api/struct/transform', {
    method: 'POST',
    body: JSON.stringify({ kind: 'translate', targets: { memberIds: [2] }, delta: [0, 0, 1] }),
  })
  expect(
    writeWhileLocked.status === 422 && writeWhileLocked.body?.error?.code === 'model-locked',
    '锁定期间写入变换 → 422 model-locked',
    `HTTP ${writeWhileLocked.status}`,
  )
  const unlockedAtEnd = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: false }),
  })
  expect(unlockedAtEnd.status === 200 && unlockedAtEnd.body?.locked === false, '解锁模型（收尾）')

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
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  const failed = checks.filter((check) => !check.pass)
  note(`\nP131 验收：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    exitCode = 1
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
