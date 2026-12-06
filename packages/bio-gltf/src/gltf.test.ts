/**
 * `bio-gltf` 的集成测试：纯 Node、无外部 glTF 库，直接从字节级别验证。
 *
 * 覆盖决策点：
 *  - GLB 头/长度/JSON+BIN chunk 布局与 accessor 计数；
 *  - 立方体 mesh + 2 点 + 1 折线的完整往返（对象数/类型/bbox/体积/图层 extras）；
 *  - 空文档 → 1 默认层；glTF JSON + 内嵌 base64 buffer；
 *  - 坏字节 / 非 glTF / 未知 primitive 模式 / 外部 .bin 必须硬失败或告警；
 *  - 曲线采样段数（圆 64、弧 32）与包围盒；
 *  - 不支持类型（曲面）导出时告警跳过；
 *  - LINES 分叉告警、直线还原为 line、节点 TRS 烘焙与交错 bufferView。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  documentBounds,
  emptyArchDocument,
  encodeMesh,
  evaluateNurbsCurve,
  hasGeoErrors,
  arcCurveShape,
  ellipseCurveShape,
  evaluateCurveShape,
  lineCurveShape,
  meshVolume,
  polylineCurveShape,
  splineToNurbs,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCurveShape,
  GeoObjectDef,
} from '@building-in-one/bio-geo'

import { BioGltfError, exportGltf, importGltf } from './index.ts'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 单位立方体：8 顶点、12 三角，朝向一致且全部朝外（体积 = 1）。 */
function cubeMesh(): { positions: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ])
  return { positions, indices }
}

/** 曲线统一后文档只存 nurbs-curve：用构造器造出规范形对象。 */
function curveObject(
  shape: GeoCurveShape | undefined,
  id: string,
  layerId = 'ly-1',
): GeoObjectDef {
  assert.ok(shape !== undefined, `${id} 的曲线构造失败`)
  return { ...shape, id, layerId }
}

/** 按 kind 统计对象数量。 */
function countKind(document: ArchDocument, kind: GeoObjectDef['kind']): number {
  return document.objects.filter((object) => object.kind === kind).length
}

/** 按 kind 取曲线对象；不存在时让测试失败。 */
function requireCurve<K extends GeoObjectDef['kind']>(
  document: ArchDocument,
  kind: K,
): Extract<GeoObjectDef, { kind: K }> {
  const found = document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: K }> => object.kind === kind,
  )
  assert.ok(found !== undefined, `文档里应有 ${kind} 对象`)
  return found
}

/** 立方体 mesh + 2 个独立点 + 1 条 3 点折线；两层（ly-2 红色）。 */
function roundTripDocument(): ArchDocument {
  const encoded = encodeMesh(cubeMesh().positions, cubeMesh().indices)
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-5,
    layers: [
      { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '结构', color: '#ff0000', visible: true, locked: false, order: 1 },
    ],
    currentLayerId: 'ly-2',
    counters: { point: 5, curve: 1, surface: 0, mesh: 1, annotation: 0, layer: 2, block: 0 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [2, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [2, 1, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-2', point: [3, 0, 0] },
      { kind: 'point', id: 'pt-4', layerId: 'ly-2', point: [3, 1, 0] },
      { kind: 'point', id: 'pt-5', layerId: 'ly-2', point: [3, 0, 1] },
      curveObject(
        polylineCurveShape([[3, 0, 0], [3, 1, 0], [3, 0, 1]], false),
        'cv-1',
        'ly-2',
      ),
      { kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...encoded },
    ],
  }
}

/** 圆心 + 半圆三点 + 圆/弧。 */
function curveDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 3, curve: 2, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 1, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 0, 0] },
      curveObject(arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, 2 * Math.PI), 'cv-1'),
      // 三点半圆 (0,0) → (1,1) → (2,0)：圆心 (1,0)、半径 1，绕 -Z 逆时针扫 π。
      curveObject(arcCurveShape([1, 0, 0], [0, 0, -1], 1, 0, Math.PI), 'cv-2'),
    ],
  }
}

// ---------------------------------------------------------------------------
// JSON 读取小工具（测试里所有 unknown 都先收窄，不使用 any）
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  assert.ok(isRecord(value), `${label} 应该是对象，实际是 ${JSON.stringify(value)}`)
  return value
}

function requireArray(value: unknown, label: string): unknown[] {
  assert.ok(Array.isArray(value), `${label} 应该是数组，实际是 ${JSON.stringify(value)}`)
  return value
}

function requireString(value: unknown, label: string): string {
  assert.ok(typeof value === 'string', `${label} 应该是字符串`)
  return value
}

