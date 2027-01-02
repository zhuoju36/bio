import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isAiProjectOperation, runTool } from '@building-in-one/bio-sdk'
import type { MaterialTakeoffAnalysisPort } from '@building-in-one/bio-plugin-struct-material-takeoff'

import { QUANTITY_TAKEOFF_TOOL_NAMES, quantityTakeoffTools } from './tools.ts'
import type { QuantityTakeoffProjectWriteInput, QuantityTakeoffToolDeps } from './tools.ts'
import { NOW, fixtureDoc } from './test-support.ts'

function depsWith(
  doc: ReturnType<typeof fixtureDoc> | (() => never) = fixtureDoc(),
  extra: Partial<QuantityTakeoffToolDeps> = {},
): QuantityTakeoffToolDeps {
  const analysis: MaterialTakeoffAnalysisPort = {
    document: typeof doc === 'function' ? doc : () => doc,
    revision: () => 3,
  }
  return { analysis: () => analysis, now: () => NOW, ...extra }
}

function toolNamed(deps: QuantityTakeoffToolDeps, name: string) {
  const tool = quantityTakeoffTools(deps).find((candidate) => candidate.name === name)
  assert.ok(tool, `缺少工具 ${name}`)
  return tool
}

const EXECUTION = { callId: 'test-call', caller: 'agent' as const, confirmed: true }

test('工具契约：三类工具名、影响面、groupId/limit 参数与导出 L2 口径', () => {
  const tools = quantityTakeoffTools(depsWith())
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      QUANTITY_TAKEOFF_TOOL_NAMES.summary,
      QUANTITY_TAKEOFF_TOOL_NAMES.detail,
      QUANTITY_TAKEOFF_TOOL_NAMES.export,
    ],
  )
  assert.deepEqual(tools.map((tool) => tool.impact), ['read', 'read', 'irreversible'])
  const summary = toolNamed(depsWith(), QUANTITY_TAKEOFF_TOOL_NAMES.summary)
  const detail = toolNamed(depsWith(), QUANTITY_TAKEOFF_TOOL_NAMES.detail)
  const exporter = toolNamed(depsWith(), QUANTITY_TAKEOFF_TOOL_NAMES.export)
  assert.equal(summary.parameters['groupId']?.required, undefined)
  assert.equal(detail.parameters['limit']?.required, undefined)
  assert.equal(exporter.parameters['view']?.required, true, '导出视图必填')
  assert.equal(exporter.parameters['path']?.required, undefined, 'path 可省略')
  const groupIdSpec = summary.parameters['groupId']
  assert.ok(groupIdSpec?.type === 'number')
  assert.equal(groupIdSpec.integer, true)
  assert.equal(groupIdSpec.minimum, 1)
  const viewSpec = exporter.parameters['view']
  assert.ok(viewSpec?.type === 'string')
  assert.deepEqual(viewSpec.enum, ['summary', 'details'])

  assert.equal(isAiProjectOperation('struct.export_quantity_takeoff'), true, '导出属于 L2 项目操作')
  assert.equal(isAiProjectOperation('struct.quantity_takeoff'), false, '只读汇总不进入项目确认')
  assert.equal(isAiProjectOperation('struct.quantity_takeoff_detail'), false)
  assert.equal(quantityTakeoffTools({ analysis: () => undefined }).length, 3)
})

