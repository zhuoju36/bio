import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { ElementTypeRegistry, validateAnalysisModel } from '@zhuoju36/bio-struct-analysis'
import type {
  DocumentLoadCase,
  MaterialDef,
  NodalLoad,
  Restraint,
  SectionDef,
  Support,
} from '@zhuoju36/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { DerivationResult, DerivationRules } from './derive.ts'
import type { StructModel } from './model.ts'
import { StructModelStore } from './store.ts'

/**
 * T4b：派生补齐 **IR 全域**（支座 → restraints、荷载 → forces/elementLoads、
 * 组合 → combinations）。
 *
 * 每个夹具都带截面/材料定义（ADR-0017 §六 的引用化），构件只给 `sectionId` /
 * `materialId`；支座与荷载锚在**构件端点**上（ADR-0017 §七），派生按 `nodeKey`
 * 落到已派生结点。冲突与不支持项一律显式失败——少一个边界条件或一组荷载的结果
 * 会"看起来正常"却偏小，这正是本文件要防的错误。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

/* ─────────────────────────── 夹具 ─────────────────────────── */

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

/**
 * 门式刚架：两根柱（id 1/2）+ 一根梁（id 3）。
 *
 * 结点：1 = 左柱脚、2 = 左柱顶（= 梁 i）、3 = 右柱脚、4 = 右柱顶（= 梁 j）。
 * 「梁 i 与柱 j 落在同一物理结点」正是冲突检测要用的情形。
 */
function frame(extra: Partial<StructModel> = {}): StructModel {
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
    ...extra,
  }
}

function support(
  id: number,
  member: number,
  end: 'i' | 'j',
  preset: Support['preset'],
  extra: Partial<Support> = {},
): Support {
  return { id, target: { kind: 'member-end', member, end }, preset, ...extra }
}

function loadCase(id: number, name: string, loads: DocumentLoadCase['loads']): DocumentLoadCase {
  return { id, name, kind: 'dead', loads }
}

function nodal(
  member: number,
  end: 'i' | 'j',
  components: NodalLoad['components'],
): NodalLoad {
  return { kind: 'nodal', member, end, components }
}

/** 结点 id：某构件的 i/j 端对应的分析结点。 */
function nodeAt(result: DerivationResult, member: number, end: 'i' | 'j'): number {
  const nodes = result.memberToNodes.get(member)
  const node = nodes?.[end === 'i' ? 0 : nodes.length - 1]
  if (node === undefined) throw new Error(`构件 ${member} 没有派生结点`)
  return node
}

/** femrs 的单元能力声明：qy/qz 两个横向均布分量。 */
function femrsRegistry(): ElementTypeRegistry {
  const registry = new ElementTypeRegistry()
  registry.register({
    id: 'frame3d',
    nodeCount: 2,
    loadComponents: 6,
    supportedLoadComponents: [1, 2],
    requiredProps: ['E', 'b', 'h', 'bDir', 'hDir'],
  })
  return registry
}

function restraintsOf(result: DerivationResult): readonly Restraint[] {
  return result.model.restraints ?? []
}

/* ─────────────────────────── 支座 → restraints ─────────────────────────── */

test('支座：fixed / pinned / roller 三种预设映射成契约掩码', () => {
  const result = deriveAnalysisModel(
    frame({
      supports: [
        support(8, 1, 'i', 'fixed'),
        support(9, 2, 'i', 'pinned'),
        support(10, 3, 'i', 'roller'),
      ],
    }),
  )
  const fixedByNode = new Map(restraintsOf(result).map((restraint) => [restraint.node, restraint.fixed]))
  assert.equal(restraintsOf(result).length, 3)
  assert.equal(fixedByNode.get(nodeAt(result, 1, 'i')), 0b111111)
  assert.equal(fixedByNode.get(nodeAt(result, 2, 'i')), 0b111)
  assert.equal(fixedByNode.get(nodeAt(result, 3, 'i')), 0b100)
})

test('支座：给了 fixed 时以 fixed 为准，不被 preset 覆盖', () => {
  const result = deriveAnalysisModel(
    frame({ supports: [support(8, 1, 'i', 'pinned', { fixed: 0b111111 })] }),
  )
  const restraint = restraintsOf(result)[0]
  assert.ok(restraint)
  assert.equal(restraint.fixed, 0b111111, 'fixed 是 IR 的机械量，给出了就用它')
})

