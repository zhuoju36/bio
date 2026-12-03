/**
 * 文件页（Ribbon「文件」）四个**服务端响应**的纯逻辑。
 *
 * `server.ts` 是带顶层副作用的可执行入口（装配插件、探测 wasm、监听端口），
 * 测试不能 import 它——现有的 `struct-open.test.ts` 也是这么分工的：HTTP 帧留在
 * `server.ts`，真正决定状态码/响应头/响应体的函数放在这里，`node --test` 直接跑。
 *
 * 这里只做三件事，**不引入新的写路径**：
 *
 *  1. `GET  /api/struct/document.json`        读当前文档，拍成可下载 JSON；
 *  2. `POST /api/struct/document/open`        走既有 `open({ mode: 'editable' })`；
 *  3. `POST /api/struct/document/validate`    只校验，不改变工作台状态；
 *  4. `GET  /api/struct/export/{results,model}.csv` 读快照/文档 → CSV。
 *
 * 所有失败统一成 `{ error: { code, message, field } }`，message 是中文可操作文本。
 */

import type { DocumentIssue, ProjectDocument, ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
import { StructSpecializationRegistry, validateDocumentForOpen, validateProjectDocument } from '@building-in-one/bio-struct-analysis'
// 编排服务的类型住在 workbench；`import type` 运行时擦除，与 solve.ts 同一约定。
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { normalizeOpenDocument } from './document.ts'
import {
  contentDisposition,
  modelCsv,
  resultsCsv,
  safeFileName,
} from './export-csv.ts'
import type { StructSnapshotLike } from './export-csv.ts'
import { serializeDocumentIssues } from './struct-events.ts'
import { openRequest } from './struct-open.ts'
import type { OpenObserver } from './struct-open.ts'

/** 一个 HTTP 响应：`server.ts` 只负责 `writeHead(status, headers).end(body)`。 */
export interface ApiResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

/** 统一错误码：请求体不是 JSON。 */
const INVALID_JSON = 'invalid-json'

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function jsonResponse(status: number, payload: unknown): ApiResponse {
  return {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
    body: JSON.stringify(payload),
  }
}

/** 统一错误体 `{ error: { code, message, field } }`（field 必填，便于界面定位）。 */
export function errorResponse(
  status: number,
  code: string,
  message: string,
  field: string,
): ApiResponse {
  return jsonResponse(status, { error: { code, message, field } })
}

function csvResponse(fileName: string, csv: string): ApiResponse {
  return {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': contentDisposition(fileName, 'download.csv'),
      'cache-control': 'no-store',
    },
    body: csv,
  }
}

/** 下载 JSON 时文件名后缀：`.bio.json` 标明这是 BiO 的工程文档，不是任意 JSON。 */
const DOCUMENT_SUFFIX = '.bio.json'

/* ─────────────────────────── 当前文档下载 ─────────────────────────── */

/**
 * `GET /api/struct/document.json`。
 *
 * 没有打开文档时 409（请求本身合法，只是此刻没有内容）。文件名按文档名清洗：
 * 中文名通过 RFC 5987 的 `filename*` 传给浏览器，ASCII 兜底放在 `filename=`，
 * 否则 Node 会因为 HTTP 头里出现中文直接抛 `ERR_INVALID_CHAR`。
 */
export function documentJsonResponse(
  document: ProjectDocument | ProjectDocumentV7 | null | undefined,
): ApiResponse {
  if (document === null || document === undefined) {
    return errorResponse(
      409,
      'document-missing',
      '还没有打开文档，无法下载：请先打开一个工作区，或调用 POST /api/struct/document/open。',
      'document',
    )
  }
  let body: string
  try {
    // 缩进 2 空格：下载下来的文件首先是要被人打开核对的，不是机读缓存。
    body = JSON.stringify(document, null, 2)
  } catch (error) {
    return errorResponse(
      422,
      'document-not-serializable',
      `当前文档无法序列化成 JSON：${messageOf(error)}。文档内容可能损坏，请按问题清单修正后再下载。`,
      'document',
    )
  }
  const fileName = `${safeFileName(document.name, 'model')}${DOCUMENT_SUFFIX}`
  return {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': contentDisposition(fileName, `model${DOCUMENT_SUFFIX}`),
      'cache-control': 'no-store',
    },
    body,
  }
}

