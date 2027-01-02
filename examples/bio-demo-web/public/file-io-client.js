/**
 * **宿主文件 IO 客户端纯逻辑**（M0）：`api.fileIO` 里可单测的部分。
 *
 * 浏览器宿主（`public/app.js`）只在这里之外做 DOM：建 `<input type=file>`、
 * 弹「本机路径」对话框、调 `window.__BIO_HOST__.fileDialog.open`。本模块
 * 不碰 `document` / `window`，`node --test` 可直接跑：
 *
 *  - `requiresPathPrompt(capabilities, allowPath)`：要不要走路径输入；
 *  - `formatCapabilitiesHint(capabilities)`：允许根 / 上限提示文案；
 *  - `toSourcePayload(source)`：客户端来源 → 统一 `FileSource` 线上载荷；
 *  - `readSourceAsBase64(source)`：上传字节 → base64（分块，避免栈溢出）；
 *  - `createCapabilitiesCache({...})`：`GET /api/file-io` 的缓存 / 刷新；
 *  - `normalizeCapabilities(raw)`：把服务端响应补成稳定形状（fail-closed）。
 *
 * 契约（与服务端 `examples/bio-demo-web/src/file-source.ts` 一致）：
 *
 * ```ts
 * type FileSource =
 *   | { kind: 'upload'; name: string; bytesBase64: string }
 *   | { kind: 'path'; name?: string; path: string }
 * ```
 *
 * 客户端 `pick` 返回的**内存来源**是 `{ kind:'upload', name, bytes }` 或
 * `{ kind:'path', path, name? }`；`bytes` 只在浏览器里存在，发请求前用
 * `toSourcePayload()` 转成 base64。
 */

import { registerCatalog, t } from '@building-in-one/bio-i18n'

/** 文件 IO 纯逻辑层的词条：错误、上限提示与单位都要随语言切换。 */
export const FILE_IO_MESSAGES = {
  'zh-CN': {
    'fileio.unknown-error': '未知错误',
    'fileio.unknown-size': '未知大小',
    'fileio.bytes': '{value} 字节',
    'fileio.limit': '单个文件上限 {limit}',
    'fileio.hint.no-local':
      '本机路径不可用：服务端未开放本机文件（Web 部署默认关闭）。请改用「上传文件」（{limit}）。',
    'fileio.roots.none': '（服务器未配置可读取的本机目录）',
    'fileio.roots.separator': '、',
    'fileio.hint.local': '允许的本机目录：{roots}。{limit}；越界路径会被服务端拒绝。',
    'fileio.no-fetch': '当前环境没有 fetch，无法读取文件 IO 能力。',
    'fileio.load-failed': '读取文件 IO 能力失败：{message}',
    'fileio.http-failed': '读取文件 IO 能力失败（HTTP {status}）：{detail}',
    'fileio.response-unreadable': '响应不可读',
    'fileio.download-needs-bytes': '下载需要字节：请传入 Uint8Array / ArrayBuffer。',
    'fileio.no-download': '当前环境没有下载实现。',
  },
  'en-US': {
    'fileio.unknown-error': 'Unknown error',
    'fileio.unknown-size': 'Unknown size',
    'fileio.bytes': '{value} bytes',
    'fileio.limit': 'Max file size {limit}',
    'fileio.hint.no-local':
      'Local paths are unavailable: the server has not enabled local files (off by default in web deployments). Use "Upload file" instead ({limit}).',
    'fileio.roots.none': '(no readable local directories configured on the server)',
    'fileio.roots.separator': ', ',
    'fileio.hint.local':
      'Allowed local directories: {roots}. {limit}; paths outside them are rejected by the server.',
    'fileio.no-fetch': 'This environment has no fetch; file IO capabilities cannot be read.',
    'fileio.load-failed': 'Failed to read file IO capabilities: {message}',
    'fileio.http-failed': 'Failed to read file IO capabilities (HTTP {status}): {detail}',
    'fileio.response-unreadable': 'response unreadable',
    'fileio.download-needs-bytes': 'Download needs bytes: pass a Uint8Array or ArrayBuffer.',
    'fileio.no-download': 'This environment has no download implementation.',
  },
}

registerCatalog('demo-file-io', FILE_IO_MESSAGES)

/** 能力端点。 */
export const FILE_IO_ENDPOINT = '/api/file-io'

