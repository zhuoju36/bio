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
import type { ParamShape, ToolDescriptor, ValueSpec } from '@building-in-one/bio-sdk'
import {
  CASE_TYPES,
  COMBINATION_CATEGORIES,
  COMBINATION_KINDS,
  LOAD_CASE_KINDS,
  MATERIAL_KINDS,
  SECTION_SHAPE_KINDS,
  createBuiltinSectionShapeRegistry,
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
  'load-pattern',
  'load-case',
  'load-combination',
] as const

export type DefinitionKind = (typeof DEFINITION_KINDS)[number]

/** 截面类别（与 ADR-0045 的两类截面一致）。 */
const SECTION_CATEGORIES = ['frame', 'surface'] as const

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
function entityLabel(kind: string, name: string | undefined, id: number): string {
  return name === undefined ? `${kind} #${id}` : `${kind}「${name}」（#${id}）`
}

/* ─────────────────────── 截面参数 / 截面输出 schema ─────────────────────── */

/** 内置形状注册表：参数键与单位来自派生的同一份定义（不手抄）。 */
const SHAPE_REGISTRY = createBuiltinSectionShapeRegistry()

/**
 * 单材料形状的**参数键并集**。
 *
 * 同一个参数键在不同形状里含义不同（`b` 在矩形是宽、在 H 型钢是翼缘宽），
 * 所以说明按"键 → 各形状解释"聚合，而不是取第一条——取条一会让用 H 型钢的
 * 模型把 `b` 当成腹板宽。参数键本身来自注册表，形状增删时这里自动跟随。
 */
function sectionParamProperties(): ParamShape {
  const labels = new Map<string, { unit: string; meanings: string[] }>()
  for (const spec of SHAPE_REGISTRY.list()) {
    if (!(SECTION_SHAPE_KINDS as readonly string[]).includes(spec.kind)) continue
    for (const [key, meta] of Object.entries(spec.params)) {
      const entry = labels.get(key) ?? { unit: meta.unit, meanings: [] }
      const meaning = `${spec.label}：${meta.description}`
      if (!entry.meanings.includes(meaning)) entry.meanings.push(meaning)
      labels.set(key, entry)
    }
  }
  const properties: Record<string, ValueSpec> = {}
  for (const [key, entry] of labels) {
    properties[key] = {
      type: 'number',
      description: `形状参数「${key}」（单位 ${entry.unit}，必须为正）。${entry.meanings.join('；')}`,
    }
  }
  // 面截面参数：与框架截面共用一个 params 对象，靠 category 区分。
  properties['thickness'] = {
    type: 'number',
    description:
      '面截面厚度（m，必须为正）：仅 category=surface 时使用，且 params 里只能有它。' +
      '壳按 E·t 算膜刚度、E·t³/(12(1−ν²)) 算弯曲刚度。',
  }
  return properties as ParamShape
}

const SECTION_PARAM_PROPERTIES = sectionParamProperties()

/** 截面输出字段（三类操作共用）。 */
const SECTION_OUTPUT_FIELDS = {
  sectionId: { type: 'number' as const, required: true as const, description: '截面 id' },
  category: {
    type: 'string' as const,
    required: true as const,
    enum: SECTION_CATEGORIES,
    description: '截面类别：frame（框架截面）/ surface（面截面）',
  },
  name: { type: 'string' as const, description: '截面名（delete 时取操作前文档，读不到则省略）' },
} as const

