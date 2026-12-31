/**
 * 材料 / 截面**定义**的编辑端点：与 HTTP 无关的纯函数。
 *
 * 界面现在能改"构件引用哪个定义"，但改不了定义本身（材料的 `E`、截面的
 * `b×h`）。本文件把那份能力做成三个可测试的函数，HTTP 层只负责解析请求体、
 * 把 `{ ok:false, error }` 翻成 400（见 `server.ts`）：
 *
 * ```
 * GET  /api/struct/definitions                  → definitionsSnapshot()
 * POST /api/struct/definitions/material         → materialDefinitionRequest()
 * POST /api/struct/definitions/frame-section    → sectionDefinitionRequest(…, 'frame')
 * POST /api/struct/definitions/surface-section  → sectionDefinitionRequest(…, 'surface')
 * POST /api/struct/definitions/solid-section    → sectionDefinitionRequest(…, 'solid')
 * ```
 *
 * ## 为什么全部走 `edit()`
 *
 * 定义也是文档的一部分：改完要能 Ctrl+Z 撤销、要触发 `struct/document-changed`
 * （画布与面板据此重建），还要与求解互斥。服务面的 `edit()` 是唯一同时满足
 * 这三条的入口（ADR-0017 §一：编辑不自动重算）。这里**不**直接拿 store 写文档，
 * 否则撤销栈与失效通知都会绕过。
 *
 * ## 校验在 `edit()` 之前
 *
 * `edit()` 的回调里抛错时，前面的写入已经进了命令栈——"改了一半再报错"会让
 * 撤销的粒度与用户的预期对不上。所以字段级校验（缺名、`E ≤ 0`、`b ≤ 0`、
 * 重名）全部在调用 `edit()` 之前完成，错误消息指出**具体字段**。
 *
 * ## 删除保护
 *
 * 仍被构件引用的定义**拒绝删除**并带上引用数（"材料 C30 被 18 根构件引用"）。
 * 级联清空引用会让二十根梁悄悄变成"没有材料"，下一次派生才炸，报告里还看不出
 * 是谁删的。store 自己也有同一道守卫，这里先查是为了给出带引用数、指向具体
 * 定义名的消息（store 的消息列的是构件清单，量级大时不适合直接当界面提示）。
 *
 * ## 名称唯一性
 *
 * store 不校验重名（两个" C30 "是合法的不同实体），但界面上按名字选材料时
 * 重名等于无法区分。端点是所有写路径的公共入口，所以唯一性在这里兜住；
 * 客户端对话框也做同一份校验（即时反馈），两处措辞一致。
 */

import {
  CONVENTIONS,
  FORMAT_VERSION,
  STRUCT_MATERIAL_KINDS,
  inspectTimeFunctionWaveform,
  massSourceDefinitionIssues,
  responseSpectrumDefinitionIssues,
  responseSpectrumReferenceNames,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  LibraryRegistry,
  LoadPatternV7,
  MassSourceDef,
  ProjectDocumentV8,
  ResponseSpectrumDef,
  FrameSection,
  LinkPropertyDef,
  SectionCompositeMeta,
  SectionPart,
  SolidSection,
  StructMaterial,
  StructMaterialKind,
  SurfaceSection,
  CableSection,
  TimeFunction,
  TimeFunctionWaveform,
} from '@building-in-one/bio-struct-analysis'
import type { StructModelStore } from '@building-in-one/bio-struct-model'
import { newGuid } from '@building-in-one/bio-core'

import { frameSectionDerived } from './struct-v8.ts'

/**
 * 本模块**真正用到**的服务面（`ctx.structAnalysis` 与测试替身都满足）。
 *
 * 不直接声明 `StructAnalysisService`：端点只关心"读文档 / 走编辑事务 / 从库导入"
 * 四件事，依赖整张服务面会让测试必须伪造三十个用不到的方法，也会把 UI 端点
 * 与编排层的演进绑死。窄接口是结构兼容的，服务面可以直接传进来。
 */
export interface DefinitionService {
  /** 当前文档的 **v7** 形状（joints 一等实体，深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocumentV8
  /** 一次可撤销编辑；回调里抛错时不吞异常。 */
  edit(mutate: (store: StructModelStore) => void): void
  /**
   * 从材料库导入，返回新实体 id（ADR-0019）。
   *
   * v8 的 id 是字符串；**迁移期**工作台服务仍可能返回 v6 的数字 id，
   * 端点会显式拒绝（`library-import-requires-v8`），而不是把数字 id 写进 v8 文档。
   */
  importMaterial(libraryId: string, entryId: string): string | number
  /** 从截面库导入，返回新实体 id（ADR-0019；口径同 {@link importMaterial}）。 */
  importSection(libraryId: string, entryId: string): string | number
}

/** 定义种类。 */
export type DefinitionKind = 'material' | 'section'

/** 编辑动作。 */
export type DefinitionAction = 'create' | 'update' | 'delete'

/**
 * 一条可操作错误。
 *
 * `field` 是**客户端定位输入框**用的路径（`material.E`、`section.params.b`、
 * `id`、`action`、`body`）：只给一句"参数不合法"等于让用户自己猜是哪一格。
 */
export interface DefinitionError {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 一次定义编辑的结果。 */
export type DefinitionMutation =
  | {
      readonly ok: true
      readonly kind: DefinitionKind
      readonly action: DefinitionAction
      /** v8 的定义 id 是字符串（`mat-1` / `sec-1`）。 */
      readonly id: string
    }
  | { readonly ok: false; readonly error: DefinitionError }

/** 定义的使用计数（键是定义 id 的字符串形式：JSON 对象的键只能是字符串）。 */
export interface DefinitionUsage {
  readonly materials: Readonly<Record<string, number>>
  /** 框架截面被框架构件引用的次数（键是 id 的字符串形式）。 */
  readonly frameSections: Readonly<Record<string, number>>
  /** 面截面被面构件引用的次数（键是 id 的字符串形式）。 */
  readonly surfaceSections: Readonly<Record<string, number>>
  /** 体块截面被体块构件引用的次数（键是 id 的字符串形式）。 */
  readonly solidSections: Readonly<Record<string, number>>
  /** 索截面被索构件引用的次数（键是 id 的字符串形式；P4-A）。 */
  readonly cableSections: Readonly<Record<string, number>>
  /**
   * 时程函数被时程工况引用的次数（键是函数 id 的字符串形式）。
   *
   * 与材料 / 截面的引用计数同一形状：列表里回答"这个函数被哪些工况用"，
   * 删除保护也按它判断。legacy 内联波形没有函数引用，不计入。
   */
  readonly functions: Readonly<Record<string, number>>
  /**
   * 质量源被工况（`spec.massSourceName`）引用的次数（键是质量源 id 的字符串形式）。
   *
   * 与函数同一形状：删除保护、模型树"被 N 个工况引用"都用它。
   */
  readonly massSources: Readonly<Record<string, number>>
  /**
   * 命名反应谱被反应谱工况（`spec.spectrumId`）引用的次数（键是谱 id 的字符串形式）。
   *
   * 与质量源同一形状：删除保护、列表"被 N 个工况引用"与模型树都用它。
   */
  readonly responseSpectra: Readonly<Record<string, number>>
}

/** `GET /api/struct/definitions` 的载荷。 */
export interface DefinitionsSnapshot {
  readonly materials: readonly StructMaterial[]
  /**
   * 框架截面（梁柱用）与面截面（壳/板/膜/只导荷用）是**两个独立集合**
   * （ADR-0045）：对话框与模型树按两个入口展示，编辑时不能跨类。
   */
  readonly frameSections: readonly FrameSection[]
  readonly surfaceSections: readonly SurfaceSection[]
  /** 体块截面（只有 materialId；v8 三族之一）。旧文档没有它 → 空数组。 */
  readonly solidSections: readonly SolidSection[]
  /** 索截面（材料 + 面积；P4-A 第四族）。旧文档没有它 → 空数组。 */
  readonly cableSections: readonly CableSection[]
  /** 时程函数（SAP2000 风格的波形定义）；旧文档没有它 → 空数组。 */
  readonly timeFunctions: readonly TimeFunction[]
  /** 命名质量源（模态 / 时程 / 反应谱）；旧文档没有它 → 空数组。 */
  readonly massSources: readonly MassSourceDef[]
  /** 命名反应谱库；旧文档没有它 → 空数组（内联谱由打开路径迁移）。 */
  readonly responseSpectra: readonly ResponseSpectrumDef[]
  /** Link 属性库（v10 / ADR-0100）；旧文档没有它 → 空数组。 */
  readonly linkProperties: readonly LinkPropertyDef[]
  readonly usage: DefinitionUsage
}

/** 一条库条目的摘要（只给选择列表用；物理量留在服务端）。 */
export interface LibraryEntrySummary {
  readonly entryId: string
  readonly name: string
}

/** 一个库的摘要。 */
export interface LibrarySummary {
  readonly kind: DefinitionKind
  readonly id: string
  readonly label: string
  readonly version: string
  readonly entries: readonly LibraryEntrySummary[]
}

/** `GET /api/struct/libraries` 的载荷。 */
export interface LibrariesSnapshot {
  readonly libraries: readonly LibrarySummary[]
}

/** 一次"从库导入"的结果。 */
export type ImportResult =
  | { readonly ok: true; readonly kind: DefinitionKind; readonly id: string }
  | { readonly ok: false; readonly error: DefinitionError }

/* ────────────────────────────── 小工具 ────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** 正整数 id；`0` / 负数 / 小数 / 非数一律不是合法实体 id。 */
function isEntityId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/** 安全地把未知值写进错误消息（不依赖可能抛错的 ToPrimitive）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON
  }
  return `<${typeof value}>`
}

function fail(code: string, message: string, field: string): DefinitionMutation {
  return { ok: false, error: { code, message, field } }
}

/** 把异常折成可显示文本（服务层的错误已经是中文可操作的）。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 读当前文档；未打开时返回可操作错误。 */
function currentDocument(
  service: DefinitionService,
): { readonly ok: true; readonly document: ProjectDocumentV8 } | { readonly ok: false; readonly error: DefinitionError } {
  try {
    return { ok: true, document: service.document() }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'document-missing',
        message:
          `还没有打开项目文档，无法编辑定义：${messageOf(error)}。` +
          '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
        field: 'document',
      },
    }
  }
}

