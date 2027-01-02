import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { HttpRouteRequest, HttpRouteResponse } from '@building-in-one/bio-sdk'
import type { MaterialTakeoffAnalysisPort } from '@building-in-one/bio-plugin-struct-material-takeoff'

import {
  QUANTITY_TAKEOFF_ENDPOINT,
  createQuantityTakeoffHttpRoute,
  handleQuantityTakeoffHttp,
} from './http.ts'
import { NOW, fixtureDoc } from './test-support.ts'

function analysisOf(): MaterialTakeoffAnalysisPort {
  const doc = fixtureDoc()
  return { document: () => doc, revision: () => 3 }
}

function request(search = '', options: { method?: string; pathname?: string } = {}): HttpRouteRequest {
  return {
    method: options.method ?? 'GET',
    pathname: options.pathname ?? QUANTITY_TAKEOFF_ENDPOINT,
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

test('HTTP 描述符与 JSON 查询：view=both/summary/details，同一派生数据与组过滤', () => {
  const descriptor = createQuantityTakeoffHttpRoute(() => analysisOf(), { now: () => NOW })
  assert.deepEqual(descriptor.prefixes, [QUANTITY_TAKEOFF_ENDPOINT])

  const both = handleQuantityTakeoffHttp(analysisOf(), request('groupId=1'), { now: () => NOW })
  assert.equal(both.status, 200)
  const bothBody = jsonOf(both)
  assert.equal(bothBody['ok'], true)
  assert.equal(bothBody['format'], 'json')
  assert.equal(bothBody['view'], 'both')
  const details = bothBody['details'] as { memberId: number; outerSurfaceArea: number; volume: number }[]
  const summary = bothBody['summary'] as { groupId: number; memberCount: number; outerSurfaceArea: number }[]
  assert.deepEqual(details.map((row) => row.memberId), [1, 2], '首层仅两个有效构件，缺截面的构件 #4 不进明细')
  assert.equal(summary.length, 1)
  assert.equal(summary[0]?.groupId, 1)
  assert.equal(summary[0]?.memberCount, 2)
  const totals = bothBody['totals'] as { memberCount: number; outerSurfaceArea: number; innerSurfaceArea: number }
  assert.equal(totals.memberCount, 2)
  const firstSummary = summary[0]
  assert.ok(firstSummary)
  assert.ok(Math.abs(totals.outerSurfaceArea - firstSummary.outerSurfaceArea) < 1e-9)
  assert.equal(totals.innerSurfaceArea, Math.PI * 0.18 * 2)
  assert.equal(Array.isArray(bothBody['skipped']), true)
  assert.equal((bothBody['skipped'] as { code: string }[]).some((item) => item.code === 'section-not-found'), true)
  const meta = bothBody['meta'] as { revision: number; generatedAt: string; filters: { groupId: number } }
  assert.equal(meta.revision, 3)
  assert.equal(meta.generatedAt, NOW)
  assert.equal(meta.filters.groupId, 1)

  const summaryOnly = jsonOf(handleQuantityTakeoffHttp(analysisOf(), request('view=summary'), { now: () => NOW }))
  assert.equal('summary' in summaryOnly, true)
  assert.equal('details' in summaryOnly, false)
  assert.equal((summaryOnly['summary'] as unknown[]).length, 2)

  const detailOnly = jsonOf(handleQuantityTakeoffHttp(analysisOf(), request('view=details'), { now: () => NOW }))
  assert.equal('summary' in detailOnly, false)
  assert.equal((detailOnly['details'] as unknown[]).length, 3, '全部有效构件：矩形、圆管、组合柱')
})

test('组合截面组：表面积不可用进入 skipped，但体积/重量仍返回', () => {
  const body = jsonOf(
    handleQuantityTakeoffHttp(analysisOf(), request('groupId=2'), { now: () => NOW }),
  )
  const details = body['details'] as { memberId: number; outerSurfaceArea: unknown; surfaceAreaAvailable: boolean; volume: number }[]
  assert.equal(details.length, 1)
  assert.equal(details[0]?.memberId, 3)
  assert.equal(details[0]?.outerSurfaceArea, null)
  assert.equal(details[0]?.surfaceAreaAvailable, false)
  assert.ok((details[0]?.volume ?? 0) > 0)
  const skipped = body['skipped'] as { code: string; memberId: number }[]
  assert.equal(skipped.some((item) => item.code === 'quantity-surface-unavailable' && item.memberId === 3), true)
  const totals = body['totals'] as { surfaceAreaAvailable: boolean; outerSurfaceArea: number; volume: number }
  assert.equal(totals.surfaceAreaAvailable, false)
  assert.equal(totals.outerSurfaceArea, 0, '不可用不能按 0 伪装成可用合计；有独立标志说明')
  assert.ok(totals.volume > 0)
})

test('HTTP CSV：BOM + CRLF + 正确文件名；view/format/groupId 非法与无文档返回可读错误', () => {
  const csvResponse = handleQuantityTakeoffHttp(
    analysisOf(),
    request('groupId=1&view=details&format=csv'),
    { now: () => NOW },
  )
  assert.equal(csvResponse.status, 200)
  assert.ok('binary' in csvResponse, 'CSV 应返回字节')
  assert.deepEqual([...csvResponse.binary.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM')
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csvResponse.binary)
  assert.equal(text.charCodeAt(0), 0xfeff, 'UTF-8 BOM')
  assert.match(text, /\r\n/)
  assert.match(csvResponse.headers?.['content-disposition'] ?? '', /quantity-takeoff-details\.csv/)
  assert.match(text, /# 按构件明细/)
  assert.match(text, /构件ID,构件名称,构件种类/)
  assert.match(text, /外表面积\(m²\),内表面积\(m²\)/)

  const summaryCsv = handleQuantityTakeoffHttp(
    analysisOf(),
    request('view=both&format=csv&groupId=1'),
    { now: () => NOW },
  )
  assert.match(summaryCsv.headers?.['content-disposition'] ?? '', /quantity-takeoff-summary\.csv/)
  assert.ok('binary' in summaryCsv, '汇总 CSV 应返回字节')
  assert.match(new TextDecoder().decode(summaryCsv.binary), /# 按组汇总/)

  const badGroup = handleQuantityTakeoffHttp(analysisOf(), request('groupId=abc'), { now: () => NOW })
  assert.equal(badGroup.status, 400)
  assert.equal(issuesOf(jsonOf(badGroup))[0]?.code, 'quantity-takeoff-filter-invalid')

  const missingGroup = handleQuantityTakeoffHttp(analysisOf(), request('groupId=999'), { now: () => NOW })
  assert.equal(missingGroup.status, 400)
  assert.equal(issuesOf(jsonOf(missingGroup))[0]?.field, 'groupId')

  const badView = handleQuantityTakeoffHttp(analysisOf(), request('view=members'), { now: () => NOW })
  assert.equal(badView.status, 400)
  const badFormat = handleQuantityTakeoffHttp(analysisOf(), request('format=xlsx'), { now: () => NOW })
  assert.equal(badFormat.status, 400)

  const post = handleQuantityTakeoffHttp(analysisOf(), request('', { method: 'POST' }), { now: () => NOW })
  assert.equal(post.status, 405)
  const wrongPath = handleQuantityTakeoffHttp(
    analysisOf(),
    request('', { pathname: '/api/struct/other' }),
    { now: () => NOW },
  )
  assert.equal(wrongPath.status, 404)

  const none = handleQuantityTakeoffHttp(undefined, request(), { now: () => NOW })
  assert.equal(none.status, 503)
  assert.equal(issuesOf(jsonOf(none))[0]?.code, 'capability-missing')
})