test('struct.quantity_takeoff：按组汇总 + 范围合计 + skipped/meta；无效组与无文档不抛', async () => {
  const tool = toolNamed(depsWith(), QUANTITY_TAKEOFF_TOOL_NAMES.summary)
  const all = await runTool(tool, {}, EXECUTION)
  assert.equal(all.ok, true)
  if (!all.ok) return
  const allValue = all.value as Record<string, unknown>
  assert.equal(allValue['ok'], true)
  assert.equal((allValue['summary'] as unknown[]).length, 2)
  const totals = allValue['totals'] as { memberCount: number; outerSurfaceArea: number; volume: number }
  assert.equal(totals.memberCount, 3)
  assert.equal((allValue['meta'] as { generatedAt?: string }).generatedAt, NOW)
  assert.equal((allValue['meta'] as { revision?: number }).revision, 3)
  assert.ok(Array.isArray(allValue['skipped']))
  assert.ok(Array.isArray((allValue['facets'] as { groups?: unknown[] }).groups))

  const byGroup = await runTool(tool, { groupId: 1 }, EXECUTION)
  assert.equal(byGroup.ok, true)
  if (byGroup.ok) {
    const value = byGroup.value as {
      summary?: { groupId: number; memberCount: number; outerSurfaceArea: number }[]
      details?: unknown
    }
    assert.equal(value.summary?.length, 1)
    assert.equal(value.summary?.[0]?.groupId, 1)
    assert.equal(value.summary?.[0]?.memberCount, 2)
    assert.ok(Math.abs((value.summary?.[0]?.outerSurfaceArea ?? 0) - (10 + 0.4 * Math.PI)) < 1e-9)
    assert.equal('details' in value, false)
  }

  const invalid = await runTool(tool, { groupId: 99 }, EXECUTION)
  assert.equal(invalid.ok, true, '领域错误走 ok:true + 结果 ok:false 的 issues 形状')
  if (invalid.ok) {
    const value = invalid.value as { ok?: boolean; issues?: { code?: string }[] }
    assert.equal(value.ok, false)
    assert.equal(value.issues?.[0]?.code, 'quantity-takeoff-filter-invalid')
  }

  const noDocTool = toolNamed(
    depsWith(() => {
      throw new Error('尚未打开项目文档。')
    }),
    QUANTITY_TAKEOFF_TOOL_NAMES.summary,
  )
  const noDoc = await runTool(noDocTool, {}, EXECUTION)
  assert.equal(noDoc.ok, true)
  if (noDoc.ok) {
    const value = noDoc.value as { ok?: boolean; issues?: { code?: string }[] }
    assert.equal(value.ok, false)
    assert.equal(value.issues?.[0]?.code, 'quantity-takeoff-no-document')
  }
})

test('struct.quantity_takeoff_detail：限行、截断标志、组过滤与组合截面表面积 null', async () => {
  const tool = toolNamed(depsWith(), QUANTITY_TAKEOFF_TOOL_NAMES.detail)
  const full = await runTool(tool, {}, EXECUTION)
  assert.equal(full.ok, true)
  if (!full.ok) return
  const fullValue = full.value as Record<string, unknown>
  assert.equal((fullValue['details'] as unknown[]).length, 3)
  assert.equal(fullValue['total'], 3)
  assert.equal(fullValue['truncated'], false)

  const limited = await runTool(tool, { limit: 2 }, EXECUTION)
  assert.equal(limited.ok, true)
  if (limited.ok) {
    const value = limited.value as Record<string, unknown>
    assert.equal((value['details'] as unknown[]).length, 2)
    assert.equal(value['total'], 3)
    assert.equal(value['truncated'], true)
    assert.equal((value['details'] as { memberId: number }[])[0]?.memberId, 1)
  }

  const composite = await runTool(tool, { groupId: 2 }, EXECUTION)
  assert.equal(composite.ok, true)
  if (composite.ok) {
    const value = composite.value as {
      total?: number
      details?: {
        memberId: number
        outerSurfaceArea: number | null
        innerSurfaceArea: number | null
        surfaceAreaAvailable: boolean
        weight: number | null
        volume: number
      }[]
      skipped?: { code: string }[]
    }
    assert.equal(value.total, 1)
    assert.equal(value.details?.[0]?.memberId, 3)
    assert.equal(value.details?.[0]?.outerSurfaceArea, null)
    assert.equal(value.details?.[0]?.innerSurfaceArea, null)
    assert.equal(value.details?.[0]?.surfaceAreaAvailable, false)
    assert.ok((value.details?.[0]?.weight ?? 0) > 0)
    assert.ok((value.details?.[0]?.volume ?? 0) > 0)
    assert.equal(value.skipped?.some((item) => item.code === 'quantity-surface-unavailable'), true)
  }

  const invalidLimit = await runTool(tool, { limit: 0 }, EXECUTION)
  assert.equal(invalidLimit.ok, false, 'schema 的 minimum 拦截非法 limit')
})

