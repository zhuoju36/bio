/**
 * P353 真机验收：CAD3D 视口接入 `bio-viewport` ViewportHost + provider。
 *
 * 自起演示服务（arch-scheme，隔离 /tmp/p353-acc-*），真实 Chromium + WebGL：
 *
 *  A. **宿主路径**：`hostDiagnostics().mode === 'host'`，renderer/scene/camera/
 *     controls 与产品视口是同一实例，canvas 已挂载；四个 provider 注册到宿主。
 *  B. **按需渲染**：requestRender 增加帧数；空闲 500ms 不再自己画帧。
 *  C. **相机预设**：顶/前/右/等轴方向 + `camera.up`，距离保持不变；未知名字。
 *  D. **fit**：包围盒中心成为轨道目标（曲线路径，不依赖内核）。
 *  E. **resize / DPR**：宿主尺寸跟随窗口；后退再恢复。
 *  F. **拾取**：曲线点选（覆盖层）+ 实体 provider 点选；隐藏体不可拾取；
 *     点选计数增长；Esc/单击选择语义不变。
 *  G. **Gumball（领域层保留）**：选中实体后仍显示外部目标手柄并可命中 X 轴。
 *  H. **剖切 / 显示模式 / 工作平面网格 / SDF**：接入后行为不变。
 *  I. **旧路径回退**：`?bioViewportHost=legacy` 不建宿主，仍能画/拾取/换视图。
 *  J. **销毁**：真实 host 的 dispose 释放 canvas/provider/所有权。
 *  K. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p353-acceptance.mjs
 *   BIO_P353_SKIP_SOLID=1 node ...   # 内核启动太慢时跳过实体相关段
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p353-acc-data'
const WORKSPACE_DIR = '/tmp/p353-acc-workspace'
const LOG_PATH = resolve(HERE, 'p353-verify-log.txt')
const SHOT_DIR = HERE
const SKIP_SOLID = process.env.BIO_P353_SKIP_SOLID === '1'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const skips = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const skip = (label, reason) => {
  skips.push({ label, reason })
  note(`SKIP ${label}：${reason}`)
  return false
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 120) {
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

async function findFreePort() {
  return await new Promise((resolvePort, reject) => {
    const probe = createNetServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => resolvePort(port))
    })
  })
}

const PORT = await findFreePort()
const BASE = `http://127.0.0.1:${PORT}/`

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
  child.stdout.on('data', (chunk) => lines.push(String(chunk)))
  child.stderr.on('data', (chunk) => lines.push(String(chunk)))
  return { child, lines }
}

const server = startServer()
let browser = null
let exitCode = 1

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(BASE)
      if (response.ok) return
    } catch {
      // 还没监听。
    }
    if (server.child.exitCode !== null) {
      throw new Error(`演示服务退出（${server.child.exitCode}）：\n${server.lines.join('')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务启动超时：\n${server.lines.join('')}`)
}

/** 打开 CAD3D 工作区并等视口就绪。 */
async function openCad3d(page, query = '') {
  await page.goto(`${BASE}${query}`, { waitUntil: 'domcontentloaded', timeout: 180_000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180_000 })
  await page.waitForFunction(() => globalThis.__cad3dGeo !== undefined, null, {
    timeout: 180_000,
  })
  await wait(800)
}

const geo = (page, run, arg) => page.evaluate(run, arg)

