/**
 * P4 曲面/网格合批模块单测（子进程里加载真 three）。
 *
 * 覆盖：分组键、分块/记录映射、选中只改色、增量原地更新、拓扑变化只重建
 * 分组、LOD（bbox 占位 + 拾取不受影响）、删除、边界线、Gumball 预览。
 */
import assert from 'node:assert/strict'
import { register } from 'node:module'

register(new URL('./three-loader.mjs', import.meta.url))

const THREE = await import('three')
const { SurfaceBatchBuilder, proxyBoxGeometry, surfaceGroupKeyOf } = await import(
  '../geo-surface-batch.js'
)

/** 网格曲面：n×n 四边形 → 2n² 三角形；带外边界折线。 */
function gridSurface(id, options = {}) {
  const cells = options.cells ?? 8
  const size = options.size ?? 1
  const offset = options.offset ?? [0, 0, 0]
  const rows = cells + 1
  const positions = new Float32Array(rows * rows * 3)
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < rows; column += 1) {
      const index = row * rows + column
      positions[index * 3] = offset[0] + (column / cells) * size
      positions[index * 3 + 1] = offset[1] + (row / cells) * size
      positions[index * 3 + 2] = offset[2]
    }
  }
  const indices = new Uint32Array(cells * cells * 6)
  let cursor = 0
  for (let row = 0; row < cells; row += 1) {
    for (let column = 0; column < cells; column += 1) {
      const a = row * rows + column
      const b = a + 1
      const c = a + rows
      const d = c + 1
      indices[cursor] = a
      indices[cursor + 1] = b
      indices[cursor + 2] = d
      indices[cursor + 3] = a
      indices[cursor + 4] = d
      indices[cursor + 5] = c
      cursor += 6
    }
  }
  const edge = []
  const corner = (row, column) => {
    const index = row * rows + column
    return [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]]
  }
  const border = []
  for (let column = 0; column < cells; column += 1) border.push(corner(0, column))
  for (let row = 0; row < cells; row += 1) border.push(corner(row, cells))
  for (let column = cells; column > 0; column -= 1) border.push(corner(cells, column))
  for (let row = cells; row > 0; row -= 1) border.push(corner(row, 0))
  for (let index = 0; index < border.length; index += 1) {
    const a = border[index]
    const b = border[(index + 1) % border.length]
    edge.push(a[0], a[1], a[2], b[0], b[1], b[2])
  }
  return {
    id,
    kind: 'polysurface',
    variant: 'surface',
    base: options.base ?? 0x4cc2ff,
    locked: options.locked === true,
    selected: options.selected === true,
    positions,
    indices,
    normals: null,
    baseColors: options.baseColors ?? null,
    edgePositions: new Float32Array(edge),
    lod: options.lod === 'proxy' ? 'proxy' : 'full',
    bounds: {
      min: [offset[0], offset[1], offset[2]],
      max: [offset[0] + size, offset[1] + size, offset[2]],
    },
  }
}

/** 三角网格（MeshStandardMaterial 通道）：同样用网格四边形。 */
function meshEntry(id, options = {}) {
  const entry = gridSurface(id, options)
  return {
    ...entry,
    kind: 'mesh',
    variant: 'mesh',
    edgePositions: null,
    normals: null,
    base: options.base ?? 0x9aa4b2,
  }
}

function raycast(builder, origin, direction) {
  const raycaster = new THREE.Raycaster(
    new THREE.Vector3(origin[0], origin[1], origin[2]),
    new THREE.Vector3(direction[0], direction[1], direction[2]).normalize(),
  )
  return raycaster.intersectObjects(builder.pickables, false)
}

const results = []
function group(label, detail) {
  results.push({ label, ...detail })
}

