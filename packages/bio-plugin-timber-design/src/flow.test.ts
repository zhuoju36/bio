import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { TimberDesignService } from './service.ts'
import { fakeAnalysis } from './test-support.ts'

test('验算流程图：输入 → 内力 → 判据 → 控制 → 结论；柱压弯路径与梁挠度路径', () => {
  const service = new TimberDesignService({
    analysis: fakeAnalysis(),
    dataDir: mkdtempSync(join(tmpdir(), 'bio-timber-flow-')),
  })
  service.run()

  const column = service.detail(1)
  assert.ok(column.flow !== null)
  const columnIds = column.flow.nodes.map((node) => node.id)
  assert.ok(columnIds.includes('input'))
  assert.ok(columnIds.includes('forces'))
  assert.ok(columnIds.includes('check:gb50005-2017.5.3.2-1'))
  assert.ok(columnIds.includes('control'))
  assert.ok(columnIds.includes('conclusion'))
  assert.ok(column.flow.path.includes('check:gb50005-2017.5.3.2-1'))
  // 控制判据节点处于激活路径；结论与 D/C 一致。
  const conclusion = column.flow.nodes.find((node) => node.id === 'conclusion')
  assert.ok(conclusion !== undefined)
  assert.equal(conclusion.status, 'pass')

  const beam = service.detail(2)
  assert.ok(beam.flow !== null)
  assert.ok(beam.flow.nodes.some((node) => node.id === 'check:gb50005-2017.5.2.9'))
  // 梁控制项是 C2 的挠度：组合应为 C2，且流程图包含构件级判据节点。
  assert.equal(beam.flow.combination, 'C2')
  assert.ok(beam.flow.path.includes('check:gb50005-2017.5.2.9'))
})
