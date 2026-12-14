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
    return '未知错误'
  }
}

/** 人类可读大小（与服务端提示同一量级；只用于文案）。 */
export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '未知大小'
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(0)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${Math.round(value)} 字节`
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
  const limit = `单个文件上限 ${formatBytes(caps.maxUploadBytes)}`
  if (!caps.localFiles) {
    return `本机路径不可用：服务端未开放本机文件（Web 部署默认关闭）。请改用「上传文件」（${limit}）。`
  }
  const roots =
    caps.roots.length === 0
      ? '（未配置允许根：BIO_LOCAL_FILE_ROOTS 为空时读不到任何本机文件）'
      : caps.roots.join('、')
  return `允许的本机目录：${roots}。${limit}；越界路径会被服务端拒绝。`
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
    if (typeof fetchImpl !== 'function') throw new Error('当前环境没有 fetch，无法读取文件 IO 能力。')
    inflight = (async () => {
      let response
      try {
        response = await fetchImpl(endpoint, { headers: { accept: 'application/json' } })
      } catch (error) {
        throw new Error(`读取文件 IO 能力失败：${messageOf(error)}`)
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
          `读取文件 IO 能力失败（HTTP ${response.status}）：${typeof detail === 'string' && detail !== '' ? detail : '响应不可读'}`,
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
