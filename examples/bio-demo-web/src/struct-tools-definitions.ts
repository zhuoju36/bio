/**
 * **结构文档定义层 AI 工具**（材料 / 截面 / 荷载样式 / 工况 / 组合）。
 *
 * ## 为什么这组工具在宿主、而不在 `@building-in-one/bio-plugin-struct-tools`
 *
 * 与编辑类工具（`struct-tools-edit.ts`）同一个理由：定义也是文档的一部分，
 * 每次写必须与**应用内撤销/重做共享同一份历史**（`DocumentSession`），
 * 而历史属于宿主。工具层只做三件事：
 *
 *  1. 把参数拼成**与 HTTP 端点同一条请求体**（`materialDefinitionRequest` /
 *     `sectionDefinitionRequest` / `patternRequest` / `caseRequest` /
 *     `combinationRequest`）——校验、删除保护、写文档的语义与界面完全一致，
 *     不在这里重写第二套规则；
 *  2. 用 `recordHistoryEdit` 记**恰好一步**历史（失败 / 无变化不记）；
 *  3. 返回带 id 的可读摘要（`recorded` / `canUndo` / `resultStale` / `note`），
 *     以及模型继续操作需要的定义名。
 *
 * ## 更新为什么是补丁语义
 *
 * 底层端点要求"整体替换"（`material` 必须给全 `name/kind/E`，`loads` 必须给全
 * 数组）。对模型直接暴露整体替换，会逼它先读一遍再回写，中间任何一个字段
 * 抄错都会静默改坏定义。工具层因此**先读当前定义、再合并补丁**：
 * 缺键保持原值，`clear` 显式清空可选字段。合并只发生在工具层，写入口仍是
 * 端点——"读-合并-校验-写"是一个同步调用，不会与界面并发写错位。
 *
 * ## 引用保护
 *
 * 删除仍被引用的定义由端点 / store 拒绝（材料被构件引用、截面被同类构件引用、
 * 样式被工况引用、工况被组合或续算链引用），**不级联删除**。工具层把错误里的
 * 引用数与名字原样透传，模型能据此告诉用户"先改哪几处"。
 *
 * ## 影响面
 *
 * 全部 `reversible`：改的是内存文档，一条 undo 可恢复。P273 的 AI 安全边界
 * 因此把它们归入"可自动应用的文档层写"；每次写恰好 +1 条 undo，
 * 写后对账深度（`runtime.js`）能发现绕过 store 的写。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import {
  CASE_TYPES,
  COMBINATION_CATEGORIES,
  COMBINATION_KINDS,
  COMBINATION_RESPONSE_SPECTRUM_RULES,
  LINK_DOFS,
  LINK_PROPERTY_TYPES,
  LOAD_CASE_KINDS,
  STRUCT_MATERIAL_KINDS,
} from '@building-in-one/bio-struct-analysis'
import type {
  CableSection,
  FrameSection,
  LinkPropertyDef,
  SectionPart,
  SolidSection,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'
import type { DefinitionMutation } from './definitions.ts'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'
import {
  caseRequest,
  combinationRequest,
  patternRequest,
} from '@building-in-one/bio-plugin-struct-workbench'

import type { DocumentSession } from './current-document.ts'
import {
  materialDefinitionRequest,
  sectionDefinitionRequest,
} from './definitions.ts'
import { linkPropertiesSnapshot, linkPropertyRequest } from './link-properties.ts'
import { describeOperation } from './struct-history.ts'
import { structResponseSpectrumTools } from './struct-tools-response-spectra.ts'
import {
  LOAD_PARAM,
  ToolDomainError,
  resultStaleOf,
  runEdit,
} from './struct-tools-edit.ts'
import type { StructEditToolDeps } from './struct-tools-edit.ts'

/* ────────────────────────────── 依赖 ────────────────────────────── */

/**
 * 依赖与编辑类工具完全相同：**取当前服务与会话的函数**。
 *
 * 直接复用 {@link StructEditToolDeps}（`analysis` + `session`），而不是另立一个
 * 形状相同的接口：`server.ts` 里两者由同一组 `currentStructAnalysis()` /
 * `documentSession` 提供，多一个接口只会多一处需要同步的装配。
 */
export type StructDefinitionToolDeps = StructEditToolDeps

/** 定义种类（`struct.list_definitions` 的过滤值，也是各工具 `kind` 字段的取值）。 */
export const DEFINITION_KINDS = [
  'material',
  'frame-section',
  'surface-section',
  'solid-section',
  'cable-section',
  'load-pattern',
  'load-case',
  'load-combination',
] as const

export type DefinitionKind = (typeof DEFINITION_KINDS)[number]

/* ────────────────────────────── 小工具 ────────────────────────────── */

/** 当前服务；未装配时给出与编辑工具一致的可操作错误。 */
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

/** 把领域失败折成一段可操作文本（字段 + 消息 + 错误码）。 */
function failureText(
  result: DefinitionMutation | { readonly ok: boolean; readonly error?: unknown },
): string {
  if (result.ok) return ''
  const error = result.error
  if (typeof error !== 'object' || error === null) return '定义编辑被拒绝（没有错误详情）。'
  const record = error as Record<string, unknown>
  const field = typeof record['field'] === 'string' ? record['field'] : 'body'
  const message = typeof record['message'] === 'string' ? record['message'] : '定义编辑被拒绝。'
  const code = typeof record['code'] === 'string' ? record['code'] : 'definition-failed'
  return `${field}：${message}（${code}）`
}

/**
 * 写成功后的摘要尾句。
 *
 * 与编辑类工具的 `summarize` 同一口径，但不报"构件总数"（定义编辑与构件数
 * 无关，硬塞一个数只会让模型以为定义动了构件）。
 */
export function mutationNote(
  session: DocumentSession,
  base: string,
  recorded: boolean,
  stale: boolean,
): string {
  const state = session.historyState()
  return (
    base +
    (recorded
      ? `；已记 1 步历史（可撤销${state.undoLabel === undefined ? '' : `：${state.undoLabel}`}）`
      : '；文档没有变化，未记历史') +
    (stale ? '；旧结果已过期，需要重新 struct.run' : '')
  )
}

/** 具名实体（材料 / 截面 / 样式）的可读标签。 */
function entityLabel(kind: string, name: string | undefined, id: number | string): string {
  return name === undefined ? `${kind} #${id}` : `${kind}「${name}」（#${id}）`
}

/* ─────────────────────── 截面 / 材料输出 schema（v8） ─────────────────────── */

/** 截面输出字段（三类操作共用）。v8 的 id 是字符串（`sec-1`）。 */
const SECTION_OUTPUT_FIELDS = {
  sectionId: { type: 'string' as const, required: true as const, description: '截面 id（v8 字符串，如 sec-1）' },
  category: {
    type: 'string' as const,
    required: true as const,
    description: '截面类别：frame（框架）/ surface（面）/ solid（体块）/ cable（索）',
  },
  name: { type: 'string' as const, description: '截面名（delete 时取操作前文档，读不到则省略）' },
} as const

/** 材料输出字段。v8 的 id 是字符串（`mat-1`）。 */
const MATERIAL_OUTPUT_FIELDS = {
  materialId: { type: 'string' as const, required: true as const, description: '材料 id（v8 字符串，如 mat-1）' },
  name: { type: 'string' as const, description: '材料名（delete 时取操作前文档）' },
} as const

/** 荷载样式输出字段。 */
const PATTERN_OUTPUT_FIELDS = {
  patternId: { type: 'number' as const, required: true as const, description: '荷载样式 id' },
  name: { type: 'string' as const, description: '样式名（delete 时取操作前文档）' },
} as const

/** 工况输出字段（v4 工况按名字识别，没有实体 id）。 */
const CASE_OUTPUT_FIELDS = {
  caseName: { type: 'string' as const, required: true as const, description: '荷载工况名（工况的身份键）' },
} as const

/** 组合输出字段。 */
const COMBINATION_OUTPUT_FIELDS = {
  combinationName: {
    type: 'string' as const,
    required: true as const,
    description: '荷载组合名（组合的身份键）',
  },
} as const

/** 所有修改类工具共用的输出字段。 */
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

/** 材料编辑（增/改/删）的输出 schema。 */
const MATERIAL_OUTPUT = {
  type: 'object' as const,
  properties: { ...MUTATION_SUMMARY_FIELDS, ...MATERIAL_OUTPUT_FIELDS },
}

/** 截面编辑（增/改/删）的输出 schema。 */
const SECTION_OUTPUT = {
  type: 'object' as const,
  properties: { ...MUTATION_SUMMARY_FIELDS, ...SECTION_OUTPUT_FIELDS },
}

/* ────────────────────────────── 材料 ────────────────────────────── */

/** 材料物理量（v8 文档口径：E / 强度 kPa，density kN/m³）。 */
const MATERIAL_ELASTIC_PARAMS = {
  E: {
    type: 'number' as const,
    required: true as const,
    description: '弹性模量 E（**kPa**，v8 文档口径；C30 ≈ 3.0e7 kPa、Q355 ≈ 2.06e8 kPa）',
  },
  nu: {
    type: 'number' as const,
    description: '泊松比 ν（(−1, 0.5)；省略 = 不写该键，派生按材料缺省处理）',
  },
  density: {
    type: 'number' as const,
    required: true as const,
    description: '质量密度（**kN/m³**，v8 文档口径；C30 ≈ 24.5166、Q355 ≈ 76.9822）',
  },
  alpha: {
    type: 'number' as const,
    description: '线膨胀系数 α（1/℃）；温度荷载要用时给出，如 1.0e-5',
  },
} as const

/** 设计强度（v8 文档口径：kPa）。 */
const MATERIAL_DESIGN_PARAMS = {
  fc: { type: 'number' as const, description: '混凝土轴心抗压 fc（kPa）' },
  ft: { type: 'number' as const, description: '混凝土轴心抗拉 ft（kPa）' },
  fy: { type: 'number' as const, description: '钢材 / 钢筋屈服 fy（kPa）' },
  fu: { type: 'number' as const, description: '钢材 / 钢筋抗拉极限 fu（kPa）' },
  fcu: { type: 'number' as const, description: '混凝土立方体抗压 fcu（kPa）' },
  ft0: { type: 'number' as const, description: '木材顺纹抗拉 ft0（kPa）' },
  fc0: { type: 'number' as const, description: '木材顺纹抗压 fc0（kPa）' },
  fm: { type: 'number' as const, description: '木材抗弯 fm（kPa）' },
  fv: { type: 'number' as const, description: '木材顺纹抗剪 fv（kPa）' },
} as const

function addMaterialTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_material',
    impact: 'reversible',
    description:
      '新建一条**材料定义**（v9：材料是独立对象，E 用 kPa、density 用 kN/m³、强度用 kPa）。' +
      '名称必须唯一。成功返回 materialId，恰好记 1 步历史。' +
      '新建材料本身不改变任何构件：材料由**截面的 part** 引用，' +
      '要让构件换材料请复制一条截面并改 part 的 materialId，再 struct.update_member 改 sectionId。',
    parameters: {
      name: { type: 'string', required: true, description: '材料名（非空且文档内唯一），如 C30 / Q355' },
      kind: {
        type: 'string',
        required: true,
        enum: STRUCT_MATERIAL_KINDS,
        description: `材料种类：${STRUCT_MATERIAL_KINDS.join(' / ')}`,
      },
      grade: { type: 'string', description: '规范牌号（C30 / Q355 / HRB400）；只作标注' },
      ...MATERIAL_ELASTIC_PARAMS,
      ...MATERIAL_DESIGN_PARAMS,
    },
    output: {
      schema: MATERIAL_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已新建${entityLabel('材料', value.name, value.materialId)}` +
            `（字段：${value.fields.join('、') || '无'}；${value.note}）`,
        },
      ],
    },
    execute(args) {
      const raw: Record<string, unknown> = {
        name: args.name,
        kind: args.kind,
        elastic: {
          E: args.E,
          ...(args.nu === undefined ? {} : { nu: args.nu }),
          density: args.density,
          ...(args.alpha === undefined ? {} : { alpha: args.alpha }),
        },
      }
      if (args.grade !== undefined) raw['grade'] = args.grade
      const design: Record<string, number> = {}
      for (const key of ['fc', 'ft', 'fy', 'fu', 'fcu', 'ft0', 'fc0', 'fm', 'fv'] as const) {
        const value = args[key]
        if (value !== undefined) design[key] = value
      }
      if (Object.keys(design).length > 0) raw['design'] = design
      const payload = { action: 'create', material: raw }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/definitions/material', payload, previous),
        (analysis) => materialDefinitionRequest(analysis, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('材料新建被拒绝。')
      const analysis = requireAnalysis(deps)
      return {
        materialId: value.id,
        name: args.name,
        action: 'create' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: resultStaleOf(analysis),
        fields: Object.keys(raw),
        note: mutationNote(session, `已新建材料「${args.name}」（id ${value.id}）`, recorded, resultStaleOf(analysis)),
      }
    },
  })
}

/** `struct.update_material` 的可清空字段。 */
const MATERIAL_CLEARABLE = [
  'nu',
  'alpha',
  'fc',
  'ft',
  'fy',
  'fu',
  'fcu',
  'ft0',
  'fc0',
  'fm',
  'fv',
] as const

function updateMaterialTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_material',
    impact: 'reversible',
    description:
      '修改一条**材料定义**（补丁语义：只给要改的字段，缺键保持原值；可选物理量用 clear 清空）。' +
      'E 用 kPa、density 用 kN/m³、强度用 kPa（v8 文档口径）。' +
      '改 E / density 会让引用该材料的截面派生量变化，改完需重新 struct.run。',
    parameters: {
      id: { type: 'string', required: true, description: '材料 id（v8 字符串，如 mat-1）' },
      name: { type: 'string', description: '新名称（非空且与其它材料不重名）；省略保持原值' },
      kind: { type: 'string', enum: STRUCT_MATERIAL_KINDS, description: '材料种类；省略保持原值' },
      grade: { type: 'string', description: '规范牌号；省略保持原值' },
      ...MATERIAL_ELASTIC_PARAMS,
      ...MATERIAL_DESIGN_PARAMS,
      clear: {
        type: 'array',
        items: { type: 'string', enum: MATERIAL_CLEARABLE },
        description:
          '要**清空**的可选字段（nu / alpha / fc / ft / fy / fu / fcu / ft0 / fc0 / fm / fv）；与同名参数同时给出时 clear 优先。',
      },
    },
    output: {
      schema: MATERIAL_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已更新${entityLabel('材料', value.name, value.materialId)}` +
            `（字段：${value.fields.join('、') || '无'}；${value.note}）`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'update' as const, id: args.id }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/definitions/material', payload, previous),
        (analysis) => {
          const existing = analysis.document().materials.find((candidate) => candidate.id === args.id)
          if (existing === undefined) return materialDefinitionRequest(analysis, payload)
          const elastic: Record<string, number> = { ...existing.elastic }
          const design: Record<string, number> = { ...(existing.design ?? {}) }
          const raw: Record<string, unknown> = {
            name: existing.name,
            kind: existing.kind,
            ...(existing.grade === undefined ? {} : { grade: existing.grade }),
            elastic,
            ...(Object.keys(design).length === 0 ? {} : { design }),
            ...(existing.constitutive === undefined ? {} : { constitutive: existing.constitutive }),
            ...(existing.color === undefined ? {} : { color: existing.color }),
          }
          if (args.name !== undefined) raw['name'] = args.name
          if (args.kind !== undefined) raw['kind'] = args.kind
          if (args.grade !== undefined) raw['grade'] = args.grade
          for (const key of ['E', 'nu', 'density', 'alpha'] as const) {
            const next = args[key]
            if (next !== undefined) elastic[key] = next
          }
          for (const key of ['fc', 'ft', 'fy', 'fu', 'fcu', 'ft0', 'fc0', 'fm', 'fv'] as const) {
            const next = args[key]
            if (next !== undefined) design[key] = next
          }
          for (const key of args.clear ?? []) {
            if (key === 'nu' || key === 'alpha') delete elastic[key]
            else delete design[key]
          }
          if (Object.keys(design).length === 0) delete raw['design']
          return materialDefinitionRequest(analysis, { action: 'update', id: args.id, material: raw })
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('材料更新被拒绝。')
      const analysis = requireAnalysis(deps)
      const name = analysis.document().materials.find((item) => item.id === args.id)?.name
      const fields = Object.keys(args).filter((key) => key !== 'id')
      return {
        materialId: args.id,
        ...(name === undefined ? {} : { name }),
        action: 'update' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: resultStaleOf(analysis),
        fields,
        note: mutationNote(
          session,
          `已更新材料 ${args.id}${fields.length === 0 ? '（没有字段）' : `（${fields.join('、')}）`}`,
          recorded,
          resultStaleOf(analysis),
        ),
      }
    },
  })
}

function deleteMaterialTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_material',
    impact: 'reversible',
    description:
      '删除一条**材料定义**。仍被截面引用（parts / SolidSection.materialId）时**拒绝删除**并列出引用数——' +
      'v8 的构件没有 materialId，材料由截面承载；先改截面的 part 材料或删截面。成功恰好记 1 步历史。',
    parameters: {
      id: { type: 'string', required: true, description: '材料 id（v8 字符串，如 mat-1）' },
    },
    output: {
      schema: MATERIAL_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text: `已删除${entityLabel('材料', value.name, value.materialId)}；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'delete' as const, id: args.id }
      let name: string | undefined
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/definitions/material', payload, previous),
        (analysis) => {
          name = analysis.document().materials.find((item) => item.id === args.id)?.name
          return materialDefinitionRequest(analysis, payload)
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('材料删除被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        materialId: args.id,
        ...(name === undefined ? {} : { name }),
        action: 'delete' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: ['material'],
        note: mutationNote(session, `已删除材料 ${args.id}`, recorded, stale),
      }
    },
  })
}

/* ────────────────────────────── 截面 ────────────────────────────── */

/** v8 的 part 形状（不含 rebar-layer：AI 工具暂不建钢筋层，避免位置数组写错）。 */
const SECTION_PART_SHAPES = ['rect', 'circle', 'circle-tube', 'rect-tube', 'I', 'box'] as const

/** part 的几何参数（v8：单位米）。 */
const SECTION_PART_GEOMETRY_PARAMS = {
  width: { type: 'number' as const, description: 'rect：宽（米）' },
  height: { type: 'number' as const, description: 'rect / rect-tube / I / box：高（米）' },
  diameter: { type: 'number' as const, description: 'circle：直径（米）' },
  outer: { type: 'number' as const, description: 'circle-tube / rect-tube：圆管直径 / 方管外宽（米）' },
  thickness: { type: 'number' as const, description: 'circle-tube / rect-tube：壁厚（米，< outer/2）' },
  wallThickness: { type: 'number' as const, description: 'box：壁厚（米，< min(width,height)/2）' },
  flangeWidth: { type: 'number' as const, description: 'I：上翼缘宽（米，= SAP t2）' },
  webThickness: { type: 'number' as const, description: 'I：腹板厚（米）' },
  flangeThickness: { type: 'number' as const, description: 'I：上翼缘厚（米，= SAP tf）' },
  bottomFlangeWidth: {
    type: 'number' as const,
    description: 'I：下翼缘宽（米，= SAP t2b）；省略 = 上翼缘宽（对称 I）',
  },
  bottomFlangeThickness: {
    type: 'number' as const,
    description: 'I：下翼缘厚（米，= SAP tfb）；省略 = 上翼缘厚（对称 I）',
  },
} as const

const SECTION_KIND_DESCRIPTION =
  '截面类别：frame（框架截面：均匀单 part 或 composite SRC/CFST）/ surface（面截面：单 rect part + thickness）/ ' +
  'solid（体块截面：只有 materialId）/ cable（索截面：materialId + area，无 I / J / parts / 厚度）。' +
  'v8 的截面 id 是字符串（sec-N），材料和几何在 part / materialId 里。' +
  'I 型钢有六个尺寸：height / flangeWidth / flangeThickness / webThickness / ' +
  'bottomFlangeWidth / bottomFlangeThickness（上下翼缘可不同；后两项省略 = 同上翼缘）。'

/** 截面族的可读名（工具摘要与错误提示共用一份，避免四族各写一遍三元表达式）。 */
function sectionFamilyLabel(category: 'frame' | 'surface' | 'solid' | 'cable'): string {
  return category === 'frame'
    ? '框架截面'
    : category === 'surface'
      ? '面截面'
      : category === 'cable'
        ? '索截面'
        : '体块截面'
}

/** 读一个有限数参数。 */
function numberArg(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 从工具参数造一个 uniform 框架 part（几何单位米）。 */
function uniformPartFromArgs(raw: Record<string, unknown>): SectionPart {
  const shape = raw['shape']
  const materialId = raw['materialId']
  if (typeof materialId !== 'string' || materialId === '') {
    throw new ToolDomainError('缺少 materialId：v8 的截面 part 必须引用一条材料（材料是独立对象）。')
  }
  const role = raw['role'] === 'steel' || raw['role'] === 'tube' || raw['role'] === 'concrete'
    ? raw['role']
    : 'concrete'
  const need = (key: string): number => {
    const value = numberArg(raw[key])
    if (value === undefined) {
      throw new ToolDomainError(`形状 ${String(shape)} 缺少参数 ${key}（米）。`)
    }
    return value
  }
  switch (shape) {
    case 'rect':
      return { id: 'part-1', role, materialId, shape: 'rect', width: need('width'), height: need('height') }
    case 'circle':
      return { id: 'part-1', role, materialId, shape: 'circle', diameter: need('diameter') }
    case 'circle-tube':
      return { id: 'part-1', role, materialId, shape: 'circle-tube', outer: need('outer'), thickness: need('thickness') }
    case 'rect-tube':
      return { id: 'part-1', role, materialId, shape: 'rect-tube', outer: need('outer'), thickness: need('thickness') }
    case 'I':
      return {
        id: 'part-1',
        role,
        materialId,
        shape: 'I',
        height: need('height'),
        flangeWidth: need('flangeWidth'),
        webThickness: need('webThickness'),
        flangeThickness: need('flangeThickness'),
        // v10 不等翼缘：下翼缘缺省 = 上翼缘（旧调用只给四尺寸仍是合法对称 I）。
        bottomFlangeWidth:
          raw['bottomFlangeWidth'] === undefined ? need('flangeWidth') : need('bottomFlangeWidth'),
        bottomFlangeThickness:
          raw['bottomFlangeThickness'] === undefined
            ? need('flangeThickness')
            : need('bottomFlangeThickness'),
      }
    case 'box':
      return {
        id: 'part-1',
        role,
        materialId,
        shape: 'box',
        width: need('width'),
        height: need('height'),
        wallThickness: need('wallThickness'),
      }
    default:
      throw new ToolDomainError(
        `未知 part 形状 ${JSON.stringify(shape)}；可用：${SECTION_PART_SHAPES.join(' / ')}。` +
          '（钢筋层 rebar-layer 请用 parts 数组直接给。）',
      )
  }
}

/** 把工具参数里的 `parts` 数组原样收成 v8 part（校验由端点 / 校验器负责）。 */
function partsFromArgs(value: unknown): readonly SectionPart[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new ToolDomainError('parts 必须是数组（每个元素是一条 part 对象）。')
  return value as unknown as readonly SectionPart[]
}

function addSectionTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_section',
    impact: 'reversible',
    description:
      '新建一条**截面定义**（v9：截面 = parts 组合，材料在 part 里）。' +
      '普通截面给 category + shape + 几何尺寸 + materialId（自动造 uniform 单 part）；' +
      '组合截面给 category=frame + kind=composite + parts 数组 + compositeType（SRC / CFST）。' +
      '体块截面给 category=solid + materialId；索截面给 category=cable + materialId + area（m²）。' +
      '成功返回 sectionId（字符串），恰好记 1 步历史。',
    parameters: {
      category: { type: 'string', required: true, enum: ['frame', 'surface', 'solid', 'cable'], description: SECTION_KIND_DESCRIPTION },
      name: { type: 'string', required: true, description: '截面名（同类内唯一）' },
      kind: {
        type: 'string',
        enum: ['uniform', 'composite'],
        description: '框架截面类型：uniform（恰好 1 个 part）/ composite（≥2 个 part，SRC / CFST）',
      },
      shape: { type: 'string', enum: SECTION_PART_SHAPES, description: 'uniform 框架截面的 part 形状' },
      materialId: { type: 'string', description: 'uniform 截面 / 体块截面 / 索截面的材料 id（mat-N）' },
      area: {
        type: 'number',
        description: '索截面的截面面积（**m²**，必须 > 0；界面按 mm² / cm² 显示，存储换算为 m²）',
      },
      ...SECTION_PART_GEOMETRY_PARAMS,
      thickness: { type: 'number', description: '面截面的板厚（米，与 part 的 width / height / diameter 一致）' },
      parts: {
        type: 'array',
        description: '直接给 v8 parts 数组（组合截面 / 钢筋层时用）；元素形如 {id, role, materialId, shape, ...几何}',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', required: true },
            role: { type: 'string', required: true, description: 'concrete / steel / tube / rebar / other' },
            materialId: { type: 'string', required: true },
            shape: { type: 'string', required: true, enum: ['rect', 'circle', 'circle-tube', 'rect-tube', 'I', 'box', 'rebar-layer'] },
            ...SECTION_PART_GEOMETRY_PARAMS,
            barDiameter: { type: 'number' },
            barCount: { type: 'number' },
            positions: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
          },
        },
      },
      compositeType: { type: 'string', enum: ['SRC', 'CFST'], description: '组合类型（kind=composite 时必填）' },
      referenceMaterialId: { type: 'string', description: '组合截面的参考材料 id（缺省 = parts[0] 的材料）' },
    },
    output: {
      schema: SECTION_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已新建${entityLabel(sectionFamilyLabel(value.category as 'frame' | 'surface' | 'solid' | 'cable'), value.name, value.sectionId)}` +
            `（字段：${value.fields.join('、') || '无'}；${value.note}）`,
        },
      ],
    },
    execute(args) {
      const raw: Record<string, unknown> = { name: args.name }
      const category = args.category
      const parts = partsFromArgs(args.parts)
      if (category === 'cable') {
        // 索截面 = 材料 + 面积（无 I / J / parts / 厚度）：预应变是构件级属性，
        // 不进截面（同一根索截面可用于不同张拉力的索）。
        if (args.materialId === undefined) {
          throw new ToolDomainError('索截面必须给 materialId（E / density 全部来自材料引用）。')
        }
        const area = numberArg(args.area)
        if (area === undefined) {
          throw new ToolDomainError(
            '索截面必须给 area（截面面积，m²，正数）；界面按 mm² / cm² 输入，存储仍是 m²。',
          )
        }
        raw['family'] = 'cable'
        raw['materialId'] = args.materialId
        raw['area'] = area
      } else if (category === 'solid') {
        raw['materialId'] = args.materialId
        raw['family'] = 'solid'
      } else if (category === 'surface') {
        const thickness = numberArg(args.thickness)
        if (thickness === undefined) throw new ToolDomainError('面截面必须给厚度 thickness（米）。')
        raw['family'] = 'surface'
        raw['kind'] = 'uniform'
        raw['thickness'] = thickness
        raw['parts'] = parts ?? [
          { id: 'part-1', role: 'concrete', materialId: args.materialId, shape: 'rect', width: thickness, height: thickness },
        ]
      } else {
        const kind = args.kind ?? (parts === undefined ? 'uniform' : 'composite')
        raw['family'] = 'frame'
        raw['kind'] = kind
        if (parts !== undefined) raw['parts'] = parts
        else raw['parts'] = [uniformPartFromArgs(args as unknown as Record<string, unknown>)]
        if (kind === 'composite') {
          if (args.compositeType === undefined) {
            throw new ToolDomainError('组合截面必须给 compositeType（SRC / CFST）。')
          }
          raw['composite'] = {
            type: args.compositeType,
            ...(args.referenceMaterialId === undefined ? {} : { referenceMaterialId: args.referenceMaterialId }),
          }
        }
      }
      const payload = { action: 'create', section: raw }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/definitions/section', payload, previous),
        (analysis) => sectionDefinitionRequest(analysis, category, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('截面新建被拒绝。')
      const analysis = requireAnalysis(deps)
      return {
        sectionId: value.id,
        category,
        name: args.name,
        action: 'create' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: resultStaleOf(analysis),
        fields: Object.keys(raw),
        note: mutationNote(session, `已新建${sectionFamilyLabel(category)}「${args.name}」（id ${value.id}）`, recorded, resultStaleOf(analysis)),
      }
    },
  })
}

function updateSectionTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_section',
    impact: 'reversible',
    description:
      '修改一条**截面定义**（补丁语义：只给要改的字段）。可改 name / materialId（改写所有 part 的材料）/ ' +
      'uniform 形状与尺寸 / 面厚 thickness / 直接替换 parts / 组合类型；' +
      '索截面可改 materialId / area。' +
      'v8 的 id 是字符串（sec-N）。成功恰好记 1 步历史；改截面会让引用它的构件结果失效。',
    parameters: {
      id: { type: 'string', required: true, description: '截面 id（v8 字符串，如 sec-1）' },
      category: { type: 'string', required: true, enum: ['frame', 'surface', 'solid', 'cable'], description: SECTION_KIND_DESCRIPTION },
      name: { type: 'string', description: '新名称；省略保持原值' },
      materialId: { type: 'string', description: '替换所有 part 的材料 / 体块与索截面的材料；省略保持原值' },
      shape: { type: 'string', enum: SECTION_PART_SHAPES, description: 'uniform 框架截面换形状（须同时给完整尺寸）' },
      ...SECTION_PART_GEOMETRY_PARAMS,
      thickness: { type: 'number', description: '面截面新厚度（米）' },
      area: { type: 'number', description: '索截面的新面积（**m²**，必须 > 0）；省略保持原值' },
      parts: {
        type: 'array',
        description: '直接替换 v8 parts 数组（组合 / 钢筋层）',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', required: true },
            role: { type: 'string', required: true },
            materialId: { type: 'string', required: true },
            shape: { type: 'string', required: true, enum: ['rect', 'circle', 'circle-tube', 'rect-tube', 'I', 'box', 'rebar-layer'] },
            ...SECTION_PART_GEOMETRY_PARAMS,
            barDiameter: { type: 'number' },
            barCount: { type: 'number' },
            positions: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
          },
        },
      },
      compositeType: { type: 'string', enum: ['SRC', 'CFST'], description: '改组合类型' },
      referenceMaterialId: { type: 'string', description: '改组合截面的参考材料 id' },
    },
    output: {
      schema: SECTION_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已更新${entityLabel(sectionFamilyLabel(value.category as 'frame' | 'surface' | 'solid' | 'cable'), value.name, value.sectionId)}` +
            `（字段：${value.fields.join('、') || '无'}；${value.note}）`,
        },
      ],
    },
    execute(args) {
      const category = args.category
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/definitions/section', { action: 'update', id: args.id }, previous),
        (analysis) => {
          const document = analysis.document()
          const collection: readonly (
            | FrameSection
            | SurfaceSection
            | SolidSection
            | CableSection
            | undefined
          )[] =
            category === 'frame'
              ? document.frameSections
              : category === 'surface'
                ? document.surfaceSections
                : category === 'cable'
                  ? document.cableSections
                  : document.solidSections
          const existing = collection.find((item) => item?.id === args.id)
          if (existing === undefined) {
            return sectionDefinitionRequest(analysis, category, { action: 'update', id: args.id })
          }
          const raw: Record<string, unknown> = { name: existing.name }
          if (category === 'cable') {
            const cable = existing as CableSection
            raw['family'] = 'cable'
            raw['materialId'] = args.materialId ?? cable.materialId
            raw['area'] = args.area ?? cable.area
          } else if (category === 'solid') {
            raw['materialId'] = args.materialId ?? (existing as SolidSection).materialId
          } else if (category === 'surface') {
            const surface = existing as SurfaceSection
            const thickness = args.thickness ?? surface.thickness
            raw['thickness'] = thickness
            const nextParts = partsFromArgs(args.parts)
            if (nextParts !== undefined) raw['parts'] = nextParts
            else if (args.thickness !== undefined || args.materialId !== undefined) {
              raw['parts'] = surface.parts.map((part) => ({
                ...part,
                ...(args.materialId === undefined ? {} : { materialId: args.materialId }),
                ...(part.shape === 'rect'
                  ? { width: thickness, height: thickness }
                  : part.shape === 'circle'
                    ? { diameter: thickness }
                    : {}),
              }))
            } else raw['parts'] = surface.parts
          } else {
            const frame = existing as FrameSection
            const kind = frame.kind
            raw['kind'] = kind
            let parts = partsFromArgs(args.parts) ?? frame.parts
            if (args.parts === undefined && args.materialId !== undefined) {
              parts = parts.map((part) => ({ ...part, materialId: args.materialId as string }))
            }
            const rawArgs = args as unknown as Record<string, unknown>
            const geometryKeys = [
              'height',
              'width',
              'flangeWidth',
              'flangeThickness',
              'webThickness',
              'bottomFlangeWidth',
              'bottomFlangeThickness',
              'diameter',
              'outer',
              'thickness',
              'wallThickness',
              'role',
            ] as const
            const hasGeometryPatch = geometryKeys.some((key) => rawArgs[key] !== undefined)
            if (args.parts === undefined && (args.shape !== undefined || hasGeometryPatch)) {
              if (frame.parts.length === 1) {
                const base = frame.parts[0]!
                const sameShape = args.shape === undefined || args.shape === base.shape
                const merged: Record<string, unknown> = sameShape
                  ? {
                      ...(base as unknown as Record<string, unknown>),
                      ...(args.materialId === undefined ? {} : { materialId: args.materialId }),
                    }
                  : {
                      materialId: args.materialId ?? base.materialId,
                      role: rawArgs['role'] ?? base.role,
                      shape: args.shape,
                    }
                for (const key of geometryKeys) {
                  if (rawArgs[key] !== undefined) merged[key] = rawArgs[key]
                }
                const nextPart = uniformPartFromArgs(merged)
                parts = [
                  {
                    ...nextPart,
                    id: base.id,
                    ...(sameShape && base.offset !== undefined ? { offset: base.offset } : {}),
                  },
                ]
              } else if (args.shape !== undefined) {
                parts = [uniformPartFromArgs(rawArgs)]
              } else {
                throw new ToolDomainError(
                  `截面 ${args.id} 包含 ${frame.parts.length} 个 part（组合截面），不能用顶层几何字段做局部补丁；请直接传 parts 数组。`,
                )
              }
            }
            raw['parts'] = parts
            const compositeType = args.compositeType ?? frame.composite?.type
            if (compositeType !== undefined) {
              raw['composite'] = {
                type: compositeType,
                ...((args.referenceMaterialId ?? frame.composite?.referenceMaterialId) === undefined
                  ? {}
                  : { referenceMaterialId: args.referenceMaterialId ?? frame.composite?.referenceMaterialId }),
              }
            }
          }
          if (args.name !== undefined) raw['name'] = args.name
          return sectionDefinitionRequest(analysis, category, { action: 'update', id: args.id, section: raw })
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('截面更新被拒绝。')
      const analysis = requireAnalysis(deps)
      const fields = Object.keys(args).filter((key) => key !== 'id')
      const name = args.name
      return {
        sectionId: args.id,
        category,
        ...(name === undefined ? {} : { name }),
        action: 'update' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: resultStaleOf(analysis),
        fields,
        note: mutationNote(session, `已更新截面 ${args.id}${fields.length === 0 ? '（没有字段）' : `（${fields.join('、')}）`}`, recorded, resultStaleOf(analysis)),
      }
    },
  })
}

function deleteSectionTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_section',
    impact: 'reversible',
    description:
      '删除一条**截面定义**。仍被同族构件引用时**拒绝删除**并列出引用数与引用名（不级联清空引用）。' +
      'v8 的 id 是字符串（sec-N）。成功恰好记 1 步历史。',
    parameters: {
      id: { type: 'string', required: true, description: '截面 id（v8 字符串，如 sec-1）' },
      category: { type: 'string', required: true, enum: ['frame', 'surface', 'solid', 'cable'], description: SECTION_KIND_DESCRIPTION },
    },
    output: {
      schema: SECTION_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text: `已删除${entityLabel(sectionFamilyLabel(value.category as 'frame' | 'surface' | 'solid' | 'cable'), value.name, value.sectionId)}；${value.note}`,
        },
      ],
    },
    execute(args) {
      let name: string | undefined
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/definitions/section', { action: 'delete', id: args.id }, previous),
        (analysis) => {
          const document = analysis.document()
          const collection =
            args.category === 'frame'
              ? document.frameSections
              : args.category === 'surface'
                ? document.surfaceSections
                : args.category === 'cable'
                  ? document.cableSections
                  : document.solidSections
          name = (collection as readonly { id: string; name: string }[]).find((item) => item.id === args.id)?.name
          return sectionDefinitionRequest(analysis, args.category, { action: 'delete', id: args.id })
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('截面删除被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        sectionId: args.id,
        category: args.category,
        ...(name === undefined ? {} : { name }),
        action: 'delete' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: ['section'],
        note: mutationNote(session, `已删除截面 ${args.id}`, recorded, stale),
      }
    },
  })
}

/* ────────────────────────────── 荷载样式 ────────────────────────────── */

/** 样式里的荷载数组项：六种 Load 联合无法在 DSL 里穷举，复用 add_load 的同一份对象说明。 */
const LOAD_ITEM_PARAM = {
  type: 'object' as const,
  properties: LOAD_PARAM.properties,
  description: LOAD_PARAM.description,
}

function addLoadPatternTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_load_pattern',
    impact: 'reversible',
    description:
      '新建一条**荷载样式**（荷载的容器：dead/live/wind/… + 自重系数 + 荷载数组）。' +
      '新建后它还不参与计算——要再用 struct.add_load_case 建一条工况按名字引用它。' +
      '荷载条目也可以稍后用 struct.add_load 逐条追加。成功返回 patternId，恰好记 1 步历史。',
    parameters: {
      name: { type: 'string', required: true, description: '样式名（非空、文档内唯一），如「恒载」' },
      kind: {
        type: 'string',
        required: true,
        enum: LOAD_CASE_KINDS,
        description: '荷载种类：dead / live / wind / snow / seismic / temperature / prestress / moving',
      },
      selfWeightMultiplier: {
        type: 'number',
        minimum: 0,
        description:
          '自重系数（无量纲，≥ 0）：1 = 按材料密度自动施加自重，0 / 省略 = 不施加。' +
          '负值会让自重反向，端点会拒绝。',
      },
      loads: {
        type: 'array',
        items: LOAD_ITEM_PARAM,
        description:
          '荷载条目数组（缺省 = 空数组）。每条是与 POST /api/struct/loads 相同形状的 Load：' +
          'nodal / line / surface / temperature / strain / displacement。' +
          '线荷载字段示例：{ "kind":"line","member":1,"direction":"local-v","q":-10000 }（N/m）；' +
          '重力方向：{ "kind":"line","member":1,"direction":"gravity","q":10000 }（q > 0 向下）。',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...PATTERN_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已新建${entityLabel('荷载样式', value.name, value.patternId)}；${value.note}`,
        },
      ],
    },
    execute(args) {
      const pattern = {
        name: args.name,
        kind: args.kind,
        ...(args.selfWeightMultiplier === undefined
          ? {}
          : { selfWeightMultiplier: args.selfWeightMultiplier }),
        loads: args.loads ?? [],
      }
      const payload = { action: 'create', pattern }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/patterns', payload, previous),
        (analysis) => patternRequest(analysis, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载样式新建被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        patternId: value.patternId,
        name: args.name,
        action: 'create' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: Object.keys(pattern),
        note:
          mutationNote(
            session,
            `已新建荷载样式「${args.name}」（id ${value.patternId}）`,
            recorded,
            stale,
          ) +
          '；只加样式不会产生可求解的工况：需要参与计算请接着调用 struct.add_load_case 建一条工况引用它',

      }
    },
  })
}

function updateLoadPatternTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_load_pattern',
    impact: 'reversible',
    description:
      '修改一条**荷载样式**（补丁语义：只给要改的字段，缺键保持原值）。' +
      '给 loads 时是**完整替换**整个荷载数组（不是逐条合并）；给 selfWeightMultiplier=0 表示不施加自重。' +
      '改名会在同一条命令里同步工况里的样式引用（按名字引用）。成功恰好记 1 步历史。' +
      '只想加一条荷载请用 struct.add_load，不要重发整个数组。',
    parameters: {
      patternId: { type: 'number', integer: true, required: true, description: '荷载样式 id' },
      name: { type: 'string', description: '新样式名（非空且不重名）；省略保持原值' },
      kind: { type: 'string', enum: LOAD_CASE_KINDS, description: '荷载种类；省略保持原值' },
      selfWeightMultiplier: {
        type: 'number',
        minimum: 0,
        description: '自重系数（≥ 0，0 = 不施加）；省略保持原值',
      },
      loads: {
        type: 'array',
        items: LOAD_ITEM_PARAM,
        description: '完整荷载数组（整体替换）；省略保持原数组',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...PATTERN_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已更新${entityLabel('荷载样式', value.name, value.patternId)}；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'update' as const, patternId: args.patternId }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/patterns', payload, previous),
        (analysis) => {
          const existing = analysis
            .document()
            .patterns.find((candidate) => candidate.id === args.patternId)
          if (existing === undefined) return patternRequest(analysis, payload)
          const pattern: Record<string, unknown> = {
            name: args.name ?? existing.name,
            kind: args.kind ?? existing.kind,
            loads: args.loads ?? existing.loads,
          }
          const multiplier =
            args.selfWeightMultiplier === undefined
              ? existing.selfWeightMultiplier
              : args.selfWeightMultiplier
          if (multiplier !== undefined) pattern.selfWeightMultiplier = multiplier
          return patternRequest(analysis, { action: 'update', patternId: args.patternId, pattern })
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载样式更新被拒绝。')
      const analysis = requireAnalysis(deps)
      const name = analysis
        .document()
        .patterns.find((item) => item.id === args.patternId)?.name
      const fields = Object.keys(args).filter((key) => key !== 'patternId')
      const stale = resultStaleOf(analysis)
      return {
        patternId: args.patternId,
        ...(name === undefined ? {} : { name }),
        action: 'update' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields,
        note: mutationNote(
          session,
          `已更新荷载样式 #${args.patternId}${fields.length === 0 ? '（没有字段）' : `（${fields.join('、')}）`}`,
          recorded,
          stale,
        ),
      }
    },
  })
}

function deleteLoadPatternTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_load_pattern',
    impact: 'reversible',
    description:
      '删除一条**荷载样式**。仍被荷载工况引用时拒绝删除并列出引用数与工况名（不级联删除引用）——' +
      '先改或删这些工况的 loads。成功恰好记 1 步历史，可撤销。' +
      '只想删样式里的一条荷载，用 struct.remove_load（按 patternId + loadIndex）。',
    parameters: {
      patternId: { type: 'number', integer: true, required: true, description: '荷载样式 id' },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...PATTERN_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已删除${entityLabel('荷载样式', value.name, value.patternId)}；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'remove' as const, patternId: args.patternId }
      let name: string | undefined
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/patterns', payload, previous),
        (analysis) => {
          name = analysis
            .document()
            .patterns.find((item) => item.id === args.patternId)?.name
          return patternRequest(analysis, payload)
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载样式删除被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        patternId: args.patternId,
        ...(name === undefined ? {} : { name }),
        action: 'delete' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: ['pattern'],
        note: mutationNote(
          session,
          `已删除荷载样式 #${args.patternId}`,
          recorded,
          stale,
        ),
      }
    },
  })
}

/* ────────────────────────────── 荷载工况 ────────────────────────────── */

/** 工况对样式的引用（按名字；factor 缺省 1）。 */
const CASE_LOAD_REF_PARAM = {
  type: 'object' as const,
  properties: {
    pattern: { type: 'string' as const, required: true as const, description: '荷载样式名（必须已存在）' },
    factor: {
      type: 'number' as const,
      description: '参与系数（有限且非零，缺省 1）；0 等于不引用，端点会拒绝',
    },
  },
}

function addLoadCaseTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_load_case',
    impact: 'reversible',
    description:
      '新建一条**荷载工况**（按名字识别，没有实体 id；名字是结果 / 组合 / 依赖图的键，必须唯一）。' +
      '缺省 type=linear-static。工况按名字引用荷载样式，所以先用 struct.add_load_pattern 建样式。' +
      'type / spec 的结构由 store 校验器逐项检查（模态、时程、反应谱等参数见文档层契约）；' +
      '只保存、不求解。成功恰好记 1 步历史。',
    parameters: {
      name: { type: 'string', required: true, description: '工况名（非空、文档内唯一），如「恒载」' },
      type: {
        type: 'string',
        enum: CASE_TYPES,
        description:
          '工况类型（缺省 linear-static）：' +
          CASE_TYPES.join(' / ') +
          '。moving-load / steady-state / psd / hyperstatic 为已声明未实现：可保存，运行时会被显式拒绝。',
      },
      spec: {
        type: 'object',
        properties: {},
        description:
          '该类型专属参数（必须与 type 一致，校验器报 case-spec-type-mismatch）。' +
          '例如 linear-static 写 { "type":"linear-static" }；模态写 ' +
          '{ "type":"modal","numModes":6,"method":"eigen" }，可选 tolerance / maxIter / subspaceExtra ' +
          '（子空间迭代收敛参数，缺省 1e-10 / 100 / 8；反应谱继承其 modalCase 的这组参数）。' +
          '省略时端点补 linear-static 的缺省 spec；type 不是 linear-static 时必须显式给 spec。',
      },
      loads: {
        type: 'array',
        items: CASE_LOAD_REF_PARAM,
        description: '工况引用的荷载样式数组（按名字）；缺省 = 空（模态 / 屈曲可为空）',
      },
      continuesFrom: {
        type: 'string',
        description: '初始条件：继承该工况末态（本工况荷载为增量）；省略 = 从零。不能引用自己或成环',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...CASE_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已新建荷载工况「${value.caseName}」；${value.note}`,
        },
      ],
    },
    execute(args) {
      const loadCase = {
        name: args.name,
        ...(args.type === undefined ? {} : { type: args.type }),
        ...(args.spec === undefined ? {} : { spec: args.spec }),
        ...(args.loads === undefined ? {} : { loads: args.loads }),
        ...(args.continuesFrom === undefined ? {} : { continuesFrom: args.continuesFrom }),
      }
      const payload = { action: 'create', loadCase }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/load-cases', payload, previous),
        (analysis) => caseRequest(analysis, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载工况新建被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        caseName: value.caseName,
        action: 'create' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: Object.keys(loadCase),
        note: mutationNote(session, `已新建荷载工况「${value.caseName}」`, recorded, stale),
      }
    },
  })
}

function updateLoadCaseTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_load_case',
    impact: 'reversible',
    description:
      '修改一条**荷载工况**（补丁语义：缺键保持原值；给 loads / spec 时是完整替换）。' +
      '**不支持改名**：工况名是组合 / 续算链 / 结果的键，要改名请新建一条、把引用改过去、再删除旧的。' +
      'name 参数只用于回显，给不同的名字会被端点拒绝。成功恰好记 1 步历史。' +
      '模态工况的 spec 若含 tolerance / maxIter / subspaceExtra，更新时是完整替换：' +
      '这三个可选收敛参数也要一并给出，否则会被整体替换成缺省（走内核默认 1e-10 / 100 / 8）。' +
      '改工况会让结果过期，需要重新 struct.run。',
    parameters: {
      caseName: { type: 'string', required: true, description: '要修改的工况名（定位键）' },
      name: {
        type: 'string',
        description: '回显用；必须与 caseName 相同（不支持改名），省略即不变',
      },
      type: { type: 'string', enum: CASE_TYPES, description: '新工况类型；省略保持原值。换类型时 spec 必须同步给' },
      spec: {
        type: 'object',
        properties: {},
        description: '完整专属参数对象（整体替换）；省略保持原值',
      },
      loads: {
        type: 'array',
        items: CASE_LOAD_REF_PARAM,
        description: '完整样式引用数组（整体替换）；省略保持原值。传空数组 = 清空引用',
      },
      continuesFrom: { type: 'string', description: '新的续算前置工况名；省略保持原值' },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...CASE_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已更新荷载工况「${value.caseName}」；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'update' as const, caseName: args.caseName }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/load-cases', payload, previous),
        (analysis) => {
          const existing = analysis
            .document()
            .loadCases.find((candidate) => candidate.name === args.caseName)
          if (existing === undefined) return caseRequest(analysis, payload)
          const loadCase: Record<string, unknown> = { name: args.name ?? existing.name }
          if (args.type !== undefined) loadCase.type = args.type
          if (args.spec !== undefined) loadCase.spec = args.spec
          if (args.loads !== undefined) loadCase.loads = args.loads
          // 续算前置只能在**给出新名字**时改变：端点对缺省字段做"保留"语义，
          // 没有"清空 continuesFrom"的底层入口。这里如实不做假清除。
          if (args.continuesFrom !== undefined) {
            loadCase.continuesFrom = args.continuesFrom
          }
          return caseRequest(analysis, { action: 'update', caseName: args.caseName, loadCase })
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载工况更新被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      const fields = Object.keys(args).filter(
        (key) => key !== 'caseName' && key !== 'name',
      )
      return {
        caseName: value.caseName,
        action: 'update' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields,
        note: mutationNote(
          session,
          `已更新荷载工况「${value.caseName}」${fields.length === 0 ? '' : `（${fields.join('、')}）`}`,
          recorded,
          stale,
        ),
      }
    },
  })
}

function deleteLoadCaseTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_load_case',
    impact: 'reversible',
    description:
      '删除一条**荷载工况**。仍被荷载组合、其它工况（continuesFrom / modalCase / referenceCase / fromCase）' +
      '引用时拒绝删除并列出引用（不级联删组合或改写续算链）。' +
      '成功恰好记 1 步历史；工况的结果不会自动删除，需另用界面删结果或用 struct.run 重算。',
    parameters: {
      caseName: { type: 'string', required: true, description: '要删除的工况名' },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...CASE_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已删除荷载工况「${value.caseName}」；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'remove' as const, caseName: args.caseName }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/load-cases', payload, previous),
        (analysis) => caseRequest(analysis, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载工况删除被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        caseName: value.caseName,
        action: 'delete' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: ['loadCase'],
        note: mutationNote(session, `已删除荷载工况「${value.caseName}」`, recorded, stale),
      }
    },
  })
}

/* ────────────────────────────── 荷载组合 ────────────────────────────── */

/** 组合的工况名 → 系数映射（键是工况名，DSL 只能声明成开放对象）。 */
const COMBINATION_FACTORS_PARAM = {
  type: 'object' as const,
  required: true as const,
  properties: {},
  description:
    '工况名 → 系数（至少一项；工况必须存在；系数必须有限且非零）。' +
    '例如 { "恒载": 1.2, "风载": 1.4 }。系数 0 等于不参与，会在结果里静默消失，端点会拒绝。',
}

const COMBINATION_KIND_DESCRIPTION =
  `组合的数学种类：${COMBINATION_KINDS.join(' / ')}。` +
  'linear-add 引用非线性 / 时程工况是 error（必须用 continuesFrom 串联而不是相加）；' +
  'srss 只对模态 / 反应谱结果有意义。'

const COMBINATION_CATEGORY_DESCRIPTION =
  `规范类别（可选，缺省 = 未分类）：${COMBINATION_CATEGORIES.join(' / ')}。` +
  '它与 kind 并列：kind 决定怎么叠加，category 决定按哪一档规范口径出结果。'

const COMBINATION_RESPONSE_SPECTRUM_RULE_DESCRIPTION =
  `组合级 RSA 合成规则（可选，缺省 = linear-sum-abs）：${COMBINATION_RESPONSE_SPECTRUM_RULES.join(' / ')}。` +
  '只用于含反应谱来源的 linear-add 组合：linear-sum-abs = Σ|f|·a（旧行为）；' +
  'srss = √Σ(|f|·a)²（每个 RSA 来源须只含一个方向，两方向权重按用户给的 factors 原样使用）；' +
  'srss-0.85 = 双向 0.85 SRSS，要求恰好两个 RSA 来源（一个 X、一个 Y，均单方向），' +
  '**0.85 由规则自身施加，factors 必须填未折减的方向幅值且两方向取同一基准系数**' +
  '（基准 1.4 应写 {X:1.4, Y:1.4}，不要先把 0.85 乘进去写成 {X:1.4, Y:1.19}）。' +
  '多方向 RSA 工况的 combined 是 L1 幅值和，不能冒充双向 SRSS；请把方向拆成独立 RSA 工况。'

function addCombinationTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_combination',
    impact: 'reversible',
    description:
      '新建一条**荷载组合**（按名字识别；工况引用与系数在写入前校验）。' +
      '组合不参与求解除非工况都有结果；新建本身不触发计算。成功恰好记 1 步历史。' +
      '批量建组合请直接调界面 / HTTP 的批量入口（AI 工具一次只建一条，保证一步一个撤销点）。',
    parameters: {
      name: { type: 'string', required: true, description: '组合名（非空、文档内唯一）' },
      kind: { type: 'string', required: true, enum: COMBINATION_KINDS, description: COMBINATION_KIND_DESCRIPTION },
      category: {
        type: 'string',
        enum: COMBINATION_CATEGORIES,
        description: COMBINATION_CATEGORY_DESCRIPTION,
      },
      responseSpectrumRule: {
        type: 'string',
        enum: COMBINATION_RESPONSE_SPECTRUM_RULES,
        description: COMBINATION_RESPONSE_SPECTRUM_RULE_DESCRIPTION,
      },
      factors: COMBINATION_FACTORS_PARAM,
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...COMBINATION_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已新建荷载组合「${value.combinationName}」；${value.note}`,
        },
      ],
    },
    execute(args) {
      const combination = {
        name: args.name,
        kind: args.kind,
        ...(args.category === undefined ? {} : { category: args.category }),
        ...(args.responseSpectrumRule === undefined
          ? {}
          : { responseSpectrumRule: args.responseSpectrumRule }),
        factors: args.factors,
      }
      const payload = { action: 'create', combination }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/load-combinations', payload, previous),
        (analysis) => combinationRequest(analysis, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载组合新建被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        combinationName: value.combinationName,
        action: 'create' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: Object.keys(combination),
        note: mutationNote(
          session,
          `已新建荷载组合「${value.combinationName}」`,
          recorded,
          stale,
        ),
      }
    },
  })
}

function updateCombinationTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_combination',
    impact: 'reversible',
    description:
      '修改一条**荷载组合**（补丁语义：缺键保持原值；给 factors 时是完整替换）。' +
      '允许改名（组合按名字识别，改名会替换旧组合）；改名后旧结果按名字失效。' +
      '可用 clearCategory 把规范化类别清回"未分类"。成功恰好记 1 步历史。',
    parameters: {
      combinationName: { type: 'string', required: true, description: '要修改的组合名（定位键）' },
      name: { type: 'string', description: '新组合名；省略保持原值' },
      kind: { type: 'string', enum: COMBINATION_KINDS, description: COMBINATION_KIND_DESCRIPTION },
      category: { type: 'string', enum: COMBINATION_CATEGORIES, description: COMBINATION_CATEGORY_DESCRIPTION },
      clearCategory: {
        type: 'boolean',
        description: 'true = 清除规范化类别（回到未分类）；与 category 同时给出时以 category 为准',
      },
      responseSpectrumRule: {
        type: 'string',
        enum: COMBINATION_RESPONSE_SPECTRUM_RULES,
        description: COMBINATION_RESPONSE_SPECTRUM_RULE_DESCRIPTION + ' 省略保持原值。',
      },
      clearResponseSpectrumRule: {
        type: 'boolean',
        description:
          'true = 清除 responseSpectrumRule（回到缺省 linear-sum-abs）；与 responseSpectrumRule 同时给出时以 responseSpectrumRule 为准',
      },
      factors: {
        type: 'object',
        properties: {},
        description: COMBINATION_FACTORS_PARAM.description + ' 省略保持原值；给定时是完整替换。',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...COMBINATION_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已更新荷载组合「${value.combinationName}」；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'update' as const, combinationName: args.combinationName }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation('/api/struct/load-combinations', payload, previous),
        (analysis) => {
          const existing = analysis
            .document()
            .loadCombinations.find((candidate) => candidate.name === args.combinationName)
          if (existing === undefined) return combinationRequest(analysis, payload)
          const combination: Record<string, unknown> = {
            name: args.name ?? existing.name,
            kind: args.kind ?? existing.kind,
            factors: args.factors ?? existing.factors,
          }
          if (args.category !== undefined) {
            combination.category = args.category
          } else if (args.clearCategory !== true && existing.category !== undefined) {
            combination.category = existing.category
          }
          if (args.responseSpectrumRule !== undefined) {
            combination.responseSpectrumRule = args.responseSpectrumRule
          } else if (
            args.clearResponseSpectrumRule !== true &&
            existing.responseSpectrumRule !== undefined
          ) {
            combination.responseSpectrumRule = existing.responseSpectrumRule
          }
          return combinationRequest(analysis, {
            action: 'update',
            combinationName: args.combinationName,
            combination,
          })
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载组合更新被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      const fields = Object.keys(args).filter(
        (key) =>
          key !== 'combinationName' &&
          key !== 'name' &&
          key !== 'clearCategory' &&
          key !== 'clearResponseSpectrumRule',
      )
      return {
        combinationName: value.combinationName,
        action: 'update' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields,
        note: mutationNote(
          session,
          `已更新荷载组合「${value.combinationName}」${fields.length === 0 ? '' : `（${fields.join('、')}）`}`,
          recorded,
          stale,
        ),
      }
    },
  })
}

function deleteCombinationTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_combination',
    impact: 'reversible',
    description:
      '删除一条**荷载组合**（没有别的实体引用组合，因此无删除守卫）。' +
      '成功恰好记 1 步历史，可撤销；组合的结果会随结果过期失效。',
    parameters: {
      combinationName: { type: 'string', required: true, description: '要删除的组合名' },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...COMBINATION_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已删除荷载组合「${value.combinationName}」；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'remove' as const, combinationName: args.combinationName }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => describeOperation('/api/struct/load-combinations', payload, previous),
        (analysis) => combinationRequest(analysis, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('荷载组合删除被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        combinationName: value.combinationName,
        action: 'delete' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: ['combination'],
        note: mutationNote(
          session,
          `已删除荷载组合「${value.combinationName}」`,
          recorded,
          stale,
        ),
      }
    },
  })
}

