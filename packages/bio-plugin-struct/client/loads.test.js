/**
 * 荷载显示层展开 + 端力后处理的单元测试。
 *
 * 这些函数决定"箭头画几条、指向哪、标签写什么、内力图从哪个端力分量来"——
 * 全是截图看不出来的逻辑，必须在 node 里钉住。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  arrowLength,
  expandCaseLoads,
  formatMagnitude,
  internalForceSamples,
  momentViewFor,
  localElementEndForces,
  loadLabel,
  maxLoadMagnitudes,
  memberDirectionVector,
  nodalForceVector,
  plateDirectionVector,
  resolveNodalPoint,
  sectionForcesFromTuple,
  selfWeightEntries,
} from './loads.js'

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
        loads: [{ kind: 'nodal', member: 2, end: 'j', components: { fz: -60_000 } }],
      },
      {
        id: 11,
        name: '风载样式',
        kind: 'wind',
        loads: [
          { kind: 'line', member: 1, direction: 'local-y', q: 5000 },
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
    sections: [{ id: 7, name: '截面 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    materials: [{ id: 5, name: 'C30', kind: 'concrete', E: 3e10, density: 2500 }],
    members: [
      { id: 1, kind: 'column', points: [[0, 0, 0], [0, 0, 4]], sectionId: 7, materialId: 5 },
      { id: 2, kind: 'beam', points: [[0, 0, 4], [3, 0, 4]], sectionId: 7, materialId: 5 },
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

test('memberDirectionVector / plateDirectionVector：局部与全局方向', () => {
  const basis = {
    axis: [1, 0, 0],
    width: [0, 1, 0],
    height: [0, 0, 1],
  }
  closeVec(memberDirectionVector('local-x', basis), [1, 0, 0])
  closeVec(memberDirectionVector('local-y', basis), [0, 1, 0])
  closeVec(memberDirectionVector('local-z', basis), [0, 0, 1])
  closeVec(memberDirectionVector('global-Z', basis), [0, 0, 1])
  assert.equal(memberDirectionVector('diagonal', basis), null)
  assert.equal(memberDirectionVector('local-y', null), null)

  const axes = {
    e1: [1, 0, 0],
    e2: [0, 1, 0],
    e3: [0, 0, 1],
  }
  closeVec(plateDirectionVector('local-z', axes), [0, 0, 1])
  closeVec(plateDirectionVector('global-X', axes), [1, 0, 0])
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

test('resolveNodalPoint：i/j 两个端点，坏引用返回 null', () => {
  const members = [{ id: 2, points: [[0, 0, 4], [3, 0, 4]] }]
  closeVec(resolveNodalPoint({ member: 2, end: 'j' }, members), [3, 0, 4])
  closeVec(resolveNodalPoint({ member: 2, end: 'i' }, members), [0, 0, 4])
  assert.equal(resolveNodalPoint({ member: 99, end: 'i' }, members), null)
  assert.equal(resolveNodalPoint({ member: 2, end: 'i' }, null), null)
})

test('formatMagnitude：N/kN 换算与符号', () => {
  assert.equal(formatMagnitude(60_000, 'N'), '60.0 kN')
  assert.equal(formatMagnitude(-2500, 'N'), '-2.5 kN')
  assert.equal(formatMagnitude(500, 'N'), '500 N')
  assert.equal(formatMagnitude(12_500, 'N/m'), '12.5 kN/m')
  assert.equal(formatMagnitude(0.5, 'N'), '0.5 N')
  assert.equal(formatMagnitude(0, 'N/m²'), '0 N/m²')
  assert.equal(formatMagnitude(Number.NaN, 'N'), '—')
  assert.equal(formatMagnitude(125_000, 'N·m'), '125 kN·m')
})

test('loadLabel：结点力、线荷载、面荷载、温度与零荷载', () => {
  assert.equal(loadLabel({ kind: 'nodal', components: { fz: -60_000 } }, 1), '60.0 kN')
  // 组合系数 1.2：标签按放大后的值显示，与箭头长度同一口径
  assert.equal(loadLabel({ kind: 'nodal', components: { fz: -60_000 } }, 1.2), '72.0 kN')
  assert.equal(loadLabel({ kind: 'line', direction: 'local-y', q: 12_000 }, 1), 'q 12.0 kN/m')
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
  values: [-1000, 20, 5, 0, 0, -50, 1000, -20, -5, 0, 0, -30],
  offsets: [0, 12],
  elementIds: [7],
  bases: ['local'],
  types: ['frame3d'],
}

test('sectionForcesFromTuple：按 stress.ts 的符号约定换算', () => {
  const forces = sectionForcesFromTuple(END_FORCES.values)
  assert.notEqual(forces, null)
  close(forces.i.N, 1000)
  close(forces.i.Vy, 20)
  close(forces.i.Vz, 5)
  close(forces.i.My, 0)
  close(forces.i.Mz, 50)
  close(forces.j.N, 1000)
  close(forces.j.Vy, 20)
  close(forces.j.Vz, 5)
  close(forces.j.My, 0)
  close(forces.j.Mz, -30)
  // 长度不对/含 NaN 一律 null，不返回半个结果
  assert.equal(sectionForcesFromTuple([1, 2]), null)
  assert.equal(sectionForcesFromTuple([...END_FORCES.values.slice(0, 11), Number.NaN]), null)
})

test('internalForceSamples：弯矩线性、剪力常量、桩号含两端', () => {
  const moment = internalForceSamples(END_FORCES, 7, 'Mz')
  assert.equal(moment.error, null)
  assert.equal(moment.stations.length, 11)
  close(moment.stations[0].s, 0)
  close(moment.stations[0].value, 50)
  close(moment.stations[5].value, 10)
  close(moment.stations[10].s, 1)
  close(moment.stations[10].value, -30)
  close(moment.maxAbs, 50)

  const shear = internalForceSamples(END_FORCES, 7, 'Vy')
  for (const station of shear.stations) close(station.value, 20)

  const axial = internalForceSamples(END_FORCES, 7, 'N')
  for (const station of axial.stations) close(station.value, 1000)
})

test('internalForceSamples：缺表/缺单元/口径不对都给原因', () => {
  assert.match(internalForceSamples(null, 7, 'Mz').error, /没有端力表/)
  assert.match(internalForceSamples(END_FORCES, 99, 'Mz').error, /没有单元/)
  const global = { ...END_FORCES, bases: ['global'], types: ['shell4'] }
  assert.match(internalForceSamples(global, 7, 'Mz').error, /口径/)
  const broken = { ...END_FORCES, offsets: [0] }
  assert.match(internalForceSamples(broken, 7, 'Mz').error, /不自洽/)
  const ok = localElementEndForces(END_FORCES, 7)
  assert.equal(ok.error, null)
  assert.equal(ok.tuple.length, 12)
})


/* ───────────── 弯矩图：控制分量与受拉侧 ───────────── */

