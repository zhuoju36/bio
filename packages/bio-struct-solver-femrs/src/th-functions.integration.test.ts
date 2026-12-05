/**
 * 真机对拍：旧内联时程输入 vs 新「样式 + 时程函数」输入。
 *
 * 需求是"同一波形、同一幅值下结果一致到数值容差"——这条测试直接跑 femrs：
 *
 * | 用例 | 旧输入 | 新输入 |
 * |---|---|---|
 * | 正弦结点力 | `spec.loads` 一条 trig | 节点样式 + trig 函数 |
 * | 表格结点力 | `spec.loads` 一条 table | 节点样式 + table 函数 |
 * | 地面加速度 | `spec.groundMotion` trig | `spec.groundMotionFunction` trig |
 *
 * 判据：两条链路派生出的 IR 必须**逐位相同**，真机返回的位移历史逐分量
 * 相对误差 < 1e-9。因为 IR 相同，这条用例同时证明"派生把新输入映射对了"。
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  DocumentLoadCase,
  LoadPattern,
  TimeFunction,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection, toLegacyResult } from './test-support.ts'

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

const SEGMENTS = 4
const LENGTH = 4
const PEAK_LOAD = 1000
const DT = 0.001
const STEPS = 100
const ASSUMPTIONS = {
  rigidDiaphragm: false,
  planeSection: true,
  slabInplaneStiffness: false,
} as const

/** 4 段悬臂柱：柱底固接、柱顶自由，钢 Q355。 */
function columnDocument(options: {
  readonly patterns?: readonly LoadPattern[]
  readonly timeFunctions?: readonly TimeFunction[]
  readonly loadCase: DocumentLoadCase
}): StructModel {
  const segment = LENGTH / SEGMENTS
  return {
    name: '时程函数对拍',
    frameSections: [rectFrameSection('sec-2', '柱 400×400', 'mat-3', 0.4, 0.4)],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: '钢 Q355', kind: 'steel', E: 2.1e11, nu: 0.3, density: 7850 })],
    members: Array.from({ length: SEGMENTS }, (_, index) => ({
      id: index + 1,
      kind: 'frame' as const,
      sectionId: 'sec-2',
      points: [
        [0, 0, index * segment],
        [0, 0, (index + 1) * segment],
      ] as const,
    })),
    supports: [{ id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
    patterns: options.patterns ?? [],
    timeFunctions: options.timeFunctions ?? [],
    loadCases: [options.loadCase],
    analysisConfig: { discretization: {}, assumptions: ASSUMPTIONS },
  }
}

/** 节点样式：柱顶沿全局 −X 的峰值荷载。 */
const NODAL_PATTERN: LoadPattern = {
  id: 10,
  name: '柱顶时程',
  kind: 'seismic',
  loads: [
    {
      kind: 'nodal',
      member: SEGMENTS,
      end: 'j',
      components: { fx: -PEAK_LOAD },
    },
  ],
}

function timeHistoryCase(spec: Record<string, unknown>): DocumentLoadCase {
  return {
    name: '时程',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: DT, steps: STEPS, ...spec },
  } as DocumentLoadCase
}

/** 逐分量比较两条位移历史（相对 1e-9；两边都是 0 时要求绝对值 1e-12）。 */
function assertSameHistory(
  left: readonly Float64Array[],
  right: readonly Float64Array[],
  label: string,
): void {
  assert.equal(left.length, right.length, `${label}：历史步数不同`)
  for (let step = 0; step < left.length; step += 1) {
    const a = left[step]
    const b = right[step]
    assert.ok(a !== undefined && b !== undefined, `${label}：第 ${step} 步缺失`)
    assert.equal(a.length, b.length, `${label}：第 ${step} 步自由度不同`)
    for (let dof = 0; dof < a.length; dof += 1) {
      const x = a[dof] ?? 0
      const y = b[dof] ?? 0
      const scale = Math.max(Math.abs(x), Math.abs(y), 1e-12)
      const relative = Math.abs(x - y) / scale
      assert.ok(
        relative < 1e-9,
        `${label}：第 ${step} 步 dof ${dof} 不一致（旧 ${x} / 新 ${y}，相对 ${relative}）`,
      )
    }
  }
}

