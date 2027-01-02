import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ALLOW_INSECURE_BASE_URL_ENV,
  AiBaseUrlError,
  checkAiBaseUrl,
  checkAiBaseUrlSync,
  classifyIpAddress,
  inspectAiBaseUrl,
  isPrivateAddress,
} from './base-url.ts'
import {
  PROVIDER_PRESETS,
  requestChatCompletion,
  resolveAiConnection,
  verifyAiConnection,
} from './index.ts'
import type { FetchLike } from './index.ts'

/**
 * `baseUrl` 安全边界：SSRF 与 API Key 外带。
 *
 * 钉住的决策点：
 *  - 默认只允许 https；
 *  - 私网 / 回环 / 链路本地 / 元数据地址（含 DNS 解析结果）一律拒绝；
 *  - 设置页可确认后使用私网 / 回环，但链路本地 / 元数据始终拒绝；
 *  - 本地开发仍可通过环境变量显式放行回环 http；
 *  - 从预设 host 换到自定义 host 时不继承环境/旧 key；
 *  - 3xx 不跟随；坏地址在发请求前就失败。
 */

test('https 公网预设通过；尾部斜杠与路径不影响', () => {
  for (const url of [
    'https://api.deepseek.com',
    'https://api.deepseek.com/v1',
    'https://api.moonshot.cn/v1/',
    'https://example.com/openai',
  ]) {
    const checked = checkAiBaseUrlSync(url)
    assert.equal(checked.ok, true, `${url} 应通过`)
    if (checked.ok) assert.equal(checked.url.hostname.length > 0, true)
  }
})

test('默认拒绝 http（即使目标是公网）', () => {
  const checked = checkAiBaseUrlSync('http://api.deepseek.com')
  assert.equal(checked.ok, false)
  if (!checked.ok) {
    assert.match(checked.reason, /只允许 https/)
    assert.match(checked.reason, /本地地址访问/)
  }
})

test('默认拒绝回环 / 私网 / 链路本地 / 元数据 IP（https 也一样）', () => {
  const rejected = [
    'https://127.0.0.1',
    'https://127.0.0.1:8443/v1',
    'https://localhost',
    'https://localhost:8443/v1',
    'https://[::1]',
    'https://10.0.0.8',
    'https://172.16.0.1',
    'https://172.31.255.255',
    'https://192.168.1.1',
    'https://100.64.0.1',
    'https://169.254.169.254',
    'https://169.254.1.1',
    'https://0.0.0.0',
    'https://224.0.0.1',
    'https://[fe80::1]',
    'https://[fc00::1]',
    'https://[ff02::1]',
    'https://[::ffff:127.0.0.1]',
    'https://[64:ff9b::7f00:1]',
    'https://metadata.google.internal',
  ]
  for (const url of rejected) {
    const checked = checkAiBaseUrlSync(url)
    assert.equal(checked.ok, false, `${url} 必须被拒绝`)
  }
})

test('IPv6 完整解析：压缩、内嵌 IPv4 与站点本地地址 fail-closed', () => {
  const rejected = [
    'https://[::]',
    'https://[0:0:0:0:0:0:0:0]',
    'https://[0:0:0:0:0:0:0:1]',
    'https://[::ffff:7f00:1]',
    'https://[::ffff:192.168.1.1]',
    'https://[::ffff:0:127.0.0.1]',
    'https://[::7f00:1]',
    'https://[::127.0.0.1]',
    'https://[64:ff9b::a00:1]',
    'https://[64:ff9b:1::a00:1]',
    'https://[2002:a00:1::]',
    'https://[fec0::1]',
    'https://[fd00:0:0:0:0:0:0:1]',
  ]
  for (const url of rejected) {
    const checked = checkAiBaseUrlSync(url)
    assert.equal(checked.ok, false, `${url} 必须被拒绝`)
  }
  for (const url of ['https://[2606:2800:220:1::1]', 'https://[2001:4860:4860::8888]']) {
    const checked = checkAiBaseUrlSync(url)
    assert.equal(checked.ok, true, `${url} 应通过`)
  }
})

test('本地开发：显式开关后才允许 http + 回环，且只限回环', () => {
  const allowed = [
    'http://127.0.0.1:8080',
    'http://127.0.0.1:8080/v1',
    'http://127.0.1.1:8080',
    'http://localhost:8080',
    'http://app.localhost:8080',
    'http://[::1]:8080',
    'http://[0:0:0:0:0:0:0:1]:8080',
    'https://127.0.0.1:8443',
  ]
  for (const url of allowed) {
    const checked = checkAiBaseUrlSync(url, { allowLocalInsecure: true })
    assert.equal(checked.ok, true, `${url} 在显式开关下应通过`)
  }
  // 开关只放行回环，不会放行私网或公网 http。
  for (const url of [
    'http://10.0.0.1',
    'http://192.168.1.1',
    'http://169.254.169.254',
    'http://api.deepseek.com',
  ]) {
    const checked = checkAiBaseUrlSync(url, { allowLocalInsecure: true })
    assert.equal(checked.ok, false, `${url} 仍必须被拒绝`)
  }
})

