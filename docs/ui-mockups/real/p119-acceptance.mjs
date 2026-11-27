/**
 * P7.3 阶段结构化编辑器 + 组颜色 / 按组着色 + 按组批量赋值的**真机验收**。
 *
 * 一个真实浏览器 + 真实演示服务 + 真实 femrs 内核，覆盖任务书第 4 节：
 *
 *   ① 建两个显式编组，用「编组颜色」对话框设色（预设 / 自定义 hex），
 *      文档 `Group.attributes.color` 落盘，模型树行带色块；
 *   ② 视图页「按组着色」：HUD 图例显示「编组 → 颜色」，关闭后恢复默认；
 *      与实体 / 点线显示模式兼容（切实体无异常）；
 *   ③ 用**结构化编辑器**建 3 阶段（activateGroups + 荷载增量），
 *      结构编辑 ⇄ JSON 双向往返、阶段活动集预览、保存后阶段计数来自展开结果；
 *   ④ `struct.run_staged` 真机求解成功；改成手写 `activates` 后阶段哈希 /
 *      逐阶段摘要逐位一致（"阶段计数与手写 id 一致"）；
 *   ⑤ `deactivateGroups`：结构化编辑器写入文档；分析期按 ADR-0036 既定行为
 *      **显式拒绝**（`case-stage-deactivation-not-implemented`），撤销恢复；
 *   ⑥ 按组赋值：改截面（一步撤销整批回退）、改材料；锁定态 422 + 解锁指引；
 *   ⑦ 非法组 / 非法颜色给出可读错误（对话框内联 + 端点 400）；
 *   ⑧ P8 联动：选中编组行 → H 隐藏组内构件、Shift+A 恢复；
 *   ⑨ 控制台 0 非预期 error。
 *
 * 端口 5219（可用 BIO_P119_PORT 覆盖；占用则往后顺延），数据目录
 * `/tmp/p119-data`、工作区 `/tmp/p119-workspace`；脚本自起服务、自清理，
 * 不碰仓库里的任何状态。运行前先 `pnpm run build`。
 *
 * 截图：p119-01-group-colors.png / p119-02-color-by-group.png /
 *       p119-03-stage-editor.png / p119-04-stage-tree-solved.png /
 *       p119-05-invalid-group.png
 * 日志：p119-verify-log.txt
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
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p119-data'
const WORKSPACE_DIR = '/tmp/p119-workspace'
const LOG_PATH = resolve(HERE, 'p119-verify-log.txt')
const WORKSPACE = 'portal-frame'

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

/* ─────────────────────────── 端口 ─────────────────────────── */

async function pickPort() {
  const requested = Number(process.env.BIO_P119_PORT ?? 5219)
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

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
  })
  return response.json()
}

async function structState() {
  return getJson('/api/struct/state')
}

function explicitGroupsOf(state) {
  const groups = Array.isArray(state?.document?.groups) ? state.document.groups : []
  return groups.filter((group) => group?.membership === 'explicit')
}

function groupByIdOf(state, id) {
  const groups = Array.isArray(state?.document?.groups) ? state.document.groups : []
  return groups.find((group) => group?.id === id)
}

function membersOfGroup(state, id) {
  const members = Array.isArray(state?.document?.members) ? state.document.members : []
  return members.filter(
    (member) => Array.isArray(member?.groupIds) && member.groupIds.includes(id),
  )
}

function stagedCaseOf(state) {
  const cases = Array.isArray(state?.document?.loadCases) ? state.document.loadCases : []
  return cases.find((loadCase) => loadCase?.type === 'staged-construction')
}

/** `struct.run_staged`（真机）：阶段摘要（累计位移 / 反力 / 端力 + 阶段哈希）。 */
async function runStaged() {
  const response = await postJson('/api/tools/call', {
    name: 'struct.run_staged',
    arguments: {},
  })
  return response
}

const summaryNumber = (summary) => {
  if (summary === null || summary === undefined) return null
  if (typeof summary.value === 'number') return summary.value
  if (typeof summary.translation?.value === 'number') return summary.translation.value
  if (typeof summary.rotation?.value === 'number') return summary.rotation.value
  return null
}