test('支座：springs 转到 Restraint.springs，fixed 为 0', () => {
  const springs = [1e6, 0, 2e6, 0, 0, 3e5] as const
  const result = deriveAnalysisModel(
    frame({ supports: [support(8, 1, 'i', 'spring', { springs })] }),
  )
  const restraint = restraintsOf(result)[0]
  assert.ok(restraint)
  assert.equal(restraint.fixed, 0, 'spring 预设不固定任何自由度')
  assert.deepEqual(restraint.springs, [...springs])
})

test('支座：spring 预设缺少 springs 时显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(frame({ supports: [support(8, 1, 'i', 'spring')] })),
    /没有给出 springs/,
  )
})

test('支座：settlement 显式拒绝，并说明 IR 没有对应字段', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          supports: [support(8, 1, 'i', 'fixed', { settlement: [0, 0, -0.01, 0, 0, 0] })],
        }),
      ),
    /settlement[\s\S]*IR 的 Restraint \*\*没有沉降字段\*\*/,
  )
})

test('支座：锚定在不存在的构件上时显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(frame({ supports: [support(8, 999, 'i', 'fixed')] })),
    /不存在的构件 999/,
  )
})

test('支座：不支持的锚定目标种类显式失败（joint 尚未进入契约）', () => {
  const malformed = {
    id: 8,
    target: { kind: 'joint', joint: 1 },
    preset: 'fixed',
  } as unknown as Support
  assert.throws(
    () => deriveAnalysisModel(frame({ supports: [malformed] })),
    /只支持 member-end/,
  )
})

test('支座：同一物理结点上的两处声明显式失败（ADR-0017 §七）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          supports: [support(8, 1, 'j', 'fixed'), support(9, 3, 'i', 'fixed')],
        }),
      ),
    /support-target-duplicate[\s\S]*支座 8（构件 1, j 端）[\s\S]*支座 9（构件 3, i 端）/,
  )
})

test('支座：未注册的 preset 显式失败并列出可用值', () => {
  const malformed = { ...support(8, 1, 'i', 'fixed'), preset: 'hinged' } as unknown as Support
  assert.throws(
    () => deriveAnalysisModel(frame({ supports: [malformed] })),
    /不被派生识别[\s\S]*fixed \/ pinned \/ roller \/ one-way \/ spring/,
  )
})

test('支座：固定掩码超出 6 位时显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(frame({ supports: [support(8, 1, 'i', 'fixed', { fixed: 64 })] })),
    /必须是 0–63 的整数/,
  )
})

test('支座：掩码位宽超出模型自由度时显式失败（不做静默截断）', () => {
  const rules: DerivationRules = { ...DEFAULT_RULES, dofs: 3, fingerprint: 'test/dofs3' }
  assert.throws(
    () => deriveAnalysisModel(frame({ supports: [support(8, 1, 'i', 'fixed')] }), rules),
    /位宽超出模型自由度 dofs=3/,
  )
})

/* ─────────────────────── 荷载 → forces / elementLoads ─────────────────────── */

test('结点荷载：fx/fy/fz/mx/my/mz 依次映射到自由度 0..5，符号保留', () => {
  const result = deriveAnalysisModel(
    frame({
      loadCases: [
        loadCase(10, '恒载', [
          nodal(1, 'j', { fx: 1, fy: -2, fz: 3, mx: -4, my: 5, mz: -6 }),
        ]),
      ],
    }),
  )
  const forces = result.model.loadCases?.[0]?.forces ?? []
  assert.deepEqual(
    forces.map((force) => [force.node, force.dof, force.value]),
    [
      [nodeAt(result, 1, 'j'), 0, 1],
      [nodeAt(result, 1, 'j'), 1, -2],
      [nodeAt(result, 1, 'j'), 2, 3],
      [nodeAt(result, 1, 'j'), 3, -4],
      [nodeAt(result, 1, 'j'), 4, 5],
      [nodeAt(result, 1, 'j'), 5, -6],
    ],
  )
})

