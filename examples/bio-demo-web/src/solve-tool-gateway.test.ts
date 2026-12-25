/**
 * `/api/tools/call` 的求解工具分支（B-12① 审计修订）。
 *
 * 覆盖审计要求：默认 403、开关后成功、409、连接关闭取消、结果落盘、
 * solverId 拒绝、非法参数不启动后端。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'

import type { ToolDescriptor } from '@building-in-one/bio-core'
import { structTools } from '@building-in-one/bio-plugin-struct-tools'
import type { AnalysisRun, StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { buildWorkspace } from './model.ts'
import type { ProfileCapabilities } from './profile-switch.ts'
import { prepareSolveRequest } from './solve.ts'
import type { SolveBackendJob } from './solve-backend.ts'
import { solveToolAnalysisView } from './solve-tool-backend.ts'
import {
  cancelSolveJobOnResponseClose,
  handleAgentSolveToolCall,
} from './solve-tool-gateway.ts'
import { fakeAnalysisService, sampleRun } from './struct-wiring-test-helpers.ts'
import { resolveToolCall } from './tool-gateway.ts'

const CAPS: ProfileCapabilities = {
  cad: false,
  cad3d: false,
  struct: true,
  structAnalysis: true,
  ai: true,
  viewport3d: true,
  normCn: true,
}

function documentOf(): ReturnType<typeof buildWorkspace>['document'] {
  return buildWorkspace('portal-frame').document
}

function jobOf(promise: Promise<AnalysisRun>, cancels: string[] = []): SolveBackendJob {
  return {
    solveId: 'tool-solve-1',
    promise,
    cancel: async (reason?: string) => {
      cancels.push(reason ?? '')
      return true
    },
    active: false,
  }
}

function structRunTool(service: StructAnalysisService): ToolDescriptor {
  const tool = structTools({ analysis: service }).find((candidate) => candidate.name === 'struct.run')
  assert.ok(tool !== undefined)
  return tool
}

test('默认（不开 BIO_ALLOW_AGENT_SOLVE）struct.run 仍是 403 tool-solve-user-only', () => {
  const service = fakeAnalysisService({ document: () => documentOf() })
  const tool = structRunTool(service)
  const resolved = resolveToolCall({ name: 'struct.run', arguments: {} }, [tool], CAPS)
  assert.equal(resolved.ok, false)
  if (!resolved.ok) {
    assert.equal(resolved.status, 403)
    assert.equal(resolved.code, 'tool-solve-user-only')
  }
})

test('开关打开：成功推进后端、adopt/落盘、onJob/onRun，工具结果带 complete/runSummary', async () => {
  const document = documentOf()
  const summary = {
    totalCases: 2,
    solvedCases: 2,
    failedCases: 0,
    notRunCases: 0,
    skippedCombinations: 0,
    complete: true,
  }
  const run = sampleRun({ complete: true, runSummary: summary })
  const adoptedRun: AnalysisRun = { ...run, elapsedMs: 99 }
  const service = fakeAnalysisService({
    document: () => document,
    adoptRun: () => adoptedRun,
    stale: false,
  })
  const tool = structRunTool(service)
  const prepared = prepareSolveRequest(service, { document })
  const persisted: AnalysisRun[] = []
  const jobs: SolveBackendJob[] = []
  const observedRuns: AnalysisRun[] = []

  const result = await handleAgentSolveToolCall({
    allowAgentSolve: true,
    name: 'struct.run',
    args: {},
    parameters: tool.parameters,
    service,
    isSolving: () => false,
    prepare: () => prepared,
    start: () => jobOf(Promise.resolve(run)),
    persist: async (value) => {
      persisted.push(value)
    },
    onJob: (job) => jobs.push(job),
    onRun: (value) => observedRuns.push(value),
    solveToolDescriptor: (value, svc) =>
      structTools({ analysis: solveToolAnalysisView(svc, value) }).find(
        (candidate) => candidate.name === 'struct.run',
      ),
    callId: 'tool-ok',
  })

  assert.equal(result.handled, true)
  assert.equal(result.status, 200)
  const body = result.body as {
    readonly ok: true
    readonly name: string
    readonly result: { readonly complete?: unknown; readonly runSummary?: unknown; readonly solverId?: unknown }
  }
  assert.equal(body.ok, true)
  assert.equal(body.name, 'struct.run')
  assert.equal(body.result.solverId, 'stub-solver')
  assert.equal(body.result.complete, true, 'struct.run 输出带 complete')
  assert.deepEqual(body.result.runSummary, summary, 'struct.run 输出带 runSummary')
  assert.deepEqual(persisted, [adoptedRun], '落盘的是 adoptRun 合并后的结果')
  assert.equal(jobs.length, 1, 'onJob 触发（HTTP 层据此挂关闭取消）')
  assert.deepEqual(observedRuns, [run], 'onRun 拿到本批次 run 用于记录求解口径')
})

test('求解进行中：分支在启动后端前返回 409 solve-in-progress', async () => {
  const service = fakeAnalysisService({ document: () => documentOf() })
  const tool = structRunTool(service)
  let started = 0
  const result = await handleAgentSolveToolCall({
    allowAgentSolve: true,
    name: 'struct.run',
    args: {},
    parameters: tool.parameters,
    service,
    isSolving: () => true,
    prepare: () => {
      throw new Error('不应 prepare')
    },
    start: () => {
      started += 1
      return jobOf(Promise.resolve(sampleRun()))
    },
    persist: async () => {},
    solveToolDescriptor: () => tool,
    callId: 'tool-409',
  })
  assert.equal(result.handled, true)
  assert.equal(result.status, 409)
  const body = result.body as { readonly error?: { readonly code?: unknown } }
  assert.equal(body.error?.code, 'solve-in-progress')
  assert.equal(started, 0, '409 时不能启动后端')
})

test('solverId 显式拒绝；非法参数交给正常 runTool 校验、不启动后端', async () => {
  const service = fakeAnalysisService({ document: () => documentOf() })
  const tool = structRunTool(service)
  let started = 0
  const common = {
    allowAgentSolve: true,
    name: 'struct.run',
    parameters: tool.parameters,
    service,
    isSolving: () => false,
    prepare: () => {
      throw new Error('不应 prepare')
    },
    start: () => {
      started += 1
      return jobOf(Promise.resolve(sampleRun()))
    },
    persist: async () => {},
    solveToolDescriptor: () => tool,
    callId: 'tool-args',
  }

  const solverId = await handleAgentSolveToolCall({ ...common, args: { solverId: 'femrs' } })
  assert.equal(solverId.handled, true)
  assert.equal(solverId.status, 200)
  const solverBody = solverId.body as {
    readonly ok?: unknown
    readonly error?: { readonly message?: unknown }
  }
  assert.equal(solverBody.ok, false)
  assert.match(String(solverBody.error?.message), /不支持 solverId/)
  assert.equal(started, 0, 'solverId 拒绝时不启动后端')

  // caseName 类型不对：validateArgs 失败 → handled:false（交给 runTool 报参数错误）。
  const invalid = await handleAgentSolveToolCall({
    ...common,
    args: { caseName: 123 },
  })
  assert.equal(invalid.handled, false)
  assert.equal(started, 0, '非法参数不启动后端')
})

test('连接关闭取消：writableEnded=false 时触发 job.cancel；已完成响应不取消', async () => {
  const cancels: string[] = []
  const job = jobOf(Promise.resolve(sampleRun()), cancels)
  let listener: (() => void) | undefined
  const response = {
    writableEnded: false,
    on(_event: 'close', handler: () => void) {
      listener = handler
      return this
    },
  }
  cancelSolveJobOnResponseClose(response, job, '客户端断开：取消')
  assert.ok(listener !== undefined)
  listener()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(cancels, ['客户端断开：取消'])

  const cancelsEnded: string[] = []
  const endedJob = jobOf(Promise.resolve(sampleRun()), cancelsEnded)
  let endedListener: (() => void) | undefined
  const endedResponse = {
    writableEnded: true,
    on(_event: 'close', handler: () => void) {
      endedListener = handler
      return this
    },
  }
  cancelSolveJobOnResponseClose(endedResponse, endedJob, '不应取消')
  endedListener?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(cancelsEnded, [], '响应已经结束时关闭事件不取消已完成的求解')
})

test('solveToolDescriptor 支持异步按需加载；server.ts 不得静态导入 devDependencies 里的可选插件', async () => {
  const document = documentOf()
  const run = sampleRun({ complete: true })
  const service = fakeAnalysisService({
    document: () => document,
    adoptRun: () => run,
    stale: false,
  })
  const tool = structRunTool(service)
  const prepared = prepareSolveRequest(service, { document })

  const result = await handleAgentSolveToolCall({
    allowAgentSolve: true,
    name: 'struct.run',
    args: {},
    parameters: tool.parameters,
    service,
    isSolving: () => false,
    prepare: () => prepared,
    start: () => jobOf(Promise.resolve(run)),
    persist: async () => {},
    solveToolDescriptor: async (value, svc) =>
      structTools({ analysis: solveToolAnalysisView(svc, value) }).find(
        (candidate) => candidate.name === 'struct.run',
      ),
    callId: 'tool-async',
  })
  assert.equal(result.handled, true)
  assert.equal(result.status, 200)
  const body = result.body as { readonly ok: boolean; readonly name: string }
  assert.equal(body.ok, true)
  assert.equal(body.name, 'struct.run')

  // 回归护栏：桌面端打包（pnpm deploy --prod）与独立 npm 安装不会带 devDependencies，
  // server.ts 任何非 `import type` 的静态包导入都必须声明在 dependencies 里。
  const pkgRoot = resolve(import.meta.dirname, '..')
  const pkgJson = JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const deps = new Set(Object.keys(pkgJson.dependencies ?? {}))
  const devDeps = new Set(Object.keys(pkgJson.devDependencies ?? {}))
  const serverSource = readFileSync(resolve(pkgRoot, 'server.ts'), 'utf8')
  const violations: string[] = []
  const importPattern = /(?:^|\n)import\s+(?!type\b)[\s\S]*?\bfrom\s+['"]([^'"]+)['"]/g
  for (const match of serverSource.matchAll(importPattern)) {
    const spec = match[1]!
    if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) continue
    const parts = spec.split('/')
    const pkgName = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
    if (!deps.has(pkgName)) {
      const lineNo = serverSource.slice(0, match.index ?? 0).split('\n').length
      violations.push(
        `server.ts:${lineNo} 静态导入 ${spec}（不在 dependencies，devDependencies=${devDeps.has(pkgName)}）`,
      )
    }
  }
  assert.deepEqual(violations, [], `server.ts 存在会破坏桌面端/独立 npm 安装的静态导入：\n${violations.join('\n')}`)
})
