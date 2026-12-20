import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defineConfig } from '@building-in-one/bio-core'

import { createMemoryStore, createSettingsService } from './service.ts'
import type { SettingsSourceEntry } from './types.ts'
import { SettingsConflictError } from './types.ts'

const STRUCT_SCHEMA = defineConfig({
  label: '结构提取',
  description: '从图纸提取梁柱的规则',
  fields: {
    beamSection: { kind: 'string', label: '梁截面', default: '300x600', volatile: true },
    levels: { kind: 'number', label: '层数', default: 3, min: 1, max: 99 },
    material: { kind: 'select', label: '材料', default: 'C30', values: ['C30', 'C35', 'C40'] },
    includeGrid: { kind: 'boolean', label: '含轴网', default: false },
  },
})

const CAD_SCHEMA = defineConfig({
  label: '图纸',
  fields: {
    inkLayer: { kind: 'string', label: '绘图层', default: '梁' },
  },
})

const ENTRIES: SettingsSourceEntry[] = [
  { ns: 'bio-struct-from-draft', schema: STRUCT_SCHEMA, base: { levels: 5 } },
  { ns: 'bio-cad', schema: CAD_SCHEMA },
  // 没有 schema 的插件不应出现在设置页
  { ns: 'bio-no-config' },
]

function setup(initial?: Record<string, Record<string, unknown>>) {
  const applied: { ns: string; config: Record<string, unknown> }[] = []
  const service = createSettingsService({
    source: { entries: () => ENTRIES },
    store: createMemoryStore(initial as never),
    apply: async (ns, config) => {
      applied.push({ ns, config })
    },
  })
  return { service, applied }
}

test('describe：只有声明了 schema 的插件出现在设置页', async () => {
  const { service } = setup()
  const views = await service.describe()

  assert.deepEqual(
    views.map((view) => view.ns),
    ['bio-cad', 'bio-struct-from-draft'],
    '按 label 排序，且排除无 schema 的插件',
  )
})

test('describe：三层合并——默认值 → profile 基线 → 用户层', async () => {
  const { service } = setup({ 'bio-struct-from-draft': { material: 'C40' } })
  const view = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!

  assert.equal(view.value['beamSection'], '300x600', 'schema 默认值')
  assert.equal(view.value['levels'], 5, 'profile 基线覆盖默认值')
  assert.equal(view.value['material'], 'C40', '用户层覆盖前两层')
  assert.equal(view.value['includeGrid'], false, '未涉及的字段仍是默认值')

  assert.deepEqual(view.base, { levels: 5 }, '基线单独可查')
  assert.deepEqual(view.user, { material: 'C40' }, '用户层单独可查')
})

test('describe：user 里键是否存在 = 是否被用户覆盖过', async () => {
  const { service } = setup({ 'bio-struct-from-draft': { material: 'C40' } })
  const view = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!

  assert.ok(Object.hasOwn(view.user!, 'material'), '改过的字段应出现')
  assert.ok(!Object.hasOwn(view.user!, 'beamSection'), '没改过的字段不应出现')
})

test('describe：表单描述可直接发给浏览器（JSON 往返不变）', async () => {
  const { service } = setup()
  const views = await service.describe()
  assert.deepEqual(JSON.parse(JSON.stringify(views)), views)
})

test('applyAll：启动时把每个用户层按默认/基线合并后交给运行时；无用户层的跳过', async () => {
  const { service, applied } = setup({
    'bio-struct-from-draft': { material: 'C40' },
    'bio-cad': { inkLayer: '标注层' },
  })
  await service.applyAll()
  assert.deepEqual(
    applied.map((item) => item.ns),
    ['bio-struct-from-draft', 'bio-cad'],
    '只应用有用户层的命名空间，跳过无 schema 与非配置项',
  )
  assert.deepEqual(applied[0]?.config, {
    beamSection: '300x600',
    levels: 5,
    material: 'C40',
    includeGrid: false,
  })
  assert.deepEqual(applied[1]?.config, { inkLayer: '标注层' })

  // 没有持久化用户层时不应触发任何应用；默认/base 在插件构造时已经生效。
  const empty = setup({})
  await empty.service.applyAll()
  assert.deepEqual(empty.applied, [])
})

