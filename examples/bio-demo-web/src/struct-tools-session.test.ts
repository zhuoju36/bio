/**
 * **模型锁 AI 工具**（`struct.set_model_lock` / `struct.unlock_model`）的契约测试。
 *
 * 这些用例锁的是**用户/模型能看到**的行为：
 *  - 两个工具都是 `irreversible`：没有 `confirmed:true` 时 `runTool` 一次都不执行；
 *  - 锁定写的是**宿主注入的唯一入口**（测试里替身负责写 `DocumentSession`），
 *    工具不自己维护第二份锁态；幂等时 `changed:false` 且不重复调用；
 *  - 解锁沿用界面语义：有可用结果 → **先清结果、再解锁**；清结果失败 → 保持锁定、
 *    结果原样；求解在途 → 直接拒绝（不清结果、不动锁）；
 *  - 没有可用结果（含 stale）时直接解锁，不删任何东西；
 *  - 没有结构工作台能力时给出可操作错误。
 *
 * 用真实 `DocumentSession`（锁态是它的真实语义），结果清空用替身：真实实现要走
 * `resultPersistence`（磁盘 + 内存），那部分由 `result-persistence` 的测试钉住；
 * 这里只测"工具按什么顺序调用、失败时停在哪一步"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { DocumentSession } from './current-document.ts'
import { STRUCT_SESSION_TOOL_NAMES, structSessionTools } from './struct-tools-session.ts'
import type { ClearedResults } from './struct-tools-session.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

interface SessionHarness {
  readonly session: DocumentSession
  readonly tools: readonly ToolDescriptor[]
  /** 注入的 `setLock` 调用记录（true=锁，false=解锁）。 */
  readonly lockCalls: readonly boolean[]
  /** 注入的 `clearResults` 调用次数。 */
  readonly clearCalls: () => number
  /** 各动作的先后顺序（`lock:true` / `lock:false` / `clear`），用于钉住解锁顺序。 */
  readonly order: readonly string[]
}

interface HarnessOptions {
  readonly locked?: boolean
  readonly results?: boolean
  readonly solving?: boolean
  readonly clear?: ClearedResults
  readonly analysis?: 'real' | 'missing'
}

/**
 * 造一套工具 + 真实会话。
 *
 * `results=true` 时替身工作台报告"有可用结果"（`result()` 返回一份文档形状的
 * 对象即可——工具只判 `!== undefined`，不读里面的数值）。
 */
function createHarness(options: HarnessOptions = {}): SessionHarness {
  const session = new DocumentSession()
  if (options.locked === true) session.setLocked(true)

  const lockCalls: boolean[] = []
  const order: string[] = []
  let clearCalls = 0

  const fakeAnalysis = {
    result: () => (options.results === true ? {} : undefined),
    solving: options.solving === true,
  } as unknown as StructAnalysisService

  const tools = structSessionTools({
    analysis: () => (options.analysis === 'missing' ? undefined : fakeAnalysis),
    session: () => session,
    setLock: (locked) => {
      lockCalls.push(locked)
      order.push(locked ? 'lock:true' : 'lock:false')
      return session.setLocked(locked)
    },
    clearResults: async () => {
      clearCalls += 1
      order.push('clear')
      return options.clear ?? { ok: true, cleared: 1 }
    },
    isSolving: () => options.solving === true,
  })

  return {
    session,
    tools,
    lockCalls,
    clearCalls: () => clearCalls,
    order,
  }
}

async function call(
  harness: SessionHarness,
  name: string,
  confirmed = true,
): Promise<
  { ok: true; value: Record<string, unknown> } | { ok: false; error: string }
> {
  const tool = harness.tools.find((candidate) => candidate.name === name)
  assert.notEqual(tool, undefined, `工具表里应有 ${name}`)
  if (tool === undefined) throw new Error(`缺少工具 ${name}`)
  const outcome = await runTool(tool, {}, { callId: `test-${name}`, caller: 'agent', confirmed })
  if (!outcome.ok) return outcome
  return { ok: true, value: outcome.value as Record<string, unknown> }
}

/* ────────────────────────────── 契约 ────────────────────────────── */

test('契约：两个模型锁工具都是 irreversible，无参数、输出含 note', () => {
  const harness = createHarness()
  assert.deepEqual(
    harness.tools.map((tool) => tool.name),
    [...STRUCT_SESSION_TOOL_NAMES],
  )
  for (const tool of harness.tools) {
    assert.equal(tool.execution, 'server')
    assert.equal(tool.impact, 'irreversible', `${tool.name} 不是文档层 undo，必须要求确认`)
    assert.deepEqual(tool.parameters, {}, `${tool.name} 不需要参数`)
    const schema = tool.output?.schema
    const properties = schema !== undefined && schema.type === 'object' ? schema.properties : {}
    assert.ok('note' in properties, `${tool.name} 输出应声明 note`)
    assert.ok('locked' in properties, `${tool.name} 输出应声明 locked`)
    assert.ok(tool.description.length > 0)
  }
})

