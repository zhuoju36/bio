/**
 * 构件级细分段数 `segments` 的 HTTP 编辑端点（`POST /api/struct/members`）。
 *
 * 锁的决策点：
 *  - 合法值走既有 `edit()` 命令（一次 undo 回到改前）；
 *  - `segments: 1` 与省略等价（store 写入规范化删除该键）；
 *  - 非法值 / 非 frame / 与变截面冲突在**写入前**拒绝（文档不变）；
 *  - 双向板虚面导荷冲突需要读工况 + 虚面几何，由编辑后的全量校验带回响应，
 *    不在这里抢着判（与 `validateProjectDocument` 同一份实现）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  documentV7FromV6Shape,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMember,
  ProjectDocument,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { membersRequest } from './struct-edit.ts'
import type { StructEditService } from './struct-edit.ts'
import { memberBodyWithJoints } from './test-support.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

function baseDocument(memberOverrides: Partial<DocumentMember> = {}): ProjectDocumentV7 {
  return documentV7FromV6Shape(baseDocumentV6(memberOverrides)).document
}

function baseDocumentV6(memberOverrides: Partial<DocumentMember> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '细分段数端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [8, 0, 0],
        ],
        ...memberOverrides,
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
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

/** v7 夹具：v6 坐标写法进服务前由构造核心落成 joints。 */
function v7(document: ProjectDocument): ProjectDocumentV7 {
  return documentV7FromV6Shape(document).document
}

interface Harness {
  readonly service: StructEditService
  readonly store: StructModelStore
}

function createHarness(document: ProjectDocumentV7 = baseDocument()): Harness {
  const store = StructModelStore.from(document)
  const service: StructEditService = {
    document: () => store.documentV7(),
    documentV7: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

test('segments=4：写入文档、一次 undo 回到 1（键消失）', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { segments: 4 },
  })
  assert.equal(result.ok, true)
  assert.equal(store.memberV7(1)?.segments, 4)
  store.undo()
  assert.equal(Object.hasOwn(store.memberV7(1) ?? {}, 'segments'), false)
})

test('segments=1：与省略等价，写入时规范化删除该键', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { segments: 1 },
  })
  assert.equal(result.ok, true)
  assert.equal(Object.hasOwn(store.memberV7(1) ?? {}, 'segments'), false)
})

test('segments=null：显式清空（删除字段）', () => {
  const { service, store } = createHarness(baseDocument({ segments: 4 }))
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { segments: null },
  })
  assert.equal(result.ok, true)
  assert.equal(Object.hasOwn(store.memberV7(1) ?? {}, 'segments'), false)
})

test('segments 非法（0 / 65 / 2.5 / 文本）→ 写入前拒绝，文档不变', () => {
  for (const segments of [0, 65, 2.5, '4']) {
    const { service, store } = createHarness()
    const result = membersRequest(service, {
      action: 'update',
      id: 1,
      member: { segments },
    })
    assert.equal(result.ok, false, `segments=${JSON.stringify(segments)} 应被拒绝`)
    if (!result.ok) {
      assert.ok(
        result.issues.some((candidate) => candidate.code === 'member-segments-invalid'),
        `应报 member-segments-invalid，实际：${result.issues.map((candidate) => candidate.code).join(', ')}`,
      )
    }
    assert.equal(Object.hasOwn(store.memberV7(1) ?? {}, 'segments'), false, '失败不改文档')
  }
})

test('非 frame 带 segments → member-segments-not-applicable（写入前拒绝）', () => {
  const base = baseDocumentV6()
  const document: ProjectDocument = {
    ...base,
    frameSections: [...base.frameSections],
    surfaceSections: [{ id: 2, name: '板 t=200', params: { thickness: 0.2 } }],
    members: [
      ...base.members,
      {
        id: 2,
        kind: 'surface',
        points: [
          [0, 0, 0],
          [4, 3, 0],
        ],
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [4, 3, 0],
          [0, 3, 0],
        ],
        sectionId: 2,
        materialId: 1,
      },
    ],
  }
  const { service, store } = createHarness(v7(document))
  const result = membersRequest(service, {
    action: 'update',
    id: 2,
    member: { segments: 2 },
  })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.ok(
      result.issues.some((candidate) => candidate.code === 'member-segments-not-applicable'),
    )
  }
  assert.equal(Object.hasOwn(store.memberV7(2) ?? {}, 'segments'), false)
})

test('变截面 + segments>1 → member-segments-taper-conflict（写入前拒绝）', () => {
  const { service, store } = createHarness(
    baseDocument({
        taper: {
        kind: 'linear',
        stations: [
          { at: 0, sectionId: 1 },
          { at: 1, sectionId: 1 },
        ],
      },
    }),
  )
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { segments: 2 },
  })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.ok(
      result.issues.some((candidate) => candidate.code === 'member-segments-taper-conflict'),
    )
  }
  assert.equal(Object.hasOwn(store.memberV7(1) ?? {}, 'segments'), false)
})

test('create 也接受 segments；写入后派生为多段', () => {
  const { service, store } = createHarness()
  // v7：先建结点，再按 joint id 新建构件。
  const result = membersRequest(service, {
    action: 'create',
    member: memberBodyWithJoints(store, {
      kind: 'frame',
      points: [
        [0, 2, 0],
        [8, 2, 0],
      ],
      sectionId: 1,
      materialId: 1,
      segments: 3,
    }),
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const createdId = result.id
  if (createdId === undefined) {
    assert.fail('create 必须返回新构件 id')
    return
  }
  const created = store.memberV7(createdId)
  assert.equal(created?.segments, 3)
  const derived = store.derive()
  assert.equal(derived.memberToElements.get(createdId)?.length, 3)
})
