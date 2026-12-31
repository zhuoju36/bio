/**
 * 文件页（Ribbon「文件」）的**服务端响应**纯逻辑。
 *
 * `server.ts` 是带顶层副作用的可执行入口（装配插件、探测 wasm、监听端口），
 * 测试不能 import 它——现有的 `struct-open.test.ts` 也是这么分工的：HTTP 帧留在
 * `server.ts`，真正决定状态码/响应头/响应体的函数放在这里，`node --test` 直接跑。
 *
 * 1. `GET  /api/struct/document.json`        读当前文档，拍成可下载 JSON；
 * 2. `POST /api/struct/document/open`        走既有 `open({ mode: 'editable' })`；
 * 3. `POST /api/struct/document/validate`    只校验，不改变工作台状态；
 * 4. `POST /api/struct/document/save`        M2：写回文件 / 磁盘项目（可选 `sink`）；
 * 5. `POST /api/struct/document/save-as`     M2：复制换新 guid 后写盘 / 下载；
 * 6. `GET  /api/struct/export/{results,model}.csv` 读快照/文档 → CSV。
 *
 * 所有失败统一成 `{ error: { code, message, field } }`，message 是中文可操作文本。
 */

import { newGuid } from '@building-in-one/bio-core'
import type {
  DocumentIssue,
  DocumentRegistries,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { validateDocumentForOpen, validateProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
// 编排服务的类型住在 workbench；`import type` 运行时擦除，与 solve.ts 同一约定。
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import type { DocumentIdentity, DocumentSession } from './current-document.ts'
import { normalizeOpenDocument } from './document.ts'
import {
  contentDisposition,
  modelCsv,
  resultsCsv,
  safeFileName,
} from './export-csv.ts'
import type { StructSnapshotLike } from './export-csv.ts'
import type { FileCapabilities, FileSink, FileSourceError } from './file-source.ts'
import { resolveFileSink, writeFileSink } from './file-source.ts'
import { serializeDocumentIssues } from './struct-events.ts'
import { openRequest } from './struct-open.ts'
import type { OpenObserver } from './struct-open.ts'
import type { WorkspaceSaveResult } from './workspace-save.ts'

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

/**
 * 文档的唯一序列化：缩进 2 空格。
 *
 * 下载、保存回原文件、另存为写盘**共用这一份**——"保存出来的字节 = 下载到的
 * 字节"由它保证。缩进是为了让人打开文件就能核对，不是机读缓存。
 */
export function serializeDocumentText(document: ProjectDocumentV8): string {
  return JSON.stringify(document, null, 2)
}

/** 文档下载 / 另存为的文件名（清洗后 + `.bio.json`）。 */
function documentFileName(document: ProjectDocumentV8): string {
  return `${safeFileName(document.name, 'model')}${DOCUMENT_SUFFIX}`
}

/* ─────────────────────────── 当前文档下载 ─────────────────────────── */

/**
 * `GET /api/struct/document.json`。
 *
 * 没有打开文档时 409（请求本身合法，只是此刻没有内容）。文件名按文档名清洗：
 * 中文名通过 RFC 5987 的 `filename*` 传给浏览器，ASCII 兜底放在 `filename=`，
 * 否则 Node 会因为 HTTP 头里出现中文直接抛 `ERR_INVALID_CHAR`。
 */
export function documentJsonResponse(
  document: ProjectDocumentV8 | null | undefined,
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
    body = serializeDocumentText(document)
  } catch (error) {
    return errorResponse(
      422,
      'document-not-serializable',
      `当前文档无法序列化成 JSON：${messageOf(error)}。文档内容可能损坏，请按问题清单修正后再下载。`,
      'document',
    )
  }
  const fileName = documentFileName(document)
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
  registries?: DocumentRegistries,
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

  const attempt = openRequest(
    service,
    { document: parsed.document, mode: 'editable' },
    observer,
    registries,
  )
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
  })
}

/**
 * `POST /api/struct/document/open` 的 `{ source }` 形态（M0）。
 *
 * `text` 是服务端从文件读到的**项目 JSON 文本**（上传或本机路径都一样）。
 * 折成 `{ document: "<JSON 文本>" }` 后调用同一个 {@link documentOpenResponse}：
 * parse → validate → open 只有一条路径，不存在"路径来源绕开校验"。
 *
 * 文件内容不是 JSON 时，`documentOpenResponse` 会给出稳定 `invalid-json`
 * （与客户端直接上传坏文件同一句可操作文案）。
 */
export function documentOpenFromSourceResponse(
  service: StructAnalysisService,
  text: string,
  observer: OpenObserver = {},
  registries?: DocumentRegistries,
): ApiResponse {
  return documentOpenResponse(service, JSON.stringify({ document: text }), observer, registries)
}

