/**
 * P7.12 右侧栏分区“固定高度 + 可拖拽 + 段内滚动”的**真机验收**。
 *
 * 一个真实浏览器 + 真实演示服务，覆盖任务书第 5 节：
 *
 *   ① 右栏三段（属性/分析/结果）初始高度固定：属性 260 / 分析 220，
 *      结果段 is-grow 吃剩余高度；
 *   ② 切换不同对象（构件 → 结点，属性内容行数变化）→ 三段高度完全不变，
 *      属性段 body 自己出现滚动条（`scrollHeight > clientHeight`）；
 *   ③ 拖拽属性/分析之间的 5px 分隔条 → 上段变高、下方 grow 段相应变矮；
 *      pointerup 才写 `bio-ui.layout.v1`；刷新页面后高度保留；
 *   ④ 折叠属性段 → 只剩 28px 标题行，其余两段高度不变；展开后恢复；
 *   ⑤ 窗口高度调小（1600×420）→ 不出现 0 高度段：固定段保底 80px，
 *      grow 段保底 120px，固定段总和超出时由 stack body 整体滚动；
 *   ⑥ 截图 p138-01…05，控制台 0 非预期 error。
 *
 * 端口 5238（可用 BIO_P138_PORT 覆盖；占用则往后顺延），隔离数据
 * `/tmp/p138-data`、工作区 `/tmp/p138-workspace`；脚本自起服务、自清理，
 * 不碰仓库里的任何状态。运行前先 `pnpm run build`。
 *
 * 用法（仓库根）：node docs/ui-mockups/real/p138-acceptance.mjs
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
const DATA_DIR = '/tmp/p138-data'
const WORKSPACE_DIR = '/tmp/p138-workspace'
const LOG_PATH = resolve(HERE, 'p138-verify-log.txt')
const WORKSPACE = 'portal-frame'
const STORAGE_KEY = 'bio-ui.layout.v1'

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
  const requested = Number(process.env.BIO_P138_PORT ?? 5238)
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

  async function openWorkspace() {
    await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240_000 })
    await waitForTree()
    // 右栏三段由工作台插件注册；等它们出现再读高度
    await page.waitForSelector('.bio-slot-right .bio-stack-section', { timeout: 60_000 })
    await page.waitForTimeout(400)
  }

  /** 读右栏三段的真实像素高度与 body 滚动状态（真机 DOM 度量）。 */
  async function sectionInfo() {
    return page.locator('.bio-slot-right .bio-stack-section').evaluateAll((sections) =>
      sections.map((section) => {
        const body = section.querySelector('.bio-stack-section-body')
        const styles = body === null ? null : getComputedStyle(body)
        return {
          key: section.dataset.section ?? '',
          height: section.offsetHeight,
          grow: section.classList.contains('is-grow'),
          sized: section.classList.contains('is-sized'),
          collapsed: section.classList.contains('is-collapsed'),
          bodyHidden: body?.hidden ?? false,
          bodyClientHeight: body?.clientHeight ?? 0,
          bodyScrollHeight: body?.scrollHeight ?? 0,
          bodyOverflowY: styles?.overflowY ?? '',
          bodyMaxHeight: styles?.maxHeight ?? '',
          bodyTextLength: (body?.textContent ?? '').length,
        }
      }),
    )
  }

  async function stackBodyInfo() {
    return page.locator('.bio-slot-right > .bio-slot-body').first().evaluate((body) => {
      const styles = getComputedStyle(body)
      return {
        clientHeight: body.clientHeight,
        scrollHeight: body.scrollHeight,
        overflowY: styles.overflowY,
      }
    })
  }

  async function sectionHeights(sections) {
    return sections.map((section) => section.height)
  }

  async function storedHeights() {
    return page.evaluate((key) => {
      const raw = window.localStorage.getItem(key)
      if (raw === null) return null
      try {
        const parsed = JSON.parse(raw)
        return parsed?.stackHeights ?? null
      } catch {
        return null
      }
    }, STORAGE_KEY)
  }

  /** 模型树默认全部折叠；需要某组的行时先展开（按箭头判断，幂等）。 */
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

  async function selectTreeRow(kind, id) {
    const selector = `[data-item-kind="${kind}"][data-item-id="${String(id)}"]`
    if ((await page.locator(selector).count()) === 0) {
      for (const key of ['nodes', 'members', 'supports']) {
        await ensureGroupExpanded(key)
      }
    }
    await page.waitForTimeout(600)
    const row = page.locator(selector).first()
    await row.scrollIntoViewIfNeeded({ timeout: 10_000 })
    await row.click()
    await page.waitForTimeout(700)
    return row
  }

  const propertiesText = () => page.locator('.bio-slot-right .bio-properties').first().innerText()

  async function splitterBox(index) {
    const splitter = page.locator('.bio-slot-right .bio-stack-splitter').nth(index)
    const box = await splitter.boundingBox()
    return { splitter, box }
  }

  async function dragSplitter(index, deltaY) {
    const { splitter, box } = await splitterBox(index)
    if (box === null) throw new Error(`分隔条 ${index} 没有 layout box`)
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + deltaY, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    return splitter
  }

  /**
   * 数属性面板的“行”：表单行 + 描述列表项。
   *
   * 用它证明切换对象后**内容行数确实变了**，而段高丝毫不动——这正是
   * “内容多少只影响 body 滚动、不影响段高”的可观测证据。
   */
  async function propertyRowCount() {
    return page.locator('.bio-slot-right .bio-properties').first().evaluate((root) => {
      return root.querySelectorAll('.bio-ui-form-row').length + root.querySelectorAll('dl.bio-kv dt').length
    })
  }

  const sectionOf = (list, key) => list.find((section) => section.key === key)
  const heightOf = (list, key) => sectionOf(list, key)?.height ?? -1

  /* ═══════════════ 1. 初始：分段高度固定 ═══════════════ */
  await openWorkspace()
  expect(true, '页面加载：门式刚架进入工作台')

  let sections = await sectionInfo()
  expect(sections.length >= 3, '右栏至少有属性/分析/结果三段', String(sections.length))
  expect(
    sectionOf(sections, 'properties') !== undefined &&
      sectionOf(sections, 'analysis') !== undefined &&
      sectionOf(sections, 'results') !== undefined,
    '段 key 是 properties / analysis / results（与折叠状态同口径）',
    sections.map((section) => section.key).join(','),
  )
  expect(
    heightOf(sections, 'properties') === 260,
    '属性段初始高度 = 260px',
    `${heightOf(sections, 'properties')}px`,
  )
  expect(
    heightOf(sections, 'analysis') === 220,
    '分析段初始高度 = 220px',
    `${heightOf(sections, 'analysis')}px`,
  )
  // 工作台的“结果”段不是最后一段：结构 profile 还注册了文件管理器段（order 40）。
  // 非最后一段统一走默认高度，因此结果段也是 220px（不是内容撑出来的）。
  expect(
    heightOf(sections, 'results') === 220,
    '结果段（非最后一段）默认 220px',
    `${heightOf(sections, 'results')}px`,
  )
  const growSection = sections[sections.length - 1]
  expect(growSection?.grow === true, '最后一段 is-grow（吃剩余高度）', growSection?.key)
  expect((growSection?.height ?? 0) > 120, 'grow 段初始高度 > 120px', `${growSection?.height}px`)
  expect(
    sectionOf(sections, 'properties')?.sized === true &&
      sectionOf(sections, 'analysis')?.sized === true &&
      sectionOf(sections, 'results')?.sized === true,
    '三个已知段都带 is-sized（显式高度）',
  )
  expect(growSection?.sized === false, 'grow 段不写显式高度')

  const initialHeights = sections.map((section) => section.height)
  const stackInitial = await stackBodyInfo()
  const splitterCount = sections.length - 1
  expect(
    Math.abs(
      initialHeights.reduce((sum, height) => sum + height, 0) +
        splitterCount * 5 -
        stackInitial.clientHeight,
    ) <= 2,
    '所有段 + 分隔条刚好填满 stack body（grow 段吃剩余）',
    `${initialHeights.join('+')}+${splitterCount * 5} vs ${stackInitial.clientHeight}`,
  )

  const splitters = page.locator('.bio-slot-right .bio-stack-splitter')
  expect(
    (await splitters.count()) === splitterCount,
    '相邻段之间有 N−1 条分隔条',
    `${await splitters.count()} vs ${splitterCount}`,
  )
  const splitter0 = await splitterBox(0)
  expect(splitter0.box?.height === 5, '分隔条高 5px（真机 boundingBox）', String(splitter0.box?.height))
  expect(
    (await splitter0.splitter.evaluate((element) => getComputedStyle(element).cursor)) === 'row-resize',
    '分隔条光标 row-resize',
  )
  expect(
    (await splitter0.splitter.getAttribute('role')) === 'separator',
    '分隔条 role="separator"（可访问）',
  )
  expect(
    (await splitter0.splitter.getAttribute('aria-orientation')) === 'horizontal',
    '分隔条 aria-orientation="horizontal"',
  )
  expect(
    (await splitter0.splitter.getAttribute('aria-valuenow')) === '260',
    '分隔条 aria-valuenow = 260',
    String(await splitter0.splitter.getAttribute('aria-valuenow')),
  )

  expect(
    sections.every((section) => section.bodyOverflowY === 'auto'),
    '每段 body 都是 overflow:auto（段内滚动）',
  )
  expect(
    sectionOf(sections, 'properties')?.bodyMaxHeight === 'none',
    'body 不再有 240px 内容封顶',
    String(sectionOf(sections, 'properties')?.bodyMaxHeight),
  )
  expect(stackInitial.overflowY === 'auto', 'stack body 纵向可滚（窗口不足的兜底）')
  await screenshot('p138-01-initial-fixed-heights.png')

  /* ═══════════════ 2. 切换对象：高度不变、内容在段内滚 ═══════════════ */
  await selectTreeRow('member', 1)
  const member1Text = await propertiesText()
  expect(member1Text.includes('构件 #1'), '选中构件 #1 → 属性面板显示“构件 #1”', member1Text.slice(0, 120))
  sections = await sectionInfo()
  expect(
    JSON.stringify(await sectionHeights(sections)) === JSON.stringify(initialHeights),
    '选中构件后所有段高度完全不变（不随内容跳动）',
    `${await sectionHeights(sections)} vs ${initialHeights}`,
  )
  const member1 = sectionOf(sections, 'properties')
  expect(
    (member1?.bodyScrollHeight ?? 0) > (member1?.bodyClientHeight ?? 0),
    '构件属性内容超出 → 属性段 body 出现滚动条',
    `${member1?.bodyScrollHeight} > ${member1?.bodyClientHeight}`,
  )
  expect(
    member1?.bodyClientHeight === 260 - 28 - 1,
    '属性段 body 可视高度 = 260 − 28 标题 − 1 边框',
    String(member1?.bodyClientHeight),
  )
  const memberRows = await propertyRowCount()
  expect(memberRows > 0, '属性面板渲染出属性行', String(memberRows))

  await selectTreeRow('member', 3)
  const member3Text = await propertiesText()
  expect(member3Text.includes('构件 #3'), '选中构件 #3 → 属性面板切换', member3Text.slice(0, 120))
  expect(member3Text !== member1Text, '两个构件的属性内容确实不同')
  sections = await sectionInfo()
  expect(
    JSON.stringify(await sectionHeights(sections)) === JSON.stringify(initialHeights),
    '切换构件（内容不同）后所有段高度仍完全不变',
    `${await sectionHeights(sections)} vs ${initialHeights}`,
  )

  await selectTreeRow('node', 1)
  const nodeText = await propertiesText()
  expect(nodeText.includes('节点 #1'), '选中节点 #1 → 属性面板显示“节点 #1”', nodeText.slice(0, 120))
  const nodeRows = await propertyRowCount()
  expect(nodeRows > 0, '结点属性面板仍渲染出属性行', String(nodeRows))
  expect(
    nodeText.length !== member1Text.length,
    '结点属性内容长度与构件不同',
    `${member1Text.length} vs ${nodeText.length}`,
  )
  sections = await sectionInfo()
  const nodeBody = sectionOf(sections, 'properties')
  expect(
    nodeBody?.bodyScrollHeight !== member1?.bodyScrollHeight,
    '构件 → 结点：属性内容高度（行数）确实变化，段高仍不变',
    `${member1?.bodyScrollHeight} → ${nodeBody?.bodyScrollHeight}`,
  )
  expect(
    JSON.stringify(await sectionHeights(sections)) === JSON.stringify(initialHeights),
    '构件 → 结点（内容行数变化）后所有段高度仍不变',
    `${await sectionHeights(sections)} vs ${initialHeights}`,
  )
  await screenshot('p138-02-selection-no-jump.png')

  /* ═══════════════ 3. 拖拽分隔条 + 持久化 ═══════════════ */
  const beforeDrag = await sectionInfo()
  const beforeProps = heightOf(beforeDrag, 'properties')
  const beforeLast = beforeDrag[beforeDrag.length - 1]?.height ?? 0
  // 拖动上限：可用高度 − 其它固定段（分析/结果）− 分隔条 − grow 保底 120
  const expectedMax = Math.max(
    80,
    Math.min(
      800,
      stackInitial.clientHeight -
        (heightOf(beforeDrag, 'analysis') + heightOf(beforeDrag, 'results')) -
        splitterCount * 5 -
        120,
    ),
  )
  // 向下拖 40px 的目标是 300；可用高度不够时被夹到 expectedMax
  const expectedProps = Math.min(300, expectedMax)
  await dragSplitter(0, 40)
  sections = await sectionInfo()
  const afterProps = heightOf(sections, 'properties')
  const afterLast = sections[sections.length - 1]?.height ?? 0
  expect(afterProps > beforeProps, '拖拽属性/分析分隔条向下 → 属性段变高', `${beforeProps} → ${afterProps}`)
  expect(
    afterProps === expectedProps,
    '拖拽高度按“给 grow 段留 120px”的上限夹取（不压扁下方）',
    `${afterProps} vs 目标 ${expectedProps}（上限 ${expectedMax}）`,
  )
  expect(
    Math.abs(heightOf(sections, 'analysis') - heightOf(beforeDrag, 'analysis')) <= 1,
    '下方面板（分析段）高度不变（拖拽只改上方段）',
    `${heightOf(beforeDrag, 'analysis')} → ${heightOf(sections, 'analysis')}`,
  )
  expect(
    beforeLast - afterLast === afterProps - beforeProps,
    'grow 段（最后一段）相应变矮，差值等于上段增量',
    `${beforeLast} → ${afterLast}`,
  )
  expect(
    Math.abs(
      (await sectionHeights(sections)).reduce((sum, height) => sum + height, 0) +
        splitterCount * 5 -
        stackInitial.clientHeight,
    ) <= 2,
    '拖拽后所有段 + 分隔条仍填满 stack body',
  )
  expect(
    (await splitter0.splitter.getAttribute('aria-valuenow')) === String(afterProps),
    '拖拽后 aria-valuenow 与真实高度同步',
    String(await splitter0.splitter.getAttribute('aria-valuenow')),
  )
  const persisted = await storedHeights()
  expect(
    typeof persisted?.properties === 'number' && persisted.properties === afterProps,
    'pointerup 后布局持久化 stackHeights.properties = 新高度',
    JSON.stringify(persisted),
  )
  expect(persisted?.results === undefined, 'grow 段不写显式高度；其它段仍保留默认', JSON.stringify(persisted))

  // 刷新页面：同一个 origin/localStorage，高度必须读回
  await openWorkspace()
  sections = await sectionInfo()
  expect(sections.length === initialHeights.length, '刷新后右栏段数不变', String(sections.length))
  expect(
    heightOf(sections, 'properties') === afterProps,
    '刷新后属性段高度保留（读回 stackHeights）',
    `${heightOf(sections, 'properties')} vs ${afterProps}`,
  )
  expect(heightOf(sections, 'analysis') === 220, '刷新后分析段仍是 220px', `${heightOf(sections, 'analysis')}px`)
  expect(heightOf(sections, 'results') === 220, '刷新后结果段仍是 220px', `${heightOf(sections, 'results')}px`)
  expect(sections[sections.length - 1]?.grow === true, '刷新后最后一段仍是 grow')
  expect(
    (await splitters.nth(0).getAttribute('aria-valuenow')) === String(afterProps),
    '刷新后分隔条 aria 值随读回的高度更新',
    String(await splitters.nth(0).getAttribute('aria-valuenow')),
  )
  await screenshot('p138-03-drag-persisted.png')

  /* ═══════════════ 4. 折叠一段：其余高度不变 ═══════════════ */
  const beforeCollapse = await sectionInfo()
  const propertiesSection = page.locator('.bio-slot-right .bio-stack-section').nth(0)
  await propertiesSection.locator('.bio-stack-section-head').click()
  await page.waitForTimeout(500)
  sections = await sectionInfo()
  expect(sectionOf(sections, 'properties')?.collapsed === true, '点击属性段标题 → 折叠')
  expect(sectionOf(sections, 'properties')?.bodyHidden === true, '折叠后属性段 body 隐藏')
  const headHeight = await propertiesSection.locator('.bio-stack-section-head').evaluate((head) => head.offsetHeight)
  expect(headHeight === 28, '折叠后只剩 28px 标题行', `${headHeight}px`)
  expect(
    (sectionOf(sections, 'properties')?.height ?? 0) <= 30,
    '折叠段整体高度 ≈ 标题行 + 1px 边框',
    `${sectionOf(sections, 'properties')?.height}px`,
  )
  expect(
    Math.abs(heightOf(sections, 'analysis') - heightOf(beforeCollapse, 'analysis')) <= 1,
    '折叠属性段后分析段高度不变',
    `${heightOf(beforeCollapse, 'analysis')} → ${heightOf(sections, 'analysis')}`,
  )
  expect(
    Math.abs(heightOf(sections, 'results') - heightOf(beforeCollapse, 'results')) <= 1,
    '折叠属性段后结果段高度不变',
    `${heightOf(beforeCollapse, 'results')} → ${heightOf(sections, 'results')}`,
  )
  expect(
    (sections[sections.length - 1]?.height ?? 0) >=
      (beforeCollapse[beforeCollapse.length - 1]?.height ?? 0),
    '折叠属性段后 grow 段接住空出来的高度',
    `${beforeCollapse[beforeCollapse.length - 1]?.height} → ${sections[sections.length - 1]?.height}`,
  )
  await screenshot('p138-04-collapsed.png')

  await propertiesSection.locator('.bio-stack-section-head').click()
  await page.waitForTimeout(500)
  sections = await sectionInfo()
  expect(
    sectionOf(sections, 'properties')?.collapsed === false &&
      sectionOf(sections, 'properties')?.bodyHidden === false,
    '再次点击展开属性段',
  )
  expect(
    heightOf(sections, 'properties') === afterProps,
    '展开后属性段恢复拖拽高度',
    `${heightOf(sections, 'properties')} vs ${afterProps}`,
  )

  /* ═══════════════ 5. 窗口变矮：不得出现 0 高度段 ═══════════════ */
  await page.setViewportSize({ width: 1600, height: 420 })
  await page.waitForTimeout(700)
  sections = await sectionInfo()
  const smallStack = await stackBodyInfo()
  expect(sections.length === initialHeights.length, '窗口变矮后所有段仍存在（不消失）')
  expect(
    sections.every((section) => section.height > 0),
    '窗口变矮后没有 0 高度段',
    JSON.stringify(sections.map((section) => section.height)),
  )
  expect(
    sections.every((section) => section.height >= 80),
    '每个段都 ≥80px（固定段保底）',
    JSON.stringify(sections.map((section) => section.height)),
  )
  expect(
    (sections[sections.length - 1]?.height ?? 0) >= 120,
    'grow 段保底 120px',
    `${sections[sections.length - 1]?.height}px`,
  )
  expect(
    heightOf(sections, 'properties') === afterProps && heightOf(sections, 'analysis') === 220,
    '固定段没被压扁（高度仍是拖拽后的值）',
    JSON.stringify(sections.map((section) => section.height)),
  )
  expect(
    smallStack.scrollHeight > smallStack.clientHeight,
    '固定段总和超过可用高度 → stack body 整体纵向滚动（而不是压扁段）',
    `${smallStack.scrollHeight} > ${smallStack.clientHeight}`,
  )
  expect(
    (await page.locator('.bio-slot-right .bio-stack-section:not(.is-collapsed)').count()) ===
      initialHeights.length,
    '小窗口下没有被自动折叠的段',
  )
  await screenshot('p138-05-small-window.png')
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.waitForTimeout(500)

  /* ═══════════════ 6. 控制台 / 网络 ═══════════════ */
  const unexpectedResponses = failedResponses.filter(
    (line) => !line.startsWith('400 ') && !line.startsWith('422 '),
  )
  expect(
    consoleErrors.length === 0 && unexpectedResponses.length === 0,
    '控制台 0 非预期 error',
    [...consoleErrors, ...unexpectedResponses].join(' | ').slice(0, 800),
  )
  if (consoleErrors.length > 0) note(`控制台错误：${consoleErrors.join(' | ')}`)
  if (unexpectedResponses.length > 0) note(`非预期网络错误：${unexpectedResponses.join(' | ')}`)

  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
}
