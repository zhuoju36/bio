/**
 * `POST /api/struct/links` 的契约测试（Link 的 create / update / remove）——v7 口径。
 *
 * v7 里 Link 与构件同构：它是 `members` 的 `kind:'link'` 条目，两端按 **joint id**
 * 引用（`link.joints`），刚度仍是全局 6 个对角分量。旧的 `positions` 坐标请求体
 * 已删除（显式 4xx `legacy-v6-edit-removed`）。
 *
 * 锁住的决策点：
 *
 *  - 请求级校验**一次列全**，`field` 指到 `link.stiffness[3]` / `link.joints[0]`
 *    这样的路径（客户端据此把红框打在对应输入上）；
 *  - 失败不改文档、不占撤销步；成功走 `edit()`，一次 `undo()` 回到编辑前；
 *  - `update` 是 patch 语义：省略的字段不动；
 *  - 求解进行中 `edit()` 会抛错，端点必须转成 400 且带原错误文案（**与求解互斥**
 *    由服务面 `edit()` 提供，端点不能绕过它）。
 *
 * 服务面替身用真的 `StructModelStore`（撤销语义就是生产用的那份）。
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
  ProjectDocument,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { linksRequest } from './struct-edit.ts'
import type { StructEditIssue, StructEditResult, StructEditService } from './struct-edit.ts'
import { addJointsFromCoords, linkPositions, projectV6 } from './test-support.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 2, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 一根梁 (0,0,4)–(6,0,4)，可派生。 */
function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocumentV7 {
  return documentV7FromV6Shape(baseDocumentV6(overrides)).document
}

function baseDocumentV6(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: 'Link 端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 9,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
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
    ...overrides,
  }
}

/** v7 夹具：v6 坐标 / 连接写法进服务前由构造核心落成 joints。 */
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
    // 连接端点读 v7（joint 身份）；`document()` 只为派生 warning 的旧缓存出口。
    document: () => store.documentV7(),
    documentV7: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

function okResult(result: StructEditResult): Extract<StructEditResult, { ok: true }> {
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) throw new Error('unreachable')
  return result
}

function failedIssues(result: StructEditResult): readonly StructEditIssue[] {
  assert.equal(result.ok, false, '应当被拒绝，实际成功')
  if (result.ok) return []
  return result.issues
}

function codesOf(issues: readonly StructEditIssue[]): string[] {
  return issues.map((issue) => issue.code)
}

function expectIssue(
  result: StructEditResult,
  code: string,
  label: string,
): StructEditIssue {
  const issues = failedIssues(result)
  const match = issues.find((issue) => issue.code === code)
  assert.ok(match, `${label}：错误码应包含 ${code}，实际 ${codesOf(issues).join(', ')}`)
  return match
}

/** 端点 (6,0,4) 是梁的 j 端；另一端 (6,0,0) 新建——正好验证"悬空端点" warning。 */
function linkJoints(store: StructModelStore): readonly [number, number] {
  const ids = addJointsFromCoords(store, [
    [6, 0, 4],
    [6, 0, 0],
  ])
  const first = ids[0]
  const second = ids[1]
  if (first === undefined || second === undefined) throw new Error('夹具建点失败')
  return [first, second]
}

const VALID_STIFFNESS = [0, 0, 1e6, 0, 0, 0]

test('Link create：写入文档、返回新 id、issues 带文档校验结果，一次 undo 消失', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const result = okResult(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, stiffness: VALID_STIFFNESS, name: '端部弹簧' },
    }),
  )
  assert.equal(result.action, 'create')
  assert.equal(result.id, 9)
  assert.equal(store.memberV7(9)?.kind, 'link')
  assert.deepEqual(linkPositions(store, 9), [
    [6, 0, 4],
    [6, 0, 0],
  ])
  assert.ok(Array.isArray(result.issues), '成功响应必须带 issues（空数组 = 文档仍自洽）')

  store.undo()
  assert.equal(store.memberV7(9), undefined)
  assert.equal(store.documentV7().nextId, 9, '撤销必须退回 id 计数器')
})

