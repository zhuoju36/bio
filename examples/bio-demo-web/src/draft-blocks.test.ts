/**
 * `/api/draft/blocks` 的纯函数测试：请求校验、按名筛选、可读错误。
 *
 * 真机链路（sidecar --block-names / wasm 读 DXF）在验收脚本里验证；这里钉住
 * "名字匹配与去重"的口径，避免三条入口（打开 / 参照 / 按需加载）漂移。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DRAFT_BLOCKS_MAX_NAMES,
  draftBlockCatalog,
  draftBlocksNotFoundMessage,
  draftBlocksRequest,
  selectDraftBlocks,
} from './draft-blocks.ts'
import type { DraftBlock } from '@building-in-one/bio-draft'

const block = (name: string, count = 1): DraftBlock => ({
  name,
  basePoint: [0, 0, 0],
  entities: Array.from({ length: count }, (_, index) => ({
    kind: 'line' as const,
    rawType: 'LINE',
    layer: '0',
    points: [0, 0, index + 1, 0],
  })),
})

test('请求：接受 blocks / names 两种字段，去空白与去重（大小写不敏感）', () => {
  assert.deepEqual(draftBlocksRequest({ blocks: [' B1 ', 'b1', 'B2', ''] }), {
    ok: true,
    names: ['B1', 'B2'],
  })
  assert.deepEqual(draftBlocksRequest({ names: ['PLATE'] }), {
    ok: true,
    names: ['PLATE'],
  })
})

test('请求：缺字段 / 非数组 / 空列表 / 类型错都给可读原因', () => {
  for (const payload of [
    null,
    'B1',
    {},
    { blocks: 'B1' },
    { blocks: [] },
    { blocks: ['  '] },
    { blocks: ['B1', 1] },
    { blocks: undefined, names: null },
  ]) {
    const result = draftBlocksRequest(payload)
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(payload)}`)
    if (result.ok === false) assert.ok(result.message.length > 0)
  }
})

test('请求：超过上限拒绝（防止一次拉爆整张图的块）', () => {
  const names = Array.from({ length: DRAFT_BLOCKS_MAX_NAMES + 1 }, (_, index) => `B${index}`)
  const result = draftBlocksRequest({ blocks: names })
  assert.equal(result.ok, false)
  if (result.ok === false) assert.match(result.message, /最多加载/)
})

test('筛选：块名不区分大小写；未找到的名字原样保留', () => {
  const blocks = [block('GIRDER', 2), block('PLATE')]
  const selected = selectDraftBlocks(blocks, ['girder', 'NOPE', 'PLATE', 'GIRDER'])
  assert.deepEqual(
    selected.blocks.map((entry) => entry.name),
    ['GIRDER', 'PLATE'],
  )
  assert.deepEqual(selected.missing, ['NOPE'])
  assert.equal(selected.blocks[0]!.entities.length, 2, '返回的是完整定义')
})

test('筛选：全都没找到时错误里列出请求名与候选', () => {
  const message = draftBlocksNotFoundMessage('big.dwg', ['A', 'B'], [
    { name: 'GIRDER' },
    { name: 'PLATE' },
  ])
  assert.match(message, /big\.dwg/)
  assert.match(message, /A、B/)
  assert.match(message, /GIRDER、PLATE/)
  assert.match(
    draftBlocksNotFoundMessage('empty.dxf', ['A'], []),
    /没有块定义/,
  )
})

test('块名清单：referenced 同时看顶层与块内嵌套 INSERT', () => {
  const blocks = [
    {
      name: 'BEAM',
      basePoint: [0, 0, 0] as const,
      entities: [
        {
          kind: 'insert' as const,
          rawType: 'INSERT',
          layer: '0',
          points: [0, 0],
          blockName: 'COLUMN',
        },
      ],
    },
    block('COLUMN'),
    block('UNUSED'),
  ]
  const catalog = draftBlockCatalog(blocks, [
    { kind: 'insert', rawType: 'INSERT', layer: '0', points: [0, 0], blockName: 'BEAM' },
    { kind: 'line', rawType: 'LINE', layer: '0', points: [0, 0, 1, 0] },
  ])
  assert.deepEqual(
    catalog.map((entry) => [entry.name, entry.referenced, entry.entityCount]),
    [
      ['BEAM', true, 1],
      ['COLUMN', true, 1],
      ['UNUSED', false, 1],
    ],
  )
})
