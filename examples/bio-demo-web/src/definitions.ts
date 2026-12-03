/**
 * 材料 / 截面**定义**的编辑端点：与 HTTP 无关的纯函数。
 *
 * 界面现在能改"构件引用哪个定义"，但改不了定义本身（材料的 `E`、截面的
 * `b×h`）。本文件把那份能力做成三个可测试的函数，HTTP 层只负责解析请求体、
 * 把 `{ ok:false, error }` 翻成 400（见 `server.ts`）：
 *
 * ```
 * GET  /api/struct/definitions         → definitionsSnapshot()
 * POST /api/struct/definitions/material → materialDefinitionRequest()
 * POST /api/struct/definitions/section  → sectionDefinitionRequest()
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
  MATERIAL_KINDS,
  SECTION_SHAPE_KINDS,
  createBuiltinSectionShapeRegistry,
  inspectTimeFunctionWaveform,
  isFrameSectionDefinition,
  massSourceDefinitionIssues,
  responseSpectrumDefinitionIssues,
  responseSpectrumReferenceNames,
} from '@building-in-one/bio-struct-analysis'
import type {
  LibraryRegistry,
  LoadPatternV7,
  MassSourceDef,
  MaterialDef,
  MaterialKind,
  ProjectDocumentV7,
  ResponseSpectrumDef,
  FrameSectionDef,
  SectionCategory,
  SectionParamSpec,
  SurfaceSectionDef,
  SectionShape,
  TimeFunction,
  TimeFunctionWaveform,
} from '@building-in-one/bio-struct-analysis'
import type { StructModelStore } from '@building-in-one/bio-struct-model'

/**
 * 本模块**真正用到**的服务面（`ctx.structAnalysis` 与测试替身都满足）。
 *
 * 不直接声明 `StructAnalysisService`：端点只关心"读文档 / 走编辑事务 / 从库导入"
 * 四件事，依赖整张服务面会让测试必须伪造三十个用不到的方法，也会把 UI 端点
 * 与编排层的演进绑死。窄接口是结构兼容的，服务面可以直接传进来。
 */
export interface DefinitionService {
  /** 当前文档的 **v7** 形状（joints 一等实体，深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocumentV7
  /** 一次可撤销编辑；回调里抛错时不吞异常。 */
  edit(mutate: (store: StructModelStore) => void): void
  /** 从材料库导入，返回新实体 id（ADR-0019）。 */
  importMaterial(libraryId: string, entryId: string): number
  /** 从截面库导入，返回新实体 id（ADR-0019）。 */
  importSection(libraryId: string, entryId: string): number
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
      readonly id: number
    }
  | { readonly ok: false; readonly error: DefinitionError }

