/**
 * P148 真机验收：结果页独立「框架应力」分组 + 四个分量按钮 + 按截面应力着色云图。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p148-acceptance.mjs
 *
 * 覆盖：
 *   ① 加载三层框架示例（75 构件），只求解「恒载」；
 *   ② 结果页出现「框架应力」按钮；点开后 `GET /api/struct/frame-stress?case=恒载`
 *      返回 200，payload `units: 'Pa'`、`members` 非空；
 *   ③ 四个分量（轴向 / y 向剪 / z 向剪 / 冯米斯）逐一切换：store 分量、图例标题、
 *      图例刻度（3 位有效数字 MPa）与 payload 的 min/max 一致；截图 p148-01…04；
 *   ④ 手算对拍：取一根柱（500×500、A = b·h），用端力 `local[0]` 算 `N/A`，
 *      与 payload 的 `member.i.axial` 相对误差 < 1e-9；
 *   ⑤ 锁定模型（POST /api/struct/lock）后端点仍 200、切分量仍可用（只读语义）；
 *   ⑥ 浏览器控制台 0 非预期 error、页面无意外 4xx/5xx。
 *
 * 服务用 `/tmp/p148-*` 隔离，退出即清理；端口 5209（与 p147 的 5208 错开）。
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P148_PORT ?? 5209)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p148-frame-data'
const WORKSPACE_DIR = '/tmp/p148-frame-workspace'
const PROJECT_DIR = resolve(WORKSPACE_DIR, '三层框架示例')
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p148-verify-log.txt')

const COMPONENTS = [
  ['axial', '轴向应力', 'p148-01-axial.png', 'axial'],
  ['shearY', 'y 向剪应力', 'p148-02-sheary.png', 'shear-y'],
  ['shearZ', 'z 向剪应力', 'p148-03-shearz.png', 'shear-z'],
  ['vonMises', '冯米斯应力', 'p148-04-vonmises.png', 'von-mises'],
]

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
      decodeURIComponent(response.url()).includes('三层框架示例'),
    { timeout: 60_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: '三层框架示例' })
  await projectState.catch(() => {})
  await wait(3000)
  const treeText = await page.locator('.bio-panel-body').first().innerText().catch(() => '')
  expect(/节点\s*36/.test(treeText), '三层框架已加载（节点 36）', treeText.slice(0, 40).replace(/\n/g, ' '))

  const closeDialog = async () => {
    const close = page.locator('.bio-dialog .bio-dialog-close').first()
    if ((await close.count()) > 0) await close.click()
    await wait(300)
  }
  const solveCase = async (name) => {
    await page.locator('.bio-case-node', { hasText: name }).first().click()
    await wait(500)
    await closeDialog()
    await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).first().click()
    await wait(300)
    const command = page.locator('[data-command="struct.analysis.solve-case"]').first()
    expect(await command.isEnabled(), `「${name}」选中后「求解选中工况」可用`)
    await command.click()
    for (let index = 0; index < 80; index += 1) {
      await wait(500)
      if (/求解完成/.test(await page.locator('body').innerText())) return true
    }
    return false
  }

  /**
   * 读 store + 纯函数模块（plugin 下发的同一份模块实例）：
   * payload、当前分量、范围、刻度、模块版本。
   */
  const readState = () =>
    page.evaluate(async () => {
      const storeModule = await import('/plugins/bio-plugin-struct/store.js')
      const fs = await import('/plugins/bio-plugin-struct/frame-stress.js')
      const store = storeModule.store
      const payload = store.frameStress
      const component = store.frameStressComponent
      const range = fs.frameStressRange(payload?.members, component)
      return {
        caseName: store.caseName,
        view: store.resultView,
        component,
        payload,
        range,
        ticks: fs.frameStressLegendTicks(range, component),
        errors: {
          frameStress: store.frameStressError,
          loading: store.frameStressLoading,
        },
        componentLabel: fs.FRAME_STRESS_COMPONENT_KEYS[component] ?? null,
      }
    })

  const legendText = async () => {
    const colorbar = page.locator('.bio-viewport-colorbar').first()
    if ((await colorbar.count()) === 0) return ''
    const box = await colorbar.boundingBox()
    if (box === null) return ''
    return (await colorbar.innerText()).replace(/\n+/g, ' | ')
  }

  /* ── ① 只解恒载 ── */
  expect(await solveCase('恒载'), '恒载工况求解完成')
  await wait(1200)
  let state = await readState()
  expect(state.caseName === '恒载', '视口跟到「恒载」', String(state.caseName))
  expect(state.errors.frameStress === null && state.errors.loading === false, '求解后框架应力尚未加载（等切视图再取）')

  /* ── ② 点「框架应力」→ 端点 200 ── */
  await page.locator('.bio-shell-ribbon-tab', { hasText: '结果' }).first().click()
  await wait(300)
  const axialCommand = page.locator('[data-command="struct.result.frame-stress.axial"]').first()
  expect((await axialCommand.count()) > 0, '结果页出现「轴向应力」按钮')
  const ribbonText = await page.locator('.bio-shell-ribbon').innerText()
  expect(ribbonText.includes('框架应力'), '框架应力是独立分组标题', ribbonText.slice(0, 160))
  expect(
    (await page.locator('[data-command="struct.result.frame-stress-component"]').count()) === 0,
    '不再有分量下拉（改为四个按钮）',
  )
  const responsePromise = page.waitForResponse(
    (response) => response.url().includes('/api/struct/frame-stress') && response.status() === 200,
    { timeout: 60_000 },
  )
  await axialCommand.click()
  const response = await responsePromise
  await wait(1000)
  expect(response.status() === 200, 'GET /api/struct/frame-stress 200')
  state = await readState()
  expect(state.view === 'frameStress' && state.component === 'axial', '切到框架应力视图（轴向）', `${state.view}/${state.component}`)
  expect(state.payload !== null, 'store.frameStress 已落地')
  expect(state.errors.frameStress === null, '没有读取错误', String(state.errors.frameStress))
  expect(state.payload.units === 'Pa', 'payload 单位是 Pa（客户端换算 MPa）', String(state.payload.units))
  expect(state.payload.caseName === '恒载', 'payload 回显工况名', String(state.payload.caseName))
  expect(Array.isArray(state.payload.members) && state.payload.members.length > 0, 'members 非空', String(state.payload.members?.length))
  for (const [, label, , suffix] of COMPONENTS) {
    expect(
      (await page.locator(`[data-command="struct.result.frame-stress.${suffix}"]`).count()) === 1,
      `结果页有「${label}」按钮`,
    )
  }
  const payloadMemberCount = state.payload.members.length
  const payloadBytes = JSON.stringify(state.payload).length
  note(`payload：${payloadMemberCount} 个构件 / ${payloadBytes} 字符`)

  /* ── ③ 四个分量：图例与 payload 范围一致 ── */
  const clickComponent = async (suffix, label) => {
    const button = page.locator(`[data-command="struct.result.frame-stress.${suffix}"]`).first()
    expect(await button.isEnabled(), `「${label}」按钮可用`)
    await button.click()
    await wait(700)
  }

  for (const [component, label, screenshot, suffix] of COMPONENTS) {
    await clickComponent(suffix, label)
    state = await readState()
    expect(state.component === component, `store.frameStressComponent = ${component}`, String(state.component))
    const title = `框架应力 · ${label} (MPa)`
    const legend = await legendText()
    expect(legend.includes(title), `图例标题「${title}」`, legend.slice(0, 120))
    expect(state.range !== null, `${component} 有可映射的范围`)
    for (const tick of state.ticks) {
      expect(legend.includes(tick), `${component} 图例刻度包含 ${tick}`, legend)
    }
    // 用 payload 独立复算 min/max，与纯函数的 range 对拍。
    const values = []
    for (const member of state.payload.members) {
      for (const end of ['i', 'j', 'peak']) {
        const value = member[end]?.[component]
        if (typeof value === 'number' && Number.isFinite(value)) values.push(value)
      }
    }
    const expectedMin = component === 'axial' ? Math.min(...values) : 0
    const expectedMax = Math.max(...values)
    expect(state.range.min === expectedMin, `${component} 范围 min = payload min`, `${state.range.min} vs ${expectedMin}`)
    expect(state.range.max === expectedMax, `${component} 范围 max = payload max`, `${state.range.max} vs ${expectedMax}`)
    note(
      `${label}：min=${expectedMin.toExponential(6)} Pa、max=${expectedMax.toExponential(6)} Pa、` +
        `图例=[${state.ticks.join(', ')}]`,
    )
    await page.screenshot({ path: resolve(HERE, screenshot) })
  }

  /* ── ④ 轴向 N/A 手算对拍（取一根 500×500 柱） ── */
  const handCalc = await page.evaluate(async () => {
    const storeModule = await import('/plugins/bio-plugin-struct/store.js')
    const store = storeModule.store
    const geometry = store.geometry
    const document = store.document
    const solution = store.solution
    const caseResult = solution?.cases?.find((item) => item.name === store.caseName)
    const table = caseResult?.localEndForces
    if (!geometry || !document || !table) return { error: '缺少 geometry / document / 端力' }
    for (const member of geometry.members ?? []) {
      const from = member.from
      const to = member.to
      if (!Array.isArray(from) || !Array.isArray(to)) continue
      // 竖向构件 = 柱；只取 500×500 竖向框架截面（sectionId 1）。
      if (!(to[2] > from[2])) continue
      const docMember = (document.members ?? []).find((item) => item.id === member.id)
      if (docMember === undefined || docMember.sectionId !== 1) continue
      const section = (document.frameSections ?? []).find((item) => item.id === docMember.sectionId)
      if (section === undefined || section.shape !== 'rect') continue
      const A = section.params.b * section.params.h
      const index = table.elementIds.findIndex((id) => id === member.elementId)
      if (index < 0) continue
      const start = table.offsets[index]
      const end = table.offsets[index + 1]
      if (end - start !== 12) continue
      const tuple = table.values.slice(start, end)
      const payloadMember = store.frameStress?.members?.find((item) => item.member === member.id)
      return {
        member: member.id,
        element: member.elementId,
        b: section.params.b,
        h: section.params.h,
        A,
        axialI: -tuple[0] / A,
        axialJ: tuple[6] / A,
        local0: tuple[0],
        local6: tuple[6],
        payloadI: payloadMember?.i?.axial ?? null,
        payloadJ: payloadMember?.j?.axial ?? null,
        memberRows: geometry.members.length,
      }
    }
    return { error: '没有找到 500×500 竖向柱' }
  })
  expect(typeof handCalc.member === 'number', '取到一根 500×500 柱', JSON.stringify(handCalc.error ?? ''))
  if (typeof handCalc.member === 'number') {
    const sameI = Math.abs(handCalc.payloadI - handCalc.axialI) / Math.max(1, Math.abs(handCalc.axialI))
    expect(sameI < 1e-9, '柱 i 端轴向 = −local[0]/A（手算对拍）', `${handCalc.payloadI} vs ${handCalc.axialI}（相对 ${sameI.toExponential(2)}）`)
    const sameJ = Math.abs(handCalc.payloadJ - handCalc.axialJ) / Math.max(1, Math.abs(handCalc.axialJ))
    expect(sameJ < 1e-9, '柱 j 端轴向 = +local[6]/A（手算对拍）', `${handCalc.payloadJ} vs ${handCalc.axialJ}（相对 ${sameJ.toExponential(2)}）`)
    note(
      `手算：构件 #${handCalc.member}（${handCalc.b}×${handCalc.h}、A=${handCalc.A} m²；构件表共 ${handCalc.memberRows} 行，含面）` +
        `，N_i=${(-handCalc.local0).toExponential(6)} N → σ_i=${handCalc.axialI.toExponential(6)} Pa`,
    )
  }

  /* ── ⑤ 锁定态仍可读（只读） ── */
  const lockResponse = await page.evaluate(async () => {
    const response = await fetch('/api/struct/lock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locked: true }),
    })
    return { status: response.status, body: await response.json() }
  })
  expect(lockResponse.status === 200 && lockResponse.body.locked === true, '模型已锁定', JSON.stringify(lockResponse.body))
  await wait(500)
  await clickComponent('shear-y', 'y 向剪应力')
  state = await readState()
  expect(state.payload !== null && state.errors.frameStress === null, '锁定后仍能切分量（不重新求解）')
  const lockedEndpoint = await page.evaluate(async () => {
    const response = await fetch(`/api/struct/frame-stress?case=${encodeURIComponent('恒载')}`)
    return { status: response.status, ok: (await response.json()).ok }
  })
  expect(lockedEndpoint.status === 200 && lockedEndpoint.ok === true, '锁定后端点仍 200（只读、不写文档/结果）', JSON.stringify(lockedEndpoint))
  await page.evaluate(async () => {
    await fetch('/api/struct/lock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locked: false }),
    })
  })
  await wait(300)

  /* ── ⑥ 性能 / 错误 ── */
  const resourceTiming = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => entry.name.includes('/api/struct/frame-stress'))
      .map((entry) => ({ name: entry.name, duration: Math.round(entry.duration), transferSize: entry.transferSize })),
  )
  const firstTiming = resourceTiming[0]
  expect(firstTiming !== undefined, '有框架应力请求的性能记录')
  if (firstTiming !== undefined) {
    note(`端点耗时：${firstTiming.duration} ms（transferSize=${firstTiming.transferSize}）`)
    expect(firstTiming.duration < 30_000, '端点耗时 < 30 s（7800 构件量级以内）', `${firstTiming.duration} ms`)
  }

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
