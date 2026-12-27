import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  AI_IMAGE_DIR,
  AI_IMAGE_LIMITS,
  aiImageDimensions,
  aiImageDisplayName,
  gcAiImages,
  latestUserMessageHasImages,
  materializeChatMessages,
  parseImageAttachments,
  readAiImage,
  saveAiImage,
  sniffAiImageMime,
} from './ai-images.ts'

/** 1x1 PNG（真实文件头；只用于格式/尺寸识别与存储测试）。 */
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
)

/** 1x1 GIF。 */
const GIF = Uint8Array.from(
  Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
)

/** 只有文件头/尺寸段的 JPEG（尺寸解析只依赖 SOFn）。 */
function jpegBytes(width: number, height: number): Uint8Array {
  return Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x11,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
    0xff,
    0xd9,
  ])
}

/** 只有 RIFF + VP8X 头的 WebP（尺寸解析只依赖 canvas size）。 */
function webpBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30)
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      bytes[offset + index] = value.charCodeAt(index)
    }
  }
  text(0, 'RIFF')
  text(8, 'WEBP')
  text(12, 'VP8X')
  bytes[16] = 10 // chunk payload: flags(4) + width-1(3) + height-1(3)
  const w = width - 1
  const h = height - 1
  bytes[24] = w & 0xff
  bytes[25] = (w >> 8) & 0xff
  bytes[26] = (w >> 16) & 0xff
  bytes[27] = h & 0xff
  bytes[28] = (h >> 8) & 0xff
  bytes[29] = (h >> 16) & 0xff
  return bytes
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'bio-ai-images-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('图片格式：文件头识别四种位图与宽高；SVG / 空字节被拒绝', () => {
  assert.equal(sniffAiImageMime(PNG), 'image/png')
  assert.deepEqual(aiImageDimensions(PNG, 'image/png'), { width: 1, height: 1 })

  assert.equal(sniffAiImageMime(GIF), 'image/gif')
  assert.deepEqual(aiImageDimensions(GIF, 'image/gif'), { width: 1, height: 1 })

  const jpeg = jpegBytes(320, 240)
  assert.equal(sniffAiImageMime(jpeg), 'image/jpeg')
  assert.deepEqual(aiImageDimensions(jpeg, 'image/jpeg'), { width: 320, height: 240 })

  const webp = webpBytes(640, 480)
  assert.equal(sniffAiImageMime(webp), 'image/webp')
  assert.deepEqual(aiImageDimensions(webp, 'image/webp'), { width: 640, height: 480 })

  const svg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  )
  assert.equal(sniffAiImageMime(svg), null, 'SVG 不是允许的位图格式')
  assert.equal(sniffAiImageMime(new Uint8Array()), null)
  assert.equal(aiImageDimensions(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), 'image/png'), null)
})

test('保存与读取：内容寻址去重、名称清洗、原子写后可按 id 读回', async () => {
  await withTempDir(async (dir) => {
    const first = await saveAiImage({ dataDir: dir, bytes: PNG, name: '../../截图 1.png' })
    assert.equal(first.ok, true)
    if (!first.ok) return
    assert.match(first.image.id, /^[0-9a-f]{64}\.png$/u)
    assert.equal(first.image.mime, 'image/png')
    assert.equal(first.image.name, '截图 1.png', '只保留 basename 作为展示名')
    assert.equal(first.image.size, PNG.byteLength)
    assert.deepEqual(
      { width: first.image.width, height: first.image.height },
      { width: 1, height: 1 },
    )

    const second = await saveAiImage({ dataDir: dir, bytes: PNG, name: '另一个名字.png' })
    assert.equal(second.ok, true)
    if (!second.ok) return
    assert.equal(second.image.id, first.image.id, '同内容复用同一文件')

    const read = await readAiImage(dir, first.image.id)
    assert.equal(read.ok, true)
    if (!read.ok) return
    assert.deepEqual(Array.from(read.bytes), Array.from(PNG))
    assert.equal(read.mime, 'image/png')

    assert.equal(aiImageDisplayName('C:\\tmp\\a.png'), 'a.png')
    assert.equal(aiImageDisplayName('..\\..\\b.jpg'), 'b.jpg')
    assert.equal(aiImageDisplayName('\u0000\u0001'), 'image')
  })
})

