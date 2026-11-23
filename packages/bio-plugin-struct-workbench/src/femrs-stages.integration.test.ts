import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { newGuid } from '@zhuoju36/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION, caseResultOf } from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  StagedConstructionStage,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  Support,
} from '@zhuoju36/bio-struct-analysis'
import { deriveAnalysisModel } from '@zhuoju36/bio-struct-model'
import { FemrsSolverPlugin } from '@zhuoju36/bio-struct-solver-femrs'
import type { ElementLocalEndForces } from '@zhuoju36/bio-struct-analysis'

import structWorkbenchPlugin from './index.ts'

/**
 * 真机验收：施工阶段（ADR-0022 §八 的 A–D 四个算例）。
 *
 * 全部走**装配根 + 真实 femrs 内核 + 真实派生链**：`open → runStaged → 读阶段
 * 累计/增量`，证明的不是编排顺序（替身已覆盖），而是"编排接出来的阶段子模型
 * 与累加公式，真的能算出 ADR 的解析值"。
 *
 * ## 解析值为什么对得上（而不是"差不多"）
 *
 * ADR 的算例基于 **Euler–Bernoulli** + 轴向刚度足够大。femrs 的 `frame3d`
 * 默认 Timoshenko、且按真实 A 取轴向刚度，所以测试截面显式给出
 * `Asu = Asv = 1e8`、`A = 1e6`（"剪切与轴向都刚"的极限），让数值退化为
 * EB 解。A/Iu/Iv 仍是真实量级（EI 固定），载荷是显式线荷载（与密度解耦）。
 * 这是**为了让对拍基准成立而选的数值极限**，不是物理模型。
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

/** 剪切与轴向"无限刚"的截面特性：让 Timoshenko 退化为 Euler–Bernoulli。 */
function rigidAxialProperties(I: number, J: number): NonNullable<SectionDef['properties']> {
  return { A: 1e6, Iu: I, Iv: I, J, Asu: 1e8, Asv: 1e8 }
}

/** 解析算例用的线荷载样式：向下的 q（N/m，局部 z）。 */
function linePattern(id: number, name: string, member: number, q: number): LoadPattern {
  return {
    id,
    name,
    kind: 'dead',
    loads: [{ kind: 'line', member, direction: 'local-z', q }],
  }
}

function baseDocument(args: {
  readonly name: string
  readonly members: ProjectDocument['members']
  readonly sections: readonly SectionDef[]
  readonly materials: readonly MaterialDef[]
  readonly supports: readonly Support[]
  readonly patterns: readonly LoadPattern[]
  readonly loadCases: ProjectDocument['loadCases']
  readonly documentStages?: readonly StagedConstructionStage[]
}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: args.name,
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: args.members,
    sections: args.sections,
    materials: args.materials,
    groups: [],
    supports: args.supports,
    patterns: args.patterns,
    loadCases:
      args.documentStages === undefined
        ? args.loadCases
        : [
            ...args.loadCases,
            {
              name: '施工阶段',
              type: 'staged-construction',
              spec: { type: 'staged-construction', stages: args.documentStages },
            },
          ],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: { segmentsPerMember: 1 },
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

function fixedSupport(id: number, member: number, end: 'i' | 'j'): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'fixed' }
}

/* ───────────────────────── 公共断言工具 ───────────────────────── */

/** 相对误差断言（解析对照按 ADR：≤ 1e-9）。 */
function close(actual: number, expected: number, message: string, tolerance = 1e-9): void {
  const allowed = tolerance * Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= allowed,
    `${message}：实际 ${actual}，期望 ${expected}（相对误差 ${Math.abs(actual - expected) / Math.max(1, Math.abs(expected))}）`,
  )
}

function abs(value: number): number {
  return Math.abs(value)
}

/** 端力表里某单元的分量（越界/缺段时显式失败，不静默读 0）。 */
function endForceComponent(
  table: ElementLocalEndForces | undefined,
  elementId: number,
  component: number,
): number {
  if (table === undefined) throw new Error('阶段结果没有端力表')
  const index = table.elementIds.indexOf(elementId)
  if (index < 0) throw new Error(`端力表里没有单元 ${elementId}`)
  const start = table.offsets[index]
  const end = table.offsets[index + 1]
  if (start === undefined || end === undefined || end - start <= component) {
    throw new Error(`单元 ${elementId} 的端力元组没有分量 ${component}`)
  }
  return table.values[start + component] ?? 0
}

