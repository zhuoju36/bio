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

test('非 media 权限保留默认放行', async () => {
  const { check, request } = install()
  assert.equal(check(null, 'notifications', ORIGIN, {}), true)
  assert.equal(
    await requestResult(request, {}, null, 'notifications'),
    true,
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