test('结点荷载：同一工况内多个结点的荷载叠加进 forces', () => {
  const result = deriveAnalysisModel(
    frame({
      loadCases: [
        loadCase(10, '恒载', [nodal(1, 'i', { fz: -10_000 }), nodal(2, 'i', { fz: -20_000 })]),
      ],
    }),
  )
  const forces = result.model.loadCases?.[0]?.forces ?? []
  assert.equal(forces.length, 2)
  assert.deepEqual(
    forces.map((force) => force.value),
    [-10_000, -20_000],
  )
  assert.notEqual(forces[0]!.node, forces[1]!.node, '两个柱脚是不同的物理结点')
})

test('结点荷载：同一物理结点重复声明显式失败，消息列出合力与（构件, 端）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          loadCases: [
            loadCase(10, '恒载', [
              nodal(1, 'j', { fz: -10_000 }),
              nodal(3, 'i', { fz: -20_000 }),
            ]),
          ],
        }),
      ),
    /nodal-load-conflict[\s\S]*\(构件 1, j 端\)[\s\S]*\(构件 3, i 端\)[\s\S]*合力[\s\S]*-30000/,
  )
})

test('结点荷载：非零分量超出 dofs 时显式拒绝；零分量可以截断', () => {
  const rules: DerivationRules = { ...DEFAULT_RULES, dofs: 3, fingerprint: 'test/dofs3' }
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({ loadCases: [loadCase(10, '恒载', [nodal(1, 'i', { fz: -1, mx: 5 })])] }),
        rules,
      ),
    /load-dof-out-of-range[\s\S]*mx=5[\s\S]*dofs=3/,
  )

  const truncated = deriveAnalysisModel(
    frame({ loadCases: [loadCase(10, '恒载', [nodal(1, 'i', { fz: -1, mx: 0 })])] }),
    rules,
  )
  assert.deepEqual(
    (truncated.model.loadCases?.[0]?.forces ?? []).map((force) => force.dof),
    [2],
    '值为 0 的不可用分量不产生荷载，也就不算"截断掉一个真实荷载"',
  )
})

test('结点荷载：六个分量全为空或全零时显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(frame({ loadCases: [loadCase(10, '恒载', [nodal(1, 'i', { fx: 0 })])] })),
    /nodal-load-empty/,
  )
})

test('线荷载：local-z / local-y 映射到正确的单元与局部分量下标', () => {
  const result = deriveAnalysisModel(
    frame({
      loadCases: [
        loadCase(10, '恒载', [
          { kind: 'line', member: 3, direction: 'local-z', q: -8000 },
          { kind: 'line', member: 3, direction: 'local-y', q: 2000 },
        ]),
      ],
    }),
  )
  const elementLoads = result.model.loadCases?.[0]?.elementLoads ?? []
  const element = result.memberToElement.get(3)
  assert.equal(elementLoads.length, 2)
  assert.ok(elementLoads.every((load) => load.element === element))
  assert.deepEqual(elementLoads[0]!.components, [0, 0, -8000, 0, 0, 0])
  assert.deepEqual(elementLoads[1]!.components, [0, 2000, 0, 0, 0, 0])
})

test('线荷载：全局方向显式失败（派生层拿不到单元局部轴）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          loadCases: [
            loadCase(10, '恒载', [{ kind: 'line', member: 3, direction: 'global-Z', q: -8000 }]),
          ],
        }),
      ),
    /line-load-direction-unsupported[\s\S]*全局方向[\s\S]*local-x \/ local-y \/ local-z/,
  )
})

test('线荷载：作用在不存在的构件上时显式失败', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          loadCases: [
            loadCase(10, '恒载', [{ kind: 'line', member: 999, direction: 'local-z', q: -1 }]),
          ],
        }),
      ),
    /未派生的构件 999/,
  )
})

test('面荷载：显式失败并说明需要壳单元', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          loadCases: [
            loadCase(10, '恒载', [{ kind: 'surface', member: 3, direction: 'local-z', q: -5 }]),
          ],
        }),
      ),
    /surface-load-unsupported[\s\S]*面荷载需要壳单元/,
  )
})

