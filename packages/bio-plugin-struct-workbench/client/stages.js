/**
 * 施工阶段（ADR-0022 / ADR-0036）的**只读视图**。
 *
 * 施工阶段现在是一类工况（`staged-construction` 的 `spec.stages`，ADR-0024 §1）；
 * 数组顺序就是施工顺序，每阶段只写"增量"（`activates` = 本阶段**新增**激活的
 * 构件）。因此"某一阶段的活动构件集"不是 `stages[k].activates`，而是**前 k 阶段
 * （含 k）的并集，再扣掉已拆除的构件**——把当前阶段只画成本阶段新增的几根构件，
 * 会看起来像"结构被拆掉了大半"。
 *
 * ## 按组激活 / 拆除（ADR-0036）
 *
 * 阶段还可以写 `activateGroups` / `deactivateGroups`（**显式编组** id，ADR-0035）。
 * 成员关系只存在 `DocumentMember.groupIds` 里，本文件按当前文档把它展开成构件
 * id，再与手写的 `activates` / `deactivates` 取并集。**组未知 / resolved / 空组 /
 * 展开后含非 2 结点单元时，不静默当空集**：每个阶段带一份 `problems`，模型树与
 * 工况对话框据此显示"无法展开"的真实原因。
 *
 * 本文件只做并集与排序解释，不改文档；所有函数对畸形输入不抛异常：
 * 阶段数据坏了应显示"无法判断该阶段活动集"，而不是让整个模型树崩掉。
 */
import { t } from './i18n.js'


function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 阶段编号只做身份；非法时返回 `undefined`（界面不提供"切到该阶段"的操作）。 */
function stageIdOf(stage) {
  const id = finiteNumber(stage?.id)
  return id === undefined ? undefined : id
}

/**
 * 文档里的施工阶段来源。
 *
 * v4 起阶段在 `staged-construction` 工况的 `spec.stages` 里（ADR-0024 §1）；
 * 这里保留 v3 `documentStages` 的读入口只为旧测试夹具 / 旧快照仍能显示阶段树。
 * 两者同时存在时**以工况为准**（v4 文档不应再有模型级字段，但不能把旧字段
 * 当成第二份真值）。
 */
function stageSourceOf(document) {
  const cases = asArray(document?.loadCases)
  for (const loadCase of cases) {
    if (!isRecord(loadCase) || loadCase.type !== 'staged-construction') continue
    const spec = isRecord(loadCase.spec) ? loadCase.spec : undefined
    if (spec === undefined || !Array.isArray(spec.stages)) continue
    return {
      kind: 'case',
      caseName: typeof loadCase.name === 'string' ? loadCase.name : '',
      stages: spec.stages,
    }
  }
  const legacy = document?.documentStages
  if (Array.isArray(legacy)) return { kind: 'legacy', caseName: '', stages: legacy }
  return { kind: 'none', caseName: '', stages: [] }
}

/** 所有分组 + 显式编组成员索引（成员关系只存构件一侧，ADR-0035）。 */
function groupIndex(document) {
  const allById = new Map()
  const explicitById = new Map()
  for (const group of asArray(document?.groups)) {
    if (!isRecord(group)) continue
    const id = finiteNumber(group.id)
    if (id === undefined || !Number.isInteger(id) || id <= 0) continue
    allById.set(id, group)
    if (group.membership === 'explicit') explicitById.set(id, group)
  }
  const memberIdsByGroup = new Map()
  for (const member of asArray(document?.members)) {
    if (!isRecord(member)) continue
    const memberId = finiteNumber(member.id)
    if (memberId === undefined || !Number.isInteger(memberId) || memberId <= 0) continue
    for (const groupId of asArray(member.groupIds)) {
      const id = finiteNumber(groupId)
      if (id === undefined || !Number.isInteger(id) || id <= 0) continue
      const list = memberIdsByGroup.get(id)
      if (list === undefined) memberIdsByGroup.set(id, [memberId])
      else if (!list.includes(memberId)) list.push(memberId)
    }
  }
  return { allById, explicitById, memberIdsByGroup }
}

