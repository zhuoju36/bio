import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeU2fFaceLoad } from './index.ts'
import type { U2fEntry, U2fFaceLoadInput, U2fPoint3 } from './types.ts'

function assertClose(actual: number, expected: number, relTol = 1e-12, label = ''): void {
  const scale = Math.max(Math.abs(expected), 1e-12)
  const err = Math.abs(actual - expected)
  assert.ok(err <= relTol * scale, `${label} 期望 ${String(expected)}，实际 ${String(actual)}，误差 ${String(err)}`)
}

function vecClose(actual: U2fPoint3, expected: U2fPoint3, relTol = 1e-12, label = ''): void {
  for (const [k, a] of actual.entries()) {
    assertClose(a, expected[k] ?? 0, relTol, `${label}[${String(k)}]`)
  }
}

function pointAt(points: readonly U2fPoint3[], i: number): U2fPoint3 {
  const p = points[i]
  assert.ok(p !== undefined, `测试点下标越界 ${String(i)}`)
  return p
}

const sub = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

test('单位正方形 1×1 均布向下荷载：4 角各得 q·A/4，无弯矩，entries 按 (node,dof) 排序', () => {
  // 双对角线平均权重：w^(02)=[A/3,A/6,A/3,A/6]、w^(13)=[A/6,A/3,A/6,A/3]，平均精确 [A/4,A/4,A/4,A/4]。
  // cornerTargets 故意乱序且含两位数，验证输出按数值 node 升序而不是按角点顺序或字典序。
  const input: U2fFaceLoadInput = {
    memberId: 101,
    points: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ],
    q: 4,
    direction: [0, 0, -1],
    cornerTargets: [30, 10, 40, 20],
  }
  const res = computeU2fFaceLoad(input)
  assert.ok(res.ok)
  assert.deepEqual(res.entries, [
    { node: 10, dof: 2, value: -1 },
    { node: 20, dof: 2, value: -1 },
    { node: 30, dof: 2, value: -1 },
    { node: 40, dof: 2, value: -1 },
  ])
  assert.equal(res.stats.area, 1)
  assert.deepEqual(res.stats.totalForce, [0, 0, -4])
  assert.equal(res.stats.orphanCornerCount, 0)
  assert.equal(res.stats.condensedEntries, 4)
  assert.equal(res.stats.maxShiftDistance, 0)
  assert.equal(res.stats.nonConvexWarning, undefined)
  assert.ok(res.entries.every((e) => e.dof <= 2))
})

