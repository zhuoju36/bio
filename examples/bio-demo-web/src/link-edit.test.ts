/**
 * `POST /api/struct/links` 的契约测试（Link 的 create / update / remove）——v7 口径。
 *
 * v7 里 Link 与构件同构：它是 `members` 的 `kind:'link'` 条目，两端按 **joint id**
 * 引用（`link.joints`）；v10 起刚度必须通过 `linkPropertyId` 引用
 * `linkProperties`，成员级内联 `stiffness` 一律拒绝。旧的 `positions` 坐标请求体
 * 已删除（显式 4xx `legacy-v6-edit-removed`）。
 *
 * 锁住的决策点：
 *
 *  - 请求级校验**一次列全**，`field` 指到 `link.linkPropertyId` / `link.joints[0]`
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
import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { linksRequest } from './struct-edit.ts'
import type { StructEditIssue, StructEditResult, StructEditService } from './struct-edit.ts'
import {v8Document,  addJointsFromCoords, linkPositions, projectV6 } from './test-support.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 2, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 一根梁 (0,0,4)–(6,0,4)，可派生。 */
function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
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

interface Harness {
  readonly service: StructEditService
  readonly store: StructModelStore
}

function createHarness(document: ProjectDocument = baseDocument()): Harness {
  const store = openStore(document)
  const service: StructEditService = {
    // 连接端点读 v7（joint 身份）；`document()` 只为派生 warning 的旧缓存出口。
    document: () => store.documentV8(),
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

/** 成功响应的实体 id（测试里总是在断言前读它）。 */
function resultId(result: Extract<StructEditResult, { ok: true }>): number {
  const id = result.id
  assert.equal(typeof id, 'number')
  if (id === undefined) throw new Error('成功响应缺少 id')
  return id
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

function addLinearProperty(store: StructModelStore, name = '隔震垫'): string {
  return store.addLinkProperty({
    id: '',
    name,
    type: 'linear',
    directions: { U2: { effectiveStiffness: 1e6 } },
  })
}

/** 打开前把 v6 坐标形状夹具构造为 v7（打开只接受 v7）。 */
function openStore(document: ProjectDocument): StructModelStore {
  return StructModelStore.from(v8Document(document))
}

test('Link create：写入文档、返回新 id、issues 带文档校验结果，一次 undo 消失', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  const result = okResult(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, linkPropertyId: propertyId, name: '端部弹簧' },
    }),
  )
  assert.equal(result.action, 'create')
  assert.equal(result.id, 9)
  assert.equal(store.memberV8(9)?.kind, 'link')
  assert.equal(store.memberV8(9)?.linkPropertyId, propertyId)
  assert.equal(
    Object.hasOwn(store.memberV8(9) ?? {}, 'stiffness'),
    false,
    'v10 Link 不应再有成员级 stiffness',
  )
  assert.deepEqual(linkPositions(store, 9), [
    [6, 0, 4],
    [6, 0, 0],
  ])
  assert.ok(Array.isArray(result.issues), '成功响应必须带 issues（空数组 = 文档仍自洽）')

  store.undo()
  assert.equal(store.memberV8(9), undefined)
  assert.equal(store.documentV8().nextId, 9, '撤销必须退回 id 计数器')
})

test('Link create：成功响应直接带派生 warnings（悬空端点，不必再 GET 快照）', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  const created = okResult(
    linksRequest(service, { action: 'create', link: { kind: 'link', joints, linkPropertyId: propertyId } }),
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
      link: { kind: 'link', joints: [joints[0], otherEnd.id], linkPropertyId: propertyId },
    }),
  )
  assert.deepEqual(attached.warnings, [])

  // 删除后重新派生：没有连接自然没有悬空端点 warning。
  const removed = okResult(linksRequest(service, { action: 'remove', id: created.id }))
  assert.deepEqual(removed.warnings, undefined)
})

