/**
 * P7.2 按组分步施工真机验收（ADR-0036）。
 *
 * 一个真实浏览器 + 真实演示服务 + 真实 femrs 内核，覆盖任务书第 5 节：
 *
 *   ① 用界面建两个**显式编组**（首段组 = 两柱 + 第一根梁、次段组 = 第二根梁），组行计数 3 / 1；
 *   ② 在工况对话框里新建 `staged-construction`，阶段 JSON 用
 *      `activateGroups`；对话框显示「可用显式编组（id · 名称 · 成员数）」；
 *   ③ 保存后文档里**只有组 id**（不存展开结果），模型树的阶段行计数来自
 *      `stages.js` 的展开结果（2 + 2 根）；
 *   ④ 调 `struct.run_staged` 真机求解成功；把同一工况改成手写 `activates`
 *      再解，阶段摘要 / 阶段哈希逐位一致（打印数值）；
 *   ⑤ 非法用例：对话框里未知组给出可读错误、保存按钮禁用；壳组在
 *      `/api/struct/document/validate` 里给出 `stage-group-non-2node` 与
 *      "只支持 2 结点单元 / P5.2 / 一次成型"的替代方案；
 *   ⑥ 控制台 0 非预期 error。
 *
 * 端口 5199（可用 BIO_P116_PORT 覆盖；占用则往后顺延），数据目录
 * `/tmp/p116-data`、工作区 `/tmp/p116-workspace`；脚本自起服务、自清理，
 * 不碰仓库里的任何状态。运行前先 `pnpm run build`。
 *
 * 截图：p116-01-groups.png / p116-02-stage-dialog.png /
 *       p116-03-stage-tree.png / p116-04-hand-written.png /
 *       p116-05-invalid-group.png
 * 日志：p116-verify-log.txt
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
const DATA_DIR = '/tmp/p116-data'
const WORKSPACE_DIR = '/tmp/p116-workspace'
const LOG_PATH = resolve(HERE, 'p116-verify-log.txt')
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
  const requested = Number(process.env.BIO_P116_PORT ?? 5199)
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

function groupMembersOf(state, id) {
  const members = Array.isArray(state?.document?.members) ? state.document.members : []
  return members.filter(
    (member) => Array.isArray(member?.groupIds) && member.groupIds.includes(id),
  )
}

function stagedCaseOf(state) {
  const cases = Array.isArray(state?.document?.loadCases) ? state.document.loadCases : []
  return cases.find((loadCase) => loadCase?.type === 'staged-construction')
}

/**
 * `struct.run_staged`（真机）：工具输出是**阶段摘要**（累计最大位移 / 反力 /
 * 端力 + 阶段哈希），正好用来做"两种阶段写法结果一致"的数值对拍。
 */
