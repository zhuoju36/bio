import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_CLI_PORT,
  DEFAULT_CLI_PROFILE,
  formatHelpText,
  parseCliArgs,
} from './args.ts'

test('默认参数启动三维建模套件 modeling 与端口 5199', () => {
  const res = parseCliArgs([], {})
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.args.profile, DEFAULT_CLI_PROFILE)
  assert.equal(res.args.profile, 'modeling')
  assert.equal(res.args.port, DEFAULT_CLI_PORT)
  assert.equal(res.args.openBrowser, true)
  assert.equal(res.args.dataDir, undefined)
})

test('支持环境变量与 CLI 参数覆盖，且 CLI 参数优先级高于环境变量', () => {
  const res = parseCliArgs(
    ['--profile', 'struct', '--port=5201', '--data-dir', '/tmp/bio-test', '--no-open'],
    { BIO_PROFILE: 'cad-only', PORT: '5199', DATA_DIR: '/tmp/other' },
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.args.profile, 'struct')
  assert.equal(res.args.port, 5201)
  assert.equal(res.args.dataDir, '/tmp/bio-test')
  assert.equal(res.args.openBrowser, false)
})

test('非法端口与未知参数返回显式错误', () => {
  const badPort = parseCliArgs(['--port', '70000'], {})
  assert.equal(badPort.ok, false)

  const unknown = parseCliArgs(['--unknown-flag'], {})
  assert.equal(unknown.ok, false)

  const missingVal = parseCliArgs(['--profile'], {})
  assert.equal(missingVal.ok, false)
})

test('帮助文本包含默认套件 modeling', () => {
  const help = formatHelpText('0.1.0')
  assert.match(help, /modeling/)
  assert.match(help, /--no-open/)
})