/* 1) 分组/分块/id→记录映射 ------------------------------------------------ */
{
  const builder = new SurfaceBatchBuilder({
    background: 0x0b1015,
    selected: 0xffb454,
    locked: 0x8b929c,
  })
  builder.addEntry(gridSurface('sf-a', { offset: [0, 0, 0] }))
  builder.addEntry(gridSurface('sf-b', { offset: [2, 0, 0], selected: true }))
  builder.addEntry(gridSurface('sf-locked', { offset: [4, 0, 0], locked: true }))
  builder.addEntry(
    gridSurface('sf-proxy', { offset: [6, 0, 0], lod: 'proxy' }),
  )
  builder.addEntry(meshEntry('ms-a', { offset: [0, 2, 0] }))
  builder.addEntry(meshEntry('ms-locked', { offset: [2, 2, 0], locked: true }))
  builder.build()
  const info = builder.info()
  assert.equal(info.records, 6, '记录数 = 条目数')
  assert.equal(info.pickProxies, 6, '每个对象一个拾取代理')
  assert.equal(info.lodProxy, 1, '一个对象处于 bbox 占位档')
  assert.equal(info.lodFull, 5)
  assert.equal(info.groups, 4, `分组键应只按材质语义+LOD：${info.groups}`)
  assert.equal(info.meshObjects, 4, '四个材质/LOD 分组各一个 Mesh 分块')
  assert.equal(info.edgeObjects, 1, '只有完整档曲面分块带边界线')
  assert.equal(info.drawObjects, 5)
  for (const id of ['sf-a', 'sf-b', 'sf-locked', 'sf-proxy', 'ms-a', 'ms-locked']) {
    const range = builder.ranges.get(id)
    assert.ok(range !== undefined, `id → 记录映射存在：${id}`)
    assert.equal(range.record.id, id)
    assert.equal(range.chunk.positions.length, range.chunk.vertexCount * 3)
  }
  // bbox 占位：24 顶点 / 12 三角形。
  const proxyRecord = builder.ranges.get('sf-proxy').record
  assert.equal(proxyRecord.vertexCount, 24)
  assert.equal(proxyRecord.triangleCount, 12)
  // 顶点色通道：曲面 RGBA、网格 RGB。
  assert.equal(builder.ranges.get('sf-a').chunk.geometry.attributes.color.itemSize, 4)
  assert.equal(builder.ranges.get('ms-a').chunk.geometry.attributes.color.itemSize, 3)
  const box = proxyBoxGeometry({ min: [-1, -1, -1], max: [1, 1, 1] })
  assert.equal(box.positions.length, 24 * 3)
  assert.equal(box.indices.length, 36)
  group('分组/分块/id→记录映射', { info })
  builder.dispose()
}

/* 2) 选中/高亮只改颜色 ---------------------------------------------------- */
{
  const builder = new SurfaceBatchBuilder({
    background: 0x0b1015,
    selected: 0xffb454,
    locked: 0x8b929c,
  })
  builder.addEntry(gridSurface('sf-a'))
  builder.addEntry(gridSurface('sf-b', { offset: [2, 0, 0] }))
  builder.build()
  const a = builder.ranges.get('sf-a')
  const b = builder.ranges.get('sf-b')
  const geometry = a.chunk.geometry
  const colorArray = geometry.attributes.color
  const positionsBefore = Float32Array.from(a.chunk.positions)
  const colorsBefore = Float32Array.from(a.chunk.colors)
  // a/b 在同一分块里共享颜色数组：只取 b 自己的顶点区间做基线。
  const bStart = b.record.vertexStart * 4
  const bEnd = bStart + b.record.vertexCount * 4
  const bColorsBefore = a.chunk.colors.slice(bStart, bEnd)
  const updated = builder.updateSelection(new Set(['sf-a']), ['sf-a'])
  assert.equal(updated, 1)
  assert.equal(a.record.selected, true)
  assert.equal(a.chunk.geometry, geometry, '选中不能重建几何')
  assert.equal(a.chunk.geometry.attributes.color, colorArray, '颜色属性对象不变')
  assert.deepEqual(
    Array.from({ length: positionsBefore.length }, (_, index) => a.chunk.positions[index]),
    Array.from(positionsBefore),
    '选中不能改顶点位置',
  )
  assert.notDeepEqual(Array.from(a.chunk.colors), Array.from(colorsBefore), '选中要改顶点色')
  assert.deepEqual(
    Array.from(b.chunk.colors.slice(bStart, bEnd)),
    Array.from(bColorsBefore),
    '未选中对象颜色不变',
  )
  builder.updateSelection(new Set(), ['sf-a'])
  assert.deepEqual(Array.from(a.chunk.colors), Array.from(colorsBefore), '取消选中恢复基色')
  group('选中只改顶点色', { updated })
  builder.dispose()
}

