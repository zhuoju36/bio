/**
 * P320 安全真机验收：AI baseUrl SSRF / 本地变更接口防护 / 请求体上限 /
 * 路由 JSON.parse 与 headersSent 防护。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p320-security-acceptance.mjs
 *
 * 两段真实服务（互不共享数据目录）：
 *  ① `struct`   —— 本地变更接口来源守卫、坏 JSON、AI baseUrl 配置与密钥继承；
 *  ② `cad-only` —— `/api/draft/*` 的坏 JSON、二进制通道请求体上限。
 *
 * 断言 ≥30；日志写 p320-verify-log.txt。全部走真实 HTTP（含原始 socket 的
 * 畸形 Host / chunked 请求），不 mock 服务端。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer, connect } from 'node:net'
import { request as httpRequest } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const DXF_MODULE =
  process.env.DXF_MODULE ?? '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DXF_GEOM_MODULE =
  process.env.DXF_GEOM_MODULE ??
  '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const LOG_PATH = resolve(HERE, 'p320-verify-log.txt')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const waitUntil = async (predicate, label, timeout = 60000, interval = 150) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch {
      // 服务还在启动 / 切换。
    }
    await wait(interval)
  }
  throw new Error(`等待超时：${label}`)
}

async function freePort() {
  return await new Promise((done, fail) => {
    const probe = createNetServer()
    probe.unref()
    probe.on('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => done(typeof address === 'object' && address !== null ? address.port : 0))
    })
  })
}

/** 启动真实演示服务。 */
function startServer(profile, dataRoot, extraEnv = {}) {
  const dataDir = `${dataRoot}/data`
  const workspaceDir = `${dataRoot}/workspace`
  rmSync(dataRoot, { recursive: true, force: true })
  mkdirSync(workspaceDir, { recursive: true })
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(server.port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
      // 验收用更小的请求体上限，避免真的发 32 MiB。
      BIO_MAX_BODY_BYTES: '65536',
      ...(existsSync(DXF_MODULE)
        ? { DRAFT_MODULE: DXF_MODULE, DXF_MODULE, DXF_GEOM_MODULE }
        : {}),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.trim() !== '') lines.push(line)
  })
  child.stderr.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) {
      if (line.trim() !== '') lines.push(`[stderr] ${line}`)
    }
  })
  return { child, lines }
}

const server = { port: 0 }

async function withServer(profile, phaseName, fn, extraEnv = {}) {
  server.port = await freePort()
  const base = `http://127.0.0.1:${server.port}`
  const handle = startServer(profile, `/tmp/p320-acc-${phaseName}`, extraEnv)
  try {
    await waitUntil(async () => {
      const response = await fetch(`${base}/api/health`)
      return response.ok
    }, `${phaseName} 服务启动`)
    note(`— 服务 ${profile} 已启动：${base}`)
    await fn(base)
  } finally {
    handle.child.kill('SIGTERM')
    await wait(200)
    if (handle.child.exitCode === null) handle.child.kill('SIGKILL')
    if (checks.some((check) => !check.pass)) {
      note(`— ${phaseName} 服务日志（末尾 40 行）：`)
      for (const line of handle.lines.slice(-40)) note(`  ${line}`)
    }
  }
}

/** 普通 JSON 请求（fetch 会自动带 Host: 127.0.0.1）。 */
async function jsonFetch(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
    ...(options.body === undefined ? {} : { body: options.body }),
  })
  const text = await response.text()
  let body
  try {
    body = text === '' ? undefined : JSON.parse(text)
  } catch {
    body = text
  }
  return { status: response.status, headers: response.headers, text, body }
}

/** 可控 Host / Origin 头的普通 JSON 请求（Node fetch 会把 Host 视为受限头）。 */
function httpJson(port, options = {}) {
  return new Promise((done, fail) => {
    const body = options.body
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path: options.path ?? '/',
        headers: options.headers ?? {},
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          text += chunk
        })
        res.on('end', () => {
          let parsed
          try {
            parsed = text === '' ? undefined : JSON.parse(text)
          } catch {
            parsed = text
          }
          done({ status: res.statusCode ?? 0, text, body: parsed })
        })
      },
    )
    req.on('error', fail)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** 原始 HTTP 请求：畸形 Host / 声明超长 Content-Length / chunked 用。 */
