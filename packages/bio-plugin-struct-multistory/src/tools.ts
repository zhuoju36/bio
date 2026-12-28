/**
 * 多高层的 **AI 工具**（ADR-0085 §4；ADR-0016 / ADR-0078）。
 *
 * 工具表由本插件在装载时登记进 `ctx.bio.tools`（走宿主门面，不静态依赖
 * 宿主或 AI 插件）；未安装多高层 Addon 时本插件不存在，工具自然不暴露。
 * 写工具调用与 HTTP 路由共用 {@link storeyEditRequest}——同一条
 * `service.edit()` 事务、同样的一步撤销与错误形状。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import type { AnalysisModel, SolveResult } from '@building-in-one/bio-struct-analysis'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { storeyMetricsCsv, storeyMetricsReport } from './metrics.ts'
import type { StoreyMetricsReport } from './metrics.ts'
import { storeyEditRequest, storeyListRequest } from './service.ts'
import type { StoreyApiIssue } from './service.ts'

/** 工具真实注册名（手册、验收与测试按它取）。 */
export const MULTISTORY_TOOL_NAMES = Object.freeze({
  listStoreys: 'struct.list_storeys',
  setStoreyGroups: 'struct.set_storey_groups',
  proposeStoreys: 'struct.propose_storeys',
  storeyMetrics: 'struct.storey_metrics',
})

const EMPTY_MODEL: AnalysisModel = { dofs: 6, nodes: [], elements: [] }

