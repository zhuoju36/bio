import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCommandService } from './command-service.ts'
import type { CommandServiceProvider } from './command-service.ts'

/** 一个最小 provider：两条命令、可配置执行结果。 */
function makeProvider(
  overrides: Partial<CommandServiceProvider> = {},
): CommandServiceProvider {
  return {
    id: 'test.provider',
    label: '测试',
    commands: () => [
      { id: 'test.line', title: '直线', aliases: ['l', 'line'], group: 'draw' },
      { id: 'test.circle', title: '圆', aliases: ['c', 'circle'], group: 'draw' },
    ],
    ...overrides,
  }
}

test('命令服务：注册 provider 后命令进入注册表，注销后干净移除', () => {
  const service = createCommandService()
  const seen: string[][] = []
  const offSubscribe = service.subscribeProviders((list) => {
    seen.push(list.map((provider) => provider.id))
  })
  const provider = makeProvider()
  const off = service.registerProvider(provider)

  assert.deepEqual(
    service.providers().map((item) => item.id),
    ['test.provider'],
  )
  assert.deepEqual(seen, [['test.provider']])
  // 补全走注册表：`l` 精确命中别名。
  const first = service.complete('test.provider', 'l')[0]
  assert.equal(typeof first === 'object' ? first.value : first, 'l')
  // 别名查找大小写不敏感。
  assert.equal(service.parse('test.provider', 'L').command?.value ?? '', 'L')

  off()
  assert.deepEqual(service.providers(), [])
  assert.deepEqual(seen.at(-1), [])
  assert.deepEqual(service.complete('test.provider', 'l'), [])
  offSubscribe()
})

test('命令服务：重复 provider / 别名冲突立即报错，且不留下半注册状态', () => {
  const service = createCommandService()
  service.registerProvider(makeProvider())

  assert.throws(
    () => service.registerProvider(makeProvider()),
    /重复注册/u,
  )

  assert.throws(
    () =>
      service.registerProvider(
        makeProvider({
          id: 'test.other',
          commands: () => [{ id: 'test.other.line', title: '别名冲突', aliases: ['line'] }],
        }),
      ),
    /别名/u,
  )
  assert.deepEqual(
    service.providers().map((item) => item.id),
    ['test.provider'],
    '冲突的 provider 不能半注册进列表',
  )
  // 冲突 provider 的命令也不能进注册表。
  assert.equal(service.parse('test.other', 'line').command?.value ?? '', 'line')
})

test('命令服务：parse 合入 provider 扩展，且扩展抛错只跳过该扩展', () => {
  const service = createCommandService()
  service.registerProvider(
    makeProvider({
      parse: (context) =>
        context.command?.value === 'line' ? { point: { x: 100, y: 200 } } : null,
    }),
  )
  const parsed = service.parse('test.provider', 'line 100,200')
  assert.deepEqual(parsed.extensions['test.provider'], { point: { x: 100, y: 200 } })
  assert.equal(parsed.ok, true)

  const broken = createCommandService()
  broken.registerProvider(
    makeProvider({
      parse: () => {
        throw new Error('领域解析 bug')
      },
    }),
  )
  const result = broken.parse('test.provider', 'line')
  assert.equal(result.ok, true, '扩展 bug 不能把整行输入变成解析失败')
  assert.deepEqual(result.extensions, {})
})

test('命令服务：execute 组装请求、维护历史与会话', async () => {
  const service = createCommandService()
  const requests: { commandId: string; text: string; point: unknown }[] = []
  service.registerProvider(
    makeProvider({
      parse: (context) => ({ point: context.positionals[0]?.value ?? null }),
      execute: (request) => {
        requests.push({
          commandId: request.commandId,
          text: request.text,
          point: request.parse.extensions['test.provider'],
        })
        return { ok: true, message: '已执行' }
      },
    }),
  )

  const result = await service.execute('test.provider', 'line 100,200')
  assert.deepEqual(result, { ok: true, message: '已执行' })
  assert.deepEqual(requests, [
    {
      commandId: 'line',
      text: 'line 100,200',
      point: { point: '100,200' },
    },
  ])
  assert.deepEqual(service.history('test.provider').texts(), ['line 100,200'])
  // 执行完回到 idle：二维交互状态仍由视口持有，这里只是记录一次转移。
  assert.equal(service.session('test.provider').state, 'idle')
})

