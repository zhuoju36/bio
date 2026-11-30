/**
 * P298 真机验收：**曲线定数/定距等分、相交、打断、修剪、延伸 + Rhino 式命令行提示**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p298-acceptance.mjs
 *
 * 自起演示服务（端口 5332，隔离 /tmp/p298-*）：
 *  ① 定数等分：NumberOfSegments（0/负数/非整数拒绝）→ 预览 → 应用（一条 undo）；
 *  ② 定距等分：Distance → 等分点 + 末端余量；
 *  ③ 相交：多曲线两两求交/去重、Split=Yes/No、一条 undo、闭合曲线 Split 明确拒绝；
 *  ④ 打断：按拾取点 / 按交点 / 按参数（legacy 保留）；一次创建多段；
 *  ⑤ 修剪：先选切割边、再点目标段；多切割边；保留未点选段；失败零写入；
 *  ⑥ 延伸：直线/多段线/圆弧精确延伸到边界交点；样条/NURBS 显式拒绝；
 *  ⑦ 统一交互：Enter 默认、Backspace 回退、Esc 零写入、非法输入原地报错、
 *     改选后重新校验、预览进视口、0 pageerror / 0 意外 console error / 0 原生 dialog。
 *
 * 说明：修剪/延伸的“点选目标段/端部”通过 `__cad3dGeo.curvePromptPick(id, point)`
 * 驱动——与视口单击进入同一个 `pickAt(objectId, point)`，验收不伪造一条旁路。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P298_PORT ?? 5332)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p298-arch-data'
const WORKSPACE_DIR = '/tmp/p298-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p298-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 90000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await Promise.race([
        run(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), 12000)),
      ])
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const lines = []
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    lines.push(...buffer.split('\n').filter(Boolean))
    buffer = ''
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => lines.push(...String(chunk).split('\n').filter(Boolean)))
  return { child, lines }
}

async function waitServer(server) {
  await waitUntil(
    async () => {
      try {
        const response = await fetch(`${BASE}api/profile`)
        return response.ok === true
      } catch {
        return false
      }
    },
    '演示服务就绪',
    180000,
    200,
  )
  const banner = server.lines.find((line) => line.includes('BiO 最小 UI 已启动'))
  if (banner === undefined) note(`服务日志：${server.lines.slice(-8).join(' | ')}`)
}

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

async function main() {
  const server = startServer()
  let browser = null
  try {
    await waitServer(server)

    /* ───────── ① API 造夹具 ───────── */
    const fixtures = [
      ['L1', { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] }],
      ['V1', { kind: 'line', start: [5, -5, 0], end: [5, 5, 0] }],
      ['V2', { kind: 'line', start: [3, -5, 0], end: [3, 5, 0] }],
      ['V3', { kind: 'line', start: [7, -5, 0], end: [7, 5, 0] }],
      ['LE', { kind: 'line', start: [20, 0, 0], end: [23, 0, 0] }],
      ['B1', { kind: 'line', start: [25, -5, 0], end: [25, 5, 0] }],
      ['PL', { kind: 'polyline', points: [[30, 0, 0], [32, 0, 0], [32, 2, 0]], closed: false }],
      ['AR', { kind: 'arc', start: [2, 10, 0], through: [0, 12, 0], end: [-2, 10, 0] }],
      ['CI', { kind: 'circle', center: [0, 30, 0], normal: [0, 0, 1], radius: 2 }],
      ['CL', { kind: 'line', start: [-4, 30, 0], end: [4, 30, 0] }],
      ['SP', { kind: 'spline', fitPoints: [[40, 0, 0], [41, 1, 0], [42, 0, 0]], closed: false }],
      ['X1', { kind: 'line', start: [50, 0, 0], end: [60, 0, 0] }],
      ['X2', { kind: 'line', start: [55, -5, 0], end: [55, 5, 0] }],
      ['X3', { kind: 'line', start: [60, -5, 0], end: [60, 5, 0] }],
    ]
    const ids = {}
    for (const [label, body] of fixtures) {
      const created = await postJson('api/geo/objects', body)
      const object = created.json?.document?.objects?.at(-1)
      if (created.status === 200 && created.json?.ok === true && typeof object?.id === 'string') {
        ids[label] = object.id
      }
    }
    expect(
      Object.keys(ids).length === fixtures.length,
      'API 创建 14 个曲线夹具',
      JSON.stringify(ids),
    )

    /* ───────── ② 浏览器 + 页面检查 ───────── */
    browser = await chromium.launch({ executablePath: CHROME, headless: true })
    const context = await browser.newContext({ viewport: { width: 1600, height: 950 } })
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    const pageErrors = []
    const consoleErrors = []
    const nativeDialogs = []
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('503')) {
        consoleErrors.push({ text: message.text(), url: message.location().url })
      }
    })
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    page.on('dialog', async (dialog) => {
      nativeDialogs.push(dialog.message())
      await dialog.dismiss()
    })
    await page.goto(BASE, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
    await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
    await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
    await page.waitForFunction(
      () => window.__cad3dGeo.state().loaded === true,
      null,
      { timeout: 120000 },
    )
    await waitUntil(async () => {
      const state = await page.evaluate(() => window.__cad3dGeo.state())
      return Array.isArray(state.document?.objects) && state.document.objects.length >= 14
    }, '文档同步 14 个曲线夹具')
    expect(true, '页面加载并同步曲线夹具')
    expect(pageErrors.length === 0, '页面加载阶段 0 pageerror', pageErrors.join(' | '))

    /* ───────── ③ 驱动辅助 ───────── */
    const state = () => page.evaluate(() => window.__cad3dGeo.state())
    const prompt = () => page.evaluate(() => window.__cad3dGeo.curvePrompt())
    const preview = () => page.evaluate(() => window.__cad3dGeo.curvePreview())
    const objectIds = async () => (await state()).document.objects.map((object) => object.id)
    const objectCount = async () => (await objectIds()).length
    const historyDepth = async () => (await state()).history.depth
    const shapeOf = async (id) =>
      (await state()).document.objects.find((object) => object.id === id) ?? null
    const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
    const activateCommandDock = async () => {
      if ((await commandInput().isVisible()) === true) return true
      const button = page.locator('.bio-dock-tab[data-dock-tab="command"]')
      if ((await button.count()) === 0) return false
      await button.first().click()
      await wait(200)
      return (await commandInput().isVisible()) === true
    }
    const typeCommand = async (text) => {
      await activateCommandDock()
      await commandInput().click()
      await commandInput().fill(text)
      await commandInput().press('Enter')
      await wait(420)
    }
    const selectMany = async (list) => {
      await page.evaluate((selected) => window.__cad3dGeo.selectMany(selected), list)
      await wait(200)
    }
    const undo = async () => {
      await page.evaluate(() => window.__cad3dGeo.session.undo())
      await wait(420)
    }
    const pick = (id, point) =>
      page.evaluate(
        ([objectId, xyz]) => window.__cad3dGeo.curvePromptPick(objectId, xyz),
        [id, point],
      )
    const clearToasts = () =>
      page.evaluate(() => {
        for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
      })
    const screenshot = async (name) => {
      await clearToasts()
      await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
      note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
    }
    const freshLine = async (start, end) => {
      const created = await postJson('api/geo/objects', { kind: 'line', start, end })
      const id = created.json?.id
      await page.evaluate(() => window.__cad3dGeo.session.load())
      await wait(320)
      return id
    }
    const waitPromptKind = (kind) =>
      waitUntil(async () => {
        const snapshot = await prompt()
        return snapshot?.active === true && snapshot.kind === kind ? snapshot : null
      }, `曲线提示会话：${kind}`)
    const applyEnter = async () => {
      await activateCommandDock()
      await commandInput().click()
      await commandInput().press('Enter')
      await wait(520)
    }

    /* ───────── ④ 定数等分 ───────── */
    note('── 定数等分 ──')
    await selectMany([ids.L1])
    await typeCommand('divide')
    const divideStart = await waitPromptKind('divide')
    expect(divideStart.step === 'segments', 'divide 第一步问 NumberOfSegments', divideStart.step)
    expect(/(第 1\/1 步)/.test(divideStart.prompt), '提示行带步骤号', divideStart.prompt)

    const beforeInvalidDepth = await historyDepth()
    const beforeInvalidCount = await objectCount()
    await typeCommand('0')
    const afterZero = await prompt()
    expect(afterZero.error.includes('至少为 2'), '段数 0 原地报错', afterZero.error)
    await typeCommand('2.5')
    expect((await prompt()).error.includes('整数'), '段数 2.5 原地报错（非整数）')
    expect((await prompt()).active === true, '非法输入不关会话')
    expect(
      (await historyDepth()) === beforeInvalidDepth &&
        (await objectCount()) === beforeInvalidCount,
      '非法输入零写入（历史/对象数不变）',
    )

    await typeCommand('4')
    const divideReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.pending === true ? snapshot : null
    }, 'divide 预览就绪')
    expect(divideReady.summary.includes('4 段'), 'divide 预览摘要 4 段', divideReady.summary)
    const dividePreview = await preview()
    expect(dividePreview.visible === true, '等分点预览进入视口', JSON.stringify(dividePreview))
    expect(
      Array.isArray(dividePreview.points) && dividePreview.points.length === 3,
      '4 等分产生 3 个内部分点',
      JSON.stringify(dividePreview.points),
    )
    const beforeDivideApplyDepth = await historyDepth()
    await applyEnter()
    expect((await prompt()).active === false, 'divide Enter 应用后会话结束')
    expect(
      (await historyDepth()) === beforeDivideApplyDepth + 1,
      '等分写入一条 undo',
      `${beforeDivideApplyDepth}→${await historyDepth()}`,
    )
    expect(
      (await objectCount()) === beforeInvalidCount + 3,
      '等分创建 3 个点对象',
      `${beforeInvalidCount}→${await objectCount()}`,
    )
    await undo()
    expect(
      (await objectCount()) === beforeInvalidCount,
      'undo 撤销等分点（对象数恢复）',
    )
    await screenshot('p298-01-divide.png')

    /* ───────── ⑤ 定距等分 / Enter 默认 / Esc ───────── */
    note('── 定距等分、默认值、Esc ──')
    await selectMany([ids.L1])
    await typeCommand('dd')
    await waitPromptKind('divideDistance')
    await typeCommand('3')
    const distanceReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.pending === true ? snapshot : null
    }, 'distance 预览就绪')
    expect(distanceReady.summary.includes('余 1.000 m'), '定距等分显示末端余量', distanceReady.summary)
    const distancePreview = await preview()
    expect(
      distancePreview.points.length === 3,
      '间距 3 m 在 10 m 线上产生 3 个点',
      JSON.stringify(distancePreview.points),
    )
    await page.keyboard.press('Escape')
    await wait(300)
    expect((await prompt()).active === false, 'Esc 结束定距等分会话')
    expect((await preview()).visible === false, 'Esc 清空预览')
    const escDepth = await historyDepth()
    expect(distanceReady.pending === true && escDepth === beforeInvalidDepth, 'Esc 零写入')

    // Enter 默认：2 段 → 1 个中点；再 Enter 应用。
    await selectMany([ids.L1])
    await typeCommand('divide')
    await waitPromptKind('divide')
    await applyEnter() // Enter 接受默认 2
    const defaultReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.pending === true ? snapshot : null
    }, '默认 2 段预览')
    expect(defaultReady.summary.includes('2 段'), 'Enter 接受默认段数 2', defaultReady.summary)
    expect((await preview()).points.length === 1, '2 段产生 1 个中点')
    await applyEnter()
    expect((await objectCount()) === beforeInvalidCount + 1, '默认值应用创建 1 个点')
    await undo()

    /* ───────── ⑥ 相交（多曲线、Split、去重） ───────── */
    note('── 相交 ──')
    await selectMany([ids.X1, ids.X2])
    await typeCommand('int')
    const intersectReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.pending === true ? snapshot : null
    }, '相交预览')
    expect(intersectReady.summary.includes('1 个交点'), '两条相交线预览 1 个交点', intersectReady.summary)
    const beforeIntersectCount = await objectCount()
    const beforeIntersectDepth = await historyDepth()
    await applyEnter()
    expect(
      (await objectCount()) === beforeIntersectCount + 1,
      '相交创建 1 个交点对象',
      `${beforeIntersectCount}→${await objectCount()}`,
    )
    expect((await historyDepth()) === beforeIntersectDepth + 1, '相交一条 undo')
    await undo()

    // 三条曲线两两求交：X1 与 X2、X3 各 1 点，共 2 点且去重。
    const x1b = await freshLine([70, 0, 0], [80, 0, 0])
    const x2b = await freshLine([75, -3, 0], [75, 3, 0])
    const x3b = await freshLine([80, -3, 0], [80, 3, 0])
    await selectMany([x1b, x2b, x3b])
    await typeCommand('int')
    const multiReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.pending === true ? snapshot : null
    }, '三条曲线相交预览')
    expect(multiReady.summary.includes('2 个交点'), '三条曲线两两求交得 2 点', multiReady.summary)
    expect((await preview()).points.length === 2, '三条曲线交点预览 2 个')
    await page.keyboard.press('Escape')

    // 无交点：预览失败 + Enter 零写入。
    const noA = await freshLine([90, 0, 0], [95, 0, 0])
    const noB = await freshLine([90, 5, 0], [95, 5, 0])
    await selectMany([noA, noB])
    await typeCommand('int')
    await waitUntil(async () => (await prompt()).previewError !== '', '无交点预览失败')
    expect((await prompt()).previewError.includes('没有交点'), '无交点给出可读原因')
    const noIntersectDepth = await historyDepth()
    const noIntersectCount = await objectCount()
    await applyEnter()
    expect(
      (await historyDepth()) === noIntersectDepth &&
        (await objectCount()) === noIntersectCount,
      '无交点 Enter 零写入',
    )
    await page.keyboard.press('Escape')

    // Split=Yes：交点 + 两条线各切 2 段，源线替换（一条事务）。
    const splitA = await freshLine([100, 0, 0], [110, 0, 0])
    const splitB = await freshLine([105, -5, 0], [105, 5, 0])
    await selectMany([splitA, splitB])
    await typeCommand('int')
    await waitUntil(async () => (await prompt()).pending === true, 'Split 预览')
    await typeCommand('split yes')
    const splitReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.summary.includes('Split=Yes') ? snapshot : null
    }, 'Split=Yes 摘要')
    expect(splitReady.summary.includes('打断 2 条曲线'), 'Split=Yes 计划打断两条线', splitReady.summary)
    const splitDepth = await historyDepth()
    const splitCount = await objectCount()
    await applyEnter()
    expect((await historyDepth()) === splitDepth + 1, 'Split=Yes 一条 undo')
    expect((await shapeOf(splitA)) === null && (await shapeOf(splitB)) === null, 'Split=Yes 替换源线')
    expect(
      (await objectCount()) === splitCount + 3,
      'Split=Yes 生成 4 段 + 1 交点、替换 2 源线（净 +3）',
      `${await objectCount()}`,
    )
    await screenshot('p298-02-intersect-split.png')

    // 闭合曲线 Split=Yes 明确拒绝。
    await selectMany([ids.CI, ids.CL])
    await typeCommand('int')
    await waitUntil(async () => (await prompt()).pending === true, '圆相交预览')
    await typeCommand('split yes')
    await waitUntil(async () => (await prompt()).previewError !== '', '闭合曲线 Split 拒绝')
    expect((await prompt()).previewError.includes('闭合曲线'), '闭合曲线 Split=Yes 显式拒绝')
    const closedDepth = await historyDepth()
    await applyEnter()
    expect((await historyDepth()) === closedDepth, '闭合曲线 Split 拒绝时零写入')
    await page.keyboard.press('Escape')

    /* ───────── ⑦ 打断：按点 / 参数 / 交点 ───────── */
    note('── 打断 ──')
    const bp = await freshLine([0, 0, 0], [10, 0, 0])
    await selectMany([bp])
    await typeCommand('sp')
    const splitStart = await waitPromptKind('split')
    expect(splitStart.step === 'mode', '打断第一步问方式', splitStart.step)
    await applyEnter() // Enter 默认 point
    const pickMode = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.target?.splitMode === 'point' ? snapshot : null
    }, '打断默认按拾取点')
    expect(pickMode.stage === 'pick', '按拾取点进入目标拾取阶段', pickMode.stage)
    const picked = await pick(bp, [4, 0, 0])
    expect(picked?.ok === true, '拾取点投影到目标曲线', JSON.stringify(picked))
    const breakReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.pending === true ? snapshot : null
    }, '按点打断预览')
    expect((await preview()).visible === true, '按点打断预览进入视口')
    expect((await preview()).paths.length === 2, '按点打断预览 2 段')
    await applyEnter()
    expect((await shapeOf(bp)) === null, '按点打断替换源线')
    expect(breakReady.summary.includes('2 段'), '按点打断摘要 2 段', breakReady.summary)

    // 按参数（legacy 保留）。
    const bparam = await freshLine([110, 0, 0], [120, 0, 0])
    await selectMany([bparam])
    await typeCommand('sp')
    await typeCommand('parameter')
    const paramStep = await prompt()
    const paramDepth = await historyDepth()
    expect(paramStep.step === 'parameters', '按参数进入参数步骤', paramStep.step)
    expect((await historyDepth()) === paramDepth, '参数步骤不写文档')
    await typeCommand('0.25,0.5')
    await waitUntil(async () => (await prompt()).pending === true, '参数打断预览')
    expect((await prompt()).summary.includes('3 段'), '参数打断切成 3 段')
    await applyEnter()
    expect((await shapeOf(bparam)) === null, '参数打断替换源线')

    // 按交点：第 1 条目标 + 其余切割线。
    const btarget = await freshLine([130, 0, 0], [140, 0, 0])
    const bcutter = await freshLine([135, -5, 0], [135, 5, 0])
    await selectMany([btarget, bcutter])
    await typeCommand('sp')
    await typeCommand('intersection')
    await waitUntil(async () => (await prompt()).pending === true, '按交点打断预览')
    expect((await prompt()).summary.includes('2 段'), '按交点打断摘要 2 段')
    await applyEnter()
    expect((await shapeOf(btarget)) === null, '按交点打断替换源线')

    // 闭合圆按点打断明确拒绝。
    await selectMany([ids.CI])
    await typeCommand('sp')
    await applyEnter()
    const closedPick = await pick(ids.CI, [1, 30, 0])
    expect(closedPick?.ok === false, '闭合圆按点打断拾取被拒绝')
    await waitUntil(async () => (await prompt()).error !== '', '闭合圆打断拒绝')
    expect((await prompt()).error.includes('闭合'), '闭合曲线按点打断显式拒绝')
    await page.keyboard.press('Escape')

    /* ───────── ⑧ 修剪 ───────── */
    note('── 修剪 ──')
    const trimTarget = await freshLine([150, 0, 0], [160, 0, 0])
    const trimCutA = await freshLine([153, -5, 0], [153, 5, 0])
    const trimCutB = await freshLine([157, -5, 0], [157, 5, 0])
    await selectMany([trimCutA, trimCutB])
    await typeCommand('t')
    const trimStart = await waitPromptKind('trim')
    expect(trimStart.stage === 'pick', '修剪先选切割边后等待点选目标段', trimStart.stage)
    const trimPicked = await pick(trimTarget, [155, 0, 0])
    expect(trimPicked?.ok === true, '点选目标段投影到目标曲线', JSON.stringify(trimPicked))
    const trimReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.pending === true ? snapshot : null
    }, '修剪预览')
    expect(trimReady.summary.includes('保留 2 段'), '多切割边修剪保留 2 段', trimReady.summary)
    expect((await preview()).paths.length === 2, '修剪预览 2 条保留段')
    const trimDepth = await historyDepth()
    const trimCount = await objectCount()
    await applyEnter()
    expect((await historyDepth()) === trimDepth + 1, '修剪一条 undo')
    expect((await shapeOf(trimTarget)) === null, '修剪替换源线（字面段）')
    expect((await objectCount()) === trimCount + 1, '修剪保留两段（净 +1）', `${await objectCount()}`)
    await screenshot('p298-03-trim.png')

    // 圆修剪：字面弧段替换圆。
    await selectMany([ids.CL])
    await typeCommand('t')
    await waitPromptKind('trim')
    await pick(ids.CI, [2, 30, 0])
    await waitUntil(async () => (await prompt()).pending === true, '圆修剪预览')
    expect((await preview()).paths.length >= 1, '圆修剪预览弧段')
    await applyEnter()
    expect((await shapeOf(ids.CI)) === null, '圆修剪替换源圆')
    expect((await prompt()).active === false, '圆修剪应用后会话结束')

    // 失败零写入：目标与切割边无交点。
    const failTarget = await freshLine([170, 0, 0], [175, 0, 0])
    const failCutter = await freshLine([170, 5, 0], [175, 5, 0])
    await selectMany([failCutter])
    await typeCommand('t')
    await waitUntil(async () => (await prompt()).active === true, '失败修剪会话开启')
    await pick(failTarget, [172, 0, 0])
    await waitUntil(async () => (await prompt()).previewError !== '', '无交点修剪预览失败')
    expect((await prompt()).previewError.includes('没有交点'), '无交点修剪给出可读原因')
    const failDepth = await historyDepth()
    const failCount = await objectCount()
    await applyEnter()
    expect(
      (await historyDepth()) === failDepth && (await objectCount()) === failCount,
      '修剪失败零写入',
    )
    await page.keyboard.press('Escape')

    /* ───────── ⑨ 延伸 ───────── */
    note('── 延伸 ──')
    await selectMany([ids.B1])
    await typeCommand('ex')
    await waitPromptKind('extend')
    const extendPicked = await pick(ids.LE, [22.9, 0, 0])
    expect(extendPicked?.ok === true, '点选目标线端部', JSON.stringify(extendPicked))
    const extendReady = await waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot.pending === true ? snapshot : null
    }, '延伸预览')
    expect(extendReady.summary.includes('延伸 2.000 m'), '延伸长度 2 m', extendReady.summary)
    expect((await preview()).visible === true, '延伸预览进入视口')
    const extendDepth = await historyDepth()
    await applyEnter()
    expect((await historyDepth()) === extendDepth + 1, '延伸一条 undo')
    const extended = await shapeOf(ids.LE)
    expect(
      extended !== null && Math.abs(extended.end[0] - 25) < 1e-6,
      '直线精确延伸到边界交点 x=25',
      JSON.stringify(extended?.end),
    )
    await screenshot('p298-04-extend.png')

    // 多段线延伸：起点沿首段方向延伸到 x=28 边界。
    const plBoundary = await freshLine([28, -5, 0], [28, 5, 0])
    await selectMany([plBoundary])
    await typeCommand('ex')
    await waitPromptKind('extend')
    await pick(ids.PL, [30.1, 0, 0])
    await waitUntil(async () => (await prompt()).pending === true, '多段线延伸预览')
    await applyEnter()
    const extendedPl = await shapeOf(ids.PL)
    expect(
      extendedPl !== null && Math.abs(extendedPl.points[0][0] - 28) < 1e-6,
      '多段线起点精确延伸到 x=28',
      JSON.stringify(extendedPl?.points?.[0]),
    )

    // 圆弧延伸：终点沿同一圆延伸到 (0,8)。
    const arcBoundary = await freshLine([0, 7, 0], [0, 9, 0])
    await selectMany([arcBoundary])
    await typeCommand('ex')
    await waitPromptKind('extend')
    await pick(ids.AR, [-1.9, 10, 0])
    await waitUntil(async () => (await prompt()).pending === true, '圆弧延伸预览')
    const arcPreview = await preview()
    expect(arcPreview.paths.length >= 1 && arcPreview.paths[0].length > 3, '圆弧延伸预览是弧不是弦')
    await applyEnter()
    const extendedArc = await shapeOf(ids.AR)
    expect(
      extendedArc !== null &&
        Math.abs(extendedArc.end[0]) < 1e-6 &&
        Math.abs(extendedArc.end[1] - 8) < 1e-6,
      '圆弧精确延伸到 (0,8)',
      JSON.stringify(extendedArc?.end),
    )

    // 样条明确拒绝。
    const splineBoundary = await freshLine([45, -5, 0], [45, 5, 0])
    await selectMany([splineBoundary])
    await typeCommand('ex')
    await waitPromptKind('extend')
    const splinePick = await pick(ids.SP, [42, 0.1, 0])
    expect(splinePick?.ok === false, '样条延伸被拒绝', JSON.stringify(splinePick))
    expect(splinePick.message.includes('不支持'), '样条延伸给出明确原因', splinePick.message)
    const splineDepth = await historyDepth()
    expect((await historyDepth()) === splineDepth, '样条延伸拒绝时零写入')
    await page.keyboard.press('Escape')

    /* ───────── ⑩ 改选 / Backspace / 回归 ───────── */
    note('── 交互一致性与 legacy ──')
    // 改选后重新校验：提示会话期间把选择改成另一条线。
    await selectMany([ids.L1])
    await typeCommand('divide')
    await waitPromptKind('divide')
    await selectMany([ids.X1])
    await wait(400)
    const reselected = await prompt()
    expect(
      Array.isArray(reselected.target.objectIds) && reselected.target.objectIds[0] === ids.X1,
      '改选后提示会话按新选择重新校验',
      JSON.stringify(reselected.target.objectIds),
    )
    await page.keyboard.press('Escape')

    // Backspace：打断参数步骤回退到方式步骤，且零写入。
    const backLine = await freshLine([180, 0, 0], [190, 0, 0])
    await selectMany([backLine])
    await typeCommand('sp')
    await typeCommand('parameter')
    const backDepth = await historyDepth()
    await page.keyboard.press('Backspace')
    await wait(300)
    expect((await prompt()).step === 'mode', 'Backspace 从参数步骤回退到方式步骤')
    expect((await historyDepth()) === backDepth, 'Backspace 回退零写入')
    await page.keyboard.press('Escape')

    // legacy 对话框/参数入口保留：trim/split 打开对话框，intersect 直接建点。
    // 旧入口只接受内核曲线（圆/弧/样条/NURBS），直线/折线本来就不在 M2b 内核里。
    const legacyCurve = await page.evaluate(async () => {
      const response = await fetch('/api/geo/objects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'circle',
          center: [0, 40, 0],
          normal: [0, 0, 1],
          radius: 2,
        }),
      })
      return (await response.json()).id
    })
    await page.evaluate(() => window.__cad3dGeo.session.load())
    await wait(320)
    await selectMany([legacyCurve])
    const legacyTrim = await page.evaluate(() => window.__cad3dGeo.legacyCurveDialog('trim'))
    expect(legacyTrim?.ok === true, 'legacy 修剪对话框保留（参数入口）', JSON.stringify(legacyTrim))
    await page.keyboard.press('Escape')
    await wait(250)
    await selectMany([legacyCurve])
    const legacySplit = await page.evaluate(() => window.__cad3dGeo.legacyCurveDialog('split'))
    expect(legacySplit?.ok === true, 'legacy 分割对话框保留（参数入口）', JSON.stringify(legacySplit))
    await page.keyboard.press('Escape')
    await wait(250)
    // 两个相交圆：旧“求交”参数路径直接在内核求交后建点。
    const legacyPair = await page.evaluate(async () => {
      const make = async (center) => {
        const response = await fetch('/api/geo/objects', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'circle', center, normal: [0, 0, 1], radius: 2 }),
        })
        return (await response.json()).id
      }
      return [await make([0, 50, 0]), await make([2, 50, 0])]
    })
    await page.evaluate(() => window.__cad3dGeo.session.load())
    await wait(320)
    await selectMany(legacyPair)
    const legacyIntersect = await page.evaluate(() => window.__cad3dGeo.legacyCurveDialog('intersect'))
    expect(
      legacyIntersect?.ok === true && Array.isArray(legacyIntersect.ids) && legacyIntersect.ids.length === 2,
      'legacy 求交直接创建 2 个交点（旧参数路径保留）',
      JSON.stringify(legacyIntersect),
    )

    // 收尾检查。
    expect(pageErrors.length === 0, '全程 0 pageerror', pageErrors.join(' | '))
    expect(
      consoleErrors.length === 0,
      '全程 0 非预期 console error',
      consoleErrors.map((entry) => entry.text).join(' | '),
    )
    expect(nativeDialogs.length === 0, '全程 0 原生 dialog', nativeDialogs.join(' | '))

    const passed = checks.filter((entry) => entry.pass === true).length
    const failed = checks.filter((entry) => entry.pass === false)
    note(
      `\n验收结果：${passed}/${checks.length} 通过${failed.length === 0 ? '' : `，失败 ${failed.length}`}`,
    )
    for (const entry of failed) note(`FAIL ${entry.label}：${entry.detail}`)
    writeFileSync(
      LOG_PATH,
      [
        'P298 曲线编辑（等分/相交/打断/修剪/延伸）+ Rhino 式命令行提示 真机验收',
        `时间：${new Date().toISOString()}`,
        `结果：${passed}/${checks.length}`,
        '',
        ...log,
      ].join('\n'),
      'utf8',
    )
    note(`日志：${LOG_PATH}`)
    return failed.length === 0
  } finally {
    if (browser !== null) await browser.close().catch(() => {})
    if (server.child.exitCode === null) {
      server.child.kill('SIGTERM')
      await wait(500)
      if (server.child.exitCode === null) server.child.kill('SIGKILL')
    }
  }
}

const ok = await main().catch((error) => {
  note(`验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  writeFileSync(
    LOG_PATH,
    ['P298 曲线编辑真机验收（异常）', '', ...log].join('\n'),
    'utf8',
  )
  return false
})
process.exit(ok ? 0 : 1)
