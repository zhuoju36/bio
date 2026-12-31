/**
 * v8 截面 parts → 规范几何视图：新增 T / 槽钢 / 角钢 / Z 形（ADR-0059 P1-F）。
 *
 * 重点：W / Wpl / As **从形状公式 compute() 取**，不在插件里另写一份；斜主轴
 * （角钢 / Z 形）的 `principalAngle` 必须带出来；polygon 显式不支持。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'
import type { FrameSection, SectionPart, StructMaterial } from '@building-in-one/bio-struct-analysis'

import { plasticMomentCapacityOutcome } from './capacity.ts'
import { normSectionOf, normThicknessOf } from './section-view.ts'

const REGISTRY = createBuiltinSectionShapeRegistry()

const Q355: StructMaterial = {
  id: 'mat-1',
  name: 'Q355',
  kind: 'steel',
  grade: 'Q355',
  elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
}

function uniform(part: SectionPart): FrameSection {
  return {
    id: 'sec-1',
    name: `截面 ${part.shape}`,
    family: 'frame',
    kind: 'uniform',
    parts: [part],
  }
}

test('normSectionOf：T / 槽钢 / 角钢 / Z 形映射到形状注册表，W / Wpl 由 compute 给出', () => {
  const cases: readonly {
    readonly part: SectionPart
    readonly shape: 'tee' | 'channel' | 'angle' | 'zed'
    readonly params: Readonly<Record<string, number>>
  }[] = [
    {
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: Q355.id,
        shape: 'tee',
        height: 0.3,
        flangeWidth: 0.2,
        webThickness: 0.01,
        flangeThickness: 0.015,
      },
      shape: 'tee',
      params: { h: 0.3, bf: 0.2, tw: 0.01, tf: 0.015 },
    },
    {
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: Q355.id,
        shape: 'channel',
        height: 0.2,
        flangeWidth: 0.073,
        webThickness: 0.007,
        flangeThickness: 0.011,
      },
      shape: 'channel',
      params: { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 },
    },
    {
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: Q355.id,
        shape: 'angle',
        legA: 0.1,
        legB: 0.08,
        thickness: 0.01,
      },
      shape: 'angle',
      params: { a: 0.1, b: 0.08, t: 0.01 },
    },
    {
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: Q355.id,
        shape: 'zed',
        height: 0.2,
        flangeWidth: 0.07,
        webThickness: 0.0025,
        flangeThickness: 0.0025,
      },
      shape: 'zed',
      params: { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 },
    },
  ]

  for (const item of cases) {
    const outcome = normSectionOf(uniform(item.part))
    assert.equal(outcome.ok, true, `${item.shape} 必须能进入规范视图`)
    if (!outcome.ok) continue
    assert.equal(outcome.section.shape, item.shape)
    assert.deepEqual(outcome.section.params, item.params)
    assert.deepEqual(outcome.materialIds, [Q355.id])

    const computed = REGISTRY.get(item.shape)!.compute(item.params)
    assert.equal(outcome.section.principalAngle, computed.principalAngle ?? 0, `${item.shape} 主轴转角`)
    assert.ok(outcome.section.thicknessMm !== undefined && outcome.section.thicknessMm > 0)
  }
})

test('normSectionOf：角钢 / Z 形的斜主轴角度不是 0（不被静默抹平）', () => {
  const angle = normSectionOf(
    uniform({
      id: 'part-1',
      role: 'steel',
      materialId: Q355.id,
      shape: 'angle',
      legA: 0.1,
      legB: 0.08,
      thickness: 0.01,
    }),
  )
  assert.equal(angle.ok, true)
  if (!angle.ok) return
  assert.notEqual(angle.section.principalAngle, 0)

  const zed = normSectionOf(
    uniform({
      id: 'part-1',
      role: 'steel',
      materialId: Q355.id,
      shape: 'zed',
      height: 0.2,
      flangeWidth: 0.07,
      webThickness: 0.0025,
      flangeThickness: 0.0025,
    }),
  )
  assert.equal(zed.ok, true)
  if (!zed.ok) return
  assert.notEqual(zed.section.principalAngle, 0)
})

test('plasticMomentCapacityOutcome：T 形的 M_pl 取 Wpl·fy（Wpl 来自 compute）', () => {
  const params = { h: 0.3, bf: 0.2, tw: 0.01, tf: 0.015 }
  const section = uniform({
    id: 'part-1',
    role: 'steel',
    materialId: Q355.id,
    shape: 'tee',
    height: params.h,
    flangeWidth: params.bf,
    webThickness: params.tw,
    flangeThickness: params.tf,
  })
  const outcome = plasticMomentCapacityOutcome(section, Q355, 'Q355')
  assert.equal(outcome.available, true)
  if (!outcome.available) return

  const computed = REGISTRY.get('tee')!.compute(params)
  const fy = Number(outcome.inputs['fy'])
  const expectedMy = computed.WplV! * fy
  const expectedMz = computed.WplW! * fy
  const relative = (actual: number, expected: number): number =>
    Math.abs(actual - expected) / Math.max(1, Math.abs(expected))
  assert.ok(relative(outcome.value.my, expectedMy) < 1e-12, `my=${outcome.value.my} vs ${expectedMy}`)
  assert.ok(relative(outcome.value.mz, expectedMz) < 1e-12, `mz=${outcome.value.mz} vs ${expectedMz}`)
})

test('normSectionOf：polygon（v7 自定义轮廓）显式不支持，不静默按矩形 / 箱形', () => {
  const polygon = uniform({
    id: 'part-1',
    role: 'steel',
    materialId: Q355.id,
    shape: 'polygon',
  } as unknown as SectionPart)
  const outcome = normSectionOf(polygon)
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.equal(outcome.code, 'polygon-section-unsupported')
  assert.match(outcome.reason, /不会静默按矩形或箱形计算/u)
})

test('normThicknessOf：新形状的厚度口径与 partThickness 一致', () => {
  assert.equal(normThicknessOf('tee', { h: 0.3, bf: 0.2, tw: 0.01, tf: 0.015 })?.mm, 15)
  assert.equal(normThicknessOf('channel', { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 })?.mm, 11)
  assert.equal(normThicknessOf('zed', { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 })?.mm, 2.5)
  assert.equal(normThicknessOf('angle', { a: 0.1, b: 0.1, t: 0.01 })?.mm, 10)
})

test('v10 不等翼缘 I：参数与厚度按真实上下翼缘映射', () => {
  const section = uniform({
    id: 'part-1',
    role: 'steel',
    materialId: Q355.id,
    shape: 'I',
    height: 0.4,
    flangeWidth: 0.3,
    webThickness: 0.01,
    flangeThickness: 0.016,
    bottomFlangeWidth: 0.15,
    bottomFlangeThickness: 0.024,
  })
  const outcome = normSectionOf(section)
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  assert.equal(outcome.section.shape, 'h')
  assert.deepEqual(outcome.section.params, {
    h: 0.4,
    b: 0.3,
    tw: 0.01,
    tf: 0.016,
    bb: 0.15,
    tb: 0.024,
  })
  // 计算点厚度取上/下翼缘与腹板较厚者：下翼缘 24 mm > 上翼缘 16 mm。
  assert.equal(outcome.section.thicknessMm, 24)

  assert.equal(normThicknessOf('h', outcome.section.params)?.mm, 24)
  // 等翼缘与旧口径一致。
  assert.equal(normThicknessOf('h', { h: 0.4, b: 0.3, tw: 0.01, tf: 0.016 })?.mm, 16)
})
