/**
 * `NativeOcctKernel` 真机集成测试（K3）。
 *
 * 没有 `BIO_OCCT_NATIVE_BIN` 时整组**明确 skipped**（打印构建方式），不假装
 * 通过；有 binary 时验证 OCCT 真实几何：控制网/未修剪面（K3 既有）与
 * body 构造/布尔/变换/网格/查询/BREP·STL IO/dispose（K3 完整 SolidKernel 核心）。
 *
 * 数值口径全部是 SI（米 / 平方米 / 立方米），来自 GProp 精确积分与
 * BRepMesh 三角化；断言用容差而不是逐位相等。
 */

import assert from 'node:assert/strict'
import { accessSync, constants, existsSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'

import { NativeOcctSidecar } from './client.ts'
import { NativeOcctKernel } from './kernel.ts'

function nativeBin(): string | undefined {
  const raw = process.env['BIO_OCCT_NATIVE_BIN']
  return raw === undefined || raw.trim() === '' ? undefined : raw.trim()
}

function skipReason(): string | undefined {
  const bin = nativeBin()
  if (bin === undefined) {
    return (
      '未设置 BIO_OCCT_NATIVE_BIN：原生 OCCT sidecar 未构建/未安装；' +
      '传输与适配映射由 kernel.test.ts 的替身覆盖，真机几何需按 native/occt-sidecar/README.md 构建'
    )
  }
  if (!existsSync(bin)) return `BIO_OCCT_NATIVE_BIN=${bin} 不存在`
  try {
    accessSync(bin, constants.X_OK)
  } catch {
    return `BIO_OCCT_NATIVE_BIN=${bin} 不可执行`
  }
  return undefined
}

function near(actual: number, expected: number, epsilon = 1e-6): void {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= epsilon,
    `期望 ${expected} ± ${epsilon}，实际 ${actual}`,
  )
}

const skip = skipReason()

