/**
 * P245 真机验收：SDF 工具页（客户端树 + 服务端内核网格）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p245-acceptance.mjs
 *
 * 自起演示服务（端口 5296，隔离 /tmp/p245-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① SDF 页签固定在「网格」之后、「注释」之前，5 组 19 条命令；
 *  ② 六种基元通过真实对话框创建（球/盒/圆柱/圆锥/圆环/平面），非法参数内联报错
 *     零写入；SDF 树只存在客户端会话，状态栏可读；
 *  ③ union / smoothUnion / subtract / intersect（含 plane∩box）各建一次，
 *     源对象保留；A=B 被拒绝；
 *  ④ 平移（米）、旋转（度→弧度）、缩放、偏移各应用一次，替换根节点；
 *  ⑤ 分辨率 64 的预览由服务端 libfive worker 生成，视口出现近似网格；
 *     单独平面预览回 422 `sdf-mesh-empty` 原文；
 *  ⑥ 「转为网格对象」写入文档（一条 undo）、创建后选中，SDF 树保留；
 *     撤销/重做、刷新后 SDF 树清空但文档网格仍在（证明没进 schema）；
 *  ⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog；断言 ≥30。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P245_PORT ?? 5296)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p245-arch-data'
const WORKSPACE_DIR = '/tmp/p245-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p245-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/请求在途。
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
      const state = await requestJson('/api/geo/state')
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

  const profile = await requestJson('/api/profile')
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme', String(profile.json?.profile?.id))
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API：服务端 SDF 内核可达 ───────── */
  const apiSphere = await postJson('/api/sdf/mesh', {
    node: { op: 'sphere', r: 1 },
    bounds: { min: [-1.2, -1.2, -1.2], max: [1.2, 1.2, 1.2] },
    resolution: 64,
  })
  expect(
    apiSphere.status === 200 && apiSphere.json?.ok === true && apiSphere.json?.triangleCount > 0,
    'API /api/sdf/mesh 球体出网格',
    `${apiSphere.status} tris=${apiSphere.json?.triangleCount}`,
  )
  const apiPlane = await postJson('/api/sdf/mesh', {
    node: { op: 'plane', normal: [0, 0, 1] },
    bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
    resolution: 64,
  })
  expect(
    apiPlane.status === 422 && apiPlane.json?.error?.code === 'sdf-mesh-empty',
    'API 单独平面回 422 sdf-mesh-empty',
    `${apiPlane.status} ${apiPlane.json?.error?.code}`,
  )

  /* ───────── ② 页面与 SDF 页签 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
    '几何文档加载',
  )
  expect(true, '页面加载并同步空文档')

  const tabTexts = await page.locator('.bio-shell-ribbon-tab').allInnerTexts()
  const sdfTabIndex = tabTexts.findIndex((text) => text.trim() === 'SDF')
  const meshTabIndex = tabTexts.findIndex((text) => text.trim() === '网格')
  const annotateTabIndex = tabTexts.findIndex((text) => text.trim() === '注释')
  expect(sdfTabIndex >= 0, 'SDF 页签存在', tabTexts.join(','))
  expect(
    meshTabIndex >= 0 && sdfTabIndex === meshTabIndex + 1,
    'SDF 页签紧跟在「网格」之后',
    `mesh=${meshTabIndex} sdf=${sdfTabIndex}`,
  )
  expect(sdfTabIndex < annotateTabIndex, 'SDF 在「注释」之前', `sdf=${sdfTabIndex} annotate=${annotateTabIndex}`)

  const sdfTab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: 'SDF' })
  const openSdfTab = async () => {
    await sdfTab.first().click()
    await wait(250)
  }
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  const clickCommand = async (commandId) => {
    await openSdfTab()
    await ribbonButton(commandId).first().click()
    await wait(350)
  }
  const visibleSdfCommands = async () =>
    page
      .locator('.bio-shell-ribbon-panel:not([hidden]) [data-command^="cad3d.sdf."]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-command')))
  const statusText = async () =>
    (
      await page
        .locator('.bio-status-item[data-command="cad3d.sdf.status"]')
        .innerText()
        .catch(() => '')
    ).trim()
  const dialog = (kind) => page.locator(`[data-geo-dialog="sdf-${kind}"]`)
  const dialogError = async (kind) =>
    (await dialog(kind).locator('.bio-geo-inline-error').innerText().catch(() => '')).trim()
  const fillParam = async (kind, param, value) =>
    dialog(kind).locator(`[data-geo-param="${param}"]`).fill(String(value))
  const selectParam = async (kind, param, value) =>
    dialog(kind).locator(`[data-geo-param="${param}"]`).selectOption(String(value))
  const submitDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await wait(250)
  }
  const cancelDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
    await wait(250)
  }
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const screenshot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }

  const sdfState = () =>
    page.evaluate(() => {
      const state = window.__cad3dGeo.sdfState()
      return {
        objects: state.objects.map((object) => ({
          id: object.id,
          name: object.name,
          op: object.node?.op ?? null,
          node: object.node,
          summary: object.summary,
        })),
        selectedId: state.selectedId,
        resolution: state.resolution,
        bounds: state.bounds,
        preview:
          state.preview === null
            ? null
            : {
                objectId: state.preview.objectId,
                resolution: state.preview.resolution,
                triangleCount: state.preview.info.triangleCount,
                vertexCount: state.preview.info.vertexCount,
                cells: state.preview.info.cells,
                key: state.preview.info.key,
              },
        previewError: state.previewError,
        previewBusy: state.previewBusy,
        lastMesh: state.lastMesh,
      }
    })
  const sdfPreviewInfo = () => page.evaluate(() => window.__cad3dGeo.sdfPreviewInfo())
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const geoObjects = async () => (await geoState()).document.objects

  /* ───────── ③ 页签/命令/初始禁用 ───────── */
  await openSdfTab()
  const commandIds = await visibleSdfCommands()
  expect(commandIds.length === 19, 'SDF 页 19 条命令', String(commandIds.length))
  expect(new Set(commandIds).size === 19, 'SDF 命令 id 唯一')
  expect(
    commandIds.every((id) => typeof id === 'string' && id.startsWith('cad3d.sdf.')),
    'SDF 命令统一前缀',
  )
  const groupLabels = await page
    .locator('.bio-shell-ribbon-panel:not([hidden]) .bio-shell-ribbon-group-label')
    .allInnerTexts()
  expect(
    JSON.stringify(groupLabels.map((text) => text.trim())) ===
      JSON.stringify(['创建', '组合', '变换', '网格', '设置']),
    'SDF 页 5 组且顺序固定',
    groupLabels.join(','),
  )
  expect((await statusText()) === 'SDF · 未创建', '状态栏显示「SDF · 未创建」', await statusText())
  const previewDisabled = await ribbonButton('cad3d.sdf.mesh-preview')
    .first()
    .getAttribute('aria-disabled')
  const toMeshDisabled = await ribbonButton('cad3d.sdf.to-mesh')
    .first()
    .getAttribute('aria-disabled')
  expect(previewDisabled === 'true', '无对象时「预览网格」禁用', String(previewDisabled))
  expect(toMeshDisabled === 'true', '无对象时「转为网格对象」禁用', String(toMeshDisabled))
  await screenshot('p245-01-sdf-tab.png')

  /* ───────── ④ 六种基元（真实对话框） ───────── */
  const createPrimitive = async (kind, params) => {
    const before = (await sdfState()).objects.length
    await clickCommand(`cad3d.sdf.${kind}`)
    await waitUntil(async () => (await dialog(kind).count()) === 1, `SDF ${kind} 对话框打开`)
    for (const [param, value] of Object.entries(params)) await fillParam(kind, param, value)
    await submitDialog()
    await waitUntil(async () => (await dialog(kind).count()) === 0, `SDF ${kind} 对话框关闭`)
    return waitUntil(async () => {
      const state = await sdfState()
      return state.objects.length === before + 1 ? state.objects[state.objects.length - 1] : null
    }, `SDF ${kind} 创建对象`)
  }

  const sphere = await createPrimitive('sphere', { r: 1 })
  expect(sphere.op === 'sphere' && sphere.node.r === 1, '球：r=1 进入 SDF 树', JSON.stringify(sphere.node))
  expect(sphere.id === 'sdf-1' && sphere.name === '球 sdf-1', '球：id/名称稳定', `${sphere.id} ${sphere.name}`)
  expect((await statusText()) === 'SDF · 球 sdf-1', '状态栏随 SDF 选择更新', await statusText())

  const box = await createPrimitive('box', { x: 2, y: 2, z: 2 })
  expect(JSON.stringify(box.node) === JSON.stringify({ op: 'box', size: [2, 2, 2] }), '盒：全尺寸 2×2×2')
  const cylinder = await createPrimitive('cylinder', { r: 0.5, h: 1 })
  expect(cylinder.node.r === 0.5 && cylinder.node.h === 1, '圆柱：r/h 参数')
  const cone = await createPrimitive('cone', { r1: 0.5, r2: 0, h: 1 })
  expect(cone.node.r1 === 0.5 && cone.node.r2 === 0, '圆锥：r2 可为 0')
  const torus = await createPrimitive('torus', { R: 1, r: 0.25 })
  expect(torus.node.R === 1 && torus.node.r === 0.25, '圆环：R/r 参数')
  const plane = await createPrimitive('plane', { nx: 0, ny: 0, nz: 1, offset: 0 })
  expect(plane.node.op === 'plane' && plane.node.normal[2] === 1, '平面：法向/偏移', JSON.stringify(plane.node))
  expect((await sdfState()).objects.length === 6, '六个基元 = 6 个 SDF 对象')

  // 非法参数：内联报错、零写入、窗口不关。
  await clickCommand('cad3d.sdf.sphere')
  await waitUntil(async () => (await dialog('sphere').count()) === 1, '非法球对话框打开')
  await fillParam('sphere', 'r', 0)
  const beforeInvalid = (await sdfState()).objects.length
  await submitDialog()
  const invalidError = await dialogError('sphere')
  expect(/大于 0/.test(invalidError), '球 r=0 内联报错', invalidError)
  expect((await sdfState()).objects.length === beforeInvalid, '非法球零写入')
  await cancelDialog()
  await waitUntil(async () => (await dialog('sphere').count()) === 0, '非法球对话框关闭')

  // 对象列表入口：SDF 树只存在会话，选中/浏览都靠这个对话框（含摘要）。
  await clickCommand('cad3d.sdf.select-object')
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="sdf-select-object"]').count()) === 1,
    '选择 SDF 对象对话框打开',
  )
  const selectDialogText = await page.locator('[data-geo-dialog="sdf-select-object"]').innerText()
  expect(/球 sdf-1/.test(selectDialogText) && /平面 sdf-6/.test(selectDialogText), '对象对话框列出六种基元')
  await screenshot('p245-02-sdf-tree.png')
  await cancelDialog()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="sdf-select-object"]').count()) === 0,
    '选择 SDF 对象对话框关闭',
  )

  /* ───────── ⑤ 组合（含 plane∩box） ───────── */
  const union = await (async () => {
    await clickCommand('cad3d.sdf.union')
    await waitUntil(async () => (await dialog('union').count()) === 1, '并集对话框打开')
    await selectParam('union', 'a', sphere.id)
    await selectParam('union', 'b', box.id)
    await submitDialog()
    await waitUntil(async () => (await dialog('union').count()) === 0, '并集对话框关闭')
    return waitUntil(async () => {
      const state = await sdfState()
      return state.objects[state.objects.length - 1]?.op === 'union'
        ? state.objects[state.objects.length - 1]
        : null
    }, '并集对象创建')
  })()
  expect(union.op === 'union' && union.node.children.length === 2, '并集树 = 2 子节点')
  const afterUnion = await sdfState()
  expect(
    afterUnion.objects.length === 7 &&
      afterUnion.objects.some((object) => object.id === sphere.id) &&
      afterUnion.objects.some((object) => object.id === box.id),
    '并集保留源对象',
  )

  await clickCommand('cad3d.sdf.smooth-union')
  await waitUntil(async () => (await dialog('smooth-union').count()) === 1, '平滑并集对话框打开')
  await selectParam('smooth-union', 'a', sphere.id)
  await selectParam('smooth-union', 'b', torus.id)
  await fillParam('smooth-union', 'k', 0.2)
  await submitDialog()
  await waitUntil(async () => (await dialog('smooth-union').count()) === 0, '平滑并集关闭')
  const smooth = await waitUntil(async () => {
    const state = await sdfState()
    return state.objects[state.objects.length - 1]?.op === 'smoothUnion'
      ? state.objects[state.objects.length - 1]
      : null
  }, '平滑并集对象创建')
  expect(smooth.node.k === 0.2, '平滑并集 k=0.2')

  await clickCommand('cad3d.sdf.subtract')
  await waitUntil(async () => (await dialog('subtract').count()) === 1, '差集对话框打开')
  await selectParam('subtract', 'a', box.id)
  await selectParam('subtract', 'b', cylinder.id)
  await submitDialog()
  await waitUntil(async () => (await dialog('subtract').count()) === 0, '差集对话框关闭')
  const subtract = await waitUntil(async () => {
    const state = await sdfState()
    return state.objects[state.objects.length - 1]?.op === 'subtract'
      ? state.objects[state.objects.length - 1]
      : null
  }, '差集对象创建')
  expect(subtract.node.children.length === 2, '差集树 = 2 子节点')

  await clickCommand('cad3d.sdf.intersect')
  await waitUntil(async () => (await dialog('intersect').count()) === 1, '交集对话框打开')
  await selectParam('intersect', 'a', plane.id)
  await selectParam('intersect', 'b', box.id)
  await submitDialog()
  await waitUntil(async () => (await dialog('intersect').count()) === 0, '交集对话框关闭')
  const clipping = await waitUntil(async () => {
    const state = await sdfState()
    return state.objects[state.objects.length - 1]?.op === 'intersect'
      ? state.objects[state.objects.length - 1]
      : null
  }, '交集（plane∩box）对象创建')
  expect(clipping.node.children[0].op === 'plane', '交集保留 plane 作为 a')

  // A=B：内联报错、零写入。
  const beforeSame = (await sdfState()).objects.length
  await clickCommand('cad3d.sdf.union')
  await waitUntil(async () => (await dialog('union').count()) === 1, '同对象并集对话框打开')
  await selectParam('union', 'a', sphere.id)
  await selectParam('union', 'b', sphere.id)
  await submitDialog()
  const sameError = await dialogError('union')
  expect(/不能是同一个/.test(sameError), 'A=B 并集内联报错', sameError)
  expect((await sdfState()).objects.length === beforeSame, 'A=B 零写入')
  await cancelDialog()
  await waitUntil(async () => (await dialog('union').count()) === 0, '同对象并集关闭')

  /* ───────── ⑥ 一元变换（替换根节点） ───────── */
  const applyTransform = async (op, id, params, expectedOp) => {
    await clickCommand(`cad3d.sdf.${op}`)
    await waitUntil(async () => (await dialog(op).count()) === 1, `SDF ${op} 对话框打开`)
    await selectParam(op, 'target', id)
    for (const [param, value] of Object.entries(params)) await fillParam(op, param, value)
    await submitDialog()
    await waitUntil(async () => (await dialog(op).count()) === 0, `SDF ${op} 对话框关闭`)
    return waitUntil(async () => {
      const state = await sdfState()
      const object = state.objects.find((entry) => entry.id === id)
      return object?.op === expectedOp ? object : null
    }, `SDF ${op} 替换根节点`)
  }

  const translated = await applyTransform('translate', union.id, { dx: 3, dy: 0, dz: 0 }, 'translate')
  expect(
    JSON.stringify(translated.node.by) === JSON.stringify([3, 0, 0]),
    '平移：by=[3,0,0]',
    JSON.stringify(translated.node.by),
  )
  const rotated = await applyTransform('rotate', union.id, { rx: 0, ry: 0, rz: 90 }, 'rotate')
  expect(
    Math.abs(rotated.node.euler[2] - Math.PI / 2) < 1e-9,
    '旋转：90° 转成 π/2 弧度',
    String(rotated.node.euler[2]),
  )
  const scaled = await applyTransform('scale', sphere.id, { sx: 2, sy: 3, sz: 4 }, 'scale')
  expect(
    JSON.stringify(scaled.node.by) === JSON.stringify([2, 3, 4]),
    '缩放：非均匀 [2,3,4]',
  )
  const offset = await applyTransform('offset', torus.id, { amount: 0.5 }, 'offset')
  expect(offset.node.amount === 0.5, '偏移：amount=0.5')

  /* ───────── ⑦ 分辨率 + 预览 + 失败原文 ───────── */
  await clickCommand('cad3d.sdf.resolution')
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="sdf-resolution"]').count()) === 1,
    '分辨率对话框打开',
  )
  await page.locator('[data-geo-dialog="sdf-resolution"] [data-geo-param="resolution"]').fill('64')
  await submitDialog()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="sdf-resolution"]').count()) === 0,
    '分辨率对话框关闭',
  )
  expect((await sdfState()).resolution === 64, '分辨率设为 64')

  // 选中球（先取消旋转/偏移等其他选择）。
  await page.evaluate((id) => window.__cad3dGeo.sdfSelect(id), sphere.id)
  await clickCommand('cad3d.sdf.mesh-preview')
  const spherePreview = await waitUntil(async () => (await sdfState()).preview, '球预览生成')
  expect(spherePreview.triangleCount > 0, '球预览有三角', String(spherePreview.triangleCount))
  expect(spherePreview.resolution === 64, '球预览使用分辨率 64')
  expect(spherePreview.objectId === sphere.id, '球预览归属当前对象')
  const viewportPreview = await waitUntil(
    async () => {
      const info = await sdfPreviewInfo()
      return info?.visible === true ? info : null
    },
    '视口出现 SDF 预览',
  )
  expect(
    viewportPreview.triangleCount === spherePreview.triangleCount,
    '视口预览三角数与结果一致',
    `${viewportPreview.triangleCount}/${spherePreview.triangleCount}`,
  )
  // 单独平面：服务端 422，客户端保留原文，不画假网格。
  await page.evaluate((id) => window.__cad3dGeo.sdfSelect(id), plane.id)
  await clickCommand('cad3d.sdf.mesh-preview')
  const planeError = await waitUntil(async () => (await sdfState()).previewError, '平面预览失败')
  expect(planeError.code === 'sdf-mesh-empty', '平面预览错误码 sdf-mesh-empty', planeError.code)
  expect(/no mesh|空|surface/i.test(planeError.message), '平面预览保留服务端原文', planeError.message)
  expect((await sdfState()).preview === null, '平面预览不产生网格')
  expect((await sdfPreviewInfo()).visible === false, '平面预览失败后视口无预览')

  // plane ∩ box 可以出有限网格。
  await page.evaluate((id) => window.__cad3dGeo.sdfSelect(id), clipping.id)
  await clickCommand('cad3d.sdf.mesh-preview')
  const clippedPreview = await waitUntil(async () => {
    const state = await sdfState()
    return state.preview ?? null
  }, 'plane∩box 预览生成')
  expect(clippedPreview.triangleCount > 0, 'plane∩box 预览有三角', String(clippedPreview.triangleCount))
  await screenshot('p245-03-sdf-preview.png')

  // 改分辨率 → 旧预览失效（画面不能停在旧结果）。
  const beforeResolutionChange = (await sdfState()).preview
  expect(beforeResolutionChange !== null, '改分辨率前存在预览')
  await clickCommand('cad3d.sdf.resolution')
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="sdf-resolution"]').count()) === 1,
    '第二次分辨率对话框打开',
  )
  await page.locator('[data-geo-dialog="sdf-resolution"] [data-geo-param="resolution"]').fill('96')
  await submitDialog()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="sdf-resolution"]').count()) === 0,
    '第二次分辨率对话框关闭',
  )
  expect((await sdfState()).preview === null, '改分辨率清掉旧预览')
  expect((await sdfPreviewInfo()).visible === false, '改分辨率清掉视口预览')
  // 调回 64，后续转网格更轻。
  await page.evaluate(() => window.__cad3dGeo.sdfSetResolution(64))

  /* ───────── ⑧ 转为网格对象（一条 undo） ───────── */
  const historyBeforeDepth = (await geoState()).history.depth
  const sdfCountBeforeConvert = (await sdfState()).objects.length
  await page.evaluate((id) => window.__cad3dGeo.sdfSelect(id), sphere.id)
  await clickCommand('cad3d.sdf.mesh-preview')
  await waitUntil(async () => (await sdfState()).preview, '转网格前有预览')
  await clickCommand('cad3d.sdf.to-mesh')
  const conversion = await waitUntil(async () => (await sdfState()).lastMesh, '转为网格对象')
  expect(typeof conversion.id === 'string' && conversion.id.length > 0, '转换返回文档对象 id', conversion.id)
  expect(conversion.triangleCount > 0, '转换记录三角数', String(conversion.triangleCount))
  const docAfter = await geoState()
  const meshObjects = docAfter.document.objects.filter((object) => object.kind === 'mesh')
  expect(meshObjects.length === 1, '文档新增 1 个网格对象', String(meshObjects.length))
  const meshObject = meshObjects[0]
  expect(meshObject.id === conversion.id, '转换 id 与文档对象一致')
  expect(docAfter.selectedIds[0] === meshObject.id, '转换后选中新网格对象')
  expect(
    meshObject.vertexCount === conversion.vertexCount && meshObject.triangleCount === conversion.triangleCount,
    '文档网格计数与预览一致',
    `${meshObject.vertexCount}/${meshObject.triangleCount}`,
  )
  expect(
    typeof meshObject.positionsBase64 === 'string' && typeof meshObject.indicesBase64 === 'string',
    '文档网格带 positions/indices base64',
  )
  expect(
    (await sdfState()).objects.length === sdfCountBeforeConvert,
    '转换后 SDF 树仍保留',
    `${(await sdfState()).objects.length}/${sdfCountBeforeConvert}`,
  )
  expect((await sdfState()).preview === null, '转换后清掉预览（文档网格自绘）')
  expect(
    !JSON.stringify(docAfter.document).includes('"sdf-'),
    '文档里没有 SDF 树（仅客户端会话）',
  )
  await screenshot('p245-04-sdf-mesh.png')

  // 无预览直接转换：会话会自动补一次预览。
  await page.evaluate((id) => window.__cad3dGeo.sdfSelect(id), union.id)
  await clickCommand('cad3d.sdf.to-mesh')
  const secondConversion = await waitUntil(
    async () => {
      const state = await sdfState()
      return state.lastMesh?.id !== conversion.id ? state.lastMesh : null
    },
    '无预览时自动预览并转换',
  )
  expect(secondConversion.id !== conversion.id, '第二次转换生成新对象', secondConversion.id)
  expect((await geoObjects()).filter((object) => object.kind === 'mesh').length === 2, '文档累计 2 个网格对象')
  expect(
    (await geoState()).history.depth === historyBeforeDepth + 2,
    '两次转换 = 两条 undo（深度 +2）',
    `${(await geoState()).history.depth}/${historyBeforeDepth}`,
  )

  // 撤销/重做只动文档网格，SDF 树不受影响。
  const sdfCountBeforeUndo = (await sdfState()).objects.length
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => (await geoObjects()).filter((object) => object.kind === 'mesh').length === 1,
    '撤销移除第二次转换的网格',
  )
  expect((await sdfState()).objects.length === sdfCountBeforeUndo, '撤销不影响 SDF 树')
  await page.evaluate(() => window.__cad3dGeo.session.redo())
  await waitUntil(
    async () => (await geoObjects()).filter((object) => object.kind === 'mesh').length === 2,
    '重做恢复第二次转换的网格',
  )
  expect((await geoObjects()).filter((object) => object.kind === 'mesh').length === 2, '重做后 2 个网格对象')

  // 删除 SDF 对象：只删会话，文档网格保留。
  const deleteTarget = (await sdfState()).objects.find((object) => object.op === 'cone')
  await page.evaluate((id) => window.__cad3dGeo.sdfSelect(id), deleteTarget.id)
  const beforeDeleteCount = (await sdfState()).objects.length
  await clickCommand('cad3d.sdf.delete-object')
  const afterDelete = await waitUntil(async () => {
    const state = await sdfState()
    return state.objects.length === beforeDeleteCount - 1 ? state : null
  }, '删除 SDF 对象')
  expect(!afterDelete.objects.some((object) => object.id === deleteTarget.id), '圆锥从 SDF 树删除')
  expect((await geoObjects()).filter((object) => object.kind === 'mesh').length === 2, '删除 SDF 不影响文档网格')

  /* ───────── ⑨ 刷新：SDF 树是会话态 ───────── */
  const meshIdsBeforeReload = (await geoObjects())
    .filter((object) => object.kind === 'mesh')
    .map((object) => object.id)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
    '刷新后几何文档加载',
  )
  const reloadedSdf = await sdfState()
  expect(reloadedSdf.objects.length === 0, '刷新后 SDF 树清空（仅会话）', String(reloadedSdf.objects.length))
  expect((await statusText()) === 'SDF · 未创建', '刷新后状态栏回到「SDF · 未创建」', await statusText())
  const reloadedMeshIds = (await geoObjects())
    .filter((object) => object.kind === 'mesh')
    .map((object) => object.id)
  expect(
    JSON.stringify(reloadedMeshIds) === JSON.stringify(meshIdsBeforeReload),
    '刷新后文档网格仍在（服务端文档）',
    `${reloadedMeshIds.join(',')} vs ${meshIdsBeforeReload.join(',')}`,
  )

  /* ───────── ⑩ 控制台/原生对话框 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry.text))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
const lines = [
  '# P245 SDF UI 真机验收日志',
  `时间：${new Date().toISOString()}`,
  `端口：${PORT}（BIO_PROFILE=arch-scheme）`,
  `结果：${failed === 0 && fatal === null ? 'PASS' : 'FAIL'}（${passed} / ${checks.length}）`,
  '',
  ...checks.map(
    (check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`,
  ),
]
if (fatal !== null) lines.push('', `FATAL：${fatal}`)
writeFileSync(LOG_PATH, `${lines.join('\n')}\n`)
console.log(`\n${failed === 0 && fatal === null ? 'PASS' : 'FAIL'} ${passed} / ${checks.length}`)
if (fatal !== null) console.error(fatal)
process.exit(failed === 0 && fatal === null ? 0 : 1)
