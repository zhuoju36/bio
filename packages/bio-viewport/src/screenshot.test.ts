import assert from 'node:assert/strict'
import test from 'node:test'

import {
  sanitizeScreenshotPrefix,
  viewportScreenshotFilename,
} from './screenshot.ts'

test('截图文件名：前缀 + 本地时间戳 + PNG', () => {
  const now = new Date(2026, 11, 24, 8, 5, 9, 0)
  assert.equal(viewportScreenshotFilename('struct', now), 'BiO-struct-20261224-080509.png')
})

test('截图文件名：空前缀只保留 BiO 与时间戳', () => {
  const now = new Date(2026, 0, 2, 3, 4, 5, 0)
  assert.equal(viewportScreenshotFilename('', now), 'BiO-20260102-030405.png')
})

test('截图前缀：清掉路径分隔符与重复连字符，保留 Unicode 字母数字', () => {
  assert.equal(sanitizeScreenshotPrefix('struct / 三维'), 'struct-三维')
  assert.equal(sanitizeScreenshotPrefix('  ..model..  '), 'model')
  assert.equal(sanitizeScreenshotPrefix('///'), '')
})
