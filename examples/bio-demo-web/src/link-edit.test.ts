/**
 * `POST /api/struct/links` 的契约测试（Link 的 create / update / remove）。
 *
 * 锁住的决策点：
 *
 *  - 请求级校验**一次列全**，`field` 指到 `link.stiffness[3]` / `link.positions[0]`
 *    这样的路径（客户端据此把红框打在对应输入上）；
 *  - 失败不改文档、不占撤销步；成功走 `edit()`，一次 `undo()` 回到编辑前；
 *  - `update` 是 patch 语义：省略的字段不动，改坐标后刚度仍然有效；
 *  - 求解进行中 `edit()` 会抛错，端点必须转成 400 且带原错误文案（**与求解互斥**
 *    由服务面 `edit()` 提供，端点不能绕过它）。
 *
 * 服务面替身用真的 `StructModelStore`（撤销语义就是生产用的那份）；"求解互斥"
 * 用一个会抛错的假服务单独锁。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { linksRequest } from './struct-edit.ts'
import type { StructEditIssue, StructEditResult, StructEditService } from './struct-edit.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 2, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 一根梁 (0,0,4)–(6,0,4)，可派生。 */
function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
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

interface Harness {
  readonly service: StructEditService
  readonly store: StructModelStore
}

function createHarness(document: ProjectDocument = baseDocument()): Harness {
  const store = StructModelStore.from(document)
  const service: StructEditService = {
    document: () => store.snapshot(),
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

const VALID_LINK = {
  positions: [
    [6, 0, 4],
    [6, 0, 0],
  ],
  stiffness: [0, 0, 1e6, 0, 0, 0],
}

test('Link create：写入文档、返回新 id、issues 带文档校验结果，一次 undo 消失', () => {
  const { service, store } = createHarness()
  const result = okResult(
    linksRequest(service, { action: 'create', link: { ...VALID_LINK, name: '端部弹簧' } }),
  )
  assert.equal(result.action, 'create')
  assert.equal(result.id, 9)
  assert.deepEqual(
    store.links().map((link) => link.id),
    [9],
  )
  assert.ok(Array.isArray(result.issues), '成功响应必须带 issues（空数组 = 文档仍自洽）')

  store.undo()
  assert.deepEqual(store.links(), [])
  assert.equal(store.snapshot().nextId, 9, '撤销必须退回 id 计数器')
})

test('Link create：成功响应直接带派生 warnings（悬空端点，不必再 GET 快照）', () => {
  const { service } = createHarness()
  const created = okResult(
    linksRequest(service, { action: 'create', link: { ...VALID_LINK } }),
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
  const updated = okResult(
    linksRequest(service, {
      action: 'update',
      id: created.id,
      patch: {
        positions: [
          [6, 0, 4],
          [0, 0, 4],
        ],
      },
    }),
  )
  assert.deepEqual(updated.warnings, [])

  // 两端都连构件的新连接：create 响应也应立即是空清单。
  const attached = okResult(
    linksRequest(service, {
      action: 'create',
      link: {
        positions: [
          [6, 0, 4],
          [0, 0, 4],
        ],
        stiffness: [0, 0, 1e6, 0, 0, 0],
      },
    }),
  )
  assert.deepEqual(attached.warnings, [])

  // 删除后重新派生：没有连接自然没有悬空端点 warning。
  const removed = okResult(linksRequest(service, { action: 'remove', id: created.id }))
  assert.deepEqual(removed.warnings, [])
})

test('Link create：非法刚度一次列全（负 / NaN / 全 0），字段路径可定位，文档不变', () => {
  const { service, store } = createHarness()
  const before = structuredClone(store.snapshot())

  const result = linksRequest(service, {
    action: 'create',
    link: {
      positions: [
        [6, 0, 4],
        [6, 0, 0],
      ],
      // k2 是 NaN、k4 是负、其余 0：一次触发三类问题中的两类（全 0 不成立）。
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
      link: { positions: VALID_LINK.positions, stiffness: [0, 0, 0, 0, 0, 0] },
    }),
    'link-stiffness-all-zero',
    '全零刚度',
  )
  assert.match(allZero.message, /六个刚度全为 0 等于没连/)
  assert.equal(allZero.field, 'link.stiffness')

  assert.deepEqual(store.snapshot(), before, '失败的请求不得改动文档')
})

test('Link create：非法坐标一次列全（个数 / 非三维 / NaN），字段路径可定位', () => {
  const { service, store } = createHarness()
  const before = structuredClone(store.snapshot())

  const onePoint = failedIssues(
    linksRequest(service, {
      action: 'create',
      link: { positions: [[6, 0, 4]], stiffness: VALID_LINK.stiffness },
    }),
  )
  assert.ok(codesOf(onePoint).includes('link-positions-invalid'))
  assert.equal(onePoint[0]?.field, 'link.positions')

  const badComponents = failedIssues(
    linksRequest(service, {
      action: 'create',
      link: { positions: [[6, 0], [6, 0, Number.NaN]], stiffness: VALID_LINK.stiffness },
    }),
  )
  const fields = badComponents.map((issue) => issue.field)
  assert.deepEqual(fields, ['link.positions[0]', 'link.positions[1]'], '两个坏坐标都要列出来')

  assert.deepEqual(store.snapshot(), before)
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

test('Link update：patch 语义（只改给出的字段），改坐标后刚度仍有效，可撤销', () => {
  const { service, store } = createHarness()
  const created = okResult(linksRequest(service, { action: 'create', link: { ...VALID_LINK } }))
  assert.equal(created.id, 9)

  const renamed = okResult(
    linksRequest(service, {
      action: 'update',
      id: 9,
      patch: { name: '改过名', stiffness: [0, 0, 2e6, 0, 0, 0] },
    }),
  )
  assert.equal(renamed.action, 'update')
  assert.deepEqual(store.getLink(9)?.positions, VALID_LINK.positions, '没给的坐标不能动')
  assert.deepEqual(store.getLink(9)?.stiffness, [0, 0, 2e6, 0, 0, 0])

  okResult(
    linksRequest(service, {
      action: 'update',
      id: 9,
      patch: {
        positions: [
          [6, 0, 4],
          [6, 0, 0.5],
        ],
      },
    }),
  )
  assert.deepEqual(store.getLink(9)?.positions, [
    [6, 0, 4],
    [6, 0, 0.5],
  ])
  assert.deepEqual(store.getLink(9)?.stiffness, [0, 0, 2e6, 0, 0, 0], '只改坐标时刚度保留')

  // name: null = 清除名称（显式键，而不是"留一个 undefined"）。
  okResult(linksRequest(service, { action: 'update', id: 9, patch: { name: null } }))
  assert.equal(store.getLink(9)?.name, undefined)

  assert.equal(store.undo(), true, '撤销清除名称')
  assert.equal(store.getLink(9)?.name, '改过名')
})

test('Link update：未知字段 / 未知 id / 坏刚度 / 全零都拒绝且文档不变', () => {
  const { service, store } = createHarness()
  okResult(linksRequest(service, { action: 'create', link: { ...VALID_LINK } }))
  const before = structuredClone(store.snapshot())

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
  assert.deepEqual(store.snapshot(), before)
})

test('Link remove：删除成功可撤销；未知 id 显式失败', () => {
  const { service, store } = createHarness()
  okResult(linksRequest(service, { action: 'create', link: { ...VALID_LINK } }))
  const removed = okResult(linksRequest(service, { action: 'remove', id: 9 }))
  assert.equal(removed.action, 'remove')
  assert.equal(removed.id, 9)
  assert.deepEqual(store.links(), [])

  store.undo()
  assert.equal(store.getLink(9)?.id, 9, '撤销删除必须恢复定义')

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
  const store = StructModelStore.open(badDocument, { mode: 'editable' }).store
  const brokenService: StructEditService = {
    document: () => store.snapshot(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  const issues = failedIssues(
    linksRequest(brokenService, { action: 'create', link: { ...VALID_LINK } }),
  )
  assert.ok(codesOf(issues).includes('document-invalid'), `实际码：${codesOf(issues).join(', ')}`)
})

test('Link：求解进行中 edit() 抛错 → 400 并原样带出"与求解互斥"的文案，文档不变', () => {
  const document = baseDocument()
  const store = StructModelStore.from(document)
  const before = structuredClone(store.snapshot())
  const solvingService: StructEditService = {
    document: () => store.snapshot(),
    edit: () => {
      // 与 `StructAnalysisService.edit()` 同语义：求解进行中拒绝编辑。
      throw new Error('求解进行中，暂时不能编辑：等这次计算结束后再试。')
    },
  }
  const issues = failedIssues(
    linksRequest(solvingService, { action: 'create', link: { ...VALID_LINK } }),
  )
  assert.equal(issues[0]?.code, 'create-link-failed')
  assert.match(issues[0]?.message ?? '', /求解进行中/)
  assert.deepEqual(store.snapshot(), before, '被求解互斥挡下的请求不得改动文档')
})
