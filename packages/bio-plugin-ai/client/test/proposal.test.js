/**
 * 提案卡文案的纯逻辑（P7.5）：无参调用不再出现"（这次调用没有参数）"，
 * 影响文案优先用工具 preview 的 impactText。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { impactText, summarizeProposal } from '../proposal.js'

test('无参数提案：不再显示"（这次调用没有参数）"，只保留影响面', () => {
  const summary = summarizeProposal({ arguments: {}, impact: 'reversible' })
  const text = summary.rows.map((row) => `${row.label}=${row.value}`).join('|')
  assert.doesNotMatch(text, /没有参数/)
  assert.ok(summary.rows.some((row) => row.label === '影响'))
  assert.equal(summary.rows.some((row) => row.label === '字段'), false)
})

test('影响文案：普通写调用用工具 preview 提供的 impactText（不是固定句）', () => {
  const summary = summarizeProposal({
    arguments: { dx: 0, dy: 0, dz: 1 },
    impact: 'reversible',
    impactText: '将平移 2 个构件（Δt = (0, 0, 1) m）；一条命令 = 一步撤销',
  })
  const impact = summary.rows.find((row) => row.label === '影响')
  assert.equal(impact?.value, '将平移 2 个构件（Δt = (0, 0, 1) m）；一条命令 = 一步撤销')
  assert.notEqual(impact?.value, impactText('reversible'))
})

test('影响文案：没有 preview 时仍按影响面给默认句（只读 / 可逆 / 不可逆各一句）', () => {
  const reversible = summarizeProposal({ arguments: { id: 1 }, impact: 'reversible' })
  assert.equal(reversible.rows.find((row) => row.label === '影响')?.value, impactText('reversible'))
  const irreversible = summarizeProposal({ arguments: { path: 'a.csv' }, impact: 'irreversible' })
  assert.equal(irreversible.rows.find((row) => row.label === '影响')?.value, impactText('irreversible'))
})
