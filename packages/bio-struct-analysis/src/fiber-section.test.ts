/**
 * 纤维离散（`fiber-section.ts`）与 `section-shapes` 解析公式的对拍。
 *
 * 核心断言：**纤维积出的 `A / Iu / Iv` 必须与 `compute()` 的解析值同量级于
 * 机器精度**（保矩带离散对一阶/二阶矩是恒等变换，不是"加密才收敛"的近似）。
 * 对拍容差写 `1e-12` 相对误差——留出浮点累加舍入，但比任何"几何近似"都严。
 *
 * 另外锁三件事：
 *  - `part.offset = [Δb, Δh]` 落到纤维坐标是 `z += Δb, y += Δh`（方向写错会让
 *    组合截面的形心和弯矩整体偏移）；
 *  - `rebar-layer` 每根钢筋一根纤维、位置是"钢筋群形心 + offset"；
 *  - 密度覆盖只改变**非线性应力的分辨率**，不改变 A/Iu/Iv（这是本方案的卖点）；
 *    非线性收敛用 `σ = y³` 的强制位移场单独验（见最后一个用例）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_FIBER_COLUMNS,
  DEFAULT_FIBER_LAYERS,
  fiberSection,
  normalizeMaterialTable,
} from './fiber-section.ts'
import type { FiberSection } from './fiber-section.ts'
import {
  createBuiltinSectionShapeRegistry,
} from './section-shapes.ts'
import type { FrameSection, SectionPart, StructMaterial } from './document.ts'

/** 相对误差断言：`|actual − expected| / max(|expected|, 1)`。 */
function close(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.max(Math.abs(expected), 1)
  assert.ok(error <= tolerance, `${what}: 实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

/** 钢材材料（E 206 GPa、fy 235 MPa）。 */
function steelMaterial(id = 'mat-steel'): StructMaterial {
  return {
    id,
    name: 'Q235',
    kind: 'steel',
    elastic: { E: 206e6, nu: 0.3, density: 78.5 },
    design: { fy: 235e3 },
  }
}

/** 混凝土材料（fc 30 MPa）。 */
function concreteMaterial(id = 'mat-concrete'): StructMaterial {
  return {
    id,
    name: 'C30',
    kind: 'concrete',
    elastic: { E: 30e6, nu: 0.2, density: 25 },
    design: { fc: 30e3 },
  }
}

/** 单 part 截面（uniform）。 */
function uniformSection(part: SectionPart): FrameSection {
  return { id: 'sec-1', name: 'S1', family: 'frame', kind: 'uniform', parts: [part] }
}

/** v8 part → `section-shapes` 的 v7 形状参数（与 `section-summary.js` 同一张表）。 */
function shapeSpecOf(part: SectionPart): { shape: string; params: Record<string, number> } {
  switch (part.shape) {
    case 'rect':
      return { shape: 'rect', params: { b: part.width, h: part.height } }
    case 'circle':
      return { shape: 'circle', params: { d: part.diameter } }
    case 'circle-tube':
      return { shape: 'ring', params: { d: part.outer, t: part.thickness } }
    case 'rect-tube':
      return {
        shape: 'box',
        params: { b: part.outer, h: part.height ?? part.outer, t: part.thickness },
      }
    case 'box':
      return { shape: 'box', params: { b: part.width, h: part.height, t: part.wallThickness } }
    case 'I':
      return {
        shape: 'h',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
          bb: part.bottomFlangeWidth,
          tb: part.bottomFlangeThickness,
        },
      }
    case 'tee':
      return {
        shape: 'tee',
        params: {
          h: part.height,
          bf: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'channel':
      return {
        shape: 'channel',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'angle':
      return { shape: 'angle', params: { a: part.legA, b: part.legB, t: part.thickness } }
    case 'zed':
      return {
        shape: 'zed',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'rebar-layer':
      throw new Error('rebar-layer 没有 v7 形状公式')
    case 'general':
      throw new Error('general 没有 v7 形状公式（它直接携带 A/J/Iv/Iw）')
  }
}

/** 解析截面特性（来自 `section-shapes` 注册表）。 */
function computeOf(part: SectionPart) {
  const { shape, params } = shapeSpecOf(part)
  const spec = createBuiltinSectionShapeRegistry().get(shape)
  assert.ok(spec, `缺少形状公式 ${shape}`)
  return spec.compute(params)
}

/** 各形状的测试夹具（尺寸都取常见工程量级）。 */
const SHAPES: readonly SectionPart[] = [
  { id: 'p1', role: 'concrete', materialId: 'mat-concrete', shape: 'rect', width: 0.4, height: 0.6 },
  { id: 'p1', role: 'concrete', materialId: 'mat-concrete', shape: 'circle', diameter: 0.5 },
  {
    id: 'p1',
    role: 'tube',
    materialId: 'mat-steel',
    shape: 'circle-tube',
    outer: 0.4,
    thickness: 0.012,
  },
  {
    id: 'p1',
    role: 'tube',
    materialId: 'mat-steel',
    shape: 'rect-tube',
    outer: 0.4,
    height: 0.3,
    thickness: 0.01,
  },
  {
    id: 'p1',
    role: 'tube',
    materialId: 'mat-steel',
    shape: 'box',
    width: 0.35,
    height: 0.5,
    wallThickness: 0.012,
  },
  {
    id: 'p1',
    role: 'steel',
    materialId: 'mat-steel',
    shape: 'I',
    height: 0.3,
    flangeWidth: 0.3,
    webThickness: 0.01,
    flangeThickness: 0.015,
    bottomFlangeWidth: 0.3,
    bottomFlangeThickness: 0.015,
  },
  {
    id: 'p1',
    role: 'steel',
    materialId: 'mat-steel',
    shape: 'tee',
    height: 0.3,
    flangeWidth: 0.2,
    webThickness: 0.01,
    flangeThickness: 0.015,
  },
  {
    id: 'p1',
    role: 'steel',
    materialId: 'mat-steel',
    shape: 'channel',
    height: 0.3,
    flangeWidth: 0.1,
    webThickness: 0.01,
    flangeThickness: 0.015,
  },
  {
    id: 'p1',
    role: 'steel',
    materialId: 'mat-steel',
    shape: 'angle',
    legA: 0.12,
    legB: 0.08,
    thickness: 0.01,
  },
  {
    id: 'p1',
    role: 'steel',
    materialId: 'mat-steel',
    shape: 'zed',
    height: 0.3,
    flangeWidth: 0.1,
    webThickness: 0.008,
    flangeThickness: 0.012,
  },
]

const MATERIALS = new Map<string, StructMaterial>([
  ['mat-steel', steelMaterial()],
  ['mat-concrete', concreteMaterial()],
])

test('各形状：纤维积出的 A / Iu / Iv 与 compute() 解析值相差 < 1e-12（相对）', () => {
  for (const part of SHAPES) {
    const computed = computeOf(part)
    const section = fiberSection({ section: uniformSection(part), materials: MATERIALS })
    close(section.area, computed.A, 1e-12, `${part.shape} 面积`)
    close(section.Iv, computed.Iv, 1e-12, `${part.shape} Iv`)
    close(section.Iw, computed.Iw, 1e-12, `${part.shape} Iw`)
    // 形心：v7 形状公式把几何放在"底边 y=0 / 自身包围盒中心 z=0"的框架里，
    // 这里用 part 的原始形心把 part 平移到自身形心，所以组合形心为 0。
    close(section.centroidY, 0, 1e-12, `${part.shape} 形心 y`)
    close(section.centroidZ, 0, 1e-12, `${part.shape} 形心 z`)
    // 边缘包络是真实几何（不是纤维采样点）：rect 的上下边就是 ±h/2。
    assert.equal(section.edges.length, 2, `${part.shape} 应有上下两条边缘`)
  }
})

test('I 不等翼缘：A / Iv / Iw / 形心与手算解析值一致；等翼缘仍走精确的 h/2', () => {
  const height = 0.5
  const topWidth = 0.3
  const topThickness = 0.02
  const bottomWidth = 0.15
  const bottomThickness = 0.03
  const webThickness = 0.01
  const webHeight = height - topThickness - bottomThickness
  const topArea = topWidth * topThickness
  const bottomArea = bottomWidth * bottomThickness
  const webArea = webThickness * webHeight
  const area = topArea + bottomArea + webArea
  const yTop = height - topThickness / 2
  const yBottom = bottomThickness / 2
  const yWeb = bottomThickness + webHeight / 2
  const centroid = (topArea * yTop + bottomArea * yBottom + webArea * yWeb) / area
  const Iw =
    (topWidth * topThickness ** 3) / 12 +
    topArea * (yTop - centroid) ** 2 +
    (bottomWidth * bottomThickness ** 3) / 12 +
    bottomArea * (yBottom - centroid) ** 2 +
    (webThickness * webHeight ** 3) / 12 +
    webArea * (yWeb - centroid) ** 2
  const Iv =
    (topThickness * topWidth ** 3 + bottomThickness * bottomWidth ** 3 + webHeight * webThickness ** 3) /
    12

  const part: SectionPart = {
    id: 'p1',
    role: 'steel',
    materialId: 'mat-steel',
    shape: 'I',
    height,
    flangeWidth: topWidth,
    flangeThickness: topThickness,
    webThickness,
    bottomFlangeWidth: bottomWidth,
    bottomFlangeThickness: bottomThickness,
  }
  const section = fiberSection({ section: uniformSection(part), materials: MATERIALS })
  close(section.area, area, 1e-12, '不等翼缘面积')
  close(section.Iv, Iv, 1e-12, '不等翼缘 Iv（弱轴）')
  close(section.Iw, Iw, 1e-12, '不等翼缘 Iw（强轴）')
  // 形心不再在 h/2：part 平移到自身形心后，包络应为 [-yc, h−yc]。
  assert.ok(Math.abs(centroid - height / 2) > 1e-6, '夹具必须是不等翼缘（形心偏离 h/2）')
  const summary = section.parts[0]!
  close(summary.yMin, -centroid, 1e-12, '形心下缘 = −yc')
  close(summary.yMax, height - centroid, 1e-12, '形心上缘 = h−yc')
  // 与 section-shapes 的 h 形状公式（bb / tb）对拍。
  const computed = computeOf(part)
  close(section.area, computed.A, 1e-12, '不等翼缘 A vs h 公式')
  close(section.Iv, computed.Iv, 1e-12, '不等翼缘 Iv vs h 公式')
  close(section.Iw, computed.Iw, 1e-12, '不等翼缘 Iw vs h 公式')

  // 等翼缘 I：形心走精确的 h/2，与旧实现逐位一致。
  const symmetric = fiberSection({
    section: uniformSection({
      ...part,
      bottomFlangeWidth: topWidth,
      bottomFlangeThickness: topThickness,
    }),
    materials: MATERIALS,
  })
  assert.equal(symmetric.parts[0]!.yMin, -height / 2)
  assert.equal(symmetric.parts[0]!.yMax, height / 2)
})

test('主轴斜的截面：纤维的 Iyz 与 compute() 的 principalAngle 对拍', () => {
  for (const part of SHAPES) {
    const computed = computeOf(part)
    if (computed.principalAngle === undefined) continue
    const section = fiberSection({ section: uniformSection(part), materials: MATERIALS })
    const angle = 0.5 * Math.atan2(2 * section.Ivw, section.Iw - section.Iv)
    close(angle, computed.principalAngle, 1e-12, `${part.shape} principalAngle`)
  }
})

test('边缘包络：真实几何边界（rect 为 ±h/2、圆为 ±d/2），且不参与求和', () => {
  const rect = fiberSection({
    section: uniformSection({
      id: 'p1',
      role: 'concrete',
      materialId: 'mat-concrete',
      shape: 'rect',
      width: 0.3,
      height: 0.5,
    }),
    materials: MATERIALS,
  })
  close(rect.yMin, -0.25, 1e-15, 'rect yMin = −h/2')
  close(rect.yMax, 0.25, 1e-15, 'rect yMax = +h/2')
  // 纤维的最外 y 在子带 Gauss 点内，略小于真实边缘（这是刻意的）。
  let fiberYMax = Number.NEGATIVE_INFINITY
  for (const fiber of rect.fibers) fiberYMax = Math.max(fiberYMax, fiber.y)
  assert.ok(fiberYMax < rect.yMax, '最外纤维应落在几何边缘以内')
  assert.ok(fiberYMax > rect.yMax - 0.02, '40 层时最外纤维距边缘应 < 20mm')

  const circle = fiberSection({
    section: uniformSection({
      id: 'p1',
      role: 'concrete',
      materialId: 'mat-concrete',
      shape: 'circle',
      diameter: 0.5,
    }),
    materials: MATERIALS,
  })
  close(circle.yMin, -0.25, 1e-15, 'circle yMin = −d/2')
  close(circle.yMax, 0.25, 1e-15, 'circle yMax = +d/2')
})

test('组合截面（SRC）：面积/形心/惯性矩等于各 part 的平行轴和', () => {
  const parts: SectionPart[] = [
    {
      id: 'p1',
      role: 'concrete',
      materialId: 'mat-concrete',
      shape: 'rect',
      width: 0.6,
      height: 0.6,
      offset: [0, 0],
    },
    {
      id: 'p2',
      role: 'steel',
      materialId: 'mat-steel',
      shape: 'I',
      height: 0.4,
      flangeWidth: 0.2,
      webThickness: 0.012,
      flangeThickness: 0.02,
      bottomFlangeWidth: 0.2,
      bottomFlangeThickness: 0.02,
      offset: [0, 0],
    },
    {
      id: 'p3',
      role: 'rebar',
      materialId: 'mat-concrete',
      shape: 'rebar-layer',
      barDiameter: 0.025,
      barCount: 4,
      positions: [
        [-0.22, 0.22],
        [0.22, 0.22],
        [-0.22, -0.22],
        [0.22, -0.22],
      ],
      offset: [0, 0],
    },
  ]
  const section: FrameSection = {
    id: 'sec-src',
    name: 'SRC 600×600',
    family: 'frame',
    kind: 'composite',
    parts,
  }
  const fibers = fiberSection({ section, materials: MATERIALS })
  // 各 part 的面积与自身形心惯性矩（解析）。
  const concrete = computeOf(parts[0]!)
  const steel = computeOf(parts[1]!)
  const barArea = (Math.PI * 0.025 ** 2) / 4
  // 钢筋按**点纤维**处理：自身惯性矩 πd⁴/64 忽略（对 25mm 钢筋约占截面 Iu 的
  // 7e-8 相对量；见 fiber-section.ts 文件头的说明）。
  const barIu = 4 * (barArea * 0.22 ** 2)
  const area = concrete.A + steel.A + 4 * barArea
  close(fibers.area, area, 1e-12, '组合面积')
  close(fibers.centroidY, 0, 1e-12, '双轴对称 ⇒ 形心在 0')
  close(fibers.Iw, concrete.Iw + steel.Iw + barIu, 1e-12, '组合 Iw = 平行轴和')
  close(fibers.Iv, concrete.Iv + steel.Iv + barIu, 1e-12, '组合 Iv = 平行轴和')
  // 材料面积统计：混凝土含保护层 + 4 根钢筋（钢筋 materialId 也是混凝土材料）。
  close(
    fibers.materialAreas.get('mat-concrete') ?? Number.NaN,
    concrete.A + 4 * barArea,
    1e-12,
    '混凝土材料面积',
  )
  close(fibers.materialAreas.get('mat-steel') ?? Number.NaN, steel.A, 1e-12, '钢材面积')
  // 3 个 part：每个 part 2 条边缘。
  assert.equal(fibers.edges.length, 6)
  assert.equal(fibers.parts.length, 3)
})

test('rebar-layer：每根钢筋一根纤维，位置 = 钢筋群形心 + offset', () => {
  const part: SectionPart = {
    id: 'p1',
    role: 'rebar',
    materialId: 'mat-steel',
    shape: 'rebar-layer',
    barDiameter: 0.02,
    barCount: 3,
    // 钢筋群形心 = (mean z, mean y) = (0.1, 0.2)
    positions: [
      [0, 0.2],
      [0.1, 0.2],
      [0.2, 0.2],
    ],
    offset: [0.05, -0.1],
  }
  const section = fiberSection({ section: uniformSection(part), materials: MATERIALS })
  assert.equal(section.fibers.length, 3, '每根钢筋一根纤维')
  const barArea = (Math.PI * 0.02 ** 2) / 4
  for (const fiber of section.fibers) close(fiber.area, barArea, 1e-12, '单根面积 πd²/4')
  // 原始位置已在 y=0.2，减钢筋群形心 0.2 后为 0，再加 offset[1] = −0.1。
  for (const fiber of section.fibers) close(fiber.y, -0.1, 1e-12, '钢筋 y')
  const zs = section.fibers.map((fiber) => fiber.z).sort((a, b) => a - b)
  close(zs[0] ?? Number.NaN, -0.05, 1e-12, '钢筋 z 最小')
  close(zs[1] ?? Number.NaN, 0.05, 1e-12, '钢筋 z 中间')
  close(zs[2] ?? Number.NaN, 0.15, 1e-12, '钢筋 z 最大')
  close(section.centroidY, -0.1, 1e-12, 'rebar 截面形心 y')
  close(section.Iw, 0, 1e-12, '三根钢筋共线 y ⇒ Iw = 0')
  close(section.area, 3 * barArea, 1e-12, '三个钢筋面积')
  assert.equal(section.edges.length, 2)
})

test('part.offset = [Δb, Δh]：z += Δb、y += Δh（方向不能反）', () => {
  const base: SectionPart = {
    id: 'p1',
    role: 'concrete',
    materialId: 'mat-concrete',
    shape: 'rect',
    width: 0.2,
    height: 0.4,
  }
  const moved: SectionPart = { ...base, offset: [0.3, -0.5] }
  const a: FiberSection = fiberSection({ section: uniformSection(base), materials: MATERIALS })
  const b: FiberSection = fiberSection({ section: uniformSection(moved), materials: MATERIALS })
  close(b.centroidZ - a.centroidZ, 0.3, 1e-12, 'offset[0] 加在 z（宽）上')
  close(b.centroidY - a.centroidY, -0.5, 1e-12, 'offset[1] 加在 y（高）上')
  // 平移不改变自身惯性矩。
  close(b.Iw, a.Iw, 1e-12, '平移不改变 Iw')
  close(b.Iv, a.Iv, 1e-12, '平移不改变 Iv')
})

test('密度：默认每 part 约 200–400 根纤维；覆盖只改分辨率、不改 A/Iu/Iv', () => {
  const coarse = fiberSection({
    section: uniformSection({
      id: 'p1',
      role: 'concrete',
      materialId: 'mat-concrete',
      shape: 'rect',
      width: 0.4,
      height: 0.6,
      fiber: { nY: 10, nZ: 1 },
    }),
    materials: MATERIALS,
  })
  const fine = fiberSection({
    section: uniformSection({
      id: 'p1',
      role: 'concrete',
      materialId: 'mat-concrete',
      shape: 'rect',
      width: 0.4,
      height: 0.6,
      fiber: { nY: 80, nZ: 4 },
    }),
    materials: MATERIALS,
  })
  // 纤维根数 = 4·nZ·nY（每条子带 4·nZ 根）。
  assert.equal(coarse.fibers.length, 4 * 1 * 10)
  assert.equal(fine.fibers.length, 4 * 4 * 80)
  // A/Iu/Iv 与层数无关（保矩离散对一/二阶矩是恒等）。
  close(fine.area, coarse.area, 1e-13, '面积与密度无关')
  close(fine.Iw, coarse.Iw, 1e-13, 'Iw 与密度无关')
  close(fine.Iv, coarse.Iv, 1e-13, 'Iv 与密度无关')

  // 缺省密度：40 层 × 2 格 × 4 = 320 根。
  const defaulted = fiberSection({
    section: uniformSection({
      id: 'p1',
      role: 'concrete',
      materialId: 'mat-concrete',
      shape: 'rect',
      width: 0.4,
      height: 0.6,
    }),
    materials: MATERIALS,
  })
  assert.equal(DEFAULT_FIBER_LAYERS, 40)
  assert.equal(DEFAULT_FIBER_COLUMNS, 2)
  assert.equal(defaulted.fibers.length, 4 * DEFAULT_FIBER_COLUMNS * DEFAULT_FIBER_LAYERS)
  assert.ok(
    defaulted.fibers.length >= 200 && defaulted.fibers.length <= 400,
    `默认纤维数应在 200–400，实际 ${defaulted.fibers.length}`,
  )
})

test('非线性收敛：σ = y³ 的强制应力场，加密后 ∫σ·y dA 误差按二阶下降', () => {
  // 解析：∫_{-h/2}^{h/2} y³·y·b dy = b·h⁵/80（矩形 0.3 × 0.4，b 沿 z）。
  const width = 0.3
  const height = 0.4
  const expected = (width * height ** 5) / 80
  const errorOf = (nY: number): number => {
    const section = fiberSection({
      section: uniformSection({
        id: 'p1',
        role: 'concrete',
        materialId: 'mat-concrete',
        shape: 'rect',
        width,
        height,
        fiber: { nY, nZ: 1 },
      }),
      materials: MATERIALS,
    })
    let moment = 0
    for (const fiber of section.fibers) {
      const y = fiber.y
      moment += y ** 3 * fiber.area * y
    }
    return Math.abs(moment - expected) / expected
  }
  const coarse = errorOf(10)
  const fine = errorOf(40)
  assert.ok(fine < 1e-5, `40 层时非线性积分相对误差应 < 1e-5，实际 ${fine}`)
  assert.ok(fine < coarse / 10, `加密 4 倍误差应至少降一个量级：${coarse} → ${fine}`)
})

test('材料表：Map 与普通对象等价；缺材料 / 重复形状都显式报错', () => {
  const part: SectionPart = {
    id: 'p1',
    role: 'concrete',
    materialId: 'mat-concrete',
    shape: 'rect',
    width: 0.2,
    height: 0.3,
  }
  const byMap = fiberSection({ section: uniformSection(part), materials: MATERIALS })
  const byObject = fiberSection({
    section: uniformSection(part),
    materials: { 'mat-concrete': concreteMaterial() },
  })
  close(byObject.area, byMap.area, 1e-15, '两种材料表形式结果一致')
  const normalized = normalizeMaterialTable({ a: concreteMaterial('a') })
  assert.equal(normalized.get('a')?.name, 'C30')
})

test('显式失败：空 part / 缺材料 / 尺寸非法 / 未知形状 / 密度非法', () => {
  throwsWith(
    () =>
      fiberSection({
        section: { id: 's', name: '空', family: 'frame', kind: 'uniform', parts: [] },
        materials: MATERIALS,
      }),
    ['没有任何 part'],
  )
  throwsWith(
    () =>
      fiberSection({
        section: uniformSection({
          id: 'p1',
          role: 'steel',
          materialId: 'mat-missing',
          shape: 'rect',
          width: 0.2,
          height: 0.3,
        }),
        materials: MATERIALS,
      }),
    ['mat-missing', '不在材料表'],
  )
  throwsWith(
    () =>
      fiberSection({
        section: uniformSection({
          id: 'p1',
          role: 'concrete',
          materialId: 'mat-concrete',
          shape: 'rect',
          width: 0,
          height: 0.3,
        }),
        materials: MATERIALS,
      }),
    ['width'],
  )
  throwsWith(
    () =>
      fiberSection({
        section: uniformSection({
          id: 'p1',
          role: 'concrete',
          materialId: 'mat-concrete',
          shape: 'rect',
          width: 0.2,
          height: 0.3,
          fiber: { nY: 0 },
        }),
        materials: MATERIALS,
      }),
    ['nY', '正整数'],
  )
  // 运行时出现不认识的形状（类型层面不允许，但文档是外部输入）。
  const unknown = {
    id: 'p1',
    role: 'concrete',
    materialId: 'mat-concrete',
    shape: 'hexagon',
  } as unknown as SectionPart
  throwsWith(
    () => fiberSection({ section: uniformSection(unknown), materials: MATERIALS }),
    ['hexagon', '没有纤维离散'],
  )
  // 圆管壁厚超过半径。
  throwsWith(
    () =>
      fiberSection({
        section: uniformSection({
          id: 'p1',
          role: 'tube',
          materialId: 'mat-steel',
          shape: 'circle-tube',
          outer: 0.2,
          thickness: 0.11,
        }),
        materials: MATERIALS,
      }),
    ['壁厚'],
  )
})

/** 断言抛错且消息包含全部关键字。 */
function throwsWith(run: () => unknown, keywords: readonly string[]): void {
  assert.throws(run, (error) => {
    const message = error instanceof Error ? error.message : String(error)
    for (const keyword of keywords) {
      assert.ok(message.includes(keyword), `错误消息应包含「${keyword}」，实际「${message}」`)
    }
    return true
  })
}
