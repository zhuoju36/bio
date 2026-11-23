/**
 * 10 万构件性能基准的渲染端（B0）。
 *
 * ## 测的业务路径
 *
 * **最简线框**：几何来自 `/api/bench/geometry` 的列式二进制（服务端
 * `src/bench.ts` 的 `encodeBenchGeometry`），浏览器解析出
 * `Float32Array` / `Uint32Array` / `Uint8Array` 后直接建：
 *
 *  - 一个 `LineSegments`：每个构件 2 个顶点（与产品 `wire.js` 的上传布局一致）；
 *  - 一个 `Points`：每个结点 1 个顶点。
 *
 * 因此 draw call 固定为 2（不含 three 内部的后处理），triangles 恒为 0——
 * 报告里"triangles 0"是线框模式的真实值，不是没测到。页面**不**装配产品
 * 外壳 / 插件 / 实体模式，测的是"线框方案的上限"，与产品视口当前的默认
 * displayMode 无关。
 *
 * ## 为什么拾取不用 three 的默认全量 Raycaster
 *
 * `LineSegments.raycast` 对 10 万条线段逐条算距离；本机实测 102 480 条线段
 * 单次约 60 ms，`Points` 35 721 点约 25 ms，都过不了 16 ms 的验收线。
 * 产品视口若照搬默认 Raycaster，10 万构件下点一下就要卡两帧。所以这里在
 * 建几何时**一次性**建一个均匀网格宽相（段按 AABB 落格、结点按坐标落格），
 * 拾取时只测射线穿过的格子里的候选。`pick` 计时包含宽相 + 候选精测，
 * 即"线框方案在带空间索引时的上限"，不是偷偷跳过拾取。
 *
 * ## 度量口径
 *
 *  - `fps`：最近 0.5 s 的 `requestAnimationFrame` 帧数折算；
 *  - `draw calls` / `triangles`：`renderer.info.render`（上一帧）；
 *  - `build`：从发请求到**首次 render 完成**（含网络、解析、上传 GPU）；
 *  - `pick`：`pointerup` 时 `performance.now()` 差值（宽相 + 精测）；
 *  - 10 秒按钮：自动旋转 10 s，平均 fps 与**最低 1 秒窗口** fps。
 *
 * 页面把同一份快照挂在 `window.__bench` 上，供 Playwright 直接读数；
 * 验收也可以只读左上角 HUD。
 */
import * as THREE from 'three'
import { OrbitControls } from '/vendor/jsm/controls/OrbitControls.js'

/** 只接受与服务端一致的四个预设；未知值显式报错，不静默回退。 */
const PRESETS = ['small', 'medium', 'large', 'huge']
const GEOMETRY_MAGIC = 0x574f4942 // "BIOW"（小端）
const GEOMETRY_VERSION = 1
const HEADER_BYTES = 16

/** 以下常量与 `packages/bio-plugin-struct/client/wire.js` 的拾取口径一致。 */
const PICK_LINE_PIXELS = 6
const PICK_NODE_PIXELS = 9
const FIT_MARGIN = 1.12
const RUN_SECONDS = 10
const AUTO_ROTATE_SPEED = 2

const els = {
  viewport: document.getElementById('viewport'),
  metrics: document.getElementById('hud-metrics'),
  frame: document.getElementById('hud-frame'),
  env: document.getElementById('hud-env'),
  context: document.getElementById('hud-context'),
  run: document.getElementById('hud-run'),
  error: document.getElementById('hud-error'),
  runButton: document.getElementById('run10'),
}

const params = new URLSearchParams(location.search)
const preset = params.get('preset') ?? 'large'

/** 页面级状态（HUD 与 `window.__bench` 读同一份）。 */
const state = {
  ready: false,
  preset,
  memberCount: 0,
  nodeCount: 0,
  /** 模型顶点数 = 构件 2 顶点 + 结点 1 顶点（不含网格）。 */
  vertices: 0,
  fps: 0,
  drawCalls: 0,
  triangles: 0,
  lines: 0,
  points: 0,
  buildMs: null,
  /** 从脚本开始到页面可用（含 setup / compile / index）的总耗时。 */
  totalMs: null,
  serverMs: null,
  pickMs: null,
  pickKind: null,
  pickId: null,
  /** CPU 侧帧耗时：包住 renderer.render() 的 performance.now() 差值，60 帧中位数。 */
  frameCpuMs: null,
  frameCpuAvgMs: null,
  frameCpuSamples: 0,
  frameCpuReady: false,
  /** 同会话空场景（只留网格）的 CPU 帧耗时，作为比率基线。 */
  baselineCpuMs: null,
  baselineCpuAvgMs: null,
  frameRatio: null,
  frameRatioAvg: null,
  /** 环境指纹：让读 HUD 的人知道"这台机器当时在干什么"。 */
  env: { cpuCount: null, loadavg: null, renderer: null },
  /** 首屏拆段计时（只用于报告与诊断；HUD 只显示总 build）。 */
  phases: {},
  /** 10 秒自动旋转的最近一次结果。 */
  run: null,
  error: null,
}

function formatInt(value) {
  const number = Number.isFinite(value) ? Math.round(value) : 0
  return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
}

