import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DrawingStore, entityBBox } from './drawings.ts'

test('创建图纸时分配递增 id，并保证图层含 "0"', () => {
  const store = new DrawingStore()
  const first = store.create({
    name: '一层平面',
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 1, 0] },
      { kind: 'circle', layer: '轴网', points: [0, 0, 1] },
    ],
  })
  assert.equal(first.id, 'd1')
  assert.equal(first.name, '一层平面')
  assert.deepEqual(first.layers, ['0', '梁', '轴网'])
  assert.deepEqual(
    first.entities.map((entity) => entity.id),
    [1, 2],
  )
  assert.equal(store.create().id, 'd2')
})

test('rawType 由 kind 推导，也可显式给', () => {
  const store = new DrawingStore()
  const record = store.create({
    entities: [
      { kind: 'line', layer: '0', points: [0, 0, 1, 0] },
      { kind: 'other', rawType: 'SPLINE', layer: '0', points: [] },
    ],
  })
  assert.equal(record.entities[0]?.rawType, 'LINE')
  assert.equal(record.entities[1]?.rawType, 'SPLINE')
})

test('list 给摘要，get 给记录，不存在则为 undefined', () => {
  const store = new DrawingStore()
  store.create({ entities: [{ kind: 'line', layer: '0', points: [0, 0, 2, 3] }] })
  const [summary] = store.list()
  assert.equal(summary?.id, 'd1')
  assert.equal(summary?.entities, 1)
  assert.deepEqual(summary?.bbox, { minX: 0, minY: 0, maxX: 2, maxY: 3 })
  assert.equal(store.get('d9'), undefined)
})

test('require 失败时列出可用图纸（模型据此自我修正）', () => {
  const store = new DrawingStore()
  assert.throws(() => store.require('d1'), /当前没有任何图纸/)
  store.create()
  store.create()
  assert.throws(() => store.require('d9'), /图纸不存在：d9。当前可用：d1、d2/)
})

test('close 释放图纸', () => {
  const store = new DrawingStore()
  store.create()
  assert.equal(store.close('d1'), true)
  assert.equal(store.close('d1'), false)
  assert.equal(store.get('d1'), undefined)
})

test('replace 整批换图元并提升版本号', () => {
  const store = new DrawingStore()
  store.create({ layers: ['梁'], entities: [{ kind: 'line', layer: '梁', points: [0, 0, 1, 0] }] })
  const replaced = store.replace('d1', [{ kind: 'circle', layer: '梁', points: [0, 0, 2] }])
  assert.equal(replaced.version, 2)
  assert.equal(replaced.entities.length, 1)
  assert.equal(replaced.entities[0]?.kind, 'circle')
})

test('allocateId 只增不减，不复用已删图元的 id', () => {
  const store = new DrawingStore()
  store.create({ entities: [{ kind: 'line', layer: '0', points: [0, 0, 1, 0] }] })
  assert.equal(store.allocateId('d1'), 2)
  store.replace('d1', [])
  assert.equal(store.allocateId('d1'), 3)
})

test('applySplits：第一段沿用原 id，其余段分配新 id', () => {
  const store = new DrawingStore()
  const before = store.create({
    layers: ['梁'],
    entities: [{ kind: 'line', layer: '梁', points: [0, 0, 10, 0] }],
  })
  const applied = store.applySplits('d1', [
    {
      sourceId: before.entities[0]!.id,
      pieces: [
        { kind: 'line', layer: '梁', points: [0, 0, 5, 0] },
        { kind: 'line', layer: '梁', points: [5, 0, 10, 0] },
      ],
    },
  ])
  assert.equal(applied.removed, 1)
  assert.equal(applied.created, 1)
  assert.deepEqual(applied.newIds, [2])
  assert.equal(applied.version, 2)

  const after = store.require('d1')
  assert.deepEqual(
    after.entities.map((entity) => entity.id),
    [1, 2],
  )
  assert.deepEqual(after.entities[0]?.points, [0, 0, 5, 0])
})

test('applySplits 空结果不提升版本号', () => {
  const store = new DrawingStore()
  store.create()
  const applied = store.applySplits('d1', [])
  assert.equal(applied.version, 1)
  assert.equal(store.require('d1').version, 1)
})

test('包围盒对圆按半径外扩，对文字等无几何图元返回 null', () => {
  const circle = entityBBox({ id: 1, kind: 'circle', rawType: 'CIRCLE', layer: '0', points: [5, 5, 2] })
  assert.deepEqual(circle, { minX: 3, minY: 3, maxX: 7, maxY: 7 })
  assert.equal(
    entityBBox({ id: 2, kind: 'other', rawType: 'SPLINE', layer: '0', points: [] }),
    null,
  )
})