test('Link create：成功响应直接带派生 warnings（悬空端点，不必再 GET 快照）', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const created = okResult(
    linksRequest(service, { action: 'create', link: { kind: 'link', joints, stiffness: VALID_STIFFNESS } }),
  )
  const warnings = created.warnings ?? []
  const dangling = warnings.filter((warning) => warning.code === 'link-dangling-endpoint')
  assert.equal(dangling.length, 1, JSON.stringify(warnings))
  assert.equal(dangling[0]?.linkId, created.id, '必须点名刚创建的 Link id')
  assert.equal(dangling[0]?.end, 'j', 'j 端 (6,0,0) 不在梁上')
  assert.equal(dangling[0]?.severity, 'warning')
  assert.match(dangling[0]?.message ?? '', new RegExp(`Link ${String(created.id)}`))
  assert.match(dangling[0]?.message ?? '', /MATRIX_SINGULAR/)

  // 把 j 端改到梁的另一端：同一次编辑响应里 warning 就消失。
  const otherEnd = store.jointAt([0, 0, 4])
  assert.ok(otherEnd !== undefined)
  const updated = okResult(
    linksRequest(service, {
      action: 'update',
      id: created.id,
      patch: { joints: [joints[0], otherEnd.id] },
    }),
  )
  assert.deepEqual(updated.warnings, [])

  // 两端都连构件的新连接：create 响应也应立即是空清单。
  const attached = okResult(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints: [joints[0], otherEnd.id], stiffness: VALID_STIFFNESS },
    }),
  )
  assert.deepEqual(attached.warnings, [])

  // 删除后重新派生：没有连接自然没有悬空端点 warning。
  const removed = okResult(linksRequest(service, { action: 'remove', id: created.id }))
  assert.deepEqual(removed.warnings, undefined)
})

test('Link create：非法刚度一次列全（负 / NaN / 全 0 / 少分量），字段路径可定位，文档不变', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const before = projectV6(store)

  const result = linksRequest(service, {
    action: 'create',
    link: {
      kind: 'link',
      joints,
      // k2 是 NaN、k4 是负、其余 0：一次触发两类问题。
      stiffness: [0, Number.NaN, 0, -1, 0, 0],
    },
  })
  const issues = failedIssues(result)
  const codes = codesOf(issues)
  assert.ok(codes.includes('link-stiffness-nonfinite'), `实际码：${codes.join(', ')}`)
  assert.ok(codes.includes('link-stiffness-negative'))
  const negative = issues.find((issue) => issue.code === 'link-stiffness-negative')
  assert.equal(negative?.field, 'link.stiffness[3]', 'field 必须指向被拒的分量')
  assert.match(negative?.message ?? '', /k4 不能为负/)
  assert.equal(negative?.severity, 'error')

  // 全 0 是独立的可操作错误（"六个分量全为 0 等于没连"）。
  const allZero = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, stiffness: [0, 0, 0, 0, 0, 0] },
    }),
    'link-stiffness-all-zero',
    '全零刚度',
  )
  assert.match(allZero.message, /六个刚度全为 0 等于没连/)
  assert.equal(allZero.field, 'link.stiffness')

  // 少分量也是非法定义（不是"补 0"）。
  expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, stiffness: [1e6, 0, 0] },
    }),
    'link-stiffness-invalid',
    '少分量',
  )

  assert.deepEqual(projectV6(store), before, '失败的请求不得改动文档')
})

test('Link create：非法 joint 一次列全（个数 / 不存在），字段路径可定位', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const before = projectV6(store)

  const oneJoint = failedIssues(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints: [joints[0]], stiffness: VALID_STIFFNESS },
    }),
  )
  assert.ok(codesOf(oneJoint).includes('link-joints-count-invalid'))
  assert.equal(oneJoint[0]?.field, 'link.joints')

  const dangling = failedIssues(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints: [joints[0], 99], stiffness: VALID_STIFFNESS },
    }),
  )
  assert.ok(codesOf(dangling).includes('joint-not-found'))
  assert.equal(dangling[0]?.field, 'link.joints[1]')

  assert.deepEqual(projectV6(store), before)
})