test('荷载工况：gravity 原样带过，缺省时不写这个键', () => {
  const result = deriveAnalysisModel(
    frame({
      loadCases: [
        { id: 10, name: '恒载', kind: 'dead', gravity: 1.2, loads: [] },
        loadCase(11, '风载', []),
      ],
    }),
  )
  const cases = result.model.loadCases ?? []
  assert.equal(cases[0]?.gravity, 1.2)
  assert.equal('gravity' in (cases[1] ?? {}), false, '未给出 gravity 时不应造一个 0 出来')
})

/* ─────────────────────────── 组合 → combinations ─────────────────────────── */

test('组合：文档层 caseId 映射成 IR 的工况名键', () => {
  const result = deriveAnalysisModel(
    frame({
      loadCases: [loadCase(10, '恒载', []), loadCase(11, '风载', [])],
      loadCombinations: [
        {
          id: 12,
          name: '基本组合',
          kind: 'fundamental',
          factors: [
            { caseId: 10, factor: 1.2 },
            { caseId: 11, factor: 1.4 },
          ],
        },
      ],
    }),
  )
  assert.deepEqual(result.model.combinations, [
    { name: '基本组合', factors: { 恒载: 1.2, 风载: 1.4 } },
  ])
})

test('组合：引用不存在的 caseId 时显式失败', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          loadCases: [loadCase(10, '恒载', [])],
          loadCombinations: [
            { id: 12, name: '基本组合', kind: 'fundamental', factors: [{ caseId: 99, factor: 1 }] },
          ],
        }),
      ),
    /combination-case-missing[\s\S]*不存在的荷载工况 id 99/,
  )
})

test('组合：同一工况重复给系数时显式失败（IR 的记录无法表达）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          loadCases: [loadCase(10, '恒载', [])],
          loadCombinations: [
            {
              id: 12,
              name: '基本组合',
              kind: 'fundamental',
              factors: [
                { caseId: 10, factor: 1.2 },
                { caseId: 10, factor: 1.4 },
              ],
            },
          ],
        }),
      ),
    /combination-factor-duplicate/,
  )
})

/* ─────────────────────────── 自检与端到端 ─────────────────────────── */

test('自检：带支座、荷载与组合的派生结果通过 validateAnalysisModel', () => {
  const result = deriveAnalysisModel(
    frame({
      supports: [support(8, 1, 'i', 'fixed'), support(9, 2, 'i', 'fixed')],
      loadCases: [
        loadCase(10, '恒载', [
          { kind: 'line', member: 3, direction: 'local-z', q: -30_000 },
          nodal(1, 'j', { fx: 20_000 }),
        ]),
        loadCase(11, '活载', [nodal(1, 'i', { fz: -5000 })]),
      ],
      loadCombinations: [
        {
          id: 12,
          name: '基本组合',
          kind: 'fundamental',
          factors: [
            { caseId: 10, factor: 1.2 },
            { caseId: 11, factor: 1.4 },
          ],
        },
      ],
    }),
  )
  const report = validateAnalysisModel(result.model, femrsRegistry())
  assert.deepEqual(report.issues, [])
  assert.equal(result.model.restraints?.length, 2)
  assert.equal(result.model.loadCases?.length, 2)
  assert.equal(result.model.combinations?.length, 1)
})

/* ───────────────────── 端到端：文档 → 派生 → 校验 → femrs ───────────────────── */

/**
 * femrs 的 WASM 产物路径。
 *
 * 它是 femrs 的构建产物（不入库），找不到就**跳过**联调，而不是让整套测试失败；
 * `FEMRS_MODULE` 优先（CI / worktree 用），显式给了却不存在时直接失败——
 * 悄悄跳过会让"我明明指定了模块"变成没有测试。
 */
const ENV_FEMRS = process.env['FEMRS_MODULE']
const ENV_FEMRS_PATH =
  ENV_FEMRS === undefined || ENV_FEMRS === '' ? undefined : resolve(process.cwd(), ENV_FEMRS)