/**
 * 只校验、不打开：给「另存为」一个"落盘前先看问题"的入口。
 *
 * 校验器使用调用方传入的宿主特化注册表（未传时为空注册表），与"打开那一刻
 * 凭什么判定能不能分析"同口径（见 `struct-open.ts` 的两个问题清单说明）。
 * 它不会调用 `service.open`，
 * 因此不会替换当前文档、不发事件、不留撤销点。
 *
 * 版本门与打开一致：接受当前 v10 与可迁移的 v9；v8 及更早由校验器给出
 * `format-version-unsupported`，仍然 200（校验本身就是一次成功回答）。
 */
export interface DocumentValidationResult {
  readonly ok: boolean
  readonly issues: readonly DocumentIssue[]
}

export function validateDocumentRequest(
  raw: unknown,
  registries?: DocumentRegistries,
): DocumentValidationResult {
  let document: ProjectDocumentV8
  try {
    // 接受当前 v10 与可迁移的 v9（版本门）；后续校验器/注册表的异常不能在这里被当成版本问题。
    document = normalizeOpenDocument(raw)
  } catch {
    // 版本门就拒绝了：对**原始值**跑 v8 校验以给出具体问题（非对象 → document-malformed，
    // 版本不对 → format-version-unsupported），而不是只剩一句"打不开"。
    const report = validateProjectDocumentV8(raw as ProjectDocumentV8)
    return { ok: false, issues: serializeDocumentIssues(report.issues) }
  }
  const issues = validateDocumentForOpen(document, registries)
  return {
    ok: !issues.some((issue) => issue.severity === 'error'),
    issues: serializeDocumentIssues(issues),
  }
}

/** `POST /api/struct/document/validate`：永远 200，`ok` 表示有没有 error 级问题。 */
export function documentValidateResponse(
  bodyText: string,
  registries?: DocumentRegistries,
): ApiResponse {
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
  const result = validateDocumentRequest(parsed.document, registries)
  return jsonResponse(200, {
    ok: result.ok,
    issues: result.issues,
  })
}

/* ─────────────────────── 保存 / 另存为（M2） ─────────────────────── */

/** `sink` 解析 / 写盘失败 → 统一错误帧（`field:'sink'`）。 */
function sinkFailure(error: FileSourceError): ApiResponse {
  return errorResponse(error.status, error.code, error.message, 'sink')
}

/** 文档缺失时保存端点的 409（与 `document.json` 同一句可操作文案）。 */
function documentMissingForSave(action: string): ApiResponse {
  return errorResponse(
    409,
    'document-missing',
    `还没有打开文档，无法${action}：请先打开一个工作区或文件，或调用 POST /api/struct/document/open。`,
    'document',
  )
}

/** 序列化失败（循环引用 / 畸形值）→ 422，不写盘。 */
function documentNotSerializable(error: unknown): ApiResponse {
  return errorResponse(
    422,
    'document-not-serializable',
    `当前文档无法序列化成 JSON：${messageOf(error)}。文档内容可能损坏，请按问题清单修正后再保存。`,
    'document',
  )
}

/** 写盘成功后的成功帧：`identity` 是**写完之后**的身份（file 已切到新路径）。 */
function savedFrame(
  written: { readonly savedPath?: string; readonly bytes: number; readonly overwrote?: boolean; readonly warning?: string },
  session: DocumentSession,
): ApiResponse {
  const identity = session.documentIdentity()
  return jsonResponse(200, {
    ok: true,
    saved: true,
    savedPath: written.savedPath,
    bytes: written.bytes,
    ...(identity === null ? {} : { identity }),
    ...(written.overwrote === true ? { overwrote: true } : {}),
    ...(written.warning === undefined ? {} : { warning: written.warning }),
  })
}

/** 没有文件身份、也不是磁盘项目 → 400 `save-target-unknown`（客户端据此提示先另存为）。 */
function saveTargetUnknown(message: string): ApiResponse {
  return errorResponse(400, 'save-target-unknown', message, 'document')
}

/**
 * `POST /api/struct/document/save`（M2）：把当前文档写回它**自己的**目标。
 *
 * 判定顺序（与产品语义一致）：
 *
 *  1. **有 `{sink:{kind:'path'}}`**：序列化当前文档 → `writeFileSink` 原子写 →
 *     成功后把身份切到该路径（「保存到本机路径」= 这份文档从此有了文件目标）；
 *     `overwrite:false` 撞已存在文件按 M1 口径 400 `file-sink-invalid`。
 *  2. **没有 sink（或 `{kind:'download'}`）**：
 *     - `identity.kind === 'file'` → 写回 `sourcePath`（同一套原子写）；
 *     - `identity.kind === 'workspace'` → 调 `saveWorkspaceDocument`（行为不变：
 *       是磁盘项目就写 `project.json`，不是就 `not-workspace-project`）；
 *     - 都不是 → 400 `save-target-unknown`（客户端提示先打开 / 另存为）。
 *
 * 失败**不降级**：写盘失败原样回错误码（权限 / 越界 / 磁盘满），不偷偷改成下载。
 * 求解中 / 锁定态的拦截在路由层（与 `/api/workspace/save` 同一约定）。
 */
