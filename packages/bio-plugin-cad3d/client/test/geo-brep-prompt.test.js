import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoBrepPromptSession } from '../geo-brep-prompt.js'

function makeHarness(overrides = {}) {
  const ops = []
  const prompts = []
  let state = {
    kernel: { ready: true, message: '' },
    busy: false,
    bodies: [
      { bodyId: 'body-1', faceCount: 6 },
      { bodyId: 'body-2', faceCount: 6 },
    ],
  }
  let selection = { bodyIds: [], faceIds: [], thickenTarget: null }

  const session = createGeoBrepPromptSession({
    getState: () => state,
    getSelection: () => selection,
    runBrepOperation: async (req) => {
      ops.push(req)
      return { ok: true, brepId: 'brep-1' }
    },
    setPrompt: (p) => prompts.push(p),
    clearPrompt: () => prompts.push(null),
    ...overrides,
  })

  return {
    session,
    ops,
    prompts,
    setState: (next) => {
      state = { ...state, ...next }
    },
    setSelection: (next) => {
      selection = { ...selection, ...next }
    },
  }
}

test('fillet：无预选时进入拾取实体阶段，再命令行输入半径提交', async () => {
  const h = makeHarness()
  const started = h.session.start('fillet')
  assert.equal(started.ok, true)
  assert.equal(started.stage, 'select')

  // 拾取实体
  assert.equal(h.session.pickBody({ bodyId: 'body-1' }), true)
  assert.equal(h.session.state().stage, 'param')

  // 非法负数原地报错保持会话
  const bad = await h.session.submitInput('-0.2')
  assert.equal(bad.ok, false)
  assert.equal(h.session.isActive(), true)

  // 合法正数执行
  const ok = await h.session.submitInput('0.25')
  assert.equal(ok.ok, true)
  assert.equal(h.session.isActive(), false)
  assert.deepEqual(h.ops, [{ kind: 'fillet', bodyId: 'body-1', radius: 0.25 }])
})

test('shell：预选直接进参数，支持连续拾取开口面与默认壁厚执行', async () => {
  const h = makeHarness()
  h.setSelection({ bodyIds: ['body-1'], faceIds: [] })
  const started = h.session.start('shell')
  assert.equal(started.stage, 'param')

  // 第 1 步开口面：点击面 0 和面 3，再 Enter 进壁厚步骤
  assert.equal(h.session.pickBody({ bodyId: 'body-1', faceId: 0 }), true)
  assert.equal(h.session.pickBody({ bodyId: 'body-1', faceId: 3 }), true)
  await h.session.submitInput('')
  assert.equal(h.session.state().stepId, 'thickness')

  // 第 2 步壁厚：Enter 接受默认 0.05
  await h.session.submitInput('')
  assert.deepEqual(h.ops, [
    { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [0, 3] },
  ])
})

test('section：双实体顺序拾取与 swap，Esc 零写入取消', async () => {
  const h = makeHarness()
  h.session.start('section')
  h.session.pickBody({ bodyId: 'body-1' })
  assert.equal(h.session.state().stage, 'select')
  // 重复点击同一实体拒绝
  h.session.pickBody({ bodyId: 'body-1' })
  assert.equal(h.session.state().stage, 'select')

  h.session.pickBody({ bodyId: 'body-2' })
  assert.equal(h.session.state().stage, 'param')
  await h.session.submitInput('swap')
  await h.session.submitInput('')
  assert.deepEqual(h.ops, [{ kind: 'section', bodyId: 'body-2', otherBodyId: 'body-1' }])

  h.session.start('offset')
  h.session.cancel()
  assert.equal(h.session.isActive(), false)
  assert.equal(h.ops.length, 1)
})
