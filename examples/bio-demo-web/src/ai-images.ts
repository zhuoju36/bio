/**
 * AI 助手的图片输入：上传、存储、读取与「发给供应商前」的 content parts 转换。
 *
 * 三条边界：
 * 1. **会话只存引用**：`ChatMessage.attachments` 里是 `{id,mime,name,size,width,height}`，
 *    原始字节在 `DATA_DIR/ai-images/<sha256>.<ext>`；这样会话快照、事件日志与
 *    每轮浏览器请求都不会携带 base64。
 * 2. **供应商请求才出现 content parts**：`materializeChatMessages` 把附件 id
 *    读成 data URL，只对 user 消息生成 `{type:'text'}` + `{type:'image_url'}`；
 *    其余消息保持字符串，工具调用 / 流式循环完全不变。
 * 3. **服务端是类型与大小的最终判定者**：不信客户端的 mime / 尺寸，按文件头
 *    嗅探并读宽高；SVG 等非位图直接拒绝。
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

import type {
  ChatContentPart,
  ChatImageAttachment,
  ChatMessage,
  ProviderChatMessage,
} from '@building-in-one/bio-plugin-ai'

/** 允许的图片类型（顺序稳定：状态接口会原样下发给界面）。 */
export const AI_IMAGE_ACCEPT = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const

export type AiImageMime = (typeof AI_IMAGE_ACCEPT)[number]

/** 图片输入的硬限制（与前端 `/api/ai/status.images` 下发的值同源）。 */
export const AI_IMAGE_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxCount: 4,
  maxDimension: 4096,
} as const

const EXTENSION_OF: Readonly<Record<AiImageMime, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

const MIME_OF_EXTENSION: Readonly<Record<string, AiImageMime>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

/** 内容寻址 id：`<64 位 sha256>.<png|jpg|webp|gif>`。 */
export const AI_IMAGE_ID_PATTERN = /^[0-9a-f]{64}\.(?:png|jpg|webp|gif)$/u

export function isAiImageId(value: unknown): value is string {
  return typeof value === 'string' && AI_IMAGE_ID_PATTERN.test(value)
}

/** 上传目录名（相对 `DATA_DIR`）。 */
export const AI_IMAGE_DIR = 'ai-images'

/** 错误结果的统一形状（路由把它折成 HTTP 帧）。 */
export interface AiImageFailure {
  readonly ok: false
  readonly status: number
  readonly code: string
  readonly message: string
}

function failure(status: number, code: string, message: string): AiImageFailure {
  return { ok: false, status, code, message }
}

/** 读取长度足够时的 16 位大端值。 */
function u16be(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  )
}

function u24le(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16)
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  )
}

/** 按文件头识别图片类型；只认允许的四种位图，不认 SVG。 */
export function sniffAiImageMime(bytes: Uint8Array): AiImageMime | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

/** 从图片头读取宽高；无法识别时返回 null（调用方拒绝）。 */
export function aiImageDimensions(
  bytes: Uint8Array,
  mime: AiImageMime,
): { readonly width: number; readonly height: number } | null {
  try {
    if (mime === 'image/png') {
      if (bytes.length < 24) return null
      return { width: u32be(bytes, 16), height: u32be(bytes, 20) }
    }
    if (mime === 'image/gif') {
      if (bytes.length < 10) return null
      return {
        width: bytes[6]! | (bytes[7]! << 8),
        height: bytes[8]! | (bytes[9]! << 8),
      }
    }
    if (mime === 'image/webp') {
      if (bytes.length < 20) return null
      const fourcc = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
      if (fourcc === 'VP8X') {
        if (bytes.length < 30) return null
        return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 }
      }
      if (fourcc === 'VP8 ') {
        if (bytes.length < 30) return null
        return {
          width: (bytes[26]! | (bytes[27]! << 8)) & 0x3fff,
          height: (bytes[28]! | (bytes[29]! << 8)) & 0x3fff,
        }
      }
      if (fourcc === 'VP8L') {
        if (bytes.length < 25 || bytes[20] !== 0x2f) return null
        const bits = u32le(bytes, 21)
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
      }
      return null
    }
    // JPEG：扫描 SOFn 段（跳过 APPn / DQT / DHT 等）。
    let offset = 2
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      while (bytes[offset] === 0xff) offset += 1
      const marker = bytes[offset]
      offset += 1
      if (marker === undefined) return null
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (offset + 2 > bytes.length) return null
      const size = u16be(bytes, offset)
      if (size < 2 || offset + size > bytes.length) return null
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (offset + 7 > bytes.length) return null
        return { width: u16be(bytes, offset + 5), height: u16be(bytes, offset + 3) }
      }
      offset += size
    }
    return null
  } catch {
    return null
  }
}

