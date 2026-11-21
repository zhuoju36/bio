import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { NODE_SNAP_TOLERANCE, hashAnalysisModel } from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  DocumentMember,
  LoadPattern,
  MaterialDef,
  SectionDef,
  SectionProperties,
  SurfaceLoad,
} from '@zhuoju36/bio-struct-analysis'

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
  // 最小 StructModel 没有 analysisConfig：IR 不写 analysisType，缺省即静力（向后兼容）。
  assert.equal(result.model.analysisType, undefined)
  assert.equal(result.model.analysisOptions, undefined)
  assert.equal(
    result.fingerprint,
    'default/v10',
    'v6 = 截面改按形状注册表算特性；v7 = 复合截面换算；v8 = 板/墙开始派生成 shell4；' +
      'v9 = 面荷载接通壳单元（楼面/墙面压力进 IR）；v10 = IR 携带分析类型（linear/modal/buckling）',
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

/* ─────────── behavior='load-only'：虚面不参与刚度，只做导荷 ─────────── */

/**
 * 虚面的截面：**故意没有 params.thickness**。
 *
 * load-only 不派生 `shell4`，壳厚对它没有意义；文档校验也按 behavior 区分
 * （见 validate-document.test.ts）。这里用它钉住"派生真的没读截面"。
 */
const VIRTUAL_SECTION: SectionDef = {
  id: 8,
  name: '虚面（不参刚，无壳厚）',
  shape: 'rect',
  params: {},
}

/** 6 m × 4 m 矩形楼面的四角点（沿周边 1→2→3→4）。 */
const VIRTUAL_CORNERS = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
] as const

/**
 * 一块 load-only 虚面 + 沿四边的四根梁（member 1 是虚面，2..5 是梁）。
 *
 * 四根梁的端点恰好落在虚面四角上，所以导荷时每条边都能找到"与边重合"的构件；
 * 结点也全部复用（不应产生只属于虚面的孤立结点）。
 */
function virtualSlabModel(patch: Partial<StructModel> = {}): StructModel {
  return {
    name: '虚面导荷',
    sections: [BEAM_SECTION, VIRTUAL_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'slab',
        behavior: 'load-only',
        sectionId: 8,
        materialId: 6,
        points: [VIRTUAL_CORNERS[0], VIRTUAL_CORNERS[2]],
        corners: VIRTUAL_CORNERS,
      },
      { id: 2, kind: 'beam', sectionId: 5, materialId: 6, points: [VIRTUAL_CORNERS[0], VIRTUAL_CORNERS[1]] },
      { id: 3, kind: 'beam', sectionId: 5, materialId: 6, points: [VIRTUAL_CORNERS[1], VIRTUAL_CORNERS[2]] },
      { id: 4, kind: 'beam', sectionId: 5, materialId: 6, points: [VIRTUAL_CORNERS[2], VIRTUAL_CORNERS[3]] },
      { id: 5, kind: 'beam', sectionId: 5, materialId: 6, points: [VIRTUAL_CORNERS[3], VIRTUAL_CORNERS[0]] },
    ],
    ...patch,
  }
}

/** 一个"单样式、单工况"的面荷载夹具（默认作用在虚面 1 上、global-Z）。 */
function surfaceCase(
  q: number,
  options: {
    readonly member?: number
    readonly direction?: SurfaceLoad['direction']
    readonly factor?: number
    readonly kind?: LoadPattern['kind']
  } = {},
): Pick<StructModel, 'patterns' | 'loadCases'> {
  const load: SurfaceLoad = {
    kind: 'surface',
    member: options.member ?? 1,
    direction: options.direction ?? 'global-Z',
    q,
  }
  return {
    patterns: [
      {
        id: 10,
        name: '楼面荷载样式',
        kind: options.kind ?? 'live',
        loads: [load],
      },
    ],
    loadCases: [
      {
        id: 10,
        name: '楼面荷载',
        patterns: [{ patternId: 10, factor: options.factor ?? 1 }],
      },
    ],
  }
}

/** 某单元在本工况内各条 ElementLoad 的分量之和（IR 允许多条荷载线性叠加）。 */
function summedComponents(result: ReturnType<typeof deriveAnalysisModel>, element: number): number[] {
  const loads = result.model.loadCases?.[0]?.elementLoads ?? []
  const total = [0, 0, 0, 0, 0, 0]
  for (const load of loads) {
    if (load.element !== element) continue
    for (const [index, value] of load.components.entries()) {
      total[index] = (total[index] ?? 0) + value
    }
  }
  return total
}

