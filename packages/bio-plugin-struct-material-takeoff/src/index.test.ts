import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'
import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { DocumentV8CoordinateSource, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import plugin, { MATERIAL_TAKEOFF_PLUGIN_ID } from './index.ts'
import { MATERIAL_TAKEOFF_ENDPOINT } from './http.ts'
import { MATERIAL_TAKEOFF_TOOL_NAMES } from './tools.ts'

function blankDocument(): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '插件装载测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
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
  return documentV8FromCoordinates(source).document
}

interface FakeTool {
  readonly name: string
  execute: (args: unknown, execution: unknown) => unknown
}

interface FakeRoute {
  readonly prefixes: readonly string[]
}

test('装载登记三类 AI 工具与只读路由；卸载 / 重装真正注销与恢复', async () => {
  const ctx = new Context()
  const tools = new Map<string, FakeTool>()
  const routes = new Map<string, FakeRoute>()
  ctx.provide('structAnalysis', {
    document: () => blankDocument(),
    revision: () => 1,
  })
  ctx.provide('bio', {
    tools: {
      register(tool: FakeTool) {
        tools.set(tool.name, tool)
        return () => {
          if (tools.get(tool.name) === tool) tools.delete(tool.name)
        }
      },
      get(name: string) {
        return tools.get(name)
      },
    },
    http: {
      register(descriptor: FakeRoute) {
        const key = descriptor.prefixes[0] ?? ''
        routes.set(key, descriptor)
        return () => {
          if (routes.get(key) === descriptor) routes.delete(key)
        }
      },
    },
  })

  const fiber = await ctx.plugin(plugin)
  assert.equal(MATERIAL_TAKEOFF_PLUGIN_ID, 'bio-plugin-struct-material-takeoff')
  assert.deepEqual(
    [...tools.keys()],
    [
      MATERIAL_TAKEOFF_TOOL_NAMES.summary,
      MATERIAL_TAKEOFF_TOOL_NAMES.detail,
      MATERIAL_TAKEOFF_TOOL_NAMES.export,
    ],
  )
  assert.deepEqual([...routes.keys()], [MATERIAL_TAKEOFF_ENDPOINT])
  const route = routes.get(MATERIAL_TAKEOFF_ENDPOINT)
  assert.ok(route)
  assert.deepEqual(route.prefixes, [MATERIAL_TAKEOFF_ENDPOINT])

  await fiber.dispose()
  assert.equal(tools.size, 0, '工具必须随插件注销')
  assert.equal(routes.size, 0, 'HTTP 路由必须随插件注销')

  const reloaded = await ctx.plugin(plugin)
  assert.equal(tools.size, 3)
  assert.equal(routes.size, 1)
  await reloaded.dispose()
  assert.equal(tools.size, 0)
  assert.equal(routes.size, 0)
})

test('导出工具经宿主既有 file.write 工具写盘（不在插件里另造路径模型）', async () => {
  const ctx = new Context()
  const tools = new Map<string, FakeTool>()
  const fileWriteCalls: {
    readonly args: Record<string, unknown>
    readonly execution: unknown
  }[] = []
  const fileWrite: FakeTool = {
    name: 'file.write',
    async execute(args, execution) {
      const record = args as Record<string, unknown>
      fileWriteCalls.push({ args: record, execution })
      return {
        projectId: (execution as { projectId?: string }).projectId,
        path: record['path'],
        bytes: new TextEncoder().encode(String(record['content'])).length,
        overwritten: true,
      }
    },
  }
  tools.set('file.write', fileWrite)
  ctx.provide('structAnalysis', {
    document: () => blankDocument(),
    revision: () => 2,
  })
  ctx.provide('bio', {
    tools: {
      register(tool: FakeTool) {
        tools.set(tool.name, tool)
        return () => {
          if (tools.get(tool.name) === tool) tools.delete(tool.name)
        }
      },
      get(name: string) {
        return tools.get(name)
      },
    },
    http: {
      register() {
        return () => {}
      },
    },
  })

  const fiber = await ctx.plugin(plugin)
  const exporter = tools.get(MATERIAL_TAKEOFF_TOOL_NAMES.export)
  assert.ok(exporter)
  const execution = {
    callId: 'export-1',
    caller: 'agent',
    confirmed: true,
    projectId: 'default:demo',
  }
  const value = await exporter.execute({ view: 'summary', path: 'exports/takeoff.csv' }, execution)
  assert.equal((value as { ok?: boolean }).ok, true)
  assert.equal(fileWriteCalls.length, 1)
  const call = fileWriteCalls[0]
  assert.ok(call)
  assert.equal(call.args['path'], 'exports/takeoff.csv')
  assert.equal(call.args['overwrite'], true, '导出与既有导出工具同一覆盖口径')
  assert.equal(call.args['createDirs'], false, '父目录必须已存在，与既有项目导出规则一致')
  assert.equal(call.execution, execution, '项目上下文原样传给 file.write')
  assert.equal(String(call.args['content']).charCodeAt(0), 0xfeff)
  await fiber.dispose()
})