test('保存拒绝：空文件 / 非位图 / 超大小 / 超尺寸都返回带状态与代码的错误', async () => {
  await withTempDir(async (dir) => {
    const empty = await saveAiImage({ dataDir: dir, bytes: new Uint8Array() })
    assert.equal(empty.ok, false)
    if (!empty.ok) {
      assert.equal(empty.status, 400)
      assert.equal(empty.code, 'ai-image-empty')
    }

    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    const unsupported = await saveAiImage({ dataDir: dir, bytes: svg })
    assert.equal(unsupported.ok, false)
    if (!unsupported.ok) {
      assert.equal(unsupported.status, 415)
      assert.equal(unsupported.code, 'ai-image-type-unsupported')
    }

    const tooBig = new Uint8Array(AI_IMAGE_LIMITS.maxBytes + 1)
    const oversized = await saveAiImage({ dataDir: dir, bytes: tooBig })
    assert.equal(oversized.ok, false)
    if (!oversized.ok) {
      assert.equal(oversized.status, 413)
      assert.equal(oversized.code, 'ai-image-too-large')
    }

    const tooWide = Uint8Array.from(PNG)
    const width = AI_IMAGE_LIMITS.maxDimension + 1
    tooWide[16] = width & 0xff
    tooWide[17] = (width >> 8) & 0xff
    tooWide[18] = (width >> 16) & 0xff
    tooWide[19] = 0
    const oversizedDimensions = await saveAiImage({ dataDir: dir, bytes: tooWide })
    assert.equal(oversizedDimensions.ok, false)
    if (!oversizedDimensions.ok) {
      assert.equal(oversizedDimensions.status, 413)
      assert.equal(oversizedDimensions.code, 'ai-image-dimension-too-large')
    }
  })
})

test('读取拒绝：路径穿越形状 / 不存在的 id', async () => {
  await withTempDir(async (dir) => {
    const invalid = await readAiImage(dir, '../secret.png')
    assert.equal(invalid.ok, false)
    if (!invalid.ok) {
      assert.equal(invalid.status, 400)
      assert.equal(invalid.code, 'ai-image-id-invalid')
    }
    const missing = await readAiImage(dir, `${'0'.repeat(64)}.png`)
    assert.equal(missing.ok, false)
    if (!missing.ok) {
      assert.equal(missing.status, 404)
      assert.equal(missing.code, 'ai-image-not-found')
    }
  })
})

test('附件引用：只接受内容寻址 id、清理可选字段、每消息最多 4 张', () => {
  const id = `${'a'.repeat(64)}.png`
  const parsed = parseImageAttachments([
    {
      id,
      mime: 'image/png',
      name: '../../x.png',
      size: 12,
      width: 2,
      height: 3,
      extra: '忽略',
    },
  ])
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.attachments, [
    { id, mime: 'image/png', name: 'x.png', size: 12, width: 2, height: 3 },
  ])

  assert.equal(parseImageAttachments(undefined).ok, true)
  assert.equal(parseImageAttachments('x').ok, false)
  assert.equal(parseImageAttachments([{ id: '../../x.png' }]).ok, false)
  const five = parseImageAttachments(Array.from({ length: 5 }, () => ({ id })))
  assert.equal(five.ok, false)
  if (!five.ok) assert.match(five.message, /最多附带 4 张/u)
})