async function rawHttp(port, requestText, options = {}) {
  return await new Promise((done, fail) => {
    const socket = connect({ host: '127.0.0.1', port }, () => {
      socket.write(requestText)
      if (options.chunks !== undefined) {
        for (const chunk of options.chunks) socket.write(chunk)
        socket.write('0\r\n\r\n')
      } else {
        socket.end()
      }
    })
    let buffer = ''
    const timer = setTimeout(() => {
      socket.destroy()
      fail(new Error('raw HTTP 超时'))
    }, 15000)
    socket.on('data', (chunk) => {
      buffer += String(chunk)
    })
    socket.on('end', () => {
      clearTimeout(timer)
      done(buffer)
    })
    socket.on('close', () => {
      clearTimeout(timer)
      done(buffer)
    })
    socket.on('error', (error) => {
      clearTimeout(timer)
      fail(error)
    })
  })
}

/** 从原始响应里取状态码与 body。 */
function parseRaw(response) {
  const [head = '', ...rest] = response.split('\r\n\r\n')
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1] ?? 0)
  return { status, head, body: rest.join('\r\n\r\n') }
}

/** 发一个带 body 的本地变更为 JSON 的请求。 */
function postJson(base, path, payload, extraHeaders = {}) {
  return jsonFetch(base, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(payload),
  })
}

