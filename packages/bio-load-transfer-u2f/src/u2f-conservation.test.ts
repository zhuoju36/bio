import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeU2fFaceLoad } from './index.ts'
import type { U2fPoint3 } from './types.ts'

/** 固定种子 PRNG（mulberry32），保证随机用例可复现且不依赖外部库。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const sub = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (s: number, a: U2fPoint3): U2fPoint3 => [s * a[0], s * a[1], s * a[2]]
const cross = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const hyp = (a: U2fPoint3): number => Math.hypot(a[0], a[1], a[2])

function triArea(a: U2fPoint3, b: U2fPoint3, c: U2fPoint3): number {
  return 0.5 * hyp(cross(sub(b, a), sub(c, a)))
}

function triCentroid(a: U2fPoint3, b: U2fPoint3, c: U2fPoint3): U2fPoint3 {
  return scale(1 / 3, add(add(a, b), c))
}

interface TheoreticalFace {
  readonly area: number
  readonly forceTotal: U2fPoint3
  /**
   * 各分片形心及其分担的理论合力（N）：
   * 四边形采用双对角线平均，每份剖分权重占总权重 1/2，故两个剖分的 4 个三角形各承担 (A_k/2)·q·dir；
   * 每个三角形在其 3 顶点各作用 (A_k/2)/3·q·dir 的力，其关于任意 O 的总矩恰为 (r_ck - O)×(A_k/2·q·dir)。
   */
  readonly triLoads: readonly { readonly centroid: U2fPoint3; readonly force: U2fPoint3 }[]
}

/** 独立按物理两剖分半权叠加计算理论面积、理论合力与形心力矩，不依赖被测内部实现。 */
function theoreticalFace(points: readonly U2fPoint3[], q: number, direction: U2fPoint3): TheoreticalFace {
  const dir = scale(1 / hyp(direction), direction)
  if (points.length === 3) {
    const [a, b, c] = points
    if (a === undefined || b === undefined || c === undefined) throw new Error('bad test points')
    const area = triArea(a, b, c)
    return {
      area,
      forceTotal: scale(area * q, dir),
      triLoads: [{ centroid: triCentroid(a, b, c), force: scale(area * q, dir) }],
    }
  }
  const [p0, p1, p2, p3] = points
  if (p0 === undefined || p1 === undefined || p2 === undefined || p3 === undefined) {
    throw new Error('bad test quad')
  }
  const tris = [
    [p0, p1, p2],
    [p0, p2, p3],
    [p0, p1, p3],
    [p1, p2, p3],
  ] as const
  let area = 0
  const triLoads: { centroid: U2fPoint3; force: U2fPoint3 }[] = []
  for (const [a, b, c] of tris) {
    const ak = triArea(a, b, c)
    area += 0.5 * ak
    triLoads.push({ centroid: triCentroid(a, b, c), force: scale(0.5 * ak * q, dir) })
  }
  return { area, forceTotal: scale(area * q, dir), triLoads }
}

/** 从 entries 汇总每节点平动力 F_node 与力偶 M_node，并计算关于参考点 O 的总力与总力矩。 */
function integrateEntries(
  entries: readonly { readonly node: number; readonly dof: number; readonly value: number }[],
  nodeCoord: ReadonlyMap<number, U2fPoint3>,
  O: U2fPoint3,
): { force: U2fPoint3; moment: U2fPoint3 } {
  const fByNode = new Map<number, U2fPoint3>()
  const mByNode = new Map<number, U2fPoint3>()
  for (const e of entries) {
    const f = fByNode.get(e.node) ?? [0, 0, 0]
    const m = mByNode.get(e.node) ?? [0, 0, 0]
    const nf: [number, number, number] = [f[0], f[1], f[2]]
    const nm: [number, number, number] = [m[0], m[1], m[2]]
    if (e.dof === 0) nf[0] += e.value
    else if (e.dof === 1) nf[1] += e.value
    else if (e.dof === 2) nf[2] += e.value
    else if (e.dof === 3) nm[0] += e.value
    else if (e.dof === 4) nm[1] += e.value
    else if (e.dof === 5) nm[2] += e.value
    fByNode.set(e.node, nf)
    mByNode.set(e.node, nm)
  }

  let F: U2fPoint3 = [0, 0, 0]
  let M: U2fPoint3 = [0, 0, 0]
  for (const [node, f] of fByNode) {
    const r = nodeCoord.get(node)
    assert.ok(r !== undefined, `测试缺少节点 ${String(node)} 的坐标映射`)
    const m = mByNode.get(node) ?? [0, 0, 0]
    F = add(F, f)
    M = add(M, add(cross(sub(r, O), f), m))
  }
  return { force: F, moment: M }
}

