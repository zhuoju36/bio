/**
 * **荷载数值验收**：施加/删除一条荷载后，求解结果必须与手算逐项对上。
 *
 * 这组用例回答两个问题，缺一不可：
 *
 *  1. **反力/弯矩对不对**（静力平衡）——反力对但内力错的情况很少，但"只对总数
 *     不对分布"是真实存在的（荷载挂错构件、分段缩水）；
 *  2. **变形方向与形状对不对**——反力对、弯矩对、但**变形朝上**是结构软件里最
 *     容易被忽略的一类错误，用户一眼就能看出"这不对"。所以这里同时断言符号、
 *     单调性、对称性与曲线形状，而不只是最大值。
 *
 * ## 与经典公式的差：Timoshenko 剪切变形
 *
 * 内核 `frame3d` 默认是 **Timoshenko 梁**（含剪切变形），不是 Euler–Bernoulli：
 *
 *   简支梁均布：δ = 5wL⁴/(384EI) + wL²/(8·G·A_s)
 *   悬臂端集中力：δ = PL³/(3EI) + P·L/(G·A_s)
 *
 * 其中 `G = E/(2(1+ν))`、`A_s = (5/6)·b·h`。所以这里的对拍用**含剪切的闭式解**
 * （1e-9 相对），并把纯弯曲项单独打印出来——例如简支梁弯曲项 1.0417e-3 m、
 * 剪切项 2.4e-5 m，合计 1.0657e-3 m。若断言成纯 Euler 的 1.0417e-3，等于在
 * 断言错误的物理模型；内核若退回 Euler，剪切项会变成 0，这里的公式会立刻失败。
 *
 * 支座转角与反力在 Timoshenko 下与 Euler 相同（剪切不贡献端点转角），
 * 因此转角仍按经典公式 1e-9 对拍。
 *
 * ## 为什么是"链"而不是一根 6 m 构件
 *
 * 文档层的 `frame3d` 要求一根构件**恰好两个控制点**；要采样沿长度的 9 个点
 * （验证形状而不只是最大值），必须把梁拆成 8 段、各 0.75 m 的构件链。
 * 简支梁只有两个支座落在同一直线上，在三维里仍是"绕自身轴的刚体扭转"机构，
 * 所以两端各加一根**垂直短梁**（远端固结）约束扭转；短梁两端竖向位移都受约束、
 * 不承受竖向荷载，因此竖向弯曲仍等价于单跨简支梁（反力、挠度与手算一致）。
 */

import assert from 'node:assert/strict'
import { caseResultOf } from '@building-in-one/bio-struct-analysis'
import { test } from 'node:test'

