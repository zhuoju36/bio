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
  solidIssuesFrom,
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

test('体块诊断：派生 warning 用 member 归属；模型级 solid-* 对任何体块可见', () => {
  const warnings = [
    {
      code: 'solid-rotational-dof-auto-constrained',
      severity: 'warning',
      message: '实体结点没有转动自由度，rx/ry/rz 被隐式固定。',
    },
    {
      code: 'solid-frame-connection-hinged',
      severity: 'warning',
      message: '实体与框架共结点按铰接。',
    },
    {
      code: 'solid-density-missing',
      severity: 'warning',
      member: 3,
      message: '构件 3 需要密度。',
    },
    {
      code: 'solid-density-missing',
      severity: 'warning',
      member: 99,
      message: '别的构件。',
    },
  ]
  // 模型级：选中任何体块都能读到（它们解释的是结果怎么读）。
  assert.deepEqual(
    solidIssuesOf(warnings, 1).map((issue) => issue.code),
    ['solid-rotational-dof-auto-constrained', 'solid-frame-connection-hinged'],
  )
  // 构件级：只认 member。
  assert.deepEqual(
    solidIssuesOf(warnings, 3).map((issue) => issue.code),
    [
      'solid-rotational-dof-auto-constrained',
      'solid-frame-connection-hinged',
      'solid-density-missing',
    ],
  )
  assert.equal(
    solidIssuesOf(warnings, 99).some((issue) => issue.message === '别的构件。'),
    true,
  )
})

test('体块诊断：两处来源合并去重（同一 code + 原文只显示一次）', () => {
  const shared = {
    code: 'solid-density-missing',
    severity: 'error',
    subject: 3,
    message: '缺密度',
  }
  const merged = solidIssuesFrom(
    [shared],
    [{ ...shared, subject: undefined, member: 3 }, { ...shared, subject: undefined, member: 3 }],
    3,
  )
  assert.equal(merged.length, 1)
  assert.equal(merged[0].message, '缺密度')
  assert.deepEqual(solidIssuesFrom(null, null, 3), [])
})
