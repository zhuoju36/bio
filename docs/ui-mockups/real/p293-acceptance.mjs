/**
 * P293 真机验收：**文档级 NURBS 曲面**（创建 / 保存 / 重开 / 移动极点 / 重建 /
 * undo / native 缺失禁用）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p293-acceptance.mjs
 *   # 无 native 模式（显式禁用 sidecar）：
 *   BIO_OCCT_NATIVE_BIN= node docs/ui-mockups/real/p293-acceptance.mjs
 *
 * 自起演示服务（端口 5423，隔离 /tmp/p293-*，BIO_PROFILE=arch-scheme）：
 *  ① HTTP：`POST /api/geo/objects kind:nurbs-surface` 建文档曲面（clamped 均匀
 *     节点），一条 undo；非法节点 422 零写入；
 *  ② 命令：功能区「曲面 → NURBS」两条命令在册；native 模式下选中曲面后
 *     「控制点编辑」可用；
 *  ③ 客户端：create 命令建 3×3 默认控制网；surface-spec 返回 control-net 步骤，
 *     native sidecar 重建面并进入曲面会话（area/mesh 就绪）；
 *  ④ AI 工具：`cad.create_nurbs_surface` / `cad.edit_surface_poles` 各一条 undo；
 *  ⑤ 控制点编辑：极点网 9 个标记；单击选中 1 个、Shift 单击加选 2 个；真实鼠标
 *     拖一个选中极点 → 两个极点一起移动（一条 undo）；undo/redo 恢复；
 *     框选极点（空白拖拽）→ 9 个全选；
 *  ⑥ 保存 / 打开：极点/次数/闭合标志往返一致，历史清空，重开后 native 面重建；
 *  ⑦ native 缺失：控制点编辑命令禁用且 title 明示 BIO_OCCT_NATIVE_BIN；点击只
 *     报告原因、不发 `/api/native/surface/*` 请求；文档创建/保存仍可用（数据不丢）；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言数：native 模式 ≥ 30、无 native 模式 ≥ 22（两种模式本文件都跑）。
 */
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P293_PORT ?? 5423)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p293-arch-data'
const WORKSPACE_DIR = '/tmp/p293-arch-workspace'
const LOG_PATH = resolve(HERE, 'p293-verify-log.txt')
const DEFAULT_NATIVE_BIN = '/tmp/bio-occt-sidecar/bin/bio-occt-sidecar'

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
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

const explicitBin = process.env['BIO_OCCT_NATIVE_BIN']
const nativeAvailable =
  explicitBin !== undefined
    ? explicitBin.trim() !== '' && existsSync(explicitBin.trim())
    : existsSync(DEFAULT_NATIVE_BIN)
const nativeBin = explicitBin !== undefined ? explicitBin.trim() : DEFAULT_NATIVE_BIN

