/**
 * **文档级节点（joint）索引**：把 v7 文档的 `joints[]` 与"谁引用它"聚成一份
 * 可查询清单。
 *
 * v7 里 joint 是**一等实体**（ADR-0056）：坐标只在 `joints[].coords` 出现一次，
 * 构件存 `joints`（joint id 数组），支座锚 `support.joint`，编组节点成员是
 * `group.jointIds`，刚性连接用 `master` / `slave`。AI 要在"把节点 #3 向上移 1 m"
 * 这类请求里先查 id / 坐标，就不能靠猜——本模块给 `struct.list_joints` 与移动
 * 工具的提案预览提供同一份只读索引。
 *
 * 纯函数、不抛异常：畸形条目跳过（校验器负责报告坏数据），索引只回答
 * "有哪些 joint、谁引用它、锚了哪些支座/节点荷载"。
 */

import { nodeKey } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentRigidLinkV7,
  Joint,
  MemberEnd,
  MemberKindV7,
  Point3,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'

/** 一个构件在某个 joint 上的引用明细。 */
export interface JointMemberReference {
  readonly id: number
  readonly kind: MemberKindV7
  readonly name?: string
  /** `member.joints` 里的下标（0 基）；同一构件多次引用同一 joint 时列出全部。 */
  readonly jointIndexes: readonly number[]
  /** 作为构件端点（frame / link 的首 / 末）被引用时的端标记。 */
  readonly ends: readonly MemberEnd[]
}

/** 一条刚性连接在某个 joint 上的引用（master / slave 都是 joint id）。 */
export interface JointRigidLinkReference {
  readonly id: number
  readonly role: 'master' | 'slave'
}

/** 一个编组把该 joint 列为节点成员（`group.jointIds`）。 */
export interface JointGroupReference {
  readonly id: number
  readonly name: string
  readonly kind: string
}

/** 锚在该 joint 上的支座。 */
export interface JointSupportReference {
  readonly id: number
  readonly preset: string
}

/** 锚在该 joint 上的节点荷载 / 强制位移（样式 id + 数组下标 + 类别）。 */
export interface JointNodalLoadReference {
  readonly patternId: number
  readonly patternName: string
  readonly loadIndex: number
  readonly kind: 'nodal' | 'displacement'
}

/** 一个文档级节点（joint）：id + 坐标 + 全部引用对象。 */
export interface DocumentJoint {
  readonly id: number
  readonly coords: Point3
  readonly name?: string
  readonly members: readonly JointMemberReference[]
  readonly rigidLinks: readonly JointRigidLinkReference[]
  readonly groups: readonly JointGroupReference[]
  readonly supports: readonly JointSupportReference[]
  readonly nodalLoads: readonly JointNodalLoadReference[]
}

