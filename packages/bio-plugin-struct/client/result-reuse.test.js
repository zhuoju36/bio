/**
 * 结果批次复用：连续切 5 次视图后，three 对象与 `BufferGeometry` 仍是**同一引用**，
 * 而 attribute 确实被写入（version 递增）。
 *
 * 这正是任务里"不 dispose/重建几何与材质"的可测形式：对象引用相等排除了
 * "重建后恰好长得一样"，version 排除了"根本没更新、画面停在上一视图"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createReusableResultBatch } from './result-reuse.js'

/** 假 BufferAttribute：`needsUpdate = true` 时 version +1（与 three 同语义）。 */
class FakeAttribute {
  constructor(array, itemSize) {
    this.array = array
    this.itemSize = itemSize
    this.version = 0
    this.#needsUpdate = false
  }

  #needsUpdate

  get needsUpdate() {
    return this.#needsUpdate
  }

  set needsUpdate(value) {
    if (value) this.version += 1
    this.#needsUpdate = Boolean(value)
  }
}

class FakeGeometry {
  constructor() {
    this.attributes = {}
    this.drawRange = { start: 0, count: 0 }
    this.setAttributeCalls = 0
  }

  getAttribute(name) {
    return this.attributes[name]
  }

  setAttribute(name, attribute) {
    this.attributes[name] = attribute
    this.setAttributeCalls += 1
  }

  setDrawRange(start, count) {
    this.drawRange = { start, count }
  }
}

class FakeObject {
  constructor() {
    this.geometry = new FakeGeometry()
    this.visible = false
  }
}

function makeBatch() {
  const line = new FakeObject()
  const points = new FakeObject()
  const mesh = new FakeObject()
  const batch = createReusableResultBatch({
    createLine: () => line,
    createPoints: () => points,
    createMesh: () => mesh,
    attributeFactory: (array, itemSize) => new FakeAttribute(array, itemSize),
  })
  return { batch, line, points, mesh }
}

/** 一次结果视图的顶点数据：线段 + 结点云 + 填充带（2 个三角形 = 6 顶点）。 */
function frame(scale) {
  return {
    positions: new Float32Array([0, 0, 0, scale, 0, 0, 1, 1, 1, 2, 2, 2]),
    colors: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1]),
    nodePositions: new Float32Array([0, 0, 0, 1, 1, 1]),
    nodeColors: new Float32Array([1, 0, 0, 0, 1, 0]),
    fillPositions: new Float32Array([0, 0, 0, scale, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4]),
    fillColors: new Float32Array(18).fill(scale),
  }
}

test('连续 apply 5 次：three 对象与 geometry 引用不变，attribute 每次都更新', () => {
  const { batch, line, points } = makeBatch()
  // 第一次调用才创建对象；之后必须一直复用同一个。
  batch.apply(frame(1))
  const firstLine = batch.line
  const firstPoints = batch.points
  const firstLineGeometry = line.geometry
  const firstPointGeometry = points.geometry
  assert.equal(firstLine, line)
  assert.equal(firstPoints, points)

  for (let round = 0; round < 5; round += 1) {
    const result = batch.apply(frame(round + 2))
    assert.equal(batch.line, firstLine, `第 ${round + 1} 次切换后 LineSegments 必须同一引用`)
    assert.equal(batch.points, firstPoints, `第 ${round + 1} 次切换后 Points 必须同一引用`)
    assert.equal(line.geometry, firstLineGeometry, 'BufferGeometry 不能重建')
    assert.equal(points.geometry, firstPointGeometry, 'BufferGeometry 不能重建')
    assert.equal(result.lineReused, true, '容量足够时 position/color 都必须复用数组')
    assert.equal(result.pointReused, true)
    assert.equal(line.geometry.attributes.position.version, round + 1, '每次 apply 都要 needsUpdate')
    assert.equal(line.geometry.attributes.color.version, round + 1)
    assert.equal(points.geometry.attributes.position.version, round + 1)
    assert.equal(line.visible, true)
    assert.equal(points.visible, true)
    assert.equal(line.geometry.drawRange.count, 4, 'drawRange 按当前线段顶点数设置')
    assert.equal(points.geometry.drawRange.count, 2)
  }
  assert.equal(batch.updates, 6)
  assert.equal(line.geometry.setAttributeCalls, 2, '首次建两个 attribute 后不再 setAttribute')
})

