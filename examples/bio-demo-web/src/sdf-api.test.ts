/**
 * `/api/sdf/mesh` 服务层单测（P245）。
 *
 * 用假内核覆盖 HTTP 语义：请求校验、成功帧、错误码 → 状态码、懒加载失败。
 * 真实 libfive wasm 由 `bio-sdf` 自己的测试与演示真机验收覆盖，这里不重复烧
 * 几秒 CPU。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SdfKernelException } from '@building-in-one/bio-sdf'
import type { MeshData } from '@building-in-one/bio-mesh'
import type { SdfKernel, SdfMesh, SdfNode } from '@building-in-one/bio-sdf'

import {
  SDF_PATH,
  createLazySdfKernel,
  createSdfService,
  dispatchSdfAction,
  resolveSdfRoute,
  sdfHttpStatus,
} from './sdf-api.ts'

function fakeMeshData(): MeshData {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    faceOfTriangle: new Uint32Array([0]),
    edges: [],
  }
}

function fakeMesh(): SdfMesh {
  return {
    mesh: fakeMeshData(),
    cells: 64,
    meshMs: 1.5,
    vertexCount: 3,
    triangleCount: 1,
    minFeature: 0.01,
    bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
    resolution: 64,
    padding: 0.01,
    key: 'key-1',
    cached: false,
  }
}

function fakeKernel(overrides: Partial<SdfKernel> = {}): SdfKernel {
  return {
    version: 'fake-sdf',
    createTree: async () => 1,
    mesh: async () => fakeMesh(),
    dispose: async () => {},
    heapBytes: async () => 0,
    close: async () => {},
    ...overrides,
  }
}

const NODE: SdfNode = { op: 'sphere', r: 1 }
const BOUNDS = { min: [-1, -1, -1], max: [1, 1, 1] }
const VALID = { node: NODE, bounds: BOUNDS, resolution: 64 }

test('SDF 路由：只接受 POST /api/sdf/mesh，其它回可读 404', () => {
  assert.deepEqual(resolveSdfRoute('POST', `${SDF_PATH}/mesh`), {
    kind: 'action',
    action: 'mesh',
  })
  for (const [method, pathname] of [
    ['GET', `${SDF_PATH}/mesh`],
    ['POST', SDF_PATH],
    ['POST', `${SDF_PATH}/other`],
    ['POST', '/api/mesh'],
  ] as const) {
    const route = resolveSdfRoute(method, pathname)
    assert.equal(route.kind, 'response')
    if (route.kind === 'response') {
      assert.equal(route.response.status, 404)
      assert.equal(route.response.body['ok'], false)
    }
  }
})

test('SDF 服务：成功帧携带网格与溯源字段', async () => {
  const calls: unknown[] = []
  const service = createSdfService({
    get: async () =>
      fakeKernel({
        mesh: async (node, bounds, resolution, padding) => {
          calls.push({ node, bounds, resolution, padding })
          return fakeMesh()
        },
      }),
  })
  const response = await service.mesh(VALID)
  assert.equal(response.status, 200)
  assert.equal(response.body['ok'], true)
  const mesh = response.body['mesh'] as Record<string, unknown>
  assert.deepEqual(mesh['positions'], [0, 0, 0, 1, 0, 0, 0, 1, 0])
  assert.deepEqual(mesh['indices'], [0, 1, 2])
  assert.deepEqual(mesh['normals'], [0, 0, 1, 0, 0, 1, 0, 0, 1])
  assert.equal(response.body['triangleCount'], 1)
  assert.equal(response.body['cells'], 64)
  assert.equal(response.body['key'], 'key-1')
  assert.equal(calls.length, 1)
})

test('SDF 服务：树/请求不合法回 400 sdf-invalid-tree（含字段路径）', async () => {
  const service = createSdfService({ get: async () => fakeKernel() })
  for (const [body, field] of [
    [{ bounds: BOUNDS, resolution: 64 }, 'node'],
    [{ node: { op: 'sphere', r: -1 }, bounds: BOUNDS, resolution: 64 }, 'node.r'],
    [{ node: NODE, bounds: { min: [0, 0, 0], max: [0, 0, 0] }, resolution: 64 }, 'bounds.max[0]'],
    [{ node: NODE, bounds: BOUNDS, resolution: 63 }, 'resolution'],
    [{ node: NODE, bounds: BOUNDS, resolution: 64, padding: -1 }, 'padding'],
  ] as const) {
    const response = await service.mesh(body)
    assert.equal(response.status, 400, field)
    const error = response.body['error'] as Record<string, unknown>
    assert.equal(error['code'], 'sdf-invalid-tree')
    assert.equal(error['field'], field)
  }
  // 非对象/坏 JSON 解析后的 null 同样回 400，不抛异常。
  assert.equal((await service.mesh(null)).status, 400)
  assert.equal((await service.mesh([])).status, 400)
})

test('SDF 服务：内核错误码 → 状态码，原文保留', async () => {
  assert.equal(sdfHttpStatus('sdf-invalid-tree'), 400)
  assert.equal(sdfHttpStatus('sdf-mesh-empty'), 422)
  assert.equal(sdfHttpStatus('sdf-mesh-timeout'), 504)
  assert.equal(sdfHttpStatus('sdf-kernel-error'), 503)

  const service = createSdfService({
    get: async () =>
      fakeKernel({
        mesh: async () => {
          throw new SdfKernelException(
            'sdf-mesh-empty',
            'SDF 网格为空：单独对无限平面求网格。',
            'node',
          )
        },
      }),
  })
  const response = await service.mesh(VALID)
  assert.equal(response.status, 422)
  const error = response.body['error'] as Record<string, unknown>
  assert.equal(error['code'], 'sdf-mesh-empty')
  assert.equal(error['field'], 'node')
  assert.match(String(error['message']), /网格为空/)
})

test('SDF 服务：非契约异常收敛成 503 sdf-kernel-error', async () => {
  const service = createSdfService({
    get: async () =>
      fakeKernel({
        mesh: async () => {
          throw new Error('worker 崩了')
        },
      }),
  })
  const response = await service.mesh(VALID)
  assert.equal(response.status, 503)
  const error = response.body['error'] as Record<string, unknown>
  assert.equal(error['code'], 'sdf-kernel-error')
  assert.match(String(error['message']), /worker 崩了/)
})

test('SDF 服务：内核装载失败回 503 sdf-unavailable，且不缓存失败', async () => {
  let attempts = 0
  const service = createSdfService(
    createLazySdfKernel(async () => {
      attempts += 1
      if (attempts === 1) throw new Error('wasm 缺文件')
      return fakeKernel()
    }),
  )
  const failed = await service.mesh(VALID)
  assert.equal(failed.status, 503)
  const error = failed.body['error'] as Record<string, unknown>
  assert.equal(error['code'], 'sdf-unavailable')
  assert.match(String(error['message']), /wasm 缺文件/)

  // 失败不缓存：下一次请求会重新尝试并成功。
  const recovered = await service.mesh(VALID)
  assert.equal(recovered.status, 200)
  assert.equal(attempts, 2)
})

test('SDF 分发：未知 action 回 404，已知 action 调 service', async () => {
  const service = createSdfService({ get: async () => fakeKernel() })
  assert.equal((await dispatchSdfAction(service, 'mesh', VALID)).status, 200)
  const unknown = await dispatchSdfAction(service, 'boolean', VALID)
  assert.equal(unknown.status, 404)
  const error = unknown.body['error'] as Record<string, unknown>
  assert.equal(error['code'], 'sdf-route-not-found')
})
