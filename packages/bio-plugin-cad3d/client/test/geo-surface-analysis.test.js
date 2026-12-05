/**
 * 曲面只读分析客户端契约测试（P258/S5）。
 *
 * 钉住的决策点：
 *  - 目标/网格前置：只看 1 张曲面、网格未就绪就禁用（不分析空网格）；
 *  - 请求体：四种 kind 的字段与缺省值；非法方向/平面/容差在发请求前拦下；
 *  - 结果归一化：kind 不匹配、缺关键数字的响应被拒绝（不上面板）；
 *  - 文案/面板行：数字与单位与 `bio-mesh` 口径一致；
 *  - 命令表：5 条只读命令，可用性原因来自同一函数。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SURFACE_ANALYSIS_COMMAND_IDS,
  SURFACE_ANALYSIS_KINDS,
  SURFACE_DRAFT_DIRECTION_TOKENS,
  buildSurfaceAnalysisRequest,
  createGeoSurfaceAnalysisCommands,
  describeSurfaceAnalysis,
  normalizeDraftDirection,
  normalizeSurfaceAnalysis,
  surfaceAnalysisMesh,
  surfaceAnalysisOverlay,
  surfaceAnalysisPanelRows,
  surfaceAnalysisReason,
  surfaceAnalysisTarget,
  surfaceSectionPlane,
} from '../geo-surface-analysis.js'

const DOCUMENT = {
  format: 'bio-arch',
  version: 4,
  units: 'm',
  tolerance: 1e-6,
  counters: { point: 0, curve: 1, surface: 2 },
  objects: normalizeLegacyObjects([
    { kind: 'polyline', id: 'cv-1', points: [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]], closed: true },
    { kind: 'planar-surface', id: 'sf-1', boundaries: ['cv-1'] },
    { kind: 'extrude-surface', id: 'sf-2', profile: ['cv-1'], vector: [0, 0, 2] },
  ]),
}

const MESH = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  indices: [0, 1, 2, 0, 2, 3],
}

const RECORD = {
  objectId: 'sf-1',
  kind: 'planar-surface',
  hasMesh: true,
  error: null,
  mesh: { ...MESH, normals: [], faceOfTriangle: [], edges: [] },
}

const CPLANE = { name: 'top', origin: [0, 0, 1], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] }

/* ─────────────────────────── 目标 / 网格 ─────────────────────────── */

test('surfaceAnalysisTarget：未选/多选/不存在/非曲面都给可读原因', () => {
  assert.match(
    surfaceAnalysisTarget({ document: DOCUMENT, selectedIds: [] }).error,
    /先选中 1 张曲面/,
  )
  assert.match(
    surfaceAnalysisTarget({ document: DOCUMENT, selectedIds: ['sf-1', 'sf-2'] }).error,
    /一次只看 1 张/,
  )
  assert.match(
    surfaceAnalysisTarget({ document: DOCUMENT, selectedIds: ['sf-9'] }).error,
    /已不存在/,
  )
  assert.match(
    surfaceAnalysisTarget({ document: DOCUMENT, selectedIds: ['cv-1'] }).error,
    /不是曲面/,
  )
  const target = surfaceAnalysisTarget({ document: DOCUMENT, selectedIds: ['sf-1'] })
  assert.equal(target.objectId, 'sf-1')
  assert.equal(target.object.id, 'sf-1')
})

test('surfaceAnalysisMesh：未就绪/空网格拒绝；正常返回最小网格', () => {
  assert.match(surfaceAnalysisMesh(undefined).message, /未就绪/)
  assert.match(surfaceAnalysisMesh({ mesh: null }).message, /未就绪/)
  assert.match(
    surfaceAnalysisMesh({ mesh: { positions: [0, 0, 0], indices: [] } }).message,
    /为空/,
  )
  const mesh = surfaceAnalysisMesh(RECORD)
  assert.equal(mesh.ok, true)
  assert.deepEqual(mesh.mesh.indices, MESH.indices)
})