/* ─────────────────────────── 使用计数 ─────────────────────────── */

/**
 * 按**引用关系**统计每个定义的使用次数。
 *
 * v8 的口径（与 v7 不同）：
 *  - 材料：被**截面**引用（frame / surface 的 parts、solid 的 materialId）；
 *  - 框架 / 面 / 体块截面：被**同族构件**引用（`members[].sectionId` 字符串）。
 *
 * **不沿用任何缓存**：定义被改后计数不变、被删/新建时清单要跟着变，现算一次
 * 是 O(构件数 + 截面数)，比维护一致性便宜得多。
 */
export function definitionUsage(document: ProjectDocumentV8): DefinitionUsage {
  const materials: Record<string, number> = {}
  const frameSections: Record<string, number> = {}
  const surfaceSections: Record<string, number> = {}
  const solidSections: Record<string, number> = {}
  const cableSections: Record<string, number> = {}
  const noteMaterial = (materialId: string): void => {
    materials[materialId] = (materials[materialId] ?? 0) + 1
  }
  for (const section of Array.isArray(document.frameSections) ? document.frameSections : []) {
    for (const part of Array.isArray(section.parts) ? section.parts : []) {
      if (typeof part?.materialId === 'string') noteMaterial(part.materialId)
    }
  }
  for (const section of Array.isArray(document.surfaceSections) ? document.surfaceSections : []) {
    for (const part of Array.isArray(section.parts) ? section.parts : []) {
      if (typeof part?.materialId === 'string') noteMaterial(part.materialId)
    }
  }
  for (const section of Array.isArray(document.solidSections) ? document.solidSections : []) {
    if (typeof section?.materialId === 'string') noteMaterial(section.materialId)
  }
  for (const section of Array.isArray(document.cableSections) ? document.cableSections : []) {
    if (typeof section?.materialId === 'string') noteMaterial(section.materialId)
  }
  for (const member of Array.isArray(document.members) ? document.members : []) {
    const sectionId = member.sectionId
    if (typeof sectionId !== 'string' || sectionId.length === 0) continue
    if (member.kind === 'frame') frameSections[sectionId] = (frameSections[sectionId] ?? 0) + 1
    else if (member.kind === 'surface') surfaceSections[sectionId] = (surfaceSections[sectionId] ?? 0) + 1
    else if (member.kind === 'solid') solidSections[sectionId] = (solidSections[sectionId] ?? 0) + 1
    else if (member.kind === 'cable') cableSections[sectionId] = (cableSections[sectionId] ?? 0) + 1
  }
  // 时程函数按**工况引用**计数：新式输入只有两个引用点（时程荷载行 / 地面加速度）。
  // 函数名 → id 由文档当前快照决定；悬空名字没有对应 id，自然不计入。
  const functionIdByName = new Map<string, number>()
  for (const timeFunction of Array.isArray(document.timeFunctions) ? document.timeFunctions : []) {
    if (isEntityId(timeFunction.id) && isNonEmptyString(timeFunction.name)) {
      if (!functionIdByName.has(timeFunction.name)) {
        functionIdByName.set(timeFunction.name, timeFunction.id)
      }
    }
  }
  const functions: Record<string, number> = {}
  const noteFunction = (name: unknown): void => {
    if (typeof name !== 'string') return
    const id = functionIdByName.get(name)
    if (id === undefined) return
    const key = String(id)
    functions[key] = (functions[key] ?? 0) + 1
  }
  for (const loadCase of Array.isArray(document.loadCases) ? document.loadCases : []) {
    if (!isRecord(loadCase) || loadCase.type !== 'time-history') continue
    const spec = isRecord(loadCase.spec) ? loadCase.spec : undefined
    if (spec === undefined) continue
    const loads = spec['timeHistoryLoads']
    if (Array.isArray(loads)) {
      for (const entry of loads) {
        if (isRecord(entry)) noteFunction(entry['function'])
      }
    }
    const groundMotionFunction = spec['groundMotionFunction']
    if (isRecord(groundMotionFunction)) noteFunction(groundMotionFunction['function'])
  }
  // 质量源按**工况引用**计数（`spec.massSourceName`）。
  const massSourceIdByName = new Map<string, number>()
  for (const massSource of Array.isArray(document.massSources) ? document.massSources : []) {
    if (isEntityId(massSource.id) && isNonEmptyString(massSource.name)) {
      if (!massSourceIdByName.has(massSource.name)) {
        massSourceIdByName.set(massSource.name, massSource.id)
      }
    }
  }
  const massSources: Record<string, number> = {}
  for (const loadCase of Array.isArray(document.loadCases) ? document.loadCases : []) {
    if (!isRecord(loadCase)) continue
    const spec = isRecord(loadCase.spec) ? loadCase.spec : undefined
    const massSourceName = spec === undefined ? undefined : spec['massSourceName']
    if (typeof massSourceName !== 'string') continue
    const id = massSourceIdByName.get(massSourceName)
    if (id === undefined) continue
    const key = String(id)
    massSources[key] = (massSources[key] ?? 0) + 1
  }
  // 命名反应谱按 `spec.spectrumId` 引用计数；legacy 内联谱没有引用，
  // `directions[].spectrum` 也是内联数据，都不计入。
  const responseSpectra: Record<string, number> = {}
  for (const loadCase of Array.isArray(document.loadCases) ? document.loadCases : []) {
    if (!isRecord(loadCase) || loadCase['type'] !== 'response-spectrum') continue
    const spec = isRecord(loadCase['spec']) ? loadCase['spec'] : undefined
    const id = spec === undefined ? undefined : spec['spectrumId']
    if (!isEntityId(id)) continue
    const key = String(id)
    responseSpectra[key] = (responseSpectra[key] ?? 0) + 1
  }
  return {
    materials,
    frameSections,
    surfaceSections,
    solidSections,
    cableSections,
    functions,
    massSources,
    responseSpectra,
  }
}

/** 读一次定义快照（材料 / 截面 / 使用计数）。 */
export function definitionsSnapshot(service: DefinitionService): DefinitionsSnapshot {
  const document = service.document()
  return {
    materials: document.materials,
    frameSections: document.frameSections,
    surfaceSections: document.surfaceSections,
    solidSections: Array.isArray(document.solidSections) ? document.solidSections : [],
    cableSections: Array.isArray(document.cableSections) ? document.cableSections : [],
    timeFunctions: Array.isArray(document.timeFunctions) ? document.timeFunctions : [],
    massSources: Array.isArray(document.massSources) ? document.massSources : [],
    responseSpectra: Array.isArray(document.responseSpectra) ? document.responseSpectra : [],
    linkProperties: Array.isArray(document.linkProperties) ? document.linkProperties : [],
    usage: definitionUsage(document),
  }
}

/* ───────────────────── 定义候选的校验（复用 v8 校验器） ───────────────────── */