/* ─────────────────────────── 打开 / 校验 ─────────────────────────── */

/** 从请求体里取 `document`：允许 JSON 对象，也允许"一段 JSON 文本"。 */
function parseDocumentField(
  bodyText: string,
): { ok: true; document: unknown } | { ok: false; response: ApiResponse } {
  let payload: unknown
  try {
    payload = bodyText.trim() === '' ? {} : JSON.parse(bodyText)
  } catch {
    return {
      ok: false,
      response: errorResponse(
        400,
        INVALID_JSON,
        '请求体不是合法 JSON；请发送 { "document": <文档对象或文档 JSON 文本> }。',
        'body',
      ),
    }
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return {
      ok: false,
      response: errorResponse(
        400,
        'invalid-body',
        '请求体必须是 JSON 对象，形如 { "document": <文档> }；数组或标量无法解释。',
        'body',
      ),
    }
  }
  let document = (payload as Record<string, unknown>)['document']
  if (typeof document === 'string') {
    // 文件页的「打开」可能直接把用户选中的文件文本塞进 document：先做一次
    // JSON 解析，解析不了就是"文件内容不是 JSON"，而不是"文档结构坏了"。
    try {
      document = JSON.parse(document)
    } catch {
      return {
        ok: false,
        response: errorResponse(
          400,
          INVALID_JSON,
          'document 字段是字符串，但不是合法 JSON；请检查文件是否被截断或选了非 JSON 文件。',
          'document',
        ),
      }
    }
  }
  return { ok: true, document }
}

/** 从 openRequest 的错误文本里取稳定错误码（消息前缀就是 code，见 document.ts）。 */
function openErrorCode(message: string): string {
  if (message.startsWith('document-malformed')) return 'document-malformed'
  if (message.startsWith('format-version-unsupported')) return 'format-version-unsupported'
  if (message.includes('缺少 document')) return 'document-missing'
  return 'open-rejected'
}

/**
 * `POST /api/struct/document/open`。
 *
 * 固定用 `mode: 'editable'`：文件页的「打开」是编辑入口，坏文档要能进编辑器修
 * （与既有 `/api/struct/open` 的宽松打开约定一致）。
 *
 * 状态码：
 *  - 200：打开成功。内容层 error 也在这里，`analysisBlocked: true` + `issues`；
 *  - 400：请求不可解释（缺 document / 非法 JSON / 版本门拒绝 / 文件层 error）。
 */
export function documentOpenResponse(
  service: StructAnalysisService,
  bodyText: string,
  observer: OpenObserver = {},
): ApiResponse {
  const parsed = parseDocumentField(bodyText)
  if (!parsed.ok) return parsed.response
  if (parsed.document === undefined) {
    return errorResponse(
      400,
      'document-missing',
      '缺少 document：请在请求体里给出文档对象，或把文档 JSON 文本放进 document 字段。',
      'document',
    )
  }

  const attempt = openRequest(service, { document: parsed.document, mode: 'editable' }, observer)
  if (!attempt.ok) {
    // 文档层判定全交给服务；HTTP 层只把失败原因折成统一错误体。
    // 同时保留 `issues`：`error.message` 是给人看的一行话，issues 才能定位字段。
    return jsonResponse(400, {
      error: {
        code: openErrorCode(attempt.error),
        message: attempt.error,
        field: 'document',
      },
      issues: attempt.issues,
    })
  }

  return jsonResponse(200, {
    ok: true,
    issues: attempt.issues,
    analysisBlocked: attempt.analysisBlocked,
    ...(attempt.migratedFrom === undefined ? {} : { migratedFrom: attempt.migratedFrom }),
  })
}

/**
 * 只校验、不打开：给「另存为」一个"落盘前先看问题"的入口。
 *
 * 校验器用**空特化注册表**，与"打开那一刻凭什么判定能不能分析"同口径
 * （见 `struct-open.ts` 的两个问题清单说明）。它不会调用 `service.open`，
 * 因此不会替换当前文档、不发事件、不留撤销点。
 *
 * 版本门与打开一致：非 v4 显式拒绝；旧版本由
 * 校验器给出 `format-version-unsupported`，仍然 200（校验本身就是一次成功回答）。
 */