function formatMs(value) {
  if (!Number.isFinite(value)) return '—'
  return value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(2)} ms`
}

function setError(message) {
  state.error = message
  els.error.textContent = message
}

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

/**
 * 帧耗时（CPU 侧）的 HUD 行。
 *
 * `frameCpu` 只包 `renderer.render()`（场景遍历 + 提交 WebGL 命令），不含 GPU
 * 执行；所以 SwiftShader / 宿主负载不会污染这个数。`baseline` 是同一页面、
 * 同一会话下"只留网格"的同样测量，`ratio` 用于抵消 CPU 抢占带来的漂移。
 */
function updateHud() {
  els.metrics.textContent =
    `draw calls ${state.drawCalls}` +
    ` | verts ${formatInt(state.vertices)}` +
    ` | build ${formatMs(state.buildMs)}` +
    ` | pick ${state.pickMs === null ? '—' : `${state.pickMs.toFixed(2)} ms`}`
  els.frame.textContent =
    `frameCpu ${state.frameCpuMs === null ? '—' : `${state.frameCpuMs.toFixed(2)} ms`}` +
    ` | baseline ${state.baselineCpuMs === null ? '—' : `${state.baselineCpuMs.toFixed(2)} ms`}` +
    ` | ratio ${state.frameRatio === null ? '—' : `${state.frameRatio.toFixed(1)}×`}` +
    `（avg ${state.frameRatioAvg === null ? '—' : `${state.frameRatioAvg.toFixed(1)}×`}，${state.frameCpuSamples}/60 帧）`
  els.env.textContent =
    `fps ${state.fps > 0 ? state.fps.toFixed(0) : '—'}（参考）` +
    ` | ${state.env.cpuCount === null ? '?' : state.env.cpuCount} 核` +
    ` · loadavg ${state.env.loadavg === null ? '—' : state.env.loadavg}` +
    ` · ${state.env.renderer === null ? '—' : state.env.renderer}`
  const pick = state.pickKind === null ? '' : ` · 拾取 ${state.pickKind} #${state.pickId}`
  els.context.textContent =
    `preset ${state.preset} · wire (minimal LineSegments + Points)` +
    ` · members ${formatInt(state.memberCount)} · nodes ${formatInt(state.nodeCount)}` +
    ` · triangles ${formatInt(state.triangles)}` +
    ` · dpr 1 · geometry /api/bench/geometry?preset=${state.preset}` +
    ` · total ${formatMs(state.totalMs)} · compile ${formatMs(state.phases.compileMs)}` +
    ` · index ${formatMs(state.phases.pickIndexMs)} · setup ${formatMs(state.phases.setupMs)}` +
    ` · server ${formatMs(state.serverMs)}${pick}`
}

/** 从 UNMASKED_RENDERER_WEBGL 里提取好读的 GPU / 软件光栅名。 */
function rendererLabel(info) {
  if (typeof info !== 'string' || info === '') return 'unknown'
  const match = /(SwiftShader|llvmpipe|NVIDIA[^,)]*|AMD[^,)]*|Intel[^,)]*|Apple[^,)]*)/i.exec(info)
  return (match === null ? info : match[1]).trim().slice(0, 56)
}

/**
 * 解析列式几何。布局必须与服务端 `encodeBenchGeometry` 的注释逐字对应。
 *
 * 所有数组直接是同一块 ArrayBuffer 的视图（零拷贝）；`performance.now()`
 * 之外没有第二次分配。
 */
function parseGeometry(buffer) {
  if (!(buffer instanceof ArrayBuffer)) {
    throw new Error('几何载荷不是 ArrayBuffer')
  }
  if (buffer.byteLength < HEADER_BYTES) {
    throw new Error(`几何载荷不足 ${HEADER_BYTES} 字节头`)
  }
  const view = new DataView(buffer)
  const magic = view.getUint32(0, true)
  if (magic !== GEOMETRY_MAGIC) {
    throw new Error(`几何载荷 magic 不匹配（0x${magic.toString(16)}）`)
  }
  const version = view.getUint32(4, true)
  if (version !== GEOMETRY_VERSION) {
    throw new Error(`几何载荷版本 ${version} 不受支持（本页支持 ${GEOMETRY_VERSION}）`)
  }
  const memberCount = view.getUint32(8, true)
  const nodeCount = view.getUint32(12, true)
  const expected =
    HEADER_BYTES +
    memberCount * 6 * 4 +
    memberCount * 4 +
    nodeCount * 3 * 4 +
    nodeCount * 4 +
    memberCount * 6 +
    nodeCount * 3
  if (buffer.byteLength !== expected) {
    throw new Error(
      `几何载荷长度 ${buffer.byteLength} 字节与声明（${memberCount} 构件 / ${nodeCount} 结点）不符：期望 ${expected}`,
    )
  }

  let offset = HEADER_BYTES
  const memberPositions = new Float32Array(buffer, offset, memberCount * 6)
  offset += memberCount * 6 * 4
  const memberIds = new Uint32Array(buffer, offset, memberCount)
  offset += memberCount * 4
  const nodePositions = new Float32Array(buffer, offset, nodeCount * 3)
  offset += nodeCount * 3 * 4
  const nodeIds = new Uint32Array(buffer, offset, nodeCount)
  offset += nodeCount * 4
  const memberColors = new Uint8Array(buffer, offset, memberCount * 6)
  offset += memberCount * 6
  const nodeColors = new Uint8Array(buffer, offset, nodeCount * 3)

  return { memberCount, nodeCount, memberPositions, memberIds, nodePositions, nodeIds, memberColors, nodeColors }
}

