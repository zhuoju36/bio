/**
 * 真机集成：反应谱逐模端力 / 支座反力（ADR-0075）。
 *
 * 两条真实内核路径都要验证：
 *  - WASM：刚安装的 `@building-in-one/fem-wasm@0.3.2`（`solveModalWithForces`）；
 *  - 原生：`FEMRS_SIDECAR_BIN` 或本地 `fem-rs/target/debug/femrs`（0.3.2，
 *    握手 `features` 含 `modal.mode-forces`）。
 *
 * 找不到对应产物时跳过；显式设了 `FEMRS_SIDECAR_BIN` 但路径不存在时失败
 * （与既有集成测试同一口径）。真实数值只断言契约与「非空、有限、非零」，
 * 不把某一版内核的具体数值写成黄金值。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  AnalysisCase,
  AnalysisModel,
  SpectrumOutcome,
} from '@building-in-one/bio-struct-analysis'

import { FemrsNativeBackend } from './backend-native.ts'
import type { FemrsBackend } from './backend.ts'
import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

// ── WASM：优先显式 FEMRS_MODULE（如 Cross-Repo WASM Integration），再查已安装 @building-in-one/fem-wasm ──
const WASM_ENV = process.env['FEMRS_MODULE']?.trim()
const WASM_CANDIDATES = [
  ...(WASM_ENV ? [resolve(process.cwd(), WASM_ENV)] : []),
  resolve(HERE, '../../bio-bundle-struct/node_modules/@building-in-one/fem-wasm/femrs.js'),
  resolve(process.cwd(), 'packages/bio-bundle-struct/node_modules/@building-in-one/fem-wasm/femrs.js'),
  resolve(HERE, '../node_modules/@building-in-one/fem-wasm/femrs.js'),
  resolve(HERE, '../../../node_modules/@building-in-one/fem-wasm/femrs.js'),
  resolve(process.cwd(), 'node_modules/@building-in-one/fem-wasm/femrs.js'),
]
const WASM_PATH = WASM_CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP_WASM = WASM_PATH === undefined
  ? '未找到已安装的 @building-in-one/fem-wasm 产物（需要 0.3.2+，带 solveModalWithForces）'
  : false

// ── 原生：与 native-e2e 同一套候选路径 ───────────────────────────────────
const ENV = process.env['FEMRS_SIDECAR_BIN']
const ENV_PATH = ENV === undefined || ENV === '' ? undefined : resolve(process.cwd(), ENV)
if (ENV_PATH !== undefined && !existsSync(ENV_PATH)) {
  throw new Error(`FEMRS_SIDECAR_BIN 指向的 femrs 二进制不存在: ${ENV_PATH}`)
}
const NATIVE_CANDIDATES = [
  ...(ENV_PATH === undefined ? [] : [ENV_PATH]),
  resolve(HERE, '../../../../fem-rs/target/debug/femrs'),
  resolve(HERE, '../../../../../fem-rs/target/debug/femrs'),
  resolve(process.cwd(), 'fem-rs/target/debug/femrs'),
  resolve(process.cwd(), '../fem-rs/target/debug/femrs'),
]
const NATIVE_PATH = NATIVE_CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP_NATIVE = NATIVE_PATH === undefined
  ? '未找到原生 femrs 二进制（先构建 fem-rs 0.3.2，或设 FEMRS_SIDECAR_BIN）'
  : false

function wasmSolver(): FemrsSolver {
  if (WASM_PATH === undefined) throw new Error('未找到 WASM 产物')
  return new FemrsSolver({ load: createNodeLoader({ modulePath: WASM_PATH }) })
}

function withDensity(model: AnalysisModel, density = 7850): AnalysisModel {
  return {
    ...model,
    elements: model.elements.map((element) => ({
      ...element,
      props: { ...element.props, density, material: '钢' },
    })),
  }
}

/** 沿全局 X 的悬臂梁（300×600 矩形截面）。 */
function beamAlongX(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, -1, 0], hDir: [0, 0, 1] },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
  }
}

