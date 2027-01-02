/**
 * 结构构件材料体积 / 质量的**只读派生核心**（原 ADR-0086 能力，已并入工程量统计）。
 *
 * ## 为什么集中在这一个纯函数里
 *
 * HTTP、AI 工具、CSV 导出与对话框都共用同一份 `summary / details / skipped`；
 * 任何一处另算都会让"同一个模型出现两套数字"。本模块不读写宿主状态、不依赖
 * 求解结果、不检查模型锁，只消费当前文档 `ProjectDocumentV8`。
 *
 * ## 几何与材料口径
 *
 * - 截面几何复用 `@building-in-one/bio-struct-model` 的 `partGeometry`
 *   （与派生 / 规范插件同一套形状公式与材料 part 拆分），不另写截面公式；
 * - 面面积/退化判定复用 `@building-in-one/bio-struct-analysis` 的
 *   `inspectSurface`（Newell 面积，与派生同口径）；体块体积复用
 *   `solidSignedVolume` / `solidVolumeIssue`；
 * - 杆件按构件实际几何长度计算；`interiorJoints` / `segments` / `taperSegments`
 *   是分析离散，不参与计数；变截面（`taper`）按桩号间实际截面分布积分（线性
 *   尺寸插值用 Simpson 精确积分，阶梯截面取区间下侧桩号截面）；
 * - 质量唯一来源是文档 `material.elastic.density`（v8：kN/m³），
 *   `质量(t) = 体积(m³) × 重度(kN/m³) ÷ 9.80665`；重度缺失/非法时体积仍展示，
 *   质量标为不可用并进入 `skipped`（`partial: true`），不按 0 静默。
 *
 * 本模块对畸形文档不抛异常：缺字段、未知形状、缺 joint、坏几何都转成结构化
 * `skipped`（AGENTS.md §3.3）。
 */

import {
  NODE_SNAP_TOLERANCE,
  STANDARD_GRAVITY,
  STRUCT_MATERIAL_KINDS,
  canonicalizeIr,
  inspectSurface,
  nodeKey,
  solidSignedVolume,
  solidVolumeIssue,
} from '@building-in-one/bio-struct-analysis'
import type {
  CableSection,
  FrameSection,
  Point3,
  ProjectDocumentV8,
  SectionPart,
  SolidSection,
  StructMaterialKind,
  SurfaceSection,
  TubePart,
} from '@building-in-one/bio-struct-analysis'
import { partGeometry } from '@building-in-one/bio-struct-model'

/* ────────────────────────────── 对外类型 ────────────────────────────── */

/** 首版计入的构件种类（link 是连接刚度抽象，不计入）。 */
export const MATERIAL_TAKEOFF_MEMBER_KINDS = ['frame', 'surface', 'solid', 'cable'] as const
export type MaterialTakeoffMemberKind = (typeof MATERIAL_TAKEOFF_MEMBER_KINDS)[number]

/** 明细工具的缺省/最大结果条数（HTTP 与 UI 不分页，工具避免把整模型塞给模型）。 */
export const MATERIAL_TAKEOFF_DETAIL_LIMIT_DEFAULT = 200
export const MATERIAL_TAKEOFF_DETAIL_LIMIT_MAX = 5000

/** 结构化过滤条件（只允许单个组；多组成员不会被重复求和）。 */
export interface MaterialTakeoffFilters {
  readonly memberKind?: MaterialTakeoffMemberKind
  readonly materialKind?: StructMaterialKind
  readonly sectionId?: string
  readonly groupId?: number
}

export interface MaterialTakeoffIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

export interface MaterialTakeoffSummaryRow {
  readonly materialId: string
  readonly materialName: string
  readonly materialKind: StructMaterialKind
  readonly density: number | null
  readonly massAvailable: boolean
  readonly volume: number
  readonly mass: number | null
  /** 贡献构件数（按唯一构件 id 计；组合截面会为多个材料各贡献一次）。 */
  readonly memberCount: number
  /** 该材料对应的明细行数（part 数 / 变截面构件一行）。 */
  readonly partCount: number
}

export interface MaterialTakeoffDetailRow {
  readonly memberId: number
  readonly memberName: string
  readonly memberKind: MaterialTakeoffMemberKind
  readonly sectionId: string
  /** 变截面可能引用多条截面；非变截面就是 `[sectionId]`。 */
  readonly sectionIds: readonly string[]
  readonly sectionName: string
  readonly partId: string
  readonly partRole: string
  readonly materialId: string
  readonly materialName: string
  readonly materialKind: StructMaterialKind
  readonly density: number | null
  readonly massAvailable: boolean
  /** 杆件/索的长度（m）；面/体块为 null。 */
  readonly length: number | null
  /** 面的几何面积（m²）或杆件 part 截面面积（m²）；体块/变截面为 null。 */
  readonly area: number | null
  readonly volume: number
  readonly mass: number | null
  readonly groupIds: readonly number[]
  readonly groupNames: readonly string[]
}

export interface MaterialTakeoffSkipped {
  readonly code: string
  readonly message: string
  readonly severity: 'warning' | 'error'
  /** true = 体积已计入但质量等字段不完整（例如缺重度）。 */
  readonly partial: boolean
  readonly memberId?: number
  readonly memberName?: string
  readonly memberKind?: MaterialTakeoffMemberKind
  readonly sectionId?: string
  readonly partId?: string
  readonly materialId?: string
  readonly materialKind?: StructMaterialKind
  readonly groupIds?: readonly number[]
}

export interface MaterialTakeoffFacets {
  readonly memberKinds: readonly MaterialTakeoffMemberKind[]
  readonly materialKinds: readonly StructMaterialKind[]
  readonly sections: readonly {
    readonly id: string
    readonly name: string
    readonly kind: 'frame' | 'surface' | 'solid' | 'cable'
  }[]
  readonly groups: readonly {
    readonly id: number
    readonly name: string
    readonly memberCount: number
  }[]
}

export interface MaterialTakeoffMeta {
  readonly documentGuid: string
  readonly documentName: string
  readonly revision: number | null
  readonly documentHash: string
  readonly generatedAt: string
  readonly units: {
    readonly length: 'm'
    readonly area: 'm2'
    readonly volume: 'm3'
    readonly mass: 't'
    readonly density: 'kN/m3'
    readonly massFormula: string
  }
  readonly filters: MaterialTakeoffFilters
  readonly scope: {
    readonly included: readonly string[]
    readonly excluded: readonly string[]
    readonly notes: readonly string[]
  }
  readonly counts: {
    readonly summaryRows: number
    readonly detailRows: number
    readonly skipped: number
    readonly members: number
  }
}

export interface MaterialTakeoffResult {
  readonly summary: readonly MaterialTakeoffSummaryRow[]
  readonly details: readonly MaterialTakeoffDetailRow[]
  readonly skipped: readonly MaterialTakeoffSkipped[]
  readonly meta: MaterialTakeoffMeta
  readonly facets: MaterialTakeoffFacets
}

export interface MaterialTakeoffOptions {
  readonly filters?: MaterialTakeoffFilters
  readonly revision?: number | null
  readonly generatedAt?: string
}

export type MaterialTakeoffOutcome =
  | { readonly ok: true; readonly result: MaterialTakeoffResult }
  | { readonly ok: false; readonly issues: readonly MaterialTakeoffIssue[] }

/** 插件只依赖 workbench 的这两个只读方法（不 import workbench 类型，保持解耦）。 */
export interface MaterialTakeoffAnalysisPort {
  document(): ProjectDocumentV8
  revision?(): number | undefined
}

export type MaterialTakeoffRequestOutcome =
  | { readonly ok: true; readonly result: MaterialTakeoffResult }
  | { readonly ok: false; readonly status: number; readonly issues: readonly MaterialTakeoffIssue[] }

/* ────────────────────────────── 小工具 ────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function describe(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? String(value) : text
  } catch {
    return '<无法显示的值>'
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isMemberKind(value: unknown): value is MaterialTakeoffMemberKind {
  return typeof value === 'string' && (MATERIAL_TAKEOFF_MEMBER_KINDS as readonly string[]).includes(value)
}

function isStructMaterialKind(value: unknown): value is StructMaterialKind {
  return typeof value === 'string' && (STRUCT_MATERIAL_KINDS as readonly string[]).includes(value)
}

function isPoint3(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/* ────────────────────────────── 文档索引 ────────────────────────────── */

interface MaterialInfo {
  readonly id: string
  readonly name: string
  readonly kind: StructMaterialKind
  readonly density: number | null
  readonly densityIssue: 'missing' | 'invalid' | null
}

interface SectionFacet {
  readonly id: string
  readonly name: string
  readonly kind: 'frame' | 'surface' | 'solid' | 'cable'
}