test('load-only：不派生单元（不进 elements / memberToElement），但四角点仍落结点', () => {
  const result = deriveAnalysisModel(virtualSlabModel())

  assert.equal(result.model.elements.length, 4, '只有四根梁派生单元，虚面不参与刚度')
  assert.ok(result.model.elements.every((element) => element.type === 'frame3d'))
  assert.equal(result.memberToElement.get(1), undefined, '虚面没有单元可映射')
  assert.deepEqual(result.memberToNodes.get(1)?.length, 4, '虚面的四角点仍是结点（供导荷/锚点定位）')
  assert.equal(result.model.nodes.length, 4, '虚面角点与梁端点重合，结点全部复用')
  assert.equal(result.model.dofs, 6)
})

test('load-only：只被虚面用到的孤立结点被剔除（不带进刚度矩阵）', () => {
  // 只有一根下边梁：其余三个角点没有构件使用。虚面本身不派生单元，所以它们
  // 若保留就是零刚度孤立结点，femrs 会得到奇异矩阵。
  const model: StructModel = {
    name: '孤立结点',
    sections: [BEAM_SECTION, VIRTUAL_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'slab',
        behavior: 'load-only',
        sectionId: 8,
        materialId: 6,
        points: [VIRTUAL_CORNERS[0], VIRTUAL_CORNERS[2]],
        corners: VIRTUAL_CORNERS,
      },
      { id: 2, kind: 'beam', sectionId: 5, materialId: 6, points: [VIRTUAL_CORNERS[0], VIRTUAL_CORNERS[1]] },
    ],
  }
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.nodes.length, 2, '只保留梁用到的两个结点，并重排为 1/2')
  assert.deepEqual(
    result.model.elements[0]?.nodes.length,
    2,
    '单元结点必须跟着重排，不能指向被剔除的 id',
  )
  assert.deepEqual(
    result.memberToNodes.get(1),
    [1, 2],
    '虚面的 memberToNodes 只保留仍然存在的角点结点',
  )
})

test('load-only：用在杆件上 / behavior 未知时派生层显式失败（不静默按 structural）', () => {
  const base = virtualSlabModel()
  const loadOnlyBeam: StructModel = {
    ...base,
    members: base.members.map((member) =>
      member.id === 2 ? { ...member, behavior: 'load-only' } : member,
    ),
  }
  assert.throws(() => deriveAnalysisModel(loadOnlyBeam), /member-behavior-not-applicable[\s\S]*只对板 \/ 墙/)

  const unknown = {
    ...base,
    members: base.members.map((member) =>
      member.id === 2 ? { ...member, behavior: 'no-stiffness' } : member,
    ),
  } as unknown as StructModel
  assert.throws(() => deriveAnalysisModel(unknown), /member-behavior-unknown[\s\S]*structural \/ load-only/)
})

test('load-only → structural 对比：元素数 4→5、虚面变成 shell4（行为切换语义明确）', () => {
  const base = virtualSlabModel()
  const structural: StructModel = {
    ...base,
    sections: [BEAM_SECTION, SLAB_SECTION],
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, behavior: 'structural', sectionId: 7 } : member,
    ),
  }
  const shell = deriveAnalysisModel(structural)
  const virtual = deriveAnalysisModel(base)

  assert.equal(shell.model.elements.length, 5, '结构板派生 shell4，四梁仍有 frame3d')
  assert.equal(shell.model.elements[0]?.type, 'shell4')
  assert.equal(virtual.model.elements.length, 4, '虚面不派生单元')
  assert.ok(virtual.model.elements.every((element) => element.type === 'frame3d'))
  assert.equal(shell.memberToElement.get(1), 1)
  assert.equal(virtual.memberToElement.get(1), undefined)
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

/* ─────────────────── 复合截面：换算截面 → 单元 props ─────────────────── */