import type {
  DocumentMember,
  Load,
  MaterialDef,
  ProjectDocument,
  ProjectDocumentV7,
  FrameSectionDef,
  Support,
} from '@building-in-one/bio-struct-analysis'
import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  documentV7FromV6Shape,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import { loadsRequest, loadsSnapshot } from '@building-in-one/bio-plugin-struct-workbench'
import type { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'

import { buildStructSnapshot } from './struct-snapshot.ts'
import { FEMRS_PATH, FEMRS_SKIP, createTestWorkbench } from './struct-wiring-test-helpers.ts'

/* ─────────────────────────── 手算常量 ─────────────────────────── */

const B = 0.3
const H = 0.6
/** 强轴惯性矩（绕局部 y 弯曲，竖向荷载在局部 z）：b·h³/12。 */
const I = (B * H ** 3) / 12
const E = 3.0e10
const NU = 0.2
const G = E / (2 * (1 + NU))
/** 矩形截面剪切面积 κ·A，κ = 5/6。 */
const SHEAR_AREA = (5 / 6) * B * H
/** 简支梁跨长 6 m、均布 10 kN/m。 */
const SPAN = 6
const W = 10_000
/** 悬臂长 3 m、端部集中力 10 kN。 */
const CANTILEVER = 3
const P = 10_000

const SECTION: FrameSectionDef = {
  id: 10,
  name: '300×600',
  shape: 'rect',
  params: { b: B, h: H },
}
const C30: MaterialDef = {
  id: 11,
  name: 'C30',
  kind: 'concrete',
  E,
  nu: NU,
}

/** 相对误差断言；`expected` 不能是 0（那种情况另写绝对断言）。 */
function assertRelative(actual: number, expected: number, tolerance: number, label: string): void {
  const error = Math.abs((actual - expected) / expected)
  assert.ok(
    error < tolerance,
    `${label}：计算 ${actual} vs 期望 ${expected}，相对误差 ${error.toExponential(3)} 超限 ${tolerance.toExponential(3)}`,
  )
}

/** 沿 X 轴把一根梁拆成 `segments` 段（每段 2 个控制点），返回构件与支座描述。 */
function beamChain(length: number, segments: number, firstId: number): DocumentMember[] {
  const members: DocumentMember[] = []
  for (let index = 0; index < segments; index += 1) {
    members.push({
      id: firstId + index,
      kind: 'frame',
      name: `B${index + 1}`,
      sectionId: SECTION.id,
      materialId: C30.id,
      points: [
        [(length * index) / segments, 0, 0],
        [(length * (index + 1)) / segments, 0, 0],
      ],
    })
  }
  return members
}

/** v7 夹具：v6 坐标 / 荷载写法在**打开时**由构造核心落成 joints。 */
function v7(document: ProjectDocument): ProjectDocumentV7 {
  return documentV7FromV6Shape(document).document
}

function baseDocument(
  members: readonly DocumentMember[],
  supports: readonly Support[],
  loads: readonly Load[],
  nextId: number,
): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '荷载数值验收',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId,
    members,
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports,
    patterns: [{ id: 4, name: '恒载', kind: 'dead', loads }],
    loadCases: [{ name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } }],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/**
 * 简支梁（8 段构件链）+ 两根抗扭短梁。
 *
 * 短梁与主梁垂直（沿 Y），远端 pinned：它约束主梁绕自身轴的刚体扭转，
 * 但两端竖向位移都被约束、本身无荷载，所以不参与竖向弯曲。
 */
function simplySupportedDocument(loads: readonly Load[]): ProjectDocument {
  const main = beamChain(SPAN, 8, 1)
  const lastMain = main.length
  const braceA: DocumentMember = {
    id: 20,
    kind: 'frame',
    name: 'TA',
    sectionId: SECTION.id,
    materialId: C30.id,
    points: [
      [0, 0, 0],
      [0, 0.5, 0],
    ],
  }
  const braceB: DocumentMember = {
    id: 21,
    kind: 'frame',
    name: 'TB',
    sectionId: SECTION.id,
    materialId: C30.id,
    points: [
      [SPAN, 0, 0],
      [SPAN, 0.5, 0],
    ],
  }
  const supports: Support[] = [
    { id: 30, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'pinned' },
    { id: 31, target: { kind: 'member-end', member: lastMain, end: 'j' }, preset: 'roller' },
    { id: 32, target: { kind: 'member-end', member: braceA.id, end: 'j' }, preset: 'pinned' },
    { id: 33, target: { kind: 'member-end', member: braceB.id, end: 'j' }, preset: 'pinned' },
  ]
  return baseDocument([...main, braceA, braceB], supports, loads, 40)
}

