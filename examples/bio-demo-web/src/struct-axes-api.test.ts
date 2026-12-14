/**
 * ADR-0070 M1：**轴线 HTTP 端点纯函数 + 渲染采样**的契约测试。
 *
 * 钉住：
 *  - `POST /api/struct/axes` 批量追加：服务端按 `nextAxisId` 顺序分配 id、推进
 *    水位线，**一条 undo**；任一坏曲线 / id 撞号整批拒绝、零写入；
 *  - `PATCH` 改 name / curve / visible，一条 undo；空补丁 / 未知字段 / 未知 id 的
 *    稳定错误码；
 *  - `DELETE` 一条 undo、**不级联**构件 / 结点、水位线不回退；
 *  - `axesGeometry` 的采样口径：每条最多 256 点、按 id 升序、闭合标记、NURBS
 *    也在同一路径里采样（客户端不重复实现采样）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION_V8,
} from '@building-in-one/bio-struct-analysis'
import type {
  FrameSection,
  ProjectDocumentV8,
  StructAxis,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  AXIS_SAMPLE_POINT_LIMIT,
  axesAppendRequest,
  axesBatchRemoveRequest,
  axesBatchUpdateRequest,
  axesGeometryOf,
  axesListRequest,
  axesRemoveRequest,
  axesUpdateRequest,
  sampleAxisGeometry,
} from './struct-axes-api.ts'
import type { StructEditService } from './struct-edit.ts'

const C30: StructMaterial = {
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3e7, nu: 0.2, density: 25 },
}

const SECTION: FrameSection = {
  id: 'sec-1',
  name: '300×600',
  family: 'frame',
  kind: 'uniform',
  parts: [
    { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.6 },
  ],
}

const LINE: StructAxis['curve'] = {
  kind: 'line',
  start: [0, 0, 0],
  end: [6, 0, 0],
}

const ARC: StructAxis['curve'] = {
  kind: 'arc',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 3,
  startAngle: 0,
  endAngle: Math.PI / 2,
}

const NURBS: StructAxis['curve'] = {
  kind: 'nurbs-curve',
  degree: 2,
  controlPoints: [
    [0, 0, 0],
    [3, 3, 0],
    [6, 0, 0],
  ],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

/** 一根梁 (0,0,0)–(6,0,0)：joint 1 / 2，构件 1；没有轴线（旧文档形状）。 */
function baseDocument(overrides: Partial<ProjectDocumentV8> = {}): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: newGuid(),
    name: '轴线端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 2,
    nextJointId: 3,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    members: [{ id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' }],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
}

interface Harness {
  readonly service: StructEditService
  readonly store: StructModelStore
}

function createHarness(overrides: Partial<ProjectDocumentV8> = {}): Harness {
  const store = StructModelStore.from(baseDocument(overrides))
  return {
    store,
    service: {
      document: () => store.documentV8(),
      edit: (mutate) => {
        mutate(store)
      },
    },
  }
}

/* ─────────────────────────── GET ─────────────────────────── */

test('GET axes：旧文档（无 axes 字段）→ 空数组 + 推导水位线 1', () => {
  const { service } = createHarness()
  const listed = axesListRequest(service)
  assert.equal(listed.ok, true, JSON.stringify(listed))
  if (!listed.ok) return
  assert.deepEqual(listed.axes, [])
  assert.equal(listed.nextAxisId, 1)
  assert.deepEqual(listed.issues, [])
})

/* ───────────────────── 批量追加（一条 undo） ───────────────────── */

test('POST axes：服务端分配 id、推进水位线、一条 undo 整批回退', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  const appended = axesAppendRequest(service, {
    axes: [{ name: 'A1', curve: LINE }, { curve: ARC, visible: false }],
  })
  assert.equal(appended.ok, true, JSON.stringify(appended))
  if (!appended.ok) return
  assert.deepEqual(appended.createdIds, [1, 2], 'id 从水位线顺序分配')
  assert.equal(appended.nextAxisId, 3, '水位线推进到最后一条 + 1')
  assert.equal(appended.axes.length, 2)
  assert.equal(appended.axes[0]?.name, 'A1')
  assert.equal(appended.axes[1]?.visible, false)
  assert.equal(store.commands.size, 1, '一次批量追加 = 一条撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.axes(), [], '一条 undo 撤掉整批')
  assert.equal(store.documentV8().nextAxisId, 1, '水位线一起回退')

  assert.equal(store.redo(), true)
  assert.equal(store.axes().length, 2, 'redo 恢复整批')
  assert.equal(store.documentV8().nextAxisId, 3)
})

test('POST axes：重复 id / 坏曲线 / 坏 visible 一律 422，零写入、不占撤销步', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })

  const duplicate = axesAppendRequest(service, {
    axes: [{ id: 1, curve: LINE }, { id: 1, curve: ARC }],
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) {
    assert.equal(duplicate.status, 422)
    assert.equal(duplicate.issues[0]?.code, 'axis-id-invalid')
  }

  const mismatch = axesAppendRequest(service, {
    axes: [{ id: 5, curve: LINE }],
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) {
    assert.equal(mismatch.status, 422)
    assert.equal(mismatch.issues[0]?.code, 'axis-id-mismatch')
  }

  const badKind = axesAppendRequest(service, {
    axes: [{ curve: { kind: 'spline' } }],
  })
  assert.equal(badKind.ok, false)
  if (!badKind.ok) {
    assert.equal(badKind.status, 422)
    assert.equal(badKind.issues[0]?.code, 'axis-curve-unsupported')
  }

  const badArc = axesAppendRequest(service, {
    axes: [
      {
        curve: { kind: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 0, startAngle: 0, endAngle: 1 },
      },
    ],
  })
  assert.equal(badArc.ok, false)
  if (!badArc.ok) {
    assert.equal(badArc.status, 422)
    assert.equal(badArc.issues[0]?.code, 'axis-curve-invalid')
  }

  const badVisible = axesAppendRequest(service, {
    axes: [{ curve: LINE, visible: 'yes' }],
  })
  assert.equal(badVisible.ok, false)
  if (!badVisible.ok) {
    assert.equal(badVisible.status, 422)
    assert.equal(badVisible.issues[0]?.code, 'axis-visible-invalid')
  }

  assert.deepEqual(store.axes(), [], '所有失败都没有写入')
  assert.equal(store.commands.size, 0, '失败不占撤销步')
})

