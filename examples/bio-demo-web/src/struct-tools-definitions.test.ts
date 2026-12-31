/**
 * **定义层 AI 工具**（材料 / 截面 / 荷载样式 / 工况 / 组合）的契约测试。
 *
 * 锁的是用户在界面里能直接看到的决策点：
 *
 *  - 16 个工具的名字 / 顺序 / 影响面稳定，只有 `struct.list_definitions` 是只读；
 *  - 每次写**恰好 1 步历史**（失败 / 无变化不记），应用内撤销走同一份会话历史；
 *  - 删除仍被引用的定义**拒绝**并给出引用数与引用者，不级联；
 *  - 更新是补丁语义：缺键保持原值、`clear` 清空可选字段、`loads` 整体替换；
 *  - 领域错误（空名、非法 E、面截面给 shape、锁定态）原样回报，不记历史；
 *  - 工具调用的就是 HTTP 端点那套纯函数——另有一组直接调用端点 + 真 store 的
 *    集成用例，确保"工具能做的事"与"界面能做的事"没有分叉。
 *
 * 服务面用真实 `StructWorkbench`（不装求解器）：撤销记账、事件、锁定与真实
 * 文档语义都来自生产实现，不需要 wasm。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CombinationGeneratorRegistryImpl,
  CONVENTIONS,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentV8CoordinateSource,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { DocumentSession } from './current-document.ts'
import { buildWorkspace } from './model.ts'
import { undoRequest } from './struct-undo.ts'
import {
  STRUCT_DEFINITION_TOOL_NAMES,
  structDefinitionTools,
} from './struct-tools-definitions.ts'
import {
  materialDefinitionRequest,
  sectionDefinitionRequest,
} from './definitions.ts'
import type { DefinitionService } from './definitions.ts'
import { materialOf, rectFrameSection } from './struct-v8.ts'
import { projectV6 } from './test-support.ts'
import {
  caseRequest,
  combinationRequest,
  patternRequest,
} from '@building-in-one/bio-plugin-struct-workbench'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 })
const FRAME_SECTION = rectFrameSection('sec-1', '300×600', C30.id, 0.3, 0.6)

/**
 * 真实模型夹具：一根框架梁 + 材料 / 截面 / 样式 / 工况 / 组合各一条。
 *
 * 每一类都刻意留下一条**引用**：材料/截面被构件引用、样式被工况引用、
 * 工况被组合引用。删除保护只有在"仍被引用"时才触发，少了任一环，用例会
 * 变成"删得掉"的假通过。
 */
function baseDocument(): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: 'AI 定义工具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 12,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: FRAME_SECTION.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [FRAME_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -30_000 }],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2 } },
    ],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return documentV8FromCoordinates(source).document
}

interface Harness {
  readonly workbench: StructWorkbench
  readonly session: DocumentSession
  readonly tools: readonly ToolDescriptor[]
  readonly generators: CombinationGeneratorRegistryImpl
  readonly documentChangedCount: () => number
}

function createHarness(document: ProjectDocumentV8 = baseDocument()): Harness {
  let documentChanged = 0
  const generators = new CombinationGeneratorRegistryImpl()
  const workbench = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    combinationGenerators: generators,
    emitDocumentChanged: () => {
      documentChanged += 1
    },
    emitResultChanged: () => {},
  })
  workbench.open(document, { mode: 'editable' })
  const session = new DocumentSession()
  return {
    workbench,
    session,
    generators,
    tools: structDefinitionTools({
      analysis: () => workbench,
      session: () => session,
    }),
    documentChangedCount: () => documentChanged,
  }
}

function toolNamed(harness: Harness, name: string): ToolDescriptor {
  const tool = harness.tools.find((candidate) => candidate.name === name)
  assert.notEqual(tool, undefined, `工具表里应有 ${name}`)
  if (tool === undefined) throw new Error(`缺少工具 ${name}`)
  return tool
}

async function call(
  harness: Harness,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string }> {
  const outcome = await runTool(toolNamed(harness, name), args, {
    callId: `test-${name}`,
    caller: 'agent',
    confirmed: true,
  })
  if (!outcome.ok) return outcome
  return { ok: true, value: outcome.value as Record<string, unknown> }
}

function documentOf(harness: Harness): ProjectDocumentV8 {
  return harness.workbench.document()
}

function undoSteps(harness: Harness): number {
  return harness.session.historyState().undoSteps
}

/** 走与 `/api/struct/undo` 同一个函数，确认工具写的就是应用内那份历史。 */
function undo(harness: Harness): void {
  const attempt = undoRequest(harness.workbench, harness.session)
  assert.equal(attempt.ok, true)
}

/* ─────────────────────── 工具表 / 只读清单 ─────────────────────── */


/** 夹具已经是 v8 文档（坐标由构造核心落成 joints）。 */
function openStore(document: ProjectDocumentV8): StructModelStore {
  return StructModelStore.from(document)
}

test('工具表：25 个定义层工具，顺序稳定；3 个只读 + 22 个可逆', () => {
  const harness = createHarness()
  assert.deepEqual(
    harness.tools.map((tool) => tool.name),
    [...STRUCT_DEFINITION_TOOL_NAMES],
  )
  assert.deepEqual(
    harness.tools.map((tool) => tool.impact),
    [
      'read',
      ...Array.from({ length: 16 }, () => 'reversible' as const),
      'read',
      ...Array.from({ length: 3 }, () => 'reversible' as const),
      'read',
      ...Array.from({ length: 3 }, () => 'reversible' as const),
    ],
  )
  for (const tool of harness.tools) assert.equal(tool.execution, 'server')
  // 名字固定（任务书口径），发布前不允许悄悄改名。
  for (const name of [
    'struct.add_material',
    'struct.update_material',
    'struct.delete_material',
    'struct.add_section',
    'struct.update_section',
    'struct.delete_section',
    'struct.add_load_pattern',
    'struct.update_load_pattern',
    'struct.delete_load_pattern',
    'struct.add_load_case',
    'struct.update_load_case',
    'struct.delete_load_case',
    'struct.add_combination',
    'struct.update_combination',
    'struct.delete_combination',
    'struct.generate_combinations',
    'struct.list_response_spectra',
    'struct.add_response_spectrum',
    'struct.update_response_spectrum',
    'struct.delete_response_spectrum',
    'struct.list_link_properties',
    'struct.add_link_property',
    'struct.update_link_property',
    'struct.delete_link_property',
  ]) {
    assert.ok(
      harness.tools.some((tool) => tool.name === name),
      `缺少固定名工具 ${name}`,
    )
  }
})