async function solveBoth(legacy: StructModel, modern: StructModel) {
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
  const legacyDerived = new StructModelStore(legacy).derive()
  const modernDerived = new StructModelStore(modern).derive()
  // 先证明派生 IR 一致：后面真机结果相同才有解释力。
  assert.deepEqual(
    modernDerived.model.cases?.[0]?.timeSeries,
    legacyDerived.model.cases?.[0]?.timeSeries,
    '新旧输入必须派生出一致的 timeSeries',
  )
  assert.deepEqual(
    modernDerived.model.cases?.[0]?.groundMotion,
    legacyDerived.model.cases?.[0]?.groundMotion,
    '新旧输入必须派生出一致的 groundMotion',
  )
  const legacyResult = toLegacyResult(await solver.solve(legacyDerived.model))
  const modernResult = toLegacyResult(await solver.solve(modernDerived.model))
  assert.ok(legacyResult.timeHistory, '旧输入必须返回时程结果')
  assert.ok(modernResult.timeHistory, '新输入必须返回时程结果')
  return { legacyResult, modernResult }
}

test(
  '真机对拍（正弦）：旧内联 trig vs 样式 + trig 函数 → 位移历史相对 1e-9 一致',
  { skip: SKIP },
  async (t) => {
    const legacy = columnDocument({
      loadCase: timeHistoryCase({
        loads: [
          {
            target: { member: SEGMENTS, end: 'j' },
            dof: 0,
            kind: 'trig',
            a: -PEAK_LOAD,
            b: 0.25,
            c: 0,
          },
        ],
      }),
    })
    const modern = columnDocument({
      patterns: [NODAL_PATTERN],
      timeFunctions: [{ id: 20, name: '正弦', kind: 'trig', a: 1, b: 0.25, c: 0 }],
      loadCase: timeHistoryCase({
        timeHistoryLoads: [{ pattern: '柱顶时程', function: '正弦', scale: 1 }],
      }),
    })
    const { legacyResult, modernResult } = await solveBoth(legacy, modern)
    assertSameHistory(
      legacyResult.timeHistory!.displacements,
      modernResult.timeHistory!.displacements,
      '位移历史',
    )
    assertSameHistory(
      legacyResult.timeHistory!.velocities ?? [],
      modernResult.timeHistory!.velocities ?? [],
      '速度历史',
    )
  },
)

test(
  '真机对拍（表格）：旧内联 table vs 样式 + table 函数 → 位移历史相对 1e-9 一致',
  { skip: SKIP },
  async (t) => {
    const tablePoints = [
      { t: 0, a: 0 },
      { t: 0.02, a: 1 },
      { t: 0.05, a: -1 },
      { t: 0.1, a: 0 },
    ]
    const legacy = columnDocument({
      loadCase: timeHistoryCase({
        loads: [
          {
            target: { member: SEGMENTS, end: 'j' },
            dof: 0,
            kind: 'table',
            points: tablePoints.map((point) => ({ t: point.t, a: point.a * -PEAK_LOAD })),
          },
        ],
      }),
    })
    const modern = columnDocument({
      patterns: [NODAL_PATTERN],
      timeFunctions: [{ id: 21, name: '记录', kind: 'table', points: tablePoints }],
      loadCase: timeHistoryCase({
        timeHistoryLoads: [{ pattern: '柱顶时程', function: '记录', scale: 1 }],
      }),
    })
    const { legacyResult, modernResult } = await solveBoth(legacy, modern)
    assertSameHistory(
      legacyResult.timeHistory!.displacements,
      modernResult.timeHistory!.displacements,
      '位移历史',
    )
  },
)

test(
  '真机对拍（地面加速度）：旧内联 groundMotion vs 地面加速度函数 → 位移历史相对 1e-9 一致',
  { skip: SKIP },
  async (t) => {
    const legacy = columnDocument({
      loadCase: timeHistoryCase({
        groundMotion: { dof: 'UX', kind: 'trig', a: 2, b: 0.2, c: 0.1 },
      }),
    })
    const modern = columnDocument({
      timeFunctions: [{ id: 22, name: '地震波', kind: 'trig', a: 1, b: 0.2, c: 0.1 }],
      loadCase: timeHistoryCase({
        groundMotionFunction: { dof: 'UX', function: '地震波', scale: 2 },
      }),
    })
    const { legacyResult, modernResult } = await solveBoth(legacy, modern)
    assertSameHistory(
      legacyResult.timeHistory!.displacements,
      modernResult.timeHistory!.displacements,
      '地面加速度位移历史',
    )
    assert.equal(modernResult.timeHistory!.groundMotion?.dof, legacyResult.timeHistory!.groundMotion?.dof)
    assert.equal(modernResult.timeHistory!.groundMotion?.kind, legacyResult.timeHistory!.groundMotion?.kind)
  },
)
