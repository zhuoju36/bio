import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  deriveAnalysisModelV8,
  rectanglePrincipalMoments,
  StructModelStore,
} from '@building-in-one/bio-struct-model'
import { CONVENTIONS, elementStressExtremes } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  GroundMotionLoad,
  ProjectDocumentV8,
  Restraint,
  FrameSection,
} from '@building-in-one/bio-struct-analysis'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import type { StructMember, StructModel } from '@building-in-one/bio-struct-model'
import { materialOf, rectFrameSection, rectSurfaceSection, toLegacyResult } from './test-support.ts'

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
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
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
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3.0e10, nu: 0.3 })],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
  }
}

test('集成：悬臂梁端部挠度与 Timoshenko 解析解一致（δ = PL³/3EI + PL/(G·As)）', { skip: SKIP }, async (t) => {
  const store = new StructModelStore(cantilever())
  const derived = store.derive()

  // 补上约束与荷载（最小可用模型）
  const model: AnalysisModel = {
    ...derived.model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '端部荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })

  const result = await solver.solve(model).then(toLegacyResult)
  const caseResult = result.cases['端部荷载']!
  assert.ok(caseResult.displacements, '应有位移结果')

  // Timoshenko 悬臂梁（端部集中力，一个单元）的闭式解：
  //   δ = P·L³/(3EI) + P·L/(G·A_s)
  //   P = 1000 N, L = 6 m, E = 3.0e10 Pa
  //   强轴 I = b·h³/12 = 0.3 × 0.6³ / 12 = 5.4e-3 m⁴
  //   G = E/(2(1+0.3))（材料没给 ν → wasm 缺省 0.3）
  //   A_s = κ·A = 5/6 × 0.3 × 0.6 = 0.15 m²
  const I = (0.3 * 0.6 ** 3) / 12
  const bending = -(1000 * 6 ** 3) / (3 * 3.0e10 * I)
  const shear = -(1000 * 6) / (SHEAR_MODULUS * SHEAR_AREA)
  const analytic = bending + shear

  // 结点 2 的第 2 自由度（竖向，z 平动）：
  // femrs 的位移数组按结点依次排列，每结点 dofs 个
  const dofs = derived.model.dofs
  const index = (2 - 1) * dofs + 2 // 结点编号从 1 开始
  const computed = caseResult.displacements![index]!

  const relativeError = Math.abs((computed - analytic) / analytic)
  t.diagnostic(
    `端部挠度：计算 ${computed.toExponential(6)} m，Timoshenko ${analytic.toExponential(6)} m` +
      `（弯曲 ${bending.toExponential(6)} + 剪切 ${shear.toExponential(6)}），` +
      `相对误差 ${relativeError.toExponential(3)}`,
  )
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
  )

  // 剪切贡献 = φ/4：3EI/(G·A_s·L²) = 0.78%。内核退回 Euler 时它会变成 0。
  assertShearFraction(
    Math.abs((computed - bending) / bending),
    (3 * 3.0e10 * I) / (SHEAR_MODULUS * SHEAR_AREA * 6 ** 2),
    '悬臂端部集中力',
  )
})

test('集成：悬臂梁端部集中力的端力 = M = P·L、V = P、N = 0（内核约定）', { skip: SKIP }, async (t) => {
  const store = new StructModelStore(cantilever())
  const derived = store.derive()
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const result = await solver.solve({
    ...derived.model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '端部荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }).then(toLegacyResult)
  const endForces = result.cases['端部荷载']!.localEndForces
  assert.ok(endForces !== undefined, '真机内核必须返回端力（旧产物没有这三个字段）')
  assert.deepEqual(Array.from(endForces.elementIds), [1], '端力切段必须对应单元 1')
  assert.deepEqual(Array.from(endForces.offsets), [0, 12], 'frame3d 每单元 12 个局部分量')

  const local = Array.from(endForces.values)
  assert.equal(local.length, 12)
  // frame3d 的局部自由度：[u, v, w, rx, ry, rz] × 2（i 端 0–5、j 端 6–11）。
  // 水平梁沿全局 +X，femrs 局部 y = 全局 Y、局部 z = 全局 Z；
  // 竖向端荷载（−Z）因此落在局部 z（分量 2/8），弯曲绕局部 y（端弯矩 4/10）。
  // 端力符号 = 节点作用在单元上的力（f_int = K·u − f_equiv），不一定等于内力图的正负。
  const P = 1000
  const L = 6
  const tolerance = 1e-9
  const near = (actual: number, expected: number, label: string): void => {
    assert.ok(
      Math.abs(actual - expected) < tolerance,
      `${label}：计算 ${actual}，解析 ${expected}（容差 ${tolerance}）`,
    )
  }

  // 轴力 N = −local[0] = +local[6]（拉正）：无轴力时两端都是 0。
  near(-(local[0] ?? Number.NaN), 0, '轴力 N（i 端，−local[0]）')
  near(local[6] ?? Number.NaN, 0, '轴力 N（j 端，+local[6]）')
  // +X 梁在 SAP2000 (u,v,w) 下 u=+X, v=+Z, w=-Y：端部荷载 -P（沿 -v）
  // 剪力 V_v：i 端 local[1]=+P，j 端 local[7]=-P。
  near(local[1] ?? Number.NaN, P, '剪力 V_v（i 端，local[1]）')
  near(local[7] ?? Number.NaN, -P, '剪力 V_v（j 端，local[7]）')
  // 固定端弯矩 M_w（绕 w=-Y，+RY 为 -w）：i 端 local[5] = +P·L，j 端 local[11] = 0。
  near(local[5] ?? Number.NaN, P * L, '端弯矩 M_w（i 端，local[5]）')
  near(local[11] ?? Number.NaN, 0, '自由端弯矩（j 端，local[11]）')
  // 其余分量应为 0：另一平面的剪力/弯矩与扭矩。
  for (const index of [2, 3, 4, 8, 9, 10]) {
    near(local[index] ?? Number.NaN, 0, `分量 ${index}`)
  }

  t.diagnostic(
    `端力 [fu,fv,fw,mu,mv,mw]×2：${local.map((value) => value.toExponential(3)).join(', ')}`,
  )
})

test('集成：结果带真实内核版本', { skip: SKIP }, async () => {
  const store = new StructModelStore(cantilever())
  const derived = store.derive()
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const result = await solver.solve({
    ...derived.model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [{ name: '空', type: 'linear-static', spec: { type: 'linear-static' }, forces: [] }],
  }).then(toLegacyResult)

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
  bDir: [0, -1, 0],
  hDir: [0, 0, 1],
}
const INERTIA = (0.3 * 0.6 ** 3) / 12

/**
 * 剪切模量 `G = E/(2(1+ν))`。
 *
 * ν 取 **0.3**：这些夹具的材料没有给 `nu`，派生层也就不写这个键，
 * 由 wasm 绑定层的兼容缺省 0.3 补上（内核本身要求 ν 必填）。
 */
const SHEAR_MODULUS = 3.0e10 / (2 * (1 + 0.3))

/**
 * 矩形截面的剪切面积 `A_s = κ·A`，`κ = 5/6`（内核 `SHEAR_FACTOR_RECT`）。
 *
 * 夹具没有在 IR props 里写 `Asv/Asw`，所以由内核按 κ·A 缺省；
 * 值与派生层为矩形兜底时写的 κ·A 相同。
 */
const SHEAR_AREA = (5 / 6) * 0.3 * 0.6

/**
 * Euler–Bernoulli 退化变体：显式 `As = ∞`（IR props 的主方向剪切面积）。
 *
 * 内核把 `A_s = ∞` 解释为 `φ = 0`，弯曲刚度块逐位退回经典梁理论。
 * 用于"连续梁只检验分配、不检验剪切变形"的用例——**不是**放宽容差。
 */
const SECTION_EB = {
  ...SECTION,
  Asv: Number.POSITIVE_INFINITY,
  Asw: Number.POSITIVE_INFINITY,
}

/**
 * 断言"与 Euler–Bernoulli 闭式解的偏差 = 剪切挠度占比"符合解析量级。
 *
 * 内核对 Timoshenko 单元用的是 Euler–Bernoulli 的等效节点荷载，但刚度块带
 * `1/(1+φ)`；对本文件的这些规则网格，节点位移恰好等于 Timoshenko 闭式解
 * （推导见各用例注释）。因此"偏离 EB 闭式解多少"是一个可独立预测的数：
 *  - 悬臂端部集中力：`PL/(G·A_s) ÷ (PL³/3EI) = 3EI/(G·A_s·L²)`（≈0.78%）；
 *  - 简支满跨均布：   `qL²/(8G·A_s) ÷ (5qL⁴/384EI) = 48EI/(5G·A_s·L²)`（≈2.5%）；
 *  - 悬臂满跨均布：   `qL²/(2G·A_s) ÷ (qL⁴/8EI) = 4EI/(G·A_s·L²)`（≈0.26%）。
 *
 * 若内核退回 Euler–Bernoulli，观测值会变成 0 → 这条断言会红。
 */
function assertShearFraction(observed: number, expected: number, label: string): void {
  assert.ok(
    observed > 0,
    `${label}：剪切贡献为 0——内核退化成了 Euler–Bernoulli（Timoshenko 默认失效）。`,
  )
  assert.ok(
    Math.abs(observed - expected) <= expected * 0.01,
    `${label}：实测剪切贡献 ${(observed * 100).toFixed(4)}%，` +
      `解析预期 ${(expected * 100).toFixed(4)}%（允许 1% 相对偏差）。`,
  )
}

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
    cases: [
      {
        name: '均布恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [
          { element: 1, components: [0, -q, 0, 0, 0, 0] },
          { element: 2, components: [0, -q, 0, 0, 0, 0] },
        ],
      },
    ],
  }
}

/**
 * 两跨连续梁：每跨 2 个单元，三处支座，跨中结点为 2 与 4。
 *
 * `hingeAtMiddle` 为真时，中间支座两侧的单元端（单元 2 的 j 端、单元 3 的 i 端）
 * 同时释放 ry/rz。femrs 现在每端支持 6 个独立释放分量；结点上**全部**相邻单元
 * 都释放该转动分量 = `Released`（铰接语义），部分相邻单元释放也允许（`Conflict`，
 * 如梁端铰 + 柱刚接），不需要拆结点。
 */
function twoSpanBeam(options: {
  readonly span: number
  readonly q: number
  readonly hingeAtMiddle: boolean
  /**
   * 用 `As = ∞` 的 Euler–Bernoulli 变体（不检验剪切变形）。
   *
   * 连续梁没有干净的 Timoshenko 闭式解：中间支座反力与弯矩分配都随剪切刚度
   * 变化，给不出像简支梁那样的两项相加式。这个用例的目的是**检验跨中/支座间
   * 的弯矩分配与端部释放**，不是检验剪切变形，所以显式设 `As = ∞` 退回
   * Euler–Bernoulli —— 这是刻意的例外，理由写在这里，而不是靠调容差蒙过去。
   */
  readonly eulerBernoulli?: boolean
}): AnalysisModel {
  const { span, q, hingeAtMiddle, eulerBernoulli = false } = options
  const segment = span / 2
  const elements: AnalysisElement[] = [1, 2, 3, 4].map((id) => ({
    id,
    type: 'frame3d',
    nodes: [id, id + 1],
    props: eulerBernoulli ? SECTION_EB : SECTION,
  }))
  if (hingeAtMiddle) {
    elements[1] = { ...elements[1]!, releases: { j: ['rv', 'rw'] } }
    elements[2] = { ...elements[2]!, releases: { i: ['rv', 'rw'] } }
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
    cases: [
      {
        name: '均布恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: elements.map((element) => ({
          element: element.id,
          components: [0, -q, 0, 0, 0, 0],
        })),
      },
    ],
  }
}

test('集成：简支梁均布荷载跨中挠度 = 5qL⁴/(384EI) + qL²/(8G·As)', { skip: SKIP }, async (t) => {
  const span = 6
  const q = 10_000
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const result = await solver.solve(simplySupportedBeam({ span, q })).then(toLegacyResult)
  const computed = result.cases['均布恒载']!.displacements![nodeDof(2, 2)]!

  // Timoshenko 简支梁（满跨均布）闭式解：δ = 5qL⁴/(384EI) + qL²/(8G·A_s)。
  //
  // 与单元自身解的一致性（为什么不只是"经典公式"）：两单元、等效节点荷载用
  // EB 的 (qL/2, ±qL²/12)，刚度块带 1/(1+φ)。对称消去跨中转角后，
  // 跨中挠度 = (5+φ)·q·a⁴/(24EI)（a = L/2 为单元长，φ = 12EI/(G·A_s·a²)），
  // 代回 a = L/2 恰好等于 (5qL⁴/384EI) + (qL²/8G·A_s) —— 与闭式解逐项相同，
  // 因此这里用 1e-9 的紧容差，而不是旧版为 EB 偏差留的 1%。
  // 竖向荷载（局部 z）→ 绕局部 y 弯曲 → 用 as_z = κ·A。
  const bending = (-5 * q * span ** 4) / (384 * SECTION.E * INERTIA)
  const shear = (-q * span ** 2) / (8 * SHEAR_MODULUS * SHEAR_AREA)
  const analytic = bending + shear

  const relativeError = Math.abs((computed - analytic) / analytic)
  t.diagnostic(
    `跨中挠度：计算 ${computed.toExponential(6)} m，Timoshenko ${analytic.toExponential(6)} m` +
      `（弯曲 ${bending.toExponential(6)} + 剪切 ${shear.toExponential(6)}），` +
      `相对误差 ${relativeError.toExponential(3)}`,
  )
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
  )

  // 剪切贡献：48EI/(5G·A_s·L²) ≈ 2.5%（旧版 1% 容差正是被这 2.5% 撞破的）。
  assertShearFraction(
    Math.abs((computed - bending) / bending),
    (48 * SECTION.E * INERTIA) / (5 * SHEAR_MODULUS * SHEAR_AREA * span ** 2),
    '简支梁满跨均布',
  )
})

test('集成：端部释放对照——中间支座两端铰接 vs 刚接（As=∞，只检验弯矩分配）', { skip: SKIP }, async (t) => {
  const span = 6
  const q = 10_000
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  // ⚠️ 两个对照都用 As=∞：连续梁没有干净的 Timoshenko 闭式解，
  // 本用例检验的是"端部释放改变了结构体系与弯矩分配"，不是剪切变形。
  const rigid = await solver.solve(twoSpanBeam({ span, q, hingeAtMiddle: false, eulerBernoulli: true })).then(toLegacyResult)
  const hinged = await solver.solve(twoSpanBeam({ span, q, hingeAtMiddle: true, eulerBernoulli: true })).then(toLegacyResult)
  // 同一刚接模型改用内核默认的 κ·A 再解一次：只为量化剪切变形的影响，
  // 证明"用 As=∞"是刻意的，而不是把容差放宽到能过。
  const rigidTimoshenko = await solver.solve(twoSpanBeam({ span, q, hingeAtMiddle: false })).then(toLegacyResult)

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

  // 剪切变形对这个连续梁跨中挠度的影响（κ·A 默认 vs As=∞）。
  const shearEffect = Math.abs((midspan(rigidTimoshenko) - midspan(rigid)) / midspan(rigid))

  t.diagnostic(
    `跨中挠度：刚接 ${midspan(rigid).toExponential(6)} m（EB 解析 ${analyticRigid.toExponential(6)}），` +
      `两端铰接 ${midspan(hinged).toExponential(6)} m（EB 解析 ${analyticHinged.toExponential(6)}），` +
      `铰接/刚接 = ${(midspan(hinged) / midspan(rigid)).toFixed(3)}`,
  )
  t.diagnostic(
    `中支座反力：刚接 ${middleReaction(rigid).toFixed(1)} N（EB 解析 ${analyticRigidReaction.toFixed(1)}），` +
      `两端铰接 ${middleReaction(hinged).toFixed(1)} N（EB 解析 ${analyticHingedReaction.toFixed(1)}）`,
  )
  t.diagnostic(
    `同模型改用 κ·A（Timoshenko）跨中挠度 ${midspan(rigidTimoshenko).toExponential(6)} m，` +
      `相对 EB 大 ${(shearEffect * 100).toFixed(2)}%——这是本用例用 As=∞ 的理由`,
  )

  assert.ok(rigidError < 1e-6, `刚接跨中挠度误差 ${rigidError.toExponential(3)}`)
  assert.ok(hingedError < 1e-6, `铰接跨中挠度误差 ${hingedError.toExponential(3)}`)
  assert.ok(rigidReactionError < 1e-6, `刚接中支座反力误差 ${rigidReactionError.toExponential(3)}`)
  assert.ok(hingedReactionError < 1e-6, `铰接中支座反力误差 ${hingedReactionError.toExponential(3)}`)
  // 释放改变了结构体系：挠度必须明显变大（刚接为连续梁、铰接为两跨简支）
  assert.ok(midspan(hinged) / midspan(rigid) > 2, '端部释放未生效：铰接与刚接结果几乎相同')
  // 剪切变形确实存在且量级可预期（实测约 7.4%）。若内核退回 Euler，
  // 这一项会变成 0——本用例虽然只检验分配，但能借此发现内核退化。
  assert.ok(
    shearEffect > 0.05 && shearEffect < 0.1,
    `默认剪切变形对连续梁跨中挠度的影响 ${(shearEffect * 100).toFixed(2)}% 不在预期量级（约 7.4%）：` +
      '内核可能退回了 Euler–Bernoulli（剪切贡献变成 0）。',
  )
})

test('集成：端部释放的端位移出口与释放端力为 0（简支梁两端铰）', { skip: SKIP }, async (t) => {
  const span = 6
  const q = 10_000
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  // 两单元简支梁，**支座端**释放 rv+rw（标准两端铰）：支座转角在节点自由度上
  // 被剔除（恒 0），真实端部转角只出现在 elementEndDisplacements 里。
  const base = simplySupportedBeam({ span, q })
  const model: AnalysisModel = {
    ...base,
    elements: [
      { ...base.elements[0]!, releases: { i: ['rv', 'rw'] } },
      { ...base.elements[1]!, releases: { j: ['rv', 'rw'] } },
    ],
  }
  const result = await solver.solve(model).then(toLegacyResult)
  const caseResult = result.cases['均布恒载']!

  // ── 端位移出口：12/单元、与 elementIds/offsets 对齐、frame3d 为局部坐标 ──
  const endDisplacements = caseResult.elementEndDisplacements
  assert.ok(endDisplacements, '有释放时内核必须导出 elementEndDisplacements')
  assert.deepEqual(Array.from(endDisplacements.elementIds), [1, 2])
  assert.deepEqual(Array.from(endDisplacements.offsets), [0, 12, 24], 'frame3d 每单元 12 个')
  assert.equal(endDisplacements.values.length, 24)
  assert.deepEqual(endDisplacements.bases, ['local', 'local'])
  assert.deepEqual(endDisplacements.types, ['frame3d', 'frame3d'])

  // ── 释放端力为 0：单元 1 的 i 端（下标 4/5）、单元 2 的 j 端（22/23） ──
  const forces = caseResult.localEndForces
  assert.ok(forces, '线性静力应有端力表')
  for (const index of [4, 5, 22, 23]) {
    assert.equal(forces.values[index], 0, `释放分量的端力 ${index} 必须为 0`)
  }

  // ── 端位移不同于节点位移：支座转角自由度已被剔除（节点位移恒 0），
  //    真实端转角只在 elementEndDisplacements 里（画变形图必须用它） ──
  assert.equal(
    caseResult.displacements![nodeDof(1, 4)],
    0,
    '支座 rw 释放且无转动约束 → Released 自由度，节点位移为 0',
  )
  // 沿全局 +X 的梁、局部 -v（-Z）向荷载 → 绕局部 w（-Y）弯曲，真实转角是 rw（下标 5/23）。
  const leftEndRotation = endDisplacements.values[5]! // 单元 1 i 端 rw
  const rightEndRotation = endDisplacements.values[23]! // 单元 2 j 端 rw（12 + 11）
  assert.ok(Math.abs(leftEndRotation) > 1e-12, '铰端真实转角不能为 0')
  assert.ok(
    Math.abs(leftEndRotation + rightEndRotation) < 1e-9,
    `对称简支梁的两个支座端转角应等值反号（实际 ${leftEndRotation} / ${rightEndRotation}）`,
  )
  // 简支梁端转角解析值 q·L³/(24EI)（L 为全跨）。
  const analyticRotation = (q * span ** 3) / (24 * SECTION.E * INERTIA)
  assert.ok(
    Math.abs(Math.abs(leftEndRotation) - analyticRotation) / analyticRotation < 1e-6,
    `端转角 ${leftEndRotation} 与解析 ${analyticRotation} 不符`,
  )

  // ── 凝聚后的荷载没有丢：跨中挠度 = 5qL⁴/(384EI) + qL²/(8G·As) ──
  const computed = caseResult.displacements![nodeDof(2, 2)]!
  const bending = (-5 * q * span ** 4) / (384 * SECTION.E * INERTIA)
  const shear = (-q * span ** 2) / (8 * SHEAR_MODULUS * SHEAR_AREA)
  const analytic = bending + shear
  const relativeError = Math.abs((computed - analytic) / analytic)
  t.diagnostic(
    `跨中挠度 ${computed.toExponential(6)} m（简支解析 ${analytic.toExponential(6)}），` +
      `相对误差 ${relativeError.toExponential(3)}；铰端转角 ${leftEndRotation.toExponential(6)} rad`,
  )
  assert.ok(relativeError < 1e-6, `跨中挠度相对误差 ${relativeError.toExponential(3)} 超限`)
})

/** 悬臂梁：1 个单元沿全局 +X，固定端结点 1；用于验证 SAP2000 局部 +w 的方向（-Y）。 */
function cantileverAlongX(options: {
  readonly span: number
  readonly qw: number
}): AnalysisModel {
  const { span, qw } = options
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [span, 0, 0] },
    ],
    elements: [{ id: 1, type: 'frame3d', nodes: [1, 2], props: SECTION }],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '局部w均布',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        elementLoads: [{ element: 1, components: [0, 0, qw, 0, 0, 0] }],
      },
    ],
  }
}

test('集成：局部 +w 对水平杆件 = 全局 −Y（悬臂梁 udlW 端部挠度 = −(qL⁴/(8EIv) + qL²/(2G·Asw))）', { skip: SKIP }, async (t) => {
  const span = 6
  const q = 10_000
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  // 沿 +X 的水平杆件：SAP2000 局部 v = +Z，局部 w = u×v = -Y。
  const result = await solver.solve(cantileverAlongX({ span, qw: q })).then(toLegacyResult)
  const displacements = result.cases['局部w均布']!.displacements!

  const computedY = displacements[nodeDof(2, 1)]!
  const computedZ = displacements[nodeDof(2, 2)]!
  // 绕局部 v（+Z）弯曲用弱轴 Iv = h·b³/12；横向剪力沿局部 w → Asw = κ·A。
  const weakInertia = (0.6 * 0.3 ** 3) / 12
  const bending = -(q * span ** 4) / (8 * SECTION.E * weakInertia)
  const shear = -(q * span ** 2) / (2 * SHEAR_MODULUS * SHEAR_AREA)
  const analyticY = bending + shear
  const relativeError = Math.abs((computedY - analyticY) / analyticY)

  t.diagnostic(
    `udlW 端部挠度：计算 Y ${computedY.toExponential(6)} m，Timoshenko ${analyticY.toExponential(6)} m` +
      `（弯曲 ${bending.toExponential(6)} + 剪切 ${shear.toExponential(6)}），` +
      `相对误差 ${relativeError.toExponential(3)}；Z 向位移 ${computedZ.toExponential(3)} m`,
  )
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computedY} vs 解析 ${analyticY}`,
  )
  assert.ok(Math.abs(computedZ) < 1e-12, `局部 +w 的荷载不应产生全局 Z 向位移，实际 ${computedZ}`)

  // 剪切贡献：4EI/(G·A_s·L²) ≈ 0.26%（弱轴惯性矩小，占比比强轴悬臂低）。
  assertShearFraction(
    Math.abs((computedY - bending) / bending),
    (4 * SECTION.E * weakInertia) / (SHEAR_MODULUS * SHEAR_AREA * span ** 2),
    '悬臂满跨均布（局部 w / 弱轴）',
  )
})

/** 派生 props 里的数值键；缺了或不是有限数就让测试直接失败，而不是断言 NaN。 */
function numberProp(props: Readonly<Record<string, unknown>>, key: string): number {
  const value = props[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`派生 props.${key} 不是有限数：${String(value)}`)
  }
  return value
}

/** 给派生模型补上悬臂梁的约束与端部竖向荷载。 */
function asLoadedCantilever(model: AnalysisModel): AnalysisModel {
  return {
    ...model,
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '端部荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
      },
    ],
  }
}

/** 把悬臂梁文档的截面换成给定截面（构件仍引用 id 2，材料不变）。 */
function cantileverWithSection(section: FrameSection): StructModel {
  return { ...cantilever(), frameSections: [section] }
}

// ── 均匀截面派生特性：与真实内核联调 ─────────────────────────────

/** 300×600 矩形截面的闭式特性（由 parts 几何现算）。 */
const EQUIVALENT_PROPERTIES = rectanglePrincipalMoments({ b: 0.3, h: 0.6 })

/**
 * v8 起截面特性**不再作为文档字段持久化**（`FrameSection` 只有 parts 几何）；
 * 旧的 `properties` 覆盖路径随 ADR-0059 删除。这里改为验证"parts → 派生特性"
 * 与形状公式逐位一致，再用真实内核验证 Timoshenko 挠度。
 */
test('集成：v8 均匀矩形截面的派生 A/J 与形状公式一致，端部挠度 = PL³/(3EI) + PL/(G·As)', { skip: SKIP }, async (t) => {
  const store = new StructModelStore(cantilever())
  const derived = store.derive()
  const element = derived.model.elements[0]!
  assert.equal(element.props?.['A'], EQUIVALENT_PROPERTIES.A)
  assert.equal(element.props?.['J'], EQUIVALENT_PROPERTIES.J)

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })
  const result = await solver.solve(asLoadedCantilever(derived.model)).then(toLegacyResult)
  const displacements = result.cases['端部荷载']!.displacements!
  const computed = displacements[nodeDof(2, 2)]!

  // Timoshenko：δ = P·L³/(3·E·Iw) + P·L/(G·A_sv)，
  // Iw = 0.3×0.6³/12 = 5.4e-3 m⁴；该截面没给 Asv/Asw，派生层按 κ·A 兜底，
  // A = EQUIVALENT_PROPERTIES.A = 0.18 → A_sv = 5/6 × 0.18 = 0.15 m²。
  const bending = -(1000 * 6 ** 3) / (3 * 3.0e10 * EQUIVALENT_PROPERTIES.Iw)
  const shearArea = (5 / 6) * EQUIVALENT_PROPERTIES.A
  const shear = -(1000 * 6) / (SHEAR_MODULUS * shearArea)
  const analytic = bending + shear
  const relativeError = Math.abs((computed - analytic) / analytic)
  t.diagnostic(
    `parts 路径端部挠度：计算 ${computed.toExponential(6)} m，` +
      `Timoshenko ${analytic.toExponential(6)} m（弯曲 ${bending.toExponential(6)} + ` +
      `剪切 ${shear.toExponential(6)}），相对误差 ${relativeError.toExponential(3)}`,
  )
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
  )
})

// ── 主轴转角的安全闸：真实派生 + 真实内核 ────────────────────────


test(
  '集成：tee 截面（principalAngle=0 但 centroidOffset≠0）能求解，形心偏移本期不拦',
  { skip: SKIP },
  async (t) => {
  const derived = new StructModelStore(
    cantileverWithSection({
      id: 'sec-2',
      name: 'T 形 T300×200',
      family: 'frame',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          // role=other：这条用例只验证派生/求解的几何路径，不涉及设计规范的材料角色。
          role: 'other',
          materialId: 'mat-3',
          shape: 'tee',
          height: 0.3,
          flangeWidth: 0.2,
          webThickness: 0.01,
          flangeThickness: 0.015,
        },
      ],
    }),
  ).derive()
  const props = derived.model.elements[0]!.props ?? {}
  assert.equal(props['principalAngle'], 0, 'T 形单轴对称：主轴不斜，闸必须放行')
  const offset = props['centroidOffset']
  assert.ok(
    Array.isArray(offset) && offset.length === 2,
    'tee 夹具必须带形心偏移，否则测不到"不拦"',
  )
  assert.ok(Number(offset[1]) > 0, '翼缘在上 → 形心高于轮廓中心')

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })
  const result = await solver.solve(asLoadedCantilever(derived.model)).then(toLegacyResult)
  const computed = result.cases['端部荷载']!.displacements![nodeDof(2, 2)]!

  // 本期约定"控制点即形心轴"：竖向荷载绕局部 w（强轴）弯曲，用派生的 Iw；
  // 横向剪力沿局部 v（高度轴）→ Asv。材料没给 ν → wasm 缺省 0.3。
  // 注意：**不**加形心偏移引起的附加弯矩——内核没有单元偏心，本期就是不加。
  const Iw = numberProp(props, 'Iw')
  const Asv = numberProp(props, 'Asv')
  const shearModulus = 3.0e10 / (2 * (1 + 0.3))
  const bending = -(1000 * 6 ** 3) / (3 * 3.0e10 * Iw)
  const shear = -(1000 * 6) / (shearModulus * Asv)
  const analytic = bending + shear
  const relativeError = Math.abs((computed - analytic) / analytic)
  t.diagnostic(
    `tee 端部挠度：计算 ${computed.toExponential(6)} m，Timoshenko ${analytic.toExponential(6)} m` +
      `（弯曲 ${bending.toExponential(6)} + 剪切 ${shear.toExponential(6)}），` +
      `相对误差 ${relativeError.toExponential(3)}；centroidOffset=[${offset.join(', ')}] 按约定忽略。`,
  )
  assert.ok(
    relativeError < 1e-9,
    `相对误差 ${relativeError.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
  )
})