/** 一条定义候选的最小 v8 文档：只放要校验的那一条，其余集合为空。 */
function syntheticDocument(overrides: {
  readonly materials?: readonly StructMaterial[]
  readonly frameSections?: readonly FrameSection[]
  readonly surfaceSections?: readonly SurfaceSection[]
  readonly solidSections?: readonly SolidSection[]
  readonly cableSections?: readonly CableSection[]
}): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: 'definition-check',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    nextJointId: 1,
    joints: [],
    members: [],
    frameSections: overrides.frameSections ?? [],
    surfaceSections: overrides.surfaceSections ?? [],
    solidSections: overrides.solidSections ?? [],
    cableSections: overrides.cableSections ?? [],
    materials: overrides.materials ?? [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/**
 * 候选定义过 v8 校验器，取**指向该候选**的第一条 error。
 *
 * 为什么复用 `validateProjectDocumentV8` 而不是在端点里重写一遍 part / 材料
 * 规则：ADR-0059 的 role↔kind、parts 数量、composite 构成、surface 厚度一致
 * 等规则必须与打开 / 派生**同一份实现**；端点再抄一份，两处迟早各说各话。
 */
function candidateIssueFrom(
  issues: readonly DocumentIssue[],
  prefix: string,
  fieldPrefix: string,
): DefinitionError | undefined {
  for (const issue of issues) {
    if (issue.severity !== 'error') continue
    const subject = issue.subject === undefined ? '' : String(issue.subject)
    if (!subject.startsWith(prefix)) continue
    return {
      code: issue.code,
      message: issue.message,
      field: `${fieldPrefix}${subject.slice(prefix.length)}`,
    }
  }
  return undefined
}

/* ─────────────────────────── 材料 ─────────────────────────── */

/** 材料种类清单（v8：concrete / steel / rebar / aluminum / timber / other）。 */
function isMaterialKind(value: unknown): value is StructMaterialKind {
  return typeof value === 'string' && (STRUCT_MATERIAL_KINDS as readonly string[]).includes(value)
}

/**
 * 解析 v8 材料对象（`elastic.E` kPa、`elastic.density` kN/m³）。
 *
 * 只做**形状 + 命名**检查；物理量（E > 0、ν ∈ (−1, 0.5)、强度非负、本构 kind）
 * 交给 v8 校验器（{@link parseMaterialDefinition} 末尾）。字段路径是
 * `material.elastic.E` 这类客户端可直接定位的写法。
 */
function parseMaterialDefinition(
  raw: unknown,
  existing: readonly StructMaterial[],
  selfId: string | undefined,
): { readonly ok: true; readonly value: Omit<StructMaterial, 'id'> } | { readonly ok: false; readonly error: DefinitionError } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'material-invalid',
        message: '缺少 material 对象：请求体应形如 {"action":"create","material":{...}}。',
        field: 'material',
      },
    }
  }
  const name = isNonEmptyString(raw['name']) ? raw['name'].trim() : ''
  if (name === '') {
    return {
      ok: false,
      error: { code: 'material-name-invalid', message: '材料名称不能为空。', field: 'material.name' },
    }
  }
  if (existing.some((item) => item.id !== selfId && item.name.trim() === name)) {
    return {
      ok: false,
      error: {
        code: 'material-name-duplicate',
        message: `材料名称「${name}」已存在，请换一个名字（重名会让构件引用无法区分）。`,
        field: 'material.name',
      },
    }
  }
  if (!isMaterialKind(raw['kind'])) {
    return {
      ok: false,
      error: {
        code: 'material-kind-invalid',
        message: `材料种类必须是 ${STRUCT_MATERIAL_KINDS.join(' / ')} 之一，实际 ${describeValue(raw['kind'])}。`,
        field: 'material.kind',
      },
    }
  }
  if (raw['grade'] !== undefined && raw['grade'] !== null && typeof raw['grade'] !== 'string') {
    return {
      ok: false,
      error: { code: 'material-grade-invalid', message: '牌号 grade 必须是字符串。', field: 'material.grade' },
    }
  }

  // 只搬运已知键（别把客户端的任意 JSON 原样写进文档）。
  const elasticRaw = raw['elastic']
  if (!isRecord(elasticRaw)) {
    return {
      ok: false,
      error: {
        code: 'material-elastic-invalid',
        message: 'v8 材料必须有 elastic 对象（E kPa / nu / density kN/m³）：没有弹性常数就无法派生刚度。',
        field: 'material.elastic',
      },
    }
  }
  const elastic: Record<string, number> = {}
  for (const key of ['E', 'nu', 'density', 'alpha'] as const) {
    const value = elasticRaw[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return {
        ok: false,
        error: {
          code: 'material-elastic-invalid',
          message: `elastic.${key} 必须是有限数（实际 ${describeValue(value)}）。`,
          field: `material.elastic.${key}`,
        },
      }
    }
    elastic[key] = value
  }
  const designRaw = raw['design']
  const design: Record<string, number> = {}
  if (designRaw !== undefined && designRaw !== null) {
    if (!isRecord(designRaw)) {
      return {
        ok: false,
        error: {
          code: 'material-design-invalid',
          message: 'design 必须是对象（fc / ft / fy / fu / fcu / ft0 / fc0 / fm / fv，单位 kPa）。',
          field: 'material.design',
        },
      }
    }
    for (const key of ['fc', 'ft', 'fy', 'fu', 'fcu', 'ft0', 'fc0', 'fm', 'fv'] as const) {
      const value = designRaw[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return {
          ok: false,
          error: {
            code: 'material-design-invalid',
            message: `design.${key} 必须是有限数（kPa，实际 ${describeValue(value)}）。`,
            field: `material.design.${key}`,
          },
        }
      }
      design[key] = value
    }
  }
  const constitutiveRaw = raw['constitutive']
  let constitutive: { kind: 'elastic' | 'plastic' | 'damage' | 'confined-concrete'; params?: Record<string, number> } | undefined
  if (constitutiveRaw !== undefined && constitutiveRaw !== null) {
    if (!isRecord(constitutiveRaw)) {
      return {
        ok: false,
        error: {
          code: 'material-constitutive-invalid',
          message: 'constitutive 必须是对象（kind + params）。',
          field: 'material.constitutive',
        },
      }
    }
    const kind = constitutiveRaw['kind']
    if (kind !== 'elastic' && kind !== 'plastic' && kind !== 'damage' && kind !== 'confined-concrete') {
      return {
        ok: false,
        error: {
          code: 'material-constitutive-invalid',
          message: 'constitutive.kind 必须是 elastic / plastic / damage / confined-concrete 之一。',
          field: 'material.constitutive.kind',
        },
      }
    }
    const paramsRaw = constitutiveRaw['params']
    const params: Record<string, number> = {}
    if (paramsRaw !== undefined && paramsRaw !== null) {
      if (!isRecord(paramsRaw)) {
        return {
          ok: false,
          error: {
            code: 'material-constitutive-invalid',
            message: 'constitutive.params 必须是数值对象。',
            field: 'material.constitutive.params',
          },
        }
      }
      for (const [key, value] of Object.entries(paramsRaw)) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          return {
            ok: false,
            error: {
              code: 'material-constitutive-invalid',
              message: `constitutive.params.${key} 必须是有限数。`,
              field: `material.constitutive.params.${key}`,
            },
          }
        }
        params[key] = value
      }
    }
    constitutive = { kind, ...(Object.keys(params).length === 0 ? {} : { params }) }
  }
  const color = raw['color']
  if (color !== undefined && color !== null && typeof color !== 'string') {
    return {
      ok: false,
      error: { code: 'material-color-invalid', message: 'color 必须是字符串。', field: 'material.color' },
    }
  }

  const value: Omit<StructMaterial, 'id'> = {
    name,
    kind: raw['kind'],
    ...(typeof raw['grade'] === 'string' && raw['grade'].trim() !== ''
      ? { grade: raw['grade'].trim() }
      : {}),
    // 断言不为 undefined 的理由：上面已逐键确认存在且在 v8 校验前给出可读错误；
    // 这里保留原始值（缺 E / density 由校验器报 material-elastic-invalid）。
    elastic: {
      E: elastic['E'] ?? Number.NaN,
      nu: elastic['nu'] ?? Number.NaN,
      density: elastic['density'] ?? Number.NaN,
      ...(elastic['alpha'] === undefined ? {} : { alpha: elastic['alpha'] }),
    },
    ...(Object.keys(design).length === 0 ? {} : { design }),
    ...(constitutive === undefined ? {} : { constitutive }),
    ...(typeof color === 'string' ? { color } : {}),
  }

  // 物理量 / 本构 / 强度走 v8 校验器：与打开、派生同一份实现。
  const issues = validateProjectDocumentV8(
    syntheticDocument({ materials: [{ ...value, id: selfId ?? 'mat-check' }] }),
  ).issues
  const issue = candidateIssueFrom(issues, 'materials[0]', 'material')
  if (issue !== undefined) return { ok: false, error: issue }

  return { ok: true, value }
}

/**
 * 处理一次材料定义编辑（create / update / delete）。
 *
 * v8：材料 id 是字符串（`mat-N`），物理量是 `elastic.E`（kPa）/
 * `elastic.density`（kN/m³）。删除保护按**截面引用**计数——v8 的构件不再
 * 持有 `materialId`，材料只被截面的 part（或 SolidSection）引用。
 */
