import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeU2fFaceLoad } from './index.ts'
import type { U2fPoint3 } from './types.ts'

const sub = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (s: number, a: U2fPoint3): U2fPoint3 => [s * a[0], s * a[1], s * a[2]]
const cross = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const hyp = (a: U2fPoint3): number => Math.hypot(a[0], a[1], a[2])

function unit(a: U2fPoint3): U2fPoint3 {
  return scale(1 / hyp(a), a)
}

function at(points: readonly U2fPoint3[], i: number): U2fPoint3 {
  const p = points[i]
  assert.ok(p !== undefined, `测试下标 ${String(i)} 越界`)
  return p
}

function accumulateEntry(
  fMap: Map<number, U2fPoint3>,
  mMap: Map<number, U2fPoint3>,
  e: { readonly node: number; readonly dof: number; readonly value: number },
): void {
  const f = fMap.get(e.node) ?? [0, 0, 0]
  const m = mMap.get(e.node) ?? [0, 0, 0]
  const nf: [number, number, number] = [f[0], f[1], f[2]]
  const nm: [number, number, number] = [m[0], m[1], m[2]]
  switch (e.dof) {
    case 0: nf[0] += e.value; break
    case 1: nf[1] += e.value; break
    case 2: nf[2] += e.value; break
    case 3: nm[0] += e.value; break
    case 4: nm[1] += e.value; break
    case 5: nm[2] += e.value; break
    default: break
  }
  fMap.set(e.node, nf)
  mMap.set(e.node, nm)
}

test('移轴力偶符号精确核对 1：位于 (2,0,0) 的力 F=(0,-10,0) 移到原点，M=(0,0,-20) 在 dof 5', () => {
  // 三角形 p0(2,0,0) 孤儿，p1(0,0,0) 节点 1，p2(0,3,0) 节点 2：
  // 面积 A = 0.5*|(-2,0,0)×(-2,3,0)| = 3，故 w_i = A/3 = 1 精确成立；
  // p0 到 p1 距离 2，到 p2 距离 √13，最近锚点为 p1(0,0,0)。
  // q = -10、direction = [0,7,0]（归一化为 [0,1,0]）→ 孤儿力 f = 1·(-10)·(0,1,0) = (0,-10,0)。
  const res = computeU2fFaceLoad({
    memberId: 1,
    points: [
      [2, 0, 0],
      [0, 0, 0],
      [0, 3, 0],
    ],
    q: -10,
    direction: [0, 7, 0],
    cornerTargets: [null, 1, 2],
  })
  assert.ok(res.ok)
  assert.deepEqual(res.entries, [
    { node: 1, dof: 1, value: -20 }, // 节点 1 自身 -10 + 孤儿移来 -10
    { node: 1, dof: 5, value: -20 }, // (2,0,0) × (0,-10,0) = (0,0,-20)
    { node: 2, dof: 1, value: -10 },
  ])
  assert.equal(res.stats.orphanCornerCount, 1)
  assert.equal(res.stats.maxShiftDistance, 2)
  assert.equal(res.stats.condensedEntries, 3)
  assert.equal(res.stats.area, 3)
})

test('移轴力偶符号精确核对 2：位于 (2,0,0) 的向下力 F=(0,0,-10) 移到原点，M=(0,+20,0) 在 dof 4', () => {
  const res = computeU2fFaceLoad({
    memberId: 2,
    points: [
      [2, 0, 0],
      [0, 0, 0],
      [0, -3, 0],
    ],
    q: 10,
    direction: [0, 0, -1],
    cornerTargets: [null, 1, 2],
  })
  assert.ok(res.ok)
  // (2,0,0) × (0,0,-10) = (0, +20, 0)：+x 处的向下力对原点产生绕 +y 的正力矩（右手定则）。
  assert.deepEqual(res.entries, [
    { node: 1, dof: 2, value: -20 },
    { node: 1, dof: 4, value: 20 },
    { node: 2, dof: 2, value: -10 },
  ])
  assert.equal(res.stats.maxShiftDistance, 2)
})

