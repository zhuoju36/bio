import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  AI_IMAGE_DEFAULT_LIMITS,
  imageUrlOf,
  normalizeImageAttachment,
  normalizeImageAttachments,
  uploadImageFile,
  validateImageFile,
} from '../images.js'

const IMAGE_ID = `${'a'.repeat(64)}.png`

const fileOf = (overrides = {}) => ({
  name: 'shot.png',
  type: 'image/png',
  size: 123,
  ...overrides,
})

const jsonResponse = (status, payload) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
})

test('附件归一化：只保留协议字段，拒绝任意 URL / 路径形状', () => {
  assert.deepEqual(
    normalizeImageAttachment({
      id: IMAGE_ID,
      mime: 'image/png',
      name: '../../shot.png',
      size: 12,
      width: 2,
      height: 3,
      extra: '忽略',
    }),
    { id: IMAGE_ID, mime: 'image/png', name: 'shot.png', size: 12, width: 2, height: 3 },
  )
  assert.equal(normalizeImageAttachment({ id: 'data:image/png;base64,AA==' }), null)
  assert.equal(normalizeImageAttachment({ id: '../../x.png' }), null)
  assert.equal(normalizeImageAttachment(null), null)
  assert.deepEqual(
    normalizeImageAttachments([{ id: IMAGE_ID }, { id: 'bad' }, { id: IMAGE_ID }], { maxCount: 2 }),
    [{ id: IMAGE_ID }, { id: IMAGE_ID }],
  )
  assert.equal(imageUrlOf(IMAGE_ID), `/api/ai/images/${IMAGE_ID}`)
})

test('选图校验：类型 / 空文件 / 大小；File.type 缺失时按扩展名兜底', () => {
  assert.equal(validateImageFile(fileOf()).ok, true)
  assert.equal(validateImageFile(fileOf({ type: '', name: 'a.JPG' })).mime, 'image/jpeg')
  assert.equal(validateImageFile(fileOf({ type: 'image/svg+xml', name: 'a.svg' })).code, 'unsupported-type')
  assert.equal(validateImageFile(fileOf({ size: 0 })).code, 'empty')
  assert.equal(
    validateImageFile(fileOf({ size: AI_IMAGE_DEFAULT_LIMITS.maxBytes + 1 })).code,
    'too-large',
  )
})

test('上传：原始字节 + octet-stream，文件名编码进 query；成功/错误都返回稳定形状', async () => {
  const calls = []
  const image = { id: IMAGE_ID, mime: 'image/png', name: 'shot one.png', size: 123 }
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return jsonResponse(200, { ok: true, image })
  }
  const file = fileOf({ name: 'shot one.png' })
  const result = await uploadImageFile(file, { fetchImpl, name: 'shot one.png' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.image, image)
  assert.equal(calls[0].url, '/api/ai/images?name=shot%20one.png')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['content-type'], 'application/octet-stream')
  assert.equal(calls[0].init.body, file, '上传的是原始 File，不是 base64 JSON')

  const rejected = await uploadImageFile(fileOf(), {
    fetchImpl: async () =>
      jsonResponse(413, {
        ok: false,
        error: { code: 'ai-image-too-large', message: '图片超过单张上限 10 MB。' },
      }),
  })
  assert.deepEqual(rejected, {
    ok: false,
    code: 'ai-image-too-large',
    message: '图片超过单张上限 10 MB。',
  })

  const network = await uploadImageFile(fileOf(), {
    fetchImpl: async () => {
      throw new Error('fetch failed')
    },
  })
  assert.equal(network.ok, false)
  assert.equal(network.code, 'network')
})

test('上传：AbortError 原样抛出，调用方按停止发送处理', async () => {
  await assert.rejects(
    () =>
      uploadImageFile(fileOf(), {
        fetchImpl: async () => {
          const error = new Error('已停止')
          error.name = 'AbortError'
          throw error
        },
      }),
    (error) => error?.name === 'AbortError',
  )
})
