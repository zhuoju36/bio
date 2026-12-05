/**
 * CAD3D 曲面/网格合批 + LOD（P4）真浏览器基准。
 *
 * 用产品同一份 `createGeoViewportOverlay` + 真 WebGL 渲染同一份夹具，分别跑：
 *  - `legacy`：`surfaceBatch:false`，即逐对象路径（每个曲面/网格一个 three
 *    对象 + 一条边界线）——这就是修复前的 draw call 口径，不需要另开 worktree；
 *  - `batched`：本分支默认路径（`geo-surface-batch.js` 合批 + 屏幕尺寸 LOD）。
 *
 * 夹具规模对齐实测文档：
 *  - 1.73 GiB / 6,700 对象场景：5,800 条曲线 + 900 个 extrusion 曲面；
 *  - 206 MiB / 1,270 对象场景：只有曲线（曲面合批不应改变 draw call）。
 * 曲面网格由桩 `surfaceSession` 提供（与内核 tessellate 同形态：positions/
 * indices/edges），因为本环境 3dm 导入只落曲线、不重建 extrusions；
 * 度量对象是**覆盖层渲染路径**，与网格来源无关。
 *
 * 度量口径：
 *  - drawCalls：`renderer.info.render.calls`（three 每帧自己清零，读到的就是
 *    这一帧）；同时用 WebGL drawElements/drawArrays 钩子交叉校验；
 *  - FPS：连续 rAF 窗口内 帧数/墙钟；idle（相机不动）/ drag（每帧转相机）/
 *    edit（每帧一次 lastDelta 编辑）；
 *  - longTasks：PerformanceObserver('longtask')，只统计窗口内开始的任务；
 *  - 像素对比：同一相机下两种模式各渲染一帧，`gl.readPixels` 后逐像素比较；
 *  - 截图：两张 canvas dataURL，由驱动脚本落 PNG。
 */

import * as THREE from 'three'
import { createGeoViewportOverlay } from '/plugins/bio-plugin-cad3d/geo-viewport.js'
import { collectBounds } from '/plugins/bio-plugin-cad3d/geo-model.js'
import { createGeoSurfaceSession } from '/plugins/bio-plugin-cad3d/geo-surface-session.js'

const params = new URLSearchParams(location.search)
const COUNT = Number(params.get('count') ?? 6700)
const SURFACES = Number(params.get('surfaces') ?? 900)
const DURATION = Number(params.get('duration') ?? 1200)
const REALDOC = params.get('realdoc') === '1'
const label = params.get('label') ?? `count-${COUNT}-surfaces-${SURFACES}`
const hud = document.getElementById('hud-body')
const viewport = document.getElementById('viewport')

const bench = {
  done: false,
  skipped: null,
  error: null,
  label,
  count: COUNT,
  surfaces: SURFACES,
  results: null,
}
window.__benchSurfaces = bench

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

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

/* ── 夹具 ─────────────────────────────────────────────────────────── */

