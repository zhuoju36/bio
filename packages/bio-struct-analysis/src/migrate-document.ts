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

import { FORMAT_VERSION, READABLE_FORMAT_VERSIONS, SHELL_THICKNESS_PARAM } from './document.ts'
import type { ProjectDocument } from './document.ts'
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