test('矩形 4×2.5 与非轴对齐平行四边形：四角各得 q·A/4（1e-12 容差），方向归一化与 q 正负号正确', () => {
  const q = 6
  const dirRaw: U2fPoint3 = [0, 3, 4] // 长度 5，单位方向 (0, 0.6, 0.8)
  const res = computeU2fFaceLoad({
    memberId: 7,
    points: [
      [2, -1, 5],
      [6, -1, 5],
      [6, 1.5, 5],
      [2, 1.5, 5],
    ],
    q,
    direction: dirRaw,
    cornerTargets: [11, 12, 13, 14],
  })
  assert.ok(res.ok)
  assertClose(res.stats.area, 10, 1e-12, '矩形面积')
  // A/4 = 2.5 m²，每角力向量 = 2.5 * 6 * (0, 0.6, 0.8) = (0, 9, 12)。
  for (const node of [11, 12, 13, 14]) {
    const nodeEntries: readonly U2fEntry[] = res.entries.filter((e) => e.node === node)
    assert.equal(nodeEntries.length, 2)
    assert.equal(nodeEntries[0]?.dof, 1)
    assert.equal(nodeEntries[1]?.dof, 2)
    assertClose(nodeEntries[0]?.value ?? NaN, 9, 1e-12, `node ${String(node)} dof1`)
    assertClose(nodeEntries[1]?.value ?? NaN, 12, 1e-12, `node ${String(node)} dof2`)
  }
  vecClose(res.stats.totalForce, [0, 36, 48], 1e-12, 'totalForce')

  // 非轴对齐倾斜平行四边形 p0 + a·u + b·v（同样满足四角精确 A/4）。
  const p0: U2fPoint3 = [1.5, -2.3, 4.2]
  const u: U2fPoint3 = [3.1, 0.7, -0.4]
  const v: U2fPoint3 = [-1.2, 2.6, 1.1]
  const add3 = (a: U2fPoint3, b: U2fPoint3): U2fPoint3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
  const p1 = add3(p0, u)
  const p2 = add3(add3(p0, u), v)
  const p3 = add3(p0, v)
  const parArea = Math.hypot(...cross(u, v))
  const par = computeU2fFaceLoad({
    memberId: 70,
    points: [p0, p1, p2, p3],
    q: -9,
    direction: [0, 0, -2],
    cornerTargets: [21, 22, 23, 24],
  })
  assert.ok(par.ok)
  assertClose(par.stats.area, parArea, 1e-12, '平行四边形面积')
  // 四角受力各为 q·A/4·[0,0,-1] = +9·A/4（向上）。
  assert.equal(par.entries.length, 4)
  for (const e of par.entries) {
    assert.equal(e.dof, 2)
    assertClose(e.value, (9 * parArea) / 4, 1e-12, `平行四边形 node ${String(e.node)}`)
  }

  // q 取负号时整体反向（方向仍由 direction 表达）。
  const neg = computeU2fFaceLoad({
    memberId: 8,
    points: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ],
    q: -5,
    direction: [0, 0, -1],
    cornerTargets: [0, 1, 2, 3],
  })
  assert.ok(neg.ok)
  assert.deepEqual(neg.entries.map((e) => e.value), [5, 5, 5, 5])
  assert.deepEqual(neg.stats.totalForce, [0, 0, 20])
})

test('direction 非单位缩放倍数不改变结果；零 q 输出空 entries 但保留真实面积', () => {
  const base = {
    memberId: 9,
    points: [
      [0.3, -0.2, 1.1],
      [2.1, 0.4, 1.3],
      [1.8, 2.2, 0.7],
      [-0.4, 1.5, 0.9],
    ] as const,
    q: 3.3,
    cornerTargets: [5, 6, 7, 8],
  }
  const r1 = computeU2fFaceLoad({ ...base, direction: [0, 0, -1] })
  const r2 = computeU2fFaceLoad({ ...base, direction: [0, 0, -123.456] })
  assert.ok(r1.ok && r2.ok)
  assert.deepEqual(r1, r2)

  const zeroQ = computeU2fFaceLoad({ ...base, q: 0, direction: [0, 0, -1] })
  assert.ok(zeroQ.ok)
  assert.deepEqual(zeroQ.entries, [])
  assert.deepEqual(zeroQ.stats.totalForce, [0, 0, 0])
  assert.equal(zeroQ.stats.condensedEntries, 0)
  assertClose(zeroQ.stats.area, r1.stats.area, 1e-12)
})

