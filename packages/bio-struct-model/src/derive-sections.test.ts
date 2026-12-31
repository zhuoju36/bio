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
import { frameSectionGeometry, frameSectionHeight, resolveStructMaterial } from './section-props.ts'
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
        bottomFlangeWidth: 0.3,
        bottomFlangeThickness: 0.015,
      },
      shape: 'h',
      params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015, bb: 0.3, tb: 0.015 },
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
    {
      label: 'tee → tee',
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: STEEL.id,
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
      label: 'channel → channel',
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: STEEL.id,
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
      label: 'angle → angle',
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'angle',
        legA: 0.1,
        legB: 0.1,
        thickness: 0.01,
      },
      shape: 'angle',
      params: { a: 0.1, b: 0.1, t: 0.01 },
    },
    {
      label: 'zed → zed',
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: STEEL.id,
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
    const expected = compute(item.shape, item.params)
    const props = propsOf(uniform('sec-1', item.part), [C30, STEEL])
    close(props['A'], expected.A, `${item.label} A`)
    close(props['IwStar'] ?? props['Iw'], expected.Iw, `${item.label} Iw`)
    close(props['IvStar'] ?? props['Iv'], expected.Iv, `${item.label} Iv`)
    close(props['J'], expected.J, `${item.label} J`)
    close(props['Asv'], expected.Asv ?? (5 / 6) * expected.A, `${item.label} Asv`)
    close(props['Asw'], expected.Asw ?? (5 / 6) * expected.A, `${item.label} Asw`)
    assert.equal(props['principalAngle'], expected.principalAngle ?? 0, `${item.label} principalAngle`)
  }
})

test('general part：A/J/Iv/Iw 直接进入 props，As 缺省 5A/6，W 原样带过', () => {
  const section = uniform('sec-1', {
    id: 'part-1',
    role: 'concrete',
    materialId: C30.id,
    shape: 'general',
    A: 0.5,
    Iv: 0.02,
    Iw: 0.03,
    J: 0.04,
    Wv: 0.1,
    Ww: 0.2,
    WplV: 0.15,
    WplW: 0.25,
    h: 0.7,
  })
  const props = propsOf(section)
  close(props['A'], 0.5, 'general A')
  close(props['Iv'], 0.02, 'general Iv')
  close(props['Iw'], 0.03, 'general Iw')
  close(props['J'], 0.04, 'general J')
  close(props['Asv'], (5 / 6) * 0.5, 'general Asv 缺省 5A/6')
  close(props['Asw'], (5 / 6) * 0.5, 'general Asw 缺省 5A/6')
  close(props['Wv'], 0.1, 'general Wv')
  close(props['Ww'], 0.2, 'general Ww')
  close(props['WplV'], 0.15, 'general WplV')
  close(props['WplW'], 0.25, 'general WplW')
})

test('无质量材料：density=0 可正常派生，密度原样进入 props', () => {
  const massless = materialOf({
    id: 'mat-0',
    name: 'C30-0',
    kind: 'concrete',
    E: 3.0e10,
    nu: 0.2,
    density: 0,
  })
  const section = rectFrameSection('sec-1', '无质量矩形', massless.id, 0.3, 0.6)
  const props = propsOf(section, [massless])
  close(props['density'], 0, 'density=0 原样进入 props')
})

test('rebar-layer：A = Σπd²/4，Iv/Iw 按每根钢筋的位置累加（平行轴）', () => {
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
  // 形心在原点：每根钢筋 dw = dv = ±0.1。
  close(props['Iw'], 4 * (ownI + barArea * 0.1 ** 2), 'rebar Iw')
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
  close(moved['Iw'], Number(base['Iw']), '单 part 的 Iw 不因平移改变')
  close(moved['Iv'], Number(base['Iv']), '单 part 的 Iv 不因平移改变')
  assert.deepEqual(moved['centroidOffset'], [0.5, 0.25])
})