test('struct.export_quantity_takeoff：未确认不执行；确认后经 file.write 导出；默认文件名与失败形状', async () => {
  const writes: QuantityTakeoffProjectWriteInput[] = []
  const exporter = toolNamed(
    depsWith(fixtureDoc(), {
      writeProjectText: async (input) => {
        writes.push(input)
        return {
          path: input.path,
          bytes: new TextEncoder().encode(input.content).length,
          overwritten: false,
        }
      },
    }),
    QUANTITY_TAKEOFF_TOOL_NAMES.export,
  )

  const unconfirmed = await runTool(exporter, { view: 'summary' }, {
    ...EXECUTION,
    confirmed: false,
  })
  assert.equal(unconfirmed.ok, false)
  if (!unconfirmed.ok) {
    assert.equal(unconfirmed.requiresConfirmation, true, '未确认的写盘操作不得执行')
  }
  assert.equal(writes.length, 0)

  const missingView = await runTool(exporter, { path: 'quantity.csv' }, EXECUTION)
  assert.equal(missingView.ok, false)
  if (!missingView.ok) {
    assert.match(missingView.error, /参数不合法/)
    assert.ok(missingView.issues?.some((item) => item.includes('view')))
  }

  const exported = await runTool(
    exporter,
    { view: 'summary', path: 'exports/工程量.csv', groupId: 1 },
    { ...EXECUTION, confirmed: true, projectId: 'default:demo' },
  )
  assert.equal(exported.ok, true)
  if (!exported.ok) return
  assert.equal(writes.length, 1)
  const write = writes[0]
  assert.ok(write)
  assert.equal(write.path, 'exports/工程量.csv')
  assert.equal(write.execution.projectId, 'default:demo', '项目上下文来自宿主网关')
  assert.equal(write.content.charCodeAt(0), 0xfeff)
  assert.ok(write.content.includes('# 元数据'))
  assert.match(write.content, /过滤条件,组=1/)
  const value = exported.value as Record<string, unknown>
  assert.equal(value['ok'], true)
  assert.equal(value['view'], 'summary')
  assert.equal(value['format'], 'csv')
  assert.equal(value['path'], 'exports/工程量.csv')
  assert.equal(value['filename'], 'quantity-takeoff-summary.csv')
  assert.equal(value['overwritten'], false)
  assert.equal(typeof value['bytes'], 'number')

  const defaultPath = await runTool(
    exporter,
    { view: 'details' },
    { ...EXECUTION, confirmed: true, projectId: 'default:demo' },
  )
  assert.equal(defaultPath.ok, true)
  assert.equal(writes.length, 2)
  assert.equal(writes[1]?.path, 'quantity-takeoff-details-20270102000000.csv')
  assert.ok(writes[1]?.content.includes('# 按构件明细'))

  const failing = toolNamed(
    depsWith(fixtureDoc(), {
      writeProjectText: () => {
        throw new Error('目标路径越界：已拒绝')
      },
    }),
    QUANTITY_TAKEOFF_TOOL_NAMES.export,
  )
  const failed = await runTool(
    failing,
    { view: 'summary', path: '../outside.csv' },
    { ...EXECUTION, confirmed: true, projectId: 'default:demo' },
  )
  assert.equal(failed.ok, true)
  if (failed.ok) {
    const value = failed.value as { ok?: boolean; issues?: { code?: string; message?: string }[] }
    assert.equal(value.ok, false)
    assert.equal(value.issues?.[0]?.code, 'quantity-takeoff-export-failed')
    assert.match(value.issues?.[0]?.message ?? '', /目标路径越界/)
  }

  const withoutWriter = toolNamed(depsWith(), QUANTITY_TAKEOFF_TOOL_NAMES.export)
  const unavailable = await runTool(withoutWriter, { view: 'summary' }, EXECUTION)
  assert.equal(unavailable.ok, true)
  if (unavailable.ok) {
    const value = unavailable.value as { ok?: boolean; issues?: { code?: string }[] }
    assert.equal(value.ok, false)
    assert.equal(value.issues?.[0]?.code, 'quantity-takeoff-export-unavailable')
  }
})