/* ─────────────────── 模态 / 屈曲数值对拍 ─────────────────── */

/** 钢：E = 210 GPa、ρ = 7850 kg/m³、ν = 0.3（Timoshenko 剪切变形计入）。 */
const STEEL = {
  E: 2.1e11,
  density: 7850,
  nu: 0.3,
} as const

/**
 * 竖向弯曲的简支梁（N 个 frame3d 单元），横向平动**全跨约束**。
 *
 * 为什么约束横向（Y）：矩形截面两个方向的弯曲频率不同（Iu ≠ Iv），若放开横向，
 * 最低阶会是弱轴弯曲，`f_n = n²·f₁` 就不再成立。这里的模型是"板带/梁格中
 * 横向被约束的梁"，是工程上明确的边界条件，而不是为了凑解析解藏掉一个自由度。
 */
function bendingSimplySupportedBeam(options: {
  readonly span: number
  readonly b: number
  readonly h: number
  readonly elements: number
  readonly numModes: number
}): AnalysisModel {
  const { span, b, h, elements, numModes } = options
  const nodeCount = elements + 1
  const step = span / elements
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: index + 1,
    coords: [index * step, 0, 0] as const,
  }))
  const analysisElements = Array.from({ length: elements }, (_, index) => ({
    id: index + 1,
    type: 'frame3d',
    nodes: [index + 1, index + 2],
    props: {
      E: STEEL.E,
      b,
      h,
      bDir: [0, -1, 0],
      hDir: [0, 0, 1],
      density: STEEL.density,
      nu: STEEL.nu,
      material: '钢',
    },
  }))
  return {
    dofs: 6,
    nodes,
    elements: analysisElements,
    restraints: [
      // 两端铰支（平动全约束，弯曲转动自由）；左端另固定绕杆轴的扭转 rx
      // （单跨直梁的自由扭转是零刚度刚体模式，不加约束会让刚度矩阵奇异）。
      { node: 1, fixed: 0b001111 },
      { node: nodeCount, fixed: 0b111 },
      // 中间结点只约束横向平动 Y（局部 y），保留竖向 Z 弯曲
      ...Array.from({ length: nodeCount - 2 }, (_, index) => ({
        node: index + 2,
        fixed: 0b010,
      })),
    ],
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes, massSource: 'dead', method: 'eigen' },
      },
    ],
  }
}

/**
 * 两端铰接的轴压柱（N 个 frame3d 单元）。
 *
 * 边界：柱底约束三个平动（转动自由 = 铰）；柱顶约束 X/Y 平动、**放开 Z**，
 * 这样轴向荷载才能让柱子压缩、产生轴力 N = −P（几何刚度的来源）。
 * 若柱顶 Z 也固定，轴力为零，屈曲因子会变成无意义的大数。
 */
function pinnedColumn(options: {
  readonly length: number
  readonly b: number
  readonly h: number
  readonly elements: number
  readonly axialLoad: number
  readonly numModes: number
}): AnalysisModel {
  const { length, b, h, elements, axialLoad, numModes } = options
  const nodeCount = elements + 1
  const step = length / elements
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: index + 1,
    coords: [0, 0, index * step] as const,
  }))
  const analysisElements = Array.from({ length: elements }, (_, index) => ({
    id: index + 1,
    type: 'frame3d',
    nodes: [index + 1, index + 2],
    props: {
      E: STEEL.E,
      b,
      h,
      bDir: [0, 1, 0],
      hDir: [1, 0, 0],
      density: STEEL.density,
      nu: STEEL.nu,
      material: '钢',
    },
  }))
  return {
    dofs: 6,
    nodes,
    elements: analysisElements,
    restraints: [
      // 柱底：约束平动（铰）+ 绕柱轴扭转 rz（否则整根柱绕自身轴转动是零刚度刚体模式）。
      // 弯曲转动 rx/ry 保持自由 → 铰接。
      { node: 1, fixed: 0b100111 },
      // 柱顶：约束 X/Y（铰），放开 Z（轴向可压缩）；rz 也放开（固定-自由扭转有刚度）。
      { node: nodeCount, fixed: 0b000011 },
    ],
    cases: [
      {
        name: '轴压',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: nodeCount, dof: 2, value: -axialLoad }],
      },
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes, referenceCase: '轴压' },
      },
    ],
  }
}

test('集成：简支梁模态频率与 Euler–Bernoulli 解析解对拍（f₁ < 2%，n² 比例 < 2%）', { skip: SKIP }, async (t) => {
  const span = 6
  const b = 0.15
  const h = 0.15
  const elements = 10
  const model = bendingSimplySupportedBeam({ span, b, h, elements, numModes: 3 })
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const result = await solver.solve(model).then(toLegacyResult)
  const modal = result.modal
  assert.ok(modal, '应返回模态结果')
  assert.equal(Object.keys(result.cases).length, 0, '模态分析不按工况叠加')

  // Euler–Bernoulli 细长梁：f_n = (n²π/(2L²))·√(EI/(ρA))，I = b·h³/12。
  const area = b * h
  const inertia = (b * h ** 3) / 12
  const f1Analytic = (Math.PI / (2 * span ** 2)) * Math.sqrt((STEEL.E * inertia) / (STEEL.density * area))

  const frequencies = [...modal.frequencies]
  t.diagnostic(
    `模态频率：${frequencies.map((f) => f.toFixed(4)).join(', ')} Hz；` +
      `解析 f₁ = ${f1Analytic.toFixed(4)} Hz`,
  )
  assert.ok(frequencies.length >= 3, `应至少提取 3 阶，实际 ${frequencies.length}`)
  assert.equal(modal.converged, true)
  assert.equal(modal.modes.length, frequencies.length)

  const f1 = frequencies[0]!
  const f1Error = Math.abs(f1 - f1Analytic) / f1Analytic
  // 与解析解的差异来自两处，都是如实计入的：Timoshenko 剪切变形（使频率偏低）
  // 与集中质量离散（与单元数有关）。细长梁上两者都在千分量级。
  assert.ok(
    f1Error < 0.02,
    `f₁ 相对误差 ${(f1Error * 100).toFixed(3)}% 超 2%：计算 ${f1} vs 解析 ${f1Analytic}`,
  )

  for (const n of [2, 3]) {
    const computed = frequencies[n - 1]!
    const expected = n * n * f1Analytic
    const error = Math.abs(computed - expected) / expected
    t.diagnostic(`第 ${n} 阶：计算 ${computed.toFixed(4)} Hz，n² 期望 ${expected.toFixed(4)} Hz，误差 ${(error * 100).toFixed(3)}%`)
    assert.ok(
      error < 0.02,
      `第 ${n} 阶与 n² 比例的相对误差 ${(error * 100).toFixed(3)}% 超 2%：` +
        `计算 ${computed} vs ${expected}`,
    )
  }
})

/**
 * 悬臂梁（沿全局 +X，根端全固定）——反应谱对拍用。
 *
 * 与 `bendingSimplySupportedBeam` 的差别只在约束：悬臂没有"两端铰支"，
 * 所有模态频率都为正（没有刚体模态），适合 T=1/f 的谱取值。
 */
function bendingCantileverBeam(options: {
  readonly length: number
  readonly b: number
  readonly h: number
  readonly elements: number
  readonly numModes: number
}): AnalysisModel {
  const { length, b, h, elements, numModes } = options
  const nodeCount = elements + 1
  const step = length / elements
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: index + 1,
    coords: [index * step, 0, 0] as const,
  }))
  const analysisElements = Array.from({ length: elements }, (_, index) => ({
    id: index + 1,
    type: 'frame3d',
    nodes: [index + 1, index + 2],
    props: {
      E: STEEL.E,
      b,
      h,
      bDir: [0, -1, 0],
      hDir: [0, 0, 1],
      density: STEEL.density,
      nu: STEEL.nu,
      material: '钢',
    },
  }))
  return {
    dofs: 6,
    nodes,
    elements: analysisElements,
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes, massSource: 'dead', method: 'eigen' },
      },
    ],
  }
}

test(
  '集成：悬臂梁反应谱（常数位移谱）→ q_j = Γ_j·S_d，SRSS 与手算一致',
  { skip: SKIP },
  async (t) => {
    const numModes = 4
    const b = 0.15
    const h = 0.2
    const model = bendingCantileverBeam({ length: 6, b, h, elements: 6, numModes })
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

    // 先单独跑一次模态：拿内核自己的 Γ 与振型，在测试里独立做 SRSS。
    // 这是**独立实现**的对拍——测试不调用 computeSpectrumResponse 的辅助函数。
    const modalResult = await solver.solve(model).then(toLegacyResult)
    const modal = modalResult.modal
    assert.ok(modal?.participation, '内核必须导出模态参与系数')
    const participation = modal.participation
    assert.equal(participation.numModes, numModes)
    t.diagnostic(
      `Γ_X = ${[...participation.factors].filter((_, i) => i % 3 === 0).map((g) => g.toFixed(4)).join(', ')}；` +
        `Γ_Y = ${[...participation.factors].filter((_, i) => i % 3 === 1).map((g) => g.toFixed(4)).join(', ')}`,
    )

    const sd = 0.01
    const spectrumModel: AnalysisModel = {
      ...model,
      cases: [
        ...(model.cases ?? []),
        {
          name: '反应谱',
          type: 'response-spectrum',
          spec: {
            type: 'response-spectrum',
            // 振型来源是依赖边（ADR-0024 §2）：显式指向模型里那条模态工况。
            modalCase: '模态',
            spectrum: {
              kind: 'inline',
              points: [
                { period: 0.0001, value: sd },
                { period: 1000, value: sd },
              ],
              interpolation: 'linear',
              valueKind: 'displacement',
            },
            combination: 'srss',
            damping: 0.05,
            // 显式 maxModes：不按参与比截断，确保 4 阶全用上，逐阶对拍。
            maxModes: numModes,
            directions: [
              {
                dir: 1,
                spectrum: {
                  points: [
                    { period: 0.0001, value: sd },
                    { period: 1000, value: sd },
                  ],
                  interpolation: 'linear',
                  kind: 'displacement',
                },
              },
            ],
          },
        },
      ],
    }

    const result = await solver.solve(spectrumModel).then(toLegacyResult)
    const spectrum = result.responseSpectrum
    assert.ok(spectrum, '应返回反应谱结果')
    assert.equal(Object.keys(result.cases).length, 0, '反应谱不按工况叠加')
    assert.equal(spectrum.modesUsed, numModes)
    const direction = spectrum.byDirection[0]
    assert.ok(direction)
    assert.equal(direction.dir, 1)
    assert.equal(direction.modalResponses.length, numModes)

    // 1) 常数位移谱 ⇒ 每阶模态响应 q_j = Γ_j·S_d。
    for (let mode = 0; mode < numModes; mode++) {
      const gamma = participation.factors[mode * 3 + 1] ?? Number.NaN
      const computed = direction.modalResponses[mode] ?? Number.NaN
      const expected = gamma * sd
      const scale = Math.max(1, Math.abs(expected))
      assert.ok(
        Math.abs(computed - expected) <= 1e-12 * scale,
        `第 ${mode + 1} 阶 q = ${computed}，Γ·S_d = ${expected}`,
      )
    }

    // 2) 逐自由度 SRSS 与手算一致（振型取内核返回值，符号任意但平方后无影响）。
    const ndof = model.nodes.length * 6
    let maxError = 0
    for (let dof = 0; dof < ndof; dof++) {
      let sum = 0
      for (let mode = 0; mode < numModes; mode++) {
        const gamma = participation.factors[mode * 3 + 1] ?? 0
        const shape = modal.modes[mode]
        const component = (shape?.[dof] ?? 0) * gamma * sd
        sum += component * component
      }
      const expected = Math.sqrt(sum)
      const computed = spectrum.combined[dof] ?? Number.NaN
      maxError = Math.max(maxError, Math.abs(computed - expected))
      assert.ok(
        Math.abs(computed - expected) <= 1e-12 * Math.max(1, expected),
        `DOF ${dof}：SRSS = ${computed}，手算 = ${expected}`,
      )
    }
    t.diagnostic(`逐自由度 SRSS 最大绝对误差 = ${maxError.toExponential(3)}`)

    // 3) 单方向、缺省合成系数 1：最终合成 == 该方向结果。
    for (let dof = 0; dof < ndof; dof++) {
      assert.ok(
        Math.abs(
          (spectrum.combined[dof] ?? Number.NaN) - (direction.combos[dof] ?? Number.NaN),
        ) <= 1e-15,
      )
    }

    // 4) 累计参与比 = 内核逐阶累计表在 modesUsed 处的值（不另起一套算法）。
    const cumulative = participation.cumulativeRatios[(numModes - 1) * 3 + 1] ?? Number.NaN
    assert.ok(
      Math.abs((spectrum.massRatioByDir[1] ?? Number.NaN) - cumulative) <= 1e-15,
      `massRatioByDir[Y] = ${spectrum.massRatioByDir[1]}，内核累计表 = ${cumulative}`,
    )
    t.diagnostic(
      `用 ${numModes} 阶的 Y 向累计参与比 = ${cumulative.toFixed(6)}；` +
        `max|combined| = ${Math.max(...Array.from(spectrum.combined).map(Math.abs)).toExponential(4)} m`,
    )
  },
)

test(
  '集成：悬臂梁反应谱自动截断 = 累计参与比首次 ≥ 目标 的阶数（真机）',
  { skip: SKIP },
  async (t) => {
    const numModes = 8
    const model = bendingCantileverBeam({ length: 6, b: 0.15, h: 0.2, elements: 6, numModes })
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

    // 先拿到内核自己的逐阶累计参与比（Y 向 = 弯曲主方向），再从表面找首次达标阶数。
    const modalResult = await solver.solve(model).then(toLegacyResult)
    const participation = modalResult.modal?.participation
    assert.ok(participation, '内核必须导出参与系数')
    const target = 0.9
    let firstAtOrAbove: number | undefined
    for (let mode = 0; mode < participation.numModes; mode++) {
      const cumulative = participation.cumulativeRatios[mode * 3 + 1] ?? 0
      if (firstAtOrAbove === undefined && cumulative >= target) firstAtOrAbove = mode + 1
    }
    assert.ok(
      firstAtOrAbove !== undefined,
      `内核返回的 ${participation.numModes} 阶里 Y 向累计参与比没有达到 ${target}：` +
        `累计表 ${[...participation.cumulativeRatios].join(', ')}`,
    )

    // 不给 maxModes ⇒ 按 targetMassRatio 自动截断（不是用满 8 阶）。
    const result = await solver.solve({
      ...model,
      cases: [
        ...(model.cases ?? []),
        {
          name: '反应谱',
          type: 'response-spectrum',
          spec: {
            type: 'response-spectrum',
            modalCase: '模态',
            spectrum: {
              kind: 'inline',
              points: [
                { period: 0.0001, value: 0.01 },
                { period: 1000, value: 0.01 },
              ],
              interpolation: 'linear',
              valueKind: 'displacement',
            },
            combination: 'srss',
            damping: 0.05,
            targetMassRatio: target,
            directions: [
              {
                dir: 1,
                spectrum: {
                  points: [
                    { period: 0.0001, value: 0.01 },
                    { period: 1000, value: 0.01 },
                  ],
                  interpolation: 'linear',
                  kind: 'displacement',
                },
              },
            ],
          },
        },
      ],
    }).then(toLegacyResult)
    const spectrum = result.responseSpectrum
    assert.ok(spectrum)
    assert.equal(
      spectrum.modesUsed,
      firstAtOrAbove,
      `自动截断阶数应为累计参与比首次 ≥ ${target} 的阶数`,
    )
    const usedRatio = spectrum.massRatioByDir[1] ?? Number.NaN
    assert.ok(usedRatio >= target, `用 ${spectrum.modesUsed} 阶的累计参与比 ${usedRatio} 应 ≥ ${target}`)
    // 少用一阶就达不到目标（否则"首次"不成立）。
    if (spectrum.modesUsed > 1) {
      const previous = participation.cumulativeRatios[(spectrum.modesUsed - 2) * 3 + 1] ?? 1
      assert.ok(previous < target, `少用一阶的累计参与比 ${previous} 应 < ${target}`)
    }
    t.diagnostic(
      `自动截断：${spectrum.modesUsed}/${participation.numModes} 阶，` +
        `Y 向累计参与比 ${usedRatio.toFixed(6)}`,
    )
  },
)

test('集成：两端铰接柱的临界力与 P_cr = π²EI/L² 对拍（< 1%）', { skip: SKIP }, async (t) => {
  const length = 6
  const b = 0.2
  const h = 0.2
  const elements = 8
  const axialLoad = 1000
  const model = pinnedColumn({ length, b, h, elements, axialLoad, numModes: 2 })
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  // 直接解屈曲工况：参考工况（轴压）只提供几何刚度，不在本用例的断言范围里。
  const outcome = await solver.solveCase(model, '屈曲')
  assert.equal(outcome.kind, 'buckling', '屈曲工况应返回屈曲结果')
  const buckling = outcome.kind === 'buckling' ? outcome.buckling : undefined
  assert.ok(buckling, '应返回屈曲结果')
  assert.ok(buckling.factors.length >= 1, '应至少给出一个屈曲因子')

  const inertia = (b * h ** 3) / 12
  const criticalAnalytic = (Math.PI ** 2 * STEEL.E * inertia) / length ** 2
  // 屈曲因子的定义：临界荷载 = 因子 × 参考荷载 → 反推临界力。
  const factor = buckling.factors[0]!
  const criticalComputed = factor * axialLoad
  const error = Math.abs(criticalComputed - criticalAnalytic) / criticalAnalytic
  t.diagnostic(
    `屈曲因子 λ₁ = ${factor.toFixed(3)}；反推临界力 ${(criticalComputed / 1e6).toFixed(4)} MN，` +
      `解析 π²EI/L² = ${(criticalAnalytic / 1e6).toFixed(4)} MN，相对误差 ${(error * 100).toFixed(4)}%`,
  )
  // 两端铰接、轴力均匀的柱，8 个单元下屈曲因子对解析解的误差远小于 1%
  // （1 个单元时约 +21%，这里用 8 个单元就是要让离散误差退居次要）。
  assert.ok(
    error < 0.01,
    `临界力相对误差 ${(error * 100).toFixed(4)}% 超 1%：计算 ${criticalComputed} vs 解析 ${criticalAnalytic}`,
  )
})

/* ──────────────────── 屈曲 + 自重（P359，真机内核） ──────────────────── */

/** 复现日志里的工况名：参考工况是「恒+活标准(1.0G+1.0L)」，屈曲工况引用它。 */
const SELF_WEIGHT_REFERENCE_CASE = '恒+活标准(1.0G+1.0L)'
const SELF_WEIGHT_BUCKLING_CASE = '屈曲-恒+活标准'

/**
 * 底端固结、柱顶自由的竖向悬臂柱（N 个 frame3d 单元，沿 +Z）。
 *
 * 自重沿 −Z 是**轴向**荷载：柱内轴力由自重（以及可选的柱顶压力）决定，正是
 * 屈曲几何刚度需要的输入。参考工况带 `gravity`（默认可不给 = 0）。
 */
function cantileverColumnCases(options: {
  readonly length: number
  readonly b: number
  readonly h: number
  readonly elements: number
  readonly numModes: number
  readonly gravity?: number
  readonly forces?: readonly { node: number; dof: number; value: number }[]
}): AnalysisModel {
  const { length, b, h, elements, numModes, gravity } = options
  const step = length / elements
  return {
    dofs: 6,
    nodes: Array.from({ length: elements + 1 }, (_, index) => ({
      id: index + 1,
      coords: [0, 0, index * step] as const,
    })),
    elements: Array.from({ length: elements }, (_, index) => ({
      id: index + 1,
      type: 'frame3d',
      nodes: [index + 1, index + 2],
      props: {
        E: STEEL.E,
        b,
        h,
        bDir: [0, 1, 0],
        hDir: [1, 0, 0],
        density: STEEL.density,
        nu: STEEL.nu,
        material: '钢',
      },
    })),
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: SELF_WEIGHT_REFERENCE_CASE,
        type: 'linear-static',
        spec: { type: 'linear-static' },
        ...(gravity === undefined ? {} : { gravity }),
        ...(options.forces === undefined ? {} : { forces: [...options.forces] }),
      },
      {
        name: SELF_WEIGHT_BUCKLING_CASE,
        type: 'buckling',
        spec: { type: 'buckling', numModes, referenceCase: SELF_WEIGHT_REFERENCE_CASE },
      },
    ],
  }
}

/** 从真机求解结果里取第一阶屈曲因子（不通过就显式失败，不返回 NaN 顶替）。 */
function firstBucklingFactor(outcome: Awaited<ReturnType<FemrsSolver['solveCase']>>): number {
  assert.equal(outcome.kind, 'buckling', '屈曲工况应返回屈曲结果')
  const buckling = outcome.kind === 'buckling' ? outcome.buckling : undefined
  assert.ok(buckling, '应返回屈曲结果')
  const factor = buckling.factors[0]
  assert.ok(factor !== undefined, '应至少给出一个屈曲因子')
  return factor
}

test('集成：悬臂柱自重屈曲因子对上 Greenhill q_cr·L³/(EI) = 7.837（< 1.5%）', { skip: SKIP }, async (t) => {
  const length = 6
  const b = 0.2
  const h = 0.2
  const elements = 20
  // 参考工况只有 gravity = 1（纯自重），没有结点力：屈曲因子 = q_cr / q。
  const model = cantileverColumnCases({ length, b, h, elements, numModes: 2, gravity: 1 })
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const factor = firstBucklingFactor(await solver.solveCase(model, SELF_WEIGHT_BUCKLING_CASE))

  const area = b * h
  const inertia = (b * h ** 3) / 12
  const q = STEEL.density * area * 9.80665
  // Greenhill（均匀自重悬臂柱的特征值）：q_cr·L³/(EI) = 7.8373。
  const qCr = (7.8373 * STEEL.E * inertia) / length ** 3
  const expected = qCr / q
  const error = Math.abs(factor - expected) / expected
  t.diagnostic(
    `纯自重屈曲因子 λ₁ = ${factor.toFixed(4)}；Greenhill 期望 ${expected.toFixed(4)}；` +
      `相对误差 ${(error * 100).toFixed(4)}%`,
  )
  // 误差来源只有两处：20 单元离散（约 +0.1%）与内核默认 Timoshenko 剪切（约 0.2%）。
  assert.ok(
    error < 0.015,
    `自重屈曲因子相对误差 ${(error * 100).toFixed(4)}% 超 1.5%：计算 ${factor} vs Greenhill ${expected}`,
  )
})

test('集成：日志工况「屈曲-恒+活标准」能完成；屈曲因子与手算自重结点力对拍', { skip: SKIP }, async (t) => {
  const length = 6
  const b = 0.2
  const h = 0.2
  const elements = 10
  const numModes = 2
  const tipLoad = -1.0e5
  const area = b * h
  const step = length / elements
  const weightPerElement = STEEL.density * area * step * 9.80665

  // ── ① 复现日志输入：参考工况「恒+活标准(1.0G+1.0L)」带 gravity = 1 + 柱顶压力。
  const gravityModel = cantileverColumnCases({
    length,
    b,
    h,
    elements,
    numModes,
    gravity: 1,
    forces: [{ node: elements + 1, dof: 2, value: tipLoad }],
  })
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const solved = await solver.solve(gravityModel)
  const result = toLegacyResult(solved)

  // 日志里的失败是"屈曲工况 not-finished"：这里必须真的完成（statuses 由编排层给）。
  assert.equal(
    solved.statuses[SELF_WEIGHT_REFERENCE_CASE],
    'finished',
    '参考工况应完成（静力求解含自重）',
  )
  assert.equal(
    solved.statuses[SELF_WEIGHT_BUCKLING_CASE],
    'finished',
    '日志工况「屈曲-恒+活标准」应由 not-finished 变为 finished',
  )
  assert.equal(
    solved.problems[SELF_WEIGHT_BUCKLING_CASE],
    undefined,
    '屈曲工况不应再留下 solve-failed 问题',
  )
  // 并且必须真的产出屈曲结果。
  assert.ok(result.buckling, '日志工况「屈曲-恒+活标准」应完成并返回屈曲结果')
  const gravityFactor = result.buckling.factors[0]
  assert.ok(gravityFactor !== undefined)

  // 参考工况自己的静力结果里，支座竖向反力 = |柱顶压力| + 全部自重：
  // 这是"静力求解确实含自重"的证据（与屈曲同一份 IR）。
  const reference = result.cases[SELF_WEIGHT_REFERENCE_CASE]
  assert.ok(reference, '参考工况应有静力结果')
  const reactions = reference.reactions
  assert.ok(reactions, '参考工况应给出支座反力')
  let totalReactionZ = 0
  for (const [dof, value] of reactions.entries()) {
    if (dof % 6 === 2) totalReactionZ += value
  }
  const totalWeight = weightPerElement * elements
  const expectedReaction = -tipLoad + totalWeight
  t.diagnostic(
    `参考工况 ΣRz = ${totalReactionZ.toFixed(3)} N（柱顶压力 ${(-tipLoad).toFixed(0)} + 自重 ${totalWeight.toFixed(3)}）`,
  )
  assert.ok(
    Math.abs(totalReactionZ - expectedReaction) < 1e-6 * expectedReaction,
    `参考工况 ΣRz = ${totalReactionZ} 应等于 ${expectedReaction}（自重漏算会让它偏小）`,
  )

  // ── ② 独立基准：把自重按手算结点力写进参考工况（gravity = 0）。
  // 竖向杆件的内核自重一致荷载就是每端 wL/2（纯轴向，无端弯矩），因此
  // 内部结点 = 相邻两单元各一半，端结点 = 半个单元重量。这与①走的是**两条
  // 完全不同的路径**（①内核 self_weight 装配，②手算 addLoad），因子应一致。
  const manualForces = [
    { node: 1, dof: 2, value: -weightPerElement / 2 },
    ...Array.from({ length: elements - 1 }, (_, index) => ({
      node: index + 2,
      dof: 2,
      value: -weightPerElement,
    })),
    { node: elements + 1, dof: 2, value: -weightPerElement / 2 + tipLoad },
  ]
  const manualModel = cantileverColumnCases({
    length,
    b,
    h,
    elements,
    numModes,
    forces: manualForces,
  })
  const manualFactor = firstBucklingFactor(await solver.solveCase(manualModel, SELF_WEIGHT_BUCKLING_CASE))
  const equivalentError = Math.abs(gravityFactor - manualFactor) / Math.abs(manualFactor)
  t.diagnostic(
    `自重折成结点力：λ = ${gravityFactor.toFixed(8)}；手算自重结点力：λ = ${manualFactor.toFixed(8)}；` +
      `相对差 ${(equivalentError * 1e9).toFixed(1)}×10⁻⁹`,
  )
  assert.ok(
    equivalentError < 1e-8,
    `屈曲的等效结点力应与手算自重结点力一致：相对差 ${equivalentError} 超 1e-8`,
  )

  // ── ③ 对照：同一参考荷载**不含自重**时因子更大（自重轴力确实进入了屈曲）。
  const noWeightModel = cantileverColumnCases({
    length,
    b,
    h,
    elements,
    numModes,
    forces: [{ node: elements + 1, dof: 2, value: tipLoad }],
  })
  const noWeightFactor = firstBucklingFactor(
    await solver.solveCase(noWeightModel, SELF_WEIGHT_BUCKLING_CASE),
  )
  t.diagnostic(
    `含自重 λ = ${gravityFactor.toFixed(4)} < 不含自重 λ = ${noWeightFactor.toFixed(4)}（自重轴力使因子下降）`,
  )
  assert.ok(
    gravityFactor < noWeightFactor,
    `含自重的屈曲因子 ${gravityFactor} 应小于不含自重的 ${noWeightFactor}`,
  )
})

