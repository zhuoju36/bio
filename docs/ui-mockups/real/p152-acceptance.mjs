/**
 * P152 真机验收：右侧栏可拖拽分区的**最大高度只由其它分区当前实际高度约束**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p152-acceptance.mjs
 *
 * 覆盖：
 *   ① 加载简支梁示例，右栏是 stack 布局（属性/分析/结果/文件四段）；
 *   ② 全部展开时，把「结果」上方分隔条拖到底：上限 = 可用高度 − 属性 260 −
 *      分析 220 − 分隔条 15 − 文件（grow）展开保底 120（旧口径下也只有这么高）；
 *   ③ 折叠「属性/分析」只留标题行后重拖：上限只扣实际标题高度（≈28px+边框）
 *      与分隔条，不再按存储的 260/220 扣——记录像素增量；
 *   ④ 再折叠「文件」（最后一段/grow）：不再无条件扣 120，只扣它的实际标题
 *      高度；结果段可拉到「右栏可用高度 − 其他段标题高度 − 分隔条」；
 *   ⑤ 三段折叠时实际高度之和 + 分隔条 ≈ 右栏可用高度（不溢出、不凭空多出
 *      滚动条）；截图 p152-01/02/03；记录 before/after 像素与旧口径预测值；
 *   ⑥ 浏览器控制台 0 非预期 error、页面无意外 4xx/5xx。
 *
 * 服务用 `/tmp/p152-*` 隔离，退出即清理；端口 5213（与 p149 的 5210 错开）。
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/简支梁-线荷载.project.json')
const PORT = Number(process.env.BIO_P152_PORT ?? 5213)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p152-stack-data'
const WORKSPACE_DIR = '/tmp/p152-stack-workspace'
const WORKSPACE_NAME = '简支梁-线荷载'
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p152-verify-log.txt')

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
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

/** 旧口径（存储高度 + 无条件扣 grow 保底）下同一场景的最大高度，用于对比。 */
const legacyMax = (bodyHeight, otherFixed, splitterCount, growMin = 120) =>
  Math.max(80, Math.round(bodyHeight - otherFixed - splitterCount * 5 - growMin))

let child = null
let browser = null
let exitCode = 0

/* ─────────────────────────── 起服务 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(PROJECT_DIR, { recursive: true })
copyFileSync(PROJECT_SRC, resolve(PROJECT_DIR, 'project.json'))

const serverLines = []
child = spawn(process.execPath, ['server.ts'], {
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
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)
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

const waitForServer = async (timeoutMs) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动`)
}
await waitForServer(180_000)

/* ─────────────────────────── 浏览器 ─────────────────────────── */

