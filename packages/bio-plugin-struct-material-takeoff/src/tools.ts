/**
 * 材料统计的三类 AI 工具（ADR-0086 §4 / ADR-0016 / ADR-0084）。
 *
 * - `struct.material_takeoff`（read）：按材料汇总 + 未统计 / 范围；
 * - `struct.material_takeoff_detail`（read）：构件 × 材料 part 明细（带 `limit` 上限）；
 * - `struct.export_material_takeoff`（irreversible）：当前视图导出 CSV，经宿主
 *   现有项目文件写入工具 `file.write` 落盘，因此路径规则（相对当前项目目录、
 *   禁止绝对路径 / `..` / 隐藏目录 / `project.json`、原子写、覆盖口径）与 L2
 *   权限 / 逐次确认完全沿用既有导出工具；插件不另造路径安全模型。
 *
 * 工具表由插件在装载时登记进 `ctx.bio.tools`，卸载时随之注销。
 */
import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ToolExecution } from '@building-in-one/bio-sdk'
import type { StructMaterialKind } from '@building-in-one/bio-struct-analysis'

import { materialTakeoffCsv, materialTakeoffCsvFileName } from './csv.ts'
import type { MaterialTakeoffCsvView } from './csv.ts'
import {
  MATERIAL_TAKEOFF_DETAIL_LIMIT_DEFAULT,
  MATERIAL_TAKEOFF_DETAIL_LIMIT_MAX,
  readMaterialTakeoff,
} from './takeoff.ts'
import type {
  MaterialTakeoffAnalysisPort,
  MaterialTakeoffFilters,
  MaterialTakeoffIssue,
  MaterialTakeoffMemberKind,
} from './takeoff.ts'

/** 工具真实注册名（手册、验收与测试按它取）。 */
export const MATERIAL_TAKEOFF_TOOL_NAMES = Object.freeze({
  summary: 'struct.material_takeoff',
  detail: 'struct.material_takeoff_detail',
  export: 'struct.export_material_takeoff',
})

export interface MaterialTakeoffProjectWriteInput {
  readonly path: string
  readonly content: string
  readonly execution: ToolExecution
}

/** 宿主提供的项目文本写入（默认插件用 `ctx.bio.tools.get('file.write')` 适配）。 */
export type MaterialTakeoffProjectWriter = (
  input: MaterialTakeoffProjectWriteInput,
) => unknown | Promise<unknown>

