/**
 * 图片附件的客户端工具：引用归一化、文件校验、上传与展示 URL。
 *
 * 这一层不接触 DOM（除了 `File`/`Blob` 按需取字段），因此 runtime、
 * context-budget 与 Node 单测都能直接导入；上传函数再按需调用注入的 fetch。
 * 同时负责从 DataTransfer / clipboardData 里识别图片文件（供粘贴与拖放复用）。
 *
 * 会话/历史里始终只保存 `{id,mime,name,size,width,height}` 这类**引用**，
 * 原始字节通过 `GET /api/ai/images/:id` 加载，base64 只在服务端供应商请求里出现。
 */

import { t } from './i18n.js'

/** 图片 id 的形状：`<sha256>.<png|jpg|webp|gif>`。与服务端同源。 */
export const AI_IMAGE_ID_PATTERN = /^[0-9a-f]{64}\.(?:png|jpg|webp|gif)$/u

/** 默认允许类型；面板会用 `/api/ai/status.images.accept` 覆盖。 */
export const AI_IMAGE_ACCEPT = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

/** 默认限制（仅用于状态尚未读到时的按钮/选图校验；服务端是最终判定者）。 */
export const AI_IMAGE_DEFAULT_LIMITS = Object.freeze({
  maxBytes: 10 * 1024 * 1024,
  maxCount: 4,
  maxDimension: 4096,
})

const MIME_EXTENSIONS = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
})

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/gu

function cleanName(value) {
  if (typeof value !== 'string') return 'image'
  const base = value.replace(/\\/gu, '/').split('/').pop() ?? ''
  const text = base.replace(CONTROL_CHARS, '').trim()
  return text === '' ? 'image' : text.slice(0, 120)
}

/**
 * 归一化一条附件引用；形状不合法返回 null。
 *
 * 只保留协议认识的字段；id 必须是内容寻址形状。不接受 data URL / 任意 URL。
 */