/** 是否是 3 个有限数。 */
function isPoint3(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** 构建期的可变节点（对外只以只读的 {@link DocumentJoint} 返回）。 */
interface MutableJoint {
  readonly id: number
  readonly coords: Point3
  readonly name?: string
  readonly members: JointMemberReference[]
  readonly rigidLinks: JointRigidLinkReference[]
  readonly groups: JointGroupReference[]
  readonly supports: JointSupportReference[]
  readonly nodalLoads: JointNodalLoadReference[]
}

/**
 * 收集文档里的全部 joint（顺序 = `document.joints` 顺序）。
 *
 * 引用明细按"成员对象"聚合：一根构件引用同一 joint 两次（退化几何）时
 * `joints` 下标会列全，而不是把构件重复两行。
 */
export function collectDocumentJoints(document: ProjectDocumentV7): readonly DocumentJoint[] {
  const byId = new Map<number, MutableJoint>()
  const joints: Joint[] = Array.isArray(document.joints) ? [...document.joints] : []
  for (const joint of joints) {
    if (joint === null || typeof joint !== 'object') continue
    if (typeof joint.id !== 'number' || !Number.isInteger(joint.id) || joint.id <= 0) continue
    if (!isPoint3(joint.coords)) continue
    if (byId.has(joint.id)) continue
    byId.set(joint.id, {
      id: joint.id,
      coords: [joint.coords[0], joint.coords[1], joint.coords[2]],
      ...(typeof joint.name === 'string' ? { name: joint.name } : {}),
      members: [],
      rigidLinks: [],
      groups: [],
      supports: [],
      nodalLoads: [],
    })
  }

  const members = Array.isArray(document.members) ? document.members : []
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (typeof member.id !== 'number' || !Array.isArray(member.joints)) continue
    // 每个 joint 在该构件里的下标集合（同一 joint 可能被引用多次）。
    const indexesByJoint = new Map<number, number[]>()
    for (const [index, jointId] of member.joints.entries()) {
      if (typeof jointId !== 'number' || !byId.has(jointId)) continue
      const indexes = indexesByJoint.get(jointId)
      if (indexes === undefined) indexesByJoint.set(jointId, [index])
      else indexes.push(index)
    }
    for (const [jointId, indexes] of indexesByJoint) {
      const joint = byId.get(jointId)
      if (joint === undefined) continue
      const last = member.joints.length - 1
      const ends: MemberEnd[] = []
      // 端点身份只对 frame / link 有意义；面角点 / 体块顶点没有 i/j 语义。
      if (member.kind === 'frame' || member.kind === 'link') {
        if (indexes.includes(0)) ends.push('i')
        if (last > 0 && indexes.includes(last)) ends.push('j')
      }
      joint.members.push({
        id: member.id,
        kind: member.kind,
        ...(typeof member.name === 'string' ? { name: member.name } : {}),
        jointIndexes: indexes,
        ends,
      })
    }
  }

  const rigidLinks = Array.isArray(document.rigidLinks) ? document.rigidLinks : []
  for (const link of rigidLinks) {
    if (link === null || typeof link !== 'object') continue
    addRigidLinkReference(byId, link, 'master')
    addRigidLinkReference(byId, link, 'slave')
  }

  const groups = Array.isArray(document.groups) ? document.groups : []
  for (const group of groups) {
    if (group === null || typeof group !== 'object' || !Array.isArray(group.jointIds)) continue
    for (const jointId of group.jointIds) {
      if (typeof jointId !== 'number') continue
      const joint = byId.get(jointId)
      if (joint === undefined) continue
      joint.groups.push({
        id: group.id,
        name: typeof group.name === 'string' ? group.name : '',
        kind: typeof group.kind === 'string' ? group.kind : '?',
      })
    }
  }

  const supports = Array.isArray(document.supports) ? document.supports : []
  for (const support of supports) {
    if (support === null || typeof support !== 'object') continue
    const joint = typeof support.joint === 'number' ? byId.get(support.joint) : undefined
    if (joint === undefined) continue
    joint.supports.push({
      id: support.id,
      preset: typeof support.preset === 'string' ? support.preset : '?',
    })
  }

  const patterns = Array.isArray(document.patterns) ? document.patterns : []
  for (const pattern of patterns) {
    if (pattern === null || typeof pattern !== 'object' || !Array.isArray(pattern.loads)) continue
    for (const [loadIndex, load] of pattern.loads.entries()) {
      if (load === null || typeof load !== 'object') continue
      const kind = load.kind
      if (kind !== 'nodal' && kind !== 'displacement') continue
      const jointId = (load as { readonly joint?: unknown }).joint
      if (typeof jointId !== 'number') continue
      const joint = byId.get(jointId)
      if (joint === undefined) continue
      joint.nodalLoads.push({
        patternId: typeof pattern.id === 'number' ? pattern.id : 0,
        patternName: typeof pattern.name === 'string' ? pattern.name : '',
        loadIndex,
        kind,
      })
    }
  }

  return [...byId.values()]
}

/** 一条刚性连接的一个端；端 id 不存在时静默跳过（校验器负责报告悬空）。 */
function addRigidLinkReference(
  byId: ReadonlyMap<number, MutableJoint>,
  link: DocumentRigidLinkV7,
  role: 'master' | 'slave',
): void {
  const jointId = role === 'master' ? link.master : link.slave
  if (typeof jointId !== 'number') return
  const joint = byId.get(jointId)
  if (joint === undefined) return
  joint.rigidLinks.push({ id: link.id, role })
}