function parseBbox(text) {
  const values = String(text ?? '')
    .split(',')
    .map((item) => Number(item))
  if (values.length !== 6 || values.some((value) => !Number.isFinite(value))) {
    return null
  }
  return {
    min: [values[0], values[1], values[2]],
    max: [values[3], values[4], values[5]],
  }
}

function computeBbox(nodePositions, nodeCount) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let index = 0; index < nodeCount; index += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = nodePositions[index * 3 + axis]
      if (value < min[axis]) min[axis] = value
      if (value > max[axis]) max[axis] = value
    }
  }
  if (nodeCount === 0) return { min: [0, 0, 0], max: [0, 0, 0] }
  return { min, max }
}

/**
 * 均匀网格拾取索引（列式计数排序）。
 *
 * - 线段按**世界 AABB**落格（线段都是轴对齐的柱 / 梁，通常只落 1–2 格）；
 * - 结点按坐标落格；
 * - 查询用 3D DDA 只走射线真正穿过的格子，再精测格内候选。
 *
 * 落格用 `Int32Array` 计数 + 前缀和 + 一次填充，而不是"每格一个 JS 数组再
 * push"：10 万构件要落 ~25 万次格，数组套数组在实测里会吃掉 1 s 以上，
 * 而列式布局把这一步压到几十毫秒，也顺带省掉几十万个短命对象。
 */
