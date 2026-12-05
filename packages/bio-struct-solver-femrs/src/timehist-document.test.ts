/**
 * 端到端：**文档层时程输入** → 派生 → 真机 femrs 内核。
 *
 * 这条用例补的是审计发现 1 的核心缺口：此前 workbench 的时程测试用**替身结果**、
 * 真机时程测试又全是**手写 IR**，两半各测各的，"文档 → 派生 → 真机"整条链路
 * 从未被测过。审计实跑的结果是：IR 校验 0 issues，真机报"模型里一个都没有
 * timeSeries"——因为派生层根本没有把文档的时程荷载转写进 IR。
 *
 * ## 夹具为什么是分 4 段的悬臂柱
 *
 * 文档层的 `Support` 只有预设（fixed / pinned / roller / one-way / spring），
 * 掩码必须与预设的**唯一映射**一致，因此无法表达"柱顶只固定转动、放开平动"
 * 那种严格单自由度夹具（那是手写 IR 才有的自由度）。这里用一根 4 m 悬臂柱，
 * 一阶模态就是柱顶平动，静力解有闭式解。
 *
 * 分 4 段（4 个构件）而不是 1 段，是因为**单段悬臂的自由端转动自由度**会让内核
 * 模态结果里出现零频/近零频的伪模态（质量矩阵在转动自由度上退化）；4 段时
 * 各结点耦合之后模态列表是干净的。这属于夹具选择，不是被测语义。
 *
 * ## 对拍口径
 *
 * 1. **参照**：同一份几何的**静力文档**（样式 → 柱顶结点力）→ 派生 → 真机静力，
 *    柱顶位移必须等于 Timoshenko 悬臂解 `P·L³/(3EI) + P·L/(G·As)`（相对误差 < 1e-9）；
 * 2. **被测链路**：时程文档（`analysisConfig.timeHistory` + 工况 `timeSeries`）→
 *    派生 → 真机时程，临界阻尼（α = 2ω，ω 取自同一几何的模态分析）下
 *    末态位移趋近第 1 步的静力解（相对误差 < 1e-5）。
 *
 * 解析参照从**文档几何**手算（E / I / As / G 都是夹具里的显式取值），不从派生层
 * 的中间量抄——否则"派生写错了"会被同一份错误在两边抵消。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateAnalysisModel } from '@building-in-one/bio-struct-analysis'
import type { AnalysisConfig, DocumentLoadCase, LoadPattern } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection, toLegacyResult } from './test-support.ts'

/* ───────────────────────── 内核产物探测（与既有真机用例同口径）─────────────── */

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
    ? '未找到 femrs 的 WASM 产物（先 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/* ─────────────────────────── 悬臂柱文档夹具 ─────────────────────────────── */

/** 悬臂柱的物理量：4 m 高、0.4×0.4 方柱、钢；柱顶横向力沿全局 −X。 */
const COLUMN = {
  length: 4,
  b: 0.4,
  h: 0.4,
  E: 2.1e11,
  nu: 0.3,
  density: 7850,
  load: 10_000,
  /** 沿杆长分几段（每段一个 frame3d 构件）。 */
  segments: 4,
} as const

const ASSUMPTIONS = {
  rigidDiaphragm: false,
  planeSection: true,
  slabInplaneStiffness: false,
} as const

/** 派生后结点 5（柱顶，4 段）的全局 X 平动自由度：`(5 − 1) × 6 + 0`。 */
const TIP_X_DOF = 24

/**
 * 悬臂柱文档：柱底固接、柱顶自由。
 *
 * 同一条几何既能派生静力模型（样式 → 结点力），也能派生时程模型
 * （`analysisConfig.timeHistory` + 工况 `timeSeries`）与模态模型。
 */