test('Link create：内联 stiffness（含 null / 非法数组）一律明确拒绝，不静默清理，文档不变', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const before = projectV6(store)

  for (const stiffness of [
    [0, Number.NaN, 0, -1, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [1e6, 0, 0],
    null,
  ]) {
    const issue = expectIssue(
      linksRequest(service, {
        action: 'create',
        link: { kind: 'link', joints, stiffness },
      }),
      'link-stiffness-not-supported',
      `内联 stiffness=${JSON.stringify(stiffness)}`,
    )
    assert.equal(issue.field, 'link.stiffness', 'field 必须指向请求里的内联字段')
    assert.equal(issue.severity, 'error')
    assert.match(issue.message, /linkPropertyId/)
    assert.match(issue.message, /linkProperties/)
  }

  const missing = expectIssue(
    linksRequest(service, { action: 'create', link: { kind: 'link', joints } }),
    'link-property-required',
    '缺 linkPropertyId',
  )
  assert.equal(missing.field, 'link.linkPropertyId')
  assert.equal(missing.severity, 'error')

  assert.deepEqual(projectV6(store), before, '失败的请求不得改动文档')
})

test('Link create：非法 joint 一次列全（个数 / 不存在），字段路径可定位', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  const before = projectV6(store)

  const oneJoint = failedIssues(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints: [joints[0]], linkPropertyId: propertyId },
    }),
  )
  assert.ok(codesOf(oneJoint).includes('link-joints-count-invalid'))
  assert.equal(oneJoint[0]?.field, 'link.joints')

  const dangling = failedIssues(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints: [joints[0], 99], linkPropertyId: propertyId },
    }),
  )
  assert.ok(codesOf(dangling).includes('joint-not-found'))
  assert.equal(dangling[0]?.field, 'link.joints[1]')

  assert.deepEqual(projectV6(store), before)
})

test('Link create：两端同一 joint（自连接）允许，warning link-self-connection 随响应带出', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)

  // v6 文档迁移后正是 `joints:[x,x]`（同坐标端点合并成同一个 joint），编辑面
  // 与迁移 / 派生同口径：允许写入，由派生把"刚度贡献为零"作为 warning 报告。
  const result = linksRequest(service, {
    action: 'create',
    link: { kind: 'link', joints: [joints[0], joints[0]], linkPropertyId: propertyId },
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
  assert.match(issue.message, /"linkPropertyId"/)
  assert.equal(issue.field, 'link')
})

test('Link create：旧的 positions 坐标请求体显式 4xx（v6 入口已删除）', () => {
  const { service, store } = createHarness()
  expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { positions: [[6, 0, 4], [6, 0, 0]] },
    }),
    'legacy-v6-edit-removed',
    'v6 positions',
  )
  // 补丁里的旧 positions 同样 4xx：先建一条合法连接，再发旧的坐标补丁。
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  okResult(
    linksRequest(service, { action: 'create', link: { kind: 'link', joints, linkPropertyId: propertyId } }),
  )
  const beforePatch = projectV6(store)
  expectIssue(
    linksRequest(service, { action: 'update', id: 9, patch: { positions: [[0, 0, 0], [1, 0, 0]] } }),
    'legacy-v6-edit-removed',
    'v6 positions patch',
  )
  assert.deepEqual(projectV6(store), beforePatch, '4xx 的坐标请求不得改动文档')
})

