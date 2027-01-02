/**
 * **仅测试用**的 v7 夹具助手。
 *
 * 为什么需要：P21 删除了 store 的 v6 编辑视图与 `toV7PreservingJoints`，测试不能再
 * 通过 `addMember({ points })` 这类入口写文档。测试里的夹具仍然用坐标描述几何
 * （可读性最好），但**写入统一走 v7 原生方法**：
 *
 *  - 坐标 → `transaction(addJoints + addMemberV8)`；
 *  - 构件引用 → v7 的 joint id / `member.joint`；
 *  - 断言读 `store.documentV8()` / `store.memberV8()`。
 *
 * 这些助手只被 `*.test.ts` import；不是产品 API，也不导出到包主出口。
 * 它们不恢复 `snapshot()`（该 API 已删除），也不做整份 v6 → v7 编辑换算。
 */
import type {
  DocumentLink,
  DocumentMemberV8,
  DocumentRigidLink,
  DocumentV8CoordinateSource,
  Group,
  MemberEnd,
  Point3,
  Support,
} from '@building-in-one/bio-struct-analysis'
import type { StructModel } from './model.ts'
import type {
  MemberV8Definition,
  MemberV8Patch,
  MemberV8Update,
  StructModelStore,
} from './store.ts'

/**
 * 测试夹具的文档类型：**坐标构造输入**（可直接交给 `documentV8FromCoordinates`）
 * 同时满足 `deriveAnalysisModel` 的 `StructModel` 入参。
 *
 * 两者的差别只在 `groups` 的成员口径（v8 `GroupV7.jointIds` vs 构造输入
 * `Group.nodeRefs`）；夹具里按坐标给 `groups: []` 时两者都成立。几何仍用坐标
 * （`points / corners / vertices`），落成 v8 由构造核心负责。
 */
export type TestDocument = DocumentV8CoordinateSource & StructModel

/** 构件定义里的几何来源坐标（surface 用 corners、solid 用 vertices、其余 points）。 */
function geometryPoints(definition: Record<string, unknown>): readonly Point3[] | undefined {
  const record = definition as Record<string, unknown>
  if (record['kind'] === 'surface') {
    const corners = record['corners']
    if (Array.isArray(corners)) return corners as readonly Point3[]
    const points = record['points']
    return Array.isArray(points) ? (points as readonly Point3[]) : undefined
  }
  if (record['kind'] === 'solid') {
    const vertices = record['vertices']
    if (Array.isArray(vertices)) return vertices as readonly Point3[]
    const points = record['points']
    return Array.isArray(points) ? (points as readonly Point3[]) : undefined
  }
  const points = record['points']
  return Array.isArray(points) ? (points as readonly Point3[]) : undefined
}

/** 定义里现成的 v7 joint 引用（补丁 / 已投影成员）。 */
function jointsOf(definition: Record<string, unknown>): readonly number[] | undefined {
  const joints = definition['joints']
  return Array.isArray(joints) && joints.every((id) => typeof id === 'number')
    ? (joints as readonly number[])
    : undefined
}

/** 去掉 v6 才有的几何字段与 id，留下可直接交给 v7 的属主字段。 */
function attributesOf(definition: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...(definition as unknown as Record<string, unknown>) }
  delete copy['id']
  delete copy['points']
  delete copy['corners']
  delete copy['vertices']
  return copy
}

