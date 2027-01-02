import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  CoordinateMemberV8,
  DocumentV8CoordinateSource,
  Group,
  JsonValue,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { handleMultistoryHttp } from './http.ts'
import { storeyEditRequest, storeyListRequest } from './service.ts'
import { MULTISTORY_TOOL_NAMES, multistoryTools } from './tools.ts'

function blankDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  const document: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '多高层服务测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1000,
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
  return documentV8FromCoordinates(document).document
}

function frame(id: number, points: readonly Point3[], groupIds?: readonly number[]): CoordinateMemberV8 {
  return { id, kind: 'frame', points, ...(groupIds === undefined ? {} : { groupIds }) }
}

function explicitGroup(id: number, name: string, attributes: Record<string, JsonValue> = {}): Group {
  return {
    id,
    kind: 'selection',
    name,
    membership: 'explicit',
    attributes: { ...attributes },
  }
}

function setup(doc: ProjectDocumentV8 = baseDoc()): {
  store: StructModelStore
  service: StructAnalysisService
} {
  // 夹具故意省掉截面定义（本测试只验证楼层编辑，不做派生）；用 editable 打开允许编辑。
  const store = StructModelStore.open(doc, { mode: 'editable' }).store
  const service = {
    document: () => store.documentV8(),
    edit: (mutate: (value: StructModelStore) => void) => {
      mutate(store)
    },
    derivedModel: () => undefined,
    result: () => undefined,
    analysisBlocked: () => false,
    stale: false,
  } as unknown as StructAnalysisService
  return { store, service }
}

function baseDoc(): ProjectDocumentV8 {
  return blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 4]], [11]),
      frame(2, [[2, 0, 0], [2, 0, 4]], [11]),
      frame(3, [[10, 0, 0], [10, 0, 4]], [12]),
    ],
    groups: [
      explicitGroup(11, '选择组 A', { color: '#4CC2FF' }),
      explicitGroup(12, '选择组 B', { storey: { elevation: 0, height: 4, tower: 'T2' } }),
      {
        id: 13,
        kind: 'storey',
        name: '规则层',
        attributes: { elevation: 0, height: 4 },
      },
    ],
  })
}

/* ─────────────────────────── set / clear ─────────────────────────── */

test('set：写入 attributes.storey，保留原 kind/name/color/成员；一步撤销回到原样', () => {
  const { store, service } = setup()
  const before = store.documentV8()
  const outcome = storeyEditRequest(service, {
    action: 'set',
    assignments: [{ groupId: 11, elevation: 1.5, height: 3.6, tower: ' T1 ', order: 2 }],
  })
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  if (!outcome.ok) return
  assert.equal(outcome.updated, 1)
  const group = store.getGroupV8(11)
  assert.equal(group?.kind, 'selection')
  assert.equal(group?.name, '选择组 A')
  assert.equal(group?.membership, 'explicit')
  assert.deepEqual(group?.attributes['color'], '#4CC2FF')
  assert.deepEqual(group?.attributes['storey'], {
    elevation: 1.5,
    height: 3.6,
    tower: 'T1',
    order: 2,
  })
  assert.deepEqual(outcome.storeys.map((item) => item.groupId), [11, 12, 13])

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8().groups, before.groups)
})

test('list：未指定 attributes.storey 的显式编组仍按显式语义返回成员/节点与建议几何', () => {
  const { service } = setup()
  const listed = storeyListRequest(service)
  assert.equal(listed.ok, true)
  if (!listed.ok) return
  const unassigned = listed.explicitGroups.find((entry) => entry.groupId === 11)
  assert.ok(unassigned)
  assert.equal(unassigned.storey, null)
  assert.equal(unassigned.storeyError, null)
  assert.equal(unassigned.memberCount, 2, '两个 frame 成员必须计入（不能走规则公式返回空）')
  assert.deepEqual(unassigned.memberIds, [1, 2])
  assert.deepEqual(unassigned.linkIds, [])
  assert.equal(unassigned.jointCount, 4)
  assert.deepEqual(unassigned.suggested, { elevation: 0, height: 4 })
})