/** extrusion 曲面网格（桩会话）：24 边棱柱（side+caps ≈ 96 三角形）。 */
function prismMesh(index) {
  const sides = 24
  const radius = 0.8
  const height = 1.5 + (index % 4) * 0.25
  const positions = new Float32Array((sides * 2 + 2) * 3)
  const ring = (offset) => {
    for (let side = 0; side < sides; side += 1) {
      const angle = (side / sides) * Math.PI * 2
      const base = (offset + side) * 3
      positions[base] = Math.cos(angle) * radius
      positions[base + 1] = Math.sin(angle) * radius
      positions[base + 2] = offset === 0 ? 0 : height
    }
  }
  ring(0)
  ring(sides)
  const bottomCenter = sides * 2
  const topCenter = sides * 2 + 1
  positions[bottomCenter * 3] = 0
  positions[bottomCenter * 3 + 1] = 0
  positions[bottomCenter * 3 + 2] = 0
  positions[topCenter * 3] = 0
  positions[topCenter * 3 + 1] = 0
  positions[topCenter * 3 + 2] = height
  const indices = []
  for (let side = 0; side < sides; side += 1) {
    const next = (side + 1) % sides
    const b0 = side
    const b1 = next
    const t0 = sides + side
    const t1 = sides + next
    indices.push(b0, b1, t1, b0, t1, t0)
    indices.push(bottomCenter, b1, b0)
    indices.push(topCenter, t0, t1)
  }
  const edges = []
  const line = []
  for (let side = 0; side < sides; side += 1) {
    const next = (side + 1) % sides
    const a = [positions[side * 3], positions[side * 3 + 1], 0]
    const b = [positions[next * 3], positions[next * 3 + 1], 0]
    line.push(a[0], a[1], a[2], b[0], b[1], b[2])
    const at = [positions[(sides + side) * 3], positions[(sides + side) * 3 + 1], height]
    const bt = [positions[(sides + next) * 3], positions[(sides + next) * 3 + 1], height]
    line.push(at[0], at[1], at[2], bt[0], bt[1], bt[2])
  }
  edges.push({ points: line })
  return {
    mesh: {
      positions,
      indices: Uint32Array.from(indices),
      normals: new Float32Array(0),
      edges,
    },
  }
}

function makeSurfaceSession() {
  const meshes = new Map()
  const listeners = new Set()
  return {
    meshes,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get(objectId) {
      const record = meshes.get(objectId)
      return record === undefined ? { objectId, mesh: null } : { objectId, mesh: record.mesh }
    },
    emit() {
      for (const listener of [...listeners]) listener()
    },
  }
}

function curveObject(kind, id, x, y) {
  if (kind === 'line') {
    return {
      kind: 'nurbs-curve',
      id,
      layerId: 'ly-1',
      degree: 1,
      controlPoints: [[x, y, 0], [x + 0.7, y + 0.3, 0]],
      knots: [0, 1],
      multiplicities: [2, 2],
      periodic: false,
      primitive: { kind: 'line', start: [x, y, 0], end: [x + 0.7, y + 0.3, 0] },
    }
  }
  if (kind === 'polyline') {
    const points = [
      [x, y, 0],
      [x + 0.4, y + 0.2, 0.1],
      [x + 0.8, y, 0],
      [x + 0.5, y - 0.3, -0.1],
    ]
    return {
      kind: 'nurbs-curve',
      id,
      layerId: 'ly-1',
      degree: 1,
      controlPoints: points,
      knots: [0, 1, 2, 3],
      multiplicities: [2, 1, 1, 2],
      periodic: false,
      primitive: { kind: 'polyline', vertices: points },
      closed: false,
    }
  }
  if (kind === 'circle') {
    return {
      kind: 'nurbs-curve',
      id,
      layerId: 'ly-1',
      primitive: { kind: 'circle', center: [x, y, 0], normal: [0, 0, 1], radius: 0.35 },
    }
  }
  return {
    kind: 'nurbs-curve',
    id,
    layerId: 'ly-1',
    primitive: {
      kind: 'spline',
      fitPoints: [
        [x, y, 0],
        [x + 0.3, y + 0.4, 0.1],
        [x + 0.6, y - 0.2, 0],
        [x + 0.9, y + 0.2, -0.1],
      ],
      closed: false,
    },
  }
}

/**
 * 造文档 + 桩曲面会话。曲线铺在 z=-25 的大网格里，曲面铺在 z=0 的 30×30
 * 网格里；相机取景能同时看到两者，draw call 口径是“全场景可见”。
 */