/** 纯相对误差断言（截面特性是 1e-3 量级，不能把分母兜到 1）。 */
function relative(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.abs(expected)
  assert.ok(error <= tolerance, `${what}: 实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

/** 从单元 props 取一个数值键；缺键说明派生没写出该量，测试直接失败。 */
function propertyOf(props: Readonly<Record<string, unknown>>, key: string): number {
  const value = props[key]
  assert.equal(typeof value, 'number', `props.${key} 必须是数值，实际 ${String(value)}`)
  // 断言说明：上一行的 typeof 检查已经在运行时保证它是 number（assert.equal 不参与类型收窄）。
  return value as number
}

/** `props.composite` 的形状（派生固定结构；测试只读）。 */
interface CompositeTraceInProps {
  readonly eRef: number
  readonly jApproximation: string
  readonly parts: readonly {
    readonly materialId: number
    readonly role: string
    readonly n: number
    readonly A: number
    readonly Iu: number
    readonly Iv: number
  }[]
}

function compositeTraceOf(
  props: Readonly<Record<string, unknown>>,
): CompositeTraceInProps {
  const value = props['composite']
  assert.ok(value !== undefined, '复合截面的 props 必须带可追溯的 composite 明细')
  // 断言说明：结构由 derive 的固定写法保证（只含下面读的字段），这里只读不写。
  return value as unknown as CompositeTraceInProps
}

const CFST_CONCRETE: MaterialDef = { id: 21, name: 'C40', kind: 'concrete', E: 3.25e10 }
const CFST_STEEL: MaterialDef = { id: 22, name: 'Q355', kind: 'steel', E: 2.06e11 }

// CFST Φ400×12（Q355）+ C40 核心；参考材料取混凝土。
const CFST_D = 0.4
const CFST_T = 0.012
const CFST_DI = CFST_D - 2 * CFST_T
const CFST_N = CFST_STEEL.E / CFST_CONCRETE.E
const CFST_A_STEEL = (Math.PI / 4) * (CFST_D ** 2 - CFST_DI ** 2)
const CFST_I_STEEL = (Math.PI / 64) * (CFST_D ** 4 - CFST_DI ** 4)
const CFST_A_CORE = (Math.PI / 4) * CFST_DI ** 2
const CFST_I_CORE = (Math.PI / 64) * CFST_DI ** 4
const CFST_A_EQ = CFST_N * CFST_A_STEEL + CFST_A_CORE
const CFST_I_EQ = CFST_N * CFST_I_STEEL + CFST_I_CORE
const CFST_AS_EQ = CFST_N * 0.5 * CFST_A_STEEL + 0.9 * CFST_A_CORE

const CFST_SECTION: SectionDef = {
  id: 20,
  name: 'CFST Φ400×12',
  shape: 'composite',
  params: {},
  parts: [
    { materialId: CFST_STEEL.id, shape: 'ring', params: { d: CFST_D, t: CFST_T }, role: 'steel' },
    {
      materialId: CFST_CONCRETE.id,
      shape: 'circle',
      params: { d: CFST_DI },
      role: 'concrete',
    },
  ],
}

/** 一根 4 m 的 CFST 柱；`memberMaterialId` 决定参考材料（21 = 混凝土、22 = 钢）。 */
function cfstModel(memberMaterialId: number, steelE = CFST_STEEL.E): StructModel {
  return {
    name: 'CFST 柱',
    sections: [CFST_SECTION],
    materials: [CFST_CONCRETE, { ...CFST_STEEL, E: steelE }],
    members: [
      {
        id: 1,
        kind: 'column',
        sectionId: CFST_SECTION.id,
        materialId: memberMaterialId,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
  }
}

test('派生（复合截面）：等效 A/I/As 与手算换算截面一致，props.composite 记下每块的 n', () => {
  const result = deriveAnalysisModel(cfstModel(CFST_CONCRETE.id))
  const props = result.model.elements[0]!.props ?? {}

  assert.equal(propertyOf(props, 'E'), CFST_CONCRETE.E, '参考材料 E 进刚度矩阵')
  relative(propertyOf(props, 'A'), CFST_A_EQ, 1e-12, '派生 A_eq')
  relative(propertyOf(props, 'Iu'), CFST_I_EQ, 1e-12, '派生 Iu_eq')
  relative(propertyOf(props, 'Iv'), CFST_I_EQ, 1e-12, '派生 Iv_eq')
  relative(propertyOf(props, 'Asu'), CFST_AS_EQ, 1e-12, '派生 Asu_eq')
  relative(propertyOf(props, 'Asv'), CFST_AS_EQ, 1e-12, '派生 Asv_eq')
  assert.equal(propertyOf(props, 'principalAngle'), 0, '复合截面本期假定双轴对称')

  const trace = compositeTraceOf(props)
  assert.equal(trace.eRef, CFST_CONCRETE.E)
  assert.equal(trace.jApproximation, 'transformed', '全闭口/实心 → 标准换算近似')
  assert.deepEqual(
    trace.parts.map((part) => [part.materialId, part.role]),
    [
      [CFST_STEEL.id, 'steel'],
      [CFST_CONCRETE.id, 'concrete'],
    ],
  )
  relative(trace.parts[0]!.n, CFST_N, 1e-15, '钢的模量比 n')
  assert.equal(trace.parts[1]!.n, 1, '参考材料自身的 n 恒为 1')
  relative(trace.parts[0]!.A, CFST_A_STEEL, 1e-15, '明细里的分区 A 是未折算值')
  relative(trace.parts[1]!.Iu, CFST_I_CORE, 1e-15, '明细里的分区 Iu 是未折算值')
})

test('派生（复合截面）：换参考材料（构件引用钢）不改变 E_ref·A_eq / E_ref·I_eq / E_ref·J_eq', () => {
  const asConcrete = deriveAnalysisModel(cfstModel(CFST_CONCRETE.id)).model.elements[0]!.props ?? {}
  const asSteel = deriveAnalysisModel(cfstModel(CFST_STEEL.id)).model.elements[0]!.props ?? {}

  const eConcrete = propertyOf(asConcrete, 'E')
  const eSteel = propertyOf(asSteel, 'E')
  assert.equal(eConcrete, CFST_CONCRETE.E)
  assert.equal(eSteel, CFST_STEEL.E)

  relative(
    eSteel * propertyOf(asSteel, 'A'),
    eConcrete * propertyOf(asConcrete, 'A'),
    1e-12,
    'E_ref·A_eq 与参考材料无关',
  )
  relative(
    eSteel * propertyOf(asSteel, 'Iu'),
    eConcrete * propertyOf(asConcrete, 'Iu'),
    1e-12,
    'E_ref·Iu_eq 与参考材料无关',
  )
  relative(
    eSteel * propertyOf(asSteel, 'J'),
    eConcrete * propertyOf(asConcrete, 'J'),
    1e-12,
    'E_ref·J_eq 与参考材料无关',
  )
  assert.equal(compositeTraceOf(asSteel).eRef, CFST_STEEL.E)
})

test('派生（复合截面）：改一块分区的材料 E 会改变 inputHash（props.composite 被规范化哈希覆盖）', () => {
  const base = deriveAnalysisModel(cfstModel(CFST_CONCRETE.id))
  const stifferSteel = deriveAnalysisModel(
    cfstModel(CFST_CONCRETE.id, CFST_STEEL.E * 1.01),
  )
  assert.notEqual(
    hashAnalysisModel(stifferSteel.model),
    hashAnalysisModel(base.model),
    '钢的 E 变了 → 模量比 n 与等效 A/I 都会变，inputHash 必须不同',
  )
})

test('派生（复合截面）：给 properties 时走权威值，不做换算也不写 composite 明细', () => {
  const section: SectionDef = {
    ...CFST_SECTION,
    properties: { A: 0.2, Iu: 0.003, Iv: 0.003, J: 0.006 },
  }
  const model: StructModel = {
    ...cfstModel(CFST_CONCRETE.id),
    sections: [section],
  }
  const props = deriveAnalysisModel(model).model.elements[0]!.props ?? {}
  assert.equal(propertyOf(props, 'A'), 0.2)
  assert.equal(propertyOf(props, 'J'), 0.006)
  assert.equal(props['composite'], undefined, 'properties 是权威值，不按 parts 重算')
})

test('派生（复合截面）：SRC 用居中 H 型钢可算，J 标记 includes-open 且钢的扭转贡献 < 5%', () => {
  const srcSection: SectionDef = {
    id: CFST_SECTION.id,
    name: 'SRC 600×800 + H400×400',
    shape: 'composite',
    params: {},
    parts: [
      { materialId: CFST_CONCRETE.id, shape: 'rect', params: { b: 0.6, h: 0.8 } },
      {
        materialId: CFST_STEEL.id,
        shape: 'h',
        params: { h: 0.4, b: 0.4, tw: 0.013, tf: 0.021 },
      },
    ],
  }
  const model: StructModel = {
    ...cfstModel(CFST_CONCRETE.id),
    sections: [srcSection],
  }
  const props = deriveAnalysisModel(model).model.elements[0]!.props ?? {}

  // 手算换算截面：混凝土 600×800 + 居中 H400×400×13×21（参考材料 = 混凝土）。
  const n = CFST_STEEL.E / CFST_CONCRETE.E
  const concreteA = 0.6 * 0.8
  const concreteIu = (0.6 * 0.8 ** 3) / 12
  const concreteIv = (0.8 * 0.6 ** 3) / 12
  const h = 0.4
  const b = 0.4
  const tw = 0.013
  const tf = 0.021
  const hw = h - 2 * tf
  const steelA = 2 * b * tf + hw * tw
  const steelIu = 2 * ((b * tf ** 3) / 12 + b * tf * ((h - tf) / 2) ** 2) + (tw * hw ** 3) / 12
  const steelIv = (2 * tf * b ** 3 + hw * tw ** 3) / 12
  const steelJ = (2 * b * tf ** 3 + hw * tw ** 3) / 3
  const concreteJ = ((0.8 * 0.6 ** 3) / 3) * (1 - 0.63 * (0.6 / 0.8))
  const steelContribution = n * steelJ

  relative(propertyOf(props, 'A'), concreteA + n * steelA, 1e-12, 'SRC-H 派生 A_eq')
  relative(propertyOf(props, 'Iu'), concreteIu + n * steelIu, 1e-12, 'SRC-H 派生 Iu_eq')
  relative(propertyOf(props, 'Iv'), concreteIv + n * steelIv, 1e-12, 'SRC-H 派生 Iv_eq')
  relative(propertyOf(props, 'J'), concreteJ + steelContribution, 1e-12, 'SRC-H 派生 J_eq')

  const trace = compositeTraceOf(props)
  assert.equal(trace.jApproximation, 'includes-open', '含开口分区的混合截面必须打标记')
  const steelShare = steelContribution / (concreteJ + steelContribution)
  assert.ok(
    steelShare < 0.05,
    `钢的扭转贡献占比 ${(steelShare * 100).toFixed(4)}% 应远小于 5%`,
  )
})

test('派生（复合截面）：整体开口组合（两块 H，无闭口/实心分区）显式失败', () => {
  const pureOpen: SectionDef = {
    id: CFST_SECTION.id,
    name: '整体开口组合',
    shape: 'composite',
    params: {},
    parts: [
      {
        materialId: CFST_STEEL.id,
        shape: 'h',
        params: { h: 0.2, b: 0.2, tw: 0.008, tf: 0.012 },
        offset: [0, 0],
      },
      {
        materialId: CFST_STEEL.id,
        shape: 'h',
        params: { h: 0.2, b: 0.2, tw: 0.008, tf: 0.012 },
        offset: [0.25, 0],
      },
    ],
  }
  const model: StructModel = {
    ...cfstModel(CFST_CONCRETE.id),
    sections: [pureOpen],
  }
  assert.throws(() => deriveAnalysisModel(model), /整体开口截面/u)
  assert.throws(() => deriveAnalysisModel(model), /properties/u)
})

/* ───────── 真机端到端：CFST 悬臂柱 vs 等效 Timoshenko 闭式解 ───────── */

const HERE = dirname(fileURLToPath(import.meta.url))

/** `FEMRS_MODULE` 显式给了却不存在时直接失败，不悄悄跳过。 */
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}

/**
 * femrs WASM 产物候选路径。
 *
 * 产物不入库，找不到就**跳过**真机用例而不是让整套单元测试失败；
 * 候选覆盖"从 worktree 根跑"与"从包子目录跑"两种 cwd，再加一个相对
 * `derive.test.ts` 的固定深度（`packages/bio-struct-model/src` → 仓库外的 `femrs`）。
 */
const FEMRS_PATH = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
].find((candidate) => existsSync(candidate))

/** 求解器适配层**构建产物**（`tsc -b` 的产物；用 dist 而不是源码，避免跨包加载 TS）。 */
const FEMRS_ADAPTER_ENTRY = resolve(
  HERE,
  '../../bio-struct-solver-femrs/dist/index.js',
)

const E2E_SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : !existsSync(FEMRS_ADAPTER_ENTRY)
      ? '未找到 bio-struct-solver-femrs 的构建产物（先执行 tsc -b）'
      : false

/** 适配层的最小结构类型：只声明本用例用到的两个导出。 */
interface E2ESolver {
  solve(model: AnalysisModel): Promise<{
    readonly cases: Record<string, { readonly displacements?: readonly number[] }>
  }>
}

interface E2ESolverModule {
  readonly FemrsSolver: new (options: {
    readonly load: () => unknown
    readonly derivationFingerprint?: string
  }) => E2ESolver
  readonly createNodeLoader: (options: { readonly modulePath: string }) => () => unknown
}

/**
 * 动态加载求解器适配层。
 *
 * 为什么跨包用相对路径动态 import：本任务的文件所有权只覆盖 `bio-struct-model`，
 * 不能往 `bio-struct-solver-femrs` 里加集成测试；但"真机端到端"必须跑真实内核。
 * 动态 import 的路径是**构建产物**，与包导出完全等价。
 */
async function loadFemrsAdapter(): Promise<E2ESolverModule> {
  const loaded: unknown = await import(pathToFileURL(FEMRS_ADAPTER_ENTRY).href)
  if (typeof loaded !== 'object' || loaded === null) {
    throw new Error('bio-struct-solver-femrs 的模块导出不是对象')
  }
  // 断言说明：ESM 命名空间对象；两个键下面逐个用 typeof 检查后才放进结果。
  const record = loaded as Record<string, unknown>
  const solver = record['FemrsSolver']
  const loader = record['createNodeLoader']
  if (typeof solver !== 'function' || typeof loader !== 'function') {
    throw new Error(
      'bio-struct-solver-femrs 的导出不符合预期：缺 FemrsSolver / createNodeLoader',
    )
  }
  return {
    // 断言说明：上面已确认两者是函数；构造函数在 typeof 下与普通函数无法区分，
    // 这是 JS 的固有局限，运行时会立刻暴露而不是静默。
    FemrsSolver: solver as E2ESolverModule['FemrsSolver'],
    createNodeLoader: loader as E2ESolverModule['createNodeLoader'],
  }
}

test(
  '真机端到端：CFST 悬臂柱（4 m，端部 1000 N）与等效 Timoshenko 闭式解对拍，相对误差 < 1e-9',
  { skip: E2E_SKIP },
  async (t) => {
    const derived = deriveAnalysisModel(cfstModel(CFST_CONCRETE.id))
    const props = derived.model.elements[0]!.props ?? {}
    const E = propertyOf(props, 'E')
    const I = propertyOf(props, 'Iu')
    const As = propertyOf(props, 'Asu')

    // ① 派生出的等效截面必须与手算换算截面一致：E_ref·A_eq、E_ref·I_eq 与参考材料无关。
    relative(E * propertyOf(props, 'A'), CFST_CONCRETE.E * CFST_A_EQ, 1e-12, 'E_ref·A_eq')
    relative(E * I, CFST_CONCRETE.E * CFST_I_EQ, 1e-12, 'E_ref·I_eq')

    // ② 真机求解：4 m 悬臂柱，柱底全约束，柱顶 +X 方向 1000 N。
    const P = 1000
    const L = 4
    const model: AnalysisModel = {
      ...derived.model,
      restraints: [{ node: 1, fixed: 0b111111 }],
      loadCases: [
        {
          name: '端部集中力',
          forces: [{ node: 2, dof: 0, value: P }],
        },
      ],
    }
    const adapter = await loadFemrsAdapter()
    const modulePath = FEMRS_PATH
    assert.ok(modulePath !== undefined, 'E2E_SKIP 为 false 时 femrs 产物必须存在')
    const solver = new adapter.FemrsSolver({
      load: adapter.createNodeLoader({ modulePath }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(model)
    const displacements = result.cases['端部集中力']?.displacements
    assert.ok(displacements !== undefined, '单工况静力求解必须给出位移')

    // ③ 等效匀质悬臂梁 + Timoshenko：δ = P·L³/(3·E·I) + P·L/(G·A_s)。
    // 材料都没给 ν → 派生不写 nu → wasm 绑定层用兼容缺省 0.3（与 femrs 集成测试同一口径）。
    const nu = 0.3
    const G = E / (2 * (1 + nu))
    const analytic = (P * L ** 3) / (3 * E * I) + (P * L) / (G * As)
    const dofs = derived.model.dofs ?? 6
    const index = (2 - 1) * dofs + 0 // 结点 2、自由度 0（X 平动）
    const computed = displacements[index]
    assert.ok(computed !== undefined, '端部位移必须存在')

    const error = Math.abs((computed - analytic) / analytic)
    t.diagnostic(
      `CFST 悬臂柱端部位移：计算 ${computed.toExponential(6)} m，` +
        `Timoshenko ${analytic.toExponential(6)} m（弯曲 ${(
          (P * L ** 3) / (3 * E * I)
        ).toExponential(6)} + 剪切 ${((P * L) / (G * As)).toExponential(6)}），` +
        `相对误差 ${error.toExponential(3)}`,
    )
    assert.ok(
      error < 1e-9,
      `相对误差 ${error.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
    )
  },
)


