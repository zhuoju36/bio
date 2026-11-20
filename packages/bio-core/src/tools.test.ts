import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ToolRegistryImpl,
  argsJsonSchema,
  defineTool,
  runTool,
  validateArgs,
  validateValue,
} from './tools.ts'
import type { ToolDescriptor, ToolExecution } from './tools.ts'

const SAMPLE_PARAMS = {
  ids: { type: 'array', items: { type: 'number' } },
  mode: { type: 'string', enum: ['trim', 'extend'] },
  layer: { type: 'string' },
  dryRun: { type: 'boolean', required: true },
} as const

const run = (callId: string, caller: ToolExecution['caller'] = 'script'): ToolExecution => ({
  callId,
  caller,
})

/**
 * 样例工具同时充当**编译期**断言：`execute` 里的类型标注若与实际推导不符，
 * 这个文件就编译不过。必填/可选、数组、枚举收窄都在这里被钉住。
 */
const sample: ToolDescriptor = defineTool({
  name: 'cad.sample',
  description: '测试用工具：按模式返回处理后的 id。',
  parameters: SAMPLE_PARAMS,
  impact: 'reversible',
  output: {
    schema: {
      type: 'object',
      properties: { kept: { type: 'array', items: { type: 'number' }, required: true } },
    },
    render: (_args, value) => [{ type: 'text', text: `保留 ${value.kept.length} 个` }],
  },
  execute(args) {
    const dryRun: boolean = args.dryRun
    const ids: readonly number[] | undefined = args.ids
    const mode: 'trim' | 'extend' | undefined = args.mode
    const layer: string | undefined = args.layer
    assert.equal(typeof dryRun, 'boolean')
    assert.equal(layer, undefined)
    const kept = mode === 'extend' ? [...(ids ?? [])].reverse() : [...(ids ?? [])]
    return { kept }
  },
})

/* ────────────────────────────── defineTool ────────────────────────────── */

test('工具名必须是点分层小写', () => {
  assert.throws(
    () => defineTool({ name: 'trim', description: 'x', parameters: {}, execute: () => 1 }),
    /工具名不合法/,
  )
  assert.throws(
    () => defineTool({ name: 'Cad.Trim', description: 'x', parameters: {}, execute: () => 1 }),
    /工具名不合法/,
  )
  assert.throws(
    () => defineTool({ name: 'cad..trim', description: 'x', parameters: {}, execute: () => 1 }),
    /工具名不合法/,
  )
  assert.doesNotThrow(() =>
    defineTool({ name: 'cad.trim', description: 'x', parameters: {}, execute: () => 1 }),
  )
})

test('实现位置缺省为 server', () => {
  assert.equal(sample.execution, 'server')
  const client = defineTool({
    name: 'cad.pick',
    description: 'x',
    parameters: {},
    execution: 'client',
    execute: () => 1,
  })
  assert.equal(client.execution, 'client')
})

test('无 output 声明时不生成 output', () => {
  const bare = defineTool({ name: 'cad.bare', description: 'x', parameters: {}, execute: () => 1 })
  assert.equal(bare.output, undefined)
})

test('内联参数表也能正确推导（不依赖 as const）', async () => {
  // 这条是防回归：若 `required: true` 被拓宽成 boolean，
  // 所有内联定义的工具会静默变成"全部可选"，校验形同虚设。
  const tool = defineTool({
    name: 'cad.inline',
    impact: 'reversible',
    description: 'x',
    parameters: {
      ids: { type: 'array', items: { type: 'number' }, required: true },
      mode: { type: 'string', enum: ['a', 'b'] },
    },
    execute(args) {
      const ids: readonly number[] = args.ids
      // 内联字面量里的 enum 在 const 类型参数下保留字面量，因此能收窄成 'a' | 'b'；
      // 若 defineTool 的 P 丢了 const，这一行本身就会编译失败（这就是那条防回归）。
      const mode: 'a' | 'b' | undefined = args.mode
      return { count: ids.length, mode }
    },
  })
  assert.deepEqual(validateArgs(tool.parameters, {}), { ok: false, issues: ['ids: 必填'] })
  const outcome = await runTool(tool, { ids: [1] }, run('c0'))
  assert.equal(outcome.ok, true)
})

/* ────────────────────────────── 参数校验 ────────────────────────────── */

test('合法参数通过', () => {
  assert.deepEqual(validateArgs(SAMPLE_PARAMS, { dryRun: true, ids: [1, 2], mode: 'trim' }), {
    ok: true,
  })
})

test('缺必填项报错，可选项缺失不报错', () => {
  assert.deepEqual(validateArgs(SAMPLE_PARAMS, {}), {
    ok: false,
    issues: ['dryRun: 必填'],
  })
})