test('命令服务：空输入以 repeat 作为会话 commandId，且不写历史', async () => {
  const service = createCommandService()
  const seen: string[] = []
  service.registerProvider(
    makeProvider({
      execute: (request) => {
        seen.push(request.commandId)
        return { ok: true }
      },
    }),
  )
  await service.execute('test.provider', '')
  assert.deepEqual(seen, ['repeat'])
  assert.deepEqual(service.history('test.provider').texts(), [])
})

test('命令服务：execute 失败/抛错都转成可展示结果，会话回到 idle', async () => {
  const service = createCommandService()
  service.registerProvider(
    makeProvider({
      execute: (request) =>
        request.text === 'bad'
          ? { ok: false, message: '参数非法' }
          : Promise.reject(new Error('内核崩了')),
    }),
  )
  assert.deepEqual(await service.execute('test.provider', 'bad'), {
    ok: false,
    message: '参数非法',
  })
  const thrown = await service.execute('test.provider', 'boom')
  assert.equal(thrown.ok, false)
  assert.match(thrown.message ?? '', /命令执行失败：内核崩了/u)
  assert.equal(service.session('test.provider').state, 'idle')
})

test('命令服务：cancel 转发 provider 并收起会话；没有取消入口也安全', async () => {
  const service = createCommandService()
  let cancelled = 0
  service.registerProvider(
    makeProvider({
      cancel: () => {
        cancelled += 1
        return { ok: true, message: '已取消' }
      },
    }),
  )
  assert.deepEqual(await service.cancel('test.provider'), { ok: true, message: '已取消' })
  assert.equal(cancelled, 1)

  const withoutCancel = createCommandService()
  withoutCancel.registerProvider(makeProvider())
  assert.deepEqual(await withoutCancel.cancel('test.provider'), { ok: true })
})

test('命令服务：补全把注册表候选交给 provider 收窄，坏数据源不影响 dock', () => {
  const service = createCommandService()
  let seenItems: readonly { id: string }[] = []
  service.registerProvider(
    makeProvider({
      completion: (text, items) => {
        seenItems = items ?? []
        return text === 'boom' ? (null as never) : text === 'c' ? [] : ['line', 'l']
      },
    }),
  )
  assert.deepEqual(service.complete('test.provider', 'l'), ['line', 'l'])
  assert.ok(seenItems.length > 0, 'provider 收到注册表候选')
  assert.ok(seenItems.some((item) => item.id === 'test.line'))
  assert.deepEqual(service.complete('test.provider', 'boom'), [])
  assert.deepEqual(service.complete('test.provider', 'c'), [])
})

test('命令服务：历史按 provider 的 context 隔离，去重/容量走命令库', () => {
  const service = createCommandService({ history: { limit: 2 } })
  service.registerProvider(makeProvider({ historyContext: 'cad2d' }))
  service.registerProvider(
    makeProvider({
      id: 'test.provider2',
      commands: () => [{ id: 'test2.only', title: '另一条' }],
      historyContext: 'other',
    }),
  )
  service.history('test.provider').push('line')
  service.history('test.provider').push('line')
  service.history('test.provider').push('circle')
  service.history('test.provider').push('arc')
  assert.deepEqual(service.history('test.provider').texts(), ['circle', 'arc'])
  assert.deepEqual(service.history('test.provider2').texts(), [])
})

test('命令服务：能力声明可撤销；provider 数量变化可订阅', () => {
  const service = createCommandService()
  const counts: number[] = []
  service.subscribeProviders((list) => counts.push(list.length))
  const off = service.declareCapability('bio.command.dock')
  assert.deepEqual(service.capabilities(), ['bio.command.dock'])
  off()
  assert.deepEqual(service.capabilities(), [])

  const offProvider = service.registerProvider(makeProvider())
  assert.deepEqual(counts, [1])
  offProvider()
  assert.deepEqual(counts, [1, 0])
})

test('命令服务：dispose 后拒绝注册，并清空所有 provider', () => {
  const service = createCommandService()
  service.registerProvider(makeProvider())
  service.dispose()
  assert.deepEqual(service.providers(), [])
  assert.throws(() => service.registerProvider(makeProvider()), /已销毁/u)
})

test('命令服务：未知 provider 的调用返回可读结果而不是抛错', async () => {
  const service = createCommandService()
  assert.equal(service.parse('nobody', 'line').ok, true)
  assert.deepEqual(service.complete('nobody', 'line'), [])
  const result = await service.execute('nobody', 'line')
  assert.equal(result.ok, false)
  assert.match(result.message ?? '', /不存在/u)
  const cancelled = await service.cancel('nobody')
  assert.equal(cancelled.ok, false)
})

