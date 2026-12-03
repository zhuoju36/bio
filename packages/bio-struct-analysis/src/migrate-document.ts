/**
 * v4 → v5 文档迁移：**构件按维度命名**（ADR-0028，术语 P1）。
 *
 * ## 为什么提供迁移（与 v3 → v4 不同）
 *
 * ADR-0024 拒绝 v3 → v4 迁移的理由是"语义猜测"：v3 的模型级分析类型无法唯一
 * 解释成每条工况的类型，静默映射会把"我不知道这是什么"伪装成确定的语义。
 * 本迁移不是猜测：映射表是穷举的，且 `beam/column → frame`、`wall/slab →
 * surface` 的**默认派生 IR 逐位不变**（同一 `frame3d` / `shell4`、同一 props、
 * 同一单元编号），因此旧结果继续有效。
 *
 * 唯一的**语义补充**是 `brace/truss → frame`：v4 里它们的默认派生态是
 * "显式失败"，直接改名会从"报错"变成"静默按梁算"（多出本不存在的弯矩）。
 * 迁移为此在两端补 `ry` + `rz` 释放，保留"只受轴力"语义——这会改变派生 IR
 * 与 `inputHash`，相关文档的旧结果必须过期；迁移 issue 会逐类点名。
 *
 * ## 唯一入口
 *
 * 旧 kind 不作为 schema 的兼容输入：`MemberKind`、`validateProjectDocument`、
 * 派生规则只认新值。v4 文档唯一的入口是本文件的 {@link migrateProjectDocument}
 * ——加载入口（演示 `loadProjectDocument`、工作台 `StructModelStore.open`）
 * 已同批接上，校验器自己不迁移（迁移只有一个实现）。
 *
 * ## 纯函数
 *
 * 不读文件、不写文件、不改调用方对象：只在构件上做浅拷贝并替换 `kind` /
 * `surface` / `releases`，其余字段原样共享（文档层按不可变数据处理）。
 */

import {
  FORMAT_VERSION,
  FORMAT_VERSION_V7,
  NODE_SNAP_TOLERANCE,
  READABLE_FORMAT_VERSIONS,
  SHELL_THICKNESS_PARAM,
  nodeKey,
  normalizeNodeRefs,
} from './document.ts'
import type {
  DocumentLink,
  DocumentMember,
  DocumentMemberV7,
  DocumentRigidLinkV7,
  Group,
  GroupV7,
  Joint,
  LoadPatternV7,
  MemberEnd,
  Point3,
  ProjectDocument,
  ProjectDocumentV7,
  Support,
  SupportV7,
  SurfaceCorners,
} from './document.ts'
import { BUILTIN_SECTION_SHAPES } from './section-shapes.ts'
import type { ReleaseDof } from './model.ts'
import { RELEASE_DOFS } from './releases.ts'
import type { DocumentIssue } from './validate-document.ts'

/** 迁移能读取的版本；写入恒为 {@link FORMAT_VERSION}。 */
export type ReadableFormatVersion = (typeof READABLE_FORMAT_VERSIONS)[number]

/** 一次迁移的结果。 */
export interface MigratedDocument {
  /** 迁移后的文档；`formatVersion` 恒为 {@link FORMAT_VERSION}。 */
  readonly document: ProjectDocument
  /** 来源版本：4 / 5（发生了迁移）或 6（幂等原样返回）。 */
  readonly from: ReadableFormatVersion
  /**
   * 迁移期间发现的问题（**汇总型**，不逐构件刷屏）：
   *
   *  - `document-migrated`（warning，汇总信息）：版本 + 各类 kind 的迁移计数；
   *  - `member-kind-brace-to-frame-releases`（warning）：补了只受轴力释放，
   *    并说明 IR / `inputHash` 会变；
   *  - `member-kind-foundation-to-solid`（warning）：迁移出的 solid 只有 points、
   *    没有 `vertices`（4 / 8 点），派生会报 `member-vertices-required`；
   *  - `member-behavior-migration-unsupported`（error）：v4 把 `load-only`
   *    写在框架 / 体块上（旧校验已拒绝），迁移无法静默吸收，交给打开流程拒绝分析。
   */
  readonly issues: readonly DocumentIssue[]
}

/** v4 旧 kind → v5 几何维度；未列出的值不猜（原样保留，由校验器报告）。 */
const KIND_MIGRATION: Readonly<Record<string, 'frame' | 'surface' | 'solid'>> = {
  beam: 'frame',
  column: 'frame',
  brace: 'frame',
  truss: 'frame',
  wall: 'surface',
  slab: 'surface',
  foundation: 'solid',
}

/** 旧 kind 的稳定展示顺序（汇总消息不随输入顺序抖动）。 */
const OLD_KIND_ORDER = ['beam', 'column', 'brace', 'truss', 'wall', 'slab', 'foundation'] as const

/** `brace/truss` 迁移后补的"只受轴力"释放：两端都释放弯曲。 */
const AXIAL_ONLY_RELEASES: readonly ReleaseDof[] = ['ry', 'rz']

/** 汇总消息里最多点名的构件 id 数（网架 9800 根杆会淹掉问题面板）。 */
const MAX_LISTED_MEMBER_IDS = 10

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return '<无法格式化的值>'
  }
}

/** 不可信标量 → 字符串（只用于消息；任何输入都不抛）。 */
function formatScalar(value: unknown): string {
  try {
    return String(value)
  } catch {
    return typeof value
  }
}

/** 把 id 列表写成"5、7、9（另有 N 个未列出）"，避免长列表刷屏。 */
function formatMemberIds(ids: readonly number[]): string {
  if (ids.length === 0) return ''
  const listed = ids.slice(0, MAX_LISTED_MEMBER_IDS).join('、')
  const rest = ids.length - Math.min(ids.length, MAX_LISTED_MEMBER_IDS)
  return rest > 0 ? `${listed}（另有 ${rest} 个未列出）` : listed
}

/**
 * 给 `brace/truss → frame` 的构件补两端 `ry` + `rz` 释放。
 *
 * 返回 `added: false` 表示 releases 写法坏、无法合并——此时调用方报 error，
 * 而不是留下"看着像只受轴力、实际按刚接算"的半迁移对象。
 */
function addAxialOnlyReleases(
  member: Record<string, unknown>,
): { readonly member: Record<string, unknown>; readonly added: boolean } {
  const raw: unknown = member['releases']
  if (raw === undefined) {
    return {
      member: {
        ...member,
        releases: { i: [...AXIAL_ONLY_RELEASES], j: [...AXIAL_ONLY_RELEASES] },
      },
      added: true,
    }
  }
  if (!isRecord(raw)) return { member, added: false }

  const merged: { i?: readonly unknown[]; j?: readonly unknown[] } = {}
  for (const end of ['i', 'j'] as const) {
    const released: unknown = raw[end]
    if (released === undefined) {
      merged[end] = [...AXIAL_ONLY_RELEASES]
      continue
    }
    if (!Array.isArray(released)) return { member, added: false }
    // 保留未知分量（由校验器报 `member-release-invalid`），合法分量按固定顺序输出，
    // 再并上 ry/rz——等价模型必须得到同一 `inputHash`。
    const seen = new Set<unknown>(released)
    seen.add('ry')
    seen.add('rz')
    const ordered: unknown[] = RELEASE_DOFS.filter((dof) => seen.has(dof))
    for (const extra of seen) {
      if (!(RELEASE_DOFS as readonly unknown[]).includes(extra)) ordered.push(extra)
    }
    merged[end] = ordered
  }
  return { member: { ...member, releases: merged }, added: true }
}

/** 迁移一个构件；返回新对象（不改输入）与它带来的计数。 */
interface MemberMigration {
  readonly member: Record<string, unknown>
  readonly oldKind: string | undefined
  readonly newKind: string | undefined
  /** brace/truss 成功补了释放。 */
  readonly releasesAdded: boolean
  /** brace/truss 有 releases 写法坏，无法补释放。 */
  readonly releasesFailed: boolean
  /** 旧 `behavior` 是 load-only 但构件不是面（v4 校验已拒绝）。 */
  readonly loadOnlyOnNonSurface: boolean
}

function migrateMember(raw: unknown): MemberMigration | undefined {
  if (!isRecord(raw)) return undefined
  const oldKind = typeof raw['kind'] === 'string' ? raw['kind'] : undefined
  const newKind = oldKind === undefined ? undefined : KIND_MIGRATION[oldKind]
  const behavior: unknown = raw['behavior']
  const loadOnly = behavior === 'load-only'

  // 先剥掉 v5 已删除的 `behavior` 字段；非 load-only 的旧值（structural / 未知）
  // 都是缺省语义，直接丢弃。未知值不在这里报——v4 校验已拒绝，且迁移不做猜测。
  const { behavior: _droppedBehavior, ...rest } = raw
  void _droppedBehavior

  if (newKind === undefined) {
    // 未知 kind（或文档已经写了新 kind）：不猜，原样交给校验器的
    // `member-kind-unknown`；但旧 `behavior` 已删，load-only 必须报出来。
    return {
      member: rest,
      oldKind,
      newKind: undefined,
      releasesAdded: false,
      releasesFailed: false,
      loadOnlyOnNonSurface: loadOnly,
    }
  }

  if (newKind === 'frame') {
    // v4 的 load-only 只允许面；框架上出现属异常——显式报 error，不静默转刚接。
    if (loadOnly) {
      return {
        member: { ...rest, kind: 'frame' },
        oldKind,
        newKind,
        releasesAdded: false,
        releasesFailed: false,
        loadOnlyOnNonSurface: true,
      }
    }
    if (oldKind === 'brace' || oldKind === 'truss') {
      const result = addAxialOnlyReleases(rest)
      return {
        member: { ...result.member, kind: 'frame' },
        oldKind,
        newKind,
        releasesAdded: result.added,
        releasesFailed: !result.added,
        loadOnlyOnNonSurface: false,
      }
    }
    return {
      member: { ...rest, kind: 'frame' },
      oldKind,
      newKind,
      releasesAdded: false,
      releasesFailed: false,
      loadOnlyOnNonSurface: false,
    }
  }

  if (newKind === 'surface') {
    if (loadOnly) {
      // v4 的 `behavior: 'load-only'` 并入 `surface.behavior = 'none'`。
      return {
        member: {
          ...rest,
          kind: 'surface',
          surface: { ...(isRecord(rest['surface']) ? rest['surface'] : {}), behavior: 'none' },
        },
        oldKind,
        newKind,
        releasesAdded: false,
        releasesFailed: false,
        loadOnlyOnNonSurface: false,
      }
    }
    // 缺省 shell 不写进文档；若已有 surface（新版本写出的 v4）原样保留。
    const surface = isRecord(rest['surface']) ? rest['surface'] : undefined
    return {
      member: {
        ...rest,
        kind: 'surface',
        ...(surface === undefined ? {} : { surface }),
      },
      oldKind,
      newKind,
      releasesAdded: false,
      releasesFailed: false,
      loadOnlyOnNonSurface: false,
    }
  }

  // solid：v4 的 foundation（或新值）——P1 只 fail-closed 占位。
  return {
    member: { ...rest, kind: 'solid' },
    oldKind,
    newKind,
    releasesAdded: false,
    releasesFailed: false,
    loadOnlyOnNonSurface: loadOnly,
  }
}

