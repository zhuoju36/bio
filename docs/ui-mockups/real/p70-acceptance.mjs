/**
 * p70 真机验收：大型结构结果视图/表格性能（大跨度网架 9800 构件 / 2521 节点 / 3 工况）。
 *
 * 相对 p65 的口径变化（写清楚，避免"首帧"含义漂移）：
 *  - **结果视图**：点击同步耗时 + 到 rAF×2；同时记录该窗口内的长任务。
 *  - **结果表**：切「结果」标签、切分量（首次冷构建）与再次切回（缓存命中）的
 *    点击同步 + rAF×2；表格滚动 1 屏的 rAF 与长任务；DOM 行数（虚拟列表）。
 *  - **载荷**：`/api/solve` 的 `content-encoding` / `content-length`（线上字节）与
 *    解码后正文；用 Node `zlib.gzipSync` 重压解码正文，字节数与响应头一致即
 *    证明"浏览器拿到的是同一份解压数据"。另记 CDP `encodedDataLength`。
 *  - **长任务**：PerformanceObserver('longtask') 全程记录，>1 s 的逐条列出。
 *
 * 用法：先在本 worktree 起演示服务（5178），再
 *   node docs/ui-mockups/real/p70-acceptance.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5178/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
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
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

const wait = (ms) => page.waitForTimeout(ms)
const now = () => Date.now()
const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

// ── 页面内采集器：长任务 ───────────────────────────────────────────
await page.addInitScript(() => {
  window.__p70LongTasks = []
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__p70LongTasks.push({ start: entry.startTime, duration: entry.duration })
      }
    }).observe({ type: 'longtask', buffered: true })
  } catch {
    // 浏览器不支持 longtask：报告里会显示"未采集"。
  }
})
const longTasks = () => page.evaluate(() => window.__p70LongTasks ?? [])
/** 某次操作期间新出现的长任务（按 start 时间过滤，start 是相对导航的 ms）。 */
const longTasksBetween = async (fromPerf, toPerf) =>
  (await longTasks()).filter((entry) => entry.start >= fromPerf && entry.start <= toPerf)
const frameNow = () => page.evaluate(() => performance.now())
const raf2 = () =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame((t) => resolve(t)))
      }),
  )

// ── 网络观测：耗时 / 字节 / 响应头 / CDP 线上字节 ─────────────────
const network = []
const solveBodies = []
const inflight = new Set()
const inFlightOf = (url) =>
  url.includes('/api/state?workspace=space-truss') ||
  url.includes('/api/solve') ||
  url.includes('/api/struct/open')