export function materialDefinitionRequest(
  service: DefinitionService,
  payload: unknown,
): DefinitionMutation {
  if (!isRecord(payload)) {
    return fail('invalid-request', '请求体必须是对象。', 'body')
  }
  // `remove` 与 `delete` 是同一动作的两种写法（B-12③），返回体统一报 `delete`。
  const rawAction = payload['action']
  const action = rawAction === 'remove' ? 'delete' : rawAction
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return fail(
      'action-invalid',
      `action 必须是 create / update / delete 之一（remove 是 delete 的别名），实际 ${describeValue(action)}。`,
      'action',
    )
  }

  const document = currentDocument(service)
  if (!document.ok) return { ok: false, error: document.error }
  const materials = document.document.materials

  // 主键别名：`id` 优先；只给 `name` 时按当前文档的材料名解析成 id。
  // 注意不能把 name 当成 id（`id ?? name` 会让材料名变成不存在的 id）。
  const rawId = action === 'update' || action === 'delete' ? payload['id'] : undefined
  const rawName = action === 'update' || action === 'delete' ? payload['name'] : undefined
  let targetId =
    (typeof rawId === 'string' && rawId.length > 0) ? rawId : undefined
  if (targetId === undefined && typeof rawName === 'string' && rawName.trim() !== '') {
    const name = rawName.trim()
    targetId = materials.find((item) => item.name.trim() === name)?.id
    if (targetId === undefined) {
      return fail(
        'material-not-found',
        `材料「${name}」不在当前文档中（可能已删除或名称拼错）：请先读取材料清单确认真实名称。`,
        'name',
      )
    }
  }
  if (action !== 'create' && targetId === undefined) {
    return fail(
      'id-invalid',
      `${action === 'delete' ? '删除' : '更新'}材料需要非空字符串 id（如 mat-1）或材料名 name，实际 ${describeValue(rawId ?? rawName)}。`,
      'id',
    )
  }
  const existingMaterial =
    targetId === undefined ? undefined : materials.find((item) => item.id === targetId)
  if (action !== 'create' && existingMaterial === undefined) {
    return fail('material-not-found', `材料 id ${describeValue(targetId)} 不在当前文档中，可能已被删除。`, 'id')
  }

  if (action === 'delete') {
    const material = existingMaterial
    if (material === undefined || targetId === undefined) {
      return fail('material-not-found', `材料 id ${describeValue(targetId)} 不在当前文档中。`, 'id')
    }
    const references = sectionsUsingMaterial(document.document, material.id)
    if (references.length > 0) {
      return fail(
        'definition-in-use',
        `材料 ${material.name} 被 ${references.length} 条截面引用（${references.slice(0, 5).join('、')}${references.length > 5 ? ' 等' : ''}），不能删除。` +
          'v8 的材料由截面承载（parts / SolidSection.materialId），请先把这些截面的材料引用改掉，再删除。',
        'id',
      )
    }
    try {
      service.edit((store) => {
        store.removeMaterial(material.id)
      })
    } catch (error) {
      return fail('material-delete-failed', messageOf(error), 'id')
    }
    return { ok: true, kind: 'material', action, id: material.id }
  }

  const parsed = parseMaterialDefinition(payload['material'], materials, targetId)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const definition: Omit<StructMaterial, 'id'> = parsed.value

  try {
    if (action === 'create') {
      let createdId = ''
      service.edit((store) => {
        createdId = store.addMaterial(definition)
      })
      return { ok: true, kind: 'material', action, id: createdId }
    }
    if (existingMaterial === undefined) {
      return fail('id-invalid', '更新材料需要非空字符串 id。', 'id')
    }
    service.edit((store) => {
      store.updateMaterial(existingMaterial.id, definition)
    })
    return { ok: true, kind: 'material', action, id: existingMaterial.id }
  } catch (error) {
    return fail(`${action}-material-failed`, messageOf(error), 'material')
  }
}

/** 引用了某条材料的所有截面（删除保护的提示口径）。 */
function sectionsUsingMaterial(document: ProjectDocumentV8, materialId: string): readonly string[] {
  const labels: string[] = []
  for (const section of document.frameSections) {
    if (section.parts.some((part) => part.materialId === materialId)) {
      labels.push(`框架截面「${section.name}」`)
    }
  }
  for (const section of document.surfaceSections) {
    if (section.parts.some((part) => part.materialId === materialId)) {
      labels.push(`面截面「${section.name}」`)
    }
  }
  for (const section of document.solidSections ?? []) {
    if (section.materialId === materialId) labels.push(`体块截面「${section.name}」`)
  }
  for (const section of document.cableSections ?? []) {
    if (section.materialId === materialId) labels.push(`索截面「${section.name}」`)
  }
  return labels
}

/* ─────────────────────────── 截面 ─────────────────────────── */

/** 截面族（v8 四族）。`solid` 只有材料引用；`cable` 是材料 + 面积（P4-A）。 */
export type DefinitionSectionFamily = 'frame' | 'surface' | 'solid' | 'cable'

/** 解析 `section.parts`：只搬运已知键，形状本身交给 v8 校验器。 */
function parseSectionParts(raw: unknown): SectionPart[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const parts: SectionPart[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) return undefined
    const shape = entry['shape']
    const common = {
      id: typeof entry['id'] === 'string' ? entry['id'] : '',
      role: typeof entry['role'] === 'string' ? entry['role'] : '',
      materialId: typeof entry['materialId'] === 'string' ? entry['materialId'] : '',
      ...(Array.isArray(entry['offset'])
        ? { offset: entry['offset'] as unknown as readonly [number, number] }
        : {}),
    }
    const number = (key: string): number =>
      typeof entry[key] === 'number' ? (entry[key] as number) : Number.NaN
    switch (shape) {
      case 'rect':
        parts.push({ ...common, shape: 'rect', width: number('width'), height: number('height') } as SectionPart)
        break
      case 'circle':
        parts.push({ ...common, shape: 'circle', diameter: number('diameter') } as SectionPart)
        break
      case 'circle-tube':
      case 'rect-tube':
        parts.push({
          ...common,
          shape,
          outer: number('outer'),
          thickness: number('thickness'),
          ...(entry['height'] === undefined ? {} : { height: number('height') }),
        } as SectionPart)
        break
      case 'I':
        parts.push({
          ...common,
          shape: 'I',
          height: number('height'),
          flangeWidth: number('flangeWidth'),
          webThickness: number('webThickness'),
          flangeThickness: number('flangeThickness'),
          // v10 不等翼缘：下翼缘缺省 = 上翼缘（向后兼容只给四尺寸的旧客户端 /
          // 旧测试）。显式给了就原样使用；给了非数值时交 NaN 给校验器报错，
          // 不能悄悄退回上翼缘值。
          bottomFlangeWidth:
            entry['bottomFlangeWidth'] === undefined
              ? number('flangeWidth')
              : number('bottomFlangeWidth'),
          bottomFlangeThickness:
            entry['bottomFlangeThickness'] === undefined
              ? number('flangeThickness')
              : number('bottomFlangeThickness'),
        } as SectionPart)
        break
      case 'box':
        parts.push({
          ...common,
          shape: 'box',
          width: number('width'),
          height: number('height'),
          wallThickness: number('wallThickness'),
        } as SectionPart)
        break
      case 'rebar-layer':
        parts.push({
          ...common,
          shape: 'rebar-layer',
          barDiameter: number('barDiameter'),
          barCount: number('barCount'),
          positions: Array.isArray(entry['positions'])
            ? (entry['positions'] as readonly (readonly [number, number])[])
            : [],
        } as SectionPart)
        break
      default:
        return undefined
    }
  }
  return parts
}

/** 一条截面候选 → 通过 v8 校验器；返回可操作的第一条错误。 */
function validateSectionCandidate(
  family: DefinitionSectionFamily,
  candidate: FrameSection | SurfaceSection | SolidSection | CableSection,
  materials: readonly StructMaterial[],
): DefinitionError | undefined {
  const issues = validateProjectDocumentV8(
    syntheticDocument({
      materials,
      ...(family === 'frame' ? { frameSections: [candidate as FrameSection] } : {}),
      ...(family === 'surface' ? { surfaceSections: [candidate as SurfaceSection] } : {}),
      ...(family === 'solid' ? { solidSections: [candidate as SolidSection] } : {}),
      ...(family === 'cable' ? { cableSections: [candidate as CableSection] } : {}),
    }),
  ).issues
  const prefix =
    family === 'frame'
      ? 'frameSections[0]'
      : family === 'surface'
        ? 'surfaceSections[0]'
        : family === 'cable'
          ? 'cableSections[0]'
          : 'solidSections[0]'
  const issue = candidateIssueFrom(issues, prefix, 'section')
  if (issue !== undefined) return issue
  if (family !== 'solid' && family !== 'cable') {
    // 几何是否成立（腹板净高 ≤ 0、管内径 ≤ 0…）由形状公式判定：v8 校验器只查
    // "正数"，而算不出截面特性的定义不该写进文档。
    try {
      frameSectionDerived(candidate as FrameSection, materials)
    } catch (error) {
      return {
        code: 'section-geometry-invalid',
        message: `截面参数不成立：${messageOf(error)}`,
        field: 'section.parts',
      }
    }
  }
  return undefined
}