test('孤儿配置矩阵：1 个、2 个相邻、2 个对角、3 个孤儿时力与任意参考点力矩严格守恒', () => {
  const points: readonly U2fPoint3[] = [
    [0.5, -0.3, 1.2],
    [5.2, 0.4, 0.7],
    [4.6, 4.8, 2.9],
    [-0.6, 4.1, -0.4],
  ]
  // 双对角线平均：两份剖分各占总权重的 1/2，每份三角形按 A_k/3 分给 3 顶点，
  // 故 4 个三角形 (012, 023, 013, 123) 各自以 0.5·A_k/3 的份额贡献给自身三个顶点。
  const triIndices = [[0, 1, 2], [0, 2, 3], [0, 1, 3], [1, 2, 3]] as const
  const triAreas: number[] = []
  const weights: number[] = [0, 0, 0, 0]
  let totalArea = 0
  for (const [i0, i1, i2] of triIndices) {
    const ak = 0.5 * hyp(cross(sub(at(points, i1), at(points, i0)), sub(at(points, i2), at(points, i0))))
    triAreas.push(ak)
    totalArea += 0.5 * ak
    const share = (0.5 * ak) / 3
    weights[i0] = (weights[i0] ?? 0) + share
    weights[i1] = (weights[i1] ?? 0) + share
    weights[i2] = (weights[i2] ?? 0) + share
  }

  const patterns: readonly (readonly (number | null)[])[] = [
    [null, 101, 102, 103],
    [null, null, 102, 103], // 2 个相邻孤儿
    [null, 101, null, 103], // 2 个对角孤儿
    [null, null, null, 103], // 3 个孤儿只剩 1 个锚点，多个孤儿移轴到同一节点
    [100, null, 102, null],
  ]

  for (const targets of patterns) {
    const q = -13.7
    const direction: U2fPoint3 = [0.4, -0.2, -1]
    const dirU = unit(direction)
    const res = computeU2fFaceLoad({
      memberId: 88,
      points,
      q,
      direction,
      cornerTargets: targets,
    })
    assert.ok(res.ok)
    assert.ok(Math.abs(res.stats.area - totalArea) <= 1e-12 * totalArea)

    // 独立预言每个节点应有的 F_node 与 M_node。
    const expectedF = new Map<number, U2fPoint3>()
    const expectedM = new Map<number, U2fPoint3>()
    const nodeCoord = new Map<number, U2fPoint3>()
    let expOrphanCount = 0
    let expMaxShift = 0

    for (let i = 0; i < 4; i++) {
      const pi = at(points, i)
      const f = scale((weights[i] ?? 0) * q, dirU)
      const target = targets[i] ?? null
      if (target !== null) {
        expectedF.set(target, add(expectedF.get(target) ?? [0, 0, 0], f))
        nodeCoord.set(target, pi)
      } else {
        let bestJ = -1
        let bestD = Infinity
        for (let j = 0; j < 4; j++) {
          if ((targets[j] ?? null) === null) continue
          const d = hyp(sub(pi, at(points, j)))
          if (bestJ < 0 || d < bestD) {
            bestJ = j
            bestD = d
          }
        }
        assert.ok(bestJ >= 0)
        const pj = at(points, bestJ)
        const anchorNode = targets[bestJ]
        assert.ok(typeof anchorNode === 'number')
        const m = cross(sub(pi, pj), f)
        expectedF.set(anchorNode, add(expectedF.get(anchorNode) ?? [0, 0, 0], f))
        expectedM.set(anchorNode, add(expectedM.get(anchorNode) ?? [0, 0, 0], m))
        nodeCoord.set(anchorNode, pj)
        expOrphanCount++
        if (bestD > expMaxShift) expMaxShift = bestD
      }
    }

    assert.equal(res.stats.orphanCornerCount, expOrphanCount)
    assert.ok(Math.abs(res.stats.maxShiftDistance - expMaxShift) <= 1e-12 * Math.max(1, expMaxShift))

    const gotF = new Map<number, U2fPoint3>()
    const gotM = new Map<number, U2fPoint3>()
    for (const e of res.entries) {
      assert.ok(e.dof >= 0 && e.dof <= 5 && e.value !== 0 && Number.isFinite(e.value))
      accumulateEntry(gotF, gotM, e)
    }
    assert.deepEqual([...gotF.keys()].sort((a, b) => a - b), [...expectedF.keys()].sort((a, b) => a - b))
    for (const [node, expF] of expectedF) {
      assert.ok(hyp(sub(gotF.get(node) ?? [0, 0, 0], expF)) <= 1e-12 * hyp(expF), `node ${String(node)} 平动力与预言不符`)
    }
    for (const [node, expM] of expectedM) {
      const gotMv = gotM.get(node) ?? [0, 0, 0]
      assert.ok(hyp(sub(gotMv, expM)) <= 1e-12 * Math.max(1, hyp(expM)), `node ${String(node)} 力偶与预言不符`)
    }

    // 对任意参考点 O 的总力与总力矩守恒（理论力矩 = 4 个半权三角形的形心力矩之和）。
    const fTh = scale(totalArea * q, dirU)
    for (const O of [[0, 0, 0], [7.5, -3.25, 12.1], [-40, 80, -15]] as const) {
      let F: U2fPoint3 = [0, 0, 0]
      let M: U2fPoint3 = [0, 0, 0]
      for (const [node, f] of gotF) {
        const r = nodeCoord.get(node)
        assert.ok(r !== undefined)
        M = add(M, add(cross(sub(r, O), f), gotM.get(node) ?? [0, 0, 0]))
        F = add(F, f)
      }
      assert.ok(hyp(sub(F, fTh)) < 1e-12 * hyp(fTh), '合力不守恒')

      let theoreticalM: U2fPoint3 = [0, 0, 0]
      triIndices.forEach(([i0, i1, i2], ti) => {
        const centroid = scale(1 / 3, add(add(at(points, i0), at(points, i1)), at(points, i2)))
        const fTri = scale(0.5 * (triAreas[ti] ?? 0) * q, dirU)
        theoreticalM = add(theoreticalM, cross(sub(centroid, O), fTri))
      })
      const relM = hyp(sub(M, theoreticalM)) / Math.max(hyp(theoreticalM), 1e-6 * hyp(fTh), 1e-30)
      assert.ok(relM < 1e-12, `关于 O=${String(O)} 的力矩不守恒，relM=${String(relM)}`)
    }
  }
})

