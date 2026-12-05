/**
 * **仅测试用**的 v6 / v7 夹具助手。
 *
 * 为什么需要：P21 删除了 `StructModelStore` 的 v6 编辑视图与 `snapshot()`，
 * 测试不能再通过 `addMember({ points })` / `{member,end}` / `nodeRefs` 写文档。
 * 测试夹具仍然用**坐标**描述几何（可读性最好），但写入统一走 v7 原生方法：
 *
 *  - 坐标 → `addJoints` / `addMemberV7`；
 *  - 构件引用 → v7 的 joint id / `member.joints`；
 *  - 断言读 `documentV7()` / 各类 `*V7()` 方法；需要 v6 形状（保存路径 /
 *    编辑端点的只读出口）时用 {@link projectV6} 做**只读兼容投影**。
 *
 * 这些助手只被 `*.test.ts` import；不是产品 API，也不导出到包主出口。
 * 它们**不恢复 `snapshot()`**，也不做整份 v6 → v7 编辑换算。
 */
import {
  FORMAT_VERSION,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import { toV6View } from '@building-in-one/bio-struct-analysis/test-only'
import type {
  CoordinateMemberV8,
  DocumentMember,
  DocumentMemberV8,
  DocumentV8CoordinateSource,
  Group,
  Joint,
  JointSupport,
  MemberEnd,
  Point3,
  ProjectDocument,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { MemberV8Definition } from '@building-in-one/bio-struct-model'

import { adaptLegacyDefinitions } from './struct-v8.ts'
import type { LegacyMemberShape } from './struct-v8.ts'

/**
 * v7 仓库 → v6 **只读兼容投影**（深副本）。
 *
 * 只给测试断言用（可读性：断言"控制点落在哪"比逐条查 joint id 直观）；
 * 不是编辑入口，也不得写回文档。产品侧已不再有 `legacy-view` 出口：
 * 设计 / 规范 / 工作台都直接消费 v7，投影只在 `test-only` 与校验边界。
 */
export function projectV6(store: StructModelStore): ProjectDocument {
  return structuredClone(toV6View(store.documentV8()))
}

/** v6 投影里的构件（断言坐标 / v6 字段时用；不存在时抛）。 */
export function memberV6Of(store: StructModelStore, id: number): DocumentMember {
  const member = projectV6(store).members.find((candidate) => candidate.id === id)
  if (member === undefined) throw new Error(`未知构件: ${id}`)
  return member
}

/** 按 id 读 v7 构件；不存在时抛（测试夹具断言用）。 */
export function memberV7Of(store: StructModelStore, id: number): DocumentMemberV8 {
  const member = store.memberV8(id)
  if (member === undefined) throw new Error(`未知构件: ${id}`)
  return member
}

/** 构件当前两端 / 控制点的坐标（按 `member.joints` 读 joint 表）。 */
export function pointsOf(store: StructModelStore, memberId: number): readonly Point3[] {
  return memberV7Of(store, memberId).joints.map((jointId) => {
    const joint = store.getJoint(jointId)
    if (joint === undefined) throw new Error(`构件 ${memberId} 引用了不存在的 joint ${jointId}`)
    return joint.coords
  })
}

/** 构件端点对应的 joint id（`{member,end}` 的 v7 解析）。 */
export function jointIdAtMemberEnd(
  store: StructModelStore,
  memberId: number,
  end: MemberEnd,
): number {
  const member = memberV7Of(store, memberId)
  const jointId = end === 'i' ? member.joints[0] : member.joints[member.joints.length - 1]
  if (jointId === undefined) throw new Error(`构件 ${memberId} 没有 ${end} 端节点`)
  return jointId
}

/** 端点坐标（`{member,end}` 的 v7 解析，读 joint 表）。 */
export function pointAtMemberEnd(
  store: StructModelStore,
  memberId: number,
  end: MemberEnd,
): Point3 {
  const joint = store.getJoint(jointIdAtMemberEnd(store, memberId, end))
  if (joint === undefined) throw new Error(`构件 ${memberId} 的 ${end} 端 joint 不存在`)
  return joint.coords
}

/** 按坐标做补丁（v6 `updateLink({ positions })` 的 v7 对应）。 */
export function patchMemberFromCoords(
  store: StructModelStore,
  id: number,
  patch: Record<string, unknown>,
): void {
  store.transaction(`改构件 ${id}`, (tx) => {
    const next: Record<string, unknown> = { ...patch }
    const raw =
      next['corners'] ?? next['vertices'] ?? next['points'] ?? next['positions']
    delete next['points']
    delete next['corners']
    delete next['vertices']
    delete next['positions']
    if (Array.isArray(raw)) {
      next['joints'] = tx.addJoints(raw as readonly Point3[]).map((joint) => joint.id)
    }
    tx.updateMemberV8(id, next as never, 'patch')
  })
}

/** 批量建点（缺省吸附复用，与客户端 `POST /api/struct/joints` 同语义）。 */
export function addJointsFromCoords(
  store: StructModelStore,
  coords: readonly Point3[],
  options: { readonly snap?: boolean } = {},
): readonly number[] {
  return store.addJoints(coords, options).map((joint) => joint.id)
}

/** 定义里的几何来源坐标（surface 用 corners、solid 用 vertices、其余 points）。 */
function geometryPoints(definition: Record<string, unknown>): readonly Point3[] | undefined {
  if (definition['kind'] === 'surface') {
    const corners = definition['corners']
    if (Array.isArray(corners)) return corners as readonly Point3[]
  }
  if (definition['kind'] === 'solid') {
    const vertices = definition['vertices']
    if (Array.isArray(vertices)) return vertices as readonly Point3[]
  }
  const points = definition['points']
  return Array.isArray(points) ? (points as readonly Point3[]) : undefined
}

/** 去掉 v6 才有的几何字段与 id，留下可直接交给 v7 的属主字段。 */
function attributesOf(definition: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...definition }
  delete copy['id']
  delete copy['points']
  delete copy['corners']
  delete copy['vertices']
  return copy
}

/** 按坐标新建构件：建点 + `addMemberV7` 同一条事务（一步撤销）。 */
export function addMemberFromCoords(
  store: StructModelStore,
  definition: object,
  options: { readonly refresh?: boolean } = {},
): number {
  let createdId = 0
  store.transaction('新建构件', (tx) => {
    const record = definition as Record<string, unknown>
    const geometry = geometryPoints(record)
    if (geometry === undefined) throw new Error('测试夹具缺少构件几何（points / corners / vertices）')
    const joints = tx.addJoints(geometry).map((joint) => joint.id)
    createdId = tx.addMemberV8(
      {
        ...(attributesOf(record) as unknown as Omit<MemberV8Definition, 'joints'>),
        joints,
      },
      options,
    )
  })
  return createdId
}

/**
 * 把"按坐标写的构件定义"改写成 v7 请求体（`points/corners/vertices` → `joints`）。
 *
 * 先按坐标建点（缺省吸附复用，与真实客户端一致），再交给 HTTP 端点。这样
 * 用例的请求体仍然按几何书写，但**写入口只收 joint id**——测试的是 v7 契约，
 * 而不是按坐标二次换算。建点会占用各自的撤销步；调用方若断言"一次 undo
 * 撤销本次编辑"，应在建点之后取撤销栈基线。
 */
export function memberBodyWithJoints(
  store: StructModelStore,
  definition: object,
  options: { readonly snap?: boolean } = {},
): Record<string, unknown> {
  const record = definition as Record<string, unknown>
  const geometry = geometryPoints(record)
  if (geometry === undefined) throw new Error('测试夹具缺少构件几何（points / corners / vertices）')
  const joints = addJointsFromCoords(store, geometry, options)
  return { ...attributesOf(record), joints }
}

/** 没有任何构件 / 连接 / 内部连接点引用的 joint（v7 的"孤立节点"）。 */
export function isolatedJointsOf(store: StructModelStore): readonly Joint[] {
  const document = store.documentV8()
  const referenced = new Set<number>()
  for (const member of document.members) {
    for (const jointId of member.joints) referenced.add(jointId)
    for (const jointId of member.interiorJoints ?? []) referenced.add(jointId)
  }
  return document.joints.filter((joint) => !referenced.has(joint.id))
}

/** 孤立节点的坐标（按坐标升序，与 v6 `snapshot().isolatedNodes` 同序）。 */
export function isolatedJointCoords(store: StructModelStore): readonly Point3[] {
  return isolatedJointsOf(store)
    .map((joint) => joint.coords)
    .sort((left, right) => left[0] - right[0] || left[1] - right[1] || left[2] - right[2])
}

/** v7 里的连接（`kind: 'link'` 的构件条目）。 */
export function linksOf(store: StructModelStore): readonly DocumentMemberV8[] {
  return store.membersV8().filter((member) => member.kind === 'link')
}

/** 按 id 读 v7 连接；不存在时抛。 */
export function linkV7Of(store: StructModelStore, id: number): DocumentMemberV8 {
  const link = store.memberV8(id)
  if (link === undefined || link.kind !== 'link') throw new Error(`未知连接: ${id}`)
  return link
}

/** 连接两端的坐标（v6 `link.positions` 的 v7 对应：读 `member.joints`）。 */
export function linkPositions(
  store: StructModelStore,
  id: number,
): readonly [Point3, Point3] {
  const points = pointsOf(store, id)
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) throw new Error(`连接 ${id} 没有两端`)
  return [first, last]
}

