/**
 * 整体平衡校核的决策点。
 *
 * 旧 `results.js` 的 `equilibrium()` 只能通过挂载面板来验证；把它抽成纯函数后，
 * 这里直接钉住三件事：
 * - 平衡 / 不平衡的判定与最大残差；
 * - **缺数据返回 undefined**（不造 0，不把“读不到”伪装成“平衡通过”）；
 * - 文档 → 荷载的展开：工况 / 组合系数、构件端点锚定、以及“线/面/温度/自重”
 *   这些当前算不了的情况必须显式拒绝，而不是给个假 ✅。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  balanceCheck,
  collectAppliedLoads,
  collectReactions,
  sumForceBalance,
} from './balance.js'

/** 一条六自由度反力。 */
function reaction(fx, fy, fz, mx = 0, my = 0, mz = 0) {
  return [fx, fy, fz, mx, my, mz]
}

/** 门式刚架的文档：两个支座结点、跨中竖向恒载、柱顶水平风载。 */
function portalDocument() {
  return {
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
      { id: 3, coords: [3, 0, 4] },
      { id: 4, coords: [6, 0, 4] },
      { id: 5, coords: [6, 0, 0] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2] },
      { id: 2, kind: 'frame', joints: [2, 3] },
      { id: 3, kind: 'frame', joints: [3, 4] },
      { id: 4, kind: 'frame', joints: [5, 4] },
    ],
    patterns: [
      {
        id: 10,
        name: '恒载样式',
        loads: [{ kind: 'nodal', joint: 3, components: { fz: -60_000 } }],
      },
      {
        id: 11,
        name: '风载样式',
        loads: [{ kind: 'nodal', joint: 2, components: { fx: 30_000 } }],
      },
    ],
    loadCases: [
      { id: 12, name: '恒载', patterns: [{ patternId: 10, factor: 1 }] },
      { id: 13, name: '风载', patterns: [{ patternId: 11, factor: 1 }] },
    ],
    loadCombinations: [
      {
        id: 14,
        name: '基本组合',
        kind: 'fundamental',
        factors: [
          { caseId: 12, factor: 1.2 },
          { caseId: 13, factor: 1.4 },
        ],
      },
    ],
  }
}

/** 与 `portalDocument()` 的恒载对应的解：两个柱脚各 30 kN 竖向反力。 */
function portalSolution(caseName, reactions, dofs = 6) {
  const combination = caseName === '基本组合'
  return {
    dofs,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 4] },
      { id: 3, coords: [6, 0, 0] },
    ],
    cases: combination ? {} : { [caseName]: { kind: 'static', reactions } },
    combinations: combination ? { [caseName]: { reactions } } : {},
  }
}

test('sumForceBalance：反力与荷载合力为零 → ok', () => {
  const check = sumForceBalance({
    reactions: [
      { at: [0, 0, 0], f: [0, 0, 30_000] },
      { at: [6, 0, 0], f: [0, 0, 30_000] },
    ],
    loads: [{ at: [3, 0, 0], f: [0, 0, -60_000] }],
    tolerance: 1e-6,
  })
  assert.notEqual(check, undefined)
  assert.equal(check.ok, true)
  assert.equal(check.fx, 0)
  assert.equal(check.fy, 0)
  assert.equal(check.fz, 0)
  assert.equal(check.mz, 0)
  assert.ok(check.residual < 1e-9, `残差应接近 0，实际 ${check.residual}`)
})

test('sumForceBalance：不平衡 → ok=false 且给出最大残差', () => {
  const check = sumForceBalance({
    reactions: [{ at: [0, 0, 0], f: [100, 0, 0] }],
    loads: [],
    tolerance: 1e-6,
  })
  assert.equal(check.ok, false)
  assert.equal(check.fx, 100)
  assert.equal(check.residual, 100)
})

test('sumForceBalance：绕 Z 的力矩（x·fy − y·fx）也进残差', () => {
  const check = sumForceBalance({
    reactions: [],
    loads: [{ at: [2, 0, 0], f: [0, 100, 0] }],
    tolerance: 1e-6,
  })
  assert.equal(check.ok, false)
  assert.equal(check.mz, 200)
  assert.equal(check.residual, 200)
})