/** 材料输出字段。 */
const MATERIAL_OUTPUT_FIELDS = {
  materialId: { type: 'number' as const, required: true as const, description: '材料 id' },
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

/* ────────────────────────────── 材料 ────────────────────────────── */

function addMaterialTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_material',
    impact: 'reversible',
    description:
      '新建一条**材料定义**（文档层 SI：E / fy / hardening 单位 Pa，density kg/m³，alphaT 1/K）。' +
      '名称必须唯一（重名会让构件引用无法区分）。成功返回 materialId，恰好记 1 步历史。' +
      '新建材料本身不改变任何构件；要让构件用它，再用 struct.update_member 改 materialId。' +
      '截面用 struct.add_section，荷载样式用 struct.add_load_pattern。',
    parameters: {
      name: { type: 'string', required: true, description: '材料名（非空且文档内唯一），如 C30 / Q355' },
      kind: {
        type: 'string',
        required: true,
        enum: MATERIAL_KINDS,
        description: '材料种类：concrete（混凝土）/ steel（钢）/ composite（组合）',
      },
      E: {
        type: 'number',
        required: true,
        description: '弹性模量 E（Pa，必须为正），例如 C30 约 3.0e10',
      },
      nu: {
        type: 'number',
        description: '泊松比 ν（无量纲，必须在 (0, 0.5) 之间）；省略 = 不写该字段（派生按 0）',
      },
      density: {
        type: 'number',
        description: '质量密度 ρ（kg/m³，必须为正）；有自重系数 ≠ 0 的样式被引用时必填',
      },
      alphaT: {
        type: 'number',
        description: '线膨胀系数 αT（1/K，必须为正）；温度荷载要用时给出，如 1.0e-5',
      },
      fy: {
        type: 'number',
        description: 'J2 初始屈服应力 fy（Pa，必须为正）；只被实体材料非线性（hex8-j2）读取',
      },
      hardening: {
        type: 'number',
        minimum: 0,
        description: 'J2 等向硬化模量 H（Pa，≥ 0）；省略 = 理想塑性（0）',
      },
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
      const material = {
        name: args.name,
        kind: args.kind,
        E: args.E,
        ...(args.nu === undefined ? {} : { nu: args.nu }),
        ...(args.density === undefined ? {} : { density: args.density }),
        ...(args.alphaT === undefined ? {} : { alphaT: args.alphaT }),
        ...(args.fy === undefined ? {} : { fy: args.fy }),
        ...(args.hardening === undefined ? {} : { hardening: args.hardening }),
      }
      const payload = { action: 'create', material }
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
        fields: Object.keys(material),
        note: mutationNote(session, `已新建材料「${args.name}」（id ${value.id}）`, recorded, resultStaleOf(analysis)),
      }
    },
  })
}

/** `struct.update_material` 的可清空字段。 */
const MATERIAL_CLEARABLE = ['nu', 'density', 'alphaT', 'fy', 'hardening'] as const

function updateMaterialTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_material',
    impact: 'reversible',
    description:
      '修改一条**材料定义**（补丁语义：只给要改的字段，缺键保持原值；可选物理量用 clear 清空）。' +
      '先读当前材料、合并补丁，再走与 POST /api/struct/definitions/material 相同的校验；' +
      '名称唯一、物理量范围、引用完整性都会被检查。成功恰好记 1 步历史。' +
      '改 E / density 会让引用该材料的构件结果失效，改完需重新 struct.run。',
    parameters: {
      id: { type: 'number', integer: true, required: true, description: '材料 id' },
      name: { type: 'string', description: '新名称（非空且与其它材料不重名）；省略保持原值' },
      kind: { type: 'string', enum: MATERIAL_KINDS, description: '材料种类；省略保持原值' },
      E: { type: 'number', description: '弹性模量 E（Pa，为正）；省略保持原值' },
      nu: { type: 'number', description: '泊松比 ν（0 < ν < 0.5）；省略保持原值' },
      density: { type: 'number', description: '质量密度 ρ（kg/m³，为正）；省略保持原值' },
      alphaT: { type: 'number', description: '线膨胀系数 αT（1/K，为正）；省略保持原值' },
      fy: { type: 'number', description: 'J2 初始屈服应力 fy（Pa，为正）；省略保持原值' },
      hardening: { type: 'number', minimum: 0, description: 'J2 等向硬化模量 H（Pa，≥0）；省略保持原值' },
      clear: {
        type: 'array',
        items: { type: 'string', enum: MATERIAL_CLEARABLE },
        description:
          '要**清空**的可选物理量字段名（nu / density / alphaT / fy / hardening）；' +
          '与同名参数同时给出时 clear 优先。必填字段（E / kind / name）不可清空。',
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
          const existing = analysis
            .document()
            .materials.find((candidate) => candidate.id === args.id)
          // 找不到定义时把"只带 id"的请求交给端点：它先判存在性，返回
          // material-not-found（比在工具层另写一条错误更不容易漂移）。
          if (existing === undefined) {
            return materialDefinitionRequest(analysis, payload)
          }
          const merged: Record<string, unknown> = {
            name: existing.name,
            kind: existing.kind,
            E: existing.E,
            ...(existing.nu === undefined ? {} : { nu: existing.nu }),
            ...(existing.density === undefined ? {} : { density: existing.density }),
            ...(existing.alphaT === undefined ? {} : { alphaT: existing.alphaT }),
            ...(existing.fy === undefined ? {} : { fy: existing.fy }),
            ...(existing.hardening === undefined ? {} : { hardening: existing.hardening }),
          }
          for (const key of ['name', 'kind', 'E', 'nu', 'density', 'alphaT', 'fy', 'hardening'] as const) {
            const next = args[key]
            if (next !== undefined) merged[key] = next
          }
          for (const key of args.clear ?? []) delete merged[key]
          return materialDefinitionRequest(analysis, {
            action: 'update',
            id: args.id,
            material: merged,
          })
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
          `已更新材料 #${args.id}${fields.length === 0 ? '（没有字段）' : `（${fields.join('、')}）`}`,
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
      '删除一条**材料定义**。仍被构件引用时**拒绝删除**并列出引用数与构件（不级联清空引用）——' +
      '先 struct.update_member 把这些构件的 materialId 改到别的材料，或明确告诉用户后果。' +
      '成功恰好记 1 步历史，可撤销。',
    parameters: {
      id: { type: 'number', integer: true, required: true, description: '材料 id' },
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
        note: mutationNote(session, `已删除材料 #${args.id}`, recorded, stale),
      }
    },
  })
}

/* ────────────────────────────── 截面 ────────────────────────────── */

const SECTION_KIND_DESCRIPTION =
  `截面类别：frame（框架截面，需要 shape + params）/ surface（面截面，params 只有 thickness）。` +
  `框架截面可用形状：${SECTION_SHAPE_KINDS.join(' / ')}。`

function addSectionTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_section',
    impact: 'reversible',
    description:
      '新建一条**截面定义**（框架截面 = shape + 形状参数；面截面 = params.thickness）。' +
      '尺寸单位一律米；名称在同类别内必须唯一。参数键与单位见 schema 说明，具体形状的必填项由派生层' +
      '按同一份形状表校验。成功返回 sectionId，恰好记 1 步历史。' +
      '新建不改变构件；要让构件用它，再用 struct.update_member 改 sectionId。',
    parameters: {
      category: {
        type: 'string',
        required: true,
        enum: SECTION_CATEGORIES,
        description: SECTION_KIND_DESCRIPTION,
      },
      name: {
        type: 'string',
        required: true,
        description: '截面名（非空，同类别内唯一），如「300×600」「板 120」',
      },
      shape: {
        type: 'string',
        enum: SECTION_SHAPE_KINDS,
        description:
          '框架截面形状（category=frame 必填；面截面不接受）。参数键由形状决定：' +
          'rect: b/h，circle: d，ring: d/t，h: h/b/tw/tf，box: b/h/t，tee: bf/tf/h/tw，' +
          'channel: h/b/tw/tf，angle: a/b/t，zed: h/b/tw/tf。',
      },
      params: {
        type: 'object',
        required: true,
        properties: SECTION_PARAM_PROPERTIES,
        description:
          '形状参数（键的物理含义随 shape 变化，单位 m，必须为正）；' +
          '不同形状的必填项见各键说明。给面截面时只能有 { "thickness": 0.15 }。' +
          '这里必须是**完整参数表**；派生按形状公式算 A/Iu/Iv/J。',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...SECTION_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已新建${entityLabel(value.category === 'frame' ? '框架截面' : '面截面', value.name, value.sectionId)}` +
            `（字段：${value.fields.join('、') || '无'}；${value.note}）`,
        },
      ],
    },
    execute(args) {
      if (args.category === 'frame' && args.shape === undefined) {
        throw new ToolDomainError(
          '新建框架截面必须给 shape（rect / circle / ring / h / box / tee / channel / angle / zed），' +
            '否则派生拿不到形状公式。',
        )
      }
      if (args.category === 'surface' && args.shape !== undefined) {
        throw new ToolDomainError(
          `面截面不接受 shape（收到 ${args.shape}）：面截面只有 params.thickness，` +
            '需要按形状尺寸算刚度请用 category=frame。',
        )
      }
      const section = {
        name: args.name,
        ...(args.shape === undefined ? {} : { shape: args.shape }),
        params: args.params,
      }
      const payload = { action: 'create', section }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation(
            args.category === 'frame'
              ? '/api/struct/definitions/frame-section'
              : '/api/struct/definitions/surface-section',
            payload,
            previous,
          ),
        (analysis) => sectionDefinitionRequest(analysis, args.category, payload),
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('截面新建被拒绝。')
      const analysis = requireAnalysis(deps)
      const stale = resultStaleOf(analysis)
      return {
        sectionId: value.id,
        category: args.category,
        name: args.name,
        action: 'create' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields: Object.keys(section),
        note: mutationNote(
          session,
          `已新建${args.category === 'frame' ? '框架截面' : '面截面'}「${args.name}」（id ${value.id}）`,
          recorded,
          stale,
        ),
      }
    },
  })
}

function updateSectionTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_section',
    impact: 'reversible',
    description:
      '修改一条**截面定义**（补丁语义：只给要改的字段，缺键保持原值）。' +
      '给 params 时是**完整参数表**而不是逐键合并——形状参数与旧键混用会产生未知键，' +
      '端点会显式拒绝。改截面会让引用构件的刚度与结果失效。成功恰好记 1 步历史。' +
      '编辑不能跨类：面截面与框架截面是两条定义，类别由 category 指定。',
    parameters: {
      id: { type: 'number', integer: true, required: true, description: '截面 id' },
      category: {
        type: 'string',
        required: true,
        enum: SECTION_CATEGORIES,
        description: '该 id 属于哪一类截面（frame / surface）；找错类会返回 section-not-found',
      },
      name: { type: 'string', description: '新名称（非空、同类别内唯一）；省略保持原值' },
      shape: {
        type: 'string',
        enum: SECTION_SHAPE_KINDS,
        description: '新形状（仅框架截面）；省略保持原形状。换形状时必须同时给完整 params。',
      },
      params: {
        type: 'object',
        properties: SECTION_PARAM_PROPERTIES,
        description:
          '完整形状参数表（单位 m，必须为正）；省略保持原参数。' +
          '面截面只能给 { "thickness": ... }。',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...SECTION_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已更新${entityLabel(value.category === 'frame' ? '框架截面' : '面截面', value.name, value.sectionId)}` +
            `（字段：${value.fields.join('、') || '无'}；${value.note}）`,
        },
      ],
    },
    execute(args) {
      if (args.category === 'surface' && args.shape !== undefined) {
        throw new ToolDomainError(
          `面截面不接受 shape（收到 ${args.shape}）：面截面只有 params.thickness。`,
        )
      }
      const payload = { action: 'update' as const, id: args.id }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation(
            args.category === 'frame'
              ? '/api/struct/definitions/frame-section'
              : '/api/struct/definitions/surface-section',
            payload,
            previous,
          ),
        (analysis) => {
          const document = analysis.document()
          const sections =
            args.category === 'frame' ? document.frameSections : document.surfaceSections
          const existing = sections.find((candidate) => candidate.id === args.id)
          if (existing === undefined) {
            return sectionDefinitionRequest(analysis, args.category, payload)
          }
          const section: Record<string, unknown> = { name: args.name ?? existing.name }
          if (args.category === 'frame') {
            const existingShape =
              'shape' in existing && typeof existing.shape === 'string' ? existing.shape : undefined
            if (existingShape === undefined) {
              throw new ToolDomainError(
                `截面 #${args.id} 缺少 shape，但不是面截面：文档可能已损坏，请先在界面里修复。`,
              )
            }
            section.shape = args.shape ?? existingShape
          } else if (args.shape !== undefined) {
            section.shape = args.shape
          }
          section.params = args.params ?? existing.params
          return sectionDefinitionRequest(analysis, args.category, {
            action: 'update',
            id: args.id,
            section,
          })
        },
        failureText,
      )
      if (!value.ok) throw new ToolDomainError('截面更新被拒绝。')
      const analysis = requireAnalysis(deps)
      const document = analysis.document()
      const sections =
        args.category === 'frame' ? document.frameSections : document.surfaceSections
      const name = sections.find((item) => item.id === args.id)?.name
      const fields = Object.keys(args).filter((key) => key !== 'id' && key !== 'category')
      const stale = resultStaleOf(analysis)
      return {
        sectionId: args.id,
        category: args.category,
        ...(name === undefined ? {} : { name }),
        action: 'update' as const,
        recorded,
        canUndo: session.historyState().canUndo,
        resultStale: stale,
        fields,
        note: mutationNote(
          session,
          `已更新截面 #${args.id}${fields.length === 0 ? '（没有字段）' : `（${fields.join('、')}）`}`,
          recorded,
          stale,
        ),
      }
    },
  })
}

