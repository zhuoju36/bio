/**
 * 原生 OCCT sidecar 真机集成测试（K2）。
 *
 * ## 为什么默认 skip
 *
 * 仓库不提交 OCCT 二进制（LGPL + 体积）；没有 `BIO_OCCT_NATIVE_BIN` 的机器
 * 上这组测试**必须显式 skipped**，不能假装通过。构建方式见
 * `native/occt-sidecar/README.md`（`scripts/build-occt-minimal.sh` +
 * `scripts/build-sidecar.sh`）。
 *
 * ## 覆盖范围
 *
 * handshake / status / box / sphere / fillet / B 样条控制网读写 / 未修剪面重建 /
 * 崩溃重启。完整 `SolidKernel`（曲线/曲面/布尔/IO）是 K3，不在这里假装覆盖。
 */

import assert from 'node:assert/strict'
import { accessSync, constants, existsSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'

import { validateMesh } from '@building-in-one/bio-solid'
import type { Vec3 } from '@building-in-one/bio-solid'
import type { NativeMatchSurfaceNet } from './index.ts'

import { NativeOcctSidecar, isNativeOcctSidecarError } from './index.ts'
import type { NativeBrepBlendSurfaceSpec } from './index.ts'

function nativeBin(): string | undefined {
  const raw = process.env['BIO_OCCT_NATIVE_BIN']
  return raw === undefined || raw.trim() === '' ? undefined : raw.trim()
}

function skipReason(): string | undefined {
  const bin = nativeBin()
  if (bin === undefined) {
    return (
      '未设置 BIO_OCCT_NATIVE_BIN：原生 OCCT sidecar 未构建/未安装；' +
      '传输层由 client.test.ts 的 fake sidecar 覆盖，真机几何需按 native/occt-sidecar/README.md 构建'
    )
  }
  if (!existsSync(bin)) {
    return `BIO_OCCT_NATIVE_BIN=${bin} 不存在`
  }
  try {
    accessSync(bin, constants.X_OK)
  } catch {
    return `BIO_OCCT_NATIVE_BIN=${bin} 不可执行`
  }
  return undefined
}

const skip = skipReason()

describe('原生 OCCT sidecar 真机', () => {
  if (skip !== undefined) {
    // 用一条显式 skipped 的测试而不是空 suite：node:test 的摘要必须把
    // "跳过几条/为什么"写出来，避免"0 tests = 通过"的假绿。
    test('原生 OCCT sidecar 真机（skipped）', { skip }, () => {
      assert.fail('存在 BIO_OCCT_NATIVE_BIN 时不应执行到这条占位测试')
    })
    return
  }

  let client: NativeOcctSidecar
  let sessionId: string

  before(async () => {
    const bin = nativeBin()
    if (bin === undefined) throw new Error('skip 判定失效：缺少 BIO_OCCT_NATIVE_BIN')
    client = new NativeOcctSidecar({ binPath: bin, timeoutMs: 30_000, startupTimeoutMs: 15_000 })
    await client.start()
    sessionId = await client.createSession()
  })

  after(async () => {
    if (client !== undefined) await client.close()
  })

  test('handshake：protocolVersion/occtVersion/能力/上限可用', async () => {
    const handshake = client.handshakeResult
    assert.ok(handshake !== null)
    assert.equal(handshake.protocolVersion, 1)
    assert.match(handshake.occtVersion, /^\d+\.\d+/)
    assert.ok((client.pid ?? 0) > 0)
    assert.equal(handshake.capabilities.status, true)
    assert.equal(handshake.capabilities.tessellateBox, true)
    assert.equal(handshake.capabilities.readSurfaceControlNet, true)
    assert.equal(handshake.capabilities.rebuildFace, true)
    // K3 的核心 body 已绑定；STEP/IGES 因未编 DataExchange 仍明确 false。
    assert.equal(handshake.capabilities.solidKernel, true)
    assert.equal(handshake.capabilities.bodyCreate, true)
    assert.equal(handshake.capabilities.brepImport, true)
    assert.equal(handshake.capabilities.brepExport, true)
    assert.equal(handshake.capabilities.stlExport, true)
    // P269：任意 B-Rep 选定边倒圆角已绑定。
    assert.equal(handshake.capabilities.filletBrepEdges, true)
    // P274/P306：曲线网建面与曲面匹配已绑定。
    assert.equal(handshake.capabilities.networkSurface, true)
    assert.equal(handshake.capabilities.matchSurface, true)
    assert.equal(handshake.capabilities.stepImport, false)
    assert.equal(handshake.capabilities.igesExport, false)
    assert.ok(handshake.limits.maxTriangles > 0)
  })

  test('status：session 计数可读', async () => {
    const status = await client.status()
    assert.equal(status.sessions, 1)
    assert.match(status.occtVersion, /^\d+\.\d+/)
  })

  test('tessellateBox：faceCount/面积/体积/包围盒/网格自洽', async () => {
    const result = await client.tessellateBox(sessionId, { size: [2, 3, 4] })
    assert.equal(result.faceCount, 6)
    assert.ok(result.triangleCount >= 12)
    assert.equal(result.triangleCount, result.mesh.indices.length / 3)
    assert.ok(Math.abs(result.area - 52) < 1e-6, `area=${result.area}`)
    assert.ok(Math.abs((result.volume ?? 0) - 24) < 1e-6, `volume=${String(result.volume)}`)
    for (const axis of [0, 1, 2] as const) {
      assert.ok(Math.abs(result.bounds.min[axis] - 0) < 1e-9)
    }
    assert.ok(Math.abs(result.bounds.max[0] - 2) < 1e-9)
    assert.ok(Math.abs(result.bounds.max[1] - 3) < 1e-9)
    assert.ok(Math.abs(result.bounds.max[2] - 4) < 1e-9)
    assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
  })

  test('tessellateSphere：面积/体积逼近解析值，网格合法', async () => {
    const result = await client.tessellateSphere(sessionId, { radius: 1, deflection: 0.01 })
    assert.ok(result.triangleCount > 100)
    assert.ok(Math.abs(result.area - 4 * Math.PI) < 0.01, `area=${result.area}`)
    assert.ok(
      Math.abs((result.volume ?? 0) - (4 / 3) * Math.PI) < 0.01,
      `volume=${String(result.volume)}`,
    )
    assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
  })

  test('filletBox：倒圆角后体积小于原箱、面数增加、网格合法', async () => {
    const result = await client.filletBox(sessionId, { size: [2, 2, 2], radius: 0.2 })
    assert.ok(result.faceCount > 6, `faceCount=${result.faceCount}`)
    assert.ok(result.triangleCount > 0)
    assert.ok((result.volume ?? 0) > 0 && (result.volume ?? 0) < 8)
    assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
  })

  test('控制网：create → read → setPole → rebuildFace（未修剪面）', async () => {
    const poles = Array.from({ length: 4 }, (_, u) =>
      Array.from({ length: 4 }, (_, v) => [u, v, Math.sin(u) * Math.cos(v)] as const),
    )
    const created = await client.createBsplineSurface(sessionId, { poles })
    assert.equal(created.controlNet.degreeU, 3)
    assert.equal(created.controlNet.degreeV, 3)
    assert.equal(created.controlNet.poles.length, 4)
    assert.equal(created.controlNet.poles[2]?.[1]?.[0], 2)

    const read = await client.readSurfaceControlNet(sessionId, created.surfaceId)
    assert.deepEqual(read.poles, created.controlNet.poles)
    assert.equal(read.rational, false)
    assert.equal(read.weights, null)

    const changed = await client.setSurfacePole(
      sessionId,
      created.surfaceId,
      1,
      2,
      [1, 2, 3.5],
    )
    assert.deepEqual(changed.poles[1]?.[2], [1, 2, 3.5])

    const face = await client.rebuildFace(sessionId, created.surfaceId)
    assert.equal(face.faceCount, 1)
    assert.ok(face.area > 0, `area=${face.area}`)
    assert.ok(face.triangleCount > 0)
    assert.deepEqual(validateMesh(face.mesh, 1), [])
  })

  test('meshToBrep：闭合立方体 → 6 面/12 边/8 顶点实体，BRep 字节可读', async () => {
    const cube = {
      positions: [
        0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
        0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
      ],
      indices: [
        0, 1, 2, 0, 2, 3,
        4, 6, 5, 4, 7, 6,
        0, 4, 5, 0, 5, 1,
        1, 5, 6, 1, 6, 2,
        2, 6, 7, 2, 7, 3,
        3, 7, 4, 3, 4, 0,
      ],
    }
    const merged = await client.meshToBrep(sessionId, cube)
    assert.equal(merged.faceCount, 6, '共面合并后 6 面')
    assert.equal(merged.edgeCount, 12)
    assert.equal(merged.vertexCount, 8)
    assert.equal(merged.solid, true)
    assert.equal(merged.closed, true)
    assert.equal(merged.valid, true)
    assert.equal(merged.freeEdgeCount, 0)
    assert.equal(merged.nonManifoldEdgeCount, 0)
    assert.ok(Math.abs(merged.area - 6) < 1e-9, `area=${merged.area}`)
    assert.ok(Math.abs((merged.volume ?? 0) - 1) < 1e-9, `volume=${String(merged.volume)}`)
    assert.equal(merged.topology.faceAreas.length, 6)
    assert.equal(merged.topology.edges.length, merged.edgeCount)
    assert.ok(
      merged.topology.edges.every((edge) => edge.faceIndices.length === 2),
      '闭合壳每条边恰好两张相邻面',
    )
    assert.ok(merged.byteLength > 0)
    const text = Buffer.from(merged.bytes).toString('utf8')
    assert.match(text, /CASCADE Topology/)
    assert.deepEqual(validateMesh(merged.mesh, merged.faceCount), [])

    const split = await client.meshToBrep(sessionId, { ...cube, mergeCoplanar: false })
    assert.equal(split.faceCount, 12, '不合并时逐三角 12 面')
    assert.equal(split.edgeCount, 18, '12 条立方体边 + 6 条对角线')
    assert.equal(split.solid, true)
    assert.equal(split.valid, true)
    assert.ok(Math.abs(split.area - 6) < 1e-9)
    assert.ok(
      split.byteLength > merged.byteLength,
      `未合并 BRep（${split.byteLength} B）应大于合并后（${merged.byteLength} B）`,
    )

    // 本夹具的立方体绕向朝内（merged.windingNormalized 已为 true）。把每个三角形
    // 的后两个顶点交换后绕向朝外：几何不变，且不再需要规范化。
    assert.equal(merged.windingNormalized, true)
    const outward = await client.meshToBrep(sessionId, {
      positions: cube.positions,
      indices: cube.indices.flatMap((value, index, all) => {
        const corner = index % 3
        const base = index - corner
        return corner === 0 ? [value, all[base + 2] ?? value, all[base + 1] ?? value] : []
      }),
    })
    assert.equal(outward.solid, true)
    assert.equal(outward.windingNormalized, false)
    assert.ok(Math.abs((outward.volume ?? 0) - 1) < 1e-9, `volume=${String(outward.volume)}`)
    assert.equal(outward.valid, true)
  })

  test('meshToBrep：开口平面 → shell（非实体、有自由边），面积精确', async () => {
    const plane = {
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      indices: [0, 1, 2, 0, 2, 3],
    }
    const result = await client.meshToBrep(sessionId, plane)
    assert.equal(result.faceCount, 1, '两个共面三角合并成 1 面')
    assert.equal(result.solid, false)
    assert.equal(result.closed, false)
    assert.ok(result.freeEdgeCount >= 4, `自由边=${result.freeEdgeCount}`)
    assert.equal(result.volume, undefined, '开口 shell 不给体积')
    assert.equal(result.valid, true)
    assert.ok(Math.abs(result.area - 1) < 1e-9)
  })

  test('meshToBrep：四面体体积 1/6；退化三角形明确拒绝', async () => {
    const tetra = {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
      indices: [0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3],
    }
    const result = await client.meshToBrep(sessionId, tetra)
    assert.equal(result.faceCount, 4)
    assert.equal(result.solid, true)
    assert.ok(Math.abs((result.volume ?? 0) - 1 / 6) < 1e-9)
    assert.ok(Math.abs(result.area - (1.5 + Math.sqrt(3) / 2)) < 1e-9)

    await assert.rejects(
      () =>
        client.meshToBrep(sessionId, {
          positions: [0, 0, 0, 1, 0, 0, 2, 0, 0],
          indices: [0, 1, 2],
        }),
      (error: unknown) =>
        isNativeOcctSidecarError(error) && error.code === 'sidecar-invalid-parameter',
    )
  })

  test('filletBrepEdges：箱体 12 棱统一 R0.1 → 26 面/体积 0.9756；选边与失败明确', async () => {
    const body = await client.createBody(sessionId, { kind: 'box', size: [1, 1, 1] })
    const exported = await client.exportBody(sessionId, body.bodyId, 'brep')
    const bytes = exported.bytes

    const all = await client.filletBrepEdges(sessionId, { bytes, radius: 0.1, selectAll: true })
    assert.equal(all.faceCount, 26)
    assert.equal(all.selectedEdgeCount, 12)
    assert.equal(all.solid, true)
    assert.equal(all.valid, true)
    assert.ok(Math.abs((all.volume ?? 0) - 0.9755870138909416) < 1e-9, `volume=${String(all.volume)}`)
    assert.equal(all.topology.faceAreas.length, 26)
    assert.equal(all.topology.faceTriangleCounts.length, 26)
    assert.equal(all.topology.edges.length, all.edgeCount)
    assert.equal(all.mesh.faceOfTriangle.length, all.mesh.indices.length / 3)
    assert.match(Buffer.from(all.bytes).toString('utf8'), /CASCADE Topology/)
    assert.deepEqual(validateMesh(all.mesh, all.faceCount), [])

    const partial = await client.filletBrepEdges(sessionId, {
      bytes,
      radius: 0.05,
      edgeIndices: [0, 1, 2, 3],
    })
    assert.equal(partial.selectedEdgeCount, 4)
    assert.ok(partial.faceCount > 6, `faceCount=${partial.faceCount}`)
    assert.equal(partial.valid, true)

    // 半径过大：OCCT 明确失败（不返回半成品）。
    await assert.rejects(
      client.filletBrepEdges(sessionId, { bytes, radius: 0.6, selectAll: true }),
      (error: unknown) => {
        assert.equal(isNativeOcctSidecarError(error) ? error.code : undefined, 'sidecar-operation-failed')
        return true
      },
    )
    // 越界/重复/选择器冲突/零半径都在进 OCCT 前拒绝。
    for (const spec of [
      { bytes, radius: 0.1, edgeIndices: [999] },
      { bytes, radius: 0.1, edgeIndices: [0, 0] },
      { bytes, radius: 0.1 },
      { bytes, radius: 0.1, edgeIndices: [0], selectAll: true },
      { bytes, radius: 0, selectAll: true },
    ]) {
      await assert.rejects(
        client.filletBrepEdges(sessionId, spec),
        (error: unknown) => isNativeOcctSidecarError(error),
        JSON.stringify(spec).slice(0, 120),
      )
    }
  })

  test('filletBrepEdges：开口壳的自由边明确拒绝（说明相邻面数量）', async () => {
    const plane = await client.meshToBrep(sessionId, {
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      indices: [0, 1, 2, 0, 2, 3],
    })
    await assert.rejects(
      client.filletBrepEdges(sessionId, { bytes: plane.bytes, radius: 0.05, selectAll: true }),
      (error: unknown) => {
        const message = String((error as Error).message)
        assert.match(message, /相邻面/)
        assert.match(message, /开放边界|接缝|非流形/)
        return true
      },
    )
  })

  /* ───────────── P305：BlendEdge（边混接）与 Surface Blend（面混接） ───────────── */

  test('blendBrepEdges：常量/两端不同/沿边变半径 + G1/G2 都真正跑 MakeFillet', async () => {
    const body = await client.createBody(sessionId, { kind: 'box', size: [1, 1, 1] })
    const exported = await client.exportBody(sessionId, body.bodyId, 'brep')
    const bytes = exported.bytes

    const constant = await client.blendBrepEdges(sessionId, {
      bytes,
      radius: 0.1,
      edgeIndices: [0],
      continuity: 'G1',
    })
    assert.equal(constant.faceCount, 7)
    assert.equal(constant.continuity, 'G1')
    assert.equal(constant.radiusMode, 'constant')
    assert.equal(constant.radius, 0.1)
    assert.equal(constant.solid, true)
    assert.equal(constant.valid, true)

    const twoRadii = await client.blendBrepEdges(sessionId, {
      bytes,
      radiusLaw: { type: 'two-radii', startRadius: 0.02, endRadius: 0.05 },
      edgeIndices: [0],
      continuity: 'G1',
    })
    assert.equal(twoRadii.faceCount, 7)
    assert.equal(twoRadii.radiusMode, 'two-radii')
    assert.equal(twoRadii.startRadius, 0.02)
    assert.equal(twoRadii.endRadius, 0.05)

    const variable = await client.blendBrepEdges(sessionId, {
      bytes,
      radiusLaw: {
        type: 'variable',
        points: [
          { t: 0, radius: 0.02 },
          { t: 0.5, radius: 0.05 },
          { t: 1, radius: 0.02 },
        ],
      },
      edgeIndices: [0],
      continuity: 'G2',
    })
    assert.equal(variable.faceCount, 7)
    assert.equal(variable.continuity, 'G2')
    assert.equal(variable.radiusMode, 'variable')
    assert.equal(variable.radiusLaw?.points.length, 3)
    assert.equal(variable.valid, true)
    assert.match(Buffer.from(variable.bytes).toString('utf8'), /CASCADE Topology/)
  })

  test('blendBrepSurfaces：两条开放边界边 G1 → 缝合实体；G0 只出面；G2 明确拒绝', async () => {
    const v = await client.meshToBrep(sessionId, {
      positions: [
        0, 0, 1, 1, 0, 1,
        0, -1, 0.2, 1, -1, 0.2,
        0, 1, 0.2, 1, 1, 0.2,
      ],
      indices: [0, 1, 3, 0, 3, 2, 0, 4, 5, 0, 5, 1],
    })
    assert.equal(v.faceCount, 2)
    const freeEdges = v.topology.edges
      .map((edge, index) => ({ edge, index }))
      .filter((entry) => entry.edge.faceIndices.length === 1)
      .map((entry) => entry.index)
    assert.equal(freeEdges.length, 6, `freeEdges=${freeEdges.join(',')}`)
    const pair = [freeEdges[1], freeEdges[4]] as [number, number]

    const shell = await client.blendBrepSurfaces(sessionId, {
      bytes: v.bytes,
      edgeIndices: pair,
      continuity: 'G1',
      output: 'shell',
    })
    assert.equal(shell.continuity, 'G1')
    assert.equal(shell.output, 'shell')
    assert.equal(shell.sewn, true)
    assert.equal(shell.blendFaceCount, 1)
    assert.equal(shell.solid, true)
    assert.equal(shell.valid, true)
    assert.ok(shell.g1Error < 0.05, `g1Error=${shell.g1Error}`)
    assert.equal(shell.faceCount, 3)

    const face = await client.blendBrepSurfaces(sessionId, {
      bytes: v.bytes,
      edgeIndices: pair,
      continuity: 'G0',
      output: 'face',
    })
    assert.equal(face.output, 'face')
    assert.equal(face.sewn, false)
    assert.equal(face.solid, false)
    assert.equal(face.faceCount, 1)
    assert.equal(face.blendFaceCount, 1)
    assert.equal(face.g1Error, 0)

    // 客户端类型只允许 G0/G1；这里故意绕过类型校验，验证 sidecar 对 G2 的
    // 明确拒绝（HTTP/UI 层同样在参数校验阶段拒绝）。
    const g2Spec = {
      bytes: v.bytes,
      edgeIndices: pair,
      continuity: 'G2',
      output: 'shell',
    } as unknown as NativeBrepBlendSurfaceSpec
    await assert.rejects(
      client.blendBrepSurfaces(sessionId, g2Spec),
      (error: unknown) => {
        assert.equal(isNativeOcctSidecarError(error) ? error.code : undefined, 'sidecar-invalid-parameter')
        return true
      },
    )
  })

  /* ───────────────────── P274：曲线网建面（NetworkSrf） ───────────────────── */

  test('曲线网 2×2（2 U + 2 V）：面积 1 / 1 面 / valid / B 样条', async () => {
    const result = await client.networkSurface(sessionId, {
      curves: [
        [[0, 0, 0], [1, 0, 0]],
        [[0, 1, 0], [1, 1, 0]],
        [[0, 0, 0], [0, 1, 0]],
        [[1, 0, 0], [1, 1, 0]],
      ],
      uCount: 2,
    })
    assert.equal(result.mode, 'network-2x2')
    assert.equal(result.curveCount, 4)
    assert.equal(result.uCurveCount, 2)
    assert.equal(result.vCurveCount, 2)
    assert.equal(result.closed, true)
    assert.equal(result.surfaceType, 'bspline')
    assert.equal(result.faceCount, 1)
    assert.equal(result.valid, true)
    assert.equal(result.solid, false)
    assert.ok(Math.abs(result.area - 1) < 1e-9, `面积 ${String(result.area)}`)
    assert.equal(result.edgeCount, 4)
    assert.ok(result.degreeU >= 1 && result.degreeV >= 1)
    assert.ok(result.mesh.indices.length / 3 > 0)
    assert.ok(result.bytes.length > 0)
    assert.equal(result.topology.faceAreas.length, 1)
    assert.ok(Math.abs((result.topology.faceAreas[0] ?? 0) - 1) < 1e-9)
  })

  test('曲线网 4 边（无分组）：面积 1 / boundary-4；3 边：面积 0.5 / boundary-3', async () => {
    const four = await client.networkSurface(sessionId, {
      curves: [
        [[0, 0, 0], [1, 0, 0]],
        [[1, 0, 0], [1, 1, 0]],
        [[1, 1, 0], [0, 1, 0]],
        [[0, 1, 0], [0, 0, 0]],
      ],
    })
    assert.equal(four.mode, 'boundary-4')
    assert.equal(four.closed, true)
    assert.ok(Math.abs(four.area - 1) < 1e-9, `面积 ${String(four.area)}`)

    const three = await client.networkSurface(sessionId, {
      curves: [
        [[0, 0, 0], [1, 0, 0]],
        [[1, 0, 0], [0, 1, 0]],
        [[0, 1, 0], [0, 0, 0]],
      ],
    })
    assert.equal(three.mode, 'boundary-3')
    assert.equal(three.curveCount, 3)
    assert.equal(three.valid, true)
    assert.ok(Math.abs(three.area - 0.5) < 1e-9, `面积 ${String(three.area)}`)
  })

  test('曲线网 2 条截面：loft-2 / 面积 2 / 非闭环', async () => {
    const result = await client.networkSurface(sessionId, {
      curves: [
        [[0, 0, 0], [2, 0, 0]],
        [[0, 1, 0], [2, 1, 0]],
      ],
    })
    assert.equal(result.mode, 'loft-2')
    assert.equal(result.closed, false)
    assert.equal(result.uCurveCount, 2)
    assert.equal(result.vCurveCount, 0)
    assert.equal(result.valid, true)
    assert.ok(Math.abs(result.area - 2) < 1e-9, `面积 ${String(result.area)}`)
  })

  test('端点不接 / 分叉 / 闭合曲线：明确失败，不返回面', async () => {
    await assert.rejects(
      client.networkSurface(sessionId, {
        curves: [
          [[0, 0, 0], [1, 0, 0]],
          [[1, 0, 0], [0, 1, 0]],
          [[0, 1, 0], [3, 3, 0]],
        ],
      }),
      (error: unknown) => {
        assert.ok(isNativeOcctSidecarError(error))
        assert.equal(error.code, 'sidecar-operation-failed')
        assert.match(String((error as Error).message), /不闭合/)
        return true
      },
    )
    await assert.rejects(
      client.networkSurface(sessionId, {
        curves: [
          [[0, 0, 0], [1, 0, 0]],
          [[0, 0, 0], [0, 1, 0]],
          [[0, 0, 0], [-1, 0, 0]],
          [[0, 0, 0], [0, -1, 0]],
        ],
      }),
      (error: unknown) => {
        assert.ok(isNativeOcctSidecarError(error))
        assert.equal(error.code, 'sidecar-operation-failed')
        assert.match(String((error as Error).message), /分叉/)
        return true
      },
    )
    await assert.rejects(
      client.networkSurface(sessionId, {
        curves: [
          [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 0]],
          [[0, 0, 0], [1, 0, 0]],
        ],
      }),
      (error: unknown) => {
        assert.ok(isNativeOcctSidecarError(error))
        assert.equal(error.code, 'sidecar-invalid-parameter')
        assert.match(String((error as Error).message), /闭合/)
        return true
      },
    )
  })

  /* ───────────────────── P306：曲面匹配（MatchSrf） ───────────────────── */


  /** 4×4 控制网（双 3 度）：源面 z=0 平面，目标面从 y=4 竖起的抛物面。 */
  const matchGrid = (f: (u: number, v: number) => Vec3): Vec3[][] =>
    Array.from({ length: 4 }, (_, u) => Array.from({ length: 4 }, (_, v) => f(u, v)))
  const matchSource: NativeMatchSurfaceNet = {
    poles: matchGrid((u, v) => [u, v, 0]),
    degreeU: 3,
    degreeV: 3,
  }
  const matchTarget: NativeMatchSurfaceNet = {
    // 目标边界 v=0 正好是源边界 v=1（y=4、z=0、x 递增，反向对应）。
    // 反向对应是为了验证 orientation 自动判定。
    poles: matchGrid((u, v) => [3 - u, 4 - 0.25 * v * v, 0.5 * v]),
    degreeU: 3,
    degreeV: 3,
  }

  test('曲面匹配 G0：位置精确（投影缝隙 <1e-9）、切向未对齐、valid、B 样条', async () => {
    const result = await client.matchSurface(sessionId, {
      source: matchSource,
      target: matchTarget,
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G0',
    })
    assert.equal(result.changed, true)
    assert.equal(result.orientation, 'reversed')
    assert.ok(result.deviation.maxPosition < 1e-9, `gap=${result.deviation.maxPosition}`)
    assert.ok(
      result.deviation.maxNormalAngleDeg > 1,
      `G0 不应声称切向匹配（angle=${result.deviation.maxNormalAngleDeg}）`,
    )
    assert.equal(result.valid, true)
    assert.equal(result.solid, false)
    assert.equal(result.faceCount, 1)
    assert.ok(result.area > 0)
    assert.equal(result.poles.length, 4)
    assert.equal(result.poles[0]?.length, 4)
    assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
  })

  test('曲面匹配 G1：法向夹角 0、位置精确、结果极点可回写', async () => {
    const result = await client.matchSurface(sessionId, {
      source: matchSource,
      target: matchTarget,
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G1',
    })
    assert.ok(result.deviation.maxPosition < 1e-9)
    assert.ok(
      result.deviation.maxNormalAngleDeg < 1e-4,
      `angle=${result.deviation.maxNormalAngleDeg}`,
    )
    // 源自 v1 的第二行极点应等于目标 v0 的第二行（反向映射：源 u=0 ↔ 目标 u=3）。
    assert.deepEqual(
      result.poles[0]?.[2]?.map((value) => Math.round(value * 1e9) / 1e9),
      [0, 3.75, 0.5],
    )
    assert.equal(result.valid, true)
  })

  test('曲面匹配 G2：主曲率差 <1e-9、法向夹角 0', async () => {
    const result = await client.matchSurface(sessionId, {
      source: matchSource,
      target: matchTarget,
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G2',
    })
    assert.ok(result.deviation.maxPosition < 1e-9)
    assert.ok(result.deviation.maxNormalAngleDeg < 1e-4)
    assert.ok(
      result.deviation.maxCurvatureDelta < 1e-9,
      `curvature=${result.deviation.maxCurvatureDelta}`,
    )
    assert.equal(result.valid, true)
  })

  test('曲面匹配：源/目标边界本来就一致时 changed=false（不假装改动）', async () => {
    const same = {
      poles: matchGrid((u, v) => [u, v, 0]),
      degreeU: 3,
      degreeV: 3,
    }
    const result = await client.matchSurface(sessionId, {
      source: same,
      target: same,
      sourceSide: 'v0',
      targetSide: 'v0',
      continuity: 'G2',
    })
    assert.equal(result.changed, false)
    assert.equal(result.orientation, 'forward')
    assert.ok(result.deviation.maxPosition < 1e-9)
  })

  test('曲面匹配：沿边规格不同 → 422 原文（不做升阶/节点插入）', async () => {
    const wider = {
      poles: matchGrid((u, v) => [u, 4 - 0.25 * v * v, 0.5 * v]).concat([
        [[9, 9, 9], [9, 9, 9], [9, 9, 9], [9, 9, 9]],
      ]),
      degreeU: 3,
      degreeV: 3,
    }
    await assert.rejects(
      client.matchSurface(sessionId, {
        source: matchSource,
        target: wider,
        sourceSide: 'v1',
        targetSide: 'v1',
        continuity: 'G0',
      }),
      (error: unknown) => {
        assert.ok(isNativeOcctSidecarError(error))
        assert.equal(error.code, 'sidecar-operation-failed')
        assert.match(String((error as Error).message), /无法精确匹配边界/)
        assert.match(String((error as Error).message), /极点/)
        return true
      },
    )
  })

  test('曲面匹配：G1 跨边界规格不同 → 422；G2 跨边界不足 3 行 → 422', async () => {
    // 沿边（U：3 极点 / 2 度）相同，跨边界源 2 极点 / 1 度、目标 3 极点 / 2 度：
    // G1 无法把目标的一阶导数函数精确复制到源的空间里。
    const source3x2: NativeMatchSurfaceNet = {
      poles: [
        [[0, 0, 0], [0, 1, 0]],
        [[1, 0, 0], [1, 1, 0]],
        [[2, 0, 0], [2, 1, 0]],
      ],
      degreeU: 2,
      degreeV: 1,
    }
    const target3x3: NativeMatchSurfaceNet = {
      poles: [
        [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
        [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
        [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
      ],
      degreeU: 2,
      degreeV: 2,
    }
    await assert.rejects(
      client.matchSurface(sessionId, {
        source: source3x2,
        target: target3x3,
        sourceSide: 'v0',
        targetSide: 'v0',
        continuity: 'G1',
      }),
      (error: unknown) => {
        assert.ok(isNativeOcctSidecarError(error))
        assert.equal(error.code, 'sidecar-operation-failed')
        assert.match(String((error as Error).message), /跨边界/)
        return true
      },
    )
    // 两侧跨边界都是 2 极点：切向可做，但曲率需要第三行极点。
    const target3x2 = { ...source3x2, poles: source3x2.poles.map((row) => row.map((point) => point)) }
    await assert.rejects(
      client.matchSurface(sessionId, {
        source: source3x2,
        target: target3x2,
        sourceSide: 'v0',
        targetSide: 'v0',
        continuity: 'G2',
      }),
      (error: unknown) => {
        assert.ok(isNativeOcctSidecarError(error))
        assert.equal(error.code, 'sidecar-operation-failed')
        assert.match(String((error as Error).message), /G2/)
        return true
      },
    )
  })

  // 下面两条用 `as never` 故意构造越界枚举：要验证的是客户端在发请求前
  // 就拦住（类型系统之外还有运行期校验），不是类型允许这些值。
  test('曲面匹配：非法边/连续级别都在发请求前明确拒绝', async () => {
    await assert.rejects(
      client.matchSurface(sessionId, {
        source: matchSource,
        target: matchTarget,
        sourceSide: 'e0' as never,
        targetSide: 'v0',
        continuity: 'G0',
      }),
      (error: unknown) =>
        isNativeOcctSidecarError(error) && error.code === 'sidecar-invalid-parameter',
    )
    await assert.rejects(
      client.matchSurface(sessionId, {
        source: matchSource,
        target: matchTarget,
        sourceSide: 'v1',
        targetSide: 'v0',
        continuity: 'C1' as never,
      }),
      (error: unknown) =>
        isNativeOcctSidecarError(error) && error.code === 'sidecar-invalid-parameter',
    )
  })

  test('崩溃重启：在途请求拒绝、下一条调用自动重启、旧 session 失效', async () => {
    const crashClient = new NativeOcctSidecar({
      binPath: nativeBin() ?? '',
      timeoutMs: 30_000,
      startupTimeoutMs: 15_000,
    })
    try {
      await crashClient.start()
      await crashClient.createSession()
      const pid = crashClient.pid
      assert.ok(pid !== undefined)
      process.kill(pid, 'SIGKILL')
      await assert.rejects(
        crashClient.status(),
        (error: unknown) =>
          isNativeOcctSidecarError(error) && error.code === 'sidecar-crashed',
      )
      const status = await crashClient.status()
      assert.equal(status.sessions, 0)
      assert.equal(crashClient.generation, 2)
    } finally {
      await crashClient.close()
    }
  })

  test('P322 disposeSurface / disposeShape：真实句柄回收（幂等）', async () => {
    const created = await client.createBsplineSurface(sessionId, {
      poles: [
        [
          [0, 0, 0],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 1],
        ],
      ],
    })
    const face = await client.rebuildFace(sessionId, created.surfaceId)
    const before = await client.status()

    assert.equal(await client.disposeShape(sessionId, face.shapeId), true)
    assert.equal(await client.disposeShape(sessionId, face.shapeId), false)
    assert.equal(await client.disposeSurface(sessionId, created.surfaceId), true)
    assert.equal(await client.disposeSurface(sessionId, created.surfaceId), false)
    await assert.rejects(
      client.readSurfaceControlNet(sessionId, created.surfaceId),
      (error: unknown) =>
        isNativeOcctSidecarError(error) && error.code === 'sidecar-shape-not-found',
    )

    const after = await client.status()
    assert.equal(after.shapes, before.shapes - 1)
  })

  test('P322 importBody：超过 16 MiB 的 base64 在解码/进 OCCT 前拒绝', async () => {
    const oversized = new Uint8Array(16 * 1024 * 1024 + 1)
    await assert.rejects(
      client.importBody(sessionId, 'brep', oversized),
      (error: unknown) =>
        isNativeOcctSidecarError(error) &&
        error.code === 'sidecar-limit-exceeded' &&
        error.message.includes('导入 BRep'),
    )

    // 正常 BREP 导入不受影响（导出 → 导入同一 body）。
    const body = await client.createBody(sessionId, { kind: 'box', size: [1, 1, 1] })
    const exported = await client.exportBody(sessionId, body.bodyId, 'brep')
    const imported = await client.importBody(sessionId, 'brep', exported.bytes)
    assert.equal(imported.faceCount, 6)
    assert.ok(Math.abs(imported.mass.volume - 1) < 1e-9)
  })

  test('P322 STL 三角上限：超限明确报错；默认导出正常；不能高于协议上限', async () => {
    const body = await client.createBody(sessionId, { kind: 'box', size: [1, 1, 1] })
    const normal = await client.exportBody(sessionId, body.bodyId, 'stl')
    assert.equal((normal.bytes.length - 84) / 50, 12, '箱体默认 12 个三角')
    assert.equal(normal.filename.endsWith('.stl'), true)

    await assert.rejects(
      client.exportBody(sessionId, body.bodyId, 'stl', 6),
      (error: unknown) =>
        isNativeOcctSidecarError(error) &&
        error.code === 'sidecar-limit-exceeded' &&
        error.message.includes('导出上限 6'),
    )
    // 客户端先按协议上限拒绝，不会发出超过单行预算的请求。
    await assert.rejects(
      client.exportBody(sessionId, body.bodyId, 'stl', 900_001),
      (error: unknown) =>
        isNativeOcctSidecarError(error) && error.code === 'sidecar-invalid-parameter',
    )
  })

  test('P362 importBrepJson：平面矩形 → 精确 B-Rep 快照 + 网格', async () => {
    const trim = (x0: number, y0: number, x1: number, y1: number) => ({
      curve2d: { kind: 'line' as const, start: [x0, y0], end: [x1, y1] },
      edge3d: {
        kind: 'line' as const,
        start: [x0, y0, 0],
        end: [x1, y1, 0],
      },
      start: [x0, y0, 0],
      end: [x1, y1, 0],
    })
    const result = await client.importBrepJson({
      faces: [
        {
          surface: { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          orientation: 'forward',
          loops: [
            {
              kind: 'outer',
              trims: [trim(0, 0, 10, 0), trim(10, 0, 10, 10), trim(10, 10, 0, 10), trim(0, 10, 0, 0)],
            },
          ],
        },
      ],
      unitScale: 0.001,
    })
    assert.equal(result.faceCount, 1)
    assert.equal(result.edgeCount, 4)
    assert.equal(result.valid, true)
    assert.ok(result.mesh.indices.length / 3 > 0, '平面矩形必须有三角形')
    assert.ok(result.byteLength > 0)
    assert.ok(Math.abs(result.area - 0.0001) < 1e-12, `面积应为 1e-4 m²，实际 ${result.area}`)
    assert.equal(result.topology.faces[0]?.triangleCount, result.mesh.indices.length / 3)
  })

  test('P362 importBrepJson：错误输入给可读错误，不返回半成品', async () => {
    await assert.rejects(
      client.importBrepJson({ faces: [] }),
      (error: unknown) =>
        isNativeOcctSidecarError(error) && error.code === 'sidecar-invalid-parameter',
    )
    await assert.rejects(
      client.importBrepJson({
        faces: [{ surface: { kind: 'plane' }, loops: [] } as never],
      }),
      (error: unknown) => isNativeOcctSidecarError(error),
    )
  })

  test('disposeSession 幂等：第二次返回 false', async () => {
    const temp = await client.createSession()
    assert.equal(await client.disposeSession(temp), true)
    assert.equal(await client.disposeSession(temp), false)
  })
})