test('normalizeDraftDirection：六个 token 认，未知不静默取 +Z', () => {
  for (const token of SURFACE_DRAFT_DIRECTION_TOKENS) {
    const parsed = normalizeDraftDirection(token)
    assert.equal(parsed.ok, true, token)
  }
  assert.deepEqual(normalizeDraftDirection('y').direction, [0, 1, 0])
  const bad = normalizeDraftDirection('up')
  assert.equal(bad.ok, false)
  assert.match(bad.message, /z \/ -z/)
})

/* ─────────────────────────── 断面平面 ─────────────────────────── */

test('surfaceSectionPlane：offset 沿法向平移、翻转只改法向', () => {
  const base = surfaceSectionPlane(CPLANE, 0, false)
  assert.equal(base.ok, true)
  assert.deepEqual(base.plane.origin, [0, 0, 1])
  assert.deepEqual(base.plane.normal, [0, 0, 1])

  const offset = surfaceSectionPlane(CPLANE, 0.5, false)
  assert.deepEqual(offset.plane.origin, [0, 0, 1.5])
  assert.deepEqual(offset.plane.normal, [0, 0, 1])

  const flipped = surfaceSectionPlane(CPLANE, 0.5, true)
  assert.deepEqual(flipped.plane.origin, [0, 0, 1.5], '翻转不移动平面')
  assert.deepEqual(flipped.plane.normal, [0, 0, -1])
})

test('surfaceSectionPlane：坏工作平面/越界偏移/非有限 offset 给原因', () => {
  assert.equal(surfaceSectionPlane(null, 0, false).ok, false)
  assert.equal(surfaceSectionPlane({ ...CPLANE, normal: [0, 0, 0] }, 0, false).ok, false)
  assert.equal(surfaceSectionPlane(CPLANE, 51, false).ok, false)
  assert.equal(surfaceSectionPlane(CPLANE, Number.NaN, false).ok, false)
})

/* ─────────────────────────── 请求体 ─────────────────────────── */

test('buildSurfaceAnalysisRequest：四种 kind 的字段与缺省值（不含 mesh）', () => {
  const curvature = buildSurfaceAnalysisRequest('curvature', {})
  assert.deepEqual(curvature.body.kind, 'curvature')
  assert.equal(curvature.body.curvature, 'gaussian')
  // 网格由会话附加（与视口同一份 tessellate），请求体构造不重复携带。
  assert.equal(curvature.body.mesh, undefined)
  assert.equal(buildSurfaceAnalysisRequest('curvature', { curvature: 'mean' }).body.curvature, 'mean')

  const draft = buildSurfaceAnalysisRequest('draft', { direction: 'x', toleranceDeg: 1 })
  assert.deepEqual(draft.body.direction, [1, 0, 0])
  assert.equal(draft.body.toleranceDeg, 1)
  assert.equal(buildSurfaceAnalysisRequest('draft', {}).body.toleranceDeg, undefined)

  const plane = { origin: [0, 0, 0], normal: [0, 0, 1] }
  const section = buildSurfaceAnalysisRequest('section', { plane })
  assert.deepEqual(section.body.plane, plane)

  const statistics = buildSurfaceAnalysisRequest('statistics', {})
  assert.equal(statistics.body.includeInertia, false)
  assert.equal(
    buildSurfaceAnalysisRequest('statistics', { includeInertia: true }).body.includeInertia,
    true,
  )
})

test('buildSurfaceAnalysisRequest：未知 kind/坏方向/坏容差/缺平面给可读原因', () => {
  assert.match(buildSurfaceAnalysisRequest('zebra', {}).message, /未知的曲面分析种类/)
  assert.match(
    buildSurfaceAnalysisRequest('draft', { direction: 'up' }).message,
    /拔模方向/,
  )
  assert.match(
    buildSurfaceAnalysisRequest('draft', { toleranceDeg: 120 }).message,
    /0\.\.90/,
  )
  assert.match(buildSurfaceAnalysisRequest('section', {}).message, /断面需要/)
})

/* ─────────────────────── 结果归一化 / 文案 ─────────────────────── */

const CURVATURE = {
  kind: 'curvature',
  curvature: 'gaussian',
  vertexCount: 4,
  triangleCount: 2,
  values: [0, 0, 0, 0],
  min: 0,
  max: 0,
  mean: 0,
  boundaryVertices: 4,
  interiorVertices: 0,
  totalAngleDefect: 6.283185307179586,
}