/**
 * 按规范插件的生成器自动生成荷载组合（B-10 宿主写工具）。
 *
 * 为什么放在宿主而不是 `bio-plugin-struct-tools`：生成组合是**文档写操作**，
 * 必须与界面撤销/重做共享 `DocumentSession` 历史（每次成功写入恰好 +1 步，
 * 失败 / 无变化不记）。工具包里只能标 `irreversible` 或丢掉历史，前者会被
 * AI 面板的安全闸门拒绝、后者让用户无法撤销一次批量建模。因此与
 * `struct.add_combination` 一样落在宿主，复用 `runEdit`。
 *
 * 生成器本身是纯函数（只读文档、不写），由规范插件登记进
 * `structCombinationGenerators`；本工具不实现任何规范系数。
 */
function generateCombinationsTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.generate_combinations',
    impact: 'reversible',
    description:
      '用已登记的组合生成器（规范插件提供，如 gb50068-auto）按当前文档自动生成**荷载组合**并写入' +
      '（一次可撤销编辑：整个生成只占 1 步历史）。生成器只读文档里的荷载样式 / 工况，' +
      '不触发求解；与文档已有组合同名的跳过不覆盖；生成器返回 problems 时整批拒绝、一条都不写。' +
      '返回新增 / 跳过 / 说明；生成器 id 由规范插件登记，未知 id 的错误响应会列出当前可用 id。' +
      '成功恰好记 1 步历史；没有新增时不记历史。',
    parameters: {
      generatorId: {
        type: 'string',
        required: true,
        description:
          '组合生成器 id（例如 gb50068-auto）；当前 profile 可用 id 见生成失败响应的可用列表（或规范插件的生成器清单）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          generatorId: { type: 'string', required: true, description: '实际使用的生成器 id' },
          added: {
            type: 'array',
            required: true,
            items: { type: 'string' },
            description: '本次写入的组合名（按写入顺序）',
          },
          skipped: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                reason: { type: 'string', required: true },
              },
            },
            description: '被跳过（未写入）的组合及原因（重名等）',
          },
          notes: {
            type: 'array',
            required: true,
            items: { type: 'string' },
            description: '生成器返回的说明（缺什么、用了哪组系数）',
          },
          recorded: {
            type: 'boolean',
            required: true,
            description: '本次是否真的记了一步历史（无变化 / 失败时为 false）',
          },
          canUndo: {
            type: 'boolean',
            required: true,
            description: '现在是否可撤销（应用内 Ctrl+Z 与 struct.undo 共用同一份历史）',
          },
          staleBefore: {
            type: 'boolean',
            required: true,
            description: '写入前求解结果是否已过期（用于区分"本来就过期"与"因本次写入过期"）',
          },
          resultStale: {
            type: 'boolean',
            required: true,
            description: '写入后求解结果是否已过期（过期需重新 struct.run）',
          },
          note: { type: 'string', required: true, description: '一句话结论' },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: `生成荷载组合（${String(value.generatorId)}）；${String(value.note)}` },
      ],
    },
    execute(args) {
      // 写入前先记一次，文案才能区分"本来就过期"与"因本次写入而过期"。
      const staleBefore = resultStaleOf(requireAnalysis(deps))
      const { value, recorded, session } = runEdit(
        deps,
        `生成荷载组合（${args.generatorId}）`,
        (analysis) => {
          try {
            const generated = analysis.generateCombinations(args.generatorId)
            return { ok: true as const, generated }
          } catch (error) {
            return {
              ok: false as const,
              message: error instanceof Error ? error.message : String(error),
            }
          }
        },
        (outcome) => (outcome.ok ? '' : outcome.message),
      )
      if (!value.ok) throw new ToolDomainError(value.message)
      const generated = value.generated
      const staleAfter = resultStaleOf(requireAnalysis(deps))
      const addedText =
        generated.added.length === 0
          ? `没有生成新组合（${generated.skipped.length} 条被跳过）`
          : `已生成 ${generated.added.length} 条荷载组合：${generated.added.join('、')}` +
            (generated.skipped.length === 0 ? '' : `；跳过 ${generated.skipped.length} 条`)
      const historyText = recorded
        ? `；已记 1 步历史（可撤销${session.historyState().undoLabel === undefined ? '' : `：${session.historyState().undoLabel}`}）`
        : '；文档没有变化，未记历史'
      const staleText = staleBefore
        ? '；写入前结果已过期（本次写入未使其恢复），需要重新 struct.run'
        : staleAfter
          ? '；旧结果已因本次写入而过期，需要重新 struct.run'
          : ''
      return {
        generatorId: args.generatorId,
        added: generated.added,
        skipped: generated.skipped,
        notes: generated.notes,
        recorded,
        canUndo: session.historyState().canUndo,
        staleBefore,
        resultStale: staleAfter,
        note: `${addedText}${historyText}${staleText}`,
      }
    },
  })
}

/* ────────────────────────────── 只读清单 ────────────────────────────── */

/**
 * 定义清单（只读）。
 *
 * 写工具都用 id / 名字定位，而 `struct.get_document` 只给定义的**数量**，
 * 模型拿不到材料 id、截面尺寸、样式里的荷载。没有这个读工具，更新 / 删除
 * 定义只能靠猜 id——那正是"AI 是一等公民"要消灭的。列表只读，不在 undo 里。
 */
function listDefinitionsTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.list_definitions',
    impact: 'read',
    description:
      '列出文档里的**定义**（v9）：材料（elastic.E kPa / density kN/m³ / design 强度）、框架截面（parts 组合 + 组合类型）、' +
      '面截面（厚度 + 单 part）、体块截面（materialId）、索截面（materialId + area m²）、荷载样式 / 工况 / 组合。' +
      '分页：limit（每个种类 1–500，缺省 100）+ offset；kind 可只取一类。' +
      '写任何定义前先用它确认真实 id（字符串）/ 名字；只读，可安全重试。',
    parameters: {
      kind: {
        type: 'string',
        enum: DEFINITION_KINDS,
        description: '只列这一类定义；省略 = 八类都列',
      },
      limit: {
        type: 'number',
        integer: true,
        minimum: 1,
        maximum: 500,
        description: '每个种类本页返回的条数上限（缺省 100，最大 500）',
      },
      offset: {
        type: 'number',
        integer: true,
        minimum: 0,
        description: '每个种类跳过前多少条（缺省 0）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          offset: { type: 'number', required: true },
          limit: { type: 'number', required: true },
          counts: {
            type: 'object',
            required: true,
            properties: {
              materials: { type: 'number', required: true },
              frameSections: { type: 'number', required: true },
              surfaceSections: { type: 'number', required: true },
              solidSections: { type: 'number', required: true },
              cableSections: { type: 'number', required: true },
              loadPatterns: { type: 'number', required: true },
              loadCases: { type: 'number', required: true },
              loadCombinations: { type: 'number', required: true },
            },
          },
          materials: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                grade: { type: 'string' },
                E: { type: 'number', required: true, description: '弹性模量（kPa）' },
                nu: { type: 'number' },
                density: { type: 'number', description: '质量密度（kN/m³）' },
                alpha: { type: 'number' },
                design: { type: 'object', properties: {} },
              },
            },
          },
          frameSections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                compositeType: { type: 'string' },
                parts: { type: 'array', required: true, items: { type: 'object', properties: {} } },
              },
            },
          },
          surfaceSections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                thickness: { type: 'number' },
                materialId: { type: 'string' },
              },
            },
          },
          solidSections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                materialId: { type: 'string', required: true },
              },
            },
          },
          cableSections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                materialId: { type: 'string', required: true },
                area: {
                  type: 'number',
                  required: true,
                  description: '截面面积 A（m²，正数；索只用 EA 与 ε0）',
                },
              },
            },
          },
          patterns: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'number', required: true },
                name: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                selfWeightMultiplier: { type: 'number' },
                loads: { type: 'array', required: true, items: { type: 'object', properties: {} } },
              },
            },
          },
          cases: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                type: { type: 'string', required: true },
                loads: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      pattern: { type: 'string', required: true },
                      factor: { type: 'number' },
                    },
                  },
                },
                continuesFrom: { type: 'string' },
              },
            },
          },
          combinations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                category: { type: 'string' },
                factors: { type: 'object', required: true, properties: {} },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const parts: string[] = []
        if (value.materials !== undefined) parts.push(`材料 ${value.materials.length}/${value.counts.materials}`)
        if (value.frameSections !== undefined) parts.push(`框架截面 ${value.frameSections.length}/${value.counts.frameSections}`)
        if (value.surfaceSections !== undefined) parts.push(`面截面 ${value.surfaceSections.length}/${value.counts.surfaceSections}`)
        if (value.solidSections !== undefined) parts.push(`体块截面 ${value.solidSections.length}/${value.counts.solidSections}`)
        if (value.cableSections !== undefined) parts.push(`索截面 ${value.cableSections.length}/${value.counts.cableSections}`)
        if (value.patterns !== undefined) parts.push(`荷载样式 ${value.patterns.length}/${value.counts.loadPatterns}`)
        if (value.cases !== undefined) parts.push(`荷载工况 ${value.cases.length}/${value.counts.loadCases}`)
        if (value.combinations !== undefined) parts.push(`荷载组合 ${value.combinations.length}/${value.counts.loadCombinations}`)
        const detail: string[] = []
        for (const material of value.materials ?? []) {
          detail.push(
            `材料 ${material.id}「${material.name}」${material.kind} E=${material.E}kPa` +
              ` ρ=${material.density}kN/m³`,
          )
        }
        for (const section of value.frameSections ?? []) {
          detail.push(
            `框架截面 ${section.id}「${section.name}」${section.kind}` +
              (section.compositeType === undefined ? '' : `/${section.compositeType}`) +
              `（${section.parts.length} 个 part）`,
          )
        }
        for (const section of value.surfaceSections ?? []) {
          detail.push(
            `面截面 ${section.id}「${section.name}」t=${String(section.thickness ?? '?')}` +
              (section.materialId === undefined ? '' : ` 材料=${section.materialId}`),
          )
        }
        for (const section of value.solidSections ?? []) {
          detail.push(`体块截面 ${section.id}「${section.name}」材料=${section.materialId}`)
        }
        for (const section of value.cableSections ?? []) {
          detail.push(
            `索截面 ${section.id}「${section.name}」A=${String(section.area)}m² 材料=${section.materialId}`,
          )
        }
        for (const pattern of value.patterns ?? []) {
          detail.push(
            `样式 #${pattern.id}「${pattern.name}」${pattern.kind}（${pattern.loads.length} 条荷载` +
              (pattern.selfWeightMultiplier === undefined ? '' : `，自重×${pattern.selfWeightMultiplier}`) +
              '）',
          )
        }
        for (const loadCase of value.cases ?? []) {
          detail.push(
            `工况「${loadCase.name}」${loadCase.type}` +
              (loadCase.loads === undefined ? '' : `（${loadCase.loads.length} 个样式引用）`),
          )
        }
        for (const combination of value.combinations ?? []) {
          detail.push(
            `组合「${combination.name}」${combination.kind}` +
              (combination.category === undefined ? '' : `/${combination.category}`) +
              `（${Object.keys(combination.factors).length} 项）`,
          )
        }
        return [
          {
            type: 'text',
            text:
              (parts.length === 0
                ? '文档里没有任何定义。'
                : `定义清单（${parts.join('，')}）：${detail.length === 0 ? '' : detail.join('；')}`) +
              (detail.length === 0 ? '' : '。'),
          },
        ]
      },
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      const document = analysis.document()
      const limit = args.limit ?? 100
      const offset = args.offset ?? 0
      const wants = (kind: DefinitionKind): boolean => args.kind === undefined || args.kind === kind
      const page = <T>(list: readonly T[]): readonly T[] => list.slice(offset, offset + limit)
      const counts = {
        materials: document.materials.length,
        frameSections: document.frameSections.length,
        surfaceSections: document.surfaceSections.length,
        solidSections: document.solidSections.length,
        cableSections: document.cableSections.length,
        loadPatterns: document.patterns.length,
        loadCases: document.loadCases.length,
        loadCombinations: document.loadCombinations.length,
      }
      return {
        offset,
        limit,
        counts,
        ...(wants('material')
          ? {
              materials: page(document.materials).map((material) => ({
                id: material.id,
                name: material.name,
                kind: material.kind,
                ...(material.grade === undefined ? {} : { grade: material.grade }),
                E: material.elastic.E,
                nu: material.elastic.nu,
                density: material.elastic.density,
                ...(material.elastic.alpha === undefined ? {} : { alpha: material.elastic.alpha }),
                ...(material.design === undefined ? {} : { design: { ...material.design } }),
              })),
            }
          : {}),
        ...(wants('frame-section')
          ? {
              frameSections: page(document.frameSections).map((section) => ({
                id: section.id,
                name: section.name,
                kind: section.kind,
                ...(section.composite === undefined ? {} : { compositeType: section.composite.type }),
                parts: section.parts.map((part) => ({ ...part })),
              })),
            }
          : {}),
        ...(wants('surface-section')
          ? {
              surfaceSections: page(document.surfaceSections).map((section) => ({
                id: section.id,
                name: section.name,
                thickness: section.thickness,
                ...(section.parts[0] === undefined ? {} : { materialId: section.parts[0].materialId }),
              })),
            }
          : {}),
        ...(wants('solid-section')
          ? {
              solidSections: page(document.solidSections).map((section) => ({
                id: section.id,
                name: section.name,
                materialId: section.materialId,
              })),
            }
          : {}),
        ...(wants('cable-section')
          ? {
              cableSections: page(document.cableSections).map((section) => ({
                id: section.id,
                name: section.name,
                materialId: section.materialId,
                area: section.area,
              })),
            }
          : {}),
        ...(wants('load-pattern')
          ? {
              patterns: page(document.patterns).map((pattern) => ({
                id: pattern.id,
                name: pattern.name,
                kind: pattern.kind,
                ...(pattern.selfWeightMultiplier === undefined
                  ? {}
                  : { selfWeightMultiplier: pattern.selfWeightMultiplier }),
                loads: pattern.loads.map((load) => ({ ...load })),
              })),
            }
          : {}),
        ...(wants('load-case')
          ? {
              cases: page(document.loadCases).map((loadCase) => ({
                name: loadCase.name,
                type: loadCase.type,
                ...(loadCase.loads === undefined
                  ? {}
                  : {
                      loads: loadCase.loads.map((ref) => ({
                        pattern: ref.pattern,
                        ...(ref.factor === undefined ? {} : { factor: ref.factor }),
                      })),
                    }),
                ...(loadCase.continuesFrom === undefined
                  ? {}
                  : { continuesFrom: loadCase.continuesFrom }),
              })),
            }
          : {}),
        ...(wants('load-combination')
          ? {
              combinations: page(document.loadCombinations).map((combination) => ({
                name: combination.name,
                kind: combination.kind,
                ...(combination.category === undefined ? {} : { category: combination.category }),
                ...(combination.responseSpectrumRule === undefined
                  ? {}
                  : { responseSpectrumRule: combination.responseSpectrumRule }),
                factors: { ...combination.factors },
              })),
            }
          : {}),
      }
    },
  })
}