test('Link create：两端同一 joint（自连接）允许，warning link-self-connection 随响应带出', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)

  // v6 文档迁移后正是 `joints:[x,x]`（同坐标端点合并成同一个 joint），编辑面
  // 与迁移 / 派生同口径：允许写入，由派生把"刚度贡献为零"作为 warning 报告。
  const result = linksRequest(service, {
    action: 'create',
    link: { kind: 'link', joints: [joints[0], joints[0]], stiffness: VALID_STIFFNESS },
  })
  assert.equal(result.ok, true, `自连接应允许写入：${JSON.stringify(result)}`)
  if (!result.ok) return
  assert.ok(
    result.issues.some((issue) => issue.code === 'link-self-connection'),
    `成功响应必须带 link-self-connection warning：${result.issues.map((issue) => issue.code).join('、')}`,
  )
  assert.equal(
    result.issues.find((issue) => issue.code === 'link-self-connection')?.severity,
    'warning',
  )
})

test('Link create：缺少 link 对象给出可照抄的请求体示例', () => {
  const { service } = createHarness()
  const issue = expectIssue(
    linksRequest(service, { action: 'create' }),
    'link-invalid',
    '缺 link',
  )
  assert.match(issue.message, /"action":"create"/)
  assert.equal(issue.field, 'link')
})

test('Link create：旧的 positions 坐标请求体显式 4xx（v6 入口已删除）', () => {
  const { service, store } = createHarness()
  expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { positions: [[6, 0, 4], [6, 0, 0]], stiffness: VALID_STIFFNESS },
    }),
    'legacy-v6-edit-removed',
    'v6 positions',
  )
  // 补丁里的旧 positions 同样 4xx：先建一条合法连接，再发旧的坐标补丁。
  const joints = linkJoints(store)
  okResult(
    linksRequest(service, { action: 'create', link: { kind: 'link', joints, stiffness: VALID_STIFFNESS } }),
  )
  const beforePatch = projectV6(store)
  expectIssue(
    linksRequest(service, { action: 'update', id: 9, patch: { positions: [[0, 0, 0], [1, 0, 0]] } }),
    'legacy-v6-edit-removed',
    'v6 positions patch',
  )
  assert.deepEqual(projectV6(store), beforePatch, '4xx 的坐标请求不得改动文档')
})

test('Link update：patch 语义（只改给出的字段），改 joint 后刚度仍有效，可撤销', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const created = okResult(
    linksRequest(service, { action: 'create', link: { kind: 'link', joints, stiffness: VALID_STIFFNESS } }),
  )
  assert.equal(created.id, 9)

  const renamed = okResult(
    linksRequest(service, {
      action: 'update',
      id: 9,
      patch: { name: '改过名', stiffness: [0, 0, 2e6, 0, 0, 0] },
    }),
  )
  assert.equal(renamed.action, 'update')
  assert.deepEqual(linkPositions(store, 9), [
    [6, 0, 4],
    [6, 0, 0],
  ], '没给的 joints 不能动')
  assert.deepEqual(store.memberV7(9)?.stiffness, [0, 0, 2e6, 0, 0, 0])

  const otherEnd = store.jointAt([0, 0, 4])
  assert.ok(otherEnd !== undefined)
  okResult(
    linksRequest(service, { action: 'update', id: 9, patch: { joints: [joints[0], otherEnd.id] } }),
  )
  assert.deepEqual(linkPositions(store, 9), [
    [6, 0, 4],
    [0, 0, 4],
  ])
  assert.deepEqual(store.memberV7(9)?.stiffness, [0, 0, 2e6, 0, 0, 0], '只改 joint 时刚度保留')

  // name: null = 清除名称（显式键，而不是"留一个 undefined"）。
  okResult(linksRequest(service, { action: 'update', id: 9, patch: { name: null } }))
  assert.equal(store.memberV7(9)?.name, undefined)

  assert.equal(store.undo(), true, '撤销清除名称')
  assert.equal(store.memberV7(9)?.name, '改过名')
})

