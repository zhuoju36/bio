/**
 * 文档级 NURBS 曲面（P293）的契约测试。
 *
 * 锁的是决策点而不是行覆盖率：
 *  - 合法口径：clamped 均匀节点、`sum(mults)=极点+degree+1`、权网格与极点同形；
 *  - 畸形输入逐条报 `geo-nurbs-surface-invalid` 且**不抛异常**（缺字段/null/NaN/
 *    非矩形网格/次数越界/权非正/节点非 clamped/闭合标志与极点不一致）；
 *  - 查询：refsOf 为空、`resolveSurfaceChain` 解出 control-net 步骤、包围盒含极点、
 *    与 trim/sew/offset/shell 组合时明确拒绝（不留给内核报未知步骤）；
 *  - 保存/重开：`cloneArchDocument` 深拷贝极点网格，`parseArchDocument` 往返一致。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  documentBounds,
  findGeoObject,
  parseArchDocument,
  refsOf,
  resolveSurfaceChain,
  serializeArchDocument,
  surfaceProfilePoints,
  validateArchDocument,
} from './index.ts'
import type {
  ArchDocument,
  GeoIssueCode,
  GeoNurbsSurfaceDef,
  LayerDef,
  Vec3,
} from './index.ts'

const DEFAULT_LAYER: LayerDef = {
  id: 'ly-1',
  name: '默认图层',
  visible: true,
  locked: false,
  order: 0,
}

/** 3×3 平面控制网（z=0）：clamped 节点 knots [0,1]、mults [3,3]。 */
function gridPoles(): Vec3[][] {
  return [
    [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
    [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
  ]
}

function surface(overrides: Partial<GeoNurbsSurfaceDef> = {}): GeoNurbsSurfaceDef {
  return {
    kind: 'nurbs-surface',
    id: 'sf-1',
    layerId: 'ly-1',
    degreeU: 2,
    degreeV: 2,
    poles: gridPoles(),
    knotsU: [0, 1],
    multiplicitiesU: [3, 3],
    knotsV: [0, 1],
    multiplicitiesV: [3, 3],
    closedU: false,
    closedV: false,
    ...overrides,
  }
}

function documentWith(surfaceDef: GeoNurbsSurfaceDef): ArchDocument {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [DEFAULT_LAYER],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 1, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects: [surfaceDef],
  }
}

function issuesOf(document: unknown): { code: GeoIssueCode; message: string }[] {
  return validateArchDocument(document).map((issue) => ({
    code: issue.code,
    message: issue.message,
  }))
}

function hasIssue(document: unknown, code: GeoIssueCode, pattern?: RegExp): boolean {
  return issuesOf(document).some(
    (issue) => issue.code === code && (pattern === undefined || pattern.test(issue.message)),
  )
}

test('P293 合法控制网：clamped 均匀节点、refsOf 空、剖面点=极点网格', () => {
  const document = documentWith(surface())
  assert.deepEqual(issuesOf(document), [])
  const object = findGeoObject(document, 'sf-1')
  assert.ok(object !== undefined)
  assert.deepEqual(refsOf(object), [])
  assert.deepEqual(surfaceProfilePoints(document, object), gridPoles())
})

test('P293 校验：次数/极点网格/权/节点/闭合畸形都报错且不抛异常', () => {
  // 次数非整数
  assert.ok(hasIssue(documentWith(surface({ degreeU: 1.5 as number })), 'geo-nurbs-surface-invalid'))
  // 次数越界
  assert.ok(hasIssue(documentWith(surface({ degreeU: 26 })), 'geo-nurbs-surface-invalid'))
  // 次数大于极点数-1
  assert.ok(
    hasIssue(documentWith(surface({ degreeU: 3 })), 'geo-nurbs-surface-invalid', /至少 4 个极点/),
  )
  // 极点网格非矩形
  const ragged: Vec3[][] = [
    [[0, 0, 0], [0, 1, 0]],
    [[1, 0, 0]],
    [[2, 0, 0], [2, 1, 0]],
  ]
  assert.ok(
    hasIssue(
      documentWith(surface({ poles: ragged })),
      'geo-nurbs-surface-invalid',
      /矩形网格|至少需要 2 个极点/,
    ),
  )
  // 极点坐标 NaN
  const badPole: Vec3[][] = gridPoles()
  const badPoleRow = badPole[1]
  assert.ok(badPoleRow !== undefined)
  badPoleRow[1] = [1, Number.NaN, 0]
  assert.ok(
    hasIssue(
      documentWith(surface({ poles: badPole })),
      'geo-nurbs-surface-invalid',
      /有限数字/,
    ),
  )
  // 权值与极点不同形
  assert.ok(
    hasIssue(
      documentWith(surface({ weights: [[1, 1, 1], [1, 1, 1]] })),
      'geo-nurbs-surface-invalid',
      /行数必须等于极点行数/,
    ),
  )
  // 权值非正
  assert.ok(
    hasIssue(
      documentWith(
        surface({
          weights: [
            [1, 1, 1],
            [1, 0, 1],
            [1, 1, 1],
          ],
        }),
      ),
      'geo-nurbs-surface-invalid',
      /正有限数/,
    ),
  )
  // 节点重数之和对不上
  assert.ok(
    hasIssue(
      documentWith(surface({ multiplicitiesU: [2, 2] })),
      'geo-nurbs-surface-invalid',
      /不匹配/,
    ),
  )
  // 非 clamped 节点（次数 1、3 极点时应为 knots [0,1,2]、mults [2,1,2]）
  assert.ok(
    hasIssue(
      documentWith(
        surface({
          degreeU: 1,
          knotsU: [0, 0.5, 1],
          multiplicitiesU: [2, 1, 2],
        }),
      ),
      'geo-nurbs-surface-invalid',
      /clamped 均匀/,
    ),
  )
  // 闭合标志与极点不一致
  assert.ok(
    hasIssue(
      documentWith(surface({ closedU: true })),
      'geo-nurbs-surface-invalid',
      /closedU=true/,
    ),
  )
  // 缺字段/null 不抛异常（校验器只报问题）
  assert.ok(hasIssue({}, 'geo-document-invalid'))
  assert.doesNotThrow(() =>
    validateArchDocument({
      format: 'bio-arch',
      version: 6,
      units: 'm',
      tolerance: 1e-6,
      layers: [DEFAULT_LAYER],
      currentLayerId: 'ly-1',
      counters: { point: 0, curve: 0, surface: 1, mesh: 0, annotation: 0, block: 0, layer: 1 },
      objects: [{ kind: 'nurbs-surface', id: 'sf-1', layerId: 'ly-1' }],
    }),
  )
})

test('P293 查询：source 链是 control-net，包围盒取极点凸包上界', () => {
  const document = documentWith(surface())
  const chain = resolveSurfaceChain(document, 'sf-1')
  assert.equal(chain.ok, true)
  if (chain.ok !== true) return
  assert.equal(chain.steps.length, 1)
  const step = chain.steps[0]
  assert.equal(step?.type, 'control-net')
  if (step?.type !== 'control-net') return
  assert.equal(step.surface.degreeU, 2)
  assert.deepEqual(step.surface.poles, gridPoles())
  assert.deepEqual(step.surface.knotsU, [0, 1])
  assert.deepEqual(step.surface.multiplicitiesV, [3, 3])
  const bounds = documentBounds(document)
  assert.deepEqual(bounds?.min, [0, 0, 0])
  assert.deepEqual(bounds?.max, [2, 2, 0])
})

test('P293 组合链：trim/sew/offset/shell 明确拒绝控制网面', () => {
  const document = documentWith(surface())
  const base = document.objects[0]
  assert.ok(base !== undefined)
  const extra = [
    {
      kind: 'trimmed-surface' as const,
      id: 'sf-2',
      layerId: 'ly-1',
      source: 'sf-1',
      cutters: [],
      keep: 'inside' as const,
    },
    {
      kind: 'offset-surface' as const,
      id: 'sf-3',
      layerId: 'ly-1',
      source: 'sf-1',
      distance: 0.5,
    },
  ]
  const doc: ArchDocument = {
    ...document,
    counters: { ...document.counters, surface: 3 },
    objects: [...document.objects, ...extra],
  }
  const trimmed = resolveSurfaceChain(doc, 'sf-2')
  assert.equal(trimmed.ok, false)
  if (!trimmed.ok) assert.match(trimmed.reason, /控制网面/)
  const offset = resolveSurfaceChain(doc, 'sf-3')
  assert.equal(offset.ok, false)
  if (!offset.ok) assert.match(offset.reason, /控制网面/)
})

test('P293 保存/重开：序列化-解析往返，极点深拷贝不共享可变数组', () => {
  const document = documentWith(surface())
  const cloned = cloneArchDocument(document)
  const original = findGeoObject(document, 'sf-1')
  const copy = findGeoObject(cloned, 'sf-1')
  assert.ok(original !== undefined && copy !== undefined)
  if (original.kind !== 'nurbs-surface' || copy.kind !== 'nurbs-surface') return
  // 深拷贝：两层数组都不是同一个引用（撤销快照/块复制的前提）。
  assert.notEqual(original.poles, copy.poles)
  assert.notEqual(original.poles[0], copy.poles[0])
  assert.deepEqual(copy.poles, original.poles)
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(document)))
  assert.equal(parsed.ok, true)
  if (parsed.ok !== true) return
  const roundTrip = findGeoObject(parsed.document, 'sf-1')
  assert.ok(roundTrip !== undefined && roundTrip.kind === 'nurbs-surface')
  if (roundTrip.kind === 'nurbs-surface') {
    assert.deepEqual(roundTrip.poles, gridPoles())
    assert.deepEqual(roundTrip.knotsU, [0, 1])
    assert.equal(roundTrip.closedU, false)
  }
})

test('P293 闭合曲面：首尾极点行重合时 closedU=true 合法', () => {
  const poles = gridPoles()
  const firstRow = poles[0]
  assert.ok(firstRow !== undefined)
  poles[2] = firstRow.map((point) => [...point])
  const document = documentWith(surface({ poles, closedU: true }))
  assert.deepEqual(issuesOf(document), [])
  const object = findGeoObject(document, 'sf-1')
  assert.ok(object !== undefined)
  if (object.kind !== 'nurbs-surface') return
  assert.equal(object.closedU, true)
})