const EMPTY_RESULT: SolveResult = {
  cases: {},
  combinations: {},
  statuses: {},
  problems: {},
  provenance: {
    solverId: 'none',
    solverVersion: '0.0.0',
    inputHash: '',
    elementTypes: [],
    timestamp: '1970-01-01T00:00:00.000Z',
  },
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function failure(issues: readonly StoreyApiIssue[]) {
  return { ok: false as const, issues }
}

interface MultistoryToolDeps {
  readonly analysis: () => StructAnalysisService | undefined
}

/** 当前服务；未装配/无文档时给出可操作错误，不抛到工具运行时里。 */
function requireAnalysis(deps: MultistoryToolDeps):
  | { readonly ok: true; readonly service: StructAnalysisService }
  | { readonly ok: false; readonly issues: readonly StoreyApiIssue[] } {
  let service: StructAnalysisService | undefined
  try {
    service = deps.analysis()
  } catch {
    service = undefined
  }
  if (service === undefined) {
    return {
      ok: false,
      issues: [
        {
          code: 'multistory-no-workbench',
          message:
            '当前装配没有结构工作台（ctx.structAnalysis），无法处理楼层请求；' +
            '请先切到 struct profile 并打开一个结构项目。',
          field: 'document',
        },
      ],
    }
  }
  return { ok: true, service }
}

function metricInputs(service: StructAnalysisService): {
  readonly doc: ReturnType<StructAnalysisService['document']>
  readonly model: AnalysisModel
  readonly result: SolveResult
} {
  const doc = service.document()
  let model: AnalysisModel = EMPTY_MODEL
  try {
    model = service.derivedModel()?.model ?? EMPTY_MODEL
  } catch {
    model = EMPTY_MODEL
  }
  let result: SolveResult = EMPTY_RESULT
  try {
    result = service.result()?.result ?? EMPTY_RESULT
  } catch {
    result = EMPTY_RESULT
  }
  return { doc, model, result }
}

function filterReportCases(report: StoreyMetricsReport, caseName: string | undefined): StoreyMetricsReport {
  if (caseName === undefined || caseName === '') return report
  const wanted = caseName.trim()
  if (wanted === '') return report
  return {
    ...report,
    cases: report.cases.filter(
      (entry) => entry.name === wanted || entry.name.startsWith(`${wanted}（`),
    ),
  }
}

/** 多高层工具表（由插件在装载时逐条注册）。 */
export function multistoryTools(deps: MultistoryToolDeps): readonly ToolDescriptor[] {
  return [
    defineTool({
      name: MULTISTORY_TOOL_NAMES.listStoreys,
      impact: 'read',
      description:
        '列出当前结构文档的全部楼层编组（显式 attributes.storey 与兼容规则 storey 组）：' +
        '名称、成员/节点数、Z 标高范围、塔号、层序，以及显式编组按节点 Z 推算的建议标高/层高。' +
        '只读；不修改文档。',
      parameters: {},
      execute: () => {
        const analysis = requireAnalysis(deps)
        if (!analysis.ok) return failure(analysis.issues)
        const listed = storeyListRequest(analysis.service)
        if (!listed.ok) return failure(listed.issues)
        return {
          ok: true,
          count: listed.storeys.length,
          storeys: listed.storeys,
          explicitGroups: listed.explicitGroups,
        }
      },
    }),
    defineTool({
      name: MULTISTORY_TOOL_NAMES.setStoreyGroups,
      impact: 'reversible',
      description:
        '把已有显式编组指定/更新/取消为楼层编组（写入或删除 attributes.storey）：' +
        '每个 assignment 给 groupId 与 elevation/height（可选 tower/order）；clear:true 只删除 ' +
        'attributes.storey（保留组名、成员、颜色等原属性）。一次调用在单个事务里完成 = 一步撤销；' +
        '不能修改规则楼层组（resolved）。',
      parameters: {
        assignments: {
          type: 'array',
          required: true,
          description: '要指定/更新的显式编组（非空数组）；先 struct.list_storeys 查 groupId',
          items: {
            type: 'object',
            properties: {
              groupId: {
                type: 'number',
                required: true,
                integer: true,
                minimum: 1,
                description: '显式编组 id（正整数）',
              },
              elevation: { type: 'number', description: '层底标高（m，有限数值）' },
              height: { type: 'number', description: '层高（m，有限数值且 >= 0）' },
              tower: { type: 'string', description: '可选塔号（如 T1 / 主楼）' },
              order: { type: 'number', description: '可选层序（展示排序用）' },
              clear: {
                type: 'boolean',
                description: 'true = 清除该组的 attributes.storey（取消楼层指定）；不能与标高/层高同用',
              },
            },
            additionalProperties: false,
          },
        },
      },
      execute: (args) => {
        const analysis = requireAnalysis(deps)
        if (!analysis.ok) return failure(analysis.issues)
        return storeyEditRequest(analysis.service, { action: 'set', assignments: args.assignments })
      },
    }),
    defineTool({
      name: MULTISTORY_TOOL_NAMES.proposeStoreys,
      impact: 'reversible',
      description:
        '按当前模型节点 Z 标高聚类自动划层：批量创建显式楼层编组（写入 memberIds、jointIds 与 ' +
        'attributes.storey，保留原有显式编组不动）。可调 tolerance（m，缺省 1 mm）、tower（塔号）与 ' +
        'namePrefix（命名前缀）；一次调用 = 一个事务 = 一步撤销。',
      parameters: {
        tolerance: {
          type: 'number',
          minimum: 0,
          description: '标高聚类/归属容差（m）；缺省 0.001 m',
        },
        tower: { type: 'string', description: '可选塔号（写入 attributes.storey.tower）' },
        namePrefix: { type: 'string', description: '可选命名前缀；缺省依次为 1层、2层…（有塔号时 T1-1层）' },
        dryRun: {
          type: 'boolean',
          description: 'true = 只返回方案预览、不写文档（缺省 false = 直接创建）',
        },
      },
      execute: (args) => {
        const analysis = requireAnalysis(deps)
        if (!analysis.ok) return failure(analysis.issues)
        return storeyEditRequest(analysis.service, {
          action: 'propose',
          ...(args.tolerance === undefined ? {} : { tolerance: args.tolerance }),
          ...(args.tower === undefined ? {} : { tower: args.tower }),
          ...(args.namePrefix === undefined ? {} : { namePrefix: args.namePrefix }),
          ...(args.dryRun === undefined ? {} : { dryRun: args.dryRun }),
        })
      },
    }),
    defineTool({
      name: MULTISTORY_TOOL_NAMES.storeyMetrics,
      impact: 'read',
      description:
        '读取按塔号/楼层/工况组织的结构化楼层指标：构件数、标高/层高、层顶节点数、' +
        '合向与 X/Y 分向最大/平均位移与位移比、层间位移角与 1/θ、跳过原因（未收敛/包络/' +
        '缺节点/非法属性等）。可选 caseName 只取一个工况（包络组合按名匹配）与 format:"csv" ' +
        '返回同口径 CSV 文本。只读；不改文档、不自动求解。',
      parameters: {
        caseName: { type: 'string', description: '只看某个工况/组合（缺省全部）；名称取自求解结果' },
        format: {
          type: 'string',
          enum: ['json', 'csv'],
          description: '返回格式（缺省 json；csv 仍在 result.csv 文本里返回）',
        },
      },
      execute: (args) => {
        const analysis = requireAnalysis(deps)
        if (!analysis.ok) return failure(analysis.issues)
        let inputs: ReturnType<typeof metricInputs>
        try {
          inputs = metricInputs(analysis.service)
        } catch (error) {
          return failure([
            {
              code: 'storey-no-document',
              message: `当前没有打开的结构文档：${errorText(error)}请先打开或新建一个结构项目。`,
              field: 'document',
            },
          ])
        }
        const fullReport = storeyMetricsReport(inputs.doc, inputs.model, inputs.result)
        const report = filterReportCases(fullReport, args.caseName)
        let stale = false
        let analysisBlocked = false
        try {
          stale = analysis.service.stale === true
        } catch {
          stale = false
        }
        try {
          analysisBlocked = analysis.service.analysisBlocked() === true
        } catch {
          analysisBlocked = false
        }
        return {
          ok: true,
          stale,
          analysisBlocked,
          ...(args.format === 'csv' ? { csv: storeyMetricsCsv(report) } : {}),
          report,
          notes: report.notes,
        }
      },
    }),
  ]
}