test('Link update：patch 语义（只改给出的字段），改 joint 后属性引用仍有效，可撤销', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store, '原属性')
  const nextPropertyId = addLinearProperty(store, '新属性')
  const created = okResult(
    linksRequest(service, { action: 'create', link: { kind: 'link', joints, linkPropertyId: propertyId } }),
  )
  assert.equal(created.id, 9)

  const renamed = okResult(
    linksRequest(service, {
      action: 'update',
      id: 9,
      patch: { name: '改过名', linkPropertyId: nextPropertyId },
    }),
  )
  assert.equal(renamed.action, 'update')
  assert.deepEqual(linkPositions(store, 9), [
    [6, 0, 4],
    [6, 0, 0],
  ], '没给的 joints 不能动')
  assert.equal(store.memberV8(9)?.linkPropertyId, nextPropertyId)

  const otherEnd = store.jointAt([0, 0, 4])
  assert.ok(otherEnd !== undefined)
  okResult(
    linksRequest(service, { action: 'update', id: 9, patch: { joints: [joints[0], otherEnd.id] } }),
  )
  assert.deepEqual(linkPositions(store, 9), [
    [6, 0, 4],
    [0, 0, 4],
  ])
  assert.equal(store.memberV8(9)?.linkPropertyId, nextPropertyId, '只改 joint 时属性引用保留')

  // name: null = 清除名称（显式键，而不是"留一个 undefined"）。
  okResult(linksRequest(service, { action: 'update', id: 9, patch: { name: null } }))
  assert.equal(store.memberV8(9)?.name, undefined)

  assert.equal(store.undo(), true, '撤销清除名称')
  assert.equal(store.memberV8(9)?.name, '改过名')
})

test('Link update：未知字段 / 未知 id / 内联 stiffness（含 null）都拒绝且文档不变', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  okResult(linksRequest(service, { action: 'create', link: { kind: 'link', joints, linkPropertyId: propertyId } }))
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
  for (const stiffness of [[0, 0, NaN, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 1e6, 0, 0, 0], null]) {
    const issue = expectIssue(
      linksRequest(service, { action: 'update', id: 9, patch: { stiffness } }),
      'link-stiffness-not-supported',
      `补丁里的 stiffness=${JSON.stringify(stiffness)}`,
    )
    assert.equal(issue.field, 'patch.stiffness')
  }
  expectIssue(
    linksRequest(service, { action: 'update', id: 999, patch: { name: '不存在' } }),
    'link-not-found',
    '未知 id',
  )
  assert.deepEqual(projectV6(store), before)
})

test('Link remove：删除成功可撤销；未知 id 显式失败', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  okResult(linksRequest(service, { action: 'create', link: { kind: 'link', joints, linkPropertyId: propertyId } }))
  const removed = okResult(linksRequest(service, { action: 'remove', id: 9 }))
  assert.equal(removed.action, 'remove')
  assert.equal(removed.id, 9)
  assert.equal(store.memberV8(9), undefined)

  store.undo()
  assert.equal(store.memberV8(9)?.id, 9, '撤销删除必须恢复定义')

  expectIssue(linksRequest(service, { action: 'remove', id: 999 }), 'link-not-found', '未知 id')
  expectIssue(linksRequest(service, { action: 'remove', id: '9' }), 'id-invalid', 'id 类型错')
})

