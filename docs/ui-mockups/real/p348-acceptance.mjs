/**
 * P348 真机验收：三维视口内核 Phase 3 —— camera presets / grid / section / gizmo
 * 抽入 `@building-in-one/bio-viewport`，结构视口接入（camera/grid），CAD3D 接入
 * （section/grid），gizmo 先实现契约（CAD3D 未接入）。
 *
 * 覆盖（≥40 断言，真实 Chromium + WebGL）：
 *
 *  A. **内核真实浏览器契约**：相机预设/方向/fit 数学与机架适配、网格布局/几何/
 *     坐标轴/生命周期、剖切状态数学/裁剪平面/材质挂载/示意面、变换手柄的三类
 *     手柄/优先级/屏幕恒定大小/拾取回调/局部与全局坐标系/释放。
 *  B. **结构视口接入**：默认 host 路径；`1/2/3` 预设的方向/up 与工作平面联动；
 *     fit 走内核；网格走内核（显示/隐藏/尺寸/平面摆位）；结构无 Gumball。
 *     另外对照 `?bioViewportHost=legacy` 旧路径可用。
 *  C. **同机 A/B**：结构客户端源码来自 Phase 2 提交（默认 `8d4015b2`）的 git
 *     worktree，通过 Playwright 路由替换 `/plugins/bio-plugin-struct/**`：
 *       1. `1/2/3` 预设后的相机位置/目标逐值对比；
 *       2. `1/2/3` 预设 + 网格显示/隐藏的画布截图逐像素对比；
 *       3. 预设过渡、fit 过渡、网格重建的 A/B 耗时（≤ +10% 门禁）。
 *  D. **CAD3D 接入**：CPlane 网格走内核（显隐不重建、切平面换朝向）；
 *     剖切走内核（状态/裁剪平面/示意面/关闭清理）；Gumball 开关行为保持。
 *  E. **环境**：console 无非预期 error、WebGL2 可用。
 *
 * 端口 5348（struct）/ 5349（arch-scheme），`BIO_P348_PORT` / `BIO_P348_CAD_PORT`
 * 可覆盖；数据在工作区 `/tmp/p348-*`。运行前先 `pnpm run build`。
 *
 * 用法（仓库根）：
 *   node docs/ui-mockups/real/p348-acceptance.mjs
 *   BIO_P348_SKIP_PERF=1 node ...           # 跳 A/B 性能段
 *   BIO_P348_SKIP_SCREENSHOT=1 node ...     # 跳截图对比
 *   P348_BASELINE_REF=<commit> node ...     # 换 A/B 基线提交
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const PORT_STRUCT = Number(process.env.BIO_P348_PORT ?? 5348)
const PORT_CAD = Number(process.env.BIO_P348_CAD_PORT ?? 5349)
const BASE_STRUCT = `http://127.0.0.1:${PORT_STRUCT}/`
const BASE_CAD = `http://127.0.0.1:${PORT_CAD}/`
const STRUCT_DATA = '/tmp/p348-struct-data'
const STRUCT_WORKSPACE = '/tmp/p348-struct-workspace'
const CAD_DATA = '/tmp/p348-cad-data'
const CAD_WORKSPACE = '/tmp/p348-cad-workspace'
const LOG_PATH = resolve(HERE, 'p348-verify-log.txt')
const PERF_PATH = resolve(HERE, 'p348-perf.json')
const SHOT_DIR = HERE
const SKIP_PERF = process.env.BIO_P348_SKIP_PERF === '1'
const SKIP_SCREENSHOT = process.env.BIO_P348_SKIP_SCREENSHOT === '1'
const BASELINE_REF = process.env.P348_BASELINE_REF ?? '8d4015b2'
const BASELINE_REPO = process.env.P348_BASELINE_REPO ?? '/tmp/p348-baseline'
const BASELINE_CLIENT = resolve(BASELINE_REPO, 'packages/bio-plugin-struct/client')

const log = []
const checks = []
const perf = {
  title: 'P348 视口内核 Phase 3 性能对比（headless Chromium + SwiftShader）',
  generatedAt: new Date().toISOString(),
  baselineRef: BASELINE_REF,
  baselineRepo: BASELINE_REPO,
  method: {
    environment:
      'Linux x64 headless Chromium（Playwright），1600x1000，SwiftShader 软件光栅',
    ab: '同一进程、同一服务、同一夹具；基线页把 /plugins/bio-plugin-struct/** 路由到 Phase 2 提交的 git worktree（客户端源码），其余（宿主/three/服务）完全相同。',
    presetSettle:
      '预设 1/3 交替 5 轮：页面内从调用 preset() 到相机位置/目标连续 3 帧不变的时间（200ms 过渡的端到端），取中位数。',
    fitSettle: 'fit() 到相机稳定（同上口径）5 轮中位数。',
    gridRebuild:
      'store.setShowGrid(false/true) 连做 15 轮，页面内 performance.now 差的最小值（网格几何重建 + 一次渲染调度）。',
  },
  preset: {},
  fit: {},
  grid: {},
  gates: {},
}

const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  const pass = condition === true
  checks.push({ label, pass, detail })
  note(`${pass ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let serverChild = null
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

async function startServer(profile, port, dataDir, workspaceDir) {
  serverLines.length = 0
  buffer = ''
  serverChild = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(serverChild)
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) {
      note(`服务就绪（BIO_PROFILE=${profile}）：http://127.0.0.1:${port}/`)
      return
    }
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error(`服务装配失败：\n${serverLines.slice(-20).join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 180s 内未启动（端口 ${port}）`)
}

async function stopServer() {
  const proc = serverChild
  serverChild = null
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

async function waitUntil(predicate, label, timeout = 90_000) {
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

async function settleCanvas(page) {
  let last = ''
  let stable = 0
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const size = await page.evaluate(() => {
      const canvas = document.querySelector('.bio-viewport canvas')
      return canvas === null ? '' : `${canvas.clientWidth}x${canvas.clientHeight}`
    })
    if (size !== '' && size === last) stable += 1
    else stable = 0
    last = size
    if (stable >= 3) return size
    await wait(150)
  }
  return last
}

async function readStore(page) {
  return page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return {
      members: store.geometry?.members?.length ?? 0,
      memberIds: (store.geometry?.members ?? [])
        .map((member) => member?.id)
        .filter(Number.isInteger),
      showGrid: store.showGrid,
      selectedMembers: [...(store.selectedMembers ?? [])],
      resultView: store.resultView,
    }
  })
}

async function readDiagnostics(page) {
  return page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return {
      viewport: viewportCommands.viewportDiagnostics(),
      workplaneAxis:
        typeof viewportCommands.workplaneAxis === 'function'
          ? viewportCommands.workplaneAxis()
          : null,
    }
  })
}

/**
 * 画布截图（base64）：只截 **WebGL 画面**。
 *
 * `.bio-viewport` 里还有坐标读数 / 提示条 / toast 等 DOM 浮层，它们压在同一
 * 块画布上，会被 element screenshot 一起截进去。这些浮层的取整/圆角会随页面
 * 历史（是否点过画布）出现 1 个通道的差异，混进"相机/网格是否一致"的结论。
 * 截图前把这些浮层 `visibility:hidden`，截完恢复；布局不变，所以画布尺寸不变。
 */
