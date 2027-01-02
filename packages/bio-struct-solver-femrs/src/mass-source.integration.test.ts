import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { STANDARD_GRAVITY } from '@building-in-one/bio-struct-analysis'
import type { AnalysisModel, Load, LoadPattern, MassSourceDef } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection, rectSurfaceSection } from './test-support.ts'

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
      frameSections: [rectFrameSection('sec-2', 'S', 'mat-3', B, H)],
      surfaceSections: [],
      solidSections: [],
      materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E, density: DENSITY })],
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: 'sec-2',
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

/* ───────────────── 线 / 面荷载 → 质量（P105） ───────────────── */

/** 荷载样式规格：名字 + 荷载（用于本节的线 / 面荷载用例）。 */
interface PatternSpec {
  readonly name: string
  readonly loads: readonly Load[]
}

/** 悬臂框架文档：一根 6 m 的 frame，材料有密度。 */
function frameDocument(options: {
  readonly patterns?: readonly PatternSpec[]
  readonly massSource: Omit<MassSourceDef, 'id' | 'name'>
}): StructModel {
  const patterns: LoadPattern[] | undefined =
    options.patterns === undefined
      ? undefined
      : options.patterns.map((pattern, index) => ({
          id: 20 + index,
          name: pattern.name,
          kind: 'dead',
          loads: [...pattern.loads],
        }))
  return {
    name: '线荷载转质量',
    frameSections: [rectFrameSection('sec-2', 'S', 'mat-3', B, H)],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E, density: DENSITY })],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [0, 0, 0],
          [LENGTH, 0, 0],
        ],
      },
    ],
    ...(patterns === undefined ? {} : { patterns }),
    massSources: [{ id: 10, name: '源', ...options.massSource }],
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 2, method: 'eigen', massSourceName: '源' },
      },
    ],
  }
}

/** 文档 → 只留一个轴向自由度的模型（根固定、端部只放开 UX）。 */
function axialFromDocument(document: StructModel): AnalysisModel {
  const derived = new StructModelStore(document).derive()
  return {
    ...derived.model,
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 2, fixed: 0b111110 },
    ],
  }
}

test(
  '集成：线荷载 global-Z → 两端各一半质量，频率与端点附加质量一致',
  { skip: SKIP },
  async (t) => {
    // 线荷载集度取整，便于断言；合力 = |q|×L = 60000 N，两端各一半。
    const q = -10000
    const half = (Math.abs(q) * LENGTH) / STANDARD_GRAVITY / 2
    const addedMass = half
    const addedBase = axialFromDocument(
      frameDocument({ massSource: { selfWeight: false } }),
    )
    const added: AnalysisModel = {
      ...addedBase,
      nodes: addedBase.nodes.map((node) =>
        node.id === 2
          ? { ...node, mass: [addedMass, 0, 0, 0, 0, 0] as const }
          : node,
      ),
    }
    const fromLine = axialFromDocument(
      frameDocument({
        patterns: [
          { name: '隔墙线荷载', loads: [{ kind: 'line', member: 1, direction: 'global-Z', q }] },
        ],
        massSource: { selfWeight: false, loadPatterns: [{ pattern: '隔墙线荷载' }] },
      }),
    )
    assert.deepEqual(fromLine.cases?.[0]?.massSource?.nodalMasses, [
      { node: 1, values: [half, half, half, 0, 0, 0] },
      { node: 2, values: [half, half, half, 0, 0, 0] },
    ])

    const addedFrequency = await firstFrequency(added)
    const lineFrequency = await firstFrequency(fromLine)
    t.diagnostic(
      `端点附加质量 ${addedFrequency.toFixed(6)} Hz，线荷载转质量 ${lineFrequency.toFixed(6)} Hz`,
    )
    assert.ok(
      Math.abs(lineFrequency - addedFrequency) / addedFrequency < 1e-12,
      `线荷载两端均分后端部质量应等于 ${addedMass} kg，频率应逐位一致；` +
        `实际 ${lineFrequency} vs ${addedFrequency}`,
    )
  },
)