function requireIndex(value: unknown, label: string): number {
  assert.ok(
    typeof value === 'number' && Number.isInteger(value) && value >= 0,
    `${label} 应该是非负整数`,
  )
  return value
}

function assertApprox(actual: unknown, expected: number, epsilon = 1e-6): void {
  assert.ok(typeof actual === 'number', `实际值 ${String(actual)} 不是数字`)
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `期望 ${expected} ± ${epsilon}，实际 ${String(actual)}`,
  )
}

/** GLB → JSON 对象 + BIN chunk；同时断言头/长度/chunk 类型。 */
function splitGlb(bytes: Uint8Array): { json: Record<string, unknown>; bin: Uint8Array | undefined } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  assert.equal(view.getUint32(0, true), 0x46546c67, 'GLB magic 必须是 glTF')
  assert.equal(view.getUint32(4, true), 2, 'GLB 版本必须是 2')
  assert.equal(view.getUint32(8, true), bytes.length, 'GLB 头里的总长度必须等于实际字节数')

  let offset = 12
  let json: Record<string, unknown> | undefined
  let bin: Uint8Array | undefined
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, true)
    const type = view.getUint32(offset + 4, true)
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 0x4e4f534a) {
      json = requireRecord(JSON.parse(new TextDecoder().decode(data)), 'GLB JSON chunk')
    } else if (type === 0x004e4942) {
      bin = data
    }
    offset += 8 + length
  }
  assert.ok(json !== undefined, 'GLB 必须包含 JSON chunk')
  return { json, bin }
}

function nodeForObject(json: Record<string, unknown>, objectId: string): Record<string, unknown> {
  for (const entry of requireArray(json['nodes'], 'nodes')) {
    const node = requireRecord(entry, 'node')
    const extras = requireRecord(node['extras'], 'node.extras')
    const bio = requireRecord(extras['bio'], 'node.extras.bio')
    if (bio['objectId'] === objectId) return node
  }
  assert.fail(`找不到 objectId=${objectId} 的 glTF node`)
}

function primitiveForObject(
  json: Record<string, unknown>,
  objectId: string,
): Record<string, unknown> {
  const node = nodeForObject(json, objectId)
  const meshIndex = requireIndex(node['mesh'], 'node.mesh')
  const mesh = requireRecord(requireArray(json['meshes'], 'meshes')[meshIndex], 'mesh')
  const primitive = requireRecord(requireArray(mesh['primitives'], 'mesh.primitives')[0], 'primitive')
  return primitive
}

function accessorForObject(
  json: Record<string, unknown>,
  objectId: string,
  attribute: 'POSITION' | 'indices',
): Record<string, unknown> {
  const primitive = primitiveForObject(json, objectId)
  const attributesValue =
    attribute === 'POSITION'
      ? requireRecord(primitive['attributes'], 'primitive.attributes')['POSITION']
      : primitive['indices']
  const accessorIndex = requireIndex(attributesValue, `primitive.${attribute}`)
  return requireRecord(
    requireArray(json['accessors'], 'accessors')[accessorIndex],
    `accessors[${accessorIndex}]`,
  )
}

function nodeBioKind(json: Record<string, unknown>, objectId: string): string {
  const node = nodeForObject(json, objectId)
  const extras = requireRecord(node['extras'], 'node.extras')
  return requireString(requireRecord(extras['bio'], 'node.extras.bio')['kind'], 'bio.kind')
}

/** 把导出的 GLB JSON 变成“独立 .gltf + 内嵌 base64 buffer”。 */
function asJsonGltf(json: Record<string, unknown>, bin: Uint8Array, uri?: string): Uint8Array {
  const buffers = requireArray(json['buffers'], 'buffers')
  const buffer = requireRecord(buffers[0], 'buffers[0]')
  buffer['uri'] =
    uri ?? `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}`
  return new TextEncoder().encode(JSON.stringify(json))
}

interface JsonGltfOptions {
  positions: readonly number[]
  mode: number
  indices?: readonly number[]
  /** 顶点步长（字节）；用于验证交错 bufferView。 */
  stride?: number
  translation?: readonly [number, number, number]
}