/** 读 v8 截面 id（字符串）；非字符串 / 空串返回 undefined。 */
function sectionIdOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * 处理一次**截面定义**编辑（create / update / delete）。
 *
 * `family` 由调用方（端点的三个资源）决定，而不是从请求体里猜：
 *  - `frame`：`{ name, kind: 'uniform' | 'composite', parts, composite? }`
 *  - `surface`：`{ name, parts: [单 rect/circle], thickness }`
 *  - `solid`：`{ name, materialId }`（体块没有截面特性，只有材料来源）
 *
 * 编辑**不能跨类**：更新时 id 只在对应集合里找，找不到就是 `section-not-found`；
 * 所以"把面截面改成框架截面"不是一个编辑动作，而是删掉一条、新建另一条。
 */
export function sectionDefinitionRequest(
  service: DefinitionService,
  category: DefinitionSectionFamily,
  payload: unknown,
): DefinitionMutation {
  if (!isRecord(payload)) {
    return fail('invalid-request', '请求体必须是对象。', 'body')
  }
  // `remove` 与 `delete` 是同一动作的两种写法（B-12③），返回体统一报 `delete`。
  const rawAction = payload['action']
  const action = rawAction === 'remove' ? 'delete' : rawAction
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return fail(
      'action-invalid',
      `action 必须是 create / update / delete 之一（remove 是 delete 的别名），实际 ${describeValue(action)}。`,
      'action',
    )
  }

  const document = currentDocument(service)
  if (!document.ok) return { ok: false, error: document.error }
  const doc = document.document
  const frameSections = doc.frameSections
  const surfaceSections = doc.surfaceSections
  const solidSections = doc.solidSections ?? []
  const cableSections = doc.cableSections ?? []
  const sections =
    category === 'frame'
      ? frameSections
      : category === 'surface'
        ? surfaceSections
        : category === 'cable'
          ? cableSections
          : solidSections
  const categoryLabel =
    category === 'frame'
      ? '框架截面'
      : category === 'surface'
        ? '面截面'
        : category === 'cable'
          ? '索截面'
          : '体块截面'

  // 主键别名：`id` 优先；只给 `name` 时在同一类截面里按名字解析成 id。
  // 不能把 name 当成 id（`id ?? name` 会把显示名当实体 id 查不到）。
  const rawId = action === 'update' || action === 'delete' ? payload['id'] : undefined
  const rawName = action === 'update' || action === 'delete' ? payload['name'] : undefined
  let targetId = sectionIdOf(rawId)
  if (targetId === undefined && typeof rawName === 'string' && rawName.trim() !== '') {
    const name = rawName.trim()
    targetId = sections.find((item) => item.name.trim() === name)?.id
    if (targetId === undefined) {
      return fail(
        'section-not-found',
        `${categoryLabel}「${name}」不在当前文档中（可能已删除、名称拼错，或它是另一类截面）。`,
        'name',
      )
    }
  }
  if (action !== 'create' && targetId === undefined) {
    return fail(
      'id-invalid',
      `${action === 'delete' ? '删除' : '更新'}${categoryLabel}需要非空字符串 id（如 sec-1）或名称 name，实际 ${describeValue(rawId ?? rawName)}。`,
      'id',
    )
  }
  const existing = targetId === undefined ? undefined : sections.find((item) => item.id === targetId)
  if (action !== 'create' && existing === undefined) {
    return fail(
      'section-not-found',
      `${categoryLabel} id ${describeValue(targetId)} 不在当前文档中（可能已删除，或它是另一类截面）。`,
      'id',
    )
  }

  if (action === 'delete') {
    const section = existing
    if (section === undefined || targetId === undefined) {
      return fail('section-not-found', `${categoryLabel} id ${describeValue(targetId)} 不在当前文档中。`, 'id')
    }
    const references = doc.members.filter(
      (member) =>
        member.sectionId === section.id &&
        ((category === 'frame' && member.kind === 'frame') ||
          (category === 'surface' && member.kind === 'surface') ||
          (category === 'solid' && member.kind === 'solid') ||
          (category === 'cable' && member.kind === 'cable')),
    )
    if (references.length > 0) {
      // 引用方列出前 8 个构件 id：模型据此能直接改 `sectionId`，不必再猜"是哪几根"。
      // 超过 8 根只报数量，避免一条错误消息随模型规模膨胀。
      const shown = references.slice(0, 8).map((member) => `#${member.id}`).join('、')
      return fail(
        'definition-in-use',
        `${categoryLabel} ${section.name} 被 ${references.length} 根构件引用，不能删除。` +
          '请先把这些构件的截面改到别的定义，再删除。' +
          `（引用方：${shown}${references.length > 8 ? ` 等 ${references.length} 根` : ''}）`,
        'id',
      )
    }
    try {
      service.edit((store) => {
        if (category === 'frame') store.removeFrameSection(section.id)
        else if (category === 'surface') store.removeSurfaceSection(section.id)
        else if (category === 'cable') store.removeCableSection(section.id)
        else store.removeSolidSection(section.id)
      })
    } catch (error) {
      return fail('section-delete-failed', messageOf(error), 'id')
    }
    return { ok: true, kind: 'section', action, id: section.id }
  }

  const raw = payload['section']
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'section-invalid',
        message: '缺少 section 对象：请求体应形如 {"action":"create","section":{...}}。',
        field: 'section',
      },
    }
  }
  const name = isNonEmptyString(raw['name']) ? raw['name'].trim() : ''
  if (name === '') {
    return fail('section-name-invalid', '截面名称不能为空。', 'section.name')
  }
  if (sections.some((item) => item.id !== existing?.id && item.name.trim() === name)) {
    return fail(
      'section-name-duplicate',
      `${categoryLabel}名称「${name}」已存在，请换一个名字（同类重名会让构件引用无法区分）。`,
      'section.name',
    )
  }

  let definition:
    | Omit<FrameSection, 'id'>
    | Omit<SurfaceSection, 'id'>
    | Omit<SolidSection, 'id'>
    | Omit<CableSection, 'id'>
  let candidate: FrameSection | SurfaceSection | SolidSection | CableSection

  if (category === 'cable') {
    // 索截面只有材料 + 面积（无 I / J / parts / 厚度）。面积存 m²，界面按
    // mm² 输入并在界面层换算——这里只接受文档真值的 m²。
    const materialId = sectionIdOf(raw['materialId'])
    if (materialId === undefined) {
      return fail(
        'section-material-missing',
        '索截面必须给出 materialId（E / density 全部来自材料引用）。',
        'section.materialId',
      )
    }
    const area = raw['area']
    if (typeof area !== 'number' || !Number.isFinite(area) || area <= 0) {
      return fail(
        'section-area-invalid',
        `索截面必须有正的 area（m²），实际 ${describeValue(area)}；` +
          '界面按 mm² / cm² 输入，存储换算为 m²。',
        'section.area',
      )
    }
    definition = { name, family: 'cable', materialId, area }
    candidate = { ...definition, id: existing?.id ?? 'sec-check' }
  } else if (category === 'solid') {
    const materialId = sectionIdOf(raw['materialId'])
    if (materialId === undefined) {
      return fail(
        'section-material-missing',
        '体块截面必须给出 materialId（v8 的体块没有截面特性，E / ν / density 全部来自材料引用）。',
        'section.materialId',
      )
    }
    definition = { name, family: 'solid', materialId }
    candidate = { ...definition, id: existing?.id ?? 'sec-check' }
  } else if (category === 'surface') {
    const parts = parseSectionParts(raw['parts'])
    if (parts === undefined) {
      return fail(
        'section-parts-invalid',
        '面截面必须有 parts 数组：恰好 1 个 rect / circle part（宽度或直径 = 厚度）。',
        'section.parts',
      )
    }
    const thickness = raw['thickness']
    if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
      return fail(
        'section-thickness-invalid',
        `面截面必须有正的 thickness（米），实际 ${describeValue(thickness)}；` +
          '壳只用厚度算膜刚度 E·t 与弯曲刚度 E·t³/(12(1−ν²))。',
        'section.thickness',
      )
    }
    definition = { name, family: 'surface', kind: 'uniform', parts, thickness }
    candidate = { ...definition, id: existing?.id ?? 'sec-check' }
  } else {
    const kind = raw['kind']
    if (kind !== 'uniform' && kind !== 'composite') {
      return fail(
        'section-kind-invalid',
        `框架截面的 kind 必须是 uniform / composite 之一，实际 ${describeValue(kind)}。` +
          'uniform = 恰好 1 个 part；composite = ≥ 2 个 part（SRC / CFST）。',
        'section.kind',
      )
    }
    const parts = parseSectionParts(raw['parts'])
    if (parts === undefined) {
      return fail(
        'section-parts-invalid',
        '框架截面必须有 parts 数组（几何即 part：rect / circle / circle-tube / rect-tube / I / box / rebar-layer）。',
        'section.parts',
      )
    }
    const compositeRaw = raw['composite']
    let composite: SectionCompositeMeta | undefined
    if (compositeRaw !== undefined && compositeRaw !== null) {
      if (!isRecord(compositeRaw)) {
        return fail('section-composite-invalid', 'composite 必须是对象（type / referenceMaterialId / code / confinement / slip）。', 'section.composite')
      }
      const type = compositeRaw['type']
      if (type !== 'SRC' && type !== 'CFST') {
        return fail('section-composite-invalid', `composite.type 必须是 SRC / CFST，实际 ${describeValue(type)}。`, 'section.composite.type')
      }
      const referenceMaterialId = sectionIdOf(compositeRaw['referenceMaterialId'])
      composite = {
        type,
        ...(referenceMaterialId === undefined ? {} : { referenceMaterialId }),
        ...(typeof compositeRaw['code'] === 'string' ? { code: compositeRaw['code'] } : {}),
        ...(typeof compositeRaw['confinement'] === 'string' ? { confinement: compositeRaw['confinement'] } : {}),
        ...(typeof compositeRaw['slip'] === 'string' ? { slip: compositeRaw['slip'] } : {}),
      }
    }
    definition = {
      name,
      family: 'frame',
      kind,
      parts,
      ...(composite === undefined ? {} : { composite }),
    }
    candidate = { ...definition, id: existing?.id ?? 'sec-check' }
  }

  const invalid = validateSectionCandidate(category, candidate, doc.materials)
  if (invalid !== undefined) return { ok: false, error: invalid }

  try {
    if (action === 'create') {
      let createdId = ''
      service.edit((store) => {
        createdId =
          category === 'frame'
            ? store.addFrameSection(definition as Omit<FrameSection, 'id'>)
            : category === 'surface'
              ? store.addSurfaceSection(definition as Omit<SurfaceSection, 'id'>)
              : category === 'cable'
                ? store.addCableSection(definition as Omit<CableSection, 'id'>)
                : store.addSolidSection(definition as Omit<SolidSection, 'id'>)
      })
      return { ok: true, kind: 'section', action, id: createdId }
    }
    if (existing === undefined) {
      return fail('id-invalid', `更新${categoryLabel}需要非空字符串 id。`, 'id')
    }
    service.edit((store) => {
      if (category === 'frame') store.updateFrameSection(existing.id, definition as Omit<FrameSection, 'id'>)
      else if (category === 'surface') store.updateSurfaceSection(existing.id, definition as Omit<SurfaceSection, 'id'>)
      else if (category === 'cable') store.updateCableSection(existing.id, definition as Omit<CableSection, 'id'>)
      else store.updateSolidSection(existing.id, definition as Omit<SolidSection, 'id'>)
    })
    return { ok: true, kind: 'section', action, id: existing.id }
  } catch (error) {
    return fail(`${action}-section-failed`, messageOf(error), 'section')
  }
}