/** 阶段累计位移里某结点的某分量（按完整模型布局）。 */
function nodeComponent(
  values: Float64Array,
  fullModel: AnalysisModel,
  nodeId: number,
  component: number,
): number {
  const index = fullModel.nodes.findIndex((node) => node.id === nodeId)
  if (index < 0) throw new Error(`完整模型里没有结点 ${nodeId}`)
  return values[index * fullModel.dofs + component] ?? 0
}

/** 第一段（固定端所在段）派生的单元 id。 */
function fixedElementIdOf(derived: ReturnType<typeof deriveAnalysisModel>): number {
  const elementId = derived.memberToElements.get(1)?.[0]
  if (elementId === undefined) throw new Error('第一段构件没有派生单元')
  return elementId
}

function sumByDof(values: Float64Array, dofs: number, dof: number): number {
  let total = 0
  for (let index = dof; index < values.length; index += dofs) total += values[index] ?? 0
  return total
}

interface Harness {
  readonly ctx: Context
  readonly runStaged: () => Promise<import('./services.ts').StagedAnalysisRun>
  readonly run: () => Promise<import('./services.ts').AnalysisRun>
  readonly dispose: () => Promise<void>
}

/** 装配根 + 真 femrs；`document` 打开后返回两个求解入口。 */
async function harnessWith(document: ProjectDocument): Promise<Harness> {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) throw new Error('未找到 femrs 产物')
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const dispose = async (): Promise<void> => {
    await femrs.dispose()
    await workbench.dispose()
  }
  try {
    ctx.structAnalysis.open(document)
    const service = ctx.structAnalysis
    // 可选能力：本装配（workbench 插件）一定提供，但接口上它是可选的。
    const runStaged = service.runStaged
    if (runStaged === undefined) {
      throw new Error('本次装配没有 runStaged 能力（workbench 插件应提供）')
    }
    return {
      ctx,
      runStaged: () => runStaged.call(service),
      run: () => service.run(),
      dispose,
    }
  } catch (error) {
    await dispose()
    throw error
  }
}

/* ───────────────────────── 算例 A：三段悬臂 ───────────────────────── */

const EI_A = 1e7 // N·m²

function cantileverDocument(withStages: boolean): ProjectDocument {
  const I = EI_A / E
  const sections: readonly SectionDef[] = [
    { id: 2, name: 'A-EB', shape: 'rect', params: {}, properties: rigidAxialProperties(I, 2e-4) },
  ]
  const materials: readonly MaterialDef[] = [{ id: 3, name: 'A-钢', kind: 'steel', E }]
  const members: ProjectDocument['members'] = [
    { id: 1, kind: 'beam', name: 'S1', sectionId: 2, materialId: 3, points: [[0, 0, 0], [3, 0, 0]] },
    { id: 2, kind: 'beam', name: 'S2', sectionId: 2, materialId: 3, points: [[3, 0, 0], [6, 0, 0]] },
    { id: 3, kind: 'beam', name: 'S3', sectionId: 2, materialId: 3, points: [[6, 0, 0], [9, 0, 0]] },
  ]
  const patterns: readonly LoadPattern[] = [
    linePattern(10, 'w1', 1, -10_000),
    linePattern(11, 'w2', 2, -10_000),
    linePattern(12, 'w3', 3, -10_000),
  ]
  const loadCases: ProjectDocument['loadCases'] = [
    {
      name: '全套',
      type: 'linear-static',
      loads: [
        { pattern: 'w1', factor: 1 },
        { pattern: 'w2', factor: 1 },
        { pattern: 'w3', factor: 1 },
      ],
      spec: { type: 'linear-static' },
    },
  ]
  const documentStages: readonly StagedConstructionStage[] = [
    { name: '第 1 段', activates: [1], loads: [{ pattern: 'w1', factor: 1 }] },
    { name: '第 2 段', activates: [2], loads: [{ pattern: 'w2', factor: 1 }] },
    { name: '第 3 段', activates: [3], loads: [{ pattern: 'w3', factor: 1 }] },
  ]
  return baseDocument({
    name: '算例 A：三段悬臂',
    members,
    sections,
    materials,
    supports: [fixedSupport(5, 1, 'i')],
    patterns,
    loadCases,
    ...(withStages ? { documentStages } : {}),
  })
}

