/**
 * P354 集成验收：AI 流式（超时/停止/429/5xx/尾字节）+ 3dm Embind 生命周期。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p354-acceptance.mjs
 *
 * 不用浏览器：本轮不涉及 UI 交互。流式用**真实 Node HTTP 服务 + 真实 fetch**
 * 验证重试/超时/中止，3dm 用**真实 rhino3dm wasm** 验证 import/export 生命周期。
 * 日志写 p354-verify-log.txt。
 */
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const LOG_PATH = resolve(HERE, 'p354-verify-log.txt')
const BASE_PORT = Number(process.env.BIO_P354_PORT ?? 5454)

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

/* ─────────────────────────── AI 流式 ─────────────────────────── */

const { requestChatCompletionStream } = await import(
  resolve(REPO, 'packages/bio-plugin-ai/dist/stream.js')
)
const { consumeChatStream, classifyChatError } = await import(
  resolve(REPO, 'packages/bio-plugin-ai/client/stream.js')
)

const encoder = new TextEncoder()
const sse = (value) => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`
const delta = (content, finish = null) => ({ choices: [{ delta: { content }, finish_reason: finish }] })
const counts = new Map()
const countOf = (name) => counts.get(name) ?? 0

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  const scenario = url.pathname.split('/')[2] ?? ''
  counts.set(scenario, countOf(scenario) + 1)
  let body = ''
  request.on('data', (chunk) => {
    body += chunk
  })
  request.on('end', () => {
    const sendSse = () => {
      response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    }
    if (scenario === 'ok') {
      sendSse()
      response.write(sse(delta('流式')) + sse(delta('成功')) + sse(delta('', 'stop')) + sse('[DONE]'))
      response.end()
      return
    }
    if (scenario === 'tail') {
      // 最后一个 data 块没有空行收尾，且“好”的 UTF-8 字节跨两块。
      sendSse()
      const frame = `data: ${JSON.stringify(delta('你好', 'stop'))}`
      const bytes = Buffer.from(frame)
      const cut = frame.indexOf('好') + 1
      response.write(bytes.subarray(0, cut))
      setTimeout(() => {
        response.write(bytes.subarray(cut))
        response.end()
      }, 15)
      return
    }
    if (scenario === 'rate-limit') {
      if (countOf(scenario) === 1) {
        response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' })
        response.end(JSON.stringify({ error: 'rate limited' }))
        return
      }
      sendSse()
      response.write(sse(delta('重试成功', 'stop')) + sse('[DONE]'))
      response.end()
      return
    }
    if (scenario === 'flaky-500') {
      if (countOf(scenario) === 1) {
        response.writeHead(503, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: 'upstream down' }))
        return
      }
      sendSse()
      response.write(sse(delta('恢复', 'stop')) + sse('[DONE]'))
      response.end()
      return
    }
    if (scenario === 'always-500') {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'upstream down' }))
      return
    }
    if (scenario === 'always-429') {
      response.writeHead(429, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'rate limited' }))
      return
    }
    if (scenario === 'auth') {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'invalid key' }))
      return
    }
    if (scenario === 'redirect') {
      response.writeHead(302, { location: `${url.origin}/v1/ok/chat/completions` })
      response.end()
      return
    }
    if (scenario === 'slow') {
      sendSse()
      response.write(sse(delta('一半')))
      // 故意不结束：客户端超时/停止后由请求 close 清理。
      return
    }
    response.writeHead(404).end('unknown scenario')
  })
  request.on('close', () => {
    // slow 场景没有定时器；close 后什么都不用做（连接已断开）。
  })
})

await new Promise((ready) => server.listen(BASE_PORT, '127.0.0.1', ready))
const BASE = `http://127.0.0.1:${BASE_PORT}/v1`
note(`AI 集成服务：${BASE}`)

const commonStreamOptions = (scenario, extra = {}) => ({
  baseUrl: `${BASE}/${scenario}`,
  apiKey: 'acceptance-key',
  model: 'acceptance-model',
  request: { messages: [{ role: 'user', content: 'hi' }] },
  allowLocalInsecure: true,
  ...extra,
})

