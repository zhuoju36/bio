/**
 * **文档级节点（joint）索引**：把"按坐标分散在各类对象里"的节点聚成一份
 * 可查询清单（P7.5）。
 *
 * 文档层没有结点实体（ADR-0017 §一）：节点是构件 `points` / 面 `corners` /
 * 体块 `vertices`、Link / 刚性连接 `positions`、`isolatedNodes` 这些**坐标**
 * 按 `nodeKey`（1e-6 m）合并出来的。AI 要在"把节点 (0,0,4) 向上移 1 m"
 * 这类请求里先查坐标，就不能靠猜——本模块给 `struct.list_joints` 与
 * 移动工具的提案预览提供同一份只读索引。
 *
 * 纯函数、不抛异常：畸形条目跳过（校验器负责报告坏数据），索引只回答
 * "有哪些节点、谁引用它、锚了哪些支座/结点荷载"。
 */

import { memberAnchorPoints, nodeKey } from '@building-in-one/bio-struct-analysis'
import type { MemberEnd, Point3, ProjectDocument } from '@building-in-one/bio-struct-analysis'

/** 一个构件在某个节点上的引用明细。 */
export interface JointMemberReference {
  readonly id: number
  readonly kind: string
  readonly name?: string
  /** `member.points` 里的下标（0 基）。 */
  readonly points: readonly number[]
  /** `member.corners` 里的下标（0 基）。 */
  readonly corners: readonly number[]
  /** `member.vertices` 里的下标（0 基）。 */
  readonly vertices: readonly number[]
  /** 作为构件端点（`i` / `j`）被引用；锚在端点的支座/荷载据此归到本节点。 */
  readonly ends: readonly MemberEnd[]
}

/** 一条 Link / 刚性连接在某个节点上的引用。 */
export interface JointLinkReference {
  readonly id: number
  /** 第几个端点（1 基：1 / 2）。 */
  readonly ends: readonly number[]
}

/** 锚在该节点上的支座。 */
export interface JointSupportReference {
  readonly id: number
  readonly member: number
  readonly end: MemberEnd
}

/** 锚在该节点上的结点荷载（样式 id + 数组下标 + 构件端点）。 */
export interface JointNodalLoadReference {
  readonly patternId: number
  readonly patternName: string
  readonly loadIndex: number
  readonly member: number
  readonly end: MemberEnd
}

/** 一个文档级节点（joint）：坐标 + 全部引用对象。 */
export interface DocumentJoint {
  readonly point: Point3
  readonly members: readonly JointMemberReference[]
  readonly links: readonly JointLinkReference[]
  readonly rigidLinks: readonly JointLinkReference[]
  /** 落在该坐标上的 `isolatedNodes` 下标（0 基）。 */
  readonly isolatedNodes: readonly number[]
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
  readonly point: Point3
  readonly members: JointMemberReference[]
  readonly links: JointLinkReference[]
  readonly rigidLinks: JointLinkReference[]
  readonly isolatedNodes: number[]
  readonly supports: JointSupportReference[]
  readonly nodalLoads: JointNodalLoadReference[]
}

/** 构件端点坐标（`i` / `j`）；控制点畸形时 `undefined`。 */
function endpointOf(member: { points?: unknown }, end: MemberEnd): Point3 | undefined {
  const anchors = memberAnchorPoints(member)
  if (anchors === undefined || anchors.length === 0) return undefined
  const point = end === 'i' ? anchors[0] : anchors[anchors.length - 1]
  return point === undefined || !isPoint3(point) ? undefined : point
}

/**
 * 收集文档里的全部节点（按 `nodeKey` 去重，顺序 = 首次出现顺序）。
 *
 * 顺序：构件 → Link → 刚性连接 → 孤立节点。同一坐标上多类对象会合并成一条，
 * 引用明细各自保留；AI 看到的就是"这个节点上挂了多少东西"。
 */