/** 安全的展示文件名：只保留 basename、去控制字符、限长；不参与磁盘路径。 */
export function aiImageDisplayName(value: unknown): string {
  const raw = typeof value === 'string' ? value : ''
  const base = raw.replace(/\\/gu, '/').split('/').pop() ?? ''
  const text = base.replace(/[\u0000-\u001f\u007f]/gu, '').trim()
  return text === '' ? 'image' : text.slice(0, 120)
}

/**
 * 把请求里的 `attachments` 解析成附件引用（严格模式，用于客户端输入校验）。
 *
 * 只接受 `{id, mime?, name?, size?, width?, height?}`；id 必须是内容寻址形状。
 * 每消息上限 `AI_IMAGE_LIMITS.maxCount` 张。数量 / 形状不对返回可读错误。
 */
export function parseImageAttachments(
  value: unknown,
): { readonly ok: true; readonly attachments: readonly ChatImageAttachment[] } | { readonly ok: false; readonly message: string } {
  if (value === undefined || value === null) return { ok: true, attachments: [] }
  if (!Array.isArray(value)) return { ok: false, message: 'attachments 必须是数组。' }
  if (value.length > AI_IMAGE_LIMITS.maxCount) {
    return { ok: false, message: `每条消息最多附带 ${AI_IMAGE_LIMITS.maxCount} 张图片。` }
  }
  const attachments: ChatImageAttachment[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: 'attachments 的每一项都必须是对象。' }
    }
    const record = item as Record<string, unknown>
    const id = record['id']
    if (!isAiImageId(id)) {
      return { ok: false, message: 'attachments[].id 必须是服务端返回的图片 id。' }
    }
    const mime = typeof record['mime'] === 'string' ? record['mime'] : undefined
    const name = typeof record['name'] === 'string' ? aiImageDisplayName(record['name']) : undefined
    const size =
      typeof record['size'] === 'number' && Number.isFinite(record['size']) && record['size'] >= 0
        ? record['size']
        : undefined
    const width =
      typeof record['width'] === 'number' && Number.isFinite(record['width']) && record['width'] > 0
        ? record['width']
        : undefined
    const height =
      typeof record['height'] === 'number' && Number.isFinite(record['height']) && record['height'] > 0
        ? record['height']
        : undefined
    attachments.push({
      id,
      ...(mime === undefined ? {} : { mime }),
      ...(name === undefined ? {} : { name }),
      ...(size === undefined ? {} : { size }),
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
    })
  }
  return { ok: true, attachments }
}

/** 一条消息是否带图片附件。 */
export function hasImageAttachments(message: unknown): boolean {
  return (
    message !== null &&
    typeof message === 'object' &&
    Array.isArray((message as ChatMessage).attachments) &&
    ((message as ChatMessage).attachments?.length ?? 0) > 0
  )
}

/** 消息列表里是否有图片（用于路由层的「图片输入开关」检查）。 */
export function messagesHaveImages(messages: readonly ChatMessage[]): boolean {
  return messages.some(hasImageAttachments)
}

export interface AiImageDescriptor extends ChatImageAttachment {
  readonly id: string
  readonly mime: AiImageMime
  readonly name: string
  readonly size: number
  readonly width: number
  readonly height: number
}

/**
 * 保存一张图片：校验 → 内容寻址写盘 → 返回描述。
 *
 * 同内容重复上传（同 sha256、同扩展名）复用同一文件；写盘用同目录临时文件 +
 * rename，失败会清理临时文件。
 */
