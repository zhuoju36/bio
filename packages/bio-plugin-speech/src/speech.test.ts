import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  assertSpeechBaseUrl,
  checkSpeechBaseUrl,
  checkSpeechBaseUrlSync,
  SpeechBaseUrlError,
} from './base-url.ts'
import {
  resolveSpeechConnection,
  speechEndpoint,
  type SpeechConnection,
} from './config.ts'
import { SpeechError } from './errors.ts'
import { transcribeAudio, type SpeechFetchLike } from './transcribe.ts'
import { validateWav } from './wav.ts'

const LIMITS = { maxDurationSeconds: 120, maxBytes: 8 * 1024 * 1024 }

function makeWav(options: {
  sampleRate?: number
  channels?: number
  bitsPerSample?: number
  frames?: number
  dataBytesOverride?: number
} = {}): Uint8Array {
  const sampleRate = options.sampleRate ?? 16000
  const channels = options.channels ?? 1
  const bitsPerSample = options.bitsPerSample ?? 16
  const frames = options.frames ?? 1600
  const blockAlign = (channels * bitsPerSample) / 8
  const dataSize = options.dataBytesOverride ?? frames * blockAlign
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(channels, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * blockAlign, 28)
  buffer.writeUInt16LE(blockAlign, 32)
  buffer.writeUInt16LE(bitsPerSample, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataSize, 40)
  return new Uint8Array(buffer)
}

function connection(partial: Partial<SpeechConnection> = {}): SpeechConnection {
  return {
    provider: 'deepseek',
    providerLabel: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: '',
    apiKey: 'sk-test',
    configured: true,
    timeoutMs: 30000,
    allowLocalInsecure: false,
    maxDurationSeconds: 120,
    maxBytes: 8 * 1024 * 1024,
    ...partial,
  }
}