/** 按坐标新建构件：建点 + `addMemberV8` 同一条事务（一步撤销）。 */
export function addMemberFromCoords(
  store: StructModelStore,
  definition: object,
  options: { readonly refresh?: boolean } = {},
): number {
  let createdId = 0
  store.transaction('新建构件', (tx) => {
    const record = definition as Record<string, unknown>
    const geometry = geometryPoints(record)
    const joints =
      geometry !== undefined
        ? tx.addJoints(geometry).map((joint) => joint.id)
        : jointsOf(record)
    if (joints === undefined) throw new Error('测试夹具缺少构件几何（points / corners / vertices / joints）')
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

/** 按坐标批量新建构件：一次事务、一次撤销步。 */
export function addMembersFromCoords(
  store: StructModelStore,
  definitions: readonly object[],
  options: { readonly refresh?: boolean } = {},
): readonly number[] {
  let createdIds: readonly number[] = []
  store.transaction(`批量新建 ${definitions.length} 根构件`, (tx) => {
    const prepared: MemberV8Definition[] = definitions.map((definition) => {
      const record = definition as Record<string, unknown>
      const geometry = geometryPoints(record)
      const joints =
        geometry !== undefined
          ? tx.addJoints(geometry).map((joint) => joint.id)
          : jointsOf(record)
      if (joints === undefined) throw new Error('测试夹具缺少构件几何')
      return {
        ...(attributesOf(record) as unknown as Omit<MemberV8Definition, 'joints'>),
        joints,
      }
    })
    createdIds = tx.addMembersV8(prepared, options)
  })
  return createdIds
}

/** 用坐标做整体替换（v6 `updateMember(..., 'replace')` 的 v7 对应）。 */
export function updateMemberFromCoords(
  store: StructModelStore,
  id: number,
  definition: object,
): void {
  store.transaction(`改构件 ${id}`, (tx) => {
    const record = definition as Record<string, unknown>
    const geometry = geometryPoints(record)
    const joints =
      geometry !== undefined
        ? tx.addJoints(geometry).map((joint) => joint.id)
        : jointsOf(record)
    if (joints === undefined) throw new Error('测试夹具缺少构件几何')
    tx.updateMemberV8(
      id,
      {
        ...(attributesOf(record) as unknown as Omit<MemberV8Definition, 'joints'>),
        joints,
      },
      'replace',
    )
  })
}

/** 用坐标做补丁（v6 `updateMember(..., 'patch')` 的 v7 对应）。 */
export function patchMemberFromCoords(
  store: StructModelStore,
  id: number,
  patch: Record<string, unknown>,
): void {
  store.transaction(`改构件 ${id}`, (tx) => {
    const next: Record<string, unknown> = { ...patch }
    const points = next['points']
    const corners = next['corners']
    const vertices = next['vertices']
    const geometry = Array.isArray(corners) ? corners : Array.isArray(vertices) ? vertices : Array.isArray(points) ? points : undefined
    delete next['points']
    delete next['corners']
    delete next['vertices']
    if (geometry !== undefined) {
      next['joints'] = tx.addJoints(geometry as readonly Point3[]).map((joint) => joint.id)
    }
    tx.updateMemberV8(id, next as MemberV8Patch, 'patch')
  })
}

/** 批量整体替换（v7 `updateMembersV8`）；定义用坐标给出。 */
export function updateMembersFromCoords(
  store: StructModelStore,
  updates: readonly { readonly id: number; readonly definition: object }[],
): void {
  store.transaction(`批量改 ${updates.length} 个构件`, (tx) => {
    const prepared: MemberV8Update[] = updates.map((update) => {
      const record = update.definition as Record<string, unknown>
      const geometry = geometryPoints(record)
      const joints =
        geometry !== undefined
          ? tx.addJoints(geometry).map((joint) => joint.id)
          : jointsOf(record)
      if (joints === undefined) throw new Error('测试夹具缺少构件几何')
      return {
        id: update.id,
        definition: {
          ...(attributesOf(record) as unknown as Omit<MemberV8Definition, 'joints'>),
          joints,
        },
      }
    })
    tx.updateMembersV8(prepared)
  })
}

/** 批量补丁（v7 `updateMemberPatchesV8`）；补丁里可带 v6 几何字段。 */
export function patchMembersFromCoords(
  store: StructModelStore,
  updates: readonly { readonly id: number; readonly patch: Record<string, unknown> }[],
  options: { readonly label?: string } = {},
): void {
  store.transaction(`批量改 ${updates.length} 个构件`, (tx) => {
    tx.updateMemberPatchesV8(
      updates.map((update) => {
        const next: Record<string, unknown> = { ...update.patch }
        const points = next['points']
        const corners = next['corners']
        const vertices = next['vertices']
        const geometry = Array.isArray(corners) ? corners : Array.isArray(vertices) ? vertices : Array.isArray(points) ? points : undefined
        delete next['points']
        delete next['corners']
        delete next['vertices']
        if (geometry !== undefined) {
          next['joints'] = tx.addJoints(geometry as readonly Point3[]).map((joint) => joint.id)
        }
        return { id: update.id, patch: next as MemberV8Patch }
      }),
      options,
    )
  })
}

/** 构件当前两端 / 控制点的坐标（按 `member.joints` 读 joint 表）。 */
export function pointsOf(store: StructModelStore, memberId: number): readonly Point3[] {
  const member = store.memberV8(memberId)
  if (member === undefined) throw new Error(`未知构件: ${memberId}`)
  return member.joints.map((jointId) => {
    const joint = store.getJoint(jointId)
    if (joint === undefined) throw new Error(`构件 ${memberId} 引用了不存在的 joint ${jointId}`)
    return joint.coords
  })
}

/** 按 id 读 v7 构件；不存在时抛（测试夹具断言用）。 */
export function memberV8Of(store: StructModelStore, id: number): DocumentMemberV8 {
  const member = store.memberV8(id)
  if (member === undefined) throw new Error(`未知构件: ${id}`)
  return member
}

/** 构件端点对应的 joint id（`{member,end}` 的 v7 解析）。 */
export function jointIdAtMemberEnd(
  store: StructModelStore,
  memberId: number,
  end: MemberEnd,
): number {
  const member = memberV8Of(store, memberId)
  const jointId = end === 'i' ? member.joints[0] : member.joints[member.joints.length - 1]
  if (jointId === undefined) throw new Error(`构件 ${memberId} 没有 ${end} 端结点`)
  return jointId
}

/**
 * v6 `Support`（`target: member-end`）→ v7 结点支座属性。
 *
 * v7 没有独立支座实体（ADR-0057）：`target` 反查成 joint，力学字段原样写进
 * `joint.support`；返回的是**结点 id**（支座不再有自己的 id）。
 *
 * v6 的 `axes` 在 v7 里上移成 `joint.csys`，只能改文档、不能走支座入口；
 * 本垫片显式拒绝而不是静默丢掉——丢掉局部轴的约束方向会从局部悄悄变成全局。
 */
export function addSupportForMemberEnd(
  store: StructModelStore,
  definition: Omit<Support, 'id'>,
): number {
  const target = definition.target
  if (target.kind !== 'member-end') {
    throw new Error('测试助手只支持 member-end 支座目标')
  }
  const { target: _target, id: _id, axes, ...mechanics } = definition as Omit<Support, 'id'> & {
    readonly id?: number
  }
  if (axes !== undefined) {
    throw new Error(
      '测试垫片不写 v6 的支座 axes：v7 里局部轴是结点的 csys（ADR-0057），' +
        '请在 v7 文档上直接写 joint.csys，或改用不带 axes 的支座。',
    )
  }
  const jointId = jointIdAtMemberEnd(store, target.member, target.end)
  store.setJointSupport(jointId, mechanics)
  return jointId
}

/** v6 `Support` 批量 → v7（一条事务 = 一步撤销）。 */
export function addSupportsForMemberEnds(
  store: StructModelStore,
  definitions: readonly Omit<Support, 'id'>[],
): readonly number[] {
  return definitions.map((definition) => addSupportForMemberEnd(store, definition))
}

/** v6 `Support` 整体替换 → v7 结点支座属性（`id` 即结点 id）。 */
export function updateSupportFromMemberEnd(
  store: StructModelStore,
  id: number,
  definition: Omit<Support, 'id'>,
): void {
  const target = definition.target
  if (target.kind !== 'member-end') {
    throw new Error('测试助手只支持 member-end 支座目标')
  }
  const { target: _target, id: _id, axes, ...mechanics } = definition as Omit<Support, 'id'> & {
    readonly id?: number
  }
  if (axes !== undefined) {
    throw new Error(
      '测试垫片不写 v6 的支座 axes：v7 里局部轴是结点的 csys（ADR-0057）。',
    )
  }
  store.setJointSupport(jointIdAtMemberEnd(store, target.member, target.end), mechanics)
}

/**
 * 测试夹具的坐标形状连接：几何用 positions，属性必须引用 linkPropertyId。
 * 当前 v10 已删除成员级六刚度，测试也不再构造这种简写输入。
 */
export type TestLinkDefinition = Omit<DocumentLink, 'id' | 'stiffness'> & {
  readonly linkPropertyId: string
}

/** 坐标形状连接 → v10 的 `kind: 'link'` 构件（属性引用）。 */
export function addLinkFromPositions(
  store: StructModelStore,
  definition: TestLinkDefinition,
): number {
  let createdId = 0
  store.transaction('新建连接', (tx) => {
    const joints = tx.addJoints(definition.positions)
    const { id: _id, positions: _positions, ...rest } = definition as TestLinkDefinition & {
      readonly id?: number
    }
    createdId = tx.addMemberV8({
      ...(rest as Record<string, unknown>),
      kind: 'link',
      joints: joints.map((joint) => joint.id),
    } as unknown as MemberV8Definition)
  })
  return createdId
}

/** 坐标形状连接批量 → v10（一条事务 = 一步撤销；任一条非法则一条都不写）。 */
export function addLinksFromPositions(
  store: StructModelStore,
  definitions: readonly TestLinkDefinition[],
): readonly number[] {
  if (!Array.isArray(definitions) || definitions.length === 0) {
    throw new Error(
      '批量新建连接必须至少给出一条连接（definitions 不能是空数组）；' +
        '没有要建的东西就不该占用一个撤销步。',
    )
  }
  let createdIds: readonly number[] = []
  store.transaction(`批量新建 ${definitions.length} 条连接`, (tx) => {
    // 先在事务里把坐标落成 joint，再由 `addMembersV8` 一次性校验 / 写入；
    // 它内部会先全量校验，所以刚度 / joint 个数的问题会一次列全，且不落盘。
    const prepared: MemberV8Definition[] = definitions.map((definition) => {
      const joints = tx.addJoints(definition.positions)
      const { id: _id, positions: _positions, ...rest } = definition as TestLinkDefinition & {
        readonly id?: number
      }
      return {
        ...(rest as Record<string, unknown>),
        kind: 'link',
        joints: joints.map((joint) => joint.id),
      } as unknown as MemberV8Definition
    })
    createdIds = tx.addMembersV8(prepared)
  })
  return createdIds
}

/** v6 连接补丁（可能带 `positions`）→ v7 构件补丁。 */
export function patchLinkFromPositions(
  store: StructModelStore,
  id: number,
  patch: Record<string, unknown>,
): void {
  store.transaction(`改连接 ${id}`, (tx) => {
    const next: Record<string, unknown> = { ...patch }
    const positions = next['positions']
    delete next['positions']
    if (Array.isArray(positions)) {
      next['joints'] = tx.addJoints(positions as readonly Point3[]).map((joint) => joint.id)
    }
    tx.updateMemberV8(id, next as MemberV8Patch, 'patch')
  })
}

/** v6 `DocumentRigidLink`（positions）→ v7（master/slave joint id）。 */
export function addRigidLinkFromPositions(
  store: StructModelStore,
  definition: Omit<DocumentRigidLink, 'id'>,
): number {
  let createdId = 0
  store.transaction('新建刚性连接', (tx) => {
    const resolve = (point: Point3): number => {
      const existing = tx.jointAt(point)
      return existing !== undefined ? existing.id : tx.addJoint(point)
    }
    const { id: _id, positions, ...rest } = definition as Omit<DocumentRigidLink, 'id'> & {
      readonly id?: number
    }
    createdId = tx.addRigidLinkV8({
      ...(rest as Omit<DocumentRigidLink, 'id'>),
      master: resolve(positions[0]),
      slave: resolve(positions[1]),
    })
  })
  return createdId
}

/** v6 刚性连接补丁（可能带 `positions`）→ v7。 */
export function patchRigidLinkFromPositions(
  store: StructModelStore,
  id: number,
  patch: Record<string, unknown>,
): void {
  const current = (store.rigidLinksV8() ?? []).find((link) => link.id === id)
  if (current === undefined) throw new Error(`未知刚性连接: ${id}`)
  store.transaction(`改刚性连接 ${id}`, (tx) => {
    let master = current.master
    let slave = current.slave
    const positions = patch['positions']
    if (Array.isArray(positions)) {
      const first = tx.jointAt(positions[0] as Point3)
      const second = tx.jointAt(positions[1] as Point3)
      master = first !== undefined ? first.id : tx.addJoint(positions[0] as Point3)
      slave = second !== undefined ? second.id : tx.addJoint(positions[1] as Point3)
    }
    const next: Record<string, unknown> = {
      master,
      slave,
      ...(current.dofs === undefined ? {} : { dofs: current.dofs }),
      ...(current.name === undefined ? {} : { name: current.name }),
    }
    for (const key of ['dofs', 'name'] as const) {
      if (!Object.hasOwn(patch, key)) continue
      if (patch[key] === undefined || patch[key] === null) delete next[key]
      else next[key] = patch[key]
    }
    tx.updateRigidLinkV8(id, next as never)
  })
}

/** v6 `Group`（nodeRefs 坐标）→ v7 `JointIds`。 */
function jointIdsOfNodeRefs(store: StructModelStore, nodeRefs: readonly Point3[]): number[] {
  return nodeRefs.map((point) => {
    const joint = store.jointAt(point)
    if (joint === undefined) {
      throw new Error(`测试夹具的编组节点 (${point.join(', ')}) 不对应任何 joint`)
    }
    return joint.id
  })
}

/** v6 `Group` 定义 → v7 `addGroupV8`。 */
export function addGroupFromNodeRefs(
  store: StructModelStore,
  definition: Omit<Group, 'id'>,
): number {
  const nodeRefs = definition.nodeRefs
  const { nodeRefs: _nodeRefs, id: _id, ...rest } = definition as Omit<Group, 'id'> & {
    readonly id?: number
  }
  const jointIds =
    nodeRefs === undefined || nodeRefs.length === 0
      ? undefined
      : jointIdsOfNodeRefs(store, nodeRefs)
  return store.addGroupV8({
    ...(rest as Omit<Group, 'id'>),
    ...(jointIds === undefined ? {} : { jointIds }),
  } as never)
}

/** v6 `Group` 整体替换 → v7；省略 nodeRefs 时保留当前 jointIds。 */
export function updateGroupFromNodeRefs(
  store: StructModelStore,
  id: number,
  definition: Omit<Group, 'id'>,
): void {
  const current = store.getGroupV8(id)
  if (current === undefined) throw new Error(`未知分组: ${id}`)
  const nodeRefs = definition.nodeRefs
  const { nodeRefs: _nodeRefs, id: _id, ...rest } = definition as Omit<Group, 'id'> & {
    readonly id?: number
  }
  const jointIds =
    nodeRefs === undefined ? current.jointIds : jointIdsOfNodeRefs(store, nodeRefs)
  store.updateGroupV8(id, {
    ...(rest as Omit<Group, 'id'>),
    ...(jointIds === undefined || jointIds.length === 0 ? {} : { jointIds }),
  } as never)
}

/**
 * v6 `assignMembersToGroup` / `removeMembersFromGroup` 的 v7 对应。
 *
 * v7 删掉了这两个 store 方法（成员关系只剩 `member.groupIds` 一个真相源），
 * 所以这里用一次事务组合 `updateMemberV8`。为保持迁移前的决策点，入口仍做
 * 与 v6 同口径的守卫：空集合、非正整数 id、悬空构件/连接都会显式失败；
 * **本来就不在组里的成员是无操作，不占撤销步**（与 v6 一致）。
 */
export function changeGroupMembersFromNodeRefs(
  store: StructModelStore,
  groupId: number,
  memberIds: readonly number[],
  present: boolean,
  extra: { readonly linkIds?: readonly number[]; readonly nodeRefs?: readonly Point3[] } = {},
): void {
  const linkIds = extra.linkIds ?? []
  const nodeRefs = extra.nodeRefs ?? []
  if (memberIds.length === 0 && linkIds.length === 0 && nodeRefs.length === 0) {
    throw new Error(
      '改编组成员必须包含至少一个构件、连接或节点（memberIds / linkIds / nodeRefs 不能全为空）；' +
        '空集合没有可执行的改动。',
    )
  }
  const malformed = [...memberIds, ...linkIds].filter(
    (id) => typeof id !== 'number' || !Number.isInteger(id) || id <= 0,
  )
  if (malformed.length > 0) {
    throw new Error(
      `改编组成员 id 含非法值：${malformed.map((id) => String(id)).join('、')}；` +
        '构件 / 连接 id 必须是文档内唯一的正整数。',
    )
  }
  // 先一次性找出全部悬空引用：与 v6 一样"错误一次列全"，而不是撞到第一条就停。
  const missing = [...memberIds, ...linkIds].filter((id) => store.memberV8(id) === undefined)
  if (missing.length > 0) {
    throw new Error(
      `未知构件/连接: ${missing.join('、')}；` +
        '请先把它们建出来，或从成员列表里去掉已删除的对象。',
    )
  }
  const jointIds = nodeRefs.length === 0 ? [] : jointIdsOfNodeRefs(store, nodeRefs)
  store.transaction(`改编组 ${groupId} 成员`, (tx) => {
    const group = tx.getGroupV8(groupId)
    if (group === undefined) throw new Error(`未知分组: ${groupId}`)
    const current = group.jointIds ?? []
    const wanted = new Set(jointIds)
    const nextJointIds = present
      ? [...new Set([...current, ...jointIds])].sort((left, right) => left - right)
      : current.filter((jointId) => !wanted.has(jointId))
    const joinsChanged =
      nextJointIds.length !== current.length ||
      nextJointIds.some((jointId, index) => jointId !== current[index])
    if (joinsChanged) {
      const { jointIds: _old, ...rest } = group as typeof group & { readonly jointIds?: readonly number[] }
      tx.updateGroupV8(groupId, {
        ...rest,
        ...(nextJointIds.length === 0 ? {} : { jointIds: nextJointIds }),
      })
    }
    for (const id of [...memberIds, ...linkIds]) {
      const member = tx.memberV8(id)
      if (member === undefined) throw new Error(`未知构件/连接: ${id}`)
      const currentGroupIds = member.groupIds ?? []
      const ids = new Set(currentGroupIds)
      if (present) ids.add(groupId)
      else ids.delete(groupId)
      const next = [...ids].sort((left, right) => left - right)
      // 集合没变就不发命令：否则"移除一个本来就不在组里的构件"会白占一个撤销步。
      const unchanged =
        next.length === currentGroupIds.length &&
        next.every((candidate) => currentGroupIds.includes(candidate))
      if (unchanged) continue
      tx.updateMemberV8(id, { groupIds: next.length === 0 ? null : next }, 'patch')
    }
  })
}

/** v6 `setGroupMembers` 的 v7 对应（只重建构件成员集合）。 */
export function setGroupMembersFromCoords(
  store: StructModelStore,
  groupId: number,
  memberIds: readonly number[],
): void {
  const wanted = new Set(memberIds)
  store.transaction(`设置编组 ${groupId} 成员`, (tx) => {
    for (const member of tx.membersV8()) {
      const has = Array.isArray(member.groupIds) && member.groupIds.includes(groupId)
      const should = wanted.has(member.id)
      if (has === should) continue
      const ids = new Set(member.groupIds ?? [])
      if (should) ids.add(groupId)
      else ids.delete(groupId)
      const next = [...ids].sort((left, right) => left - right)
      tx.updateMemberV8(member.id, { groupIds: next.length === 0 ? null : next }, 'patch')
    }
  })
}

/* ─────────────────── v8 夹具构造器（ADR-0059） ───────────────────
 *
 * 测试不再写 v6 的 `{shape, params}` / `member.materialId`：v8 的截面是
 * parts 组合、材料是独立对象、构件只有 `sectionId`。下面几个构造器把"测试里
 * 最常见的一行定义"压回一行，单位口径也集中在这里：
 *
 *  - 输入仍用工程习惯的 **Pa / kg/m³**（与 v7 测试逐字一致，便于对拍）；
 *  - 产出 v8 的 **kPa / kN/m³**，换算只发生在构造器里。
 */

import type {
  FrameSection,
  SectionRole,
  SolidSection,
  StructMaterial,
  StructMaterialKind,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

/** Pa → kPa（v8 材料 E 的单位）。 */
export function paToKPa(pascal: number): number {
  return pascal / 1000
}

/** kg/m³ → kN/m³（v8 材料 density 的单位）。 */
export function kgPerM3ToKnPerM3(kilogramPerCubicMetre: number): number {
  return (kilogramPerCubicMetre * 9.80665) / 1000
}

/** 一条材料（输入 Pa / kg/m³，产出 v8 的 kPa / kN/m³）。 */
export function materialOf(options: {
  readonly id: string
  readonly name: string
  readonly kind?: StructMaterialKind
  readonly E: number
  readonly nu?: number
  readonly density?: number
  readonly grade?: string
  readonly fy?: number
  /** 线膨胀系数（1/℃）；v8 存在 `elastic.alpha`。 */
  readonly alphaT?: number
}): StructMaterial {
  return {
    id: options.id,
    name: options.name,
    kind: options.kind ?? 'concrete',
    ...(options.grade === undefined ? {} : { grade: options.grade }),
    elastic: {
      E: paToKPa(options.E),
      ...(options.nu === undefined ? { nu: 0.2 } : { nu: options.nu }),
      density: kgPerM3ToKnPerM3(options.density ?? 2500),
      ...(options.alphaT === undefined ? {} : { alpha: options.alphaT }),
    },
    ...(options.fy === undefined
      ? {}
      : { design: { fy: paToKPa(options.fy) } }),
  }
}

/** 矩形框架截面（uniform 单 part）。 */
export function rectFrameSection(
  id: string,
  name: string,
  materialId: string,
  width: number,
  height: number,
  role: SectionRole = 'concrete',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'rect', width, height }],
  }
}

/** 圆形框架截面（uniform 单 part）。 */
export function circleFrameSection(
  id: string,
  name: string,
  materialId: string,
  diameter: number,
  role: SectionRole = 'concrete',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'circle', diameter }],
  }
}

/** 矩形面截面（单 rect part，厚度 = part 的 width = height）。 */
export function rectSurfaceSection(
  id: string,
  name: string,
  materialId: string,
  thickness: number,
  role: SectionRole = 'concrete',
): SurfaceSection {
  return {
    id,
    name,
    family: 'surface',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'rect', width: thickness, height: thickness }],
    thickness,
  }
}

/** 体块截面（只有 materialId）。 */
export function solidSection(id: string, name: string, materialId: string): SolidSection {
  return { id, name, family: 'solid', materialId }
}