try {
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1400 } })
  const page = await context.newPage()
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
  })

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/state') && response.status() === 200,
    { timeout: 180_000 },
  )
  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(1500)

  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes(WORKSPACE_NAME),
    { timeout: 60_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await projectState.catch(() => {})
  await wait(3000)

  await page.waitForSelector('.bio-slot-right .bio-stack-section', { timeout: 60_000 })

  /** 读右栏 stack 的实际渲染值（分区根节点 rect 才是它真正占的高度）。 */
  const readStack = () =>
    page.evaluate(() => {
      const root = document.querySelector('.bio-slot-right')
      if (root === null) return null
      const body = root.querySelector(':scope > .bio-slot-body')
      if (body === null) return null
      const round = (value) => Math.round(value * 10) / 10
      const sections = [...root.querySelectorAll('.bio-stack-section')].map((section) => ({
        key: section.dataset.section ?? '',
        title: section.querySelector('.bio-stack-section-title')?.textContent ?? '',
        collapsed: section.classList.contains('is-collapsed'),
        grow: section.classList.contains('is-grow'),
        height: round(section.getBoundingClientRect().height),
        declared: section.style.getPropertyValue('--bio-stack-section-h'),
      }))
      const splitters = [...root.querySelectorAll('.bio-stack-splitter')].map((splitter) => ({
        key: splitter.dataset.section ?? '',
        height: round(splitter.getBoundingClientRect().height),
        valueMax: splitter.getAttribute('aria-valuemax'),
        valueNow: splitter.getAttribute('aria-valuenow'),
      }))
      return { bodyHeight: body.clientHeight, sections, splitters }
    })

  /** 点分区标题行折叠它。 */
  const collapseSection = async (key) => {
    const head = page
      .locator(`.bio-stack-section[data-section="${key}"] > .bio-stack-section-head`)
      .first()
    if ((await head.getAttribute('aria-expanded')) !== 'true') return
    await head.click()
    await wait(200)
  }

  const resultsSplitter = () =>
    page.locator('.bio-stack-splitter[data-section="results"]').first()

  /** 真实鼠标把「结果」上方分隔条拖到视口底部（pointermove 会连续触发）。 */
  const dragResultsToBottom = async () => {
    const splitter = resultsSplitter()
    const box = await splitter.boundingBox()
    if (box === null) throw new Error('找不到「结果」上方分隔条')
    const x = box.x + box.width / 2
    const viewport = page.viewportSize()
    await page.mouse.move(x, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(x, (viewport?.height ?? 1400) - 10, { steps: 12 })
    await page.mouse.up()
    await wait(250)
  }

  /** Home 恢复「结果」默认高度（也验证键盘路径走同一套夹取）。 */
  const resetResults = async () => {
    await resultsSplitter().focus()
    await page.keyboard.press('Home')
    await wait(200)
  }

  const first = await readStack()
  if (first === null) throw new Error('右栏不是 stack 布局（没有 .bio-slot-right > .bio-slot-body）')
  const H = first.bodyHeight
  const keys = first.sections.map((section) => section.key)
  expect(H > 0, '量到右栏可用高度', `${H}px`)
  expect(
    keys.includes('properties') && keys.includes('analysis') && keys.includes('results') &&
      keys.includes('files'),
    '右栏四段齐全（属性/分析/结果/文件）',
    keys.join(','),
  )
  const resultsIndex = keys.indexOf('results')
  expect(resultsIndex >= 0 && resultsIndex < keys.length - 1, '「结果」不是最后一段（上方有分隔条）')
  expect(first.splitters.length === 3, '三条可见分隔条（最后一段 grow 不挂）', String(first.splitters.length))
  expect(
    first.splitters.every((splitter) => splitter.height === 5),
    '分隔条实际高度 5px',
    first.splitters.map((splitter) => splitter.height).join(','),
  )
  expect(
    first.splitters.every((splitter) => splitter.valueMax === '4000'),
    'aria-valuemax 是持久化护栏 4000（不是拖拽上限 800）',
    first.splitters.map((splitter) => splitter.valueMax).join(','),
  )
  note(
    `初始：可用 ${H}px；段 ${first.sections
      .map((s) => `${s.key}=${s.height}${s.collapsed ? '(折叠)' : ''}${s.grow ? '(grow)' : ''}`)
      .join(' / ')}`,
  )

  // ── ② 全部展开：拖动「结果」分隔条到底 ─────────────────────
  // 旧口径与新口径在这里相同：其它段都是展开的显式高度 + grow 保底 120。
  await dragResultsToBottom()
  const expanded = await readStack()
  const expandedResults = expanded.sections[resultsIndex]
  expect(expandedResults !== undefined, '全展开：读到结果段高度')
  const expectedExpanded = legacyMax(H, 260 + 220, 3)
  expect(
    expandedResults !== undefined && Math.abs(expandedResults.height - expectedExpanded) <= 2,
    '全展开：结果段上限 = H − 属性 260 − 分析 220 − 分隔条 15 − grow 保底 120',
    `实际 ${expandedResults?.height}px，预测 ${expectedExpanded}px（H=${H}）`,
  )
  await page.screenshot({ path: resolve(HERE, 'p152-01-all-expanded.png') })
  note(`  before（全展开）结果段：${expandedResults?.height}px；旧口径 ${expectedExpanded}px`)

  // ── ③ 折叠「属性/分析」只留标题行，再拖到底 ─────────────────
  await collapseSection('properties')
  await collapseSection('analysis')
  await dragResultsToBottom()
  const collapsedOthers = await readStack()
  const collapsedProps = collapsedOthers.sections[keys.indexOf('properties')]
  const collapsedAnalysis = collapsedOthers.sections[keys.indexOf('analysis')]
  expect(
    collapsedProps?.collapsed === true && collapsedAnalysis?.collapsed === true,
    '「属性/分析」已折叠（只留标题行）',
  )
  expect(
    collapsedProps !== undefined && collapsedProps.height >= 28 && collapsedProps.height <= 31,
    '折叠段实际高度 ≈ 28px 标题行（+1px 边框）',
    collapsedProps === undefined ? '' : `${collapsedProps.height}px`,
  )
  const resultsAfterCollapse = collapsedOthers.sections[resultsIndex]
  // H − 折叠属性 29 − 折叠分析 29 − 分隔条 15 − 文件 grow 展开 120
  const expectedCollapsed = H - collapsedProps.height - collapsedAnalysis.height - 15 - 120
  expect(
    resultsAfterCollapse !== undefined &&
      Math.abs(resultsAfterCollapse.height - expectedCollapsed) <= 2,
    '折叠其它段后：上限只扣它们的实际标题高度（不再按 260/220 占位）',
    `实际 ${resultsAfterCollapse?.height}px，预测 ${Math.round(expectedCollapsed)}px`,
  )
  const deltaCollapse =
    resultsAfterCollapse === undefined || expandedResults === undefined
      ? 0
      : resultsAfterCollapse.height - expandedResults.height
  expect(deltaCollapse > 300, '折叠属性/分析后结果段明显增高（>300px）', `+${Math.round(deltaCollapse)}px`)
  await page.screenshot({ path: resolve(HERE, 'p152-02-collapse-others.png') })
  note(
    `  after（折叠属性/分析）结果段：${resultsAfterCollapse?.height}px，比全展开 +${Math.round(
      deltaCollapse,
    )}px；旧口径仍会按 260+220 扣，预测 ${legacyMax(H, 260 + 220, 3)}px`,
  )

  // ── ④ 折叠「文件」（grow）：不再无条件扣 120 ───────────────
  await collapseSection('files')
  await resetResults()
  await dragResultsToBottom()
  const allCollapsed = await readStack()
  const resultsFinal = allCollapsed.sections[resultsIndex]
  const filesFinal = allCollapsed.sections[keys.indexOf('files')]
  expect(filesFinal?.collapsed === true && filesFinal.grow === true, '「文件」是最后一段且已折叠')
  expect(
    filesFinal !== undefined && filesFinal.height >= 28 && filesFinal.height <= 30,
    'grow 段折叠后只留标题行（不再占 120）',
    filesFinal === undefined ? '' : `${filesFinal.height}px`,
  )
  // H − 折叠属性 29 − 折叠分析 29 − 折叠文件 28 − 分隔条 15
  const collapsedSum =
    (collapsedProps?.height ?? 29) + (collapsedAnalysis?.height ?? 29) + (filesFinal?.height ?? 28)
  const expectedFinal = H - collapsedSum - 15
  expect(
    resultsFinal !== undefined && Math.abs(resultsFinal.height - expectedFinal) <= 2,
    '结果段接近「右栏可用高度 − 其它段标题高度 − 分隔条」',
    `实际 ${resultsFinal?.height}px，预测 ${Math.round(expectedFinal)}px`,
  )
  expect(
    resultsFinal !== undefined && resultsFinal.height > expectedCollapsed + 80,
    '折叠 grow 段后结果段再增（≈120 − 28 = 92px）',
    `+${Math.round((resultsFinal?.height ?? 0) - expectedCollapsed)}px`,
  )
  expect(
    resultsFinal !== undefined && resultsFinal.height > 800,
    '结果段高度超过旧固定上限 800',
    `${resultsFinal?.height}px`,
  )

  // 实际占用之和 = 右栏可用高度：不多扣、不溢出（body 不该平白多出滚动条）
  const occupied =
    allCollapsed.sections.reduce((sum, section) => sum + section.height, 0) +
    allCollapsed.splitters.reduce((sum, splitter) => sum + splitter.height, 0)
  expect(
    Math.abs(occupied - H) <= 2,
    '各段实际高度 + 分隔条 ≈ 右栏可用高度（不溢出）',
    `占用 ${Math.round(occupied)}px / 可用 ${H}px`,
  )
  await page.screenshot({ path: resolve(HERE, 'p152-03-all-others-collapsed.png') })
  note(
    `  after（文件也折叠）结果段：${resultsFinal?.height}px；三段折叠高度 ${collapsedSum}px + 结果 + 分隔条 15 = ${Math.round(
      occupied,
    )}px（可用 ${H}px）`,
  )
  note(
    `  before/after 像素：${expandedResults?.height}px → ${resultsAfterCollapse?.height}px → ${resultsFinal?.height}px；` +
      `旧口径（存储高度 + 无条件 120）预测上限 ${legacyMax(H, 260 + 220, 3)}px`,
  )

  // ── ⑤ 键盘路径同一口径（Home 后再 ArrowDown 不应跳回 800） ──
  await resetResults()
  await resultsSplitter().focus()
  await page.keyboard.press('ArrowDown')
  await wait(200)
  const afterArrow = await readStack()
  const arrowResults = afterArrow.sections[resultsIndex]
  expect(
    arrowResults?.declared === '228px',
    'Home 恢复默认 220 后 ArrowDown = 228（键盘夹取同一口径，不跳回 800）',
    `declared=${arrowResults?.declared}`,
  )

  const unexpectedConsole = consoleErrors.filter(
    (line) => !line.includes('favicon') && !line.includes('Download the React DevTools'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  expect(failedResponses.length === 0, '页面无意外 4xx/5xx', failedResponses.slice(0, 3).join(' | '))
  note(`服务端日志末尾：\n${serverLines.slice(-6).join('\n')}`)
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭失败。
  }
  try {
    child?.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  await wait(600)
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}
