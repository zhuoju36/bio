import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AnalysisModel, CaseResult } from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModel } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection, toLegacyResult } from './test-support.ts'
import type { LegacySolveResult } from './test-support.ts'

/**
 * 真机验收：`LoadCase.gravityElements`（ADR-0022 §二④）的自重范围。
 *
 * 验证的是"自重只落在列出的单元上"，且**壳与杆件混合**时也成立：
 *  - 壳的自重是体积力（ρ·t·g），必须走内核自己的装配，不能按面积均分重写；
 *  - 杆件同理（ρ·A·L·g）。
 *
 * 判定用两条互不依赖的基准：
 *  1. **同构对照**：混合模型里只给某类单元施加自重，反力必须等于"只有那类单元的
 *     单件模型"施加全部自重（同一内核、同一装配，≤ 1e-9）；
 *  2. **闭式重量**：ΣRz = −质量·g，且质量 = ρ·A·L（杆）/ ρ·t·A（壳），
 *     与手算值一致（≤ 1e-9）——钉住"没有把未列出的单元也算进去、也没有反过来漏算"。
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

const GRAVITY = 9.80665
const DENSITY = 2500

/** 悬臂杆：6 m 长、截面 0.3×0.6、固定端在结点 1。 */
function frameElement() {
  return {
    id: 1,
    type: 'frame3d',
    nodes: [1, 2],
    props: {
      E: 3.0e10,
      b: 0.3,
      h: 0.6,
      bDir: [0, 1, 0],
      hDir: [0, 0, 1],
      density: DENSITY,
    },
  } as const
}

/** 4×3 m 的平板（XY 平面、厚 0.2），两个角点固接。 */
const SHELL_PROPS = { E: 3.0e10, nu: 0.2, thickness: 0.2, density: DENSITY } as const

/** 两类单元**互不连接**地放在同一模型里：反力可逐分量相加，方便对拍。 */
function mixedModel(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [0, 10, 0] },
      { id: 4, coords: [4, 10, 0] },
      { id: 5, coords: [4, 13, 0] },
      { id: 6, coords: [0, 13, 0] },
    ],
    elements: [
      { ...frameElement(), nodes: [1, 2] },
      { id: 2, type: 'shell4', nodes: [3, 4, 5, 6], props: SHELL_PROPS },
    ],
    restraints: [
      { node: 1, fixed: 0b111111 },
      { node: 3, fixed: 0b111111 },
      { node: 4, fixed: 0b111111 },
    ],
  }
}

/** 只留杆件的单件模型（同一几何、同一约束）。 */
function frameOnlyModel(): AnalysisModel {
  const model = mixedModel()
  return {
    ...model,
    nodes: model.nodes.slice(0, 2),
    elements: [model.elements[0]!],
    restraints: [{ node: 1, fixed: 0b111111 }],
  }
}

/** 只留壳的单件模型。 */
function shellOnlyModel(): AnalysisModel {
  const model = mixedModel()
  return {
    ...model,
    nodes: model.nodes.slice(2),
    elements: [model.elements[1]!],
    restraints: [
      { node: 3, fixed: 0b111111 },
      { node: 4, fixed: 0b111111 },
    ],
  }
}

function caseOf(result: LegacySolveResult, name: string): CaseResult {
  const found = result.cases[name]
  if (found === undefined) throw new Error(`结果里没有工况「${name}」`)
  return found
}

/** 沿某自由度跨结点累加（6 自由度/结点）。 */
function sumByDof(values: Float64Array, dof: number): number {
  let total = 0
  for (let index = dof; index < values.length; index += 6) total += values[index] ?? 0
  return total
}

