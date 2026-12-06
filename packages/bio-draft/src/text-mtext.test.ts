/**
 * 文字排版契约：TEXT 对齐字段 / MTEXT 新实体。
 *
 * 验收重点（与 draft-rs 的 `text_mtext.rs` 互补）：
 *  1. 后端 JSON 里的对齐 / 对齐点 / 行距 / 方向进入契约，坏值单字段降级；
 *  2. `mtext` 成为认识的 kind（不再归 `other`），文本里的换行原样保留；
 *  3. 保存载荷把新字段转出（打开 → 存回不丢对齐与多行）；
 *  4. MTEXT 的悬空样式引用回退 Standard 并给出 `mtext` 类 warning。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createDocumentFromJson,
  createDraftService,
  createMemoryBackend,
  normalizeStyleReferences,
} from './document.ts'
import type { DraftBackend, DraftEntity } from './types.ts'

const RAW = {
  format: 'dxf',
  layers: ['标注'],
  entities: [
    {
      kind: 'text',
      raw_type: 'TEXT',
      layer: '标注',
      points: [1, 2],
      text: '居中文字',
      halign: 1,
      valign: 2,
      alignmentPoint: [11, 12, 0],
      rotation: 0.5,
      oblique: 0.2,
      widthFactor: 0.8,
      textHeight: 3.5,
      style: 'Standard',
    },
    {
      kind: 'mtext',
      raw_type: 'MTEXT',
      layer: '标注',
      points: [100, 200],
      text: '第一行\n第二行\n\n第四行',
      textHeight: 2.5,
      width: 50,
      rotation: 0.25,
      attachment: 5,
      widthFactor: 0.8,
      style: 'Standard',
      lineSpacing: 1.5,
      direction: 3,
    },
  ],
  bbox: [1, 2, 100, 200],
  skipped: 0,
}

function documentOf(raw: unknown) {
  return createDocumentFromJson(JSON.stringify(raw))
}

test('契约：TEXT 对齐字段进入图元', () => {
  const text = documentOf(RAW).entities({ kinds: ['text'] })[0]!
  assert.equal(text.halign, 1)
  assert.equal(text.valign, 2)
  assert.deepEqual(text.alignmentPoint, [11, 12, 0])
  assert.equal(text.rotation, 0.5)
  assert.equal(text.oblique, 0.2)
  assert.equal(text.widthFactor, 0.8)
  assert.equal(text.textHeight, 3.5)
})

test('契约：MTEXT 不再是 other，多行文本与排版字段可用', () => {
  const document = documentOf(RAW)
  assert.equal(document.skipped, 0)
  const mtext = document.entities({ kinds: ['mtext'] })[0]!
  assert.equal(mtext.kind, 'mtext')
  assert.equal(mtext.text, '第一行\n第二行\n\n第四行')
  assert.deepEqual(mtext.points, [100, 200])
  assert.equal(mtext.textHeight, 2.5)
  assert.equal(mtext.width, 50)
  assert.equal(mtext.rotation, 0.25)
  assert.equal(mtext.attachment, 5)
  assert.equal(mtext.widthFactor, 0.8)
  assert.equal(mtext.lineSpacing, 1.5)
  assert.equal(mtext.direction, 3)
})

test('契约：对齐/行距/方向的坏值单字段降级，不丢图元', () => {
  const document = documentOf({
    format: 'dxf',
    layers: ['0'],
    entities: [
      {
        kind: 'text',
        raw_type: 'TEXT',
        layer: '0',
        points: [0, 0],
        text: '坏对齐',
        halign: 9,
        valign: -1,
        alignmentPoint: ['x', 1, 2],
      },
      {
        kind: 'mtext',
        raw_type: 'MTEXT',
        layer: '0',
        points: [0, 0],
        text: '坏行距',
        lineSpacing: 0,
        direction: 2,
        attachment: 42,
      },
    ],
    bbox: [0, 0, 0, 0],
    skipped: 0,
  })
  const text = document.entities({ kinds: ['text'] })[0]!
  assert.equal(text.halign, undefined)
  assert.equal(text.valign, undefined)
  assert.equal(text.alignmentPoint, undefined)
  const mtext = document.entities({ kinds: ['mtext'] })[0]!
  assert.equal(mtext.lineSpacing, undefined)
  assert.equal(mtext.direction, undefined)
  assert.equal(mtext.attachment, undefined)
})

test('契约：mtext 的包围盒与查询按插入点工作', () => {
  const document = documentOf(RAW)
  const hits = document.entities({ bbox: { minX: 90, minY: 190, maxX: 110, maxY: 210 } })
  assert.equal(hits.length, 1)
  assert.equal(hits[0]!.kind, 'mtext')
})

test('保存：mtext 与 TEXT 新字段原样转出（后端 JSON）', async () => {
  let captured = ''
  const backend: DraftBackend = {
    name: 'capture',
    version: '0',
    read: () => JSON.stringify(RAW),
    write: (json) => {
      captured = json
      return new TextEncoder().encode(json)
    },
  }
  const service = createDraftService(backend)
  const document = await service.open(new Uint8Array([1]))
  await service.save({
    layers: document.layers,
    entities: document.entities(),
    textStyles: document.textStyles,
    dimStyles: document.dimStyles,
  })
  const payload = JSON.parse(captured) as { entities: Record<string, unknown>[] }
  const text = payload.entities.find((entity) => entity.kind === 'text')!
  assert.equal(text.halign, 1)
  assert.equal(text.valign, 2)
  assert.deepEqual(text.alignmentPoint, [11, 12, 0])
  const mtext = payload.entities.find((entity) => entity.kind === 'mtext')!
  assert.equal(mtext.text, '第一行\n第二行\n\n第四行')
  assert.equal(mtext.lineSpacing, 1.5)
  assert.equal(mtext.direction, 3)
  assert.equal(mtext.attachment, 5)
})

test('保存：MTEXT 引用不存在的文字样式回退 Standard 并给 warning', () => {
  const entity: DraftEntity = {
    kind: 'mtext',
    rawType: 'MTEXT',
    layer: '标注',
    points: [0, 0],
    text: '多行',
    style: '不存在的样式',
  }
  const normalized = normalizeStyleReferences({
    layers: ['标注'],
    entities: [entity],
    textStyles: [{ name: 'Standard', fontFamily: 'txt', height: 0, widthFactor: 1, oblique: 0 }],
    dimStyles: [
      {
        name: 'Standard',
        textHeight: 2.5,
        arrowSize: 2.5,
        extensionOffset: 0.625,
        extensionExtend: 1.25,
        dimLineGap: 0.625,
        precision: 2,
        scale: 1,
        textStyle: 'Standard',
      },
    ],
  })
  assert.equal(normalized.input.entities[0]!.style, 'Standard')
  assert.equal(normalized.warnings.length, 1)
  assert.equal(normalized.warnings[0]!.kind, 'mtext')
  assert.match(normalized.warnings[0]!.message, /多行文字样式/)
})

test('内存后端：mtext 走同一套降级与包围盒', async () => {
  const entities: DraftEntity[] = [
    {
      kind: 'mtext',
      rawType: 'MTEXT',
      layer: '标注',
      points: [5, 6],
      text: '甲\n乙',
      textHeight: 10,
      width: 100,
      attachment: 1,
    },
  ]
  const document = await createDraftService(
    createMemoryBackend({ entities, layers: ['标注'] }),
  ).open(new Uint8Array([1]))
  const mtext = document.entities()[0]!
  assert.equal(mtext.kind, 'mtext')
  assert.equal(mtext.text, '甲\n乙')
  assert.deepEqual(document.bbox, { minX: 5, minY: 6, maxX: 5, maxY: 6 })
})
