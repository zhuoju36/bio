/**
 * 「导入轴网」对话框的**纯函数**测试（不建 DOM，形态见 generate-dialog 的拆分）。
 *
 * 真正打开窗口、上传文件、刷新状态的路径由真机验收覆盖
 * （`docs/ui-mockups/real/axes-import-acceptance.mjs`）。这里只钉住预览算术
 * 与服务端选项的构造，避免"UI 说 4 条、服务端写 3 条"这类漂移。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  axesImportSourceOf,
  buildImportOptions,
  formatSkippedDetail,
  parseUnitScaleInput,
  requestAxesImportApply,
  requestAxesImportScan,
  serverMessageOf,
  sourceErrorHint,
  summarizeSelection,
} from './axes-import-dialog.js'

const SCAN = {
  ok: true,
  file: { name: 'plan.dxf', format: 'dxf', insunits: 4, unitScaleSuggestion: 0.001, entityCount: 7 },
  layers: [
    {
      name: '0',
      counts: { line: 0, circle: 0, arc: 0, polyline: 0, polyline3d: 0, ellipse: 0, spline: 0, other: 0 },
      total: 0,
    },
    {
      name: 'AXIS',
      counts: { line: 2, circle: 1, arc: 1, polyline: 1, polyline3d: 0, ellipse: 0, spline: 0, other: 1 },
      total: 6,
    },
    {
      name: 'TEXT',
      counts: { line: 0, circle: 0, arc: 0, polyline: 0, polyline3d: 0, ellipse: 0, spline: 0, other: 1 },
      total: 1,
    },
  ],
  kinds: { line: 2, circle: 1, arc: 1, polyline: 1, point: 1, text: 1 },
  warnings: [],
}

const ALL_KINDS = ['line', 'circle', 'arc', 'polyline', 'polyline3d', 'ellipse', 'spline']

test('parseUnitScaleInput：空串 / 非数 / 非正 → null；正有限数 → 数值', () => {
  assert.equal(parseUnitScaleInput(''), null)
  assert.equal(parseUnitScaleInput('  '), null)
  assert.equal(parseUnitScaleInput('abc'), null)
  assert.equal(parseUnitScaleInput('0'), null)
  assert.equal(parseUnitScaleInput('-1'), null)
  assert.equal(parseUnitScaleInput('0.001'), 0.001)
  assert.equal(parseUnitScaleInput(' 1000 '), 1000)
})

test('buildImportOptions：只发 layers/kinds/unitScale（origin/rotation 走服务端默认）', () => {
  const built = buildImportOptions({
    layers: new Set(['AXIS']),
    kinds: new Set(['line', 'arc']),
    unitScaleText: '0.001',
  })
  assert.equal(built.ok, true)
  assert.deepEqual(built.options, {
    layers: ['AXIS'],
    kinds: ['line', 'arc'],
    unitScale: 0.001,
  })
})

test('buildImportOptions：坏 unitScale 不构造请求（就地报错）', () => {
  const built = buildImportOptions({
    layers: ['AXIS'],
    kinds: ['line'],
    unitScaleText: '0',
  })
  assert.equal(built.ok, false)
  assert.match(built.message, /unitScale/u)
})

test('summarizeSelection：默认全选 → created=5 / skipped=2（point+text）', () => {
  const summary = summarizeSelection(
    SCAN,
    SCAN.layers.map((layer) => layer.name),
    ALL_KINDS,
  )
  assert.equal(summary.created, 5)
  assert.equal(summary.skipped, 2)
  assert.deepEqual(summary.importedByKind, {
    line: 2,
    circle: 1,
    arc: 1,
    polyline: 1,
    polyline3d: 0,
    ellipse: 0,
    spline: 0,
  })
  assert.deepEqual(summary.skippedByKind, { point: 1, text: 1 })
})

test('summarizeSelection：只选 AXIS + line/arc → created=3 / skipped=4', () => {
  const summary = summarizeSelection(SCAN, ['AXIS'], ['line', 'arc'])
  assert.equal(summary.created, 3)
  assert.equal(summary.skipped, 4)
  assert.deepEqual(summary.skippedByKind, {
    circle: 1,
    polyline: 1,
    point: 1,
    text: 1,
  })
})

test('summarizeSelection：全不选 → created=0 / 全部跳过', () => {
  const summary = summarizeSelection(SCAN, [], [])
  assert.equal(summary.created, 0)
  assert.equal(summary.skipped, 7)
})

test('formatSkippedDetail：按「七类几何 → other → 契约外 kind」稳定排序', () => {
  const detail = formatSkippedDetail({ text: 1, point: 2, polyline: 1, other: 3 })
  assert.equal(detail, '多段线 1、其它 3、点 2、文字 1')
})

/* ─────────────── 统一文件 IO（M0）：来源转换与双模请求 ─────────────── */