function close(actual: number, expected: number, message: string): void {
  const tolerance = 1e-9 * Math.max(1, Math.abs(expected))
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}：实际 ${actual}，期望 ${expected}`)
}

/**
 * 反力按**结点 id** 归档。
 *
 * 反力数组按模型自己的结点顺序扁平整列，而"混合模型"与"单件模型"的结点集合
 * 不同（后者少了另一类单元的结点）。按下标直接比会把 A 结点的反力读到 B 结点上，
 * 必须按结点 id 对齐。
 */
function reactionsByNode(
  model: AnalysisModel,
  result: LegacySolveResult,
  caseName: string,
): Map<number, readonly number[]> {
  const reactions = caseOf(result, caseName).reactions
  if (reactions === undefined) throw new Error(`工况「${caseName}」没有反力结果`)
  const map = new Map<number, readonly number[]>()
  model.nodes.forEach((node, index) => {
    map.set(node.id, Array.from(reactions.slice(index * 6, index * 6 + 6)))
  })
  return map
}

test('真机：gravityElements 只让列出的杆件产生自重（壳 0）', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) { t.skip('未找到 femrs 产物'); return }
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath }) })

  // IR 全字段只读：用"新对象"表达"换一组工况"，而不是改原模型。
  const mixed: AnalysisModel = {
    ...mixedModel(),
    cases: [
      {
        name: '杆件自重',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        gravityElements: [1],
      },
    ],
  }
  const mixedResult = toLegacyResult(await solver.solve(mixed))
  const frameOnly: AnalysisModel = {
    ...frameOnlyModel(),
    cases: [
      {
        name: '杆件自重',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
      },
    ],
  }
  const frameReference = toLegacyResult(await solver.solve(frameOnly))

  const actual = reactionsByNode(mixed, mixedResult, '杆件自重')
  const expected = reactionsByNode(frameOnly, frameReference, '杆件自重')
  for (const [nodeId, values] of expected) {
    const got = actual.get(nodeId)
    assert.ok(got !== undefined, `混合模型缺少结点 ${nodeId}`)
    for (let dof = 0; dof < 6; dof++) {
      close(got[dof] ?? 0, values[dof] ?? 0, `结点 ${nodeId} 分量 ${dof} 应等于只算杆件时的值`)
    }
  }
  // 闭式：杆件自重 = ρ·A·L·g，沿 −Z；支座反力（地面作用在结构上）沿 +Z。
  const frameWeight = DENSITY * 0.3 * 0.6 * 6 * GRAVITY
  const mixedReactions = caseOf(mixedResult, '杆件自重').reactions
  assert.ok(mixedReactions !== undefined)
  close(sumByDof(mixedReactions, 2), frameWeight, 'ΣRz 应只含杆件自重')
  t.diagnostic(`杆件自重 ΣRz=${sumByDof(mixedReactions, 2).toFixed(6)} N（期望 ${frameWeight.toFixed(6)}）`)
})

test('真机：gravityElements 只让列出的壳产生自重（杆件 0）', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) { t.skip('未找到 femrs 产物'); return }
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath }) })

  const mixed: AnalysisModel = {
    ...mixedModel(),
    cases: [
      {
        name: '壳自重',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        gravityElements: [2],
      },
    ],
  }
  const mixedResult = toLegacyResult(await solver.solve(mixed))
  const shellOnly: AnalysisModel = {
    ...shellOnlyModel(),
    cases: [
      {
        name: '壳自重',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
      },
    ],
  }
  const shellReference = toLegacyResult(await solver.solve(shellOnly))

  const actual = reactionsByNode(mixed, mixedResult, '壳自重')
  const expected = reactionsByNode(shellOnly, shellReference, '壳自重')
  for (const [nodeId, values] of expected) {
    const got = actual.get(nodeId)
    assert.ok(got !== undefined, `混合模型缺少结点 ${nodeId}`)
    for (let dof = 0; dof < 6; dof++) {
      close(got[dof] ?? 0, values[dof] ?? 0, `结点 ${nodeId} 分量 ${dof} 应等于只算壳时的值`)
    }
  }
  // 闭式：壳自重 = ρ·t·A·g（4×3 m 矩形，内核的面积分 = 12 m²）。
  const shellWeight = DENSITY * 0.2 * 12 * GRAVITY
  const mixedReactions = caseOf(mixedResult, '壳自重').reactions
  assert.ok(mixedReactions !== undefined)
  close(sumByDof(mixedReactions, 2), shellWeight, 'ΣRz 应只含壳自重')
  t.diagnostic(`壳自重 ΣRz=${sumByDof(mixedReactions, 2).toFixed(6)} N（期望 ${shellWeight.toFixed(6)}）`)
})

test('真机：gravityElements 缺省 = 全部单元，反力 = 两类自重之和', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) { t.skip('未找到 femrs 产物'); return }
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath }) })

  const mixed: AnalysisModel = {
    ...mixedModel(),
    cases: [
      {
        name: '杆件',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        gravityElements: [1],
      },
      {
        name: '壳',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        gravity: 1,
        gravityElements: [2],
      },
      { name: '全部', type: 'linear-static', spec: { type: 'linear-static' }, gravity: 1 },
    ],
  }
  const result = toLegacyResult(await solver.solve(mixed))
  const frame = caseOf(result, '杆件').reactions
  const shell = caseOf(result, '壳').reactions
  const all = caseOf(result, '全部').reactions
  assert.ok(frame !== undefined && shell !== undefined && all !== undefined)
  for (let index = 0; index < all.length; index++) {
    close(all[index] ?? 0, (frame[index] ?? 0) + (shell[index] ?? 0), `分量 ${index} 应线性相加`)
  }
  const total = DENSITY * GRAVITY * (0.3 * 0.6 * 6 + 0.2 * 12)
  close(sumByDof(all, 2), total, '全部自重 = 杆件 + 壳')
  t.diagnostic(`全部自重 ΣRz=${sumByDof(all, 2).toFixed(6)} N（期望 ${total.toFixed(6)}）`)
})

/**
 * 真机：竖杆的 gravity 线荷载（P286）。
 *
 * 内核 `frame3d` 没有轴向分布荷载入口，派生把轴向分量折算成**等效端节点力**
 * （IR `equivalentLoads`）。本用例走完整的"文档 → 派生 IR → 求解"链路，钉住：
 *
 *  - 等效端力真的进入了求解（不是只写进 IR 标签）；
 *  - 总荷载不丢：ΣRz = q·L（等效端力与真实自重总合力一致）；
 *  - 派生 warning 明确说这是静力等效。
 */
test('真机：竖杆 gravity 线荷载按等效端节点力求解，ΣRz = q·L（总荷载不丢）', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) { t.skip('未找到 femrs 产物'); return }
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath }) })

  const document: StructModel = {
    name: '竖杆 gravity 线荷载',
    frameSections: [rectFrameSection('sec-2', '柱 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })],
    members: [{ id: 1, kind: 'frame', sectionId: 'sec-2', points: [[0, 0, 0], [0, 0, 4]] }],
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed', fixed: 0b111111 },
    ],
    patterns: [
      { id: 20, name: '恒载', kind: 'dead', loads: [{ kind: 'line', member: 1, direction: 'gravity', q: 10_000 }] },
    ],
    loadCases: [
      {
        name: '工况',
        type: 'linear-static',
        loads: [{ pattern: '恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
  const derivation = deriveAnalysisModel(document)
  const derivedCase = derivation.model.cases?.[0]
  assert.ok(derivedCase !== undefined)
  // 竖杆的横向分量为 0，轴向分量按等效端节点力：L = 4、q = 10000 → 两端各 20000 N。
  assert.equal((derivedCase.elementLoads ?? []).length, 0, '竖杆不应产生全零 ElementLoad')
  assert.equal((derivedCase.forces ?? []).length, 2, '两端各一条等效端力')
  const totalForce = (derivedCase.forces ?? []).reduce((sum, force) => sum + force.value, 0)
  close(Math.abs(totalForce), 10_000 * 4, 'IR 等效端力的总合力 = q·L')
  assert.equal((derivedCase.equivalentLoads ?? []).length, 1)
  assert.ok(
    derivation.warnings.some((warning) => warning.code === 'line-load-gravity-axial-equivalent'),
    '派生结果必须带等效说明 warning',
  )

  const result = toLegacyResult(await solver.solve(derivation.model))
  const reactions = caseOf(result, '工况').reactions
  assert.ok(reactions !== undefined)
  close(sumByDof(reactions, 2), 10_000 * 4, '支座 ΣRz = q·L')
  t.diagnostic(`竖杆 gravity 线荷载 ΣRz=${sumByDof(reactions, 2).toFixed(6)} N（期望 40000）`)
})
