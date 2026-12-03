import assert from 'node:assert/strict'
import { test } from 'node:test'

import { compareVersions, parseVersion, satisfies } from './version.ts'

test('版本解析：合法与非法', () => {
  const parsed = parseVersion('1.2.3')
  assert.equal(parsed?.major, 1)
  assert.equal(parsed?.minor, 2)
  assert.equal(parsed?.patch, 3)
  assert.equal(parsed?.prerelease.length, 0)

  assert.equal(parseVersion('1.2'), undefined)
  assert.equal(parseVersion('v1.2.3'), undefined)
  assert.equal(parseVersion(''), undefined)
})

test('版本比较：主次修订与预发布', () => {
  assert.equal(compareVersions(parseVersion('1.0.0')!, parseVersion('1.0.0')!), 0)
  assert.equal(compareVersions(parseVersion('1.0.0')!, parseVersion('1.0.1')!), -1)
  assert.equal(compareVersions(parseVersion('1.1.0')!, parseVersion('1.0.9')!), 1)
  // 无预发布 > 有预发布
  assert.equal(compareVersions(parseVersion('1.0.0')!, parseVersion('1.0.0-rc.1')!), 1)
  assert.equal(compareVersions(parseVersion('1.0.0-rc.1')!, parseVersion('1.0.0-rc.2')!), -1)
})

test('范围匹配：插入符与波浪号', () => {
  assert.equal(satisfies('0.1.0', '^0.1.0'), true)
  assert.equal(satisfies('0.1.9', '^0.1.0'), true)
  assert.equal(satisfies('0.2.0', '^0.1.0'), false)
  assert.equal(satisfies('1.0.0', '^0.1.0'), false)

  assert.equal(satisfies('0.1.5', '~0.1.0'), true)
  assert.equal(satisfies('0.2.0', '~0.1.0'), false)
})

test('范围匹配：比较符、布尔组合与通配', () => {
  assert.equal(satisfies('0.1.0', '>=0.1.0'), true)
  assert.equal(satisfies('0.1.0', '>0.1.0'), false)
  assert.equal(satisfies('0.1.0', '<=0.1.0'), true)
  assert.equal(satisfies('0.1.0', '<0.2.0'), true)
  assert.equal(satisfies('0.1.0', '0.1.0'), true)
  assert.equal(satisfies('0.1.0', '*'), true)
  // 空范围不是通配：没写范围就不能静默通过兼容性检查。
  assert.equal(satisfies('0.1.0', ''), false)
  assert.equal(satisfies('0.1.0', '   '), false)

  // 空格 = AND
  assert.equal(satisfies('0.1.5', '>=0.1.0 <0.2.0'), true)
  assert.equal(satisfies('0.3.0', '>=0.1.0 <0.2.0'), false)

  // || = OR
  assert.equal(satisfies('0.3.0', '^0.1.0 || ^0.3.0'), true)
})

test('范围匹配：预发布版本需同修订号的预发布比较项', () => {
  assert.equal(satisfies('0.2.0-rc.1', '^0.1.0'), false)
  assert.equal(satisfies('0.2.0-rc.1', '^0.2.0-rc.0'), true)
  assert.equal(satisfies('0.2.0-rc.1', '>=0.2.0-rc.0'), true)
})

test('范围匹配：空范围 / 空白范围不匹配任何版本（不是"全部通过"）', () => {
  // 空字符串与只含空白的范围是"清单写漏了"，不是"接受所有版本"：
  // 若当作全通过，一份写错/漏写的 sdkRange 会静默装上不兼容的插件。
  assert.equal(satisfies('0.1.0', ''), false)
  assert.equal(satisfies('0.1.0', '   '), false)
  assert.equal(satisfies('0.1.0', '\t\n'), false)
  // 只有空分支的 OR 表达式同样没有声明任何约束。
  assert.equal(satisfies('0.1.0', '||'), false)
  assert.equal(satisfies('0.1.0', ' || '), false)
  // 显式通配符仍然匹配任意版本（这是用户真的写了"不限"）。
  assert.equal(satisfies('0.1.0', '*'), true)
  assert.equal(satisfies('0.1.0', 'x'), true)
  assert.equal(satisfies('0.1.0', 'X'), true)
})

test('范围匹配：非法范围一律不匹配，而不是当作全通过', () => {
  assert.equal(satisfies('0.1.0', 'not-a-range'), false)
  assert.equal(satisfies('0.1.0', '^^0.1.0'), false)
  assert.equal(satisfies('not-a-version', '^0.1.0'), false)
})
