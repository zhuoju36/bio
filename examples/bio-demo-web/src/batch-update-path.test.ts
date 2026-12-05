/**
 * 「批量修改 / 批量指定 / 按组赋值」三条路径改走 `updateMemberPatches` 后的契约测试。
 *
 * 这三条端点原来在 `store.transaction` 里逐根 `updateMember(..., 'patch')`：每根都会
 * 对整份文档重新派生一次，十万级模型下"批量"比单根还慢。现在它们只调一次批量原语。
 *
 * 这里锁的是**用户能看见的承诺**（与实现是否批量无关，但对拍批量路径）：
 *  - 成功：整批写入，一次撤销全部回退，只占一个撤销步；
 *  - 失败：批内任一非法 → 整批拒绝、零写入、零撤销步；
 *  - 缺 id（构件已删除 / 从未存在）→ `member-not-found`，不是静默跳过；
 *  - 补丁没给的字段（`beta` / `offsets`）不被整条替换抹掉。
 *
 * 服务面替身用真 `StructModelStore`：撤销语义就是生产用的那份。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  groupBatchAssignRequest,
  membersBatchPatchRequest,
  membersBatchUpdateRequest,
} from './struct-edit.ts'
import { projectV6 } from './test-support.ts'
import type { DocumentV8CoordinateSource } from '@building-in-one/bio-struct-analysis'
import { materialOf, rectFrameSection } from './struct-v8.ts'
import type {
  GroupBatchAssignResult,
  StructEditResult,
  StructEditService,
} from './struct-edit.ts'

const SECTION = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)
const SECTION_2 = rectFrameSection('sec-2', '400×800', 'mat-1', 0.4, 0.8)
const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })

/** 三根框架同属一个显式编组（组 1）；两根带 beta/offsets 以验证补丁不抹字段。 */
function baseDocument(): DocumentV8CoordinateSource {
  return {
    guid: newGuid(),
    name: '批量路径',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        beta: 0.3,
        offsets: { i: [0.1, 0, 0] },
        points: [
          [0, 0, 0],
          [0, 3, 0],
        ],
        groupIds: [1],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [4, 0, 0],
          [4, 3, 0],
        ],
        groupIds: [1],
      },
      {
        id: 3,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [8, 0, 0],
          [8, 3, 0],
        ],
        groupIds: [1],
      },
    ],
    frameSections: [SECTION, SECTION_2],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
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

function expectFailure(result: StructEditResult, code: string): void {
  assert.equal(result.ok, false, `应当被拒绝（${code}），实际成功`)
  if (result.ok) return
  assert.ok(
    result.issues.some((candidate) => candidate.code === code),
    `错误码应包含 ${code}，实际：${result.issues.map((candidate) => candidate.code).join(', ')}`,
  )
}

function memberOf(document: ProjectDocument | ProjectDocumentV8, id: number) {
  return document.members.find((member) => member.id === id)
}

/* ─────────────────── 批量修改：同一补丁应用到 N 根 ─────────────────── */


/** 打开前把 v6 坐标形状夹具构造为 v7（打开只接受 v7）。 */
function openStore(document: DocumentV8CoordinateSource): StructModelStore {
  return StructModelStore.from(documentV8FromCoordinates(document).document)
}

test('membersBatchUpdateRequest：两根一次写入、一步撤销，未给字段保持原值', () => {
  const { service, store } = createHarness()
  const sizeBefore = store.commands.size

  const result = membersBatchUpdateRequest(service, {
    ids: [1, 2],
    member: { sectionId: SECTION_2.id },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.ids, [1, 2])
  assert.equal(store.memberV8(1)?.sectionId, SECTION_2.id)
  assert.equal(store.memberV8(2)?.sectionId, SECTION_2.id)
  // 补丁没给的字段必须保留：逐位相等（不是"差不多"）。
  assert.equal(store.memberV8(1)?.beta, 0.3)
  assert.deepEqual(store.memberV8(1)?.offsets, { i: [0.1, 0, 0] })
  assert.equal(store.memberV8(3)?.sectionId, SECTION.id, '未列出的构件不动')
  assert.equal(store.commands.size, sizeBefore + 1, '整批只占一个撤销步')

  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(1)?.sectionId, SECTION.id)
  assert.equal(store.memberV8(2)?.sectionId, SECTION.id)
  assert.equal(store.commands.size, sizeBefore)
})

