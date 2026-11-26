import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { STANDARD_GRAVITY } from '@zhuoju36/bio-struct-analysis'
import type { AnalysisModel } from '@zhuoju36/bio-struct-analysis'
import { StructModelStore } from '@zhuoju36/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { toLegacyResult } from './test-support.ts'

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
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

const E = 3.0e10
const LENGTH = 6
const B = 0.3
const H = 0.6
const DENSITY = 2500
const AREA = B * H
/** 单元只在轴向受力时，端部质量的"结构等效质量" = ρAL/2（lumped）。 */
const STRUCTURAL_MASS = DENSITY * AREA * LENGTH / 2
const AXIAL_STIFFNESS = (E * AREA) / LENGTH

/**
 * 单自由度轴向模型：一根 frame3d，根端全固定，端部只放开 UX。
 *
 * 这样只有一个自由自由度、质量集中在端部，频率有闭式解 `f = √(k/m)/(2π)`：
 *  - 默认：`m = ρAL/2`；
 *  - 附加质量 `m_add`：`m = ρAL/2 + m_add`；
 *  - `selfWeight=false` + 只给节点质量：`m = m_add`。
 */
function axialModel(options: {
  readonly massSource?: {
    readonly selfWeight: boolean
    readonly nodalMasses: readonly { readonly node: number; readonly values: readonly number[] }[]
  }
  readonly withDensity?: boolean
}): AnalysisModel {
  const { massSource, withDensity = true } = options
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [LENGTH, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: {
          E,
          b: B,
          h: H,
          bDir: [0, 1, 0],
          hDir: [0, 0, 1],
          sameMaterial: true,
          ...(withDensity ? { density: DENSITY } : {}),
        },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      // 端部只放开 UX（其余 5 个自由度固定）：单自由度轴向振动。
      { node: 2, fixed: 0b111110 },
    ],
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 2, massSource: 'dead', method: 'eigen' },
        ...(massSource === undefined ? {} : { massSource }),
      },
    ],
  }
}

function solver(): FemrsSolver {
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
}

async function firstFrequency(model: AnalysisModel): Promise<number> {
  const outcome = await solver().solveCase(model, '模态')
  assert.equal(outcome.kind, 'modal')
  const frequency = outcome.kind === 'modal' ? outcome.modal.frequencies[0] : undefined
  assert.ok(frequency !== undefined && Number.isFinite(frequency), '应得到有限的一阶频率')
  return frequency
}

test(
  '集成：附加质量改变质量矩阵 → 单自由度频率按 1/√(1+m_add/m) 下降',
  { skip: SKIP },
  async (t) => {
    const base = await firstFrequency(axialModel({}))
    const analyticBase = Math.sqrt(AXIAL_STIFFNESS / STRUCTURAL_MASS) / (2 * Math.PI)
    assert.ok(
      Math.abs(base - analyticBase) / analyticBase < 1e-9,
      `默认频率 ${base} 应与 ρAL/2 的闭式解 ${analyticBase} 一致`,
    )

    // 附加质量 = 结构等效质量：f/f0 应为 1/√2。
    const withAdded = await firstFrequency(
      axialModel({
        massSource: {
          selfWeight: true,
          nodalMasses: [{ node: 2, values: [STRUCTURAL_MASS, 0, 0, 0, 0, 0] }],
        },
      }),
    )
    const ratio = withAdded / base
    t.diagnostic(`附加质量 = 结构质量：f₀=${base.toFixed(6)} Hz，f=${withAdded.toFixed(6)} Hz，比值 ${ratio}`)
    assert.ok(
      Math.abs(ratio - 1 / Math.SQRT2) < 1e-9,
      `频率比应为 1/√2=${(1 / Math.SQRT2).toFixed(12)}，实际 ${ratio}`,
    )
  },
)

test(
  '集成：selfWeight=false 时不写材料密度，频率只由附加节点质量决定',
  { skip: SKIP },
  async (t) => {
    // 质量 = 结构等效质量（与默认相同），但**全部来自 addNodalMass**：
    // 这验证了适配层确实按工况把密度清零、并调用了内核 addNodalMass。
    const onlyMass = await firstFrequency(
      axialModel({
        withDensity: false,
        massSource: {
          selfWeight: false,
          nodalMasses: [{ node: 2, values: [STRUCTURAL_MASS, 0, 0, 0, 0, 0] }],
        },
      }),
    )
    const analytic = Math.sqrt(AXIAL_STIFFNESS / STRUCTURAL_MASS) / (2 * Math.PI)
    t.diagnostic(`selfWeight=false + 节点质量：f=${onlyMass.toFixed(6)} Hz，解析 ${analytic.toFixed(6)} Hz`)
    assert.ok(
      Math.abs(onlyMass - analytic) / analytic < 1e-9,
      `频率应等于 √(k/m)/(2π)=${analytic}，实际 ${onlyMass}`,
    )
  },
)