function columnDocument(
  analysisConfig: AnalysisConfig,
  options: {
    readonly loadCases?: readonly DocumentLoadCase[]
    readonly patterns?: readonly LoadPattern[]
  } = {},
): StructModel {
  const segment = COLUMN.length / COLUMN.segments
  return {
    name: '悬臂柱（文档层时程端到端）',
    frameSections: [rectFrameSection('sec-2', '柱 400×400', 'mat-3', COLUMN.b, COLUMN.h)],
    surfaceSections: [],
    solidSections: [],
    materials: [
      materialOf({
        id: 'mat-3',
        name: '钢 Q355',
        kind: 'steel',
        E: COLUMN.E,
        nu: COLUMN.nu,
        density: COLUMN.density,
      }),
    ],
    members: Array.from({ length: COLUMN.segments }, (_, index) => ({
      id: index + 1,
      kind: 'frame' as const,
      sectionId: 'sec-2',
      points: [
        [0, 0, index * segment],
        [0, 0, (index + 1) * segment],
      ] as const,
    })),
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
    ...(options.patterns === undefined ? {} : { patterns: options.patterns }),
    ...(options.loadCases === undefined ? {} : { loadCases: options.loadCases }),
    analysisConfig,
  }
}

/** 静力文档：恒载样式里一个柱顶结点力（沿全局 −X）。 */
function staticDocument(): StructModel {
  return columnDocument(
    { discretization: {}, assumptions: ASSUMPTIONS },
    {
      patterns: [
        {
          id: 1,
          name: '柱顶静力',
          kind: 'dead',
          loads: [
            {
              kind: 'nodal',
              member: COLUMN.segments,
              end: 'j',
              components: { fx: -COLUMN.load },
            },
          ],
        },
      ],
      loadCases: [{ name: '静力', type: 'linear-static', loads: [{ pattern: '柱顶静力', factor: 1  }], spec: { type: 'linear-static' } }],
    },
  )
}

/** 时程文档：v4 的时程**工况**（积分参数 + 时间序列荷载都在 `spec` 里）。 */
function timeHistoryDocument(options: {
  readonly dt: number
  readonly steps: number
  readonly rayleighMass?: number
}): StructModel {
  const loadCase: DocumentLoadCase = {
    name: '时程',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: options.dt,
      steps: options.steps,
      ...(options.rayleighMass === undefined
        ? {}
        : { rayleigh: [options.rayleighMass, 0] as const }),
      loads: [
        { target: { member: COLUMN.segments, end: 'j' }, dof: 0, kind: 'const', a: -COLUMN.load },
      ],
    },
  }
  return columnDocument(
    { discretization: {}, assumptions: ASSUMPTIONS },
    { loadCases: [loadCase] },
  )
}

/** 模态文档：同一几何 + 一条模态工况（v4 的分析类型按工况声明）。 */
function modalDocument(): StructModel {
  const modalCase: DocumentLoadCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' },
  }
  return columnDocument(
    { discretization: {}, assumptions: ASSUMPTIONS },
    { loadCases: [modalCase] },
  )
}

/** Timoshenko 悬臂柱在柱顶横向力 P 下的柱顶挠度（含剪切项）。 */
function analyticTipDeflection(): number {
  const area = COLUMN.b * COLUMN.h
  const inertia = (COLUMN.b * COLUMN.h ** 3) / 12
  // 矩形截面的 Timoshenko 剪切修正系数 5/6（与 section-shapes.ts 同一口径）。
  const shearArea = (5 / 6) * area
  const G = COLUMN.E / (2 * (1 + COLUMN.nu))
  const bending = (COLUMN.load * COLUMN.length ** 3) / (3 * COLUMN.E * inertia)
  const shear = (COLUMN.load * COLUMN.length) / (G * shearArea)
  return -(bending + shear)
}

