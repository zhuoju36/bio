/**
 * 列式二进制编解码测试。
 *
 * 编码在 JS、解码在 JS，但格式必须与 Rust 的 `parcel.rs` 逐字节一致——
 * 所以关键用例是把 JS 编出来的字节喂给 wasm，再解 wasm 返回的字节。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { decodeBreak, decodeSplits, encodeEntities } from '../client/parcel.js'

const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))
const CANDIDATES = [
  resolve(HERE, '../../../../draft-rs/pkg-geom/draft_geom.js'),
  resolve(HERE, '../../../../../draft-rs/pkg-geom/draft_geom.js'),
  resolve(process.cwd(), '../draft-rs/pkg-geom/draft_geom.js'),
]
const MODULE_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP = MODULE_PATH === undefined ? '未找到 draft-geom 的 WASM 产物' : false

const line = (id, points) => ({ id, kind: 'line', layer: '梁', points })

test('parcel：编码带正确的魔数与前缀', () => {
  const bytes = encodeEntities([line(1, [0, 0, 10, 0])])
  assert.deepEqual([...bytes.subarray(0, 4)], [0x44, 0x47, 0x50, 0x31], 'DGP1')
  const view = new DataView(bytes.buffer)
  assert.equal(view.getUint32(4, true), 1, '图元数')
  assert.equal(view.getUint32(8, true), 1, '图层数')
})

test('parcel：JS 编码 → wasm 求交切分 → JS 解码', { skip: SKIP }, () => {
  const geom = require(MODULE_PATH)
  const entities = [line(1, [0, 0, 10, 10]), line(2, [0, 10, 10, 0])]

  const response = geom.break_at_intersections_bytes(encodeEntities(entities))
  const result = decodeBreak(response)

  assert.equal(result.intersections, 1)
  assert.equal(result.splits.length, 2)
  const pieces = result.splits.flatMap((split) => split.pieces)
  assert.equal(pieces.length, 4)
  assert.ok(pieces.every((piece) => piece.kind === 'line'))
  assert.ok(pieces.every((piece) => piece.layer === '梁'))
  assert.deepEqual(pieces[0].points, [0, 0, 5, 5])
})

test('parcel：与 JSON 通道结果一致', { skip: SKIP }, () => {
  const geom = require(MODULE_PATH)
  const entities = [line(1, [0, 0, 10, 10]), line(2, [0, 10, 10, 0]), line(3, [0, 2, 10, 2])]

  const binary = decodeBreak(geom.break_at_intersections_bytes(encodeEntities(entities)))
  const json = JSON.parse(geom.break_at_intersections(JSON.stringify({ entities })))

  assert.equal(binary.intersections, json.intersections)
  assert.deepEqual(
    binary.splits.map((split) => [split.sourceId, split.pieces.map((piece) => piece.points)]),
    json.splits.map((split) => [split.sourceId, split.pieces.map((piece) => piece.points)]),
  )
})

test('parcel：错误魔数明确拒绝', () => {
  assert.throws(() => decodeBreak(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])), /DGR1/)
})

test('parcel：场景句柄（创建 / 中断 / 修剪 / 释放）', { skip: SKIP }, () => {
  const geom = require(MODULE_PATH)
  // 目标线两端各被一条边界切开
  const entities = [
    line(1, [0, 0, 10, 0]),
    line(2, [2, -5, 2, 5]),
    line(3, [8, -5, 8, 5]),
  ]
  const handle = geom.scene_create(encodeEntities(entities))
  assert.ok(handle > 0)

  const trimmed = decodeSplits(geom.scene_trim_outer(handle, new Uint32Array([1]), new Uint32Array([2, 3])))
  assert.equal(trimmed.splits.length, 1)
  assert.deepEqual(trimmed.splits[0].pieces[0].points, [2, 0, 8, 0])
  // 场景通道给每段分配 id：第一段沿用原 id，其余用服务端 id（≥1e9）
  assert.equal(trimmed.splits[0].pieces[0].id, trimmed.splits[0].sourceId)
  assert.ok(trimmed.splits[0].pieces.every((piece) => typeof piece.id === 'number'))

  const broken = decodeBreak(geom.scene_break_at_intersections(handle))
  assert.equal(broken.intersections, 2)

  assert.equal(geom.scene_drop(handle), true)
  assert.throws(() => geom.scene_break_at_intersections(handle), /不存在/)
})