/** 手搓一份最小 glTF JSON（数据内嵌 base64），用于坏/边界用例。 */
function buildJsonGltf(options: JsonGltfOptions): Uint8Array {
  const vertexCount = Math.floor(options.positions.length / 3)
  const vertexStride = options.stride ?? 12
  const positionBytes = new Uint8Array(vertexCount * vertexStride)
  const positionView = new DataView(positionBytes.buffer)
  for (let index = 0; index < vertexCount; index += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      positionView.setFloat32(index * vertexStride + axis * 4, options.positions[index * 3 + axis] ?? 0, true)
    }
  }

  let indexBytes: Uint8Array | undefined
  if (options.indices !== undefined) {
    indexBytes = new Uint8Array(options.indices.length * 4)
    const indexView = new DataView(indexBytes.buffer)
    options.indices.forEach((value, index) => indexView.setUint32(index * 4, value, true))
  }

  const indexOffset = (positionBytes.length + 3) & ~3
  const total = indexOffset + (indexBytes?.length ?? 0)
  const binary = new Uint8Array(total)
  binary.set(positionBytes)
  if (indexBytes !== undefined) binary.set(indexBytes, indexOffset)

  const min = [0, 1, 2].map((axis) =>
    Math.min(...Array.from({ length: vertexCount }, (_, index) => options.positions[index * 3 + axis] ?? 0)),
  )
  const max = [0, 1, 2].map((axis) =>
    Math.max(...Array.from({ length: vertexCount }, (_, index) => options.positions[index * 3 + axis] ?? 0)),
  )

  const bufferViews: Record<string, unknown>[] = [
    {
      buffer: 0,
      byteOffset: 0,
      byteLength: positionBytes.length,
      ...(options.stride === undefined ? {} : { byteStride: options.stride }),
    },
  ]
  const accessors: Record<string, unknown>[] = [
    {
      bufferView: 0,
      componentType: 5126,
      count: vertexCount,
      type: 'VEC3',
      min,
      max,
    },
  ]
  const primitive: Record<string, unknown> = { attributes: { POSITION: 0 }, mode: options.mode }
  if (indexBytes !== undefined) {
    bufferViews.push({
      buffer: 0,
      byteOffset: indexOffset,
      byteLength: indexBytes.length,
    })
    accessors.push({
      bufferView: 1,
      componentType: 5125,
      count: options.indices?.length ?? 0,
      type: 'SCALAR',
    })
    primitive['indices'] = 1
  }

  const node: Record<string, unknown> = { mesh: 0 }
  if (options.translation !== undefined) node['translation'] = options.translation
  const json: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'bio-gltf-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [node],
    meshes: [{ primitives: [primitive] }],
    accessors,
    bufferViews,
    buffers: [
      {
        byteLength: binary.length,
        uri: `data:application/octet-stream;base64,${Buffer.from(binary).toString('base64')}`,
      },
    ],
  }
  return new TextEncoder().encode(JSON.stringify(json))
}

function requireMesh(document: ArchDocument): Extract<GeoObjectDef, { kind: 'mesh' }> {
  const found = document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: 'mesh' }> => object.kind === 'mesh',
  )
  assert.ok(found !== undefined, '文档里应有网格对象')
  return found
}

function countByKind(document: ArchDocument, kind: GeoObjectDef['kind']): number {
  return document.objects.filter((object) => object.kind === kind).length
}

