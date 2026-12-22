import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pnpmInvocation, quoteWindowsShellArg } from './stage-desktop.mjs'

test('Windows 参数引用：含空格路径整体加引号，普通参数保持原样', () => {
  assert.equal(
    quoteWindowsShellArg('C:\\Users\\Alice Smith\\bio\\packages\\bio-desktop\\stage'),
    '"C:\\Users\\Alice Smith\\bio\\packages\\bio-desktop\\stage"',
  )
  assert.equal(quoteWindowsShellArg('--prod'), '--prod')
  assert.equal(quoteWindowsShellArg('@building-in-one/bio-server'), '@building-in-one/bio-server')
  assert.equal(quoteWindowsShellArg('C:\\repo\\a&b'), '"C:\\repo\\a&b"')
})

test('Windows 参数引用：无法安全放进 cmd.exe 的字符直接拒绝', () => {
  for (const value of ['C:\\repo\\a"b', 'C:\\repo\\a\nb', 'C:\\repo\\100% Real']) {
    assert.throws(() => quoteWindowsShellArg(value), /不安全字符/)
  }
})

test('pnpmInvocation：Windows 走 cmd.exe 时引用每个参数，POSIX 不引用', () => {
  const windows = pnpmInvocation(
    ['deploy', '--prod', 'C:\\Users\\Alice Smith\\stage\\server'],
    'win32',
  )
  assert.equal(windows.command, 'pnpm.cmd')
  assert.equal(windows.shell, true)
  assert.deepEqual(windows.args, ['deploy', '--prod', '"C:\\Users\\Alice Smith\\stage\\server"'])

  const posix = pnpmInvocation(['deploy', '/home/a b/stage'], 'linux')
  assert.equal(posix.command, 'pnpm')
  assert.equal(posix.shell, false)
  assert.deepEqual(posix.args, ['deploy', '/home/a b/stage'])
})
