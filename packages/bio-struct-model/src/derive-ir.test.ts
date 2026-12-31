import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  ElementTypeRegistry,
  SHELL4_ELEMENT_TYPE,
  staticResultOf,
  validateAnalysisModel,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisElement,
  CaseOutcome,
  DocumentLoadCase,
  ElementLoad,
  LoadPattern,
  StructMaterial,
  NodalLoad,
  NodalLoadComponents,
  Point3,
  Restraint,
  FrameSection,
  SurfaceSection,
  Support,
} from '@building-in-one/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { DerivationResult, DerivationRules } from './derive.ts'
import type { StructModel } from './model.ts'
import { StructModelStore } from './store.ts'
import { rectSurfaceSection, materialOf, rectFrameSection, circleFrameSection } from './test-support.ts'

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

const COLUMN_SECTION: FrameSection = rectFrameSection('sec-4', '柱 400×400', 'mat-6', 0.4, 0.4)

const BEAM_SECTION: FrameSection = rectFrameSection('sec-5', '梁 300×600', 'mat-6', 0.3, 0.6)

const C30: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })

/** 带质量密度的同一材料：自重要求 density（kg/m³）。 */
const C30_DENSE: StructMaterial = materialOf({
  id: 'mat-6',
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
  density: 2500,
})

/**
 * 门式刚架：两根柱（id 1/2）+ 一根梁（id 3）。
 *
 * 结点：1 = 左柱脚、2 = 左柱顶（= 梁 i）、3 = 右柱脚、4 = 右柱顶（= 梁 j）。
 * 「梁 i 与柱 j 落在同一物理结点」正是冲突检测要用的情形。
 */
function frame(extra: Partial<StructModel> = {}): StructModel {
  return {
    name: '门式刚架',
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-4',
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-4',
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        sectionId: 'sec-5',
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

/**
 * 便捷夹具：一个"单样式工况"。
 *
 * 样式 id 与工况 id 相同（不同实体类型可以同号），样式名 = 工况名 + "样式"。
 * 默认系数 1；需要不同折减时用 `factor` 覆盖。
 */
function single(
  id: number,
  name: string,
  loads: LoadPattern['loads'],
  options: {
    readonly kind?: LoadPattern['kind']
    readonly factor?: number
    readonly selfWeightMultiplier?: number
  } = {},
): { readonly patterns: readonly LoadPattern[]; readonly loadCases: readonly DocumentLoadCase[] } {
  return {
    patterns: [
      {
        id,
        name: `${name}样式`,
        kind: options.kind ?? 'dead',
        loads,
        ...(options.selfWeightMultiplier === undefined
          ? {}
          : { selfWeightMultiplier: options.selfWeightMultiplier }),
      },
    ],
    loadCases: [
      {
        name,
        type: 'linear-static',
        loads: [
          {
            pattern: `${name}样式`,
            ...(options.factor === undefined ? {} : { factor: options.factor }),
          },
        ],
        spec: { type: 'linear-static' },
      },
    ],
  }
}

/** 把多个"单样式工况"夹具拼进同一个模型。 */
function combined(
  ...parts: readonly Pick<StructModel, 'patterns' | 'loadCases'>[]
): Pick<StructModel, 'patterns' | 'loadCases'> {
  return {
    patterns: parts.flatMap((part) => part.patterns ?? []),
    loadCases: parts.flatMap((part) => part.loadCases ?? []),
  }
}

function nodal(
  member: number,
  end: 'i' | 'j',
  components: NodalLoadComponents,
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

/** femrs 的单元能力声明：qx/qy/qz 三个局部平动分量。 */
function femrsRegistry(): ElementTypeRegistry {
  const registry = new ElementTypeRegistry()
  registry.register({
    id: 'frame3d',
    nodeCount: 2,
    loadComponents: 6,
    supportedLoadComponents: [0, 1, 2],
    // 与 femrs 适配层的真实声明保持一致：截面特性有两条来源
    // （properties.A/Iu/Iv/J 或矩形 b/h），二选一由适配层判定，
    // 因此 requiredProps 只声明一定需要的键（T4c）。
    requiredProps: ['E', 'bDir', 'hDir'],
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

test('支座：custom 的 fixed 掩码原样转进 restraints（不依赖预设映射）', () => {
  const result = deriveAnalysisModel(
    frame({
      supports: [
        support(8, 1, 'i', 'custom', { fixed: 0b100001 }),
        support(9, 2, 'i', 'custom', { fixed: 0b111000 }),
      ],
    }),
  )
  const byNode = new Map(restraintsOf(result).map((restraint) => [restraint.node, restraint.fixed]))
  assert.equal(byNode.get(nodeAt(result, 1, 'i')), 0b100001, '仅 uX + rZ')
  assert.equal(byNode.get(nodeAt(result, 2, 'i')), 0b111000, '仅三个转动')
})

test('支座：custom 缺 fixed 显式失败（没有默认映射，不静默按 0 处理）', () => {
  assert.throws(
    () => deriveAnalysisModel(frame({ supports: [support(8, 1, 'i', 'custom')] })),
    /自定义（custom），但没有给出 fixed/,
  )
})

test('支座：custom 固定位 + 同自由度弹簧显式失败；不同自由度允许', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          supports: [support(8, 1, 'i', 'custom', { fixed: 0b000100, springs: [0, 0, 1e6, 0, 0, 0] })],
        }),
      ),
    /自由度 2[\s\S]*既固定又加弹簧/,
  )
  const result = deriveAnalysisModel(
    frame({
      supports: [support(8, 1, 'i', 'custom', { fixed: 0b000001, springs: [0, 0, 1e6, 0, 0, 0] })],
    }),
  )
  const restraint = restraintsOf(result)[0]
  assert.ok(restraint)
  assert.equal(restraint.fixed, 0b000001)
  assert.deepEqual(restraint.springs, [0, 0, 1e6, 0, 0, 0])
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

test('支座：fixed=0 且没有 springs 的空支座显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(frame({ supports: [support(8, 1, 'i', 'fixed', { fixed: 0 })] })),
    /support-empty[\s\S]*fixed=0[\s\S]*不约束任何自由度/,
  )
})

test('支座：spring 预设但 springs 全为 0 也是空支座，显式失败', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({ supports: [support(8, 1, 'i', 'spring', { springs: [0, 0, 0, 0, 0, 0] })] }),
      ),
    /support-empty[\s\S]*没有有效的 springs/,
  )
})

test('支座：settlement 进 IR 的 Restraint，符号原样转写', () => {
  // 全局 Z 向上：向下沉降 0.01 m 在文档层写成 -0.01，派生不得翻转。
  const derived = deriveAnalysisModel(
    frame({
      supports: [support(8, 1, 'i', 'fixed', { settlement: [0, 0, -0.01, 0, 0, 0] })],
    }),
  )
  const restraint = restraintsOf(derived)[0]
  assert.ok(restraint)
  assert.deepEqual(restraint.settlement, [0, 0, -0.01, 0, 0, 0])
  assert.equal(restraint.fixed, 0b111111)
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
    /不被派生识别[\s\S]*fixed \/ pinned \/ roller \/ spring \/ one-way \/ custom/,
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
    frame(
      single(10, '恒载', [nodal(1, 'j', { fx: 1, fy: -2, fz: 3, mx: -4, my: 5, mz: -6 })]),
    ),
  )
  const forces = result.model.cases?.[0]?.forces ?? []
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
    frame(single(10, '恒载', [nodal(1, 'i', { fz: -10_000 }), nodal(2, 'i', { fz: -20_000 })])),
  )
  const forces = result.model.cases?.[0]?.forces ?? []
  assert.equal(forces.length, 2)
  assert.deepEqual(
    forces.map((force) => force.value),
    [-10_000, -20_000],
  )
  assert.notEqual(forces[0]!.node, forces[1]!.node, '两个柱脚是不同的物理结点')
})