function assertValid(document: ArchDocument): void {
  const issues = validateArchDocument(document)
  assert.equal(hasGeoErrors(issues), false, `文档必须合法：${JSON.stringify(issues)}`)
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

test('GLB 往返：mesh + 2 点 + 1 折线，对象数/类型/bbox/体积/图层 extras 保持一致', () => {
  const source = roundTripDocument()
  const exported = exportGltf(source)

  assert.equal(exported.mimeType, 'model/gltf-binary')
  assert.equal(exported.warnings.length, 0)
  assert.deepEqual(Array.from(exported.bytes.subarray(0, 4)), [0x67, 0x6c, 0x54, 0x46])

  const { json, bin } = splitGlb(exported.bytes)
  assert.ok(bin !== undefined && bin.length > 0, '有几何时 BIN chunk 不应为空')

  const asset = requireRecord(json['asset'], 'asset')
  assert.equal(asset['version'], '2.0')
  const assetBio = requireRecord(requireRecord(asset['extras'], 'asset.extras')['bio'], 'asset.extras.bio')
  assert.equal(assetBio['units'], 'm')
  assert.equal(assetBio['tolerance'], 1e-5)

  const scenes = requireArray(json['scenes'], 'scenes')
  const scene = requireRecord(scenes[0], 'scenes[0]')
  const sceneBio = requireRecord(requireRecord(scene['extras'], 'scene.extras')['bio'], 'scene.extras.bio')
  const layerExtras = requireArray(sceneBio['layers'], 'scene.extras.bio.layers')
  assert.equal(layerExtras.length, 2)
  assert.equal(requireString(requireRecord(layerExtras[0], 'layer[0]')['name'], 'layer[0].name'), '默认图层')
  assert.equal(requireString(requireRecord(layerExtras[1], 'layer[1]')['color'], 'layer[1].color'), '#ff0000')
  assert.equal(sceneBio['currentLayerId'], 'ly-2')

  assert.equal(requireArray(json['nodes'], 'nodes').length, 7)
  assert.equal(requireArray(json['meshes'], 'meshes').length, 7)
  assert.equal(nodeBioKind(json, 'ms-1'), 'mesh')
  // node extras 的 kind 就是类型化曲线 kind（v6）。
  assert.equal(nodeBioKind(json, 'cv-1'), 'polyline')

  const meshPosition = accessorForObject(json, 'ms-1', 'POSITION')
  assert.equal(meshPosition['count'], 8)
  assert.equal(meshPosition['type'], 'VEC3')
  assert.equal(accessorForObject(json, 'ms-1', 'indices')['count'], 36)
  assert.equal(primitiveForObject(json, 'ms-1')['mode'], 4)

  const linePosition = accessorForObject(json, 'cv-1', 'POSITION')
  assert.equal(linePosition['count'], 3)
  assert.equal(accessorForObject(json, 'cv-1', 'indices')['count'], 4)
  assert.equal(primitiveForObject(json, 'cv-1')['mode'], 1)

  const materials = requireArray(json['materials'], 'materials')
  assert.equal(materials.length, 1, '只有 ly-2 的红色对象需要材质')
  const material = requireRecord(materials[0], 'materials[0]')
  const pbr = requireRecord(material['pbrMetallicRoughness'], 'pbr')
  const baseColor = requireArray(pbr['baseColorFactor'], 'baseColorFactor')
  assertApprox(baseColor[0], 1)
  assertApprox(baseColor[1], 0)
  assertApprox(baseColor[2], 0)
  assertApprox(baseColor[3], 1)

  const imported = importGltf(exported.bytes)
  assert.deepEqual(imported.warnings, [])
  const document = imported.document
  assertValid(document)

  assert.equal(document.objects.length, 7)
  assert.equal(countByKind(document, 'point'), 5)
  assert.equal(countKind(document, 'polyline'), 1)
  assert.equal(countByKind(document, 'mesh'), 1)

  assert.equal(document.layers.length, 2)
  assert.deepEqual(
    document.layers.map((layer) => [layer.id, layer.name, layer.color]),
    [
      ['ly-1', '默认图层', undefined],
      ['ly-2', '结构', '#ff0000'],
    ],
  )
  assert.equal(document.currentLayerId, 'ly-2')

  const polyline = requireCurve(document, 'polyline')
  assert.equal(polyline.vertices.length, 3)
  assert.equal(polyline.closed, false)
  assert.equal(polyline.layerId, 'ly-2')
  assert.deepEqual(polyline.style, { color: '#ff0000' })
  assert.deepEqual(polyline.vertices[0], [3, 0, 0])

  const mesh = requireMesh(document)
  assert.equal(mesh.vertexCount, 8)
  assert.equal(mesh.triangleCount, 12)
  assert.equal(mesh.layerId, 'ly-1')
  assert.equal(meshVolume(mesh), 1)

  assert.deepEqual(documentBounds(document), { min: [0, 0, 0], max: [3, 1, 1] })
})

test('空文档：GLB 无 BIN chunk，导入后仍只有 1 个默认图层', () => {
  const exported = exportGltf(emptyArchDocument())
  assert.equal(exported.warnings.length, 0)
  const { json, bin } = splitGlb(exported.bytes)
  assert.equal(bin, undefined, '空文档不应写 BIN chunk')
  assert.equal(json['buffers'], undefined)
  // glTF 2.0 的数组字段 minItems 1：空文档必须省略 scenes/nodes 等键。
  assert.equal(json['scenes'], undefined)
  assert.equal(json['nodes'], undefined)
  const assetBio = requireRecord(
    requireRecord(requireRecord(json['asset'], 'asset')['extras'], 'asset.extras')['bio'],
    'asset.extras.bio',
  )
  assert.equal(requireArray(assetBio['layers'], 'asset.extras.bio.layers').length, 1)

  const imported = importGltf(exported.bytes)
  assert.deepEqual(imported.warnings, [])
  assert.equal(imported.document.objects.length, 0)
  assert.equal(imported.document.layers.length, 1)
  assert.deepEqual(imported.document.layers[0], {
    id: 'ly-1',
    name: '默认图层',
    visible: true,
    locked: false,
    order: 0,
  })
  assert.equal(imported.document.currentLayerId, 'ly-1')
  assert.deepEqual(imported.document.counters, { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assertValid(imported.document)
})

test('glTF JSON + 内嵌 base64 buffer 与 GLB 等价；外部 .bin / 坏 base64 抛 bio-gltf-invalid', () => {
  const exported = exportGltf(roundTripDocument())
  const { json, bin } = splitGlb(exported.bytes)
  assert.ok(bin !== undefined)

  const imported = importGltf(asJsonGltf(json, bin))
  assert.deepEqual(imported.warnings, [])
  assert.equal(imported.document.objects.length, 7)
  assert.equal(meshVolume(requireMesh(imported.document)), 1)
  assert.equal(imported.document.layers.length, 2)

  // 外部 .bin：本包不能联网/读旁路文件，必须硬失败并给出可操作信息。
  assert.throws(
    () => importGltf(asJsonGltf(json, bin, 'cube.bin')),
    (error: unknown) =>
      error instanceof BioGltfError &&
      error.code === 'bio-gltf-invalid' &&
      error.message.includes('外部 URI'),
  )

  // 坏 base64：不能静默解出一半字节。
  assert.throws(
    () => importGltf(asJsonGltf(json, bin, 'data:application/octet-stream;base64,!!!!')),
    (error: unknown) => error instanceof BioGltfError && error.code === 'bio-gltf-invalid',
  )
})

test('坏字节 / 非 glTF / 空 glTF / 未知 primitive 模式', () => {
  assert.throws(
    () => importGltf(new Uint8Array([1, 2, 3, 4])),
    (error: unknown) => error instanceof BioGltfError && error.code === 'bio-gltf-invalid',
  )
  assert.throws(
    () => importGltf(new TextEncoder().encode('{"hello":1}')),
    (error: unknown) => error instanceof BioGltfError && error.message.includes('asset'),
  )
  // magic 正确但被截断。
  assert.throws(
    () => importGltf(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0])),
    (error: unknown) => error instanceof BioGltfError && error.message.includes('头部不完整'),
  )

  // 合法但没有任何几何的 glTF：空文档 + 默认层，不抛。
  const empty = importGltf(new TextEncoder().encode('{"asset":{"version":"2.0"}}'))
  assert.equal(empty.document.objects.length, 0)
  assert.equal(empty.document.layers.length, 1)

  // TRIANGLE_STRIP（mode 5）不支持：跳过 + 告警，不中断。
  const strip = importGltf(
    buildJsonGltf({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], mode: 5 }),
  )
  assert.ok(strip.warnings.some((warning) => warning.includes('模式 5')), strip.warnings.join('；'))
  assert.equal(strip.document.objects.length, 0)
  assert.equal(strip.document.layers.length, 1)
})