/** 刚性连接两端的坐标（v6 `rigidLink.positions` 的 v7 对应：master / slave joint）。 */
export function rigidLinkPositions(
  store: StructModelStore,
  id: number,
): readonly [Point3, Point3] {
  const link = store.rigidLinksV8().find((candidate) => candidate.id === id)
  if (link === undefined) throw new Error(`未知刚性连接: ${id}`)
  const master = store.getJoint(link.master)
  const slave = store.getJoint(link.slave)
  if (master === undefined || slave === undefined) {
    throw new Error(`刚性连接 ${id} 的 master / slave joint 不存在`)
  }
  return [master.coords, slave.coords]
}

/** 按 joint id 读节点支座属性；没有支座时返回 `undefined`（断言常用）。 */
export function supportOfJoint(
  store: StructModelStore,
  jointId: number,
): JointSupport | undefined {
  return store.getJoint(jointId)?.support
}

/** 按 id 读 v7 荷载样式里的荷载条目（`getPattern` 的 v7 对应）。 */
export function loadsOfPattern(
  store: StructModelStore,
  patternId: number,
): ReturnType<StructModelStore['patternsV8']>[number]['loads'] {
  return store.patternsV8().find((pattern) => pattern.id === patternId)?.loads ?? []
}

/** v6 `Group`（nodeRefs 坐标）→ v7 `jointIds`（按坐标反查 joint）。 */
export function addGroupFromNodeRefs(
  store: StructModelStore,
  definition: Omit<Group, 'id'>,
): number {
  const { nodeRefs, id: _id, ...rest } = definition as Omit<Group, 'id'> & { readonly id?: number }
  const jointIds =
    nodeRefs === undefined || nodeRefs.length === 0
      ? undefined
      : nodeRefs.map((point) => {
          const joint = store.jointAt(point)
          if (joint === undefined) {
            throw new Error(`测试夹具的编组节点 (${point.join(', ')}) 不对应任何 joint`)
          }
          return joint.id
        })
  return store.addGroupV8({
    ...(rest as Omit<Group, 'id'>),
    ...(jointIds === undefined ? {} : { jointIds }),
  } as never)
}

