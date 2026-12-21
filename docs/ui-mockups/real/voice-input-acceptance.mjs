/**
 * AI 助手语音输入真机验收：按钮位置、真实麦克风录制 → WAV → 服务端转写 → 插入草稿。
 *
 * 夹具服务：
 *  - 临时 demo server（隔离 DATA_DIR / WORKSPACE_DIR）；
 *  - 本地 mock ASR 服务，通过用户设置把 `bio-plugin-speech` 配成 custom 指向它；
 *  - 真实 Chromium + fake media stream。
 *
 * 断言：
 *  ① 语音按钮在发送按钮前，服务端 speech 能力可用；
 *  ② 第一次点击录音，第二次点击结束并转写；
 *  ③ 转写结果插入已有草稿、不自动发送；
 *  ④ 上传的是 audio/wav，mock ASR 收到 multipart + RIFF 头；
 *  ⑤ Esc 取消录音，不再上传。
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PLAYWRIGHT =
  process.env.BIO_PLAYWRIGHT ?? '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  console.log(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `: ${detail}`}`)
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function pickPort(start) {
  for (let offset = 0; offset < 20; offset += 1) {
    const candidate = start + offset
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(700) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${start} 起连续 20 个端口都占用，无法启动验收服务`)
}
const PORT = await pickPort(5471)
const BASE = `http://127.0.0.1:${PORT}/`
const TEMP_ROOT = mkdtempSync(join(tmpdir(), 'bio-voice-input-'))
const DATA_DIR = join(TEMP_ROOT, 'data')
const WORKSPACE_DIR = join(TEMP_ROOT, 'workspace')
mkdirSync(join(DATA_DIR, 'settings'), { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

async function waitUntil(run, label, timeoutMs = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面或服务还在启动
    }
    await wait(150)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ── mock ASR：服务端 provider 会打到这里 ───────────────────────── */
const asrRequests = []
const asrServer = createServer((request, response) => {
  if (request.method !== 'POST') {
    response.writeHead(405, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'method' }))
    return
  }
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => {
    const body = Buffer.concat(chunks)
    const text = body.toString('utf8')
    asrRequests.push({
      url: request.url ?? '',
      contentType: String(request.headers['content-type'] ?? ''),
      bodyLength: body.byteLength,
      hasFile: text.includes('name="file"'),
      hasModel: text.includes('name="model"'),
      hasRiff: body.includes(Buffer.from('RIFF')),
    })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ text: '创建一个框架' }))
  })
})
await new Promise((resolveListen) => asrServer.listen(0, '127.0.0.1', resolveListen))
const asrPort = asrServer.address().port

// 通过用户设置给独立 ASR 插件配置 custom provider；密钥只用于这个临时验收。
writeFileSync(
  join(DATA_DIR, 'settings', 'bio-plugin-speech.json'),
  JSON.stringify(
    {
      provider: 'custom',
      baseUrl: `http://127.0.0.1:${asrPort}/v1`,
      model: 'whisper-1',
      apiKey: 'sk-acceptance',
      timeoutSeconds: 15,
    },
    null,
    2,
  ),
  'utf8',
)

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
    BIO_SPEECH_ALLOW_INSECURE_BASE_URL: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverBuffer = ''
