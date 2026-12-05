/**
 * 块属性（INSERT ATTRIB）的显示与写回。
 *
 * 守三件事：
 *  - 视口按插入变换显示属性文本（显示缓存，不写回图元）；
 *  - 属性面板读到的 selectionInfo 带 tag/value，写回走撤销栈；
 *  - 保存载荷确实带 attributes（保存往返由真机验证）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { attributePieces, expandInsert } from '../blocks.js'
import { installDom, insertsOf, mountViewport } from './helpers.js'

const BLOCKS = [
  {
    name: 'SYM',
    basePoint: [0, 0, 0],
    entities: [{ kind: 'line', layer: '0', points: [0, 0, 10, 0] }],
  },
]

test('块属性显示：按插入变换定位，默认不混进纯几何展开', () => {
  const insert = {
    kind: 'insert',
    layer: '0',
    blockName: 'SYM',
    points: [100, 200],
    scale: [2, 2, 1],
    rotation: Math.PI / 2,
    attributes: [{ tag: 'NO', value: 'B1' }],
  }
  const pieces = attributePieces(insert)
  assert.equal(pieces.length, 1)
  assert.equal(pieces[0].kind, 'text')
  assert.equal(pieces[0].text, 'NO=B1')
  assert.equal(pieces[0].attribute, true)
  assert.equal(pieces[0].tag, 'NO')
  // 局部 (0, -20)（比例 2 × 行距 10）旋转 90° → 世界 (120, 200)
  assert.ok(Math.abs(pieces[0].points[0] - 120) < 1e-9)
  assert.ok(Math.abs(pieces[0].points[1] - 200) < 1e-9)

  const geometryOnly = expandInsert(insert, BLOCKS)
  assert.equal(geometryOnly.length, 1, '默认展开只有块内几何')
  assert.equal(geometryOnly[0].kind, 'line')
  const displayed = expandInsert(insert, BLOCKS, 0, { includeAttributes: true })
  assert.equal(displayed.length, 2, '显示口径额外带一条属性文本')
  assert.equal(displayed[1].text, 'NO=B1')
})

test('块属性显示：嵌套插入的属性也随外层展开显示', () => {
  const blocks = [
    ...BLOCKS,
    {
      name: 'OUTER',
      basePoint: [0, 0, 0],
      entities: [
        {
          kind: 'insert',
          layer: '0',
          blockName: 'SYM',
          points: [10, 0],
          attributes: [{ tag: 'NO', value: 'N1' }],
        },
      ],
    },
  ]
  const pieces = expandInsert(
    { kind: 'insert', layer: '0', blockName: 'OUTER', points: [100, 100] },
    blocks,
    0,
    { includeAttributes: true },
  )
  assert.ok(pieces.some((piece) => piece.kind === 'line'))
  assert.ok(pieces.some((piece) => piece.kind === 'text' && piece.text === 'NO=N1'))
})

test('属性面板：selectionInfo 带 tag/value，编辑值写回且可撤销', async () => {
  installDom()
  const { api, dispose } = await mountViewport()
  try {
    const insert = insertsOf(api, 'COLUMN')[0]
    assert.ok(
      (insert.preview ?? []).some(
        (piece) => piece.kind === 'text' && piece.attribute === true && piece.text === 'NO=C1',
      ),
      '视口显示块属性文本',
    )

    api.editor.select(insert.id)
    const info = api.selectionInfo()
    assert.equal(info.entities[0].kind, 'insert')
    assert.equal(info.entities[0].blockName, 'COLUMN')
    assert.deepEqual(info.entities[0].attributes, [{ tag: 'NO', value: 'C1' }])

    const changed = api.setInsertAttributeValue(insert.id, 'NO', 'C9')
    assert.equal(changed.ok, true)
    assert.deepEqual(api.selectionInfo().entities[0].attributes, [{ tag: 'NO', value: 'C9' }])
    assert.ok(
      (insert.preview ?? []).some((piece) => piece.text === 'NO=C9'),
      '改值后显示缓存同步刷新',
    )

    api.undo()
    assert.deepEqual(api.selectionInfo().entities[0].attributes, [{ tag: 'NO', value: 'C1' }])
    assert.ok((insert.preview ?? []).some((piece) => piece.text === 'NO=C1'))

    // 可读失败：不存在的 tag / 不是插入
    const missing = api.setInsertAttributeValue(insert.id, 'NOPE', 'X')
    assert.equal(missing.ok, false)
    assert.match(missing.message, /没有属性/)
    const line = api.editor.entities.find((entity) => entity.kind === 'line')
    assert.equal(api.setInsertAttributeValue(line.id, 'NO', 'X').ok, false)
  } finally {
    dispose()
  }
})

test('块属性：保存载荷带 attributes（保存往返的前半段）', async () => {
  const { savedBodies } = installDom()
  const { api, dispose } = await mountViewport()
  try {
    const insert = insertsOf(api, 'COLUMN')[1]
    assert.equal(api.setInsertAttributeValue(insert.id, 'NO', 'C22').ok, true)
    const saved = await api.saveFileAs('attrs.dxf')
    assert.equal(saved.ok, true)
    assert.equal(saved.path.endsWith('attrs.dxf'), true)
    const body = savedBodies.at(-1)
    assert.ok(body !== undefined, '保存请求体应被记录')
    assert.ok(
      body.entities.some(
        (entity) =>
          entity.kind === 'insert' &&
          entity.attributes?.some(
            (attribute) => attribute.tag === 'NO' && attribute.value === 'C22',
          ),
      ),
      '保存载荷应包含改后的属性值',
    )
    assert.ok(Array.isArray(body.blocks) && body.blocks.length >= 2)
  } finally {
    dispose()
  }
})