test('命令服务：help 由注册表条目渲染（id/标题/别名/分组/键位）', () => {
  const service = createCommandService()
  service.registerProvider(
    makeProvider({
      commands: () => [
        {
          id: 'test.line',
          title: '直线',
          aliases: ['l', 'line'],
          group: 'draw',
          meta: { groupLabel: '绘图' },
        },
        {
          id: 'test.circle',
          title: '圆',
          aliases: ['c'],
          group: 'draw',
          meta: { groupLabel: '绘图' },
        },
      ],
    }),
  )
  const all = service.help('test.provider', '')
  assert.match(all, /^命令（共 2 条，输入别名后回车）：/u)
  assert.match(all, /\[绘图\]/u)
  assert.match(all, /l \/ line/u)
  assert.match(all, /test\.line/u)
  assert.match(all, /键位：Enter 执行/u)

  assert.match(service.help('test.provider', 'line'), /直线（test\.line）；别名：l \/ line/u)
  assert.match(service.help('test.provider', 'ir'), /test\.circle/u)
  assert.match(service.help('test.provider', 'zzz'), /没有匹配的命令/u)
})

test('命令服务：provider 的 help 钩子拿到注册表条目与格式化函数，可覆盖领域顺序', () => {
  const service = createCommandService()
  const seen: { ids: string[]; query: string; keymap: string } = {
    ids: [],
    query: '',
    keymap: '',
  }
  service.registerProvider(
    makeProvider({
      help: (context) => {
        seen.ids = context.entries.map((entry) => entry.id)
        seen.query = context.query
        seen.keymap = context.keymap
        return `自定义帮助：${context.query}（${context.entries.length}）`
      },
    }),
  )
  assert.equal(service.help('test.provider', ' li '), '自定义帮助：li（2）')
  assert.deepEqual(seen.ids.toSorted(), ['test.circle', 'test.line'])
  assert.equal(seen.query, 'li')
  assert.match(seen.keymap, /Tab 补全/u)

  // 钩子抛错/返回空串时回退到注册表默认帮助，不把 dock 打崩。
  const broken = createCommandService()
  broken.registerProvider(
    makeProvider({
      help: () => {
        throw new Error('领域帮助 bug')
      },
    }),
  )
  assert.match(broken.help('test.provider', ''), /命令（共 2 条/u)
})

test('命令服务：补全/帮助按 provider 隔离，不串其它 provider 的命令', () => {
  const service = createCommandService()
  service.registerProvider(makeProvider())
  service.registerProvider(
    makeProvider({
      id: 'test.other',
      commands: () => [{ id: 'test.other.circle', title: '圆', aliases: ['q'] }],
    }),
  )
  assert.deepEqual(service.complete('test.other', 'q').map((row) => (typeof row === 'string' ? row : row.id)), [
    'test.other.circle',
  ])
  assert.deepEqual(service.complete('test.other', 'zz'), [])
  assert.doesNotMatch(service.help('test.other', ''), /test\.line/u)
  assert.match(service.help('test.provider', ''), /test\.line/u)
})

test('命令服务：refreshProvider 更新运行期别名（3D 自定义别名）', () => {
  const service = createCommandService()
  let aliases = ['l', 'line']
  service.registerProvider(
    makeProvider({
      commands: () => [
        { id: 'test.line', title: '直线', aliases: [...aliases], group: 'draw' },
      ],
    }),
  )
  assert.deepEqual(service.complete('test.provider', 'my').map((row) => (typeof row === 'string' ? row : row.value)), [])
  aliases = ['l', 'line', 'myline']
  assert.equal(service.refreshProvider('test.provider'), true)
  assert.deepEqual(
    service.complete('test.provider', 'my').map((row) => (typeof row === 'string' ? row : row.value)),
    ['myline'],
  )
  assert.match(service.help('test.provider', 'myline'), /别名：l \/ line \/ myline/u)
  // 未注册的 provider 不抛错。
  assert.equal(service.refreshProvider('nobody'), false)
})

test('命令服务：keymap 只有一份公共键位文案', () => {
  const service = createCommandService()
  const text = service.keymap()
  for (const key of ['Enter', 'Esc', 'Tab', '↑/↓', 'Ctrl/⌘+L', '?']) {
    assert.ok(text.includes(key), `键位缺少 ${key}`)
  }
})
