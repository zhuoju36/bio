/**
 * 服务端 Python 批量写操作策略闸门、原子事务与单步撤销测试（M3 Stage 2）。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { defineTool, newGuid, runTool } from '@building-in-one/bio-core'
import type { BioProfile, ToolDescriptor } from '@building-in-one/bio-core'
import PythonSandboxPlugin, {
  PythonSandboxRunner,
  SANDBOX_LIMITS,
  pythonSandboxTools,
} from '@building-in-one/bio-plugin-python-sandbox'
import type {
  PythonBatchExecutor,
  PythonBatchOp,
  PythonContextProvider,
  PythonRunBatchOpsOutput,
} from '@building-in-one/bio-plugin-python-sandbox'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import type { StructDocumentChangedPayload } from '@building-in-one/bio-plugin-struct-workbench'
import { createHost, pluginContext } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSolverRegistryImpl,
  StructSpecializationRegistry
} from '@building-in-one/bio-struct-analysis'

import { DocumentSession } from './current-document.ts'
import { buildWorkspace } from './model.ts'
import { STRUCT_PROFILE } from './profiles.ts'
import type { ProfileCapabilities } from './profile-switch.ts'
import { createWorkbenchPythonBatchExecutor } from './python-batch.ts'
import {
  createBuiltinPythonSandboxCoordinator,
  createWorkbenchPythonContextProvider,
} from './python-context.ts'
import { structEditTools } from './struct-tools-edit.ts'
import { structProjectTools } from './struct-tools-project.ts'
import { structSessionTools } from './struct-tools-session.ts'
import { redoRequest, undoRequest } from './struct-undo.ts'
import { resolveToolCall, toGatewayResponse } from './tool-gateway.ts'
import { documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { DocumentV8CoordinateSource } from '@building-in-one/bio-struct-analysis'
import { materialOf, rectFrameSection } from './struct-v8.ts'

const SECTION_1 = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)
const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })

const FULL_STRUCT_CAPS: ProfileCapabilities = {
  cad: false,
  cad3d: false,
  struct: true,
  structAnalysis: true,
  ai: true,
  viewport3d: true,
  normCn: false,
}

function emptyStructDocument(): DocumentV8CoordinateSource {
  return {
    guid: newGuid(),
    name: 'Python 批量建模测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [],
    frameSections: [SECTION_1],
    surfaceSections: [],
    solidSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [{ id: 2, name: '恒载', kind: 'dead', loads: [] }],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function createWorkbench(
  doc: DocumentV8CoordinateSource = emptyStructDocument(),
  onDocumentChanged: (payload: StructDocumentChangedPayload) => void = () => {},
): StructWorkbench {
  const workbench = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: onDocumentChanged,
    emitResultChanged: () => {},
  })
  workbench.open(documentV8FromCoordinates(doc).document, { mode: 'editable' })
  return workbench
}

function makeAddMemberOp(index: number, sectionId: string = SECTION_1.id): PythonBatchOp {
  return {
    tool: 'struct.add_member',
    args: {
      member: {
        kind: 'frame',
        name: `M${index}`,
        sectionId,
        points: [
          [index * 2, 0, 0],
          [index * 2, 0, 3],
        ],
      },
    },
  }
}

function createWorkbenchHarness(options: {
  readonly doc?: DocumentV8CoordinateSource
  readonly capabilities?: ProfileCapabilities
  readonly isSolving?: () => boolean
  readonly extraTools?: readonly ToolDescriptor[]
} = {}) {
  const documentChanged: StructDocumentChangedPayload[] = []
  const workbench = createWorkbench(options.doc ?? emptyStructDocument(), (payload) => {
    documentChanged.push(payload)
  })
  const session = new DocumentSession()
  session.noteOpened(workbench.document(), 'portal-frame')

  let solving = false
  const caps = options.capabilities ?? FULL_STRUCT_CAPS

  const tools: ToolDescriptor[] = [
    ...structEditTools({
      analysis: () => workbench,
      session: () => session,
    }),
    ...structProjectTools({
      analysis: () => workbench,
      session: () => session,
      projects: () => undefined,
      roots: () => undefined,
    }),
    ...structSessionTools({
      analysis: () => workbench,
      session: () => session,
      setLock: (locked) => session.setLocked(locked),
      clearResults: async () => ({ ok: true, cleared: 0 }),
      isSolving: () => solving || workbench.solving,
    }),
    ...(options.extraTools ?? []),
  ]

  const executor = createWorkbenchPythonBatchExecutor({
    analysis: () => workbench,
    session: () => session,
    isSolving: options.isSolving ?? (() => solving),
    tools: () => tools,
    capabilities: () => caps,
  })

  return {
    workbench,
    session,
    tools,
    executor,
    documentChanged,
    setSolving: (next: boolean) => {
      solving = next
    },
  }
}

test('DocumentSession.runBatchTransaction：抑制中间记步、失败回滚且抛错必清理 batchDepth', async () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  const initialDoc = workbench.document()

  // 1. 先做一次常规编辑并撤销，制造 1 条 redo 记录，验证失败回滚或无变化不会误清 redoStack
  const editTools = structEditTools({
    analysis: () => workbench,
    session: () => session,
  })
  const addTool = editTools.find((t) => t.name === 'struct.add_member')!
  const firstAdd = await runTool(addTool, makeAddMemberOp(0).args, {
    callId: 'seed-1',
    caller: 'agent',
    confirmed: true,
  })
  assert.equal(firstAdd.ok, true)
  assert.equal(session.historyState().undoSteps, 1)

  const undone = undoRequest(workbench, session)
  assert.equal(undone.ok, true)
  assert.equal(session.historyState().undoSteps, 0)
  assert.equal(session.historyState().redoSteps, 1)

  // 2. 内部抛错：回滚文档、不碰 undo/redo 栈、finally 必须恢复 #batchDepth
  await assert.rejects(
    session.runBatchTransaction(workbench, '抛错事务', async () => {
      await runTool(addTool, makeAddMemberOp(1).args, {
        callId: 'inner-1',
        caller: 'agent',
        confirmed: true,
      })
      assert.equal(workbench.document().members.length, 1)
      // 事务进行中抑制内部记步
      assert.equal(session.historyState().undoSteps, 0)
      throw new Error('boom inside batch')
    }),
    /boom inside batch/,
  )
  assert.equal(workbench.document().members.length, 0)
  assert.equal(workbench.document().guid, initialDoc.guid)
  assert.equal(session.historyState().undoSteps, 0)
  assert.equal(session.historyState().redoSteps, 1)

  // #batchDepth 已经归零：常规 recordStep 仍正常工作
  session.captureEdit(initialDoc, '常规编辑')
  assert.equal(session.historyState().undoSteps, 1)
  session.takeUndo()
  assert.equal(session.historyState().undoSteps, 0)

  // 3. fn() 返回 false：回滚且不修改 undo/redo 栈
  const rolledBack = await session.runBatchTransaction(workbench, '返回false回滚', async () => {
    await runTool(addTool, makeAddMemberOp(2).args, {
      callId: 'inner-2',
      caller: 'agent',
      confirmed: true,
    })
    return false
  })
  assert.deepEqual(rolledBack, { changed: false, recorded: false, canUndo: false })
  assert.equal(workbench.document().members.length, 0)
  assert.equal(session.historyState().undoSteps, 0)

  // 4. 无变化事务：不压步
  const noop = await session.runBatchTransaction(workbench, '空事务', async () => true)
  assert.deepEqual(noop, { changed: false, recorded: false, canUndo: false })
  assert.equal(session.historyState().undoSteps, 0)

  // 5. 嵌套事务：外层成功仅记 1 步
  const nested = await session.runBatchTransaction(workbench, '外层批量', async () => {
    await session.runBatchTransaction(workbench, '内层批量', async () => {
      await runTool(addTool, makeAddMemberOp(3).args, {
        callId: 'nested-1',
        caller: 'agent',
        confirmed: true,
      })
    })
    await runTool(addTool, makeAddMemberOp(4).args, {
      callId: 'nested-2',
      caller: 'agent',
      confirmed: true,
    })
  })
  assert.deepEqual(nested, { changed: true, recorded: true, canUndo: true })
  assert.equal(workbench.document().members.length, 2)
  assert.equal(session.historyState().undoSteps, 1)
  assert.equal(session.historyState().undoLabel, '外层批量')
})

test('python-batch：一批工具只发一个 document-changed；纯荷载批 geometryChanged=false', async () => {
  const { executor, workbench, session, documentChanged } = createWorkbenchHarness()
  documentChanged.length = 0

  const added = await executor({
    ops: [makeAddMemberOp(0), makeAddMemberOp(1), makeAddMemberOp(2)],
    label: '批量新增 3 根构件',
  })
  assert.equal(added.ok, true)
  assert.equal(added.appliedCount, 3)
  assert.equal(documentChanged.length, 1, '3 次内部写入只能产生一个文档事件')
  assert.equal(
    'geometryChanged' in (documentChanged[0] ?? {}),
    false,
    '改构件时不能声称几何没变',
  )

  const ids = workbench.document().members.map((member) => member.id)
  documentChanged.length = 0
  const loaded = await executor({
    ops: ids.slice(0, 2).map((member, index) => ({
      tool: 'struct.add_load',
      args: {
        patternId: 2,
        load: { kind: 'line', member, direction: 'local-v', q: -1000 - index },
      },
    })),
    label: '批量补 2 条荷载',
  })
  assert.equal(loaded.ok, true, JSON.stringify(loaded.error))
  assert.equal(loaded.appliedCount, 2)
  assert.equal(documentChanged.length, 1, '2 次内部荷载写入只能产生一个文档事件')
  assert.equal(documentChanged[0]?.geometryChanged, false)
  assert.equal(session.historyState().undoSteps, 2, '构件批与荷载批各记一步撤销')
})

test('python-batch 校验：空 ops 引导改用 python.run_analysis，超过 200 条拒绝', async () => {
  const { executor, workbench, session } = createWorkbenchHarness()

  const emptyRes = await executor({ ops: [], label: 'empty' })
  assert.equal(emptyRes.ok, false)
  assert.equal(emptyRes.appliedCount, 0)
  assert.equal(emptyRes.recorded, false)
  assert.equal(emptyRes.canUndo, false)
  assert.equal(emptyRes.error?.code, 'invalid-input')
  assert.match(emptyRes.error?.message ?? '', /python\.run_analysis/)

  const overOps = Array.from({ length: SANDBOX_LIMITS.maxBatchOps + 1 }, (_, i) =>
    makeAddMemberOp(i),
  )
  const overRes = await executor({ ops: overOps })
  assert.equal(overRes.ok, false)
  assert.equal(overRes.error?.code, 'invalid-input')
  assert.equal(workbench.document().members.length, 0)
  assert.equal(session.historyState().undoSteps, 0)
})

test('python-batch 策略闸门：All-or-Nothing 零写入拦截全部违规操作', async () => {
  let validSideEffects = 0
  const spyValidTool = defineTool({
    name: 'struct.spy_valid_edit',
    description: 'test spy',
    impact: 'reversible',
    execution: 'server',
    parameters: {},
    execute: () => {
      validSideEffects += 1
      return { ok: true }
    },
  })
  const solveStubTool = defineTool({
    name: 'struct.run',
    description: 'solve',
    impact: 'read',
    execution: 'server',
    parameters: {},
    execute: () => ({ ok: true }),
  })
  const exportDxfStub = defineTool({
    name: 'struct.export_dxf',
    description: 'export',
    impact: 'reversible',
    execution: 'server',
    parameters: {},
    execute: () => ({ ok: true }),
  })
  const lockStub = defineTool({
    name: 'struct.lock',
    description: 'lock',
    impact: 'irreversible',
    execution: 'server',
    parameters: {},
    execute: () => ({ ok: true }),
  })
  const cadClientStub = defineTool({
    name: 'cad.create_line',
    description: 'cad client',
    impact: 'reversible',
    execution: 'client',
    parameters: {},
    execute: () => ({ ok: true }),
  })
  const pythonToolsStub = pythonSandboxTools({
    runAnalysis: async () => ({
      ok: true,
      source: 'python-sandbox',
      durationMs: 0,
      stdout: '',
      stderr: '',
    }),
    runBatchOps: async () => ({
      ok: true,
      source: 'python-sandbox',
      durationMs: 0,
      stdout: '',
      stderr: '',
      ops: [],
      appliedCount: 0,
      recorded: false,
      canUndo: false,
    }),
  })

  const { executor, workbench, session } = createWorkbenchHarness({
    extraTools: [
      spyValidTool,
      solveStubTool,
      exportDxfStub,
      lockStub,
      cadClientStub,
      ...pythonToolsStub,
    ],
  })

  // 1. op #0 合法，op #1 为 struct.export_dxf -> 整批拒绝，op #0 绝不执行！
  const mixed = await executor({
    ops: [
      makeAddMemberOp(0),
      { tool: 'struct.export_dxf', args: { path: 'out.dxf' } },
    ],
  })
  assert.equal(mixed.ok, false)
  assert.equal(mixed.appliedCount, 0)
  assert.equal(mixed.recorded, false)
  assert.equal(mixed.canUndo, false)
  assert.equal(mixed.error?.code, 'policy-rejected')
  assert.equal(mixed.rejectedOps?.length, 1)
  assert.equal(mixed.rejectedOps?.[0]?.index, 1)
  assert.equal(mixed.rejectedOps?.[0]?.tool, 'struct.export_dxf')
  assert.equal(workbench.document().members.length, 0)
  assert.equal(session.historyState().undoSteps, 0)

  // 2. 一次性检查全部危险/禁止工具并确认 spyValidTool 零执行
  const forbiddenTools = [
    'struct.run',
    'struct.export_dxf',
    'struct.save',
    'struct.lock',
    'struct.set_model_lock',
    'struct.unlock_model',
    'python.run_analysis',
    'python.run_batch_ops',
    'cad.create_line',
    'struct.undo',
    'struct.redo',
    'struct.get_member',
    'struct.unknown_nonexistent',
  ]
  const batchWithAllForbidden: PythonBatchOp[] = [
    { tool: 'struct.spy_valid_edit', args: {} },
    ...forbiddenTools.map((tool) => ({ tool, args: {} })),
  ]
  const rejected = await executor({ ops: batchWithAllForbidden })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error?.code, 'policy-rejected')
  assert.equal(rejected.rejectedOps?.length, forbiddenTools.length)
  assert.deepEqual(
    rejected.rejectedOps?.map((r) => r.tool),
    forbiddenTools,
  )
  assert.equal(validSideEffects, 0, '任何策略违规都必须在执行前拦截，合法 op 绝不能被执行')

  // 3. profile 缺失 structAnalysis 能力时，struct.add_member 也被策略拒绝
  const noStruct = createWorkbenchHarness({
    capabilities: { ...FULL_STRUCT_CAPS, structAnalysis: false },
  })
  const capRejected = await noStruct.executor({ ops: [makeAddMemberOp(0)] })
  assert.equal(capRejected.ok, false)
  assert.equal(capRejected.error?.code, 'policy-rejected')
  assert.equal(noStruct.workbench.document().members.length, 0)
})

test('python-batch 运行时守卫：模型锁定与求解进行中均拒绝且零写入', async () => {
  const { executor, session, workbench, setSolving } = createWorkbenchHarness()

  // 1. session.locked = true
  session.setLocked(true)
  const lockedRes = await executor({ ops: [makeAddMemberOp(0)] })
  assert.equal(lockedRes.ok, false)
  assert.equal(lockedRes.error?.code, 'batch-failed')
  assert.match(lockedRes.error?.message ?? '', /锁定/)
  assert.equal(workbench.document().members.length, 0)
  session.setLocked(false)

  // 2. isSolving() = true
  setSolving(true)
  const solvingRes = await executor({ ops: [makeAddMemberOp(0)] })
  assert.equal(solvingRes.ok, false)
  assert.equal(solvingRes.error?.code, 'batch-failed')
  assert.match(solvingRes.error?.message ?? '', /求解/)
  assert.equal(workbench.document().members.length, 0)
})

test('python-batch 运行时失败回滚：5 条中第 3 条失败整批回滚并保留 undo/redo 栈', async () => {
  const { executor, workbench, session } = createWorkbenchHarness()

  // 预先制造 1 步 undo + 1 步 redo（先加1根 -> 再加1根 -> undo 第2根）
  const addTool = structEditTools({
    analysis: () => workbench,
    session: () => session,
  }).find((t) => t.name === 'struct.add_member')!
  await runTool(addTool, makeAddMemberOp(100).args, {
    callId: 'pre-1',
    caller: 'agent',
    confirmed: true,
  })
  await runTool(addTool, makeAddMemberOp(101).args, {
    callId: 'pre-2',
    caller: 'agent',
    confirmed: true,
  })
  assert.equal(session.historyState().undoSteps, 2)
  assert.equal(undoRequest(workbench, session).ok, true)
  assert.equal(session.historyState().undoSteps, 1)
  assert.equal(session.historyState().redoSteps, 1)

  const beforeSnapshot = JSON.stringify(workbench.document())

  // 第 0、1 条合法，第 2 条引用不存在截面 id=9999 导致领域失败，第 3、4 条不应执行
  const ops: PythonBatchOp[] = [
    makeAddMemberOp(0),
    makeAddMemberOp(1),
    makeAddMemberOp(2, 'sec-9999'),
    makeAddMemberOp(3),
    makeAddMemberOp(4),
  ]

  const res = await executor({ ops, label: '应该回滚的批处理' })
  assert.equal(res.ok, false)
  assert.equal(res.appliedCount, 0)
  assert.equal(res.recorded, false)
  assert.equal(res.canUndo, false)
  assert.equal(res.rolledBack, true)
  assert.equal(res.error?.code, 'batch-failed')
  assert.equal(res.error?.failedAtIndex, 2)
  assert.equal(res.error?.tool, 'struct.add_member')

  // 文档精确回到事务前状态，且 undoSteps=1、redoSteps=1 完整保留
  assert.equal(JSON.stringify(workbench.document()), beforeSnapshot)
  assert.equal(session.historyState().undoSteps, 1)
  assert.equal(session.historyState().redoSteps, 1)

  // redo 依然可用
  const redone = redoRequest(workbench, session)
  assert.equal(redone.ok, true)
  assert.equal(workbench.document().members.length, 2)
})

test('端到端集成：50 根构件批量建模仅记 1 步撤销且 1 次 struct.undo 完整恢复', async () => {
  const STUB_BATCH_50_WORKER = String.raw`
'use strict';
const { parentPort } = require('node:worker_threads');
parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'exec') return;
  const ops = Array.from({ length: 50 }, (_, i) => ({
    tool: 'struct.add_member',
    args: {
      member: {
        kind: 'frame',
        name: 'M' + i,
        sectionId: 'sec-1',
        points: [[i * 2, 0, 0], [i * 2, 0, 3]],
      },
    },
  }));
  parentPort.postMessage({
    id: msg.id,
    payload: {
      ok: true,
      stdout: 'generated 50 members\n',
      stderr: '',
      result: { count: 50 },
      ops,
    },
  });
});
`
  const workbench = createWorkbench(emptyStructDocument())
  const session = new DocumentSession()
  session.noteOpened(workbench.document(), 'portal-frame')
  const initialGuid = workbench.document().guid

  const host = createHost()
  const runner = new PythonSandboxRunner({
    workerScript: STUB_BATCH_50_WORKER,
    contextProvider: createWorkbenchPythonContextProvider({
      analysis: () => workbench,
      session: () => session,
      profileId: () => 'struct',
    }),
  })

  try {
    await host.start()

    for (const tool of structEditTools({
      analysis: () => workbench,
      session: () => session,
    })) {
      host.bio.tools.register(tool)
    }

    const batchExecutor = createWorkbenchPythonBatchExecutor({
      analysis: () => workbench,
      session: () => session,
      isSolving: () => workbench.solving,
      tools: () => host.bio.tools.list(),
      capabilities: () => FULL_STRUCT_CAPS,
    })
    runner.setBatchExecutor(batchExecutor)

    for (const tool of pythonSandboxTools({
      runAnalysis: (input) => runner.runAnalysis(input),
      runBatchOps: (input) => runner.runBatchOps(input),
    })) {
      host.bio.tools.register(tool)
    }

    // 未带 confirmed: true 时网关必须 403 拒绝
    const unconfirmed = resolveToolCall(
      {
        name: 'python.run_batch_ops',
        arguments: { code: 'pass', label: '批量生成 50 根构件' },
      },
      host.bio.tools.list(),
      FULL_STRUCT_CAPS,
    )
    assert.equal(unconfirmed.ok, false)
    if (!unconfirmed.ok) {
      assert.equal(unconfirmed.status, 403)
      assert.equal(unconfirmed.code, 'tool-confirmation-required')
    }

    // 带 confirmed: true 通过网关执行 python.run_batch_ops
    const resolved = resolveToolCall(
      {
        name: 'python.run_batch_ops',
        confirmed: true,
        arguments: { code: 'pass', label: '批量生成 50 根构件' },
      },
      host.bio.tools.list(),
      FULL_STRUCT_CAPS,
    )
    assert.equal(resolved.ok, true)
    if (!resolved.ok) return

    const undoBefore = session.historyState().undoSteps
    assert.equal(undoBefore, 0)

    const outcome = await runTool(resolved.tool, resolved.args, {
      callId: 'e2e-batch-50',
      caller: 'agent',
      confirmed: resolved.confirmed,
    })
    const gatewayBody = toGatewayResponse(resolved.name, outcome)
    assert.equal(gatewayBody.ok, true)
    if (!gatewayBody.ok) return

    const batchResult = gatewayBody.result as PythonRunBatchOpsOutput
    assert.equal(batchResult.ok, true)
    assert.equal(batchResult.appliedCount, 50)
    assert.equal(batchResult.ops.length, 50)
    assert.equal(batchResult.recorded, true)
    assert.equal(batchResult.canUndo, true)

    // 50 根构件已生成，且 undoSteps 仅增加 1
    assert.equal(workbench.document().members.length, 50)
    assert.equal(session.historyState().undoSteps, undoBefore + 1)
    assert.equal(session.historyState().undoLabel, '批量生成 50 根构件')

    // 调用 1 次 struct.undo 即完整恢复初始空文档
    const resolvedUndo = resolveToolCall(
      { name: 'struct.undo', confirmed: true, arguments: {} },
      host.bio.tools.list(),
      FULL_STRUCT_CAPS,
    )
    assert.equal(resolvedUndo.ok, true)
    if (!resolvedUndo.ok) return
    const undoOutcome = await runTool(resolvedUndo.tool, resolvedUndo.args, {
      callId: 'e2e-undo-50',
      caller: 'agent',
      confirmed: resolvedUndo.confirmed,
    })
    assert.equal(undoOutcome.ok, true)
    assert.equal(workbench.document().members.length, 0)
    assert.equal(workbench.document().guid, initialGuid)
    assert.equal(session.historyState().undoSteps, 0)
    assert.equal(session.historyState().redoSteps, 1)
  } finally {
    await runner.dispose()
    await host.stop()
  }
})

test('集成：createHost + PythonSandboxPlugin + Coordinator 同时绑定/清理 contextProvider 与 batchExecutor', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'bio-demo-python-batch-plugin-'))
  const originalHome = process.env.HOME
  const originalPyodideDir = process.env.BIO_PYODIDE_DIR
  // 这个集成用例验证的是“运行时未就绪时工具仍装配、调用给出明确错误”，
  // 不能依赖机器上是否已经下载过 Pyodide。临时 HOME 让默认缓存也不存在。
  process.env.HOME = emptyDir
  delete process.env.BIO_PYODIDE_DIR
  const host = createHost()
  try {
    await host.start()
    const workbench = createWorkbench()
    const session = new DocumentSession()
    const contextProvider = createWorkbenchPythonContextProvider({
      analysis: () => workbench,
      session: () => session,
    })
    const batchExecutor = createWorkbenchPythonBatchExecutor({
      analysis: () => workbench,
      session: () => session,
      isSolving: () => false,
      tools: () => host.bio.tools.list(),
      capabilities: () => FULL_STRUCT_CAPS,
    })

    let capturedProvider: PythonContextProvider | undefined
    let capturedExecutor: PythonBatchExecutor | undefined
    const coordinator = createBuiltinPythonSandboxCoordinator({
      mount: async () => await host.use(PythonSandboxPlugin, { runtimeDir: emptyDir }),
      getService: () => {
        const svc = pluginContext(host.ctx).pythonSandbox
        if (svc === undefined) return undefined
        return {
          setContextProvider(provider) {
            capturedProvider = provider
            svc.setContextProvider(provider)
          },
          setBatchExecutor(executor) {
            capturedExecutor = executor
            svc.setBatchExecutor(executor)
          },
        }
      },
      contextProvider,
      batchExecutor,
    })

    await coordinator.reconcile(STRUCT_PROFILE as BioProfile)
    assert.equal(coordinator.hasBuiltin(), true)
    assert.equal(capturedProvider, contextProvider)
    assert.equal(capturedExecutor, batchExecutor)

    // resolveToolCall + runTool 走真实 PythonSandboxPlugin 注册的 python.run_batch_ops
    const resolved = resolveToolCall(
      {
        name: 'python.run_batch_ops',
        confirmed: true,
        arguments: { code: 'import bio\nbio.emit("struct.add_member", {})' },
      },
      host.bio.tools.list(),
      FULL_STRUCT_CAPS,
    )
    assert.equal(resolved.ok, true)
    if (!resolved.ok) return

    const outcome = await runTool(resolved.tool, resolved.args, {
      callId: 'plugin-batch-1',
      caller: 'agent',
      confirmed: resolved.confirmed,
    })
    assert.equal(outcome.ok, true)
    if (!outcome.ok) return
    const result = outcome.value as PythonRunBatchOpsOutput
    assert.equal(result.ok, false)
    assert.equal(result.error?.code, 'runtime-unavailable')

    // 切到空环境或 dispose 时必须同时清除 contextProvider 与 batchExecutor
    await coordinator.reconcile(undefined)
    assert.equal(coordinator.hasBuiltin(), false)
    assert.equal(capturedProvider, undefined)
    assert.equal(capturedExecutor, undefined)
  } finally {
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
    if (originalPyodideDir === undefined) delete process.env.BIO_PYODIDE_DIR
    else process.env.BIO_PYODIDE_DIR = originalPyodideDir
    await host.stop()
    rmSync(emptyDir, { recursive: true, force: true })
  }
})

test('python-batch 并发互斥：并发调用严格串行执行，不破坏 #batchDepth 与撤销栈且失败不污染后续批次', async () => {
  const events: string[] = []
  let activeExecutions = 0
  let maxConcurrent = 0

  const workbench = createWorkbench(emptyStructDocument())
  const session = new DocumentSession()
  const addMemberTool = structEditTools({
    analysis: () => workbench,
    session: () => session,
  }).find((t) => t.name === 'struct.add_member')!

  const asyncAddTool = defineTool({
    name: 'struct.async_add_member',
    description: 'async test add member',
    impact: 'reversible',
    execution: 'server',
    parameters: addMemberTool.parameters,
    execute: async (args, ctx) => {
      const tag = String((args['member'] as { readonly name?: unknown } | undefined)?.name ?? 'item')
      activeExecutions += 1
      maxConcurrent = Math.max(maxConcurrent, activeExecutions)
      events.push(`start:${tag}`)
      try {
        await new Promise((resolve) => setTimeout(resolve, 20))
        return await addMemberTool.execute(args, ctx)
      } finally {
        events.push(`end:${tag}`)
        activeExecutions -= 1
      }
    },
  })

  const executor = createWorkbenchPythonBatchExecutor({
    analysis: () => workbench,
    session: () => session,
    isSolving: () => false,
    tools: () => [addMemberTool, asyncAddTool],
    capabilities: () => FULL_STRUCT_CAPS,
  })

  const opA: PythonBatchOp = {
    tool: 'struct.async_add_member',
    args: makeAddMemberOp(0).args,
  }
  const opB: PythonBatchOp = {
    tool: 'struct.async_add_member',
    args: makeAddMemberOp(1).args,
  }
  const opBad: PythonBatchOp = {
    tool: 'struct.async_add_member',
    args: makeAddMemberOp(2, 'sec-9999').args,
  }

  // 同时发起：失败批次（先入队，第 2 步失败回滚）与两个成功批次
  const [resFail, resA, resB] = await Promise.all([
    executor({
      ops: [opA, opBad],
      label: 'fail-first',
    }),
    executor({
      ops: [opA],
      label: 'batch-a',
    }),
    executor({
      ops: [opB],
      label: 'batch-b',
    }),
  ])

  assert.equal(maxConcurrent, 1, '并发调用必须通过互斥队列严格串行执行')
  assert.equal(resFail.ok, false)
  assert.equal(resFail.rolledBack, true)
  assert.equal(resA.ok, true)
  assert.equal(resA.recorded, true)
  assert.equal(resB.ok, true)
  assert.equal(resB.recorded, true)

  // 严格串行事件序：fail-first 两条完结后才开始 batch-a，再开始 batch-b
  assert.deepEqual(events, [
    'start:M0',
    'end:M0',
    'start:M2',
    'end:M2',
    'start:M0',
    'end:M0',
    'start:M1',
    'end:M1',
  ])

  // 最终只有 batch-a 与 batch-b 的 2 根构件与 2 步撤销记录，且 #batchDepth 已复位（常规记账仍正常）
  assert.equal(workbench.document().members.length, 2)
  assert.equal(session.historyState().undoSteps, 2)
  assert.equal(session.historyState().undoLabel, 'batch-b')
  session.captureEdit(workbench.document(), '后续常规编辑')
  assert.equal(session.historyState().undoSteps, 3)
})

test('python-batch 幂等空改批处理：ops > 0 但无语义变更时不压入重复撤销步且保留 redo 栈', async () => {
  const { executor, workbench, session } = createWorkbenchHarness()
  const addTool = structEditTools({
    analysis: () => workbench,
    session: () => session,
  }).find((t) => t.name === 'struct.add_member')!

  // 先建 2 根并撤 1 步，制造 undoSteps=1、redoSteps=1
  await runTool(addTool, makeAddMemberOp(0).args, {
    callId: 'idem-1',
    caller: 'agent',
    confirmed: true,
  })
  await runTool(addTool, makeAddMemberOp(1).args, {
    callId: 'idem-2',
    caller: 'agent',
    confirmed: true,
  })
  assert.equal(undoRequest(workbench, session).ok, true)
  assert.equal(session.historyState().undoSteps, 1)
  assert.equal(session.historyState().redoSteps, 1)
  const existingId = workbench.document().members[0]!.id
  const existingName = workbench.document().members[0]!.name

  // 用与当前完全一致的 name 更新：ops.length=1 但语义文档无变化
  const res = await executor({
    ops: [
      {
        tool: 'struct.update_member',
        args: { id: existingId, member: { name: existingName } },
      },
    ],
    label: '幂等更新',
  })

  assert.equal(res.ok, true)
  assert.equal(res.appliedCount, 1)
  assert.equal(res.recorded, false)
  assert.equal(res.canUndo, true)
  assert.equal(session.historyState().undoSteps, 1, '幂等批处理绝不能压入多余撤销步')
  assert.equal(session.historyState().redoSteps, 1, '幂等批处理绝不能清空 redo 栈')
})

test('python-batch 失败回滚保留已有静力求解结果（preserveResults: true）', async () => {
  const solvers = new StructSolverRegistryImpl()
  solvers.register({
    solverId: 'fake-static',
    solverVersion: '1.0.0',
    supportedTypes: ['frame3d'],
    solve: async () => ({
      cases: {
        恒载: {
          kind: 'static',
          result: { displacements: new Float64Array([0, 0, -0.025]) },
        },
      },
      combinations: {},
      statuses: {},
      problems: {},
      provenance: {
        solverId: 'fake-static',
        solverVersion: '1.0.0',
        inputHash: 'fake-hash',
        elementTypes: ['frame3d'],
        timestamp: new Date(0).toISOString(),
      },
    }),
  })

  const workbench = new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
  const portalDoc = buildWorkspace('portal-frame').document
  workbench.open(portalDoc, { mode: 'strict' })

  const runBefore = await workbench.run()
  assert.ok(runBefore !== undefined)
  assert.equal(workbench.stale, false)
  assert.ok(workbench.result() !== undefined)

  const session = new DocumentSession()
  session.noteOpened(workbench.document(), 'portal-frame')
  const tools = structEditTools({
    analysis: () => workbench,
    session: () => session,
  })
  const executor = createWorkbenchPythonBatchExecutor({
    analysis: () => workbench,
    session: () => session,
    isSolving: () => workbench.solving,
    tools: () => tools,
    capabilities: () => FULL_STRUCT_CAPS,
  })

  const sectionId = portalDoc.frameSections[0]!.id
  const failed = await executor({
    ops: [
      {
        tool: 'struct.add_member',
        args: {
          member: {
            kind: 'frame',
            name: 'TempMember',
            sectionId,
            points: [
              [10, 0, 0],
              [10, 0, 3],
            ],
          },
        },
      },
      makeAddMemberOp(99, 'sec-99999'),
    ],
    label: '失败应保留旧结果',
  })

  assert.equal(failed.ok, false)
  assert.equal(failed.rolledBack, true)
  assert.equal(workbench.document().members.length, portalDoc.members.length)
  assert.equal(workbench.stale, false, '回滚后文档回到求解时快照，结果不应过期')
  assert.equal(workbench.result()?.inputHash, runBefore.inputHash, '回滚必须保留原有静态求解结果')
})

test('python-batch 畸形 op 形状直传 executor 与网关 arguments.confirmed 伪造均被拒绝', async () => {
  const { executor, tools, workbench, session } = createWorkbenchHarness()

  // 1. 直接向 executor 传入畸形 op（非对象 / 空 tool / 非对象 args）
  const nonObjectOp = await executor({
    ops: ['not-an-object' as unknown as PythonBatchOp],
  })
  assert.equal(nonObjectOp.ok, false)
  assert.equal(nonObjectOp.error?.code, 'invalid-input')
  assert.equal(nonObjectOp.error?.failedAtIndex, 0)

  const emptyToolOp = await executor({
    ops: [{ tool: '   ', args: {} }],
  })
  assert.equal(emptyToolOp.ok, false)
  assert.equal(emptyToolOp.error?.code, 'invalid-input')
  assert.equal(emptyToolOp.error?.failedAtIndex, 0)

  const arrayArgsOp = await executor({
    ops: [{ tool: 'struct.add_member', args: [] as unknown as Record<string, unknown> }],
  })
  assert.equal(arrayArgsOp.ok, false)
  assert.equal(arrayArgsOp.error?.code, 'invalid-input')
  assert.equal(arrayArgsOp.error?.failedAtIndex, 0)
  assert.equal(workbench.document().members.length, 0)
  assert.equal(session.historyState().undoSteps, 0)

  // 2. resolveToolCall：confirmed 写在 arguments 内而未放在请求体顶层 -> 403 tool-confirmation-required
  const batchTool = pythonSandboxTools({
    runAnalysis: async () => ({
      ok: true,
      source: 'python-sandbox',
      durationMs: 0,
      stdout: '',
      stderr: '',
    }),
    runBatchOps: async () => ({
      ok: true,
      source: 'python-sandbox',
      durationMs: 0,
      stdout: '',
      stderr: '',
      ops: [],
      appliedCount: 0,
      recorded: false,
      canUndo: false,
    }),
  })
  const spoofed = resolveToolCall(
    {
      name: 'python.run_batch_ops',
      arguments: { code: 'pass', confirmed: true },
    },
    [...tools, ...batchTool],
    FULL_STRUCT_CAPS,
  )
  assert.equal(spoofed.ok, false)
  if (!spoofed.ok) {
    assert.equal(spoofed.status, 403)
    assert.equal(spoofed.code, 'tool-confirmation-required')
  }
})
