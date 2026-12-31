import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { AluminumDesignService } from './service.ts'
import { aluminumTools } from './tools.ts'
import { fakeAnalysis } from './test-support.ts'

const DATA = mkdtempSync(join(tmpdir(), 'bio-aluminum-'))
process.on('exit', () => rmSync(DATA, { recursive: true, force: true }))

function serviceOf(): AluminumDesignService {
  return new AluminumDesignService({
    analysis: fakeAnalysis(),
    dataDir: DATA,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  })
}

test('服务状态：默认首选项、构件清单、分析就绪、无结果', () => {
  const service = serviceOf()
  const state = service.snapshot()
  assert.equal(state.documentGuid, 'test-aluminum-doc')
  assert.equal(state.formatVersion, 1)
  assert.equal(state.preferences.codeVersion, 'GB 50429-2007')
  assert.equal(state.preferences.defaultKx, 1)
  assert.equal(state.preferences.defaultBeta1, 1)
  assert.equal(state.preferences.defaultLx, null)
  assert.equal(state.members.length, 2)
  assert.deepEqual(state.combinations, ['C1', 'C2'])
  assert.equal(state.analysisReady, true)
  assert.equal(state.result, null)
  assert.equal(state.resultStale, false)
  assert.equal(state.issues.length, 0)
})

test('服务状态：组合列表只保留依赖工况都有运行结果的组合', () => {
  const analysis = fakeAnalysis()
  const base = analysis.runValue
  assert.ok(base)
  analysis.runValue = {
    ...base,
    result: { ...base.result, statuses: { L1: 'not-run' } },
  }
  const service = new AluminumDesignService({ analysis, dataDir: DATA })
  assert.deepEqual(service.snapshot().combinations, [])
})

test('运行验算只读结果；结果缓存绑定 inputHash + 设计参数指纹，参数一变即过期', () => {
  const service = serviceOf()
  const result = service.run()
  assert.equal(result.members.length, 2)
  assert.ok(service.result() !== null)
  assert.ok(service.snapshot().result !== null)
  assert.equal(service.snapshot().resultStale, false)

  service.updatePreferences({ defaultKx: 1.5 })
  assert.equal(service.result(), null)
  assert.equal(service.snapshot().resultStale, true)
  const rerun = service.run()
  assert.equal(rerun.members.length, 2)
  assert.equal(service.result()?.generatedAt, rerun.generatedAt)
})

test('首选项/设计组/构件覆盖项：三层继承与清理', () => {
  const service = serviceOf()
  service.updatePreferences({ defaultKx: 1.2, defaultBeta1: 1.1 })
  assert.equal(service.preferences().defaultKx, 1.2)
  service.saveGroup({ id: 'g1', name: '柱组', memberIds: [1], overrides: { '1': { Ky: 1.3 } } })
  assert.equal(service.groups().length, 1)
  service.setMemberOverride(1, { Kx: 2, betaMx: 0.9 })
  const resolved = service.resolveMember(1)
  assert.equal(resolved.Kx, 2)
  assert.equal(resolved.Ky, 1.3)
  assert.equal(resolved.beta1, 1.1)
  assert.equal(resolved.sources['Kx'], 'override')
  assert.equal(resolved.sources['Ky'], 'group')
  assert.equal(resolved.sources['beta1'], 'preference')
  service.clearMemberOverrideField(1, 'Kx')
  assert.equal(service.resolveMember(1).Kx, 1.2)
  service.clearMemberOverride(1)
  assert.equal(service.resolveMember(1).sources['Kx'], 'preference')
  service.deleteGroup('g1')
  assert.equal(service.groups().length, 0)
})

test('查询/详情/报告：只读最近一次结果，报告与查询均按铝合金字段', () => {
  const service = serviceOf()
  service.run()
  const query = service.query({ view: 'governing', limit: 10 })
  assert.equal(query.resultReady, true)
  assert.equal(query.rows.length, 2)
  const first = query.rows[0] as unknown as Record<string, unknown>
  assert.equal('seismic' in first, false)
  assert.equal('hardening' in first, true)

  const detail = service.detail(1)
  assert.equal(detail.resultReady, true)
  assert.ok(detail.member !== null)
  assert.equal(detail.member?.grade, '6061-T6')
  assert.equal(detail.flow?.nodes.some((node) => node.kind === 'classification'), true)

  const markdown = service.report('markdown')
  assert.match(markdown.filename, /aluminum|铝合金|\.md/)
  assert.match(markdown.content, /GB 50429-2007/)
  assert.doesNotMatch(markdown.content, /GB 50017-2017（含/)
  const csv = service.report('csv')
  assert.match(csv.content, /构件编号/)
  assert.doesNotMatch(csv.content, /含地震/)
  assert.doesNotMatch(csv.content, /γRE/)
  const html = service.report('html')
  assert.match(html.content, /GB 50429-2007/)
  assert.match(html.content, /硬化类别/)
})

test('sidecar 写入铝合金专用目录，不碰文档与其它插件目录', () => {
  const service = serviceOf()
  service.updatePreferences({ defaultKy: 1.4 })
  const files = readdirSync(join(DATA, 'aluminum-design'))
  assert.ok(files.includes('test-aluminum-doc.json'))
  assert.equal(readdirSync(DATA).includes('steel-design'), false)
})

test('AI 工具：只读/参数编辑，不暴露运行验算入口', () => {
  const service = serviceOf()
  const tools = aluminumTools({ service })
  const names = tools.map((tool) => tool.name)
  assert.ok(names.includes('aluminum.get_state'))
  assert.ok(names.includes('aluminum.update_preferences'))
  assert.ok(names.every((name) => name.startsWith('aluminum.')))
  assert.ok(names.every((name) => !/run|solve/i.test(name)))
  assert.ok(tools.some((tool) => tool.impact === 'read'))
  // 没有结果时查询工具明确返回不可用，不自动运行
  const queryTool = tools.find((tool) => tool.name === 'aluminum.query_results')
  assert.ok(queryTool !== undefined)
})
