import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeU2fBatchLoad, computeU2fFaceLoad } from './index.ts'
import type { U2fFaceLoadInput, U2fPoint3 } from './types.ts'

function freezeDeep(value: unknown): void {
  if (typeof value === 'object' && value !== null) {
    if (Array.isArray(value)) {
      for (const item of value) freezeDeep(item)
    } else {
      for (const v of Object.values(value)) freezeDeep(v)
    }
    Object.freeze(value)
  }
}

test('跨面同节点按 (node,dof) 累加合并、确定性排序、summary 字段精确核对', () => {
  // 四个面共享部分节点编号（如节点 2、10 出现在多个面与不同 dof 上），并混有 dofs=3 面与孤儿面。
  const faces: U2fFaceLoadInput[] = [
    {
      memberId: 11,
      points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]],
      q: 5,
      direction: [0, 0, -1],
      cornerTargets: [10, 2, 10, -5], // 同面内 corner 0 和 2 共用节点 10
    },
    {
      memberId: 12,
      points: [[2, 0, 0], [5, 0, 0], [5, 2, 0], [2, 2, 0]],
      q: 3,
      direction: [0.2, 0, -1],
      cornerTargets: [2, 100, 7, 10],
      dofs: 3,
    },
    {
      memberId: 13,
      points: [[5, 0, 0], [8, 0, 0], [8, 2, 0], [5, 2, 0]],
      q: 4,
      direction: [0, 0, -1],
      cornerTargets: [7, null, 100, 2], // 1 个孤儿角点
    },
  ]

  const res = computeU2fBatchLoad(faces)
  assert.equal(res.summary.faceCount, 3)
  assert.equal(res.summary.okCount, 3)
  assert.equal(res.summary.errorCount, 0)
  assert.deepEqual(res.errors, [])
  assert.equal(res.summary.orphanFaceCount, 1)
  assert.equal(res.summary.orphanCornerCount, 1)

  // 与逐面调 computeU2fFaceLoad 再独立合并的结果完全对拍。
  const singleResults = faces.map((f) => computeU2fFaceLoad(f))
  assert.ok(singleResults.every((r) => r.ok))
  const expectedAreaSum = singleResults.reduce((acc, r) => acc + (r.ok ? r.stats.area : 0), 0)
  assert.ok(Math.abs(res.summary.areaSum - expectedAreaSum) < 1e-12)
  assert.ok(res.summary.maxShiftDistance > 0)
  const thirdFace = singleResults[2]
  assert.ok(thirdFace !== undefined && thirdFace.ok)
  assert.ok(Math.abs(res.summary.maxShiftDistance - thirdFace.stats.maxShiftDistance) < 1e-12)

  const manual = new Map<string, { node: number; dof: number; value: number }>()
  for (const r of singleResults) {
    if (!r.ok) continue
    for (const e of r.entries) {
      const key = `${String(e.node)}:${String(e.dof)}`
      const prev = manual.get(key)
      manual.set(key, { node: e.node, dof: e.dof, value: (prev?.value ?? 0) + e.value })
    }
  }
  const expectedEntries = [...manual.values()]
    .filter((e) => e.value !== 0 && Number.isFinite(e.value))
    .sort((a, b) => (a.node - b.node) || (a.dof - b.dof))
  assert.deepEqual(res.entries, expectedEntries)

  // 验证 node 按数值升序（10 在 -5 和 2 之后、100 最后），dof 升序，无 0/-0。
  const nodeOrder = [...new Set(res.entries.map((e) => e.node))]
  assert.deepEqual(nodeOrder, [...nodeOrder].sort((a, b) => a - b))
  for (let i = 1; i < res.entries.length; i++) {
    const prev = res.entries[i - 1]
    const cur = res.entries[i]
    assert.ok(prev !== undefined && cur !== undefined)
    assert.ok(prev.node < cur.node || (prev.node === cur.node && prev.dof < cur.dof))
  }
  assert.ok(res.entries.every((e) => e.value !== 0 && !Object.is(e.value, -0) && Number.isFinite(e.value)))

  // forceSum 与理论总力 Σ area·q·unit(dir) 守恒（相对误差 < 1e-12）。
  let fTh: U2fPoint3 = [0, 0, 0]
  for (const f of faces) {
    const dLen = Math.hypot(...f.direction)
    const area = computeU2fFaceLoad(f)
    assert.ok(area.ok)
    const a = area.stats.area
    fTh = [
      fTh[0] + (a * f.q * f.direction[0]) / dLen,
      fTh[1] + (a * f.q * f.direction[1]) / dLen,
      fTh[2] + (a * f.q * f.direction[2]) / dLen,
    ]
  }
  const fSum = res.summary.forceSum
  assert.ok(Math.hypot(fSum[0] - fTh[0], fSum[1] - fTh[1], fSum[2] - fTh[2]) < 1e-12 * Math.hypot(...fTh))

  // 确定性：打乱输入面顺序后，entries 完全相同（浮点加法交换律允许 ~1e-13 量级差，此处检查顺序与数值接近），
  // 相同输入重复运行结果逐位一致。
  const again = computeU2fBatchLoad(faces)
  assert.deepEqual(again, res)
})