export async function saveAiImage(options: {
  readonly dataDir: string
  readonly bytes: Uint8Array
  readonly name?: string
}): Promise<{ readonly ok: true; readonly image: AiImageDescriptor } | AiImageFailure> {
  const bytes = options.bytes
  if (bytes.byteLength === 0) {
    return failure(400, 'ai-image-empty', '图片文件为空。')
  }
  if (bytes.byteLength > AI_IMAGE_LIMITS.maxBytes) {
    return failure(
      413,
      'ai-image-too-large',
      `图片超过单张上限 ${Math.floor(AI_IMAGE_LIMITS.maxBytes / (1024 * 1024))} MB。`,
    )
  }
  const mime = sniffAiImageMime(bytes)
  if (mime === null) {
    return failure(415, 'ai-image-type-unsupported', '只支持 PNG / JPEG / WebP / GIF 图片。')
  }
  const dimensions = aiImageDimensions(bytes, mime)
  if (dimensions === null || dimensions.width <= 0 || dimensions.height <= 0) {
    return failure(422, 'ai-image-invalid', '无法读取图片尺寸；文件可能已损坏。')
  }
  if (
    dimensions.width > AI_IMAGE_LIMITS.maxDimension ||
    dimensions.height > AI_IMAGE_LIMITS.maxDimension
  ) {
    return failure(
      413,
      'ai-image-dimension-too-large',
      `图片尺寸 ${dimensions.width}×${dimensions.height} 超过上限 ${AI_IMAGE_LIMITS.maxDimension} px。`,
    )
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const extension = EXTENSION_OF[mime]
  const id = `${sha256}.${extension}`
  const dir = join(options.dataDir, AI_IMAGE_DIR)
  const target = join(dir, id)
  await mkdir(dir, { recursive: true })
  try {
    await readFile(target)
  } catch {
    const tmp = `${target}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`
    await writeFile(tmp, bytes, { mode: 0o600 })
    try {
      await rename(tmp, target)
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {})
      throw error
    }
  }
  return {
    ok: true,
    image: {
      id,
      mime,
      name: aiImageDisplayName(options.name ?? `image.${extension}`),
      size: bytes.byteLength,
      width: dimensions.width,
      height: dimensions.height,
    },
  }
}

/** 读取一张已保存图片；id 形状不合法 / 文件不存在均返回失败。 */
export async function readAiImage(
  dataDir: string,
  id: unknown,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array; readonly mime: AiImageMime }
  | AiImageFailure
> {
  if (!isAiImageId(id)) {
    return failure(400, 'ai-image-id-invalid', '图片 id 不合法。')
  }
  const extension = extname(id).slice(1)
  const mime = MIME_OF_EXTENSION[extension]
  if (mime === undefined) {
    return failure(415, 'ai-image-type-unsupported', '图片类型不受支持。')
  }
  try {
    const bytes = new Uint8Array(await readFile(join(dataDir, AI_IMAGE_DIR, id)))
    return { ok: true, bytes, mime }
  } catch {
    return failure(404, 'ai-image-not-found', `图片已不存在（${id}）；请重新选择图片。`)
  }
}

/**
 * 把会话消息转成供应商请求消息：把 user 消息里的附件引用读成 data URL
 * 的 content parts；无图片的消息保持原字符串形状（向后兼容）。
 */
export async function materializeChatMessages(options: {
  readonly messages: readonly ChatMessage[]
  readonly dataDir: string
}): Promise<
  | { readonly ok: true; readonly messages: readonly ProviderChatMessage[] }
  | AiImageFailure
> {
  const cache = new Map<string, { readonly mime: AiImageMime; readonly base64: string }>()
  const out: ProviderChatMessage[] = []
  for (const message of options.messages) {
    if (message === null || typeof message !== 'object') {
      return failure(400, 'ai-message-invalid', 'messages 的每一项都必须是对象。')
    }
    if (
      message.role !== 'system' &&
      message.role !== 'user' &&
      message.role !== 'assistant' &&
      message.role !== 'tool'
    ) {
      return failure(400, 'ai-message-invalid', `messages 里有未知 role：${String(message.role)}`)
    }
    if (message.content !== null && typeof message.content !== 'string') {
      return failure(400, 'ai-message-invalid', 'messages.content 必须是字符串或 null。')
    }
    const parsed = parseImageAttachments(message.attachments)
    if (!parsed.ok) {
      return failure(400, 'ai-image-attachment-invalid', parsed.message)
    }
    if (parsed.attachments.length > 0 && message.role !== 'user') {
      return failure(400, 'ai-image-attachment-invalid', '只有 user 消息可以附带图片。')
    }
    const base = {
      role: message.role,
      ...(message.content === undefined ? {} : { content: message.content }),
      ...(message.tool_calls === undefined ? {} : { tool_calls: message.tool_calls }),
      ...(message.tool_call_id === undefined ? {} : { tool_call_id: message.tool_call_id }),
    }
    if (parsed.attachments.length === 0) {
      out.push({ ...base, content: message.content ?? null })
      continue
    }
    const parts: ChatContentPart[] = []
    if (typeof message.content === 'string' && message.content !== '') {
      parts.push({ type: 'text', text: message.content })
    }
    for (const attachment of parsed.attachments) {
      let cached = cache.get(attachment.id)
      if (cached === undefined) {
        const read = await readAiImage(options.dataDir, attachment.id)
        if (!read.ok) return read
        cached = { mime: read.mime, base64: Buffer.from(read.bytes).toString('base64') }
        cache.set(attachment.id, cached)
      }
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${cached.mime};base64,${cached.base64}` },
      })
    }
    out.push({ ...base, content: parts })
  }
  return { ok: true, messages: out }
}
