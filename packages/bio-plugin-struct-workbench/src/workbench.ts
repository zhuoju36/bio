import {
  StructSpecializationRegistry,
  hashAnalysisModel,
  validateAnalysisModel,
  validateProjectDocument,
} from '@zhuoju36/bio-struct-analysis'
import type {
  DocumentValidationReport,
  ProjectDocument,
  SolveResult,
  StructSolverRegistry,
} from '@zhuoju36/bio-struct-analysis'
import { StructModelStore } from '@zhuoju36/bio-struct-model'
import type { DerivationResult } from '@zhuoju36/bio-struct-model'

import type { AnalysisRun, RunOptions, StructAnalysisService } from './services.ts'

/**
 * 编排服务的依赖。
 *
 * 求解器集合与事件通道都从**外面**注入，不在这里 `new` 或用全局：
 * 这样编排逻辑能脱离 cordis 被 CLI、工具表与单元测试直接驱动，
 * 而 cordis 那一半只剩"把 `ctx` 接到这三个回调上"。
 */
export interface WorkbenchDeps {
  /** 求解器注册表（workbench 装配根创建，求解器插件往里登记）。 */
  readonly solvers: StructSolverRegistry
  /** 发 `struct/document-changed`。 */
  readonly emitDocumentChanged: (invalidated: readonly string[]) => void
  /** 发 `struct/result-changed`。 */
  readonly emitResultChanged: (run: AnalysisRun) => void
  /**
   * 时钟（毫秒）。测试注入它来固定 `elapsedMs` 与 `ranAt`；
   * 生产缺省用 `Date.now`。
   */
  readonly now?: () => number
}

/**
 * 编排实现。
 *
 * 三件事按 ADR-0017 §十 的顺序串起来：**检查 → 派生 → 校验 IR → 选求解器 →
 * 求解 → 缓存 → 通知**。这里没有 UI、没有自动重算、也不持有第二份文档：
 * 文档真相始终在 `StructModelStore` 里。
 *
 * ## 为什么用普通类而不是 cordis `Service`
 *
 * 编排逻辑本身与 cordis 无关（CLI 也要用）。`index.ts` 里的 Service 只是薄壳，
 * 把 `ctx.emit` 与 `ctx.structSolvers` 接进来。顺带避开 cordis 的可追踪代理：
 * 服务方法经代理调用时 `this` 是代理，JS 原生私有字段（`#x`）会直接抛错；
 * 本类的方法永远在真实实例上被调用，所以这里可以放心用 `#` 字段。
 */
export class StructWorkbench implements StructAnalysisService {
  readonly #deps: WorkbenchDeps
  /**
   * 文档校验用的特化注册表。
   *
   * 目前是**空注册表**：特化插件（T7 多高层等）还没有接进本包。
   * 效果是"项目声明了 `multistory` 但本 profile 没装"会如实报 warning
   * （ADR-0017 §五 的诚实降级），而不是静默当成已装。
   */
  readonly #specializations = new StructSpecializationRegistry()

  #store: StructModelStore | undefined
  /**
   * 最近一次成功结果。**不随编辑删除**：是否还有效由 inputHash 判定
   * （见 `result()`），删掉它就分不清"从没算过"和"算过但已过期"。
   */
  #lastRun: AnalysisRun | undefined
  /** 正在进行的求解；非空时禁止编辑与并发 run。 */
  #pending: Promise<AnalysisRun> | undefined
  /** 本次求解的开始时刻（毫秒），用于报"已 X ms"。 */
  #runningSince = 0
  /** 派生的惰性缓存：编辑后置脏，`run`/`result`/`stale` 需要时再算。 */
  #derived: DerivationResult | undefined
  #derivedDirty = true

  constructor(deps: WorkbenchDeps) {
    this.#deps = deps
  }

  open(document: ProjectDocument): void {
    this.#assertNotRunning('打开新文档')
    // 严格打开：不可开 / 有 error 级问题都会在这里抛，消息由 store 给出（含全部 error）。
    // 只读打开坏文档属于另一个入口，不在编排里放宽。
    const store = StructModelStore.from(document)

    this.#store = store
    this.#lastRun = undefined
    this.#invalidateDerived()

    // 换文档是**整体替换**：上一份文档的结果已无归属，所以 invalidated 不是
    // 新文档的失效面，而是空集——旧文档的 `member:12` 对新文档没有意义。
    this.#deps.emitDocumentChanged([])
  }

  document(): ProjectDocument {
    return this.#requireStore().snapshot()
  }

  check(): DocumentValidationReport {
    const store = this.#requireStore()
    // 校验 current 文档而不是打开时的那份：`open` 之后的所有编辑都走命令栈，
    // 而命令栈只保证"引用不悬空"，不保证"物理量合法"（例如把 E 改成负数）。
    return validateProjectDocument(store.snapshot(), {
      specializations: this.#specializations,
    })
  }

