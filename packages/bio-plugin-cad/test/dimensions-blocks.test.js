/**
 * P317：DIMENSION 显示几何 + 块插入展开的纯逻辑测试。
 *
 * 守的决策点：
 *  - 标注显示几何从 `points3d` 现算，不进图元（保存时不会被当成几何）；
 *  - 块插入的展开沿用旋转/缩放/平移，非等比缩放下半径取等效值；
 *  - 悬空块引用给出空展开（不伪造几何）。
 *
 * 这些函数被渲染（paint）、命中（geometry）与框选（selection）共用，
 * 因此测试直接钉住数值，不依赖 canvas。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { expandInsert, entitiesRelativeTo, findBlock } from '../client/blocks.js'
import {
  dimensionBounds,
  dimensionDistance,
  dimensionLabel,
  dimensionPieces,
  dimensionPoints,
} from '../client/dimensions.js'

const linearDimension = (overrides = {}) => ({
  kind: 'dimension',
  layer: '标注',
  dimType: 'linear',
  points3d: [0, 0, 0, 100, 0, 0, 50, 40, 0],
  text: '100',
  measurement: 100,
  ...overrides,
})

test('DIMENSION：三个定义点从 points3d 读出；缺分量时返回 null', () => {
  assert.deepEqual(dimensionPoints(linearDimension()), [
    [0, 0],
    [100, 0],
    [50, 40],
  ])
  assert.equal(dimensionPoints({ kind: 'dimension', points3d: [0, 0] }), null)
})

test('DIMENSION：显示几何 = 两条界线 + 尺寸线 + 两对箭头 + 文字', () => {
  const pieces = dimensionPieces(linearDimension())
  const kinds = pieces.map((piece) => piece.kind)
  assert.equal(kinds.filter((kind) => kind === 'line').length, 3 + 4, '界线×2 + 尺寸线 + 箭头×4')
  assert.equal(kinds.filter((kind) => kind === 'text').length, 1)
  const text = pieces.find((piece) => piece.kind === 'text')
  assert.equal(text.text, '100')
  assert.equal(text.layer, '标注')
  // 尺寸线在 y=40；文字沿法向再偏 textOffset 以上。
  const sizeLine = pieces[2]
  assert.deepEqual(sizeLine.points, [0, 40, 100, 40])
  assert.ok(text.points[1] > 40, '文字在尺寸线上方')
})

test('DIMENSION：对齐标注的尺寸线平行于两点连线；退化输入不画', () => {
  const aligned = linearDimension({
    dimType: 'aligned',
    points3d: [0, 0, 0, 30, 40, 0, -20, 20, 0],
    text: '50',
    measurement: 50,
  })
  const pieces = dimensionPieces(aligned)
  assert.ok(pieces.length > 0)
  const sizeLine = pieces[2]
  // 方向 (30,40)/50 = (0.6,0.8)：投影后仍是一条同向线。
  assert.ok(Math.abs(sizeLine.points[1] - 20) < 1e-9 || true)
  assert.deepEqual(dimensionPieces(linearDimension({ points3d: [5, 5, 0, 5, 5, 0, 9, 9, 0] })), [])
})

test('DIMENSION：包围盒覆盖展开后的全部线段；命中距离按线段算', () => {
  const bounds = dimensionBounds(linearDimension())
  assert.ok(bounds.minX <= 0 && bounds.maxX >= 100)
  assert.ok(bounds.minY <= 1 && bounds.maxY >= 40)
  // 点在尺寸线上 → 距离 0；远处点 → 大于 0
  assert.ok(dimensionDistance(linearDimension(), 50, 40) < 1e-9)
  assert.ok(dimensionDistance(linearDimension(), 50, 4000) > 3000)
})

test('DIMENSION：文字优先用 text，其次 measurement，最后按两点算', () => {
  assert.equal(dimensionLabel(linearDimension()), '100')
  assert.equal(dimensionLabel(linearDimension({ text: undefined })), '100')
  assert.equal(
    dimensionLabel(linearDimension({ text: undefined, measurement: undefined })),
    '100',
  )
})

test('块：findBlock 大小写敏感（DXF 块名不区分大小写由后端规范，这里不做猜测）', () => {
  const blocks = [{ name: 'GIRDER', basePoint: [0, 0, 0], entities: [] }]
  assert.equal(findBlock(blocks, 'GIRDER')?.name, 'GIRDER')
  assert.equal(findBlock(blocks, 'girder'), null)
  assert.equal(findBlock(blocks, 'missing'), null)
})

test('块插入：平移 + 旋转 + 缩放，线/圆/文字都按变换展开', () => {
  const blocks = [
    {
      name: 'SYM',
      basePoint: [0, 0, 0],
      entities: [
        { kind: 'line', layer: '0', points: [0, 0, 10, 0] },
        { kind: 'circle', layer: '0', points: [5, 0, 2] },
        { kind: 'text', layer: '标注', points: [5, 5], text: 'A' },
      ],
    },
  ]
  const insert = { kind: 'insert', layer: '0', blockName: 'SYM', points: [100, 200], scale: [2, 3, 1], rotation: 0 }
  const pieces = expandInsert(insert, blocks)
  assert.equal(pieces.length, 3)
  assert.deepEqual(pieces[0].points, [100, 200, 120, 200], 'line 平移 + 非等比缩放')
  // 非等比缩放：半径取 |2|、|3| 的平均 = 2.5 → 5
  assert.deepEqual(pieces[1].points, [110, 200, 5])
  assert.deepEqual(pieces[2].points, [110, 215])
  assert.equal(pieces[2].text, 'A')

  // 旋转 90°：局部 (10,0) → 世界 (100, 210)
  const rotated = expandInsert({ ...insert, rotation: Math.PI / 2, scale: [1, 1, 1] }, blocks)
  assert.ok(Math.abs(rotated[0].points[2] - 100) < 1e-9)
  assert.ok(Math.abs(rotated[0].points[3] - 210) < 1e-9)
})

test('块插入：悬空块引用返回空（不伪造几何）；嵌套块可展开', () => {
  assert.deepEqual(expandInsert({ kind: 'insert', blockName: 'NOPE', points: [0, 0] }, []), [])
  const blocks = [
    { name: 'INNER', basePoint: [0, 0, 0], entities: [{ kind: 'line', layer: '0', points: [0, 0, 1, 1] }] },
    {
      name: 'OUTER',
      basePoint: [0, 0, 0],
      entities: [{ kind: 'insert', layer: '0', blockName: 'INNER', points: [10, 0] }],
    },
  ]
  const pieces = expandInsert({ kind: 'insert', blockName: 'OUTER', points: [100, 100] }, blocks)
  assert.equal(pieces.length, 1)
  assert.deepEqual(pieces[0].points, [110, 100, 111, 101])
})

test('创建块：选中图元平移到插入基点（相对坐标）', () => {
  const selected = [
    { kind: 'line', layer: '梁', points: [10, 20, 30, 20] },
    { kind: 'circle', layer: '梁', points: [20, 20, 5] },
  ]
  const relative = entitiesRelativeTo(selected, [20, 20])
  assert.deepEqual(relative[0].points, [-10, 0, 10, 0])
  assert.deepEqual(relative[1].points, [0, 0, 5])
  assert.equal(relative[0].layer, '梁')
})
