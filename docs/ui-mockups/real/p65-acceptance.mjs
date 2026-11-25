/**
 * p65 真机验收：约 9800 根构件的大跨度网架（`space-truss`）前端性能。
 *
 * 用法：先在本 worktree 起演示服务（5182），再
 *   node docs/ui-mockups/real/p65-acceptance.mjs
 *
 * ## 量什么、怎么量
 *
 *  | 阶段 | 口径 |
 *  |---|---|
 *  | 打开 | 从 `select` 派发 `change` 到模型树出现「9800」；另给 `/api/state` 的请求耗时与响应体字节数 |
 *  | 首帧 | 模型树出现 9800 后的下一帧（rAF×2）。演示的 3D 视口没有"首帧事件"，这是可复现的近似口径，不冒充像素级首绘 |
 *  | 左树 | 「构件」组计数；折叠→展开耗时（点击同步耗时 + rAF×2）；虚拟列表滚动到中段后的可见行数 |
 *  | 旋转 | 鼠标拖动画布 3 s，期间的 rAF 帧间隔 p50 / p95 |
 *  | 求解 | 点击「求解」到**全部** `/api/solve` 响应落地；响应体大小、`elapsedMs`、最大位移 |
 *  | 视图 | 切「弯矩 M_z」「原始模型」的点击同步耗时 + rAF×2 |
 *  | 长任务 | PerformanceObserver(`longtask`) 全程记录，>1 s 的逐条列出（不藏） |
 *
 * ## 为什么不用"页面加载到全绿"当首帧
 *
 * 网架的 `/api/state` 是 3.4 MB、服务端还要把 9800 个构件逐条反查构件 id。
 * 页面从导航到"能点"包含的步骤太多，单看一个总数无法定位瓶颈。这里把
 * "服务器出几何"、"工作台快照"、"树/画布应用"分开报，报告里才有可行动的数字。
 *
 * ## 不偷偷减构件
 *
 * 验收的最低要求是**如实的数字**：慢就写慢在哪一步，不通过改夹具规模来"通过"。
 * 几何规模由 `space-truss.test.ts` 精确钉住（9800 构件 / 2521 结点）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5182/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
// deviceScaleFactor 2：截图（尤其左树 9800 行与弯矩云图）在评审时能看清。
const page = await browser.newPage({
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 2,
})

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const diagnostics = []
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const diagnostic = (label, detail) => {
  diagnostics.push({ label, detail })
  note(`MEASURE ${label}：${detail}`)
}

const wait = (ms) => page.waitForTimeout(ms)
const now = () => Date.now()
const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

// ── 页面内采集器：长任务、rAF ─────────────────────────────────────────
await page.addInitScript(() => {
  window.__p65LongTasks = []
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__p65LongTasks.push({ start: entry.startTime, duration: entry.duration })
      }
    }).observe({ type: 'longtask', buffered: true })
  } catch {
    // 浏览器不支持 longtask：报告里会显示"未采集"。
  }
})
const longTasks = () => page.evaluate(() => window.__p65LongTasks ?? [])

// ── 网络观测：耗时 / 字节数 / 请求体，以及并发闸门 ─────────────────────
const network = []
/** `/api/solve` 的响应体：只在这里解析一次，避免浏览器侧再发请求。 */
const solveBodies = []
const inflight = new Set()
const inFlightOf = (url) =>
  url.includes('/api/state?workspace=space-truss') ||
  url.includes('/api/solve') ||
  url.includes('/api/struct/open')
