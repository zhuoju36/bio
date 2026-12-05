/**
 * 「按组赋值」（P7.3）与编组显示颜色的**端点契约测试**。
 *
 * 锁的是决策点：
 *  - 一条 `store.transaction` = 一步撤销：撤销一次整批回到赋值之前；
 *  - 适用构件种类过滤（面行为只作用面 / 端部释放只作用框架 / 截面按校验口径
 *    判断能否赋给框架或面），被跳过的构件逐根如实报告；
 *  - 目标值 / 组不存在 / resolved 组 / 空组 / 无适用构件都显式失败且不写文档；
 *  - 颜色只接受 `#rrggbb`，resolved 组的 attributes 不由本端点按颜色口径校验。
 *
 * 服务面替身用真 `StructModelStore`（撤销语义就是生产用的那份）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { DocumentV8CoordinateSource, Point3, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  groupBatchAssignLockedError,
  groupBatchAssignRequest,
  groupsRequest,
} from './struct-edit.ts'
import type { GroupBatchAssignResult, StructEditService } from './struct-edit.ts'
import { materialOf, rectFrameSection, surfaceSectionOf } from './struct-v8.ts'

const FRAME_SECTION = rectFrameSection('sec-1', 'KL-1 300×600', 'mat-1', 0.3, 0.6)
const FRAME_SECTION_2 = rectFrameSection('sec-3', 'KL-2 400×800', 'mat-2', 0.4, 0.8, 'steel')
const SURFACE_SECTION = surfaceSectionOf('sec-2', '楼板 150', 'mat-1', 0.15)
const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })
const Q345 = materialOf({ id: 'mat-2', name: 'Q345', kind: 'steel', E: 2.06e11 })

const CORNERS: [Point3, Point3, Point3, Point3] = [
  [0, 0, 3],
  [4, 0, 3],
  [4, 3, 3],
  [0, 3, 3],
]

/**
 * 两根框架（组 1）+ 一块面（组 1）的合法文档。
 *
 * 三种构件同时在组里，才能验证"只对适用构件种类赋值"：截面 → 只该改两根框架；
 * 材料 → 三根都改；端部释放 → 只改两根框架；面行为 → 只改那块面。
 */
function baseDocument(): DocumentV8CoordinateSource {
  return {
    guid: newGuid(),
    name: '按组赋值',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 4,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
        groupIds: [1],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [4, 0, 0],
          [4, 4, 0],
        ],
        groupIds: [1],
      },
      {
        id: 3,
        kind: 'surface',
        sectionId: 'sec-2',
        points: [CORNERS[0], CORNERS[2]],
        corners: CORNERS,
        groupIds: [1],
      },
    ],
    frameSections: [FRAME_SECTION, FRAME_SECTION_2],
    surfaceSections: [SURFACE_SECTION],
    solidSections: [],
    cableSections: [],
    materials: [C30, Q345],
    groups: [{ id: 1, kind: 'group', name: '首段组', membership: 'explicit', attributes: {} }],
    supports: [],
    patterns: [],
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
  readonly store: StructModelStore
}

function createHarness(document: DocumentV8CoordinateSource = baseDocument()): Harness {
  const store = openStore(document)
  return {
    store,
    service: {
      document: () => store.documentV8(),
      edit: (mutate) => {
        mutate(store)
      },
    },
  }
}

function expectFailure(result: GroupBatchAssignResult, code: string): void {
  assert.equal(result.ok, false, `应当被拒绝（${code}），实际成功`)
  if (result.ok) return
  assert.ok(
    result.issues.some((candidate) => candidate.code === code),
    `错误码应包含 ${code}，实际：${result.issues.map((candidate) => candidate.code).join(', ')}`,
  )
}

function memberOf(document: ProjectDocumentV8, id: number) {
  return document.members.find((member) => member.id === id)
}

/* ───────────────────── 1. 截面：只改框架，跳过面 ───────────────────── */


/** 夹具是 v8 坐标形状；打开前落成 joints。 */
function openStore(document: DocumentV8CoordinateSource): StructModelStore {
  return StructModelStore.from(documentV8FromCoordinates(document).document)
}

