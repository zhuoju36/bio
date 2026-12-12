import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TOOLS, createToolSession, requiredPoints } from '../client/tools.js'

test('工具：点数要求与定义一致', () => {
  assert.equal(requiredPoints('point'), 1)
  assert.equal(requiredPoints('line'), 2)
  assert.equal(requiredPoints('circle'), 2)
  assert.equal(requiredPoints('arc'), 3)
  assert.equal(requiredPoints('rectangle'), 2)
  assert.equal(requiredPoints('polyline'), Infinity)
  assert.equal(requiredPoints('select'), 0)
  for (const id of ['point', 'line', 'circle', 'arc', 'rectangle', 'polyline']) {
    assert.ok(TOOLS[id].label.length > 0, `${id} 应有中文标签`)
  }
})

test('工具·点：一次点击生成点图元', () => {
  const session = createToolSession('point', '梁')
  const result = session.click(3, 4)
  assert.equal(result.done, true)
  assert.deepEqual(result.entities, [{ kind: 'point', layer: '梁', points: [3, 4] }])
})

test('工具·线段：两点生成线段，图层来自会话', () => {
  const session = createToolSession('line', '标注')
  assert.equal(session.click(0, 0).done, false)
  const result = session.click(10, 5)
  assert.deepEqual(result.entities, [{ kind: 'line', layer: '标注', points: [0, 0, 10, 5] }])
  assert.equal(session.started, false, '完成后应重置')
})

test('工具·圆：圆心 + 半径点算半径', () => {
  const session = createToolSession('circle', '柱')
  session.click(10, 10)
  const result = session.click(13, 14)
  assert.equal(result.entities.length, 1)
  const [cx, cy, r] = result.entities[0].points
  assert.equal(cx, 10)
  assert.equal(cy, 10)
  assert.ok(Math.abs(r - 5) < 1e-9)
})

test('工具·圆：半径为零不生成图元并说明原因', () => {
  const session = createToolSession('circle', '柱')
  session.click(1, 1)
  const result = session.click(1, 1)
  assert.equal(result.entities.length, 0)
  assert.match(result.discardedReason, /构不成有效图形/)
})

test('工具·圆弧：三点弧（起点 → 弧上点 → 终点）', () => {
  const session = createToolSession('arc', '梁')
  session.click(-1, 0)
  session.click(0, 1) // 弧上一点
  const result = session.click(1, 0) // 终点
  assert.equal(result.entities.length, 1)
  const [cx, cy, r] = result.entities[0].points
  assert.ok(Math.abs(cx) < 1e-9)
  assert.ok(Math.abs(cy) < 1e-9)
  assert.ok(Math.abs(r - 1) < 1e-9)
})

test('工具·圆弧：三点共线不生成图元', () => {
  const session = createToolSession('arc', '梁')
  session.click(0, 0)
  session.click(1, 1)
  const result = session.click(2, 2)
  assert.equal(result.entities.length, 0)
  assert.ok(result.discardedReason)
})

test('工具·矩形：对角两点落成四条闭合线段', () => {
  const session = createToolSession('rectangle', '梁')
  session.click(0, 0)
  const result = session.click(10, 4)
  assert.equal(result.entities.length, 4)
  assert.ok(result.entities.every((entity) => entity.kind === 'line'))

  // 首尾相接，构成闭合回路
  const segments = result.entities.map((entity) => entity.points)
  for (let i = 0; i < 4; i++) {
    const next = segments[(i + 1) % 4]
    assert.equal(segments[i][2], next[0], `第 ${i} 段终点应接下一段起点`)
    assert.equal(segments[i][3], next[1])
  }
})

test('工具·矩形：退化成线或点时不生成图元', () => {
  const session = createToolSession('rectangle', '梁')
  session.click(0, 0)
  const result = session.click(0, 5)
  assert.equal(result.entities.length, 0)
})

test('工具·多段线：连续点击不结束，finish 才出图元', () => {
  const session = createToolSession('polyline', '梁')
  assert.equal(session.click(0, 0).done, false)
  assert.equal(session.click(5, 0).done, false)
  assert.equal(session.click(5, 5).done, false)

  const result = session.finish()
  assert.equal(result.entities.length, 1)
  assert.equal(result.entities[0].kind, 'polyline')
  assert.deepEqual(result.entities[0].points, [0, 0, 5, 0, 5, 5])
})

test('工具·多段线：只有一个点时 finish 不生成图元', () => {
  const session = createToolSession('polyline', '梁')
  session.click(1, 1)
  const result = session.finish()
  assert.equal(result.entities.length, 0)
  assert.match(result.discardedReason, /至少要两个点/)
})

test('工具：cancel 清空已收集的点', () => {
  const session = createToolSession('line', '梁')
  session.click(1, 1)
  assert.equal(session.started, true)
  session.cancel()
  assert.equal(session.started, false)
})

test('工具：预览随已有点与光标变化', () => {
  const line = createToolSession('line', '梁')
  assert.deepEqual(line.preview(1, 1), [], '未开始时无预览')
  line.click(0, 0)
  assert.deepEqual(line.preview(10, 0), [{ kind: 'polyline', points: [0, 0, 10, 0] }])

  const circle = createToolSession('circle', '柱')
  circle.click(0, 0)
  const preview = circle.preview(3, 4)
  assert.equal(preview.length, 1)
  assert.ok(Math.abs(preview[0].points[2] - 5) < 1e-9)

  const rectangle = createToolSession('rectangle', '梁')
  rectangle.click(0, 0)
  assert.equal(rectangle.preview(10, 4).length, 4, '矩形预览四段')
})