test('算例 A（真机）：三段悬臂——阶段弯矩/挠度 = 闭式值，最终 = 一次性', { skip: SKIP }, async (t) => {
  const document = cantileverDocument(true)
  const derived = deriveAnalysisModel(document)
  const full = derived.model
  if (derived.stages === undefined) throw new Error('派生没有阶段')
  const harness = await harnessWith(document)
  try {
    const run = await harness.runStaged()
    assert.equal(run.stages.length, 3)
    assert.match(run.inputHash, /^[0-9a-f]{8}$/)

    // ── 每阶段末：固定端弯矩 / 当前自由端挠度 / 累计反力 ──────────
    for (const [index, stage] of run.stages.entries()) {
      const k = index + 1
      const L = 3 * k
      const moment = (10_000 * L * L) / 2 // wL²/2 = 45/180/405 kN·m
      const deflection = (10_000 * L ** 4) / (8 * EI_A) // wL⁴/(8EI)
      const tipNode = derived.memberToNodes.get(k)?.at(-1)
      assert.ok(tipNode !== undefined, `第 ${k} 段没有派生结点`)
      const elementId = derived.memberToElements.get(1)?.[0]
      assert.ok(elementId !== undefined)

      // 固定端弯矩：单元 1 的 i 端绕局部 y 的弯矩（分量 4，绝对值）。
      close(
        abs(endForceComponent(stage.cumulative.endForces, elementId, 4)),
        moment,
        `第 ${k} 阶段固定端弯矩`,
      )
      // 当前自由端挠度（uz）。
      close(
        abs(nodeComponent(stage.cumulative.displacements, full, tipNode, 2)),
        deflection,
        `第 ${k} 阶段自由端挠度`,
      )
      // 每阶段末整体平衡：ΣRz = 已施加荷载 30k kN。
      assert.ok(stage.cumulative.reactions !== undefined)
      close(
        sumByDof(stage.cumulative.reactions, full.dofs, 2),
        30_000 * k,
        `第 ${k} 阶段竖向反力`,
      )
      t.diagnostic(
        `第 ${k} 段：M=${abs(endForceComponent(stage.cumulative.endForces, elementId, 4)).toFixed(3)} N·m` +
          `（期望 ${moment.toFixed(3)}），δ=${abs(nodeComponent(stage.cumulative.displacements, full, tipNode, 2)).toExponential(9)} m` +
          `（期望 ${deflection.toExponential(9)}）`,
      )
    }

    // ── 最终阶段 = 一次性（静定：必须完全相同） ──────────────────
    const oneShot = await harness.run()
    const oneShotCase = caseResultOf(oneShot.result, '全套')
    assert.ok(oneShotCase?.displacements !== undefined && oneShotCase.localEndForces !== undefined)
    const finalStage = run.stages[2]
    assert.ok(finalStage !== undefined)
    const tipNode = derived.memberToNodes.get(3)?.at(-1)
    assert.ok(tipNode !== undefined)

    // 钉住**最容易漏掉的那一项**：第 3 阶段末的"增量"挠度恰好是 0.550125 m
    // （= 0.820125 − 0.270 的刚体延伸），而累计必须是 0.820125。漏刚体延伸的实现
    // 会把增量直接当成累计，得到 0.550125（−32.9%）——内力却仍然是对的（静定）。
    close(
      abs(nodeComponent(finalStage.incremental.displacements, full, tipNode, 2)),
      0.550125,
      '第 3 阶段增量挠度（不含刚体延伸）',
    )
    assert.ok(
      Math.abs(
        abs(nodeComponent(finalStage.cumulative.displacements, full, tipNode, 2)) - 0.550125,
      ) > 0.01,
      '累计挠度不能是"漏刚体延伸"的 0.550125',
    )
    close(
      abs(endForceComponent(oneShotCase.localEndForces, fixedElementIdOf(derived), 4)),
      405_000,
      '一次性固定端弯矩',
    )
    close(
      nodeComponent(finalStage.cumulative.displacements, full, tipNode, 2),
      nodeComponent(oneShotCase.displacements, full, tipNode, 2),
      '最终阶段自由端挠度必须等于一次性（静定）',
    )
    const fixedElementId = derived.memberToElements.get(1)?.[0]
    assert.ok(fixedElementId !== undefined)
    close(
      endForceComponent(finalStage.cumulative.endForces, fixedElementId, 4),
      endForceComponent(oneShotCase.localEndForces, fixedElementId, 4),
      '最终阶段固定端弯矩必须等于一次性（静定）',
    )
    t.diagnostic(
      `最终阶段 δ=${nodeComponent(finalStage.cumulative.displacements, full, tipNode, 2)}，` +
        `一次性 δ=${nodeComponent(oneShotCase.displacements, full, tipNode, 2)}`,
    )
  } finally {
    await harness.dispose()
  }
})

