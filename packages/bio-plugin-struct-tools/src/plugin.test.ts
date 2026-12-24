import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { BioService } from '@building-in-one/bio-sdk'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import StructToolsPlugin from './index.ts'

/**
 * cordis 装配那一半：槽位名、`ctx.bio.tools` 登记、注销。
 *
 * 不重新验证工具语义（见 `tools.test.ts`），只验证：
 *
 *  - `inject: ['structAnalysis', 'bio']` 真的解析到了两个槽位；
 *  - 十二个工具按 id 出现在 `ctx.bio.tools` 里（一个受控写工具，其余只读）；
 *  - dispose 后工具**真的消失**——否则热改配置重建插件实例时
 *    新实例登记同名工具会直接撞上"工具重名"。
 */

/** 装配一个最小宿主：平台门面 + 工作台 + 本插件。 */
async function assemble(): Promise<{
  ctx: Context
  dispose: () => Promise<void>
}> {
  const ctx = new Context()
  await ctx.plugin(BioService)
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const tools = await ctx.plugin(StructToolsPlugin)

  return {
    ctx,
    dispose: async () => {
      await tools.dispose()
      await workbench.dispose()
    },
  }
}

const TOOL_IDS = [
  'struct.get_document',
  'struct.get_document_sample',
  'struct.get_document_stats',
  'struct.query_document',
  'struct.run',
  'struct.check',
  'struct.query_result',
  'struct.capacity',
  'struct.run_staged',
  'struct.validate',
  'struct.list_combination_generators',
  'struct.generate_combinations',
] as const

test('装配：十二个工具按 id 登记进 ctx.bio.tools，写工具走确认闸门', async () => {
  const { ctx, dispose } = await assemble()
  try {
    for (const name of TOOL_IDS) {
      const tool = ctx.bio.tools.get(name)
      assert.ok(tool !== undefined, `ctx.bio.tools 里应有 ${name}`)
      assert.equal(tool.execution, 'server')
      assert.equal(
        tool.impact,
        name === 'struct.generate_combinations' ? 'irreversible' : 'read',
        `${name}：只有自动组合生成会写文档，必须走确认闸门`,
      )
      assert.ok(tool.output !== undefined, `${name} 应有输出 schema`)
    }
    assert.deepEqual(
      ctx.bio.tools.list().map((tool) => tool.name),
      [...TOOL_IDS],
      '登记顺序应稳定（ADR-0016 §七：schema 变动会让模型侧 KV 缓存失效）',
    )
  } finally {
    await dispose()
  }
})

test('装配：dispose 后工具从 ctx.bio.tools 注销', async () => {
  const ctx = new Context()
  await ctx.plugin(BioService)
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const tools = await ctx.plugin(StructToolsPlugin)
  try {
    assert.ok(ctx.bio.tools.get('struct.run') !== undefined)
    await tools.dispose()
    for (const name of TOOL_IDS) {
      assert.equal(ctx.bio.tools.get(name), undefined, `${name} 应随插件卸载而注销`)
    }
    assert.equal(ctx.bio.tools.list().length, 0)
  } finally {
    await workbench.dispose()
  }
})

test('装配：卸载后重新装载不会撞"工具重名"（热改配置的真实路径）', async () => {
  const ctx = new Context()
  await ctx.plugin(BioService)
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  try {
    const first = await ctx.plugin(StructToolsPlugin)
    await first.dispose()

    const second = await ctx.plugin(StructToolsPlugin)
    try {
      assert.ok(ctx.bio.tools.get('struct.check') !== undefined)
    } finally {
      await second.dispose()
    }
  } finally {
    await workbench.dispose()
  }
})
