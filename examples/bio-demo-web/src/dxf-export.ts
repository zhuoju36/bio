/**
 * `POST /api/struct/export-dxf` 的**服务端逻辑**（P6.4，与 P6.1 的导入对称）。
 *
 * ```
 * 当前文档 v7（工作台 `documentV7()`）── documentToDraftJson（纯函数）──▶ 图元 + 图层 + 统计
 *                                                                  └─▶ createDraftNodeBackend().write()
 *                                                                    （draft-rs 的 write_dxf）
 * ```
 *
 * ## 只消费 v7：几何来自 joints
 *
 * v7（ADR-0056）里几何唯一来源是 `document.joints`，构件只存 `joints` 引用。
 * 本端点只调 `service.documentV7()`，不再经 `document()` 的 v6 只读投影——
 * 投影装不下 joint 身份，且会让"导出"与"编辑 / 显示"读两份不同形状的文档。
 * 宿主没有 v7 出口时由 HTTP 层回 409（`document-v7-missing`），不静默降级。
 *
 * ## 只读命令：锁定态照样能导出
 *
 * 导出不修改文档、不占撤销栈、不发文档变更事件。因此**模型锁不拦导出**：
 * 锁定是为了防止"看结果时模型被改"，不是防止读。求解进行中同样允许（只读）。
 * `locked` 只作为显式参数存在，便于测试把"允许"这条决策钉住——它不参与拒绝。
 *
 * ## 内核缺失 → 503，而不是让进程启动失败
 *
 * draft-rs 的 `draft_io.js` 是构建产物，struct profile 不依赖它启动。路径按
 * `DXF_MODULE` → `DRAFT_MODULE` 在**请求时**解析；缺失 / 不是绝对路径 /
 * 不是普通文件都返回 503，并给出"怎么构建、怎么配"的步骤。产物是旧版
 * （缺 `write_dxf`）单独报 503：这不是用户的模型问题，重建 wasm 即可。
 *
 * ## 空模型 / 无可表达几何
 *
 * 转换层返回 `skipped[]`（坏几何、未知种类、体块面…）。一个图元都没有时
 * 返回 **422 `dxf-nothing-to-export`**，把 skipped 原因一并带回去——只说
 * "导出失败"会让用户不知道是模型空、还是选项全关、还是几何都不可表达。
 *
 * ## 上限
 *
 * 请求体只是选项（几百字节），不设 DXF 文件大小上限；真正的输出规模由模型
 * 决定，服务端在写字节前已经知道图元数（`stats.entities`）。这里不额外设
 * 图元数上限，避免为"巨大模型导出"引入一个用户无法理解的阈值；大模型自然
 * 受内存约束——这与现有 CSV 导出的口径一致。
 */