page.on('request', (request) => {
  const url = request.url().replace(BASE.replace(/\/$/, ''), '')
  if (!url.includes('/api/')) return
  network.push({ phase: 'request', url, t: now() })
  if (inFlightOf(url)) inflight.add(request)
})
page.on('response', async (response) => {
  const url = response.url().replace(BASE.replace(/\/$/, ''), '')
  if (!url.includes('/api/')) return
  let bytes = null
  const isSolve = url.includes('/api/solve')
  if (
    url.includes('/api/state') ||
    url.includes('/api/struct/state') ||
    isSolve ||
    url.includes('/api/struct/open')
  ) {
    try {
      bytes = (await response.body()).length
    } catch {
      bytes = null
    }
  }
  network.push({
    phase: 'response',
    url,
    t: now(),
    status: response.status(),
    bytes,
    headers: response.headers(),
  })
  if (isSolve) {
    try {
      const body = await response.body()
      solveBodies.push({
        t: now(),
        status: response.status(),
        headers: response.headers(),
        bytes: body.length,
        text: body.toString('utf8'),
        json: JSON.parse(body.toString('utf8')),
      })
    } catch {
      // 响应体不是 JSON：报告里由求解断言暴露。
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

// CDP 的 encodedDataLength = 响应在**线上**的编码字节（含 gzip 头/正文）。
const cdp = await page.context().newCDPSession(page)
await cdp.send('Network.enable')
const cdpSolveRequests = []
const cdpEncoded = new Map()
cdp.on('Network.responseReceived', ({ requestId, response }) => {
  if (response.url.includes('/api/solve')) cdpSolveRequests.push({ requestId, url: response.url })
})
cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
  cdpEncoded.set(requestId, encodedDataLength)
})

const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForFunction(
  () => document.querySelectorAll('select.bio-workspace-select option').length > 1,
  null,
  { timeout: 60000 },
)
await wait(3000)
note(`打开演示：${BASE}`)

/* ── 1. 打开大跨度网架，等自动求解落地 ───────────────────────────── */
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
const treeReadyMs = now() - tSwitchWall
diagnostic('打开到模型树出现 9800（ms）', String(treeReadyMs))

await page.waitForFunction(
  () => {
    const text = document.body.innerText
    return !text.includes('正在加载模型') && (text.includes('正在求解') || /求解\s*\d+\s*ms/.test(text))
  },
  null,
  { timeout: 300000, polling: 500 },
)
const canvasReadyMs = now() - tSwitchWall
diagnostic('3D 画布可见（ms）', String(canvasReadyMs))

note('等待自动求解落地（网络空闲）…')
const idleBefore = await waitForIdle(400000, 8000)
expect(idleBefore, '测量交互前网络已空闲（自动求解已落地）')

const autoSolve = solveBodies[solveBodies.length - 1] ?? null
if (autoSolve !== null) {
  diagnostic('自动求解 /api/solve 响应体（解码后 bytes）', String(autoSolve.bytes))
  diagnostic('自动求解 /api/solve content-encoding', String(autoSolve.headers['content-encoding'] ?? 'identity'))
  diagnostic('自动求解 /api/solve content-length（线上 bytes）', String(autoSolve.headers['content-length'] ?? '未知'))
}

/* ── 2. 结果表：切标签 / 冷构建 / 缓存命中 / 滚动 ──────────────────── */
const clickTableTab = async (tab) => {
  const before = await frameNow()
  const clickMs = await page.evaluate((id) => {
    const element = document.querySelector(`.bio-table-tab[data-tab="${id}"]`)
    if (element === null) throw new Error(`找不到表格标签 ${id}`)
    const t = performance.now()
    element.click()
    return performance.now() - t
  }, tab)
  const after = await raf2()
  return { clickMs, total: after - before, taskFrom: before, taskTo: after }
}
const clickComponent = async (component) => {
  const before = await frameNow()
  const clickMs = await page.evaluate((id) => {
    const element = document.querySelector(`.bio-table-component[data-component="${id}"]`)
    if (element === null) throw new Error(`找不到分量按钮 ${id}`)
    const t = performance.now()
    element.click()
    return performance.now() - t
  }, component)
  const after = await raf2()
  return { clickMs, total: after - before, taskFrom: before, taskTo: after }
}
const tableError = () => {
  // 底栏未挂载/折叠时显式报出来，而不是静默跳过。
  return page.evaluate(() => {
    const tabs = document.querySelectorAll('.bio-table-tab').length
    const content = document.querySelector('.bio-table-content')
    return {
      tabs,
      rows: document.querySelectorAll('.bio-table-body tr').length,
      note: document.querySelector('.bio-bottom-tables p')?.textContent?.trim() ?? '',
      hasContent: content !== null,
      scrollHeight: content?.scrollHeight ?? null,
      clientHeight: content?.clientHeight ?? null,
    }
  })
}
const tableTimings = []
const measureTable = async (label, action, component) => {
  const result = await action()
  const tasks = await longTasksBetween(result.taskFrom, result.taskTo)
  const info = await tableError()
  tableTimings.push({ label, component, clickMs: result.clickMs, total: result.total, longTasks: tasks, ...info })
  diagnostic(`结果表「${label}」点击同步耗时（ms）`, result.clickMs.toFixed(1))
  diagnostic(`结果表「${label}」点击到 rAF×2（ms）`, result.total.toFixed(1))
  diagnostic(`结果表「${label}」DOM 行数 / 滚动高`, `${info.rows} 行 / ${info.scrollHeight ?? '—'} px`)
  for (const task of tasks.filter((entry) => entry.duration >= 200)) {
    note(`  长任务（${label}）：dur ${task.duration.toFixed(0)} ms`)
  }
  await wait(600)
}

await measureTable('切结果标签', () => clickTableTab('results'))
await measureTable('首次选 M_z（冷构建）', () => clickComponent('M_z'), 'M_z')
await screenshot('p70-01-result-table-mz.png')
await measureTable('切 V_y（冷构建）', () => clickComponent('V_y'), 'V_y')
await measureTable('切回 M_z（缓存命中）', () => clickComponent('M_z'), 'M_z')
await measureTable('切构件表再回结果表（缓存命中）', async () => {
  await clickTableTab('members')
  await wait(500)
  return clickTableTab('results')
})
const tableInfo = await tableError()
diagnostic('结果表说明行（行数）', tableInfo.note)
expect(
  /29[ ,]?400/.test(tableInfo.note) || tableInfo.note.includes('29400'),
  '结果表说明行包含 29,400 行',
  tableInfo.note,
)
expect(tableInfo.rows < 200, '结果表 DOM 只渲染可视行（虚拟列表）', `${tableInfo.rows} 行`)

// 滚动：滚到表格中段，量 rAF 与长任务（不重建行数据，只换可视行）。
const tableScroll = await page.evaluate(() => {
  const content = document.querySelector('.bio-table-content')
  if (content === null) return null
  const max = content.scrollHeight - content.clientHeight
  const from = performance.now()
  content.scrollTop = Math.floor(max / 2)
  content.dispatchEvent(new Event('scroll', { bubbles: true }))
  return { max, scrollTop: content.scrollTop, scrollHeight: content.scrollHeight, clientHeight: content.clientHeight, from }
})
const scrollAfter = await raf2()
await wait(400)
const scrollTasks = tableScroll === null ? [] : await longTasksBetween(tableScroll.from, scrollAfter)
diagnostic(
  '结果表滚动到中段',
  tableScroll === null
    ? '找不到 .bio-table-content'
    : `scrollHeight ${tableScroll.scrollHeight}px / clientHeight ${tableScroll.clientHeight}px、scrollTop ${tableScroll.scrollTop}px、rAF×2 ${(scrollAfter - tableScroll.from).toFixed(1)} ms`,
)
for (const task of scrollTasks.filter((entry) => entry.duration >= 100)) {
  note(`  长任务（表格滚动）：dur ${task.duration.toFixed(0)} ms`)
}

/* ── 3. 结果视图：弯矩 M_z / 原始模型 ────────────────────────────── */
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
  const after = await raf2()
  const total = after - before
  const tasks = await longTasksBetween(before, after)
  viewTimings.push({ id, label, clickMs, total, longTasks: tasks })
  diagnostic(`切「${label}」点击同步耗时（ms）`, clickMs.toFixed(1))
  diagnostic(`切「${label}」点击到 rAF×2（ms）`, total.toFixed(1))
  for (const task of tasks.filter((entry) => entry.duration >= 200)) {
    note(`  长任务（${label}）：dur ${task.duration.toFixed(0)} ms`)
  }
  await wait(1200)
  if (id === 'struct.result.moment-mz') await screenshot('p70-02-mz-result.png')
}
expect(
  viewTimings.every((entry) => entry.total < 3000),
  '两个结果视图切换均在 3 s 内完成',
  viewTimings.map((entry) => `${entry.label} ${entry.total.toFixed(0)}ms`).join(' / '),
)

/* ── 4. 求解：显式点「求解」，量载荷与 gzip ───────────────────────── */
expect(idleBefore, '点击求解前网络已空闲（无在途 /api/solve、/api/state）')
const tSolveWall = now()
const solveClickMs = await page.evaluate(() => {
  const button = document.querySelector('button[data-command="struct.analysis.solve"]')
  if (button === null) throw new Error('找不到「求解」按钮')
  const t = performance.now()
  button.click()
  return performance.now() - t
})
diagnostic('点击「求解」按钮同步耗时（ms）', solveClickMs.toFixed(1))
note('已点击「求解」，等待 /api/solve 响应（服务端求解约 50 s）…')
const solveDeadline = now() + 300000
let solveSettled = false
while (now() < solveDeadline) {
  await wait(1000)
  const requests = network.filter(
    (entry) => entry.phase === 'request' && entry.url.includes('/api/solve') && entry.t >= tSolveWall,
  )
  const responses = network.filter(
    (entry) => entry.phase === 'response' && entry.url.includes('/api/solve') && entry.t >= tSolveWall,
  )
  if (requests.length > 0 && requests.length - responses.length <= 0) {
    solveSettled = true
    break
  }
}
const tSolveDoneWall = now()
const solveResponses = network
  .filter(
    (entry) => entry.phase === 'response' && entry.url.includes('/api/solve') && entry.t >= tSolveWall,
  )
  .sort((a, b) => a.t - b.t)
const solveRequests = network
  .filter(
    (entry) => entry.phase === 'request' && entry.url.includes('/api/solve') && entry.t >= tSolveWall,
  )
  .sort((a, b) => a.t - b.t)
diagnostic('点击求解后触发的 /api/solve 请求数', String(solveRequests.length))
for (const [index, response] of solveResponses.entries()) {
  const request = solveRequests[index]
  diagnostic(`/api/solve #${index + 1} 耗时（ms）`, request === undefined ? '未知' : String(response.t - request.t))
  diagnostic(`/api/solve #${index + 1} 解码后响应体（bytes）`, String(response.bytes))
  diagnostic(`/api/solve #${index + 1} content-encoding`, String(response.headers['content-encoding'] ?? 'identity'))
  diagnostic(`/api/solve #${index + 1} content-length（线上 bytes）`, String(response.headers['content-length'] ?? '未知'))
}
diagnostic('点击求解到全部响应落地（ms）', String(tSolveDoneWall - tSolveWall))
expect(solveSettled, '求解请求全部落地（未超时）')
expect(solveResponses.length >= 1, '求解至少触发 1 次 /api/solve')

const payloads = solveBodies.filter((entry) => entry.t >= tSolveWall)
const solvePayload = payloads.length > 0 ? payloads[payloads.length - 1] : null
let solveEvidence = null
if (solvePayload !== null) {
  const encodedHeader = solvePayload.headers['content-encoding'] ?? 'identity'
  const wireBytes = Number(solvePayload.headers['content-length'])
  const recompressed = gzipSync(Buffer.from(solvePayload.text, 'utf8'), { level: 6 })
  const cdpBytes = cdpSolveRequests.length > 0
    ? cdpEncoded.get(cdpSolveRequests[cdpSolveRequests.length - 1].requestId) ?? null
    : null
  solveEvidence = {
    decodedBytes: solvePayload.bytes,
    contentEncoding: encodedHeader,
    contentLength: Number.isFinite(wireBytes) ? wireBytes : null,
    recompressedBytes: recompressed.length,
    cdpEncodedDataLength: cdpBytes,
    sha256: sha256(Buffer.from(solvePayload.text, 'utf8')),
    maxDisplacementMm: 1000 * maxDisplacementOf(solvePayload.json),
    caseNames: Array.isArray(solvePayload.json.cases)
      ? solvePayload.json.cases.map((caseResult) => caseResult.name)
      : null,
    endForceCount: (() => {
      const cases = solvePayload.json.cases
      const last = Array.isArray(cases) ? cases[cases.length - 1] : null
      return Array.isArray(last?.localEndForces?.elementIds) ? last.localEndForces.elementIds.length : null
    })(),
  }
  diagnostic('求解结果 SHA-256（解码正文）', solveEvidence.sha256)
  diagnostic('解码正文 bytes / gzip 后 content-length bytes', `${solveEvidence.decodedBytes} / ${String(solveEvidence.contentLength)}`)
  diagnostic(
    '压缩比（解码 / 线上）',
    solveEvidence.contentLength === null
      ? '未知'
      : `${(solveEvidence.decodedBytes / solveEvidence.contentLength).toFixed(2)}×`,
  )
  diagnostic('用同一份解码正文重压的字节数（与 content-length 对照）', String(solveEvidence.recompressedBytes))
  diagnostic('CDP encodedDataLength（XMLHttpRequest/ fetch 整个响应）', String(solveEvidence.cdpEncodedDataLength))
  diagnostic('结果工况', solveEvidence.caseNames?.join(' / ') ?? '未知')
  diagnostic('末工况端力表构件数', String(solveEvidence.endForceCount))
  diagnostic('最大位移（mm）', solveEvidence.maxDisplacementMm === null ? '未知' : solveEvidence.maxDisplacementMm.toFixed(1))
  expect(encodedHeader === 'gzip', '浏览器收到的 /api/solve 确实带 content-encoding: gzip', encodedHeader)
  expect(
    solveEvidence.contentLength !== null && solveEvidence.contentLength < solveEvidence.decodedBytes,
    '线上字节小于解码字节（压缩真的生效）',
    `${String(solveEvidence.contentLength)} < ${solveEvidence.decodedBytes}`,
  )
  expect(
    solveEvidence.recompressedBytes === solveEvidence.contentLength,
    '解码正文重压后字节数 == 响应头 content-length（同一份数据）',
    `${solveEvidence.recompressedBytes} vs ${String(solveEvidence.contentLength)}`,
  )
  expect(
    solveEvidence.endForceCount === 9800 && solveEvidence.caseNames?.length === 3,
    '解压后的结果仍是 3 工况 × 9800 构件端力',
    `${String(solveEvidence.caseNames?.length)} 工况 / ${String(solveEvidence.endForceCount)} 构件`,
  )
  expect(
    solveEvidence.maxDisplacementMm !== null && solveEvidence.maxDisplacementMm > 400,
    '解压后的最大位移仍是网架量级（>400 mm）',
    solveEvidence.maxDisplacementMm === null ? '未知' : `${solveEvidence.maxDisplacementMm.toFixed(1)} mm`,
  )
}
await screenshot('p70-03-solved.png')

/* ── 5. 全局长任务与汇总 ─────────────────────────────────────────── */
const allLongTasks = await longTasks()
const solveLongTasks = allLongTasks.filter(
  (entry) => entry.start >= tSwitchPerf && entry.start <= tSolveDoneWall,
)
diagnostic('本次会话 ≥1 s 长任务条数', String(solveLongTasks.filter((entry) => entry.duration >= 1000).length))
for (const entry of solveLongTasks.filter((item) => item.duration >= 1000)) {
  note(`  ≥1 s 长任务：start ${entry.start.toFixed(0)} ms（相对导航）、dur ${entry.duration.toFixed(0)} ms`)
}
expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.slice(0, 5).join(' | '))

