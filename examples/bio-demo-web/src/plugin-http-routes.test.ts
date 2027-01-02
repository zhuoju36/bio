import assert from 'node:assert/strict'
import test from 'node:test'

import { createHost, createProfileRuntime, installLoader } from '@building-in-one/bio-host'
import { buildOpenApiDocument } from './openapi.ts'
import { capabilitiesOf } from './profile-switch.ts'
import { BIM_PROFILE, STRUCT_PROFILE } from './profiles.ts'
import { listServerTools } from './tool-gateway.ts'

test('plugin HTTP routes: steel/concrete/ifc register on host.bio.http and dispose cleanly on profile switch', async () => {
  const host = createHost()
  await host.start()
  installLoader(host, { root: new URL('..', import.meta.url).pathname })
  await new Promise((r) => setTimeout(r, 100))
  const runtime = createProfileRuntime(host, { root: new URL('..', import.meta.url).pathname })

  try {
    const structWithoutWasmSolver = {
      ...STRUCT_PROFILE,
      layers: STRUCT_PROFILE.layers.map((layer) => ({
        ...layer,
        manifests: layer.manifests.filter((m) => m.id !== 'bio-plugin-struct-solver-femrs'),
      })),
    }
    const structReport = await runtime.apply(structWithoutWasmSolver)
    assert.equal(
      structReport.failed.length,
      0,
      `structProfile failures: ${JSON.stringify(structReport.failed)}`,
    )

    const steelRoute = host.bio.http.match('/api/steel/preferences')
    assert.ok(steelRoute, 'steel plugin should register /api/steel on host.bio.http')
    const concreteRoute = host.bio.http.match('/api/concrete/preferences')
    assert.ok(concreteRoute, 'concrete plugin should register /api/concrete on host.bio.http')
    assert.equal(host.bio.http.match('/api/ifc/status'), undefined)
    // ADR-0086：结构材料统计是默认内置插件，路由与三类 AI 工具随 profile 装配。
    const materialRoute = host.bio.http.match('/api/struct/material-takeoff')
    assert.ok(materialRoute, 'material-takeoff plugin should register /api/struct/material-takeoff')
    // 真实 profile 装配下路由能解析到 workbench 服务：无文档时是 400（不是 503 能力缺失）。
    const materialResponse = await materialRoute.handle({
      method: 'GET',
      pathname: '/api/struct/material-takeoff',
      search: new URLSearchParams(),
      body: undefined,
    })
    assert.equal(materialResponse.status, 400)
    for (const name of [
      'struct.material_takeoff',
      'struct.material_takeoff_detail',
      'struct.export_material_takeoff',
    ]) {
      assert.ok(host.bio.tools.get(name), `默认 struct profile 应登记 AI 工具 ${name}`)
    }
    // ADR-0105：工程量统计同为默认内置插件，独立 Ribbon 页签对应独立只读路由与三类工具。
    const quantityRoute = host.bio.http.match('/api/struct/quantity-takeoff')
    assert.ok(quantityRoute, 'quantity-takeoff plugin should register /api/struct/quantity-takeoff')
    const quantityResponse = await quantityRoute.handle({
      method: 'GET',
      pathname: '/api/struct/quantity-takeoff',
      search: new URLSearchParams(),
      body: undefined,
    })
    assert.equal(quantityResponse.status, 400)
    for (const name of [
      'struct.quantity_takeoff',
      'struct.quantity_takeoff_detail',
      'struct.export_quantity_takeoff',
    ]) {
      assert.ok(host.bio.tools.get(name), `默认 struct profile 应登记 AI 工具 ${name}`)
    }

    const steelRes = await steelRoute.handle({
      method: 'GET',
      pathname: '/api/steel/state',
      search: new URLSearchParams(),
      body: undefined,
    })
    assert.equal(steelRes.status, 400)
    assert.equal((steelRes as { readonly json: { readonly ok?: boolean } }).json.ok, false)

    const concreteRes = await concreteRoute.handle({
      method: 'GET',
      pathname: '/api/concrete/state',
      search: new URLSearchParams(),
      body: undefined,
    })
    assert.equal(concreteRes.status, 400)
    assert.equal((concreteRes as { readonly json: { readonly ok?: boolean } }).json.ok, false)

    assert.ok(
      host.ctx.structAnalysis.loadsApi !== undefined,
      'struct workbench should expose loadsApi without static import in server',
    )

    await runtime.dispose()
    assert.equal(host.bio.http.match('/api/steel/preferences'), undefined)
    assert.equal(host.bio.http.match('/api/concrete/preferences'), undefined)
    assert.equal(host.bio.http.match('/api/struct/material-takeoff'), undefined)
    assert.equal(host.bio.tools.get('struct.material_takeoff'), undefined)
    assert.equal(host.bio.tools.get('struct.material_takeoff_detail'), undefined)
    assert.equal(host.bio.tools.get('struct.export_material_takeoff'), undefined)
    assert.equal(host.bio.http.match('/api/struct/quantity-takeoff'), undefined)
    assert.equal(host.bio.tools.get('struct.quantity_takeoff'), undefined)
    assert.equal(host.bio.tools.get('struct.quantity_takeoff_detail'), undefined)
    assert.equal(host.bio.tools.get('struct.export_quantity_takeoff'), undefined)

    const bimReport = await runtime.apply(BIM_PROFILE)
    assert.equal(bimReport.failed.length, 0)
    assert.ok(host.bio.http.match('/api/ifc/status'))
    assert.ok(host.bio.http.match('/api/bim/project/open'))
    assert.equal(host.bio.http.match('/api/struct/material-takeoff'), undefined)
    assert.equal(host.bio.http.match('/api/struct/quantity-takeoff'), undefined)
    assert.equal(host.bio.http.match('/api/steel/preferences'), undefined)
  } finally {
    await runtime.dispose()
    await host.stop()
  }
})