try {
  // ① 基础流式 + SSE 尾块（无空行、多字节字符跨 TCP 块）
  let deltas = []
  const okReply = await requestChatCompletionStream(
    commonStreamOptions('ok', { onDelta: (text) => deltas.push(text) }),
  )
  expect(okReply.message.content === '流式成功', '流式成功返回完整正文', String(okReply.message.content))
  expect(deltas.join('') === '流式成功', 'onDelta 按到达顺序回调', deltas.join('|'))
  expect(okReply.finishReason === 'stop', 'finishReason=stop')

  deltas = []
  const tailReply = await requestChatCompletionStream(
    commonStreamOptions('tail', { onDelta: (text) => deltas.push(text) }),
  )
  expect(tailReply.message.content === '你好', '尾字节：最后一块无空行 + 多字节跨块不丢字', String(tailReply.message.content))
  expect(tailReply.finishReason === 'stop', '尾字节块的 finish_reason 仍生效')

  // ② 429 + Retry-After
  const rateStarted = Date.now()
  const rateReply = await requestChatCompletionStream(commonStreamOptions('rate-limit'))
  const rateElapsed = Date.now() - rateStarted
  expect(rateReply.message.content === '重试成功', '429 后重试成功')
  expect(countOf('rate-limit') === 2, '429 只重试一次（共 2 次请求）', String(countOf('rate-limit')))
  expect(rateElapsed >= 900, '尊重 Retry-After: 1（至少等 900ms）', `${rateElapsed}ms`)

  // ③ 5xx 重试
  const flakyReply = await requestChatCompletionStream(
    commonStreamOptions('flaky-500', {
      retry: { maxAttempts: 3, baseDelayMs: 20, maxDelayMs: 40 },
    }),
  )
  expect(flakyReply.message.content === '恢复', '503 后退避重试成功')
  expect(countOf('flaky-500') === 2, '503 重试后停止（共 2 次）', String(countOf('flaky-500')))

  // ④ 5xx / 429 重试上限 + 错误元数据 + 原文
  let always500Error = null
  try {
    await requestChatCompletionStream(
      commonStreamOptions('always-500', {
        retry: { maxAttempts: 3, baseDelayMs: 5, maxDelayMs: 10, sleep: async () => {} },
      }),
    )
  } catch (error) {
    always500Error = error
  }
  expect(always500Error !== null, '持续 5xx 最终失败（不无限重试）')
  expect(countOf('always-500') === 3, '5xx 最多 3 次请求', String(countOf('always-500')))
  expect(always500Error?.status === 500, '5xx 错误带 status=500', String(always500Error?.status))
  expect(always500Error?.retryable === true, '5xx 错误标记 retryable')
  expect(/模型接口返回 500/u.test(always500Error?.message ?? ''), '5xx 错误保留原文', always500Error?.message)
  expect(/upstream down/u.test(always500Error?.message ?? ''), '5xx 错误保留供应商细节')

  let always429Error = null
  try {
    await requestChatCompletionStream(
      commonStreamOptions('always-429', {
        retry: { maxAttempts: 3, baseDelayMs: 5, maxDelayMs: 10, sleep: async () => {} },
      }),
    )
  } catch (error) {
    always429Error = error
  }
  expect(always429Error?.status === 429, '持续 429 最终错误带 status=429', String(always429Error?.status))
  expect(always429Error?.code === 'rate-limit', '429 分类为 rate-limit', String(always429Error?.code))
  expect(countOf('always-429') === 3, '429 最多 3 次请求', String(countOf('always-429')))

  // ⑤ 401 不重试 / 3xx 不跟随
  let authError = null
  try {
    await requestChatCompletionStream(commonStreamOptions('auth', { retry: { sleep: async () => {} } }))
  } catch (error) {
    authError = error
  }
  expect(countOf('auth') === 1, '401 不重试（只请求 1 次）', String(countOf('auth')))
  expect(authError?.status === 401 && authError?.retryable === false, '401 分类为 auth 且不可重试')

  let redirectError = null
  try {
    await requestChatCompletionStream(commonStreamOptions('redirect'))
  } catch (error) {
    redirectError = error
  }
  expect(/重定向/u.test(redirectError?.message ?? ''), '3xx 直接拒绝、不跟随重定向', redirectError?.message)

  // ⑥ 超时（响应头/正文卡住）与用户停止
  let timeoutError = null
  try {
    await requestChatCompletionStream(commonStreamOptions('slow', { timeoutMs: 250 }))
  } catch (error) {
    timeoutError = error
  }
  expect(timeoutError?.name === 'TimeoutError', '正文卡住 → TimeoutError', String(timeoutError?.name))
  expect(timeoutError?.name !== 'AbortError', '超时不被折叠成 AbortError')
  expect(/不是你点了停止/u.test(timeoutError?.message ?? ''), '超时提示明确不是用户停止')

  const controller = new AbortController()
  let abortedError = null
  try {
    await requestChatCompletionStream(
      commonStreamOptions('slow', {
        signal: controller.signal,
        onDelta: () => controller.abort(),
      }),
    )
  } catch (error) {
    abortedError = error
  }
  expect(abortedError?.name === 'AbortError', '用户 /stop → AbortError', String(abortedError?.name))
  expect(countOf('slow') === 2, '停止后不再重试（slow 共 2 次：超时 + 停止）', String(countOf('slow')))

  // ⑦ 客户端 NDJSON 尾字节与错误分类（与服务端流协议同源）
  const doneJson = JSON.stringify({
    type: 'done',
    message: { role: 'assistant', content: '好' },
    finishReason: 'stop',
  })
  const doneBytes = encoder.encode(doneJson)
  const cut = doneJson.indexOf('好') + 1
  const clientReply = await consumeChatStream({
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(streamController) {
        streamController.enqueue(doneBytes.slice(0, cut))
        streamController.enqueue(doneBytes.slice(cut))
        streamController.close()
      },
    }),
    json: async () => ({}),
    text: async () => '',
  })
  expect(clientReply.message.content === '好', '客户端 NDJSON：尾字节在多字节字符中间也不丢 done')
  const limited = classifyChatError(new Error('模型接口返回 429：rate limited'))
  const abortedInfo = classifyChatError(Object.assign(new Error('请求已停止'), { name: 'AbortError' }))
  expect(limited.kind === 'rate-limit' && limited.retryable === true, '客户端 429 分类可重试')
  expect(abortedInfo.kind === 'aborted' && abortedInfo.retryable === false, '客户端取消永不重试')
} finally {
  server.closeAllConnections?.()
  await new Promise((done) => server.close(done))
}