function assertMomentForceConserved(
  entries: readonly { readonly node: number; readonly dof: number; readonly value: number }[],
  nodeCoord: ReadonlyMap<number, U2fPoint3>,
  th: TheoreticalFace,
  label: string,
): void {
  const origins: readonly U2fPoint3[] = [
    [0, 0, 0],
    [13.7, -8.2, 21.5],
    [-137.25, 64.125, -8.875],
  ]
  for (const O of origins) {
    const got = integrateEntries(entries, nodeCoord, O)
    assert.ok(
      hyp(sub(got.force, th.forceTotal)) <= 1e-12 * Math.max(hyp(th.forceTotal), 1e-30),
      `${label} O=${String(O)} 合力误差过大: got=${String(got.force)} th=${String(th.forceTotal)}`,
    )

    let mTh: U2fPoint3 = [0, 0, 0]
    for (const t of th.triLoads) {
      mTh = add(mTh, cross(sub(t.centroid, O), t.force))
    }
    const momentScale = Math.max(hyp(mTh), hyp(th.forceTotal) * (1 + hyp(O)), 1e-12)
    const mErr = hyp(sub(got.moment, mTh)) / momentScale
    assert.ok(mErr < 1e-12, `${label} O=${String(O)} 力矩相对误差 ${String(mErr)} >= 1e-12`)
  }
}

test('多组固定种子的任意凸四边形：Σw=A、权重非负、力与任意参考点力矩相对误差 < 1e-12', () => {
  const seeds = [1, 7, 42, 20261230, 987654321]
  let caseCount = 0
  for (const seed of seeds) {
    const rand = mulberry32(seed)
    for (let k = 0; k < 25; k++) {
      const rx = 1 + rand() * 20
      const ry = 1 + rand() * 20
      const cx = (rand() - 0.5) * 100
      const cy = (rand() - 0.5) * 100
      const cz = (rand() - 0.5) * 50
      // 4 个严格递增且间隔合理的椭圆极角 → 内接四边形在数学上必为凸四边形（不限平行四边形）。
      const a0 = rand() * Math.PI * 0.5
      const angles = [a0, a0 + 0.3 + rand() * 0.9, a0 + 1.5 + rand() * 0.7, a0 + 3.2 + rand() * 1.2]
      const pts = angles.map((ang): U2fPoint3 => [cx + rx * Math.cos(ang), cy + ry * Math.sin(ang), cz])
      const q = (rand() - 0.35) * 40
      const direction: U2fPoint3 = [rand() - 0.5, rand() - 0.5, -0.5 - rand()]
      const nodeIds = [0, 1, 2, 3].map((i) => Math.floor(rand() * 1250) * 4 + i - 2500)
      const uniqueIds = nodeIds.map((id, i) => id + i) // 保证互不相同
      const nodeCoord = new Map<number, U2fPoint3>()
      uniqueIds.forEach((id, i) => {
        const p = pts[i]
        if (p !== undefined) nodeCoord.set(id, p)
      })

      const res = computeU2fFaceLoad({
        memberId: seed * 100 + k,
        points: pts,
        q,
        direction,
        cornerTargets: uniqueIds,
      })
      assert.ok(res.ok, `seed=${String(seed)} k=${String(k)} 返回失败`)
      assert.equal(res.stats.nonConvexWarning, undefined, '椭圆内接凸四边形不应触发非凸警示')
      const th = theoreticalFace(pts, q, direction)
      // 平面凸四边形两种三角剖分面积和都等于多边形精确面积 A ⇒ Σw = A。
      assert.ok(Math.abs(res.stats.area - th.area) <= 1e-12 * th.area, '平面凸四边形 area 应等于精确面积 A')
      assertMomentForceConserved(res.entries, nodeCoord, th, `凸四边形 seed=${String(seed)} k=${String(k)}`)

      // 单独用竖向正压力验证各角点权重非负（无反向力）。
      const down = computeU2fFaceLoad({
        memberId: k + 1,
        points: pts,
        q: 10,
        direction: [0, 0, -1],
        cornerTargets: [0, 1, 2, 3],
      })
      assert.ok(down.ok)
      assert.equal(down.entries.length, 4)
      assert.ok(down.entries.every((e) => e.dof === 2 && e.value < 0), '凸四边形角点竖向力应全为向下（权重非负）')
      caseCount++
    }
  }
  assert.equal(caseCount, 125)
})

