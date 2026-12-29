/**
 * 宿主 → 浏览器的**结构工作台快照**。
 *
 * 工作台客户端（`packages/bio-plugin-struct-workbench/client/`）只认识
 * `{ document(), result(), stale, checkSpecs(), runChecks() }` 这一组只读方法
 * （见该包 `client/store.js` 文件头）。服务端的 `ctx.structAnalysis` 恰好也是
 * 这组方法，但它是**进程内的对象**，浏览器拿不到；本文件把它拍成一份 JSON 快照。
 *
 * ## 为什么要显式序列化，而不是直接 `JSON.stringify(analysis)`
 *
 * 1. **`SolveResult.cases[*]` 的位移/反力/弹簧反力是 `Float64Array`，
 *    端力表 `localEndForces` 里还有 `Float64Array` + `Uint32Array`。**
 *    `JSON.stringify(new Float64Array([1, 2]))` 得到 `{"0":1,"1":2}`——**不是数组**，
 *    客户端 `splitMaxAbsComponent` 会看到 `length === undefined`，结果是
 *    "数组形状无法识别"，或者更糟：某天有人把索引键当数组用，读出错误的节点。
 *    所以在这里逐工况 `Array.from()`，把类型边界收在宿主侧。端力表的转换规则与
 *    `/api/solve` 共用 `end-forces.ts`——两份手写规则漂移过一次，代价就是
 *    构件表的内力列（当时是 `N / V_y / M_z` 三列，现已扩到六列）永远显示 `—`（真实截图
 *    `docs/ui-mockups/real/portal4.png`）。
 * 2. **`CheckSpec` 带 `evaluate` 函数。** 函数不是 JSON 数据；直接序列化会丢掉它，
 *    但更糟的是把一份"看起来像规格表"的残缺对象发给界面。界面只需要知道
 *    "登记了几条规格"（区分"没装规范插件"与"全跳过"），所以只保留可序列化的元数据。
 * 3. **失败必须可显示。** `document()` 在尚未打开文档时会抛错，`runChecks()`
 *    在结果过期时会拒绝——这些是正常装配状态，不是崩溃。把它们折成
 *    `documentError` / `checksError` 字符串，界面才能说"缺什么、怎么补"。
 *
 * ## 过期语义（ADR-0017 §一）
 *
 * 结果不入文档，按 `inputHash` 与当前输入绑定。工作台的 `result()` 在过期时
 * **本来就返回 `undefined`**；本文件再守一道：`stale` 为真时绝不把 run 放进快照。
 * 只把数字标灰、却留着旧结果，等于换个地方继续展示过期数字。
 */

import type {
  CheckResult,
  CheckSpec,
  DocumentIssue,
  ProjectDocument,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisRun,
  RunSummary,
  SkippedCombination,
  StructAnalysisService,
} from '@building-in-one/bio-plugin-struct-workbench'
import { projectStagedRun, stagedCaseNamesOf } from './staged-run-projection.ts'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import type { DerivedSummary, DerivedWarning, DerivationCache } from './derived-warnings.ts'
import { defaultDerivationCache, summarizeDerivation } from './derived-warnings.ts'
import type { DerivationCacheKey, DerivationSource } from './derivation-cache.ts'
import { definitionSummariesOf } from './struct-v8.ts'
import type { SectionSummary } from './struct-v8.ts'
import { serializeSolveResult } from './serialized-result.ts'
import type { SerializedSolveResult } from './serialized-result.ts'
import {
  axesGeometryOf,
} from './struct-axes-api.ts'
import type { StructAxisGeometry } from './struct-axes-api.ts'
import { serializeDocumentIssues } from './struct-events.ts'
import {
  readWorkbenchDerivationOf,
  readWorkbenchDocumentOf,
  readWorkbenchRevisionOf,
} from './workbench-read.ts'

/**
 * 可序列化的一次求解记录。
 *
 * 字段与 `AnalysisRun` 一一对应；`result.cases[*]` 里的 TypedArray 已换成普通数组。
 */