async function canvasShot(page, path) {
  await page.mouse.move(2, 2)
  await wait(250)
  await settleFrames(page)
  await page.evaluate(() => {
    const wrapper = document.querySelector('.bio-viewport')
    if (wrapper === null) return
    for (const child of wrapper.children) {
      if (child.tagName === 'CANVAS') continue
      child.style.visibility = 'hidden'
    }
  })
  try {
    // 隐藏浮层后等一帧再截：让合成器把这一帧画完，避免截到上一步的中间帧。
    await wait(150)
    await settleFrames(page)
    await page.locator('.bio-viewport canvas').screenshot({ path })
  } finally {
    await page.evaluate(() => {
      const wrapper = document.querySelector('.bio-viewport')
      if (wrapper === null) return
      for (const child of wrapper.children) {
        if (child.tagName === 'CANVAS') continue
        child.style.visibility = ''
      }
    })
  }
  return readFileSync(path).toString('base64')
}

/** 逐像素比较两张 PNG（返回差异像素数 / 最大通道差）。 */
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
      let minX = Infinity
      let minY = Infinity
      let maxX = -1
      let maxY = -1
      for (let index = 0; index < leftData.length; index += 4) {
        let delta = 0
        for (let channel = 0; channel < 3; channel += 1) {
          delta = Math.max(delta, Math.abs(leftData[index + channel] - rightData[index + channel]))
        }
        if (delta > 0) {
          diffPixels += 1
          if (delta > maxChannel) maxChannel = delta
          const pixel = index / 4
          const x = pixel % canvas.width
          const y = Math.floor(pixel / canvas.width)
          if (x < minX) minX = x
          if (y < minY) minY = y
          if (x > maxX) maxX = x
          if (y > maxY) maxY = y
        }
      }
      return {
        width: canvas.width,
        height: canvas.height,
        diffPixels,
        maxChannel,
        bbox: diffPixels === 0 ? null : [minX, minY, maxX, maxY],
      }
    },
    { a: base64A, b: base64B },
  )
}

async function loadFixture(page) {
  await page.waitForSelector('.bio-viewport canvas', { timeout: 120_000 })
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  const response = await fetch(`${BASE_STRUCT}api/struct/open`, {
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
  await wait(1200)
  await settleFrames(page)
}

async function callViewport(page, method, argument) {
  return page.evaluate(
    async ({ method, argument }) => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands[method]?.(argument) ?? null
    },
    { method, argument },
  )
}

/** 调预设并等相机稳定（端到端含 200ms 过渡）。 */
async function settlePreset(page, index) {
  return page.evaluate(async (preset) => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    const read = () => {
      const snapshot = viewportCommands.viewportDiagnostics()
      return [...snapshot.camera.position, ...snapshot.camera.target]
    }
    const same = (a, b) => a.every((value, index) => Math.abs(value - b[index]) < 1e-9)
    const started = performance.now()
    viewportCommands.preset(preset)
    let last = read()
    let stable = 0
    while (performance.now() - started < 5000) {
      await new Promise((done) => requestAnimationFrame(done))
      const now = read()
      if (same(now, last)) stable += 1
      else stable = 0
      last = now
      if (stable >= 3) break
    }
    return performance.now() - started
  }, index)
}

/** 调 fit 并等相机稳定。 */
async function settleFit(page) {
  return page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    const read = () => {
      const snapshot = viewportCommands.viewportDiagnostics()
      return [...snapshot.camera.position, ...snapshot.camera.target]
    }
    const same = (a, b) => a.every((value, index) => Math.abs(value - b[index]) < 1e-9)
    const started = performance.now()
    viewportCommands.fit()
    let last = read()
    let stable = 0
    while (performance.now() - started < 5000) {
      await new Promise((done) => requestAnimationFrame(done))
      const now = read()
      if (same(now, last)) stable += 1
      else stable = 0
      last = now
      if (stable >= 3) break
    }
    return performance.now() - started
  })
}

/** 连做 N 次网格隐藏/显示，返回页面内耗时的最小值与中位数。 */
async function measureGridRebuild(page) {
  return page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    const runs = []
    for (let index = 0; index < 15; index += 1) {
      const started = performance.now()
      store.setShowGrid(false)
      store.setShowGrid(true)
      runs.push(performance.now() - started)
      await new Promise((done) => requestAnimationFrame(done))
    }
    const sorted = [...runs].sort((a, b) => a - b)
    return {
      min: Math.round(sorted[0] * 1000) / 1000,
      median: Math.round(sorted[Math.floor(sorted.length / 2)] * 1000) / 1000,
      runs: runs.map((value) => Math.round(value * 1000) / 1000),
    }
  })
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? null
}

function percentDelta(value, baseline) {
  if (value === null || value === undefined) return null
  if (baseline === null || baseline === undefined || baseline === 0) return null
  return Math.round(((value - baseline) / baseline) * 10000) / 100
}

function ensureBaseline() {
  if (existsSync(resolve(BASELINE_CLIENT, 'viewport.js'))) {
    note(`A/B 基线 worktree 已存在：${BASELINE_REPO}（${BASELINE_REF}）`)
    return
  }
  note(`创建 A/B 基线 worktree：${BASELINE_REPO} @ ${BASELINE_REF}`)
  execFileSync('git', ['worktree', 'add', '--force', BASELINE_REPO, BASELINE_REF], {
    cwd: REPO,
    stdio: 'ignore',
  })
}

/** 单位化相机方向（`position - target`）。 */
function cameraDirection(camera) {
  const d = [
    camera.position[0] - camera.target[0],
    camera.position[1] - camera.target[1],
    camera.position[2] - camera.target[2],
  ]
  const length = Math.hypot(d[0], d[1], d[2])
  return length < 1e-12 ? [0, 0, 0] : [d[0] / length, d[1] / length, d[2] / length]
}

function closeVec(actual, expected, tolerance = 1e-6) {
  return (
    Array.isArray(actual) &&
    actual.length >= expected.length &&
    expected.every((value, index) => Math.abs(actual[index] - value) <= tolerance)
  )
}

let launchedBrowser = null

