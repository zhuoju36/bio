/**
 * 工作台**只读出口**的唯一读取实现。
 *
 * 同一个 `ctx.structAnalysis` 有两条读路径在用它的三个方法：
 *
 * | 读路径 | 需要的出口 |
 * |---|---|
 * | `current-document.ts`（`/api/state`、`/api/solve`、保存 / 打开） | `document()` / `revision()` / `derivation()` |
 * | `struct-snapshot.ts`（`/api/struct/state` 与导出） | 同上，另需把"读不到"折成可显示文本 |
 *
 * 两边此前各写一份：`revision` 的正整数校验、`derivation` 的 `this` 绑定、
 * `document` 的 v8 版本门逐字重复。重复的运行时防御最容易漂移——某一处放宽了
 * "非整数 revision"，缓存键就会混进 `NaN`。这里只保留一份，两处按各自语义取用：
 *
 *  - `current-document` 只关心"有没有文档 / 有没有 revision"，把 `null` 折成
 *    `undefined`；
 *  - 快照要把 `error` 原样下发（界面要看到"这份文档读不了"的具体原因）。
 *
 * **不在这里做派生**：本模块只负责"把服务面的只读出口读成普通值"；缓存、失败
 * 折文案、快照序列化仍由调用方负责（职责不混）。
 */

import { FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { DerivationResult } from '@building-in-one/bio-struct-model'

/**
 * 工作台当前文档的**只读出口**（`ctx.structAnalysis` 的结构子集）。
 *
 * `document()` 是深副本（见工作台 `document()` 的说明），调用方可以安全序列化。
 * 这里只要这个子集，测试替身不必实现整个编排服务面。
 */
export interface WorkbenchDocumentService {
  /** 当前文档（深副本，**v8**）。旧格式工作台不再支持。 */
  readonly document?: () => ProjectDocumentV8
  /**
   * 当前文档的单调修订号（`StructModelStore.revision`）；未打开文档时
   * `undefined`。读路径的派生缓存以 `(工作区, revision)` 为键（见
   * `derivation-cache.ts`），没有它时退回"每次现算"。
   */
  readonly revision?: () => number | undefined
  /**
   * 完整派生结果（工作台按 revision 缓存，与 `derivedModel()` 共用同一次派生）。
   *
   * 有了它，`/api/state` 与 `/api/struct/state` 就不必各自用新仓库重算一次：
   * 10 万构件一次全量派生 1.84 s，重复 3–4 次正是首屏慢的主因。
   */
  readonly derivation?: () => DerivationResult
}

/** 任意异常 → 一行可读文本（`String` 对畸形对象可能抛，这里不冒险）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/** 一次文档读取：`document` 为 `null` 时 `error` 说明原因。 */
export interface WorkbenchDocumentRead {
  readonly document: ProjectDocumentV8 | null
  /** 读不到的原因；`null` = 读到了 v8 文档。 */
  readonly error: string | null
}

/**
 * 读工作台当前文档的 **v8 形状**。
 *
 * `document()` 是唯一出口，且必须返回 v8（v4 / v5 / v6 / v7 已不再支持读取，不在这里
 * 做换算）。读不到或格式不对时返回原因，而不是抛——调用方按自己的语义处理：
 * `current-document` 把它当成"没有文档"，快照把它折成 `documentError`。
 *
 * 运行时防御：进程内插件版本错配时，服务面可能返回 `null` / 非对象 / 旧格式
 * 文档。这些都不算"有文档"——读路径宁可空白，也不把旧形状静默换算成 v8。
 */
export function readWorkbenchDocumentOf(
  service: WorkbenchDocumentService | undefined,
): WorkbenchDocumentRead {
  if (service === undefined || typeof service.document !== 'function') {
    return { document: null, error: null }
  }
  try {
    const source: unknown = service.document()
    if (source === null || typeof source !== 'object') {
      return { document: null, error: '结构工作台返回的文档不是对象。' }
    }
    if ((source as { readonly formatVersion?: unknown }).formatVersion !== FORMAT_VERSION) {
      return {
        document: null,
        error:
          `结构工作台返回的文档不是 v${FORMAT_VERSION}；v8 及更早文件已不再支持读取（ADR-0021），` +
          `请把文档重建 / 导出为 v${FORMAT_VERSION} 后再打开。`,
      }
    }
    return { document: source as unknown as ProjectDocumentV8, error: null }
  } catch (error) {
    return { document: null, error: messageOf(error) }
  }
}

/**
 * 读工作台当前文档的修订号；没有工作台 / 没打开文档 / 出口版本太旧都返回
 * `undefined`（调用方退回"每次现算"）。
 *
 * 运行时要防御：`ctx.structAnalysis` 来自进程内插件，版本错配时方法可能不存在，
 * 也可能返回 `null` / 非整数。**读不到修订号不是错误**，只意味着不能安全地
 * 用 `(工作区, revision)` 做缓存键。
 */
export function readWorkbenchRevisionOf(
  service: WorkbenchDocumentService | undefined,
): number | undefined {
  if (service === undefined || typeof service.revision !== 'function') return undefined
  try {
    const revision: unknown = service.revision()
    // revision 是正整数计数器（`StructModelStore`）；其余形状一律当作"读不到"，
    // 不能让 NaN / 字符串变成缓存键的一部分。
    return typeof revision === 'number' && Number.isInteger(revision) && revision > 0
      ? revision
      : undefined
  } catch {
    return undefined
  }
}

/**
 * 工作台的完整派生出口（若可用）。调用方在缓存未命中时用它派生一次，
 * 让 `/api/state` 与工作台 `derivedModel()` 共用同一份 IR。
 */
export function readWorkbenchDerivationOf(
  service: WorkbenchDocumentService | undefined,
): (() => DerivationResult) | undefined {
  if (service === undefined || typeof service.derivation !== 'function') return undefined
  // 断言说明：上一行的 `typeof` 已经确认它是函数；这里保留方法调用形式
  // （`service.derivation()`），不在外面先解构——编排服务的实现依赖 `this`。
  return () => service.derivation!()
}