/* ─────────────── v6 形状夹具 → v8 文档（**仅测试**的构造助手） ─────────────── */

/**
 * 把"按 v6 形状书写"的测试夹具（材料 `E` Pa、截面 `shape + params`、构件
 * `materialId`）换算成 v8 坐标构造输入。
 *
 * 为什么测试仍这么写：几百个夹具按 `{ shape: 'rect', params: { b, h } }` 与
 * `materialId` 书写可读性最好，逐条改写成 parts 字面量会让 diff 淹没语义。
 * 换算走产品侧的 {@link adaptLegacyDefinitions}（与服务端对旧插件输出做的是
 * **同一份**映射），测试因此仍然覆盖真实的 v8 构造与校验，而不是另一套替身。
 *
 * 注意：这不是"打开 v6 文件"的兼容层——`documentV8FromCoordinates` 依旧只产
 * v8；`formatVersion` 只是构造输入的标记（不是可打开的文件版本）。
 */
export function v8CoordinateSource(document: ProjectDocument): DocumentV8CoordinateSource {
  const adapted = adaptLegacyDefinitions(
    {
      materials: document.materials,
      frameSections: document.frameSections,
      surfaceSections: document.surfaceSections,
    },
    document.members as unknown as LegacyMemberShape[],
  )
  return {
    ...document,
    // 构造输入不是可打开的文件版本：`documentV8FromCoordinates` 明确拒绝
    // `formatVersion === FORMAT_VERSION_V8` 的输入（那是已构造好的文档）。
    // v6 夹具本来就带 FORMAT_VERSION，原样透传即可，不要改成 8。
    formatVersion: FORMAT_VERSION,
    members: adapted.members as unknown as CoordinateMemberV8[],
    frameSections: adapted.frameSections,
    surfaceSections: adapted.surfaceSections,
    solidSections: adapted.solidSections,
    cableSections: [],
    materials: adapted.materials,
  } as unknown as DocumentV8CoordinateSource
}

/** v6 形状夹具 → **完整 v8 文档**（坐标落成 joints）。 */
export function v8Document(document: ProjectDocument): ProjectDocumentV8 {
  return documentV8FromCoordinates(v8CoordinateSource(document)).document
}

/** 打开一份 v6 形状夹具：先换算成 v8，再走严格打开。 */
export function openLegacyStore(document: ProjectDocument): StructModelStore {
  return StructModelStore.from(v8Document(document))
}
