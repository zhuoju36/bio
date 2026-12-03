/**
 * 端部偏心的局部 ↔ 全局换算。
 *
 * 这些用例锁的不是"函数能跑"，而是**局部系约定**——一旦有人在这里另写一套
 * 轴系（或与服务端 `derive.defaultSectionFrame` 漂移），偏心就会落到另一条轴上，
 * 而界面上看起来仍然"有个数"。所以除了手算期望值，还直接拿服务端的
 * `frameAxes` / `defaultSectionFrame` 做交叉比对。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { frameAxes } from '@building-in-one/bio-struct-analysis'
import { defaultSectionFrame } from '@building-in-one/bio-struct-model'

import {
  globalOffsetToLocal,
  localOffsetToGlobal,
  memberLocalFrame,
  memberLocalOffsets,
} from '../offsets-local.js'
import { v7Fixture } from './fixtures.js'

/**
 * 把旧形状的构件包成一份 v7 文档：v7 的局部系要从 `document.joints` 读坐标。
 * 这是测试夹具换算，不依赖产品迁移函数。
 */
function withDocument(member) {
  const document = v7Fixture({ members: [member] })
  return { document, member: document.members[0] }
}

function close(actual, expected, tolerance = 1e-12, label = '') {
  assert.equal(actual.length, expected.length)
  for (const [index, value] of expected.entries()) {
    assert.ok(
      Math.abs(actual[index] - value) <= tolerance,
      `${label}[${index}] 期望 ${value}，实际 ${actual[index]}`,
    )
  }
}

/* ─────────────────── 三条手算期望（先打印基再断言） ─────────────────── */

test('局部系：水平梁 p1=(0,0,4) p2=(3,0,4), β=0 → 局部 z 是全局 +Z', () => {
  // frameAxes：dx=3,dy=0,dz=0 → e1=(1,0,0)；h=3>1e-12 → e2=(0,1,0)；
  // e3=e1×e2=(0,0,1)。所以 e1=+X、u=+Y、v=+Z（v 就是"截面竖向"）。
  const { document, member } = withDocument({ points: [[0, 0, 4], [3, 0, 4]] })
  const frame = memberLocalFrame(document, member)
  assert.ok(frame)
  close(frame.e1, [1, 0, 0], 0, 'e1')
  close(frame.u, [0, 1, 0], 0, 'u')
  close(frame.v, [0, 0, 1], 0, 'v')

  // 局部 z = −100 mm（向下）→ 全局 (0, 0, −0.1)：v 是 +Z，所以负号沿 −Z。
  close(localOffsetToGlobal([0, 0, -0.1], frame), [0, 0, -0.1], 1e-15, 'global')
  // 反过来读同一个全局值，回到局部 z = −100 mm。
  close(globalOffsetToLocal([0, 0, -0.1], frame), [0, 0, -0.1], 1e-15, 'local')
})

test('局部系：竖向柱 p1=(0,0,0) p2=(0,0,4) → 局部 y 沿全局 +X', () => {
  // dx=dy=0 → h=0，e2 退化为 (1,0,0)；e3=e1×e2=(0,0,1)×(1,0,0)=(0,1,0)。
  // 也就是：竖直柱的"截面横向"是全局 X、"截面竖向"是全局 Y。
  const { document, member } = withDocument({ points: [[0, 0, 0], [0, 0, 4]] })
  const frame = memberLocalFrame(document, member)
  assert.ok(frame)
  close(frame.e1, [0, 0, 1], 0, 'e1')
  close(frame.u, [1, 0, 0], 0, 'u')
  close(frame.v, [0, 1, 0], 0, 'v')

  // 局部 y = +100 mm → 全局 (0.1, 0, 0)（沿 +X）。
  close(localOffsetToGlobal([0, 0.1, 0], frame), [0.1, 0, 0], 1e-15, 'global')
})

test('局部系：水平梁 β=90° → 同一局部输入转到另一条轴', () => {
  // 绕 e1=(1,0,0) 转 +90°：u = e2 转到 e3=+Z，v = e3 转到 −e2=−Y。
  const { document, member } = withDocument({
    points: [[0, 0, 4], [3, 0, 4]],
    beta: Math.PI / 2,
  })
  const frame = memberLocalFrame(document, member)
  assert.ok(frame)
  close(frame.u, [0, 0, 1], 1e-15, 'u')
  close(frame.v, [0, -1, 0], 1e-15, 'v')

  // β=0 时局部 z=−100 mm → 全局 −Z；β=90° 后同一输入 → 全局 +Y。
  close(localOffsetToGlobal([0, 0, -0.1], frame), [0, 0.1, 0], 1e-15, 'β=90 global')
  // 局部 y=+100 mm 也换轴：β=0 时 +Y，β=90° 时 +Z。
  close(localOffsetToGlobal([0, 0.1, 0], frame), [0, 0, 0.1], 1e-15, 'β=90 global y')
})

/* ───────────────────────── 与服务端实现交叉比对 ───────────────────────── */

