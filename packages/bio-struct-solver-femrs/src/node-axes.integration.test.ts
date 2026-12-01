import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  CONVENTIONS,
  FORMAT_VERSION,
  StructSpecializationRegistry,
  validateProjectDocument,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisModel,
  CaseResult,
  ProjectDocument,
  Restraint,
  SupportAxes,
} from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModel } from '@building-in-one/bio-struct-model'

import type { FemrsModel } from './module.ts'
import type { FemrsModule } from './module.ts'
import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { toLegacyResult } from './test-support.ts'

/**
 * 真机验收：结点局部坐标轴（ADR-0027）从文档到 femrs 内核的完整链路。
 *
 * 覆盖四个决策点：
 *  1. **解析判据**：45° 斜向约束 + 只受轴力的杆，u 与反力必须到机器精度
 *     （相对误差 < 1e-12）；
 *  2. **局部弹簧**：弹簧刚度按局部系解释（< 1e-12）；
 *  3. **fail-closed 矩阵**：模态 / 屈曲 / 时程 / 非线性 / P-Δ / 弧长 / 施工阶段 /
 *     影响线全部在调用内核前拒绝，文案带结点号与路径名；
 *  4. **防守校验**：形状 / 单位 / 正交 / 右手 / 同一结点两套轴，适配层独立于
 *     文档校验器拒绝（IR 可被直接构造）。
 *
 * 找不到 WASM 产物时跳过（产物不入库），与 femrs 的其它集成测试同一口径。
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
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/** 45° 斜面的单位方向余弦。 */
const C = Math.SQRT1_2

/** 轴向刚度（N/m，等价于 EA/L）与竖向荷载（N）。 */
const K = 5e8
const P = 1000
const LENGTH = 6

/**
 * 文档链的支座轴：**局部 z = 45° 斜面的法向**。
 *
 * 为什么不是内核测试里的"约束局部 x"：文档层的 `preset: 'roller'` 固定的是
 * 第 3 个平动分量（局部 z，ADR-0027 §①），而 `fixed` 掩码与 `preset` 必须
 * 一致（`support-mask-preset-mismatch` 是 error）。所以合法文档的 45° 滚动支座
 * 就是"roller + 局部 z = 斜面法向"；约束的**空间方向**与内核 `fixNode(2,[0])`
 * 完全相同（只是局部轴命名不同），u / R 不受轴命名影响。
 */
const ROLLER_AXES: SupportAxes = {
  x: [0, 0, 1],
  y: [C, -C, 0],
  z: [C, C, 0],
}

/** 局部 x' = 45° 方向（右手的另外两行补齐）：弹簧测试用。 */
const SPRING_AXES: SupportAxes = {
  x: [C, C, 0],
  y: [-C, C, 0],
  z: [0, 0, 1],
}

/**
 * 让构件派生为"只受轴力的杆"的规则。
 *
 * 适配层**没有**线性 `truss` 单元（内核有 `addTruss`，但 BiO 的默认派生规则
 * 显式拒绝 truss 构件，见 `derive.ts` 的 DEFAULT_RULES），而解析解要求单元
 * 只有轴向刚度。`link` 的 6 个**全局**对角刚度正好能表达它：k1 = EA/L、
 * k2 = 0，其余分量取同量级只为把无荷载的 u_z / 转动自由度钉住，避免奇异——
 * 它们与 u_x、u_y 解耦，不改变解析解。
 *
 * 支座只能锚在**构件端点**上，而 `DocumentLink` 不是构件；所以文档里放一块
 * `behavior: 'load-only'` 的虚面：它**不派生单元**（不贡献刚度），只提供
 * 两个可锚定的构件端点。虚面的四个角点必须构成有效四边形，`points` 是它的
 * 对角点 `corners[0]` / `corners[2]`，正是两根结点杆的两个端点；另外两个
 * 角点在派生末尾作为孤立结点被剔除，对刚度没有任何贡献。
 */
function axesDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    // 22 字符 IFC GlobalId；派生不校验 guid 内容，这里只为满足文档形状。
    guid: '0000000000000000000000' as ProjectDocument['guid'],
    name: '结点局部轴解析对拍',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members: [
      {
        id: 1,
        kind: 'surface',
        name: '只提供锚点的虚面',
        surface: { behavior: 'none' },
        points: [
          [0, 0, 0],
          [LENGTH, 0, 0],
        ],
        corners: [
          [0, 0, 0],
          [LENGTH / 2, -1, 0],
          [LENGTH, 0, 0],
          [LENGTH / 2, 1, 0],
        ],
      },
    ],
    frameSections: [],
    surfaceSections: [],
    materials: [],
    groups: [],
    supports: [
      { id: 4, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      {
        id: 5,
        target: { kind: 'member-end', member: 1, end: 'j' },
        preset: 'roller',
        axes: ROLLER_AXES,
      },
    ],
    links: [
      {
        id: 2,
        name: '只受轴力的杆（轴向 k，其余分量只钉住无荷载自由度）',
        positions: [
          [0, 0, 0],
          [LENGTH, 0, 0],
        ],
        stiffness: [K, 0, K, K, K, K],
      },
    ],
    patterns: [
      {
        id: 6,
        name: '结点荷载',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fy: -P } }],
      },
    ],
    loadCases: [
      {
        name: '竖向荷载',
        type: 'linear-static',
        loads: [{ pattern: '结点荷载', factor: 1 }],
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

/** 与文档链同一根杆的 IR（夹具断言用：确认 derive 真的透传了 axes）。 */
function derivedAxesModel(): AnalysisModel {
  return deriveAnalysisModel(axesDocument()).model
}

/** 一个最小的 IR 模型：两根结点 + link 轴向杆 + 指定约束 / 工况。 */
function irModel(options: {
  readonly restraints: readonly Restraint[]
  readonly cases: readonly AnalysisCase[]
  readonly dofs?: number
  readonly nodes?: AnalysisModel['nodes']
  readonly elements?: AnalysisModel['elements']
}): AnalysisModel {
  return {
    dofs: options.dofs ?? 6,
    nodes: options.nodes ?? [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [LENGTH, 0, 0] },
    ],
    elements: options.elements ?? [
      {
        id: 1,
        type: 'link',
        nodes: [1, 2],
        props: { k1: K, k2: 0, k3: K, k4: K, k5: K, k6: K },
      },
    ],
    restraints: options.restraints,
    cases: options.cases,
  }
}

/** 线性静力荷载：结点 2 沿 −Y。 */
function linearCase(name: string): AnalysisCaseLike {
  return {
    name,
    type: 'linear-static',
    spec: { type: 'linear-static' },
    forces: [{ node: 2, dof: 1, value: -P }],
  }
}
type AnalysisCaseLike = NonNullable<AnalysisModel['cases']>[number]

/** 单结点 + 局部弹簧模型：解析 u = (−P/2k, −P/2k, 0)。 */
function localSpringModel(springAxes: unknown): AnalysisModel {
  return {
    dofs: 6,
    nodes: [{ id: 1, coords: [0, 0, 0] }],
    // 同结点 Link：内核允许 n1 === n2，四个刚度块在同一自由度上抵消，
    // **刚度贡献为零**；它存在的唯一作用是让 u_x / u_y 成为"被单元使用"的
    // 自由度（否则内核拒绝在该自由度上加荷载），不改变弹簧解析解。
    elements: [
      {
        id: 1,
        type: 'link',
        nodes: [1, 1],
        props: { k1: K, k2: K, k3: K, k4: K, k5: K, k6: K },
      },
    ],
    restraints: [
      {
        node: 1,
        // 局部 y′ / z′ / 三个转动固定（bit1..5），只留局部 x′ 接弹簧。
        fixed: 0b111110,
        springs: [K, 0, 0, 0, 0, 0],
        axes: springAxes as SupportAxes,
      },
    ],
    cases: [
      {
        name: '局部弹簧',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 1, dof: 1, value: -P }],
      },
    ],
  }
}

/** 取单工况静力结果。 */
function staticCase(result: ReturnType<typeof toLegacyResult>, name: string): CaseResult {
  const value = result.cases[name]
  assert.ok(value !== undefined, `结果里必须有工况「${name}」`)
  return value
}

/** 取结果里的必填数组（`CaseResult` 的位移 / 反力是可选字段：缺省 ≠ 全 0）。 */
function requiredFloats(values: Float64Array | undefined, what: string): Float64Array {
  assert.ok(values !== undefined, `${what} 缺失（缺省 ≠ 全 0，不能继续断言）`)
  return values
}

