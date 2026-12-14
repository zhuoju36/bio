/**
 * 宿主文件 IO 客户端**纯逻辑**测试（M0）。
 *
 * 只测 `public/file-io-client.js`：能力归一化、路径提示判定、来源 → 线上
 * `FileSource` 的转换、base64 读取、能力缓存（含并发合并与刷新）。
 * DOM / 文件选择框 / 路径对话框由真机验收覆盖。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_MAX_UPLOAD_BYTES,
  FILE_IO_ENDPOINT,
  createCapabilitiesCache,
  formatBytes,
  formatCapabilitiesHint,
  normalizeCapabilities,
  readSourceAsBase64,
  requiresPathPrompt,
  sourceDisplayName,
  toSourcePayload,
} from '../public/file-io-client.js'

function response(status: number, body: unknown): {
  ok: boolean
  status: number
  text: () => Promise<string>
} {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body)
    },
  }
}

test('normalizeCapabilities：缺字段 fail-closed，非法上限回退 200 MB', () => {
  assert.deepEqual(normalizeCapabilities(undefined), {
    upload: true,
    localFiles: false,
    serverFiles: false,
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    roots: [],
  })
  const caps = normalizeCapabilities({
    localFiles: 'yes',
    serverFiles: 1,
    maxUploadBytes: -1,
    roots: ['/a', '', ' /b ', 3, '/a'],
  })
  assert.equal(caps.localFiles, false)
  assert.equal(caps.serverFiles, false)
  assert.equal(caps.maxUploadBytes, DEFAULT_MAX_UPLOAD_BYTES)
  // 只去空、trim；去重由服务端负责（客户端只负责形状稳定）。
  assert.deepEqual(caps.roots, ['/a', '/b', '/a'])
  assert.equal(caps.upload, true)
})

test('requiresPathPrompt：只有 allowPath 且服务端 localFiles=true 才走路径', () => {
  assert.equal(requiresPathPrompt({ localFiles: true }, true), true)
  assert.equal(requiresPathPrompt({ localFiles: true }, false), false)
  assert.equal(requiresPathPrompt({ localFiles: true }, undefined), false)
  assert.equal(requiresPathPrompt({ localFiles: false }, true), false)
  assert.equal(requiresPathPrompt(null, true), false)
  assert.equal(requiresPathPrompt(undefined, true), false)
  assert.equal(requiresPathPrompt({}, true), false)
})

test('formatCapabilitiesHint：关闭时给替代方案；打开时列允许根与上限', () => {
  const closed = formatCapabilitiesHint({ localFiles: false, maxUploadBytes: 1024 * 1024 })
  assert.match(closed, /本机路径不可用/u)
  assert.match(closed, /上传文件/u)
  assert.match(closed, /1 MB/u)

  const open = formatCapabilitiesHint({
    localFiles: true,
    roots: ['/data/a', '/data/b'],
    maxUploadBytes: 200 * 1024 * 1024,
  })
  assert.match(open, /\/data\/a、\/data\/b/u)
  assert.match(open, /200 MB/u)

  const noRoots = formatCapabilitiesHint({ localFiles: true, roots: [] })
  assert.match(noRoots, /未配置允许根/u)
})

test('formatBytes：量级换算（只用于文案）', () => {
  assert.equal(formatBytes(1024), '1.0 KB')
  assert.equal(formatBytes(1024 * 1024), '1 MB')
  assert.equal(formatBytes(1024 * 1024 * 1024), '1.0 GB')
  assert.equal(formatBytes(10), '10 字节')
  assert.equal(formatBytes(-1), '未知大小')
  assert.equal(formatBytes('x'), '未知大小')
})

test('readSourceAsBase64：Uint8Array / ArrayBuffer / 预编码 base64；路径与非法返回 null', () => {
  const bytes = new TextEncoder().encode('hello')
  const expected = Buffer.from(bytes).toString('base64')
  assert.equal(readSourceAsBase64({ kind: 'upload', bytes }), expected)
  assert.equal(
    readSourceAsBase64({ kind: 'upload', bytes: bytes.buffer.slice(0) }),
    expected,
    'ArrayBuffer',
  )
  assert.equal(readSourceAsBase64({ kind: 'upload', bytesBase64: expected }), expected)
  assert.equal(readSourceAsBase64({ kind: 'path', path: '/tmp/a.dxf' }), null)
  assert.equal(readSourceAsBase64(null), null)
  assert.equal(readSourceAsBase64({ kind: 'upload' }), null)
})

test('toSourcePayload：upload → base64 载荷、path → path 载荷（name 可选）', () => {
  const bytes = new TextEncoder().encode('abc')
  assert.deepEqual(toSourcePayload({ kind: 'upload', name: 'a.dxf', bytes }), {
    kind: 'upload',
    name: 'a.dxf',
    bytesBase64: Buffer.from(bytes).toString('base64'),
  })
  assert.deepEqual(toSourcePayload({ kind: 'upload', bytes }), {
    kind: 'upload',
    name: 'upload.bin',
    bytesBase64: Buffer.from(bytes).toString('base64'),
  })

  assert.deepEqual(toSourcePayload({ kind: 'path', path: ' /tmp/a.dxf ' }), {
    kind: 'path',
    path: '/tmp/a.dxf',
  })
  assert.deepEqual(toSourcePayload({ kind: 'path', path: '/tmp/a.dxf', name: ' a.dxf ' }), {
    kind: 'path',
    path: '/tmp/a.dxf',
    name: 'a.dxf',
  })

  assert.equal(toSourcePayload(null), null)
  assert.equal(toSourcePayload({ kind: 'path' }), null)
  assert.equal(toSourcePayload({ kind: 'upload' }), null)
  assert.equal(toSourcePayload({ kind: 'other', path: '/x' }), null)
})

test('sourceDisplayName：name 优先，其次路径最后一段', () => {
  assert.equal(sourceDisplayName({ kind: 'path', path: '/data/plan.dxf' }), 'plan.dxf')
  assert.equal(sourceDisplayName({ kind: 'path', path: '/data/plan.dxf', name: '图纸' }), '图纸')
  assert.equal(sourceDisplayName({ kind: 'path', path: 'C:\\data\\plan.dxf' }), 'plan.dxf')
  assert.equal(sourceDisplayName(null), '')
})

test('createCapabilitiesCache：缓存命中 / refresh 强制刷新 / 并发只发一次请求', async () => {
  let calls = 0
  const fetchImpl = (async (path: string | URL | Request) => {
    calls += 1
    assert.equal(String(path), FILE_IO_ENDPOINT)
    return response(200, {
      ok: true,
      capabilities: {
        upload: true,
        localFiles: true,
        serverFiles: false,
        maxUploadBytes: 2048,
        roots: ['/data'],
      },
    })
  }) as unknown as typeof fetch
  const cache = createCapabilitiesCache({ fetchImpl })
  assert.equal(cache.peek(), null)

  const [first, second] = await Promise.all([cache.load(), cache.load()])
  assert.equal(calls, 1, '并发调用应合并成一个请求')
  assert.deepEqual(first.roots, ['/data'])
  assert.equal(first.maxUploadBytes, 2048)
  assert.equal(second, first)

  const third = await cache.load()
  assert.equal(calls, 1, '默认命中缓存')
  assert.equal(third, first)

  const refreshed = await cache.load({ refresh: true })
  assert.equal(calls, 2)
  assert.equal(cache.peek(), refreshed)
})

test('createCapabilitiesCache：HTTP 失败 / 形状不对 → 可读错误（不缓存坏结果）', async () => {
  let status = 500
  const fetchImpl = (async () =>
    status === 500
      ? response(500, { ok: false, error: { code: 'boom', message: '内部错误' } })
      : response(200, { ok: false })) as unknown as typeof fetch
  const cache = createCapabilitiesCache({ fetchImpl })
  await assert.rejects(cache.load(), /内部错误/u)
  status = 200
  await assert.rejects(cache.load(), /读取文件 IO 能力失败（HTTP 200）/u)
  assert.equal(cache.peek(), null)
})

test('createCapabilitiesCache：fetch 抛错包装成可读错误；无 fetch 环境明确失败', async () => {
  const broken = createCapabilitiesCache({
    fetchImpl: (async () => {
      throw new Error('network down')
    }) as unknown as typeof fetch,
  })
  await assert.rejects(broken.load(), /network down/u)

  const noFetch = createCapabilitiesCache()
  const original = globalThis.fetch
  try {
    // @ts-expect-error 测试用：临时移除 fetch 以覆盖"无 fetch 环境"分支。
    globalThis.fetch = undefined
    await assert.rejects(noFetch.load(), /没有 fetch/u)
  } finally {
    globalThis.fetch = original
  }
})