  async run(options: RunOptions = {}): Promise<AnalysisRun> {
    if (this.#pending !== undefined) {
      throw new Error(
        `已有一次计算在进行（已 ${this.#runningElapsed()} ms）：本服务同一时刻只跑一次求解，` +
          '并发 run 会让"结果对应哪次请求"不可判定。请等它结束后再调用；' +
          '需要同时算两份模型，请各自 open 一份文档并使用各自的实例。',
      )
    }

    const store = this.#requireStore()
    const startedAt = this.#now()
    this.#runningSince = startedAt

    // `#execute` 是 async：调用瞬间同步跑到第一个 await，随后 `#pending` 才赋值，
    // 两者之间没有会让外部观察到的间隙（单线程、且期间不会调用外部代码）。
    const pending = this.#execute(store, options, startedAt)
    this.#pending = pending
    try {
      return await pending
    } finally {
      this.#pending = undefined
    }
  }

  result(): AnalysisRun | undefined {
    const run = this.#lastRun
    if (run === undefined) return undefined
    // 不返回过期结果（ADR-0017 §一）：哈希对不上就当作没有结果，
    // 而不是返回一个"看起来有效"的旧值。
    return this.#currentInputHash() === run.inputHash ? run : undefined
  }

  get stale(): boolean {
    const run = this.#lastRun
    // 从未求解过：没有"旧结果"，谈不上过期（`result()` 返回 undefined 已经表达了"没有"）。
    if (run === undefined) return false
    // 当前文档派生失败时 `#currentInputHash()` 是 undefined，同样判为过期：
    // 证明不了那份结果还对应当前模型，就必须当作过期。
    return this.#currentInputHash() !== run.inputHash
  }

  edit(mutate: (store: StructModelStore) => void): void {
    if (this.#pending !== undefined) {
      throw new Error(this.#runningMessage())
    }
    const store = this.#requireStore()

    try {
      mutate(store)
    } finally {
      // 即使 mutate 中途抛错，文档也可能已经改了一半：派生缓存必须作废，
      // 订阅方也必须收到通知，否则界面会继续显示基于旧文档的结果。
      this.#invalidateDerived()
      // 失效面直接取 store 的依赖图命名（member:12 / element:3 / result），
      // 不另造一套：撤销、增量重算与界面定位用的是同一批名字。
      this.#deps.emitDocumentChanged(store.affected())
    }
  }

  /* ─────────────────────────── 编排管线 ─────────────────────────── */

  /**
   * 一次完整求解。
   *
   * 顺序是刻意的：**检查在派生之前、哈希在求解之前**。
   * 前者让"文档都不自洽"在进入昂贵计算前失败并一次列全；
   * 后者让 IR 无法规范化（如混入 `Map`）在真正开算前暴露——
   * 而不是算完拼 provenance 时才发现。
   */
  async #execute(
    store: StructModelStore,
    options: RunOptions,
    startedAt: number,
  ): Promise<AnalysisRun> {
    // ── 1. 模型检查 ────────────────────────────────────────────
    // 只拦 error；warning（缺特化插件、旧约定版本）不阻断求解：
    // 那些是"可能不是你理解的那份"，不是"算不出来"。
    const documentReport = this.check()
    const documentErrors = documentReport.issues.filter(
      (issue) => issue.severity === 'error',
    )
    if (documentErrors.length > 0) {
      throw new Error(
        `文档存在问题，已停止求解（${documentErrors.length} 项 error）：\n` +
          documentErrors.map(formatIssue).join('\n') +
          '\n请先修正上述问题（可调用 check() 查看完整清单），再重新运行。',
      )
    }

    // ── 2. 派生 ────────────────────────────────────────────────
    let derived: DerivationResult
    try {
      derived = store.derive()
    } catch (error) {
      throw new Error(
        `派生失败，无法求解：${describeError(error)}`,
        { cause: error },
      )
    }
    this.#derived = derived
    this.#derivedDirty = false

    // ── 3. 校验 IR ─────────────────────────────────────────────
    // 不传单元类型注册表：类型能力由求解器自己声明（`supportedTypes` +
    // 适配层的 `checkTypeSupport`），编排层没有、也不该有第二份声明。
    // 这里管的是与类型无关的自洽性：悬空引用、重复 id、自由度越界、组合引用坏工况。
    const model = derived.model
    const modelReport = validateAnalysisModel(model)
    if (modelReport.issues.length > 0) {
      throw new Error(
        `派生出的分析模型不自洽（${modelReport.issues.length} 项），拒绝求解：\n` +
          modelReport.issues.map(formatIssue).join('\n'),
      )
    }

    // ── 4. 输入哈希 ────────────────────────────────────────────
    // 放在求解之前：算不出哈希就没有"结果绑定输入"的依据，
    // 那种情况下缓存结果等于制造一个无法判定的旧值。
    let inputHash: string
    try {
      inputHash = hashAnalysisModel(model)
    } catch (error) {
      throw new Error(
        `分析模型无法计算 inputHash，拒绝求解：${describeError(error)}` +
          '（结果按 inputHash 绑定输入，算不出哈希就无法判断结果是否过期）',
        { cause: error },
      )
    }

    // ── 5. 选求解器 ────────────────────────────────────────────
    const pick = options.solverId === undefined
      ? this.#deps.solvers.pick(model)
      : this.#deps.solvers.pick(model, { preferredId: options.solverId })
    if (!pick.ok) {
      // 不静默换一个能算的：那会让"结果是谁算的"与调用方意图不一致。
      throw new Error(
        `无法选定求解器（${pick.reason}）：${pick.message}`,
      )
    }
    const solver = pick.solver

    // ── 6. 求解 ────────────────────────────────────────────────
    let result: SolveResult
    try {
      result = await solver.solve(
        model,
        options.caseName === undefined ? undefined : { caseName: options.caseName },
      )
    } catch (error) {
      throw new Error(
        `求解失败（求解器 ${solver.solverId}）：${describeError(error)}`,
        { cause: error },
      )
    }

    // ── 7. 缓存 + 通知 ─────────────────────────────────────────
    const finishedAt = this.#now()
    const run: AnalysisRun = {
      solverId: solver.solverId,
      inputHash,
      derivedFingerprint: derived.fingerprint,
      result,
      elapsedMs: finishedAt - startedAt,
      // 与 elapsedMs 用同一时刻，避免两个时间相差一毫秒而让"算完了"与"耗时"对不上。
      ranAt: new Date(finishedAt).toISOString(),
    }

    // 本次求解已经覆盖到当前文档，纵向失效标记可以清了；
    // 下一次编辑的 `document-changed` 才能只报本轮的新影响面。
    store.clearInvalidation()
    this.#lastRun = run
    // 先缓存再通知：订阅方在事件里调用 result() 时不应看到 undefined。
    this.#deps.emitResultChanged(run)
    return run
  }

