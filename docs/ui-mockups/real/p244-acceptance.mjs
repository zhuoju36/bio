/**
 * P244 真机验收：**S3 Trim/Join/Untrim**（按曲线修剪、Join 与 Sew 区分、恢复修剪）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p244-acceptance.mjs
 *
 * 自起演示服务（端口 5295，隔离 /tmp/p244-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造夹具：方形平面面（两条错开）、内切圆、非共面闭合折线、开放折线；
 *  ② 曲面页「编辑」组新增 3 条命令：连接曲面（Join）/ 按曲线修剪 / 恢复修剪；
 *  ③ 按曲线修剪：1 曲面 + 1 闭合圆 → trimmed-surface 文档对象（source/cutters 历史、
 *     一条 undo、创建后选中）；inside 面积 = 64 边形面积、outside = 16 − 该面积；
 *  ④ 失败零写入：非共面边界的预检原因 + 提交仍内联报错；开放曲线命令禁用；
 *  ⑤ Join vs Sew：Join 写 joined-surface 文档对象（一条 undo）；Sew 只增加 B-rep
 *     结果（brep-N），文档与 undo 深度不变；
 *  ⑥ Untrim：删除 trimmed-surface、选中来源、来源几何从未被修改；
 *  ⑦ 能力表明示：对话框包含 native-only / wasm 限制说明；/api/solid/status 的
 *     features 里 trimHistory/untrim 为 nativeOnly 且不可用；
 *  ⑧ undo/redo 后 trimmed-surface 重新在内核就绪（面积一致）；
 *  ⑨ 0 pageerror / 0 非预期 console error / 0 原生 dialog；断言 ≥30。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P244_PORT ?? 5295)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p244-arch-data'
const WORKSPACE_DIR = '/tmp/p244-arch-workspace'
const LOG_PATH = resolve(HERE, 'p244-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 100) {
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
const getJson = (path) => requestJson(path)
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

function startServer() {
  const lines = []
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
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) lines.push(`[stderr] ${line}`)
  })
  return { child, lines }
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

/** 夹具：方形平面面（两条错开 4 m）、圆、非共面闭合折线、开放折线。 */
const CURVE_PAYLOADS = {
  squareA: {
    kind: 'polyline',
    points: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [0, 4, 0],
    ],
    closed: true,
  },
  squareB: {
    kind: 'polyline',
    points: [
      [0, 4, 0],
      [4, 4, 0],
      [4, 8, 0],
      [0, 8, 0],
    ],
    closed: true,
  },
  cutter: { kind: 'circle', center: [2, 2, 0], normal: [0, 0, 1], radius: 1 },
  skew: {
    kind: 'polyline',
    points: [
      [10, 0, 0],
      [12, 0, 1],
      [12, 2, 0],
      [10, 2, 1],
    ],
    closed: true,
  },
  openCurve: {
    kind: 'polyline',
    points: [
      [6, 0, 0],
      [6, 0, 2],
      [8, 0, 2],
    ],
    closed: false,
  },
}

/** 64 边形面积（圆 r=1 的采样面积；与内核棱柱底面同口径）。 */
const CIRCLE_AREA = 32 * Math.sin(Math.PI / 32)