export async function documentSaveResponse(options: {
  readonly document: ProjectDocumentV8 | null | undefined
  readonly session: DocumentSession
  readonly sink: unknown
  readonly capabilities: FileCapabilities
  readonly maxBytes?: number
  /** M3：保存路径落在已登记的磁盘项目目录内时，同时合并 workspaceId。 */
  readonly workspaceIdForPath?: (path: string) => string | undefined
  /** 磁盘项目的保存实现（`server.ts` 注入 `saveWorkspaceDocument`）。 */
  readonly saveWorkspace?: () => WorkspaceSaveResult
}): Promise<ApiResponse> {
  if (options.document === null || options.document === undefined) {
    return documentMissingForSave('保存')
  }
  let text: string
  try {
    text = serializeDocumentText(options.document)
  } catch (error) {
    return documentNotSerializable(error)
  }
  const parsedSink = resolveFileSink(options.sink)
  if (parsedSink.ok !== true) return sinkFailure(parsedSink.error)
  const sink = parsedSink.sink
  const bytes = new Uint8Array(Buffer.from(text, 'utf8'))
  const writeTo = (target: FileSink) =>
    writeFileSink(target, bytes, {
      capabilities: options.capabilities,
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    })

  // 1. 显式路径目标：写到哪，身份就在哪。
  if (sink !== undefined && sink.kind === 'path') {
    const written = await writeTo(sink)
    if (written.ok !== true) return sinkFailure(written.error)
    const savedPath = written.savedPath ?? sink.path
    options.session.noteSavedFile(savedPath, undefined, options.workspaceIdForPath?.(savedPath))
    return savedFrame(written, options.session)
  }

  // 2. 无目标：按身份决定写回哪里。
  const identity = options.session.documentIdentity()
  if (identity !== null && identity.kind === 'file' && typeof identity.path === 'string') {
    const written = await writeTo({ kind: 'path', path: identity.path })
    if (written.ok !== true) return sinkFailure(written.error)
    const savedPath = written.savedPath ?? identity.path
    options.session.noteSavedFile(
      savedPath,
      identity.name,
      options.workspaceIdForPath?.(savedPath),
    )
    return savedFrame(written, options.session)
  }
  if (identity !== null && identity.kind === 'workspace' && options.saveWorkspace !== undefined) {
    const outcome = options.saveWorkspace()
    if (!outcome.ok) {
      return errorResponse(
        outcome.status,
        outcome.code,
        outcome.message,
        outcome.field ?? 'document',
      )
    }
    if (!outcome.saved) {
      return saveTargetUnknown(
        `当前文档属于工作区 ${identity.workspaceId ?? ''}，但它不是磁盘项目，没有可写回的文件；` +
          '请用「另存为」保存到本机路径或下载。',
      )
    }
    const savedIdentity = options.session.documentIdentity() ?? identity
    return jsonResponse(200, {
      ok: true,
      saved: true,
      savedPath: outcome.path,
      path: outcome.path,
      bytes: bytes.byteLength,
      identity: savedIdentity,
    })
  }
  return saveTargetUnknown(
    identity === null
      ? '当前文档没有保存目标：请先打开一个磁盘项目或文件，或用「另存为」选择本机路径 / 下载。'
      : `当前文档属于工作区 ${identity.workspaceId ?? ''}，但它不是磁盘项目，没有可写回的文件；` +
          '请用「另存为」保存到本机路径或下载。',
  )
}

/**
 * `POST /api/struct/document/save-as`（M2）：复制当前文档 → 新 guid → 写盘 / 下载。
 *
 * - `sink.path`：写盘（原子）→ 成功后身份切到新路径；原文件一个字节不动；
 * - `sink.download`：回 `{ok:true,bytesBase64,filename,newGuid}`，由客户端下载；
 *   服务端不写盘，身份也不变（下载态客户端拿不到本机路径，见契约文档"已知限制"）；
 * - `sink` 缺失 → 400 `file-sink-invalid`（另存为必须说明目标）。
 *
 * 校验沿用 `validateProjectDocumentV8`：有 error 级问题 → 400 `document-invalid`，
 * **不写盘**。`allowIssues:true` 是客户端在用户确认「仍然保存」后的显式覆盖
 * （与既有另存为对话框的二次确认一致），响应会带回 `issues`。
 */
