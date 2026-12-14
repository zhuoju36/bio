/**
 * 网格文档对象（P176/M5b）的契约测试。
 *
 * 锁住的是**文档/HTTP 共同依赖的边界**，不是行覆盖率：
 *  - 小端 Float32/Uint32 字节 ↔ base64 往返（含可选法向）；
 *  - 单位立方体 12 三角的 bounds / volume（解析值 1 m³）与 documentStats；
 *  - 校验矩阵：坏 base64、非 4 字节对齐、计数/长度/索引/法向不匹配、16 MB 上限；
 *  - 老 v2 文档缺 `counters.mesh` 时打开补 0，版本仍为 2。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GEO_MESH_MAX_BYTES,
  cloneArchDocument,
  decodeMeshDef,
  documentBounds,
  documentStats,
  emptyArchDocument,
  encodeMesh,
  encodeMeshPoly,
  encodeMeshQuad,
  decodeMeshPoly,
  decodeMeshQuad,
  meshBounds,
  meshStats,
  meshVolume,
  migrateMeshQuadToPoly,
  parseArchDocument,
  serializeArchDocument,
  validateArchDocument,
  visibleDocumentBounds,
} from '@building-in-one/bio-geo'
import type { ArchDocument, GeoMeshDef } from '@building-in-one/bio-geo'

/** 单位立方体：8 顶点、12 三角，朝向一致且全部朝外（体积 = 1）。 */
function cubeMesh(): { positions: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const indices = new Uint32Array([
    // 底 (-Z)、顶 (+Z)
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    // 前 (-Y)、后 (+Y)
    0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
    // 左 (-X)、右 (+X)
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ])
  return { positions, indices }
}

function cubeDef(overrides: Partial<GeoMeshDef> = {}): GeoMeshDef {
  const encoded = encodeMesh(cubeMesh().positions, cubeMesh().indices)
  return { kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...encoded, ...overrides }
}

function documentWith(def: GeoMeshDef): ArchDocument {
  const empty = emptyArchDocument()
  return {
    ...empty,
    counters: { ...empty.counters, mesh: 1 },
    objects: [def],
  }
}

function issueCodes(value: unknown): string[] {
  return validateArchDocument(value).map((issue) => issue.code)
}

test('encodeMesh / decodeMeshDef：小端 base64 往返、计数与可选法向', () => {
  const { positions, indices } = cubeMesh()
  const normals = new Float32Array(positions.length)
  for (let index = 0; index < normals.length; index += 1) normals[index] = index / 10

  const encoded = encodeMesh(positions, indices, normals)
  assert.equal(encoded.vertexCount, 8)
  assert.equal(encoded.triangleCount, 12)
  assert.equal(encoded.positionsBase64.length, Math.ceil(positions.byteLength / 3) * 4)
  assert.ok(encoded.normalsBase64 !== undefined)

  const def = cubeDef({ ...encoded })
  const decoded = decodeMeshDef(def)
  assert.deepEqual([...decoded.positions], [...positions])
  assert.deepEqual([...decoded.indices], [...indices])
  assert.ok(decoded.normals !== undefined)
  assert.deepEqual([...decoded.normals], [...normals])

  // 无 normals 时对象上不落键（exactOptionalPropertyTypes 的“有无”语义）。
  const withoutNormals = encodeMesh(positions, indices)
  assert.equal('normalsBase64' in withoutNormals, false)
  assert.equal(decodeMeshDef(cubeDef()).normals, undefined)
})

test('网格校验：合法立方体零错误、ms- 前缀与 counters.mesh', () => {
  const document = documentWith(cubeDef())
  assert.deepEqual(validateArchDocument(document), [])
  assert.equal(document.version, 6)
  assert.deepEqual(documentStats(document), {
    points: 0,
    curves: 0,
    surfaces: 0,
    meshes: 1,
    annotations: 0,
    objects: 1,
    layers: 1,
    blocks: 0,
  })

  const wrongPrefix = documentWith(cubeDef({ id: 'sf-1' }))
  assert.ok(issueCodes(wrongPrefix).includes('geo-id-invalid'))

  const missingCounter: ArchDocument = {
    ...document,
    counters: { point: 0, curve: 0, surface: 0, layer: 1 },
  } as ArchDocument
  assert.ok(issueCodes(missingCounter).includes('geo-counters-invalid'))
})