test('materialize：user 的附件变 content parts（文本在前、图片在后），其余消息保持字符串', async () => {
  await withTempDir(async (dir) => {
    const saved = await saveAiImage({ dataDir: dir, bytes: PNG, name: 'shot.png' })
    assert.equal(saved.ok, true)
    if (!saved.ok) return
    const attachment = saved.image
    const result = await materializeChatMessages({
      dataDir: dir,
      messages: [
        { role: 'system', content: '系统规则' },
        { role: 'user', content: '', attachments: [attachment] },
        { role: 'assistant', content: '看到了' },
        { role: 'user', content: '还有这张', attachments: [attachment] },
      ],
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    const expectedUrl = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`
    assert.deepEqual(result.messages[0], { role: 'system', content: '系统规则' })
    assert.deepEqual(result.messages[1], {
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: expectedUrl } }],
    })
    assert.deepEqual(result.messages[2], { role: 'assistant', content: '看到了' })
    assert.deepEqual(result.messages[3], {
      role: 'user',
      content: [
        { type: 'text', text: '还有这张' },
        { type: 'image_url', image_url: { url: expectedUrl } },
      ],
    })
  })
})

test('materialize：assistant 带附件 / 缺图都给可读错误', async () => {
  await withTempDir(async (dir) => {
    const saved = await saveAiImage({ dataDir: dir, bytes: PNG })
    assert.equal(saved.ok, true)
    if (!saved.ok) return
    const wrongRole = await materializeChatMessages({
      dataDir: dir,
      messages: [{ role: 'assistant', content: 'x', attachments: [saved.image] }],
    })
    assert.equal(wrongRole.ok, false)
    if (!wrongRole.ok) assert.equal(wrongRole.status, 400)

    const missing = await materializeChatMessages({
      dataDir: dir,
      messages: [
        {
          role: 'user',
          content: 'x',
          attachments: [{ id: `${'1'.repeat(64)}.png` }],
        },
      ],
    })
    assert.equal(missing.ok, false)
    if (!missing.ok) {
      assert.equal(missing.status, 404)
      assert.equal(missing.code, 'ai-image-not-found')
      assert.match(missing.message, /重新选择图片/u)
    }
  })
})

test('ADR-0083 Batch 3：跨消息上限 413、单消息去重与 mime 白名单、历史图降级、孤儿 GC 与完整文件头校验', async () => {
  await withTempDir(async (dir) => {
    const saved = await saveAiImage({ dataDir: dir, bytes: PNG, name: 'a.png' })
    assert.equal(saved.ok, true)
    if (!saved.ok) return
    const att = saved.image

    // 1. 单消息重复 id 去重 + 非法 mime 按扩展名归一化
    const deduped = parseImageAttachments([
      { id: att.id, mime: 'text/evil-bloat', name: 'a.png' },
      { id: att.id, mime: 'image/png', name: 'dup.png' },
    ])
    assert.equal(deduped.ok, true)
    if (deduped.ok) {
      assert.equal(deduped.attachments.length, 1)
      assert.equal(deduped.attachments[0]?.mime, 'image/png')
    }

    // 2. 跨消息总张数/总字节上限（413 ai-images-payload-too-large）
    const tooMany = await materializeChatMessages({
      dataDir: dir,
      maxTotalImages: 2,
      messages: [
        { role: 'user', content: 't1', attachments: [att] },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 't2', attachments: [att] },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 't3', attachments: [att] },
      ],
    })
    assert.equal(tooMany.ok, false)
    if (!tooMany.ok) {
      assert.equal(tooMany.status, 413)
      assert.equal(tooMany.code, 'ai-images-payload-too-large')
    }

    // 3. 关闭图片输入（allowHistoricalImages: false）与缺失历史图：降级为文本占位，不锁死纯文本续聊
    const historyMsgs = [
      { role: 'user' as const, content: '看图', attachments: [att] },
      { role: 'assistant' as const, content: '好的' },
      { role: 'user' as const, content: '继续纯文本' },
    ]
    assert.equal(latestUserMessageHasImages(historyMsgs), false)
    const degraded = await materializeChatMessages({
      dataDir: dir,
      allowHistoricalImages: false,
      messages: historyMsgs,
    })
    assert.equal(degraded.ok, true)
    if (degraded.ok) {
      assert.equal(typeof degraded.messages[0]?.content, 'string')
      assert.match(String(degraded.messages[0]?.content), /历史图片已省略/u)
    }

    const missingHist = await materializeChatMessages({
      dataDir: dir,
      messages: [
        { role: 'user', content: '旧图', attachments: [{ id: `${'2'.repeat(64)}.png`, name: 'old.png' }] },
        { role: 'assistant', content: '收到' },
        { role: 'user', content: '新问题' },
      ],
    })
    assert.equal(missingHist.ok, true)
    if (missingHist.ok) {
      assert.match(String(missingHist.messages[0]?.content), /历史图片已不可用/u)
    }

    // 4. gcAiImages 保留会话引用的图片、回收孤儿图片
    const savedOrphan = await saveAiImage({ dataDir: dir, bytes: GIF, name: 'orphan.gif' })
    assert.equal(savedOrphan.ok, true)
    if (!savedOrphan.ok) return
    await mkdir(join(dir, 'ai-sessions'), { recursive: true })
    await writeFile(
      join(dir, 'ai-sessions', 's1.json'),
      JSON.stringify({ messages: [{ role: 'user', attachments: [att] }] }),
      'utf8',
    )
    const gcRes = await gcAiImages({ dataDir: dir, graceMs: 0 })
    assert.equal(gcRes.removed, 1)
    assert.deepEqual(await readdir(join(dir, AI_IMAGE_DIR)), [att.id])

    // 5. 严格文件头校验：半截 PNG 签名 / 缺 IHDR / 坏 VP8 同步码均拒绝
    assert.equal(sniffAiImageMime(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])), null)
    const badIhdr = new Uint8Array(PNG)
    badIhdr[12] = 0x58
    assert.equal(aiImageDimensions(badIhdr, 'image/png'), null)
    const badVp8 = new Uint8Array(30)
    badVp8.set([0x52, 0x49, 0x46, 0x46], 0)
    badVp8.set([0x57, 0x45, 0x42, 0x50], 8)
    badVp8.set([0x56, 0x50, 0x38, 0x20], 12)
    assert.equal(aiImageDimensions(badVp8, 'image/webp'), null)
  })
})