test('移轴归并前后自洽：平面凸与扭曲非共面四边形在有无孤儿时 ΣF 与任意参考点总力矩相等 < 1e-11', () => {
  const facesPts: readonly (readonly U2fPoint3[])[] = [
    // 非平行四边形平面凸四边形
    [[0, 0, 0], [6, 0.5, 0], [4, 5, 0], [-1, 3.5, 0]],
    // 强扭曲非共面四边形（角点间距离数米）
    [[0.3, -0.5, 2.1], [8.2, 0.4, -1.3], [6.5, 6.1, 4.7], [-1.4, 5.2, 0.8]],
  ]
  const patterns: readonly (readonly (number | null)[])[] = [
    [101, 102, 103, 104], // 无孤儿基准
    [null, 102, 103, 104], // 1 个孤儿
    [null, null, 103, 104], // 2 个相邻孤儿
    [101, null, 103, null], // 2 个对角孤儿
    [101, null, null, null], // 3 个孤儿
  ]

  for (const points of facesPts) {
    const q = 17.5
    const direction: U2fPoint3 = [0.3, -0.4, -1]
    for (const targets of patterns) {
      const res = computeU2fFaceLoad({
        memberId: 909,
        points,
        q,
        direction,
        cornerTargets: targets,
      })
      assert.ok(res.ok)

      // 每个非空目标节点的位置：非孤儿角点 i 的节点在 p_i；孤儿转移的目标节点必为某非 null 锚点角点 j 的节点（在 p_j）。
      const nodeCoord = new Map<number, U2fPoint3>()
      for (let i = 0; i < points.length; i++) {
        const t = targets[i] ?? null
        if (t !== null) nodeCoord.set(t, at(points, i))
      }

      const gotF = new Map<number, U2fPoint3>()
      const gotM = new Map<number, U2fPoint3>()
      for (const e of res.entries) accumulateEntry(gotF, gotM, e)

      // 无孤儿基准（四角点各自在原位 p_i 承担 w_i·q·u 时的总力与任意点力矩）。
      const baseline = computeU2fFaceLoad({
        memberId: 910,
        points,
        q,
        direction,
        cornerTargets: [101, 102, 103, 104],
      })
      assert.ok(baseline.ok)
      const baseFMap = new Map<number, U2fPoint3>()
      const baseMMap = new Map<number, U2fPoint3>()
      for (const e of baseline.entries) accumulateEntry(baseFMap, baseMMap, e)
      const baseCoord = new Map<number, U2fPoint3>()
      points.forEach((p, i) => baseCoord.set(101 + i, p))

      const totalF: U2fPoint3 = [...gotF.values()].reduce<U2fPoint3>((acc, f) => add(acc, f), [0, 0, 0])
      const fTh = scale(res.stats.area * q, unit(direction))
      for (const O of [[0, 0, 0], [3.3, -7.7, 11.2], [-120, 45, 63]] as const) {
        let totalM: U2fPoint3 = [0, 0, 0]
        for (const [node, f] of gotF) {
          const r = nodeCoord.get(node)
          assert.ok(r !== undefined)
          totalM = add(totalM, add(cross(sub(r, O), f), gotM.get(node) ?? [0, 0, 0]))
        }
        assert.ok(hyp(sub(totalF, fTh)) <= 1e-11 * hyp(fTh), `ΣF 守恒失败 targets=${String(targets)}`)

        let mBase: U2fPoint3 = [0, 0, 0]
        for (const [node, f] of baseFMap) {
          const r = baseCoord.get(node)
          assert.ok(r !== undefined)
          mBase = add(mBase, cross(sub(r, O), f))
        }
        const relErr = hyp(sub(totalM, mBase)) / Math.max(hyp(mBase), 1e-6 * hyp(fTh) * (1 + hyp(O)), 1e-30)
        assert.ok(relErr < 1e-11, `移轴前后关于 O 的总力矩不一致，relErr=${String(relErr)}`)
      }
    }
  }
})