/** 定义的使用计数（键是定义 id 的字符串形式：JSON 对象的键只能是字符串）。 */
export interface DefinitionUsage {
  readonly materials: Readonly<Record<string, number>>
  /** 框架截面被框架构件引用的次数（键是 id 的字符串形式）。 */
  readonly frameSections: Readonly<Record<string, number>>
  /** 面截面被面构件引用的次数（键是 id 的字符串形式）。 */
  readonly surfaceSections: Readonly<Record<string, number>>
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
  readonly materials: readonly MaterialDef[]
  /**
   * 框架截面（梁柱用）与面截面（壳/板/膜/只导荷用）是**两个独立集合**
   * （ADR-0045）：对话框与模型树按两个入口展示，编辑时不能跨类。
   */
  readonly frameSections: readonly FrameSectionDef[]
  readonly surfaceSections: readonly SurfaceSectionDef[]
  /** 时程函数（SAP2000 风格的波形定义）；旧文档没有它 → 空数组。 */
  readonly timeFunctions: readonly TimeFunction[]
  /** 命名质量源（模态 / 时程 / 反应谱）；旧文档没有它 → 空数组。 */
  readonly massSources: readonly MassSourceDef[]
  /** 命名反应谱库；旧文档没有它 → 空数组（内联谱由打开路径迁移）。 */
  readonly responseSpectra: readonly ResponseSpectrumDef[]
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
  | { readonly ok: true; readonly kind: DefinitionKind; readonly id: number }
  | { readonly ok: false; readonly error: DefinitionError }

/* ────────────────────────────── 小工具 ────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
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
): { readonly ok: true; readonly document: ProjectDocumentV7 } | { readonly ok: false; readonly error: DefinitionError } {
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
 * 按构件引用统计每个定义的使用次数。
 *
 * 只看 `members[].materialId` / `.sectionId`（文档层的引用关系），
 * **不沿用任何缓存**：定义被改后计数不变、被删/新建时清单要跟着变，
 * 现算一次是 O(构件数)，比维护一致性便宜得多。
 */
export function definitionUsage(document: ProjectDocumentV7): DefinitionUsage {
  const materials: Record<string, number> = {}
  const frameSections: Record<string, number> = {}
  const surfaceSections: Record<string, number> = {}
  for (const member of document.members) {
    const materialId = member.materialId
    if (isEntityId(materialId)) {
      const key = String(materialId)
      materials[key] = (materials[key] ?? 0) + 1
    }
    const sectionId = member.sectionId
    if (!isEntityId(sectionId)) continue
    // 按构件类别归到对应集合：框架构件只可能引用框架截面，面构件只可能引用
    // 面截面（ADR-0045）。solid 没有截面，不计入任何一侧。
    const key = String(sectionId)
    if (member.kind === 'frame') frameSections[key] = (frameSections[key] ?? 0) + 1
    else if (member.kind === 'surface') surfaceSections[key] = (surfaceSections[key] ?? 0) + 1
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
  return { materials, frameSections, surfaceSections, functions, massSources, responseSpectra }
}

/** 读一次定义快照（材料 / 截面 / 使用计数）。 */
export function definitionsSnapshot(service: DefinitionService): DefinitionsSnapshot {
  const document = service.document()
  return {
    materials: document.materials,
    frameSections: document.frameSections,
    surfaceSections: document.surfaceSections,
    timeFunctions: Array.isArray(document.timeFunctions) ? document.timeFunctions : [],
    massSources: Array.isArray(document.massSources) ? document.massSources : [],
    responseSpectra: Array.isArray(document.responseSpectra) ? document.responseSpectra : [],
    usage: definitionUsage(document),
  }
}

/* ─────────────────────────── 材料 ─────────────────────────── */

/** 解析 `material` 对象并校验物理量；失败返回第一条可操作错误。 */
function parseMaterialDefinition(
  raw: unknown,
  existing: readonly MaterialDef[],
  selfId: number | undefined,
): { readonly ok: true; readonly value: Omit<MaterialDef, 'id'> } | { readonly ok: false; readonly error: DefinitionError } {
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

  const kind = raw['kind']
  if (typeof kind !== 'string' || !(MATERIAL_KINDS as readonly string[]).includes(kind)) {
    return {
      ok: false,
      error: {
        code: 'material-kind-invalid',
        message: `材料种类必须是 ${MATERIAL_KINDS.join(' / ')} 之一，实际 ${describeValue(kind)}。`,
        field: 'material.kind',
      },
    }
  }

  const E = raw['E']
  if (!isPositiveFinite(E)) {
    return {
      ok: false,
      error: {
        code: 'material-E-invalid',
        message: `弹性模量 E 必填且必须为正（Pa），实际 ${describeValue(E)}。`,
        field: 'material.E',
      },
    }
  }

  const nu = raw['nu']
  if (nu !== undefined && nu !== null) {
    if (typeof nu !== 'number' || !Number.isFinite(nu) || nu <= 0 || nu >= 0.5) {
      return {
        ok: false,
        error: {
          code: 'material-nu-invalid',
          message: `泊松比 ν 必须在 (0, 0.5) 之间，实际 ${describeValue(nu)}。`,
          field: 'material.nu',
        },
      }
    }
  }

  const density = raw['density']
  if (density !== undefined && density !== null && !isPositiveFinite(density)) {
    return {
      ok: false,
      error: {
        code: 'material-density-invalid',
        message: `密度 ρ 必须为正（kg/m³），实际 ${describeValue(density)}。`,
        field: 'material.density',
      },
    }
  }

  const alphaT = raw['alphaT']
  if (alphaT !== undefined && alphaT !== null && !isPositiveFinite(alphaT)) {
    return {
      ok: false,
      error: {
        code: 'material-alphaT-invalid',
        message: `线膨胀系数 αT 必须为正（1/K），实际 ${describeValue(alphaT)}。`,
        field: 'material.alphaT',
      },
    }
  }

  const fy = raw['fy']
  if (fy !== undefined && fy !== null && !isPositiveFinite(fy)) {
    return {
      ok: false,
      error: {
        code: 'material-fy-invalid',
        message: `屈服强度 fy 必须为正（Pa，界面按 MPa 输入），实际 ${describeValue(fy)}。`,
        field: 'material.fy',
      },
    }
  }
  const hardening = raw['hardening']
  if (
    hardening !== undefined &&
    hardening !== null &&
    (typeof hardening !== 'number' || !Number.isFinite(hardening) || hardening < 0)
  ) {
    return {
      ok: false,
      error: {
        code: 'material-hardening-invalid',
        message: `等向硬化模量 hardening 必须是有限的非负数（Pa，缺省 0 = 理想塑性），` +
          `实际 ${describeValue(hardening)}。`,
        field: 'material.hardening',
      },
    }
  }

  return {
    ok: true,
    value: {
      name,
      kind: kind as MaterialKind,
      E,
      ...(nu === undefined || nu === null ? {} : { nu }),
      ...(density === undefined || density === null ? {} : { density }),
      ...(alphaT === undefined || alphaT === null ? {} : { alphaT }),
      ...(fy === undefined || fy === null ? {} : { fy }),
      ...(hardening === undefined || hardening === null ? {} : { hardening }),
    },
  }
}

/**
 * 处理一次材料定义编辑（create / update / delete）。
 *
 * 名称唯一、物理量合法、被引用时拒绝删除；成功时返回文档内 id
 * （create 是新 id，update/delete 是传入的 id）。
 */
export function materialDefinitionRequest(
  service: DefinitionService,
  payload: unknown,
): DefinitionMutation {
  if (!isRecord(payload)) {
    return fail('invalid-request', '请求体必须是对象。', 'body')
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return fail(
      'action-invalid',
      `action 必须是 create / update / delete 之一，实际 ${describeValue(action)}。`,
      'action',
    )
  }

  const document = currentDocument(service)
  if (!document.ok) return { ok: false, error: document.error }
  const materials = document.document.materials

  if (action === 'delete') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail('id-invalid', `删除材料需要正整数 id，实际 ${describeValue(id)}。`, 'id')
    }
    const material = materials.find((item) => item.id === id)
    if (material === undefined) {
      return fail('material-not-found', `材料 id ${id} 不在当前文档中，可能已被删除。`, 'id')
    }
    const references = document.document.members.filter((member) => member.materialId === id)
    if (references.length > 0) {
      return fail(
        'definition-in-use',
        `材料 ${material.name} 被 ${references.length} 根构件引用，不能删除。` +
          '请先把这些构件的材料改到别的定义，再删除。',
        'id',
      )
    }
    try {
      service.edit((store) => {
        store.removeMaterial(id)
      })
    } catch (error) {
      return fail('material-delete-failed', messageOf(error), 'id')
    }
    return { ok: true, kind: 'material', action, id }
  }

