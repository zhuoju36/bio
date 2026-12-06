import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  emptyArchDocument,
  hasGeoErrors,
  parseArchDocument,
  serializeArchDocument,
  validateArchDocument,
} from './index.ts'
import type { ArchDocument, GeoIssueCode } from './index.ts'

/** v6 文档里加一条带 parameterization 的直线 + 一个拉伸曲面。 */
function documentWithParameterization(): ArchDocument {
  const base = emptyArchDocument()
  return {
    ...base,
    objects: [
      {
        kind: 'line',
        id: 'cv-1',
        layerId: 'ly-1',
        start: [0, 0, 0],
        end: [1, 0, 0],
        // 3dm 源参数域是 [2,5]，与 line 自然域 [0,1] 不同。
        parameterization: { domain: [2, 5] },
      },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0],
        ],
        closed: true,
      },
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: 'cv-2',
        vector: [0, 0, 10],
        parameterization: {
          domain: [0, 1],
          domainV: [0, 10],
          periodic: false,
          periodicV: false,
        },
      },
    ],
    counters: { ...base.counters, curve: 2, surface: 1 },
  }
}

function codes(value: unknown): GeoIssueCode[] {
  return validateArchDocument(value).map((issue) => issue.code)
}

test('parameterization 是 v6 加法字段：缺省不落键、给出时原样保留', () => {
  const document = documentWithParameterization()
  assert.equal(hasGeoErrors(validateArchDocument(document)), false)

  const serialized = serializeArchDocument(document)
  assert.match(serialized, /"parameterization"/)
  assert.match(serialized, /"domain": \[\s*2,\s*5\s*\]/)

  // 缺省（不写键）时序列化不应凭空加 parameterization。
  const plain = emptyArchDocument()
  assert.doesNotMatch(serializeArchDocument(plain), /parameterization/)

  // parse 后仍在，且 clone 深拷贝数组（改原数组不污染克隆）。
  const parsed = parseArchDocument(document)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const cloned = cloneArchDocument(parsed.document)
  const line = cloned.objects[0]
  assert.ok(line !== undefined && line.kind === 'line')
  if (line === undefined || line.kind !== 'line') return
  assert.deepEqual(line.parameterization?.domain, [2, 5])
  const original = document.objects[0]
  assert.ok(original !== undefined && original.kind === 'line')
  if (original === undefined || original.kind !== 'line') return
  assert.notEqual(line.parameterization?.domain, original.parameterization?.domain)
})

test('parameterization 域必须有限递增', () => {
  const document = documentWithParameterization()
  const line = document.objects[0]
  assert.ok(line !== undefined && line.kind === 'line')
  if (line === undefined || line.kind !== 'line') return
  assert.ok(
    codes({
      ...document,
      objects: [
        { ...line, parameterization: { domain: [5, 2] } },
        ...document.objects.slice(1),
      ],
    }).includes('geo-parameterization-invalid'),
  )
})

test('曲线不接受曲面专用字段；曲面 seam 必须落在域内且对应方向周期', () => {
  const document = documentWithParameterization()
  const line = document.objects[0]
  const surface = document.objects[2]
  assert.ok(line !== undefined && line.kind === 'line')
  assert.ok(surface !== undefined && surface.kind === 'extrude-surface')
  if (line === undefined || line.kind !== 'line') return
  if (surface === undefined || surface.kind !== 'extrude-surface') return

  const curveWithSurfaceField = {
    ...document,
    objects: [
      { ...line, parameterization: { domain: [0, 1], domainV: [0, 1] } },
      ...document.objects.slice(1),
    ],
  }
  assert.ok(codes(curveWithSurfaceField).includes('geo-parameterization-invalid'))

  const badSeam = {
    ...document,
    objects: [
      line,
      document.objects[1]!,
      {
        ...surface,
        parameterization: {
          domain: [0, 1],
          domainV: [0, 10],
          periodic: true,
          seam: 5,
        },
      },
    ],
  }
  assert.ok(codes(badSeam).includes('geo-parameterization-invalid'))

  const seamWithoutPeriodic = {
    ...document,
    objects: [
      line,
      document.objects[1]!,
      { ...surface, parameterization: { domain: [0, 1], seam: 0 } },
    ],
  }
  assert.ok(codes(seamWithoutPeriodic).includes('geo-parameterization-invalid'))
})