test('填充带 Mesh：连续 5 次 apply 引用不变、非索引 attribute 版本递增、空帧隐藏', () => {
  const { batch, mesh } = makeBatch()
  batch.apply(frame(1))
  const firstMesh = batch.mesh
  const firstGeometry = mesh.geometry
  assert.equal(firstMesh, mesh)

  for (let round = 0; round < 5; round += 1) {
    const result = batch.apply(frame(round + 2))
    assert.equal(batch.mesh, firstMesh, `第 ${round + 1} 次切换后 Mesh 必须同一引用`)
    assert.equal(mesh.geometry, firstGeometry, 'BufferGeometry 不能重建')
    assert.equal(result.fillCount, 6, '6 个顶点 = 2 个三角形')
    assert.equal(result.fillReused, true, '容量足够时 position/color 都必须复用数组')
    assert.equal(mesh.geometry.attributes.position.version, round + 1)
    assert.equal(mesh.geometry.attributes.color.version, round + 1)
    assert.equal(mesh.geometry.drawRange.count, 6)
    assert.equal(mesh.visible, true)
  }
  assert.equal(mesh.geometry.getAttribute('index'), undefined, '填充带是非索引几何，不能有 index')
  assert.equal(mesh.geometry.setAttributeCalls, 2)

  // 没有填充数据（变形 / 振型 / 原始模型）：隐藏，且不留上一视图的旗面。
  batch.apply({ positions: frame(1).positions, colors: frame(1).colors })
  assert.equal(mesh.visible, false)
  assert.equal(batch.mesh, firstMesh, '隐藏不等于销毁，下次仍然复用')
})

test('容量变化：只换 attribute，不换 geometry / 对象', () => {
  const { batch, line } = makeBatch()
  batch.apply(frame(1))
  const geometry = line.geometry
  const positionAttribute = geometry.attributes.position
  // 顶点数变大：旧数组装不下，必须换 attribute；但 geometry 仍复用。
  const big = {
    positions: new Float32Array(30),
    colors: new Float32Array(30),
    nodePositions: new Float32Array(0),
    nodeColors: new Float32Array(0),
  }
  batch.apply(big)
  assert.equal(line.geometry, geometry, '容量变化也不重建 BufferGeometry')
  assert.notEqual(geometry.attributes.position, positionAttribute)
  assert.equal(geometry.attributes.position.array.length, 30)
  assert.equal(line.visible, true)
  assert.equal(batch.points.visible, false, '没有结点数据时 Points 应隐藏而不是画旧数据')

  // 再切回小数据：新数组容量够，继续复用（不回退到更小的数组）。
  batch.apply(frame(1))
  assert.equal(line.geometry, geometry)
  assert.equal(line.geometry.attributes.position.array.length, 30, '只扩不缩，避免反复分配')
  assert.equal(line.geometry.drawRange.count, 4)
})

test('空帧：隐藏两个对象，但保留引用（下次切换仍然复用）', () => {
  const { batch, line, points } = makeBatch()
  batch.apply(frame(1))
  const firstLine = batch.line
  batch.hide()
  assert.equal(line.visible, false)
  assert.equal(points.visible, false)
  assert.equal(batch.mesh.visible, false)
  batch.apply({ positions: [], colors: [], nodePositions: [], nodeColors: [] })
  assert.equal(batch.line, firstLine)
  assert.equal(line.visible, false)
  assert.equal(points.visible, false)
  assert.equal(batch.mesh.visible, false)
})

test('畸形输入：null / 长度不齐的数组不抛异常，只是不显示', () => {
  const { batch, line } = makeBatch()
  assert.doesNotThrow(() => batch.apply(null))
  assert.doesNotThrow(() =>
    batch.apply({ positions: new Float32Array(9), colors: new Float32Array(6) }),
  )
  assert.equal(line.visible, false)
  assert.doesNotThrow(() => batch.apply({ positions: 'nope', colors: {} }))
})
