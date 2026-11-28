/**
 * P192 真机冒烟：曲面缝合 / 按平面修剪 UI（M3 收尾）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p192-acceptance.mjs
 *
 * 自起演示服务（端口 5259，隔离 /tmp/p192-arch-data*，BIO_PROFILE=arch-scheme）：
 *  ① API 造两个共边 4×2 平面曲面（拼成 8×2）与一个 4×4 平面曲面，UI 同步；
 *  ② 命令启用规则：未选/只选 1 个/选到非曲面/数量错都给原因，缝 ≥2、修剪 =1；
 *  ③ 选中两个曲面 → `cad3d.surface.sew` → 结果 kind=sew、area 16、faceCount 2、
 *     valid、视口 overlay、面板/notify 同步；
 *  ④ CPlane 切到 x=2（normal +X）→ 选中 4×4 曲面 → 修剪 offset=0 / positive →
 *     area 8；对话框偏移越界内联报错、零请求；
 *  ⑤ 删除并重建 4×4 曲面 → 修剪 negative → area 8（源曲面不被修改）；
 *  ⑥ `cad3d.brep.clear` 同时释放缝合/修剪结果（清空后 brep tessellate 404）；
 *  ⑦ 控制台 0 非预期 error。
 *
 * 截图写 /tmp/p192-*.png；日志写 docs/ui-mockups/real/p192-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P192_PORT ?? 5259)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p192-arch-data'
const WORKSPACE_DIR = '/tmp/p192-arch-workspace'
const SCREENSHOT_DIR = '/tmp'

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function getJson(path) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function postJson(path, body) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

const serverLines = []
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

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const started = Date.now()
  let ready = false
  while (Date.now() - started < 180000) {
    try {
      const state = await getJson('/api/geo/state')
      const solid = await getJson('/api/solid/status')
      if (state.status === 200 && solid.status === 200 && solid.json?.ok === true) {
        ready = true
        break
      }
    } catch {
      // 服务/内核未就绪。
    }
    await wait(300)
  }
  expect(ready, '演示服务与三维内核就绪', String(ready))

  /* ───────── ⓪ API 造两个共边 4×2 平面 + 一个 4×4 平面 ───────── */
  const pointIds = []
  const pointSpecs = [
    [0, 0, 0], // pt-1 sf-1 origin
    [4, 0, 0], // pt-2 sf-1 u
    [0, 2, 0], // pt-3 sf-1 v
    [4, 0, 0], // pt-4 sf-2 origin（与 sf-1 的边共线共点）
    [8, 0, 0], // pt-5 sf-2 u
    [4, 2, 0], // pt-6 sf-2 v
    // 4×4 平面沿 +Y 错开 3 m：不与缝合结果重叠，截图里能分别看到两者。
    [0, 3, 0], // pt-7 sf-3 origin
    [4, 3, 0], // pt-8 sf-3 u
    [0, 7, 0], // pt-9 sf-3 v
  ]
  for (const point of pointSpecs) {
    const created = await postJson('/api/geo/objects', { kind: 'point', point })
    expect(
      created.status === 200 && created.json?.ok === true,
      `API 创建点 (${point.join(',')})`,
      created.text.slice(0, 120),
    )
    pointIds.push(created.json?.id)
  }
  expect(pointIds.length === 9, '点 id 齐全（9 个）', pointIds.join(','))

  async function createPlanarSurface(origin, u, v) {
    const created = await postJson('/api/geo/objects', {
      kind: 'planar-surface',
      origin,
      u,
      v,
    })
    expect(created.status === 200 && created.json?.ok === true, `API 创建平面曲面 ${origin}/${u}/${v}`, created.text.slice(0, 140))
    return created.json?.id
  }

  const surfaceSewA = await createPlanarSurface(pointIds[0], pointIds[1], pointIds[2])
  const surfaceSewB = await createPlanarSurface(pointIds[3], pointIds[4], pointIds[5])
  const surfaceTrimId = await createPlanarSurface(pointIds[6], pointIds[7], pointIds[8])
  expect(surfaceSewA === 'sf-1' && surfaceSewB === 'sf-2', '两个 4×2 曲面 id 为 sf-1/sf-2', `${surfaceSewA},${surfaceSewB}`)
  expect(surfaceTrimId === 'sf-3', '4×4 曲面 id 为 sf-3', String(surfaceTrimId))

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const surfaceStates = () => page.evaluate(() => window.__cad3dGeo.surfaceState())
  const brep = () => page.evaluate(() => window.__cad3dGeo.brepState())
  const lastBrep = async () => (await brep()).results.at(-1) ?? null
  const brepObjectCount = () => page.evaluate(() => window.__cad3dGeo.brepObjectCount())
  const selectMany = (ids) => page.evaluate((next) => window.__cad3dGeo.selectMany(next), ids)
  const clickCommand = (id) => page.locator(`[data-command="${id}"]`).click()
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const brepPanel = async () =>
    page
      .locator('[data-role="brep-results"]')
      .innerText()
      .then((text) => text.replace(/\n/g, ' | '))
      .catch(() => '')
  const commandTitle = (id) =>
    page.locator(`[data-command="${id}"]`).getAttribute('title')
  const commandDisabled = async (id) =>
    (await page.locator(`[data-command="${id}"]`).getAttribute('aria-disabled')) === 'true'
  const screenshot = async (name) => {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const fillDialog = async (dialog, values) => {
    for (const [param, value] of Object.entries(values)) {
      await page
        .locator(`[data-geo-dialog="${dialog}"] [data-geo-param="${param}"]`)
        .fill(String(value))
    }
  }
  const submitDialog = async (dialog, { waitClose = true } = {}) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    if (waitClose) {
      await page.waitForSelector(`[data-geo-dialog="${dialog}"]`, {
        state: 'detached',
        timeout: 120000,
      })
    }
  }
  const dialogError = () =>
    page.evaluate(
      () => document.querySelector('[data-geo-inline-error], .bio-geo-inline-error')?.textContent ?? '',
    )
  const approx = (actual, expected, tolerance = 1e-6) =>
    typeof actual === 'number' && Math.abs(actual - expected) <= tolerance

  // UI 同步：12 个对象（9 点 + 3 曲面），三个曲面内核就绪。
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await docObjects()).length === 12, 'UI 同步 9 点 + 3 曲面')
  await waitUntil(async () => {
    const states = await surfaceStates()
    return [surfaceSewA, surfaceSewB, surfaceTrimId].every((id) => {
      const record = states.find((state) => state.objectId === id)
      return typeof record?.surfaceId === 'string' && record.hasMesh === true
    })
  }, '三个曲面在内核就绪（surfaceId + mesh）')
  expect(true, '曲面内核对象就绪（surfaceId + 网格）')
  await waitUntil(
    () => page.evaluate(() => window.__cad3dGeo.solidState().kernel?.ready === true),
    '三维内核 ready',
  )

  /* ───────── ① 命令存在 + 启用规则 ───────── */
  for (const id of [
    'cad3d.surface.sew',
    'cad3d.surface.trim',
    'cad3d.brep.toggle',
    'cad3d.brep.clear',
  ]) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `命令存在：${id}`)
  }

  // 未选：两条命令都禁用，提示"先选中…"。
  await selectMany([])
  await waitUntil(() => commandDisabled('cad3d.surface.sew'), '未选时缝合禁用')
  expect(/先选中至少 2 个曲面/.test(await commandTitle('cad3d.surface.sew')), '未选缝合原因', await commandTitle('cad3d.surface.sew'))
  expect(/先选中 1 个曲面/.test(await commandTitle('cad3d.surface.trim')), '未选修剪原因', await commandTitle('cad3d.surface.trim'))

  // 只选一个曲面：缝合禁用（至少 2），修剪可用。
  await selectMany([surfaceSewA])
  await waitUntil(() => commandDisabled('cad3d.surface.sew'), '只选 1 个时缝合禁用')
  expect(/至少需要 2 个曲面/.test(await commandTitle('cad3d.surface.sew')), '缝合数量原因', await commandTitle('cad3d.surface.sew'))
  await waitUntil(async () => !(await commandDisabled('cad3d.surface.trim')), '只选 1 个曲面时修剪可用')
  expect(true, '修剪在恰好 1 个曲面时可启用')

  // 选到非曲面：给类型原因。
  await selectMany([surfaceSewA, pointIds[0]])
  await waitUntil(() => commandDisabled('cad3d.surface.sew'), '选中点对象时缝合禁用')
  expect(/不是曲面/.test(await commandTitle('cad3d.surface.sew')), '缝合类型原因', await commandTitle('cad3d.surface.sew'))

  // 选两个曲面：缝合可用，修剪禁用（恰好 1）。
  await selectMany([surfaceSewA, surfaceSewB])
  await waitUntil(async () => !(await commandDisabled('cad3d.surface.sew')), '两个曲面时缝合可用')
  await waitUntil(() => commandDisabled('cad3d.surface.trim'), '两个曲面时修剪禁用')
  expect(/恰好 1 个曲面/.test(await commandTitle('cad3d.surface.trim')), '修剪数量原因', await commandTitle('cad3d.surface.trim'))
  await screenshot('p192-01-sew-selected.png')

  /* ───────── ② 缝合：area 16 / faceCount 2 / valid ───────── */
  await clickCommand('cad3d.surface.sew')
  await waitUntil(async () => (await brep()).results.length === 1, '缝合结果写入会话')
  const sewn = await lastBrep()
  expect(sewn.kind === 'sew', '缝合结果 kind=sew', String(sewn.kind))
  expect(approx(sewn.area, 16), '缝合 area=16.000', String(sewn.area))
  expect(sewn.faceCount === 2, '缝合 faceCount=2', String(sewn.faceCount))
  expect(sewn.valid === true, '缝合结果 valid', String(sewn.valid))
  expect(sewn.volume === null, '曲面缝合没有体积（不补 0）', String(sewn.volume))
  await waitUntil(async () => (await brepObjectCount()) === 1, '缝合结果在视口显示')
  expect(true, '视口绘制缝合结果 overlay')
  const sewPanel = await brepPanel()
  expect(/缝合曲面/.test(sewPanel), '面板显示类型「缝合曲面」', sewPanel)
  expect(/16\.000 m²/.test(sewPanel), '面板显示 area 16.000 m²', sewPanel)
  expect(/2 面/.test(sewPanel), '面板显示 2 面', sewPanel)
  expect(/有效/.test(sewPanel), '面板显示 valid=是', sewPanel)
  expect(/缝合曲面 .*面积 16\.000 m²/.test(await toasts()), '成功 notify 带 area', (await toasts()).slice(-160))
  expect(/2 面/.test(await toasts()) && /有效/.test(await toasts()), '成功 notify 带面数/有效', (await toasts()).slice(-160))
  expect((await docObjects()).length === 12, '缝合不修改源文档（仍 12 个对象）')
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await screenshot('p192-02-sew.png')

  /* ───────── ③ 修剪 positive：CPlane x=2 → area 8 ───────── */
  const setPlane = await page.evaluate(() =>
    window.__cad3dGeo.setCPlane({
      origin: [2, 0, 0],
      xAxis: [0, 1, 0],
      yAxis: [0, 0, 1],
    }),
  )
  const cplane = await page.evaluate(() => window.__cad3dGeo.cplane())
  expect(cplane.normal.length === 3 && approx(cplane.normal[0], 1) && approx(cplane.normal[1], 0), 'CPlane 法向 +X', JSON.stringify(cplane.normal))
  note(`CPlane：${JSON.stringify({ origin: cplane.origin, normal: cplane.normal })}（setCPlane=${JSON.stringify(setPlane)}）`)

  await selectMany([surfaceTrimId])
  await waitUntil(async () => !(await commandDisabled('cad3d.surface.trim')), '4×4 曲面单选时修剪可用')
  await clickCommand('cad3d.surface.trim')
  await page.waitForSelector('[data-geo-dialog="surface-trim"]', { timeout: 30000 })
  expect(
    (await page.locator('[data-geo-dialog="surface-trim"] [data-geo-param="offset"]').count()) === 1,
    '修剪对话框有 offset 参数',
  )
  expect(
    (await page.locator('[data-geo-dialog="surface-trim"] [data-geo-param="keepSide"] option').count()) === 2,
    'trim keepSide 只有 positive/negative 两项',
  )
  await screenshot('p192-03-trim-dialog.png')

  // 越界偏移：内联报错且不发请求。
  await fillDialog('surface-trim', { offset: 60 })
  await submitDialog('surface-trim', { waitClose: false })
  await waitUntil(async () => /±50 m/.test(await dialogError()), '越界偏移内联报错')
  expect(/±50 m/.test(await dialogError()), '越界偏移给出内联原文', await dialogError())
  expect(
    (await page.locator('[data-geo-dialog="surface-trim"]').count()) === 1,
    '越界时对话框保持打开',
  )
  expect((await brep()).results.length === 1, '越界不产生结果')

  await fillDialog('surface-trim', { offset: 0 })
  await page.selectOption('[data-geo-dialog="surface-trim"] [data-geo-param="keepSide"]', 'positive')
  await submitDialog('surface-trim')
  await waitUntil(async () => (await brep()).results.length === 2, '正值侧修剪结果写入会话')
  const trimPositive = await lastBrep()
  expect(trimPositive.kind === 'trim', '修剪结果 kind=trim', String(trimPositive.kind))
  expect(approx(trimPositive.area, 8), '正值侧 area=8.000', String(trimPositive.area))
  expect(trimPositive.faceCount === 1, '正值侧 faceCount=1', String(trimPositive.faceCount))
  expect(trimPositive.valid === true, '正值侧 valid', String(trimPositive.valid))
  await waitUntil(async () => (await brepObjectCount()) === 1, '修剪结果在视口显示')
  expect(true, '视口绘制修剪结果 overlay')
  expect(/修剪曲面/.test(await brepPanel()), '面板显示类型「修剪曲面」', await brepPanel())
  expect(/8\.000 m²/.test(await brepPanel()), '面板显示 area 8.000 m²', await brepPanel())
  expect(/修剪曲面 .*面积 8\.000 m²/.test(await toasts()), '修剪 notify 带 area', (await toasts()).slice(-160))
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await screenshot('p192-04-trim-positive.png')

  /* ───────── ④ 重建对象后修剪 negative → area 8 ───────── */
  const removed = await postJson('/api/geo/delete', { id: surfaceTrimId })
  expect(removed.status === 200 && removed.json?.ok === true, 'API 删除 4×4 曲面（重建前置）', removed.text.slice(0, 120))
  const recreated = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    origin: pointIds[6],
    u: pointIds[7],
    v: pointIds[8],
  })
  expect(recreated.status === 200 && recreated.json?.ok === true, 'API 重建 4×4 曲面', recreated.text.slice(0, 140))
  const surfaceTrim2 = recreated.json?.id
  expect(typeof surfaceTrim2 === 'string' && surfaceTrim2 !== surfaceTrimId, '重建得到新的曲面 id', String(surfaceTrim2))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => {
    const states = await surfaceStates()
    const record = states.find((state) => state.objectId === surfaceTrim2)
    return typeof record?.surfaceId === 'string' && record.hasMesh === true
  }, '重建曲面在内核就绪')

  await selectMany([surfaceTrim2])
  await waitUntil(async () => !(await commandDisabled('cad3d.surface.trim')), '重建曲面单选时修剪可用')
  await clickCommand('cad3d.surface.trim')
  await page.waitForSelector('[data-geo-dialog="surface-trim"]', { timeout: 30000 })
  await fillDialog('surface-trim', { offset: 0 })
  await page.selectOption('[data-geo-dialog="surface-trim"] [data-geo-param="keepSide"]', 'negative')
  await submitDialog('surface-trim')
  await waitUntil(async () => (await brep()).results.length === 3, '负值侧修剪结果写入会话')
  const trimNegative = await lastBrep()
  expect(trimNegative.kind === 'trim', '负值侧 kind=trim', String(trimNegative.kind))
  expect(approx(trimNegative.area, 8), '负值侧 area=8.000', String(trimNegative.area))
  expect(trimNegative.faceCount === 1, '负值侧 faceCount=1', String(trimNegative.faceCount))
  expect(trimNegative.valid === true, '负值侧 valid', String(trimNegative.valid))
  await waitUntil(async () => (await brepObjectCount()) === 1, '负值侧结果在视口显示')
  expect(true, '视口绘制负值侧结果 overlay')
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await screenshot('p192-05-trim-negative.png')

  /* ───────── ⑤ 共用显示 / 清空释放 ───────── */
  const resultIds = (await brep()).results.map((result) => result.brepId)
  await clickCommand('cad3d.brep.toggle')
  await waitUntil(async () => (await brep()).displayMode !== 'result', '切换显示模式（源+结果）')
  expect((await brep()).displayMode === 'both', '显示模式 result → both', (await brep()).displayMode)
  await screenshot('p192-06-display-both.png')

  await clickCommand('cad3d.brep.clear')
  await waitUntil(async () => (await brep()).results.length === 0, '清空缝合/修剪结果')
  expect((await brepObjectCount()) === 0, '清空后视口 overlay 归零')
  expect((await page.locator('[data-role="brep-results"]').count()) === 0, '清空后面板不再显示结果区')
  expect(/已清空 3 个 B-rep 结果/.test(await toasts()), '清空 notify 数量（缝合+两次修剪）', (await toasts()).slice(-120))
  // 内核里的结果确实释放了：再网格化应 404。
  const disposed = await postJson('/api/solid/brep/tessellate', { brepId: resultIds[0] })
  expect(disposed.status === 404, '清空后 brep tessellate 404（内核已释放）', `${disposed.status} ${disposed.text.slice(0, 120)}`)
  await screenshot('p192-07-cleared.png')

  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(422|503|409|404)/i.test(text) &&
      !/status of (422|503|409|404)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(unexpectedConsole.length === 0, '控制台无非预期 error', JSON.stringify(unexpectedConsole.slice(0, 3)))
} catch (error) {
  fatal = error
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 浏览器可能已关闭。
  }
  try {
    child.kill('SIGTERM')
    await wait(400)
    if (child.exitCode === null) child.kill('SIGKILL')
  } catch {
    // 服务可能已退出。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P192 真机冒烟（曲面缝合 / 按平面修剪 UI / M3 收尾）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
  'FAILED:',
  ...checks.filter((check) => !check.pass).map((check) => `- ${check.label}：${check.detail}`),
  '',
  '服务端日志末尾：',
  ...serverLines.slice(-12),
].join('\n')
writeFileSync(resolve(HERE, 'p192-verify-log.txt'), `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${resolve(HERE, 'p192-verify-log.txt')}`)
if (failed > 0 || fatal !== null) process.exitCode = 1