test('本地开发回环名：允许解析到严格回环，仍拒绝非回环私网 / 公网', async () => {
  const local = await checkAiBaseUrl('https://localhost', {
    allowLocalInsecure: true,
    lookup: async () => ['127.0.0.1', '::1'],
  })
  assert.equal(local.ok, true, '白名单回环名允许解析到严格回环地址')

  for (const address of ['169.254.169.254', '10.0.0.7', '93.184.216.34']) {
    const checked = await checkAiBaseUrl('https://localhost', {
      allowLocalInsecure: true,
      lookup: async () => [address],
    })
    assert.equal(checked.ok, false, `回环名解析到 ${address} 必须拒绝`)
  }
})

test('拒绝非 http(s) 协议、userinfo、片段', () => {
  for (const url of [
    'file:///etc/passwd',
    'ftp://example.com',
    'gopher://example.com',
    'https://user:pass@example.com',
    'https://example.com#frag',
    'not a url',
    '',
  ]) {
    const checked = checkAiBaseUrlSync(url)
    assert.equal(checked.ok, false, `${JSON.stringify(url)} 必须被拒绝`)
  }
})

test('isPrivateAddress：公网放行、内嵌私网拒绝', () => {
  for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:2800:220:1::1']) {
    assert.equal(isPrivateAddress(address), false, address)
  }
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '169.254.169.254',
    '::',
    '::1',
    '0:0:0:0:0:0:0:1',
    'fe80::1',
    'fec0::1',
    'fd00::1',
    '::ffff:10.0.0.1',
    '::ffff:0:127.0.0.1',
    '::127.0.0.1',
    '64:ff9b::a00:1',
    '64:ff9b:1::a00:1',
    '2002:7f00:1::',
  ]) {
    assert.equal(isPrivateAddress(address), true, address)
  }
})

test('DNS 解析到私网 → 拒绝；任一解析结果私网即拒绝', async () => {
  const privateLookup = async () => ['93.184.216.34', '10.0.0.1']
  const checked = await checkAiBaseUrl('https://api.example.com', { lookup: privateLookup })
  assert.equal(checked.ok, false)
  if (!checked.ok) assert.match(checked.reason, /解析到私网/)

  const publicLookup = async () => ['93.184.216.34', '2606:2800:220:1::1']
  const ok = await checkAiBaseUrl('https://api.example.com', { lookup: publicLookup })
  assert.equal(ok.ok, true)

  const failing = async () => {
    throw new Error('ENOTFOUND')
  }
  const failed = await checkAiBaseUrl('https://api.example.com', { lookup: failing })
  assert.equal(failed.ok, false)
  if (!failed.ok) assert.match(failed.reason, /无法解析|ENOTFOUND|解析/)
})

test('resolve：默认预设 host 继承环境 key；自定义 host 不再继承', () => {
  const preset = resolveAiConnection({}, { DEEPSEEK_API_KEY: 'sk-env' })
  assert.equal(preset.apiKey, 'sk-env')
  assert.equal(preset.baseUrlError, undefined)

  const custom = resolveAiConnection(
    { baseUrl: 'https://ai-proxy.example.com/v1' },
    { DEEPSEEK_API_KEY: 'sk-env', BIO_AI_API_KEY: 'sk-bio' },
  )
  assert.equal(custom.baseUrl, 'https://ai-proxy.example.com/v1')
  assert.equal(custom.apiKey, undefined, '换 host 后不得继承环境 key')

  // 预设 host 的另一种路径（同 host）仍可继承。
  const sameHost = resolveAiConnection(
    { baseUrl: 'https://api.deepseek.com/v2' },
    { DEEPSEEK_API_KEY: 'sk-env' },
  )
  assert.equal(sameHost.apiKey, 'sk-env')

  // 显式重新输入 key 才允许自定义 host 使用。
  const explicit = resolveAiConnection(
    { baseUrl: 'https://ai-proxy.example.com/v1', apiKey: 'sk-new' },
    { DEEPSEEK_API_KEY: 'sk-env' },
  )
  assert.equal(explicit.apiKey, 'sk-new')
})

