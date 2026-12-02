import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CommandSessionTransitionError,
  createCommandSession,
} from './index.ts'
import type {
  CommandInputKind,
  CommandSelectionRequest,
  CommandSession,
  CommandSessionState,
  CommandSessionTransition,
} from './index.ts'

function expectTransitionError(
  action: () => void,
  from: CommandSessionState,
  transition: CommandSessionTransition,
): void {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof CommandSessionTransitionError)
    assert.equal(error.from, from)
    assert.equal(error.transition, transition)
    assert.ok(error.allowed.length > 0)
    assert.match(error.message, new RegExp(`「${from}」`))
    return true
  })
}

function started(): CommandSession {
  const session = createCommandSession()
  session.start('cad3d.draw.line', { text: '指定起点', expects: 'point' })
  return session
}

test('会话：初始 idle，快照不可变副本且 revision 从 0 开始', () => {
  const session = createCommandSession()
  const snapshot = session.snapshot()
  assert.equal(snapshot.state, 'idle')
  assert.equal(snapshot.commandId, null)
  assert.equal(snapshot.prompt, null)
  assert.equal(snapshot.selection, null)
  assert.equal(snapshot.message, null)
  assert.equal(snapshot.revision, 0)
})

test('会话：正常路径 idle → prompt → select → prompt → execute → idle', () => {
  const session = createCommandSession()
  const preview = (): void => {}

  const startedSnapshot = session.start('cad3d.draw.line', {
    text: '指定起点',
    expects: 'point',
  })
  assert.equal(startedSnapshot.state, 'prompt')
  assert.equal(startedSnapshot.commandId, 'cad3d.draw.line')
  assert.equal(startedSnapshot.prompt?.text, '指定起点')
  assert.equal(startedSnapshot.prompt?.expects, 'point')
  assert.equal(startedSnapshot.revision, 1)

  const advanced = session.advance({
    text: '指定下一点',
    expects: 'point',
    preview,
  })
  assert.equal(advanced.prompt?.step, 1)
  assert.equal(advanced.prompt?.preview, preview)

  const selecting = session.beginSelection({
    kind: 'subobject',
    min: 1,
    max: 2,
    filter: 'curve',
    prompt: '选择曲线',
  })
  assert.equal(selecting.state, 'select')
  assert.equal(selecting.selection?.kind, 'subobject')
  assert.equal(selecting.selection?.filter, 'curve')
  assert.equal(selecting.prompt?.expects, 'selection')
  assert.equal(selecting.prompt?.text, '选择曲线')

  const next = session.advance({ text: '指定第三点' })
  assert.equal(next.state, 'prompt')
  assert.equal(next.selection, null)
  assert.equal(next.prompt?.step, 2)
  assert.equal(next.prompt?.text, '指定第三点')

  const executing = session.execute()
  assert.equal(executing.state, 'execute')
  assert.equal(executing.prompt?.text, '指定第三点')
  assert.equal(executing.selection, null)

  const done = session.complete('已创建直线。')
  assert.equal(done.state, 'idle')
  assert.equal(done.commandId, null)
  assert.equal(done.prompt, null)
  assert.equal(done.message, '已创建直线。')
  assert.equal(done.revision, 6)
})

test('会话：取消保留 commandId 与原因，dismiss 后原因仍在', () => {
  const session = started()
  session.beginSelection({ kind: 'object', min: 1, max: 1, filter: null, prompt: '' })
  const cancelled = session.cancel('用户中断选择。')
  assert.equal(cancelled.state, 'cancel')
  assert.equal(cancelled.commandId, 'cad3d.draw.line')
  assert.equal(cancelled.prompt, null)
  assert.equal(cancelled.selection, null)
  assert.equal(cancelled.message, '用户中断选择。')

  const dismissed = session.dismiss()
  assert.equal(dismissed.state, 'idle')
  assert.equal(dismissed.commandId, null)
  assert.equal(dismissed.message, '用户中断选择。')
})

test('会话：执行失败回到 idle 并保留可诊断原因', () => {
  const session = started()
  session.execute()
  const failed = session.fail('三维内核未就绪。')
  assert.equal(failed.state, 'idle')
  assert.equal(failed.message, '三维内核未就绪。')
})

