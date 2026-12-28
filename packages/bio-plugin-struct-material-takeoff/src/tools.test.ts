import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import { isAiProjectOperation } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentV8CoordinateSource,
  FrameSection,
  ProjectDocumentV8,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

import { MATERIAL_TAKEOFF_TOOL_NAMES, materialTakeoffTools } from './tools.ts'
import type {
  MaterialTakeoffProjectWriteInput,
  MaterialTakeoffToolDeps,
} from './tools.ts'
import type { MaterialTakeoffAnalysisPort } from './takeoff.ts'

const NOW = '2026-12-28T00:00:00.000Z'

function demoDoc(): ProjectDocumentV8 {
  const material: StructMaterial = {
    id: 'mat-c',
    name: 'C30',
    kind: 'concrete',
    elastic: { E: 30_000_000, nu: 0.2, density: 25 },
  }
  const frame: FrameSection = {
    id: 'sec-1',
    name: '梁 200×400',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-c', shape: 'rect', width: 0.2, height: 0.4 }],
  }
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '工具测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    frameSections: [frame],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [material],
    members: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  const base = documentV8FromCoordinates(source).document
  return {
    ...base,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [0, 2, 0] },
      { id: 4, coords: [2, 2, 0] },
    ],
    nextJointId: 5,
    nextId: 10,
    groups: [{ id: 11, kind: 'selection', name: '层1', membership: 'explicit', attributes: {} }],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1', groupIds: [11] },
      { id: 2, kind: 'frame', joints: [3, 4], sectionId: 'sec-1' },
    ],
  }
}

function depsWith(
  doc: ProjectDocumentV8 | (() => never) = demoDoc(),
  extra: Partial<MaterialTakeoffToolDeps> = {},
): MaterialTakeoffToolDeps {
  const analysis: MaterialTakeoffAnalysisPort = {
    document: typeof doc === 'function' ? doc : () => doc,
    revision: () => 3,
  }
  return {
    analysis: () => analysis,
    now: () => NOW,
    ...extra,
  }
}

function toolNamed(deps: MaterialTakeoffToolDeps, name: string) {
  const tool = materialTakeoffTools(deps).find((candidate) => candidate.name === name)
  assert.ok(tool, `缺少工具 ${name}`)
  return tool
}

const EXECUTION = { callId: 'test-call', caller: 'agent' as const, confirmed: true }

test('工具契约：三类工具名、影响面、必填参数与导出权限口径', () => {
  const tools = materialTakeoffTools(depsWith())
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      MATERIAL_TAKEOFF_TOOL_NAMES.summary,
      MATERIAL_TAKEOFF_TOOL_NAMES.detail,
      MATERIAL_TAKEOFF_TOOL_NAMES.export,
    ],
  )
  assert.deepEqual(
    tools.map((tool) => tool.impact),
    ['read', 'read', 'irreversible'],
  )
  const summary = toolNamed(depsWith(), MATERIAL_TAKEOFF_TOOL_NAMES.summary)
  const detail = toolNamed(depsWith(), MATERIAL_TAKEOFF_TOOL_NAMES.detail)
  const exporter = toolNamed(depsWith(), MATERIAL_TAKEOFF_TOOL_NAMES.export)
  assert.equal(summary.parameters['memberKind']?.required, undefined)
  assert.equal(detail.parameters['limit']?.required, undefined)
  assert.equal(exporter.parameters['view']?.required, true, '导出工具的当前视图参数必填')
  assert.notEqual(exporter.parameters['path']?.required, true, 'path 省略时使用默认文件名')
  assert.equal(summary.parameters['memberKind']?.type, 'string')
  const memberKindSpec = summary.parameters['memberKind']
  assert.ok(memberKindSpec?.type === 'string')
  assert.deepEqual(memberKindSpec.enum, ['frame', 'surface', 'solid', 'cable'])
  const materialKindSpec = summary.parameters['materialKind']
  assert.ok(materialKindSpec?.type === 'string')
  assert.deepEqual(materialKindSpec.enum, [
    'concrete',
    'steel',
    'rebar',
    'aluminum',
    'timber',
    'other',
  ])
  const groupIdSpec = exporter.parameters['groupId']
  assert.ok(groupIdSpec?.type === 'number')
  assert.equal(groupIdSpec.minimum, 1)
  assert.equal(isAiProjectOperation('struct.export_material_takeoff'), true, '导出属于 L2 项目操作')
  assert.equal(isAiProjectOperation('struct.material_takeoff'), false, '只读汇总不进入项目确认')
  assert.equal(isAiProjectOperation('struct.material_takeoff_detail'), false)

  // 生成器/手册只需要工具描述符，不需要宿主依赖；空依赖也不应构建失败。
  assert.equal(materialTakeoffTools({ analysis: () => undefined }).length, 3)
})