test('Link：action / 请求体 / 当前文档有 error 时拒绝写入', () => {
  const { service } = createHarness()
  expectIssue(linksRequest(service, []), 'request-invalid', '请求体不是对象')
  expectIssue(linksRequest(service, { action: 'add' }), 'action-invalid', 'action 非法')

  // 当前文档有 error（重复构件 id）时必须先修文档，不叠加新连接。
  const broken = baseDocument()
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
  const store = StructModelStore.open(v8Document(badDocument), {
    mode: 'editable',
  }).store
  const brokenService: StructEditService = {
    document: () => store.documentV8(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  const issues = failedIssues(
    linksRequest(brokenService, {
      action: 'create',
      link: { kind: 'link', joints, linkPropertyId: propertyId },
    }),
  )
  assert.ok(codesOf(issues).includes('document-invalid'), `实际码：${codesOf(issues).join(', ')}`)
})

test('Link：求解进行中 edit() 抛错 → 400 并原样带出"与求解互斥"的文案，文档不变', () => {
  const document = baseDocument()
  const store = openStore(document)
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  const before = projectV6(store)
  const solvingService: StructEditService = {
    document: () => store.documentV8(),
    edit: () => {
      // 与 `StructAnalysisService.edit()` 同语义：求解进行中拒绝编辑。
      throw new Error('求解进行中，暂时不能编辑：等这次计算结束后再试。')
    },
  }
  const issues = failedIssues(
    linksRequest(solvingService, {
      action: 'create',
      link: { kind: 'link', joints, linkPropertyId: propertyId },
    }),
  )
  assert.equal(issues[0]?.code, 'create-link-failed')
  assert.match(issues[0]?.message ?? '', /求解进行中/)
  assert.deepEqual(projectV6(store), before, '被求解互斥挡下的请求不得改动文档')
})

/* ─────────────────────── v10：Link 属性引用 / 局部轴 / 落地 ─────────────────────── */

test('Link v10 create：只给 linkPropertyId、beta / linkAxes 写入并可撤销', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  const result = okResult(
    linksRequest(service, {
      action: 'create',
      link: {
        kind: 'link',
        joints,
        linkPropertyId: propertyId,
        beta: 0.25,
        linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
        name: '属性 Link',
      },
    }),
  )
  const id = resultId(result)
  const member = store.memberV8(id)
  assert.equal(member?.kind, 'link')
  assert.equal(member?.linkPropertyId, propertyId)
  assert.equal(
    Object.hasOwn(member ?? {}, 'stiffness'),
    false,
    'v10 Link 不应再有成员级 stiffness',
  )
  assert.equal(member?.beta, 0.25)
  assert.deepEqual(member?.linkAxes, { x: [1, 0, 0], y: [0, 1, 0] })
  assert.equal(result.member?.linkPropertyId, propertyId)
  assert.equal(Object.hasOwn(result.member ?? {}, 'stiffness'), false)
  assert.equal(result.member?.beta, 0.25)
  assert.deepEqual(result.member?.linkAxes, { x: [1, 0, 0], y: [0, 1, 0] })

  store.undo()
  assert.equal(store.memberV8(id), undefined)
})

test('Link v10 create：linkPropertyId 与 stiffness 并存也整条拒绝，不写 warning 兼容路径', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  const before = projectV6(store)
  const issue = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: {
        kind: 'link',
        joints,
        linkPropertyId: propertyId,
        stiffness: [0, 0, 2e6, 0, 0, 0],
      },
    }),
    'link-stiffness-not-supported',
    '属性引用与内联刚度并存',
  )
  assert.equal(issue.field, 'link.stiffness')
  assert.equal(issue.severity, 'error')
  assert.deepEqual(projectV6(store), before, '拒绝时文档不变（没有遗留的 Link 或 warning 路径）')
})

test('Link v10：1-joint 落地 Link 需要 linkGround=true；2-joint 不允许 linkGround=true', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)

  const ground = okResult(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints: [joints[0]], linkPropertyId: propertyId, linkGround: true },
    }),
  )
  const groundId = resultId(ground)
  assert.equal(store.memberV8(groundId)?.joints.length, 1)
  assert.equal(store.memberV8(groundId)?.linkGround, true)
  assert.equal(ground.member?.linkGround, true)

  const notApplicable = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, linkPropertyId: propertyId, linkGround: true },
    }),
    'link-ground-not-applicable',
    '2-joint 落地',
  )
  assert.equal(notApplicable.field, 'link.joints')

  const invalidGround = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints: [joints[0]], linkPropertyId: propertyId, linkGround: 'yes' },
    }),
    'link-ground-invalid',
    'linkGround 非布尔',
  )
  assert.equal(invalidGround.field, 'link.linkGround')

  // 1-joint 但不能清 linkGround（清完既非落地也没有第二端）。
  const cleared = expectIssue(
    linksRequest(service, {
      action: 'update',
      id: groundId,
      patch: { linkGround: null },
    }),
    'link-joints-count-invalid',
    '清 linkGround',
  )
  assert.equal(cleared.field, 'patch.linkGround')
})