/* ─────────────────────────── 时程函数 ─────────────────────────── */

/** 一次时程函数编辑的结果。 */
export type TimeFunctionMutation =
  | {
      readonly ok: true
      readonly kind: 'time-function'
      readonly action: DefinitionAction
      readonly id: number
    }
  | { readonly ok: false; readonly error: DefinitionError }

/**
 * 处理一次**时程函数**编辑（create / update / delete）。
 *
 * 与材料 / 截面同一套入口约定：名字唯一、波形参数走契约包的
 * `inspectTimeFunctionWaveform`（与文档校验 / 派生同一份实现）、全部走
 * `service.edit()`（可撤销 + 发 document-changed + 与求解互斥）。
 *
 * 删除保护：仍被时程工况的 `timeHistoryLoads[].function` /
 * `groundMotionFunction.function` 引用时拒绝，并点名工况——级联清空引用会让
 * 工况悄悄少一条激励，结果偏小却没有任何提示。
 */
export function timeFunctionDefinitionRequest(
  service: DefinitionService,
  payload: unknown,
): TimeFunctionMutation {
  if (!isRecord(payload)) {
    return { ok: false, error: { code: 'invalid-request', message: '请求体必须是对象。', field: 'body' } }
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return {
      ok: false,
      error: {
        code: 'action-invalid',
        message: `action 必须是 create / update / delete 之一，实际 ${describeValue(action)}。`,
        field: 'action',
      },
    }
  }

  const document = currentDocument(service)
  if (!document.ok) return { ok: false, error: document.error }
  const timeFunctions = Array.isArray(document.document.timeFunctions)
    ? document.document.timeFunctions
    : []

  /** 引用了该函数名的时程工况（新式输入的两个引用点）。 */
  const referencesOf = (functionName: string): string[] => {
    const names: string[] = []
    for (const loadCase of document.document.loadCases) {
      if (loadCase.type !== 'time-history') continue
      const spec = loadCase.spec
      const referencedByLoads = (spec.timeHistoryLoads ?? []).some(
        (entry) => entry.function === functionName,
      )
      const referencedByGroundMotion =
        spec.groundMotionFunction !== undefined &&
        spec.groundMotionFunction.function === functionName
      if (referencedByLoads || referencedByGroundMotion) names.push(loadCase.name)
    }
    return names
  }

  if (action === 'delete') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return { ok: false, error: { code: 'id-invalid', message: `删除时程函数需要正整数 id，实际 ${describeValue(id)}。`, field: 'id' } }
    }
    const timeFunction = timeFunctions.find((item) => item.id === id)
    if (timeFunction === undefined) {
      return {
        ok: false,
        error: { code: 'time-function-not-found', message: `时程函数 id ${id} 不在当前文档中，可能已被删除。`, field: 'id' },
      }
    }
    const references = referencesOf(timeFunction.name)
    if (references.length > 0) {
      return {
        ok: false,
        error: {
          code: 'time-function-in-use',
          message:
            `时程函数「${timeFunction.name}」被 ${references.length} 个时程工况引用` +
            `（${references.map((name) => JSON.stringify(name)).join('、')}），不能删除。` +
            '请先把这些工况的时程荷载 / 地面加速度函数改到别的函数，再删除。',
          field: 'id',
        },
      }
    }
    try {
      service.edit((store) => {
        store.removeTimeFunction(id)
      })
    } catch (error) {
      return { ok: false, error: { code: 'time-function-delete-failed', message: messageOf(error), field: 'id' } }
    }
    return { ok: true, kind: 'time-function', action, id }
  }

  const rawTargetId = action === 'update' ? payload['id'] : undefined
  const targetId = action === 'update' && isEntityId(rawTargetId) ? rawTargetId : undefined
  if (action === 'update' && targetId === undefined) {
    return { ok: false, error: { code: 'id-invalid', message: `更新时程函数需要正整数 id，实际 ${describeValue(rawTargetId)}。`, field: 'id' } }
  }
  const existing = targetId === undefined ? undefined : timeFunctions.find((item) => item.id === targetId)
  if (action === 'update' && existing === undefined) {
    return { ok: false, error: { code: 'time-function-not-found', message: `时程函数 id ${describeValue(targetId)} 不在当前文档中，可能已被删除。`, field: 'id' } }
  }

  const raw = payload['timeFunction']
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'time-function-invalid',
        message: '缺少 timeFunction 对象：请求体应形如 {"action":"create","timeFunction":{...}}。',
        field: 'timeFunction',
      },
    }
  }
  const name = isNonEmptyString(raw['name']) ? raw['name'].trim() : ''
  if (name === '') {
    return { ok: false, error: { code: 'time-function-name-invalid', message: '时程函数名称不能为空。', field: 'timeFunction.name' } }
  }
  if (timeFunctions.some((item) => item.id !== existing?.id && item.name.trim() === name)) {
    return {
      ok: false,
      error: {
        code: 'time-function-name-duplicate',
        message: `时程函数名称「${name}」已存在，请换一个名字（工况按名字引用函数，重名无法区分）。`,
        field: 'timeFunction.name',
      },
    }
  }
  const inspected = inspectTimeFunctionWaveform(raw, `时程函数 ${JSON.stringify(name)}`, 'timeFunction')
  const firstIssue = inspected.issues[0]
  if (firstIssue !== undefined || inspected.waveform === undefined) {
    return {
      ok: false,
      error: firstIssue ?? {
        code: 'time-function-invalid',
        message: `时程函数 ${JSON.stringify(name)} 的波形无法解析。`,
        field: 'timeFunction',
      },
    }
  }
  const waveform: TimeFunctionWaveform = inspected.waveform
  const note = raw['note']
  if (note !== undefined && typeof note !== 'string') {
    return { ok: false, error: { code: 'time-function-note-invalid', message: 'note 必须是字符串（备注不参与计算）。', field: 'timeFunction.note' } }
  }
  // 只写该波形真正用到的字段（与 `case-dialog` 的保存形状同一取舍）：
  // const 带 b/c、table 带 a 都会让"这个参数生效了吗"无法从文档看出来。
  const definition: Omit<TimeFunction, 'id'> = {
    name,
    kind: waveform.kind,
    ...(waveform.kind === 'table'
      ? { points: waveform.points ?? [] }
      : {
          ...(waveform.a === undefined ? {} : { a: waveform.a }),
          ...(waveform.kind === 'linear' || waveform.kind === 'trig'
            ? { b: waveform.b ?? 0 }
            : {}),
          ...(waveform.kind === 'trig' && waveform.c !== undefined ? { c: waveform.c } : {}),
        }),
    ...(typeof note === 'string' ? { note } : {}),
  }

  try {
    if (action === 'create') {
      let createdId = 0
      service.edit((store) => {
        createdId = store.addTimeFunction(definition)
      })
      return { ok: true, kind: 'time-function', action, id: createdId }
    }
    if (targetId === undefined) {
      return { ok: false, error: { code: 'id-invalid', message: '更新时程函数需要正整数 id。', field: 'id' } }
    }
    service.edit((store) => {
      store.updateTimeFunction(targetId, definition)
    })
    return { ok: true, kind: 'time-function', action, id: targetId }
  } catch (error) {
    return {
      ok: false,
      error: { code: `${action}-time-function-failed`, message: messageOf(error), field: 'timeFunction' },
    }
  }
}