test('axesImportSourceOf：upload → 原始字节；path → {source} 载荷', () => {
  const bytes = new TextEncoder().encode('DXF')
  assert.deepEqual(axesImportSourceOf({ kind: 'upload', name: 'plan.dxf', bytes }), {
    mode: 'upload',
    name: 'plan.dxf',
    bytes,
  })
  assert.deepEqual(
    axesImportSourceOf({ kind: 'path', path: '/allowed/plan.dxf' }),
    {
      mode: 'path',
      name: 'plan.dxf',
      source: { kind: 'path', path: '/allowed/plan.dxf', name: 'plan.dxf' },
    },
  )
  assert.deepEqual(
    axesImportSourceOf({ kind: 'path', path: 'C:\\allowed\\plan.dwg', name: '保持.dwg' }),
    {
      mode: 'path',
      name: '保持.dwg',
      source: { kind: 'path', path: 'C:\\allowed\\plan.dwg', name: '保持.dwg' },
    },
  )
  assert.equal(axesImportSourceOf(null), null)
  assert.equal(axesImportSourceOf({ kind: 'path', path: '  ' }), null)
  assert.equal(axesImportSourceOf({ kind: 'upload', name: 'x' }), null)
})

test('sourceErrorHint：稳定错误码给出下一步提示，未知码不添油加醋', () => {
  for (const [code, pattern] of [
    ['local-files-unavailable', /上传文件/u],
    ['file-path-outside-roots', /允许根/u],
    ['file-not-found', /路径是否存在/u],
    ['file-not-regular', /普通文件/u],
    ['file-too-large', /上限/u],
    ['file-source-invalid', /重新选择/u],
  ]) {
    assert.match(sourceErrorHint(code), pattern, code)
  }
  assert.equal(sourceErrorHint('import-parse-failed'), '')
  assert.equal(sourceErrorHint(undefined), '')
})

function mockResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body)
    },
  }
}

/** 记录一次 fetch：path / headers / 解析后的 body。 */
function recordingFetch(handler) {
  const calls = []
  const fetchImpl = async (path, init = {}) => {
    const body = typeof init.body === 'string' ? init.body : init.body
    calls.push({ path, headers: init.headers ?? {}, body, raw: init.body })
    return handler({ path, init })
  }
  return { fetchImpl, calls }
}

test('requestAxesImportScan：上传仍是原始字节 + query name（旧契约不变）', async () => {
  const bytes = new Uint8Array([1, 2, 3])
  const { fetchImpl, calls } = recordingFetch(() => mockResponse(200, { ok: true, layers: [] }))
  const result = await requestAxesImportScan({ name: 'plan.dxf', bytes, fetchImpl })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/api/struct/axes/import/scan?name=plan.dxf')
  assert.equal(calls[0].headers['content-type'], 'application/octet-stream')
  assert.equal(calls[0].raw, bytes)
})

test('requestAxesImportScan：路径来源发 JSON {source}（不带字节）', async () => {
  const { fetchImpl, calls } = recordingFetch(() => mockResponse(200, { ok: true }))
  const source = { kind: 'path', path: '/allowed/plan.dxf' }
  const result = await requestAxesImportScan({ source, fetchImpl })
  assert.equal(result.ok, true)
  assert.equal(calls[0].path, '/api/struct/axes/import/scan')
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].body), { source })
})

test('requestAxesImportApply：上传带头选项；路径把选项放进 JSON 体', async () => {
  const bytes = new Uint8Array([1])
  const options = { layers: ['AXIS'], kinds: ['line'], unitScale: 0.001 }
  const upload = recordingFetch(() => mockResponse(200, { ok: true, created: 1 }))
  await requestAxesImportApply({ name: 'plan.dxf', bytes, options, fetchImpl: upload.fetchImpl })
  assert.equal(upload.calls[0].path, '/api/struct/axes/import?name=plan.dxf')
  assert.equal(
    upload.calls[0].headers['x-struct-axes-import-options'],
    JSON.stringify(options),
  )

  const source = { kind: 'path', path: '/allowed/plan.dxf' }
  const pathMode = recordingFetch(() => mockResponse(200, { ok: true, created: 1 }))
  await requestAxesImportApply({ source, options, fetchImpl: pathMode.fetchImpl })
  assert.equal(pathMode.calls[0].path, '/api/struct/axes/import')
  assert.equal(pathMode.calls[0].headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(pathMode.calls[0].body), { source, options })
})

test('requestAxesImportScan：路径被拒时错误消息带稳定码提示', async () => {
  const { fetchImpl } = recordingFetch(() =>
    mockResponse(403, {
      ok: false,
      error: { code: 'file-path-outside-roots', message: '路径越界', field: 'source' },
    }),
  )
  const result = await requestAxesImportScan({
    source: { kind: 'path', path: '/etc/passwd' },
    fetchImpl,
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /路径越界/u)
  assert.match(result.message, /允许根/u)
})
