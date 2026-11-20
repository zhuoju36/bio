import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_RULES, defaultSectionFrame, deriveAnalysisModel, isSupportedByDefaultRules } from './derive.ts'
import { parseSection, projectPrincipalMoments, rectanglePrincipalMoments } from './section.ts'
import type { DerivationRules } from './derive.ts'
import { NODES, StructModelStore } from './store.ts'
import type { StructModel } from './model.ts'

/**
 * 一个门式刚架的工程模型：
 *
 *        3──────4
 *        │      │
 *        │      │
 *        1──────2
 */
function portalFrame(): StructModel {
  return {
    name: '门式刚架',
    members: [
      { id: 1, kind: 'column', section: '400x400', material: 'C30', props: { E: 3.0e10 }, points: [[0, 0, 0], [0, 4, 0]] },
      { id: 2, kind: 'column', section: '400x400', material: 'C30', props: { E: 3.0e10 }, points: [[6, 0, 0], [6, 4, 0]] },
      { id: 3, kind: 'beam', section: '300x600', material: 'C30', props: { E: 3.0e10 }, points: [[0, 4, 0], [6, 4, 0]] },
    ],
  }
}

function assertVector(
  actual: readonly number[],
  expected: readonly number[],
  message?: string,
): void {
  assert.equal(actual.length, expected.length, message)
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i]
    const e = expected[i]
    // noUncheckedIndexedAccess 下索引结果是 `number | undefined`；长度已断言相等，
    // 这里只把「取到的确实是数」写成运行期前置条件，而不是用非空断言糊过去。
    assert.ok(a !== undefined && e !== undefined, `第 ${i} 个分量越界`)
    assert.ok(Math.abs(a - e) < 1e-12, message ?? `第 ${i} 个分量不等`)
  }
}

test('派生：构件 → 分析单元', () => {
  const result = deriveAnalysisModel(portalFrame())
  assert.equal(result.model.elements.length, 3)
  assert.equal(result.model.dofs, 6, 'frame3d 为 3 平动 + 3 转动')
  assert.deepEqual(result.model.elements[0]!.type, 'frame3d')
  assert.deepEqual(result.memberToElement.get(1), 1)
})

test('派生：重合的端点合并为同一结点', () => {
  const result = deriveAnalysisModel(portalFrame())
  // 3 个构件共 4 个几何点，但柱顶与梁端重合 → 应合并为 4 个结点
  assert.equal(result.model.nodes.length, 4)
  const column1Top = result.memberToNodes.get(1)![1]
  const beamLeft = result.memberToNodes.get(3)![0]
  assert.equal(column1Top, beamLeft, '柱顶与梁左端应是同一结点')
})

test('派生：容差内的坐标视为同一点', () => {
  const model: StructModel = {
    name: '容差',
    members: [
      { id: 1, kind: 'column', section: '400x400', props: { E: 3.0e10 }, points: [[0, 0, 0], [0, 4, 0]] },
      { id: 2, kind: 'beam', section: '300x600', props: { E: 3.0e10 }, points: [[0, 4, 0], [6, 4, 0]] },
      { id: 3, kind: 'beam', section: '300x600', props: { E: 3.0e10 }, points: [[1e-9, 4, 0], [6, 4, 0]] },
    ],
  }
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.nodes.length, 3, '1e-9 的偏差在 1e-6 容差内')
})

test('派生：单元属性带截面与材料', () => {
  const result = deriveAnalysisModel(portalFrame())
  const element = result.model.elements[0]!
  assert.equal(element.props?.['section'], '400x400')
  assert.equal(element.props?.['b'], 0.4)
  assert.equal(element.props?.['h'], 0.4)
  assert.equal(element.props?.['material'], 'C30')
  assert.equal(element.props?.['E'], 3.0e10)
  assert.equal(element.material, 'C30')
})

