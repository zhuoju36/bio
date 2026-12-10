/**
 * P307 真机集成：**面级 Untrim**（wasm 造"修剪过的 B 样条面" → native sidecar 反修剪）。
 *
 * 为什么要两条内核一起用：面级反修剪的输入是一份**被修剪过的 B 样条面**的
 * BRep 字节。仓库里没有也不该提交 OCCT 二进制夹具，所以这里用文档内核
 * （wasm）真实造一份：
 *   四边补面（`GeomFill_ConstrainedFilling`，非共面 → B 样条面）
 *   → 按平面修剪（`BRepAlgoAPI` 半边）
 *   → `captureGeoBrep` 取 BRep 字节/拓扑；
 * 再交给**原生 sidecar** 的 `POST /api/native/brep/untrim-face` 做面级反修剪。
 * 两段都是真机 OCCT，没有替身。
 *
 * 钉住：
 *  - 单张修剪面 → 自然参数域面：`newFaceArea > previousFaceArea`，总面积等于
 *    自然域面积，`naturalBounds` 有限且递增；
 *  - 结果壳的 `closed`/`freeEdgeCount` 如实（自然域超出修剪边界 → 开放）；
 *  - 同一张面二次反修剪 → 422 原文（已经是自然参数域，不伪造成功）；
 *  - 解析面（平面）→ 422 原文（自然参数域无界，只支持 B 样条面）；
 *  - 面号越界 → 400；无 binary → 503 且不 spawn。
 *
 * ```bash
 * BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p307/bin/bio-occt-sidecar \
 *   node --test examples/bio-demo-web/src/native-face-untrim.integration.test.ts
 * ```
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'

import type { GeoSurfaceSpec, Vec3 } from '@building-in-one/bio-solid'

import { createNativeSurfaceService } from './native-surface-api.ts'
import { SolidKernelClient } from './solid-kernel.ts'

const BIN_ENV = 'BIO_OCCT_NATIVE_BIN'
const binPath = process.env[BIN_ENV]
const hasBinary = typeof binPath === 'string' && binPath.trim() !== '' && existsSync(binPath)
const SKIP_REASON =
  `未设置 ${BIN_ENV} 或路径不存在（${binPath ?? '未设置'}）；P307 真机面级反修剪用例 skipped。` +
  '设置 sidecar 路径后重跑：BIO_OCCT_NATIVE_BIN=… node --test ' +
  'examples/bio-demo-web/src/native-face-untrim.integration.test.ts'

/** 非共面四边（鞍形）：补面得到 B 样条面（不是平面）。 */
const SADDLE_EDGES: readonly (readonly Vec3[])[] = [
  [
    [0, 0, 0],
    [2, 0, 0.2],
  ],
  [
    [2, 0, 0.2],
    [2, 2, 0.6],
  ],
  [
    [2, 2, 0.6],
    [0, 2, 0.2],
  ],
  [
    [0, 2, 0.2],
    [0, 0, 0],
  ],
]

const RECT_A: readonly Vec3[] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 2, 0],
  [0, 2, 0],
]

function makeService(env: Record<string, string | undefined> = { [BIN_ENV]: binPath }) {
  return createNativeSurfaceService({ env })
}

function errorOf(body: Record<string, unknown>): { code?: unknown; message?: unknown } {
  return body['error'] as { code?: unknown; message?: unknown }
}

