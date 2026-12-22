import { randomUUID } from 'node:crypto'

import {
  assertSpeechRequestBaseUrl,
  SpeechBaseUrlError,
  type LookupLike,
} from './base-url.ts'
import { speechEndpoint, type SpeechConnection } from './config.ts'
import { SpeechError } from './errors.ts'
import { validateWav, type WavInfo } from './wav.ts'

/** `fetch` 形状；测试可以注入不联网的替身。 */
export type SpeechFetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface TranscribeAudioOptions {
  readonly signal?: AbortSignal
  readonly fetchImpl?: SpeechFetchLike
  /** 生产路径必须先做 DNS 校验；测试或注入 transport 时可关掉。 */
  readonly resolveDns?: boolean
  readonly lookup?: LookupLike
}

export interface SpeechTranscriptionResult {
  readonly text: string
  readonly durationMs?: number
  readonly audioSeconds: number
}

const MAX_RESPONSE_BYTES = 64 * 1024

/**
 * 取消不再消费的响应体，避免连接 / 内存被上游大包占住。
 * 取消失败只影响资源回收，不覆盖已经确定的错误分类。
 */
async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // 忽略取消失败。
  }
}

/**
 * 在流式读取阶段强制 64 KiB 上限：超过上限立即取消剩余流并失败，
 * 绝不先把整个响应缓存进内存再截断。
 */
async function readBoundedResponseText(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const decoder = new TextDecoder()
  let text = ''
  let totalBytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      totalBytes += value.byteLength
      if (totalBytes > MAX_RESPONSE_BYTES) {
        try {
          await reader.cancel()
        } catch {
          // 超限时取消失败不影响后续报错。
        }
        throw new SpeechError('invalid-response', 502, '语音识别服务返回的响应过大。')
      }
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // 释放 reader 失败不应覆盖读取结果 / 错误。
    }
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? error.cause.message : undefined
    return cause === undefined ? error.message : `${error.message}（${cause}）`
  }
  return String(error)
}

