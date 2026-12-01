import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildOpenBrowserCommand,
  resolveDefaultDataDir,
  resolveOptionalNpmEntry,
  resolveServerEntry,
} from './paths.ts'

test('跨平台默认数据目录：Windows 走 APPDATA，POSIX 走 ~/.bio/data', () => {
  assert.equal(
    resolveDefaultDataDir('win32', { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' }, 'C:\\Users\\demo'),
    join('C:\\Users\\demo\\AppData\\Roaming', 'BiO', 'data'),
  )
  assert.equal(resolveDefaultDataDir('linux', {}, '/home/demo'), join('/home/demo', '.bio', 'data'))
  assert.equal(resolveDefaultDataDir('darwin', {}, '/Users/demo'), join('/Users/demo', '.bio', 'data'))
})

test('跨平台浏览器打开命令使用数组参数', () => {
  const url = 'http://127.0.0.1:5199'
  assert.deepEqual(buildOpenBrowserCommand(url, 'win32'), {
    command: 'cmd',
    args: ['/c', 'start', '', url],
  })
  assert.deepEqual(buildOpenBrowserCommand(url, 'darwin'), {
    command: 'open',
    args: [url],
  })
  assert.deepEqual(buildOpenBrowserCommand(url, 'linux'), {
    command: 'xdg-open',
    args: [url],
  })
})

test('不存在的可选 npm 包返回 undefined 而非抛异常', () => {
  assert.equal(resolveOptionalNpmEntry('@building-in-one/__definitely_missing_pkg__'), undefined)
})

test('在 monorepo 中可自动定位到 demo-web 服务端入口', () => {
  const entry = resolveServerEntry({}, import.meta.url)
  assert.ok(entry !== undefined && (entry.endsWith('server.js') || entry.endsWith('server.ts')))
})