test('网格校验矩阵：坏 base64 / 非 4 字节对齐 / 计数 / 长度 / 索引越界 / 法向不匹配', () => {
  const base = cubeDef()
  const cases: ReadonlyArray<{ readonly def: GeoMeshDef; readonly code: string }> = [
    { def: cubeDef({ positionsBase64: '!!!!' }), code: 'geo-mesh-invalid' },
    { def: cubeDef({ positionsBase64: 'AAAA' }), code: 'geo-mesh-invalid' },
    { def: cubeDef({ indicesBase64: 'AAA' }), code: 'geo-mesh-invalid' },
    { def: cubeDef({ vertexCount: -1 }), code: 'geo-mesh-invalid' },
    { def: cubeDef({ triangleCount: 1.5 }), code: 'geo-mesh-invalid' },
    { def: cubeDef({ triangleCount: 11 }), code: 'geo-mesh-invalid' },
    { def: cubeDef({ vertexCount: 9 }), code: 'geo-mesh-invalid' },
    { def: cubeDef({ normalsBase64: encodeMesh(new Float32Array([0, 0, 1]), new Uint32Array()).positionsBase64 }), code: 'geo-mesh-invalid' },
  ]
  for (const { def, code } of cases) {
    const codes = issueCodes(documentWith(def))
    assert.ok(codes.includes(code), `${JSON.stringify(def).slice(0, 80)} 应报 ${code}，实际 ${codes.join(',')}`)
  }

  // 索引越界：把最后一个索引改成顶点数（8）。
  const indices = new Uint32Array(cubeMesh().indices)
  indices[indices.length - 1] = 8
  const outOfRange = encodeMesh(cubeMesh().positions, indices)
  assert.ok(issueCodes(documentWith(cubeDef(outOfRange))).includes('geo-mesh-invalid'))

  // 合法文档不应被误报。
  assert.deepEqual(validateArchDocument(documentWith(base)), [])
})

test('P322 Float32 NaN / Infinity：positions 与 normals 在文档校验层拒绝', () => {
  const nanPositions = cubeMesh().positions.slice()
  nanPositions[4] = Number.NaN
  const nanIssues = validateArchDocument(
    documentWith(cubeDef(encodeMesh(nanPositions, cubeMesh().indices))),
  )
  assert.ok(
    nanIssues.some(
      (issue) => issue.code === 'geo-mesh-invalid' && issue.message.includes('NaN/Infinity'),
    ),
    nanIssues.map((issue) => issue.message).join('；'),
  )

  const infinitePositions = cubeMesh().positions.slice()
  infinitePositions[7] = Number.POSITIVE_INFINITY
  const infiniteIssues = validateArchDocument(
    documentWith(cubeDef(encodeMesh(infinitePositions, cubeMesh().indices))),
  )
  assert.ok(
    infiniteIssues.some(
      (issue) => issue.code === 'geo-mesh-invalid' && issue.message.includes('positionsBase64'),
    ),
  )

  const normals = new Float32Array(cubeMesh().positions.length)
  normals[2] = Number.NaN
  const normalIssues = validateArchDocument(
    documentWith(cubeDef(encodeMesh(cubeMesh().positions, cubeMesh().indices, normals))),
  )
  assert.ok(
    normalIssues.some(
      (issue) => issue.code === 'geo-mesh-invalid' && issue.message.includes('normalsBase64'),
    ),
  )

  // 合法网格不误报。
  assert.deepEqual(validateArchDocument(documentWith(cubeDef())), [])
})

test('网格校验：单对象解码后超过 16 MB 报 geo-mesh-too-large', () => {
  // 直接造一份超过上限的 positions（避免生成一个真实的大网格）。
  const oversized = Buffer.alloc(GEO_MESH_MAX_BYTES + 4).toString('base64')
  const def = cubeDef({ positionsBase64: oversized, vertexCount: 0, indicesBase64: '', triangleCount: 0 })
  const codes = issueCodes(documentWith(def))
  assert.ok(codes.includes('geo-mesh-too-large'), `应报 geo-mesh-too-large，实际 ${codes.join(',')}`)
  assert.ok(!codes.includes('geo-mesh-invalid'))
})