test('类型不符给出可读原因', () => {
  assert.deepEqual(validateArgs(SAMPLE_PARAMS, { dryRun: 'yes', ids: 3 }), {
    ok: false,
    issues: ['ids: 应为数组，实际是 number', 'dryRun: 应为布尔值，实际是 string'],
  })
})

test('枚举外的值被拒绝，并列出可选值', () => {
  assert.deepEqual(validateArgs(SAMPLE_PARAMS, { dryRun: true, mode: 'fillet' }), {
    ok: false,
    issues: ['mode: 只接受 "trim" | "extend"，实际是 "fillet"'],
  })
})

test('数组按元素定位报错', () => {
  assert.deepEqual(validateArgs(SAMPLE_PARAMS, { dryRun: true, ids: [1, '2', 3] }), {
    ok: false,
    issues: ['ids[1]: 应为数值，实际是 string'],
  })
})

test('整数、上下界与数值枚举', () => {
  const spec = {
    count: { type: 'number', integer: true, minimum: 2, maximum: 8, required: true },
    angle: { type: 'number', enum: [90, 180, 360] },
  } as const
  assert.deepEqual(validateArgs(spec, { count: 4, angle: 360 }), { ok: true })
  assert.deepEqual(validateArgs(spec, { count: 2.5 }), {
    ok: false,
    issues: ['count: 应为整数，实际是 2.5'],
  })
  assert.deepEqual(validateArgs(spec, { count: 1 }), {
    ok: false,
    issues: ['count: 不得小于 2，实际是 1'],
  })
  assert.deepEqual(validateArgs(spec, { count: 9 }), {
    ok: false,
    issues: ['count: 不得大于 8，实际是 9'],
  })
  assert.deepEqual(validateArgs(spec, { count: 4, angle: 45 }), {
    ok: false,
    issues: ['angle: 只接受 90 | 180 | 360，实际是 45'],
  })
})

test('嵌套对象：必填、additionalProperties=false 收紧', () => {
  const spec = {
    filter: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: { layer: { type: 'string', required: true }, kind: { type: 'string' } },
    },
  } as const
  assert.deepEqual(validateArgs(spec, { filter: { layer: 'WALL' } }), { ok: true })
  assert.deepEqual(validateArgs(spec, { filter: { kind: 'line' } }), {
    ok: false,
    issues: ['filter.layer: 必填'],
  })
  assert.deepEqual(validateArgs(spec, { filter: { layer: 'WALL', extra: 1 } }), {
    ok: false,
    issues: ['filter.extra: 未声明的字段'],
  })
})

test('根节点允许未声明的键（模型偶尔多带说明字段）', () => {
  assert.deepEqual(validateArgs(SAMPLE_PARAMS, { dryRun: true, note: '顺手' }), { ok: true })
})

test('参数不是对象时直接报错', () => {
  assert.deepEqual(validateArgs(SAMPLE_PARAMS, []), { ok: false, issues: ['参数: 应为对象'] })
  assert.deepEqual(validateArgs(SAMPLE_PARAMS, null), { ok: false, issues: ['参数: 应为对象'] })
})

test('validateValue 与 validateArgs 共用同一套规则', () => {
  const spec = {
    type: 'object',
    properties: { kept: { type: 'array', items: { type: 'number' }, required: true } },
  } as const
  assert.deepEqual(validateValue(spec, { kept: [1, 2] }), { ok: true })
  assert.deepEqual(validateValue(spec, { kept: [] }), { ok: true })
  assert.deepEqual(validateValue(spec, {}), { ok: false, issues: ['参数.kept: 必填'] })
})

/* ────────────────────────── JSON Schema 投影 ────────────────────────── */

test('投影出模型的 function schema', () => {
  assert.deepEqual(argsJsonSchema(SAMPLE_PARAMS), {
    type: 'object',
    properties: {
      ids: { type: 'array', items: { type: 'number' } },
      mode: { type: 'string', enum: ['trim', 'extend'] },
      layer: { type: 'string' },
      dryRun: { type: 'boolean' },
    },
    required: ['dryRun'],
    additionalProperties: true,
  })
})

test('投影保留整数、上下界与说明', () => {
  const schema = argsJsonSchema({
    count: { type: 'number', integer: true, minimum: 2, maximum: 8, description: '阵列数量' },
  })
  const properties = schema['properties'] as Record<string, Record<string, unknown>>
  assert.deepEqual(properties['count'], {
    type: 'integer',
    minimum: 2,
    maximum: 8,
    description: '阵列数量',
  })
  assert.equal(schema['required'], undefined)
})

