/**
 * P7.7 模型树「默认全部折叠 + 全部展开 / 全部折叠 + 外部选择自动展开」真机验收。
 *
 * 一个真实浏览器 + 真实演示服务（不需要求解），覆盖任务书第 1–5 条：
 *
 *   ① 首次打开：所有组折叠（行数 = 组头数，无子行；含动态施工阶段）；
 *   ② 点「全部展开」→ 所有组行可见、组头计数不变（含 3 个施工阶段）；
 *   ③ 点「全部折叠」→ 回到只有组头；
 *   ④ 单组手动展开后点「全部折叠」→ 仍全部折叠（全局优先）；
 *   ⑤ 视口选中一根构件 → 其所在组自动展开且该行高亮；不污染用户手动状态，
 *      「全部折叠」仍能把它折回去。
 *
 * 端口 5227（可用 BIO_P127_PORT 覆盖），隔离数据 /tmp/p127-data、工作区
 * /tmp/p127-workspace；脚本自起服务、自清理，不碰仓库里的任何状态。
 * 运行前先 `pnpm run build`。
 *
 * 截图：p127-01-default-collapsed.png / p127-02-expand-all.png /
 *       p127-03-collapse-all.png / p127-04-auto-expand-selection.png
 * 日志：p127-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p127-data'
const WORKSPACE_DIR = '/tmp/p127-workspace'
const LOG_PATH = resolve(HERE, 'p127-verify-log.txt')
// 两层框架（三阶段）：同时覆盖"普通组"与"动态施工阶段"。
const WORKSPACE = 'two-story-staged'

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
  const requested = Number(process.env.BIO_P127_PORT ?? 5227)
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

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
  })
  return response.json()
}

let browser = null
let exitCode = 1
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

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
    return path
  }

  /* ─────────────────── 树状态读取（都从真实 DOM） ─────────────────── */

  const headerCount = () => page.locator('[data-group-header]').count()
  const itemCount = () => page.locator('[data-item-kind]').count()
  const childHeaderCount = () => page.locator('.bio-tree-child-header').count()
  const moreCount = () => page.locator('[data-action="show-more"]').count()

  /** 组头 `{key: "箭头后文字"}`（箭头会变，计数不变）。 */
  async function headerTexts() {
    return page.locator('[data-group-header]').evaluateAll((elements) =>
      Object.fromEntries(
        elements.map((element) => [
          element.dataset.groupHeader,
          (element.textContent ?? '').slice(1),
        ]),
      ),
    )
  }

  async function arrows() {
    return page.locator('[data-group-header]').evaluateAll((elements) =>
      Object.fromEntries(
        elements.map((element) => [
          element.dataset.groupHeader,
          (element.textContent ?? '').charAt(0),
        ]),
      ),
    )
  }

  const arrowOf = async (key) => (await arrows())[key]
  const headerTextOf = async (key) => (await headerTexts())[key] ?? ''

  async function scrollTreeToTop() {
    await page.locator('.bio-tree-scroll').first().evaluate((element) => {
      element.scrollTop = 0
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await page.waitForTimeout(400)
  }

  async function scrollTreeToBottom() {
    await page.locator('.bio-tree-scroll').first().evaluate((element) => {
      element.scrollTop = element.scrollHeight
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await page.waitForTimeout(500)
  }

  /**
   * 滚动扫完整棵树，汇总"见过的组头 / 子标题 / 条目行 / 阶段行"。
   *
   * 树是虚拟列表：展开后总行数远超视口，**同一帧 DOM 里只有可见窗口的行**。
   * 所以"所有组都展开"不能靠一次 querySelectorAll 判断，必须边滚边合并。
   */
  async function sweepTree() {
    const scroller = page.locator('.bio-tree-scroll').first()
    const result = { headers: {}, childHeaders: 0, items: 0, stageRows: 0, memberRows: 0 }
    const merge = async () => {
      const snapshot = await page.evaluate(() => {
        const headers = {}
        for (const element of document.querySelectorAll('[data-group-header]')) {
          headers[element.dataset.groupHeader] = {
            arrow: (element.textContent ?? '').charAt(0),
            text: (element.textContent ?? '').slice(1),
          }
        }
        return {
          headers,
          childHeaders: document.querySelectorAll('.bio-tree-child-header').length,
          items: document.querySelectorAll('[data-item-kind]').length,
          stageRows: document.querySelectorAll('[data-item-kind="stage"]').length,
          memberRows: document.querySelectorAll('[data-item-kind="member"]').length,
        }
      })
      Object.assign(result.headers, snapshot.headers)
      result.childHeaders = Math.max(result.childHeaders, snapshot.childHeaders)
      result.items = Math.max(result.items, snapshot.items)
      result.stageRows = Math.max(result.stageRows, snapshot.stageRows)
      result.memberRows = Math.max(result.memberRows, snapshot.memberRows)
    }
    const setScroll = async (top) => {
      await scroller.evaluate((element, value) => {
        element.scrollTop = value
        element.dispatchEvent(new Event('scroll', { bubbles: true }))
      }, top)
      await page.waitForTimeout(100)
    }
    await setScroll(0)
    await merge()
    const height = await scroller.evaluate((element) => element.scrollHeight)
    for (let top = 240; top <= height; top += 240) {
      await setScroll(top)
      await merge()
    }
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await page.waitForTimeout(150)
    await merge()
    return result
  }

  const expandButton = () => page.locator('[data-action="expand-all"]').first()
  const collapseButton = () => page.locator('[data-action="collapse-all"]').first()

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240_000 })
  await page.waitForFunction(
    () => {
      const hud = document.querySelector('.bio-viewport-hud')
      return (
        hud !== null &&
        !hud.textContent.includes('正在加载模型') &&
        document.querySelectorAll('[data-group-header]').length > 0
      )
    },
    null,
    { timeout: 120_000, polling: 100 },
  )
  await page.waitForTimeout(800)
  expect(true, '页面加载：两层框架（三阶段）进入工作台（树 / 画布就绪）')

  const state = await getJson('/api/struct/state')
  const documentMembers = Array.isArray(state?.document?.members)
    ? state.document.members.length
    : 0
  expect(documentMembers > 0, '夹具：工作区文档有构件', `members=${documentMembers}`)

  /* ─────────────── ① 首次打开：所有组折叠 ─────────────── */

  const headerTotal = await headerCount()
  expect(headerTotal === 16, '① 树只有 16 个组头行（P7.8 截面拆两组）', `headers=${headerTotal}`)
  expect((await itemCount()) === 0, '① 没有子行（全部折叠）', `items=${await itemCount()}`)
  expect((await childHeaderCount()) === 0, '① 没有荷载子标题（折叠时）')
  expect((await moreCount()) === 0, '① 没有「显示更多」（懒加载只在展开的列表组里）')
  const initialArrows = await arrows()
  expect(
    Object.values(initialArrows).every((arrow) => arrow === '▸'),
    '① 所有组头都是折叠箭头 ▸',
    JSON.stringify(initialArrows),
  )
  expect(
    (await headerTextOf('stages')).includes('3 个阶段'),
    '① 施工阶段组头仍有「3 个阶段」计数（折叠不改计数）',
    await headerTextOf('stages'),
  )
  expect(
    (await headerTextOf('members')).includes(String(documentMembers)),
    '① 构件组头计数与文档一致',
    await headerTextOf('members'),
  )
  expect(
    (await expandButton().textContent()) === '全部展开',
    '① 标题行有「全部展开」按钮',
  )
  expect(
    (await collapseButton().textContent()) === '全部折叠',
    '① 标题行有「全部折叠」按钮',
  )
  expect(
    ((await expandButton().getAttribute('aria-label')) ?? '').includes('展开'),
    '① 「全部展开」有 aria-label',
    (await expandButton().getAttribute('aria-label')) ?? '',
  )
  expect(
    ((await collapseButton().getAttribute('title')) ?? '').includes('折叠'),
    '① 「全部折叠」有 title',
    (await collapseButton().getAttribute('title')) ?? '',
  )
  expect((await expandButton().isDisabled()) === false, '① 「全部展开」可用')
  expect((await collapseButton().isDisabled()) === false, '① 「全部折叠」可用')
  const shot01 = await screenshot('p127-01-default-collapsed.png')

  /* ─────────────── ② 全部展开：所有组行可见、计数不变 ─────────────── */

  const badgesBeforeExpand = await headerTexts()
  await expandButton().click()
  await page.waitForTimeout(800)
  expect((await itemCount()) > 0, '② 展开后出现子行', `items=${await itemCount()}`)
  await scrollTreeToTop()
  const expanded = await sweepTree()
  expect(
    Object.keys(expanded.headers).length === headerTotal,
    '② 组头数不变（滚完整棵树仍是 15）',
    `headers=${Object.keys(expanded.headers).length}`,
  )
  expect(
    Object.values(expanded.headers).every((header) => header.arrow === '▾'),
    '② 所有组（含动态施工阶段）都展开',
    JSON.stringify(
      Object.fromEntries(
        Object.entries(expanded.headers).map(([key, header]) => [key, header.arrow]),
      ),
    ),
  )
  const badgesAfterExpand = Object.fromEntries(
    Object.entries(expanded.headers).map(([key, header]) => [key, header.text]),
  )
  expect(
    JSON.stringify(badgesAfterExpand) === JSON.stringify(badgesBeforeExpand),
    '② 展开不改组头计数',
    JSON.stringify(badgesAfterExpand),
  )
  expect(expanded.memberRows > 0, '② 构件行可见（框架组展开）', `member rows=${expanded.memberRows}`)
  expect(expanded.childHeaders > 0, '② 荷载组展开后出现「样式 / 工况 / 组合」子标题')
  expect(expanded.stageRows === 3, '② 动态组：3 个施工阶段行也展开', `stage rows=${expanded.stageRows}`)
  expect(
    (expanded.headers.stages?.text ?? '').includes('3 个阶段'),
    '② 施工阶段计数仍为 3 个阶段',
    expanded.headers.stages?.text ?? '',
  )
  const shot02 = await screenshot('p127-02-expand-all.png')

  /* ─────────────── ③ 全部折叠：回到组头 ─────────────── */

  await collapseButton().click()
  await page.waitForTimeout(700)
  await scrollTreeToTop()
  expect((await headerCount()) === headerTotal, '③ 组头数仍为 15', `headers=${await headerCount()}`)
  expect((await itemCount()) === 0, '③ 没有子行（全部折叠）', `items=${await itemCount()}`)
  expect((await childHeaderCount()) === 0, '③ 子标题也收起')
  const collapsedArrows = await arrows()
  expect(
    Object.values(collapsedArrows).every((arrow) => arrow === '▸'),
    '③ 所有组头回到折叠箭头 ▸',
    JSON.stringify(collapsedArrows),
  )
  expect(
    (await headerTextOf('stages')).includes('3 个阶段'),
    '③ 折叠后组头计数仍在',
    await headerTextOf('stages'),
  )
  const shot03 = await screenshot('p127-03-collapse-all.png')

  /* ─────────────── ④ 单组手动展开 → 全部折叠（全局优先） ─────────────── */

  await page.locator('[data-group-header="members"]').first().click({ force: true })
  await page.waitForTimeout(600)
  expect((await arrowOf('members')) === '▾', '④ 单组手动展开生效', await arrowOf('members'))
  expect((await itemCount()) > 0, '④ 该组出现子行')
  expect((await arrowOf('nodes')) === '▸', '④ 其它组仍折叠')
  await collapseButton().click()
  await page.waitForTimeout(700)
  await scrollTreeToTop()
  expect((await itemCount()) === 0, '④ 点「全部折叠」后仍全部折叠（全局优先）', `items=${await itemCount()}`)
  expect((await arrowOf('members')) === '▸', '④ 手动展开的单组被全局折叠清掉')

  /* ─────────────── ⑤ 视口选中 → 自动展开 + 高亮 ─────────────── */

  // 从视口选一根构件（与框选同一条通道），目标在折叠的「框架」组里。
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('bio:struct-select-request', { detail: { members: [3], id: 3 } }),
    )
  })
  await page.waitForTimeout(900)
  expect((await arrowOf('members')) === '▾', '⑤ 选中构件所在组自动展开', await arrowOf('members'))
  expect((await arrowOf('nodes')) === '▸', '⑤ 其它组保持折叠（不一并展开）')
  const selectedRow = page
    .locator('[data-item-kind="member"][data-item-id="3"]')
    .first()
  expect((await selectedRow.count()) === 1, '⑤ 选中的构件行可见')
  expect(
    ((await selectedRow.getAttribute('class')) ?? '').includes('is-selected'),
    '⑤ 选中行带高亮（is-selected）',
    (await selectedRow.getAttribute('class')) ?? '',
  )
  expect(
    (await headerTextOf('members')).includes(String(documentMembers)),
    '⑤ 自动展开不改构件组计数',
    await headerTextOf('members'),
  )
  const shot04 = await screenshot('p127-04-auto-expand-selection.png')

  // 自动展开不是"用户手动展开"：点「全部折叠」仍能折回去。
  await collapseButton().click()
  await page.waitForTimeout(700)
  expect((await itemCount()) === 0, '⑤ 「全部折叠」不被自动展开挡住')

  // 选择换成另一根构件 → 一次性自动展开再次生效。
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('bio:struct-select-request', { detail: { members: [4], id: 4 } }),
    )
  })
  await page.waitForTimeout(900)
  expect((await arrowOf('members')) === '▾', '⑤ 换一个选择后再次自动展开')

  /* ─────────────── 收尾：截图 / 控制台 / 失败请求 ─────────────── */

  for (const [name, path] of [
    ['p127-01', shot01],
    ['p127-02', shot02],
    ['p127-03', shot03],
    ['p127-04', shot04],
  ]) {
    expect(existsSync(path) && statSync(path).size > 1000, `截图 ${name} 已生成（非空）`)
  }
  const unexpectedConsole = consoleErrors.filter((message) => !message.includes('favicon'))
  expect(unexpectedConsole.length === 0, '控制台：0 非预期 error', unexpectedConsole.join(' | '))
  expect(failedResponses.length === 0, '网络：没有失败请求', failedResponses.join(' | '))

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
