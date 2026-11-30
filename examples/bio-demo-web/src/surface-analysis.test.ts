import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import type { GeoShapeApiResponse } from './geo-shape-api.ts'
import {
  SURFACE_ANALYSIS_KINDS,
  parseSurfaceAnalysisRequest,
  runSurfaceAnalysis,
  surfaceAnalysisResponse,
} from './surface-analysis.ts'

/** 1 m × 1 m 平面四边形（z=0，2 个三角形）。 */
const QUAD = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  indices: [0, 1, 2, 0, 2, 3],
}

/** 1 m × 1 m 竖直四边形（x=0，法线 +X）。 */
const VERTICAL_QUAD = {
  positions: [0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1],
  indices: [0, 1, 2, 0, 2, 3],
}

function body(extra: Record<string, unknown>): Record<string, unknown> {
  return { mesh: QUAD, ...extra }
}

interface ErrorView {
  readonly code: string
  readonly message: string
  readonly field?: string
}

function errorOf(response: GeoShapeApiResponse): ErrorView {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== null && typeof value === 'object', '失败响应必须带 error 对象')
  return value as ErrorView
}

/** 分析结果按字段名读取（`Record<string, unknown>` 的宽松视图）。 */
function analysisOf(response: GeoShapeApiResponse): Record<string, unknown> {
  assert.equal(response.body['ok'], true)
  const value = response.body['analysis']
  assert.ok(value !== null && typeof value === 'object', '成功响应必须带 analysis')
  return value as Record<string, unknown>
}

function num(analysis: Record<string, unknown>, field: string): number {
  const value = analysis[field]
  assert.equal(typeof value, 'number', `${field} 必须是数字（实际 ${String(value)}）`)
  return value as number
}

describe('parseSurfaceAnalysisRequest', () => {
  test('kind 与网格缺一不可；未知 kind 400 且 field=kind', () => {
    const missingKind = surfaceAnalysisResponse(body({}))
    assert.equal(missingKind.status, 400)
    assert.equal(errorOf(missingKind).code, 'geo-invalid-parameter')
    assert.equal(errorOf(missingKind).field, 'kind')

    const unknownKind = surfaceAnalysisResponse(body({ kind: 'zebra' }))
    assert.equal(unknownKind.status, 400)
    assert.equal(errorOf(unknownKind).field, 'kind')

    const missingMesh = surfaceAnalysisResponse({ kind: 'curvature' })
    assert.equal(missingMesh.status, 400)
    assert.equal(errorOf(missingMesh).field, 'mesh')
  })

  test('四个 kind 都在白名单里（与命令表同源）', () => {
    assert.deepEqual([...SURFACE_ANALYSIS_KINDS], ['curvature', 'draft', 'section', 'statistics'])
  })

  test('缺省值：曲率高斯、拔模 +Z 0.5°、统计带惯性矩', () => {
    const curvature = parseSurfaceAnalysisRequest(body({ kind: 'curvature' }))
    assert.ok(curvature.ok)
    assert.equal(curvature.value.kind, 'curvature')
    assert.equal(curvature.value.kind === 'curvature' ? curvature.value.curvature : '', 'gaussian')

    const draft = parseSurfaceAnalysisRequest(body({ kind: 'draft' }))
    assert.ok(draft.ok)
    assert.equal(draft.value.kind, 'draft')
    assert.deepEqual(draft.value.kind === 'draft' ? draft.value.direction : null, [0, 0, 1])
    assert.equal(draft.value.kind === 'draft' ? draft.value.toleranceDeg : 0, 0.5)

    const statistics = parseSurfaceAnalysisRequest(body({ kind: 'statistics' }))
    assert.ok(statistics.ok)
    assert.equal(statistics.value.kind, 'statistics')
    assert.equal(
      statistics.value.kind === 'statistics' ? statistics.value.includeInertia : null,
      true,
    )
  })

  test('网格形状错误 400：非 3 倍数 / 越界索引 / 非有限坐标', () => {
    const badLength = surfaceAnalysisResponse({
      kind: 'statistics',
      mesh: { positions: [0, 0, 0, 1, 0], indices: [0, 1, 2] },
    })
    assert.equal(badLength.status, 400)
    assert.equal(errorOf(badLength).field, 'mesh.positions')

    const badIndex = surfaceAnalysisResponse({
      kind: 'statistics',
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 9] },
    })
    assert.equal(badIndex.status, 400)
    assert.match(errorOf(badIndex).message, /越界/)

    const nan = surfaceAnalysisResponse({
      kind: 'statistics',
      mesh: { positions: [0, 0, Number.NaN], indices: [0, 0, 0] },
    })
    assert.equal(nan.status, 400)
    assert.match(errorOf(nan).message, /有限数值/)
  })

  test('拔模方向零向量 400（不静默取默认方向）', () => {
    const zero = surfaceAnalysisResponse(body({ kind: 'draft', direction: [0, 0, 0] }))
    assert.equal(zero.status, 400)
    assert.equal(errorOf(zero).field, 'direction')
  })

  test('断面必须显式给平面；零法向 400', () => {
    const missing = surfaceAnalysisResponse(body({ kind: 'section' }))
    assert.equal(missing.status, 400)
    assert.equal(errorOf(missing).field, 'plane')

    const zeroNormal = surfaceAnalysisResponse(
      body({ kind: 'section', plane: { origin: [0, 0, 0], normal: [0, 0, 0] } }),
    )
    assert.equal(zeroNormal.status, 400)
    assert.equal(errorOf(zeroNormal).field, 'plane.normal')
  })
})

