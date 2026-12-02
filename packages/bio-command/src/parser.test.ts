import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseCommandLine, tokenizeCommandLine } from './index.ts'

test('tokenizer：空白分隔、保留 token 位置与原文', () => {
  const result = tokenizeCommandLine('  cplane   top  ')
  assert.equal(result.error, null)
  assert.deepEqual(
    result.tokens.map((token) => token.value),
    ['cplane', 'top'],
  )
  const first = result.tokens[0]
  assert.ok(first !== undefined)
  assert.equal(first.start, 2)
  assert.equal(first.end, 8)
  assert.equal(first.quoted, false)
})

test('parser：引号保留空格，单双引号/空引号/相邻拼接都可用', () => {
  const double = parseCommandLine('layer new "屋面 层"')
  assert.equal(double.ok, true)
  assert.equal(double.command?.value, 'layer')
  assert.deepEqual(
    double.positionals.map((argument) => argument.value),
    ['new', '屋面 层'],
  )
  assert.equal(double.tokens[2]?.quoted, true)

  const single = parseCommandLine("text ''")
  assert.equal(single.ok, true)
  assert.deepEqual(
    single.positionals.map((argument) => argument.value),
    [''],
  )

  const adjacent = parseCommandLine('echo "a b"c')
  assert.equal(adjacent.positionals[0]?.value, 'a bc')
  assert.equal(adjacent.positionals[0]?.raw, '"a b"c')
})

test('parser：未闭合引号返回 ok:false + 可操作位置，且不给出命令', () => {
  const result = parseCommandLine('layer new "屋面')
  assert.equal(result.ok, false)
  assert.equal(result.command, null)
  assert.equal(result.error?.code, 'unterminated-quote')
  assert.equal(result.error?.at, 10)
  assert.match(result.error?.message ?? '', /第 11 个字符/)
  assert.match(result.error?.message ?? '', /没有闭合/)

  const single = parseCommandLine("text 'abc")
  assert.equal(single.ok, false)
  assert.match(single.error?.message ?? '', /单引号/)
})

test('parser：--name=value / --name value / 裸开关都进 options', () => {
  const result = parseCommandLine('section --offset -1.5 --dry --layer=roof --name "屋面 层"')
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.options.map((option) => [option.name, option.value]),
    [
      ['offset', '-1.5'],
      ['dry', ''],
      ['layer', 'roof'],
      ['name', '屋面 层'],
    ],
  )
  assert.deepEqual(result.positionals, [])
  assert.equal(result.options[3]?.raw, '--name "屋面 层"')
})

test('parser：`--` 之后全部按位置参数，负数位置参数不误判为选项', () => {
  const separated = parseCommandLine('cmd -- --not-option value')
  assert.ok(
    separated.positionals.every((argument) => argument.name === null),
  )
  assert.deepEqual(
    separated.positionals.map((argument) => argument.value),
    ['--not-option', 'value'],
  )
  assert.deepEqual(separated.options, [])

  const negative = parseCommandLine('line -1.5 2')
  assert.deepEqual(
    negative.positionals.map((argument) => argument.value),
    ['-1.5', '2'],
  )
  assert.deepEqual(negative.options, [])
})

test('parser：引号包起来的选项按字面参数处理', () => {
  const result = parseCommandLine('cmd "--layer" roof')
  assert.deepEqual(result.options, [])
  assert.deepEqual(
    result.positionals.map((argument) => argument.value),
    ['--layer', 'roof'],
  )
})

test('parser：空输入 ok:true 且 command 为 null（空 Enter 由调用方解释）', () => {
  const result = parseCommandLine('   ')
  assert.equal(result.ok, true)
  assert.equal(result.command, null)
  assert.deepEqual(result.tokens, [])
  assert.equal(result.error, null)
})

test('parser：扩展拿到 token 上下文，结果按 id 写入 extensions', () => {
  const seen: string[] = []
  const result = parseCommandLine('line 10,20 --relative', {
    extensions: [
      {
        id: 'cad2d.point',
        parse(context) {
          seen.push(context.command?.value ?? '')
          return {
            x: Number(context.positionals[0]?.value.split(',')[0]),
            y: Number(context.positionals[0]?.value.split(',')[1]),
          }
        },
      },
    ],
  })
  assert.deepEqual(seen, ['line'])
  assert.deepEqual(result.extensions['cad2d.point'], { x: 10, y: 20 })
})

test('parser：扩展抛错只跳过该扩展，后续扩展仍执行', () => {
  const result = parseCommandLine('line', {
    extensions: [
      {
        id: 'broken',
        parse() {
          throw new Error('扩展内部错误')
        },
      },
      {
        id: 'ok',
        parse() {
          return { value: true }
        },
      },
    ],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.extensions, { ok: { value: true } })
})