describe('P307 面级 Untrim（真机：wasm 造面 + native sidecar 反修剪）', () => {
  let kernel: SolidKernelClient
  const aliveSurfaces = new Set<string>()
  const aliveBreps = new Set<string>()

  before(async () => {
    if (!hasBinary) return
    kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })
  })

  after(async () => {
    if (!hasBinary) return
    for (const brepId of aliveBreps) await kernel.disposeGeoBrep(brepId).catch(() => undefined)
    for (const surfaceId of aliveSurfaces) await kernel.disposeGeoSurface(surfaceId).catch(() => undefined)
    await kernel.close()
  })

  /** 造一张被平面修剪过的 B 样条面，返回文档侧快照（codec + dataBase64）。 */
  async function trimmedBsplineFixture(): Promise<{
    brep: { codec: string; dataBase64: string }
    area: number
    faceCount: number
  }> {
    const spec: GeoSurfaceSpec = {
      kind: 'patch',
      boundaries: SADDLE_EDGES.map((boundary) => [...boundary]),
    }
    const surface = await kernel.createGeoSurface(spec)
    aliveSurfaces.add(surface.surfaceId)
    // 用 x = 1 的平面切掉一半（keep negative = x <= 1）。
    const trimmed = await kernel.trimGeoSurface(surface.surfaceId, {
      origin: [1, 0, 0],
      normal: [1, 0, 0],
      keepSide: 'negative',
    })
    aliveBreps.add(trimmed.brepId)
    const captured = await kernel.captureGeoBrep(trimmed.brepId)
    assert.ok(captured.data.byteLength > 0, '捕获的 BRep 字节不能为空')
    assert.equal(captured.codec, 'occt-brep@1')
    assert.equal(captured.topology.solid, false, '修剪面是壳，不是实体')
    return {
      brep: {
        codec: captured.codec,
        dataBase64: Buffer.from(captured.data).toString('base64'),
      },
      area: captured.area,
      faceCount: captured.faceCount,
    }
  }

  test(
    '单张修剪 B 样条面 → 自然参数域：目标面面积变大、自然域有限、壳开闭如实',
    { skip: hasBinary ? false : SKIP_REASON },
    async () => {
      const fixture = await trimmedBsplineFixture()
      const service = makeService()
      try {
        const response = await service.untrimFace({
          ...fixture.brep,
          faceId: 0,
        })
        assert.equal(response.status, 200, JSON.stringify(response.body))
        const snapshot = response.body['snapshot'] as Record<string, unknown>
        assert.equal(snapshot['faceCount'], fixture.faceCount)
        assert.equal(snapshot['faceId'], 0)
        assert.equal(snapshot['valid'], true)
        assert.equal(snapshot['surfaceType'], 'bspline')
        const previous = Number(snapshot['previousFaceArea'])
        const next = Number(snapshot['newFaceArea'])
        assert.ok(Math.abs(previous - fixture.area) < 1e-6, `previous=${previous}`)
        assert.ok(next > previous, `自然域面面积应更大：${previous} → ${next}`)
        // 单面对象：总面积就是自然域面面积。
        assert.ok(Math.abs(Number(snapshot['area']) - next) < 1e-6)
        const bounds = snapshot['naturalBounds'] as { u: number[]; v: number[] }
        const u0 = bounds.u[0] ?? Number.NaN
        const u1 = bounds.u[1] ?? Number.NaN
        const v0 = bounds.v[0] ?? Number.NaN
        const v1 = bounds.v[1] ?? Number.NaN
        assert.ok(Number.isFinite(u0) && Number.isFinite(u1))
        assert.ok(Number.isFinite(v0) && Number.isFinite(v1))
        assert.ok(u1 > u0, `u 界必须递增：${JSON.stringify(bounds.u)}`)
        assert.ok(v1 > v0, `v 界必须递增：${JSON.stringify(bounds.v)}`)
        // 自然域通常超出原修剪边界 → 壳开放；closed 必须与自由边数自洽。
        const freeEdges = Number(snapshot['freeEdgeCount'])
        assert.equal(snapshot['closed'], freeEdges === 0)
        const brep = snapshot['brep'] as { codec?: string; dataBase64?: string }
        assert.equal(brep.codec, 'occt-brep@1')
        assert.ok(typeof brep.dataBase64 === 'string' && brep.dataBase64 !== '')
        assert.ok(Array.isArray((snapshot['topology'] as { faces: unknown[] }).faces))
      } finally {
        await service.close()
      }
    },
  )

  test(
    '同一张面二次反修剪 → 422 原文（已经是自然参数域，不伪造成功）',
    { skip: hasBinary ? false : SKIP_REASON },
    async () => {
      const fixture = await trimmedBsplineFixture()
      const service = makeService()
      try {
        const first = await service.untrimFace({ ...fixture.brep, faceId: 0 })
        assert.equal(first.status, 200, JSON.stringify(first.body))
        const snapshot = first.body['snapshot'] as Record<string, unknown>
        const second = await service.untrimFace({
          ...(snapshot['brep'] as { codec: string; dataBase64: string }),
          faceId: 0,
        })
        assert.equal(second.status, 422)
        assert.equal(errorOf(second.body).code, 'solid-operation-failed')
        assert.match(String(errorOf(second.body).message), /已经是.*自然参数域/)
        assert.match(String(errorOf(second.body).message), /未写回任何结果/)
      } finally {
        await service.close()
      }
    },
  )

  test(
    '解析面（平面）→ 422 原文（自然域无界，只支持 B 样条面）',
    { skip: hasBinary ? false : SKIP_REASON },
    async () => {
      const planar = await kernel.createGeoSurface({ kind: 'planar', points: RECT_A })
      aliveSurfaces.add(planar.surfaceId)
      const captured = await kernel.captureGeoSurface(planar.surfaceId)
      const service = makeService()
      try {
        const response = await service.untrimFace({
          codec: captured.codec,
          dataBase64: Buffer.from(captured.data).toString('base64'),
          faceId: 0,
        })
        assert.equal(response.status, 422)
        assert.equal(errorOf(response.body).code, 'solid-operation-failed')
        assert.match(String(errorOf(response.body).message), /平面/)
        assert.match(String(errorOf(response.body).message), /只支持 B 样条曲面/)
      } finally {
        await service.close()
      }
    },
  )

  test(
    '面号越界 → 400；无 binary → 503 且不打开内核',
    { skip: hasBinary ? false : SKIP_REASON },
    async () => {
      const fixture = await trimmedBsplineFixture()
      const service = makeService()
      try {
        const response = await service.untrimFace({
          ...fixture.brep,
          faceId: 99,
        })
        assert.equal(response.status, 400)
        assert.equal(errorOf(response.body).code, 'solid-invalid-parameter')
        assert.match(String(errorOf(response.body).message), /越界/)
      } finally {
        await service.close()
      }

      const noBinary = makeService({ [BIN_ENV]: undefined })
      const missing = await noBinary.untrimFace({
        ...fixture.brep,
        faceId: 0,
      })
      assert.equal(missing.status, 503)
      assert.equal(errorOf(missing.body).code, 'geometry-native-unavailable')
      assert.match(String(errorOf(missing.body).message), new RegExp(BIN_ENV))
      await noBinary.close()
    },
  )
})
