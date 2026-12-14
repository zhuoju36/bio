import assert from 'node:assert/strict'
import test from 'node:test'

import { createHost, createProfileRuntime, installLoader } from '@building-in-one/bio-host'
import { BIM_PROFILE, STRUCT_PROFILE } from './profiles.ts'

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

    const bimReport = await runtime.apply(BIM_PROFILE)
    assert.equal(bimReport.failed.length, 0)
    assert.ok(host.bio.http.match('/api/ifc/status'))
    assert.ok(host.bio.http.match('/api/bim/project/open'))
    assert.equal(host.bio.http.match('/api/steel/preferences'), undefined)
  } finally {
    await runtime.dispose()
    await host.stop()
  }
})