test('局部系：与 geometry.frameAxes / derive.defaultSectionFrame 逐位一致', () => {
  const cases = [
    { id: 1, points: [[0, 0, 4], [3, 0, 4]] },
    { id: 2, points: [[3, 0, 4], [0, 0, 4]] },
    { id: 3, points: [[0, 0, 0], [0, 0, 4]] },
    { id: 4, points: [[0, 0, 4], [0, 0, 0]] },
    { id: 5, points: [[0, 0, 0], [0, 3, 0]] },
    { id: 6, points: [[0, 0, 0], [3, 4, 0]] },
    { id: 7, points: [[0, 0, 0], [3, 0, 4]] },
    { id: 8, points: [[1, 2, 3], [4, 6, 8]] },
    { id: 9, points: [[0, 0, 0], [0.0000001, 0, 4]] },
  ]
  for (const base of cases) {
    for (const beta of [0, 0.5236, -Math.PI / 2, Math.PI]) {
      const { document, member } = withDocument({ ...base, beta, kind: 'frame' })
      const ours = memberLocalFrame(document, member)
      assert.ok(ours, `构件 ${base.id} β=${beta}：局部系应可算`)
      const axes = frameAxes(base.points[0], base.points[1])
      const server = defaultSectionFrame({ ...base, beta, kind: 'frame' })
      close(ours.e1, axes.e1, 0, `#${base.id} β=${beta} e1`)
      close(ours.u, server.u, 0, `#${base.id} β=${beta} u`)
      close(ours.v, server.v, 0, `#${base.id} β=${beta} v`)
    }
  }
})

/* ───────────────────────────── 往返精度 ───────────────────────────── */

test('局部 → 全局 → 局部：相对误差 < 1e-12（多组构件 × β）', () => {
  const frames = [
    { points: [[0, 0, 4], [3, 0, 4]] },
    { points: [[0, 0, 0], [0, 0, 4]] },
    { points: [[0, 0, 0], [3, 4, 0]], beta: 0.3 },
    { points: [[1, 2, 3], [4, 6, 8]], beta: -1.1 },
  ].map((member) => {
    const wrapped = withDocument(member)
    return memberLocalFrame(wrapped.document, wrapped.member)
  })
  const samples = [
    [0.1, -0.2, 0.3],
    [-1e-4, 5e-5, -2e-3],
    [0, 0, 0],
    [12.5, -3.25, 0.75],
  ]
  for (const frame of frames) {
    assert.ok(frame)
    for (const local of samples) {
      const global = localOffsetToGlobal(local, frame)
      assert.ok(global)
      const back = globalOffsetToLocal(global, frame)
      assert.ok(back)
      const scale = Math.max(1, ...local.map((value) => Math.abs(value)))
      for (const [index, value] of local.entries()) {
        assert.ok(
          Math.abs(back[index] - value) <= 1e-12 * scale,
          `往返[${index}]：${value} → ${back[index]}`,
        )
      }
    }
  }
})

/* ─────────────────── 几何变化后反算：照实给出新值，不折 0 ─────────────────── */

test('构件转向后同一个全局偏移反算成另一组局部值（不是 0）', () => {
  const globalOffsets = { i: [0, 0, -0.1] }
  // 水平梁：全局 −Z 就是局部 −z。
  const horizontalWrap = withDocument({
    points: [[0, 0, 4], [3, 0, 4]],
    offsets: globalOffsets,
  })
  const horizontal = memberLocalOffsets(horizontalWrap.document, horizontalWrap.member)
  assert.deepEqual(horizontal.i.map((value) => Math.round(value * 1e6) / 1e6), [0, 0, -0.1])

  // 同一根构件被改成竖向（全局方向不变，仍是 −Z 的偏移）：局部 x = −0.1。
  // 反算必须照实给出 x=−0.1，而不是把"在新的截面基里没有 z 分量"显示成 0。
  const verticalWrap = withDocument({
    points: [[0, 0, 0], [0, 0, 4]],
    offsets: globalOffsets,
  })
  const vertical = memberLocalOffsets(verticalWrap.document, verticalWrap.member)
  assert.deepEqual(vertical.i.map((value) => Math.round(value * 1e6) / 1e6), [-0.1, 0, 0])
})

/* ───────────────────────────── 退化输入 ───────────────────────────── */

test('局部系：坏几何 / 坏 β 返回 undefined（不猜 0）', () => {
  const frameOf = (member) => {
    const wrapped = withDocument(member)
    return memberLocalFrame(wrapped.document, wrapped.member)
  }
  assert.equal(frameOf({ points: [[0, 0, 0]] }), undefined)
  assert.equal(frameOf({ points: [[0, 0, 0], [0, 0, 0]] }), undefined)
  assert.equal(frameOf({ points: [[0, 0, 0], [0, 0, Number.NaN]] }), undefined)
  assert.equal(frameOf({ points: [[0, 0, 0], [0, 0, 4]], beta: Number.POSITIVE_INFINITY }), undefined)
  const zeroLength = withDocument({
    points: [[0, 0, 0], [0, 0, 0]],
    offsets: { i: [0, 0, 1] },
  })
  assert.equal(memberLocalOffsets(zeroLength.document, zeroLength.member), undefined)
  // 坏 offsets 分量同样不折成 0。
  const badOffsets = withDocument({
    points: [[0, 0, 0], [0, 0, 4]],
    offsets: { i: [0, 0, Number.NaN] },
  })
  assert.equal(memberLocalOffsets(badOffsets.document, badOffsets.member), undefined)
})