test('list：显式编组的 link 成员单列到 linkIds，memberIds 只放非 link 构件', () => {
  const doc = blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 4]], [11]),
      {
        id: 2,
        kind: 'link',
        points: [[5, 0, 0], [5, 0, 4]],
        linkPropertyId: 'linkprop-1',
        groupIds: [11],
      },
    ],
    linkProperties: [
      {
        id: 'linkprop-1',
        name: '连接 1',
        type: 'linear',
        directions: { U1: { effectiveStiffness: 1 }, U2: { effectiveStiffness: 1 } },
      },
    ],
    groups: [explicitGroup(11, '含连接', {})],
  })
  const { service } = setup(doc)
  const listed = storeyListRequest(service)
  assert.equal(listed.ok, true)
  if (!listed.ok) return
  const entry = listed.explicitGroups.find((candidate) => candidate.groupId === 11)
  assert.ok(entry)
  assert.deepEqual(entry.memberIds, [1])
  assert.deepEqual(entry.linkIds, [2])
  assert.equal(entry.memberCount, 2, '成员总数仍包含 link')
  assert.ok(entry.jointCount >= 4, '节点集合包含 link 两端')
})

test('clear：只删除 attributes.storey；成员、颜色、组名全部无损保留', () => {
  const { store, service } = setup()
  const outcome = storeyEditRequest(service, {
    action: 'set',
    assignments: [{ groupId: 12, clear: true }],
  })
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  if (!outcome.ok) return
  const group = store.getGroupV8(12)
  assert.equal(Object.hasOwn(group?.attributes ?? {}, 'storey'), false)
  assert.equal(group?.name, '选择组 B')
  assert.equal(group?.kind, 'selection')
  assert.deepEqual(store.membersV8().find((member) => member.id === 3)?.groupIds, [12])
})

test('set：批量更新在单个事务里，一次撤销全部回退', () => {
  const { store, service } = setup()
  const before = store.documentV8()
  const outcome = storeyEditRequest(service, {
    action: 'set',
    assignments: [
      { groupId: 11, elevation: 0, height: 4 },
      { groupId: 12, clear: true },
    ],
  })
  assert.equal(outcome.ok, true)
  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8().groups, before.groups)
})

test('set：非法输入一次列全，不写文档（未知组 / 规则组 / 坏属性 / 重复 / clear 冲突）', () => {
  for (const [label, assignments, pattern] of [
    ['未知 groupId', [{ groupId: 999, elevation: 0, height: 4 }], /不在当前文档/],
    ['规则楼层组', [{ groupId: 13, elevation: 0, height: 4 }], /不是显式编组/],
    ['缺标高', [{ groupId: 11, height: 4 }], /elevation/],
    ['负层高', [{ groupId: 11, elevation: 0, height: -1 }], /height=-1/],
    [
      '重复 groupId',
      [
        { groupId: 11, elevation: 0, height: 4 },
        { groupId: 11, elevation: 1, height: 4 },
      ],
      /出现多次/,
    ],
    [
      'clear 与属性冲突',
      [{ groupId: 11, elevation: 0, height: 4, clear: true }],
      /clear:true/,
    ],
  ] as const) {
    const { store, service } = setup()
    const before = store.documentV8()
    const outcome = storeyEditRequest(service, { action: 'set', assignments })
    assert.equal(outcome.ok, false, `${label} 应被拒绝`)
    if (!outcome.ok) {
      assert.ok(
        outcome.issues.some((issue) => pattern.test(issue.message)),
        `${label} 原因应匹配 ${pattern}，实际：${outcome.issues.map((issue) => issue.message).join(' | ')}`,
      )
    }
    assert.deepEqual(store.documentV8(), before, `${label} 失败不得改文档`)
  }
})

/* ─────────────────────────── propose ─────────────────────────── */

test('propose：创建显式楼层编组（成员 groupIds + jointIds + attributes.storey），一步撤销全回退', () => {
  const doc = blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 4]]),
      frame(2, [[2, 0, 0], [2, 0, 4]]),
      frame(3, [[0, 0, 4], [2, 0, 4]]),
      frame(4, [[0, 0, 4], [0, 0, 8]]),
    ],
  })
  const { store, service } = setup(doc)
  const before = store.documentV8()
  const outcome = storeyEditRequest(service, {
    action: 'propose',
    tower: 'T1',
    namePrefix: '主楼-',
  })
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  if (!outcome.ok) return
  assert.equal(outcome.action, 'propose')
  assert.equal(outcome.created, 3)
  const after = store.documentV8()
  const created = after.groups.filter((group) => group.membership === 'explicit')
  assert.equal(created.length, 3)
  for (const group of created) {
    assert.equal(group.kind, 'storey')
    assert.equal(group.membership, 'explicit')
    assert.ok(group.name.startsWith('主楼-'))
    const storey = group.attributes['storey'] as Record<string, unknown>
    assert.equal(storey['tower'], 'T1')
    assert.ok(typeof storey['elevation'] === 'number')
    assert.ok(typeof storey['height'] === 'number')
  }
  assert.deepEqual(
    created.map((group) => group.name),
    ['主楼-1层', '主楼-2层', '主楼-3层'],
  )
  // 首层柱在 1 层组里；节点成员也写进组侧 jointIds。
  const first = created[0]
  assert.ok(first)
  assert.deepEqual(store.membersV8().find((member) => member.id === 1)?.groupIds, [first.id])
  assert.ok((first.jointIds ?? []).length >= 2)

  const listed = storeyListRequest(service)
  assert.equal(listed.ok, true)
  if (listed.ok) {
    assert.equal(listed.storeys.length, 3)
    assert.equal(listed.explicitGroups.length, 3)
  }

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8().groups, before.groups)
  for (const member of store.membersV8()) assert.equal(member.groupIds, undefined)
})

