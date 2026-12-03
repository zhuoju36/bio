/**
 * P7.3.2「指定」页与属性面板只读化的**真机验收**（P349 起按对象页签更新）。
 *
 * 一个真实浏览器 + 真实演示服务，覆盖任务书 §5：
 *
 *  ① 「指定」页已拆成 节点 / 框架 / 面 / 体块 / 连接 五个对象页签，顺序在
 *    「定义」与「荷载」之间；空「指定」页不存在；空选时每条指定命令禁用且
 *    tooltip 是可读原因；
 *  ② 选 2 根框架 → 端部释放对话框批量设 i 端 rz / j 端 ry → 文档写入 →
 *    属性面板只读值更新 → **一次撤销**整批回退；
 *  ③ 局部轴（β + 端部偏心）按每根构件自己的局部系换算；
 *  ④ 细分段数、面行为、面厚度（截面定义）、支座局部轴 / 约束、连接刚度各自
 *    跑一条真实命令；
 *  ⑤ 属性面板（P338 起为可编辑检视器）：β 输入框存在且回显 15°；P313 起不再有
 *    「去『指定』修改」；
 *  ⑥ 锁定时所有写命令禁用并给出解锁路径；
 *  ⑦ 0 个非预期 console error。
 *
 * 端口 5220（`BIO_P137_PORT` 可覆盖；占用则向后顺延），隔离数据
 * `/tmp/p137-data`、工作区 `/tmp/p137-workspace`；脚本自起服务、自清理。
 * 运行前先 `pnpm run build`。
 *
 * 用法（仓库根）：node docs/ui-mockups/real/p137-acceptance.mjs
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
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p137-data'
const WORKSPACE_DIR = '/tmp/p137-workspace'
const LOG_PATH = resolve(HERE, 'p137-verify-log.txt')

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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function pickPort() {
  const requested = Number(process.env.BIO_P137_PORT ?? 5220)
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = requested + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${requested} 起连续 8 个端口都被占用，无法起验收服务。`)
}
const PORT = await pickPort()
const BASE = `http://127.0.0.1:${PORT}/`
const WORKSPACE = 'portal-frame'

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

/* ─────────────────────────── 演示服务 ─────────────────────────── */

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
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
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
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