function buildDocument(count, surfaceCount) {
  const surfaceSession = makeSurfaceSession()
  const objects = []
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)))
  const spacing = 0.8
  for (let index = 0; index < count; index += 1) {
    const column = index % columns
    const row = Math.floor(index / columns)
    const x = (column - columns / 2) * spacing
    const y = (row - columns / 2) * spacing
    const bucket = index % 20
    const kind = bucket < 8 ? 'polyline' : bucket < 16 ? 'line' : bucket < 19 ? 'spline' : 'circle'
    objects.push(curveObject(kind, `cv-${index + 1}`, x, y))
  }
  const surfaceColumns = Math.max(1, Math.ceil(Math.sqrt(surfaceCount)))
  for (let index = 0; index < surfaceCount; index += 1) {
    const column = index % surfaceColumns
    const row = Math.floor(index / surfaceColumns)
    const x = (column - surfaceColumns / 2) * 2.2
    const y = (row - surfaceColumns / 2) * 2.2
    const id = `sf-${index + 1}`
    const record = prismMesh(index)
    record.mesh.positions = record.mesh.positions.map((value, offset) =>
      offset % 3 === 0 ? value + x : offset % 3 === 1 ? value + y : value,
    )
    const positions = Float32Array.from(record.mesh.positions)
    record.mesh.positions = positions
    const shiftedEdges = record.mesh.edges.map((edge) => ({
      points: edge.points.map((value, offset) =>
        offset % 3 === 0 ? value + x : offset % 3 === 1 ? value + y : value,
      ),
    }))
    record.mesh.edges = shiftedEdges
    surfaceSession.meshes.set(id, record)
    objects.push({
      kind: 'extrude-surface',
      id,
      layerId: 'ly-1',
      profile: 'cv-1',
      vector: [0, 0, 1.5],
      options: { seed: index },
    })
  }
  const document = {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '基准', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: {
      point: 0,
      curve: count,
      surface: surfaceCount,
      mesh: 0,
      annotation: 0,
      block: 0,
      layer: 1,
    },
    objects,
  }
  const span = Math.max(columns * spacing, surfaceColumns * 2.2)
  return { document, surfaceSession, span, center: [0, 0, 0], curveCount: count, surfaceCount }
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
      for (const listener of [...listeners]) listener(snapshot)
    },
  }
}

/* ── 渲染器 + WebGL draw 钩子 ─────────────────────────────────────── */

function createRenderer() {
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true })
    renderer.setPixelRatio(1)
    renderer.setSize(1024, 768, false)
    viewport.append(renderer.domElement)
    return renderer
  } catch (error) {
    bench.skipped = 'no-webgl'
    bench.error = String(error?.message ?? error)
    return null
  }
}

/** 交叉校验用：包一层 WebGL draw 调用计数（renderer.info 之外的口径）。 */
function installDrawHook(renderer) {
  const gl = renderer.getContext()
  const counters = { draws: 0, installed: false }
  const names = ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']
  try {
    for (const name of names) {
      const original = gl[name]
      if (typeof original !== 'function') continue
      gl[name] = function patched(...args) {
        counters.draws += 1
        return original.apply(this, args)
      }
      counters.installed = true
    }
  } catch {
    counters.installed = false
  }
  counters.reset = () => {
    counters.draws = 0
  }
  return counters
}

function readPixels(renderer) {
  const gl = renderer.getContext()
  const width = renderer.domElement.width
  const height = renderer.domElement.height
  const pixels = new Uint8Array(width * height * 4)
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  return { width, height, pixels }
}

function comparePixels(a, b) {
  if (a === null || b === null || a.pixels.length !== b.pixels.length) {
    return { available: false }
  }
  let differing = 0
  let sum = 0
  let max = 0
  for (let index = 0; index < a.pixels.length; index += 4) {
    const dr = Math.abs(a.pixels[index] - b.pixels[index])
    const dg = Math.abs(a.pixels[index + 1] - b.pixels[index + 1])
    const db = Math.abs(a.pixels[index + 2] - b.pixels[index + 2])
    const delta = Math.max(dr, dg, db)
    sum += delta
    if (delta > max) max = delta
    if (delta > 8) differing += 1
  }
  const total = a.pixels.length / 4
  return {
    available: true,
    width: a.width,
    height: a.height,
    differingPixels: differing,
    differingRatio: differing / total,
    meanAbsDiff: sum / total,
    maxChannelDiff: max,
  }
}

