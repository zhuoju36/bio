/**
 * Brep（多重曲面）导入：3dm sidecar 的 `kind:'brep'` 记录 → OCCT 精确 B-Rep
 * → 文档 `polysurface`（P362）。
 *
 * ## 为什么需要第二层 sidecar
 *
 * OpenNURBS / rhino3dm 都没有 Brep 三角化能力，所以 `3dm-sidecar` 只能把
 * `ON_Brep` 的精确曲面/trim 描述写成 JSON（`--breps`）；真正重建 TopoDS、
 * 三角化、算面积/包围盒/valid 由 `bio-occt-native` 的 OCCT sidecar 完成。
 * 这条链路**不改 wasm 路径**：只有检测到 OCCT sidecar 时才启用，否则保持
 * 原来的"跳过 Brep + 明确告警"行为。
 *
 * ## 预算
 *
 * 默认最多转换 200 个 Brep（`BIO_3DM_MAX_BREPS` 或 `maxBreps`），总时长
 * 120 s（`BIO_3DM_BREP_BUDGET_MS`）、进程 RSS 4 GiB
 * （`BIO_3DM_BREP_MAX_RSS_MB`）。命中任一预算就停止后续转换，把剩余 Brep
 * 计入 `brepsSkipped` 并置 `brepsBudgetHit=true`；已转换的对象照常返回，
 * 不是"超预算就整份失败"。
 *
 * ## 诚实边界
 *
 * 单个 Brep 的某个面不能精确表达时，3dm sidecar 已在记录里写 warning 并
 * 跳过该面；OCCT 侧逐面重建失败也只记 warning，全部失败才报错。这里把
 * 失败原因按条数聚合（不逐对象刷屏），且**不伪造**失败对象的几何。
 */

import { existsSync } from 'node:fs'

import { NativeOcctSidecar, resolveNativeSidecarBinary } from '@building-in-one/bio-occt-native'
import type {
  NativeBrepImportOptions,
  NativeBrepImportResult,
  NativeBrepImportSpec,
} from '@building-in-one/bio-occt-native'

import { GEO_POLYSURFACE_MAX_BREP_BYTES } from '@building-in-one/bio-geo'

/** 单个 Brep 转换器（`NativeOcctSidecar` 结构上满足；单测可注入 fake）。 */
export interface BrepImporter {
  importBrepJson(
    spec: NativeBrepImportSpec,
    options?: NativeBrepImportOptions,
  ): Promise<NativeBrepImportResult>
}

/** Brep 转换配置（由 {@link resolveBrepImportConfig} 解析）。 */
export interface BrepImportConfig {
  readonly enabled: boolean
  /** 未启用时的人话原因（写进 warning，不静默）。 */
  readonly reason: string
  /** 实际使用的转换器；`owned=true` 表示关闭时要 close。 */
  readonly importer: BrepImporter | null
  readonly owned: boolean
  readonly maxBreps: number
  readonly budgetMs: number
  readonly maxRssBytes: number
  readonly timeoutMs: number
}

/** 预算/环境变量名（README 与错误信息里原样引用）。 */
export const BREP_MAX_ENV = 'BIO_3DM_MAX_BREPS'
export const BREP_BUDGET_MS_ENV = 'BIO_3DM_BREP_BUDGET_MS'
export const BREP_MAX_RSS_MB_ENV = 'BIO_3DM_BREP_MAX_RSS_MB'
/**
 * Brep 专用的 OCCT sidecar 路径。为什么不复用 `BIO_OCCT_NATIVE_BIN`：
 * demo 服务一看到后者就走"原生 SolidKernel 后端"，而该后端尚未接通 /api/solid；
 * Brep 导入只借用同一个二进制做几何重建，不应改变整个服务的内核选择。
 */
export const BREP_OCCT_BIN_ENV = 'BIO_3DM_OCCT_BIN'

/** 缺省值：最多 200 个 Brep、120 s、4 GiB。 */
export const DEFAULT_MAX_BREPS = 200
export const DEFAULT_BREP_BUDGET_MS = 120_000
export const DEFAULT_BREP_MAX_RSS_BYTES = 4 * 1024 * 1024 * 1024

function readEnvInt(name: string, fallback: number, minimum: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < minimum) return fallback
  return value
}

/** 转换成"可比较"的预算数字：0 表示禁用，负数/NaN 回退缺省。 */
function sanitizeLimit(value: number | undefined, fallback: number, minimum: number): number {
  if (value === undefined) return fallback
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < minimum) return fallback
  return value
}

