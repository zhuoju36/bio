import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defineTool } from '@building-in-one/bio-core'
import type { BioProfile } from '@building-in-one/bio-core'

import {
  HEADLESS_EXCLUDED_PLUGIN_IDS,
  checkHeadlessBearerAuth,
  classifyHeadlessBlockedRoute,
  isLoopbackBindHost,
  publicHeadlessPolicySummary,
  resolveHeadlessPolicy,
  stripHeadlessExcludedPlugins,
} from './headless.ts'
import { buildHealthResponse } from './health.ts'
import type { ProfileCapabilities } from './profile-switch.ts'
import { listServerTools, resolveToolCall } from './tool-gateway.ts'

const HEADLESS_STRUCT_CAPS: ProfileCapabilities = {
  cad: false,
  cad3d: false,
  struct: true,
  structAnalysis: true,
  ai: false,
  viewport3d: false,
  normCn: true,
}

test('resolveHeadlessPolicy：默认关闭，开启时提供安全默认值与非回环强制 Token 校验', () => {
  const off = resolveHeadlessPolicy({})
  assert.equal(off.enabled, false)
  assert.equal(off.confirmPolicy, 'require')
  assert.equal(off.allowSolve, false)

  const localOn = resolveHeadlessPolicy({ BIO_HEADLESS: '1' })
  assert.equal(localOn.enabled, true)
  assert.equal(localOn.host, '127.0.0.1')
  assert.equal(localOn.token, undefined)
  assert.equal(localOn.allowSolve, false)
  assert.equal(localOn.confirmPolicy, 'require')
  assert.equal(localOn.allowProfileSwitch, true)
  assert.equal(localOn.allowBundleManage, false)

  assert.throws(
    () => resolveHeadlessPolicy({ BIO_HEADLESS: '1', BIO_HEADLESS_HOST: '0.0.0.0' }),
    /BIO_HEADLESS_TOKEN/,
  )
  assert.throws(
    () => resolveHeadlessPolicy({ BIO_HEADLESS: '1', BIO_HEADLESS_CONFIRM_POLICY: 'yolo' }),
    /BIO_HEADLESS_CONFIRM_POLICY/,
  )

  const remoteOn = resolveHeadlessPolicy({
    BIO_HEADLESS: '1',
    BIO_HEADLESS_HOST: '0.0.0.0',
    BIO_HEADLESS_TOKEN: 's3cr3t-token',
    BIO_ALLOW_AGENT_SOLVE: '1',
    BIO_HEADLESS_CONFIRM_POLICY: 'reversible-auto',
    BIO_HEADLESS_ALLOW_PROFILE_SWITCH: '0',
    BIO_HEADLESS_ALLOW_BUNDLE_MANAGE: '1',
  })
  assert.equal(remoteOn.host, '0.0.0.0')
  assert.equal(remoteOn.allowSolve, true)
  assert.equal(remoteOn.confirmPolicy, 'reversible-auto')
  assert.equal(remoteOn.allowProfileSwitch, false)
  assert.equal(remoteOn.allowBundleManage, true)

  const summary = publicHeadlessPolicySummary(remoteOn)
  assert.equal(summary.authRequired, true)
  assert.equal('token' in summary, false, '脱敏摘要不得包含 token 字段')

  assert.equal(isLoopbackBindHost('127.0.0.1'), true)
  assert.equal(isLoopbackBindHost('localhost'), true)
  assert.equal(isLoopbackBindHost('::1'), true)
  assert.equal(isLoopbackBindHost('0.0.0.0'), false)
})

