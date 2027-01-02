/**
 * 荷载显示层展开 + 端力后处理的单元测试。
 *
 * 这些函数决定"箭头画几条、指向哪、标签写什么、内力图从哪个端力分量来"——
 * 全是截图看不出来的逻辑，必须在 node 里钉住。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RESULT_FORCE_VIEWS,
  RESULT_VIEWS,
  arrowLength,
  buildEndForceIndex,
  buildMemberForceIndex,
  compressLinearStations,
  expandCaseLoads,
  forceViewFor,
  formatMagnitude,
  hasResultOverlay,
  internalForceSamples,
  isForceView,
  localElementEndForces,
  loadLabel,
  maxLoadMagnitudes,
  memberDirectionVector,
  memberLineLoads,
  nodalForceVector,
  nodalLoadForceVector,
  plateDirectionVector,
  resolveNodalPoint,
  sectionForcesFromTuple,
  selfWeightEntries,
  selfWeightEntriesForMultiplier,
  splitStationsAtZero,
} from './loads.js'
import { memberBasis } from './geometry.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

const closeVec = (actual, expected, tolerance = 1e-9) => {
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < expected.length; index += 1) {
    close(actual[index], expected[index], tolerance)
  }
}

/** 门式刚架风格的最小文档：一个结点荷载、一个线荷载、一个面荷载、一个组合。 */
function fixtureDocument() {
  return {
    patterns: [
      {
        id: 10,
        name: '恒载样式',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [{ kind: 'nodal', joint: 3, components: { fz: -60_000 } }],
      },
      {
        id: 11,
        name: '风载样式',
        kind: 'wind',
        loads: [
          { kind: 'line', member: 1, direction: 'local-w', q: 5000 },
          { kind: 'surface', member: 3, direction: 'global-Z', q: 2000 },
        ],
      },
    ],
    loadCases: [
      { id: 12, name: '恒载', patterns: [{ patternId: 10, factor: 1 }] },
      { id: 13, name: '风载', patterns: [{ patternId: 11, factor: 1.5 }] },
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
    frameSections: [{ id: 7, name: '截面 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    materials: [{ id: 5, name: 'C30', kind: 'concrete', E: 3e10, density: 2500 }],
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
      { id: 3, coords: [3, 0, 4] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 7, materialId: 5 },
      { id: 2, kind: 'frame', joints: [2, 3], sectionId: 7, materialId: 5 },
    ],
  }
}

test('expandCaseLoads：直接选工况时只乘样式引用系数', () => {
  const expanded = expandCaseLoads(fixtureDocument(), '风载')
  assert.equal(expanded.kind, 'case')
  assert.equal(expanded.error, null)
  assert.equal(expanded.entries.length, 2)
  assert.equal(expanded.entries[0].factor, 1.5)
  assert.equal(expanded.entries[0].load.kind, 'line')
  assert.equal(expanded.entries[1].factor, 1.5)
  assert.equal(expanded.entries[1].load.kind, 'surface')
})

test('expandCaseLoads：组合系数 × 工况系数，缺省引用系数按 1', () => {
  const expanded = expandCaseLoads(fixtureDocument(), '基本组合')
  assert.equal(expanded.kind, 'combination')
  assert.equal(expanded.error, null)
  assert.equal(expanded.entries.length, 3)
  // 恒载：1 × 1.2
  close(expanded.entries[0].factor, 1.2)
  // 风载：样式系数 1.5 × 组合系数 1.4
  close(expanded.entries[1].factor, 2.1)
  close(expanded.entries[2].factor, 2.1)
  // 自重系数同样按系数累加（1 × 1.2）
  close(expanded.selfWeightMultiplier, 1.2)
})

test('expandCaseLoads：缺工况/缺样式都返回可操作错误，不抛异常', () => {
  const missing = expandCaseLoads(fixtureDocument(), '不存在的工况')
  assert.equal(missing.entries.length, 0)
  assert.match(missing.error, /不在文档/)
  assert.match(missing.error, /可用/)

  const broken = fixtureDocument()
  broken.loadCases[0].patterns.push({ patternId: 999, factor: 1 })
  const expanded = expandCaseLoads(broken, '恒载')
  assert.match(expanded.error, /#999/)

  // 畸形输入：不是对象、缺字段、样式不是数组
  assert.match(expandCaseLoads(null, '恒载').error, /尚未读取/)
  assert.match(expandCaseLoads({ patterns: {} }, '恒载').error, /不在文档/)
  assert.match(expandCaseLoads(fixtureDocument(), null).error, /没有选中/)
  assert.doesNotThrow(() => expandCaseLoads({ loadCases: [null], patterns: [null] }, 'x'))
})

test('expandCaseLoads：AI 只加荷载样式时，不把样式名误报成"当前结果缺引用"', () => {
  // 用户刚让 AI 建了样式「恒载」，文档里还没有任何工况/组合：
  // 视口的当前工况名可能仍是上一份文档留下的「恒载」。
  const patternOnly = {
    patterns: [{ id: 10, name: '恒载', kind: 'dead', loads: [] }],
    loadCases: [],
    loadCombinations: [],
  }
  const expanded = expandCaseLoads(patternOnly, '恒载')
  assert.equal(expanded.code, 'missing-selection')
  assert.doesNotMatch(expanded.error, /当前结果/)
  assert.match(expanded.error, /是荷载样式/)
  assert.match(expanded.error, /新建荷载工况/)
  assert.equal(expanded.entries.length, 0)

  // 没有选中（AI 加样式后 store 已把悬空的 caseName 清成 null）是另一种状态：
  // 中性提示，不能被当成"结果坏了"。
  const noSelection = expandCaseLoads(patternOnly, null)
  assert.equal(noSelection.code, 'no-selection')
  assert.match(noSelection.error, /没有选中/)
  assert.doesNotMatch(noSelection.error, /当前结果/)
})

test('memberDirectionVector / plateDirectionVector：局部与全局方向', () => {
  const basis = {
    axis: [1, 0, 0],
    height: [0, 0, 1],
    width: [0, -1, 0],
  }
  closeVec(memberDirectionVector('local-u', basis), [1, 0, 0])
  closeVec(memberDirectionVector('local-v', basis), [0, 0, 1])
  closeVec(memberDirectionVector('local-w', basis), [0, -1, 0])
  closeVec(memberDirectionVector('global-Z', basis), [0, 0, 1])
  // `gravity` 与 `global-Z` 不是别名：方向向量相反（q > 0 向下）。
  closeVec(memberDirectionVector('gravity', basis), [0, 0, -1])
  assert.equal(memberDirectionVector('diagonal', basis), null)
  assert.equal(memberDirectionVector('local-v', null), null)

  const axes = {
    u: [1, 0, 0],
    v: [0, 1, 0],
    w: [0, 0, 1],
  }
  closeVec(plateDirectionVector('local-w', axes), [0, 0, 1])
  closeVec(plateDirectionVector('global-X', axes), [1, 0, 0])
  closeVec(plateDirectionVector('gravity', axes), [0, 0, -1])
  assert.equal(plateDirectionVector('unknown', axes), null)
})

test('nodalForceVector：力与力矩分量分开，非法分量按 0', () => {
  const vector = nodalForceVector({ fx: 30_000, fz: -40_000, my: 12 })
  closeVec(vector.force, [30_000, 0, -40_000])
  closeVec(vector.moment, [0, 12, 0])
  close(vector.magnitude, 50_000)
  const dirty = nodalForceVector({ fx: Number.NaN, fz: 1 })
  closeVec(dirty.force, [0, 0, 1])
})

test('resolveNodalPoint：按 joint id 取坐标，坏引用返回 null', () => {
  const document = fixtureDocument()
  closeVec(resolveNodalPoint({ joint: 3 }, document), [3, 0, 4])
  closeVec(resolveNodalPoint({ joint: 2 }, document), [0, 0, 4])
  assert.equal(resolveNodalPoint({ joint: 99 }, document), null)
  assert.equal(resolveNodalPoint({ joint: 2 }, null), null)
  // 旧 v6 的 member/end 形状不再解析：不按坐标猜。
  assert.equal(resolveNodalPoint({ member: 2, end: 'i' }, document), null)
})

test('formatMagnitude：按当前单位系统换算（缺省 kN-m）', () => {
  // 数值与单位都来自 units.js：换单位系统会同时改数值与单位符号。
  assert.equal(formatMagnitude(60_000, 'N'), '60 kN')
  assert.equal(formatMagnitude(-2500, 'N'), '-2.5 kN')
  assert.equal(formatMagnitude(500, 'N'), '0.5 kN')
  assert.equal(formatMagnitude(12_500, 'N/m'), '12.5 kN/m')
  assert.equal(formatMagnitude(0.5, 'N'), '0.0005 kN')
  assert.equal(formatMagnitude(0, 'N/m²'), '0 kN/m²')
  assert.equal(formatMagnitude(Number.NaN, 'N'), '—')
  assert.equal(formatMagnitude(125_000, 'N·m'), '125 kN·m')
})

test('loadLabel：结点力、线荷载、面荷载、温度与零荷载', () => {
  assert.equal(loadLabel({ kind: 'nodal', components: { fz: -60_000 } }, 1), '60 kN')
  // 组合系数 1.2：标签按放大后的值显示，与箭头长度同一口径
  assert.equal(loadLabel({ kind: 'nodal', components: { fz: -60_000 } }, 1.2), '72 kN')
  assert.equal(loadLabel({ kind: 'line', direction: 'local-v', q: 12_000 }, 1), 'q 12 kN/m')
  assert.equal(loadLabel({ kind: 'surface', direction: 'global-Z', q: 3500 }, 1), 'p 3.5 kN/m²')
  assert.equal(loadLabel({ kind: 'temperature', dtUniform: 15 }, 1), 'ΔT 15.0 K')
  assert.equal(loadLabel({ kind: 'nodal', components: { fz: 0 } }, 1), null)
  assert.equal(loadLabel({ kind: 'line', q: 0 }, 1), null)
  assert.equal(loadLabel(null, 1), null)
})

test('arrowLength：按相对大小线性缩放、夹紧、零荷载不画', () => {
  close(arrowLength(50, 100, 1), 0.5)
  close(arrowLength(100, 100, 1), 1)
  // 超过同类最大值时夹到最大长度，不会压过其他荷载
  close(arrowLength(200, 100, 1), 1)
  // 极小的荷载仍保留最小可见长度
  close(arrowLength(1, 100, 1, 0.08), 0.08)
  // 零荷载/零最大值/非法输入 → 0（视口据此不画箭头）
  assert.equal(arrowLength(0, 100, 1), 0)
  assert.equal(arrowLength(10, 0, 1), 0)
  assert.equal(arrowLength(Number.NaN, 100, 1), 0)
})

test('maxLoadMagnitudes：三类量纲分开归一化', () => {
  const expanded = expandCaseLoads(fixtureDocument(), '基本组合')
  const maxima = maxLoadMagnitudes(expanded.entries)
  close(maxima.nodal, 72_000)
  close(maxima.line, 10_500)
  close(maxima.surface, 4200)
})

test('selfWeightEntriesForMultiplier：荷载显示按样式展开时复用同一份自重换算', () => {
  const document = fixtureDocument()
  const members = document.members
  const fromCase = selfWeightEntries(document, '恒载', members)
  const fromMultiplier = selfWeightEntriesForMultiplier(
    document,
    fromCase.multiplier,
    members,
  )
  assert.deepEqual(fromMultiplier, fromCase, '同一系数下与工况入口逐项一致')
  // 样式入口的系数直接来自所选样式之和，不再乘工况/组合系数。
  const doubled = selfWeightEntriesForMultiplier(document, 2, members)
  assert.equal(doubled.multiplier, 2)
  assert.equal(doubled.entries[0].weight, fromCase.entries[0].weight * 2)
  // ≤0 / 非有限系数 → 不画，与旧函数一致。
  for (const bad of [0, -1, Number.NaN, 'x']) {
    assert.deepEqual(selfWeightEntriesForMultiplier(document, bad, members).entries, [])
  }
})

test('selfWeightEntries：按 A·L·ρ·系数 给每个构件一个相对重量', () => {
  const result = selfWeightEntries(fixtureDocument(), '恒载', fixtureDocument().members)
  close(result.multiplier, 1)
  assert.equal(result.entries.length, 2)
  const beam = result.entries.find((entry) => entry.memberId === 2)
  // 0.3 × 0.6 × 3m × 2500 kg/m³ × 1
  close(beam.weight, 0.3 * 0.6 * 3 * 2500)
  assert.equal(beam.densityKnown, true)
  // 没有自重的工况 → 空列表，不报错
  const noGravity = selfWeightEntries(fixtureDocument(), '风载', fixtureDocument().members)
  assert.equal(noGravity.entries.length, 0)
})

const END_FORCES = {
  // 12 元组：i 端 [N,Vv,Vw,T,Mv,Mw]，j 端 [N,Vv,Vw,T,Mv,Mw]。
  // 端力是"节点作用在单元上的力"，截面内力要换算符号（见下面的测试）。
  values: [-1000, 20, 5, -300, -120, -50, 1000, -20, -5, 300, 240, -30],
  offsets: [0, 12],
  elementIds: [7],
  bases: ['local'],
  types: ['frame3d'],
}

test('sectionForcesFromTuple：按 stress.ts / ADR-0021 的符号约定换算（含扭矩）', () => {
  const forces = sectionForcesFromTuple(END_FORCES.values)
  assert.notEqual(forces, null)
  close(forces.i.N, 1000)
  close(forces.i.Vv, 20)
  close(forces.i.Vw, 5)
  close(forces.i.T, 300)
  close(forces.i.Mv, 120)
  close(forces.i.Mw, 50)
  close(forces.j.N, 1000)
  close(forces.j.Vv, 20)
  close(forces.j.Vw, 5)
  // i 端 −local[3]、j 端 +local[9]：两端是**同一个**截面扭矩。
  close(forces.j.T, 300)
  close(forces.j.Mv, 240)
  close(forces.j.Mw, -30)
  // 长度不对/含 NaN 一律 null，不返回半个结果
  assert.equal(sectionForcesFromTuple([1, 2]), null)
  assert.equal(sectionForcesFromTuple([...END_FORCES.values.slice(0, 11), Number.NaN]), null)
})

test('sectionForcesFromTuple：扭矩 i 端取反、j 端正号（−local[3] = +local[9]）', () => {
  // 两个端力分量同为 +700：i 端必须变成 −700，否则同一构件的扭矩图会斜着走。
  const tuple = new Array(12).fill(0)
  tuple[3] = 700
  tuple[9] = 700
  const forces = sectionForcesFromTuple(tuple)
  close(forces.i.T, -700)
  close(forces.j.T, 700)
})

test('internalForceSamples：六类分量各自取对应端力，桩号含两端', () => {
  const expected = {
    N: [1000, 1000],
    Vv: [20, 20],
    Vw: [5, 5],
    T: [300, 300],
    Mv: [120, 240],
    Mw: [50, -30],
  }
  for (const [component, [first, last]] of Object.entries(expected)) {
    const sampled = internalForceSamples(END_FORCES, 7, component)
    assert.equal(sampled.error, null, `${component} 应能采样`)
    assert.equal(sampled.stations.length, 11)
    close(sampled.stations[0].s, 0)
    close(sampled.stations[0].value, first)
    close(sampled.stations[10].s, 1)
    close(sampled.stations[10].value, last)
    // 端力线性插值：中点 = 两端平均。
    close(sampled.stations[5].value, (first + last) / 2)
    close(sampled.maxAbs, Math.max(Math.abs(first), Math.abs(last)))
  }
})

test('internalForceSamples：非法分量给原因，不猜一个分量', () => {
  const sampled = internalForceSamples(END_FORCES, 7, 'Q')
  assert.equal(sampled.stations, null)
  assert.match(sampled.error, /没有分量 Q/)
  assert.equal(sampled.maxAbs, 0)
})

test('internalForceSamples：缺表/缺单元/口径不对都给原因', () => {
  assert.match(internalForceSamples(null, 7, 'Mw').error, /没有端力表/)
  assert.match(internalForceSamples(END_FORCES, 99, 'Mw').error, /没有单元/)
  const global = { ...END_FORCES, bases: ['global'], types: ['shell4'] }
  assert.match(internalForceSamples(global, 7, 'Mw').error, /口径/)
  const broken = { ...END_FORCES, offsets: [0] }
  assert.match(internalForceSamples(broken, 7, 'Mw').error, /不自洽/)
  const ok = localElementEndForces(END_FORCES, 7)
  assert.equal(ok.error, null)
  assert.equal(ok.tuple.length, 12)

  // B3-H5：frame3d-plastic / frame3d-corotational 的局部 12 元组同样按局部端力接受；
  // 但 bases='global' 时必须仍被拒绝。
  for (const type of ['frame3d-plastic', 'frame3d-corotational']) {
    const localTyped = { ...END_FORCES, bases: ['local'], types: [type] }
    const resolved = localElementEndForces(localTyped, 7)
    assert.equal(resolved.error, null, `${type} + local 应接受`)
    assert.equal(resolved.tuple.length, 12)
    const sampled = internalForceSamples(localTyped, 7, 'Mw')
    assert.equal(sampled.error, null)
    assert.equal(sampled.stations.length, 11)

    const globalTyped = { ...END_FORCES, bases: ['global'], types: [type] }
    assert.match(localElementEndForces(globalTyped, 7).error, /口径/)
  }
})

/* ───────────── 内力视图：分量 / 平面 / 符号（唯一口径） ───────────── */

function endForcesOf(tuple, elementId = 7) {
  return {
    values: tuple,
    offsets: [0, tuple.length],
    elementIds: [elementId],
    bases: ['local'],
    types: ['frame3d'],
  }
}

test('RESULT_FORCE_VIEWS / RESULT_VIEWS：六个内力视图的分量 / 平面 / 符号与用户裁决一致', () => {
  // 顺序就是 Ribbon 与设置里的顺序：弯矩 Mv、Mw → 剪力 Vv、Vw → 轴力 → 扭矩。
  assert.deepEqual(Object.keys(RESULT_FORCE_VIEWS), [
    'momentV',
    'momentW',
    'shearV',
    'shearW',
    'axial',
    'torsion',
  ])
  const expected = {
    momentV: { component: 'Mv', axis: 'width', sign: 1, label: '弯矩 M_v' },
    momentW: { component: 'Mw', axis: 'height', sign: -1, label: '弯矩 M_w' },
    shearV: { component: 'Vv', axis: 'height', sign: 1, label: '剪力 V_v' },
    shearW: { component: 'Vw', axis: 'width', sign: 1, label: '剪力 V_w' },
    axial: { component: 'N', axis: 'width', sign: 1, label: '轴力 N' },
    torsion: { component: 'T', axis: 'height', sign: 1, label: '扭矩 T' },
  }
  for (const [view, spec] of Object.entries(expected)) {
    assert.deepEqual(
      {
        component: RESULT_FORCE_VIEWS[view].component,
        axis: RESULT_FORCE_VIEWS[view].axis,
        sign: RESULT_FORCE_VIEWS[view].sign,
        label: RESULT_FORCE_VIEWS[view].label,
      },
      spec,
    )
    assert.ok(RESULT_FORCE_VIEWS[view].note.length > 0, `${view} 必须有底部说明的分类`)
  }
  // 扭矩必须在说明里声明"不表示受扭侧"（用户裁决）。
  assert.match(RESULT_FORCE_VIEWS.torsion.note, /不表示受扭侧/)
  // 视图枚举 = 原始模型（`none`）+ 6 个内力视图 + 变形 + 应力 + 框架应力
  // + 跨包结果云图（`resultColor`，P326）。模态/屈曲共用变形视图，无独立 mode。
  assert.deepEqual([...RESULT_VIEWS], [
    'none',
    'deformation',
    'momentV',
    'momentW',
    'shearV',
    'shearW',
    'axial',
    'torsion',
    'stress',
    'frameStress',
    'resultColor',
  ])
})

test('forceViewFor：六个视图按各自分量取采样并乘符号（表驱动，1 条覆盖 6 个）', () => {
  const cases = [
    ['momentV', 'Mv', 'width', 1, [120, 240]],
    ['momentW', 'Mw', 'height', -1, [-50, 30]],
    ['shearV', 'Vv', 'height', 1, [20, 20]],
    ['shearW', 'Vw', 'width', 1, [5, 5]],
    ['axial', 'N', 'width', 1, [1000, 1000]],
    ['torsion', 'T', 'height', 1, [300, 300]],
  ]
  for (const [view, component, axis, sign, [first, last]] of cases) {
    const sampled = forceViewFor(END_FORCES, 7, view)
    assert.equal(sampled.error, null, `${view} 应能采样`)
    assert.equal(sampled.component, component)
    assert.equal(sampled.axis, axis)
    assert.equal(sampled.sign, sign)
    close(sampled.stations[0].value, first)
    close(sampled.stations[10].value, last)
    close(sampled.maxAbs, Math.max(Math.abs(first), Math.abs(last)))
  }
})

test('forceViewFor：分量为 0 时仍返回采样（零线），不报错', () => {
  const table = endForcesOf(new Array(12).fill(0))
  for (const view of Object.keys(RESULT_FORCE_VIEWS)) {
    const sampled = forceViewFor(table, 7, view)
    assert.equal(sampled.error, null, `${view} 的零值不是错误`)
    assert.equal(sampled.stations.length, 11)
    assert.equal(sampled.maxAbs, 0)
    for (const station of sampled.stations) close(station.value, 0)
  }
})

test('forceViewFor：缺表/缺单元/未知视图都给原因', () => {
  assert.match(forceViewFor(null, 7, 'momentW').error, /没有端力表/)
  assert.match(forceViewFor(endForcesOf(new Array(12).fill(0)), 99, 'momentW').error, /没有单元/)
  const unknown = forceViewFor(END_FORCES, 7, 'shearU')
  assert.equal(unknown.stations, null)
  assert.match(unknown.error, /未知内力视图 shearU/)
  assert.match(unknown.error, /momentV/)
  // 原型键不能当视图：否则会拿到一个函数再读 .component。
  assert.equal(isForceView('momentV'), true)
  assert.equal(isForceView('deformation'), false)
  assert.equal(isForceView('toString'), false)
  assert.equal(isForceView(null), false)
})

test('hasResultOverlay：`none` 没有结果图层，其余结果视图都有（纯函数，不依赖 three）', () => {
  // 「原始模型」是正式视图：选中它时视口必须清空变形线 / 内力图 / 应力云图 /
  // 色标数据，且不写"暂无结果"——用纯函数钉住，视口只按它清空。
  assert.equal(hasResultOverlay('none'), false)
  // 「原始模型」不是内力图：新枚举值不能落进 RESULT_FORCE_VIEWS。
  assert.equal(isForceView('none'), false)
  const legacy = RESULT_VIEWS.filter((view) => view !== 'none')
  assert.deepEqual(legacy, [
    'deformation',
    'momentV',
    'momentW',
    'shearV',
    'shearW',
    'axial',
    'torsion',
    'stress',
    'frameStress',
    // P326：跨包结果云图（provider 由别的插件注册）也是"有结果图层"的视图。
    'resultColor',
  ])
  for (const view of legacy) {
    assert.equal(hasResultOverlay(view), true, `${view} 必须有结果图层`)
  }
  // store 白名单之外的值不认识：不画（而不是误画上一份结果）。
  assert.equal(hasResultOverlay('toString'), false)
  assert.equal(hasResultOverlay(null), false)
  assert.equal(hasResultOverlay(undefined), false)
})

/* ───────────── 端力表 / 显式采样表的一次性索引（O(1) 查表） ───────────── */

/**
 * 一次线性扫 + 一次索引查表，逐条比对结果。
 *
 * 这是这次性能改动的**决策点**：索引允许 O(1) 查表，但报告的错误、重复 id 的
 * 选择、口径判定必须与原来的 `find` / 线性扫完全一致，否则"快了"是以静默改
 * 语义为代价。
 */
function assertIndexedLookupMatchesScan(table, elementId) {
  const indexed = localElementEndForces(table, elementId, buildEndForceIndex(table))
  const scan = localElementEndForces(table, elementId)
  assert.deepEqual(indexed, scan, `单元 #${elementId} 的索引结果必须与线性扫一致`)
  return indexed
}

test('buildEndForceIndex：缺表/缺字段/长度不自洽的报错与线性扫逐字一致', () => {
  for (const table of [
    null,
    {},
    { ...END_FORCES, values: undefined },
    { ...END_FORCES, offsets: [0] },
    { ...END_FORCES, bases: [] },
    { ...END_FORCES, types: [] },
  ]) {
    const index = buildEndForceIndex(table)
    assert.deepEqual(localElementEndForces(table, 7, index), localElementEndForces(table, 7))
  }
})

test('buildEndForceIndex：存在的单元逐根一致，缺的单元报同一句原因', () => {
  const table = {
    values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
    offsets: [0, 12, 24],
    elementIds: [7, 9],
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
  const index = buildEndForceIndex(table)
  assert.equal(index.error, null)
  assertIndexedLookupMatchesScan(table, 7)
  assertIndexedLookupMatchesScan(table, 9)
  const missing = assertIndexedLookupMatchesScan(table, 8)
  assert.match(missing.error, /没有单元 #8/)
})

test('buildEndForceIndex：同一 elementId 重复时取第一条（与线性扫到即停一致）', () => {
  const table = {
    values: [...new Array(12).fill(1), ...new Array(12).fill(2)],
    offsets: [0, 12, 24],
    elementIds: [5, 5],
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
  const indexed = localElementEndForces(table, 5, buildEndForceIndex(table))
  const scan = localElementEndForces(table, 5)
  assert.deepEqual(indexed, scan)
  assert.deepEqual(indexed.tuple, new Array(12).fill(1))
})

test('buildEndForceIndex：口径不对的单元报同一句原因（索引不绕过判定）', () => {
  const table = { ...END_FORCES, bases: ['global'], types: ['shell4'] }
  const indexed = localElementEndForces(table, 7, buildEndForceIndex(table))
  const scan = localElementEndForces(table, 7)
  assert.deepEqual(indexed, scan)
  assert.match(indexed.error, /口径/)
})

test('buildMemberForceIndex：同构件多分量只取当前分量，缺分量保留旧数据', () => {
  // 旧数据（component 缺省）与新数据（带 component）混在一张表里：
  //  - memberId 1 同时有 Mz / My 两条 → 只取 Mz，不串味；
  //  - memberId 2 只有 My → 画 Mz 时找不到（不是拿 My 充数）；
  //  - memberId 3 的 Mz 缺 stations → 不可用；
  //  - memberId 4 有两条重复的 Mz → 取第一条（与 find 一致）。
  const memberForces = [
    { memberId: 1, component: 'Mz', stations: [{ s: 0, value: 10 }] },
    { memberId: 1, component: 'My', stations: [{ s: 0, value: 99 }] },
    { memberId: 2, component: 'My', stations: [{ s: 0, value: 20 }] },
    { memberId: 3, component: 'Mz', stations: null },
    { memberId: 4, component: 'Mz', stations: [{ s: 0, value: 40 }] },
    { memberId: 4, component: 'Mz', stations: [{ s: 0, value: 41 }] },
    { memberId: 5, stations: [{ s: 0, value: 50 }] },
    { memberId: 6, component: 'Mz', stations: [{ s: 0, value: 60 }] },
  ]
  const index = buildMemberForceIndex(memberForces, 'Mz')
  const find = (memberId) =>
    memberForces.find(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        item.memberId === memberId &&
        (item.component === undefined || item.component === 'Mz') &&
        Array.isArray(item.stations),
    )
  for (const memberId of [1, 2, 3, 4, 5, 6, 99]) {
    assert.deepEqual(index.get(memberId), find(memberId), `构件 #${memberId} 的索引必须与 find 一致`)
  }
  assert.equal(index.get(1).component, 'Mz')
  assert.equal(index.get(4).stations[0].value, 40)
  assert.equal(index.get(5).component, undefined)
  assert.equal(index.has(2), false)
  assert.equal(index.has(3), false)
})

test('buildMemberForceIndex：缺 stations / null / 非对象条目跳过，不抛异常', () => {
  const index = buildMemberForceIndex(
    [null, 7, { memberId: 1 }, { memberId: 2, stations: 'nope' }, { memberId: 3, stations: [] }],
    'Mz',
  )
  assert.equal(index.size, 1)
  assert.deepEqual(index.get(3).stations, [])
  // 非数组入参（老数据/坏数据）给空索引，而不是抛 TypeError。
  assert.equal(buildMemberForceIndex(null, 'Mz').size, 0)
})

/* ───────────── 线性内力图桩号压缩（外观等价的三角形削减） ───────────── */

function linearStations(first, last, count = 11) {
  return Array.from({ length: count }, (_, index) => {
    const s = index / (count - 1)
    return { s, value: first + (last - first) * s }
  })
}

test('compressLinearStations：同号线压成两个端点', () => {
  const dense = linearStations(-50, -30)
  const compressed = compressLinearStations(dense)
  assert.deepEqual(compressed, [dense[0], dense[10]])
})

test('compressLinearStations：符号翻转保留翻转前后的两个原桩号', () => {
  // -50 → +50：第 5 个桩号 s=0.5 恰好为 0（“正”），第 6 个为负；翻转在 4→5。
  const dense = linearStations(-50, 50)
  const compressed = compressLinearStations(dense)
  assert.deepEqual(
    compressed.map((station) => station.s),
    [0, 0.4, 0.5, 1],
  )
  // 端点/翻转点都来自原桩号（不另造 s=0.5 的解析零点之外的顶点）。
  for (const station of compressed) {
    assert.ok(dense.some((candidate) => candidate.s === station.s && candidate.value === station.value))
  }
})

test('compressLinearStations：零端点按 flagColor 的正号口径处理', () => {
  // 0 → +30：0 算正，全程同号 → 两端点。
  assert.deepEqual(
    compressLinearStations(linearStations(0, 30)).map((station) => station.s),
    [0, 1],
  )
  // 0 → −30：0 算正、之后为负 → 保留 0、0.1 两个原桩号，再压到末端。
  const compressed = compressLinearStations(linearStations(0, -30))
  assert.deepEqual(compressed.map((station) => station.s), [0, 0.1, 1])
})

test('compressLinearStations：不共线的采样原样返回（给非线性分布留退路）', () => {
  // 二次分布（跨间荷载的真实形状）：压缩会改变外形，必须原样返回。
  const curved = Array.from({ length: 11 }, (_, index) => {
    const s = index / 10
    return { s, value: 40 * (s - 0.5) ** 2 - 20 }
  })
  const compressed = compressLinearStations(curved)
  assert.equal(compressed.length, curved.length)
  assert.deepEqual(compressed, curved)
})

test('compressLinearStations：2 个及以下/畸形输入不抛异常', () => {
  const two = [
    { s: 0, value: 1 },
    { s: 1, value: 2 },
  ]
  assert.equal(compressLinearStations(two), two)
  assert.deepEqual(compressLinearStations(null), [])
  assert.deepEqual(compressLinearStations(undefined), [])
  const dirty = [{ s: 0, value: 1 }, null, { s: 0.5, value: Number.NaN }, { s: 1, value: 2 }]
  assert.deepEqual(compressLinearStations(dirty), [
    { s: 0, value: 1 },
    { s: 1, value: 2 },
  ])
})

test('compressLinearStations：同号 11 桩号的三角带顶点数从 22 降到 4', () => {
  // 外观等价的直接证据：同一根构件，压缩前后的旗面在两端与所有原桩号处重合，
  // 三角形数从 20 降到 2。
  const dense = linearStations(-50, -30)
  const compressed = compressLinearStations(dense)
  assert.equal(dense.length, 11)
  assert.equal(compressed.length, 2)
})

/* ───────────── 跨间线荷载：解析分布 / 闭包 / 零点 / 方向投影 ───────────── */

/** 由截面内力（stress.ts 口径）反构 12 元组，只填测试要用的分量。 */
function tupleFromSectionForces(i = {}, j = {}) {
  const tuple = new Array(12).fill(0)
  // i 端：N=−t[0]、Vv=t[1]、Vw=t[2]、T=−t[3]、Mv=−t[4]、Mw=−t[5]
  if (i.N !== undefined) tuple[0] = -i.N
  if (i.Vv !== undefined) tuple[1] = i.Vv
  if (i.Vw !== undefined) tuple[2] = i.Vw
  if (i.T !== undefined) tuple[3] = -i.T
  if (i.Mv !== undefined) tuple[4] = -i.Mv
  if (i.Mw !== undefined) tuple[5] = -i.Mw
  // j 端：N=t[6]、Vv=−t[7]、Vw=−t[8]、T=t[9]、Mv=t[10]、Mw=t[11]
  if (j.N !== undefined) tuple[6] = j.N
  if (j.Vv !== undefined) tuple[7] = -j.Vv
  if (j.Vw !== undefined) tuple[8] = -j.Vw
  if (j.T !== undefined) tuple[9] = j.T
  if (j.Mv !== undefined) tuple[10] = j.Mv
  if (j.Mw !== undefined) tuple[11] = j.Mw
  return tuple
}

const zeroDistributed = () => ({
  u: { q1: 0, q2: 0 },
  v: { q1: 0, q2: 0 },
  w: { q1: 0, q2: 0 },
})

/** 找最接近 s 的桩号（解析根可能落在任意位置）。 */
function stationAt(stations, s) {
  let best = stations[0]
  for (const station of stations) {
    if (Math.abs(station.s - s) < Math.abs(best.s - s)) best = station
  }
  return best
}

test('expandCaseLoads：当前 schema 按名字引用（loads[].pattern / factors 对象）', () => {
  const document = {
    patterns: [
      {
        id: 10,
        name: '恒载样式',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [
          { kind: 'line', member: 1, direction: 'local-v', q: -10_000 },
          { kind: 'line', member: 1, direction: 'local-v', q: -5000, q2: -15_000 },
        ],
      },
      { id: 11, name: '活载样式', kind: 'live', loads: [
        { kind: 'line', member: 1, direction: 'local-v', q: -2000 },
      ] },
    ],
    loadCases: [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1 }], spec: {} },
      { name: '活载', type: 'linear-static', loads: [{ pattern: '活载样式', factor: 1.5 }], spec: {} },
    ],
    loadCombinations: [
      {
        name: '基本组合',
        kind: 'linear-add',
        factors: { 恒载: 1.2, 活载: 1.4 },
      },
    ],
  }
  const direct = expandCaseLoads(document, '恒载')
  assert.equal(direct.error, null)
  assert.equal(direct.entries.length, 2)
  close(direct.entries[0].factor, 1)
  close(direct.selfWeightMultiplier, 1)
  const combination = expandCaseLoads(document, '基本组合')
  assert.equal(combination.error, null)
  // 恒载 2 条 × 1.2 + 活载 1 条 × (1.4×1.5)。
  assert.equal(combination.entries.length, 3)
  close(combination.entries[0].factor, 1.2)
  close(combination.entries[2].factor, 1.4 * 1.5)
  // 引用不存在的样式名：可读原因，不静默吞掉。
  const broken = {
    ...document,
    loadCases: [{ name: '坏工况', type: 'linear-static', loads: [{ pattern: '不存在', factor: 1 }], spec: {} }],
  }
  assert.match(expandCaseLoads(broken, '坏工况').error, /「不存在」/)
})

test('memberLineLoads：UDL / 梯形 / 系数求和与方向投影（local 直接取）', () => {
  const entries = [
    { load: { kind: 'line', member: 1, direction: 'local-v', q: -10_000 }, factor: 1 },
    { load: { kind: 'line', member: 1, direction: 'local-v', q: -5000, q2: -15_000 }, factor: 0.5 },
    // 其它构件 / 非线荷载不参与。
    { load: { kind: 'line', member: 2, direction: 'local-v', q: 99_999 }, factor: 1 },
    { load: { kind: 'surface', member: 1, direction: 'global-Z', q: -1 }, factor: 1 },
  ]
  const basis = memberBasis([0, 0, 0], [6, 0, 0], [0, -1, 0])
  const distributed = memberLineLoads(entries, 1, basis, 6)
  assert.deepEqual(distributed.warnings, [])
  close(distributed.v.q1, -10_000 + -5000 * 0.5)
  close(distributed.v.q2, -10_000 + -15_000 * 0.5)
  close(distributed.u.q1, 0)
  close(distributed.w.q1, 0)

  // 方向非法 / 强度非法：跳过并给 warning，不把方向当 0。
  const bad = memberLineLoads(
    [
      { load: { kind: 'line', member: 1, direction: 'local-q', q: 1000 }, factor: 1 },
      { load: { kind: 'line', member: 1, direction: 'local-v', q: Number.NaN }, factor: 1 },
      { load: { kind: 'line', member: 1, direction: 'local-v', q: 1, q2: Infinity }, factor: 1 },
    ],
    1,
    basis,
    6,
  )
  close(bad.v.q1, 0)
  assert.equal(bad.warnings.length, 3)
  assert.match(bad.warnings[0], /方向/)
  assert.match(bad.warnings[1], /i 端集度/)
  assert.match(bad.warnings[2], /j 端集度/)
})

test('memberLineLoads：global 方向用局部基投影（水平梁 / 竖柱）', () => {
  // 水平梁沿 +X：SAP2000 默认 u=+X, v=+Z(高), w=-Y(宽)。
  const beam = memberBasis([0, 0, 0], [6, 0, 0], [0, -1, 0])
  const beamLoad = memberLineLoads(
    [{ load: { kind: 'line', member: 1, direction: 'global-Z', q: -10_000 }, factor: 1 }],
    1,
    beam,
    6,
  )
  close(beamLoad.v.q1, -10_000)
  close(beamLoad.w.q1, 0)
  close(beamLoad.u.q1, 0)

  // 竖柱沿 +Z：SAP2000 默认 u=+Z(轴向), v=+X(高), w=+Y(宽)。
  const column = memberBasis([0, 0, 0], [0, 0, 6], [0, 1, 0])
  const columnLoad = memberLineLoads(
    [
      { load: { kind: 'line', member: 2, direction: 'global-Z', q: -9000 }, factor: 1 },
      { load: { kind: 'line', member: 2, direction: 'global-X', q: 5000 }, factor: 1 },
      { load: { kind: 'line', member: 2, direction: 'global-Y', q: 7000 }, factor: 1 },
    ],
    2,
    column,
    6,
  )
  close(columnLoad.u.q1, -9000)
  close(columnLoad.v.q1, 5000)
  close(columnLoad.w.q1, 7000)
  // local-w 直接取局部 w，不经过全局投影。
  const local = memberLineLoads(
    [{ load: { kind: 'line', member: 2, direction: 'local-w', q: -3000 }, factor: 1 }],
    2,
    column,
    6,
  )
  close(local.w.q1, -3000)
  close(local.u.q1, 0)
})

test('memberLineLoads：gravity 水平梁按 qv 投影；竖杆轴向按等效端力（不喂内力图）并 warning', () => {
  // 水平梁沿 +X：重力全部落在局部 v 上（qv = −q），与 SAP2000 +v=+Z 一致。
  const beam = memberBasis([0, 0, 0], [6, 0, 0], [0, -1, 0])
  const horizontal = memberLineLoads(
    [{ load: { kind: 'line', member: 1, direction: 'gravity', q: 10_000 }, factor: 1 }],
    1,
    beam,
    6,
  )
  close(horizontal.v.q1, -10_000)
  close(horizontal.u.q1, 0)
  assert.deepEqual(horizontal.warnings, [])

  // 竖柱沿 +Z：gravity 全部是轴向（派生层折算成等效端力），内力图不能把它
  // 当成跨间分布荷载——否则解析闭合条件对不上；显式给 warning 说明等效。
  const column = memberBasis([0, 0, 0], [0, 0, 6], [0, 1, 0])
  const vertical = memberLineLoads(
    [{ load: { kind: 'line', member: 2, direction: 'gravity', q: 10_000 }, factor: 1 }],
    2,
    column,
    6,
  )
  close(vertical.u.q1, 0)
  close(vertical.v.q1, 0)
  close(vertical.w.q1, 0)
  assert.equal(vertical.warnings.length, 1)
  assert.match(vertical.warnings[0], /等效端节点力/)
  assert.match(vertical.warnings[0], /内力图/)
})

test('UDL 简支梁：Vv 线性到 −30 kN、Mw(3)=45 kN·m、两端回到端力', () => {
  const L = 6
  const q = -10_000
  const table = endForcesOf(tupleFromSectionForces({ Vv: 30_000, Mw: 0 }, { Vv: -30_000, Mw: 0 }))
  const distributed = { ...zeroDistributed(), v: { q1: q, q2: q } }
  const shear = internalForceSamples(table, 7, 'Vv', 16, undefined, { distributed, length: L })
  assert.equal(shear.error, null)
  close(stationAt(shear.stations, 0).value, 30_000)
  close(stationAt(shear.stations, 1).value, -30_000)
  // 剪力线性：中点 = 0。
  close(stationAt(shear.stations, 0.5).value, 0)

  const moment = internalForceSamples(table, 7, 'Mw', 16, undefined, { distributed, length: L })
  assert.equal(moment.error, null)
  assert.ok(moment.stations.length >= 17, `解析采样至少 17 点，实际 ${moment.stations.length}`)
  close(stationAt(moment.stations, 0).value, 0)
  close(stationAt(moment.stations, 1).value, 0)
  close(stationAt(moment.stations, 0.5).value, 45_000, 1e-6)
  close(moment.maxAbs, 45_000, 1e-6)
  // 弯矩二次：s=0.25 处 = 30·1.5 − 5·1.5² = 33.75 kN·m，不是直线插值 22.5。
  close(stationAt(moment.stations, 0.25).value, 33_750, 1e-6)
  close(stationAt(moment.stations, 0.75).value, 33_750, 1e-6)
})

test('梯形荷载：手算 R_i=25 kN、M_mid=45 kN·m，与解析公式逐位对拍', () => {
  const L = 6
  const q1 = -5000
  const q2 = -15_000
  // 手算：ΣQ = −60 kN；对 j 端取矩 R_i·L = −∫q(L−s) → R_i = 25 kN。
  const table = endForcesOf(tupleFromSectionForces({ Vv: 25_000, Mw: 0 }, { Vv: -35_000, Mw: 0 }))
  const distributed = { ...zeroDistributed(), v: { q1, q2 } }
  const shear = internalForceSamples(table, 7, 'Vv', 16, undefined, { distributed, length: L })
  assert.equal(shear.error, null)
  close(stationAt(shear.stations, 0).value, 25_000)
  close(stationAt(shear.stations, 1).value, -35_000)
  // 梯形剪力是二次：s=0.25 处 = 25 − 5·1.5 − 10·1.5²/12 → Vv = 25000 − 7500 − 1875 = 15625 N。
  close(stationAt(shear.stations, 0.25).value, 15_625, 1e-6)

  const moment = internalForceSamples(table, 7, 'Mw', 16, undefined, { distributed, length: L })
  assert.equal(moment.error, null)
  close(stationAt(moment.stations, 0).value, 0)
  close(stationAt(moment.stations, 1).value, 0)
  // M(3) = 25·3 − 5·9/2 − 10·27/36 = 75 − 22.5 − 7.5 = 45 kN·m。
  close(stationAt(moment.stations, 0.5).value, 45_000, 1e-6)
  // M(1.5) = 25·1.5 − 5·2.25/2 − 10·3.375/36 = 37.5 − 5.625 − 0.9375 = 30.9375 kN·m。
  close(stationAt(moment.stations, 0.25).value, 30_937.5, 1e-6)
  // 峰值不在跨中（剪力零点在 x≈3.245），采样最大略大于 M_mid=45 kN·m。
  assert.ok(moment.maxAbs > 45_000 && moment.maxAbs < 45_500, `maxAbs=${moment.maxAbs}`)
})

test('未知自重残余：端力差推出均布 q=−10 kN/m 并闭合', () => {
  const L = 6
  // 求解结果只给端力（跨间自重的 q 不在文档显式荷载里）。
  const table = endForcesOf(tupleFromSectionForces({ Vv: 30_000, Mw: 0 }, { Vv: -30_000, Mw: 0 }))
  const sampled = internalForceSamples(table, 7, 'Mw', 16, undefined, {
    distributed: zeroDistributed(),
    length: L,
  })
  assert.equal(sampled.error, null)
  close(stationAt(sampled.stations, 0.5).value, 45_000, 1e-6)
  close(stationAt(sampled.stations, 1).value, 0, 1e-6)
})

test('未知非均布荷载：端力与"均布 + 已知线性"不闭合 → 不产采样', () => {
  const L = 6
  // 端力来自 q1=−5 / q2=−15 的梯形，但显式分布给 0：残余只能反推出均布
  // −10 kN/m，M(L) = 25·6 − 10·36/2 = −30 kN·m ≠ 0，必须拒绝而不是画假图。
  const table = endForcesOf(tupleFromSectionForces({ Vv: 25_000, Mw: 0 }, { Vv: -35_000, Mw: 0 }))
  const sampled = internalForceSamples(table, 7, 'Mw', 16, undefined, {
    distributed: zeroDistributed(),
    length: L,
  })
  assert.equal(sampled.stations, null)
  assert.match(sampled.error, /端力与分布荷载不自洽/)
  assert.match(sampled.error, /非均布/)
})

test('零点分段：端弯矩 +40/−40 的线性 M 在 L/2 分成两段、各含零点', () => {
  const segments = splitStationsAtZero([
    { s: 0, value: 40_000 },
    { s: 0.5, value: 0 },
    { s: 1, value: -40_000 },
  ])
  assert.equal(segments.length, 2)
  assert.deepEqual(segments.map((segment) => segment.sign), [1, -1])
  for (const segment of segments) {
    assert.equal(segment.stations.length, 2)
    assert.ok(segment.stations.some((station) => station.value === 0 && station.s === 0.5))
  }

  // 只有两个端点、没有显式零点时，也在 L/2 插值出精确零点。
  const interpolated = splitStationsAtZero([
    { s: 0, value: 40_000 },
    { s: 1, value: -40_000 },
  ])
  assert.equal(interpolated.length, 2)
  close(interpolated[0].stations[1].s, 0.5)
  close(interpolated[1].stations[0].s, 0.5)
  // 同号 / 全零都只有一段，不凭空切开。
  assert.equal(splitStationsAtZero([{ s: 0, value: 1 }, { s: 1, value: 2 }]).length, 1)
  assert.equal(splitStationsAtZero([{ s: 0, value: 0 }, { s: 1, value: 0 }]).length, 1)
})

test('零点分段：三次弯矩的三个根全部收进采样并切成四段', () => {
  const L = 4
  // M(s) = 1000·(s−1)(s−2)(s−3) = 1000s³ − 6000s² + 11000s − 6000。
  // 对照公式：q1 = −12k、q2 = +12k、Vv_i = 11k、Mw_i = −6k、Mw_j = +6k。
  const k = 1000
  const q1 = -12 * k
  const q2 = 12 * k
  const table = endForcesOf(
    tupleFromSectionForces({ Vv: 11 * k, Mw: -6 * k }, { Vv: 11 * k, Mw: 6 * k }),
  )
  const distributed = { ...zeroDistributed(), v: { q1, q2 } }
  const sampled = internalForceSamples(table, 7, 'Mw', 17, undefined, { distributed, length: L })
  assert.equal(sampled.error, null)
  for (const s of [0.25, 0.5, 0.75]) {
    close(stationAt(sampled.stations, s).value, 0, 1e-6)
  }
  close(stationAt(sampled.stations, 0).value, -6000, 1e-6)
  close(stationAt(sampled.stations, 1).value, 6000, 1e-6)
  const segments = splitStationsAtZero(sampled.stations)
  assert.equal(segments.length, 4)
  assert.deepEqual(segments.map((segment) => segment.sign), [-1, 1, -1, 1])
})

test('回归：不传 options 时线性路径逐位不变（11 桩号 / 端点平均）', () => {
  for (const component of ['N', 'Vv', 'Vw', 'T', 'Mv', 'Mw']) {
    const legacy = internalForceSamples(END_FORCES, 7, component)
    assert.equal(legacy.stations.length, 11)
    close(legacy.stations[0].value, sectionForcesFromTuple(END_FORCES.values).i[component])
    close(legacy.stations[10].value, sectionForcesFromTuple(END_FORCES.values).j[component])
    close(legacy.stations[5].value, (legacy.stations[0].value + legacy.stations[10].value) / 2)
  }
})


/* ───────────────────── gravity（世界重力方向） ───────────────────── */

test('显示层：gravity 全局方向是 (0,0,-1)，与 global-Z 的 (0,0,1) 不同', () => {
  const basis = { axis: [1, 0, 0], height: [0, 0, 1], width: [0, -1, 0] }
  assert.deepEqual(memberDirectionVector('gravity', basis), [0, 0, -1])
  assert.deepEqual(memberDirectionVector('global-Z', basis), [0, 0, 1])
  const axes = { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }
  assert.deepEqual(plateDirectionVector('gravity', axes), [0, 0, -1])
})

test('显示层：结点 gravity 的箭头向下，标签用 |q|；与显式 fz=-q 同向量', () => {
  const gravity = nodalLoadForceVector({ kind: 'nodal', direction: 'gravity', q: 1000 })
  const explicit = nodalLoadForceVector({ kind: 'nodal', components: { fz: -1000 } })
  assert.deepEqual(gravity.force, [0, 0, -1000])
  assert.deepEqual(gravity.force, explicit.force)
  assert.equal(gravity.magnitude, 1000)
  assert.deepEqual(gravity.moment, [0, 0, 0])
  const label = loadLabel({ kind: 'nodal', direction: 'gravity', q: 1000 }, 1)
  assert.match(label ?? '', /kN/)
  const maxima = maxLoadMagnitudes([{ load: { kind: 'nodal', direction: 'gravity', q: 1000 }, factor: 2 }])
  assert.equal(maxima.nodal, 2000)
})

test('显示层：线荷载 gravity 投影到水平梁的局部 v（q>0 向下），与 local-v 负值一致', () => {
  const basis = { axis: [1, 0, 0], height: [0, 0, 1], width: [0, -1, 0] }
  const gravity = memberLineLoads(
    [{ load: { kind: 'line', member: 1, direction: 'gravity', q: 10_000 }, factor: 1 }],
    1,
    basis,
    6,
  )
  const localV = memberLineLoads(
    [{ load: { kind: 'line', member: 1, direction: 'local-v', q: -10_000 }, factor: 1 }],
    1,
    basis,
    6,
  )
  assert.deepEqual(gravity.warnings, [])
  close(gravity.v.q1, -10_000)
  close(gravity.v.q2, -10_000)
  close(gravity.v.q1, localV.v.q1)
  close(gravity.v.q2, localV.v.q2)
  close(gravity.w.q1, 0)
})