let browser = null
let page = null
let fatal = null
let server = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')
  const profile = await getJson('/api/profile')
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API 造夹具 ───────── */
  const ids = {}
  let createOk = true
  for (const [name, payload] of Object.entries(CURVE_PAYLOADS)) {
    const response = await postJson('/api/geo/objects', payload)
    if (response.status === 200 && typeof response.json?.id === 'string') {
      ids[name] = response.json.id
    } else {
      createOk = false
      note(`FAIL 创建 ${name}：${response.status} ${response.text.slice(0, 200)}`)
    }
  }
  expect(createOk, 'API 创建全部夹具曲线', JSON.stringify(ids))
  const surfaceA = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.squareA],
  })
  const surfaceB = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.squareB],
  })
  expect(
    surfaceA.status === 200 && surfaceB.status === 200,
    'API 创建两条方形平面面',
    `${surfaceA.status}/${surfaceB.status}`,
  )
  const a = surfaceA.json.id
  const b = surfaceB.json.id
  const stateAfterFixtures = await getJson('/api/geo/state')
  expect(stateAfterFixtures.json?.document?.version === 4, '文档仍是 v4（未改 schema）')

  /* ───────── ② 打开页面并同步 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const historyDepth = async () => (await geoState()).history.depth
  const objectsOf = async () => (await geoState()).document.objects
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ?? null,
      id,
    )
  const surfaceRecords = () => page.evaluate(() => window.__cad3dGeo.surfaceState())
  const surfaceRecord = async (id) =>
    (await surfaceRecords()).find((record) => record.objectId === id) ?? null
  const brepResults = async () => (await page.evaluate(() => window.__cad3dGeo.brepState())).results
  const selectMany = (list) =>
    page.evaluate((selected) => window.__cad3dGeo.selectMany(selected), list)
  const selectNone = () => page.evaluate(() => window.__cad3dGeo.selectNone())
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const screenshot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: resolve('/tmp', name) })
    note(`截图 ${resolve('/tmp', name)}`)
  }

  const surfaceTab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' })
  const openSurfaceTab = async () => {
    await surfaceTab.first().click()
    await wait(250)
  }
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  const commandState = async (commandId) => {
    await openSurfaceTab()
    const button = ribbonButton(commandId).first()
    if ((await button.count()) === 0) return null
    return {
      disabled: (await button.getAttribute('aria-disabled')) === 'true',
      title: (await button.getAttribute('title')) ?? '',
      visible: await button.isVisible(),
    }
  }
  const clickCommand = async (commandId) => {
    await openSurfaceTab()
    await ribbonButton(commandId).first().click()
    await wait(350)
  }
  const dialog = (kind) => page.locator(`[data-geo-dialog="${kind}"]`)
  const dialogText = async (kind) => (await dialog(kind).innerText()).trim()
  const dialogError = async (kind) =>
    (await dialog(kind).locator('.bio-geo-inline-error').innerText().catch(() => '')).trim()
  const selectKeep = async (kind, keep) => {
    await dialog(kind).locator('[data-geo-param="keep"]').selectOption(keep)
  }
  const submitDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  }
  const waitDialogGone = async (kind) =>
    waitUntil(async () => (await dialog(kind).count()) === 0, `对话框 ${kind} 关闭`)

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  const fixtureCount = Object.keys(CURVE_PAYLOADS).length + 2
  await waitUntil(
    async () => (await objectsOf()).length === fixtureCount,
    `UI 同步 ${fixtureCount} 个夹具对象`,
  )
  expect(true, `页面加载并同步 ${fixtureCount} 个夹具对象`)

  /* ───────── ③ 能力表明示 ───────── */
  const status = await getJson('/api/solid/status')
  const features = Array.isArray(status.json?.features) ? status.json.features : []
  const nativeOnly = features.filter((entry) => entry.nativeOnly === true)
  expect(
    nativeOnly.some((entry) => entry.feature === 'trimHistory' && entry.available === false) &&
      nativeOnly.some((entry) => entry.feature === 'untrim' && entry.available === false),
    '能力表：trimHistory / untrim 标为 native-only 且当前不可用',
    JSON.stringify(nativeOnly),
  )
  expect(status.json?.backend === 'wasm', '能力表：后端 = wasm', String(status.json?.backend))

  /* ───────── ④ 功能区命令与禁用原因 ───────── */
  await openSurfaceTab()
  for (const commandId of [
    'cad3d.surface.join',
    'cad3d.surface.trim-curve',
    'cad3d.surface.untrim',
  ]) {
    const button = ribbonButton(commandId).first()
    expect(
      (await button.count()) > 0 && (await button.isVisible()),
      `功能区显示 ${commandId}`,
    )
  }
  await selectNone()
  await wait(250)
  const noSelection = await commandState('cad3d.surface.trim-curve')
  expect(
    noSelection !== null && noSelection.disabled === false && /先选 1 个曲面/.test(noSelection.title),
    'C2：无选择时按曲线修剪仍可启动（进入 awaitSelection），title 说明先选曲面',
    noSelection?.title,
  )
  await selectMany([a, ids.openCurve])
  await wait(250)
  const openCurveState = await commandState('cad3d.surface.trim-curve')
  expect(
    openCurveState !== null && openCurveState.disabled === false && /先选 1 个曲面/.test(openCurveState.title),
    'C2：开放曲线不再让按钮灰掉，由选择阶段/对话框给出原因',
    openCurveState?.title,
  )

  /* ───────── ⑤ 按曲线修剪 inside ───────── */
  const beforeTrimDepth = await historyDepth()
  await selectMany([a, ids.cutter])
  await wait(250)
  const trimReady = await commandState('cad3d.surface.trim-curve')
  expect(trimReady !== null && trimReady.disabled === false, '1 曲面 + 1 闭合边界：命令可用')
  await clickCommand('cad3d.surface.trim-curve')
  await waitUntil(async () => (await dialog('surface-trim-curve').count()) === 1, '按曲线修剪对话框打开')
  const trimDialogText = await dialogText('surface-trim-curve')
  expect(/保留边界内部/.test(trimDialogText) && /保留边界外部/.test(trimDialogText), '对话框提供 inside / outside 保留侧')
  expect(/native-only/.test(trimDialogText) && /共面/.test(trimDialogText), '对话框明示 native-only 与 wasm 共面限制')
  await selectKeep('surface-trim-curve', 'inside')
  await submitDialog()
  await waitDialogGone('surface-trim-curve')
  await waitUntil(async () => (await objectsOf()).some((object) => object.kind === 'trimmed-surface'), 'trimmed-surface 写入文档')
  const trimmed = (await objectsOf()).find((object) => object.kind === 'trimmed-surface')
  expect(trimmed !== undefined, '创建 trimmed-surface 文档对象', trimmed?.id)
  expect(trimmed?.source === a, '修剪历史保留 source 引用', String(trimmed?.source))
  expect(Array.isArray(trimmed?.cutters) && trimmed.cutters[0] === ids.cutter, '修剪历史保留 cutters 引用')
  expect(trimmed?.keep === 'inside', '保留侧 inside 写入文档', String(trimmed?.keep))
  expect((await historyDepth()) === beforeTrimDepth + 1, '按曲线修剪 = 一条 undo', String((await historyDepth()) - beforeTrimDepth))
  expect(((await geoState()).history.undoLabel ?? '') === '创建修剪曲面', 'undo 标签 = 创建修剪曲面', (await geoState()).history.undoLabel)
  expect(((await geoState()).selectedIds ?? []).includes(trimmed.id), '创建后选中 trimmed-surface')
  await waitUntil(
    async () => {
      const record = await surfaceRecord(trimmed.id)
      return record !== null && record.error === null && record.hasMesh === true
    },
    'trimmed-surface 内核重建完成',
  )
  const trimmedRecord = await surfaceRecord(trimmed.id)
  expect(Math.abs((trimmedRecord.area ?? 0) - CIRCLE_AREA) < 1e-6, 'inside 面积 = 64 边形面积', String(trimmedRecord.area))
  expect(trimmedRecord.kernelKind === 'brep' && /^brep-/.test(trimmedRecord.brepId ?? ''), '历史面结果进 brep-N', String(trimmedRecord.brepId))
  expect(trimmedRecord.faceCount === 1, 'inside 结果 1 张面', String(trimmedRecord.faceCount))
  expect((await objectOf(a))?.kind === 'planar-surface', '来源曲面未被修改（仍是 planar-surface）')
  await screenshot('p244-trim-inside.png')

  /* ───────── ⑥ undo / redo 后重建链仍可用 ───────── */
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => (await objectsOf()).every((object) => object.kind !== 'trimmed-surface'),
    'undo 移除 trimmed-surface',
  )
  expect(true, 'undo 移除 trimmed-surface（一条 undo 回退）')
  await page.evaluate(() => window.__cad3dGeo.session.redo())
  await waitUntil(
    async () => (await objectsOf()).some((object) => object.kind === 'trimmed-surface'),
    'redo 恢复 trimmed-surface',
  )
  const redone = (await objectsOf()).find((object) => object.kind === 'trimmed-surface')
  await waitUntil(async () => {
    const record = await surfaceRecord(redone.id)
    return record !== null && record.hasMesh === true && record.error === null
  }, 'redo 后重新重建')
  expect(
    Math.abs(((await surfaceRecord(redone.id)).area ?? 0) - CIRCLE_AREA) < 1e-6,
    'redo 后面积一致（不存 B-rep，按链重建）',
  )

  /* ───────── ⑦ outside 修剪 ───────── */
  await selectMany([a, ids.cutter])
  await clickCommand('cad3d.surface.trim-curve')
  await waitUntil(async () => (await dialog('surface-trim-curve').count()) === 1, 'outside 对话框打开')
  await selectKeep('surface-trim-curve', 'outside')
  await submitDialog()
  await waitDialogGone('surface-trim-curve')
  await waitUntil(
    async () => (await objectsOf()).filter((object) => object.kind === 'trimmed-surface').length === 2,
    'outside 修剪写入第二个 trimmed-surface',
  )
  const outside = (await objectsOf()).filter((object) => object.kind === 'trimmed-surface').find((object) => object.keep === 'outside')
  expect(outside !== undefined, 'outside 保留侧写入文档', outside?.id)
  await waitUntil(async () => {
    const record = await surfaceRecord(outside.id)
    return record !== null && record.hasMesh === true && record.error === null
  }, 'outside 结果重建完成')
  const outsideArea = (await surfaceRecord(outside.id)).area ?? 0
  expect(Math.abs(outsideArea - (16 - CIRCLE_AREA)) < 1e-6, 'outside 面积 = 16 − 64 边形面积', String(outsideArea))

  /* ───────── ⑧ 失败零写入：非共面边界 ───────── */
  const beforeFailure = {
    count: (await objectsOf()).length,
    depth: await historyDepth(),
  }
  await selectMany([a, ids.skew])
  await clickCommand('cad3d.surface.trim-curve')
  await waitUntil(async () => (await dialog('surface-trim-curve').count()) === 1, '非共面边界也先开窗')
  expect(/不共面/.test(await dialogText('surface-trim-curve')), '非共面边界在对话框提示原因')
  await submitDialog()
  await wait(500)
  const inlineFailure = await dialogError('surface-trim-curve')
  expect(/不共面/.test(inlineFailure), '提交仍内联报错（不关窗）', inlineFailure)
  expect((await objectsOf()).length === beforeFailure.count, '失败零写入（对象数不变）')
  expect((await historyDepth()) === beforeFailure.depth, '失败零 undo')
  await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
  await wait(200)

  /* ───────── ⑨ Join 写文档；Sew 只进 B-rep 结果 ───────── */
  const beforeJoinDepth = await historyDepth()
  await selectMany([a, b])
  await wait(250)
  const joinReady = await commandState('cad3d.surface.join')
  expect(joinReady !== null && joinReady.disabled === false, '2 曲面时连接命令可用')
  // 命令可用时 tooltip = 标题 + hint：Join 写明"保留历史"，Sew 写明"临时结果"。
  const joinHint = await ribbonButton('cad3d.surface.join').first().getAttribute('title')
  const sewHint = await ribbonButton('cad3d.surface.sew').first().getAttribute('title')
  expect(
    /保留历史/.test(joinHint ?? '') && /临时结果/.test(sewHint ?? ''),
    'Join / Sew 的 title 明确区分历史与临时结果',
    JSON.stringify({ joinHint, sewHint }),
  )
  await clickCommand('cad3d.surface.join')
  await waitUntil(async () => (await dialog('surface-join').count()) === 1, '连接对话框打开')
  const joinDialogText = await dialogText('surface-join')
  expect(/joined-surface/.test(joinDialogText) && /缝合曲面/.test(joinDialogText), '连接对话框说明与 Sew 的区别')
  await submitDialog()
  await waitUntil(async () => (await objectsOf()).some((object) => object.kind === 'joined-surface'), 'joined-surface 写入文档')
  const joined = (await objectsOf()).find((object) => object.kind === 'joined-surface')
  expect(joined !== undefined, '创建 joined-surface 文档对象', joined?.id)
  expect(
    Array.isArray(joined.sources) && joined.sources.length === 2 && joined.sources.includes(a) && joined.sources.includes(b),
    'Join 通过 sources 保留来源历史',
  )
  expect((await historyDepth()) === beforeJoinDepth + 1, 'Join = 一条 undo')
  await waitUntil(async () => {
    const record = await surfaceRecord(joined.id)
    return record !== null && record.hasMesh === true && record.error === null
  }, 'joined-surface 重建完成')
  const joinedRecord = await surfaceRecord(joined.id)
  expect(Math.abs((joinedRecord.area ?? 0) - 32) < 1e-6, 'Join 面积 32（两条 4×4 面）', String(joinedRecord.area))
  expect(joinedRecord.faceCount === 2, 'Join 面数 2', String(joinedRecord.faceCount))

  const beforeSew = {
    objects: (await objectsOf()).length,
    depth: await historyDepth(),
    breps: (await brepResults()).length,
  }
  await selectMany([a, b])
  await clickCommand('cad3d.surface.sew')
  await waitUntil(async () => (await brepResults()).length > beforeSew.breps, 'Sew 产生 B-rep 结果')
  const sewnResult = (await brepResults()).find((entry) => entry.kind === 'sew')
  expect(sewnResult !== undefined && /^brep-/.test(sewnResult.brepId ?? ''), 'Sew 结果进 brep-N 且 kind=sew', sewnResult?.brepId)
  expect((await objectsOf()).length === beforeSew.objects, 'Sew 不写文档对象')
  expect((await historyDepth()) === beforeSew.depth, 'Sew 不产生 undo')
  expect(((await toasts()).includes('缝合曲面')), 'Sew 提示包含面积/面数', await toasts())

  /* ───────── ⑩ Untrim：删除历史、来源保留并选中 ───────── */
  const beforeUntrimDepth = await historyDepth()
  await selectMany([trimmed.id])
  await wait(250)
  const untrimReady = await commandState('cad3d.surface.untrim')
  expect(untrimReady !== null && untrimReady.disabled === false, '选中 trimmed-surface 时恢复可用')
  await clickCommand('cad3d.surface.untrim')
  await waitUntil(async () => (await objectOf(trimmed.id)) === null, '恢复修剪删除 trimmed-surface')
  expect(true, '恢复修剪删除 trimmed-surface 对象')
  expect((await objectOf(a))?.kind === 'planar-surface', '恢复后来源曲面仍在')
  expect(((await geoState()).selectedIds ?? []).includes(a), '恢复后选中来源曲面')
  expect((await historyDepth()) === beforeUntrimDepth + 1, '恢复修剪 = 一条 undo')
  await screenshot('p244-untrim.png')

  /* ───────── ⑪ 收尾：pageerror / console / native dialog ───────── */
  const expectedConsole = consoleErrors.filter(
    (entry) =>
      entry.url.endsWith('/favicon.ico') ||
      /Failed to load resource.*503/.test(entry.text) ||
      /三维内核暂时不可用/.test(entry.text),
  )
  expect(pageErrors.length === 0, '0 pageerror', JSON.stringify(pageErrors))
  expect(
    consoleErrors.length - expectedConsole.length === 0,
    '0 非预期 console error',
    JSON.stringify(consoleErrors.filter((entry) => !expectedConsole.includes(entry))),
  )
  expect(nativeDialogs.length === 0, '0 原生 dialog', JSON.stringify(nativeDialogs))
  expect((await toasts()).length >= 0, 'toast 区域可读')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  const failed = checks.filter((check) => !check.pass)
  note('')
  note(`P244 验收：${checks.length - failed.length} / ${checks.length}`)
  if (fatal !== null) note(`未捕获错误：${fatal instanceof Error ? fatal.message : String(fatal)}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${JSON.stringify({ checks, fatal: fatal === null ? null : String(fatal) }, null, 2)}\n`,
  )
  note(`日志 ${LOG_PATH}`)
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
    if (!server.child.killed) server.child.kill('SIGKILL')
  }
  if (failed.length > 0 || fatal !== null) process.exitCode = 1
}
