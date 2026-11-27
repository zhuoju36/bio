/**
 * P7.1 通用编组真机验收：契约/存储/服务端/UI 全链路（ADR-0035）。
 *
 * 一个真实浏览器 + 真实演示服务，覆盖任务书第 5 节的验收点：
 *
 *   ① 选中 3 根构件 →「新建编组」→ 默认名「编组 1」→ 文档写入
 *      `membership:'explicit'` 与 3 个 `members[].groupIds`；
 *   ② 模型树「编组」行出现，成员数 = 3；
 *   ③ 点编组行 → 选中该组 + 构件表过滤到 3 行 + 属性面板显示
 *      名称 / 成员数 / 成员类型分布（框架 3 / 面 0 / 体块 0）；
 *   ④ 重命名 → 树行与属性面板同步；移除 1 根 → 计数 2；删除组 → 构件保留
 *      （4 根仍在）、组消失；撤销恢复组与 2 个成员关系；
 *   ⑤ 锁定 → `POST /api/struct/groups` 返回 422 + 解锁指引；图标命令禁用；
 *      刷新页面后组与成员数（2）仍在（服务端持久化）；
 *   ⑥ 刷新后点编组行 → 选中 2 个成员 → 按 H 隐藏、Shift+A 显示全部
 *      （复用 P113 的视图隐藏能力，证明"组内构件被选中后"联动）。
 *
 * 端口 5198（可用 BIO_P115_PORT 覆盖；占用则往后顺延），数据目录
 * `/tmp/p115-data`、工作区 `/tmp/p115-workspace`；脚本自起服务、自清理，
 * 不碰仓库里的任何状态。运行前先 `pnpm run build`。
 *
 * 截图：p115-01-create-dialog.png / p115-02-tree-count.png /
 *       p115-03-filter-properties.png / p115-04-rename-remove.png /
 *       p115-05-hidden-locked.png
 * 日志：p115-verify-log.txt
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
const DATA_DIR = '/tmp/p115-data'
const WORKSPACE_DIR = '/tmp/p115-workspace'
const LOG_PATH = resolve(HERE, 'p115-verify-log.txt')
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
  const requested = Number(process.env.BIO_P115_PORT ?? 5198)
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

/** `/api/struct/state` 的文档 + 锁 + 历史（验收读的唯一快照口径）。 */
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