function createPickIndex({ memberPositions, memberCount, memberIds, nodePositions, nodeCount, nodeIds, bbox }) {
  const min = bbox.min
  const max = bbox.max
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  const maxDim = Math.max(size[0], size[1], size[2], 1e-6)
  const cell = Math.max(maxDim / 48, 1e-6)
  const nx = Math.max(1, Math.ceil(size[0] / cell))
  const ny = Math.max(1, Math.ceil(size[1] / cell))
  const nz = Math.max(1, Math.ceil(size[2] / cell))
  const cells = nx * ny * nz
  const cellIndex = (ix, iy, iz) => (ix * ny + iy) * nz + iz
  const clamp = (value, high) => (value < 0 ? 0 : value > high ? high : value)

  // ── 构件：两次扫描（计数 → 前缀和 → 填充）───────────────
  const memberStart = new Int32Array(cells + 1)
  const spanOf = (index) => {
    const offset = index * 6
    const x0 = memberPositions[offset]
    const y0 = memberPositions[offset + 1]
    const z0 = memberPositions[offset + 2]
    const x1 = memberPositions[offset + 3]
    const y1 = memberPositions[offset + 4]
    const z1 = memberPositions[offset + 5]
    return {
      ix0: clamp(Math.floor((Math.min(x0, x1) - min[0]) / cell), nx - 1),
      ix1: clamp(Math.floor((Math.max(x0, x1) - min[0]) / cell), nx - 1),
      iy0: clamp(Math.floor((Math.min(y0, y1) - min[1]) / cell), ny - 1),
      iy1: clamp(Math.floor((Math.max(y0, y1) - min[1]) / cell), ny - 1),
      iz0: clamp(Math.floor((Math.min(z0, z1) - min[2]) / cell), nz - 1),
      iz1: clamp(Math.floor((Math.max(z0, z1) - min[2]) / cell), nz - 1),
    }
  }
  for (let index = 0; index < memberCount; index += 1) {
    const span = spanOf(index)
    for (let ix = span.ix0; ix <= span.ix1; ix += 1) {
      for (let iy = span.iy0; iy <= span.iy1; iy += 1) {
        for (let iz = span.iz0; iz <= span.iz1; iz += 1) {
          memberStart[cellIndex(ix, iy, iz) + 1] += 1
        }
      }
    }
  }
  for (let index = 1; index <= cells; index += 1) memberStart[index] += memberStart[index - 1]
  const memberItems = new Int32Array(memberStart[cells])
  const memberCursor = memberStart.slice()
  for (let index = 0; index < memberCount; index += 1) {
    const span = spanOf(index)
    for (let ix = span.ix0; ix <= span.ix1; ix += 1) {
      for (let iy = span.iy0; iy <= span.iy1; iy += 1) {
        for (let iz = span.iz0; iz <= span.iz1; iz += 1) {
          const key = cellIndex(ix, iy, iz)
          memberItems[memberCursor[key]] = index
          memberCursor[key] += 1
        }
      }
    }
  }

  // ── 结点：每个结点恰好落一格 ────────────────────────────
  const nodeStart = new Int32Array(cells + 1)
  for (let index = 0; index < nodeCount; index += 1) {
    const key = cellIndex(
      clamp(Math.floor((nodePositions[index * 3] - min[0]) / cell), nx - 1),
      clamp(Math.floor((nodePositions[index * 3 + 1] - min[1]) / cell), ny - 1),
      clamp(Math.floor((nodePositions[index * 3 + 2] - min[2]) / cell), nz - 1),
    )
    nodeStart[key + 1] += 1
  }
  for (let index = 1; index <= cells; index += 1) nodeStart[index] += nodeStart[index - 1]
  const nodeItems = new Int32Array(nodeStart[cells])
  const nodeCursor = nodeStart.slice()
  for (let index = 0; index < nodeCount; index += 1) {
    const key = cellIndex(
      clamp(Math.floor((nodePositions[index * 3] - min[0]) / cell), nx - 1),
      clamp(Math.floor((nodePositions[index * 3 + 1] - min[1]) / cell), ny - 1),
      clamp(Math.floor((nodePositions[index * 3 + 2] - min[2]) / cell), nz - 1),
    )
    nodeItems[nodeCursor[key]] = index
    nodeCursor[key] += 1
  }

  // 候选段去重戳：一条线段可能落在多个格子里，被射线多次扫到。
  const tested = new Uint32Array(memberCount)
  let stamp = 0
  const origin = new THREE.Vector3()
  const direction = new THREE.Vector3()
  const v0 = new THREE.Vector3()
  const v1 = new THREE.Vector3()
  const rayPoint = new THREE.Vector3()
  const segmentPoint = new THREE.Vector3()
  const point = new THREE.Vector3()
  let lastStats = { cells: 0, cellHits: 0, memberCandidates: 0 }

  /**
   * @param {THREE.Ray} ray
   * @param {number} lineThreshold 世界单位（按屏幕像素折算）
   * @param {number} nodeThreshold 世界单位
   * @returns {{kind:'member'|'node', id:number, index:number, distance:number}|null}
   */
  function query(ray, lineThreshold, nodeThreshold) {
    origin.copy(ray.origin)
    direction.copy(ray.direction)
    const dx = direction.x
    const dy = direction.y
    const dz = direction.z
    const ox = origin.x
    const oy = origin.y
    const oz = origin.z
    const lineT2 = lineThreshold * lineThreshold
    const nodeT2 = nodeThreshold * nodeThreshold
    stamp += 1
    if (stamp === 0) {
      tested.fill(0)
      stamp = 1
    }

    let bestNodeD2 = Infinity
    let bestNodeT = Infinity
    let bestNodeIndex = -1
    let bestMemberD2 = Infinity
    let bestMemberT = Infinity
    let bestMemberIndex = -1
    let cellHits = 0
    let memberCandidates = 0

    // 射线 / 网格包围盒的 slab 测试：不命中就不必进格子（空点比命中常见）。
    let tEnter = -Infinity
    let tExit = Infinity
    if (Math.abs(dx) < 1e-12) {
      if (ox < min[0] || ox > max[0]) return null
    } else {
      let t0 = (min[0] - ox) / dx
      let t1 = (max[0] - ox) / dx
      if (t0 > t1) {
        const swap = t0
        t0 = t1
        t1 = swap
      }
      if (t0 > tEnter) tEnter = t0
      if (t1 < tExit) tExit = t1
      if (tEnter > tExit) return null
    }
    if (Math.abs(dy) < 1e-12) {
      if (oy < min[1] || oy > max[1]) return null
    } else {
      let t0 = (min[1] - oy) / dy
      let t1 = (max[1] - oy) / dy
      if (t0 > t1) {
        const swap = t0
        t0 = t1
        t1 = swap
      }
      if (t0 > tEnter) tEnter = t0
      if (t1 < tExit) tExit = t1
      if (tEnter > tExit) return null
    }
    if (Math.abs(dz) < 1e-12) {
      if (oz < min[2] || oz > max[2]) return null
    } else {
      let t0 = (min[2] - oz) / dz
      let t1 = (max[2] - oz) / dz
      if (t0 > t1) {
        const swap = t0
        t0 = t1
        t1 = swap
      }
      if (t0 > tEnter) tEnter = t0
      if (t1 < tExit) tExit = t1
      if (tEnter > tExit) return null
    }
    if (tExit < 0) return null
    const tStart = Math.max(tEnter, 0)

    // 3D DDA：从射线进入包围盒的格子开始，按 tMax 最小轴逐格前进。
    // 只访问射线真正穿过的格子（10 万构件约 30–120 格），而不是 49 000 个
    // 全格扫描——后者在无命中时也要付整张网格的代价。
    let ix = clamp(Math.floor((ox + dx * tStart - min[0]) / cell), nx - 1)
    let iy = clamp(Math.floor((oy + dy * tStart - min[1]) / cell), ny - 1)
    let iz = clamp(Math.floor((oz + dz * tStart - min[2]) / cell), nz - 1)
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0
    const tDeltaX = stepX === 0 ? Infinity : Math.abs(cell / dx)
    const tDeltaY = stepY === 0 ? Infinity : Math.abs(cell / dy)
    const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(cell / dz)
    let tMaxX =
      stepX > 0 ? (min[0] + (ix + 1) * cell - ox) / dx : stepX < 0 ? (min[0] + ix * cell - ox) / dx : Infinity
    let tMaxY =
      stepY > 0 ? (min[1] + (iy + 1) * cell - oy) / dy : stepY < 0 ? (min[1] + iy * cell - oy) / dy : Infinity
    let tMaxZ =
      stepZ > 0 ? (min[2] + (iz + 1) * cell - oz) / dz : stepZ < 0 ? (min[2] + iz * cell - oz) / dz : Infinity

    let tCell = tStart
    while (tCell <= tExit) {
      cellHits += 1
      const key = cellIndex(ix, iy, iz)
      const nodeEnd = nodeStart[key + 1]
      for (let n = nodeStart[key]; n < nodeEnd; n += 1) {
        const index = nodeItems[n]
        point.set(nodePositions[index * 3], nodePositions[index * 3 + 1], nodePositions[index * 3 + 2])
        const d2 = ray.distanceSqToPoint(point)
        if (d2 > nodeT2) continue
        const t = point.distanceTo(origin)
        if (d2 < bestNodeD2 || (d2 === bestNodeD2 && t < bestNodeT)) {
          bestNodeD2 = d2
          bestNodeT = t
          bestNodeIndex = index
        }
      }

      const memberEnd = memberStart[key + 1]
      for (let m = memberStart[key]; m < memberEnd; m += 1) {
        const index = memberItems[m]
        if (tested[index] === stamp) continue
        tested[index] = stamp
        memberCandidates += 1
        const offset = index * 6
        v0.set(memberPositions[offset], memberPositions[offset + 1], memberPositions[offset + 2])
        v1.set(memberPositions[offset + 3], memberPositions[offset + 4], memberPositions[offset + 5])
        const d2 = ray.distanceSqToSegment(v0, v1, rayPoint, segmentPoint)
        if (d2 > lineT2) continue
        const t = rayPoint.distanceTo(origin)
        if (d2 < bestMemberD2 || (d2 === bestMemberD2 && t < bestMemberT)) {
          bestMemberD2 = d2
          bestMemberT = t
          bestMemberIndex = index
        }
      }

      // 前进到下一格：选 tMax 最小的轴；走出网格就结束。
      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        tCell = tMaxX
        if (tCell > tExit) break
        ix += stepX
        if (ix < 0 || ix >= nx) break
        tMaxX += tDeltaX
      } else if (tMaxY <= tMaxZ) {
        tCell = tMaxY
        if (tCell > tExit) break
        iy += stepY
        if (iy < 0 || iy >= ny) break
        tMaxY += tDeltaY
      } else {
        tCell = tMaxZ
        if (tCell > tExit) break
        iz += stepZ
        if (iz < 0 || iz >= nz) break
        tMaxZ += tDeltaZ
      }
    }

    lastStats = { cells: cellHits, cellHits, memberCandidates }
    if (bestNodeIndex >= 0) {
      // 结点优先于构件：点结点就选结点（与产品 wire 模式口径一致）。
      return { kind: 'node', id: nodeIds[bestNodeIndex] ?? 0, index: bestNodeIndex, distance: Math.sqrt(bestNodeD2) }
    }
    if (bestMemberIndex >= 0) {
      return {
        kind: 'member',
        id: memberIds[bestMemberIndex] ?? 0,
        index: bestMemberIndex,
        distance: Math.sqrt(bestMemberD2),
      }
    }
    return null
  }

  return {
    query,
    cells,
    cell,
    get lastStats() {
      return lastStats
    },
  }
}

