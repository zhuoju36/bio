import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  checkLocalMutationRequest,
  hostnameOfAuthority,
  isLoopbackHostname,
  isMutatingApiRequest,
} from './local-request-guard.ts'

/**
 * 本地变更接口防护：
 *  - Host 必须是回环（DNS rebinding）；
 *  - 带 Origin 必须同源回环，`null` 拒绝；
 *  - Sec-Fetch-Site 只接受 same-origin / none；
 *  - 带 body 必须是 JSON / 二进制（跨站 no-cors 发不了）；
 *  - curl 风格请求（没有 Origin / Sec-Fetch）继续可用。
 */

const local = { host: '127.0.0.1:5173' }

test('只有变更类 /api/* 需要守卫；GET / 静态资源 / OPTIONS 放行', () => {
  assert.equal(isMutatingApiRequest('POST', '/api/settings/update'), true)
  assert.equal(isMutatingApiRequest('DELETE', '/api/workspace/roots'), true)
  assert.equal(isMutatingApiRequest('GET', '/api/settings'), false)
  assert.equal(isMutatingApiRequest('POST', '/assets/x.js'), false)
  assert.equal(
    checkLocalMutationRequest({ method: 'GET', pathname: '/api/settings', headers: { host: 'evil.example' } }).ok,
    true,
  )
  assert.equal(
    checkLocalMutationRequest({ method: 'OPTIONS', pathname: '/api/tools/call', headers: { host: 'evil.example' } })
      .ok,
    true,
  )
})