export function normalizeImageAttachment(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const id = value.id
  if (typeof id !== 'string' || !AI_IMAGE_ID_PATTERN.test(id)) return null
  const mime =
    typeof value.mime === 'string' && Object.hasOwn(MIME_EXTENSIONS, value.mime)
      ? value.mime
      : undefined
  const name = typeof value.name === 'string' ? cleanName(value.name) : undefined
  const size =
    typeof value.size === 'number' && Number.isFinite(value.size) && value.size >= 0
      ? value.size
      : undefined
  const width =
    typeof value.width === 'number' && Number.isFinite(value.width) && value.width > 0
      ? value.width
      : undefined
  const height =
    typeof value.height === 'number' && Number.isFinite(value.height) && value.height > 0
      ? value.height
      : undefined
  return {
    id,
    ...(mime === undefined ? {} : { mime }),
    ...(name === undefined ? {} : { name }),
    ...(size === undefined ? {} : { size }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  }
}

/**
 * 归一化一组附件引用（默认最多 4 张，超出丢弃）。
 *
 * 非数组 / 非对象条目跳过；这是对会话快照与直接调用方的防御层，服务端
 * 对进入 chat 的消息仍会再严格校验一次。
 */
export function normalizeImageAttachments(value, options = {}) {
  if (!Array.isArray(value)) return []
  const maxCount =
    Number.isInteger(options.maxCount) && options.maxCount > 0 ? options.maxCount : 4
  const out = []
  for (const item of value) {
    if (out.length >= maxCount) break
    const normalized = normalizeImageAttachment(item)
    if (normalized !== null) out.push(normalized)
  }
  return out
}

/** 一条消息是否带了合法图片引用。 */
export function hasImageAttachments(message) {
  return (
    message !== null &&
    typeof message === 'object' &&
    Array.isArray(message.attachments) &&
    message.attachments.some((item) => normalizeImageAttachment(item) !== null)
  )
}

/**
 * 图片的展示 URL（id 已验证，仍编码以免旧数据里出现异常字符）。
 *
 * 图片按工作区存在项目目录；传入 `projectId` 时服务端去对应项目取图，
 * 不传则回到 unfiled 中央作用域（兼容旧调用与验收脚本）。
 */
export function imageUrlOf(id, options = {}) {
  const base = `/api/ai/images/${encodeURIComponent(id)}`
  const projectId =
    options !== null && typeof options === 'object' && typeof options.projectId === 'string'
      ? options.projectId
      : ''
  return projectId === '' ? base : `${base}?projectId=${encodeURIComponent(projectId)}`
}

/** 从文件名推断类型（浏览器 File.type 为空时兜底）。 */
function inferMimeFromName(name) {
  const lower = typeof name === 'string' ? name.toLowerCase() : ''
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return ''
}

const IMAGE_NAME_PATTERN = /\.(?:png|jpe?g|webp|gif|svg)$/iu

/**
 * 拖放/剪贴板里的文件是否“看起来像图片”。
 *
 * 这里故意比 `validateImageFile` 宽：SVG / BMP 等也先由 AI 面板接管，
 * 再给出可读的“只支持…”提示；否则它们会被全局拖放逻辑当成项目文件打开，
 * 错误更不直观。真正允许上传的类型仍由 `validateImageFile` 限定四种位图。
 */
export function isImageFileLike(file) {
  if (file === null || typeof file !== 'object' || Array.isArray(file)) return false
  const type = typeof file.type === 'string' ? file.type.toLowerCase() : ''
  if (type.startsWith('image/')) return true
  return typeof file.name === 'string' && IMAGE_NAME_PATTERN.test(file.name)
}

/**
 * DataTransfer / clipboardData 是否含图片文件（用于 dragover 判定能否接管）。
 *
 * 不能只看 `files`：dragover 阶段某些浏览器只暴露 `items[].type`，
 * 且 `getAsFile()` 可能要到 drop 才拿得到；这里按“文件或 items 的 image/*”
 * 做判定，真正取文件仍走 `imageFilesFromTransfer`。
 */
export function transferHasImage(transfer) {
  if (transfer === null || typeof transfer !== 'object') return false
  const files = transfer.files
  if (files !== null && files !== undefined) {
    for (let index = 0; index < (files.length ?? 0); index += 1) {
      if (isImageFileLike(files[index])) return true
    }
  }
  const items = transfer.items
  if (items !== null && items !== undefined) {
    for (let index = 0; index < (items.length ?? 0); index += 1) {
      const item = items[index]
      if (item === null || typeof item !== 'object') continue
      if (item.kind !== 'file') continue
      const type = typeof item.type === 'string' ? item.type.toLowerCase() : ''
      if (type.startsWith('image/')) return true
      let file = null
      try {
        file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
      } catch {
        file = null
      }
      if (file !== null && isImageFileLike(file)) return true
    }
  }
  return false
}

/**
 * 从 DataTransfer / clipboardData 取图片文件（过滤掉非图片文件）。
 *
 * 优先用 `files`（drop / paste 时已就绪）；没有图片文件时再遍历
 * `items[].getAsFile()`（部分浏览器只在这里提供剪贴板图片）。非图片文件
 * 不返回，调用方据此把“全局打开文件”的原行为留给非图片拖放。
 */
export function imageFilesFromTransfer(transfer) {
  if (transfer === null || typeof transfer !== 'object') return []
  const out = []
  const files = transfer.files
  if (files !== null && files !== undefined) {
    for (let index = 0; index < (files.length ?? 0); index += 1) {
      const file = files[index]
      if (isImageFileLike(file)) out.push(file)
    }
  }
  if (out.length > 0) return out
  const items = transfer.items
  if (items !== null && items !== undefined) {
    for (let index = 0; index < (items.length ?? 0); index += 1) {
      const item = items[index]
      if (item === null || typeof item !== 'object' || item.kind !== 'file') continue
      let file = null
      try {
        file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
      } catch {
        file = null
      }
      if (file !== null && isImageFileLike(file)) out.push(file)
    }
  }
  return out
}

/**
 * 选图时的本地校验（类型 / 大小 / 空文件）。
 *
 * 像素尺寸限制由服务端读取文件头后判定；前端不抢先拒绝，避免把能处理的
 * 图片误挡在门外。返回可读错误（`code` 供测试与分支）。
 */
export function validateImageFile(file, limits = {}) {
  const accept = Array.isArray(limits.accept) && limits.accept.length > 0 ? limits.accept : AI_IMAGE_ACCEPT
  const maxBytes =
    Number.isFinite(limits.maxBytes) && limits.maxBytes > 0
      ? limits.maxBytes
      : AI_IMAGE_DEFAULT_LIMITS.maxBytes
  if (file === null || typeof file !== 'object') {
    return { ok: false, code: 'invalid-file', message: t('ai.image.invalid-file') }
  }
  const name = cleanName(file.name)
  const fileType = typeof file.type === 'string' ? file.type.trim().toLowerCase() : ''
  // 仅当浏览器 File.type 为空时才按文件名后缀兜底，防止显式不支持的 MIME（如 image/svg+xml 改名 .png）绕过前置校验（ADR-0083 P3-8）。
  const mime = fileType !== '' ? fileType : inferMimeFromName(name)
  if (!accept.includes(mime)) {
    return {
      ok: false,
      code: 'unsupported-type',
      message: t('ai.image.error.type'),
    }
  }
  const size = typeof file.size === 'number' ? file.size : 0
  if (!(size > 0)) {
    return { ok: false, code: 'empty', message: t('ai.image.error.empty') }
  }
  if (size > maxBytes) {
    const mb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10
    return {
      ok: false,
      code: 'too-large',
      message: t('ai.image.error.too-large-file', { mb }),
    }
  }
  return { ok: true, mime, name, size }
}

/** 把服务端某些错误体折成一行可读文本（图片上传用 `{ok:false,error:{code,message}}`）。 */
function uploadErrorOf(payload, status) {
  const error = payload !== null && typeof payload === 'object' ? payload.error : undefined
  if (typeof error === 'string' && error !== '') return { code: 'upload-failed', message: error }
  if (error !== null && typeof error === 'object') {
    const code = typeof error.code === 'string' ? error.code : 'upload-failed'
    const message = typeof error.message === 'string' ? error.message : ''
    if (message !== '') return { code, message }
  }
  return {
    code: 'upload-failed',
    message: t('ai.image.upload.http-failed', { status }),
  }
}

/**
 * 上传一张图片的原始字节；返回 `{ok:true,image}` 或 `{ok:false,code,message}`。
 *
 * 用 `application/octet-stream` 发原始字节（不是 base64 JSON）：既避开本地
 * 变更守卫的简单类型限制，也不把图片放大 4/3；文件名走 query 只用于展示。
 * 中止（AbortError）原样抛出，由调用方按“停止发送”处理。
 */
export async function uploadImageFile(file, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return { ok: false, code: 'unsupported', message: t('ai.image.upload.unsupported') }
  }
  const name = cleanName(options.name ?? file?.name)
  const projectId =
    typeof options.projectId === 'string' && options.projectId !== '' ? options.projectId : ''
  const url =
    `/api/ai/images?name=${encodeURIComponent(name)}` +
    (projectId === '' ? '' : `&projectId=${encodeURIComponent(projectId)}`)
  let response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/octet-stream',
      },
      body: file,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    return { ok: false, code: 'network', message: t('ai.image.upload.network') }
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    // 不是 JSON：按 HTTP 状态给可读错误
  }
  if (response.ok && payload !== null && typeof payload === 'object' && payload.ok === true) {
    const image = normalizeImageAttachment(payload.image)
    if (image !== null) return { ok: true, image }
    return { ok: false, code: 'upload-failed', message: t('ai.image.upload.incomplete') }
  }
  return { ok: false, ...uploadErrorOf(payload, response.status) }
}