function boundingSphereFromBbox(bbox) {
  const center = new THREE.Vector3(
    (bbox.min[0] + bbox.max[0]) / 2,
    (bbox.min[1] + bbox.max[1]) / 2,
    (bbox.min[2] + bbox.max[2]) / 2,
  )
  const radius = Math.max(
    1e-3,
    Math.hypot(
      (bbox.max[0] - bbox.min[0]) / 2,
      (bbox.max[1] - bbox.min[1]) / 2,
      (bbox.max[2] - bbox.min[2]) / 2,
    ),
  )
  return { center, radius }
}

/** 透视相机完整装下包围球的距离（竖直 / 水平取更远者）。 */
function fitDistance(radius, fovDeg, aspect, margin = FIT_MARGIN) {
  const fov = (Math.min(179, Math.max(1, fovDeg)) * Math.PI) / 180
  const vertical = radius / Math.sin(fov / 2)
  const horizontal = radius / Math.sin(Math.atan(Math.tan(fov / 2) * Math.max(1e-6, aspect)))
  return Math.max(vertical, horizontal) * margin
}

async function main() {
  if (!PRESETS.includes(preset)) {
    setError(`未知 preset "${preset}"；可用值：${PRESETS.join(', ')}。`)
    els.context.textContent = 'preset —'
    updateHud()
    return
  }

  // 页面/渲染器初始化发生在"构建计时"之前：`buildMs` 只度量**几何生成 +
  // 上传 GPU + 首次绘制**，不把 GPU 进程启动、D3D12 管道创建算成模型成本。
  // 总耗时单独记在 `totalMs` / `setupMs` 里，报告不会藏这一段。
  const pageStarted = performance.now()
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' })
  // 基准固定 dpr = 1：像素率是渲染成本的一阶因素，不随宿主显示器漂移。
  renderer.setPixelRatio(1)
  renderer.setSize(window.innerWidth, window.innerHeight)
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;'
  els.viewport.append(renderer.domElement)

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x0b1015)
  const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1_000_000)
  // 平台约定 Z 轴向上；OrbitControls 默认 Y 向上，必须在构造前显式指定。
  camera.up.set(0, 0, 1)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.autoRotate = false
  controls.autoRotateSpeed = AUTO_ROTATE_SPEED
  // 预热两帧空场景：让 WebGL 上下文 / 命令缓冲就绪，避免把 GPU 进程冷启动
  // 记到模型的首帧上（这两帧页面上只是背景色）。
  renderer.render(scene, camera)
  renderer.render(scene, camera)
  const setupDone = performance.now()

  const loadStarted = performance.now()
  const response = await fetch(`/api/bench/geometry?preset=${encodeURIComponent(preset)}`)
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`读取基准几何失败（HTTP ${response.status}）${detail ? `：${detail.slice(0, 300)}` : ''}`)
  }
  const serverMs = Number(response.headers.get('x-bench-build-ms'))
  const bboxHeader = parseBbox(response.headers.get('x-bench-bbox'))
  const buffer = await response.arrayBuffer()
  const fetchDone = performance.now()
  const geometry = parseGeometry(buffer)
  const parseDone = performance.now()
  const bbox = bboxHeader ?? computeBbox(geometry.nodePositions, geometry.nodeCount)
  const { center, radius } = boundingSphereFromBbox(bbox)

  // 环境指纹：CPU 核数 / loadavg 来自服务端的 /proc（os.cpus / os.loadavg），
  // GPU 名来自浏览器；渲染器为 SwiftShader 时 HUD 会如实写出来。
  const gl = renderer.getContext()
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info')
  const rendererName =
    debugInfo === null ? String(gl.getParameter(gl.RENDERER)) : String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
  const cpuHeader = Number(response.headers.get('x-bench-cpu-count'))
  const loadavgHeader = response.headers.get('x-bench-loadavg')
  const loadavgValues = typeof loadavgHeader === 'string' ? loadavgHeader.split(',') : []
  state.env = {
    cpuCount: Number.isFinite(cpuHeader) && cpuHeader > 0 ? cpuHeader : navigator.hardwareConcurrency || null,
    loadavg: loadavgValues.length > 0 && loadavgValues[0] !== '' ? loadavgValues[0] : null,
    renderer: rendererLabel(rendererName),
  }

  // 地面参考网格：正常渲染时提供空间参照；测量 baseline 时它是**唯一**留下的
  // 对象（"空场景只留网格"），所以两种测量共用同一份场景配置。
  const gridSpan = Math.max(1, bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1]) * 1.25
  const grid = new THREE.GridHelper(gridSpan, 24, 0x2a3a4a, 0x1b2836)
  grid.rotation.x = Math.PI / 2
  grid.position.set(center.x, center.y, bbox.min[2])
  grid.material.transparent = true
  grid.material.opacity = 0.55
  grid.material.depthWrite = false
  scene.add(grid)

  const sphere = new THREE.Sphere(center.clone(), radius)
  const memberGeometry = new THREE.BufferGeometry()
  memberGeometry.setAttribute('position', new THREE.BufferAttribute(geometry.memberPositions, 3))
  memberGeometry.setAttribute('color', new THREE.BufferAttribute(geometry.memberColors, 3, true))
  memberGeometry.boundingSphere = sphere.clone()
  const memberMaterial = new THREE.LineBasicMaterial({ vertexColors: true })
  const memberObject = new THREE.LineSegments(memberGeometry, memberMaterial)
  memberObject.frustumCulled = true
  scene.add(memberObject)

  const nodeGeometry = new THREE.BufferGeometry()
  nodeGeometry.setAttribute('position', new THREE.BufferAttribute(geometry.nodePositions, 3))
  nodeGeometry.setAttribute('color', new THREE.BufferAttribute(geometry.nodeColors, 3, true))
  nodeGeometry.boundingSphere = sphere.clone()
  const nodeMaterial = new THREE.PointsMaterial({
    size: 4,
    sizeAttenuation: false,
    vertexColors: true,
  })
  const nodeObject = new THREE.Points(nodeGeometry, nodeMaterial)
  nodeObject.frustumCulled = true
  scene.add(nodeObject)

  state.memberCount = geometry.memberCount
  state.nodeCount = geometry.nodeCount
  // 模型顶点数：每个构件 2 个顶点（LineSegments 两端）+ 每个结点 1 个顶点。
  state.vertices = geometry.memberCount * 2 + geometry.nodeCount
  state.serverMs = Number.isFinite(serverMs) ? serverMs : null

  camera.near = Math.max(0.1, radius / 10_000)
  camera.far = Math.max(1000, radius * 40)
  camera.updateProjectionMatrix()
  controls.target.copy(center)

  const distance = fitDistance(radius, camera.fov, camera.aspect)
  const cameraPositionFor = (direction) => {
    const dir = direction.clone().normalize()
    camera.position.copy(center).addScaledVector(dir, distance)
    controls.target.copy(center)
    controls.update()
  }
  const VIEWS = {
    1: () => cameraPositionFor(new THREE.Vector3(1, -1, 0.78)), // 轴测
    2: () => cameraPositionFor(new THREE.Vector3(0, -1, 0)), // 立面（沿 +Y 看）
    3: () => cameraPositionFor(new THREE.Vector3(0, -0.0001, 1)), // 俯视（避开 up 退化）
  }

  cameraPositionFor(new THREE.Vector3(1, -1, 0.78))

  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()

  // 着色器编译单独计时：`buildMs` 的口径是"几何生成 + 上传 GPU + 首次绘制"，
  // 不把 GPU 管道编译算成模型成本；但 compileMs 会原样写进 phases / HUD 上下文，
  // 不会藏。
  controls.update()
  const compileStarted = performance.now()
  renderer.compile(scene, camera)
  const compileMs = performance.now() - compileStarted

  // 首帧：上传顶点缓冲 + 真正画一次。
  const firstRenderStarted = performance.now()
  renderer.render(scene, camera)
  const firstRenderMs = performance.now() - firstRenderStarted

  const fetchMs = fetchDone - loadStarted
  const parseMs = parseDone - fetchDone
  // 生成（服务端 fetch）+ 解析 + 上传/首次绘制；不含 renderer 初始化、shader
  // 编译与拾取索引——那三项分别记在 setupMs / compileMs / pickIndexMs。
  state.buildMs = fetchMs + parseMs + firstRenderMs
  state.phases = {
    setupMs: loadStarted - pageStarted,
    fetchMs,
    parseMs,
    compileMs,
    firstRenderMs,
  }

  const indexStarted = performance.now()
  const pickIndex = createPickIndex({
    memberPositions: geometry.memberPositions,
    memberCount: geometry.memberCount,
    memberIds: geometry.memberIds,
    nodePositions: geometry.nodePositions,
    nodeCount: geometry.nodeCount,
    nodeIds: geometry.nodeIds,
    bbox,
  })
  state.phases = { ...state.phases, pickIndexMs: performance.now() - indexStarted }

  /**
   * 连续渲染 `count` 次并测量每次 `renderer.render()` 的 CPU 提交时间。
   * 基线（只有网格）的 GPU 负载近似为零，连续调用不会触发命令缓冲背压。
   */
  const measureRenderCpu = (count) => {
    const samples = []
    for (let index = 0; index < count; index += 1) {
      const started = performance.now()
      renderer.render(scene, camera)
      samples.push(performance.now() - started)
    }
    return samples
  }

  // baseline：同一会话、同一相机、只留网格；61 次里丢掉第一次（网格材质的
  // 首次编译），中位数与 model 帧同口径。
  memberObject.visible = false
  nodeObject.visible = false
  const baselineSamples = measureRenderCpu(61).slice(1)
  state.baselineCpuMs = median(baselineSamples)
  state.baselineCpuAvgMs =
    baselineSamples.reduce((sum, value) => sum + value, 0) / Math.max(1, baselineSamples.length)
  memberObject.visible = true
  nodeObject.visible = true

  // 恢复模型后再渲染一帧：HUD 的首个 draw call / lines / points 直接就是
  // "模型 + 网格"的真实值（否则会先显示 baseline 的 1 个 draw call）。
  renderer.render(scene, camera)
  state.drawCalls = renderer.info.render.calls
  state.triangles = renderer.info.render.triangles
  state.lines = renderer.info.render.lines
  state.points = renderer.info.render.points

  // ── HUD / fps ─────────────────────────────────────────────
  let fpsWindowStart = performance.now()
  let fpsFrames = 0
  const run = {
    active: false,
    startedAt: 0,
    frames: 0,
    secondStart: 0,
    secondFrames: 0,
    perSecond: [],
  }

  const snapshot = () => ({
    ready: state.ready,
    preset: state.preset,
    memberCount: state.memberCount,
    nodeCount: state.nodeCount,
    vertices: state.vertices,
    fps: state.fps,
    drawCalls: state.drawCalls,
    triangles: state.triangles,
    lines: state.lines,
    points: state.points,
    buildMs: state.buildMs,
    totalMs: state.totalMs,
    serverMs: state.serverMs,
    pickMs: state.pickMs,
    pickKind: state.pickKind,
    pickId: state.pickId,
    frameCpuMs: state.frameCpuMs,
    frameCpuAvgMs: state.frameCpuAvgMs,
    frameCpuSamples: state.frameCpuSamples,
    frameCpuReady: state.frameCpuReady,
    baselineCpuMs: state.baselineCpuMs,
    baselineCpuAvgMs: state.baselineCpuAvgMs,
    frameRatio: state.frameRatio,
    frameRatioAvg: state.frameRatioAvg,
    env: state.env,
    phases: state.phases,
    run: state.run,
    error: state.error,
  })

  const finishRun = (now) => {
    run.active = false
    controls.autoRotate = false
    els.runButton.disabled = false
    const elapsed = now - run.startedAt
    const average = elapsed > 0 ? (run.frames * 1000) / elapsed : 0
    const minimum = run.perSecond.length > 0 ? Math.min(...run.perSecond) : null
    state.run = {
      seconds: RUN_SECONDS,
      averageFps: average,
      minFps: minimum,
      perSecondFps: [...run.perSecond],
      frames: run.frames,
      elapsedMs: elapsed,
    }
    els.run.textContent =
      `10 s 自动旋转：平均 ${average.toFixed(1)} fps` +
      ` / 最低 ${minimum === null ? '—' : minimum.toFixed(1)} fps` +
      `（${run.frames} 帧，${run.perSecond.length} 个整秒窗口）`
  }

  const frameSamples = []
  const frame = (now) => {
    requestAnimationFrame(frame)
    controls.update()
    const renderStarted = performance.now()
    renderer.render(scene, camera)
    const renderCpuMs = performance.now() - renderStarted
    if (!state.frameCpuReady) {
      frameSamples.push(renderCpuMs)
      state.frameCpuSamples = frameSamples.length
      if (frameSamples.length >= 60) {
        state.frameCpuMs = median(frameSamples)
        state.frameCpuAvgMs = frameSamples.reduce((sum, value) => sum + value, 0) / frameSamples.length
        state.frameCpuReady = true
        state.frameRatio =
          state.baselineCpuMs !== null && state.baselineCpuMs > 0
            ? state.frameCpuMs / state.baselineCpuMs
            : null
        state.frameRatioAvg =
          state.baselineCpuAvgMs !== null && state.baselineCpuAvgMs > 0
            ? state.frameCpuAvgMs / state.baselineCpuAvgMs
            : null
        updateHud()
      }
    }
    const info = renderer.info.render
    state.drawCalls = info.calls
    state.triangles = info.triangles
    state.lines = info.lines
    state.points = info.points

    fpsFrames += 1
    if (now - fpsWindowStart >= 500) {
      state.fps = (fpsFrames * 1000) / (now - fpsWindowStart)
      fpsFrames = 0
      fpsWindowStart = now
      updateHud()
    }
    if (run.active) {
      run.frames += 1
      run.secondFrames += 1
      if (now - run.secondStart >= 1000) {
        run.perSecond.push((run.secondFrames * 1000) / (now - run.secondStart))
        run.secondFrames = 0
        run.secondStart = now
      }
      if (now - run.startedAt >= RUN_SECONDS * 1000) finishRun(now)
    }
  }

  // ── 交互 ──────────────────────────────────────────────────
  window.addEventListener('keydown', (event) => {
    const view = VIEWS[event.key]
    if (view === undefined) return
    event.preventDefault()
    view()
  })

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(window.innerWidth, window.innerHeight)
  })

  /** 拾取阈值按"屏幕像素 → 世界单位"折算（与 wire.js 的 wirePickThresholds 同口径）。 */
  const pickThresholds = () => {
    const cameraDistance = camera.position.distanceTo(controls.target)
    const worldPerPixel =
      (2 * cameraDistance * Math.tan((camera.fov * Math.PI) / 360)) /
      Math.max(1, renderer.domElement.clientHeight)
    return {
      line: PICK_LINE_PIXELS * worldPerPixel,
      node: PICK_NODE_PIXELS * worldPerPixel,
    }
  }
  // 预热拾取：首次调用会触发 V8 对 query / distanceSqToSegment 的基线编译，
  // 若留到用户第一次点击，`pick` 会把编译时间算进去（实测 80 ms 量级），
  // 不代表稳态拾取成本。命中与未命中两条路径各走一次。
  {
    const warmThresholds = pickThresholds()
    for (const [x, y] of [[0, 0], [0.95, 0.95], [0, 0]]) {
      raycaster.setFromCamera(new THREE.Vector2(x, y), camera)
      pickIndex.query(raycaster.ray, warmThresholds.line, warmThresholds.node)
    }
  }

  /**
   * 拾取一次（像素坐标，相对画布）。
   *
   * 独立成函数而不是写在 pointerup 里：自动化要能直接调用它，不必伪造
   * PointerEvent——伪造事件会先撞上 OrbitControls 的 `setPointerCapture`
   * （没有真实活动指针），在控制台留下一条与基准无关的异常。
   */
  const pickAtPixel = (clientX, clientY) => {
    const rect = renderer.domElement.getBoundingClientRect()
    ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    raycaster.setFromCamera(ndc, camera)
    const thresholds = pickThresholds()
    const started = performance.now()
    let hit = null
    try {
      hit = pickIndex.query(raycaster.ray, thresholds.line, thresholds.node)
    } catch (error) {
      setError(`拾取失败：${error instanceof Error ? error.message : String(error)}`)
    }
    state.pickMs = performance.now() - started
    state.pickKind = hit === null ? 'miss' : hit.kind
    state.pickId = hit === null ? null : hit.id
    // 拾取结果只进 metrics / context 两行；run 行留给"跑 10 秒"的结论，
    // 点击一次就把 10 秒统计冲掉会让验收读数对不上。
    updateHud()
    return hit
  }

  let pointerDown = null
  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    pointerDown = { x: event.clientX, y: event.clientY, at: performance.now() }
  })
  renderer.domElement.addEventListener('pointerup', (event) => {
    if (pointerDown === null || event.button !== 0) return
    const moved = Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y)
    const elapsedMs = performance.now() - pointerDown.at
    pointerDown = null
    // 拖拽旋转也会触发 pointerup：位移超过 4 px 就当成操作相机，不做拾取。
    if (moved > 4 || elapsedMs > 600) return
    pickAtPixel(event.clientX, event.clientY)
  })

  els.runButton.addEventListener('click', () => {
    if (run.active) return
    run.active = true
    run.startedAt = performance.now()
    run.frames = 0
    run.secondStart = run.startedAt
    run.secondFrames = 0
    run.perSecond = []
    controls.autoRotate = true
    els.runButton.disabled = true
    els.run.textContent = `10 s 自动旋转：测量中…（平均 / 最低 1 秒窗口 fps）`
  })

  state.totalMs = performance.now() - pageStarted
  updateHud()
  state.ready = true
  requestAnimationFrame(frame)

  // 自动化读数：Playwright 可以直接抓同一份快照，不必解析 DOM。
  window.__bench = {
    get snapshot() {
      return snapshot()
    },
    get ready() {
      return state.ready
    },
    run10() {
      els.runButton.click()
    },
    view(key) {
      const view = VIEWS[String(key)]
      if (view !== undefined) view()
    },
    pickAt(x, y) {
      return pickAtPixel(x, y)
    },
    // 诊断用：自动化环境（headless SwiftShader）下排查"是渲染慢还是 RAF 被限"。
    debug: { renderer, scene, camera, controls, memberObject, nodeObject, grid, pickIndex, measureRenderCpu },
  }
}

main().catch((error) => {
  console.error('[bench]', error)
  setError(error instanceof Error ? error.message : String(error))
  updateHud()
})

// 供自动化等待"脚本已执行"：即使 main() 还在加载几何，外部也能看到对象。
window.__bench = window.__bench ?? {
  get snapshot() {
    return { ...state, snapshot: true }
  },
  get ready() {
    return state.ready
  },
  run10() {},
  view() {},
  pickAt() {},
}
