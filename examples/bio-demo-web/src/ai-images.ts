/**
 * AI 助手的图片输入：上传、存储、读取与「发给供应商前」的 content parts 转换（ADR-0081；ADR-0083 Batch 3 加固）。
 *
 * 三条边界：
 * 1. **会话只存引用**：`ChatMessage.attachments` 里是 `{id,mime,name,size,width,height}`，
 *    原始字节在 `DATA_DIR/ai-images/<sha256>.<ext>`；这样会话快照、事件日志与
 *    每轮浏览器请求都不会携带 base64。
 * 2. **供应商请求才出现 content parts**：`materializeChatMessages` 把附件 id
 *    读成 data URL，只对 user 消息生成 `{type:'text'}` + `{type:'image_url'}`；
 *    跨消息强制总张数与总字节上限（防 OOM DoS），且关闭图片输入或历史图失效时
 *    自动降级为文本占位符而非锁死整条会话。
 * 3. **服务端是类型与大小的最终判定者**：不信客户端的 mime / 尺寸，按完整文件头
 *    魔数嗅探并校验帧头读宽高；SVG 等非位图直接拒绝。
 */

import { createHash } from 'node:crypto'
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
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

/** 跨消息 Base64 展开总上限（防多轮/恶意重复引用导致 V8 OOM，ADR-0083 P1-6）。 */
export const AI_IMAGE_MATERIALIZE_LIMITS = {
  maxTotalImages: 12,
  maxTotalBytes: 32 * 1024 * 1024,
} as const

/** `DATA_DIR/ai-images/` 默认总容量配额（512 MiB，可通过 `BIO_AI_IMAGES_MAX_BYTES` 覆盖，ADR-0083 P2-11）。 */
export const DEFAULT_AI_IMAGES_MAX_BYTES = 512 * 1024 * 1024

/** 未被会话引用的图片默认宽限期（10 分钟，避免正在上传尚未落盘会话的新图被误删）。 */
export const DEFAULT_AI_IMAGES_GC_GRACE_MS = 10 * 60 * 1000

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

const AI_IMAGE_MIME_SET = new Set<string>(AI_IMAGE_ACCEPT)

/** 内容寻址 id：`<64 位 sha256>.<png|jpg|webp|gif>`。 */
export const AI_IMAGE_ID_PATTERN = /^[0-9a-f]{64}\.(?:png|jpg|webp|gif)$/u
const AI_IMAGE_ID_GLOBAL_PATTERN = /[0-9a-f]{64}\.(?:png|jpg|webp|gif)/gu

export function isAiImageId(value: unknown): value is string {
  return typeof value === 'string' && AI_IMAGE_ID_PATTERN.test(value)
}

/** 上传目录名（相对 `DATA_DIR`）。 */
export const AI_IMAGE_DIR = 'ai-images'

/** 会话快照目录名（与 `ai-sessions.ts` 同源，用于孤儿图片 GC 扫描）。 */
const AI_SESSIONS_DIR = 'ai-sessions'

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

/** 按完整文件头魔数识别图片类型；只认允许的四种位图，不认 SVG（ADR-0083 P3-8）。 */
export function sniffAiImageMime(bytes: Uint8Array): AiImageMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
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

