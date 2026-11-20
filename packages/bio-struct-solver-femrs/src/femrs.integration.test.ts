import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { StructModelStore, rectanglePrincipalMoments } from '@zhuoju36/bio-struct-model'
import type { StructModel } from '@zhuoju36/bio-struct-model'
import type {
  AnalysisElement,
  AnalysisModel,
  SectionProperties,
} from '@zhuoju36/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'

/**
 * femrs WASM 产物的路径。
 *
 * 它是 femrs 的**构建产物**（不入库），因此这里探测多个位置；
 * 找不到就**跳过**集成测试，而不是让整套测试失败——
 * 单元测试用替身模块已覆盖适配层逻辑，这里验证的是与真实内核的联调。
 *
 * `FEMRS_MODULE` 环境变量优先，用于 worktree / CI 中产物不在常见相对位置的情形。
 * 显式给了却找不到时**直接失败**：悄悄跳过会让"我明明指定了模块"变成没有测试。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
]

const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP = FEMRS_PATH === undefined
  ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
  : false

/** 悬臂梁：6 m 长，端部竖向集中力 1000 N。 */
function cantilever(): StructModel {
  // 截面/材料是文档定义引用（ADR-0017 §六），不再是 `section: '300x600'` 字面量。
  return {
    name: '悬臂梁',
    sections: [{ id: 2, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3.0e10 }],
    members: [
      {
        id: 1,
        kind: 'beam',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
  }
}

test('集成：悬臂梁端部挠度与解析解一致（δ = FL³/3EI）', { skip: SKIP }, async () => {
  const store = new StructModelStore(cantilever())
  const derived = store.derive()

  // 补上约束与荷载（最小可用模型）
  const model = {
    ...derived.model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [
      {
        name: '端部荷载',
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })

  const result = await solver.solve(model)
  const caseResult = result.cases['端部荷载']!
  assert.ok(caseResult.displacements, '应有位移结果')

  // 解析解：δ = F·L³ / (3·E·I)
  //   F = 1000 N, L = 6 m, E = 3.0e10 Pa
  //   强轴 I = b·h³/12 = 0.3 × 0.6³ / 12 = 5.4e-3 m⁴
  const I = (0.3 * 0.6 ** 3) / 12
  const analytic = -(1000 * 6 ** 3) / (3 * 3.0e10 * I)

  // 结点 2 的第 2 自由度（竖向，z 平动）：
  // femrs 的位移数组按结点依次排列，每结点 dofs 个
  const dofs = derived.model.dofs
  const index = (2 - 1) * dofs + 2 // 结点编号从 1 开始
  const computed = caseResult.displacements![index]!

  const relativeError = Math.abs((computed - analytic) / analytic)
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
  )
})

test('集成：结果带真实内核版本', { skip: SKIP }, async () => {
  const store = new StructModelStore(cantilever())
  const derived = store.derive()
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const result = await solver.solve({
    ...derived.model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [{ name: '空', forces: [] }],
  })

  assert.equal(result.provenance.solverId, 'femrs')
  assert.match(result.provenance.solverVersion, /^\d+\.\d+\.\d+/)
  assert.equal(result.provenance.derivationFingerprint ?? undefined, undefined)
})

// ── 均布荷载与端部释放：真实内核联调 ─────────────────────────────

/**
 * 试验截面 300×600（宽沿全局 Y、高沿全局 Z），与默认派生规则的 bDir/hDir 一致。
 *
 * 水平梁沿全局 +X，femrs 的局部 y = 全局 Y、局部 z = 全局 Z：
 * 竖向荷载（−Z）对应 `qz < 0`，绕局部 y 弯曲用强轴 `I = b·h³/12`。
 */
const SECTION = {
  E: 3.0e10,
  b: 0.3,
  h: 0.6,
  bDir: [0, 1, 0],
  hDir: [0, 0, 1],
}
const INERTIA = (0.3 * 0.6 ** 3) / 12

/** 全局自由度数组下标：结点号从 1 开始，每结点 6 个自由度。 */
function nodeDof(nodeId: number, dof: number): number {
  return (nodeId - 1) * 6 + dof
}

/** 简支梁：2 个单元、跨中结点 2；两端只约束平动（铰-滚支座）。 */
function simplySupportedBeam(options: {
  readonly span: number
  readonly q: number
}): AnalysisModel {
  const { span, q } = options
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [span / 2, 0, 0] },
      { id: 3, coords: [span, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: SECTION },
      { id: 2, type: 'frame3d', nodes: [2, 3], props: SECTION },
    ],
    restraints: [
      // 平动 X/Y/Z + 扭转 rx：铰支座，弯曲转动保持自由
      { node: 1, fixed: 0b001111 },
      // 平动 Y/Z：滚动支座
      { node: 3, fixed: 0b000110 },
    ],
    loadCases: [
      {
        name: '均布恒载',
        elementLoads: [
          { element: 1, components: [0, 0, -q, 0, 0, 0] },
          { element: 2, components: [0, 0, -q, 0, 0, 0] },
        ],
      },
    ],
  }
}