async function waitForServer(timeoutMs) {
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

/* ─────────────────────────── 夹具：五种对象都有 ─────────────────────────── */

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

/**
 * 在门式刚架（4 根框架 + 2 个固定支座）上补：面 / 面截面 / 体块 / 连接 / 第二材料。
 *
 * 全部放在远离门架节点的坐标（x≥10 / 20 / 30），派生结点编号 1… 仍稳定对应
 * 门架节点——支座局部轴 / 约束要选 node 1。
 */
function acceptanceDocument() {
  const workspace = buildWorkspace(WORKSPACE)
  const document = structuredClone(workspace.document)
  const material = document.materials[0]
  document.materials.push({
    id: 2,
    name: 'Q355',
    kind: 'steel',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
  })
  document.surfaceSections = [{ id: 60, name: '板 t=150', params: { thickness: 0.15 } }]
  document.members.push(
    {
      id: 5,
      kind: 'surface',
      name: 'S1',
      sectionId: 60,
      materialId: material.id,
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
      materialId: material.id,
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
  document.nextId = 100
  return document
}

/* ─────────────────────────── 页面 ─────────────────────────── */

let browser = null
let exitCode = 1
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  const opened = await postJson('/api/struct/open', {
    document: acceptanceDocument(),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, '夹具：五种对象文档严格打开', opened.text.slice(0, 300))
  if (opened.status !== 200) throw new Error(`夹具打开失败：${opened.text}`)
  const supportsBefore = (await structState()).document?.supports?.length ?? 0

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
  })

  async function screenshot(name) {
    await page.screenshot({ path: resolve(HERE, name), fullPage: false })
    note(`截图 ${name}`)
  }

  async function waitUntil(run, label, timeoutMs = 15000) {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      try {
        const value = await run()
        if (value) return value
      } catch {
        // 页面重绘 / 服务端写入中：继续等
      }
      await wait(150)
    }
    throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
  }

  async function activateTab(tab) {
    const handle = page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).first()
    await handle.waitFor({ state: 'visible', timeout: 60_000 })
    await handle.click()
    await page.waitForTimeout(350)
  }

  async function clickCommand(commandId) {
    const button = page.locator(`[data-command="${commandId}"]`).first()
    await button.waitFor({ state: 'visible', timeout: 15_000 })
    await button.click({ force: true })
    await page.waitForTimeout(400)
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
    await page.waitForTimeout(500)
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
      throw new Error(`对话框未关闭（${detail || '无错误条'}）：${error instanceof Error ? error.message : String(error)}`)
    }
    await page.waitForTimeout(500)
  }

  async function documentNow() {
    const state = await structState()
    return state.projectDocument ?? state.document
  }

  async function memberNow(id) {
    return (await documentNow()).members.find((member) => Number(member.id) === id)
  }

  async function propertiesText() {
    const panel = page.locator('.bio-properties').first()
    if ((await panel.count()) === 0) return ''
    return ((await panel.innerText()) ?? '').replace(/\s+/g, ' ')
  }

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240_000 })
  await page.locator('.bio-shell-ribbon-tabs').waitFor({ state: 'visible', timeout: 120_000 })
  await page.waitForTimeout(1200)

  /* ═══════════ ① 选项卡顺序 + 五个对象页签 ═══════════ */
  const tabTitles = await page
    .locator('.bio-shell-ribbon-tab')
    .evaluateAll((tabs) => tabs.map((tab) => tab.textContent ?? ''))
  const defineIndex = tabTitles.findIndex((title) => title === '编辑' || title === '定义')
  const loadIndex = tabTitles.indexOf('荷载')
  const objectTitles = ['节点', '框架', '面', '体块', '连接']
  const objectIndexes = objectTitles.map((title) => tabTitles.indexOf(title))
  expect(
    objectIndexes.every((index) => index >= 0),
    '① 五个对象页签存在',
    tabTitles.join(' / '),
  )
  expect(
    defineIndex >= 0 &&
      loadIndex >= 0 &&
      objectIndexes.every((index, offset) => index === objectIndexes[0] + offset) &&
      objectIndexes[0] > defineIndex &&
      loadIndex === objectIndexes.at(-1) + 1,
    '① 对象页签顺序：节点 → 框架 → 面 → 体块 → 连接，位于编辑与荷载之间',
    `${defineIndex} / ${objectIndexes.join(',')} / ${loadIndex}`,
  )
  expect(!tabTitles.includes('指定'), '① 空「指定」页签已从 DOM 消失', tabTitles.join(' / '))

  const objectLabels = {}
  for (const tabId of ['nodes', 'frames', 'surfaces', 'solids', 'links']) {
    await activateTab(tabId)
    objectLabels[tabId] = await page
      .locator(`.bio-shell-ribbon-panel[data-tab="${tabId}"] .bio-shell-ribbon-group-label`)
      .evaluateAll((labels) => labels.map((label) => label.textContent ?? ''))
  }
  expect(
    JSON.stringify(objectLabels.nodes) === JSON.stringify(['节点与支座', '节点', '视图']) &&
      JSON.stringify(objectLabels.frames) === JSON.stringify(['截面', '绘制', '指定', '视图']) &&
      JSON.stringify(objectLabels.surfaces) === JSON.stringify(['截面', '绘制', '指定', '视图']) &&
      JSON.stringify(objectLabels.solids) === JSON.stringify(['指定', '视图']) &&
      JSON.stringify(objectLabels.links) === JSON.stringify(['绘制', '指定']),
    '① 五个对象页签只显示对应分组（框架/面页签的「截面」组是定义入口）',
    JSON.stringify(objectLabels),
  )

  /* ═══════════ ② 空选：全部禁用 + 可读原因 ═══════════ */
  await select({ members: [], nodes: [], links: [], supports: [] })
  const objectCommandSelector = ['nodes', 'frames', 'surfaces', 'solids', 'links']
    .map((tabId) => `.bio-shell-ribbon-panel[data-tab="${tabId}"] [data-command^="struct.assign."]`)
    .join(', ')
  const assignCommands = (
    await page
      .locator(objectCommandSelector)
      .evaluateAll((buttons) => buttons.map((button) => button.dataset.command))
  ).filter(Boolean)
  expect(assignCommands.length === 16, '② 五个对象页签共 16 条指定命令', String(assignCommands.length))
  let emptyOk = true
  const emptyDetail = []
  for (const commandId of assignCommands) {
    const state = await commandState(commandId)
    if (!state.disabled || state.title.trim() === '') {
      emptyOk = false
      emptyDetail.push(`${commandId}: disabled=${state.disabled} title=${state.title}`)
    }
  }
  expect(emptyOk, '② 空选时每条命令禁用且 tooltip 给出可读原因', emptyDetail.join(' | '))

  /* ═══════════ ③ 端部释放批量 + 属性只读 + 一步撤销 ═══════════ */
  await activateTab('frames')
  await select({ members: [1, 2], nodes: [], links: [], supports: [] })
  const releaseState = await commandState('struct.assign.frame-releases')
  expect(releaseState.disabled === false, '③ 选中 2 根框架后「端部释放…」启用')
  await clickCommand('struct.assign.frame-releases')
  const releaseDialog = await dialog()
  const releaseLead = await releaseDialog.locator('.bio-dialog-description').first().textContent().catch(() => '')
  expect(/2 个框架/.test(releaseLead ?? ''), '③ 对话框写明已选 2 个框架', releaseLead ?? '')
  await releaseDialog.locator('.assign-release-i-rz').check()
  await releaseDialog.locator('.assign-release-j-ry').check()
  await screenshot('p137-01-release-dialog.png')
  await confirmDialog()

  const afterRelease = await documentNow()
  const releasedMembers = afterRelease.members.filter((member) => member.id === 1 || member.id === 2)
  expect(
    releasedMembers.every(
      (member) =>
        member.releases?.i?.includes('rz') && member.releases?.j?.includes('ry'),
    ),
    '③ 一次命令把 i 端 rz / j 端 ry 写入 2 根框架',
    JSON.stringify(releasedMembers.map((member) => member.releases)),
  )

  // 属性面板只读值：端部释放归「物理」标签（P165 用三标签取代“更多属性…”折叠）。
  await select({ members: [1], nodes: [], links: [], supports: [] })
  const physicalTab = page.locator('.bio-properties [role="tab"][data-tab="physical"]').first()
  if ((await physicalTab.count()) > 0) {
    await physicalTab.click()
    await page.waitForTimeout(300)
  }
  const readOnlyText = await propertiesText()
  expect(/端部释放/.test(readOnlyText) && /rz/.test(readOnlyText), '③ 属性面板只读显示端部释放值', readOnlyText.slice(0, 220))

  await activateTab('define')
  await clickCommand('struct.edit.undo')
  await page.waitForTimeout(700)
  const afterUndo = await documentNow()
  expect(
    afterUndo.members
      .filter((member) => member.id === 1 || member.id === 2)
      .every((member) => member.releases === undefined),
    '③ **一次撤销**把 2 根框架的释放整批回退',
  )
  await activateTab('frames')

  /* ═══════════ ④ 局部轴（β + 偏心）═══════════ */
  await select({ members: [1], nodes: [], links: [], supports: [] })
  await clickCommand('struct.assign.frame-orientation')
  const orientationDialog = await dialog()
  await orientationDialog.locator('.assign-orientation-beta').fill('15')
  await orientationDialog.locator('.assign-orientation-i-x').fill('20')
  await screenshot('p137-02-orientation-dialog.png')
  await confirmDialog()
  const oriented = await memberNow(1)
  expect(
    typeof oriented?.beta === 'number' && Math.abs(oriented.beta - (15 * Math.PI) / 180) < 1e-9,
    '④ 局部轴 β = 15°（写作弧度）',
    String(oriented?.beta),
  )
  expect(
    Array.isArray(oriented?.offsets?.i) && oriented.offsets.i.some((value) => Math.abs(value) > 1e-9),
    '④ 端部偏心按局部系换算成全局偏移写入',
    JSON.stringify(oriented?.offsets),
  )

  /* ═══════════ ⑤ 细分段数 ═══════════ */
  await select({ members: [3], nodes: [], links: [], supports: [] })
  await clickCommand('struct.assign.frame-segments')
  const segmentDialog = await dialog()
  await segmentDialog.locator('.assign-segments-input').fill('4')
  await confirmDialog()
  expect((await memberNow(3))?.segments === 4, '⑤ 细分段数 = 4')

  /* ═══════════ ⑥ 面行为 + 面厚度 ═══════════ */
  await activateTab('surfaces')
  await select({ members: [5], nodes: [], links: [], supports: [] })
  await clickCommand('struct.assign.surface-behavior')
  const behaviorDialog = await dialog()
  await behaviorDialog.locator('.assign-surface-behavior').selectOption('membrane')
  await screenshot('p137-03-surface-dialog.png')
  await confirmDialog()
  expect((await memberNow(5))?.surface?.behavior === 'membrane', '⑥ 面行为 = membrane')

  await clickCommand('struct.assign.surface-thickness')
  const thicknessDialog = await dialog()
  await thicknessDialog.locator('.assign-thickness-input').fill('200')
  await confirmDialog()
  const surfaceSection = (await documentNow()).surfaceSections.find((section) => section.id === 60)
  expect(
    typeof surfaceSection?.params?.thickness === 'number' &&
      Math.abs(surfaceSection.params.thickness - 0.2) < 1e-9,
    '⑥ 面厚度写到截面定义 = 0.2 m',
    JSON.stringify(surfaceSection?.params),
  )

  /* ═══════════ ⑦ 支座局部轴 + 约束 ═══════════ */
  await activateTab('nodes')
  await select({ members: [], nodes: [1], links: [], supports: [] })
  const axesState = await commandState('struct.assign.node-axes')
  expect(axesState.disabled === false, '⑦ 选中节点解析到支座后「节点局部轴…」启用')
  await clickCommand('struct.assign.node-axes')
  const axesDialog = await dialog()
  await axesDialog.locator('.assign-axes-alpha').fill('45')
  await screenshot('p137-04-support-dialog.png')
  await confirmDialog()
  const support = (await documentNow()).supports[0]
  expect(
    Math.abs(support?.axes?.x?.[0] - Math.SQRT1_2) < 1e-6 &&
      Math.abs(support?.axes?.x?.[1] - Math.SQRT1_2) < 1e-6,
    '⑦ 支座局部轴 α = 45° 写入 axes',
    JSON.stringify(support?.axes?.x),
  )

  await clickCommand('struct.assign.node-constraints')
  const constraintDialog = await dialog()
  await constraintDialog.locator('.assign-support-preset').selectOption('pinned')
  await confirmDialog()
  expect((await documentNow()).supports[0]?.preset === 'pinned', '⑦ 支座约束预设 = pinned')

  // 纯膜面 + 用户结点局部轴会被文档校验判为互斥（内核对纯板/膜自动生成局部基）。
  // 这里用同一个对话框的「清除局部轴」把文档恢复自洽——下一批命令（连接）要求
  // 文档无 error；同时顺带验证清除路径。
  await clickCommand('struct.assign.node-axes')
  const clearAxesDialog = await dialog()
  await clearAxesDialog.locator('.assign-axes-clear').check()
  await confirmDialog()
  expect(
    (await documentNow()).supports[0]?.axes === undefined,
    '⑦ 「清除局部轴」把 axes 清掉（文档恢复自洽）',
  )

  /* ═══════════ ⑧ 连接刚度 ═══════════ */
  await activateTab('links')
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('bio:struct-selection-changed', { detail: { links: [12], members: [], nodes: [] } }),
    )
  })
  await page.waitForTimeout(500)
  const linkState = await commandState('struct.assign.link-stiffness')
  expect(linkState.disabled === false, '⑧ 选中连接后「刚度…」启用')
  await clickCommand('struct.assign.link-stiffness')
  const linkDialog = await dialog()
  await linkDialog.locator('.assign-link-k3').fill('3000000')
  await screenshot('p137-05-link-dialog.png')
  await confirmDialog()
  const link = (await documentNow()).members.find(
    (candidate) => candidate.kind === 'link' && candidate.id === 12,
  )
  expect(link?.stiffness?.[2] === 3_000_000, '⑧ 连接刚度 k3 = 3e6 N/m 写入', JSON.stringify(link?.stiffness))

  /* ═══════════ ⑨ 体块材料（第二材料）═══════════ */
  await activateTab('solids')
  await select({ members: [6], nodes: [], links: [], supports: [] })
  await clickCommand('struct.assign.solid-material')
  const materialDialog = await dialog()
  await materialDialog.locator('.assign-material-select').selectOption('2')
  await confirmDialog()
  expect((await memberNow(6))?.materialId === 2, '⑨ 体块材料 = #2')

  /* ═══════════ ⑩ 属性面板：β 值可见（P338 起可编辑） ═══════════ */
  await select({ members: [1], nodes: [], links: [], supports: [] })
  await page.waitForTimeout(500)
  const readOnlyPanel = page.locator('.bio-properties').first()
  const betaInput = readOnlyPanel.locator('.bio-properties-beta-input').first()
  expect((await betaInput.count()) === 1, '⑩ P338 起 β 是属性面板输入框')
  expect(
    Math.abs(Number(await betaInput.inputValue()) - 15) < 1e-9,
    '⑩ 属性面板回显 β = 15°',
    await betaInput.inputValue(),
  )
  const gotoButton = readOnlyPanel.locator('[data-action="goto-assign"]').first()
  expect((await gotoButton.count()) === 0, '⑩ P313 起没有「去『指定』修改」入口')
  await screenshot('p137-06-properties-readonly.png')

  /* ═══════════ ⑪ 锁定：命令禁用 + 解锁路径 ═══════════ */
  const lockButton = page.locator('.bio-status-leading [data-command="struct.model.toggle-lock"]').first()
  await lockButton.click()
  await waitUntil(async () => (await getJson('/api/struct/lock')).locked === true, '界面锁定写入服务端')
  await page.waitForTimeout(800)
  // 当前选择是构件 1：框架组命令可执行，因此它们的禁用原因必须是"锁定"；
  // 其它组本来就因空选而禁用（原因不同，但同样 disabled）。
  const lockedStates = []
  for (const commandId of [
    'struct.assign.frame-section',
    'struct.assign.frame-releases',
    'struct.assign.frame-orientation',
  ]) {
    lockedStates.push({ commandId, ...(await commandState(commandId)) })
  }
  expect(
    lockedStates.every((state) => state.disabled && /解锁|锁定/.test(state.title)),
    '⑪ 锁定时框架命令禁用并给出解锁路径',
    JSON.stringify(lockedStates.map((state) => `${state.commandId}:${state.title}`)),
  )
  let allDisabled = true
  for (const commandId of assignCommands) {
    if (!(await commandState(commandId)).disabled) allDisabled = false
  }
  expect(allDisabled, '⑪ 锁定时五个对象页签的指定命令全部禁用')
  await lockButton.click()
  await waitUntil(async () => (await getJson('/api/struct/lock')).locked === false, '解锁')

  /* ═══════════ ⑫ 控制台 / 网络 ═══════════ */
  const unexpectedResponses = failedResponses.filter(
    (line) => !line.startsWith('400 ') && !line.startsWith('422 '),
  )
  expect(
    consoleErrors.length === 0 && unexpectedResponses.length === 0,
    '⑫ 控制台 0 非预期 error',
    [...consoleErrors, ...unexpectedResponses].join(' | ').slice(0, 800),
  )
  if (consoleErrors.length > 0) note(`控制台错误：${consoleErrors.join(' | ')}`)
  if (unexpectedResponses.length > 0) note(`非预期网络错误：${unexpectedResponses.join(' | ')}`)

  expect(supportsBefore === 2, '夹具：门架原有 2 个支座', String(supportsBefore))
  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
  exitCode = passed === checks.length ? 0 : 1
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
  process.exitCode = exitCode
}