/** 与服务端缺省同口径：单文件 200 MB。 */
export const DEFAULT_MAX_UPLOAD_BYTES = 200 * 1024 * 1024

/** 分块编码的块大小：`String.fromCharCode(...chunk)` 的参数个数上限保护。 */
const BASE64_CHUNK_BYTES = 0x8000

function messageOf(error) {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return t('fileio.unknown-error')
  }
}

/** 人类可读大小（与服务端提示同一量级；只用于文案）。 */
export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return t('fileio.unknown-size')
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(0)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return t('fileio.bytes', { value: Math.round(value) })
}

/**
 * 把服务端能力补成稳定形状（缺字段一律 fail-closed）。
 *
 * `upload` 恒为 true（端点就是上传入口）；`localFiles` / `serverFiles` 只有
 * 明确的 `true` 才算开；`roots` 只保留非空字符串；`maxUploadBytes` 非法时
 * 回退 200 MB。
 */
export function normalizeCapabilities(raw) {
  const caps = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const roots = Array.isArray(caps.roots)
    ? caps.roots
        .filter((root) => typeof root === 'string' && root.trim() !== '')
        .map((root) => root.trim())
    : []
  const maxUploadBytes =
    Number.isSafeInteger(caps.maxUploadBytes) && caps.maxUploadBytes > 0
      ? caps.maxUploadBytes
      : DEFAULT_MAX_UPLOAD_BYTES
  return {
    upload: true,
    localFiles: caps.localFiles === true,
    serverFiles: caps.serverFiles === true,
    maxUploadBytes,
    roots,
  }
}

/**
 * 是否需要「本机路径」输入框。
 *
 * 只有调用方明确允许路径（`allowPath`）且**服务端**声明 `localFiles===true`
 * 时才走路径；Web 部署默认 false，于是老实地退回上传。
 */
export function requiresPathPrompt(capabilities, allowPath) {
  return allowPath === true && capabilities !== null && typeof capabilities === 'object' &&
    capabilities.localFiles === true
}

/**
 * 能力提示（允许根 + 单文件上限）。路径对话框、错误文案都用同一份。
 *
 * 不把能力说成"可用"：`localFiles=false` 时明确给出可操作替代（上传）。
 */
export function formatCapabilitiesHint(capabilities) {
  const caps = normalizeCapabilities(capabilities)
  const limit = t('fileio.limit', { limit: formatBytes(caps.maxUploadBytes) })
  if (!caps.localFiles) {
    return t('fileio.hint.no-local', { limit })
  }
  const roots =
    caps.roots.length === 0
      ? t('fileio.roots.none')
      : caps.roots.join(t('fileio.roots.separator'))
  return t('fileio.hint.local', { roots, limit })
}

/** 展示用的文件名（路径来源没有 `name` 时取路径最后一段）。 */
export function sourceDisplayName(source) {
  if (source === null || typeof source !== 'object') return ''
  if (typeof source.name === 'string' && source.name.trim() !== '') return source.name.trim()
  if (typeof source.path === 'string' && source.path.trim() !== '') {
    const parts = source.path.trim().split(/[\\/]+/u)
    return parts[parts.length - 1] ?? source.path.trim()
  }
  return ''
}

/** 字节 → 标准 base64（浏览器 `btoa`；分块避免大文件打爆调用栈）。 */
function bytesToBase64(bytes) {
  if (bytes.length === 0) return ''
  const parts = []
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_BYTES, bytes.length))
    parts.push(String.fromCharCode(...chunk))
  }
  return btoa(parts.join(''))
}

/**
 * 读取来源的 base64（上传来源）；路径来源 / 非法来源返回 `null`。
 *
 * `bytesBase64` 已存在时直接复用（验收脚本可以预编码，避免浏览器里再转一遍）。
 */
export function readSourceAsBase64(source) {
  if (source === null || typeof source !== 'object') return null
  if (typeof source.bytesBase64 === 'string' && source.bytesBase64 !== '') {
    return source.bytesBase64
  }
  const bytes = source.bytes
  if (bytes instanceof Uint8Array) return bytesToBase64(bytes)
  if (bytes instanceof ArrayBuffer) return bytesToBase64(new Uint8Array(bytes))
  if (Array.isArray(bytes)) return bytesToBase64(Uint8Array.from(bytes))
  return null
}