test('曲线导出采样：圆 64 段、弧 32 段；extras 提示让 Bio→Bio 精确还原圆锥曲线', () => {
  const exported = exportGltf(curveDocument())
  assert.equal(exported.warnings.length, 0)
  const { json } = splitGlb(exported.bytes)

  const circlePosition = accessorForObject(json, 'cv-1', 'POSITION')
  assert.equal(circlePosition['count'], 65, '圆 64 段 = 65 个采样点（首尾重复）')
  assert.equal(accessorForObject(json, 'cv-1', 'indices')['count'], 128)
  const circleMin = requireArray(circlePosition['min'], 'circle.min')
  const circleMax = requireArray(circlePosition['max'], 'circle.max')
  assertApprox(circleMin[0], -2)
  assertApprox(circleMin[1], -2)
  assertApprox(circleMax[0], 2)
  assertApprox(circleMax[1], 2)

  const arcPosition = accessorForObject(json, 'cv-2', 'POSITION')
  assert.equal(arcPosition['count'], 33, '弧 32 段 = 33 个采样点')
  assert.equal(accessorForObject(json, 'cv-2', 'indices')['count'], 64)
  const arcMin = requireArray(arcPosition['min'], 'arc.min')
  const arcMax = requireArray(arcPosition['max'], 'arc.max')
  assertApprox(arcMin[0], 0)
  assertApprox(arcMin[1], 0)
  assertApprox(arcMax[0], 2)
  assertApprox(arcMax[1], 1)

  // 线上几何仍是采样折线（第三方读取者看到的是 65/33 点）；但 Bio 自己的
  // extras.bio.primitive 让导入按构造器精确重建 circle/arc，而不是折线。
  const imported = importGltf(exported.bytes)
  assert.deepEqual(imported.warnings, [])
  const arcs = imported.document.objects.filter(
    (object): object is Extract<GeoObjectDef, { kind: 'arc' }> => object.kind === 'arc',
  )
  assert.equal(arcs.length, 2)
  const circle = arcs.find((arc) => Math.abs(arc.radius - 2) < 1e-9)
  assert.ok(circle !== undefined)
  assert.deepEqual(circle.center, [0, 0, 0])
  const arc = arcs.find((arc) => Math.abs(arc.radius - 1) < 1e-9)
  assert.ok(arc !== undefined)
  assertApprox(arc.startAngle, 0)
  assertApprox(arc.endAngle, Math.PI)
  // 外部 glTF（没有 extras 提示）才是折线：LINES 拓扑用例覆盖了那条路径。
  assert.equal(countKind(imported.document, 'polyline'), 0)
  assert.deepEqual(documentBounds(imported.document), { min: [-2, -2, 0], max: [2, 2, 0] })
  assertValid(imported.document)
})