interface DocumentIndex {
  readonly jointById: ReadonlyMap<number, Point3>
  readonly materialById: ReadonlyMap<string, MaterialInfo>
  readonly frameSections: ReadonlyMap<string, FrameSection>
  readonly surfaceSections: ReadonlyMap<string, SurfaceSection>
  readonly solidSections: ReadonlyMap<string, SolidSection>
  readonly cableSections: ReadonlyMap<string, CableSection>
  readonly sectionFamilyById: ReadonlyMap<string, SectionFacet['kind']>
  readonly sectionFacets: readonly SectionFacet[]
  readonly groupNameById: ReadonlyMap<number, string>
  readonly groupMemberCounts: ReadonlyMap<number, number>
  readonly groupFacets: MaterialTakeoffFacets['groups']
}

function materialInfoOf(raw: unknown): MaterialInfo | undefined {
  if (!isRecord(raw)) return undefined
  const id = raw['id']
  if (typeof id !== 'string' || id === '') return undefined
  const rawName = raw['name']
  const name = typeof rawName === 'string' && rawName !== '' ? rawName : id
  const rawKind = raw['kind']
  const kind = isStructMaterialKind(rawKind) ? rawKind : 'other'
  const elastic = raw['elastic']
  let density: number | null = null
  let densityIssue: 'missing' | 'invalid' | null = 'missing'
  if (isRecord(elastic)) {
    const value = elastic['density']
    if (typeof value === 'number') {
      if (Number.isFinite(value) && value >= 0) {
        density = value
        densityIssue = null
      } else {
        densityIssue = 'invalid'
      }
    } else if (value !== undefined) {
      densityIssue = 'invalid'
    }
  }
  return { id, name, kind, density, densityIssue }
}

function groupIdsOfMember(raw: Record<string, unknown>): readonly number[] {
  const ids: number[] = []
  for (const value of asArray(raw['groupIds'])) {
    if (isPositiveInteger(value) && !ids.includes(value)) ids.push(value)
  }
  ids.sort((left, right) => left - right)
  return ids
}

function buildDocumentIndex(doc: ProjectDocumentV8): DocumentIndex {
  const jointById = new Map<number, Point3>()
  for (const raw of asArray(doc.joints)) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    const coords = raw['coords']
    if (!isPositiveInteger(id) || !isPoint3(coords)) continue
    if (!jointById.has(id)) jointById.set(id, coords)
  }

  const materialById = new Map<string, MaterialInfo>()
  for (const raw of asArray(doc.materials)) {
    const info = materialInfoOf(raw)
    if (info !== undefined && !materialById.has(info.id)) materialById.set(info.id, info)
  }

  const frameSections = new Map<string, FrameSection>()
  const surfaceSections = new Map<string, SurfaceSection>()
  const solidSections = new Map<string, SolidSection>()
  const cableSections = new Map<string, CableSection>()
  const sectionFamilyById = new Map<string, SectionFacet['kind']>()
  const sectionFacets: SectionFacet[] = []

  const addSections = <T>(
    kind: SectionFacet['kind'],
    list: unknown,
    map: Map<string, T>,
  ): void => {
    for (const raw of asArray(list)) {
      if (!isRecord(raw)) continue
      const id = raw['id']
      if (typeof id !== 'string' || id === '') continue
      const rawName = raw['name']
      const name = typeof rawName === 'string' && rawName !== '' ? rawName : id
      if (!map.has(id)) {
        // 断言说明：id / name 已做运行时守卫，其余字段由各分支的几何/引用读取继续检查；
        // 这里只做索引，不把畸形定义当有效截面。
        map.set(id, raw as unknown as T)
        sectionFamilyById.set(id, kind)
        sectionFacets.push({ id, name, kind })
      }
    }
  }
  addSections('frame', doc.frameSections, frameSections)
  addSections('surface', doc.surfaceSections, surfaceSections)
  addSections('solid', doc.solidSections, solidSections)
  addSections('cable', doc.cableSections, cableSections)

  const order = { frame: 0, surface: 1, solid: 2, cable: 3 }
  sectionFacets.sort((left, right) => {
    const diff = order[left.kind] - order[right.kind]
    return diff !== 0 ? diff : compareText(left.id, right.id)
  })

  const groupNameById = new Map<number, string>()
  for (const raw of asArray(doc.groups)) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    if (!isPositiveInteger(id)) continue
    const rawName = raw['name']
    const name = typeof rawName === 'string' && rawName !== '' ? rawName : `#${id}`
    if (!groupNameById.has(id)) groupNameById.set(id, name)
  }
  const groupMembers = new Map<number, Set<number>>()
  for (const raw of asArray(doc.members)) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    if (!isPositiveInteger(id)) continue
    if (raw['kind'] === 'link') continue
    for (const groupId of groupIdsOfMember(raw)) {
      const set = groupMembers.get(groupId) ?? new Set<number>()
      set.add(id)
      groupMembers.set(groupId, set)
    }
  }
  const groupFacets = [...groupNameById.entries()]
    .map(([id, name]) => ({ id, name, memberCount: groupMembers.get(id)?.size ?? 0 }))
    .sort((left, right) => left.id - right.id)

  return {
    jointById,
    materialById,
    frameSections,
    surfaceSections,
    solidSections,
    cableSections,
    sectionFamilyById,
    sectionFacets,
    groupNameById,
    groupMemberCounts: new Map(
      [...groupMembers.entries()].map(([id, members]) => [id, members.size] as const),
    ),
    groupFacets,
  }
}

/* ────────────────────────────── 原始派生 ────────────────────────────── */

interface MemberContext {
  readonly memberId: number
  readonly memberName: string
  readonly memberKind: MaterialTakeoffMemberKind
  readonly groupIds: readonly number[]
  readonly groupNames: readonly string[]
}

interface RawTakeoff {
  readonly details: MaterialTakeoffDetailRow[]
  readonly skipped: MaterialTakeoffSkipped[]
  readonly facets: MaterialTakeoffFacets
}

function groupNamesOf(index: DocumentIndex, groupIds: readonly number[]): readonly string[] {
  return groupIds.map((id) => index.groupNameById.get(id) ?? `#${id}`)
}

function skippedEntry(
  context: MemberContext,
  code: string,
  message: string,
  extra: {
    readonly severity?: 'warning' | 'error'
    readonly partial?: boolean
    readonly sectionId?: string
    readonly partId?: string
    readonly materialId?: string
    readonly materialKind?: StructMaterialKind
  } = {},
): MaterialTakeoffSkipped {
  return {
    code,
    message,
    severity: extra.severity ?? 'error',
    partial: extra.partial ?? false,
    memberId: context.memberId,
    memberName: context.memberName,
    memberKind: context.memberKind,
    groupIds: context.groupIds,
    ...(extra.sectionId === undefined ? {} : { sectionId: extra.sectionId }),
    ...(extra.partId === undefined ? {} : { partId: extra.partId }),
    ...(extra.materialId === undefined ? {} : { materialId: extra.materialId }),
    ...(extra.materialKind === undefined ? {} : { materialKind: extra.materialKind }),
  }
}

function sectionLookup(
  index: DocumentIndex,
  expected: SectionFacet['kind'],
  sectionId: string,
): { readonly ok: true; readonly section: unknown } | { readonly ok: false; readonly code: string; readonly message: string } {
  const maps: Record<SectionFacet['kind'], ReadonlyMap<string, unknown>> = {
    frame: index.frameSections,
    surface: index.surfaceSections,
    solid: index.solidSections,
    cable: index.cableSections,
  }
  const found = maps[expected].get(sectionId)
  if (found !== undefined) return { ok: true, section: found }
  const actualFamily = index.sectionFamilyById.get(sectionId)
  if (actualFamily !== undefined) {
    return {
      ok: false,
      code: 'section-kind-mismatch',
      message:
        `构件引用的截面 ${JSON.stringify(sectionId)} 属于 ${actualFamily} 族，` +
        `但 ${expected} 构件只能引用 ${expected} 截面（frameSections / surfaceSections / ` +
        'solidSections / cableSections）。请改引用或新建对应族的截面。',
    }
  }
  return {
    ok: false,
    code: 'section-not-found',
    message:
      `找不到构件引用的截面 ${JSON.stringify(sectionId)}；` +
      '请先补上截面定义，或把构件改引用到已有截面。',
  }
}

function sectionNameOf(raw: unknown, fallbackId: string): string {
  if (!isRecord(raw)) return fallbackId
  const name = raw['name']
  return typeof name === 'string' && name !== '' ? name : fallbackId
}

interface EvaluatedPart {
  readonly partId: string
  readonly partRole: string
  readonly part: SectionPart
  readonly material: MaterialInfo
  readonly area: number
}