test('结点荷载：同一物理结点重复声明显式失败，消息列出合力与（样式, 构件, 端）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame(
          single(10, '恒载', [
            nodal(1, 'j', { fz: -10_000 }),
            nodal(3, 'i', { fz: -20_000 }),
          ]),
        ),
      ),
    /nodal-load-conflict[\s\S]*样式 恒载样式[\s\S]*构件 1, j 端[\s\S]*构件 3, i 端[\s\S]*合力[\s\S]*-30000/,
  )
})

test('结点荷载：非零分量超出 dofs 时显式拒绝；零分量可以截断', () => {
  const rules: DerivationRules = { ...DEFAULT_RULES, dofs: 3, fingerprint: 'test/dofs3' }
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame(single(10, '恒载', [nodal(1, 'i', { fz: -1, mx: 5 })])),
        rules,
      ),
    /load-dof-out-of-range[\s\S]*mx=5[\s\S]*dofs=3/,
  )

  const truncated = deriveAnalysisModel(
    frame(single(10, '恒载', [nodal(1, 'i', { fz: -1, mx: 0 })])),
    rules,
  )
  assert.deepEqual(
    (truncated.model.cases?.[0]?.forces ?? []).map((force) => force.dof),
    [2],
    '值为 0 的不可用分量不产生荷载，也就不算"截断掉一个真实荷载"',
  )
})

test('结点荷载：六个分量全为空或全零时显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(frame(single(10, '恒载', [nodal(1, 'i', { fx: 0 })]))),
    /nodal-load-empty/,
  )
})

test('线荷载：local-w / local-v 映射到正确的单元与局部分量下标', () => {
  const result = deriveAnalysisModel(
    frame(
      single(10, '恒载', [
        { kind: 'line', member: 3, direction: 'local-w', q: -8000 },
        { kind: 'line', member: 3, direction: 'local-v', q: 2000 },
      ]),
    ),
  )
  const elementLoads = result.model.cases?.[0]?.elementLoads ?? []
  const elements = result.memberToElements.get(3)
  assert.deepEqual(elements, [3], '单截面构件派生一个单元')
  const element = elements[0]!
  assert.equal(elementLoads.length, 2)
  assert.ok(elementLoads.every((load) => load.element === element))
  assert.deepEqual(elementLoads[0]!.components, [0, 0, -8000, 0, 0, 0])
  assert.deepEqual(elementLoads[1]!.components, [0, 2000, 0, 0, 0, 0])
})

test('样式系数：线荷载集度按 factor 缩放', () => {
  const result = deriveAnalysisModel(
    frame(
      single(
        10,
        '恒载',
        [{ kind: 'line', member: 3, direction: 'local-w', q: -8000 }],
        { factor: 0.5 },
      ),
    ),
  )
  assert.deepEqual(
    (result.model.cases?.[0]?.elementLoads ?? [])[0]?.components,
    [0, 0, -4000, 0, 0, 0],
  )
})

test('样式系数：结点荷载的每个分量都按 factor 缩放', () => {
  const result = deriveAnalysisModel(
    frame(
      single(10, '恒载', [nodal(1, 'j', { fx: 1, fz: -2 })], { factor: 3 }),
    ),
  )
  assert.deepEqual(
    (result.model.cases?.[0]?.forces ?? []).map((force) => force.value),
    [3, -6],
  )
})

test('样式系数：负系数把荷载反向，且模与同值正系数相同（ADR-0020 §七）', () => {
  // 负系数是表达"反向荷载"（风吸、反向土压力、卸载）的自然方式，
  // 不需要额外的方向取反字段；派生按 荷载 × factor 缩放，负号应原样进分量。
  const deriveWith = (factor: number) =>
    deriveAnalysisModel(
      frame(
        single(
          10,
          '恒载',
          [{ kind: 'line', member: 3, direction: 'local-w', q: -8000 }],
          { factor },
        ),
      ),
    )
  const positive = deriveWith(1.5)
  const negative = deriveWith(-1.5)
  const positiveComponents =
    (positive.model.cases?.[0]?.elementLoads ?? [])[0]?.components ?? []
  const negativeComponents =
    (negative.model.cases?.[0]?.elementLoads ?? [])[0]?.components ?? []

  assert.deepEqual(
    negativeComponents,
    positiveComponents.map((value) => (value === 0 ? 0 : -value)),
    '负系数必须逐分量取反（0 保持 +0，不产生 -0）',
  )
  assert.equal(
    Math.abs(negativeComponents[2] ?? 0),
    Math.abs(positiveComponents[2] ?? 0),
    '取反不改变模',
  )
  assert.ok((positiveComponents[2] ?? 0) < 0 && (negativeComponents[2] ?? 0) > 0, '方向相反')
})

test('同一样式被两个工况以不同系数引用：结果各自正确且不同', () => {
  const pattern: LoadPattern = {
    id: 10,
    name: '活载样式',
    kind: 'live',
    loads: [{ kind: 'line', member: 3, direction: 'local-w', q: -8000 }],
  }
  const result = deriveAnalysisModel(
    frame({
      patterns: [pattern],
      loadCases: [
        { name: '工况 A', type: 'linear-static', loads: [{ pattern: '活载样式', factor: 1  }], spec: { type: 'linear-static' } },
        { name: '工况 B', type: 'linear-static', loads: [{ pattern: '活载样式', factor: 2  }], spec: { type: 'linear-static' } },
      ],
    }),
  )
  const cases = result.model.cases ?? []
  const a = cases.find((loadCase) => loadCase.name === '工况 A')
  const b = cases.find((loadCase) => loadCase.name === '工况 B')
  assert.equal(a?.elementLoads?.[0]?.components?.[2], -8000, '系数 1：原样')
  assert.equal(b?.elementLoads?.[0]?.components?.[2], -16000, '系数 2：翻倍')
  assert.notDeepEqual(a?.elementLoads, b?.elementLoads, '同一批荷载、不同系数必须得到不同结果')
})