/** 断言 |actual − expected| / scale < 1e-12（scale 取解析量级）。 */
function assertRelative(actual: number, expected: number, scale: number, what: string): void {
  const error = Math.abs(actual - expected) / scale
  assert.ok(
    error < 1e-12,
    `${what}：实际 ${actual.toExponential(17)}，解析 ${expected.toExponential(17)}，` +
      `相对误差 ${error.toExponential(3)}（判据 < 1e-12）`,
  )
}

/** 取一次异步调用的错误消息，用于断言文案（没抛错就失败）。 */
async function rejectionMessage(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    return (error as Error).message
  }
  assert.fail('应当显式拒绝，但调用成功了')
}

test('解析对拍：文档链 45° 斜支座 u=(+P/k,−P/k,0)、R=(P,P,0)（< 1e-12）', { skip: SKIP }, async (t) => {
  // 夹具必须是可打开的合法文档（不是只有派生能过的畸形输入）：虚面 + Link
  // 只提供轴向刚度与锚点，不应产生任何 error。
  const report = validateProjectDocument(axesDocument(), {
    specializations: new StructSpecializationRegistry(),
  })
  const errors = report.issues.filter((issue) => issue.severity === 'error')
  assert.deepEqual(errors, [], '解析对拍文档必须是合法文档')

  const derived = derivedAxesModel()
  assert.equal(derived.restraints?.length, 2, '两个支座都派生进 IR')
  const node2 = derived.restraints?.find((restraint) => restraint.node === 2)
  assert.deepEqual(node2?.axes, ROLLER_AXES, '派生必须原样透传 axes（不归一化、不重构）')
  assert.equal(node2?.fixed, 0b100, 'roller 固定局部 z（斜面法向）')

  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const result = toLegacyResult(await solver.solve(derived))
  const solved = staticCase(result, '竖向荷载')

  const displacements = Array.from(requiredFloats(solved.displacements, 'displacements'))
  const reactions = Array.from(requiredFloats(solved.reactions, 'reactions'))
  assert.equal(displacements.length, 12, '2 结点 × 6 自由度')
  const u2x = displacements[6] ?? Number.NaN
  const u2y = displacements[7] ?? Number.NaN
  const u2z = displacements[8] ?? Number.NaN
  const r2x = reactions[6] ?? Number.NaN
  const r2y = reactions[7] ?? Number.NaN
  const r2z = reactions[8] ?? Number.NaN

  assertRelative(u2x, P / K, P / K, 'u2.x')
  assertRelative(u2y, -P / K, P / K, 'u2.y')
  assertRelative(u2z, 0, P / K, 'u2.z')
  assertRelative(r2x, P, P, 'R2.x')
  assertRelative(r2y, P, P, 'R2.y')
  assertRelative(r2z, 0, P, 'R2.z')
  // 约束方向自洽：u2·z' = 0（z' 是斜面法向）。
  const normalDisplacement = u2x * ROLLER_AXES.z[0] + u2y * ROLLER_AXES.z[1] + u2z * ROLLER_AXES.z[2]
  assert.ok(
    Math.abs(normalDisplacement) / (P / K) < 1e-12,
    `u2 在斜面法向的投影必须为 0，实际 ${normalDisplacement.toExponential(3)}`,
  )
  const maxRelativeError = Math.max(
    Math.abs(u2x - P / K) / (P / K),
    Math.abs(u2y + P / K) / (P / K),
    Math.abs(u2z) / (P / K),
    Math.abs(r2x - P) / P,
    Math.abs(r2y - P) / P,
    Math.abs(r2z) / P,
  )
  t.diagnostic(
    `文档链：u2=(${u2x.toExponential(17)}, ${u2y.toExponential(17)}, ${u2z.toExponential(17)})，` +
      `R2=(${r2x.toExponential(17)}, ${r2y.toExponential(17)}, ${r2z.toExponential(17)})，` +
      `最大相对误差 ${maxRelativeError.toExponential(3)}`,
  )
})