test('派生：板与墙在默认规则下显式失败，不静默降级', () => {
  const model: StructModel = {
    name: '带板',
    members: [{ id: 1, kind: 'slab', points: [[0, 0, 0], [6, 0, 0]] }],
  }
  assert.throws(() => deriveAnalysisModel(model), /不支持构件类型 slab/)
  assert.equal(isSupportedByDefaultRules('slab'), false)
  assert.equal(isSupportedByDefaultRules('beam'), true)
})

test('派生：可自定义规则（例如把板映射到自定义单元类型）', () => {
  const rules: DerivationRules = {
    ...DEFAULT_RULES,
    elementTypeFor: (member) => (member.kind === 'slab' ? 'shell4' : 'frame3d'),
    fingerprint: 'custom/v1',
  }
  const model: StructModel = {
    name: '带板',
    members: [
      { id: 1, kind: 'slab', props: { E: 3.0e10 }, points: [[0, 0, 0], [6, 0, 0]] },
    ],
  }
  const result = deriveAnalysisModel(model, rules)
  assert.equal(result.model.elements[0]!.type, 'shell4')
  assert.equal(result.fingerprint, 'custom/v1')
})

test('派生：缺少弹性模量时显式失败，不猜值', () => {
  const model: StructModel = {
    name: '缺 E',
    members: [{ id: 1, kind: 'column', section: '400x400', points: [[0, 0, 0], [0, 4, 0]] }],
  }
  assert.throws(() => deriveAnalysisModel(model), /缺少弹性模量 E/)
})

test('派生：规则可提供 materialProps 查弹性模量', () => {
  const rules: DerivationRules = {
    ...DEFAULT_RULES,
    materialProps: (material) => (material === 'C30' ? { E: 3.0e10 } : { E: 3.25e10 }),
    fingerprint: 'custom/v2',
  }
  const model: StructModel = {
    name: '材料库',
    members: [
      { id: 1, kind: 'column', section: '400x400', material: 'C30', points: [[0, 0, 0], [0, 4, 0]] },
    ],
  }
  const result = deriveAnalysisModel(model, rules)
  assert.equal(result.model.elements[0]!.props?.['E'], 3.0e10)
})

test('派生：控制点不足时显式失败', () => {
  const model: StructModel = {
    name: '坏构件',
    members: [{ id: 1, kind: 'beam', points: [[0, 0, 0]] }],
  }
  assert.throws(() => deriveAnalysisModel(model), /至少需要两个控制点/)
})

test('仓库：改截面后，受影响集合含构件、单元与结果', () => {
  const store = new StructModelStore(portalFrame())
  store.clearInvalidation()

  store.setSection(1, '500x500')

  const affected = store.affected()
  assert.deepEqual(affected, [
    NODES.member(1),
    NODES.element(1),
    NODES.result,
  ])
})

test('仓库：改一个构件不影响别的构件的单元', () => {
  const store = new StructModelStore(portalFrame())
  store.clearInvalidation()

  store.setSection(1, '500x500')

  const affected = store.affected()
  assert.ok(!affected.includes(NODES.element(2)), '柱 2 的单元不应失效')
  assert.ok(!affected.includes(NODES.element(3)), '梁的单元不应失效')
})

test('仓库：改截面可撤销，撤销后受影响集合随之变化', () => {
  const store = new StructModelStore(portalFrame())
  store.clearInvalidation()

  store.setSection(1, '500x500')
  assert.equal(store.get(1)!.section, '500x500')

  store.clearInvalidation()
  assert.equal(store.undo(), true)
  assert.equal(store.get(1)!.section, '400x400')

  store.clearInvalidation()
  assert.equal(store.undo(), false, '没有更多可撤销的操作')
})

test('仓库：改材料可撤销', () => {
  const store = new StructModelStore(portalFrame())
  store.setMaterial(1, 'C35')
  assert.equal(store.get(1)!.material, 'C35')

  store.undo()
  assert.equal(store.get(1)!.material, 'C30')
})