async function main() {
  /* ───────── 服务 + 浏览器 ───────── */
  await startServer('struct', PORT_STRUCT, STRUCT_DATA, STRUCT_WORKSPACE)
  launchedBrowser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  browser = launchedBrowser

  /* ───────── A. 内核真实浏览器契约 ───────── */
  const kernelPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const kernelErrors = collectErrors(kernelPage)
  await kernelPage.goto(BASE_STRUCT, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await kernelPage.waitForSelector('.bio-viewport canvas', { timeout: 120_000 })
  await wait(800)

  const kernel = await kernelPage.evaluate(async () => {
    const THREE = await import('three')
    const {
      CAMERA_PRESETS,
      Picker,
      applyCameraFit,
      applyCameraPreset,
      buildAxes,
      buildGrid,
      cameraPresetDirection,
      cameraPresetPose,
      cameraPresetUp,
      chooseGizmoHandle,
      createGrid,
      createGizmo,
      createSection,
      fitCameraPose,
      gridLayout,
      normalizeCameraPreset,
      sectionOffsetLimits,
      sectionPlaneFromDirection,
      sectionPlaneFromPlane,
      worldPerPixel,
    } = await import('/vendor/bio-viewport/index.js')
    const results = {}
    const unitBox = () =>
      new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))

    /* 1. 预设归一化 */
    results.normalize =
      normalizeCameraPreset(1) === 'perspective' &&
      normalizeCameraPreset(2) === 'elevation' &&
      normalizeCameraPreset(3) === 'plan' &&
      normalizeCameraPreset(9) === null

    /* 2. 预设方向 / up 语义 */
    results.presetData =
      JSON.stringify(cameraPresetDirection('plan')) === JSON.stringify([0, 0, 1]) &&
      JSON.stringify(cameraPresetUp('plan')) === JSON.stringify([0, 1, 0]) &&
      JSON.stringify(cameraPresetDirection('elevation')) === JSON.stringify([0, -1, 0]) &&
      JSON.stringify(cameraPresetUp('elevation')) === JSON.stringify([0, 0, 1]) &&
      Math.abs(CAMERA_PRESETS.perspective.direction[0] - 0.75) < 1e-12 &&
      Math.abs(CAMERA_PRESETS.perspective.direction[1] + 0.85) < 1e-12

    /* 3. 预设摆放数学 */
    const box = unitBox()
    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const pose = cameraPresetPose(box, 'plan', { fov: 45, aspect: 2 })
    const radius = Math.max(sphere.radius, 0.5)
    results.pose =
      pose !== null &&
      Math.abs(pose.target[0]) < 1e-12 &&
      Math.abs(pose.target[1]) < 1e-12 &&
      pose.position[2] > 0 &&
      pose.distance > 0 &&
      Math.abs(pose.near - 0.02) < 1e-12 &&
      Math.abs(pose.far - 400) < 0.5 &&
      Math.abs(radius - sphere.radius) < 1e-12

    /* 4. 机架适配：瞬移写 up / near / far / position */
    const camera = new THREE.PerspectiveCamera(45, 2, 0.1, 500)
    camera.position.set(0, 0, 10)
    const target = new THREE.Vector3(0, 0, 0)
    const calls = { flyTo: 0 }
    const rig = {
      camera,
      target,
      flyTo: () => {
        calls.flyTo += 1
      },
      updateControls: () => {},
      requestRender: () => {},
    }
    const applied = applyCameraPreset(rig, 'plan', box, { animate: false })
    results.applyPreset =
      applied === true &&
      JSON.stringify(camera.up.toArray()) === JSON.stringify([0, 1, 0]) &&
      camera.position.z > 0 &&
      Math.abs(camera.near - Math.max(0.02, radius * 0.01)) < 1e-12
    applyCameraPreset(rig, 1, box)
    results.applyPresetFlyTo = calls.flyTo === 1

    /* 5. fit 数学 + 机架适配 */
    const fitPose = fitCameraPose(box, { fov: 45, aspect: 1 })
    const controls = { minDistance: 0, maxDistance: 0 }
    const fitApplied = applyCameraFit(
      { ...rig, controls },
      box,
      { animate: false },
    )
    results.fitPose =
      fitPose !== null &&
      Math.abs(fitPose.minDistance - radius * 0.15) < 1e-12 &&
      Math.abs(fitPose.maxDistance - radius * 40) < 1e-12 &&
      fitApplied === true &&
      Math.abs(controls.minDistance - radius * 0.15) < 1e-12 &&
      Math.abs(controls.maxDistance - radius * 40) < 1e-12

    /* 6. 网格布局 / 几何 / 顶点色 */
    results.gridLayout =
      gridLayout(6, 1).cell === 1 &&
      gridLayout(600, 1).cell === 10 &&
      gridLayout(6, 0.5).cell === 0.5
    const built = buildGrid({ layout: { cell: 1, half: 5, divisions: 5 } })
    const builtColor = built?.object.geometry.getAttribute('color')
    const axisColor = builtColor
      ? [builtColor.getX(10 * 2), builtColor.getY(10 * 2), builtColor.getZ(10 * 2)]
      : null
    const axisExpected = new THREE.Color(0x7a4040)
    results.gridBuild =
      built !== null &&
      built.segmentCount === 22 &&
      built.object.name === 'bio-viewport-grid' &&
      axisColor !== null &&
      Math.abs(axisColor[0] - axisExpected.r) < 1e-6 &&
      built.object.userData.workplaneGrid === true

    /* 7. 网格生命周期：显隐不重建、换布局重建、释放幂等 */
    const scene = new THREE.Scene()
    const grid = createGrid({ scene, layout: { cell: 1, half: 5, divisions: 5 } })
    const generationBefore = grid.info().generation
    grid.setVisible(false)
    const hiddenInfo = grid.info()
    grid.setVisible(true)
    const afterVisible = grid.info()
    grid.setLayout({ cell: 1, half: 3, divisions: 3 })
    const afterLayout = grid.info()
    grid.setTransform([1, 2, 3], [0, 0, 0, 1])
    const transformed = grid.info()
    grid.dispose()
    grid.dispose()
    results.gridLifecycle =
      hiddenInfo.visible === false &&
      hiddenInfo.generation === generationBefore &&
      afterVisible.visible === true &&
      afterVisible.generation === generationBefore &&
      afterLayout.generation === generationBefore + 1 &&
      afterLayout.segmentCount === 14 &&
      JSON.stringify(transformed.position) === JSON.stringify([1, 2, 3]) &&
      scene.children.length === 0 &&
      grid.info().disposed === true

    /* 8. 坐标轴 */
    const axes = buildAxes({ size: 2 })
    const axesColorAttr = axes.geometry.getAttribute('color')
    const axesX = new THREE.Color(0xff5d5d)
    results.axes =
      axes.geometry.getAttribute('position').count === 6 &&
      Math.abs(axesColorAttr.getX(0) - axesX.r) < 1e-6

    /* 9. 剖切状态数学 */
    const sectionBase = sectionPlaneFromPlane(
      { origin: [0, 0, 2], normal: [0, 0, 1] },
      1.5,
      false,
    )
    const sectionFlipped = sectionPlaneFromPlane(
      { origin: [0, 0, 2], normal: [0, 0, 1] },
      1.5,
      true,
    )
    results.sectionMath =
      JSON.stringify(sectionBase.origin) === JSON.stringify([0, 0, 3.5]) &&
      Math.abs(sectionBase.constant + 3.5) < 1e-12 &&
      JSON.stringify(sectionFlipped.normal) === JSON.stringify([0, 0, -1]) &&
      JSON.stringify(sectionFlipped.origin) === JSON.stringify([0, 0, 3.5]) &&
      sectionOffsetLimits({ min: [-100, -100, -100], max: [100, 100, 100] }).max === 50 &&
      sectionPlaneFromDirection([0, 0, 2], [0, 0, 1]).normal[2] === 1

    /* 10. 剖切生命周期：裁剪平面 + 材质 + 示意面 */
    const sectionScene = new THREE.Scene()
    const sectionMaterial = new THREE.MeshBasicMaterial()
    const section = createSection({ scene: sectionScene, materials: () => [sectionMaterial] })
    const enabledInfo = section.apply(
      sectionPlaneFromPlane({ origin: [0, 0, 0], normal: [0, 0, 1] }, 0, false),
    )
    const angleInfo = section.setDirection([0, 1, 0])
    const movedInfo = section.setOffset(2)
    const flippedInfo = section.flip(true)
    const disabledInfo = section.setEnabled(false)
    results.sectionLifecycle =
      enabledInfo.enabled === true &&
      enabledInfo.planeCount === 1 &&
      enabledInfo.clippedMaterialCount === 1 &&
      enabledInfo.helperVisible === true &&
      JSON.stringify(angleInfo.normal) === JSON.stringify([0, 1, 0]) &&
      JSON.stringify(movedInfo.origin) === JSON.stringify([0, 2, 0]) &&
      JSON.stringify(flippedInfo.normal) === JSON.stringify([0, -1, 0]) &&
      disabledInfo.planeCount === 0 &&
      disabledInfo.helperVisible === false &&
      sectionMaterial.clippingPlanes === null &&
      sectionScene.children.length === 0
    section.dispose()

    /* 11. Gizmo：手柄数量 / 材质 / 释放 */
    const gizmoScene = new THREE.Scene()
    const gizmo = createGizmo({ scene: gizmoScene })
    const gizmoInfo = gizmo.info()
    const handles = gizmo.handles
    const firstHandleMaterial = handles[0].object.material
    results.gizmoBuild =
      gizmoInfo.handleCount === 22 &&
      gizmoInfo.visibleHandleCount === 13 &&
      handles.some((handle) => handle.axis === 'x' && handle.kind === 'translate') &&
      handles.some((handle) => handle.axis === 'y' && handle.kind === 'rotate') &&
      handles.some((handle) => handle.axis === 'z' && handle.kind === 'scale') &&
      handles.some((handle) => handle.axis === 'screen') &&
      firstHandleMaterial.depthTest === false &&
      firstHandleMaterial.depthWrite === false &&
      gizmoScene.children.length === 1

    /* 12. 手柄优先级 */
    results.handlePriority =
      JSON.stringify(
        chooseGizmoHandle([
          { axis: 'x', kind: 'rotate', distance: 1 },
          { axis: 'y', kind: 'translate', distance: 5 },
          { axis: 'z', kind: 'scale', distance: 9 },
        ]),
      ) === JSON.stringify({ axis: 'z', kind: 'scale', distance: 9 }) &&
      chooseGizmoHandle([{ axis: 'screen', kind: 'rotate' }]) === null

    /* 13. 屏幕恒定大小 */
    const gizmoCamera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
    gizmoCamera.position.set(0, 0, 10)
    gizmoCamera.updateMatrixWorld()
    const nearSize = gizmo.updateScreenSize(gizmoCamera, 100)
    const expectedNear = ((2 * Math.tan((45 * Math.PI) / 360) * 10) / 100) * 80
    gizmoCamera.position.set(0, 0, 20)
    gizmoCamera.updateMatrixWorld()
    const farSize = gizmo.updateScreenSize(gizmoCamera, 100)
    results.gizmoScreen =
      Math.abs(nearSize - expectedNear) < 1e-9 &&
      Math.abs(farSize - nearSize * 2) < 1e-9 &&
      Math.abs(worldPerPixel({ viewportHeight: 100, distanceAlongView: 10, fovDeg: 45 }) - expectedNear / 80) <
        1e-12

    /* 14. 拾取：translate / rotate / scale / 中心 */
    const ray = (from, to) => {
      const raycaster = new THREE.Raycaster()
      raycaster.set(
        new THREE.Vector3(from[0], from[1], from[2]),
        new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize(),
      )
      return raycaster
    }
    const picked = []
    const hadPick = []
    const pickGizmo = createGizmo({
      onPick: (hit) => hadPick.push(hit === null ? null : `${hit.axis}/${hit.kind}`),
    })
    picked.push(pickGizmo.hitTest(ray([0.6, 0, 10], [0.6, 0, 0])))
    const diagonal = 0.62 / Math.SQRT2
    picked.push(pickGizmo.hitTest(ray([diagonal, diagonal, 10], [diagonal, diagonal, 0])))
    picked.push(pickGizmo.hitTest(ray([1.28, 0, 10], [1.28, 0, 0])))
    picked.push(pickGizmo.hitTest(ray([5, 5, 5], [0, 0, 0])))
    pickGizmo.pick(ray([0.6, 0, 10], [0.6, 0, 0]))
    pickGizmo.pick(ray([5, 5, 10], [5, 5, 0]))
    results.gizmoPick =
      picked[0]?.axis === 'x' &&
      picked[0]?.kind === 'translate' &&
      picked[1]?.kind === 'rotate' &&
      picked[2]?.kind === 'scale' &&
      picked[2]?.axis === 'x' &&
      picked[3]?.axis === 'screen' &&
      JSON.stringify(hadPick) === JSON.stringify(['x/translate', null])

    /* 15. 局部坐标系 */
    const quarter = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 0, 1),
      Math.PI / 2,
    )
    pickGizmo.setOrientation({
      mode: 'local',
      quaternion: [quarter.x, quarter.y, quarter.z, quarter.w],
    })
    const localHit = pickGizmo.hitTest(ray([0, 0.6, 10], [0, 0.6, 0]))
    pickGizmo.setOrientation({ mode: 'global' })
    const globalHit = pickGizmo.hitTest(ray([0, 0.6, 10], [0, 0.6, 0]))
    results.gizmoOrientation =
      pickGizmo.info().orientation === 'global' &&
      localHit?.axis === 'x' &&
      globalHit?.axis === 'y'

    /* 16. 释放 */
    const beforeDispose = gizmoScene.children.length
    gizmo.dispose()
    gizmo.dispose()
    results.gizmoDispose =
      beforeDispose === 1 && gizmoScene.children.length === 0 && gizmo.info().disposed === true
    pickGizmo.dispose()

    return results
  })

  expect(kernel.normalize === true, '内核：1/2/3 → 透视/立面/平面，未知值 null')
  expect(kernel.presetData === true, '内核：预设方向/up 语义（俯视 up=+Y）')
  expect(kernel.pose === true, '内核：预设摆放目标=球心、near/far 口径')
  expect(kernel.applyPreset === true, '内核：applyCameraPreset 写 up/near/far/相机位置')
  expect(kernel.applyPresetFlyTo === true, '内核：applyCameraPreset 过渡走 flyTo')
  expect(kernel.fitPose === true, '内核：fit 外扩/控制器距离限制')
  expect(kernel.gridLayout === true, '内核：gridLayout 1→2→5→10 加粗')
  expect(kernel.gridBuild === true, '内核：网格一张顶点色 LineSegments（轴线色正确）')
  expect(kernel.gridLifecycle === true, '内核：网格显隐不重建/换布局重建/释放幂等')
  expect(kernel.axes === true, '内核：世界坐标轴三轴 + 轴色')
  expect(kernel.sectionMath === true, '内核：剖切 offset/flip/constant 数学')
  expect(kernel.sectionLifecycle === true, '内核：剖切启用/换向/偏移/翻转/关闭/材质/示意面')
  expect(kernel.gizmoBuild === true, '内核：Gizmo 三类手柄 + 中心方块（22 个拾取对象）')
  expect(kernel.handlePriority === true, '内核：手柄优先级 缩放 > 平移 > 旋转 > 中心')
  expect(kernel.gizmoScreen === true, '内核：Gizmo 屏幕恒定大小（80px）')
  expect(kernel.gizmoPick === true, '内核：Gizmo 拾取命中 translate/rotate/scale/中心 + onPick 回调')
  expect(kernel.gizmoOrientation === true, '内核：Gizmo 局部/全局坐标系')
  expect(kernel.gizmoDispose === true, '内核：Gizmo 释放摘场景且幂等')
  expect(kernelErrors.length === 0, '内核契约页 console / pageerror 0 error', kernelErrors.slice(0, 3).join(' | '))

  /* ───────── B. 结构视口接入 ───────── */
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = collectErrors(page)
  await page.goto(BASE_STRUCT, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await loadFixture(page)
  await page.keyboard.press('Escape')
  await wait(400)
  await settleCanvas(page)
  await settleFit(page)
  await settleFrames(page)
  await wait(300)

  const store = await readStore(page)
  expect(store.members === 75, '结构：三层框架夹具进入 store（75 构件）', String(store.members))
  let diagnostics = await readDiagnostics(page)
  expect(
    diagnostics.viewport?.viewportHost?.mode === 'host' &&
      diagnostics.viewport.viewportHost.rendererMatches === true &&
      diagnostics.viewport.viewportHost.cameraMatches === true &&
      diagnostics.viewport.viewportHost.controlsMatches === true,
    '结构：renderer/camera/controls 由宿主同一实例持有',
    JSON.stringify(diagnostics.viewport?.viewportHost),
  )

  /* 预设 1：透视（西南等轴） */
  await settlePreset(page, 1)
  diagnostics = await readDiagnostics(page)
  const perspectiveDirection = cameraDirection(diagnostics.viewport.camera)
  const expectedPerspective = (() => {
    const d = [0.75, -0.85, 0.6]
    const length = Math.hypot(...d)
    return d.map((value) => value / length)
  })()
  expect(
    closeVec(perspectiveDirection, expectedPerspective, 1e-6),
    '结构：预设 1 透视方向 = 西南等轴',
    JSON.stringify(perspectiveDirection),
  )
  expect(
    closeVec(diagnostics.viewport.camera.up, [0, 0, 1], 1e-9),
    '结构：预设 1 up = +Z',
    JSON.stringify(diagnostics.viewport.camera.up),
  )

  /* 预设 2：立面（沿 +Y 看 XZ）+ 工作平面 xz */
  await settlePreset(page, 2)
  diagnostics = await readDiagnostics(page)
  expect(
    // OrbitControls.update() 走一次「直角坐标 → 球坐标 → 直角坐标」，
    // 立面方向会带 ~1e-6 的横向分量；两条路径（host / legacy）逐位一致。
    closeVec(cameraDirection(diagnostics.viewport.camera), [0, -1, 0], 1e-5),
    '结构：预设 2 立面方向 = (0,-1,0)',
    JSON.stringify(cameraDirection(diagnostics.viewport.camera)),
  )
  expect(diagnostics.workplaneAxis === 'xz', '结构：预设 2 联动工作平面 XZ', String(diagnostics.workplaneAxis))

  /* 预设 3：平面（俯视，up=+Y）+ 工作平面 xy */
  await settlePreset(page, 3)
  diagnostics = await readDiagnostics(page)
  expect(
    closeVec(cameraDirection(diagnostics.viewport.camera), [0, 0, 1], 1e-6),
    '结构：预设 3 平面方向 = (0,0,1)',
    JSON.stringify(cameraDirection(diagnostics.viewport.camera)),
  )
  expect(
    closeVec(diagnostics.viewport.camera.up, [0, 1, 0], 1e-9),
    '结构：预设 3 up = +Y（俯视不退化）',
    JSON.stringify(diagnostics.viewport.camera.up),
  )
  expect(diagnostics.workplaneAxis === 'xy', '结构：预设 3 联动工作平面 XY', String(diagnostics.workplaneAxis))

  /* fit 走内核：目标=包围球心（再用 fit 两次相机不变） */
  const fitTargetBefore = diagnostics.viewport.camera.target
  await settleFit(page)
  const fittedA = (await readDiagnostics(page)).viewport.camera
  await settleFit(page)
  const fittedB = (await readDiagnostics(page)).viewport.camera
  expect(
    closeVec(fittedA.position, fittedB.position, 1e-9) &&
      closeVec(fittedA.target, fittedB.target, 1e-9),
    '结构：fit 幂等（同一模型两次 fit 相机不动）',
  )
  expect(
    closeVec(fittedA.target, fitTargetBefore, 0.5),
    '结构：fit 目标仍在模型包围球心附近',
    JSON.stringify({ before: fitTargetBefore, after: fittedA.target }),
  )

  /* 网格走内核：显示/尺寸/平面摆位 */
  let gridInfo = diagnostics.viewport.grid
  expect(
    gridInfo !== null && gridInfo.present === true && gridInfo.visible === true,
    '结构：工作平面网格由内核创建且可见',
    JSON.stringify(gridInfo),
  )
  expect(
    gridInfo !== null && gridInfo.segmentCount > 0 && gridInfo.cell === 1,
    '结构：网格尺寸（1 m 格距、段数 > 0）',
    JSON.stringify({ cell: gridInfo?.cell, segments: gridInfo?.segmentCount }),
  )
  const gridGeneration = gridInfo?.generation ?? -1
  await page.evaluate(async () => {
    const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
    structStore.setShowGrid(false)
  })
  await wait(300)
  await settleFrames(page)
  const hiddenGrid = (await readDiagnostics(page)).viewport.grid
  await page.evaluate(async () => {
    const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
    structStore.setShowGrid(true)
  })
  await wait(300)
  await settleFrames(page)
  const shownGrid = (await readDiagnostics(page)).viewport.grid
  expect(
    (hiddenGrid === null || hiddenGrid.present === false) &&
      (hiddenGrid === null || hiddenGrid.visible === false),
    '结构：网格开关隐藏生效（几何被释放，诊断为空）',
    JSON.stringify(hiddenGrid),
  )
  expect(
    shownGrid !== null &&
      shownGrid.present === true &&
      shownGrid.visible === true &&
      shownGrid.segmentCount === gridInfo?.segmentCount,
    '结构：重新显示后网格尺寸不变（与隐藏前同布局）',
    JSON.stringify({ before: gridGeneration, after: shownGrid?.generation, segments: shownGrid?.segmentCount }),
  )

  /* 切工作平面：网格朝向跟着变 */
  const beforePlane = (await readDiagnostics(page)).viewport.grid
  await callViewport(page, 'setWorkplane', 'xz')
  await wait(500)
  await settleFrames(page)
  const xzPlane = (await readDiagnostics(page)).viewport.grid
  await callViewport(page, 'setWorkplane', 'xy')
  await wait(500)
  await settleFrames(page)
  const xyPlane = (await readDiagnostics(page)).viewport.grid
  const quaternionDiffers = (a, b) =>
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.some((value, index) => Math.abs(value - b[index]) > 1e-6)
  expect(
    quaternionDiffers(beforePlane?.quaternion, xzPlane?.quaternion) === true,
    '结构：切工作平面后网格朝向改变',
    JSON.stringify({ before: beforePlane?.quaternion, xz: xzPlane?.quaternion }),
  )
  expect(
    closeVec(xyPlane?.quaternion, [0, 0, 0, 1], 1e-9),
    '结构：切回 XY 后网格朝向回到世界平面',
    JSON.stringify(xyPlane?.quaternion),
  )

  /* 结构无 Gumball */
  const noGumball = await page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return {
      hasGumballMethod: typeof viewportCommands.gumball === 'function',
      hasGizmoDiagnostics: 'gumball' in (viewportCommands.viewportDiagnostics?.() ?? {}),
    }
  })
  expect(
    noGumball.hasGumballMethod === false && noGumball.hasGizmoDiagnostics === false,
    '结构：无 Gumball（不引入变换手柄）',
    JSON.stringify(noGumball),
  )

  /* 选择回归：点选仍可用（内核 picker 路径不受影响） */
  const selectionPoint = await page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
    structStore.select(null)
    const member = structStore.geometry?.members?.[0]
    if (member === undefined) return null
    const point = viewportCommands.memberScreenPoint(member.id)
    return point === null ? null : { x: point.x, y: point.y, id: member.id }
  })
  let selection = null
  if (selectionPoint !== null) {
    const canvasBox = await page.locator('.bio-viewport canvas').boundingBox()
    await page.mouse.click(canvasBox.x + selectionPoint.x, canvasBox.y + selectionPoint.y)
    await wait(500)
    await settleFrames(page)
    selection = await page.evaluate(async (id) => {
      const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        picked: structStore.selectedMembers?.length ?? 0,
        id,
        selected: [...(structStore.selectedMembers ?? [])],
      }
    }, selectionPoint.id)
  }
  expect(
    selection !== null && selection.picked === 1,
    '结构：选择回归（真实点击仍走内核 picker/选择）',
    JSON.stringify(selection),
  )
  await page.evaluate(async () => {
    const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
    structStore.select(null)
  })
  await wait(300)
  await settleFrames(page)

  expect(errors.length === 0, '结构视口 console / pageerror 0 error', errors.slice(0, 3).join(' | '))

  /* ───────── C. 同机 A/B：预设/网格行为 + 截图 + 性能 ───────── */
  ensureBaseline()
  let baselinePage = null
  let baselineErrors = []
  let presetParity = null
  let gridParity = null
  let sizesEqual = false
  if (existsSync(resolve(BASELINE_CLIENT, 'viewport.js'))) {
    baselinePage = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    baselineErrors = collectErrors(baselinePage)
    await baselinePage.route('**/plugins/bio-plugin-struct/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname
      const marker = '/plugins/bio-plugin-struct/'
      const index = pathname.indexOf(marker)
      if (index === -1) return route.continue()
      const relative = pathname.slice(index + marker.length)
      const file = resolve(BASELINE_CLIENT, relative)
      if (!existsSync(file)) return route.continue()
      return route.fulfill({
        status: 200,
        contentType: 'text/javascript; charset=utf-8',
        body: readFileSync(file, 'utf8'),
      })
    })
    await baselinePage.goto(BASE_STRUCT, { waitUntil: 'domcontentloaded', timeout: 120_000 })
    await loadFixture(baselinePage)
    await baselinePage.keyboard.press('Escape')
    await wait(400)
    await settleCanvas(baselinePage)
    await settleFit(baselinePage)
    await settleFrames(baselinePage)
    const hostSize = await settleCanvas(page)
    const baselineSize = await settleCanvas(baselinePage)
    sizesEqual = hostSize === baselineSize
    expect(
      sizesEqual,
      'A/B：两页画布尺寸一致（同一相机/投影）',
      `${hostSize} / ${baselineSize}`,
    )
    const baselineMembers = (await readStore(baselinePage)).members
    expect(baselineMembers === 75, 'A/B 基线页：Phase 2 源码加载同一夹具', String(baselineMembers))

    if (!SKIP_SCREENSHOT) {
      presetParity = {}
      let cameraParity = true
      // 相机截图对比先把网格关掉：这里比的是"预设后的相机画面"，网格会随
      // 工作平面重建/过渡，几何顶点由两套实现算出（差 1 ULP）会在抗锯齿上
      // 留下几十个通道差 1 的像素，属于浮点噪声，不该混进相机结论。
      await page.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(false)
      })
      await baselinePage.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(false)
      })
      await wait(300)
      for (const index of [1, 2, 3]) {
        await settlePreset(page, index)
        await settlePreset(baselinePage, index)
        await settleFrames(page)
        await settleFrames(baselinePage)
        const hostCamera = (await readDiagnostics(page)).viewport.camera
        const baseCamera = (await readDiagnostics(baselinePage)).viewport.camera
        const cameraMatches =
          closeVec(hostCamera.position, baseCamera.position, 1e-6) &&
          closeVec(hostCamera.target, baseCamera.target, 1e-6)
        cameraParity = cameraParity && cameraMatches
        const hostShot = await canvasShot(page, resolve(SHOT_DIR, `p348-preset-${index}-host.png`))
        const baseShot = await canvasShot(
          baselinePage,
          resolve(SHOT_DIR, `p348-preset-${index}-baseline.png`),
        )
        const diff = await diffScreenshots(page, hostShot, baseShot)
        presetParity[index] = { cameraMatches, diff }
        expect(
          cameraMatches,
          `A/B：预设 ${index} 相机位置/目标与 Phase 2 一致`,
          JSON.stringify({ host: hostCamera, baseline: baseCamera }),
        )
        expect(
          diff.sizeMismatch === undefined && diff.diffPixels === 0,
          `A/B：预设 ${index} 画布截图逐像素一致`,
          JSON.stringify(diff),
        )
      }
      expect(cameraParity === true, 'A/B：三个预设相机全部一致')

      // 网格显示/隐藏截图（回到预设 1 + XY 视角下的网格）。
      await callViewport(page, 'setWorkplane', 'xy')
      await callViewport(baselinePage, 'setWorkplane', 'xy')
      await settlePreset(page, 1)
      await settlePreset(baselinePage, 1)
      await page.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(true)
      })
      await baselinePage.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(true)
      })
      await wait(500)
      await settleFrames(page)
      await settleFrames(baselinePage)
      const hostGridOn = await canvasShot(page, resolve(SHOT_DIR, 'p348-grid-on-host.png'))
      const baseGridOn = await canvasShot(
        baselinePage,
        resolve(SHOT_DIR, 'p348-grid-on-baseline.png'),
      )
      const gridOnDiff = await diffScreenshots(page, hostGridOn, baseGridOn)
      await page.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(false)
      })
      await baselinePage.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(false)
      })
      await wait(400)
      await settleFrames(page)
      await settleFrames(baselinePage)
      const hostGridOff = await canvasShot(page, resolve(SHOT_DIR, 'p348-grid-off-host.png'))
      const baseGridOff = await canvasShot(
        baselinePage,
        resolve(SHOT_DIR, 'p348-grid-off-baseline.png'),
      )
      const gridOffDiff = await diffScreenshots(page, hostGridOff, baseGridOff)
      const gridVisibleDiff = await diffScreenshots(page, hostGridOn, hostGridOff)
      gridParity = { on: gridOnDiff, off: gridOffDiff, visible: gridVisibleDiff }
      expect(
        gridOnDiff.sizeMismatch === undefined && gridOnDiff.diffPixels === 0,
        'A/B：网格显示时画布逐像素一致',
        JSON.stringify(gridOnDiff),
      )
      expect(
        gridOffDiff.sizeMismatch === undefined && gridOffDiff.diffPixels === 0,
        'A/B：网格隐藏时画布逐像素一致',
        JSON.stringify(gridOffDiff),
      )
      expect(
        gridVisibleDiff.diffPixels > 0,
        '截图：网格显示/隐藏画面确有差异（网格真的画了）',
        JSON.stringify(gridVisibleDiff),
      )
      // 恢复网格，供后面的性能段与用户继续看。
      await page.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(true)
      })
      await baselinePage.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(true)
      })
      await wait(300)
    } else {
      note('SKIP A/B 截图对比（BIO_P348_SKIP_SCREENSHOT=1）')
    }

    /* 性能 A/B：预设过渡 / fit 过渡 / 网格重建 */
    if (!SKIP_PERF) {
      const hostPreset = []
      const basePreset = []
      const hostFit = []
      const baseFit = []
      const hostGridRuns = []
      const baseGridRuns = []
      for (let round = 0; round < 5; round += 1) {
        hostPreset.push(await settlePreset(page, round % 2 === 0 ? 3 : 1))
        basePreset.push(await settlePreset(baselinePage, round % 2 === 0 ? 3 : 1))
        hostFit.push(await settleFit(page))
        baseFit.push(await settleFit(baselinePage))
        const hostGrid = await measureGridRebuild(page)
        const baseGrid = await measureGridRebuild(baselinePage)
        hostGridRuns.push(hostGrid)
        baseGridRuns.push(baseGrid)
        await wait(60)
      }
      const hostPresetMedian = median(hostPreset)
      const basePresetMedian = median(basePreset)
      const hostFitMedian = median(hostFit)
      const baseFitMedian = median(baseFit)
      // 网格重建取轮内最小值（与 p347 微基准同一口径：最小轮更能代表路径本身）。
      const hostGridMin = Math.min(...hostGridRuns.map((run) => run.min))
      const baseGridMin = Math.min(...baseGridRuns.map((run) => run.min))
      perf.preset = {
        host: { rounds: hostPreset, median: hostPresetMedian },
        baseline: { rounds: basePreset, median: basePresetMedian },
        deltaPct: percentDelta(hostPresetMedian, basePresetMedian),
      }
      perf.fit = {
        host: { rounds: hostFit, median: hostFitMedian },
        baseline: { rounds: baseFit, median: baseFitMedian },
        deltaPct: percentDelta(hostFitMedian, baseFitMedian),
      }
      perf.grid = {
        host: { runs: hostGridRuns, min: hostGridMin },
        baseline: { runs: baseGridRuns, min: baseGridMin },
        deltaPct: percentDelta(hostGridMin, baseGridMin),
      }
      const presetGate = basePresetMedian > 0 && hostPresetMedian <= basePresetMedian * 1.1
      const fitGate = baseFitMedian > 0 && hostFitMedian <= baseFitMedian * 1.1
      const gridGate = baseGridMin > 0 && hostGridMin <= baseGridMin * 1.1
      perf.gates = {
        presetWithin10Pct: presetGate,
        fitWithin10Pct: fitGate,
        gridWithin10Pct: gridGate,
      }
      expect(
        presetGate,
        '性能：相机预设过渡不慢于 Phase 2 源码 >10%',
        JSON.stringify({
          host: hostPresetMedian,
          baseline: basePresetMedian,
          deltaPct: perf.preset.deltaPct,
        }),
      )
      expect(
        fitGate,
        '性能：fit 过渡不慢于 Phase 2 源码 >10%',
        JSON.stringify({ host: hostFitMedian, baseline: baseFitMedian, deltaPct: perf.fit.deltaPct }),
      )
      expect(
        gridGate,
        '性能：网格重建不慢于 Phase 2 源码 >10%',
        JSON.stringify({ host: hostGridMin, baseline: baseGridMin, deltaPct: perf.grid.deltaPct }),
      )
    } else {
      note('SKIP 性能 A/B（BIO_P348_SKIP_PERF=1）')
    }
    expect(
      baselineErrors.length === 0,
      'A/B 基线页 console / pageerror 0 error',
      baselineErrors.slice(0, 3).join(' | '),
    )
    await baselinePage.close()
    baselinePage = null
  } else {
    expect(false, 'A/B：Phase 2 基线 worktree 可用', BASELINE_REPO)
  }

  /* legacy 旧路径：整段回退后预设/网格仍可用，截图与 host 一致 */
  const legacyPage = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const legacyErrors = collectErrors(legacyPage)
  await legacyPage.goto(`${BASE_STRUCT}?bioViewportHost=legacy`, {
    waitUntil: 'domcontentloaded',
    timeout: 120_000,
  })
  await loadFixture(legacyPage)
  await legacyPage.keyboard.press('Escape')
  await wait(400)
  await settleCanvas(legacyPage)
  await settleFit(legacyPage)
  await settleFrames(legacyPage)
  const legacyDiagnostics = await readDiagnostics(legacyPage)
  expect(
    legacyDiagnostics.viewport?.viewportHost === null,
    'legacy 路径：诊断确认没有宿主（回退路径可用）',
  )
  await callViewport(legacyPage, 'setWorkplane', 'xy')
  await settlePreset(legacyPage, 1)
  const legacyCamera = (await readDiagnostics(legacyPage)).viewport.camera
  const legacyGrid = (await readDiagnostics(legacyPage)).viewport.grid
  expect(
    closeVec(cameraDirection(legacyCamera), expectedPerspective, 1e-6),
    'legacy 路径：预设 1 仍走内核相机数学',
    JSON.stringify(cameraDirection(legacyCamera)),
  )
  expect(
    legacyGrid !== null && legacyGrid.present === true && legacyGrid.segmentCount > 0,
    'legacy 路径：网格仍由内核创建',
    JSON.stringify(legacyGrid),
  )
  if (!SKIP_SCREENSHOT) {
    await callViewport(page, 'setWorkplane', 'xy')
    for (const target of [page, legacyPage]) {
      await target.evaluate(async () => {
        const { store: structStore } = await import('/plugins/bio-plugin-struct/store.js')
        structStore.setShowGrid(true)
      })
    }
    await settlePreset(page, 1)
    await settleFrames(page)
    const hostShot = await canvasShot(page, resolve(SHOT_DIR, 'p348-legacy-parity-host.png'))
    const legacyShot = await canvasShot(
      legacyPage,
      resolve(SHOT_DIR, 'p348-legacy-parity-legacy.png'),
    )
    const legacyParity = await diffScreenshots(page, hostShot, legacyShot)
    expect(
      legacyParity.sizeMismatch === undefined && legacyParity.diffPixels === 0,
      'legacy 路径：预设 1 截图与 host 逐像素一致',
      JSON.stringify(legacyParity),
    )
  }
  expect(
    legacyErrors.length === 0,
    'legacy 路径 console / pageerror 0 error',
    legacyErrors.slice(0, 3).join(' | '),
  )
  await legacyPage.close()

  /* ───────── D. CAD3D 接入（section / grid） ───────── */
  await page.close()
  await stopServer()
  await startServer('arch-scheme', PORT_CAD, CAD_DATA, CAD_WORKSPACE)
  const cadPage = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const cadErrors = collectErrors(cadPage)
  await cadPage.goto(BASE_CAD, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await cadPage.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 120_000 })
  await waitUntil(
    async () => cadPage.evaluate(() => window.__cad3dGeo !== undefined),
    'CAD3D 调试钩子就绪',
    120_000,
  )
  await wait(1200)
  await settleFrames(cadPage)

  const cadGrid = await cadPage.evaluate(() => window.__cad3dGeo.cplaneGrid())
  expect(
    cadGrid !== null &&
      cadGrid.present === true &&
      cadGrid.visible === true &&
      cadGrid.segmentCount === 42 &&
      cadGrid.name === 'bio-cplane-grid',
    'CAD3D：CPlane 网格由内核创建（20 m / 1 m 格 / 42 段）',
    JSON.stringify(cadGrid),
  )
  const cadGridGeneration = cadGrid?.generation ?? -1
  const cadToggle = await cadPage.evaluate(() => {
    const before = window.__cad3dGeo.cplaneGrid()
    window.__cad3dGeo.setGridEnabled(false)
    const hidden = window.__cad3dGeo.cplaneGrid()
    window.__cad3dGeo.setGridEnabled(true)
    const shown = window.__cad3dGeo.cplaneGrid()
    return { before, hidden, shown }
  })
  expect(
    cadToggle.hidden?.visible === false &&
      cadToggle.hidden?.generation === cadToggle.before?.generation &&
      cadToggle.shown?.visible === true &&
      cadToggle.shown?.generation === cadToggle.before?.generation,
    'CAD3D：网格显隐只改 visible（不重建几何）',
    JSON.stringify({
      before: cadToggle.before?.generation,
      hidden: cadToggle.hidden?.generation,
      shown: cadToggle.shown?.generation,
    }),
  )
  const cadPlane = await cadPage.evaluate(() => {
    const before = window.__cad3dGeo.cplaneGrid()
    window.__cad3dGeo.cplanePreset('front')
    const after = window.__cad3dGeo.cplaneGrid()
    return { before, after, cplane: window.__cad3dGeo.cplane() }
  })
  const cadOrientationChanged =
    Array.isArray(cadPlane.before?.quaternion) &&
    Array.isArray(cadPlane.after?.quaternion) &&
    cadPlane.after.quaternion.some(
      (value, index) => Math.abs(value - cadPlane.before.quaternion[index]) > 1e-6,
    )
  expect(
    cadOrientationChanged === true &&
      cadPlane.after?.generation === cadGridGeneration + 1,
    'CAD3D：切工作平面后网格朝向改变（重建一次几何）',
    JSON.stringify({
      generation: `${cadPlane.before?.generation} → ${cadPlane.after?.generation}`,
      quaternion: cadPlane.after?.quaternion,
    }),
  )

  /* 剖切：启用 / 偏移 / 翻转 / 关闭（先回 World XY，切线方向可预期） */
  const cadSectionOn = await cadPage.evaluate(() => {
    window.__cad3dGeo.cplanePreset('world')
    window.__cad3dGeo.setSection({ enabled: true, offset: 0.5, flip: false })
    return window.__cad3dGeo.viewState()
  })
  expect(
    cadSectionOn.overlay.section?.enabled === true &&
      cadSectionOn.overlay.section?.planeCount === 1 &&
      cadSectionOn.overlay.section?.helperVisible === true &&
      Math.abs(cadSectionOn.overlay.section?.offset - 0.5) < 1e-9,
    'CAD3D：剖切启用（1 个裁剪平面 + 示意面）',
    JSON.stringify(cadSectionOn.overlay.section),
  )
  expect(
    cadSectionOn.clipping?.localClippingEnabled === true &&
      cadSectionOn.clipping?.planeCount === 1,
    'CAD3D：实体视口材质裁剪平面已挂（localClippingEnabled）',
    JSON.stringify(cadSectionOn.clipping),
  )
  const cadSectionFlip = await cadPage.evaluate(() => {
    window.__cad3dGeo.setSection({ enabled: true, offset: 0.5, flip: true })
    return window.__cad3dGeo.viewState()
  })
  expect(
    cadSectionFlip.overlay.section?.flipped === true &&
      Math.abs(cadSectionFlip.overlay.section?.normal[2] + 1) < 1e-9,
    'CAD3D：剖切翻转只改保留侧',
    JSON.stringify(cadSectionFlip.overlay.section),
  )
  const cadSectionOff = await cadPage.evaluate(() => {
    window.__cad3dGeo.setSection({ enabled: false })
    return window.__cad3dGeo.viewState()
  })
  expect(
    cadSectionOff.overlay.section?.planeCount === 0 &&
      cadSectionOff.overlay.section?.helperVisible === false &&
      cadSectionOff.clipping?.planeCount === 0,
    'CAD3D：关闭剖切后裁剪平面/示意面清理干净',
    JSON.stringify({
      section: cadSectionOff.overlay.section,
      clipping: cadSectionOff.clipping,
    }),
  )

  /* Gumball 开关行为保持（未接内核 gizmo） */
  const cadGumball = await cadPage.evaluate(() => {
    const before = window.__cad3dGeo.gumballEnabled()
    const off = window.__cad3dGeo.setGumballEnabled(false)
    const on = window.__cad3dGeo.setGumballEnabled(true)
    return { before, off, on, text: window.__cad3dGeo.viewState().gumball }
  })
  expect(
    cadGumball.off === false &&
      cadGumball.on === true &&
      typeof cadGumball.text?.text === 'string',
    'CAD3D：Gumball 开关行为保持（未接入内核 gizmo）',
    JSON.stringify(cadGumball),
  )

  const unexpectedCadErrors = cadErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) &&
      !/status of (503|409)/i.test(text),
  )
  expect(
    unexpectedCadErrors.length === 0,
    'CAD3D 页 console 无非预期 error（允许 sidecar 503）',
    unexpectedCadErrors.slice(0, 3).join(' | '),
  )

  const webgl = await cadPage.evaluate(() => {
    const canvas = document.querySelector('canvas.bio-cad3d-canvas')
    if (canvas === null) return null
    const gl = canvas.getContext('webgl2')
    return gl === null ? null : { version: gl.getParameter(gl.VERSION) }
  })
  expect(
    webgl !== null && /WebGL 2/.test(webgl.version),
    '环境：WebGL 2 上下文可用',
    JSON.stringify(webgl),
  )
  await cadPage.close()
}

try {
  await main()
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
    rmSync(STRUCT_DATA, { recursive: true, force: true })
    rmSync(STRUCT_WORKSPACE, { recursive: true, force: true })
    rmSync(CAD_DATA, { recursive: true, force: true })
    rmSync(CAD_WORKSPACE, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP348 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
mkdirSync(SHOT_DIR, { recursive: true })
writeFileSync(
  LOG_PATH,
  [
    '# P348 验收日志（Phase 3：camera presets / grid / section / gizmo + 结构视口接入 + CAD3D section/grid + 性能 A/B）',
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
if (!SKIP_PERF) writeFileSync(PERF_PATH, `${JSON.stringify(perf, null, 2)}\n`, 'utf8')
if (failed > 0) exitCode = 1
process.exitCode = exitCode