test('网格校验：畸形输入不抛（非字符串/非对象字段）', () => {
  const def = cubeDef() as unknown as Record<string, unknown>
  def['positionsBase64'] = 42
  def['indicesBase64'] = null
  def['normalsBase64'] = {}
  def['triangleCount'] = '12'
  def['vertexCount'] = []
  const codes = issueCodes(documentWith(def as unknown as GeoMeshDef))
  assert.ok(codes.includes('geo-mesh-invalid'))
  assert.doesNotThrow(() => validateArchDocument({ objects: [def], counters: null, layers: null }))
})

test('meshBounds / meshVolume / meshStats：单位立方体体积 = 1 m³', () => {
  const def = cubeDef()
  assert.deepEqual(meshBounds(def), { min: [0, 0, 0], max: [1, 1, 1] })
  assert.equal(meshVolume(def), 1)
  assert.deepEqual(meshStats(def), {
    vertexCount: 8,
    triangleCount: 12,
    volume: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  })

  // 空网格没有包围盒，体积按 0。
  const empty = cubeDef({ positionsBase64: '', indicesBase64: '', vertexCount: 0, triangleCount: 0 })
  assert.equal(meshBounds(empty), undefined)
  assert.equal(meshVolume(empty), 0)
})

test('documentBounds / visibleDocumentBounds 纳入网格顶点；可见性按图层/对象样式', () => {
  const document = documentWith(cubeDef())
  assert.deepEqual(documentBounds(document), { min: [0, 0, 0], max: [1, 1, 1] })
  assert.deepEqual(visibleDocumentBounds(document), { min: [0, 0, 0], max: [1, 1, 1] })

  const hidden: ArchDocument = {
    ...document,
    layers: document.layers.map((layer) => ({ ...layer, visible: false })),
  }
  assert.deepEqual(documentBounds(hidden), { min: [0, 0, 0], max: [1, 1, 1] })
  assert.equal(visibleDocumentBounds(hidden), undefined)
})

test('网格克隆 / 序列化往返：base64、计数、法向与样式保持', () => {
  const normals = new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])
  const encoded = encodeMesh(cubeMesh().positions, cubeMesh().indices, normals)
  const def = cubeDef({ ...encoded, style: { color: '#112233', visible: true } })
  const document = documentWith(def)
  const cloned = cloneArchDocument(document)
  assert.deepEqual(cloned, document)
  assert.equal(parseArchDocument(JSON.parse(serializeArchDocument(document))).ok, true)

  // 曲线统一后不迁移旧版本：v2 文档直接拒绝。
  const oldV2 = {
    ...document,
    version: 2,
    counters: { point: 0, curve: 0, surface: 0, layer: 1 },
  }
  const parsed = parseArchDocument(oldV2)
  assert.equal(parsed.ok, false)
})

