import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { TimberDesignService } from './service.ts'
import { fakeAnalysis } from './test-support.ts'
import { timberTools } from './tools.ts'

test('AI 工具表：只读/参数编辑，**不含运行验算**', () => {
  const service = new TimberDesignService({
    analysis: fakeAnalysis(),
    dataDir: mkdtempSync(join(tmpdir(), 'bio-timber-tools-')),
  })
  const tools = timberTools({ service })
  const names = tools.map((tool) => tool.name)
  assert.ok(names.includes('timber.get_state'))
  assert.ok(names.includes('timber.query_results'))
  assert.ok(names.includes('timber.get_report'))
  assert.ok(names.includes('timber.update_preferences'))
  assert.ok(names.includes('timber.save_design_group'))
  assert.ok(names.includes('timber.set_member_override'))
  assert.ok(names.includes('timber.list_supported'))
  for (const name of names) {
    assert.equal(/run|solve/i.test(name), false, `AI 工具不得触发求解/验算：${name}`)
  }
  const listSupported = tools.find((tool) => tool.name === 'timber.list_supported')
  assert.ok(listSupported !== undefined)
  const supported = listSupported.execute({}, undefined as never) as {
    grades: readonly string[]
    shapes: readonly string[]
    notSupported: readonly string[]
  }
  assert.deepEqual([...supported.grades], ['TC17', 'TC15', 'TC13', 'TC11'])
  assert.deepEqual([...supported.shapes], ['rect'])
  assert.ok(supported.notSupported.some((entry) => entry.includes('连接')))
})
