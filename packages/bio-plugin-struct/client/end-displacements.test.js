/**
 * T4b：有端部释放时，"按单元端位移"画变形图的纯几何。
 *
 * 钉住的决策点：
 *  - 局部 12 元组按**内核局部轴**（`frameAxes` 镜像）变换回全局，与服务端
 *    `geometry.frameAxes` 逐位一致；
 *  - 两单元共享节点、仅一端释放时，共享点两侧切线按各自端转角（不相等 →
 *    折角），端点位置仍重合；
 *  - 无 `elementEndDisplacements` 时索引为 null（调用方回退旧结点路径）；
 *  - 变截面分段：CSR 按单元 id / 各自的 start 取元组，i 端释放只作用首段、
 *    j 端只作用末段；
 *  - 坏 CSR（偏移不连续 / 长度不符）整张不用并给出原因，不按坏偏移切数据；
 *  - 释放端端力为 0 → 内力图在该端为 0（弯矩图在铰处贴轴）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { frameAxes as serverFrameAxes } from '@building-in-one/bio-struct-analysis'

import {
  buildEndDisplacementIndex,
  elementEndCurve,
  frameAxes,
  globalEndState,
} from './deformation.js'
import { forceViewFor } from './loads.js'

function close(actual, expected, tolerance = 1e-12, label = '') {
  assert.equal(actual.length, expected.length, `${label} 长度`)
  for (const [index, value] of expected.entries()) {
    assert.ok(
      Math.abs(actual[index] - value) <= tolerance,
      `${label}[${index}] 期望 ${value}，实际 ${actual[index]}`,
    )
  }
}

/** 与内核/服务端同式的交叉比对：镜像漂移这条先失败。 */
test('frameAxes：与服务端 geometry.frameAxes 对水平梁 / 竖柱 / 斜杆逐位一致', () => {
  const segments = [
    [[0, 0, 4], [3, 0, 4]],
    [[0, 0, 0], [0, 0, 4]],
    [[0, 0, 0], [3, 0, 4]],
    [[0, 0, 0], [1e-9, 0, 4]],
    [[0, 0, 0], [6, 2, 1]],
  ]
  for (const [from, to] of segments) {
    const ours = frameAxes(from, to)
    assert.ok(ours, `镜像应给出轴：${JSON.stringify([from, to])}`)
    const server = serverFrameAxes(from, to)
    close(ours.u, server.u, 1e-15, 'u')
    close(ours.v, server.v, 1e-15, 'v')
    close(ours.w, server.w, 1e-15, 'w')
  }
  // 退化：零长度 / 坐标坏 → undefined（视口跳过，不抛）。
  assert.equal(frameAxes([0, 0, 0], [0, 0, 0]), undefined)
  assert.equal(frameAxes([0, 0, 0], [0, 0]), undefined)
  assert.equal(frameAxes(undefined, [1, 0, 0]), undefined)
})

/** 合成一张 CSR；values 为扁平数组。 */
function table(entries) {
  const values = []
  const offsets = [0]
  for (const entry of entries) {
    values.push(...entry.values)
    offsets.push(values.length)
  }
  return {
    values,
    offsets,
    elementIds: entries.map((entry) => entry.id),
    bases: entries.map((entry) => entry.basis ?? 'local'),
    types: entries.map((entry) => entry.type ?? 'frame3d'),
  }
}

const ZERO_END = [0, 0, 0, 0, 0, 0]

test('buildEndDisplacementIndex：无表 → null + error:null（正常回退，不报警）', () => {
  assert.deepEqual(buildEndDisplacementIndex(undefined), { index: null, error: null })
  assert.deepEqual(buildEndDisplacementIndex(null), { index: null, error: null })
})

test('共享节点 + 仅一端释放：端点重合、两侧切线不同（折角是物理正确）', () => {
  // 两段水平梁 [0→3] 与 [3→6]；SAP2000 水平杆局部轴：u=+X, v=+Z, w=-Y。
  // 单元 1 的 j 端释放 rw（绕 w 局部转角 0.01 rad，使竖向切线偏折），单元 2 i 端刚接（转角 0）。
  const localRotation = 0.01
  const element1 = [...ZERO_END, 0, 0, 0, 0, 0, localRotation]
  const element2 = [...ZERO_END, ...ZERO_END]
  const endTable = table([
    { id: 1, values: element1 },
    { id: 2, values: element2 },
  ])
  const { index, error } = buildEndDisplacementIndex(endTable)
  assert.equal(error, null)
  assert.ok(index)

  const segment1 = index.get(1)
  const segment2 = index.get(2)
  const curve1 = elementEndCurve([0, 0, 0], [3, 0, 0], endTable.values, 100, () => {}, segment1.start)
  const curve2 = elementEndCurve([3, 0, 0], [6, 0, 0], endTable.values, 100, () => {}, segment2.start)
  assert.ok(curve1 && curve2)

  // 共享结点处端点位置相同：释放的是转角，不是平动。
  close(curve1.p1, curve2.p0, 1e-12, '共享点')
  // 释放端（单元 1 的 j）切线含 z 分量；单元 2 刚接端切线沿 +X。
  assert.ok(Math.abs(curve1.m1[2]) > 1e-6, `铰端切线应有 z 分量，实际 ${curve1.m1[2]}`)
  assert.ok(Math.abs(curve2.m0[2]) < 1e-12, `刚接端切线应水平，实际 ${curve2.m0[2]}`)
  assert.notDeepEqual(curve1.m1, curve2.m0, '共享点两侧切线必须不同（折角）')
})

