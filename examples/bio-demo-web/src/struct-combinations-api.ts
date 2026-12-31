/**
 * 自动组合生成 / 组合补算的 REST 判定（B-10 / B-03）。
 *
 * HTTP 层只做请求体解析与响应帧；"生成器存不存在、参数对不对、错误码是什么"
 * 在这里判定，便于用 Node 测试钉住（不启动服务）。
 *
 * 端点：
 *  - `POST /api/struct/combinations/generate` `{ generatorId, dryRun? }`
 *    → 200 `{ ok, generatorId, dryRun, added, skipped, notes }`；
 *  - `POST /api/struct/combinations/result` `{ name, fields? }`
 *    → 200 `{ ok, name, inputHash?, result }`；按需合成单条组合，不写回缓存；
 *    `fields` 省略 = 全部字段，给定时只计算并返回这些字段；
 *  - `POST /api/struct/combinations/recompute` `{}`
 *    → 200 `{ ok, added, skipped, changed, runSummary }`。
 */

import {
  isEnvelopeCaseResult,
  normalizeCombinationResultFields,
  type CombinationResultField,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisRun,
  CombinationGenerationResult,
  CombinationRecomputeResult,
  StructAnalysisService,
  RunSummary,
} from '@building-in-one/bio-plugin-struct-workbench'

import { serializeCaseResult, serializeEnvelopeCaseResult } from './serialized-result.ts'

/** 一次端点判定的结果（HTTP 状态 + 响应体，可选携带需落盘的结果）。 */
export interface CombinationEndpointResult {
  readonly status: number
  readonly body: unknown
  /** 结果缓存有变化时需要调用方落盘（当前只有补算组合会给出）。 */
  readonly persistRun?: AnalysisRun
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '未知错误'
  }
}

function errorBody(code: string, message: string, field?: string): unknown {
  return {
    error: {
      code,
      message,
      ...(field === undefined ? {} : { field }),
    },
  }
}

/**
 * 解析 `POST /api/struct/combinations/generate`。
 *
 * `dryRun` 缺省 false；只接受布尔值（`"true"` 字符串不猜）。
 * 生成器 id 未登记时返回 404 + 可用列表——比让它跑到 workbench 里再抛一个
 * 无码错误更可操作。
 */
export function combinationGenerateRequest(
  service: Pick<StructAnalysisService, 'generateCombinations' | 'combinationGenerators'>,
  payload: unknown,
): CombinationEndpointResult {
  if (!isRecord(payload)) {
    return {
      status: 400,
      body: errorBody('invalid-request', '请求体必须是 JSON 对象：{"generatorId":"gb50068-auto","dryRun":true}。', 'body'),
    }
  }
  const generatorId = payload['generatorId']
  if (typeof generatorId !== 'string' || generatorId.trim() === '') {
    return {
      status: 400,
      body: errorBody(
        'invalid-request',
        '缺少 generatorId：需要 {"generatorId":"gb50068-auto"}；可用生成器列表见 GET /api/struct/combinations/generators。',
        'generatorId',
      ),
    }
  }
  const dryRun = payload['dryRun']
  if (dryRun !== undefined && typeof dryRun !== 'boolean') {
    return {
      status: 400,
      body: errorBody('invalid-request', `dryRun 必须是布尔值，实际 ${JSON.stringify(dryRun)}。`, 'dryRun'),
    }
  }
  const available = service.combinationGenerators().map((spec) => spec.id)
  if (!available.includes(generatorId)) {
    return {
      status: 404,
      body: errorBody(
        'combination-generator-not-found',
        `没有 id 为 ${JSON.stringify(generatorId)} 的组合生成器；当前 profile 已登记：` +
          `${available.length === 0 ? '（无，请装配规范插件，如 bio-plugin-norm-cn）' : available.join('、')}。`,
        'generatorId',
      ),
    }
  }
  let generated: CombinationGenerationResult
  try {
    generated = service.generateCombinations(generatorId, { dryRun: dryRun === true })
  } catch (error) {
    return {
      status: 422,
      body: errorBody('combination-generation-failed', messageOf(error)),
    }
  }
  return {
    status: 200,
    body: {
      ok: true,
      generatorId,
      dryRun: dryRun === true,
      added: generated.added,
      skipped: generated.skipped,
      notes: generated.notes,
    },
  }
}


/**
 * `GET /api/struct/combinations/generators`：当前 profile 已登记的生成器清单。
 *
 * 只读，不需要锁定/求解守卫；前端「生成组合」入口据此列出可选生成器，
 * 而不是写死 `gb50068-auto`。
 */