test('确认闸门：没有 confirmed:true 时锁定/解锁都不执行、锁态不变', async () => {
  const harness = createHarness()
  const lock = await call(harness, 'struct.set_model_lock', false)
  assert.equal(lock.ok, false)
  if (!lock.ok) assert.match(lock.error, /不可恢复|需要用户确认/u)
  assert.equal(harness.session.locked, false)
  assert.deepEqual(harness.lockCalls, [], '未确认时一次 setLock 都不能调')

  // 先真锁上，再验证未确认的解锁也被挡在闸门外。
  await call(harness, 'struct.set_model_lock')
  const unlock = await call(harness, 'struct.unlock_model', false)
  assert.equal(unlock.ok, false)
  if (!unlock.ok) assert.match(unlock.error, /不可恢复|需要用户确认/u)
  assert.equal(harness.session.locked, true)
  assert.equal(harness.clearCalls(), 0, '未确认时不能删结果')
})

/* ────────────────────────────── 锁定 ────────────────────────────── */

test('锁定：写宿主入口、返回 locked/changed，重复调用幂等且不重复写', async () => {
  const harness = createHarness()
  const first = await call(harness, 'struct.set_model_lock')
  assert.equal(first.ok, true, first.ok ? '' : first.error)
  if (!first.ok) return
  assert.equal(first.value['locked'], true)
  assert.equal(first.value['changed'], true)
  assert.equal(first.value['cleared'], 0)
  assert.equal(first.value['hadResults'], false)
  assert.equal(harness.session.locked, true)
  assert.deepEqual(harness.lockCalls, [true])

  const again = await call(harness, 'struct.set_model_lock')
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.equal(again.value['changed'], false)
  assert.match(String(again.value['note']), /已经锁定/u)
  assert.deepEqual(harness.lockCalls, [true], '幂等时不重复推锁事件')
})

test('锁定/解锁往返：锁态就是会话里的那一份（工具不自造状态）', async () => {
  const harness = createHarness()
  await call(harness, 'struct.set_model_lock')
  // 锁态就是编辑路由/AI 写工具读的那一份：这里直接读会话，证明工具没有自造状态。
  assert.equal(harness.session.locked, true)
  const unlocked = await call(harness, 'struct.unlock_model')
  assert.equal(unlocked.ok, true, unlocked.ok ? '' : unlocked.error)
  assert.equal(harness.session.locked, false)
})

/* ────────────────────────────── 解锁 ────────────────────────────── */

test('解锁：没有可用结果时直接解锁，不调用清结果', async () => {
  const harness = createHarness({ locked: true })
  const outcome = await call(harness, 'struct.unlock_model')
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  assert.equal(outcome.value['locked'], false)
  assert.equal(outcome.value['changed'], true)
  assert.equal(outcome.value['hadResults'], false)
  assert.equal(outcome.value['cleared'], 0)
  assert.equal(harness.clearCalls(), 0)
  assert.deepEqual(harness.order, ['lock:false'])
  assert.equal(harness.session.locked, false)
})

test('解锁：有可用结果时先清结果、再解锁，并报告删除条数', async () => {
  const harness = createHarness({
    locked: true,
    results: true,
    clear: { ok: true, cleared: 2 },
  })
  const outcome = await call(harness, 'struct.unlock_model')
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  assert.equal(outcome.value['locked'], false)
  assert.equal(outcome.value['changed'], true)
  assert.equal(outcome.value['hadResults'], true)
  assert.equal(outcome.value['cleared'], 2)
  assert.deepEqual(harness.order, ['clear', 'lock:false'], '顺序必须是先删结果、再解锁')
  assert.equal(harness.session.locked, false)
  assert.match(String(outcome.value['note']), /重新 struct\.run/u)
})

test('解锁：清结果失败时保持锁定、结果原样（零写入）', async () => {
  const harness = createHarness({
    locked: true,
    results: true,
    clear: {
      ok: false,
      error: {
        code: 'result-persist-failed',
        message: '删除持久化结果失败：EACCES',
      },
    },
  })
  const outcome = await call(harness, 'struct.unlock_model')
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /result-persist-failed/u)
  assert.match(outcome.error, /仍处于锁定/u)
  assert.equal(harness.session.locked, true, '清结果失败不能解锁')
  assert.deepEqual(harness.order, ['clear'], '失败后不能再调 setLock(false)')
  assert.equal(harness.lockCalls.length, 0)
})

test('解锁：求解进行中直接拒绝（不清结果、不动锁）', async () => {
  const harness = createHarness({ locked: true, results: true, solving: true })
  const outcome = await call(harness, 'struct.unlock_model')
  assert.equal(outcome.ok, false)
  if (outcome.ok) return
  assert.match(outcome.error, /求解正在进行/u)
  assert.equal(harness.clearCalls(), 0)
  assert.deepEqual(harness.lockCalls, [])
  assert.equal(harness.session.locked, true)
})

test('解锁：本来没锁时幂等返回 changed:false，不删结果', async () => {
  const harness = createHarness({ results: true })
  const outcome = await call(harness, 'struct.unlock_model')
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error)
  if (!outcome.ok) return
  assert.equal(outcome.value['locked'], false)
  assert.equal(outcome.value['changed'], false)
  assert.equal(harness.clearCalls(), 0)
  assert.deepEqual(harness.lockCalls, [])
})

test('没有结构工作台能力时，两个工具都给出可操作错误', async () => {
  const harness = createHarness({ analysis: 'missing' })
  for (const name of STRUCT_SESSION_TOOL_NAMES) {
    const outcome = await call(harness, name)
    assert.equal(outcome.ok, false)
    if (!outcome.ok) {
      assert.match(outcome.error, /ctx\.structAnalysis/u)
      assert.match(outcome.error, /struct profile/u)
    }
  }
  assert.deepEqual(harness.lockCalls, [])
})