const results = await (async () => {
  /* ═════════════ ① struct profile：来源守卫 / 坏 JSON / AI baseUrl ═════════════ */
  await withServer(
    'struct',
    'struct',
    async (base) => {
      const health = await jsonFetch(base, '/api/health')
      expect(health.status === 200 && health.body.ok === true, 'struct：健康检查 200')
      expect(health.body.profile === 'struct', 'struct：profile 身份正确', String(health.body.profile))

      const status = await jsonFetch(base, '/api/ai/status')
      expect(status.status === 200, 'AI 状态 200')
      expect(status.body.configured === true, 'AI：环境变量密钥被读到（configured=true）')
      expect(
        !status.text.includes('sk-') && !Object.hasOwn(status.body, 'apiKey'),
        'AI 状态不回显密钥 / 不返回 apiKey 字段',
        status.text.slice(0, 160),
      )

      /* ── Host / Origin / Sec-Fetch-Site ── */
      const hostEvil = await httpJson(server.port, {
        method: 'POST',
        path: '/api/settings/update',
        headers: {
          Host: 'evil.example',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength('{"ns":"bio-plugin-ai"}')),
        },
        body: '{"ns":"bio-plugin-ai"}',
      })
      expect(
        hostEvil.status === 403 && hostEvil.body?.error?.code === 'invalid-host',
        'DNS rebinding：Host=evil.example 的变更请求 403',
        JSON.stringify(hostEvil.body),
      )

      const originEvil = await postJson(
        base,
        '/api/settings/update',
        { ns: 'bio-plugin-ai' },
        { Origin: 'http://evil.example' },
      )
      expect(
        originEvil.status === 403 && originEvil.body?.error?.code === 'cross-origin-blocked',
        '跨站 Origin 的变更请求 403',
        JSON.stringify(originEvil.body),
      )

      const originNull = await postJson(
        base,
        '/api/settings/update',
        { ns: 'bio-plugin-ai' },
        { Origin: 'null' },
      )
      expect(originNull.status === 403, 'Origin: null 的变更请求 403')

      const crossSite = await postJson(
        base,
        '/api/settings/update',
        { ns: 'bio-plugin-ai' },
        { 'sec-fetch-site': 'cross-site' },
      )
      expect(
        crossSite.status === 403 && crossSite.body?.error?.code === 'cross-site-blocked',
        'Sec-Fetch-Site: cross-site 的变更请求 403',
      )

      const localBrowser = await postJson(
        base,
        '/api/settings/update',
        { ns: 'no-such-namespace' },
        { Origin: base, 'sec-fetch-site': 'same-origin' },
      )
      expect(localBrowser.status !== 403 && localBrowser.status !== 415, '本机同源浏览器请求通过来源守卫')

      const textPlain = await postJson(
        base,
        '/api/settings/update',
        { ns: 'bio-plugin-ai' },
        { Origin: base, 'content-type': 'text/plain' },
      )
      expect(
        textPlain.status === 415 && textPlain.body?.error?.code === 'invalid-content-type',
        '浏览器请求带 text/plain body → 415（跨站 no-cors 的简单类型）',
      )

      const formCurl = await jsonFetch(base, '/api/settings/update', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: JSON.stringify({ ns: 'no-such-namespace' }),
      })
      expect(formCurl.status !== 415, 'curl 风格（无 Origin）的表单 Content-Type 不拦（保持命令行可用）')

      /* ── 坏 JSON：11 处路由共用 readJsonBody，统一 400 ── */
      for (const [path, label] of [
        ['/api/settings/update', 'settings/update'],
        ['/api/settings/reset', 'settings/reset'],
        ['/api/tools/call', 'tools/call'],
        ['/api/workspace/roots', 'workspace/roots'],
        ['/api/profile/switch', 'profile/switch'],
        ['/api/ai/chat', 'ai/chat'],
        ['/api/struct/import-dxf', 'struct/import-dxf'],
        ['/api/struct/import-s2k', 'struct/import-s2k'],
      ]) {
        const broken = await jsonFetch(base, path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{not json',
        })
        expect(
          broken.status === 400,
          `坏 JSON ${label} → 400（不是 500）`,
          String(broken.status) + ' ' + String(broken.text).slice(0, 120),
        )
      }

      /* ── 请求体上限：声明超长 & chunked ── */
      const declared = parseRaw(
        await rawHttp(
          server.port,
          `POST /api/settings/update HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nContent-Type: application/json\r\nContent-Length: 1048576\r\nConnection: close\r\n\r\n`,
        ),
      )
      expect(declared.status === 413, 'Content-Length 声明超限 → 413（不读 body）', String(declared.status))

      const chunked = parseRaw(
        await rawHttp(
          server.port,
          `POST /api/settings/update HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`,
          { chunks: Array.from({ length: 20 }, () => `2000\r\n${'a'.repeat(8192)}\r\n`) },
        ),
      )
      expect(chunked.status === 413, '无 Content-Length 的 chunked 超限 → 413（流式字节上限）', String(chunked.status))

      /* ── 畸形 Host：URL 构造在 try 内，不崩进程 ── */
      const badUrl = parseRaw(
        await rawHttp(
          server.port,
          'GET /api/health HTTP/1.1\r\nHost: [bad\r\nConnection: close\r\n\r\n',
        ),
      )
      expect(badUrl.status === 400, '畸形 Host → 400 invalid-request-url（不是进程崩溃）', String(badUrl.status))
      const stillAlive = await jsonFetch(base, '/api/health')
      expect(stillAlive.status === 200, '畸形 Host 之后服务仍健康')

      /* ── 跨站重启：403，且服务没被重启 ── */
      const restartEvil = await jsonFetch(base, '/api/system/update/restart', {
        method: 'POST',
        headers: { Origin: 'http://evil.example' },
      })
      expect(restartEvil.status === 403, '跨站 POST /api/system/update/restart → 403')
      await wait(250)
      const aliveAfterRestart = await jsonFetch(base, '/api/health')
      expect(aliveAfterRestart.status === 200, '被拒绝的重启没有真的重启服务')

      /* ── AI baseUrl：HTTPS 回环默认拒绝、不携带密钥 ── */
      const saveLoopback = await postJson(base, '/api/settings/update', {
        ns: 'bio-plugin-ai',
        patch: { baseUrl: 'https://127.0.0.1:9/v1', apiKey: 'sk-loopback-secret' },
      })
      expect(saveLoopback.status === 200, '设置服务接受 https 形状的 baseUrl（安全判定在其后）')
      const loopbackStatus = await jsonFetch(base, '/api/ai/status')
      expect(
        loopbackStatus.body.baseUrlError !== undefined &&
          /回环|私网|只允许/.test(String(loopbackStatus.body.baseUrlError)),
        'AI 状态：回环 baseUrl 被拒并给出原因',
        String(loopbackStatus.body.baseUrlError),
      )
      expect(loopbackStatus.body.configured === false, '回环 baseUrl 时 configured=false（状态如实）')

      const verifyLoopback = await jsonFetch(base, '/api/ai/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      expect(
        verifyLoopback.status === 400 && /接口地址不可用/.test(String(verifyLoopback.body?.error)),
        '坏 baseUrl 的测试连接返回 400 + 可操作原因',
        String(verifyLoopback.text).slice(0, 200),
      )

      /* ── 自定义 host：不继承环境密钥；显式重输才带走 ── */
      const custom = await postJson(base, '/api/settings/update', {
        ns: 'bio-plugin-ai',
        patch: { baseUrl: 'https://ai-proxy.example.com/v1', apiKey: '' },
      })
      expect(custom.status === 200, '保存自定义 https baseUrl 成功')
      const customStatus = await jsonFetch(base, '/api/ai/status')
      expect(
        customStatus.body.configured === false,
        '自定义 baseUrl 不继承环境密钥（configured=false，强制重输）',
        String(customStatus.text).slice(0, 160),
      )

      await postJson(base, '/api/settings/update', {
        ns: 'bio-plugin-ai',
        patch: { apiKey: 'sk-explicit-secret' },
      })
      const explicitStatus = await jsonFetch(base, '/api/ai/status')
      expect(explicitStatus.body.configured === true, '显式重新输入 key 后 configured=true')

      // 再换一次 host 但不重输 key：旧显式 key 必须被清掉（设置层强制重输）。
      await postJson(base, '/api/settings/update', {
        ns: 'bio-plugin-ai',
        patch: { baseUrl: 'https://ai-proxy-2.example.com/v1' },
      })
      const changedHost = await jsonFetch(base, '/api/ai/status')
      expect(
        changedHost.body.configured === false,
        '改到另一个 host 且未重输 key：旧显式 key 不跟随（configured=false）',
        String(changedHost.text).slice(0, 160),
      )

      // 恢复预设：清空 baseUrl 与显式 key，环境密钥重新生效。
      await postJson(base, '/api/settings/update', {
        ns: 'bio-plugin-ai',
        patch: { baseUrl: '', apiKey: '' },
      })
      const restored = await jsonFetch(base, '/api/ai/status')
      expect(restored.body.configured === true, '恢复预设 host 后重新继承环境密钥')
      expect(!restored.text.includes('sk-'), 'AI 状态（恢复后）仍不回显任何密钥')

      /* ── GET 不受来源守卫影响 ── */
      const getEvilHost = parseRaw(
        await rawHttp(
          server.port,
          'GET /api/ai/status HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n',
        ),
      )
      expect(getEvilHost.status === 200, 'GET /api/ai/status 不因 Host 被变更守卫拦截（只读）')
    },
    { DEEPSEEK_API_KEY: 'sk-acc-env-secret' },
  )

  /* ═════════════ ② cad-only profile：/api/draft/* 坏 JSON 与二进制上限 ═════════════ */
  await withServer('cad-only', 'cad', async (base) => {
    for (const path of [
      '/api/draft/save',
      '/api/draft/scene/drop',
      '/api/draft/scene/break',
      '/api/draft/scene/trim',
      '/api/draft/break-at-intersections',
      '/api/draft/trim',
    ]) {
      const broken = await jsonFetch(base, path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not json',
      })
      expect(
        broken.status === 400,
        `cad-only 坏 JSON ${path} → 400（不是 500）`,
        String(broken.status) + ' ' + String(broken.text).slice(0, 120),
      )
    }

    // 二进制通道：chunked 超限同样 413（不依赖 Content-Length）。
    const binaryChunked = parseRaw(
      await rawHttp(
        server.port,
        `POST /api/draft/scene HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`,
        { chunks: Array.from({ length: 20 }, () => `2000\r\n${'b'.repeat(8192)}\r\n`) },
      ),
    )
    expect(
      binaryChunked.status === 413,
      'cad 二进制通道 chunked 超限 → 413',
      String(binaryChunked.status),
    )

    // 合法 JSON 空 body 不应被 413 误伤（回到业务校验）。
    const emptySave = await jsonFetch(base, '/api/draft/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(emptySave.status === 400 && emptySave.body?.error !== undefined, '空 JSON 走业务校验（不是 413/500）')
  })
})()

const passed = checks.filter((check) => check.pass).length
note('')
note(`== P320 安全验收：${passed}/${checks.length} 通过`)
writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
if (passed !== checks.length) {
  console.error(`\n${checks.length - passed} 项失败。日志：${LOG_PATH}`)
  process.exit(1)
}
console.log(`\n全部通过。日志：${LOG_PATH}`)
