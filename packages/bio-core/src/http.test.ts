import assert from 'node:assert/strict'
import test from 'node:test'

import { HttpRouteRegistryImpl } from './http.ts'

test('HttpRouteRegistryImpl: longest prefix match, conflict guard, and disposal', async () => {
  const registry = new HttpRouteRegistryImpl()
  const steelHandle = registry.register({
    prefixes: ['/api/steel'],
    handle: () => ({ status: 200, json: { route: 'steel' } }),
  })
  const bimHandle = registry.register({
    prefixes: ['/api/bim/project', '/api/bim/clash'],
    handle: () => ({ status: 200, json: { route: 'bim' } }),
  })

  assert.equal(registry.list().length, 2)
  assert.ok(registry.match('/api/steel'))
  assert.ok(registry.match('/api/steel/preferences'))
  assert.equal(registry.match('/api/steel-other'), undefined)
  assert.ok(registry.match('/api/bim/project/open'))
  assert.ok(registry.match('/api/bim/clash'))

  assert.throws(
    () =>
      registry.register({
        prefixes: ['/api/steel/'],
        handle: () => ({ status: 200, json: {} }),
      }),
    /HTTP 路由前缀重复/,
  )

  steelHandle.dispose()
  assert.equal(registry.match('/api/steel/preferences'), undefined)
  assert.equal(registry.list().length, 1)

  bimHandle()
  assert.equal(registry.list().length, 0)
})
