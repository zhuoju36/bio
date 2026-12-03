/**
 * P166 真机验收：对象页签的节点坐标（绝对米）与变截面（两端桩号）。
 *
 * P349 起命令从「指定」页迁到「节点」「框架」页签；本脚本切页签后按原命令 id 操作。
 *
 * 夹具 `examples/bio-demo-web/examples/three-story-frame.project.json`（三层框架，
 * 75 根框架构件 + 2 个框架截面），按真实命令操作：
 *
 *  ① 「节点 → 坐标…」只在**恰好一个**派生结点选中时启用；多选禁用且 tooltip
 *     写明「一次只能修改一个节点坐标」；
 *  ② 选中节点 (0, 0, 3.6) 把 X 改成 0.5 m → 一次节点移动（v7 走
 *     `PATCH /api/struct/joints/:id`）；`/api/state` 的文档端点、派生分析结点、相连构件端点
 *     全部移动；**一次撤销**恢复；
 *  ③ 「框架 → 变截面…」选中 2 根框架 → i / j 不同截面 + linear + 4 段 → 一次
 *     `POST /api/struct/members/batch-update`；taper / taperSegments 写入、
 *     不删 sectionId；文档无 error、派生成功；
 *  ④ 属性面板「几何」页出现「变截面」行（i/j 截面 + 插值 + 份数）；
 *  ⑤ **一次撤销**恢复 taper；重新指定后用「清除变截面」回到常截面（sectionId
 *     仍在）；⑥ 两张截图 + 0 个非预期 console error。
 *
 * 端口 5228（`BIO_P166_PORT` 可覆盖），数据 / 工作区在 `/tmp/p166-*`。
 * 运行前先 `pnpm run build`；脚本自起服务、自清理。
 *
 * 用法（仓库根）：node docs/ui-mockups/real/p166-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { documentNodesOf } from '../../../packages/bio-plugin-struct-workbench/client/nodes.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const PORT = Number(process.env.BIO_P166_PORT ?? 5228)
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = '/tmp/p166-data'
const WORKSPACE_DIR = '/tmp/p166-workspace'
const LOG_PATH = resolve(HERE, 'p166-verify-log.txt')
const WORKSPACE = 'portal-frame'

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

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

async function waitUntil(predicate, label, timeout = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await wait(120)
  }
  throw new Error(`等待超时：${label}`)
}

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
  })
  return response.json()
}

async function postJson(path, body) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    payload = null
  }
  return { status: response.status, text, json: payload }
}

const structState = () => getJson('/api/struct/state')
const stateResponse = () => getJson(`/api/state?workspace=${WORKSPACE}`)

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  // 端口占用时不要连到旧服务：直接给出可操作的原因。
  try {
    const probe = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(800) })
    if (probe.ok) throw new Error(`端口 ${PORT} 已被占用，先停掉旧服务再复跑 p166。`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }

  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'struct',
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  // 三层框架作为**当前工作台文档**严格打开（与 p137 同一入口）。
  const fixture = JSON.parse(readFileSync(PROJECT_SRC, 'utf8'))
  const opened = await postJson('/api/struct/open', {
    document: fixture,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    '夹具：三层框架严格打开',
    opened.text.slice(0, 300),
  )
  if (opened.status !== 200) throw new Error(`夹具打开失败：${opened.text}`)

  const initial = await structState()
  const document = initial.document
  expect(document !== null, '结构快照有当前文档')
  const nodes = documentNodesOf(document).nodes
  // (0, 0, 3.6) 是首层柱顶：柱 5 的 j 端 + 柱 14 的 i 端等共享。
  const targetPoint = [0, 0, 3.6]
  const targetNode = nodes.find((node) =>
    node.point.every((value, index) => Math.abs(value - targetPoint[index]) < 1e-6),
  )
  expect(targetNode !== undefined, '夹具里能找到 (0, 0, 3.6) 的派生结点', String(nodes.length))
  if (targetNode === undefined) throw new Error('目标结点不存在')
  const otherNode = nodes.find((node) => node.id !== targetNode.id)
  expect(otherNode !== undefined, '夹具里至少有两个结点（用于多选禁用用例）')

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const errors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 500) failedResponses.push(`${response.status()} ${response.url()}`)
  })

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240_000 })
  await page.locator('.bio-shell-ribbon-tabs').waitFor({ state: 'visible', timeout: 120_000 })
  await page.waitForSelector('.bio-properties', { timeout: 60_000 })
  await wait(1200)

  async function activateTab(tab) {
    // P349：旧 model 页签拆成节点 / 框架 / 面等页签；撤销等通用入口在「编辑」。
    const normalized = tab === 'model' ? 'define' : tab
    const handle = page.locator(`.bio-shell-ribbon-tab[data-tab="${normalized}"]`).first()
    await handle.waitFor({ state: 'visible', timeout: 60_000 })
    await handle.click()
    await wait(350)
  }

  async function clickCommand(commandId) {
    const button = page.locator(`[data-command="${commandId}"]`).first()
    await button.waitFor({ state: 'visible', timeout: 15_000 })
    await button.click({ force: true })
    await wait(400)
  }

  async function commandState(commandId) {
    return page
      .locator(`[data-command="${commandId}"]`)
      .first()
      .evaluate((button) => ({
        disabled: button.getAttribute('aria-disabled') === 'true',
        title: button.getAttribute('title') ?? '',
      }))
  }

  async function select(detail) {
    await page.evaluate((payload) => {
      window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: payload }))
    }, detail)
    await wait(500)
  }

  async function dialog() {
    const handle = page.locator('.bio-dialog-layer .bio-dialog').last()
    await handle.waitFor({ state: 'visible', timeout: 15_000 })
    return handle
  }

  async function confirmDialog() {
    const handle = await dialog()
    await handle.locator('[data-action="assign-confirm"]').click()
    try {
      await waitUntil(
        async () => (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0,
        '对话框关闭',
      )
    } catch (error) {
      const detail = await handle.locator('.assign-dialog-error').innerText().catch(() => '')
      throw new Error(
        `对话框未关闭（${detail || '无错误条'}）：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    await wait(500)
  }

  async function documentNow() {
    const state = await structState()
    // `/api/struct/state.document` 是 v7：坐标从 `joints` 读，不经过迁移投影。
    const document = state.document
    const coords = new Map((document.joints ?? []).map((joint) => [joint.id, joint.coords]))
    return {
      ...document,
      members: (document.members ?? []).map((member) => ({
        ...member,
        points: (member.joints ?? []).map((id) => coords.get(id)),
      })),
    }
  }

  async function memberNow(id) {
    const now = await documentNow()
    return now.members.find((member) => Number(member.id) === id)
  }

  async function propertiesText() {
    return ((await page.locator('.bio-properties').first().innerText()) ?? '').replace(/\s+/g, ' ')
  }

  await activateTab('nodes')

  /* ═══════════ ① 节点坐标：多选禁用、单选启用 ═══════════ */
  await select({ members: [], nodes: [targetNode.id, otherNode.id], links: [], supports: [] })
  const multiState = await commandState('struct.assign.node-coordinates')
  expect(
    multiState.disabled === true && /一次只能修改一个节点坐标/.test(multiState.title),
    '① 多选节点时「坐标…」禁用并说明一次只能改一个',
    `${multiState.disabled} / ${multiState.title}`,
  )

  await select({ members: [], nodes: [targetNode.id], links: [], supports: [] })
  const singleState = await commandState('struct.assign.node-coordinates')
  expect(
    singleState.disabled === false,
    '① 恰好选中一个节点时「坐标…」启用',
    singleState.title,
  )

  /* ═══════════ ② 改 X +0.5 m → 文档与派生结点一起移动 → 一步撤销 ═══════════ */
  await clickCommand('struct.assign.node-coordinates')
  const nodeDialog = await dialog()
  const description = await nodeDialog
    .locator('.bio-dialog-description')
    .first()
    .textContent()
    .catch(() => '')
  expect(
    /当前 X 0 m · Y 0 m · Z 3\.6 m/.test(description ?? ''),
    '② 对话框显示节点当前坐标（米）',
    description ?? '',
  )
  await nodeDialog.locator('.assign-node-coordinate-x').fill('0.5')
  await page.screenshot({ path: resolve(HERE, 'p166-01-node-coords.png'), fullPage: false })
  note('截图 p166-01-node-coords.png')
  await confirmDialog()

  await waitUntil(
    async () => {
      const member = await memberNow(5)
      return Math.abs(Number(member?.points?.[1]?.[0]) - 0.5) < 1e-9
    },
    '节点移动写入文档（构件 #5 j 端 X=0.5）',
  )
  const afterMove = await documentNow()
  const member5 = afterMove.members.find((member) => Number(member.id) === 5)
  const member14 = afterMove.members.find((member) => Number(member.id) === 14)
  expect(
    Math.abs(member5.points[1][0] - 0.5) < 1e-9 && Math.abs(member5.points[1][2] - 3.6) < 1e-9,
    '② 相连构件 #5 的 j 端随节点移动到 (0.5, 0, 3.6)',
    JSON.stringify(member5.points),
  )
  expect(
    Math.abs(member14.points[0][0] - 0.5) < 1e-9,
    '② 同一坐标上的构件 #14 i 端也一起移动',
    JSON.stringify(member14.points),
  )
  const stateAfterMove = await stateResponse()
  const analysisNode = stateAfterMove.nodes.find(
    (node) =>
      Math.abs(node.coords?.[0] - 0.5) < 1e-9 &&
      Math.abs(node.coords?.[1]) < 1e-9 &&
      Math.abs(node.coords?.[2] - 3.6) < 1e-9,
  )
  expect(
    analysisNode !== undefined,
    '② /api/state 的派生分析结点移动到 (0.5, 0, 3.6)',
    JSON.stringify(stateAfterMove.nodes.slice(0, 2)),
  )

  await activateTab('model')
  await clickCommand('struct.edit.undo')
  await waitUntil(
    async () => Math.abs(Number((await memberNow(5))?.points?.[1]?.[0])) < 1e-9,
    '撤销后构件 #5 端点回到 X=0',
  )
  const afterUndo = await documentNow()
  const restoredMember14 = afterUndo.members.find((member) => Number(member.id) === 14)
  expect(
    Math.abs(restoredMember14.points[0][0]) < 1e-9,
    '② 一次撤销同时恢复相连构件 #14 的端点',
    JSON.stringify(restoredMember14.points),
  )
  await activateTab('frames')

  /* ═══════════ ③ 变截面：2 根框架、i/j 不同截面、linear、4 段 ═══════════ */
  await select({ members: [5, 6], nodes: [], links: [], supports: [] })
  const taperState = await commandState('struct.assign.frame-taper')
  expect(taperState.disabled === false, '③ 选中 2 根框架后「变截面…」启用', taperState.title)
  await clickCommand('struct.assign.frame-taper')
  const taperDialog = await dialog()
  const taperLead = await taperDialog
    .locator('.bio-dialog-description')
    .first()
    .textContent()
    .catch(() => '')
  expect(/2 个框架/.test(taperLead ?? ''), '③ 对话框写明已选 2 个框架', taperLead ?? '')
  expect(
    (await taperDialog.locator('.assign-taper-i').inputValue()) === '1' &&
      (await taperDialog.locator('.assign-taper-j').inputValue()) === '1',
    '③ 无 taper 时 i / j 初值取构件当前 sectionId',
  )
  await taperDialog.locator('.assign-taper-j').selectOption('2')
  await taperDialog.locator('.assign-taper-kind').selectOption('linear')
  await taperDialog.locator('.assign-taper-segments').fill('4')
  await page.screenshot({ path: resolve(HERE, 'p166-02-taper.png'), fullPage: false })
  note('截图 p166-02-taper.png')
  await confirmDialog()

  await waitUntil(
    async () => (await memberNow(5))?.taper !== undefined,
    '变截面写入文档（构件 #5）',
  )
  const tapered = await documentNow()
  for (const id of [5, 6]) {
    const member = tapered.members.find((candidate) => Number(candidate.id) === id)
    expect(
      member?.taper?.kind === 'linear' &&
        JSON.stringify(member.taper.stations) ===
          JSON.stringify([
            { at: 0, sectionId: 1 },
            { at: 1, sectionId: 2 },
          ]) &&
        member.taperSegments === 4,
      `③ 构件 #${id} 的 taper（linear、0→1 两端、4 段）写入`,
      JSON.stringify(member?.taper),
    )
    expect(member?.sectionId === 1, `③ 构件 #${id} 的 sectionId 保留（不删除引用）`)
  }
  const taperSnapshot = await structState()
  const taperErrors = (taperSnapshot.documentIssues ?? []).filter(
    (issue) => issue.severity === 'error',
  )
  expect(
    taperErrors.length === 0,
    '③ 变截面写入后文档无 error（sectionId 冲突只应是 warning）',
    taperErrors.map((issue) => issue.code).join(', '),
  )
  expect(
    taperSnapshot.derivationError === null,
    '③ 变截面文档仍可派生（派生没有失败）',
    String(taperSnapshot.derivationError),
  )

  /* ═══════════ ④ 属性面板「几何」页出现「变截面」行 ═══════════ */
  await select({ members: [5], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await propertiesText()).includes('构件 #5'), '属性面板切到构件 #5')
  const geometryText = await propertiesText()
  expect(
    geometryText.includes('变截面') &&
      geometryText.includes('竖向框架 500×500') &&
      geometryText.includes('水平框架 300×600') &&
      geometryText.includes('线性插值') &&
      /4 段\/区间/.test(geometryText),
    '④ 几何页显示变截面 i/j 截面 + 插值 + 份数',
    geometryText.slice(0, 260),
  )

  /* ═══════════ ⑤ 撤销恢复 taper；再指定后用「清除变截面」回到常截面 ═══════════ */
  await activateTab('model')
  await clickCommand('struct.edit.undo')
  await waitUntil(async () => (await memberNow(5))?.taper === undefined, '撤销后 taper 消失')
  const afterTaperUndo = await documentNow()
  expect(
    afterTaperUndo.members.find((member) => Number(member.id) === 5)?.taperSegments === undefined,
    '⑤ 一次撤销同时清除 taperSegments',
  )
  await activateTab('frames')

  await select({ members: [5, 6], nodes: [], links: [], supports: [] })
  await clickCommand('struct.assign.frame-taper')
  const clearDialog = await dialog()
  await clearDialog.locator('.assign-taper-clear').check()
  await confirmDialog()
  await waitUntil(
    async () => (await memberNow(5))?.taper === undefined,
    '清除变截面后成员没有 taper',
  )
  const cleared = await documentNow()
  for (const id of [5, 6]) {
    const member = cleared.members.find((candidate) => Number(candidate.id) === id)
    expect(
      member?.taper === undefined &&
        member?.taperSegments === undefined &&
        member?.sectionId === 1,
      `⑤ 清除变截面后构件 #${id} 回到常截面且 sectionId 仍在`,
      JSON.stringify({ taper: member?.taper, sectionId: member?.sectionId }),
    )
  }

  /* ═══════════ ⑥ 控制台 0 非预期 error ═══════════ */
  expect(
    errors.length === 0,
    '⑥ 浏览器 console / pageerror 0 error',
    `${errors.slice(0, 3).join(' | ')}${failedResponses.length === 0 ? '' : ` || 5xx: ${failedResponses.slice(0, 5).join(' | ')}`}`,
  )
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
note(`\nP166 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P166 验收日志（节点坐标 + 变截面）',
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
