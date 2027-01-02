import assert from 'node:assert/strict'
import test from 'node:test'

import { defaultPreferences } from './preferences.ts'
import { buildReport } from './report.ts'
import type { ConcreteDesignResult } from './types.ts'

function sampleResult(overrides: Partial<ConcreteDesignResult> = {}): ConcreteDesignResult {
  return {
    documentGuid: 'doc-report-1234',
    inputHash: 'hash-report-1',
    generatedAt: '2026-01-01T00:00:00.000Z',
    preferences: defaultPreferences(),
    members: [],
    skippedMembers: [],
    summary: {
      memberCount: 1,
      checkedMemberCount: 0,
      stationCount: 0,
      combinationCount: 1,
      checkCount: 0,
      passCount: 0,
      failCount: 0,
      skipCount: 0,
      maxDc: null,
      maxDcMemberId: null,
      maxDcCombination: null,
      skippedMemberCount: 0,
      noResultMemberCount: 0,
      skipReasons: [],
    },
    combinations: ['C1'],
    systemChecks: [],
    notes: ['GB 50010-2010 验算'],
    ...overrides,
  }
}

test('HTML 报告：包含整根跳过的构件清单并对名称与原因做 HTML 转义', () => {
  const result = sampleResult({
    skippedMembers: [
      {
        memberId: 12,
        name: 'KL-1 <script>alert(1)</script> & "A"',
        reason: '非矩形截面 <圆形> & \'不支持\'',
      },
    ],
    summary: {
      ...sampleResult().summary,
      skippedMemberCount: 1,
    },
  })

  const html = buildReport(result, 'html')
  assert.equal(html.format, 'html')
  assert.match(html.content, /<h2>4 整根跳过的构件<\/h2>/)
  assert.match(html.content, /<h2>5 依据与限制<\/h2>/)
  assert.ok(
    html.content.includes(
      '<li>构件 #12 KL-1 &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;A&quot;：非矩形截面 &lt;圆形&gt; &amp; &#39;不支持&#39;</li>',
    ),
    '跳过构件名称与原因必须经 escapeHtml 转义后写入 HTML 报告',
  )
  assert.equal(html.content.includes('<script>'), false, '原始 <script> 标签不得出现在 HTML 报告中')
})

test('HTML 报告：无跳过构件时省略整根跳过章节，依据与限制保持第 4 节', () => {
  const html = buildReport(sampleResult(), 'html')
  assert.equal(html.content.includes('整根跳过的构件'), false)
  assert.match(html.content, /<h2>4 依据与限制<\/h2>/)
})