export function collectDocumentJoints(document: ProjectDocument): readonly DocumentJoint[] {
  const byKey = new Map<string, MutableJoint>()
  const jointAt = (point: Point3): MutableJoint => {
    const key = nodeKey(point)
    const existing = byKey.get(key)
    if (existing !== undefined) return existing
    const created: MutableJoint = {
      point: [point[0], point[1], point[2]],
      members: [],
      links: [],
      rigidLinks: [],
      isolatedNodes: [],
      supports: [],
      nodalLoads: [],
    }
    byKey.set(key, created)
    return created
  }

  for (const member of document.members) {
    if (Array.isArray(member.points)) {
      for (const [index, point] of member.points.entries()) {
        if (isPoint3(point)) {
          const joint = jointAt(point)
          const existing = joint.members.find((candidate) => candidate.id === member.id)
          if (existing === undefined) {
            // 先放一个占位引用，稍后按成员一次性补齐下标；这里只登记节点存在。
            joint.members.push({
              id: member.id,
              kind: member.kind,
              ...(member.name === undefined ? {} : { name: member.name }),
              points: [index],
              corners: [],
              vertices: [],
              ends: [],
            })
          } else {
            // 同一根构件的多个控制点落在同一个节点上（退化几何）：合并明细。
            const updated: JointMemberReference = {
              ...existing,
              points: [...existing.points, index],
            }
            joint.members[joint.members.indexOf(existing)] = updated
          }
        }
      }
    }
    if (Array.isArray(member.corners)) {
      for (const [index, point] of member.corners.entries()) {
        if (!isPoint3(point)) continue
        const joint = jointAt(point)
        const existing = joint.members.find((candidate) => candidate.id === member.id)
        if (existing === undefined) {
          joint.members.push({
            id: member.id,
            kind: member.kind,
            ...(member.name === undefined ? {} : { name: member.name }),
            points: [],
            corners: [index],
            vertices: [],
            ends: [],
          })
        } else if (!existing.corners.includes(index)) {
          joint.members[joint.members.indexOf(existing)] = {
            ...existing,
            corners: [...existing.corners, index],
          }
        }
      }
    }
    if (Array.isArray(member.vertices)) {
      for (const [index, point] of member.vertices.entries()) {
        if (!isPoint3(point)) continue
        const joint = jointAt(point)
        const existing = joint.members.find((candidate) => candidate.id === member.id)
        if (existing === undefined) {
          joint.members.push({
            id: member.id,
            kind: member.kind,
            ...(member.name === undefined ? {} : { name: member.name }),
            points: [],
            corners: [],
            vertices: [index],
            ends: [],
          })
        } else if (!existing.vertices.includes(index)) {
          joint.members[joint.members.indexOf(existing)] = {
            ...existing,
            vertices: [...existing.vertices, index],
          }
        }
      }
    }
    // 端点身份：`points` 首 / 末（体块缺省 points 时用 vertices 首末）。
    // 端点身份只用于把支座 / 结点荷载归到节点（它们锚在 `member + end` 上）。
    const anchors = memberAnchorPoints(member)
    if (anchors !== undefined && anchors.length >= 2) {
      const first = anchors[0]
      const last = anchors[anchors.length - 1]
      const addEnd = (point: Point3, end: MemberEnd): void => {
        const joint = jointAt(point)
        const existing = joint.members.find((candidate) => candidate.id === member.id)
        if (existing === undefined || existing.ends.includes(end)) return
        joint.members[joint.members.indexOf(existing)] = {
          ...existing,
          ends: [...existing.ends, end],
        }
      }
      if (isPoint3(first)) addEnd(first, 'i')
      if (isPoint3(first) && isPoint3(last) && nodeKey(last) !== nodeKey(first)) addEnd(last, 'j')
    }
  }

  for (const link of document.links ?? []) {
    if (!Array.isArray(link.positions)) continue
    for (const [index, point] of link.positions.entries()) {
      if (!isPoint3(point)) continue
      const joint = jointAt(point)
      const existing = joint.links.find((candidate) => candidate.id === link.id)
      if (existing === undefined) {
        joint.links.push({ id: link.id, ends: [index + 1] })
      } else if (!existing.ends.includes(index + 1)) {
        joint.links[joint.links.indexOf(existing)] = { ...existing, ends: [...existing.ends, index + 1] }
      }
    }
  }

  for (const rigidLink of document.rigidLinks ?? []) {
    if (!Array.isArray(rigidLink.positions)) continue
    for (const [index, point] of rigidLink.positions.entries()) {
      if (!isPoint3(point)) continue
      const joint = jointAt(point)
      const existing = joint.rigidLinks.find((candidate) => candidate.id === rigidLink.id)
      if (existing === undefined) {
        joint.rigidLinks.push({ id: rigidLink.id, ends: [index + 1] })
      } else if (!existing.ends.includes(index + 1)) {
        joint.rigidLinks[joint.rigidLinks.indexOf(existing)] = {
          ...existing,
          ends: [...existing.ends, index + 1],
        }
      }
    }
  }

  for (const [index, point] of (document.isolatedNodes ?? []).entries()) {
    if (!isPoint3(point)) continue
    const joint = jointAt(point)
    if (!joint.isolatedNodes.includes(index)) joint.isolatedNodes.push(index)
  }

  // 支座 / 结点荷载锚在构件端点上：按端点坐标归到节点。
  for (const support of document.supports) {
    const target = support.target
    if (target === undefined || target.kind !== 'member-end') continue
    const member = document.members.find((candidate) => candidate.id === target.member)
    if (member === undefined) continue
    const point = endpointOf(member, target.end)
    if (point === undefined) continue
    jointAt(point).supports.push({ id: support.id, member: target.member, end: target.end })
  }
  for (const pattern of document.patterns) {
    for (const [loadIndex, load] of pattern.loads.entries()) {
      if (load.kind !== 'nodal') continue
      const member = document.members.find((candidate) => candidate.id === load.member)
      if (member === undefined) continue
      const point = endpointOf(member, load.end)
      if (point === undefined) continue
      jointAt(point).nodalLoads.push({
        patternId: pattern.id,
        patternName: pattern.name,
        loadIndex,
        member: load.member,
        end: load.end,
      })
    }
  }

  return [...byKey.values()]
}