  // 先收窄再落到 `number | undefined`：`action === 'update'` 与 id 校验写在同一个
  // `&&` 里时，TS 不会把 `payload['id']`（unknown）收窄到 number。
  const rawTargetId = action === 'update' ? payload['id'] : undefined
  const targetId = action === 'update' && isEntityId(rawTargetId) ? rawTargetId : undefined
  if (action === 'update' && targetId === undefined) {
    return fail('id-invalid', `更新材料需要正整数 id，实际 ${describeValue(rawTargetId)}。`, 'id')
  }
  const existingMaterial =
    targetId === undefined ? undefined : materials.find((item) => item.id === targetId)
  if (action === 'update' && existingMaterial === undefined) {
    return fail('material-not-found', `材料 id ${describeValue(targetId)} 不在当前文档中，可能已被删除。`, 'id')
  }

  const parsed = parseMaterialDefinition(payload['material'], materials, targetId)
  if (!parsed.ok) return { ok: false, error: parsed.error }

  // 来源只做溯源：新建记为手工填写；更新时**保留**原来源（库导入的材料被手工
  // 改过之后，仍应看得出它从哪来）。客户端提交的 origin 一律忽略——否则
  // 任意请求都能伪造"这条数据来自某个库"。
  const origin =
    action === 'update' ? existingMaterial?.origin : ({ kind: 'manual' } as const)