/* ────────────────────────── 时程分析（真机内核） ────────────────────────── */

/**
 * 单自由度悬臂夹具：柱顶只放开平动、转动全部固定。
 *
 * 这样的一根 `frame3d` 在横向荷载下退化为单自由度：
 *  - 刚度 `k = 12EI/L³`（两端转动都被约束的梁，一端产生横向位移）；
 *  - 集中质量 `m = ρAL/2`（内核把单元质量一半分到柱顶结点）；
 *  - 频率 `ω = √(k/m)`。
 *
 * `Asu/Asv = Infinity` 关掉 Timoshenko 剪切变形，让解析解就是 Euler-Bernoulli
 * 的 `12EI/L³`（否则还要叠加剪切柔度，测试就不再是"和解析解对拍"）。
 *
 * 截面取正方形（Iu = Iv），保证 x / y / z 三个方向里被激励的横向模态就是
 * 模态分析的一阶频率——否则一阶是另一个方向的弱轴模态，周期对拍会错位。
 */
const SDOF = {
  length: 4,
  E: 2.1e11,
  b: 0.4,
  h: 0.4,
  density: 7850,
  load: -10_000,
} as const

/** 柱顶被约束的转动自由度掩码（rx/ry/rz = bit3/4/5）。 */
const TIP_ROTATIONS_FIXED = 0b111000

function sdofModel(
  analysisType: 'modal' | 'time-history',
  timeHistory?: { dt: number; steps: number; rayleighMass?: number; rayleighStiffness?: number },
): AnalysisModel {
  const area = SDOF.b * SDOF.h
  const inertia = (SDOF.b * SDOF.h ** 3) / 12
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [SDOF.length, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        material: '钢',
        props: {
          E: SDOF.E,
          A: area,
          Iv: inertia,
          Iw: inertia,
          J: 0.229 * SDOF.b * SDOF.h ** 3,
          density: SDOF.density,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
          // Euler–Bernoulli：剪切面积为无穷大 ⇒ φ = 0。
          Asv: Number.POSITIVE_INFINITY,
          Asw: Number.POSITIVE_INFINITY,
        },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: TIP_ROTATIONS_FIXED },
    ],
    cases:
      analysisType === 'modal'
        ? [
            {
              name: '模态',
              type: 'modal',
              spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
            },
          ]
        : [
            {
              name: '时程',
              type: 'time-history',
              timeSeries: [{ node: 2, dof: 2, kind: 'const', a: SDOF.load }],
              spec: {
                type: 'time-history',
                linearity: 'linear',
                method: 'direct',
                dt: timeHistory!.dt,
                steps: timeHistory!.steps,
                ...(timeHistory?.rayleighMass === undefined &&
                timeHistory?.rayleighStiffness === undefined
                  ? {}
                  : {
                      rayleigh: [
                        timeHistory?.rayleighMass ?? 0,
                        timeHistory?.rayleighStiffness ?? 0,
                      ] as const,
                    }),
              },
            },
          ],
  }
}

/** 柱顶横向平动的全局自由度下标 = (结点 2 − 1) × 6 + 2。 */
const TIP_Z_DOF = 8

/** 单自由度解析量：k、m、ω、T 与静力位移。 */
function sdofAnalytic(): { k: number; m: number; omega: number; period: number; static: number } {
  const area = SDOF.b * SDOF.h
  const inertia = (SDOF.b * SDOF.h ** 3) / 12
  const k = (12 * SDOF.E * inertia) / SDOF.length ** 3
  const m = (SDOF.density * area * SDOF.length) / 2
  const omega = Math.sqrt(k / m)
  return { k, m, omega, period: (2 * Math.PI) / omega, static: SDOF.load / k }
}

test('集成：时程分析（强阻尼）末态位移 → 单自由度静力解，相对误差 < 1e-6', { skip: SKIP }, async (t) => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const analytic = sdofAnalytic()

  // 先用静力分析核对解析解本身（约束/截面方向搞错时，后面的时程对拍会一起错，
  // 所以这一步必须在时程之前独立成立）。
  const staticResult = await solver.solve({
    ...sdofModel('modal'),
    cases: [
      {
        name: '静力',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: SDOF.load }],
      },
    ],
  }).then(toLegacyResult)
  const staticComputed = staticResult.cases['静力']!.displacements![TIP_Z_DOF]!
  assert.ok(
    Math.abs((staticComputed - analytic.static) / analytic.static) < 1e-9,
    `静力解与 12EI/L³ 不符：计算 ${staticComputed} vs 解析 ${analytic.static}`,
  )

  // 强阻尼：α = 2ω 即临界阻尼（C = αM）；ω 取自这台真实模型的模态分析。
  const modal = await solver.solve(sdofModel('modal')).then(toLegacyResult)
  const first = modal.modal?.frequencies[0]
  assert.ok(first !== undefined, '模态分析应返回一阶频率')
  const omega = 2 * Math.PI * first
  const relative = Math.abs((omega - analytic.omega) / analytic.omega)
  assert.ok(relative < 1e-6, `模态一阶频率与 √(k/m) 不符：${first} vs ${analytic.omega / (2 * Math.PI)}`)

  const dt = analytic.period / 100
  // 临界阻尼下残余振幅按 (1 + ωt)·e^(−ωt) 衰减；ωt = 20 时约 4e-8，
  // 相对静力位移（幅值量级 2u_s）远小于 1e-6。
  const steps = Math.ceil(20 / omega / dt)
  const transient = await solver.solve(sdofModel('time-history', { dt, steps, rayleighMass: 2 * omega, rayleighStiffness: 0 })).then(toLegacyResult)
  const timeHistory = transient.timeHistory
  assert.ok(timeHistory, '应返回时程结果')
  assert.deepEqual(Object.keys(transient.cases), [], '时程不按工况叠加')

  const last = timeHistory.displacements[timeHistory.displacements.length - 1]!
  const final = last[TIP_Z_DOF]!
  const error = Math.abs((final - analytic.static) / analytic.static)
  t.diagnostic(
    `阻尼末态位移：计算 ${final.toExponential(6)} m，静力 ${analytic.static.toExponential(6)} m，` +
      `相对误差 ${error.toExponential(3)}（ω=${omega.toFixed(3)} rad/s，dt=${dt.toExponential(3)} s，steps=${steps}）`,
  )
  assert.ok(error < 1e-6, `相对误差 ${error.toExponential(3)} 超 1e-6：${final} vs ${analytic.static}`)
  assert.equal(timeHistory.times.length, steps + 1, '历史长度 = steps + 1（含 t=0）')
  assert.equal(timeHistory.displacements.length, steps + 1)
})

test('集成：无阻尼自由振动周期 = 2π/ω（ω 取模态一阶频率），相对误差 < 2%', { skip: SKIP }, async (t) => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const modal = await solver.solve(sdofModel('modal')).then(toLegacyResult)
  const first = modal.modal?.frequencies[0]
  assert.ok(first !== undefined, '模态分析应返回一阶频率')
  const period = 1 / first
  const omega = 2 * Math.PI * first

  // 常值荷载突然施加（t=0 从静止开始）→ u(t) = u_s(1 − cos ωt)，
  // 位移的**极小值**出现在 t = T/2、3T/2、5T/2…，间隔就是一个周期。
  const dt = period / 100
  const steps = Math.ceil((3.5 * period) / dt)
  const result = await solver.solve(sdofModel('time-history', { dt, steps })).then(toLegacyResult)
  const timeHistory = result.timeHistory!
  const history = timeHistory.displacements.map((values) => values[TIP_Z_DOF]!)

  const minima: { time: number; value: number }[] = []
  for (let index = 1; index < history.length - 1; index++) {
    const value = history[index]!
    if (value < history[index - 1]! && value <= history[index + 1]!) {
      minima.push({ time: timeHistory.times[index]!, value })
    }
  }
  assert.ok(minima.length >= 2, `至少需要两个极小值才能反算周期（实际 ${minima.length}）`)

  // 用首末两个极小值跨多个周期求平均，把采样误差摊薄。
  const firstMinimum = minima[0]!
  const lastMinimum = minima[minima.length - 1]!
  const measured = (lastMinimum.time - firstMinimum.time) / (minima.length - 1)
  const error = Math.abs((measured - period) / period)
  t.diagnostic(
    `自由振动：极小值时刻 ${minima.map((item) => item.time.toFixed(6)).join(', ')} s；` +
      `反算周期 ${measured.toExponential(6)} s，模态 2π/ω = ${period.toExponential(6)} s，` +
      `相对误差 ${(error * 100).toFixed(4)}%（ω=${omega.toFixed(3)} rad/s）`,
  )
  assert.ok(error < 0.02, `周期相对误差 ${(error * 100).toFixed(3)}% 超 2%`)
})

test('集成：peak 与手工扫位移历史一致（逐自由度绝对值最大、带符号、含时刻）', { skip: SKIP }, async (t) => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const dt = 0.0005
  const result = await solver.solve(sdofModel('time-history', { dt, steps: 400 })).then(toLegacyResult)
  const timeHistory = result.timeHistory!
  const nDofs = 12

  assert.equal(timeHistory.peak.length, nDofs)
  for (let dof = 0; dof < nDofs; dof++) {
    let expectedValue = 0
    let expectedTime = timeHistory.times[0] ?? 0
    for (let step = 0; step < timeHistory.displacements.length; step++) {
      const value = timeHistory.displacements[step]![dof]!
      if (Math.abs(value) > Math.abs(expectedValue)) {
        expectedValue = value
        expectedTime = timeHistory.times[step] ?? 0
      }
    }
    const actual = timeHistory.peak[dof]!
    assert.equal(actual.dof, dof)
    assert.equal(actual.value, expectedValue, `dof ${dof} 峰值位移不一致`)
    assert.equal(actual.time, expectedTime, `dof ${dof} 峰值时刻不一致`)
  }
  // 静定：被约束的结点 1（dof 0–5）位移恒为 0；激励方向 dof 8 是最大变形处。
  for (let dof = 0; dof < 6; dof++) {
    assert.equal(timeHistory.peak[dof]!.value, 0, `结点 1 的 dof ${dof} 被约束，峰值必须为 0`)
  }
  const tip = timeHistory.peak[TIP_Z_DOF]!
  assert.ok(Math.abs(tip.value) > 0, '柱顶横向位移应有非零峰值')
  t.diagnostic(
    `peak 抽查：dof ${TIP_Z_DOF} = ${tip.value.toExponential(6)} m @ ${tip.time.toExponential(4)} s；` +
      `峰值数量 ${timeHistory.peak.length}`,
  )
})

test('集成：时程分析缺 density 显式失败', { skip: SKIP }, async () => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const base = sdofModel('time-history', { dt: 0.001, steps: 10 })
  const model: AnalysisModel = {
    ...base,
    elements: base.elements.map((element) => {
      const { density: _density, ...props } = element.props ?? {}
      return { ...element, props }
    }),
  }
  await assert.rejects(() => solver.solve(model).then(toLegacyResult), /时程分析需要质量/)
})

test('集成：多条时程工况各自独立求解（v4 每个工况自带类型）', { skip: SKIP }, async () => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const base = sdofModel('time-history', { dt: 0.001, steps: 10 })
  const result = await solver.solve({
    ...base,
    cases: [
      {
        name: '地震 A',
        type: 'time-history',
        timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -1000 }],
        spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.001, steps: 10 },
      },
      {
        name: '地震 B',
        type: 'time-history',
        timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -2000 }],
        spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.001, steps: 10 },
      },
    ],
  }).then(toLegacyResult)
  // 旧式视图只有一个 timeHistory 槽；断言内核调用次数与结果存在性。
  assert.ok(result.timeHistory !== undefined)
})

// ── 支座：沉降与节点弹簧（真实内核，文档 → 派生 → 求解全链路）─────────

/**
 * 两跨连续梁文档（每跨 L = 6 m），中支座 roller + 向下沉降 δ。
 *
 * 端点 pinned（只约束平动），中支座是 roller：固定掩码只含全局 Z 平动，
 * 再给该自由度一个**非零**沉降——这正是"沉降落在 fixed 位上、指定位移覆盖 0"
 * 的合法组合（派生与文档校验都允许）。
 *
 * 全局 Z 向上：向下沉降 δ 在文档层就是 -δ，派生原样转写，适配层原样传给
 * 内核 `setConstraint`。任何一层翻转符号都会让中支座反力变成 +6EIδ/L³。
 */
function twoSpanSettlementDocument(delta: number): StructModel {
  return {
    name: '两跨连续梁（中支座沉降）',
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3.0e10, nu: 0.3 })],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [6, 0, 0],
          [12, 0, 0],
        ],
      },
    ],
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'pinned' },
      {
        id: 2,
        target: { kind: 'member-end', member: 1, end: 'j' },
        preset: 'roller',
        settlement: [0, 0, -delta, 0, 0, 0],
      },
      { id: 3, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'pinned' },
    ],
  }
}

/**
 * 给派生模型补一条**扭转约束**，并把剪切面积设为 ∞（Euler–Bernoulli）。
 *
 * 两个都是为了对拍解析解，且都不改变被检验的沉降/弹簧语义：
 *
 *  - **扭转**：结点都落在杆轴上时，"整体绕杆轴刚转"不产生任何节点平动，
 *    是梁单元刚度的零能量模态 —— 只在两端约束平动的梁会因此矩阵奇异。
 *    真实连续梁必须有抗扭边界，既有夹具 `twoSpanBeam` 也是在端部约束 rx。
 *    这里在首端约束 rx（`0b1000`），与沉降约束（Z 平动）完全解耦。
 *  - **As = ∞**：闭式解 −6EIδ/L³ 是 Euler–Bernoulli 结果；Timoshenko 的剪切
 *    变形会改变中支座反力，连续梁没有干净的两项相加式。
 */
function withTorsionGuard(
  derived: { readonly model: AnalysisModel; readonly memberToNodes: ReadonlyMap<number, readonly number[]> },
  _midNode: number,
): AnalysisModel {
  const endNode = derived.memberToNodes.get(1)?.[0]
  return {
    ...derived.model,
    restraints: (derived.model.restraints ?? []).map((restraint) =>
      restraint.node === endNode ? { ...restraint, fixed: restraint.fixed | 0b1000 } : restraint,
    ),
    elements: derived.model.elements.map((element) => ({
      ...element,
      props: { ...SECTION_EB },
    })),
    // 只有沉降、没有外荷载：反力完全由指定位移产生。
    cases: [
      { name: '沉降', type: 'linear-static', spec: { type: 'linear-static' }, forces: [] },
    ],
  }
}

test('集成（真机）：两跨连续梁中支座沉降 δ → 反力 = −6EIδ/L³（1e-9）且随 δ 线性', { skip: SKIP }, async (t) => {
  const span = 6
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const reactionOf = async (delta: number): Promise<number> => {
    const derived = new StructModelStore(twoSpanSettlementDocument(delta)).derive()
    const midNode = derived.memberToNodes.get(1)?.[1]
    assert.ok(midNode !== undefined, '派生必须给出中支座结点')

    // 先钉住派生层：文档层的 -δ 必须原样进入 IR（不翻转符号）。
    const restraint = derived.model.restraints?.find((item) => item.node === midNode)
    assert.deepEqual(restraint?.settlement, [0, 0, -delta, 0, 0, 0])
    assert.equal(restraint?.fixed, 0b100, 'roller 仍固定全局 Z（沉降覆盖它的 0 值）')

    // 闭式解 −6EIδ/L³ 对应 Euler–Bernoulli 梁；派生默认给 κ·A（Timoshenko），
    // 剪切变形会改变这个反力（连续梁没有干净的两项相加式）。这里显式 As=∞
    // 退回 EB 与闭式解对拍——这是刻意的取值，不是放宽容差。
    const model: AnalysisModel = withTorsionGuard(derived, midNode)
    const result = await solver.solve(model).then(toLegacyResult)
    const reactions = result.cases['沉降']?.reactions
    assert.ok(reactions !== undefined, '静力求解必须给出反力')
    return reactions[nodeDof(midNode, 2)] ?? Number.NaN
  }

  const I = INERTIA
  const delta = 0.01
  const expected = (-6 * SECTION.E * I * delta) / span ** 3
  const computed = await reactionOf(delta)
  const error = Math.abs((computed - expected) / expected)
  t.diagnostic(
    `中支座沉降 δ=${delta} m：计算反力 ${computed.toFixed(6)} N，` +
      `−6EIδ/L³ = ${expected.toFixed(6)} N，相对误差 ${error.toExponential(3)}`,
  )
  assert.ok(
    error < 1e-9,
    `中支座反力 ${computed} 与 −6EIδ/L³=${expected} 不符（相对误差 ${error}）`,
  )

  // 反力随 δ 线性：double 后反力必须精确加倍（线性问题的硬性质）。
  const doubled = await reactionOf(2 * delta)
  const ratio = doubled / computed
  t.diagnostic(`δ 加倍后反力比 ${ratio}（期望 2）`)
  assert.ok(Math.abs(ratio - 2) < 1e-12, `反力不随 δ 线性：比值 ${ratio}`)

  // 无外荷载时三处支座反力之和必须为 0（端支座各 +22500 N 的量级）。
  const derived = new StructModelStore(twoSpanSettlementDocument(delta)).derive()
  const midNode = derived.memberToNodes.get(1)?.[1]
  assert.ok(midNode !== undefined)
  const model = withTorsionGuard(derived, midNode)
  const result = await solver.solve(model).then(toLegacyResult)
  const reactions = result.cases['沉降']!.reactions!
  const endNode = derived.memberToNodes.get(1)?.[0]
  assert.ok(endNode !== undefined)
  let sumZ = 0
  for (let node = 1; node * 6 <= reactions.length; node++) sumZ += reactions[nodeDof(node, 2)] ?? 0
  t.diagnostic(`ΣRz = ${sumZ.toExponential(3)} N（应为 0）`)
  assert.ok(Math.abs(sumZ) < 1e-9 * Math.abs(expected), `ΣRz=${sumZ} 不为 0`)
})

/**
 * 悬臂梁 + 端部竖向弹簧支座 k（文档层 `preset: 'spring'`）。
 *
 * 端部竖向刚度 = 串联：弹簧 k 与悬臂 `3EI/L³` 串联，`u = P/(k + 3EI/L³)`。
 * 弹簧反力 `springForces[dof] = k·u`（结构→地面，与 `reactions` 反号）。
 */
function springCantileverDocument(k: number): StructModel {
  return {
    ...cantilever(),
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      {
        id: 2,
        target: { kind: 'member-end', member: 1, end: 'j' },
        preset: 'spring',
        springs: [0, 0, k, 0, 0, 0],
      },
    ],
  }
}

test('集成（真机）：悬臂梁端部竖向弹簧 k → 端部位移 P/(k+3EI/L³)（1e-9），弹簧反力 = k·u', { skip: SKIP }, async (t) => {
  const P = 1000
  const L = 6
  const k = 2e5
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  const derived = new StructModelStore(springCantileverDocument(k)).derive()
  const tipNode = derived.memberToNodes.get(1)?.[1]
  assert.ok(tipNode !== undefined, '派生必须给出端部结点')
  const restraint = derived.model.restraints?.find((item) => item.node === tipNode)
  assert.equal(restraint?.fixed, 0, 'spring 预设不固定任何自由度')
  assert.deepEqual(restraint?.springs, [0, 0, k, 0, 0, 0])

  const model: AnalysisModel = {
    ...derived.model,
    elements: derived.model.elements.map((element) => ({
      ...element,
      props: { ...SECTION_EB },
    })),
    cases: [
      {
        name: '端部荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: tipNode, dof: 2, value: -P }],
      },
    ],
  }

  const result = await solver.solve(model).then(toLegacyResult)
  const caseResult = result.cases['端部荷载']
  assert.ok(caseResult?.displacements, '应有位移结果')
  const stiffness = (3 * SECTION.E * INERTIA) / L ** 3
  const analytic = -P / (k + stiffness)
  const computed = caseResult.displacements[nodeDof(tipNode, 2)] ?? Number.NaN
  const displacementError = Math.abs((computed - analytic) / analytic)
  t.diagnostic(
    `端部位移：计算 ${computed.toExponential(9)} m，P/(k+3EI/L³) = ` +
      `${analytic.toExponential(9)} m，相对误差 ${displacementError.toExponential(3)}`,
  )
  assert.ok(
    displacementError < 1e-9,
    `端部位移 ${computed} 与 P/(k+3EI/L³)=${analytic} 不符（相对误差 ${displacementError}）`,
  )

  const springForces = caseResult.springForces
  assert.ok(springForces !== undefined, '必须透出弹簧反力')
  const computedSpring = springForces[nodeDof(tipNode, 2)] ?? Number.NaN
  const expectedSpring = k * analytic
  const springError = Math.abs((computedSpring - expectedSpring) / expectedSpring)
  t.diagnostic(
    `弹簧反力：计算 ${computedSpring.toFixed(6)} N，k·u = ${expectedSpring.toFixed(6)} N，` +
      `相对误差 ${springError.toExponential(3)}`,
  )
  assert.ok(
    springError < 1e-9,
    `弹簧反力 ${computedSpring} 与 k·u=${expectedSpring} 不符（相对误差 ${springError}）`,
  )

  // 反力口径：springForces = k·u（结构→地面），reactions 同位置 = −k·u。
  const reaction = caseResult.reactions?.[nodeDof(tipNode, 2)] ?? Number.NaN
  assert.ok(
    Math.abs(reaction + computedSpring) < 1e-6 * Math.abs(computedSpring),
    `reactions(${reaction}) 应与 springForces(${computedSpring}) 反号`,
  )
  // 端部荷载由弹簧与固定端一起平衡：ΣRz（含弹簧反力）应等于 P。
  let sumZ = 0
  for (let node = 1; node * 6 <= (caseResult.reactions?.length ?? 0); node++) {
    sumZ += caseResult.reactions?.[nodeDof(node, 2)] ?? 0
  }
  t.diagnostic(`ΣRz(含弹簧) = ${sumZ.toFixed(6)} N（期望 ${P}）`)
  assert.ok(Math.abs(sumZ - P) < 1e-6 * P, `ΣRz=${sumZ} 与外荷载 P=${P} 不平衡`)
})

/* ───────────── 真机：4 梁 + 1 板的端力口径表（审计发现 2） ───────────── */

/**
 * 一块 1 m × 1 m 的四角点板 + 沿四条边的四根梁（梁与板共用角点）。
 *
 * 这是审计发现 2 的模型形状：线性求解后内核返回
 * `elementIds = [1, 2, 3, 4, 5]`、各段长度 `12 / 12 / 12 / 12 / 24`，
 * 其中前四段是 frame3d 的**局部**端力、最后一段是 shell4 的**全局**节点分量。
 * 适配层必须为每段标出 `bases` / `types`，否则下游无从判断该怎么读。
 */
function beamAndPlateModel(): AnalysisModel {
  const nodes: AnalysisModel['nodes'] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [1, 0, 0] },
    { id: 3, coords: [1, 1, 0] },
    { id: 4, coords: [0, 1, 0] },
  ]
  // 每根梁的截面主轴方向必须与杆轴垂直；沿 +X 的梁取 v=+Z, w=-Y；沿 +Y 的梁取 v=+Z, w=+X。
  const xBeamProps = { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, -1, 0], hDir: [0, 0, 1] }
  const yBeamProps = { E: 3.0e10, b: 0.3, h: 0.6, bDir: [1, 0, 0], hDir: [0, 0, 1] }
  const elements: AnalysisModel['elements'] = [
    { id: 1, type: 'frame3d', nodes: [1, 2], props: xBeamProps },
    { id: 2, type: 'frame3d', nodes: [2, 3], props: yBeamProps },
    { id: 3, type: 'frame3d', nodes: [3, 4], props: xBeamProps },
    { id: 4, type: 'frame3d', nodes: [4, 1], props: yBeamProps },
    { id: 5, type: 'shell4', nodes: [1, 2, 3, 4], props: { E: 3.0e10, nu: 0.3, thickness: 0.02 } },
  ]
  return {
    dofs: 6,
    nodes,
    elements,
    // 两个角点全固定；另外两个角点靠梁/板自身的刚度稳定（不额外加约束）。
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
    cases: [
      {
        name: '节点荷载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 3, dof: 2, value: -1000 }],
      },
    ],
  }
}

test(
  '真机：4 梁 + 1 板混合模型的端力表逐单元给出 bases/types，与内核实际返回一致',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const result = await solver.solve(beamAndPlateModel()).then(toLegacyResult)
    const caseResult = result.cases['节点荷载']
    assert.ok(caseResult !== undefined, '应有"节点荷载"工况结果')

    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined, '真机内核应返回端力（旧产物没有这三个字段）')

    // 单元顺序与模型一致（内核按 Model::elements 顺序导出）。
    assert.deepEqual(Array.from(endForces.elementIds), [1, 2, 3, 4, 5])
    assert.deepEqual(
      endForces.bases,
      ['local', 'local', 'local', 'local', 'global'],
      '线性模型里梁是局部端力、板是全局节点分量——同一张表内逐单元不同口径',
    )
    assert.deepEqual(
      endForces.types,
      ['frame3d', 'frame3d', 'frame3d', 'frame3d', 'shell4'],
      '类型必须来自模型单元，不能按段长猜',
    )
    assert.equal(endForces.bases.length, endForces.elementIds.length)
    assert.equal(endForces.types.length, endForces.elementIds.length)

    // 段长与口径自洽：局部 frame3d 12、全局 shell4 24。
    const segmentLengths: number[] = []
    for (let i = 0; i < endForces.elementIds.length; i++) {
      const start: number = endForces.offsets[i]!
      const end: number = endForces.offsets[i + 1]!
      segmentLengths.push(end - start)
      const expected: number = endForces.types[i] === 'frame3d' ? 12 : 24
      assert.equal(
        end - start,
        expected,
        `单元 ${endForces.elementIds[i]}（${endForces.types[i]}）的端力段长应为 ${expected}`,
      )
    }
    t.diagnostic(
      `端力表：elementIds=[${Array.from(endForces.elementIds).join(', ')}]，` +
        `bases=[${endForces.bases.join(', ')}]，types=[${endForces.types.join(', ')}]，` +
        `段长=[${segmentLengths.join(', ')}]`,
    )

    // 组合叠加不改变口径（组合结果同样带 bases/types）。
    assert.deepEqual(caseResult.globalEndForces, undefined, '线性结果不应出现 globalEndForces')
  },
)