describe('runSurfaceAnalysis', () => {
  test('平面曲率：平均曲率全 0；高斯只统计拓扑角亏', () => {
    const mean = analysisOf(
      surfaceAnalysisResponse(body({ kind: 'curvature', curvature: 'mean' })),
    )
    assert.equal(mean['kind'], 'curvature')
    assert.equal(mean['curvature'], 'mean')
    assert.equal(num(mean, 'vertexCount'), 4)
    assert.equal(num(mean, 'triangleCount'), 2)
    // 开放面片的所有顶点都是边界顶点，平均曲率按口径记 0（不假装算出值）。
    assert.equal(num(mean, 'boundaryVertices'), 4)
    assert.ok(Math.abs(num(mean, 'max')) < 1e-6, `max=${String(mean['max'])}`)
    assert.ok(Math.abs(num(mean, 'min')) < 1e-6, `min=${String(mean['min'])}`)

    // 高斯：开放面片的角亏来自"边界顶点按 π 计"的离散口径，
    // 4 个 90° 角 → 总角亏 2π（不是 0；这是离散近似，不是平面有曲率）。
    const gaussian = analysisOf(surfaceAnalysisResponse(body({ kind: 'curvature' })))
    assert.equal(gaussian['curvature'], 'gaussian')
    assert.ok(
      Math.abs(num(gaussian, 'totalAngleDefect') - 2 * Math.PI) < 1e-6,
      `totalAngleDefect=${String(gaussian['totalAngleDefect'])}`,
    )
    assert.equal(num(gaussian, 'interiorVertices'), 0)
  })

  test('水平面 +Z 拉拔：全部 +90°；竖直面 0°', () => {
    const horizontal = analysisOf(surfaceAnalysisResponse(body({ kind: 'draft' })))
    assert.equal(num(horizontal, 'faceCount'), 2)
    assert.ok(Math.abs(num(horizontal, 'min') - 90) < 1e-6)
    assert.ok(Math.abs(num(horizontal, 'max') - 90) < 1e-6)
    assert.equal(num(horizontal, 'horizontalFaces'), 2)
    assert.equal(num(horizontal, 'undercutFaces'), 0)

    const vertical = analysisOf(
      surfaceAnalysisResponse({ mesh: VERTICAL_QUAD, kind: 'draft' }),
    )
    assert.ok(Math.abs(num(vertical, 'min')) < 1e-6)
    assert.equal(num(vertical, 'verticalFaces'), 2)

    // 拉拔方向换成 +X 时，竖直面（法向 +X）变水平面。
    const flipped = analysisOf(
      surfaceAnalysisResponse({ mesh: VERTICAL_QUAD, kind: 'draft', direction: [1, 0, 0] }),
    )
    assert.ok(Math.abs(num(flipped, 'min') - 90) < 1e-6)
  })

  test('断面：z=0.5 切平面网格 0 段；竖直面切口 2 段、总长 1', () => {
    const miss = analysisOf(
      surfaceAnalysisResponse(
        body({ kind: 'section', plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] } }),
      ),
    )
    assert.equal(num(miss, 'segmentCount'), 0)
    assert.equal(miss['bounds'], null)

    // 竖直四边形 z=0..1，z=0.5 切一刀：对角线把切口分成 2 段，总长 1、开放链。
    const cut = analysisOf(
      surfaceAnalysisResponse({
        mesh: VERTICAL_QUAD,
        kind: 'section',
        plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      }),
    )
    assert.equal(num(cut, 'segmentCount'), 2)
    assert.ok(Math.abs(num(cut, 'totalLength') - 1) < 1e-9)
    assert.equal(num(cut, 'openChainCount'), 1)
    assert.equal(num(cut, 'closedLoopCount'), 0)
  })

  test('统计：面积 1 m²、体积 0（非闭合面没有体积）、warnings 说明非闭合', () => {
    const analysis = analysisOf(surfaceAnalysisResponse(body({ kind: 'statistics' })))
    assert.equal(analysis['kind'], 'statistics')
    assert.equal(num(analysis, 'vertexCount'), 4)
    assert.equal(num(analysis, 'triangleCount'), 2)
    assert.ok(Math.abs(num(analysis, 'area') - 1) < 1e-9, `area=${String(analysis['area'])}`)
    assert.equal(num(analysis, 'absVolume'), 0)
    const massProperties = analysis['massProperties']
    assert.ok(massProperties !== null && typeof massProperties === 'object')
    assert.equal((massProperties as Record<string, unknown>)['watertight'], false)
    assert.ok(
      Array.isArray(analysis['warnings']) && (analysis['warnings'] as unknown[]).length > 0,
      '非闭合网格必须给出提示',
    )
    // includeInertia=false → inertia 为 null（不算就不假装算过）。
    const light = analysisOf(
      surfaceAnalysisResponse(body({ kind: 'statistics', includeInertia: false })),
    )
    const lightMass = light['massProperties']
    assert.ok(lightMass !== null && typeof lightMass === 'object')
    assert.equal((lightMass as Record<string, unknown>)['inertia'], null)
  })

  test('values 是普通数组（JSON 里没有 TypedArray）', () => {
    const analysis = analysisOf(surfaceAnalysisResponse(body({ kind: 'draft' })))
    const values = analysis['values']
    assert.ok(Array.isArray(values))
    assert.equal((values as unknown[]).length, 2)
    const section = analysisOf(
      surfaceAnalysisResponse({
        mesh: VERTICAL_QUAD,
        kind: 'section',
        plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      }),
    )
    const segments = section['segments']
    assert.ok(Array.isArray(segments))
    assert.equal((segments as unknown[]).length, 12)
  })

  test('runSurfaceAnalysis 可直接调用（无 HTTP 信封）', () => {
    const parsed = parseSurfaceAnalysisRequest(body({ kind: 'statistics' }))
    assert.ok(parsed.ok)
    const analysis = runSurfaceAnalysis(parsed.value)
    assert.equal(analysis['kind'], 'statistics')
  })
})
