/**
 * ADR-0068 M2 引导式修改命令会话的纯状态机测试 + OFFSET 几何测试。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DraftEditor } from '../client/editor.js'
import { createModifySession, buildPromptChips } from '../client/command-session.js'
import { offsetEntityGeometry, offsetDistanceToPoint } from '../client/geometry/offset.js'
import { PARAM_DEFAULTS } from '../client/params.js'

function setupEditor() {
  const editor = new DraftEditor()
  const [l1, l2, c1, p1] = editor.addEntities([
    { kind: 'line', layer: '0', points: [0, 0, 100, 0] },
    { kind: 'line', layer: '0', points: [100, 0, 100, 100] },
    { kind: 'circle', layer: '0', points: [50, 50, 20] },
    { kind: 'polyline', layer: '0', points: [0, 200, 100, 200, 100, 300] },
  ])
  return { editor, params: { ...PARAM_DEFAULTS }, l1, l2, c1, p1 }
}

test('OFFSET 几何：直线、圆、闭合多段线偏移与通过点距离', () => {
  const line = { kind: 'line', layer: '0', points: [0, 0, 100, 0] }
  const offLine = offsetEntityGeometry(line, 25, { x: 50, y: 10 })
  assert.deepEqual(offLine?.points, [0, 25, 100, 25])
  assert.equal(offsetDistanceToPoint(line, { x: 50, y: 35 }), 35)

  const circle = { kind: 'circle', layer: '0', points: [0, 0, 50] }
  assert.deepEqual(offsetEntityGeometry(circle, 10, { x: 80, y: 0 })?.points, [0, 0, 60])
  assert.deepEqual(offsetEntityGeometry(circle, 10, { x: 10, y: 0 })?.points, [0, 0, 40])
  assert.equal(offsetEntityGeometry(circle, 60, { x: 10, y: 0 }), null, '内偏超出半径应退化返回 null')

  const box = { kind: 'polyline', layer: '0', points: [0, 0, 100, 0, 100, 100, 0, 100, 0, 0] }
  const bigBox = offsetEntityGeometry(box, 10, { x: 50, y: -20 })
  assert.ok(bigBox !== null && bigBox.points.length === 10)
  assert.ok(Math.abs(bigBox.points[0] - -10) < 1e-6 && Math.abs(bigBox.points[1] - -10) < 1e-6)
})

test('Verb-Noun：无预选启动 MOVE → 点选图元 → Enter → 基点/目标点移动', () => {
  const { editor, params, l1 } = setupEditor()
  assert.equal(editor.selection.size, 0)
  const session = createModifySession('move', { editor, params, hitTolerance: 5 })
  assert.equal(session.stage, 'select')
  assert.match(session.prompt().text, /选择对象/)

  const pickRes = session.clickPoint(50, 0)
  assert.equal(pickRes.done, false)
  assert.equal(editor.selection.has(l1), true)

  const confirm = session.finish()
  assert.equal(confirm.done, false)
  assert.equal(session.stage, 'basePoint')

  session.clickPoint(0, 0)
  assert.equal(session.stage, 'secondPoint')
  const done = session.clickPoint(30, 40)
  assert.equal(done.done, true)
  assert.equal(done.changed, true)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [30, 40, 130, 40])
})

test('ROTATE / SCALE：先选对象直接进入参数，支持 [C] 复制与纯数字角度/比例', () => {
  const { editor, params, l1 } = setupEditor()
  editor.select(l1)

  const ro = createModifySession('rotate', { editor, params })
  assert.equal(ro.stage, 'basePoint')
  ro.clickPoint(0, 0)
  assert.equal(ro.stage, 'angle')
  assert.deepEqual(ro.toolOptions(), ['c'])
  ro.setOption('c')
  assert.equal(ro.copyMode, true)
  const countBefore = editor.entities.length
  const roDone = ro.commitScalar(90)
  assert.equal(roDone.done, true)
  assert.equal(editor.entities.length, countBefore + 1, '开启 复制(C) 应保留原图元并生成副本')

  editor.select(l1, false)
  const sc = createModifySession('scale', { editor, params })
  sc.clickPoint(0, 0)
  assert.equal(sc.stage, 'factor')
  const scDone = sc.commitScalar(2)
  assert.equal(scDone.done, true)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 200, 0])
})

test('FILLET / CHAMFER 行内 [R]/[D] 改参数后再点两条线完成倒角/圆角', () => {
  const { editor, params } = setupEditor()
  const f = createModifySession('fillet', { editor, params, hitTolerance: 5 })
  assert.equal(f.stage, 'pickFirst')
  f.setOption('r')
  assert.equal(f.stage, 'awaitRadius')
  f.commitScalar(15)
  assert.equal(params.filletRadius, 15)
  assert.equal(f.stage, 'pickFirst')

  const cha = createModifySession('chamfer', { editor, params, hitTolerance: 5 })
  cha.setOption('d')
  assert.equal(cha.stage, 'awaitDistance')
  cha.commitScalar(20)
  assert.equal(params.chamferDistance, 20)
  cha.clickPoint(50, 0)
  assert.equal(cha.stage, 'pickSecond')
  const res = cha.clickPoint(100, 50)
  assert.equal(res.done, true)
  assert.equal(res.changed, true)
})

test('DIVIDE / MEASURE / OFFSET 引导步序与连续偏移', () => {
  const { editor, params, l1 } = setupEditor()
  const div = createModifySession('divide', { editor, params, hitTolerance: 5 })
  div.clickPoint(50, 0)
  assert.equal(div.stage, 'awaitSegments')
  const divDone = div.commitScalar(4)
  assert.equal(divDone.done, true)
  assert.equal(editor.entities.filter((e) => e.kind === 'point').length, 3)

  const off = createModifySession('offset', { editor, params, hitTolerance: 5 })
  assert.equal(off.stage, 'awaitDistance')
  off.commitScalar(25)
  assert.equal(off.stage, 'pickEntity')
  off.clickPoint(30, 0)
  assert.equal(off.stage, 'pickSide')
  const step = off.clickPoint(30, 20)
  assert.equal(step.done, false, 'OFFSET 完成一次偏移后保持循环等待下一个对象')
  assert.equal(step.changed, true)
  assert.equal(off.stage, 'pickEntity')
  assert.ok(editor.entities.some((e) => e.kind === 'line' && Math.abs(e.points[1] - 25) < 1e-6))

  const offEnd = off.finish()
  assert.equal(offEnd.done, true)

  const chips = buildPromptChips('polyline', ['c', 'u'], { active: true, canFinish: true })
  assert.deepEqual(
    chips.map((c) => c.label),
    ['闭合(C)', '放弃(U)', '完成', '取消'],
  )
})

test('ERASE Verb-Noun：无预选先选集，Enter 无选中给提示，确认后删除；预选直接执行', () => {
  const { editor, params, l1 } = setupEditor()
  const session = createModifySession('erase', { editor, params, hitTolerance: 5 })
  assert.equal(session.stage, 'select')
  assert.equal(session.awaitingSelection, true)
  assert.match(session.prompt().text, /选择对象/)

  const empty = session.finish()
  assert.equal(empty.done, false)
  assert.match(empty.message, /尚未选中任何对象/)
  assert.equal(editor.entities.length, 4, '无选中按 Enter 不能删除任何图元')

  const pick = session.clickPoint(50, 0)
  assert.equal(pick.done, false)
  assert.equal(editor.selection.has(l1), true)
  session.clickPoint(50, 0)
  assert.equal(editor.selection.has(l1), false, '再点一次切换取消选择')
  session.clickPoint(50, 0)

  const done = session.finish()
  assert.equal(done.done, true)
  assert.equal(done.changed, true)
  assert.equal(editor.entities.some((entity) => entity.id === l1), false)

  const preselected = setupEditor()
  preselected.editor.select(preselected.l1)
  const immediate = createModifySession('erase', {
    editor: preselected.editor,
    params: preselected.params,
  })
  assert.equal(immediate.stage, 'apply', '已有预选跳过选集直接执行')
  const removed = immediate.finish()
  assert.equal(removed.done, true)
  assert.equal(removed.changed, true)
  assert.equal(preselected.editor.entities.some((entity) => entity.id === preselected.l1), false)
})

test('EXPLODE Verb-Noun：无预选不炸，Enter 确认炸开多段线；块展开走注入回调', () => {
  const { editor, params, p1, c1 } = setupEditor()
  let blockCalls = 0
  const session = createModifySession('explode', {
    editor,
    params,
    hitTolerance: 5,
    explodeBlocks: () => {
      blockCalls += 1
      return { ok: true, message: '已炸开块插入' }
    },
  })
  assert.equal(session.stage, 'select')
  const empty = session.finish()
  assert.equal(empty.done, false)
  assert.match(empty.message, /尚未选中任何对象/)
  assert.equal(blockCalls, 0, '无选中时不能调用块展开回调')
  assert.equal(editor.entities.length, 4)

  session.clickPoint(50, 200) // p1 第二段中点附近
  assert.equal(editor.selection.has(p1), true)
  const before = editor.entities.length
  const done = session.finish()
  assert.equal(done.done, true)
  assert.equal(done.changed, true)
  assert.equal(editor.entities.some((entity) => entity.id === p1 && entity.kind === 'polyline'), false)
  assert.equal(editor.entities.length, before + 1, '两段多段线替换成两条线段')

  // 只有非多段线被选中时：注入的块展开结果决定最终提示。
  const withCallback = setupEditor()
  withCallback.editor.select(withCallback.c1)
  let calls = 0
  const callbackSession = createModifySession('explode', {
    editor: withCallback.editor,
    params: withCallback.params,
    explodeBlocks: () => {
      calls += 1
      return { ok: true, message: '已炸开 1 个块插入' }
    },
  })
  const callbackDone = callbackSession.finish()
  assert.equal(calls, 1)
  assert.equal(callbackDone.done, true)
  assert.match(callbackDone.message, /已炸开 1 个块插入/)

  const blocked = setupEditor()
  blocked.editor.select(blocked.c1)
  const blockedSession = createModifySession('explode', {
    editor: blocked.editor,
    params: blocked.params,
    explodeBlocks: () => ({ ok: false, message: '选中的块插入没有可炸开的几何' }),
  })
  const blockedRes = blockedSession.finish()
  assert.equal(blockedRes.done, true)
  assert.equal(blockedRes.changed, false)
  assert.match(blockedRes.message, /没有可炸开的几何/)
})

test('ARRAY 矩形分支：无预选先选集 → 类型选择 → 行列/间距逐步输入；非法输入停留原步骤', () => {
  const { editor, params, l1 } = setupEditor()
  const session = createModifySession('array', { editor, params, hitTolerance: 5 })
  assert.equal(session.stage, 'select')
  session.clickPoint(50, 0)
  assert.equal(editor.selection.has(l1), true)

  assert.equal(session.finish().done, false)
  assert.equal(session.stage, 'arrayType')
  assert.deepEqual(session.toolOptions(), ['r', 'p'])
  assert.match(session.prompt().text, /矩形\(R\)\/环形\(P\)/)
  const chips = session.prompt().chips
  assert.deepEqual(chips.map((chip) => chip.label), ['矩形(R)', '环形(P)', '完成', '取消'])

  // Enter 接受默认类型（矩形）→ 行数步
  assert.equal(session.finish().done, false)
  assert.equal(session.stage, 'arrayRows')

  const badRows = session.commitScalar(0)
  assert.equal(badRows.done, false)
  assert.equal(session.stage, 'arrayRows', '非法行数留在当前步骤')
  assert.match(badRows.message, /行数/)

  // Enter 接受默认行数 2
  session.finish()
  assert.equal(session.stage, 'arrayCols')
  assert.equal(session.commitScalar(3).done, false)
  assert.equal(session.stage, 'arrayColStep')

  const badStep = session.commitScalar(0)
  assert.equal(badStep.done, false)
  assert.equal(session.stage, 'arrayColStep')
  assert.match(badStep.message, /列间距/)

  assert.equal(session.commitScalar(100).done, false)
  assert.equal(session.stage, 'arrayRowStep')
  const before = editor.entities.length
  const done = session.commitScalar(50)
  assert.equal(done.done, true)
  assert.equal(done.changed, true)
  assert.match(done.message, /2×3/)
  assert.equal(editor.entities.length, before + 5)
  assert.equal(params.arrayRows, 2)
  assert.equal(params.arrayCols, 3)
  assert.equal(params.arrayStepX, 100)
  assert.equal(params.arrayStepY, 50)

  // 行数/列数同为 1 时拒绝并停留在列数步骤。
  const one = setupEditor()
  one.editor.select(one.l1)
  const single = createModifySession('array', { editor: one.editor, params: one.params })
  single.setOption('r')
  single.commitScalar(1)
  const bothOne = single.commitScalar(1)
  assert.equal(bothOne.done, false)
  assert.equal(single.stage, 'arrayCols')
  assert.match(bothOne.message, /不能同时为 1/)
})

test('ARRAY 环形分支：中心→数量→总张角逐步输入，Enter 接受默认参数', () => {
  const { editor, params, l1 } = setupEditor()
  editor.select(l1)
  const session = createModifySession('array', { editor, params, hitTolerance: 5 })
  assert.equal(session.stage, 'arrayType')
  session.setOption('p')
  assert.equal(session.stage, 'arrayCenter')
  const centerEnter = session.finish()
  assert.equal(centerEnter.done, false)
  assert.equal(session.stage, 'arrayCenter')
  assert.match(centerEnter.message, /中心/)

  session.clickPoint(0, 0)
  assert.equal(session.stage, 'arrayCount')
  const badCount = session.commitScalar(1)
  assert.equal(badCount.done, false)
  assert.equal(session.stage, 'arrayCount')
  assert.match(badCount.message, /项目数/)
  session.commitScalar(4)
  assert.equal(session.stage, 'arrayAngle')
  const badAngle = session.commitScalar(0)
  assert.equal(badAngle.done, false)
  assert.equal(session.stage, 'arrayAngle')
  assert.match(badAngle.message, /张角/)

  const before = editor.entities.length
  const done = session.finish() // Enter 接受默认总张角 360
  assert.equal(done.done, true)
  assert.match(done.message, /已环形阵列 4 个（360°）/)
  assert.equal(params.polarCount, 4)
  assert.equal(params.polarAngle, 360)
  assert.equal(editor.entities.length, before + 3)

  // 显式输入总张角 180：count-1 份副本。
  const second = setupEditor()
  second.editor.select(second.l1)
  const explicit = createModifySession('array', {
    editor: second.editor,
    params: second.params,
  })
  explicit.setOption('p')
  explicit.clickPoint(0, 0)
  explicit.commitScalar(3)
  const beforeExplicit = second.editor.entities.length
  const explicitDone = explicit.commitScalar(180)
  assert.equal(explicitDone.done, true)
  assert.match(explicitDone.message, /已环形阵列 3 个（180°）/)
  assert.equal(second.editor.entities.length, beforeExplicit + 2)
  assert.equal(second.params.polarAngle, 180)
})

test('ARRAY：连续 Enter 接受全部默认矩形参数（2×2 → 3 个副本）', () => {
  const { editor, params, l1 } = setupEditor()
  editor.select(l1)
  const session = createModifySession('array', { editor, params })
  session.finish() // 类型默认矩形
  session.finish() // 行数默认 2
  session.finish() // 列数默认 2
  session.finish() // 列间距默认 3000
  const before = editor.entities.length
  const done = session.finish() // 行间距默认 3000 → 执行
  assert.equal(done.done, true)
  assert.match(done.message, /已矩形阵列 2×2，生成 3 个副本/)
  assert.equal(editor.entities.length, before + 3)
})

test('buildPromptChips：array 类型选项的激活态', () => {
  const chips = buildPromptChips('array', ['r', 'p'], {
    active: true,
    canFinish: true,
    arrayType: 'polar',
  })
  assert.deepEqual(chips.map((chip) => chip.label), ['矩形(R)', '环形(P)', '完成', '取消'])
  assert.equal(chips.find((chip) => chip.value === 'p').active, true)
  assert.equal(chips.find((chip) => chip.value === 'r').active, false)
})

test('SCALE 参照长度：factor 阶段选项为 [C]/[R]，按 新长度/参照长度 缩放', () => {
  const { editor, params, l1 } = setupEditor()
  editor.select(l1)
  const session = createModifySession('scale', { editor, params })
  session.clickPoint(0, 0)
  assert.equal(session.stage, 'factor')
  assert.deepEqual(session.toolOptions(), ['c', 'r'])
  assert.match(session.prompt().text, /参照\(R\)/)

  const chips = session.prompt().chips.map((chip) => chip.label)
  assert.ok(chips.includes('复制(C)'))
  assert.ok(chips.includes('参照(R)'))
  assert.equal(chips.includes('半径(R)'), false, 'scale 的 R 是参照，不是圆角半径')

  const enterReference = session.setOption('r')
  assert.equal(enterReference.done, false)
  assert.equal(session.stage, 'referenceLength')
  assert.match(enterReference.message, /参照长度/)
  assert.match(session.prompt().text, /参照长度/)
  assert.deepEqual(session.toolOptions(), [])

  const reference = session.commitScalar(50)
  assert.equal(reference.done, false)
  assert.equal(session.stage, 'newLength')
  assert.match(session.prompt().text, /新长度/)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 100, 0])

  const done = session.commitScalar(150)
  assert.equal(done.done, true)
  assert.equal(done.changed, true)
  assert.equal(params.scaleFactor, 3)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 300, 0])
  assert.match(done.message, /×3/)
})

test('SCALE 参照长度 + 复制(C)：保留原对象并缩放副本，copyMode 不丢失', () => {
  const { editor, params, l1 } = setupEditor()
  editor.select(l1)
  const beforeCount = editor.entities.length
  const session = createModifySession('scale', { editor, params })
  session.clickPoint(0, 0)
  session.setOption('c')
  assert.equal(session.copyMode, true)
  session.setOption('r')
  session.commitScalar(25)
  const done = session.commitScalar(100)
  assert.equal(done.done, true)
  assert.equal(done.changed, true)
  assert.equal(editor.entities.length, beforeCount + 1, '应生成一个副本并保留原对象')
  assert.equal(params.scaleFactor, 4)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 100, 0])
  assert.ok(
    editor.entities.some(
      (entity) =>
        entity.id !== l1 &&
        entity.kind === 'line' &&
        entity.points[0] === 0 &&
        entity.points[1] === 0 &&
        entity.points[2] === 400 &&
        entity.points[3] === 0,
    ),
    '副本应按 ×4 从基点缩放',
  )
})

test('SCALE 参照长度：非法值/Enter 停留当前步骤，不缩放；factor Enter 保持原语义', () => {
  const { editor, params, l1 } = setupEditor()
  editor.select(l1)
  const session = createModifySession('scale', { editor, params })
  session.clickPoint(0, 0)
  session.setOption('r')

  for (const bad of [0, -10, Number.NaN, 'abc']) {
    const res = session.commitScalar(bad)
    assert.equal(res.done, false)
    assert.equal(session.stage, 'referenceLength')
    assert.match(res.message, /参照长度/)
  }
  const referenceEnter = session.finish()
  assert.equal(referenceEnter.done, false)
  assert.equal(session.stage, 'referenceLength')
  assert.match(referenceEnter.message, /参照长度/)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 100, 0])

  session.commitScalar(50)
  assert.equal(session.stage, 'newLength')
  for (const bad of [0, -5, Number.NaN, 'xyz']) {
    const res = session.commitScalar(bad)
    assert.equal(res.done, false)
    assert.equal(session.stage, 'newLength')
    assert.match(res.message, /新长度/)
  }
  const newEnter = session.finish()
  assert.equal(newEnter.done, false)
  assert.equal(session.stage, 'newLength')
  assert.match(newEnter.message, /新长度/)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 100, 0])
  assert.equal(params.scaleFactor, PARAM_DEFAULTS.scaleFactor, '非法输入不应改写比例参数')

  // 原有 factor 阶段：直接比例因子与 Enter 接受当前比例因子都保持可用。
  editor.select(l1, false)
  const direct = createModifySession('scale', { editor, params })
  direct.clickPoint(0, 0)
  const directDone = direct.commitScalar(2)
  assert.equal(directDone.done, true)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 200, 0])

  editor.select(l1, false)
  params.scaleFactor = 3
  const enter = createModifySession('scale', { editor, params })
  enter.clickPoint(0, 0)
  const enterDone = enter.finish()
  assert.equal(enterDone.done, true)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 600, 0])
})

test('buildPromptChips：scale 的 r 显示 参照(R)，rotate 仍只显示 复制(C)', () => {
  assert.deepEqual(
    buildPromptChips('scale', ['c', 'r'], { active: true }).map((chip) => chip.label),
    ['复制(C)', '参照(R)', '取消'],
  )
  assert.deepEqual(
    buildPromptChips('rotate', ['c'], { active: true }).map((chip) => chip.label),
    ['复制(C)', '取消'],
  )
})