describe('NativeOcctKernel 真机', () => {
  if (skip !== undefined) {
    test('NativeOcctKernel 真机（skipped）', { skip }, () => {
      assert.fail('存在 BIO_OCCT_NATIVE_BIN 时不应执行到这条占位测试')
    })
    return
  }

  let client: NativeOcctSidecar
  let kernel: NativeOcctKernel

  before(async () => {
    const bin = nativeBin()
    if (bin === undefined) throw new Error('skip 判定失效：缺少 BIO_OCCT_NATIVE_BIN')
    client = new NativeOcctSidecar({
      binPath: bin,
      timeoutMs: 60_000,
      startupTimeoutMs: 15_000,
    })
    kernel = await NativeOcctKernel.open(client)
  })

  after(async () => {
    if (kernel !== undefined) await kernel.close()
  })

  test('capabilities：K3 核心 body 已绑定；控制网/未修剪面保持可用，扩展能力仍 false', () => {
    const caps = kernel.capabilities
    assert.equal(caps.backend, 'native')
    assert.match(caps.occtVersion, /^occt@\d+\.\d+/)
    assert.equal(caps.surfaceControlNet, true)
    assert.equal(caps.untrim, true)
    // 曲线/曲面构造/B-rep 编辑仍是 K4 范围：能力表不因 body 绑定而谎报。
    assert.equal(caps.curve, false)
    assert.equal(caps.surface, false)
    assert.equal(caps.brep, false)
    assert.equal(caps.trimHistory, false)
    assert.equal(caps.surfaceBlend, false)

    // 握手里的细粒度能力：核心 body 全 true；STEP/IGES 因未编 DataExchange
    // 明确 false；BREP/STL 因不依赖 DataExchange 而 true。
    const native = client.handshakeResult?.capabilities
    assert.ok(native !== undefined)
    assert.equal(native.solidKernel, true)
    assert.equal(native.bodyCreate, true)
    assert.equal(native.bodyBoolean, true)
    assert.equal(native.bodyTransform, true)
    assert.equal(native.bodyTessellate, true)
    assert.equal(native.bodyQuery, true)
    assert.equal(native.bodyDispose, true)
    assert.equal(native.brepImport, true)
    assert.equal(native.brepExport, true)
    assert.equal(native.stlExport, true)
    assert.equal(native.stepImport, false)
    assert.equal(native.stepExport, false)
    assert.equal(native.igesImport, false)
    assert.equal(native.igesExport, false)
  })

  test('status：初始 body 为 0；创建后计数与 bodyIds 同步', async () => {
    const status = await kernel.status()
    assert.match(status.version, /^occt@\d+\.\d+/)
    assert.equal(status.wasmBytes, 0)
    assert.equal(status.bodies, 0)
    assert.deepEqual(status.bodyIds, [])
    assert.ok(status.loadMs >= 0)
    assert.ok(status.uptimeMs >= 0)
    assert.equal(status.sessions, 1)
    assert.ok(status.memory.rssBytes > 0, '真机 sidecar 的 /proc RSS 应可读')

    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const after = await kernel.status()
    assert.equal(after.bodies, 1)
    assert.deepEqual(after.bodyIds, [box.bodyId])
    await kernel.dispose(box.bodyId)
  })

  test('create：箱/球/柱/锥的体积、面积、面数与 position 平移', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 2, 3] })
    assert.equal(box.faceCount, 6)
    near(box.mass.volume, 6)
    near(box.mass.area, 22)
    assert.deepEqual(box.mass.centroid, [0.5, 1, 1.5])
    assert.deepEqual(box.mass.bounds, { min: [0, 0, 0], max: [1, 2, 3] })

    const sphere = await kernel.create({ kind: 'sphere', size: [1] })
    assert.equal(sphere.faceCount, 1)
    near(sphere.mass.volume, (4 / 3) * Math.PI, 1e-9)
    near(sphere.mass.area, 4 * Math.PI, 1e-9)

    const cylinder = await kernel.create({ kind: 'cylinder', size: [1, 2] })
    assert.equal(cylinder.faceCount, 3)
    near(cylinder.mass.volume, 2 * Math.PI, 1e-9)

    const cone = await kernel.create({ kind: 'cone', size: [1, 0, 1] })
    assert.equal(cone.faceCount, 2)
    near(cone.mass.volume, Math.PI / 3, 1e-9)

    const moved = await kernel.create({
      kind: 'box',
      size: [1, 1, 1],
      position: [10, 20, 30],
    })
    assert.deepEqual(moved.mass.bounds, { min: [10, 20, 30], max: [11, 21, 31] })
  })

  test('boolean：union / cut / common 的精确体积，新 body 不消耗输入', async () => {
    const a = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const b = await kernel.create({ kind: 'box', size: [1, 1, 1], position: [0.5, 0, 0] })

    const union = await kernel.boolean('union', a.bodyId, b.bodyId)
    near(union.mass.volume, 1.5)
    assert.ok(union.faceCount > 6, `并集面数应 > 6，实际 ${union.faceCount}`)

    const cut = await kernel.boolean('cut', a.bodyId, b.bodyId)
    near(cut.mass.volume, 0.5)

    const common = await kernel.boolean('common', a.bodyId, b.bodyId)
    near(common.mass.volume, 0.5)

    // 输入 body 保留：再查一次仍是原体积。
    const stillA = await kernel.query(a.bodyId, { kind: 'mass' })
    assert.equal(stillA.kind, 'mass')
    if (stillA.kind === 'mass') near(stillA.mass.volume, 1)
  })

  test('transform：scale 2 + translate；bodyId 不变、体积按 s³ 放大', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 2, 3] })
    const moved = await kernel.transform({
      bodyId: box.bodyId,
      scale: 2,
      translate: [10, 0, 0],
    })
    assert.equal(moved.bodyId, box.bodyId)
    near(moved.mass.volume, 48)
    assert.deepEqual(moved.mass.bounds, { min: [10, 0, 0], max: [12, 4, 6] })

    const scaledQuery = await kernel.query(box.bodyId, { kind: 'bbox' })
    assert.equal(scaledQuery.kind, 'bbox')
    if (scaledQuery.kind === 'bbox') {
      assert.deepEqual(scaledQuery.bounds, { min: [10, 0, 0], max: [12, 4, 6] })
    }
  })

  test('tessellate：6 面 / 12 三角 / 12 条真实 B-Rep 边，网格自洽', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 2, 3] })
    const tess = await kernel.tessellate(box.bodyId, { lod: 'coarse' })
    assert.equal(tess.faceCount, 6)
    assert.equal(tess.triangleCount, 12)
    assert.equal(tess.mesh.edges.length, 12)
    assert.deepEqual(validateMesh(tess.mesh, tess.faceCount), [])
    // 每个三角形都指向 [0, 6) 的面；客户端解析器已经校验过，这里再取一次。
    for (const face of tess.mesh.faceOfTriangle) assert.ok(face >= 0 && face < 6)
  })

  test('query：mass/bbox/valid/ray（含惯性矩阵与朝前命中）', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 2, 3] })
    const mass = await kernel.query(box.bodyId, { kind: 'mass', withInertia: true })
    assert.equal(mass.kind, 'mass')
    if (mass.kind === 'mass') {
      near(mass.mass.volume, 6)
      assert.equal(mass.mass.inertia?.length, 9)
      // 关于质心的 Ixx = m/12*(dy²+dz²) = 6/12*(4+9) = 6.5。
      near(mass.mass.inertia?.[0] ?? Number.NaN, 6.5)
    }

    const bbox = await kernel.query(box.bodyId, { kind: 'bbox' })
    assert.deepEqual(bbox, { kind: 'bbox', bounds: { min: [0, 0, 0], max: [1, 2, 3] } })

    const valid = await kernel.query(box.bodyId, { kind: 'valid' })
    assert.deepEqual(valid, { kind: 'valid', valid: true })

    const ray = await kernel.query(box.bodyId, {
      kind: 'ray',
      ray: { origin: [-1, 1, 1.5], direction: [1, 0, 0] },
    })
    assert.equal(ray.kind, 'ray')
    if (ray.kind === 'ray') {
      assert.ok(ray.hit !== null)
      if (ray.hit !== null) {
        near(ray.hit.distance, 1)
        assert.ok(ray.hit.faceId >= 0 && ray.hit.faceId < 6)
        near(ray.hit.point[0], 0)
      }
    }
  })

  test('IO：BREP 往返 + 二进制 STL；STEP/IGES 明确 unsupported-format', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 2, 3] })
    const exported = await kernel.export(box.bodyId, 'brep')
    assert.ok(exported.bytes.length > 0)
    assert.match(exported.filename, /\.brep$/)
    const imported = await kernel.import('brep', exported.bytes)
    assert.equal(imported.faceCount, 6)
    near(imported.mass.volume, 6)
    assert.deepEqual(imported.mass.bounds, { min: [0, 0, 0], max: [1, 2, 3] })

    const tess = await kernel.tessellate(box.bodyId)
    const stl = await kernel.export(box.bodyId, 'stl')
    // ASCII STL 是 N 个三角形；二进制 STL = 80 B 头 + uint32 数 + 50 B/三角。
    assert.equal(stl.bytes.length, 84 + 50 * tess.triangleCount)
    assert.match(stl.filename, /\.stl$/)
    const view = new DataView(stl.bytes.buffer, stl.bytes.byteOffset, stl.bytes.byteLength)
    assert.equal(view.getUint32(80, true), tess.triangleCount)

    for (const format of ['step', 'iges'] as const) {
      await assert.rejects(
        kernel.export(box.bodyId, format),
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-unsupported-format',
      )
      await assert.rejects(
        kernel.import(format, Uint8Array.from([1, 2, 3])),
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-unsupported-format',
      )
    }
  })

  test('dispose 幂等；已释放 body 的查询/网格化明确 body-not-found', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    assert.equal(await kernel.dispose(box.bodyId), true)
    assert.equal(await kernel.dispose(box.bodyId), false)
    for (const call of [
      () => kernel.query(box.bodyId, { kind: 'bbox' }),
      () => kernel.tessellate(box.bodyId),
      () => kernel.transform({ bodyId: box.bodyId, scale: 2 }),
    ]) {
      await assert.rejects(
        call(),
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-body-not-found',
      )
    }
  })

  test('畸形参数在发请求前拒绝：size<=0 / a===b / 未知 body', async () => {
    await assert.rejects(
      kernel.create({ kind: 'box', size: [1, 0, 1] }),
      (error: unknown) =>
        isSolidKernelError(error) && error.code === 'solid-invalid-parameter',
    )
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    await assert.rejects(
      kernel.boolean('union', box.bodyId, box.bodyId),
      (error: unknown) =>
        isSolidKernelError(error) && error.code === 'solid-invalid-parameter',
    )
    await assert.rejects(
      kernel.query('body-does-not-exist', { kind: 'bbox' }),
      (error: unknown) =>
        isSolidKernelError(error) && error.code === 'solid-body-not-found',
    )
  })

  test('K3 既有控制网/未修剪面仍可用（回归）', async () => {
    const poles = Array.from({ length: 4 }, (_, u) =>
      Array.from({ length: 4 }, (_, v) => [u, v, Math.sin(u) * Math.cos(v)] as const),
    )
    const created = await kernel.createGeoBsplineSurface({ poles })
    assert.equal(created.degreeU, 3)
    assert.equal(created.degreeV, 3)
    assert.equal(created.rational, false)
    assert.equal(created.weights, null)

    const changed = await kernel.setGeoSurfacePole(created.surfaceId, {
      u: 1,
      v: 2,
      point: [1, 2, 3.5],
    })
    assert.deepEqual(changed.poles[1]?.[2], [1, 2, 3.5])

    const untrimmed = await kernel.untrimGeoSurface(created.surfaceId)
    assert.equal(untrimmed.faceCount, 1)
    assert.ok(untrimmed.area > 0, `area=${untrimmed.area}`)
    assert.deepEqual(validateMesh(untrimmed.mesh, untrimmed.faceCount), [])
  })
})