test('六种初等曲线：Bio→glTF→Bio 按 extras.curve 保持类型，采样误差 <1e-9', () => {
  const entries: {
    name: string
    shape: GeoCurveShape
    kind: GeoObjectDef['kind']
  }[] = []
  const push = (name: string, shape: GeoCurveShape | undefined, kind: GeoObjectDef['kind']): void => {
    assert.ok(shape !== undefined, `${name} 构造失败`)
    entries.push({ name, shape, kind })
  }
  push('line', lineCurveShape([0, 0, 0], [3, 4, 0]), 'line')
  push('polyline', polylineCurveShape([[0, 0, 0], [3, 0, 0], [3, 4, 0]], false), 'polyline')
  push('circle', arcCurveShape([1, 2, 0], [0, 0, 1], 2, 0, 2 * Math.PI), 'arc')
  push('arc', arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0.2, 2.6), 'arc')
  push(
    'ellipse',
    ellipseCurveShape(
      [0, 0, 0],
      [0, 0, 1],
      [Math.cos(0.3), Math.sin(0.3), 0],
      3,
      2,
      0,
      2 * Math.PI,
    ),
    'ellipse',
  )
  // 样条没有 typed 形：保留 nurbs-curve。
  push(
    'spline',
    splineToNurbs([[0, 0, 0], [1, 2, 0], [2, -1, 0], [3, 0, 0]], false),
    'nurbs-curve',
  )

  const document: ArchDocument = {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: entries.length, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
    objects: entries.map((entry, index) => curveObject(entry.shape, `cv-${index + 1}`)),
  }
  assertValid(document)
  const exported = exportGltf(document)
  assert.deepEqual(exported.warnings, [])
  const { json } = splitGlb(exported.bytes)
  // 类型化几何写进 node extras（第三方/测试可直接读到整圆参数）。
  const circleNode = nodeForObject(json, 'cv-3')
  const circleBio = requireRecord(requireRecord(circleNode['extras'], 'circle.extras')['bio'], 'circle.extras.bio')
  const circleCurve = requireRecord(circleBio['curve'], 'circle.extras.bio.curve')
  assert.equal(circleCurve['kind'], 'arc')
  assertApprox(circleCurve['radius'], 2, 1e-12)

  const imported = importGltf(exported.bytes)
  assert.deepEqual(imported.warnings, [])
  assert.equal(imported.document.objects.length, entries.length)

  const pointAt = (object: GeoObjectDef, parameter: number) => {
    switch (object.kind) {
      case 'line':
      case 'arc':
      case 'ellipse':
      case 'polyline':
      case 'polycurve':
        return evaluateCurveShape(object, parameter)
      case 'nurbs-curve':
        return evaluateNurbsCurve(object, parameter)
      default:
        return undefined
    }
  }

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    assert.ok(entry !== undefined)
    const before = document.objects[index]
    const after = imported.document.objects[index]
    assert.ok(before !== undefined && after !== undefined)
    assert.equal(after.kind, entry.kind, `${entry.name} 的 kind 应保持`)
    let maxError = 0
    for (let step = 0; step <= 64; step += 1) {
      const parameter = step / 64
      const expected = pointAt(before, parameter)
      const actual = pointAt(after, parameter)
      assert.ok(expected !== undefined && actual !== undefined)
      maxError = Math.max(
        maxError,
        Math.hypot(expected[0] - actual[0], expected[1] - actual[1], expected[2] - actual[2]),
      )
    }
    assert.ok(maxError < 1e-9, `${entry.name} 往返误差 ${maxError} 应 < 1e-9`)
  }
  assertValid(imported.document)
})