/* 3) 增量：同拓扑原地更新 ------------------------------------------------ */
{
  const builder = new SurfaceBatchBuilder({ background: 0x0b1015 })
  const entry = gridSurface('sf-a', { offset: [0, 0, 0] })
  builder.addEntry(entry)
  builder.addEntry(gridSurface('sf-b', { offset: [2, 0, 0] }))
  builder.build()
  const range = builder.ranges.get('sf-a')
  const other = builder.ranges.get('sf-b')
  const otherGeometry = other.chunk.geometry
  // 同分块：只比较 b 自己的顶点区间（增量写的是 a 的区间）。
  const otherStart = other.record.vertexStart * 3
  const otherPositions = other.chunk.positions.slice(
    otherStart,
    otherStart + other.record.vertexCount * 3,
  )
  const next = gridSurface('sf-a', { offset: [0.5, 0.25, 0] })
  const status = builder.updateEntry(next)
  assert.equal(status, 'ok')
  assert.equal(builder.ranges.get('sf-a').chunk.geometry, range.chunk.geometry, '原地更新不换几何')
  assert.equal(builder.ranges.get('sf-a').record.sourcePositions, next.positions)
  assert.notDeepEqual(
    Array.from(range.chunk.positions.slice(0, 9)),
    Array.from(entry.positions.slice(0, 9)),
    '分块顶点已重写',
  )
  assert.equal(other.chunk.geometry, otherGeometry, '分块几何对象不变（原地更新）')
  assert.deepEqual(
    Array.from(
      other.chunk.positions.slice(otherStart, otherStart + other.record.vertexCount * 3),
    ),
    Array.from(otherPositions),
    '其它对象顶点不变',
  )
  const hit = raycast(builder, [1, 0.75, 5], [0, 0, -1])
  assert.ok(hit.length > 0 && hit[0].object.userData.geoId === 'sf-a', '移动后拾取到新位置')
  group('增量同拓扑原地更新', { hitId: hit[0]?.object?.userData?.geoId })
  builder.dispose()
}

/* 4) 增量：拓扑变化只重建分组 -------------------------------------------- */
{
  const builder = new SurfaceBatchBuilder({ background: 0x0b1015 })
  builder.addEntry(gridSurface('sf-a', { cells: 8 }))
  // 另一条放 mesh 通道（不同分组），验证只重建受影响分组、其它分组对象不换。
  builder.addEntry(meshEntry('ms-b', { offset: [2, 0, 0] }))
  builder.build()
  const bChunk = builder.ranges.get('ms-b').chunk
  const bGeometry = bChunk.geometry
  const status = builder.updateEntry(gridSurface('sf-a', { cells: 12 }))
  assert.equal(status, 'resized', '顶点/索引数变化必须报 resized')
  assert.equal(builder.flush().length, 1, '只重建受影响分组')
  assert.equal(builder.ranges.get('sf-a').record.triangleCount, 12 * 12 * 2)
  assert.equal(builder.ranges.get('ms-b').chunk.geometry, bGeometry, '另一分组对象不变')
  assert.equal(builder.ranges.get('ms-b').chunk, bChunk)
  group('增量拓扑变化只重建分组', { groups: builder.info().groups })
  builder.dispose()
}

/* 5) LOD：bbox 占位 + 拾取语义不变 --------------------------------------- */
{
  const builder = new SurfaceBatchBuilder({ background: 0x0b1015 })
  const entry = gridSurface('sf-a', { cells: 8 })
  builder.addEntry(entry)
  builder.addEntry(meshEntry('ms-a', { offset: [3, 0, 0] }))
  builder.build()
  const fullRecord = builder.ranges.get('sf-a').record
  const sourceVertexCount = fullRecord.sourcePositions.length / 3
  assert.equal(builder.setLod('sf-a', 'proxy'), true)
  builder.flush()
  const proxyRecord = builder.ranges.get('sf-a').record
  assert.equal(proxyRecord.lod, 'proxy')
  assert.equal(proxyRecord.vertexCount, 24, 'bbox 占位 24 顶点')
  assert.equal(proxyRecord.renderPositions.length, 24 * 3)
  assert.equal(
    builder.ranges.get('sf-a').record.pickProxy.geometry.attributes.position.count,
    sourceVertexCount,
    '拾取代理仍是完整网格（LOD 不改变拾取语义）',
  )
  const hit = raycast(builder, [0.6, 0.6, 5], [0, 0, -1])
  assert.ok(hit.length > 0, 'bbox 渲染时仍能拾取到对象')
  assert.equal(hit[0].object.userData.geoId, 'sf-a')
  assert.equal(hit[0].object.userData.geoKind, 'polysurface')
  assert.ok(Number.isInteger(hit[0].faceIndex) && hit[0].faceIndex >= 0)
  assert.ok(hit[0].faceIndex < fullRecord.triangleCount, 'faceIndex 是对象局部三角形号')
  assert.equal(builder.setLod('sf-a', 'full'), true)
  builder.flush()
  assert.equal(builder.ranges.get('sf-a').record.vertexCount, sourceVertexCount)
  group('LOD bbox 渲染 + 完整网格拾取', { sourceVertexCount, lodProxy: builder.info().lodProxy })
  builder.dispose()
}