  const definition: Omit<MaterialDef, 'id'> = {
    ...parsed.value,
    ...(origin === undefined ? {} : { origin }),
  }

  try {
    if (action === 'create') {
      let createdId = 0
      service.edit((store) => {
        createdId = store.addMaterial(definition)
      })
      return { ok: true, kind: 'material', action, id: createdId }
    }
    if (targetId === undefined) {
      // `update` 的 id 已在上面校验过；这里是给类型系统的显式出口，
      // 顺带保证将来改动分支时不会把 `undefined` 写进 store。
      return fail('id-invalid', '更新材料需要正整数 id。', 'id')
    }
    service.edit((store) => {
      store.updateMaterial(targetId, definition)
    })
    return { ok: true, kind: 'material', action, id: targetId }
  } catch (error) {
    return fail(`${action}-material-failed`, messageOf(error), 'material')
  }
}

/* ─────────────────────────── 截面 ─────────────────────────── */

/** 内置形状注册表：参数表与 `compute()` 的唯一来源（与派生层同一份）。 */
const SECTION_SHAPES = createBuiltinSectionShapeRegistry()

/** 板 / 墙截面的壳厚参数键（见 `SectionDef.params` 的说明）。 */
const SHELL_THICKNESS_PARAM = 'thickness'

/**
 * 校验**框架截面**的形状参数（键集、必填、正值），再用形状公式算一次。
 *
 * `compute()` 抛错是**几何不成立**（腹板净高 ≤ 0、圆管内径 < 0……），
 * 与"参数漏填"一样都是 400：不拦会把一个算不出来的截面写进文档，
 * 直到下一次派生才炸，而那时用户已经找不到是哪次编辑造成的。
 *
 * 面截面不经过本函数：它只有 `params.thickness`，由
 * {@link surfaceSectionParams} 单独校验（ADR-0045 把两类截面拆成独立资源）。
 */