function evaluatePart(
  index: DocumentIndex,
  context: MemberContext,
  sectionId: string,
  sectionName: string,
  rawPart: unknown,
  partIndex: number,
): { readonly ok: true; readonly value: EvaluatedPart } | { readonly ok: false; readonly skipped: MaterialTakeoffSkipped } {
  if (!isRecord(rawPart)) {
    return {
      ok: false,
      skipped: skippedEntry(
        context,
        'section-part-invalid',
        `截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的第 ${partIndex + 1} 个 part 不是对象（实际 ${describe(rawPart)}）；无法计算几何。`,
        { sectionId },
      ),
    }
  }
  const rawPartId = rawPart['id']
  const partId = typeof rawPartId === 'string' && rawPartId !== '' ? rawPartId : `part[${partIndex + 1}]`
  const rawRole = rawPart['role']
  const partRole = typeof rawRole === 'string' && rawRole !== '' ? rawRole : 'other'
  const rawShape = rawPart['shape']
  if (typeof rawShape !== 'string' || rawShape === '') {
    return {
      ok: false,
      skipped: skippedEntry(
        context,
        'section-part-invalid',
        `截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的 part ${partId} 缺少 shape（实际 ${describe(rawShape)}）；无法解析截面几何。`,
        { sectionId, partId },
      ),
    }
  }
  // general 是通用 / 等效截面：A/I/J 是力学等效值，不能反推真实材料轮廓。
  // ADR-0086 §2 明确不允许用等效换算截面替代真实材料面积，因此任何入口
  // （均匀截面、组合截面、变截面桩号等）都显式未统计，不能乘长度静默计入。
  if (rawShape === 'general') {
    return {
      ok: false,
      skipped: skippedEntry(
        context,
        'section-part-equivalent-unsupported',
        `截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的 part ${partId} 是 general 等效截面：` +
          '只有显式 A/I/J 等力学特性，没有可反推的真实材料轮廓；工程量统计不能用等效截面面积替代真实材料几何，未统计。' +
          '请改用具体截面形状的 part，或通过设计插件 / 导入插件还原真实截面轮廓。',
        { sectionId, partId, partial: false },
      ),
    }
  }
  const rawMaterialId = rawPart['materialId']
  if (typeof rawMaterialId !== 'string' || rawMaterialId === '') {
    return {
      ok: false,
      skipped: skippedEntry(
        context,
        'section-part-material-missing',
        `截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的 part ${partId} 缺少 materialId（实际 ${describe(rawMaterialId)}）；无法确定材料，未统计。`,
        { sectionId, partId },
      ),
    }
  }
  const material = index.materialById.get(rawMaterialId)
  if (material === undefined) {
    return {
      ok: false,
      skipped: skippedEntry(
        context,
        'material-not-found',
        `截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的 part ${partId} 引用了不存在的材料 ${JSON.stringify(rawMaterialId)}；请补上材料定义或改引用。`,
        { sectionId, partId, materialId: rawMaterialId },
      ),
    }
  }
  let area = Number.NaN
  try {
    // 断言说明：partGeometry 在运行时读取 shape 与几何字段；这里已守卫 shape 为非空字符串，
    // 尺寸缺失 / 非法 / 未知形状都会由 partGeometry 或形状公式显式抛错并被下面捕获。
    const computed = partGeometry(rawPart as unknown as SectionPart)
    area = computed.geometry.A
  } catch (error) {
    return {
      ok: false,
      skipped: skippedEntry(
        context,
        'section-part-geometry-invalid',
        `截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的 part ${partId}（shape=${rawShape}）几何无法解析：${messageOf(error)}；未统计。`,
        { sectionId, partId, materialId: material.id, materialKind: material.kind },
      ),
    }
  }
  if (!Number.isFinite(area) || !(area > 0)) {
    return {
      ok: false,
      skipped: skippedEntry(
        context,
        'section-part-geometry-invalid',
        `截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的 part ${partId}（shape=${rawShape}）面积为 ${String(area)} m²，不是正的有限数；未统计。`,
        { sectionId, partId, materialId: material.id, materialKind: material.kind },
      ),
    }
  }
  return {
    ok: true,
    value: {
      partId,
      partRole,
      // 断言说明：partGeometry 已成功读取几何，后续插值只需回写这些几何字段；
      // 这里保留原始 part 作为插值模板（字段在插值时按 shape 覆盖）。
      part: rawPart as unknown as SectionPart,
      material,
      area,
    },
  }
}

/** 只对同形状、单 part、无 offset 的线性变截面做尺寸插值；其余返回 `undefined`。 */
function interpolatePartLinear(
  first: SectionPart,
  second: SectionPart,
  t: number,
): SectionPart | undefined {
  if (first.shape !== second.shape) return undefined
  const lerp = (start: number, end: number): number => start + (end - start) * t
  switch (first.shape) {
    case 'rect': {
      const other = second as Extract<SectionPart, { shape: 'rect' }>
      return { ...first, width: lerp(first.width, other.width), height: lerp(first.height, other.height) }
    }
    case 'circle': {
      const other = second as Extract<SectionPart, { shape: 'circle' }>
      return { ...first, diameter: lerp(first.diameter, other.diameter) }
    }
    case 'circle-tube': {
      // 断言说明：进入本 case 前已确认 first.shape === second.shape，且两者
      // 都是 SectionPart；圆管 / 方管共用 TubePart 的 outer / thickness 字段。
      const a = first as unknown as TubePart
      const other = second as unknown as TubePart
      return {
        ...a,
        outer: lerp(a.outer, other.outer),
        thickness: lerp(a.thickness, other.thickness),
        shape: 'circle-tube',
      }
    }
    case 'rect-tube': {
      const a = first as unknown as TubePart
      const other = second as unknown as TubePart
      return {
        ...a,
        outer: lerp(a.outer, other.outer),
        thickness: lerp(a.thickness, other.thickness),
        height: lerp(a.height ?? a.outer, other.height ?? other.outer),
        shape: 'rect-tube',
      }
    }
    case 'I': {
      const other = second as Extract<SectionPart, { shape: 'I' }>
      return {
        ...first,
        height: lerp(first.height, other.height),
        flangeWidth: lerp(first.flangeWidth, other.flangeWidth),
        webThickness: lerp(first.webThickness, other.webThickness),
        flangeThickness: lerp(first.flangeThickness, other.flangeThickness),
        bottomFlangeWidth: lerp(first.bottomFlangeWidth, other.bottomFlangeWidth),
        bottomFlangeThickness: lerp(first.bottomFlangeThickness, other.bottomFlangeThickness),
      }
    }
    case 'box': {
      const other = second as Extract<SectionPart, { shape: 'box' }>
      return {
        ...first,
        width: lerp(first.width, other.width),
        height: lerp(first.height, other.height),
        wallThickness: lerp(first.wallThickness, other.wallThickness),
      }
    }
    // 与现有派生（derive.ts 的 interpolatePart）一致：线性变截面只对
    // rect / circle / circle-tube / rect-tube / I / box 做尺寸插值；其余形状
    // （tee / channel / angle / zed / general / rebar-layer）不支持。
    default:
      return undefined
  }
}

/** 线性变截面允许尺寸插值的 part 形状（与 @building-in-one/bio-struct-model 派生一致）。 */
const LINEAR_TAPER_PART_SHAPES: ReadonlySet<SectionPart['shape']> = new Set<SectionPart['shape']>([
  'rect',
  'circle',
  'circle-tube',
  'rect-tube',
  'I',
  'box',
])

/** 变截面桩号解析：至少 2 个、严格递增、包含 0/1，且只引用非组合单 part 截面。 */
interface ResolvedTaperStation {
  readonly at: number
  readonly sectionId: string
  readonly sectionName: string
  readonly value: EvaluatedPart
}

function estimateDocumentHash(doc: ProjectDocumentV8): string {
  try {
    return fnv1a(canonicalizeIr(doc))
  } catch {
    return 'unavailable'
  }
}