page.on('request', (request) => {
  const url = request.url().replace(BASE.replace(/\/$/, ''), '')
  if (!url.includes('/api/')) return
  network.push({ phase: 'request', url, t: now(), postData: request.postData() })
  if (inFlightOf(url)) inflight.add(request)
})
page.on('response', async (response) => {
  const url = response.url().replace(BASE.replace(/\/$/, ''), '')
  if (!url.includes('/api/')) return
  let bytes = null
  if (
    url.includes('/api/state') ||
    url.includes('/api/struct/state') ||
    url.includes('/api/solve') ||
    url.includes('/api/struct/open')
  ) {
    try {
      bytes = (await response.body()).length
    } catch {
      bytes = null
    }
  }
  network.push({ phase: 'response', url, t: now(), status: response.status(), bytes })
  if (url.includes('/api/solve')) {
    try {
      solveBodies.push({ t: now(), status: response.status(), json: JSON.parse((await response.body()).toString()) })
    } catch {
      // 响应体不是 JSON：说明服务端/协议有问题，报告里由 solve 断言暴露。
    }
  }
  inflight.delete(response.request())
})
const waitForIdle = async (timeoutMs, quietMs = 5000) => {
  const start = now()
  let quietSince = now()
  while (now() - start < timeoutMs) {
    await wait(250)
    if (inflight.size === 0) {
      if (now() - quietSince >= quietMs) return true
    } else {
      quietSince = now()
    }
  }
  return false
}

const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

/** 某次操作期间新出现的长任务（按 start 时间过滤，start 是相对导航的 ms）。 */
const longTasksSince = async (sincePerf) =>
  (await longTasks()).filter((entry) => entry.start >= sincePerf)
const frameNow = () => page.evaluate(() => performance.now())

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForFunction(
  () => document.querySelectorAll('select.bio-workspace-select option').length > 1,
  null,
  { timeout: 60000 },
)
await wait(3000)
note(`打开演示：${BASE}`)
note(
  `视口 ${await page.evaluate(() => `${window.innerWidth}×${window.innerHeight} CSS px，DPR ${window.devicePixelRatio}`)}；` +
    `UA ${await page.evaluate(() => navigator.userAgent)}`,
)

const initialOptions = await page.evaluate(() =>
  [...document.querySelectorAll('select.bio-workspace-select option')].map((option) => ({
    value: option.value,
    text: option.textContent?.trim(),
  })),
)
expect(
  initialOptions.some((option) => option.value === 'space-truss'),
  '工作区下拉包含「大跨度网架」（space-truss）',
  initialOptions.map((option) => option.text).join(' | '),
)

/* ── 1. 选「大跨度网架」：打开 / 首帧 ─────────────────────────────── */
const tSwitchWall = now()
const tSwitchPerf = await frameNow()
await page.evaluate(() => {
  const select = document.querySelector('select.bio-workspace-select')
  if (select === null) throw new Error('找不到工作区下拉')
  select.value = 'space-truss'
  select.dispatchEvent(new Event('change', { bubbles: true }))
})
note('已在下拉中选择「大跨度网架」')

await page.waitForFunction(
  () => document.querySelector('.bio-model-tree')?.textContent?.includes('9800'),
  null,
  { timeout: 240000, polling: 500 },
)
const tTreeWall = now()
const treeReadyMs = tTreeWall - tSwitchWall
diagnostic('打开到模型树出现 9800（ms）', String(treeReadyMs))

// 3D 视口是另一条链：它自己再拉一次 `/api/state`（3.4 MB），到货后才画模型。
// 所以"树出现"不等于"画布可见"。这里以视口状态离开「正在加载模型…」为准，
// 再等 rAF×2，口径写进报告，不冒充像素级首绘。
const tTreePerf = await frameNow()
await page.waitForFunction(
  () => {
    const text = document.body.innerText
    return (
      !text.includes('正在加载模型') &&
      (text.includes('正在求解') || /求解\s*\d+\s*ms/.test(text))
    )
  },
  null,
  { timeout: 300000, polling: 500 },
)
const tCanvasWall = now()
const tCanvasPerf = await frameNow()
await page.evaluate(
  () =>
    new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }),
)
const canvasReadyMs = tCanvasWall - tSwitchWall
diagnostic('3D 画布可见（视口离开「正在加载模型」+ rAF×2，ms）', String(canvasReadyMs))

const stateResponse = network
  .filter(
    (entry) =>
      entry.phase === 'response' &&
      entry.url.includes('/api/state?workspace=space-truss') &&
      entry.t >= tSwitchWall,
  )
  .sort((a, b) => a.t - b.t)[0]
