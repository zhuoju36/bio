/**
 * 工程量统计的三类 AI 工具（ADR-0105 / ADR-0016 / ADR-0084）。
 *
 * - `struct.quantity_takeoff`（read）：按组汇总 + 当前范围合计 + skipped/meta/facets；
 * - `struct.quantity_takeoff_detail`（read）：构件级明细（内外表面积、体积、重量、质量）；
 * - `struct.export_quantity_takeoff`（irreversible）：当前视图导出 CSV，经宿主现有
 *   `file.write` 项目文件工具落盘，路径安全与 L2 逐次确认沿用既有导出契约。
 */
import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ToolExecution } from '@building-in-one/bio-sdk'
import type { MaterialTakeoffAnalysisPort } from '@building-in-one/bio-plugin-struct-material-takeoff'

import { quantityTakeoffCsv, quantityTakeoffCsvFileName } from './csv.ts'
import type { QuantityTakeoffCsvView } from './csv.ts'
import {
  QUANTITY_TAKEOFF_DETAIL_LIMIT_DEFAULT,
  QUANTITY_TAKEOFF_DETAIL_LIMIT_MAX,
  readQuantityTakeoff,
} from './quantity.ts'
import type { QuantityTakeoffFilters, QuantityTakeoffIssue } from './quantity.ts'

export const QUANTITY_TAKEOFF_TOOL_NAMES = Object.freeze({
  summary: 'struct.quantity_takeoff',
  detail: 'struct.quantity_takeoff_detail',
  export: 'struct.export_quantity_takeoff',
})

export interface QuantityTakeoffProjectWriteInput {
  readonly path: string
  readonly content: string
  readonly execution: ToolExecution
}

export type QuantityTakeoffProjectWriter = (
  input: QuantityTakeoffProjectWriteInput,
) => unknown | Promise<unknown>