function startServer() {
  const lines = []
  const env = {
    ...process.env,
    PORT: String(PORT),
    BIO_PROFILE: 'arch-scheme',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  }
  if (nativeAvailable) {
    env.BIO_OCCT_NATIVE_BIN = nativeBin
  } else {
    delete env.BIO_OCCT_NATIVE_BIN
  }
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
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
  return new Promise((resolvePort) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolvePort(true)
    })
    socket.once('error', () => resolvePort(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolvePort(false)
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

let browser = null
let page = null
let fatal = null
let server = null
const pageErrors = []
const consoleErrors = []

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P293_PORT`)
  }
  server = startServer()
  note(
    `演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，` +
      `native=${nativeAvailable ? nativeBin : '不可用'}）`,
  )
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1680, height: 980 } })
  page = await context.newPage()
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const failedResponses = []
  page.on('response', (response) => {
    if (response.status() < 400) return
    failedResponses.push(`${response.status()} ${response.url()}`)
  })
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
  const objectsOf = async () => (await geoState()).document.objects
  const historyDepth = async () => (await geoState()).history.depth
  const historyLabel = async () => (await geoState()).history.undoLabel
  const surfaceInfo = (id) =>
    page.evaluate((objectId) => window.__cad3dGeo.surfaceSession.getInfo(objectId) ?? null, id)
  const nurbsSurface = (id) =>
    page.evaluate((objectId) => window.__cad3dGeo.nurbsSurface(objectId), id)
  const nurbsSurfaceEdit = () => page.evaluate(() => window.__cad3dGeo.nurbsSurfaceEdit())
  const surfaceSessionState = () =>
    page.evaluate(() => window.__cad3dGeo.surfaceSession.state?.() ?? [])
  const callAiTool = (name, args) =>
    page.evaluate(
      ([toolName, toolArgs]) => window.__cad3dGeo.callAiTool(toolName, toolArgs),
      [name, args ?? {}],
    )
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
    await wait(500)
  }

  const NURBS_POLES = [
    [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
    [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
  ]

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  note('页面已加载：三维视口 + 几何面板')

  /* ───────── ① HTTP：文档级 NURBS 曲面创建 / 校验 / undo ───────── */
  const depth0 = await historyDepth()
  const created = await postJson('/api/geo/objects', {
    kind: 'nurbs-surface',
    degreeU: 2,
    degreeV: 2,
    poles: NURBS_POLES,
    knotsU: [0, 1],
    multiplicitiesU: [3, 3],
    knotsV: [0, 1],
    multiplicitiesV: [3, 3],
    closedU: false,
    closedV: false,
  })
  expect(created.status === 200, 'POST kind:nurbs-surface → 200', String(created.status))
  const httpId = created.json?.id
  expect(/^sf-\d+$/.test(String(httpId)), 'NURBS 曲面 id 是 sf- 前缀', String(httpId))
  const httpObject = (created.json?.document?.objects ?? []).find(
    (object) => object.id === httpId,
  )
  expect(httpObject?.kind === 'nurbs-surface', '文档出现 nurbs-surface 对象')
  expect(
    Array.isArray(httpObject?.poles) && httpObject.poles.length === 3 && httpObject.poles[0]?.length === 3,
    '控制网 3×3 极点落文档',
    JSON.stringify(httpObject?.poles?.length),
  )
  expect(
    JSON.stringify(httpObject?.knotsU) === '[0,1]' &&
      JSON.stringify(httpObject?.multiplicitiesU) === '[3,3]',
    'clamped 均匀节点落文档',
    `${JSON.stringify(httpObject?.knotsU)} / ${JSON.stringify(httpObject?.multiplicitiesU)}`,
  )
  expect(created.json?.history?.undoLabel === '创建 NURBS 曲面', '创建是一条 undo', created.json?.history?.undoLabel)
  expect(created.json?.history?.depth === depth0 + 1, '历史深度 +1', String(created.json?.history?.depth))

  // 非 clamped 节点：422 零写入。
  const invalidDepth = (await getJson('/api/geo/state')).json?.history?.depth ?? -1
  const invalid = await postJson('/api/geo/objects', {
    kind: 'nurbs-surface',
    degreeU: 1,
    degreeV: 2,
    poles: NURBS_POLES,
    knotsU: [0, 0.5, 1],
    multiplicitiesU: [2, 1, 2],
    knotsV: [0, 1],
    multiplicitiesV: [3, 3],
    closedU: false,
    closedV: false,
  })
  expect(invalid.status === 422, '非 clamped 节点 → 422', String(invalid.status))
  const afterInvalid = await getJson('/api/geo/state')
  expect(
    (afterInvalid.json?.history?.depth ?? -1) === invalidDepth,
    '422 零写入（历史深度不变）',
    String(afterInvalid.json?.history?.depth),
  )

  /* ───────── ② 功能区：NURBS 组两条命令 ───────── */
  await openSurfaceTab()
  const groupLabels = await page.locator('.bio-shell-ribbon-group-label').allInnerTexts()
  expect(groupLabels.some((label) => label.trim() === 'NURBS'), '功能区显示「NURBS」组', groupLabels.join(' / '))
  for (const commandId of ['cad3d.surface.nurbs', 'cad3d.surface.control-pole-edit']) {
    const button = ribbonButton(commandId).first()
    expect((await button.count()) > 0 && (await button.isVisible()), `功能区显示 ${commandId}`)
  }

  /* ───────── ③ 命令创建默认控制网（3×3） ───────── */
  const beforeCreate = await objectsOf()
  await clickCommand('cad3d.surface.nurbs')
  const afterCreate = await waitUntil(
    async () => {
      const list = await objectsOf()
      return list.length > beforeCreate.length ? list : false
    },
    '命令创建 NURBS 曲面',
  )
  const commandId = afterCreate.filter((object) => object.kind === 'nurbs-surface').at(-1)?.id
  expect(/^sf-\d+$/.test(String(commandId)), '命令创建出 sf- 对象', String(commandId))
  const commandObject = afterCreate.find((object) => object.id === commandId)
  expect(commandObject?.poles?.length === 3 && commandObject?.poles?.[0]?.length === 3, '默认 3×3 控制网')
  expect(commandObject?.degreeU === 2 && commandObject?.degreeV === 2, '默认双 2 度')
  const selectedAfterCreate = await page.evaluate(() => window.__cad3dGeo.state().selectedIds ?? [])
  expect(selectedAfterCreate.includes(commandId), '创建后选中新曲面', JSON.stringify(selectedAfterCreate))
  expect((await toasts()).includes('NURBS 曲面'), '创建后 toast 报告摘要')

  if (!nativeAvailable) {
    /* ───────── ⑦ 无 native：控制点编辑禁用、点击不发原生请求 ───────── */
    const editState = await commandState('cad3d.surface.control-pole-edit')
    expect(editState !== null && editState.disabled === true, '无 native：控制点编辑禁用')
    expect(
      /BIO_OCCT_NATIVE_BIN/.test(editState?.title ?? ''),
      '无 native：title 明示 BIO_OCCT_NATIVE_BIN',
      editState?.title,
    )
    const requests = []
    page.on('request', (request) => {
      if (request.url().includes('/api/native/surface/')) requests.push(request.url())
    })
    await ribbonButton('cad3d.surface.control-pole-edit').first().click({ force: true })
    await wait(500)
    expect(requests.length === 0, '禁用命令不调用 /api/native/surface/*', String(requests.length))
    const edit = await nurbsSurfaceEdit()
    expect(edit.target === null, '无 native：未进入控制点编辑')
    // 文档数据仍可用：会话记录错误原因、没有网格。
    const record = await waitUntil(
      async () => {
        const info = await surfaceInfo(commandId)
        return info !== null ? info : false
      },
      '曲面会话记录',
      30000,
    )
    expect(record.hasMesh !== true, '无 native：不伪造曲面网格')
    expect(/BIO_OCCT_NATIVE_BIN/.test(String(record.error)), '无 native：会话记录可读原因', String(record.error).slice(0, 80))
    // 保存/重开仍保留文档（数据不丢）。
    const savedOff = await postJson('/api/geo/save', {})
    expect(savedOff.status === 200, '无 native：保存 200', String(savedOff.status))
    const openedOff = await postJson('/api/geo/open', {})
    expect(openedOff.status === 200, '无 native：打开 200', String(openedOff.status))
    const reopenedOff = (openedOff.json?.document?.objects ?? []).find(
      (object) => object.id === commandId,
    )
    expect(reopenedOff?.kind === 'nurbs-surface', '无 native：重开后控制网仍在')
    note('无 native 模式断言完成；跳过控制点交互部分')
  } else {
    /* ───────── ③ 原生重建：面/网格/面积进入曲面会话 ───────── */
    const record = await waitUntil(
      async () => {
        const info = await surfaceInfo(commandId)
        return info !== null && info.hasMesh === true ? info : false
      },
      'native 曲面网格就绪',
      60000,
    )
    expect(record.kernelKind === 'native', '曲面会话走 native 控制网路径', record.kernelKind)
    expect(/^surface-\d+$/.test(String(record.surfaceId)), 'native surfaceId', String(record.surfaceId))
    expect(Math.abs((record.area ?? 0) - 8) < 1e-6, '默认平面控制网面积 = 8 m²（4 m × 2 m）', String(record.area))
    expect((record.faceCount ?? 0) >= 1, '未修剪面 faceCount ≥ 1', String(record.faceCount))

    /* ───────── ④ AI 工具：创建 / 移动极点 ───────── */
    const aiCreate = await callAiTool('cad.create_nurbs_surface', {
      poles: [
        [[0, 0, 1], [0, 1, 1]],
        [[1, 0, 1], [1, 1, 1]],
        [[2, 0, 1], [2, 1, 1]],
      ],
      degreeU: 2,
      degreeV: 1,
    })
    expect(aiCreate.ok === true, 'cad.create_nurbs_surface → ok', JSON.stringify(aiCreate).slice(0, 160))
    const aiId = aiCreate.value?.surfaceId
    expect(/^sf-\d+$/.test(String(aiId)), 'AI 创建出 sf- 对象', String(aiId))
    expect(aiCreate.value?.history?.undoLabel === '创建 NURBS 曲面', 'AI 创建一条 undo')
    const aiObject = await nurbsSurface(aiId)
    expect(aiObject?.poles?.[2]?.[1]?.[2] === 1, 'AI 极点网格落文档', JSON.stringify(aiObject?.poles?.[2]?.[1]))
    expect(aiObject?.descriptor?.degreeV === 1, 'AI 次数落文档')

    const aiEdit = await callAiTool('cad.edit_surface_poles', {
      objectId: aiId,
      moves: [
        { u: 1, v: 1, point: [1, 1, 3] },
        { u: 2, v: 0, point: [2, 0, 3] },
      ],
    })
    expect(aiEdit.ok === true, 'cad.edit_surface_poles → ok', JSON.stringify(aiEdit).slice(0, 160))
    expect(aiEdit.value?.moved === 2, '整批移动 2 个极点')
    const aiMoved = await nurbsSurface(aiId)
    expect(aiMoved?.poles?.[1]?.[1]?.[2] === 3 && aiMoved?.poles?.[2]?.[0]?.[2] === 3, 'AI 极点坐标落文档', JSON.stringify(aiMoved?.poles))

    /* ───────── ⑤ 控制点编辑：极点网 / 单击 / Shift 加选 / 拖动 / undo ───────── */
    await page.evaluate((objectId) => window.__cad3dGeo.selectMany([objectId]), commandId)
    const editState = await commandState('cad3d.surface.control-pole-edit')
    expect(editState !== null && editState.disabled === false, 'native：选中 NURBS 曲面后控制点编辑可用', editState?.title)
    await clickCommand('cad3d.surface.control-pole-edit')
    const editing = await nurbsSurfaceEdit()
    expect(editing.target === commandId, '进入控制点编辑（记录对象 id）', String(editing.target))
    expect(editing.markers.length === 9, '覆盖层显示 9 个极点', String(editing.markers.length))
    expect(editing.selection.length === 0, '初始未选极点')
    await screenshot('p293-01-control-poles.png')

    // 单击选中第 0 个极点（真实鼠标）。
    const markers = editing.markers
    const first = markers.find((marker) => marker.u === 0 && marker.v === 0) ?? markers[0]
    expect(Array.isArray(first?.screen), '极点有屏幕坐标（可被鼠标命中）', JSON.stringify(first?.screen))
    await page.mouse.click(first.screen[0], first.screen[1])
    await wait(250)
    const afterClick = await nurbsSurfaceEdit()
    expect(afterClick.selection.length === 1, '单击选中 1 个极点', JSON.stringify(afterClick.selection))
    // Shift 单击第二个 → 多选。
    const second = markers.find((marker) => marker.u === 2 && marker.v === 2) ?? markers[8]
    await page.keyboard.down('Shift')
    await page.mouse.click(second.screen[0], second.screen[1])
    await page.keyboard.up('Shift')
    await wait(250)
    const afterShift = await nurbsSurfaceEdit()
    expect(afterShift.selection.length === 2, 'Shift 单击加选到 2 个极点', JSON.stringify(afterShift.selection))
    await screenshot('p293-02-pole-multiselect.png')

    // 拖动（加选后的）第一个选中极点：两个极点一起移动，一条 undo。
    const depthBeforeDrag = await historyDepth()
    const beforeDrag = await nurbsSurface(commandId)
    const dragTarget = afterShift.markers.find(
      (marker) => marker.u === first.u && marker.v === first.v,
    )
    await page.mouse.move(dragTarget.screen[0], dragTarget.screen[1])
    await page.mouse.down()
    await page.mouse.move(dragTarget.screen[0] + 48, dragTarget.screen[1] - 60, { steps: 12 })
    await page.mouse.up()
    await wait(500)
    expect((await historyDepth()) === depthBeforeDrag + 1, '拖动 = 一条 undo（深度 +1）')
    expect((await historyLabel()) === '更新 NURBS 曲面', 'undo 标签 = 更新 NURBS 曲面', await historyLabel())
    const afterDrag = await nurbsSurface(commandId)
    const delta0 = (a) => Math.hypot(a[0] - beforeDrag.poles[0][0][0], a[1] - beforeDrag.poles[0][0][1], a[2] - beforeDrag.poles[0][0][2])
    expect(delta0(afterDrag.poles[0][0]) > 1e-6, '被拖极点坐标变化', JSON.stringify(afterDrag.poles[0][0]))
    expect(
      JSON.stringify(afterDrag.poles[2][2]) !== JSON.stringify(beforeDrag.poles[2][2]),
      '另一个选中极点一起移动（多极点同拖）',
      JSON.stringify(afterDrag.poles[2][2]),
    )
    expect(
      JSON.stringify(afterDrag.poles[1][1]) === JSON.stringify(beforeDrag.poles[1][1]),
      '未选中极点不变',
    )
    // 曲面会话按新极点重建：面积/网格仍在（native）。
    const rebuilt = await waitUntil(
      async () => {
        const info = await surfaceInfo(commandId)
        return info !== null && info.hasMesh === true && info.error === null ? info : false
      },
      '拖动后 native 面重建',
      60000,
    )
    expect(rebuilt.hasMesh === true, '拖动后曲面网格仍就绪')
    await screenshot('p293-03-pole-dragged.png')

    // undo/redo：极点坐标恢复后再应用。
    const draggedPoles = JSON.stringify(afterDrag.poles)
    await page.evaluate(() => window.__cad3dGeo.session.undo())
    await wait(400)
    const undone = await nurbsSurface(commandId)
    expect(JSON.stringify(undone.poles) === JSON.stringify(beforeDrag.poles), 'undo 恢复拖动前的极点')
    await page.evaluate(() => window.__cad3dGeo.session.redo())
    await wait(400)
    const redone = await nurbsSurface(commandId)
    expect(JSON.stringify(redone.poles) === draggedPoles, 'redo 重新应用极点')

    // 框选极点：从空白处拖矩形覆盖全部极点。
    await page.evaluate((objectId) => window.__cad3dGeo.selectMany([objectId]), commandId)
    const current = await nurbsSurfaceEdit()
    const xs = current.markers.map((marker) => marker.screen[0])
    const ys = current.markers.map((marker) => marker.screen[1])
    const minX = Math.min(...xs) - 60
    const maxX = Math.max(...xs) + 60
    const minY = Math.min(...ys) - 60
    const maxY = Math.max(...ys) + 60
    await page.mouse.move(minX, minY)
    await page.mouse.down()
    await page.mouse.move(maxX, maxY, { steps: 12 })
    await page.mouse.up()
    await wait(400)
    const boxed = await nurbsSurfaceEdit()
    expect(boxed.selection.length === 9, '框选选中全部 9 个极点', String(boxed.selection.length))
    await screenshot('p293-04-pole-boxselect.png')

    // 退出控制点编辑。
    const exited = await page.evaluate(() => window.__cad3dGeo.exitNurbsSurfaceEdit())
    expect(exited.ok === true, '退出控制点编辑')
    const afterExit = await nurbsSurfaceEdit()
    expect(afterExit.target === null && afterExit.overlay.visible === false, '退出后覆盖层清空')
  }

  /* ───────── ⑥ 保存 / 重开（两种模式都验；走客户端同一入口，视口会重新同步） ───────── */
  const saved = await page.evaluate(() => window.__cad3dGeo.session.save())
  expect(saved.ok === true, '保存 ok', JSON.stringify(saved).slice(0, 120))
  const opened = await page.evaluate(() => window.__cad3dGeo.session.open())
  expect(opened.ok === true, '打开 ok', JSON.stringify(opened).slice(0, 120))
  const reopenedState = await geoState()
  expect(reopenedState.history.depth === 0, '打开后历史清空', String(reopenedState.history.depth))
  const reopenedObjects = reopenedState.document.objects ?? []
  const reopened = reopenedObjects.find((object) => object.id === commandId)
  expect(reopened?.kind === 'nurbs-surface', '重开后控制网曲面仍在且 id 不变')
  expect(
    JSON.stringify(reopened?.poles?.[1]?.[1]) === JSON.stringify([0, 0, 0]),
    '重开后极点坐标保留',
    JSON.stringify(reopened?.poles?.[1]?.[1]),
  )
  expect(
    JSON.stringify(reopened?.knotsU) === '[0,1]' &&
      JSON.stringify(reopened?.multiplicitiesV) === '[3,3]',
    '重开后节点/重数保留',
  )
  expect(reopened?.closedU === false && reopened?.closedV === false, '重开后闭合标志保留')
  if (nativeAvailable) {
    const reopenedRecord = await waitUntil(
      async () => {
        const info = await surfaceInfo(commandId)
        return info !== null && info.hasMesh === true ? info : false
      },
      '重开后 native 面重建',
      60000,
    )
    expect(reopenedRecord.kernelKind === 'native', '重开后仍走 native 控制网路径')
    expect((reopenedRecord.faceCount ?? 0) >= 1, '重开后未修剪面可用')
  }

  /* ───────── ⑧ 回归与运行时 ───────── */
  const regression = await getJson('/api/geo/state')
  expect(regression.status === 200, '回归：/api/geo/state 200')
  const objectKinds = (regression.json?.document?.objects ?? []).map((object) => object.kind)
  expect(objectKinds.includes('nurbs-surface'), '回归：文档仍包含 NURBS 曲面')
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 3).join(' | '))
  note(`非 2xx 响应：${failedResponses.join(' | ') || '（无）'}`)
  const unexpected = consoleErrors.filter(
    (entry) =>
      !/favicon|Failed to load resource.*404|net::ERR/.test(entry.text) &&
      !/三维内核|solid-|surface-|native-surface/.test(entry.text) &&
      !/favicon/.test(entry.url ?? '') &&
      !/\/api\/struct\//.test(entry.url ?? '') &&
      (nativeAvailable || !/\/api\/native\//.test(entry.url ?? '')),
  )
  for (const entry of unexpected.slice(0, 3)) note(`DEBUG console ${entry.text} @ ${entry.url}`)
  expect(
    unexpected.length === 0,
    '0 非预期 console error',
    unexpected.slice(0, 3).map((entry) => `${entry.text} @ ${entry.url}`).join(' | '),
  )
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
  await screenshot('p293-05-final.png')
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
    if (server.child.exitCode === null) server.child.kill('SIGKILL')
  }
  const passed = checks.filter((check) => check.pass).length
  const total = checks.length
  const unexpectedConsole = consoleErrors.filter(
    (entry) =>
      !/favicon|Failed to load resource.*404|net::ERR/.test(entry.text) &&
      !/三维内核|solid-|surface-|native-surface/.test(entry.text) &&
      !/favicon/.test(entry.url ?? '') &&
      !/\/api\/struct\//.test(entry.url ?? '') &&
      (nativeAvailable || !/\/api\/native\//.test(entry.url ?? '')),
  )
  const summary = [
    `P293 ${nativeAvailable ? 'native' : '无 native'} 模式：${passed}/${total} PASS`,
    `页面错误 ${pageErrors.length}；非预期 console error ${unexpectedConsole.length}`,
    `结果：${fatal === null && passed === total ? 'PASS' : 'FAIL'}`,
  ]
  for (const line of summary) note(line)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (fatal !== null || passed !== total) process.exitCode = 1
}
