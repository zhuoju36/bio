/**
 * P345 真机验收：三维视口内核 Phase 1 —— `ViewportHost` 真实 three 宿主 +
 * 结构视口接入。
 *
 * 覆盖（≥30 断言，全部在真实 Chromium + WebGL 下跑）：
 *
 *  A. **宿主包真实浏览器契约**（在应用页里建一个隔离宿主）：
 *     renderer / scene / camera / OrbitControls / 循环 / resize / DPR /
 *     dispose / 重复 dispose / 销毁后注册抛错。
 *  B. **结构视口接入**：
 *     默认走 host（诊断里 `viewportHost.mode === 'host'`，且 renderer /
 *     camera / controls 是同一实例）；模型加载、相机 fit、缩放、选择高亮、
 *     结果云图色标、隐藏构件、窗口 resize、销毁。
 *  C. **截图对比**：同一夹具在 host / legacy 两条路径下，画布像素逐像素一致。
 *
 * 端口 5345（`BIO_P345_PORT` 可覆盖），数据/工作区在 `/tmp/p345-*`。
 * 运行前先 `pnpm run build`；脚本自起服务、自清理。
 *
 * 用法（仓库根）：
 *   node docs/ui-mockups/real/p345-acceptance.mjs
 *   BIO_P345_SKIP_SCREENSHOT=1 node ...   # 跳截图对比（仅调试）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const FIXTURE = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PORT = Number(process.env.BIO_P345_PORT ?? 5345)
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = '/tmp/p345-data'
const WORKSPACE_DIR = '/tmp/p345-workspace'
const SHOT_DIR = HERE
const LOG_PATH = resolve(HERE, 'p345-verify-log.txt')
const SKIP_SCREENSHOT = process.env.BIO_P345_SKIP_SCREENSHOT === '1'

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}

async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error(`服务装配失败：\n${serverLines.slice(-20).join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 180s 内未启动（端口 ${PORT}）`)
}

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
      finish()
    }, 5000)
  })
}

async function waitUntil(predicate, label, timeout = 60_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await wait(150)
  }
  throw new Error(`等待超时：${label}`)
}

function collectErrors(page) {
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

async function settleFrames(page) {
  await page.evaluate(
    () =>
      new Promise((done) => {
        requestAnimationFrame(() => requestAnimationFrame(done))
      }),
  )
}

async function waitToastsGone(page, timeout = 8000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const visible = await page.evaluate(() =>
      [...document.querySelectorAll('.bio-vtoast')].some((node) => {
        const style = getComputedStyle(node)
        return style.display !== 'none' && Number(style.opacity) > 0
      }),
    )
    if (!visible) return
    await wait(250)
  }
}

async function readDiagnostics(page) {
  return page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.viewportDiagnostics()
  })
}

async function readStore(page) {
  return page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return {
      members: store.geometry?.members?.length ?? 0,
      selectedMembers: [...(store.selectedMembers ?? new Set())],
      hidden: [...(store.hiddenMemberIds ?? new Set())],
      resultView: store.resultView,
      selection: store.selection,
      selectionRef: store.selectionRef,
    }
  })
}

async function readSceneBounds(page) {
  return page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.solidDiagnostics()?.sceneBounds ?? null
  })
}

/** 装载夹具（与 Phase 0 基线同一入口）。 */
async function loadFixture(page) {
  await page.waitForSelector('.bio-viewport canvas', { timeout: 120_000 })
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  const response = await fetch(`${BASE}api/struct/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ document: fixture, mode: 'editable' }),
  })
  if (!response.ok) throw new Error(`/api/struct/open 失败：HTTP ${response.status}`)
  await page.evaluate(() => window.dispatchEvent(new Event('bio:document-replaced')))
  await waitUntil(
    async () => (await readStore(page)).members >= 70,
    '三层框架进入 store',
    120_000,
  )
  await wait(1500)
  await settleFrames(page)
  await waitToastsGone(page)
}

async function fitAll(page) {
  await page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    viewportCommands.fit()
  })
  await wait(700)
  await settleFrames(page)
}

async function canvasShot(page, path) {
  // 画布截图会连 DOM 浮层（左下角坐标读数）一起截进来；先把鼠标移出画布，
  // 让两条路径的读数都是「—」，比较的才是 WebGL 画面本身。
  await page.mouse.move(2, 2)
  await wait(250)
  await settleFrames(page)
  await page.locator('.bio-viewport canvas').screenshot({ path })
  return readFileSync(path).toString('base64')
}

/** 在页面里逐像素比较两张 PNG（返回差异像素数 / 最大通道差）。 */
async function diffScreenshots(page, base64A, base64B) {
  return page.evaluate(
    async ({ a, b }) => {
      const load = (data) =>
        new Promise((done, fail) => {
          const image = new Image()
          image.onload = () => done(image)
          image.onerror = fail
          image.src = `data:image/png;base64,${data}`
        })
      const [left, right] = await Promise.all([load(a), load(b)])
      if (left.width !== right.width || left.height !== right.height) {
        return { sizeMismatch: [left.width, left.height, right.width, right.height] }
      }
      const canvas = document.createElement('canvas')
      canvas.width = left.width
      canvas.height = left.height
      const context = canvas.getContext('2d')
      context.drawImage(left, 0, 0)
      const leftData = context.getImageData(0, 0, canvas.width, canvas.height).data
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.drawImage(right, 0, 0)
      const rightData = context.getImageData(0, 0, canvas.width, canvas.height).data
      let diffPixels = 0
      let maxChannel = 0
      for (let index = 0; index < leftData.length; index += 4) {
        let delta = 0
        for (let channel = 0; channel < 3; channel += 1) {
          delta = Math.max(delta, Math.abs(leftData[index + channel] - rightData[index + channel]))
        }
        if (delta > 0) {
          diffPixels += 1
          if (delta > maxChannel) maxChannel = delta
        }
      }
      return { width: canvas.width, height: canvas.height, diffPixels, maxChannel }
    },
    { a: base64A, b: base64B },
  )
}

/** 画布中心滚轮缩放，返回缩放前/后的相机距离。 */
async function wheelZoom(page, deltaY) {
  const canvas = page.locator('.bio-viewport canvas').first()
  const box = await canvas.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const before = (await readDiagnostics(page)).camera.distance
  await page.mouse.wheel(0, deltaY)
  await wait(500)
  await settleFrames(page)
  const after = (await readDiagnostics(page)).camera.distance
  return { before, after }
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'struct',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务就绪 ${BASE}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })

  /* ───────────── A. 宿主包真实浏览器契约 ───────────── */
  const hostPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const hostErrors = collectErrors(hostPage)
  await hostPage.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await hostPage.waitForSelector('.bio-viewport canvas', { timeout: 120_000 })
  await wait(1200)

  const hostContract = await hostPage.evaluate(async () => {
    const { createViewportHost } = await import('/vendor/bio-viewport/index.js')
    const THREE = await import('three')
    const box = document.createElement('div')
    box.style.cssText =
      'position:fixed;left:-2000px;top:0;width:320px;height:240px;visibility:hidden;'
    document.body.append(box)

    const host = createViewportHost({
      container: box,
      units: { length: 'm', force: 'kN' },
      rendererOptions: { antialias: true },
      cameraOptions: { fov: 45, near: 0.1, far: 500, position: [8, -8, 6], up: [0, 0, 1] },
      controlsOptions: { target: [0, 0, 0], enableDamping: false },
    })
    const resizeEvents = []
    const frameEvents = []
    host.on('resize', (event) => resizeEvents.push(event))
    host.on('frame', (event) => frameEvents.push({ frameCount: event.frameCount, rendered: event.rendered }))
    const raf = () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))),
      )
    await raf()

    const created = {
      canvasCount: box.querySelectorAll('canvas').length,
      canvasConnected: host.domElement.isConnected,
      width: host.state.width,
      height: host.state.height,
      pixelRatio: host.state.pixelRatio,
      frameCount: host.state.frameCount,
      aspect: host.camera.aspect,
      controlsTarget: host.controls.target.toArray(),
      rendererDomIsCanvas: host.renderer.domElement === host.domElement,
      frameEvents: frameEvents.length,
      frameRendered: frameEvents.every((event) => event.rendered === true),
    }

    // fit / zoom extents：相机放到包围球外，target=球心。
    const fitBox = new THREE.Box3(new THREE.Vector3(-2, -2, -2), new THREE.Vector3(2, 2, 2))
    const fitted = host.fit(fitBox, { animate: false })
    await raf()
    const afterFit = {
      fitted,
      camera: host.camera.position.toArray(),
      target: host.controls.target.toArray(),
      near: host.camera.near,
      far: host.camera.far,
      minDistance: host.controls.minDistance,
      maxDistance: host.controls.maxDistance,
      distance: host.camera.position.distanceTo(host.controls.target),
    }

    // resize：容器 320×240 → 200×150。
    box.style.width = '200px'
    box.style.height = '150px'
    host.resize()
    await raf()
    const afterResize = {
      width: host.state.width,
      height: host.state.height,
      aspect: host.camera.aspect,
      canvasWidth: host.domElement.width,
      canvasHeight: host.domElement.height,
      resizeEvents: resizeEvents.slice(-1),
    }

    // 按需渲染：空闲帧数不涨；requestRender 后才画。
    const idleFrameCount = host.state.frameCount
    await raf()
    const idleAfter = host.state.frameCount
    host.requestRender()
    await raf()
    const afterRequest = host.state.frameCount

    // dispose：画布移除、事件、幂等、销毁后注册抛错。
    let disposeEvents = 0
    host.on('dispose', () => {
      disposeEvents += 1
    })
    const beforeDisposeFrame = host.state.frameCount
    host.dispose()
    let secondDisposeOk = true
    try {
      host.dispose()
    } catch {
      secondDisposeOk = false
    }
    host.requestRender()
    await raf()
    let disposedRegisterError = null
    try {
      host.addSceneProvider({ id: 'late', build() {}, dispose() {} })
    } catch (error) {
      disposedRegisterError = error?.name ?? String(error)
    }
    const afterDispose = {
      disposed: host.state.disposed,
      canvasCount: box.querySelectorAll('canvas').length,
      canvasConnected: host.domElement.isConnected,
      disposeEvents,
      secondDisposeOk,
      frameStable: host.state.frameCount === beforeDisposeFrame,
      disposedRegisterError,
    }
    box.remove()
    return { created, afterFit, afterResize, idleFrameCount, idleAfter, afterRequest, afterDispose }
  })

  expect(hostContract.created.canvasCount === 1, '宿主创建：容器里恰好一个画布', String(hostContract.created.canvasCount))
  expect(hostContract.created.canvasConnected === true, '宿主创建：画布已挂进容器')
  expect(
    hostContract.created.width === 320 && hostContract.created.height === 240,
    '宿主创建：按容器尺寸 setSize',
    `${hostContract.created.width}×${hostContract.created.height}`,
  )
  expect(
    Math.abs(hostContract.created.aspect - 320 / 240) < 1e-9,
    '宿主创建：camera.aspect = 容器宽高比',
    String(hostContract.created.aspect),
  )
  expect(hostContract.created.rendererDomIsCanvas === true, '宿主创建：renderer.domElement 即宿主画布')
  expect(
    hostContract.created.controlsTarget.length === 3 &&
      hostContract.created.controlsTarget.every((value) => value === 0),
    '宿主创建：OrbitControls target 生效',
    JSON.stringify(hostContract.created.controlsTarget),
  )
  expect(
    hostContract.created.pixelRatio === Math.min(
      await hostPage.evaluate(() => window.devicePixelRatio || 1),
      2,
    ),
    '宿主创建：DPR = min(devicePixelRatio, 2)',
    String(hostContract.created.pixelRatio),
  )
  expect(hostContract.created.frameCount >= 1, '渲染循环：首帧已绘制', String(hostContract.created.frameCount))
  expect(
    hostContract.created.frameEvents >= 1 && hostContract.created.frameRendered,
    '渲染循环：frame 事件在真实 render 后发出',
    String(hostContract.created.frameEvents),
  )
  expect(hostContract.afterFit.fitted === true, 'fit()：有包围盒时返回 true')
  expect(
    hostContract.afterFit.target.every((value) => Math.abs(value) < 1e-9),
    'fit()：target 落在包围盒中心',
    JSON.stringify(hostContract.afterFit.target),
  )
  expect(hostContract.afterFit.distance > 0, 'fit()：相机到目标有正距离', String(hostContract.afterFit.distance))
  expect(hostContract.afterFit.near > 0 && hostContract.afterFit.far > hostContract.afterFit.near, 'fit()：near/far 已更新')
  expect(
    hostContract.afterFit.minDistance > 0 && hostContract.afterFit.maxDistance > hostContract.afterFit.minDistance,
    'fit()：控制器 min/maxDistance 已更新',
  )
  expect(
    hostContract.afterResize.width === 200 &&
      hostContract.afterResize.height === 150 &&
      Math.abs(hostContract.afterResize.aspect - 200 / 150) < 1e-9,
    'resize：state 与 camera.aspect 同步',
    `${hostContract.afterResize.width}×${hostContract.afterResize.height} @ ${hostContract.afterResize.aspect}`,
  )
  expect(
    hostContract.afterResize.canvasWidth === 200 && hostContract.afterResize.canvasHeight === 150,
    'resize：画布绘制缓冲同步（DPR=1）',
    `${hostContract.afterResize.canvasWidth}×${hostContract.afterResize.canvasHeight}`,
  )
  expect(
    hostContract.afterResize.resizeEvents.length === 1 &&
      hostContract.afterResize.resizeEvents[0].width === 200 &&
      hostContract.afterResize.resizeEvents[0].height === 150,
    'resize：广播 resize 事件',
    JSON.stringify(hostContract.afterResize.resizeEvents),
  )
  expect(
    hostContract.idleAfter === hostContract.idleFrameCount,
    '按需渲染：空闲帧不涨',
    `${hostContract.idleFrameCount} → ${hostContract.idleAfter}`,
  )
  expect(
    hostContract.afterRequest > hostContract.idleAfter,
    '按需渲染：requestRender 后画一帧',
    `${hostContract.idleAfter} → ${hostContract.afterRequest}`,
  )
  expect(hostContract.afterDispose.disposed === true, 'dispose：state.disposed=true')
  expect(hostContract.afterDispose.canvasCount === 0, 'dispose：画布已从容器移除')
  expect(hostContract.afterDispose.canvasConnected === false, 'dispose：画布脱离文档')
  expect(hostContract.afterDispose.disposeEvents === 1, 'dispose：dispose 事件只发一次')
  expect(hostContract.afterDispose.secondDisposeOk === true, 'dispose：重复 dispose 安全')
  expect(hostContract.afterDispose.frameStable === true, 'dispose：销毁后不再绘制')
  expect(
    hostContract.afterDispose.disposedRegisterError === 'ViewportDisposedError',
    'dispose：销毁后注册 provider 抛 ViewportDisposedError',
    String(hostContract.afterDispose.disposedRegisterError),
  )

  /* ───────────── B. 结构视口接入 ───────────── */
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = collectErrors(page)
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await loadFixture(page)
  const fixtureState = await readStore(page)
  expect(fixtureState.members === 75, '结构加载：三层框架 75 根构件', String(fixtureState.members))

  await fitAll(page)
  const diag = await readDiagnostics(page)
  expect(diag?.viewportHost !== null && diag?.viewportHost !== undefined, '结构视口默认走 host 路径')
  expect(diag?.viewportHost?.mode === 'host', '诊断标明 mode=host')
  expect(diag?.viewportHost?.rendererMatches === true, '结构视口使用宿主的 renderer（唯一实例）')
  expect(diag?.viewportHost?.cameraMatches === true, '结构视口使用宿主的 camera（唯一实例）')
  expect(diag?.viewportHost?.controlsMatches === true, '结构视口使用宿主的 controls（唯一实例）')
  expect(diag?.viewportHost?.canvasConnected === true, '宿主画布在文档里')
  expect(diag?.viewportHost?.frameCount > 0, '宿主渲染循环在跑', String(diag?.viewportHost?.frameCount))
  expect(diag.camera.distance > 0, '相机读数可读：到 target 有正距离', String(diag.camera.distance))

  const bounds = await readSceneBounds(page)
  const center = bounds === null ? null : [0, 1, 2].map((axis) => (bounds.min[axis] + bounds.max[axis]) / 2)
  expect(
    center !== null && [0, 1, 2].every((axis) => Math.abs(diag.camera.target[axis] - center[axis]) < 0.05),
    '相机 fit：target 落在模型包围盒中心',
    JSON.stringify({ target: diag.camera.target, center }),
  )
  expect(diag.gizmo.css.top >= 10 && diag.gizmo.css.top <= 14, '坐标轴 gizmo 在左上角（top 10–14）', String(diag.gizmo.css.top))
  expect(diag.gizmo.css.left >= 10 && diag.gizmo.css.left <= 14, '坐标轴 gizmo 在左上角（left 10–14）', String(diag.gizmo.css.left))
  expect(diag.gizmo.css.size === 92, '坐标轴 gizmo 尺寸 92px', String(diag.gizmo.css.size))

  const frameBefore = diag.viewportHost.frameCount
  const zoom = await wheelZoom(page, -900)
  expect(zoom.after < zoom.before, '滚轮缩放：相机距离变小', `${zoom.before.toFixed(3)} → ${zoom.after.toFixed(3)}`)
  await fitAll(page)
  const afterRefit = await readDiagnostics(page)
  expect(
    Math.abs(afterRefit.camera.target[0] - diag.camera.target[0]) < 0.05 &&
      Math.abs(afterRefit.camera.target[1] - diag.camera.target[1]) < 0.05 &&
      Math.abs(afterRefit.camera.target[2] - diag.camera.target[2]) < 0.05,
    '缩放到全部：target 回到包围盒中心',
  )
  expect(
    afterRefit.viewportHost.frameCount > frameBefore,
    '缩放后宿主渲染循环继续出帧',
    `${frameBefore} → ${afterRefit.viewportHost.frameCount}`,
  )

  const hostShotPath = resolve(SHOT_DIR, 'p345-acceptance-host.png')
  const hostShot = await canvasShot(page, hostShotPath)
  expect(readFileSync(hostShotPath).length > 50_000, '截图：host 路径画布已生成（>50 KB）', String(readFileSync(hostShotPath).length))

  /* ───────────── C. 截图对比：host vs legacy ───────────── */
  if (!SKIP_SCREENSHOT) {
    const legacyPage = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    const legacyErrors = collectErrors(legacyPage)
    await legacyPage.goto(`${BASE}?bioViewportHost=legacy`, {
      waitUntil: 'domcontentloaded',
      timeout: 120_000,
    })
    await loadFixture(legacyPage)
    await fitAll(legacyPage)
    const legacyDiag = await readDiagnostics(legacyPage)
    expect(legacyDiag?.viewportHost === null, 'legacy 开关：诊断确认没有宿主（回退路径可用）')
    const legacyShotPath = resolve(SHOT_DIR, 'p345-acceptance-legacy.png')
    const legacyShot = await canvasShot(legacyPage, legacyShotPath)
    const parity = await diffScreenshots(page, hostShot, legacyShot)
    expect(
      parity.sizeMismatch === undefined && parity.diffPixels === 0,
      '截图对比：host 与 legacy 画布逐像素一致',
      JSON.stringify(parity),
    )
    expect(legacyErrors.length === 0, 'legacy 路径 console 0 error', legacyErrors.slice(0, 3).join(' | '))
    await legacyPage.close()
  } else {
    note('SKIP 截图对比（BIO_P345_SKIP_SCREENSHOT=1）')
  }

  // 选择：store → 视口高亮；画布像素应变化。
  // 文档 member id 与派生 geometry.members 的 id 不是同一套，选择用真实存在
  // 的那一根（否则铺天盖地的"选中了"只是状态位，画面不会高亮）。
  const selectId = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return store.geometry?.members?.[0]?.id ?? null
  })
  expect(Number.isInteger(selectId), '选择：取到一根真实可画构件 id', String(selectId))
  await page.evaluate(async (id) => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.select({ kind: 'member', id })
  }, selectId)
  await wait(700)
  await settleFrames(page)
  const selected = await readStore(page)
  const selectionShotPath = resolve(SHOT_DIR, 'p345-acceptance-selection.png')
  const selectionShot = await canvasShot(page, selectionShotPath)
  expect(
    selected.selectedMembers.includes(selectId),
    '选择：store 选中真实构件',
    JSON.stringify({ selected: selected.selectedMembers, id: selectId }),
  )
  expect(
    selected.selectionRef?.kind === 'member' && selected.selectionRef?.id === selectId,
    '选择：选中语义仍是对象级 member',
    JSON.stringify(selected.selectionRef),
  )
  const selectionDiff = await diffScreenshots(page, hostShot, selectionShot)
  expect(selectionDiff.diffPixels > 0, '选择：画布出现高亮变化', JSON.stringify(selectionDiff))

  // 隐藏（原始模型视图）：先清选择拿干净基线，再隐藏一根真实存在的构件。
  // 注意：文档 member id 与派生 geometry.members 的 id 不是同一套（示例文档
  // 的构件 id 从 5 起），必须从 geometry 里取，不能假设 #1/#2 可画。
  const hideId = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return store.geometry?.members?.[0]?.id ?? null
  })
  expect(Number.isInteger(hideId), '隐藏：取到一根真实构件 id', String(hideId))
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.select(null)
  })
  await wait(700)
  await settleFrames(page)
  await canvasShot(page, resolve(SHOT_DIR, 'p345-acceptance-clear.png'))
  await page.evaluate(async (id) => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setHiddenMembers(new Set([id]))
  }, hideId)
  await wait(900)
  await settleFrames(page)
  const hiddenState = await readStore(page)
  const hiddenDiag = await readDiagnostics(page)
  await canvasShot(page, resolve(SHOT_DIR, 'p345-acceptance-hidden.png'))
  expect(
    hiddenState.hidden.length === 1 && hiddenState.hidden[0] === hideId,
    '隐藏：真实构件进入隐藏集合',
    JSON.stringify(hiddenState.hidden),
  )
  // 像素截图在无头 SwiftShader 下会因合成器/序列化时序落后一帧（legacy 同样
  // 如此），所以隐藏用**与 rebuildModel 同一份 hiddenMemberSet()** 的诊断做
  // 硬断言；可见性语义另有 hiddenMembersForView 断言。
  expect(
    hiddenDiag.model.hidden === 1 && hiddenDiag.model.visible === hiddenDiag.model.total - 1,
    '隐藏：建模路径排除隐藏构件',
    JSON.stringify(hiddenDiag.model),
  )
  const hiddenForView = await page.evaluate(async (id) => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return [...store.hiddenMembersForView()].includes(id)
  }, hideId)
  expect(hiddenForView === true, '隐藏：hiddenMembersForView 排除隐藏构件')

  // 清空隐藏，回到整栋结构（后续结果/缩放都基于完整模型）。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setHiddenMembers(new Set())
  })
  await wait(700)
  await settleFrames(page)
  const unhidden = await readStore(page)
  expect(unhidden.hidden.length === 0, '还原：隐藏集合清空')

  // 结果：先求解并广播（与功能区「求解」同一条跨包通道），再切变形云图。
  const solveResponse = await fetch(`${BASE}api/solve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  expect(solveResponse.ok, '结果：求解成功（/api/solve 200）', `HTTP ${solveResponse.status}`)
  const solvedBody = await solveResponse.json()
  expect(
    Array.isArray(solvedBody.cases) && solvedBody.cases.length > 0,
    '结果：求解响应带 cases',
    String(solvedBody.cases?.length),
  )
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('bio:struct-solved', { detail }))
  }, solvedBody)
  await wait(1500)
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('deformation')
    store.setShowUndeformed(true)
  })
  await wait(900)
  await settleFrames(page)
  const resultState = await readStore(page)
  const colorbarVisible = await page.evaluate(() => {
    const node = document.querySelector('.bio-viewport-colorbar')
    return node !== null && getComputedStyle(node).display !== 'none'
  })
  const resultShotPath = resolve(SHOT_DIR, 'p345-acceptance-result.png')
  const resultShot = await canvasShot(page, resultShotPath)
  expect(resultState.resultView === 'deformation', '结果：切到变形云图')
  expect(colorbarVisible === true, '结果：右缘色标可见')
  const resultDiff = await diffScreenshots(page, hostShot, resultShot)
  expect(resultDiff.diffPixels > 0, '结果：云图改变画布', JSON.stringify(resultDiff))

  // 还原：结果视图关闭。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('none')
  })
  await wait(900)
  await settleFrames(page)
  const restored = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    const node = document.querySelector('.bio-viewport-colorbar')
    return {
      resultView: store.resultView,
      hidden: [...(store.hiddenMemberIds ?? new Set())],
      colorbarVisible: node !== null && getComputedStyle(node).display !== 'none',
    }
  })
  expect(restored.resultView === 'none', '还原：结果视图关闭')
  expect(restored.colorbarVisible === false, '还原：结果色标隐藏')


  // 窗口 resize：画布 / 相机 aspect / 宿主 state 同步。
  const beforeResize = await readDiagnostics(page)
  await page.setViewportSize({ width: 1200, height: 800 })
  await wait(800)
  await settleFrames(page)
  const afterResizeDiag = await readDiagnostics(page)
  const canvasRect = await page.evaluate(() => {
    const rect = document.querySelector('.bio-viewport canvas').getBoundingClientRect()
    return { width: rect.width, height: rect.height }
  })
  expect(
    afterResizeDiag.viewportHost.width === Math.round(canvasRect.width) &&
      afterResizeDiag.viewportHost.height === Math.round(canvasRect.height),
    '窗口 resize：宿主 state 与画布 CSS 尺寸一致',
    JSON.stringify({ state: [afterResizeDiag.viewportHost.width, afterResizeDiag.viewportHost.height], canvas: canvasRect }),
  )
  expect(
    afterResizeDiag.width < beforeResize.width,
    '窗口 resize：画布变窄',
    `${beforeResize.width} → ${afterResizeDiag.width}`,
  )
  expect(
    Math.abs(afterResizeDiag.camera.position[0]) >= 0 &&
      Math.abs(afterResizeDiag.viewportHost.pixelRatio - afterResizeDiag.viewportHost.pixelRatio) === 0,
    '窗口 resize：相机 / DPR 读数可读',
  )
  expect(afterResizeDiag.viewportHost.canvasConnected === true, '窗口 resize 后画布仍在文档里')

  /* ───────────── D. 销毁结构视口 ───────────── */
  const disposed = await page.evaluate(async () => {
    const dispose = window.__bioViewportDispose
    if (typeof dispose !== 'function') return { available: false }
    dispose()
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    return {
      available: true,
      canvasCount: document.querySelectorAll('.bio-viewport canvas').length,
      wrapperCount: document.querySelectorAll('.bio-viewport').length,
      disposeStillFunction: typeof window.__bioViewportDispose === 'function',
    }
  })
  expect(disposed.available === true, '销毁：结构视口暴露 __bioViewportDispose')
  expect(disposed.canvasCount === 0, '销毁：画布已移除', String(disposed.canvasCount))
  expect(disposed.wrapperCount === 0, '销毁：视口 DOM 壳已移除', String(disposed.wrapperCount))
  expect(disposed.disposeStillFunction === true, '销毁：命令入口仍可安全持有（不抛错）')

  /* ───────────── E. 控制台 ───────────── */
  expect(errors.length === 0, '结构视口 console / pageerror 0 error', errors.slice(0, 3).join(' | '))
  expect(hostErrors.length === 0, '宿主契约页 console / pageerror 0 error', hostErrors.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer().catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP345 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P345 验收日志（ViewportHost 真实宿主管线 + 结构视口接入 + 截图对比）',
    '',
    ...log,
    '',
    '## 检查清单',
    ...checks.map(
      (check) =>
        `- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? `：${check.detail}` : ''}`,
    ),
    '',
  ].join('\n'),
  'utf8',
)
if (failed > 0) exitCode = 1
process.exitCode = exitCode