  /* ─────────────────────────── 内部工具 ─────────────────────────── */

  #requireStore(): StructModelStore {
    if (this.#store === undefined) {
      throw new Error(
        '还没有打开文档：请先调用 open(document) 打开一份 ProjectDocument，再执行检查 / 编辑 / 求解。',
      )
    }
    return this.#store
  }

  /** 当前文档派生的结果；缓存有效时直接返回。 */
  #currentDerived(): DerivationResult {
    const store = this.#requireStore()
    if (!this.#derivedDirty && this.#derived !== undefined) return this.#derived
    const derived = store.derive()
    this.#derived = derived
    this.#derivedDirty = false
    return derived
  }

  /**
   * 当前文档对应的输入哈希；算不出来时返回 `undefined`。
   *
   * `result()` / `stale` 是**查询**，不能因为"当前文档坏到派生不了"就抛异常：
   * 界面上它只该表现为"结果过期、不显示"。
   */
  #currentInputHash(): string | undefined {
    if (this.#store === undefined) return undefined
    try {
      return hashAnalysisModel(this.#currentDerived().model)
    } catch {
      return undefined
    }
  }

  #invalidateDerived(): void {
    this.#derived = undefined
    this.#derivedDirty = true
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  #runningElapsed(): number {
    return Math.max(0, this.#now() - this.#runningSince)
  }

  /**
   * 运行中所有写入口的拒绝文案（按编排契约："请等它结束或取消"）。
   *
   * ⚠️ 当前**没有** `cancel()`：求解期间是同步的 WASM 调用，无法中途中断，
   * 所以"取消"这句文案指向的是将来的入口，不是现在就能做的事。
   * 解除条件：求解改由可中断的 Worker 承载（或内核提供中断 API），
   * 那时才补 `cancel()` 并把结果标记为"已取消、未缓存"。
   */
  #runningMessage(): string {
    return `正在计算（已 ${this.#runningElapsed()} ms），请等它结束或取消`
  }

  #assertNotRunning(action: string): void {
    if (this.#pending === undefined) return
    throw new Error(
      `${action}被拒绝：${this.#runningMessage()}。` +
        '运行期间文档必须保持不变，否则本次结果对应的是哪一版输入就不可判定。',
    )
  }
}

/** 错误转一行文本：`String(error)` 对 `{ toString: () => '' }` 之类的值会给出空串。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法格式化的错误>'
  }
}

/**
 * 一条问题一行：稳定错误码 + subject（构件/截面 id）+ 可操作文案。
 *
 * 文档问题与 IR 问题的形状在 `code/message/subject` 上是一致的，合并成一个函数，
 * 免得两份实现慢慢长出不同的排版（错误消息也是给人读的界面）。
 */
function formatIssue(issue: {
  readonly code: string
  readonly message: string
  readonly subject?: string | number
}): string {
  const subject = issue.subject === undefined ? '' : `（${String(issue.subject)}）`
  return `- [${issue.code}]${subject} ${issue.message}`
}