function groupNameOf(group, id) {
  return isRecord(group) && typeof group.name === 'string' && group.name !== ''
    ? group.name
    : `#${id}`
}

function integerIds(raw, field, problems) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    problems.push({ code: 'stage-members-malformed', field })
    return []
  }
  const ids = []
  for (const value of raw) {
    const id = finiteNumber(value)
    if (id === undefined || !Number.isInteger(id) || id <= 0) {
      problems.push({ code: 'stage-member-id-invalid', field, value })
      continue
    }
    ids.push(id)
  }
  return ids
}

/**
 * 展开一个阶段里的 `activateGroups` / `deactivateGroups`。
 *
 * 未知 / resolved / 空组的问题进 `problems`，**不**当成空集静默继续：
 * 界面必须能说清"这一阶段的激活集不完整，因为组 12 无法展开"。
 */
function expandGroupIds(raw, field, document, index, problems) {
  if (raw === undefined) return { groupIds: [], memberIds: [] }
  if (!Array.isArray(raw)) {
    problems.push({ code: 'stage-groups-malformed', field })
    return { groupIds: [], memberIds: [] }
  }
  const { allById, memberIdsByGroup } = index
  const groupIds = []
  const memberIds = []
  const seenGroups = new Set()
  const seenMembers = new Set()
  for (const value of raw) {
    const groupId = finiteNumber(value)
    if (groupId === undefined || !Number.isInteger(groupId) || groupId <= 0) {
      problems.push({ code: 'stage-group-id-invalid', field, value })
      continue
    }
    if (seenGroups.has(groupId)) continue
    seenGroups.add(groupId)
    const anyGroup = allById.get(groupId)
    if (anyGroup === undefined) {
      problems.push({ code: 'stage-group-missing', field, groupId })
      continue
    }
    if (anyGroup.membership !== 'explicit') {
      problems.push({
        code: 'stage-group-not-explicit',
        field,
        groupId,
        groupName: groupNameOf(anyGroup, groupId),
        membership: anyGroup.membership,
      })
      continue
    }
    const groupMembers = (memberIdsByGroup.get(groupId) ?? []).filter((memberId) => {
      return asArray(document?.members).some(
        (member) => isRecord(member) && member.id === memberId,
      )
    })
    if (groupMembers.length === 0) {
      problems.push({
        code: 'stage-group-empty',
        field,
        groupId,
        groupName: groupNameOf(anyGroup, groupId),
      })
      continue
    }
    const nonTwoNode = []
    for (const memberId of groupMembers) {
      const member = asArray(document?.members).find(
        (candidate) => isRecord(candidate) && candidate.id === memberId,
      )
      if (member === undefined) continue
      if (member.kind !== 'frame' && member.kind !== 'surface' && member.kind !== 'cable') {
        nonTwoNode.push({ memberId, kind: member.kind })
      }
    }
    if (nonTwoNode.length > 0) {
      problems.push({
        code: 'stage-group-non-2node',
        field,
        groupId,
        groupName: groupNameOf(anyGroup, groupId),
        members: nonTwoNode,
      })
    }
    groupIds.push(groupId)
    for (const memberId of groupMembers) {
      if (seenMembers.has(memberId)) continue
      seenMembers.add(memberId)
      memberIds.push(memberId)
    }
  }
  return { groupIds, memberIds }
}

/**
 * 展开一个阶段里的 `activateGroups` / `deactivateGroups`（**编辑器入口**）。
 *
 * 结构化阶段编辑器（`stage-editor.js`）校验的是**草稿行**，不是文档里的阶段，
 * 但"哪些组能展开、为什么不能"只能有一份规则：未知组 / resolved 组 / 空组 /
 * 展开后含非 2 结点单元都出自本文件。编辑器据此把问题定位到具体阶段与字段，
 * 再自己补"成员是否存在 / 跨阶段"这类文档级检查。
 *
 * @param {object|null|undefined} document 当前项目文档
 * @param {unknown} raw 阶段里的 `activateGroups` / `deactivateGroups` 原始值
 * @param {'activateGroups'|'deactivateGroups'} field 字段名（问题定位用）
 * @returns {{ groupIds: number[], memberIds: number[], problems: object[] }}
 *   `problems` 的 code 与 {@link stageGroupIssues} 同口径（`stage-group-missing` 等）。
 */