test('sumForceBalance：集中力矩 mz 直接叠加', () => {
  const check = sumForceBalance({
    reactions: [{ at: [0, 0, 0], f: [0, 0, 0], mz: 5000 }],
    loads: [{ at: [0, 0, 0], f: [0, 0, 0], mz: -5000 }],
    tolerance: 1e-6,
  })
  assert.equal(check.ok, true)
  assert.equal(check.mz, 0)
})

test('sumForceBalance：缺反力/荷载数组 → undefined（缺 ≠ 零）', () => {
  assert.equal(sumForceBalance(), undefined)
  assert.equal(sumForceBalance({ reactions: [], loads: undefined }), undefined)
  assert.equal(sumForceBalance({ reactions: undefined, loads: [] }), undefined)
  assert.equal(sumForceBalance({ reactions: [{ at: [0, 0, 0] }], loads: [] }), undefined)
})

test('sumForceBalance：NaN / 非法容差 → undefined，而不是静默跳过', () => {
  assert.equal(
    sumForceBalance({
      reactions: [{ at: [0, 0, 0], f: [Number.NaN, 0, 0] }],
      loads: [],
    }),
    undefined,
  )
  assert.equal(
    sumForceBalance({ reactions: [], loads: [], tolerance: Number.NaN }),
    undefined,
  )
  assert.equal(sumForceBalance({ reactions: [], loads: [], tolerance: -1 }), undefined)
})

test('sumForceBalance：两边都是空数组 = 零平衡，不是“缺数据”', () => {
  const check = sumForceBalance({ reactions: [], loads: [], tolerance: 1e-6 })
  assert.equal(check.ok, true)
  assert.equal(check.residual, 0)
})

test('collectReactions：按结点顺序读 6 自由度反力，mz 取第 6 个分量', () => {
  const { entries } = collectReactions({
    caseResult: {
      reactions: [...reaction(0, 0, 30_000, 0, 0, 12_000), ...reaction(0, 0, 30_000, 0, 0, -12_000)],
    },
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
  })
  assert.deepEqual(entries, [
    { at: [0, 0, 0], f: [0, 0, 30_000], mz: 12_000 },
    { at: [6, 0, 0], f: [0, 0, 30_000], mz: -12_000 },
  ])
})

test('collectReactions：dofs=3 时没有反力矩，mz 是真 0', () => {
  const { entries } = collectReactions({
    caseResult: { reactions: reaction(0, 0, 30_000).slice(0, 3) },
    dofs: 3,
    nodes: [{ id: 1, coords: [0, 0, 0] }],
  })
  assert.deepEqual(entries, [{ at: [0, 0, 0], f: [0, 0, 30_000], mz: 0 }])
})

test('collectReactions：缺数组 / 长度不足 / 坏自由度 / 坏坐标都报 problem，不抛异常', () => {
  const nodes = [{ id: 1, coords: [0, 0, 0] }]
  assert.match(collectReactions({ caseResult: {}, dofs: 6, nodes }).problem, /没有反力数组/)
  assert.match(
    collectReactions({ caseResult: { reactions: [0, 0, 0] }, dofs: 6, nodes }).problem,
    /长度 3 小于/,
  )
  assert.match(
    collectReactions({ caseResult: { reactions: reaction(0, 0, 0) }, dofs: 2, nodes }).problem,
    /自由度是 2/,
  )
  assert.match(
    collectReactions({
      caseResult: { reactions: reaction(0, 0, 0) },
      dofs: 6,
      nodes: [{ id: 1, coords: [0, Number.NaN, 0] }],
    }).problem,
    /坐标不是有限三维向量/,
  )
})

test('collectAppliedLoads：工况按构件端点展开，荷载作用点来自构件控制点', () => {
  const { entries } = collectAppliedLoads(portalDocument(), '恒载')
  assert.deepEqual(entries, [{ at: [3, 0, 4], f: [0, 0, -60_000], mz: 0 }])
})

test('collectAppliedLoads：组合 = 工况 × 系数，样式系数再相乘', () => {
  const { entries } = collectAppliedLoads(portalDocument(), '基本组合')
  assert.deepEqual(entries, [
    { at: [3, 0, 4], f: [0, 0, -72_000], mz: 0 },
    { at: [0, 0, 4], f: [42_000, 0, 0], mz: 0 },
  ])
})

