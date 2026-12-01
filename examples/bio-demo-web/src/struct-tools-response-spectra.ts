/**
 * **命名反应谱库的 AI 工具**（P315）：list / add / update / delete。
 *
 * ## 为什么要独立成篇
 *
 * 反应谱数据从"工况内联点列"拆成"定义库 + 工况按 `spectrumId` 引用"之后，
 * AI 需要独立读写定义：先 list 拿 id，再 add / update / delete，最后在
 * `struct.add_load_case` 里写 `spec.spectrumId`。把这四个工具塞进
 * `struct-tools-definitions.ts` 会让那个已经 1800 行的文件再长一截，而它们
 * 的写路径与其它定义**完全相同**（`analysis.edit → store`），所以单独成篇、
 * 由 `structDefinitionTools` 组装。
 *
 * ## 单一写入口
 *
 * 全部写操作走 `analysis.edit(store => store.add/update/removeResponseSpectrum)`：
 * 名字唯一、点列升序 / 值非负、阻尼 0–1、被引用不可删，这些规则都在 store 里，
 * 与界面端点、文档校验同一份实现。工具层只负责拼参数、记恰好一步历史、返回
 * 可读摘要——不在这里重写第二套校验。
 *
 * ## 影响面
 *
 * 全部 `reversible`：改的是内存文档，一条 undo 可恢复。删除仍被工况引用时
 * **拒绝**并点名工况，不级联清空引用（那会让工况在求解时才因缺谱失败）。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { mutationNote } from './struct-tools-definitions.ts'
import type { StructDefinitionToolDeps } from './struct-tools-definitions.ts'
import { ToolDomainError, resultStaleOf, runEdit } from './struct-tools-edit.ts'

/** 当前服务；未装配时给出与其它定义工具一致的可操作错误。 */
function requireAnalysis(deps: StructDefinitionToolDeps): StructAnalysisService {
  const analysis = deps.analysis()
  if (analysis === undefined) {
    throw new ToolDomainError(
      '当前装配没有结构工作台（ctx.structAnalysis），无法读写定义；' +
        '请先切到 struct profile 并打开一个工作区。',
    )
  }
  return analysis
}

/** 一个谱点参数（`{ period, value }`）。 */
const SPECTRUM_POINT_PARAM = {
  type: 'object' as const,
  properties: {
    period: {
      type: 'number' as const,
      required: true as const,
      description: '周期 T（s，≥ 0；点列必须严格升序）',
    },
    value: {
      type: 'number' as const,
      required: true as const,
      description: '谱值（按 unit：|S_a| m/s² 或 S_d m；必须 ≥ 0）',
    },
  },
} as const

/** 新增 / 更新共用的定义字段。 */
const SPECTRUM_DEFINITION_PARAMS = {
  unit: {
    type: 'string' as const,
    required: true as const,
    enum: ['m/s²', 'm'] as const,
    description: "谱值单位：'m/s²'（伪加速度谱）或 'm'（位移谱）",
  },
  damping: {
    type: 'number' as const,
    required: true as const,
    description: '阻尼比 ζ（0 ≤ ζ < 1），新建反应谱工况时用它预填 spec.damping',
  },
  points: {
    type: 'array' as const,
    required: true as const,
    items: SPECTRUM_POINT_PARAM,
    description: '周期-谱值点列（至少 1 点，周期严格升序，谱值非负）',
  },
  interpolation: {
    type: 'string' as const,
    enum: ['linear', 'log-log'] as const,
    description: "插值方式；缺省 'linear'。'log-log' 要求周期与谱值都 > 0",
  },
  description: { type: 'string' as const, description: '备注（只做标注，不参与计算）' },
} as const

/** 谱的简短可读摘要（列表回执）。 */
function spectrumText(spectrum: {
  readonly id: number
  readonly name: string
  readonly unit: string
  readonly damping: number
  readonly points: readonly unknown[]
}): string {
  return `${spectrum.name}（id ${spectrum.id}，${spectrum.unit}，ζ=${spectrum.damping}，${spectrum.points.length} 点）`
}

/** 输出 schema 的公共部分。 */
const MUTATION_SUMMARY_FIELDS = {
  action: {
    type: 'string' as const,
    required: true as const,
    enum: ['create', 'update', 'delete'] as const,
    description: '本次动作',
  },
  recorded: {
    type: 'boolean' as const,
    required: true as const,
    description: '本次是否真的记了一步历史（无变化 / 失败时为 false）',
  },
  canUndo: {
    type: 'boolean' as const,
    required: true as const,
    description: '现在是否可撤销（应用内 Ctrl+Z 与 struct.undo 共用同一份历史）',
  },
  resultStale: {
    type: 'boolean' as const,
    required: true as const,
    description: '求解结果是否已因本次编辑而过期（过期需重新 struct.run）',
  },
  fields: {
    type: 'array' as const,
    required: true as const,
    items: { type: 'string' as const },
    description: '本次写入 / 清空 / 删除的字段名',
  },
  note: { type: 'string' as const, required: true as const, description: '一句话结论' },
} as const

function listResponseSpectraTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.list_response_spectra',
    impact: 'read',
    description:
      '列出文档的**命名反应谱库**：id / 名称 / 单位 / 阻尼 / 点列，以及被哪些反应谱工况引用。' +
      '反应谱工况按 spectrumId 引用；写谱 / 改谱 / 删谱前先用它拿真实 id。只读，可安全重试。',
    parameters: {
      id: { type: 'number', integer: true, description: '只取这一条（省略 = 全部）' },
      limit: {
        type: 'number',
        integer: true,
        minimum: 1,
        maximum: 200,
        description: '最多返回多少条（缺省 50）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          count: { type: 'number', required: true },
          spectra: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'number', required: true },
                name: { type: 'string', required: true },
                unit: { type: 'string', required: true },
                damping: { type: 'number', required: true },
                interpolation: { type: 'string' },
                description: { type: 'string' },
                points: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    properties: {
                      period: { type: 'number', required: true },
                      value: { type: 'number', required: true },
                    },
                  },
                },
                referencedByCases: {
                  type: 'array',
                  required: true,
                  items: { type: 'string' },
                  description: '引用本谱的反应谱工况名（删除保护按它判断）',
                },
              },
            },
          },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            value.count === 0
              ? '文档里还没有命名反应谱；用 struct.add_response_spectrum 建一条。'
              : `命名反应谱（${value.count} 条）：` +
                value.spectra.map((item) => spectrumText(item)).join('；') +
                '。',
        },
      ],
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      const document = analysis.document()
      const spectra = Array.isArray(document.responseSpectra) ? document.responseSpectra : []
      const limit = args.limit ?? 50
      const selected =
        args.id === undefined ? spectra.slice(0, limit) : spectra.filter((item) => item.id === args.id)
      return {
        count: selected.length,
        spectra: selected.map((spectrum) => ({
          id: spectrum.id,
          name: spectrum.name,
          unit: spectrum.unit,
          damping: spectrum.damping,
          ...(spectrum.interpolation === undefined ? {} : { interpolation: spectrum.interpolation }),
          ...(spectrum.description === undefined ? {} : { description: spectrum.description }),
          points: spectrum.points.map((point: { period: number; value: number }) => ({
            period: point.period,
            value: point.value,
          })),
          referencedByCases: document.loadCases
            .filter(
              (loadCase) =>
                loadCase.type === 'response-spectrum' && loadCase.spec.spectrumId === spectrum.id,
            )
            .map((loadCase) => loadCase.name),
        })),
      }
    },
  })
}

function addResponseSpectrumTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_response_spectrum',
    impact: 'reversible',
    description:
      '新建一条**命名反应谱**，返回 id。之后在 struct.add_load_case 里用 spec.spectrumId 引用它；' +
      '谱数据不再内联在工况里。点列按周期严格升序、谱值非负，阻尼 0 ≤ ζ < 1。' +
      '成功恰好记 1 步历史；只保存定义，不求解。',
    parameters: {
      name: { type: 'string', required: true, description: '谱名（非空、文档内唯一）' },
      ...SPECTRUM_DEFINITION_PARAMS,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          spectrumId: { type: 'number', required: true },
          ...MUTATION_SUMMARY_FIELDS,
        },
      },
      render: (_args, value) => [
        { type: 'text', text: `已新建反应谱（id ${value.spectrumId}）；${value.note}` },
      ],
    },
    execute(args) {
      const definition = {
        name: args.name,
        unit: args.unit,
        damping: args.damping,
        points: (args.points ?? []).map((point) => ({ period: point.period, value: point.value })),
        ...(args.interpolation === undefined ? {} : { interpolation: args.interpolation }),
        ...(args.description === undefined ? {} : { description: args.description }),
      }
      const { value, recorded, session } = runEdit(
        deps,
        () => `新建反应谱 ${args.name}`,
        (analysis) => {
          let createdId = 0
          analysis.edit((store) => {
            createdId = store.addResponseSpectrum(definition)
          })
          return { ok: true as const, id: createdId }
        },
        () => '反应谱新建被拒绝。',
      )
      const stale = resultStaleOf(requireAnalysis(deps))
      return {
        spectrumId: value.id,
        action: 'create' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: Object.keys(definition),
        note: mutationNote(session, `已新建反应谱 ${args.name}（id ${value.id}）`, recorded, stale),
      }
    },
  })
}

function updateResponseSpectrumTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_response_spectrum',
    impact: 'reversible',
    description:
      '修改一条命名反应谱（补丁语义：缺键保持原值；给 points 时是**完整替换**）。' +
      '改名安全：反应谱工况按 id 引用，不会悬空。成功恰好记 1 步历史；改谱会让旧结果过期。',
    parameters: {
      id: { type: 'number', integer: true, required: true, description: '要修改的谱 id' },
      name: { type: 'string', description: '新名称（非空、唯一）；省略保持原值' },
      unit: {
        type: 'string',
        enum: ['m/s²', 'm'] as const,
        description: '新单位；省略保持原值',
      },
      damping: { type: 'number', description: '新阻尼比；省略保持原值' },
      points: {
        type: 'array',
        items: SPECTRUM_POINT_PARAM,
        description: '完整替换点列；省略保持原值',
      },
      interpolation: {
        type: 'string',
        enum: ['linear', 'log-log'] as const,
        description: '新插值方式；省略保持原值',
      },
      description: { type: 'string', description: '新备注；省略保持原值' },
    },
    output: {
      schema: {
        type: 'object',
        properties: { spectrumId: { type: 'number', required: true }, ...MUTATION_SUMMARY_FIELDS },
      },
      render: (_args, value) => [
        { type: 'text', text: `已修改反应谱（id ${value.spectrumId}）；${value.note}` },
      ],
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      const existing = (analysis.document().responseSpectra ?? []).find((item) => item.id === args.id)
      if (existing === undefined) {
        throw new ToolDomainError(`反应谱 id ${args.id} 不在当前文档中，可能已被删除。`)
      }
      const interpolation = args.interpolation ?? existing.interpolation
      const description = args.description ?? existing.description
      const definition = {
        name: args.name ?? existing.name,
        unit: args.unit ?? existing.unit,
        damping: args.damping ?? existing.damping,
        points:
          args.points === undefined
            ? existing.points.map((point) => ({ period: point.period, value: point.value }))
            : args.points.map((point) => ({ period: point.period, value: point.value })),
        ...(interpolation === undefined ? {} : { interpolation }),
        ...(description === undefined ? {} : { description }),
      }
      const { value, recorded, session } = runEdit(
        deps,
        () => `改反应谱 ${args.id}`,
        (service) => {
          service.edit((store) => {
            store.updateResponseSpectrum(args.id, definition)
          })
          return { ok: true as const, id: args.id }
        },
        () => '反应谱修改被拒绝。',
      )
      const stale = resultStaleOf(requireAnalysis(deps))
      return {
        spectrumId: value.id,
        action: 'update' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: Object.keys(definition),
        note: mutationNote(session, `已改反应谱 ${definition.name}（id ${args.id}）`, recorded, stale),
      }
    },
  })
}

function deleteResponseSpectrumTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_response_spectrum',
    impact: 'reversible',
    description:
      '删除一条命名反应谱。仍被反应谱工况的 spec.spectrumId 引用时**拒绝**并点名工况' +
      '（不级联清空引用——那会让工况在求解时才因缺谱失败）。成功恰好记 1 步历史，可撤销。',
    parameters: {
      id: { type: 'number', integer: true, required: true, description: '要删除的谱 id' },
    },
    output: {
      schema: {
        type: 'object',
        properties: { spectrumId: { type: 'number', required: true }, ...MUTATION_SUMMARY_FIELDS },
      },
      render: (_args, value) => [
        { type: 'text', text: `已删除反应谱（id ${value.spectrumId}）；${value.note}` },
      ],
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      const existing = (analysis.document().responseSpectra ?? []).find((item) => item.id === args.id)
      if (existing === undefined) {
        throw new ToolDomainError(`反应谱 id ${args.id} 不在当前文档中，可能已被删除。`)
      }
      const { value, recorded, session } = runEdit(
        deps,
        () => `删反应谱 ${existing.name}（id ${args.id}）`,
        (service) => {
          service.edit((store) => {
            store.removeResponseSpectrum(args.id)
          })
          return { ok: true as const, id: args.id }
        },
        () => '反应谱删除被拒绝。',
      )
      const stale = resultStaleOf(requireAnalysis(deps))
      return {
        spectrumId: value.id,
        action: 'delete' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: ['id'],
        note: mutationNote(session, `已删反应谱 ${existing.name}（id ${args.id}）`, recorded, stale),
      }
    },
  })
}

/** 组合四条反应谱工具（顺序：只读清单 → 增 → 改 → 删）。 */
export function structResponseSpectrumTools(
  deps: StructDefinitionToolDeps,
): readonly ToolDescriptor[] {
  return [
    listResponseSpectraTool(deps),
    addResponseSpectrumTool(deps),
    updateResponseSpectrumTool(deps),
    deleteResponseSpectrumTool(deps),
  ]
}

/** 工具名清单（宿主登记与验收脚本对账用；顺序与 {@link structResponseSpectrumTools} 相同）。 */
export const STRUCT_RESPONSE_SPECTRUM_TOOL_NAMES = [
  'struct.list_response_spectra',
  'struct.add_response_spectrum',
  'struct.update_response_spectrum',
  'struct.delete_response_spectrum',
] as const