test('struct.material_takeoff：汇总 + 过滤 + skipped/meta；无文档返回 issues 不抛', async () => {
  const tool = toolNamed(depsWith(), MATERIAL_TAKEOFF_TOOL_NAMES.summary)
  const outcome = await runTool(tool, {}, EXECUTION)
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const value = outcome.value as Record<string, unknown>
  assert.equal(value['ok'], true)
  assert.equal(Array.isArray(value['summary']), true)
  assert.equal((value['summary'] as unknown[]).length, 1)
  assert.equal('details' in value, false)
  assert.equal((value['meta'] as { generatedAt?: string }).generatedAt, NOW)
  assert.equal((value['meta'] as { revision?: number }).revision, 3)
  assert.equal(Array.isArray(value['skipped']), true)

  const filtered = await runTool(tool, { memberKind: 'surface' }, EXECUTION)
  assert.equal(filtered.ok, true)
  if (filtered.ok) {
    assert.equal((filtered.value as { summary?: unknown[] }).summary?.length, 0)
  }

  const invalid = await runTool(tool, { groupId: 99 }, EXECUTION)
  assert.equal(invalid.ok, true, '领域错误走 ok:true + 结果 ok:false 的 issues 形状')
  if (invalid.ok) {
    const valueOf = invalid.value as { ok?: boolean; issues?: { code?: string }[] }
    assert.equal(valueOf.ok, false)
    assert.equal(valueOf.issues?.[0]?.code, 'material-takeoff-filter-invalid')
  }

  const noDocTool = toolNamed(
    depsWith(() => {
      throw new Error('尚未打开项目文档。')
    }),
    MATERIAL_TAKEOFF_TOOL_NAMES.summary,
  )
  const noDoc = await runTool(noDocTool, {}, EXECUTION)
  assert.equal(noDoc.ok, true)
  if (noDoc.ok) {
    const valueOf = noDoc.value as { ok?: boolean; issues?: { code?: string }[] }
    assert.equal(valueOf.ok, false)
    assert.equal(valueOf.issues?.[0]?.code, 'material-takeoff-no-document')
  }
})

test('struct.material_takeoff_detail：limit 上限、total/truncated、过滤', async () => {
  const tool = toolNamed(depsWith(), MATERIAL_TAKEOFF_TOOL_NAMES.detail)
  const full = await runTool(tool, {}, EXECUTION)
  assert.equal(full.ok, true)
  if (!full.ok) return
  const fullValue = full.value as Record<string, unknown>
  assert.equal((fullValue['details'] as unknown[]).length, 2)
  assert.equal(fullValue['total'], 2)
  assert.equal(fullValue['truncated'], false)

  const limited = await runTool(tool, { limit: 1 }, EXECUTION)
  assert.equal(limited.ok, true)
  if (limited.ok) {
    const value = limited.value as Record<string, unknown>
    assert.equal((value['details'] as unknown[]).length, 1)
    assert.equal(value['total'], 2)
    assert.equal(value['truncated'], true)
    assert.equal((value['details'] as { memberId: number }[])[0]?.memberId, 1, '稳定排序后第一条是构件 1')
  }

  const groupFiltered = await runTool(tool, { groupId: 11 }, EXECUTION)
  assert.equal(groupFiltered.ok, true)
  if (groupFiltered.ok) {
    const value = groupFiltered.value as { details?: { memberId: number }[]; total?: number }
    assert.equal(value.total, 1)
    assert.equal(value.details?.[0]?.memberId, 1)
  }

  const invalidLimit = await runTool(tool, { limit: 0 }, EXECUTION)
  assert.equal(invalidLimit.ok, false, 'schema 的 minimum 拦截非法 limit')
})