function buildRawTakeoff(doc: ProjectDocumentV8): RawTakeoff {
  const index = buildDocumentIndex(doc)
  const details: MaterialTakeoffDetailRow[] = []
  const skipped: MaterialTakeoffSkipped[] = []

  const addDetail = (
    context: MemberContext,
    input: {
      readonly sectionId: string
      readonly sectionIds: readonly string[]
      readonly sectionName: string
      readonly partId: string
      readonly partRole: string
      readonly material: MaterialInfo
      readonly length: number | null
      readonly area: number | null
      readonly volume: number
    },
  ): void => {
    const density = input.material.density
    const massAvailable = density !== null
    const mass = massAvailable ? (input.volume * density) / STANDARD_GRAVITY : null
    details.push({
      memberId: context.memberId,
      memberName: context.memberName,
      memberKind: context.memberKind,
      sectionId: input.sectionId,
      sectionIds: input.sectionIds,
      sectionName: input.sectionName,
      partId: input.partId,
      partRole: input.partRole,
      materialId: input.material.id,
      materialName: input.material.name,
      materialKind: input.material.kind,
      density,
      massAvailable,
      length: input.length,
      area: input.area,
      volume: input.volume,
      mass,
      groupIds: context.groupIds,
      groupNames: context.groupNames,
    })
    if (density === null) {
      const code =
        input.material.densityIssue === 'invalid'
          ? 'material-density-invalid'
          : 'material-density-missing'
      skipped.push(
        skippedEntry(
          context,
          code,
          `构件 ${context.memberId}（${context.memberKind}）的材料 ${input.material.name}（id ${JSON.stringify(input.material.id)}）` +
            '缺少有效的 elastic.density（kN/m³，非负有限数）：体积已计入，但质量不可用、未计入。' +
            '请在材料定义里补上重度（kN/m³）；0 是合法值，表示显式无质量。',
          {
            severity: 'warning',
            partial: true,
            sectionId: input.sectionId,
            partId: input.partId,
            materialId: input.material.id,
            materialKind: input.material.kind,
          },
        ),
      )
    }
  }

  const addGeometrySkip = (
    context: MemberContext,
    code: string,
    message: string,
    sectionId?: string,
  ): void => {
    skipped.push(
      skippedEntry(context, code, message, sectionId === undefined ? {} : { sectionId }),
    )
  }

  /** 读取构件引用的 joint 坐标（按顺序）；任何缺失都返回可操作错误。 */
  const jointCoords = (
    context: MemberContext,
    rawJoints: unknown,
    expectedCounts: readonly number[],
  ):
    | { readonly ok: true; readonly coords: readonly Point3[] }
    | { readonly ok: false; readonly code: string; readonly message: string } => {
    if (!Array.isArray(rawJoints)) {
      return {
        ok: false,
        code: 'member-geometry-invalid',
        message: `构件 ${context.memberId}（${context.memberKind}）的 joints 不是数组（实际 ${describe(rawJoints)}）；无法读取几何。`,
      }
    }
    if (!expectedCounts.includes(rawJoints.length)) {
      return {
        ok: false,
        code: 'member-geometry-invalid',
        message:
          `构件 ${context.memberId}（${context.memberKind}）的 joints 个数是 ${rawJoints.length}，` +
          `但该种类只接受 ${expectedCounts.join(' / ')} 个（v8 构件几何来自 joints）。` +
          '请修正节点（joint）引用。',
      }
    }
    const coords: Point3[] = []
    for (const rawId of rawJoints) {
      if (!isPositiveInteger(rawId)) {
        return {
          ok: false,
          code: 'member-geometry-invalid',
          message: `构件 ${context.memberId}（${context.memberKind}）的 joints 含非正整数 id ${describe(rawId)}；无法读取几何。`,
        }
      }
      const point = index.jointById.get(rawId)
      if (point === undefined) {
        return {
          ok: false,
          code: 'member-joint-not-found',
          message:
            `构件 ${context.memberId}（${context.memberKind}）引用了不存在的 joint ${rawId}` +
            '（或该 joint 的坐标非法）；请先补上节点（joint）或修正引用。',
        }
      }
      coords.push(point)
    }
    return { ok: true, coords }
  }

  const memberOrder = asArray(doc.members)
    .map((raw, position) => ({ raw, position }))
    .filter((entry): entry is { readonly raw: Record<string, unknown>; readonly position: number } => isRecord(entry.raw))

  const sortedMembers = [...memberOrder].sort((left, right) => {
    const leftId = isPositiveInteger(left.raw['id']) ? left.raw['id'] : Number.POSITIVE_INFINITY
    const rightId = isPositiveInteger(right.raw['id']) ? right.raw['id'] : Number.POSITIVE_INFINITY
    return leftId - rightId || left.position - right.position
  })

  for (const { raw } of sortedMembers) {
    const rawId = raw['id']
    if (!isPositiveInteger(rawId)) {
      skipped.push({
        code: 'member-id-invalid',
        message: `成员条目的 id 不是正整数（实际 ${describe(rawId)}）；无法识别构件，未统计。`,
        severity: 'error',
        partial: false,
      })
      continue
    }
    const rawKind = raw['kind']
    if (rawKind === 'link') {
      // link 是连接刚度抽象（ADR-0086 §2）：不计入材料数量，也不作为未统计噪声。
      continue
    }
    if (!isMemberKind(rawKind)) {
      skipped.push({
        code: 'member-kind-unsupported',
        message:
          `构件 ${rawId} 的种类 ${describe(rawKind)} 不是 frame / surface / solid / cable；` +
          '工程量统计只覆盖这四类（link 不计入）。',
        severity: 'error',
        partial: false,
        memberId: rawId,
        groupIds: groupIdsOfMember(raw),
      })
      continue
    }
    const rawName = raw['name']
    const memberName = typeof rawName === 'string' ? rawName : ''
    const groupIds = groupIdsOfMember(raw)
    const context: MemberContext = {
      memberId: rawId,
      memberName,
      memberKind: rawKind,
      groupIds,
      groupNames: groupNamesOf(index, groupIds),
    }

    const rawSectionId = raw['sectionId']
    const sectionId = typeof rawSectionId === 'string' && rawSectionId !== '' ? rawSectionId : undefined

    // ── frame ─────────────────────────────────────────────────────
    if (rawKind === 'frame') {
      const taper = raw['taper']
      if (taper === undefined) {
        if (sectionId === undefined) {
          addGeometrySkip(
            context,
            'member-section-missing',
            `构件 ${rawId}（frame）没有 sectionId；请指定框架截面，或给出变截面定义（taper）。`,
          )
          continue
        }
        const lookup = sectionLookup(index, 'frame', sectionId)
        if (!lookup.ok) {
          addGeometrySkip(context, lookup.code, `构件 ${rawId}（frame）：${lookup.message}`, sectionId)
          continue
        }
        const section = lookup.section as FrameSection
        const sectionName = sectionNameOf(section, sectionId)
        const geometry = jointCoords(context, raw['joints'], [2])
        if (!geometry.ok) {
          addGeometrySkip(context, geometry.code, geometry.message, sectionId)
          continue
        }
        const start = geometry.coords[0]
        const end = geometry.coords[1]
        if (start === undefined || end === undefined) {
          addGeometrySkip(context, 'member-geometry-invalid', `构件 ${rawId}（frame）缺少端点坐标；未统计。`, sectionId)
          continue
        }
        const length = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
        if (!Number.isFinite(length) || !(length > 0)) {
          addGeometrySkip(
            context,
            'member-geometry-invalid',
            `构件 ${rawId}（frame）的几何长度是 ${String(length)} m，不是正的有限数（两端重合或坐标非法）；未统计。`,
            sectionId,
          )
          continue
        }
        const rawParts = section.parts
        if (!Array.isArray(rawParts) || rawParts.length === 0) {
          addGeometrySkip(
            context,
            'section-parts-missing',
            `构件 ${rawId}（frame）引用的截面「${sectionName}」（id ${JSON.stringify(sectionId)}）没有 parts；v8 截面必须由至少一个 part 组成。`,
            sectionId,
          )
          continue
        }
        for (const [partIndex, rawPart] of rawParts.entries()) {
          const evaluated = evaluatePart(index, context, sectionId, sectionName, rawPart, partIndex)
          if (!evaluated.ok) {
            skipped.push(evaluated.skipped)
            continue
          }
          const { partId, partRole, material, area } = evaluated.value
          addDetail(context, {
            sectionId,
            sectionIds: [sectionId],
            sectionName,
            partId,
            partRole,
            material,
            length,
            area,
            volume: area * length,
          })
        }
        continue
      }

      // ── frame 变截面（taper）───────────────────────────────────
      if (!isRecord(taper)) {
        addGeometrySkip(
          context,
          'member-taper-invalid',
          `构件 ${rawId}（frame）的 taper 必须是对象 { kind, stations }（实际 ${describe(taper)}）；未统计。`,
        )
        continue
      }
      const taperKind = taper['kind']
      if (taperKind !== 'linear' && taperKind !== 'stepped') {
        addGeometrySkip(
          context,
          'member-taper-invalid',
          `构件 ${rawId}（frame）的 taper.kind=${describe(taperKind)} 不被识别（可用 linear / stepped）；未统计。`,
        )
        continue
      }
      const rawStations = taper['stations']
      if (!Array.isArray(rawStations) || rawStations.length < 2) {
        addGeometrySkip(
          context,
          'member-taper-invalid',
          `构件 ${rawId}（frame）的 taper.stations 必须是至少 2 个桩号的数组（实际 ${describe(rawStations)}）；未统计。`,
        )
        continue
      }
      const geometry = jointCoords(context, raw['joints'], [2])
      if (!geometry.ok) {
        addGeometrySkip(context, geometry.code, geometry.message)
        continue
      }
      const start = geometry.coords[0]
      const end = geometry.coords[1]
      if (start === undefined || end === undefined) {
        addGeometrySkip(context, 'member-geometry-invalid', `构件 ${rawId}（frame）缺少端点坐标；未统计。`)
        continue
      }
      const length = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
      if (!Number.isFinite(length) || !(length > 0)) {
        addGeometrySkip(
          context,
          'member-geometry-invalid',
          `构件 ${rawId}（frame）的几何长度是 ${String(length)} m，不是正的有限数（两端重合或坐标非法）；未统计。`,
        )
        continue
      }
      const stations: ResolvedTaperStation[] = []
      let previousAt: number | undefined
      let failed = false
      for (const [stationIndex, rawStation] of rawStations.entries()) {
        if (!isRecord(rawStation)) {
          addGeometrySkip(
            context,
            'member-taper-invalid',
            `构件 ${rawId}（frame）的 taper.stations[${stationIndex}] 不是对象（实际 ${describe(rawStation)}）；未统计。`,
          )
          failed = true
          break
        }
        const at = rawStation['at']
        if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > 1) {
          addGeometrySkip(
            context,
            'member-taper-invalid',
            `构件 ${rawId}（frame）的 taper.stations[${stationIndex}].at=${describe(at)} 非法：必须是 [0,1] 内有限数；未统计。`,
          )
          failed = true
          break
        }
        if (previousAt !== undefined && !(at > previousAt)) {
          addGeometrySkip(
            context,
            'member-taper-invalid',
            `构件 ${rawId}（frame）的 taper.stations[${stationIndex}].at=${String(at)} 未严格大于前一个桩号 at=${String(previousAt)}；桩号必须严格升序；未统计。`,
          )
          failed = true
          break
        }
        previousAt = at
        const stationSectionId = rawStation['sectionId']
        if (typeof stationSectionId !== 'string' || stationSectionId === '') {
          addGeometrySkip(
            context,
            'member-taper-invalid',
            `构件 ${rawId}（frame）的 taper.stations[${stationIndex}].sectionId 必须是非空字符串（实际 ${describe(stationSectionId)}）；未统计。`,
          )
          failed = true
          break
        }
        const lookup = sectionLookup(index, 'frame', stationSectionId)
        if (!lookup.ok) {
          addGeometrySkip(
            context,
            lookup.code,
            `构件 ${rawId}（frame）的 taper 桩号：${lookup.message}`,
            stationSectionId,
          )
          failed = true
          break
        }
        const stationSection = lookup.section as FrameSection
        const stationName = sectionNameOf(stationSection, stationSectionId)
        const stationParts = stationSection.parts
        if (
          stationSection.kind !== 'uniform' ||
          !Array.isArray(stationParts) ||
          stationParts.length !== 1
        ) {
          addGeometrySkip(
            context,
            'taper-section-unsupported',
            `构件 ${rawId}（frame）的变截面桩号引用了非均匀 / 多 part 截面「${stationName}」（id ${JSON.stringify(stationSectionId)}）；` +
              '变截面按实际截面分布统计需要每个桩号是单一材料 part 的均匀截面；组合截面变截面当前不支持。',
            stationSectionId,
          )
          failed = true
          break
        }
        const evaluated = evaluatePart(index, context, stationSectionId, stationName, stationParts[0], 0)
        if (!evaluated.ok) {
          skipped.push(evaluated.skipped)
          failed = true
          break
        }
        stations.push({
          at,
          sectionId: stationSectionId,
          sectionName: stationName,
          value: evaluated.value,
        })
      }
      if (failed) continue
      const firstStation = stations[0]
      const lastStation = stations[stations.length - 1]
      if (firstStation === undefined || lastStation === undefined || firstStation.at !== 0 || lastStation.at !== 1) {
        addGeometrySkip(
          context,
          'member-taper-invalid',
          `构件 ${rawId}（frame）的 taper.stations 必须首桩号 at=0、末桩号 at=1（实际首 ${String(firstStation?.at)}、末 ${String(lastStation?.at)}）；` +
            '缺端部桩号时端部截面只能靠外推猜，统计不替用户选外推规则。未统计。',
        )
        continue
      }
      const firstMaterialId = firstStation.value.material.id
      if (stations.some((station) => station.value.material.id !== firstMaterialId)) {
        addGeometrySkip(
          context,
          'taper-material-mismatch',
          `构件 ${rawId}（frame）的变截面各桩号截面引用了不同材料（首桩号 ${JSON.stringify(firstMaterialId)}）；` +
            '整根构件按材料工程量统计需要同一材料，请让各桩号引用同一材料或拆成多根构件。未统计。',
        )
        continue
      }
      const sectionIds: string[] = []
      const sectionNames: string[] = []
      for (const station of stations) {
        if (!sectionIds.includes(station.sectionId)) sectionIds.push(station.sectionId)
        if (!sectionNames.includes(station.sectionName)) sectionNames.push(station.sectionName)
      }
      const firstValue = firstStation.value
      const sectionName = sectionNames.length === 1 ? sectionNames[0] ?? firstStation.sectionId : sectionNames.join(' → ')
      if (taperKind === 'stepped') {
        let volume = 0
        for (let stationIndex = 0; stationIndex + 1 < stations.length; stationIndex += 1) {
          const lower = stations[stationIndex]
          const upper = stations[stationIndex + 1]
          if (lower === undefined || upper === undefined) continue
          volume += length * (upper.at - lower.at) * lower.value.area
        }
        addDetail(context, {
          sectionId: firstStation.sectionId,
          sectionIds,
          sectionName,
          partId: firstValue.partId,
          partRole: firstValue.partRole,
          material: firstValue.material,
          length,
          area: null,
          volume,
        })
        continue
      }

      // linear：同形状同材料同一 part 形状才可按尺寸插值积分；否则未统计。
      const shape = firstValue.part.shape
      if (!LINEAR_TAPER_PART_SHAPES.has(shape)) {
        addGeometrySkip(
          context,
          'taper-section-unsupported',
          `构件 ${rawId}（frame）的线性变截面 part 形状 ${shape} 不支持尺寸插值；` +
            '现有派生只支持 rect / circle / circle-tube / rect-tube / I / box 的同形状同材料 part；' +
            'tee / channel / angle / zed / rebar-layer 等请改用 stepped，或拆成多根常截面构件。未统计。',
          firstStation.sectionId,
        )
        continue
      }
      if (
        stations.some(
          (station) =>
            station.value.part.shape !== shape ||
            station.value.part.offset !== undefined ||
            station.value.part.materialId !== firstValue.part.materialId,
        )
      ) {
        addGeometrySkip(
          context,
          'taper-section-unsupported',
          `构件 ${rawId}（frame）的线性变截面各桩号截面形状 / offset / 材料 part 不一致；` +
            '线性插值尺寸无法唯一确定实际截面分布，未统计。请让各桩号同形状同材料，或改用 stepped。',
          firstStation.sectionId,
        )
        continue
      }
      let volume = 0
      let integralFailed = false
      for (let stationIndex = 0; stationIndex + 1 < stations.length; stationIndex += 1) {
        const lower = stations[stationIndex]
        const upper = stations[stationIndex + 1]
        if (lower === undefined || upper === undefined) continue
        const midPart = interpolatePartLinear(lower.value.part, upper.value.part, 0.5)
        if (midPart === undefined) {
          addGeometrySkip(
            context,
            'taper-section-unsupported',
            `构件 ${rawId}（frame）的线性变截面无法插值尺寸；未统计。`,
            firstStation.sectionId,
          )
          integralFailed = true
          break
        }
        let midArea: number
        try {
          midArea = partGeometry(midPart).geometry.A
        } catch (error) {
          addGeometrySkip(
            context,
            'section-part-geometry-invalid',
            `构件 ${rawId}（frame）的线性变截面段中截面几何无法解析：${messageOf(error)}；未统计。`,
            firstStation.sectionId,
          )
          integralFailed = true
          break
        }
        if (!Number.isFinite(midArea) || !(midArea > 0)) {
          addGeometrySkip(
            context,
            'section-part-geometry-invalid',
            `构件 ${rawId}（frame）的线性变截面段中截面面积是 ${String(midArea)} m²，不是正的有限数；未统计。`,
            firstStation.sectionId,
          )
          integralFailed = true
          break
        }
        // 线性尺寸 → 面积是 t 的二次多项式；Simpson 3 点积分对二次精确。
        const integral = (lower.value.area + 4 * midArea + upper.value.area) / 6
        volume += length * (upper.at - lower.at) * integral
      }
      if (integralFailed) continue
      addDetail(context, {
        sectionId: firstStation.sectionId,
        sectionIds,
        sectionName,
        partId: firstValue.partId,
        partRole: firstValue.partRole,
        material: firstValue.material,
        length,
        area: null,
        volume,
      })
      continue
    }

    // ── surface ───────────────────────────────────────────────────
    if (rawKind === 'surface') {
      if (sectionId === undefined) {
        addGeometrySkip(
          context,
          'member-section-missing',
          `构件 ${rawId}（surface）没有 sectionId；请指定面截面（面构件的物理材料由面截面厚度与 part 材料决定）。`,
        )
        continue
      }
      const lookup = sectionLookup(index, 'surface', sectionId)
      if (!lookup.ok) {
        addGeometrySkip(context, lookup.code, `构件 ${rawId}（surface）：${lookup.message}`, sectionId)
        continue
      }
      const section = lookup.section as SurfaceSection
      const sectionName = sectionNameOf(section, sectionId)
      const thickness = section.thickness
      if (typeof thickness !== 'number' || !Number.isFinite(thickness) || !(thickness > 0)) {
        addGeometrySkip(
          context,
          'section-thickness-invalid',
          `构件 ${rawId}（surface）引用的面截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的 thickness=${describe(thickness)} 不是正的有限数（m）；未统计。`,
          sectionId,
        )
        continue
      }
      const geometry = jointCoords(context, raw['joints'], [3, 4])
      if (!geometry.ok) {
        addGeometrySkip(context, geometry.code, geometry.message, sectionId)
        continue
      }
      const corners = geometry.coords
      if (corners.length !== 3 && corners.length !== 4) {
        addGeometrySkip(context, 'member-geometry-invalid', `构件 ${rawId}（surface）角点个数非法；未统计。`, sectionId)
        continue
      }
      const quality = inspectSurface(corners, { nodeTolerance: NODE_SNAP_TOLERANCE })
      if (quality.fatal) {
        const detail = quality.pathologies[0]?.message ?? '面几何退化'
        addGeometrySkip(
          context,
          'member-geometry-invalid',
          `构件 ${rawId}（surface）的角点几何非法：${detail}未统计。`,
          sectionId,
        )
        continue
      }
      const area = quality.measure.doubleArea / 2
      if (!Number.isFinite(area) || !(area > 0)) {
        addGeometrySkip(
          context,
          'member-geometry-invalid',
          `构件 ${rawId}（surface）的几何面积是 ${String(area)} m²，不是正的有限数；未统计。`,
          sectionId,
        )
        continue
      }
      const rawParts = section.parts
      if (!Array.isArray(rawParts) || rawParts.length === 0) {
        addGeometrySkip(
          context,
          'section-parts-missing',
          `构件 ${rawId}（surface）引用的面截面「${sectionName}」（id ${JSON.stringify(sectionId)}）没有 parts；未统计。`,
          sectionId,
        )
        continue
      }
      if (rawParts.length !== 1) {
        // v8 面截面按类型恰好 1 个 rect/circle part（厚度 = 该 part 几何 / 截面
        // thickness）。畸形多 part 不能把同一块面面积按每个 part 重复计入。
        skipped.push(
          skippedEntry(
            context,
            'section-part-invalid',
            `构件 ${rawId}（surface）的面截面「${sectionName}」（id ${JSON.stringify(sectionId)}）必须恰好有 1 个 rect / circle part，` +
              `实际 ${rawParts.length} 个；多 part 不能重复计入整块面面积，未统计。`,
            { sectionId },
          ),
        )
        continue
      }
      const rawPart = rawParts[0]
      if (isRecord(rawPart)) {
        const rawShape = rawPart['shape']
        if (rawShape === 'general') {
          skipped.push(
            skippedEntry(
              context,
              'section-part-equivalent-unsupported',
              `构件 ${rawId}（surface）的面截面「${sectionName}」part[1] 是 general 等效截面：` +
                '没有真实材料轮廓，工程量统计不能用等效截面替代真实材料几何，未统计。',
              { sectionId, partial: false },
            ),
          )
          continue
        }
        if (rawShape !== 'rect' && rawShape !== 'circle') {
          skipped.push(
            skippedEntry(
              context,
              'section-part-invalid',
              `构件 ${rawId}（surface）的面截面「${sectionName}」part[1] 的 shape=${describe(rawShape)} 不是 rect / circle；未统计。`,
              { sectionId },
            ),
          )
          continue
        }
      }
      const evaluated = evaluatePart(index, context, sectionId, sectionName, rawPart, 0)
      if (!evaluated.ok) {
        skipped.push(evaluated.skipped)
        continue
      }
      const { partId, partRole, material } = evaluated.value
      addDetail(context, {
        sectionId,
        sectionIds: [sectionId],
        sectionName,
        partId,
        partRole,
        material,
        length: null,
        area,
        volume: area * thickness,
      })
      continue
    }

    // ── solid ─────────────────────────────────────────────────────
    if (rawKind === 'solid') {
      if (sectionId === undefined) {
        addGeometrySkip(
          context,
          'member-section-missing',
          `构件 ${rawId}（solid）没有 sectionId；请指定体块截面（体块材料来自 solidSections[].materialId）。`,
        )
        continue
      }
      const lookup = sectionLookup(index, 'solid', sectionId)
      if (!lookup.ok) {
        addGeometrySkip(context, lookup.code, `构件 ${rawId}（solid）：${lookup.message}`, sectionId)
        continue
      }
      const section = lookup.section as SolidSection
      const sectionName = sectionNameOf(section, sectionId)
      const geometry = jointCoords(context, raw['joints'], [4, 8])
      if (!geometry.ok) {
        addGeometrySkip(context, geometry.code, geometry.message, sectionId)
        continue
      }
      const vertices = geometry.coords
      let duplicate = false
      for (let left = 0; left < vertices.length && !duplicate; left += 1) {
        for (let right = left + 1; right < vertices.length; right += 1) {
          const a = vertices[left]
          const b = vertices[right]
          if (a !== undefined && b !== undefined && nodeKey(a, NODE_SNAP_TOLERANCE) === nodeKey(b, NODE_SNAP_TOLERANCE)) {
            duplicate = true
            break
          }
        }
      }
      if (duplicate) {
        addGeometrySkip(
          context,
          'member-geometry-invalid',
          `构件 ${rawId}（solid）有重合顶点（节点合并容差 ${NODE_SNAP_TOLERANCE} m 内）；体块几何退化，未统计。`,
          sectionId,
        )
        continue
      }
      const volumeIssue = solidVolumeIssue(vertices)
      if (volumeIssue !== undefined) {
        addGeometrySkip(
          context,
          'member-geometry-invalid',
          `构件 ${rawId}（solid）的顶点几何退化（${volumeIssue === 'inverted' ? '有符号体积为负：节点顺序反了 / 左手系' : '体积为零或近零'}）；未统计。`,
          sectionId,
        )
        continue
      }
      const volume = solidSignedVolume(vertices)
      if (volume === undefined || !Number.isFinite(volume) || !(volume > 0)) {
        addGeometrySkip(
          context,
          'member-geometry-invalid',
          `构件 ${rawId}（solid）的几何体积是 ${String(volume)} m³，不是正的有限数；未统计。`,
          sectionId,
        )
        continue
      }
      const rawMaterialId = (section as unknown as Record<string, unknown>)['materialId']
      if (typeof rawMaterialId !== 'string' || rawMaterialId === '') {
        skipped.push(
          skippedEntry(
            context,
            'section-part-material-missing',
            `构件 ${rawId}（solid）引用的体块截面「${sectionName}」（id ${JSON.stringify(sectionId)}）缺少 materialId（实际 ${describe(rawMaterialId)}）；未统计。`,
            { sectionId, partId: 'solid' },
          ),
        )
        continue
      }
      const material = index.materialById.get(rawMaterialId)
      if (material === undefined) {
        skipped.push(
          skippedEntry(
            context,
            'material-not-found',
            `构件 ${rawId}（solid）引用的体块截面「${sectionName}」材料 ${JSON.stringify(rawMaterialId)} 不存在；未统计。`,
            { sectionId, partId: 'solid', materialId: rawMaterialId },
          ),
        )
        continue
      }
      addDetail(context, {
        sectionId,
        sectionIds: [sectionId],
        sectionName,
        partId: 'solid',
        partRole: 'solid',
        material,
        length: null,
        area: null,
        volume,
      })
      continue
    }

    // ── cable ─────────────────────────────────────────────────────
    if (sectionId === undefined) {
      addGeometrySkip(
        context,
        'member-section-missing',
        `构件 ${rawId}（cable）没有 sectionId；请指定索截面（cableSections：材料 + area）。`,
      )
      continue
    }
    const lookup = sectionLookup(index, 'cable', sectionId)
    if (!lookup.ok) {
      addGeometrySkip(context, lookup.code, `构件 ${rawId}（cable）：${lookup.message}`, sectionId)
      continue
    }
    const section = lookup.section as CableSection
    const sectionName = sectionNameOf(section, sectionId)
    const geometry = jointCoords(context, raw['joints'], [2])
    if (!geometry.ok) {
      addGeometrySkip(context, geometry.code, geometry.message, sectionId)
      continue
    }
    const start = geometry.coords[0]
    const end = geometry.coords[1]
    if (start === undefined || end === undefined) {
      addGeometrySkip(context, 'member-geometry-invalid', `构件 ${rawId}（cable）缺少端点坐标；未统计。`, sectionId)
      continue
    }
    const length = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
    if (!Number.isFinite(length) || !(length > 0)) {
      addGeometrySkip(
        context,
        'member-geometry-invalid',
        `构件 ${rawId}（cable）的几何长度是 ${String(length)} m，不是正的有限数（两端重合或坐标非法）；未统计。`,
        sectionId,
      )
      continue
    }
    const rawCable = section as unknown as Record<string, unknown>
    const cableArea = rawCable['area']
    const rawMaterialId = rawCable['materialId']
    if (typeof cableArea !== 'number' || !Number.isFinite(cableArea) || !(cableArea > 0)) {
      skipped.push(
        skippedEntry(
          context,
          'cable-section-invalid',
          `构件 ${rawId}（cable）引用的索截面「${sectionName}」（id ${JSON.stringify(sectionId)}）的 area=${describe(cableArea)} 不是正的有限数（m²）；未统计。`,
          { sectionId, partId: 'cable' },
        ),
      )
      continue
    }
    if (typeof rawMaterialId !== 'string' || rawMaterialId === '') {
      skipped.push(
        skippedEntry(
          context,
          'cable-section-invalid',
          `构件 ${rawId}（cable）引用的索截面「${sectionName}」（id ${JSON.stringify(sectionId)}）缺少 materialId（实际 ${describe(rawMaterialId)}）；未统计。`,
          { sectionId, partId: 'cable' },
        ),
      )
      continue
    }
    const material = index.materialById.get(rawMaterialId)
    if (material === undefined) {
      skipped.push(
        skippedEntry(
          context,
          'material-not-found',
          `构件 ${rawId}（cable）引用的索截面「${sectionName}」材料 ${JSON.stringify(rawMaterialId)} 不存在；未统计。`,
          { sectionId, partId: 'cable', materialId: rawMaterialId },
        ),
      )
      continue
    }
    addDetail(context, {
      sectionId,
      sectionIds: [sectionId],
      sectionName,
      partId: 'cable',
      partRole: 'cable',
      material,
      length,
      area: cableArea,
      volume: cableArea * length,
    })
  }

  const facets: MaterialTakeoffFacets = {
    memberKinds: [...MATERIAL_TAKEOFF_MEMBER_KINDS],
    materialKinds: [...STRUCT_MATERIAL_KINDS],
    sections: index.sectionFacets,
    groups: index.groupFacets,
  }
  return { details, skipped, facets }
}