test('会话：非法转移抛 CommandSessionTransitionError（带 from/transition/allowed）', () => {
  const idle = createCommandSession()
  expectTransitionError(() => idle.execute(), 'idle', 'execute')
  expectTransitionError(() => idle.advance({ text: 'x' }), 'idle', 'advance')
  expectTransitionError(
    () => idle.beginSelection({ kind: 'object', min: 1, max: 1, filter: null, prompt: '' }),
    'idle',
    'beginSelection',
  )
  expectTransitionError(() => idle.complete(), 'idle', 'complete')
  expectTransitionError(() => idle.fail('x'), 'idle', 'fail')
  expectTransitionError(() => idle.cancel(), 'idle', 'cancel')
  expectTransitionError(() => idle.dismiss(), 'idle', 'dismiss')

  const prompt = started()
  expectTransitionError(() => prompt.start('another'), 'prompt', 'start')
  expectTransitionError(() => prompt.complete(), 'prompt', 'complete')
  expectTransitionError(() => prompt.fail('x'), 'prompt', 'fail')
  expectTransitionError(() => prompt.dismiss(), 'prompt', 'dismiss')

  const select = started()
  select.beginSelection({ kind: 'object', min: 1, max: 1, filter: null, prompt: '' })
  expectTransitionError(() => select.start('another'), 'select', 'start')
  expectTransitionError(
    () => select.beginSelection({ kind: 'object', min: 1, max: 1, filter: null, prompt: '' }),
    'select',
    'beginSelection',
  )

  const execute = started()
  execute.execute()
  expectTransitionError(() => execute.advance({ text: 'x' }), 'execute', 'advance')
  expectTransitionError(() => execute.start('another'), 'execute', 'start')
  expectTransitionError(() => execute.dismiss(), 'execute', 'dismiss')

  const cancel = started()
  cancel.cancel()
  expectTransitionError(() => cancel.execute(), 'cancel', 'execute')
  expectTransitionError(() => cancel.complete(), 'cancel', 'complete')
})

test('会话：start 需要非空 commandId', () => {
  const session = createCommandSession()
  assert.throws(() => session.start('  '), /非空/)
  assert.equal(session.snapshot().state, 'idle')
})

test('会话：畸形提示/选择参数有安全回退，不抛异常', () => {
  const session = createCommandSession()
  const startedSnapshot = session.start('cmd', {
    expects: 'bogus' as CommandInputKind,
    step: -1,
  })
  assert.equal(startedSnapshot.prompt?.expects, 'text')
  assert.equal(startedSnapshot.prompt?.step, 0)
  assert.equal(startedSnapshot.prompt?.text, '')

  const selection = session.beginSelection({
    kind: 'object',
    min: 0,
    max: 0,
    filter: '   ',
    prompt: '',
  } as CommandSelectionRequest)
  assert.equal(selection.selection?.min, 1)
  assert.equal(selection.selection?.max, Number.POSITIVE_INFINITY)
  assert.equal(selection.selection?.filter, null)
  assert.equal(selection.prompt?.text, '')

  const failing = createCommandSession()
  failing.start('cmd')
  failing.execute()
  failing.fail('')
  assert.equal(failing.snapshot().message, '命令执行失败。')
})

test('会话：快照是副本，修改返回值不影响内部状态', () => {
  const session = createCommandSession()
  session.start('cmd', {
    text: '第一步',
    options: [
      {
        id: 'finish',
        label: '完成',
        title: null,
        value: '',
        pressed: false,
        disabled: false,
        reason: null,
      },
    ],
  })
  const snapshot = session.snapshot()
  assert.ok(snapshot.prompt !== null)
  const options = snapshot.prompt.options as unknown as Array<{ label: string }>
  options[0]!.label = '被改掉'
  options.push({ label: '新增' })

  const fresh = session.snapshot()
  assert.equal(fresh.prompt?.options.length, 1)
  assert.equal(fresh.prompt?.options[0]?.label, '完成')
})

test('会话：reset 从任意状态恢复 idle 并清空上下文', () => {
  const session = started()
  session.execute()
  const reset = session.reset()
  assert.equal(reset.state, 'idle')
  assert.equal(reset.commandId, null)
  assert.equal(reset.prompt, null)
  assert.equal(reset.selection, null)
  assert.equal(reset.message, null)
})