test(
  '集成：面荷载 global-Z → 角点均分质量，频率与角点附加质量一致',
  { skip: SKIP },
  async (t) => {
    const SLAB_AREA = 6 * 4
    const SLAB_CORNERS = [
      [0, 0, 0],
      [6, 0, 0],
      [6, 4, 0],
      [0, 4, 0],
    ] as const
    const slabDocumentOf = (options: {
      readonly patterns?: readonly PatternSpec[]
      readonly massSource: Omit<MassSourceDef, 'id' | 'name'>
    }): StructModel => {
      const patterns: LoadPattern[] | undefined =
        options.patterns === undefined
          ? undefined
          : options.patterns.map((pattern, index) => ({
              id: 20 + index,
              name: pattern.name,
              kind: 'dead',
              loads: [...pattern.loads],
            }))
      return {
        name: '面荷载转质量',
        frameSections: [],
        surfaceSections: [rectSurfaceSection('sec-7', '板 t=200', 'mat-3', 0.2)],
        solidSections: [],
        materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E, density: DENSITY })],
        members: [
          {
            id: 4,
            kind: 'surface',
            sectionId: 'sec-7',
            points: [SLAB_CORNERS[0], SLAB_CORNERS[2]],
            corners: SLAB_CORNERS,
          },
        ],
        ...(patterns === undefined ? {} : { patterns }),
        massSources: [{ id: 10, name: '源', ...options.massSource }],
        loadCases: [
          {
            name: '模态',
            type: 'modal',
            spec: { type: 'modal', numModes: 2, method: 'eigen', massSourceName: '源' },
          },
        ],
      }
    }
    /** 三边固定、只放开对角角点（构件 j 端）的 UZ；质量只在该自由度上有效。 */
    const slabModelOf = (document: StructModel): AnalysisModel => {
      const derived = new StructModelStore(document).derive()
      return {
        ...derived.model,
        restraints: derived.model.nodes.map((node) => ({
          node: node.id,
          // corners[2] = (6,4,0) 派生为结点 3；其余全固定。
          fixed: node.id === 3 ? 0b111011 : 0b111111,
        })),
      }
    }

    // 面荷载集度取整：合力 = |q|×面积 = 24000 N，4 个角点均分。
    const q = -1000
    const cornerMass = (Math.abs(q) * SLAB_AREA) / STANDARD_GRAVITY / 4
    const addedBase = slabModelOf(slabDocumentOf({ massSource: { selfWeight: false } }))
    const added: AnalysisModel = {
      ...addedBase,
      nodes: addedBase.nodes.map((node) =>
        node.id === 3 ? { ...node, mass: [0, 0, cornerMass, 0, 0, 0] as const } : node,
      ),
    }
    // 面荷载合力 = |q|×面积；4 个角点均分，每点 cornerMass。
    const fromSurface = slabModelOf(
      slabDocumentOf({
        patterns: [
          { name: '楼面恒载', loads: [{ kind: 'surface', member: 4, direction: 'global-Z', q }] },
        ],
        massSource: { selfWeight: false, loadPatterns: [{ pattern: '楼面恒载' }] },
      }),
    )
    const masses = fromSurface.cases?.[0]?.massSource?.nodalMasses ?? []
    assert.equal(masses.length, 4, '四个角点各一份质量')
    for (const entry of masses) {
      assert.deepEqual(entry.values, [cornerMass, cornerMass, cornerMass, 0, 0, 0])
    }

    const addedFrequency = await firstFrequency(added)
    const surfaceFrequency = await firstFrequency(fromSurface)
    t.diagnostic(
      `角点附加质量 ${addedFrequency.toFixed(6)} Hz，面荷载转质量 ${surfaceFrequency.toFixed(6)} Hz`,
    )
    assert.ok(
      Math.abs(surfaceFrequency - addedFrequency) / addedFrequency < 1e-12,
      `面荷载角点均分后自由角点质量应等于 ${cornerMass} kg；` +
        `实际 ${surfaceFrequency} vs ${addedFrequency}`,
    )
  },
)

/* ───────────────── 转动附加质量的真实数值对拍（P105） ───────────────── */

/** 只放开端部 RX（扭转）自由度的悬臂。 */
function torsionalModel(options: {
  readonly withDensity: boolean
  readonly rX?: number
}): AnalysisModel {
  const base = axialModel({
    withDensity: options.withDensity,
    ...(options.rX === undefined
      ? {}
      : {
          massSource: {
            selfWeight: options.withDensity,
            nodalMasses: [{ node: 2, values: [0, 0, 0, options.rX, 0, 0] }],
          },
        }),
  })
  return {
    ...base,
    restraints: [
      { node: 1, fixed: 0b111111 },
      // 只放开 RX（bit 3）：固定掩码 = 0b110111。
      { node: 2, fixed: 0b110111 },
    ],
  }
}