/* ────────────────────────────── 过滤 / 汇总 ────────────────────────────── */

function normalizeMaterialKind(value: unknown): StructMaterialKind | undefined {
  return isStructMaterialKind(value) ? value : undefined
}

/**
 * 校验并规范化过滤条件。未知截面 / 组返回可操作 issue（HTTP 400 / 工具 issues）。
 */
export function validateMaterialTakeoffFilters(
  doc: ProjectDocumentV8,
  input: unknown,
): { readonly ok: true; readonly filters: MaterialTakeoffFilters } | { readonly ok: false; readonly issues: readonly MaterialTakeoffIssue[] } {
  const issues: MaterialTakeoffIssue[] = []
  if (input === undefined || input === null) return { ok: true, filters: {} }
  if (!isRecord(input)) {
    return {
      ok: false,
      issues: [
        {
          code: 'material-takeoff-filter-invalid',
          message: `过滤条件必须是对象（实际 ${describe(input)}）；可用字段：memberKind / materialKind / sectionId / groupId。`,
          field: 'filters',
        },
      ],
    }
  }
  let memberKind: MaterialTakeoffMemberKind | undefined
  const rawMemberKind = input['memberKind']
  if (rawMemberKind !== undefined && rawMemberKind !== null && rawMemberKind !== '') {
    if (!isMemberKind(rawMemberKind)) {
      issues.push({
        code: 'material-takeoff-filter-invalid',
        message: `memberKind=${describe(rawMemberKind)} 非法；可用值：${MATERIAL_TAKEOFF_MEMBER_KINDS.join(' / ')}。`,
        field: 'memberKind',
      })
    } else {
      memberKind = rawMemberKind
    }
  }
  let materialKind: StructMaterialKind | undefined
  const rawMaterialKind = input['materialKind']
  if (rawMaterialKind !== undefined && rawMaterialKind !== null && rawMaterialKind !== '') {
    materialKind = normalizeMaterialKind(rawMaterialKind)
    if (materialKind === undefined) {
      issues.push({
        code: 'material-takeoff-filter-invalid',
        message: `materialKind=${describe(rawMaterialKind)} 非法；可用值：${STRUCT_MATERIAL_KINDS.join(' / ')}。`,
        field: 'materialKind',
      })
    }
  }
  let sectionId: string | undefined
  const rawSectionId = input['sectionId']
  if (rawSectionId !== undefined && rawSectionId !== null) {
    if (typeof rawSectionId !== 'string') {
      issues.push({
        code: 'material-takeoff-filter-invalid',
        message: `sectionId 必须是字符串（实际 ${describe(rawSectionId)}）。`,
        field: 'sectionId',
      })
    } else {
      const trimmed = rawSectionId.trim()
      if (trimmed !== '') sectionId = trimmed
    }
  }
  let groupId: number | undefined
  const rawGroupId = input['groupId']
  if (rawGroupId !== undefined && rawGroupId !== null && rawGroupId !== '') {
    if (!isPositiveInteger(rawGroupId)) {
      issues.push({
        code: 'material-takeoff-filter-invalid',
        message: `groupId 必须是正整数（实际 ${describe(rawGroupId)}）。`,
        field: 'groupId',
      })
    } else {
      groupId = rawGroupId
    }
  }
  if (issues.length > 0) return { ok: false, issues }

  const index = buildDocumentIndex(doc)
  if (sectionId !== undefined && !index.sectionFamilyById.has(sectionId)) {
    issues.push({
      code: 'material-takeoff-filter-invalid',
      message:
        `sectionId=${JSON.stringify(sectionId)} 不存在于当前文档的 frameSections / surfaceSections / ` +
        'solidSections / cableSections 中；请先核对截面 id。',
      field: 'sectionId',
    })
  }
  if (groupId !== undefined && !index.groupNameById.has(groupId)) {
    const available = index.groupFacets.map((group) => group.id)
    issues.push({
      code: 'material-takeoff-filter-invalid',
      message:
        `groupId=${String(groupId)} 不存在于当前文档的 groups 中` +
        (available.length === 0 ? '（当前没有任何编组）。' : `；可用组 id：${available.slice(0, 20).join(', ')}${available.length > 20 ? ' …' : ''}。`),
      field: 'groupId',
    })
  }
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    filters: {
      ...(memberKind === undefined ? {} : { memberKind }),
      ...(materialKind === undefined ? {} : { materialKind }),
      ...(sectionId === undefined ? {} : { sectionId }),
      ...(groupId === undefined ? {} : { groupId }),
    },
  }
}