test('POST axes：空数组 / 非对象 / 没有 axes 字段 → 400', () => {
  const { service } = createHarness()
  for (const payload of [{}, { axes: [] }, { axes: 'x' }, null]) {
    const result = axesAppendRequest(service, payload)
    assert.equal(result.ok, false, JSON.stringify(payload))
    if (!result.ok) {
      assert.equal(result.status, undefined, '请求体形状问题走 400，不是 422')
      assert.equal(result.issues[0]?.code, 'axes-invalid')
    }
  }
})

/* ─────────────────────────── PATCH ─────────────────────────── */

test('PATCH axes：改 name / curve / visible，一条 undo；空补丁 / 未知字段 / 未知 id 拒绝', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, { axes: [{ name: 'A1', curve: LINE }] })

  const patched = axesUpdateRequest(service, 1, {
    name: 'A1-改',
    curve: NURBS,
    visible: false,
  })
  assert.equal(patched.ok, true, JSON.stringify(patched))
  if (!patched.ok) return
  assert.equal(patched.axis.name, 'A1-改')
  assert.equal(patched.axis.visible, false)
  assert.equal(patched.axis.curve.kind, 'nurbs-curve')
  assert.equal(store.commands.size, 2, '追加 1 + 修改 1')
  assert.equal(store.undo(), true)
  assert.equal(store.getAxis(1)?.name, 'A1', 'undo 回到修改前')
  assert.equal(store.getAxis(1)?.visible, undefined)

  const empty = axesUpdateRequest(service, 1, {})
  assert.equal(empty.ok, false)
  if (!empty.ok) {
    assert.equal(empty.status, 422)
    assert.equal(empty.issues[0]?.code, 'axis-patch-empty')
  }

  const unknownField = axesUpdateRequest(service, 1, { visible: true, colour: 'red' })
  assert.equal(unknownField.ok, false)
  if (!unknownField.ok) {
    assert.equal(unknownField.status, 422)
    assert.equal(unknownField.issues[0]?.code, 'axis-patch-unknown-field')
  }

  const missing = axesUpdateRequest(service, 99, { visible: true })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 404)
    assert.equal(missing.issues[0]?.code, 'axis-not-found')
  }

  const badCurve = axesUpdateRequest(service, 1, {
    curve: { kind: 'arc', center: [0, 0, 0], normal: [0, 0, 0], radius: 3, startAngle: 0, endAngle: 1 },
  })
  assert.equal(badCurve.ok, false)
  if (!badCurve.ok) assert.equal(badCurve.status, 422)
})

