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
import type {
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  DocumentMemberV8,
  LoadPatternV7,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { FemrsSolver, createNodeLoader } from '@building-in-one/bio-struct-solver-femrs'

import { buildWorkspace, listWorkspaces } from './model.ts'

/**
 * 示例工作区 `beam-string`（张弦梁：梁-撑-索）：
 *  - 文档 validate = 0 error；
 *  - 上弦两段 frame + 跨中圆管竖撑 + 两根预应力 cable（派生为
 *    frame3d-corotational / cable），工况全部是 nonlinear-static 且不设 gravity
 *    （混合模型的非线性自重没有内核装配路径，自重以等效荷载显式计入）；
 *  - 3D 稳定性：左端约束绕梁轴（X）扭转（消除整体系绕 X 的刚体转动零模态），
 *    跨中上弦设面外（Y）侧向约束（给受压竖撑侧向支点）；没有这两道约束，
 *    内核会把零/负主元报成 snapThroughSuspected。
 *  - 真机求解：索受拉、竖撑与上弦梁受压、梁有弯矩（不是普通桁架）、竖向反力
 *    与工况总荷载平衡、预张 + 自重下跨中起拱。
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

const CASE_NAMES = ['预应力 + 自重', '预应力 + 恒载', '预应力 + 恒载 + 活载'] as const

function patternOf(document: ProjectDocumentV8, name: string): LoadPatternV7 {
  const pattern = document.patterns.find((candidate) => candidate.name === name)
  if (pattern === undefined) throw new Error(`缺少荷载样式：${name}`)
  return pattern
}

function memberLength(document: ProjectDocumentV8, member: DocumentMemberV8): number {
  let length = 0
  for (let index = 0; index + 1 < member.joints.length; index += 1) {
    const fromId = member.joints[index]
    const toId = member.joints[index + 1]
    if (fromId === undefined || toId === undefined) {
      throw new Error(`构件 ${member.id} 的 joints 在索引 ${index} 处缺项`)
    }
    const from = document.joints.find((joint) => joint.id === fromId)
    const to = document.joints.find((joint) => joint.id === toId)
    if (from === undefined || to === undefined) {
      throw new Error(`构件 ${member.id} 引用了不存在的结点`)
    }
    length += Math.hypot(
      to.coords[0] - from.coords[0],
      to.coords[1] - from.coords[1],
      to.coords[2] - from.coords[2],
    )
  }
  return length
}

/** 一个荷载样式里所有竖向荷载的总和（向下为正，N）。 */
function verticalLoadOfPattern(document: ProjectDocumentV8, pattern: LoadPatternV7): number {
  let total = 0
  for (const load of pattern.loads) {
    if (load.kind === 'nodal') {
      assert.equal(load.direction, undefined, '本算例的节点荷载用全局 fz 分量，不写 gravity 简写')
      total += -(load.components?.fz ?? 0)
      continue
    }
    if (load.kind === 'line') {
      assert.equal(load.direction, 'gravity')
      assert.ok(load.q2 === undefined || load.q2 === load.q, '本算例只有均布线荷载')
      const member = document.members.find((candidate) => candidate.id === load.member)
      assert.ok(member !== undefined, `线荷载引用了不存在的构件 ${load.member}`)
      // 悬链线索的线荷载沿**无应力弧长**施加（L0 = 几何弦长 × (1 + 预应变)）。
      const stretch =
        member.kind === 'cable' ? 1 + (member.prestrain ?? 0) : 1
      total += load.q * memberLength(document, member) * stretch
      continue
    }
    assert.fail(`本算例不应出现 ${load.kind} 荷载`)
  }
  return total
}

/** 某工况按样式系数汇总的竖向荷载（向下为正，N）。 */
function totalAppliedVerticalLoad(document: ProjectDocumentV8, caseName: string): number {
  const loadCase = document.loadCases.find((candidate) => candidate.name === caseName)
  if (loadCase === undefined) throw new Error(`缺少工况：${caseName}`)
  let total = 0
  for (const reference of loadCase.loads ?? []) {
    const pattern = patternOf(document, reference.pattern)
    total += verticalLoadOfPattern(document, pattern) * (reference.factor ?? 1)
  }
  return total
}

function endForcesOf(model: AnalysisModel, caseResult: CaseResult, elementId: number): number[] {
  const table = caseResult.globalEndForces
  assert.ok(table !== undefined, '非线性结果必须导出全局端力表')
  const index = table.elementIds.indexOf(elementId)
  assert.ok(index >= 0, `端力表缺少单元 ${elementId}`)
  const element = model.elements.find((candidate) => candidate.id === elementId)
  assert.ok(element !== undefined, `模型缺少单元 ${elementId}`)
  const start = table.offsets[index]
  const end = table.offsets[index + 1]
  assert.ok(start !== undefined && end !== undefined, `单元 ${elementId} 的端力偏移缺失`)
  const expectedLength =
    element.type === 'cable' ? 6 : element.type.startsWith('frame3d') ? 12 : undefined
  assert.ok(expectedLength !== undefined, `未按本算例预期覆盖单元类型 ${element.type}`)
  assert.equal(end - start, expectedLength)
  return Array.from(table.values.slice(start, end))
}

/**
 * 共旋框架单元的轴向力（拉为正、压为负）。
 *
 * 内核 `solveNonlinear` 导出的共旋单元端力是**局部 12 元组**
 * （`local_end_forces`，x 沿杆轴），局部 x 分量就是轴力；j 端取 `values[6]`。
 * 不能拿全局平动分量沿初始杆轴投影——竖撑的局部 x 是全局 Z，那样会得到 0。
 */
function frameAxialForce(
  model: AnalysisModel,
  caseResult: CaseResult,
  elementId: number,
): number {
  const element = model.elements.find((candidate) => candidate.id === elementId)
  assert.ok(element !== undefined, `模型缺少单元 ${elementId}`)
  assert.equal(element.type, 'frame3d-corotational')
  const values = endForcesOf(model, caseResult, elementId)
  assert.equal(values.length, 12)
  return values[6] ?? 0
}

/**
 * 梁段 j 端（本算例是跨中结点）绕局部 z 的弯矩。
 *
 * 本算例梁的局部 z = 全局 −Y，竖向荷载下这就是强轴弯曲弯矩（j 端 `values[11]`）。
 */
function midspanBendingMoment(
  model: AnalysisModel,
  caseResult: CaseResult,
  elementId: number,
): number {
  const values = endForcesOf(model, caseResult, elementId)
  assert.equal(values.length, 12)
  return values[11] ?? 0
}

/** 索 j 端全局端力的水平分量大小：Roller 边界下应全部转成上弦梁轴压。 */
function cableHorizontalThrust(
  model: AnalysisModel,
  caseResult: CaseResult,
  elementId: number,
): number {
  const element = model.elements.find((candidate) => candidate.id === elementId)
  assert.ok(element !== undefined)
  assert.equal(element.type, 'cable')
  const values = endForcesOf(model, caseResult, elementId)
  return Math.abs(values[3] ?? 0)
}

test('beam-string：列表包含张弦梁，文档 validate 0 error，梁/撑/索/预应变形状正确', () => {
  const listed = listWorkspaces().find((item) => item.id === 'beam-string')
  assert.ok(listed !== undefined, '工作区列表里必须有 beam-string')
  assert.match(listed.name, /张弦梁/)
  assert.match(listed.description, /nonlinear-static/)
  assert.match(listed.description, /自重/)
  assert.match(listed.description, /等效/)

  const workspace = buildWorkspace('beam-string')
  const document = workspace.document
  const report = validateProjectDocumentV8(document)
  assert.deepEqual(
    report.issues,
    [],
    `示例文档必须有 0 问题；实际：${report.issues.map((issue) => issue.code).join(', ')}`,
  )
  assert.equal(document.formatVersion, FORMAT_VERSION)

  // ── 几何：4 个结点，左端铰支 + 扭转约束 / 跨中面外侧向约束 / 右端水平滑动 ──
  assert.equal(document.joints.length, 4)
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint]))
  const j1 = jointById.get(1)
  const j2 = jointById.get(2)
  const j3 = jointById.get(3)
  const j4 = jointById.get(4)
  assert.ok(j1 !== undefined && j2 !== undefined && j3 !== undefined && j4 !== undefined)
  assert.deepEqual(j1.coords, [0, 0, 1.2])
  assert.deepEqual(j2.coords, [10, 0, 1.2])
  assert.deepEqual(j3.coords, [5, 0, 1.2])
  assert.deepEqual(j4.coords, [5, 0, 0])
  assert.equal(j1.support?.preset, 'custom')
  assert.equal(
    j1.support?.fixed,
    0b1111,
    '左端约束 uX/uY/uZ 并约束绕梁轴扭转 rx，消除绕 X 的刚体转动零模态',
  )
  assert.equal(j2.support?.preset, 'custom')
  assert.equal(j2.support?.fixed, 0b110, '右端只约束 uY/uZ，释放 uX（水平滑动）')
  assert.equal(j3.support?.preset, 'custom')
  assert.equal(
    j3.support?.fixed,
    0b010,
    '跨中上弦面外（Y）侧向约束，给受压竖撑提供侧向支点',
  )
  assert.equal(j4.support, undefined)

  // ── 构件拓扑：两段上弦梁 + 一根竖撑 + 两根斜拉索 ──
  assert.deepEqual(
    document.members.map((member) => member.kind),
    ['frame', 'frame', 'frame', 'cable', 'cable'],
  )
  const memberById = new Map(document.members.map((member) => [member.id, member]))
  const leftBeam = memberById.get(1)
  const rightBeam = memberById.get(2)
  const strut = memberById.get(3)
  const leftCable = memberById.get(4)
  const rightCable = memberById.get(5)
  assert.ok(
    leftBeam !== undefined &&
      rightBeam !== undefined &&
      strut !== undefined &&
      leftCable !== undefined &&
      rightCable !== undefined,
  )
  assert.deepEqual(leftBeam.joints, [1, 3])
  assert.deepEqual(rightBeam.joints, [3, 2])
  assert.deepEqual(strut.joints, [3, 4])
  assert.deepEqual(leftCable.joints, [1, 4])
  assert.deepEqual(rightCable.joints, [4, 2])
  assert.ok(leftBeam.sectionId !== undefined)
  assert.equal(leftBeam.sectionId, rightBeam.sectionId, '两段上弦梁共用同一 H 型钢截面')
  assert.ok(strut.sectionId !== undefined)
  assert.notEqual(strut.sectionId, leftBeam.sectionId)
  assert.ok(leftCable.sectionId !== undefined)
  assert.equal(leftCable.sectionId, rightCable.sectionId, '两根索共用同一索截面')
  assert.equal(leftCable.prestrain, -0.0004, '负值 = 预张')
  assert.equal(rightCable.prestrain, -0.0004)

  // ── 截面 / 材料：H 型钢 Q355、圆管 Q355、索钢 1670 + cable 截面积 ──
  const beamSection = document.frameSections.find((section) => section.id === leftBeam.sectionId)
  const strutSection = document.frameSections.find((section) => section.id === strut.sectionId)
  assert.ok(beamSection !== undefined && strutSection !== undefined)
  assert.equal(beamSection.family, 'frame')
  const beamPart = beamSection.parts[0]
  const strutPart = strutSection.parts[0]
  if (beamPart === undefined || beamPart.shape !== 'I') {
    assert.fail('上弦梁截面必须是 I 形 H 型钢 part')
  }
  if (strutPart === undefined || strutPart.shape !== 'circle-tube') {
    assert.fail('竖撑截面必须是圆管 part')
  }
  assert.equal(beamPart.height, 0.4)
  assert.equal(beamPart.flangeWidth, 0.2)
  assert.equal(beamPart.webThickness, 0.008)
  assert.equal(beamPart.flangeThickness, 0.012)
  assert.equal(strutPart.outer, 0.18)
  assert.equal(strutPart.thickness, 0.008)

  const cableSection = document.cableSections.find(
    (section) => section.id === leftCable.sectionId,
  )
  assert.ok(cableSection !== undefined)
  assert.equal(cableSection.family, 'cable')
  assert.ok(
    Math.abs(cableSection.area - Math.PI * 0.02 * 0.02) < 1e-15,
    'φ40 索截面积应为 π·20² mm²',
  )

  const materialById = new Map(document.materials.map((material) => [material.id, material]))
  const beamMaterial = materialById.get(beamPart.materialId)
  const strutMaterial = materialById.get(strutPart.materialId)
  const cableMaterial = materialById.get(cableSection.materialId)
  assert.ok(beamMaterial !== undefined && strutMaterial !== undefined && cableMaterial !== undefined)
  assert.equal(beamMaterial.name, 'Q355')
  assert.equal(beamMaterial.kind, 'steel')
  assert.equal(strutMaterial.id, beamMaterial.id, '竖撑与上弦梁同为 Q355')
  assert.equal(cableMaterial.kind, 'steel')
  assert.match(cableMaterial.name, /1670/)

  // ── 派生 IR：梁/撑是共旋 frame，索是 cable；索预应变 / E / A 进入 IR ──
  const model = workspace.derived.model
  assert.equal(model.nodes.length, 4)
  assert.equal(model.dofs, 6)
  assert.deepEqual(
    model.elements.map((element) => element.type),
    [
      'frame3d-corotational',
      'frame3d-corotational',
      'frame3d-corotational',
      'cable',
      'cable',
    ],
  )
  assert.deepEqual(
    model.restraints?.map((restraint) => [restraint.node, restraint.fixed]),
    [
      [1, 0b1111],
      [2, 0b110],
      [3, 0b010],
    ],
  )
  const cableElements = model.elements.filter((element) => element.type === 'cable')
  assert.equal(cableElements.length, 2)
  for (const cable of cableElements) {
    assert.ok(cable.nodes.includes(4), '每根索都必须连到竖撑下端结点 4')
    assert.equal(Number(cable.props?.['prestrain']), -0.0004)
    assert.equal(Number(cable.props?.['E']), 2.0e11)
    assert.ok(Math.abs(Number(cable.props?.['A']) - cableSection.area) < 1e-15)
    const initialTension =
      Number(cable.props?.['E']) *
      Number(cable.props?.['A']) *
      Math.abs(Number(cable.props?.['prestrain']))
    assert.ok(initialTension > 50_000, `预应变应给出可观的初始张力（实际 ${initialTension} N）`)
  }

  // ── 荷载样式：恒 / 活线荷载 + 显式自重等效荷载 ──
  const selfWeightPattern = patternOf(document, '自重（等效荷载）')
  const selfWeightLineLoads = selfWeightPattern.loads.filter((load) => load.kind === 'line')
  assert.equal(selfWeightLineLoads.length, 5, '两段梁、竖撑与两根索各一条自重线荷载')
  const beamArea =
    2 * beamPart.flangeWidth * beamPart.flangeThickness +
    (beamPart.height - 2 * beamPart.flangeThickness) * beamPart.webThickness
  const strutInner = strutPart.outer - 2 * strutPart.thickness
  const strutArea = (Math.PI / 4) * (strutPart.outer ** 2 - strutInner ** 2)
  const steelWeightDensity = beamMaterial.elastic.density * 1000
  const cableWeightDensity = cableMaterial.elastic.density * 1000
  const span = j2.coords[0] - j1.coords[0]
  const strutDepth = j3.coords[2] - j4.coords[2]
  const cableLength = Math.hypot(span / 2, strutDepth)
  const cablePrestrain = leftCable.prestrain ?? 0
  const selfWeightByMember = new Map<number, number>()
  for (const load of selfWeightLineLoads) {
    if (load.kind !== 'line') assert.fail('已筛选为线荷载')
    assert.equal(load.direction, 'gravity')
    selfWeightByMember.set(load.member, load.q)
  }
  for (const memberId of [1, 2]) {
    assert.ok(
      Math.abs((selfWeightByMember.get(memberId) ?? 0) - steelWeightDensity * beamArea) <
        1e-9 * steelWeightDensity * beamArea,
    )
  }
  assert.ok(
    Math.abs((selfWeightByMember.get(3) ?? 0) - steelWeightDensity * strutArea) <
      1e-9 * steelWeightDensity * strutArea,
  )
  for (const memberId of [4, 5]) {
    assert.ok(
      Math.abs(
        (selfWeightByMember.get(memberId) ?? 0) - cableWeightDensity * cableSection.area,
      ) <
        1e-9 * cableWeightDensity * cableSection.area,
    )
  }
  const expectedSelfWeight =
    steelWeightDensity * beamArea * span +
    steelWeightDensity * strutArea * strutDepth +
    cableWeightDensity * cableSection.area * cableLength * (1 + cablePrestrain) * 2
  const actualSelfWeight = verticalLoadOfPattern(document, selfWeightPattern)
  assert.ok(
    Math.abs(actualSelfWeight - expectedSelfWeight) < 1e-9 * expectedSelfWeight,
    `自重等效荷载 ${actualSelfWeight} N 应等于梁+撑+两索重量 ${expectedSelfWeight} N`,
  )

  const deadPattern = patternOf(document, '上弦恒载')
  const livePattern = patternOf(document, '上弦活载')
  assert.ok(Math.abs(verticalLoadOfPattern(document, deadPattern) - 8_000 * span) < 1e-9)
  assert.ok(Math.abs(verticalLoadOfPattern(document, livePattern) - 6_000 * span) < 1e-9)

  // ── 工况：全部 nonlinear-static，且不设 gravity（混合模型非线性自重不可用）──
  assert.deepEqual(
    document.loadCases.map((loadCase) => loadCase.name),
    [...CASE_NAMES],
  )
  assert.deepEqual(
    document.loadCases.map((loadCase) => loadCase.type),
    ['nonlinear-static', 'nonlinear-static', 'nonlinear-static'],
  )
  for (const loadCase of document.loadCases) {
    assert.equal(loadCase.spec.type, 'nonlinear-static')
    assert.equal('gravity' in loadCase, false, '混合梁-撑-索模型不得声明 gravity')
  }
  assert.deepEqual(
    model.cases?.map((loadCase) => [loadCase.name, loadCase.type]),
    [
      [CASE_NAMES[0], 'nonlinear-static'],
      [CASE_NAMES[1], 'nonlinear-static'],
      [CASE_NAMES[2], 'nonlinear-static'],
    ],
  )
})