test('update：只写用户层，不污染基线与默认值', async () => {
  const { service } = setup()
  const before = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!

  await service.update('bio-struct-from-draft', { beamSection: '400x800' })

  const after = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!
  assert.equal(after.value['beamSection'], '400x800')
  assert.equal(after.value['levels'], 5, '基线仍在')
  assert.deepEqual(after.base, before.base, '基线未被写坏')
  assert.deepEqual(after.user, { beamSection: '400x800' })
})

test('update：写入后调用 apply，把校验过的有效值交给插件', async () => {
  const { service, applied } = setup()
  await service.update('bio-struct-from-draft', { beamSection: '500x900' })

  assert.equal(applied.length, 1)
  assert.equal(applied[0]!.ns, 'bio-struct-from-draft')
  assert.deepEqual(applied[0]!.config, {
    beamSection: '500x900',
    levels: 5,
    material: 'C30',
    includeGrid: false,
  })
})

test('update：非法值被拒绝，且不写盘', async () => {
  const { service } = setup()
  await assert.rejects(
    () => service.update('bio-struct-from-draft', { levels: 500 }),
    /不得大于 99/,
  )
  const view = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!
  assert.equal(view.user, undefined, '非法写入不应留存')
})

test('冲突：过期修订号被拒绝而不是静默覆盖', async () => {
  const { service } = setup()
  const view = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!

  // 另一个人先改了
  await service.update('bio-struct-from-draft', { material: 'C35' })

  await assert.rejects(
    () => service.update('bio-struct-from-draft', { beamSection: '400x600' }, view.revision),
    (error: unknown) => {
      assert.ok(error instanceof SettingsConflictError)
      assert.equal(error.code, 'SETTINGS_CONFLICT')
      assert.equal(error.expected, view.revision)
      return true
    },
  )
})

test('冲突：修订号正确时写入通过', async () => {
  const { service } = setup()
  const view = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!
  await service.update('bio-struct-from-draft', { beamSection: '400x600' }, view.revision)

  const after = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!
  assert.equal(after.value['beamSection'], '400x600')
})

test('mutate：按路径编辑，不必复述整节', async () => {
  const { service } = setup({
    'bio-struct-from-draft': { material: 'C40', beamSection: '250x500' },
  })

  await service.mutate('bio-struct-from-draft', [
    { op: 'set', path: ['beamSection'], value: '350x700' },
  ])

  const view = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!
  assert.equal(view.value['beamSection'], '350x700')
  assert.equal(view.value['material'], 'C40', '同节其它字段不应被复述覆盖掉')
})

test('mutate：unset 把字段从用户层移除，回落到基线', async () => {
  const { service } = setup({ 'bio-struct-from-draft': { levels: 9 } })
  const view = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!
  assert.equal(view.value['levels'], 9)

  await service.mutate('bio-struct-from-draft', [{ op: 'unset', path: ['levels'] }])

  const after = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!
  assert.equal(after.value['levels'], 5, '应回落到 profile 基线')
  assert.ok(!Object.hasOwn(after.user ?? {}, 'levels'))
})

test('reset：清空用户层，回到基线与默认值', async () => {
  const { service } = setup()
  await service.update('bio-struct-from-draft', { beamSection: '400x800', material: 'C35' })
  await service.reset('bio-struct-from-draft')

  const view = (await service.describe()).find((v) => v.ns === 'bio-struct-from-draft')!
  assert.equal(view.user, undefined, '用户层应被清空')
  assert.equal(view.value['beamSection'], '300x600')
  assert.equal(view.value['levels'], 5, '基线仍生效')
})

test('错误：未知命名空间与无 schema 的插件都显式报错', async () => {
  const { service } = setup()
  await assert.rejects(() => service.update('不存在', {}), /没有可配置的命名空间/)
  await assert.rejects(() => service.update('bio-no-config', {}), /没有声明 Config schema/)
})

test('JSON 守卫：非 JSON 值被拒绝而不是静默变形', async () => {
  const { service } = setup()
  await assert.rejects(
    () => service.update('bio-struct-from-draft', { beamSection: new Date() as never }),
    /JSON 无法无损表示/,
  )
})