/* ────────────────────────────── Link 属性库（v10） ────────────────────────────── */

/** 一个局部自由度的方向属性（`LinkDirectionalProps`）。 */
const LINK_DIRECTION_PARAM = {
  type: 'object' as const,
  description:
    '一个局部自由度的方向属性：线性分析用 effectiveStiffness / effectiveDamping；' +
    'fixed=true 表示该自由度相对变形固结（不是把刚度设成大数）；非线性类型用非线性参数。',
  properties: {
    fixed: { type: 'boolean' as const, description: 'true = 该自由度相对变形固结（SAP Fixed=Yes）' },
    effectiveStiffness: {
      type: 'number' as const,
      required: true as const,
      description:
        '线性有效刚度：平动 N/m、转动 N·m/rad；非负有限数（该方向出现时必填）',
    },
    effectiveDamping: {
      type: 'number' as const,
      description: '线性有效阻尼：平动 N·s/m、转动 N·m·s/rad；缺省 0',
    },
    nonlinear: {
      type: 'boolean' as const,
      description: 'true = 非线性分析使用非线性本构（线性分析仍用 effective*）',
    },
    stiffness: {
      type: 'number' as const,
      description: '非线性初始 / 弹性刚度 k（平动 N/m、转动 N·m/rad）；缺省取 effectiveStiffness',
    },
    damping: {
      type: 'number' as const,
      description: 'Damper 黏滞系数 C（N·(s/m)^α 或 N·m·(s/rad)^α）；仅 Damper 类',
    },
    dampingExponent: { type: 'number' as const, description: 'Damper 速度指数 α（0 < α ≤ 2，缺省 1）' },
    curve: {
      type: 'array' as const,
      description:
        'multi-linear-elastic / multi-linear-plastic 力-位移曲线点（位移严格升序，至少 1 点）',
      items: {
        type: 'object' as const,
        properties: {
          displacement: { type: 'number' as const, required: true as const, description: '位移（m）或转角（rad）' },
          force: { type: 'number' as const, required: true as const, description: '力（N）或弯矩（N·m）' },
        },
      },
    },
    hysteresis: {
      type: 'string' as const,
      enum: ['kinematic', 'takeda', 'pivot'] as const,
      description: 'multi-linear-plastic 滞回模型',
    },
    opening: {
      type: 'number' as const,
      description: 'Gap / Hook 初始开口（U: m；R: rad），非负',
    },
    yieldStrength: { type: 'number' as const, description: '屈服强度 Fy（N 或 N·m），非负' },
    postYieldStiffnessRatio: { type: 'number' as const, description: '屈服后刚度比 α，非负' },
    yieldExponent: { type: 'number' as const, description: 'Plastic (Wen) 屈服指数 n（正，缺省 1）' },
    stiffnessDegradation: { type: 'number' as const, description: '刚度退化参数（缺省 0）' },
    strengthDegradation: { type: 'number' as const, description: '强度退化参数（缺省 1）' },
    radius: { type: 'number' as const, description: '摩擦摆滑动面半径（正）；仅 friction / tc-friction 类' },
    frictionCoefficientSlow: { type: 'number' as const, description: '慢摩擦系数（非负）' },
    frictionCoefficientFast: { type: 'number' as const, description: '快摩擦系数（非负）' },
    rateParameter: { type: 'number' as const, description: '摩擦系数随速度变化的速率参数' },
    uplift: { type: 'boolean' as const, description: '是否允许上拔（摩擦摆类）' },
    upliftClearance: { type: 'number' as const, description: '上拔间隙' },
    tensionStiffness: { type: 'number' as const, description: '抗拉刚度（T/C 摩擦摆）' },
    tensionYieldStrength: { type: 'number' as const, description: '抗拉屈服强度（T/C 摩擦摆）' },
  },
} as const

/** 6 个局部自由度的方向属性映射。 */
const LINK_DIRECTIONS_PARAM = {
  type: 'object' as const,
  description:
    `按 ${LINK_DOFS.join(' / ')} 索引的方向属性；省略某自由度 = 该自由度没有属性；` +
    '启用类型至少需要 1 个方向（coupled-linear 除外，可用 coupledStiffness）。' +
    '每个方向的单位：平动刚度 N/m、转动刚度 N·m/rad。',
  properties: {
    U1: LINK_DIRECTION_PARAM,
    U2: LINK_DIRECTION_PARAM,
    U3: LINK_DIRECTION_PARAM,
    R1: LINK_DIRECTION_PARAM,
    R2: LINK_DIRECTION_PARAM,
    R3: LINK_DIRECTION_PARAM,
  },
} as const

/** 频变属性（steady-state 用）。 */
const LINK_FREQUENCY_DEPENDENT_PARAM = {
  type: 'object' as const,
  description:
    '频变属性：frequencies（Hz，严格升序）；stiffness / damping 每个频率一个 36 元素 6×6 行主序矩阵（局部系）。',
  properties: {
    frequencies: {
      type: 'array' as const,
      required: true as const,
      items: { type: 'number' as const },
      description: '频率列表（Hz，严格升序）',
    },
    stiffness: {
      type: 'array' as const,
      required: true as const,
      items: { type: 'array' as const, items: { type: 'number' as const } },
      description: '每个频率一个 36 元素 6×6 行主序刚度矩阵',
    },
    damping: {
      type: 'array' as const,
      required: true as const,
      items: { type: 'array' as const, items: { type: 'number' as const } },
      description: '每个频率一个 36 元素 6×6 行主序阻尼矩阵',
    },
  },
} as const

const LINK_PROPERTY_NAME_PARAM = {
  type: 'string' as const,
  description: 'Link 属性名称（非空且文档内唯一）',
}

const LINK_PROPERTY_TYPE_PARAM = {
  type: 'string' as const,
  enum: LINK_PROPERTY_TYPES,
  description: `Link 属性类型：${LINK_PROPERTY_TYPES.join(' / ')}`,
}

/** Link 属性除 name / type 外的可选顶层字段（创建与补丁共用）。 */
const LINK_PROPERTY_OPTIONAL_FIELDS = {
    mass: { type: 'number' as const, description: '平动质量（kg，缺省 0）' },
    weight: { type: 'number' as const, description: '自重（N，缺省 0）' },
    rotInertia: {
      type: 'array' as const,
      items: { type: 'number' as const },
      description: '转动惯量 [rx,ry,rz]（kg·m²，缺省 [0,0,0]）',
    },
    defLength: { type: 'number' as const, description: '剪切变形参考长度 DefLength（m，正）' },
    defArea: { type: 'number' as const, description: '参考面积 DefArea（m²，正）' },
    pDelta: {
      type: 'array' as const,
      items: { type: 'number' as const },
      description: 'P-Delta 参数 [PDM2I,PDM2J,PDM3I,PDM3J]（4 个数）',
    },
    directions: LINK_DIRECTIONS_PARAM,
    coupledStiffness: {
      type: 'array' as const,
      items: { type: 'number' as const },
      description: 'coupled-linear：6×6 对称刚度矩阵（36 个数，行主序，局部系）',
    },
    coupledDamping: {
      type: 'array' as const,
      items: { type: 'number' as const },
      description: 'coupled-linear：6×6 对称阻尼矩阵（36 个数，行主序）',
    },
    frequencyDependent: LINK_FREQUENCY_DEPENDENT_PARAM,
} as const

/** Link 属性定义（`LinkPropertyDef`；id 由服务端生成 / 保持）。 */
const LINK_PROPERTY_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    'Link 属性定义：{"name":"隔震垫","type":"linear","directions":{"U1":{"effectiveStiffness":1e6},…}}。' +
    'name 唯一；type 见枚举；directions 按 U1/U2/U3/R1/R2/R3。' +
    '非线性类型各自读取 curve / opening / yieldStrength / radius 等字段；' +
    'coupled-linear 用 coupledStiffness（36 个数，6×6 对称，行主序）。',
  properties: {
    name: { ...LINK_PROPERTY_NAME_PARAM, required: true as const },
    type: { ...LINK_PROPERTY_TYPE_PARAM, required: true as const },
    ...LINK_PROPERTY_OPTIONAL_FIELDS,
  },
} as const