export interface SerializedAnalysisRun {
  readonly solverId: string
  readonly inputHash: string
  readonly dofs: number
  readonly derivedFingerprint: string
  readonly result: SerializedSolveResult
  readonly elapsedMs: number
  readonly ranAt: string
  readonly caseName?: string
  readonly skippedCombinations?: readonly SkippedCombination[]
  /** 组合按需派生：求解结果只含工况，客户端选中组合时再取。 */
  readonly combinationsDeferred?: boolean
  /**
   * 施工阶段结果的阶段名（按施工顺序）；缺省 = 这条 run 不是阶段结果的展示投影。
   *
   * 仅作为结果页的展示元数据：`run.result.cases` 以这些阶段名为键，值是阶段末
   * **累计**结果。它与 `stagedResult()` 的阶段缓存同源，但不回写一次性结果槽。
   */
  readonly stages?: readonly string[]
  /**
   * 完整性标记（B-07）：与 `AnalysisRun.complete` 同值，随结果一起下发，
   * 客户端状态栏据此区分"部分完成"与"已求解（结果最新）"。
   */
  readonly complete?: boolean
  /** 完整性汇总（`solvedCases` / `failedCases` / `skippedCombinations` / `complete`）。 */
  readonly runSummary?: RunSummary
}

/**
 * 一条验算规格的**可序列化摘要**。
 *
 * 刻意不含 `evaluate`：函数过不了 JSON，也没有任何界面用途。
 * 保留的字段足以在 "已登记 N 条规格" 之外说明"是哪几条条文"。
 */
export interface SerializedCheckSpec {
  readonly id: string
  readonly label: string
  readonly code: string
  readonly codeVersion: string
  readonly requiresMetrics: readonly string[]
}

/**
 * 浏览器侧的完整数据快照（`GET /api/struct/state` 的响应体）。
 *
 * `undefined` 字段经 `JSON.stringify` 会整个消失，客户端用 `undefined` 区分
 * "没有结果" 与 "结果为空"，所以这里保留可选而不是填空对象。
 */