test(
  '集成：文档 NodalLoad 样式经派生转质量（fz/g）后，频率与解析趋势一致',
  { skip: SKIP },
  async (t) => {
    const store = new StructModelStore({
      name: '质量源端到端',
      sections: [{ id: 2, name: 'S', shape: 'rect', params: { b: B, h: H } }],
      materials: [{ id: 3, name: 'C30', kind: 'concrete', E, density: DENSITY }],
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: 2,
          materialId: 3,
          points: [
            [0, 0, 0],
            [LENGTH, 0, 0],
          ],
        },
      ],
      patterns: [
        {
          id: 20,
          name: '设备荷载',
          kind: 'dead',
          loads: [
            {
              kind: 'nodal',
              member: 1,
              end: 'j',
              // 质量 = |fz|/g。取 fz = g×m_add → 附加质量 = m_add。
              components: { fz: -STANDARD_GRAVITY * STRUCTURAL_MASS },
            },
          ],
        },
      ],
      massSources: [
        {
          id: 30,
          name: '设备',
          selfWeight: true,
          loadPatterns: [{ pattern: '设备荷载' }],
        },
      ],
      loadCases: [
        {
          name: '模态',
          type: 'modal',
          spec: { type: 'modal', numModes: 2, method: 'eigen', massSourceName: '设备' },
        },
      ],
    })
    const derived = store.derive()
    const model: AnalysisModel = {
      ...derived.model,
      restraints: [
        { node: 1, fixed: 0b111111 },
        { node: 2, fixed: 0b111110 },
      ],
    }
    const frequency = await firstFrequency(model)
    const expected = Math.sqrt(AXIAL_STIFFNESS / (STRUCTURAL_MASS * 2)) / (2 * Math.PI)
    t.diagnostic(`NodalLoad 转质量：{${frequency}} Hz，解析 {${expected}} Hz`)
    assert.ok(
      Math.abs(frequency - expected) / expected < 1e-8,
      `频率 ${frequency} 应等于 1/√2 倍的基准 ${expected}`,
    )
  },
)

test(
  '集成：时程分析使用同一质量源（selfWeight=false + 节点质量，无材料密度也能算）',
  { skip: SKIP },
  async () => {
    const model = axialModel({
      withDensity: false,
      massSource: {
        selfWeight: false,
        nodalMasses: [{ node: 2, values: [STRUCTURAL_MASS, 0, 0, 0, 0, 0] }],
      },
    })
    const massSource = model.cases?.[0]?.massSource
    const timeHistory: AnalysisModel = {
      ...model,
      cases: [
        {
          name: '时程',
          type: 'time-history',
          spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 1e-4, steps: 50 },
          groundMotion: { dof: 'UX', kind: 'const', a: 1 },
          ...(massSource === undefined ? {} : { massSource }),
        },
      ],
      // 显式把选项放进去：solveCase 从 spec 派生 analysisOptions。
    }
    const outcome = await solver().solveCase(timeHistory, '时程')
    assert.equal(outcome.kind, 'time-history')
    const displacements = outcome.kind === 'time-history' ? outcome.timeHistory.displacements : undefined
    assert.ok(displacements !== undefined && displacements.length > 0, '时程应返回位移历史')
    const flat = (displacements ?? []).flatMap((step) => [...step])
    assert.ok(
      flat.every((value) => Number.isFinite(value)),
      '质量源正确时位移历史应为有限数（缺质量时内核会给出 NaN/Inf）',
    )
    assert.ok(
      flat.some((value) => Math.abs(value) > 0),
      '恒定地面加速度应产生非零位移',
    )
  },
)

test(
  '集成：反应谱分析使用同一质量源（selfWeight=false + 节点质量，无材料密度也能算）',
  { skip: SKIP },
  async () => {
    const model = axialModel({
      withDensity: false,
      massSource: {
        selfWeight: false,
        nodalMasses: [{ node: 2, values: [STRUCTURAL_MASS, 0, 0, 0, 0, 0] }],
      },
    })
    const massSource = model.cases?.[0]?.massSource
    const spectrumModel: AnalysisModel = {
      ...model,
      cases: [
        {
          name: '反应谱',
          type: 'response-spectrum',
          spec: {
            type: 'response-spectrum',
            modalCase: '模态',
            spectrum: {
              kind: 'inline',
              valueKind: 'displacement',
              points: [
                { period: 0.01, value: 0.001 },
                { period: 10, value: 0.001 },
              ],
            },
            combination: 'srss',
            damping: 0.05,
          },
          ...(massSource === undefined ? {} : { massSource }),
        },
      ],
    }
    const outcome = await solver().solveCase(spectrumModel, '反应谱')
    assert.equal(outcome.kind, 'response-spectrum')
    const combined = outcome.kind === 'response-spectrum' ? outcome.responseSpectrum.combined : undefined
    assert.ok(combined !== undefined && combined.length > 0, '反应谱应返回合成位移')
    assert.ok([...combined].every((value) => Number.isFinite(value)), '反应谱结果应为有限数')
    assert.ok(
      [...combined].some((value) => Math.abs(value) > 0),
      '常数位移谱应产生非零响应',
    )
  },
)