const DRAFT = {
  kind: 'draft',
  direction: [0, 0, 1],
  faceCount: 2,
  values: [90, 90],
  min: 90,
  max: 90,
  mean: 90,
  undercutFaces: 0,
  verticalFaces: 0,
  horizontalFaces: 2,
  degenerateFaces: 0,
  toleranceDeg: 0.5,
}

const SECTION = {
  kind: 'section',
  plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
  segmentCount: 2,
  pointCount: 3,
  totalLength: 1,
  segments: [0, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, 0.5, 1, 0, 0.5],
  closedLoopCount: 0,
  openChainCount: 1,
  coplanarTriangles: 0,
  bounds: { min: [0, 0, 0.5], max: [1, 0, 0.5] },
}

const STATISTICS = {
  kind: 'statistics',
  vertexCount: 4,
  triangleCount: 2,
  area: 1,
  volume: 0,
  absVolume: 0,
  bounds: { min: [0, 0, 0], max: [1, 1, 0] },
  areaCentroid: [0.5, 0.5, 0],
  massProperties: { mass: 0, centroid: null, inertia: null, watertight: false },
  warnings: ['非闭合网格：体积不代表实体'],
}

test('normalizeSurfaceAnalysis：四种结果保留关键字段，kind/数字不匹配返回 null', () => {
  assert.equal(normalizeSurfaceAnalysis('curvature', CURVATURE).max, 0)
  assert.equal(normalizeSurfaceAnalysis('draft', DRAFT).horizontalFaces, 2)
  const section = normalizeSurfaceAnalysis('section', SECTION)
  assert.equal(section.segmentCount, 2)
  assert.equal(section.totalLength, 1)
  const statistics = normalizeSurfaceAnalysis('statistics', STATISTICS)
  assert.equal(statistics.watertight, false)
  assert.equal(statistics.area, 1)

  assert.equal(normalizeSurfaceAnalysis('curvature', DRAFT), null)
  assert.equal(normalizeSurfaceAnalysis('curvature', { ...CURVATURE, max: Number.NaN }), null)
  assert.equal(normalizeSurfaceAnalysis('draft', { ...DRAFT, direction: [0, 0] }), null)
  assert.equal(normalizeSurfaceAnalysis('section', { ...SECTION, segments: 'x' }), null)
  assert.equal(normalizeSurfaceAnalysis('statistics', { ...STATISTICS, area: 'x' }), null)
})

test('describeSurfaceAnalysis：单位/口径与 bio-mesh 一致', () => {
  assert.match(describeSurfaceAnalysis(normalizeSurfaceAnalysis('curvature', CURVATURE)), /高斯曲率/)
  assert.match(describeSurfaceAnalysis(normalizeSurfaceAnalysis('curvature', CURVATURE)), /1\/m²/)
  const mean = normalizeSurfaceAnalysis('curvature', { ...CURVATURE, curvature: 'mean' })
  assert.match(describeSurfaceAnalysis(mean), /1\/m/)
  assert.match(describeSurfaceAnalysis(normalizeSurfaceAnalysis('draft', DRAFT)), /拉拔 \+Z/)
  assert.match(describeSurfaceAnalysis(normalizeSurfaceAnalysis('section', SECTION)), /断面：2 段/)
  const stats = describeSurfaceAnalysis(normalizeSurfaceAnalysis('statistics', STATISTICS))
  assert.match(stats, /面积/)
  assert.match(stats, /非闭合面没有体积/)
  assert.match(stats, /非闭合网格/)
})

test('surfaceAnalysisPanelRows：四行入口，分析后给数字', () => {
  const empty = surfaceAnalysisPanelRows(null)
  assert.deepEqual(empty.map((row) => row.label), ['曲率', '拔模角', '断面', '面积/体积'])
  assert.match(empty[0].value, /点击计算/)
  assert.match(empty[3].value, /点击统计/)

  const rows = surfaceAnalysisPanelRows(normalizeSurfaceAnalysis('draft', DRAFT))
  assert.match(rows[1].value, /90\.00°/)
  assert.equal(rows[1].role, 'surface-draft')
  // 未跑的类别仍是"点击"入口（结果只保留最近一次，不混着显示）。
  assert.match(rows[0].value, /点击计算/)
})