function deleteSectionTool(deps: StructDefinitionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_section',
    impact: 'reversible',
    description:
      '删除一条**截面定义**。仍被**同类构件**引用时拒绝删除并列出引用数（框架截面只看框架构件、' +
      '面截面只看面构件），不级联清空引用。成功恰好记 1 步历史，可撤销。' +
      '删除后引用它的构件会失去截面，所以务必先改引用。',
    parameters: {
      id: { type: 'number', integer: true, required: true, description: '截面 id' },
      category: {
        type: 'string',
        required: true,
        enum: SECTION_CATEGORIES,
        description: '该 id 属于哪一类截面（frame / surface）；找错类会返回 section-not-found',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...MUTATION_SUMMARY_FIELDS, ...SECTION_OUTPUT_FIELDS } },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已删除${entityLabel(value.category === 'frame' ? '框架截面' : '面截面', value.name, value.sectionId)}` +
            `；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload = { action: 'delete' as const, id: args.id }
      let name: string | undefined
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation(
            args.category === 'frame'
              ? '/api/struct/definitions/frame-section'
              : '/api/struct/definitions/surface-section',
            payload,
            previous,
          ),
        (analysis) => {
          const document = analysis.document()
          const sections =
            args.category === 'frame' ? document.frameSections : document.surfaceSections
          name = sections.find((item) => item.id === args.id)?.name
          return sectionDefinitionRequest(analysis, args.category, payload)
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
        note: mutationNote(
          session,
          `已删除${args.category === 'frame' ? '框架截面' : '面截面'} #${args.id}`,
          recorded,
          stale,
        ),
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
          '线荷载字段示例：{ "kind":"line","member":1,"direction":"local-z","q":-10000 }（N/m）；' +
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
          '例如 linear-static 写 { "type":"linear-static" }；模态写 { "type":"modal","count":6 }。' +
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
          key !== 'combinationName' && key !== 'name' && key !== 'clearCategory',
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
      '列出文档里的**定义**：材料（含 E / ν / 密度）、框架截面（形状 + 参数）、面截面（厚度）、' +
      '荷载样式（含荷载条目）、荷载工况（类型 + 引用样式）、荷载组合（种类 + 系数）。' +
      '分页：limit（每个种类 1–500，缺省 100）+ offset；kind 可只取一类。' +
      '写任何定义前先用它确认真实 id / 名字；只读，可安全重试。',
    parameters: {
      kind: {
        type: 'string',
        enum: DEFINITION_KINDS,
        description: '只列这一类定义；省略 = 六类都列',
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
                id: { type: 'number', required: true },
                name: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                E: { type: 'number', required: true },
                nu: { type: 'number' },
                density: { type: 'number' },
                alphaT: { type: 'number' },
                fy: { type: 'number' },
                hardening: { type: 'number' },
              },
            },
          },
          frameSections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'number', required: true },
                name: { type: 'string', required: true },
                shape: { type: 'string', required: true },
                params: {
                  type: 'object',
                  required: true,
                  properties: SECTION_PARAM_PROPERTIES,
                },
              },
            },
          },
          surfaceSections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'number', required: true },
                name: { type: 'string', required: true },
                thickness: { type: 'number' },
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
                loads: {
                  type: 'array',
                  required: true,
                  items: { type: 'object', properties: {} },
                },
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
        if (value.materials !== undefined) {
          parts.push(`材料 ${value.materials.length}/${value.counts.materials}`)
        }
        if (value.frameSections !== undefined) {
          parts.push(`框架截面 ${value.frameSections.length}/${value.counts.frameSections}`)
        }
        if (value.surfaceSections !== undefined) {
          parts.push(`面截面 ${value.surfaceSections.length}/${value.counts.surfaceSections}`)
        }
        if (value.patterns !== undefined) {
          parts.push(`荷载样式 ${value.patterns.length}/${value.counts.loadPatterns}`)
        }
        if (value.cases !== undefined) {
          parts.push(`荷载工况 ${value.cases.length}/${value.counts.loadCases}`)
        }
        if (value.combinations !== undefined) {
          parts.push(`荷载组合 ${value.combinations.length}/${value.counts.loadCombinations}`)
        }
        const detail: string[] = []
        for (const material of value.materials ?? []) {
          detail.push(
            `材料 #${material.id}「${material.name}」${material.kind} E=${material.E}Pa` +
              (material.density === undefined ? '' : ` ρ=${material.density}kg/m³`),
          )
        }
        for (const section of value.frameSections ?? []) {
          detail.push(
            `框架截面 #${section.id}「${section.name}」${section.shape} ` +
              Object.entries(section.params)
                .map(([key, number]) => `${key}=${String(number)}`)
                .join(' '),
          )
        }
        for (const section of value.surfaceSections ?? []) {
          detail.push(
            `面截面 #${section.id}「${section.name}」t=${String(section.thickness ?? '?')}`,
          )
        }
        for (const pattern of value.patterns ?? []) {
          detail.push(
            `样式 #${pattern.id}「${pattern.name}」${pattern.kind}（${pattern.loads.length} 条荷载` +
              (pattern.selfWeightMultiplier === undefined
                ? ''
                : `，自重×${pattern.selfWeightMultiplier}`) +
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
      const wants = (kind: DefinitionKind): boolean =>
        args.kind === undefined || args.kind === kind
      const page = <T>(list: readonly T[]): readonly T[] =>
        list.slice(offset, offset + limit)
      const counts = {
        materials: document.materials.length,
        frameSections: document.frameSections.length,
        surfaceSections: document.surfaceSections.length,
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
                E: material.E,
                ...(material.nu === undefined ? {} : { nu: material.nu }),
                ...(material.density === undefined ? {} : { density: material.density }),
                ...(material.alphaT === undefined ? {} : { alphaT: material.alphaT }),
                ...(material.fy === undefined ? {} : { fy: material.fy }),
                ...(material.hardening === undefined ? {} : { hardening: material.hardening }),
              })),
            }
          : {}),
        ...(wants('frame-section')
          ? {
              frameSections: page(document.frameSections).map((section) => ({
                id: section.id,
                name: section.name,
                shape: section.shape,
                params: { ...section.params },
              })),
            }
          : {}),
        ...(wants('surface-section')
          ? {
              surfaceSections: page(document.surfaceSections).map((section) => ({
                id: section.id,
                name: section.name,
                ...(typeof section.params['thickness'] === 'number'
                  ? { thickness: section.params['thickness'] }
                  : {}),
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
                factors: { ...combination.factors },
              })),
            }
          : {}),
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
    ...structResponseSpectrumTools(deps),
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
  'struct.list_response_spectra',
  'struct.add_response_spectrum',
  'struct.update_response_spectrum',
  'struct.delete_response_spectrum',
] as const