const stateRequest = network
  .filter(
    (entry) =>
      entry.phase === 'request' &&
      entry.url.includes('/api/state?workspace=space-truss') &&
      entry.t >= tSwitchWall - 50,
  )
  .sort((a, b) => a.t - b.t)[0]
if (stateResponse !== undefined) {
  const duration = stateRequest === undefined ? null : stateResponse.t - stateRequest.t
  diagnostic(
    '/api/state?workspace=space-truss 请求耗时（ms，含服务端构文档 + 派生 + 序列化）',
    String(duration),
  )
  diagnostic('/api/state?workspace=space-truss 响应体（bytes）', String(stateResponse.bytes))
}

const treeSummary = await page.evaluate(
  () => document.querySelector('.bio-model-tree')?.innerText?.split('\n').slice(0, 8).join(' | '),
)
note(`左树摘要：${treeSummary}`)
const memberGroupCount = await page.evaluate(() => {
  const header = [...document.querySelectorAll('[data-group-header="members"]')][0]
  return header?.textContent?.trim() ?? null
})
expect(
  memberGroupCount !== null && /9800/.test(memberGroupCount),
  '左树「构件」组计数为 9800',
  String(memberGroupCount),
)
const nodeGroupCount = await page.evaluate(
  () => [...document.querySelectorAll('[data-group-header="nodes"]')][0]?.textContent?.trim() ?? null,
)
expect(
  nodeGroupCount !== null && /2521/.test(nodeGroupCount),
  '左树「节点」组计数为 2521',
  String(nodeGroupCount),
)

// 工作台快照（面板数据源）耗时与字节数：取本次打开后第一次 1.4 MB 级响应。
const structStateResponses = network
  .filter(
    (entry) =>
      entry.phase === 'response' &&
      entry.url.includes('/api/struct/state') &&
      entry.t >= tSwitchWall &&
      (entry.bytes ?? 0) > 1_000_000,
  )
  .sort((a, b) => a.t - b.t)
if (structStateResponses.length > 0) {
  const first = structStateResponses[0]
  const request = network
    .filter(
      (entry) =>
        entry.phase === 'request' &&
        entry.url.includes('/api/struct/state') &&
        entry.t <= first.t,
    )
    .sort((a, b) => b.t - a.t)[0]
  diagnostic(
    '/api/struct/state 首次大响应耗时（ms）',
    request === undefined ? '未知' : String(first.t - request.t),
  )
  diagnostic('/api/struct/state 响应体（bytes）', String(first.bytes))
  diagnostic('本次打开期间 /api/struct/state 次数（>1 MB）', String(structStateResponses.length))
}

await screenshot('p65-01-space-truss.png')

// 视口打开后会**自动求解一次**（store.openWorkspace 末尾 `await this.solve()`）。
// 树展开 / 旋转必须在它落地后测，否则量到的是"求解抢主线程"而不是交互本身。
note('等待当前网络活动空闲（自动求解落地后再测交互）…')
const idleBeforeMeasure = await waitForIdle(400000, 8000)
expect(idleBeforeMeasure, '测量交互前网络已空闲（自动求解已落地）')

/* ── 2. 左树：折叠 → 展开 9800 行虚拟列表 ─────────────────────────── */
const rowCount = () => page.evaluate(() => document.querySelectorAll('.bio-tree-row').length)
const memberRowCount = () =>
  page.evaluate(() => document.querySelectorAll('.bio-tree-row[data-item-kind="member"]').length)
const rowsBefore = await rowCount()
expect(rowsBefore < 200, '默认只渲染可视行（虚拟列表）', `${rowsBefore} 行 DOM`)

