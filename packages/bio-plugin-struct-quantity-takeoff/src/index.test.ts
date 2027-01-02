import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import plugin, { QUANTITY_TAKEOFF_PLUGIN_ID } from './index.ts'
import { QUANTITY_TAKEOFF_ENDPOINT } from './http.ts'
import { QUANTITY_TAKEOFF_TOOL_NAMES } from './tools.ts'
import { fixtureDoc } from './test-support.ts'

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
    document: () => fixtureDoc(),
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
  assert.equal(QUANTITY_TAKEOFF_PLUGIN_ID, 'bio-plugin-struct-quantity-takeoff')
  assert.deepEqual(
    [...tools.keys()],
    [
      QUANTITY_TAKEOFF_TOOL_NAMES.summary,
      QUANTITY_TAKEOFF_TOOL_NAMES.detail,
      QUANTITY_TAKEOFF_TOOL_NAMES.export,
    ],
  )
  assert.deepEqual([...routes.keys()], [QUANTITY_TAKEOFF_ENDPOINT])
  const route = routes.get(QUANTITY_TAKEOFF_ENDPOINT)
  assert.ok(route)
  assert.deepEqual(route.prefixes, [QUANTITY_TAKEOFF_ENDPOINT])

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

test('导出工具经宿主既有 file.write 写盘（不在插件里另造路径模型）', async () => {
  const ctx = new Context()
  const tools = new Map<string, FakeTool>()
  const calls: { args: Record<string, unknown>; execution: unknown }[] = []
  const fileWrite: FakeTool = {
    name: 'file.write',
    async execute(args, execution) {
      const record = args as Record<string, unknown>
      calls.push({ args: record, execution })
      return {
        path: record['path'],
        bytes: new TextEncoder().encode(String(record['content'])).length,
        overwritten: true,
      }
    },
  }
  tools.set('file.write', fileWrite)
  ctx.provide('structAnalysis', { document: () => fixtureDoc(), revision: () => 2 })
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
    http: { register: () => () => {} },
  })

  const fiber = await ctx.plugin(plugin)
  const exporter = tools.get(QUANTITY_TAKEOFF_TOOL_NAMES.export)
  assert.ok(exporter)
  const result = await exporter.execute(
    { view: 'details', groupId: 1, path: 'exports/工程量.csv' },
    { callId: 'call-1', caller: 'agent', confirmed: true, projectId: 'project-1' },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.args['path'], 'exports/工程量.csv')
  assert.equal(calls[0]?.args['overwrite'], true)
  assert.equal(calls[0]?.args['createDirs'], false)
  assert.equal(String(calls[0]?.args['content']).includes('# 按构件明细'), true)
  assert.equal((result as { ok?: boolean }).ok, true)
  await fiber.dispose()
})

test('缺少 bio 能力时不阻止插件装载；上下文缺失时不抛', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(plugin)
  await fiber.dispose()
  assert.equal(QUANTITY_TAKEOFF_PLUGIN_ID, 'bio-plugin-struct-quantity-takeoff')
})