/** 按 joint id 查节点；没有时 `undefined`。 */
export function findDocumentJointById(
  document: ProjectDocumentV7,
  id: number,
): DocumentJoint | undefined {
  return collectDocumentJoints(document).find((joint) => joint.id === id)
}

/** 按坐标（`nodeKey` 容差）查节点；没有时 `undefined`。 */
export function findDocumentJoint(
  document: ProjectDocumentV7,
  point: Point3,
): DocumentJoint | undefined {
  const key = nodeKey(point)
  return collectDocumentJoints(document).find((joint) => nodeKey(joint.coords) === key)
}

/** 一次移动会影响多少对象（口径与 store 的 `GeometryMoveCounts` 同源）。 */
export interface JointMoveCounts {
  readonly members: number
  /** member.joints 里指向该 joint 的引用条目数。 */
  readonly jointRefs: number
  readonly rigidLinks: number
  readonly groups: number
}

/** 一个节点的受影响对象计数。 */
export function jointMoveCounts(joint: DocumentJoint): JointMoveCounts {
  return {
    members: joint.members.length,
    jointRefs: joint.members.reduce((total, member) => total + member.jointIndexes.length, 0),
    rigidLinks: joint.rigidLinks.length,
    groups: joint.groups.length,
  }
}

/**
 * 平移一批构件（或整个模型）的受影响对象计数。
 *
 * @param ids 省略 = 整个模型（刚性连接一起算）；给定时只看这些构件。
 */
export function translateMoveCounts(
  document: ProjectDocumentV7,
  ids?: readonly number[],
): JointMoveCounts {
  const members = Array.isArray(document.members) ? document.members : []
  const selected = ids === undefined ? undefined : new Set(ids)
  let memberCount = 0
  let jointRefs = 0
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (selected !== undefined && !selected.has(member.id)) continue
    memberCount += 1
    if (Array.isArray(member.joints)) jointRefs += member.joints.length
  }
  if (selected !== undefined) {
    return { members: memberCount, jointRefs, rigidLinks: 0, groups: 0 }
  }
  const rigidLinks = Array.isArray(document.rigidLinks) ? document.rigidLinks.length : 0
  const groups = Array.isArray(document.groups)
    ? document.groups.reduce(
        (total, group) => total + (Array.isArray(group?.jointIds) ? group.jointIds.length : 0),
        0,
      )
    : 0
  return { members: memberCount, jointRefs, rigidLinks, groups }
}

/** 坐标显示：`(0, 0, 4)`（米），消掉浮点尾差。 */
export function formatJointPoint(point: Point3): string {
  return `(${point.map((value) => String(Number(value.toPrecision(6)))).join(', ')})`
}

/** 移动计数允许的两种来源：工具预览（joint 口径）与服务端返回的移动统计。 */
export interface MoveCountsLike {
  readonly members: number
  readonly jointRefs?: number
  readonly points?: number
  readonly rigidLinks?: number
  readonly groups?: number
  readonly groupRefs?: number
  readonly freeJoints?: number
}

/** 计数 → 一句可读摘要（提案卡 / 预览共用，避免两处措辞漂移）。 */
export function formatMoveCounts(counts: MoveCountsLike): string {
  const parts: string[] = []
  const jointRefs = counts.jointRefs ?? counts.points ?? 0
  const groups = counts.groups ?? counts.groupRefs ?? 0
  if (counts.members > 0) parts.push(`${counts.members} 个构件`)
  if (jointRefs > 0) parts.push(`${jointRefs} 个节点引用`)
  if ((counts.rigidLinks ?? 0) > 0) parts.push(`${counts.rigidLinks ?? 0} 个刚性连接`)
  if (groups > 0) parts.push(`${groups} 个编组引用`)
  if ((counts.freeJoints ?? 0) > 0) parts.push(`${counts.freeJoints ?? 0} 个自由节点`)
  return parts.length === 0 ? '没有对象会被移动' : parts.join('、')
}