export function expandStageGroupRefs(document, raw, field) {
  const problems = []
  const expanded = expandGroupIds(raw, field, document, groupIndex(document), problems)
  return { groupIds: expanded.groupIds, memberIds: expanded.memberIds, problems }
}

function stageEntryOf(document, stage, index, id, kind) {
  const problems = []
  const source = isRecord(stage) ? stage : {}
  const explicitActivates = integerIds(source.activates, 'activates', problems)
  const explicitDeactivates = integerIds(source.deactivates, 'deactivates', problems)
  const index0 = groupIndex(document)
  const activateGroups = expandGroupIds(
    source.activateGroups,
    'activateGroups',
    document,
    index0,
    problems,
  )
  const deactivateGroups = expandGroupIds(
    source.deactivateGroups,
    'deactivateGroups',
    document,
    index0,
    problems,
  )

  const explicitSet = new Set(explicitActivates)
  const activates = [...explicitActivates]
  for (const memberId of activateGroups.memberIds) {
    if (explicitSet.has(memberId)) continue
    explicitSet.add(memberId)
    activates.push(memberId)
  }
  const explicitDeactivateSet = new Set(explicitDeactivates)
  const deactivates = [...explicitDeactivates]
  for (const memberId of deactivateGroups.memberIds) {
    if (explicitDeactivateSet.has(memberId)) continue
    explicitDeactivateSet.add(memberId)
    deactivates.push(memberId)
  }

  const deactivateSet = new Set(deactivates)
  const both = [...new Set(activates)].filter((memberId) => deactivateSet.has(memberId))
  if (both.length > 0) {
    problems.push({ code: 'stage-member-both', members: both })
  }

  return {
    id,
    index,
    name:
      typeof source.name === 'string' && source.name.length > 0
        ? source.name
        : t('workbench.stage.unnamed', { index: index + 1 }),
    stageKind: kind,
    activates: [...new Set(activates)].sort((left, right) => left - right),
    deactivates: [...new Set(deactivates)].sort((left, right) => left - right),
    activateGroups: activateGroups.groupIds,
    deactivateGroups: deactivateGroups.groupIds,
    activatedByGroups: activateGroups.groupIds,
    deactivatedByGroups: deactivateGroups.groupIds,
    problems,
  }
}

/**
 * 阶段序列（文档顺序）。
 *
 * @returns {Array<{ id: number | undefined, index: number, name: string,
 *   activates: number[], deactivates: number[], activateGroups: number[],
 *   deactivateGroups: number[], problems: object[] }>}
 *   `index` 是 0 基的施工顺序，界面显示 `阶段 ${index + 1}`。v4 阶段没有实体 id，
 *   `id` 用 `index + 1` 的**客户端身份**（只用于阶段切换 / 结果对齐，不写回文档）。
 */
export function readStages(document) {
  const source = stageSourceOf(document)
  const stages = asArray(source.stages)
  return stages.map((stage, index) => {
    const id = source.kind === 'legacy' ? stageIdOf(stage) : index + 1
    return stageEntryOf(document, stage, index, id, source.kind)
  })
}

/**
 * 某阶段的活动构件集（前 k 阶段并集，扣掉已拆除）。
 *
 * @returns {{ stage: object, memberIds: Set<number>, problems: object[] } | null}
 *   阶段不存在 / id 非法时返回 `null`（界面据此回到"全部构件"并写明原因）。
 *   `problems` 非空表示**活动集不完整**（某个编组无法展开），调用方必须如实显示，
 *   不能把它当成"这些构件全部未激活"。
 */