/* ─────────────────── 敏感字段：值不回传，只回传"是否已配置" ─────────────────── */

const AI_SCHEMA = defineConfig({
  label: 'AI 助手',
  fields: {
    provider: { kind: 'select', label: '服务商', default: 'deepseek', values: ['deepseek', 'kimi'] },
    apiKey: { kind: 'string', label: 'API Key', default: '', secret: true },
  },
})

const AI_ENTRIES: SettingsSourceEntry[] = [{ ns: 'bio-plugin-ai', schema: AI_SCHEMA }]

function setupSecret(initial?: Record<string, Record<string, unknown>>) {
  const applied: { ns: string; config: Record<string, unknown> }[] = []
  const service = createSettingsService({
    source: { entries: () => AI_ENTRIES },
    store: createMemoryStore(initial as never),
    apply: async (ns, config) => {
      applied.push({ ns, config })
    },
  })
  return { service, applied }
}

test('secret：describe 不返回明文，只给 secrets.apiKey=false 与空值', async () => {
  const { service } = setupSecret({ 'bio-plugin-ai': { apiKey: 'sk-should-not-leak' } })
  const view = (await service.describe())[0]!

  assert.equal(view.value['apiKey'], '', 'value 里必须是空串')
  assert.deepEqual(view.secrets, { apiKey: true }, '配置事实单独下发')
  assert.ok(Object.hasOwn(view.user!, 'apiKey'), '覆盖标记仍要能表达')
  assert.equal(view.user!['apiKey'], '', 'user 里也不能有明文')
  assert.ok(
    !JSON.stringify(view).includes('sk-should-not-leak'),
    '整个视图（/api/settings 的返回体）不得含明文',
  )
  assert.equal(view.schema.fields.find((f) => f.key === 'apiKey')!.field.kind, 'string')
  assert.equal(
    (view.schema.fields.find((f) => f.key === 'apiKey')!.field as { secret?: boolean }).secret,
    true,
    'secret 标记要透传给浏览器（渲染密码框）',
  )
})

test('secret：update 收明文、落盘与生效用真值，但回读仍是空值 + secrets=true', async () => {
  const { service, applied } = setupSecret()
  const before = (await service.describe())[0]!
  assert.deepEqual(before.secrets, { apiKey: false })

  await service.update('bio-plugin-ai', { apiKey: 'sk-live-key' })

  const after = (await service.describe())[0]!
  assert.equal(after.value['apiKey'], '', '回读不返回明文')
  assert.deepEqual(after.secrets, { apiKey: true })
  // 生效路径（插件的 apply）拿到的是真值：密钥确实送达服务端插件
  assert.deepEqual(applied.at(-1)?.config, { provider: 'deepseek', apiKey: 'sk-live-key' })
  assert.ok(!JSON.stringify(after).includes('sk-live-key'))
})

test('secret：reset 后 secrets.apiKey=false，用户层清空', async () => {
  const { service } = setupSecret()
  await service.update('bio-plugin-ai', { apiKey: 'sk-live-key' })
  await service.reset('bio-plugin-ai')

  const view = (await service.describe())[0]!
  assert.equal(view.user, undefined)
  assert.deepEqual(view.secrets, { apiKey: false })
})

test('secret：profile 基线里的明文同样被掩码（base 不回显）', async () => {
  const service = createSettingsService({
    source: {
      entries: () => [
        { ns: 'bio-plugin-ai', schema: AI_SCHEMA, base: { apiKey: 'sk-from-profile' } },
      ],
    },
    store: createMemoryStore(),
  })

  const view = (await service.describe())[0]!
  assert.equal(view.value['apiKey'], '')
  assert.equal(view.base!['apiKey'], '')
  assert.deepEqual(view.secrets, { apiKey: true }, '基线配置也要被识别为"已配置"')
  assert.ok(!JSON.stringify(view).includes('sk-from-profile'))
})

test('secret：非 secret 字段不受影响（普通字符串照常回传）', async () => {
  const { service } = setupSecret()
  await service.update('bio-plugin-ai', { provider: 'kimi' })
  const view = (await service.describe())[0]!
  assert.equal(view.value['provider'], 'kimi')
  assert.equal(view.value['apiKey'], '')
})