test('propose dryRun：只返回方案预览，不写文档、不改变成员关系', () => {
  const { store, service } = setup()
  const before = store.documentV8()
  const outcome = storeyEditRequest(service, {
    action: 'propose',
    tower: 'T1',
    dryRun: true,
  })
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  if (!outcome.ok) return
  assert.equal(outcome.created, 0)
  assert.equal(outcome.preview?.length, 2)
  assert.deepEqual(store.documentV8(), before)
})

test('propose：非法容差 / 无文档 / 非对象请求给出可操作错误', () => {
  const { service } = setup()
  const badTolerance = storeyEditRequest(service, { action: 'propose', tolerance: -1 })
  assert.equal(badTolerance.ok, false)
  if (!badTolerance.ok) assert.match(badTolerance.issues[0]?.message ?? '', /tolerance/)

  const badAction = storeyEditRequest(service, { action: 'nope' })
  assert.equal(badAction.ok, false)
  if (!badAction.ok) assert.match(badAction.issues[0]?.message ?? '', /action/)

  const noDocument = storeyEditRequest(
    {
      document: () => {
        throw new Error('还没有打开文档')
      },
    } as unknown as StructAnalysisService,
    { action: 'propose' },
  )
  assert.equal(noDocument.ok, false)
  if (!noDocument.ok) assert.match(noDocument.issues[0]?.message ?? '', /没有打开/)
})

/* ─────────────────────────── HTTP 契约 ─────────────────────────── */

function jsonOf(result: { readonly status: number } & object): unknown {
  assert.ok('json' in result, '测试只断言 JSON 响应')
  return (result as { readonly json: unknown }).json
}


test('HTTP GET /storeys：返回楼层编组与全部显式编组；POST /storeys 写入并返回最新清单', async () => {
  const { service } = setup()
  const search = new URLSearchParams()
  const list = await handleMultistoryHttp(() => service, {
    method: 'GET',
    pathname: '/api/struct/multistory/storeys',
    search,
    body: undefined,
  })
  assert.equal(list.status, 200)
  const listJson = jsonOf(list) as {
    ok: boolean
    storeys: { groupId: number }[]
    explicitGroups: {
      groupId: number
      storey: unknown
      storeyError: string | null
      memberCount: number
      jointCount: number
      memberIds: number[]
      linkIds: number[]
      suggested: unknown
    }[]
  }
  assert.equal(listJson.ok, true)
  assert.deepEqual(listJson.storeys.map((item) => item.groupId), [12, 13])
  assert.deepEqual(listJson.explicitGroups.map((item) => item.groupId), [11, 12])
  const unassigned = listJson.explicitGroups.find((item) => item.groupId === 11)
  assert.equal(unassigned?.storey, null)
  assert.equal(unassigned?.storeyError, null)
  assert.equal(unassigned?.memberCount, 2)
  assert.deepEqual(unassigned?.memberIds, [1, 2])
  assert.deepEqual(unassigned?.linkIds, [])
  assert.equal(unassigned?.jointCount, 4)
  assert.deepEqual(unassigned?.suggested, { elevation: 0, height: 4 })

  const post = await handleMultistoryHttp(() => service, {
    method: 'POST',
    pathname: '/api/struct/multistory/storeys',
    search,
    body: { action: 'set', assignments: [{ groupId: 11, elevation: 0, height: 4 }] },
  })
  assert.equal(post.status, 200)
  const postJson = jsonOf(post) as { ok: boolean; updated: number; storeys: { groupId: number }[] }
  assert.equal(postJson.ok, true)
  assert.equal(postJson.updated, 1)
  assert.deepEqual(postJson.storeys.map((item) => item.groupId), [11, 12, 13])
})