/* ─────────────────── v5 → v6：截面拆成两个集合 ─────────────────── */

/**
 * 一条 v5 截面定义在 v6 里应该落到哪个集合。
 *
 * 判定顺序（每一步都有明确理由，**不猜**）：
 *  1. 显式 `kind` 最权威：`surface` / `frame`。
 *  2. 被框架构件或 taper 桩号引用 → `frame`。框架需要 `A/Iu/Iv/J`，面口径算不出来；
 *     同一条截面若同时被面引用，**框架优先**并报 `section-kind-mixed-use`——
 *     拆成两类意味着同一 id 只能在一个集合里，面那一侧需要单建一条面截面。
 *  3. 只被面构件引用 → `surface`。只导荷面（`behavior = 'none'`）通常没有厚度，
 *     但它们同样不能留在框架集合里，否则构件引用会悬空。
 *  4. 谁都没引用：有 `params.thickness` 且形状必需尺寸不全 → `surface`
 *     （旧文档里"只带厚度的面截面"）；其余 → `frame`（保持旧口径：原因不明的
 *     截面不能因为暂时没人用就被当成面截面）。
 */
interface SectionUse {
  readonly frameIds: ReadonlySet<number>
  readonly surfaceIds: ReadonlySet<number>
}

function sectionUseOf(members: unknown): SectionUse {
  const frameIds = new Set<number>()
  const surfaceIds = new Set<number>()
  if (!Array.isArray(members)) return { frameIds, surfaceIds }
  for (const entry of members) {
    if (!isRecord(entry)) continue
    const kind: unknown = entry['kind']
    const sectionId: unknown = entry['sectionId']
    if (typeof sectionId === 'number') {
      if (kind === 'frame') frameIds.add(sectionId)
      else if (kind === 'surface') surfaceIds.add(sectionId)
    }
    // taper 桩号只引用框架截面（变截面只对一维构件有意义）。
    const taper: unknown = entry['taper']
    if (isRecord(taper) && Array.isArray(taper['stations'])) {
      for (const station of taper['stations']) {
        if (!isRecord(station)) continue
        const id: unknown = station['sectionId']
        if (typeof id === 'number') frameIds.add(id)
      }
    }
  }
  return { frameIds, surfaceIds }
}

/** 形状的**必需参数**是否齐全（未知形状视为不全）。 */
function shapeRequiredParamsComplete(section: Record<string, unknown>): boolean {
  const shape: unknown = section['shape']
  if (typeof shape !== 'string') return false
  const spec = BUILTIN_SECTION_SHAPES.find((candidate) => candidate.kind === shape)
  if (spec === undefined) return false
  // 组合截面的构成在 `parts`，不是 `params`；它一定是框架截面。
  if (spec.kind === 'composite') return true
  const params: unknown = section['params']
  if (!isRecord(params)) return false
  return Object.entries(spec.params).every(([key, meta]) => {
    if (!meta.required) return true
    const value = params[key]
    return typeof value === 'number' && Number.isFinite(value)
  })
}

