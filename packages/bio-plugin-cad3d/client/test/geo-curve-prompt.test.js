/**
 * P298：曲线编辑提示会话与纯几何的单测。
 *
 * 覆盖决策点，而不是覆盖行：步骤顺序/默认值、非法输入原地报错、Esc 零写入、
 * 预览计划形状、修剪保留未点选段、延伸精确交点/拒绝样条、相交去重与 Split。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  analyticDivision,
  analyticIntersections,
  analyticSegmentsOf,
  extendPlan,
  nearestCurveEnd,
  nearestOnAnalyticCurve,
  piecesForIntervals,
  splitCurvePayloads,
  trimIntervals,
} from '../geo-curve-edit.js'
import {
  CURVE_PROMPT_KINDS,
  createGeoCurvePromptSession,
  keepPiecesForIntervals,
  parseCurvePoint,
  parseDivideDistance,
  parseDivideSegments,
  parseSplitMode,
} from '../geo-curve-prompt.js'

const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

function docOf(objects) {
  return { tolerance: 1e-6, units: 'm', objects }
}

function line(id, start, end) {
  return { id, kind: 'line', start, end }
}

function polyline(id, points, closed = false) {
  return { id, kind: 'polyline', points, closed }
}

function circle(id) {
  return { id, kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 }
}

function spline(id) {
  return { id, kind: 'spline', fitPoints: [[0, 0, 0], [1, 1, 0]], closed: false }
}

/** 提示会话的测试装配：选择 = 给定 id；写入只记录计划，不碰真文档。 */
function harness(objects, selectedIds) {
  const state = {
    loaded: true,
    busy: false,
    document: docOf(objects),
    selectedIds: [...selectedIds],
    selectedId: selectedIds[0] ?? null,
  }
  const calls = { previews: [], applied: [], notified: [], records: [] }
  const session = createGeoCurvePromptSession({
    getGeoState: () => state,
    resolveTarget: (kind, snapshot) => {
      const ids = Array.isArray(snapshot?.selectedIds) ? snapshot.selectedIds : []
      if (kind === 'divide' || kind === 'divideDistance') {
        return ids.length === 1
          ? { ok: true, objectIds: ids }
          : { ok: false, message: `等分需要恰好选择 1 条曲线（当前 ${ids.length} 条）。` }
      }
      if (kind === 'intersect') {
        return ids.length >= 2
          ? { ok: true, objectIds: ids }
          : { ok: false, message: `相交至少需要 2 条曲线（当前 ${ids.length} 条）。` }
      }
      return ids.length >= 1
        ? { ok: true, objectIds: ids }
        : { ok: false, message: '先选择曲线。' }
    },
    getCurve: (id) => state.document.objects.find((object) => object.id === id),
    divide: async (objectId, request) => {
      const object = state.document.objects.find((entry) => entry.id === objectId)
      if (object === undefined) return { ok: false, message: '曲线不存在。' }
      if (object.kind === 'line' || object.kind === 'polyline') {
        return analyticDivision(state.document, object, request)
      }
      // 内核曲线的替身：半径 2 的圆按弧长等分。
      const length = Math.PI * 2 * object.radius
      const points = []
      if (request.segments !== undefined) {
        for (let index = 0; index < request.segments; index += 1) {
          const angle = (Math.PI * 2 * index) / request.segments
          points.push({
            point: [
              Math.cos(angle) * object.radius,
              Math.sin(angle) * object.radius,
              0,
            ],
            parameter: index / request.segments,
          })
        }
      }
      return {
        ok: true,
        division: {
          points,
          segments: request.segments ?? 1,
          length,
          remainder: 0,
          closed: true,
        },
      }
    },
    projectPoint: async (objectId, point) => {
      const object = state.document.objects.find((entry) => entry.id === objectId)
      if (object === undefined) return { ok: false, message: '曲线不存在。' }
      const nearest = nearestOnAnalyticCurve(state.document, object, point)
      if (nearest.ok !== true) return nearest
      return {
        ok: true,
        point: nearest.point,
        parameter: nearest.parameter,
        distance: nearest.distance,
      }
    },
    intersect: async (aId, bId) => {
      const a = state.document.objects.find((entry) => entry.id === aId)
      const b = state.document.objects.find((entry) => entry.id === bId)
      if (a === undefined || b === undefined) return { ok: false, message: '曲线不存在。' }
      return analyticIntersections(state.document, a, b)
    },
    applyPlan: async (plan) => {
      calls.applied.push(plan)
      return { ok: true, ids: [] }
    },
    setPreview: (preview) => {
      calls.previews.push(preview)
      return preview
    },
    setPrompt: () => {},
    clearPrompt: () => {},
    notify: (message, kind) => calls.notified.push({ message, kind }),
    record: (kind, text) => {
      calls.records.push({ kind, text })
      return true
    },
    refreshRibbon: () => {},
    subscribeGeo: () => () => {},
    reselect: () => ({ ok: true }),
  })
  return { state, calls, session }
}

