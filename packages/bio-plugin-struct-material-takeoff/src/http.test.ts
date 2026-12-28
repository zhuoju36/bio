import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentV8CoordinateSource,
  FrameSection,
  Joint,
  ProjectDocumentV8,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'
import type { HttpRouteRequest, HttpRouteResponse } from '@building-in-one/bio-sdk'

import {
  MATERIAL_TAKEOFF_ENDPOINT,
  createMaterialTakeoffHttpRoute,
  handleMaterialTakeoffHttp,
} from './http.ts'
import type { MaterialTakeoffAnalysisPort } from './takeoff.ts'

const NOW = '2026-12-28T00:00:00.000Z'

function blankDoc(): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: 'HTTP 材料统计测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    members: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return documentV8FromCoordinates(source).document
}

function demoDoc(): ProjectDocumentV8 {
  const concrete: StructMaterial = {
    id: 'mat-c',
    name: 'C30',
    kind: 'concrete',
    elastic: { E: 30_000_000, nu: 0.2, density: 25 },
  }
  const steel: StructMaterial = {
    id: 'mat-s',
    name: 'Q355',
    kind: 'steel',
    elastic: { E: 206_000_000, nu: 0.3, density: 78.5 },
  }
  const frame: FrameSection = {
    id: 'sec-1',
    name: '梁 200×400',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-c', shape: 'rect', width: 0.2, height: 0.4 }],
  }
  const joints: readonly Joint[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [6, 0, 0] },
    { id: 3, coords: [0, 2, 0] },
    { id: 4, coords: [2, 2, 0] },
  ]
  const base = blankDoc()
  return {
    ...base,
    materials: [concrete, steel],
    frameSections: [frame],
    groups: [
      { id: 11, kind: 'selection', name: '层1', membership: 'explicit', attributes: {} },
      { id: 12, kind: 'selection', name: '层2', membership: 'explicit', attributes: {} },
    ],
    joints,
    nextJointId: 5,
    nextId: 10,
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1', groupIds: [11, 12] },
      { id: 2, kind: 'frame', joints: [3, 4], sectionId: 'sec-1', groupIds: [12] },
    ],
  }
}

function analysisOf(doc: ProjectDocumentV8): MaterialTakeoffAnalysisPort {
  return {
    document: () => doc,
    revision: () => 3,
  }
}

function request(search = '', options: { method?: string; pathname?: string } = {}): HttpRouteRequest {
  return {
    method: options.method ?? 'GET',
    pathname: options.pathname ?? MATERIAL_TAKEOFF_ENDPOINT,
    search: new URLSearchParams(search),
    body: undefined,
  }
}

function jsonOf(response: HttpRouteResponse): Record<string, unknown> {
  assert.ok('json' in response, '期望 JSON 响应')
  assert.equal(typeof response.json, 'object')
  return response.json as Record<string, unknown>
}

function issuesOf(body: Record<string, unknown>): readonly { code: string; field: string; message: string }[] {
  return Array.isArray(body.issues)
    ? (body.issues as { code: string; field: string; message: string }[])
    : []
}