/* ─────────────────────────── DELETE ─────────────────────────── */

test('DELETE axes：一条 undo、不级联构件/结点、水位线不回退', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, { axes: [{ name: 'A1', curve: LINE }] })
  const jointsBefore = JSON.stringify(store.documentV8().joints)
  const membersBefore = JSON.stringify(store.documentV8().members)

  const removed = axesRemoveRequest(service, 1)
  assert.equal(removed.ok, true, JSON.stringify(removed))
  if (!removed.ok) return
  assert.equal(removed.removedId, 1)
  assert.deepEqual(removed.axes, [])
  assert.equal(removed.nextAxisId, 2, '删除不回退水位线')
  assert.equal(JSON.stringify(store.documentV8().joints), jointsBefore, '结点不动')
  assert.equal(JSON.stringify(store.documentV8().members), membersBefore, '构件不动')
  assert.equal(store.commands.size, 2)

  assert.equal(store.undo(), true)
  assert.equal(store.getAxis(1)?.name, 'A1')
  assert.equal(store.documentV8().nextAxisId, 2)

  const missing = axesRemoveRequest(service, 99)
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 404)
    assert.equal(missing.issues[0]?.code, 'axis-not-found')
  }
})

/* ───────────────────── axesGeometry 采样口径 ───────────────────── */

test('axesGeometry：按 id 升序、每条 ≤256 点、NURBS 也采样、重复调用稳定', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, { axes: [{ curve: LINE }, { curve: ARC }, { curve: NURBS }] })

  const first = axesGeometryOf(store.documentV8())
  assert.deepEqual(
    first.map((geometry) => geometry.id),
    [1, 2, 3],
    '按 id 升序，不依赖文档插入顺序',
  )
  assert.equal(first[0]?.points.length, 2, '直线只需两端点')
  assert.equal(first[1]?.points.length, AXIS_SAMPLE_POINT_LIMIT, '圆弧采样到上限')
  assert.equal(first[2]?.points.length, AXIS_SAMPLE_POINT_LIMIT, 'NURBS 走同一采样路径')
  for (const geometry of first) {
    assert.ok(geometry.points.length <= AXIS_SAMPLE_POINT_LIMIT)
    assert.equal(geometry.visible, true)
    assert.equal(geometry.closed, false)
    for (const point of geometry.points) {
      assert.equal(point.length, 3)
      assert.ok(point.every(Number.isFinite), '采样点全是有限数')
    }
  }
  // NURBS 端点 = 控制多边形首尾（二次 NURBS 的端点插值）。
  assert.deepEqual(first[2]?.points[0], [0, 0, 0])
  assert.deepEqual(first[2]?.points.at(-1), [6, 0, 0])

  const second = axesGeometryOf(store.documentV8())
  assert.deepEqual(second, first, '同一份文档重复采样逐字段稳定')

  // 文档顺序打乱后仍按 id 排序（快照 / 诊断 / 截图稳定）。
  const reversed = { ...store.documentV8(), axes: [...store.axes()].reverse() }
  assert.deepEqual(
    axesGeometryOf(reversed).map((geometry) => geometry.id),
    [1, 2, 3],
  )
})