function detailMatchesFilters(row: MaterialTakeoffDetailRow, filters: MaterialTakeoffFilters): boolean {
  if (filters.memberKind !== undefined && row.memberKind !== filters.memberKind) return false
  if (filters.materialKind !== undefined && row.materialKind !== filters.materialKind) return false
  if (filters.sectionId !== undefined && !row.sectionIds.includes(filters.sectionId)) return false
  if (filters.groupId !== undefined && !row.groupIds.includes(filters.groupId)) return false
  return true
}

function skippedMatchesFilters(row: MaterialTakeoffSkipped, filters: MaterialTakeoffFilters): boolean {
  if (filters.memberKind !== undefined && row.memberKind !== filters.memberKind) return false
  if (filters.materialKind !== undefined && row.materialKind !== filters.materialKind) return false
  if (filters.sectionId !== undefined && row.sectionId !== filters.sectionId) return false
  if (filters.groupId !== undefined && !(row.groupIds ?? []).includes(filters.groupId)) return false
  return true
}

function sortDetails(rows: readonly MaterialTakeoffDetailRow[]): MaterialTakeoffDetailRow[] {
  return [...rows].sort(
    (left, right) =>
      left.memberId - right.memberId ||
      compareText(left.materialId, right.materialId) ||
      compareText(left.partId, right.partId) ||
      compareText(left.sectionId, right.sectionId),
  )
}