export interface StructSnapshot {
  /**
   * 当前文档（**v7**，joints 一等实体）；`null` 表示尚未打开（原因见
   * `documentError`）。
   *
   * Phase 7b 起显示路径硬切 v8：面板读 `document.joints` / `members[].joints` /
   * `joints[].support` / `joints[].csys` / `groups[].jointIds`，不再有 `points` / `corners` /
   * `vertices` / `isolatedNodes` / `target{member,end}` 这些 v6 形状。
   */
  readonly document: ProjectDocumentV8 | null
  /** 读文档失败的原因；`null` = 没有失败。 */
  readonly documentError: string | null
  /**
   * 当前文档的问题（最近一次 open/edit 后的校验结果）。
   *
   * `undefined` = 读不到（尚未打开文档，或服务实现异常）——不能补成空数组：
   * "不知道"与"文档自洽"是两件事，后者会被界面显示成绿色的"没有问题"。
   */
  readonly documentIssues: readonly DocumentIssue[] | undefined
  /**
   * 当前文档的**派生 warning**（`link-dangling-endpoint` 等），不是文档校验问题。
   *
   * 字段形状见 `derived-warnings.ts`：`{ code, message, field, severity }`
   * 与 `documentIssues` 同形，另带 `linkId` / `end` 便于属性面板按连接过滤。
   * 与 `documentIssues` 一样：`undefined` = **读不到**（尚未打开文档 / 禁止分析 /
   * 派生失败），不能补成空数组——空数组的含义是"派生了、没有 warning"。
   *
   * 派生结果按文档缓存（`DerivationCache`），`/api/struct/state` 重复调用时
   * 文档不变不重算。
   */
  readonly warnings: readonly DerivedWarning[] | undefined
  /**
   * 当前文档是否"只能编辑、不能分析"（打开时的判定，与
   * `service.analysisBlocked()` 同值）。
   *
   * **必填且 fail-closed**：读不到、或读出的不是布尔时一律按 `true`。刷新页面
   * 走的是这份快照而不是事件流，如果这里把"不知道"折成 `false`，一次刷新就会
   * 把"只能编辑"的文档重新变成"可算"——事件桥做得再对也白费。
   * 未打开文档时工作台返回 `false`（没有文档就谈不上被禁止分析），此处照抄。
   */
  readonly analysisBlocked: boolean
  /** 与当前输入绑定的结果；`undefined` = 没有可显示的结果（含过期）。 */
  readonly run: SerializedAnalysisRun | undefined
  /** 读结果失败的原因；`null` = 没有失败。 */
  readonly resultError: string | null
  /**
   * 构件 id → 派生出的单元 id 列表（与 `DerivationResult.memberToElements` 同义）。
   *
   * 面板的"状态"列与端力列要按**构件**找它的单元，而 `AnalysisModel` 里没有
   * 反向索引（单元只带节点 / 截面，不带构件 id）。所以由宿主派生一次拍成
   * 普通对象（Map 过不了 JSON）。
   *
   * `undefined` = **读不到**（尚未打开文档 / 文档禁止分析 / 派生失败），
   * **不是空对象**：空对象会被界面显示成"每个构件都没有单元"，与"文档没有
   * 构件"混为一谈。load-only 虚面本来就不派生单元，因此它的 id 不在表里——
   * 这是派生契约的一部分，面板据此显示 `—`。
   */
  readonly memberToElements?: Readonly<Record<string, readonly number[]>>
  /**
   * 分析结点 id 按结果数组顺序（position = result index，0 起）。
   *
   * 结果数组的位移 / 反力按分析结点顺序排列；结点 id（joint id）可能稀疏，
   * 不能直接当数组下标。`undefined` = 读不到（没有文档 / 禁止分析 / 派生失败），
   * 客户端对旧宿主只能沿用 `id - 1` 的兼容回退。
   */
  readonly nodeOrder?: readonly number[]
  /**
   * 当前派生规则指纹（`DerivationResult.fingerprint`，形如 `default/v31`）。
   *
   * 为什么状态栏要它：用户需要知道"眼前这份模型是按哪套派生规则算的"——
   * 规则变了但 IR 未变时，结果的中立性只能靠指纹说明。没有结果时它也存在，
   * 所以状态栏不必等到"求解过"才能显示"派生 v27"。
   *
   * `undefined` = 读不到（尚未打开文档 / 文档禁止分析 / 派生失败）。
   */
  readonly derivationFingerprint?: string
  /**
   * 派生失败的原因（服务端原文）；`null` = 没有失败（含"还没派生"）。
   *
   * 为什么需要它：`plate` / `membrane` / `solid` 在 P1 是**派生层 fail-closed**
   * （`surface-behavior-plate-not-implemented` 等），文档校验器不会报这些码。
   * 属性面板要如实说明"为什么现在不能算"，只能引用派生层的原文，不能自己写
   * 一句硬编码的"未实现"——那会在 P4/P5 接通后变成假话。
   */
  readonly derivationError: string | null
  /** 结果是否过期。过期时 `run` 一定为 `undefined`。 */
  readonly stale: boolean
  /**
   * 结果完整性汇总（B-07，`GET /api/struct/state` 顶层字段）。
   *
   * 与 `run.runSummary` 同源；`undefined` = 没有可用结果（未求解 / 过期 / 读不到）。
   * `stale` 只表达"是否对应当前输入"，本字段表达"算完了多少"——两者分开看。
   */
  readonly runSummary?: RunSummary
  /** 已登记的验算规格（元数据）；`undefined` = 读不到。 */
  readonly checkSpecs: readonly SerializedCheckSpec[] | undefined
  /** 对最近一次结果跑出的判据；`undefined` = 未执行（没有结果/过期/读取失败）。 */
  readonly checks: readonly CheckResult[] | undefined
  /** 验算无法执行的原因；`null` = 没有失败。 */
  readonly checksError: string | null
  /**
   * 当前文档的**截面摘要**（v8 三族；与 `/api/state.sectionSummaries[]` 同形）。
   *
   * P1-D 属性面板 / 定义对话框直接按它显示"截面 = 组成摘要 + 材料 + 派生量"，
   * 不必在浏览器里再算一遍。`undefined` = 没有文档（不是"没有截面"）。
   */
  readonly sectionSummaries?: readonly SectionSummary[]
  /**
   * 当前文档的**轴线渲染采样**（ADR-0070 M1）。
   *
   * 视口不重复实现曲线采样：这里由 `bio-geo` 的 `sampleCurveShape` 统一产出
   * `{ id, visible, closed, points }`，按 id 升序、每条最多 256 点。客户端只
   * 把相邻点连成线段（`closed` 时补最后一段）。
   *
   * `undefined` = 没有文档（不是"没有轴线"）；`[]` = 读了、文档里没有轴线。
   */
  readonly axesGeometry?: readonly StructAxisGeometry[]
}