test('axesGeometry：闭合折线首尾去重 + closed=true；visible=false 原样带出', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  const closedPolyline: StructAxis['curve'] = {
    kind: 'polyline',
    closed: true,
    vertices: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [0, 4, 0],
    ],
  }
  axesAppendRequest(service, {
    axes: [
      { curve: closedPolyline },
      { curve: LINE, visible: false },
    ],
  })
  const geometry = axesGeometryOf(store.documentV8())
  const closed = geometry.find((entry) => entry.id === 1)
  assert.equal(closed?.closed, true)
  assert.equal(closed?.points.length, 4, '闭合折线不重复首点（末点是最后一段的终点）')
  assert.deepEqual(closed?.points[0], [0, 0, 0])
  assert.deepEqual(closed?.points.at(-1), [0, 4, 0])
  assert.equal(geometry.find((entry) => entry.id === 2)?.visible, false)

  // 圆弧全圆（sweep = 2π）也走同一条闭合去重。
  const fullCircle: StructAxis['curve'] = {
    kind: 'arc',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    radius: 2,
    startAngle: 0,
    endAngle: Math.PI * 2,
  }
  const circle = sampleAxisGeometry({ id: 9, curve: fullCircle })
  assert.equal(circle?.closed, true)
  assert.equal(circle?.points.length, AXIS_SAMPLE_POINT_LIMIT - 1, '首尾重合时去掉重复末点')
})

/* ─────────────────── 批量删除（一条 undo，全有或全无） ─────────────────── */

test('DELETE axes：批量删 2 条 = 一条 undo；一次撤销全部恢复', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, {
    axes: [
      { name: 'A1', curve: LINE },
      { name: 'A2', curve: ARC },
      { name: 'A3', curve: NURBS },
    ],
  })
  assert.equal(store.commands.size, 1, '追加一条撤销步')

  const removed = axesBatchRemoveRequest(service, { ids: [1, 3] })
  assert.equal(removed.ok, true, JSON.stringify(removed))
  if (!removed.ok) return
  assert.deepEqual(removed.removedIds, [1, 3])
  assert.equal(removed.remaining, 1)
  assert.equal(removed.nextAxisId, 4, '删除不回退水位线')
  assert.deepEqual(store.axes().map((axis) => axis.id), [2])
  assert.equal(store.commands.size, 2, '批量删除 = 一条撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(
    store.axes().map((axis) => axis.id),
    [1, 2, 3],
    '一次 undo 恢复整批',
  )
  assert.equal(store.documentV8().nextAxisId, 4, '水位线随同一条命令恢复')
  assert.equal(store.commands.size, 1)
})

test('DELETE axes：任一 id 缺失 → 404 axis-not-found，且一条都没删', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, { axes: [{ curve: LINE }, { curve: ARC }] })
  const before = JSON.stringify(store.axes())

  const missing = axesBatchRemoveRequest(service, { ids: [1, 99] })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 404)
    assert.equal(missing.issues[0]?.code, 'axis-not-found')
  }
  assert.equal(JSON.stringify(store.axes()), before, '零写入')
  assert.equal(store.commands.size, 1, '失败不占撤销步')
})

test('DELETE axes：空 / 非正整数 / 重复 id → 400', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, { axes: [{ curve: LINE }, { curve: ARC }] })
  for (const ids of [[], [1, 0], [1, 1.5], [1, 1]]) {
    const result = axesBatchRemoveRequest(service, { ids })
    assert.equal(result.ok, false, JSON.stringify(ids))
    if (!result.ok) {
      assert.equal(result.status, undefined, '形状问题走 400')
      assert.ok(['axes-invalid', 'axis-id-invalid'].includes(result.issues[0]?.code ?? ''))
    }
  }
  assert.equal(store.axes().length, 2)
  assert.equal(store.commands.size, 1)
})

/* ─────────────────── 批量修改（一条 undo，全有或全无） ─────────────────── */

