/**
 * 施工阶段（ADR-0022）的**只读视图**。
 *
 * `ProjectDocument.documentStages` 的数组顺序就是施工顺序；每阶段只写"增量"
 * （`activates` = 本阶段**新增**激活的构件）。因此"某一阶段的活动构件集"
 * 不是 `stages[k].activates`，而是**前 k 阶段（含 k）的并集**——把当前阶段只画成
 * 本阶段新增的几根构件，会看起来像"结构被拆掉了大半"。
 *
 * 本文件只做并集与排序解释，不改文档；所有函数对畸形输入不抛异常：
 * 阶段数据坏了应显示"无法判断该阶段活动集"，而不是让整个模型树崩掉。
 */

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 阶段编号只做身份；`id` 非法时返回 `undefined`（界面不提供"切到该阶段"的操作）。 */
function stageIdOf(stage) {
  const id = finiteNumber(stage?.id)
  return id === undefined ? undefined : id
}

/** 本阶段新增激活的构件 id（去掉非有限值；重复由文档校验负责，这里不猜）。 */
function activatesOf(stage) {
  const ids = []
  for (const raw of asArray(stage?.activates)) {
    const id = finiteNumber(raw)
    if (id !== undefined) ids.push(id)
  }
  return ids
}

/**
 * 阶段序列（文档顺序）。
 *
 * @returns {Array<{ id: number | undefined, index: number, name: string, activates: number[] }>}
 *   `index` 是 0 基的施工顺序，界面显示 `阶段 ${index + 1}`。
 */
export function readStages(document) {
  return asArray(document?.documentStages).map((stage, index) => ({
    id: stageIdOf(stage),
    index,
    name:
      typeof stage?.name === 'string' && stage.name.length > 0
        ? stage.name
        : `未命名阶段 ${index + 1}`,
    activates: activatesOf(stage),
  }))
}

/**
 * 某阶段的活动构件集（前 k 阶段并集）。
 *
 * @returns {{ stage: { id: number, index: number, name: string, activates: number[] },
 *             memberIds: Set<number> } | null}
 *   阶段不存在 / id 非法时返回 `null`（界面据此回到"全部构件"并写明原因）。
 */
export function activeMemberIdSet(document, stageId) {
  const wanted = finiteNumber(stageId)
  if (wanted === undefined) return null
  const stages = readStages(document)
  const index = stages.findIndex((stage) => stage.id === wanted)
  if (index < 0) return null

  const memberIds = new Set()
  for (let position = 0; position <= index; position += 1) {
    for (const id of stages[position].activates) memberIds.add(id)
  }
  return { stage: stages[index], memberIds }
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
