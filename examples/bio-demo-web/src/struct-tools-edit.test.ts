/**
 * 编辑类 AI 工具（构件 / 荷载 / 撤销 / 重做）的契约测试。
 *
 * 这些用例锁的是**用户在界面里能看到**的行为：
 *  - 一次工具调用恰好记 1 步历史（批量也是一步），应用内 Ctrl+Z 撤得掉；
 *  - 失败 / 无变化不记步；锁定态一律拒绝；
 *  - undo / redo 工具走的是**同一份** `DocumentSession` 历史；
 *  - 工具编辑会发 `struct/document-changed`（界面据此刷新、结果失效）；
 *  - 不支持的字段 / 参数形状错误显式报告，不静默忽略。
 *
 * 服务面用真实 `StructWorkbench`（不装求解器）：撤销记账、事件、锁定与
 * 文件系统无关，不需要 wasm。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@zhuoju36/bio-sdk'
import type { ToolDescriptor } from '@zhuoju36/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@zhuoju36/bio-struct-analysis'
import type { ProjectDocument } from '@zhuoju36/bio-struct-analysis'
import { StructWorkbench } from '@zhuoju36/bio-plugin-struct-workbench'

import { DocumentSession } from './current-document.ts'
import { structEditTools } from './struct-tools-edit.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const SECTION_1 = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const SECTION_2 = { id: 2, name: '400×700', shape: 'rect' as const, params: { b: 0.4, h: 0.7 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 两根梁 + 一个荷载样式（荷载引用构件 1）。 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: 'AI 编辑工具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    // 所有实体 id 的最大值 + 1（样式 #10 也参与水位检查）。
    nextId: 11,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION_1.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'B2',
        sectionId: SECTION_1.id,
        materialId: C30.id,
        points: [
          [0, 4, 0],
          [6, 4, 0],
        ],
      },
    ],
    sections: [SECTION_1, SECTION_2],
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
    loadCases: [],
    loadCombinations: [],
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
  /** `struct/document-changed` 的发出次数（界面刷新 / 结果失效的触发点）。 */
  readonly documentChangedCount: () => number
}