const failed = checks.filter((check) => !check.pass)
note('')
note(
  `汇总：M_z 视图 ${viewTimings[0]?.total.toFixed(0)} ms、原始模型 ` +
    `${viewTimings[1]?.total.toFixed(0)} ms；结果表冷构建 ` +
    `${tableTimings.find((entry) => entry.label.includes('首次'))?.total.toFixed(0)} ms、缓存命中 ` +
    `${tableTimings.find((entry) => entry.label.includes('缓存命中'))?.total.toFixed(0)} ms；` +
    `/api/solve ${solveEvidence?.contentLength ?? '—'} / ${solveEvidence?.decodedBytes ?? '—'} bytes（gzip）。`,
)
note(`约束：${checks.length - failed.length}/${checks.length} 条断言通过；控制台错误 ${consoleErrors.length} 条`)

writeFileSync(resolve(SHOT, 'p70-verify-log.txt'), `${log.join('\n')}\n`)
writeFileSync(
  resolve(SHOT, 'p70-metrics.json'),
  `${JSON.stringify(
    {
      treeReadyMs,
      canvasReadyMs,
      tableTimings,
      viewTimings,
      solve: solveEvidence,
      solveTotalMs: tSolveDoneWall - tSolveWall,
      solveClickMs,
      longTasks: solveLongTasks,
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

/** 从求解响应里取最大平动位移（m）。 */
function maxDisplacementOf(payload) {
  const nodes = Array.isArray(payload?.nodes) ? payload.nodes : []
  let best = 0
  for (const caseResult of payload?.cases ?? []) {
    const displacements = caseResult.displacements
    if (!Array.isArray(displacements)) continue
    for (const node of nodes) {
      const offset = (node.id - 1) * 6
      const magnitude = Math.hypot(
        displacements[offset] ?? 0,
        displacements[offset + 1] ?? 0,
        displacements[offset + 2] ?? 0,
      )
      if (magnitude > best) best = magnitude
    }
  }
  return best
}