/** 把任意异常折成可显示的一行文本。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 把一次求解记录转成 JSON 安全的形状。
 *
 * `result` 是 ADR-0074 的每工况判别联合：`cases[name]` 自带 `kind`，模态/屈曲/
 * 时程/非线性各自作为该工况的变体；`combinations` 独立。这里只包装 `AnalysisRun`
 * 的元数据，结果本身由 {@link serializeSolveResult} 统一生成。
 */
export function serializeAnalysisRun(
  run: AnalysisRun,
  document?: ProjectDocument | ProjectDocumentV8,
): SerializedAnalysisRun {
  return {
    solverId: run.solverId,
    inputHash: run.inputHash,
    dofs: run.dofs,
    derivedFingerprint: run.derivedFingerprint,
    result: serializeSolveResult(run.result, document, run.caseName),
    elapsedMs: run.elapsedMs,
    ranAt: run.ranAt,
    ...(run.caseName === undefined ? {} : { caseName: run.caseName }),
    ...(run.combinationsDeferred === true ? { combinationsDeferred: true } : {}),
    ...(run.skippedCombinations === undefined
      ? {}
      : {
          skippedCombinations: run.skippedCombinations.map((skipped) => ({
            name: skipped.name,
            reason: skipped.reason,
          })),
        }),
    ...(run.complete === undefined ? {} : { complete: run.complete }),
    ...(run.runSummary === undefined ? {} : { runSummary: run.runSummary }),
  }
}

export function serializeCheckSpecs(specs: readonly CheckSpec[]): readonly SerializedCheckSpec[] {
  return specs.map((spec) => ({
    id: spec.id,
    label: spec.label,
    code: spec.code,
    codeVersion: spec.codeVersion,
    requiresMetrics: [...spec.requiresMetrics],
  }))
}

/**
 * 快照的可选读路径参数：**按 `(工作区, revision)` 复用派生结果**。
 *
 * 传入 `workspaceId`（+ 可选 `revision`）时，缓存键是 `/api/state` 用的同一个
 * revision，同一版文档在快照 / 画布 / 工作台之间只派生一次；不传则**不缓存**，
 * 直接现算一次（脚本 / 测试替身没有可靠 revision，不能拿文档 JSON 当键）。
 */
export interface StructSnapshotOptions {
  /** 请求/当前工作区 id；与 revision 组成缓存键。 */
  readonly workspaceId?: string
  /** 显式修订号；缺省时从 `service.revision()` 现读（保证与本次读到的文档同版）。 */
  readonly revision?: number
  /**
   * 派生实现（通常是工作台的 `derivation()`）。
   *
   * 传了它，快照的"第一次派生"就会落到工作台的 revision 缓存里，
   * `derivedModel()` 与 `/api/state` 随后都能直接命中；不传则由缓存（有 revision）
   * 或 `StructModelStore.from(document).derive()`（无 revision）自己算一次。
   */
  readonly derive?: DerivationSource
}

/**
 * 从编排服务拍一份快照。
 *
 * 每一步单独 `try`：读文档失败不应连带丢掉验算规格，结果过期也不应让
 * 模型树空白。失败折成可操作字符串，由界面决定怎么显示。
 *
 * **只读**：不打开文档、不求解、不发事件。`GET` 请求绝不能改变工作台状态
 * （否则一次轮询就会把用户正在看的结果换成另一份文档的）。
 */