test('多高层 Addon 叠加：安装后登记 /api/struct/multistory 与 AI 工具；未安装时都不存在', async () => {
  const host = createHost()
  await host.start()
  installLoader(host, { root: new URL('..', import.meta.url).pathname })
  await new Promise((r) => setTimeout(r, 100))
  const runtime = createProfileRuntime(host, { root: new URL('..', import.meta.url).pathname })
  const withoutSolver = (profile: typeof STRUCT_PROFILE) => ({
    ...profile,
    layers: profile.layers.map((layer) => ({
      ...layer,
      manifests: layer.manifests.filter((m) => m.id !== 'bio-plugin-struct-solver-femrs'),
    })),
  })

  try {
    const plain = await runtime.apply(withoutSolver(STRUCT_PROFILE))
    assert.deepEqual(plain.failed, [])
    assert.equal(host.bio.http.match('/api/struct/multistory/storeys'), undefined)
    assert.equal(host.bio.tools.get('struct.list_storeys'), undefined)
    assert.equal(host.bio.tools.get('struct.propose_storeys'), undefined)

    const withAddon = await runtime.apply({
      ...withoutSolver(STRUCT_PROFILE),
      layers: [
        ...withoutSolver(STRUCT_PROFILE).layers,
        {
          bundle: '@building-in-one/bio-bundle-addon-struct-multistory',
          manifests: [
            {
              id: 'bio-plugin-struct-multistory',
              entry: '@building-in-one/bio-plugin-struct-multistory',
              name: '多高层结构',
              trustLevel: 'official',
              provides: ['structSpecializations', 'structMetrics'],
              capabilities: ['struct.specialization.multistory'],
              requires: ['bio-plugin-struct-workbench'],
              client: './client/index.js',
            },
          ],
        },
      ],
    })
    assert.deepEqual(withAddon.failed, [], JSON.stringify(withAddon.failed))
    const route = host.bio.http.match('/api/struct/multistory/storeys')
    assert.ok(route, '安装 Addon 后应登记多高层 HTTP 路由')
    assert.deepEqual(route.prefixes, ['/api/struct/multistory'])
    for (const name of [
      'struct.list_storeys',
      'struct.set_storey_groups',
      'struct.propose_storeys',
      'struct.storey_metrics',
    ]) {
      assert.ok(host.bio.tools.get(name), `安装 Addon 后应登记 AI 工具 ${name}`)
    }
    // /api/tools 与 /api/openapi.json 的过滤口径：命名空间 struct 随结构分析
    // 能力暴露；Addon 不存在时工具本身未登记，因此两边都不会出现。
    const caps = capabilitiesOf(withAddon)
    const listed = listServerTools(host.bio.tools.list(), caps, { headless: true })
    for (const name of [
      'struct.list_storeys',
      'struct.set_storey_groups',
      'struct.propose_storeys',
      'struct.storey_metrics',
    ]) {
      assert.ok(listed.some((tool) => tool.name === name), `Headless 工具表应含 ${name}`)
    }
    const openapi = buildOpenApiDocument({
      version: '0.1.0',
      serverUrl: 'http://127.0.0.1:1',
      profile: { id: 'struct', name: '结构设计' },
      capabilities: caps,
      tools: listed,
      headlessPolicy: undefined,
    })
    assert.ok(
      openapi.components.schemas['ToolArgs_struct_list_storeys'],
      'OpenAPI 应自动包含多高层工具的参数 schema',
    )

    await runtime.dispose()
    assert.equal(host.bio.http.match('/api/struct/multistory/storeys'), undefined)
    assert.equal(host.bio.tools.get('struct.list_storeys'), undefined)

    // 卸载 Addon 后重新装配纯净 struct profile：路由与 AI 工具必须恢复为不存在。
    const uninstalledRuntime = createProfileRuntime(host, {
      root: new URL('..', import.meta.url).pathname,
    })
    try {
      const restored = await uninstalledRuntime.apply(withoutSolver(STRUCT_PROFILE))
      assert.deepEqual(restored.failed, [], JSON.stringify(restored.failed))
      assert.equal(host.bio.http.match('/api/struct/multistory/storeys'), undefined)
      assert.equal(host.bio.tools.get('struct.list_storeys'), undefined)
      assert.equal(host.bio.tools.get('struct.storey_metrics'), undefined)
      const restoredCaps = capabilitiesOf(restored)
      const restoredTools = listServerTools(host.bio.tools.list(), restoredCaps, {
        headless: true,
      })
      assert.equal(
        restoredTools.some((tool) => tool.name.startsWith('struct.list_storeys')),
        false,
      )
    } finally {
      await uninstalledRuntime.dispose()
    }
  } finally {
    await runtime.dispose()
    await host.stop()
  }
})