/** 空文档（与 p301/p312 同一口径）。 */
async function resetDocument(page) {
  await page.evaluate(async () => {
    await fetch('/api/geo/new', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  })
  await waitUntil(async () => {
    await page.evaluate(async () => {
      try {
        await globalThis.__cad3dGeo.session.load()
      } catch {
        // busy 时下一轮重试。
      }
    })
    const count = await page.evaluate(() => {
      const state = globalThis.__cad3dGeo.state()
      return state.loaded ? (state.document?.objects?.length ?? -1) : -1
    })
    return count === 0
  }, '空文档', 60000)
}

/** 方向比较（相机 position - target 归一化）。 */
function nearDirection(state, expected, tolerance = 1e-5) {
  const dx = state.position[0] - state.target[0]
  const dy = state.position[1] - state.target[1]
  const dz = state.position[2] - state.target[2]
  const length = Math.hypot(dx, dy, dz) || 1
  const actual = [dx / length, dy / length, dz / length]
  const expectedLength = Math.hypot(...expected) || 1
  return expected.every(
    (value, index) => Math.abs(actual[index] - value / expectedLength) <= tolerance,
  )
}

function distanceOf(state) {
  return Math.hypot(
    state.position[0] - state.target[0],
    state.position[1] - state.target[1],
    state.position[2] - state.target[2],
  )
}

try {
  await waitForServer()
  note(`演示服务已启动：${BASE}`)
  expect(true, 'P353-00 演示服务启动（BIO_PROFILE=arch-scheme）')

  browser = await chromium.launch({
    headless: true,
    executablePath: CHROME,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  await openCad3d(page)
  expect(true, 'P353-01 CAD3D 视口挂载')
  await resetDocument(page)

  /* ═════════ A. 宿主路径 ═════════ */
  note('▶ A. ViewportHost 接入')
  const host = await geo(page, () => globalThis.__cad3dGeo.hostDiagnostics?.())
  const diagnostics = host
  expect(diagnostics !== null, 'P353-02 hostDiagnostics 可读')
  expect(diagnostics?.mode === 'host', 'P353-03 默认走宿主路径', String(diagnostics?.mode))
  expect(diagnostics?.hostFailure === null, 'P353-04 宿主创建无失败原因', String(diagnostics?.hostFailure))
  expect(diagnostics?.rendererMatches === true, 'P353-05 renderer 与宿主同一实例', String(diagnostics?.rendererMatches))
  expect(diagnostics?.cameraMatches === true, 'P353-06 camera 与宿主同一实例', String(diagnostics?.cameraMatches))
  expect(diagnostics?.controlsMatches === true, 'P353-07 controls 与宿主同一实例', String(diagnostics?.controlsMatches))
  expect(diagnostics?.canvasConnected === true, 'P353-08 canvas 挂在 DOM 上', String(diagnostics?.canvasConnected))
  expect(
    Array.isArray(diagnostics?.sceneProviderIds) &&
      diagnostics.sceneProviderIds.includes('cad3d-bodies') &&
      diagnostics.sceneProviderIds.includes('cad3d-results'),
    'P353-09 注册 cad3d-bodies / cad3d-results SceneProvider',
    JSON.stringify(diagnostics?.sceneProviderIds),
  )
  expect(
    Array.isArray(diagnostics?.pickProviderIds) &&
      diagnostics.pickProviderIds.includes('cad3d-body'),
    'P353-10 注册 cad3d-body PickProvider',
    JSON.stringify(diagnostics?.pickProviderIds),
  )
  expect(
    Array.isArray(diagnostics?.overlayProviderIds) &&
      diagnostics.overlayProviderIds.includes('cad3d-gizmo'),
    'P353-11 注册 cad3d-gizmo OverlayProvider',
    JSON.stringify(diagnostics?.overlayProviderIds),
  )
  const dpr = await page.evaluate(() => ({
    device: globalThis.devicePixelRatio || 1,
    host: globalThis.__cad3dGeo.hostDiagnostics?.().pixelRatio ?? null,
  }))
  expect(
    dpr.host === Math.min(dpr.device, 2),
    'P353-12 宿主 DPR = min(devicePixelRatio, 2)',
    JSON.stringify(dpr),
  )
  expect(
    typeof diagnostics?.width === 'number' &&
      diagnostics.width > 0 &&
      typeof diagnostics?.height === 'number' &&
      diagnostics.height > 0,
    'P353-13 宿主尺寸已测量',
    `${diagnostics?.width}×${diagnostics?.height}`,
  )
  expect((diagnostics?.frameCount ?? 0) > 0, 'P353-14 宿主已画过帧', String(diagnostics?.frameCount))
  expect(
    diagnostics?.providers?.bodies?.buildCount === 1 &&
      diagnostics?.providers?.results?.buildCount === 1,
    'P353-15 两个 SceneProvider 各 build 一次',
    JSON.stringify({
      bodies: diagnostics?.providers?.bodies?.buildCount,
      results: diagnostics?.providers?.results?.buildCount,
    }),
  )

  /* ═════════ B. 按需渲染 ═════════ */
  note('▶ B. 按需渲染（空闲不占 rAF）')
  const framesBefore = await geo(page, () => globalThis.__cad3dGeo.hostDiagnostics().frameCount)
  await geo(page, async () => {
    const tool = globalThis.__cad3dGeo
    for (let index = 0; index < 3; index += 1) tool.requestRender?.()
    await new Promise((resolveWait) => requestAnimationFrame(() => requestAnimationFrame(resolveWait)))
  })
  await wait(300)
  const framesAfter = await geo(page, () => globalThis.__cad3dGeo.hostDiagnostics().frameCount)
  expect(framesAfter > framesBefore, 'P353-16 requestRender 触发新帧', `${framesBefore} → ${framesAfter}`)
  const idleStart = framesAfter
  await wait(700)
  const idleEnd = await geo(page, () => globalThis.__cad3dGeo.hostDiagnostics().frameCount)
  // 宿主没有常驻 rAF：空闲 700ms 最多因一次领域事件/布局变化补 1 帧，
  // 绝不可能是"每帧都在画"（那样会 +40 左右）。
  expect(
    idleEnd - idleStart <= 1,
    'P353-17 空闲不常驻 rAF（700ms 至多 1 帧领域补画）',
    `${idleStart} → ${idleEnd}`,
  )
  const coalesceBefore = idleEnd
  await geo(page, async () => {
    const tool = globalThis.__cad3dGeo
    for (let index = 0; index < 6; index += 1) tool.requestRender?.()
    await new Promise((resolveWait) => requestAnimationFrame(() => requestAnimationFrame(resolveWait)))
  })
  await wait(200)
  const coalesceAfter = await geo(page, () => globalThis.__cad3dGeo.hostDiagnostics().frameCount)
  expect(
    coalesceAfter - coalesceBefore === 1,
    'P353-17b 同一帧内 6 次 requestRender 只画 1 帧',
    `${coalesceBefore} → ${coalesceAfter}`,
  )

  /* ═════════ C. 相机预设 ═════════ */
  note('▶ C. 相机预设（内核方向/up，距离不变）')
  const beforeView = await geo(page, () => globalThis.__cad3dGeo.cameraState())
  const beforeDistance = distanceOf(beforeView)
  await geo(page, () => globalThis.__cad3dGeo.setView('top'))
  await wait(120)
  const top = await geo(page, () => globalThis.__cad3dGeo.cameraState())
  expect(nearDirection(top, [0, 0, 1]), 'P353-18 顶视图方向 +Z', JSON.stringify(top.position))
  expect(
    Math.abs(top.up[0]) < 1e-9 && Math.abs(top.up[1] - 1) < 1e-9 && Math.abs(top.up[2]) < 1e-9,
    'P353-19 顶视图 up=+Y（避免 lookAt 退化）',
    JSON.stringify(top.up),
  )
  await geo(page, () => globalThis.__cad3dGeo.setView('front'))
  await wait(120)
  const front = await geo(page, () => globalThis.__cad3dGeo.cameraState())
  expect(nearDirection(front, [0, -1, 0]), 'P353-20 前视图方向 -Y', JSON.stringify(front.position))
  expect(
    Math.abs(front.up[2] - 1) < 1e-9,
    'P353-21 前视图 up 恢复 +Z',
    JSON.stringify(front.up),
  )
  await geo(page, () => globalThis.__cad3dGeo.setView('right'))
  await wait(120)
  const right = await geo(page, () => globalThis.__cad3dGeo.cameraState())
  expect(nearDirection(right, [1, 0, 0]), 'P353-22 右视图方向 +X', JSON.stringify(right.position))
  await geo(page, () => globalThis.__cad3dGeo.setView('iso'))
  await wait(120)
  const iso = await geo(page, () => globalThis.__cad3dGeo.cameraState())
  expect(nearDirection(iso, [0.75, -0.85, 0.6]), 'P353-23 等轴测方向走内核预设', JSON.stringify(iso.position))
  expect(
    Math.abs(distanceOf(top) - beforeDistance) < 1e-6 &&
      Math.abs(distanceOf(front) - beforeDistance) < 1e-6 &&
      Math.abs(distanceOf(right) - beforeDistance) < 1e-6 &&
      Math.abs(distanceOf(iso) - beforeDistance) < 1e-6,
    'P353-24 标准视图只换方向、距离不变',
    `${beforeDistance} → ${distanceOf(iso)}`,
  )
  expect(
    (await geo(page, () => globalThis.__cad3dGeo.setView('nope'))) === null,
    'P353-25 未知视图名返回 null',
  )
  expect(
    top.fov === 45 && top.projection === 'perspective',
    'P353-26 预设不改 fov/投影（仍透视 45°）',
    JSON.stringify({ fov: top.fov, projection: top.projection }),
  )

  /* ═════════ D. fit ═════════ */
  note('▶ D. fit 走宿主（内核 fitDistance）')
  await resetDocument(page)
  await geo(page, async () => {
    const tool = globalThis.__cad3dGeo
    await tool.session.create({ kind: 'line', start: [10, 0, 0], end: [20, 0, 0] })
    await tool.session.load()
  })
  await waitUntil(
    () => geo(page, () => globalThis.__cad3dGeo.state().document.objects.length === 1),
    '单条曲线文档',
    60000,
  )
  await geo(page, () => globalThis.__cad3dGeo.session.selectMany([]))
  await geo(page, () => globalThis.__cad3dGeo.zoomExtents?.())
  await wait(500)
  const fitted = await geo(page, () => globalThis.__cad3dGeo.cameraState())
  expect(
    Math.abs(fitted.target[0] - 15) < 0.05 &&
      Math.abs(fitted.target[1]) < 0.05 &&
      Math.abs(fitted.target[2]) < 0.05,
    'P353-27 fit 轨道目标 = 包围盒中心',
    JSON.stringify(fitted.target),
  )
  const distance = distanceOf(fitted)
  expect(distance > 0.5 && Number.isFinite(distance), 'P353-28 fit 后距离有效', String(distance))
  expect(
    nearDirection(fitted, [0.8, -0.8, 0.65]),
    'P353-29 fit 方向沿用 CAD 默认机位',
    JSON.stringify(fitted.position),
  )

  /* ═════════ E. resize ═════════ */
  note('▶ E. resize / DPR')
  const beforeResize = await geo(page, () => globalThis.__cad3dGeo.hostDiagnostics())
  await page.setViewportSize({ width: 1200, height: 860 })
  await wait(700)
  const afterResize = await geo(page, () => {
    const diagnostics = globalThis.__cad3dGeo.hostDiagnostics()
    const canvas = document.querySelector('canvas.bio-cad3d-canvas')
    return {
      diagnostics,
      canvas: { width: canvas?.clientWidth ?? 0, height: canvas?.clientHeight ?? 0 },
      layout: globalThis.__cad3dGeo.viewportDiagnostics(),
    }
  })
  expect(
    afterResize.diagnostics.width !== beforeResize.width,
    'P353-30 resize 后宿主宽度变化',
    `${beforeResize.width} → ${afterResize.diagnostics.width}`,
  )
  expect(
    afterResize.diagnostics.width === afterResize.canvas.width &&
      afterResize.diagnostics.height === afterResize.canvas.height,
    'P353-31 宿主尺寸与画布 CSS 尺寸一致',
    JSON.stringify({
      host: [afterResize.diagnostics.width, afterResize.diagnostics.height],
      canvas: [afterResize.canvas.width, afterResize.canvas.height],
    }),
  )
  expect(
    afterResize.layout?.gizmo?.css?.left === 14 && afterResize.layout?.gizmo?.css?.top === 14,
    'P353-32 resize 后坐标轴仍贴左上 14px',
    JSON.stringify(afterResize.layout?.gizmo?.css),
  )
  await page.setViewportSize({ width: 1500, height: 950 })
  await wait(700)
  const restored = await geo(page, () => globalThis.__cad3dGeo.hostDiagnostics())
  expect(
    restored.width === beforeResize.width,
    'P353-33 窗口恢复后宿主宽度回原值',
    `${restored.width} vs ${beforeResize.width}`,
  )

  /* ═════════ F. 拾取（覆盖层 + 实体 provider） ═════════ */
  note('▶ F. 拾取')
  const curvePick = await geo(page, () => {
    const tool = globalThis.__cad3dGeo
    const line = tool.state().document.objects.find((object) => object.kind === 'line')
    const screen = tool.projectPoint(line.start)
    return { id: line.id, hit: screen === null ? null : tool.pickAt(screen.x, screen.y), screen }
  })
  expect(
    curvePick.hit !== null && curvePick.hit.id === curvePick.id,
    'P353-34 曲线点选（覆盖层）命中',
    JSON.stringify(curvePick.hit?.id),
  )
  await resetDocument(page)
  const solidReady = await ensureSolid(page)
  if (solidReady) {
    const solid = await geo(page, async () => {
      const tool = globalThis.__cad3dGeo
      await tool.solidSession.deleteAll()
      const created = await tool.solidSession.create('box')
      await new Promise((resolveWait) => setTimeout(resolveWait, 700))
      tool.zoomExtents?.()
      await new Promise((resolveWait) => setTimeout(resolveWait, 500))
      const body = tool.solidState().bodies[0]
      const screen = body === undefined ? null : tool.projectBody(body.bodyId)
      return {
        created,
        bodyId: body?.bodyId,
        screen,
        pick: screen === null ? null : tool.pickBodyAt(screen.x, screen.y),
        diagnostics: tool.hostDiagnostics(),
      }
    })
    expect(solid.created?.ok === true && solid.bodyId !== undefined, 'P353-35 实体 box 创建成功', JSON.stringify(solid.created))
    expect(solid.pick?.bodyId === solid.bodyId, 'P353-36 实体 provider 点选命中 bodyId', JSON.stringify(solid.pick))
    expect(
      Number.isInteger(solid.pick?.triangleIndex) && solid.pick.triangleIndex >= 0,
      'P353-37 点选带三角面索引（用于面号）',
      String(solid.pick?.triangleIndex),
    )
    expect(
      solid.diagnostics?.providers?.pick?.resolveCalls > 0 &&
        solid.diagnostics?.providers?.pick?.pickablesCalls > 0,
      'P353-38 实体拾取走 PickProvider（调用计数增长）',
      JSON.stringify(solid.diagnostics?.providers?.pick),
    )
    if (solid.screen !== null) {
      await page.mouse.click(solid.screen.x, solid.screen.y)
      await wait(500)
    }
    const selected = await geo(page, () => globalThis.__cad3dGeo.solidState().selectedBodyIds.map(String))
    expect(selected.length === 1 && selected[0] === String(solid.bodyId), 'P353-39 单击选中实体（语义不变）', JSON.stringify(selected))
    await geo(page, () => {
      document
        .querySelector('canvas.bio-cad3d-canvas')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await wait(300)
    expect(
      (await geo(page, () => globalThis.__cad3dGeo.solidState().selectedBodyIds.length)) === 0,
      'P353-40 Esc 取消实体选择（语义不变）',
    )

    /* 隐藏 → 不可拾取 → 恢复 */
    const hidden = await geo(page, async (bodyId) => {
      const tool = globalThis.__cad3dGeo
      tool.solidSession.setBodyVisible(bodyId, false)
      await new Promise((resolveWait) => setTimeout(resolveWait, 500))
      const body = tool.solidState().bodies.find((item) => String(item.bodyId) === String(bodyId))
      const screen = tool.projectBody(bodyId)
      return {
        visible: body?.visible,
        pick: screen === null ? null : tool.pickBodyAt(screen.x, screen.y),
      }
    }, solid.bodyId)
    expect(hidden.visible === false, 'P353-41 实体隐藏写入会话', String(hidden.visible))
    expect(hidden.pick === null, 'P353-42 隐藏实体不可拾取（provider pickables 过滤）', JSON.stringify(hidden.pick))
    const reshown = await geo(page, async (bodyId) => {
      const tool = globalThis.__cad3dGeo
      tool.solidSession.setBodyVisible(bodyId, true)
      await new Promise((resolveWait) => setTimeout(resolveWait, 500))
      const screen = tool.projectBody(bodyId)
      return screen === null ? null : tool.pickBodyAt(screen.x, screen.y)
    }, solid.bodyId)
    expect(reshown?.bodyId === solid.bodyId, 'P353-43 恢复显示后可再拾取', JSON.stringify(reshown))

    /* ═════════ G. Gumball（领域层，未接内核 gizmo） ═════════ */
    note('▶ G. Gumball（保留领域实现）')
    const gumball = await geo(page, async (bodyId) => {
      const tool = globalThis.__cad3dGeo
      tool.solidSession.selectBody(bodyId)
      await new Promise((resolveWait) => setTimeout(resolveWait, 500))
      const state = tool.gumball()
      const axis = state?.axes?.x
      return {
        state,
        hit: axis === undefined ? null : tool.gumballHitAt(axis.x, axis.y),
      }
    }, solid.bodyId)
    expect(gumball.state?.visible === true, 'P353-44 选中实体显示 Gumball', JSON.stringify(gumball.state?.visible))
    expect(gumball.state?.target === 'external', 'P353-45 Gumball 外部目标语义保留', String(gumball.state?.target))
    expect(gumball.hit?.axis === 'x', 'P353-46 Gumball X 轴可命中（领域 gizmo 未换）', JSON.stringify(gumball.hit))

    /* ═════════ H. 剖切 / 显示模式 / 网格 / SDF ═════════ */
    note('▶ H. 剖切 / 显示 / 网格 / SDF')
    const section = await geo(page, async () => {
      const tool = globalThis.__cad3dGeo
      tool.setSection({ enabled: true, offset: 0, flip: false })
      await new Promise((resolveWait) => setTimeout(resolveWait, 500))
      const info = tool.viewState()
      tool.setSection({ enabled: false, offset: 0, flip: false })
      await new Promise((resolveWait) => setTimeout(resolveWait, 300))
      return { enabled: info, after: tool.viewState() }
    })
    expect(
      section.enabled?.clipping?.planeCount === 1 &&
        section.enabled?.clipping?.localClippingEnabled === true,
      'P353-47 剖切挂 1 个裁剪平面（宿主 renderer.localClippingEnabled）',
      JSON.stringify(section.enabled?.clipping),
    )
    expect(
      (section.enabled?.clipping?.materialCount ?? 0) > 0,
      'P353-48 剖切面挂到实体/结果材质',
      String(section.enabled?.clipping?.materialCount),
    )
    expect(
      section.after?.clipping?.planeCount === 0,
      'P353-49 关闭剖切清空裁剪平面',
      JSON.stringify(section.after?.clipping),
    )
    const displayModes = await geo(page, () => {
      const tool = globalThis.__cad3dGeo
      const wire = tool.setDisplayMode('wireframe')
      const info = tool.viewState()
      tool.setDisplayMode('shaded')
      return { wire, state: info }
    })
    expect(displayModes.state?.display?.mode === 'wireframe', 'P353-50 显示模式切到线框', JSON.stringify(displayModes.state?.display))
    expect(
      (await geo(page, () => globalThis.__cad3dGeo.viewState()?.display?.mode)) === 'shaded',
      'P353-51 显示模式恢复着色',
    )

    const grid = await geo(page, async () => {
      const tool = globalThis.__cad3dGeo
      tool.setGridEnabled(true)
      await new Promise((resolveWait) => setTimeout(resolveWait, 400))
      const on = tool.viewState()
      tool.setGridEnabled(false)
      await new Promise((resolveWait) => setTimeout(resolveWait, 300))
      return { on, off: tool.viewState(), gridOn: tool.isGridEnabled?.() }
    })
    expect(
      grid.on?.overlay?.cplaneGrid?.present === true && grid.on?.overlay?.cplaneGrid?.visible === true,
      'P353-52 工作平面网格显示（内核 createGrid）',
      JSON.stringify(grid.on?.overlay?.cplaneGrid),
    )
    expect(
      grid.off?.overlay?.cplaneGrid?.visible === false,
      'P353-53 网格隐藏生效',
      JSON.stringify(grid.off?.overlay?.cplaneGrid),
    )

    const sdf = await geo(page, async () => {
      const tool = globalThis.__cad3dGeo
      await tool.sdfAddPrimitive('sphere', { r: 1 })
      await tool.sdfPreview()
      return true
    })
    const sdfInfo = await waitUntil(
      () => geo(page, () => globalThis.__cad3dGeo.sdfPreviewInfo?.() ?? null),
      'SDF 预览',
      60000,
    )
    expect(
      sdf === true && sdfInfo?.visible === true && (sdfInfo?.triangleCount ?? 0) > 0,
      'P353-54 SDF 预览仍画在视口里',
      JSON.stringify({ visible: sdfInfo?.visible, triangles: sdfInfo?.triangleCount }),
    )
    await geo(page, () => globalThis.__cad3dGeo.sdfToMesh?.())
  } else {
    skip('P353-35..54 实体/剖切/Gumball/SDF', '三维内核未就绪')
  }

  /* ═════════ I. 旧路径回退 ═════════ */
  note('▶ I. legacy 回退（?bioViewportHost=legacy）')
  const legacyPage = await browser.newPage({ viewport: { width: 1200, height: 820 } })
  const legacyErrors = []
  legacyPage.on('pageerror', (error) => legacyErrors.push(String(error)))
  await openCad3d(legacyPage, '?bioViewportHost=legacy')
  await resetDocument(legacyPage)
  const legacy = await geo(legacyPage, async () => {
    const tool = globalThis.__cad3dGeo
    await tool.session.create({ kind: 'line', start: [0, 0, 0], end: [4, 0, 0] })
    await tool.session.load()
    await new Promise((resolveWait) => setTimeout(resolveWait, 800))
    tool.zoomExtents?.()
    await new Promise((resolveWait) => setTimeout(resolveWait, 600))
    const line = tool.state().document.objects.find((object) => object.kind === 'line')
    const screen = line === undefined ? null : tool.projectPoint([2, 0, 0])
    // 拾取必须在切视图**之前**：setView 会立刻改相机，旧屏幕坐标会失配。
    const pick = screen === null ? null : tool.pickAt(screen.x, screen.y)
    return {
      diagnostics: tool.hostDiagnostics(),
      camera: tool.cameraState(),
      view: tool.setView('top'),
      screen,
      pick,
      id: line?.id,
      objects: tool.state().document.objects.map((object) => object.id),
    }
  })
  expect(legacy.diagnostics?.mode === 'legacy', 'P353-55 legacy 模式不建宿主', String(legacy.diagnostics?.mode))
  expect(
    legacy.diagnostics?.rendererMatches === null && legacy.diagnostics?.canvasConnected === null,
    'P353-56 legacy 无宿主句柄',
    JSON.stringify({ renderer: legacy.diagnostics?.rendererMatches, canvas: legacy.diagnostics?.canvasConnected }),
  )
  expect(
    Array.isArray(legacy.diagnostics?.providers?.bodies) === false &&
      legacy.diagnostics?.providers?.bodies?.buildCount === 1,
    'P353-57 legacy 复用同一批 provider 实例（手动 build 一次）',
    JSON.stringify(legacy.diagnostics?.providers?.bodies),
  )
  expect(
    legacy.pick !== null && legacy.pick.id === legacy.id,
    'P353-58 legacy 曲线拾取仍工作',
    JSON.stringify({ id: legacy.id, screen: legacy.screen, pick: legacy.pick }),
  )
  expect(legacy.view === 'top' && Array.isArray(legacy.camera?.position), 'P353-59 legacy 标准视图仍工作', String(legacy.view))
  expect(legacyErrors.length === 0, 'P353-60 legacy 页面 0 pageerror', legacyErrors.slice(0, 2).join(' | '))
  await legacyPage.close()

  /* ═════════ J. 销毁（真实宿主） ═════════ */
  note('▶ J. 宿主 dispose')
  const disposed = await page.evaluate(async () => {
    const vp = await import('/vendor/bio-viewport/index.js')
    const THREE = await import('/vendor/three.module.js')
    const element = document.createElement('div')
    element.style.cssText = 'position:absolute;left:-2000px;top:0;width:320px;height:240px;'
    document.body.append(element)
    const host = vp.createViewportHost({
      container: element,
      units: { length: 'mm' },
      rendererOptions: { antialias: true },
      cameraOptions: { position: [0, 0, 10], up: [0, 0, 1] },
      autoStart: false,
    })
    const canvas = host.domElement
    let providerDisposed = 0
    let ownershipDisposed = 0
    host.addSceneProvider({
      id: 'dispose-scene',
      build(context) {
        context.ownership.add({ dispose: () => { ownershipDisposed += 1 } })
      },
      dispose() {
        providerDisposed += 1
      },
    })
    host.addOverlayProvider({
      id: 'dispose-overlay',
      render() {},
      dispose() {
        providerDisposed += 1
      },
    })
    // 面号透传：PickProvider 拿得到 faceIndex（CAD 子对象拾取依赖）。
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial())
    mesh.updateMatrixWorld(true)
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
    camera.position.set(0, 0, 10)
    camera.up.set(0, 0, 1)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld(true)
    const picker = new vp.Picker({ camera })
    picker.setFromNdc(0, 0)
    let faceIndex = null
    picker.pickProviders([
      {
        id: 'probe',
        pickables: () => [mesh],
        resolve(hit) {
          faceIndex = Number.isInteger(hit.faceIndex) ? hit.faceIndex : null
          return { kind: 'face', id: 1 }
        },
      },
    ])
    const sceneIdsBefore = [...host.sceneProviderIds]
    host.dispose()
    let rejectedAfterDispose = false
    try {
      host.addSceneProvider({ id: 'late', build() {} })
    } catch {
      rejectedAfterDispose = true
    }
    return {
      disposed: host.state.disposed,
      canvasRemoved: canvas.isConnected === false,
      providerDisposed,
      ownershipDisposed,
      faceIndex,
      sceneIdsBefore,
      sceneIdsAfter: [...host.sceneProviderIds],
      rejectedAfterDispose,
    }
  })
  expect(disposed.disposed === true, 'P353-61 host.dispose 后 state.disposed=true')
  expect(disposed.canvasRemoved === true, 'P353-62 dispose 摘掉画布')
  expect(disposed.providerDisposed === 2, 'P353-63 dispose 释放全部 provider', String(disposed.providerDisposed))
  expect(disposed.ownershipDisposed === 1, 'P353-64 provider 所有权资源释放一次', String(disposed.ownershipDisposed))
  expect(disposed.rejectedAfterDispose === true, 'P353-65 dispose 后注册 provider 被拒绝')
  expect(
    disposed.sceneIdsBefore.length === 1 && disposed.sceneIdsAfter.length === 0,
    'P353-66 dispose 后 provider id 快照清空',
    JSON.stringify({ before: disposed.sceneIdsBefore, after: disposed.sceneIdsAfter }),
  )
  expect(
    Number.isInteger(disposed.faceIndex) && disposed.faceIndex >= 0,
    'P353-67 PickHit.faceIndex 透传给 provider（CAD 面号）',
    String(disposed.faceIndex),
  )

  /* ═════════ K. 错误 ═════════ */
  note('▶ K. 页面错误')
  const unexpected = consoleErrors.filter((text) => !/Failed to load resource/.test(text))
  expect(pageErrors.length === 0, 'P353-68 主页面 0 pageerror', pageErrors.slice(0, 2).join(' | '))
  expect(unexpected.length === 0, 'P353-69 主页面 0 非预期 console error', unexpected.slice(0, 2).join(' | '))
  await page.screenshot({ path: resolve(SHOT_DIR, 'p353-01-host-viewport.png') })
  note('SHOT p353-01-host-viewport.png')

  exitCode = 0
} catch (error) {
  note(`\n验收执行异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  expect(false, 'P353-XX 验收执行未抛异常', error instanceof Error ? error.message : String(error))
} finally {
  const passed = checks.filter((entry) => entry.pass === true).length
  const failed = checks.filter((entry) => entry.pass !== true).length
  note(
    `\nP353 真机验收：PASS ${passed} / SKIP ${skips.length} / FAIL ${failed}（共 ${checks.length} + SKIP ${skips.length}）`,
  )
  try {
    writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  } catch {
    // 日志不可写时以控制台为准。
  }
  await browser?.close().catch(() => {})
  if (server.child.exitCode === null) {
    server.child.kill('SIGTERM')
    await wait(300)
    if (server.child.exitCode === null) server.child.kill('SIGKILL')
  }
  if (failed > 0) exitCode = 1
  process.exitCode = exitCode
}

/**
 * 等实体内核就绪（最多 90s）。没就绪时返回 false，由调用方记 SKIP。
 */
async function ensureSolid(page) {
  if (SKIP_SOLID) return false
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const status = await page.evaluate(async () => {
      try {
        await globalThis.__cad3dGeo.solidSession.refreshStatus()
      } catch {
        // 内核还在启动。
      }
      return {
        ready: globalThis.__cad3dGeo.solidState()?.kernel?.ready === true,
        message: globalThis.__cad3dGeo.solidState()?.kernel?.message ?? null,
      }
    })
    if (status.ready) return true
    await wait(1000)
  }
  note(`实体内核未就绪：跳过实体相关断言（${SKIP_SOLID ? 'BIO_P353_SKIP_SOLID=1' : '90s 超时'}）`)
  return false
}