test('HTTP 路由描述符与 JSON 汇总/明细查询：同一派生、可选 view、不要求求解', () => {
  const descriptor = createMaterialTakeoffHttpRoute(() => analysisOf(demoDoc()), {
    now: () => NOW,
  })
  assert.deepEqual(descriptor.prefixes, [MATERIAL_TAKEOFF_ENDPOINT])

  const both = handleMaterialTakeoffHttp(analysisOf(demoDoc()), request(), { now: () => NOW })
  assert.equal(both.status, 200)
  const bothBody = jsonOf(both)
  assert.equal(bothBody['ok'], true)
  assert.equal(bothBody['format'], 'json')
  assert.equal(bothBody['view'], 'both')
  assert.equal(Array.isArray(bothBody['summary']), true)
  assert.equal(Array.isArray(bothBody['details']), true)
  assert.equal((bothBody['summary'] as unknown[]).length, 1)
  assert.equal((bothBody['details'] as unknown[]).length, 2)
  assert.equal((bothBody['meta'] as Record<string, unknown>)['generatedAt'], NOW)
  assert.equal((bothBody['meta'] as Record<string, unknown>)['revision'], 3)
  assert.equal((bothBody['meta'] as Record<string, unknown>)['documentName'], 'HTTP 材料统计测试')
  assert.deepEqual(bothBody['total'], { summary: 1, details: 2 })
  assert.equal(Array.isArray(bothBody['facets']), false)
  assert.equal(typeof bothBody['facets'], 'object')

  const summaryOnly = jsonOf(
    handleMaterialTakeoffHttp(analysisOf(demoDoc()), request('view=summary'), { now: () => NOW }),
  )
  assert.equal(Array.isArray(summaryOnly['summary']), true)
  assert.equal('details' in summaryOnly, false)
  const detailsOnly = jsonOf(
    handleMaterialTakeoffHttp(analysisOf(demoDoc()), request('view=detail'), { now: () => NOW }),
  )
  assert.equal(Array.isArray(detailsOnly['details']), true)
  assert.equal('summary' in detailsOnly, false)

  // 即使假服务声称正在求解 / 锁定，也不能读它、不能返回 409。
  const busy: MaterialTakeoffAnalysisPort & { solving?: boolean } = {
    ...analysisOf(demoDoc()),
    solving: true,
  }
  const busyResponse = handleMaterialTakeoffHttp(busy, request(), { now: () => NOW })
  assert.equal(busyResponse.status, 200)
})

test('HTTP 过滤：构件种类 / 材料种类 / 截面 / 单组；无效过滤参数返回可读 400', () => {
  const group11 = jsonOf(
    handleMaterialTakeoffHttp(analysisOf(demoDoc()), request('groupId=11'), { now: () => NOW }),
  )
  assert.equal((group11['details'] as unknown[]).length, 1, '组 11 只有构件 1')
  assert.equal(
    (group11['meta'] as { filters?: { groupId?: number } }).filters?.groupId,
    11,
  )

  const group12 = jsonOf(
    handleMaterialTakeoffHttp(analysisOf(demoDoc()), request('groupId=12&materialKind=concrete'), {
      now: () => NOW,
    }),
  )
  assert.equal((group12['details'] as unknown[]).length, 2)

  const noMatch = jsonOf(
    handleMaterialTakeoffHttp(analysisOf(demoDoc()), request('memberKind=surface'), {
      now: () => NOW,
    }),
  )
  assert.equal((noMatch['details'] as unknown[]).length, 0)
  assert.equal((noMatch['summary'] as unknown[]).length, 0)

  const invalidMemberKind = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('memberKind=beam'),
    { now: () => NOW },
  )
  assert.equal(invalidMemberKind.status, 400)
  const invalidBody = jsonOf(invalidMemberKind)
  assert.equal(invalidBody['ok'], false)
  assert.equal(issuesOf(invalidBody)[0]?.field, 'memberKind')
  assert.equal((invalidBody['error'] as { code?: string }).code, 'material-takeoff-filter-invalid')

  const invalidGroup = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('groupId=abc'),
    { now: () => NOW },
  )
  assert.equal(invalidGroup.status, 400)
  assert.equal(issuesOf(jsonOf(invalidGroup))[0]?.field, 'groupId')

  const unknownGroup = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('groupId=99'),
    { now: () => NOW },
  )
  assert.equal(unknownGroup.status, 400)
  assert.equal(issuesOf(jsonOf(unknownGroup))[0]?.field, 'groupId')

  const unknownSection = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('sectionId=sec-missing'),
    { now: () => NOW },
  )
  assert.equal(unknownSection.status, 400)
  assert.equal(issuesOf(jsonOf(unknownSection))[0]?.field, 'sectionId')

  const invalidFormat = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('format=xml'),
    { now: () => NOW },
  )
  assert.equal(invalidFormat.status, 400)
  assert.equal(issuesOf(jsonOf(invalidFormat))[0]?.field, 'format')

  const invalidView = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('view=everything'),
    { now: () => NOW },
  )
  assert.equal(invalidView.status, 400)
  assert.equal(issuesOf(jsonOf(invalidView))[0]?.field, 'view')
})

