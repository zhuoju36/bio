/**
 * 真机集成测试：直接调 `SolidKernelClient`（Node worker + OCCT wasm）。
 *
 * 这不是替身测试：每个断言都经过真实的 `BRepPrimAPI` / `BRepAlgoAPI` /
 * `BRepMesh` / `STEPControl`。跑一遍约 10–20 s（wasm 编译约 1.8 s），
 * 所以放在 `pnpm test` 的 demo 测试组里，而不是每个包的默认单测。
 *
 * 口径与 `docs/solid-wasm-benchmark.md` 一致：内存看 `HEAPU8.byteLength`，
 * 件数看 `status().bodies`；1k 立方体只记录数字，不做生产级性能断言。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  isSolidKernelError,
  raycastMesh,
  validateMesh,
} from '@building-in-one/bio-solid'
import type { SolidBBox } from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })

function near(actual: number, expected: number, relative = 1e-9): void {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= relative * scale,
    `${actual} ≠ ${expected}（相对误差 ${Math.abs(actual - expected) / scale}）`,
  )
}

function boundsNear(actual: SolidBBox, expected: SolidBBox, tolerance = 1e-9): void {
  for (const axis of [0, 1, 2] as const) {
    near(actual.min[axis], expected.min[axis], tolerance)
    near(actual.max[axis], expected.max[axis], tolerance)
  }
}

describe('OCCT wasm 内核（真机）', () => {
  before(async () => {
    const status = await kernel.status()
    assert.equal(status.version, 'opencascade.js@1.1.1')
    // 66 MB wasm（本包 1.1.1 实测 65,864,037 字节）；只断言数量级，避免构建差异。
    assert.ok(status.wasmBytes > 60 * 1024 * 1024, `wasmBytes=${status.wasmBytes}`)
    assert.ok(status.memory.heapBytes > 0)
    assert.equal(status.bodies, 0)
    assert.ok(status.loadMs > 0)
  })

  after(async () => {
    await kernel.close()
  })

  test('status 报告 wasm 大小 / 内存 / body 数', async () => {
    const status = await kernel.status()
    assert.ok(status.wasmBytes > 60 * 1024 * 1024)
    assert.ok(status.memory.heapBytes >= 64 * 1024 * 1024)
    assert.ok(status.memory.rssBytes > status.memory.heapBytes)
  })

  test('box 10×10×10：体积 1000、面积 600、包围盒正确', async () => {
    const box = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    near(box.mass.volume, 1000, 1e-9)
    near(box.mass.area, 600, 1e-9)
    boundsNear(box.mass.bounds, { min: [0, 0, 0], max: [10, 10, 10] })
    near(box.mass.centroid[0], 5, 1e-9)
    near(box.mass.centroid[1], 5, 1e-9)
    near(box.mass.centroid[2], 5, 1e-9)
    assert.equal(box.faceCount, 6)

    const bbox = await kernel.query(box.bodyId, { kind: 'bbox' })
    assert.deepEqual(bbox, { kind: 'bbox', bounds: { min: [0, 0, 0], max: [10, 10, 10] } })

    // 惯性矩（密度按 1）：立方体绕质心 Ixx = m(y²+z²)/12 = 1000×200/12。
    const withInertia = await kernel.query(box.bodyId, { kind: 'mass', withInertia: true })
    assert.equal(withInertia.kind, 'mass')
    if (withInertia.kind === 'mass') {
      assert.equal(withInertia.mass.inertia?.length, 9)
      near(withInertia.mass.inertia?.[0] ?? 0, 1000 * (100 + 100) / 12, 1e-6)
      near(withInertia.mass.inertia?.[4] ?? 0, 1000 * (100 + 100) / 12, 1e-6)
      near(withInertia.mass.inertia?.at(-1) ?? 0, 1000 * (100 + 100) / 12, 1e-6)
    }
    assert.ok((await kernel.dispose(box.bodyId)) === true)
  })

  test('布尔 cut：体积减小、valid=true、bodyId 是新体', async () => {
    const box = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const cylinder = await kernel.create({ kind: 'cylinder', size: [5, 20] })
    const cut = await kernel.boolean('cut', box.bodyId, cylinder.bodyId)
    assert.notEqual(cut.bodyId, box.bodyId)
    assert.notEqual(cut.bodyId, cylinder.bodyId)
    // 圆柱轴在原点、box 在 [0,10]³：只挖掉四分之一圆柱截面。
    // 1000 − (π×25/4)×10 = 803.6504…
    near(cut.mass.volume, 1000 - (Math.PI * 25 * 10) / 4, 1e-9)
    assert.ok(cut.mass.volume < box.mass.volume)
    assert.equal(cut.faceCount, 7)
    const valid = await kernel.query(cut.bodyId, { kind: 'valid' })
    assert.deepEqual(valid, { kind: 'valid', valid: true })
    // 输入体仍在（布尔产生新体，不消费输入）。
    const boxAgain = await kernel.query(box.bodyId, { kind: 'mass' })
    assert.equal(boxAgain.kind, 'mass')
    await kernel.dispose(box.bodyId)
    await kernel.dispose(cylinder.bodyId)
    await kernel.dispose(cut.bodyId)
  })

  test('tessellate：索引/faceId 合法、法线归一、边线非空', async () => {
    const box = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const cylinder = await kernel.create({ kind: 'cylinder', size: [5, 20] })
    const cut = await kernel.boolean('cut', box.bodyId, cylinder.bodyId)
    const result = await kernel.tessellate(cut.bodyId, { lod: 'medium' })
    assert.ok(result.triangleCount > 0)
    assert.equal(result.triangleCount, result.mesh.indices.length / 3)
    assert.equal(result.mesh.faceOfTriangle.length, result.triangleCount)
    const issues = validateMesh(result.mesh, result.faceCount)
    assert.deepEqual(issues, [])
    assert.ok(result.mesh.edges.length > 0)
    for (const edge of result.mesh.edges) {
      assert.ok(edge.points.length >= 6, '每条边至少两个点')
      assert.equal(edge.points.length % 3, 0)
    }
    // 每个三角形法线是单位向量（面内累计后归一化）。
    for (let triangle = 0; triangle < result.triangleCount; triangle += 1) {
      const [i0, i1, i2] = [
        result.mesh.indices[triangle * 3] as number,
        result.mesh.indices[triangle * 3 + 1] as number,
        result.mesh.indices[triangle * 3 + 2] as number,
      ]
      const ax = result.mesh.positions[i0 * 3] as number
      const ay = result.mesh.positions[i0 * 3 + 1] as number
      const az = result.mesh.positions[i0 * 3 + 2] as number
      const bx = result.mesh.positions[i1 * 3] as number
      const by = result.mesh.positions[i1 * 3 + 1] as number
      const bz = result.mesh.positions[i1 * 3 + 2] as number
      const cx = result.mesh.positions[i2 * 3] as number
      const cy = result.mesh.positions[i2 * 3 + 1] as number
      const cz = result.mesh.positions[i2 * 3 + 2] as number
      const ux = bx - ax
      const uy = by - ay
      const uz = bz - az
      const vx = cx - ax
      const vy = cy - ay
      const vz = cz - az
      const nx = uy * vz - uz * vy
      const ny = uz * vx - ux * vz
      const nz = ux * vy - uy * vx
      assert.ok(Math.hypot(nx, ny, nz) > 0, `三角形 ${triangle} 退化`)
      const length = Math.hypot(
        result.mesh.normals[i0 * 3] as number,
        result.mesh.normals[i0 * 3 + 1] as number,
        result.mesh.normals[i0 * 3 + 2] as number,
      )
      near(length, 1, 1e-6)
    }
    await kernel.dispose(box.bodyId)
    await kernel.dispose(cylinder.bodyId)
    await kernel.dispose(cut.bodyId)
  })

  test('ray query 命中真实 faceId；与网格 raycast 的最近面一致', async () => {
    const box = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const cylinder = await kernel.create({ kind: 'cylinder', size: [5, 20] })
    const cut = await kernel.boolean('cut', box.bodyId, cylinder.bodyId)
    const ray = { origin: [8, 8, -10] as const, direction: [0, 0, 1] as const }
    const result = await kernel.query(cut.bodyId, { kind: 'ray', ray })
    assert.equal(result.kind, 'ray')
    if (result.kind !== 'ray') return
    assert.ok(result.hit)
    if (result.hit === null) return
    assert.ok(result.hit.faceId >= 0)
    near(result.hit.point[2], 0, 1e-9)
    near(result.hit.distance, 10, 1e-9)

    const mesh = await kernel.tessellate(cut.bodyId, { lod: 'fine' })
    const js = raycastMesh(mesh.mesh, ray)
    assert.ok(js, '网格 raycast 应命中')
    if (js) assert.equal(js.faceId, result.hit.faceId)

    const miss = await kernel.query(cut.bodyId, {
      kind: 'ray',
      ray: { origin: [100, 100, -10], direction: [0, 0, 1] },
    })
    assert.equal(miss.kind, 'ray')
    if (miss.kind === 'ray') assert.equal(miss.hit, null)

    await kernel.dispose(box.bodyId)
    await kernel.dispose(cylinder.bodyId)
    await kernel.dispose(cut.bodyId)
  })

  test('transform：平移 / 旋转 / 缩放（体积按立方）', async () => {
    // transform 就地改 body，所以每种变换用独立 body，避免前一次的结果叠加。
    const movedBox = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const moved = await kernel.transform({ bodyId: movedBox.bodyId, translate: [100, 0, 0] })
    boundsNear(moved.mass.bounds, { min: [100, 0, 0], max: [110, 10, 10] })
    near(moved.mass.volume, 1000, 1e-9)

    const rotatedBox = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const rotated = await kernel.transform({
      bodyId: rotatedBox.bodyId,
      rotate: { axis: [0, 0, 1], angle: Math.PI / 2 },
    })
    boundsNear(rotated.mass.bounds, { min: [-10, 0, 0], max: [0, 10, 10] }, 1e-9)
    near(rotated.mass.volume, 1000, 1e-9)

    const scaledBox = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const scaled = await kernel.transform({ bodyId: scaledBox.bodyId, scale: 2 })
    near(scaled.mass.volume, 8000, 1e-9)
    boundsNear(scaled.mass.bounds, { min: [0, 0, 0], max: [20, 20, 20] }, 1e-9)

    // 旋转中心：绕 (5,5,0) 转 90°，盒子应回到同一包围盒。
    const centeredBox = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const centered = await kernel.transform({
      bodyId: centeredBox.bodyId,
      rotate: { axis: [0, 0, 1], angle: Math.PI / 2, center: [5, 5, 0] },
    })
    boundsNear(centered.mass.bounds, { min: [0, 0, 0], max: [10, 10, 10] }, 1e-9)
    for (const body of [movedBox, rotatedBox, scaledBox, centeredBox]) {
      await kernel.dispose(body.bodyId)
    }
  })

  test('STEP 导出→导入往返：体积相对误差 < 1e-6', async () => {
    const box = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const cylinder = await kernel.create({ kind: 'cylinder', size: [5, 20] })
    const cut = await kernel.boolean('cut', box.bodyId, cylinder.bodyId)
    const exported = await kernel.export(cut.bodyId, 'step')
    assert.ok(exported.bytes.length > 1000)
    assert.match(exported.filename, /\.step$/)
    assert.match(new TextDecoder().decode(exported.bytes.slice(0, 200)), /ISO-10303-21/)
    const imported = await kernel.import('step', exported.bytes)
    const relative = Math.abs(imported.mass.volume - cut.mass.volume) / cut.mass.volume
    assert.ok(relative < 1e-6, `相对误差 ${relative}`)
    assert.equal(imported.faceCount, cut.faceCount)
    await kernel.dispose(box.bodyId)
    await kernel.dispose(cylinder.bodyId)
    await kernel.dispose(cut.bodyId)
    await kernel.dispose(imported.bodyId)
  })

  test('BREP 导出→导入往返：体积误差 < 1e-9', async () => {
    const box = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const exported = await kernel.export(box.bodyId, 'brep')
    assert.ok(exported.bytes.length > 100)
    const imported = await kernel.import('brep', exported.bytes)
    near(imported.mass.volume, box.mass.volume, 1e-9)
    await kernel.dispose(box.bodyId)
    await kernel.dispose(imported.bodyId)
  })

  test('IGES 导出可用；导入按已知绑定缺陷显式报错', async () => {
    const box = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const exported = await kernel.export(box.bodyId, 'iges')
    assert.ok(exported.bytes.length > 1000)
    // IGES 头部由 EUCLID/STRIM 生成，部分字节不是 UTF-8；只断言有内容即可。
    assert.ok(exported.bytes.length > 1000)
    await assert.rejects(
      () => kernel.import('iges', exported.bytes),
      (error: unknown) =>
        isSolidKernelError(error) &&
        error.code === 'solid-import-failed' &&
        (error.message.includes('IGES') || error.message.includes('MEMFS')),
    )
    await kernel.dispose(box.bodyId)
  })

  test('STL 导出由网格序列化（ASCII、facet 数 = 三角形数）', async () => {
    const box = await kernel.create({ kind: 'box', size: [10, 10, 10] })
    const tessellated = await kernel.tessellate(box.bodyId, { lod: 'coarse' })
    const exported = await kernel.export(box.bodyId, 'stl')
    const text = new TextDecoder().decode(exported.bytes)
    assert.match(text, /^solid /)
    assert.match(text, /endsolid/)
    assert.equal(
      text.split('\n').filter((line) => line.trimStart().startsWith('facet normal')).length,
      tessellated.triangleCount,
    )
    await kernel.dispose(box.bodyId)
  })

  test('错误路径：结构化错误且 worker 仍可用', async () => {
    await assert.rejects(
      () => kernel.query('body-does-not-exist', { kind: 'mass' }),
      (error: unknown) => isSolidKernelError(error) && error.code === 'solid-body-not-found',
    )
    await assert.rejects(
      () => kernel.create({ kind: 'box', size: [1, 0, 1] }),
      (error: unknown) =>
        isSolidKernelError(error) &&
        error.code === 'solid-invalid-parameter' &&
        error.field === 'size[1]',
    )
    await assert.rejects(
      () => kernel.boolean('union', 'a', 'b'),
      (error: unknown) => isSolidKernelError(error) && error.code === 'solid-body-not-found',
    )
    await assert.rejects(
      // 故意传运行时非法格式（类型层不允许），验证 worker 不崩溃且给出稳定错误码。
      () => kernel.import('stl' as unknown as 'step', new Uint8Array([1, 2, 3])),
      (error: unknown) => isSolidKernelError(error) && error.code === 'solid-unsupported-format',
    )
    // 错误之后仍能继续工作（同一个 worker，未崩溃）。
    const sphere = await kernel.create({ kind: 'sphere', size: [5] })
    near(sphere.mass.volume, (4 / 3) * Math.PI * 125, 1e-9)
    await kernel.dispose(sphere.bodyId)
  })

  test('并发请求在客户端串行：bodyId 唯一、无丢失', async () => {
    const created = await Promise.all(
      [1, 2, 3, 4, 5].map(() => kernel.create({ kind: 'box', size: [1, 1, 1] })),
    )
    const ids = new Set(created.map((body) => body.bodyId))
    assert.equal(ids.size, 5)
    const status = await kernel.status()
    assert.ok(status.bodies >= 5)
    for (const body of created) assert.equal(await kernel.dispose(body.bodyId), true)
  })

  test('worker 重启：body 表清空、自动恢复服务', async () => {
    await kernel.create({ kind: 'box', size: [1, 1, 1] })
    await kernel.restart()
    const status = await kernel.status()
    assert.equal(status.bodies, 0)
    const again = await kernel.create({ kind: 'sphere', size: [2] })
    near(again.mass.volume, (4 / 3) * Math.PI * 8, 1e-9)
    await kernel.dispose(again.bodyId)
  })

  test('1k 立方体：耗时 / 内存记录（与基准同口径）', async () => {
    const before = await kernel.status()
    const started = performance.now()
    const ids: string[] = []
    for (let index = 0; index < 1000; index += 1) {
      const body = await kernel.create({ kind: 'box', size: [1, 1, 1] })
      ids.push(body.bodyId)
    }
    const elapsedMs = performance.now() - started
    const after = await kernel.status()
    const deltaHeap = after.memory.heapBytes - before.memory.heapBytes
    console.log(
      `[solid] 1k boxes: ${elapsedMs.toFixed(0)} ms（${(elapsedMs / 1000).toFixed(1)} ms/件）；` +
        `heap +${(deltaHeap / 1024 / 1024).toFixed(1)} MB（${(deltaHeap / 1024 / 1000).toFixed(2)} KB/件）；` +
        `rss ${(after.memory.rssBytes / 1024 / 1024).toFixed(0)} MB`,
    )
    assert.equal(after.bodies - before.bodies, 1000)
    // 初始 wasm 线性内存 64 MB，1k 个裸立方体通常仍装得下（不增长是正常的）；
    // 这里只要求不减少，真正的"大装配"数字见 docs/solid-wasm-benchmark.md。
    assert.ok(deltaHeap >= 0)
    assert.ok(after.memory.heapBytes >= before.memory.heapBytes)
    assert.ok(elapsedMs < 120_000)
    for (const id of ids) assert.equal(await kernel.dispose(id), true)
    const drained = await kernel.status()
    assert.equal(drained.bodies, 0)
  })
})
