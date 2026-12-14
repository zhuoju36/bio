/**
 * 多边形网格 M3 拓扑编辑算子（ADR-0069 M3）：
 *  - `polyMeshSplitFacePatch`：按两顶点或切割平面剖分指定面（共享边插点无 T-junction）；
 *  - `polyMeshKnifeCutPatch`：按切割平面切分全网或指定面集；
 *  - `polyMeshLoopCutPatch`：沿四边环带按比例做 Loop Cut（边界/非四边端自动防 T-junction）；
 *  - `polyMeshCollapseEdgePatch`：带 Link Condition 与重面/退化检查的边坍缩。
 */

import {
  add3,
  buildHalfEdgeMap,
  buildPolyPatchFromState,
  dot3,
  extractPolyMeshState,
  faceNewellNormal,
  normalize3,
  sub3,
} from './geo-mesh-poly-edit.js'

function fail(message, code = 'mesh-poly-m3-invalid') {
  return { ok: false, message, code }
}

function edgeKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function lerp3(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ]
}

/** 按指定面内一对不相邻顶点切分该多边形面。 */
function splitFaceByVerticesState(state, faceIndex, va, vb) {
  if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= state.faces.length) {
    return fail(`面索引 ${faceIndex} 越界。`)
  }
  const face = state.faces[faceIndex]
  const posA = face.indexOf(va)
  const posB = face.indexOf(vb)
  if (posA < 0 || posB < 0) return fail('顶点索引不属于指定面。')
  const n = face.length
  if (posA === posB || (posA + 1) % n === posB || (posB + 1) % n === posA) {
    return fail('split_face 需要同一个多边形内两个不相邻的顶点。')
  }
  const [i0, i1] = posA < posB ? [posA, posB] : [posB, posA]
  const f1 = face.slice(i0, i1 + 1)
  const f2 = [...face.slice(i1), ...face.slice(0, i0 + 1)]
  const nextFaces = []
  const nextCn = state.faceCornerNormals !== null ? [] : null
  for (let f = 0; f < state.faces.length; f += 1) {
    if (f === faceIndex) {
      nextFaces.push(f1, f2)
      if (nextCn !== null) {
        const cn = state.faceCornerNormals[f]
        nextCn.push(cn.slice(i0, i1 + 1), [...cn.slice(i1), ...cn.slice(0, i0 + 1)])
      }
      continue
    }
    nextFaces.push([...state.faces[f]])
    if (nextCn !== null) nextCn.push(state.faceCornerNormals[f])
  }
  return buildPolyPatchFromState(state.positions, nextFaces, nextCn)
}