test('工况系数为 0 / 非有限 / 引用悬空 / 重复引用样式时都显式失败', () => {
  const pattern: LoadPattern = { id: 10, name: '恒载样式', kind: 'dead', loads: [] }
  const derive = (
    patterns: readonly LoadPattern[],
    loads: NonNullable<DocumentLoadCase['loads']>,
  ) =>
    deriveAnalysisModel(
      frame({
        patterns,
        loadCases: [
          { name: '工况', type: 'linear-static', loads, spec: { type: 'linear-static' } },
        ],
      }),
    )

  assert.throws(
    () => derive([pattern], [{ pattern: '恒载样式', factor: 0 }]),
    /case-pattern-factor-invalid[\s\S]*系数是 0/,
  )
  assert.throws(
    () => derive([pattern], [{ pattern: '恒载样式', factor: Number.NaN }]),
    /case-pattern-factor-invalid[\s\S]*不是有限数值/,
  )
  assert.throws(
    () => derive([pattern], [{ pattern: '其他样式', factor: 1 }]),
    /不存在的荷载样式 "其他样式"/,
  )
  assert.throws(
    () =>
      derive([pattern], [
        { pattern: '恒载样式', factor: 1 },
        { pattern: '恒载样式', factor: 2 },
      ]),
    /case-pattern-duplicate/,
  )
})

test('工况 patterns 为空时显式失败（空工况会伪装成"已求解"）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({ patterns: [], loadCases: [{ name: '空工况', type: 'linear-static', loads: [], spec: { type: 'linear-static' } }] }),
      ),
    /case-loads-empty/,
  )
})

test('两个样式撞在同一结点：冲突消息能看出各自由哪个样式贡献', () => {
  const dead: LoadPattern = {
    id: 10,
    name: '恒载样式',
    kind: 'dead',
    loads: [nodal(1, 'j', { fz: -10_000 })],
  }
  const wind: LoadPattern = {
    id: 11,
    name: '风载样式',
    kind: 'wind',
    loads: [nodal(3, 'i', { fz: -20_000 })],
  }
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          patterns: [dead, wind],
          loadCases: [
            {
              name: '组合工况',
              type: 'linear-static',
              loads: [
                { pattern: '恒载样式', factor: 1 },
                { pattern: '风载样式', factor: 1 },
              ],
              spec: { type: 'linear-static' },
            },
          ],
        }),
      ),
    /nodal-load-conflict[\s\S]*样式 恒载样式[\s\S]*样式 风载样式[\s\S]*合力[\s\S]*-30000/,
  )
})

test('线荷载：global-Z 投影到构件局部轴（P339：不再拒绝全局方向）', () => {
  // 构件 3 沿全局 +X，SAP2000 v = +Z；global-Z q=-8000 即沿 -Z → 局部 qv（分量 1）。
  const derived = deriveAnalysisModel(
    frame(single(10, '恒载', [{ kind: 'line', member: 3, direction: 'global-Z', q: -8000 }])),
  )
  assert.deepEqual(
    Array.from(derived.model.cases?.[0]?.elementLoads?.[0]?.components ?? [], (value) =>
      Math.abs(value) < 1e-9 ? 0 : value,
    ),
    [0, -8000, 0, 0, 0, 0],
    'global-Z 落到局部 v 分量',
  )
})

test('线荷载：作用在不存在的构件上时显式失败', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame(single(10, '恒载', [{ kind: 'line', member: 999, direction: 'local-v', q: -1 }])),
      ),
    /未派生的构件 999/,
  )
})

test('线荷载：q=0 显式失败，不产出全零 ElementLoad', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame(single(10, '恒载', [{ kind: 'line', member: 3, direction: 'local-v', q: 0 }])),
      ),
    /line-load-empty[\s\S]*q×系数 = 0/,
  )
})

/* ───────────────────── 面荷载 → 壳单元法向压力（T19） ───────────────────── */

/** 板截面：壳派生只读 params.thickness（与 derive.test.ts 的板截面同一约定）。 */
const SURFACE_SLAB_SECTION: SurfaceSection = rectSurfaceSection('sec-7', '板 t=200', 'mat-6', 0.2)

/** 水平板四角点（沿周边 1→2→3→4，从 +Z 看逆时针）：法向 n = +Z，n_z = 1。 */
const HORIZONTAL_CORNERS: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
]

/** 竖向墙四角点：X–Z 平面、厚度沿 Y；法向 n = −Y，n_z = 0（全局 Z 压在墙面上）。 */
const VERTICAL_WALL_CORNERS: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 0, 3],
  [0, 0, 3],
]

/**
 * 绕 X 轴抬起 60° 的板：法向 `n = (0, −sin60°, cos60°)`，`n_z = 0.5`。
 * 用来钉死 `q = p_z·n_z`——不能把 global-Z 当成"q 就等于 p_z"。
 */
const TILTED_CORNERS: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 2, 4 * Math.sin(Math.PI / 3)],
  [0, 2, 4 * Math.sin(Math.PI / 3)],
]

/** 一块板：corners 沿周边 1→2→3→4；points 只是两个对角角点（构件端点锚点身份）。 */
function plateModel(
  corners: readonly [Point3, Point3, Point3, Point3] = HORIZONTAL_CORNERS,
  patch: Partial<StructModel> = {},
): StructModel {
  return {
    name: '板',
    frameSections: [],
    surfaceSections: [SURFACE_SLAB_SECTION],
    solidSections: [],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [corners[0], corners[2]],
        corners,
      },
    ],
    ...patch,
  }
}

/** 某工况的单元荷载（缺省第一个工况）；没有则空数组。 */
function elementLoadsOf(result: DerivationResult, index = 0): readonly ElementLoad[] {
  return result.model.cases?.[index]?.elementLoads ?? []
}

test('面荷载：水平板 + global-Z 向下压 → components[2] = p_z（n_z = 1）', () => {
  const result = deriveAnalysisModel(
    plateModel(
      HORIZONTAL_CORNERS,
      single(10, '楼面活载', [{ kind: 'surface', member: 1, direction: 'global-Z', q: -5000 }]),
    ),
  )
  const loads = elementLoadsOf(result)
  assert.equal(loads.length, 1, '一块板只产出一条壳面荷载')
  assert.equal(loads[0]?.element, 1)
  assert.equal(loads[0]?.components.length, 3, 'shell4 的分量是局部 [qx,qy,qz]')
  assert.deepEqual([...loads[0]!.components], [0, 0, -5000], 'n_z = 1 时 q = p_z；向下压取负')
})

test('面荷载：local-w 直接就是法向压力（沿 +w 为正，风压场景）', () => {
  const result = deriveAnalysisModel(
    plateModel(
      HORIZONTAL_CORNERS,
      single(10, '风压', [{ kind: 'surface', member: 1, direction: 'local-w', q: 3200 }]),
    ),
  )
  assert.deepEqual([...elementLoadsOf(result)[0]!.components], [0, 0, 3200])
})

test('面荷载：反转向序翻转壳法向，global-Z 的压力符号随之翻转', () => {
  // [p1,p2,p3,p4] 反转成 [p4,p3,p2,p1]：n 由 +Z 变成 −Z（n_z = −1）。
  // 这不是"几何等价所以结果相同"——内核的 +n 方向确实跟着结点顺序走。
  const reversed: readonly [Point3, Point3, Point3, Point3] = [
    [0, 4, 0],
    [6, 4, 0],
    [6, 0, 0],
    [0, 0, 0],
  ]
  const result = deriveAnalysisModel(
    plateModel(
      reversed,
      single(10, '楼面活载', [{ kind: 'surface', member: 1, direction: 'global-Z', q: -5000 }]),
    ),
  )
  assert.deepEqual(
    [...elementLoadsOf(result)[0]!.components],
    [0, 0, 5000],
    'n_z = −1 时 q = p_z·n_z = +5000（沿新的 +n 方向）',
  )
})