test(
  '集成：转动附加质量进入质量矩阵 → 扭转频率 ∝ 1/√J；材料密度不含转动惯量',
  { skip: SKIP },
  async (t) => {
    // 无转动惯量：材料密度只给平动质量，唯一自由的扭转自由度 RX 上质量为 0。
    // fem-rs >= 0.3.7（ADR-0079）显式拒绝零质量自由自由度模态（自由自由度上无有效质量）；
    // 旧版内核（<= 0.3.6）则给出 0 Hz 频率。两种结果均证明材料密度不贡献转动惯量。
    let withoutInertiaError: unknown
    let withoutInertia: number[] | undefined
    try {
      withoutInertia = await solver()
        .solveCase(torsionalModel({ withDensity: true }), '模态')
        .then((outcome) => (outcome.kind === 'modal' ? [...outcome.modal.frequencies] : []))
    } catch (error) {
      withoutInertiaError = error
    }
    if (withoutInertiaError !== undefined) {
      const msg =
        withoutInertiaError instanceof Error
          ? withoutInertiaError.message
          : String(withoutInertiaError)
      assert.match(
        msg,
        /自由自由度上无有效质量/,
        `扭转自由度无质量时内核应报零质量错误，实际错误：${msg}`,
      )
    } else {
      assert.equal(withoutInertia?.length, 1)
      assert.ok(
        Math.abs(withoutInertia?.[0] ?? Number.NaN) < 1e-12,
        `材料密度的 lumped mass 只含平动，扭转自由度无质量时旧内核应给出 0；实际 ${withoutInertia?.[0]}`,
      )
    }

    const frequencyOf = async (rX: number): Promise<number> =>
      firstFrequency(torsionalModel({ withDensity: false, rX }))

    const f100 = await frequencyOf(100)
    const f400 = await frequencyOf(400)
    // 4 倍转动惯量 → 频率 1/2（f = √(k/J)/2π）。
    const ratio = f400 / f100
    t.diagnostic(`J=100: ${f100.toFixed(6)} Hz；J=400: ${f400.toFixed(6)} Hz；比值 ${ratio}`)
    assert.ok(
      Math.abs(ratio - 0.5) < 1e-12,
      `转动惯量 ×4 时频率应精确减半（证明 kg·m² 分量进入质量矩阵）；实际比值 ${ratio}`,
    )

    // 材料密度 + rX 与 selfWeight=false + rX 同频：密度不贡献任何转动惯量。
    const withDensity = await firstFrequency(torsionalModel({ withDensity: true, rX: 100 }))
    t.diagnostic(`密度+rX=${withDensity.toFixed(6)} Hz，无密度+rX=${f100.toFixed(6)} Hz`)
    assert.ok(
      Math.abs(withDensity - f100) / f100 < 1e-12,
      '材料密度不应改变扭转频率（它没有转动惯量项）',
    )
  },
)

test(
  '集成：平动 + 转动附加质量组合分别按 1/√m 与 1/√J 生效',
  { skip: SKIP },
  async (t) => {
    const combinedModel = (options: {
      readonly withDensity: boolean
      readonly mX: number
      readonly rX: number
    }): AnalysisModel => {
      const base = axialModel({
        withDensity: options.withDensity,
        massSource: {
          selfWeight: options.withDensity,
          nodalMasses: [{ node: 2, values: [options.mX, 0, 0, options.rX, 0, 0] }],
        },
      })
      return {
        ...base,
        restraints: [
          { node: 1, fixed: 0b111111 },
          // 同时放开 UX（bit 0）与 RX（bit 3）：固定掩码 = 0b110110。
          { node: 2, fixed: 0b110110 },
        ],
      }
    }
    const frequenciesOf = async (model: AnalysisModel): Promise<number[]> => {
      const outcome = await solver().solveCase(model, '模态')
      return outcome.kind === 'modal' ? [...outcome.modal.frequencies] : []
    }

    const base = await frequenciesOf(
      combinedModel({ withDensity: true, mX: 0, rX: 0 }),
    )
    const combined = await frequenciesOf(
      combinedModel({ withDensity: true, mX: 1000, rX: 100 }),
    )
    assert.equal(combined.length, 2, '放开 UX + RX 后应有两个有限模态')
    const torsionOnly = await firstFrequency(torsionalModel({ withDensity: false, rX: 100 }))
    const expectedAxial =
      Math.sqrt(AXIAL_STIFFNESS / (STRUCTURAL_MASS + 1000)) / (2 * Math.PI)
    const sorted = [...combined].sort((left, right) => left - right)
    t.diagnostic(
      `基础 ${base.map((value) => value.toFixed(4)).join(', ')} Hz；` +
        `组合 ${sorted.map((value) => value.toFixed(4)).join(', ')} Hz；` +
        `理论平动 ${expectedAxial.toFixed(4)} Hz、扭转 ${torsionOnly.toFixed(4)} Hz`,
    )
    const torsional = sorted.find((value) => Math.abs(value - torsionOnly) / torsionOnly < 1e-9)
    const axial = sorted.find((value) => Math.abs(value - expectedAxial) / expectedAxial < 1e-9)
    assert.ok(torsional !== undefined, '组合里应包含与"仅转动"相同的扭转频率')
    assert.ok(axial !== undefined, '组合里的平动频率应按 1/√(m+1000) 下降')
    assert.ok(
      expectedAxial < (base[0] ?? 0),
      '加平动质量后频率必须低于无附加质量的基础频率',
    )

    // 去掉材料密度、只留附加质量：扭转频率不变，平动频率按 1/√(1000) 抬高。
    const withoutDensity = await frequenciesOf(
      combinedModel({ withDensity: false, mX: 1000, rX: 100 }),
    )
    const expectedAxialOnly = Math.sqrt(AXIAL_STIFFNESS / 1000) / (2 * Math.PI)
    const sortedWithout = [...withoutDensity].sort((left, right) => left - right)
    assert.ok(
      sortedWithout.some((value) => Math.abs(value - torsionOnly) / torsionOnly < 1e-9),
      'selfWeight=false 时扭转频率只由 rX 决定，应与仅转动工况一致',
    )
    assert.ok(
      sortedWithout.some(
        (value) => Math.abs(value - expectedAxialOnly) / expectedAxialOnly < 1e-9,
      ),
      `selfWeight=false 时平动质量只有 mX=1000，频率应为 ${expectedAxialOnly} Hz`,
    )
  },
)