function jsonResponse(status: number, payload: unknown): Response {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('配置：DeepSeek 默认使用环境变量 Key；custom 必须填接口地址', () => {
  const missing = resolveSpeechConnection({}, {})
  assert.equal(missing.provider, 'deepseek')
  assert.equal(missing.baseUrl, 'https://api.deepseek.com')
  assert.equal(missing.configured, false)
  assert.match(missing.unavailableReason ?? '', /DEEPSEEK_API_KEY/)

  const ready = resolveSpeechConnection({}, { DEEPSEEK_API_KEY: 'sk-env' })
  assert.equal(ready.configured, true)
  assert.equal(ready.apiKey, 'sk-env')
  assert.equal(speechEndpoint(ready.provider, ready.baseUrl), 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(
    speechEndpoint('deepseek', 'https://api.deepseek.com/v1/'),
    'https://api.deepseek.com/v1/tools/asr',
    'baseUrl 已带 /v1 时不重复拼',
  )

  const customMissing = resolveSpeechConnection({ provider: 'custom' }, {})
  assert.equal(customMissing.configured, false)
  assert.match(customMissing.unavailableReason ?? '', /接口地址不可用/)

  const custom = resolveSpeechConnection(
    { provider: 'custom', baseUrl: 'https://asr.example.com/v1' },
    { SPEECH_API_KEY: 'sk-custom' },
  )
  assert.equal(custom.configured, true)
  assert.equal(custom.model, 'whisper-1')
  assert.equal(
    speechEndpoint(custom.provider, custom.baseUrl),
    'https://asr.example.com/v1/audio/transcriptions',
  )
})

test('配置：只允许 https；本地回环 http 需显式环境变量', () => {
  const blocked = resolveSpeechConnection(
    { provider: 'custom', baseUrl: 'http://127.0.0.1:9000', apiKey: 'sk' },
    {},
  )
  assert.equal(blocked.configured, false)

  const allowed = resolveSpeechConnection(
    { provider: 'custom', baseUrl: 'http://127.0.0.1:9000', apiKey: 'sk' },
    { BIO_SPEECH_ALLOW_INSECURE_BASE_URL: '1' },
  )
  assert.equal(allowed.configured, true)
})

test('地址守卫：拒绝回环 HTTP 与解析到私网的域名', async () => {
  assert.equal(checkSpeechBaseUrlSync('http://127.0.0.1:8080').ok, false)
  const publicUrl = checkSpeechBaseUrlSync('https://api.deepseek.com')
  assert.equal(publicUrl.ok, true)
  const rebound = await checkSpeechBaseUrl('https://looks-public.example', {
    lookup: async () => ['10.0.0.7'],
  })
  assert.equal(rebound.ok, false)
})

test('WAV：只接受 16 kHz 单声道 16-bit PCM；时长 / 大小在发请求前校验', () => {
  const wav = validateWav(makeWav(), LIMITS)
  assert.equal(wav.sampleRate, 16000)
  assert.equal(wav.channels, 1)
  assert.equal(wav.bitsPerSample, 16)
  assert.equal(wav.durationSeconds, 0.1)

  assert.throws(() => validateWav(makeWav({ sampleRate: 48000 }), LIMITS), (error: unknown) => {
    return error instanceof SpeechError && error.code === 'invalid-audio' && error.status === 400
  })
  assert.throws(() => validateWav(makeWav({ frames: 16000 * 121 }), LIMITS), (error: unknown) => {
    return error instanceof SpeechError && error.code === 'invalid-audio'
  })
  assert.throws(
    () => validateWav(makeWav(), { maxDurationSeconds: 120, maxBytes: 40 }),
    (error: unknown) => error instanceof SpeechError && error.status === 413,
  )
  assert.throws(
    () => validateWav(new Uint8Array([1, 2, 3]), LIMITS),
    (error: unknown) => error instanceof SpeechError && error.code === 'invalid-audio',
  )
})

test('转写：DeepSeek multipart 只带 file，返回文本与时长', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const fetchImpl: SpeechFetchLike = (url, init) => {
    calls.push({ url, init })
    return Promise.resolve(jsonResponse(200, { text: ' 你好 ', duration_ms: 1200 }))
  }
  const result = await transcribeAudio(connection(), makeWav(), {
    fetchImpl,
    resolveDns: false,
  })
  assert.equal(result.text, ' 你好 ')
  assert.equal(result.durationMs, 1200)
  assert.equal(result.audioSeconds, 0.1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(calls[0]?.init.method, 'POST')
  assert.match(String(calls[0]?.init.redirect), /^manual$/)
  const headers = calls[0]?.init.headers as Record<string, string>
  assert.equal(headers['authorization'], 'Bearer sk-test')
  assert.match(headers['content-type'] ?? '', /^multipart\/form-data; boundary=bio-speech-/)
  const body = Buffer.from(calls[0]?.init.body as Uint8Array)
  assert.ok(body.includes(Buffer.from('name="file"')), '应上传 file 字段')
  assert.ok(!body.includes(Buffer.from('name="model"')), 'DeepSeek 不应带 model 字段')
  assert.ok(!body.includes(Buffer.from('sk-test')), '密钥不进入录音请求体')
})

test('转写：custom 走 /audio/transcriptions 并带 model 字段', async () => {
  let captured: { url: string; init: RequestInit } | undefined
  const fetchImpl: SpeechFetchLike = (url, init) => {
    captured = { url, init }
    return Promise.resolve(jsonResponse(200, { text: '自定义服务结果' }))
  }
  const custom = resolveSpeechConnection(
    { provider: 'custom', baseUrl: 'https://asr.example.com/v1', apiKey: 'sk-custom' },
    {},
  )
  const result = await transcribeAudio(custom, makeWav(), { fetchImpl, resolveDns: false })
  assert.equal(result.text, '自定义服务结果')
  assert.equal(captured?.url, 'https://asr.example.com/v1/audio/transcriptions')
  const body = Buffer.from(captured?.init.body as Uint8Array)
  assert.ok(body.includes(Buffer.from('name="model"')))
  assert.ok(body.includes(Buffer.from('whisper-1')))
})

test('转写：未配置 / 已取消 / 校验失败不发请求', async () => {
  let calls = 0
  const fetchImpl: SpeechFetchLike = () => {
    calls += 1
    return Promise.resolve(jsonResponse(200, { text: '不会调用' }))
  }
  const missing = resolveSpeechConnection({}, {})
  await assert.rejects(
    transcribeAudio(missing, makeWav(), { fetchImpl, resolveDns: false }),
    (error: unknown) => error instanceof SpeechError && error.code === 'not-configured',
  )
  await assert.rejects(
    transcribeAudio(connection(), makeWav(), {
      fetchImpl,
      resolveDns: false,
      signal: AbortSignal.abort(),
    }),
    (error: unknown) => error instanceof SpeechError && error.code === 'cancelled',
  )
  await assert.rejects(
    transcribeAudio(connection(), makeWav({ sampleRate: 44100 }), {
      fetchImpl,
      resolveDns: false,
    }),
    (error: unknown) => error instanceof SpeechError && error.code === 'invalid-audio',
  )
  assert.equal(calls, 0)
})

test('转写：上游错误分类且不泄露密钥 / 上游正文', async () => {
  const cases: { status: number; code: string; http: number }[] = [
    { status: 401, code: 'auth-failed', http: 502 },
    { status: 402, code: 'quota-exceeded', http: 502 },
    { status: 429, code: 'rate-limited', http: 503 },
    { status: 504, code: 'timeout', http: 504 },
    { status: 500, code: 'unavailable', http: 502 },
  ]
  for (const item of cases) {
    const fetchImpl: SpeechFetchLike = () =>
      Promise.resolve(jsonResponse(item.status, { error: 'secret-provider-detail' }))
    await assert.rejects(
      transcribeAudio(connection(), makeWav(), { fetchImpl, resolveDns: false }),
      (error: unknown) => {
        assert.ok(error instanceof SpeechError)
        assert.equal(error.code, item.code)
        assert.equal(error.status, item.http)
        assert.ok(!error.message.includes('secret-provider-detail'))
        assert.ok(!error.message.includes('sk-test'))
        return true
      },
    )
  }

  const badJson: SpeechFetchLike = () =>
    Promise.resolve(jsonResponse(200, 'not json'))
  await assert.rejects(
    transcribeAudio(connection(), makeWav(), { fetchImpl: badJson, resolveDns: false }),
    (error: unknown) => error instanceof SpeechError && error.code === 'invalid-response',
  )

  const missingText: SpeechFetchLike = () =>
    Promise.resolve(jsonResponse(200, { duration_ms: 10 }))
  await assert.rejects(
    transcribeAudio(connection(), makeWav(), { fetchImpl: missingText, resolveDns: false }),
    (error: unknown) => error instanceof SpeechError && error.code === 'invalid-response',
  )

  const network: SpeechFetchLike = () => Promise.reject(new Error('socket hang up'))
  await assert.rejects(
    transcribeAudio(connection(), makeWav(), { fetchImpl: network, resolveDns: false }),
    (error: unknown) => error instanceof SpeechError && error.code === 'unavailable',
  )
})

test('地址守卫：拒绝查询参数；完整解析 IPv6 并区分严格回环', async () => {
  const searched = checkSpeechBaseUrlSync('https://api.deepseek.com/v1?x=1')
  assert.equal(searched.ok, false)
  if (!searched.ok) assert.match(searched.reason, /查询参数/)

  // 旧正则漏判的 128 位形式全部拒绝。
  for (const url of [
    'https://[::]',
    'https://[0:0:0:0:0:0:0:0]',
    'https://[0:0:0:0:0:0:0:1]',
    'https://[::ffff:7f00:1]',
    'https://[::ffff:192.168.1.1]',
    'https://[::7f00:1]',
    'https://[::127.0.0.1]',
    'https://[::ffff:0:127.0.0.1]',
    'https://[64:ff9b::a00:1]',
    'https://[64:ff9b:1::a00:1]',
    'https://[2002:a00:1::]',
    'https://[fec0::1]',
    'https://[fd00:0:0:0:0:0:0:1]',
  ]) {
    assert.equal(checkSpeechBaseUrlSync(url).ok, false, `${url} 必须被拒绝`)
  }
  // 公网 IPv6 仍应放行。
  for (const url of ['https://[2606:2800:220:1::1]', 'https://[2001:4860:4860::8888]']) {
    assert.equal(checkSpeechBaseUrlSync(url).ok, true, `${url} 应通过`)
  }

  // 显式打开本地开发开关：回环字面量 / localhost 放行，非回环私网仍拒绝。
  for (const url of [
    'http://127.0.0.1:8080',
    'http://127.0.1.1:8080',
    'http://localhost:8080',
    'http://app.localhost:8080',
    'http://[::1]:8080',
    'http://[0:0:0:0:0:0:0:1]:8080',
  ]) {
    assert.equal(
      checkSpeechBaseUrlSync(url, { allowLocalInsecure: true }).ok,
      true,
      `${url} 在显式开关下应通过`,
    )
  }
  assert.equal(
    checkSpeechBaseUrlSync('http://169.254.169.254', { allowLocalInsecure: true }).ok,
    false,
  )

  const loopbackLookup = await checkSpeechBaseUrl('https://localhost', {
    allowLocalInsecure: true,
    lookup: async () => ['127.0.0.1', '::1'],
  })
  assert.equal(loopbackLookup.ok, true, '白名单回环名允许解析到严格回环地址')

  for (const address of ['169.254.169.254', '10.0.0.7', '93.184.216.34']) {
    const checked = await checkSpeechBaseUrl('https://localhost', {
      allowLocalInsecure: true,
      lookup: async () => [address],
    })
    assert.equal(checked.ok, false, `回环名解析到 ${address} 必须拒绝`)
  }

  const rejected = await assertSpeechBaseUrl('https://[::ffff:127.0.0.1]').catch(
    (error: unknown) => error,
  )
  assert.ok(rejected instanceof SpeechBaseUrlError)
  assert.equal(rejected.code, 'speech-base-url-rejected')
})

test('转写：非 2xx 取消响应体；2xx 流式读取并强制 64 KiB 上限', async () => {
  let cancelled = false
  const rejectedResponse = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]))
      },
      cancel() {
        cancelled = true
      },
    }),
    { status: 401 },
  )
  await assert.rejects(
    transcribeAudio(connection(), makeWav(), {
      fetchImpl: () => Promise.resolve(rejectedResponse),
      resolveDns: false,
    }),
    (error: unknown) => error instanceof SpeechError && error.code === 'auth-failed',
  )
  assert.equal(cancelled, true, '非 2xx 必须取消响应体')

  let oversizedCancelled = false
  const oversized = new Response(
    new ReadableStream({
      start(controller) {
        for (let index = 0; index < 64; index += 1) {
          controller.enqueue(new Uint8Array(2048).fill(0x61))
        }
        controller.close()
      },
      cancel() {
        oversizedCancelled = true
      },
    }),
    { status: 200 },
  )
  await assert.rejects(
    transcribeAudio(connection(), makeWav(), {
      fetchImpl: () => Promise.resolve(oversized),
      resolveDns: false,
    }),
    (error: unknown) => error instanceof SpeechError && error.code === 'invalid-response',
  )
  assert.equal(oversizedCancelled, true, '超限时必须取消剩余流')

  const streamed = new Response(
    new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(JSON.stringify({ text: '流式结果' }))
        // 故意切在多字节字符中间，验证流式 UTF-8 解码。
        for (let index = 0; index < bytes.length; index += 3) {
          controller.enqueue(bytes.subarray(index, index + 3))
        }
        controller.close()
      },
    }),
    { status: 200 },
  )
  const result = await transcribeAudio(connection(), makeWav(), {
    fetchImpl: () => Promise.resolve(streamed),
    resolveDns: false,
  })
  assert.equal(result.text, '流式结果')
})
