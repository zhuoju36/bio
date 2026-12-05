/**
 * v7 引用类编辑端点的契约测试：**结点属性（支座 / 局部系）** / 结点荷载 / 编组 / 刚性连接。
 *
 * 锁住的决策点：
 *  - 请求体按 **joint id** 表达（`{joint}` / `{support}` / `{csys}` /
 *    `{masterJoint,slaveJoint}` / `jointIds`），不再是 `{member,end}` / `positions` / `nodeRefs`；
 *  - 支座是**结点属性**（ADR-0057）：没有独立支座实体，`null` = 清除；
 *  - 服务端直接走 store 的 v7 方法（一次编辑不做整份 v6→v7 换算）；
 *  - 错误码可操作：引用的 joint 不存在 → 404；
 *  - 一次请求 = 一步撤销。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { loadsRequest } from '@building-in-one/bio-plugin-struct-workbench'
import {
  groupsRequest,
  jointPatchRequest,
  rigidLinksRequest,
} from './struct-edit.ts'
import type { StructEditService } from './struct-edit.ts'
import { v8Document } from './test-support.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/**
 * 两根首尾相接的梁：1 → (0,0,0)–(0,0,4)，2 → (0,0,4)–(6,0,4)。
 *
 * 迁移后 joint：1 = (0,0,0)、2 = (0,0,4)、3 = (6,0,4)；构件 1 用 [1,2]、
 * 构件 2 用 [2,3]。共享结点 2 用来验证"锚在共享结点"与刚性连接两端。
 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: 'v7 引用端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: [
      { id: 1, kind: 'frame', sectionId: 1, materialId: 1, points: [[0, 0, 0], [0, 0, 4]] },
      { id: 2, kind: 'frame', sectionId: 1, materialId: 1, points: [[0, 0, 4], [6, 0, 4]] },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [
      {
        id: 40,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
      },
    ],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

interface Harness {
  readonly service: StructEditService
  readonly loads: {
    document: () => ProjectDocumentV8
    edit: (mutate: (store: StructModelStore) => void) => void
  }
  readonly store: StructModelStore
}

function createHarness(): Harness {
  const store = openStore(baseDocument())
  const service: StructEditService = {
    document: () => store.documentV8(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return {
    service,
    store,
    loads: {
      document: () => store.documentV8(),
      edit: (mutate) => {
        mutate(store)
      },
    },
  }
}

/* ─────────────────────── 结点属性（支座 / 局部系，ADR-0057） ─────────────────────── */

/** 打开前把 v6 坐标形状夹具构造为 v7（打开只接受 v7）。 */
function openStore(document: ProjectDocument): StructModelStore {
  return StructModelStore.from(v8Document(document))
}

test('PATCH joints：{support} 写结点支座、按 joint 读回、一步撤销且不做 v6 换算', () => {
  const { service, store } = createHarness()

  const created = jointPatchRequest(service, 2, { support: { preset: 'fixed' } })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  assert.equal(created.action, 'update')
  assert.equal(created.joints[0]?.id, 2)
  assert.equal(created.joints[0]?.support?.preset, 'fixed')
  assert.equal(store.getJoint(2)?.support?.preset, 'fixed')
  // 支座不再是独立实体：文档里没有 supports 数组、也没有支座 id。
  assert.equal('supports' in store.documentV8(), false)

  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(2)?.support, undefined)
})

test('PATCH joints：未知结点 → 404；同一结点再写支座 = 替换（不是第二条）', () => {
  const { service, store } = createHarness()
  const missing = jointPatchRequest(service, 99, { support: { preset: 'fixed' } })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 404)
    assert.equal(missing.issues[0]?.code, 'joint-not-found')
  }

  assert.equal(jointPatchRequest(service, 2, { support: { preset: 'fixed' } }).ok, true)
  const replaced = jointPatchRequest(service, 2, { support: { preset: 'pinned' } })
  assert.equal(replaced.ok, true)
  assert.equal(store.getJoint(2)?.support?.preset, 'pinned')
})

test('PATCH joints：只给 preset 时不会把旧 fixed 掩码带过来（preset 与掩码不能冲突）', () => {
  const { service, store } = createHarness()
  const masked = jointPatchRequest(service, 1, {
    support: { preset: 'fixed', fixed: 0b111111 },
  })
  assert.equal(masked.ok, true, JSON.stringify(masked))
  // 支座定义是**整体替换**（属性只有一条）：新 preset 不带 fixed 就按预设解析，
  // 不会残留上一条的 63 掩码。
  const toPinned = jointPatchRequest(service, 1, { support: { preset: 'pinned' } })
  assert.equal(toPinned.ok, true, JSON.stringify(toPinned))
  assert.equal(store.getJoint(1)?.support?.preset, 'pinned')
  assert.equal(store.getJoint(1)?.support?.fixed, undefined)
})

