import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoTransformPromptSession } from '../geo-transform-prompt.js'

function makeHarness(overrides = {}) {
  const calls = []
  const prompts = []
  const previews = []
  const drawFlags = []
  const notices = []

  const session = createGeoTransformPromptSession({
    getCPlane: () => ({
      origin: [0, 0, 0],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      normal: [0, 0, 1],
    }),
    resolveTargets: () => ({ ids: ['ln-1'], center: [1, 2, 0] }),
    applyTransformOp: async (ids, op) => {
      calls.push({ type: 'transform', ids, op })
      return { ok: true, ids }
    },
    applyCopy: async (ids, delta) => {
      calls.push({ type: 'copy', ids, delta })
      return { ok: true, ids: ['ln-2'] }
    },
    applyMirror: async (ids, plane, mode) => {
      calls.push({ type: 'mirror', ids, plane, mode })
      return { ok: true, ids }
    },
    applyArray: async (ids, values) => {
      calls.push({ type: 'array', ids, values })
      return { ok: true, ids }
    },
    setDrawActive: (on) => drawFlags.push(on),
    setPreview: (p) => previews.push(p),
    setPrompt: (p) => prompts.push(p),
    clearPrompt: () => prompts.push(null),
    notify: (message, kind) => notices.push({ message, kind }),
    ...overrides,
  })
  return { session, calls, prompts, previews, drawFlags, notices }
}

test('move：基点拾取 + @相对坐标第二点提交，Esc 零写入取消', async () => {
  const h = makeHarness()
  const started = h.session.start('move')
  assert.equal(started.ok, true)
  assert.equal(h.session.isActive(), true)
  assert.equal(h.drawFlags.at(-1), true)

  // Step 1：视口拾取基点 (2, 3, 0)
  await h.session.pickPoint([2, 3, 0])
  assert.equal(h.session.state().stepId, 'target')

  // 鼠标悬停预览橡皮筋
  h.session.pickMove([5, 3, 0])
  assert.deepEqual(h.previews.at(-1)?.paths, [
    [
      [2, 3, 0],
      [5, 3, 0],
    ],
  ])

  // Step 2：键入相对坐标 @4,-1,2
  const res = await h.session.submitInput('@4,-1,2')
  assert.equal(res.ok, true)
  assert.equal(h.session.isActive(), false)
  assert.equal(h.drawFlags.at(-1), false)
  assert.deepEqual(h.calls, [
    { type: 'transform', ids: ['ln-1'], op: { kind: 'move', delta: [4, -1, 2] } },
  ])
})

test('copy：零距离原地报错且会话保持，合法距离沿光标方向复制', async () => {
  const h = makeHarness()
  h.session.start('copy')
  await h.session.submitInput('') // Enter 默认包围盒中心 (1,2,0)
  assert.equal(h.session.state().stepId, 'target')

  // 0 距离原地报错，会话继续保持
  const bad = await h.session.submitInput('0')
  assert.equal(bad.ok, false)
  assert.equal(h.session.isActive(), true)

  // 沿 +Y 方向光标输入距离 5
  h.session.pickMove([1, 10, 0])
  const ok = await h.session.submitInput('5')
  assert.equal(ok.ok, true)
  assert.deepEqual(h.calls, [{ type: 'copy', ids: ['ln-1'], delta: [0, 5, 0] }])
})

test('rotate / scale：支持旋转轴切换、默认值 Enter 与 Esc 零写入', async () => {
  const h = makeHarness()
  h.session.start('rotate')
  await h.session.submitInput('') // 默认中心 [1,2,0]
  await h.session.submitInput('axis=x')
  assert.equal(h.session.state().values.axisKey, 'x')
  await h.session.submitInput('45')
  assert.equal(h.calls[0].op.kind, 'rotate')
  assert.deepEqual(h.calls[0].op.axis, [1, 0, 0])
  assert.ok(Math.abs(h.calls[0].op.angle - Math.PI / 4) < 1e-12)

  // Scale：输入 <= 0 原地报错；Esc 取消不触发调用
  h.session.start('scale')
  await h.session.submitInput('0,0,0')
  const neg = await h.session.submitInput('-2')
  assert.equal(neg.ok, false)
  assert.equal(h.session.isActive(), true)
  h.session.cancel()
  assert.equal(h.session.isActive(), false)
  assert.equal(h.calls.length, 1)
})

test('mirror：支持两点定对称面与预设平面，支持 Copy 开关', async () => {
  const h = makeHarness()
  h.session.start('mirror')
  await h.session.submitInput('copy') // Copy -> move
  assert.equal(h.session.state().values.mirrorMode, 'move')
  await h.session.pickPoint([0, 0, 0])
  await h.session.pickPoint([0, 5, 0])
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].mode, 'move')
  assert.deepEqual(h.calls[0].plane.origin, [0, 0, 0])
  assert.deepEqual(h.calls[0].plane.normal, [1, 0, 0])
})

test('array：矩形逐步确认 & 环形模式切换', async () => {
  const h = makeHarness()
  h.session.start('array')
  await h.session.submitInput('') // rect
  await h.session.submitInput('2') // nx=2
  await h.session.submitInput('3') // ny=3
  await h.session.submitInput('') // nz=1
  await h.session.submitInput('1.5') // dx
  await h.session.submitInput('2.5') // dy
  await h.session.submitInput('') // dz=2 -> commit
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].values, {
    mode: 'rect',
    countX: 2,
    countY: 3,
    countZ: 1,
    spacingX: 1.5,
    spacingY: 2.5,
    spacingZ: 2,
  })

  // 环形阵列
  h.session.start('array')
  await h.session.submitInput('ring')
  await h.session.submitInput('0,0,0')
  await h.session.submitInput('8')
  await h.session.submitInput('180')
  assert.equal(h.calls.length, 2)
  assert.equal(h.calls[1].values.mode, 'ring')
  assert.equal(h.calls[1].values.count, 8)
  assert.equal(h.calls[1].values.angle, 180)
})