test('LINES 拓扑：孤立线段还原为 line；分叉告警并拆成独立线段', () => {
  // 直线：两个端点本身也是 POINTS 对象；线段导入落成 nurbs-curve + line 提示。
  const lineDocument: ArchDocument = {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 2, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      curveObject(lineCurveShape([0, 0, 0], [1, 0, 0]), 'cv-1'),
    ],
  }
  const lineImported = importGltf(exportGltf(lineDocument).bytes)
  assert.deepEqual(lineImported.warnings, [])
  assert.deepEqual(
    lineImported.document.objects.map((object) => object.kind),
    ['point', 'point', 'line'],
  )
  const line = requireCurve(lineImported.document, 'line')
  assert.deepEqual(line.start, [0, 0, 0])
  assert.deepEqual(line.end, [1, 0, 0])

  // 分叉：1 号顶点接出两条线段，无法确定单链顺序。
  const branched = importGltf(
    buildJsonGltf({
      positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 1, 1, 0],
      mode: 1,
      indices: [0, 1, 1, 2, 1, 3],
    }),
  )
  assert.ok(
    branched.warnings.some((warning) => warning.includes('分叉')),
    branched.warnings.join('；'),
  )
  assert.equal(countKind(branched.document, 'line'), 3)
  // v3：LINES 自带坐标，不再为线段顶点创建 point 对象。
  assert.equal(countByKind(branched.document, 'point'), 0)
  assertValid(branched.document)
})

test('节点 TRS 烘焙 + 交错 bufferView：POINTS 按世界坐标落点', () => {
  const imported = importGltf(
    buildJsonGltf({
      positions: [0, 0, 0, 1, 1, 0],
      mode: 0,
      stride: 16,
      translation: [10, 0, 0],
    }),
  )
  assert.ok(
    imported.warnings.some((warning) => warning.includes('非单位变换')),
    imported.warnings.join('；'),
  )
  assert.equal(countByKind(imported.document, 'point'), 2)
  const points = imported.document.objects.filter(
    (object): object is Extract<GeoObjectDef, { kind: 'point' }> => object.kind === 'point',
  )
  assert.deepEqual(
    points.map((point) => point.point),
    [
      [10, 0, 0],
      [11, 1, 0],
    ],
  )
  assertValid(imported.document)
})

test('不支持的对象：导出逐条告警并跳过，不伪造几何', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 3, curve: 1, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [0, 1, 0] },
      curveObject(
        polylineCurveShape([[0, 0, 0], [1, 0, 0], [0, 1, 0]], true),
        'cv-1',
      ),
      {
        kind: 'planar-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        boundaries: ['cv-1'],
      },
    ],
  }
  const exported = exportGltf(document)
  assert.ok(
    exported.warnings.some((warning) => warning.includes('planar-surface')),
    exported.warnings.join('；'),
  )
  const { json } = splitGlb(exported.bytes)
  // 曲面不产生 node；但它引用的边界曲线是真实几何，会导出一个 node（3 点 + 1 曲线）。
  assert.equal(requireArray(json['nodes'], 'nodes').length, 4, '曲面不应产生 glTF node')
  const imported = importGltf(exported.bytes)
  assert.equal(countByKind(imported.document, 'planar-surface'), 0)
  assert.equal(countByKind(imported.document, 'point'), 3)
  assert.equal(countKind(imported.document, 'polyline'), 1)
})

test('不合法文档导出直接抛 bio-gltf-invalid（不输出半份文件）', () => {
  const broken: ArchDocument = { ...emptyArchDocument(), layers: [] }
  assert.throws(
    () => exportGltf(broken),
    (error: unknown) => error instanceof BioGltfError && error.code === 'bio-gltf-invalid',
  )
})

test('块对象：导出逐条 warning 跳过，不报错也不伪造几何（P237/B1 映射后续再做）', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, block: 2, layer: 1 },
    objects: [
      {
        kind: 'block-definition',
        id: 'blk-1',
        layerId: 'ly-1',
        name: '窗',
        objects: [curveObject(lineCurveShape([0, 0, 0], [1, 0, 0]), 'cv-1')],
      },
      {
        kind: 'block-instance',
        id: 'bin-2',
        layerId: 'ly-1',
        definitionId: 'blk-1',
        insert: [10, 0, 0],
      },
    ],
  }
  assert.equal(hasGeoErrors(validateArchDocument(document)), false)
  const exported = exportGltf(document)
  assert.ok(
    exported.warnings.some(
      (warning) => warning.includes('block-definition') && warning.includes('不支持'),
    ),
    exported.warnings.join('；'),
  )
  assert.ok(
    exported.warnings.some(
      (warning) => warning.includes('block-instance') && warning.includes('不支持'),
    ),
    exported.warnings.join('；'),
  )
  const imported = importGltf(exported.bytes)
  assert.equal(imported.document.objects.length, 0)
})