const appendServer = (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(line)
}
child.stdout.setEncoding('utf8')
child.stdout.on('data', appendServer)
child.stderr.setEncoding('utf8')
child.stderr.on('data', appendServer)

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`演示服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内未启动：\n${serverLines.join('\n')}`)
}

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  console.log(`演示服务已启动：${BASE}`)

  const statusResponse = await fetch(`${BASE}api/ai/status`)
  const status = await statusResponse.json()
  expect(status.speech?.available === true, '服务端 speech 能力可用', JSON.stringify(status.speech))
  expect(status.speech?.provider === 'custom', 'ASR 使用配置的 custom provider', String(status.speech?.provider))
  const settingsResponse = await fetch(`${BASE}api/settings`)
  const settingsPayload = await settingsResponse.json()
  const speechSettings = Array.isArray(settingsPayload.entries)
    ? settingsPayload.entries.find((entry) => entry.ns === 'bio-plugin-speech')
    : undefined
  expect(speechSettings?.label === '语音识别', '设置页出现「语音识别」分区', String(speechSettings?.label))
  expect(speechSettings?.secrets?.apiKey === true, 'API Key 在设置接口只回已配置状态')
  expect(
    !JSON.stringify(speechSettings ?? {}).includes('sk-acceptance'),
    '设置接口不回传明文 API Key',
  )

  const { chromium } = await import(pathToFileURL(PLAYWRIGHT).href)
  browser = await chromium.launch({
    executablePath: CHROME,
    args: [
      '--no-sandbox',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForSelector('canvas', { timeout: 120000 })
  const aiTab = page.locator('[data-role="dock-tab"][data-dock-tab="ai"]').first()
  if ((await aiTab.count()) > 0) await aiTab.click()
  await page.waitForSelector('[data-role="ai-voice"]', { state: 'visible', timeout: 60000 })
  await waitUntil(
    async () => (await page.locator('[data-role="ai-voice"]').isEnabled()) === true,
    '语音按钮在读取 speech 能力后启用',
    30000,
  )

  const voice = page.locator('[data-role="ai-voice"]').first()
  const send = page.locator('[data-role="ai-send"]').first()
  const input = page.locator('[data-role="ai-input"]').first()
  const voiceBeforeSend = await page.evaluate(() => {
    const voiceButton = document.querySelector('[data-role="ai-voice"]')
    const sendButton = document.querySelector('[data-role="ai-send"]')
    return voiceButton !== null && sendButton !== null && voiceButton.nextElementSibling === sendButton
  })
  expect(voiceBeforeSend, '语音按钮紧邻发送按钮之前')
  expect((await voice.innerText()).trim() === '语音', '空闲按钮文字为「语音」', await voice.innerText())
  expect((await voice.getAttribute('aria-pressed')) === 'false', '空闲 aria-pressed=false')

  await input.fill('帮我')
  await input.evaluate((element) => {
    element.focus()
    element.setSelectionRange(element.value.length, element.value.length)
  })
  await voice.click()
  await waitUntil(
    async () =>
      (await voice.getAttribute('data-state')) === 'recording' &&
      (await voice.getAttribute('aria-pressed')) === 'true',
    '点击后进入录音态',
    15000,
  )
  expect((await voice.innerText()).trim() === '结束', '录音中按钮文字为「结束」')
  expect((await send.isDisabled()) === true, '录音中发送按钮禁用')
  await wait(700)
  await voice.click()
  await waitUntil(async () => (await input.inputValue()) === '帮我创建一个框架', '转写结果插入光标处', 30000)
  expect((await input.inputValue()) === '帮我创建一个框架', '保留已有草稿并追加转写文本')
  await waitUntil(
    async () => (await voice.getAttribute('data-state')) === 'idle',
    '转写后回到空闲态',
    15000,
  )
  expect((await voice.innerText()).trim() === '语音', '转写后按钮恢复「语音」')
  expect((await send.isDisabled()) === false, '转写后发送按钮恢复可用')
  expect((await page.locator('.bio-ai-msg.is-me').count()) === 0, '语音输入不自动发送')
  expect(asrRequests.length === 1, 'mock ASR 收到恰好一次请求', String(asrRequests.length))
  const uploaded = asrRequests[0]
  expect(uploaded?.url === '/v1/audio/transcriptions', 'custom provider 调用 /audio/transcriptions', uploaded?.url ?? '')
  expect(uploaded?.contentType.startsWith('multipart/form-data; boundary=') === true, '上传为 multipart/form-data', uploaded?.contentType ?? '')
  expect(uploaded?.hasFile === true && uploaded?.hasModel === true, 'multipart 同时带 file 与 model 字段')
  expect(uploaded?.hasRiff === true && uploaded?.bodyLength > 44, '上传的是带 RIFF 头的 WAV', `bytes=${uploaded?.bodyLength ?? 0}`)

  const invalid = await fetch(`${BASE}api/ai/transcribe`, {
    method: 'POST',
    headers: { 'content-type': 'audio/wav' },
    body: new Uint8Array([1, 2, 3]),
  })
  const invalidPayload = await invalid.json()
  expect(
    invalid.status === 400 && invalidPayload.code === 'invalid-audio',
    '服务端在调用 ASR 前拒绝非法 WAV',
    `${invalid.status} ${JSON.stringify(invalidPayload)}`,
  )
  expect(asrRequests.length === 1, '非法 WAV 没有转发给 ASR 服务', String(asrRequests.length))

  await voice.click()
  await waitUntil(async () => (await voice.getAttribute('data-state')) === 'recording', '再次进入录音态', 15000)
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await voice.getAttribute('data-state')) === 'idle', 'Esc 取消录音', 15000)
  expect((await voice.innerText()).trim() === '语音', 'Esc 后按钮恢复「语音」')
  await wait(400)
  expect(asrRequests.length === 1, 'Esc 取消后不再上传录音', String(asrRequests.length))

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | ').slice(0, 500))
  expect(consoleErrors.length === 0, '0 console error', consoleErrors.join(' | ').slice(0, 500))

  const failures = checks.filter((check) => check.pass !== true)
  exitCode = failures.length === 0 ? 0 : 1
  console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
  for (const failure of failures) console.log(`FAILED ${failure.label}`)
} catch (error) {
  console.log(`ERROR ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  console.log(serverLines.slice(-80).join('\n'))
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // ignore
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // ignore
  }
  try {
    await new Promise((resolveClose) => asrServer.close(resolveClose))
  } catch {
    // ignore
  }
  rmSync(TEMP_ROOT, { recursive: true, force: true })
}
process.exit(exitCode)