test('三角形 A/3 权重精确成立，关于任意参考点的力矩与形心集中力严格相等', () => {
  const pts: readonly [U2fPoint3, U2fPoint3, U2fPoint3] = [
    [0.5, -1.2, 2.0],
    [4.1, -0.3, 2.8],
    [1.2, 3.7, -0.4],
  ]
  const q = -7.5
  const dirRaw: U2fPoint3 = [1.5, -2.0, 2.5]
  const targets: readonly number[] = [101, 55, 209]
  const res = computeU2fFaceLoad({
    memberId: 12,
    points: pts,
    q,
    direction: dirRaw,
    cornerTargets: targets,
  })
  assert.ok(res.ok)

  const hyp = (a: U2fPoint3): number => Math.hypot(a[0], a[1], a[2])
  const [p0, p1, p2] = pts
  const area = 0.5 * hyp(cross(sub(p1, p0), sub(p2, p0)))
  assertClose(res.stats.area, area, 1e-12, '三角形面积')
  assert.equal(res.entries.length, 9)

  const dirLen = hyp(dirRaw)
  const dir: U2fPoint3 = [dirRaw[0] / dirLen, dirRaw[1] / dirLen, dirRaw[2] / dirLen]
  for (let i = 0; i < 3; i++) {
    for (let d = 0; d < 3; d++) {
      const target = targets[i]
      assert.ok(target !== undefined)
      const e = res.entries.find((en) => en.node === target && en.dof === d)
      assert.ok(e !== undefined, `缺少 node=${String(target)} dof=${String(d)}`)
      assertClose(e.value, (area / 3) * q * (dir[d] ?? 0), 1e-12, `角点 ${String(i)} dof ${String(d)}`)
    }
  }

  const rCentroid: U2fPoint3 = [(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3]
  const fTotal: U2fPoint3 = [area * q * dir[0], area * q * dir[1], area * q * dir[2]]
  for (const O of [[0, 0, 0], [17.3, -9.1, 4.4], [-50, 200, -30]] as const) {
    let mOut: U2fPoint3 = [0, 0, 0]
    for (const p of pts) {
      const f: U2fPoint3 = [(area / 3) * q * dir[0], (area / 3) * q * dir[1], (area / 3) * q * dir[2]]
      const m = cross(sub(p, O), f)
      mOut = [mOut[0] + m[0], mOut[1] + m[1], mOut[2] + m[2]]
    }
    vecClose(mOut, cross(sub(rCentroid, O), fTotal), 1e-12, `三角形 O=${String(O)} 力矩`)
  }
})

test('非平行四边形梯形 (0,0),(4,0),(3,1),(0,1)：Σw=A=3.5、权重非负、精确形心 (37/21,10/21) 力矩守恒', () => {
  const q = 12
  const dir: U2fPoint3 = [0, 0, -1]
  const res = computeU2fFaceLoad({
    memberId: 41,
    points: [
      [0, 0, 0],
      [4, 0, 0],
      [3, 1, 0],
      [0, 1, 0],
    ],
    q,
    direction: dir,
    cornerTargets: [0, 1, 2, 3],
  })
  assert.ok(res.ok)
  assert.equal(res.stats.nonConvexWarning, undefined)
  assertClose(res.stats.area, 3.5, 1e-12, '梯形面积 Σw = A')

  // 理论权重 w = [11/12, 11/12, 5/6, 5/6]（手算 A_k/3 双剖分平均真值），四角竖向力 = w_i·q·(-1)。
  const expectedW = [11 / 12, 11 / 12, 5 / 6, 5 / 6]
  assert.equal(res.entries.length, 4)
  for (const e of res.entries) {
    assert.equal(e.dof, 2)
    const idx = e.node
    assertClose(e.value, -(expectedW[idx] ?? 0) * q, 1e-12, `梯形角点 ${String(idx)} 力`)
    // 权重非负验证：向下正压力在四角产生的竖向力全部 ≤ 0（无反向力）。
    assert.ok(e.value <= 0, '凸四边形权重非负，竖向力不得反向')
  }

  // 理论一阶矩（精确积分）：x 向一阶矩 ∫x dA = 37/6，形心 x_c = 37/21；
  // y 向一阶矩 ∫y dA = 5/3，形心 y_c = 10/21（A = 3.5 = 7/2）。
  const rExactCentroid: U2fPoint3 = [37 / 21, 10 / 21, 0]
  const fTh: U2fPoint3 = [0, 0, -3.5 * q]
  // 直接从输出 entries 的 (node 坐标=r_node, 力=F_node) 计算对任意参考点 O 的力矩。
  const nodeCoord: Record<number, U2fPoint3> = {
    0: [0, 0, 0],
    1: [4, 0, 0],
    2: [3, 1, 0],
    3: [0, 1, 0],
  }
  for (const O of [[0, 0, 0], [2.3, -4.1, 5.6], [-10, 20, -3]] as const) {
    let mOut: U2fPoint3 = [0, 0, 0]
    for (const e of res.entries) {
      const r = nodeCoord[e.node]
      assert.ok(r !== undefined)
      const f: U2fPoint3 = [0, 0, e.value]
      const m = cross(sub(r, O), f)
      mOut = [mOut[0] + m[0], mOut[1] + m[1], mOut[2] + m[2]]
    }
    vecClose(mOut, cross(sub(rExactCentroid, O), fTh), 1e-12, `梯形精确形心力矩 O=${String(O)}`)
  }
})

test('双对角线平均对称性：顶点循环移位后同一物理角点分得的权重完全不变', () => {
  // 非平行四边形凸平面四边形 + 非共面扭曲四边形各测一组，4 种循环移位全部核对。
  const baseFaces: readonly (readonly [U2fPoint3, U2fPoint3, U2fPoint3, U2fPoint3])[] = [
    [[0, 0, 0], [5, 0.4, 0], [3.2, 3.1, 0], [-1.1, 2.3, 0]],
    [[0.5, -0.4, 1.2], [5.2, 0.3, -0.6], [4.1, 4.4, 2.8], [-0.8, 3.6, 1.9]],
  ]
  for (const pts of baseFaces) {
    const q = 7.3
    const dir: U2fPoint3 = [0.2, -0.1, -1]
    // 基准：物理角点 0..3 固定映射节点 100..103。
    const base = computeU2fFaceLoad({
      memberId: 51,
      points: pts,
      q,
      direction: dir,
      cornerTargets: [100, 101, 102, 103],
    })
    assert.ok(base.ok)

    for (let shift = 1; shift < 4; shift++) {
      // 循环左移 shift 位：新角点 k 对应原物理角点 (k + shift) % 4。
      const rotatedPts = [0, 1, 2, 3].map((k): U2fPoint3 => pointAt(pts, (k + shift) % 4))
      const rotatedTargets = [0, 1, 2, 3].map((k) => 100 + ((k + shift) % 4))
      const res = computeU2fFaceLoad({
        memberId: 51 + shift,
        points: rotatedPts,
        q,
        direction: dir,
        cornerTargets: rotatedTargets,
      })
      assert.ok(res.ok)
      assertClose(res.stats.area, base.stats.area, 1e-12, `循环移位 ${String(shift)} area 不变`)

      // 每个物理节点上的平动力（dof 0..2）应与基准完全一致。
      for (const node of [100, 101, 102, 103]) {
        for (let dof = 0; dof < 3; dof++) {
          const bVal = base.entries.find((e) => e.node === node && e.dof === dof)?.value ?? 0
          const rVal = res.entries.find((e) => e.node === node && e.dof === dof)?.value ?? 0
          assert.ok(Math.abs(bVal - rVal) <= 1e-12 * Math.max(1, Math.abs(bVal)), `移位 ${String(shift)} node=${String(node)} dof=${String(dof)} 力不一致`)
        }
      }
    }
  }
})

test('非自交的凹四边形正常计算并在 stats 标注 nonConvexWarning', () => {
  // 顶点 2 向内凹（简单凹多边形，非相邻边不相交）。
  const res = computeU2fFaceLoad({
    memberId: 31,
    points: [
      [0, 0, 0],
      [4, 0, 0],
      [1.2, 0.8, 0],
      [0, 4, 0],
    ],
    q: 5,
    direction: [0, 0, -1],
    cornerTargets: [1, 2, 3, 4],
  })
  assert.ok(res.ok)
  assert.equal(res.stats.nonConvexWarning, true)
  assert.ok(Number.isFinite(res.stats.area) && res.stats.area > 0)
  assert.ok(res.entries.every((e) => Number.isFinite(e.value) && e.value !== 0))
})