function sortSkipped(rows: readonly MaterialTakeoffSkipped[]): MaterialTakeoffSkipped[] {
  return [...rows].sort(
    (left, right) =>
      (left.memberId ?? Number.POSITIVE_INFINITY) - (right.memberId ?? Number.POSITIVE_INFINITY) ||
      compareText(left.code, right.code) ||
      compareText(left.message, right.message),
  )
}

function buildSummary(details: readonly MaterialTakeoffDetailRow[]): MaterialTakeoffSummaryRow[] {
  interface Accumulator {
    readonly materialId: string
    readonly materialName: string
    readonly materialKind: StructMaterialKind
    readonly density: number | null
    massAvailable: boolean
    volume: number
    mass: number
    readonly members: Set<number>
    partCount: number
  }
  const byMaterial = new Map<string, Accumulator>()
  for (const detail of details) {
    let acc = byMaterial.get(detail.materialId)
    if (acc === undefined) {
      acc = {
        materialId: detail.materialId,
        materialName: detail.materialName,
        materialKind: detail.materialKind,
        density: detail.density,
        massAvailable: detail.massAvailable,
        volume: 0,
        mass: 0,
        members: new Set<number>(),
        partCount: 0,
      }
      byMaterial.set(detail.materialId, acc)
    }
    acc.volume += detail.volume
    if (acc.massAvailable && detail.mass !== null) {
      acc.mass += detail.mass
    } else {
      acc.massAvailable = false
    }
    acc.members.add(detail.memberId)
    acc.partCount += 1
  }
  return [...byMaterial.values()]
    .sort((left, right) => compareText(left.materialId, right.materialId))
    .map((acc) => ({
      materialId: acc.materialId,
      materialName: acc.materialName,
      materialKind: acc.materialKind,
      density: acc.density,
      massAvailable: acc.massAvailable,
      volume: acc.volume,
      mass: acc.massAvailable ? acc.mass : null,
      memberCount: acc.members.size,
      partCount: acc.partCount,
    }))
}