export interface QuantityTakeoffToolDeps {
  readonly analysis: () => MaterialTakeoffAnalysisPort | undefined
  readonly writeProjectText?: QuantityTakeoffProjectWriter
  readonly now?: () => string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function failure(
  issues: readonly QuantityTakeoffIssue[],
): { readonly ok: false; readonly issues: readonly QuantityTakeoffIssue[] } {
  return { ok: false, issues }
}

function domainIssue(code: string, message: string, field: string): QuantityTakeoffIssue {
  return { code, message, field }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function filtersOf(args: { readonly groupId?: number }): QuantityTakeoffFilters {
  return args.groupId === undefined ? {} : { groupId: args.groupId }
}

function timestampName(generatedAt: string): string {
  const digits = generatedAt.replace(/[^0-9]/g, '').slice(0, 14)
  return digits === '' ? 'export' : digits
}

const GROUP_DESCRIPTION =
  '可选：单个通用编组 id（当前文档 groups 中的正整数）；只统计该组成员，成员属于多个组不会重复计数。省略 = 全部构件。'

/** 工程量统计工具表（由插件在装载时逐条注册）。 */
export function quantityTakeoffTools(deps: QuantityTakeoffToolDeps): readonly ToolDescriptor[] {
  const now = deps.now ?? (() => new Date().toISOString())

  return [
    defineTool({
      name: QUANTITY_TAKEOFF_TOOL_NAMES.summary,
      impact: 'read',
      description:
        '按组汇总当前结构项目文档的工程量：每组（或指定组）的构件数、外表面积(m²)、内表面积(m²)、' +
        '体积(m³)、重量(kN)与质量(t)。同时返回当前范围 totals、未统计/警告 skipped、meta（revision/hash、' +
        '生成时间、单位、纳入口径）与 facets（组）。只读派生，不写文档、不要求求解、不检查求解锁；' +
        'frame 表面积为侧表面（不含端盖），实心/开口截面内表面积为 0，封闭空心截面给内表面积；' +
        'surface 为有厚度板体全部外表面，solid 为全部外表面，cable 按圆形截面；' +
        '组合截面（多 part）的表面积不可用并进入 skipped（体积/重量/质量仍计入）。' +
        '重量(kN)=体积×elastic.density(kN/m³)，质量(t)=重量÷9.80665；重度缺失/非法时重量与质量不可用。' +
        '不包含钢筋配料、模板、连接件与造价；不反推求解/验算结果。可按单个组过滤。',
      parameters: {
        groupId: {
          type: 'number',
          integer: true,
          minimum: 1,
          description: GROUP_DESCRIPTION,
        },
      },
      execute: (args) => {
        const outcome = readQuantityTakeoff(deps.analysis(), filtersOf(args), { generatedAt: now() })
        if (!outcome.ok) return failure(outcome.issues)
        return {
          ok: true,
          summary: outcome.result.summary,
          totals: outcome.result.totals,
          skipped: outcome.result.skipped,
          meta: outcome.result.meta,
          facets: outcome.result.facets,
        }
      },
    }),
    defineTool({
      name: QUANTITY_TAKEOFF_TOOL_NAMES.detail,
      impact: 'read',
      description:
        '读取当前结构项目文档的工程量构件明细：每个构件的 id/名称/种类、截面/材料、长度、' +
        '外表面积(m²)、内表面积(m²)、表面积是否可用、体积(m³)、重量(kN)、质量(t)、所属组。' +
        '只读派生，不写文档、不要求求解。过滤条件与 struct.quantity_takeoff 相同（仅可按单个组）；' +
        `默认最多返回 ${QUANTITY_TAKEOFF_DETAIL_LIMIT_DEFAULT} 行（limit 上限 ${QUANTITY_TAKEOFF_DETAIL_LIMIT_MAX}），` +
        '返回 total/truncated；完整导出用 struct.export_quantity_takeoff。' +
        '组合截面的表面积不可用（null）并在 skipped 说明；体积、重量、质量仍照常给出。',
      parameters: {
        groupId: {
          type: 'number',
          integer: true,
          minimum: 1,
          description: GROUP_DESCRIPTION,
        },
        limit: {
          type: 'number',
          integer: true,
          minimum: 1,
          maximum: QUANTITY_TAKEOFF_DETAIL_LIMIT_MAX,
          description:
            `返回的明细行数上限（1–${QUANTITY_TAKEOFF_DETAIL_LIMIT_MAX}，缺省 ${QUANTITY_TAKEOFF_DETAIL_LIMIT_DEFAULT}）；` +
            '超出时按稳定排序截断并返回 total/truncated。',
        },
      },
      execute: (args) => {
        const limit = args.limit ?? QUANTITY_TAKEOFF_DETAIL_LIMIT_DEFAULT
        if (!Number.isInteger(limit) || limit < 1 || limit > QUANTITY_TAKEOFF_DETAIL_LIMIT_MAX) {
          return failure([
            domainIssue(
              'quantity-takeoff-filter-invalid',
              `limit 必须是 1–${QUANTITY_TAKEOFF_DETAIL_LIMIT_MAX} 的整数（实际 ${String(limit)}）。`,
              'limit',
            ),
          ])
        }
        const outcome = readQuantityTakeoff(deps.analysis(), filtersOf(args), { generatedAt: now() })
        if (!outcome.ok) return failure(outcome.issues)
        const all = outcome.result.details
        const details = all.slice(0, limit)
        return {
          ok: true,
          total: all.length,
          limit,
          truncated: all.length > details.length,
          details,
          totals: outcome.result.totals,
          skipped: outcome.result.skipped,
          meta: outcome.result.meta,
          facets: outcome.result.facets,
        }
      },
    }),
    defineTool({
      name: QUANTITY_TAKEOFF_TOOL_NAMES.export,
      impact: 'irreversible',
      description:
        '把当前工程量视图（summary 按组汇总 / details 按构件明细）导出为 CSV，写到当前磁盘项目内的相对路径。' +
        'CSV 与 HTTP format=csv、界面导出共用同一份数据（UTF-8 BOM + CRLF + RFC 4180 转义），' +
        '含元数据段（当前视图、组过滤、单位、口径、表面积不可用数与未统计数）与数据段。' +
        '写盘规则沿用现有项目文件工具 file.write：不允许绝对路径 / .. / 反斜杠 / 隐藏目录，父目录必须已存在，' +
        '不能覆盖 project.json，单文件上限 256KB；需要 L2 项目受控权限并逐次确认，可能覆盖同名文件。' +
        '参数 view 必填；组过滤与 struct.quantity_takeoff 相同；path 省略时写到项目根目录 ' +
        'quantity-takeoff-<view>-<时间戳>.csv。',
      parameters: {
        view: {
          type: 'string',
          enum: ['summary', 'details'],
          required: true,
          description: '导出视图：summary = 按组汇总；details = 按构件明细。',
        },
        groupId: {
          type: 'number',
          integer: true,
          minimum: 1,
          description: GROUP_DESCRIPTION,
        },
        path: {
          type: 'string',
          description:
            '可选：相对当前项目目录的 POSIX 路径（如 quantity-takeoff.csv 或 exports/工程量.csv）；' +
            '省略时用 quantity-takeoff-<view>-<时间戳>.csv。不能是绝对路径 / 含 .. / 隐藏目录 / project.json。',
        },
      },
      execute: async (args, execution) => {
        const view: QuantityTakeoffCsvView = args.view === 'details' ? 'details' : 'summary'
        const generatedAt = now()
        const outcome = readQuantityTakeoff(deps.analysis(), filtersOf(args), { generatedAt })
        if (!outcome.ok) return failure(outcome.issues)
        const csv = quantityTakeoffCsv(outcome.result, view)
        const filename = quantityTakeoffCsvFileName(view)
        let requestedPath: string
        if (args.path === undefined) {
          requestedPath = `quantity-takeoff-${view}-${timestampName(generatedAt)}.csv`
        } else {
          const trimmed = args.path.trim()
          if (trimmed === '') {
            return failure([
              domainIssue(
                'quantity-takeoff-export-path-invalid',
                'path 不能是空字符串；省略 path 时会写到项目根目录的默认文件名。',
                'path',
              ),
            ])
          }
          requestedPath = trimmed
        }
        if (deps.writeProjectText === undefined) {
          return failure([
            domainIssue(
              'quantity-takeoff-export-unavailable',
              '当前宿主没有提供项目文件写入能力（file.write），无法把工程量 CSV 写到当前项目；' +
                '请改用界面「导出 CSV」或确认宿主已启用项目文件工具。',
              'path',
            ),
          ])
        }
        let written: unknown
        try {
          written = await deps.writeProjectText({ path: requestedPath, content: csv, execution })
        } catch (error) {
          return failure([
            domainIssue(
              'quantity-takeoff-export-failed',
              `导出工程量 CSV 失败：${messageOf(error)}`,
              'path',
            ),
          ])
        }
        const record = isRecord(written) ? written : {}
        const writtenPath =
          typeof record['path'] === 'string' && record['path'] !== '' ? record['path'] : requestedPath
        const bytes =
          typeof record['bytes'] === 'number' && Number.isFinite(record['bytes'])
            ? record['bytes']
            : new TextEncoder().encode(csv).length
        const overwritten = record['overwritten'] === true
        return {
          ok: true,
          view,
          format: 'csv',
          filename,
          path: writtenPath,
          bytes,
          overwritten,
          summaryRows: outcome.result.summary.length,
          detailRows: outcome.result.details.length,
          skippedCount: outcome.result.skipped.length,
          meta: outcome.result.meta,
          note:
            `已导出工程量（${view === 'summary' ? '按组汇总' : '按构件明细'}）到 ${writtenPath}` +
            `（${bytes} 字节${overwritten ? '；覆盖了同名文件' : ''}）。`,
        }
      },
    }),
  ]
}