function createHarness(document: ProjectDocument = baseDocument()): Harness {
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
  workbench.open(document, { mode: 'editable' })
  const session = new DocumentSession()
  return {
    workbench,
    session,
    tools: structEditTools({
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

/** 调一次工具（模拟 AI 面板"应用提案"后的调用：confirmed 由网关置真）。 */
async function call(
  harness: Harness,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string; issues?: readonly string[] }> {
  const outcome = await runTool(toolNamed(harness, name), args, {
    callId: `test-${name}`,
    caller: 'agent',
    confirmed: true,
  })
  if (!outcome.ok) return outcome
  return { ok: true, value: outcome.value as Record<string, unknown> }
}

function sectionOf(harness: Harness, id: number): number | undefined {
  return harness.workbench.document().members.find((member) => member.id === id)?.sectionId
}

function undoSteps(harness: Harness): number {
  return harness.session.historyState().undoSteps
}

/* ────────────────────────────── 参数 / 只读 ────────────────────────────── */

test('工具表：10 个编辑工具，名字与顺序稳定；两个只读 + 六个可逆 + undo/redo', () => {
  const harness = createHarness()
  assert.deepEqual(
    harness.tools.map((tool) => `${tool.name}:${tool.impact}`),
    [
      'struct.get_member:read',
      'struct.list_loads:read',
      'struct.update_member:reversible',
      'struct.update_members:reversible',
      'struct.delete_members:reversible',
      'struct.add_member:reversible',
      'struct.add_load:reversible',
      'struct.remove_load:reversible',
      'struct.undo:reversible',
      'struct.redo:reversible',
    ],
  )
  for (const tool of harness.tools) {
    assert.equal(tool.execution, 'server')
  }
})

test('只读：get_member 返回完整字段与引用；list_loads 给出 patternId + loadIndex', async () => {
  const harness = createHarness()
  const member = await call(harness, 'struct.get_member', { id: 1 })
  assert.equal(member.ok, true)
  if (member.ok) {
    const value = member.value as {
      member: { id: number; name?: string; sectionId?: number }
      references: { total: number; patternLoads: readonly unknown[] }
      sections: readonly { id: number }[]
      materials: readonly { id: number }[]
    }
    assert.equal(value.member.id, 1)
    assert.equal(value.member.name, 'B1')
    assert.equal(value.member.sectionId, 1)
    assert.equal(value.references.total, 1)
    assert.equal(value.references.patternLoads.length, 1)
    assert.deepEqual(value.sections.map((section) => section.id), [1, 2])
    assert.deepEqual(value.materials.map((material) => material.id), [1])
  }

  const loads = await call(harness, 'struct.list_loads')
  assert.equal(loads.ok, true)
  if (loads.ok) {
    const value = loads.value as {
      patterns: readonly { id: number; loads: readonly { index: number; kind: string }[] }[]
    }
    assert.equal(value.patterns[0]?.id, 10)
    assert.deepEqual(value.patterns[0]?.loads, [{ index: 0, kind: 'line', load: { kind: 'line', member: 1, direction: 'local-z', q: -30000 } }])
  }
  assert.equal(undoSteps(harness), 0, '只读工具不记历史')
})

/* ────────────────────────────── 构件编辑 ────────────────────────────── */

test('update_member：改截面 + 细分 + 释放，恰好记 1 步，撤销恢复原值、重做再改回', async () => {
  const harness = createHarness()
  const before = harness.documentChangedCount()

  const result = await call(harness, 'struct.update_member', {
    id: 1,
    member: { sectionId: 2, segments: 4, releases: { j: ['ry', 'rz'] } },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (result.ok) {
    assert.equal(result.value['changed'], 1)
    assert.equal(result.value['recorded'], true)
    assert.equal(result.value['canUndo'], true)
    assert.deepEqual(result.value['ids'], [1])
    assert.deepEqual([...((result.value['fields'] as readonly string[]) ?? [])].sort(), [
      'releases',
      'sectionId',
      'segments',
    ])
  }
  assert.equal(sectionOf(harness, 1), 2)
  const edited = harness.workbench.document().members.find((member) => member.id === 1)
  assert.equal(edited?.segments, 4)
  assert.deepEqual(edited?.releases, { j: ['ry', 'rz'] })
  assert.equal(undoSteps(harness), 1, '一次工具调用 = 一步历史')
  assert.ok(harness.documentChangedCount() > before, '工具编辑必须发 document-changed')

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true, undone.ok ? '' : undone.error)
  if (undone.ok) {
    // 标签复用 `describeOperation` 的单字段优先级：补丁里 segments 最具体。
    assert.equal(undone.value['label'], '修改构件 B1（#1）的细分段数')
    assert.equal(undone.value['members'], 2)
    assert.equal(undone.value['canRedo'], true)
  }
  assert.equal(sectionOf(harness, 1), 1)
  assert.equal(undoSteps(harness), 0)

  const redone = await call(harness, 'struct.redo')
  assert.equal(redone.ok, true, redone.ok ? '' : redone.error)
  assert.equal(sectionOf(harness, 1), 2)
  assert.equal(undoSteps(harness), 1)
})

test('update_members：同一补丁批量改，1 步历史，撤销一次全部回退', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.update_members', {
    ids: [1, 2],
    member: { sectionId: 2 },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (result.ok) {
    assert.equal(result.value['changed'], 2)
    assert.equal(result.value['recorded'], true)
    assert.deepEqual(result.value['ids'], [1, 2])
  }
  assert.equal(sectionOf(harness, 1), 2)
  assert.equal(sectionOf(harness, 2), 2)
  assert.equal(undoSteps(harness), 1, '批量也是一步')

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(sectionOf(harness, 1), 1)
  assert.equal(sectionOf(harness, 2), 1)
})

test('update_members：批内一根不存在 → 整批拒绝、不写、不记步', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.update_members', {
    ids: [1, 999],
    member: { sectionId: 2 },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /999/)
  assert.equal(sectionOf(harness, 1), 1, '失败不能留下半套修改')
  assert.equal(undoSteps(harness), 0)
})

test('delete_members：有引用默认拒绝；cascade:true 才删；批量一步历史', async () => {
  const harness = createHarness()
  const rejected = await call(harness, 'struct.delete_members', { ids: [1] })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.error, /引用|支座|荷载/)
  assert.equal(harness.workbench.document().members.length, 2)
  assert.equal(undoSteps(harness), 0)

  const removed = await call(harness, 'struct.delete_members', { ids: [1, 2], cascade: true })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  if (removed.ok) {
    assert.equal(removed.value['changed'], 2)
    assert.equal(removed.value['recorded'], true)
  }
  assert.equal(harness.workbench.document().members.length, 0)
  // 样式里引用构件 1 的荷载行也随级联删除。
  assert.deepEqual(harness.workbench.document().patterns[0]?.loads, [])
  assert.equal(undoSteps(harness), 1)

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(harness.workbench.document().members.length, 2)
})

test('add_member：按端点/截面/材料新建 frame，1 步历史，undo 移除', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_member', {
    member: {
      kind: 'frame',
      points: [
        [0, 8, 0],
        [6, 8, 0],
      ],
      sectionId: 1,
      materialId: 1,
      name: 'B3',
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  let createdId = 0
  if (created.ok) {
    createdId = Number(created.value['id'])
    assert.ok(createdId > 2)
    assert.equal(created.value['recorded'], true)
  }
  assert.equal(harness.workbench.document().members.length, 3)
  assert.equal(undoSteps(harness), 1)

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(harness.workbench.document().members.length, 2)
  assert.equal(
    harness.workbench.document().members.some((member) => member.id === createdId),
    false,
  )
})

/* ────────────────────────────── 荷载编辑 ────────────────────────────── */

test('add_load：追加到指定样式，1 步历史；remove_load 按 pattern+index 删除并可撤销', async () => {
  const harness = createHarness()
  const added = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'line', member: 2, direction: 'local-z', q: -5000 },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error)
  if (added.ok) {
    assert.equal(added.value['patternId'], 10)
    assert.equal(added.value['loadIndex'], 1, '追加在末尾')
    assert.equal(added.value['kind'], 'line')
    assert.equal(added.value['recorded'], true)
  }
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 2)
  assert.equal(undoSteps(harness), 1)

  const removed = await call(harness, 'struct.remove_load', { patternId: 10, loadIndex: 0 })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  if (removed.ok) {
    assert.equal(removed.value['kind'], 'line')
    assert.equal(removed.value['recorded'], true)
  }
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 1)
  assert.equal(undoSteps(harness), 2, 'add 与 remove 各一步')

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 2)
  assert.deepEqual(harness.workbench.document().patterns[0]?.loads[0], {
    kind: 'line',
    member: 1,
    direction: 'local-z',
    q: -30000,
  })
})