export function combinationGeneratorsRequest(
  service: Pick<StructAnalysisService, 'combinationGenerators'>,
): CombinationEndpointResult {
  try {
    const generators = service.combinationGenerators().map((spec) => ({
      id: spec.id,
      label: spec.label,
      code: spec.code,
      codeVersion: spec.codeVersion,
    }))
    return { status: 200, body: { ok: true, generators } }
  } catch (error) {
    return {
      status: 500,
      body: errorBody('combination-generators-failed', messageOf(error)),
    }
  }
}

/** 组合补算结果 → 响应体（也供测试直接断言）。 */
export function combinationRecomputeBody(result: CombinationRecomputeResult): {
  readonly added: readonly string[]
  readonly skipped: CombinationRecomputeResult['skipped']
  readonly changed: boolean
  readonly runSummary?: RunSummary
} {
  return {
    added: result.added,
    skipped: result.skipped,
    changed: result.changed,
    ...(result.run.runSummary === undefined ? {} : { runSummary: result.run.runSummary }),
  }
}

/**
 * `POST /api/struct/combinations/recompute`。
 *
 * 服务端 `adoptRun` 已在每次局部求解后自动补算；本端点供脚本 / UI 显式重算
 * （例如老结果没有组合、或想确认状态）。没有结果 / 结果过期是**状态问题**
 * 而不是请求格式错误，用 409 + 可操作说明。
 */
export function combinationRecomputeRequest(
  service: Pick<StructAnalysisService, 'recomputeCombinations'>,
): CombinationEndpointResult {
  if (typeof service.recomputeCombinations !== 'function') {
    return {
      status: 503,
      body: errorBody(
        'capability-missing',
        '当前结构工作台没有组合补算能力（recomputeCombinations 不存在）；请升级工作台插件。',
      ),
    }
  }
  let result: CombinationRecomputeResult
  try {
    result = service.recomputeCombinations()
  } catch (error) {
    return {
      status: 409,
      body: errorBody('result-unavailable', messageOf(error)),
    }
  }
  return {
    status: 200,
    body: { ok: true, ...combinationRecomputeBody(result) },
    ...(result.changed ? { persistRun: result.run } : {}),
  }
}

/**
 * `POST /api/struct/combinations/result` `{ name, fields? }`。
 *
 * 查看内力 / 变形时的单条组合：只合成请求的这一条，不写回主结果、不落盘、
 * 不发事件。与 `recompute`（显式全量补算并交给调用方落盘）是两条不同语义。
 * `fields` 省略时保持旧的完整响应；给定时只计算并序列化这些字段。非法字段
 * 选择是请求格式问题（400），不交给工作台后误报成组合合成失败。
 * 结果过期 / 尚未求解是状态问题（409），组合不存在或无法合成是请求问题（422）。
 */
export function combinationResultRequest(
  service: Pick<StructAnalysisService, 'combinationResult' | 'result'>,
  payload: unknown,
): CombinationEndpointResult {
  if (typeof service.combinationResult !== 'function') {
    return {
      status: 503,
      body: errorBody(
        'capability-missing',
        '当前结构工作台没有按需计算组合的能力（combinationResult 不存在）；请升级工作台插件。',
        'name',
      ),
    }
  }
  if (!isRecord(payload)) {
    return {
      status: 400,
      body: errorBody('invalid-request', '请求体必须是 JSON 对象：{"name":"基本组合"}。', 'body'),
    }
  }
  const name = payload['name']
  if (typeof name !== 'string' || name.trim() === '') {
    return {
      status: 400,
      body: errorBody('invalid-request', '缺少组合名：需要 {"name":"基本组合"}。', 'name'),
    }
  }
  let fields: readonly CombinationResultField[] | undefined
  if (payload['fields'] !== undefined) {
    try {
      fields = normalizeCombinationResultFields(payload['fields'])
    } catch (error) {
      return {
        status: 400,
        body: errorBody('invalid-request', messageOf(error), 'fields'),
      }
    }
  }
  try {
    const result = service.combinationResult(name, fields)
    const serialized = isEnvelopeCaseResult(result)
      ? serializeEnvelopeCaseResult(result)
      : serializeCaseResult(result)
    const inputHash = service.result()?.inputHash
    return {
      status: 200,
      body: {
        ok: true,
        name,
        ...(typeof inputHash === 'string' ? { inputHash } : {}),
        result: serialized,
      },
    }
  } catch (error) {
    const message = messageOf(error)
    return {
      status: /过期|还没有成功求解/.test(message) ? 409 : 422,
      body: errorBody('combination-result-failed', message),
    }
  }
}