async function runStaged() {
  const response = await postJson('/api/tools/call', {
    name: 'struct.run_staged',
    arguments: {},
  })
  if (response.json?.ok !== true) {
    throw new Error(
      `struct.run_staged 失败（HTTP ${response.status}）：${response.text.slice(0, 1200)}`,
    )
  }
  return response.json.result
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
  expect(
    (fixture.groups ?? []).length === 0,
    '夹具：文档初始没有编组（干净起点）',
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

  /** 用产品自己的跨包选择通道一次选中多根（与 P113 / P115 同一通道）。 */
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

  /** 模型树是虚拟列表：阶段组在底部，先滚到底才能让阶段行进入渲染窗口。 */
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

  /* ─────────────── 1. 打开工作台 ─────────────── */
  await openWorkspace()
  expect(true, '页面加载：门式刚架进入工作台（树 / 画布就绪）')
  await activateTab('建模')
  await page.waitForSelector('[data-command="struct.group.create"]', { timeout: 30_000 })

  /* ─────────────── 2. 建两个显式编组 ─────────────── */
  await selectMembers([1, 2, 4])
  expect(
    (await commandAriaDisabled('struct.group.create')) === 'false',
    '命令状态：选中首段 3 根构件后「新建编组」可用',
  )
  await clickCommand('struct.group.create')
  await waitDialog('.group-dialog-root')
  await page.locator('[data-action="group-create-confirm"]').click()
  await page.waitForTimeout(1200)

  let state = await structState()
  const firstGroup = explicitGroupsOf(state)[0]
  expect(typeof firstGroup?.id === 'number', '服务端：首段组建好并拿到数字 id', String(firstGroup?.id))
  expect(
    firstGroup?.membership === 'explicit',
    '契约：首段组 membership=explicit',
    JSON.stringify(firstGroup),
  )
  const firstGroupId = firstGroup.id
  expect(
    groupMembersOf(state, firstGroupId).length === 3,
    '成员关系：首段组含 3 根构件（构件侧 groupIds 单一真相源）',
    JSON.stringify(groupMembersOf(state, firstGroupId).map((member) => member.id)),
  )
  await renameGroup(firstGroupId, '首段组')
  expect(
    groupByIdOf(await structState(), firstGroupId)?.name === '首段组',
    '重命名：首段组名称写入文档',
  )

  await selectMembers([3])
  await clickCommand('struct.group.create')
  await waitDialog('.group-dialog-root')
  await page.locator('[data-action="group-create-confirm"]').click()
  await page.waitForTimeout(1200)
  state = await structState()
  const secondGroup = explicitGroupsOf(state).find((group) => group.id !== firstGroupId)
  expect(typeof secondGroup?.id === 'number', '服务端：次段组建好并拿到数字 id', String(secondGroup?.id))
  const secondGroupId = secondGroup.id
  expect(
    groupMembersOf(state, secondGroupId).length === 1,
    '成员关系：次段组含 1 根构件',
    JSON.stringify(groupMembersOf(state, secondGroupId).map((member) => member.id)),
  )
  await renameGroup(secondGroupId, '次段组')
  state = await structState()
  expect(
    groupByIdOf(state, secondGroupId)?.name === '次段组',
    '重命名：次段组名称写入文档',
  )
  expect(explicitGroupsOf(state).length === 2, '服务端：文档里恰好 2 个显式编组')
  const firstRowText = ((await (await waitGroupRow(firstGroupId)).textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  const secondRowText = ((await (await waitGroupRow(secondGroupId)).textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(firstRowText.includes('首段组') && firstRowText.includes('3 个成员'), '模型树：首段组行 3 根', firstRowText)
  expect(secondRowText.includes('次段组') && secondRowText.includes('1 个成员'), '模型树：次段组行 1 根', secondRowText)
  await screenshot('p116-01-groups.png')

  /* ─────────────── 3. 界面建 staged 工况（按组阶段） ─────────────── */
  await activateTab('定义')
  await page.waitForSelector('[data-command="struct.define.case"]', { timeout: 30_000 })
  expect(
    (await page.locator('[data-command="struct.define.case"]').count()) === 1,
    '功能区：工况定义命令存在（施工阶段从这里建）',
  )
  await clickCommand('struct.define.case')
  await waitDialog('.case-dialog-root')
  await page.locator('.case-name').fill('按组施工')
  await page.locator('.case-type').selectOption('staged-construction')
  // P7.3 起阶段默认是**结构化编辑器**；本脚本验证的是 JSON 高级模式（按组写
  // activateGroups 的文本入口），先切到 JSON 模式再填。
  await page.locator('.case-stage-mode-json').click()
  await page.waitForSelector('.case-param-spec-stagesText', { timeout: 15_000 })
  await page.waitForTimeout(300)

  const groupsNoteText = ((await page.locator('.case-param-stage-groups').textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(
    groupsNoteText.includes(String(firstGroupId)) &&
      groupsNoteText.includes('首段组') &&
      groupsNoteText.includes('3 根'),
    '工况对话框：显示可用显式编组（首段组 id · 名称 · 3 根）',
    groupsNoteText,
  )
  expect(
    groupsNoteText.includes(String(secondGroupId)) &&
      groupsNoteText.includes('次段组') &&
      groupsNoteText.includes('1 根'),
    '工况对话框：显示可用显式编组（次段组 id · 名称 · 1 根）',
    groupsNoteText,
  )
  const paramsNoteText = ((await page.locator('.case-params-note').textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(
    paramsNoteText.includes('activateGroups') && paramsNoteText.includes('deactivateGroups'),
    '工况对话框：帮助文案说明 activateGroups / deactivateGroups 两个新字段',
    paramsNoteText.slice(0, 240),
  )

  const groupStagesJson = JSON.stringify(
    [
      {
        name: '阶段 1 · 首段',
        activateGroups: [firstGroupId],
        loads: [{ pattern: '风载样式', factor: 1 }],
      },
      {
        name: '阶段 2 · 次段',
        activateGroups: [secondGroupId],
        loads: [{ pattern: '恒载样式', factor: 1 }],
      },
    ],
    null,
    2,
  )
  await page.locator('.case-param-spec-stagesText').fill(groupStagesJson)
  await page.waitForTimeout(400)
  await screenshot('p116-02-stage-dialog.png')
  await page.locator('.case-ok').click()
  await page.waitForTimeout(1600)
  state = await structState()
  const stagedCase = stagedCaseOf(state)
  expect(stagedCase?.name === '按组施工', '服务端：staged-construction 工况已保存', JSON.stringify(stagedCase?.name))
  const groupStageSpecs = stagedCase?.spec?.stages ?? []
  expect(
    groupStageSpecs.length === 2 &&
      JSON.stringify(groupStageSpecs[0]?.activateGroups) === JSON.stringify([firstGroupId]) &&
      JSON.stringify(groupStageSpecs[1]?.activateGroups) === JSON.stringify([secondGroupId]),
    '契约：阶段 JSON 按组写入（activateGroups = 首段组 / 次段组 id）',
    JSON.stringify(groupStageSpecs.map((stage) => stage.activateGroups)),
  )
  expect(
    groupStageSpecs.every((stage) => stage.activates === undefined),
    '契约：文档里不存展开结果（阶段只有组 id，没有 activates 镜像）',
    JSON.stringify(groupStageSpecs),
  )

  /* ─────────────── 4. 模型树阶段行计数（来自展开结果） ─────────────── */
  await scrollTreeToBottom()
  // P7.7：施工阶段也默认折叠；滚到底后点组头展开（动态组同样走「全部展开」规则）。
  await ensureGroupExpanded('stages')
  await page.waitForSelector('[data-item-kind="stage"]', { timeout: 30_000 })
  await page.waitForTimeout(600)
  const stageRows = page.locator('[data-item-kind="stage"]')
  expect((await stageRows.count()) === 2, '模型树：阶段行 2 条', String(await stageRows.count()))
  const stagesHeaderText = ((await page
    .locator('[data-group-header="stages"]')
    .first()
    .textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(stagesHeaderText.includes('2 个阶段'), '模型树：施工阶段组计数 2 个阶段', stagesHeaderText)
  const stageOneDetail = ((await stageRows.nth(0).locator('.bio-tree-row-detail').textContent()) ?? '').trim()
  const stageTwoDetail = ((await stageRows.nth(1).locator('.bio-tree-row-detail').textContent()) ?? '').trim()
  expect(stageOneDetail.includes('3 根新增构件'), '模型树：阶段 1 计数 = 组展开后的 3 根', stageOneDetail)
  expect(stageTwoDetail.includes('1 根新增构件'), '模型树：阶段 2 计数 = 组展开后的 1 根', stageTwoDetail)
  await screenshot('p116-03-stage-tree.png')

  /* ─────────────── 5. 真机求解：按组阶段 ─────────────── */
  const tools = await getJson('/api/tools')
  expect(
    Array.isArray(tools?.tools) && tools.tools.some((tool) => tool?.name === 'struct.run_staged'),
    '服务：struct.run_staged 工具可用',
  )
  const groupRun = await runStaged()
  expect(groupRun?.stageCount === 2, '求解：按组阶段真机求解成功，2 个阶段', JSON.stringify(groupRun?.stageCount))
  expect(groupRun?.solverId === 'femrs', '求解：使用真 femrs 内核', String(groupRun?.solverId))
  expect(groupRun?.stale === false, '求解：阶段结果未过期', String(groupRun?.stale))
  expect(
    groupRun?.stages?.length === 2 &&
      groupRun.stages[0]?.activeMembers === 3 &&
      groupRun.stages[1]?.activeMembers === 1,
    '求解：逐阶段新增构件 = 3 / 1（组展开正确进入求解）',
    JSON.stringify(groupRun?.stages?.map((stage) => stage.activeMembers)),
  )
  const groupStageOne = groupRun?.stages?.[0]
  expect(
    summaryNumber(groupStageOne?.maxDisplacement) !== null &&
      summaryNumber(groupStageOne?.maxReaction) !== null,
    '求解：阶段摘要带累计位移 / 反力数值',
    JSON.stringify({
      maxDisplacement: groupStageOne?.maxDisplacement,
      maxReaction: groupStageOne?.maxReaction,
    }).slice(0, 400),
  )
  note(
    `按组阶段摘要：${JSON.stringify(
      groupRun.stages.map((stage) => ({
        name: stage.name,
        activeMembers: stage.activeMembers,
        activeElementCount: stage.activeElementCount,
        maxDisplacement: stage.maxDisplacement,
        maxReaction: stage.maxReaction,
        maxBendingMoment: stage.maxBendingMoment,
        maxAxialForce: stage.maxAxialForce,
        inputHash: stage.inputHash,
      })),
    )}`,
  )

  /* ─────────────── 6. 改成手写 member id 再解，结果一致 ─────────────── */
  const handStages = [
    { name: '阶段 1 · 首段', activates: [1, 2, 4], loads: [{ pattern: '风载样式', factor: 1 }] },
    { name: '阶段 2 · 次段', activates: [3], loads: [{ pattern: '恒载样式', factor: 1 }] },
  ]
  const update = await postJson('/api/struct/load-cases', {
    action: 'update',
    caseName: '按组施工',
    loadCase: {
      name: '按组施工',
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
    handSpecs.length === 2 &&
      JSON.stringify(handSpecs[0]?.activates) === JSON.stringify([1, 2, 4]) &&
      JSON.stringify(handSpecs[1]?.activates) === JSON.stringify([3]),
    '契约：手写写法写入 activates（与展开后的构件 id 相同）',
    JSON.stringify(handSpecs.map((stage) => stage.activates)),
  )
  const idRun = await runStaged()
  expect(idRun?.stageCount === 2, '求解：手写 id 阶段真机求解成功，2 个阶段', String(idRun?.stageCount))
  expect(
    idRun?.inputHash === groupRun?.inputHash,
    '一致性：按组与手写 id 的阶段哈希逐位相同',
    `${groupRun?.inputHash} vs ${idRun?.inputHash}`,
  )
  expect(
    JSON.stringify(idRun?.stages) === JSON.stringify(groupRun?.stages),
    '一致性：逐阶段摘要（位移 / 反力 / 端力 / 新增构件 / 单位）逐位相同',
    JSON.stringify(idRun?.stages).slice(0, 400),
  )
  for (const [index, left] of (groupRun.stages ?? []).entries()) {
    const right = idRun.stages?.[index]
    const leftNumbers = [
      summaryNumber(left.maxDisplacement),
      summaryNumber(left.maxReaction),
      summaryNumber(left.maxBendingMoment),
      summaryNumber(left.maxAxialForce),
    ]
    const rightNumbers = [
      summaryNumber(right?.maxDisplacement),
      summaryNumber(right?.maxReaction),
      summaryNumber(right?.maxBendingMoment),
      summaryNumber(right?.maxAxialForce),
    ]
    expect(
      JSON.stringify(leftNumbers) === JSON.stringify(rightNumbers),
      `一致性：第 ${index + 1} 阶段位移 / 反力 / 端力数值相同`,
      `${JSON.stringify(leftNumbers)} vs ${JSON.stringify(rightNumbers)}`,
    )
    note(
      `第 ${index + 1} 阶段数值：|δ|max=${String(leftNumbers[0])}，|R|max=${String(leftNumbers[1])}，` +
        `|M|max=${String(leftNumbers[2])}，|N|max=${String(leftNumbers[3])}`,
    )
  }

  // 手写后模型树阶段行仍是 2 条、计数仍来自 stages.js 的展开。
  await scrollTreeToBottom()
  await page.waitForTimeout(600)
  expect((await page.locator('[data-item-kind="stage"]').count()) === 2, '模型树：改写后阶段行仍为 2 条')
  const handStageOneDetail = ((await page
    .locator('[data-item-kind="stage"]')
    .nth(0)
    .locator('.bio-tree-row-detail')
    .textContent()) ?? '').trim()
  expect(handStageOneDetail.includes('3 根新增构件'), '模型树：手写阶段 1 计数仍为 3 根', handStageOneDetail)
  await screenshot('p116-04-hand-written.png')

  /* ─────────────── 7. 非法用例：对话框未知组 ─────────────── */
  await activateTab('定义')
  await clickCommand('struct.define.case')
  await waitDialog('.case-dialog-root')
  await page.locator('.case-list-item[data-case-name="按组施工"]').first().click()
  await page.waitForTimeout(600)
  await page.locator('.case-stage-mode-json').click()
  await page.waitForSelector('.case-param-spec-stagesText', { timeout: 15_000 })
  const invalidJson = JSON.stringify(
    [
      {
        name: '阶段 1 · 首段',
        activateGroups: [99999],
        loads: [{ pattern: '风载样式', factor: 1 }],
      },
    ],
    null,
    2,
  )
  await page.locator('.case-param-spec-stagesText').fill(invalidJson)
  await page.waitForTimeout(500)
  const dialogError = ((await page.locator('.case-error').last().textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(dialogError.includes('99999'), '非法组：对话框错误点名未知组 id', dialogError)
  expect(dialogError.includes('不存在'), '非法组：对话框错误说明组不存在', dialogError)
  const okDisabled = await page.locator('.case-ok').last().isDisabled()
  expect(okDisabled, '非法组：「确定」按钮禁用（不把坏 JSON 发到服务端）')
  // 错误行在对话框表单的滚动区里：滚到它再截图，否则截图里看不到这条可读错误。
  await page.locator('.case-error').last().scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await screenshot('p116-05-invalid-group.png')
  await closeDialog()
  await page.waitForTimeout(500)
  state = await structState()
  expect(
    (stagedCaseOf(state)?.spec?.stages ?? []).every((stage) => stage.activateGroups === undefined),
    '非法组：未保存，文档仍是手写 id 写法',
  )

  /* ─────────────── 8. 非法用例：壳组 fail-closed ─────────────── */
  const plate = buildWorkspace('plate').document
  const surface = (plate.members ?? []).find((member) => member.kind === 'surface')
  expect(surface !== undefined, '壳组夹具：plate 工作区有面构件')
  const shellGroupId = 9001
  const maxId = Math.max(
    ...(plate.members ?? []).map((member) => (typeof member.id === 'number' ? member.id : 0)),
    ...(plate.sections ?? []).map((section) => (typeof section.id === 'number' ? section.id : 0)),
    ...(plate.materials ?? []).map((material) => (typeof material.id === 'number' ? material.id : 0)),
  )
  const shellDocument = {
    ...plate,
    nextId: Math.max(maxId + 100, 10_000),
    groups: [
      ...(plate.groups ?? []),
      { id: shellGroupId, kind: 'group', name: '板组', membership: 'explicit', attributes: {} },
    ],
    members: (plate.members ?? []).map((member) =>
      member.id === surface.id ? { ...member, groupIds: [shellGroupId] } : member,
    ),
    loadCases: [
      ...(plate.loadCases ?? []),
      {
        name: '壳组施工',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [{ name: '第 1 段', activateGroups: [shellGroupId] }],
        },
      },
    ],
  }
  const shellValidate = await postJson('/api/struct/document/validate', { document: shellDocument })
  const shellIssues = Array.isArray(shellValidate.json?.issues) ? shellValidate.json.issues : []
  const shellIssue = shellIssues.find((issue) => issue?.code === 'stage-group-non-2node')
  expect(shellValidate.status === 200, '壳组：校验端点返回 200（读问题清单，不是崩溃）', String(shellValidate.status))
  expect(shellIssue !== undefined, '壳组：报 stage-group-non-2node', JSON.stringify(shellIssues.map((issue) => issue.code)))
  expect(
    typeof shellIssue?.message === 'string' && shellIssue.message.includes('板组'),
    '壳组：文案点名编组「板组」',
    String(shellIssue?.message).slice(0, 240),
  )
  expect(
    typeof shellIssue?.message === 'string' &&
      shellIssue.message.includes('2 结点单元') &&
      shellIssue.message.includes('P5.2') &&
      shellIssue.message.includes('一次成型'),
    '壳组：文案说明只支持 2 结点单元 + 替代方案（P5.2 / 一次成型）',
    String(shellIssue?.message).slice(0, 320),
  )

  /* ─────────────── 9. 控制台 / 网络 ─────────────── */
  const unexpectedResponses = failedResponses.filter((line) => !line.startsWith('422 '))
  expect(
    consoleErrors.length === 0 && unexpectedResponses.length === 0,
    '控制台 0 非预期 error',
    [...consoleErrors, ...unexpectedResponses, ...failedResponses].join(' | ').slice(0, 800),
  )

  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过（首段组 ${firstGroupId}，次段组 ${secondGroupId}）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
}
