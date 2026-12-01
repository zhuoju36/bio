/**
 * 站采样与端力→截面内力换算单测。
 *
 * 关键算例：简支梁 L=6 m、均布 q=10 kN/m（向下）。端部剪力 ±30 kN、
 * 端弯矩 0。解析弯矩 Mz(x)=30x−5x² kN·m，跨中 45 kN·m。用端力 + 线荷载
 * 采样必须命中 45，而不是两端 0 的直线插值。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { frameAxes } from '@building-in-one/bio-struct-analysis'

import {
  combinationLineLoads,
  emptyDistributedLoad,
  sampleStationForces,
  sectionForcesFromTuple,
} from './stations.ts'

/** 简支梁：i/j 端局部端力。 */
const I_TUPLE = [0, 0, 30e3, 0, 0, 0, 0, 0, 30e3, 0, 0, 0]
const J_TUPLE = [0, 0, 30e3, 0, 0, 0, 0, 0, 30e3, 0, 0, 0]

test('端力元组 → 截面内力：i 端 N=−local[0]、My=−local[4]、Mz=−local[5]；j 端 N=+local[6]、My=+local[10]、Mz=+local[11]', () => {
  const tuple = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]
  const i = sectionForcesFromTuple(tuple, 'i')
  assert.deepEqual(i, { N: -10, Vy: 20, Vz: 30, T: 40, My: -50, Mz: -60 })
  const j = sectionForcesFromTuple(tuple, 'j')
  assert.deepEqual(j, { N: 70, Vy: -80, Vz: -90, T: 100, My: 110, Mz: 120 })
  assert.throws(() => sectionForcesFromTuple([1, 2, 3], 'i'), /至少 12/)
})

test('简支梁均布荷载：7 站、跨中 Mz=45 kN·m、两端 0、剪力线性', () => {
  const axes = frameAxes([0, 0, 0], [6, 0, 0])
  const load = { ...emptyDistributedLoad(), qz1: -10e3, qz2: -10e3, explicit: true }
  const outcome = sampleStationForces({
    length: 6,
    endForces: {
      i: sectionForcesFromTuple(I_TUPLE, 'i'),
      j: sectionForcesFromTuple(J_TUPLE, 'j'),
    },
    load,
  })
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason)
  assert.equal(outcome.stations.length, 7)
  assert.equal(outcome.hasSpanLoad, true)
  const mid = outcome.stations[3]!
  assert.ok(mid !== undefined)
  // 向下 qz 走局部 My（设计 Mx）；量值 45 kN·m，符号为负（节点力口径）。
  assert.ok(Math.abs(mid.Mx + 45e3) < 1e-6, `跨中设计 Mx=${mid.Mx}`)
  assert.ok(Math.abs(outcome.stations[0]!.Mx) < 1e-6)
  assert.ok(Math.abs(outcome.stations[6]!.Mx) < 1e-6)
  assert.ok(Math.abs(outcome.stations[0]!.Vz - 30e3) < 1e-6)
  assert.ok(Math.abs(outcome.stations[6]!.Vz + 30e3) < 1e-6)
  assert.ok(Math.abs(mid.My) < 1e-6, '弱轴 My（局部 Mz）为零')
  assert.ok(axes.e1[0] === 1)
})

test('自重残余推断：无显式线荷载时用端力差反推均布（简支梁仍闭合）', () => {
  const outcome = sampleStationForces({
    length: 6,
    endForces: {
      i: sectionForcesFromTuple(I_TUPLE, 'i'),
      j: sectionForcesFromTuple(J_TUPLE, 'j'),
    },
    load: emptyDistributedLoad(),
  })
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason)
  // 端力差给出 q_self：Vz_j−Vz_i = −60 kN → qz_self = −10 kN/m
  assert.ok(Math.abs(outcome.inferredLoad.qz1 + 10e3) < 1e-6)
  assert.ok(Math.abs(outcome.stations[3]!.Mx + 45e3) < 1e-6)
})

