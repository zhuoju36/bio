import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { TimberDesignService } from './service.ts'
import { fakeAnalysis, testRun } from './test-support.ts'

function makeService(options: { dir?: string; analysis?: ReturnType<typeof fakeAnalysis> } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'bio-timber-design-'))
  const analysis = options.analysis ?? fakeAnalysis()
  return { service: new TimberDesignService({ analysis, dataDir: dir }), analysis, dir }
}

test('服务：快照 → 运行验算 → 结果缓存 → 参数修改使结果过期', () => {
  const { service, analysis, dir } = makeService()
  const before = service.snapshot()
  assert.equal(before.documentGuid, 'test-timber-doc')
  assert.equal(before.analysisReady, true)
  assert.equal(before.result, null)
  assert.equal(before.resultStale, false)
  assert.equal(before.preferences.gradeGroup, 'A')
  assert.equal(before.preferences.serviceCondition, 'indoor')
  assert.equal(before.preferences.workingLife, '50')
  assert.equal(before.members.length, 2)
  assert.deepEqual(before.combinations, ['C1', 'C2'])

  const result = service.run()
  assert.equal(result.members.length, 2)
  const after = service.snapshot()
  assert.equal(after.resultStale, false)
  assert.ok(after.result !== null)
  assert.equal(after.result?.summary.maxDcMemberId !== null, true)

  // 改首选项 → 结果过期，不拿旧 D/C 凑合。
  service.updatePreferences({ dcLimit: 0.5 })
  const stale = service.snapshot()
  assert.equal(stale.result, null)
  assert.equal(stale.resultStale, true)
  assert.equal(stale.preferences.dcLimit, 0.5)
  assert.equal(service.result(), null)

  // 重新运行（限值 0.5 更严）→ 出现 fail。
  const stricter = service.run()
  assert.ok(stricter.summary.failCount > 0)

  // 求解结果变化（新 inputHash）也会使缓存失效。
  analysis.runValue = testRun('hash-timber-2')
  assert.equal(service.snapshot().result, null)
  assert.equal(service.snapshot().resultStale, true)
  assert.equal(service.run().inputHash, 'hash-timber-2')

  // sidecar 已写入。
  assert.equal(existsSync(join(dir, 'timber-design', 'test-timber-doc.json')), true)
})

test('服务：组合列表只保留依赖工况都有运行结果的组合', () => {
  const { service, analysis } = makeService()
  const base = analysis.runValue
  assert.ok(base)
  analysis.runValue = {
    ...base,
    result: { ...base.result, statuses: { D: 'not-run' } },
  }
  assert.deepEqual(service.snapshot().combinations, [])
})

test('服务：参数校验、groups、overrides、三层继承', () => {
  const { service } = makeService()
  assert.throws(() => service.updatePreferences({ gradeGroup: 'C' as 'A' }), /首选项校验失败/)
  assert.throws(() => service.updatePreferences({ dcLimit: 2 }), /首选项校验失败/)

  const group = service.saveGroup({
    id: 'g-1',
    name: '梁',
    memberIds: [2],
    overrides: { '2': { gradeGroup: 'B', lateralBracing: 'purlins' } },
  })
  assert.equal(group.state.groups.length, 1)
  assert.equal(group.state.groups[0]?.name, '梁')
  assert.throws(() => service.saveGroup({ id: 'g-2', name: '坏', memberIds: [999] }), /不存在/)

  const resolved = service.resolveMember(2)
  assert.equal(resolved.groupId, 'g-1')
  assert.equal(resolved.gradeGroup, 'B')
  assert.equal(resolved.lateralBracing, 'purlins')
  assert.equal(resolved.sources['gradeGroup'], 'group')

  service.setMemberOverride(2, { gradeGroup: 'A', dcLimit: 0.8 })
  const override = service.resolveMember(2)
  assert.equal(override.gradeGroup, 'A')
  assert.equal(override.sources['gradeGroup'], 'override')
  assert.equal(override.dcLimit, 0.8)

  service.clearMemberOverrideField(2, 'dcLimit')
  assert.equal(service.resolveMember(2).dcLimit, 1)
  assert.throws(() => service.resolveMember(999), /不存在/)

  service.deleteGroup('g-1')
  assert.equal(service.groups().length, 0)
  assert.throws(() => service.deleteGroup('g-1'), /不存在/)
})

test('服务：query / members / detail / report 的只读查询', () => {
  const { service } = makeService()
  service.run()

  const filters = service.query({ view: 'filters' })
  assert.equal(filters.memberCount, 2)
  assert.equal(filters.rows.length, 0)
  assert.ok(filters.facets.materials.includes('TC17-A'))

  const governing = service.query({ view: 'governing', limit: 10 })
  assert.equal(governing.total, 2)
  assert.ok(governing.rows.length > 0)

  const rows = service.query({ view: 'stations', limit: 500 })
  assert.ok(rows.total > 0)

  const stats = service.query({ view: 'stats' })
  assert.ok(stats.stats !== null)
  assert.equal(stats.stats?.count, 2)

  const memberQuery = service.members({ view: 'rows' })
  assert.equal(memberQuery.rows.length, 2)
  const filteredMembers = service.members({ view: 'rows', material: 'TC17 木材' })
  assert.equal(filteredMembers.rows.length, 2)

  const detail = service.detail(2)
  assert.equal(detail.memberId, 2)
  assert.ok(detail.design !== null)
  assert.ok(detail.member !== null)
  assert.ok(detail.flow !== null)
  assert.ok(detail.member?.memberChecks.length !== 0)

  const report = service.report('markdown')
  assert.match(report.filename, /\.md$/)
  assert.match(report.content, /GB 50005-2017/)
  assert.match(report.content, /木结构设计验算报告/)
  assert.match(report.content, /构件级判据/)

  const csv = service.report('csv')
  assert.match(csv.filename, /\.csv$/)
  assert.match(csv.content, /构件级判据/)
})

test('服务：没有结果时导出报告给出可操作错误', () => {
  const { service } = makeService()
  assert.throws(() => service.report('markdown'), /没有可导出的验算结果/)
})

test('服务：保存的首选项在重建服务后仍然生效（sidecar 持久化）', () => {
  const { service, dir } = makeService()
  service.updatePreferences({ gradeGroup: 'B', dcLimit: 0.9, serviceCondition: 'outdoor' })
  const second = new TimberDesignService({ analysis: fakeAnalysis(), dataDir: dir })
  const snapshot = second.snapshot()
  assert.equal(snapshot.preferences.gradeGroup, 'B')
  assert.equal(snapshot.preferences.dcLimit, 0.9)
  assert.equal(snapshot.preferences.serviceCondition, 'outdoor')
})
