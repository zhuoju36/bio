/**
 * P7.4 编组支持**连接 Link** 与**节点 Node** 的**真机验收**。
 *
 * 一个真实浏览器 + 真实演示服务（真实 femrs 内核只用于打开/派生，不需要求解），
 * 覆盖任务书第 4/7/8 节：
 *
 *   ① 建组 → 加 2 构件（树/属性分类计数）；
 *   ② 连接行 →「加入编组」：连接侧 groupIds 落盘，树行计数 +1；
 *   ③ 派生结点行多选 →「加入编组（按坐标）」：Group.nodeRefs 量化去重排序落盘；
 *   ④ 刷新页面后树/属性计数与 nodeRefs 持久化；
 *   ⑤ 组选中时视口高亮连接成员与节点成员（截图；控制台 0 非预期 error）；
 *   ⑥ 删连接后计数下降、节点引用不变；
 *   ⑦ 移动几何使节点引用悬空：只报 warning（group-node-ref-dangling），
 *      属性面板「节点 N（其中 M 悬空）」+ 文档仍可打开/编辑；
 *   ⑧ 施工阶段按组引用含连接 / 节点的组 → 显式拒绝并点名类型计数；
 *   ⑨ 按组批量赋值只改构件，连接 / 节点逐项计入 skipped 并如实报告。
 *
 * 端口 5223（可用 BIO_P123_PORT 覆盖；占用则往后顺延），数据目录
 * `/tmp/p123-data`、工作区 `/tmp/p123-workspace`；脚本自起服务、自清理，
 * 不碰仓库里的任何状态。运行前先 `pnpm run build`。
 *
 * 截图：p123-01-tree-counts.png / p123-02-properties-counts.png /
 *       p123-03-group-highlight.png / p123-04-dangling-warning.png /
 *       p123-05-batch-assign.png
 * 日志：p123-verify-log.txt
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
const DATA_DIR = '/tmp/p123-data'
const WORKSPACE_DIR = '/tmp/p123-workspace'
const LOG_PATH = resolve(HERE, 'p123-verify-log.txt')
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
  const requested = Number(process.env.BIO_P123_PORT ?? 5223)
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
function linksOfGroup(state, id) {
  const links = Array.isArray(state?.document?.links) ? state.document.links : []
  return links.filter((link) => Array.isArray(link?.groupIds) && link.groupIds.includes(id))
}
function nodeRefsOfGroup(state, id) {
  const refs = groupByIdOf(state, id)?.nodeRefs
  return Array.isArray(refs) ? refs : []
}
function issueCodesOf(state) {
  const issues = Array.isArray(state?.documentIssues) ? state.documentIssues : []
  return issues.map((issue) => issue?.code)
}

let browser = null
let exitCode = 1
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  /* ─────────────── 0. 夹具：门式刚架 + 一条连接 ─────────────── */
  const fixture = buildWorkspace(WORKSPACE).document
  expect(
    Array.isArray(fixture.members) && fixture.members.length === 4,
    '夹具：门式刚架 4 根构件',
    `members=${fixture.members?.length}`,
  )
  expect((fixture.groups ?? []).length === 0, '夹具：文档初始没有编组（干净起点）')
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

  // 一条连接：从屋面中节点 (3,0,4) 斜拉到地面 (3,0,0)。特意**不与任何构件
  // 共线**——验收截图要能看见这条线本身（P7.4 新增的视口绘制），而不是被
  // 构件高亮盖住；两端都是文档几何锚点（(3,0,4) 是梁端、另一个由连接自己形成）。
  const linkCreate = await postJson('/api/struct/links', {
    action: 'create',
    link: {
      name: '验收连接',
      positions: [
        [3, 0, 4],
        [3, 0, 0],
      ],
      stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
    },
  })
  expect(
    linkCreate.status === 200 && Number.isInteger(linkCreate.json?.id),
    '夹具：连接（Link）创建成功',
    linkCreate.text.slice(0, 160),
  )
  const linkId = Number(linkCreate.json?.id)
  expect(linkId > 0, '夹具：连接拿到正整数 id', String(linkId))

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

  async function openWorkspace() {
    await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240_000 })
    await waitForTree()
    // P7.7：模型树默认全部折叠；编组行在「编组」组里，先按需展开
    //（其它组由 expandTreeGroup 在用到时展开）。
    await expandTreeGroup('groups')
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

  async function selectNodes(ids) {
    await page.evaluate((nodes) => {
      window.dispatchEvent(
        new CustomEvent('bio:struct-select-request', { detail: { nodes, id: nodes.at(-1) } }),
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

  async function expandTreeGroup(key) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) return false
    // 折叠箭头就是状态：▾ = 已展开（不靠 aria 属性，组头是普通行）。
    const expanded = await page.evaluate((wanted) => {
      const element = document.querySelector(`[data-group-header="${wanted}"]`)
      return (element?.textContent ?? '').startsWith('▾')
    }, key)
    if (expanded !== true) {
      await header.click({ force: true })
      await page.waitForTimeout(400)
    }
    return true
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

  async function addSelectedToGroup(groupId) {
    await clickCommand('struct.group.assign')
    await waitDialog('.group-dialog-root')
    await page.selectOption('.group-dialog-select', String(groupId))
    await page.locator('[data-action="group-assign-confirm"]').click()
    await page.waitForTimeout(1200)
  }

  /** 等树行文案里出现某段（SSE 刷新后重画）。 */
  async function waitGroupDetail(id, fragment, timeout = 30_000) {
    const row = await waitGroupRow(id)
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const text = await row.innerText().catch(() => '')
      if (text.includes(fragment)) return text
      await page.waitForTimeout(200)
    }
    return row.innerText().catch(() => '')
  }

  /* ─────────────── 1. 建组：2 根构件 ─────────────── */
  await openWorkspace()
  expect(true, '页面加载：门式刚架进入工作台（树 / 画布就绪）')
  await activateTab('建模')
  await page.waitForSelector('[data-command="struct.group.create"]', { timeout: 30_000 })

  await selectMembers([1, 2])
  await clickCommand('struct.group.create')
  await waitDialog('.group-dialog-root')
  await page.locator('[data-action="group-create-confirm"]').click()
  await page.waitForTimeout(1200)
  let state = await structState()
  const group = explicitGroupsOf(state)[0]
  expect(typeof group?.id === 'number', '建组：服务端分配正整数 id', String(group?.id))
  const groupId = group.id
  expect(
    membersOfGroup(state, groupId).length === 2,
    '建组：构件成员 2 个（成员只存对象侧 groupIds）',
    JSON.stringify(membersOfGroup(state, groupId).map((member) => member.id)),
  )
  await renameGroup(groupId, '验收组')
  state = await structState()
  expect(groupByIdOf(state, groupId)?.name === '验收组', '建组：重命名写入文档')

  /* ─────────────── 2. 连接行 → 加入编组 ─────────────── */
  expect(await expandTreeGroup('constraints'), '模型树：展开「约束」组（连接行所在）')
  const linkRow = page
    .locator(`.bio-slot-left [data-item-kind="link"][data-item-id="${String(linkId)}"]`)
    .first()
  expect((await linkRow.count()) === 1, '模型树：连接行可见（id 与文档一致）')
  await linkRow.click({ force: true })
  await page.waitForTimeout(500)
  // 点连接行会打开它的刚度对话框（既有行为）；验收只需要选中，取消即可。
  const linkCancel = page.locator('.bio-link-dialog button', { hasText: '取消' }).first()
  if ((await linkCancel.count()) > 0) {
    await linkCancel.click({ force: true })
    await page.waitForTimeout(300)
  }
  expect(
    (await commandAriaDisabled('struct.group.assign')) === 'false',
    '命令：选中连接后「加入编组」可用（不是"没有可加入的选中对象"）',
  )
  await addSelectedToGroup(groupId)
  state = await structState()
  expect(
    linksOfGroup(state, groupId).length === 1,
    '连接成员：连接侧 groupIds 写入编组',
    JSON.stringify(linksOfGroup(state, groupId).map((link) => link.id)),
  )
  expect(
    linksOfGroup(state, groupId)[0]?.id === linkId,
    '连接成员：就是验收用的那条连接',
  )
  const afterLinkText = await waitGroupDetail(groupId, '连接 1')
  expect(
    afterLinkText.includes('3 个成员（构件 2 · 连接 1 · 节点 0）'),
    '树行：成员总数 = 2 构件 + 1 连接',
    afterLinkText,
  )

  /* ─────────────── 3. 派生节点行 → 加入编组（按坐标）─────────────── */
  expect(await expandTreeGroup('nodes'), '模型树：展开「节点」组（派生结点行）')
  const nodeRow = page
    .locator('.bio-slot-left [data-item-kind="node"][data-item-id="5"]')
    .first()
  expect((await nodeRow.count()) === 1, '模型树：派生节点行可见（行 id = 本次视图顺序号）')
  await nodeRow.click({ force: true })
  await page.waitForTimeout(400)
  // 两结点一起选：树行点击是单选，多选由视口广播（与框选同一条通道）。
  await selectNodes([4, 5])
  await addSelectedToGroup(groupId)
  state = await structState()
  const refs = nodeRefsOfGroup(state, groupId)
  expect(refs.length === 2, '节点成员：2 个坐标引用写入 Group.nodeRefs', JSON.stringify(refs))
  expect(
    JSON.stringify(refs) === JSON.stringify([
      [6, 0, 0],
      [6, 0, 4],
    ]),
    '节点成员：按 (x,y,z) 字典序规范化（6,0,0 在 6,0,4 前）',
    JSON.stringify(refs),
  )
  const afterNodesText = await waitGroupDetail(groupId, '节点 2')
  expect(
    afterNodesText.includes('5 个成员（构件 2 · 连接 1 · 节点 2）'),
    '树行：成员总数 = 构件 + 连接 + 节点 = 5',
    afterNodesText,
  )

  /* ─────────────── 4. 属性面板分类计数 ─────────────── */
  await (await waitGroupRow(groupId)).click()
  await page.waitForTimeout(500)
  const propertyText = await page.locator('.bio-slot-right').first().innerText()
  expect(propertyText.includes('成员数'), '属性面板：显示成员数')
  expect(
    propertyText.includes('框架 2') && propertyText.includes('连接 1') && propertyText.includes('节点 2'),
    '属性面板：分类计数 = 框架 2 / 连接 1 / 节点 2',
    propertyText.split('\n').slice(0, 12).join(' | '),
  )
  expect(
    propertyText.includes('节点成员') && propertyText.includes('2 个（其中 0 悬空）'),
    '属性面板：节点行给出悬空数（当前 0）',
    propertyText.split('\n').slice(0, 12).join(' | '),
  )
  await screenshot('p123-01-tree-counts.png')

  /* ─────────────── 5. 组选中 → 视口高亮连接 / 节点 ─────────────── */
  // 组仍是选中态；画布应画连接线，并叠加连接高亮 + 节点标记。
  const canvasVisible = await page
    .locator('canvas')
    .first()
    .isVisible()
    .catch(() => false)
  expect(canvasVisible, '视口：画布可见（组高亮与连接线在同一画布上）')
  await screenshot('p123-02-properties-counts.png')
  // 转一下相机：让斜拉的连接线与两个节点标记不被构件高亮遮住（截图 03 与 02
  // 必须能看出"组高亮"在画布上多了什么，否则两张图一模一样没法作为证据）。
  await page.mouse.move(760, 470)
  await page.mouse.down()
  await page.mouse.move(940, 410, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(500)
  await (await waitGroupRow(groupId)).click()
  await page.waitForTimeout(500)
  await screenshot('p123-03-group-highlight.png')

  /* ─────────────── 6. 刷新持久化 ─────────────── */
  await openWorkspace()
  await activateTab('建模')
  state = await structState()
  expect(
    groupByIdOf(state, groupId) !== undefined &&
      membersOfGroup(state, groupId).length === 2 &&
      linksOfGroup(state, groupId).length === 1 &&
      nodeRefsOfGroup(state, groupId).length === 2,
    '持久化：刷新后组 / 2 构件 / 1 连接 / 2 节点引用都在',
  )
  const persistedText = await waitGroupDetail(groupId, '节点 2')
  expect(
    persistedText.includes('5 个成员（构件 2 · 连接 1 · 节点 2）'),
    '持久化：刷新后树行计数仍为 5',
    persistedText,
  )

  /* ─────────────── 7. 施工阶段按组 → 显式拒绝 ─────────────── */
  const staged = await postJson('/api/struct/load-cases', {
    action: 'create',
    loadCase: {
      name: '施工验收',
      type: 'staged-construction',
      spec: {
        type: 'staged-construction',
        stages: [{ name: '第 1 阶段', activateGroups: [groupId] }],
      },
    },
  })
  expect(
    staged.status === 400 && staged.json?.ok !== true,
    '施工阶段：含连接 / 节点的组被拒绝（400）',
    String(staged.status),
  )
  // `/api/struct/load-cases` 的失败体是 `{ error: { code, message, field } }`
  // （文档校验的明细合并在 message 里，没有 issues 数组）。这里按 message 断言。
  const stageError = staged.json?.error ?? {}
  expect(
    stageError.code === 'case-invalid',
    '施工阶段：错误码 case-invalid（文档校验拒绝）',
    String(stageError.code),
  )
  const stageMessage = String(stageError.message ?? '')
  expect(stageMessage.includes('验收组'), '施工阶段：消息点名组名', stageMessage)
  expect(stageMessage.includes('连接 1 条'), '施工阶段：消息点名连接数', stageMessage)
  expect(stageMessage.includes('节点引用 2 个'), '施工阶段：消息点名节点数', stageMessage)
  expect(
    stageMessage.includes('拆成只含构件的组') && stageMessage.includes('构件 id'),
    '施工阶段：给出可操作改法（拆组 / 改用构件 id）',
  )

  /* ─────────────── 10. 按组批量赋值只改构件 ─────────────── */
  await clickCommand('struct.group.batch-assign')
  await waitDialog('.group-batch-root')
  await page.selectOption('.group-batch-field', 'materialId')
  await page.waitForTimeout(300)
  const materialSelect = page.locator('.group-batch-material').first()
  expect((await materialSelect.count()) === 1, '按组赋值：材料下拉可见')
  const materials = (await structState()).document.materials ?? []
  await page.selectOption('.group-batch-material', String(materials[0]?.id ?? 5))
  await page.locator('.group-batch-confirm').click()
  await page.waitForTimeout(1400)
  const toastText = await page.locator('.bio-toast').first().innerText().catch(() => '')
  expect(
    toastText.includes('跳过 3 个不适用成员对象') || toastText.includes('跳过 3'),
    '按组赋值：回执如实报告跳过 3 个对象（1 连接 + 2 节点）',
    toastText,
  )
  await screenshot('p123-05-batch-assign.png')

  // 再直接调一次端点拿结构化清单（UI 回执只有计数，这里确认分类与原因）。
  const batch = await postJson('/api/struct/groups/batch-assign', {
    groupId,
    field: 'releases',
    value: { i: ['ry', 'rz'] },
  })
  const batchBody = batch.json ?? {}
  expect(
    batch.status === 200 && batchBody.ok === true,
    '按组赋值：批量端点成功',
    batch.text.slice(0, 160),
  )
  const skipped = Array.isArray(batchBody.skipped) ? batchBody.skipped : []
  const skippedLinks = skipped.filter((entry) => entry.target === 'link')
  const skippedNodes = skipped.filter((entry) => entry.target === 'node')
  expect(
    batchBody.updated === 2,
    '按组赋值：只改 2 根构件（连接 / 节点不是构件）',
    String(batchBody.updated),
  )
  expect(skippedLinks.length === 1, '按组赋值：连接逐条计入 skipped', String(skippedLinks.length))
  expect(skippedNodes.length === 2, '按组赋值：节点逐项计入 skipped', String(skippedNodes.length))
  expect(
    skippedLinks.every((entry) => /连接不是构件/.test(String(entry.reason))),
    '按组赋值：连接跳过原因可操作',
  )
  expect(
    skippedNodes.every((entry) => /节点按坐标引用/.test(String(entry.reason))),
    '按组赋值：节点跳过原因可操作',
  )
  state = await structState()
  const updatedMembers = membersOfGroup(state, groupId)
  expect(
    updatedMembers.every((member) => JSON.stringify(member.releases) === JSON.stringify({ i: ['ry', 'rz'] })),
    '按组赋值：2 根构件的端部释放真的写入',
    JSON.stringify(updatedMembers.map((member) => member.releases)),
  )
  expect(
    nodeRefsOfGroup(state, groupId).length === 2,
    '按组赋值：节点引用不受影响（仍 2 个）',
  )

  /* ─────────────── 8. 删连接 → 计数下降 ─────────────── */
  const linkRemove = await postJson('/api/struct/links', { action: 'remove', id: linkId })
  expect(
    linkRemove.status === 200 && linkRemove.json?.ok === true,
    '删连接：接口成功（连接对象删除，groupIds 随对象消失）',
    linkRemove.text.slice(0, 160),
  )
  state = await structState()
  expect(
    groupByIdOf(state, groupId) !== undefined,
    '删连接：编组本身保留',
  )
  expect(
    linksOfGroup(state, groupId).length === 0,
    '删连接：组内连接数归零，不留悬空 groupIds',
  )
  const afterDeleteText = await waitGroupDetail(groupId, '连接 0')
  expect(
    afterDeleteText.includes('4 个成员（构件 2 · 连接 0 · 节点 2）'),
    '删连接：树行计数降到 4',
    afterDeleteText,
  )

  /* ─────────────── 9. 移动几何 → 节点引用悬空（warning）─────────────── */
  // 两个节点引用是 [6,0,0]（柱 4 i 端）与 [6,0,4]（柱 3 j 端 / 柱 4 i 端）。
  // 要把两者都变悬空，柱 3 的 j 端与柱 4 的两端一起挪走。
  const moveMember3 = await postJson('/api/struct/members', {
    action: 'update',
    id: 3,
    member: { points: [[3, 0, 4], [6, 0, 5]] },
  })
  const moveMember = await postJson('/api/struct/members', {
    action: 'update',
    id: 4,
    member: { points: [[6, 0, 5], [6, 0, 1]] },
  })
  expect(
    moveMember3.status === 200 &&
      moveMember3.json?.ok === true &&
      moveMember.status === 200 &&
      moveMember.json?.ok === true,
    '移动几何：柱 3 / 柱 4 改坐标成功（原 (6,0,0)/(6,0,4) 不再是节点）',
    moveMember.text.slice(0, 160),
  )
  state = await structState()
  const danglingCodes = issueCodesOf(state).filter((code) => code === 'group-node-ref-dangling')
  expect(
    danglingCodes.length === 2,
    '悬空：两个节点引用各报一条 group-node-ref-dangling',
    JSON.stringify(danglingCodes),
  )
  const danglingIssues = (state.documentIssues ?? []).filter(
    (issue) => issue.code === 'group-node-ref-dangling',
  )
  expect(
    danglingIssues.every((issue) => issue.severity === 'warning'),
    '悬空：级别是 warning（几何改动不该让文档打不开）',
    JSON.stringify(danglingIssues.map((issue) => issue.severity)),
  )
  expect(
    state.analysisBlocked !== true,
    '悬空：文档仍可分析/编辑（analysisBlocked 未被 warning 触发）',
    String(state.analysisBlocked),
  )
  expect(
    nodeRefsOfGroup(state, groupId).length === 2,
    '悬空：引用本身不被自动删除（等用户处理）',
  )
  await (await waitGroupRow(groupId)).click()
  await page.waitForTimeout(600)
  const danglingPropertyText = await page.locator('.bio-slot-right').first().innerText()
  expect(
    danglingPropertyText.includes('节点成员') &&
      danglingPropertyText.includes('2 个（其中 2 悬空）'),
    '属性面板：节点 2 个（其中 2 悬空）',
    danglingPropertyText.split('\n').slice(0, 12).join(' | '),
  )
  await screenshot('p123-04-dangling-warning.png')

  /* ─────────────── 11. 收尾：控制台 / 失败响应 ─────────────── */
  const unexpectedConsole = consoleErrors.filter(
    (message) => !message.includes('stage-group-non-member-references'),
  )
  expect(
    unexpectedConsole.length === 0,
    '控制台：0 非预期 error',
    unexpectedConsole.join(' | '),
  )
  const expectedFailures = failedResponses.filter(
    (line) => !line.startsWith('400 POST') || !line.includes('/api/struct/load-cases'),
  )
  expect(
    expectedFailures.length === 0,
    '网络：除"施工阶段按组被拒"的 400 外没有失败请求',
    expectedFailures.join(' | '),
  )

  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`FAIL 验收脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  expect(false, '验收脚本无异常')
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不改变验收结论。
  }
  child.kill('SIGTERM')
  const passed = checks.filter((check) => check.pass).length
  const total = checks.length
  note(`\n结果：${passed}/${total} PASS`)
  note(`日志：${LOG_PATH}`)
  try {
    writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  } catch (error) {
    console.error('写日志失败', error)
  }
  process.exitCode = exitCode
}
