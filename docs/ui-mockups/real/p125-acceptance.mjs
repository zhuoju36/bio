/**
 * P125 真机验收：**几何移动工具 + 写工具参数校验 + 结构提示词**（P7.5）。
 *
 * 用法（仓库根目录；默认端口 **5185**，错开 p120 的 5180）：
 *
 *   node docs/ui-mockups/real/p125-acceptance.mjs
 *
 * 脚本自起隔离服务（`/tmp/p125-*` 数据目录、`AI_PROVIDER=fake` 脚本化 provider），
 * 在真 Chromium 里跑：
 *
 *  1. 用户口令“整个模型向上移动 1m” → 模型调用 `struct.translate_members`
 *     （dx=0,dy=0,dz=1）→ 提案卡显示参数与影响 → 应用 → 几何整体 +1 m、
 *     求解结果过期 → 一步撤销恢复；
 *  2. “把节点 (0,0,4) 向上移 1m” → `struct.move_joint` → 共享该坐标的构件
 *     端点 / 结点荷载引用一起移动 → 一步撤销；
 *  3. 空参写调用：**不生成确认卡**，界面显示“缺少参数”，文档一个字节都不变；
 *  4. `struct.list_joints` / `POST /api/tools/preview` 的只读证据；
 *  5. 锁定态：几何移动 422 `model-locked`，原有 create 仍保持 409 契约。
 *
 * 日志：`p125-verify-log.txt`；截图：p125-01…05。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P125_PORT ?? 5185)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p125-move-data'
const WORKSPACE_DIR = '/tmp/p125-move-workspace'
const SCRIPT_PATH = '/tmp/p125-move-fake.json'
const LOG_PATH = resolve(HERE, 'p125-verify-log.txt')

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
      // 页面重绘中
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 假 provider 脚本 ─────────────────────────── */