// 先折叠，保证"展开"是从 0 到 9800 的完整路径。
const collapseMs = await page.evaluate(() => {
  const header = [...document.querySelectorAll('[data-group-header="members"]')][0]
  const t = performance.now()
  header?.click()
  return performance.now() - t
})
await wait(800)
const rowsCollapsed = await memberRowCount()
const tExpandPerf = await frameNow()
const expandClickMs = await page.evaluate(() => {
  const header = [...document.querySelectorAll('[data-group-header="members"]')][0]
  const t = performance.now()
  header?.click()
  return performance.now() - t
})
await page.evaluate(
  () =>
    new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }),
)
const tExpandDoneWall = now()
const rowsExpanded = await memberRowCount()
const renderedRowCount = await rowCount()
const expandTotalMs = tExpandDoneWall - tSwitchWall // 仅用于报告阶段归属
diagnostic('左树折叠「构件」组点击同步耗时（ms）', collapseMs.toFixed(1))
diagnostic('左树折叠后构件行数', String(rowsCollapsed))
diagnostic(
  '左树展开「构件」组：点击同步耗时（ms）',
  expandClickMs.toFixed(1),
)
const expandWall = await page.evaluate(() => performance.now())
diagnostic(
  '左树展开「构件」组：点击到 rAF×2 完成（ms）',
  (expandWall - tExpandPerf).toFixed(1),
)
diagnostic('左树展开后渲染的构件行数', String(rowsExpanded))
diagnostic('左树展开后 DOM 总行数', String(renderedRowCount))
note(`（阶段累计 ${expandTotalMs} ms 仅作参考，展开本身见上面两行）`)
expect(rowsCollapsed === 0, '折叠后不渲染构件行', String(rowsCollapsed))
expect(rowsExpanded > 0, '展开后渲染构件行', String(rowsExpanded))
expect(
  renderedRowCount < 200,
  '展开 9800 行后 DOM 仍只渲染可视行（虚拟列表未退化为 9800 个节点）',
  `${renderedRowCount} 行`,
)

// 滚到树中段：可见行应换成编号 ~4900 的腹杆，证明 9800 行可滚动。
const scrollInfo = await page.evaluate(() => {
  const scroll = document.querySelector('.bio-tree-scroll')
  if (scroll === null) return null
  const max = scroll.scrollHeight - scroll.clientHeight
  scroll.scrollTop = Math.floor(max / 2)
  scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
  return { max, scrollTop: scroll.scrollTop, scrollHeight: scroll.scrollHeight }
})
await wait(700)
const midRows = await page.evaluate(() =>
  [...document.querySelectorAll('.bio-tree-row[data-item-kind="member"]')].slice(0, 3).map((row) =>
    row.textContent?.trim().slice(0, 40),
  ),
)
diagnostic(
  '左树滚动到中段',
  scrollInfo === null
    ? '找不到 .bio-tree-scroll'
    : `scrollHeight ${scrollInfo.scrollHeight}px、scrollTop ${scrollInfo.scrollTop}px`,
)
note(`中段可见构件：${midRows.join(' / ')}`)
await page.evaluate(() => {
  const scroll = document.querySelector('.bio-tree-scroll')
  if (scroll !== null) scroll.scrollTop = 0
})
await wait(700)
await screenshot('p65-02-tree-10k.png')