test('surfaceAnalysisOverlay：曲率/拔模给逐值，断面给线段，统计不画', () => {
  assert.equal(surfaceAnalysisOverlay(normalizeSurfaceAnalysis('statistics', STATISTICS), 'sf-1'), null)
  const curvature = surfaceAnalysisOverlay(normalizeSurfaceAnalysis('curvature', CURVATURE), 'sf-1')
  assert.equal(curvature.mode, 'curvature')
  assert.equal(curvature.values.length, 4)
  const section = surfaceAnalysisOverlay(normalizeSurfaceAnalysis('section', SECTION), 'sf-1')
  assert.equal(section.mode, 'section')
  assert.equal(section.segments.length, 12)
  assert.equal(surfaceAnalysisOverlay(normalizeSurfaceAnalysis('draft', DRAFT), ''), null)
})

test('surfaceAnalysisReason：忙/目标/记录/错误/网格未就绪/可用', () => {
  assert.match(
    surfaceAnalysisReason({ busy: true, document: DOCUMENT, selectedIds: ['sf-1'] }, RECORD),
    /正在执行/,
  )
  assert.match(
    surfaceAnalysisReason({ document: DOCUMENT, selectedIds: [] }, RECORD),
    /先选中/,
  )
  assert.match(
    surfaceAnalysisReason({ document: DOCUMENT, selectedIds: ['sf-1'] }, undefined),
    /尚未开始/,
  )
  assert.match(
    surfaceAnalysisReason(
      { document: DOCUMENT, selectedIds: ['sf-1'] },
      { ...RECORD, error: '内核 503' },
    ),
    /内核结果失败/,
  )
  assert.match(
    surfaceAnalysisReason({ document: DOCUMENT, selectedIds: ['sf-1'] }, { ...RECORD, hasMesh: false }),
    /网格未就绪/,
  )
  assert.equal(
    surfaceAnalysisReason({ document: DOCUMENT, selectedIds: ['sf-1'] }, RECORD),
    null,
  )
})

/* ─────────────────────────── 命令表 ─────────────────────────── */

test('命令表：5 条只读命令，组/order/可用性由 reason 决定', () => {
  const geoState = { document: DOCUMENT, selectedIds: ['sf-1'], busy: false }
  const commands = createGeoSurfaceAnalysisCommands({
    getGeoState: () => geoState,
    getSurfaceInfo: () => RECORD,
    actions: {
      curvature: () => ({ ok: true }),
      draft: () => ({ ok: true }),
      section: () => ({ ok: true }),
      statistics: () => ({ ok: true }),
      off: () => ({ ok: true }),
    },
  })
  assert.equal(commands.length, 5)
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      SURFACE_ANALYSIS_COMMAND_IDS.curvature,
      SURFACE_ANALYSIS_COMMAND_IDS.draft,
      SURFACE_ANALYSIS_COMMAND_IDS.section,
      SURFACE_ANALYSIS_COMMAND_IDS.statistics,
      SURFACE_ANALYSIS_COMMAND_IDS.off,
    ],
  )
  assert.ok(commands.every((command) => command.group === 'cad3d-surface-analysis'))
  assert.ok(commands.every((command) => command.tab === 'model'))
  assert.ok(commands.every((command) => command.enabled() === true))
  assert.ok(commands.every((command) => command.disabledReason() === ''))

  // 网格未就绪：命令禁用且 disabledReason 就是原因。
  const disabled = createGeoSurfaceAnalysisCommands({
    getGeoState: () => ({ ...geoState, selectedIds: [] }),
    getSurfaceInfo: () => RECORD,
    actions: {},
  })
  assert.ok(disabled.every((command) => command.enabled() === false))
  assert.match(disabled[0].disabledReason(), /先选中/)
})

test('SURFACE_ANALYSIS_KINDS 与服务端白名单同源', () => {
  assert.deepEqual([...SURFACE_ANALYSIS_KINDS], ['curvature', 'draft', 'section', 'statistics'])
})