/** 更新 Link 属性时的顶层字段子集（所有字段均可省略）。 */
const LINK_PROPERTY_PATCH_PARAM = {
  type: 'object' as const,
  description:
    '要修改的顶层字段子集：name / type / mass / directions / coupledStiffness / …；省略 = 保持原值；' +
    'directions 给出时整体替换（请给完整的 6 自由度映射）。',
  properties: {
    name: LINK_PROPERTY_NAME_PARAM,
    type: LINK_PROPERTY_TYPE_PARAM,
    ...LINK_PROPERTY_OPTIONAL_FIELDS,
  },
} as const

/** 更新时可清除的可选顶层字段（name / type 不可清除）。 */
const LINK_PROPERTY_CLEARABLE = [
  'mass',
  'weight',
  'rotInertia',
  'defLength',
  'defArea',
  'pDelta',
  'directions',
  'coupledStiffness',
  'coupledDamping',
  'frequencyDependent',
] as const

const LINK_PROPERTY_CLEAR_PARAM = {
  type: 'array' as const,
  items: { type: 'string' as const, enum: LINK_PROPERTY_CLEARABLE },
  description: '要清除的可选顶层字段（等价于定义里不出现该键）；name / type 不可清除',
} as const

/** Link 属性输出字段。 */
const LINK_PROPERTY_OUTPUT_FIELDS = {
  linkPropertyId: {
    type: 'string' as const,
    required: true as const,
    description: 'Link 属性 id（v10 字符串，如 linkprop-1）',
  },
  name: { type: 'string' as const, description: 'Link 属性名（delete 时取操作前文档）' },
  linkPropertyType: { type: 'string' as const, description: 'Link 属性类型（linear / damper / …）' },
} as const

const LINK_PROPERTY_OUTPUT = {
  type: 'object' as const,
  properties: { ...MUTATION_SUMMARY_FIELDS, ...LINK_PROPERTY_OUTPUT_FIELDS },
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function linkPropertyFailureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function listLinkPropertiesTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.list_link_properties',
    impact: 'read',
    description:
      '列出文档里的 **Link 属性库**（v10 / ADR-0100）：id / name / type / directions / 质量 / 耦合矩阵等。' +
      '写 Link 或改 Link 属性前先用它确认真实 id 与当前定义；只读，可安全重试。' +
      'Link 构件的 linkPropertyId 引用这里的 id（不是名字）。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          count: { type: 'number', required: true },
          linkProperties: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                type: { type: 'string', required: true },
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
              ? '文档里还没有 Link 属性（linkProperties 为空）。'
              : `Link 属性 ${String(value.count)} 条：` +
                (value.linkProperties as readonly { id: string; name: string; type: string }[])
                  .map((property) => `${property.id}「${property.name}」${property.type}`)
                  .join('、'),
        },
      ],
    },
    execute() {
      const analysis = requireAnalysis(deps)
      let properties: readonly LinkPropertyDef[]
      try {
        properties = linkPropertiesSnapshot(analysis)
      } catch (error) {
        throw new ToolDomainError(
          `还没有打开项目文档：${linkPropertyFailureText(error)}。请先打开一个工作区。`,
        )
      }
      return {
        count: properties.length,
        linkProperties: properties.map((property) => ({ ...property })),
      }
    },
  })
}

function addLinkPropertyTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_link_property',
    impact: 'reversible',
    description:
      '新建一条 **Link 属性**（v10：Link 的刚度 / 阻尼 / 非线性本构定义）。' +
      'id 由服务端生成（linkprop-<N>），name 必须唯一；定义用 v10 校验器检查。' +
      '新建后还要用 struct.add_link / struct.update_link 的 linkPropertyId 引用它。' +
      '成功恰好记 1 步历史。',
    parameters: {
      linkProperty: LINK_PROPERTY_PARAM,
    },
    output: {
      schema: LINK_PROPERTY_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已新建 Link 属性「${String(value.name ?? '')}」（id ${String(value.linkPropertyId)}，` +
            `${String(value.linkPropertyType ?? '?')}）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const raw = args.linkProperty as unknown as Record<string, unknown>
      const payload = { action: 'create' as const, linkProperty: raw }
      const { value, recorded, session } = runEdit(
        deps,
        `新建 Link 属性「${String(raw['name'] ?? '')}」`,
        (analysis) => linkPropertyRequest(analysis, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('Link 属性新建被拒绝。')
      const analysis = requireAnalysis(deps)
      return {
        linkPropertyId: value.id,
        name: value.linkProperty.name,
        linkPropertyType: value.linkProperty.type,
        action: 'create' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: resultStaleOf(analysis),
        fields: Object.keys(raw),
        note: mutationNote(
          session,
          `已新建 Link 属性「${value.linkProperty.name}」（id ${value.id}，${value.linkProperty.type}）`,
          recorded,
          resultStaleOf(analysis),
        ),
      }
    },
  })
}

function updateLinkPropertyTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_link_property',
    impact: 'reversible',
    description:
      '**补丁式**修改一条 Link 属性：linkProperty 里只给要改的顶层字段（省略的键保持原值）；' +
      'directions 若给出会整体替换（请给完整的 6 自由度映射）。要清除可选顶层字段用 clear' +
      `（${LINK_PROPERTY_CLEARABLE.join(' / ')}）。合并后的整条定义会重新校验；id 保持不变。` +
      '成功恰好记 1 步历史；引用它的 Link 结果会失效。',
    parameters: {
      id: {
        type: 'string' as const,
        required: true as const,
        description: 'Link 属性 id（linkprop-N；先用 struct.list_link_properties 查）',
      },
      linkProperty: LINK_PROPERTY_PATCH_PARAM,
      clear: LINK_PROPERTY_CLEAR_PARAM,
    },
    output: {
      schema: LINK_PROPERTY_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已修改 Link 属性「${String(value.name ?? '')}」（id ${String(value.linkPropertyId)}，` +
            `${String(value.linkPropertyType ?? '?')}）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const patch = isPlainRecord(args.linkProperty) ? args.linkProperty : {}
      const clear = Array.isArray(args.clear) ? args.clear : []
      if (Object.keys(patch).length === 0 && clear.length === 0) {
        throw new ToolDomainError(
          '至少给 linkProperty（要改的字段）或 clear（要清除的字段）之一。',
        )
      }
      for (const field of clear) {
        if (Object.hasOwn(patch, field)) {
          throw new ToolDomainError(
            `clear 里的 ${field} 与 linkProperty 里的同名字段冲突：要么给新值，要么清除。`,
          )
        }
      }
      const payloadId = args.id
      const { value, recorded, session } = runEdit(
        deps,
        `修改 Link 属性 #${payloadId}`,
        (analysis) => {
          const existing = (analysis.document().linkProperties ?? []).find(
            (property) => property.id === payloadId,
          )
          if (existing === undefined) {
            throw new ToolDomainError(
              `Link 属性 id ${payloadId} 不在当前文档中（可能已被删除）。` +
                '请先用 struct.list_link_properties 查真实 id。',
            )
          }
          const merged: Record<string, unknown> = { ...existing }
          for (const [key, fieldValue] of Object.entries(patch)) {
            if (fieldValue !== undefined) merged[key] = fieldValue
          }
          for (const field of clear) delete merged[field]
          return linkPropertyRequest(analysis, {
            action: 'update',
            id: payloadId,
            linkProperty: merged,
          })
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('Link 属性更新被拒绝。')
      const analysis = requireAnalysis(deps)
      const fields = [
        ...Object.keys(patch),
        ...clear.filter((field) => !Object.hasOwn(patch, field)),
      ]
      return {
        linkPropertyId: value.id,
        name: value.linkProperty.name,
        linkPropertyType: value.linkProperty.type,
        action: 'update' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: resultStaleOf(analysis),
        fields,
        note: mutationNote(
          session,
          `已更新 Link 属性「${value.linkProperty.name}」（id ${value.id}` +
            `${fields.length === 0 ? '' : `，字段：${fields.join('、')}`}）`,
          recorded,
          resultStaleOf(analysis),
        ),
      }
    },
  })
}

function deleteLinkPropertyTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_link_property',
    impact: 'reversible',
    description:
      '删除一条 **Link 属性**。仍被 Link 构件 linkPropertyId 引用时**拒绝删除**并列出引用构件（不级联）；' +
      '请先把这些构件改到别的属性 / stiffness 简写，再删除。成功恰好记 1 步历史。',
    parameters: {
      id: {
        type: 'string' as const,
        required: true as const,
        description: 'Link 属性 id（linkprop-N；先用 struct.list_link_properties 查）',
      },
    },
    output: {
      schema: LINK_PROPERTY_OUTPUT,
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已删除 Link 属性「${String(value.name ?? '')}」（id ${String(value.linkPropertyId)}）；` +
            `${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'delete' as const, id: args.id }
      const { value, recorded, session } = runEdit(
        deps,
        `删除 Link 属性 #${args.id}`,
        (analysis) => linkPropertyRequest(analysis, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('Link 属性删除被拒绝。')
      const analysis = requireAnalysis(deps)
      return {
        linkPropertyId: value.id,
        name: value.linkProperty.name,
        linkPropertyType: value.linkProperty.type,
        action: 'delete' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: resultStaleOf(analysis),
        fields: ['linkProperty'],
        note: mutationNote(
          session,
          `已删除 Link 属性「${value.linkProperty.name}」（id ${value.id}）`,
          recorded,
          resultStaleOf(analysis),
        ),
      }
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装定义层工具表。
 *
 * 顺序稳定：先只读清单，再按材料 → 截面 → 样式 → 工况 → 组合排列，
 * 每类内部"增 / 改 / 删"固定。工具定义的顺序变化会让模型侧 KV 缓存从第一个
 * 变化的 schema token 起失效（ADR-0016 §七），所以这里不做字母排序。
 */
export function structDefinitionTools(
  deps: StructDefinitionToolDeps,
): readonly ToolDescriptor[] {
  return [
    listDefinitionsTool(deps),
    addMaterialTool(deps),
    updateMaterialTool(deps),
    deleteMaterialTool(deps),
    addSectionTool(deps),
    updateSectionTool(deps),
    deleteSectionTool(deps),
    addLoadPatternTool(deps),
    updateLoadPatternTool(deps),
    deleteLoadPatternTool(deps),
    addLoadCaseTool(deps),
    updateLoadCaseTool(deps),
    deleteLoadCaseTool(deps),
    addCombinationTool(deps),
    updateCombinationTool(deps),
    deleteCombinationTool(deps),
    generateCombinationsTool(deps),
    ...structResponseSpectrumTools(deps),
    listLinkPropertiesTool(deps),
    addLinkPropertyTool(deps),
    updateLinkPropertyTool(deps),
    deleteLinkPropertyTool(deps),
  ]
}

/** 工具名清单（宿主登记与验收脚本对账用；顺序与 {@link structDefinitionTools} 相同）。 */
export const STRUCT_DEFINITION_TOOL_NAMES = [
  'struct.list_definitions',
  'struct.add_material',
  'struct.update_material',
  'struct.delete_material',
  'struct.add_section',
  'struct.update_section',
  'struct.delete_section',
  'struct.add_load_pattern',
  'struct.update_load_pattern',
  'struct.delete_load_pattern',
  'struct.add_load_case',
  'struct.update_load_case',
  'struct.delete_load_case',
  'struct.add_combination',
  'struct.update_combination',
  'struct.delete_combination',
  'struct.generate_combinations',
  'struct.list_response_spectra',
  'struct.add_response_spectrum',
  'struct.update_response_spectrum',
  'struct.delete_response_spectrum',
  'struct.list_link_properties',
  'struct.add_link_property',
  'struct.update_link_property',
  'struct.delete_link_property',
] as const