/** M3 算子 1/2：按切割平面剖分单个或指定/全部面（共享边同步插点防 T-junction）。 */
export function polyMeshKnifeCutPatch(object, options = {}) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const origin = options.planeOrigin
  const normal = options.planeNormal
  if (!Array.isArray(origin) || origin.length < 3 || !origin.slice(0, 3).every(Number.isFinite)) {
    return fail('缺少有效的切割平面原点 planeOrigin。')
  }
  const unitN = Array.isArray(normal) && normal.length >= 3 ? normalize3(normal) : null
  if (unitN === null) return fail('切割平面法向 planeNormal 无效或长度为 0。')

  let scope = null
  if (options.faces !== undefined) {
    if (!Array.isArray(options.faces) || options.faces.length === 0) {
      return fail('faces 不能为空。')
    }
    scope = new Set()
    for (const f of options.faces) {
      if (!Number.isInteger(f) || f < 0 || f >= state.faces.length) {
        return fail(`面索引 ${f} 越界。`)
      }
      scope.add(f)
    }
  } else {
    scope = new Set(state.faces.map((_, idx) => idx))
  }

  const EPS = 1e-8
  const positions = state.positions.map((p) => [...p])
  const dist = positions.map((p) => {
    const d = dot3(sub3(p, origin), unitN)
    return Math.abs(d) <= EPS ? 0 : d
  })
  const edgeSplitMid = new Map()

  for (const f of scope) {
    const face = state.faces[f]
    for (let i = 0; i < face.length; i += 1) {
      const u = face[i]
      const v = face[(i + 1) % face.length]
      const du = dist[u]
      const dv = dist[v]
      if ((du > 0 && dv < 0) || (du < 0 && dv > 0)) {
        const key = edgeKey(u, v)
        if (!edgeSplitMid.has(key)) {
          const t = du / (du - dv)
          const idx = positions.length
          positions.push(lerp3(positions[u], positions[v], t))
          dist.push(0)
          edgeSplitMid.set(key, idx)
        }
      }
    }
  }

  const nextFaces = []
  const nextCn = state.faceCornerNormals !== null ? [] : null
  let splitCount = 0
  for (let f = 0; f < state.faces.length; f += 1) {
    const face = state.faces[f]
    const aug = []
    const augCn = []
    for (let i = 0; i < face.length; i += 1) {
      const u = face[i]
      const v = face[(i + 1) % face.length]
      aug.push(u)
      if (nextCn !== null) augCn.push(state.faceCornerNormals[f][i])
      const mid = edgeSplitMid.get(edgeKey(u, v))
      if (mid !== undefined) {
        aug.push(mid)
        if (nextCn !== null) {
          const nu = state.faceCornerNormals[f][i]
          const nv = state.faceCornerNormals[f][(i + 1) % face.length]
          augCn.push(normalize3(add3(nu, nv)) ?? nu)
        }
      }
    }
    if (!scope.has(f)) {
      nextFaces.push(aug)
      if (nextCn !== null) nextCn.push(augCn)
      continue
    }
    const hasPos = aug.some((v) => dist[v] > 0)
    const hasNeg = aug.some((v) => dist[v] < 0)
    if (!hasPos || !hasNeg) {
      nextFaces.push(aug)
      if (nextCn !== null) nextCn.push(augCn)
      continue
    }
    const zeros = []
    for (let i = 0; i < aug.length; i += 1) {
      if (dist[aug[i]] === 0) zeros.push(i)
    }
    if (zeros.length !== 2) {
      return fail(`面 ${f} 与切割平面存在 ${zeros.length} 个交点，不支持非简单自交切分。`)
    }
    const [i0, i1] = zeros
    const k = aug.length
    if ((i0 + 1) % k === i1 || (i1 + 1) % k === i0) {
      return fail(`面 ${f} 交点相邻，无法形成有效二分多边形。`)
    }
    const r1 = aug.slice(i0, i1 + 1)
    const r2 = [...aug.slice(i1), ...aug.slice(0, i0 + 1)]
    nextFaces.push(r1, r2)
    splitCount += 1
    if (nextCn !== null) {
      nextCn.push(augCn.slice(i0, i1 + 1), [...augCn.slice(i1), ...augCn.slice(0, i0 + 1)])
    }
  }

  if (splitCount === 0) return fail('切割平面未穿过任何目标面，未发生剖分。')
  const built = buildPolyPatchFromState(positions, nextFaces, nextCn)
  if (built.ok && built.stats.topology.nonManifoldEdges > 0) {
    return fail('切分结果出现非流形边，已拒绝。')
  }
  return built
}

/** M3 算子 1：按顶点对或切割平面切分单个多边形面。 */
export function polyMeshSplitFacePatch(object, options = {}) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const faceIndex = options.faceIndex
  if (Array.isArray(options.vertices) && options.vertices.length === 2) {
    return splitFaceByVerticesState(state, faceIndex, options.vertices[0], options.vertices[1])
  }
  if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= state.faces.length) {
    return fail(`面索引 ${faceIndex} 越界。`)
  }
  return polyMeshKnifeCutPatch(object, { ...options, faces: [faceIndex] })
}

function oppositeQuadEdge(face, left0, right0) {
  if (face.length !== 4) return null
  for (let i = 0; i < 4; i += 1) {
    const a = face[i]
    const b = face[(i + 1) % 4]
    const c = face[(i + 2) % 4]
    const d = face[(i + 3) % 4]
    if (a === left0 && b === right0) return [d, c]
    if (b === left0 && a === right0) return [c, d]
  }
  return null
}