test('add_load：目标构件不存在 → 领域失败、不写、不记步', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'line', member: 999, direction: 'local-z', q: -1 },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /999|构件/)
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 1)
  assert.equal(undoSteps(harness), 0)
})

/* ────────────────────────────── 失败 / 无变化 / 锁定 ────────────────────────────── */

test('update_member：不支持的字段显式拒绝，不写、不记步', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.update_member', {
    id: 1,
    member: { sectionId: 2, taper: { i: 0.5 } },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /taper/)
  assert.equal(sectionOf(harness, 1), 1)
  assert.equal(undoSteps(harness), 0)
})

test('update_member：改成原值（无变化）不记步', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.update_member', {
    id: 1,
    member: { sectionId: 1 },
  })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.value['recorded'], false)
    assert.equal(result.value['changed'], 0)
  }
  assert.equal(undoSteps(harness), 0, '文档逐字节没变就不该占一步历史')
})

test('参数校验：缺少 id / ids 为空 → 失败且不记步（runTool 的 issues 可读）', async () => {
  const harness = createHarness()
  const missing = await call(harness, 'struct.update_member', { member: { sectionId: 2 } })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.ok((missing.issues ?? []).some((issue) => issue.includes('id')))
  const empty = await call(harness, 'struct.update_members', { ids: [], member: { beta: 0.1 } })
  assert.equal(empty.ok, false)
  assert.equal(undoSteps(harness), 0)
})

test('锁定：服务端锁定时修改类工具 / undo 拒绝，只读仍可用，文档与历史都不变', async () => {
  const harness = createHarness()
  harness.session.setLocked(true)
  const edit = await call(harness, 'struct.update_member', { id: 1, member: { sectionId: 2 } })
  assert.equal(edit.ok, false)
  if (!edit.ok) assert.match(edit.error, /已锁定/)
  const undo = await call(harness, 'struct.undo')
  assert.equal(undo.ok, false)
  if (!undo.ok) assert.match(undo.error, /已锁定/)
  assert.equal(sectionOf(harness, 1), 1)
  assert.equal(undoSteps(harness), 0)

  const read = await call(harness, 'struct.list_loads')
  assert.equal(read.ok, true, '只读不受锁影响')

  harness.session.setLocked(false)
  const unlocked = await call(harness, 'struct.update_member', { id: 1, member: { sectionId: 2 } })
  assert.equal(unlocked.ok, true)
  assert.equal(sectionOf(harness, 1), 2)
})

test('undo / redo：没有可撤销 / 可重做的一步时给出可操作失败，不改文档', async () => {
  const harness = createHarness()
  const undo = await call(harness, 'struct.undo')
  assert.equal(undo.ok, false)
  if (!undo.ok) assert.match(undo.error, /没有可撤销/)
  const redo = await call(harness, 'struct.redo')
  assert.equal(redo.ok, false)
  if (!redo.ok) assert.match(redo.error, /没有可重做/)
})

test('历史共享：工具编辑后 DocumentSession.undoLabel 与 HTTP 撤销读到的是同一步', async () => {
  const harness = createHarness()
  await call(harness, 'struct.update_member', { id: 1, member: { name: 'AI 改名' } })
  assert.equal(harness.session.historyState().undoLabel, '修改构件 B1（#1）的名称')
  // 模拟 HTTP 层撤销：直接调用 `undoRequest`（与 `/api/struct/undo` 同一个函数）。
  const { undoRequest } = await import('./struct-undo.ts')
  const attempt = undoRequest(harness.workbench, harness.session)
  assert.equal(attempt.ok, true)
  if (attempt.ok) assert.equal(attempt.label, '修改构件 B1（#1）的名称')
  assert.equal(harness.workbench.document().members[0]?.name, 'B1')
})
