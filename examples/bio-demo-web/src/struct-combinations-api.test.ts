/**
 * 组合生成 / 补算 REST 判定的契约测试（B-10 / B-03）。
 *
 * 这类端点没有单独的 server 集成测试，HTTP 层只是把这里的 `{status, body}`
 * 写出去；因此请求校验、错误码与 dryRun 语义必须在这里钉住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  CaseResult,
  CombinationGeneratorSpec,
  EnvelopeCaseResult,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisRun,
  CombinationGenerationResult,
  StructAnalysisService,
} from '@building-in-one/bio-plugin-struct-workbench'

import {
  combinationGenerateRequest,
  combinationGeneratorsRequest,
  combinationRecomputeRequest,
  combinationResultRequest,
} from './struct-combinations-api.ts'

const GENERATOR_ID = 'gb50068-auto'

const GENERATOR: CombinationGeneratorSpec = {
  id: GENERATOR_ID,
  label: 'GB 50068 自动组合',
  code: 'GB 50068-2018',
  codeVersion: '2018',
  generate: () => ({ combinations: [], notes: [], problems: [] }),
}

function generateService(
  result: CombinationGenerationResult,
  received: { generatorId?: string; dryRun?: boolean } = {},
): Pick<StructAnalysisService, 'generateCombinations' | 'combinationGenerators'> {
  return {
    combinationGenerators: () => [GENERATOR],
    generateCombinations: (generatorId, options) => {
      received.generatorId = generatorId
      received.dryRun = options?.dryRun === true
      return result
    },
  }
}

function errorOf(body: unknown): {
  readonly code: string
  readonly message: string
  readonly field?: string
} {
  const record = body as { readonly error?: Record<string, unknown> } | undefined
  const error = record?.error
  assert.ok(error !== undefined, `响应体应有 error：${JSON.stringify(body)}`)
  return {
    code: String(error['code']),
    message: String(error['message']),
    ...(typeof error['field'] === 'string' ? { field: error['field'] } : {}),
  }
}

function sampleRun(summary: AnalysisRun['runSummary']): AnalysisRun {
  return {
    solverId: 'fake',
    inputHash: 'hash-1',
    dofs: 3,
    derivedFingerprint: 'default/v1',
    result: {
      cases: {},
      combinations: {},
      statuses: {},
      problems: {},
      provenance: {
        solverId: 'fake',
        solverVersion: '1.0.0',
        inputHash: 'hash-1',
        elementTypes: ['frame3d'],
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    },
    elapsedMs: 1,
    ranAt: '2026-01-01T00:00:01.000Z',
    ...(summary === undefined ? {} : { complete: summary.complete, runSummary: summary }),
  }
}

test('generators：列出已登记生成器（前端生成入口据此选 id）', () => {
  const result = combinationGeneratorsRequest({
    combinationGenerators: () => [GENERATOR],
  })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, {
    ok: true,
    generators: [
      {
        id: GENERATOR_ID,
        label: 'GB 50068 自动组合',
        code: 'GB 50068-2018',
        codeVersion: '2018',
      },
    ],
  })
})

test('generate：缺 generatorId / dryRun 非布尔 → 400 invalid-request', () => {
  const service = generateService({ added: [], skipped: [], notes: [] })
  const missing = combinationGenerateRequest(service, {})
  assert.equal(missing.status, 400)
  assert.deepEqual(errorOf(missing.body), {
    code: 'invalid-request',
    message: errorOf(missing.body).message,
    field: 'generatorId',
  })
  const badDryRun = combinationGenerateRequest(service, {
    generatorId: GENERATOR_ID,
    dryRun: 'true',
  })
  assert.equal(badDryRun.status, 400)
  assert.equal(errorOf(badDryRun.body).field, 'dryRun')
})

test('generate：未知生成器 → 404 并列出可用 id', () => {
  const service = generateService({ added: [], skipped: [], notes: [] })
  const result = combinationGenerateRequest(service, { generatorId: 'nope' })
  assert.equal(result.status, 404)
  const error = errorOf(result.body)
  assert.equal(error.code, 'combination-generator-not-found')
  assert.equal(error.field, 'generatorId')
  assert.match(error.message, new RegExp(GENERATOR_ID))
})

test('generate：dryRun 透传到工作台，响应带 dryRun 标记；apply 时不带', () => {
  const received: { generatorId?: string; dryRun?: boolean } = {}
  const service = generateService(
    { added: ['基本组合'], skipped: [{ name: '标准组合', reason: '重名' }], notes: ['预览'] },
    received,
  )
  const preview = combinationGenerateRequest(service, {
    generatorId: GENERATOR_ID,
    dryRun: true,
  })
  assert.equal(preview.status, 200)
  assert.equal(received.generatorId, GENERATOR_ID)
  assert.equal(received.dryRun, true)
  assert.deepEqual(preview.body, {
    ok: true,
    generatorId: GENERATOR_ID,
    dryRun: true,
    added: ['基本组合'],
    skipped: [{ name: '标准组合', reason: '重名' }],
    notes: ['预览'],
  })

  const applied = combinationGenerateRequest(service, { generatorId: GENERATOR_ID })
  assert.equal(applied.status, 200)
  assert.equal(received.dryRun, false)
  assert.equal((applied.body as { readonly dryRun?: unknown }).dryRun, false)
})

test('generate：生成器抛错（problems / 契约错误）→ 422 combination-generation-failed', () => {
  const service: Pick<StructAnalysisService, 'generateCombinations' | 'combinationGenerators'> = {
    combinationGenerators: () => [GENERATOR],
    generateCombinations: () => {
      throw new Error('生成器无法生成组合：缺少恒载样式')
    },
  }
  const result = combinationGenerateRequest(service, { generatorId: GENERATOR_ID })
  assert.equal(result.status, 422)
  const error = errorOf(result.body)
  assert.equal(error.code, 'combination-generation-failed')
  assert.match(error.message, /缺少恒载样式/)
})

test('recompute：成功返回 added/skipped/changed/runSummary，并交出需落盘的结果', () => {
  const summary = {
    totalCases: 2,
    solvedCases: 2,
    failedCases: 0,
    notRunCases: 0,
    skippedCombinations: 0,
    complete: true,
  }
  const run = sampleRun(summary)
  const result = combinationRecomputeRequest({
    recomputeCombinations: () => ({
      run,
      added: ['基本组合'],
      skipped: [],
      changed: true,
    }),
  })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, {
    ok: true,
    added: ['基本组合'],
    skipped: [],
    changed: true,
    runSummary: summary,
  })
  assert.equal(result.persistRun, run, '结果有变化时必须把 run 交给调用方落盘')
})

test('recompute：没有结果 / 结果过期 → 409 result-unavailable；能力缺失 → 503', () => {
  const failed = combinationRecomputeRequest({
    recomputeCombinations: () => {
      throw new Error('结果已过期：请先重新 run()')
    },
  })
  assert.equal(failed.status, 409)
  assert.equal(errorOf(failed.body).code, 'result-unavailable')
  assert.match(errorOf(failed.body).message, /结果已过期/)

  // 断言说明：模拟旧实现（无 recomputeCombinations）在运行时的形状；类型上该方法是可选的。
  const missing = combinationRecomputeRequest({} as unknown as Pick<StructAnalysisService, 'recomputeCombinations'>)
  assert.equal(missing.status, 503)
  assert.equal(errorOf(missing.body).code, 'capability-missing')
})

const CASE_RESULT: CaseResult = {
  displacements: Float64Array.from([0.001, 0.002]),
  reactions: Float64Array.from([-10, 20]),
}

test('result：按需合成单条组合，返回 inputHash 与序列化结果（不涉及持久化结果）', () => {
  const run = sampleRun(undefined)
  const calls: string[] = []
  const result = combinationResultRequest(
    {
      result: () => run,
      combinationResult: (name) => {
        calls.push(name)
        return name === '包络'
          ? {
              kind: 'envelope',
              min: CASE_RESULT,
              max: CASE_RESULT,
              governing: CASE_RESULT,
              sources: [
                { name: '恒载', factor: 1, kind: 'static' },
                { name: '反应谱', factor: 1, kind: 'response-spectrum' },
              ],
              omissions: [],
            } satisfies EnvelopeCaseResult
          : CASE_RESULT
      },
    },
    { name: '基本组合' },
  )
  assert.deepEqual(calls, ['基本组合'])
  assert.equal(result.status, 200)
  assert.equal(result.persistRun, undefined, '按需组合不得写回持久化结果')
  assert.deepEqual(result.body, {
    ok: true,
    name: '基本组合',
    inputHash: run.inputHash,
    result: {
      displacements: [0.001, 0.002],
      reactions: [-10, 20],
    },
  })
  const expectedCase = { displacements: [0.001, 0.002], reactions: [-10, 20] }

  const envelope = combinationResultRequest(
    {
      result: () => run,
      combinationResult: () => ({
        kind: 'envelope',
        min: CASE_RESULT,
        max: CASE_RESULT,
        governing: CASE_RESULT,
        sources: [
          { name: '恒载', factor: 1, kind: 'static' },
          { name: '反应谱', factor: 1, kind: 'response-spectrum' },
        ],
        omissions: [],
      }),
    },
    { name: '包络' },
  )
  assert.equal(envelope.status, 200)
  const body = envelope.body as {
    readonly result: { readonly kind?: unknown; readonly min?: unknown; readonly max?: unknown }
  }
  assert.equal(body.result.kind, 'envelope')
  assert.deepEqual(body.result.min, expectedCase)
  assert.ok(body.result.max !== undefined)
})

test('result：fields 规范化后透传；响应只包含服务返回的字段', () => {
  const run = sampleRun(undefined)
  const calls: { readonly name: string; readonly fields?: readonly string[] }[] = []
  const result = combinationResultRequest(
    {
      result: () => run,
      combinationResult: (name, fields) => {
        calls.push({ name, ...(fields === undefined ? {} : { fields }) })
        return {
          displacements: Float64Array.from([1]),
          reactions: Float64Array.from([2]),
        }
      },
    },
    { name: '基本组合', fields: ['reactions', 'reactions', 'displacements'] },
  )
  assert.equal(result.status, 200)
  assert.deepEqual(calls, [{ name: '基本组合', fields: ['reactions', 'displacements'] }])
  assert.deepEqual((result.body as { readonly result?: unknown }).result, {
    displacements: [1],
    reactions: [2],
  })
})

test('result：非法 fields 是 400 invalid-request，不调用工作台', () => {
  const run = sampleRun(undefined)
  let calls = 0
  const service = {
    result: () => run,
    combinationResult: () => {
      calls += 1
      return CASE_RESULT
    },
  }
  for (const fields of [null, [], ['displacements', 'nope'], ['displacements', 3], 'displacements']) {
    const result = combinationResultRequest(service, { name: '基本组合', fields })
    assert.equal(result.status, 400, JSON.stringify(fields))
    const error = errorOf(result.body)
    assert.equal(error.code, 'invalid-request')
    assert.equal(error.field, 'fields')
  }
  assert.equal(calls, 0, '字段选择非法时不应该进入组合合成')
})

test('result：参数错误 400；能力缺失 503；过期 409；组合无法合成 422', () => {
  const service = {
    result: () => undefined,
    combinationResult: () => CASE_RESULT,
  }
  assert.equal(combinationResultRequest({} as never, { name: '基本组合' }).status, 503)
  assert.equal(combinationResultRequest(service, null).status, 400)
  assert.equal(combinationResultRequest(service, { name: '  ' }).status, 400)
  assert.equal(combinationResultRequest(service, { name: 3 }).status, 400)

  const expired = combinationResultRequest(
    {
      result: () => undefined,
      combinationResult: () => {
        throw new Error('结果已过期（当前文档派生出的 inputHash 与它不一致），不能按需计算组合：请先重新 run()。')
      },
    },
    { name: '基本组合' },
  )
  assert.equal(expired.status, 409)
  assert.equal(errorOf(expired.body).code, 'combination-result-failed')

  const missing = combinationResultRequest(
    {
      result: () => undefined,
      combinationResult: () => {
        throw new Error('荷载组合 "基本组合" 不存在。当前模型的组合：（空）。')
      },
    },
    { name: '基本组合' },
  )
  assert.equal(missing.status, 422)
  assert.match(errorOf(missing.body).message, /不存在/)
})
