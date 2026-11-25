/**
 * 在飞去重（`src/in-flight.ts`）的契约测试。
 *
 * 要钉住两件事，而且必须用**计数器**而不是耗时：
 *
 *  1. **并发**两次同一 key 只构建一次（共享结果）；
 *  2. **串行**两次仍然各构建一次——去重不是缓存，编辑后不会读到旧几何。
 *
 * 另外覆盖：不同 key 不互相干扰、构建抛错时所有等待者都失败且条目被删除
 * （下一次能重新构建）、默认合并窗口下并发也生效。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createInFlight } from './in-flight.ts'

/** 受控调度器：把"下一轮事件循环"攒起来手动执行，便于精确数构建次数。 */
function controlledDefer() {
  const queue: (() => void)[] = []
  return {
    queue,
    defer: (run: () => void) => {
      queue.push(run)
    },
    flush(): void {
      const tasks = queue.splice(0, queue.length)
      for (const task of tasks) task()
    },
  }
}

test('in-flight：并发两次同一 key 只构建一次，返回值是同一份', async () => {
  const defer = controlledDefer()
  let builds = 0
  const run = createInFlight((key: string) => {
    builds += 1
    return { key, value: builds }
  }, defer.defer)

  const first = run('space-truss')
  const second = run('space-truss')
  assert.equal(first, second, '并发调用必须拿到同一个 Promise（不是各自新建）')
  assert.equal(defer.queue.length, 1, '只调度了一次构建')
  assert.equal(builds, 0, '构建推迟到下一轮事件循环，登记期间不构建')

  defer.flush()
  assert.deepEqual(await first, { key: 'space-truss', value: 1 })
  assert.deepEqual(await second, { key: 'space-truss', value: 1 })
  assert.equal(builds, 1)
})

test('in-flight：串行两次（第一次已完成后）各构建一次，不缓存结果', async () => {
  const defer = controlledDefer()
  let builds = 0
  const run = createInFlight((key: string) => {
    builds += 1
    return `${key}#${builds}`
  }, defer.defer)

  const first = run('space-truss')
  defer.flush()
  assert.equal(await first, 'space-truss#1')

  const second = run('space-truss')
  assert.equal(defer.queue.length, 1, '完成后的下一次请求要重新调度构建')
  defer.flush()
  assert.equal(await second, 'space-truss#2', '第二次必须重新构建（不是缓存命中）')
  assert.equal(builds, 2)
})

test('in-flight：不同 key 各自构建，互不复用', async () => {
  const defer = controlledDefer()
  const keys: string[] = []
  const run = createInFlight((key: string) => {
    keys.push(key)
    return key.toUpperCase()
  }, defer.defer)

  const a = run('portal-frame')
  const b = run('space-truss')
  assert.equal(defer.queue.length, 2, '两个 key 各调度一次')
  defer.flush()
  assert.deepEqual([await a, await b], ['PORTAL-FRAME', 'SPACE-TRUSS'])
  assert.deepEqual(keys, ['portal-frame', 'space-truss'])
})

test('in-flight：构建抛错时所有等待者都失败，条目删除后可以重试', async () => {
  const defer = controlledDefer()
  let builds = 0
  const run = createInFlight((key: string) => {
    builds += 1
    if (builds === 1) throw new Error('派生失败')
    return `${key} ok`
  }, defer.defer)

  const first = run('space-truss')
  const second = run('space-truss')
  defer.flush()
  await assert.rejects(first, /派生失败/)
  await assert.rejects(second, /派生失败/)
  assert.equal(builds, 1, '失败的那次也只构建一次')

  // 失败不能把 key 永久"卡死"：下一次请求必须重新尝试。
  const retry = run('space-truss')
  assert.equal(defer.queue.length, 1)
  defer.flush()
  assert.equal(await retry, 'space-truss ok')
  assert.equal(builds, 2)
})

test('in-flight：默认合并窗口下，同一批并发请求只构建一次', async () => {
  let builds = 0
  const run = createInFlight((key: string) => {
    builds += 1
    return key
  })

  const results = await Promise.all([run('space-truss'), run('space-truss'), run('space-truss')])
  assert.deepEqual(results, ['space-truss', 'space-truss', 'space-truss'])
  assert.equal(builds, 1)
})