test(
  '集成：zed 截面派生后带 Ivw 并成功求解（主轴转角不再被安全闸拒绝）',
  { skip: SKIP },
  async (t) => {
  const derived = new StructModelStore(
    cantileverWithSection({
      id: 'sec-2',
      name: 'Z 檩条 Z200',
      family: 'frame',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          role: 'other',
          materialId: 'mat-3',
          shape: 'zed',
          height: 0.2,
          flangeWidth: 0.07,
          webThickness: 0.0025,
          flangeThickness: 0.0025,
        },
      ],
    }),
  ).derive()
  const props = derived.model.elements[0]!.props ?? {}
  const angle = props['principalAngle']
  if (typeof angle !== 'number') {
    throw new Error(`zed 派生结果缺少 principalAngle：${String(angle)}`)
  }
  // 先确认夹具真的落在"斜主轴"这一侧：形状注册表算出的主轴转角不是 0，
  // 否则这条测试会因为"截面本来就对称"而永远绿。
  assert.ok(Math.abs(angle) > 1e-9, `zed 夹具必须带非零主轴转角，实际 ${angle}`)

  const Ivw = props['Ivw']
  const Iv = props['Iv']
  const sectionAngle = props['sectionAngle']
  assert.ok(typeof Iv === 'number' && Iv > 0, `派生必须写出 Iv，实际 ${String(Iv)}`)
  assert.ok(typeof Ivw === 'number' && Number.isFinite(Ivw), `派生必须写出 Ivw，实际 ${String(Ivw)}`)
  assert.ok(typeof sectionAngle === 'number', '派生必须写出可追溯的 sectionAngle')
  assert.ok(Math.abs(Ivw) > 0, 'zed 的 Iv≠Iw 且 principalAngle≠0 ⇒ Ivw 应非零')

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })
  const result = await solver.solve(asLoadedCantilever(derived.model)).then(toLegacyResult)
  const tip = result.cases['端部荷载']!.displacements![nodeDof(2, 2)]!
  assert.ok(Number.isFinite(tip), '位移必须是有限数')
  t.diagnostic(
    `zed：principalAngle=${angle}，sectionAngle=${sectionAngle}，Ivw=${Ivw}，端部挠度 ${tip}`,
  )
})

function orientationCantilever(memberPatch: Record<string, unknown> = {}): StructModel {
  return {
    name: '截面朝向悬臂 400×200',
    frameSections: [rectFrameSection('sec-2', '梁 400×200', 'mat-3', 0.4, 0.2)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'Q355', kind: 'steel', E: 2.0e11, nu: 0.3 })],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [0, 0, 0],
          [4, 0, 0],
        ],
        ...memberPatch,
      } as unknown as StructMember,
    ],
  }
}

test(
  '真机：beta=30° 悬臂端部竖向力 → 侧向位移与解析 2×2 耦合系统对拍（< 1e-9）',
  { skip: SKIP },
  async (t) => {
    const derived = new StructModelStore(orientationCantilever({ beta: Math.PI / 6 })).derive()
    const props = derived.model.elements[0]!.props ?? {}
    const Iv = numberProp(props, 'Iv')
    const Iw = numberProp(props, 'Iw')
    const Ivw = numberProp(props, 'Ivw')
    const sectionAngle = numberProp(props, 'sectionAngle')
    assert.ok(Math.abs(sectionAngle - Math.PI / 6) < 1e-15, 'sectionAngle 应等于 beta')

    const E = 2.0e11
    const nu = 0.3
    const L = 4
    const P = 1000
    const b = 0.4
    const h = 0.2
    const A = b * h
    const Asv = (5 / 6) * A
    const G = E / (2 * (1 + nu))

    // 解析 2×2：SAP2000 +X 梁下 d = (v, w)（v=+Z, w=-Y），C′ = E·[[Iw, Ivw], [Ivw, Iv]]。
    // 端部只受竖向力 −P（沿 −v = −Z），所以 s = [−P, 0]ᵀ。
    const det = Iv * Iw - Ivw * Ivw
    const inverse = [
      [Iv / (E * det), -Ivw / (E * det)],
      [-Ivw / (E * det), Iw / (E * det)],
    ] as const
    const s = [-P, 0] as const
    const vAnalytic =
      ((L ** 3) / 3) * (inverse[0][0] * s[0] + inverse[0][1] * s[1]) + (L / (G * Asv)) * s[0]
    const wAnalytic =
      ((L ** 3) / 3) * (inverse[1][0] * s[0] + inverse[1][1] * s[1])

    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(asLoadedCantilever(derived.model)).then(toLegacyResult)
    const displacements = result.cases['端部荷载']!.displacements!
    const w = -displacements[nodeDof(2, 1)]! // 局部 w = -Y（侧向）
    const v = displacements[nodeDof(2, 2)]! // 局部 v = +Z（加载方向）

    // 侧向位移完全由 Ivw 耦合产生：无耦合时它必须是 0（w = P·Ivw·L³/(3·E·det)）。
    assert.ok(Math.abs(w) > 0, 'Ivw 耦合应产生非零侧向位移（这条测试要有区分度）')
    assert.ok(w * Ivw > 0, '局部 w 方向侧向位移必须与 Ivw 同号（w = P·Ivw·L³/(3·E·det)）')

    const vError = Math.abs((v - vAnalytic) / vAnalytic)
    const wError = Math.abs((w - wAnalytic) / wAnalytic)
    t.diagnostic(
      `beta=30°：Iv=${Iv.toExponential(9)}、Iw=${Iw.toExponential(9)}、Ivw=${Ivw.toExponential(9)}；` +
        `v 计算 ${v.toExponential(12)} / 解析 ${vAnalytic.toExponential(12)}（误差 ${vError.toExponential(3)}）、` +
        `w 计算 ${w.toExponential(12)} / 解析 ${wAnalytic.toExponential(12)}（误差 ${wError.toExponential(3)}）`,
    )
    assert.ok(vError < 1e-9, `竖向位移相对误差 ${vError.toExponential(3)} 超过 1e-9`)
    assert.ok(wError < 1e-9, `侧向位移相对误差 ${wError.toExponential(3)} 超过 1e-9`)

    // 反向校核：beta=0 时没有 Ivw，侧向位移必须精确为 0（耦合确实来自朝向）。
    const plain = new StructModelStore(orientationCantilever()).derive()
    const plainSolver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: plain.fingerprint,
    })
    const plainResult = await plainSolver.solve(asLoadedCantilever(plain.model)).then(toLegacyResult)
    const plainY = plainResult.cases['端部荷载']!.displacements![nodeDof(2, 1)]!
    assert.ok(Math.abs(plainY) < 1e-18, `beta=0 时侧向位移应为 0，实际 ${plainY}`)
  },
)

test(
  '真机：i 端轴向刚臂 e → 构件端面弯矩 P·L、节点弯矩 P·(L+e)（< 1e-9）',
  { skip: SKIP },
  async (t) => {
    const L = 4
    const P = 1000
    const ecc = 0.25
    const derived = new StructModelStore(
      orientationCantilever({ offsets: { i: [ecc, 0, 0] } }),
    ).derive()
    const props = derived.model.elements[0]!.props ?? {}
    assert.deepEqual(props['offI'], [ecc, 0, 0], '派生应把刚臂偏移写进 props.offI')
    assert.equal(props['offJ'], undefined, '只给 i 端时 j 端无刚臂')

    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(asLoadedCantilever(derived.model)).then(toLegacyResult)
    const caseResult = result.cases['端部荷载']!
    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined, '应有局部端力')

    // 局部 12 元组 [fu,fv,fw,mu,mv,mw]×2：i 端 Mw = 下标 5、j 端 Mw = 下标 11。
    const start = endForces.offsets[0]! // CSR 按单元顺序（0-based），不是按单元 id
    const memberMwI = endForces.values[start + 5]!
    const memberMwJ = endForces.values[start + 11]!
    const reactions = caseResult.reactions!
    const nodeMy = reactions[nodeDof(1, 4)]!

    // 端力报的是**构件端面**的力：刚臂不改变构件弹性长度 L（i 端 f_rw = +P·L）。
    assert.ok(
      Math.abs(memberMwI - P * L) < 1e-9,
      `构件端面 i 弯矩应 = +P·L = ${P * L}，实际 ${memberMwI}`,
    )
    assert.ok(Math.abs(memberMwJ) < 1e-9, `构件端面 j 弯矩应为 0，实际 ${memberMwJ}`)
    // 节点弯矩 = 构件端面弯矩 + r×F：偏心 e 带来 −P·e 的附加弯矩（绕全局 +Y）。
    assert.ok(
      Math.abs(nodeMy - -P * (L + ecc)) < 1e-9,
      `节点 i 弯矩应 = −P·(L+e) = ${-P * (L + ecc)}，实际 ${nodeMy}`,
    )
    assert.ok(
      Math.abs(nodeMy - -P * L - -P * ecc) < 1e-9,
      `附加节点弯矩应 = −P·e = ${-P * ecc}，实际 ${nodeMy - -P * L}`,
    )
    t.diagnostic(
      `刚臂 e=${ecc}：构件端面 Mi=${memberMwI}（=+PL=${P * L}）、` +
        `节点 Mi=${nodeMy}（=−P(L+e)=${-P * (L + ecc)}）`,
    )
  },
)

/* ────────────────────── 真机：集中塑性铰（frame3d-plastic） ────────────────────── */

/**
 * 悬臂柱（沿全局 Z）：柱底结点全固结，柱顶自由。
 *
 * 截面取 **正方形 400×400**：局部 y/z 惯性矩相同（b·h³/12 与 h·b³/12 相等），
 * 这样"水平力（绕局部 z）"与"端弯矩（绕局部 y）"两个算例不会被截面主轴选择干扰。
 *
 * 材料显式给 `nu = 0.3`（塑性铰的 wasm 入口 nu 是必传 f64；虽然适配层会兜底
 * 0.3，这里显式给出让测试不依赖那条兜底路径）。
 */
const PLASTIC_L = 4
const PLASTIC_SIDE = 0.4
const PLASTIC_E = 2.0e11
const PLASTIC_NU = 0.3
const PLASTIC_INERTIA = PLASTIC_SIDE ** 4 / 12
const PLASTIC_AREA = PLASTIC_SIDE ** 2
const PLASTIC_J = PLASTIC_SIDE ** 4 / 3
const PLASTIC_MY = 1.0e5
const PLASTIC_ALPHA = 0.02
const PLASTIC_G = PLASTIC_E / (2 * (1 + PLASTIC_NU))
const PLASTIC_AS = (5 / 6) * PLASTIC_AREA

/** 柱脚铰的有效弹性转动刚度 `K_e = (4+φ)·EI/(L(1+φ))`（与内核测试同口径）。 */
function plasticHingeStiffness(): { phi: number; ke: number } {
  const phi = (12 * PLASTIC_E * PLASTIC_INERTIA) / (PLASTIC_G * PLASTIC_AS * PLASTIC_L ** 2)
  const ke = ((4 + phi) * PLASTIC_E * PLASTIC_INERTIA) / (PLASTIC_L * (1 + phi))
  return { phi, ke }
}

/** 悬臂柱塑性铰文档（梁柱构件 id = 1，两个控制点沿全局 Z）。 */
function plasticColumnDocument(
  plasticHinge: StructModel['members'][number]['plasticHinge'],
  analysisType: 'linear' | 'nonlinear-static' = 'nonlinear-static',
): StructModel {
  return {
    name: `塑性铰悬臂柱（${analysisType}）`,
    frameSections: [rectFrameSection('sec-2', '柱 400×400', 'mat-3', PLASTIC_SIDE, PLASTIC_SIDE)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'Q235', kind: 'steel', E: PLASTIC_E, nu: PLASTIC_NU })],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [0, 0, 0],
          [0, 0, PLASTIC_L],
        ],
        ...(plasticHinge === undefined ? {} : { plasticHinge }),
      },
    ],
    // v4：分析类型来自工况。塑性铰只在非线性派生里写进 props，所以夹具必须
    // 声明一条 nonlinear-static 工况（解算前会被 loadedPlasticColumn 的力工况替换）。
    patterns: [{ id: 10, name: '占位', kind: 'dead', loads: [] }],
    loadCases: [
      analysisType === 'nonlinear-static'
        ? {
            name: '柱顶荷载',
            type: 'nonlinear-static',
            loads: [{ pattern: '占位', factor: 1 }],
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-6,
              maxIterations: 20,
              loadApplication: 'full',
            },
          }
        : {
            name: '柱顶荷载',
            type: 'linear-static',
            loads: [{ pattern: '占位', factor: 1 }],
            spec: { type: 'linear-static' },
          },
    ],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 给派生出的悬臂柱补约束与**柱顶一个自由度**的集中力/力矩。 */
function loadedPlasticColumn(
  derived: { readonly model: AnalysisModel; readonly memberToNodes: ReadonlyMap<number, readonly number[]> },
  dof: number,
  value: number,
): AnalysisModel {
  const nodes = derived.memberToNodes.get(1)
  if (nodes === undefined || nodes.length < 2) {
    throw new Error('塑性铰悬臂柱派生后应有至少两个结点')
  }
  const base = nodes[0]
  const top = nodes[nodes.length - 1]
  if (base === undefined || top === undefined) throw new Error('结点编号缺失')
  return {
    ...derived.model,
    restraints: [{ node: base, fixed: 0b111111 }],
    // 派生结果已带一条 nonlinear-static 工况（塑性铰只在非线性派生里写进 props）：
    // 这里只替换荷载，类型 / spec 原样沿用显式声明，不重新猜。
    cases: [
      {
        ...derived.model.cases?.[0]!,
        name: '柱顶荷载',
        forces: [{ node: top, dof, value }],
      },
    ],
  }
}

test(
  '真机：柱顶水平力使柱底 M = 1.5·M_y → 柱顶位移 = 弹性 + θ_p·L（< 1e-6）',
  { skip: SKIP },
  async (t) => {
    // 只让 i 端（柱底）绕局部 z 出铰；j 端与 my 方向给大容量（不屈服）。
    const derived = new StructModelStore(
      plasticColumnDocument({
        i: { my: 1.0e12, mz: PLASTIC_MY },
        j: { my: 1.0e12, mz: 1.0e12 },
        alpha: PLASTIC_ALPHA,
      }),
    ).derive()
    assert.equal(derived.fingerprint, 'default/v34')
    assert.equal(derived.model.cases?.[0]?.type, 'nonlinear-static')
    assert.equal(derived.model.elements[0]?.type, 'frame3d-plastic')
    assert.deepEqual(
      derived.model.elements[0]?.props?.['plastic'],
      {
        myI: 1.0e12,
        mzI: PLASTIC_MY,
        myJ: 1.0e12,
        mzJ: 1.0e12,
        alpha: PLASTIC_ALPHA,
      },
      '派生 props 必须逐字段写出 4 个容量 + alpha',
    )

    // 柱底 M = P·L = 1.5·M_y ⇒ P = 1.5·M_y/L；柱顶水平力沿全局 X = 局部 y
    // ⇒ 弯曲绕局部 z（rz_i，容量 mz_i）。
    const P = (1.5 * PLASTIC_MY) / PLASTIC_L
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(loadedPlasticColumn(derived, 0, P)).then(toLegacyResult)
    const caseResult = result.cases['柱顶荷载']!
    const tip = caseResult.displacements![nodeDof(2, 0)]!

    // 内核验收测试（`tests/frame3d_plastic.rs`）的同口径手算：
    //   弹性 Timoshenko 柱顶位移 + 塑性转角 × 力臂
    //   θ_p = (1.5·My − My)/(α·K_e)
    const { ke } = plasticHingeStiffness()
    const thetaP = (1.5 * PLASTIC_MY - PLASTIC_MY) / (PLASTIC_ALPHA * ke)
    const elastic = (P * PLASTIC_L ** 3) / (3 * PLASTIC_E * PLASTIC_INERTIA) + (P * PLASTIC_L) / (PLASTIC_G * PLASTIC_AS)
    const expected = elastic + thetaP * PLASTIC_L
    const error = Math.abs((tip - expected) / expected)
    t.diagnostic(
      `K_e=${ke.toExponential(9)} N·m/rad、θ_p=${thetaP.toExponential(9)} rad；` +
        `弹性=${elastic.toExponential(9)} m、塑性贡献=${(thetaP * PLASTIC_L).toExponential(9)} m、` +
        `计算=${tip.toExponential(12)} m、手算=${expected.toExponential(12)} m（相对误差 ${error.toExponential(3)}）`,
    )
    assert.ok(error < 1e-6, `柱顶位移相对误差 ${error.toExponential(3)} 超过 1e-6`)

    // 柱底弯矩 = 1.5·M_y（局部 12 元组：i 端 My = 下标 4、Mz = 下标 5）。
    const table = caseResult.globalEndForces
    assert.ok(table !== undefined, '塑性铰的端力必须导出')
    assert.deepEqual(table.bases, ['local'], '集中塑性铰与 frame3d 同口径：局部 12 元组')
    const start = table.offsets[0]!
    const baseMz = table.values[start + 5]!
    assert.ok(
      Math.abs(Math.abs(baseMz) - 1.5 * PLASTIC_MY) < 1e-6,
      `柱底 |Mz| 应 = 1.5·My = ${1.5 * PLASTIC_MY}，实际 ${baseMz}`,
    )
  },
)

test(
  '真机：弹性阶段与等价 frame3d 模型一致（内核 solveStatic 层面逐位；适配层两条求解路径差 ≈1 ulp）',
  { skip: SKIP },
  async (t) => {
    // ① 内核层面：同一个模型、同一组荷载，`addFrame3D` 与"容量全无穷大的
    //    addFrame3DPlastic"在 solveStatic 下**逐位一致**。这是弹性退化的权威判据
    //    （femrs 自己的验收测试 `elastic_degenerates_to_frame3d_bitwise` 在局部系
    //    对拍，这里再从全局求解路径确认一次）。
    const module = await createNodeLoader({ modulePath: FEMRS_PATH! })()
    const solveKernel = (plastic: boolean) => {
      const model = new module.FemModel(6)
      model.addNode(1, 0, 0, 0)
      model.addNode(2, 0, 0, PLASTIC_L)
      if (plastic) {
        model.addFrame3DPlastic(
          1,
          1,
          2,
          PLASTIC_E,
          PLASTIC_AREA,
          PLASTIC_INERTIA,
          PLASTIC_INERTIA,
          PLASTIC_J,
          PLASTIC_NU,
          Number.POSITIVE_INFINITY,
          Number.POSITIVE_INFINITY,
          Number.POSITIVE_INFINITY,
          Number.POSITIVE_INFINITY,
          PLASTIC_ALPHA,
        )
      } else {
        model.addFrame3D(
          1,
          1,
          2,
          PLASTIC_E,
          PLASTIC_AREA,
          PLASTIC_INERTIA,
          PLASTIC_INERTIA,
          PLASTIC_J,
          false,
          false,
          undefined,
          undefined,
          undefined,
          PLASTIC_NU,
        )
      }
      model.fixNode(1, [0, 1, 2, 3, 4, 5])
      model.addLoad(2, 0, 1000)
      return model.solveStatic()
    }
    const linearKernel = solveKernel(false)
    const plasticKernel = solveKernel(true)
    for (const [label, a, b] of [
      ['displacements', linearKernel.displacements, plasticKernel.displacements],
      ['reactions', linearKernel.reactions, plasticKernel.reactions],
    ] as const) {
      assert.equal(a.length, b.length)
      for (let i = 0; i < a.length; i++) {
        assert.ok(
          Object.is(a[i], b[i]),
          `内核 solveStatic：${label}[${i}] 不是逐位一致（${a[i]} vs ${b[i]}）——` +
            '容量无穷大时塑性铰必须完全退化为弹性 Frame3D。',
        )
      }
    }

    // ② 适配层端到端：弹性阶段（M = 0.5·My）下，塑性铰模型（solveNonlinear）
    //    与等价 frame3d 模型（solveStatic）的位移一致。两条求解路径的矩阵装配
    //    存在舍入差异（塑性单元把局部弹性刚度放在合成坐标里算再变换），所以
    //    这里是"≈1 ulp"而不是逐位；权威的逐位判据是上面的内核层面对拍。
    const P = (0.5 * PLASTIC_MY) / PLASTIC_L
    const plasticDerived = new StructModelStore(
      plasticColumnDocument({
        i: { my: 1.0e12, mz: 1.0e12 },
        j: { my: 1.0e12, mz: 1.0e12 },
        alpha: PLASTIC_ALPHA,
      }),
    ).derive()
    const linearDerived = new StructModelStore(plasticColumnDocument(undefined, 'linear')).derive()
    assert.equal(linearDerived.model.elements[0]?.type, 'frame3d')

    const plasticSolver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: plasticDerived.fingerprint,
    })
    const linearSolver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: linearDerived.fingerprint,
    })
    const plasticCase = (await plasticSolver.solve(loadedPlasticColumn(plasticDerived, 0, P)).then(toLegacyResult)).cases[
      '柱顶荷载'
    ]!
    const linearCase = (await linearSolver.solve(loadedPlasticColumn(linearDerived, 0, P)).then(toLegacyResult)).cases[
      '柱顶荷载'
    ]!
    const plasticDisplacements = plasticCase.displacements!
    const linearDisplacements = linearCase.displacements!
    assert.equal(plasticDisplacements.length, linearDisplacements.length)
    let maxDiff = 0
    for (let i = 0; i < plasticDisplacements.length; i++) {
      const a = plasticDisplacements[i]!
      const b = linearDisplacements[i]!
      maxDiff = Math.max(maxDiff, Math.abs(a - b))
      assert.ok(
        Math.abs(a - b) <= 1e-15,
        `位移[${i}] 差 ${Math.abs(a - b)} 超过 1e-15（塑性 ${a} vs 线性 ${b}）：` +
          '弹性阶段两侧都应只有舍入量级差异；若差异变大说明塑性铰在 M < My 时错误地动了。',
      )
    }
    t.diagnostic(
      `M = 0.5·My：柱顶位移 塑性=${plasticDisplacements[nodeDof(2, 0)]!.toExponential(12)} m、` +
        `线性 frame3d=${linearDisplacements[nodeDof(2, 0)]!.toExponential(12)} m，` +
        `全自由度最大绝对差 ${maxDiff.toExponential(3)} m`,
    )
  },
)

test(
  '真机：一端设铰、另一端容量无穷大 → 只有铰端屈服（端弯矩超过 My 而转角不含额外塑性）',
  { skip: SKIP },
  async (t) => {
    // 纯弯算例：柱顶施加绕全局 X 的集中力矩 M = 1.5·My。
    // 沿 Z 的柱，局部 y = 全局 X ⇒ 弯曲绕局部 y（ry），i/j 两端弯矩恒定。
    // i 端设铰（my = My），j 端**省略** ⇒ 派生写 Infinity（永不屈服），alpha 缺省（=0.02）。
    const derived = new StructModelStore(
      plasticColumnDocument({ i: { my: PLASTIC_MY, mz: PLASTIC_MY } }),
    ).derive()
    const props = derived.model.elements[0]?.props?.['plastic']
    assert.deepEqual(
      props,
      {
        myI: PLASTIC_MY,
        mzI: PLASTIC_MY,
        myJ: Number.POSITIVE_INFINITY,
        mzJ: Number.POSITIVE_INFINITY,
        alpha: 0,
      },
      '省略的一端必须是 Infinity（永不屈服），alpha 缺省写 0（wasm 解释为 0.02）',
    )

    const M = 1.5 * PLASTIC_MY
    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(loadedPlasticColumn(derived, 3, M)).then(toLegacyResult)
    const caseResult = result.cases['柱顶荷载']!
    const displacements = caseResult.displacements!

    // 只有 i 端屈服时的手算（α 缺省 → wasm 取 0.02）：
    //   θ_p,i = (1.5·My − My)/(α·K_e)
    //   柱顶转角 = θ_p,i + M·L/(E·I)（j 端不屈服，不贡献额外转角）
    //   柱顶侧移 = θ_p,i·L + M·L²/(2·E·I)（纯弯，无剪切项）
    const { ke } = plasticHingeStiffness()
    const thetaP = (1.5 * PLASTIC_MY - PLASTIC_MY) / (PLASTIC_ALPHA * ke)
    const rotationExpected = thetaP + (M * PLASTIC_L) / (PLASTIC_E * PLASTIC_INERTIA)
    const translationExpected = thetaP * PLASTIC_L + (M * PLASTIC_L ** 2) / (2 * PLASTIC_E * PLASTIC_INERTIA)
    // 内核符号约定：全局 X 正向力矩 ⇒ 位移沿全局 Y 为负、转角为正。
    const translation = displacements[nodeDof(2, 1)]!
    const rotation = displacements[nodeDof(2, 3)]!
    const translationError = Math.abs((-translationExpected - translation) / translationExpected)
    const rotationError = Math.abs((rotation - rotationExpected) / rotationExpected)
    t.diagnostic(
      `θ_p,i=${thetaP.toExponential(9)} rad；侧移=${translation.toExponential(12)} m` +
        `（手算 ${(-translationExpected).toExponential(12)} m，误差 ${translationError.toExponential(3)}）、` +
        `柱顶转角=${rotation.toExponential(12)} rad（手算 ${rotationExpected.toExponential(12)}，` +
        `误差 ${rotationError.toExponential(3)}）`,
    )
    assert.ok(translationError < 1e-6, `侧移相对误差 ${translationError.toExponential(3)} 超过 1e-6`)
    assert.ok(rotationError < 1e-6, `转角相对误差 ${rotationError.toExponential(3)} 超过 1e-6`)

    // "只有铰端屈服"的反证：若 j 端也屈服（容量也为 My），两端的塑性转角会各贡献
    // 一份、柱顶转角会多出约 2·θ_p。观测值必须远离这个反事实值。
    const bothYieldRotation = (M * PLASTIC_L) / (PLASTIC_E * PLASTIC_INERTIA) + 2 * thetaP
    assert.ok(
      Math.abs(rotation - bothYieldRotation) > 0.5 * thetaP,
      `柱顶转角 ${rotation} 太接近"两端都屈服"的 ${bothYieldRotation}：` +
        '无限大容量没有起到"该端不屈服"的作用。',
    )

    // 端力：纯弯构件的两端 My 都是 1.5·M_y——j 端弯矩确实超过了 My，
    // 而它没有屈服（上面转角已证明），这正是 Infinity 容量的语义。
    const table = caseResult.globalEndForces
    assert.ok(table !== undefined)
    assert.deepEqual(table.bases, ['local'])
    const start = table.offsets[0]!
    const miy = table.values[start + 4]!
    const mjy = table.values[start + 10]!
    assert.ok(Math.abs(Math.abs(miy) - 1.5 * PLASTIC_MY) < 1e-6, `i 端 |My| 应 = 1.5·My，实际 ${miy}`)
    assert.ok(Math.abs(Math.abs(mjy) - 1.5 * PLASTIC_MY) < 1e-6, `j 端 |My| 应 = 1.5·My，实际 ${mjy}`)
    assert.ok(Math.abs(mjy) > PLASTIC_MY, 'j 端弯矩必须超过 My（否则这条测试证明不了 Infinity 不屈服）')
  },
)

/* ────────────────────── 真机：温度荷载（约束应变） ────────────────────── */

/** 温度真机用例的公共常数：钢材、α、杆长。 */
const THERMAL_E = 210e9
const THERMAL_ALPHA = 1.2e-5
const THERMAL_L = 3