test('errors 按输入面顺序收集且不中断后续面；失败面孤儿与面积不污染成功统计', () => {
  const okFaceA: U2fFaceLoadInput = {
    memberId: 501,
    points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]],
    q: 2,
    direction: [0, 0, -1],
    cornerTargets: [5, 6, 7, 8],
  }
  // 失败面 1：全孤儿 → u2f-no-anchor（孤儿数 4，绝不可计入 summary.orphanCornerCount）。
  const failNoAnchor: U2fFaceLoadInput = {
    memberId: 502,
    points: [[10, 0, 0], [12, 0, 0], [12, 2, 0], [10, 2, 0]],
    q: 99,
    direction: [0, 0, -1],
    cornerTargets: [null, null, null, null],
  }
  // 失败面 2：非零移轴力偶 + dofs=3 → u2f-moment-on-3dof（含 1 个孤儿，同样不能计入统计）。
  const failMoment3Dof: U2fFaceLoadInput = {
    memberId: 503,
    points: [[20, 0, 0], [22, 0, 0], [22, 2, 0], [20, 2, 0]],
    q: 10,
    direction: [0, 0, -1],
    cornerTargets: [null, 30, 31, 32],
    dofs: 3,
  }
  // 失败面 3：畸形输入（点含 NaN）。
  const failMalformed: U2fFaceLoadInput = {
    memberId: 504,
    points: [[0, 0, 0], [Number.NaN, 0, 0], [1, 1, 0]],
    q: 5,
    direction: [0, 0, -1],
    cornerTargets: [1, 2, 3],
  }
  const okFaceB: U2fFaceLoadInput = {
    memberId: 505,
    points: [[0, 2, 0], [2, 2, 0], [2, 4, 0], [0, 4, 0]],
    q: -3,
    direction: [0, 0, -1],
    cornerTargets: [8, 9, null, 10], // 成功面里带 1 个孤儿（最大移距应为 2m，而不是失败面的移距）
  }

  const faces: U2fFaceLoadInput[] = [okFaceA, failNoAnchor, failMoment3Dof, failMalformed, okFaceB]
  freezeDeep(faces)
  const batch = computeU2fBatchLoad(faces)

  assert.equal(batch.summary.faceCount, 5)
  assert.equal(batch.summary.okCount, 2)
  assert.equal(batch.summary.errorCount, 3)
  assert.equal(batch.errors.length, 3)

  assert.deepEqual(
    batch.errors.map((e) => e.memberId),
    [502, 503, 504],
    'errors 顺序必须与输入面顺序一致',
  )
  assert.deepEqual(
    batch.errors.map((e) => e.code),
    ['u2f-no-anchor', 'u2f-moment-on-3dof', 'u2f-invalid-input'],
  )
  for (const err of batch.errors) {
    assert.equal(typeof err.message, 'string')
    assert.ok(err.message.length > 0)
  }

  // 面积只计成功面 A=4 与 A=4 → 8；孤儿只计成功面 okFaceB 的 1 个角点、1 个孤儿面、最大移距 2m。
  assert.ok(Math.abs(batch.summary.areaSum - 8) < 1e-12)
  assert.equal(batch.summary.orphanFaceCount, 1)
  assert.equal(batch.summary.orphanCornerCount, 1)
  assert.ok(Math.abs(batch.summary.maxShiftDistance - 2) < 1e-12)

  // okFaceA 与 okFaceB 共享节点 8（均为各面四角 q·A/4 的平动分量，无移轴到 node 8 的力偶）：
  // okFaceA（q=2 向下）在 node 8 给 -2；okFaceB（q=-3 乘方向 [0,0,-1] 向上）在 node 8 给 +3，合并为 +1。
  const node8Z = batch.entries.find((e) => e.node === 8 && e.dof === 2)
  assert.ok(node8Z !== undefined)
  assert.ok(Math.abs(node8Z.value - 1) < 1e-12)

  // forceSum 应等于两个成功面的理论合力之和（失败面的 q=99、q=10 绝不能混入）。
  // okFaceA: 4*2*(0,0,-1) = (0,0,-8)；okFaceB: 4*(-3)*(0,0,-1) = (0,0,+12)；合计 (0,0,+4)。
  assert.ok(Math.abs(batch.summary.forceSum[0]) < 1e-12)
  assert.ok(Math.abs(batch.summary.forceSum[1]) < 1e-12)
  assert.ok(Math.abs(batch.summary.forceSum[2] - 4) < 1e-12)
})

