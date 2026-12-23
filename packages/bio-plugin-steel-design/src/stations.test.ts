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
import type { AnalysisModel, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import {
  combinationLineLoads,
  emptyDistributedLoad,
  sampleStationForces,
  sectionForcesFromTuple,
} from './stations.ts'

/** 简支梁：i/j 端局部端力（SAP2000 u/v/w：竖向剪力在 Fv=[1]/[7]）。 */
const I_TUPLE = [0, 30e3, 0, 0, 0, 0, 0, 30e3, 0, 0, 0, 0]
const J_TUPLE = [0, 30e3, 0, 0, 0, 0, 0, 30e3, 0, 0, 0, 0]

test('端力元组 → 截面内力：i 端 N=−local[0]、T=−local[3]、Mv=−local[4]、Mw=−local[5]；j 端 N=+local[6]、T=+local[9]、Mv=+local[10]、Mw=+local[11]', () => {
  const tuple = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]
  const i = sectionForcesFromTuple(tuple, 'i')
  assert.deepEqual(i, { N: -10, Vv: 20, Vw: 30, T: -40, Mv: -50, Mw: -60 })
  const j = sectionForcesFromTuple(tuple, 'j')
  assert.deepEqual(j, { N: 70, Vv: -80, Vw: -90, T: 100, Mv: 110, Mw: 120 })
  assert.throws(() => sectionForcesFromTuple([1, 2, 3], 'i'), /至少 12/)
})

test('简支梁均布荷载：7 站、跨中 Mw=45 kN·m、两端 0、剪力线性', () => {
  const axes = frameAxes([0, 0, 0], [6, 0, 0])
  const load = { ...emptyDistributedLoad(), qv1: -10e3, qv2: -10e3, explicit: true }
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
  // 向下 qv 走局部 Mw（设计 Mx）；下翼缘受拉 Mw = +45 kN·m。
  assert.ok(Math.abs(mid.Mx - 45e3) < 1e-6, `跨中设计 Mx=${mid.Mx}`)
  assert.ok(Math.abs(outcome.stations[0]!.Mx) < 1e-6)
  assert.ok(Math.abs(outcome.stations[6]!.Mx) < 1e-6)
  assert.ok(Math.abs(outcome.stations[0]!.Vz - 30e3) < 1e-6)
  assert.ok(Math.abs(outcome.stations[6]!.Vz + 30e3) < 1e-6)
  assert.ok(Math.abs(mid.My) < 1e-6, '弱轴 My（局部 Mv）为零')
  assert.ok(axes.u[0] === 1)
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
  // 端力差给出 q_self：Vv_j−Vv_i = −60 kN → qv_self = −10 kN/m
  assert.ok(Math.abs(outcome.inferredLoad.qv1 + 10e3) < 1e-6)
  assert.ok(Math.abs(outcome.stations[3]!.Mx - 45e3) < 1e-6)
})

test('端力与分布荷载不自洽 → 显式失败并指出分量（不画假曲线）', () => {
  const badJ = [0, 40e3, 0, 0, 0, 0, 0, 40e3, 0, 0, 0, 0]
  const outcome = sampleStationForces({
    length: 6,
    endForces: {
      i: sectionForcesFromTuple(I_TUPLE, 'i'),
      j: sectionForcesFromTuple(badJ, 'j'),
    },
    load: { ...emptyDistributedLoad(), qv1: -10e3, qv2: -10e3, explicit: true },
  })
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.match(outcome.reason, /不自洽|解析值/)
})

test('轴力采样：轴向分布荷载 qu 沿杆长积分（不按两端轴力直线插值）', () => {
  // 固定-固定杆 L=6，三角形轴向荷载 qu1=0、qu2=30 kN/m（沿局部 +u）：
  // N_i=30 kN、N_j=−60 kN，N(x)=30k − 30k·x²/(2·6)；跨中 7.5 kN。
  // 只按两端直线插值会得到 −15 kN，且闭合检查（只看 x=L）抓不到这个错误。
  const iTuple = [-30e3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  const jTuple = [0, 0, 0, 0, 0, 0, -60e3, 0, 0, 0, 0, 0]
  const outcome = sampleStationForces({
    length: 6,
    endForces: {
      i: sectionForcesFromTuple(iTuple, 'i'),
      j: sectionForcesFromTuple(jTuple, 'j'),
    },
    load: { ...emptyDistributedLoad(), qu1: 0, qu2: 30e3, explicit: true },
  })
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason)
  const mid = outcome.stations[3]!
  assert.ok(Math.abs(mid.N - 7.5e3) < 1e-6, `跨中轴力 N=${mid.N}`)
})