export async function documentSaveAsResponse(options: {
  readonly document: ProjectDocumentV8 | null | undefined
  readonly session: DocumentSession
  readonly sink: unknown
  readonly capabilities: FileCapabilities
  readonly maxBytes?: number
  /** 用户确认过"有问题也保存"时为 `true`（默认严格拒绝）。 */
  readonly allowIssues?: boolean
  /** M3：另存为路径落在已登记的磁盘项目目录内时，同时合并 workspaceId。 */
  readonly workspaceIdForPath?: (path: string) => string | undefined
  /** 新 guid 生成器（测试注入；缺省 bio-core `newGuid`）。 */
  readonly makeGuid?: () => string
  /** 宿主特化注册表（B-05 / ADR-0079 A-18）：另存为校验与打开使用同一套注册表。 */
  readonly registries?: DocumentRegistries | undefined
}): Promise<ApiResponse> {
  if (options.document === null || options.document === undefined) {
    return documentMissingForSave('另存为')
  }
  const parsedSink = resolveFileSink(options.sink)
  if (parsedSink.ok !== true) return sinkFailure(parsedSink.error)
  const sink = parsedSink.sink
  if (sink === undefined) {
    return errorResponse(
      400,
      'file-sink-invalid',
      '另存为需要 sink：{kind:"path",path:"<绝对路径>"} 或 {kind:"download"}。',
      'sink',
    )
  }

  let validationIssues: readonly DocumentIssue[] = []
  try {
    const report = validateProjectDocumentV8(options.document, options.registries)
    validationIssues = report.issues
  } catch (error) {
    return errorResponse(
      422,
      'document-invalid',
      `文档校验无法执行：${messageOf(error)}；未写盘。`,
      'document',
    )
  }
  const hasErrors = validationIssues.some((issue) => issue.severity === 'error')
  if (hasErrors && options.allowIssues !== true) {
    return jsonResponse(400, {
      error: {
        code: 'document-invalid',
        message:
          '文档校验未通过（有 error 级问题），未写盘；请先按问题清单修正，' +
          '或确认「仍然保存」后再试。',
        field: 'document',
      },
      issues: serializeDocumentIssues(validationIssues),
    })
  }

  let copy: ProjectDocumentV8
  let text: string
  try {
    const clone = JSON.parse(JSON.stringify(options.document)) as ProjectDocumentV8
    // `guid` 在类型上是 IfcGuid 品牌；`makeGuid` 可注入测试值，运行时只要求字符串。
    const guid = (options.makeGuid ?? newGuid)() as ProjectDocumentV8['guid']
    copy = { ...clone, guid }
    text = serializeDocumentText(copy)
  } catch (error) {
    return documentNotSerializable(error)
  }
  const newGuidValue = copy.guid
  const filename = documentFileName(options.document)
  const bytes = new Uint8Array(Buffer.from(text, 'utf8'))
  const issuesField =
    validationIssues.length === 0 ? {} : { issues: serializeDocumentIssues(validationIssues) }

  if (sink.kind === 'download') {
    return jsonResponse(200, {
      ok: true,
      bytesBase64: Buffer.from(bytes).toString('base64'),
      bytes: bytes.byteLength,
      filename,
      newGuid: newGuidValue,
      ...issuesField,
    })
  }

  const written = await writeFileSink(sink, bytes, {
    capabilities: options.capabilities,
    ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
  })
  if (written.ok !== true) return sinkFailure(written.error)
  const savedPath = written.savedPath ?? sink.path
  options.session.noteSavedFile(savedPath, undefined, options.workspaceIdForPath?.(savedPath))
  const identity: DocumentIdentity | null = options.session.documentIdentity()
  return jsonResponse(200, {
    ok: true,
    savedPath: written.savedPath,
    bytes: written.bytes,
    filename,
    newGuid: newGuidValue,
    ...(identity === null ? {} : { identity }),
    ...(written.overwrote === true ? { overwrote: true } : {}),
    ...(written.warning === undefined ? {} : { warning: written.warning }),
    ...issuesField,
  })
}

/* ─────────────────────────── 导出 ─────────────────────────── */

/** 结果导出失败码 → HTTP 状态：没内容 409，请求参数错 400，模型坏 422。 */
function resultErrorStatus(code: string): number {
  if (
    code === 'no-document' ||
    code === 'no-result' ||
    code === 'result-stale' ||
    code === 'no-exportable-case'
  ) {
    return 409
  }
  // 结果结构不完整（包络缺支 / 反应谱缺幅值字段）是服务端结果契约问题，
  // 不是请求参数错；返回 422，别让调用方以为改 `?case=` 就能修好。
  if (
    code === 'derive-failed' ||
    code === 'envelope-incomplete' ||
    code === 'spectrum-incomplete'
  ) {
    return 422
  }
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

/** `GET /api/struct/export/model.csv`：当前文档的节点/构件/荷载表。 */
export function modelCsvResponse(
  document: ProjectDocumentV8 | null | undefined,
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
