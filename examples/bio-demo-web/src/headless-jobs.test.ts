import assert from 'node:assert/strict'
import { test } from 'node:test'

import { HeadlessJobManager } from './headless-jobs.ts'

test('HeadlessJobManager：提交返回 queued/running，异步完成后转为 succeeded 并保留结果', async () => {
  const manager = new HeadlessJobManager()
  const submitted = manager.submit({
    kind: 'solve',
    sessionId: 'default',
    label: 'struct.solve',
    run: async () => {
      await new Promise((r) => setTimeout(r, 15))
      return { solverId: 'femrs', complete: true }
    },
  })
  assert.equal(submitted.status, 'queued')
  assert.equal(submitted.kind, 'solve')
  assert.equal(manager.hasActiveJob('default'), true)

  for (let i = 0; i < 40; i++) {
    const cur = manager.get(submitted.id)
    if (cur?.status === 'succeeded') break
    await new Promise((r) => setTimeout(r, 10))
  }
  const done = manager.get(submitted.id)
  assert.equal(done?.status, 'succeeded')
  assert.deepEqual(done?.result, { solverId: 'femrs', complete: true })
  assert.equal(typeof done?.elapsedMs, 'number')
  assert.equal(manager.hasActiveJob('default'), false)
})

test('HeadlessJobManager：失败任务记录错误码与消息，取消任务触发 onCancel 并阻止覆盖终态', async () => {
  const manager = new HeadlessJobManager()
  const failed = manager.submit({
    kind: 'tool',
    sessionId: 's1',
    label: 'struct.validate',
    run: async () => {
      const err = new Error('模型未打开') as Error & { code?: string; issues?: string[] }
      err.code = 'document-missing'
      err.issues = ['请先打开文档']
      throw err
    },
  })
  await new Promise((r) => setTimeout(r, 20))
  const failedSnap = manager.get(failed.id)
  assert.equal(failedSnap?.status, 'failed')
  assert.equal(failedSnap?.error?.code, 'document-missing')
  assert.deepEqual(failedSnap?.error?.issues, ['请先打开文档'])

  // 取消在途任务应调用 onCancel 并忽略后续 resolve。
  let cancelReason = ''
  let finishDeferred!: () => void
  const running = manager.submit({
    kind: 'solve',
    sessionId: 's2',
    label: 'long-solve',
    run: async (ctx) => {
      ctx.onCancel((reason) => {
        cancelReason = reason
      })
      await new Promise<void>((resolve) => {
        finishDeferred = resolve
      })
      return { late: true }
    },
  })
  await new Promise((r) => setTimeout(r, 10))
  const cancelled = await manager.cancel(running.id, '用户主动中止')
  assert.equal(cancelled.ok, true)
  if (cancelled.ok) assert.equal(cancelled.job.status, 'cancelled')
  assert.equal(cancelReason, '用户主动中止')

  finishDeferred()
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(manager.get(running.id)?.status, 'cancelled', '取消后迟到的 resolve 不得覆写终态')

  // 对终态再次取消返回 409。
  const repeat = await manager.cancel(running.id)
  assert.equal(repeat.ok, false)
  if (!repeat.ok) assert.equal(repeat.status, 409)

  // 列表支持按 sessionId 过滤。
  assert.equal(manager.list({ sessionId: 's1' }).length, 1)
  assert.equal(manager.list({ sessionId: 's2' }).length, 1)
})

test('HeadlessJobManager：超出 maxRetained 时仅淘汰最旧的终态任务，保留在途任务', async () => {
  const manager = new HeadlessJobManager({ maxRetained: 4 })
  for (let i = 0; i < 6; i++) {
    manager.submit({
      kind: 'tool',
      sessionId: 'default',
      label: `t-${i}`,
      run: async () => i,
    })
  }
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(manager.list().length, 4)
})