/* ───────────────────────── 算例 B：两层框架 ───────────────────────── */

function frameDocument(withStages: boolean): ProjectDocument {
  const columnSection: SectionDef = {
    id: 2,
    name: '柱（EI）',
    shape: 'rect',
    params: {},
    // 柱 EI = 3e10 × 1e-3 = 3e7 N·m²；梁 EI = 4 倍。
    properties: { A: 1e7, Iu: 1e-3, Iv: 1e-3, J: 2e-3, Asu: 1e8, Asv: 1e8 },
  }
  const beamSection: SectionDef = {
    id: 3,
    name: '梁（4EI）',
    shape: 'rect',
    params: {},
    properties: { A: 1e7, Iu: 4e-3, Iv: 4e-3, J: 8e-3, Asu: 1e8, Asv: 1e8 },
  }
  const materials: readonly MaterialDef[] = [{ id: 4, name: 'B-钢', kind: 'steel', E }]
  const members: ProjectDocument['members'] = [
    { id: 1, kind: 'column', name: 'C1', sectionId: 2, materialId: 4, points: [[0, 0, 0], [0, 0, 3]] },
    { id: 2, kind: 'column', name: 'C2', sectionId: 2, materialId: 4, points: [[6, 0, 0], [6, 0, 3]] },
    { id: 3, kind: 'beam', name: 'B1', sectionId: 3, materialId: 4, points: [[0, 0, 3], [6, 0, 3]] },
    { id: 4, kind: 'column', name: 'C3', sectionId: 2, materialId: 4, points: [[0, 0, 3], [0, 0, 6]] },
    { id: 5, kind: 'column', name: 'C4', sectionId: 2, materialId: 4, points: [[6, 0, 3], [6, 0, 6]] },
    { id: 6, kind: 'beam', name: 'B2', sectionId: 3, materialId: 4, points: [[0, 0, 6], [6, 0, 6]] },
  ]
  const patterns: readonly LoadPattern[] = [
    linePattern(10, '一层 q', 3, -10_000),
    linePattern(11, '二层 q', 6, -10_000),
  ]
  const loadCases: ProjectDocument['loadCases'] = [
    {
      name: '两层',
      type: 'linear-static',
      loads: [
        { pattern: '一层 q', factor: 1 },
        { pattern: '二层 q', factor: 1 },
      ],
      spec: { type: 'linear-static' },
    },
  ]
  const documentStages: readonly StagedConstructionStage[] = [
    {
      name: '阶段 1（下层）',
      activates: [1, 2, 3],
      loads: [{ pattern: '一层 q', factor: 1 }],
    },
    {
      name: '阶段 2（上层）',
      activates: [4, 5, 6],
      loads: [{ pattern: '二层 q', factor: 1 }],
    },
  ]
  return baseDocument({
    name: '算例 B：两层框架',
    members,
    sections: [columnSection, beamSection],
    materials,
    supports: [fixedSupport(5, 1, 'i'), fixedSupport(6, 2, 'i')],
    patterns,
    loadCases,
    ...(withStages ? { documentStages } : {}),
  })
}