test('Link v10 update：新字段补丁 + null 清除 + linkPropertyId 不可清除', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store, '原属性')
  const nextPropertyId = addLinearProperty(store, '新属性')
  const created = okResult(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, linkPropertyId: propertyId, beta: 0.1 },
    }),
  )

  const updated = okResult(
    linksRequest(service, {
      action: 'update',
      id: created.id,
      patch: {
        linkPropertyId: nextPropertyId,
        beta: 0.3,
        linkAxes: { x: [0, 0, 1], y: [0, 1, 0] },
      },
    }),
  )
  let member = store.memberV8(resultId(updated))
  assert.equal(member?.linkPropertyId, nextPropertyId)
  assert.equal(Object.hasOwn(member ?? {}, 'stiffness'), false)
  assert.equal(member?.beta, 0.3)
  assert.deepEqual(member?.linkAxes, { x: [0, 0, 1], y: [0, 1, 0] })

  const cleared = okResult(
    linksRequest(service, {
      action: 'update',
      id: created.id,
      patch: { beta: null, linkAxes: null },
    }),
  )
  member = store.memberV8(resultId(cleared))
  assert.equal(member?.beta, undefined)
  assert.equal(member?.linkAxes, undefined)

  const required = expectIssue(
    linksRequest(service, {
      action: 'update',
      id: created.id,
      patch: { linkPropertyId: null },
    }),
    'link-property-required',
    '清掉唯一的 linkPropertyId',
  )
  assert.equal(required.field, 'patch.linkPropertyId')

  store.undo()
  assert.equal(store.memberV8(resultId(created))?.beta, 0.3, '撤销回到清 beta / linkAxes 之前')
})

test('Link v10：未知 Link 属性 / 畸形 linkAxes / 非有限 beta 都在请求层拒绝且不写文档', () => {
  const { service, store } = createHarness()
  const joints = linkJoints(store)
  const propertyId = addLinearProperty(store)
  const before = projectV6(store)

  const unknownProperty = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, linkPropertyId: 'linkprop-404' },
    }),
    'link-property-not-found',
    '未知 Link 属性',
  )
  assert.equal(unknownProperty.field, 'link.linkPropertyId')

  const missingDefinition = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints },
    }),
    'link-property-required',
    '没有 linkPropertyId',
  )
  assert.equal(missingDefinition.severity, 'error')
  assert.equal(missingDefinition.field, 'link.linkPropertyId')

  const parallel = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: {
        kind: 'link',
        joints,
        linkPropertyId: propertyId,
        linkAxes: { x: [1, 0, 0], y: [2, 0, 0] },
      },
    }),
    'link-axes-invalid',
    '平行局部轴',
  )
  assert.equal(parallel.field, 'link.linkAxes')

  const zeroAxes = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: {
        kind: 'link',
        joints,
        linkPropertyId: propertyId,
        linkAxes: { x: [0, 0, 0], y: [0, 1, 0] },
      },
    }),
    'link-axes-invalid',
    '零向量局部轴',
  )
  assert.equal(zeroAxes.field, 'link.linkAxes')

  const badBeta = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, linkPropertyId: propertyId, beta: Number.NaN },
    }),
    'link-beta-invalid',
    'NaN beta',
  )
  assert.equal(badBeta.field, 'link.beta')

  const badPropertyId = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'link', joints, linkPropertyId: '' },
    }),
    'link-property-id-invalid',
    '空 linkPropertyId',
  )
  assert.equal(badPropertyId.field, 'link.linkPropertyId')

  const badKind = expectIssue(
    linksRequest(service, {
      action: 'create',
      link: { kind: 'frame', joints, linkPropertyId: propertyId },
    }),
    'link-kind-invalid',
    'kind 非 link',
  )
  assert.equal(badKind.field, 'link.kind')

  assert.deepEqual(projectV6(store), before)
})