test('Host 校验：回环别名通过，攻击者域名 / 私网 IP 拒绝（DNS rebinding）', () => {
  for (const host of ['127.0.0.1:5173', 'localhost:5173', '[::1]:5173', '127.0.0.1', 'LOCALHOST.']) {
    const result = checkLocalMutationRequest({
      method: 'POST',
      pathname: '/api/tools/call',
      headers: { host, 'content-type': 'application/json', 'content-length': '2' },
    })
    assert.equal(result.ok, true, host)
  }
  for (const host of ['evil.example:5173', '127.0.0.1.evil.example', '192.168.1.2:5173', '', 'bad host']) {
    const result = checkLocalMutationRequest({
      method: 'POST',
      pathname: '/api/tools/call',
      headers: { host, 'content-type': 'application/json', 'content-length': '2' },
    })
    assert.equal(result.ok, false, host)
    if (!result.ok) {
      assert.equal(result.status, 403)
      assert.equal(result.code, 'invalid-host')
    }
  }
  // 完全没有 Host（HTTP/1.0 / 畸形请求）也拒绝。
  const noHost = checkLocalMutationRequest({
    method: 'POST',
    pathname: '/api/tools/call',
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(noHost.ok, false)
})

test('Origin：本机同源通过；跨站 / null / 坏 URL 拒绝', () => {
  for (const origin of ['http://127.0.0.1:5173', 'http://localhost:5173', 'https://127.0.0.1:8443']) {
    const result = checkLocalMutationRequest({
      method: 'POST',
      pathname: '/api/settings/update',
      headers: { ...local, origin, 'content-type': 'application/json', 'content-length': '2' },
    })
    assert.equal(result.ok, true, origin)
  }
  for (const origin of ['http://evil.example', 'https://attacker.example:443', 'null', 'file:///tmp/x', 'not-a-url']) {
    const result = checkLocalMutationRequest({
      method: 'POST',
      pathname: '/api/settings/update',
      headers: { ...local, origin, 'content-type': 'application/json', 'content-length': '2' },
    })
    assert.equal(result.ok, false, origin)
    if (!result.ok) assert.equal(result.status, 403)
  }
})

test('Sec-Fetch-Site：same-origin / none 通过；cross-site / same-site 拒绝', () => {
  for (const site of ['same-origin', 'none', 'SAME-ORIGIN']) {
    const result = checkLocalMutationRequest({
      method: 'POST',
      pathname: '/api/profile/switch',
      headers: { ...local, 'sec-fetch-site': site, 'content-type': 'application/json', 'content-length': '2' },
    })
    assert.equal(result.ok, true, site)
  }
  for (const site of ['cross-site', 'same-site']) {
    const result = checkLocalMutationRequest({
      method: 'POST',
      pathname: '/api/profile/switch',
      headers: { ...local, 'sec-fetch-site': site, 'content-type': 'application/json', 'content-length': '2' },
    })
    assert.equal(result.ok, false, site)
    if (!result.ok) {
      assert.equal(result.status, 403)
      assert.equal(result.code, 'cross-site-blocked')
    }
  }
})

test('Content-Type：浏览器请求带 body 必须 JSON / 二进制 / WAV 音频；无 body 的 POST 不要求', () => {
  const origin = 'http://127.0.0.1:5173'
  for (const contentType of [
    'application/json',
    'application/json; charset=utf-8',
    'application/octet-stream',
    'audio/wav',
    'audio/wav; charset=binary',
  ]) {
    const result = checkLocalMutationRequest({
      method: 'POST',
      pathname: '/api/system/update/restart',
      headers: { ...local, origin, 'content-type': contentType, 'content-length': '2' },
    })
    assert.equal(result.ok, true, contentType)
  }
  for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
    const result = checkLocalMutationRequest({
      method: 'POST',
      pathname: '/api/settings/update',
      headers: { ...local, origin, 'content-type': contentType, 'content-length': '2' },
    })
    assert.equal(result.ok, false, contentType)
    if (!result.ok) {
      assert.equal(result.status, 415)
      assert.equal(result.code, 'invalid-content-type')
    }
  }
  // chunked 带 body 但没有 Content-Type：同样 415。
  const chunked = checkLocalMutationRequest({
    method: 'POST',
    pathname: '/api/settings/update',
    headers: { ...local, 'sec-fetch-site': 'same-origin', 'transfer-encoding': 'chunked' },
  })
  assert.equal(chunked.ok, false)
  if (!chunked.ok) assert.equal(chunked.status, 415)

  // 没有 body 的 POST（如 restart）不需要 Content-Type。
  const noBody = checkLocalMutationRequest({
    method: 'POST',
    pathname: '/api/system/update/restart',
    headers: { ...local, origin },
  })
  assert.equal(noBody.ok, true)
})

test('curl 风格：没有 Origin / Sec-Fetch、Host 回环 → 通过（不破坏命令行）', () => {
  const json = checkLocalMutationRequest({
    method: 'POST',
    pathname: '/api/tools/call',
    headers: { ...local, 'user-agent': 'curl/8.0', 'content-type': 'application/json', 'content-length': '24' },
  })
  assert.equal(json.ok, true)
  // `curl -d` 默认发 application/x-www-form-urlencoded；没有 Origin 时放行，
  // 否则现有命令行脚本会被 415 打断（浏览器跨站请求仍先被 Origin 拦住）。
  const form = checkLocalMutationRequest({
    method: 'POST',
    pathname: '/api/settings/update',
    headers: { ...local, 'user-agent': 'curl/8.0', 'content-type': 'application/x-www-form-urlencoded', 'content-length': '10' },
  })
  assert.equal(form.ok, true)
})

test('authority 解析：IPv6 / 端口 / 非法形式', () => {
  assert.equal(hostnameOfAuthority('[::1]:5173'), '::1')
  assert.equal(hostnameOfAuthority('[::1]'), '::1')
  assert.equal(hostnameOfAuthority('127.0.0.1:5173'), '127.0.0.1')
  assert.equal(hostnameOfAuthority('localhost'), 'localhost')
  assert.equal(hostnameOfAuthority('evil.example:443'), 'evil.example')
  assert.equal(hostnameOfAuthority(''), undefined)
  assert.equal(hostnameOfAuthority('::1:5173'), undefined)
  assert.equal(isLoopbackHostname('[::1]'), true)
  assert.equal(isLoopbackHostname('127.0.0.1'), true)
  assert.equal(isLoopbackHostname('10.0.0.1'), false)
})