test('解析对拍（IR）：fixed 局部 bit0 + x′=(1,1,0)/√2 的 45° 约束，u/R 同判据（< 1e-12）', { skip: SKIP }, async (t) => {
  // 与内核 `node_axes.rs` 的验收算例逐字对应：局部 x′ 被约束（bit0），
  // 局部 y′ / z′ 自由；轴向刚度由 link 的 k1 表达，k3..k6 只钉住无荷载自由度。
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const model = irModel({
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b001, axes: SPRING_AXES },
    ],
    cases: [linearCase('竖向荷载')],
  })
  const result = toLegacyResult(await solver.solve(model))
  const solved = staticCase(result, '竖向荷载')
  const displacements = Array.from(requiredFloats(solved.displacements, 'displacements'))
  const reactions = Array.from(requiredFloats(solved.reactions, 'reactions'))

  assertRelative(displacements[6] ?? Number.NaN, P / K, P / K, 'u2.x')
  assertRelative(displacements[7] ?? Number.NaN, -P / K, P / K, 'u2.y')
  assertRelative(displacements[8] ?? Number.NaN, 0, P / K, 'u2.z')
  assertRelative(reactions[6] ?? Number.NaN, P, P, 'R2.x')
  assertRelative(reactions[7] ?? Number.NaN, P, P, 'R2.y')
  assertRelative(reactions[8] ?? Number.NaN, 0, P, 'R2.z')
  // 约束方向自洽：u2·x′ = 0。
  const alongX = (displacements[6] ?? 0) * SPRING_AXES.x[0] + (displacements[7] ?? 0) * SPRING_AXES.x[1]
  assert.ok(Math.abs(alongX) / (P / K) < 1e-12, `u2·x′ 必须为 0，实际 ${alongX.toExponential(3)}`)
  t.diagnostic(
    `IR bit0：u2=(${(displacements[6] ?? 0).toExponential(17)}, ` +
      `${(displacements[7] ?? 0).toExponential(17)}, ${(displacements[8] ?? 0).toExponential(17)})，` +
      `R2=(${(reactions[6] ?? 0).toExponential(17)}, ${(reactions[7] ?? 0).toExponential(17)}, ` +
      `${(reactions[8] ?? 0).toExponential(17)})`,
  )
})

test('解析对拍：局部 x′ 弹簧（其余局部自由度固定）u=(−P/2k,−P/2k,0)（< 1e-12）', { skip: SKIP }, async (t) => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const result = toLegacyResult(await solver.solve(localSpringModel(SPRING_AXES)))
  const solved = staticCase(result, '局部弹簧')

  const displacements = Array.from(requiredFloats(solved.displacements, 'displacements'))
  assert.equal(displacements.length, 6, '1 结点 × 6 自由度')
  const expected = -P / (2 * K)
  assertRelative(displacements[0] ?? Number.NaN, expected, P / K, 'u.x')
  assertRelative(displacements[1] ?? Number.NaN, expected, P / K, 'u.y')
  assertRelative(displacements[2] ?? Number.NaN, 0, P / K, 'u.z')
  t.diagnostic(
    `局部弹簧：u=(${(displacements[0] ?? 0).toExponential(17)}, ` +
      `${(displacements[1] ?? 0).toExponential(17)}, ${(displacements[2] ?? 0).toExponential(17)})，` +
      `解析 −P/(2k)=${(-P / (2 * K)).toExponential(17)}`,
  )
})