/**
 * 内存来源 → 统一线上 `FileSource`。
 *
 * 返回 `null` 表示来源形状不对（调用方应给出可读错误，而不是发一个坏请求）。
 * `upload` 的 `name` 缺省 `upload.bin`（与端点缺省一致）。
 */
export function toSourcePayload(source) {
  if (source === null || typeof source !== 'object') return null
  if (source.kind === 'upload') {
    const bytesBase64 = readSourceAsBase64(source)
    if (typeof bytesBase64 !== 'string' || bytesBase64 === '') return null
    const name =
      typeof source.name === 'string' && source.name.trim() !== ''
        ? source.name.trim()
        : 'upload.bin'
    return { kind: 'upload', name, bytesBase64 }
  }
  if (source.kind === 'path') {
    if (typeof source.path !== 'string' || source.path.trim() === '') return null
    const payload = { kind: 'path', path: source.path.trim() }
    if (typeof source.name === 'string' && source.name.trim() !== '') {
      payload.name = source.name.trim()
    }
    return payload
  }
  return null
}

/**
 * `GET /api/file-io` 的缓存读取器。
 *
 * - 默认命中缓存；`load({ refresh:true })` 强制重新请求；
 * - 并发调用复用同一个 promise（首屏多个插件同时要能力时不打 N 次）；
 * - 响应形状不认识 / HTTP 失败 → 抛出可读错误（调用方决定提示 or 降级）。
 *
 * @param {{ fetchImpl?: typeof fetch, endpoint?: string }} [options]
 */
export function createCapabilitiesCache(options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {}
  const endpoint = typeof opts.endpoint === 'string' && opts.endpoint !== '' ? opts.endpoint : FILE_IO_ENDPOINT
  let cached = null
  let inflight = null

  const load = async ({ refresh = false } = {}) => {
    if (refresh !== true && cached !== null) return cached
    if (inflight !== null) return inflight
    const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch
    if (typeof fetchImpl !== 'function') throw new Error(t('fileio.no-fetch'))
    inflight = (async () => {
      let response
      try {
        response = await fetchImpl(endpoint, { headers: { accept: 'application/json' } })
      } catch (error) {
        throw new Error(t('fileio.load-failed', { message: messageOf(error) }))
      }
      let text = ''
      try {
        text = await response.text()
      } catch {
        text = ''
      }
      let body = null
      try {
        body = text.trim() === '' ? null : JSON.parse(text)
      } catch {
        body = null
      }
      if (response.ok !== true || body === null || typeof body !== 'object' || body.ok !== true) {
        const detail =
          body !== null && typeof body === 'object' && body.error !== null && typeof body.error === 'object'
            ? body.error.message
            : text.trim()
        throw new Error(
          t('fileio.http-failed', {
            status: response.status,
            detail:
              typeof detail === 'string' && detail !== ''
                ? detail
                : t('fileio.response-unreadable'),
          }),
        )
      }
      cached = normalizeCapabilities(body.capabilities)
      return cached
    })()
    try {
      return await inflight
    } finally {
      inflight = null
    }
  }

  return {
    load,
    invalidate() {
      cached = null
    },
    /** 已缓存的能力（未加载时为 `null`）。 */
    peek() {
      return cached
    },
  }
}

/**
 * 保存目标（M1）：`download` 由客户端触发 Blob 下载；`path` 只把路径交回
 * 调用方（由调用方把 `{sink:{kind:'path',path}}` 传给服务端，**客户端不写盘**）。
 *
 * @typedef {{ kind: 'path', path: string, name?: string } | { kind: 'download', name: string, wrote: boolean, reason?: string }} SaveOutcome
 */

/**
 * 原生壳 / 宿主保存对话框的返回值 → 保存目标（`null` = 取消 / 形状不认识）。
 *
 * 兼容两种契约：原生壳的 `{ path }`（无 `kind`）与统一形状
 * `{ kind:'path', path }`；`{ kind:'download' }` 表示用户选择下载。
 */
export function saveTargetOf(value) {
  if (value === null || typeof value !== 'object') return null
  if (value.kind === 'download') return { kind: 'download' }
  if (value.kind === 'path' || typeof value.path === 'string') {
    if (typeof value.path !== 'string' || value.path.trim() === '') return null
    return { kind: 'path', path: value.path.trim() }
  }
  return null
}