let browser = null
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  /* ─────────────── 0. 夹具：门式刚架 4 构件（无编组） ─────────────── */
  const fixture = buildWorkspace(WORKSPACE).document
  expect(
    Array.isArray(fixture.members) && fixture.members.length === 4,
    '夹具：门式刚架 4 根构件',
    `members=${fixture.members?.length}`,
  )
  expect(
    (fixture.groups ?? []).length === 0,
    '夹具：文档初始没有编组（干净起点）',
    JSON.stringify(fixture.groups ?? []),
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
        const headers = document.querySelectorAll('[data-group-header]')
        const hud = document.querySelector('.bio-viewport-hud')
        return headers.length > 0 && hud !== null && !hud.textContent.includes('正在加载模型')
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
    // 编组行在「编组」组里：本文件按 id 点组行（改名 / 加成员 / 删成员）。
    await ensureGroupExpanded('groups')
  }

  async function activateTab(label) {
    await page.locator('[role="tab"]', { hasText: label }).first().click()
    await page.waitForTimeout(300)
  }

  async function clickCommand(command) {
    await page.locator(`[data-command="${command}"]`).first().click({ force: true })
    await page.waitForTimeout(300)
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

  async function propertyRows() {
    return page.locator('.bio-properties .bio-ui-form-row').evaluateAll((rows) =>
      rows.map((row) => ({
        label: (row.querySelector('.bio-ui-form-row-label')?.textContent ?? '').replace(/\*/g, '').trim(),
        value: row.querySelector('.bio-properties-value')?.textContent ?? '',
      })),
    )
  }

  async function propertyValue(label) {
    const rows = await propertyRows()
    return rows.find((row) => row.label === label)?.value ?? ''
  }

  const hudText = async () => (await page.locator('.bio-viewport-hud').first().innerText()).trim()

  /** 用产品自己的跨包选择通道一次选中多根（与 P113 同一通道）。 */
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

  async function memberTableRows() {
    return page.locator('tr[data-row-kind="member"]').count()
  }

  /* ─────────────── 1. 打开工作台 + 前置命令状态 ─────────────── */
  await openWorkspace()
  expect(true, '页面加载：门式刚架进入工作台（树 / 画布就绪）')
  await activateTab('建模')
  await page.waitForSelector('[data-command="struct.group.create"]', { timeout: 30_000 })
  expect(
    (await page.locator('[data-command="struct.group.create"]').count()) === 1,
    '功能区：出现「新建编组」命令（骨架占位已由真命令取代）',
  )
  expect(
    (await commandAriaDisabled('struct.group.rename')) === 'true',
    '命令状态：未选中编组时「重命名编组」禁用',
    String(await commandAriaDisabled('struct.group.rename')),
  )
  expect(
    (await commandAriaDisabled('struct.group.delete')) === 'true',
    '命令状态：未选中编组时「删除编组」禁用',
  )
  expect(
    (await commandAriaDisabled('struct.group.assign')) === 'true',
    '命令状态：未选中构件时「加入编组」禁用',
  )
  expect(
    (await commandAriaDisabled('struct.group.unassign')) === 'true',
    '命令状态：选中构件但不在任何组时「从编组移除」禁用',
  )

  /* ─────────────── 2. 建组：选中 3 根 → 新建编组 ─────────────── */
  await selectMembers([1, 2, 3])
  expect(
    (await commandAriaDisabled('struct.group.create')) === 'false',
    '命令状态：选中 3 根构件后「新建编组」可用',
  )
  await clickCommand('struct.group.create')
  const createDialog = await waitDialog('.group-dialog-root')
  expect(
    (await page.locator('.group-dialog-name').count()) === 1,
    '新建编组对话框：有名称输入框',
  )
  const defaultName = await page.locator('.group-dialog-name').inputValue()
  expect(defaultName === '编组 1', '新建编组对话框：默认名「编组 1」', defaultName)
  const createLead = ((await createDialog.textContent()) ?? '').replace(/\s+/g, ' ')
  expect(createLead.includes('3 个构件'), '新建编组对话框：说明将从当前选中的 3 个构件建组', createLead.slice(0, 160))
  await screenshot('p115-01-create-dialog.png')
  await page.locator('[data-action="group-create-confirm"]').click()
  await page.waitForTimeout(1200)

  const afterCreate = await structState()
  const groupsAfterCreate = explicitGroupsOf(afterCreate)
  expect(groupsAfterCreate.length === 1, '服务端：文档里出现 1 个显式编组', JSON.stringify(groupsAfterCreate))
  const groupId = groupsAfterCreate[0]?.id
  expect(typeof groupId === 'number', '服务端：新编组拿到数字 id', String(groupId))
  const groupAfterCreate = groupByIdOf(afterCreate, groupId)
  expect(
    groupAfterCreate?.membership === 'explicit',
    '契约：新编组写入 membership=explicit',
    JSON.stringify(groupAfterCreate),
  )
  expect(
    groupAfterCreate?.name === '编组 1',
    '契约：新编组写入默认名「编组 1」',
    String(groupAfterCreate?.name),
  )
  expect(
    groupMembersOf(afterCreate, groupId).length === 3,
    '成员关系：3 根构件的 groupIds 都写了这个组（单一真相源）',
    JSON.stringify(groupMembersOf(afterCreate, groupId).map((member) => member.id)),
  )
  expect(
    (afterCreate.document?.members ?? []).length === 4,
    '成员关系：文档仍是 4 根构件（建组不增删构件）',
  )

  const row = await waitGroupRow(groupId)
  const rowText = ((await row.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  expect(rowText.includes('编组 1'), '模型树「编组」组出现新行', rowText)
  expect(rowText.includes('3 个成员'), '模型树：编组行成员数为 3', rowText)
  await screenshot('p115-02-tree-count.png')

  /* ─────────────── 3. 点击编组 → 过滤 + 属性面板 ─────────────── */
  await row.click()
  await page.waitForTimeout(800)
  const filterBar = page.locator('[data-group-filter]').first()
  expect((await filterBar.count()) === 1, '构件表：点击编组行触发按编组过滤')
  const filterText = ((await filterBar.textContent()) ?? '').replace(/\s+/g, ' ')
  expect(filterText.includes('编组 1'), '过滤条：显示编组名', filterText)
  expect(filterText.includes('3'), '过滤条：显示过滤后 3 根', filterText)
  expect((await memberTableRows()) === 3, '构件表：过滤到该组 3 个成员', String(await memberTableRows()))

  expect((await propertyValue('名称')) === '编组 1', '属性面板：名称为「编组 1」', await propertyValue('名称'))
  expect((await propertyValue('成员数')) === '3', '属性面板：成员数 = 3', await propertyValue('成员数'))
  const kindsText = await propertyValue('成员类型分布')
  expect(
    kindsText.includes('框架 3') && kindsText.includes('面 0') && kindsText.includes('体块 0'),
    '属性面板：成员类型分布 = 框架 3 / 面 0 / 体块 0',
    kindsText,
  )
  expect(
    (await propertyValue('类型')).includes('通用编组'),
    '属性面板：类型说明这是通用编组（显式成员）',
    await propertyValue('类型'),
  )
  expect(
    (await propertyValue('标高')) === '' && (await propertyValue('层高')) === '',
    '属性面板：不出现楼层字段（通用层零语义）',
  )
  expect(
    (await commandAriaDisabled('struct.group.rename')) === 'false',
    '命令状态：选中编组后「重命名编组」可用',
  )
  await screenshot('p115-03-filter-properties.png')

  /* ─────────────── 4. 重命名 → 移除 1 根 → 删除 → 撤销 ─────────────── */
  await clickCommand('struct.group.rename')
  const renameDialog = await waitDialog('.group-dialog-root')
  const renameInput = page.locator('.group-dialog-name')
  expect((await renameInput.inputValue()) === '编组 1', '重命名对话框：回填当前名称')
  await renameInput.fill('屋面管理组')
  await page.locator('[data-action="group-rename-confirm"]').click()
  await page.waitForTimeout(1200)
  const afterRename = await structState()
  expect(
    groupByIdOf(afterRename, groupId)?.name === '屋面管理组',
    '重命名：文档写入新名称',
    String(groupByIdOf(afterRename, groupId)?.name),
  )
  const renamedRowText = ((await (await waitGroupRow(groupId)).textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(renamedRowText.includes('屋面管理组'), '重命名：模型树行同步', renamedRowText)
  expect(renameDialog !== null, '重命名对话框：已打开并提交')

  // 只选 1 根再从组里移除：选中集合决定 unassign 的目标。
  await selectMembers([1])
  await page.waitForTimeout(300)
  expect(
    (await commandAriaDisabled('struct.group.unassign')) === 'false',
    '命令状态：选中组内构件后「从编组移除」可用',
  )
  await clickCommand('struct.group.unassign')
  await waitDialog('.group-dialog-root')
  const unassignSelect = page.locator('.group-dialog-select')
  expect((await unassignSelect.count()) === 1, '移除对话框：可选择目标编组')
  expect(
    (await unassignSelect.locator('option').allTextContents()).some((text) => text.includes('屋面管理组')),
    '移除对话框：只列包含选中构件的编组',
  )
  await page.locator('[data-action="group-unassign-confirm"]').click()
  await page.waitForTimeout(1200)
  const afterUnassign = await structState()
  expect(
    groupMembersOf(afterUnassign, groupId).length === 2,
    '移除成员：组内剩 2 根',
    String(groupMembersOf(afterUnassign, groupId).length),
  )
  expect(
    (afterUnassign.document?.members ?? []).length === 4,
    '移除成员：构件本身保留（仍 4 根）',
  )
  const countTwoText = ((await (await waitGroupRow(groupId)).textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  expect(countTwoText.includes('2 个成员'), '模型树：成员数同步为 2', countTwoText)
  await screenshot('p115-04-rename-remove.png')

  // 删除：成员保留、只解除关联；默认按钮是「取消」（不会误删）。
  await (await waitGroupRow(groupId)).click()
  await page.waitForTimeout(500)
  await clickCommand('struct.group.delete')
  const deleteDialog = await waitDialog('.group-dialog-root')
  const deleteLead = ((await deleteDialog.textContent()) ?? '').replace(/\s+/g, ' ')
  expect(deleteLead.includes('构件会保留') || deleteLead.includes('只解除'), '删除对话框：说明成员保留、仅解除关联', deleteLead.slice(0, 200))
  expect(deleteLead.includes('2 个构件'), '删除对话框：写明将解除 2 个成员', deleteLead.slice(0, 200))
  await page.locator('[data-action="group-delete-confirm"]').click()
  await page.waitForTimeout(1200)
  const afterDelete = await structState()
  expect(explicitGroupsOf(afterDelete).length === 0, '删除组：文档里没有显式编组')
  expect(
    (afterDelete.document?.members ?? []).length === 4,
    '删除组：4 根构件全部保留',
    String((afterDelete.document?.members ?? []).length),
  )
  expect(
    afterDelete.document?.members?.every(
      (member) => !Array.isArray(member.groupIds) || !member.groupIds.includes(groupId),
    ) === true,
    '删除组：成员的悬空 groupIds 已在同一条命令里清掉',
  )
  expect(
    (await page.locator('.bio-slot-left [data-item-kind="group"]').count()) === 0,
    '删除组：模型树不再显示该编组行',
  )

  await activateTab('建模')
  expect(
    (await commandAriaDisabled('struct.edit.undo')) === 'false',
    '撤销：删除组后「撤销」可用（单步历史）',
  )
  await clickCommand('struct.edit.undo')
  await page.waitForTimeout(1400)
  const afterUndo = await structState()
  expect(explicitGroupsOf(afterUndo).length === 1, '撤销：编组恢复')
  expect(
    groupByIdOf(afterUndo, groupId)?.name === '屋面管理组',
    '撤销：名称恢复到删除前',
    String(groupByIdOf(afterUndo, groupId)?.name),
  )
  expect(
    groupMembersOf(afterUndo, groupId).length === 2,
    '撤销：成员关系恢复到删除前（2 根，而不是 3 根）',
    String(groupMembersOf(afterUndo, groupId).length),
  )

  /* ─────────────── 5. 锁定：422 + 解锁指引 + 命令禁用 ─────────────── */
  await activateTab('建模')
  const lockBefore = await structState()
  if (lockBefore.locked !== true) {
    await clickCommand('struct.model.toggle-lock')
    await page.waitForTimeout(800)
    // 有结果时解锁/锁定会先弹确认；本夹具未求解，不应有结果，但兜底确认。
    const confirm = page.locator('.bio-unlock-confirm').last()
    if ((await confirm.count()) > 0) {
      await confirm.click({ force: true })
      await page.waitForTimeout(800)
    }
  }
  const lockedState = await structState()
  expect(lockedState.locked === true, '锁定：模型处于锁定态', String(lockedState.locked))
  expect(
    (await commandAriaDisabled('struct.group.create')) === 'true',
    '锁定：编组命令禁用',
  )
  const lockedTitle = await page
    .locator('[data-command="struct.group.create"]')
    .first()
    .getAttribute('title')
  expect(
    (lockedTitle ?? '').includes('解锁'),
    '锁定：命令 tooltip 说明解锁路径',
    lockedTitle ?? '',
  )
  const lockedGroupPost = await postJson('/api/struct/groups', {
    action: 'update',
    id: groupId,
    group: { name: '锁定态改名' },
  })
  expect(
    lockedGroupPost.status === 422,
    '锁定：POST /api/struct/groups 返回 422',
    String(lockedGroupPost.status),
  )
  expect(
    lockedGroupPost.json?.error?.code === 'model-locked',
    '锁定：错误码 model-locked',
    JSON.stringify(lockedGroupPost.json?.error ?? null),
  )
  expect(
    /解锁/.test(String(lockedGroupPost.json?.error?.message ?? '')),
    '锁定：422 文案给出解锁指引',
    String(lockedGroupPost.json?.error?.message ?? '').slice(0, 200),
  )
  expect(
    groupByIdOf(await structState(), groupId)?.name === '屋面管理组',
    '锁定：文档未被改写',
  )

  /* ─────────────── 6. 刷新：组与成员数持久化 ─────────────── */
  await openWorkspace()
  await activateTab('建模')
  const refreshed = await structState()
  expect(refreshed.locked === true, '刷新：锁状态随会话保留（未解锁）', String(refreshed.locked))
  expect(explicitGroupsOf(refreshed).length === 1, '刷新：编组仍在文档里')
  expect(
    groupMembersOf(refreshed, groupId).length === 2,
    '刷新：成员数仍是 2（3 建组 − 1 移除）',
    String(groupMembersOf(refreshed, groupId).length),
  )
  const refreshedRow = await waitGroupRow(groupId)
  const refreshedText = ((await refreshedRow.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  expect(refreshedText.includes('2 个成员'), '刷新：模型树编组行仍显示 2 根', refreshedText)

  /* ─────────────── 7. H 隐藏组内选中构件 / Shift+A 显示 ─────────────── */
  await activateTab('视图')
  expect(
    (await commandAriaDisabled('struct.view.hide-selected')) === 'true',
    '视图：未选中时「隐藏选中」禁用',
  )
  await refreshedRow.click()
  await page.waitForTimeout(800)
  const hudSelected = await hudText()
  expect(hudSelected.includes('已选 2 个构件'), '编组选中：视口 HUD 显示已选 2 个构件', hudSelected)
  expect(
    (await commandAriaDisabled('struct.view.hide-selected')) === 'false',
    '编组选中：组内 2 根构件全部进入选择集（「隐藏选中」可用）',
  )
  await page.keyboard.press('h')
  await page.waitForTimeout(600)
  const hudHidden = await hudText()
  expect(hudHidden.includes('已隐藏 2 个构件'), 'H 隐藏：HUD 显示已隐藏 2 个构件', hudHidden)
  await screenshot('p115-05-hidden-locked.png')
  await page.keyboard.press('Shift+A')
  await page.waitForTimeout(600)
  const hudShown = await hudText()
  expect(
    !hudShown.includes('已隐藏 2 个构件'),
    'Shift+A：组内构件恢复显示（隐藏计数消失）',
    hudShown,
  )

  /* ─────────────── 8. 控制台 / 网络 ─────────────── */
  const unexpectedResponses = failedResponses.filter((line) => !line.startsWith('422 '))
  expect(
    consoleErrors.length === 0 && unexpectedResponses.length === 0,
    '控制台 0 非预期 error',
    [...consoleErrors, ...unexpectedResponses, ...failedResponses].join(' | ').slice(0, 800),
  )

  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过（编组 ${groupId}，成员 2）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
}
