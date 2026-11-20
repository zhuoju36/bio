/**
 * 文档校验 —— 返回**问题清单**，不抛异常。
 *
 * 与 `validateAnalysisModel` 同一风格：错误码稳定、文案可操作。
 * 不抛异常是刻意的：打开一个来自别处的项目时，用户需要同时看到**所有**问题
 * （悬空引用、缺插件、约定不一致），而不是修一个报一个；缺特化插件时还要能
 * **只读打开**（ADR-0017 §五），抛异常会把这条路堵死。
 *
 * 两个级别：
 *  - `error`：文档自相矛盾或本程序无法解释，计算前必须修正；
 *  - `warning`：可以继续看，但结果可能不是用户以为的那份
 *    （约定版本不同、分组种类不认识、项目声明的特化没装）。
 */

import { CONVENTIONS, FORMAT_VERSION } from './document.ts'
import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentMember,
  Group,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  Support,
} from './document.ts'
import type { StructSpecializationRegistry } from './specialization.ts'

/** 问题级别。 */
export type DocumentIssueSeverity = 'error' | 'warning'

/** 一条文档校验问题。 */
export interface DocumentIssue {
  /** 稳定的机器可读错误码，便于 CI 门禁与自动化处理。 */
  readonly code: string
  /** 给人看的、可操作的说明：缺什么、为什么、怎么补。 */
  readonly message: string
  readonly severity: DocumentIssueSeverity
  /** 相关对象：实体 id 或特化 id。 */
  readonly subject?: string | number
}

/**
 * 校验需要的注册表。
 *
 * 只含特化注册表：文档层不引用指标，指标匹配发生在验算前（ADR-0018 §四），
 * 不属于"文档是否自洽"的问题。传空注册表是合法的，效果就是"什么都没装"，
 * 此时所有分组种类都会按降级报告。
 */
export interface DocumentRegistries {
  readonly specializations: StructSpecializationRegistry
}

type AddIssue = (
  code: string,
  message: string,
  severity: DocumentIssueSeverity,
  subject?: string | number,
) => void

/**
 * 收集一类实体的 id，同时报告重复。
 *
 * id 只在**同一类实体**内要求唯一：引用字段本身带类型
 * （`member.sectionId` 只会在截面里找），跨类同号不构成歧义。
 * 实际分配用文档级的单一 `nextId`，所以正常文档也不会跨类重号。
 */
function collectIds<T extends { readonly id: number }>(
  entities: readonly T[],
  code: string,
  label: string,
  add: AddIssue,
): Set<number> {
  const ids = new Set<number>()
  for (const entity of entities) {
    if (ids.has(entity.id)) {
      add(code, `${label} id 重复: ${entity.id}`, 'error', entity.id)
    }
    ids.add(entity.id)
  }
  return ids
}

/** 文档中已发出的最大实体 id（没有任何实体时为 0）。 */
function maxEntityId(doc: ProjectDocument): number {
  let max = 0
  const collections: readonly (readonly { readonly id: number }[])[] = [
    doc.members,
    doc.sections,
    doc.materials,
    doc.groups,
    doc.supports,
    doc.loadCases,
    doc.loadCombinations,
  ]
  for (const collection of collections) {
    for (const entity of collection) {
      if (entity.id > max) max = entity.id
    }
  }
  return max
}

/**
 * 校验结构项目文档的自洽性。
 *
 * 检查范围：格式与约定版本、id 唯一与分配水位、引用完整性（截面 / 材料 / 构件 /
 * 工况 / 父分组）、支座锚点冲突、分组种类是否可解释、声明的特化是否已装配。
 *
 * @param doc 待校验文档
 * @param registries 当前 profile 已装配的特化；未装配不是错误，
 *        会被报告为 `warning`，项目仍可只读打开
 * @returns 问题清单；空数组表示没有发现问题。**本函数不抛异常**
 */