test('resolve：坏 baseUrl 记入 baseUrlError 且不携带密钥', () => {
  for (const baseUrl of ['http://8.8.8.8:8080', 'https://169.254.169.254', 'file:///x']) {
    const connection = resolveAiConnection(
      { baseUrl, apiKey: 'sk-explicit' },
      { DEEPSEEK_API_KEY: 'sk-env' },
    )
    assert.equal(connection.baseUrlError !== undefined, true, baseUrl)
    assert.equal(connection.apiKey, undefined, baseUrl)
  }
  const local = resolveAiConnection(
    { baseUrl: 'http://127.0.0.1:8080', apiKey: 'sk-local' },
    { [ALLOW_INSECURE_BASE_URL_ENV]: '1' },
  )
  assert.equal(local.baseUrlError, undefined)
  assert.equal(local.apiKey, 'sk-local')
})

test('resolve：AI 插件允许已确认的私网 / 本机地址（https 与 http），不依赖本地开发开关', () => {
  for (const baseUrl of [
    'http://127.0.0.1:8080',
    'https://localhost:8443/v1',
    'http://192.168.1.20:8000/v1',
    'https://10.0.0.5/v1',
    'http://172.16.0.8:9000/v1',
    'https://[fd00::1]:8443/v1',
  ]) {
    const connection = resolveAiConnection(
      { baseUrl, apiKey: 'sk-private' },
      { DEEPSEEK_API_KEY: 'sk-env' },
    )
    assert.equal(connection.baseUrlError, undefined, baseUrl)
    assert.equal(connection.apiKey, 'sk-private', baseUrl)
  }
})

test('私网地址分类：RFC1918 / ULA / 回环可用，链路本地 / 元数据 / 保留始终 blocked', () => {
  const cases: Array<[string, ReturnType<typeof classifyIpAddress>]> = [
    ['10.0.0.7', 'private'],
    ['172.16.0.1', 'private'],
    ['192.168.1.20', 'private'],
    ['100.64.0.1', 'private'],
    ['127.0.0.1', 'loopback'],
    ['::1', 'loopback'],
    ['fd00::1', 'private'],
    ['8.8.8.8', 'public'],
    ['2606:2800:220:1::1', 'public'],
    ['169.254.169.254', 'blocked'],
    ['100.100.100.200', 'blocked'],
    ['168.63.129.16', 'blocked'],
    ['224.0.0.1', 'blocked'],
    ['fe80::1', 'blocked'],
    ['fec0::1', 'blocked'],
    ['fd00:ec2::254', 'blocked'],
    ['not-an-ip', 'invalid'],
  ]
  for (const [address, expected] of cases) {
    assert.equal(classifyIpAddress(address), expected, address)
  }
})

test('allowPrivateNetwork：放行确认后的私网 / 回环 http 与 https，但始终拒绝元数据和保留地址', () => {
  for (const url of [
    'https://192.168.1.20/v1',
    'http://192.168.1.20:8000/v1',
    'http://10.0.0.5:8000/v1',
    'https://[fd00::1]/v1',
    'http://127.0.0.1:8080/v1',
    'https://localhost:8443/v1',
  ]) {
    const checked = checkAiBaseUrlSync(url, { allowPrivateNetwork: true })
    assert.equal(checked.ok, true, `${url} 在确认后应通过`)
  }
  for (const url of [
    'https://169.254.169.254',
    'https://100.100.100.200',
    'https://[fd00:ec2::254]',
    'https://[fe80::1]',
    'https://224.0.0.1',
    'https://metadata.google.internal',
    'http://8.8.8.8',
  ]) {
    const checked = checkAiBaseUrlSync(url, { allowPrivateNetwork: true })
    assert.equal(checked.ok, false, `${url} 即使允许私网也必须被拒绝`)
  }
})

test('allowPrivateNetwork + DNS：私网域名放行；公网 http 与解析到元数据的域名仍拒绝', async () => {
  const privateLookup = async () => ['10.0.0.7']
  for (const url of ['https://llm.intranet/v1', 'http://llm.intranet/v1']) {
    const checked = await checkAiBaseUrl(url, {
      allowPrivateNetwork: true,
      lookup: privateLookup,
    })
    assert.equal(checked.ok, true, url)
  }

  const publicHttp = await checkAiBaseUrl('http://api.example.com/v1', {
    allowPrivateNetwork: true,
    lookup: async () => ['93.184.216.34'],
  })
  assert.equal(publicHttp.ok, false)
  if (!publicHttp.ok) assert.match(publicHttp.reason, /公网.*https|https.*公网/u)

  const metadata = await checkAiBaseUrl('https://llm.intranet/v1', {
    allowPrivateNetwork: true,
    lookup: async () => ['169.254.169.254'],
  })
  assert.equal(metadata.ok, false)
  if (!metadata.ok) assert.match(metadata.reason, /链路本地|元数据|保留/u)
})