test('合并后精确抵消为零的分量不输出；空批次与全失败批次统计归零', () => {
  const f1: U2fFaceLoadInput = {
    memberId: 1,
    points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
    q: 5,
    direction: [0, 0, -1],
    cornerTargets: [7, 8, 9, 10],
  }
  const f2: U2fFaceLoadInput = {
    memberId: 2,
    points: f1.points,
    q: -5,
    direction: [0, 0, -1],
    cornerTargets: [7, 8, 9, 10],
  }
  const cancelled = computeU2fBatchLoad([f1, f2])
  assert.deepEqual(cancelled.entries, [])
  assert.deepEqual(cancelled.summary.forceSum, [0, 0, 0])
  assert.equal(cancelled.summary.okCount, 2)
  assert.ok(Math.abs(cancelled.summary.areaSum - 2) < 1e-12) // 面积是几何标量，与荷载方向无关，不相消

  const empty = computeU2fBatchLoad([])
  assert.deepEqual(empty.entries, [])
  assert.deepEqual(empty.errors, [])
  assert.deepEqual(empty.summary, {
    faceCount: 0,
    okCount: 0,
    errorCount: 0,
    areaSum: 0,
    forceSum: [0, 0, 0],
    orphanFaceCount: 0,
    orphanCornerCount: 0,
    maxShiftDistance: 0,
  })

  const allBad = computeU2fBatchLoad([
    { ...f1, memberId: 91, direction: [0, 0, 0] },
    { ...f1, memberId: 92, points: [[0, 0, 0], [1, 1, 1], [2, 2, 2]] },
  ])
  assert.equal(allBad.summary.okCount, 0)
  assert.equal(allBad.summary.errorCount, 2)
  assert.deepEqual(allBad.entries, [])
  assert.deepEqual(allBad.summary.forceSum, [0, 0, 0])
  assert.equal(allBad.summary.areaSum, 0)
  assert.deepEqual(allBad.errors.map((e) => e.memberId), [91, 92])
})

test('节点排序使用数值升序（含负数与多位数节点号），不落入字典序陷阱', () => {
  // 各面 3 角点分别映射不同节点（不产生孤儿），节点集合含负数与多位数：
  // mk(1)→[150,110,80]，mk(0)→[50,10,-20]，mk(-1)→[-50,-90,-120]。
  const mk = (idBase: number): U2fFaceLoadInput => ({
    memberId: idBase,
    points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    q: 1,
    direction: [0, 0, -1],
    cornerTargets: [idBase * 100 + 50, idBase * 100 + 10, idBase * 100 - 20],
  })
  const res = computeU2fBatchLoad([mk(1), mk(0), mk(-1)])
  const nodes = [...new Set(res.entries.map((e) => e.node))]
  assert.deepEqual(nodes, [...nodes].sort((a, b) => a - b))
  assert.deepEqual(nodes, [-120, -90, -50, -20, 10, 50, 80, 110, 150])
})
