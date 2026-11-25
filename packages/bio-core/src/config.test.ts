import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defineConfig } from './config.ts'

const SCHEMA = defineConfig({
  label: '结构提取',
  fields: {
    beamSection: { kind: 'string', label: '梁截面', default: '300x600', volatile: true },
    columnSection: { kind: 'string', label: '柱截面', default: '400x400', pattern: '^\\d+x\\d+$' },
    beamZ: { kind: 'number', label: '梁标高', default: 4, min: 0, max: 100 },
    material: { kind: 'select', label: '材料', default: 'C30', values: ['C30', 'C35', 'C40'] },
    includeGrid: { kind: 'boolean', label: '含轴网', default: false },
  },
})

test('schema：满足 StandardSchemaV1 的形状', () => {
  const standard = SCHEMA['~standard']
  assert.equal(standard.version, 1)
  assert.equal(standard.vendor, 'bio')
  assert.equal(typeof standard.validate, 'function')
})

test('schema：缺失字段补默认值', () => {
  const result = SCHEMA['~standard'].validate({ beamZ: 6 })
  assert.ok(result.issues === undefined, '不应有校验问题')
  assert.deepEqual(result.value, {
    beamSection: '300x600',
    columnSection: '400x400',
    beamZ: 6,
    material: 'C30',
    includeGrid: false,
  })
})

test('schema：未知字段被忽略，不让装载失败', () => {
  const result = SCHEMA['~standard'].validate({ 未知字段: 1 })
  assert.ok(result.issues === undefined)
  assert.ok(!Object.hasOwn(result.value!, '未知字段'))
})

test('schema：类型不符给出问题而不是静默转换', () => {
  const result = SCHEMA['~standard'].validate({ beamZ: '四米' })
  assert.ok(result.issues !== undefined)
  assert.equal(result.issues[0]!.path![0], 'beamZ')
  assert.match(result.issues[0]!.message, /应为有限数值/)
})

test('schema：数值越界报问题', () => {
  const result = SCHEMA['~standard'].validate({ beamZ: -1 })
  assert.ok(result.issues !== undefined)
  assert.match(result.issues[0]!.message, /不得小于 0/)
})

test('schema：正则模式校验', () => {
  const ok = SCHEMA['~standard'].validate({ columnSection: '500x500' })
  assert.ok(ok.issues === undefined)
  const bad = SCHEMA['~standard'].validate({ columnSection: '500x' })
  assert.ok(bad.issues !== undefined)
})

test('schema：select 只接受声明的取值', () => {
  const ok = SCHEMA['~standard'].validate({ material: 'C40' })
  assert.ok(ok.issues === undefined)
  const bad = SCHEMA['~standard'].validate({ material: 'C80' })
  assert.ok(bad.issues !== undefined)
})

test('表单描述：可序列化，供前端渲染', () => {
  const described = SCHEMA.describe()
  assert.equal(described.label, '结构提取')
  assert.deepEqual(
    described.fields.map((f) => f.key),
    ['beamSection', 'columnSection', 'beamZ', 'material', 'includeGrid'],
  )
  const field = described.fields.find((f) => f.key === 'material')!
  assert.equal(field.field.kind, 'select')
  assert.deepEqual((field.field as { values: readonly string[] }).values, ['C30', 'C35', 'C40'])
  // 必须能过 JSON 往返（要发给浏览器）
  assert.deepEqual(JSON.parse(JSON.stringify(described)), described)
})

test('volatile：区分热改与需重算', () => {
  assert.equal(SCHEMA.isVolatile(['beamSection']), true)
  assert.equal(SCHEMA.isVolatile(['columnSection']), false)
  assert.equal(SCHEMA.isVolatile([]), false)
  assert.equal(SCHEMA.isVolatile(['不存在']), false)
})

test('defaults：直接给出默认值', () => {
  assert.deepEqual(SCHEMA.defaults(), {
    beamSection: '300x600',
    columnSection: '400x400',
    beamZ: 4,
    material: 'C30',
    includeGrid: false,
  })
})

test('secret：标记透传到 describe，校验/默认值仍按普通字符串处理', () => {
  const schema = defineConfig({
    label: 'AI',
    fields: {
      apiKey: { kind: 'string', label: 'API Key', default: '', secret: true },
      model: { kind: 'string', label: '模型', default: 'demo' },
    },
  })

  const described = schema.describe()
  const apiKey = described.fields.find((entry) => entry.key === 'apiKey')!.field
  assert.equal(apiKey.kind, 'string')
  // 标记必须能被浏览器看到（设置页据此渲染密码框 / 掩码占位）
  assert.equal(apiKey.kind === 'string' ? apiKey.secret : undefined, true)
  const model = described.fields.find((entry) => entry.key === 'model')!.field
  assert.equal(model.kind === 'string' ? model.secret : undefined, undefined)

  // 校验不因 secret 改变：明文照常进插件配置
  const result = schema['~standard'].validate({ apiKey: 'sk-real' })
  assert.ok(result.issues === undefined)
  assert.equal(result.value!['apiKey'], 'sk-real')
})