test('面荷载：global-Z 投影到倾斜板 → q = p_z·n_z（n_z = 0.5，不是 p_z）', () => {
  const result = deriveAnalysisModel(
    plateModel(
      TILTED_CORNERS,
      single(10, '楼面活载', [{ kind: 'surface', member: 1, direction: 'global-Z', q: -1000 }]),
    ),
  )
  const q = elementLoadsOf(result)[0]?.components[2]
  assert.ok(q !== undefined)
  assert.ok(
    Math.abs(q - -500) < 1e-9,
    `60° 斜板 n_z = 0.5，q 应为 −500，实际 ${q}（把 global-Z 直接当 q 会得到 −1000）`,
  )
})

test('面荷载：竖直墙 + global-Z → 显式失败并给可操作出路（投影约为 0）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        plateModel(
          VERTICAL_WALL_CORNERS,
          single(10, '风压', [{ kind: 'surface', member: 1, direction: 'global-Z', q: -1000 }]),
        ),
      ),
    /surface-load-projection-degenerate[\s\S]*竖向墙面约为 0[\s\S]*local-w[\s\S]*墙法向/,
  )
})

test('面荷载：竖直墙 + local-w 可以表达（沿墙法向的侧压力）', () => {
  const result = deriveAnalysisModel(
    plateModel(
      VERTICAL_WALL_CORNERS,
      single(10, '侧压力', [{ kind: 'surface', member: 1, direction: 'local-w', q: -2500 }]),
    ),
  )
  assert.deepEqual(
    [...elementLoadsOf(result)[0]!.components],
    [0, 0, -2500],
    '墙的法向是局部 w，侧压力直接就是 q；不需要 n_z 投影',
  )
})

test('面荷载：local-u / local-v / global-X / global-Y 在壳上接通为膜荷载（不再拒绝）', () => {
  // 水平板：u = +X、v = +Y、w = +Z。面内方向按局部轴投影后落进
  // `components[0]/[1]`（内核 setShellMembraneLoad），法向分量保持 0。
  const directions = ['global-X', 'global-Y', 'local-u', 'local-v'] as const
  const expected: Record<(typeof directions)[number], readonly [number, number, number]> = {
    'local-u': [-800, 0, 0],
    'local-v': [0, -800, 0],
    'global-X': [-800, 0, 0],
    'global-Y': [0, -800, 0],
  }
  const registry = new ElementTypeRegistry()
  registry.register(SHELL4_ELEMENT_TYPE)
  for (const direction of directions) {
    const result = deriveAnalysisModel(
      plateModel(
        HORIZONTAL_CORNERS,
        single(10, '面内', [{ kind: 'surface', member: 1, direction, q: -800 }]),
      ),
    )
    const loads = elementLoadsOf(result)
    assert.equal(loads.length, 1, `${direction}：一块板一条合并后的面荷载`)
    assert.deepEqual(
      [...loads[0]!.components],
      [...expected[direction]],
      `${direction} 应落在局部面内分量上`,
    )
    // 同一份 IR 必须过校验：能力声明若是 [2]，这里会报 element-load-component-unsupported。
    assert.deepEqual(
      validateAnalysisModel(result.model, registry),
      { ok: true, issues: [] },
      `${direction} 派生出的面内荷载必须通过 IR 校验`,
    )
  }
})

test('面荷载：作用在杆件上显式失败，消息说清"面荷载只能作用于板/墙"', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame(single(10, '恒载', [{ kind: 'surface', member: 3, direction: 'local-w', q: -5 }])),
      ),
    /surface-load-element-unsupported[\s\S]*面荷载只能作用于板\/墙[\s\S]*frame3d[\s\S]*LineLoad/,
  )
})

test('面荷载：同一壳同一样式的多条声明在派生层累加成一条 ElementLoad', () => {
  const result = deriveAnalysisModel(
    plateModel(
      HORIZONTAL_CORNERS,
      single(10, '恒载', [
        { kind: 'surface', member: 1, direction: 'global-Z', q: -800 },
        // 水平板 n_z = 1，local-w 与 global-Z 落在同一个法向标量上，应直接相加。
        { kind: 'surface', member: 1, direction: 'local-w', q: -300 },
      ]),
    ),
  )
  const loads = elementLoadsOf(result)
  assert.equal(loads.length, 1, '内核 pressure 是单元属性：一个壳只能有一条合并后的荷载')
  assert.deepEqual([...loads[0]!.components], [0, 0, -1100], '−800 + (−300) = −1100')
})

test('面荷载：跨样式按工况系数累加（Φ 参与系数作用于面荷载）', () => {
  const result = deriveAnalysisModel(
    plateModel(HORIZONTAL_CORNERS, {
      patterns: [
        {
          id: 10,
          name: '恒载样式',
          kind: 'dead',
          loads: [{ kind: 'surface', member: 1, direction: 'local-w', q: -5000 }],
        },
        {
          id: 11,
          name: '活载样式',
          kind: 'live',
          loads: [{ kind: 'surface', member: 1, direction: 'global-Z', q: -2000 }],
        },
      ],
      loadCases: [
        {
          name: '基本组合',
          type: 'linear-static',
          loads: [
            { pattern: '恒载样式', factor: 1 },
            { pattern: '活载样式', factor: 2 },
          ],
          spec: { type: 'linear-static' },
        },
      ],
    }),
  )
  assert.deepEqual(
    [...elementLoadsOf(result)[0]!.components],
    [0, 0, -9000],
    '−5000 × 1 + (−2000) × 2 = −9000',
  )
})

test('面荷载：q×系数 = 0 显式失败（不写入全零荷载）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        plateModel(
          HORIZONTAL_CORNERS,
          single(10, '空荷载', [{ kind: 'surface', member: 1, direction: 'local-w', q: 0 }]),
        ),
      ),
    /surface-load-empty[\s\S]*q×系数 = 0/,
  )
})

test('面荷载：悬空构件 / 非有限集度显式失败，错误可操作', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        plateModel(
          HORIZONTAL_CORNERS,
          single(10, '恒载', [{ kind: 'surface', member: 999, direction: 'local-w', q: -5 }]),
        ),
      ),
    /不存在的构件 999/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        plateModel(
          HORIZONTAL_CORNERS,
          single(10, '恒载', [
            { kind: 'surface', member: 1, direction: 'local-w', q: Number.NaN },
          ]),
        ),
      ),
    /surface-load-magnitude-invalid/,
  )
})

test('面荷载：派生出的 shell4 ElementLoad 通过 IR 校验（分量个数与支持范围自洽）', () => {
  const result = deriveAnalysisModel(
    plateModel(
      HORIZONTAL_CORNERS,
      single(10, '楼面活载', [{ kind: 'surface', member: 1, direction: 'global-Z', q: -5000 }]),
    ),
  )
  const registry = new ElementTypeRegistry()
  registry.register(SHELL4_ELEMENT_TYPE)
  const report = validateAnalysisModel(result.model, registry)
  assert.equal(
    report.ok,
    true,
    report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('; '),
  )
})