test('list_definitions：真实模型夹具（portal-frame）给出定义 id / 名字 / 参数 / 引用', async () => {
  const portal = buildWorkspace('portal-frame').document
  const harness = createHarness(portal)
  const listed = await call(harness, 'struct.list_definitions', { kind: 'material' })
  assert.equal(listed.ok, true)
  if (!listed.ok) return
  const materials = listed.value.materials as { id: string; name: string; E: number }[]
  assert.ok(materials.length > 0, '门式刚架夹具应当有材料')
  assert.equal(typeof materials[0]?.id, 'string', 'v8 材料 id 是字符串（mat-N）')
  assert.equal(typeof materials[0]?.E, 'number', 'E 以 kPa 给工具（文档口径）')
  assert.ok((materials[0]?.E ?? 0) > 1e6, 'E 是 kPa 量级（C30 ≈ 3e7）')
  // 只请求 material → 其它种类不返回，避免上下文被整份文档塞满。
  assert.equal(listed.value.frameSections, undefined)
  assert.equal(listed.value.loadCombinations, undefined)

  const all = await call(harness, 'struct.list_definitions', {})
  assert.equal(all.ok, true)
  if (!all.ok) return
  const counts = all.value.counts as Record<string, number>
  assert.equal(counts['materials'], portal.materials.length)
  assert.equal(counts['frameSections'], portal.frameSections.length)
  assert.equal(counts['loadPatterns'], portal.patterns.length)
  assert.equal(counts['loadCases'], portal.loadCases.length)
  assert.equal(counts['loadCombinations'], portal.loadCombinations.length)
  const combos = all.value.combinations as { name: string; factors: Record<string, number> }[]
  assert.equal(combos[0]?.name, '基本组合')
  assert.equal(combos[0]?.factors['恒载'], 1.2)
  const cases = all.value.cases as { name: string; loads?: { pattern: string }[] }[]
  assert.deepEqual(
    cases.map((item) => item.name).sort(),
    ['恒载', '风载'],
  )
  const patterns = all.value.patterns as { name: string; loads: unknown[] }[]
  assert.ok(patterns.every((pattern) => Array.isArray(pattern.loads)))
})

/* ────────────────────────────── 材料 ────────────────────────────── */

test('材料：新增（id + 1 步历史）→ 更新补丁 → clear → 删除 → undo 全部可回退', async () => {
  const harness = createHarness()
  assert.equal(undoSteps(harness), 0)

  const created = await call(harness, 'struct.add_material', {
    name: 'C40',
    kind: 'concrete',
    E: 3.25e7,
    nu: 0.2,
    density: 24.516625,
    alpha: 1e-5,
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const materialId = created.value.materialId as string
  assert.equal(typeof materialId, 'string', 'v8 材料 id 是字符串')
  assert.equal(created.value.recorded, true)
  assert.equal(created.value.canUndo, true)
  assert.equal(undoSteps(harness), 1)
  const added = documentOf(harness).materials.find((item) => item.id === materialId)
  assert.equal(added?.name, 'C40')
  assert.equal(added?.elastic.nu, 0.2)
  assert.equal(added?.elastic.alpha, 1e-5)
  assert.equal(added?.elastic.E / 1e6, 32.5, 'E 显示为 32.5 GPa')

  const updated = await call(harness, 'struct.update_material', {
    id: materialId,
    name: 'C40（改）',
    // 工具参数目前把 E / density 标成必填（见产品问题清单），所以补丁里必须带上。
    E: 3.3e7,
    density: 24.516625,
    clear: ['alpha'],
  })
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  assert.equal(updated.value.recorded, true)
  assert.equal(undoSteps(harness), 2)
  const after = documentOf(harness).materials.find((item) => item.id === materialId)
  assert.equal(after?.name, 'C40（改）')
  assert.equal(after?.elastic.E, 3.3e7)
  assert.equal(after?.elastic.alpha, undefined, 'clear 应当删掉 alpha，而不是写 0')
  assert.equal(after?.elastic.density, 24.516625, '未给的字段应当保持原值')

  const deleted = await call(harness, 'struct.delete_material', { id: materialId })
  assert.equal(deleted.ok, true)
  if (!deleted.ok) return
  assert.equal(deleted.value.recorded, true)
  assert.equal(
    documentOf(harness).materials.some((item) => item.id === materialId),
    false,
  )
  assert.equal(undoSteps(harness), 3)

  // 三次撤销回到起点：工具写的就是应用内同一份历史。
  undo(harness)
  assert.ok(documentOf(harness).materials.some((item) => item.id === materialId))
  undo(harness)
  assert.equal(
    documentOf(harness).materials.find((item) => item.id === materialId)?.elastic.alpha,
    1e-5,
    '撤销"更新"应恢复被 clear 掉的 alpha',
  )
  undo(harness)
  assert.equal(
    documentOf(harness).materials.some((item) => item.id === materialId),
    false,
  )
  assert.equal(undoSteps(harness), 0)
  assert.ok(harness.documentChangedCount() >= 3)
})

test('材料引用保护：被构件引用时删除被拒绝，错误带引用数，文档与历史不变', async () => {
  const harness = createHarness()
  const rejected = await call(harness, 'struct.delete_material', { id: 'mat-1' })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.match(rejected.error, /引用/)
    // v8：材料由截面的 part 引用（构件只引用截面）。
    assert.match(rejected.error, /1 条截面引用/)
    assert.match(rejected.error, /definition-in-use/)
  }
  assert.equal(documentOf(harness).materials.length, 1)
  assert.equal(undoSteps(harness), 0, '被拒绝的删除不能占撤销步')
})

test('材料：timber 种类与顺纹设计强度可通过 AI 工具写入，clear 可清掉单项', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_material', {
    name: 'TC17',
    kind: 'timber',
    grade: 'TC17',
    E: 1.0e7,
    nu: 0.3,
    density: 5.0,
    alpha: 5.0e-6,
    ft0: 10e3,
    fc0: 16e3,
    fm: 17e3,
    fv: 1.7e3,
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  const materialId = created.value.materialId as string
  const added = documentOf(harness).materials.find((item) => item.id === materialId)
  assert.equal(added?.kind, 'timber')
  assert.deepEqual(added?.design, { ft0: 10e3, fc0: 16e3, fm: 17e3, fv: 1.7e3 })

  const cleared = await call(harness, 'struct.update_material', {
    id: materialId,
    E: 1.0e7,
    density: 5.0,
    clear: ['fm'],
  })
  assert.equal(cleared.ok, true, cleared.ok ? '' : cleared.error)
  const after = documentOf(harness).materials.find((item) => item.id === materialId)
  assert.deepEqual(after?.design, { ft0: 10e3, fc0: 16e3, fv: 1.7e3 })
})

