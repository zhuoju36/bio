/**
 * `GET /api/health` 的**响应构造**（与 HTTP 分开，便于进程内直接测试）。
 *
 * ## 为什么健康端点要带缓存统计
 *
 * Phase 0 之后"一次编辑只派生一次"依赖两层进程内缓存：派生缓存
 * （`derivation-cache.ts`）与工作台的校验缓存（`workbench.ts`）。它们都是
 * 纯函数结果缓存，**命中率不可见就无从判断性能回归**——例如某个新读路径
 * 绕开缓存、或某次失效逻辑写错导致同一 revision 反复重算，端点响应一切正常，
 * 只有 `/api/health` 的计数能立刻暴露。这里把计数放进健康响应，供端到端脚本、
 * 监控与人工排查共用。
 *
 * ## 字段只增不改
 *
 * `ok` / `version` / `profile` 是既有消费者（重启轮询、CLI、设置页）读的字段，
 * 必须原样保留；缓存统计放在新增的 `caches` 下，老客户端忽略它即可。
 * 未装配结构工作台（例如 cad-only profile）时 `validation` 按**零统计**返回：
 * 形状稳定，客户端不必处理 `null`，也不会把"未装配"误读成"命中率为 0 的告警"。
 *
 * ## 为什么不直接返回工作台实例
 *
 * 这里只做纯投影：输入是两份已经算好的统计，输出是 JSON 形状。测试不需要
 * 启动 HTTP 服务，server.ts 也不需要为了拼响应而多一层业务逻辑。
 */

import type { ValidationCacheStats } from '@building-in-one/bio-plugin-struct-workbench'

import type { DerivationResultCacheStats } from './derivation-cache.ts'
import type { PublicHeadlessPolicy } from './headless.ts'

/** 单级校验缓存的零统计（未装配工作台时使用）。 */
const ZERO_VALIDATION_TIER = {
  hits: 0,
  misses: 0,
  validations: 0,
  entries: 0,
} as const

/** 零校验统计：形状与工作台返回的完整统计一致。 */
export const EMPTY_VALIDATION_CACHE_STATS: ValidationCacheStats = {
  ...ZERO_VALIDATION_TIER,
  document: ZERO_VALIDATION_TIER,
  analysis: ZERO_VALIDATION_TIER,
}

/** `/api/health` 的缓存统计块。 */
export interface HealthCaches {
  /** 派生缓存（IR）计数：命中 / 未命中 / 真正派生 / 当前条目数。 */
  readonly derivation: DerivationResultCacheStats
  /** 校验缓存计数：文档校验与 IR 校验的合计 + 各自明细。 */
  readonly validation: ValidationCacheStats
}

/** `/api/health` 的完整响应体。 */
export interface HealthResponse {
  readonly ok: true
  readonly version: string
  readonly profile: string | null
  /** 进程内派生 / 校验缓存计数（新增字段；老客户端可忽略）。 */
  readonly caches: HealthCaches
  /** 无头模式标记（仅在 `BIO_HEADLESS=1` 时返回，保持交互模式输出不变）。 */
  readonly headless?: true
  /** 无头模式脱敏策略摘要（仅在 `BIO_HEADLESS=1` 时返回，不含 token）。 */
  readonly headlessPolicy?: PublicHeadlessPolicy
}

/** 构造健康响应所需的输入（全部由 server.ts 现取）。 */
export interface HealthInputs {
  /** 服务端版本（现有字段原样透传）。 */
  readonly version: string
  /** 当前基础 profile id；未装配时为 `null`。 */
  readonly profile: string | null
  /** 派生缓存统计（`defaultDerivationResultCache.stats`）。 */
  readonly derivation: DerivationResultCacheStats
  /** 工作台校验统计；未装配结构工作台时缺省（按零统计返回）。 */
  readonly validation?: ValidationCacheStats | undefined
  /** 无头模式脱敏策略（仅 headless 模式传入）。 */
  readonly headlessPolicy?: PublicHeadlessPolicy | undefined
}

/**
 * 构造 `/api/health` 响应。
 *
 * 纯函数：不读全局、不触发缓存、不派生。`validation` 缺省用零统计替换，
 * 保证响应形状在所有 profile 下一致。
 */
export function buildHealthResponse(input: HealthInputs): HealthResponse {
  return {
    ok: true,
    version: input.version,
    profile: input.profile,
    caches: {
      derivation: input.derivation,
      validation: input.validation ?? EMPTY_VALIDATION_CACHE_STATS,
    },
    ...(input.headlessPolicy !== undefined
      ? { headless: true as const, headlessPolicy: input.headlessPolicy }
      : {}),
  }
}