test('fail-closed：非线性的各求解路径在调用内核前拒绝并点名结点 / 路径', { skip: SKIP }, async () => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const restraints: readonly Restraint[] = [
    { node: 1, fixed: 0b111111 },
    { node: 2, fixed: 0b100, axes: ROLLER_AXES },
  ]

  /** 各路径一条（类型 + spec），错误文案必须同时包含三个要素。 */
  const matrix: readonly {
    readonly label: string
    readonly pathName: string
    readonly loadCase: AnalysisCaseLike
  }[] = [
    {
      label: '模态',
      pathName: '模态分析（modal）',
      loadCase: {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      },
    },
    {
      label: '屈曲',
      pathName: '屈曲分析（buckling）',
      loadCase: {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 1, referenceCase: '竖向荷载' },
      },
    },
    {
      label: '时程（直接积分）',
      pathName: '时程分析（time-history）',
      loadCase: {
        name: '时程',
        type: 'time-history',
        spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 10 },
      },
    },
    {
      label: '时程（模态叠加）',
      pathName: '时程分析（method=modal，模态叠加）',
      loadCase: {
        name: '时程模态',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'modal',
          modalCase: '模态',
          dt: 0.01,
          steps: 10,
        },
      },
    },
    {
      label: '几何非线性',
      pathName: '几何非线性静力（nonlinear-static）',
      loadCase: {
        name: '非线性',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 30,
          loadApplication: 'incremental',
        },
      },
    },
    {
      label: 'P-Δ',
      pathName: 'P-Δ（二阶）分析（p-delta）',
      loadCase: {
        name: 'P-Δ',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 30,
          loadApplication: 'incremental',
          solution: 'p-delta',
        },
      },
    },
    {
      label: '弧长法',
      pathName: '弧长法（arc-length）',
      loadCase: {
        name: '弧长',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 30,
          loadApplication: 'incremental',
          solution: 'arc-length',
        },
      },
    },
    {
      label: '施工阶段',
      pathName: '施工阶段（staged-construction）',
      loadCase: {
        name: '阶段',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: [] },
      },
    },
    {
      label: '影响线 / 移动荷载',
      pathName: '影响线 / 移动荷载（moving-load）',
      loadCase: { name: '移动', type: 'moving-load', spec: { type: 'moving-load' } },
    },
  ]

  for (const row of matrix) {
    const model = irModel({ restraints, cases: [row.loadCase] })
    const message = await rejectionMessage(() => solver.solveCase(model, row.loadCase.name))
    for (const fragment of ['局部坐标轴', '只支持线性静力', '结点 2', row.pathName]) {
      assert.ok(
        message.includes(fragment),
        `${row.label}：错误文案必须包含「${fragment}」，实际：${message}`,
      )
    }
    assert.ok(
      !message.includes('按全局轴求解'),
      `${row.label}：拒绝必须发生在求解前，而不是求解后解释`,
    )
  }
})

test('fail-closed：畸形 spec 不抛 TypeError，仍给出局部坐标轴的可读拒绝', { skip: SKIP }, async () => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  // 运行时缺 spec 字段的 IR（手写 JSON）：不能因为读 spec.method 抛原生 TypeError。
  const malformed = {
    name: '坏时程',
    type: 'time-history',
    spec: {},
  } as unknown as AnalysisCaseLike
  const model = irModel({
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b100, axes: ROLLER_AXES },
    ],
    cases: [malformed],
  })
  const message = await rejectionMessage(() => solver.solveCase(model, '坏时程'))
  for (const fragment of ['局部坐标轴', '只支持线性静力', '结点 2', '时程分析']) {
    assert.ok(message.includes(fragment), `错误文案必须包含「${fragment}」，实际：${message}`)
  }
})

test('fail-closed：施工阶段 solveStaged 入口在构造阶段模型前拒绝 axes', { skip: SKIP }, async () => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const model = irModel({
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b100, axes: ROLLER_AXES },
    ],
    cases: [linearCase('竖向荷载')],
  })
  const message = await rejectionMessage(() =>
    solver.solveStaged({ model, stages: [{ name: '阶段 1', model }] }),
  )
  for (const fragment of ['局部坐标轴', '只支持线性静力', '结点 2', '施工阶段']) {
    assert.ok(message.includes(fragment), `施工阶段错误文案必须包含「${fragment}」，实际：${message}`)
  }
})

test('防守校验：同一结点两套不同 axes 显式拒绝（内核 setNodeAxes 会最后写生效）', { skip: SKIP }, async () => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const otherAxes: SupportAxes = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
  const model = irModel({
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b100, axes: ROLLER_AXES },
      { node: 2, fixed: 0b100, axes: otherAxes },
    ],
    cases: [linearCase('竖向荷载')],
  })
  const message = await rejectionMessage(() => solver.solve(model))
  for (const fragment of ['结点 2', '不同', '最后一次']) {
    assert.ok(message.includes(fragment), `错误文案必须包含「${fragment}」，实际：${message}`)
  }
})