test('材料更新：无字段变化不记历史；非法字段 / 重名 / 非正 E 显式拒绝且不记步', async () => {
  const harness = createHarness()
  // 工具参数目前把 E / density 标成必填（产品问题：更新应是补丁语义）；
  // 这里带上与文档相同的值，制造"没有字段真正变化"的场景。
  const noop = await call(harness, 'struct.update_material', {
    id: 'mat-1',
    E: 3e7,
    density: 24.516625,
  })
  assert.equal(noop.ok, true, noop.ok ? '' : noop.error)
  if (noop.ok) assert.equal(noop.value.recorded, false)
  assert.equal(undoSteps(harness), 0)

  const duplicate = await call(harness, 'struct.add_material', {
    name: 'C30',
    kind: 'concrete',
    E: 3.0e7,
    density: 24.516625,
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) assert.match(duplicate.error, /已存在/)

  const badE = await call(harness, 'struct.add_material', {
    name: 'C50',
    kind: 'concrete',
    E: -1,
    density: 24.516625,
  })
  assert.equal(badE.ok, false)
  if (!badE.ok) assert.match(badE.error, /E/)
  assert.equal(undoSteps(harness), 0, '失败的写不记历史')
})

/* ────────────────────────────── 截面 ────────────────────────────── */

test('截面：新增框架截面 / 更新 part 尺寸（完整替换）→ 与引用保护', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_section', {
    category: 'frame',
    name: '400×700',
    shape: 'rect',
    materialId: 'mat-1',
    width: 0.4,
    height: 0.7,
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  const sectionId = created.value.sectionId as string
  assert.equal(typeof sectionId, 'string', 'v8 截面 id 是字符串（sec-N）')
  assert.equal(created.value.category, 'frame')
  assert.equal(created.value.recorded, true)
  assert.equal(undoSteps(harness), 1)
  const createdSection = documentOf(harness).frameSections.find((item) => item.id === sectionId)
  assert.ok(createdSection)
  const createdPart = createdSection.parts[0]
  assert.ok(createdPart !== undefined)
  assert.equal(createdPart.shape, 'rect')
  assert.equal(createdPart.width, 0.4)
  assert.equal(createdPart.height, 0.7)
  assert.equal(createdPart.materialId, 'mat-1')

  const updated = await call(harness, 'struct.update_section', {
    id: sectionId,
    category: 'frame',
    shape: 'rect',
    materialId: 'mat-1',
    width: 0.4,
    height: 0.8,
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  if (!updated.ok) return
  const updatedPart = documentOf(harness)
    .frameSections.find((item) => item.id === sectionId)?.parts[0]
  assert.equal(updatedPart?.shape, 'rect')
  assert.equal(updatedPart?.height, 0.8)
  assert.equal(undoSteps(harness), 2)

  // 仍被构件引用的截面 sec-1：删除必须拒绝，并指出是框架构件。
  const rejected = await call(harness, 'struct.delete_section', {
    id: 'sec-1',
    category: 'frame',
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.match(rejected.error, /引用/)
    assert.match(rejected.error, /1 根构件/)
  }
  assert.equal(undoSteps(harness), 2, '被拒绝的删除不能占撤销步')

  const deleted = await call(harness, 'struct.delete_section', {
    id: sectionId,
    category: 'frame',
  })
  assert.equal(deleted.ok, true)
  assert.equal(undoSteps(harness), 3)
  undo(harness)
  assert.ok(documentOf(harness).frameSections.some((item) => item.id === sectionId))
})

test('截面：I 型六尺寸（上下翼缘不同）可经工具写入；省略下翼缘默认同上翼缘', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_section', {
    category: 'frame',
    name: '不等翼缘 H',
    shape: 'I',
    materialId: 'mat-1',
    height: 0.5,
    flangeWidth: 0.2,
    flangeThickness: 0.02,
    webThickness: 0.01,
    bottomFlangeWidth: 0.3,
    bottomFlangeThickness: 0.03,
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  const sectionId = created.value.sectionId as string
  const part = documentOf(harness).frameSections.find((item) => item.id === sectionId)?.parts[0]
  assert.equal(part?.shape, 'I')
  if (part?.shape !== 'I') return
  assert.equal(part.bottomFlangeWidth, 0.3)
  assert.equal(part.bottomFlangeThickness, 0.03)

  const symmetric = await call(harness, 'struct.add_section', {
    category: 'frame',
    name: '对称 H',
    shape: 'I',
    materialId: 'mat-1',
    height: 0.4,
    flangeWidth: 0.2,
    flangeThickness: 0.02,
    webThickness: 0.01,
  })
  assert.equal(symmetric.ok, true, symmetric.ok ? '' : symmetric.error)
  if (!symmetric.ok) return
  const symmetricPart = documentOf(harness)
    .frameSections.find((item) => item.id === (symmetric.value.sectionId as string))
    ?.parts[0]
  assert.equal(symmetricPart?.shape, 'I')
  if (symmetricPart?.shape !== 'I') return
  assert.equal(symmetricPart.bottomFlangeWidth, 0.2)
  assert.equal(symmetricPart.bottomFlangeThickness, 0.02)

  const updated = await call(harness, 'struct.update_section', {
    id: sectionId,
    category: 'frame',
    shape: 'I',
    materialId: 'mat-1',
    height: 0.5,
    flangeWidth: 0.2,
    flangeThickness: 0.02,
    webThickness: 0.01,
    bottomFlangeWidth: 0.25,
    bottomFlangeThickness: 0.025,
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  const updatedPart = documentOf(harness)
    .frameSections.find((item) => item.id === sectionId)
    ?.parts[0]
  assert.equal(updatedPart?.shape, 'I')
  if (updatedPart?.shape !== 'I') return
  assert.equal(updatedPart.bottomFlangeWidth, 0.25)
  assert.equal(updatedPart.bottomFlangeThickness, 0.025)

  // 局部补丁：只改下翼缘宽（不重复 shape/materialId/height 等），其余字段保持不变。
  const patchedBottom = await call(harness, 'struct.update_section', {
    id: sectionId,
    category: 'frame',
    bottomFlangeWidth: 0.18,
  })
  assert.equal(patchedBottom.ok, true, patchedBottom.ok ? '' : patchedBottom.error)
  const afterBottom = documentOf(harness)
    .frameSections.find((item) => item.id === sectionId)
    ?.parts[0]
  assert.equal(afterBottom?.shape, 'I')
  if (afterBottom?.shape !== 'I') return
  assert.equal(afterBottom.height, 0.5)
  assert.equal(afterBottom.flangeWidth, 0.2)
  assert.equal(afterBottom.bottomFlangeWidth, 0.18)
  assert.equal(afterBottom.bottomFlangeThickness, 0.025)

  // 局部补丁：只改上翼缘宽，不应覆盖已有的不等下翼缘宽。
  const patchedTop = await call(harness, 'struct.update_section', {
    id: sectionId,
    category: 'frame',
    flangeWidth: 0.22,
  })
  assert.equal(patchedTop.ok, true, patchedTop.ok ? '' : patchedTop.error)
  const afterTop = documentOf(harness)
    .frameSections.find((item) => item.id === sectionId)
    ?.parts[0]
  assert.equal(afterTop?.shape, 'I')
  if (afterTop?.shape !== 'I') return
  assert.equal(afterTop.flangeWidth, 0.22)
  assert.equal(afterTop.bottomFlangeWidth, 0.18)
})

test('Link 属性工具：list / add / update（补丁 + clear）/ delete，与 HTTP 同一后端，undo 可回退', async () => {
  const harness = createHarness()
  const empty = await call(harness, 'struct.list_link_properties', {})
  assert.equal(empty.ok, true, empty.ok ? '' : empty.error)
  if (!empty.ok) return
  assert.equal(empty.value.count, 0)

  const created = await call(harness, 'struct.add_link_property', {
    linkProperty: {
      name: '隔震垫',
      type: 'linear',
      weight: 50,
      directions: { U2: { effectiveStiffness: 1e6 } },
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  assert.equal(created.value.linkPropertyId, 'linkprop-1')
  assert.equal(created.value.name, '隔震垫')
  assert.equal(created.value.linkPropertyType, 'linear')
  assert.equal(created.value.recorded, true)
  assert.equal(undoSteps(harness), 1)

  const listed = await call(harness, 'struct.list_link_properties', {})
  assert.equal(listed.ok, true)
  if (!listed.ok) return
  assert.equal(listed.value.count, 1)
  const stored = documentOf(harness).linkProperties?.[0]
  assert.equal(stored?.weight, 50)
  assert.deepEqual(stored?.directions, { U2: { effectiveStiffness: 1e6 } })

  // 补丁语义：只给的字段改，directions 整体替换，clear 清掉 weight。
  const updated = await call(harness, 'struct.update_link_property', {
    id: 'linkprop-1',
    linkProperty: {
      mass: 100,
      directions: {
        U1: { effectiveStiffness: 2e6 },
        U2: { effectiveStiffness: 3e6 },
      },
    },
    clear: ['weight'],
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  if (!updated.ok) return
  assert.equal(updated.value.name, '隔震垫')
  const afterUpdate = documentOf(harness).linkProperties?.[0]
  assert.equal(afterUpdate?.mass, 100)
  assert.equal(afterUpdate?.weight, undefined, 'clear 应删掉 weight 键')
  assert.deepEqual(afterUpdate?.directions, {
    U1: { effectiveStiffness: 2e6 },
    U2: { effectiveStiffness: 3e6 },
  })
  assert.equal(undoSteps(harness), 2)

  // 重名 / 未知 id 显式拒绝、不记历史。
  const duplicate = await call(harness, 'struct.add_link_property', {
    linkProperty: {
      name: '隔震垫',
      type: 'linear',
      directions: { U1: { effectiveStiffness: 1e6 } },
    },
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) assert.match(duplicate.error, /已存在/)
  const missing = await call(harness, 'struct.update_link_property', {
    id: 'linkprop-404',
    linkProperty: { mass: 1 },
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.match(missing.error, /不在当前文档中/)
  assert.equal(undoSteps(harness), 2)

  const deleted = await call(harness, 'struct.delete_link_property', { id: 'linkprop-1' })
  assert.equal(deleted.ok, true, deleted.ok ? '' : deleted.error)
  if (!deleted.ok) return
  assert.equal(deleted.value.recorded, true)
  assert.equal(documentOf(harness).linkProperties?.length, 0)
  assert.equal(undoSteps(harness), 3)

  undo(harness)
  assert.equal(documentOf(harness).linkProperties?.[0]?.name, '隔震垫', '撤销删除恢复属性')
})

test('截面：面截面单 part + thickness；v6 的 params / 缺厚度都被拒绝，不记历史', async () => {
  const harness = createHarness()
  const surface = await call(harness, 'struct.add_section', {
    category: 'surface',
    name: '板 120',
    thickness: 0.12,
    materialId: 'mat-1',
  })
  assert.equal(surface.ok, true, surface.ok ? '' : surface.error)
  if (!surface.ok) return
  const surfaceId = surface.value.sectionId as string
  assert.equal(surface.value.category, 'surface')
  const stored = documentOf(harness).surfaceSections.find((item) => item.id === surfaceId)
  assert.equal(stored?.thickness, 0.12)
  const surfacePart = stored?.parts[0]
  assert.ok(surfacePart !== undefined)
  assert.equal(surfacePart.shape, 'rect')
  // 面截面的 part 几何只能由厚度表达（矩形时宽 = 高 = 厚度）。
  assert.equal(surfacePart.width, 0.12)
  assert.equal(surfacePart.height, 0.12)

  // v6 的 `params` 不是 v8 工具参数：DSL 参数校验直接拒绝。
  const withParams = await call(harness, 'struct.add_section', {
    category: 'surface',
    name: '板 150',
    params: { thickness: 0.15 },
  })
  assert.equal(withParams.ok, false)
  // v8 只认 thickness；v6 的 params 既不被读取，也不足以给出厚度。
  if (!withParams.ok) assert.match(withParams.error, /厚度/)

  // 厚度必填（v8 的两种截面族都不再接受 shape + params）。
  const missingThickness = await call(harness, 'struct.add_section', {
    category: 'surface',
    name: '板 180',
    materialId: 'mat-1',
  })
  assert.equal(missingThickness.ok, false)
  if (!missingThickness.ok) assert.match(missingThickness.error, /厚度/)

  // part 几何与 thickness 不一致由端点拒绝（显示厚度 = 计算厚度）。
  const mismatch = await call(harness, 'struct.add_section', {
    category: 'surface',
    name: '板 200',
    materialId: 'mat-1',
    thickness: 0.2,
    parts: [
      { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.3 },
    ],
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) assert.match(mismatch.error, /thickness/)
  assert.equal(undoSteps(harness), 1, '三次失败都不该记历史')
})

test('截面：索截面 cable（materialId + area）→ 列出 / 改面积 / 删除；被索引用时拒绝并点名引用', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_section', {
    category: 'cable',
    name: '索 Φ15',
    materialId: 'mat-1',
    area: 0.0005,
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  const sectionId = created.value.sectionId as string
  assert.equal(created.value.category, 'cable')
  assert.equal(created.value.recorded, true)
  assert.equal(undoSteps(harness), 1)
  const stored = documentOf(harness).cableSections.find((item) => item.id === sectionId)
  assert.equal(stored?.family, 'cable')
  assert.equal(stored?.materialId, 'mat-1')
  assert.equal(stored?.area, 0.0005)

  // list_definitions：索截面单独一类，带面积与材料。
  const listed = await call(harness, 'struct.list_definitions', { kind: 'cable-section' })
  assert.equal(listed.ok, true)
  if (!listed.ok) return
  const listedCable = listed.value.cableSections as { id: string; name: string; area: number; materialId: string }[]
  assert.deepEqual(
    listedCable.map((section) => section.id),
    [sectionId],
  )
  assert.equal(listedCable[0]?.area, 0.0005)
  const counts = listed.value.counts as Record<string, number>
  assert.equal(counts['cableSections'], 1)

  // 更新：只改面积，材料保持原值；恰好 1 步历史。
  const updated = await call(harness, 'struct.update_section', {
    id: sectionId,
    category: 'cable',
    area: 0.0002,
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  if (!updated.ok) return
  assert.equal(updated.value.category, 'cable')
  assert.equal(undoSteps(harness), 2)
  const afterUpdate = documentOf(harness).cableSections.find((item) => item.id === sectionId)
  assert.equal(afterUpdate?.area, 0.0002)
  assert.equal(afterUpdate?.materialId, 'mat-1')

  // 非法：area ≤ 0 / 缺 materialId 都被拒绝，且不记历史。
  const badArea = await call(harness, 'struct.add_section', {
    category: 'cable',
    name: '索 0',
    materialId: 'mat-1',
    area: 0,
  })
  assert.equal(badArea.ok, false)
  if (!badArea.ok) assert.match(badArea.error, /section-area-invalid|area/)
  const missingMaterial = await call(harness, 'struct.add_section', {
    category: 'cable',
    name: '索 无材料',
    area: 0.0005,
  })
  assert.equal(missingMaterial.ok, false)
  if (!missingMaterial.ok) assert.match(missingMaterial.error, /materialId/)
  assert.equal(undoSteps(harness), 2, '失败的写不记历史')

  // 删除未被引用的索截面成功；undo 可回退。
  const deleted = await call(harness, 'struct.delete_section', {
    id: sectionId,
    category: 'cable',
  })
  assert.equal(deleted.ok, true, deleted.ok ? '' : deleted.error)
  assert.equal(undoSteps(harness), 3)
  assert.equal(
    documentOf(harness).cableSections.some((item) => item.id === sectionId),
    false,
  )
  undo(harness)
  assert.ok(documentOf(harness).cableSections.some((item) => item.id === sectionId))

  // 仍被构件引用：真实 cable-suspension 夹具（1 条索截面 / 4 根索构件）必须拒绝删除。
  const cableWorkspace = buildWorkspace('cable-suspension')
  const cableHarness = createHarness(cableWorkspace.document)
  const inUse = cableWorkspace.document.cableSections[0]
  assert.ok(inUse !== undefined)
  const rejected = await call(cableHarness, 'struct.delete_section', {
    id: inUse.id,
    category: 'cable',
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.match(rejected.error, /引用/)
    assert.match(rejected.error, /4 根构件/)
    // 引用方点名到构件 id（模型据此直接改 sectionId，不用再猜是哪几根）。
    assert.match(rejected.error, /引用方：#[0-9]+/)
  }
  assert.equal(undoSteps(cableHarness), 0, '被拒绝的删除不能占撤销步')
})

/* ────────────────────────────── 荷载样式 ────────────────────────────── */

test('荷载样式：新增（含荷载）→ 补丁更新（改名同步工况引用）→ 被工况引用时拒绝删除', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_load_pattern', {
    name: '活载',
    kind: 'live',
    loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -10_000 }],
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const patternId = created.value.patternId as number
  assert.equal(created.value.recorded, true)
  // 只加样式不产生可求解工况：工具输出必须明确下一步，避免模型说"已算完"。
  assert.match(String(created.value.note), /struct\.add_load_case/)
  assert.equal(undoSteps(harness), 1)
  const pattern = documentOf(harness).patterns.find((item) => item.id === patternId)
  assert.equal(pattern?.kind, 'live')
  assert.equal(pattern?.loads.length, 1)

  const rejected = await call(harness, 'struct.delete_load_pattern', { patternId: 10 })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.match(rejected.error, /引用/)
    assert.match(rejected.error, /恒载/)
  }

  // 改名：工况按名字引用样式，必须在同一条命令里同步改掉。
  const renamed = await call(harness, 'struct.update_load_pattern', {
    patternId,
    name: '活载（改）',
  })
  assert.equal(renamed.ok, true)
  if (!renamed.ok) return
  assert.equal(documentOf(harness).patterns.find((item) => item.id === patternId)?.name, '活载（改）')
  assert.equal(undoSteps(harness), 2)

  const updated = await call(harness, 'struct.update_load_pattern', {
    patternId,
    selfWeightMultiplier: 0,
    loads: [],
  })
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  const after = documentOf(harness).patterns.find((item) => item.id === patternId)
  assert.equal(after?.selfWeightMultiplier, 0)
  assert.equal(after?.loads.length, 0)
  assert.equal(undoSteps(harness), 3)

  // 删掉引用它的工况之前，删除样式必须一直被拒绝。
  const stillReferenced = await call(harness, 'struct.delete_load_pattern', { patternId: 10 })
  assert.equal(stillReferenced.ok, false)
  assert.equal(undoSteps(harness), 3)
})

test('荷载样式：改名同步引用（真实场景）；新样式未被引用时可删除', async () => {
  const harness = createHarness()
  // 新建一条工况先引用新样式，再改名，确认引用跟着变。
  const created = await call(harness, 'struct.add_load_pattern', {
    name: '风载2',
    kind: 'wind',
    loads: [],
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const patternId = created.value.patternId as number
  const loadCase = await call(harness, 'struct.add_load_case', {
    name: '风载2',
    loads: [{ pattern: '风载2', factor: 1 }],
  })
  assert.equal(loadCase.ok, true)

  const renamed = await call(harness, 'struct.update_load_pattern', {
    patternId,
    name: '风载（新）',
  })
  assert.equal(renamed.ok, true)
  const referenced = documentOf(harness).loadCases.find((item) => item.name === '风载2')
  assert.equal(referenced?.loads?.[0]?.pattern, '风载（新）')

  // 仍未先清引用 → 删除样式被拒绝。
  const rejected = await call(harness, 'struct.delete_load_pattern', { patternId })
  assert.equal(rejected.ok, false)
})

/* ────────────────────────────── 工况 ────────────────────────────── */

test('工况：新增 → 补丁更新（不改名 / 改系数）→ 被组合引用时拒绝删除 → 解引用后可删', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_load_case', {
    name: '活载工况',
    loads: [{ pattern: '恒载', factor: 1 }],
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(created.value.caseName, '活载工况')
  assert.equal(created.value.recorded, true)
  assert.equal(undoSteps(harness), 1)

  const updated = await call(harness, 'struct.update_load_case', {
    caseName: '活载工况',
    loads: [{ pattern: '恒载', factor: 0.8 }],
  })
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  const loadCase = documentOf(harness).loadCases.find((item) => item.name === '活载工况')
  assert.equal(loadCase?.loads?.[0]?.factor, 0.8)
  assert.equal(undoSteps(harness), 2)

  const renamed = await call(harness, 'struct.update_load_case', {
    caseName: '活载工况',
    name: '改名',
  })
  assert.equal(renamed.ok, false, '工况不支持改名')

  // 夹具里的恒载工况被组合引用：删除必须拒绝。
  const rejected = await call(harness, 'struct.delete_load_case', { caseName: '恒载' })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.match(rejected.error, /引用/)
    assert.match(rejected.error, /基本组合/)
  }
  assert.equal(undoSteps(harness), 2)

  // 删掉组合后再删工况 → 成功且一步历史。
  const removeCombination = await call(harness, 'struct.delete_combination', {
    combinationName: '基本组合',
  })
  assert.equal(removeCombination.ok, true)
  const deleted = await call(harness, 'struct.delete_load_case', { caseName: '恒载' })
  assert.equal(deleted.ok, true)
  assert.equal(undoSteps(harness), 4)
})

/* ────────────────────────────── 组合 ────────────────────────────── */

test('组合：新增 → 补丁更新（改名 / 系数 / 规范类别）→ 清除类别 → 删除', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_combination', {
    name: '标准组合',
    kind: 'linear-add',
    category: 'characteristic',
    factors: { 恒载: 1.0 },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(created.value.combinationName, '标准组合')
  assert.equal(created.value.recorded, true)
  assert.equal(undoSteps(harness), 1)

  const updated = await call(harness, 'struct.update_combination', {
    combinationName: '标准组合',
    name: '基本组合2',
    factors: { 恒载: 1.35 },
  })
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  assert.equal(updated.value.combinationName, '基本组合2')
  const combination = documentOf(harness).loadCombinations.find(
    (item) => item.name === '基本组合2',
  )
  assert.deepEqual(combination?.factors, { 恒载: 1.35 })
  assert.equal(combination?.category, 'characteristic', '未给的 category 保持原值')
  assert.equal(undoSteps(harness), 2)

  const cleared = await call(harness, 'struct.update_combination', {
    combinationName: '基本组合2',
    clearCategory: true,
  })
  assert.equal(cleared.ok, true)
  assert.equal(
    documentOf(harness).loadCombinations.find((item) => item.name === '基本组合2')?.category,
    undefined,
  )

  const deleted = await call(harness, 'struct.delete_combination', {
    combinationName: '基本组合2',
  })
  assert.equal(deleted.ok, true)
  assert.equal(
    documentOf(harness).loadCombinations.some((item) => item.name === '基本组合2'),
    false,
  )
  assert.equal(undoSteps(harness), 4)
  undo(harness)
  assert.ok(documentOf(harness).loadCombinations.some((item) => item.name === '基本组合2'))
})

test('B-09 组合工具：schema 带 frequent 与 responseSpectrumRule；可保存 / 更新 / 清除规则', async () => {
  const plain = createHarness()
  const addSchema = toolNamed(plain, 'struct.add_combination').parameters as Record<
    string,
    { enum?: readonly string[] }
  >
  assert.ok(addSchema['category']?.enum?.includes('frequent'), 'category 枚举自动包含 frequent')
  assert.deepEqual(addSchema['responseSpectrumRule']?.enum, [
    'linear-sum-abs',
    'srss',
    'srss-0.85',
  ])
  const updateSchema = toolNamed(plain, 'struct.update_combination').parameters as Record<
    string,
    { enum?: readonly string[] }
  >
  assert.deepEqual(updateSchema['responseSpectrumRule']?.enum, [
    'linear-sum-abs',
    'srss',
    'srss-0.85',
  ])

  // 无 RSA 来源却写规则：工具透传到写入口后被拒绝，且不记历史。
  const rejected = await call(plain, 'struct.add_combination', {
    name: '纯静力带规则',
    kind: 'linear-add',
    responseSpectrumRule: 'srss',
    factors: { 恒载: 1 },
  })
  assert.equal(rejected.ok, false)
  assert.equal(undoSteps(plain), 0)

  const base = baseDocument()
  const rsaCase = (name: string, dir: 0 | 1) => ({
    name,
    type: 'response-spectrum' as const,
    spec: {
      type: 'response-spectrum' as const,
      modalCase: '模态',
      spectrumId: 11,
      combination: 'srss' as const,
      damping: 0.05,
      directions: [{ dir }],
    },
  })
  const withRsa: ProjectDocumentV8 = {
    ...base,
    nextId: 20,
    responseSpectra: [
      {
        id: 11,
        name: '测试谱',
        points: [
          { period: 0.1, value: 1 },
          { period: 2, value: 0.5 },
        ],
        damping: 0.05,
        unit: 'm/s²',
      },
    ],
    loadCases: [
      ...base.loadCases,
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      },
      rsaCase('谱X', 0),
      rsaCase('谱X2', 0),
      rsaCase('谱Y', 1),
    ],
  }
  const harness = createHarness(withRsa)
  const created = await call(harness, 'struct.add_combination', {
    name: '双向地震',
    kind: 'linear-add',
    category: 'frequent',
    responseSpectrumRule: 'srss-0.85',
    factors: { 谱X: 1.4, 谱Y: 1.4 },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const stored = () =>
    documentOf(harness).loadCombinations.find((item) => item.name === '双向地震')
  assert.equal(stored()?.category, 'frequent')
  assert.equal(stored()?.responseSpectrumRule, 'srss-0.85')
  assert.equal(undoSteps(harness), 1)

  const updated = await call(harness, 'struct.update_combination', {
    combinationName: '双向地震',
    responseSpectrumRule: 'srss',
  })
  assert.equal(updated.ok, true)
  assert.equal(stored()?.responseSpectrumRule, 'srss')
  assert.equal(stored()?.category, 'frequent', '未给的 category / 规则保持原值')
  assert.equal(undoSteps(harness), 2)

  const cleared = await call(harness, 'struct.update_combination', {
    combinationName: '双向地震',
    clearResponseSpectrumRule: true,
  })
  assert.equal(cleared.ok, true)
  assert.equal(stored()?.responseSpectrumRule, undefined)
  assert.equal(undoSteps(harness), 3)

  // 同向的两个 X 来源：0.85 拒绝。
  const sameDirection = await call(harness, 'struct.add_combination', {
    name: '同向双向',
    kind: 'linear-add',
    responseSpectrumRule: 'srss-0.85',
    factors: { 谱X: 1, 谱X2: 1 },
  })
  assert.equal(sameDirection.ok, false)
  if (!sameDirection.ok) assert.match(sameDirection.error, /不能同向|一个 X 向、一个 Y 向/)

  // 1.19 已含 0.85，会让规则再乘一次：必须拒绝并提示 factors 未折减。
  const preReduced = await call(harness, 'struct.add_combination', {
    name: '预折减',
    kind: 'linear-add',
    responseSpectrumRule: 'srss-0.85',
    factors: { 谱X: 1.4, 谱Y: 1.19 },
  })
  assert.equal(preReduced.ok, false)
  if (!preReduced.ok) assert.match(preReduced.error, /同一基准系数|不要先把 0\.85 乘进 factors/)
})

test('组合：非法 kind / 空 factors / 悬空工况引用被拒绝，不记历史', async () => {
  const harness = createHarness()
  const badKind = await call(harness, 'struct.add_combination', {
    name: '坏组合',
    kind: 'characteristic',
    factors: { 恒载: 1 },
  })
  assert.equal(badKind.ok, false)
  const empty = await call(harness, 'struct.add_combination', {
    name: '空组合',
    kind: 'linear-add',
    factors: {},
  })
  assert.equal(empty.ok, false)
  const dangling = await call(harness, 'struct.add_combination', {
    name: '悬空组合',
    kind: 'linear-add',
    factors: { 不存在: 1 },
  })
  assert.equal(dangling.ok, false)
  if (!dangling.ok) assert.match(dangling.error, /不存在/)
  assert.equal(undoSteps(harness), 0)
})

test('struct.generate_combinations：一次写入记 1 步，undo 后组合消失、文档回到调用前（B-10）', async () => {
  const harness = createHarness()
  harness.generators.register({
    id: 'gb50068-auto',
    label: '测试生成器',
    code: 'GB 50068-2018',
    codeVersion: '2018',
    generate: () => ({
      combinations: [
        { name: '生成组合1', kind: 'linear-add', factors: { 恒载: 1.3 } },
        { name: '生成组合2', kind: 'linear-add', factors: { 恒载: 1.0 } },
      ],
      notes: ['用了 1.3 / 1.5'],
      problems: [],
    }),
  })
  const before = documentOf(harness)
  const beforeNames = before.loadCombinations.map((item) => item.name)
  const result = await call(harness, 'struct.generate_combinations', {
    generatorId: 'gb50068-auto',
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.added, ['生成组合1', '生成组合2'])
  assert.deepEqual(result.value.skipped, [])
  assert.deepEqual(result.value.notes, ['用了 1.3 / 1.5'])
  assert.equal(result.value.recorded, true)
  assert.equal(result.value.canUndo, true)
  assert.equal(result.value.staleBefore, false, '没有结果时不把"未求解"说成过期')
  assert.equal(result.value.resultStale, false)
  assert.match(String(result.value.note), /已记 1 步历史/)
  assert.equal(undoSteps(harness), 1, '一次生成恰好 1 步撤销')
  assert.deepEqual(
    documentOf(harness).loadCombinations.map((item) => item.name),
    [...beforeNames, '生成组合1', '生成组合2'],
  )

  undo(harness)
  assert.deepEqual(
    documentOf(harness).loadCombinations.map((item) => item.name),
    beforeNames,
    'undo 后本次生成的组合消失',
  )
  assert.deepEqual(documentOf(harness), before, 'undo 后文档与调用前一致')
  assert.equal(undoSteps(harness), 0)
})

test('struct.generate_combinations：未知生成器拒绝且不记历史', async () => {
  const harness = createHarness()
  const failed = await call(harness, 'struct.generate_combinations', {
    generatorId: '不存在的生成器',
  })
  assert.equal(failed.ok, false)
  if (!failed.ok) assert.match(failed.error, /未登记/)
  assert.equal(undoSteps(harness), 0, '失败不能占撤销步')
})

/* ────────────────────────── 锁定 / 服务缺失 ────────────────────────── */

test('锁定：定义写工具全部拒绝，只读清单仍可用；文档与历史都不变', async () => {
  const harness = createHarness()
  harness.session.setLocked(true)
  const writes: [string, Record<string, unknown>][] = [
    ['struct.add_material', { name: 'X', kind: 'concrete', E: 3e7, density: 24.5 }],
    ['struct.update_material', { id: 'mat-1', E: 3e7, density: 24.516625 }],
    ['struct.delete_material', { id: 'mat-1' }],
    ['struct.add_section', { category: 'frame', name: 'X', shape: 'rect', materialId: 'mat-1', width: 0.3, height: 0.6 }],
    ['struct.update_section', { id: 'sec-1', category: 'frame' }],
    ['struct.delete_section', { id: 'sec-1', category: 'frame' }],
    ['struct.add_load_pattern', { name: 'X', kind: 'dead' }],
    ['struct.update_load_pattern', { patternId: 10 }],
    ['struct.delete_load_pattern', { patternId: 10 }],
    ['struct.add_load_case', { name: 'X' }],
    ['struct.update_load_case', { caseName: '恒载' }],
    ['struct.delete_load_case', { caseName: '恒载' }],
    ['struct.add_combination', { name: 'X', kind: 'linear-add', factors: { 恒载: 1 } }],
    ['struct.update_combination', { combinationName: '基本组合' }],
    ['struct.delete_combination', { combinationName: '基本组合' }],
    ['struct.generate_combinations', { generatorId: 'gb50068-auto' }],
    [
      'struct.add_link_property',
      { linkProperty: { name: 'X', type: 'linear', directions: { U1: { effectiveStiffness: 1e6 } } } },
    ],
    ['struct.update_link_property', { id: 'linkprop-1', linkProperty: { mass: 1 } }],
    ['struct.delete_link_property', { id: 'linkprop-1' }],
  ]
  for (const [name, args] of writes) {
    const rejected = await call(harness, name, args)
    assert.equal(rejected.ok, false, `${name} 在锁定态必须拒绝`)
    if (!rejected.ok) assert.match(rejected.error, /已锁定/)
  }
  const listed = await call(harness, 'struct.list_definitions', { kind: 'material' })
  assert.equal(listed.ok, true, '只读清单不受锁定影响')
  const linkProperties = await call(harness, 'struct.list_link_properties', {})
  assert.equal(linkProperties.ok, true, 'Link 属性只读清单不受锁定影响')
  assert.equal(undoSteps(harness), 0)
})

test('服务缺失：analysis 返回 undefined 时给出可操作错误，不抛 TypeError', async () => {
  const harness = createHarness()
  const tools = structDefinitionTools({
    analysis: () => undefined,
    session: () => harness.session,
  })
  const add = tools.find((tool) => tool.name === 'struct.add_material')
  assert.ok(add)
  if (add === undefined) return
  const outcome = await runTool(
    add,
    { name: 'X', kind: 'concrete', E: 3e7, density: 24.5 },
    { callId: 'missing-analysis', caller: 'agent', confirmed: true },
  )
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.match(outcome.error, /没有结构工作台/)
})

/* ─────────────────── HTTP 端点 + 真实 store 集成 ─────────────────── */

/**
 * 工具层调用的是 HTTP 端点那套纯函数；这里**直接**用真 store 调它们，
 * 确认"工具能写"与"界面能写"是同一套校验 / 撤销语义，而不是两套。
 */
function createStoreService(): { service: DefinitionService; store: StructModelStore } {
  const store = openStore(baseDocument())
  const service: DefinitionService = {
    document: () => store.documentV8(),
    edit: (mutate) => {
      mutate(store)
    },
    importMaterial: () => 'mat-0',
    importSection: () => 'sec-0',
  }
  return { service, store }
}

test('HTTP 集成：材料 / 截面端点直写真 store，一次 undo 回到编辑前', () => {
  const { service, store } = createStoreService()
  const created = materialDefinitionRequest(service, {
    action: 'create',
    material: {
      name: 'C50',
      kind: 'concrete',
      elastic: { E: 3.45e7, nu: 0.2, density: 24.516625 },
    },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(store.documentV8().materials.length, 2)
  assert.equal(store.undo(), true)
  assert.equal(store.documentV8().materials.length, 1)

  const section = sectionDefinitionRequest(service, 'frame', {
    action: 'create',
    section: {
      name: '500×800',
      family: 'frame',
      kind: 'uniform',
      parts: [
        { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.5, height: 0.8 },
      ],
    },
  })
  assert.equal(section.ok, true, section.ok ? '' : section.error.message)
  assert.equal(store.documentV8().frameSections.length, 2)
  assert.equal(store.undo(), true)
  assert.equal(store.documentV8().frameSections.length, 1)

  // 引用保护在端点上同样成立（不是只有工具层拒绝）。
  const materialInUse = materialDefinitionRequest(service, { action: 'delete', id: 'mat-1' })
  assert.equal(materialInUse.ok, false)
  if (!materialInUse.ok) assert.equal(materialInUse.error.code, 'definition-in-use')
  const sectionInUse = sectionDefinitionRequest(service, 'frame', {
    action: 'delete',
    id: 'sec-1',
  })
  assert.equal(sectionInUse.ok, false)
  if (!sectionInUse.ok) assert.equal(sectionInUse.error.code, 'definition-in-use')
})

test('HTTP 集成：样式 / 工况 / 组合端点直写真 store，引用保护与 undo 同源', () => {
  const { service, store } = createStoreService()
  const pattern = patternRequest(service, {
    action: 'create',
    pattern: { name: '活载', kind: 'live', loads: [] },
  })
  assert.equal(pattern.ok, true)
  assert.equal(projectV6(store).patterns.length, 2)
  assert.equal(store.undo(), true)
  assert.equal(projectV6(store).patterns.length, 1)

  const patternInUse = patternRequest(service, { action: 'remove', patternId: 10 })
  assert.equal(patternInUse.ok, false)
  if (!patternInUse.ok) assert.equal(patternInUse.error.code, 'pattern-in-use')

  const createdCase = caseRequest(service, {
    action: 'create',
    loadCase: { name: '活载工况', loads: [{ pattern: '恒载', factor: 1 }] },
  })
  assert.equal(createdCase.ok, true)
  assert.equal(projectV6(store).loadCases.length, 2)
  assert.equal(store.undo(), true)
  assert.equal(projectV6(store).loadCases.length, 1)

  const caseInUse = caseRequest(service, { action: 'remove', caseName: '恒载' })
  assert.equal(caseInUse.ok, false)
  if (!caseInUse.ok) assert.match(caseInUse.error.message, /引用/)

  const combination = combinationRequest(service, {
    action: 'create',
    combination: {
      name: '标准组合',
      kind: 'linear-add',
      category: 'characteristic',
      factors: { 恒载: 1.0 },
    },
  })
  assert.equal(combination.ok, true)
  assert.equal(projectV6(store).loadCombinations.length, 2)
  assert.equal(store.undo(), true)
  assert.equal(projectV6(store).loadCombinations.length, 1)

  const updated = combinationRequest(service, {
    action: 'update',
    combinationName: '基本组合',
    combination: {
      name: '基本组合',
      kind: 'linear-add',
      factors: { 恒载: 1.35 },
    },
  })
  assert.equal(updated.ok, true)
  assert.deepEqual(projectV6(store).loadCombinations[0]?.factors, { 恒载: 1.35 })
  assert.equal(store.undo(), true)
  assert.deepEqual(projectV6(store).loadCombinations[0]?.factors, { 恒载: 1.2 })
})
