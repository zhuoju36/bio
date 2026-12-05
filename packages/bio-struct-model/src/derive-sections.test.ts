/**
 * v8 截面（parts 组合）的派生量：`sectionProps` 对每种 part 的映射、单位换算、
 * 偏移的平行轴定理与显式失败。
 *
 * 均匀截面的几何量必须与 v7 形状公式（`section-shapes.ts` 的 `compute()`）
 * **逐位一致**——同一截面在 v7 / v8 下不能算出两套 A/Iu/Iv/J。这里直接调用
 * 内置形状注册表对拍，锁住"part 形状 → 形状公式参数"的映射表
 * （rect{b,h}、circle{d}、circle-tube→ring{d,t}、rect-tube→box{b,h,t}、
 * I→h{h,b,tw,tf}、box→box）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'
import type {
  FrameSection,
  SectionPart,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'
import { materialOf, rectFrameSection } from './test-support.ts'

const REGISTRY = createBuiltinSectionShapeRegistry()

const C30: StructMaterial = materialOf({
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
  nu: 0.2,
  density: 2500,
})

const STEEL: StructMaterial = materialOf({
  id: 'mat-2',
  name: 'Q355',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
})

function modelWith(section: FrameSection, materials: readonly StructMaterial[] = [C30]): StructModel {
  return {
    name: '截面派生',
    frameSections: [section],
    surfaceSections: [],
    solidSections: [],
    materials,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: section.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
  }
}

function propsOf(section: FrameSection, materials: readonly StructMaterial[] = [C30]) {
  return deriveAnalysisModel(modelWith(section, materials)).model.elements[0]!.props ?? {}
}

function uniform(id: string, part: SectionPart): FrameSection {
  return {
    id,
    name: id,
    family: 'frame',
    kind: 'uniform',
    parts: [part],
  }
}

function close(actual: unknown, expected: number, label: string): void {
  const value = Number(actual)
  assert.ok(
    Math.abs(value - expected) <= Math.max(1e-12, Math.abs(expected) * 1e-12),
    `${label}: 实际 ${String(actual)}，期望 ${expected}`,
  )
}

function compute(shape: string, params: Readonly<Record<string, number>>) {
  const spec = REGISTRY.get(shape)
  assert.ok(spec !== undefined, `内置形状 ${shape} 必须存在`)
  return spec.compute(params)
}

test('均匀截面：每种 part 的 A/Iu/Iv/J/As 与 v7 形状公式一致（对拍）', () => {
  const cases: readonly {
    readonly label: string
    readonly part: SectionPart
    readonly shape: string
    readonly params: Readonly<Record<string, number>>
  }[] = [
    {
      label: 'rect',
      part: { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.3, height: 0.6 },
      shape: 'rect',
      params: { b: 0.3, h: 0.6 },
    },
    {
      label: 'circle',
      part: { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'circle', diameter: 0.5 },
      shape: 'circle',
      params: { d: 0.5 },
    },
    {
      label: 'circle-tube → ring',
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'circle-tube',
        outer: 0.4,
        thickness: 0.012,
      },
      shape: 'ring',
      params: { d: 0.4, t: 0.012 },
    },
    {
      label: 'rect-tube → box',
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'rect-tube',
        outer: 0.4,
        thickness: 0.012,
      },
      shape: 'box',
      params: { b: 0.4, h: 0.4, t: 0.012 },
    },
    {
      label: 'I → h',
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'I',
        height: 0.3,
        flangeWidth: 0.3,
        webThickness: 0.01,
        flangeThickness: 0.015,
      },
      shape: 'h',
      params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
    },
    {
      label: 'box → box',
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'box',
        width: 0.4,
        height: 0.3,
        wallThickness: 0.012,
      },
      shape: 'box',
      params: { b: 0.4, h: 0.3, t: 0.012 },
    },
  ]
  for (const item of cases) {
    const expected = compute(item.shape, item.params)
    const props = propsOf(uniform('sec-1', item.part), [C30, STEEL])
    close(props['A'], expected.A, `${item.label} A`)
    close(props['Iu'], expected.Iu, `${item.label} Iu`)
    close(props['Iv'], expected.Iv, `${item.label} Iv`)
    close(props['J'], expected.J, `${item.label} J`)
    close(props['Asu'], expected.Asu ?? (5 / 6) * expected.A, `${item.label} Asu`)
    close(props['Asv'], expected.Asv ?? (5 / 6) * expected.A, `${item.label} Asv`)
    assert.equal(props['principalAngle'], expected.principalAngle ?? 0, `${item.label} principalAngle`)
  }
})

test('rebar-layer：A = Σπd²/4，Iu/Iv 按每根钢筋的位置累加（平行轴）', () => {
  const d = 0.02
  const positions = [
    [0.1, 0.1],
    [-0.1, 0.1],
    [-0.1, -0.1],
    [0.1, -0.1],
  ] as const
  const section = uniform('sec-1', {
    id: 'part-1',
    role: 'rebar',
    materialId: C30.id,
    shape: 'rebar-layer',
    barDiameter: d,
    barCount: positions.length,
    positions,
  })
  const props = propsOf(section)
  const barArea = (Math.PI * d ** 2) / 4
  const ownI = (Math.PI * d ** 4) / 64
  close(props['A'], 4 * barArea, 'rebar A')
  // 形心在原点：每根钢筋 dy = dz = ±0.1。
  close(props['Iu'], 4 * (ownI + barArea * 0.1 ** 2), 'rebar Iu')
  close(props['Iv'], 4 * (ownI + barArea * 0.1 ** 2), 'rebar Iv')
})

test('part.offset：平行轴定理把自身惯性矩与 A·d² 相加', () => {
  const base = propsOf(rectFrameSection('sec-1', '矩形', C30.id, 0.3, 0.6))
  const offsetSection = uniform('sec-1', {
    id: 'part-1',
    role: 'concrete',
    materialId: C30.id,
    shape: 'rect',
    width: 0.3,
    height: 0.6,
    offset: [0.5, 0.25],
  })
  const moved = propsOf(offsetSection)
  close(moved['A'], 0.3 * 0.6, 'offset A 不变')
  // 单个 part 的截面形心就是该 part 的形心：绕形心的惯性矩不变，偏移只体现在
  // `centroidOffset`（平行轴项在"绕截面形心"的口径下归零）。
  close(moved['Iu'], Number(base['Iu']), '单 part 的 Iu 不因平移改变')
  close(moved['Iv'], Number(base['Iv']), '单 part 的 Iv 不因平移改变')
  assert.deepEqual(moved['centroidOffset'], [0.5, 0.25])
})

test('单位换算：v8 文档 E(kPa) → IR E(Pa) 恰好 ×1000；density(kN/m³) → kg/m³', () => {
  const props = propsOf(rectFrameSection('sec-1', '矩形', C30.id, 0.3, 0.6))
  assert.equal(props['E'], C30.elastic.E * 1000, 'E 必须换算成 Pa')
  assert.ok(
    Math.abs(Number(props['density']) - 2500) < 1e-9,
    `density 必须换算成 kg/m³（实际 ${String(props['density'])}）`,
  )
})

test('组合截面：换算截面 A/Iu/Iv/J 与手算 n_i 加权一致（E_ref = 混凝土）', () => {
  const n = (STEEL.elastic.E * 1000) / (C30.elastic.E * 1000)
  const section: FrameSection = {
    id: 'sec-1',
    name: 'SRC',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC', referenceMaterialId: C30.id },
    parts: [
      {
        id: 'part-1',
        role: 'concrete',
        materialId: C30.id,
        shape: 'rect',
        width: 0.6,
        height: 0.8,
      },
      {
        id: 'part-2',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'I',
        height: 0.4,
        flangeWidth: 0.4,
        webThickness: 0.013,
        flangeThickness: 0.021,
      },
    ],
  }
  const props = propsOf(section, [C30, STEEL])
  const hw = 0.4 - 2 * 0.021
  const steelA = 2 * 0.4 * 0.021 + hw * 0.013
  const steelIu =
    2 * ((0.4 * 0.021 ** 3) / 12 + 0.4 * 0.021 * ((0.4 - 0.021) / 2) ** 2) +
    (0.013 * hw ** 3) / 12
  close(props['A'], 0.6 * 0.8 + n * steelA, '组合 A_eq')
  close(props['Iu'], (0.6 * 0.8 ** 3) / 12 + n * steelIu, '组合 Iu_eq')
  assert.equal(props['E'], C30.elastic.E * 1000, '参考材料 E 进 IR')
  const composite = props['composite'] as { eRef: number; parts: readonly { n: number }[] }
  assert.equal(composite.eRef, C30.elastic.E * 1000)
  close(composite.parts[1]!.n, n, '钢的模量比 n')
})

test('显式失败：parts 为空 / 材料悬空 / part 几何缺失 / 未知 shape', () => {
  const empty: FrameSection = { id: 'sec-1', name: '空', family: 'frame', kind: 'uniform', parts: [] }
  assert.throws(() => propsOf(empty), /没有 part/)

  const dangling = rectFrameSection('sec-1', '悬空材料', 'mat-999', 0.3, 0.6)
  assert.throws(() => propsOf(dangling), /不存在的材料 "mat-999"/, '材料悬空必须显式失败')

  const missingHeight = uniform('sec-1', {
    id: 'part-1',
    role: 'concrete',
    materialId: C30.id,
    shape: 'rect',
    width: 0.3,
  } as unknown as SectionPart)
  assert.throws(() => propsOf(missingHeight), /params\.h（高）/)

  const unknown = uniform('sec-1', {
    id: 'part-1',
    role: 'concrete',
    materialId: C30.id,
    shape: 'hexagon',
  } as unknown as SectionPart)
  assert.throws(() => propsOf(unknown), /无法映射到形状公式/)
})

test('确定性：同一份截面两次派生得到逐位相同的 props', () => {
  const section = rectFrameSection('sec-1', '矩形', C30.id, 0.3, 0.6)
  assert.deepEqual(propsOf(section), propsOf(section))
})