test('距离并列取索引较小的承载角点：p0 到 p1、p3 等距 √2，必须选索引 1（node 11）', () => {
  // 旋转 45° 的正方形（平行四边形）：(1,0)→(0,1)→(-1,0)→(0,-1)，面积 A = 2，双对角线平均后每角 w = A/4 = 0.5。
  const res = computeU2fFaceLoad({
    memberId: 41,
    points: [
      [1, 0, 0],
      [0, 1, 0],
      [-1, 0, 0],
      [0, -1, 0],
    ],
    q: 6,
    direction: [0, 0, -1],
    cornerTargets: [null, 11, 22, 33],
  })
  assert.ok(res.ok)
  assert.equal(res.stats.orphanCornerCount, 1)
  assert.ok(Math.abs(res.stats.maxShiftDistance - Math.SQRT2) < 1e-14)

  // node 33（索引 3，与 node 11 等距但索引更大）绝不应分到任何力偶。
  assert.ok(res.entries.every((e) => !(e.node === 33 && e.dof >= 3)), '等距并列时不能选索引更大的锚点')
  assert.ok(res.entries.some((e) => e.node === 11 && e.dof >= 3), '等距并列时必须选索引更小的 node 11')

  // w0 = A/4 = 0.5，f0 = (0, 0, -0.5*6) = (0,0,-3)，p0-p1 = (1,-1,0)，
  // m = (1,-1,0)×(0,0,-3) = (3, 3, 0)。
  const dof3 = res.entries.find((e) => e.node === 11 && e.dof === 3)
  const dof4 = res.entries.find((e) => e.node === 11 && e.dof === 4)
  assert.ok(dof3 !== undefined && dof4 !== undefined)
  assert.ok(Math.abs(dof3.value - 3) < 1e-12, `Mx 期望 3，实际 ${String(dof3.value)}`)
  assert.ok(Math.abs(dof4.value - 3) < 1e-12, `My 期望 3，实际 ${String(dof4.value)}`)
})

test('最近承载角点按三维欧氏距离判断（XY 平面更近但 Z 很远的锚点不能误选）', () => {
  // p0=(0,0,0) 孤儿；p1=(0.8,0,0) 3D 距离 0.8；p2=(0.1,0,5) XY 距离仅 0.1 但 3D 距离 √25.01≈5.001。
  const res = computeU2fFaceLoad({
    memberId: 42,
    points: [
      [0, 0, 0],
      [0.8, 0, 0],
      [0.1, 0, 5],
    ],
    q: 3,
    direction: [0, 1, 0],
    cornerTargets: [null, 11, 22],
  })
  assert.ok(res.ok)
  assert.ok(Math.abs(res.stats.maxShiftDistance - 0.8) < 1e-12, `maxShiftDistance 应为 0.8，实际 ${String(res.stats.maxShiftDistance)}`)
  assert.ok(res.entries.every((e) => !(e.node === 22 && e.dof >= 3)), '不应选到 XY 近但 Z 远的锚点')
  assert.ok(res.entries.some((e) => e.node === 11 && e.dof >= 3))
})

