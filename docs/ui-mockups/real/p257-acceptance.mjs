/**
 * P257 真机验收：**S4 高级曲面编辑（能落地部分）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p257-acceptance.mjs
 *
 * 自起演示服务（端口 5297，隔离 /tmp/p257-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 能力表：surfaceBlend / surfaceFillet / surfaceMatch / surfaceNetwork 四项
 *     native-only 且 wasm 不可用；
 *  ② 曲面页「高级编辑」组新增 10 条命令：前 6 条可落地，后 4 条只登记能力契约、
 *     始终禁用且 title 写明 native 阻塞；
 *  ③ OffsetSrf：1 个平面面 + 0.5 m → offset-surface 文档对象（source/distance、
 *     一条 undo、创建后选中），内核面积 8、bounds z=0.5；来源几何未变；
 *  ④ 失败保留：距离 0 内联报错、零写入、来源不变；撤销/重做恢复；
 *  ⑤ Shell：同一张面 0.1 m 壁厚 → shell-surface（体积 0.8、面积 17.2、6 面）、
 *     一条 undo；
 *  ⑥ Flip：options.flipped 取反（面积不变、一条 undo），链尾出现 flip；
 *  ⑦ EdgeSrf：2 / 3 / 4 条开放边各建一张 patch-surface，面积 8；1 条 / 5 条
 *     内联报错零写入；
 *  ⑧ Rebuild：重放内核结果、不写历史；
 *  ⑨ 接缝检查：整圆旋转面接缝边 2 条、平面 0 条，命令只报告事实；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog；断言 ≥30。
 */
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P257_PORT ?? 5397)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p257-arch-data'
const WORKSPACE_DIR = '/tmp/p257-arch-workspace'
const LOG_PATH = resolve(HERE, 'p257-verify-log.txt')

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

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
  })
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

/** 夹具：方形平面、2/3/4 条开放边、圆与旋转轮廓。 */
const CURVE_PAYLOADS = {
  square: {
    kind: 'polyline',
    points: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 2, 0],
      [0, 2, 0],
    ],
    closed: true,
  },
  lineA: { kind: 'line', start: [0, 0, 3], end: [4, 0, 3] },
  lineB: { kind: 'line', start: [0, 0, 5], end: [4, 0, 5] },
  triA: { kind: 'line', start: [6, 0, 3], end: [10, 0, 3] },
  triB: { kind: 'line', start: [10, 0, 3], end: [8, 4, 3] },
  triC: { kind: 'line', start: [8, 4, 3], end: [6, 0, 3] },
  quadA: { kind: 'line', start: [12, 0, 3], end: [16, 0, 3] },
  quadB: { kind: 'line', start: [16, 0, 3], end: [16, 2, 3] },
  quadC: { kind: 'line', start: [16, 2, 3], end: [12, 2, 3] },
  quadD: { kind: 'line', start: [12, 2, 3], end: [12, 0, 3] },
  fifth: { kind: 'line', start: [18, 0, 3], end: [20, 0, 3] },
  revolveProfile: {
    kind: 'polyline',
    points: [
      [1, 0, 0],
      [2, 0, 0],
      [2, 0, 2],
      [1, 0, 2],
    ],
    closed: true,
  },
}