import { createDraftNodeBackend } from '@building-in-one/bio-draft'
import type { DraftBackend } from '@building-in-one/bio-draft'
import type { ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
import { documentToDraftJson, toDraftWriteJson } from '@building-in-one/bio-struct-from-draft'
import type {
  DxfExportBBox,
  DxfExportLayerInfo,
  DxfExportLayerMode,
  DxfExportResult,
  DxfExportScope,
  DxfExportSkipped,
  DxfExportStats,
  DxfExportUnit,
} from '@building-in-one/bio-struct-from-draft'

import { resolveDxfModule } from './dxf-module.ts'
import { safeFileName } from './export-csv.ts'

/** 端点路径（与其它结构端点同风格）。 */
export const DXF_EXPORT_ENDPOINT = '/api/struct/export-dxf'

/** 本模块真正用到的服务面（`ctx.structAnalysis` 的 v7 出口与测试替身都满足）。 */
export interface DxfExportService {
  /** 当前 **v7 文档**（joints 一等实体，深副本）。未打开时抛可操作错误。 */
  documentV7(): ProjectDocumentV7
}

/** 内核可用时的写出入口。 */
export interface DxfWriterReady {
  readonly ok: true
  readonly modulePath: string
  write(json: string): Uint8Array
}

/** 内核不可用（缺失 / 路径不对 / 产物太旧）。 */
export interface DxfWriterFailure {
  readonly ok: false
  readonly code: string
  readonly message: string
}

export type DxfWriter = DxfWriterReady | DxfWriterFailure

/* ───────────────────────────── 内核 ───────────────────────────── */

/** 同一路径只加载一次 wasm（导入与导出各自持有自己的后端实例即可）。 */
const writers = new Map<string, DraftBackend>()

/** 清空模块级缓存（测试用；生产进程不需要）。 */
export function resetDxfWriterCache(): void {
  writers.clear()
}

/**
 * 按 `DXF_MODULE` → `DRAFT_MODULE` 构造写出入口。
 *
 * 与导入共用 `resolveDxfModule` 的路径 / 错误文案；真正的 `write_dxf` 是否存在
 * 在第一次写字节时才检查（旧产物同样能读图纸，但写不了）。
 */
export function createDxfWriter(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DxfWriter {
  const resolved = resolveDxfModule(env)
  if (!resolved.ok) {
    return { ok: false, code: resolved.code, message: resolved.message }
  }
  let backend = writers.get(resolved.path)
  if (backend === undefined) {
    backend = createDraftNodeBackend({ modulePath: resolved.path })
    writers.set(resolved.path, backend)
  }
  return {
    ok: true,
    modulePath: resolved.path,
    write: (json) => backend.write(json, 'dxf'),
  }
}

/* ───────────────────────────── 请求 / 响应 ───────────────────────────── */

/** 一条可操作失败（与编辑端点同形）。 */
export interface DxfExportFailureBody {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
  /** 空模型 / 无图元时一并带回跳过原因（诊断用）。 */
  readonly skipped?: readonly DxfExportSkipped[]
}

export interface DxfExportSuccessBody {
  readonly ok: true
  readonly format: 'dxf'
  readonly filename: string
  /** DXF 字节的 base64；浏览器下载时解码成 Blob。 */
  readonly bytesBase64: string
  /** 原始字节数（界面显示 / 日志用）。 */
  readonly bytes: number
  readonly stats: DxfExportStats
  readonly layers: readonly DxfExportLayerInfo[]
  readonly bbox: DxfExportBBox | null
  readonly skipped: readonly DxfExportSkipped[]
  readonly notes: readonly string[]
}

export type DxfExportStatus = 200 | 400 | 405 | 409 | 422 | 500 | 503

export interface DxfExportResponse {
  readonly status: DxfExportStatus
  readonly body: DxfExportSuccessBody | DxfExportFailureBody
}

export interface DxfExportRequestOptions {
  /** 请求体（JSON.parse 的结果，运行时不可信）。 */
  readonly payload: unknown
  /** 结构工作台服务面；未装配时 503。 */
  readonly service?: DxfExportService | undefined
  /** 写出内核（缺失时是 503 failure）。 */
  readonly writer: DxfWriter
  /**
   * 服务端模型锁。**导出是只读命令，锁定不影响它**；参数只用于把这条决策
   * 显式化（单测会传 true 并断言仍然成功）。
   */
  readonly locked?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function describe(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json.length > 80 ? `${json.slice(0, 77)}…` : json
  } catch {
    // 循环引用 / BigInt。
  }
  return `<${typeof value}>`
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function failureResponse(
  status: DxfExportStatus,
  code: string,
  message: string,
  field: string,
  skipped?: readonly DxfExportSkipped[],
): DxfExportResponse {
  return {
    status,
    body: {
      ok: false,
      error: { code, message, field },
      ...(skipped === undefined || skipped.length === 0 ? {} : { skipped }),
    },
  }
}

/** 可选布尔字段：缺省取默认值；给了但不是布尔 → 400（不静默当真 / 假）。 */
function optionalBoolean(
  source: Record<string, unknown>,
  field: string,
  fallback: boolean,
): { readonly ok: true; readonly value: boolean } | { readonly ok: false; readonly response: DxfExportResponse } {
  const raw = source[field]
  if (raw === undefined) return { ok: true, value: fallback }
  if (typeof raw !== 'boolean') {
    return {
      ok: false,
      response: failureResponse(
        400,
        'dxf-export-option-invalid',
        `${field}=${describe(raw)} 不是布尔值；只能给 true / false（或省略取默认值）。`,
        field,
      ),
    }
  }
  return { ok: true, value: raw }
}

/** 选择范围的构件 id：正整数数组、去重、升序；畸形值逐项拒绝。 */
function parseMemberIds(
  raw: unknown,
  scope: DxfExportScope,
): { readonly ok: true; readonly ids: readonly number[] } | { readonly ok: false; readonly response: DxfExportResponse } {
  if (scope !== 'selection') {
    // 整模型导出时 memberIds 没有意义：静默忽略会让用户以为"传了就会过滤"。
    if (raw !== undefined && raw !== null) {
      return {
        ok: false,
        response: failureResponse(
          400,
          'dxf-member-ids-unexpected',
          'scope=all 时不接受 memberIds；要按选择导出请传 scope=selection 并给出 memberIds。',
          'memberIds',
        ),
      }
    }
    return { ok: true, ids: [] }
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      response: failureResponse(
        400,
        'dxf-member-ids-invalid',
        `scope=selection 时必须给出非空 memberIds 数组（实际 ${describe(raw)}）；` +
          '请先在模型树 / 视口里选中构件，或改用 scope=all。',
        'memberIds',
      ),
    }
  }
  const ids = new Set<number>()
  for (let index = 0; index < raw.length; index += 1) {
    const value = raw[index]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      return {
        ok: false,
        response: failureResponse(
          400,
          'dxf-member-ids-invalid',
          `memberIds[${index}]=${describe(value)} 不是正整数；构件 id 是文档内唯一的正整数。`,
          `memberIds.${index}`,
        ),
      }
    }
    ids.add(value)
  }
  return { ok: true, ids: [...ids].sort((left, right) => left - right) }
}

/* ───────────────────────────── 处理一次请求 ───────────────────────────── */

/**
 * 处理一次导出请求（纯逻辑，无 HTTP 依赖）。
 *
 * @returns 状态码 + 响应体；**不抛异常**（异常一律折成可读失败）。
 */
export async function dxfExportRequest(
  options: DxfExportRequestOptions,
): Promise<DxfExportResponse> {
  const payload = options.payload
  if (!isRecord(payload)) {
    return failureResponse(400, 'request-invalid', '请求体必须是 JSON 对象。', 'body')
  }

  const service = options.service
  if (service === undefined) {
    return failureResponse(
      503,
      'capability-missing',
      '当前 profile 没有装配结构工作台（bio-plugin-struct-workbench），无法导出 DXF。',
      'document',
    )
  }

  const rawScope = payload['scope']
  if (rawScope !== undefined && rawScope !== 'all' && rawScope !== 'selection') {
    return failureResponse(
      400,
      'dxf-scope-invalid',
      `scope=${describe(rawScope)} 不受支持；可用值：all（整份模型）/ selection（当前选中构件）。`,
      'scope',
    )
  }
  const scope: DxfExportScope = rawScope === 'selection' ? 'selection' : 'all'

  const rawUnits = payload['units']
  if (rawUnits !== undefined && rawUnits !== 'm' && rawUnits !== 'mm') {
    return failureResponse(
      400,
      'dxf-units-invalid',
      `units=${describe(rawUnits)} 不受支持；可用值：m（默认，模型单位）/ mm（坐标 ×1000）。`,
      'units',
    )
  }
  const units: DxfExportUnit = rawUnits === 'mm' ? 'mm' : 'm'

  const rawLayerMode = payload['layerMode']
  if (
    rawLayerMode !== undefined &&
    rawLayerMode !== 'kind' &&
    rawLayerMode !== 'section' &&
    rawLayerMode !== 'group'
  ) {
    return failureResponse(
      400,
      'dxf-layer-mode-invalid',
      `layerMode=${describe(rawLayerMode)} 不受支持；可用值：kind（按构件类型）/ section（按截面）/ group（按编组）。`,
      'layerMode',
    )
  }
  const layerMode: DxfExportLayerMode =
    rawLayerMode === 'section' || rawLayerMode === 'group' ? rawLayerMode : 'kind'

  const includeLinks = optionalBoolean(payload, 'includeLinks', true)
  if (!includeLinks.ok) return includeLinks.response
  const includeSupports = optionalBoolean(payload, 'includeSupports', false)
  if (!includeSupports.ok) return includeSupports.response
  const includeNodes = optionalBoolean(payload, 'includeNodes', false)
  if (!includeNodes.ok) return includeNodes.response

  const memberIds = parseMemberIds(payload['memberIds'], scope)
  if (!memberIds.ok) return memberIds.response

  // 先确认"文档已打开"（快速失败）；写出是同步的，读到的那份就是写出的那份。
  let document: ProjectDocumentV7
  try {
    document = service.documentV7()
  } catch (error) {
    return failureResponse(
      409,
      'document-missing',
      `还没有打开项目文档，无法导出 DXF：${messageOf(error)}。` +
        '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
      'document',
    )
  }

  // 选择范围里出现不存在的构件 id → 400（而不是悄悄少导几根）。
  if (scope === 'selection') {
    const existing = new Set<number>()
    for (const member of Array.isArray(document.members) ? document.members : []) {
      if (typeof member.id === 'number' && Number.isInteger(member.id) && member.id > 0) {
        existing.add(member.id)
      }
    }
    const unknown = memberIds.ids.filter((id) => !existing.has(id))
    if (unknown.length > 0) {
      return failureResponse(
        400,
        'dxf-member-ids-unknown',
        `memberIds 里有文档中不存在的构件：${unknown.map((id) => `#${id}`).join('、')}。` +
          '请刷新模型树后重新选择（或改用 scope=all）。',
        'memberIds',
      )
    }
  }

  const writer = options.writer
  if (!writer.ok) {
    return failureResponse(503, writer.code, writer.message, 'module')
  }

  let result: DxfExportResult
  try {
    result = documentToDraftJson(document, {
      scope,
      ...(scope === 'selection' ? { memberIds: memberIds.ids } : {}),
      units,
      layerMode,
      includeLinks: includeLinks.value,
      includeSupports: includeSupports.value,
      includeNodes: includeNodes.value,
    })
  } catch (error) {
    return failureResponse(
      500,
      'dxf-export-failed',
      `DXF 导出计划计算失败：${messageOf(error)}。这是程序缺陷，请把当前文档与选项一并报告。`,
      'document',
    )
  }

  if (result.entities.length === 0) {
    const optionsText =
      `scope=${scope}、units=${units}、layerMode=${layerMode}、includeLinks=${String(includeLinks.value)}、` +
      `includeSupports=${String(includeSupports.value)}、includeNodes=${String(includeNodes.value)}`
    return failureResponse(
      422,
      'dxf-nothing-to-export',
      '当前模型没有可写出的几何：请先建构件，或检查「包含连接 / 支座 / 节点」等选项。' +
        `（${optionsText}）`,
      'document',
      result.skipped,
    )
  }

  let bytes: Uint8Array
  try {
    bytes = writer.write(toDraftWriteJson(result))
  } catch (error) {
    const message = messageOf(error)
    // 旧 wasm 产物能读不能写：这是部署问题，不是模型问题，给 503 + 重建步骤。
    // 只把"产物缺 write_dxf / 需要重建 wasm"归为部署问题；"图元类型不支持"是
    // 转换层与 writer 能力漂移，属于 422，不能一并说成"重装内核"。
    if (
      message.includes('缺少 write_dxf') ||
      message.includes('write_dxf') ||
      message.includes('重新生成 wasm')
    ) {
      return failureResponse(
        503,
        'dxf-write-unsupported',
        '当前 draft-rs 的 WASM 产物不支持写出（缺少 write_dxf）。' +
          '请在 draft-rs 仓库重新构建 Node 产物（`wasm-pack build --target nodejs`），' +
          `并让 DXF_MODULE 指向新的 pkg/draft_io.js。`,
        'module',
      )
    }
    return failureResponse(
      422,
      'dxf-write-failed',
      `写出 DXF 失败：${message}。` +
        '如果这是"图元类型不支持"，说明转换层与 draft-rs writer 的能力漂移了，请报告。',
      'document',
    )
  }
  if (bytes.length === 0) {
    return failureResponse(422, 'dxf-write-failed', '写出 DXF 返回了空字节；请报告当前文档。', 'document')
  }

  const base = safeFileName(document.name, 'model')
  const filename = base.toLowerCase().endsWith('.dxf') ? base : `${base}.dxf`
  return {
    status: 200,
    body: {
      ok: true,
      format: 'dxf',
      filename,
      bytesBase64: Buffer.from(bytes).toString('base64'),
      bytes: bytes.length,
      stats: result.stats,
      layers: result.layerInfo,
      bbox: result.bbox,
      skipped: result.skipped,
      notes: result.notes,
    },
  }
}