/**
 * 保存目标的线上 `<sink>` 载荷；`download` / 取消返回 `null`。
 *
 * 服务端 `writeFileSink` 只接受 `{kind:'path',path}` / `{kind:'download'}`；
 * 这个函数是客户端唯一构造 `sink` 的地方，避免各插件拼出不同形状。
 */
export function toSinkPayload(target) {
  if (target === null || typeof target !== 'object') return null
  if (target.kind === 'path') {
    if (typeof target.path !== 'string' || target.path.trim() === '') return null
    return { kind: 'path', path: target.path.trim() }
  }
  if (target.kind === 'download') return { kind: 'download' }
  return null
}

function bytesOf(value) {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return undefined
}

/**
 * 保存目标选择器（M1）：`api.fileIO.save` 的纯逻辑部分。
 *
 * 顺序（与 `pick` 的回落策略对称）：
 *
 *  1. `allowPath !== true` 或服务端 `localFiles !== true` → 直接下载；
 *  2. `hostDialog`（桌面壳 `window.__BIO_HOST__.fileDialog.save`）存在 → 原生
 *     对话框优先，取消即取消；
 *  3. 没有原生壳 → `pathPrompt`（宿主路径输入框 + 下载退路）；
 *  4. 连路径输入框都没有（旧宿主）→ 退回下载，`reason:'no-path-dialog'`。
 *
 * `bytes` 给了就在下载分支**立即写**（Blob + `<a download>`）；没给则只返回
 * `{kind:'download'}`，由调用方取到服务端导出的字节后再下载（导出端点的
 * `sink` 必须在请求前决定，所以这一步不能依赖字节）。
 *
 * @param {{
 *   capabilities?: object | (() => object | Promise<object>),
 *   download?: (options: { name: string, bytes: Uint8Array, mime?: string }) => void,
 *   hostDialog?: (options: { suggestedName: string, mime: string }) => Promise<unknown>,
 *   pathPrompt?: (options: { suggestedName: string, mime: string, capabilities: object }) => Promise<unknown>,
 * }} [options]
 */
export function createFileSaver(options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {}

  async function readCapabilities() {
    const value = typeof opts.capabilities === 'function' ? await opts.capabilities() : opts.capabilities
    return normalizeCapabilities(value)
  }

  function downloadNow(name, bytes, mime) {
    const resolved = bytesOf(bytes)
    if (resolved === undefined) throw new Error(t('fileio.download-needs-bytes'))
    if (typeof opts.download !== 'function') throw new Error(t('fileio.no-download'))
    opts.download({ name, bytes: resolved, mime: typeof mime === 'string' ? mime : '' })
  }

  return {
    /**
     * @param {{
     *   name?: string,
     *   bytes?: Uint8Array | ArrayBuffer,
     *   mime?: string,
     *   allowPath?: boolean,
     * }} [request]
     * @returns {Promise<SaveOutcome | null>} `null` = 用户取消
     */
    async save(request = {}) {
      const input = request !== null && typeof request === 'object' ? request : {}
      const name =
        typeof input.name === 'string' && input.name.trim() !== '' ? input.name.trim() : 'export.bin'
      const mime = typeof input.mime === 'string' ? input.mime : ''
      const bytes = bytesOf(input.bytes)
      const capabilities = await readCapabilities()
      const wantsPath = input.allowPath === true && capabilities.localFiles === true

      if (!wantsPath) {
        if (bytes !== undefined) downloadNow(name, bytes, mime)
        return { kind: 'download', name, wrote: bytes !== undefined }
      }

      for (const dialog of [opts.hostDialog, opts.pathPrompt]) {
        if (typeof dialog !== 'function') continue
        const picked = await dialog({ suggestedName: name, mime, capabilities })
        // `undefined` = 这个对话框在当前宿主里不存在（例如没有原生壳），继续下一层。
        if (picked === undefined) continue
        // `null` = 用户取消：不下载、不写盘。
        if (picked === null) return null
        const target = saveTargetOf(picked)
        if (target === null) return null
        if (target.kind === 'path') return { kind: 'path', path: target.path, name }
        if (bytes !== undefined) downloadNow(name, bytes, mime)
        return { kind: 'download', name, wrote: bytes !== undefined }
      }

      // 旧宿主没有保存对话框：明确退回下载（不假装写过盘）。
      if (bytes !== undefined) downloadNow(name, bytes, mime)
      return { kind: 'download', name, wrote: bytes !== undefined, reason: 'no-path-dialog' }
    },
  }
}