test('荷载工况：样式自重系数 × 工况系数累加进 IR gravity；无自重时不写这个键', () => {
  const gravityCase = single(10, '恒载', [], { selfWeightMultiplier: 1.2 })
  const windCase = single(11, '风载', [])
  const result = deriveAnalysisModel(
    frame({
      // 有 gravity ≠ 0 就必须有 density（R1）；这里用带密度的材料。
      materials: [C30_DENSE],
      ...combined(gravityCase, windCase),
    }),
  )
  const cases = result.model.cases ?? []
  assert.equal(cases[0]?.gravity, 1.2)
  assert.equal('gravity' in (cases[1] ?? {}), false, '没有自重贡献时不应造一个 0 出来')
})

test('自重按 Σ(selfWeightMultiplier × factor) 累加，而不是只看其中一个样式', () => {
  const main: LoadPattern = {
    id: 10,
    name: '恒载样式',
    kind: 'dead',
    selfWeightMultiplier: 1,
    loads: [],
  }
  const extra: LoadPattern = {
    id: 11,
    name: '附加自重样式',
    kind: 'dead',
    selfWeightMultiplier: 0.5,
    loads: [],
  }
  const result = deriveAnalysisModel(
    frame({
      materials: [C30_DENSE],
      patterns: [main, extra],
      loadCases: [
        {
          name: '施工工况',
          type: 'linear-static',
          loads: [
            { pattern: '恒载样式', factor: 2 },
            { pattern: '附加自重样式', factor: 1 },
          ],
          spec: { type: 'linear-static' },
        },
      ],
    }),
  )
  // 2×1（恒载样式） + 1×0.5（附加自重样式） = 2.5
  assert.equal(result.model.cases?.[0]?.gravity, 2.5)
})

test('样式的 selfWeightMultiplier 为负 / NaN 时显式失败', () => {
  for (const multiplier of [-1, Number.NaN]) {
    assert.throws(
      () =>
        deriveAnalysisModel(
          frame({
            patterns: [
              { id: 10, name: '坏样式', kind: 'dead', selfWeightMultiplier: multiplier, loads: [] },
            ],
            loadCases: [],
          }),
        ),
      /pattern-self-weight-invalid/,
    )
  }
})

/* ─────────────────────────── 组合 → combinations ─────────────────────────── */

test('组合：文档层的 factors 键原样成为 IR 的工况名键，并保留 kind', () => {
  const result = deriveAnalysisModel(
    frame({
      ...combined(single(10, '恒载', []), single(11, '风载', [])),
      loadCombinations: [
        {
          name: '基本组合',
          kind: 'linear-add',
          factors: { 恒载: 1.2, 风载: 1.4 },
        },
      ],
    }),
  )
  assert.deepEqual(result.model.combinations, [
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
  ])
})

test('组合：派生保留 category 与 responseSpectrumRule（不丢字段、非法规则显式失败）', () => {
  const result = deriveAnalysisModel(
    frame({
      ...combined(single(10, '恒载', []), single(11, '风载', [])),
      loadCombinations: [
        {
          name: '频遇地震',
          kind: 'linear-add',
          category: 'frequent',
          responseSpectrumRule: 'srss-0.85',
          factors: { 恒载: 1.2, 风载: 1.4 },
        },
      ],
    }),
  )
  assert.deepEqual(result.model.combinations, [
    {
      name: '频遇地震',
      kind: 'linear-add',
      category: 'frequent',
      responseSpectrumRule: 'srss-0.85',
      factors: { 恒载: 1.2, 风载: 1.4 },
    },
  ])
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          ...single(10, '恒载', []),
          loadCombinations: [
            {
              name: '坏规则',
              kind: 'linear-add',
              responseSpectrumRule: 'magic' as never,
              factors: { 恒载: 1 },
            },
          ],
        }),
      ),
    /responseSpectrumRule/,
  )
})

test('组合：引用不存在的 caseId 时显式失败', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          ...single(10, '恒载', []),
          loadCombinations: [
            {
              name: '基本组合',
              kind: 'linear-add',
              factors: { 不存在的工况: 1 },
            },
          ],
        }),
      ),
    /不存在的荷载工况[\s\S]*不存在的工况/,
  )
})

test('组合：factors 里的 caseId 指向组合 id 时报悬空 caseId（组合不能引用组合，ADR-0020 §八）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          ...combined(single(10, '恒载', []), single(11, '风载', [])),
          loadCombinations: [
            { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2 } },
            // '基本组合' 是**组合**名，不是工况名：IR 的组合只按工况名索引，
            // 这里必须报"引用了不存在的荷载工况"，而不是把组合当工况静默展开。
            { name: '嵌套组合', kind: 'linear-add', factors: { 基本组合: 1 } },
          ],
        }),
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /不存在的荷载工况/)
      assert.match(error.message, /基本组合/)
      assert.match(error.message, /嵌套组合/, '消息必须点名是哪条组合引用了它')
      return true
    },
  )
})

test('组合：factors 为空时显式失败（空组合会从结果里静默消失）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          ...single(10, '恒载', []),
          loadCombinations: [{ name: '基本组合', kind: 'linear-add', factors: {  } }],
        }),
      ),
    /combination-factors-empty/,
  )
})

/* ─────────────────────────── 自重与密度（R1） ─────────────────────────── */

test('材料：density 进入单元 props（自重的前提）', () => {
  const result = deriveAnalysisModel(frame({ materials: [C30_DENSE] }))
  assert.ok(Math.abs(Number(result.model.elements[0]?.props?.['density']) - 2500) < 1e-9)
})

/* ────────────── 材料 ν 与截面剪切面积 → props（Timoshenko 接线） ────────────── */

/**
 * 内核默认 Timoshenko 之后，派生必须把「决定剪切刚度」的两个量写进 IR：
 *  - 材料侧 `nu`（可以缺省，缺省链交给 wasm 的 0.3）；
 *  - 截面侧 `Asu/Asv`（主方向剪切面积，缺省按 κ·A 兜底）。
 *
 * 这里钉住"写不写、写哪个值"；"怎么投影到单元局部轴"由
 * `bio-struct-solver-femrs` 适配层的测试钉住（那是适配层的解释权）。
 */