/** 按坐标（`nodeKey` 容差）查节点；没有时 `undefined`。 */
export function findDocumentJoint(
  document: ProjectDocument,
  point: Point3,
): DocumentJoint | undefined {
  const key = nodeKey(point)
  return collectDocumentJoints(document).find((joint) => nodeKey(joint.point) === key)
}

/** 一次移动会影响多少对象（口径与 store 的 `GeometryMoveCounts` 一致）。 */
export interface JointMoveCounts {
  readonly members: number
  readonly points: number
  readonly links: number
  readonly rigidLinks: number
  readonly isolatedNodes: number
}

/** 一个节点的受影响对象计数。 */
export function jointMoveCounts(joint: DocumentJoint): JointMoveCounts {
  return {
    members: joint.members.length,
    points: joint.members.reduce(
      (total, member) => total + member.points.length + member.corners.length + member.vertices.length,
      0,
    ),
    links: joint.links.length,
    rigidLinks: joint.rigidLinks.length,
    isolatedNodes: joint.isolatedNodes.length,
  }
}

/**
 * 平移一批构件（或整个模型）的受影响对象计数。
 *
 * @param ids 省略 = 整个模型（连接 / 孤立节点一起算）；给定时只看这些构件。
 */
export function translateMoveCounts(
  document: ProjectDocument,
  ids?: readonly number[],
): JointMoveCounts {
  const selected = ids === undefined ? undefined : new Set(ids)
  let members = 0
  let points = 0
  for (const member of document.members) {
    if (selected !== undefined && !selected.has(member.id)) continue
    members += 1
    if (Array.isArray(member.points)) points += member.points.length
    if (Array.isArray(member.corners)) points += member.corners.length
    if (Array.isArray(member.vertices)) points += member.vertices.length
  }
  if (selected !== undefined) {
    return { members, points, links: 0, rigidLinks: 0, isolatedNodes: 0 }
  }
  return {
    members,
    points,
    links: (document.links ?? []).length,
    rigidLinks: (document.rigidLinks ?? []).length,
    isolatedNodes: (document.isolatedNodes ?? []).length,
  }
}

/** 坐标显示：`(0, 0, 4)`（米），消掉浮点尾差。 */
export function formatJointPoint(point: Point3): string {
  return `(${point.map((value) => String(Number(value.toPrecision(6)))).join(', ')})`
}

/** 计数 → 一句可读摘要（提案卡 / 预览共用，避免两处措辞漂移）。 */
export function formatMoveCounts(counts: JointMoveCounts): string {
  const parts: string[] = []
  if (counts.members > 0) parts.push(`${counts.members} 个构件`)
  if (counts.links > 0) parts.push(`${counts.links} 个连接`)
  if (counts.rigidLinks > 0) parts.push(`${counts.rigidLinks} 个刚性连接`)
  if (counts.isolatedNodes > 0) parts.push(`${counts.isolatedNodes} 个孤立节点`)
  return parts.length === 0 ? '没有对象会被移动' : parts.join('、')
}