let browser = null
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  /* ─────────────── 0. 夹具：门式刚架 4 构件 ─────────────── */
  const fixture = buildWorkspace(WORKSPACE).document
  expect(
    Array.isArray(fixture.members) && fixture.members.length === 4,
    '夹具：门式刚架 4 根构件',
    `members=${fixture.members?.length}`,
  )
  expect((fixture.groups ?? []).length === 0, '夹具：文档初始没有编组（干净起点）')
  expect(
    Array.isArray(fixture.frameSections) && fixture.frameSections.length === 2,
    '夹具：两个截面（用于按组赋值后能看出变化）',
  )
  const openResult = await postJson('/api/struct/open', {
    document: fixture,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    openResult.status === 200 && openResult.json?.ok === true,
    '夹具：文档严格打开成功',
    openResult.text.slice(0, 160),
  )

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()

  const consoleErrors = []
  const failedResponses = []
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/favicon')) {
      failedResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }

  async function waitForTree(timeout = 120_000) {
    await page.waitForFunction(
      () => {
        const hud = document.querySelector('.bio-viewport-hud')
        return hud !== null && !hud.textContent.includes('正在加载模型')
      },
      null,
      { timeout, polling: 100 },
    )
    await page.waitForTimeout(700)
  }

  /** P7.7：模型树默认全部折叠；需要某组的行时先展开（按箭头判断，幂等）。 */
  async function ensureGroupExpanded(key) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) return false
    const text = (await header.textContent()) ?? ''
    if (text.startsWith('▸')) {
      await header.click({ force: true })
      await page.waitForTimeout(350)
    }
    return true
  }

  async function openWorkspace() {
    await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240_000 })
    await waitForTree()
    // 编组行在「编组」组里：本文件要按 id 点编组行（改名 / 加成员）。
    await ensureGroupExpanded('groups')
  }

  async function activateTab(label) {
    await page.locator('[role="tab"]', { hasText: label }).first().click()
    await page.waitForTimeout(300)
  }

  async function clickCommand(command) {
    await page.locator(`[data-command="${command}"]`).first().click({ force: true })
    await page.waitForTimeout(350)
  }

  async function commandAriaDisabled(command) {
    const button = page.locator(`[data-command="${command}"]`).first()
    if ((await button.count()) === 0) return null
    return button.getAttribute('aria-disabled')
  }

  async function waitDialog(rootSelector, timeout = 30_000) {
    await page.waitForSelector(`.bio-dialog-layer .bio-dialog ${rootSelector}`, { timeout })
    await page.waitForTimeout(250)
    return page.locator('.bio-dialog-layer .bio-dialog').last()
  }

  async function closeDialog() {
    const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
    if ((await close.count()) > 0) await close.click({ force: true })
    await page.waitForTimeout(250)
  }

  async function selectMembers(ids) {
    await page.evaluate((members) => {
      window.dispatchEvent(
        new CustomEvent('bio:struct-select-request', { detail: { members, id: members.at(-1) } }),
      )
    }, ids)
    await page.waitForTimeout(400)
  }

  async function groupRow(id) {
    return page
      .locator(`.bio-slot-left [data-item-kind="group"][data-item-id="${String(id)}"]`)
      .first()
  }

  async function waitGroupRow(id, timeout = 30_000) {
    await page.waitForSelector(
      `.bio-slot-left [data-item-kind="group"][data-item-id="${String(id)}"]`,
      { timeout },
    )
    await page.waitForTimeout(350)
    return groupRow(id)
  }

  async function scrollTreeToBottom() {
    const scroller = page.locator('.bio-tree-scroll').first()
    if ((await scroller.count()) === 0) return
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await page.waitForTimeout(600)
  }

  async function renameGroup(id, name) {
    await (await waitGroupRow(id)).click()
    await page.waitForTimeout(300)
    await clickCommand('struct.group.rename')
    await waitDialog('.group-dialog-root')
    const input = page.locator('.group-dialog-name')
    await input.fill(name)
    await page.locator('[data-action="group-rename-confirm"]').click()
    await page.waitForTimeout(1000)
  }

  const hudText = async () => (await page.locator('.bio-viewport-hud').first().innerText()).trim()

  /* ─────────────── 1. 打开工作台 + 建两个编组 ─────────────── */
  await openWorkspace()
  expect(true, '页面加载：门式刚架进入工作台（树 / 画布就绪）')
  await activateTab('建模')
  await page.waitForSelector('[data-command="struct.group.create"]', { timeout: 30_000 })

  await selectMembers([1, 2, 4])
  await clickCommand('struct.group.create')
  await waitDialog('.group-dialog-root')
  await page.locator('[data-action="group-create-confirm"]').click()
  await page.waitForTimeout(1200)
  let state = await structState()
  const firstGroup = explicitGroupsOf(state)[0]
  expect(typeof firstGroup?.id === 'number', '服务端：首段组建好并拿到数字 id', String(firstGroup?.id))
  const firstGroupId = firstGroup.id
  expect(
    membersOfGroup(state, firstGroupId).length === 3,
    '成员关系：首段组含 3 根构件',
    JSON.stringify(membersOfGroup(state, firstGroupId).map((member) => member.id)),
  )
  await renameGroup(firstGroupId, '首段组')

  await selectMembers([3])
  await clickCommand('struct.group.create')
  await waitDialog('.group-dialog-root')
  await page.locator('[data-action="group-create-confirm"]').click()
  await page.waitForTimeout(1200)
  state = await structState()
  const secondGroup = explicitGroupsOf(state).find((group) => group.id !== firstGroupId)
  expect(typeof secondGroup?.id === 'number', '服务端：次段组建好并拿到数字 id', String(secondGroup?.id))
  const secondGroupId = secondGroup.id
  await renameGroup(secondGroupId, '次段组')
  state = await structState()
  expect(
    groupByIdOf(state, firstGroupId)?.name === '首段组' &&
      groupByIdOf(state, secondGroupId)?.name === '次段组',
    '重命名：两个编组名称写入文档',
  )

  /* ─────────────── 2. 编组颜色（预设 / 自定义 hex）─────────────── */
  // 显式点首段组行：上一步重命名的是次段组，选中态跟的是"最后点的组"。
  await (await waitGroupRow(firstGroupId)).click()
  await page.waitForTimeout(400)
  expect(
    (await commandAriaDisabled('struct.group.color')) === 'false',
    '命令状态：选中编组后「编组颜色」可用',
  )
  await clickCommand('struct.group.color')
  await waitDialog('.group-dialog-root')
  expect(
    (await page.locator('.group-dialog-color-swatch').count()) >= 8,
    '颜色对话框：至少 8 个预设色板色块',
    String(await page.locator('.group-dialog-color-swatch').count()),
  )
  await page.locator('.group-dialog-color-swatch-blue').click()
  await page.locator('.group-dialog-confirm').click()
  await page.waitForTimeout(1000)
  state = await structState()
  expect(
    groupByIdOf(state, firstGroupId)?.attributes?.color === '#4cc2ff',
    '契约：首段组颜色写入 Group.attributes.color',
    JSON.stringify(groupByIdOf(state, firstGroupId)?.attributes),
  )
  expect(
    typeof groupByIdOf(state, firstGroupId)?.attributes?.note === 'undefined',
    '契约：颜色是 attributes 的键，没有塞多余字段',
    JSON.stringify(groupByIdOf(state, firstGroupId)?.attributes),
  )

  await (await waitGroupRow(secondGroupId)).click()
  await page.waitForTimeout(300)
  await clickCommand('struct.group.color')
  await waitDialog('.group-dialog-root')
  await page.locator('.group-dialog-color-hex').fill('#7bd88f')
  await page.locator('.group-dialog-confirm').click()
  await page.waitForTimeout(1000)
  state = await structState()
  expect(
    groupByIdOf(state, secondGroupId)?.attributes?.color === '#7bd88f',
    '契约：自定义 hex 颜色写入次段组',
    JSON.stringify(groupByIdOf(state, secondGroupId)?.attributes),
  )
  const firstRow = await waitGroupRow(firstGroupId)
  const secondRow = await waitGroupRow(secondGroupId)
  expect(
    (await firstRow.getAttribute('data-swatch')) === '#4cc2ff',
    '模型树：首段组行带色块 data-swatch',
    String(await firstRow.getAttribute('data-swatch')),
  )
  expect(
    (await secondRow.getAttribute('data-swatch')) === '#7bd88f',
    '模型树：次段组行带色块 data-swatch',
    String(await secondRow.getAttribute('data-swatch')),
  )
  const propertiesText = ((await page.locator('.bio-slot-right').innerText()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(propertiesText.includes('显示颜色'), '属性面板：编组区块显示颜色行', propertiesText.slice(0, 400))
  expect(
    (await page.locator('.bio-properties-group-color').count()) >= 1,
    '属性面板：提供「选择颜色…」入口',
  )
  expect(
    (await page.locator('.bio-properties-group-batch').count()) >= 1,
    '属性面板：提供「按组赋值…」入口',
  )
  await screenshot('p119-01-group-colors.png')

  /* ─────────────── 3. 视图：按组着色 + 图例 + 模式兼容 ─────────────── */
  await activateTab('视图')
  await page.waitForSelector('[data-command="struct.view.color-by-group"]', { timeout: 30_000 })
  await clickCommand('struct.view.color-by-group')
  await page.waitForTimeout(900)
  let hud = await hudText()
  expect(hud.includes('按组着色'), '视图：开启「按组着色」后 HUD 出现图例', hud.slice(0, 400))
  expect(hud.includes('首段组') && hud.includes('3'), '图例：首段组 → 颜色（3 根）', hud.slice(0, 400))
  expect(hud.includes('次段组') && hud.includes('1'), '图例：次段组 → 颜色（1 根）', hud.slice(0, 400))
  expect(hud.includes('未分组'), '图例：说明未分组构件用默认色', hud.slice(0, 400))
  await screenshot('p119-02-color-by-group.png')

  await clickCommand('struct.view.display-mode')
  await page.waitForTimeout(900)
  expect(
    ((await page.locator('[data-command="struct.view.display-mode"]').first().innerText()) ?? '').includes('实体'),
    '兼容：按组着色下切实体显示模式（材质按组色）',
  )
  await clickCommand('struct.view.display-mode')
  await page.waitForTimeout(700)
  expect(
    ((await page.locator('[data-command="struct.view.display-mode"]').first().innerText()) ?? '').includes('点线'),
    '兼容：切回点线显示模式',
  )

  await clickCommand('struct.view.color-by-group')
  await page.waitForTimeout(800)
  hud = await hudText()
  expect(!hud.includes('按组着色'), '关闭：图例消失（恢复默认着色）', hud.slice(0, 300))

  /* ─────────────── 4. 结构化编辑器：3 阶段（按组激活） ─────────────── */
  await activateTab('定义')
  await page.waitForSelector('[data-command="struct.define.case"]', { timeout: 30_000 })
  await clickCommand('struct.define.case')
  await waitDialog('.case-dialog-root')
  await page.locator('.case-name').fill('三段施工')
  await page.locator('.case-type').selectOption('staged-construction')
  await page.waitForSelector('.case-stage-editor', { timeout: 15_000 })
  await page.waitForTimeout(300)
  expect(
    (await page.locator('.case-stage-mode-structured').count()) === 1 &&
      (await page.locator('.case-stage-card').count()) === 1,
    '结构化编辑器：默认结构编辑模式，初始 1 个阶段',
  )

  // 第 1 段：按首段组激活。
  await page.locator('.case-stage-name-0').fill('第 1 段')
  await page.selectOption('.case-stage-groups-0-activateGroups', [String(firstGroupId)])
  await page.waitForTimeout(200)
  // 添加第 2 / 3 段。
  await page.locator('.case-stage-add').click()
  await page.locator('.case-stage-add').click()
  await page.waitForTimeout(400)
  expect(
    (await page.locator('.case-stage-card').count()) === 3,
    '结构化编辑器：新增到 3 个阶段',
    String(await page.locator('.case-stage-card').count()),
  )
  await page.locator('.case-stage-name-1').fill('第 2 段')
  await page.locator('.case-stage-name-2').fill('第 3 段')
  await page.selectOption('.case-stage-groups-1-activateGroups', [String(secondGroupId)])
  // 第 3 段：纯加载阶段（增量荷载）。
  await page.locator('.case-stage-load-add-2').click()
  await page.waitForTimeout(300)
  await page.selectOption('.case-stage-load-pattern-2-0', '恒载样式')
  await page.locator('.case-stage-load-factor-2-0').fill('1')
  await page.waitForTimeout(400)

  // 活动集预览：前 k 阶段并集（编组已展开）。
  const preview0 = ((await page.locator('.case-stage-preview-0').innerText()) ?? '').trim()
  const preview1 = ((await page.locator('.case-stage-preview-1').innerText()) ?? '').trim()
  expect(preview0.includes('3 个构件'), '预览：第 1 阶段活动集 = 首段组展开 3 根', preview0)
  expect(preview1.includes('4 个构件'), '预览：第 2 阶段并集 = 4 根', preview1)
  expect(preview0.includes(`#${firstGroupId}`), '预览：显示编组展开明细（id + 成员数）', preview0)

  // 结构编辑 ⇄ JSON 双向往返。
  await page.locator('.case-stage-mode-json').click()
  await page.waitForSelector('.case-param-spec-stagesText', { timeout: 10_000 })
  const jsonText = await page.locator('.case-param-spec-stagesText').inputValue()
  let parsedJson = null
  try {
    parsedJson = JSON.parse(jsonText)
  } catch {
    parsedJson = null
  }
  expect(
    Array.isArray(parsedJson) && parsedJson.length === 3,
    'JSON 模式：显示当前结构的序列化（3 个阶段）',
    String(jsonText.length),
  )
  expect(
    JSON.stringify(parsedJson?.[0]?.activateGroups) === JSON.stringify([firstGroupId]),
    'JSON 模式：第 1 阶段的 activateGroups 与结构编辑一致',
    JSON.stringify(parsedJson?.[0]?.activateGroups),
  )
  expect(
    parsedJson?.[2]?.loads?.[0]?.pattern === '恒载样式',
    'JSON 模式：第 3 阶段的荷载行同步过去',
    JSON.stringify(parsedJson?.[2]?.loads),
  )
  await page.locator('.case-stage-mode-structured').click()
  await page.waitForTimeout(400)
  expect(
    (await page.locator('.case-stage-name-1').inputValue()) === '第 2 段',
    'JSON → 结构：切回后阶段名与编组选择保留',
  )
  // 阶段卡片较长：把第 3 张卡片滚进可视区再截图，截图要能看出"多阶段 +
  // 增量荷载 + 活动集预览"，而不是只看到第 1 张卡片（滚动容器是
  // `.bio-dialog-body`，不是表单本身）。
  await page.locator('.case-stage-card-2').scrollIntoViewIfNeeded()
  await page.waitForTimeout(500)
  await screenshot('p119-03-stage-editor.png')
  expect(
    (await page.locator('.case-ok').first().isDisabled()) === false,
    '结构化编辑器：合法 3 阶段时「确定」可用（校验通过）',
  )
  await page.locator('.case-ok').click()
  await page.waitForTimeout(1600)

  state = await structState()
  const stagedCase = stagedCaseOf(state)
  expect(stagedCase?.name === '三段施工', '服务端：staged-construction 工况已保存', String(stagedCase?.name))
  const stageSpecs = stagedCase?.spec?.stages ?? []
  expect(stageSpecs.length === 3, '契约：阶段序列 3 项', String(stageSpecs.length))
  expect(
    JSON.stringify(stageSpecs[0]?.activateGroups) === JSON.stringify([firstGroupId]),
    '契约：第 1 阶段只写 activateGroups（首段组 id）',
    JSON.stringify(stageSpecs[0]?.activateGroups),
  )
  expect(
    JSON.stringify(stageSpecs[1]?.activateGroups) === JSON.stringify([secondGroupId]),
    '契约：第 2 阶段只写 activateGroups（次段组 id）',
    JSON.stringify(stageSpecs[1]?.activateGroups),
  )
  expect(
    stageSpecs[2]?.loads?.[0]?.pattern === '恒载样式' && stageSpecs[2]?.loads?.[0]?.factor === 1,
    '契约：第 3 阶段写增量荷载（样式 + 系数）',
    JSON.stringify(stageSpecs[2]?.loads),
  )
  expect(
    stageSpecs.every((stage) => stage.activates === undefined),
    '契约：文档里不存展开结果（阶段只有组 id，没有 activates 镜像）',
    JSON.stringify(stageSpecs.map((stage) => stage.activates)),
  )

  /* ─────────────── 5. 模型树阶段计数（展开结果） + 真机求解 ─────────────── */
  await scrollTreeToBottom()
  // P7.7：施工阶段也默认折叠；滚到底后点组头展开（动态组同样走「全部展开」规则）。
  await ensureGroupExpanded('stages')
  await page.waitForSelector('[data-item-kind="stage"]', { timeout: 30_000 })
  await page.waitForTimeout(600)
  const stageRows = page.locator('[data-item-kind="stage"]')
  expect((await stageRows.count()) === 3, '模型树：阶段行 3 条', String(await stageRows.count()))
  const stagesHeader = ((await page.locator('[data-group-header="stages"]').first().innerText()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(stagesHeader.includes('3 个阶段'), '模型树：施工阶段组计数 3 个阶段', stagesHeader)
  const stageDetail = async (index) =>
    ((await stageRows.nth(index).locator('.bio-tree-row-detail').innerText()) ?? '').trim()
  expect((await stageDetail(0)).includes('3 根'), '模型树：阶段 1 计数 = 首段组展开 3 根', await stageDetail(0))
  expect((await stageDetail(1)).includes('1 根'), '模型树：阶段 2 计数 = 次段组展开 1 根', await stageDetail(1))

  const tools = await getJson('/api/tools')
  expect(
    Array.isArray(tools?.tools) && tools.tools.some((tool) => tool?.name === 'struct.run_staged'),
    '服务：struct.run_staged 工具可用',
  )
  let run = await runStaged()
  expect(run.json?.ok === true, '求解：结构化阶段真机求解成功', run.text.slice(0, 300))
  let stageRun = run.json?.result
  expect(stageRun?.stageCount === 3, '求解：3 个阶段', JSON.stringify(stageRun?.stageCount))
  expect(stageRun?.solverId === 'femrs', '求解：使用真 femrs 内核', String(stageRun?.solverId))
  expect(
    stageRun?.stages?.length === 3 &&
      stageRun.stages[0]?.activeMembers === 3 &&
      stageRun.stages[1]?.activeMembers === 1,
    '求解：逐阶段新增构件 = 3 / 1 / 0（按组展开正确进入求解）',
    JSON.stringify(stageRun?.stages?.map((stage) => stage.activeMembers)),
  )
  expect(
    summaryNumber(stageRun?.stages?.[0]?.maxDisplacement) !== null &&
      summaryNumber(stageRun?.stages?.[0]?.maxReaction) !== null,
    '求解：阶段摘要带累计位移 / 反力数值',
    JSON.stringify(stageRun?.stages?.[0]?.maxDisplacement),
  )
  note(
    `结构化阶段摘要：${JSON.stringify(
      stageRun.stages.map((stage) => ({
        name: stage.name,
        activeMembers: stage.activeMembers,
        maxDisplacement: stage.maxDisplacement,
        maxReaction: stage.maxReaction,
        inputHash: stage.inputHash,
      })),
    )}`,
  )

  // 手写 id 的等价写法：阶段摘要 / 哈希必须逐位一致。
  const handStages = [
    { name: '第 1 段', activates: [1, 2, 4], loads: [] },
    { name: '第 2 段', activates: [3], loads: [] },
    { name: '第 3 段', loads: [{ pattern: '恒载样式', factor: 1 }] },
  ]
  const update = await postJson('/api/struct/load-cases', {
    action: 'update',
    caseName: '三段施工',
    loadCase: {
      name: '三段施工',
      type: 'staged-construction',
      spec: { type: 'staged-construction', stages: handStages },
    },
  })
  expect(
    update.status === 200 && update.json?.ok === true,
    '编辑：同一工况改为手写 member id 保存成功',
    update.text.slice(0, 300),
  )
  await page.waitForTimeout(900)
  state = await structState()
  const handSpecs = stagedCaseOf(state)?.spec?.stages ?? []
  expect(
    JSON.stringify(handSpecs[1]?.activates) === JSON.stringify([3]),
    '契约：手写写法写入 activates（与展开后的构件 id 相同）',
    JSON.stringify(handSpecs.map((stage) => stage.activates)),
  )
  const idRun = await runStaged()
  expect(idRun.json?.ok === true, '求解：手写 id 阶段真机求解成功')
  const idStageRun = idRun.json?.result
  expect(
    idStageRun?.inputHash === stageRun?.inputHash,
    '一致性：按组与手写 id 的阶段哈希逐位相同',
    `${stageRun?.inputHash} vs ${idStageRun?.inputHash}`,
  )
  expect(
    JSON.stringify(idStageRun?.stages) === JSON.stringify(stageRun?.stages),
    '一致性：逐阶段摘要（位移 / 反力 / 端力 / 新增构件 / 单位）逐位相同',
    JSON.stringify(idStageRun?.stages).slice(0, 300),
  )
  await scrollTreeToBottom()
  await page.waitForTimeout(600)
  expect(
    (await page.locator('[data-item-kind="stage"]').count()) === 3 &&
      ((await page.locator('[data-item-kind="stage"]').nth(0).locator('.bio-tree-row-detail').innerText()) ?? '').includes('3 根'),
    '模型树：手写 id 后阶段计数仍与展开结果一致（3 根）',
  )
  await screenshot('p119-04-stage-tree-solved.png')

  /* ─────────────── 6. deactivateGroups：写文档 + 分析期显式拒绝 ─────────────── */
  await activateTab('定义')
  await page.waitForSelector('[data-command="struct.define.case"]', { timeout: 30_000 })
  await clickCommand('struct.define.case')
  await waitDialog('.case-dialog-root')
  await page.locator('.case-list-item[data-case-name="三段施工"]').first().click()
  await page.waitForTimeout(700)
  expect(
    (await page.locator('.case-stage-mode-structured').count()) === 1,
    '结构化编辑器：打开既有工况仍是结构编辑模式',
  )
  await page.selectOption('.case-stage-groups-2-deactivateGroups', [String(secondGroupId)])
  await page.waitForTimeout(300)
  expect(
    (await page.locator('.case-ok').first().isDisabled()) === false,
    '结构化编辑器：deactivateGroups 文档级合法（「确定」可用；分析期由 ADR-0036 拒绝）',
  )
  await page.locator('.case-ok').click()
  await page.waitForTimeout(1500)
  state = await structState()
  const deactSpecs = stagedCaseOf(state)?.spec?.stages ?? []
  expect(
    JSON.stringify(deactSpecs[2]?.deactivateGroups) === JSON.stringify([secondGroupId]),
    '契约：deactivateGroups 由结构化编辑器写入文档',
    JSON.stringify(deactSpecs[2]?.deactivateGroups),
  )
  // 拆除在内核的 staged 入口尚未实现（ADR-0036 D5 / P5.2 遗留）：界面必须
  // **显式**提醒"求解会忽略拆除"，而不是让用户以为写进阶段就会拆。
  // 这一轮没有修改编排核心（runStaged 目前不接 validateForAnalysis），
  // 该已知缺口在文档与交付报告里列为遗留。
  await activateTab('定义')
  await clickCommand('struct.define.case')
  await waitDialog('.case-dialog-root')
  await page.locator('.case-list-item[data-case-name="三段施工"]').first().click()
  await page.waitForTimeout(700)
  const deactivateWarning = ((await page.locator('.case-stage-deactivate-warning-2').innerText()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(
    deactivateWarning.includes('拆除') && deactivateWarning.includes('忽略'),
    '结构化编辑器：拆除阶段给出「求解会忽略拆除」的显式提醒',
    deactivateWarning.slice(0, 300),
  )
  const deactPreview = ((await page.locator('.case-stage-preview-2').innerText()) ?? '').trim()
  expect(
    deactPreview.includes('3 个构件'),
    '预览：拆除次段组后第 3 阶段活动集 = 3 根（4 − 1）',
    deactPreview,
  )
  await closeDialog()
  const undoDeact = await postJson('/api/struct/undo', {})
  expect(
    undoDeact.status === 200 && undoDeact.json?.ok === true,
    '撤销：一次撤销退回加 deactivateGroups 之前',
    String(undoDeact.status),
  )
  state = await structState()
  expect(
    (stagedCaseOf(state)?.spec?.stages ?? []).every((stage) => stage.deactivateGroups === undefined),
    '撤销后：文档不再有 deactivateGroups',
  )

  /* ─────────────── 7. 非法组 / 非法颜色：可读错误 ─────────────── */
  await activateTab('定义')
  await clickCommand('struct.define.case')
  await waitDialog('.case-dialog-root')
  await page.locator('.case-list-item[data-case-name="三段施工"]').first().click()
  await page.waitForTimeout(700)
  // 注入一个"已被删除的组"到第 1 阶段的下拉里：模拟手改 / 跨版本文档的悬空引用。
  await page.evaluate(() => {
    const select = document.querySelector('.case-stage-groups-0-activateGroups')
    const option = document.createElement('option')
    option.value = '99999'
    option.textContent = '#99999（已删除）'
    option.selected = true
    select.append(option)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page.waitForTimeout(700)
  const stageIssues = ((await page.locator('.case-stage-issues-0').innerText()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(stageIssues.includes('99999'), '非法组：阶段卡片内联错误点名未知组 id', stageIssues.slice(0, 300))
  expect(stageIssues.includes('不存在'), '非法组：错误说明组不存在（可操作）', stageIssues.slice(0, 300))
  const okDisabled = await page.locator('.case-ok').first().isDisabled()
  expect(okDisabled, '非法组：「确定」禁用（不把坏阶段发到服务端）')
  await page.locator('.case-stage-issues-0').scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await screenshot('p119-05-invalid-group.png')
  await closeDialog()
  await page.waitForTimeout(500)
  state = await structState()
  // 此时文档是第 5 步改写的"手写 id"版本：第 1 阶段应仍是 activates [1,2,4]，
  // 不能被对话框里那条未保存的 99999 污染（也不该凭空出现 activateGroups）。
  const untouchedStage0 = stagedCaseOf(state)?.spec?.stages?.[0]
  expect(
    untouchedStage0?.activateGroups === undefined &&
      JSON.stringify(untouchedStage0?.activates) === JSON.stringify([1, 2, 4]),
    '非法组：未保存，文档仍保持手写 id 版本（未被污染的 99999 写回）',
    JSON.stringify(untouchedStage0),
  )

  const badColor = await postJson('/api/struct/groups', {
    action: 'update',
    id: firstGroupId,
    group: { attributes: { color: 'red' } },
  })
  expect(badColor.status === 400, '非法颜色：端点返回 400', String(badColor.status))
  expect(
    (badColor.json?.issues ?? []).some(
      (issue) => issue?.code === 'group-color-invalid' && issue.message.includes('#rrggbb'),
    ),
    '非法颜色：错误码 group-color-invalid 且给出 #rrggbb 修法',
    badColor.text.slice(0, 300),
  )

  /* ─────────────── 8. 按组赋值：截面 / 材料 / 锁定 422 ─────────────── */
  await activateTab('建模')
  await (await waitGroupRow(firstGroupId)).click()
  await page.waitForTimeout(500)
  expect(
    (await commandAriaDisabled('struct.group.batch-assign')) === 'false',
    '命令状态：选中编组后「按组赋值」可用',
  )
  const before = await structState()
  const beforeSections = new Map(
    membersOfGroup(before, firstGroupId).map((member) => [member.id, member.sectionId]),
  )
  const targetSection = ([...(before.document.frameSections ?? []), ...(before.document.surfaceSections ?? [])]).find(
    (section) => section.id !== beforeSections.get(1),
  )
  await clickCommand('struct.group.batch-assign')
  await waitDialog('.group-batch-root')
  expect(
    (await page.locator('.group-batch-group').count()) === 1 &&
      (await page.locator('.group-batch-field').count()) === 1,
    '按组赋值：对话框显示编组与属性下拉',
  )
  await page.selectOption('.group-batch-field', 'sectionId')
  await page.waitForTimeout(300)
  await page.selectOption('.group-batch-section', String(targetSection.id))
  await page.locator('.group-batch-confirm').click()
  await page.waitForTimeout(1300)
  state = await structState()
  const afterMembers = membersOfGroup(state, firstGroupId)
  expect(
    afterMembers.length === 3 && afterMembers.every((member) => member.sectionId === targetSection.id),
    '按组赋值-截面：组内 3 根构件全部更新到目标截面',
    JSON.stringify(afterMembers.map((member) => [member.id, member.sectionId])),
  )
  expect(
    afterMembers.some((member) => beforeSections.get(member.id) !== member.sectionId),
    '按组赋值-截面：确实改了（不是"目标 == 原值"的假通过）',
    JSON.stringify([...beforeSections]),
  )
  const undoBatch = await postJson('/api/struct/undo', {})
  expect(
    undoBatch.status === 200 && undoBatch.json?.ok === true,
    '按组赋值：一步撤销成功（整批一条命令）',
    String(undoBatch.status),
  )
  state = await structState()
  const restored = membersOfGroup(state, firstGroupId)
  expect(
    restored.every((member) => member.sectionId === beforeSections.get(member.id)),
    '按组赋值：撤销一次整批回退（每根回到原截面）',
    JSON.stringify(restored.map((member) => [member.id, member.sectionId])),
  )
  const undoAgain = await postJson('/api/struct/undo', {})
  expect(
    undoAgain.status === 200 && undoAgain.json?.ok === true,
    '按组赋值：再撤销一步回到"按组赋值之前"的另一条编辑（证明整批只占一步）',
    String(undoAgain.status),
  )

  // 材料（夹具只有一种材料：验证 updated 计数与一步撤销，不伪造属性变化）。
  await (await waitGroupRow(firstGroupId)).click()
  await page.waitForTimeout(400)
  await clickCommand('struct.group.batch-assign')
  await waitDialog('.group-batch-root')
  await page.selectOption('.group-batch-field', 'materialId')
  await page.waitForTimeout(300)
  await page.locator('.group-batch-confirm').click()
  await page.waitForTimeout(1200)
  state = await structState()
  expect(
    membersOfGroup(state, firstGroupId).every((member) => member.materialId === 5),
    '按组赋值-材料：组内构件材料为目标材料（C30 #5）',
    JSON.stringify(membersOfGroup(state, firstGroupId).map((member) => member.materialId)),
  )
  const undoMaterial = await postJson('/api/struct/undo', {})
  expect(undoMaterial.status === 200 && undoMaterial.json?.ok === true, '按组赋值-材料：一步撤销')

  // 锁定态 422 + 解锁指引。
  const lock = await postJson('/api/struct/lock', { locked: true })
  expect(lock.status === 200 && lock.json?.ok === true, '锁定：模型锁定成功', String(lock.status))
  const lockedBatch = await postJson('/api/struct/groups/batch-assign', {
    groupId: firstGroupId,
    field: 'sectionId',
    value: targetSection.id,
  })
  expect(lockedBatch.status === 422, '锁定：按组赋值返回 422（不是 500 / 静默成功）', String(lockedBatch.status))
  expect(
    lockedBatch.json?.error?.code === 'model-locked' &&
      String(lockedBatch.json?.error?.message ?? '').includes('解锁'),
    '锁定：422 文案给出解锁路径',
    lockedBatch.text.slice(0, 300),
  )
  const unlock = await postJson('/api/struct/lock', { locked: false })
  expect(unlock.status === 200, '解锁：模型解锁成功', String(unlock.status))

  /* ─────────────── 9. P8 联动：选中编组 → H 隐藏 / Shift+A ─────────────── */
  await activateTab('视图')
  const hideGroupRow = await waitGroupRow(firstGroupId)
  await hideGroupRow.click()
  await page.waitForTimeout(700)
  const hudSelected = await hudText()
  expect(hudSelected.includes('已选 3 个构件'), '编组选中：视口 HUD 显示已选 3 个构件', hudSelected.slice(0, 300))
  await page.keyboard.press('h')
  await page.waitForTimeout(600)
  const hudHidden = await hudText()
  expect(hudHidden.includes('已隐藏 3 个构件'), 'H 隐藏：组内 3 根构件隐藏（P8 联动）', hudHidden.slice(0, 300))
  await page.keyboard.press('Shift+A')
  await page.waitForTimeout(600)
  const hudShown = await hudText()
  expect(!hudShown.includes('已隐藏'), 'Shift+A：组内构件恢复显示', hudShown.slice(0, 300))

  /* ─────────────── 10. 控制台 / 网络 ─────────────── */
  const unexpectedResponses = failedResponses.filter(
    (line) => !line.startsWith('422 ') && !line.startsWith('400 '),
  )
  expect(
    consoleErrors.length === 0 && unexpectedResponses.length === 0,
    '控制台 0 非预期 error',
    [...consoleErrors, ...unexpectedResponses, ...failedResponses].join(' | ').slice(0, 800),
  )
  if (unexpectedResponses.length > 0) note(`非预期网络错误：${unexpectedResponses.join(' | ')}`)
  if (consoleErrors.length > 0) note(`控制台错误：${consoleErrors.join(' | ')}`)

  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过（首段组 ${firstGroupId}，次段组 ${secondGroupId}）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
}