/**
 * 两跨连续梁：每跨 2 个单元，三处支座，跨中结点为 2 与 4。
 *
 * `hingeAtMiddle` 为真时，中间支座两侧的单元端（单元 2 的 j 端、单元 3 的 i 端）
 * 同时释放 ry/rz——femrs 的端部释放只接受"两端球铰"，
 * 且内核要求同一结点上的自由度要么都被释放、要么都不释放（不能部分释放）。
 */
function twoSpanBeam(options: {
  readonly span: number
  readonly q: number
  readonly hingeAtMiddle: boolean
}): AnalysisModel {
  const { span, q, hingeAtMiddle } = options
  const segment = span / 2
  const elements: AnalysisElement[] = [1, 2, 3, 4].map((id) => ({
    id,
    type: 'frame3d',
    nodes: [id, id + 1],
    props: SECTION,
  }))
  if (hingeAtMiddle) {
    elements[1] = { ...elements[1]!, releases: { j: ['ry', 'rz'] } }
    elements[2] = { ...elements[2]!, releases: { i: ['ry', 'rz'] } }
  }
  return {
    dofs: 6,
    nodes: [0, 1, 2, 3, 4].map((index) => ({
      id: index + 1,
      coords: [segment * index, 0, 0],
    })),
    elements,
    restraints: [
      { node: 1, fixed: 0b001111 },
      { node: 3, fixed: 0b000110 },
      { node: 5, fixed: 0b000110 },
    ],
    loadCases: [
      {
        name: '均布恒载',
        elementLoads: elements.map((element) => ({
          element: element.id,
          components: [0, 0, -q, 0, 0, 0],
        })),
      },
    ],
  }
}

test('集成：简支梁均布荷载跨中挠度 = 5qL⁴/(384EI)', { skip: SKIP }, async (t) => {
  const span = 6
  const q = 10_000
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const result = await solver.solve(simplySupportedBeam({ span, q }))
  const computed = result.cases['均布恒载']!.displacements![nodeDof(2, 2)]!

  const analytic = (-5 * q * span ** 4) / (384 * SECTION.E * INERTIA)
  const relativeError = Math.abs((computed - analytic) / analytic)
  t.diagnostic(
    `跨中挠度：计算 ${computed.toExponential(6)} m，解析 ${analytic.toExponential(6)} m，` +
      `相对误差 ${relativeError.toExponential(3)}`,
  )
  assert.ok(
    relativeError < 0.01,
    `相对误差 ${relativeError.toExponential(3)} 超限 1%：计算 ${computed} vs 解析 ${analytic}`,
  )
})

