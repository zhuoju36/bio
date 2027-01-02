/**
 * 当前服务商模型目录的进程内缓存。
 *
 * 对齐 DSH 的“共享目录”：设置页、对话里的模型选择器、写入校验都读同一份
 * `GET /models` 结果，同一时刻只发一次请求；设置 / 服务商变化后显式失效。
 * 失败结果不缓存，这样用户点“重试”时能重新请求，而不是一直看到旧错误。
 */
import type { AiModelOption, AiVerifyResult } from '@building-in-one/bio-plugin-ai'

import { aiVerifyResponse } from './ai-verify.ts'
import type { AiVerifyResponse, AiVerifyService } from './ai-verify.ts'

/** 目录读取所需的服务面。 */
export interface AiCatalogSource extends AiVerifyService {
  readonly provider: string
  readonly providerLabel: string
  readonly model: string
}

/** 一份可渲染、可校验的目录快照。 */
export interface AiCatalogView {
  readonly provider: string
  readonly providerLabel: string
  readonly defaultModel: string
  readonly latencyMs: number
  readonly models: readonly AiModelOption[]
}

export type AiCatalogResult =
  | { readonly ok: true; readonly catalog: AiCatalogView }
  | { readonly ok: false; readonly status: number; readonly error: string }

interface CatalogEntry {
  generation: number
  /** 同一 generation 内的请求代次；refresh 后旧请求不能回写缓存。 */
  sequence: number
  value: AiCatalogView | null
  inflight: Promise<AiCatalogResult> | null
}

const EMPTY_CATALOG_ERROR = '模型目录读取失败'

function modelsOf(result: AiVerifyResult): AiModelOption[] {
  if (Array.isArray(result.modelOptions)) return [...result.modelOptions]
  if (!Array.isArray(result.models)) return []
  return result.models.map((id) => ({ id }))
}

/**
 * 建一个缓存。缓存按 `ai` 服务实例隔离（profile 切换后是新实例），全局
 * `invalidate()` 用于设置更新这类同一个实例内部配置变化的场景。
 */
export function createAiCatalogCache() {
  let generation = 0
  const entries = new WeakMap<object, CatalogEntry>()

  const entryOf = (ai: object): CatalogEntry => {
    let entry = entries.get(ai)
    if (entry === undefined) {
      entry = { generation: -1, sequence: 0, value: null, inflight: null }
      entries.set(ai, entry)
    }
    return entry
  }

  const load = (
    ai: AiCatalogSource,
    options: { readonly refresh?: boolean } = {},
  ): Promise<AiCatalogResult> => {
    const entry = entryOf(ai)
    if (options.refresh === true || entry.generation !== generation) {
      entry.generation = generation
      entry.sequence += 1
      entry.value = null
      entry.inflight = null
    }
    if (entry.value !== null) return Promise.resolve({ ok: true, catalog: entry.value })
    if (entry.inflight !== null) return entry.inflight

    const loadedGeneration = entry.generation
    const loadedSequence = entry.sequence
    let operation: Promise<AiCatalogResult>
    operation = (async (): Promise<AiCatalogResult> => {
      let response: AiVerifyResponse
      try {
        response = await aiVerifyResponse(ai)
      } catch (error) {
        return {
          ok: false,
          status: 502,
          error: error instanceof Error ? error.message : String(error),
        }
      }
      if (response.body.ok !== true) {
        return {
          ok: false,
          status: response.status === 400 ? 400 : 502,
          error: response.body.error ?? EMPTY_CATALOG_ERROR,
        }
      }
      const catalog: AiCatalogView = {
        provider: ai.provider,
        providerLabel: ai.providerLabel,
        defaultModel: ai.model,
        latencyMs: response.body.latencyMs,
        models: modelsOf(response.body),
      }
      // 失效或刷新发生在请求途中：旧结果可以返回给这次调用，但不能写回缓存。
      if (
        entry.generation === loadedGeneration &&
        entry.sequence === loadedSequence &&
        loadedGeneration === generation
      ) {
        entry.value = catalog
      }
      return { ok: true, catalog }
    })().finally(() => {
      if (entry.inflight === operation) entry.inflight = null
    })
    entry.inflight = operation
    return operation
  }

  const invalidate = (): void => {
    generation += 1
  }

  return { load, invalidate }
}

export type AiCatalogCache = ReturnType<typeof createAiCatalogCache>