test('防守校验：同一结点"带轴 + 不带轴"也拒绝', { skip: SKIP }, async () => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const model = irModel({
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b100, axes: ROLLER_AXES },
      { node: 2, fixed: 0 },
    ],
    cases: [linearCase('竖向荷载')],
  })
  const message = await rejectionMessage(() => solver.solve(model))
  for (const fragment of ['结点 2', '不带 axes']) {
    assert.ok(message.includes(fragment), `错误文案必须包含「${fragment}」，实际：${message}`)
  }
})

test('防守校验：形状 / 单位 / 正交 / 右手分别报可读错误', { skip: SKIP }, async () => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  /** 运行时构造畸形 axes（IR 是求解器的权威输入，可被直接构造）。 */
  const badAxes: readonly { readonly label: string; readonly axes: unknown; readonly fragments: readonly string[] }[] = [
    {
      label: '缺 y 轴',
      axes: { x: [1, 0, 0], z: [0, 0, 1] },
      fragments: ['形状非法', '结点 2'],
    },
    {
      label: 'y 轴只有 2 个分量',
      axes: { x: [1, 0, 0], y: [0, 1], z: [0, 0, 1] },
      fragments: ['形状非法', '结点 2'],
    },
    {
      label: '含 NaN',
      axes: { x: [1, 0, 0], y: [0, Number.NaN, 0], z: [0, 0, 1] },
      fragments: ['形状非法', '结点 2'],
    },
    {
      label: '非单位（y 行长度 2）',
      axes: { x: [1, 0, 0], y: [0, 2, 0], z: [0, 0, 1] },
      fragments: ['不是单位基', '结点 2', '|‖r‖−1|'],
    },
    {
      label: '非正交（y 有 x 分量）',
      axes: { x: [1, 0, 0], y: [0.5, Math.sqrt(0.75), 0], z: [0, 0, 1] },
      fragments: ['不是正交基', '结点 2', '|dot|'],
    },
    {
      label: '左手（z 取反）',
      axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, -1] },
      fragments: ['不是右手单位基', '结点 2', 'det'],
    },
  ]

  for (const row of badAxes) {
    const model = irModel({
      restraints: [
        { node: 1, fixed: 0b111111 },
        { node: 2, fixed: 0b100, axes: row.axes as SupportAxes },
      ],
      cases: [linearCase('竖向荷载')],
    })
    const message = await rejectionMessage(() => solver.solve(model))
    for (const fragment of row.fragments) {
      assert.ok(
        message.includes(fragment),
        `${row.label}：错误文案必须包含「${fragment}」，实际：${message}`,
      )
    }
  }
})

test('老产物（没有 setNodeAxes）：显式可读拒绝，且不先施加任何约束', { skip: SKIP }, async () => {
  const realModule = await createNodeLoader({ modulePath: FEMRS_PATH! })()
  const RealModel = realModule.FemModel
  let fixNodeCalls = 0

  /**
   * 模拟"旧内核产物"：真实 WASM 模型，但实例上用自有属性把 `setNodeAxes`
   * 遮成 undefined（等价于早于该导出的 pkg），同时记录 `fixNode` 是否被调用。
   * 用工厂函数而不是子类：wasm-bindgen 的类在 ESM/类型层没有可 extends 的声明。
   */
  const LegacyFemModel = function (this: unknown, dofs: number): FemrsModel {
    const instance = new RealModel(dofs)
    Object.defineProperty(instance, 'setNodeAxes', { value: undefined, configurable: true })
    const realFixNode = instance.fixNode.bind(instance)
    instance.fixNode = (node: number, comps: number[]): void => {
      fixNodeCalls += 1
      realFixNode(node, comps)
    }
    return instance
  } as unknown as new (dofs: number) => FemrsModel
  const legacyModule: FemrsModule = { ...realModule, FemModel: LegacyFemModel }

  const solver = new FemrsSolver({ load: () => legacyModule })
  const model = irModel({
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b100, axes: ROLLER_AXES },
    ],
    cases: [linearCase('竖向荷载')],
  })
  const message = await rejectionMessage(() => solver.solve(model))
  for (const fragment of ['局部坐标轴', 'setNodeAxes', '结点 2', '产物']) {
    assert.ok(message.includes(fragment), `错误文案必须包含「${fragment}」，实际：${message}`)
  }
  assert.equal(fixNodeCalls, 0, '能力缺失必须在 fixNode 之前失败（不允许半施加状态）')
})