function validateSectionParams(
  shape: SectionShape,
  raw: unknown,
): { readonly ok: true; readonly params: Readonly<Record<string, number>> } | { readonly ok: false; readonly error: DefinitionError } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'section-params-invalid',
        message: '缺少 section.params 对象：形状参数必须以 { "b": 0.3, "h": 0.6 } 的形式给出（单位米）。',
        field: 'section.params',
      },
    }
  }

  const spec = SECTION_SHAPES.get(shape)
  if (spec === undefined) {
    return {
      ok: false,
      error: {
        code: 'section-shape-unsupported',
        message: `形状 ${describeValue(shape)} 没有内置公式，无法校验参数。` +
          `可编辑的形状：${SECTION_SHAPE_KINDS.join(' / ')}。`,
        field: 'section.shape',
      },
    }
  }

  const params: Record<string, number> = {}
  // 断言只为拿到 `[键, 参数元数据]` 的元组类型：`Object.entries` 在
  // `noUncheckedIndexedAccess` 下会退化成 `[string, unknown][]`，而
  // `SectionShapeSpec.params` 的每个值都是 `SectionParamSpec`（契约保证）。
  for (const [key, meta] of Object.entries(spec.params) as [string, SectionParamSpec][]) {
    const value = raw[key]
    if (value === undefined || value === null) {
      if (meta.required) {
        return {
          ok: false,
          error: {
            code: 'section-param-missing',
            message: `截面形状 ${shape}（${spec.label}）的参数「${meta.label}」必填（${meta.unit}）。`,
            field: `section.params.${key}`,
          },
        }
      }
      continue
    }
    if (!isPositiveFinite(value)) {
      return {
        ok: false,
        error: {
          code: 'section-param-invalid',
          message: `参数「${meta.label}」必须为正（${meta.unit}），实际 ${describeValue(value)}。`,
          field: `section.params.${key}`,
        },
      }
    }
    params[key] = value
  }

  // 未知键很可能是拼写错误（`t_w` 不会被公式读到，截面会按缺省值算）。
  // 显式拒绝，别让用户以为它生效了。`thickness` 属于**面截面**：出现在框架
  // 截面里说明用错了入口，点名改法而不是静默忽略。
  const known = new Set(Object.keys(spec.params))
  for (const key of Object.keys(raw)) {
    if (known.has(key)) continue
    return {
      ok: false,
      error: {
        code: 'section-param-unknown',
        message:
          key === SHELL_THICKNESS_PARAM
            ? `框架截面不接受 ${SHELL_THICKNESS_PARAM}：面厚度请用「面截面」入口新建 / 编辑（两类截面不能混用）。`
            : `截面形状 ${spec.label} 没有参数「${key}」。可用参数：${Object.keys(spec.params).join(' / ')}。`,
        field: `section.params.${key}`,
      },
    }
  }

  try {
    const computed = spec.compute(params)
    if (
      !isPositiveFinite(computed.A) ||
      !isPositiveFinite(computed.Iu) ||
      !isPositiveFinite(computed.Iv) ||
      !isPositiveFinite(computed.J)
    ) {
      return {
        ok: false,
        error: {
          code: 'section-properties-invalid',
          message:
            `截面形状 ${spec.label} 算出的特性不是正的有限数（A/Iu/Iv/J），` +
            '请检查尺寸是否合理。',
          field: 'section.params',
        },
      }
    }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'section-geometry-invalid',
        message: `截面参数不成立：${messageOf(error)}`,
        field: 'section.params',
      },
    }
  }

  return { ok: true, params }
}

/**
 * 校验**面截面**的参数：只有 `params.thickness`（米，正的有限数）。
 *
 * 面截面没有形状、没有特性（ADR-0045）：膜刚度 E·t、弯曲刚度
 * E·t³/(12(1−ν²)) 只需要厚度。任何额外的键一律拒绝——静默接受会让用户以为
 * 自己填的 b/h 参与了计算。
 */
function surfaceSectionParams(
  raw: unknown,
): { readonly ok: true; readonly params: Readonly<Record<string, number>> } | { readonly ok: false; readonly error: DefinitionError } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'section-params-invalid',
        message: '缺少 section.params 对象：面厚度必须以 { "thickness": 0.15 } 的形式给出（单位米）。',
        field: 'section.params',
      },
    }
  }
  const thickness = raw[SHELL_THICKNESS_PARAM]
  if (thickness === undefined || thickness === null) {
    return {
      ok: false,
      error: {
        code: 'section-thickness-missing',
        message:
          '面截面必须有厚度（params.thickness，单位米，必须为正）；' +
          '壳只用厚度算膜刚度 E·t 与弯曲刚度 E·t³/(12(1−ν²))。',
        field: `section.params.${SHELL_THICKNESS_PARAM}`,
      },
    }
  }
  if (!isPositiveFinite(thickness)) {
    return {
      ok: false,
      error: {
        code: 'section-thickness-invalid',
        message: `面截面厚度 ${SHELL_THICKNESS_PARAM} 必须为正（m），实际 ${describeValue(thickness)}。`,
        field: `section.params.${SHELL_THICKNESS_PARAM}`,
      },
    }
  }
  const extra = Object.keys(raw).filter((key) => key !== SHELL_THICKNESS_PARAM)
  if (extra.length > 0) {
    return {
      ok: false,
      error: {
        code: 'section-param-unknown',
        message:
          `面截面只接受 ${SHELL_THICKNESS_PARAM}，收到 ${extra.join(' / ')}；` +
          '需要按形状尺寸计算刚度请用「框架截面」入口。',
        field: `section.params.${extra[0] ?? ''}`,
      },
    }
  }
  return { ok: true, params: { [SHELL_THICKNESS_PARAM]: thickness } }
}