test('轴力采样：无显式 qu 时按端力差反推均布轴向残余（竖杆自重不回归）', () => {
  // 端力 N_i=30 kN、N_j=−30 kN、L=6 → 反推均布 qu=+10 kN/m；N(x)=30k−10k·x。
  const iTuple = [-30e3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  const jTuple = [0, 0, 0, 0, 0, 0, -30e3, 0, 0, 0, 0, 0]
  const outcome = sampleStationForces({
    length: 6,
    endForces: {
      i: sectionForcesFromTuple(iTuple, 'i'),
      j: sectionForcesFromTuple(jTuple, 'j'),
    },
    load: emptyDistributedLoad(),
  })
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason)
  assert.ok(Math.abs(outcome.inferredLoad.qu1 - 10e3) < 1e-6, `qu=${outcome.inferredLoad.qu1}`)
  assert.ok(Math.abs(outcome.stations[3]!.N) < 1e-6, `跨中轴力 N=${outcome.stations[3]!.N}`)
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

/* ───────────── 组合跨间荷载：来源是派生后的 IR ElementLoad ───────────── */

/** 最小组合定义（kind 由用例决定）。 */
function loadDocument(kind: 'linear-add' | 'envelope' | 'absolute-add' | 'srss') {
  return {
    loadCombinations: [{ name: 'C', kind, factors: { D: 1.2, L: 1.4 } }],
  } as unknown as Pick<ProjectDocumentV8, 'loadCombinations'>
}

/** 最小派生模型：两条静力工况分别带 (i 端集度, j 端集度)。 */
function loadModel(
  cases: readonly unknown[] = [
    {
      name: 'D',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
    },
    {
      name: 'L',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      elementLoads: [{ element: 1, components: [0, -2000, 0, 0, 0, 0] }],
    },
  ],
): Pick<AnalysisModel, 'cases'> {
  return { cases } as unknown as Pick<AnalysisModel, 'cases'>
}

test('组合跨间荷载：linear-add 按系数叠加 IR ElementLoad（回归）', () => {
  const result = combinationLineLoads(loadDocument('linear-add'), loadModel(), 1, 'C')
  assert.equal(result.failure, undefined)
  // 1.2×(−1000) + 1.4×(−2000) = −4000 N/m；缺省 ramp = components（均布）。
  assert.ok(Math.abs(result.load.qv1 + 4000) < 1e-12, `qv1=${result.load.qv1}`)
  assert.ok(Math.abs(result.load.qv2 + 4000) < 1e-12)
  assert.equal(result.load.explicit, true)
})

test('组合跨间荷载：ramp 两端集度、多条 ElementLoad 与轴向分量都按分量叠加', () => {
  const document = {
    loadCombinations: [{ name: 'C', kind: 'linear-add', factors: { D: 1.2, L: 1.4 } }],
    // 文档线荷载故意保留，验证不再扫描文档模式、不会重复计入。
    patterns: [
      { id: 1, name: '恒载', kind: 'dead', loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -99999 }] },
    ],
    loadCases: [{ name: 'D', type: 'linear-static', loads: [{ pattern: '恒载' }], spec: { type: 'linear-static' } }],
  } as unknown as Pick<ProjectDocumentV8, 'loadCombinations'>
  const model = loadModel([
    {
      name: 'D',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      elementLoads: [
        { element: 1, components: [100, -1000, 300, 0, 0, 0], ramp: [50, -3000, 150, 0, 0, 0] },
        // 另一单元上的荷载不得串到本轮询的单元 1。
        { element: 2, components: [9000, 9000, 9000, 0, 0, 0] },
      ],
    },
    {
      name: 'L',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      elementLoads: [{ element: 1, components: [20, -500, -100, 0, 0, 0] }],
    },
  ])
  const result = combinationLineLoads(document, model, 1, 'C')
  assert.equal(result.failure, undefined)
  assert.ok(Math.abs(result.load.qu1 - (1.2 * 100 + 1.4 * 20)) < 1e-12, `qu1=${result.load.qu1}`)
  assert.ok(Math.abs(result.load.qu2 - (1.2 * 50 + 1.4 * 20)) < 1e-12, `qu2=${result.load.qu2}`)
  assert.ok(Math.abs(result.load.qv1 - (1.2 * -1000 + 1.4 * -500)) < 1e-12, `qv1=${result.load.qv1}`)
  assert.ok(Math.abs(result.load.qv2 - (1.2 * -3000 + 1.4 * -500)) < 1e-12, `qv2=${result.load.qv2}`)
  assert.ok(Math.abs(result.load.qw1 - (1.2 * 300 + 1.4 * -100)) < 1e-12, `qw1=${result.load.qw1}`)
  assert.ok(Math.abs(result.load.qw2 - (1.2 * 150 + 1.4 * -100)) < 1e-12, `qw2=${result.load.qw2}`)
})