test('Link update：未知字段 / 未知 id / 坏刚度 / 全零都拒绝且文档不变', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  okResult(linksRequest(service, { action: 'create', link: { kind: 'link', joints, stiffness: VALID_STIFFNESS } }))
  const before = projectV6(store)

  expectIssue(
    linksRequest(service, { action: 'update', id: 9, patch: { typo: 1 } }),
    'link-patch-unknown-field',
    '未知字段',
  )
  expectIssue(
    linksRequest(service, { action: 'update', id: 9, patch: {} }),
    'link-patch-empty',
    '空 patch',
  )
  expectIssue(
    linksRequest(service, { action: 'update', id: 9, patch: { stiffness: [0, 0, NaN, 0, 0, 0] } }),
    'link-stiffness-nonfinite',
    'NaN 刚度',
  )
  expectIssue(
    linksRequest(service, { action: 'update', id: 9, patch: { stiffness: [0, 0, 0, 0, 0, 0] } }),
    'link-stiffness-all-zero',
    '全零刚度',
  )
  expectIssue(
    linksRequest(service, { action: 'update', id: 999, patch: { stiffness: [0, 0, 1e6, 0, 0, 0] } }),
    'link-not-found',
    '未知 id',
  )
  assert.deepEqual(projectV6(store), before)
})

test('Link remove：删除成功可撤销；未知 id 显式失败', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  okResult(linksRequest(service, { action: 'create', link: { kind: 'link', joints, stiffness: VALID_STIFFNESS } }))
  const removed = okResult(linksRequest(service, { action: 'remove', id: 9 }))
  assert.equal(removed.action, 'remove')
  assert.equal(removed.id, 9)
  assert.equal(store.memberV7(9), undefined)

  store.undo()
  assert.equal(store.memberV7(9)?.id, 9, '撤销删除必须恢复定义')

  expectIssue(linksRequest(service, { action: 'remove', id: 999 }), 'link-not-found', '未知 id')
  expectIssue(linksRequest(service, { action: 'remove', id: '9' }), 'id-invalid', 'id 类型错')
})

test('Link：action / 请求体 / 当前文档有 error 时拒绝写入', () => {
  const { service } = createHarness()
  expectIssue(linksRequest(service, []), 'request-invalid', '请求体不是对象')
  expectIssue(linksRequest(service, { action: 'add' }), 'action-invalid', 'action 非法')

  // 当前文档有 error（重复构件 id）时必须先修文档，不叠加新连接。
  const broken = baseDocumentV6()
  const badDocument: ProjectDocument = {
    ...broken,
    members: [
      ...broken.members,
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 3],
          [6, 0, 3],
        ],
      },
    ],
  }
  const store = StructModelStore.open(v7(badDocument), { mode: 'editable' }).store
  const brokenService: StructEditService = {
    document: () => store.documentV7(),
    documentV7: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  const joints = linkJoints(store)
  const issues = failedIssues(
    linksRequest(brokenService, {
      action: 'create',
      link: { kind: 'link', joints, stiffness: VALID_STIFFNESS },
    }),
  )
  assert.ok(codesOf(issues).includes('document-invalid'), `实际码：${codesOf(issues).join(', ')}`)
})

test('Link：求解进行中 edit() 抛错 → 400 并原样带出"与求解互斥"的文案，文档不变', () => {
  const document = baseDocument()
  const store = StructModelStore.from(document)
  const joints = linkJoints(store)
  const before = projectV6(store)
  const solvingService: StructEditService = {
    document: () => store.documentV7(),
    documentV7: () => store.documentV7(),
    edit: () => {
      // 与 `StructAnalysisService.edit()` 同语义：求解进行中拒绝编辑。
      throw new Error('求解进行中，暂时不能编辑：等这次计算结束后再试。')
    },
  }
  const issues = failedIssues(
    linksRequest(solvingService, {
      action: 'create',
      link: { kind: 'link', joints, stiffness: VALID_STIFFNESS },
    }),
  )
  assert.equal(issues[0]?.code, 'create-link-failed')
  assert.match(issues[0]?.message ?? '', /求解进行中/)
  assert.deepEqual(projectV6(store), before, '被求解互斥挡下的请求不得改动文档')
})