/* ─────────────────────────── 反应谱 ─────────────────────────── */

/** 一次命名反应谱编辑的结果。 */
export type ResponseSpectrumMutation =
  | {
      readonly ok: true
      readonly kind: 'response-spectrum'
      readonly action: DefinitionAction
      readonly id: number
    }
  | { readonly ok: false; readonly error: DefinitionError }

/**
 * 处理一次**命名反应谱**编辑（create / update / delete）。
 *
 * 与其它定义端点同一套入口约定：
 *  - 名字非空且唯一（谱名是列表 / 报告里唯一的可读标识；工况引用走 id）；
 *  - 定义内容（点列升序 / 值非负 / 阻尼 0–1 / 单位 m/s² 或 m / 插值方式）走
 *    契约包的 `responseSpectrumDefinitionIssues`——与文档校验 / 派生同一份实现；
 *  - 全部走 `service.edit()`（可撤销 + 发 document-changed + 与求解互斥）。
 *
 * 删除保护：仍被反应谱工况的 `spec.spectrumId` 引用时拒绝并点名工况——
 * 级联清空引用会让工况在求解时才因缺谱失败，而不是在这里说清原因。
 */
export function responseSpectrumDefinitionRequest(
  service: DefinitionService,
  payload: unknown,
): ResponseSpectrumMutation {
  if (!isRecord(payload)) {
    return { ok: false, error: { code: 'invalid-request', message: '请求体必须是对象。', field: 'body' } }
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return {
      ok: false,
      error: {
        code: 'action-invalid',
        message: `action 必须是 create / update / delete 之一，实际 ${describeValue(action)}。`,
        field: 'action',
      },
    }
  }
  const document = currentDocument(service)
  if (!document.ok) return { ok: false, error: document.error }
  const spectra = Array.isArray(document.document.responseSpectra)
    ? document.document.responseSpectra
    : []

  if (action === 'delete') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return {
        ok: false,
        error: { code: 'id-invalid', message: `删除反应谱需要正整数 id，实际 ${describeValue(id)}。`, field: 'id' },
      }
    }
    const spectrum = spectra.find((item) => item.id === id)
    if (spectrum === undefined) {
      return {
        ok: false,
        error: { code: 'response-spectrum-not-found', message: `反应谱 id ${id} 不在当前文档中，可能已被删除。`, field: 'id' },
      }
    }
    const references = responseSpectrumReferenceNames(document.document.loadCases, id)
    if (references.length > 0) {
      return {
        ok: false,
        error: {
          code: 'response-spectrum-in-use',
          message:
            `反应谱「${spectrum.name}」被 ${references.length} 个反应谱工况引用` +
            `（${references.map((name) => JSON.stringify(name)).join('、')}），不能删除。` +
            '请先把这些工况改到别的谱，再删除它。',
          field: 'id',
        },
      }
    }
    try {
      service.edit((store) => {
        store.removeResponseSpectrum(id)
      })
    } catch (error) {
      return {
        ok: false,
        error: { code: 'response-spectrum-delete-failed', message: messageOf(error), field: 'id' },
      }
    }
    return { ok: true, kind: 'response-spectrum', action, id }
  }

  const rawTargetId = action === 'update' ? payload['id'] : undefined
  const targetId = action === 'update' && isEntityId(rawTargetId) ? rawTargetId : undefined
  if (action === 'update' && targetId === undefined) {
    return {
      ok: false,
      error: { code: 'id-invalid', message: `更新反应谱需要正整数 id，实际 ${describeValue(rawTargetId)}。`, field: 'id' },
    }
  }
  const existing = targetId === undefined ? undefined : spectra.find((item) => item.id === targetId)
  if (action === 'update' && existing === undefined) {
    return {
      ok: false,
      error: {
        code: 'response-spectrum-not-found',
        message: `反应谱 id ${describeValue(targetId)} 不在当前文档中，可能已被删除。`,
        field: 'id',
      },
    }
  }

  const raw = payload['responseSpectrum']
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'response-spectrum-invalid',
        message: '缺少 responseSpectrum 对象：请求体应形如 {"action":"create","responseSpectrum":{...}}。',
        field: 'responseSpectrum',
      },
    }
  }
  const name = isNonEmptyString(raw['name']) ? raw['name'].trim() : ''
  if (name === '') {
    return {
      ok: false,
      error: { code: 'response-spectrum-name-invalid', message: '反应谱名称不能为空。', field: 'responseSpectrum.name' },
    }
  }
  if (spectra.some((item) => item.id !== existing?.id && item.name.trim() === name)) {
    return {
      ok: false,
      error: {
        code: 'response-spectrum-name-duplicate',
        message: `反应谱名称「${name}」已存在，请换一个名字（谱名是列表 / 报告里唯一的可读标识）。`,
        field: 'responseSpectrum.name',
      },
    }
  }
  // 点列 / 阻尼 / 单位走契约包同一份检查：界面与校验器、派生层不会各说各话。
  const candidate = { ...raw, name, id: existing?.id ?? 0 }
  const issues = responseSpectrumDefinitionIssues(
    candidate,
    `反应谱 ${JSON.stringify(name)}`,
    'responseSpectrum',
  )
  const first = issues[0]
  if (first !== undefined) {
    return { ok: false, error: { code: first.code, message: first.message, field: first.field } }
  }
  const description = raw['description']
  const definition: Omit<ResponseSpectrumDef, 'id'> = {
    name,
    points: (raw['points'] as readonly { period: number; value: number }[]).map((point) => ({
      period: point.period,
      value: point.value,
    })),
    damping: raw['damping'] as number,
    unit: raw['unit'] as ResponseSpectrumDef['unit'],
    ...(raw['interpolation'] === 'log-log' ? { interpolation: 'log-log' as const } : {}),
    ...(typeof description === 'string' && description.trim() !== ''
      ? { description: description.trim() }
      : {}),
  }
  try {
    if (action === 'create') {
      let createdId = 0
      service.edit((store) => {
        createdId = store.addResponseSpectrum(definition)
      })
      return { ok: true, kind: 'response-spectrum', action, id: createdId }
    }
    if (targetId === undefined) {
      return { ok: false, error: { code: 'id-invalid', message: '更新反应谱需要正整数 id。', field: 'id' } }
    }
    service.edit((store) => {
      store.updateResponseSpectrum(targetId, definition)
    })
    return { ok: true, kind: 'response-spectrum', action, id: targetId }
  } catch (error) {
    return {
      ok: false,
      error: { code: `${action}-response-spectrum-failed`, message: messageOf(error), field: 'responseSpectrum' },
    }
  }
}

/* ─────────────────────────── 从库导入 ─────────────────────────── */

/** 读当前已登记的库（材料库 / 截面库各自命名空间）。 */
export function librariesSnapshot(registry: LibraryRegistry | undefined): LibrariesSnapshot {
  if (registry === undefined) return { libraries: [] }
  const libraries: LibrarySummary[] = []
  for (const kind of ['material', 'section'] as const) {
    for (const library of registry.list(kind)) {
      libraries.push({
        kind,
        id: library.id,
        label: library.label,
        version: library.version,
        entries: library.list().map((entry) => ({ entryId: entry.entryId, name: entry.name })),
      })
    }
  }
  return { libraries }
}

/**
 * 处理一次"从库导入"。导入走服务面的 `importMaterial` / `importSection`
 * （内部是 `StructModelStore.add*`，可撤销、导入即快照，ADR-0019 §三）。
 */