/** 4 梁 + 1 板（共用角点）：端力表同时含局部 12 元组与全局 24 元组。 */
function beamAndPlate(): AnalysisModel {
  const nodes: AnalysisModel['nodes'] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [1, 0, 0] },
    { id: 3, coords: [1, 1, 0] },
    { id: 4, coords: [0, 1, 0] },
  ]
  const xBeamProps = { E: 3.0e10, b: 0.3, h: 0.6, bDir: [0, -1, 0], hDir: [0, 0, 1] }
  const yBeamProps = { E: 3.0e10, b: 0.3, h: 0.6, bDir: [1, 0, 0], hDir: [0, 0, 1] }
  return {
    dofs: 6,
    nodes,
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: xBeamProps },
      { id: 2, type: 'frame3d', nodes: [2, 3], props: yBeamProps },
      { id: 3, type: 'frame3d', nodes: [3, 4], props: xBeamProps },
      { id: 4, type: 'frame3d', nodes: [4, 1], props: yBeamProps },
      {
        id: 5,
        type: 'shell4',
        nodes: [1, 2, 3, 4],
        props: { E: 3.0e10, nu: 0.3, thickness: 0.02 },
      },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111111 },
    ],
  }
}

/** 给模型补模态 + 反应谱工况（质量来自材料密度）。 */
function withModalAndSpectrum(base: AnalysisModel): AnalysisModel {
  const dense = withDensity(base)
  const modalCase: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 2, massSource: 'dead', method: 'eigen' },
  }
  const spectrumCase: AnalysisCase = {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      spectrum: {
        kind: 'inline',
        points: [
          { period: 0.1, value: 2 },
          { period: 2, value: 0.5 },
        ],
        valueKind: 'acceleration',
        interpolation: 'linear',
      },
      combination: 'srss',
      damping: 0.05,
      maxModes: 2,
      directions: [
        {
          dir: 0,
          spectrum: {
            points: [
              { period: 0.1, value: 2 },
              { period: 2, value: 0.5 },
            ],
            interpolation: 'linear',
            kind: 'acceleration',
          },
        },
      ],
    },
  }
  return { ...dense, cases: [modalCase, spectrumCase] }
}

function requireSpectrum(outcome: Awaited<ReturnType<FemrsSolver['solveCase']>>): SpectrumOutcome {
  assert.equal(outcome.kind, 'response-spectrum')
  if (outcome.kind !== 'response-spectrum') throw new Error('unreachable')
  return outcome.responseSpectrum
}

function assertFrameAmplitude(spectrum: SpectrumOutcome): void {
  assert.equal(spectrum.byDirection.length, 1)
  const amplitude = spectrum.byDirection[0]!.amplitude
  assert.ok(amplitude.endForces, '应给出端力幅值（逐模端力已接入）')
  assert.ok(amplitude.reactions, '应给出反力幅值（逐模反力已接入）')
  assert.deepEqual(Array.from(amplitude.endForces!.elementIds), [1])
  assert.deepEqual(Array.from(amplitude.endForces!.offsets), [0, 12])
  assert.deepEqual(amplitude.endForces!.bases, ['local'])
  assert.deepEqual(amplitude.endForces!.types, ['frame3d'])
  assert.equal(amplitude.endForces!.values.length, 12)
  const values = Array.from(amplitude.endForces!.values)
  assert.ok(values.every((value) => Number.isFinite(value)), '端力幅值必须有限')
  assert.ok(values.some((value) => value > 0), '真实端力幅值应非空/非零')
  const reactions = Array.from(amplitude.reactions!)
  assert.equal(reactions.length, 12)
  assert.ok(reactions.every((value) => Number.isFinite(value)), '反力幅值必须有限')
  assert.ok(reactions.some((value) => value > 0), '真实反力幅值应非空/非零')
  assert.ok((amplitude.reactionDofs?.length ?? 0) > 0, '应报告有效反力自由度')
  assert.ok(
    !amplitude.omissions.some(
      (item) => item.quantity === 'end-forces' || item.quantity === 'reactions',
    ),
    `完整内核不应把端力/反力列为缺项：${JSON.stringify(amplitude.omissions)}`,
  )
  assert.ok(spectrum.amplitude.endForces, '多方向合成也应给出端力幅值')
  assert.ok(spectrum.amplitude.reactions, '多方向合成也应给出反力幅值')
}

