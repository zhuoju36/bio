import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  installMicrophonePermissions,
  type MicrophonePermissionOptions,
  type MicrophoneSessionLike,
  type PermissionCheckHandler,
  type PermissionRequestHandler,
} from './microphone-permissions.ts'

const PRIMARY = { id: 'primary' }
const OTHER = { id: 'other' }
const ORIGIN = 'http://127.0.0.1:5199'

function install(options: Partial<MicrophonePermissionOptions> = {}) {
  let check: PermissionCheckHandler | undefined
  let request: PermissionRequestHandler | undefined
  const session: MicrophoneSessionLike = {
    setPermissionCheckHandler(handler) {
      check = handler
    },
    setPermissionRequestHandler(handler) {
      request = handler
    },
  }
  installMicrophonePermissions(session, {
    primary: () => PRIMARY,
    appOrigin: ORIGIN,
    platform: 'linux',
    ...options,
  })
  assert.ok(check !== undefined)
  assert.ok(request !== undefined)
  return { check, request }
}

function requestResult(
  request: PermissionRequestHandler,
  details: { isMainFrame?: boolean; requestingUrl?: string; mediaTypes?: readonly string[] },
  contents: unknown = PRIMARY,
  permission = 'media',
): Promise<boolean> {
  return new Promise((resolve) => {
    request(contents, permission, (granted) => resolve(granted), details)
  })
}

test('白名单外的权限默认拒绝（含非 media 权限）', async () => {
  const { check, request } = install()
  for (const permission of ['notifications', 'geolocation', 'openExternal', 'clipboard-read']) {
    assert.equal(check(null, permission, ORIGIN, {}), false, permission)
    assert.equal(check(PRIMARY, permission, ORIGIN, { isMainFrame: true }), false, permission)
    assert.equal(
      await requestResult(
        request,
        { isMainFrame: true, requestingUrl: `${ORIGIN}/` },
        PRIMARY,
        permission,
      ),
      false,
      permission,
    )
  }
})

test('clipboard-sanitized-write：仅在主窗口、主 frame、同源时放行', async () => {
  const { check, request } = install()
  assert.equal(check(PRIMARY, 'clipboard-sanitized-write', ORIGIN, { isMainFrame: true }), true)
  assert.equal(
    await requestResult(
      request,
      { isMainFrame: true, requestingUrl: `${ORIGIN}/?workspace=portal-frame` },
      PRIMARY,
      'clipboard-sanitized-write',
    ),
    true,
  )
  assert.equal(check(OTHER, 'clipboard-sanitized-write', ORIGIN, { isMainFrame: true }), false)
  assert.equal(
    check(PRIMARY, 'clipboard-sanitized-write', 'http://127.0.0.1:5999', { isMainFrame: true }),
    false,
  )
  assert.equal(
    check(PRIMARY, 'clipboard-sanitized-write', ORIGIN, { isMainFrame: false }),
    false,
  )
  assert.equal(
    await requestResult(
      request,
      { isMainFrame: false, requestingUrl: `${ORIGIN}/` },
      PRIMARY,
      'clipboard-sanitized-write',
    ),
    false,
  )
  assert.equal(
    await requestResult(
      request,
      { isMainFrame: true, requestingUrl: 'https://example.com/' },
      PRIMARY,
      'clipboard-sanitized-write',
    ),
    false,
  )
})

test('media：仅在主窗口、主 frame、同源、audio 时放行', async () => {
  const { check, request } = install()
  assert.equal(check(PRIMARY, 'media', ORIGIN, { isMainFrame: true, mediaType: 'audio' }), true)
  assert.equal(
    await requestResult(request, {
      isMainFrame: true,
      requestingUrl: `${ORIGIN}/?workspace=portal-frame`,
      mediaTypes: ['audio'],
    }),
    true,
  )

  assert.equal(check(OTHER, 'media', ORIGIN, { isMainFrame: true, mediaType: 'audio' }), false)
  assert.equal(
    check(PRIMARY, 'media', 'http://127.0.0.1:5999', { isMainFrame: true, mediaType: 'audio' }),
    false,
  )
  assert.equal(check(PRIMARY, 'media', ORIGIN, { isMainFrame: false, mediaType: 'audio' }), false)
  assert.equal(check(PRIMARY, 'media', ORIGIN, { isMainFrame: true, mediaType: 'video' }), false)
  assert.equal(
    await requestResult(request, {
      isMainFrame: true,
      requestingUrl: `${ORIGIN}/`,
      mediaTypes: ['audio', 'video'],
    }),
    false,
  )
  assert.equal(
    await requestResult(request, {
      isMainFrame: false,
      requestingUrl: `${ORIGIN}/`,
      mediaTypes: ['audio'],
    }),
    false,
  )
  assert.equal(
    await requestResult(request, {
      isMainFrame: true,
      requestingUrl: 'https://example.com/',
      mediaTypes: ['audio'],
    }),
    false,
  )
})

test('macOS：check 依赖系统授权，request 通过 askForMediaAccess 请求', async () => {
  let status = 'not-determined'
  const asked: string[] = []
  const { check, request } = install({
    platform: 'darwin',
    getMediaAccessStatus: () => status,
    askForMediaAccess: (mediaType) => {
      asked.push(mediaType)
      status = 'granted'
      return Promise.resolve(true)
    },
  })
  assert.equal(check(PRIMARY, 'media', ORIGIN, { isMainFrame: true, mediaType: 'audio' }), false)
  assert.equal(
    await requestResult(request, {
      isMainFrame: true,
      requestingUrl: ORIGIN,
      mediaTypes: ['audio'],
    }),
    true,
  )
  assert.deepEqual(asked, ['microphone'])
  assert.equal(check(PRIMARY, 'media', ORIGIN, { isMainFrame: true, mediaType: 'audio' }), true)

  const denied = install({
    platform: 'darwin',
    getMediaAccessStatus: () => 'denied',
    askForMediaAccess: () => Promise.resolve(false),
  })
  assert.equal(denied.check(PRIMARY, 'media', ORIGIN, { isMainFrame: true, mediaType: 'audio' }), false)
  assert.equal(
    await requestResult(denied.request, {
      isMainFrame: true,
      requestingUrl: ORIGIN,
      mediaTypes: ['audio'],
    }),
    false,
  )
})