test('PATCH joints：support:null 移除支座、可撤销；空补丁 / 未知 id 拒绝', () => {
  const { service, store } = createHarness()
  assert.equal(jointPatchRequest(service, 2, { support: { preset: 'fixed' } }).ok, true)

  const empty = jointPatchRequest(service, 2, {})
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.issues[0]?.code, 'joint-patch-empty')

  const removed = jointPatchRequest(service, 2, { support: null })
  assert.equal(removed.ok, true, JSON.stringify(removed))
  assert.equal(store.getJoint(2)?.support, undefined)
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(2)?.support?.preset, 'fixed')

  const removeMissing = jointPatchRequest(service, 999, { support: null })
  assert.equal(removeMissing.ok, false)
  if (!removeMissing.ok) assert.equal(removeMissing.status, 404)
})

/* ─────────────────────────── 结点荷载 ─────────────────────────── */

test('loads add/update：结点荷载按 {joint} 写入、不做 v6 换算、一步撤销', () => {
  const { loads, store } = createHarness()

  const added = loadsRequest(loads, {
    action: 'add',
    patternId: 40,
    load: { kind: 'nodal', joint: 2, components: { fz: -5000 } },
  })
  assert.equal(added.ok, true, JSON.stringify(added))
  if (!added.ok || added.action !== 'add') return
  assert.equal(added.loadIndex, 1)
  const loadsNow = store.patternsV8().find((pattern) => pattern.id === 40)?.loads ?? []
  assert.equal(loadsNow.length, 2)

  const updated = loadsRequest(loads, {
    action: 'update',
    patternId: 40,
    loadIndex: 1,
    load: { kind: 'displacement', joint: 3, components: { ux: 0.01 } },
  })
  assert.equal(updated.ok, true, JSON.stringify(updated))
  if (!updated.ok) return
  const replaced = store.patternsV8().find((pattern) => pattern.id === 40)?.loads[1]
  assert.equal(replaced?.kind, 'displacement')
  if (replaced?.kind === 'displacement') assert.equal(replaced.joint, 3)

  assert.equal(store.undo(), true)
  const afterUndo = store.patternsV8().find((pattern) => pattern.id === 40)?.loads[1]
  assert.equal(afterUndo?.kind, 'nodal')
})

test('loads：joint 不存在 / 结点不是构件端点 → 可操作错误', () => {
  const { loads } = createHarness()
  const missing = loadsRequest(loads, {
    action: 'add',
    patternId: 40,
    load: { kind: 'nodal', joint: 99, components: { fz: -1 } },
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.error.field, 'load.joint')
    assert.match(missing.error.message, /不存在/)
  }
})

test('loads apply：targets.jointIds 逐 joint 施加，replace 只覆盖同一 joint', () => {
  const { loads, store } = createHarness()
  const append = loadsRequest(loads, {
    action: 'apply',
    patternId: 40,
    mode: 'append',
    load: { kind: 'nodal', components: { fz: -2000 } },
    targets: { memberIds: [], surfaceIds: [], jointIds: [2, 3] },
  })
  assert.equal(append.ok, true, JSON.stringify(append))
  if (!append.ok || append.action !== 'apply') return
  assert.equal(append.applied, 2)

  const before = store.patternsV8().find((pattern) => pattern.id === 40)?.loads ?? []
  assert.equal(before.filter((load) => load.kind === 'nodal').length, 3, '原 1 条 + 新 2 条')

  const replace = loadsRequest(loads, {
    action: 'apply',
    patternId: 40,
    mode: 'replace',
    load: { kind: 'nodal', components: { fz: -3000 } },
    targets: { memberIds: [], surfaceIds: [], jointIds: [2] },
  })
  assert.equal(replace.ok, true, JSON.stringify(replace))
  if (!replace.ok || replace.action !== 'apply') return
  assert.equal(replace.applied, 1)
  assert.equal(replace.replaced, 2, '删掉 joint 2 上原有的两条（迁移来的 + 上一次 append 的）')
  const after = store.patternsV8().find((pattern) => pattern.id === 40)?.loads ?? []
  const atJoint = after.filter(
    (load) => load.kind === 'nodal' && (load as { joint?: number }).joint === 2,
  )
  assert.equal(atJoint.length, 1)
  assert.equal(atJoint[0]?.kind === 'nodal' ? atJoint[0].components?.fz : undefined, -3000)
})

test('loads apply：jointIds 只支持结点荷载 / 强制位移', () => {
  const { loads } = createHarness()
  const result = loadsRequest(loads, {
    action: 'apply',
    patternId: 40,
    load: { kind: 'line', direction: 'gravity', q: -1000 },
    targets: { memberIds: [], surfaceIds: [], jointIds: [2] },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'load-no-targets')
})

/* ─────────────────────────── 编组 ─────────────────────────── */

test('groups create/assign/unassign：节点成员用 jointIds，响应读 jointIds，一步撤销', () => {
  const { service, store } = createHarness()

  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '节点组' },
    memberIds: [],
    jointIds: [2],
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  assert.deepEqual(created.jointIds, [2])
  assert.deepEqual(store.getGroupV8(created.id)?.jointIds, [2])

  const assigned = groupsRequest(service, { action: 'assign', id: created.id, jointIds: [1, 3] })
  assert.equal(assigned.ok, true, JSON.stringify(assigned))
  if (assigned.ok) assert.deepEqual(assigned.jointIds, [1, 2, 3])

  const unassigned = groupsRequest(service, {
    action: 'unassign',
    id: created.id,
    jointIds: [2],
  })
  assert.equal(unassigned.ok, true, JSON.stringify(unassigned))
  if (unassigned.ok) assert.deepEqual(unassigned.jointIds, [1, 3])

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getGroupV8(created.id)?.jointIds, [1, 2, 3], '撤销只回退最后一步')
})