let browser = null
let page = null
let fatal = null
let server = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  // 端口必须真的是本次起的服务：占用时 waitForServer 会连到旧进程，
  // 造成"测试跑在旧构建上"的假象（p257 首轮踩过）。
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P257_PORT`)
  }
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
  const surfaceResponse = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.square],
  })
  expect(surfaceResponse.status === 200, 'API 创建方形平面面', String(surfaceResponse.status))
  const planar = surfaceResponse.json.id
  const revolveResponse = await postJson('/api/geo/objects', {
    kind: 'revolve-surface',
    profile: ids.revolveProfile,
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: Math.PI * 2,
  })
  expect(revolveResponse.status === 200, 'API 创建整圆旋转面', String(revolveResponse.status))
  const revolve = revolveResponse.json.id

  // 预热 wasm 内核：页面首个曲面请求若撞上 worker 启动会得到一次 503，
  // 控制台会留下一条“Failed to load resource”，容易被误判成非预期错误。
  const warm = await getJson('/api/solid/status')
  expect(warm.status === 200, 'wasm 内核预热成功', String(warm.status))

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
  const fillParam = async (kind, param, value) => {
    const input = dialog(kind).locator(`[data-geo-param="${param}"]`)
    await input.fill(String(value))
  }
  const submitDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  }
  const waitDialogGone = async (kind) =>
    waitUntil(async () => (await dialog(kind).count()) === 0, `对话框 ${kind} 关闭`)

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  const fixtureCount = Object.keys(CURVE_PAYLOADS).length + 2
  const synced = await waitUntil(
    async () => {
      const count = (await objectsOf()).length
      return count >= fixtureCount ? count : 0
    },
    `UI 同步 ${fixtureCount} 个夹具对象`,
  )
  expect(
    synced >= fixtureCount,
    `页面加载并同步 ≥${fixtureCount} 个夹具对象`,
    String(synced),
  )

  /* ───────── ③ 能力表：四项高级能力 native-only ───────── */
  const status = await getJson('/api/solid/status')
  const features = Array.isArray(status.json?.features) ? status.json.features : []
  for (const feature of ['surfaceBlend', 'surfaceFillet', 'surfaceMatch', 'surfaceNetwork']) {
    const entry = features.find((item) => item.feature === feature)
    expect(
      entry !== undefined && entry.nativeOnly === true && entry.available === false,
      `能力表 ${feature} = native-only 且当前不可用`,
      JSON.stringify(entry),
    )
  }
  expect(status.json?.backend === 'wasm', '能力表后端 = wasm', String(status.json?.backend))

  /* ───────── ④ 功能区命令 ───────── */
  await openSurfaceTab()
  for (const commandId of [
    'cad3d.surface.offset-srf',
    'cad3d.surface.shell',
    'cad3d.surface.edge-srf',
    'cad3d.surface.flip',
    'cad3d.surface.rebuild',
    'cad3d.surface.seam',
  ]) {
    const button = ribbonButton(commandId).first()
    expect((await button.count()) > 0 && (await button.isVisible()), `功能区显示 ${commandId}`)
  }
  for (const commandId of [
    'cad3d.surface.blend',
    'cad3d.surface.fillet-srf',
    'cad3d.surface.match-srf',
    'cad3d.surface.network-srf',
  ]) {
    const state = await commandState(commandId)
    expect(state !== null && state.disabled === true, `${commandId} 始终禁用（native-only）`)
    expect(/native/i.test(state?.title ?? ''), `${commandId} title 明示 native 阻塞`, state?.title)
  }

  /* ───────── ⑤ OffsetSrf ───────── */
  await selectMany([planar])
  await wait(250)
  const offsetReady = await commandState('cad3d.surface.offset-srf')
  expect(offsetReady !== null && offsetReady.disabled === false, '1 个曲面：偏移曲面命令可用')
  const beforeOffsetDepth = await historyDepth()
  await clickCommand('cad3d.surface.offset-srf')
  await waitUntil(async () => (await dialog('surface-offset').count()) === 1, '偏移曲面对话框打开')
  const offsetText = await dialogText('surface-offset')
  expect(/offset-surface/.test(offsetText) && /一条 undo/.test(offsetText), '偏移对话框说明写文档历史与 undo')
  await fillParam('surface-offset', 'distance', '0.5')
  await submitDialog()
  await waitDialogGone('surface-offset')
  await waitUntil(async () => (await objectsOf()).some((object) => object.kind === 'offset-surface'), 'offset-surface 写入文档')
  const offset = (await objectsOf()).find((object) => object.kind === 'offset-surface')
  expect(offset !== undefined, '创建 offset-surface 文档对象', offset?.id)
  expect(offset?.source === planar, '偏移历史 source = 来源曲面', String(offset?.source))
  expect(offset?.distance === 0.5, '偏移历史 distance = 0.5', String(offset?.distance))
  expect((await historyDepth()) === beforeOffsetDepth + 1, '偏移曲面 = 一条 undo')
  expect(((await geoState()).history.undoLabel ?? '') === '创建偏移曲面', 'undo 标签 = 创建偏移曲面')
  expect(((await geoState()).selectedIds ?? []).includes(offset.id), '创建后选中 offset-surface')
  await waitUntil(async () => {
    const record = await surfaceRecord(offset.id)
    return record !== null && record.error === null && record.hasMesh === true
  }, 'offset-surface 内核结果完成')
  const offsetRecord = await surfaceRecord(offset.id)
  expect(Math.abs((offsetRecord?.area ?? 0) - 8) < 1e-9, '偏移面内核面积 = 8', String(offsetRecord?.area))
  expect(offsetRecord?.kernelKind === 'brep' && /^brep-/.test(offsetRecord?.brepId ?? ''), '偏移结果进 brep-N', String(offsetRecord?.brepId))
  const offsetBounds = offsetRecord?.info?.bounds
  expect(
    Array.isArray(offsetBounds?.min) && Math.abs(offsetBounds.min[2] - 0.5) < 1e-9,
    '偏移 +0.5 后包围盒 z = 0.5',
    JSON.stringify(offsetBounds),
  )
  expect((await objectOf(planar))?.kind === 'planar-surface', '来源平面面未被修改')
  await screenshot('p257-offset.png')

  /* ───────── ⑥ 失败保留 + undo/redo ───────── */
  await selectMany([planar])
  await clickCommand('cad3d.surface.offset-srf')
  await waitUntil(async () => (await dialog('surface-offset').count()) === 1, '偏移对话框再次打开')
  await fillParam('surface-offset', 'distance', '0')
  const depthBeforeBad = await historyDepth()
  const countBeforeBad = (await objectsOf()).length
  await submitDialog()
  await wait(300)
  const badOffsetError = await dialogError('surface-offset')
  expect(/不能为 0/.test(badOffsetError), '偏移距离 0 内联报错', badOffsetError)
  expect((await historyDepth()) === depthBeforeBad, '非法偏移零写入（历史不变）')
  expect((await objectsOf()).length === countBeforeBad, '非法偏移零写入（对象数不变）')
  await page.keyboard.press('Escape').catch(() => {})
  await wait(200)

  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => (await objectsOf()).every((object) => object.kind !== 'offset-surface'),
    'undo 移除 offset-surface',
  )
  expect(true, 'undo 移除 offset-surface（一条 undo 回退）')
  await page.evaluate(() => window.__cad3dGeo.session.redo())
  await waitUntil(
    async () => (await objectsOf()).some((object) => object.kind === 'offset-surface'),
    'redo 恢复 offset-surface',
  )
  expect(true, 'redo 恢复 offset-surface')
  await waitUntil(async () => (await surfaceRecord(offset.id))?.hasMesh === true, 'redo 后偏移面重新有网格')

  /* ───────── ⑦ Shell ───────── */
  await selectMany([planar])
  await clickCommand('cad3d.surface.shell')
  await waitUntil(async () => (await dialog('surface-shell').count()) === 1, '壳曲面对话框打开')
  const shellText = await dialogText('surface-shell')
  expect(/shell-surface/.test(shellText) && /一条 undo/.test(shellText), '壳对话框说明写文档历史与 undo')
  const beforeShellDepth = await historyDepth()
  await fillParam('surface-shell', 'thickness', '0.1')
  await submitDialog()
  await waitDialogGone('surface-shell')
  await waitUntil(async () => (await objectsOf()).some((object) => object.kind === 'shell-surface'), 'shell-surface 写入文档')
  const shell = (await objectsOf()).find((object) => object.kind === 'shell-surface')
  expect(shell?.source === planar && shell?.thickness === 0.1, '壳历史 source/thickness 正确', JSON.stringify(shell))
  expect((await historyDepth()) === beforeShellDepth + 1, '壳曲面 = 一条 undo')
  await waitUntil(async () => {
    const record = await surfaceRecord(shell.id)
    return record !== null && record.error === null && record.hasMesh === true
  }, 'shell-surface 内核结果完成')
  const shellRecord = await surfaceRecord(shell.id)
  expect(Math.abs((shellRecord?.info?.volume ?? 0) - 0.8) < 1e-9, '壳体积 = 0.8', String(shellRecord?.info?.volume))
  expect(Math.abs((shellRecord?.area ?? 0) - 17.2) < 1e-9, '壳面积 = 17.2', String(shellRecord?.area))
  expect(shellRecord?.faceCount === 6, '壳结果 6 张面', String(shellRecord?.faceCount))
  await screenshot('p257-shell.png')

  /* ───────── ⑧ Flip ───────── */
  await selectMany([planar])
  const beforeFlipDepth = await historyDepth()
  await clickCommand('cad3d.surface.flip')
  await waitUntil(async () => (await objectOf(planar))?.options?.flipped === true, 'planar options.flipped = true')
  expect(true, '翻转方向写入 options.flipped = true')
  expect((await historyDepth()) === beforeFlipDepth + 1, '翻转 = 一条 update/undo')
  await waitUntil(async () => {
    const record = await surfaceRecord(planar)
    return record !== null && record.error === null && record.hasMesh === true
  }, '翻转后曲面链重建完成')
  const flippedRecord = await surfaceRecord(planar)
  expect(Math.abs((flippedRecord?.area ?? 0) - 8) < 1e-9, '翻转后面积不变 = 8', String(flippedRecord?.area))
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectOf(planar))?.options?.flipped !== true, 'undo 恢复未翻转')
  expect(true, 'undo 恢复未翻转')

  /* ───────── ⑨ EdgeSrf 2 / 3 / 4 边 ───────── */
  const buildEdge = async (boundaryIds) => {
    await selectMany(boundaryIds)
    await wait(250)
    const ready = await commandState('cad3d.surface.edge-srf')
    expect(ready !== null && ready.disabled === false, `EdgeSrf ${boundaryIds.length} 条边界命令可用`)
    const depth = await historyDepth()
    const beforeCount = (await objectsOf()).filter(
      (object) => object.kind === 'patch-surface',
    ).length
    await clickCommand('cad3d.surface.edge-srf')
    await waitUntil(async () => (await dialog('surface-edge-srf').count()) === 1, 'EdgeSrf 对话框打开')
    await submitDialog()
    await waitDialogGone('surface-edge-srf')
    await waitUntil(
      async () =>
        (await objectsOf()).filter((object) => object.kind === 'patch-surface').length >
        beforeCount,
      'EdgeSrf 写入 patch-surface',
    )
    const created = (await objectsOf())
      .filter((object) => object.kind === 'patch-surface')
      .at(-1)
    expect((await historyDepth()) === depth + 1, `EdgeSrf ${boundaryIds.length} 边 = 一条 undo`)
    return created
  }
  const edge2 = await buildEdge([ids.lineA, ids.lineB])
  expect(JSON.stringify(edge2?.boundaries) === JSON.stringify([ids.lineA, ids.lineB]), '2 边 patch 引用正确', JSON.stringify(edge2?.boundaries))
  await waitUntil(async () => (await surfaceRecord(edge2.id))?.hasMesh === true, '2 边 EdgeSrf 内核完成')
  expect(Math.abs(((await surfaceRecord(edge2.id))?.area ?? 0) - 8) < 1e-6, '2 边直纹面面积 = 8', String((await surfaceRecord(edge2.id))?.area))

  const edge3 = await buildEdge([ids.triA, ids.triB, ids.triC])
  expect(edge3?.boundaries?.length === 3, '3 边 patch 引用 3 条边界', String(edge3?.boundaries?.length))
  await waitUntil(async () => (await surfaceRecord(edge3.id))?.hasMesh === true, '3 边 EdgeSrf 内核完成')
  expect(Math.abs(((await surfaceRecord(edge3.id))?.area ?? 0) - 8) < 1e-6, '3 边填充面面积 = 8', String((await surfaceRecord(edge3.id))?.area))

  const edge4 = await buildEdge([ids.quadA, ids.quadB, ids.quadC, ids.quadD])
  expect(edge4?.boundaries?.length === 4, '4 边 patch 引用 4 条边界', String(edge4?.boundaries?.length))
  await waitUntil(async () => (await surfaceRecord(edge4.id))?.hasMesh === true, '4 边 EdgeSrf 内核完成')
  expect(Math.abs(((await surfaceRecord(edge4.id))?.area ?? 0) - 8) < 1e-6, '4 边填充面面积 = 8', String((await surfaceRecord(edge4.id))?.area))
  await screenshot('p257-edgesrf.png')

  /* ───────── ⑩ EdgeSrf 非法选择：1 条 / 5 条零写入 ───────── */
  for (const [boundaryIds, label, pattern] of [
    [[ids.lineA], '1 条', /2–4 条/],
    [[ids.lineA, ids.lineB, ids.triA, ids.triB, ids.triC], '5 条', /最多 4 条/],
  ]) {
    await selectMany(boundaryIds)
    await wait(250)
    const state = await commandState('cad3d.surface.edge-srf')
    expect(state !== null && state.disabled === true, `EdgeSrf ${label}边界命令禁用`)
    expect(pattern.test(state?.title ?? ''), `EdgeSrf ${label}边界给出可操作原因`, state?.title)
  }

  /* ───────── ⑪ Rebuild：不写历史 ───────── */
  await selectMany([planar])
  const beforeRebuildDepth = await historyDepth()
  await clickCommand('cad3d.surface.rebuild')
  await waitUntil(async () => {
    const record = await surfaceRecord(planar)
    return record !== null && record.hasMesh === true
  }, '重建后曲面仍有网格')
  expect((await historyDepth()) === beforeRebuildDepth, '重建曲面不写文档历史')
  expect(/重建/.test(await toasts()), '重建命令给出结果播报')
  await screenshot('p257-rebuild.png')

  /* ───────── ⑫ 接缝检查 ───────── */
  await selectMany([revolve])
  await waitUntil(async () => {
    const record = await surfaceRecord(revolve)
    return record !== null && record.hasMesh === true && Number.isFinite(record.seamCount)
  }, '旋转面接缝数返回')
  const revolveRecord = await surfaceRecord(revolve)
  expect(revolveRecord?.seamCount === 2, '整圆旋转面接缝边 = 2', String(revolveRecord?.seamCount))
  await clickCommand('cad3d.surface.seam')
  await waitUntil(async () => /接缝边/.test(await toasts()), '接缝检查播报')
  expect(/接缝边 2 条/.test(await toasts()), '接缝检查播报 2 条接缝', await toasts())
  await selectMany([planar])
  await waitUntil(async () => {
    const record = await surfaceRecord(planar)
    return record !== null && record.hasMesh === true && Number.isFinite(record.seamCount)
  }, '平面接缝数返回')
  expect((await surfaceRecord(planar))?.seamCount === 0, '平面接缝边 = 0', String((await surfaceRecord(planar))?.seamCount))

  /* ───────── ⑬ 控制台 / 原生 dialog ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 3).join(' | '))
  const unexpected = consoleErrors.filter(
    (entry) =>
      !/favicon|Failed to load resource.*404|net::ERR/.test(entry.text) &&
      !/三维内核|solid-|surface-/.test(entry.text) &&
      !/favicon/.test(entry.url ?? '') &&
      // arch-scheme 下没有结构服务，页面后台的 /api/struct/state 会 503；
      // 它与 CAD3D/S4 无关，不纳入本任务的控制台判定。
      !/\/api\/struct\//.test(entry.url ?? ''),
  )
  for (const entry of unexpected.slice(0, 3)) note(`DEBUG console ${entry.text} @ ${entry.url}`)
  expect(
    unexpected.length === 0,
    '0 非预期 console error',
    unexpected.slice(0, 3).map((entry) => `${entry.text} @ ${entry.url}`).join(' | '),
  )
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  if (page !== null) {
    try {
      const count = await page.evaluate(
        () => window.__cad3dGeo?.state?.().document?.objects?.length ?? -1,
      )
      note(`DEBUG 页面对象数=${count}`)
    } catch {
      // 页面可能已关闭；调试信息不是结论。
    }
  }
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
    if (!server.child.killed) server.child.kill('SIGKILL')
  }
  const passed = checks.filter((check) => check.pass).length
  note(`SUMMARY ${passed}/${checks.length} PASS${fatal === null ? '' : '，有 FATAL'}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (fatal !== null) process.exitCode = 1
  else if (checks.some((check) => check.pass !== true)) process.exitCode = 1
}