/* 6) 删除：记录失效、拾取代理移除 ---------------------------------------- */
{
  const builder = new SurfaceBatchBuilder({ background: 0x0b1015 })
  builder.addEntry(gridSurface('sf-a'))
  builder.addEntry(gridSurface('sf-b', { offset: [2, 0, 0] }))
  builder.build()
  const before = builder.pickables.length
  const removed = builder.removeEntries(['sf-b'])
  assert.equal(removed.records, 1)
  assert.ok(removed.triangles > 0)
  assert.equal(builder.ranges.get('sf-b').record.removed, true)
  assert.equal(builder.pickables.length, before - 1, '拾取代理从射线目标里摘掉')
  const hit = raycast(builder, [2.5, 0.5, 5], [0, 0, -1])
  assert.equal(hit.length, 0, '已删除对象不可拾取')
  assert.equal(builder.updateSelection(new Set(['sf-b']), ['sf-b']), 0, '已删除记录不再改色')
  assert.equal(builder.hasRange('sf-b'), false)
  group('删除脏更新', removed)
  builder.dispose()
}

/* 7) 边界线合批 + Gumball 预览 ------------------------------------------- */
{
  const builder = new SurfaceBatchBuilder({ background: 0x0b1015, selected: 0xffb454 })
  builder.addEntry(gridSurface('sf-a'))
  builder.addEntry(gridSurface('sf-b', { offset: [2, 0, 0] }))
  builder.build()
  const edgeChunk = builder.ranges.get('sf-a').record.edgeChunk
  assert.ok(edgeChunk !== null)
  const edgeColorsBefore = Float32Array.from(edgeChunk.colors)
  const edgePositionsBefore = Float32Array.from(edgeChunk.positions)
  builder.updateSelection(new Set(['sf-a']), ['sf-a'])
  assert.notDeepEqual(Array.from(edgeChunk.colors), Array.from(edgeColorsBefore), '选中改边界线色')
  const matrix = new THREE.Matrix4().makeTranslation(3, 0, 0)
  assert.equal(builder.writePreview('sf-a', matrix), true)
  assert.notDeepEqual(Array.from(edgeChunk.positions), Array.from(edgePositionsBefore), '预览移动边界线')
  assert.equal(builder.restorePreview('sf-a'), true)
  assert.deepEqual(Array.from(edgeChunk.positions), Array.from(edgePositionsBefore), '还原边界线')
  group('边界线合批 + 预览', {
    edgeVertices: builder.info().edgeVertices,
    edgeObjects: builder.info().edgeObjects,
  })
  builder.dispose()
}

/* 8) 分组键（纯函数） ---------------------------------------------------- */
{
  assert.equal(
    surfaceGroupKeyOf({ variant: 'surface', locked: false, lod: 'full' }),
    'surface|full',
  )
  assert.equal(
    surfaceGroupKeyOf({ variant: 'surface', locked: true, lod: 'proxy' }),
    'surface|proxy',
  )
  assert.equal(
    surfaceGroupKeyOf({ variant: 'mesh', locked: true, lod: 'full' }),
    'mesh|locked|full',
  )
  assert.equal(
    surfaceGroupKeyOf({ variant: 'mesh', locked: false, lod: 'proxy' }),
    'mesh|plain|proxy',
  )
  group('分组键', { ok: true })
}

console.log(JSON.stringify({ ok: true, results }, null, 2))