async function settle(session, expectedStage) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await wait(2)
    const snapshot = session.state()
    if (expectedStage === undefined) {
      if (snapshot.preview !== null || snapshot.previewError !== '') return snapshot
    } else if (snapshot.stage === expectedStage) {
      return snapshot
    }
  }
  return session.state()
}

describe('P298 纯几何：line/polyline 等分、求交、分段、延伸', () => {
  test('定数等分：N 段 → N-1 个内部分点，参数按弧长归一', () => {
    const document = docOf([line('l', [0, 0, 0], [10, 0, 0])])
    const result = analyticDivision(document, document.objects[0], { segments: 4 })
    assert.equal(result.ok, true)
    assert.deepEqual(
      result.division.points.map((entry) => entry.point),
      [
        [2.5, 0, 0],
        [5, 0, 0],
        [7.5, 0, 0],
      ],
    )
    assert.deepEqual(
      result.division.points.map((entry) => entry.parameter),
      [0.25, 0.5, 0.75],
    )
  })

  test('定距等分：按弧长取点并给出末端余量', () => {
    const document = docOf([line('l', [0, 0, 0], [10, 0, 0])])
    const result = analyticDivision(document, document.objects[0], { distance: 3 })
    assert.equal(result.ok, true)
    assert.deepEqual(
      result.division.points.map((entry) => entry.point),
      [
        [3, 0, 0],
        [6, 0, 0],
        [9, 0, 0],
      ],
    )
    assert.equal(result.division.remainder, 1)
    assert.equal(result.division.segments, 3)
  })

  test('折线等分沿累计弧长（跨拐点）而不是按顶点均分', () => {
    const document = docOf([polyline('p', [[0, 0, 0], [4, 0, 0], [4, 4, 0]])])
    const result = analyticDivision(document, document.objects[0], { segments: 4 })
    assert.equal(result.ok, true)
    assert.deepEqual(
      result.division.points.map((entry) => entry.point),
      [
        [2, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
      ],
    )
  })

  test('line/polyline 求交：参数按整条曲线归一、同位置去重', () => {
    const document = docOf([
      line('a', [0, 0, 0], [10, 0, 0]),
      line('b', [5, -5, 0], [5, 5, 0]),
      polyline('p', [[5, 0, 0], [5, 5, 0]]),
    ])
    const ab = analyticIntersections(document, document.objects[0], document.objects[1])
    assert.equal(ab.ok, true)
    assert.equal(ab.intersections.length, 1)
    assert.deepEqual(ab.intersections[0].point, [5, 0, 0])
    assert.equal(ab.intersections[0].parameterA, 0.5)
    assert.equal(ab.intersections[0].parameterB, 0.5)
  })

  test('分段：line/polyline 生成字面坐标副本，闭合折线明确拒绝', () => {
    const document = docOf([
      line('l', [0, 0, 0], [10, 0, 0]),
      polyline('p', [[0, 0, 0], [2, 0, 0], [2, 2, 0]]),
    ])
    const split = splitCurvePayloads(document, document.objects[1], [0.25, 0.75])
    assert.equal(split.ok, true)
    assert.deepEqual(
      split.payloads.map((payload) => payload.points),
      [
        [[0, 0, 0], [1, 0, 0]],
        [[1, 0, 0], [2, 0, 0], [2, 1, 0]],
        [[2, 1, 0], [2, 2, 0]],
      ],
    )
    const closed = splitCurvePayloads(
      document,
      { id: 'pc', kind: 'polyline', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], closed: true },
      [0.5],
    )
    assert.equal(closed.ok, false)
    assert.match(closed.message, /闭合折线/)
  })

  test('修剪保留区间：圆/圆弧生成字面三点弧（可替换源）；跨接缝保留集合拆成两段', () => {
    const document = docOf([circle('c')])
    const one = piecesForIntervals(document, document.objects[0], [[0.2, 0.7]])
    assert.equal(one.ok, true)
    assert.equal(one.payloads.length, 1)
    assert.equal(one.payloads[0].kind, 'arc')
    assert.equal(one.payloads[0].source, undefined, '弧段不能引用源曲线')
    // 参数 0.2→0.7：起点角度 0.4π、终点 1.4π（半径 2）。
    assert.ok(Math.abs(one.payloads[0].start[0] - 2 * Math.cos(0.4 * Math.PI)) < 1e-6)
    assert.ok(Math.abs(one.payloads[0].end[1] - 2 * Math.sin(1.4 * Math.PI)) < 1e-6)
    const wrapped = piecesForIntervals(document, document.objects[0], [
      [0, 0.2],
      [0.7, 1],
    ])
    assert.equal(wrapped.ok, true)
    assert.equal(wrapped.payloads.length, 2)
    assert.ok(wrapped.payloads.every((payload) => payload.kind === 'arc'))
    // 整条曲线（没有可移除段）拒绝，避免“修剪后什么都没变”。
    const whole = piecesForIntervals(document, document.objects[0], [[0, 1]])
    assert.equal(whole.ok, false)
    assert.match(whole.message, /保留整条曲线/)
  })

  test('混合求交：解析曲线分解成 2 点样条段，参数映射回整条曲线', () => {
    const document = docOf([polyline('p', [[0, 0, 0], [4, 0, 0], [4, 4, 0]])])
    const segments = analyticSegmentsOf(document, document.objects[0])
    assert.equal(segments.ok, true)
    assert.equal(segments.segments.length, 2)
    assert.deepEqual(segments.segments[0].spec.fitPoints, [
      [0, 0, 0],
      [4, 0, 0],
    ])
    assert.equal(segments.segments[0].startParameter, 0)
    assert.equal(segments.segments[0].endParameter, 0.5)
    assert.equal(segments.segments[1].endParameter, 1)
  })

  test('修剪区间：点击哪个区间就移除哪个，其余保留（未点选段不动）', () => {
    const planned = trimIntervals([0.2, 0.4, 0.6], [0.5])
    assert.equal(planned.ok, true)
    assert.deepEqual(planned.removed, [[0.4, 0.6]])
    assert.deepEqual(planned.kept, [
      [0, 0.2],
      [0.2, 0.4],
      [0.6, 1],
    ])
  })

  test('修剪分段过滤：只留下 kept 区间对应的 payload', () => {
    const document = docOf([line('l', [0, 0, 0], [10, 0, 0])])
    const split = splitCurvePayloads(document, document.objects[0], [0.2, 0.4, 0.6])
    const kept = keepPiecesForIntervals(split, [
      [0, 0.2],
      [0.2, 0.4],
      [0.6, 1],
    ])
    assert.equal(kept.ok, true)
    assert.equal(kept.payloads.length, 3)
  })

  test('延伸：直线端点精确延长到边界交点，样条显式拒绝', () => {
    const document = docOf([])
    const target = line('l', [0, 0, 0], [3, 0, 0])
    const boundary = line('b', [5, -5, 0], [5, 5, 0])
    const planned = extendPlan(document, target, 'end', [boundary])
    assert.equal(planned.ok, true)
    assert.deepEqual(planned.fields, { start: [0, 0, 0], end: [5, 0, 0] })
    assert.equal(planned.extension, 2)

    const rejected = extendPlan(document, spline('s'), 'end', [boundary])
    assert.equal(rejected.ok, false)
    assert.match(rejected.message, /不支持延伸/)

    assert.equal(nearestCurveEnd(document, target, [0.1, 0, 0]), 'start')
    assert.equal(nearestCurveEnd(document, target, [2.9, 0, 0]), 'end')
  })

  test('延伸：圆弧沿同一圆延伸，生成新的三点弧', () => {
    const document = docOf([])
    const arc = {
      id: 'a',
      kind: 'arc',
      start: [2, 0, 0],
      through: [0, 2, 0],
      end: [-2, 0, 0],
    }
    const boundary = line('b', [0, -5, 0], [0, -1, 0])
    const planned = extendPlan(document, arc, 'end', [boundary])
    assert.equal(planned.ok, true)
    assert.ok(Math.abs(planned.extension - Math.PI) < 1e-9)
    assert.ok(Math.abs(planned.fields.end[0]) < 1e-9)
    assert.ok(Math.abs(planned.fields.end[1] + 2) < 1e-9)
    assert.ok(Math.abs(planned.fields.start[0] - 2) < 1e-9)
  })

  test('解析：段数/间距/坐标/打断方式各自拒绝非法值', () => {
    assert.equal(parseDivideSegments('4').ok, true)
    assert.match(parseDivideSegments('0').message, /至少为 2/)
    assert.match(parseDivideSegments('-2').message, /至少为 2/)
    assert.match(parseDivideSegments('2.5').message, /整数/)
    assert.match(parseDivideSegments('abc').message, /不是有效数字/)
    assert.equal(parseDivideDistance('0.5').ok, true)
    assert.match(parseDivideDistance('0').message, /大于 0/)
    assert.equal(parseCurvePoint('1,2,3').ok, true)
    assert.equal(parseCurvePoint('1,2').ok, false)
    assert.equal(parseCurvePoint('1,2,x').ok, false)
    assert.equal(parseSplitMode('i'), 'intersection')
    assert.equal(parseSplitMode('交点'), 'intersection')
    assert.equal(parseSplitMode('nope'), undefined)
  })
})

