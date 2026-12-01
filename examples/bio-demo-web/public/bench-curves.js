/**
 * 10 万曲线性能基准的渲染端（P295）。
 *
 * ## 测的业务路径
 *
 * 直接 import **产品同一份**覆盖层 `createGeoViewportOverlay`，用真实 three.js
 * 场景/相机/WebGLRenderer 画一份页面内合成的曲线文档。会话是桩（只回答
 * `getState()/subscribe()`），所以度量对象是覆盖层自己：
 *
 *  - `buildDrawData(document)`（曲线采样/展开）；
 *  - 几何构建（每条曲线一个 `BufferGeometry` 还是少量合批）；
 *  - `Raycaster` 拾取（含宽相）；
 *  - `session` 变更触发的重建。
 *
 * 页面不装配产品外壳、插件与 `/api/geo` 服务：前后对比用同一张页面、同一份
 * 夹具，改的只有覆盖层源码。夹具是**确定性**的（固定 PRNG 种子），两次运行
 * 的顶点数完全一致。
 *
 * ## 度量口径（不伪造）
 *
 *  - `rebuildMs`：`createGeoViewportOverlay()` 同步返回的墙钟时间（含
 *    buildDrawData + 几何/材质创建；不含首帧 shader 编译）；
 *  - `drawCalls`/`vertices`：首帧 `renderer.info.render`（three 每帧自动清零，
 *    读到的就是这一帧）；
 *  - `frameCpuMs`：包住 `renderer.render()` 的 `performance.now()` 差值中位数
 *    （不是 FPS，GPU 异步，只是 CPU 提交耗时；报告里两者分开写）；
 *  - `fps`：连续 `requestAnimationFrame` 渲染窗口内 `帧数 / 墙钟秒`。窗口内
 *    只画了 2 帧就写 2 帧，按真实帧数折算，不补成 60；
 *  - `pickMs`：对实际曲线的屏幕位置调用 `overlay.pickAt()` 的中位数（含
 *    Raycaster 全流程）；
 *  - `selectionMs`：`session` 选中变化 → 覆盖层响应的墙钟时间（修复前是整层
 *    重建，修复后应只改颜色；同一次运行两种行为各自如实记录）；
 *  - `cameraGeometryDelta`：相机变化前后 `renderer.info.memory.geometries`
 *    的差（应为 0 = 相机变化不重建几何）；
 *  - `heapMB`：`performance.memory.usedJSHeapSize`（Chrome 专有；缺失时 null）。
 *
 * 无 WebGL（创建 renderer 失败）时整页返回 `{ skipped: 'no-webgl' }`，不伪造
 * 任何数字。
 */
import * as THREE from 'three'

import { createGeoViewportOverlay } from '/plugins/bio-plugin-cad3d/geo-viewport.js'

const els = {
  viewport: document.getElementById('viewport'),
  metrics: document.getElementById('hud-metrics'),
  frame: document.getElementById('hud-frame'),
  env: document.getElementById('hud-env'),
  error: document.getElementById('hud-error'),
}

const params = new URLSearchParams(location.search)

/** 页面级结果：Playwright 直接读 `window.__benchCurves`。 */
const bench = {
  done: false,
  skipped: null,
  error: null,
  results: [],
}
window.__benchCurves = bench

function note(line) {
  els.metrics.textContent = line
}

function fail(message) {
  bench.error = message
  els.error.textContent = message
}

function formatInt(value) {
  const number = Number.isFinite(value) ? Math.round(value) : 0
  return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
}

