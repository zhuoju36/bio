/**
 * `POST /api/struct/open` 的**服务端逻辑**（与 HTTP 分开，便于直接测试）。
 *
 * 为什么需要这个入口：`workbench.open(document, { mode: 'editable' })` 已经能
 * 宽松打开坏文档（打开、禁止分析、可编辑修复），但演示 web 只有 `/api/solve`
 * 一个打开入口，而**求解必须严格**。于是 `analysisBlocked` 在传输层做完了却被
 * 堵在门外：用户拿不到 `editable` 打开，也就永远看不到"只能编辑"的界面。
 *
 * ## 两个问题清单，不能互相代替
 *
 * 响应里同时给两个口径（ADR-0017 §一、workbench `open` 的说明）：
 *
 * | 字段 | 口径 | 回答 |
 * |---|---|---|
 * | `issues` | 打开决策：**打开时刻**的宿主特化注册表 | 打开那一刻凭什么判定"能不能分析" |
 * | `documentIssues` | 展示：**当前** profile 注入的特化注册表 | 这份文档现在有哪些问题 |
 *
 * 两者在打开时共用同一张宿主注册表；差异只来自打开后的注册表变化
 * （特化插件后装/卸载）或编辑：`documentIssues` 按当前注册表重算，而
 * `analysisBlocked` 是打开那一刻的快照。把 `analysisBlocked` 算成
 * "`documentIssues` 里有没有 error" 会让后装插件误改打开判定；反过来用
 * 打开时的清单做展示，又会吞掉后装插件才解释得了的 error。
 *
 * `issues` 优先复用服务在 `open` 时已经算过的 `openIssues()`（同一份宿主注册表
 * 决策清单）；服务实现不提供该出口、或读取失败时才在这里按调用方传入的
 * 宿主注册表重新校验（未传时为兼容无工作台 profile 使用空注册表）。
 * 这里**只做诊断**，不参与判定：能不能打开、`analysisBlocked` 是什么，一律由
 * `service.open` / `service.analysisBlocked()` 决定——两份判定迟早分叉。
 *
 * ## 失败也带 issues
 *
 * 文档打不开时（内容层 error 的 strict、文件层 error、版本不受支持、根不是对象），
 * 400 响应里的 `issues` 仍要能指出"哪里坏了"。它来自对**待打开文档**的校验，
 * 而不是从错误消息里解析——消息格式一改，解析就静默失配。
 */