test('四边拓扑元数据（P288）：编码/解码往返、clone 保留、坏布局报 geo-mesh-invalid', () => {
  const faceOffsets = Uint32Array.from([0, 4, 8, 12, 16, 20, 24])
  const faceVertices = Uint32Array.from([
    0, 3, 2, 1,
    4, 5, 6, 7,
    0, 1, 5, 4,
    1, 2, 6, 5,
    2, 3, 7, 6,
    3, 0, 4, 7,
  ])
  const quad = encodeMeshQuad(faceOffsets, faceVertices)
  assert.equal(quad.faceCount, 6)
  assert.equal(quad.quadCount, 6)

  const def = cubeDef({ quad })
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(documentWith(def))))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const decoded = parsed.document.objects[0]
  assert.ok(decoded !== undefined && decoded.kind === 'mesh')
  assert.deepEqual(decoded.quad, quad)
  const topology = decodeMeshQuad(decoded)
  assert.ok(topology !== undefined)
  assert.deepEqual([...topology.faceOffsets], [...faceOffsets])
  assert.deepEqual([...topology.faceVertices], [...faceVertices])

  // 深拷贝（撤销栈/块定义）保留 quad，且不共享可变对象。
  const cloned = cloneArchDocument(parsed.document)
  const clonedMesh = cloned.objects[0]
  assert.ok(clonedMesh !== undefined && clonedMesh.kind === 'mesh')
  assert.deepEqual(clonedMesh.quad, quad)
  assert.notEqual(clonedMesh.quad, decoded.quad)

  // 末项与 faceVertices 长度不一致：写闸门拒绝，不静默修。
  const broken = {
    ...quad,
    faceOffsetsBase64: encodeMeshQuad(
      Uint32Array.from([0, 4, 8]),
      faceVertices.slice(0, 8),
    ).faceOffsetsBase64,
  }
  const issues = validateArchDocument(documentWith(cubeDef({ quad: broken })))
  assert.ok(issues.some((issue) => issue.code === 'geo-mesh-invalid'))
  // 每面 2 个角（< 3）同样拒绝。
  const tooSmall = encodeMeshQuad(
    Uint32Array.from([0, 2, 4]),
    Uint32Array.from([0, 1, 2, 3]),
  )
  const tooSmallIssues = validateArchDocument(documentWith(cubeDef({ quad: tooSmall })))
  assert.ok(tooSmallIssues.some((issue) => issue.code === 'geo-mesh-invalid'))
})

test('ADR-0069 schema v2 poly：任意 3..=N 边面表、triCacheHash 校验与旧 quad 自动迁移', () => {
  const cube = cubeMesh()
  const faceOffsets = Uint32Array.from([0, 4, 8, 12, 16, 20, 24])
  const faceVertices = Uint32Array.from([
    0, 3, 2, 1,
    4, 5, 6, 7,
    0, 1, 5, 4,
    1, 2, 6, 5,
    2, 3, 7, 6,
    3, 0, 4, 7,
  ])
  const poly = encodeMeshPoly(faceOffsets, faceVertices, cube.indices)
  assert.equal(poly.faceCount, 6)
  assert.equal(poly.quadCount, 6)
  assert.equal(poly.nGonCount, 0)
  assert.match(poly.triCacheHash ?? '', /^[0-9a-f]{16}$/)

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(documentWith(cubeDef({ poly })))))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const decoded = parsed.document.objects[0]
  assert.ok(decoded?.kind === 'mesh')
  assert.deepEqual(decoded.poly, poly)

  // triCacheHash 与三角缓存不一致时必须拒绝加载并提示重建。
  const mismatch = { ...poly, triCacheHash: '0000000000000000' }
  const mismatchIssues = validateArchDocument(documentWith(cubeDef({ poly: mismatch })))
  assert.ok(mismatchIssues.some((i) => i.code === 'geo-mesh-invalid' && /不一致/.test(i.message)))

  // 8 边形面（N > 6）同样允许并准确计数 nGonCount=1。
  const octPos = new Float32Array(8 * 3)
  for (let k = 0; k < 8; k += 1) {
    const a = (Math.PI * 2 * k) / 8
    octPos[k * 3] = Math.cos(a)
    octPos[k * 3 + 1] = Math.sin(a)
  }
  const octIdx = Uint32Array.from([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7])
  const octEncoded = encodeMesh(octPos, octIdx)
  const octPoly = encodeMeshPoly(
    Uint32Array.from([0, 8]),
    Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
    octIdx,
  )
  assert.equal(octPoly.nGonCount, 1)
  const octDef: GeoMeshDef = { kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...octEncoded, poly: octPoly }
  assert.deepEqual(validateArchDocument(documentWith(octDef)), [])

  // 旧 quad 元数据自动迁移为 poly。
  const legacyQuad = encodeMeshQuad(faceOffsets, faceVertices)
  const legacyDef = cubeDef({ quad: legacyQuad })
  const migrated = migrateMeshQuadToPoly(legacyDef)
  assert.deepEqual(migrated, poly)
  assert.deepEqual([...(decodeMeshPoly(legacyDef)?.faceOffsets ?? [])], [...faceOffsets])
})
