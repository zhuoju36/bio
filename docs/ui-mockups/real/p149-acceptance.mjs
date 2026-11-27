/**
 * P149 真机验收：跨间线荷载内力图（均布 → 二次弯矩 / 梯形 → 三次弯矩）
 * + 端力闭包 + 弯矩零点分段纯色。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p149-acceptance.mjs
 *
 * 覆盖：
 *   ① 加载最小示例「简支梁-线荷载」（6 m 简支梁、300×600、Q355）；
 *   ② 解「恒载」（q=−10 kN/m local-z）→ 结果「弯矩 M_y」：构件**没有被跳过**
 *      （pure function 直接取到 stations），L/2 = qL²/8 = 45 kN·m，
 *      跨中与两端连线的差 >> 0（图线不是直线）；截图 p149-01；
 *   ③ 解「活载」（q=−5→−15 kN/m local-z）→ 三次弯矩，L/2 = 45 kN·m、
 *      L/4 = 30.9375 kN·m（手算）；跨中与端部闭合误差记录；截图 p149-02；
 *   ④ 解「端弯矩」（my=+40/−40 kN·m）→ 弯矩零点在 L/2，`splitStationsAtZero`
 *      两段、两段共享零点；截图 p149-03；
 *   ⑤ 汇总：六分量闭合误差、采样点数、跳过数、notes 不出现"不闭合"；
 *   ⑥ 浏览器控制台 0 非预期 error、页面无意外 4xx/5xx。
 *
 * 服务用 `/tmp/p149-*` 隔离，退出即清理；端口 5210（与 p148 的 5209 错开）。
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
const PORT = Number(process.env.BIO_P149_PORT ?? 5210)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p149-beam-data'
const WORKSPACE_DIR = '/tmp/p149-beam-workspace'
const WORKSPACE_NAME = '简支梁-线荷载'
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p149-verify-log.txt')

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
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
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
  const treeText = await page.locator('body').innerText().catch(() => '')
  expect(/节点\s*2/.test(treeText), '简支梁已加载（节点 2）', treeText.slice(0, 60).replace(/\n/g, ' '))
  expect(/框架\s*1/.test(treeText), '简支梁已加载（框架 1）', treeText.slice(0, 60).replace(/\n/g, ' '))

  const closeDialog = async () => {
    const close = page.locator('.bio-dialog .bio-dialog-close').first()
    if ((await close.count()) > 0) await close.click()
    await wait(300)
  }
  const solveCase = async (name) => {
    const response = page.waitForResponse(
      (item) =>
        item.url().includes('/api/solve') &&
        item.request().method() === 'POST' &&
        item.status() === 200,
      { timeout: 120_000 },
    )
    await page.locator('.bio-case-node', { hasText: name }).first().click()
    await wait(500)
    await closeDialog()
    await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).first().click()
    await wait(300)
    const command = page.locator('[data-command="struct.analysis.solve-case"]').first()
    expect(await command.isEnabled(), `「${name}」选中后「求解选中工况」可用`)
    await command.click()
    const settled = await response
    expect(settled.status() === 200, `「${name}」/api/solve 200`)
    for (let index = 0; index < 80; index += 1) {
      const ready = await page.evaluate(async (caseName) => {
        const storeModule = await import('/plugins/bio-plugin-struct/store.js')
        return storeModule.store.caseName === caseName && storeModule.store.activeCase() !== null
      }, name)
      if (ready) return true
      await wait(250)
    }
    return false
  }
  const showMomentView = async () => {
    await page.locator('.bio-shell-ribbon-tab', { hasText: '结果' }).first().click()
    await wait(300)
    const button = page.locator('[data-command="struct.result.moment-my"]').first()
    expect((await button.count()) === 1, '结果页有「弯矩 M_y」按钮')
    await button.click()
    await wait(1200)
  }

  /**
   * 用视口同一套纯函数复算当前工况的弯矩图：
   *  - `memberLineLoads` / `expandCaseLoads` 取分布；
   *  - `forceViewFor` 走解析或线性路径；
   *  - `splitStationsAtZero` 验证零点分段；
   *  - 六个分量在 x=L 的闭合误差（绝对值，N / N·m）。
   */
  const readForceState = () =>
    page.evaluate(async () => {
      const storeModule = await import('/plugins/bio-plugin-struct/store.js')
      const loads = await import('/plugins/bio-plugin-struct/loads.js')
      const geometry = await import('/plugins/bio-plugin-struct/geometry.js')
      const store = storeModule.store
      const caseResult = store.activeCase()
      const table = caseResult?.localEndForces ?? null
      const members = store.geometry?.members ?? []
      const member = members.find((item) => item.id === 1 && Array.isArray(item.from))
      if (table === null || member === undefined) {
        return { error: '缺少端力表或构件 #1' }
      }
      const basis = geometry.memberBasis(member.from, member.to, member.bDir)
      const length = basis.length
      const expanded = loads.expandCaseLoads(store.document, store.caseName)
      const lineLoads = expanded.entries.filter(
        (entry) => entry.load?.kind === 'line' && entry.load.member === member.id,
      )
      const distributed = loads.memberLineLoads(expanded.entries, member.id, basis, length)
      const endIndex = loads.buildEndForceIndex(table)
      const hasLineLoad = lineLoads.length > 0
      const view = hasLineLoad
        ? loads.forceViewFor(table, member.elementId, 'momentY', 16, endIndex, {
            distributed,
            length,
          })
        : loads.forceViewFor(table, member.elementId, 'momentY', 10, endIndex)
      const forces = loads.sectionForcesFromTuple(
        loads.localElementEndForces(table, member.elementId, endIndex).tuple ?? [],
      )
      const closure = {}
      if (forces !== null) {
        for (const component of ['N', 'Vy', 'Vz', 'T', 'My', 'Mz']) {
          const sampled = hasLineLoad
            ? loads.internalForceSamples(table, member.elementId, component, 16, endIndex, {
                distributed,
                length,
              })
            : loads.internalForceSamples(table, member.elementId, component, 10, endIndex)
          closure[component] =
            sampled.stations === null
              ? null
              : Math.abs(sampled.stations[sampled.stations.length - 1].value - forces.j[component])
        }
      }
      const stations = view.stations
      const compressed =
        hasLineLoad || stations === null ? stations : loads.compressLinearStations(stations)
      const strips =
        view.strips !== null && view.strips !== undefined
          ? view.strips
          : compressed === null
            ? null
            : loads.splitStationsAtZero(compressed)
      const nearest = (fraction) => {
        let best = null
        for (const station of stations ?? []) {
          if (best === null || Math.abs(station.s - fraction) < Math.abs(best.s - fraction)) best = station
        }
        return best
      }
      const mid = nearest(0.5)
      const quarter = nearest(0.25)
      const first = stations?.[0] ?? null
      const last = stations?.[stations.length - 1] ?? null
      const linearMid = first !== null && last !== null ? (first.value + last.value) / 2 : null
      const zeroFractions = []
      for (const strip of strips ?? []) {
        for (const station of strip.stations) {
          if (station.value === 0 && station.s > 1e-6 && station.s < 1 - 1e-6) {
            zeroFractions.push(Number(station.s.toFixed(9)))
          }
        }
      }
      // 有跨间荷载的构件里，有多少根被闭合/数据校验拒绝（本模型只有 1 根）。
      let skipped = 0
      for (const id of new Set(lineLoads.map((entry) => entry.load.member))) {
        const row = members.find((item) => item.id === id && Array.isArray(item.from))
        if (row === undefined) {
          skipped += 1
          continue
        }
        const rowBasis = geometry.memberBasis(row.from, row.to, row.bDir)
        const rowDistributed = loads.memberLineLoads(expanded.entries, id, rowBasis, rowBasis.length)
        const sampled = loads.forceViewFor(table, row.elementId, 'momentY', 16, endIndex, {
          distributed: rowDistributed,
          length: rowBasis.length,
        })
        if (sampled.stations === null) skipped += 1
      }
      return {
        caseName: store.caseName,
        view: store.resultView,
        hasLineLoad,
        length,
        error: view.error,
        maxAbs: view.maxAbs,
        stationCount: stations?.length ?? 0,
        compressedCount: compressed?.length ?? 0,
        stripCount: strips?.length ?? 0,
        stripSigns: (strips ?? []).map((strip) => strip.sign),
        zeroFractions,
        mid: mid === null ? null : { s: mid.s, value: mid.value },
        quarter: quarter === null ? null : { s: quarter.s, value: quarter.value },
        first: first === null ? null : { s: first.s, value: first.value },
        last: last === null ? null : { s: last.s, value: last.value },
        linearMid,
        closure,
        skipped,
        lineLoadCount: lineLoads.length,
        distributed,
        warnings: distributed.warnings,
        notes: document.querySelector('.bio-viewport-notices')?.innerText ?? '',
      }
    })

  const cases = [
    {
      name: '恒载',
      expectedMidAbs: 45_000,
      expectedQuarterAbs: 33_750,
      screenshot: 'p149-01-udl-moment.png',
    },
    {
      name: '活载',
      expectedMidAbs: 45_000,
      expectedQuarterAbs: 30_937.5,
      screenshot: 'p149-02-trapezoid-moment.png',
    },
  ]

  for (const item of cases) {
    expect(await solveCase(item.name), `「${item.name}」求解完成`)
    await wait(800)
    await showMomentView()
    const state = await readForceState()
    expect(state.error === null, `「${item.name}」构件未被跳过（stations 非 null）`, String(state.error))
    expect(state.view === 'momentY', `「${item.name}」当前结果视图 = momentY`, String(state.view))
    expect(state.hasLineLoad === true, `「${item.name}」识别到跨间线荷载`, `lineLoadCount=${state.lineLoadCount}`)
    expect(state.stationCount >= 17, `「${item.name}」解析采样 ≥ 17 点`, `stationCount=${state.stationCount}`)
    expect(state.skipped === 0, `「${item.name}」跳过数 = 0`, `skipped=${state.skipped}`)
    const midAbs = state.mid === null ? Number.NaN : Math.abs(state.mid.value)
    const midError = Math.abs(midAbs - item.expectedMidAbs) / item.expectedMidAbs
    expect(midError < 1e-6, `「${item.name}」L/2 弯矩 = ${item.expectedMidAbs / 1000} kN·m`, `${state.mid?.value}（相对误差 ${midError.toExponential(2)}）`)
    const quarterAbs = state.quarter === null ? Number.NaN : Math.abs(state.quarter.value)
    const quarterError = Math.abs(quarterAbs - item.expectedQuarterAbs) / item.expectedQuarterAbs
    expect(quarterError < 1e-6, `「${item.name}」L/4 弯矩 = ${item.expectedQuarterAbs / 1000} kN·m`, `${state.quarter?.value}（相对误差 ${quarterError.toExponential(2)}）`)
    // 图线不是直线：跨中值离两端连线至少 1 kN·m。
    const curvature = state.linearMid === null ? 0 : Math.abs(state.mid.value - state.linearMid)
    expect(curvature > 1000, `「${item.name}」弯矩图不是直线（跨中与端部连线差 > 1 kN·m）`, `${curvature.toFixed(1)} N·m`)
    const noteText = state.notes.replace(/\n+/g, ' | ')
    expect(!noteText.includes('不闭合'), `「${item.name}」notes 没有闭合失败提示`, noteText.slice(0, 120))
    note(
      `${item.name}：端点=${state.first?.value}/${state.last?.value} N·m、` +
        `L/2=${state.mid?.value} N·m、L/4=${state.quarter?.value} N·m、` +
        `采样 ${state.stationCount} 点、压缩后 ${state.compressedCount} 点、分段 ${state.stripCount}、跳过 ${state.skipped}`,
    )
    const closureParts = Object.entries(state.closure ?? {}).map(
      ([component, error]) => `${component}=${error === null ? 'null' : error.toExponential(2)}`,
    )
    note(`  x=L 闭合误差（N / N·m）：${closureParts.join('、')}`)
    expect(
      Object.values(state.closure ?? {}).every(
        (error) => typeof error === 'number' && error < 1e-4,
      ),
      `「${item.name}」六分量 x=L 闭合误差 < 1e-4`,
      closureParts.join('、'),
    )
    await page.screenshot({ path: resolve(HERE, item.screenshot) })
    note(`  截图：${resolve(HERE, item.screenshot)}`)
  }

  /* ── 端弯矩：零点在 L/2，splitStationsAtZero 两段 ── */
  expect(await solveCase('端弯矩'), '「端弯矩」求解完成')
  await wait(800)
  await showMomentView()
  const zeroState = await readForceState()
  expect(zeroState.error === null, '「端弯矩」构件未被跳过', String(zeroState.error))
  expect(zeroState.hasLineLoad === false, '「端弯矩」没有跨间线荷载（走线性路径）')
  expect(zeroState.stationCount === 11, '「端弯矩」线性采样 11 点', `stationCount=${zeroState.stationCount}`)
  expect(zeroState.stripCount === 2, '「端弯矩」弯矩零点切成两段', `stripCount=${zeroState.stripCount}（signs=${zeroState.stripSigns.join('/')}）`)
  expect(zeroState.stripSigns.length === 2 && zeroState.stripSigns[0] !== zeroState.stripSigns[1], '两段符号相反（纯色两侧）', zeroState.stripSigns.join('/'))
  // 零点作为两段共享端点，会在每段各出现一次（同一 s，去重后 1 个位置）。
  expect(
    zeroState.zeroFractions.length === 2 &&
      zeroState.zeroFractions.every((s) => Math.abs(s - 0.5) < 1e-9),
    '零点在 L/2（s=0.5）且为两段共享端点',
    zeroState.zeroFractions.join(','),
  )
  expect(
    zeroState.first !== null &&
      zeroState.last !== null &&
      Math.abs(Math.abs(zeroState.first.value) - 40_000) < 1e-6 &&
      Math.abs(Math.abs(zeroState.last.value) - 40_000) < 1e-6 &&
      zeroState.first.value * zeroState.last.value < 0,
    '两端弯矩 = ±40 kN·m（异号）',
    `${zeroState.first?.value} / ${zeroState.last?.value}`,
  )
  expect(
    Math.abs(zeroState.mid.value) < 1e-6,
    '跨中弯矩 = 0',
    String(zeroState.mid?.value),
  )
  const zeroClosure = Object.entries(zeroState.closure ?? {}).map(
    ([component, error]) => `${component}=${error === null ? 'null' : error.toExponential(2)}`,
  )
  note(
    `端弯矩：端点 ${zeroState.first?.value} / ${zeroState.last?.value} N·m、跨中 ${zeroState.mid?.value} N·m、` +
      `零点 s=${zeroState.zeroFractions.join(',')}、分段 ${zeroState.stripCount}（${zeroState.stripSigns.join('/')}）`,
  )
  note(`  x=L 闭合误差（N / N·m）：${zeroClosure.join('、')}`)
  await page.screenshot({ path: resolve(HERE, 'p149-03-zero-split.png') })
  note(`  截图：${resolve(HERE, 'p149-03-zero-split.png')}`)

  /* ── 汇总 / 错误 ── */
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