export function importDefinitionRequest(
  service: DefinitionService,
  payload: unknown,
): ImportResult {
  if (!isRecord(payload)) {
    return { ok: false, error: { code: 'invalid-request', message: '请求体必须是对象。', field: 'body' } }
  }
  const kind = payload['kind']
  if (kind !== 'material' && kind !== 'section') {
    return {
      ok: false,
      error: {
        code: 'kind-invalid',
        message: `kind 必须是 material / section 之一，实际 ${describeValue(kind)}。`,
        field: 'kind',
      },
    }
  }
  const libraryId = payload['libraryId']
  if (!isNonEmptyString(libraryId)) {
    return {
      ok: false,
      error: {
        code: 'library-id-invalid',
        message: 'libraryId 必须是非空字符串（见 GET /api/struct/libraries）。',
        field: 'libraryId',
      },
    }
  }
  const entryId = payload['entryId']
  if (!isNonEmptyString(entryId)) {
    return {
      ok: false,
      error: {
        code: 'entry-id-invalid',
        message: 'entryId 必须是非空字符串（见 GET /api/struct/libraries）。',
        field: 'entryId',
      },
    }
  }

  try {
    const id =
      kind === 'material'
        ? service.importMaterial(libraryId, entryId)
        : service.importSection(libraryId, entryId)
    if (typeof id !== 'string') {
      return {
        ok: false,
        error: {
          code: 'library-import-requires-v8',
          message:
            `结构工作台返回的是 v${'6'} 口径的数字 id（${String(id)}）；v8 的材料 / 截面 id 是字符串，` +
            '把它写进文档会让构件引用悬空。请等结构工作台迁移到 v8 后再从库导入，' +
            '或手工新建材料 / 截面。',
          field: 'kind',
        },
      }
    }
    return { ok: true, kind, id }
  } catch (error) {
    // 服务面的消息已经指出"哪个库没登记、可用的是哪些"，原样透出即可。
    return {
      ok: false,
      error: { code: 'import-failed', message: messageOf(error), field: 'libraryId' },
    }
  }
}

/* ─────────────────────────── 质量源 ─────────────────────────── */

/** 一次质量源编辑的结果。 */
export type MassSourceMutation =
  | {
      readonly ok: true
      readonly kind: 'mass-source'
      readonly action: DefinitionAction
      readonly id: number
    }
  | { readonly ok: false; readonly error: DefinitionError }

/**
 * 处理一次**命名质量源**编辑（create / update / delete）。
 *
 * 与材料 / 截面 / 时程函数同一套入口约定：
 *  - 名字唯一、非空，且不能用 legacy 保留名（`dead` / `dead+live`）；
 *  - 定义内容（自重开关、荷载样式可转质量、附加质量 6 分量）走契约包的
 *    `massSourceDefinitionIssues`——与文档校验 / 派生同一份实现；
 *  - 全部走 `service.edit()`（可撤销 + 发 document-changed + 与求解互斥）。
 *
 * 删除保护：仍被工况的 `spec.massSourceName` 引用时拒绝并点名工况——
 * 级联改回默认质量会让频率悄悄变化，却没有任何提示。
 */
export function massSourceDefinitionRequest(
  service: DefinitionService,
  payload: unknown,
): MassSourceMutation {
  if (!isRecord(payload)) {
    return { ok: false, error: { code: 'invalid-request', message: '请求体必须是对象。', field: 'body' } }
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return {
      ok: false,
      error: {
        code: 'action-invalid',
        message: `action 必须是 create / update / delete 之一，实际 ${describeValue(action)}。`,
        field: 'action',
      },
    }
  }

  const document = currentDocument(service)
  if (!document.ok) return { ok: false, error: document.error }
  const doc = document.document
  const massSources = Array.isArray(doc.massSources) ? doc.massSources : []

  /** 引用了该质量源名的工况。 */
  const referencesOf = (name: string): string[] => {
    const names: string[] = []
    for (const loadCase of doc.loadCases) {
      if (!isRecord(loadCase)) continue
      const spec = isRecord(loadCase.spec) ? loadCase.spec : undefined
      if (spec === undefined) continue
      if (spec['massSourceName'] === name && typeof loadCase.name === 'string') {
        names.push(loadCase.name)
      }
    }
    return names
  }

  if (action === 'delete') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return { ok: false, error: { code: 'id-invalid', message: `删除质量源需要正整数 id，实际 ${describeValue(id)}。`, field: 'id' } }
    }
    const massSource = massSources.find((item) => item.id === id)
    if (massSource === undefined) {
      return {
        ok: false,
        error: { code: 'mass-source-not-found', message: `质量源 id ${id} 不在当前文档中，可能已被删除。`, field: 'id' },
      }
    }
    const references = referencesOf(massSource.name)
    if (references.length > 0) {
      return {
        ok: false,
        error: {
          code: 'mass-source-in-use',
          message:
            `质量源「${massSource.name}」被 ${references.length} 个工况引用` +
            `（${references.map((name) => JSON.stringify(name)).join('、')}），不能删除。` +
            '请先把这些工况改到别的质量源（或改回默认材料密度质量），再删除。',
          field: 'id',
        },
      }
    }
    try {
      service.edit((store) => {
        store.removeMassSource(id)
      })
    } catch (error) {
      return { ok: false, error: { code: 'mass-source-delete-failed', message: messageOf(error), field: 'id' } }
    }
    return { ok: true, kind: 'mass-source', action, id }
  }

  const rawTargetId = action === 'update' ? payload['id'] : undefined
  const targetId = action === 'update' && isEntityId(rawTargetId) ? rawTargetId : undefined
  if (action === 'update' && targetId === undefined) {
    return { ok: false, error: { code: 'id-invalid', message: `更新质量源需要正整数 id，实际 ${describeValue(rawTargetId)}。`, field: 'id' } }
  }
  const existing = targetId === undefined ? undefined : massSources.find((item) => item.id === targetId)
  if (action === 'update' && existing === undefined) {
    return { ok: false, error: { code: 'mass-source-not-found', message: `质量源 id ${describeValue(targetId)} 不在当前文档中，可能已被删除。`, field: 'id' } }
  }

  const raw = payload['massSource']
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'mass-source-invalid',
        message: '缺少 massSource 对象：请求体应形如 {"action":"create","massSource":{...}}。',
        field: 'massSource',
      },
    }
  }
  const name = isNonEmptyString(raw['name']) ? raw['name'].trim() : ''
  if (name === '') {
    return { ok: false, error: { code: 'mass-source-name-invalid', message: '质量源名称不能为空。', field: 'massSource.name' } }
  }
  if (massSources.some((item) => item.id !== existing?.id && item.name.trim() === name)) {
    return {
      ok: false,
      error: {
        code: 'mass-source-name-duplicate',
        message: `质量源名称「${name}」已存在，请换一个名字（工况按名字引用质量源，重名无法区分）。`,
        field: 'massSource.name',
      },
    }
  }

  // 单条定义内容：与文档校验 / 派生同一份实现。上下文的样式 / 构件来自当前文档。
  const patternByName = new Map<string, LoadPatternV7>()
  for (const pattern of doc.patterns) {
    if (!patternByName.has(pattern.name)) patternByName.set(pattern.name, pattern)
  }
  const memberIds = new Set(doc.members.map((member) => member.id))
  const issues = massSourceDefinitionIssues(
    { ...raw, id: existing?.id ?? 0 },
    `质量源 ${JSON.stringify(name)}`,
    'massSource',
    { patternByName, memberIds },
  )
  const firstIssue = issues[0]
  if (firstIssue !== undefined) {
    return { ok: false, error: { code: firstIssue.code, message: firstIssue.message, field: firstIssue.field } }
  }

  // 规范化形状：只写用户真正给出的字段（缺省语义保持在文档层）。
  const definition: Omit<MassSourceDef, 'id'> = {
    name,
    ...(typeof raw['selfWeight'] === 'boolean' ? { selfWeight: raw['selfWeight'] } : {}),
    ...(Array.isArray(raw['loadPatterns'])
      ? {
          loadPatterns: raw['loadPatterns'].map((entry) => {
            const ref = entry as { readonly pattern: string; readonly factor?: number }
            return ref.factor === undefined
              ? { pattern: ref.pattern }
              : { pattern: ref.pattern, factor: ref.factor }
          }),
        }
      : {}),
    ...(Array.isArray(raw['addedMasses'])
      ? {
          addedMasses: raw['addedMasses'].map((entry) => {
            const mass = entry as {
              readonly target: { readonly member: number; readonly end: 'i' | 'j' }
              readonly components: readonly number[]
            }
            // 断言说明：massSourceDefinitionIssues 已确认 components 是长度 6
            // 的有限数数组；这里只做形状拷贝。
            return {
              target: { member: mass.target.member, end: mass.target.end },
              components: [
                mass.components[0]!,
                mass.components[1]!,
                mass.components[2]!,
                mass.components[3]!,
                mass.components[4]!,
                mass.components[5]!,
              ] as const,
            }
          }),
        }
      : {}),
  }

  try {
    if (action === 'create') {
      let createdId = 0
      service.edit((store) => {
        createdId = store.addMassSource(definition)
      })
      return { ok: true, kind: 'mass-source', action, id: createdId }
    }
    if (targetId === undefined) {
      return { ok: false, error: { code: 'id-invalid', message: '更新质量源需要正整数 id。', field: 'id' } }
    }
    service.edit((store) => {
      store.updateMassSource(targetId, definition)
    })
    return { ok: true, kind: 'mass-source', action, id: targetId }
  } catch (error) {
    return {
      ok: false,
      error: { code: `${action}-mass-source-failed`, message: messageOf(error), field: 'massSource' },
    }
  }
}