function endForcesOf(tuple, elementId = 7) {
  return {
    values: tuple,
    offsets: [0, tuple.length],
    elementIds: [elementId],
    bases: ['local'],
    types: ['frame3d'],
  }
}

test('momentViewFor：梁（竖向弯曲是 My）选 My、沿 +z、正号', () => {
  // 悬臂端 20kN、L=6m：内核元组 local[4] = -120000 → 截面 My(i) = +120000
  const table = endForcesOf([0, 0, 20000, 0, -120000, 0, 0, 0, -20000, 0, 0, 0])
  const view = momentViewFor(table, 7)
  assert.equal(view.component, 'My')
  assert.equal(view.axis, 'height')
  assert.equal(view.sign, 1)
  assert.ok(view.maxAbs > 119999)
  // 固定端（s=0）弯矩最大、为正值（沿 +z 画 = 顶面受拉，与悬臂物理一致）
  assert.ok(view.stations[0].value > 119999)
})

test('momentViewFor：柱（Mz）沿 −y 画（受拉侧），符号取反', () => {
  // 柱 Mz = +100：应力约定 σ = N/A − Mz·y/Iz → y<0 侧受拉 → 必须画在 −y
  const table = endForcesOf([0, 0, 0, 0, 0, -100, 0, 0, 0, 0, 0, 100])
  const view = momentViewFor(table, 7)
  assert.equal(view.component, 'Mz')
  assert.equal(view.axis, 'width')
  assert.equal(view.sign, -1)
  assert.ok(view.stations[0].value < -99, 'Mz>0 应画到 −y（受拉侧）')
})

test('momentViewFor：没有弯矩时仍返回 My（零线），不报错', () => {
  const table = endForcesOf(new Array(12).fill(0))
  const view = momentViewFor(table, 7)
  assert.equal(view.component, 'My')
  assert.equal(view.maxAbs, 0)
  assert.equal(view.error, null)
})

test('momentViewFor：缺表/缺单元给原因', () => {
  assert.match(momentViewFor(null, 7).error, /没有端力表/)
  assert.match(momentViewFor(endForcesOf(new Array(12).fill(0)), 99).error, /没有单元/)
})