/** M3 算子 3：四边面环带 Loop Cut（边界与非四边端自动插点防 T-junction）。 */
export function polyMeshLoopCutPatch(object, options = {}) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const edge = options.edge
  const factor = options.factor === undefined ? 0.5 : Number(options.factor)
  if (!Number.isFinite(factor) || factor <= 1e-6 || factor >= 1 - 1e-6) {
    return fail('loop_cut 的切分比例 factor 必须严格位于 (0, 1) 之间。')
  }
  if (!Array.isArray(edge) || edge.length !== 2) return fail('loop_cut 需要 edge: [u, v]。')
  const [u0, v0] = edge
  const he = buildHalfEdgeMap(state.faces)
  const startKey = edgeKey(u0, v0)
  const startRefs = he.edgeMap.get(startKey)
  if (!startRefs || startRefs.length === 0) return fail(`边 (${u0}, ${v0}) 不存在。`)
  if (startRefs.length > 2) return fail('起始边为非流形边，拒绝 Loop Cut。')
  const startQuads = startRefs.map((r) => r.face).filter((f) => state.faces[f].length === 4)
  if (startQuads.length === 0) return fail('起始边未邻接四边面（quad），无法执行 Loop Cut。')

  const visited = new Set()
  const walk = (firstFace, initL, initR) => {
    const steps = []
    let cur = firstFace
    let left = initL
    let right = initR
    let closed = false
    while (cur !== undefined && !visited.has(cur)) {
      const opp = oppositeQuadEdge(state.faces[cur], left, right)
      if (opp === null) break
      visited.add(cur)
      const [nl, nr] = opp
      steps.push({ face: cur, left0: left, right0: right, left1: nl, right1: nr })
      const nk = edgeKey(nl, nr)
      if (nk === startKey) {
        closed = true
        break
      }
      const refs = he.edgeMap.get(nk) ?? []
      if (refs.length > 2) return { error: 'Loop Cut 途中遇到非流形边，已拒绝。' }
      const next = refs.map((r) => r.face).find((f) => f !== cur)
      if (next === undefined || state.faces[next].length !== 4) break
      cur = next
      left = nl
      right = nr
    }
    return { steps, closed }
  }

  const fwd = walk(startQuads[0], u0, v0)
  if (fwd.error) return fail(fwd.error)
  let bwd = { steps: [] }
  if (!fwd.closed) {
    const otherQuad = startQuads.find((f) => f !== startQuads[0])
    if (otherQuad !== undefined) {
      bwd = walk(otherQuad, v0, u0)
      if (bwd.error) return fail(bwd.error)
    }
  }

  const positions = state.positions.map((p) => [...p])
  const splitMid = new Map()
  const quadSplits = new Map()
  const midFor = (a, b, t) => {
    const k = edgeKey(a, b)
    if (splitMid.has(k)) return splitMid.get(k)
    const idx = positions.length
    positions.push(lerp3(positions[a], positions[b], t))
    splitMid.set(k, idx)
    return idx
  }

  for (const [steps, t] of [[fwd.steps, factor], [bwd.steps, 1 - factor]]) {
    for (const s of steps) {
      const m0 = midFor(s.left0, s.right0, t)
      const m1 = midFor(s.left1, s.right1, t)
      const face = state.faces[s.face]
      const fwdWind =
        face.some((_, i) => face[i] === s.left0 && face[(i + 1) % 4] === s.right0)
      const pair = fwdWind
        ? [
            [s.left0, m0, m1, s.left1],
            [m0, s.right0, s.right1, m1],
          ]
        : [
            [s.left1, m1, m0, s.left0],
            [m1, s.right1, s.right0, m0],
          ]
      quadSplits.set(s.face, pair)
    }
  }

  const flatPos = positions.flat()
  const nextFaces = []
  const nextCn = state.faceCornerNormals !== null ? [] : null
  for (let f = 0; f < state.faces.length; f += 1) {
    if (quadSplits.has(f)) {
      const [q1, q2] = quadSplits.get(f)
      nextFaces.push(q1, q2)
      if (nextCn !== null) {
        const n1 = faceNewellNormal(flatPos, q1)
        const n2 = faceNewellNormal(flatPos, q2)
        nextCn.push(q1.map(() => n1), q2.map(() => n2))
      }
      continue
    }
    const face = state.faces[f]
    const updated = []
    const updatedCn = []
    for (let i = 0; i < face.length; i += 1) {
      const u = face[i]
      const v = face[(i + 1) % face.length]
      updated.push(u)
      if (nextCn !== null) updatedCn.push(state.faceCornerNormals[f][i])
      const mid = splitMid.get(edgeKey(u, v))
      if (mid !== undefined) {
        updated.push(mid)
        if (nextCn !== null) {
          const nu = state.faceCornerNormals[f][i]
          const nv = state.faceCornerNormals[f][(i + 1) % face.length]
          updatedCn.push(normalize3(add3(nu, nv)) ?? nu)
        }
      }
    }
    nextFaces.push(updated)
    if (nextCn !== null) nextCn.push(updatedCn)
  }
  return buildPolyPatchFromState(positions, nextFaces, nextCn)
}

