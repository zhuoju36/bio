/**
 * P261 多重曲面子对象文档契约测试：逐面 triangleCount 与 faceColors 校验、
 * 深拷贝（复制/快照不共享可变对象）、畸形输入只报问题不抛。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  encodeMesh,
  parseArchDocument,
  serializeArchDocument,
  validateArchDocument,
} from './index.ts'
import type { ArchDocument } from './index.ts'

function baseDocument(objects: readonly unknown[]): unknown {
  return {
    format: 'bio-arch',
    version: 6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects,
    counters: { point: 0, curve: 0, surface: 1, mesh: 1, annotation: 0, layer: 1, block: 0 },
  }
}

/** 两个三角形的最小显示网格（与 polysurface.mesh 同口径）。 */
const ENCODED = encodeMesh(
  Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
  Uint32Array.from([0, 1, 2, 0, 2, 3]),
  Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
)

const BREP_BASE64 = Buffer.from('fake-brep-p261').toString('base64')

function polySurface(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'polysurface',
    id: 'sf-1',
    layerId: 'ly-1',
    sources: [],
    brep: { codec: 'occt-brep@1', dataBase64: BREP_BASE64 },
    topology: {
      solid: false,
      faces: [
        { area: 0.5, triangleCount: 1 },
        { area: 0.5, triangleCount: 1 },
      ],
      edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIndices: [0, 1] }],
    },
    mesh: { ...ENCODED, triangleCount: 2, vertexCount: 4 },
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
    ...overrides,
  }
}

function errorsFor(objects: readonly unknown[]): string[] {
  const parsed = parseArchDocument(baseDocument(objects))
  // `parseArchDocument` 在文档校验失败时返回 `{ok:false, issues}`；两种情况都
  // 归一成同一种错误字符串，断言只关心“有没有这条 issue”。
  if (!parsed.ok) {
    return parsed.issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => `${issue.code}:${issue.path ?? ''}:${issue.message}`)
  }
  return validateArchDocument(parsed.document)
    .filter((issue) => issue.severity === 'error')
    .map((issue) => `${issue.code}:${issue.path ?? ''}:${issue.message}`)
}

test('polysurface P2：triangleCount 铺满显示网格 + faceColors 合法 → 0 错误', () => {
  assert.deepEqual(errorsFor([polySurface({ faceColors: { 0: '#FF0000', 1: '#00ff00' } })]), [])
  // P259 旧对象没有 triangleCount / faceColors：仍然合法。
  const legacy = polySurface()
  delete legacy.topology
  legacy.topology = {
    solid: false,
    faces: [{ area: 0.5 }, { area: 0.5 }],
    edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIndices: [0, 1] }],
  }
  assert.deepEqual(errorsFor([legacy]), [])
})

test('polysurface P2：triangleCount 之和 ≠ mesh.triangleCount → 报错', () => {
  const bad = polySurface()
  bad.topology = {
    solid: false,
    faces: [{ area: 1, triangleCount: 1 }],
    edges: [],
  }
  const errors = errorsFor([bad])
  assert.ok(errors.some((error) => error.includes('triangleCount 之和')))
})

test('polysurface P2：负数/非整数 triangleCount 与坏 faceColors → 可定位错误', () => {
  const badCount = polySurface()
  badCount.topology = {
    solid: false,
    faces: [{ area: 0.5, triangleCount: -1 }],
    edges: [],
  }
  const countErrors = errorsFor([badCount])
  assert.ok(countErrors.some((error) => error.includes('triangleCount 必须是非负整数')))

  const badColors = polySurface({
    // 面号越界 / 非十进制键 / 颜色格式错：各自一条可定位 issue。
    faceColors: { '2': '#FFFFFF', x: '#FFFFFF', 1: 'red' },
  })
  const colorErrors = errorsFor([badColors])
  assert.ok(colorErrors.some((error) => error.includes('faceColors 的键 2')))
  assert.ok(colorErrors.some((error) => error.includes('faceColors 的键 x')))
  assert.ok(colorErrors.some((error) => error.includes('faceColors[1]')))
})

test('polysurface P2：cloneArchDocument 深拷贝 triangleCount 与 faceColors', () => {
  const parsed = parseArchDocument(
    baseDocument([polySurface({ faceColors: { 0: '#FF0000' } })]),
  )
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const clone = cloneArchDocument(parsed.document)
  const original = parsed.document.objects[0]
  const copied = clone.objects[0]
  assert.ok(original?.kind === 'polysurface' && copied?.kind === 'polysurface')
  assert.equal(copied.topology.faces[0]?.triangleCount, 1)
  assert.deepEqual(copied.faceColors, { 0: '#FF0000' })
  assert.notEqual(copied.faceColors, original.faceColors)
  assert.notEqual(copied.topology.faces, original.topology.faces)
})

test('polysurface P2：保存/重开逐字节保留 triangleCount 与 faceColors', () => {
  const document = {
    ...(baseDocument([polySurface({ faceColors: { 1: '#00FF00' } })]) as Record<string, unknown>),
  } as unknown as ArchDocument
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const object = parsed.document.objects[0]
  assert.ok(object?.kind === 'polysurface')
  assert.equal(object.topology.faces[1]?.triangleCount, 1)
  assert.deepEqual(object.faceColors, { 1: '#00FF00' })
})
