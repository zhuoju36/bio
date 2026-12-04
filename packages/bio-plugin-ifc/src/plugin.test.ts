/**
 * `bio-plugin-ifc` 的 cordis 装配测试。
 *
 * 只验证"ctx 那一半"：槽位名、能力声明、dispose 时释放服务。
 * 路由/解析语义见 `http.test.ts` 与 `bio-ifc-webifc` 的测试。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import plugin, {
  IFC_PLUGIN_CAPABILITIES,
  IFC_PLUGIN_ID,
  IFC_SERVICE_NAME,
  IfcViewerService,
} from './index.ts'

test('默认插件一次装载就提供 ctx.ifc，并声明 ifc 能力', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(plugin)

  const service = ctx.get(IFC_SERVICE_NAME)
  assert.ok(service instanceof IfcViewerService, 'ctx.ifc 必须是 IfcViewerService')
  assert.equal(service.sessionId, undefined)
  assert.equal(plugin.id, IFC_PLUGIN_ID)
  assert.deepEqual(plugin.provides, ['ifc'])
  assert.deepEqual(plugin.capabilities, ['ifc.read', 'ifc.geometry'])
  assert.ok(IFC_PLUGIN_CAPABILITIES.includes('ifc.read'))

  await fiber.dispose()
  assert.equal(ctx.get(IFC_SERVICE_NAME), undefined, '卸载后槽位必须消失')
})

test('配置 maxFileBytes 生效：超过上限在分配字节前就 400', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(plugin, { maxFileBytes: 4 })
  try {
    const service = ctx.get(IFC_SERVICE_NAME) as IfcViewerService
    await assert.rejects(
      service.openBytes(new Uint8Array(8), 'too-big.ifc'),
      (error: unknown) =>
        error instanceof Error &&
        (error as { code?: string }).code === 'file-too-large',
    )
  } finally {
    await fiber.dispose()
  }
})

test('未打开文件时读接口给 no-session 409（不是空 200）', async () => {
  const service = new IfcViewerService({ log: () => {} })
  const isNoSession = (error: unknown): boolean =>
    error instanceof Error &&
    (error as { code?: string }).code === 'no-session' &&
    (error as { status?: number }).status === 409
  assert.throws(() => service.summary(), isNoSession)
  assert.throws(() => service.tree())
  assert.throws(() => service.elements(0, 10))
  assert.throws(() => service.element('40'))
  // M2：properties / geometry 走 Worker，是异步方法，拒绝也要带同样的 code/status。
  await assert.rejects(() => service.properties('40'), isNoSession)
  await assert.rejects(() => service.geometryPage(0, 10), isNoSession)
  await assert.rejects(() => service.geometryPageV2(0, 10, { normals: false }), isNoSession)
  // 没打开过文件时不应该起 Worker 线程（dispose 不报错）。
  service.dispose()
})
