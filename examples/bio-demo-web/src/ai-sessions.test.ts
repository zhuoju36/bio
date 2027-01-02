import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { AiSessionError, AiSessionStore, createSessionId, isValidProfileId, isValidSessionId } from './ai-sessions.ts'

/**
 * 会话 / 事件日志的测试。
 *
 * 钉住的是"刷新与重启之后还能不能恢复"这条链路：原子落盘、事件游标、
 * 2 MB 裁剪边界、中断判定、停止（abort 在途流但不回滚写）、计划审批状态机。
 */

/** 建一个临时目录 + 存储；返回 dispose 清理。 */
async function withStore(
  options: { maxEventBytes?: number; now?: () => Date } = {},
): Promise<{ store: AiSessionStore; dir: string; dispose: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'bio-ai-sessions-'))
  const store = new AiSessionStore({
    dir,
    warn: () => {},
    ...options,
  })
  await store.load()
  return {
    store,
    dir,
    dispose: async () => {
      await store.flush()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

const validPlan = (goal = '改名') => ({
  goal,
  assumptions: [],
  risks: [],
  tasks: [
    {
      id: 'T1',
      title: '读文档',
      objective: '拿清单',
      dependsOn: [],
      assignee: 'modeler',
      tools: [],
      writes: false,
      acceptance: [],
    },
  ],
  budget: { maxSteps: 5, maxMinutes: 3 },
})

test('会话：创建 → 追加事件 → flush → 新实例加载后事件与游标都还在', async () => {
  const { store, dir, dispose } = await withStore()
  try {
    const snapshot = store.create('s-abcdef123456')
    assert.equal(snapshot.id, 's-abcdef123456')
    assert.equal(snapshot.status, 'idle')

    store.appendClientEvents('s-abcdef123456', [
      { type: 'turn_started', role: 'modeler', data: { turnId: 't1' } },
      { type: 'tool_called', data: { name: 'struct.get_document' } },
      { type: 'turn_finished', role: 'modeler', data: { turnId: 't1' } },
    ])
    store.setMessages('s-abcdef123456', [
      { role: 'user', content: '读文档' },
      { role: 'assistant', content: '好' },
    ])
    await store.flush()
    assert.ok(JSON.parse(await readFile(store.filePath('s-abcdef123456'), 'utf8')))

    const reloaded = new AiSessionStore({ dir, warn: () => {} })
    await reloaded.load()
    const restored = reloaded.get('s-abcdef123456')
    assert.ok(restored)
    assert.equal(restored.messages.length, 2)
    assert.equal(restored.events.cursor, 3)
    assert.equal(restored.events.recent.length, 3)
    assert.equal(restored.lastTurn?.id, 't1')
    assert.equal(restored.status, 'idle')
    assert.equal(restored.interrupted, false)
  } finally {
    await dispose()
  }
})

test('会话快照：保留 user 图片附件引用，畸形附件忽略而不丢消息', async () => {
  const { store, dir, dispose } = await withStore()
  try {
    const id = 's-images123456'
    store.create(id)
    const imageId = `${'a'.repeat(64)}.png`
    const attachment = {
      id: imageId,
      mime: 'image/png',
      name: 'shot.png',
      size: 123,
      width: 640,
      height: 480,
    }
    const snapshot = store.setMessages(id, [
      { role: 'user', content: '', attachments: [attachment] },
      { role: 'assistant', content: '看到了' },
      { role: 'user', content: '畸形附件也不丢消息', attachments: [{ id: 'bad' }] },
      { role: 'assistant', content: 'ok', attachments: [attachment] },
    ])
    await store.flush()

    const reloaded = new AiSessionStore({ dir, warn: () => {} })
    await reloaded.load()
    const restored = reloaded.get(id)
    assert.ok(restored)
    assert.deepEqual(restored.messages[0], {
      role: 'user',
      content: '',
      attachments: [attachment],
    })
    assert.equal(restored.messages[1]?.attachments, undefined)
    assert.deepEqual(restored.messages[2], {
      role: 'user',
      content: '畸形附件也不丢消息',
    })
    assert.equal(restored.messages[3]?.attachments, undefined, 'assistant 消息不保留附件')
    assert.deepEqual(snapshot.messages, restored.messages)
  } finally {
    await dispose()
  }
})

test('会话：rules_applied 投影到快照 lastRules（每 turn {id,version,sha256} 可读）', async () => {
  const { store, dir, dispose } = await withStore()
  try {
    store.create('s-rules123456')
    store.appendClientEvents('s-rules123456', [
      { type: 'turn_started', data: { turnId: 'turn-1' } },
      {
        type: 'rules_applied',
        data: {
          turnId: 'turn-1',
          profile: 'struct',
          rules: [
            { id: 'common', version: '1', sha256: 'a'.repeat(64) },
            { id: 'struct', version: '2', sha256: 'b'.repeat(64) },
          ],
          truncated: ['struct'],
          omitted: [],
          chars: 1200,
        },
      },
    ])
    const snapshot = store.get('s-rules123456')
    assert.ok(snapshot)
    assert.equal(snapshot.lastRules?.profile, 'struct')
    assert.deepEqual(
      snapshot.lastRules?.rules.map((rule) => [rule.id, rule.version]),
      [
        ['common', '1'],
        ['struct', '2'],
      ],
    )
    assert.deepEqual(snapshot.lastRules?.truncated, ['struct'])
    assert.equal(snapshot.lastRules?.chars, 1200)
    await store.flush()

    // 落盘 → 新实例恢复：规则记录不能只活在内存里。
    const reloaded = new AiSessionStore({ dir, warn: () => {} })
    await reloaded.load()
    assert.deepEqual(
      reloaded.get('s-rules123456')?.lastRules?.rules.map((rule) => rule.id),
      ['common', 'struct'],
    )
  } finally {
    await dispose()
  }
})

test('会话：上次 turn 没结束（刷新/重启）→ interrupted=true，消息仍可恢复', async () => {
  const { store, dir, dispose } = await withStore()
  try {
    store.create('s-interrupted1')
    store.setMessages('s-interrupted1', [{ role: 'user', content: '半截指令' }])
    store.appendClientEvents('s-interrupted1', [
      { type: 'turn_started', role: 'modeler', data: { turnId: 'turn-x' } },
    ])
    await store.flush()

    const reloaded = new AiSessionStore({ dir, warn: () => {} })
    await reloaded.load()
    const snapshot = reloaded.get('s-interrupted1')
    assert.ok(snapshot)
    assert.equal(snapshot.interrupted, true, '有 running turn 但没有在途流 = 上次被中断')
    assert.equal(snapshot.lastTurn?.status, 'running')
    assert.deepEqual(snapshot.messages, [{ role: 'user', content: '半截指令' }])
  } finally {
    await dispose()
  }
})

test('会话：事件 `after` 游标回放；请求早于裁剪边界时 truncated=true', async () => {
  const { store, dispose } = await withStore({ maxEventBytes: 600 })
  try {
    store.create('s-cursor123456')
    for (let index = 0; index < 40; index += 1) {
      store.appendClientEvents('s-cursor123456', [
        { type: 'assistant_delta', data: { text: `第 ${index} 段-${'x'.repeat(20)}` } },
      ])
    }
    const all = store.events('s-cursor123456', 0)
    assert.ok(all.events.length > 0)
    assert.ok(all.trimmedThrough > 0, '超过上限必须裁剪并记录边界')
    assert.equal(all.truncated, true, '从 0 回放已经拿不全')

    const last = all.events.at(-1)?.seq ?? 0
    const afterLast = store.events('s-cursor123456', last)
    assert.equal(afterLast.events.length, 0)
    assert.equal(afterLast.cursor, last)

    const fromTrimmed = store.events('s-cursor123456', all.trimmedThrough)
    assert.equal(fromTrimmed.truncated, false, '从裁剪边界之后回放是完整的')
    assert.equal(fromTrimmed.events[0]?.seq, all.trimmedThrough + 1)
  } finally {
    await dispose()
  }
})

test('会话：停止会 abort 在途流、记 turn_stopped、把运行中的计划置 halted', async () => {
  const { store, dispose } = await withStore()
  try {
    store.create('s-stop1234567')
    const proposed = store.proposePlan('s-stop1234567', validPlan(), [])
    assert.equal(proposed.ok, true)
    assert.equal(store.approvePlan('s-stop1234567', []).ok, true)

    const controller = new AbortController()
    store.registerStream('s-stop1234567', controller)
    store.beginStep('s-stop1234567', 'modeler')
    store.appendClientEvents('s-stop1234567', [
      { type: 'turn_started', role: 'modeler', data: { turnId: 'turn-stop' } },
    ])

    const snapshot = store.stop('s-stop1234567', '用户点了停止')
    assert.equal(controller.signal.aborted, true, '在途 provider 必须被 abort')
    assert.equal(snapshot.lastTurn?.status, 'stopped')
    assert.equal(snapshot.planStatus, 'halted')
    const types = snapshot.events.recent.map((event) => event.type)
    assert.ok(types.includes('turn_stopped'))
    assert.ok(types.includes('step_finished') === false, 'stop 本身不替 step 收尾，由 finally 收敛')
    // 之后 step 的 finally 仍会补 step_finished，runningSteps 归零
    store.finishStep('s-stop1234567', 'modeler', { aborted: true })
    assert.equal(store.get('s-stop1234567')?.status, 'stopped')
  } finally {
    await dispose()
  }
})

test('计划：propose → approve → return（必须给原因）→ resume 的状态机', async () => {
  const { store, dispose } = await withStore()
  try {
    store.create('s-plan1234567')
    const proposed = store.proposePlan('s-plan1234567', validPlan(), [])
    assert.equal(proposed.ok, true)
    if (!proposed.ok) return
    assert.equal(proposed.snapshot.planStatus, 'proposed')
    assert.equal(proposed.snapshot.taskStatus['T1'], undefined, '批准前任务还没有状态')

    const approved = store.approvePlan('s-plan1234567', [])
    assert.equal(approved.ok, true)
    if (!approved.ok) return
    assert.equal(approved.snapshot.planStatus, 'approved')
    assert.equal(approved.snapshot.taskStatus['T1'], 'pending')

    const noReason = store.returnPlan('s-plan1234567', '   ')
    assert.equal(noReason.ok, false, '退回必须给原因')

    store.appendClientEvents('s-plan1234567', [
      { type: 'task_changed', data: { taskId: 'T1', status: 'running' } },
      { type: 'task_changed', data: { planStatus: 'halted', reason: '用户停止' } },
    ])
    const halted = store.get('s-plan1234567')
    assert.equal(halted?.taskStatus['T1'], 'running')
    assert.equal(halted?.planStatus, 'halted')
    assert.equal(halted?.planReason, '用户停止')

    const resumed = store.resumePlan('s-plan1234567')
    assert.equal(resumed.ok, true)
    if (!resumed.ok) return
    assert.equal(resumed.snapshot.planStatus, 'approved')
    assert.equal(resumed.snapshot.taskStatus['T1'], 'pending', '被停止的 running 任务回到 pending')
  } finally {
    await dispose()
  }
})

test('计划：非法计划被拒绝并带回 issues；没有计划时 approve 404', async () => {
  const { store, dispose } = await withStore()
  try {
    store.create('s-planbad12345')
    const before = store.approvePlan('s-planbad12345', [])
    assert.equal(before.ok, false)
    if (!before.ok) assert.equal(before.status, 404)

    const bad = store.proposePlan('s-planbad12345', { goal: '', tasks: [] }, [])
    assert.equal(bad.ok, false)
    if (!bad.ok) {
      assert.equal(bad.status, 400)
      assert.ok((bad.issues?.length ?? 0) >= 2)
    }
  } finally {
    await dispose()
  }
})

test('事件 data：不可序列化的对象折成截断标记，不让一次坏输入炸掉日志', async () => {
  const { store, dispose } = await withStore()
  try {
    store.create('s-data1234567')
    const circular: Record<string, unknown> = {}
    circular['self'] = circular
    const accepted = store.appendClientEvents('s-data1234567', [
      { type: 'tool_result', data: circular },
      { type: 'tool_called' },
    ])
    assert.equal(accepted.length, 2)
    assert.deepEqual(accepted[0]?.data, { truncated: true, reason: '事件 data 不是可序列化的 JSON' })
  } finally {
    await dispose()
  }
})

test('会话 id：只用允许字符；createSessionId 可被 pattern 接受；坏 id 抛 invalid-id', async () => {
  const { store, dispose } = await withStore()
  try {
    const id = createSessionId()
    assert.equal(isValidSessionId(id), true)
    assert.equal(isValidSessionId('../evil'), false)
    assert.throws(
      () => store.create('../evil'),
      (error: unknown) => error instanceof AiSessionError && error.code === 'invalid-id',
    )
    assert.equal(store.has(id), false)
    store.create(id)
    assert.equal(store.has(id), true)
  } finally {
    await dispose()
  }
})

test('会话按配置隔离（P273）：id 带配置段，快照与落盘都记住 profileId', async () => {
  assert.equal(isValidProfileId('arch-scheme'), true)
  assert.equal(isValidProfileId('struct'), true)
  assert.equal(isValidProfileId('../evil'), false)
  const structId = createSessionId('struct')
  assert.match(structId, /^s-struct-[0-9a-f]{16}$/)
  assert.equal(isValidSessionId(structId), true)
  assert.equal(createSessionId('arch-scheme').startsWith('s-arch-scheme-'), true)
  assert.equal(createSessionId().startsWith('s-anon-'), true)

  const { store, dispose, dir } = await withStore()
  try {
    const snapshot = store.create(undefined, 'struct')
    assert.equal(snapshot.profileId, 'struct')
    assert.match(snapshot.id, /^s-struct-/)
    store.setMessages(snapshot.id, [{ role: 'user', content: '结构你好' }])
    await store.flush()
    const reloaded = new AiSessionStore({ dir })
    await reloaded.load()
    assert.equal(reloaded.get(snapshot.id)?.profileId, 'struct')
  } finally {
    await dispose()
  }
})

test('会话级模型选择：保存、清除、落盘恢复；畸形选择明确报错', async () => {
  const { store, dispose, dir } = await withStore()
  try {
    const created = store.create('s-modelselect0001')
    assert.equal(created.modelSelection, null, '新会话默认跟随设置')
    const saved = store.setModelSelection('s-modelselect0001', {
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    assert.deepEqual(saved.modelSelection, {
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })

    await store.flush()
    const reloaded = new AiSessionStore({ dir, warn: () => {} })
    await reloaded.load()
    assert.deepEqual(reloaded.get('s-modelselect0001')?.modelSelection, {
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })

    // 旧文件没有 modelSelection 字段时按 null 读取，不影响旧会话。
    const file = store.filePath('s-modelselect0001')
    const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    delete raw['modelSelection']
    await writeFile(file, JSON.stringify(raw), 'utf8')
    const legacy = new AiSessionStore({ dir, warn: () => {} })
    await legacy.load()
    assert.equal(legacy.get('s-modelselect0001')?.modelSelection, null)

    const cleared = reloaded.setModelSelection('s-modelselect0001', null)
    assert.equal(cleared.modelSelection, null)
    for (const bad of [undefined, {}, { provider: 'deepseek' }, { model: 'x' }, 'x']) {
      assert.throws(
        () => reloaded.setModelSelection('s-modelselect0001', bad),
        (error: unknown) => error instanceof AiSessionError && error.code === 'bad-input',
      )
    }
    // `reloaded` 与 dispose 清理的 `store` 不是同一个实例：它的排队落盘必须先
    // 等完，否则删除目录时延迟写入再建临时文件，会触发 ENOTEMPTY。
    await reloaded.flush()
  } finally {
    await dispose()
  }
})