describe('P298 提示会话：步骤/默认值/零写入/一条 undo 计划', () => {
  test('覆盖六个命令 kind', () => {
    assert.deepEqual([...CURVE_PROMPT_KINDS], [
      'divide',
      'divideDistance',
      'intersect',
      'split',
      'trim',
      'extend',
    ])
  })

  test('定数等分：Enter 接受默认 2 段，预览就绪后 Enter 应用 = 一条 create 动作', async () => {
    const { session, calls } = harness([line('l', [0, 0, 0], [10, 0, 0])], ['l'])
    const started = session.start('divide')
    assert.equal(started.ok, true)
    assert.equal(session.state().step, 'segments')
    session.submitEnter()
    const ready = await settle(session, 'confirm')
    assert.equal(ready.pending, true)
    assert.equal(ready.summary.includes('2 段'), true)
    session.submitEnter()
    await wait(10)
    assert.equal(calls.applied.length, 1)
    assert.equal(calls.applied[0].actions.length, 1)
    assert.equal(calls.applied[0].actions[0].op, 'create')
    assert.deepEqual(calls.applied[0].actions[0].objects, [
      { kind: 'point', point: [5, 0, 0] },
    ])
    assert.equal(session.state().active, false)
  })

  test('非法段数原地报错、会话不关、零写入', async () => {
    const { session, calls } = harness([line('l', [0, 0, 0], [10, 0, 0])], ['l'])
    session.start('divide')
    for (const text of ['0', '-3', '2.5', 'abc', '1']) {
      const result = session.submitInput(text)
      assert.equal(result.ok, false, text)
      assert.equal(session.state().active, true, text)
      assert.equal(session.state().stage, 'prompt', text)
    }
    assert.equal(calls.applied.length, 0)
  })

  test('定距等分：间距 3 → 3 个点 + 末端余量 1 m 的提示', async () => {
    const { session } = harness([line('l', [0, 0, 0], [10, 0, 0])], ['l'])
    session.start('divideDistance')
    session.submitInput('3')
    const ready = await settle(session, 'confirm')
    assert.equal(ready.pending, true)
    assert.match(ready.summary, /余 1\.000 m/)
  })

  test('Esc 取消：零写入、预览清空、会话结束', async () => {
    const { session, calls } = harness([line('l', [0, 0, 0], [10, 0, 0])], ['l'])
    session.start('divide')
    session.submitInput('4')
    await settle(session, 'confirm')
    assert.equal(session.cancel(), true)
    assert.equal(session.state().active, false)
    assert.equal(calls.applied.length, 0)
    assert.equal(calls.previews.at(-1), null)
  })

  test('相交：两条直线 → 1 个交点；Split=Yes 同一条计划里 create 点 + 打断并删除源线', async () => {
    const { session, calls } = harness(
      [line('a', [0, 0, 0], [10, 0, 0]), line('b', [5, -5, 0], [5, 5, 0])],
      ['a', 'b'],
    )
    session.start('intersect')
    const ready = await settle(session, 'confirm')
    assert.equal(ready.pending, true)
    assert.match(ready.summary, /1 个交点/)
    session.submitInput('split yes')
    const splitReady = await settle(session, 'confirm')
    assert.match(splitReady.summary, /Split=Yes/)
    session.submitEnter()
    await wait(10)
    const plan = calls.applied[0]
    const ops = plan.actions.map((action) => action.op)
    assert.deepEqual(ops, ['create', 'create', 'delete', 'create', 'delete'])
    const pointAction = plan.actions[0]
    assert.deepEqual(pointAction.objects, [{ kind: 'point', point: [5, 0, 0] }])
  })

  test('相交：没有交点时预览失败且 Enter 不写文档', async () => {
    const { session, calls } = harness(
      [line('a', [0, 0, 0], [10, 0, 0]), line('b', [0, 5, 0], [10, 5, 0])],
      ['a', 'b'],
    )
    session.start('intersect')
    await settle(session)
    assert.match(session.state().previewError, /没有交点/)
    session.submitEnter()
    await wait(10)
    assert.equal(calls.applied.length, 0)
    assert.equal(session.state().active, true)
  })

  test('打断：参数模式保留 legacy 参数，生成 3 段并删除源线（一条事务）', async () => {
    const { session, calls } = harness([line('l', [0, 0, 0], [10, 0, 0])], ['l'])
    session.start('split')
    session.submitInput('parameter')
    session.submitInput('0.25,0.5')
    const ready = await settle(session, 'confirm')
    assert.equal(ready.pending, true)
    session.submitEnter()
    await wait(10)
    const plan = calls.applied[0]
    assert.deepEqual(
      plan.actions.map((action) => action.op),
      ['create', 'delete'],
    )
    assert.equal(plan.actions[0].objects.length, 3)
    assert.deepEqual(plan.actions[1].ids, ['l'])
  })

  test('打断：按拾取点把点击参数投影到目标，预览后应用', async () => {
    const { session, calls } = harness([line('l', [0, 0, 0], [10, 0, 0])], ['l'])
    session.start('split')
    session.submitInput('point')
    await session.pickAt('l', [4, 0, 0])
    const ready = await settle(session, 'confirm')
    assert.equal(ready.pending, true)
    session.submitEnter()
    await wait(10)
    assert.equal(calls.applied.length, 1)
    assert.equal(calls.applied[0].actions[0].objects.length, 2)
  })

  test('修剪：切割边 + 点选目标段 → 保留未点选的两段，删除目标', async () => {
    const { session, calls } = harness(
      [line('target', [0, 0, 0], [10, 0, 0]), line('cut1', [3, -5, 0], [3, 5, 0]), line('cut2', [7, -5, 0], [7, 5, 0])],
      ['cut1', 'cut2'],
    )
    session.start('trim')
    assert.equal(session.state().stage, 'pick')
    const picked = await session.pickAt('target', [5, 0, 0])
    assert.equal(picked.ok, true)
    const ready = await settle(session, 'confirm')
    assert.equal(ready.pending, true)
    assert.match(ready.summary, /移除 1 段、保留 2 段/)
    session.submitEnter()
    await wait(10)
    const plan = calls.applied[0]
    assert.equal(plan.actions[0].objects.length, 2)
    assert.deepEqual(plan.actions[1].ids, ['target'])
    assert.deepEqual(
      plan.actions[0].objects.map((object) => [object.start, object.end]),
      [
        [[0, 0, 0], [3, 0, 0]],
        [[7, 0, 0], [10, 0, 0]],
      ],
    )
  })

  test('修剪：目标与切割边无交点 → 预览失败、零写入、会话不关', async () => {
    const { session, calls } = harness(
      [line('target', [0, 0, 0], [10, 0, 0]), line('cut', [0, -5, 0], [10, -5, 0])],
      ['cut'],
    )
    session.start('trim')
    await session.pickAt('target', [5, 0, 0])
    await settle(session)
    assert.match(session.state().previewError, /没有交点/)
    session.submitEnter()
    await wait(10)
    assert.equal(calls.applied.length, 0)
    assert.equal(session.state().active, true)
  })

  test('延伸：点选目标端部 → update 端点；样条端部原地拒绝', async () => {
    const { session, calls } = harness(
      [line('target', [0, 0, 0], [3, 0, 0]), line('boundary', [5, -5, 0], [5, 5, 0])],
      ['boundary'],
    )
    session.start('extend')
    const picked = await session.pickAt('target', [2.9, 0, 0])
    assert.equal(picked.ok, true)
    const ready = await settle(session, 'confirm')
    assert.equal(ready.pending, true)
    assert.match(ready.summary, /延伸 2\.000 m/)
    session.submitEnter()
    await wait(10)
    const plan = calls.applied[0]
    assert.deepEqual(plan.actions[0], {
      op: 'update',
      patches: [{ id: 'target', patch: { start: [0, 0, 0], end: [5, 0, 0] } }],
    })

    const rejected = harness(
      [spline('s'), line('boundary', [5, -5, 0], [5, 5, 0])],
      ['boundary'],
    )
    rejected.session.start('extend')
    const result = await rejected.session.pickAt('s', [1, 1, 0])
    assert.equal(result.ok, false)
    assert.match(result.message, /不支持/)
    assert.equal(rejected.session.state().target.pickTargetId, null)
  })

  test('选择不满足：会话照开、提示行给原因、应用被拒绝', async () => {
    const { session } = harness([line('l', [0, 0, 0], [10, 0, 0])], [])
    const started = session.start('divide')
    assert.equal(started.ok, true)
    assert.equal(session.state().stage, 'selection-error')
    assert.match(session.state().selectionError, /恰好选择 1 条曲线/)
    const applied = await session.submitEnter()
    assert.equal(applied.ok, false)
  })

  test('Backspace：打断参数模式回退到方式步骤，参数保留不写文档', async () => {
    const { session } = harness([line('l', [0, 0, 0], [10, 0, 0])], ['l'])
    session.start('split')
    session.submitInput('parameter')
    assert.equal(session.state().step, 'parameters')
    assert.equal(session.backspace(), true)
    assert.equal(session.state().step, 'mode')
  })
})