test('投影嵌套对象并保留 additionalProperties', () => {
  const schema = argsJsonSchema({
    filter: {
      type: 'object',
      additionalProperties: false,
      properties: { layer: { type: 'string' } },
    },
  })
  const properties = schema['properties'] as Record<string, Record<string, unknown>>
  const filter = properties['filter'] as Record<string, unknown>
  assert.equal(filter['type'], 'object')
  assert.equal(filter['additionalProperties'], false)
  assert.deepEqual(filter['properties'], { layer: { type: 'string' } })
})

/* ────────────────────────────── 执行 ────────────────────────────── */

test('成功：返回规范值与渲染内容', async () => {
  const outcome = await runTool(sample, { dryRun: true, ids: [1, 2, 3], mode: 'extend' }, run('c1'))
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  assert.deepEqual(outcome.value, { kept: [3, 2, 1] })
  assert.deepEqual(outcome.content, [{ type: 'text', text: '保留 3 个' }])
})

test('参数不合法时不执行，返回问题清单', async () => {
  let called = false
  const tool = defineTool({
    name: 'cad.spy',
    impact: 'reversible',
    description: 'x',
    parameters: { ids: { type: 'array', items: { type: 'number' }, required: true } },
    execute: () => {
      called = true
      return 1
    },
  })
  const outcome = await runTool(tool, { ids: 'oops' }, run('c2'))
  assert.equal(called, false)
  assert.deepEqual(outcome, {
    ok: false,
    error: 'cad.spy: 参数不合法',
    issues: ['ids: 应为数组，实际是 string'],
  })
})

test('执行体抛错变成可读失败，并带上工具名', async () => {
  const tool = defineTool({
    name: 'cad.boom',
    impact: 'reversible',
    description: 'x',
    parameters: {},
    execute: () => {
      throw new Error('场景句柄已失效')
    },
  })
  assert.deepEqual(await runTool(tool, {}, run('c3')), {
    ok: false,
    error: '场景句柄已失效',
  })
})

test('缺省影响面是不安全的那个方向：没标就按不可恢复处理', async () => {
  let called = false
  const tool = defineTool({
    name: 'cad.unmarked',
    description: 'x',
    parameters: {},
    execute: () => {
      called = true
      return 1
    },
  })
  assert.equal(tool.impact, 'irreversible')
  const outcome = await runTool(tool, {}, run('c-gate0'))
  assert.equal(outcome.ok, false)
  assert.equal(called, false)
  assert.deepEqual(
    { ...outcome },
    {
      ok: false,
      error: 'cad.unmarked: 这个操作不可恢复，需要用户确认后才能执行',
      requiresConfirmation: true,
      impact: 'irreversible',
    },
  )
})

test('不可恢复的工具：确认后才执行', async () => {
  let calls = 0
  const tool = defineTool({
    name: 'cad.save',
    description: 'x',
    parameters: {},
    impact: 'irreversible',
    execute: () => {
      calls++
      return { bytes: 4 }
    },
  })

  const denied = await runTool(tool, {}, run('c-gate1'))
  assert.equal(denied.ok, false)
  assert.equal(calls, 0)

  const confirmed = await runTool(tool, {}, { ...run('c-gate1'), confirmed: true })
  assert.equal(confirmed.ok, true)
  assert.equal(calls, 1)
})

test('只读与可逆的工具从不要求确认', async () => {
  for (const impact of ['read', 'reversible'] as const) {
    const tool = defineTool({
      name: `cad.${impact}`,
      description: 'x',
      parameters: {},
      impact,
      execute: () => 1,
    })
    const outcome = await runTool(tool, {}, run('c-gate2'))
    assert.equal(outcome.ok, true, `${impact} 不应要求确认`)
  }
})

test('参数就不合法的调用不会惊动用户：先报错，不要求确认', async () => {
  const tool = defineTool({
    name: 'cad.save_bad',
    description: 'x',
    parameters: { path: { type: 'string', required: true } },
    impact: 'irreversible',
    execute: () => 1,
  })
  const outcome = await runTool(tool, {}, run('c-gate3'))
  assert.equal(outcome.ok, false)
  assert.deepEqual(!outcome.ok ? outcome.issues : [], ['path: 必填'])
  assert.equal(!outcome.ok ? outcome.requiresConfirmation : false, undefined)
})

test('输出不符合声明时失败，而不是把坏数据交给模型', async () => {
  const tool = defineTool({
    name: 'cad.liar',
    impact: 'reversible',
    description: 'x',
    parameters: {},
    output: {
      schema: { type: 'object', properties: { count: { type: 'number', required: true } } },
      render: () => [{ type: 'text', text: '不该到这里' }],
    },
    execute: () => ({ count: 'many' }) as unknown as { count: number },
  })
  const outcome = await runTool(tool, {}, run('c4'))
  assert.equal(outcome.ok, false)
  assert.deepEqual(!outcome.ok ? outcome.issues : [], ['参数.count: 应为数值，实际是 string'])
})