import type {
  DocumentRegistries,
  DocumentIssue,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { validateDocumentForOpen, validateProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
// 编排服务面的类型住在 workbench；`import type` 运行时被擦除，
// 与 solve.ts 同一条约定：只表达"我要的是编排服务"，不引入运行时依赖。
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { normalizeOpenDocument } from './document.ts'
import { serializeDocumentIssues } from './struct-events.ts'

/** 打开模式。缺省 `strict`；未知值不猜，由 HTTP 层转成 400。 */
export type OpenMode = 'strict' | 'editable'

/**
 * `POST /api/struct/open` 的请求体（**运行时不可信**）。
 *
 * `mode` 故意收成 `unknown`：它来自 JSON，可能是数字 / 数组 / 未知字符串。
 * 先校验再传给服务，而不是用一个类型断言把"未知值"硬说成两档之一。
 */
export interface OpenRequestBody {
  readonly document?: unknown
  readonly mode?: unknown
  /**
   * 这份文档属于哪个工作区（可选）。
   *
   * `openRequest` 不用它做任何判定；HTTP 层读出来交给 `DocumentSession`，
   * 让 `/api/state` 与 `/api/workspace/save` 知道"工作台里现在打开的是哪个
   * 工作区"。没有它时旧行为不变（夹具按 guid 认，其它文档沿用上一次归属）。
   * 类型是 `unknown`：它来自 JSON，由 HTTP 层校验后再用。
   */
  readonly workspace?: unknown
  /**
   * 是否让服务端按 `workspace` 读取磁盘项目的正文（客户端不再上传 `document`）。
   *
   * 只对磁盘工作区生效；夹具/生成文档每次打开都必须是 `/api/state` 的那一份，
   * 仍由客户端上传。`openRequest` 不读这个字段，HTTP 层在调用它之前把正文
   * 解析成 `document`；读到非磁盘工作区时返回 400，由客户端回退到原上传路径。
   *
   * 类型是 `unknown`：它来自 JSON，只有显式 `true` 才启用。
   */
  readonly fromWorkspace?: unknown
}

/** 打开成功。`ok: true` 让调用方（与测试）不必用 HTTP 状态码做判别。 */
export interface OpenSuccess {
  readonly ok: true
  readonly mode: OpenMode
  /**
   * 当前文档是否"只能编辑、不能分析"（与 `service.analysisBlocked()` 同值）。
   *
   * 只有服务明确答 `false` 才允许分析；读不到 / 非布尔一律 `true`（fail-closed）。
   * 这与快照、事件两条通道同一规则：宁可让用户重新打开文档，也不误放求解。
   */
  readonly analysisBlocked: boolean
  /** 打开决策口径的问题清单（打开时刻的宿主特化注册表快照）。 */
  readonly issues: readonly DocumentIssue[]
  /** 展示口径的问题清单（当前 workbench 注入的特化注册表）。 */
  readonly documentIssues: readonly DocumentIssue[]
}

/** 打开失败：请求不可解释、文件层 error、或 strict 下存在内容层 error。 */
export interface OpenFailure {
  readonly ok: false
  /** 可操作原因；与 `/api/solve` 一样直接透出服务给的错误消息。 */
  readonly error: string
  /**
   * 能解析出来的问题清单；请求本身不合格（缺 `document`、`mode` 未知）时为空。
   *
   * 空数组只表示"没有可报告的条目"，**不是**"文档没问题"：`ok: false` 已经
   * 说明这次打开被拒绝了。
   */
  readonly issues: readonly DocumentIssue[]
}

export type OpenAttempt = OpenSuccess | OpenFailure

/**
 * 打开成功的**旁路观察者**。
 *
 * 服务端要拿"已经过版本门、真正交给工作台的那份文档"做两件事：登记工作区归属、
 * 记一个撤销点（见 `current-document.ts` 的 `DocumentSession`）。让它把文档再读
 * 一遍（`document()` 是深副本）既浪费又容易读到"打开之后又被换掉"的版本，所以
 * 在 `open` 成功的那一刻交出去。
 *
 * 观察者**不参与打开判定**：它抛错不影响已经成功的打开（只记日志），否则一次
 * 记账失败会让用户看到"文档打不开"——而实际上文档已经打开了。
 */
export interface OpenObserver {
  /** 打开成功后调用，参数是 `POST /api/struct/open` 实际交给工作台的文档。 */
  readonly opened?: (document: ProjectDocumentV8) => void
}

/** 任意异常 → 可显示的一行文本（`String` 对畸形对象可能抛）。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 安全地写出未知值（JSON 不可表示的对象退回类型名，不抛）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/**
 * 校验请求里的 `mode`。
 *
 * 只认 `'strict'` / `'editable'`；缺省 `'strict'`。未知值**不静默当 strict**：
 * 调用方以为传了 `editable` 却拿到严格打开，失败消息会指向"文档坏了"，而真正
 * 的问题是模式拼错了——这种静默降级正是要避免的。
 */
function parseMode(raw: unknown): OpenMode | undefined {
  if (raw === undefined) return 'strict'
  return raw === 'strict' || raw === 'editable' ? raw : undefined
}

/**
 * 打开决策口径的问题清单。
 *
 * 与 `StructModelStore.open` 内部调用 `validateProjectDocument` 时用同一组参数
 * （宿主装配的特化注册表由调用方传入；未传时沿用空注册表，兼容旧调用）；
 * 校验器承诺不抛异常，所以畸形文档也会得到 `document-malformed` 一类条目，
 * 而不是让 400 响应失去诊断信息。
 */
function collectDecisionIssues(
  raw: unknown,
  registries?: DocumentRegistries,
): readonly DocumentIssue[] {
  // 非对象直接交给 v7 校验器报 `document-malformed`：`validateDocumentForOpen`
  // 会先读 `formatVersion` 判版本，对 null / 数组会抛（它不是畸形输入入口）。
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return validateProjectDocumentV8(raw as unknown as ProjectDocumentV8).issues
  }
  // 版本门本身也要进 issues：v8 及更早不再是"内容有问题的文档"，而是
  // 打开路径根本不接受的格式；只跑内容校验会把它们报成一堆字段级 warning。
  try {
    normalizeOpenDocument(raw)
  } catch (error) {
    return [
      {
        code: 'format-version-unsupported',
        severity: 'error',
        message: messageOf(error),
      },
    ]
  }
  // 断言说明：入参来自请求体，运行时形状不可信；两个校验器的契约正是
  // "接受畸形输入、报问题而不抛异常"，所以这里不需要先证明它是哪个版本——
  // 断言只用于过类型检查，不改变运行时的守卫行为。
  // 打开边界要同时看 v7 契约与仍只有 v6 实现的内容层规则（材料 E、荷载 /
  // 工况 / 组合等）；只跑 v7 校验器会让这些 error 在 issues 里消失。
  return validateDocumentForOpen(raw as unknown as ProjectDocumentV8, registries)
}

/**
 * 处理一次打开请求。
 *
 * 步骤与 `/api/solve` 的输入解析对齐：先过版本门（v1 自动升级、其它版本显式
 * 拒绝），再交给 `service.open(document, { mode })`。**只调用一次 open**：
 * 先严格试、失败再宽松试会让服务状态取决于尝试顺序，也会让事件发两次。
 *
 * 失败一律返回 `ok: false`（由 HTTP 层转 400），但**不吞**服务给出的原因。
 */
export function openRequest(
  service: StructAnalysisService,
  request: OpenRequestBody,
  observer: OpenObserver = {},
  registries?: DocumentRegistries,
): OpenAttempt {
  const mode = parseMode(request.mode)
  if (mode === undefined) {
    return {
      ok: false,
      error:
        `打开模式 ${describeValue(request.mode)} 不受支持；` +
        "可用值：'strict'（缺省，存在 error 时拒绝）与 'editable'（允许打开坏文档、禁止分析）。",
      issues: [],
    }
  }

  if (request.document === undefined) {
    return {
      ok: false,
      error:
        '缺少 document：请把 ProjectDocument 放在请求体的 document 字段' +
        '（打开/编辑入口与求解入口一样，打开的是文档，不是 IR）。',
      issues: [],
    }
  }

  // 版本门：接受当前 v10，v9 经 `normalizeOpenDocument` 唯一迁移为 v10
  // （ADR-0099）；v8 及更早不再支持读取，会给出可操作的
  // `format-version-unsupported`。
  let loaded: ProjectDocumentV8
  try {
    loaded = normalizeOpenDocument(request.document)
  } catch (error) {
    return {
      ok: false,
      error: messageOf(error),
      // 文档还没通过版本门：校验**原始请求值**来给出诊断（非对象 / 版本不对
      // 会分别得到 document-malformed / format-version-unsupported）。
      issues: serializeDocumentIssues(collectDecisionIssues(request.document, registries)),
    }
  }

  try {
    service.open(loaded, { mode })
  } catch (error) {
    // strict 下的内容层 error、以及**两档都拒绝**的文件层 error 都走这里。
    // 前者能否改成 200 由服务决定，HTTP 层不按 code 数量替它判断。
    return {
      ok: false,
      error: messageOf(error),
      issues: serializeDocumentIssues(collectDecisionIssues(loaded, registries)),
    }
  }

  // 打开已经成功：把实际交给工作台的文档交给旁路观察者（归属/撤销点记账）。
  // 记账口径与工作台一致是 **v7**：读 `document()`（服务面返回 v7 深副本），
  // 而不是把刚 POST 进来的原文递出去。记账失败不能反过来否定一次成功的打开——
  // 文档已经在工作台里了。
  if (observer.opened !== undefined) {
    try {
      observer.opened(service.document())
    } catch (error) {
      console.error('[bio-demo] 打开文档后的会话记账失败', error)
    }
  }

  // 打开成功后才读两个只读出口：`documentIssues()` 在"从未 open"时会抛，
  // 而这里已经确认 open 成功，所以直接读；展示口径由服务给出，不在这里重算。
  let analysisBlocked = true
  try {
    analysisBlocked = service.analysisBlocked() === false ? false : true
  } catch {
    // 服务面来自进程内插件，版本错配时方法可能不存在：一律按"禁止分析"。
    analysisBlocked = true
  }

  // 决策口径的清单服务已经算过：优先复用，避免同一 revision 再跑一次整份
  // 文档校验（大文档约秒级）。不提供 / 读取失败时才退回重新校验。
  let issues: readonly DocumentIssue[]
  if (typeof service.openIssues === 'function') {
    try {
      issues = serializeDocumentIssues(service.openIssues())
    } catch (error) {
      console.warn('[bio-demo] 读取打开决策清单失败，回退重新校验：', error)
      issues = serializeDocumentIssues(collectDecisionIssues(loaded, registries))
    }
  } else {
    issues = serializeDocumentIssues(collectDecisionIssues(loaded, registries))
  }

  return {
    ok: true,
    mode,
    analysisBlocked,
    issues,
    documentIssues: serializeDocumentIssues(service.documentIssues()),
  }
}