export interface DocumentValidationResult {
  readonly ok: boolean
  readonly issues: readonly DocumentIssue[]
  /** 来源版本（v4 起恒为 undefined；兼容位，P3 删除）。 */
  readonly migratedFrom?: 4 | 5
}

export function validateDocumentRequest(raw: unknown): DocumentValidationResult {
  const reportOf = (document: unknown): DocumentValidationResult => {
    // 断言说明：入参来自请求体，运行时形状不可信；`validateProjectDocument`
    // 的契约正是"接受畸形输入、报问题而不抛异常"，断言只用于过类型检查。
    const report = validateProjectDocument(document as unknown as ProjectDocument, {
      specializations: new StructSpecializationRegistry(),
    })
    return { ok: report.ok, issues: serializeDocumentIssues(report.issues) }
  }

  try {
    // v7 是当前格式；v4 / v5 / v6 旧文件先一次性迁移，再用打开路径的校验器
    // （v7 + v6 投影合并去重）给出问题清单。
    const loaded = normalizeOpenDocument(raw)
    const issues = validateDocumentForOpen(loaded.document)
    return {
      ok: !issues.some((issue) => issue.severity === 'error'),
      issues: serializeDocumentIssues(issues),
      ...(loaded.migratedFrom === undefined ? {} : { migratedFrom: loaded.migratedFrom }),
    }
  } catch {
    // 版本门就拒绝了：对**原始值**校验以给出具体问题（非对象 → document-malformed，
    // 版本不对 → format-version-unsupported），而不是只剩一句"打不开"。
    return { ...reportOf(raw), ok: false }
  }
}

/** `POST /api/struct/document/validate`：永远 200，`ok` 表示有没有 error 级问题。 */
export function documentValidateResponse(bodyText: string): ApiResponse {
  const parsed = parseDocumentField(bodyText)
  if (!parsed.ok) return parsed.response
  if (parsed.document === undefined) {
    return errorResponse(
      400,
      'document-missing',
      '缺少 document：请在请求体里给出要校验的文档对象，或把文档 JSON 文本放进 document 字段。',
      'document',
    )
  }
  const result = validateDocumentRequest(parsed.document)
  return jsonResponse(200, {
    ok: result.ok,
    issues: result.issues,
  })
}

/* ─────────────────────────── 导出 ─────────────────────────── */

/** 结果导出失败码 → HTTP 状态：没内容 409，请求参数错 400，模型坏 422。 */
function resultErrorStatus(code: string): number {
  if (code === 'no-document' || code === 'no-result' || code === 'result-stale') return 409
  if (code === 'derive-failed') return 422
  return 400
}

/**
 * `GET /api/struct/export/results.csv?case=<name>`。
 *
 * 快照由 `server.ts` 用 `buildStructSnapshot` 拍（只读、不求解）；本函数只做
 * CSV 生成与状态码映射。文件名带工况名，多个工况各下一份不会互相覆盖。
 */
export function resultsCsvResponse(snapshot: StructSnapshotLike, caseName: string): ApiResponse {
  const result = resultsCsv(snapshot, caseName)
  if (!result.ok) {
    return jsonResponse(resultErrorStatus(result.error.code), { error: result.error })
  }
  const base = safeFileName(snapshot.document?.name ?? 'model', 'model')
  const fileName =
    caseName === ''
      ? `${base}-results.csv`
      : `${base}-results-${safeFileName(caseName, 'case')}.csv`
  return csvResponse(fileName, result.csv)
}

/** `GET /api/struct/export/model.csv`：当前文档的结点/构件/荷载表。 */
export function modelCsvResponse(
  document: ProjectDocumentV7 | null | undefined,
): ApiResponse {
  if (document === null || document === undefined) {
    return errorResponse(
      409,
      'document-missing',
      '还没有打开文档，无法导出模型表：请先打开一个工作区，或调用 POST /api/struct/document/open。',
      'document',
    )
  }
  let csv: string
  try {
    csv = modelCsv(document)
  } catch (error) {
    return errorResponse(
      422,
      'export-failed',
      `导出模型表失败：${messageOf(error)}；请先按问题清单修正文档再导出。`,
      'document',
    )
  }
  return csvResponse(`${safeFileName(document.name, 'model')}.csv`, csv)
}