/* ── 一个模式的完整测量 ───────────────────────────────────────────── */

async function runMode(renderer, mode, hook, fixtureFactory) {
  // 每个模式取一份同一初始状态的夹具：像素对比与前后数字都从同一初始状态出发
  // （编辑阶段会改文档，不能把上一个模式的末态带进下一个模式）。
  const fixture = fixtureFactory()
  const { document, surfaceSession, span } = fixture
  const session = makeSession(document)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x0b1015)
  const aspect = 1024 / 768
  const distance = Math.max(24, span * 1.35)
  const camera = new THREE.PerspectiveCamera(45, aspect, 0.05, 200000)
  const focus = fixture.center ?? [0, 0, 0]
  camera.position.set(focus[0], focus[1] - distance * 0.32, focus[2] + distance)
  const target = new THREE.Vector3(focus[0], focus[1], focus[2])
  camera.lookAt(target)
  camera.updateMatrixWorld(true)
  const view = {
    scene,
    camera,
    renderer,
    domElement: renderer.domElement,
    controls: {
      target,
      addEventListener() {},
      removeEventListener() {},
    },
    requestRender() {},
  }
  const options = { surfaceSession }
  if (mode === 'legacy') options.surfaceBatch = false
  const rebuildStarted = performance.now()
  const overlay = createGeoViewportOverlay(session, view, options)
  const rebuildMs = performance.now() - rebuildStarted
  // 首帧/预热：shader 编译不进入测量窗口。
  for (let index = 0; index < 3; index += 1) {
    renderer.render(scene, camera)
    await nextFrame()
  }
  const batchInfo = overlay.batchInfo()
  const surfaceInfo = overlay.surfaceBatchInfo()
  // 自动 LOD 下的稳态 draw call（像素/截图要锁定完整网格，不能混在一起）。
  renderer.render(scene, camera)
  const autoDrawCalls = renderer.info.render.calls
  // 像素对比必须比较同一份完整网格：锁定 LOD full，拍完再恢复自动。
  if (typeof overlay.setSurfaceLodLock === 'function') overlay.setSurfaceLodLock('full')
  renderer.render(scene, camera)
  const lockedDrawCalls = renderer.info.render.calls
  const pixels = readPixels(renderer)
  const screenshot = renderer.domElement.toDataURL('image/png')
  // 近景像素对比：相机推近到取景中心附近，比较“看得清”的曲面细节。
  camera.position.set(
    focus[0] + distance * 0.08,
    focus[1] - distance * 0.06,
    focus[2] + distance * 0.16,
  )
  camera.lookAt(target)
  camera.updateMatrixWorld(true)
  renderer.render(scene, camera)
  const closePixels = readPixels(renderer)
  const closeScreenshot = renderer.domElement.toDataURL('image/png')
  // 先把相机放回取景位，再解锁 LOD：解锁会按“当前相机”重算档位，
  // 顺序反了会把近景的 full 档带进后续 FPS 测量窗口。
  camera.position.set(focus[0], focus[1] - distance * 0.32, focus[2] + distance)
  camera.lookAt(target)
  camera.updateMatrixWorld(true)
  if (typeof overlay.setSurfaceLodLock === 'function') overlay.setSurfaceLodLock(null)
  renderer.render(scene, camera)

  const state = () => session.getState()
  const surfaceObjects = document.objects.filter((object) => object.kind === 'extrude-surface')
  const curveObjects = document.objects.filter(
    (object) => object.kind === 'nurbs-curve' || object.kind === 'line' || object.kind === 'polyline',
  )
  let revision = 1000
  let editTick = 0
  const surfaceIndexById = new Map(
    document.objects.map((object, index) => [object.id, index]),
  )
  const applyEdit = () => {
    editTick += 1
    const objects = document.objects
    if (surfaceObjects.length > 0 && editTick % 2 === 1) {
      const index = editTick % surfaceObjects.length
      const object = surfaceObjects[index]
      const objectIndex = surfaceIndexById.get(object.id)
      const next = { ...object, options: { ...(object.options ?? {}), tick: editTick } }
      objects[objectIndex] = next
      surfaceObjects[index] = next
      revision += 1
      session.notify({
        ...state(),
        document: { ...document },
        revision,
        lastDelta: {
          revision,
          changedIds: [object.id],
          deletedIds: [],
          addedIds: [],
          structural: false,
        },
      })
      return object.id
    }
    const index = editTick % curveObjects.length
    const object = curveObjects[index]
    const objectIndex = surfaceIndexById.get(object.id)
    const primitive = object.primitive ?? {}
    let next
    if (primitive.kind === 'line') {
      const shift = (editTick % 7) * 0.001
      const start = [primitive.start[0] + shift, primitive.start[1], primitive.start[2]]
      next = {
        ...object,
        controlPoints: [start, object.controlPoints?.[1] ?? start],
        primitive: { ...primitive, start },
      }
    } else {
      next = { ...object, style: { ...(object.style ?? {}), name: `编辑 ${editTick}` } }
    }
    objects[objectIndex] = next
    curveObjects[index] = next
    revision += 1
    session.notify({
      ...state(),
      document: { ...document },
      revision,
      lastDelta: {
        revision,
        changedIds: [object.id],
        deletedIds: [],
        addedIds: [],
        structural: false,
      },
    })
    return object.id
  }

  const runPhase = (name, durationMs) =>
    new Promise((resolve) => {
      const longTasks = []
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push(entry.duration)
      })
      try {
        observer.observe({ type: 'longtask' })
      } catch {
        // 浏览器不支持 longtask 就如实记空。
      }
      const calls = []
      const webglCalls = []
      const frameTimes = []
      const syncTimes = []
      let frames = 0
      const startedAt = performance.now()
      const cycle = () => {
        if (name === 'drag') {
          const angle = 0.004
          camera.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), angle)
          camera.lookAt(target)
          camera.updateMatrixWorld(true)
        }
        if (name === 'edit') {
          const syncStarted = performance.now()
          applyEdit()
          syncTimes.push(performance.now() - syncStarted)
        }
        const renderStarted = performance.now()
        hook.reset()
        renderer.render(scene, camera)
        frameTimes.push(performance.now() - renderStarted)
        calls.push(renderer.info.render.calls)
        if (hook.installed) webglCalls.push(hook.draws)
        frames += 1
        if (performance.now() - startedAt >= durationMs) {
          const trailing = observer.takeRecords()
          for (const entry of trailing) longTasks.push(entry.duration)
          observer.disconnect()
          const elapsed = performance.now() - startedAt
          resolve({
            frames,
            elapsedMs: elapsed,
            fps: (frames * 1000) / elapsed,
            drawCalls: {
              avg: calls.length === 0 ? 0 : calls.reduce((sum, value) => sum + value, 0) / calls.length,
              max: calls.length === 0 ? 0 : Math.max(...calls),
              min: calls.length === 0 ? 0 : Math.min(...calls),
            },
            // WebGL 钩子交叉校验（与 three 的 info 口径互为独立证据）。
            webglDrawCalls:
              webglCalls.length === 0
                ? null
                : {
                    avg:
                      webglCalls.reduce((sum, value) => sum + value, 0) / webglCalls.length,
                    max: Math.max(...webglCalls),
                  },
            frameCpuMs: {
              p50: median(frameTimes),
              p95: percentile(frameTimes, 0.95),
            },
            syncMs: {
              p50: median(syncTimes),
              p95: percentile(syncTimes, 0.95),
            },
            longTasks: {
              count: longTasks.length,
              maxMs: longTasks.length === 0 ? 0 : Math.max(...longTasks),
              totalMs: longTasks.reduce((sum, value) => sum + value, 0),
            },
            delta: overlay.sceneDeltaInfo(),
          })
        } else {
          requestAnimationFrame(cycle)
        }
      }
      requestAnimationFrame(cycle)
    })

  const idle = await runPhase('idle', DURATION)
  const drag = await runPhase('drag', DURATION)
  const edit = await runPhase('edit', DURATION)

  // 拾取延迟（相机回到取景位；点在画布中心附近，只比延迟不比命中语义）。
  camera.position.set(focus[0], focus[1] - distance * 0.32, focus[2] + distance)
  camera.lookAt(target)
  camera.updateMatrixWorld(true)
  const pickSamples = []
  for (let index = 0; index < 5; index += 1) {
    const started = performance.now()
    overlay.pickAt(512, 384)
    pickSamples.push(performance.now() - started)
  }
  // 选择变化：逐对象路径会重建整层（旧行为），合批只改顶点色。
  const selectionSamples = []
  for (let index = 0; index < 5; index += 1) {
    const id = surfaceObjects.length > 0 ? surfaceObjects[0].id : curveObjects[0].id
    const started = performance.now()
    session.notify({
      ...state(),
      selectedIds: [id],
      selectedId: id,
      revision: revision + 1,
    })
    revision += 1
    renderer.render(scene, camera)
    selectionSamples.push(performance.now() - started)
    session.notify({ ...state(), selectedIds: [], selectedId: null, revision: revision + 1 })
    revision += 1
    renderer.render(scene, camera)
  }

  // LOD 观测：相机拉远 → bbox 占位（只有合批路径有该 API；基线如实记 null）。
  let lod = null
  if (typeof overlay.refreshSurfaceLod === 'function') {
    const nearDraw = renderer.info.render.calls
    camera.position.set(focus[0], focus[1] - distance * 6, focus[2] + distance * 8)
    camera.lookAt(target)
    camera.updateMatrixWorld(true)
    const changed = overlay.refreshSurfaceLod()
    renderer.render(scene, camera)
    lod = {
      changed,
      drawCalls: renderer.info.render.calls,
      nearDrawCalls: nearDraw,
      surfaceInfo: overlay.surfaceBatchInfo(),
      screenshot: renderer.domElement.toDataURL('image/png'),
    }
    camera.position.set(focus[0], focus[1] - distance * 0.32, focus[2] + distance)
    camera.lookAt(target)
    camera.updateMatrixWorld(true)
    overlay.refreshSurfaceLod()
    renderer.render(scene, camera)
  }

  const result = {
    mode,
    curveCount: fixture.curveCount,
    surfaceCount: fixture.surfaceCount,
    span: fixture.span,
    rebuildMs,
    batchInfo,
    surfaceInfo,
    autoDrawCalls,
    lockedDrawCalls,
    initialDrawCalls: autoDrawCalls,
    pickMs: { p50: median(pickSamples), p95: percentile(pickSamples, 0.95) },
    selectionMs: {
      p50: median(selectionSamples),
      p95: percentile(selectionSamples, 0.95),
    },
    idle,
    drag,
    edit,
    lod,
    pixels,
    closePixels,
    screenshot,
    closeScreenshot,
    geometries: renderer.info.memory.geometries,
  }
  overlay.dispose()
  scene.clear()
  return result
}