export interface ResolveBrepConfigOptions {
  /** 显式关闭（false）时连 OCCT 都不探测。 */
  readonly enabled?: boolean
  /** 单测注入的转换器；给了就不探测/不 spawn。 */
  readonly importer?: BrepImporter
  /** 显式 OCCT sidecar 路径（优先于自动发现）。 */
  readonly occtBinPath?: string
  /** 最多转换多少个 Brep；0 表示关闭 Brep 转换（保持旧行为）。 */
  readonly maxBreps?: number
  readonly budgetMs?: number
  readonly maxRssBytes?: number
  /** 单次 OCCT 调用超时。 */
  readonly timeoutMs?: number
  /** 探测函数注入（单测）。 */
  readonly discover?: () => { ok: boolean; binPath?: string; reason?: string }
}

/**
 * 解析 Brep 转换配置：显式 importer > 显式路径 > 自动发现。
 *
 * "探测不到 OCCT"不是错误：返回 `enabled:false` + 可读 reason，调用方把
 * reason 写进 warnings 并继续导入其它几何——Brep 只是暂不支持，不该让整份
 * 3dm 导入失败。
 */
export function resolveBrepImportConfig(
  options: ResolveBrepConfigOptions = {},
): BrepImportConfig {
  const maxBreps = sanitizeLimit(
    options.maxBreps ?? readEnvInt(BREP_MAX_ENV, DEFAULT_MAX_BREPS, 0),
    DEFAULT_MAX_BREPS,
    0,
  )
  const budgetMs = sanitizeLimit(
    options.budgetMs ?? readEnvInt(BREP_BUDGET_MS_ENV, DEFAULT_BREP_BUDGET_MS, 0),
    DEFAULT_BREP_BUDGET_MS,
    0,
  )
  const maxRssBytes = sanitizeLimit(
    options.maxRssBytes ??
      readEnvInt(BREP_MAX_RSS_MB_ENV, Math.floor(DEFAULT_BREP_MAX_RSS_BYTES / (1024 * 1024)), 0) *
        1024 *
        1024,
    DEFAULT_BREP_MAX_RSS_BYTES,
    0,
  )
  const timeoutMs = options.timeoutMs ?? 60_000
  const disabled = (reason: string): BrepImportConfig => ({
    enabled: false,
    reason,
    importer: null,
    owned: false,
    maxBreps,
    budgetMs,
    maxRssBytes,
    timeoutMs,
  })
  if (options.enabled === false) return disabled('Brep 转换已被调用方显式关闭')
  if (maxBreps === 0) return disabled(`${BREP_MAX_ENV}=0（Brep 转换被禁用）`)
  if (options.importer !== undefined) {
    return {
      enabled: true,
      reason: '',
      importer: options.importer,
      owned: false,
      maxBreps,
      budgetMs,
      maxRssBytes,
      timeoutMs,
    }
  }
  const envBin = process.env[BREP_OCCT_BIN_ENV]?.trim()
  const explicitBin =
    options.occtBinPath !== undefined
      ? options.occtBinPath
      : envBin !== undefined && envBin !== ''
        ? envBin
        : undefined
  if (explicitBin !== undefined && explicitBin.trim() === '') {
    return disabled('occtBinPath 为空')
  }
  if (explicitBin !== undefined && !existsSync(explicitBin)) {
    return disabled(`OCCT sidecar 不存在：${explicitBin}`)
  }
  if (explicitBin !== undefined) {
    return {
      enabled: true,
      reason: '',
      importer: new NativeOcctSidecar({
        binPath: explicitBin,
        timeoutMs,
      }),
      owned: true,
      maxBreps,
      budgetMs,
      maxRssBytes,
      timeoutMs,
    }
  }
  const discover =
    options.discover ??
    (() => {
      const resolution = resolveNativeSidecarBinary()
      return resolution.ok
        ? { ok: true, ...(resolution.binPath !== undefined ? { binPath: resolution.binPath } : {}) }
        : { ok: false, reason: resolution.reason }
    })
  const detection = discover()
  if (!detection.ok || detection.binPath === undefined) {
    return disabled(
      `未找到可用的 OCCT sidecar（${detection.reason ?? '未设置 BIO_OCCT_NATIVE_BIN'}）`,
    )
  }
  return {
    enabled: true,
    reason: '',
    importer: new NativeOcctSidecar({ binPath: detection.binPath, timeoutMs }),
    owned: true,
    maxBreps,
    budgetMs,
    maxRssBytes,
    timeoutMs,
  }
}

/** 一条 `kind:'brep'` 协议记录（保留原始 JSON 供映射层读取 style/layer）。 */
export interface BrepRecord {
  readonly record: Readonly<Record<string, unknown>>
  /** 3dm 对象表里的 1 基 index（warning 文案用）。 */
  readonly index: number
  readonly faceCount: number
}