test('checkHeadlessBearerAuth：放行 GET /api/health，校验其余 /api/* 的 Bearer Token', () => {
  const policy = resolveHeadlessPolicy({
    BIO_HEADLESS: '1',
    BIO_HEADLESS_HOST: '0.0.0.0',
    BIO_HEADLESS_TOKEN: 'top-secret',
  })

  assert.equal(
    checkHeadlessBearerAuth({ method: 'GET', pathname: '/api/health', headers: {} }, policy).ok,
    true,
  )
  const missing = checkHeadlessBearerAuth(
    { method: 'GET', pathname: '/api/tools', headers: {} },
    policy,
  )
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 401)
    assert.equal(missing.code, 'headless-unauthorized')
  }

  const wrong = checkHeadlessBearerAuth(
    { method: 'POST', pathname: '/api/tools/call', headers: { authorization: 'Bearer wrong' } },
    policy,
  )
  assert.equal(wrong.ok, false)

  const valid = checkHeadlessBearerAuth(
    { method: 'POST', pathname: '/api/tools/call', headers: { authorization: 'Bearer top-secret' } },
    policy,
  )
  assert.equal(valid.ok, true)
})

test('classifyHeadlessBlockedRoute：拦截 /api/ai/* 与前端静态路径，放行领域 /api/*', () => {
  assert.equal(classifyHeadlessBlockedRoute('/api/ai/chat')?.code, 'headless-ai-disabled')
  assert.equal(classifyHeadlessBlockedRoute('/api/ai/status')?.code, 'headless-ai-disabled')
  assert.equal(classifyHeadlessBlockedRoute('/api/ai')?.code, 'headless-ai-disabled')
  assert.equal(classifyHeadlessBlockedRoute('/')?.code, 'headless-ui-disabled')
  assert.equal(classifyHeadlessBlockedRoute('/index.html')?.code, 'headless-ui-disabled')
  assert.equal(classifyHeadlessBlockedRoute('/plugins/bio-plugin-ai/index.js')?.code, 'headless-ui-disabled')
  assert.equal(classifyHeadlessBlockedRoute('/api/tools'), null)
  assert.equal(classifyHeadlessBlockedRoute('/api/profile/switch'), null)
  assert.equal(classifyHeadlessBlockedRoute('/api/health'), null)
})

test('stripHeadlessExcludedPlugins：剔除内置 AI、语音、视口、命令壳并清理残留引用', () => {
  const original: BioProfile = {
    id: 'struct',
    name: '结构设计',
    layers: [
      {
        layerId: 'core',
        manifests: [
          { id: 'bio-plugin-ai', entry: '@building-in-one/bio-plugin-ai' },
          { id: 'bio-plugin-speech', entry: '@building-in-one/bio-plugin-speech' },
          { id: 'bio-plugin-viewport', entry: '@building-in-one/bio-plugin-viewport' },
          { id: 'bio-plugin-command', entry: '@building-in-one/bio-plugin-command' },
          {
            id: 'bio-plugin-struct-workbench',
            entry: '@building-in-one/bio-plugin-struct-workbench',
            recommends: ['bio-plugin-viewport', 'bio-plugin-library-cn'],
          },
        ],
      },
    ],
  }
  const stripped = stripHeadlessExcludedPlugins(original)
  const ids = stripped.layers.flatMap((layer) => layer.manifests.map((m) => m.id))
  assert.deepEqual(ids, ['bio-plugin-struct-workbench'])
  for (const excluded of HEADLESS_EXCLUDED_PLUGIN_IDS) {
    assert.equal(ids.includes(excluded), false)
  }
  assert.deepEqual(stripped.layers[0]?.manifests[0]?.recommends, ['bio-plugin-library-cn'])
  // 原对象保持不可变。
  assert.equal(original.layers[0]?.manifests.length, 5)
})