// ---------------------------------------------------------------------------
// P322：资源放大 / 恶意输入
// ---------------------------------------------------------------------------

/** 一段纯 JSON glTF（无几何）字节。 */
function jsonGltf(value: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, ...value }))
}

test('P322 负/小数 byteLength：解析前明确拒绝，不静默读错区间', () => {
  const negative = jsonGltf({
    buffers: [{ byteLength: -1, uri: 'data:application/octet-stream;base64,AAAA' }],
  })
  assert.throws(
    () => importGltf(negative),
    (error: unknown) =>
      error instanceof BioGltfError &&
      error.code === 'bio-gltf-invalid' &&
      error.message.includes('byteLength') &&
      error.message.includes('非负整数'),
  )
  const fractional = jsonGltf({
    buffers: [{ byteLength: 1.5, uri: 'data:application/octet-stream;base64,AAAA' }],
  })
  assert.throws(
    () => importGltf(fractional),
    (error: unknown) => error instanceof BioGltfError && error.message.includes('非负整数'),
  )
})

test('P322 菱形 DAG：节点展开次数有全局预算，不再指数递归', () => {
  // 65 层、每层两个相同 child：无预算时展开 2^64 次；预算命中后立即停止。
  const nodes = Array.from({ length: 65 }, (_, index) =>
    index < 64 ? { children: [index + 1, index + 1] } : {},
  )
  const imported = importGltf(
    jsonGltf({ scene: 0, scenes: [{ nodes: [0] }], nodes }),
  )
  assert.equal(imported.document.objects.length, 0, 'DAG 里没有几何，不应凭空产出对象')
  assert.ok(
    imported.warnings.some((warning) => warning.includes('展开次数达到全局上限')),
    imported.warnings.join('；'),
  )
  assertValid(imported.document)
})

test('P322 MODE_POINTS：点对象数量有上限，超出后告警并停止放大', () => {
  const vertexCount = 10
  const positions = new Float32Array(vertexCount * 3)
  const indexCount = 20_001
  const indexBytes = new Uint8Array(indexCount * 4)
  const indexView = new DataView(indexBytes.buffer)
  for (let index = 0; index < indexCount; index += 1) {
    indexView.setUint32(index * 4, index % vertexCount, true)
  }
  const binary = new Uint8Array(positions.byteLength + indexBytes.byteLength)
  binary.set(new Uint8Array(positions.buffer), 0)
  binary.set(indexBytes, positions.byteLength)

  const imported = importGltf(
    jsonGltf({
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 }, mode: 0, indices: 1 },
          ],
        },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3' },
        { bufferView: 1, componentType: 5125, count: indexCount, type: 'SCALAR' },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
        { buffer: 0, byteOffset: positions.byteLength, byteLength: indexBytes.byteLength },
      ],
      buffers: [
        {
          byteLength: binary.length,
          uri: `data:application/octet-stream;base64,${Buffer.from(binary).toString('base64')}`,
        },
      ],
    }),
  )
  assert.equal(imported.document.objects.length, 20_000)
  assert.ok(
    imported.warnings.some((warning) => warning.includes('点对象数达到全局上限')),
    imported.warnings.join('；'),
  )
  assertValid(imported.document)
})

test('P322 顶点预算：同一 accessor 被大量节点复用也会在全局顶点数上停住', () => {
  const vertexCount = 1_000
  const positions = new Float32Array(vertexCount * 3)
  for (let index = 0; index < vertexCount; index += 1) {
    positions[index * 3] = index
  }
  const rootCount = 1_001
  const imported = importGltf(
    jsonGltf({
      scene: 0,
      scenes: [{ nodes: new Array<number>(rootCount).fill(0) }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }],
      buffers: [
        {
          byteLength: positions.byteLength,
          uri: `data:application/octet-stream;base64,${Buffer.from(positions.buffer).toString('base64')}`,
        },
      ],
    }),
  )
  // 全局顶点上限 1,000,000：第 1001 次实例会越过预算，因此只产出 1000 个网格。
  assert.equal(imported.document.objects.length, 1_000)
  assert.ok(
    imported.warnings.some((warning) => warning.includes('累计顶点数达到全局上限')),
    imported.warnings.join('；'),
  )
  assertValid(imported.document)
})