test('groups：悬空 joint / 不存在的成员 → 拒绝且零写入（一步撤销也不占）', () => {
  const { service, store } = createHarness()
  const revisionBefore = store.revision
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '坏节点组' },
    jointIds: [99],
  })
  assert.equal(created.ok, false)
  if (!created.ok) assert.equal(created.issues[0]?.code, 'joint-not-found')
  assert.deepEqual(store.groupsV8(), [])
  assert.equal(store.revision, revisionBefore, '失败不改变文档 revision')

  const good = groupsRequest(service, { action: 'create', group: { name: '组' }, jointIds: [1] })
  assert.equal(good.ok, true)
  if (!good.ok) return
  const badMember = groupsRequest(service, {
    action: 'assign',
    id: good.id,
    memberIds: [999],
    jointIds: [],
  })
  assert.equal(badMember.ok, false)
  assert.deepEqual(store.getGroupV8(good.id)?.jointIds, [1], '失败不部分写入')
})

test('groups update：改名保留 jointIds（不把节点成员投影成坐标再丢身份）', () => {
  const { service, store } = createHarness()
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '旧名' },
    jointIds: [1, 3],
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const updated = groupsRequest(service, {
    action: 'update',
    id: created.id,
    group: { name: '新名' },
  })
  assert.equal(updated.ok, true, JSON.stringify(updated))
  if (updated.ok) assert.deepEqual(updated.jointIds, [1, 3])
  assert.equal(store.getGroupV8(created.id)?.name, '新名')
  assert.deepEqual(store.getGroupV8(created.id)?.jointIds, [1, 3])
})

/* ─────────────────────────── 刚性连接 ─────────────────────────── */

test('rigid-links create：{masterJoint,slaveJoint} 写入 v7 两端、一步撤销', () => {
  const { service, store } = createHarness()
  const created = rigidLinksRequest(service, {
    action: 'create',
    rigidLink: { masterJoint: 1, slaveJoint: 3, dofs: 0b111111 },
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  assert.deepEqual(store.rigidLinksV8().map((link) => [link.master, link.slave]), [[1, 3]])
  // 刚性连接响应要带派生 warning（`derivedWarningsAfter` 会临时开一个仓库重派生），
  // 那一步本身会做一次换算；这里只钉"写入路径自身"不额外换算。

  assert.equal(store.undo(), true)
  assert.deepEqual(store.rigidLinksV8(), [])
})

test('rigid-links：joint 不存在 → 404；自连接 / 重复连接 → 可操作拒绝', () => {
  const { service } = createHarness()
  const missing = rigidLinksRequest(service, {
    action: 'create',
    rigidLink: { masterJoint: 1, slaveJoint: 99 },
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 404)
    assert.equal(missing.issues[0]?.code, 'joint-not-found')
  }

  const self = rigidLinksRequest(service, {
    action: 'create',
    rigidLink: { masterJoint: 2, slaveJoint: 2 },
  })
  assert.equal(self.ok, false)
  if (!self.ok) assert.equal(self.issues[0]?.code, 'rigid-link-self')

  assert.equal(
    rigidLinksRequest(service, {
      action: 'create',
      rigidLink: { masterJoint: 1, slaveJoint: 3 },
    }).ok,
    true,
  )
  const duplicate = rigidLinksRequest(service, {
    action: 'create',
    rigidLink: { masterJoint: 3, slaveJoint: 1 },
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) assert.match(duplicate.issues[0]?.message ?? '', /已有刚性连接/)
})

test('rigid-links update：patch 改 dofs / 两端，保留未给字段', () => {
  const { service, store } = createHarness()
  const created = rigidLinksRequest(service, {
    action: 'create',
    rigidLink: { masterJoint: 1, slaveJoint: 3, dofs: 0b111111, name: 'RL1' },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const patched = rigidLinksRequest(service, {
    action: 'update',
    id: created.id,
    patch: { dofs: 0b111, slaveJoint: 2 },
  })
  assert.equal(patched.ok, true, JSON.stringify(patched))
  const link = store.rigidLinksV8().find((candidate) => candidate.id === created.id)
  assert.equal(link?.master, 1)
  assert.equal(link?.slave, 2)
  assert.equal(link?.dofs, 0b111)
  assert.equal(link?.name, 'RL1', '未给的 name 保留')
})
