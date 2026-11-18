import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDocumentFromJson, createDraftService, createMemoryBackend } from './document.ts'
import type { DraftEntity } from './types.ts'

/** 一张最小的示意图纸：两条线、一个圆、一段文字，分属两个图层。 */
const SAMPLE: DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 6, 0] },
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 4, 6, 4] },
  { kind: 'circle', rawType: 'CIRCLE', layer: '柱', points: [0, 0, 0.3] },
  { kind: 'text', rawType: 'TEXT', layer: '标注', points: [3, 4], text: 'B1 300x600' },
  { kind: 'other', rawType: 'HATCH', layer: '填充', points: [] },
]

function sampleService() {
  return createDraftService(createMemoryBackend({ entities: SAMPLE }))
}

test('契约：打开图纸后可按图层查询', async () => {
  const service = sampleService()
  const document = await service.open(new Uint8Array([1]))

  assert.equal(document.format, 'dxf')
  assert.deepEqual(document.layers, ['梁', '柱', '标注', '填充'])
  assert.equal(document.entities().length, 5)
  assert.equal(document.entities({ layers: ['梁'] }).length, 2)
})

test('契约：按种类与图层组合过滤（AND 语义）', async () => {
  const document = await sampleService().open(new Uint8Array([1]))

  assert.equal(document.entities({ kinds: ['line'] }).length, 2)
  assert.equal(document.entities({ layers: ['梁'], kinds: ['circle'] }).length, 0)
})

test('契约：包围盒查询只做粗筛，排除无坐标的图元', async () => {
  const document = await sampleService().open(new Uint8Array([1]))

  const hits = document.entities({ bbox: { minX: -1, minY: -1, maxX: 1, maxY: 1 } })
  // 命中：圆（圆心 0,0）、第一条线的起点；HATCH 没有坐标，被排除
  assert.ok(hits.some((e) => e.kind === 'circle'))
  assert.ok(!hits.some((e) => e.kind === 'other'), '无坐标图元不应落进范围查询')
})

test('契约：文档包围盒与跳过计数如实暴露', async () => {
  const document = await sampleService().open(new Uint8Array([1]))

  assert.deepEqual(document.bbox, { minX: 0, minY: 0, maxX: 6, maxY: 4 })
  assert.equal(document.skipped, 1, 'HATCH 未被处理，必须如实计数')
})

test('契约：文字图元带内容', async () => {
  const document = await sampleService().open(new Uint8Array([1]))
  const texts = document.entities({ kinds: ['text'] })
  assert.equal(texts.length, 1)
  assert.equal(texts[0]!.text, 'B1 300x600')
})

test('契约：空文件显式失败，不返回空文档', async () => {
  await assert.rejects(() => sampleService().open(new Uint8Array()), /空文件/)
})

test('契约：后端返回的 JSON 可被直接包装成文档', () => {
  const json = JSON.stringify({
    format: 'dwg',
    layers: ['0'],
    entities: [{ kind: 'line', raw_type: 'LINE', layer: '0', points: [0, 0, 1, 1] }],
    bbox: [0, 0, 1, 1],
    skipped: 0,
  })
  const document = createDocumentFromJson(json)
  assert.equal(document.format, 'dwg')
  assert.equal(document.entities().length, 1)
  assert.equal(document.entities()[0]!.rawType, 'LINE')
})

test('契约：后端标识写进服务（供溯源）', async () => {
  const service = sampleService()
  assert.equal(service.backend, 'memory')
  assert.equal(typeof service.version, 'string')
})
