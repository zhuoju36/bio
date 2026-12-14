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
  buildImportOptions,
  formatSkippedDetail,
  parseUnitScaleInput,
  serverMessageOf,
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