test(
  '真机（WASM 0.3.2）：反应谱逐模力给出非空端力/反力幅值，单梁 bases/types 正确',
  { skip: SKIP_WASM },
  async () => {
    const solver = wasmSolver()
    const outcome = await solver.solveCase(
      withModalAndSpectrum(beamAlongX()),
      '反应谱',
    )
    assertFrameAmplitude(requireSpectrum(outcome))
  },
)

test(
  '真机（WASM 0.3.2）：混合梁+板模型逐单元给出不同 bases/types（不假设统一 12 元组）',
  { skip: SKIP_WASM },
  async () => {
    const solver = wasmSolver()
    const outcome = await solver.solveCase(
      withModalAndSpectrum(beamAndPlate()),
      '反应谱',
    )
    const spectrum = requireSpectrum(outcome)
    const amplitude = spectrum.byDirection[0]!.amplitude
    assert.ok(amplitude.endForces, '混合模型应给出端力幅值')
    assert.deepEqual(Array.from(amplitude.endForces!.elementIds), [1, 2, 3, 4, 5])
    assert.deepEqual(Array.from(amplitude.endForces!.offsets), [0, 12, 24, 36, 48, 72])
    assert.deepEqual(amplitude.endForces!.bases, [
      'local',
      'local',
      'local',
      'local',
      'global',
    ])
    assert.deepEqual(amplitude.endForces!.types, [
      'frame3d',
      'frame3d',
      'frame3d',
      'frame3d',
      'shell4',
    ])
    assert.equal(amplitude.endForces!.values.length, 72)
    assert.ok(
      Array.from(amplitude.endForces!.values).some((value) => value > 0),
      '真实端力幅值应非空/非零',
    )
    assert.ok(amplitude.reactions, '混合模型也应给出反力幅值')
    assert.ok(
      !amplitude.omissions.some(
        (item) => item.quantity === 'end-forces' || item.quantity === 'reactions',
      ),
      `完整内核不应把端力/反力列为缺项：${JSON.stringify(amplitude.omissions)}`,
    )
  },
)

function nativeSolver(): { solver: FemrsSolver; close(): Promise<void> } {
  if (NATIVE_PATH === undefined) throw new Error('未找到原生 femrs 二进制')
  const native = new FemrsNativeBackend({ binaryPath: NATIVE_PATH })
  const backends: FemrsBackend[] = [native]
  return {
    solver: new FemrsSolver({ backends, backendPolicy: 'native' }),
    close: () => native.close(),
  }
}

test(
  '真机（原生 0.3.2）：RSA 经 includeModeForces 得到非空端力/反力幅值',
  { skip: SKIP_NATIVE },
  async () => {
    const harness = nativeSolver()
    try {
      const result = await harness.solver.solve(withModalAndSpectrum(beamAlongX()))
      assert.equal(result.provenance.backend, 'native')
      assertFrameAmplitude(requireSpectrum(result.cases['反应谱']!))
    } finally {
      await harness.close()
    }
  },
)

test(
  '真机（原生 0.3.2）：混合模型 meta.elementTypes/elementBases 与模型派生口径一致并通过校验',
  { skip: SKIP_NATIVE },
  async () => {
    const harness = nativeSolver()
    try {
      const result = await harness.solver.solve(withModalAndSpectrum(beamAndPlate()))
      assert.equal(result.provenance.backend, 'native')
      const spectrum = requireSpectrum(result.cases['反应谱']!)
      const amplitude = spectrum.byDirection[0]!.amplitude
      assert.ok(amplitude.endForces, '混合模型应给出端力幅值')
      assert.deepEqual(amplitude.endForces!.bases, [
        'local',
        'local',
        'local',
        'local',
        'global',
      ])
      assert.deepEqual(amplitude.endForces!.types, [
        'frame3d',
        'frame3d',
        'frame3d',
        'frame3d',
        'shell4',
      ])
      assert.deepEqual(Array.from(amplitude.endForces!.offsets), [0, 12, 24, 36, 48, 72])
    } finally {
      await harness.close()
    }
  },
)
