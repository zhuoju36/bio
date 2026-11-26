/**
 * 体块诊断码的界面映射（P5.1）。
 *
 * 钉住的决策点：
 *  - `solid-*` / `member-vertices-*` 是体块专属前缀，其它码不冒充；
 *  - 已知码有人话名（随语言求值），未知码回退原始 code，不显示成 `undefined`；
 *  - 按构件筛诊断时只认 `subject === memberId`，畸形条目跳过而不是抛异常。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  SOLID_ISSUE_CODES,
  isKnownSolidIssueCode,
  isSolidIssueCode,
  solidIssueCodeLabel,
  solidIssueCodeText,
  solidIssuesOf,
} from '../solid-diagnostics.js'

test('体块诊断码：前缀识别与已知清单不把别的码认成体块', () => {
  assert.equal(isSolidIssueCode('solid-density-missing'), true)
  assert.equal(isSolidIssueCode('member-vertices-degenerate'), true)
  assert.equal(isSolidIssueCode('member-section-ignored'), false, '构件但非顶点问题不算体块')
  assert.equal(isSolidIssueCode('surface-behavior-invalid'), false)
  assert.equal(isSolidIssueCode(null), false)
  assert.equal(isSolidIssueCode(42), false)
  for (const code of SOLID_ISSUE_CODES) {
    assert.equal(isKnownSolidIssueCode(code), true, `${code} 应在已知清单里`)
  }
})

test('体块诊断码：已知码显示人话名，未知码回退原始 code', () => {
  assert.equal(
    solidIssueCodeLabel('solid-density-missing'),
    t('workbench.issue.code.solid-density-missing'),
  )
  assert.match(solidIssueCodeLabel('solid-density-missing'), /密度/)
  // 未知但前缀合法：不猜文案，显示原始 code。
  assert.equal(solidIssueCodeLabel('solid-future-code'), undefined)
  assert.equal(solidIssueCodeText('solid-future-code'), 'solid-future-code')
  assert.equal(
    solidIssueCodeText('solid-density-missing'),
    `solid-density-missing · ${t('workbench.issue.code.solid-density-missing')}`,
  )
  assert.equal(solidIssueCodeText(undefined), '')
})

test('体块诊断码：按构件筛选，畸形清单 / 条目跳过而不抛异常', () => {
  const issues = [
    { code: 'solid-density-missing', severity: 'error', subject: 3, message: '缺密度' },
    { code: 'member-vertices-degenerate', severity: 'warning', subject: 3, message: '退化' },
    { code: 'member-section-ignored', severity: 'warning', subject: 3, message: '不是体块' },
    { code: 'solid-analysis-unsupported', severity: 'error', subject: 4, message: '别的构件' },
    null,
    { code: 42, subject: 3 },
    { code: 'solid-density-missing', subject: '3' },
  ]
  const filtered = solidIssuesOf(issues, 3)
  assert.deepEqual(
    filtered.map((issue) => issue.code),
    ['solid-density-missing', 'member-vertices-degenerate'],
  )
  assert.equal(filtered[0].severity, 'error')
  assert.equal(filtered[1].severity, 'warning')
  assert.deepEqual(solidIssuesOf(undefined, 3), [])
  assert.deepEqual(solidIssuesOf(issues, Number.NaN), [])
  assert.deepEqual(solidIssuesOf(issues, '3'), [])
})
