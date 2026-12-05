/**
 * CAD3D 场景增量（P2/P3）真浏览器基准。
 *
 * 用产品同一份 `createGeoViewportOverlay` + 真 WebGL 渲染：
 *  - 6,700 条 v5 NURBS 直线（与 1.73 GiB 3dm 导入后的文档同规模/同结构）；
 *  - 每次“编辑”只换一条曲线的 primitive/controlPoints，并带 `lastDelta`；
 *  - 分别记录 notify 同步耗时、到下一帧的墙钟、2 秒连续编辑的 FPS；
 *  - 同一文档再走 `lastDelta=null` 的全量重建，给出修复前口径对比；
 *  - `PerformanceObserver('longtask')` 统计 >50 ms 长任务（主线程卡顿）。
 *
 * 结果写 `window.__benchDelta` 并 `console.log('[bench-delta]'+json)`，
 * 供 Playwright/浏览器控制台读取；无 WebGL 时如实 `skipped:'no-webgl'`。
 */
import * as THREE from 'three'
import { createGeoViewportOverlay } from '/plugins/bio-plugin-cad3d/geo-viewport.js'

const COUNT = Number(new URLSearchParams(location.search).get('count') ?? 6700)
const REPEATS = Number(new URLSearchParams(location.search).get('repeats') ?? 30)
const hud = document.getElementById('hud-body')
const viewport = document.getElementById('viewport')

const bench = { done: false, skipped: null, error: null, count: COUNT, results: null }
window.__benchDelta = bench

function note(text) {
  hud.textContent = text
}

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

function percentile(values, fraction) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
}

/** v5 NURBS 直线文档：与 3dm 导入的 nurbs-curve 同字段形状。 */
function buildDocument(count) {
  const objects = []
  const columns = Math.ceil(Math.sqrt(count))
  for (let index = 0; index < count; index += 1) {
    const column = index % columns
    const row = Math.floor(index / columns)
    const x = column * 4
    const y = row * 4
    objects.push({
      kind: 'nurbs-curve',
      id: `cv-${index + 1}`,
      layerId: 'ly-1',
      degree: 1,
      controlPoints: [[x, y, 0], [x + 2, y + 1, 0.5]],
      knots: [0, 1],
      multiplicities: [2, 2],
      periodic: false,
      primitive: { kind: 'line', start: [x, y, 0], end: [x + 2, y + 1, 0.5] },
    })
  }
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '基准曲线', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: count, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects,
  }
}

function makeSession(document) {
  const listeners = new Set()
  let snapshot = {
    document,
    revision: 0,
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
    lastMutation: null,
    lastDelta: null,
  }
  return {
    getState: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notify(next) {
      snapshot = next
      for (const listener of listeners) listener(snapshot)
    },
  }
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

function createRenderer() {
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: false })
    renderer.setPixelRatio(1)
    renderer.setSize(1280, 800, false)
    // 画布尺寸由页面样式表决定（避免内联 style 触发 design-tokens 门禁）。
    viewport.append(renderer.domElement)
    return renderer
  } catch (error) {
    bench.skipped = 'no-webgl'
    bench.error = String(error?.message ?? error)
    return null
  }
}