/** 截面是否带合法的正厚度。 */
function sectionThickness(section: Record<string, unknown>): number | undefined {
  const params: unknown = section['params']
  if (!isRecord(params)) return undefined
  const value = params[SHELL_THICKNESS_PARAM]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/**
 * 把 v5 的一条截面转成 v6 的形态（去掉旧 `kind`）。
 *
 * surface 的 `shape/properties/principalAngle/outline/parts` 全部丢弃：
 * 面派生只读厚度，留着它们会让人以为"填了形状就能当框架截面用"。
 * `origin` 保留（溯源/去重仍适用）。
 */
function splitSectionEntry(
  section: Record<string, unknown>,
  category: 'frame' | 'surface',
): Record<string, unknown> {
  const { kind: _kind, ...rest } = section
  void _kind
  if (category === 'frame') return rest
  const thickness = sectionThickness(section)
  const origin = rest['origin']
  return {
    id: rest['id'],
    name: rest['name'],
    params: thickness === undefined ? {} : { [SHELL_THICKNESS_PARAM]: thickness },
    ...(origin === undefined ? {} : { origin }),
  }
}

interface SectionSplitResult {
  readonly frameSections: readonly unknown[]
  readonly surfaceSections: readonly unknown[]
  readonly issues: readonly DocumentIssue[]
}

/** 读旧 `sections`，拆成两数组；不改 id、不动 `nextId`。 */
function splitSections(rawSections: unknown, members: unknown): SectionSplitResult {
  const use = sectionUseOf(members)
  const issues: DocumentIssue[] = []
  const frameSections: Record<string, unknown>[] = []
  const surfaceSections: Record<string, unknown>[] = []
  const mixedUseIds: number[] = []

  const entries: readonly unknown[] = Array.isArray(rawSections) ? rawSections : []
  if (!Array.isArray(rawSections)) {
    // 缺字段 / 非数组：交给校验器报 `document-malformed` 更准确，但 v6 已经
    // 没有 `sections` 了，所以这里显式报一条错误并给出空集合。
    issues.push({
      code: 'document-malformed',
      severity: 'error',
      message:
        'v5 文档的 sections 字段不是数组，无法拆成 frameSections / surfaceSections；' +
        '已按空集合写出，构件上的截面引用会以 *-section-missing 报出来。',
      subject: 'sections',
    })
  }

  for (const entry of entries) {
    if (!isRecord(entry)) {
      // 畸形条目：原样放进框架集合，让 v6 校验器按"截面"报错（它会跳过 null，
      // 但至少不会把畸形数据伪装成合法面截面）。
      frameSections.push(entry as unknown as Record<string, unknown>)
      continue
    }
    const id: unknown = entry['id']
    const numericId = typeof id === 'number' ? id : undefined
    const explicitKind: unknown = entry['kind']
    const usedByFrame = numericId !== undefined && use.frameIds.has(numericId)
    const usedBySurface = numericId !== undefined && use.surfaceIds.has(numericId)

    let category: 'frame' | 'surface'
    if (explicitKind === 'surface') {
      category = 'surface'
    } else if (explicitKind === 'frame') {
      category = 'frame'
    } else if (usedByFrame) {
      category = 'frame'
    } else if (usedBySurface) {
      category = 'surface'
    } else if (sectionThickness(entry) !== undefined && !shapeRequiredParamsComplete(entry)) {
      category = 'surface'
    } else {
      category = 'frame'
    }

    if (usedByFrame && usedBySurface && numericId !== undefined) mixedUseIds.push(numericId)
    const migrated = splitSectionEntry(entry, category)
    if (category === 'frame') frameSections.push(migrated)
    else surfaceSections.push(migrated)
  }

  const summary =
    `已把 sections 拆成 frameSections（${frameSections.length} 条）与 ` +
    `surfaceSections（${surfaceSections.length} 条），id 与 nextId 均未改动。`
  issues.push({
    code: 'document-migrated',
    severity: 'warning',
    message:
      `文档已从 v5 迁移到 v6（框架截面与面截面拆成两个集合，ADR-0045）：${summary}` +
      '构件与 taper 的 sectionId 未重写；框架构件只能引用 frameSections，' +
      '面构件只能引用 surfaceSections。',
    subject: 'formatVersion',
  })

  if (mixedUseIds.length > 0) {
    issues.push({
      code: 'section-kind-mixed-use',
      severity: 'error',
      message:
        `${mixedUseIds.length} 条截面同时被框架构件与面构件引用（id ${formatMemberIds(mixedUseIds)}）；` +
        'v6 里同一 id 只能属于一个集合，迁移把它们留在 frameSections，' +
        '面构件的那侧引用因此悬空（会报 surface-section-missing）。' +
        '请为这些面构件新建面截面并改引用，或删除它们对截面的引用。',
    })
  }

  return { frameSections, surfaceSections, issues }
}

/**
 * v4 → v5 的纯迁移（构件按维度命名）。
 *
 * 单独成函数的原因：v4 文档要**链式**过两道迁移（v4→v5→v6，ADR-0028 + ADR-0045），
 * 把两步写在一个大函数里容易出现"先拆截面、后改写构件 kind"这类顺序错误——
 * 截面拆分必须看到 v5 的 `kind`，所以先完成本步。
 *
 * 不改调用方对象；畸形构件条目原样保留，留给校验器报 `document-malformed`。
 */
function migrateV4ToV5(raw: Record<string, unknown>): {
  readonly document: Record<string, unknown>
  readonly issues: readonly DocumentIssue[]
} {
  // ── v4 → v5：逐构件机械迁移 ────────────────────────────────────
  const issues: DocumentIssue[] = []
  const counts = new Map<string, number>()
  const braceIds: number[] = []
  const foundationIds: number[] = []
  const loadOnlyViolationIds: number[] = []
  const releaseFailureIds: number[] = []

  const rawMembers: unknown = raw['members']
  let migratedMembers: ProjectDocument['members'] | undefined

  if (Array.isArray(rawMembers)) {
    migratedMembers = rawMembers.map((entry): unknown => {
      const migrated = migrateMember(entry)
      if (migrated === undefined) return entry
      if (migrated.oldKind !== undefined && migrated.newKind !== undefined) {
        counts.set(migrated.oldKind, (counts.get(migrated.oldKind) ?? 0) + 1)
      }
      const id = typeof migrated.member['id'] === 'number' ? migrated.member['id'] : undefined
      if (migrated.releasesAdded && id !== undefined) braceIds.push(id)
      if (migrated.releasesFailed && id !== undefined) releaseFailureIds.push(id)
      if (migrated.oldKind === 'foundation' && id !== undefined) foundationIds.push(id)
      if (migrated.loadOnlyOnNonSurface && id !== undefined) loadOnlyViolationIds.push(id)
      return migrated.member
    }) as unknown as ProjectDocument['members']
  }

  // 断言说明：这里只把版本号改成 v5、按映射表改写 members，其余字段原样保留；
  // 结构是否自洽由 validateProjectDocument 负责，迁移不假装已经校验过。
  // ── 模型级 `segmentsPerMember`：v5 已删除（构件细分将来是构件级设置）──
  // 丢弃并显式 warning；**不**把它复制到每个构件上（那会把段数乘爆）。
  let analysisConfig: unknown = raw['analysisConfig']
  let removedSegments = false
  if (isRecord(analysisConfig)) {
    const discretization: unknown = analysisConfig['discretization']
    if (isRecord(discretization) && Object.hasOwn(discretization, 'segmentsPerMember')) {
      removedSegments = true
      // 解构掉已删除的键；其余设置（shellTargetSize）原样保留。
      const { segmentsPerMember: _removedSegments, ...restDiscretization } = discretization
      void _removedSegments
      analysisConfig = { ...analysisConfig, discretization: restDiscretization }
    }
  }

  const document = {
    ...raw,
    formatVersion: FORMAT_VERSION,
    ...(migratedMembers === undefined ? {} : { members: migratedMembers }),
    ...(removedSegments ? { analysisConfig } : {}),
  } as unknown as ProjectDocument

  // ── 汇总 info：不逐构件刷屏 ────────────────────────────────────
  const parts: string[] = []
  for (const kind of OLD_KIND_ORDER) {
    const count = counts.get(kind)
    if (count === undefined || count === 0) continue
    if (kind === 'beam' || kind === 'column' || kind === 'brace' || kind === 'truss') {
      const suffix = kind === 'brace' || kind === 'truss' ? '（两端补 ry+rz 释放）' : ''
      parts.push(`${kind} ${count} → frame${suffix}`)
    } else if (kind === 'wall' || kind === 'slab') {
      parts.push(`${kind} ${count} → surface`)
    } else {
      parts.push(`${kind} ${count} → solid`)
    }
  }
  const summary = parts.length > 0 ? `：${parts.join('；')}` : '（无 v4 kind 需要改写）'
  issues.push({
    code: 'document-migrated',
    severity: 'warning',
    message:
      `文档已从 v4 迁移到 v5（构件按维度命名，ADR-0028）${summary}。` +
      '纯改名（beam/column → frame、wall/slab → surface）的默认派生 IR 逐位不变，' +
      '旧结果继续有效；brace/truss 补释放会改变 IR 与 inputHash，相关旧结果需重算。' +
      '写出时只写 v5，文档里不再出现旧 kind。',
    subject: 'formatVersion',
  })

  if (braceIds.length > 0) {
    issues.push({
      code: 'member-kind-brace-to-frame-releases',
      severity: 'warning',
      message:
        `${braceIds.length} 个 brace/truss 构件迁移为 frame，并在两端补了 ry+rz 释放` +
        `（构件 ${formatMemberIds(braceIds)}）：旧版默认派生对它们显式失败；直接改名会` +
        '静默按受弯梁算（多出本不存在的弯矩），补释放保留"只受轴力"语义。' +
        '代价是派生 IR 与 inputHash 改变——这些构件的旧结果必须重算。',
    })
  }
  if (foundationIds.length > 0) {
    issues.push({
      code: 'member-kind-foundation-to-solid',
      severity: 'warning',
      message:
        `${foundationIds.length} 个 foundation 构件迁移为 solid（构件 ${formatMemberIds(foundationIds)}）：` +
        '迁移出来的是"体块身份"，但**没有几何**——P5.1 的 solid 必须给出 4 个（tet4）' +
        '或 8 个（hex8）`vertices`，而 v4 的 foundation 只有两个控制点。' +
        '派生会显式报 `member-vertices-required`，不会静默按面 / 梁算。' +
        '请为这些构件补 vertices（体块几何坐标），或若它其实是筏板 / 条形基础，请改建成 surface。',
    })
  }
  if (releaseFailureIds.length > 0) {
    issues.push({
      code: 'member-release-invalid',
      severity: 'error',
      message:
        `${releaseFailureIds.length} 个 brace/truss 构件（构件 ${formatMemberIds(releaseFailureIds)}）的 ` +
        'releases 写法坏，无法补齐只受轴力释放；迁移后它们不会按只受轴力处理。' +
        '请把这些构件的 releases 修正为 `{ i?: [...], j?: [...] }` 后重新迁移。',
    })
  }
  if (removedSegments) {
    issues.push({
      code: 'analysis-segments-per-member-removed',
      severity: 'warning',
      message:
        'v4 文档里的模型级离散化设置 analysisConfig.discretization.segmentsPerMember ' +
        '已在 v5 删除（构件细分将是**构件级**设置，后续任务实现）。' +
        '迁移已丢弃该字段并保留 shellTargetSize；模型级细分设置从未参与派生、' +
        '不影响 inputHash，因此不会改变已有结果，也**不会**被复制到所有构件上。',
      subject: 'analysisConfig.discretization',
    })
  }
  if (loadOnlyViolationIds.length > 0) {
    issues.push({
      code: 'member-behavior-migration-unsupported',
      severity: 'error',
      message:
        `${loadOnlyViolationIds.length} 个非面构件（构件 ${formatMemberIds(loadOnlyViolationIds)}）在 v4 里声明了 ` +
        "behavior='load-only'：旧校验已把它当 error（框架 / 体块没有'虚面'概念），" +
        'v5 删除了该字段，迁移无法在不丢荷载语义的前提下吸收它。' +
        '这些构件的 behavior 已被丢弃，文档存在 error，打开后不能分析；' +
        '请把它们改成 surface（surface.behavior = none）或删除该字段。',
    })
  }

  return { document: document as unknown as Record<string, unknown>, issues }
}

/**
 * **语义迁移**：把工况里 legacy 内联的反应谱点列提升为 `responseSpectra[]` 定义。
 *
 * 与格式版本无关（v6 文档也可能带 legacy 内联谱）：它不改变 `formatVersion`，
 * 只把"谱数据内联在工况里"改成"定义 + `spec.spectrumId` 引用"。迁移后派生层
 * 解析出的谱点列与内联时**逐位一致**（点列 / 插值 / 量纲原样保留），所以
 * `inputHash` 不变、旧结果继续有效。
 *
 * 幂等：已有 `spectrumId` 的工况不动；多跑几次不会重复建定义。
 *
 * 不迁移的情况（保持 legacy 可读，由校验器按旧规则报告）：
 *  - 谱是 `kind: 'reference'`（具名谱函数注册表不存在，无法造定义）；
 *  - `points` 不是非空数组 / `valueKind` 非法（畸形数据不该被"修好"）。
 *
 * @returns 新文档 + 一条 `document-migrated` warning（有迁移时）。
 */
export function migrateLegacyResponseSpectra(document: ProjectDocument): {
  readonly document: ProjectDocument
  readonly issues: readonly DocumentIssue[]
} {
  const raw = document as unknown as Record<string, unknown>
  const rawCases: unknown = raw['loadCases']
  if (!Array.isArray(rawCases)) return { document, issues: [] }
  const existing = Array.isArray(raw['responseSpectra'])
    ? (raw['responseSpectra'] as readonly Record<string, unknown>[])
    : []
  let nextId = typeof raw['nextId'] === 'number' && Number.isInteger(raw['nextId']) ? raw['nextId'] : 1
  const usedIds = new Set<number>()
  const usedNames = new Set<string>()
  for (const entry of existing) {
    if (!isRecord(entry)) continue
    const id: unknown = entry['id']
    if (typeof id === 'number' && Number.isInteger(id)) {
      usedIds.add(id)
      if (id >= nextId) nextId = id + 1
    }
    const name: unknown = entry['name']
    if (typeof name === 'string') usedNames.add(name)
  }

  const added: Record<string, unknown>[] = []
  const migratedCaseNames: string[] = []
  let changed = false
  const nextCases = rawCases.map((rawCase) => {
    if (!isRecord(rawCase) || rawCase['type'] !== 'response-spectrum') return rawCase
    const spec: unknown = rawCase['spec']
    if (!isRecord(spec)) return rawCase
    if (spec['spectrumId'] !== undefined) return rawCase
    const spectrum: unknown = spec['spectrum']
    if (!isRecord(spectrum) || spectrum['kind'] !== 'inline') return rawCase
    const points: unknown = spectrum['points']
    const valueKind: unknown = spectrum['valueKind']
    if (!Array.isArray(points) || points.length === 0) return rawCase
    if (valueKind !== 'acceleration' && valueKind !== 'displacement') return rawCase

    const caseName = typeof rawCase['name'] === 'string' ? rawCase['name'] : '反应谱工况'
    let name = `${caseName} 谱`
    let suffix = 2
    while (usedNames.has(name)) {
      name = `${caseName} 谱 ${suffix}`
      suffix += 1
    }
    usedNames.add(name)
    const id = nextId
    nextId += 1
    usedIds.add(id)
    const damping: unknown = spec['damping']
    const interpolation: unknown = spectrum['interpolation']
    added.push({
      id,
      name,
      points: points.map((point) => ({ ...(isRecord(point) ? point : {}) })),
      damping:
        typeof damping === 'number' && Number.isFinite(damping) && damping >= 0 && damping < 1
          ? damping
          : 0.05,
      unit: valueKind === 'displacement' ? 'm' : 'm/s²',
      ...(interpolation === 'log-log' ? { interpolation: 'log-log' as const } : {}),
      description: '由旧版工况内联谱自动迁移（点列与量纲原样保留）',
    })
    const { spectrum: _legacy, ...restSpec } = spec
    void _legacy
    changed = true
    migratedCaseNames.push(caseName)
    return { ...rawCase, spec: { ...restSpec, spectrumId: id } }
  })

  if (!changed) return { document, issues: [] }
  const nextDocument = {
    ...raw,
    responseSpectra: [...existing, ...added],
    loadCases: nextCases,
    nextId,
  } as unknown as ProjectDocument
  return {
    document: nextDocument,
    issues: [
      {
        code: 'document-migrated',
        severity: 'warning',
        subject: 'responseSpectra',
        message:
          `已把 ${migratedCaseNames.length} 条工况的内联反应谱迁移为命名谱库定义` +
          `（${migratedCaseNames.map((name) => JSON.stringify(name)).join('、')}）。` +
          '谱点列、插值方式与量纲逐位保留，派生结果与迁移前一致；' +
          '此后可在「定义 → 反应谱」里统一编辑，工况按 spectrumId 引用。',
      },
    ],
  }
}

/**
 * 把 v4 / v5 文档迁移到 v6（链式：v4→v5→v6）。
 *
 * - 读 `4 | 5 | 6`；其它版本抛 `format-version-unsupported`；
 * - 纯函数：不改调用方对象；`v6` 原样返回且不重复加 warning（幂等）；
 * - 不可迁移的输入（非对象、版本不支持）抛带稳定前缀的错误；畸形构件条目
 *   留给 `validateProjectDocument` 报 `document-malformed`，不在这里猜。
 *
 * @throws 文档不是对象、或 `formatVersion` 不在 {@link READABLE_FORMAT_VERSIONS} 时。
 */
export function migrateProjectDocument(raw: unknown): MigratedDocument {
  if (!isRecord(raw)) {
    throw new Error(
      `document-malformed: 文档必须是对象（实际 ${describeValue(raw)}）；无法迁移，请检查文件内容。`,
    )
  }
  const version: unknown = raw['formatVersion']
  if (!(READABLE_FORMAT_VERSIONS as readonly unknown[]).includes(version)) {
    throw new Error(
      `format-version-unsupported: 文档格式版本为 ${describeValue(version)}；` +
        `迁移入口只接受 v${READABLE_FORMAT_VERSIONS.join(' / v')}（写入恒为 v${FORMAT_VERSION}）。` +
        '更早的版本是破坏性变更（ADR-0024），需要重建；更新的版本请升级程序。',
    )
  }

  if (version === FORMAT_VERSION) {
    // 幂等：v6 的结构迁移原样返回；但**语义迁移**（legacy 内联谱 → 命名谱库）
    // 仍要跑一次：它不改变格式版本，只把"工况里内联的谱点列"提升为定义。
    // 幂等性由 `migrateLegacyResponseSpectra` 自己保证（已有 spectrumId 不重做）。
    const spectra = migrateLegacyResponseSpectra(raw as unknown as ProjectDocument)
    return {
      document: spectra.document,
      from: FORMAT_VERSION,
      issues: spectra.issues,
    }
  }

  const issues: DocumentIssue[] = []
  const from: ReadableFormatVersion = version === 4 ? 4 : 5
  const v4 = version === 4 ? migrateV4ToV5(raw) : undefined
  const v5Document: Record<string, unknown> = v4 === undefined ? raw : v4.document
  if (v4 !== undefined) issues.push(...v4.issues)

  // ── v5 → v6：截面拆成 frameSections / surfaceSections ────────────
  const split = splitSections(v5Document['sections'], v5Document['members'])
  const { sections: _removedSections, ...rest } = v5Document
  void _removedSections
  const document = {
    ...rest,
    formatVersion: FORMAT_VERSION,
    frameSections: split.frameSections,
    surfaceSections: split.surfaceSections,
  } as unknown as ProjectDocument
  issues.push(...split.issues)

  // ── 语义迁移：legacy 内联谱 → 命名反应谱库（与格式版本无关）────────
  // 放在截面拆分之后：它只读 loadCases / responseSpectra，与 v4/v5 的字段
  // 改写互不影响。迁移后的工况只保留 spectrumId，IR 解析出的点列与内联时
  // 逐位一致，因此旧结果不会被无谓判成过期。
  const spectra = migrateLegacyResponseSpectra(document)
  issues.push(...spectra.issues)
  const migratedDocument = spectra.document

  // v4 链式迁移会产生**两条** `document-migrated`（v4→v5 的构件改名、v5→v6 的
  // 截面拆分）。问题面板与调用方按 code 取值时只能看到最后一条，所以合并成
  // 一条汇总：两段说明都保留，顺序是先构件、后截面。
  const merged: DocumentIssue[] = []
  for (const issue of issues) {
    const existing = merged.find(
      (candidate) => candidate.code === 'document-migrated' && issue.code === 'document-migrated',
    )
    if (existing === undefined) {
      merged.push(issue)
    } else {
      merged[merged.indexOf(existing)] = {
        ...existing,
        message: `${existing.message}\n${issue.message}`,
      }
    }
  }

  return { document: migratedDocument, from, issues: merged }
}

/* ═══════════════════════════════════════════════════════════════════════
 * v6 → v7 迁移 + v6 只读视图（Phase 1）
 *
 * 参考 `docs/schema-v3-joints-refactor-plan.md` §5 Phase 1：
 *  - `migrateV6ToV7`：坐标 → joints（1 µm 合并，**按 v6 派生时的结点顺序分配 id**，
 *    保证"迁移后重新派生出的 IR fingerprint / 结点编号"与 v6 一致）；
 *  - `toV6View`：把 v7 投影回 v6 形状，供尚未迁移的代码与验收脚本使用（@deprecated）。
 * ═══════════════════════════════════════════════════════════════════════ */

/** v6 → v7 迁移报告。 */
export interface V6ToV7MigrationReport {
  /**
   * 被 1 µm 容差**合并掉**的坐标个数：
   * `全部控制点出现次数 − 唯一 joint 数`。
   *
   * 用户据此确认"迁移没有把本应分开的点合在一起"（计划 §6 风险对策）。
   */
  readonly mergedPointCount: number
  /** 迁移出的唯一 joint 数。 */
  readonly jointCount: number
  /**
   * Link 并入 `members` 时因 id 已被占用而重发的编号：`{ from, to }`（按输入顺序）。
   *
   * 空数组 = 没有冲突。调用方若需要把旧的外部引用（结果标注 / 脚本里写死的
   * Link id）映射回迁移后的构件 id，用这张表；`toV6View` 投影出的 Link 用的是
   * `to`（v7 的唯一身份），`from` 只保留在这里，不写回文档。
   */
  readonly remappedLinkIds: readonly { readonly from: number; readonly to: number }[]
  /** 迁移期间发现的问题（汇总型，不逐构件刷屏）。 */
  readonly issues: readonly DocumentIssue[]
}

/** 一次 v6 → v7 迁移的结果。 */
export interface MigratedV7Document {
  readonly document: ProjectDocumentV7
  readonly from: 6
  /** 与 `report.issues` 同一份清单；对齐 {@link migrateProjectDocument} 的返回形状。 */
  readonly issues: readonly DocumentIssue[]
  readonly report: V6ToV7MigrationReport
}

/** 结点坐标的运行时守卫（外部 v6 文档不可信）。 */
function isPoint3Value(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

interface JointTableBuilder {
  readonly joints: Joint[]
  readonly byKey: Map<string, number>
  /** 所有控制点出现次数（含被合并的重复点）。 */
  occurrences: number
}

/**
 * 把一个坐标并入 joint 表：1 µm 内已有结点则复用，否则新建。
 *
 * **id 按调用顺序从 1 递增**，与 `bio-struct-model/src/derive.ts` 的
 * `nodeOf`（`id = nodes.length + 1`）同一口径。调用顺序必须复刻派生的遍历顺序
 * （见 {@link migrateV6ToV7}），否则 joint id 会与旧结果里的结点编号错位。
 */
function addJoint(builder: JointTableBuilder, point: Point3): number {
  builder.occurrences += 1
  const key = nodeKey(point, NODE_SNAP_TOLERANCE)
  const existing = builder.byKey.get(key)
  if (existing !== undefined) return existing
  const id = builder.joints.length + 1
  builder.byKey.set(key, id)
  builder.joints.push({ id, coords: [point[0], point[1], point[2]] })
  return id
}

/** 读 v6 构件的**几何来源点**（顺序即派生落结点的顺序）。 */
function v6MemberGeometryPoints(kind: unknown, member: Record<string, unknown>): unknown {
  // 面（含 load-only 虚面）的派生结点来自 corners：`points` 只是两个锚点角点，
  // 若先按 points 落结点会让 id 顺序变成 c0、c2、c1、c3（与派生不同）。
  if (kind === 'surface') {
    return Array.isArray(member['corners']) ? member['corners'] : member['points']
  }
  if (kind === 'solid') return member['vertices']
  return member['points']
}

/**
 * 解析 v6 `{member, end}` 锚点对应的 v7 joint id。
 *
 * 与派生层 `memberAnchorPoints` 同一口径：
 *  - frame：`points[0]` / `points[last]`；
 *  - surface：`points[0] = corners[0]`、`points[last] = corners[2]`；
 *  - solid：`points` 可省略，锚点回退到 `vertices[0]` / `vertices[last]`。
 *
 * 返回 `undefined` 表示锚点无法解析（构件不存在 / 几何缺失），调用方必须报
 * issue 而不是造一个假 joint。
 */
function resolveV6AnchorJoint(
  target: unknown,
  memberById: ReadonlyMap<number, Record<string, unknown>>,
  jointsByMember: ReadonlyMap<number, readonly number[]>,
): number | undefined {
  if (!isRecord(target)) return undefined
  if (target['kind'] !== 'member-end') return undefined
  const memberId: unknown = target['member']
  const end: unknown = target['end']
  if (typeof memberId !== 'number' || (end !== 'i' && end !== 'j')) return undefined
  const member = memberById.get(memberId)
  const joints = jointsByMember.get(memberId)
  if (member === undefined || joints === undefined || joints.length === 0) return undefined
  if (end === 'i') return joints[0]
  if (member['kind'] === 'surface') return joints[2] ?? joints[joints.length - 1]
  return joints[joints.length - 1]
}

/** v6 实体里参与 `nextId` 高水位的最大 id（含非法条目时忽略）。 */
function maxV6EntityId(document: Record<string, unknown>): number {
  const collections = [
    'members',
    'frameSections',
    'surfaceSections',
    'materials',
    'groups',
    'supports',
    'links',
    'rigidLinks',
    'patterns',
    'timeFunctions',
    'massSources',
    'responseSpectra',
  ] as const
  let max = 0
  for (const key of collections) {
    const collection: unknown = document[key]
    if (!Array.isArray(collection)) continue
    for (const entry of collection) {
      if (!isRecord(entry)) continue
      const id: unknown = entry['id']
      if (typeof id === 'number' && Number.isInteger(id) && id > max) max = id
    }
  }
  return max
}

/**
 * v6 → v7 的**打开的迁移入口**（历史文件格式）。
 *
 * 只做版本前置条件（由 {@link documentV7FromV6Shape} 内的检查承担）并复用同一份
 * "坐标形状 → joints" 构造核心。后者也被最小模型构造（`normalizeDocumentV7`）
 * 与测试夹具复用——它不是版本兼容层，而是构造 v7 文档的唯一实现；将来的
 * v4/v5/v6 打开路径删除后，这个核心保留。
 */
export function migrateV6ToV7(document: ProjectDocument): MigratedV7Document {
  return documentV7FromV6Shape(document)
}

/**
 * 把 **v6 文档迁移到 v7**（joints 一等实体）。
 *
 * 纯函数、确定性：同一输入永远得到逐位相同的输出（重复调用幂等）；不改调用方
 * 对象，所有数组都是新数组，属性对象按 v6 的浅拷贝共享（文档层按不可变数据
 * 处理）。
 *
 * ## id 顺序为什么重要
 *
 * 派生结点 id 是"构件遍历顺序 + 每个构件控制点顺序 + 先到先得"分配的。
 * 迁移必须**复刻同一遍历顺序**（members 原序 → 每个构件的几何来源点 → links
 * 原序 → rigidLinks → isolatedNodes），否则同一个物理结点在 v7 里会拿到不同
 * 编号，Phase 3 的"文档 joint id == 结果结点编号"不变量就不成立。这里调用
 * `addJoint` 的顺序与 `derive.ts` 的 `nodeOf` 调用顺序逐点对应：
 *
 * ```text
 * members 循环（surface 用 corners、solid 用 vertices、frame 用 points）
 *   → links 循环（positions[0]、positions[1]）
 *   → 刚性连接两端（派生不建结点，只追加在末尾，不影响前缀编号）
 *   → isolatedNodes（派生不建结点，只追加在末尾）
 * ```
 *
 * 已知边界：`segments` / `taper` / 虚面导荷切分会在派生期插入**内部结点**，
 * 它们没有文档身份，不会进入 joints；因此这些模型里"joint id 与派生结点号
 * 逐位一致"只在文档控制点范围内成立（Phase 3 用 `an:<n>` 命名空间处理内部
 * 结点）。迁移后的 v6 视图仍逐位还原原始文档，所以 IR 对拍不受影响。
 *
 * ## Link 并入 members 时的 id 撞号
 *
 * v6 的 `links[]` 与 `members[]` 是两类实体，但共用 `nextId` 高水位线；手写
 * 文档常把它们当成两套命名空间、各自从 1 排号，于是 `link.id` 可能与某个
 * `member.id` 相同。并入 v7 `members` 后这就是 `member-duplicate`，文档直接
 * 打不开。迁移在这里**从 `nextId` 水位线重新发号**（而不是报错让人手工改）：
 *  - `nextId` 先按既有口径归一成 `max(声明值, 现有最大 id + 1)`，新号从它起发；
 *  - 每条撞号 Link 的新号是 `nextId`、`nextId + 1`……，并把最终水位线写回文档；
 *  - 重映射表放进 `report.remappedLinkIds`，同时写一条 `link-id-remapped`
 *    warning，用户能追溯"旧 Link 3 → 新构件 12"。
 *
 * v6 文档里**没有反向引用 Link id 的字段**：编组成员关系存在对象侧
 * （`Link.groupIds`，引用的是组 id，不受影响），支座 / 结点荷载锚构件端点、
 * 刚性连接锚坐标，因此除 Link 自己的身份外没有别的引用需要改写。Link 的
 * `positions` 已经在前一步并入 joint 表，重发号不改变几何或派生结果。
 *
 * ## 迁移报告
 *
 * `mergedPointCount` 与 `joints` 让用户复核"有没有把本应分开的点合并"
 * （计划 §6）。引用不到的坐标（悬空 `Group.nodeRefs`、坏支座锚点、坏荷载锚点）
 * 不猜、不造假实体，逐条写进 `issues`。
 *
 * @throws 文档不是对象、或 `formatVersion` 不是 6 时（v4/v5 请先跑
 *         {@link migrateProjectDocument}）。
 */
export function documentV7FromV6Shape(document: ProjectDocument): MigratedV7Document {
  if (!isRecord(document)) {
    throw new Error(
      `document-malformed: 文档必须是对象（实际 ${describeValue(document)}）；无法迁移，请检查文件内容。`,
    )
  }
  if (document['formatVersion'] !== FORMAT_VERSION) {
    throw new Error(
      `format-version-unsupported: v6 → v7 迁移只接受 v${FORMAT_VERSION}（实际 ${describeValue(document['formatVersion'])}）；` +
        'v4 / v5 请先调用 migrateProjectDocument 迁移到 v6。',
    )
  }

  const raw = document as unknown as Record<string, unknown>
  const issues: DocumentIssue[] = []
  const builder: JointTableBuilder = { joints: [], byKey: new Map(), occurrences: 0 }

  // ── 1. members：几何来源点 → joints ─────────────────────────────
  const rawMembers: unknown = raw['members']
  const v6Members: readonly unknown[] = Array.isArray(rawMembers) ? rawMembers : []
  if (!Array.isArray(rawMembers)) {
    issues.push({
      code: 'document-malformed',
      severity: 'error',
      message: 'v6 文档的 members 不是数组；迁移按空构件集合继续，v7 校验会报同类问题。',
      subject: 'members',
    })
  }
  const membersById = new Map<number, Record<string, unknown>>()
  const jointsByMember = new Map<number, readonly number[]>()
  const membersV7: Record<string, unknown>[] = []
  /**
   * 已被构件占用的 id（含畸形构件里的合法正整数）。
   *
   * Link 并入 `members` 时按这张表判撞号：v6 允许 `links[].id` 与 `members[].id`
   * 落在同一个数字上（两类实体分数组存放），v7 只有一个 `members` 数组，
   * 同号会变成 `member-duplicate`。
   */
  const usedMemberIds = new Set<number>()
  /** 撞号 Link 的重映射（按输入顺序），进报告供外部引用追溯。 */
  const remappedLinkIds: { readonly from: number; readonly to: number }[] = []

  for (const [index, entry] of v6Members.entries()) {
    if (!isRecord(entry)) {
      // 畸形条目原样保留（转成空对象形状会掩盖问题），交给 v7 校验的 members 检查。
      membersV7.push(entry as unknown as Record<string, unknown>)
      continue
    }
    const id: unknown = entry['id']
    const memberLabel =
      typeof id === 'number' ? `构件 ${id}` : `members[${index}]`
    if (typeof id === 'number' && Number.isInteger(id)) {
      membersById.set(id, entry)
      usedMemberIds.add(id)
    }
    const kind: unknown = entry['kind']
    const geometry: unknown = v6MemberGeometryPoints(kind, entry)
    const joints: number[] = []
    if (!Array.isArray(geometry)) {
      issues.push({
        code: 'member-joints-missing',
        severity: 'error',
        message:
          `${memberLabel}（${formatScalar(kind)}）没有可迁移的几何来源点：` +
          (kind === 'solid' ? 'solid 需要 vertices（4 / 8 个顶点）' : '需要 points / corners 数组') +
          '。迁移不会猜几何；该构件在 v7 里 joints 为空，请先修正 v6 文档再迁移。',
        subject: typeof id === 'number' ? id : `members[${index}]`,
      })
    } else {
      for (const [pointIndex, point] of geometry.entries()) {
        if (!isPoint3Value(point)) {
          issues.push({
            code: 'member-point-invalid',
            severity: 'error',
            message:
              `${memberLabel} 的第 ${pointIndex + 1} 个控制点=${describeValue(point)} 不是 3 个有限数（米）；` +
              '已跳过该点，请修正几何后再迁移。',
            subject: typeof id === 'number' ? id : `members[${index}]`,
          })
          continue
        }
        joints.push(addJoint(builder, point))
      }
    }
    if (typeof id === 'number' && Number.isInteger(id)) jointsByMember.set(id, joints)

    const { points: _points, corners: _corners, vertices: _vertices, ...rest } = entry
    void _points
    void _corners
    void _vertices
    membersV7.push({ ...rest, joints })
  }

  // ── 2. links：v6 独立实体 → v7 `kind: 'link'` 构件 ─────────────
  //
  // 发号水位线提前算好：Link 与构件撞号时要从这里发新号（见文件头"Link 并入
  // members 时的 id 撞号"）。口径与文末归一 `nextId` 完全一致——声明值非法时
  // 按 1 起，且必须大于任何现有实体 id，否则新号会撞上别的集合。
  const originalNextId: unknown = raw['nextId']
  const nextIdCandidate =
    typeof originalNextId === 'number' && Number.isInteger(originalNextId) && originalNextId >= 1
      ? originalNextId
      : 1
  const maxEntityId = maxV6EntityId(raw)
  let nextEntityId = Math.max(nextIdCandidate, maxEntityId + 1)
  const rawLinks: unknown = raw['links']
  const v6Links: readonly unknown[] = Array.isArray(rawLinks) ? rawLinks : []
  for (const [index, link] of v6Links.entries()) {
    if (!isRecord(link)) {
      issues.push({
        code: 'link-malformed',
        severity: 'error',
        message: `links[${index}] 不是对象；迁移按空几何继续，v7 校验会报。`,
        subject: `links[${index}]`,
      })
      continue
    }
    const id: unknown = link['id']
    let memberId: unknown = id
    // 只有合法正整数才参与撞号判定；畸形 id 原样保留，交给 v7 校验报
    // `member-id-invalid`（迁移不在这里替用户猜编号）。
    if (typeof id === 'number' && Number.isInteger(id) && id > 0 && usedMemberIds.has(id)) {
      const replacement = nextEntityId
      nextEntityId += 1
      memberId = replacement
      remappedLinkIds.push({ from: id, to: replacement })
    } else if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
      usedMemberIds.add(id)
    }
    const positions: unknown = link['positions']
    const joints: number[] = []
    if (!Array.isArray(positions) || positions.length !== 2) {
      issues.push({
        code: 'link-positions-missing',
        severity: 'error',
        message:
          `连接 ${formatScalar(id)} 的 positions 必须是两个坐标（米）；实际 ${describeValue(positions)}。` +
          'v7 的 link 也是构件，必须给出两个 joint。',
        subject: typeof id === 'number' ? id : `links[${index}]`,
      })
    } else {
      for (const point of positions) {
        if (!isPoint3Value(point)) {
          issues.push({
            code: 'link-position-invalid',
            severity: 'error',
            message: `连接 ${formatScalar(id)} 有一个端点坐标=${describeValue(point)} 不是 3 个有限数（米）。`,
            subject: typeof id === 'number' ? id : `links[${index}]`,
          })
          continue
        }
        joints.push(addJoint(builder, point))
      }
    }
    const { positions: _positions, id: _id, ...rest } = link
    void _positions
    void _id
    membersV7.push({
      ...rest,
      // 未撞号时写回原 id（保持"迁移不改动已有编号"）；撞号时用新号。
      ...(memberId === undefined ? {} : { id: memberId }),
      kind: 'link',
      joints,
    })
  }

  if (remappedLinkIds.length > 0) {
    issues.push({
      code: 'link-id-remapped',
      severity: 'warning',
      message:
        `v6 的 Link 与构件各自记号，有 ${remappedLinkIds.length} 条 Link 的 id 已被构件或前面的 Link 占用；` +
        '并入 v7 members 后同号会让文档打开失败（member-duplicate）。' +
        '迁移已从 nextId 水位线重新发号并同步更新文档里的引用：' +
        remappedLinkIds.map((entry) => `${entry.from} → ${entry.to}`).join('、') +
        '。Link 的几何 / 刚度 / 编组成员关系原样保留；' +
        '外部若保存过旧 Link id，请按这里列出的映射更新。',
      subject: 'links',
    })
  }

  // ── 3. rigidLinks：positions → master / slave joint ───────────
  const rawRigidLinks: unknown = raw['rigidLinks']
  const v6RigidLinks: readonly unknown[] = Array.isArray(rawRigidLinks) ? rawRigidLinks : []
  const rigidLinksV7: DocumentRigidLinkV7[] = []
  for (const [index, link] of v6RigidLinks.entries()) {
    if (!isRecord(link)) continue
    const id: unknown = link['id']
    const positions: unknown = link['positions']
    if (!Array.isArray(positions) || positions.length !== 2) {
      issues.push({
        code: 'rigid-link-positions-missing',
        severity: 'error',
        message:
          `刚性连接 ${formatScalar(id)} 的 positions 必须是两个坐标（米）；实际 ${describeValue(positions)}。` +
          'v7 的刚性连接直接引用 master / slave joint，坐标无法解析。',
        subject: typeof id === 'number' ? id : `rigidLinks[${index}]`,
      })
      continue
    }
    const resolved: number[] = []
    for (const point of positions) {
      if (!isPoint3Value(point)) continue
      resolved.push(addJoint(builder, point))
    }
    const master = resolved[0]
    const slave = resolved[1]
    if (master === undefined || slave === undefined || typeof id !== 'number') {
      issues.push({
        code: 'rigid-link-position-invalid',
        severity: 'error',
        message: `刚性连接 ${formatScalar(id)} 的端点坐标非法；已跳过该连接。`,
        subject: typeof id === 'number' ? id : `rigidLinks[${index}]`,
      })
      continue
    }
    rigidLinksV7.push({
      id,
      ...(typeof link['name'] === 'string' ? { name: link['name'] } : {}),
      master,
      slave,
      ...(typeof link['dofs'] === 'number' ? { dofs: link['dofs'] } : {}),
    })
  }

  // ── 4. isolatedNodes：没有构件引用的点；派生不建结点，追加在末尾 ──
  const rawIsolated: unknown = raw['isolatedNodes']
  const isolatedNodes: readonly unknown[] = Array.isArray(rawIsolated) ? rawIsolated : []
  for (const [index, point] of isolatedNodes.entries()) {
    if (!isPoint3Value(point)) {
      issues.push({
        code: 'node-malformed',
        severity: 'error',
        message: `isolatedNodes[${index}]=${describeValue(point)} 不是 3 个有限数（米）；已跳过该条。`,
        subject: `isolatedNodes[${index}]`,
      })
      continue
    }
    addJoint(builder, point)
  }

  // ── 5. supports：{kind:'member-end'} → joint ──────────────────
  const rawSupports: unknown = raw['supports']
  const v6Supports: readonly unknown[] = Array.isArray(rawSupports) ? rawSupports : []
  const supportsV7: SupportV7[] = []
  for (const support of v6Supports) {
    if (!isRecord(support)) continue
    const id: unknown = support['id']
    const joint = resolveV6AnchorJoint(support['target'], membersById, jointsByMember)
    if (joint === undefined) {
      issues.push({
        code: 'support-target-migration-unsupported',
        severity: 'error',
        message:
          `支座 ${formatScalar(id)} 的 target=${describeValue(support['target'])} 无法解析成 joint；` +
          'v7 的支座只能锚在已有结点上。已跳过该支座——请先把它的构件端点 / 几何补全，' +
          '或删除这条支座（迁移不会为了让它通过而造一个假锚点）。',
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
      continue
    }
    const { target: _target, ...rest } = support
    void _target
    supportsV7.push({ ...rest, joint } as unknown as SupportV7)
  }

  // ── 6. groups：nodeRefs（坐标）→ jointIds ────────────────────
  const rawGroups: unknown = raw['groups']
  const v6Groups: readonly unknown[] = Array.isArray(rawGroups) ? rawGroups : []
  const groupsV7: GroupV7[] = []
  for (const group of v6Groups) {
    if (!isRecord(group)) {
      groupsV7.push(group as unknown as GroupV7)
      continue
    }
    const groupId: unknown = group['id']
    const refs: unknown = group['nodeRefs']
    const jointIds: number[] = []
    if (refs !== undefined) {
      if (!Array.isArray(refs)) {
        issues.push({
          code: 'group-node-refs-invalid',
          severity: 'error',
          message:
            `编组 ${formatScalar(groupId)} 的 nodeRefs=${describeValue(refs)} 不是坐标数组；` +
            'v6 的节点成员只能按坐标引用，坐标缺失时无法迁移。',
          ...(typeof groupId === 'number' ? { subject: groupId } : {}),
        })
      } else {
        for (const [index, point] of refs.entries()) {
          if (!isPoint3Value(point)) {
            issues.push({
              code: 'group-node-refs-invalid',
              severity: 'error',
              message: `编组 ${formatScalar(groupId)} 的 nodeRefs[${index}]=${describeValue(point)} 不是 3 个有限数（米）。`,
              ...(typeof groupId === 'number' ? { subject: groupId } : {}),
            })
            continue
          }
          const joint = builder.byKey.get(nodeKey(point, NODE_SNAP_TOLERANCE))
          if (joint === undefined) {
            issues.push({
              code: 'group-node-ref-missing',
              severity: 'warning',
              message:
                `编组 ${formatScalar(groupId)} 的 nodeRefs[${index}] 坐标 ${formatPointValue(point)} 在迁移出的 joint 表里找不到；` +
                'v6 里它本来就是悬空引用（几何改动后没有清理）。迁移会丢弃这一项，' +
                '请在 v7 里重新把结点加入该组。',
              ...(typeof groupId === 'number' ? { subject: groupId } : {}),
            })
            continue
          }
          jointIds.push(joint)
        }
      }
    }
    jointIds.sort((left, right) => left - right)
    const { nodeRefs: _nodeRefs, ...rest } = group
    void _nodeRefs
    groupsV7.push({
      ...rest,
      ...(jointIds.length === 0 ? {} : { jointIds }),
    } as unknown as GroupV7)
  }

  // ── 7. patterns：nodal / displacement 的 member+end → joint ────
  const rawPatterns: unknown = raw['patterns']
  const v6Patterns: readonly unknown[] = Array.isArray(rawPatterns) ? rawPatterns : []
  const patternsV7: LoadPatternV7[] = []
  for (const pattern of v6Patterns) {
    if (!isRecord(pattern)) {
      patternsV7.push(pattern as unknown as LoadPatternV7)
      continue
    }
    const patternId: unknown = pattern['id']
    const rawLoads: unknown = pattern['loads']
    if (!Array.isArray(rawLoads)) {
      const { loads: _loads, ...rest } = pattern
      void _loads
      patternsV7.push({ ...rest, loads: [] } as unknown as LoadPatternV7)
      continue
    }
    const loadsV7: Record<string, unknown>[] = []
    for (const [index, load] of rawLoads.entries()) {
      if (!isRecord(load)) {
        loadsV7.push(load as unknown as Record<string, unknown>)
        continue
      }
      const kind: unknown = load['kind']
      if (kind === 'strain') {
        // v6 格式只定义 frame 标量 eps0；面内三分量 eps 是 v7 新增形态。
        // 迁移**保留**该条（v7 能表达，丢弃等于静默删掉用户数据），但必须报告，
        // 让"v6 文件里为什么会有面应变"有据可查。
        const memberId: unknown = load['member']
        const targetMember =
          typeof memberId === 'number' ? membersById.get(memberId) : undefined
        if (load['eps'] !== undefined || targetMember?.['kind'] === 'surface') {
          issues.push({
            code: 'strain-surface-in-v6',
            severity: 'warning',
            message:
              `荷载样式 ${formatScalar(patternId)} 的 loads[${index}] 是面应变荷载` +
              `（member=${describeValue(memberId)}，${load['eps'] === undefined ? '没有 eps' : '带 eps'}）：` +
              'v6 格式不定义这种形态（v6 只有 frame 标量 eps0，且只接受 frame 构件）。' +
              '迁移按 v7 形态**原样保留**（三分量 [εx, εy, γxy] 按壳单元局部轴解释）；' +
              '若它来自旧编辑器，说明数据被手工改过，请确认目标构件与分量。',
            ...(typeof patternId === 'number' ? { subject: patternId } : {}),
          })
        }
        loadsV7.push({ ...load })
        continue
      }
      if (kind !== 'nodal' && kind !== 'displacement') {
        loadsV7.push({ ...load })
        continue
      }
      const target = { kind: 'member-end', member: load['member'], end: load['end'] }
      const joint = resolveV6AnchorJoint(target, membersById, jointsByMember)
      if (joint === undefined) {
        issues.push({
          code: 'load-anchor-migration-unsupported',
          severity: 'error',
          message:
            `荷载样式 ${formatScalar(patternId)} 的 loads[${index}]（${formatScalar(kind)}）` +
            `锚点 member=${describeValue(load['member'])}、end=${describeValue(load['end'])} 无法解析成 joint；` +
            'v7 的结点荷载 / 强制位移必须锚在已有 joint 上。已丢弃该条荷载——' +
            '请先修正它指向的构件端点（迁移不会为了让它通过而造一个假锚点）。',
          ...(typeof patternId === 'number' ? { subject: patternId } : {}),
        })
        continue
      }
      const { member: _member, end: _end, ...restLoad } = load
      void _member
      void _end
      loadsV7.push({ ...restLoad, joint })
    }
    const { loads: _loads, ...rest } = pattern
    void _loads
    patternsV7.push({ ...rest, loads: loadsV7 } as unknown as LoadPatternV7)
  }

  // ── 8. 双 id 水位线 ────────────────────────────────────────────
  // `nextEntityId` 在 Link 重发号时已经推进过；取三者最大值，保证重发的新号
  // 不会被后续分配再次使用。`nextJointId` 与 `nextId` 独立（§7.0 D1）。
  const nextId = Math.max(nextIdCandidate, maxEntityId + 1, nextEntityId)
  const nextJointId = builder.joints.length + 1

  const mergedPointCount = builder.occurrences - builder.joints.length

  const {
    isolatedNodes: _removedIsolated,
    links: _removedLinks,
    members: _removedMembers,
    groups: _removedGroups,
    supports: _removedSupports,
    patterns: _removedPatterns,
    rigidLinks: _removedRigidLinks,
    nextId: _removedNextId,
    ...restDocument
  } = raw
  void _removedIsolated
  void _removedLinks
  void _removedMembers
  void _removedGroups
  void _removedSupports
  void _removedPatterns
  void _removedRigidLinks
  void _removedNextId
  const documentV7 = {
    ...restDocument,
    formatVersion: FORMAT_VERSION_V7,
    nextId,
    nextJointId,
    joints: builder.joints,
    members: membersV7,
    groups: groupsV7,
    supports: supportsV7,
    patterns: patternsV7,
    ...(rigidLinksV7.length === 0 ? {} : { rigidLinks: rigidLinksV7 }),
  } as unknown as ProjectDocumentV7

  issues.unshift({
    code: 'document-migrated',
    severity: 'warning',
    message:
      `文档已从 v6 迁移到 v7（joints 一等实体，Phase 1 契约）：` +
      `合并 ${mergedPointCount} 个重复坐标，得到 ${builder.joints.length} 个结点；` +
      `nextJointId=${nextJointId}，nextId=${nextId}（双水位线独立）。` +
      '构件只存 joints 引用，支座 / 结点荷载锚 joint，编组节点成员改为 jointIds；' +
      '孤立结点不再是独立字段（无构件引用的 joint 即孤立结点）。' +
      (remappedLinkIds.length === 0
        ? ''
        : `其中 ${remappedLinkIds.length} 条 Link 因与构件撞号已重新发号（见 link-id-remapped）。`) +
      '迁移后的文档即 v7 当前格式，可直接保存 / 打开。',
    subject: 'formatVersion',
  })

  return {
    document: documentV7,
    from: 6,
    issues,
    report: { mergedPointCount, jointCount: builder.joints.length, remappedLinkIds, issues },
  }
}

/** `toV6View` 的选项。 */
export interface ToV6ViewOptions {
  /**
   * 视图投影中发现的问题（drop 掉的支座 / 荷载 / 悬空引用）。
   *
   * 不传时问题会**丢失**——`toV6View` 返回的是 v6 文档本身（调用方通常紧接着
   * 跑 `validateProjectDocument`，那里还能看到投影后的坏文档）。需要逐条原因
   * 时请传 callback；迁移测试用它断言"没有造假锚点"。
   */
  readonly onIssue?: (issue: DocumentIssue) => void
}

/**
 * 把 v7 文档**投影回 v6 形状**（只读视图）。
 *
 * Phase 1 期间除迁移/校验外，仓库其余代码（store、派生、工作台、验收脚本）
 * 仍只认 v6；本函数让"读到 v7 文档"的入口能立刻降级成旧形状继续工作。
 * Phase 2 切换 `ProjectDocument` 之后它会被删除（计划 §5 Phase 6/§7.0 D4）。
 *
 * 投影规则（与迁移严格互逆，往返在几何上无损）：
 *  - `members[].joints` → `points / corners / vertices`（frame 两端、
 *    surface 3/4 角点、solid vertices、link positions）；
 *  - `supports[].joint` → `{kind:'member-end', member, end}`：在引用该 joint
 *    的构件端点里按"**member id 最小、end 优先 i**"选一个（v6 对同坐标多构件
 *    的既有规范化规则）；找不到构件端点时**报 issue 并丢弃该支座**，不造假锚点；
 *  - `groups[].jointIds` → `nodeRefs` 坐标（经 `normalizeNodeRefs` 量化 + 排序）；
 *  - 无构件引用的 joint → `isolatedNodes`（坐标）；
 *  - `nextId` 原样，`formatVersion` 写回 6。
 *
 * @deprecated Phase 1 的过渡视图。新代码请直接消费 v7；Phase 6 删除。
 */
export function toV6View(
  documentV7: ProjectDocumentV7,
  options: ToV6ViewOptions = {},
): ProjectDocument {
  const emit = (issue: DocumentIssue): void => {
    options.onIssue?.(issue)
  }
  const joints = Array.isArray(documentV7.joints) ? documentV7.joints : []
  const jointById = new Map<number, Point3>()
  for (const joint of joints) {
    if (!isRecord(joint)) continue
    const id: unknown = joint['id']
    const coords: unknown = joint['coords']
    if (typeof id !== 'number' || !Number.isInteger(id) || !isPoint3Value(coords)) continue
    if (!jointById.has(id)) jointById.set(id, coords)
  }

  /** 某构件的 joint 坐标；任一引用缺失时返回 `undefined`。 */
  const memberCoords = (member: DocumentMemberV7): readonly Point3[] | undefined => {
    const raw: unknown = member['joints']
    if (!Array.isArray(raw)) return undefined
    const result: Point3[] = []
    for (const entry of raw) {
      if (typeof entry !== 'number') return undefined
      const point = jointById.get(entry)
      if (point === undefined) return undefined
      result.push(point)
    }
    return result
  }

  // ── 构件：joints → points / corners / vertices；link → links ─────
  const membersV6: DocumentMember[] = []
  const linksV6: DocumentLink[] = []
  /** 每个 joint 可用的 v6 构件端点锚（member id 最小、end 优先 i）。 */
  const anchorByJoint = new Map<number, { readonly member: number; readonly end: MemberEnd }>()
  const considerAnchor = (joint: number, member: number, end: MemberEnd): void => {
    const previous = anchorByJoint.get(joint)
    if (
      previous === undefined ||
      member < previous.member ||
      (member === previous.member && end === 'i' && previous.end === 'j')
    ) {
      anchorByJoint.set(joint, { member, end })
    }
  }

  const rawMembers: unknown = documentV7.members
  const membersV7: readonly unknown[] = Array.isArray(rawMembers) ? rawMembers : []
  for (const [index, rawMember] of membersV7.entries()) {
    if (!isRecord(rawMember)) continue
    const member = rawMember as unknown as DocumentMemberV7
    const id: unknown = member['id']
    const kind: unknown = member['kind']
    const coords = memberCoords(member)
    const memberLabel = typeof id === 'number' ? `构件 ${id}` : `members[${index}]`
    if (coords === undefined) {
      emit({
        code: 'view-member-joints-invalid',
        severity: 'error',
        message:
          `${memberLabel} 的 joints 引用了不存在 / 非法的 joint；无法投影回 v6 几何，已丢弃该构件。` +
          '请先跑 validateProjectDocumentV7 修正引用。',
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
      continue
    }
    const interior: unknown = member['interiorJoints']
    if (Array.isArray(interior) && interior.length > 0) {
      emit({
        code: 'view-interior-joints-unsupported',
        severity: 'warning',
        message:
          `${memberLabel} 有 ${interior.length} 个内部连接点（interiorJoints）：v6 形状没有这个字段，` +
          '只读视图无法表达它们（派生会少切几段）。完整能力请直接消费 v7。',
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
    }
    const { joints: _joints, interiorJoints: _interior, ...rest } = member
    void _joints
    void _interior
    if (kind === 'link') {
      const stiffness: unknown = member['stiffness']
      if (!Array.isArray(stiffness) || stiffness.length !== 6) {
        emit({
          code: 'view-link-stiffness-missing',
          severity: 'error',
          message:
            `${memberLabel}（link）缺少 6 分量 stiffness；v6 的 Link 必须有刚度，` +
            '投影会写零刚度（v6 校验器会报 link-stiffness-invalid）。',
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
      }
      if (coords.length !== 2) {
        emit({
          code: 'view-link-joints-invalid',
          severity: 'error',
          message: `${memberLabel}（link）的 joints 不是 2 个；已丢弃该连接。`,
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
        continue
      }
      const first = coords[0]
      const last = coords[1]
      if (first === undefined || last === undefined) continue
      // `rest` 里还带着 v7 的 kind:'link'；v6 的 DocumentLink 没有 kind 字段，
      // 多写一个属性会让文档里出现无意义的键（快照 / diff 噪声），这里显式去掉。
      const { kind: _linkKind, ...linkRest } = rest
      void _linkKind
      linksV6.push({
        ...(linkRest as unknown as Omit<DocumentLink, 'positions' | 'stiffness'>),
        positions: [first, last],
        stiffness: (Array.isArray(stiffness) && stiffness.length === 6
          ? stiffness
          : [0, 0, 0, 0, 0, 0]) as unknown as DocumentLink['stiffness'],
      })
      continue
    }
    if (kind === 'surface') {
      if (coords.length !== 3 && coords.length !== 4) {
        emit({
          code: 'view-surface-joints-invalid',
          severity: 'error',
          message: `${memberLabel}（surface）的 joints 个数是 ${coords.length}，v6 只接受 3 / 4 个角点；已丢弃。`,
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
        continue
      }
      const corners = coords as unknown as SurfaceCorners
      const first = coords[0]
      const third = coords[2]
      if (first === undefined || third === undefined) continue
      // v6 面构件的 points 是两个锚点角点：`points[0] = corners[0]`、
      // `points[last] = corners[2]`（同一条公式，三角面 / 四角面一致）。
      membersV6.push({
        ...(rest as unknown as Omit<DocumentMember, 'points' | 'corners'>),
        points: [first, third],
        corners,
      } as unknown as DocumentMember)
      const jointIds = member.joints
      const startJoint = jointIds[0]
      const endJoint = jointIds[2]
      if (typeof startJoint === 'number' && typeof endJoint === 'number') {
        considerAnchor(startJoint, member.id, 'i')
        considerAnchor(endJoint, member.id, 'j')
      }
      continue
    }
    if (kind === 'solid') {
      if (coords.length !== 4 && coords.length !== 8) {
        emit({
          code: 'view-solid-joints-invalid',
          severity: 'error',
          message:
            `${memberLabel}（solid）的 joints 个数是 ${coords.length}，v6 只接受 4 / 8 个顶点；已丢弃。` +
            '（6 点是计划预留的楔形顶点数，当前派生层与 v6 都表达不了。）',
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
        continue
      }
      const first = coords[0]
      const last = coords[coords.length - 1]
      if (first === undefined || last === undefined) continue
      // v6 的 solid `points` 可省略；显式写 [vertices[0], vertices[last]] 与省略
      // 在派生里等价（`memberAnchorPoints` 的同一口径），但让投影后的文档不自相矛盾。
      membersV6.push({
        ...(rest as unknown as Omit<DocumentMember, 'points' | 'vertices'>),
        points: [first, last],
        vertices: coords,
      } as unknown as DocumentMember)
      const jointIds = member.joints
      const startJoint = jointIds[0]
      const endJoint = jointIds[jointIds.length - 1]
      if (typeof startJoint === 'number' && typeof endJoint === 'number') {
        considerAnchor(startJoint, member.id, 'i')
        considerAnchor(endJoint, member.id, 'j')
      }
      continue
    }
    // frame（或未知 kind：按 frame 的形状投影，让 v6 校验器报未知 kind）。
    if (coords.length < 2) {
      emit({
        code: 'view-frame-joints-invalid',
        severity: 'error',
        message: `${memberLabel}（frame）的 joints 少于 2 个；已丢弃该构件。`,
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
      continue
    }
    const first = coords[0]
    const last = coords[coords.length - 1]
    if (first === undefined || last === undefined) continue
    membersV6.push({
      ...(rest as unknown as Omit<DocumentMember, 'points'>),
      points: [first, last],
    } as unknown as DocumentMember)
    const jointIds = member.joints
    const startJoint = jointIds[0]
    const endJoint = jointIds[jointIds.length - 1]
    if (typeof startJoint === 'number' && typeof endJoint === 'number') {
      considerAnchor(startJoint, member.id, 'i')
      considerAnchor(endJoint, member.id, 'j')
    }
  }

  // ── 支座：joint → {kind:'member-end'}；找不到端点不造假锚点 ─────
  const supportsV6: Support[] = []
  const rawSupports: unknown = documentV7.supports
  const supportsV7: readonly unknown[] = Array.isArray(rawSupports) ? rawSupports : []
  for (const rawSupport of supportsV7) {
    if (!isRecord(rawSupport)) continue
    const support = rawSupport as unknown as SupportV7
    const anchor = anchorByJoint.get(support.joint)
    if (anchor === undefined) {
      emit({
        code: 'view-support-anchor-missing',
        severity: 'error',
        message:
          `支座 ${formatScalar(support.id)} 锚定的 joint ${formatScalar(support.joint)} 不是任何构件的端点：` +
          'v6 的支座只能锚在构件端点上；已丢弃该支座（不造假锚点）。',
        ...(typeof support.id === 'number' ? { subject: support.id } : {}),
      })
      continue
    }
    const { joint: _joint, ...rest } = support
    void _joint
    supportsV6.push({
      ...rest,
      target: { kind: 'member-end', member: anchor.member, end: anchor.end },
    })
  }

  // ── 编组：jointIds → nodeRefs 坐标（规范化，v6 校验要求有序）────
  const groupsV6: Group[] = []
  const rawGroups: unknown = documentV7.groups
  const groupsV7: readonly unknown[] = Array.isArray(rawGroups) ? rawGroups : []
  for (const rawGroup of groupsV7) {
    if (!isRecord(rawGroup)) continue
    const group = rawGroup as unknown as GroupV7
    const rawJointIds: unknown = group['jointIds']
    const points: Point3[] = []
    if (Array.isArray(rawJointIds)) {
      for (const jointId of rawJointIds) {
        if (typeof jointId !== 'number') continue
        const point = jointById.get(jointId)
        if (point === undefined) {
          emit({
            code: 'view-group-joint-missing',
            severity: 'warning',
            message:
              `编组 ${formatScalar(group.id)} 的 jointIds 引用不存在的 joint ${jointId}；` +
              'v6 视图只能按坐标保存节点成员，已丢弃该引用。',
            ...(typeof group.id === 'number' ? { subject: group.id } : {}),
          })
          continue
        }
        points.push(point)
      }
    }
    const nodeRefs = points.length === 0 ? [] : normalizeNodeRefs(points)
    const { jointIds: _jointIds, ...rest } = group
    void _jointIds
    groupsV6.push({ ...rest, ...(nodeRefs.length === 0 ? {} : { nodeRefs }) } as unknown as Group)
  }

  // ── 荷载样式：nodal / displacement 的 joint → member-end ──────
  const patternsV6: unknown[] = []
  const rawPatterns: unknown = documentV7.patterns
  const patternsV7: readonly unknown[] = Array.isArray(rawPatterns) ? rawPatterns : []
  for (const rawPattern of patternsV7) {
    if (!isRecord(rawPattern)) continue
    const pattern = rawPattern as unknown as LoadPatternV7
    const rawLoads: unknown = pattern['loads']
    if (!Array.isArray(rawLoads)) {
      patternsV6.push({ ...pattern, loads: [] })
      continue
    }
    const loadsV6: unknown[] = []
    for (const [index, rawLoad] of rawLoads.entries()) {
      if (!isRecord(rawLoad)) continue
      const load = rawLoad
      const kind: unknown = load['kind']
      if (kind !== 'nodal' && kind !== 'displacement') {
        loadsV6.push({ ...load })
        continue
      }
      const joint: unknown = load['joint']
      const anchor =
        typeof joint === 'number' ? anchorByJoint.get(joint) : undefined
      if (anchor === undefined) {
        emit({
          code: 'view-load-anchor-missing',
          severity: 'error',
          message:
            `荷载样式 ${formatScalar(pattern.id)} 的 loads[${index}]（${formatScalar(kind)}）锚定的 joint ` +
            `${formatScalar(joint)} 不是任何构件的端点：v6 的结点荷载只能锚在构件端点上；` +
            '已丢弃该条（不造假锚点）。',
          ...(typeof pattern.id === 'number' ? { subject: pattern.id } : {}),
        })
        continue
      }
      const { joint: _joint, ...restLoad } = load
      void _joint
      loadsV6.push({ ...restLoad, member: anchor.member, end: anchor.end })
    }
    const { loads: _loads, ...rest } = pattern
    void _loads
    patternsV6.push({ ...rest, loads: loadsV6 })
  }

  // ── 刚性连接：master / slave joint → positions ─────────────────
  const rigidLinksV6: unknown[] = []
  const rawRigidLinks: unknown = documentV7.rigidLinks
  const rigidLinksV7: readonly unknown[] = Array.isArray(rawRigidLinks) ? rawRigidLinks : []
  for (const rawLink of rigidLinksV7) {
    if (!isRecord(rawLink)) continue
    const masterPoint = typeof rawLink['master'] === 'number'
      ? jointById.get(rawLink['master'])
      : undefined
    const slavePoint = typeof rawLink['slave'] === 'number'
      ? jointById.get(rawLink['slave'])
      : undefined
    const id: unknown = rawLink['id']
    if (masterPoint === undefined || slavePoint === undefined) {
      emit({
        code: 'view-rigid-link-joint-missing',
        severity: 'error',
        message: `刚性连接 ${formatScalar(id)} 的 master / slave joint 不存在；已丢弃该连接。`,
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
      continue
    }
    const { master: _master, slave: _slave, ...restLink } = rawLink
    void _master
    void _slave
    rigidLinksV6.push({ ...restLink, positions: [masterPoint, slavePoint] })
  }

  // ── isolatedNodes：没有被任何构件（含 link / 内部连接点）引用的 joint ──
  const referencedJoints = new Set<number>()
  for (const rawMember of membersV7) {
    if (!isRecord(rawMember)) continue
    for (const key of ['joints', 'interiorJoints'] as const) {
      const list: unknown = rawMember[key]
      if (!Array.isArray(list)) continue
      for (const entry of list) {
        if (typeof entry === 'number') referencedJoints.add(entry)
      }
    }
  }
  const isolatedPoints: Point3[] = []
  for (const joint of joints) {
    if (!isRecord(joint)) continue
    const id: unknown = joint['id']
    const coords: unknown = joint['coords']
    if (typeof id !== 'number' || !isPoint3Value(coords)) continue
    if (!referencedJoints.has(id)) isolatedPoints.push(coords)
  }
  isolatedPoints.sort(
    (left, right) => left[0] - right[0] || left[1] - right[1] || left[2] - right[2],
  )

  const {
    joints: _removedJoints,
    nextJointId: _removedNextJointId,
    members: _removedMembers,
    groups: _removedGroups,
    supports: _removedSupports,
    patterns: _removedPatterns,
    rigidLinks: _removedRigidLinks,
    ...restDocument
  } = documentV7 as unknown as Record<string, unknown>
  void _removedJoints
  void _removedNextJointId
  void _removedMembers
  void _removedGroups
  void _removedSupports
  void _removedPatterns
  void _removedRigidLinks
  return {
    ...restDocument,
    formatVersion: FORMAT_VERSION,
    nextId: documentV7.nextId,
    members: membersV6,
    groups: groupsV6,
    supports: supportsV6,
    patterns: patternsV6 as DocumentLoadPattern[],
    ...(linksV6.length === 0 ? {} : { links: linksV6 }),
    ...(rigidLinksV6.length === 0 ? {} : { rigidLinks: rigidLinksV6 }),
    ...(isolatedPoints.length === 0 ? {} : { isolatedNodes: isolatedPoints }),
  } as unknown as ProjectDocument
}

/** `formatPoint` 的迁移侧副本（不 import validate-document 的私有函数）。 */
function formatPointValue(point: Point3): string {
  return `(${point[0]}, ${point[1]}, ${point[2]}) m`
}

/** v6 `patterns` 的精确类型（只在投影结果里用作断言目标）。 */
type DocumentLoadPattern = ProjectDocument['patterns'][number]