test('算例 B（真机）：两层框架——下柱柱顶 15.000→12.391、上柱柱底 5.217（不是 14.348/20.217）', { skip: SKIP }, async (t) => {
  const document = frameDocument(true)
  const derived = deriveAnalysisModel(document)
  const harness = await harnessWith(document)
  try {
    const run = await harness.runStaged()
    const oneShot = await harness.run()
    const oneShotCase = caseResultOf(oneShot.result, '两层')
    assert.ok(oneShotCase?.localEndForces !== undefined)

    const lowerColumn = derived.memberToElements.get(1)?.[0]
    const upperColumn = derived.memberToElements.get(4)?.[0]
    const lowerBeam = derived.memberToElements.get(3)?.[0]
    const upperBeam = derived.memberToElements.get(6)?.[0]
    assert.ok(
      lowerColumn !== undefined && upperColumn !== undefined &&
        lowerBeam !== undefined && upperBeam !== undefined,
    )

    const stage1 = run.stages[0]
    const stage2 = run.stages[1]
    assert.ok(stage1 !== undefined && stage2 !== undefined)

    const read = (
      table: ElementLocalEndForces | undefined,
      elementId: number,
      component: number,
    ): number => abs(endForceComponent(table, elementId, component))

    // 阶段 1 末（施工控制值）：下柱柱顶 15.000、柱底 7.500、一层梁端 15.000、轴力 30。
    close(read(stage1.cumulative.endForces, lowerColumn, 11), 15_000, '阶段 1 下柱柱顶弯矩')
    close(read(stage1.cumulative.endForces, lowerColumn, 5), 7_500, '阶段 1 下柱柱底弯矩')
    close(read(stage1.cumulative.endForces, lowerBeam, 4), 15_000, '阶段 1 一层梁端弯矩')
    close(read(stage1.cumulative.endForces, lowerColumn, 0), 30_000, '阶段 1 下柱轴力')

    // 阶段 2 末：下柱柱顶 12.391、柱底 6.196、上柱柱底 5.217、上柱柱顶 14.348、
    // 一层梁端 17.609、二层梁端 14.348；轴力 60/30。
    close(read(stage2.cumulative.endForces, lowerColumn, 11), (285_000 / 23), '阶段 2 下柱柱顶弯矩')
    close(read(stage2.cumulative.endForces, lowerColumn, 5), (285_000 / 46), '阶段 2 下柱柱底弯矩')
    close(read(stage2.cumulative.endForces, upperColumn, 5), (120_000 / 23), '阶段 2 上柱柱底弯矩')
    close(read(stage2.cumulative.endForces, upperColumn, 11), (330_000 / 23), '阶段 2 上柱柱顶弯矩')
    close(read(stage2.cumulative.endForces, lowerBeam, 4), (405_000 / 23), '阶段 2 一层梁端弯矩')
    close(read(stage2.cumulative.endForces, upperBeam, 4), (330_000 / 23), '阶段 2 二层梁端弯矩')
    close(read(stage2.cumulative.endForces, lowerColumn, 0), 60_000, '阶段 2 下柱轴力')
    close(read(stage2.cumulative.endForces, upperColumn, 0), 30_000, '阶段 2 上柱轴力')

    // 一次性（对照）：下柱柱顶 7.826、柱底 3.913、上柱柱底 14.348、柱顶 16.957。
    close(read(oneShotCase.localEndForces, lowerColumn, 11), (180_000 / 23), '一次性下柱柱顶弯矩')
    close(read(oneShotCase.localEndForces, lowerColumn, 5), (90_000 / 23), '一次性下柱柱底弯矩')
    close(read(oneShotCase.localEndForces, upperColumn, 5), (330_000 / 23), '一次性上柱柱底弯矩')
    close(read(oneShotCase.localEndForces, upperColumn, 11), (390_000 / 23), '一次性上柱柱顶弯矩')
    close(read(oneShotCase.localEndForces, lowerBeam, 4), (510_000 / 23), '一次性一层梁端弯矩')
    close(read(oneShotCase.localEndForces, upperBeam, 4), (390_000 / 23), '一次性二层梁端弯矩')

    // 施工峰值 / 一次性 / 施工完成态的相对差（ADR §三 的 58.3% / 91.7%）。
    const peak = read(stage1.cumulative.endForces, lowerColumn, 11)
    const complete = read(stage2.cumulative.endForces, lowerColumn, 11)
    const single = read(oneShotCase.localEndForces, lowerColumn, 11)
    close(peak / single - 1, 0.91667, '施工峰值比一次性高 91.7%', 1e-3)
    close(complete / single - 1, 0.58333, '施工完成态比一次性高 58.3%', 1e-3)

    // 反力平衡：阶段 1 ΣRz = 60 kN（每柱 30），阶段 2 = 120 kN（每柱 60）。
    const full = derived.model
    assert.ok(stage1.cumulative.reactions !== undefined && stage2.cumulative.reactions !== undefined)
    close(sumByDof(stage1.cumulative.reactions, full.dofs, 2), 60_000, '阶段 1 总反力')
    close(sumByDof(stage2.cumulative.reactions, full.dofs, 2), 120_000, '阶段 2 总反力')

    // 上柱柱底必须 ≈ 5.217：不是一次性的 14.348，也不是"新结点安装转角当 0"的 20.217。
    const upperBase = read(stage2.cumulative.endForces, upperColumn, 5)
    assert.ok(Math.abs(upperBase - 330_000 / 23) > 5_000, '不能等于一次性的 14.348')
    assert.ok(Math.abs(upperBase - 20_217) > 5_000, '不能等于"安装转角当 0"的 20.217')

    t.diagnostic(
      `阶段 1 下柱顶 ${peak / 1000} kN·m；阶段 2 下柱顶 ${complete / 1000} kN·m；` +
        `一次性 ${single / 1000} kN·m；上柱柱底 ${upperBase / 1000} kN·m`,
    )
  } finally {
    await harness.dispose()
  }
})

