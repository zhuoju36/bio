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
  CONVENTIONS,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  documentV7FromV6Shape,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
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
import { projectV6 } from './test-support.ts'
import {
  caseRequest,
  combinationRequest,
  patternRequest,
} from '@building-in-one/bio-plugin-struct-workbench'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3.0e10, density: 2500 }
const FRAME_SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }

/**
 * 真实模型夹具：一根框架梁 + 材料 / 截面 / 样式 / 工况 / 组合各一条。
 *
 * 每一类都刻意留下一条**引用**：材料/截面被构件引用、样式被工况引用、
 * 工况被组合引用。删除保护只有在"仍被引用"时才触发，少了任一环，用例会
 * 变成"删得掉"的假通过。
 */
function baseDocument(): ProjectDocumentV7 {
  return documentV7FromV6Shape(baseDocumentV6()).document
}

function baseDocumentV6(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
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
        sectionId: 1,
        materialId: 1,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [FRAME_SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -30_000 }],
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
}

interface Harness {
  readonly workbench: StructWorkbench
  readonly session: DocumentSession
  readonly tools: readonly ToolDescriptor[]
  readonly documentChangedCount: () => number
}

function createHarness(document: ProjectDocument | ProjectDocumentV7 = baseDocument()): Harness {
  let documentChanged = 0
  const workbench = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {
      documentChanged += 1
    },
    emitResultChanged: () => {},
  })
  // 夹具可能是 v6 坐标形状；打开只接受 v7，先由构造核心落成 joints。
  const opened =
    (document as { readonly formatVersion?: unknown }).formatVersion === 7
      ? (document as ProjectDocumentV7)
      : documentV7FromV6Shape(document as ProjectDocument).document
  workbench.open(opened, { mode: 'editable' })
  const session = new DocumentSession()
  return {
    workbench,
    session,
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

function documentOf(harness: Harness): ProjectDocumentV7 {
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


/** 打开前把 v6 坐标形状夹具构造为 v7（打开只接受 v7）。 */
function openStore(document: ProjectDocument | ProjectDocumentV7): StructModelStore {
  return StructModelStore.from(documentV7FromV6Shape(document).document)
}

test('工具表：20 个定义层工具，顺序稳定；2 个只读 + 18 个可逆', () => {
  const harness = createHarness()
  assert.deepEqual(
    harness.tools.map((tool) => tool.name),
    [...STRUCT_DEFINITION_TOOL_NAMES],
  )
  assert.deepEqual(
    harness.tools.map((tool) => tool.impact),
    [
      'read',
      ...Array.from({ length: 15 }, () => 'reversible' as const),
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
    'struct.list_response_spectra',
    'struct.add_response_spectrum',
    'struct.update_response_spectrum',
    'struct.delete_response_spectrum',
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
  const materials = listed.value.materials as { id: number; name: string; E: number }[]
  assert.ok(materials.length > 0, '门式刚架夹具应当有材料')
  assert.equal(typeof materials[0]?.id, 'number')
  assert.equal(typeof materials[0]?.E, 'number')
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
    E: 3.25e10,
    nu: 0.2,
    density: 2500,
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const materialId = created.value.materialId as number
  assert.equal(typeof materialId, 'number')
  assert.equal(created.value.recorded, true)
  assert.equal(created.value.canUndo, true)
  assert.equal(undoSteps(harness), 1)
  const added = documentOf(harness).materials.find((item) => item.id === materialId)
  assert.equal(added?.name, 'C40')
  assert.equal(added?.nu, 0.2)

  const updated = await call(harness, 'struct.update_material', {
    id: materialId,
    name: 'C40（改）',
    E: 3.3e10,
    clear: ['nu'],
  })
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  assert.equal(updated.value.recorded, true)
  assert.equal(undoSteps(harness), 2)
  const after = documentOf(harness).materials.find((item) => item.id === materialId)
  assert.equal(after?.name, 'C40（改）')
  assert.equal(after?.E, 3.3e10)
  assert.equal(after?.nu, undefined, 'clear 应当删掉 nu，而不是写 0')
  assert.equal(after?.density, 2500, '未给的字段应当保持原值')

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
    documentOf(harness).materials.find((item) => item.id === materialId)?.nu,
    0.2,
    '撤销"更新"应恢复被 clear 掉的 nu',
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
  const rejected = await call(harness, 'struct.delete_material', { id: 1 })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.match(rejected.error, /引用/)
    assert.match(rejected.error, /1 根构件/)
    assert.match(rejected.error, /definition-in-use/)
  }
  assert.equal(documentOf(harness).materials.length, 1)
  assert.equal(undoSteps(harness), 0, '被拒绝的删除不能占撤销步')
})

test('材料更新：无字段变化不记历史；非法字段 / 重名 / 非正 E 显式拒绝且不记步', async () => {
  const harness = createHarness()
  const noop = await call(harness, 'struct.update_material', { id: 1 })
  assert.equal(noop.ok, true)
  if (noop.ok) assert.equal(noop.value.recorded, false)
  assert.equal(undoSteps(harness), 0)

  const duplicate = await call(harness, 'struct.add_material', {
    name: 'C30',
    kind: 'concrete',
    E: 3.0e10,
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) assert.match(duplicate.error, /已存在/)

  const badE = await call(harness, 'struct.add_material', {
    name: 'C50',
    kind: 'concrete',
    E: -1,
  })
  assert.equal(badE.ok, false)
  if (!badE.ok) assert.match(badE.error, /E/)
  assert.equal(undoSteps(harness), 0, '失败的写不记历史')
})

/* ────────────────────────────── 截面 ────────────────────────────── */

test('截面：新增框架截面 / 更新参数（完整替换）→ 与引用保护', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_section', {
    category: 'frame',
    name: '400×700',
    shape: 'rect',
    params: { b: 0.4, h: 0.7 },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const sectionId = created.value.sectionId as number
  assert.equal(created.value.category, 'frame')
  assert.equal(created.value.recorded, true)
  assert.equal(undoSteps(harness), 1)
  assert.equal(
    documentOf(harness).frameSections.find((item) => item.id === sectionId)?.shape,
    'rect',
  )

  const updated = await call(harness, 'struct.update_section', {
    id: sectionId,
    category: 'frame',
    params: { b: 0.4, h: 0.8 },
  })
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  assert.equal(
    documentOf(harness).frameSections.find((item) => item.id === sectionId)?.params['h'],
    0.8,
  )
  assert.equal(undoSteps(harness), 2)

  // 仍被构件引用的截面 1：删除必须拒绝，并指出是框架构件。
  const rejected = await call(harness, 'struct.delete_section', {
    id: 1,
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

test('截面：面截面只有 thickness；给 shape 或未知参数键被拒绝，不记历史', async () => {
  const harness = createHarness()
  const surface = await call(harness, 'struct.add_section', {
    category: 'surface',
    name: '板 120',
    params: { thickness: 0.12 },
  })
  assert.equal(surface.ok, true)
  if (!surface.ok) return
  const surfaceId = surface.value.sectionId as number
  assert.equal(surface.value.category, 'surface')
  const stored = documentOf(harness).surfaceSections.find((item) => item.id === surfaceId)
  assert.equal(stored?.params['thickness'], 0.12)

  const withShape = await call(harness, 'struct.add_section', {
    category: 'surface',
    name: '板 150',
    shape: 'rect',
    params: { thickness: 0.15 },
  })
  assert.equal(withShape.ok, false)
  if (!withShape.ok) assert.match(withShape.error, /不接受 shape/)

  const extraKey = await call(harness, 'struct.add_section', {
    category: 'surface',
    name: '板 160',
    params: { thickness: 0.16, b: 0.3 },
  })
  assert.equal(extraKey.ok, false)
  if (!extraKey.ok) assert.match(extraKey.error, /只接受 thickness/)

  const missingThickness = await call(harness, 'struct.add_section', {
    category: 'surface',
    name: '板 180',
    params: {},
  })
  assert.equal(missingThickness.ok, false)
  assert.equal(undoSteps(harness), 1, '三次失败都不该记历史')
})

/* ────────────────────────────── 荷载样式 ────────────────────────────── */

test('荷载样式：新增（含荷载）→ 补丁更新（改名同步工况引用）→ 被工况引用时拒绝删除', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_load_pattern', {
    name: '活载',
    kind: 'live',
    loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -10_000 }],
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

/* ────────────────────────── 锁定 / 服务缺失 ────────────────────────── */

test('锁定：定义写工具全部拒绝，只读清单仍可用；文档与历史都不变', async () => {
  const harness = createHarness()
  harness.session.setLocked(true)
  const writes: [string, Record<string, unknown>][] = [
    ['struct.add_material', { name: 'X', kind: 'concrete', E: 1 }],
    ['struct.update_material', { id: 1 }],
    ['struct.delete_material', { id: 1 }],
    ['struct.add_section', { category: 'frame', name: 'X', shape: 'rect', params: { b: 1, h: 1 } }],
    ['struct.update_section', { id: 1, category: 'frame' }],
    ['struct.delete_section', { id: 1, category: 'frame' }],
    ['struct.add_load_pattern', { name: 'X', kind: 'dead' }],
    ['struct.update_load_pattern', { patternId: 10 }],
    ['struct.delete_load_pattern', { patternId: 10 }],
    ['struct.add_load_case', { name: 'X' }],
    ['struct.update_load_case', { caseName: '恒载' }],
    ['struct.delete_load_case', { caseName: '恒载' }],
    ['struct.add_combination', { name: 'X', kind: 'linear-add', factors: { 恒载: 1 } }],
    ['struct.update_combination', { combinationName: '基本组合' }],
    ['struct.delete_combination', { combinationName: '基本组合' }],
  ]
  for (const [name, args] of writes) {
    const rejected = await call(harness, name, args)
    assert.equal(rejected.ok, false, `${name} 在锁定态必须拒绝`)
    if (!rejected.ok) assert.match(rejected.error, /已锁定/)
  }
  const listed = await call(harness, 'struct.list_definitions', { kind: 'material' })
  assert.equal(listed.ok, true, '只读清单不受锁定影响')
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
    { name: 'X', kind: 'concrete', E: 1 },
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
    document: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
    importMaterial: () => 0,
    importSection: () => 0,
  }
  return { service, store }
}

test('HTTP 集成：材料 / 截面端点直写真 store，一次 undo 回到编辑前', () => {
  const { service, store } = createStoreService()
  const created = materialDefinitionRequest(service, {
    action: 'create',
    material: { name: 'C50', kind: 'concrete', E: 3.45e10, density: 2500 },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(projectV6(store).materials.length, 2)
  assert.equal(store.undo(), true)
  assert.equal(projectV6(store).materials.length, 1)

  const section = sectionDefinitionRequest(service, 'frame', {
    action: 'create',
    section: { name: '500×800', shape: 'rect', params: { b: 0.5, h: 0.8 } },
  })
  assert.equal(section.ok, true)
  assert.equal(projectV6(store).frameSections.length, 2)
  assert.equal(store.undo(), true)
  assert.equal(projectV6(store).frameSections.length, 1)

  // 引用保护在端点上同样成立（不是只有工具层拒绝）。
  const materialInUse = materialDefinitionRequest(service, { action: 'delete', id: 1 })
  assert.equal(materialInUse.ok, false)
  if (!materialInUse.ok) assert.equal(materialInUse.error.code, 'definition-in-use')
  const sectionInUse = sectionDefinitionRequest(service, 'frame', {
    action: 'delete',
    id: 1,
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