export function validateProjectDocument(
  doc: ProjectDocument,
  registries: DocumentRegistries,
): readonly DocumentIssue[] {
  const issues: DocumentIssue[] = []
  const add: AddIssue = (code, message, severity, subject) => {
    issues.push(subject === undefined ? { code, message, severity } : { code, message, severity, subject })
  }

  // ── 格式版本：支持不了就立即拒绝，不按当前结构猜着读 ────────────────
  if (doc.formatVersion !== FORMAT_VERSION) {
    add(
      'format-version-unsupported',
      `文档格式版本 ${String(doc.formatVersion)} 不受支持（本程序支持 ${FORMAT_VERSION}）；` +
        '已拒绝解释，避免按错误结构读取数据后仍然算出结果。请升级程序，或先用对应版本导出为受支持格式。',
      'error',
    )
    return issues
  }

  // ── 单位制 ──────────────────────────────────────────────────────
  if (doc.units !== 'SI') {
    add(
      'units-unsupported',
      `文档单位制为 ${String(doc.units)}，文档层只接受 SI（米 / N / Pa）；` +
        '混用单位不会报错，只会让刚度与荷载差若干个数量级，必须先换算或迁移。',
      'error',
    )
  }

  // ── 符号约定 ────────────────────────────────────────────────────
  if (doc.conventions !== CONVENTIONS) {
    add(
      'conventions-mismatch',
      `文档约定版本为 ${String(doc.conventions)}，当前为 ${CONVENTIONS}；` +
        '坐标系、局部轴与正负号定义可能不同，结果不能与当前版本混用或对比。' +
        '请先按约定升级流程迁移文档，再参与计算。',
      'warning',
    )
  }

  // ── id 高水位线 ─────────────────────────────────────────────────
  const maxId = maxEntityId(doc)
  if (!Number.isInteger(doc.nextId) || doc.nextId < 1) {
    add(
      'next-id-invalid',
      `id 计数器 nextId=${String(doc.nextId)} 必须是 ≥1 的整数；` +
        '它决定下一个实体编号，非法值会让后续分配撞号。',
      'error',
    )
  } else if (doc.nextId <= maxId) {
    add(
      'next-id-too-small',
      `id 计数器 nextId=${doc.nextId} 不大于现有最大实体 id ${maxId}；` +
        '据此分配会与现有实体重号，并可能复用已删除的 id（违反"删除不复用"约定）。' +
        `请在加载时把 nextId 提到 ${maxId + 1} 以上。`,
      'error',
    )
  }

  // ── id 重复 ────────────────────────────────────────────────────
  const memberIds = collectIds<DocumentMember>(doc.members, 'member-duplicate', '构件', add)
  const sectionIds = collectIds<SectionDef>(doc.sections, 'section-duplicate', '截面', add)
  const materialIds = collectIds<MaterialDef>(doc.materials, 'material-duplicate', '材料', add)
  const groupIds = collectIds<Group>(doc.groups, 'group-duplicate', '分组', add)
  collectIds<Support>(doc.supports, 'support-duplicate', '支座', add)
  const caseIds = collectIds<DocumentLoadCase>(doc.loadCases, 'loadcase-duplicate', '荷载工况', add)
  collectIds<DocumentLoadCombination>(doc.loadCombinations, 'combination-duplicate', '荷载组合', add)

  // ── 构件 → 截面 / 材料 ─────────────────────────────────────────
  for (const member of doc.members) {
    if (member.sectionId !== undefined && !sectionIds.has(member.sectionId)) {
      add(
        'section-missing',
        `构件 ${member.id} 引用了不存在的截面 ${member.sectionId}；` +
          '请先在截面定义中补上它，或改引用到已有截面（批量改截面正是引用化的目的）。',
        'error',
        member.id,
      )
    }
    if (member.materialId !== undefined && !materialIds.has(member.materialId)) {
      add(
        'material-missing',
        `构件 ${member.id} 引用了不存在的材料 ${member.materialId}；` +
          '请补上材料定义或改引用，否则派生时拿不到 E 与容重。',
        'error',
        member.id,
      )
    }
  }

  // ── 支座 ────────────────────────────────────────────────────────
  const supportTargets = new Map<string, Support>()
  for (const support of doc.supports) {
    const target = support.target
    // 显式放宽成 string：运行时文档可能来自更新版本，出现本契约没有的
    // `kind`（例如将来的 `joint`）时不能把未知语义当成 `member-end` 去解释。
    const targetKind: string = target.kind

    if (targetKind !== 'member-end') {
      add(
        'support-target-unknown',
        `支座 ${support.id} 的锚定目标种类 ${targetKind} 不被本程序识别；` +
          '请升级程序后再解释该支座，当前无法确认它约束的是哪个构件。',
        'warning',
        support.id,
      )
    } else {
      if (!memberIds.has(target.member)) {
        add(
          'support-member-missing',
          `支座 ${support.id} 锚定在不存在的构件 ${target.member} 的 ${target.end} 端；` +
            '支座必须锚在构件端点上（ADR-0017 §七），请修正引用。',
          'error',
          support.id,
        )
      }

      const key = `${target.member}:${target.end}`
      const existing = supportTargets.get(key)
      if (existing) {
        add(
          'support-target-duplicate',
          `支座 ${support.id} 与支座 ${existing.id} 锚定在同一构件端点` +
            `（构件 ${target.member} 的 ${target.end} 端）；派生后必然落在同一结点。` +
            '同一点被声明了两个支座必须报冲突，不能静默取其一（ADR-0017 §七）。',
          'error',
          support.id,
        )
      } else {
        supportTargets.set(key, support)
      }
    }

    if (
      support.fixed !== undefined &&
      (!Number.isInteger(support.fixed) || support.fixed < 0 || support.fixed > 0b111111)
    ) {
      add(
        'support-mask-out-of-range',
        `支座 ${support.id} 的固定掩码 ${String(support.fixed)} 超出 6 位范围（0–63）；` +
          '6 个自由度之外没有位可固定，越界掩码会被当作别的自由度解释。',
        'error',
        support.id,
      )
    }

    if (support.preset === 'spring' && support.springs === undefined) {
      add(
        'support-springs-missing',
        `支座 ${support.id} 的预设是弹性（spring），但没有给出弹簧刚度；` +
          '请补 6 个分量，或把预设改为不带刚度的形式。',
        'error',
        support.id,
      )
    }
  }

  // ── 荷载 ────────────────────────────────────────────────────────
  for (const loadCase of doc.loadCases) {
    for (const load of loadCase.loads) {
      if (!memberIds.has(load.member)) {
        add(
          'load-member-missing',
          `荷载工况 ${loadCase.name} 的荷载引用了不存在的构件 ${load.member}；` +
            '请修正引用，否则这组荷载会被静默丢掉。',
          'error',
          loadCase.id,
        )
      }
      if (load.kind === 'point' && (!Number.isFinite(load.at) || load.at < 0 || load.at > 1)) {
        add(
          'point-load-position-out-of-range',
          `荷载工况 ${loadCase.name} 的点荷载位置 at=${String(load.at)} 不在 [0, 1] 内；` +
            'at 是沿构件 i→j 的归一化位置（0 = i 端，1 = j 端），越界会被派生到构件之外。',
          'error',
          loadCase.id,
        )
      }
    }
  }

  // ── 组合 → 工况 ─────────────────────────────────────────────────
  for (const combination of doc.loadCombinations) {
    const seenCases = new Set<number>()
    for (const factor of combination.factors) {
      if (!caseIds.has(factor.caseId)) {
        add(
          'combination-case-missing',
          `荷载组合 ${combination.name} 引用了不存在的荷载工况 id ${factor.caseId}；` +
            '组合系数按工况 id 绑定，工况被删掉后组合必须同步修正，否则这一项会被静默忽略。',
          'error',
          combination.id,
        )
      }
      if (seenCases.has(factor.caseId)) {
        add(
          'combination-factor-duplicate',
          `荷载组合 ${combination.name} 对工况 ${factor.caseId} 重复给出系数；` +
            '后一条会静默覆盖前一条，必须只保留一条。',
          'error',
          combination.id,
        )
      }
      seenCases.add(factor.caseId)
    }
  }

  // ── 分组：父引用、成环、种类是否可解释 ──────────────────────────
  // 项目声明了但当前 profile 没装的插件：用于把"该装配谁"写进分组种类的降级提示。
  const missingSpecializations = doc.specializations.filter(
    (id) => !registries.specializations.has(id),
  )
  const groupById = new Map<number, Group>()
  for (const group of doc.groups) {
    groupById.set(group.id, group)
    if (group.parentId !== undefined && !groupIds.has(group.parentId)) {
      add(
        'group-parent-missing',
        `分组 ${group.id}（${group.name}）的父分组 ${group.parentId} 不存在；` +
          '模型树的层级无法建立，请修正 parentId。',
        'error',
        group.id,
      )
    }

    const spec = registries.specializations.findGroupKind(group.kind)
    if (!spec) {
      const known = registries.specializations.groupKinds().map((kind) => kind.kind)
      add(
        'group-kind-unknown',
        `分组 ${group.id}（${group.name}）的分组种类 \`${group.kind}\` 未在当前 profile 注册；` +
          '无法解析它的成员，也无法解释 attributes。' +
          '需要装配提供该种类分组的特化插件' +
          `${
            missingSpecializations.length > 0
              ? `（项目声明但未装配：${missingSpecializations.join('、')}）`
              : '（项目未声明提供该种类的特化，请检查装配或项目声明）'
          }；` +
          (known.length > 0 ? `当前已装配的分组种类：${known.join('、')}。` : '当前未装配任何分组种类。') +
          '数据本身仍可只读查看，不会丢失。',
        'warning',
        group.id,
      )
    }
  }

  // 父链成环：模型树无法展开，且遍历会死循环；每个环只报一次。
  const reportedCycles = new Set<number>()
  for (const group of doc.groups) {
    const path: number[] = []
    const onPath = new Set<number>()
    let current: Group | undefined = group
    while (current) {
      if (onPath.has(current.id)) {
        const cycle = path.slice(path.indexOf(current.id))
        for (const id of cycle) {
          if (reportedCycles.has(id)) continue
          reportedCycles.add(id)
          add(
            'group-parent-cycle',
            `分组 ${id} 的 parentId 父链成环（${[...cycle, current.id].join(' → ')}）；` +
              '模型树无法展开，请修正 parentId。',
            'error',
            id,
          )
        }
        break
      }
      onPath.add(current.id)
      path.push(current.id)
      current = current.parentId === undefined ? undefined : groupById.get(current.parentId)
    }
  }

  // ── 项目声明的特化是否已装配 ────────────────────────────────────
  for (const id of doc.specializations) {
    if (registries.specializations.has(id)) continue
    add(
      'specialization-missing',
      `项目声明需要特化 \`${id}\`，当前 profile 未装配；` +
        '该特化提供的分组种类、荷载生成与指标将不可用。' +
        '项目可按只读方式打开（数据不会丢失）；请装配对应特化插件后重新打开以完整解析。',
      'warning',
      id,
    )
  }

  // ── 分析设置 ────────────────────────────────────────────────────
  const { discretization } = doc.analysisConfig
  if (!Number.isInteger(discretization.segmentsPerMember) || discretization.segmentsPerMember < 1) {
    add(
      'analysis-segments-invalid',
      `离散化设置 segmentsPerMember=${String(discretization.segmentsPerMember)} 必须是 ≥1 的整数；` +
        '它直接进入 inputHash，非法值会让结果不可复现。',
      'error',
    )
  }
  if (
    discretization.shellTargetSize !== undefined &&
    (!Number.isFinite(discretization.shellTargetSize) || discretization.shellTargetSize <= 0)
  ) {
    add(
      'analysis-shell-size-invalid',
      `离散化设置 shellTargetSize=${String(discretization.shellTargetSize)} 必须是正数（米）；` +
        '网格尺寸直接影响壳的内力，非法值会让结果不可复现。',
      'error',
    )
  }

  return issues
}