test('tool-gateway（ADR-0078 M1）：aluminum/timber 暴露、python 与 ai 解耦、viewport 显式拒绝、confirmPolicy 分级', () => {
  const tools = [
    defineTool({
      name: 'aluminum.check',
      description: '铝合金验算',
      impact: 'read',
      parameters: {},
      execute: async () => ({ ok: true, value: {} }),
    }),
    defineTool({
      name: 'timber.check',
      description: '木结构验算',
      impact: 'read',
      parameters: {},
      execute: async () => ({ ok: true, value: {} }),
    }),
    defineTool({
      name: 'python.eval',
      description: 'Python 沙箱求值',
      impact: 'read',
      parameters: {},
      execute: async () => ({ ok: true, value: {} }),
    }),
    defineTool({
      name: 'struct.add_beam',
      description: '新增梁',
      impact: 'reversible',
      parameters: {},
      execute: async () => ({ ok: true, value: {} }),
    }),
    defineTool({
      name: 'struct.save',
      description: '保存项目',
      impact: 'irreversible',
      parameters: {},
      execute: async () => ({ ok: true, value: {} }),
    }),
  ]

  // headless 下 capabilities.ai = false，但 pythonSandboxEnabled = true 时仍暴露 python.*，
  // 且 aluminum.* / timber.* 均随 structAnalysis 暴露。
  const listed = listServerTools(tools, HEADLESS_STRUCT_CAPS, {
    headless: true,
    pythonSandboxEnabled: true,
  })
  assert.deepEqual(
    listed.map((t) => t.name),
    ['aluminum.check', 'timber.check', 'python.eval', 'struct.add_beam', 'struct.save'],
  )

  // 未启用 pythonSandbox 且 ai=false 时不暴露 python.*。
  const withoutPython = listServerTools(tools, HEADLESS_STRUCT_CAPS, {
    headless: true,
    pythonSandboxEnabled: false,
  })
  assert.equal(withoutPython.some((t) => t.name === 'python.eval'), false)

  // 依赖浏览器视口的命名空间在 headless 下返回 403 tool-requires-viewport。
  const vpBlocked = resolveToolCall(
    { name: 'sunlight.analyze', arguments: {} },
    tools,
    HEADLESS_STRUCT_CAPS,
    { headless: true },
  )
  assert.equal(vpBlocked.ok, false)
  if (!vpBlocked.ok) {
    assert.equal(vpBlocked.status, 403)
    assert.equal(vpBlocked.code, 'tool-requires-viewport')
  }

  // confirmPolicy: require（默认）拦截 reversible 与 irreversible。
  assert.equal(
    resolveToolCall({ name: 'struct.add_beam', arguments: {} }, tools, HEADLESS_STRUCT_CAPS, {
      confirmPolicy: 'require',
    }).ok,
    false,
  )

  // confirmPolicy: reversible-auto 放行 reversible，仍拦截 irreversible。
  const revAuto = resolveToolCall(
    { name: 'struct.add_beam', arguments: {} },
    tools,
    HEADLESS_STRUCT_CAPS,
    { confirmPolicy: 'reversible-auto' },
  )
  assert.equal(revAuto.ok, true)
  if (revAuto.ok) assert.equal(revAuto.confirmed, true)
  const irrevBlocked = resolveToolCall(
    { name: 'struct.save', arguments: {} },
    tools,
    HEADLESS_STRUCT_CAPS,
    { confirmPolicy: 'reversible-auto' },
  )
  assert.equal(irrevBlocked.ok, false)

  // confirmPolicy: all-auto 全部放行。
  const allAuto = resolveToolCall(
    { name: 'struct.save', arguments: {} },
    tools,
    HEADLESS_STRUCT_CAPS,
    { confirmPolicy: 'all-auto' },
  )
  assert.equal(allAuto.ok, true)
  if (allAuto.ok) assert.equal(allAuto.confirmed, true)
})

test('buildHealthResponse：仅在传入 headlessPolicy 时附加 headless 字段', () => {
  const zeroStats = { hits: 0, misses: 0, derivations: 0, entries: 0 }
  const normal = buildHealthResponse({
    version: '0.1.11',
    profile: 'struct',
    derivation: zeroStats,
  })
  assert.equal('headless' in normal, false)

  const policy = publicHeadlessPolicySummary(resolveHeadlessPolicy({ BIO_HEADLESS: '1' }))
  const headless = buildHealthResponse({
    version: '0.1.11',
    profile: 'struct',
    derivation: zeroStats,
    headlessPolicy: policy,
  })
  assert.equal(headless.headless, true)
  assert.deepEqual(headless.headlessPolicy, policy)
})