if (ENV_FEMRS_PATH !== undefined && !existsSync(ENV_FEMRS_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_FEMRS_PATH}`)
}
const FEMRS_CANDIDATES = [
  ...(ENV_FEMRS_PATH === undefined ? [] : [ENV_FEMRS_PATH]),
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../../femrs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = FEMRS_CANDIDATES.find((candidate) => existsSync(candidate))

/**
 * 求解器适配层的 dist 产物。
 *
 * 本包的测试**不能静态 import** 求解器包：`bio-struct-solver-femrs` 依赖
 * `bio-struct-model`，静态引用会形成项目引用环。这里用非字面量的动态 import
 * 读取它的构建产物（`tsc -b` 已先行产出），类型由下面的结构接口约束。
 */
const SOLVER_DIST = resolve(HERE, '../../bio-struct-solver-femrs/dist')
const SOLVER_PATH = join(SOLVER_DIST, 'solver.js')
const NODE_LOADER_PATH = join(SOLVER_DIST, 'node-loader.js')
const SOLVER_AVAILABLE = existsSync(SOLVER_PATH) && existsSync(NODE_LOADER_PATH)

const SKIP_E2E =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（设 FEMRS_MODULE，或在其仓库执行 wasm-pack build --target nodejs）'
    : SOLVER_AVAILABLE
      ? false
      : '未找到 bio-struct-solver-femrs 的 dist 产物（先跑 tsc -b）'

interface FemrsSolverModule {
  readonly FemrsSolver: new (options: {
    readonly load: () => unknown
    readonly derivationFingerprint?: string
  }) => {
    solve(model: import('@zhuoju36/bio-struct-analysis').AnalysisModel): Promise<{
      readonly cases: Readonly<
        Record<
          string,
          {
            readonly displacements?: Float64Array
            readonly reactions?: Float64Array
          }
        >
      >
    }>
  }
}

interface NodeLoaderModule {
  createNodeLoader(options: { readonly modulePath: string }): () => unknown
}

/** 某工况的反力数组；没有结果就失败（不是"跳过"）。 */
function reactionsOf(
  cases: Readonly<Record<string, { readonly reactions?: Float64Array }>>,
  name: string,
): Float64Array {
  const reactions = cases[name]?.reactions
  if (reactions === undefined) throw new Error(`工况 ${name} 没有反力结果`)
  return reactions
}

/** 某工况的位移数组。 */
function displacementsOf(
  cases: Readonly<Record<string, { readonly displacements?: Float64Array }>>,
  name: string,
): Float64Array {
  const displacements = cases[name]?.displacements
  if (displacements === undefined) throw new Error(`工况 ${name} 没有位移结果`)
  return displacements
}

/** 按自由度累加反力（`dof` = 0/1/2/3/4/5）。 */
function sumReactions(reactions: Float64Array, dofs: number, dof: number): number {
  let total = 0
  for (let index = dof; index < reactions.length; index += dofs) {
    total += reactions[index] ?? 0
  }
  return total
}

test('端到端：门式刚架走 from(doc) → derive → validate → femrs，支座反力与外荷载平衡', { skip: SKIP_E2E }, async (t) => {
  const femrsPath = FEMRS_PATH
  if (femrsPath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  // 1. 文档：两根柱 + 一根梁、固接柱脚、恒载（梁上 30 kN/m）+ 风载（柱顶 20 kN）。
  //    恒载走**线荷载**、风载走**结点荷载**，正好把两条映射链都带进真实求解。
  const document: StructModel = {
    name: '门式刚架（端到端）',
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
    supports: [support(8, 1, 'i', 'fixed'), support(9, 2, 'i', 'fixed')],
    loadCases: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 3, direction: 'local-z', q: -30_000 }],
      },
      {
        id: 11,
        name: '风载',
        kind: 'wind',
        loads: [nodal(1, 'j', { fx: 20_000 })],
      },
    ],
    loadCombinations: [
      {
        id: 12,
        name: '基本组合',
        kind: 'fundamental',
        factors: [
          { caseId: 10, factor: 1.2 },
          { caseId: 11, factor: 1.4 },
        ],
      },
    ],
  }

  // 2. 走完整文档入口（from 做可开性 + 文档自洽校验），再派生。
  const store = StructModelStore.from(new StructModelStore(document).snapshot())
  const derived = store.derive()
  const model = derived.model

  // 3. 派生结果必须自洽（含 restraints / loadCases / combinations）。
  const report = validateAnalysisModel(model, femrsRegistry())
  assert.deepEqual(report.issues, [])
  assert.equal(model.restraints?.length, 2)
  assert.equal(model.loadCases?.length, 2)
  assert.equal(model.combinations?.length, 1)

  // 4. 真内核求解。动态 import 的是构建产物，见 SOLVER_DIST 的说明。
  const solverModule: FemrsSolverModule = await import(pathToFileURL(SOLVER_PATH).href)
  const nodeLoaderModule: NodeLoaderModule = await import(pathToFileURL(NODE_LOADER_PATH).href)
  const solver = new solverModule.FemrsSolver({
    load: nodeLoaderModule.createNodeLoader({ modulePath: femrsPath }),
    derivationFingerprint: derived.fingerprint,
  })
  const solved = await solver.solve(model)
  const dofs = model.dofs

  // 5. 平衡校验：Σ支座反力 = −Σ外荷载（femrs 的反力是"支座对结构的作用力"）。
  //    恒载总竖向力 = 30 kN/m × 6 m = 180 kN；风载 = +20 kN（全局 X）。
  const deadReactions = reactionsOf(solved.cases, '恒载')
  const windReactions = reactionsOf(solved.cases, '风载')
  const comboReactions = reactionsOf(solved.cases, '基本组合')

  const deadZ = sumReactions(deadReactions, dofs, 2)
  const deadX = sumReactions(deadReactions, dofs, 0)
  const windX = sumReactions(windReactions, dofs, 0)
  const windZ = sumReactions(windReactions, dofs, 2)
  const comboZ = sumReactions(comboReactions, dofs, 2)
  const comboX = sumReactions(comboReactions, dofs, 0)

  const close = (actual: number, expected: number): boolean =>
    Math.abs(actual - expected) <= 1e-8 * Math.max(1, Math.abs(expected))

  t.diagnostic(
    `恒载反力 ΣRz=${deadZ.toFixed(3)} N（外荷载 -180000 N）、ΣRx=${deadX.toExponential(3)} N；` +
      `风载 ΣRx=${windX.toFixed(3)} N（外荷载 +20000 N）、ΣRz=${windZ.toExponential(3)} N；` +
      `组合 ΣRz=${comboZ.toFixed(3)} N（期望 216000）、ΣRx=${comboX.toFixed(3)} N（期望 -28000）`,
  )

  assert.ok(close(deadZ, 180_000), `恒载竖向反力应平衡 180000 N，实际 ${deadZ}`)
  assert.ok(close(deadX, 0), `恒载不应产生水平反力，实际 ${deadX}`)
  assert.ok(close(windX, -20_000), `风载水平反力应平衡 -20000 N，实际 ${windX}`)
  assert.ok(close(windZ, 0), `风载不应产生竖向反力，实际 ${windZ}`)
  assert.ok(close(comboZ, 216_000), `基本组合竖向反力应为 1.2×180000 = 216000 N，实际 ${comboZ}`)
  assert.ok(close(comboX, -28_000), `基本组合水平反力应为 1.4×(-20000) = -28000 N，实际 ${comboX}`)

  // 6. 位移量级：柱顶在 20 kN 风载下应产生毫米级侧移。
  //    组合侧移按线性叠加校验（恒载虽竖向对称，但梁端弯矩会让柱顶产生极小的
  //    水平外扩，不能简单写成 1.4×风载）。
  const topNode = nodeAt(derived, 1, 'j')
  const swayIndex = (topNode - 1) * dofs + 0
  const deadSway = displacementsOf(solved.cases, '恒载')[swayIndex] ?? 0
  const windSway = displacementsOf(solved.cases, '风载')[swayIndex] ?? 0
  const comboSway = displacementsOf(solved.cases, '基本组合')[swayIndex] ?? 0
  t.diagnostic(
    `柱顶侧移：恒载 ${deadSway.toExponential(6)} m、风载 ${windSway.toExponential(6)} m、` +
      `基本组合 ${comboSway.toExponential(6)} m`,
  )
  assert.ok(
    windSway > 1e-3 && windSway < 3e-2,
    `20 kN 风载下柱顶侧移应在 1–30 mm 量级，实际 ${windSway} m`,
  )
  assert.ok(
    Math.abs(comboSway - (1.2 * deadSway + 1.4 * windSway)) <= 1e-9 * Math.abs(windSway),
    `组合位移应按 1.2×恒载 + 1.4×风载 线性叠加：组合 ${comboSway} vs ` +
      `${1.2 * deadSway + 1.4 * windSway}`,
  )
})