test('端到端（真机）：文档 → 派生 → 静力解 = Timoshenko 解析解（时程对拍的参照）', { skip: SKIP }, async (t) => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const derived = new StructModelStore(staticDocument()).derive()
  // 结点编号是时程荷载施加点的派生结果：4 段柱的柱顶是第 5 号结点
  // （文档里用 `target: { member: 4, end: 'j' }` 表达，不直接写结点号）。
  assert.deepEqual(
    derived.memberToNodes.get(COLUMN.segments),
    [COLUMN.segments, COLUMN.segments + 1],
    '柱顶必须是派生出的第 5 号结点（target 的 j 端解析到它）',
  )

  const result = toLegacyResult(await solver.solve(derived.model))
  const computed = result.cases['静力']?.displacements?.[TIP_X_DOF]
  assert.ok(computed !== undefined, '静力求解必须给出柱顶位移')
  const expected = analyticTipDeflection()
  const error = Math.abs((computed - expected) / expected)
  t.diagnostic(
    `静力柱顶位移：计算 ${computed.toExponential(9)} m，Timoshenko 解析解 ` +
      `${expected.toExponential(9)} m，相对误差 ${error.toExponential(3)}`,
  )
  assert.ok(
    error < 1e-9,
    `柱顶位移 ${computed} 与解析解 ${expected} 不符（相对误差 ${error}）`,
  )
})

test('端到端（真机）：文档 timeSeries → 派生 IR → 时程末态位移 = 静力解，相对误差 < 1e-5', { skip: SKIP }, async (t) => {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })

  // 一阶频率从**同一几何的模态文档**走一遍文档 → 派生 → 真机得到（不猜频率）。
  const modal = toLegacyResult(await solver.solve(new StructModelStore(modalDocument()).derive().model))
  const f1 = modal.modal?.frequencies[0]
  assert.ok(f1 !== undefined && f1 > 0, '模态分析应返回正的一阶频率')
  const omega = 2 * Math.PI * f1

  // 时程参数：每个周期 100 步，总时长 20/ω（临界阻尼下残余约 4e-8）。
  const dt = 1 / (100 * f1)
  const steps = Math.ceil(20 / (omega * dt))
  const derived = new StructModelStore(timeHistoryDocument({ dt, steps, rayleighMass: 2 * omega })).derive()

  // 文档层的 timeSeries 必须真的进了 IR：这正是审计发现 1 的缺口。
  const loadCase = derived.model.cases?.[0]
  assert.ok(loadCase, '派生结果必须有工况')
  assert.deepEqual(
    loadCase.timeSeries,
    [{ node: COLUMN.segments + 1, dof: 0, kind: 'const', a: -COLUMN.load }],
    '文档 timeSeries 必须原样转写进 IR',
  )
  const timeHistorySpec = loadCase?.type === 'time-history' ? loadCase.spec : undefined
  assert.equal(timeHistorySpec?.steps, steps, '积分参数必须来自文档')
  // 派生结果本身必须是一份合法的 IR（0 issues），否则"真机能跑"只是碰巧。
  assert.deepEqual(validateAnalysisModel(derived.model).issues, [])

  const result = toLegacyResult(await solver.solve(derived.model))
  const timeHistory = result.timeHistory
  assert.ok(timeHistory, '真机应返回时程结果')
  assert.deepEqual(Object.keys(result.cases), [], '时程不按工况叠加')

  const final = timeHistory.displacements[timeHistory.displacements.length - 1]![TIP_X_DOF]!
  const expected = analyticTipDeflection()
  const error = Math.abs((final - expected) / expected)
  t.diagnostic(
    `末态位移：计算 ${final.toExponential(9)} m，静力解 ${expected.toExponential(9)} m，` +
      `相对误差 ${error.toExponential(3)}（f₁=${f1.toFixed(3)} Hz，dt=${dt.toExponential(3)} s，steps=${steps}）`,
  )
  assert.ok(
    error < 1e-5,
    `末态位移 ${final} 与静力解 ${expected} 不符（相对误差 ${error.toExponential(3)}）`,
  )
})