/* ── 主流程 ───────────────────────────────────────────────────────── */

async function run() {
  const renderer = createRenderer()
  if (renderer === null) return
  const hook = installDrawHook(renderer)
  let fixtureFactory
  let realInfo = null
  if (REALDOC) {
    note(`${label}：读取真实文档（/api/geo）…`)
    const response = await fetch('/api/geo/state')
    if (!response.ok) throw new Error(`读取 /api/geo/state 失败：HTTP ${response.status}`)
    const payload = await response.json()
    const realDocument = payload.document
    const objects = Array.isArray(realDocument?.objects) ? realDocument.objects : []
    const surfaceObjects = objects.filter(
      (object) =>
        object.kind !== undefined &&
        object.kind !== 'polysurface' &&
        object.kind !== 'planar-surface' &&
        String(object.kind).endsWith('-surface'),
    )
    note(`${label}：真实文档 ${objects.length} 对象，其中 ${surfaceObjects.length} 个内核曲面；开始内核 tessellate…`)
    const surfaceSession = createGeoSurfaceSession()
    const tessellateStarted = performance.now()
    await surfaceSession.sync(realDocument)
    const tessellateMs = performance.now() - tessellateStarted
    let ready = 0
    for (const record of surfaceSession.state()) if (record.hasMesh === true) ready += 1
    const bounds = collectBounds(realDocument)
    const span =
      bounds === null
        ? 50
        : Math.max(
            20,
            Math.hypot(
              bounds.max[0] - bounds.min[0],
              bounds.max[1] - bounds.min[1],
              bounds.max[2] - bounds.min[2],
            ),
          )
    realInfo = {
      objects: objects.length,
      curves: objects.filter((object) => String(object.kind).includes('curve')).length,
      surfaces: surfaceObjects.length,
      meshes: ready,
      tessellateMs,
      bounds,
    }
    note(
      `${label}：内核网格就绪 ${ready}/${surfaceObjects.length}，tessellate ${Math.round(tessellateMs)} ms`,
    )
    // 每个模式用同一份初始文档的克隆（surfaceSession 已就绪，跨模式共享）。
    const center =
      bounds === null
        ? [0, 0, 0]
        : [
            (bounds.min[0] + bounds.max[0]) / 2,
            (bounds.min[1] + bounds.max[1]) / 2,
            (bounds.min[2] + bounds.max[2]) / 2,
          ]
    fixtureFactory = () => ({
      document: structuredClone(realDocument),
      surfaceSession,
      span,
      center,
      curveCount: realInfo.curves,
      surfaceCount: realInfo.surfaces,
    })
  } else {
    fixtureFactory = () => buildDocument(COUNT, SURFACES)
  }
  note(`${label}：逐对象基线（legacy）…`)
  const legacy = await runMode(renderer, 'legacy', hook, fixtureFactory)
  note(`${label}：曲面合批 + LOD（batched）…`)
  const batched = await runMode(renderer, 'batched', hook, fixtureFactory)
  const pixelDiff = comparePixels(legacy.pixels, batched.pixels)
  const pixelDiffClose = comparePixels(legacy.closePixels, batched.closePixels)
  delete legacy.pixels
  delete batched.pixels
  delete legacy.closePixels
  delete batched.closePixels

  const result = {
    label,
    realdoc: REALDOC,
    count: REALDOC ? null : COUNT,
    surfaces: REALDOC ? null : SURFACES,
    realInfo,
    durationMs: DURATION,
    legacy,
    batched,
    pixelDiff,
    pixelDiffClose,
    webglHookInstalled: hook.installed,
  }
  bench.results = result
  bench.done = true
  note(JSON.stringify({ label, pixelDiff }, null, 2))
  console.log(`[bench-surfaces]${JSON.stringify(result)}`)
  overlaySafeDispose(renderer)
}

function overlaySafeDispose(renderer) {
  try {
    renderer.dispose()
  } catch {
    // renderer 已释放/上下文丢失：忽略。
  }
}

run().catch((error) => {
  bench.error = String(error?.stack ?? error)
  bench.done = true
  note(bench.error)
  console.log(`[bench-surfaces-error]${bench.error}`)
})