/** 单根梁夹具：只给一个截面定义，构件引用它。 */
function singleBeam(section: FrameSection): StructModel {
  return {
    name: '单梁',
    frameSections: [section],
    surfaceSections: [],
    solidSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: section.id, points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
}

test('材料：ν 进入单元 props；材料没给就不写这个键（缺省链交给 wasm）', () => {
  const withNu = deriveAnalysisModel(
    frame({ materials: [{ ...C30, elastic: { ...C30.elastic, nu: 0.2 } }] }),
  )
  assert.equal(withNu.model.elements[0]?.props?.['nu'], 0.2)

  // 没给 ν 时**不能写一个派生猜的值**：不写键，wasm 才会用它的兼容缺省 0.3。
  const noNuMaterial = {
    ...C30,
    elastic: { E: C30.elastic.E, density: C30.elastic.density },
  } as unknown as StructMaterial
  const withoutNu = deriveAnalysisModel(frame({ materials: [noNuMaterial] }))
  assert.equal(withoutNu.model.elements[0]?.props?.['nu'], undefined)
})

test('材料：ν 非有限或 ≤ −1 时显式失败（G = E/(2(1+ν)) 会退化）', () => {
  for (const nu of [Number.NaN, Number.POSITIVE_INFINITY, -1, -2]) {
    assert.throws(
      () => deriveAnalysisModel(frame({ materials: [{ ...C30, elastic: { ...C30.elastic, nu } }] })),
      /泊松比 nu=.*非法[\s\S]*G = E\/\(2\(1\+ν\)\)/,
      `nu=${String(nu)} 应被拒绝`,
    )
  }
})

test('截面：矩形 b/h 路径按 κ·A 输出 Asv/Asw（κ = 5/6，与内核缺省同值）', () => {
  const result = deriveAnalysisModel(frame())
  // 柱 400×400：A = 0.16，As = 5/6 × 0.16
  assert.equal(result.model.elements[0]?.props?.['Asw'], (5 / 6) * 0.4 * 0.4)
  assert.equal(result.model.elements[0]?.props?.['Asv'], (5 / 6) * 0.4 * 0.4)
  // 梁 300×600：A = 0.18，As = 5/6 × 0.18
  assert.equal(result.model.elements[2]?.props?.['Asw'], (5 / 6) * 0.3 * 0.6)
  assert.equal(result.model.elements[2]?.props?.['Asv'], (5 / 6) * 0.3 * 0.6)
})

test('截面：H 型钢的 Asw / Asv 由形状公式给出（翼缘 / 腹板面积）', () => {
  const section: FrameSection = {
    id: 'sec-9',
    name: 'HW300×300',
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        materialId: C30.id,
        shape: 'I',
        height: 0.3,
        flangeWidth: 0.3,
        webThickness: 0.01,
        flangeThickness: 0.015,
        bottomFlangeWidth: 0.3,
        bottomFlangeThickness: 0.015,
      },
    ],
  }
  const element = deriveAnalysisModel(singleBeam(section)).model.elements[0]!
  // 等翼缘 H：Asw = 上下翼缘面积、Asv = 腹板净面积。
  assert.equal(element.props?.['Asw'], 2 * 0.3 * 0.015)
  assert.ok(Math.abs(Number(element.props?.['Asv']) - (0.3 - 2 * 0.015) * 0.01) < 1e-12)
})

test('截面：圆形截面的剪切面积按形状公式给（0.9·A，不是 κ·A）', () => {
  const section: FrameSection = circleFrameSection('sec-9', '特性截面', 'mat-6', 0.5)
  const element = deriveAnalysisModel(singleBeam(section)).model.elements[0]!
  assert.ok(Math.abs(Number(element.props?.['Asw']) - 0.9 * ((Math.PI * 0.5 ** 2) / 4)) < 1e-12)
  assert.ok(Math.abs(Number(element.props?.['Asv']) - 0.9 * ((Math.PI * 0.5 ** 2) / 4)) < 1e-12)
})

test('自重：gravity ≠ 0 但材料没有 density 时显式失败，消息带样式名', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        frame({
          materials: [{ ...C30, elastic: { E: C30.elastic.E } } as unknown as StructMaterial],
          supports: [support(8, 1, 'i', 'fixed'), support(9, 2, 'i', 'fixed')],
          ...single(10, '恒载', [], { selfWeightMultiplier: 1 }),
        }),
      ),
    /density/,
  )
})