test('端力与分布荷载不自洽 → 显式失败并指出分量（不画假曲线）', () => {
  const badJ = [0, 0, 40e3, 0, 0, 0, 0, 0, 40e3, 0, 0, 0]
  const outcome = sampleStationForces({
    length: 6,
    endForces: {
      i: sectionForcesFromTuple(I_TUPLE, 'i'),
      j: sectionForcesFromTuple(badJ, 'j'),
    },
    load: { ...emptyDistributedLoad(), qz1: -10e3, qz2: -10e3, explicit: true },
  })
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.match(outcome.reason, /不自洽|解析值/)
})

test('非法长度/站数显式失败', () => {
  assert.equal(sampleStationForces({ length: 0, endForces: { i: sectionForcesFromTuple(I_TUPLE, 'i'), j: sectionForcesFromTuple(J_TUPLE, 'j') }, load: emptyDistributedLoad() }).ok, false)
  assert.equal(
    sampleStationForces({
      length: 6,
      endForces: { i: sectionForcesFromTuple(I_TUPLE, 'i'), j: sectionForcesFromTuple(J_TUPLE, 'j') },
      load: emptyDistributedLoad(),
      interiorStations: 99,
    }).ok,
    false,
  )
})

/* ───────────── 组合线荷载：只有 linear-add 能线性累加 ───────────── */

/** 最小文档：两条线荷载工况 + 一条组合（kind 由用例决定）。 */
function loadDocument(kind: 'linear-add' | 'envelope' | 'absolute-add' | 'srss') {
  return {
    patterns: [
      {
        id: 1,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -1000 }],
      },
      {
        id: 2,
        name: '活载',
        kind: 'live',
        loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -2000 }],
      },
    ],
    loadCases: [
      { name: 'D', type: 'linear-static', loads: [{ pattern: '恒载' }], spec: { type: 'linear-static' } },
      { name: 'L', type: 'linear-static', loads: [{ pattern: '活载' }], spec: { type: 'linear-static' } },
    ],
    loadCombinations: [{ name: 'C', kind, factors: { D: 1.2, L: 1.4 } }],
  } as unknown as Parameters<typeof combinationLineLoads>[0]
}

const LOAD_AXES = frameAxes([0, 0, 0], [6, 0, 0])

test('组合线荷载：linear-add 按系数线性累加（回归）', () => {
  const result = combinationLineLoads(loadDocument('linear-add'), 1, 'C', LOAD_AXES)
  assert.equal(result.failure, undefined)
  // 1.2×(−1000) + 1.4×(−2000) = −4000 N/m。
  assert.ok(Math.abs(result.load.qz1 + 4000) < 1e-12, `qz1=${result.load.qz1}`)
  assert.ok(Math.abs(result.load.qz2 + 4000) < 1e-12)
  assert.equal(result.load.explicit, true)
})

test('组合线荷载：envelope 不得直接线性累加 → 显式 failure，不返回假荷载', () => {
  const result = combinationLineLoads(loadDocument('envelope'), 1, 'C', LOAD_AXES)
  assert.ok(result.failure !== undefined, 'envelope 必须显式拒绝')
  assert.match(result.failure, /envelope/)
  assert.match(result.failure, /linear-add/)
  // 不返回"看起来能用"的线性累加结果。
  assert.equal(result.load.explicit, false)
  assert.equal(result.load.qz1, 0)
})

test('组合线荷载：absolute-add 同样显式拒绝（逐分量绝对值不是线荷载叠加）', () => {
  const result = combinationLineLoads(loadDocument('absolute-add'), 1, 'C', LOAD_AXES)
  assert.ok(result.failure !== undefined)
  assert.match(result.failure, /absolute-add/)
  assert.equal(result.load.explicit, false)
})

test('组合线荷载：srss 显式拒绝（频域组合不落到静力线荷载）', () => {
  const result = combinationLineLoads(loadDocument('srss'), 1, 'C', LOAD_AXES)
  assert.ok(result.failure !== undefined)
  assert.match(result.failure, /srss/)
})

test('组合线荷载：组合不存在时保留原行为（warning + 按无线荷载处理，不升级为 failure）', () => {
  const result = combinationLineLoads(loadDocument('linear-add'), 1, '不存在', LOAD_AXES)
  assert.equal(result.failure, undefined)
  assert.equal(result.load.explicit, false)
  assert.match(result.warnings.join('；'), /不在文档 loadCombinations/)
})