/* ───────────────────── 算例 C：并联两柱（出生零应力） ───────────────────── */

function parallelBarsDocument(withStageTwoLoad: boolean): ProjectDocument {
  const k = 1e8 // 任一刚度：两根相同即可
  const area = 0.01
  const sections: readonly SectionDef[] = [
    {
      id: 2,
      name: 'C-轴向',
      shape: 'rect',
      params: {},
      properties: { A: area, Iu: 1e-6, Iv: 1e-6, J: 1e-6, Asu: 1e8, Asv: 1e8 },
    },
  ]
  // E 使 EA/L = 1e8：E = k·L/A = 3e10。
  const materials: readonly MaterialDef[] = [{ id: 3, name: 'C-钢', kind: 'steel', E: k * 3 / area }]
  const members: ProjectDocument['members'] = [
    { id: 1, kind: 'beam', name: 'bar-1', sectionId: 2, materialId: 3, points: [[0, 0, 0], [3, 0, 0]] },
    { id: 2, kind: 'beam', name: 'bar-2', sectionId: 2, materialId: 3, points: [[0, 0, 0], [3, 0, 0]] },
  ]
  const thrust = (id: number, name: string): LoadPattern => ({
    id,
    name,
    kind: 'live',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 100_000 } }],
  })
  // 一次性对照必须用**一条** 200 kN 的声明：派生把"同一结点多处结点荷载声明"
  // 当作显式失败（两份样式各加 100 kN 不是"静默相加"，而是"该合并没合并"）。
  const combined: LoadPattern = {
    id: 12,
    name: 'P 合计',
    kind: 'live',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 200_000 } }],
  }
  const patterns: readonly LoadPattern[] = [thrust(10, 'P1'), thrust(11, 'ΔP'), combined]
  const loadCases: ProjectDocument['loadCases'] = [
    { name: '两根一根不落', type: 'linear-static', loads: [{ pattern: 'P 合计', factor: 1  }], spec: { type: 'linear-static' } },
  ]
  const documentStages: readonly StagedConstructionStage[] = [
    { name: '阶段 1', activates: [1], loads: [{ pattern: 'P1', factor: 1 }] },
    {
      name: '阶段 2',
      activates: [2],
      loads: withStageTwoLoad ? [{ pattern: 'ΔP', factor: 1 }] : [],
    },
  ]
  return baseDocument({
    name: '算例 C：并联两柱',
    members,
    sections,
    materials,
    supports: [fixedSupport(5, 1, 'i')],
    patterns,
    loadCases,
    documentStages,
  })
}