test('集成：端部释放对照——中间支座两端铰接 vs 刚接', { skip: SKIP }, async (t) => {
  const span = 6
  const q = 10_000
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const rigid = await solver.solve(twoSpanBeam({ span, q, hingeAtMiddle: false }))
  const hinged = await solver.solve(twoSpanBeam({ span, q, hingeAtMiddle: true }))

  const midspan = (r: typeof rigid): number =>
    r.cases['均布恒载']!.displacements![nodeDof(2, 2)]!
  const middleReaction = (r: typeof rigid): number =>
    r.cases['均布恒载']!.reactions![nodeDof(3, 2)]!

  // 连续梁（中间支座刚接）：跨中挠度 qL⁴/(192EI)，中支座反力 5qL/4
  const analyticRigid = (-q * span ** 4) / (192 * SECTION.E * INERTIA)
  const analyticRigidReaction = (5 * q * span) / 4
  // 中间支座两端铰接：每跨成为简支梁，跨中 5qL⁴/(384EI)，中支座反力 qL
  const analyticHinged = (-5 * q * span ** 4) / (384 * SECTION.E * INERTIA)
  const analyticHingedReaction = q * span

  const error = (computed: number, analytic: number): number =>
    Math.abs((computed - analytic) / analytic)

  const rigidError = error(midspan(rigid), analyticRigid)
  const hingedError = error(midspan(hinged), analyticHinged)
  const rigidReactionError = error(middleReaction(rigid), analyticRigidReaction)
  const hingedReactionError = error(middleReaction(hinged), analyticHingedReaction)

  t.diagnostic(
    `跨中挠度：刚接 ${midspan(rigid).toExponential(6)} m（解析 ${analyticRigid.toExponential(6)}），` +
      `两端铰接 ${midspan(hinged).toExponential(6)} m（解析 ${analyticHinged.toExponential(6)}），` +
      `铰接/刚接 = ${(midspan(hinged) / midspan(rigid)).toFixed(3)}`,
  )
  t.diagnostic(
    `中支座反力：刚接 ${middleReaction(rigid).toFixed(1)} N（解析 ${analyticRigidReaction.toFixed(1)}），` +
      `两端铰接 ${middleReaction(hinged).toFixed(1)} N（解析 ${analyticHingedReaction.toFixed(1)}）`,
  )

  assert.ok(rigidError < 1e-6, `刚接跨中挠度误差 ${rigidError.toExponential(3)}`)
  assert.ok(hingedError < 1e-6, `铰接跨中挠度误差 ${hingedError.toExponential(3)}`)
  assert.ok(rigidReactionError < 1e-6, `刚接中支座反力误差 ${rigidReactionError.toExponential(3)}`)
  assert.ok(hingedReactionError < 1e-6, `铰接中支座反力误差 ${hingedReactionError.toExponential(3)}`)
  // 释放改变了结构体系：挠度必须明显变大（刚接为连续梁、铰接为两跨简支）
  assert.ok(midspan(hinged) / midspan(rigid) > 2, '端部释放未生效：铰接与刚接结果几乎相同')
})

/** 悬臂梁：1 个单元沿全局 +X，固定端结点 1；用于验证局部 +y 的方向。 */
function cantileverAlongX(options: {
  readonly span: number
  readonly qy: number
}): AnalysisModel {
  const { span, qy } = options
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [span, 0, 0] },
    ],
    elements: [{ id: 1, type: 'frame3d', nodes: [1, 2], props: SECTION }],
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [
      {
        name: '局部y均布',
        elementLoads: [{ element: 1, components: [0, qy, 0, 0, 0, 0] }],
      },
    ],
  }
}