test('struct.export_material_takeoff：经项目文件写入导出当前视图 CSV；未确认/缺写入给出可操作失败', async () => {
  const writes: MaterialTakeoffProjectWriteInput[] = []
  const exporter = toolNamed(
    depsWith(demoDoc(), {
      writeProjectText: async (input) => {
        writes.push(input)
        return { path: input.path, bytes: new TextEncoder().encode(input.content).length, overwritten: false }
      },
    }),
    MATERIAL_TAKEOFF_TOOL_NAMES.export,
  )

  const unconfirmed = await runTool(exporter, { view: 'summary' }, {
    ...EXECUTION,
    confirmed: false,
  })
  assert.equal(unconfirmed.ok, false)
  assert.equal(unconfirmed.requiresConfirmation, true, '未确认的写盘操作不得执行')
  assert.equal(writes.length, 0)

  const missingView = await runTool(
    exporter,
    { path: 'material.csv' },
    { ...EXECUTION, confirmed: true },
  )
  assert.equal(missingView.ok, false)
  if (!missingView.ok) {
    assert.match(missingView.error, /参数不合法/)
    assert.ok(missingView.issues?.some((item) => item.includes('view')))
  }

  const exported = await runTool(
    exporter,
    { view: 'summary', path: 'exports/材料统计.csv', memberKind: 'frame' },
    { ...EXECUTION, confirmed: true, projectId: 'default:demo' },
  )
  assert.equal(exported.ok, true)
  if (!exported.ok) return
  assert.equal(writes.length, 1)
  const write = writes[0]
  assert.ok(write)
  assert.equal(write.path, 'exports/材料统计.csv')
  assert.equal(write.execution.projectId, 'default:demo', '项目上下文来自宿主网关，不来自参数')
  assert.equal(write.content.charCodeAt(0), 0xfeff)
  assert.ok(write.content.includes('# 元数据'))
  assert.match(write.content, /过滤条件,构件种类=frame/)
  const value = exported.value as Record<string, unknown>
  assert.equal(value['ok'], true)
  assert.equal(value['view'], 'summary')
  assert.equal(value['format'], 'csv')
  assert.equal(value['path'], 'exports/材料统计.csv')
  assert.equal(value['filename'], 'material-takeoff-summary.csv')
  assert.equal(value['overwritten'], false)
  assert.equal(typeof value['bytes'], 'number')

  // 省略 path → 默认文件名带视图与生成时间戳。
  const defaultPath = await runTool(
    exporter,
    { view: 'details' },
    { ...EXECUTION, confirmed: true, projectId: 'default:demo' },
  )
  assert.equal(defaultPath.ok, true)
  assert.equal(writes.length, 2)
  assert.equal(writes[1]?.path, 'material-takeoff-details-20261228000000.csv')
  if (defaultPath.ok) assert.equal((defaultPath.value as { filename?: string }).filename, 'material-takeoff-details.csv')
  const detailsCsv = writes[1]?.content ?? ''
  assert.ok(detailsCsv.includes('# 按构件明细'))

  // 写入失败 → 结构化 issues；缺写入能力 → 明确不可用。
  const failing = toolNamed(
    depsWith(demoDoc(), {
      writeProjectText: () => {
        throw new Error('目标路径越界：已拒绝')
      },
    }),
    MATERIAL_TAKEOFF_TOOL_NAMES.export,
  )
  const failed = await runTool(
    failing,
    { view: 'summary', path: '../outside.csv' },
    { ...EXECUTION, confirmed: true, projectId: 'default:demo' },
  )
  assert.equal(failed.ok, true)
  if (failed.ok) {
    const valueOf = failed.value as { ok?: boolean; issues?: { code?: string; message?: string }[] }
    assert.equal(valueOf.ok, false)
    assert.equal(valueOf.issues?.[0]?.code, 'material-takeoff-export-failed')
    assert.match(valueOf.issues?.[0]?.message ?? '', /目标路径越界/)
  }

  const withoutWriter = toolNamed(depsWith(), MATERIAL_TAKEOFF_TOOL_NAMES.export)
  const unavailable = await runTool(
    withoutWriter,
    { view: 'summary' },
    { ...EXECUTION, confirmed: true },
  )
  assert.equal(unavailable.ok, true)
  if (unavailable.ok) {
    const valueOf = unavailable.value as { ok?: boolean; issues?: { code?: string }[] }
    assert.equal(valueOf.ok, false)
    assert.equal(valueOf.issues?.[0]?.code, 'material-takeoff-export-unavailable')
  }
})
