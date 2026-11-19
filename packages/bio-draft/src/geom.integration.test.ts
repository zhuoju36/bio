import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createGeomNodeBackend } from './geom-backend.ts'

/**
 * `draft-geom` 的 WASM 产物路径。
 *
 * 与 `draft-io.integration.test.ts` 同一套路：它是 Rust 仓库的**构建产物**
 * （不入库），探测多个位置；找不到就跳过——契约与语义由 Rust 侧的
 * 20 个原生测试锁住，这里验证的是跨语言边界上的接线。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const CANDIDATES = [
  resolve(HERE, '../../../draft-rs/pkg-geom/draft_geom.js'),
  resolve(HERE, '../../../../draft-rs/pkg-geom/draft_geom.js'),
  resolve(process.cwd(), '../draft-rs/pkg-geom/draft_geom.js'),
]
const MODULE_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP = MODULE_PATH === undefined
  ? '未找到 draft-geom 的 WASM 产物（先在 draft-rs 执行 cargo build -p draft-geom --target wasm32-unknown-unknown --release 与 wasm-bindgen）'
  : false

const line = (id: number, points: number[]) =>
  ({ id, kind: 'line' as const, rawType: 'LINE', layer: '梁', points })

test('集成：批量求交给出交点与参与图元 id', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  assert.equal(geom.name, 'draft-geom')
  assert.ok(geom.version.length > 0)

  const result = geom.intersections([
    line(1, [0, 0, 10, 10]),
    line(2, [0, 10, 10, 0]),
  ])
  assert.equal(result.points.length, 1)
  assert.deepEqual(result.points[0], { x: 5, y: 5, a: 1, b: 2 })
  assert.equal(result.testedPairs, 1)
  assert.equal(result.skipped, 0)
})

test('集成：不可求交的图元如实计入 skipped', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const result = geom.intersections([
    line(1, [0, 0, 10, 0]),
    line(2, [5, -5, 5, 5]),
    { id: 3, kind: 'text', rawType: 'TEXT', layer: '标注', points: [1, 1], text: 'B1' },
  ])
  assert.equal(result.points.length, 1)
  assert.equal(result.skipped, 1)
})

test('集成：求交结果直接喂给切分，两条交叉线变四段', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const entities = [line(1, [0, 0, 10, 10]), line(2, [0, 10, 10, 0])]

  const { points } = geom.intersections(entities)
  const result = geom.splitAtPoints(entities, points)

  assert.equal(result.splits.length, 2, '两条线都被切开')
  const total = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
  assert.equal(total, 4)
  assert.deepEqual(result.splits.map((split) => split.sourceId), [1, 2])
  assert.deepEqual(result.splits[0]!.pieces[0], {
    kind: 'line',
    layer: '梁',
    points: [0, 0, 5, 5],
  })
})

test('集成：圆在两个切点处断成两段弧', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const result = geom.splitAtPoints(
    [{ id: 4, kind: 'circle', rawType: 'CIRCLE', layer: '柱', points: [0, 0, 2] }],
    [
      { x: 2, y: 0 },
      { x: 0, y: 2 },
    ],
  )
  assert.equal(result.splits.length, 1)
  assert.equal(result.splits[0]!.pieces.length, 2)
  assert.ok(result.splits[0]!.pieces.every((piece) => piece.kind === 'arc'))
})

test('集成：切点不在图元上时不做任何改动', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const result = geom.splitAtPoints([line(1, [0, 0, 10, 0])], [{ x: 5, y: 3 }])
  assert.deepEqual(result.splits, [])
  assert.equal(result.skipped, 1)
})

test('集成：模块不是 draft-geom 时给出明确错误', { skip: SKIP }, () => {
  // 用 draft-io 的产物冒充：应明确拒绝，而不是静默算错
  const candidates = [
    resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
    resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
    resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
  ]
  const draftIo = candidates.find((candidate) => existsSync(candidate))
  if (draftIo === undefined) return
  assert.throws(
    () => createGeomNodeBackend({ modulePath: draftIo }).intersections([]),
    /不是 draft-geom 的 WASM 产物/,
  )
})

test('集成：批量修剪只保留两端交点之间的一段', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const result = geom.trimOuter(
    [line(1, [0, 0, 20, 0])],
    [line(2, [5, -5, 5, 5]), line(3, [15, -5, 15, 5])],
  )
  assert.equal(result.splits.length, 1)
  assert.deepEqual(result.splits[0]!.pieces[0], {
    kind: 'line',
    layer: '梁',
    points: [5, 0, 15, 0],
  })
  assert.equal(result.skipped, 0)
})

test('集成：批量修剪只切一刀时跳过而不是猜', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const result = geom.trimOuter([line(1, [0, 0, 20, 0])], [line(2, [5, -5, 5, 5])])
  assert.deepEqual(result.splits, [])
  assert.equal(result.skipped, 1)
})

test('集成：批量延伸把两端都接到最近边界', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const result = geom.extendEnds(
    [line(1, [5, 0, 15, 0])],
    [line(2, [0, -5, 0, 5]), line(3, [20, -5, 20, 5])],
  )
  assert.equal(result.splits.length, 1)
  assert.deepEqual(result.splits[0]!.pieces[0]!.points, [0, 0, 20, 0])
})

test('集成：求交+切分一次调用与两步结果一致', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const entities = [line(1, [0, 0, 10, 10]), line(2, [0, 10, 10, 0])]

  const combined = geom.breakAtIntersections(entities)
  assert.equal(combined.intersections, 1)
  assert.equal(combined.splits.length, 2)
  assert.equal(
    combined.splits.reduce((sum, split) => sum + split.pieces.length, 0),
    4,
  )

  // 与"先求交、再按点切分"等价
  const { points } = geom.intersections(entities)
  const twoStep = geom.splitAtPoints(entities, points)
  assert.deepEqual(combined.splits, twoStep.splits)
})

test('集成：三条线交于一点时交点去重', { skip: SKIP }, () => {
  const geom = createGeomNodeBackend({ modulePath: MODULE_PATH! })
  const result = geom.breakAtIntersections([
    line(1, [-5, 0, 5, 0]),
    line(2, [0, -5, 0, 5]),
    line(3, [-5, -5, 5, 5]),
  ])
  assert.equal(result.intersections, 1, '同一交点只算一个')
  assert.equal(result.splits.length, 3)
})