async function run() {
  const document = buildDocument(COUNT)
  const session = makeSession(document)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x0b1015)
  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 20000)
  const columns = Math.ceil(Math.sqrt(COUNT))
  const span = columns * 4
  camera.position.set(span * 0.5, -span * 0.6, span * 0.55)
  camera.lookAt(span * 0.5, span * 0.5, 0)
  camera.updateMatrixWorld()
  const renderer = createRenderer()
  if (renderer === null) return
  const view = {
    scene,
    camera,
    renderer,
    domElement: renderer.domElement,
    controls: null,
    requestRender() {},
    addBoundsProvider() { return () => {} },
  }

  // 首帧/预热：shader 编译与几何上传不计入编辑耗时。
  const overlay = createGeoViewportOverlay(session, view, {})
  renderer.render(scene, camera)
  for (let index = 0; index < 3; index += 1) {
    renderer.render(scene, camera)
    await nextFrame()
  }
  const batch = overlay.batchInfo()
  const visible = overlay.curveInfo()
  if (!batch?.batched) throw new Error(`预期走合批，实际 ${JSON.stringify(batch)}`)
  // 选一条真实进入绘制层的曲线做编辑目标。
  const targetId = visible.ids[Math.floor(visible.ids.length / 2)]
  const targetIndex = document.objects.findIndex((object) => object.id === targetId)
  const target = document.objects[targetIndex]
  const sessionEdits = []
  const fullRebuilds = []
  let revision = 0

  const applyEdit = () => {
    const objects = document.objects.slice()
    const pole = target.controlPoints[0]
    objects[targetIndex] = {
      ...target,
      controlPoints: [[pole[0] + 0.001, pole[1], pole[2]], target.controlPoints[1]],
      primitive: {
        kind: 'line',
        start: [pole[0] + 0.001, pole[1], pole[2]],
        end: target.primitive.end,
      },
    }
    revision += 1
    const nextDocument = { ...document, objects }
    session.notify({
      ...session.getState(),
      document: nextDocument,
      revision,
      lastDelta: {
        revision,
        changedIds: [targetId],
        deletedIds: [],
        addedIds: [],
        structural: false,
        structuralReason: null,
      },
    })
    return nextDocument
  }

  for (let index = 0; index < REPEATS; index += 1) {
    const started = performance.now()
    applyEdit()
    const syncMs = performance.now() - started
    const beforeFrame = performance.now()
    await nextFrame()
    renderer.render(scene, camera)
    sessionEdits.push({
      syncMs,
      applyToNextFrameMs: performance.now() - started,
      frameMs: performance.now() - beforeFrame,
      delta: overlay.sceneDeltaInfo(),
    })
  }
  const appliedCount = sessionEdits.filter((entry) => entry.delta?.applied === true).length

  // 同一份最终文档走全量重建（lastDelta=null）作为修复前口径。
  for (let index = 0; index < 5; index += 1) {
    const objects = document.objects.slice()
    objects[targetIndex] = {
      ...target,
      primitive: { ...target.primitive, start: [target.primitive.start[0] + 0.002, target.primitive.start[1], 0] },
    }
    const nextDocument = { ...document, objects }
    revision += 1
    const started = performance.now()
    session.notify({
      ...session.getState(),
      document: nextDocument,
      revision,
      lastDelta: null,
    })
    fullRebuilds.push(performance.now() - started)
  }

  // 连续编辑 2 秒：每帧一次编辑，统计真实 FPS（vsync 封顶 60）与主线程长任务。
  // 长任务观察器**在这里**才创建：首屏构建/首帧 shader 编译不是“编辑卡顿”，
  // 不能混进编辑期统计。
  const longTasks = []
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      longTasks.push({ startTime: entry.startTime, duration: entry.duration })
    }
  })
  try { observer.observe({ type: 'longtask' }) } catch { /* 浏览器不支持就算了 */ }
  let frames = 0
  const fpsStarted = performance.now()
  await new Promise((resolve) => {
    const tick = () => {
      applyEdit()
      renderer.render(scene, camera)
      frames += 1
      if (performance.now() - fpsStarted >= 2000) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const fpsElapsed = performance.now() - fpsStarted
  const fps = (frames * 1000) / fpsElapsed
  // 只统计**编辑窗口内开始**的长任务：观察器注册瞬间可能收到注册前开始的
  // 任务（首屏构建/首帧编译），那不是编辑卡顿。
  const longTaskDurations = longTasks
    .filter((entry) => entry.startTime >= fpsStarted)
    .map((entry) => entry.duration)

  const syncSamples = sessionEdits.map((entry) => entry.syncMs)
  const nextFrameSamples = sessionEdits.map((entry) => entry.applyToNextFrameMs)
  const result = {
    count: COUNT,
    batches: batch,
    visibleCurves: visible.count,
    appliedCount,
    editRepeats: REPEATS,
    syncMs: { p50: median(syncSamples), p95: percentile(syncSamples, 0.95) },
    applyToNextFrameMs: {
      p50: median(nextFrameSamples),
      p95: percentile(nextFrameSamples, 0.95),
    },
    fullRebuildMs: {
      p50: median(fullRebuilds),
      min: Math.min(...fullRebuilds),
      max: Math.max(...fullRebuilds),
    },
    fps: { value: fps, frames, elapsedMs: fpsElapsed },
    longTasks: {
      count: longTaskDurations.length,
      maxMs: longTaskDurations.length === 0 ? 0 : Math.max(...longTaskDurations),
      totalMs: longTaskDurations.reduce((sum, value) => sum + value, 0),
      ignoredBeforeWindow: longTasks.filter((entry) => entry.startTime < fpsStarted).length,
    },
    lastDelta: overlay.sceneDeltaInfo(),
    rendererInfo: {
      calls: renderer.info.render.calls,
      lines: renderer.info.render.lines,
      geometries: renderer.info.memory.geometries,
    },
  }
  bench.results = result
  bench.done = true
  note(JSON.stringify(result, null, 2))
  console.log(`[bench-delta]${JSON.stringify(result)}`)
  observer.disconnect()
  overlay.dispose()
  renderer.dispose()
}

run().catch((error) => {
  bench.error = String(error?.stack ?? error)
  bench.done = true
  note(bench.error)
  console.log(`[bench-delta-error]${bench.error}`)
})