test('collectAppliedLoads：面/线/温度荷载显式拒绝（当前只能校核结点荷载）', () => {
  const plate = {
    members: [{ id: 1, kind: 'surface', joints: [1, 2, 3, 4] }],
    patterns: [
      {
        id: 10,
        name: '面荷载样式',
        loads: [{ kind: 'surface', member: 1, direction: 'global-Z', q: 10_000 }],
      },
    ],
    loadCases: [{ id: 12, name: '面荷载', patterns: [{ patternId: 10, factor: 1 }] }],
    loadCombinations: [],
  }
  assert.match(collectAppliedLoads(plate, '面荷载').problem, /surface/)
})

test('collectAppliedLoads：含自重时显式拒绝，避免把“没算的力”当成不平衡', () => {
  const document = portalDocument()
  document.patterns[0].selfWeightMultiplier = 1
  assert.match(collectAppliedLoads(document, '恒载').problem, /自重/)
})

test('collectAppliedLoads：缺成员 / 缺样式 / 未知工况 / 坏文档都报 problem，不抛异常', () => {
  const missingMember = portalDocument()
  missingMember.patterns[0].loads[0].joint = 99
  assert.match(collectAppliedLoads(missingMember, '恒载').problem, /joint 99/)

  const missingPattern = portalDocument()
  missingPattern.loadCases[0].patterns[0].patternId = 99
  assert.match(collectAppliedLoads(missingPattern, '恒载').problem, /样式 #99 不存在/)

  assert.match(collectAppliedLoads(portalDocument(), '不存在').problem, /找不到工况或组合/)
  assert.match(collectAppliedLoads(null, '恒载').problem, /读不到文档/)
  assert.match(collectAppliedLoads(portalDocument(), undefined).problem, /尚未选择工况/)
  assert.match(
    collectAppliedLoads({ members: [], patterns: [], loadCases: [], loadCombinations: [] }, '恒载')
      .problem,
    /找不到工况或组合/,
  )
})

test('balanceCheck：恒载工况 + 两柱脚反力 → 平衡', () => {
  const solution = portalSolution('恒载', [
    ...reaction(0, 0, 30_000),
    ...reaction(0, 0, 0),
    ...reaction(0, 0, 30_000),
  ])
  const check = balanceCheck({
    solution,
    geometry: { nodes: solution.nodes },
    document: portalDocument(),
    caseName: '恒载',
  })
  assert.equal(check.ok, true)
  assert.equal(check.fx, 0)
  assert.equal(check.fz, 0)
  assert.equal(check.mz, 0)
  assert.ok(check.tolerance > 0)
})

test('balanceCheck：组合工况按 1.2/1.4 展开后仍平衡', () => {
  const solution = portalSolution('基本组合', [
    ...reaction(-42_000, 0, 36_000),
    ...reaction(0, 0, 0),
    ...reaction(0, 0, 36_000),
  ])
  const check = balanceCheck({
    solution,
    geometry: { nodes: solution.nodes },
    document: portalDocument(),
    caseName: '基本组合',
  })
  assert.equal(check.ok, true)
})

test('balanceCheck：没有解 / 没有该工况 / 读不到文档 → problem（不给假 0）', () => {
  assert.match(balanceCheck({}).problem, /尚未求解/)
  assert.match(
    balanceCheck({
      solution: { dofs: 6, nodes: [], cases: {}, combinations: {} },
      document: portalDocument(),
      caseName: '恒载',
    }).problem,
    /没有工况「恒载」/,
  )
  const solution = portalSolution('恒载', [
    ...reaction(0, 0, 30_000),
    ...reaction(0, 0, 0),
    ...reaction(0, 0, 30_000),
  ])
  assert.match(
    balanceCheck({ solution, document: null, caseName: '恒载' }).problem,
    /读不到文档/,
  )
})

test('balanceCheck：给定容差时直接采用，不被荷载量级放大', () => {
  const solution = portalSolution('恒载', [
    ...reaction(0, 0, 29_999),
    ...reaction(0, 0, 0),
    ...reaction(0, 0, 30_000),
  ])
  const check = balanceCheck({
    solution,
    document: portalDocument(),
    caseName: '恒载',
    tolerance: 0.5,
  })
  assert.equal(check.ok, false)
  assert.equal(check.tolerance, 0.5)
  assert.equal(check.residual, 1)
})