test('beam-string 真机：索受拉、撑/梁受压、梁有弯矩、竖向平衡、预张起拱', { skip: SKIP }, async () => {
  if (FEMRS_PATH === undefined) throw new Error('未找到 femrs 产物')
  const workspace = buildWorkspace('beam-string')
  const model = workspace.derived.model
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH }) })
  const result = await solver.solve(model)

  const caseResults = new Map<string, CaseResult>()
  for (const name of CASE_NAMES) {
    const outcome = result.cases[name] as CaseOutcome | undefined
    assert.equal(outcome?.kind, 'nonlinear', `工况「${name}」必须是非线性静力结果`)
    if (outcome?.kind === 'nonlinear') {
      assert.equal(outcome.nonlinear.converged, true, `工况「${name}」必须收敛`)
      assert.equal(
        outcome.nonlinear.instabilityDetected,
        false,
        `工况「${name}」不应出现切线刚度负主元（模型已加扭转约束与面外侧向约束）`,
      )
      assert.equal(
        outcome.nonlinear.snapThroughSuspected,
        false,
        `工况「${name}」不应被判为疑似跳支`,
      )
    }
    const caseResult = staticResultOf(outcome)
    assert.ok(caseResult !== undefined, `工况「${name}」必须产出静力结果`)
    caseResults.set(name, caseResult)
  }

  for (const name of CASE_NAMES) {
    const caseResult = caseResults.get(name)
    assert.ok(caseResult !== undefined)

    // 索：两根都张紧，轴力为正。
    const cableReport = cableAxialForceReport(caseResult)
    assert.equal(cableReport.forces.length, 2)
    assert.deepEqual(cableReport.skipped, [])
    for (const force of cableReport.forces) {
      assert.equal(force.state, 'taut', `工况「${name}」索 ${force.elementId} 应张紧`)
      assert.ok(force.force > 0)
    }

    // 撑：轴压（负号 = 压）；上弦梁也承担轴压。
    const strutAxial = frameAxialForce(model, caseResult, 3)
    assert.ok(strutAxial < 0, `工况「${name}」竖撑应受压（实际 ${strutAxial} N）`)
    for (const beamId of [1, 2]) {
      const beamAxial = frameAxialForce(model, caseResult, beamId)
      assert.ok(beamAxial < 0, `工况「${name}」上弦梁 ${beamId} 应受压（实际 ${beamAxial} N）`)
    }

    // 梁有跨中弯矩（frame，不是只受轴力的普通桁架杆）。
    const moment = midspanBendingMoment(model, caseResult, 1)
    assert.ok(
      Math.abs(moment) > 1_000,
      `工况「${name}」上弦梁跨中应有明显弯矩（实际 ${moment} N·m）`,
    )

    // 梁-索水平分力自平衡：右端水平滑动、无水平反力，索的水平推力全部转成梁轴压。
    const beamAxial = frameAxialForce(model, caseResult, 1)
    const cableThrust = cableHorizontalThrust(model, caseResult, 4)
    // 梁的局部轴沿**变形后**弦线，与全局 X 有微小转角；索端力是全局分量。
    // 两者相差约 2e-4（局部轴力 vs 全局水平分力），用 1e-3 相对容差。
    assert.ok(
      Math.abs(Math.abs(beamAxial) - cableThrust) < 1e-3 * cableThrust,
      `工况「${name}」梁轴压 ${Math.abs(beamAxial)} 应平衡索水平推力 ${cableThrust}（1e-3 相对容差）`,
    )

    // 竖向平衡：反力之和 = 工况竖向总荷载（含显式自重等效荷载）。
    const reactions = caseResult.reactions
    assert.ok(reactions !== undefined, `工况「${name}」必须给出反力`)
    let sumRz = 0
    let sumRx = 0
    for (let nodeIndex = 0; nodeIndex < model.nodes.length; nodeIndex += 1) {
      sumRz += reactions[nodeIndex * model.dofs + 2] ?? 0
      sumRx += reactions[nodeIndex * model.dofs] ?? 0
    }
    const applied = totalAppliedVerticalLoad(workspace.document, name)
    assert.ok(
      Math.abs(sumRz - applied) < 1e-6 * applied,
      `工况「${name}」ΣRz=${sumRz} N 应等于竖向总荷载 ${applied} N`,
    )
    assert.ok(
      Math.abs(sumRx) < 1e-6 * applied,
      `工况「${name}」水平反力之和应近似为 0（实际 ${sumRx} N）`,
    )
  }

  // 荷载增加 → 索张力、撑压力单调增加。
  const cableForceOf = (name: string): number => {
    const caseResult = caseResults.get(name)
    assert.ok(caseResult !== undefined)
    const report = cableAxialForceReport(caseResult)
    return Math.min(...report.forces.map((force) => force.force))
  }
  const strutCompressionOf = (name: string): number => {
    const caseResult = caseResults.get(name)
    assert.ok(caseResult !== undefined)
    return -frameAxialForce(model, caseResult, 3)
  }
  assert.ok(cableForceOf(CASE_NAMES[1]!) > cableForceOf(CASE_NAMES[0]!))
  assert.ok(cableForceOf(CASE_NAMES[2]!) > cableForceOf(CASE_NAMES[1]!))
  assert.ok(strutCompressionOf(CASE_NAMES[1]!) > strutCompressionOf(CASE_NAMES[0]!))
  assert.ok(strutCompressionOf(CASE_NAMES[2]!) > strutCompressionOf(CASE_NAMES[1]!))

  // 预张 + 自重工况跨中向上起拱；恒 + 活载下跨中向下挠曲。
  const midNodeIndex = model.nodes.findIndex((node) => node.id === 3)
  assert.ok(midNodeIndex >= 0, '派生模型必须包含跨中结点 3')
  const verticalDisplacement = (name: string): number => {
    const caseResult = caseResults.get(name)
    assert.ok(caseResult !== undefined)
    const displacements = caseResult.displacements
    assert.ok(displacements !== undefined)
    return displacements[midNodeIndex * model.dofs + 2] ?? 0
  }
  assert.ok(
    verticalDisplacement(CASE_NAMES[0]!) > 0,
    '预张 + 自重工况下跨中应起拱（向上）',
  )
  assert.ok(
    verticalDisplacement(CASE_NAMES[2]!) < 0,
    '预张 + 恒载 + 活载工况下跨中应下挠（向下）',
  )
})
