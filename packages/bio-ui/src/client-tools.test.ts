/**
 * 客户端工具注册表：注册 / 注销 / 重名 / 调用 / 订阅。
 *
 * 这一层是 AI 与插件之间唯一的契约，所以用例只钉**契约**：
 * 名字合法性、结果归一化（普通值 / 完整 outcome / 抛错）、确认闸门、
 * 注销幂等。不测某个具体插件。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createClientToolRegistry } from './client-tools.ts'
import type { ClientToolDescriptor } from './client-tools.ts'

/** 一条最小工具；`overrides` 覆盖单个字段。 */
function tool(overrides: Partial<ClientToolDescriptor> = {}): ClientToolDescriptor {
  return {
    name: 'cad.echo',
    namespace: 'cad',
    title: 'cad.echo',
    description: '回显参数',
    parameters: {
      text: { type: 'string', description: '要回显的文本' },
    },
    impact: 'read',
    handler: (args) => ({ echoed: args['text'] ?? null }),
    ...overrides,
  }
}

test('注册表：register 返回注销函数，list 按登记顺序', () => {
  const registry = createClientToolRegistry()
  const offA = registry.register(tool())
  registry.register(tool({ name: 'cad.second', title: 'cad.second' }))

  assert.deepEqual(
    registry.list().map((entry) => entry.name),
    ['cad.echo', 'cad.second'],
  )
  assert.equal(registry.get('cad.echo')?.description, '回显参数')

  offA()
  assert.deepEqual(
    registry.list().map((entry) => entry.name),
    ['cad.second'],
  )
})

test('注册表：重名直接抛错（同一张表不允许两个实现）', () => {
  const registry = createClientToolRegistry()
  registry.register(tool())
  assert.throws(() => registry.register(tool()), /工具重名：cad\.echo/)
})

test('注册表：名字必须带 namespace 前缀，非法字段报可操作错误', () => {
  const registry = createClientToolRegistry()
  assert.throws(() => registry.register(tool({ name: 'echo' })), /应以 cad\. 开头/)
  assert.throws(() => registry.register(tool({ namespace: '' })), /缺少 namespace/)
  assert.throws(() => registry.register(tool({ title: '' })), /缺少 title/)
  assert.throws(
    () => registry.register(tool({ impact: 'sometimes' as never })),
    /impact 非法/,
  )
  assert.throws(() => registry.register(tool({ handler: null as never })), /缺少 handler/)
})

test('注册表：重复注销是幂等的，不会误删后来登记的同名工具', () => {
  const registry = createClientToolRegistry()
  const first = tool()
  const off = registry.register(first)
  off()
  off()
  const second = tool({ description: '新实现' })
  registry.register(second)
  off()
  assert.equal(registry.get('cad.echo')?.description, '新实现')
})

test('注册表：functions() 把参数表投影成 JSON Schema', () => {
  const registry = createClientToolRegistry()
  registry.register(tool())

  const fn = registry.functions()[0]
  assert.equal(fn?.name, 'cad.echo')
  assert.equal(fn?.description, '回显参数')
  assert.equal(fn?.parameters.type, 'object')
  assert.deepEqual(Object.keys(fn?.parameters.properties ?? {}), ['text'])
  assert.deepEqual(fn?.parameters.required ?? [], [])
})

test('调用：handler 返回普通值 → 归一成 {ok:true,value,content}', async () => {
  const registry = createClientToolRegistry()
  registry.register(tool())

  const outcome = await registry.call('cad.echo', { text: '你好' })
  assert.equal(outcome.ok, true)
  if (outcome.ok) {
    assert.deepEqual(outcome.value, { echoed: '你好' })
    assert.equal(outcome.content[0]?.type, 'text')
    assert.match(outcome.content[0]?.text ?? '', /你好/)
  }
})

test('调用：handler 返回完整 outcome 时原样透传（保留 issues / 确认语义）', async () => {
  const registry = createClientToolRegistry()
  registry.register(
    tool({
      name: 'cad.reject',
      title: 'cad.reject',
      handler: () => ({ ok: false, error: '参数不合法', issues: ['dx 必须是数'] }),
    }),
  )

  const outcome = await registry.call('cad.reject', {})
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(outcome.error, '参数不合法')
    assert.deepEqual(outcome.issues, ['dx 必须是数'])
  }
})

test('调用：不可恢复操作未确认时不执行，确认后才执行', async () => {
  const registry = createClientToolRegistry()
  let executed = 0
  registry.register(
    tool({
      name: 'cad.export',
      title: 'cad.export',
      impact: 'irreversible',
      handler: () => {
        executed += 1
        return '已导出'
      },
    }),
  )

  const denied = await registry.call('cad.export', {})
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.requiresConfirmation, true)
    assert.equal(denied.impact, 'irreversible')
  }
  assert.equal(executed, 0)

  const allowed = await registry.call('cad.export', {}, { confirmed: true })
  assert.equal(allowed.ok, true)
  assert.equal(executed, 1)
})

test('调用：可逆操作直接执行（确认由 AI 循环的提案负责，不在注册层重复问）', async () => {
  const registry = createClientToolRegistry()
  registry.register(tool({ impact: 'reversible', handler: () => '移动完成' }))
  const outcome = await registry.call('cad.echo', {})
  assert.equal(outcome.ok, true)
})

test('调用：未知工具 / 飞对象参数 / handler 抛错都返回 {ok:false}，不抛异常', async () => {
  const registry = createClientToolRegistry()

  const unknown = await registry.call('cad.nope', {})
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.match(unknown.error, /工具不存在：cad\.nope/)

  registry.register(tool())
  const badArgs = await registry.call('cad.echo', 'not-an-object')
  assert.equal(badArgs.ok, false)

  registry.register(
    tool({
      name: 'cad.boom',
      title: 'cad.boom',
      handler: () => {
        throw new Error('编辑器炸了')
      },
    }),
  )
  const thrown = await registry.call('cad.boom', {})
  assert.equal(thrown.ok, false)
  if (!thrown.ok) assert.equal(thrown.error, '编辑器炸了')
})

test('订阅：注册/注销/disposeAll 都通知，退订后不再收到', async () => {
  const registry = createClientToolRegistry()
  let notifications = 0
  const off = registry.subscribe(() => {
    notifications += 1
  })

  const dispose = registry.register(tool())
  assert.equal(notifications, 1)
  dispose()
  assert.equal(notifications, 2)

  off()
  registry.register(tool({ name: 'cad.after', title: 'cad.after' }))
  assert.equal(notifications, 2)

  registry.disposeAll()
  assert.deepEqual(registry.list(), [])
})
