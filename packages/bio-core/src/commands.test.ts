import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CommandStack, combineCommands, defineCommand } from './commands.ts'

/** 一个最小的"模型"：只有深度这一个量。 */
function makeModel(initial: number) {
  const state = { depth: initial }
  return {
    state,
    setDepth(value: number) {
      state.depth = value
    },
  }
}

test('命令栈：执行、撤销、重做', () => {
  const model = makeModel(600)
  const stack = new CommandStack()

  stack.run(
    defineCommand('改梁截面', () => {
      model.setDepth(800)
      return () => model.setDepth(600)
    }),
  )

  assert.equal(model.state.depth, 800)
  assert.equal(stack.canUndo, true)
  assert.equal(stack.canRedo, false)

  assert.equal(stack.undo(), true)
  assert.equal(model.state.depth, 600)
  assert.equal(stack.canRedo, true)

  assert.equal(stack.redo(), true)
  assert.equal(model.state.depth, 800)
})

test('命令栈：空栈撤销与重做返回 false', () => {
  const stack = new CommandStack()
  assert.equal(stack.undo(), false)
  assert.equal(stack.redo(), false)
  assert.equal(stack.size, 0)
})

test('命令栈：新命令清空重做栈', () => {
  const model = makeModel(0)
  const stack = new CommandStack()

  stack.run(defineCommand('a', () => { model.setDepth(1); return () => model.setDepth(0) }))
  stack.undo()
  assert.equal(stack.canRedo, true)

  stack.run(defineCommand('b', () => { model.setDepth(2); return () => model.setDepth(0) }))
  assert.equal(stack.canRedo, false)
})

test('命令栈：执行失败时命令不入栈，栈保持原状', () => {
  const model = makeModel(600)
  const stack = new CommandStack()

  stack.run(defineCommand('好的', () => { model.setDepth(700); return () => model.setDepth(600) }))
  assert.equal(stack.size, 1)

  assert.throws(
    () =>
      stack.run(
        defineCommand('坏的', () => {
          throw new Error('boom')
        }),
      ),
    /boom/,
  )

  assert.equal(stack.size, 1, '失败的命令不应入栈')
  assert.equal(model.state.depth, 700)
})

test('组合命令：按逆序撤销', () => {
  const order: string[] = []
  const part = (name: string) =>
    defineCommand(name, () => {
      order.push(`do:${name}`)
      return () => order.push(`undo:${name}`)
    })

  const combined = combineCommands('组合', [part('a'), part('b'), part('c')])

  combined.execute()
  assert.deepEqual(order, ['do:a', 'do:b', 'do:c'])

  combined.revert()
  assert.deepEqual(order.slice(3), ['undo:c', 'undo:b', 'undo:a'], '撤销必须逆序')
})

test('组合命令：中途失败时已执行的部分被回滚', () => {
  const order: string[] = []
  const ok = (name: string) =>
    defineCommand(name, () => {
      order.push(`do:${name}`)
      return () => order.push(`undo:${name}`)
    })
  const bad = defineCommand('bad', () => {
    throw new Error('boom')
  })

  const combined = combineCommands('组合', [ok('a'), ok('b'), bad])

  assert.throws(() => combined.execute(), /boom/)
  assert.deepEqual(order, ['do:a', 'do:b', 'undo:b', 'undo:a'], '失败时应回滚已执行部分')
})

test('组合命令入栈后可整体撤销', () => {
  const model = makeModel(0)
  const stack = new CommandStack()

  stack.run(
    combineCommands('改两个量', [
      defineCommand('深度', () => { model.setDepth(800); return () => model.setDepth(600) }),
      defineCommand('宽度', () => { model.setDepth(400); return () => model.setDepth(600) }),
    ]),
  )

  assert.equal(model.state.depth, 400)
  stack.undo()
  assert.equal(model.state.depth, 600)
})

test('命令栈：clear 清空全部历史', () => {
  const model = makeModel(0)
  const stack = new CommandStack()
  stack.run(defineCommand('a', () => { model.setDepth(1); return () => model.setDepth(0) }))
  stack.undo()

  stack.clear()
  assert.equal(stack.canUndo, false)
  assert.equal(stack.canRedo, false)
  assert.equal(stack.history().length, 0)
})

test('命令栈：history 反映已执行命令（供审计）', () => {
  const model = makeModel(0)
  const stack = new CommandStack()
  stack.run(defineCommand('第一步', () => { model.setDepth(1); return () => model.setDepth(0) }))
  stack.run(defineCommand('第二步', () => { model.setDepth(2); return () => model.setDepth(1) }))

  assert.deepEqual(stack.history().map((c) => c.label), ['第一步', '第二步'])
})