/* ── 3. 画布旋转 3 s：rAF 帧间隔 p50 / p95 ───────────────────────── */
const canvasBox = await page.evaluate(() => {
  const canvas = document.querySelector('canvas')
  if (canvas === null) return null
  const rect = canvas.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
})
expect(canvasBox !== null, '找到 3D 画布')
let rotationMs = 0
let p50 = null
let p95 = null
if (canvasBox !== null) {
  const cx = canvasBox.x + canvasBox.width / 2
  const cy = canvasBox.y + canvasBox.height / 2
  await page.evaluate(() => {
    window.__p65Frames = []
    window.__p65Rotating = true
    const tick = (t) => {
      if (window.__p65Rotating !== true) return
      window.__p65Frames.push(t)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  const start = now()
  const rotStartPerf = await frameNow()
  // 圆周拖动：每 50 ms 一步，半径 120 px。Playwright 的 mouse.move 有 IPC 开销，
  // 实际拖动会略长于 3 s；帧统计只取**拖动开始后 3 s 窗口**，口径与要求一致。
  for (let step = 0; step < 26; step += 1) {
    const angle = (step / 20) * Math.PI
    await page.mouse.move(cx + Math.cos(angle) * 120, cy + Math.sin(angle) * 80)
    await wait(50)
  }
  await page.mouse.up()
  rotationMs = now() - start
  const frames = await page.evaluate(() => {
    window.__p65Rotating = false
    return window.__p65Frames
  })
  const windowFrames = frames.filter(
    (frame) => frame >= rotStartPerf && frame <= rotStartPerf + 3000,
  )
  const deltas = []
  for (let index = 1; index < windowFrames.length; index += 1) {
    deltas.push(windowFrames[index] - windowFrames[index - 1])
  }
  deltas.sort((a, b) => a - b)
  const percentile = (p) => {
    if (deltas.length === 0) return null
    const position = Math.min(deltas.length - 1, Math.floor((p / 100) * (deltas.length - 1)))
    return deltas[position]
  }
  p50 = percentile(50)
  p95 = percentile(95)
  diagnostic('画布旋转时长（ms，实际拖动）', rotationMs.toFixed(0))
  diagnostic('3 s 窗口内 rAF 帧数', String(windowFrames.length))
  diagnostic('旋转期间 rAF 帧间隔 p50（ms）', p50 === null ? '无帧' : p50.toFixed(1))
  diagnostic('旋转期间 rAF 帧间隔 p95（ms）', p95 === null ? '无帧' : p95.toFixed(1))
  expect(windowFrames.length > 10, '旋转 3 s 窗口内画布持续出帧', `${windowFrames.length} 帧`)
  expect(
    p95 !== null && p95 < 100,
    '旋转 p95 帧间隔 < 100 ms（≥10 fps）',
    p95 === null ? '无帧' : `${p95.toFixed(1)} ms`,
  )
}

/* ── 4. 求解：等空闲后点「求解」 ─────────────────────────────────── */
expect(idleBeforeMeasure, '点击求解前网络已空闲（无在途 /api/solve、/api/state）')
const tSolveWall = now()
const tSolvePerf = await frameNow()
const solveReqsBefore = network.filter(
  (entry) => entry.phase === 'request' && entry.url.includes('/api/solve'),
).length
const solveClickMs = await page.evaluate(() => {
  const button = document.querySelector('button[data-command="struct.analysis.solve"]')
  if (button === null) throw new Error('找不到「求解」按钮')
  const t = performance.now()
  button.click()
  return performance.now() - t
})
diagnostic('点击「求解」按钮同步耗时（ms）', solveClickMs.toFixed(1))
note('已点击「求解」，等待 /api/solve 响应…')

// 等本次点击触发的新 solve 请求全部落地；最多 5 分钟。
const solveDeadline = now() + 300000
let solveSettled = false
while (now() < solveDeadline) {
  await wait(1000)
  const requests = network.filter(
    (entry) =>
      entry.phase === 'request' &&
      entry.url.includes('/api/solve') &&
      entry.t >= tSolveWall,
  )
  const responses = network.filter(
    (entry) =>
      entry.phase === 'response' &&
      entry.url.includes('/api/solve') &&
      entry.t >= tSolveWall,
  )
  const pending = requests.length - responses.length
  if (requests.length > 0 && pending <= 0) {
    solveSettled = true
    break
  }
}
const tSolveDoneWall = now()
const solveResponses = network
  .filter(
    (entry) =>
      entry.phase === 'response' && entry.url.includes('/api/solve') && entry.t >= tSolveWall,
  )
  .sort((a, b) => a.t - b.t)
const solveRequests = network
  .filter(
    (entry) =>
      entry.phase === 'request' && entry.url.includes('/api/solve') && entry.t >= tSolveWall,
  )
  .sort((a, b) => a.t - b.t)
diagnostic('点击求解后触发的 /api/solve 请求数', String(solveRequests.length))
for (const [index, response] of solveResponses.entries()) {
  const request = solveRequests[index]
  diagnostic(
    `/api/solve #${index + 1} 耗时（ms）`,
    request === undefined ? '未知' : String(response.t - request.t),
  )
  diagnostic(`/api/solve #${index + 1} 响应体（bytes）`, String(response.bytes))
}
diagnostic('点击求解到全部响应落地（ms）', String(tSolveDoneWall - tSolveWall))
expect(solveSettled, '求解请求全部落地（未超时）')
expect(solveResponses.length >= 1, '求解至少触发 1 次 /api/solve')

// 从响应体里取结果规模与最大位移（服务端 elapsedMs 是 open→derive→solve 的整段）。
const payloads = solveBodies.filter((entry) => entry.t >= tSolveWall)
const solvePayload = payloads.length > 0 ? payloads[payloads.length - 1].json : null
let maxDisplacement = null
let maxDisplacementCase = null
let caseNames = null
let serverElapsedMs = null
let endForceCount = null
if (solvePayload !== null) {
  serverElapsedMs =
    typeof solvePayload.elapsedMs === 'number' ? solvePayload.elapsedMs : null
  caseNames = Array.isArray(solvePayload.cases)
    ? solvePayload.cases.map((caseResult) => caseResult.name)
    : null
  const nodes = Array.isArray(solvePayload.nodes) ? solvePayload.nodes : []
  let best = 0
  for (const caseResult of solvePayload.cases ?? []) {
    const displacements = caseResult.displacements
    if (!Array.isArray(displacements)) continue
    for (const node of nodes) {
      const offset = (node.id - 1) * 6
      const magnitude = Math.hypot(
        displacements[offset] ?? 0,
        displacements[offset + 1] ?? 0,
        displacements[offset + 2] ?? 0,
      )
      if (magnitude > best) {
        best = magnitude
        maxDisplacementCase = caseResult.name
      }
    }
  }
  maxDisplacement = best
  const lastCase = solvePayload.cases?.[solvePayload.cases.length - 1]
  endForceCount = Array.isArray(lastCase?.localEndForces?.elementIds)
    ? lastCase.localEndForces.elementIds.length
    : null
}
diagnostic('求解结果工况', caseNames === null ? '未知' : caseNames.join(' / '))
diagnostic('服务端 elapsedMs（open→derive→solve，ms）', serverElapsedMs === null ? '未知' : String(serverElapsedMs))
diagnostic(
  '最大位移（mm，全部工况取最大）',
  maxDisplacement === null ? '未知' : `${(maxDisplacement * 1000).toFixed(1)}（${maxDisplacementCase}）`,
)
diagnostic('末工况端力表构件数', endForceCount === null ? '未知' : String(endForceCount))

// 等待 UI 应用结果（结果表/视图按钮可用），再留 5 s 让渲染稳定。
await wait(6000)
await screenshot('p65-04-solved.png')

/* ── 5. 结果视图：弯矩 M_z / 原始模型 ───────────────────────────── */
const viewTimings = []
for (const [id, label] of [
  ['struct.result.moment-mz', '弯矩 M_z'],
  ['struct.result.none', '原始模型'],
]) {
  const before = await frameNow()
  const clickMs = await page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button === null) throw new Error(`找不到结果视图按钮 ${commandId}`)
    const t = performance.now()
    button.click()
    return performance.now() - t
  }, id)
  const afterFrame = await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame((t) => resolve(t)))
      }),
  )
  const total = afterFrame - before
  viewTimings.push({ id, label, clickMs, total })
  diagnostic(`切「${label}」点击同步耗时（ms）`, clickMs.toFixed(1))
  diagnostic(`切「${label}」点击到 rAF×2（ms）`, total.toFixed(1))
  await wait(1200)
  if (id === 'struct.result.moment-mz') {
    await screenshot('p65-03-mz-result.png')
  }
}
expect(
  viewTimings.every((entry) => entry.total < 5000),
  '两个结果视图切换均在 5 s 内完成',
  viewTimings.map((entry) => `${entry.label} ${entry.total.toFixed(0)}ms`).join(' / '),
)