test('算例 C（真机）：出生即无应力——构件内力 150 / 50（不是 100 / 100）', { skip: SKIP }, async (t) => {
  const document = parallelBarsDocument(true)
  const derived = deriveAnalysisModel(document)
  const bar1 = derived.memberToElements.get(1)?.[0]
  const bar2 = derived.memberToElements.get(2)?.[0]
  assert.ok(bar1 !== undefined && bar2 !== undefined)
  const harness = await harnessWith(document)
  try {
    const run = await harness.runStaged()
    const stage2 = run.stages[1]
    assert.ok(stage2 !== undefined)
    const axial = (elementId: number): number =>
      abs(endForceComponent(stage2.cumulative.endForces, elementId, 0))
    close(axial(bar1), 150_000, '阶段 2 构件 1 轴力')
    close(axial(bar2), 50_000, '阶段 2 构件 2 轴力')
    t.diagnostic(`阶段 2：构件 1 = ${axial(bar1) / 1000} kN，构件 2 = ${axial(bar2) / 1000} kN`)

    // 一次性对照：两根从开始就在，各 100 kN。
    const oneShot = await harness.run()
    const oneShotCase = caseResultOf(oneShot.result, '两根一根不落')
    assert.ok(oneShotCase?.localEndForces !== undefined)
    close(abs(endForceComponent(oneShotCase.localEndForces, bar1, 0)), 100_000, '一次性构件 1 轴力')
    close(abs(endForceComponent(oneShotCase.localEndForces, bar2, 0)), 100_000, '一次性构件 2 轴力')
  } finally {
    await harness.dispose()
  }
})

test('算例 C（真机）：阶段 2 不加载时，新构件内力恰好 0、既有构件不变', { skip: SKIP }, async (t) => {
  const document = parallelBarsDocument(false)
  const derived = deriveAnalysisModel(document)
  const bar1 = derived.memberToElements.get(1)?.[0]
  const bar2 = derived.memberToElements.get(2)?.[0]
  assert.ok(bar1 !== undefined && bar2 !== undefined)
  const full = derived.model
  const harness = await harnessWith(document)
  try {
    const run = await harness.runStaged()
    const stage1 = run.stages[0]
    const stage2 = run.stages[1]
    assert.ok(stage1 !== undefined && stage2 !== undefined)
    close(
      abs(endForceComponent(stage2.cumulative.endForces, bar2, 0)),
      0,
      '无荷载激活：新构件轴力必须恰好 0',
      1e-12,
    )
    close(
      abs(endForceComponent(stage2.cumulative.endForces, bar1, 0)),
      abs(endForceComponent(stage1.cumulative.endForces, bar1, 0)),
      '既有构件内力不变',
    )
    for (let index = 0; index < stage1.cumulative.displacements.length; index++) {
      close(
        stage2.cumulative.displacements[index] ?? 0,
        stage1.cumulative.displacements[index] ?? 0,
        `位移分量 ${index} 不变`,
        1e-12,
      )
    }
    t.diagnostic(`阶段 2 增量位移范数 = ${Math.hypot(...stage2.incremental.displacements)}`)
    void full
  } finally {
    await harness.dispose()
  }
})

/* ──────────────── 算例 D：单阶段自重 = 一次性 gravity ──────────────── */