test('集成：局部 +y 对水平杆件 = 全局 +Y（悬臂梁 udlY 端部挠度 = qL⁴/(8EIz)）', { skip: SKIP }, async (t) => {
  const span = 6
  const q = 10_000
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  // 沿 +X 的水平杆件：femrs 局部 y = 全局 +Y，局部 z = 全局 +Z。
  // 这是最容易搞反的一处——把 udlY 当成竖向荷载，位移会整体错到另一个平面。
  const result = await solver.solve(cantileverAlongX({ span, qy: q }))
  const displacements = result.cases['局部y均布']!.displacements!

  const computedY = displacements[nodeDof(2, 1)]!
  const computedZ = displacements[nodeDof(2, 2)]!
  // 绕局部 z（= 全局 Z）弯曲用弱轴 I = h·b³/12
  const weakInertia = (0.6 * 0.3 ** 3) / 12
  const analyticY = (q * span ** 4) / (8 * SECTION.E * weakInertia)
  const relativeError = Math.abs((computedY - analyticY) / analyticY)

  t.diagnostic(
    `udlY 端部挠度：计算 Y ${computedY.toExponential(6)} m，解析 ${analyticY.toExponential(6)} m，` +
      `相对误差 ${relativeError.toExponential(3)}；Z 向位移 ${computedZ.toExponential(3)} m`,
  )
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computedY} vs 解析 ${analyticY}`,
  )
  assert.ok(Math.abs(computedZ) < 1e-12, `局部 +y 的荷载不应产生全局 Z 向位移，实际 ${computedZ}`)
})

// ── 截面特性两条来源：与真实内核联调 ─────────────────────────────

/** 300×600 矩形截面的显式特性（与 `cantilever()` 里的 b/h 等价）。 */
const EQUIVALENT_PROPERTIES = rectanglePrincipalMoments({ b: 0.3, h: 0.6 })

/**
 * 用显式截面特性描述的悬臂梁文档。
 *
 * `shape` 仍写 `'rect'`，但派生层 `sectionProps` 在 properties 存在时只把
 * `A/Iu/Iv/J` 写进单元 props、**不再输出 b/h**（避免适配层用尺寸覆盖显式特性）。
 * `params` 留空，证明形状尺寸完全不参与解释——这正是此前被
 * `element-prop-missing` 拒绝的那条路径。
 */
function cantileverWithProperties(properties: SectionProperties): StructModel {
  const base = cantilever()
  return {
    ...base,
    sections: [{ id: 2, name: '特性截面', shape: 'rect', params: {}, properties }],
  }
}

/** 给派生模型补上悬臂梁的约束与端部竖向荷载。 */
function asLoadedCantilever(model: AnalysisModel): AnalysisModel {
  return {
    ...model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [{ name: '端部荷载', forces: [{ node: 2, dof: 2, value: -1000 }] }],
  }
}

test('集成：properties 路径悬臂梁端部挠度 = PL³/(3EI)，派生层不输出 b/h', { skip: SKIP }, async (t) => {
  const store = new StructModelStore(cantileverWithProperties(EQUIVALENT_PROPERTIES))
  const derived = store.derive()
  const element = derived.model.elements[0]!
  // 先确认我们真的在测 properties 路径：派生层不应给出 b/h。
  assert.equal(element.props?.['b'], undefined)
  assert.equal(element.props?.['h'], undefined)
  assert.equal(element.props?.['A'], EQUIVALENT_PROPERTIES.A)
  assert.equal(element.props?.['J'], EQUIVALENT_PROPERTIES.J)

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })
  const result = await solver.solve(asLoadedCantilever(derived.model))
  const displacements = result.cases['端部荷载']!.displacements!
  const computed = displacements[nodeDof(2, 2)]!

  // δ = F·L³/(3·E·Iu)：Iu = 0.3×0.6³/12 = 5.4e-3 m⁴，与悬臂梁解析解对拍。
  const analytic = -(1000 * 6 ** 3) / (3 * 3.0e10 * EQUIVALENT_PROPERTIES.Iu)
  const relativeError = Math.abs((computed - analytic) / analytic)
  t.diagnostic(
    `properties 路径端部挠度：计算 ${computed.toExponential(6)} m，` +
      `解析 ${analytic.toExponential(6)} m，相对误差 ${relativeError.toExponential(3)}`,
  )
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
  )
})

test('集成：properties 路径与等价 b/h 矩形截面的位移逐元素一致', { skip: SKIP }, async (t) => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const viaRect = await solver.solve(
    asLoadedCantilever(new StructModelStore(cantilever()).derive().model),
  )
  const viaProperties = await solver.solve(
    asLoadedCantilever(
      new StructModelStore(cantileverWithProperties(EQUIVALENT_PROPERTIES)).derive().model,
    ),
  )

  const a = viaRect.cases['端部荷载']!.displacements!
  const b = viaProperties.cases['端部荷载']!.displacements!
  assert.equal(a.length, b.length, '两条路径的位移向量长度必须相同')

  let maxDifference = 0
  for (let i = 0; i < a.length; i++) {
    maxDifference = Math.max(maxDifference, Math.abs(a[i]! - b[i]!))
  }
  t.diagnostic(`两条来源的位移逐元素最大差：${maxDifference.toExponential(3)}`)
  // 两条路径换算后的刚度参数逐位相同（见单元测试），真实内核的输入相同，
  // 因此位移应当**逐元素完全相同**——这比"误差小于某个容差"更强。
  assert.equal(maxDifference, 0, `properties 路径与 b/h 路径位移不一致，最大差 ${maxDifference}`)
})