/**
 * 处理一次**截面定义**编辑（create / update / delete）。
 *
 * `category` 由调用方（端点的两个资源）决定，而不是从请求体里猜：
 *  - `frame`：形状 + 参数（或保留显式 features）→ 写 `frameSections`；
 *  - `surface`：只有 `params.thickness` → 写 `surfaceSections`。
 *
 * 编辑**不能跨类**：更新时 id 只在对应集合里找，找不到就是 `section-not-found`；
 * 所以"把面截面改成框架截面"不是一个编辑动作，而是删掉一条、新建另一条。
 *
 * 参数表与公式来自 `section-shapes.ts`（不在这里复制形状清单）；显式给定的
 * `properties` / `outline` / `parts` 属于本端点之外的编辑形态：
 *
 *  - `properties`：几何改了之后旧的显式特性会与 `params` 矛盾，所以本端点
 *    **不写** `properties`，让派生按公式算——这正是对话框预览的数字；
 *    更新时若几何未变，保留原 `properties`（例如只改名字，不应让型钢表的
 *    精确值悄悄退回公式近似）；
 *  - `outline` / `parts`：多边形与组合截面需要它们，对话框不编辑，因此
 *    本端点拒绝这两种形状（错误指出改由文档层编辑），避免写出一张空壳。
 */