/** 单条 Brep 的转换结果。 */
export interface ConvertedBrep {
  readonly record: BrepRecord
  readonly result: NativeBrepImportResult
}

/** 转换汇总；doc 对象由调用方（import.ts）按 layer/style 组装。 */
export interface BrepConversionOutcome {
  readonly converted: readonly ConvertedBrep[]
  readonly failed: number
  readonly budgetStopped: number
  readonly budgetHit: boolean
  readonly warnings: readonly string[]
  readonly elapsedMs: number
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 转义成可读的一行（失败原因可能含换行/超长堆栈）。 */
function oneLine(text: string, max = 300): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/**
 * 顺序转换 Brep 记录（OCCT 调用串行，与客户端队列一致）。
 *
 * 单条失败继续下一条：一个坏 Brep 不该丢掉整份文件的其它曲面。预算检查
 * 在**每次调用前**做，命中后剩余记录不再转换，由调用方计入 skipped。
 */
export async function convertBrepRecords(
  records: readonly BrepRecord[],
  config: BrepImportConfig,
  metersPerUnit: number,
  options: {
    readonly deflection?: number
    readonly angle?: number
    readonly onProgress?: (progress: { converted: number; failed: number; total: number }) => void
  } = {},
): Promise<BrepConversionOutcome> {
  const started = Date.now()
  const warnings: string[] = []
  const converted: ConvertedBrep[] = []
  let failed = 0
  let budgetStopped = 0
  let budgetHit = false
  if (!config.enabled || config.importer === null) {
    return {
      converted,
      failed: 0,
      budgetStopped: records.length,
      budgetHit: records.length > 0,
      warnings,
      elapsedMs: Date.now() - started,
    }
  }
  const importer = config.importer
  const limit = Math.min(records.length, config.maxBreps)
  for (let index = 0; index < limit; index += 1) {
    const elapsed = Date.now() - started
    if (config.budgetMs > 0 && elapsed >= config.budgetMs) {
      budgetStopped = records.length - index
      budgetHit = true
      warnings.push(
        `Brep 转换总时长达到预算 ${config.budgetMs} ms，已停止；` +
          `剩余 ${budgetStopped} 个 Brep 未转换（已转换 ${converted.length} 个）`,
      )
      break
    }
    if (config.maxRssBytes > 0 && process.memoryUsage().rss > config.maxRssBytes) {
      budgetStopped = records.length - index
      budgetHit = true
      warnings.push(
        `进程 RSS 超过 Brep 预算 ${Math.round(config.maxRssBytes / (1024 * 1024))} MB，已停止；` +
          `剩余 ${budgetStopped} 个 Brep 未转换（已转换 ${converted.length} 个）`,
      )
      break
    }
    const record = records[index]
    if (record === undefined) continue
    const faces = record.record['faces']
    try {
      const result = await importer.importBrepJson(
        {
          faces: faces as NativeBrepImportSpec['faces'],
          unitScale: metersPerUnit,
        },
        {
          ...(options.deflection !== undefined ? { deflection: options.deflection } : {}),
          ...(options.angle !== undefined ? { angle: options.angle } : {}),
        },
      )
      if (result.bytes.length > GEO_POLYSURFACE_MAX_BREP_BYTES) {
        failed += 1
        warnings.push(
          `第 ${record.index} 个 Brep 的 B-Rep 快照 ${result.bytes.length} B 超过文档上限 ` +
            `${GEO_POLYSURFACE_MAX_BREP_BYTES} B，已跳过（不写坏文档）`,
        )
        continue
      }
      converted.push({ record, result })
    } catch (error) {
      failed += 1
      if (warnings.length < 20) {
        warnings.push(
          `第 ${record.index} 个 Brep（${record.faceCount} 面）转换失败：${oneLine(messageOf(error))}`,
        )
      }
    }
    options.onProgress?.({
      converted: converted.length,
      failed,
      total: records.length,
    })
  }
  const notAttempted = records.length - limit
  if (notAttempted > 0) {
    budgetStopped += notAttempted
    budgetHit = true
    warnings.push(
      `${BREP_MAX_ENV} 预算 ${config.maxBreps}：其余 ${notAttempted} 个 Brep 未转换`,
    )
  }
  return {
    converted,
    failed,
    budgetStopped,
    budgetHit,
    warnings,
    elapsedMs: Date.now() - started,
  }
}

/** 关闭由本模块创建的 OCCT 客户端（注入的转换器不归我们关闭）。 */
export async function closeBrepImportConfig(config: BrepImportConfig): Promise<void> {
  if (!config.owned || config.importer === null) return
  const maybeClosable = config.importer as { close?: () => Promise<void> }
  if (typeof maybeClosable.close === 'function') {
    await maybeClosable.close()
  }
}