test('派生：构件 id 重复时显式失败（锚点不会静默指向后一个构件）', () => {
  const base = frame()
  const duplicate: StructModel = {
    ...base,
    members: [
      ...base.members,
      { id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(duplicate), /member-duplicate[\s\S]*构件 id 1 重复/)
})

/* ─────────────────────────── 自检与端到端 ─────────────────────────── */

test('自检：带支座、荷载与组合的派生结果通过 validateAnalysisModel', () => {
  const result = deriveAnalysisModel(
    frame({
      supports: [support(8, 1, 'i', 'fixed'), support(9, 2, 'i', 'fixed')],
      ...combined(
        single(10, '恒载', [
          { kind: 'line', member: 3, direction: 'local-v', q: -30_000 },
          nodal(1, 'j', { fx: 20_000 }),
        ]),
        single(11, '活载', [nodal(1, 'i', { fz: -5000 })]),
      ),
      loadCombinations: [
        {
          name: '基本组合',
          kind: 'linear-add',
          factors: { 恒载: 1.2, 活载: 1.4 },
        },
      ],
    }),
  )
  const report = validateAnalysisModel(result.model, femrsRegistry())
  assert.deepEqual(report.issues, [])
  assert.equal(result.model.restraints?.length, 2)
  assert.equal(result.model.cases?.length, 2)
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
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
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
    solve(
      model: import('@building-in-one/bio-struct-analysis').AnalysisModel,
    ): Promise<import('@building-in-one/bio-struct-analysis').SolveResult>
  }
}

interface NodeLoaderModule {
  createNodeLoader(options: { readonly modulePath: string }): () => unknown
}

/** 某工况的反力数组；没有结果就失败（不是"跳过"）。 */
/**
 * 从结果里取某工况的反力：兼容"单工况 CaseOutcome"与组合 `CaseResult`。
 * 断言说明：这里只读运行期已有的两个形状，二者都由 `SolveResult` 契约给出。
 */
function reactionsOf(
  cases: Readonly<Record<string, unknown>>,
  name: string,
): Float64Array {
  const entry = cases[name]
  const result =
    entry !== null && typeof entry === 'object' && 'kind' in entry
      ? staticResultOf(entry as CaseOutcome)
      : (entry as { readonly reactions?: Float64Array } | undefined)
  const reactions = result?.reactions
  if (reactions === undefined) throw new Error(`工况 ${name} 没有反力结果`)
  return reactions
}

/** 某工况的位移数组。 */
function displacementsOf(
  cases: Readonly<Record<string, unknown>>,
  name: string,
): Float64Array {
  const entry = cases[name]
  const result =
    entry !== null && typeof entry === 'object' && 'kind' in entry
      ? staticResultOf(entry as CaseOutcome)
      : (entry as { readonly displacements?: Float64Array } | undefined)
  const displacements = result?.displacements
  if (displacements === undefined) throw new Error(`工况 ${name} 没有位移结果`)
  return displacements
}

/** 某工况的（集中）质量数组。 */
function massOf(
  cases: Readonly<Record<string, unknown>>,
  name: string,
): Float64Array {
  const entry = cases[name]
  const result =
    entry !== null && typeof entry === 'object' && 'kind' in entry
      ? staticResultOf(entry as CaseOutcome)
      : (entry as { readonly mass?: Float64Array } | undefined)
  const mass = result?.mass
  if (mass === undefined) throw new Error(`工况 ${name} 没有质量结果`)
  return mass
}

/** 按自由度累加反力（`dof` = 0/1/2/3/4/5）。 */
function sumReactions(reactions: Float64Array, dofs: number, dof: number): number {
  let total = 0
  for (let index = dof; index < reactions.length; index += dofs) {
    total += reactions[index] ?? 0
  }
  return total
}

test('端到端：门式刚架走 from(doc) → derive → validate → femrs，反力平衡 + 自重进内核', { skip: SKIP_E2E }, async (t) => {
  const femrsPath = FEMRS_PATH
  if (femrsPath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  // 1. 文档：两根柱 + 一根梁、固接柱脚、恒载（梁上 30 kN/m）+ 风载（柱顶 20 kN）。
  //    恒载走**线荷载**、风载走**结点荷载**，正好把两条映射链都带进真实求解。
  const document: StructModel = {
    name: '门式刚架（端到端）',
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    // 自重工况要求材料有质量密度；C30_DENSE = 2500 kg/m³。
    materials: [C30_DENSE],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-4',
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-4',
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        sectionId: 'sec-5',
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    supports: [support(8, 1, 'i', 'fixed'), support(9, 2, 'i', 'fixed')],
    // 样式层：恒载（梁上线荷载）、风载（柱顶结点荷载）、自重（无显式荷载）。
    patterns: [
      {
        id: 10,
        name: '恒载样式',
        kind: 'dead',
        loads: [{ kind: 'line', member: 3, direction: 'local-v', q: -30_000 }],
      },
      {
        id: 11,
        name: '风载样式',
        kind: 'wind',
        loads: [nodal(1, 'j', { fx: 20_000 })],
      },
      // 自重样式的 selfWeightMultiplier 是**系数**（1.0 = 按材料容重施加）。
      // 自重工况刻意**不**进基本组合，用来单独验证"自重真的进内核"。
      { id: 13, name: '自重样式', kind: 'dead', selfWeightMultiplier: 1, loads: [] },
    ],
    // 工况层：同一批样式以不同系数被引用。
    //  - 恒载 / 风载：系数 1，给出基准反力；
    //  - 恒载×1.2：同一样式、不同系数 → 结果必须精确按 1.2 缩放；
    //  - 设计工况：两个样式各取不同系数（1.2 / 1.4）；
    //  - 自重×1.5：自重也按 ref.factor 缩放。
    loadCases: [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } },
      { name: '恒载×1.2', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1.2  }], spec: { type: 'linear-static' } },
      { name: '风载', type: 'linear-static', loads: [{ pattern: '风载样式', factor: 1  }], spec: { type: 'linear-static' } },
      {
        name: '设计工况',
        type: 'linear-static',
        loads: [
          { pattern: '恒载样式', factor: 1.2 },
          { pattern: '风载样式', factor: 1.4 },
        ],
        spec: { type: 'linear-static' },
      },
      { name: '自重', type: 'linear-static', loads: [{ pattern: '自重样式', factor: 1  }], spec: { type: 'linear-static' } },
      { name: '自重×1.5', type: 'linear-static', loads: [{ pattern: '自重样式', factor: 1.5  }], spec: { type: 'linear-static' } },
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
    ],
  }

  // 2. 走完整文档入口（先经 store 规范化并迁移到 v7，再由 from 做可开性 + 文档自洽校验）。
  //    最小模型没有 formatVersion，不能直接交给 `from`（它会按文件层版本拒绝）。
  const store = StructModelStore.from(new StructModelStore(document).documentV8())
  const derived = store.derive()
  const model = derived.model

  // 3. 派生结果必须自洽（含 restraints / loadCases / combinations）。
  const report = validateAnalysisModel(model, femrsRegistry())
  assert.deepEqual(report.issues, [])
  assert.equal(model.restraints?.length, 2)
  assert.equal(model.cases?.length, 6)
  assert.equal(model.combinations?.length, 1)
  assert.ok(Math.abs(Number(model.elements[0]?.props?.['density']) - 2500) < 1e-9, 'density 必须进入单元 props')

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
  const scaledDeadReactions = reactionsOf(solved.cases, '恒载×1.2')
  const windReactions = reactionsOf(solved.cases, '风载')
  const designReactions = reactionsOf(solved.cases, '设计工况')
  const comboReactions = reactionsOf(solved.combinations, '基本组合')

  const deadZ = sumReactions(deadReactions, dofs, 2)
  const deadX = sumReactions(deadReactions, dofs, 0)
  const scaledDeadZ = sumReactions(scaledDeadReactions, dofs, 2)
  const scaledDeadX = sumReactions(scaledDeadReactions, dofs, 0)
  const windX = sumReactions(windReactions, dofs, 0)
  const windZ = sumReactions(windReactions, dofs, 2)
  const designZ = sumReactions(designReactions, dofs, 2)
  const designX = sumReactions(designReactions, dofs, 0)
  const comboZ = sumReactions(comboReactions, dofs, 2)
  const comboX = sumReactions(comboReactions, dofs, 0)

  const close = (actual: number, expected: number): boolean =>
    Math.abs(actual - expected) <= 1e-8 * Math.max(1, Math.abs(expected))

  t.diagnostic(
    `恒载 ΣRz=${deadZ.toFixed(3)} N（外荷载 -180000 N）、ΣRx=${deadX.toExponential(3)} N；` +
      `恒载×1.2 ΣRz=${scaledDeadZ.toFixed(3)} N（期望 216000）、ΣRx=${scaledDeadX.toExponential(3)} N；` +
      `风载 ΣRx=${windX.toFixed(3)} N（外荷载 +20000 N）、ΣRz=${windZ.toExponential(3)} N；` +
      `设计工况 ΣRz=${designZ.toFixed(3)} N、ΣRx=${designX.toFixed(3)} N；` +
      `基本组合 ΣRz=${comboZ.toFixed(3)} N、ΣRx=${comboX.toFixed(3)} N`,
  )

  assert.ok(close(deadZ, 180_000), `恒载竖向反力应平衡 180000 N，实际 ${deadZ}`)
  assert.ok(close(deadX, 0), `恒载不应产生水平反力，实际 ${deadX}`)
  assert.ok(
    close(scaledDeadZ, 216_000),
    `同一样式取系数 1.2 后竖向反力应为 1.2×180000 = 216000 N，实际 ${scaledDeadZ}`,
  )
  assert.ok(close(scaledDeadX, 0), `恒载放大后仍不应产生水平反力，实际 ${scaledDeadX}`)
  assert.ok(close(windX, -20_000), `风载水平反力应平衡 -20000 N，实际 ${windX}`)
  assert.ok(close(windZ, 0), `风载不应产生竖向反力，实际 ${windZ}`)
  assert.ok(
    close(designZ, 216_000),
    `设计工况竖向反力应为 1.2×180000 = 216000 N，实际 ${designZ}`,
  )
  assert.ok(
    close(designX, -28_000),
    `设计工况水平反力应为 1.4×(-20000) = -28000 N，实际 ${designX}`,
  )
  assert.ok(close(comboZ, 216_000), `基本组合竖向反力应为 1.2×180000 = 216000 N，实际 ${comboZ}`)
  assert.ok(close(comboX, -28_000), `基本组合水平反力应为 1.4×(-20000) = -28000 N，实际 ${comboX}`)

  // 5b. 自重（R1 的核心验收）：重力沿全局 −Z，外荷载 ΣFz = −W，
  //     按 femrs 的"反力 = 支座对结构的作用力"约定，ΣRz = +W。
  //     W = Σ(截面面积 × 长度) × density × g，由测试独立算一遍。
  const columnVolume = 0.4 * 0.4 * 4 // 两根柱各 0.64 m³
  const beamVolume = 0.3 * 0.6 * 6 // 梁 1.08 m³
  const totalVolume = 2 * columnVolume + beamVolume // 2.36 m³
  const totalSelfWeight = totalVolume * 2500 * 9.80665 // 57859.235 N
  const gravityReactions = reactionsOf(solved.cases, '自重')
  const gravityZ = sumReactions(gravityReactions, dofs, 2)
  const gravityX = sumReactions(gravityReactions, dofs, 0)
  const gravityMass = massOf(solved.cases, '自重')
  const totalMass = [...gravityMass].reduce((sum, value) => sum + value, 0)
  const scaledGravityReactions = reactionsOf(solved.cases, '自重×1.5')
  const scaledGravityZ = sumReactions(scaledGravityReactions, dofs, 2)

  t.diagnostic(
    `自重：ΣRz=${gravityZ.toFixed(3)} N（期望 +${totalSelfWeight.toFixed(3)}，` +
      `即 −ΣFz）、ΣRx=${gravityX.toExponential(3)} N、Σmass=${totalMass.toFixed(3)} kg`,
  )
  assert.ok(
    close(gravityZ, totalSelfWeight),
    `自重竖向反力应等于总自重 ${totalSelfWeight} N（外荷载 −W，故 ΣRz=+W），实际 ${gravityZ}`,
  )
  assert.ok(close(gravityX, 0), `自重不应产生水平反力，实际 ${gravityX}`)
  // 自重同样按工况对样式的系数缩放：selfWeightMultiplier=1 × ref.factor=1.5。
  assert.ok(
    close(scaledGravityZ, totalSelfWeight * 1.5),
    `自重×1.5 的竖向反力应为 1.5×${totalSelfWeight} N，实际 ${scaledGravityZ}`,
  )
  t.diagnostic(
    `自重×1.5：ΣRz=${scaledGravityZ.toFixed(3)} N（期望 ${(totalSelfWeight * 1.5).toFixed(3)}）`,
  )
  assert.ok(totalMass > 0, 'Σmass 应 > 0：质量未进内核就说明 density 没接通')
  assert.ok(
    [...gravityMass].every((value) => Number.isFinite(value)),
    '质量数组不得出现 NaN / Infinity',
  )

  // 6. 位移量级：柱顶在 20 kN 风载下应产生毫米级侧移。
  //    组合侧移按线性叠加校验（恒载虽竖向对称，但梁端弯矩会让柱顶产生极小的
  //    水平外扩，不能简单写成 1.4×风载）。
  const topNode = nodeAt(derived, 1, 'j')
  const swayIndex = (topNode - 1) * dofs + 0
  const deadSway = displacementsOf(solved.cases, '恒载')[swayIndex] ?? 0
  const windSway = displacementsOf(solved.cases, '风载')[swayIndex] ?? 0
  const comboSway = displacementsOf(solved.combinations, '基本组合')[swayIndex] ?? 0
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

/* ────────────────────── 端部释放 → AnalysisElement.releases ────────────────────── */

/** 取某根构件派生出的单元（按 i→j 顺序）。 */
function elementsOf(result: DerivationResult, member: number): readonly AnalysisElement[] {
  const ids = result.memberToElements.get(member) ?? []
  return ids.map((id) => {
    const element = result.model.elements.find((candidate) => candidate.id === id)
    if (element === undefined) throw new Error(`构件 ${member} 的单元 ${id} 不存在`)
    return element
  })
}

/** 同一模型里把某根构件打上 releases。 */
function withMemberReleases(id: number, releases: Record<string, unknown>): StructModel {
  const base = frame()
  return frame({
    members: base.members.map((member) =>
      member.id === id ? { ...member, releases } : member,
    ),
  })
}

test('端部释放：member.releases 逐位映射到 element.releases，i/j 与 points[0]/points[last] 同序', () => {
  // 故意打乱同端顺序：派生必须按 du/dv/dw/ru/rv/rw 固定顺序输出，
  // 等价模型才能得到同一 inputHash（IR 的顺序约定）。
  const result = deriveAnalysisModel(
    withMemberReleases(3, { i: ['rw', 'du', 'rv'], j: ['ru', 'dw'] }),
  )
  const [beam] = elementsOf(result, 3)
  assert.ok(beam, '梁应派生一个单元')
  assert.equal(beam.type, 'frame3d')
  assert.deepEqual(beam.releases, { i: ['du', 'rv', 'rw'], j: ['dw', 'ru'] })
  // i / j 端与单元结点顺序一致：points[0] 是 i、points[last] 是 j。
  const nodes = result.memberToNodes.get(3)
  assert.deepEqual(beam.nodes, [nodes?.[0], nodes?.[1]])
})

test('端部释放：只释放一端时另一端不出现键；空释放不引入 releases 字段', () => {
  const oneEnd = deriveAnalysisModel(withMemberReleases(3, { i: ['rv', 'rw'], j: [] }))
  assert.deepEqual(elementsOf(oneEnd, 3)[0]?.releases, { i: ['rv', 'rw'] })

  const empty = deriveAnalysisModel(withMemberReleases(3, { i: [], j: [] }))
  assert.equal(
    Object.hasOwn(elementsOf(empty, 3)[0] ?? {}, 'releases'),
    false,
    '空释放 = 两端刚接，IR 不引入该字段（inputHash 与没有 releases 时一致）',
  )
})

test('端部释放：两端同名平动 / 扭转 → 派生层显式失败（与 IR 同文案口径）', () => {
  for (const dof of ['du', 'dv', 'dw', 'ru'] as const) {
    assert.throws(
      () => deriveAnalysisModel(withMemberReleases(3, { i: [dof], j: [dof] })),
      new RegExp(`member-release-mechanism[\\s\\S]*${dof}[\\s\\S]*机构`),
      `${dof} 两端释放必须被派生拒绝`,
    )
  }
  // 两端弯曲是标准两端铰接，必须放行。
  const hinged = deriveAnalysisModel(withMemberReleases(3, { i: ['rv', 'rw'], j: ['rv', 'rw'] }))
  assert.deepEqual(elementsOf(hinged, 3)[0]?.releases, {
    i: ['rv', 'rw'],
    j: ['rv', 'rw'],
  })
})

test('端部释放：未知分量 / 重复 → 派生层显式失败，不静默丢', () => {
  assert.throws(
    () => deriveAnalysisModel(withMemberReleases(3, { i: ['rx'] })),
    /member-release-invalid[\s\S]*未知自由度/,
  )
  assert.throws(
    () => deriveAnalysisModel(withMemberReleases(3, { j: ['rv', 'rv'] })),
    /member-release-duplicate[\s\S]*重复释放/,
  )
})

test('端部释放：板 / 壳等非 frame 构件带释放 → 派生层显式失败（不静默丢）', () => {
  const slab: StructModel = {
    name: '单板',
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-1', '板 t=200', 'mat-6', 0.2)],
    solidSections: [],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-1',
        points: [
          [0, 0, 0],
          [4, 0, 0],
        ],
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [4, 3, 0],
          [0, 3, 0],
        ],
        releases: { i: ['rv'] },
      },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(slab),
    /member-release-type-unsupported[\s\S]*shell4/,
    '板派生 shell4，带释放必须显式失败',
  )
})