/** 从图片头读取宽高；严格校验 IHDR / VP8 同步字节 / JPEG SOS 边界，无法识别时返回 null。 */
export function aiImageDimensions(
  bytes: Uint8Array,
  mime: AiImageMime,
): { readonly width: number; readonly height: number } | null {
  try {
    if (mime === 'image/png') {
      if (bytes.length < 24) return null
      // PNG 第一个块必须是 IHDR（0x49 0x48 0x44 0x52）
      if (
        bytes[12] !== 0x49 ||
        bytes[13] !== 0x48 ||
        bytes[14] !== 0x44 ||
        bytes[15] !== 0x52
      ) {
        return null
      }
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
        // VP8 关键帧同步码必须为 0x9d 0x01 0x2a
        if (
          bytes.length < 30 ||
          bytes[23] !== 0x9d ||
          bytes[24] !== 0x01 ||
          bytes[25] !== 0x2a
        ) {
          return null
        }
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
    // JPEG：扫描 SOFn 段（跳过 APPn / DQT / DHT 等；遇到 SOS 0xDA 停止避免误扫描熵编码数据）。
    let offset = 2
    while (offset + 2 <= bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
      const marker = bytes[offset]
      offset += 1
      if (marker === undefined) return null
      // 0x00 为字节填充，0xDA 为扫描开始（SOS，后面是压缩熵数据，不再含 SOF 头）
      if (marker === 0x00) continue
      if (marker === 0xda || marker === 0xd9) return null
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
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
 * 只接受 `{id, mime?, name?, size?, width?, height?}`；id 必须是内容寻址形状；
 * 单消息内按 `id` 去重，`mime` 仅接受允许白名单（否则按扩展名推导，ADR-0083 P1-6 / P3-7）。
 */
export function parseImageAttachments(
  value: unknown,
): { readonly ok: true; readonly attachments: readonly ChatImageAttachment[] } | { readonly ok: false; readonly message: string } {
  if (value === undefined || value === null) return { ok: true, attachments: [] }
  if (!Array.isArray(value)) return { ok: false, message: 'attachments 必须是数组。' }
  if (value.length > AI_IMAGE_LIMITS.maxCount) {
    return { ok: false, message: `每条消息最多附带 ${AI_IMAGE_LIMITS.maxCount} 张图片。` }
  }
  const seenIds = new Set<string>()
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
    if (seenIds.has(id)) continue
    seenIds.add(id)
    const rawMime = typeof record['mime'] === 'string' ? record['mime'].trim().toLowerCase() : ''
    const derivedMime = MIME_OF_EXTENSION[extname(id).slice(1)]
    const mime = AI_IMAGE_MIME_SET.has(rawMime) ? (rawMime as AiImageMime) : derivedMime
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

/** 消息列表里是否有图片。 */
export function messagesHaveImages(messages: readonly ChatMessage[]): boolean {
  return messages.some(hasImageAttachments)
}

/** 最后一条 user 消息是否带图片附件（关闭图片输入时只拒绝本轮新图，不锁死含历史图的会话，ADR-0083 P1-7）。 */
export function latestUserMessageHasImages(messages: readonly ChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (msg?.role === 'user') return hasImageAttachments(msg)
  }
  return false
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
 * 扫描 `DATA_DIR/ai-sessions/*.json` 收集活跃引用的图片 id，并按宽限期与目录配额清理孤儿图片与残留 `.tmp-*`（ADR-0083 P2-11）。
 */
export async function gcAiImages(options: {
  readonly dataDir: string
  readonly maxBytes?: number
  readonly graceMs?: number
  readonly keepId?: string
}): Promise<{ readonly removed: number; readonly reclaimedBytes: number }> {
  const imagesDir = join(options.dataDir, AI_IMAGE_DIR)
  const sessionsDir = join(options.dataDir, AI_SESSIONS_DIR)
  const maxBytes =
    options.maxBytes ??
    (() => {
      const envRaw = Number(process.env['BIO_AI_IMAGES_MAX_BYTES'])
      return Number.isFinite(envRaw) && envRaw > 0 ? envRaw : DEFAULT_AI_IMAGES_MAX_BYTES
    })()
  const graceMs = Math.max(0, options.graceMs ?? DEFAULT_AI_IMAGES_GC_GRACE_MS)

  let entries: string[]
  try {
    entries = await readdir(imagesDir)
  } catch {
    return { removed: 0, reclaimedBytes: 0 }
  }

  let removed = 0
  let reclaimedBytes = 0

  // 1. 收集所有会话快照中仍在引用的图片 id
  const liveIds = new Set<string>()
  if (options.keepId !== undefined) liveIds.add(options.keepId)
  try {
    const sessionFiles = await readdir(sessionsDir)
    for (const file of sessionFiles) {
      if (!file.endsWith('.json')) continue
      try {
        const text = await readFile(join(sessionsDir, file), 'utf8')
        for (const match of text.matchAll(AI_IMAGE_ID_GLOBAL_PATTERN)) {
          liveIds.add(match[0])
        }
      } catch {
        // 单个会话文件不可读时跳过
      }
    }
  } catch {
    // 会话目录不存在时仅执行临时文件与配额回收
  }

  const now = Date.now()
  const files: Array<{
    readonly id: string
    readonly path: string
    readonly size: number
    readonly mtimeMs: number
    readonly live: boolean
  }> = []
  let totalBytes = 0

  for (const name of entries) {
    const full = join(imagesDir, name)
    if (name.includes('.tmp-')) {
      try {
        const info = await stat(full)
        if (now - info.mtimeMs >= Math.min(graceMs, 60_000)) {
          await rm(full, { force: true })
          removed += 1
          reclaimedBytes += info.size
        }
      } catch {
        // 忽略并发移除
      }
      continue
    }
    if (!isAiImageId(name)) continue
    try {
      const info = await stat(full)
      if (!info.isFile()) continue
      const live = liveIds.has(name)
      // 超过宽限期的孤儿文件优先直接回收
      if (!live && graceMs > 0 && now - info.mtimeMs >= graceMs) {
        await rm(full, { force: true })
        removed += 1
        reclaimedBytes += info.size
        continue
      }
      if (!live && graceMs === 0) {
        await rm(full, { force: true })
        removed += 1
        reclaimedBytes += info.size
        continue
      }
      totalBytes += info.size
      files.push({ id: name, path: full, size: info.size, mtimeMs: info.mtimeMs, live })
    } catch {
      // 忽略并发移除
    }
  }

  // 2. 若仍超出总容量配额：优先淘汰最旧的未引用文件，再淘汰最旧文件（绝不删 keepId）
  if (Number.isFinite(maxBytes) && maxBytes > 0 && totalBytes > maxBytes) {
    files.sort((a, b) => {
      if (a.live !== b.live) return a.live ? 1 : -1
      return a.mtimeMs - b.mtimeMs
    })
    for (const item of files) {
      if (totalBytes <= maxBytes) break
      if (item.id === options.keepId) continue
      try {
        await rm(item.path, { force: true })
        totalBytes -= item.size
        removed += 1
        reclaimedBytes += item.size
      } catch {
        // 跳过删除失败项
      }
    }
  }

  return { removed, reclaimedBytes }
}

/**
 * 保存一张图片：校验 → 内容寻址写盘 → 返回描述。
 *
 * 同内容重复上传（同 sha256、同扩展名）经 `access()` 零分配判重并复用同一文件；
 * 写盘使用 `flag: 'wx'` 临时文件 + `rename`，失败一定清理临时文件。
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
  let alreadyExists = false
  try {
    await access(target)
    alreadyExists = true
  } catch {
    // 尚不存在，写入新文件
  }
  if (!alreadyExists) {
    const tmp = `${target}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`
    try {
      await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 })
      try {
        await rename(tmp, target)
      } catch (renameError) {
        try {
          await access(target)
          await rm(tmp, { force: true }).catch(() => {})
        } catch {
          throw renameError
        }
      }
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {})
      throw error
    }
    void gcAiImages({ dataDir: options.dataDir, keepId: id }).catch(() => {})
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

/** 读取一张已保存图片；id 形状不合法 / 文件不存在均返回失败（零多余拷贝）。 */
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
    // Buffer 本身就是 Uint8Array 子类，直接返回避免额外拷贝（ADR-0083 P1-6）。
    const bytes = await readFile(join(dataDir, AI_IMAGE_DIR, id))
    return { ok: true, bytes, mime }
  } catch {
    return failure(404, 'ai-image-not-found', `图片已不存在（${id}）；请重新选择图片。`)
  }
}

function appendPlaceholder(content: string | null | undefined, note: string): string {
  const text = typeof content === 'string' ? content.trim() : ''
  return text === '' ? note : `${text}\n${note}`
}

/**
 * 把会话消息转成供应商请求消息：把 user 消息里的附件引用读成 data URL
 * 的 content parts；无图片的消息保持原字符串形状（向后兼容）。
 *
 * ADR-0083 加固：
 *  - 跨消息限制总图片分片数与总解码字节数（超限返回 413 `ai-images-payload-too-large`）；
 *  - `allowHistoricalImages === false` 时历史轮次图片降级为文本占位符，不锁死纯文本续聊；
 *  - 历史轮次缺失磁盘图片（如被 GC 回收）时降级为文本占位符，仅当前最新一轮缺失才报 404。
 */
export async function materializeChatMessages(options: {
  readonly messages: readonly ChatMessage[]
  readonly dataDir: string
  readonly allowHistoricalImages?: boolean
  readonly maxTotalImages?: number
  readonly maxTotalBytes?: number
}): Promise<
  | { readonly ok: true; readonly messages: readonly ProviderChatMessage[] }
  | AiImageFailure
> {
  const allowHistoricalImages = options.allowHistoricalImages !== false
  const maxTotalImages = options.maxTotalImages ?? AI_IMAGE_MATERIALIZE_LIMITS.maxTotalImages
  const maxTotalBytes = options.maxTotalBytes ?? AI_IMAGE_MATERIALIZE_LIMITS.maxTotalBytes

  let lastUserIndex = -1
  for (let i = options.messages.length - 1; i >= 0; i -= 1) {
    if (options.messages[i]?.role === 'user') {
      lastUserIndex = i
      break
    }
  }

  const cache = new Map<
    string,
    { readonly mime: AiImageMime; readonly base64: string; readonly byteLength: number }
  >()
  const out: ProviderChatMessage[] = []
  let totalImages = 0
  let totalBytes = 0

  for (let index = 0; index < options.messages.length; index += 1) {
    const message = options.messages[index]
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

    const isHistorical = index < lastUserIndex
    if (isHistorical && !allowHistoricalImages) {
      const names = parsed.attachments.map((item) => item.name ?? item.id).join('、')
      out.push({
        ...base,
        content: appendPlaceholder(message.content, `[历史图片已省略：${names}]`),
      })
      continue
    }

    const parts: ChatContentPart[] = []
    const degradedNotes: string[] = []
    if (typeof message.content === 'string' && message.content !== '') {
      parts.push({ type: 'text', text: message.content })
    }
    for (const attachment of parsed.attachments) {
      let cached = cache.get(attachment.id)
      if (cached === undefined) {
        const read = await readAiImage(options.dataDir, attachment.id)
        if (!read.ok) {
          if (isHistorical && read.status === 404) {
            degradedNotes.push(`[历史图片已不可用：${attachment.name ?? attachment.id}]`)
            continue
          }
          return read
        }
        const buf = Buffer.from(read.bytes.buffer, read.bytes.byteOffset, read.bytes.byteLength)
        cached = {
          mime: read.mime,
          base64: buf.toString('base64'),
          byteLength: read.bytes.byteLength,
        }
        cache.set(attachment.id, cached)
      }
      totalImages += 1
      totalBytes += cached.byteLength
      if (totalImages > maxTotalImages) {
        return failure(
          413,
          'ai-images-payload-too-large',
          `单次请求累计图片数量超过上限（最多 ${maxTotalImages} 张）；请使用 /compact 压缩历史或减少图片后重试。`,
        )
      }
      if (totalBytes > maxTotalBytes) {
        return failure(
          413,
          'ai-images-payload-too-large',
          `单次请求累计图片体积超过上限（最多 ${Math.floor(maxTotalBytes / (1024 * 1024))} MB）；请使用 /compact 压缩历史或缩小图片后重试。`,
        )
      }
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${cached.mime};base64,${cached.base64}` },
      })
    }
    if (degradedNotes.length > 0) {
      parts.push({ type: 'text', text: degradedNotes.join(' ') })
    }
    if (parts.every((part) => part.type === 'text')) {
      const merged = parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
      out.push({ ...base, content: merged })
    } else {
      out.push({ ...base, content: parts })
    }
  }
  return { ok: true, messages: out }
}