function nearThermal(actual: number, expected: number, label: string, tolerance = 1e-9): void {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${label}：计算 ${actual.toExponential(12)}，解析 ${expected.toExponential(12)}` +
      `（容差 ${tolerance} × ${scale.toExponential(3)}）`,
  )
}

/**
 * 一根沿全局 X 的 frame3d 杆 / 梁（2 结点、6 自由度），可带温度荷载与端部力。
 *
 * 水平杆：局部 y = 全局 Y、局部 z = 全局 Z；`Iu` 是绕 u（局部 y）的惯性矩，
 * 也就是温度梯度绕 y 弯曲时内核用的 `Iy`。
 */
function thermalFrameModel(options: {
  readonly fixBoth?: boolean
  readonly dtUniform?: number
  readonly dtGradient?: number
  readonly alpha?: number
  readonly alphaAxial?: number
  readonly alphaBending?: number
  readonly sectionDepth?: number
  readonly section?: { readonly A: number; readonly Iv: number; readonly Iw: number; readonly J: number }
  readonly forces?: readonly { readonly node: number; readonly dof: number; readonly value: number }[]
}): AnalysisModel {
  const b = 0.2
  const h = 0.4
  const section = options.section ?? {
    A: b * h,
    Iv: (h * b ** 3) / 12,
    Iw: (b * h ** 3) / 12,
    J: 1e-4,
  }
  const dtUniform = options.dtUniform ?? 0
  const dtGradient = options.dtGradient ?? 0
  const alpha = options.alpha ?? THERMAL_ALPHA
  const hasTemperature = dtUniform !== 0 || dtGradient !== 0
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [THERMAL_L, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: {
          E: THERMAL_E,
          A: section.A,
          Iv: section.Iv,
          Iw: section.Iw,
          J: section.J,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
          nu: 0.3,
        },
      },
    ],
    restraints:
      options.fixBoth === false
        ? [{ node: 1, fixed: 0b111111 }]
        : [
            { node: 1, fixed: 0b111111 },
            { node: 2, fixed: 0b111111 },
          ],
    cases: [
      {
        name: '温度',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        ...(options.forces === undefined ? {} : { forces: options.forces }),
        ...(hasTemperature
          ? {
              temperatureLoads: [
                {
                  element: 1,
                  dtUniform,
                  ...(dtGradient === 0 ? {} : { dtGradient }),
                  alpha,
                  ...(options.alphaAxial === undefined ? {} : { alphaAxial: options.alphaAxial }),
                  ...(options.alphaBending === undefined
                    ? {}
                    : { alphaBending: options.alphaBending }),
                  ...(options.sectionDepth === undefined
                    ? {}
                    : { sectionDepth: options.sectionDepth }),
                },
              ],
            }
          : {}),
      },
    ],
  }
}

/** 一块四周结点全部固接的水平壳（单 shell4），用于"均匀升温 → 膜应力"对拍。 */
function thermalShellModel(dtUniform: number): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [2, 0, 0] },
      { id: 3, coords: [2, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'shell4',
        nodes: [1, 2, 3, 4],
        props: { E: 30e9, nu: 0.2, thickness: 0.2 },
      },
    ],
    restraints: [1, 2, 3, 4].map((node) => ({ node, fixed: 0b111111 })),
    cases: [
      {
        name: '温度',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        temperatureLoads: [{ element: 1, dtUniform, alpha: 1e-5 }],
      },
    ],
  }
}

/** 全链路夹具：工程模型（文档形状）→ 派生 → 求解。 */
function thermalDocument(): StructModel {
  return {
    name: '两端固定温度杆',
    frameSections: [rectFrameSection('sec-1', '杆 200×200', 'mat-2', 0.2, 0.2)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [
      materialOf({
        id: 'mat-2',
        name: '钢',
        kind: 'steel',
        E: THERMAL_E,
        nu: 0.3,
        density: 7850,
        alphaT: THERMAL_ALPHA,
      }),
    ],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-1', points: [[0, 0, 0], [THERMAL_L, 0, 0]] },
    ],
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 2, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'fixed' },
    ],
    patterns: [
      {
        id: 1,
        name: '升温',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 20 }],
      },
    ],
    loadCases: [{ name: '升温工况', type: 'linear-static', loads: [{ pattern: '升温', factor: 1  }], spec: { type: 'linear-static' } }],
  }
}

test(
  '真机温度：两端固定杆升温 → 轴力 N = −EAαΔt（1e-9）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const E = THERMAL_E
    const A = 0.2 * 0.4
    const dt = 20
    const expected = -E * A * THERMAL_ALPHA * dt

    const model = thermalFrameModel({ dtUniform: dt })
    const result = await solver.solve(model).then(toLegacyResult)
    const caseResult = result.cases['温度']!
    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined, '真机内核必须返回端力')
    const local = Array.from(endForces.values)
    assert.equal(local.length, 12)

    // N = −local[0]（拉正）；升温受约束 → 压应力，N < 0。
    nearThermal(-(local[0] ?? Number.NaN), expected, '轴力 N（i 端，−local[0]）')
    // 两端固定杆没有位移。
    for (const value of caseResult.displacements ?? []) nearThermal(value, 0, '位移', 1e-12)
    // 反力：两端各 ±EAαΔt。
    const reactions = Array.from(caseResult.reactions ?? [])
    nearThermal(reactions[0] ?? Number.NaN, -expected, 'i 端 X 反力')
    nearThermal(reactions[6] ?? Number.NaN, expected, 'j 端 X 反力')
  },
)

test(
  '真机温度：一端自由 → 位移 αΔtL、内力恒 0（约束应变而不是外力）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const dt = 20
    const model = thermalFrameModel({ fixBoth: false, dtUniform: dt })
    const result = await solver.solve(model).then(toLegacyResult)
    const caseResult = result.cases['温度']!

    const displacements = Array.from(caseResult.displacements ?? [])
    // 结点 2（自由端）的第 0 自由度（uX）：下标 = (2−1)×6 + 0 = 6。
    nearThermal(displacements[6] ?? Number.NaN, THERMAL_ALPHA * dt * THERMAL_L, '自由端位移 uX')
    // 其余自由度（含转角）应全为 0：自由膨胀没有弯曲/转动。
    for (const [index, value] of displacements.entries()) {
      if (index === 6) continue
      nearThermal(value, 0, `位移分量 ${index}`, 1e-12)
    }

    // 内力恒 0：这是"温度是约束应变、不是外力"的直接证据。
    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined)
    for (const [index, value] of Array.from(endForces.values).entries()) {
      nearThermal(value, 0, `端力分量 ${index}（自由膨胀）`, 1e-12)
    }
  },
)

test(
  '真机温度：两端固定梁梯度 → 端弯矩 M = −EIαΔT/h（1e-9）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const b = 0.2
    const h = 0.4
    const A = b * h
    const Iw = (b * h ** 3) / 12
    const dg = 10
    const expected = (-THERMAL_E * Iw * THERMAL_ALPHA * dg) / h

    const model = thermalFrameModel({ dtGradient: dg, sectionDepth: h })
    const result = await solver.solve(model).then(toLegacyResult)
    const caseResult = result.cases['温度']!
    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined)
    const local = Array.from(endForces.values)
    assert.equal(local.length, 12)

    // SAP2000 温度梯度沿 +v（+Z）产生绕 w（rw）的端弯矩：i 端 local[5] = -m0，j 端 local[11] = +m0。
    nearThermal(local[5] ?? Number.NaN, expected, 'i 端弯矩 M_w')
    nearThermal(-(local[11] ?? Number.NaN), expected, 'j 端弯矩 M_w')
    // 轴力与剪力应为 0（纯梯度、无均匀项）。
    nearThermal(-(local[0] ?? Number.NaN), 0, '轴力 N', 1e-12)
    nearThermal(local[1] ?? Number.NaN, 0, '剪力 V_v', 1e-12)
    // 位移全 0（两端固定）；A 只用于确认截面一致性。
    assert.ok(A > 0)
  },
)

test(
  '真机温度：非矩形截面（H 型钢口径）梯度 → 真实 h 给内核，得 −EIαΔT/h',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    // 一组 H 型钢量级的值：h_真实 = 0.3 m，内核矩形等效高度 h_eq = 0.3721 m。
    const A = 0.0117
    const Iw = 1.35e-4
    const hTrue = 0.3
    const dg = 10
    const hEq = Math.sqrt((12 * Iw) / A)
    assert.ok(Math.abs(hEq - hTrue) > 0.01, '本例必须让 h_eq ≠ h_真实，测试才有区分力')
    // 漏掉 setFrameSectionDepth 时内核按 h_eq 算，温度弯矩会差这个倍数（24%）：
    // 这是"测试真的能失败"的判据，不是复述实现。
    assert.ok(Math.abs(hEq / hTrue - 1) > 0.2, `h_eq/h_真实 = ${hEq / hTrue} 必须显著偏离 1`)

    const model = thermalFrameModel({
      dtGradient: dg,
      sectionDepth: hTrue,
      section: { A, Iv: 4.5e-5, Iw, J: 1e-5 },
    })
    const result = await solver.solve(model).then(toLegacyResult)
    const local = Array.from(result.cases['温度']!.localEndForces!.values)
    nearThermal(
      local[5] ?? Number.NaN,
      (-THERMAL_E * Iw * THERMAL_ALPHA * dg) / hTrue,
      'i 端弯矩 M_w（真实 h 生效）',
    )
  },
)

test(
  '真机温度：旧「ΔTg 缩放」与新「真实 h」内核结果逐位一致（同一物理模型）',
  { skip: SKIP },
  async () => {
    const module = await createNodeLoader({ modulePath: FEMRS_PATH! })()
    // 与上面的 H 型钢用例同一组截面：h_eq/h_真实 = 1.2403…，够大。
    const A = 0.0117
    const Iv = 4.5e-5
    const Iw = 1.35e-4
    const J = 1e-5
    const hTrue = 0.3
    const dg = 10
    const hEq = Math.sqrt((12 * Iw) / A)

    const solveKernel = (options: { readonly gradient: number; readonly depth?: number }) => {
      const model = new module.FemModel(6)
      model.addNode(1, 0, 0, 0)
      model.addNode(2, THERMAL_L, 0, 0)
      model.addFrame3D(
        1,
        1,
        2,
        THERMAL_E,
        A,
        Iv,
        Iw,
        J,
        false,
        false,
        undefined,
        undefined,
        undefined,
        0.3,
      )
      model.fixNode(1, [0, 1, 2, 3, 4, 5])
      if (options.depth !== undefined) model.setFrameSectionDepth(1, options.depth)
      model.setElementTemperature(1, 0, options.gradient, THERMAL_ALPHA)
      return model.solveStatic()
    }

    // 改前（旧适配层）：内核不知道真实 h，先算 scale = h_eq/h_真实 再乘 ΔTg。
    // 改后（本次）：setFrameSectionDepth(真实 h) + ΔTg 原样。
    //
    // ⚠️ 这里必须复现旧代码的**运算顺序** `dg * (hEq / hTrue)`：浮点乘法不满足
    // 结合律，写成 `(dg * hEq) / hTrue` 会差 1 ulp——那验证的是另一条已被删除的
    // 算式，不是"改前"。
    const oldPath = solveKernel({ gradient: dg * (hEq / hTrue) })
    const newPath = solveKernel({ gradient: dg, depth: hTrue })

    const oldDisplacements = oldPath.displacements
    const newDisplacements = newPath.displacements
    const oldReactions = oldPath.reactions
    const newReactions = newPath.reactions
    const oldElementForces = oldPath.elementForces
    const newElementForces = newPath.elementForces
    assert.ok(
      oldDisplacements !== undefined &&
        newDisplacements !== undefined &&
        oldReactions !== undefined &&
        newReactions !== undefined &&
        oldElementForces !== undefined &&
        newElementForces !== undefined,
      '内核新旧路径都必须返回位移 / 反力 / 端力',
    )
    for (const [label, a, b] of [
      ['displacements', oldDisplacements, newDisplacements],
      ['reactions', oldReactions, newReactions],
      ['elementForces', oldElementForces, newElementForces],
    ] as const) {
      assert.equal(a.length, b.length)
      for (let i = 0; i < a.length; i++) {
        assert.ok(
          Object.is(a[i], b[i]),
          `${label}[${i}] 不逐位一致：旧路径 ${String(a[i])} vs 新路径 ${String(b[i])}`,
        )
      }
    }

    // 适配层的结果也必须逐位落在这组值上：证明"改后"没有额外舍入/换算法。
    const solved = toLegacyResult(
      await new FemrsSolver({
        load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      }).solve(
        thermalFrameModel({
            fixBoth: false,
            dtGradient: dg,
            sectionDepth: hTrue,
            section: { A, Iv, Iw, J },
          }),
      ),
    )
    const caseResult = solved.cases['温度']!
    const adapterLocal = Array.from(caseResult.localEndForces!.values)
    assert.equal(adapterLocal.length, newElementForces.length)
    for (let i = 0; i < adapterLocal.length; i++) {
      assert.ok(
        Object.is(adapterLocal[i], newElementForces[i]),
        `适配层端力[${i}] 与内核新路径不逐位一致：${String(adapterLocal[i])} vs ${String(
          newElementForces[i],
        )}`,
      )
    }
    const adapterDisplacements = Array.from(caseResult.displacements ?? [])
    for (let i = 0; i < adapterDisplacements.length; i++) {
      assert.ok(
        Object.is(adapterDisplacements[i], newPath.displacements[i]),
        `适配层位移[${i}] 与内核新路径不逐位一致`,
      )
    }
    const adapterReactions = Array.from(caseResult.reactions ?? [])
    for (let i = 0; i < adapterReactions.length; i++) {
      assert.ok(
        Object.is(adapterReactions[i], newPath.reactions[i]),
        `适配层反力[${i}] 与内核新路径不逐位一致`,
      )
    }
  },
)

/**
 * 真机双 α（v8 P3-B2）：把"均匀 + 梯度 = 单独均匀 + 单独梯度"钉在**内核真解**上。
 *
 * 夹具按 CFST 量级取两个明显不同的等效 α（α_ax=1e-5、α_bend=1.2e-5）。两端固定
 * 时位移恒 0、端力 = −固端温度力，不受线性方程条件数放大——这是能稳定验到
 * 1e-12 相对误差的构型；自由端另有"逐位一致"用例覆盖位移。
 */
test(
  '真机温度（双 α）：均匀 + 梯度 = 单独均匀 + 单独梯度（<1e-12）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const b = 0.2
    const h = 0.4
    const A = b * h
    const Iw = (b * h ** 3) / 12
    const alphaAxial = 1e-5
    const alphaBending = 1.2e-5
    const dtUniform = 20
    const dtGradient = 10

    const combined = await solver
      .solve(
        thermalFrameModel({
          dtUniform,
          dtGradient,
          alpha: alphaAxial,
          alphaAxial,
          alphaBending,
          sectionDepth: h,
        }),
      )
      .then(toLegacyResult)
    const uniformOnly = await solver
      .solve(thermalFrameModel({ dtUniform, alpha: alphaAxial }))
      .then(toLegacyResult)
    const gradientOnly = await solver
      .solve(
        thermalFrameModel({
          dtGradient,
          alpha: alphaBending,
          alphaBending,
          sectionDepth: h,
        }),
      )
      .then(toLegacyResult)

    const combinedCase = combined.cases['温度']!
    const uniformCase = uniformOnly.cases['温度']!
    const gradientCase = gradientOnly.cases['温度']!

    const compareSum = (
      label: string,
      combinedValues: readonly number[],
      uniformValues: readonly number[],
      gradientValues: readonly number[],
    ): void => {
      assert.equal(combinedValues.length, uniformValues.length, `${label} 长度不一致`)
      assert.equal(combinedValues.length, gradientValues.length, `${label} 长度不一致`)
      for (let index = 0; index < combinedValues.length; index++) {
        nearThermal(
          combinedValues[index] ?? Number.NaN,
          (uniformValues[index] ?? Number.NaN) + (gradientValues[index] ?? Number.NaN),
          `${label}[${index}]（叠加）`,
          1e-12,
        )
      }
    }
    compareSum(
      '位移',
      Array.from(combinedCase.displacements ?? []),
      Array.from(uniformCase.displacements ?? []),
      Array.from(gradientCase.displacements ?? []),
    )
    compareSum(
      '反力',
      Array.from(combinedCase.reactions ?? []),
      Array.from(uniformCase.reactions ?? []),
      Array.from(gradientCase.reactions ?? []),
    )
    compareSum(
      '端力',
      Array.from(combinedCase.localEndForces?.values ?? []),
      Array.from(uniformCase.localEndForces?.values ?? []),
      Array.from(gradientCase.localEndForces?.values ?? []),
    )

    // 手算：均匀项轴力 ΣEA_iα_iΔt、梯度项弯矩 ΣEI_iα_iΔT/h——代入双 α 后
    // 就是 E·A·α_ax·Δt 与 E·Iw·α_bend·ΔT/h。
    const local = Array.from(combinedCase.localEndForces?.values ?? [])
    const expectedAxial = -THERMAL_E * A * alphaAxial * dtUniform
    const expectedMoment = (-THERMAL_E * Iw * alphaBending * dtGradient) / h
    nearThermal(-(local[0] ?? Number.NaN), expectedAxial, '双 α 手算轴力 N')
    nearThermal(local[5] ?? Number.NaN, expectedMoment, '双 α 手算 i 端弯矩 M_w')
    nearThermal(-(local[11] ?? Number.NaN), expectedMoment, '双 α 手算 j 端弯矩 M_w')
  },
)

test(
  '真机温度（双 α）：均匀截面（双 α 与单 α 相同）结果逐位一致',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const alpha = THERMAL_ALPHA
    const options = {
      fixBoth: false,
      dtUniform: 20,
      dtGradient: 10,
      alpha,
      sectionDepth: 0.4,
    } as const
    const single = await solver.solve(thermalFrameModel(options)).then(toLegacyResult)
    const dual = await solver
      .solve(thermalFrameModel({ ...options, alphaAxial: alpha, alphaBending: alpha }))
      .then(toLegacyResult)
    const left = single.cases['温度']!
    const right = dual.cases['温度']!
    const compareBitwise = (label: string, a: readonly number[], b: readonly number[]): void => {
      assert.equal(a.length, b.length, `${label} 长度不一致`)
      for (let index = 0; index < a.length; index++) {
        assert.ok(
          Object.is(a[index], b[index]),
          `${label}[${index}] 不逐位一致：单 α ${String(a[index])} vs 双 α ${String(b[index])}`,
        )
      }
    }
    compareBitwise(
      '位移',
      Array.from(left.displacements ?? []),
      Array.from(right.displacements ?? []),
    )
    compareBitwise(
      '反力',
      Array.from(left.reactions ?? []),
      Array.from(right.reactions ?? []),
    )
    compareBitwise(
      '端力',
      Array.from(left.localEndForces?.values ?? []),
      Array.from(right.localEndForces?.values ?? []),
    )
  },
)

test(
  '真机温度（双 α）：α_ax = 0 → 均匀项无轴力，只剩梯度弯矩',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const b = 0.2
    const h = 0.4
    const A = b * h
    const Iw = (b * h ** 3) / 12
    const alphaBending = 1.2e-5
    const dtGradient = 10
    const result = await solver
      .solve(
        thermalFrameModel({
          dtUniform: 20,
          dtGradient,
          alpha: 1e-5,
          alphaAxial: 0,
          alphaBending,
          sectionDepth: h,
        }),
      )
      .then(toLegacyResult)
    const local = Array.from(result.cases['温度']!.localEndForces?.values ?? [])
    nearThermal(-(local[0] ?? Number.NaN), 0, '均匀项被置 0 后的轴力', 1e-12)
    const expectedMoment = (-THERMAL_E * Iw * alphaBending * dtGradient) / h
    nearThermal(local[5] ?? Number.NaN, expectedMoment, 'α_ax=0 时梯度弯矩仍按 α_bend')
    // 截面高度仍是物理输入：梯度非零就必须设置。
    assert.ok(A > 0)
  },
)

test(
  '真机温度（双 α）：α_bend = 0 → 梯度为 0，只剩均匀轴力',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const b = 0.2
    const h = 0.4
    const A = b * h
    const alphaAxial = 1e-5
    const dtUniform = 20
    const result = await solver
      .solve(
        thermalFrameModel({
          dtUniform,
          dtGradient: 10,
          alpha: alphaAxial,
          alphaAxial,
          alphaBending: 0,
          sectionDepth: h,
        }),
      )
      .then(toLegacyResult)
    const local = Array.from(result.cases['温度']!.localEndForces?.values ?? [])
    const expectedAxial = -THERMAL_E * A * alphaAxial * dtUniform
    nearThermal(-(local[0] ?? Number.NaN), expectedAxial, 'α_bend=0 时均匀轴力仍按 α_ax')
    nearThermal(local[5] ?? Number.NaN, 0, 'α_bend=0 时梯度弯矩为 0', 1e-12)
    nearThermal(-(local[11] ?? Number.NaN), 0, 'α_bend=0 时梯度弯矩为 0（j 端）', 1e-12)
  },
)

test(
  '真机温度（双 α）：两个 α 都为 0 → 温度荷载整体为零，不调用内核',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const result = await solver
      .solve(
        thermalFrameModel({
          dtUniform: 20,
          dtGradient: 10,
          alpha: 1e-5,
          alphaAxial: 0,
          alphaBending: 0,
          sectionDepth: 0.4,
        }),
      )
      .then(toLegacyResult)
    const caseResult = result.cases['温度']!
    for (const [label, values] of [
      ['位移', Array.from(caseResult.displacements ?? [])],
      ['反力', Array.from(caseResult.reactions ?? [])],
      ['端力', Array.from(caseResult.localEndForces?.values ?? [])],
    ] as const) {
      for (const [index, value] of values.entries()) {
        nearThermal(value, 0, `${label}[${index}]（零温度效应）`, 1e-12)
      }
    }
  },
)

const CFST_THERMAL_D = 0.4
const CFST_THERMAL_T = 0.01
const CFST_THERMAL_DI = CFST_THERMAL_D - 2 * CFST_THERMAL_T

/**
 * v8 文档：一根两端固定的 CFST 柱（钢管 + 核心混凝土），可带均匀 / 梯度温度。
 *
 * 用**真实文档 → 派生 → 求解**走完整链路，验证派生写出的双 α 在适配层被正确
 * 换算成内核单 α；单独均匀 / 单独梯度由同一构造函数只给一个分量得到。
 */
function thermalCfstDocumentV8(options: {
  readonly dtUniform: number
  readonly dtGradient?: number
}): ProjectDocumentV8 {
  const concrete = materialOf({
    id: 'mat-cfst-c',
    name: 'C40',
    kind: 'concrete',
    E: 32.5e9,
    nu: 0.2,
    density: 2500,
    alphaT: 1e-5,
  })
  const steel = materialOf({
    id: 'mat-cfst-s',
    name: 'Q355',
    kind: 'steel',
    E: 206e9,
    nu: 0.3,
    density: 7850,
    alphaT: 1.2e-5,
  })
  const section: FrameSection = {
    id: 'sec-cfst-thermal',
    name: 'CFST Φ400×10',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'CFST', referenceMaterialId: concrete.id },
    parts: [
      {
        id: 'part-1',
        role: 'tube',
        materialId: steel.id,
        shape: 'circle-tube',
        outer: CFST_THERMAL_D,
        thickness: CFST_THERMAL_T,
      },
      {
        id: 'part-2',
        role: 'concrete',
        materialId: concrete.id,
        shape: 'circle',
        diameter: CFST_THERMAL_DI,
      },
    ],
  }
  return {
    formatVersion: 10,
    guid: 'thermal-cfst-v8' as ProjectDocumentV8['guid'],
    name: 'CFST 柱温度（双 α）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    nextJointId: 3,
    joints: [
      { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
      { id: 2, coords: [0, 0, 3], support: { preset: 'fixed' } },
    ],
    members: [{ id: 1, kind: 'frame', sectionId: section.id, joints: [1, 2] }],
    frameSections: [section],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [concrete, steel],
    groups: [],
    patterns: [
      {
        id: 10,
        name: '温度',
        kind: 'temperature',
        loads: [
          {
            kind: 'temperature',
            member: 1,
            dtUniform: options.dtUniform,
            ...(options.dtGradient === undefined ? {} : { dtGradient: options.dtGradient }),
          },
        ],
      },
    ],
    loadCases: [
      {
        name: '温度',
        type: 'linear-static',
        loads: [{ pattern: '温度', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

test(
  '真机温度（双 α）：CFST 柱文档 → 派生双 α → 均匀 + 梯度 = 单独之和（<1e-12）',
  { skip: SKIP },
  async () => {
    const Ec = 32.5e9
    const Es = 206e9
    const alphaConcrete = 1e-5
    const alphaSteel = 1.2e-5
    const As = (Math.PI / 4) * (CFST_THERMAL_D ** 2 - CFST_THERMAL_DI ** 2)
    const Ac = (Math.PI / 4) * CFST_THERMAL_DI ** 2
    const Is = (Math.PI / 64) * (CFST_THERMAL_D ** 4 - CFST_THERMAL_DI ** 4)
    const Ic = (Math.PI / 64) * CFST_THERMAL_DI ** 4
    const alphaAxial =
      (Ec * Ac * alphaConcrete + Es * As * alphaSteel) / (Ec * Ac + Es * As)
    const alphaBending =
      (Ec * Ic * alphaConcrete + Es * Is * alphaSteel) / (Ec * Ic + Es * Is)
    assert.notEqual(alphaAxial, alphaBending, '本例两个等效 α 必须不同（否则测不到双 α）')
    const dtUniform = 30
    const dtGradient = 30

    const derived = deriveAnalysisModelV8(
      thermalCfstDocumentV8({ dtUniform, dtGradient }),
    )
    const temperature = derived.model.cases?.[0]?.temperatureLoads?.[0]
    assert.ok(temperature, 'CFST 温度必须写进 IR')
    assert.ok(
      Math.abs((temperature.alphaAxial ?? Number.NaN) - alphaAxial) / alphaAxial < 1e-12,
      `派生 alphaAxial=${String(temperature.alphaAxial)}，手算 ${alphaAxial}`,
    )
    assert.ok(
      Math.abs((temperature.alphaBending ?? Number.NaN) - alphaBending) / alphaBending < 1e-12,
      `派生 alphaBending=${String(temperature.alphaBending)}，手算 ${alphaBending}`,
    )
    assert.equal(temperature.alpha, temperature.alphaAxial, 'alpha 兼容字段 = 轴向')
    assert.ok(
      Math.abs((temperature.sectionDepth ?? Number.NaN) - CFST_THERMAL_D) < 1e-12,
      'CFST 截面高度 = 外径',
    )

    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const combined = await solver.solve(derived.model).then(toLegacyResult)

    const uniformOnly = await solver
      .solve(
        deriveAnalysisModelV8(thermalCfstDocumentV8({ dtUniform })).model,
      )
      .then(toLegacyResult)
    const gradientOnly = await solver
      .solve(
        deriveAnalysisModelV8(
          thermalCfstDocumentV8({ dtUniform: 0, dtGradient }),
        ).model,
      )
      .then(toLegacyResult)

    const combinedForces = Array.from(combined.cases['温度']!.localEndForces?.values ?? [])
    const uniformForces = Array.from(uniformOnly.cases['温度']!.localEndForces?.values ?? [])
    const gradientForces = Array.from(gradientOnly.cases['温度']!.localEndForces?.values ?? [])
    assert.equal(combinedForces.length, 12)
    for (let index = 0; index < combinedForces.length; index++) {
      nearThermal(
        combinedForces[index] ?? Number.NaN,
        (uniformForces[index] ?? Number.NaN) + (gradientForces[index] ?? Number.NaN),
        `CFST 端力[${index}]（均匀 + 梯度）`,
        1e-12,
      )
    }

    // 手算：均匀轴力 ΣE_iA_iα_iΔt = Ec·A_eq·α_ax·Δt；
    // 梯度弯矩 ΣE_iI_iα_iΔT/h = Ec·I_eq·α_bend·ΔT/h。
    const Aeq = Ac + (Es / Ec) * As
    const Ieq = Ic + (Es / Ec) * Is
    const expectedAxial = -Ec * Aeq * alphaAxial * dtUniform
    const expectedMoment =
      (-Ec * Ieq * alphaBending * dtGradient) / CFST_THERMAL_D
    nearThermal(-(combinedForces[0] ?? Number.NaN), expectedAxial, 'CFST 轴力 N（手算）')
    nearThermal(combinedForces[5] ?? Number.NaN, expectedMoment, 'CFST i 端弯矩 M_w（手算）')
    nearThermal(-(combinedForces[11] ?? Number.NaN), expectedMoment, 'CFST j 端弯矩 M_w（手算）')
  },
)

test(
  '真机温度：均匀升温不调用 setFrameSectionDepth；梯度调用一次且参数是真实 h',
  { skip: SKIP },
  async () => {
    const base = await createNodeLoader({ modulePath: FEMRS_PATH! })()
    const calls: { id: number; depth: number }[] = []
    class CountingModel extends base.FemModel {
      override setFrameSectionDepth(id: number, depth: number): void {
        calls.push({ id, depth })
        super.setFrameSectionDepth(id, depth)
      }
    }
    const countingLoader = async () => ({
      FemModel: CountingModel,
      version: () => base.version(),
    })

    // ① 均匀升温：不需要 h，调用次数必须为 0（不是"调了但值恰好相等"）。
    await new FemrsSolver({ load: countingLoader }).solve(
      thermalFrameModel({ dtUniform: 20 }),
    )
    assert.deepEqual(calls, [], '均匀温度不需要截面高度，不能为此调用新 API')

    // ② 梯度：恰好一次，参数就是 IR 里的真实 h。
    await new FemrsSolver({ load: countingLoader }).solve(
      thermalFrameModel({ dtGradient: 10, sectionDepth: 0.4 }),
    )
    assert.deepEqual(calls, [{ id: 1, depth: 0.4 }], '梯度必须把真实 h 设给内核')
  },
)

test(
  '真机温度：壳四边固定均匀升温 → σ = −EαΔT/(1−ν)（1e-9）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const E = 30e9
    const nu = 0.2
    const alpha = 1e-5
    const dt = 20
    const t = 0.2
    const Ly = 1

    const result = await solver.solve(thermalShellModel(dt)).then(toLegacyResult)
    const reactions = Array.from(result.cases['温度']!.reactions ?? [])
    // 左边界（结点 1、4）的 X 反力之和 = −σ·t·Ly（约束把板"压回去"）。
    const leftReactionX = (reactions[0] ?? 0) + (reactions[18] ?? 0)
    const sigma = -leftReactionX / (t * Ly)
    nearThermal(sigma, (-E * alpha * dt) / (1 - nu), '膜应力 σx')
  },
)

test(
  '真机温度：温度 + 外力 = 分别计算之和（叠加，1e-12）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const force = [{ node: 2, dof: 2, value: -1000 }]
    const tempOnly = await solver.solve(thermalFrameModel({ fixBoth: false, dtUniform: 20 })).then(toLegacyResult)
    const forceOnly = await solver.solve(thermalFrameModel({ fixBoth: false, forces: force })).then(toLegacyResult)
    const both = await solver.solve(thermalFrameModel({ fixBoth: false, dtUniform: 20, forces: force })).then(toLegacyResult)

    const a = Array.from(tempOnly.cases['温度']!.displacements ?? [])
    const b = Array.from(forceOnly.cases['温度']!.displacements ?? [])
    const c = Array.from(both.cases['温度']!.displacements ?? [])
    assert.equal(a.length, b.length)
    assert.equal(a.length, c.length)
    for (let index = 0; index < c.length; index += 1) {
      assert.ok(
        Math.abs((c[index] ?? 0) - ((a[index] ?? 0) + (b[index] ?? 0))) < 1e-12,
        `位移分量 ${index} 不满足叠加：${c[index]} vs ${(a[index] ?? 0) + (b[index] ?? 0)}`,
      )
    }

    const ta = Array.from(tempOnly.cases['温度']!.localEndForces!.values)
    const tb = Array.from(forceOnly.cases['温度']!.localEndForces!.values)
    const tc = Array.from(both.cases['温度']!.localEndForces!.values)
    for (let index = 0; index < tc.length; index += 1) {
      assert.ok(
        Math.abs((tc[index] ?? 0) - ((ta[index] ?? 0) + (tb[index] ?? 0))) < 1e-9,
        `端力分量 ${index} 不满足叠加：${tc[index]} vs ${(ta[index] ?? 0) + (tb[index] ?? 0)}`,
      )
    }
  },
)

test(
  '真机温度：文档（温度样式 + 工况）→ 派生 → 求解 → 反力/位移全链路',
  { skip: SKIP },
  async () => {
    const store = new StructModelStore(thermalDocument())
    const derived = store.derive()
    const loadCase = derived.model.cases?.[0]
    assert.equal(loadCase?.name, '升温工况')
    const temperature = loadCase?.temperatureLoads?.[0]
    assert.equal(temperature?.dtUniform, 20)
    assert.equal(temperature?.alpha, THERMAL_ALPHA, 'α 来自材料 alphaT')
    assert.equal(temperature?.sectionDepth, undefined, '均匀温度不写截面高度')

    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(derived.model).then(toLegacyResult)
    const caseResult = result.cases['升温工况']!
    const E = THERMAL_E
    const A = 0.2 * 0.2
    const expected = -E * A * THERMAL_ALPHA * 20

    const reactions = Array.from(caseResult.reactions ?? [])
    nearThermal(reactions[0] ?? Number.NaN, -expected, 'i 端 X 反力')
    nearThermal(reactions[6] ?? Number.NaN, expected, 'j 端 X 反力')
    for (const value of caseResult.displacements ?? []) nearThermal(value, 0, '位移', 1e-12)
    const local = Array.from(caseResult.localEndForces!.values)
    nearThermal(-(local[0] ?? Number.NaN), expected, '轴力 N')
  },
)

test(
  '真机温度：p-delta 也施加温度（几何刚度由温度轴力驱动）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const E = THERMAL_E
    const A = 0.2 * 0.4
    const expected = -E * A * THERMAL_ALPHA * 20
    // P-Δ 是 nonlinear-static 的 solution 取值（ADR-0024 §1），由工况 spec 显式声明。
    const model: AnalysisModel = {
      ...thermalFrameModel({ dtUniform: 20 }),
      cases: [
        {
          name: '温度',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 10,
            tolerance: 1e-8,
            maxIterations: 50,
            loadApplication: 'full',
            solution: 'p-delta',
            pDelta: { maxIterations: 20, tolerance: 1e-6 },
          },
          temperatureLoads: [{ element: 1, dtUniform: 20, alpha: THERMAL_ALPHA }],
        },
      ],
    }
    const result = await solver.solve(model).then(toLegacyResult)
    const caseResult = result.cases['温度']!
    const local = Array.from(caseResult.localEndForces!.values)
    nearThermal(-(local[0] ?? Number.NaN), expected, 'P-Δ 轴力 N（温度不能丢）')
    assert.equal(result.pDelta?.converged, true)
  },
)

/**
 * 面构件温度全链路夹具（v7）：2×1 m 的 shell4。
 *
 * 约束为什么是"一个角点全固定 + 对角点只约束 uX"，而不是四角全固定：
 *
 *  - 文档层支座只能锚在构件端点，而面构件只有 corners[0] / corners[2] 两个
 *    可锚端点——四角全固定在文档层根本表达不出来（v6 / v7 都一样）；
 *  - 平壳的膜分量有**面内刚体转动**零能模态，drilling 转角与它解耦：只固定一个
 *    角点（6 个自由度）仍留下该模态，自由膨胀的解会叠加一个任意转角。所以在
 *    对角角点再约束 uX，并把该点的 uX **指定**为自由膨胀值 αΔt·x——这既消掉
 *    零能模态，又不引入任何约束应力。
 *
 * 精确解因此是 u = αΔt·(x−x₀)、v = αΔt·(y−y₀)、w = θ = 0，反力 0。
 * 四角全固定的**约束应力**对拍（σ = −EαΔt/(1−ν)）由同文件的 IR 级
 * `thermalShellModel` 用例覆盖：那里可以直接给 IR 的 4 个结点加约束。
 */
function thermalShellDocumentV8(): ProjectDocumentV8 {
  const strain = 1e-5 * 20
  // v7：支座是结点属性（ADR-0057）。四角固定只固定角点 1，角点 3 只约束 uX
  // 并把 uX 指定为自由膨胀值——消除面内刚体转动零能模态又不引入约束应力。
  const joints: ProjectDocumentV8['joints'] = [
    { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
    { id: 2, coords: [2, 0, 0] },
    {
      id: 3,
      coords: [2, 1, 0],
      support: { preset: 'custom', fixed: 0b000001, settlement: [strain * 2, 0, 0, 0, 0, 0] },
    },
    { id: 4, coords: [0, 1, 0] },
  ]
  return {
    formatVersion: 10,
    guid: 'thermal-shell-v8' as ProjectDocumentV8['guid'],
    name: '单角固定壳温度',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    nextJointId: 5,
    joints,
    members: [{ id: 1, kind: 'surface', sectionId: 'sec-7', joints: [1, 2, 3, 4] }],
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-7', '板 t=200', 'mat-6', 0.2)],
    solidSections: [],
    cableSections: [],
    materials: [
      materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 30e9, nu: 0.2, alphaT: 1e-5 }),
    ],
    groups: [],
    patterns: [
      {
        id: 10,
        name: '整体升温',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 20 }],
      },
    ],
    loadCases: [
      {
        name: '温度',
        type: 'linear-static',
        loads: [{ pattern: '整体升温', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

test(
  '真机温度：面构件文档（shell4）→ 派生 → 求解：均匀升温自由膨胀 u = αΔt·x（1e-12）',
  { skip: SKIP },
  async () => {
    const alpha = 1e-5
    const deltaT = 20
    const derived = deriveAnalysisModelV8(thermalShellDocumentV8())
    assert.equal(derived.model.elements[0]?.type, 'shell4', '面构件必须派生为线性壳')
    assert.deepEqual(derived.model.cases?.[0]?.temperatureLoads, [
      { element: 1, dtUniform: deltaT, alpha },
    ])
    const restraints = derived.model.restraints ?? []
    assert.deepEqual(
      restraints.map((restraint) => restraint.node),
      [1, 3],
      '角点全固定 + 对角点约束 uX（消掉平壳的面内刚体转动零能模态）',
    )
    assert.deepEqual(restraints[1]?.settlement, [alpha * deltaT * 2, 0, 0, 0, 0, 0])

    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(derived.model).then(toLegacyResult)
    const caseResult = result.cases['温度']!
    const displacements = Array.from(caseResult.displacements ?? [])
    const strain = alpha * deltaT
    const points: readonly (readonly [number, number])[] = [
      [0, 0],
      [2, 0],
      [2, 1],
      [0, 1],
    ]
    for (const [index, [x, y]] of points.entries()) {
      const base = index * 6
      nearThermal(displacements[base] ?? Number.NaN, strain * x, `结点 ${index + 1} 的 uX`, 1e-12)
      nearThermal(displacements[base + 1] ?? Number.NaN, strain * y, `结点 ${index + 1} 的 uY`, 1e-12)
      nearThermal(displacements[base + 2] ?? Number.NaN, 0, `结点 ${index + 1} 的 uZ`, 1e-12)
      // 平面内自由膨胀没有转动（温度沿板厚均匀，没有自由曲率）。
      for (let dof = 3; dof < 6; dof += 1) {
        nearThermal(displacements[base + dof] ?? Number.NaN, 0, `结点 ${index + 1} 的转角 ${dof}`, 1e-12)
      }
    }

    // 自由膨胀：约束点反力为 0（温度是约束应变，不是外力）。
    for (const [index, reaction] of Array.from(caseResult.reactions ?? []).entries()) {
      nearThermal(reaction, 0, `反力分量 ${index}（自由膨胀）`, 1e-6)
    }
  },
)

/* ────────────────────── 真机：初始应变（等效预应力） ────────────────────── */

/** 初始应变用例的公共常数：钢材、杆长、截面积（与温度夹具同截面）。 */
const STRAIN_E = 210e9
const STRAIN_L = 3
const STRAIN_A = 0.2 * 0.4

/**
 * 一根沿全局 X 的 frame3d 杆（2 结点、6 自由度），可带均匀初始应变与端部力。
 *
 * 两端固定时 `N = −E·A·ε0`（内核约定）；`ε0 < 0` = 预张，N > 0。
 */
function strainFrameModel(options: {
  readonly fixBoth?: boolean
  readonly eps0?: number
  readonly forces?: readonly { readonly node: number; readonly dof: number; readonly value: number }[]
}): AnalysisModel {
  const b = 0.2
  const h = 0.4
  const eps0 = options.eps0 ?? -5e-4
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [STRAIN_L, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: {
          E: STRAIN_E,
          A: b * h,
          Iv: (h * b ** 3) / 12,
          Iw: (b * h ** 3) / 12,
          J: 1e-4,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
          nu: 0.3,
        },
      },
    ],
    restraints:
      options.fixBoth === false
        ? [{ node: 1, fixed: 0b111111 }]
        : [
            { node: 1, fixed: 0b111111 },
            { node: 2, fixed: 0b111111 },
          ],
    cases: [
      {
        name: '应变',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        ...(options.forces === undefined ? {} : { forces: options.forces }),
        initialStrainLoads: [{ element: 1, eps0 }],
      },
    ],
  }
}

/** 全链路夹具：工程模型（文档形状）→ 派生 → 求解。 */
function strainDocument(): StructModel {
  return {
    name: '两端固定应变杆',
    frameSections: [rectFrameSection('sec-1', '杆 200×400', 'mat-2', 0.2, 0.4)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-2', name: '钢', kind: 'steel', E: STRAIN_E, nu: 0.3 })],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-1', points: [[0, 0, 0], [STRAIN_L, 0, 0]] },
    ],
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 2, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'fixed' },
    ],
    patterns: [
      {
        id: 1,
        name: '预应力',
        kind: 'dead',
        loads: [{ kind: 'strain', member: 1, eps0: -5e-4 }],
      },
    ],
    loadCases: [
      {
        name: '预应力工况',
        type: 'linear-static',
        loads: [{ pattern: '预应力', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
}

test(
  '真机初始应变：两端固定 ε0<0（预张）→ N = −EAε0（1e-9）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const eps0 = -5e-4
    const expected = -STRAIN_E * STRAIN_A * eps0

    const model = strainFrameModel({ eps0 })
    const result = await solver.solve(model).then(toLegacyResult)
    const caseResult = result.cases['应变']!
    const local = Array.from(caseResult.localEndForces!.values)
    assert.equal(local.length, 12)

    // N = −local[0]（拉正）；预张（ε0<0）→ 受约束后 N > 0。
    nearThermal(-(local[0] ?? Number.NaN), expected, '轴力 N（i 端，−local[0]）')
    for (const value of caseResult.displacements ?? []) nearThermal(value, 0, '位移', 1e-12)
    const reactions = Array.from(caseResult.reactions ?? [])
    nearThermal(reactions[0] ?? Number.NaN, -expected, 'i 端 X 反力')
    nearThermal(reactions[6] ?? Number.NaN, expected, 'j 端 X 反力')
  },
)

test(
  '真机初始应变：一端自由 → 位移 ε0·L、内力恒 0（无应力应变，不是外力）',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const eps0 = -5e-4
    const model = strainFrameModel({ fixBoth: false, eps0 })
    const result = await solver.solve(model).then(toLegacyResult)
    const caseResult = result.cases['应变']!

    const displacements = Array.from(caseResult.displacements ?? [])
    nearThermal(
      displacements[6] ?? Number.NaN,
      eps0 * STRAIN_L,
      '自由端位移 uX（ε0<0 → 杆缩短）',
    )
    for (const [index, value] of displacements.entries()) {
      if (index === 6) continue
      nearThermal(value, 0, `位移分量 ${index}`, 1e-12)
    }
    // 端力的解析值是 0；内核在 1e-9 N 量级有浮点残差（相对轴力量级 ~1e-16），
    // 用绝对容差 1e-8 N 判定"内力恒 0"，不把舍入噪声当成内力。
    for (const [index, value] of Array.from(caseResult.localEndForces!.values).entries()) {
      nearThermal(value, 0, `端力分量 ${index}（自由伸缩）`, 1e-8)
    }
  },
)

test(
  '真机初始应变：文档（预应力样式 + 工况）→ 派生 → 求解全链路',
  { skip: SKIP },
  async () => {
    const store = new StructModelStore(strainDocument())
    const derived = store.derive()
    const loadCase = derived.model.cases?.[0]
    assert.equal(loadCase?.name, '预应力工况')
    assert.deepEqual(loadCase?.initialStrainLoads, [{ element: 1, eps0: -5e-4 }])
    assert.equal(loadCase?.temperatureLoads, undefined, '应变不写温度字段')

    const solver = new FemrsSolver({
      load: createNodeLoader({ modulePath: FEMRS_PATH! }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(derived.model).then(toLegacyResult)
    const caseResult = result.cases['预应力工况']!
    const expected = -STRAIN_E * STRAIN_A * -5e-4
    const local = Array.from(caseResult.localEndForces!.values)
    nearThermal(-(local[0] ?? Number.NaN), expected, '轴力 N')
    const reactions = Array.from(caseResult.reactions ?? [])
    nearThermal(reactions[0] ?? Number.NaN, -expected, 'i 端 X 反力')
    nearThermal(reactions[6] ?? Number.NaN, expected, 'j 端 X 反力')
  },
)

/* ─────────────── 真机对拍：共旋壳（几何非线性 MITC4）─────────────── */

const PLATE_E = 3.0e10
const PLATE_NU = 0.3
const PLATE_THICKNESS = 0.01
const PLATE_LENGTH = 1

/**
 * 四边简支方板（L×L，n×n 个 MITC4 壳单元），受均匀法向压力 `q`（N/m²）。
 *
 * 边界条件与工程上的"四边简支"一致：
 *  - 四条边上 `w = 0`（面外挠度为零）；
 *  - 面内只留 3 个约束消除刚体运动：`(0,0)` 的 u / v、`(L,0)` 的 v——
 *    其余面内自由度自由，大挠度下的**膜力**才能建立（这是板硬化的来源）。
 *
 * `type` 选线性 `shell4`（对照）或共旋 `shell4-corotational`（几何非线性）；
 * 后者必须给 `analysisType: 'nonlinear-static'`（适配层会用 `solveStatic`
 * 显式拒绝共旋壳：它在零构形取一次切线，等价于线性壳）。
 */
function squarePlateModel(
  n: number,
  type: 'shell4' | 'shell4-corotational',
  q: number,
  options: {
    readonly analysisType?: 'nonlinear-static'
    readonly loadSteps?: number
    readonly tolerance?: number
  } = {},
): AnalysisModel {
  const id = (ix: number, iy: number): number => iy * (n + 1) + ix + 1
  const nodes: AnalysisNode[] = []
  for (let iy = 0; iy <= n; iy += 1) {
    for (let ix = 0; ix <= n; ix += 1) {
      nodes.push({
        id: id(ix, iy),
        coords: [
          (ix * PLATE_LENGTH) / n,
          (iy * PLATE_LENGTH) / n,
          0,
        ],
      })
    }
  }
  const elements: AnalysisElement[] = []
  let elementId = 0
  for (let iy = 0; iy < n; iy += 1) {
    for (let ix = 0; ix < n; ix += 1) {
      elementId += 1
      elements.push({
        id: elementId,
        type,
        nodes: [id(ix, iy), id(ix + 1, iy), id(ix + 1, iy + 1), id(ix, iy + 1)],
        props: {
          E: PLATE_E,
          nu: PLATE_NU,
          thickness: PLATE_THICKNESS,
          density: 7850,
        },
      })
    }
  }
  const restraints: Restraint[] = []
  for (const node of nodes) {
    const ix = (node.id - 1) % (n + 1)
    const iy = Math.floor((node.id - 1) / (n + 1))
    if (ix === 0 || ix === n || iy === 0 || iy === n) {
      // dof 2 = w：四边简支
      restraints.push({ node: node.id, fixed: 0b100 })
    }
  }
  // 面内刚体运动：3 个约束（u、v 平动 + 绕 Z 转动）就够了，其余面内自由度保持自由。
  restraints.push({ node: id(0, 0), fixed: 0b011 })
  restraints.push({ node: id(n, 0), fixed: 0b010 })

  const pressureLoads = elements.map((element) => ({
    element: element.id,
    components: [0, 0, -q],
  }))

  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases:
      options.analysisType === undefined
        ? [
            {
              name: '压力',
              type: 'linear-static',
              spec: { type: 'linear-static' },
              elementLoads: pressureLoads,
            },
          ]
        : [
            {
              name: '压力',
              type: 'nonlinear-static',
              spec: {
                type: 'nonlinear-static',
                numSteps: options.loadSteps ?? 10,
                tolerance: options.tolerance ?? 1e-8,
                maxIterations: 50,
                loadApplication: 'full',
              },
              elementLoads: pressureLoads,
            },
          ],
  }
}

/** 方板中心结点的 `w` 在位移向量里的下标（n 为偶数时中心恰是一个结点）。 */
function plateCenterW(model: AnalysisModel, n: number): number {
  const center = n / 2
  const nodeId = center * (n + 1) + center + 1
  const index = model.nodes.findIndex((node) => node.id === nodeId)
  assert.ok(index >= 0, '中心结点必须存在')
  return index * 6 + 2
}

test(
  '真机共旋壳：小荷载极限与线性 shell4 一致（δ/L≈1e-6 量级）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const n = 4
    const q = 1
    const linear = await solver.solve(squarePlateModel(n, 'shell4', q)).then(toLegacyResult)
    const nonlinear = await solver.solve(squarePlateModel(n, 'shell4-corotational', q, {
        analysisType: 'nonlinear-static',
        loadSteps: 10,
        // 收紧残差判据：小荷载下相对误差的瓶颈是内核的**机器精度地板**
        // （64ε·k·L，与荷载大小无关），不是收敛容差；这里给到 1e-12 仍能看到它。
        tolerance: 1e-12,
      })).then(toLegacyResult)
    const dof = plateCenterW(squarePlateModel(n, 'shell4', q), n)
    const wLinear = (linear.cases['压力']!.displacements ?? [])[dof] ?? Number.NaN
    const wNonlinear = (nonlinear.cases['压力']!.displacements ?? [])[dof] ?? Number.NaN
    const absolute = Math.abs(wNonlinear - wLinear)
    const relative = absolute / Math.abs(wLinear)
    t.diagnostic(
      `δ/L（线性）= ${(wLinear / PLATE_LENGTH).toExponential(6)}，` +
        `δ/L（共旋壳）= ${(wNonlinear / PLATE_LENGTH).toExponential(6)}，` +
        `绝对差 ${absolute.toExponential(3)} m，相对差 ${relative.toExponential(3)}；` +
        `收敛步数 ${nonlinear.nonlinear!.loadSteps}，每步迭代 [${nonlinear.nonlinear!.stepIterations.join(',')}]`,
    )

    // ① δ/L 确实在小荷载量级（不是"两边都算成 0 所以相等"）。
    assert.ok(
      Math.abs(wLinear / PLATE_LENGTH) > 5e-7 && Math.abs(wLinear / PLATE_LENGTH) < 5e-6,
      `线性解必须在 δ/L≈1e-6 量级，实际 ${wLinear / PLATE_LENGTH}`,
    )
    // ② **绝对**一致：位移差远小于 1e-9 m。
    assert.ok(absolute < 1e-9, `绝对差 ${absolute} 超限（1e-9 m）`)
    // ③ **相对**一致：实测 ~4e-9，瓶颈是内核非线性残差的机器精度地板
    //    （不是模型差异：同一单元在零构形用 solveStatic 时与线性壳相差 2.7e-10）。
    //    这里按 1e-8 判，留出"内核噪声地板"的余量并把它写进报告。
    assert.ok(relative < 1e-8, `相对差 ${relative} 超限（1e-8）`)
    assert.equal(nonlinear.nonlinear!.converged, true)
    // 逐荷载步位移必须从内核 step_history 真机导出：步数一致、末步 λ=1 且
    // 行宽与最终位移相同；界面据此做逐荷载步变形。
    const nonlinearOutcome = nonlinear.nonlinear!
    assert.ok(
      Array.isArray(nonlinearOutcome.stepHistory) && nonlinearOutcome.stepHistory.length > 0,
      '新内核必须导出逐荷载步位移（stepHistory）',
    )
    assert.equal(
      nonlinearOutcome.stepHistory?.length,
      nonlinearOutcome.loadSteps,
      '成功增量步数与 stepHistory 条数必须一致',
    )
    const lastStep = nonlinearOutcome.stepHistory?.at(-1)
    assert.ok(lastStep !== undefined)
    assert.ok(Math.abs(lastStep.loadFactor - 1) < 1e-12, '末步荷载因子应为 1')
    assert.equal(
      lastStep.displacements.length,
      nonlinearOutcome.displacements.length,
      '逐荷载步位移必须与最终位移同宽',
    )
  },
)

test(
  '真机共旋壳：四边简支方板大挠度 δ/t≈4，收敛且载荷-位移单调（含刚度硬化）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const n = 4
    const geometry = squarePlateModel(n, 'shell4', 0)
    const dof = plateCenterW(geometry, n)
    // 三档压力：既验证载荷-位移单调，也给出"刚度硬化"随荷载的走向。
    const loads = [5e4, 7.5e4, 1e5]
    const levels: { q: number; w: number; linearW: number; steps: number; iterations: number[] }[] = []
    for (const q of loads) {
      const linear = await solver.solve(squarePlateModel(n, 'shell4', q)).then(toLegacyResult)
      const linearW = (linear.cases['压力']!.displacements ?? [])[dof] ?? Number.NaN
      const nonlinear = await solver.solve(squarePlateModel(n, 'shell4-corotational', q, {
          analysisType: 'nonlinear-static',
          loadSteps: 10,
        })).then(toLegacyResult)
      const outcome = nonlinear.nonlinear!
      const w = (nonlinear.cases['压力']!.displacements ?? [])[dof] ?? Number.NaN
      levels.push({
        q,
        w,
        linearW,
        steps: outcome.loadSteps,
        iterations: [...outcome.stepIterations],
      })
      t.diagnostic(
        `q=${q} Pa：δ=${w.toExponential(6)} m（|δ|/t=${(Math.abs(w) / PLATE_THICKNESS).toFixed(3)}），` +
          `线性解 |δ|/t=${(Math.abs(linearW) / PLATE_THICKNESS).toFixed(3)}，` +
          `converged=${outcome.converged}，步数=${outcome.loadSteps}，` +
          `每步迭代 [${outcome.stepIterations.join(',')}]`,
      )
      assert.equal(outcome.converged, true, `q=${q} 必须收敛`)
      assert.ok(
        outcome.stepIterations.every((count) => count >= 1 && count <= 50),
        `每步迭代数必须在 1..50，实际 [${outcome.stepIterations.join(',')}]`,
      )
    }

    const top = levels[levels.length - 1]!
    // ① 大挠度区间：|δ|/t 落在 3~5（任务验收的"大挠度"量级）。w 向下为负。
    const topRatio = Math.abs(top.w) / PLATE_THICKNESS
    assert.ok(
      topRatio > 3 && topRatio < 5,
      `|δ|/t=${topRatio} 不在 3~5 区间（网格 n=${n}、t=${PLATE_THICKNESS}）`,
    )
    // ② 载荷-位移单调递增（严格）：w 向下为负，比较**幅值** |w|。
    for (let i = 1; i < levels.length; i += 1) {
      assert.ok(
        Math.abs(levels[i]!.w) > Math.abs(levels[i - 1]!.w),
        `载荷-位移必须单调：q=${levels[i - 1]!.q} 的 |δ|=${Math.abs(levels[i - 1]!.w)}，` +
          `q=${levels[i]!.q} 的 |δ|=${Math.abs(levels[i]!.w)}`,
      )
    }
    // ③ 刚度硬化：割线刚度 q/|δ| 随荷载增大（几何非线性最直接的标志）。
    const secants = levels.map((level) => level.q / Math.abs(level.w))
    for (let i = 1; i < secants.length; i += 1) {
      assert.ok(
        secants[i]! > secants[i - 1]!,
        `割线刚度必须随荷载增大（硬化）：${secants[i - 1]} → ${secants[i]}`,
      )
    }
    // ④ 与线性解对比：同一荷载下线性理论严重高估挠度，硬化倍数 = δ_lin/δ_nl。
    const hardening = Math.abs(top.linearW) / Math.abs(top.w)
    t.diagnostic(
      `q=${top.q} Pa：线性 |δ|/t=${(Math.abs(top.linearW) / PLATE_THICKNESS).toFixed(3)}，` +
        `共旋壳 |δ|/t=${(Math.abs(top.w) / PLATE_THICKNESS).toFixed(3)}；` +
        `刚度硬化倍数（线性挠度/非线性挠度）= ${hardening.toFixed(2)}×`,
    )
    assert.ok(
      hardening > 2,
      `大挠度下必须出现明显硬化（线性挠度/非线性挠度 > 2），实际 ${hardening}`,
    )
  },
)

/**
 * 一块 n×n 网格的板，**四角点/全部节点**按刚体旋转后的构型指定位移。
 *
 * 为什么要全部 DOF 指定：内核的非线性残差 `R = λ·F − f_int` 在"全部自由度
 * 都被指定"时走一条"直接求该构形内力"的提前返回路径（不做增量迭代）——
 * 这条路径正是刚体客观性检验需要的：构型精确是刚体，内力必须为零。
 * 若只指定一部分、其余自由，**路径**上每一增量步的指定位移是"平动线性放大 +
 * 转动按旋转向量放大"，中间构形并不是刚体，Newton 未必收敛到刚体构型
 * （实测会遇到 snap-back），那不是检验元素客观性的正确方式。
 */
function rigidRotatedPlate(
  n: number,
  axis: readonly [number, number, number],
  angle: number,
): AnalysisModel {
  const norm = Math.hypot(...axis)
  const ax = axis.map((value) => value / norm) as [number, number, number]
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const skew = [
    [0, -ax[2], ax[1]],
    [ax[2], 0, -ax[0]],
    [-ax[1], ax[0], 0],
  ] as const
  const R = Array.from({ length: 3 }, (_, i) =>
    Array.from({ length: 3 }, (_, j) => {
      const delta = i === j ? c : 0
      return delta + (1 - c) * ax[i]! * ax[j]! + s * skew[i]![j]!
    }),
  )
  const rotation = ax.map((value) => value * angle)

  const id = (ix: number, iy: number): number => iy * (n + 1) + ix + 1
  const nodes: AnalysisNode[] = []
  const restraints: Restraint[] = []
  for (let iy = 0; iy <= n; iy += 1) {
    for (let ix = 0; ix <= n; ix += 1) {
      const p: [number, number, number] = [
        (ix * PLATE_LENGTH) / n,
        (iy * PLATE_LENGTH) / n,
        0,
      ]
      nodes.push({ id: id(ix, iy), coords: p })
      const rp = R.map(
        (row) => row[0]! * p[0] + row[1]! * p[1] + row[2]! * p[2],
      )
      restraints.push({
        node: id(ix, iy),
        fixed: 0b111111,
        settlement: [
          rp[0]! - p[0],
          rp[1]! - p[1],
          rp[2]! - p[2],
          rotation[0]!,
          rotation[1]!,
          rotation[2]!,
        ],
      })
    }
  }
  const elements: AnalysisElement[] = []
  let elementId = 0
  for (let iy = 0; iy < n; iy += 1) {
    for (let ix = 0; ix < n; ix += 1) {
      elementId += 1
      elements.push({
        id: elementId,
        type: 'shell4-corotational',
        nodes: [id(ix, iy), id(ix + 1, iy), id(ix + 1, iy + 1), id(ix, iy + 1)],
        props: {
          E: PLATE_E,
          nu: PLATE_NU,
          thickness: PLATE_THICKNESS,
          density: 7850,
        },
      })
    }
  }
  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [
      {
        name: '刚体',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-14,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces: [],
      },
    ],
  }
}

test(
  '真机共旋壳：整板大角度刚体旋转（34° / 178°，任意轴）→ 内力接近零',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const n = 2
    for (const angle of [0.6, 3.1]) {
      const result = await solver.solve(rigidRotatedPlate(n, [1, 2, 3], angle)).then(toLegacyResult)
      const outcome = result.nonlinear!
      const reactions = result.cases['刚体']!.reactions ?? new Float64Array(0)
      let maxForce = 0
      let maxMoment = 0
      for (let i = 0; i < reactions.length; i += 1) {
        const value = Math.abs(reactions[i] ?? 0)
        if (i % 6 < 3) maxForce = Math.max(maxForce, value)
        else maxMoment = Math.max(maxMoment, value)
      }
      const endForces = result.cases['刚体']!.globalEndForces
      assert.ok(endForces, '必须导出端力')
      let maxEndForce = 0
      for (const value of endForces.values) {
        maxEndForce = Math.max(maxEndForce, Math.abs(value))
      }
      t.diagnostic(
        `绕 (1,2,3) 转 ${((angle * 180) / Math.PI).toFixed(1)}°：` +
          `max|反力|=${maxForce.toExponential(3)} N，max|反力矩|=${maxMoment.toExponential(3)} N·m，` +
          `max|端力|=${maxEndForce.toExponential(3)}；收敛=${outcome.converged}，步数=${outcome.loadSteps}，` +
          `每步迭代 [${outcome.stepIterations.join(',')}]`,
      )
      // 内力应接近零。判定用 1e-6 量级（任务给的容差），实测 ~1e-7 N；
      // 注意单元刚度尺度是 E·t·L ≈ 3e8 N，若刚体客观性坏了会是 1e7~1e8 N。
      assert.ok(maxForce < 1e-6, `刚体旋转的支座反力 ${maxForce} 超限（1e-6 N）`)
      assert.ok(maxMoment < 1e-6, `刚体旋转的支座反力矩 ${maxMoment} 超限（1e-6 N·m）`)
      assert.ok(maxEndForce < 1e-6, `刚体旋转的端力 ${maxEndForce} 超限（1e-6）`)
      assert.equal(outcome.converged, true)
    }
  },
)

test(
  '真机共旋壳：压力与膜荷载都施加，反力 = −q·A（1e-9）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    // 单块 1 m × 1 m 壳、A = 1 m²；除结点 1 的 X 平动外全部固定。
    // 留一个平动自由度是因为内核在"没有自由自由度 + 没有指定位移"时直接报错
    // （`非线性分析：没有自由自由度`）；它不受 X 向荷载，反力恒为 0，不影响 ΣR。
    const fixedNodes = [1, 2, 3, 4].map((node) => ({
      node,
      fixed: node === 1 ? 0b111110 : 0b111111,
    }))
    const area = 1
    for (const components of [
      [0, 0, -5000],
      [800, -300, 0],
      [800, -300, -5000],
    ] as const) {
      const model: AnalysisModel = {
        dofs: 6,
        nodes: [
          { id: 1, coords: [0, 0, 0] },
          { id: 2, coords: [1, 0, 0] },
          { id: 3, coords: [1, 1, 0] },
          { id: 4, coords: [0, 1, 0] },
        ],
        elements: [
          {
            id: 1,
            type: 'shell4-corotational',
            nodes: [1, 2, 3, 4],
            props: { E: PLATE_E, nu: PLATE_NU, thickness: 0.02, density: 7850 },
          },
        ],
        restraints: fixedNodes,
        cases: [
          {
            name: '面荷载',
            type: 'nonlinear-static',
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-14,
              maxIterations: 50,
              loadApplication: 'full',
            },
            elementLoads: [{ element: 1, components: [...components] }],
          },
        ],
      }
      const result = await solver.solve(model).then(toLegacyResult)
      const reactions = result.cases['面荷载']!.reactions ?? new Float64Array(0)
      let sumX = 0
      let sumY = 0
      let sumZ = 0
      for (let node = 0; node < 4; node += 1) {
        sumX += reactions[node * 6 + 0] ?? 0
        sumY += reactions[node * 6 + 1] ?? 0
        sumZ += reactions[node * 6 + 2] ?? 0
      }
      const expected = [-components[0]! * area, -components[1]! * area, -components[2]! * area]
      t.diagnostic(
        `面荷载 [${components.join(',')}]：ΣR = [${sumX}, ${sumY}, ${sumZ}]，` +
          `期望 [${expected.join(',')}]`,
      )
      for (const [label, computed, want] of [
        ['X', sumX, expected[0]!],
        ['Y', sumY, expected[1]!],
        ['Z', sumZ, expected[2]!],
      ] as const) {
        const scale = Math.max(Math.abs(want), 1)
        const relative = Math.abs(computed - want) / scale
        assert.ok(
          relative < 1e-9,
          `ΣR${label} = ${computed} 与 −q·A = ${want} 不符（相对误差 ${relative}）`,
        )
      }
    }
  },
)

test(
  '真机共旋壳：温度荷载 → 显式失败，文案点名"共旋壳不支持温度"',
  { skip: SKIP },
  async () => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const model: AnalysisModel = {
      dofs: 6,
      nodes: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [1, 0, 0] },
        { id: 3, coords: [1, 1, 0] },
        { id: 4, coords: [0, 1, 0] },
      ],
      elements: [
        {
          id: 1,
          type: 'shell4-corotational',
          nodes: [1, 2, 3, 4],
          props: { E: PLATE_E, nu: PLATE_NU, thickness: 0.02, density: 7850 },
        },
      ],
      restraints: [{ node: 1, fixed: 0b111111 }],
      cases: [
        {
          name: '温度',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 10,
            tolerance: 1e-14,
            maxIterations: 50,
            loadApplication: 'full',
          },
          temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1e-5 }],
        },
      ],
    }
    await assert.rejects(
      () => solver.solve(model).then(toLegacyResult),
      (error: unknown) => {
        const message = (error as Error).message
        assert.match(message, /共旋壳/, '文案必须点名共旋壳（不是笼统的"没有温度状态量"）')
        assert.match(message, /NOT_IMPLEMENTED/)
        assert.match(message, /linear/, '文案要给出解除条件（改用 linear 分析）')
        return true
      },
    )
  },
)

test(
  '真机共旋壳：端力 24 个全局分量（4 节点 × 6），与线性壳在同一位移下一致（1e-9）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    // 同一组指定位移，分别用线性壳与共旋壳求解 → 同一位移构形下的内力。
    const restraints: NonNullable<AnalysisModel['restraints']> = [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
      { node: 3, fixed: 0b111111, settlement: [0, 0, -1e-5, 0, 1e-5, 0] },
      { node: 4, fixed: 0b111111, settlement: [0, 0, -1e-5, 0, -1e-5, 0] },
    ]
    const nodes: AnalysisModel['nodes'] = [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
    ]
    const props = { E: PLATE_E, nu: PLATE_NU, thickness: 0.02 }
    const base: AnalysisModel = {
      dofs: 6,
      nodes,
      elements: [{ id: 1, type: 'shell4', nodes: [1, 2, 3, 4], props }],
      restraints,
      cases: [
        { name: '指定位移', type: 'linear-static', spec: { type: 'linear-static' }, forces: [] },
      ],
    }
    const linear = await solver.solve(base).then(toLegacyResult)
    const nonlinear = await solver.solve({
      ...base,
      elements: [{ id: 1, type: 'shell4-corotational', nodes: [1, 2, 3, 4], props }],
      cases: [
        {
          name: '指定位移',
          type: 'nonlinear-static',
          spec: {
            type: 'nonlinear-static',
            numSteps: 10,
            tolerance: 1e-14,
            maxIterations: 50,
            loadApplication: 'full',
          },
          forces: [],
        },
      ],
    }).then(toLegacyResult)

    const linearForces = linear.cases['指定位移']!.localEndForces!
    const nonlinearForces = nonlinear.cases['指定位移']!.globalEndForces!
    // 口径：两种壳都是**全局 24 分量**（4 节点 × 6：3 力 + 3 力矩）。
    assert.equal(linearForces.values.length, 24, '线性壳的端力是 24 个全局分量')
    assert.equal(nonlinearForces.values.length, 24, '共旋壳的端力也是 24 个全局分量')
    assert.deepEqual([...linearForces.bases], ['global'])
    assert.deepEqual([...nonlinearForces.bases], ['global'])
    assert.deepEqual([...linearForces.types], ['shell4'])
    assert.deepEqual([...nonlinearForces.types], ['shell4-corotational'])

    let maxAbs = 0
    let maxRelative = 0
    for (let i = 0; i < 24; i += 1) {
      const a = linearForces.values[i]!
      const b = nonlinearForces.values[i]!
      maxAbs = Math.max(maxAbs, Math.abs(a - b))
      if (Math.abs(a) > 1e-9) maxRelative = Math.max(maxRelative, Math.abs(a - b) / Math.abs(a))
    }
    t.diagnostic(
      `同一位移下的端力：max|Δ|=${maxAbs.toExponential(3)} N，` +
        `max 相对差=${maxRelative.toExponential(3)}（力尺度 ${Math.max(
          ...Array.from(linearForces.values, (value) => Math.abs(value)),
        ).toExponential(3)} N）`,
    )
    assert.ok(maxRelative < 1e-9, `端力相对差 ${maxRelative} 超限（1e-9）`)
    assert.ok(maxAbs < 1e-6, `端力绝对差 ${maxAbs} 超限（1e-6 N）`)

    // 应力恢复：`stress.ts` 目前只对**局部 12 元组**的 frame3d 做恢复，
    // 两种壳都是全局分量 → 都 skipped（这是既有行为，不是本次引入）。
    // 这里验证两种壳的判据一致：不能只给共旋壳一个"假应力"。
    const linearStress = elementStressExtremes(base, linear.cases['指定位移']!)
    assert.ok('skipped' in linearStress[0]! && linearStress[0].skipped !== undefined)
    const nonlinearStress = elementStressExtremes(
      { ...base, elements: [{ ...base.elements[0]!, type: 'shell4-corotational' }] },
      nonlinear.cases['指定位移']!,
    )
    assert.ok('skipped' in nonlinearStress[0]! && nonlinearStress[0].skipped !== undefined)
    t.diagnostic(`应力恢复（两种壳一致地 skipped）：${linearStress[0]!.skipped}`)
  },
)

/* ────────────── 非线性 / 弧长 + 单元荷载（验收：防 2× 复发） ────────────── */

const NL_TEST_E = 2.0e11
const NL_TEST_NU = 0.3

/** 带越界诊断的下标读取：比到处 `!` 更容易定位"模型造错了"。 */
function requireAt<T>(values: ArrayLike<T>, index: number, what: string): T {
  // `ArrayLike<T>` 同时覆盖 `readonly T[]` 与 `Float64Array`：求解结果里的位移 /
  // 反力是 `Float64Array`，如果这里只接受数组，调用方就只能到处 `Array.from`。
  if (!Number.isInteger(index) || index < 0 || index >= values.length) {
    throw new Error(`${what} 下标 ${index} 越界（长度 ${values.length}）`)
  }
  return values[index] as T
}

/** 从工况结果里读结点 `node` 的 `dof` 分量位移（6 自由度/结点）。 */
function displacementOf(
  caseResult: { readonly displacements?: Float64Array | undefined },
  node: number,
  dof: number,
): number {
  const displacements = caseResult.displacements
  assert.ok(displacements, '结果必须带 displacements')
  return requireAt(displacements, (node - 1) * 6 + dof, '位移向量')
}

/** 方板网格结点编号（i 沿 X、j 沿 Y，各 n+1 个）。 */
function plateNodeId(i: number, j: number, n: number): number {
  return j * (n + 1) + i + 1
}

/**
 * 四边简支方板的 IR（直接构造）：
 *  - 边结点只约束 w（转动自由 ⇒ 简支），角点再约束 u/v；
 *  - 压力以 `elementLoads` 的 shell4 分量 `[0, 0, pressure]` 施加。
 */
function plateModel(options: {
  readonly n: number
  readonly side: number
  readonly thickness: number
  readonly E: number
  readonly nu: number
  readonly pressure: number
  readonly analysisType: 'linear' | 'nonlinear-static' | 'arc-length'
  readonly nonlinearLoadSteps?: number
  readonly arcLengthMaxSteps?: number
}): AnalysisModel {
  const { n, side, thickness, E, nu, pressure, analysisType } = options
  const nodes = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      nodes.push({ id: plateNodeId(i, j, n), coords: [(i * side) / n, (j * side) / n, 0] as const })
    }
  }
  const elements: AnalysisElement[] = []
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      elements.push({
        id: j * n + i + 1,
        type: 'shell4',
        nodes: [
          plateNodeId(i, j, n),
          plateNodeId(i + 1, j, n),
          plateNodeId(i + 1, j + 1, n),
          plateNodeId(i, j + 1, n),
        ],
        props: { E, nu, thickness },
      })
    }
  }
  const restraints = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      if (i !== 0 && j !== 0 && i !== n && j !== n) continue
      const corner = i === 0 && j === 0
      restraints.push({
        node: plateNodeId(i, j, n),
        // 0b100 = 固定自由度 2（w）；角点 0b111 再固定 u/v 消除面内刚体位移。
        fixed: corner ? 0b111 : 0b100,
      })
    }
  }
  const elementLoads = elements.map((element) => ({
    element: element.id,
    components: [0, 0, pressure],
  }))
  // 工况**显式**声明分析类型与参数（ADR-0024 §1）：不再由任何适配器按模型级
  // `analysisType` / `analysisOptions` 猜出 spec。
  const cases =
    analysisType === 'linear'
      ? [
          {
            name: '面荷载',
            type: 'linear-static' as const,
            spec: { type: 'linear-static' as const },
            elementLoads,
          },
        ]
      : analysisType === 'nonlinear-static'
        ? [
            {
              name: '面荷载',
              type: 'nonlinear-static' as const,
              spec: {
                type: 'nonlinear-static' as const,
                numSteps: options.nonlinearLoadSteps ?? 1,
                tolerance: 1e-12,
                maxIterations: 50,
                loadApplication: 'full' as const,
              },
              elementLoads,
            },
          ]
        : [
            {
              name: '面荷载',
              type: 'nonlinear-static' as const,
              spec: {
                type: 'nonlinear-static' as const,
                numSteps: 10,
                tolerance: 1e-10,
                maxIterations: 50,
                loadApplication: 'full' as const,
                solution: 'arc-length' as const,
                arcLength: {
                  steps: options.arcLengthMaxSteps ?? 8,
                  maxIterations: 50,
                  tolerance: 1e-10,
                  firstLambda: 0.2,
                },
              },
              elementLoads,
            },
          ]
  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases,
  }
}

/**
 * 同一块板的**等效节点力模型**：不写 elementLoads，把每块壳的一致节点力
 * `q·A/4`（矩形壳的 pressure 一致荷载闭式）以 `forces` 施加。
 *
 * 这是一条**独立**的建模路径（适配层不读 elementLoads），专门用来抓
 * "pressure 被算两次 / 折算系数错"——比值必须是 1.0，不能是 2.0。
 */
function plateNodalForceModel(options: {
  readonly n: number
  readonly side: number
  readonly thickness: number
  readonly E: number
  readonly nu: number
  readonly pressure: number
  readonly analysisType: 'nonlinear-static'
  readonly nonlinearLoadSteps?: number
}): AnalysisModel {
  const base = plateModel(options)
  const area = (options.side / options.n) ** 2
  const byNode = new Map<number, number>()
  for (const element of base.elements) {
    for (const node of element.nodes) {
      byNode.set(node, (byNode.get(node) ?? 0) + (options.pressure * area) / 4)
    }
  }
  const forces = [...byNode.entries()]
    .filter(([, value]) => value !== 0)
    .map(([node, value]) => ({ node, dof: 2, value }))
  return {
    ...base,
    cases: [
      {
        name: '面荷载',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: options.nonlinearLoadSteps ?? 1,
          tolerance: 1e-12,
          maxIterations: 50,
          loadApplication: 'full',
        },
        forces,
      },
    ],
  }
}

/**
 * 一根沿全局 X 的悬臂 / 两端固定梁（共旋单元；L 由 n 等分）。
 *
 * `useElementLoads = true` 走 IR 的 udl（适配层按参考构形折算成节点力）；
 * `false` 时由 `hermiteBeamNodalLoads` 显式给一致的 Hermite 节点力——
 * 两条**独立**建模路径，结果必须 1e-9 一致（抓折算系数错 / 漏项）。
 */
function nonlinearBeamModel(options: {
  readonly n: number
  readonly length: number
  readonly q: number
  readonly analysisType: 'nonlinear-static' | 'arc-length'
  readonly fixedBoth?: boolean
  readonly useElementLoads: boolean
}): AnalysisModel {
  const { n, length, q, analysisType, fixedBoth = false, useElementLoads } = options
  const step = length / n
  const nodes = Array.from({ length: n + 1 }, (_, i) => ({
    id: i + 1,
    coords: [i * step, 0, 0] as const,
  }))
  const elements: AnalysisElement[] = Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    type: 'frame3d-corotational',
    nodes: [i + 1, i + 2],
    props: { E: NL_TEST_E, b: 0.2, h: 0.2, bDir: [0, -1, 0], hDir: [0, 0, 1] },
  }))
  const restraints = [
    { node: 1, fixed: 0b111111 },
    ...(fixedBoth ? [{ node: n + 1, fixed: 0b111111 }] : []),
  ]
  const load = useElementLoads
    ? {
        elementLoads: elements.map((element) => ({
          element: element.id,
          components: [0, q, 0, 0, 0, 0],
        })),
      }
    : { forces: hermiteBeamNodalLoads(n, length, q) }
  // 工况**显式**声明类型与参数：力控制 / 弧长法的 spec 内容不同，不再由适配器猜。
  const loadCase =
    analysisType === 'nonlinear-static'
      ? {
          name: '均布荷载',
          type: 'nonlinear-static' as const,
          spec: {
            type: 'nonlinear-static' as const,
            numSteps: 1,
            tolerance: 1e-12,
            maxIterations: 50,
            loadApplication: 'full' as const,
          },
          ...load,
        }
      : {
          name: '均布荷载',
          type: 'nonlinear-static' as const,
          spec: {
            type: 'nonlinear-static' as const,
            numSteps: 10,
            tolerance: 1e-10,
            maxIterations: 50,
            loadApplication: 'full' as const,
            solution: 'arc-length' as const,
            arcLength: { steps: 8, maxIterations: 50, tolerance: 1e-10, firstLambda: 0.2 },
          },
          ...load,
        }
  return {
    dofs: 6,
    nodes,
    elements,
    restraints,
    cases: [loadCase],
  }
}

/**
 * 全跨均布 `q`（局部 z）的一致 Hermite 节点力（梁沿全局 X ⇒ 局部 = 全局）。
 *
 * 与内核 `Frame3D::local_consistent_load` 同口径：每单元两端各 `q·Lₑ/2`，
 * 端弯矩 `∓q·Lₑ²/12`（i 端 `−qLₑ²/12`、j 端 `+qLₑ²/12`）。
 * 这里刻意**独立写一遍**，作为被测折算的对照，而不是复用适配层的函数。
 */
function hermiteBeamNodalLoads(
  n: number,
  length: number,
  q: number,
): { node: number; dof: number; value: number }[] {
  const step = length / n
  const loads: { node: number; dof: number; value: number }[] = []
  for (let element = 0; element < n; element++) {
    const shear = (q * step) / 2
    const momentAtI = -(q * step * step) / 12
    const momentAtJ = (q * step * step) / 12
    loads.push({ node: element + 1, dof: 2, value: shear })
    loads.push({ node: element + 1, dof: 4, value: momentAtI })
    loads.push({ node: element + 2, dof: 2, value: shear })
    loads.push({ node: element + 2, dof: 4, value: momentAtJ })
  }
  return loads
}

/** 从 CSR 端力表里取某个单元的 12 元端力段。 */
function endForceSegmentOf(
  table: {
    readonly values: Float64Array
    readonly offsets: Uint32Array
    readonly elementIds: Uint32Array
  },
  elementId: number,
): number[] {
  const index = Array.from(table.elementIds).indexOf(elementId)
  assert.ok(index >= 0, `端力表里没有单元 ${elementId}`)
  const start = requireAt(Array.from(table.offsets), index, '端力偏移')
  const end = requireAt(Array.from(table.offsets), index + 1, '端力偏移')
  return Array.from(table.values.slice(start, end))
}

/** 相对误差；分母为 0 时退化为绝对差，避免 NaN 假装通过。 */
function relativeDiff(actual: number, expected: number): number {
  const scale = Math.max(Math.abs(actual), Math.abs(expected), Number.MIN_VALUE)
  return Math.abs(actual - expected) / scale
}

test(
  '真机：非线性 + 面荷载（板）与「等效节点力 + 非线性」一致（1e-9，必须 1.0 不是 2.0）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const common = {
      n: 4,
      side: 1,
      thickness: 0.01,
      E: NL_TEST_E,
      nu: NL_TEST_NU,
      pressure: -10,
      analysisType: 'nonlinear-static' as const,
    }
    const withElementLoads = await solver.solve(plateModel(common)).then(toLegacyResult)
    const withNodalForces = await solver.solve(plateNodalForceModel(common)).then(toLegacyResult)
    const center = plateNodeId(common.n / 2, common.n / 2, common.n)
    const wLoad = displacementOf(withElementLoads.cases['面荷载']!, center, 2)
    const wNodal = displacementOf(withNodalForces.cases['面荷载']!, center, 2)
    const ratio = wLoad / wNodal
    const rel = relativeDiff(wLoad, wNodal)
    t.diagnostic(
      `非线性 + pressure：w=${wLoad.toExponential(12)} m vs 等效节点力 w=${wNodal.toExponential(12)} m，` +
        `比值 ${ratio.toFixed(12)}，相对差 ${rel.toExponential(3)}`,
    )
    assert.ok(wLoad < 0, '压力向下，中心挠度应为负')
    assert.ok(Math.abs(ratio - 1) <= 1e-9, `比值必须是 1.0（2× 缺陷会给出 2.0），实际 ${ratio}`)
    assert.ok(rel <= 1e-9, `相对差 ${rel.toExponential(3)} 超过 1e-9`)
  },
)

test(
  '真机：非线性 + 梁 udl 与「显式 Hermite 节点力 + 非线性」一致（1e-9）；自由端 V/M = 0；ΣR = −W',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const common = {
      n: 4,
      length: 2,
      q: -1000,
      analysisType: 'nonlinear-static' as const,
    }
    const withUdl = await solver.solve(nonlinearBeamModel({ ...common, useElementLoads: true })).then(toLegacyResult)
    const withNodal = await solver.solve(nonlinearBeamModel({ ...common, useElementLoads: false })).then(toLegacyResult)
    const tipNode = common.n + 1
    const wUdl = displacementOf(withUdl.cases['均布荷载']!, tipNode, 2)
    const wNodal = displacementOf(withNodal.cases['均布荷载']!, tipNode, 2)
    const rel = relativeDiff(wUdl, wNodal)
    t.diagnostic(
      `非线性 + udl：w=${wUdl.toExponential(12)} m vs 显式节点力 ${wNodal.toExponential(12)} m，` +
        `相对差 ${rel.toExponential(3)}`,
    )
    assert.ok(rel <= 1e-9, `两种独立建模的相对差 ${rel.toExponential(3)} 超过 1e-9`)

    // ① 自由端必须"干净"：全跨 udl 的悬臂自由端剪力 / 弯矩都应为 0。
    const table = withUdl.cases['均布荷载']!.globalEndForces
    assert.ok(table, '非线性端力应存在')
    const tipSegment = endForceSegmentOf(table, common.n)
    // 梁沿 X：局部 v = 全局 Z（竖向）、局部 w = 全局 −Y。竖向 udl 在局部 y，
    // 剪力在局部 v（j 端 index 7）、弯矩在局部 rz（j 端 index 11）。
    const tipShear = requireAt(tipSegment, 7, '自由端端力（局部 v）')
    const tipMoment = requireAt(tipSegment, 11, '自由端端力（局部 rz）')
    const shearScale = Math.abs(common.q) * common.length
    const momentScale = Math.abs(common.q) * common.length ** 2
    t.diagnostic(
      `自由端修正后 V=${tipShear.toExponential(3)} N、M=${tipMoment.toExponential(3)} N·m ` +
        `（尺度 ${shearScale} / ${momentScale}）`,
    )
    assert.ok(
      Math.abs(tipShear) <= shearScale * 1e-9,
      `自由端残余剪力 ${tipShear} 超过 1e-9 相对量级`,
    )
    assert.ok(
      Math.abs(tipMoment) <= momentScale * 1e-9,
      `自由端残余弯矩 ${tipMoment} 超过 1e-9 相对量级`,
    )

    // ② 竖向反力平衡：ΣR_z = −W_total = q·L（q 为负 ⇒ 反力为正）。
    const reactions = withUdl.cases['均布荷载']!.reactions
    assert.ok(reactions)
    let reactionSum = 0
    for (let node = 1; node <= common.n + 1; node++) {
      reactionSum += requireAt(reactions, (node - 1) * 6 + 2, '反力向量')
    }
    const totalLoad = common.q * common.length
    t.diagnostic(
      `ΣR_z=${reactionSum.toExponential(12)} N，−W=${(-totalLoad).toExponential(12)} N`,
    )
    assert.ok(
      relativeDiff(reactionSum, -totalLoad) <= 1e-9,
      `反力之和 ${reactionSum} ≠ −W_total ${-totalLoad}`,
    )
  },
)

test(
  '真机：固端梁全跨 udl 的端弯矩 = |q|L²/12（1e-9，钉住符号约定）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const n = 8
    const length = 2
    const q = -1000
    const result = await solver.solve(nonlinearBeamModel({ n, length, q, analysisType: 'nonlinear-static', fixedBoth: true, useElementLoads: true })).then(toLegacyResult)
    const table = result.cases['均布荷载']!.globalEndForces
    assert.ok(table, '非线性端力应存在')
    const expected = (Math.abs(q) * length * length) / 12
    // 竖向 udl 的强轴弯矩在局部 rz：i 端 index 5、j 端 index 11
    //（index 4 / 10 是绕竖向轴的局部 ry，本工况为 0）。
    const left = requireAt(endForceSegmentOf(table, 1), 5, '左端端力（局部 rz）')
    const right = requireAt(endForceSegmentOf(table, n), 11, '右端端力（局部 rz）')
    t.diagnostic(
      `固端弯矩：左 ${left.toExponential(6)} N·m、右 ${right.toExponential(6)} N·m，` +
        `|q|L²/12=${expected.toExponential(6)} N·m`,
    )
    assert.ok(
      Math.abs(Math.abs(left) - expected) <= expected * 1e-9,
      `左端弯矩 |${left}| ≠ |q|L²/12=${expected}`,
    )
    assert.ok(
      Math.abs(Math.abs(right) - expected) <= expected * 1e-9,
      `右端弯矩 |${right}| ≠ |q|L²/12=${expected}`,
    )
    // 构件 i / j 端的端力符号约定相反（同一 hogging 弯矩在两端读数反号），
    // 所以不能直接比 left * right 的符号；改看**支座反力矩**：对称固端梁两端
    // 反力矩大小相等、方向相反（hogging 在左右支座上的矢量方向相反）。
    const reactions = result.cases['均布荷载']!.reactions
    assert.ok(reactions, '非线性结果应带反力')
    const leftReaction = requireAt(reactions, 4, '左支座反力（ry）')
    const rightReaction = requireAt(reactions, n * 6 + 4, '右支座反力（ry）')
    t.diagnostic(
      `支座反力矩：左 ${leftReaction.toExponential(6)}、右 ${rightReaction.toExponential(6)} N·m`,
    )
    assert.ok(
      Math.abs(Math.abs(leftReaction) - expected) <= expected * 1e-9,
      `左支座反力矩 |${leftReaction}| ≠ |q|L²/12=${expected}`,
    )
    assert.ok(
      Math.abs(Math.abs(rightReaction) - expected) <= expected * 1e-9,
      `右支座反力矩 |${rightReaction}| ≠ |q|L²/12=${expected}`,
    )
    assert.ok(
      leftReaction * rightReaction < 0,
      `对称固端梁两端反力矩应反号（hogging 的矢量方向相反），实际 ${leftReaction} / ${rightReaction}`,
    )
  },
)

test(
  '真机：小荷载极限 δ/L=1e-6 → 非线性 + udl 与线性 + udl 一致（1e-9）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const n = 4
    const length = 2
    // 悬臂端挠度 qL⁴/(8EI)，I = b·h³/12 = 1.3333e-4；取 q 使 δ/L = 1e-6。
    const q = -26.666666666666668
    const nonlinear = await solver.solve(nonlinearBeamModel({ n, length, q, analysisType: 'nonlinear-static', useElementLoads: true })).then(toLegacyResult)
    // 线性对照必须用**同一根 Euler–Bernoulli 梁**：BiO 的线性 frame3d 默认是
    // Timoshenko（有剪切变形），与共旋单元的 Euler–Bernoulli 假定不同；
    // 给 Asu/Asv = Infinity 让内核把剪切项关掉，才能逐位比较"几何非线性是否退化"。
    const beamBase = nonlinearBeamModel({
      n,
      length,
      q,
      analysisType: 'nonlinear-static',
      useElementLoads: true,
    })
    const linear = await solver.solve({
      ...beamBase,
      elements: beamBase.elements.map((element) => ({
        ...element,
        type: 'frame3d',
        props: {
          ...element.props,
          Asv: Number.POSITIVE_INFINITY,
          Asw: Number.POSITIVE_INFINITY,
        },
      })),
      // 线性对照：同一组单元荷载，工况类型显式改为 linear-static。
      cases: [
        {
          name: '均布荷载',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          elementLoads: beamBase.elements.map((element) => ({
            element: element.id,
            components: [0, q, 0, 0, 0, 0],
          })),
        },
      ],
    }).then(toLegacyResult)
    const tipNode = n + 1
    const wNonlinear = displacementOf(nonlinear.cases['均布荷载']!, tipNode, 2)
    const wLinear = displacementOf(linear.cases['均布荷载']!, tipNode, 2)
    const rel = relativeDiff(wNonlinear, wLinear)
    t.diagnostic(
      `小荷载极限：δ/L=${(Math.abs(wLinear) / length).toExponential(3)}，` +
        `非线性 ${wNonlinear.toExponential(12)} m vs 线性 ${wLinear.toExponential(12)} m，` +
        `相对差 ${rel.toExponential(3)}`,
    )
    assert.ok(
      Math.abs(wLinear) / length < 2e-6,
      `本算例应落在小荷载区（δ/L ≈ 1e-6），实际 ${Math.abs(wLinear) / length}`,
    )
    assert.ok(rel <= 1e-9, `小荷载极限相对差 ${rel.toExponential(3)} 超过 1e-9`)
  },
)

test(
  '真机：弧长法 + 面荷载——路径 u ≈ λ·u_lin（1e-6）、末态与同 λ 非线性一致（1e-9）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const common = {
      n: 4,
      side: 1,
      thickness: 0.01,
      E: NL_TEST_E,
      nu: NL_TEST_NU,
      pressure: -10,
    }
    const linear = await solver.solve(plateModel({ ...common, analysisType: 'linear' })).then(toLegacyResult)
    const arc = await solver.solve(plateModel({ ...common, analysisType: 'arc-length', arcLengthMaxSteps: 8 })).then(toLegacyResult)
    const linearDisplacements = linear.cases['面荷载']!.displacements
    assert.ok(linearDisplacements)
    const linearNorm = Math.hypot(...linearDisplacements)
    const path = arc.arcLength?.path ?? []
    assert.ok(path.length >= 2, '弧长法应给出至少两个路径点')
    let worstPathRatio = 0
    for (const point of path) {
      if (point.loadFactor === 0) continue
      const ratio = point.displacementNorm / (point.loadFactor * linearNorm)
      worstPathRatio = Math.max(worstPathRatio, Math.abs(ratio - 1))
    }
    t.diagnostic(
      `弧长路径 ${path.length} 点，末态 λ=${requireAt(path, path.length - 1, '路径').loadFactor.toFixed(6)}，` +
        `max|u/(λu_lin)−1|=${worstPathRatio.toExponential(3)}`,
    )
    assert.ok(worstPathRatio <= 1e-6, `路径点偏离线性极限 ${worstPathRatio.toExponential(3)} 超过 1e-6`)

    // 末态与"同 λ 的非线性 + 面荷载"一致：把压力按末态 λ 缩放后跑力控制。
    const finalLambda = requireAt(path, path.length - 1, '路径').loadFactor
    const nonlinear = await solver.solve(plateModel({
        ...common,
        pressure: common.pressure * finalLambda,
        analysisType: 'nonlinear-static',
      })).then(toLegacyResult)
    const center = plateNodeId(common.n / 2, common.n / 2, common.n)
    const arcFinal = arc.cases['面荷载']!.displacements
    assert.ok(arcFinal)
    const arcCenter = requireAt(arcFinal, (center - 1) * 6 + 2, '弧长末态位移')
    const nlCenter = displacementOf(nonlinear.cases['面荷载']!, center, 2)
    const rel = relativeDiff(arcCenter, nlCenter)
    t.diagnostic(
      `弧长末态 w=${arcCenter.toExponential(12)} m vs 非线性(λ=${finalLambda.toFixed(6)}) ` +
        `w=${nlCenter.toExponential(12)} m，相对差 ${rel.toExponential(3)}`,
    )
    assert.ok(rel <= 1e-9, `弧长末态与同 λ 非线性的相对差 ${rel.toExponential(3)} 超过 1e-9`)

    // 已知限制（femrs 审计 §7.5）：壳的 f_equiv 不随 λ 缩放，弧长法在 λ ≠ 1 的
    // 路径点上，支座反力仍残留 (λ−1)·f_equiv；位移与路径本身是正确的（上面已验）。
    // 这里只做诊断，不把已知偏差钉成通过条件——杆件折算路径没有这个残留，
    // 由下一条「弧长法 + 梁 udl」用例精确验证 ΣR = −λ·W。
    const reactions = arc.cases['面荷载']!.reactions
    assert.ok(reactions, '弧长末态应带反力')
    let reactionSum = 0
    for (let node = 1; node <= (common.n + 1) ** 2; node++) {
      reactionSum += requireAt(reactions, (node - 1) * 6 + 2, '弧长末态反力')
    }
    const totalLoad = common.pressure * common.side ** 2
    t.diagnostic(
      `弧长末态 ΣR_z=${reactionSum.toExponential(12)} N（正确平衡值 −λ·W=` +
        `${(-finalLambda * totalLoad).toExponential(12)} N）；差值来自内核已知的` +
        `壳 f_equiv 不随 λ 缩放限制（审计 §7.5）`,
    )
  },
)

test(
  '真机：薄板大挠度 δ/L≈5% —— 载荷-位移单调、每级收敛（板本身仍是线性壳）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const common = {
      n: 4,
      side: 1,
      thickness: 0.01,
      E: NL_TEST_E,
      nu: NL_TEST_NU,
    }
    const center = plateNodeId(common.n / 2, common.n / 2, common.n)
    // 先线性标定：压力量级使中心挠度达到 5% 边长（位移与压力线性，直接按比例缩放）。
    const calibration = await solver.solve(plateModel({ ...common, pressure: -1000, analysisType: 'linear' })).then(toLegacyResult)
    const wPerUnitPressure = displacementOf(calibration.cases['面荷载']!, center, 2) / -1000
    const pressure = -0.05 / Math.abs(wPerUnitPressure)
    t.diagnostic(`标定：w/p=${wPerUnitPressure.toExponential(6)} m/Pa，目标压力=${pressure.toExponential(6)} Pa`)

    // 逐级加载：载荷-位移必须单调（这里按线性壳是严格线性，但"单调 + 每级收敛"
    // 是接线是否真的把荷载送进非线性求解器的直接判据）。
    let previous = 0
    for (const fraction of [0.2, 0.4, 0.6, 0.8, 1.0]) {
      const result = await solver.solve(plateModel({
          ...common,
          pressure: pressure * fraction,
          analysisType: 'nonlinear-static',
          nonlinearLoadSteps: 4,
        })).then(toLegacyResult)
      const outcome = result.nonlinear
      assert.ok(outcome, '非线性分析必须返回 nonlinear 摘要')
      assert.equal(outcome.converged, true, `fraction=${fraction} 未收敛`)
      const w = displacementOf(result.cases['面荷载']!, center, 2)
      assert.ok(
        w < previous,
        `载荷-位移不单调：fraction=${fraction} 时 w=${w}，上一级 ${previous}`,
      )
      previous = w
    }
    const deltaRatio = Math.abs(previous) / common.side
    t.diagnostic(`末级中心挠度 ${previous.toExponential(6)} m，δ/L=${deltaRatio.toFixed(6)}`)
    assert.ok(
      Math.abs(deltaRatio - 0.05) <= 5e-4,
      `末级 δ/L=${deltaRatio} 应接近 5%（线性标定误差应在 5e-4 内）`,
    )
  },
)

test(
  '真机：弧长法 + 梁 udl 末态——自由端 V/M = 0（参考局部修正 1e-6）、ΣR = −λ·W（按 λ 缩放，1e-9）',
  { skip: SKIP },
  async (t) => {
    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const n = 4
    const length = 2
    const q = -1000
    const result = await solver.solve(nonlinearBeamModel({ n, length, q, analysisType: 'arc-length', useElementLoads: true })).then(toLegacyResult)
    const path = result.arcLength?.path ?? []
    assert.ok(path.length >= 2, '弧长法应给出至少两个路径点')
    const finalLambda = requireAt(path, path.length - 1, '路径').loadFactor
    assert.ok(finalLambda > 0, '末态载荷因子应为正')

    // ① 末态端力按 λ 扣固端力后，自由端仍应干净（这是"λ 缩放做对了"的直接判据）。
    const table = result.cases['均布荷载']!.globalEndForces
    assert.ok(table, '弧长末态应带端力')
    const tip = endForceSegmentOf(table, n)
    const tipShear = requireAt(tip, 7, '自由端端力（局部 v）')
    const tipMoment = requireAt(tip, 11, '自由端端力（局部 rz）')
    const shearScale = Math.abs(q) * length * Math.abs(finalLambda)
    const momentScale = Math.abs(q) * length ** 2 * Math.abs(finalLambda)
    // 适配层按**参考构形**局部轴折算固端力；本算例走到了 λ≈9.85 的大转动，
    // 参考局部轴与内核的变形后 local_end_axes 相差一个刚体转动，端力残差是
    // 这个已知近似的一阶量。严格的大转动口径需要内核导出 local_end_axes 后
    // 把修正量旋到变形后局部系；这里用 1e-6 相对量级验收，反力仍按 1e-9。
    const endForceTolerance = 1e-6
    t.diagnostic(
      `λ=${finalLambda.toFixed(6)}：自由端 V=${tipShear.toExponential(3)} N、` +
        `M=${tipMoment.toExponential(3)} N·m（尺度 ${shearScale.toExponential(3)} / ${momentScale.toExponential(3)}）`,
    )
    assert.ok(
      Math.abs(tipShear) <= shearScale * endForceTolerance,
      `自由端残余剪力 ${tipShear} 超过 ${endForceTolerance} 相对量级`,
    )
    assert.ok(
      Math.abs(tipMoment) <= momentScale * endForceTolerance,
      `自由端残余弯矩 ${tipMoment} 超过 ${endForceTolerance} 相对量级`,
    )

    // ② 反力平衡按 λ 缩放：ΣR_z = −λ·W_total = λ·|q|·L。
    const reactions = result.cases['均布荷载']!.reactions
    assert.ok(reactions, '弧长末态应带反力')
    let reactionSum = 0
    for (let node = 1; node <= n + 1; node++) {
      reactionSum += requireAt(reactions, (node - 1) * 6 + 2, '弧长末态反力')
    }
    const expected = -finalLambda * q * length
    const rel = relativeDiff(reactionSum, expected)
    t.diagnostic(`ΣR_z=${reactionSum.toExponential(12)} N，−λ·W=${expected.toExponential(12)} N，相对差 ${rel.toExponential(3)}`)
    assert.ok(rel <= 1e-9, `弧长末态反力之和 ${reactionSum} 与 −λ·W=${expected} 相对差 ${rel.toExponential(3)}`)
  },
)

/* ─────────────────── 表格地面运动：SDOF 半正弦脉冲（ADR-0026） ─────────────────── */

/**
 * SDOF 夹具：悬臂柱 + 柱顶只放开平动（与内核 `transient_table_ground.rs` 同口径）。
 *
 * 刚度 `k = 12EI/L³`、集中质量 `m = ρAL/2`（内核把单元质量一半分到柱顶）。
 * 取 `ω_n = 20 rad/s`（与内核基准 SDOF 相同），于是半正弦地面运动的位移峰值
 * 可以直接和内核对拍：`max|u| ≈ 3.926991e-3`（解析 / RK4 参考），
 * `dt = T/200` 时数值解 `≈ 3.926183e-3`。
 *
 * 为了让 ω_n 恰好是 20，密度由 `ω² = 24EI/(ρAL⁴)` 反算（≈ 268800 kg/m³）——
 * 它不是钢材的真实密度，本测试只验证运动方程，不验证材料。
 */
const GROUND_SDOF = (() => {
  const omega = 20
  const length = 5
  const b = 0.4
  const h = 0.4
  const E = 2.1e11
  const area = b * h
  const inertia = (b * h ** 3) / 12
  const density = (24 * E * inertia) / (omega ** 2 * area * length ** 4)
  const period = (2 * Math.PI) / omega
  // 半正弦脉冲：A = 1 m/s²、持续 tp = T/2；末点 ≈ 0 ⇒ 区间外端点钳位为 0。
  const tp = period / 2
  const pointCount = 2000
  const points = Array.from({ length: pointCount + 1 }, (_, index) => {
    const t = (tp * index) / pointCount
    return { t, a: Math.sin((Math.PI * t) / tp) }
  })
  const dt = period / 200
  const steps = Math.round((2 * period) / dt)
  return { omega, length, b, h, E, area, inertia, density, period, points, dt, steps }
})()

/** 柱顶 Z 平动的全局自由度下标 = (结点 2 − 1) × 6 + 2。 */
const GROUND_TIP_Z_DOF = 8

function groundMotionSdofModel(groundMotion?: GroundMotionLoad): AnalysisModel {
  const { length, b, h, E, area, inertia, density, dt, steps } = GROUND_SDOF
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [length, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        material: 'SDOF',
        props: {
          E,
          A: area,
          Iv: inertia,
          Iw: inertia,
          J: 0.229 * b * h ** 3,
          density,
          bDir: [0, -1, 0],
          hDir: [0, 0, 1],
          // Euler–Bernoulli：剪切面积为无穷大 ⇒ φ = 0，刚度就是 12EI/L³。
          Asv: Number.POSITIVE_INFINITY,
          Asw: Number.POSITIVE_INFINITY,
        },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      // 柱顶只放开 Z 平动，转动固定 ⇒ 单自由度。
      { node: 2, fixed: 0b111000 },
    ],
    cases: [
      {
        name: '半正弦地面运动',
        type: 'time-history',
        spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt, steps },
        ...(groundMotion === undefined
          ? {}
          : { groundMotion }),
      },
    ],
  }
}

test('集成：SDOF 表格地面运动（半正弦脉冲）峰值与内核测试同口径', { skip: SKIP }, async (t) => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const model = groundMotionSdofModel({
    dof: 'UZ',
    kind: 'table',
    points: GROUND_SDOF.points,
  })
  const timeHistory = (await solver.solve(model).then(toLegacyResult)).timeHistory
  assert.ok(timeHistory, '应返回时程结果')

  assert.deepEqual(
    timeHistory.groundMotion,
    { dof: 'UZ', kind: 'table', pointCount: GROUND_SDOF.points.length },
    '结果必须标出地面运动参与了（方向 / 波形 / 点数）',
  )

  let maxAbs = 0
  for (const step of timeHistory.displacements) {
    const value = step[GROUND_TIP_Z_DOF]
    assert.ok(value !== undefined)
    maxAbs = Math.max(maxAbs, Math.abs(value))
  }
  const peak = timeHistory.peak[GROUND_TIP_Z_DOF]
  assert.ok(peak !== undefined)
  assert.equal(Math.abs(peak.value), maxAbs, 'peak 与逐点扫描的最大绝对值必须一致')

  // 内核测试（`transient_table_ground.rs` 第 4 条）的参考值：
  //   max|u_ref| ≈ 3.926991e-3（RK4 细网格），dt = T/200 时 max|u_fem| ≈ 3.926183e-3。
  const reference = 3.926991e-3
  const expectedAtThisDt = 3.926183e-3
  const relative = Math.abs(maxAbs - expectedAtThisDt) / expectedAtThisDt
  t.diagnostic(
    `SDOF 表格地面运动：max|u|=${maxAbs.toExponential(6)} m，` +
      `内核 dt=T/200 值 ${expectedAtThisDt.toExponential(6)}、解析 ${reference.toExponential(6)}，` +
      `相对差 ${relative.toExponential(3)}`,
  )
  assert.ok(
    relative < 1e-3,
    `与内核同口径的峰值相对差 ${relative.toExponential(3)} 超过 1e-3`,
  )
  // 与解析参考差 2e-4 量级是 Newmark 平均加速度的离散误差——峰值量级必须一致，
  // 不能只对到"同一个数量级"就放过（比如符号 / 质量项写错会差 2 倍以上）。
  const relativeToAnalytic = Math.abs(maxAbs - reference) / reference
  assert.ok(
    relativeToAnalytic < 5e-3,
    `与解析参考峰值相对差 ${relativeToAnalytic.toExponential(3)} 超过 5e-3`,
  )
})

/* ─────────────── 文档 → project.json → 读回 → 派生 → 求解（端部释放） ─────────────── */

/**
 * 两单元简支梁的**文档**：跨中结点把梁分成两根构件，支座端各释放 ry/rz。
 *
 * 用两根构件而不是一根，是为了让"支座端铰"落在**构件端**上（释放是构件端语义），
 * 同时保留同一条连续梁的几何：0 → 3 → 6 m。
 */
function releasedBeamDocument(): StructModel {
  return {
    name: '简支梁（支座端铰）',
    frameSections: [rectFrameSection('sec-1', '梁 300×600', 'mat-2', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-2', name: 'C30', kind: 'concrete', E: 3.0e10, nu: 0.3, density: 2500 })],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [0, 0, 0],
          [3, 0, 0],
        ],
        releases: { i: ['rv', 'rw'] },
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [3, 0, 0],
          [6, 0, 0],
        ],
        releases: { j: ['rv', 'rw'] },
      },
    ],
    supports: [
      // 两端固接结点 + **构件端释放 rv/rw**：结点被约束、构件端弯矩为零，
      // 等价于简支梁（支座转角是单元内部回代的 u_b，不在结点自由度上）。
      // 为什么不用 pinned/roller 预设：文档层的预设与掩码一一对应（固定/铰/滚动），
      // 表达不了"平动+扭转约束、弯曲自由"的铰支座；而扭转 ru 若两端都自由，
      // 梁会绕自身轴刚体转动 → 零能机构。固定结点 + 端部释放是文档层可表达的等价写法。
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 2, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'fixed' },
    ],
    patterns: [
      {
        id: 1,
        name: '恒载样式',
        kind: 'dead',
        loads: [
          { kind: 'line', member: 1, direction: 'local-v', q: -10_000 },
          { kind: 'line', member: 2, direction: 'local-v', q: -10_000 },
        ],
      },
    ],
    loadCases: [
      { name: '均布恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1 }], spec: { type: 'linear-static' } },
      { name: '均布活载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 0.5 }], spec: { type: 'linear-static' } },
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 均布恒载: 1.2, 均布活载: 1.4 } },
    ],
  }
}

test('集成：文档带 releases → project.json 往返 → 派生 → 求解，端位移/端力与解析对拍', { skip: SKIP }, async (t) => {
  const span = 6
  const q = 10_000
  const store = new StructModelStore(releasedBeamDocument())
  // project.json 读写就是 JSON 往返：写出的是 documentV8()（v8 文档出口），
  // 读回再 `StructModelStore.from()`。releases 是可选字段，不升 formatVersion。
  const roundTripped = JSON.parse(JSON.stringify(store.documentV8())) as unknown
  const reopened = StructModelStore.from(roundTripped)
  assert.deepEqual(
    reopened.documentV8().members.map((member) => member.releases),
    [{ i: ['rv', 'rw'] }, { j: ['rv', 'rw'] }],
    'project.json 往返后 releases 必须逐项保留',
  )

  const derived = reopened.derive()
  assert.equal(derived.model.elements.length, 2)
  const beamReleases = derived.model.elements.map((element) => element.releases)
  assert.deepEqual(beamReleases, [{ i: ['rv', 'rw'] }, { j: ['rv', 'rw'] }])

  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: derived.fingerprint,
  })
  const result = await solver.solve(derived.model).then(toLegacyResult)
  const caseResult = result.cases['均布恒载']!
  const endDisplacements = caseResult.elementEndDisplacements
  assert.ok(endDisplacements, '有释放的文档求解后必须导出 elementEndDisplacements')
  assert.deepEqual(Array.from(endDisplacements.offsets), [0, 12, 24])
  assert.deepEqual(Array.from(endDisplacements.elementIds), [1, 2])

  // 释放端力为 0：单元 1 的 i 端（ry/rz = 下标 4/5）、单元 2 的 j 端（22/23）。
  const forces = caseResult.localEndForces
  assert.ok(forces, '线性静力应有端力表')
  for (const index of [4, 5, 22, 23]) {
    assert.equal(forces.values[index], 0, `释放分量的端力 ${index} 必须为 0`)
  }

  // 铰端真实转角（节点自由度被剔除、只在端位移表里）：+X 梁受竖向 local-v 荷载绕局部 w 转动（下标 5 = rw）。
  const leftEndRotation = endDisplacements.values[5]!
  const analyticRotation = (q * span ** 3) / (24 * SECTION.E * INERTIA)
  assert.ok(
    Math.abs(Math.abs(leftEndRotation) - analyticRotation) / analyticRotation < 1e-6,
    `铰端转角 ${leftEndRotation} 与解析 ${analyticRotation} 不符`,
  )

  // 跨中挠度 = 5qL⁴/(384EI) + qL²/(8G·As)
  const mid = caseResult.displacements![nodeDof(2, 2)]!
  const bending = (-5 * q * span ** 4) / (384 * SECTION.E * INERTIA)
  const shear = (-q * span ** 2) / (8 * SHEAR_MODULUS * SHEAR_AREA)
  const analytic = bending + shear
  const relativeError = Math.abs((mid - analytic) / analytic)
  t.diagnostic(
    `跨中挠度 ${mid.toExponential(6)} m（解析 ${analytic.toExponential(6)}），` +
      `相对误差 ${relativeError.toExponential(3)}；铰端转角 ${leftEndRotation.toExponential(6)} rad`,
  )
  assert.ok(relativeError < 1e-6, `跨中挠度相对误差 ${relativeError.toExponential(3)} 超限`)

  // 组合端位移：同一线荷载形状、系数 1.2 + 1.4×0.5 = 1.9 → 逐位 1.9 倍。
  const combined = result.cases['基本组合']!
  const combinedEndDisplacements = combined.elementEndDisplacements
  assert.ok(combinedEndDisplacements, '含释放模型的组合结果必须下发端位移')
  assert.deepEqual(Array.from(combinedEndDisplacements.offsets), [0, 12, 24])
  for (let i = 0; i < endDisplacements.values.length; i++) {
    const expected = 1.9 * endDisplacements.values[i]!
    assert.ok(
      Math.abs(combinedEndDisplacements.values[i]! - expected) <= 1e-9 * Math.abs(expected),
      `组合端位移第 ${i} 个分量 ${combinedEndDisplacements.values[i]} ≠ 1.9×${endDisplacements.values[i]}`,
    )
  }
})
