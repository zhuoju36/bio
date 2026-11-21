import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NODE_SNAP_TOLERANCE } from '@zhuoju36/bio-struct-analysis'
import type { MaterialDef, SectionDef, SectionProperties } from '@zhuoju36/bio-struct-analysis'

import {
  DEFAULT_RULES,
  defaultSectionFrame,
  deriveAnalysisModel,
  isSupportedByDefaultRules,
} from './derive.ts'
import type { DerivationRules } from './derive.ts'
import type { StructModel } from './model.ts'

/**
 * 派生：`ProjectDocument` 形状的工程模型 → `AnalysisModel`（只有 nodes + elements）。
 *
 * 截面/材料一律走定义引用（ADR-0017 §六）：这里每个夹具都带 `sections`/`materials`，
 * 构件只给 `sectionId`/`materialId`。缺引用、缺属性一律显式失败，不猜值。
 */

const COLUMN_SECTION: SectionDef = {
  id: 4,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const BEAM_SECTION: SectionDef = {
  id: 5,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10 }

function portalFrame(): StructModel {
  return {
    name: '门式刚架',
    sections: [COLUMN_SECTION, BEAM_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'column',
        sectionId: 4,
        materialId: 6,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'column',
        sectionId: 4,
        materialId: 6,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'beam',
        sectionId: 5,
        materialId: 6,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
  }
}

test('派生：构件 → 分析单元，且文档没给边界条件时不伪造', () => {
  const result = deriveAnalysisModel(portalFrame())
  assert.equal(result.model.elements.length, 3)
  assert.equal(result.model.dofs, 6, 'frame3d 为 3 平动 + 3 转动')
  assert.equal(result.model.elements[0]!.type, 'frame3d')
  assert.deepEqual(result.memberToElement.get(1), 1)
  // T4b 起派生覆盖 IR 全域：字段总是存在，但文档没给支座/工况/组合时必须是**空**数组，
  // 不能凭空造一个"全约束"或"零荷载"的边界条件。
  assert.deepEqual(result.model.restraints, [])
  assert.deepEqual(result.model.loadCases, [])
  assert.deepEqual(result.model.combinations, [])
  assert.equal(
    result.fingerprint,
    'default/v7',
    'v6 = 截面改按形状注册表算特性；v7 = 板/墙开始派生成 shell4（单元类型与 props 形状都变了）',
  )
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
    sections: [COLUMN_SECTION, BEAM_SECTION],
    materials: [C30],
    members: [
      { id: 1, kind: 'column', sectionId: 4, materialId: 6, points: [[0, 0, 0], [0, 0, 4]] },
      { id: 2, kind: 'beam', sectionId: 5, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
      { id: 3, kind: 'beam', sectionId: 5, materialId: 6, points: [[1e-9, 0, 4], [6, 0, 4]] },
    ],
  }
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.nodes.length, 3, '1e-9 的偏差在 1e-6 容差内')
})

test('派生：截面来自 params（按形状公式算 A/Iu/Iv/J），方向由 defaultSectionFrame 给出', () => {
  const result = deriveAnalysisModel(portalFrame())
  const element = result.model.elements[0]!
  const props = element.props ?? {}
  assert.equal(props['section'], '柱 400×400')
  assert.equal(props['sectionId'], 4)
  // 400×400：A = 0.16 m²；Iu = Iv = 0.4×0.4³/12 = 2.1333e-3 m⁴。
  assert.ok(Math.abs(Number(props['A']) - 0.16) < 1e-15, `A=${String(props['A'])}`)
  const inertia = (0.4 * 0.4 ** 3) / 12
  assert.ok(Math.abs(Number(props['Iu']) - inertia) < 1e-15, `Iu=${String(props['Iu'])}`)
  assert.ok(Math.abs(Number(props['Iv']) - inertia) < 1e-15, `Iv=${String(props['Iv'])}`)
  assert.equal(props['b'], undefined, '按形状算时不再输出 b/h：适配层只认 A/Iu/Iv/J')
  assert.equal(props['h'], undefined)
  assert.equal(props['principalAngle'], 0, '双轴对称矩形的主轴转角是 0')
  assert.deepEqual(props['bDir'], [1, 0, 0])
  assert.deepEqual(props['hDir'], [0, 1, 0])
  assert.equal(props['E'], 3.0e10, 'E 来自 MaterialDef，不是构件上的字面量')
  assert.equal(element.material, 'C30', 'IR 的材料标识是材料名')
  assert.equal(props['material'], 'C30')
})

test('派生：截面直接给 properties 时输出 A/Iu/Iv/J，且不被 params 覆盖', () => {
  const section: SectionDef = {
    id: 9,
    name: '圆形 500',
    shape: 'circle',
    params: { d: 0.5 },
    properties: { A: 0.196, Iu: 0.00307, Iv: 0.00307, J: 0.00614 },
  }
  const model: StructModel = {
    name: '特性截面',
    sections: [section],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 9, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  const element = deriveAnalysisModel(model).model.elements[0]!
  assert.equal(element.props?.['A'], 0.196)
  assert.equal(element.props?.['Iu'], 0.00307)
  assert.equal(element.props?.['Iv'], 0.00307)
  assert.equal(element.props?.['J'], 0.00614)
  assert.equal(element.props?.['b'], undefined, 'properties 为权威来源时不再输出 b/h')
  assert.equal(element.props?.['h'], undefined)
})

test('派生：properties 与 params 同时给出时 properties 优先，不混用两套截面', () => {
  const section: SectionDef = {
    id: 9,
    name: '矩形 300×600（带特性）',
    shape: 'rect',
    params: { b: 0.3, h: 0.6 },
    properties: { A: 1, Iu: 2, Iv: 3, J: 4 },
  }
  const model: StructModel = {
    name: '双来源',
    sections: [section],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 9, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  const element = deriveAnalysisModel(model).model.elements[0]!
  assert.equal(element.props?.['A'], 1)
  assert.equal(element.props?.['b'], undefined, '不得让适配层拿 b/h 覆盖显式特性')
})

test('派生：properties 缺 A/Iu/Iv/J 时显式失败', () => {
  const section: SectionDef = {
    id: 9,
    name: '坏特性',
    shape: 'rect',
    params: { b: 0.3, h: 0.6 },
    // 运行时畸形文档：类型外构造，验证派生会逐项报告缺什么。
    properties: { A: 0.18 } as unknown as SectionProperties,
  }
  const model: StructModel = {
    name: '坏特性',
    sections: [section],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 9, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /Iu \/ Iv \/ J 缺失或不是正数/)
})

test('派生：矩形截面缺 b/h 时显式失败并说明补什么', () => {
  const section: SectionDef = { id: 9, name: '缺尺寸', shape: 'rect', params: { b: 0.3 } }
  const model: StructModel = {
    name: '缺尺寸',
    sections: [section],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 9, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  // 消息必须点名缺的是"高（h）"，而不是只丢一句 TypeError。
  assert.throws(() => deriveAnalysisModel(model), /params\.h（高）/)
})

test('派生：形状未知且没有 properties 时显式失败，并列出可用形状', () => {
  // 旧拼写 'H' 已从 SectionShape 移除：类型外构造，验证运行时不会把它当合法形状。
  const section = {
    id: 9,
    name: '旧形状名',
    shape: 'H',
    params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
  } as unknown as SectionDef
  const model: StructModel = {
    name: '未知形状',
    sections: [section],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 9, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(model),
    (error: unknown) =>
      error instanceof Error &&
      /没有可用的计算公式/u.test(error.message) &&
      /rect \/ circle \/ ring \/ h/u.test(error.message),
  )
})

test('派生：circle 只给 params 也能算（不再要求写死 properties）', () => {
  const section: SectionDef = { id: 9, name: '圆形 500', shape: 'circle', params: { d: 0.5 } }
  const model: StructModel = {
    name: '圆形',
    sections: [section],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 9, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  const props = deriveAnalysisModel(model).model.elements[0]!.props ?? {}
  assert.ok(Math.abs(Number(props['A']) - (Math.PI * 0.25) / 4) < 1e-15)
  assert.ok(Math.abs(Number(props['Iu']) - (Math.PI * 0.5 ** 4) / 64) < 1e-15)
  assert.ok(Math.abs(Number(props['J']) - (Math.PI * 0.5 ** 4) / 32) < 1e-15)
})

test('派生：构件缺 sectionId 时显式失败，不按默认截面处理', () => {
  const model: StructModel = {
    name: '缺截面',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /没有 sectionId/)
})

test('派生：sectionId 悬空时显式失败', () => {
  const model: StructModel = {
    name: '悬空截面',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 999, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /不存在的截面 999/)
})

test('派生：构件缺 materialId 时显式失败，不猜 E', () => {
  const model: StructModel = {
    name: '缺材料',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 5, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /缺少 materialId/)
})

test('派生：materialId 悬空时显式失败', () => {
  const model: StructModel = {
    name: '悬空材料',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 5, materialId: 999, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /不存在的材料 999/)
})

test('派生：材料缺 E 或 E 非法时显式失败，绝不猜一个值', () => {
  // 类型上说 MaterialDef 必须有 E；这是"运行时畸形文档"的模拟，验证派生仍能给出
  // 可操作原因而不是 NaN 一路流进刚度矩阵。
  const missingE = { id: 6, name: '坏材料', kind: 'concrete' } as unknown as MaterialDef
  const modelWithMissing: StructModel = {
    name: '缺 E',
    sections: [BEAM_SECTION],
    materials: [missingE],
    members: [
      { id: 1, kind: 'beam', sectionId: 5, materialId: 6, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(modelWithMissing),
    /缺少有效的弹性模量 E/,
  )

  const nanE: MaterialDef = { id: 6, name: '坏材料', kind: 'concrete', E: Number.NaN }
  const modelWithNaN: StructModel = {
    ...modelWithMissing,
    materials: [nanE],
  }
  assert.throws(() => deriveAnalysisModel(modelWithNaN), /缺少有效的弹性模量 E/)
})

/* ─────────────── 板 / 墙 → shell4（显式四角点 + 显式厚度） ─────────────── */

/**
 * 板截面：`params.thickness` 是壳厚的**唯一**来源。
 *
 * 形状名仍写 `rect` 只是标识：壳派生只读 `thickness`，不按形状算 A/Iu/Iv/J
 * （文档校验器对"只被板/墙引用"的截面不要求 b/h，见 validate-document.ts）。
 */
const SLAB_SECTION: SectionDef = {
  id: 7,
  name: '板 t=200',
  shape: 'rect',
  params: { thickness: 0.2 },
}

/** 水平板四角点（沿周边顺序 1→2→3→4）；points 用其对角 corners[0] / corners[2]。 */
const SLAB_CORNERS = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
] as const

/** 一块水平板：corners 给出 4 个结点，points 只是两个对角角点。 */
function slabModel(patch: Partial<StructModel> = {}): StructModel {
  return {
    name: '板',
    sections: [SLAB_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'slab',
        sectionId: 7,
        materialId: 6,
        points: [SLAB_CORNERS[0], SLAB_CORNERS[2]],
        corners: SLAB_CORNERS,
      },
    ],
    ...patch,
  }
}

test('派生：板 → shell4，4 个结点来自显式 corners，props 为 E / thickness / nu', () => {
  const result = deriveAnalysisModel(slabModel())
  const element = result.model.elements[0]
  assert.equal(element?.type, 'shell4')
  assert.equal(element?.nodes.length, 4, '平壳是 4 结点单元')
  assert.equal(result.model.dofs, 6, '平壳每结点 6 自由度（u,v,w,θx,θy,θz）')

  const coords = element?.nodes.map((id) =>
    result.model.nodes.find((node) => node.id === id)?.coords,
  )
  assert.deepEqual(
    coords,
    [
      [0, 0, 0],
      [6, 0, 0],
      [6, 4, 0],
      [0, 4, 0],
    ],
    '结点坐标必须就是 corners 的顺序',
  )
  assert.equal(result.memberToNodes.get(1)?.length, 4)

  assert.equal(element?.props?.['E'], 3.0e10, 'E 由材料统一补进 props')
  assert.equal(element?.props?.['thickness'], 0.2)
  assert.equal(
    element?.props?.['nu'],
    0.2,
    '材料没给 ν 时派生显式写 0.2——壳内核没有缺省 ν，不能留给适配层编',
  )
  assert.equal(element?.props?.['bDir'], undefined, '壳不写截面方向 bDir/hDir')

  assert.equal(isSupportedByDefaultRules('slab'), true)
  assert.equal(isSupportedByDefaultRules('wall'), true)
  assert.equal(isSupportedByDefaultRules('beam'), true)
})

test('派生：墙 → shell4，材料给了 ν 时用材料值，不被 0.2 覆盖', () => {
  const model: StructModel = {
    name: '墙',
    sections: [{ id: 8, name: '墙 t=300', shape: 'rect', params: { thickness: 0.3 } }],
    materials: [{ ...C30, nu: 0.25 }],
    members: [
      {
        id: 1,
        kind: 'wall',
        sectionId: 8,
        materialId: 6,
        points: [
          [0, 0, 0],
          [4, 0, 3],
        ],
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [4, 0, 3],
          [0, 0, 3],
        ],
      },
    ],
  }
  const result = deriveAnalysisModel(model)
  const element = result.model.elements[0]
  assert.equal(element?.type, 'shell4')
  assert.equal(element?.props?.['nu'], 0.25)
  assert.equal(element?.props?.['thickness'], 0.3)
})

test('派生：板/墙缺 corners 时显式失败，不用 points + 宽度方向猜', () => {
  const model = slabModel({
    members: [
      {
        id: 1,
        kind: 'slab',
        sectionId: 7,
        materialId: 6,
        points: [
          [0, 0, 0],
          [6, 4, 0],
        ],
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(model),
    /shell-corners-missing[\s\S]*宽度方向[\s\S]*矩形/,
  )
})

test('派生：points 与 corners 不一致时显式失败（壳结点与端点锚点不能各说各话）', () => {
  const model = slabModel({
    members: [
      {
        id: 1,
        kind: 'slab',
        sectionId: 7,
        materialId: 6,
        // 相邻角点（应为对角 corners[0] / corners[2]）：壳结点与 points 锚点会错位。
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
        corners: SLAB_CORNERS,
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(model),
    /shell-corners-inconsistent[\s\S]*points 首点/,
  )
})

test('派生：corners 相邻点重合 / 共线时显式失败（不退化成零面积单元）', () => {
  const duplicate = slabModel({
    members: [
      {
        id: 1,
        kind: 'slab',
        sectionId: 7,
        materialId: 6,
        points: [
          [0, 0, 0],
          [6, 4, 0],
        ],
        corners: [
          [0, 0, 0],
          [0, 0, 0],
          [6, 4, 0],
          [0, 4, 0],
        ],
      },
    ],
  })
  assert.throws(() => deriveAnalysisModel(duplicate), /member-corners-degenerate/)

  const collinear = slabModel({
    members: [
      {
        id: 1,
        kind: 'slab',
        sectionId: 7,
        materialId: 6,
        points: [
          [0, 0, 0],
          [2, 0, 0],
        ],
        corners: [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
          [3, 0, 0],
        ],
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(collinear),
    /member-corners-degenerate[\s\S]*面积为零/,
  )
})

test('派生：板/墙截面缺 params.thickness 时显式失败，不按 b/h 猜', () => {
  const model = slabModel({
    sections: [BEAM_SECTION],
    members: [
      {
        id: 1,
        kind: 'slab',
        sectionId: 5,
        materialId: 6,
        points: [SLAB_CORNERS[0], SLAB_CORNERS[2]],
        corners: SLAB_CORNERS,
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(model),
    /shell-section-thickness-missing[\s\S]*params\.thickness/,
  )
})

test('派生：板/墙截面厚度非正 / NaN 时显式失败', () => {
  for (const thickness of [0, -0.2, Number.NaN]) {
    const model = slabModel({
      sections: [
        { id: 9, name: '坏板截面', shape: 'rect', params: { thickness } },
      ],
      members: [
        {
          id: 1,
          kind: 'slab',
          sectionId: 9,
          materialId: 6,
          points: [SLAB_CORNERS[0], SLAB_CORNERS[2]],
          corners: SLAB_CORNERS,
        },
      ],
    })
    assert.throws(
      () => deriveAnalysisModel(model),
      /shell-section-thickness-invalid[\s\S]*正的有限数/,
      `厚度 ${String(thickness)} 必须被拒绝`,
    )
  }
})

test('派生：shell4 的 points 必须恰好是两个对角角点（4 个会被误当成壳结点）', () => {
  const model = slabModel({
    members: [
      {
        id: 1,
        kind: 'slab',
        sectionId: 7,
        materialId: 6,
        points: SLAB_CORNERS,
        corners: SLAB_CORNERS,
      },
    ],
  })
  assert.throws(() => deriveAnalysisModel(model), /points 表示两个\*\*对角角点\*\*/)
})

test('派生：支撑 / 桁架杆 / 基础仍显式拒绝（不按 frame3d / shell4 偷算）', () => {
  for (const kind of ['brace', 'truss', 'foundation'] as const) {
    const model: StructModel = {
      name: kind,
      sections: [BEAM_SECTION],
      materials: [C30],
      members: [
        { id: 1, kind, sectionId: 5, materialId: 6, points: [[0, 0, 0], [6, 0, 0]] },
      ],
    }
    assert.throws(() => deriveAnalysisModel(model), /不支持构件类型/, `${kind} 必须被拒绝`)
    assert.equal(isSupportedByDefaultRules(kind), false)
  }
})

test('派生：可自定义规则（例如把板映射到自定义单元类型与属性）', () => {
  const rules: DerivationRules = {
    ...DEFAULT_RULES,
    elementTypeFor: (member) => (member.kind === 'slab' ? 'shell4' : 'frame3d'),
    propsFor: (_member, { section }) => ({
      section: section.name,
      b: 0.2,
      h: 0.2,
      bDir: [1, 0, 0],
      hDir: [0, 1, 0],
    }),
    fingerprint: 'custom/v1',
  }
  const model = slabModel()
  const result = deriveAnalysisModel(model, rules)
  assert.equal(result.model.elements[0]!.type, 'shell4')
  assert.equal(result.model.elements[0]!.props?.['b'], 0.2)
  assert.equal(result.model.elements[0]!.nodes.length, 4, '结点数仍由 corners 决定')
  assert.equal(result.fingerprint, 'custom/v1')
})

test('派生：frame3d 要求恰好 2 个控制点，3/4 个不再拖到求解器才拒绝', () => {
  const model: StructModel = {
    name: '三控制点梁',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'beam',
        sectionId: 5,
        materialId: 6,
        points: [
          [0, 0, 4],
          [3, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /派生为 frame3d 需要恰好 2 个控制点/)
})

test('派生：坐标必须是有限数值，NaN 不会静默通过', () => {
  const model: StructModel = {
    name: 'NaN 坐标',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 5, materialId: 6, points: [[0, 0, 4], [Number.NaN, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /第 2 个控制点必须是 3 个有限数值/)
})

test('派生：points 为 null 时抛可操作错误，不是原生 TypeError', () => {
  const model = {
    name: '坏 points',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [{ id: 1, kind: 'beam', sectionId: 5, materialId: 6, points: null }],
  } as unknown as StructModel
  assert.throws(() => deriveAnalysisModel(model), /构件 1.*points 必须是数组/)
})

test('派生：members 为 null 时抛可操作错误，指出字段名', () => {
  const model = { name: '坏 members', members: null } as unknown as StructModel
  assert.throws(
    () => deriveAnalysisModel(model),
    /document-malformed: 文档字段 members 必须是数组/,
  )
})

test('派生：控制点不足时显式失败', () => {
  const model: StructModel = {
    name: '坏构件',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [{ id: 1, kind: 'beam', sectionId: 5, materialId: 6, points: [[0, 0, 0]] }],
  }
  assert.throws(() => deriveAnalysisModel(model), /至少需要两个控制点/)
})

test('派生：两个控制点重合时无法确定截面方向', () => {
  assert.throws(
    () =>
      defaultSectionFrame({
        id: 1,
        kind: 'beam',
        points: [
          [0, 0, 0],
          [0, 0, 0],
        ],
      }),
    /两个控制点重合/,
  )
})

test('坐标量化：派生与文档校验器用同一个容差（否则会在边界上分裂）', () => {
  // ADR-0017 §三 / 路线图 T4：derive.ts 的 quantize 已换成契约包的 nodeKey。
  // 这条断言保证两边的默认容差不会各自漂移——漂移的后果是"校验说同一结点、
  // 派生却合并成两个"。
  assert.equal(DEFAULT_RULES.nodeTolerance, NODE_SNAP_TOLERANCE)
})

test('坐标量化：跨量化边界的两点不合并，即使欧氏距离小于容差', () => {
  // 4e-7 与 6e-7 的差是 2e-7 < 1e-6，但逐轴 Math.round 把它们分到两个格子里。
  // 这正是 nodeKey 用逐轴量化而非欧氏距离的原因，派生必须与校验器一致。
  const model: StructModel = {
    name: '量化边界',
    sections: [BEAM_SECTION],
    materials: [C30],
    members: [
      { id: 1, kind: 'beam', sectionId: 5, materialId: 6, points: [[0.0000004, 0, 0], [6, 0, 0]] },
      { id: 2, kind: 'beam', sectionId: 5, materialId: 6, points: [[0.0000006, 0, 0], [6, 1, 0]] },
    ],
  }
  const result = deriveAnalysisModel(model)
  assert.notEqual(
    result.memberToNodes.get(1)![0],
    result.memberToNodes.get(2)![0],
    '跨边界的两点必须保持为两个结点',
  )
})