export function activeMemberIdSet(document, stageId) {
  const wanted = finiteNumber(stageId)
  if (wanted === undefined) return null
  const stages = readStages(document)
  const index = stages.findIndex((stage) => stage.id === wanted)
  if (index < 0) return null

  const memberIds = new Set()
  const problems = []
  for (let position = 0; position <= index; position += 1) {
    const stage = stages[position]
    for (const issue of stage.problems) problems.push({ ...issue, stageIndex: position })
    for (const id of stage.activates) memberIds.add(id)
    for (const id of stage.deactivates) memberIds.delete(id)
  }
  return { stage: stages[index], memberIds, problems }
}

/**
 * 某阶段**未激活**的构件 id（视口据此画施工阶段幽灵）。
 *
 * 为什么由本文件算而不是 `bio-plugin-struct` 自己算：阶段活动集 = 前 k 阶段
 * **并集**，这条解释已经只写在 `activeMemberIdSet` 一处；视口再抄一份迟早
 * 会在"增量 activates"上分叉（把阶段 k 只画成本阶段新增的几根构件）。
 * 视口拿到的是这份**纯数据**，它只负责画半透明，不重新解释阶段语义。
 *
 * 活动集不完整（含无法展开的编组）时返回空数组（= 全部激活）：返回一份缺了
 * 未知构件的幽灵集合会让画面"看起来像"那些构件已施工，比不画幽灵更误导；
 * 真实原因由阶段行 / 工况对话框的 `problems` 显示。
 *
 * 阶段不存在 / id 非法 / 文档没有成员时返回空数组（= 全部激活）：
 * 这是"没有筛选"，不是"所有构件都未激活"。
 *
 * @param {object|null|undefined} document 项目文档
 * @param {number|null|undefined} stageId 当前阶段 id
 * @returns {number[]}
 */
export function inactiveMemberIds(document, stageId) {
  const active = activeMemberIdSet(document, stageId)
  if (active === null || active.problems.length > 0) return []
  const inactive = []
  for (const member of asArray(document?.members)) {
    const id = finiteNumber(member?.id)
    if (id !== undefined && !active.memberIds.has(id)) inactive.push(id)
  }
  return inactive
}

/** 按活动集过滤构件；`memberIds` 为 `null` 表示"不分阶段，全部返回"。 */
export function filterMembersByStage(members, memberIds) {
  const list = asArray(members)
  if (memberIds === null) return list
  return list.filter((member) => {
    const id = finiteNumber(member?.id)
    return id !== undefined && memberIds.has(id)
  })
}

/**
 * 当前文档的**显式编组**清单（工况对话框里要显示"可用的按组激活清单"）。
 *
 * 只列 `membership: 'explicit'` 的通用编组：`resolved` 组的成员由特化规则派生，
 * 不能作为施工阶段的显式集合（ADR-0035 / ADR-0036）。
 *
 * @returns {Array<{ id: number, name: string, memberCount: number }>}
 */
export function explicitGroupSummary(document) {
  const { explicitById, memberIdsByGroup } = groupIndex(document)
  const result = []
  for (const [id, group] of explicitById) {
    result.push({
      id,
      name: groupNameOf(group, id),
      memberCount: (memberIdsByGroup.get(id) ?? []).length,
    })
  }
  result.sort((left, right) => left.id - right.id)
  return result
}

/**
 * 阶段里按组声明的**可读问题**（工况对话框的 JSON 前置校验用）。
 *
 * 与文档校验器（`bio-struct-analysis` 的 `checkStagedConstructionCase`）同口径的
 * 部分是：未知组 / `resolved` 组 / 空组 / 展开后含非 2 结点单元 / 同阶段激活与
 * 拆除冲突。对话框把这些稳定 code 翻成中英文案；具体的成员 / 荷载引用仍由
 * 服务端校验（界面漏判时服务端仍然拦得住）。
 *
 * @returns {object[]} 每条含 `code` 与相关上下文（组 id / 组名 / 字段）。
 */
export function stageGroupIssues(document, stage) {
  const entry = stageEntryOf(document, stage, 0, 1, 'case')
  return entry.problems
}
