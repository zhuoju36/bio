import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  AI_IMAGE_DEFAULT_LIMITS,
  imageFilesFromTransfer,
  imageUrlOf,
  isImageFileLike,
  normalizeImageAttachment,
  normalizeImageAttachments,
  transferHasImage,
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
  assert.equal(
    imageUrlOf(IMAGE_ID, { projectId: 'default:demo' }),
    `/api/ai/images/${IMAGE_ID}?projectId=default%3Ademo`,
  )
  assert.equal(imageUrlOf(IMAGE_ID, { projectId: null }), `/api/ai/images/${IMAGE_ID}`)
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

test('拖放/剪贴板：只识别图片文件；文件列表优先，items 兜底', () => {
  const png = fileOf()
  const svg = { name: 'diagram.svg', type: 'image/svg+xml', size: 10 }
  const json = { name: 'project.json', type: 'application/json', size: 10 }
  const renamedPng = { name: 'shot.PNG', type: '', size: 10 }
  assert.equal(isImageFileLike(png), true)
  assert.equal(isImageFileLike(svg), true)
  assert.equal(isImageFileLike(json), false)
  assert.equal(isImageFileLike(renamedPng), true, 'File.type 缺失时按扩展名兜底')

  const fromFiles = {
    files: [json, png, svg],
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => png }],
  }
  assert.equal(transferHasImage(fromFiles), true)
  assert.deepEqual(imageFilesFromTransfer(fromFiles), [png, svg], '非图片文件不混入')

  const fromItemsOnly = {
    files: [],
    items: [
      { kind: 'string', type: 'text/plain' },
      { kind: 'file', type: 'image/png', getAsFile: () => png },
    ],
  }
  assert.equal(transferHasImage(fromItemsOnly), true)
  assert.deepEqual(imageFilesFromTransfer(fromItemsOnly), [png])

  // dragover 阶段只有 items.type，getAsFile 可能还没就绪；只要类型是图片就接管。
  const pendingGet = {
    files: [],
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => null }],
  }
  assert.equal(transferHasImage(pendingGet), true)
  assert.deepEqual(imageFilesFromTransfer(pendingGet), [])

  const extensionOnlyItem = {
    files: [],
    items: [{ kind: 'file', type: '', getAsFile: () => renamedPng }],
  }
  assert.equal(transferHasImage(extensionOnlyItem), true)
  assert.deepEqual(imageFilesFromTransfer(extensionOnlyItem), [renamedPng])

  const textOnly = { files: [], items: [{ kind: 'string', type: 'text/plain' }] }
  assert.equal(transferHasImage(textOnly), false)
  assert.deepEqual(imageFilesFromTransfer(textOnly), [])
  assert.equal(transferHasImage(null), false)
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

test('ADR-0083 P3-8：显式非法 File.type（如 image/svg+xml 改名 .png）不得按后缀兜底放行', () => {
  const spoofed = validateImageFile(fileOf({ name: 'spoof.png', type: 'image/svg+xml', size: 128 }))
  assert.equal(spoofed.ok, false)
  assert.equal(spoofed.code, 'unsupported-type')

  const emptyType = validateImageFile(fileOf({ name: 'real.png', type: '', size: 128 }))
  assert.equal(emptyType.ok, true)
  assert.equal(emptyType.mime, 'image/png')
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

test('上传：带 projectId 时查询参数带上工作区，不传时 URL 保持兼容', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    return jsonResponse(200, {
      ok: true,
      image: { id: IMAGE_ID, mime: 'image/png', name: 'shot.png', size: 123 },
    })
  }
  await uploadImageFile(fileOf(), { fetchImpl, name: 'a b.png' })
  await uploadImageFile(fileOf(), { fetchImpl, name: 'a b.png', projectId: 'default:demo' })
  assert.equal(calls[0], '/api/ai/images?name=a%20b.png')
  assert.equal(calls[1], '/api/ai/images?name=a%20b.png&projectId=default%3Ademo')
})