test('仓库：派生是纯计算，不改状态', () => {
  const store = new StructModelStore(portalFrame())
  const before = store.members()
  store.derive()
  assert.deepEqual(store.members(), before)
})

test('仓库：未知构件显式失败', () => {
  const store = new StructModelStore(portalFrame())
  assert.throws(() => store.setSection(999, 'x'), /未知构件/)
})

test('截面：用非对称截面钉住主惯性矩公式', () => {
  const dimensions = parseSection('300x600')
  assert.deepEqual(dimensions, { b: 0.3, h: 0.6 }, '毫米在解析处换算为米')

  const moments = rectanglePrincipalMoments(dimensions)
  // 强轴（绕宽方向轴）：b·h³/12 = 0.3 × 0.6³ / 12 = 5.4e-3
  assert.ok(Math.abs(moments.Iu - 5.4e-3) < 1e-12, `Iu = ${moments.Iu}`)
  // 弱轴（绕高方向轴）：h·b³/12 = 0.6 × 0.3³ / 12 = 1.35e-3
  assert.ok(Math.abs(moments.Iv - 1.35e-3) < 1e-12, `Iv = ${moments.Iv}`)
  assert.ok(Math.abs(moments.A - 0.18) < 1e-12)
  assert.ok(moments.J > 0)
})

test('截面：主惯性矩可投影到任意正交轴', () => {
  const moments = rectanglePrincipalMoments({ b: 0.3, h: 0.6 })
  const axes = { u: [0, 1, 0] as const, v: [0, 0, 1] as const }

  // 投影到 u 轴 → Iu
  assert.ok(Math.abs(projectPrincipalMoments(moments, axes, [0, 1, 0]) - moments.Iu) < 1e-12)
  // 投影到 v 轴 → Iv
  assert.ok(Math.abs(projectPrincipalMoments(moments, axes, [0, 0, 1]) - moments.Iv) < 1e-12)
  // 投影到 45° 方向 → (Iu + Iv) / 2（垂直轴定理）
  const half = Math.SQRT1_2
  const diagonal = projectPrincipalMoments(moments, axes, [0, half, half])
  assert.ok(Math.abs(diagonal - (moments.Iu + moments.Iv) / 2) < 1e-12)
})

test('截面：记号解析失败时显式报错', () => {
  assert.throws(() => parseSection('abc'), /无法解析截面记号/)
  assert.throws(() => parseSection('400'), /无法解析截面记号/)
  assert.throws(() => parseSection('0x400'), /必须为正数/)
  assert.deepEqual(parseSection(' 300×600 '), { b: 0.3, h: 0.6 })
})

test('截面方向：水平梁的宽在水平面内、高沿 Z（Z-up 约定）', () => {
  // 平台约定右手系、Z 轴向上。一根沿 X 的水平梁：
  //   宽 b 应在水平的 Y 方向，高 h 应在竖直的 Z 方向。
  // 若这条错了，深梁的强轴会被当成弱轴，挠度正好差 (h/b)³ 倍，且是静默错误。
  const frame = defaultSectionFrame({
    id: 1,
    kind: 'beam',
    points: [[0, 0, 4], [6, 0, 4]],
  })
  assertVector(frame.u, [0, 1, 0], '宽方向 = 全局 Y（水平横向）')
  assertVector(frame.v, [0, 0, 1], '高方向 = 全局 Z（竖直）')
})

test('截面方向：竖向柱的截面在水平面内', () => {
  const frame = defaultSectionFrame({
    id: 1,
    kind: 'column',
    points: [[0, 0, 0], [0, 0, 4]],
  })
  assertVector(frame.u, [1, 0, 0])
  assertVector(frame.v, [0, 1, 0])
})

test('截面方向：沿 Y 的水平梁，宽方向转到 -X', () => {
  const frame = defaultSectionFrame({
    id: 1,
    kind: 'beam',
    points: [[0, 0, 4], [0, 6, 4]],
  })
  assertVector(frame.u, [-1, 0, 0])
  assertVector(frame.v, [0, 0, 1])
})
