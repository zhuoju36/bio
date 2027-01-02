/**
 * 当前服务商模型目录的进程内缓存。
 *
 * 对齐 DSH 的“共享目录”：设置页、对话里的模型选择器、写入校验都读同一份
 * `GET /models` 结果，同一时刻只发一次请求；设置 / 服务商变化后显式失效。
 * 失败结果不缓存，这样用户点“重试”时能重新请求，而不是一直看到旧错误。
 */
import { PROVIDER_PRESETS } from '@building-in-one/bio-plugin-ai'
import type { AiModelOption, AiProvider, AiVerifyResult } from '@building-in-one/bio-plugin-ai'

import { aiVerifyResponse } from './ai-verify.ts'
import type { AiVerifyResponse, AiVerifyService } from './ai-verify.ts'

/** 目录读取所需的服务面。 */
export interface AiCatalogSource extends AiVerifyService {
  readonly provider: AiProvider
  readonly providerLabel: string
  readonly model: string
}

/** 一份可渲染、可校验的目录快照。 */
export interface AiCatalogView {
  readonly provider: AiProvider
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
 * 远端目录只负责列出当前账号可用的模型 id；内置清单补齐名称、上下文窗口与
 * 思考强度等元数据。远端已有的字段优先，避免覆盖服务实时下发的档位。
 */
function mergeWithBuiltin(
  remote: readonly AiModelOption[],
  builtin: readonly AiModelOption[],
): AiModelOption[] {
  const presetById = new Map(builtin.map((model) => [model.id, model]))
  return remote.map((model) => {
    const preset = presetById.get(model.id)
    if (preset === undefined) return model
    const name = model.name ?? preset.name
    const contextWindow = model.contextWindow ?? preset.contextWindow
    const maxOutputTokens = model.maxOutputTokens ?? preset.maxOutputTokens
    const reasoningEfforts = model.reasoningEfforts ?? preset.reasoningEfforts
    const defaultReasoningEffort =
      model.defaultReasoningEffort ?? preset.defaultReasoningEffort
    const supportsReasoning = model.supportsReasoning ?? preset.supportsReasoning
    return {
      id: model.id,
      ...(name === undefined ? {} : { name }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
      ...(defaultReasoningEffort === undefined ? {} : { defaultReasoningEffort }),
      ...(supportsReasoning === undefined ? {} : { supportsReasoning }),
    }
  })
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
    // 接口地址本身不合法时，绝不静默回退到内置清单，也不缓存。
    if (ai.baseUrlError !== undefined && ai.baseUrlError !== '') {
      return aiVerifyResponse(ai).then((response) => ({
        ok: false,
        status: response.status === 400 ? 400 : 502,
        error: response.body.error ?? EMPTY_CATALOG_ERROR,
      }))
    }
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
    const builtin = PROVIDER_PRESETS[ai.provider].models
    const remember = (catalog: AiCatalogView): AiCatalogResult => {
      // 失效或刷新发生在请求途中：旧结果可以返回给这次调用，但不能写回缓存。
      if (
        entry.generation === loadedGeneration &&
        entry.sequence === loadedSequence &&
        loadedGeneration === generation
      ) {
        entry.value = catalog
      }
      return { ok: true, catalog }
    }
    // 远端 /models 临时失败或未填密钥时的内置清单只用于本次兜底展示，
    // 不写回 entry.value，避免污染缓存导致恢复后仍长期返回静态清单。
    const fallback = (latencyMs: number): AiCatalogResult => ({
      ok: true,
      catalog: {
        provider: ai.provider,
        providerLabel: ai.providerLabel,
        defaultModel: ai.model,
        latencyMs,
        models: builtin,
      },
    })
    let operation: Promise<AiCatalogResult>
    operation = (async (): Promise<AiCatalogResult> => {
      let response: AiVerifyResponse
      try {
        response = await aiVerifyResponse(ai)
      } catch (error) {
        if (builtin.length > 0) return fallback(0)
        return {
          ok: false,
          status: 502,
          error: error instanceof Error ? error.message : String(error),
        }
      }
      if (response.body.ok !== true) {
        if (builtin.length > 0) return fallback(response.body.latencyMs)
        return {
          ok: false,
          status: response.status === 400 ? 400 : 502,
          error: response.body.error ?? EMPTY_CATALOG_ERROR,
        }
      }
      const remote = modelsOf(response.body)
      const merged = mergeWithBuiltin(remote, builtin)
      const catalog: AiCatalogView = {
        provider: ai.provider,
        providerLabel: ai.providerLabel,
        defaultModel: ai.model,
        latencyMs: response.body.latencyMs,
        models: merged.length > 0 ? merged : builtin,
      }
      return remember(catalog)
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