export function buildStructSnapshot(
  service: StructAnalysisService,
  cache: DerivationCache = defaultDerivationCache,
  options: StructSnapshotOptions = {},
): StructSnapshot {
  const v7 = readWorkbenchDocumentOf(service)
  const document: ProjectDocumentV8 | null = v7.document
  // 尚未打开文档是**正常装配状态**，不是崩溃：客户端据此显示"没有打开"。
  const documentError: string | null = v7.error

  /**
   * 派生缓存键：文档刚读出来就紧跟着取修订号——两者之间没有 await，单线程下
   * 不可能插进一次编辑，所以"文档 ↔ revision"一定同源。
   */
  const revision = options.revision ?? readWorkbenchRevisionOf(service)
  const derivationKey: DerivationCacheKey | undefined =
    options.workspaceId === undefined || revision === undefined
      ? undefined
      : { workspaceId: options.workspaceId, revision }
  // 显式传入的派生实现优先；否则在 revision 模式下复用服务面的派生出口
  // （旧调用没有 revision 时两者都为空，行为不变）。
  const derive =
    options.derive ?? (derivationKey === undefined ? undefined : readWorkbenchDerivationOf(service))

  /**
   * 轴线采样：只在**有文档**时产出。坏轴线由 `axesGeometryOf` 跳过（一条坏
   * 曲线不能让整份快照 500）；采样实现见 `struct-axes-api.ts`。
   */
  let axesGeometry: readonly StructAxisGeometry[] | undefined
  if (document !== null) {
    try {
      axesGeometry = axesGeometryOf(document)
    } catch {
      axesGeometry = undefined
    }
  }

  let documentIssues: readonly DocumentIssue[] | undefined
  try {
    documentIssues = serializeDocumentIssues(service.documentIssues())
  } catch {
    // 与 document() 同因：尚未打开是正常装配状态；读不到就如实给 undefined，
    // 绝不补一个空数组冒充"文档没问题"。
    documentIssues = undefined
  }

  let analysisBlocked = true
  try {
    // 只有服务明确答 `false` 才允许分析；`undefined` / 非布尔同样是 fail-closed。
    // 这不是防御性编程的洁癖：服务面来自进程内插件，版本错配时方法可能不存在。
    const flag: unknown = service.analysisBlocked()
    analysisBlocked = flag === false ? false : true
  } catch {
    // 读不到分析禁令时按"禁止分析"处理：宁可让用户重新打开文档，也不误放求解。
    analysisBlocked = true
  }

  /**
   * 构件 → 单元的映射与派生 warning：**一次派生、同一份缓存**。
   *
   * 只在"有文档且可分析"时派生；读不到一律 `undefined`（不补空对象/空数组）。
   * 有 `(工作区, revision)` 时走进程级 revision 缓存（与 `/api/state` 共用）；
   * 没有 revision 的调用（脚本 / 测试替身）**不建第二套缓存**，直接现算一次。
   */
  let memberToElements: Readonly<Record<string, readonly number[]>> | undefined
  let nodeOrder: readonly number[] | undefined
  let derivationFingerprint: string | undefined
  let warnings: readonly DerivedWarning[] | undefined
  let derivationError: string | undefined
  if (document !== null && !analysisBlocked) {
    let summary: DerivedSummary | undefined
    if (derivationKey !== undefined) {
      summary = cache.summarize(document, derivationKey, derive)
      if (summary === undefined) derivationError = cache.errorOf(document, derivationKey, derive)
    } else {
      // 没有缓存键就只算这一次：旧实现用整份文档 JSON 当键（10 万构件命中
      // 仍要 193 ms 序列化），该模式已退役；这里不假装有缓存。
      try {
        summary = summarizeDerivation(StructModelStore.from(document).derive())
      } catch (error) {
        derivationError = messageOf(error)
      }
    }
    if (summary !== undefined) {
      derivationFingerprint = summary.fingerprint
      nodeOrder = summary.nodeOrder
      memberToElements = Object.fromEntries(
        [...summary.memberToElements].map(([memberId, elementIds]) => [
          String(memberId),
          [...elementIds],
        ]),
      )
      warnings = summary.warnings
    }
  }

  let run: SerializedAnalysisRun | undefined
  let resultError: string | null = null
  let rawRun: AnalysisRun | undefined
  try {
    rawRun = service.result()
  } catch (error) {
    resultError = messageOf(error)
  }
  // 完整性汇总（B-07）：由服务面按**当前模型声明**计数，口径与写进 run 的
  // `runSummary` 相同。读不到 / 没有结果时不编造。
  let runSummary: RunSummary | undefined
  if (rawRun !== undefined) {
    try {
      runSummary = service.runSummary?.()
    } catch {
      runSummary = undefined
    }
  }
  if (rawRun !== undefined) {
    try {
      const withSummary: AnalysisRun =
        runSummary === undefined
          ? rawRun
          : { ...rawRun, complete: runSummary.complete, runSummary }
      run = serializeAnalysisRun(withSummary, document ?? undefined)
    } catch (error) {
      // 结果存在但形状坏掉：如实报告，不给界面一份半截结果。
      resultError = messageOf(error)
      run = undefined
    }
  } else {
    // 没有一次性结果时，允许把**当前文档**的施工阶段结果投影到结果页。
    // 只读 `stagedResult()`：它自带阶段哈希绑定，文档改过后返回 undefined，
    // 不会把过期阶段结果当作当前结果。一次性结果与阶段结果仍是两个结果槽，
    // 这里只是展示层入口兼容。
    try {
      const staged = service.stagedResult?.()
      if (staged !== undefined) {
        const projection = projectStagedRun(staged, stagedCaseNamesOf(document ?? undefined))
        run = {
          ...serializeAnalysisRun(projection.run, document ?? undefined),
          stages: projection.stageNames,
        }
      }
    } catch (error) {
      // 阶段结果存在但无法投影成结果页口径：如实报告，不展示半截结果。
      resultError = messageOf(error)
      run = undefined
    }
  }

  let stale = true
  try {
    stale = service.stale === true
  } catch {
    // 读不出是否过期时按**过期**处理：宁可让用户重算，也不误信旧结果。
    stale = true
  }
  if (stale) {
    // 双保险：工作台契约里过期时 `result()` 已返回 undefined；万一实现同时
    // 给出结果与 stale，这里也不让任何一个数字流出（ADR-0017 §一）。
    // 过期与"从未求解"必须说清楚：工作台只在**有过结果**时才置 stale，
    // 所以这里可以如实告诉用户"旧结果已失效"，而不是笼统的"没有结果"。
    resultError ??= '结果已过期：当前文档派生出的 inputHash 与最近一次求解不一致，界面不显示旧数值。'
    run = undefined
  }
  if (run === undefined || stale) runSummary = undefined

  let checkSpecs: readonly SerializedCheckSpec[] | undefined
  try {
    checkSpecs = serializeCheckSpecs(service.checkSpecs())
  } catch {
    // 规格表读不到不影响模型与结果；按"未配置"处理，不编造通过。
    checkSpecs = undefined
  }

  let checks: readonly CheckResult[] | undefined
  let checksError: string | null = null
  if (run !== undefined && !stale) {
    try {
      checks = service.runChecks()
    } catch (error) {
      // 没有结果 / 结果过期时验算会拒绝——这是**正常装配状态**，不是崩溃。
      checksError = messageOf(error)
    }
  }

  return {
    document,
    documentError,
    documentIssues,
    ...(document === null ? {} : { sectionSummaries: definitionSummariesOf(document).sectionSummaries }),
    ...(axesGeometry === undefined ? {} : { axesGeometry }),
    warnings,
    analysisBlocked,
    ...(memberToElements === undefined ? {} : { memberToElements }),
    ...(nodeOrder === undefined ? {} : { nodeOrder }),
    ...(derivationFingerprint === undefined ? {} : { derivationFingerprint }),
    derivationError: derivationError ?? null,
    run,
    resultError,
    ...(runSummary === undefined ? {} : { runSummary }),
    stale,
    checkSpecs,
    checks,
    checksError,
  }
}