test('membersBatchUpdateRequest：缺 id → member-not-found，零写入零撤销步', () => {
  const { service, store } = createHarness()
  const before = structuredClone(projectV6(store))
  const sizeBefore = store.commands.size

  expectFailure(
    membersBatchUpdateRequest(service, {
      ids: [1, 99],
      member: { sectionId: SECTION_2.id },
    }),
    'member-not-found',
  )

  assert.deepEqual(projectV6(store), before, '缺 id 不得写任何构件（包括合法的那根）')
  assert.equal(store.commands.size, sizeBefore, '失败不占撤销步')
})

/* ─────────────────── 批量指定：每根不同补丁 ─────────────────── */

test('membersBatchPatchRequest：每根补丁不同、一次写入、一步撤销', () => {
  const { service, store } = createHarness()
  const sizeBefore = store.commands.size

  const result = membersBatchPatchRequest(service, {
    updates: [
      { id: 1, member: { sectionId: SECTION_2.id } },
      { id: 2, member: { beta: 0.2, name: '梁-2' } },
    ],
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.ids, [1, 2])
  assert.equal(store.memberV8(1)?.sectionId, SECTION_2.id)
  assert.equal(store.memberV8(1)?.beta, 0.3, '未给的 beta 保持原值')
  assert.equal(store.memberV8(2)?.beta, 0.2)
  assert.equal(store.memberV8(2)?.name, '梁-2')
  assert.equal(store.commands.size, sizeBefore + 1, '整批只占一个撤销步')

  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(1)?.sectionId, SECTION.id)
  assert.equal(store.memberV8(2)?.beta, undefined)
  assert.equal(store.memberV8(2)?.name, undefined)
})

test('membersBatchPatchRequest：任一根非法 → 整批拒绝、零写入；缺 id 明确报错', () => {
  const { service, store } = createHarness()
  const before = structuredClone(projectV6(store))
  const sizeBefore = store.commands.size

  // 第 2 条引用不存在的截面：不能出现"第 1 条改了、第 2 条报错"。
  expectFailure(
    membersBatchPatchRequest(service, {
      updates: [
        { id: 1, member: { sectionId: SECTION_2.id } },
        { id: 2, member: { sectionId: 'sec-999' } },
      ],
    }),
    'member-section-missing',
  )
  assert.deepEqual(projectV6(store), before, '失败不得写一半')
  assert.equal(store.commands.size, sizeBefore)

  expectFailure(
    membersBatchPatchRequest(service, {
      updates: [
        { id: 1, member: { sectionId: SECTION_2.id } },
        { id: 99, member: { sectionId: SECTION_2.id } },
      ],
    }),
    'member-not-found',
  )
  assert.deepEqual(projectV6(store), before)
  assert.equal(store.commands.size, sizeBefore)
})

/* ─────────────────── 按组赋值 ─────────────────── */

test('按组赋值：编组内 3 根一次写入、一步撤销（批量原语路径）', () => {
  const { service, store } = createHarness()
  const sizeBefore = store.commands.size

  const result: GroupBatchAssignResult = groupBatchAssignRequest(service, {
    groupId: 1,
    field: 'sectionId',
    value: SECTION_2.id,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.updated, 3)
  assert.equal(result.skipped.length, 0)
  assert.ok(result.document !== undefined, '成功响应带最新文档')
  for (const id of [1, 2, 3]) assert.equal(memberOf(result.document, id)?.sectionId, SECTION_2.id)
  assert.equal(store.commands.size, sizeBefore + 1, '整批只占一个撤销步')

  assert.equal(store.undo(), true)
  for (const id of [1, 2, 3]) assert.equal(store.memberV8(id)?.sectionId, SECTION.id)
})