export interface MaterialTakeoffToolDeps {
  readonly analysis: () => MaterialTakeoffAnalysisPort | undefined
  readonly writeProjectText?: MaterialTakeoffProjectWriter
  readonly now?: () => string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function failure(issues: readonly MaterialTakeoffIssue[]): { readonly ok: false; readonly issues: readonly MaterialTakeoffIssue[] } {
  return { ok: false, issues }
}

function domainIssue(code: string, message: string, field: string): MaterialTakeoffIssue {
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

function filtersOf(args: {
  readonly memberKind?: MaterialTakeoffMemberKind
  readonly materialKind?: StructMaterialKind
  readonly sectionId?: string
  readonly groupId?: number
}): MaterialTakeoffFilters {
  return {
    ...(args.memberKind === undefined ? {} : { memberKind: args.memberKind }),
    ...(args.materialKind === undefined ? {} : { materialKind: args.materialKind }),
    ...(args.sectionId === undefined ? {} : { sectionId: args.sectionId }),
    ...(args.groupId === undefined ? {} : { groupId: args.groupId }),
  }
}

function timestampName(generatedAt: string): string {
  const digits = generatedAt.replace(/[^0-9]/g, '').slice(0, 14)
  return digits === '' ? 'export' : digits
}

const FILTER_DESCRIPTIONS = {
  memberKind: '可选：构件种类（frame / surface / solid / cable）；link 不计入材料。',
  materialKind: '可选：材料种类（concrete / steel / rebar / aluminum / timber / other）。',
  sectionId: '可选：截面 id（frameSections / surfaceSections / solidSections / cableSections 中的 id）。',
  groupId: '可选：单个通用编组 id（只按该组过滤，不按多组求和；成员属于多组不会重复计数）。',
} as const

/** 材料统计工具表（由插件在装载时逐条注册）。 */
export function materialTakeoffTools(deps: MaterialTakeoffToolDeps): readonly ToolDescriptor[] {
  const now = deps.now ?? (() => new Date().toISOString())

  return [
    defineTool({
      name: MATERIAL_TAKEOFF_TOOL_NAMES.summary,
      impact: 'read',
      description:
        '按材料汇总当前结构项目文档中已建模材料（frame / surface / solid / cable）的体积（m³）与质量（t）。' +
        '只读派生：不写文档、不要求求解、不检查求解锁；组合截面按 parts[].materialId 拆材料，' +
        '面 behavior=none 只要有有效截面/材料照常计入，link 不计入；变截面按实际截面分布积分，' +
        '内部连接点（interiorJoints）/ segments / taperSegments 不重复计数。质量唯一来源是文档 elastic.density（kN/m³）' +
        '÷ 9.80665；重度缺失/非法时体积保留、质量不可用并列入 skipped。返回 summary、skipped（未统计/警告风险）、' +
        'meta（来源 revision/hash、生成时间、单位、纳入/排除口径）与 facets。' +
        '首版不含钢筋配料、模板、连接件与造价。可按构件种类 / 材料种类 / 截面 / 单个组过滤。',
      parameters: {
        memberKind: {
          type: 'string',
          enum: ['frame', 'surface', 'solid', 'cable'],
          description: FILTER_DESCRIPTIONS.memberKind,
        },
        materialKind: {
          type: 'string',
          enum: ['concrete', 'steel', 'rebar', 'aluminum', 'timber', 'other'],
          description: FILTER_DESCRIPTIONS.materialKind,
        },
        sectionId: { type: 'string', description: FILTER_DESCRIPTIONS.sectionId },
        groupId: {
          type: 'number',
          integer: true,
          minimum: 1,
          description: FILTER_DESCRIPTIONS.groupId,
        },
      },
      execute: (args) => {
        const outcome = readMaterialTakeoff(deps.analysis(), filtersOf(args), { generatedAt: now() })
        if (!outcome.ok) return failure(outcome.issues)
        return {
          ok: true,
          summary: outcome.result.summary,
          skipped: outcome.result.skipped,
          meta: outcome.result.meta,
          facets: outcome.result.facets,
        }
      },
    }),
    defineTool({
      name: MATERIAL_TAKEOFF_TOOL_NAMES.detail,
      impact: 'read',
      description:
        '读取当前结构项目文档的材料统计**构件 × 材料 part 明细**：构件 id/名称/种类、截面/规格、part、材料、' +
        '长度/面积、体积(m³)、质量(t)、所属组；只读派生，不写文档、不要求求解。' +
        '过滤条件与 struct.material_takeoff 相同（构件种类 / 材料种类 / 截面 / 单个组）；' +
        '组过滤不会因成员属于多个组而重复计数。默认最多返回 ' +
        `${MATERIAL_TAKEOFF_DETAIL_LIMIT_DEFAULT} 行（limit 上限 ${MATERIAL_TAKEOFF_DETAIL_LIMIT_MAX}），` +
        '返回 total / truncated；完整导出用 struct.export_material_takeoff。' +
        '未统计 / 警告项与范围口径随结果返回。',
      parameters: {
        memberKind: {
          type: 'string',
          enum: ['frame', 'surface', 'solid', 'cable'],
          description: FILTER_DESCRIPTIONS.memberKind,
        },
        materialKind: {
          type: 'string',
          enum: ['concrete', 'steel', 'rebar', 'aluminum', 'timber', 'other'],
          description: FILTER_DESCRIPTIONS.materialKind,
        },
        sectionId: { type: 'string', description: FILTER_DESCRIPTIONS.sectionId },
        groupId: {
          type: 'number',
          integer: true,
          minimum: 1,
          description: FILTER_DESCRIPTIONS.groupId,
        },
        limit: {
          type: 'number',
          integer: true,
          minimum: 1,
          maximum: MATERIAL_TAKEOFF_DETAIL_LIMIT_MAX,
          description:
            `返回的明细行数上限（1–${MATERIAL_TAKEOFF_DETAIL_LIMIT_MAX}，缺省 ${MATERIAL_TAKEOFF_DETAIL_LIMIT_DEFAULT}）；` +
            '超出时按稳定排序截断并返回 total / truncated。',
        },
      },
      execute: (args) => {
        const limit = args.limit ?? MATERIAL_TAKEOFF_DETAIL_LIMIT_DEFAULT
        if (!Number.isInteger(limit) || limit < 1 || limit > MATERIAL_TAKEOFF_DETAIL_LIMIT_MAX) {
          return failure([
            domainIssue(
              'material-takeoff-filter-invalid',
              `limit 必须是 1–${MATERIAL_TAKEOFF_DETAIL_LIMIT_MAX} 的整数（实际 ${String(limit)}）。`,
              'limit',
            ),
          ])
        }
        const outcome = readMaterialTakeoff(deps.analysis(), filtersOf(args), { generatedAt: now() })
        if (!outcome.ok) return failure(outcome.issues)
        const all = outcome.result.details
        const details = all.slice(0, limit)
        return {
          ok: true,
          total: all.length,
          limit,
          truncated: all.length > details.length,
          details,
          skipped: outcome.result.skipped,
          meta: outcome.result.meta,
          facets: outcome.result.facets,
        }
      },
    }),
    defineTool({
      name: MATERIAL_TAKEOFF_TOOL_NAMES.export,
      impact: 'irreversible',
      description:
        '把当前材料统计视图（summary 按材料汇总 / details 按构件明细）导出为 CSV，写到**当前磁盘项目**内的相对路径。' +
        'CSV 与 HTTP `format=csv`、界面导出共用同一份数据（UTF-8 BOM + CRLF + RFC 4180 转义），' +
        '含元数据段（当前视图、过滤条件、单位、纳入/排除口径、未统计数）与数据段。' +
        '写盘规则沿用现有项目文件工具（file.write）：不允许绝对路径 / `..` / 反斜杠 / 隐藏目录，父目录必须已存在，' +
        '不能覆盖 project.json，单文件上限 256 KB；需要 L2 项目受控权限并逐次用户确认，可能覆盖同名文件。' +
        '参数 view 必填；过滤条件与 struct.material_takeoff 相同；path 省略时写到项目根目录 ' +
        'material-takeoff-<view>-<时间戳>.csv。',
      parameters: {
        view: {
          type: 'string',
          enum: ['summary', 'details'],
          required: true,
          description: '导出视图：summary = 按材料汇总；details = 按构件明细。',
        },
        memberKind: {
          type: 'string',
          enum: ['frame', 'surface', 'solid', 'cable'],
          description: FILTER_DESCRIPTIONS.memberKind,
        },
        materialKind: {
          type: 'string',
          enum: ['concrete', 'steel', 'rebar', 'aluminum', 'timber', 'other'],
          description: FILTER_DESCRIPTIONS.materialKind,
        },
        sectionId: { type: 'string', description: FILTER_DESCRIPTIONS.sectionId },
        groupId: {
          type: 'number',
          integer: true,
          minimum: 1,
          description: FILTER_DESCRIPTIONS.groupId,
        },
        path: {
          type: 'string',
          description:
            '可选：相对当前项目目录的 POSIX 路径（如 material-takeoff.csv 或 exports/材料统计.csv）；' +
            '省略时用 material-takeoff-<view>-<时间戳>.csv。不能是绝对路径 / 含 .. / 隐藏目录 / project.json。',
        },
      },
      execute: async (args, execution) => {
        const view: MaterialTakeoffCsvView = args.view === 'details' ? 'details' : 'summary'
        const generatedAt = now()
        const outcome = readMaterialTakeoff(deps.analysis(), filtersOf(args), { generatedAt })
        if (!outcome.ok) return failure(outcome.issues)
        const csv = materialTakeoffCsv(outcome.result, view)
        const filename = materialTakeoffCsvFileName(view)
        let requestedPath: string
        if (args.path === undefined) {
          requestedPath = `material-takeoff-${view}-${timestampName(generatedAt)}.csv`
        } else {
          const trimmed = args.path.trim()
          if (trimmed === '') {
            return failure([
              domainIssue(
                'material-takeoff-export-path-invalid',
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
              'material-takeoff-export-unavailable',
              '当前宿主没有提供项目文件写入能力（file.write），无法把材料统计 CSV 写到当前项目；' +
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
              'material-takeoff-export-failed',
              `导出材料统计 CSV 失败：${messageOf(error)}`,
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
            `已导出材料统计（${view === 'summary' ? '按材料汇总' : '按构件明细'}）到 ${writtenPath}` +
            `（${bytes} 字节${overwritten ? '；覆盖了同名文件' : ''}）。`,
        }
      },
    }),
  ]
}