test('无端位移字段：单元端位移索引为 null，旧结点路径不受影响', () => {
  const { index, error } = buildEndDisplacementIndex(undefined)
  assert.equal(index, null)
  assert.equal(error, null, '缺字段是正常路径，不该告警')
  // 旧路径的纯函数仍是同一实现：未变形杆轴 + 结点转角。
  // （回归断言：T74 的门式刚架跨中"同转角同切线"结论仍成立。）
  const left = globalEndState(
    [...ZERO_END, 0, 0, 0, 0, 0.01, 0],
    frameAxes([0, 0, 0], [3, 0, 0]),
  )
  assert.ok(left)
  close(left.rotation[1], [0, 0, 0.01], 1e-15, 'j 端全局转角（v=+Z）')
})

test('变截面分段：i 端释放只作用首段、j 端只作用末段（按单元 id / start 取）', () => {
  // 三段的局部 12 元组各不相同：首段 i 端有 du 回代位移，末段 j 端有 dv/rv 回代。
  const first = [0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  const middle = [...ZERO_END, ...ZERO_END]
  const last = [0, 0, 0, 0, 0, 0, 0, 0.1, 0, 0, 0.02, 0]
  const endTable = table([
    { id: 10, values: first },
    { id: 11, values: middle },
    { id: 12, values: last },
  ])
  const { index, error } = buildEndDisplacementIndex(endTable)
  assert.equal(error, null)
  assert.ok(index)
  assert.deepEqual(
    [index.get(10).start, index.get(11).start, index.get(12).start],
    [0, 12, 24],
  )
  // 首段 i 端：局部 du=0.5 → 全局 (0.5,0,0)（u=+X）。
  const firstCurve = elementEndCurve([0, 0, 0], [2, 0, 0], endTable.values, 1, () => {}, index.get(10).start)
  close(firstCurve.p0, [0.5, 0, 0], 1e-15, '首段 i 端')
  close(firstCurve.p1, [2, 0, 0], 1e-15, '首段 j 端刚接 → 不动')
  // 末段 j 端：局部 dv=0.1 → 全局 (0,0,0.1)（v=+Z）。
  const lastCurve = elementEndCurve([4, 0, 0], [6, 0, 0], endTable.values, 1, () => {}, index.get(12).start)
  close(lastCurve.p1, [6, 0, 0.1], 1e-15, '末段 j 端')
  // 中间段没有释放：两端都不动。
  const middleCurve = elementEndCurve([2, 0, 0], [4, 0, 0], endTable.values, 1, () => {}, index.get(11).start)
  close(middleCurve.p0, [2, 0, 0], 1e-15, '中段 i 端')
  close(middleCurve.p1, [4, 0, 0], 1e-15, '中段 j 端')
})

test('坏 CSR：偏移不连续 / 长度不符 / id 重复 → 整张不用并给可操作原因', () => {
  const badOffset = {
    values: [0, 0, 0],
    offsets: [0, 2, 1],
    elementIds: [1, 2],
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
  const first = buildEndDisplacementIndex(badOffset)
  assert.equal(first.index, null)
  assert.match(first.error, /端位移表/)
  assert.match(first.error, /回退/)

  const badTail = {
    values: new Float64Array(12),
    offsets: new Uint32Array([0]),
    elementIds: new Uint32Array([1]),
    bases: ['local'],
    types: ['frame3d'],
  }
  const second = buildEndDisplacementIndex(badTail)
  assert.equal(second.index, null)
  assert.match(second.error, /端位移表/)
  assert.match(second.error, /回退/)

  const duplicate = table([
    { id: 1, values: new Array(12).fill(0) },
    { id: 1, values: new Array(12).fill(0) },
  ])
  const third = buildEndDisplacementIndex(duplicate)
  assert.equal(third.index, null)
  assert.match(third.error, /端位移表/)
  assert.match(third.error, /回退/)

  // 坏元组（NaN / 长度不对）→ 单段不画，不抛。
  const warnings = []
  const nanTuple = new Array(12).fill(0)
  nanTuple[4] = Number.NaN
  assert.equal(
    elementEndCurve([0, 0, 0], [3, 0, 0], nanTuple, 100, (message) => warnings.push(message)),
    undefined,
  )
  assert.equal(elementEndCurve([0, 0, 0], [3, 0, 0], [0, 1, 2], 100), undefined)
  assert.ok(warnings.length > 0)
})

test('铰端弯矩图为零：释放端端力 Mw=0 → 弯矩采样在该端贴轴（不画假弯矩）', () => {
  // 局部 12 元组：i 端 Mw = 0（释放），j 端 Mw = 120；两端剪力对应 40。
  const values = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 120]
  const localEndForces = {
    values,
    offsets: [0, 12],
    elementIds: [1],
    bases: ['local'],
    types: ['frame3d'],
  }
  const sampled = forceViewFor(localEndForces, 1, 'momentW', 10)
  assert.ok(sampled.stations, `应有采样：${sampled.error ?? ''}`)
  assert.equal(sampled.stations[0].s, 0)
  assert.equal(Math.abs(sampled.stations[0].value), 0, '铰端 Mw 必须为 0')
  assert.notEqual(sampled.stations.at(-1).value, 0, '另一端仍应有弯矩（不是全零假图）')
})