test('按组赋值-截面：两根框架改为新截面，面构件如实跳过', () => {
  const { service } = createHarness()
  const result = groupBatchAssignRequest(service, {
    groupId: 1,
    field: 'sectionId',
    value: 'sec-3',
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(result.updated, 2, '截面只作用框架：两根')
  assert.equal(result.skipped.length, 1, '面构件必须如实跳过')
  assert.equal(result.skipped[0]?.id, 3)
  assert.equal(result.skipped[0]?.kind, 'surface')
  assert.match(result.skipped[0]?.reason ?? '', /没有.*thickness|面构件/, '跳过原因可操作')
  assert.ok(result.document !== undefined, '成功响应带最新文档')
  assert.equal(memberOf(result.document, 1)?.sectionId, 'sec-3')
  assert.equal(memberOf(result.document, 2)?.sectionId, 'sec-3')
  assert.equal(memberOf(result.document, 3)?.sectionId, 'sec-2', '面构件的截面不变')
  assert.ok(
    (result.notes ?? []).some((note) => note.includes('2 个构件') && note.includes('跳过 1 个')),
    JSON.stringify(result.notes),
  )
})

test('按组赋值：v8 已删除构件级 materialId → 字段被显式拒绝；截面赋值仍可整批撤销', () => {
  const { service, store } = createHarness()
  // v8 的材料由截面 parts 承载，构件只引用 sectionId；按构件批量改材料不再是合法字段。
  expectFailure(
    groupBatchAssignRequest(service, { groupId: 1, field: 'materialId', value: 'mat-2' }),
    'batch-field-invalid',
  )
  assert.equal(store.undo(), false, '被拒绝的字段不占撤销步')

  const result = groupBatchAssignRequest(service, {
    groupId: 1,
    field: 'sectionId',
    value: 'sec-3',
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(result.updated, 2, '截面只改两根框架')
  assert.equal(result.skipped.length, 1, '面构件跳过')
  // 一条事务 = 一步撤销：撤销一次全部回到 sec-1。
  assert.equal(store.undo(), true)
  const after = store.documentV8()
  for (const id of [1, 2]) assert.equal(memberOf(after, id)?.sectionId, 'sec-1')
  assert.equal(memberOf(after, 3)?.sectionId, 'sec-2', '面构件始终未被改')
  assert.equal(store.undo(), false, '整批只占一步撤销')
})

test('按组赋值-端部释放：只作用框架，面构件跳过且原因说明没有端部', () => {
  const { service } = createHarness()
  const result = groupBatchAssignRequest(service, {
    groupId: 1,
    field: 'releases',
    value: { i: ['ry', 'rz'] },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(result.updated, 2)
  assert.equal(result.skipped.length, 1)
  assert.match(result.skipped[0]?.reason ?? '', /端部/)
  assert.ok(result.document !== undefined, '成功响应必须带最新文档')
  assert.deepEqual(memberOf(result.document, 1)?.releases, { i: ['ry', 'rz'] })
  assert.equal(memberOf(result.document, 3)?.releases, undefined)
})

test('按组赋值-面行为：只作用面，框架跳过且原因说明不是面', () => {
  const { service } = createHarness()
  const result = groupBatchAssignRequest(service, {
    groupId: 1,
    field: 'surface',
    value: { behavior: 'membrane' },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(result.updated, 1, '面行为只作用那块面')
  assert.equal(result.skipped.length, 2)
  assert.ok(result.skipped.every((entry) => entry.kind === 'frame'))
  assert.match(result.skipped[0]?.reason ?? '', /不是面构件/)
  assert.ok(result.document !== undefined, '成功响应必须带最新文档')
  assert.equal(memberOf(result.document, 3)?.surface?.behavior, 'membrane')
})

/* ───────────────────── 2. 失败路径：不写文档、不占撤销步 ───────────────────── */

test('按组赋值：resolved 组被拒（成员由派生规则算，不是用户选择集）', () => {
  const document = baseDocument()
  const resolved: DocumentV8CoordinateSource = {
    ...document,
    groups: [
      ...(document.groups ?? []),
      { id: 2, kind: 'floor', name: '层 1', membership: 'resolved', attributes: {} },
    ],
    members: document.members,
  }
  const { service, store } = createHarness(resolved)
  expectFailure(
    groupBatchAssignRequest(service, { groupId: 2, field: 'sectionId', value: 'sec-3' }),
    'group-not-explicit',
  )
  assert.equal(store.documentV8().members[0]?.sectionId, 'sec-1', '被拒时文档不动')
})

test('按组赋值：空组 / 组不存在 / 坏字段 / 缺 value 都显式失败', () => {
  const { service } = createHarness()
  expectFailure(
    groupBatchAssignRequest(service, { groupId: 1, field: 'sectionId' }),
    'batch-value-missing',
  )
  expectFailure(
    groupBatchAssignRequest(service, { groupId: 1, field: 'loads', value: 1 }),
    'batch-field-invalid',
  )
  expectFailure(
    groupBatchAssignRequest(service, { groupId: 999, field: 'sectionId', value: 'sec-3' }),
    'group-not-found',
  )
  const emptyDocument: DocumentV8CoordinateSource = {
    ...baseDocument(),
    members: baseDocument().members.map((member) => {
      const { groupIds: _groupIds, ...rest } = member
      void _groupIds
      return rest
    }),
  }
  const empty = createHarness(emptyDocument)
  expectFailure(
    groupBatchAssignRequest(empty.service, { groupId: 1, field: 'sectionId', value: 'sec-3' }),
    'group-empty',
  )
})

test('按组赋值：目标截面不存在 → 整批拒绝，不写、不占撤销步', () => {
  const { service, store } = createHarness()
  expectFailure(
    groupBatchAssignRequest(service, { groupId: 1, field: 'sectionId', value: 'sec-999' }),
    'batch-value-invalid',
  )
  // document-invalid 检查在前；这里文档自洽，失败的赋值不能留下撤销点。
  assert.equal(store.undo(), false)
})

test('按组赋值：非法端部释放值 → 报 member-release-invalid（文案给出可用值）', () => {
  const { service } = createHarness()
  const result = groupBatchAssignRequest(service, {
    groupId: 1,
    field: 'releases',
    value: { i: ['bogus'] },
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(
    result.issues.some(
      (entry) =>
        entry.code.startsWith('member-release') && entry.message.includes('可用值'),
    ),
    JSON.stringify(result.issues),
  )
})

test('按组赋值：组里没有适用构件 → group-no-applicable-members（不产生空事务）', () => {
  const document = baseDocument()
  const surfaceOnly: DocumentV8CoordinateSource = {
    ...document,
    members: document.members.filter((member) => member.id === 3),
    groups: [{ id: 1, kind: 'group', name: '板组', membership: 'explicit', attributes: {} }],
  }
  const { service, store } = createHarness(surfaceOnly)
  expectFailure(
    groupBatchAssignRequest(service, { groupId: 1, field: 'releases', value: { i: ['ry'] } }),
    'group-no-applicable-members',
  )
  assert.equal(store.undo(), false, '没有写入就没有撤销步')
})

test('按组赋值：文档不自洽时拒绝（不叠加在不自洽的模型上）', () => {
  const store = openStore(baseDocument())
  // 重复构件 id 是内容层 error（v7 校验器一定报）。
  const broken = {
    ...store.documentV8(),
    members: [...store.documentV8().members, { ...store.documentV8().members[0]!, id: 1 }],
  }
  // 坏文档 store 本身打不开（`StructModelStore.from` 会拒绝），所以这里直接用
  // 一个"读得到坏文档、写入口被调用就抛错"的替身：验证端点在写入前就拦下。
  let wrote = false
  const service: StructEditService = {
    document: () => broken,
    edit: () => {
      wrote = true
      throw new Error('端点不应在坏文档上调用 edit')
    },
  }
  expectFailure(
    groupBatchAssignRequest(service, { groupId: 1, field: 'sectionId', value: 'sec-3' }),
    'document-invalid',
  )
  assert.equal(wrote, false, '文档不自洽时不能触碰写入口')
})

test('按组赋值：锁定错误对象给出解锁路径（HTTP 层用 422）', () => {
  const error = groupBatchAssignLockedError()
  assert.equal(error.code, 'model-locked')
  assert.equal(error.field, 'document')
  assert.match(error.message, /解锁/)
  assert.match(error.message, /按组|批量赋值/)
})

/* ───────────────────── 3. 编组显示颜色（attributes.color） ───────────────────── */

test('编组颜色：create 接受 #rrggbb 并原样写入 attributes', () => {
  const { service } = createHarness()
  const result = groupsRequest(service, {
    action: 'create',
    group: { name: '首段组', attributes: { color: '#4CC2FF', note: '首段' } },
    memberIds: [1, 2],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  const group = result.document?.groups.find((candidate) => candidate.id === result.id)
  assert.deepEqual(group?.attributes, { color: '#4CC2FF', note: '首段' })
})

test('编组颜色：非法值 400 + group-color-invalid（文案给出 #rrggbb）', () => {
  const { service } = createHarness()
  for (const bad of ['red', '#abc', '#4cc2ff00', '4cc2ff', 12]) {
    const result = groupsRequest(service, {
      action: 'create',
      group: { name: '坏颜色', attributes: { color: bad } },
    })
    assert.equal(result.ok, false, `${JSON.stringify(bad)} 应被拒绝`)
    if (result.ok) continue
    assert.ok(
      result.issues.some(
        (entry) => entry.code === 'group-color-invalid' && entry.message.includes('#rrggbb'),
      ),
      `${JSON.stringify(bad)}：${JSON.stringify(result.issues)}`,
    )
  }
})

test('编组颜色：update 用部分补丁改颜色，成员关系不动', () => {
  const { service } = createHarness()
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '首段组' },
    memberIds: [1, 2],
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const updated = groupsRequest(service, {
    action: 'update',
    id: created.id,
    group: { attributes: { color: '#ff8800' } },
  })
  assert.equal(updated.ok, true, JSON.stringify(updated))
  if (!updated.ok) return
  const group = updated.document?.groups.find((candidate) => candidate.id === created.id)
  assert.deepEqual(group?.attributes, { color: '#ff8800' })
  assert.equal(updated.memberCount, 2, '改颜色不动成员')
})

test('编组颜色：resolved 组的 attributes 不由颜色口径校验（归特化 schema）', () => {
  const document = baseDocument()
  const withResolved: DocumentV8CoordinateSource = {
    ...document,
    groups: [
      ...(document.groups ?? []),
      { id: 2, kind: 'floor', name: '层 1', membership: 'resolved', attributes: {} },
    ],
  }
  const { service } = createHarness(withResolved)
  const result = groupsRequest(service, {
    action: 'update',
    id: 2,
    group: { attributes: { color: 'red' } },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(
    result.issues.some((entry) => entry.code === 'group-color-invalid'),
    false,
  )
})

/* ───────────────── P7.4：连接 / 节点只计入 skipped ───────────────── */

test('按组赋值：组里的连接与节点引用逐项计入 skipped，只改构件', () => {
  const document = baseDocument()
  const withLink: DocumentV8CoordinateSource = {
    ...document,
    nextId: 10,
    groups: [
      {
        ...((document.groups ?? [])[0] as NonNullable<DocumentV8CoordinateSource['groups']>[number]),
        nodeRefs: [
          [0, 0, 0],
          [0, 0, 3],
        ],
      },
    ],
    links: [
      {
        id: 9,
        positions: [
          [0, 0, 0],
          [0, 0, 3],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
        groupIds: [1],
      },
    ],
  }
  const { service } = createHarness(withLink)
  const result = groupBatchAssignRequest(service, {
    groupId: 1,
    field: 'releases',
    value: { i: ['ry'] },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(result.updated, 2, '只有两根框架被赋值')
  const linkSkipped = result.skipped.filter((entry) => entry.target === 'link')
  const nodeSkipped = result.skipped.filter((entry) => entry.target === 'node')
  assert.equal(linkSkipped.length, 1, '连接逐条如实报告')
  assert.equal(linkSkipped[0]?.id, 9)
  assert.match(linkSkipped[0]?.reason ?? '', /连接不是构件/)
  assert.equal(nodeSkipped.length, 2, '节点逐项如实报告')
  assert.deepEqual(
    nodeSkipped.map((entry) => entry.point),
    [
      [0, 0, 0],
      [0, 0, 3],
    ],
  )
  assert.match(nodeSkipped[0]?.reason ?? '', /节点按 joint id 引用/)
  assert.match((result.notes ?? []).join(' '), /跳过 4 个不适用成员对象/)
  const latest = result.document
  if (latest === undefined) {
    assert.fail('成功响应必须带最新文档')
  }
  assert.deepEqual(memberOf(latest, 1)?.releases, { i: ['ry'] })
})