/* ── 6. 长任务与汇总 ─────────────────────────────────────────────── */
const allLongTasks = await longTasks()
const openLongTasks = allLongTasks.filter(
  (entry) => entry.start >= tSwitchPerf && entry.start <= tTreePerf,
)
const solveLongTasks = allLongTasks.filter(
  (entry) => entry.start >= tSolvePerf && entry.start <= tSolveDoneWall,
)
const canvasLongTasks = allLongTasks.filter(
  (entry) => entry.start >= tTreePerf && entry.start <= tCanvasPerf,
)
diagnostic('打开阶段（选择→左树）长任务条数', String(openLongTasks.length))
diagnostic('画布阶段（左树→画布可见）长任务条数', String(canvasLongTasks.length))
for (const entry of canvasLongTasks.filter((item) => item.duration >= 1000)) {
  note(
    `  画布阶段长任务：start ${entry.start.toFixed(0)} ms（相对导航）、dur ${entry.duration.toFixed(0)} ms`,
  )
}
for (const entry of openLongTasks.filter((item) => item.duration >= 1000)) {
  note(
    `  长任务：start ${entry.start.toFixed(0)} ms（相对导航）、dur ${entry.duration.toFixed(0)} ms`,
  )
}
diagnostic('求解阶段长任务条数', String(solveLongTasks.length))
for (const entry of solveLongTasks.filter((item) => item.duration >= 1000)) {
  note(
    `  长任务：start ${entry.start.toFixed(0)} ms（相对导航）、dur ${entry.duration.toFixed(0)} ms`,
  )
}
expect(
  openLongTasks.every((entry) => entry.duration < 1000),
  '打开阶段无 >1 s 主线程长任务',
  openLongTasks.filter((entry) => entry.duration >= 1000).length === 0
    ? '无'
    : `实测 ${openLongTasks.filter((entry) => entry.duration >= 1000).length} 条`,
)
// 求解阶段是否 >1 s 不设 PASS/FAIL 门槛：如实记录在报告里（不藏瓶颈）。