test('工具·打断：要两个点，且不产出图元（命令型）', () => {
  assert.equal(requiredPoints('break'), 2)
  assert.equal(TOOLS.break.command, true, '打断是命令型工具，视口据此分流')

  const session = createToolSession('break', '梁')
  const first = session.click(0, 0)
  assert.equal(first.done, false)
  assert.deepEqual(first.entities, [])

  const second = session.click(10, 0)
  assert.equal(second.done, true)
  assert.deepEqual(second.entities, [], '打断不生成图元')
  assert.deepEqual(second.points, [[0, 0], [10, 0]], '两个断点原样交回')
  assert.equal(session.started, false, '完成后应重置')
})

test('工具·打断：只点一个断点就回车 = 单点打断', () => {
  const session = createToolSession('break', '梁')
  session.click(3, 4)
  const result = session.finish()
  assert.deepEqual(result.points, [[3, 4]], '单点打断只回第一个点')
  assert.deepEqual(result.entities, [])
  assert.equal(session.started, false)
})

test('工具·打断：没有点时回车不产生任何动作', () => {
  const session = createToolSession('break', '梁')
  const result = session.finish()
  assert.deepEqual(result.entities, [])
  assert.equal(result.points, undefined)
})

test('工具·打断：预览是从第一断点到光标的虚线', () => {
  const session = createToolSession('break', '梁')
  assert.deepEqual(session.preview(5, 5), [], '还没点时不预览')
  session.click(1, 1)
  assert.deepEqual(session.preview(7, 9), [{ kind: 'polyline', points: [1, 1, 7, 9] }])
})

test('工具·修剪：指针型工具，没有点序也不产出图元', () => {
  assert.equal(TOOLS.trim.label, '修剪')
  assert.equal(TOOLS.trim.pointer, true)
  assert.equal(requiredPoints('trim'), 0)
})

test('工具·延伸：指针型工具，没有点序也不产出图元', () => {
  assert.equal(TOOLS.extend.label, '延伸')
  assert.equal(TOOLS.extend.pointer, true)
  assert.equal(requiredPoints('extend'), 0)
})

test('工具·圆角 / 倒角：指针型工具，两次点击选两条线', () => {
  for (const id of ['fillet', 'chamfer']) {
    assert.equal(TOOLS[id].pointer, true)
    assert.equal(requiredPoints(id), 0)
  }
  assert.equal(TOOLS.fillet.label, '圆角')
  assert.equal(TOOLS.chamfer.label, '倒角')
})

test('工具·变换：移动/复制/镜像都是两点命令型工具', () => {
  for (const id of ['move', 'copy', 'mirror']) {
    assert.equal(TOOLS[id].command, true, `${id} 应是命令型工具`)
    assert.equal(requiredPoints(id), 2)
  }
  assert.equal(TOOLS.move.label, '移动')
  assert.equal(TOOLS.copy.label, '复制')
  assert.equal(TOOLS.mirror.label, '镜像')
})

test('工具·旋转 / 缩放：命令型工具，一个要两点、一个只要基点', () => {
  assert.equal(TOOLS.rotate.command, true)
  assert.equal(requiredPoints('rotate'), 2)
  assert.equal(TOOLS.scale.command, true)
  assert.equal(requiredPoints('scale'), 1)
})

test('工具·等分：指针型工具，点图元即放置分点', () => {
  for (const id of ['divide', 'measure']) {
    assert.equal(TOOLS[id].pointer, true)
    assert.equal(requiredPoints(id), 0)
  }
  assert.equal(TOOLS.divide.label, '定数等分')
  assert.equal(TOOLS.measure.label, '定距等分')
})

test('工具 M1 子选项：多段线 [C]闭合/[U]放弃、圆 [D]直径/[R]半径、矩形 [D]尺寸', () => {
  const pl = createToolSession('polyline', '梁')
  pl.click(0, 0)
  pl.click(100, 0)
  pl.click(100, 100)
  assert.deepEqual(pl.toolOptions(), ['c', 'u'])
  assert.equal(pl.setOption('u').handled, true)
  assert.equal(pl.pending.length, 2)
  pl.click(50, 80)
  const closed = pl.setOption('c')
  assert.equal(closed.result?.done, true)
  assert.deepEqual(closed.result?.entities[0].points, [0, 0, 100, 0, 50, 80, 0, 0])

  const circle = createToolSession('circle', '柱')
  circle.click(10, 20)
  assert.deepEqual(circle.toolOptions(), ['d'])
  circle.setOption('d')
  assert.equal(circle.mode, 'diameter')
  const cRes = circle.commitScalar(40)
  assert.equal(cRes?.done, true)
  assert.deepEqual(cRes?.entities[0].points, [10, 20, 20])

  const rect = createToolSession('rectangle', '墙')
  rect.click(5, 5)
  rect.setOption('d')
  assert.equal(rect.mode, 'dimensions')
  const rRes = rect.commitPair(100, 50)
  assert.equal(rRes?.done, true)
  assert.equal(rRes?.entities.length, 4)
  assert.deepEqual(rRes?.entities[0].points, [5, 5, 105, 5])
})