export function sectionDefinitionRequest(
  service: DefinitionService,
  category: SectionCategory,
  payload: unknown,
): DefinitionMutation {
  if (!isRecord(payload)) {
    return fail('invalid-request', '请求体必须是对象。', 'body')
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return fail(
      'action-invalid',
      `action 必须是 create / update / delete 之一，实际 ${describeValue(action)}。`,
      'action',
    )
  }

  const document = currentDocument(service)
  if (!document.ok) return { ok: false, error: document.error }
  const frameSections = document.document.frameSections
  const surfaceSections = document.document.surfaceSections
  const sections = category === 'frame' ? frameSections : surfaceSections
  const categoryLabel = category === 'frame' ? '框架截面' : '面截面'

  if (action === 'delete') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail('id-invalid', `删除截面需要正整数 id，实际 ${describeValue(id)}。`, 'id')
    }
    const section = sections.find((item) => item.id === id)
    if (section === undefined) {
      return fail(
        'section-not-found',
        `${categoryLabel} id ${id} 不在当前文档中（可能已删除，或它是另一类截面）。`,
        'id',
      )
    }
    // 只查**同类**构件的引用：框架截面只看框架构件，面截面只看面构件。
    const references = document.document.members.filter(
      (member) =>
        member.sectionId === id &&
        ((category === 'frame' && member.kind === 'frame') ||
          (category === 'surface' && member.kind === 'surface')),
    )
    if (references.length > 0) {
      return fail(
        'definition-in-use',
        `${categoryLabel} ${section.name} 被 ${references.length} 根构件引用，不能删除。` +
          '请先把这些构件的截面改到别的定义，再删除。',
        'id',
      )
    }
    try {
      service.edit((store) => {
        if (category === 'frame') store.removeFrameSection(id)
        else store.removeSurfaceSection(id)
      })
    } catch (error) {
      return fail('section-delete-failed', messageOf(error), 'id')
    }
    return { ok: true, kind: 'section', action, id }
  }

  const rawTargetId = action === 'update' ? payload['id'] : undefined
  const targetId = action === 'update' && isEntityId(rawTargetId) ? rawTargetId : undefined
  if (action === 'update' && targetId === undefined) {
    return fail('id-invalid', `更新截面需要正整数 id，实际 ${describeValue(rawTargetId)}。`, 'id')
  }
  const existing = targetId === undefined ? undefined : sections.find((item) => item.id === targetId)
  if (action === 'update' && existing === undefined) {
    return fail(
      'section-not-found',
      `${categoryLabel} id ${describeValue(targetId)} 不在当前文档中（可能已删除，或它是另一类截面）。`,
      'id',
    )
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

  // ── 面截面：只有厚度 ────────────────────────────────────────────
  if (category === 'surface') {
    const checkedSurface = surfaceSectionParams(raw['params'])
    if (!checkedSurface.ok) return { ok: false, error: checkedSurface.error }
    const definition: Omit<SurfaceSectionDef, 'id'> = {
      name,
      params: checkedSurface.params,
      ...(existing?.origin === undefined ? {} : { origin: existing.origin }),
    }
    try {
      if (action === 'create') {
        let createdId = 0
        service.edit((store) => {
          createdId = store.addSurfaceSection(definition)
        })
        return { ok: true, kind: 'section', action, id: createdId }
      }
      if (targetId === undefined) {
        return fail('id-invalid', '更新面截面需要正整数 id。', 'id')
      }
      service.edit((store) => {
        store.updateSurfaceSection(targetId, definition)
      })
      return { ok: true, kind: 'section', action, id: targetId }
    } catch (error) {
      return fail(`${action}-section-failed`, messageOf(error), 'section')
    }
  }

  // ── 框架截面：形状 + 参数 ──────────────────────────────────────
  const shape = raw['shape']
  if (typeof shape !== 'string' || !(SECTION_SHAPE_KINDS as readonly string[]).includes(shape)) {
    return fail(
      'section-shape-invalid',
      `截面形状必须是 ${SECTION_SHAPE_KINDS.join(' / ')} 之一，实际 ${describeValue(shape)}。` +
        '（多边形与组合截面需要轮廓/分区数据，不在这里编辑。）',
      'section.shape',
    )
  }
  // `SECTION_SHAPE_KINDS` 的成员与 `SectionShape` 联合类型逐一对应（见
  // `section-shapes.ts` 的说明），上面的 includes 已经把拼错的形状挡掉了。
  const shapeKind = shape as SectionShape

  const checked = validateSectionParams(shapeKind, raw['params'])
  if (!checked.ok) return { ok: false, error: checked.error }

  // 更新时的既有定义一定是框架截面（`sections` 就是 frameSections 这一侧）；
  // 但数组元素的静态类型是联合，显式取 `shape` 收窄，避免把面截面当成框架截面。
  const existingFrame: FrameSectionDef | undefined =
    existing !== undefined && isFrameSectionDefinition(existing) ? existing : undefined
  const geometryUnchanged =
    existingFrame !== undefined &&
    existingFrame.shape === shapeKind &&
    sameParams(existingFrame.params, checked.params)

  const definition: Omit<FrameSectionDef, 'id'> = {
    name,
    shape: shapeKind,
    params: checked.params,
    // 几何没变（例如只改名字）时保留显式特性：库导入的型钢表值可能比名义尺寸
    // 公式更精确，不该因为一次改名悄悄退回近似值。
    ...(geometryUnchanged && existingFrame.properties !== undefined
      ? { properties: existingFrame.properties }
      : {}),
    ...(geometryUnchanged && existingFrame.principalAngle !== undefined
      ? { principalAngle: existingFrame.principalAngle }
      : {}),
    ...(existing?.origin === undefined ? {} : { origin: existing.origin }),
  }

  try {
    if (action === 'create') {
      let createdId = 0
      service.edit((store) => {
        createdId = store.addFrameSection(definition)
      })
      return { ok: true, kind: 'section', action, id: createdId }
    }
    if (targetId === undefined) {
      // `update` 的 id 已在上面校验过；显式出口保证不会把 undefined 写进 store。
      return fail('id-invalid', '更新截面需要正整数 id。', 'id')
    }
    service.edit((store) => {
      store.updateFrameSection(targetId, definition)
    })
    return { ok: true, kind: 'section', action, id: targetId }
  } catch (error) {
    return fail(`${action}-section-failed`, messageOf(error), 'section')
  }
}

/**
 * 两个参数表在**几何意义上**是否相同（形状公式只看这些键）。
 *
 * 用键排序后的比较而不是 `JSON.stringify` 原样比较：对象字面量的键序在两次
 * 请求之间不保证一致，键序不同不该被当成"几何变了"。
 */
function sameParams(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const key of keys) {
    if (left[key] !== right[key]) return false
  }
  return true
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
