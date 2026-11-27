/**
 * 指令队列测试。
 *
 * 决策点：steer 在 step 边界按顺序注入、followup 在 turn 结束后按顺序发送、
 * 控制命令不入队、编辑/删除/置顶/切模式都只影响队列本身。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCommandQueue, isControlCommand } from '../queue.js'

test('控制命令：停止 / 取消 / 别做了（含语气词与标点）直接 interrupt，不入队', () => {
  for (const text of ['停止', '停下！', '取消', '别做了', '别干了。', 'stop', 'Cancel', ' 停止吧 ']) {
    assert.equal(isControlCommand(text), true, text)
  }
  for (const text of ['停止后继续算', '取消这条荷载', '别做了再算一次', '']) {
    assert.equal(isControlCommand(text), false, text)
  }
})

test('队列：默认 followup；steer 只有 takeSteers 时按顺序取走', () => {
  const changes = []
  const queue = createCommandQueue({ onChange: (items) => changes.push(items.length) })
  queue.enqueue('第一条')
  queue.enqueue('第二条', 'steer')
  queue.enqueue('第三条', 'steer')
  assert.deepEqual(queue.summary(), { total: 3, steer: 2, followup: 1 })
  assert.deepEqual(
    queue.takeSteers().map((item) => item.content),
    ['第二条', '第三条'],
  )
  assert.deepEqual(queue.summary(), { total: 1, steer: 0, followup: 1 })
  assert.deepEqual(queue.takeSteers(), [], '取过一次就空了')
  assert.equal(changes.at(-1), 1)
})

test('队列：followup 按入队顺序逐条取，steer 不抢 followup 的位置', () => {
  const queue = createCommandQueue()
  queue.enqueue('F1')
  queue.enqueue('S1', 'steer')
  queue.enqueue('F2')
  assert.equal(queue.shiftFollowup()?.content, 'F1')
  assert.equal(queue.shiftFollowup()?.content, 'F2')
  assert.equal(queue.shiftFollowup(), null)
  assert.deepEqual(queue.list().map((item) => item.content), ['S1'])
})

test('队列：编辑内容 / 切模式 / 删除 / 置顶都生效，空内容不覆盖', () => {
  const queue = createCommandQueue()
  const first = queue.enqueue('一')
  const second = queue.enqueue('二')
  const third = queue.enqueue('三', 'steer')
  assert.equal(queue.update(first.id, { content: '一改' }), true)
  assert.equal(queue.update(first.id, { content: '   ' }), true, '命中但仍保留原文')
  assert.equal(queue.list()[0].content, '一改')

  queue.setMode(second.id, 'steer')
  assert.equal(queue.list()[1].mode, 'steer')

  queue.moveTop(third.id)
  assert.deepEqual(queue.list().map((item) => item.content), ['三', '一改', '二'])

  assert.equal(queue.remove(second.id), true)
  assert.equal(queue.remove('q-不存在'), false)
  assert.deepEqual(queue.list().map((item) => item.content), ['三', '一改'])
})

test('队列：空文本不入队；clear 后计数归零且只在有内容时通知', () => {
  let calls = 0
  const queue = createCommandQueue({ onChange: () => (calls += 1) })
  assert.equal(queue.enqueue('   '), null)
  assert.equal(queue.enqueue(null), null)
  assert.equal(calls, 0)
  queue.enqueue('x')
  queue.clear()
  queue.clear()
  assert.equal(queue.summary().total, 0)
  assert.equal(calls, 2)
})

test('队列：list 返回拷贝，外部改动不影响内部状态', () => {
  const queue = createCommandQueue()
  queue.enqueue('原文')
  const listed = queue.list()
  listed[0].content = '被改了'
  assert.equal(queue.list()[0].content, '原文')
})