test('非共面扭曲四边形：Σw·r 与四三角形半权形心力矩自洽，任意参考点力矩相对误差 < 1e-12', () => {
  const seeds = [3, 11, 99, 314159, 271828]
  let count = 0
  for (const seed of seeds) {
    const rand = mulberry32(seed)
    for (let k = 0; k < 30; k++) {
      const rx = 2 + rand() * 15
      const ry = 2 + rand() * 15
      const warp = (rand() * 0.6 + 0.15) * Math.min(rx, ry)
      const baseAngles = [rand() * 1.2, 1.4 + rand() * 0.5, 3.0 + rand() * 0.5, 4.7 + rand() * 0.5]
      const pts: U2fPoint3[] = baseAngles.map((ang) => [
        rx * Math.cos(ang),
        ry * Math.sin(ang),
        (rand() - 0.5) * 2 * warp,
      ])
      const q = (rand() - 0.5) * 50
      const direction: U2fPoint3 = [rand() - 0.5, rand() - 0.5, rand() - 0.5]
      if (hyp(direction) < 1e-3) continue

      const res = computeU2fFaceLoad({
        memberId: k + 1,
        points: pts,
        q,
        direction,
        cornerTargets: [0, 1, 2, 3],
      })
      assert.ok(res.ok)
      const th = theoreticalFace(pts, q, direction)
      assert.ok(Math.abs(res.stats.area - th.area) <= 1e-12 * th.area, '扭曲四边形 area 应等于 Σw = (A02+A13)/2')

      const nodeCoord = new Map<number, U2fPoint3>()
      pts.forEach((p, i) => nodeCoord.set(i, p))
      assertMomentForceConserved(res.entries, nodeCoord, th, `扭曲四边形 seed=${String(seed)} k=${String(k)}`)
      count++
    }
  }
  assert.ok(count >= 140)
})

test('直接传角点索引 0..3 的无孤儿四边形：无弯矩分量且节点排序确定', () => {
  const pts: readonly U2fPoint3[] = [
    [-2, -1, 0.5],
    [3, -1.2, -0.3],
    [2.5, 4, 1.2],
    [-1.5, 3.5, -0.8],
  ]
  const res = computeU2fFaceLoad({
    memberId: 555,
    points: pts,
    q: 12,
    direction: [0, 0, -1],
    cornerTargets: [3, 1, 2, 0],
  })
  assert.ok(res.ok)
  assert.ok(res.entries.every((e) => e.dof === 2))
  assert.equal(res.entries.length, 4)
  assert.deepEqual(res.entries.map((e) => e.node), [0, 1, 2, 3])
})