test('组合跨间荷载：多单元构件逐段取自己的 ramp（不被第一段覆盖）', () => {
  const document = {
    loadCombinations: [{ name: 'C', kind: 'linear-add', factors: { D: 1 } }],
  } as unknown as Pick<ProjectDocumentV8, 'loadCombinations'>
  const model = loadModel([
    {
      name: 'D',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      elementLoads: [
        { element: 1, components: [0, -1000, 0, 0, 0, 0], ramp: [0, -2000, 0, 0, 0, 0] },
        { element: 2, components: [0, -3000, 0, 0, 0, 0], ramp: [0, 0, 0, 0, 0, 0] },
      ],
    },
  ])
  const first = combinationLineLoads(document, model, 1, 'C')
  const second = combinationLineLoads(document, model, 2, 'C')
  assert.equal(first.failure, undefined)
  assert.equal(second.failure, undefined)
  assert.deepEqual([first.load.qv1, first.load.qv2], [-1000, -2000])
  assert.deepEqual([second.load.qv1, second.load.qv2], [-3000, 0])
})

test('组合跨间荷载：含反应谱的 linear-add 只取静力工况的 S 荷载（RSA 工况跳过）', () => {
  const document = {
    loadCombinations: [{ name: 'C', kind: 'linear-add', factors: { D: 1, RSA1: 1 } }],
  } as unknown as Pick<ProjectDocumentV8, 'loadCombinations'>
  const model = loadModel([
    {
      name: 'D',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
    },
    {
      name: 'RSA1',
      type: 'response-spectrum',
      spec: { type: 'response-spectrum' },
      elementLoads: [{ element: 1, components: [0, -99999, 0, 0, 0, 0] }],
    },
  ])
  const result = combinationLineLoads(document, model, 1, 'C')
  assert.equal(result.failure, undefined)
  assert.ok(Math.abs(result.load.qv1 + 1000) < 1e-12, `qv1=${result.load.qv1}`)
})

test('组合跨间荷载：工况不在派生模型的工况表 → 显式 failure（不回退扫描文档荷载样式）', () => {
  const result = combinationLineLoads(loadDocument('linear-add'), loadModel([]), 1, 'C')
  assert.ok(result.failure !== undefined)
  assert.match(result.failure, /不在派生模型|工况表/)
  assert.equal(result.load.explicit, false)
})

test('组合跨间荷载：分布力矩分量显式拒绝（不静默忽略）', () => {
  const model = loadModel([
    {
      name: 'D',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      elementLoads: [{ element: 1, components: [0, 0, 0, 100, 0, 0] }],
    },
    {
      name: 'L',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      elementLoads: [],
    },
  ])
  const result = combinationLineLoads(loadDocument('linear-add'), model, 1, 'C')
  assert.ok(result.failure !== undefined)
  assert.match(result.failure, /分布力矩/)
})

test('组合线荷载：envelope 不得直接线性累加 → 显式 failure，不返回假荷载', () => {
  const result = combinationLineLoads(loadDocument('envelope'), loadModel(), 1, 'C')
  assert.ok(result.failure !== undefined, 'envelope 必须显式拒绝')
  assert.match(result.failure, /envelope/)
  assert.match(result.failure, /linear-add/)
  // 不返回"看起来能用"的线性累加结果。
  assert.equal(result.load.explicit, false)
  assert.equal(result.load.qv1, 0)
})

test('组合线荷载：absolute-add 同样显式拒绝（逐分量绝对值不是线荷载叠加）', () => {
  const result = combinationLineLoads(loadDocument('absolute-add'), loadModel(), 1, 'C')
  assert.ok(result.failure !== undefined)
  assert.match(result.failure, /absolute-add/)
  assert.equal(result.load.explicit, false)
})

test('组合线荷载：srss 显式拒绝（频域组合不落到静力线荷载）', () => {
  const result = combinationLineLoads(loadDocument('srss'), loadModel(), 1, 'C')
  assert.ok(result.failure !== undefined)
  assert.match(result.failure, /srss/)
})

test('组合线荷载：组合不存在时保留原行为（warning + 按无线荷载处理，不升级为 failure）', () => {
  const result = combinationLineLoads(loadDocument('linear-add'), loadModel(), 1, '不存在')
  assert.equal(result.failure, undefined)
  assert.equal(result.load.explicit, false)
  assert.match(result.warnings.join('；'), /不在文档 loadCombinations/)
})