const SCOPE_INCLUDED: readonly string[] = [
  'frame 构件按实际几何长度 × 截面各 part 的真实面积；变截面（taper）按桩号间实际截面分布积分（linear 仅对现有派生支持的 rect / circle / circle-tube / rect-tube / I / box 同形状同材料 part 做尺寸插值精确积分；stepped 取区间下侧桩号截面）。',
  'surface 构件按三角面 / 四角面的真实几何面积（Newell 面积，非投影面积）× 面截面 thickness；面截面必须恰好 1 个 rect / circle part，多 part 或其它形状不重复计入整块面积并进入 skipped；surface.behavior=none 只要面截面与材料有效照常计入。',
  'general 是通用 / 等效截面 part（只有显式 A/I/J 等力学特性，没有真实材料轮廓），不能用等效面积替代真实材料几何：uniform / stepped / 组合等所有入口都显式 skipped（section-part-equivalent-unsupported）。',
  'solid 构件按顶点几何体积（tet4 / hex8，正体积）；cable 构件按 cableSections[].area × 构件长度。',
  '组合截面按 parts[].materialId 拆分为各材料 part 的真实面积；rebar part 按该 part 几何面积计入（首版不生成钢筋根数 / 下料长度 / 箍筋表）。',
  '体积单位 m³；质量单位 t = 体积(m³) × 文档 elastic.density(kN/m³) ÷ 9.80665；重度缺失 / 非法时体积保留、质量不可用并进入 skipped。',
  'interiorJoints、segments、taperSegments 只是分析离散，不参与计数；link 是连接刚度抽象，不计入材料数量。',
]

const SCOPE_EXCLUDED: readonly string[] = [
  'link 构件、连接件 / 节点板、螺栓 / 焊缝、节点板等连接材料。',
  '完整钢筋配料表（根数、下料长度、箍筋 / 拉筋明细）、模板面积、脚手架、防火 / 防腐、施工损耗。',
  '材料价格 / 造价、损耗系数、供应链采购（需要独立价格库与项目 / 时间版本）。',
  '建筑方案体块、IFC / BIM 或建筑装饰材料，以及未建模的钢筋、连接件或模板。',
  '不读取求解结果、规范验算结果或配筋结果，也不依赖求解锁；材料表不写回项目文档、不新增 schema 或 undo 记录。',
]

const SCOPE_NOTES: readonly string[] = [
  '材料表由当前模型只读派生，不写回项目文档；修改模型后需重新打开 / 刷新本统计。',
  '同一材料 id 的名称 / 种类来自当前文档；不同材料 id 即使同名也不合并。',
  '汇总的贡献构件数按唯一构件计；一个组合截面构件会为多个材料各贡献一次，因此各材料构件数之和不必等于总构件数。',
  '过滤条件同样作用于汇总与明细（以及未统计列表）；汇总由过滤后的同一份明细聚合，不另行重算。',
  '组筛选只按单个组或“全部”筛选；成员可属于多个组，按组过滤不会重复计数。',
  '线性变截面仅支持 rect / circle / circle-tube / rect-tube / I / box（与现有派生一致）；tee / channel / angle / zed / rebar-layer 等线性变截面显式 skipped，stepped 支持非组合单 part 截面（general 仍按等效截面跳过）。',
  'CSV 导出采用 UTF-8 BOM + CRLF + RFC 4180 转义并对字符串单元格的公式前缀（= / + / - / @）做单引号中和；AI 导出经现有项目文件写入工具 file.write，继承单文件 256KB 上限；明细工具默认 200 行、上限 5000 行。',
]

function filtersDescription(filters: MaterialTakeoffFilters): string {
  const parts: string[] = []
  if (filters.memberKind !== undefined) parts.push(`构件种类=${filters.memberKind}`)
  if (filters.materialKind !== undefined) parts.push(`材料种类=${filters.materialKind}`)
  if (filters.sectionId !== undefined) parts.push(`截面=${filters.sectionId}`)
  if (filters.groupId !== undefined) parts.push(`组=${filters.groupId}`)
  return parts.length === 0 ? '无（全部）' : parts.join('；')
}

/** CSV 元数据使用的过滤条件说明（与 meta.filters 同一份）。 */
export function describeMaterialTakeoffFilters(filters: MaterialTakeoffFilters): string {
  return filtersDescription(filters)
}

/**
 * 纯派生 + 过滤入口。
 *
 * 未传过滤条件时返回全模型；过滤条件无效（未知截面 / 组、未知枚举）返回
 * `{ ok:false, issues }`，不抛异常。同一份派生数据先过滤明细 / 未统计，再据
 * 过滤后的明细聚合汇总——汇总与明细不会出现两套过滤口径。
 */
export function computeMaterialTakeoff(
  doc: ProjectDocumentV8,
  options: MaterialTakeoffOptions = {},
): MaterialTakeoffOutcome {
  const validated = validateMaterialTakeoffFilters(doc, options.filters)
  if (!validated.ok) return { ok: false, issues: validated.issues }
  const filters = validated.filters
  const raw = buildRawTakeoff(doc)
  const details = sortDetails(raw.details.filter((row) => detailMatchesFilters(row, filters)))
  const skipped = sortSkipped(raw.skipped.filter((row) => skippedMatchesFilters(row, filters)))
  const summary = buildSummary(details)
  const memberIds = new Set(details.map((row) => row.memberId))
  const generatedAt =
    typeof options.generatedAt === 'string' && options.generatedAt !== ''
      ? options.generatedAt
      : new Date().toISOString()
  const revision =
    typeof options.revision === 'number' && Number.isFinite(options.revision)
      ? options.revision
      : null
  const rawGuid = (doc as unknown as Record<string, unknown>)['guid']
  const rawName = (doc as unknown as Record<string, unknown>)['name']
  const meta: MaterialTakeoffMeta = {
    documentGuid: typeof rawGuid === 'string' ? rawGuid : '',
    documentName: typeof rawName === 'string' ? rawName : '',
    revision,
    documentHash: estimateDocumentHash(doc),
    generatedAt,
    units: {
      length: 'm',
      area: 'm2',
      volume: 'm3',
      mass: 't',
      density: 'kN/m3',
      massFormula: 'volume(m³) × density(kN/m³) ÷ 9.80665 = mass(t)',
    },
    filters,
    scope: {
      included: SCOPE_INCLUDED,
      excluded: SCOPE_EXCLUDED,
      notes: SCOPE_NOTES,
    },
    counts: {
      summaryRows: summary.length,
      detailRows: details.length,
      skipped: skipped.length,
      members: memberIds.size,
    },
  }
  return { ok: true, result: { summary, details, skipped, meta, facets: raw.facets } }
}

/**
 * 从编排服务读取当前文档并计算（不要求求解、不检查锁、不写文档）。
 * HTTP 与 AI 工具共用此入口，保证"无文档 / 无工作台 / 无效过滤"的错误形状一致。
 */
export function readMaterialTakeoff(
  analysis: MaterialTakeoffAnalysisPort | undefined,
  filters: MaterialTakeoffFilters | undefined,
  options: { readonly generatedAt?: string } = {},
): MaterialTakeoffRequestOutcome {
  if (analysis === undefined || typeof analysis.document !== 'function') {
    return {
      ok: false,
      status: 503,
      issues: [
        {
          code: 'capability-missing',
          message:
            '当前配置没有结构工作台（bio-plugin-struct-workbench），无法读取当前项目文档来做工程量统计；' +
            '请先切到 struct 配置并打开一个结构项目。',
          field: 'document',
        },
      ],
    }
  }
  let doc: ProjectDocumentV8
  try {
    doc = analysis.document()
  } catch (error) {
    return {
      ok: false,
      status: 400,
      issues: [
        {
          code: 'quantity-takeoff-no-document',
          message:
            `当前没有打开的结构项目文档：${messageOf(error)}` +
            '请先打开或新建一个结构项目（工程量统计不要求先求解）。',
          field: 'document',
        },
      ],
    }
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return {
      ok: false,
      status: 400,
      issues: [
        {
          code: 'quantity-takeoff-no-document',
          message:
            '当前没有可读取的结构项目文档（document() 返回空值）；请先打开或新建一个结构项目。',
          field: 'document',
        },
      ],
    }
  }
  let revision: number | null = null
  try {
    const resolved = typeof analysis.revision === 'function' ? analysis.revision() : undefined
    if (typeof resolved === 'number' && Number.isFinite(resolved)) revision = resolved
  } catch {
    revision = null
  }
  const generatedAt = options.generatedAt ?? new Date().toISOString()
  const outcome = computeMaterialTakeoff(doc, {
    ...(filters === undefined ? {} : { filters }),
    revision,
    generatedAt,
  })
  if (!outcome.ok) return { ok: false, status: 400, issues: outcome.issues }
  return { ok: true, result: outcome.result }
}

/** 类型窄化便利：工具/HTTP 可直接判断文档是否可用（不抛异常）。 */
export function materialTakeoffDocumentOf(
  analysis: MaterialTakeoffAnalysisPort | undefined,
): ProjectDocumentV8 | undefined {
  if (analysis === undefined || typeof analysis.document !== 'function') return undefined
  try {
    const doc = analysis.document()
    return doc !== null && typeof doc === 'object' ? doc : undefined
  } catch {
    return undefined
  }
}
