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

import { FORMAT_VERSION, READABLE_FORMAT_VERSIONS } from './document.ts'
import type { ProjectDocument } from './document.ts'
import type { ReleaseDof } from './model.ts'
import { RELEASE_DOFS } from './releases.ts'
import type { DocumentIssue } from './validate-document.ts'

/** 迁移能读取的版本；写入恒为 {@link FORMAT_VERSION}。 */
export type ReadableFormatVersion = (typeof READABLE_FORMAT_VERSIONS)[number]

/** 一次迁移的结果。 */
export interface MigratedDocument {
  /** 迁移后的文档；`formatVersion` 恒为 {@link FORMAT_VERSION}。 */
  readonly document: ProjectDocument
  /** 来源版本：4（发生了迁移）或 5（幂等原样返回）。 */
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

/**
 * 把 v4 文档机械迁移到 v5。
 *
 * - 读 `4` 与 `5`；其它版本抛 `format-version-unsupported`（消息写清支持的区间）；
 * - 纯函数：不改调用方对象；`v5` 原样返回且不重复加 warning（幂等）；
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
    // 幂等：v5 原样返回。断言说明：版本号是 v5，形状由调用方的校验器负责；
    // 迁移函数不假装已经校验过其它字段。
    return {
      document: raw as unknown as ProjectDocument,
      from: FORMAT_VERSION,
      issues: [],
    }
  }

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

  return { document, from: 4, issues }
}