test('HTTP CSV：UTF-8 BOM + 当前视图/过滤/范围元数据；detail 视图与文件名', () => {
  const response = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('format=csv&memberKind=frame&groupId=12'),
    { now: () => NOW },
  )
  assert.equal(response.status, 200)
  assert.ok('binary' in response, 'format=csv 返回 CSV 字节')
  if (!('binary' in response)) return
  assert.equal(response.headers?.['content-type'], 'text/csv; charset=utf-8')
  assert.equal(
    response.headers?.['content-disposition'],
    'attachment; filename="material-takeoff-summary.csv"',
  )
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(response.binary)
  assert.equal(text.charCodeAt(0), 0xfeff)
  assert.ok(text.includes('# 按材料汇总'))
  assert.match(text, /过滤条件,构件种类=frame；组=12/)
  assert.ok(text.includes('纳入口径'))
  assert.ok(text.includes('排除口径'))
  assert.ok(text.includes('C30'))
  assert.ok(text.includes('Q355') === false, '按 frame 过滤后汇总不应出现钢材行')
  assert.equal(response.binary[0], 0xef)
  assert.equal(response.binary[1], 0xbb)
  assert.equal(response.binary[2], 0xbf)

  const details = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('format=csv&view=details'),
    { now: () => NOW },
  )
  assert.ok('binary' in details)
  if (!('binary' in details)) return
  assert.equal(
    details.headers?.['content-disposition'],
    'attachment; filename="material-takeoff-details.csv"',
  )
  assert.ok(new TextDecoder('utf-8').decode(details.binary).includes('# 按构件明细'))

  // view=both 的 CSV 以汇总视图导出（与界面 "当前视图" 缺省口径一致）。
  const bothCsv = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('format=csv&view=both'),
    { now: () => NOW },
  )
  assert.ok('binary' in bothCsv)
  if ('binary' in bothCsv) {
    assert.equal(
      bothCsv.headers?.['content-disposition'],
      'attachment; filename="material-takeoff-summary.csv"',
    )
  }
})

test('HTTP 错误：无工作台 503、无文档 400、方法 405、未知路径 404', () => {
  const noWorkbench = handleMaterialTakeoffHttp(undefined, request(), { now: () => NOW })
  assert.equal(noWorkbench.status, 503)
  const noWorkbenchBody = jsonOf(noWorkbench)
  assert.equal(issuesOf(noWorkbenchBody)[0]?.code, 'capability-missing')

  const noDocument = handleMaterialTakeoffHttp(
    {
      document() {
        throw new Error('尚未打开项目文档。')
      },
    },
    request(),
    { now: () => NOW },
  )
  assert.equal(noDocument.status, 400)
  assert.equal(issuesOf(jsonOf(noDocument))[0]?.code, 'material-takeoff-no-document')

  const post = handleMaterialTakeoffHttp(analysisOf(demoDoc()), request('', { method: 'POST' }), {
    now: () => NOW,
  })
  assert.equal(post.status, 405)
  assert.equal((jsonOf(post)['error'] as { code?: string }).code, 'method-not-allowed')

  const notFound = handleMaterialTakeoffHttp(
    analysisOf(demoDoc()),
    request('', { pathname: '/api/struct/other' }),
    { now: () => NOW },
  )
  assert.equal(notFound.status, 404)
  assert.equal((jsonOf(notFound)['error'] as { code?: string }).code, 'route-not-found')
})