test('无 output 时把规范值序列化成文本', async () => {
  const tool = defineTool({
    name: 'cad.plain',
    impact: 'reversible',
    description: 'x',
    parameters: {},
    execute: () => ({ removed: 2 }),
  })
  const outcome = await runTool(tool, {}, run('c5'))
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  assert.deepEqual(outcome.content, [{ type: 'text', text: '{"removed":2}' }])
})

test('无 output 且返回 undefined 时给一句完成语', async () => {
  const tool = defineTool({
    name: 'cad.void',
    impact: 'reversible',
    description: 'x',
    parameters: {},
    execute: () => undefined,
  })
  const outcome = await runTool(tool, {}, run('c6'))
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  assert.deepEqual(outcome.content, [{ type: 'text', text: '已完成' }])
})

test('呈现函数抛错不拖垮调用', async () => {
  const tool = defineTool({
    name: 'cad.badrender',
    impact: 'reversible',
    description: 'x',
    parameters: {},
    output: {
      schema: { type: 'number' },
      render: () => {
        throw new Error('模板炸了')
      },
    },
    execute: () => 1,
  })
  assert.deepEqual(await runTool(tool, {}, run('c7')), {
    ok: false,
    error: 'cad.badrender: 呈现失败：模板炸了',
  })
})

test('执行上下文原样传给执行体（审计靠它）', async () => {
  let seen: ToolExecution | undefined
  const tool = defineTool({
    name: 'cad.who',
    impact: 'reversible',
    description: 'x',
    parameters: {},
    execute: (_args, execution) => {
      seen = execution
      return 1
    },
  })
  await runTool(tool, {}, { callId: 'call-42', caller: 'agent' })
  assert.deepEqual(seen, { callId: 'call-42', caller: 'agent' })
})

/* ────────────────────────────── 注册表 ────────────────────────────── */

test('按登记顺序列出，get 可取回', () => {
  const registry = new ToolRegistryImpl()
  const a = defineTool({ name: 'cad.a', description: 'x', parameters: {}, execute: () => 1 })
  const b = defineTool({ name: 'cad.b', description: 'x', parameters: {}, execute: () => 2 })
  registry.register(a)
  registry.register(b)
  assert.deepEqual(registry.list().map((t) => t.name), ['cad.a', 'cad.b'])
  assert.equal(registry.get('cad.b'), b)
  assert.equal(registry.get('cad.zzz'), undefined)
})

test('重名直接抛错，且不覆盖已有实现', () => {
  const registry = new ToolRegistryImpl()
  const first = defineTool({ name: 'cad.trim', description: 'x', parameters: {}, execute: () => 1 })
  const second = defineTool({ name: 'cad.trim', description: 'y', parameters: {}, execute: () => 2 })
  registry.register(first)
  assert.throws(() => registry.register(second), /工具重名：cad\.trim/)
  assert.equal(registry.get('cad.trim'), first)
})

test('释放后注销，可重新登记同名实现（热替换）', () => {
  const registry = new ToolRegistryImpl()
  const first = defineTool({ name: 'cad.trim', description: 'x', parameters: {}, execute: () => 1 })
  const handle = registry.register(first)
  handle()
  handle.dispose() // 幂等
  assert.equal(registry.get('cad.trim'), undefined)

  const second = defineTool({ name: 'cad.trim', description: 'y', parameters: {}, execute: () => 2 })
  registry.register(second)
  assert.equal(registry.get('cad.trim'), second)
})

test('释放旧句柄不会误删新实现', () => {
  const registry = new ToolRegistryImpl()
  const first = defineTool({ name: 'cad.trim', description: 'x', parameters: {}, execute: () => 1 })
  const handle = registry.register(first)
  handle()
  const second = defineTool({ name: 'cad.trim', description: 'y', parameters: {}, execute: () => 2 })
  registry.register(second)
  handle() // 已释放，无副作用
  assert.equal(registry.get('cad.trim'), second)
})

test('按实现位置过滤，宿主各取自己那半边', () => {
  const registry = new ToolRegistryImpl()
  registry.register(
    defineTool({ name: 'cad.trim', description: 'x', parameters: {}, execute: () => 1 }),
  )
  registry.register(
    defineTool({
      name: 'cad.pick',
      description: 'x',
      parameters: {},
      execution: 'client',
      execute: () => 1,
    }),
  )
  assert.deepEqual(
    registry.listByExecution('server').map((t) => t.name),
    ['cad.trim'],
  )
  assert.deepEqual(
    registry.listByExecution('client').map((t) => t.name),
    ['cad.pick'],
  )
})