function selfWeightDocument(withStages: boolean): ProjectDocument {
  const columnSection: SectionDef = {
    id: 2,
    name: 'D-柱',
    shape: 'rect',
    params: { b: 0.4, h: 0.4 },
  }
  const beamSection: SectionDef = {
    id: 3,
    name: 'D-梁',
    shape: 'rect',
    params: { b: 0.3, h: 0.6 },
  }
  const wallSection: SectionDef = {
    id: 4,
    name: 'D-墙',
    shape: 'rect',
    params: { thickness: 0.2 },
  }
  const materials: readonly MaterialDef[] = [
    { id: 5, name: 'D-混凝土', kind: 'concrete', E, nu: 0.2, density: 2500 },
  ]
  const members: ProjectDocument['members'] = [
    { id: 1, kind: 'column', name: 'C1', sectionId: 2, materialId: 5, points: [[0, 0, 0], [0, 0, 3]] },
    { id: 2, kind: 'column', name: 'C2', sectionId: 2, materialId: 5, points: [[6, 0, 0], [6, 0, 3]] },
    { id: 3, kind: 'beam', name: 'B1', sectionId: 3, materialId: 5, points: [[0, 0, 3], [6, 0, 3]] },
    { id: 4, kind: 'column', name: 'C3', sectionId: 2, materialId: 5, points: [[0, 0, 3], [0, 0, 6]] },
    { id: 5, kind: 'column', name: 'C4', sectionId: 2, materialId: 5, points: [[6, 0, 3], [6, 0, 6]] },
    { id: 6, kind: 'beam', name: 'B2', sectionId: 3, materialId: 5, points: [[0, 0, 6], [6, 0, 6]] },
    {
      id: 7,
      kind: 'wall',
      name: 'W1',
      sectionId: 4,
      materialId: 5,
      points: [[0, 0, 0], [6, 0, 3]],
      corners: [
        [0, 0, 0],
        [0, 0, 3],
        [6, 0, 3],
        [6, 0, 0],
      ],
    },
  ]
  const patterns: readonly LoadPattern[] = [
    { id: 10, name: '自重', kind: 'dead', selfWeightMultiplier: 1, loads: [] },
  ]
  const loadCases: ProjectDocument['loadCases'] = [
    { name: '自重', type: 'linear-static', loads: [{ pattern: '自重', factor: 1  }], spec: { type: 'linear-static' } },
  ]
  const documentStages: readonly StagedConstructionStage[] = [
    { name: '一次建成', activates: [1, 2, 3, 4, 5, 6, 7], loads: [{ pattern: '自重', factor: 1 }] },
  ]
  return baseDocument({
    name: '算例 D：单阶段自重',
    members,
    sections: [columnSection, beamSection, wallSection],
    materials,
    supports: [fixedSupport(5, 1, 'i'), fixedSupport(6, 2, 'i')],
    patterns,
    loadCases,
    ...(withStages ? { documentStages } : {}),
  })
}

test('算例 D（真机）：单阶段自重 ≡ 一次性 gravity（位移/反力/端力，1e-9）', { skip: SKIP }, async (t) => {
  const stagedDoc = selfWeightDocument(true)
  const oneShotDoc = selfWeightDocument(false)
  const derived = deriveAnalysisModel(stagedDoc)
  const harness = await harnessWith(stagedDoc)
  try {
    const staged = await harness.runStaged()
    assert.equal(staged.stages.length, 1)
    const stage = staged.stages[0]
    assert.ok(stage !== undefined)
    assert.ok(stage.cumulative.reactions !== undefined && stage.cumulative.endForces !== undefined)

    // 换成一次性文档重开（同一份几何/材料/自重样式，只是没有阶段）。
    harness.ctx.structAnalysis.open(oneShotDoc)
    const oneShot = await harness.ctx.structAnalysis.run()
    const oneShotCase = caseResultOf(oneShot.result, '自重')
    assert.ok(
      oneShotCase?.displacements !== undefined &&
        oneShotCase.reactions !== undefined &&
        oneShotCase.localEndForces !== undefined,
    )

    // 位移逐分量、反力逐分量、端力逐分量都必须相等（同一内核路径）。
    for (let index = 0; index < oneShotCase.displacements.length; index++) {
      close(
        stage.cumulative.displacements[index] ?? 0,
        oneShotCase.displacements[index] ?? 0,
        `位移分量 ${index}`,
      )
    }
    for (let index = 0; index < oneShotCase.reactions.length; index++) {
      close(
        stage.cumulative.reactions[index] ?? 0,
        oneShotCase.reactions[index] ?? 0,
        `反力分量 ${index}`,
      )
    }
    assert.equal(
      stage.cumulative.endForces.elementIds.length,
      oneShotCase.localEndForces.elementIds.length,
      '端力表的单元数应相同',
    )
    for (let index = 0; index < stage.cumulative.endForces.values.length; index++) {
      close(
        stage.cumulative.endForces.values[index] ?? 0,
        oneShotCase.localEndForces.values[index] ?? 0,
        `端力分量 ${index}`,
      )
    }
    t.diagnostic(
      `单阶段自重：ΣRz=${sumByDof(stage.cumulative.reactions, derived.model.dofs, 2).toFixed(3)} N`,
    )
    void derived
  } finally {
    await harness.dispose()
  }
})