/* ─────────────────────────── 3dm 生命周期 ─────────────────────────── */

const { rhino } = await import(resolve(REPO, 'packages/bio-3dm/dist/rhino.js'))
const { import3dm, export3dm, BIO_3DM_MAX_IMPORT_BYTES } = await import(
  resolve(REPO, 'packages/bio-3dm/dist/index.js')
)
const { emptyArchDocument } = await import(resolve(REPO, 'packages/bio-geo/dist/index.js'))

const deleteCounts = new Map()
const originalDeletes = new Map()
for (const name of [
  'File3dm',
  'File3dmObject',
  'File3dmObjectTable',
  'File3dmLayerTable',
  'File3dmSettings',
  'Layer',
  'ObjectAttributes',
  'Point',
  'LineCurve',
  'NurbsCurve',
  'Mesh',
]) {
  const ctor = rhino[name]
  const original = ctor?.prototype?.delete
  if (original === undefined) continue
  originalDeletes.set(ctor.prototype, original)
  ctor.prototype.delete = function (...args) {
    deleteCounts.set(name, (deleteCounts.get(name) ?? 0) + 1)
    return original.apply(this, args)
  }
}
const deleted = (name) => deleteCounts.get(name) ?? 0

try {
  const base = emptyArchDocument()
  const document = {
    ...base,
    counters: { ...base.counters, point: 1, curve: 2 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [1, 2, 3] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [2, 0, 0] },
      {
        kind: 'circle',
        id: 'cv-2',
        layerId: 'ly-1',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 2,
      },
    ],
  }
  const exported = export3dm(document)
  expect(exported.bytes.byteLength > 100, '3dm 导出非空字节', `${exported.bytes.byteLength} B`)
  expect(exported.warnings.length === 0, '点/线/圆导出无告警', exported.warnings.join(' / '))

  const imported = import3dm(exported.bytes)
  expect(imported.document.objects.length === 3, '3dm 导回对象数一致', String(imported.document.objects.length))
  expect(
    imported.document.objects.map((object) => object.kind).sort().join(',') === 'circle,line,point',
    '3dm 导回对象类型一致',
    imported.document.objects.map((object) => object.kind).sort().join(','),
  )
  expect(deleted('File3dm') >= 2, 'File3dm 在 import/export 后显式 delete', String(deleted('File3dm')))
  expect(deleted('File3dmObject') >= 3, 'File3dmObject 逐个 delete', String(deleted('File3dmObject')))
  expect(deleted('File3dmLayerTable') >= 1, '图层表包装 delete')
  expect(deleted('File3dmSettings') >= 1, 'settings 包装 delete')
  expect(deleted('Layer') >= 1, 'Layer 对象 delete')
  expect(deleted('ObjectAttributes') >= 3, 'ObjectAttributes 逐个 delete', String(deleted('ObjectAttributes')))
  expect(deleted('NurbsCurve') >= 1, '圆 NURBS delete')

  const beforeRounds = deleted('File3dm')
  for (let index = 0; index < 10; index += 1) {
    const roundTrip = import3dm(export3dm(imported.document).bytes)
    if (roundTrip.document.objects.length !== 3) {
      throw new Error(`第 ${index + 1} 次往返对象数变化`)
    }
  }
  expect(deleted('File3dm') >= beforeRounds + 20, '10 次往返每次 import/export 都释放 File3dm', `${beforeRounds} → ${deleted('File3dm')}`)

  // 异常输入在解析前拒绝
  const negative = Object.create(Uint8Array.prototype)
  Object.defineProperty(negative, 'byteLength', { value: -1 })
  let negativeError = null
  try {
    import3dm(negative)
  } catch (error) {
    negativeError = error
  }
  expect(/byteLength/u.test(negativeError?.message ?? ''), '负 byteLength 在解析前拒绝', negativeError?.message)

  let nonArrayError = null
  try {
    import3dm('not Uint8Array')
  } catch (error) {
    nonArrayError = error
  }
  expect(/不是 Uint8Array/u.test(nonArrayError?.message ?? ''), '非 Uint8Array 显式拒绝')

  const huge = new Uint8Array(1)
  Object.defineProperty(huge, 'byteLength', { value: BIO_3DM_MAX_IMPORT_BYTES + 1 })
  let hugeError = null
  try {
    import3dm(huge)
  } catch (error) {
    hugeError = error
  }
  expect(/超过导入上限/u.test(hugeError?.message ?? ''), '伪造超大 byteLength 在解析前拒绝')
} finally {
  for (const [prototype, original] of originalDeletes) prototype.delete = original
}

/* ─────────────────────────── 核心版本语义 ─────────────────────────── */

const { satisfies } = await import(resolve(REPO, 'packages/bio-core/dist/version.js'))
expect(satisfies('0.1.0', '') === false, 'P354：空范围不当作通配（false）')
expect(satisfies('0.1.0', '   ') === false, 'P354：全空白范围不当作通配（false）')
expect(satisfies('0.1.0', '*') === true, 'P354：显式 * 仍是通配（true）')

const passed = checks.filter((check) => check.pass).length
note(`\n合计：${passed}/${checks.length} PASS，${checks.length - passed} FAIL`)
writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
if (passed !== checks.length) process.exitCode = 1