// ── 分析类型进 IR（v10） ──────────────────────────────────────────

/** 在门式刚架夹具上挂一份分析设置；只关心 `type`，其余字段取缺省。 */
function withAnalysisType(type: 'linear' | 'modal' | 'buckling' | 'p-delta'): StructModel {
  return {
    ...portalFrame(),
    analysisConfig: {
      type,
      discretization: { segmentsPerMember: 1 },
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

test('派生：analysisConfig.type=linear 不写进 IR（缺省语义，旧 IR 逐位不变）', () => {
  const explicitLinear = deriveAnalysisModel(withAnalysisType('linear'))
  const implicit = deriveAnalysisModel(portalFrame())
  assert.equal(explicitLinear.model.analysisType, undefined, 'linear 是缺省，不写进 IR')
  assert.equal(explicitLinear.model.analysisOptions, undefined, '线性静力没有类型参数')
  assert.equal(
    hashAnalysisModel(explicitLinear.model),
    hashAnalysisModel(implicit.model),
    '显式 linear 与不写分析配置等价：不能为同一语义制造两份哈希（会让全部缓存无谓失效）',
  )
})

test('派生：modal 写进 IR 并带缺省模态数（文档层目前没有模数字段）', () => {
  const result = deriveAnalysisModel(withAnalysisType('modal'))
  assert.equal(result.model.analysisType, 'modal')
  assert.deepEqual(result.model.analysisOptions, { numModes: 10 })
})

test('派生：buckling 写进 IR 并带缺省模态数', () => {
  const result = deriveAnalysisModel(withAnalysisType('buckling'))
  assert.equal(result.model.analysisType, 'buckling')
  assert.deepEqual(result.model.analysisOptions, { numModes: 10 })
})

test('派生：尚未实现的类型照样写进 IR，由 IR 校验显式拒绝（不在这里吞掉）', () => {
  // 派生是纯映射，不替校验器做决定；p-delta 必须一路上报，否则会在某处被静默降级。
  const result = deriveAnalysisModel(withAnalysisType('p-delta'))
  assert.equal(result.model.analysisType, 'p-delta')
})

test('派生：linear → modal 改变 inputHash（旧静力结果必须失效）', () => {
  const linear = deriveAnalysisModel(withAnalysisType('linear'))
  const modal = deriveAnalysisModel(withAnalysisType('modal'))
  assert.notEqual(
    hashAnalysisModel(linear.model),
    hashAnalysisModel(modal.model),
    '分析类型是求解输入的一部分：换了类型却同哈希，旧结果会被误认为没过期',
  )
})

test('派生：modal → linear 切换改变 inputHash（旧模态结果不会被当成仍有效）', () => {
  const modal = deriveAnalysisModel(withAnalysisType('modal'))
  const linear = deriveAnalysisModel(withAnalysisType('linear'))
  assert.notEqual(
    hashAnalysisModel(modal.model),
    hashAnalysisModel(linear.model),
    'modal 的 IR 带 analysisType/模态数，linear 不带——切换必然失效',
  )
})