test('inspectAiBaseUrl：保存前返回 public / private / loopback 风险，公网 http 与元数据直接失败', async () => {
  const publicResult = await inspectAiBaseUrl('https://api.example.com/v1', {
    lookup: async () => ['93.184.216.34'],
  })
  assert.equal(publicResult.ok, true)
  if (publicResult.ok) assert.equal(publicResult.risk, 'public')

  const privateResult = await inspectAiBaseUrl('https://llm.intranet/v1', {
    lookup: async () => ['10.0.0.7'],
  })
  assert.equal(privateResult.ok, true)
  if (privateResult.ok) assert.equal(privateResult.risk, 'private')

  const loopbackResult = await inspectAiBaseUrl('http://127.0.0.1:8080/v1')
  assert.equal(loopbackResult.ok, true)
  if (loopbackResult.ok) assert.equal(loopbackResult.risk, 'loopback')

  const publicHttp = await inspectAiBaseUrl('http://api.example.com/v1', {
    lookup: async () => ['93.184.216.34'],
  })
  assert.equal(publicHttp.ok, false)
  if (!publicHttp.ok) assert.match(publicHttp.reason, /公网.*https|https/u)

  for (const url of [
    'https://169.254.169.254',
    'https://100.100.100.200',
    'https://[fd00:ec2::254]',
    'https://metadata.google.internal',
  ]) {
    const result = await inspectAiBaseUrl(url)
    assert.equal(result.ok, false, url)
  }

  const failedDns = await inspectAiBaseUrl('https://llm.intranet/v1', {
    lookup: async () => {
      throw new Error('ENOTFOUND')
    },
  })
  assert.equal(failedDns.ok, false)
  if (!failedDns.ok) assert.match(failedDns.reason, /无法解析/u)
})

test('fake provider 不受 baseUrl 校验影响', () => {
  const connection = resolveAiConnection({}, { AI_PROVIDER: 'fake' })
  assert.equal(connection.provider, 'fake')
  assert.equal(connection.baseUrl, PROVIDER_PRESETS.fake.baseUrl)
  assert.equal(connection.baseUrlError, undefined)
})

/** 记录请求的假 fetch。 */
function fakeFetch(
  status: number,
  payload: unknown,
): { fetchImpl: FetchLike; calls: { url: string; auth: string | undefined }[] } {
  const calls: { url: string; auth: string | undefined }[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, auth: init.headers['authorization'] })
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    }
  }
  return { fetchImpl, calls }
}

test('重定向：verify / chat 都不跟随 3xx，也不把 key 发给 Location', async () => {
  const verify = fakeFetch(302, { location: 'http://169.254.169.254/latest/meta-data' })
  const verified = await verifyAiConnection({
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'sk-secret',
    model: 'deepseek-flash',
    fetchImpl: verify.fetchImpl,
  })
  assert.equal(verified.ok, false)
  assert.match(verified.error ?? '', /重定向/)
  assert.equal(verify.calls.length, 1, '不得跟随重定向再发一次')
  assert.equal(verify.calls[0]?.url, 'https://api.deepseek.com/models')

  const chat = fakeFetch(307, {})
  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-secret',
      model: 'deepseek-flash',
      request: { messages: [{ role: 'user', content: '你好' }] },
      fetchImpl: chat.fetchImpl,
    }),
    /重定向/,
  )
  assert.equal(chat.calls.length, 1)
})

test('坏 baseUrl：verify 返回可操作错误、chat 在发请求前抛错、key 不外带', async () => {
  const { fetchImpl, calls } = fakeFetch(200, { data: [] })
  const verified = await verifyAiConnection({
    baseUrl: 'http://169.254.169.254',
    apiKey: 'sk-secret',
    model: 'deepseek-flash',
    fetchImpl,
  })
  assert.equal(verified.ok, false)
  assert.match(verified.error ?? '', /只允许 https/)
  assert.equal(calls.length, 0)

  await assert.rejects(
    requestChatCompletion({
      baseUrl: 'https://127.0.0.1:8443',
      apiKey: 'sk-secret',
      model: 'deepseek-flash',
      request: { messages: [{ role: 'user', content: '你好' }] },
      fetchImpl,
    }),
    (error: unknown) => error instanceof AiBaseUrlError,
  )
  assert.equal(calls.length, 0)
})

test('verify：合法预设经注入 transport 正常返回（不联网）', async () => {
  const { fetchImpl, calls } = fakeFetch(200, { data: [{ id: 'deepseek-flash' }] })
  const result = await verifyAiConnection({
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'sk-secret',
    model: 'deepseek-flash',
    fetchImpl,
  })
  assert.equal(result.ok, true)
  assert.equal(result.modelFound, true)
  assert.deepEqual(calls, [{ url: 'https://api.deepseek.com/models', auth: 'Bearer sk-secret' }])
})
