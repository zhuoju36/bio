/**
 * 工作台只读 Python 上下文快照提供器、内置沙箱生命周期协调器与状态端点测试（M1）。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runTool } from '@building-in-one/bio-core'
import type { BioProfile } from '@building-in-one/bio-core'
import PythonSandboxPlugin, {
  PythonSandboxRunner,
  pythonSandboxTools,
} from '@building-in-one/bio-plugin-python-sandbox'
import type { PyodideRuntimeStatus, PythonContextProvider } from '@building-in-one/bio-plugin-python-sandbox'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'
import { createHost, pluginContext } from '@building-in-one/bio-sdk'
import type { ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { buildWorkspace } from './model.ts'
import { STRUCT_PROFILE } from './profiles.ts'
import {
  createBuiltinPythonSandboxCoordinator,
  createWorkbenchPythonContextProvider,
  DEFAULT_PYTHON_UNITS,
  hasPluginInProfile,
  MAX_PYTHON_SELECTION_BYTES,
  PYTHON_SANDBOX_PLUGIN_ID,
  pythonSandboxClearCacheResponse,
  pythonSandboxStatusResponse,
  runWithPythonSelection,
} from './python-context.ts'
import type { PythonContextAnalysisService } from './python-context.ts'
import { resolveToolCall, toGatewayResponse } from './tool-gateway.ts'
import type { ProfileCapabilities } from './profile-switch.ts'

const STUB_ECHO_WORKER_SCRIPT = String.raw`
'use strict';
const { parentPort } = require('node:worker_threads');
parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'exec') return;
  const ctx = JSON.parse(msg.contextJson || '{}');
  parentPort.postMessage({
    id: msg.id,
    payload: {
      ok: true,
      stdout: 'echo\n',
      stderr: '',
      result: {
        units: ctx.units,
        selection: ctx.selection,
        hasSummary: Boolean(ctx.summary),
      },
    },
  });
});
`

function createSampleRun(): AnalysisRun {
  return {
    solverId: 'femrs',
    inputHash: 'hash-abc',
    dofs: 12,
    derivedFingerprint: 'default/v31',
    elapsedMs: 18,
    ranAt: '2026-12-02T12:00:00.000Z',
    result: {
      statuses: { DEAD: 'finished' },
      problems: {},
      cases: {
        DEAD: {
          kind: 'static',
          result: {
            displacements: new Float64Array([0, 0, -0.012, 0, 0.001, 0]),
            reactions: new Float64Array([0, 0, 45.5, 0, 0, 0]),
          },
        },
      },
      combinations: {},
      provenance: {
        solverId: 'femrs',
        solverVersion: '0.1.0',
        inputHash: 'hash-abc',
        elementTypes: ['frame3d'],
        timestamp: '2026-12-02T12:00:00.000Z',
      },
    },
  }
}

test('DEFAULT_PYTHON_UNITS：与 ProjectDocument / femrs SI 基准单位一致', () => {
  assert.deepEqual(DEFAULT_PYTHON_UNITS, {
    length: 'm',
    force: 'N',
    stress: 'Pa',
    mass: 'kg',
    angle: 'rad',
  })
})

test('python-context：缺失服务或未打开文档时优雅降级为 null / hasDocument:false，不抛异常', async () => {
  const missingProvider = createWorkbenchPythonContextProvider({
    analysis: () => undefined,
  })
  const missingSnap = await missingProvider(['summary', 'document', 'results', 'selection'])
  assert.deepEqual(missingSnap.units, DEFAULT_PYTHON_UNITS)
  assert.deepEqual(missingSnap.summary, {
    hasDocument: false,
    locked: false,
    hasResults: false,
    stale: false,
  })
  assert.equal(missingSnap.document, null)
  assert.equal(missingSnap.results, null)
  assert.equal(missingSnap.selection, null)

  const closedService: PythonContextAnalysisService = {
    document() {
      throw new Error('尚未打开任何文档')
    },
    result() {
      return undefined
    },
    stale: false,
    analysisBlocked: () => false,
  }
  const closedProvider = createWorkbenchPythonContextProvider({
    analysis: () => closedService,
    profileId: () => 'struct',
    session: () => ({
      active: { workspaceId: 'portal-frame', origin: 'fixture' },
      locked: true,
    }),
  })
  const closedSnap = await closedProvider(['summary', 'document', 'results', 'selection'])
  assert.deepEqual(closedSnap.summary, {
    hasDocument: false,
    profileId: 'struct',
    workspaceId: 'portal-frame',
    origin: 'fixture',
    locked: true,
    hasResults: false,
    stale: false,
  })
  assert.equal(closedSnap.document, null)
  assert.equal(closedSnap.results, null)
  assert.equal(closedSnap.selection, null)
})

test('python-context：严格按请求的 scopes 过滤，只计算并包含所需字段', async () => {
  const fixture = buildWorkspace('portal-frame')
  let documentCalls = 0
  let resultCalls = 0
  let selectionCalls = 0

  const service: PythonContextAnalysisService = {
    document() {
      documentCalls += 1
      return fixture.document
    },
    result() {
      resultCalls += 1
      return createSampleRun()
    },
    stale: false,
    analysisBlocked: () => false,
  }

  const provider = createWorkbenchPythonContextProvider({
    analysis: () => service,
    selection: () => {
      selectionCalls += 1
      return { members: [1, 2] }
    },
  })

  // 仅请求 selection：绝不触碰 document() / result()
  const selOnly = await provider(['selection'])
  assert.equal(documentCalls, 0)
  assert.equal(resultCalls, 0)
  assert.equal(selectionCalls, 1)
  assert.deepEqual(Object.keys(selOnly).sort(), ['selection', 'units'])
  assert.deepEqual(selOnly.selection, { members: [1, 2] })
  assert.deepEqual(selOnly.units, DEFAULT_PYTHON_UNITS)

  // 仅请求 summary：只返回 summary + units
  const summaryOnly = await provider(['summary'])
  assert.equal(documentCalls, 1)
  assert.equal(resultCalls, 1)
  assert.equal(selectionCalls, 1)
  assert.deepEqual(Object.keys(summaryOnly).sort(), ['summary', 'units'])
  const summary = summaryOnly.summary as Record<string, unknown>
  assert.equal(summary['hasDocument'], true)
  assert.equal(summary['guid'], fixture.document.guid)
  assert.equal(summary['hasResults'], true)
  const counts = summary['counts'] as Record<string, number>
  assert.equal(counts['members'], fixture.document.members.length)
  assert.equal(counts['loadCases'], fixture.document.loadCases.length)

  // 请求 empty scopes：只返回 units
  const empty = await provider([])
  assert.deepEqual(Object.keys(empty), ['units'])
  assert.deepEqual(empty.units, DEFAULT_PYTHON_UNITS)
})

test('python-context：results 优先使用按需物化组合的临时结果', async () => {
  const doc = buildWorkspace('portal-frame').document
  const base = createSampleRun()
  const combined: AnalysisRun = {
    ...base,
    result: {
      ...base.result,
      combinations: {
        COMBO: {
          displacements: new Float64Array([1, 2, 3]),
          reactions: new Float64Array([4, 5, 6]),
        },
      },
    },
  }
  let plainCalls = 0
  let combinedCalls = 0
  const provider = createWorkbenchPythonContextProvider({
    analysis: () => ({
      document: () => doc,
      result: () => {
        plainCalls += 1
        return base
      },
      resultWithCombinations: () => {
        combinedCalls += 1
        return combined
      },
      stale: false,
      analysisBlocked: () => false,
    }),
  })

  const snap = await provider(['results'])
  const results = snap.results as {
    readonly result: {
      readonly cases: Record<string, unknown>
      readonly combinations: Record<string, unknown>
    }
  }
  assert.equal(combinedCalls, 1)
  assert.equal(plainCalls, 0, 'results 不应退回只含工况的主结果')
  assert.deepEqual(Object.keys(results.result.combinations), ['COMBO'])
  assert.deepEqual(
    results.result.combinations['COMBO'],
    { displacements: [1, 2, 3], reactions: [4, 5, 6] },
  )
})

test('python-context：打开文档与有效/过期结果的序列化及深拷贝隔离', async () => {
  const doc = structuredClone(buildWorkspace('portal-frame').document)
  const run = createSampleRun()
  const liveSelection = { members: [1], tags: ['column'] }
  let staleFlag = false
  let blockedFlag = false

  const provider = createWorkbenchPythonContextProvider({
    analysis: () => ({
      document: () => doc,
      result: () => run,
      stale: staleFlag,
      analysisBlocked: () => blockedFlag,
    }),
    selection: () => liveSelection,
  })

  const snap = await provider(['document', 'results', 'selection', 'summary'])
  assert.ok(snap.document !== null && typeof snap.document === 'object')
  assert.ok(snap.results !== null && typeof snap.results === 'object')

  // TypedArray 必须转成普通 JSON 数组，不能变成 {"0": ...}
  const results = snap.results as {
    readonly result: { readonly cases: Record<string, { displacements?: unknown }> }
  }
  assert.ok(Array.isArray(results.result.cases['DEAD']?.displacements))
  assert.equal(
    (results.result.cases['DEAD']?.displacements as number[])[2],
    -0.012,
  )

  // 篡改快照任意层级都不得污染宿主活对象或默认单位表
  const snapDoc = snap.document as ProjectDocument & { members: unknown[] }
  const originalCount = doc.members.length
  snapDoc.members.length = 0
  assert.equal(doc.members.length, originalCount)

  const snapSel = snap.selection as { members: number[]; tags: string[] }
  snapSel.members.push(999)
  snapSel.tags.push('mutated')
  assert.deepEqual(liveSelection, { members: [1], tags: ['column'] })

  ;(snap.units as Record<string, string>)['length'] = 'mm'
  assert.equal(DEFAULT_PYTHON_UNITS['length'], 'm')

  // stale=true 时绝不泄露旧结果
  staleFlag = true
  const staleSnap = await provider(['results', 'summary'])
  assert.equal(staleSnap.results, null)
  assert.equal((staleSnap.summary as Record<string, unknown>)['stale'], true)
  assert.equal((staleSnap.summary as Record<string, unknown>)['hasResults'], false)

  // analysisBlocked=true 时也绝不返回结果
  staleFlag = false
  blockedFlag = true
  const blockedSnap = await provider(['results'])
  assert.equal(blockedSnap.results, null)
})

test('python-context：analysisBlocked / stale 抛错时必须 fail-closed（绝不放行旧结果）', async () => {
  const doc = buildWorkspace('portal-frame').document
  const run = createSampleRun()

  const throwingBlockedService: PythonContextAnalysisService = {
    document: () => doc,
    result: () => run,
    stale: false,
    analysisBlocked() {
      throw new Error('analysisBlocked probe failed')
    },
  }
  const blockedSnap = await createWorkbenchPythonContextProvider({
    analysis: () => throwingBlockedService,
  })(['results', 'summary'])
  assert.equal(blockedSnap.results, null)
  assert.equal((blockedSnap.summary as Record<string, unknown>)['analysisBlocked'], true)
  assert.equal((blockedSnap.summary as Record<string, unknown>)['hasResults'], false)

  const throwingStaleService: PythonContextAnalysisService = {
    document: () => doc,
    result: () => run,
    get stale(): boolean {
      throw new Error('stale getter failed')
    },
    analysisBlocked: () => false,
  }
  const staleSnap = await createWorkbenchPythonContextProvider({
    analysis: () => throwingStaleService,
  })(['results', 'summary'])
  assert.equal(staleSnap.results, null)
  assert.equal((staleSnap.summary as Record<string, unknown>)['stale'], true)
  assert.equal((staleSnap.summary as Record<string, unknown>)['hasResults'], false)
})

test('python-context：summary 单个子字段读取异常时不丢弃整体合法摘要', async () => {
  const baseDoc = buildWorkspace('portal-frame').document
  const weirdDoc = {
    ...baseDoc,
    get loadCases(): never {
      throw new Error('corrupt loadCases getter')
    },
  } as unknown as ProjectDocumentV8

  const snap = await createWorkbenchPythonContextProvider({
    analysis: () => ({ document: () => weirdDoc }),
  })(['summary'])
  const summary = snap.summary as Record<string, unknown>
  assert.equal(summary['hasDocument'], true)
  assert.equal(summary['guid'], baseDoc.guid)
  assert.deepEqual(summary['loadCaseNames'], [])
  assert.equal((summary['counts'] as Record<string, number>)['members'], baseDoc.members.length)
})

test('python-context：文档带对象形式 units 时覆盖默认单位且保留隔离', async () => {
  const customDoc = {
    ...buildWorkspace('portal-frame').document,
    units: { length: 'mm', force: 'kN' },
  } as unknown as ProjectDocumentV8

  const provider = createWorkbenchPythonContextProvider({
    analysis: () => ({
      document: () => customDoc,
    }),
  })
  const snap = await provider(['summary'])
  assert.deepEqual(snap.units, {
    length: 'mm',
    force: 'kN',
    stress: 'Pa',
    mass: 'kg',
    angle: 'rad',
  })
})

test('python-context：runWithPythonSelection 守卫超大/非 JSON 载荷与显式 null 覆盖', async () => {
  const provider = createWorkbenchPythonContextProvider({
    analysis: () => undefined,
    selection: () => ({ members: [1] }),
  })

  // 默认读取 deps.selection
  const base = await provider(['selection'])
  assert.deepEqual(base.selection, { members: [1] })

  // 显式 null 覆盖 deps.selection
  const nullOverride = await runWithPythonSelection(null, () => provider(['selection']))
  assert.equal(nullOverride.selection, null)

  // BigInt 与循环引用安全降级为 null，不抛异常
  const bigIntSnap = await runWithPythonSelection({ id: BigInt(42) }, () => provider(['selection']))
  assert.equal(bigIntSnap.selection, null)

  const cyclic: Record<string, unknown> = { a: 1 }
  cyclic['self'] = cyclic
  const cyclicSnap = await runWithPythonSelection(cyclic, () => provider(['selection']))
  assert.equal(cyclicSnap.selection, null)

  // NaN / Infinity 经 JSON 清洗后为 null
  const nanSnap = await runWithPythonSelection(
    { x: Number.NaN, y: Number.POSITIVE_INFINITY },
    () => provider(['selection']),
  )
  assert.deepEqual(nanSnap.selection, { x: null, y: null })

  // 超大 selection（> 256 KB）截断并返回明确提示，防止撑爆 Worker
  const oversizedSnap = await runWithPythonSelection(
    { blob: 'X'.repeat(MAX_PYTHON_SELECTION_BYTES + 1024) },
    () => provider(['selection']),
  )
  assert.deepEqual(oversizedSnap.selection, {
    truncated: true,
    reason: 'selection-too-large',
  })

  // 并发两个不同瞬态选中，互不串扰
  const [resA, resB] = await Promise.all([
    runWithPythonSelection({ members: [10] }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
      return provider(['selection'])
    }),
    runWithPythonSelection({ members: [20], joints: [5] }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return provider(['selection'])
    }),
  ])
  assert.deepEqual(resA.selection, { members: [10] })
  assert.deepEqual(resB.selection, { members: [20], joints: [5] })

  // 异常退出后瞬态选中也必须自动清理
  await assert.rejects(
    runWithPythonSelection({ members: [99] }, async () => {
      throw new Error('tool boom')
    }),
    /tool boom/,
  )
  const after = await provider(['selection'])
  assert.deepEqual(after.selection, { members: [1] })
})

test('pythonSandboxStatusResponse：ai 缺失返回 503 capability-missing，服务缺失返回 503，可用返回 200', () => {
  const noAi = pythonSandboxStatusResponse(undefined, { aiEnabled: false, profileId: 'no-ai' })
  assert.equal(noAi.status, 503)
  if ('error' in noAi.body) {
    assert.equal(noAi.body.error.code, 'capability-missing')
    assert.match(noAi.body.error.message, /no-ai/)
  } else {
    assert.fail('expected 503 capability-missing body')
  }

  const unavailable = pythonSandboxStatusResponse(undefined, { aiEnabled: true })
  assert.equal(unavailable.status, 503)
  if ('error' in unavailable.body) {
    assert.equal(unavailable.body.error.code, 'python-sandbox-unavailable')
  } else {
    assert.fail('expected 503 error body')
  }

  const throwing = pythonSandboxStatusResponse({
    getRuntimeStatus() {
      throw new Error('broken runtime')
    },
  })
  assert.equal(throwing.status, 503)

  const sampleStatus: PyodideRuntimeStatus = {
    ready: false,
    version: '0.27.5',
    source: 'missing',
    runtimeDir: '/tmp/pyodide',
    missingFiles: ['pyodide.mjs'],
    totalBytes: 0,
    numpyAvailable: false,
    actionableHint: 'hint',
  }
  const ok = pythonSandboxStatusResponse(
    {
      getRuntimeStatus: () => sampleStatus,
    },
    { aiEnabled: true },
  )
  assert.equal(ok.status, 200)
  if ('ok' in ok.body) {
    assert.equal(ok.body.ok, true)
    assert.deepEqual(ok.body.status, sampleStatus)
  } else {
    assert.fail('expected 200 status body')
  }
})

test('createBuiltinPythonSandboxCoordinator：启动、动态安装前置卸载、卸载补装与失败回滚恢复', async () => {
  const events: string[] = []
  let builtinCount = 0
  let externalCount = 0
  let builtinProvider: PythonContextProvider | undefined
  let externalProvider: PythonContextProvider | undefined

  const profileWithoutExternal: BioProfile = STRUCT_PROFILE
  const profileWithExternal: BioProfile = {
    ...STRUCT_PROFILE,
    layers: [
      ...STRUCT_PROFILE.layers,
      {
        layerId: 'user-plugins',
        manifests: [
          {
            id: PYTHON_SANDBOX_PLUGIN_ID,
            entry: '/tmp/ext-python/index.js',
            trustLevel: 'community',
          },
        ],
      },
    ],
  }

  assert.equal(hasPluginInProfile(profileWithoutExternal), false)
  assert.equal(hasPluginInProfile(profileWithExternal), true)

  const contextProvider = createWorkbenchPythonContextProvider({ analysis: () => undefined })
  const coordinator = createBuiltinPythonSandboxCoordinator({
    mount: async () => {
      builtinCount += 1
      events.push(`mount-builtin#${builtinCount}`)
      return {
        async dispose() {
          events.push('dispose-builtin')
          builtinProvider = undefined
          builtinCount -= 1
        },
      }
    },
    getService: () => {
      if (externalCount > 0) {
        return {
          setContextProvider(provider) {
            externalProvider = provider
            events.push(`bind-external:${provider ? 'set' : 'clear'}`)
          },
        }
      }
      if (builtinCount > 0) {
        return {
          setContextProvider(provider) {
            builtinProvider = provider
            events.push(`bind-builtin:${provider ? 'set' : 'clear'}`)
          },
        }
      }
      return undefined
    },
    contextProvider,
  })

  // 1. 启动时无外部插件 → 挂载内置并绑定上下文
  await coordinator.reconcile(profileWithoutExternal)
  assert.equal(coordinator.hasBuiltin(), true)
  assert.equal(builtinCount, 1)
  assert.equal(builtinProvider, contextProvider)

  // 2. 动态安装外部同 id 插件 → prepareForTarget 必须在外部 apply 前先卸载内置，避免重名冲突
  await coordinator.prepareForTarget(profileWithExternal)
  assert.equal(coordinator.hasBuiltin(), false)
  assert.equal(builtinCount, 0)
  externalCount = 1
  await coordinator.reconcile(profileWithExternal)
  assert.equal(coordinator.hasBuiltin(), false)
  assert.equal(externalProvider, contextProvider)

  // 3. 动态卸载外部插件 → reconcile 重新挂载内置并绑定上下文
  await coordinator.prepareForTarget(profileWithoutExternal)
  externalCount = 0
  externalProvider = undefined
  await coordinator.reconcile(profileWithoutExternal)
  assert.equal(coordinator.hasBuiltin(), true)
  assert.equal(builtinCount, 1)
  assert.equal(builtinProvider, contextProvider)

  // 4. 安装失败回滚回 profileWithoutExternal → prepare 先拆掉内置，回滚后 reconcile 自动恢复内置
  await coordinator.prepareForTarget(profileWithExternal)
  assert.equal(coordinator.hasBuiltin(), false)
  await coordinator.reconcile(profileWithoutExternal)
  assert.equal(coordinator.hasBuiltin(), true)
  assert.equal(builtinCount, 1)
  assert.equal(builtinProvider, contextProvider)

  // 5. 环境不可用（activeProfile === undefined）→ 清理上下文并卸载内置
  await coordinator.reconcile(undefined)
  assert.equal(coordinator.hasBuiltin(), false)
  assert.equal(builtinCount, 0)
  assert.equal(events.includes('dispose-builtin'), true)
})

test('集成：Host + PythonSandboxPlugin 生命周期及 Worker stub 跨 await 透传瞬态 selection', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'bio-demo-python-wiring-'))
  const originalHome = process.env.HOME
  const originalPyodideDir = process.env.BIO_PYODIDE_DIR
  // 让“运行时未就绪”的断言不受本机已有 Pyodide 缓存影响。
  process.env.HOME = emptyDir
  delete process.env.BIO_PYODIDE_DIR
  const host = createHost()
  try {
    await host.start()
    const fiber = await host.use(PythonSandboxPlugin, { runtimeDir: emptyDir })

    const service = pluginContext(host.ctx).pythonSandbox
    assert.ok(service !== undefined, 'pluginContext(host.ctx).pythonSandbox 应就绪')
    const baseProvider = createWorkbenchPythonContextProvider({
      analysis: () => undefined,
    })
    service.setContextProvider(baseProvider)

    const statusResp = pythonSandboxStatusResponse(service, { aiEnabled: true })
    assert.equal(statusResp.status, 200)

    const caps: ProfileCapabilities = {
      cad: false,
      cad3d: false,
      struct: true,
      structAnalysis: true,
      ai: true,
      viewport3d: true,
      normCn: false,
    }
    const payload = {
      name: 'python.run_analysis',
      arguments: { code: 'RESULT = 1 + 1', context: ['summary', 'selection'] },
      selection: { members: [3, 4] },
    }
    const resolved = resolveToolCall(payload, host.bio.tools.list(), caps)
    assert.equal(resolved.ok, true)
    if (!resolved.ok) return

    const outcome = await runWithPythonSelection(payload.selection, () =>
      runTool(resolved.tool, resolved.args, {
        callId: 'test-python-1',
        caller: 'agent',
        confirmed: resolved.confirmed,
      }),
    )
    const gatewayBody = toGatewayResponse(resolved.name, outcome)
    assert.equal(gatewayBody.ok, true)
    const result = (gatewayBody as { result: { ok: boolean; error?: { code: string } } }).result
    assert.equal(result.ok, false)
    assert.equal(result.error?.code, 'runtime-unavailable')

    await fiber.dispose()
    assert.equal(host.bio.tools.get('python.run_analysis'), undefined)
  } finally {
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
    if (originalPyodideDir === undefined) delete process.env.BIO_PYODIDE_DIR
    else process.env.BIO_PYODIDE_DIR = originalPyodideDir
    await host.stop()
    rmSync(emptyDir, { recursive: true, force: true })
  }

  // 再用可执行的 Worker stub 实测 runTool → runner.runAnalysis → await contextProvider → 瞬态 selection 到达 Worker
  const runner = new PythonSandboxRunner({
    workerScript: STUB_ECHO_WORKER_SCRIPT,
    contextProvider: createWorkbenchPythonContextProvider({
      analysis: () => undefined,
      selection: () => ({ members: [1] }),
    }),
  })
  try {
    const [tool] = pythonSandboxTools({
      runAnalysis: (input) => runner.runAnalysis(input),
    })
    assert.ok(tool !== undefined)
    const outcome = await runWithPythonSelection({ members: [88, 99], note: 'transient' }, () =>
      runTool(
        tool,
        { code: 'print(1)', context: ['summary', 'selection'] },
        { callId: 'stub-1', caller: 'agent', confirmed: false },
      ),
    )
    assert.equal(outcome.ok, true)
    if (!outcome.ok) return
    const value = outcome.value as {
      ok: boolean
      result: { units: Record<string, string>; selection: unknown; hasSummary: boolean }
    }
    assert.equal(value.ok, true)
    assert.deepEqual(value.result.units, DEFAULT_PYTHON_UNITS)
    assert.deepEqual(value.result.selection, { members: [88, 99], note: 'transient' })
    assert.equal(value.result.hasSummary, true)
  } finally {
    await runner.dispose()
  }
})

test('pythonSandboxClearCacheResponse：安全清理默认缓存目录，ai 禁用返回 503', async () => {
  const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  const noAi = pythonSandboxClearCacheResponse(undefined, { aiEnabled: false, profileId: 'no-ai' })
  assert.equal(noAi.status, 503)

  const dir = mkdtempSync(join(tmpdir(), 'bio-pyodide-clear-'))
  writeFileSync(join(dir, 'pyodide.mjs'), 'stub', 'utf8')

  let ready = true
  const fakeService = {
    getRuntimeStatus: (): PyodideRuntimeStatus => ({
      ready,
      version: '0.27.5',
      source: ready ? 'cache' : 'missing',
      runtimeDir: dir,
      missingFiles: ready ? [] : ['pyodide.mjs'],
      totalBytes: ready ? 4 : 0,
      numpyAvailable: false,
    }),
  }

  try {
    const first = pythonSandboxClearCacheResponse(
      {
        getRuntimeStatus: () => {
          ready = existsSync(dir)
          return fakeService.getRuntimeStatus()
        },
      },
      { aiEnabled: true, cacheDirOverride: dir },
    )
    assert.equal(first.status, 200)
    if (first.status === 200) {
      assert.equal(first.body.removed, true)
      assert.equal(first.body.status.ready, false)
    }
    assert.equal(existsSync(dir), false)

    // 再次清理已空目录应返回 removed: false 且不抛错
    const second = pythonSandboxClearCacheResponse(fakeService, {
      aiEnabled: true,
      cacheDirOverride: dir,
    })
    assert.equal(second.status, 200)
    if (second.status === 200) {
      assert.equal(second.body.removed, false)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