test('PATCH axes：批量改 2 条曲线 = 一条 undo；一次撤销全部恢复', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, { axes: [{ curve: LINE }, { curve: ARC }] })

  const rotated: StructAxis['curve'] = {
    kind: 'line',
    start: [0, 0, 0],
    end: [0, 6, 0],
  }
  const patched = axesBatchUpdateRequest(service, {
    updates: [
      { id: 1, patch: { curve: rotated, name: 'A1-改' } },
      { id: 2, patch: { curve: NURBS, visible: false } },
    ],
  })
  assert.equal(patched.ok, true, JSON.stringify(patched))
  if (!patched.ok) return
  assert.deepEqual(patched.axes.map((axis) => axis.id), [1, 2], '按请求顺序返回')
  assert.equal(patched.axes[0]?.name, 'A1-改')
  assert.equal(patched.axes[0]?.curve.kind, 'line')
  assert.equal(patched.axes[1]?.curve.kind, 'nurbs-curve')
  assert.equal(patched.axes[1]?.visible, false)
  assert.equal(store.commands.size, 2, '批量修改 = 一条撤销步')

  assert.equal(store.undo(), true)
  assert.equal(store.getAxis(1)?.curve.kind, 'line')
  assert.deepEqual(store.getAxis(1)?.curve, LINE, '曲线逐字段回退')
  assert.equal(store.getAxis(1)?.name, undefined)
  assert.equal(store.getAxis(2)?.curve.kind, 'arc')
  assert.equal(store.getAxis(2)?.visible, undefined)
})

test('PATCH axes：坏曲线 → 422 且零写入、不占撤销步', () => {
  const { service, store } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, { axes: [{ curve: LINE }, { curve: ARC }] })
  const before = JSON.stringify(store.axes())

  const bad = axesBatchUpdateRequest(service, {
    updates: [
      { id: 1, patch: { curve: { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] } } },
      {
        id: 2,
        patch: {
          curve: { kind: 'arc', center: [0, 0, 0], normal: [0, 0, 0], radius: 3, startAngle: 0, endAngle: 1 },
        },
      },
    ],
  })
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.equal(bad.status, 422)
    assert.equal(bad.issues[0]?.code, 'axis-curve-invalid')
  }
  assert.equal(JSON.stringify(store.axes()), before, '零写入（第一条合法也不写）')
  assert.equal(store.commands.size, 1, '失败不占撤销步')
})

test('PATCH axes：空 updates / 重复 id / 空 patch → 400；未知字段 → 422；缺 id → 404', () => {
  const { service } = createHarness({ axes: [], nextAxisId: 1 })
  axesAppendRequest(service, { axes: [{ curve: LINE }, { curve: ARC }] })

  for (const payload of [{}, { updates: [] }, { updates: 'x' }]) {
    const result = axesBatchUpdateRequest(service, payload)
    assert.equal(result.ok, false, JSON.stringify(payload))
    if (!result.ok) {
      assert.equal(result.status, undefined)
      assert.equal(result.issues[0]?.code, 'axes-updates-invalid')
    }
  }

  const duplicate = axesBatchUpdateRequest(service, {
    updates: [
      { id: 1, patch: { visible: true } },
      { id: 1, patch: { visible: false } },
    ],
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) {
    assert.equal(duplicate.status, undefined)
    assert.equal(duplicate.issues[0]?.code, 'axis-id-invalid')
  }

  const emptyPatch = axesBatchUpdateRequest(service, {
    updates: [{ id: 1, patch: {} }],
  })
  assert.equal(emptyPatch.ok, false)
  if (!emptyPatch.ok) {
    assert.equal(emptyPatch.status, undefined)
    assert.equal(emptyPatch.issues[0]?.code, 'axis-patch-empty')
  }

  const unknownField = axesBatchUpdateRequest(service, {
    updates: [{ id: 1, patch: { colour: 'red' } }],
  })
  assert.equal(unknownField.ok, false)
  if (!unknownField.ok) {
    assert.equal(unknownField.status, 422)
    assert.equal(unknownField.issues[0]?.code, 'axis-patch-unknown-field')
  }

  const missing = axesBatchUpdateRequest(service, {
    updates: [{ id: 99, patch: { visible: true } }],
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 404)
    assert.equal(missing.issues[0]?.code, 'axis-not-found')
  }
})