/** M3 算子 4：边坍缩（带 Link Condition 与重面/退化校验）。 */
export function polyMeshCollapseEdgePatch(object, options = {}) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const edge = options.edge
  const keepFactor = options.keepFactor === undefined ? 0.5 : Number(options.keepFactor)
  if (!Number.isFinite(keepFactor) || keepFactor < 0 || keepFactor > 1) {
    return fail('collapse_edge 的 keepFactor 必须在 [0, 1] 之间。')
  }
  if (!Array.isArray(edge) || edge.length !== 2) return fail('collapse_edge 需要 edge: [u, v]。')
  const [u, v] = edge
  if (u === v || u < 0 || v < 0 || u >= state.positions.length || v >= state.positions.length) {
    return fail(`边 (${u}, ${v}) 无效或越界。`)
  }
  const he = buildHalfEdgeMap(state.faces)
  const refs = he.edgeMap.get(edgeKey(u, v))
  if (!refs || refs.length === 0) return fail(`网格中不存在边 (${u}, ${v})。`)
  if (refs.length > 2) return fail('待坍缩边为非流形边，已拒绝。')

  const neighborsOf = (vertex) => {
    const set = new Set()
    for (const f of he.vertexFaces.get(vertex) ?? []) {
      const face = state.faces[f]
      const n = face.length
      for (let i = 0; i < n; i += 1) {
        if (face[i] === vertex) {
          set.add(face[(i + n - 1) % n])
          set.add(face[(i + 1) % n])
        }
      }
    }
    return set
  }
  const nu = neighborsOf(u)
  const nv = neighborsOf(v)
  const triApices = new Set()
  for (const r of refs) {
    const face = state.faces[r.face]
    if (face.length === 3) {
      for (const w of face) {
        if (w !== u && w !== v) triApices.add(w)
      }
    }
  }
  for (const w of nu) {
    if (nv.has(w) && !triApices.has(w)) {
      return fail('边坍缩违反拓扑 Link Condition（会导致非流形捏点），已拒绝。')
    }
  }

  const positions = state.positions.map((p) => [...p])
  positions[u] = lerp3(positions[u], positions[v], keepFactor)
  const flatPos = positions.flat()
  const nextFaces = []
  const nextCn = state.faceCornerNormals !== null ? [] : null
  const seenTuples = new Set()

  for (let f = 0; f < state.faces.length; f += 1) {
    const face = state.faces[f]
    const hasU = face.includes(u)
    const hasV = face.includes(v)
    if (hasU && hasV && face.length === 3) continue
    const updated = []
    for (const w of face) {
      const mapped = w === v ? u : w
      if (!updated.includes(mapped)) updated.push(mapped)
    }
    if (updated.length < 3) return fail(`边坍缩会使面 ${f} 退化，已拒绝。`)
    const key = [...updated].sort((a, b) => a - b).join(',')
    if (seenTuples.has(key)) return fail('边坍缩会导致重面或零体积扁平壳，已拒绝。')
    seenTuples.add(key)
    nextFaces.push(updated)
    if (nextCn !== null) {
      if (hasU || hasV) {
        const n = faceNewellNormal(flatPos, updated)
        nextCn.push(updated.map(() => n))
      } else {
        nextCn.push(state.faceCornerNormals[f])
      }
    }
  }

  const built = buildPolyPatchFromState(positions, nextFaces, nextCn)
  if (built.ok && built.stats.topology.nonManifoldEdges > 0) {
    return fail('边坍缩后产生非流形边，已拒绝。')
  }
  return built
}