const repeatedStructState = network.filter(
  (entry) =>
    entry.phase === 'response' &&
    entry.url.includes('/api/struct/state') &&
    entry.t >= tSwitchWall,
).length
diagnostic('本次会话 /api/struct/state 响应次数（全部）', String(repeatedStructState))

const failed = checks.filter((check) => !check.pass)
expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.slice(0, 5).join(' | '))

note('')
note(
  `汇总：树就绪 ${treeReadyMs} ms、画布可见 ${canvasReadyMs} ms、左树展开 ` +
    `${expandClickMs.toFixed(1)}→rAF 完成、旋转 p50 ${p50 === null ? '—' : p50.toFixed(1)} / ` +
    `p95 ${p95 === null ? '—' : p95.toFixed(1)} ms、求解 ${solveResponses.length} 次共 ` +
    `${tSolveDoneWall - tSolveWall} ms、切视图 ` +
    viewTimings.map((entry) => `${entry.label} ${entry.total.toFixed(0)}`).join(' / ') +
    ' ms。',
)
note(`约束：${checks.length - failed.length}/${checks.length} 条断言通过；控制台错误 ${consoleErrors.length} 条`)

writeFileSync(
  resolve(SHOT, 'p65-verify-log.txt'),
  `${log.join('\n')}\n`,
)
writeFileSync(
  resolve(SHOT, 'p65-metrics.json'),
  `${JSON.stringify(
    {
      treeReadyMs,
      canvasReadyMs,
      memberGroupCount,
      nodeGroupCount,
      expandClickMs,
      rotationMs,
      p50,
      p95,
      solveRequests: solveRequests.length,
      solveResponses: solveResponses.map((entry) => ({ bytes: entry.bytes })),
      solveTotalMs: tSolveDoneWall - tSolveWall,
      serverElapsedMs,
      maxDisplacementMm: maxDisplacement === null ? null : maxDisplacement * 1000,
      maxDisplacementCase,
      caseNames,
      endForceCount,
      viewTimings,
      diagnostics,
      consoleErrors,
      checks,
    },
    null,
    2,
  )}\n`,
)
if (failed.length > 0) process.exitCode = 1
await browser.close()