test('HTTP 错误：锁定/求解不在此层（宿主包装）；这里校验 400 / 405 / 404 与畸形请求不抛', async () => {
  const { service } = setup()
  const search = new URLSearchParams()
  const invalid = await handleMultistoryHttp(() => service, {
    method: 'POST',
    pathname: '/api/struct/multistory/storeys',
    search,
    body: { action: 'set', assignments: 'nope' },
  })
  assert.equal(invalid.status, 400)
  assert.equal((jsonOf(invalid) as { ok: boolean }).ok, false)

  const method = await handleMultistoryHttp(() => service, {
    method: 'DELETE',
    pathname: '/api/struct/multistory/storeys',
    search,
    body: undefined,
  })
  assert.equal(method.status, 405)

  const unknown = await handleMultistoryHttp(() => service, {
    method: 'GET',
    pathname: '/api/struct/multistory/unknown',
    search,
    body: undefined,
  })
  assert.equal(unknown.status, 404)

  const missingWorkbench = await handleMultistoryHttp(() => undefined, {
    method: 'GET',
    pathname: '/api/struct/multistory/storeys',
    search,
    body: undefined,
  })
  assert.equal(missingWorkbench.status, 503)
  assert.equal((jsonOf(missingWorkbench) as { ok: boolean }).ok, false)
})

test('HTTP GET /metrics：返回结构化报告；format=csv 返回同源 CSV 文本', async () => {
  const { service } = setup()
  const metrics = await handleMultistoryHttp(() => service, {
    method: 'GET',
    pathname: '/api/struct/multistory/metrics',
    search: new URLSearchParams(),
    body: undefined,
  })
  assert.equal(metrics.status, 200)
  const json = jsonOf(metrics) as {
    ok: boolean
    stale: boolean
    report: { storeys: unknown[]; cases: unknown[]; notes: string[] }
  }
  assert.equal(json.ok, true)
  assert.equal(json.stale, false)
  assert.equal(json.report.storeys.length, 2)
  assert.equal(json.report.cases.length, 0)
  assert.match(json.report.notes.join(' '), /没有任何工况/)

  const csv = await handleMultistoryHttp(() => service, {
    method: 'GET',
    pathname: '/api/struct/multistory/metrics',
    search: new URLSearchParams('format=csv'),
    body: undefined,
  })
  assert.equal(csv.status, 200)
  assert.equal(typeof (jsonOf(csv) as { csv?: unknown }).csv, 'string')
  assert.ok((jsonOf(csv) as { csv: string }).csv.startsWith('\uFEFF塔号,楼层'))
})

/* ─────────────────────────── AI 工具 ─────────────────────────── */

test('AI 工具：四条工具按稳定名/影响面注册，读写同一份服务请求', async () => {
  const { service } = setup()
  const tools = multistoryTools({ analysis: () => service })
  assert.deepEqual(
    tools.map((tool) => ({ name: tool.name, impact: tool.impact })),
    [
      { name: MULTISTORY_TOOL_NAMES.listStoreys, impact: 'read' },
      { name: MULTISTORY_TOOL_NAMES.setStoreyGroups, impact: 'reversible' },
      { name: MULTISTORY_TOOL_NAMES.proposeStoreys, impact: 'reversible' },
      { name: MULTISTORY_TOOL_NAMES.storeyMetrics, impact: 'read' },
    ],
  )
  assert.deepEqual(Object.values(MULTISTORY_TOOL_NAMES), [
    'struct.list_storeys',
    'struct.set_storey_groups',
    'struct.propose_storeys',
    'struct.storey_metrics',
  ])
  const execution = { callId: 'call-1', caller: 'agent' as const }
  const listed = await tools[0]!.execute({}, execution)
  assert.equal((listed as { ok: boolean }).ok, true)
  assert.equal((listed as { count: number }).count, 2)

  const set = await tools[1]!.execute(
    { assignments: [{ groupId: 11, elevation: 0, height: 4 }] },
    execution,
  )
  assert.equal((set as { ok: boolean }).ok, true)
  assert.equal((set as { updated: number }).updated, 1)

  const metrics = await tools[3]!.execute({ format: 'csv' }, execution)
  const metricsBody = metrics as { ok: boolean; csv?: string; report: { notes: string[] } }
  assert.equal(metricsBody.ok, true)
  assert.ok(typeof metricsBody.csv === 'string')
  assert.match(metricsBody.report.notes.join(' '), /没有任何工况/)

  const noWorkbench = multistoryTools({ analysis: () => undefined })
  const failed = await noWorkbench[0]!.execute({}, execution)
  assert.equal((failed as { ok: boolean }).ok, false)
  assert.match(
    (failed as { issues: { message: string }[] }).issues[0]?.message ?? '',
    /没有结构工作台/,
  )
})