const fakeScript = {
  delayMs: 6,
  rules: [
    {
      match: '整个模型向上移动 1m',
      steps: [
        {
          toolCalls: [
            { name: 'struct_translate_members', arguments: { dx: 0, dy: 0, dz: 1 } },
          ],
        },
        { content: '已生成整体平移提案：4 个构件（Δt = (0, 0, 1) m）。请确认后应用。' },
      ],
    },
    {
      match: '把节点 (0,0,4) 向上移 1m',
      steps: [
        {
          toolCalls: [
            { name: 'struct_move_joint', arguments: { from: [0, 0, 4], delta: [0, 0, 1] } },
          ],
        },
        { content: '已生成节点移动提案：节点 (0, 0, 4) 上的构件端点与结点荷载会一起移动。' },
      ],
    },
    {
      match: '空参数测试',
      steps: [
        { toolCalls: [{ name: 'struct_translate_members', arguments: {} }] },
        { content: '刚才的调用缺少 dx/dy/dz，我不会假装已经移动；请补齐参数后重试。' },
      ],
    },
  ],
  default: { content: '（fake）默认回复：本脚本只覆盖 P7.5 的三条口令。' },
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
    AI_PROVIDER: 'fake',
    AI_FAKE_SCRIPT: SCRIPT_PATH,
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
  return { status: response.status, body, text }
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(360)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

const chatText = (page) => page.locator('.bio-ai-chat').innerText()

async function waitIdle(page) {
  await page.waitForFunction(
    () => (document.querySelector('[data-act="send"]')?.textContent ?? '').trim() === '发送',
    null,
    { timeout: 30000 },
  )
}

async function submitText(page, text) {
  await page.fill('.bio-ai-input', text)
  await page.press('.bio-ai-input', 'Enter')
}

async function waitChat(page, text, timeout = 20000) {
  await page.waitForFunction(
    (wanted) => (document.querySelector('.bio-ai-chat')?.innerText ?? '').includes(wanted),
    text,
    { timeout },
  )
}

async function proposalCard(page) {
  const card = page.locator('.bio-ai-proposal:not(.is-hidden)')
  await card.waitFor({ state: 'visible', timeout: 20000 })
  return card.innerText()
}

async function applyProposal(page) {
  await page.click('[data-act="apply"]')
  await waitIdle(page)
}

const stateDocument = async () => (await api('api/struct/state')).body

function membersOf(state) {
  // `/api/struct/state.document` 是 v7：坐标从 `joints` 读，不经过迁移投影。
  const document = state?.document
  if (document === undefined || document === null) return []
  const coords = new Map((document.joints ?? []).map((joint) => [joint.id, joint.coords]))
  return (document.members ?? []).map((member) => ({
    ...member,
    points: (member.joints ?? []).map((id) => coords.get(id)),
  }))
}

function zPlus(member, delta) {
  return member.points.map((point) => [point[0], point[1], point[2] + delta])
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
  writeFileSync(SCRIPT_PATH, JSON.stringify(fakeScript, null, 2), 'utf8')
  serverProc = startServer()

  await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true && status.body?.provider === 'fake'
  }, '演示服务就绪（AI_PROVIDER=fake）', 60000)
  note('演示服务已启动：AI_PROVIDER=fake')

  /* ── 0. 打开 portal-frame 并求解一次（结果过期检查的基线） ── */
  const state = await api('api/state?workspace=portal-frame')
  expect(state.status === 200 && state.body?.projectDocument !== undefined, '打开 portal-frame 返回完整文档')
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({
      document: state.body.projectDocument,
      mode: 'editable',
      workspace: 'portal-frame',
    }),
  })
  expect(opened.status === 200 && opened.body?.ok !== false, 'POST /api/struct/open 打开可编辑文档')
  const beforeSolve = await stateDocument()
  expect(beforeSolve?.document?.members?.length === 4, 'portal-frame 有 4 根构件', String(beforeSolve?.document?.members?.length))
  expect(beforeSolve?.stale === false && beforeSolve?.run === undefined, '求解前 stale=false 且没有结果', JSON.stringify({ stale: beforeSolve?.stale, run: beforeSolve?.run !== undefined }))

  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: 'portal-frame' }),
  })
  expect(solved.status === 200, 'POST /api/solve 求解成功', `HTTP ${solved.status}`)
  const afterSolve = await stateDocument()
  expect(afterSolve?.run !== undefined, '求解后 /api/struct/state 带结果')
  expect(afterSolve?.stale === false, '刚求解完的结果不过期')
  const solvedInputHash = afterSolve?.run?.inputHash

  /* ── 0b. 只读证据：list_joints 与 preview ── */
  const joints = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.list_joints', arguments: { limit: 20 } }),
  })
  expect(joints.status === 200 && joints.body?.ok === true, 'struct.list_joints 只读调用成功')
  const jointList = joints.body?.result?.joints ?? []
  expect(joints.body?.result?.total === 5, 'portal-frame 有 5 个节点（joint）', String(joints.body?.result?.total))
  const midJoint = jointList.find((joint) => JSON.stringify(joint.point) === JSON.stringify([0, 0, 4]))
  expect(midJoint !== undefined, '节点列表含 (0, 0, 4)')
  expect(midJoint?.members?.length === 2, '节点 (0,0,4) 被 2 根构件引用（C1 j / B1 i）', String(midJoint?.members?.length))
  expect(midJoint?.nodalLoads?.length === 1, '节点 (0,0,4) 锚有 1 条结点荷载（风载）', String(midJoint?.nodalLoads?.length))

  const previewTranslate = await api('api/tools/preview', {
    method: 'POST',
    body: JSON.stringify({
      name: 'struct.translate_members',
      arguments: { dx: 0, dy: 0, dz: 1 },
    }),
  })
  expect(previewTranslate.status === 200 && previewTranslate.body?.ok === true, 'POST /api/tools/preview 返回预览')
  expect(previewTranslate.body?.preview?.target === '整个模型', '平移预览 target = 整个模型', String(previewTranslate.body?.preview?.target))
  expect(/4 个构件/.test(previewTranslate.body?.preview?.impact ?? ''), '平移预览影响文案含“4 个构件”', previewTranslate.body?.preview?.impact)
  expect(/一步撤销/.test(previewTranslate.body?.preview?.impact ?? ''), '平移预览说明一条命令 = 一步撤销')
  const previewMove = await api('api/tools/preview', {
    method: 'POST',
    body: JSON.stringify({
      name: 'struct.move_joint',
      arguments: { from: [0, 0, 4], delta: [0, 0, 1] },
    }),
  })
  expect(/节点 \(0, 0, 4\)/.test(previewMove.body?.preview?.target ?? ''), '节点移动预览 target 含节点坐标', previewMove.body?.preview?.target)
  expect(/2 个构件/.test(previewMove.body?.preview?.impact ?? ''), '节点移动预览影响文案含“2 个构件”', previewMove.body?.preview?.impact)
  const previewState = await stateDocument()
  expect(
    previewState?.run?.inputHash === solvedInputHash,
    'preview 不改变文档 / 结果（inputHash 不变）',
  )

  /* ── 浏览器：打开面板 ── */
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
  await page.waitForSelector('.bio-ai-input', { state: 'visible', timeout: 60000 })
  await waitUntil(async () => Date.now() - lastNavigation > 1200, '页面稳定（无延迟刷新）', 20000)
  await page.waitForSelector('.bio-ai-input', { state: 'visible', timeout: 60000 })
  await waitUntil(async () => (await page.evaluate(() => localStorage.getItem('bio.ai.session.struct'))) !== null, '会话已创建', 20000)
  expect((await page.locator('.bio-ai-model').innerText()).includes('Fake'), '状态栏显示 Fake（测试）provider')

  // 页面首次加载会重新打开工作区文档（结果缓存随之清空）。在**页面稳定后**
  // 再求解一次，让"移动 → 结果过期"有可观察的基线；否则 stale 只会是 false
  // （从未求解与过期必须分开，这是工作台契约）。
  const preSolve = await stateDocument()
  if (preSolve?.run === undefined) {
    const solvedAgain = await api('api/solve', {
      method: 'POST',
      body: JSON.stringify({ workspace: 'portal-frame' }),
    })
    expect(solvedAgain.status === 200, '页面加载后重新求解成功（结果过期基线）', `HTTP ${solvedAgain.status}`)
  }
  const solvedBaseline = await stateDocument()
  expect(solvedBaseline?.run !== undefined && solvedBaseline?.stale === false, '浏览器会话里有有效结果作为基线')
  // P104 的自动锁只在**客户端自己发起**求解后发生；本脚本的基线求解走的是
  // HTTP `/api/solve`，客户端不会收到"我发起的"信号。这里直接确保未锁即可
  //（用端点解锁只改会话锁、不删结果；UI 解锁按钮会先清结果，不能用来做基线）。
  expect((await stateDocument())?.locked !== true, 'HTTP 求解后会话未锁（无需自动锁）')
  const unlockedForEdit = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: false }),
  })
  expect(unlockedForEdit.status === 200 && unlockedForEdit.body?.locked === false, '解锁模型以进行 AI 写入')
  await waitUntil(async () => (await stateDocument())?.locked === false, '服务端锁已解除', 10000)
  const editableBaseline = await stateDocument()
  expect(editableBaseline?.locked === false, 'AI 写入前模型未锁定')
  expect(editableBaseline?.run !== undefined, '解锁后结果仍在（端点解锁不删结果）')

  /* ── ① 整个模型向上移动 1m ── */
  note('── ① 整个模型向上移动 1m ──')
  const beforeTranslate = await stateDocument()
  const beforeMembers = structuredClone(membersOf(beforeTranslate))
  const cardTranslate = await (async () => {
    await submitText(page, '整个模型向上移动 1m')
    return proposalCard(page)
  })()
  expect(/整个模型/.test(cardTranslate), '提案卡 target = 整个模型', cardTranslate.split('\n').slice(0, 2).join(' / '))
  expect(/平移/.test(cardTranslate), '提案卡显示“平移”参数行')
  expect(/个构件/.test(cardTranslate), '提案卡显示受影响构件数')
  expect(!/没有参数/.test(cardTranslate), '提案卡不再出现“（这次调用没有参数）”')
  expect(/一步撤销/.test(cardTranslate), '提案卡影响文案说明一步撤销')
  expect(/过期/.test(cardTranslate), '提案卡影响文案说明旧结果过期')
  await shot(page, 'p125-01-translate-proposal.png')

  await applyProposal(page)
  await waitChat(page, '已生成整体平移提案', 20000)
  const afterTranslate = await stateDocument()
  const translated = membersOf(afterTranslate)
  let allZPlusOne = translated.length === beforeMembers.length
  for (let index = 0; index < translated.length; index += 1) {
    const expected = zPlus(beforeMembers[index], 1)
    if (JSON.stringify(translated[index]?.points) !== JSON.stringify(expected)) allZPlusOne = false
  }
  expect(allZPlusOne, '应用后 4 根构件全部整体 +1 m', JSON.stringify(translated[0]?.points))
  expect(afterTranslate?.stale === true, '整体平移后结果标记过期')
  expect(afterTranslate?.run === undefined, '整体平移后旧结果不再随快照下发')
  expect(afterTranslate?.history?.undoLabel === '整体平移模型', '历史栈顶标签 = 整体平移模型', String(afterTranslate?.history?.undoLabel))
  // 界面提示：结果过期在界面上必须可读。
  const bodyTextAfterTranslate = await page.locator('body').innerText()
  expect(/过期/.test(bodyTextAfterTranslate), '界面显示结果过期提示')
  await shot(page, 'p125-02-applied-stale.png')

  const undoneTranslate = await api('api/struct/undo', {
    method: 'POST',
    body: '{}',
  })
  expect(undoneTranslate.status === 200 && undoneTranslate.body?.ok === true, '一步撤销整体平移成功')
  expect(undoneTranslate.body?.label === '整体平移模型', '撤销的是“整体平移模型”这一步', String(undoneTranslate.body?.label))
  const afterUndo = await stateDocument()
  expect(
    JSON.stringify(membersOf(afterUndo)) === JSON.stringify(beforeMembers),
    '撤销后构件几何逐字段回到平移前',
  )

  /* ── ② 把节点 (0,0,4) 向上移 1m ── */
  note('── ② 把节点 (0,0,4) 向上移 1m ──')
  const beforeNode = await stateDocument()
  await submitText(page, '把节点 (0,0,4) 向上移 1m')
  const cardNode = await proposalCard(page)
  expect(/节点 \(0, 0, 4\)/.test(cardNode), '节点移动提案卡显示节点坐标', cardNode.split('\n').slice(0, 2).join(' / '))
  expect(/个构件/.test(cardNode), '节点移动提案卡显示受影响构件数')
  expect(/节点荷载/.test(cardNode), '节点移动提案卡提示锚在该节点上的结点荷载')
  expect(/一步撤销/.test(cardNode), '节点移动提案卡说明一步撤销')
  await shot(page, 'p125-03-node-proposal.png')

  await applyProposal(page)
  await waitChat(page, '已生成节点移动提案', 20000)
  const afterNode = await stateDocument()
  const nodeMembers = membersOf(afterNode)
  const c1 = nodeMembers.find((member) => member.id === 1)
  const b1 = nodeMembers.find((member) => member.id === 2)
  const b2 = nodeMembers.find((member) => member.id === 3)
  expect(JSON.stringify(c1?.points) === JSON.stringify([[0, 0, 0], [0, 0, 5]]), 'C1 的 j 端随节点上移到 (0,0,5)', JSON.stringify(c1?.points))
  expect(JSON.stringify(b1?.points) === JSON.stringify([[0, 0, 5], [3, 0, 4]]), 'B1 的 i 端随节点上移到 (0,0,5)', JSON.stringify(b1?.points))
  expect(JSON.stringify(b2?.points) === JSON.stringify([[3, 0, 4], [6, 0, 4]]), '不共享该节点的 B2 不动', JSON.stringify(b2?.points))
  expect(afterNode?.stale === true, '节点移动后结果标记过期')
  expect(afterNode?.history?.undoLabel === '移动节点 (0, 0, 4)', '历史栈顶标签 = 移动节点 (0, 0, 4)', String(afterNode?.history?.undoLabel))
  const windPattern = (afterNode?.document?.patterns ?? []).find((pattern) => pattern.id === 21 || pattern.name === '风载样式')
  expect(windPattern?.loads?.[0]?.kind === 'nodal', '结点荷载条目仍在（锚在构件端，不悬空）')
  await shot(page, 'p125-04-node-applied.png')

  const undoneNode = await api('api/struct/undo', {
    method: 'POST',
    body: '{}',
  })
  expect(undoneNode.status === 200 && undoneNode.body?.ok === true, '一步撤销节点移动成功')
  expect(undoneNode.body?.label === '移动节点 (0, 0, 4)', '撤销的是“移动节点 (0, 0, 4)”这一步', String(undoneNode.body?.label))
  const afterNodeUndo = await stateDocument()
  expect(
    JSON.stringify(membersOf(afterNodeUndo)) === JSON.stringify(membersOf(beforeNode)),
    '撤销后节点移动完全回退',
  )

  /* ── ③ 空参写调用：不生成确认卡、文档不变 ── */
  note('── ③ 空参写调用拦截 ──')
  const beforeEmpty = await stateDocument()
  await submitText(page, '空参数测试')
  await waitChat(page, '缺少参数', 20000)
  const textAfterEmpty = await chatText(page)
  expect(textAfterEmpty.includes('缺少参数：dx'), '界面显示可操作错误“缺少参数：dx”')
  expect(textAfterEmpty.includes('不会凭空成功'), '错误说明本工具不会凭空成功')
  const proposalVisible = await page.locator('.bio-ai-proposal:not(.is-hidden)').isVisible().catch(() => false)
  expect(proposalVisible === false, '空参调用不生成确认卡')
  const afterEmpty = await stateDocument()
  expect(
    JSON.stringify(membersOf(afterEmpty)) === JSON.stringify(membersOf(beforeEmpty)),
    '空参调用不改文档',
  )
  expect(afterEmpty?.history?.undoLabel === beforeEmpty?.history?.undoLabel, '空参调用不占撤销步')
  await shot(page, 'p125-05-empty-args-blocked.png')

  /* ── ④ 锁定态：几何移动 422、create 保持 409 ── */
  note('── ④ 锁定态状态码 ──')
  const locked = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: true }),
  })
  expect(locked.status === 200 && locked.body?.locked === true, '锁定模型成功')
  const lockedTranslate = await api('api/struct/members', {
    method: 'POST',
    body: JSON.stringify({ action: 'translate', delta: [0, 0, 1] }),
  })
  expect(lockedTranslate.status === 422 && lockedTranslate.body?.error?.code === 'model-locked', '锁定态 translate → 422 model-locked', `HTTP ${lockedTranslate.status}`)
  const lockedMove = await api('api/struct/nodes', {
    method: 'POST',
    body: JSON.stringify({ action: 'move', from: [0, 0, 4], delta: [0, 0, 1] }),
  })
  expect(lockedMove.status === 422 && lockedMove.body?.error?.code === 'model-locked', '锁定态 move → 422 model-locked', `HTTP ${lockedMove.status}`)
  const lockedCreate = await api('api/struct/members', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      member: { kind: 'frame', points: [[0, 0, 0], [0, 0, 1]], sectionId: 1, materialId: 1 },
    }),
  })
  expect(lockedCreate.status === 409 && lockedCreate.body?.error?.code === 'model-locked', '锁定态 create 仍保持 409（P89 契约）', `HTTP ${lockedCreate.status}`)
  const unlocked = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: false }),
  })
  expect(unlocked.status === 200 && unlocked.body?.locked === false, '解锁模型成功')
  const afterLockcycle = await stateDocument()
  expect(
    JSON.stringify(membersOf(afterLockcycle)) === JSON.stringify(membersOf(beforeEmpty)),
    '锁定期间的拒绝没有改文档',
  )

  /* ── ⑤ 收尾：控制台无意外错误 ── */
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
  note(`\nP125 验收：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    exitCode = 1
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