function multipartBody(
  fields: readonly { readonly name: string; readonly value: string }[],
  audio: Uint8Array,
): { readonly body: Uint8Array; readonly boundary: string } {
  const boundary = `bio-speech-${randomUUID()}`
  const parts: Buffer[] = []
  for (const field of fields) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${field.name}"\r\n\r\n` +
          `${field.value}\r\n`,
        'utf8',
      ),
    )
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\n` +
        'Content-Disposition: form-data; name="file"; filename="recording.wav"\r\n' +
        'Content-Type: audio/wav\r\n\r\n',
      'utf8',
    ),
    Buffer.from(audio),
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  )
  return { body: Buffer.concat(parts), boundary }
}

function parseText(payload: unknown): { text: string; durationMs?: number } | undefined {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  const record = payload as Record<string, unknown>
  if (typeof record['text'] !== 'string') return undefined
  const durationMs =
    typeof record['duration_ms'] === 'number' && Number.isFinite(record['duration_ms'])
      ? record['duration_ms']
      : typeof record['durationMs'] === 'number' && Number.isFinite(record['durationMs'])
        ? record['durationMs']
        : undefined
  return {
    text: record['text'],
    ...(durationMs === undefined ? {} : { durationMs }),
  }
}

/**
 * 把一段规范 WAV 发给语音识别服务。
 *
 * 不跟随重定向；任何响应都只保留分类结果，不把供应商正文 / 密钥回显给浏览器。
 * 调用方（服务 / 路由）负责从用户请求的 `AbortSignal` 传进来，取消后不会
 * 留下仍在跑的请求。
 */
export async function transcribeAudio(
  connection: SpeechConnection,
  audio: Uint8Array,
  options: TranscribeAudioOptions = {},
): Promise<SpeechTranscriptionResult> {
  const callerAborted = () => options.signal?.aborted === true
  if (!connection.configured) {
    throw new SpeechError(
      'not-configured',
      503,
      connection.unavailableReason ?? '语音识别尚未配置。',
    )
  }
  const wav: WavInfo = validateWav(audio, {
    maxDurationSeconds: connection.maxDurationSeconds,
    maxBytes: connection.maxBytes,
  })
  if (callerAborted()) {
    throw new SpeechError('cancelled', 499, '语音识别已取消。')
  }

  const apiKey = connection.apiKey
  if (apiKey === undefined) {
    throw new SpeechError('not-configured', 503, connection.unavailableReason ?? '语音识别尚未配置。')
  }

  let baseUrl: URL
  try {
    baseUrl = await assertSpeechRequestBaseUrl(connection.baseUrl, {
      allowLocalInsecure: connection.allowLocalInsecure,
      ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
      resolveDns: options.resolveDns ?? true,
    })
  } catch (error) {
    if (error instanceof SpeechBaseUrlError) {
      throw new SpeechError('unavailable', 502, error.message, { cause: error })
    }
    throw error
  }

  const fields =
    connection.provider === 'custom' ? [{ name: 'model', value: connection.model }] : []
  const { body, boundary } = multipartBody(fields, audio)
  const fetchImpl: SpeechFetchLike =
    options.fetchImpl ??
    ((url, init) => {
      return fetch(url, init)
    })
  const timeout = AbortSignal.timeout(connection.timeoutMs)
  const signal =
    options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])

  let response: Response
  try {
    response = await fetchImpl(speechEndpoint(connection.provider, baseUrl.href), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      body,
      signal,
      // 地址已做 DNS 校验；仍不跟随 3xx，避免被重定向到另一个目标。
      redirect: 'manual',
    })
  } catch (error) {
    if (callerAborted()) {
      throw new SpeechError('cancelled', 499, '语音识别已取消。', { cause: error })
    }
    if (timeout.aborted) {
      throw new SpeechError('timeout', 504, '语音识别服务在规定时间内没有响应。', {
        cause: error,
      })
    }
    throw new SpeechError('unavailable', 502, `语音识别服务连接失败：${errorMessage(error)}`, {
      cause: error,
    })
  }

  if (response.status >= 300 && response.status < 400) {
    await cancelResponseBody(response)
    throw new SpeechError('unavailable', 502, '语音识别服务返回了重定向，已拒绝跟随。')
  }

  if (response.status === 401 || response.status === 403) {
    await cancelResponseBody(response)
    throw new SpeechError('auth-failed', 502, '语音识别服务鉴权失败，请检查 API Key。')
  }
  if (response.status === 402) {
    await cancelResponseBody(response)
    throw new SpeechError('quota-exceeded', 502, '语音识别额度不足或账号计费受限。')
  }
  if (response.status === 408 || response.status === 504) {
    await cancelResponseBody(response)
    throw new SpeechError('timeout', 504, '语音识别服务超时，请稍后重试。')
  }
  if (response.status === 429 || response.status === 503) {
    await cancelResponseBody(response)
    throw new SpeechError('rate-limited', 503, '语音识别服务繁忙，请稍后重试。')
  }
  if (response.status === 400 || response.status === 413 || response.status === 415) {
    await cancelResponseBody(response)
    throw new SpeechError('invalid-audio', 400, '语音识别服务没有接受这段录音。')
  }
  if (!response.ok) {
    await cancelResponseBody(response)
    throw new SpeechError(
      'unavailable',
      502,
      `语音识别服务返回 ${response.status}，请稍后重试或检查服务配置。`,
    )
  }

  let responseText: string
  try {
    responseText = await readBoundedResponseText(response)
  } catch (error) {
    if (error instanceof SpeechError) throw error
    if (callerAborted()) {
      throw new SpeechError('cancelled', 499, '语音识别已取消。', { cause: error })
    }
    if (timeout.aborted) {
      throw new SpeechError('timeout', 504, '语音识别服务在规定时间内没有响应。', {
        cause: error,
      })
    }
    throw new SpeechError('unavailable', 502, '语音识别服务的响应读取失败。', { cause: error })
  }
  let payload: unknown
  try {
    payload = JSON.parse(responseText)
  } catch {
    throw new SpeechError('invalid-response', 502, '语音识别服务返回了无法解析的响应。')
  }
  const parsed = parseText(payload)
  if (parsed === undefined) {
    throw new SpeechError('invalid-response', 502, '语音识别服务没有返回文本结果。')
  }
  return {
    text: parsed.text,
    ...(parsed.durationMs === undefined ? {} : { durationMs: parsed.durationMs }),
    audioSeconds: wav.durationSeconds,
  }
}
