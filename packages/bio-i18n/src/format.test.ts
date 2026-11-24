import assert from 'node:assert/strict'
import { test } from 'node:test'

import { formatMessage, hasBalancedBraces } from './format.ts'

/** 收集回调，方便断言"报告了哪些缺参数"。 */
function collector() {
  const missing: string[] = []
  return { missing, onMissing: (param: string) => missing.push(param) }
}

test('format：无占位符时原样返回', () => {
  const { missing, onMissing } = collector()
  assert.equal(formatMessage('另存为', {}, onMissing), '另存为')
  assert.deepEqual(missing, [])
})

test('format：替换字符串与数字占位符（同一词条可出现多次）', () => {
  const { missing, onMissing } = collector()
  assert.equal(
    formatMessage('{name} 共 {count} 个；{name} 可撤销', { name: '梁', count: 3 }, onMissing),
    '梁 共 3 个；梁 可撤销',
  )
  assert.deepEqual(missing, [])
})

test('format：数字转字符串，负数与小数不被截断', () => {
  const { onMissing } = collector()
  assert.equal(formatMessage('偏移 {dx} m', { dx: -1.5 }, onMissing), '偏移 -1.5 m')
})

test('format：没传 params 时未知占位符保留原样，不报告', () => {
  const { missing, onMissing } = collector()
  assert.equal(formatMessage('尚未求解 {unknown}', undefined, onMissing), '尚未求解 {unknown}')
  assert.deepEqual(missing, [])
})

test('format：传了空 params 时占位符保留并报告 missing-param（不静默变空串）', () => {
  const { missing, onMissing } = collector()
  assert.equal(formatMessage('{name} 已保存', {}, onMissing), '{name} 已保存')
  assert.deepEqual(missing, ['name'])
})

test('format：部分参数缺失只报告缺的那个', () => {
  const { missing, onMissing } = collector()
  assert.equal(formatMessage('{a}/{b}', { a: 'x' }, onMissing), 'x/{b}')
  assert.deepEqual(missing, ['b'])
})

test('format：值不是 string/number 时保留占位符并报告，而不是渲染 undefined', () => {
  const { missing, onMissing } = collector()
  // 断言安全：构造调用方误传的值（类型层不允许），验证渲染路径不抛、也不渲染 undefined。
  const params = { name: undefined } as unknown as Record<string, string | number>
  assert.equal(formatMessage('{name}', params, onMissing), '{name}')
  assert.deepEqual(missing, ['name'])
})

test('format：花括号不配对时原样返回且不报告（不做部分替换）', () => {
  const { missing, onMissing } = collector()
  assert.equal(formatMessage('打开 {name', { name: '文件' }, onMissing), '打开 {name')
  assert.equal(formatMessage('名字} {name}', { name: '文件' }, onMissing), '名字} {name}')
  assert.deepEqual(missing, [])
})

test('format：不支持花括号转义——双花括号按"外层花括号 + 内层占位符"处理', () => {
  const { onMissing } = collector()
  assert.equal(formatMessage('{{name}}', { name: '文件' }, onMissing), '{文件}')
})

test('format：非法占位符名（JSON 片段）不被当成占位符', () => {
  const { missing, onMissing } = collector()
  assert.equal(formatMessage('{"a":1}', { a: 'x' }, onMissing), '{"a":1}')
  assert.equal(formatMessage('{ }', { ' ': 'x' }, onMissing), '{ }')
  assert.deepEqual(missing, [])
})

test('format：参数值里的花括号不会被二次展开', () => {
  const { onMissing } = collector()
  assert.equal(formatMessage('{value}', { value: '{name}' }, onMissing), '{name}')
})

test('format：hasBalancedBraces 配平判断', () => {
  assert.equal(hasBalancedBraces('{a} {b}'), true)
  assert.equal(hasBalancedBraces('{a'), false)
  assert.equal(hasBalancedBraces('a}'), false)
  assert.equal(hasBalancedBraces('{a{b}}'), true)
})