test('dofs=3：非零移轴力偶报 u2f-moment-on-3dof；零力偶、零荷载与容差边界行为正确', () => {
  const basePoints: readonly U2fPoint3[] = [
    [2, 0, 0],
    [0, 0, 0],
    [0, -3, 0],
  ]
  const nonZeroCouple = computeU2fFaceLoad({
    memberId: 51,
    points: basePoints,
    q: 10,
    direction: [0, 0, -1],
    cornerTargets: [null, 1, 2],
    dofs: 3,
  })
  assert.equal(nonZeroCouple.ok, false)
  if (!nonZeroCouple.ok) assert.equal(nonZeroCouple.code, 'u2f-moment-on-3dof')

  // 平行移轴：孤儿 p0=(0,0,2) 位于锚点 p1=(0,0,0) 正上方 2m，竖向荷载沿移轴方向 → m = r×f = 0。
  // 三角形面积 = 1，p0 到 p1 距离 2 < 到 p2(1,0,0) 距离 √5。
  const parallel = computeU2fFaceLoad({
    memberId: 52,
    points: [
      [0, 0, 2],
      [0, 0, 0],
      [1, 0, 0],
    ],
    q: 8,
    direction: [0, 0, -3.5],
    cornerTargets: [null, 1, 2],
    dofs: 3,
  })
  assert.ok(parallel.ok)
  assert.ok(parallel.entries.every((e) => e.dof <= 2), 'dofs=3 绝不输出 dof 3..5')
  assert.equal(parallel.stats.orphanCornerCount, 1)
  assert.equal(parallel.stats.maxShiftDistance, 2)
  assert.deepEqual(parallel.stats.totalForce, [0, 0, -8])

  const zeroLoad = computeU2fFaceLoad({
    memberId: 53,
    points: basePoints,
    q: 0,
    direction: [0, 0, -1],
    cornerTargets: [null, 1, 2],
    dofs: 3,
  })
  assert.ok(zeroLoad.ok)
  assert.deepEqual(zeroLoad.entries, [])

  // 容差尺度验证（N·m）：r = (0,0,2)，力 x 分量产生 M_y = 2·f_x。
  // |f_x| ≈ (1/3)·q·dir_x，|M_y| ≈ (2/3)·q·dir_x。
  // 1) q=1e-3, dir_x≈1e-6 → |M_y|≈6.67e-10 N·m < 1e-9 N·m 绝对下限 → 视为零力偶通过。
  // 2) q=1e-2, dir_x≈1e-5 → |M_y|≈6.67e-8 N·m > 1e-9 N·m → 必须报 u2f-moment-on-3dof。
  const belowTol = computeU2fFaceLoad({
    memberId: 54,
    points: [
      [0, 0, 2],
      [0, 0, 0],
      [1, 0, 0],
    ],
    q: 1e-3,
    direction: [1e-6, 0, -1],
    cornerTargets: [null, 1, 2],
    dofs: 3,
  })
  assert.ok(belowTol.ok, '低于 N·m 容差的微小数值残差应正常通过')
  assert.ok(belowTol.entries.every((e) => e.dof <= 2))

  const aboveTol = computeU2fFaceLoad({
    memberId: 55,
    points: [
      [0, 0, 2],
      [0, 0, 0],
      [1, 0, 0],
    ],
    q: 1e-2,
    direction: [1e-5, 0, -1],
    cornerTargets: [null, 1, 2],
    dofs: 3,
  })
  assert.equal(aboveTol.ok, false)
  if (!aboveTol.ok) assert.equal(aboveTol.code, 'u2f-moment-on-3dof')
})

test('全孤儿面（3 点和 4 点、即使 q=0 或 dofs=3）均返回 u2f-no-anchor，不丢弃荷载', () => {
  for (const points of [
    [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]],
  ] as const) {
    const targets = points.map(() => null)
    for (const extra of [{}, { dofs: 3 }, { q: 0 }]) {
      const res = computeU2fFaceLoad({
        memberId: 61,
        points,
        q: 10,
        direction: [0, 0, -1],
        cornerTargets: targets,
        ...extra,
      })
      assert.equal(res.ok, false)
      if (!res.ok) {
        assert.equal(res.code, 'u2f-no-anchor')
        assert.ok(res.message.length > 0)
      }
    }
  }
})
