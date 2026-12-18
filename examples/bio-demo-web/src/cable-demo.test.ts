import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  FORMAT_VERSION,
  cableAxialForceReport,
  staticResultOf,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type { AnalysisModel, CaseOutcome } from '@building-in-one/bio-struct-analysis'
import { FemrsSolver, createNodeLoader } from '@building-in-one/bio-struct-solver-femrs'

import { buildWorkspace } from './model.ts'

/**
 * 示例工作区 `cable-suspension`（P4-A 悬索）：
 *  - 文档 validate = 0 error；
 *  - 派生为 4 个 `cable` 单元、工况是 nonlinear-static 且带 gravity；
 *  - 真机求解：轴力全为拉、竖向反力 = 跨中荷载 + 自重、水平分力沿索守恒；
 *  - 中点垂度与"小垂度抛物线"近似公式对拍（`f ≈ (wL²/8 + PL/4)/H`）。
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

test('cable-suspension：文档 validate 0 error、派生 4 个 cable、工况非线性 + 自重', () => {
  const workspace = buildWorkspace('cable-suspension')
  const report = validateProjectDocumentV8(workspace.document)
  assert.deepEqual(
    report.issues,
    [],
    `示例文档必须有 0 问题；实际：${report.issues.map((issue) => issue.code).join(', ')}`,
  )
  assert.equal(workspace.document.formatVersion, FORMAT_VERSION)
  assert.equal(workspace.document.cableSections.length, 1)
  assert.equal(workspace.document.cableSections[0]!.family, 'cable')
  assert.deepEqual(
    workspace.derived.model.elements.map((element) => element.type),
    ['cable', 'cable', 'cable', 'cable'],
  )
  const loadCase = workspace.derived.model.cases?.[0]
  assert.ok(loadCase !== undefined)
  assert.equal(loadCase.type, 'nonlinear-static')
  assert.equal(loadCase.gravity, 1, '自重经样式 selfWeightMultiplier 进入 IR')
})

test('cable-suspension 真机：轴力全为拉、反力平衡、水平分力守恒、垂度对拍', { skip: SKIP }, async () => {
  if (FEMRS_PATH === undefined) throw new Error('未找到 femrs 产物')
  const workspace = buildWorkspace('cable-suspension')
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH }) })
  const model: AnalysisModel = workspace.derived.model
  const result = await solver.solve(model)
  const outcome = result.cases['自重 + 跨中荷载'] as CaseOutcome | undefined
  const caseResult = staticResultOf(outcome)
  assert.ok(caseResult !== undefined, '必须产出静力结果')

  const forces = cableAxialForceReport(caseResult)
  assert.equal(forces.forces.length, 4)
  for (const force of forces.forces) {
    assert.equal(force.state, 'taut', '预张 + 自重下 4 段索都应张紧')
    assert.ok(force.force > 0)
  }

  // ── 反力平衡：ΣFz(反力) = P + 自重 ────────────────────────────────
  const material = workspace.document.materials[0]
  const section = workspace.document.cableSections[0]
  assert.ok(material !== undefined)
  assert.ok(section !== undefined)
  const density = (material.elastic.density * 1000) / 9.80665
  const span = 10
  // 悬链线自重按无应力长度 ρ·A·g·L_s 施加（不是几何弦长）；本样例 ε0=−0.1%，L_s=9.99 m。
  const coords = new Map(model.nodes.map((node) => [node.id, node.coords]))
  let unstressedLength = 0
  for (const element of model.elements) {
    const [n1, n2] = element.nodes
    assert.ok(n1 !== undefined && n2 !== undefined)
    const p1 = coords.get(n1)
    const p2 = coords.get(n2)
    assert.ok(p1 !== undefined && p2 !== undefined)
    const l0 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2])
    const eps0 = Number(element.props?.['prestrain'] ?? 0)
    unstressedLength += l0 * (1 + eps0)
  }
  const weight = density * section.area * unstressedLength * 9.80665
  const pointLoad = 20_000
  const reactions = caseResult.reactions
  assert.ok(reactions !== undefined)
  let verticalReaction = 0
  const fixedJointIds = new Set(
    workspace.document.joints
      .filter((joint) => joint.support !== undefined)
      .map((joint) => joint.id),
  )
  for (const [index, node] of model.nodes.entries()) {
    if (!fixedJointIds.has(node.id)) continue
    verticalReaction += reactions[index * model.dofs + 2] ?? 0
  }
  assert.ok(
    Math.abs(verticalReaction - (pointLoad + weight)) < 1e-5 * (pointLoad + weight),
    `竖向反力 ${verticalReaction} 应等于跨中荷载 + 自重 ${pointLoad + weight}`,
  )

  // ── 水平分力守恒（无水平外荷载 ⇒ 各段 H 相同）────────────────────
  const displacements = caseResult.displacements
  assert.ok(displacements !== undefined)
  const catenaryByElement = new Map(
    (caseResult.catenaryForces ?? []).map((entry) => [entry.element, entry]),
  )
  assert.equal(caseResult.catenaryForces?.length, model.elements.length)
  assert.equal(caseResult.catenaryShapes?.length, model.elements.length)
  const horizontalComponents = []
  for (const element of model.elements) {
    const entry = catenaryByElement.get(element.id)
    assert.ok(entry !== undefined, `cable 单元 ${element.id} 必须给出悬链线结果`)
    // 端力是全局向量；无水平外荷载时各段端力的水平（X）分量应守恒。
    horizontalComponents.push(Math.abs(entry.endForce2[0]))
  }
  const first = horizontalComponents[0]
  assert.ok(first !== undefined)
  for (const component of horizontalComponents) {
    assert.ok(
      Math.abs(component - first) < 1e-6 * first,
      `各段水平分力应守恒：${component} vs ${first}`,
    )
  }

  // ── 垂度对拍：小垂度抛物线 f ≈ (wL²/8 + PL/4)/H ─────────────────
  const midNode = model.nodes.find(
    (node) => Math.abs(node.coords[0] - span / 2) < 1e-9,
  )
  assert.ok(midNode !== undefined)
  const midIndex = model.nodes.indexOf(midNode)
  const sag = -(displacements[midIndex * model.dofs + 2] ?? 0)
  assert.ok(sag > 0, `跨中必须下垂（实际 ${sag}）`)
  const w = density * section.area * 9.80665
  const predicted = (w * span * span) / 8 / first + (pointLoad * span) / 4 / first
  // 小垂度近似在 f/L ≈ 1.3% 时精度应优于 2%。
  assert.ok(
    Math.abs(sag - predicted) < 0.02 * predicted,
    `垂度 ${sag} m 与近似解 ${predicted} m 偏差超过 2%`,
  )
})