/** 悬臂梁（8 段构件链），固定端在 x=0、自由端在 x=3。 */
function cantileverDocument(loads: readonly Load[]): ProjectDocument {
  const main = beamChain(CANTILEVER, 8, 1)
  const supports: Support[] = [
    { id: 30, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
  ]
  return baseDocument(main, supports, loads, 40)
}

/** 8 条线荷载，每条落在链上的一段：整跨均布 w。 */
function uniformLoads(segments: number): readonly Load[] {
  return Array.from({ length: segments }, (_, index) => ({
    kind: 'line' as const,
    member: index + 1,
    direction: 'local-z' as const,
    q: -W,
  }))
}

interface RunContext {
  readonly workbench: StructWorkbench
  readonly run: Awaited<ReturnType<StructWorkbench['run']>>
  readonly dofs: number
  readonly nodes: readonly { readonly id: number; readonly coords: readonly [number, number, number] }[]
  /** 全部结点数（含抗扭短梁的远端）——反力数组按它 × dofs 布局。 */
  readonly nodeCount: number
}

/** 打开文档并求解一次；`nodes` 取主梁上的结点（按 x 排序）。 */
async function solve(document: ProjectDocument): Promise<RunContext> {
  const workbench = createTestWorkbench(FEMRS_PATH!)
  workbench.open(v7(document))
  const run = await workbench.run()
  const derived = workbench.derivedModel()
  assert.ok(derived !== undefined, '文档必须可派生')
  const nodes = [...derived.model.nodes]
    .filter((node) => node.coords[1] === 0 && node.coords[2] === 0)
    .sort((left, right) => left.coords[0] - right.coords[0])
  return { workbench, run, dofs: run.dofs, nodes, nodeCount: derived.model.nodes.length }
}

/** 某个结点的某个平动分量。 */
function translation(context: RunContext, nodeId: number, axis: 0 | 1 | 2): number {
  const displacements = caseResultOf(context.run.result, '恒载')?.displacements
  assert.ok(displacements !== undefined, '静力求解必须给出位移')
  return displacements[(nodeId - 1) * context.dofs + axis] ?? Number.NaN
}

/** 某个结点的某个转动分量（dofs=6 时才有）。 */
function rotation(context: RunContext, nodeId: number, axis: 'x' | 'y' | 'z'): number {
  const displacements = caseResultOf(context.run.result, '恒载')?.displacements
  assert.ok(displacements !== undefined, '静力求解必须给出位移')
  const index = axis === 'x' ? 3 : axis === 'y' ? 4 : 5
  return displacements[(nodeId - 1) * context.dofs + index] ?? Number.NaN
}

/** 某个结点某个自由度上的支座反力。 */
function reaction(context: RunContext, nodeId: number, dof: number): number {
  const reactions = caseResultOf(context.run.result, '恒载')?.reactions
  assert.ok(reactions !== undefined, '静力求解必须给出反力')
  return reactions[(nodeId - 1) * context.dofs + dof] ?? Number.NaN
}

/** 按构件 id 取它的派生单元 id 与首尾端力（12 元组）。 */
function endForcesOf(
  context: RunContext,
  memberId: number,
): { readonly first: readonly number[]; readonly last: readonly number[] } | undefined {
  const caseResult = caseResultOf(context.run.result, '恒载')
  assert.ok(caseResult?.localEndForces !== undefined, '需要端力')
  // `derivedModel()` 只转出 `{ model, fingerprint }`（服务面契约），构件→单元的
  // 映射在 DerivationResult 上；这里用纯函数重新派生一次取映射（不碰工作台状态）。
  const elementIds = StructModelStore.from(context.workbench.document()).derive().memberToElements.get(
    memberId,
  )
  const table = caseResult.localEndForces
  if (elementIds === undefined || elementIds.length === 0) return undefined
  const byElement = new Map<number, readonly number[]>()
  for (let index = 0; index < table.elementIds.length; index += 1) {
    const start = table.offsets[index]
    const end = table.offsets[index + 1]
    const elementId = table.elementIds[index]
    if (start === undefined || end === undefined || elementId === undefined) continue
    byElement.set(elementId, Array.from(table.values.slice(start, end)))
  }
  const firstElement = elementIds[0]
  const lastElement = elementIds[elementIds.length - 1]
  if (firstElement === undefined || lastElement === undefined) return undefined
  const first = byElement.get(firstElement)
  const last = byElement.get(lastElement)
  if (first === undefined || last === undefined) return undefined
  return { first, last }
}

/* ─────────────────────────── ① 简支梁均布 ─────────────────────────── */

test(
  '数值①：简支梁 L=6 m、w=10 kN/m —— 反力 30 kN、跨中弯矩 45 kN·m、挠度向下且形状对称',
  { skip: FEMRS_SKIP },
  async (t) => {
    const context = await solve(simplySupportedDocument(uniformLoads(8)))
    const { nodes } = context
    assert.equal(nodes.length, 9, '8 段链应有 9 个主梁结点（含跨中）')
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    const mid = nodes[4]
    assert.ok(first !== undefined && last !== undefined && mid !== undefined)
    assert.ok(Math.abs(mid.coords[0] - SPAN / 2) < 1e-12, '第 5 个结点必须在跨中')

    // ① 反力：两端各 wL/2 = 30 kN，向上为正（支座对结构的作用力）。
    const expectedReaction = (W * SPAN) / 2
    const leftReaction = reaction(context, first.id, 2)
    const rightReaction = reaction(context, last.id, 2)
    assertRelative(leftReaction, expectedReaction, 1e-9, '左端反力 Rz')
    assertRelative(rightReaction, expectedReaction, 1e-9, '右端反力 Rz')
    assert.ok(leftReaction > 0, '竖向向下荷载 → 支座反力必须向上（正号）')
    assert.ok(
      Math.abs(leftReaction - rightReaction) < 1e-9 * expectedReaction,
      '对称结构/对称荷载 → 两端反力必须相等',
    )

    // ② 跨中弯矩：M = R·L/2 − (w·L/2)·(L/4) = 45 kN·m（与端力表互相印证）。
    const midMoment = leftReaction * (SPAN / 2) - (W * SPAN) / 2 * (SPAN / 4)
    assertRelative(midMoment, 45_000, 1e-9, '跨中弯矩（静力平衡）')
    const leftHalf = endForcesOf(context, 4)
    const rightHalf = endForcesOf(context, 5)
    assert.ok(leftHalf !== undefined && rightHalf !== undefined, '跨中两侧单元必须有端力')
    // 端力 12 元组：[N,Vy,Vz,T,My,Mz, …j 端]；竖弯绕局部 y → 取 My。
    assertRelative(Math.abs(leftHalf.last[10] ?? Number.NaN), 45_000, 1e-9, '跨中左段 j 端 My')
    assertRelative(Math.abs(rightHalf.first[4] ?? Number.NaN), 45_000, 1e-9, '跨中右段 i 端 My')

    // ③ 跨中挠度：Timoshenko 闭式解（弯曲项就是任务书的 1.0417e-3 m）。
    const bending = (-5 * W * SPAN ** 4) / (384 * E * I)
    const shear = (-W * SPAN ** 2) / (8 * G * SHEAR_AREA)
    const expectedDeflection = bending + shear
    assertRelative(bending, -1.0416666666666666e-3, 1e-12, '纯弯曲项 5wL⁴/384EI')
    const midDeflection = translation(context, mid.id, 2)
    assertRelative(midDeflection, expectedDeflection, 1e-9, '跨中挠度 δ（Timoshenko）')
    assert.ok(midDeflection < 0, 'Z 向上、荷载向下 → 挠度必须为负（朝下）')
    t.diagnostic(
      `跨中挠度：${midDeflection.toExponential(6)} m（弯曲 ${bending.toExponential(6)} + ` +
        `剪切 ${shear.toExponential(6)}，剪切占 ${((shear / bending) * 100).toFixed(2)}%）`,
    )

    // ④ 支座转角：Timoshenko 下与经典公式一致：θ = wL³/(24EI)。
    const expectedRotation = (W * SPAN ** 3) / (24 * E * I)
    const leftRotation = rotation(context, first.id, 'y')
    const rightRotation = rotation(context, last.id, 'y')
    assertRelative(Math.abs(leftRotation), expectedRotation, 1e-9, '左端转角')
    assertRelative(Math.abs(rightRotation), expectedRotation, 1e-9, '右端转角')
    assert.ok(leftRotation * rightRotation < 0, '简支梁两端转角必须反号')

    // ⑤ 变形形状：端点为零、全段不反号、从两端到跨中 |u| 单调增大、关于跨中对称。
    for (const node of [first, last]) {
      assert.ok(
        Math.abs(translation(context, node.id, 2)) < 1e-12,
        `支座结点 ${node.id} 的竖向位移必须为 0`,
      )
    }
    for (const node of nodes) {
      assert.ok(translation(context, node.id, 2) <= 1e-12, `结点 ${node.id} 的挠度不得反号（朝上）`)
    }
    for (let index = 1; index < 4; index += 1) {
      const previous = nodes[index - 1]
      const current = nodes[index]
      assert.ok(previous !== undefined && current !== undefined)
      assert.ok(
        Math.abs(translation(context, current.id, 2)) >
          Math.abs(translation(context, previous.id, 2)),
        `从 x=${previous.coords[0]} 到 x=${current.coords[0]} 挠度应单调增大`,
      )
    }
    const peakIndex = nodes.reduce(
      (best, node, index) =>
        Math.abs(translation(context, node.id, 2)) > Math.abs(translation(context, nodes[best]!.id, 2))
          ? index
          : best,
      0,
    )
    assert.ok(
      Math.abs((nodes[peakIndex]?.coords[0] ?? Number.NaN) - SPAN / 2) < 0.5,
      `最大挠度应出现在跨中附近（实际 x=${nodes[peakIndex]?.coords[0]}）`,
    )
    for (let index = 0; index < nodes.length; index += 1) {
      const leftNode = nodes[index]
      const rightNode = nodes[nodes.length - 1 - index]
      assert.ok(leftNode !== undefined && rightNode !== undefined)
      const leftValue = translation(context, leftNode.id, 2)
      const rightValue = translation(context, rightNode.id, 2)
      // 支座处两者都是 0：按绝对误差比，不要用 0/0 出 NaN。
      const scale = Math.max(Math.abs(leftValue), Math.abs(rightValue))
      const difference = Math.abs(leftValue - rightValue)
      assert.ok(
        scale === 0 ? difference < 1e-12 : difference / scale < 1e-9,
        `挠度关于跨中不对称：x=${leftNode.coords[0]} → ${leftValue}，x=${rightNode.coords[0]} → ${rightValue}`,
      )
    }
    assert.equal(
      caseResultOf(context.run.result, '恒载')?.reactions?.length,
      context.nodeCount * context.dofs,
      '反力数组按完整自由度布局（含抗扭短梁的远端结点）',
    )
  },
)

/* ─────────────────────────── ② 悬臂端集中力 ─────────────────────────── */

test(
  '数值②：悬臂 L=3 m、端部 P=10 kN —— 固定端 R=10 kN、M=30 kN·m、自由端挠度向下 5.716e-4 m',
  { skip: FEMRS_SKIP },
  async (t) => {
    const context = await solve(
      cantileverDocument([{ kind: 'nodal', member: 8, end: 'j', components: { fz: -P } }]),
    )
    const { nodes } = context
    assert.equal(nodes.length, 9)
    const fixed = nodes[0]
    const tip = nodes[nodes.length - 1]
    assert.ok(fixed !== undefined && tip !== undefined)
    assert.ok(Math.abs(tip.coords[0] - CANTILEVER) < 1e-12)

    // ① 固定端反力：Rz = P（向上）、弯矩 My = P·L（与荷载相反）。
    assertRelative(reaction(context, fixed.id, 2), P, 1e-9, '固定端 Rz')
    assertRelative(Math.abs(reaction(context, fixed.id, 4)), P * CANTILEVER, 1e-9, '固定端 My')
    assert.ok(reaction(context, fixed.id, 2) > 0, '向下的端荷载 → 竖向反力向上')
    assert.ok(reaction(context, fixed.id, 4) < 0, '反力矩必须与荷载产生的弯矩相反')

    // ② 自由端挠度：Timoshenko 闭式解（弯曲项 = 任务书的 5.5556e-4 m）。
    const bending = (-P * CANTILEVER ** 3) / (3 * E * I)
    const shear = (-P * CANTILEVER) / (G * SHEAR_AREA)
    const expectedDeflection = bending + shear
    assertRelative(bending, -5.555555555555556e-4, 1e-12, '纯弯曲项 PL³/3EI')
    const tipDeflection = translation(context, tip.id, 2)
    assertRelative(tipDeflection, expectedDeflection, 1e-9, '自由端挠度 δ（Timoshenko）')
    assert.ok(tipDeflection < 0, '向下的荷载 → 自由端挠度必须为负')
    t.diagnostic(
      `自由端挠度：${tipDeflection.toExponential(6)} m（弯曲 ${bending.toExponential(6)} + ` +
        `剪切 ${shear.toExponential(6)}）`,
    )

    // ③ 自由端转角：θ = PL²/(2EI)（剪切不贡献端点转角）。
    const expectedTipRotation = (P * CANTILEVER ** 2) / (2 * E * I)
    assertRelative(Math.abs(rotation(context, tip.id, 'y')), expectedTipRotation, 1e-9, '自由端转角')

    // ④ 固定端位移与转角为 0；从固定端到自由端 |u| 单调增大。
    assert.ok(Math.abs(translation(context, fixed.id, 2)) < 1e-12, '固定端位移必须为 0')
    assert.ok(Math.abs(rotation(context, fixed.id, 'y')) < 1e-12, '固定端转角必须为 0')
    for (let index = 1; index < nodes.length; index += 1) {
      const previous = nodes[index - 1]
      const current = nodes[index]
      assert.ok(previous !== undefined && current !== undefined)
      assert.ok(
        Math.abs(translation(context, current.id, 2)) >
          Math.abs(translation(context, previous.id, 2)),
        `从 x=${previous.coords[0]} 到 x=${current.coords[0]} 挠度应单调增大`,
      )
      assert.ok(
        translation(context, current.id, 2) <= 1e-12,
        `悬臂挠度不得反号（朝上），结点 ${current.id}`,
      )
    }
  },
)

/* ─────────────────── ③④ 加/删一条荷载：数量、反力、inputHash ─────────────────── */

test(
  '数值③④：通过端点加一条荷载 → 数量+1、反力与手算一致；删除后反力与 inputHash 回到旧值',
  { skip: FEMRS_SKIP },
  async (t) => {
    const workbench = createTestWorkbench(FEMRS_PATH!)
    workbench.open(v7(cantileverDocument([])))

    const initialRun = await workbench.run()
    const initialHash = initialRun.inputHash
    const initialReaction = reaction(
      { workbench, run: initialRun, dofs: initialRun.dofs, nodes: [], nodeCount: 0 },
      1,
      2,
    )
    assert.equal(initialReaction, 0, '没有荷载时反力为 0')

    const before = loadsSnapshot(workbench).patterns[0]?.loads.length ?? -1
    assert.equal(before, 0)

    // ── ③ 加一条端部集中力（v7：结点荷载锚 joint id）────────────────
    const tipJoints = workbench.documentV7().members.find((member) => member.id === 8)?.joints
    const tipJoint = tipJoints?.[tipJoints.length - 1]
    assert.ok(tipJoint !== undefined, '构件 8 必须有 j 端 joint')
    const added = loadsRequest(workbench, {
      action: 'add',
      patternId: 4,
      load: { kind: 'nodal', joint: tipJoint, components: { fz: -P } },
    })
    assert.deepEqual(added, { ok: true, action: 'add', patternId: 4, loadIndex: 0 })

    // /api/struct/loads 与 /api/struct/state 两份快照的数量都要 +1。
    assert.equal(loadsSnapshot(workbench).patterns[0]?.loads.length, before + 1)
    const documentSnapshot = buildStructSnapshot(workbench)
    assert.equal(documentSnapshot.document?.patterns[0]?.loads.length, before + 1)
    assert.equal(documentSnapshot.stale, true, '编辑后旧结果必须过期')

    const afterAdd = await workbench.run()
    const contextAfterAdd: RunContext = {
      workbench,
      run: afterAdd,
      dofs: afterAdd.dofs,
      nodes: [],
      nodeCount: 0,
    }
    assertRelative(reaction(contextAfterAdd, 1, 2), P, 1e-9, '加荷载后的固定端 Rz')
    assertRelative(
      Math.abs(reaction(contextAfterAdd, 1, 4)),
      P * CANTILEVER,
      1e-9,
      '加荷载后的固定端 My',
    )
    assert.notEqual(afterAdd.inputHash, initialHash, '加荷载必须改变输入哈希')

    // ── ④ 删除这条荷载：反力与 inputHash 回到删除前 ─────────────────
    const removed = loadsRequest(workbench, { action: 'remove', patternId: 4, loadIndex: 0 })
    assert.deepEqual(removed, { ok: true, action: 'remove', patternId: 4, loadIndex: 0 })
    assert.equal(loadsSnapshot(workbench).patterns[0]?.loads.length, before)

    const afterRemove = await workbench.run()
    const contextAfterRemove: RunContext = {
      workbench,
      run: afterRemove,
      dofs: afterRemove.dofs,
      nodes: [],
      nodeCount: 0,
    }
    assert.equal(afterRemove.inputHash, initialHash, '删除后输入哈希必须回到旧值')
    assert.equal(reaction(contextAfterRemove, 1, 2), 0, '删除后反力回到 0')
    assert.equal(reaction(contextAfterRemove, 1, 4), 0, '删除后反力矩回到 0')
    t.diagnostic(`inputHash：加荷载后 ${afterAdd.inputHash}，删除后 ${afterRemove.inputHash}（旧值 ${initialHash}）`)
  },
)

test(
  '数值③补充：改一条荷载的数值会改变结果，改回原值后 inputHash 复原',
  { skip: FEMRS_SKIP },
  async (t) => {
    const workbench = createTestWorkbench(FEMRS_PATH!)
    workbench.open(
      v7(cantileverDocument([{ kind: 'nodal', member: 8, end: 'j', components: { fz: -P } }])),
    )
    const baseRun = await workbench.run()

    // v7：更新同一条结点荷载，锚点仍是它的 joint id。
    const existing = workbench.documentV7().patterns.find((pattern) => pattern.id === 4)?.loads[0]
    assert.ok(existing !== undefined && existing.kind === 'nodal')
    const nodeJoint = existing.joint
    const updated = loadsRequest(workbench, {
      action: 'update',
      patternId: 4,
      loadIndex: 0,
      load: { kind: 'nodal', joint: nodeJoint, components: { fz: -2 * P } },
    })
    assert.equal(updated.ok, true)
    const doubled = await workbench.run()
    assertRelative(
      reaction({ workbench, run: doubled, dofs: doubled.dofs, nodes: [], nodeCount: 0 }, 1, 2),
      2 * P,
      1e-9,
      '数值翻倍后的固定端 Rz',
    )
    assert.notEqual(doubled.inputHash, baseRun.inputHash)

    loadsRequest(workbench, {
      action: 'update',
      patternId: 4,
      loadIndex: 0,
      load: { kind: 'nodal', joint: nodeJoint, components: { fz: -P } },
    })
    const restored = await workbench.run()
    assert.equal(restored.inputHash, baseRun.inputHash, '改回原值后输入哈希应复原')
    t.diagnostic(`改-复原 inputHash：${baseRun.inputHash} → ${doubled.inputHash} → ${restored.inputHash}`)
  },
)