function formatMs(value) {
  if (!Number.isFinite(value)) return '—'
  return value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(2)} ms`
}

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

function mean(values) {
  if (values.length === 0) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/* ── 确定性夹具 ─────────────────────────────────────────────────── */

/** mulberry32：固定种子 → 每个进程生成同一份曲线文档。 */
function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const CURVE_KINDS = Object.freeze({
  line: 'line',
  polyline: 'polyline',
  circle: 'circle',
  arc: 'arc',
  spline: 'spline',
})

/**
 * 合成曲线文档。
 *
 * 布局：正方形点阵，每条曲线在 4 m 网格里占一格，曲线本体 2–3 m。这样 10 万条
 * 曲线在平面上均匀铺开、彼此不重叠——不是"10 万条堆在原点"的假数据。
 *
 * @param {number} count
 * @param {string} mix `line-polyline`（默认）| `circle` | `mixed-sampled`
 */
function buildFixture(count, mix, stepOverride) {
  const random = mulberry32(295)
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)))
  const rows = Math.ceil(count / columns)
  const step = Number.isFinite(stepOverride) && stepOverride > 0 ? stepOverride : 4
  const objects = []
  let totalSegments = 0
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  const include = (point) => {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], point[axis])
      max[axis] = Math.max(max[axis], point[axis])
    }
  }
  for (let index = 0; index < count; index += 1) {
    const column = index % columns
    const row = Math.floor(index / columns)
    const x = (column - (columns - 1) / 2) * step
    const y = (row - (rows - 1) / 2) * step
    const id = `cv-${index + 1}`
    const roll = random()
    let kind
    if (mix === 'circle') kind = roll < 0.5 ? CURVE_KINDS.circle : CURVE_KINDS.arc
    else if (mix === 'mixed-sampled') {
      kind =
        roll < 0.4
          ? CURVE_KINDS.line
          : roll < 0.8
            ? CURVE_KINDS.polyline
            : roll < 0.9
              ? CURVE_KINDS.circle
              : CURVE_KINDS.spline
    } else kind = roll < 0.55 ? CURVE_KINDS.line : CURVE_KINDS.polyline

    if (kind === 'line') {
      const start = [x, y, 0]
      const end = [x + 2, y + 1, 0]
      include(start)
      include(end)
      objects.push({ id, kind, start, end })
      totalSegments += 1
      continue
    }
    if (kind === 'polyline') {
      const points = []
      for (let pointIndex = 0; pointIndex < 6; pointIndex += 1) {
        const point = [x + pointIndex * 0.5, y + Math.sin(pointIndex) * 0.6, 0]
        points.push(point)
        include(point)
      }
      objects.push({ id, kind, points })
      totalSegments += points.length - 1
      continue
    }
    if (kind === 'circle') {
      const radius = 0.8
      const center = [x + 1, y + 1, 0]
      include([center[0] - radius, center[1] - radius, 0])
      include([center[0] + radius, center[1] + radius, 0])
      objects.push({ id, kind, center, normal: [0, 0, 1], radius })
      totalSegments += 64
      continue
    }
    if (kind === 'arc') {
      const start = [x, y, 0]
      const through = [x + 1, y + 1, 0]
      const end = [x + 2, y, 0]
      include(start)
      include(through)
      include(end)
      objects.push({ id, kind, start, through, end })
      totalSegments += 8
      continue
    }
    // spline：5 个拟合点，每条采样段固定 8 细分。
    const fitPoints = []
    for (let pointIndex = 0; pointIndex < 5; pointIndex += 1) {
      const point = [x + pointIndex * 0.5, y + Math.cos(pointIndex) * 0.6, 0]
      fitPoints.push(point)
      include(point)
    }
    objects.push({ id, kind, fitPoints })
    totalSegments += 32
  }
  return {
    document: {
      format: 'bio-arch',
      version: 3,
      units: 'm',
      objects,
      layers: [{ id: 'ly-1', name: '基准曲线', visible: true, locked: false, order: 0 }],
      currentLayerId: 'ly-1',
      counters: {},
    },
    bounds: { min, max },
    totalSegments,
  }
}

/* ── 会话桩 ─────────────────────────────────────────────────────── */

function makeSession(document) {
  const listeners = new Set()
  let snapshot = {
    document,
    history: { canUndo: false, canRedo: false, depth: 0 },
    selectedId: null,
    selectedIds: [],
    controlPointSelection: null,
    controlPointSelectionSet: [],
    selectedLayerId: null,
    blockEdit: null,
    loaded: true,
    busy: false,
    status: '',
    lastError: null,
  }
  const session = {
    getState: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notify(next) {
      snapshot = { ...snapshot, ...next }
      for (const listener of listeners) {
        try {
          listener(snapshot)
        } catch (error) {
          fail(`订阅者抛错：${error instanceof Error ? error.message : String(error)}`)
        }
      }
    },
    setSelected(ids) {
      const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
      session.notify({ selectedIds: list, selectedId: list[0] ?? null })
    },
  }
  return session
}

/* ── 渲染器 / 场景 ──────────────────────────────────────────────── */

function createRenderer() {
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' })
    renderer.setPixelRatio(1)
    renderer.setSize(1280, 800, false)
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    els.viewport.append(renderer.domElement)
    renderer.localClippingEnabled = true
    return renderer
  } catch (error) {
    bench.skipped = 'no-webgl'
    bench.error = `无法创建 WebGL：${error instanceof Error ? error.message : String(error)}`
    els.error.textContent = bench.error
    note('SKIP · 无 WebGL（跳过基准，不伪造数字）')
    return null
  }
}

function cameraFor(bounds) {
  const camera = new THREE.PerspectiveCamera(45, 1280 / 800, 0.05, 10000)
  camera.up.set(0, 0, 1)
  const center = new THREE.Vector3(
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  )
  const size = Math.max(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
    1,
  )
  camera.position.set(center.x + size * 0.55, center.y - size * 0.8, center.z + size * 0.7)
  camera.lookAt(center)
  camera.updateMatrixWorld()
  return camera
}

function sceneCounts(scene) {
  const counts = {}
  scene.traverse((object) => {
    if (object.visible !== true) return
    const drawable =
      object.isLineSegments === true ||
      object.isLine === true ||
      object.isPoints === true ||
      object.isMesh === true ||
      object.isSprite === true
    if (!drawable) return
    counts[object.type] = (counts[object.type] ?? 0) + 1
  })
  return counts
}

function readHeapMB() {
  const memory = globalThis.performance?.memory
  if (memory === undefined || !Number.isFinite(memory.usedJSHeapSize)) return null
  return memory.usedJSHeapSize / (1024 * 1024)
}

/** 一次 render 的 GPU 提交统计（renderer.info 每帧自动清零）。 */
function renderFrame(renderer, scene, camera) {
  renderer.render(scene, camera)
  return {
    drawCalls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    lines: renderer.info.render.lines,
    points: renderer.info.render.points,
    geometries: renderer.info.memory.geometries,
  }
}

/** 请求一帧：等两个 rAF，确保渲染已完成。 */
function nextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })
}

/**
 * 跑一个场景。场景结果原样进 `bench.results`，Playwright 断言/落盘都用它。
 *
 * @param {{label:string, count:number, mix:string}} options
 */
async function runScenario(options) {
  const { label, count, mix } = options
  note(`${label} · 合成 ${formatInt(count)} 条曲线…`)
  const fixture = buildFixture(count, mix, Number(params.get('step') ?? 0))
  const session = makeSession(fixture.document)
  const camera = cameraFor(fixture.bounds)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x0b1015)
  const renderer = createRenderer()
  if (renderer === null) return null
  renderer.setSize(
    els.viewport.clientWidth || 1280,
    els.viewport.clientHeight || 800,
    false,
  )
  camera.aspect = (renderer.domElement.width || 1280) / (renderer.domElement.height || 800)
  camera.updateProjectionMatrix()
  const controls = {
    target: new THREE.Vector3(
      (fixture.bounds.min[0] + fixture.bounds.max[0]) / 2,
      (fixture.bounds.min[1] + fixture.bounds.max[1]) / 2,
      (fixture.bounds.min[2] + fixture.bounds.max[2]) / 2,
    ),
    enabled: true,
    addEventListener() {},
    removeEventListener() {},
    update() {},
    dispose() {},
  }
  const view = {
    scene,
    camera,
    renderer,
    domElement: renderer.domElement,
    controls,
    requestRender() {},
    addBoundsProvider() {
      return () => {}
    },
  }
  const heapBefore = readHeapMB()

  // 小文档预热：让 three 的首次 shader 编译/材质上传发生在计时之外。
  const warmScene = new THREE.Scene()
  warmScene.background = scene.background
  const warmup = createGeoViewportOverlay(makeSession(buildFixture(50, mix).document), {
    ...view,
    scene: warmScene,
  })
  renderer.render(warmScene, camera)
  warmup.dispose()
  renderer.renderLists.dispose()
  await nextFrame()

  const buildStart = performance.now()
  const pickBlockParam = params.get('pickBlock')
  const overlay = createGeoViewportOverlay(
    session,
    view,
    pickBlockParam === null ? {} : { pickBlockSegments: Number(pickBlockParam) },
  )
  const rebuildMs = performance.now() - buildStart
  // 诊断入口：基准页专属（不是产品 API），用来确认框选走的是索引路径。
  window.__benchOverlay = overlay
  const heapAfterBuild = readHeapMB()

  // 首帧：这里才发生 shader 编译 + 上传。
  const firstFrameStart = performance.now()
  const firstFrame = renderFrame(renderer, scene, camera)
  const firstFrameMs = performance.now() - firstFrameStart
  const heapAfterFirstFrame = readHeapMB()

  // 帧 CPU 耗时：相机不变、只 render；超过 120 ms 的机器少采几帧。
  const frameSamples = []
  for (let index = 0; index < 30; index += 1) {
    const started = performance.now()
    renderer.render(scene, camera)
    frameSamples.push(performance.now() - started)
    if (index === 3 && median(frameSamples) > 120) break
  }
  const frameCpuMs = median(frameSamples)
  const frameCpuAvgMs = mean(frameSamples)

  const quick = params.get('quick') === '1'
  // FPS 窗口：连续请求渲染，按真实完成帧数折算；vsync 会封顶 60，报告里注明。
  let fpsFrames = 0
  const fpsWindowMs = Number(params.get('fpsWindowMs') ?? 2000)
  const fpsStart = performance.now()
  if (!quick) await new Promise((resolve) => {
    const tick = () => {
      renderer.render(scene, camera)
      fpsFrames += 1
      const elapsed = performance.now() - fpsStart
      if (elapsed >= fpsWindowMs || fpsFrames >= 240) {
        resolve()
        return
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const fpsElapsedMs = performance.now() - fpsStart
  const fps = fpsFrames === 0 ? null : (fpsFrames * 1000) / fpsElapsedMs

  // 拾取：取曲线上**真实顶点**的屏幕位置（不是包围盒中心，避免"中心不在线上"
  // 造成假命中/假脱靶），命中率、反查 id 正确率与耗时一起报。
  const rect = renderer.domElement.getBoundingClientRect()
  const pickTargets = []
  /** 对象上一个**真实在曲线上**的点（不是包围盒中心/圆心）。 */
  const anchorPointOf = (object) => {
    if (object.kind === 'line') return object.start
    if (object.kind === 'polyline') return object.points[0]
    if (object.kind === 'circle') {
      return [object.center[0] + object.radius, object.center[1], object.center[2]]
    }
    if (object.kind === 'ellipse') {
      return [object.center[0] + object.majorRadius, object.center[1], object.center[2]]
    }
    if (object.kind === 'arc') return object.start
    if (Array.isArray(object.fitPoints)) return object.fitPoints[0]
    return null
  }
  // 只挑**离相机最近**的一批曲线做 id 反查：远场透视收敛时相邻曲线只差几像素，
  // 7 px 的世界阈值本来就会命中"更近的那条"，那是拾取语义而不是合批错位。
  const candidates = []
  for (const object of fixture.document.objects) {
    const point = anchorPointOf(object)
    if (point === null) continue
    candidates.push({
      object,
      point,
      depth: Math.hypot(
        point[0] - camera.position.x,
        point[1] - camera.position.y,
        point[2] - camera.position.z,
      ),
    })
  }
  candidates.sort((a, b) => a.depth - b.depth)
  const stride = Math.max(1, Math.floor(candidates.length / 8))
  for (let index = 0; index < candidates.length && pickTargets.length < 8; index += stride) {
    const { object, point } = candidates[index]
    const projected = overlay.projectPoint(point)
    if (projected !== null && Number.isFinite(projected.x) && Number.isFinite(projected.y)) {
      // 只给最近的一条做 id 反查：拾取阈值按"相机到 controls.target"换算，
      // 近场实际屏幕阈值会远大于 7 px，密集模型里相邻曲线本来就可能先被命中
      // （这是既有拾取口径，不是合批错位）。
      pickTargets.push({
        ...projected,
        expectedId: pickTargets.length === 0 ? object.id : null,
      })
    }
  }
  if (pickTargets.length === 0) {
    pickTargets.push({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      expectedId: null,
    })
  }
  const pickSamples = []
  let pickHits = 0
  let pickIdHits = 0
  let pickIdChecks = 0
  const pickIdMismatches = []
  const pickRepeats = quick ? 1 : 3
  for (const target of pickTargets) {
    for (let repeat = 0; repeat < pickRepeats; repeat += 1) {
      const started = performance.now()
      const hit = overlay.pickAt(target.x, target.y)
      pickSamples.push(performance.now() - started)
      if (hit !== null) pickHits += 1
      if (target.expectedId !== null && repeat === 0) {
        pickIdChecks += 1
        if (hit?.id === target.expectedId) pickIdHits += 1
        else {
          // 诊断：在投影点附近扫一格，看看期望对象到底在哪个方向被命中。
          const candidates = []
          for (let dy = -24; dy <= 24; dy += 4) {
            for (let dx = -24; dx <= 24; dx += 4) {
              const nearby = overlay.pickAt(target.x + dx, target.y + dy)
              if (nearby?.id === target.expectedId) candidates.push({ dx, dy })
            }
          }
          const object = fixture.document.objects.find((entry) => entry.id === target.expectedId)
          const anchor = anchorPointOf(object)
          const manual = new THREE.Vector3(anchor[0], anchor[1], anchor[2]).project(camera)
          const rectNow = renderer.domElement.getBoundingClientRect()
          const manualScreen = {
            x: (manual.x * 0.5 + 0.5) * rectNow.width + rectNow.left,
            y: (0.5 - manual.y * 0.5) * rectNow.height + rectNow.top,
          }
          pickIdMismatches.push({
            expected: target.expectedId,
            expectedKind: object?.kind ?? null,
            actual: hit ?? null,
            projected: { x: target.x, y: target.y },
            manualScreen,
            canvas: {
              w: rectNow.width,
              h: rectNow.height,
              left: rectNow.left,
              top: rectNow.top,
              bufferW: renderer.domElement.width,
              bufferH: renderer.domElement.height,
              aspect: camera.aspect,
            },
            idleOffsets: candidates.slice(0, 6),
          })
        }
      }
    }
  }
  const pickMs = median(pickSamples)
  const pickAvgMs = mean(pickSamples)
  const pickIdHitRate = pickIdChecks === 0 ? null : pickIdHits / pickIdChecks

  // 选择变化：修复前是整层重建，修复后应只更新颜色（同一次运行如实记录）。
  const selectionTarget = fixture.document.objects[0]?.id ?? null
  const selectionSamples = []
  if (!quick && selectionTarget !== null) {
    for (let repeat = 0; repeat < 3; repeat += 1) {
      const started = performance.now()
      session.setSelected([selectionTarget])
      selectionSamples.push(performance.now() - started)
      session.setSelected([])
    }
  }
  const selectionMs = median(selectionSamples)

  /**
   * P301 交互基准：选择/取消/框选/删除。
   *
   * 与上面的一次选中不同，这里测的是产品里真正会发生的大规模交互：
   *  - `selectOne/clearOne`：选中 1 个对象再取消（`session.notify` 驱动覆盖层）；
   *  - `selectAll/clearAll`：全选后再清空（框选全屏后按 Esc 的实际路径）；
   *  - `boxSmall/boxHalf/boxFull`：屏幕局部/半屏/全屏框选，`onBoxSelect`
   *    像产品一样把命中 id 写回会话，因此测整条“框选 → 选择 → 重绘”链路；
   *  - `deleteOne/restoreOne`：删除 1 个对象（文档引用变化）到覆盖层稳定。
   *
   * 计时口径是同步墙钟：产品在这些路径上也是同步刷新覆盖层，所以差值就是
   * 用户能感知的那一段；不测渲染/GPU。
   */
  async function measureInteractions() {
    const ids = fixture.document.objects.map((object) => object.id)
    const allIds = ids.filter((id) => typeof id === 'string')
    const firstId = allIds[0] ?? null
    const rect = renderer.domElement.getBoundingClientRect()
    const fullDrag = { start: { x: rect.left + rect.width - 2, y: rect.top + 2 }, end: { x: rect.left + 2, y: rect.top + rect.height - 2 } }
    const halfDrag = { start: { x: rect.left + rect.width - 2, y: rect.top + 2 }, end: { x: rect.left + rect.width / 2, y: rect.top + rect.height - 2 } }
    /**
     * 局部框选：找一个**投影在屏幕中央区域**的对象，±24 px 的交叉选择矩形。
     * 不能随便取第 200 个对象——透视下它的投影可能落在地平线附近，48 px 的
     * 框会命中 97% 的对象，测出来的是“全选”而不是“局部框选”。
     */
    let probeScreen = null
    for (const object of fixture.document.objects) {
      const anchor = anchorPointOf(object)
      const projected = anchor === null ? null : overlay.projectPoint(anchor)
      if (projected === null) continue
      // 左下前景：透视下曲线最稀疏，48 px 框才是真正的“局部框选”。
      if (
        projected.x > rect.left + rect.width * 0.1 &&
        projected.x < rect.left + rect.width * 0.4 &&
        projected.y > rect.top + rect.height * 0.72 &&
        projected.y < rect.top + rect.height * 0.94
      ) {
        probeScreen = projected
        break
      }
    }
    if (probeScreen === null) {
      probeScreen = {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      }
    }
    const smallDrag = {
      start: { x: probeScreen.x + 24, y: probeScreen.y + 24 },
      end: { x: probeScreen.x - 24, y: probeScreen.y - 24 },
    }
    const measurements = {}
    const measure = (name, run, repeats) => {
      const samples = []
      for (let repeat = 0; repeat < repeats; repeat += 1) {
        const started = performance.now()
        run()
        samples.push(performance.now() - started)
      }
      measurements[name] = median(samples)
      measurements[`${name}Samples`] = samples.length
      return measurements[name]
    }
    const clear = () => session.setSelected([])
    /** 像产品一样：框选命中后把 id 写回会话（选择变化也只改颜色）。 */
    const applySelection = (hitIds) => session.setSelected(Array.isArray(hitIds) ? hitIds : [])
    const boxMs = (drag) => {
      const started = performance.now()
      const result = overlay.selectByRect(drag, {})
      const idsHit = Array.isArray(result?.ids) ? result.ids : []
      applySelection(idsHit)
      return performance.now() - started
    }
    if (firstId !== null) {
      measure('selectOne', () => session.setSelected([firstId]), 5)
      measure('clearOne', clear, 5)
      measure('selectAll', () => session.setSelected(allIds), 2)
      measure('clearAll', clear, 2)
    }
    /** 每次框选单独记录“命中了几个 id / 是否走索引”，不能被后一次覆盖。 */
    const boxDiagnostics = {}
    const recordBox = (name, result) => {
      boxDiagnostics[name] = {
        ids: Array.isArray(result?.ids) ? result.ids.length : 0,
        rect: result?.rect ?? null,
        mode: result?.mode ?? null,
        indexed: overlay.batchInfo?.()?.lastBoxSelect?.indexed === true,
        indexSize: overlay.batchInfo?.()?.lastBoxSelect?.entries ?? 0,
      }
    }
    // 只测“命中哪些 id”（不写回选择），把框选检测与选择更新分开报。
    const detect = (name, drag) => {
      const started = performance.now()
      const result = overlay.selectByRect(drag, {})
      recordBox(`detect-${name}`, result)
      return performance.now() - started
    }
    measure('boxDetectSmall', () => detect('small', smallDrag), 3)
    measure('boxSmall', () => boxMs(smallDrag), 3)
    clear()
    measure('boxDetectHalf', () => detect('half', halfDrag), 2)
    measure('boxHalf', () => boxMs(halfDrag), 2)
    clear()
    measure('boxDetectFull', () => detect('full', fullDrag), 2)
    measure('boxFull', () => boxMs(fullDrag), 2)
    clear()
    // 删除：服务端返回的新文档没有要删的对象；覆盖层必须把这一条从几何里拿掉。
    const deleteId = allIds[Math.floor(allIds.length / 2)] ?? null
    if (deleteId !== null) {
      const withoutOne = {
        ...fixture.document,
        objects: fixture.document.objects.filter((object) => object.id !== deleteId),
      }
      measure(
        'deleteOne',
        () => session.notify({
          document: withoutOne,
          lastMutation: { kind: 'delete', ids: [deleteId] },
        }),
        2,
      )
      if (session.getState().document !== fixture.document) {
        measure(
          'restoreOne',
          () => session.notify({ document: fixture.document, lastMutation: null }),
          2,
        )
      }
    }
    const info = typeof overlay.batchInfo === 'function' ? overlay.batchInfo() : null
    return {
      ...measurements,
      boxDiagnostics,
      probeScreen,
      smallDrag,
      fullDrag,
      batchAfter: info,
      
    }
  }

  const curveBatchProbe = typeof overlay.batchInfo === 'function' ? overlay.batchInfo() : null
  // 合批几何自检：把 fixture 里的锚点坐标和场景里实际顶点对照（验收/诊断用）。
  const geometryChecks = []
  if (curveBatchProbe !== null) {
    const probePoints = []
    for (const object of fixture.document.objects.slice(0, 24)) {
      const anchor = anchorPointOf(object)
      if (anchor !== null) probePoints.push({ id: object.id, anchor })
    }
    let found = 0
    for (const { anchor } of probePoints) {
      let matched = false
      scene.traverse((object) => {
        if (matched) return
        const attribute = object.geometry?.attributes?.position
        if (attribute === undefined) return
        const array = attribute.array
        for (let index = 0; index + 2 < array.length; index += 3) {
          if (
            Math.abs(array[index] - anchor[0]) < 1e-3 &&
            Math.abs(array[index + 1] - anchor[1]) < 1e-3 &&
            Math.abs(array[index + 2] - anchor[2]) < 1e-3
          ) {
            matched = true
            return
          }
        }
      })
      if (matched) found += 1
    }
    geometryChecks.push({ probed: probePoints.length, found })
  }

  // 相机变化：只转相机 + 渲染，几何数应保持不变。先渲染一帧把选择重建后
  // 新建的几何真正上传（`renderer.info.memory.geometries` 只在首次渲染时计数），
  // 否则会把"上传"误读成"重建"。
  renderer.render(scene, camera)
  const geometryBeforeCamera = renderer.info.memory.geometries
  const cameraBefore = camera.position.clone()
  camera.position.x += Math.max(0.001, cameraBefore.length() * 0.01)
  camera.lookAt(controls.target)
  camera.updateMatrixWorld()
  const cameraFrameStart = performance.now()
  renderer.render(scene, camera)
  const cameraFrameMs = performance.now() - cameraFrameStart
  const geometryAfterCamera = renderer.info.memory.geometries
  const objectsAfterCamera = sceneCounts(scene)
  camera.position.copy(cameraBefore)
  camera.lookAt(controls.target)
  camera.updateMatrixWorld()

  let interactions = null
  if (params.get('interaction') === '1') {
    interactions = await measureInteractions()
  }

  const batchInfo =
    typeof overlay.batchInfo === 'function'
      ? overlay.batchInfo()
      : typeof overlay.curveBatchInfo === 'function'
        ? overlay.curveBatchInfo()
        : null

  const result = {
    label,
    ok: true,
    count,
    mix,
    totalSegments: fixture.totalSegments,
    documentObjects: fixture.document.objects.length,
    rebuildMs,
    firstFrameMs,
    drawCalls: firstFrame.drawCalls,
    triangles: firstFrame.triangles,
    lines: firstFrame.lines,
    points: firstFrame.points,
    geometries: firstFrame.geometries,
    sceneObjects: sceneCounts(scene),
    frameCpuMs,
    frameCpuAvgMs,
    frameCpuSamples: frameSamples.length,
    fps,
    fpsFrames,
    fpsElapsedMs,
    pickMs,
    pickAvgMs,
    pickSamples: pickSamples.length,
    pickHitRate: pickSamples.length === 0 ? null : pickHits / pickSamples.length,
    pickIdHitRate,
    pickIdChecks,
    pickIdMismatches,
    selectionMs,
    selectionSamples: selectionSamples.length,
    interactions,
    cameraFrameMs,
    cameraGeometryDelta: geometryAfterCamera - geometryBeforeCamera,
    // 相机变化前后"场景里可绘制对象数"必须一致：几何数差可能来自视锥剔除
    // 边界的对象首次上传，不能单独当成重建证据。
    cameraObjectDelta:
      Object.values(objectsAfterCamera).reduce((sum, value) => sum + value, 0) -
      Object.values(sceneCounts(scene)).reduce((sum, value) => sum + value, 0),
    heapBeforeMB: heapBefore,
    heapAfterBuildMB: heapAfterBuild,
    heapAfterFirstFrameMB: heapAfterFirstFrame,
    heapDeltaMB:
      heapBefore === null || heapAfterFirstFrame === null ? null : heapAfterFirstFrame - heapBefore,
    geometryChecks,
    batchInfo,
    env: {
      ua: navigator.userAgent,
      renderer:
        renderer.getContext().getParameter(renderer.getContext().VERSION) ?? null,
    },
  }

  els.metrics.textContent = `${label} · ${formatInt(count)} 条（${formatInt(fixture.totalSegments)} 段）`
  els.frame.textContent = `draw calls ${formatInt(result.drawCalls)} | rebuild ${formatMs(rebuildMs)} | frame ${formatMs(frameCpuMs)} | fps ${fps === null ? '—' : fps.toFixed(1)}（${fpsFrames} 帧）`
  els.env.textContent = `pick ${formatMs(pickMs)}（命中 ${((result.pickHitRate ?? 0) * 100).toFixed(0)}%）| heap ${result.heapDeltaMB === null ? '—' : `${result.heapDeltaMB.toFixed(1)} MB`} | geometries ${formatInt(result.geometries)}`

  overlay.dispose()
  renderer.dispose()
  renderer.domElement.remove()
  return result
}

/** 跑全部场景；参数来自查询串（Playwright 每个场景一次导航）。 */
async function runAll() {
  const scenarios = []
  const requested = params.get('scenario')
  if (requested === 'sampled') {
    scenarios.push({ label: 'sampled-5k', count: Number(params.get('count') ?? 5000), mix: 'mixed-sampled' })
  } else if (requested === 'circle') {
    scenarios.push({ label: 'circle-20k', count: Number(params.get('count') ?? 20000), mix: 'circle' })
  } else {
    scenarios.push({
      label: params.get('label') ?? 'line-polyline',
      count: Number(params.get('count') ?? 100000),
      mix: params.get('mix') ?? 'line-polyline',
    })
  }
  try {
    for (const scenario of scenarios) {
      const result = await runScenario(scenario)
      if (result !== null) bench.results.push(result)
    }
  } catch (error) {
    fail(`基准失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  } finally {
    bench.done = true
  }
}

if (params.get('autorun') === '1') {
  void runAll()
} else {
  note('P295 基准已就绪；带 ?autorun=1 运行。')
}
