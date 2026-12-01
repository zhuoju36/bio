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