test('组合截面：T / 槽钢 / 角钢 / Z 形 part 的换算截面按平行轴参与（含自身形心偏移）', () => {
  const n = (STEEL.elastic.E * 1000) / (C30.elastic.E * 1000)
  const concrete = { b: 0.6, h: 0.8 }
  const concreteComputed = compute('rect', concrete)
  // 混凝土 part 形心在原点；钢 part 加一个整体偏移，检验"平行轴定理 + 自身形心"。
  const offset = [0.21, 0.12] as const
  const parts = [
    { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: concrete.b, height: concrete.h },
    {
      id: 'part-2',
      role: 'steel',
      materialId: STEEL.id,
      shape: 'tee',
      height: 0.3,
      flangeWidth: 0.2,
      webThickness: 0.01,
      flangeThickness: 0.015,
      offset,
    },
    {
      id: 'part-3',
      role: 'steel',
      materialId: STEEL.id,
      shape: 'channel',
      height: 0.2,
      flangeWidth: 0.073,
      webThickness: 0.007,
      flangeThickness: 0.011,
      offset: [-0.2, -0.15] as const,
    },
    {
      id: 'part-4',
      role: 'steel',
      materialId: STEEL.id,
      shape: 'zed',
      height: 0.2,
      flangeWidth: 0.07,
      webThickness: 0.0025,
      flangeThickness: 0.0025,
    },
    {
      id: 'part-5',
      role: 'steel',
      materialId: STEEL.id,
      shape: 'angle',
      legA: 0.1,
      legB: 0.08,
      thickness: 0.01,
      offset: [0.1, -0.1] as const,
    },
  ] as const
  const section: FrameSection = {
    id: 'sec-1',
    name: 'SRC（含 T / 槽 / 角 / Z）',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC', referenceMaterialId: C30.id },
    parts,
  }

  // 手算：逐 part 取形状公式的几何 + 自身形心偏移，再按 n_i 加权、平行轴。
  const mapped = [
    { computed: concreteComputed, part: parts[0]! },
    { computed: compute('tee', { h: 0.3, bf: 0.2, tw: 0.01, tf: 0.015 }), part: parts[1]! },
    { computed: compute('channel', { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 }), part: parts[2]! },
    { computed: compute('zed', { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 }), part: parts[3]! },
    { computed: compute('angle', { a: 0.1, b: 0.08, t: 0.01 }), part: parts[4]! },
  ]
  let sumNA = 0
  let sumNAy = 0
  let sumNAz = 0
  let sumNIu = 0
  let sumNIv = 0
  for (const [index, entry] of mapped.entries()) {
    const weight = index === 0 ? 1 : n
    const [cy, cz] = entry.computed.centroidOffset ?? [0, 0]
    const [oy, oz] = ('offset' in entry.part ? entry.part.offset : undefined) ?? [0, 0]
    const y = cy + oy
    const z = cz + oz
    sumNA += weight * entry.computed.A
    sumNAy += weight * entry.computed.A * y
    sumNAz += weight * entry.computed.A * z
    sumNIu += weight * (entry.computed.Iw + entry.computed.A * z ** 2)
    sumNIv += weight * (entry.computed.Iv + entry.computed.A * y ** 2)
  }
  const yBar = sumNAy / sumNA
  const zBar = sumNAz / sumNA
  const expectedIw = sumNIu - sumNA * zBar ** 2
  const expectedIv = sumNIv - sumNA * yBar ** 2

  const props = propsOf(section, [C30, STEEL])
  close(props['A'], sumNA, '组合 A_eq')
  close(props['Iw'], expectedIw, '组合 Iw_eq')
  close(props['Iv'], expectedIv, '组合 Iv_eq')
  assert.equal(props['E'], C30.elastic.E * 1000, '参考材料 E 进 IR')
  const composite = props['composite'] as { parts: readonly { role: string; A: number }[] }
  assert.equal(composite.parts.length, parts.length, '每个 part 都要进换算明细')
  close(composite.parts[1]!.A, mapped[1]!.computed.A, '换算明细 A 取 part 自身几何')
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
        bottomFlangeWidth: 0.4,
        bottomFlangeThickness: 0.021,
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
  close(props['Iw'], (0.6 * 0.8 ** 3) / 12 + n * steelIu, '组合 Iw_eq')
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

test('不等翼缘工字型：形心 / A / Iv / Iw / J / 剪切面积按真实上下翼缘计算', () => {
  const h = 0.4
  const b = 0.3
  const tf = 0.02
  const bb = 0.1
  const tb = 0.01
  const tw = 0.012
  const section = uniform('sec-1', {
    id: 'part-1',
    role: 'steel',
    materialId: STEEL.id,
    shape: 'I',
    height: h,
    flangeWidth: b,
    flangeThickness: tf,
    webThickness: tw,
    bottomFlangeWidth: bb,
    bottomFlangeThickness: tb,
  })
  const material = resolveStructMaterial(STEEL)
  const geometry = frameSectionGeometry(section, new Map([[material.id, material]]))
  const hw = h - tf - tb
  const topArea = b * tf
  const bottomArea = bb * tb
  const webArea = hw * tw
  const A = topArea + bottomArea + webArea
  const yTop = h - tf / 2
  const yBottom = tb / 2
  const yWeb = tb + hw / 2
  const yc = (topArea * yTop + bottomArea * yBottom + webArea * yWeb) / A
  const rectI = (width: number, height: number): number => (width * height ** 3) / 12
  const Iw =
    rectI(b, tf) +
    topArea * (yTop - yc) ** 2 +
    rectI(bb, tb) +
    bottomArea * (yBottom - yc) ** 2 +
    rectI(tw, hw) +
    webArea * (yWeb - yc) ** 2
  const Iv = (tf * b ** 3 + tb * bb ** 3 + hw * tw ** 3) / 12
  const J = (b * tf ** 3 + bb * tb ** 3 + hw * tw ** 3) / 3
  close(geometry.A, A, '不等翼缘 A')
  close(geometry.Iv, Iv, '不等翼缘 Iv')
  close(geometry.Iw, Iw, '不等翼缘 Iw')
  close(geometry.J, J, '不等翼缘 J')
  close(geometry.Asv, webArea, '不等翼缘 Asv（腹板）')
  close(geometry.Asw, topArea + bottomArea, '不等翼缘 Asw（上下翼缘）')
  assert.ok(geometry.centroidOffset !== undefined, '不等翼缘形心不在 h/2')
  close(geometry.centroidOffset![0], 0, '形心 w 偏移')
  close(geometry.centroidOffset![1], yc - h / 2, '形心 v 偏移')

  // 对称 I（下翼缘 = 上翼缘）与 v9 一致：形心仍在 h/2（不写偏移）。
  const symmetric = uniform('sec-2', {
    id: 'part-1',
    role: 'steel',
    materialId: STEEL.id,
    shape: 'I',
    height: h,
    flangeWidth: b,
    flangeThickness: tf,
    webThickness: tw,
    bottomFlangeWidth: b,
    bottomFlangeThickness: tf,
  })
  const symmetricGeometry = frameSectionGeometry(
    symmetric,
    new Map([[material.id, material]]),
  )
  assert.equal(symmetricGeometry.centroidOffset, undefined)
})

test('不等翼缘 taper：段中点同时插值上下翼缘宽 / 厚', () => {
  const part = (
    b: number,
    tf: number,
    bb: number,
    tb: number,
    h: number,
    tw: number,
  ): SectionPart => ({
    id: 'part-1',
    role: 'steel',
    materialId: STEEL.id,
    shape: 'I',
    height: h,
    flangeWidth: b,
    flangeThickness: tf,
    webThickness: tw,
    bottomFlangeWidth: bb,
    bottomFlangeThickness: tb,
  })
  const root = uniform('sec-1', part(0.3, 0.02, 0.12, 0.01, 0.4, 0.012))
  const tip = uniform('sec-2', part(0.2, 0.012, 0.07, 0.006, 0.3, 0.008))
  const model: StructModel = {
    name: '不等翼缘变截面',
    frameSections: [root, tip],
    surfaceSections: [],
    solidSections: [],
    materials: [STEEL],
    members: [
      {
        id: 1,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            { at: 1, sectionId: 'sec-2' },
          ],
        },
        taperSegments: 4,
      } as never,
    ],
  }
  const result = deriveAnalysisModel(model)
  const materials = new Map([[STEEL.id, resolveStructMaterial(STEEL)]])
  for (const [index, element] of result.model.elements.entries()) {
    const at = (index + 0.5) / 4
    const lerp = (a: number, b: number): number => a + (b - a) * at
    const midpoint = uniform(
      'tmp',
      part(
        lerp(0.3, 0.2),
        lerp(0.02, 0.012),
        lerp(0.12, 0.07),
        lerp(0.01, 0.006),
        lerp(0.4, 0.3),
        lerp(0.012, 0.008),
      ),
    )
    const expected = frameSectionGeometry(midpoint, materials)
    const props = element.props ?? {}
    close(props['A'], expected.A, `第 ${index + 1} 段 A`)
    close(props['Iv'], expected.Iv, `第 ${index + 1} 段 Iv`)
    close(props['Iw'], expected.Iw, `第 ${index + 1} 段 Iw`)
    close(props['J'], expected.J, `第 ${index + 1} 段 J`)
    close(props['Asv'], expected.Asv, `第 ${index + 1} 段 Asv`)
    close(props['Asw'], expected.Asw, `第 ${index + 1} 段 Asw`)
  }
})

test('frameSectionHeight：组合截面含不等翼缘 I（同包络中心）时总高不受自身形心偏移夸大', () => {
  const composite: FrameSection = {
    id: 'sec-comp-asym',
    name: '矩形包不等翼缘 H',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC', referenceMaterialId: C30.id },
    parts: [
      { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.6, height: 0.6 },
      {
        id: 'part-2',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'I',
        height: 0.6,
        flangeWidth: 0.3,
        flangeThickness: 0.025,
        webThickness: 0.012,
        bottomFlangeWidth: 0.1,
        bottomFlangeThickness: 0.01,
      },
    ],
  }
  close(frameSectionHeight(composite), 0.6, '同高包络总高应精确等于 0.6 m')
})
